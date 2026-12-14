// IndexedDB: clip metadata + thumbnails. Video bytes live in OPFS (opfs.ts).
//
// Raw IndexedDB (no wrapper library): a few promise helpers are enough.
// Stores:
//   clips   keyPath 'id'  — ClipRecord, small, loaded all at once for the list
//   thumbs  key = clip id — JPEG Blob, loaded per visible clip
//   events  auto-increment key — LogEntry (event log), added in version 2
// Bump DB_VERSION and extend onupgradeneeded when adding stores; existing
// data is kept (each store is only created if missing).

import type { MimeChoice } from '../recorder/mime';
import type { StopReason } from '../recorder/recorder';
import type { ClipStatus } from './reconcile';

export interface ClipRecord {
  id: string;
  /** OPFS file name inside /clips, e.g. "<id>.mp4". */
  file: string;
  startedAt: number;
  durationMs: number;
  bytes: number;
  mime: MimeChoice;
  status: ClipStatus;
  /** Why it ended (absent while recording / when interrupted). */
  reason?: StopReason;
  /** "Keep forever": never removed by retention (Milestone 6). */
  keep: boolean;
  /** v2: the clip begins this many ms before the motion that triggered it. */
  preRollMs?: number;
}

const DB_NAME = 'motioncam';
const DB_VERSION = 2;
const CLIPS = 'clips';
const THUMBS = 'thumbs';
const EVENTS = 'events';

export type LogKind = 'app' | 'armed' | 'watching' | 'motion' | 'disarmed' | 'error' | 'camera' | 'power' | 'cleanup';

export interface LogEntry {
  /** Assigned by IndexedDB. */
  id?: number;
  /** When it happened (ms epoch). For motion: when recording started. */
  t: number;
  kind: LogKind;
  text: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(CLIPS)) db.createObjectStore(CLIPS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(THUMBS)) db.createObjectStore(THUMBS);
      if (!db.objectStoreNames.contains(EVENTS)) db.createObjectStore(EVENTS, { keyPath: 'id', autoIncrement: true });
    };
    r.onsuccess = () => {
      // A newer version of the app opened in another tab wants to upgrade:
      // step aside instead of blocking it.
      r.result.onversionchange = () => r.result.close();
      resolve(r.result);
    };
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('Database upgrade blocked by another open MotionCam tab.'));
  });
  return dbPromise;
}

export async function putClip(c: ClipRecord): Promise<void> {
  const tx = (await openDb()).transaction(CLIPS, 'readwrite');
  tx.objectStore(CLIPS).put(c);
  return done(tx);
}

export async function getClip(id: string): Promise<ClipRecord | undefined> {
  const tx = (await openDb()).transaction(CLIPS);
  return req(tx.objectStore(CLIPS).get(id) as IDBRequest<ClipRecord | undefined>);
}

export async function allClips(): Promise<ClipRecord[]> {
  const tx = (await openDb()).transaction(CLIPS);
  const list = await req(tx.objectStore(CLIPS).getAll() as IDBRequest<ClipRecord[]>);
  return list.sort((a, b) => b.startedAt - a.startedAt);
}

/** Deletes metadata and thumbnail together (one transaction). */
export async function deleteClipRecords(ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const tx = (await openDb()).transaction([CLIPS, THUMBS], 'readwrite');
  for (const id of ids) {
    tx.objectStore(CLIPS).delete(id);
    tx.objectStore(THUMBS).delete(id);
  }
  return done(tx);
}

export async function putThumb(id: string, jpeg: Blob): Promise<void> {
  const tx = (await openDb()).transaction(THUMBS, 'readwrite');
  tx.objectStore(THUMBS).put(jpeg, id);
  return done(tx);
}

export async function getThumb(id: string): Promise<Blob | undefined> {
  const tx = (await openDb()).transaction(THUMBS);
  return req(tx.objectStore(THUMBS).get(id) as IDBRequest<Blob | undefined>);
}

export async function addEvent(e: LogEntry): Promise<LogEntry> {
  const tx = (await openDb()).transaction(EVENTS, 'readwrite');
  const id = await req(tx.objectStore(EVENTS).add(e) as IDBRequest<number>);
  await done(tx);
  return { ...e, id };
}

/** Newest first, at most `limit`. */
export async function recentEvents(limit: number): Promise<LogEntry[]> {
  const tx = (await openDb()).transaction(EVENTS);
  const out: LogEntry[] = [];
  return new Promise((resolve, reject) => {
    const cur = tx.objectStore(EVENTS).openCursor(null, 'prev');
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || out.length >= limit) return resolve(out);
      out.push(c.value as LogEntry);
      c.continue();
    };
    cur.onerror = () => reject(cur.error);
  });
}

/** Deletes all but the newest `keep` entries. */
export async function trimEvents(keep: number): Promise<void> {
  const tx = (await openDb()).transaction(EVENTS, 'readwrite');
  const store = tx.objectStore(EVENTS);
  let seen = 0;
  const cur = store.openCursor(null, 'prev');
  cur.onsuccess = () => {
    const c = cur.result;
    if (!c) return;
    if (++seen > keep) c.delete();
    c.continue();
  };
  return done(tx);
}

export async function clearEvents(): Promise<void> {
  const tx = (await openDb()).transaction(EVENTS, 'readwrite');
  tx.objectStore(EVENTS).clear();
  return done(tx);
}
