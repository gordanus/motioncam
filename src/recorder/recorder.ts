// MediaRecorder wrapper: one clip at a time, max-length rollover, chunks
// streamed to a pluggable sink.
//
// Web-API facts:
//  - MediaRecorder.start(timeslice) emits a `dataavailable` Blob every
//    `timeslice` ms. Writing those out as they come keeps memory flat for long
//    clips and means a crash loses at most ~1 s. (Chrome then produces
//    fragmented MP4 / streaming WebM — both play fine.)
//  - stop() fires one last `dataavailable`, then `stop`.
//  - If the recorded track ends (camera killed), the recorder stops by itself:
//    we get `stop` without having asked.
//  - WebM from MediaRecorder carries no duration header, so we measure the
//    duration ourselves.

import type { MimeChoice } from './mime';

import type { StopReason } from './stop-reason';

export type { StopReason } from './stop-reason';

export interface ClipMeta {
  id: string;
  /** Epoch ms when recording started. */
  startedAt: number;
  durationMs: number;
  bytes: number;
  mime: MimeChoice;
  reason: StopReason;
}

/** Where a clip's bytes go. Milestone 4: memory. Milestone 5: OPFS file. */
export interface ClipSink {
  write(chunk: Blob): void | Promise<void>;
  finish(meta: ClipMeta): void | Promise<void>;
}

/** `extra.preRollMs`: the clip begins this long before the motion (v2 pre-roll). */
export type SinkFactory = (id: string, startedAt: number, mime: MimeChoice, extra?: { preRollMs?: number }) => ClipSink;

export interface RecorderOptions {
  maxClipMs: number;
  /** ~2.5 Mbit/s for 720p ≈ 19 MB per recorded minute. */
  videoBitsPerSecond: number;
  /** Chunk interval passed to MediaRecorder.start(). */
  timesliceMs: number;
}

export const defaultRecorderOptions: RecorderOptions = {
  maxClipMs: 5 * 60_000,
  videoBitsPerSecond: 2_500_000,
  timesliceMs: 1000,
};

interface Active {
  rec: MediaRecorder;
  meta: Omit<ClipMeta, 'durationMs' | 'reason'>;
  t0: number;
  sink: ClipSink;
  writes: Promise<void>;
  stopReason: StopReason | null;
  maxTimer: ReturnType<typeof setTimeout>;
  done: Promise<ClipMeta | null>;
}

export class ClipRecorder {
  private active: Active | null = null;

  /** Called after every finished clip (including rollovers). */
  onClip: (meta: ClipMeta) => void = () => {};
  /** Called when a clip ended without us asking (camera died, encoder error). */
  onUnexpectedStop: (reason: StopReason) => void = () => {};
  /** Called with the new clip's id when max length rolls into a new file. */
  onRollover: (id: string | null) => void = () => {};

  constructor(
    private mime: MimeChoice,
    private sinkFactory: SinkFactory,
    private opts: RecorderOptions = defaultRecorderOptions,
  ) {}

  get recording(): boolean {
    return this.active !== null;
  }

  /** Format for the next clip (e.g. with or without an audio codec). */
  setMime(m: MimeChoice): void {
    this.mime = m;
  }

  setOptions(o: Partial<RecorderOptions>): void {
    this.opts = { ...this.opts, ...o };
  }

  /** Starts a new clip; returns its id (null if one is already running). */
  start(stream: MediaStream): string | null {
    if (this.active) return null;
    const id = crypto.randomUUID();
    const startedAt = Date.now();
    const sink = this.sinkFactory(id, startedAt, this.mime);
    const rec = new MediaRecorder(stream, {
      mimeType: this.mime.mimeType,
      videoBitsPerSecond: this.opts.videoBitsPerSecond,
    });

    let resolveDone!: (m: ClipMeta | null) => void;
    const a: Active = {
      rec,
      meta: { id, startedAt, bytes: 0, mime: this.mime },
      t0: performance.now(),
      sink,
      writes: Promise.resolve(),
      stopReason: null,
      maxTimer: setTimeout(() => this.rollover(stream), this.opts.maxClipMs),
      done: new Promise((r) => (resolveDone = r)),
    };
    this.active = a;

    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      a.meta.bytes += e.data.size;
      // Serialize writes: sinks (OPFS) must receive chunks in order.
      a.writes = a.writes.then(() => sink.write(e.data));
    };
    rec.onerror = () => {
      a.stopReason ??= 'error';
      if (rec.state !== 'inactive') rec.stop();
    };
    rec.onstop = async () => {
      clearTimeout(a.maxTimer);
      if (this.active === a) this.active = null;
      const unexpected = a.stopReason === null;
      const reason: StopReason = a.stopReason ?? 'stream-ended';
      try {
        await a.writes;
        const meta: ClipMeta = { ...a.meta, durationMs: Math.round(performance.now() - a.t0), reason };
        await sink.finish(meta);
        this.onClip(meta);
        resolveDone(meta);
      } catch (err) {
        console.error('Saving clip failed', err);
        resolveDone(null);
      }
      if (unexpected) this.onUnexpectedStop(reason);
    };

    rec.start(this.opts.timesliceMs);
    return id;
  }

  /** Finish the current clip. Resolves with its metadata once saved. */
  stop(reason: StopReason): Promise<ClipMeta | null> {
    const a = this.active;
    if (!a) return Promise.resolve(null);
    a.stopReason ??= reason;
    // Detach now (not in onstop) so a new clip can start immediately while
    // this one is still flushing its last chunk.
    this.active = null;
    if (a.rec.state !== 'inactive') a.rec.stop();
    return a.done;
  }

  /** Max length reached: close this file and continue in a new one. */
  private rollover(stream: MediaStream): void {
    void this.stop('max-length');
    // The old recorder releases the stream synchronously on stop(), so the
    // new one can start right away; the gap is a few frames at most.
    if (stream.getVideoTracks().some((t) => t.readyState === 'live')) this.onRollover(this.start(stream));
  }
}
