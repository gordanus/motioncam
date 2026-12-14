/// <reference lib="webworker" />
// Appends recording chunks to clip files in OPFS (Origin Private File System).
//
// Why a worker: FileSystemSyncAccessHandle — the only OPFS API that writes
// *in place* — is available only in dedicated workers. The main-thread
// alternative, createWritable(), writes to a hidden swap file and commits on
// close(); if the phone dies mid-clip, everything since open is lost. With a
// sync handle each ~1 s chunk is on disk right after flush(), so a crash loses
// at most the last second.
//
// A sync access handle locks its file exclusively until close(); the main
// thread therefore never reads a clip while it is still recording.

import type { FromWriter, ToWriter } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

interface Open {
  handle: FileSystemSyncAccessHandle;
  at: number;
}

const open = new Map<string, Open>();
let dirPromise: Promise<FileSystemDirectoryHandle> | null = null;

function clipsDir(): Promise<FileSystemDirectoryHandle> {
  dirPromise ??= navigator.storage.getDirectory().then((root) => root.getDirectoryHandle('clips', { create: true }));
  return dirPromise;
}

async function handle(msg: ToWriter): Promise<number> {
  switch (msg.op) {
    case 'open': {
      const fh = await (await clipsDir()).getFileHandle(msg.name, { create: true });
      const handle = await fh.createSyncAccessHandle();
      handle.truncate(0);
      open.set(msg.name, { handle, at: 0 });
      return 0;
    }
    case 'write': {
      const f = open.get(msg.name);
      if (!f) throw new DOMException(`${msg.name} is not open`, 'InvalidStateError');
      const bytes = new Uint8Array(msg.data);
      const n = f.handle.write(bytes, { at: f.at });
      f.at += n;
      // A short write means the disk / storage quota is full.
      if (n < bytes.length) throw new DOMException('Storage is full', 'QuotaExceededError');
      f.handle.flush();
      return f.at;
    }
    case 'close': {
      const f = open.get(msg.name);
      if (!f) return 0;
      open.delete(msg.name);
      f.handle.flush();
      const size = f.handle.getSize();
      f.handle.close();
      return size;
    }
  }
}

self.onmessage = (ev: MessageEvent<ToWriter>) => {
  const msg = ev.data;
  handle(msg).then(
    (size) => self.postMessage({ reqId: msg.reqId, ok: true, size } satisfies FromWriter),
    (err: unknown) =>
      self.postMessage({
        reqId: msg.reqId,
        ok: false,
        errorName: err instanceof DOMException || err instanceof Error ? err.name : 'Error',
        message: err instanceof Error ? err.message : String(err),
      } satisfies FromWriter),
  );
};
