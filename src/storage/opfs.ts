// OPFS (Origin Private File System): video files under /clips/<id>.<ext>.
//
// OPFS is a private, sandboxed file system per site, inside the browser's own
// storage on the phone. It is invisible to the Files app and gallery, it is
// fast, and it is wiped when the site's data is cleared or the PWA is
// uninstalled — which is why the UI points people to Share / Download.
//
// Writing goes through writer-worker.ts (in-place, crash-safe writes);
// listing, reading and deleting are simple enough to do here.

import type { FileInfo } from './reconcile';
import type { FromWriter, ToWriter } from './protocol';

export const CLIPS_DIR = 'clips';

let dirPromise: Promise<FileSystemDirectoryHandle> | null = null;

export function opfsSupported(): boolean {
  return typeof navigator.storage?.getDirectory === 'function';
}

function clipsDir(): Promise<FileSystemDirectoryHandle> {
  dirPromise ??= navigator.storage.getDirectory().then((root) => root.getDirectoryHandle(CLIPS_DIR, { create: true }));
  return dirPromise;
}

export async function listClipFiles(): Promise<FileInfo[]> {
  const out: FileInfo[] = [];
  for await (const entry of (await clipsDir()).values()) {
    if (entry.kind !== 'file') continue;
    try {
      out.push({ name: entry.name, size: (await (entry as FileSystemFileHandle).getFile()).size });
    } catch {
      // Locked by a writer (a clip being recorded right now): report as busy.
      out.push({ name: entry.name, size: -1 });
    }
  }
  return out;
}

/** The finished clip as a File (a Blob backed by the file on disk). */
export async function readClipFile(name: string): Promise<File> {
  return (await (await clipsDir()).getFileHandle(name)).getFile();
}

export async function deleteClipFile(name: string): Promise<void> {
  try {
    await (await clipsDir()).removeEntry(name);
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'NotFoundError')) throw err;
  }
}

// --- writer worker client --------------------------------------------------

let worker: Worker | null = null;
let nextReq = 1;
const pending = new Map<number, { resolve: (size: number) => void; reject: (e: Error) => void }>();

type Req = ToWriter extends infer T ? (T extends ToWriter ? Omit<T, 'reqId'> : never) : never;

function call(msg: Req, transfer: Transferable[] = []): Promise<number> {
  if (!worker) {
    worker = new Worker(new URL('./writer-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<FromWriter>) => {
      const r = ev.data;
      const p = pending.get(r.reqId);
      if (!p) return;
      pending.delete(r.reqId);
      if (r.ok) p.resolve(r.size);
      else p.reject(new DOMException(r.message, r.errorName));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(`Storage worker crashed: ${e.message}`));
      pending.clear();
    };
  }
  const reqId = nextReq++;
  return new Promise((resolve, reject) => {
    pending.set(reqId, { resolve, reject });
    worker!.postMessage({ ...msg, reqId } as ToWriter, transfer);
  });
}

export interface FileWriter {
  /** Appends a chunk; resolves with the file size after the write. */
  append(chunk: Blob): Promise<number>;
  /** Flushes and releases the file; resolves with the final size. */
  close(): Promise<number>;
}

export async function createClipFile(name: string): Promise<FileWriter> {
  await call({ op: 'open', name });
  return {
    async append(chunk) {
      const data = await chunk.arrayBuffer();
      return call({ op: 'write', name, data }, [data]);
    },
    close: () => call({ op: 'close', name }),
  };
}
