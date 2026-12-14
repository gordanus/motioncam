// The clip library: one list the UI reads, kept in sync with IndexedDB
// (metadata, thumbnails) and OPFS (video files).
//
// Life of a clip:
//   recorder starts → opfsSink opens <id>.<ext> and writes a 'recording' row
//   every chunk     → appended to the file; the row's size/duration refreshed
//                     every few seconds (so a crash still leaves a usable row)
//   recorder stops  → file closed, row becomes 'done' with the final numbers
//   next app start  → reconcile() repairs anything a crash left behind

import type { MimeChoice } from '../recorder/mime';
import type { ClipMeta, ClipSink } from '../recorder/recorder';
import { settings } from '../settings';
import { createStore } from '../store';
import { allClips, deleteClipRecords, getThumb, putClip, putThumb, type ClipRecord } from './db';
import { createClipFile, deleteClipFile, listClipFiles, opfsSupported, readClipFile, type FileWriter } from './opfs';
import { logEvent } from './events';
import { reconcile } from './reconcile';
import { planRetention } from './retention';

export type { ClipRecord } from './db';

/** All clips, newest first. */
export const clips = createStore<ClipRecord[]>([]);

/** Last storage failure (e.g. full disk), null when fine. */
export const storageError = createStore<{ name: string; message: string } | null>(null);

/** Bumped when a thumbnail is saved, so the list can reload that image. */
export const thumbVersion = createStore<Record<string, number>>({});

/** Browser storage for this app (navigator.storage). */
export interface StorageInfo {
  /** Bytes used by this app (all of it: clips, database, offline cache). */
  usage: number;
  /** Bytes this app may use in total; quota − usage ≈ space left. */
  quota: number;
  /** true = browser won't evict our data under storage pressure. null = unknown. */
  persisted: boolean | null;
  /** Retention can't get under the limits because the rest are "keep" clips. */
  blockedByKept: boolean;
}
export const storageInfo = createStore<StorageInfo | null>(null);

/** Retention also keeps at least this much storage free, so recording never hits "full". */
export const MIN_FREE_BYTES = 500 * 1024 ** 2;

/** Files currently being written (never touched by reconcile/delete). */
const activeFiles = new Set<string>();

/** How often an in-progress clip's row is refreshed in IndexedDB. */
const PROGRESS_EVERY_MS = 5000;

function upsert(rec: ClipRecord): void {
  clips.set((list) => {
    const i = list.findIndex((c) => c.id === rec.id);
    const next = i >= 0 ? list.map((c) => (c.id === rec.id ? rec : c)) : [rec, ...list];
    return next.sort((a, b) => b.startedAt - a.startedAt);
  });
}

/** Repair after a crash, then load the list. Call once at startup. */
export async function initLibrary(): Promise<void> {
  if (!opfsSupported()) {
    storageError.set({ name: 'NotSupportedError', message: 'This browser cannot store video files (no OPFS).' });
    return;
  }
  try {
    const [records, files] = await Promise.all([allClips(), listClipFiles()]);
    const plan = reconcile(
      records,
      files.filter((f) => f.size >= 0),
      new Set([...activeFiles, ...files.filter((f) => f.size < 0).map((f) => f.name)]),
    );
    for (const { id, bytes } of plan.interrupted) {
      const r = records.find((x) => x.id === id)!;
      await putClip({ ...r, status: 'interrupted', bytes });
    }
    await deleteClipRecords(plan.dropRecords);
    for (const name of plan.dropFiles) await deleteClipFile(name);
    if (plan.interrupted.length || plan.dropRecords.length || plan.dropFiles.length) {
      console.info('Clip storage repaired', plan);
    }
    clips.set(await allClips());
  } catch (err) {
    console.error('Loading clips failed', err);
    storageError.set({ name: 'Error', message: `Could not open clip storage: ${String(err)}` });
    return;
  }
  await requestPersistence();
  await applyRetention();
  // Re-run when the limits change, and hourly so the age limit applies even
  // when nothing is being recorded.
  settings.subscribe((s, prev) => {
    if (s.maxStorageGB !== prev.maxStorageGB || s.maxAgeDays !== prev.maxAgeDays) void applyRetention();
  });
  setInterval(() => void applyRetention(), 60 * 60 * 1000);
}

/**
 * Asks the browser to make our storage persistent. Without it Chrome may
 * silently delete everything (clips included) when the phone runs low on
 * space. Chrome decides on its own, without a prompt; installed PWAs and
 * often-used sites are usually granted.
 */
export async function requestPersistence(): Promise<void> {
  let persisted: boolean | null = null;
  try {
    persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    /* API missing: unknown */
  }
  await refreshStorageInfo(persisted);
}

export async function refreshStorageInfo(persisted = storageInfo.get()?.persisted ?? null): Promise<StorageInfo | null> {
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    const info = { usage, quota, persisted, blockedByKept: storageInfo.get()?.blockedByKept ?? false };
    storageInfo.set(info);
    return info;
  } catch {
    return null;
  }
}

// Retention runs one at a time: a later request waits for the current one.
let retentionRun: Promise<number> = Promise.resolve(0);

/**
 * Deletes clips per the limits in Settings (see retention.ts for the rules;
 * "keep" clips and the one recording are never deleted). Returns how many
 * were deleted.
 */
export function applyRetention(): Promise<number> {
  retentionRun = retentionRun.catch(() => 0).then(async () => {
    const info = await refreshStorageInfo();
    const s = settings.get();
    const plan = planRetention(
      clips.get(),
      { maxBytes: s.maxStorageGB * 1024 ** 3, maxAgeDays: s.maxAgeDays, minFreeBytes: MIN_FREE_BYTES },
      Date.now(),
      info && info.quota > 0 ? info.quota - info.usage : null,
    );
    let deleted = 0;
    for (const id of plan.remove) {
      try {
        await deleteClip(id);
        deleted++;
      } catch (err) {
        console.warn('Retention: deleting clip failed', id, err);
      }
    }
    if (deleted) {
      const mb = Math.round(plan.freedBytes / 1024 ** 2);
      console.info(`Retention deleted ${deleted} clip(s), ${mb} MB`);
      logEvent('cleanup', `Clean-up deleted ${deleted} old clip${deleted === 1 ? '' : 's'} (${mb} MB)`);
    }
    const after = await refreshStorageInfo();
    if (after) storageInfo.set({ ...after, blockedByKept: plan.blockedByKept });
    return deleted;
  });
  return retentionRun.catch(() => 0);
}

/**
 * Recorder sink that streams a clip into OPFS. Never throws from write():
 * a failed write is reported via `storageError` and the clip is closed with
 * whatever made it to disk.
 */
export function opfsSink(id: string, startedAt: number, mime: MimeChoice, extra: { preRollMs?: number } = {}): ClipSink {
  const file = `${id}.${mime.ext}`;
  activeFiles.add(file);
  let rec: ClipRecord = { id, file, startedAt, durationMs: 0, bytes: 0, mime, status: 'recording', keep: false, ...(extra.preRollMs ? { preRollMs: extra.preRollMs } : {}) };
  let writer: FileWriter | null = null;
  let failed = false;
  let lastProgress = 0; // first chunk updates the row right away

  const fail = (err: unknown) => {
    failed = true;
    const name = err instanceof DOMException || err instanceof Error ? err.name : 'Error';
    const message =
      name === 'QuotaExceededError'
        ? 'Phone storage is full — recording stopped. Delete or export clips to free space.'
        : `Saving the recording failed: ${err instanceof Error ? err.message : String(err)}`;
    console.error('Clip write failed', err);
    storageError.set({ name, message });
  };

  const ready = (async () => {
    try {
      writer = await createClipFile(file);
      await putClip(rec);
      upsert(rec);
    } catch (err) {
      fail(err);
    }
  })();

  return {
    async write(chunk) {
      await ready;
      if (failed || !writer) return;
      try {
        const size = await writer.append(chunk);
        rec = { ...rec, bytes: size, durationMs: Date.now() - startedAt };
        if (Date.now() - lastProgress >= PROGRESS_EVERY_MS) {
          lastProgress = Date.now();
          await putClip(rec);
          upsert(rec);
        }
      } catch (err) {
        fail(err);
      }
    },
    async finish(meta: ClipMeta) {
      await ready;
      try {
        const size = writer ? await writer.close() : 0;
        activeFiles.delete(file);
        if (size === 0) {
          // Nothing usable was written (e.g. failed at the first chunk).
          await deleteClipRecords([id]);
          await deleteClipFile(file);
          clips.set((list) => list.filter((c) => c.id !== id));
          return;
        }
        rec = { ...rec, status: 'done', bytes: size, durationMs: meta.durationMs, reason: failed ? 'error' : meta.reason };
        await putClip(rec);
        upsert(rec);
        // A clip just landed: make room for the next one if over the limits.
        void applyRetention();
      } catch (err) {
        activeFiles.delete(file);
        fail(err);
      }
    },
  };
}

export async function deleteClip(id: string): Promise<void> {
  const rec = clips.get().find((c) => c.id === id);
  if (!rec || rec.status === 'recording') return;
  await deleteClipFile(rec.file);
  await deleteClipRecords([id]);
  clips.set((list) => list.filter((c) => c.id !== id));
  void refreshStorageInfo();
}

/** "Keep forever": retention never deletes a kept clip (manual Delete still can). */
export async function setKeep(id: string, keep: boolean): Promise<void> {
  const rec = clips.get().find((c) => c.id === id);
  if (!rec || rec.status === 'recording') return;
  const next = { ...rec, keep };
  await putClip(next);
  upsert(next);
  // Un-keeping may put us over the limits again.
  if (!keep) void applyRetention();
}

export async function saveThumbnail(id: string, jpeg: Blob): Promise<void> {
  await putThumb(id, jpeg);
  thumbVersion.set((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }));
}

export { getThumb, readClipFile };
