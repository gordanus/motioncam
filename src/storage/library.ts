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
import { createStore } from '../store';
import { allClips, deleteClipRecords, getThumb, putClip, putThumb, type ClipRecord } from './db';
import { createClipFile, deleteClipFile, listClipFiles, opfsSupported, readClipFile, type FileWriter } from './opfs';
import { reconcile } from './reconcile';

export type { ClipRecord } from './db';

/** All clips, newest first. */
export const clips = createStore<ClipRecord[]>([]);

/** Last storage failure (e.g. full disk), null when fine. */
export const storageError = createStore<{ name: string; message: string } | null>(null);

/** Bumped when a thumbnail is saved, so the list can reload that image. */
export const thumbVersion = createStore<Record<string, number>>({});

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
  }
}

/**
 * Recorder sink that streams a clip into OPFS. Never throws from write():
 * a failed write is reported via `storageError` and the clip is closed with
 * whatever made it to disk.
 */
export function opfsSink(id: string, startedAt: number, mime: MimeChoice): ClipSink {
  const file = `${id}.${mime.ext}`;
  activeFiles.add(file);
  let rec: ClipRecord = { id, file, startedAt, durationMs: 0, bytes: 0, mime, status: 'recording', keep: false };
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
}

export async function saveThumbnail(id: string, jpeg: Blob): Promise<void> {
  await putThumb(id, jpeg);
  thumbVersion.set((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }));
}

export { getThumb, readClipFile };
