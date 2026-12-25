// Messages between the main thread (motion.ts) and the motion worker.
import type { DetectorParams } from './detector';
import type { ZoneGrid } from './zones';

/**
 * A MediaStreamTrack as seen from the worker. TypeScript's WebWorker lib
 * doesn't declare MediaStreamTrack (tracks only recently became
 * transferable), so we describe the little we use.
 */
export interface WorkerTrack {
  readonly kind: string;
  stop(): void;
}

export type ToWorker =
  /**
   * Begin analyzing. Exactly one of `track` / `readable` is set:
   *  - track: a cloned MediaStreamTrack transferred to the worker (the
   *    standard way; the worker builds its own MediaStreamTrackProcessor).
   *  - readable: the VideoFrame stream of a processor created on the main
   *    thread (Chrome also exposes the processor on Window), for browsers
   *    that can't transfer tracks.
   */
  | { type: 'start'; track?: WorkerTrack; readable?: ReadableStream<VideoFrame> }
  | { type: 'stop' }
  /** The picture changed on purpose (zoom): learn the background afresh. */
  | { type: 'reset' }
  | { type: 'params'; params: DetectorParams; intervalMs: number }
  | { type: 'zones'; zones: ZoneGrid }
  /** Whether to send the changed-pixel map (only while the overlay is visible). */
  | { type: 'overlay'; on: boolean }
  /**
   * Start picking a thumbnail for clip `id`: over the next few seconds the
   * worker keeps the frame with the most motion and replies with `thumb`.
   */
  | { type: 'thumb-start'; id: string };

export type FromWorker =
  | {
      type: 'result';
      score: number;
      motion: boolean;
      width: number;
      height: number;
      /** width*height bytes, 255 = changed. Present only when overlay is on. */
      heat?: ArrayBuffer;
    }
  /** Best-motion frame as JPEG with the moving area outlined (null: no frame seen). */
  | { type: 'thumb'; id: string; jpeg: Blob | null }
  | { type: 'ended' }
  | { type: 'error'; message: string };
