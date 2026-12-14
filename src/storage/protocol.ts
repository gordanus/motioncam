// Messages between opfs.ts (main thread) and writer-worker.ts.

export type ToWriter =
  | { reqId: number; op: 'open'; name: string }
  | { reqId: number; op: 'write'; name: string; data: ArrayBuffer }
  | { reqId: number; op: 'close'; name: string };

export type FromWriter =
  | { reqId: number; ok: true; size: number }
  | { reqId: number; ok: false; errorName: string; message: string };
