// Pre-roll recorder (v2): main-thread side of the encoder worker.
//
//   attach(stream)  while armed: the worker encodes every frame into a ring
//                   buffer of the last few seconds (nothing is saved yet)
//   start(stream)   motion: open a clip that begins `preRollMs` earlier
//   stop(reason)    clip finished
//   detach()        disarmed / camera gone: stop encoding
//
// Same surface as ClipRecorder (recorder.ts) for the controller, and the same
// ClipSink (opfsSink), so OPFS writing, crash recovery, thumbnails and
// retention don't care which recorder made a clip.
import { createStore } from '../store';
import type { EncoderSettings, FromEncoder, ToEncoder } from './encoder-protocol';
import type { MimeChoice } from './mime';
import type { ClipMeta, ClipSink, SinkFactory, StopReason } from './recorder';

// MediaStreamTrackProcessor isn't in TypeScript's DOM lib, but Chrome
// provides it on Window (same as motion.ts). It also handles audio tracks.
type MSTPCtor = new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame | AudioData> };
const WindowMSTP = (globalThis as { MediaStreamTrackProcessor?: MSTPCtor }).MediaStreamTrackProcessor;

export type PrerollStatus =
  | { kind: 'off' }
  /** Encoding into the buffer; `codec` once the encoder is configured. */
  | { kind: 'buffering'; codec?: string; audioProblem?: string }
  /** WebCodecs can't do it here: the controller uses MediaRecorder instead. */
  | { kind: 'unsupported'; message: string };

export const prerollStatus = createStore<PrerollStatus>({ kind: 'off' });

export function webCodecsSupported(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof WindowMSTP === 'function' && typeof Worker !== 'undefined';
}

interface Pending {
  id: string;
  sink: ClipSink | null;
  startedAt: number;
  mime: MimeChoice;
  bytes: number;
  writes: Promise<void>;
  /** Chunks that arrived before the sink existed (never, in practice). */
  early: ArrayBuffer[];
  done: Promise<ClipMeta | null>;
  resolve: (m: ClipMeta | null) => void;
  requested: StopReason | null;
}

export class WebCodecsRecorder {
  onClip: (meta: ClipMeta) => void = () => {};
  onUnexpectedStop: (reason: StopReason) => void = () => {};
  onRollover: (id: string | null) => void = () => {};

  private worker: Worker;
  private attached: { stream: MediaStream; tracks: MediaStreamTrack[] } | null = null;
  private clips = new Map<string, Pending>();
  /** The clip currently being recorded (others may still be flushing). */
  private current: string | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private sinkFactory: SinkFactory,
    private opts: EncoderSettings & { maxClipMs: number },
  ) {
    this.worker = new Worker(new URL('./encoder-worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<FromEncoder>) => this.onMessage(ev.data);
    this.worker.onerror = (e) => {
      console.error('Encoder worker crashed', e);
      prerollStatus.set({ kind: 'unsupported', message: `Encoder crashed: ${e.message}` });
    };
  }

  get recording(): boolean {
    return this.current !== null;
  }

  /** Usable for the next clip (attached and not reported unsupported). */
  get ready(): boolean {
    return this.attached !== null && prerollStatus.get().kind === 'buffering';
  }

  setOptions(o: Partial<EncoderSettings & { maxClipMs: number }>): void {
    const prevIdle = this.opts.idleFps;
    this.opts = { ...this.opts, ...o };
    if (this.attached && this.opts.idleFps !== prevIdle) this.send({ type: 'idle-fps', fps: this.opts.idleFps });
  }

  private lastBoost = 0;
  /** Motion seen (maybe not confirmed yet): encode at full rate for a few seconds. */
  boost(): void {
    if (!this.attached) return;
    const now = performance.now();
    if (now - this.lastBoost < 1000) return;
    this.lastBoost = now;
    this.send({ type: 'boost' });
  }

  private send(msg: ToEncoder, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  /** Start buffering frames from `stream` (call when armed). */
  attach(stream: MediaStream): void {
    if (this.attached?.stream === stream) return;
    this.detach();
    if (prerollStatus.get().kind === 'unsupported') return;
    const v = stream.getVideoTracks()[0];
    if (!v || !WindowMSTP) return;
    // Clones, so ending our pipeline never touches the preview / motion.
    const vClone = v.clone();
    const a = stream.getAudioTracks()[0];
    const aClone = a?.clone();
    try {
      const video = new WindowMSTP({ track: vClone }).readable as ReadableStream<VideoFrame>;
      const audio = aClone ? (new WindowMSTP({ track: aClone }).readable as ReadableStream<AudioData>) : undefined;
      this.send({ type: 'attach', video, audio, settings: this.opts }, audio ? [video, audio] : [video]);
      this.attached = { stream, tracks: aClone ? [vClone, aClone] : [vClone] };
      prerollStatus.set({ kind: 'buffering' });
    } catch (err) {
      vClone.stop();
      aClone?.stop();
      prerollStatus.set({ kind: 'unsupported', message: `Pre-roll unavailable: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  /** Stop buffering (disarmed / camera stopped). An open clip ends as 'disarmed'. */
  detach(): void {
    if (!this.attached) return;
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.maxTimer = null;
    // The worker ends an open clip as 'disarmed': we asked for that.
    const open = this.current ? this.clips.get(this.current) : undefined;
    if (open) open.requested ??= 'disarmed';
    this.current = null;
    this.send({ type: 'detach' });
    this.attached.tracks.forEach((t) => t.stop());
    this.attached = null;
    if (prerollStatus.get().kind === 'buffering') prerollStatus.set({ kind: 'off' });
  }

  /** Opens a clip starting `preRollMs` back. Returns its id. */
  start(_stream?: MediaStream, preRollMs = this.opts.preRollMs): string | null {
    if (this.current || !this.attached) return null;
    const id = crypto.randomUUID();
    let resolve!: (m: ClipMeta | null) => void;
    const done = new Promise<ClipMeta | null>((r) => (resolve = r));
    this.clips.set(id, {
      id,
      sink: null,
      startedAt: Date.now(),
      mime: { mimeType: 'video/mp4', ext: 'mp4', container: 'video/mp4' },
      bytes: 0,
      writes: Promise.resolve(),
      early: [],
      done,
      resolve,
      requested: null,
    });
    this.current = id;
    this.send({ type: 'start', id, preRollMs });
    this.maxTimer = setTimeout(() => this.rollover(), this.opts.maxClipMs);
    return id;
  }

  stop(reason: StopReason): Promise<ClipMeta | null> {
    const id = this.current;
    if (!id) return Promise.resolve(null);
    this.current = null;
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.maxTimer = null;
    const p = this.clips.get(id)!;
    p.requested = reason;
    this.send({ type: 'stop', id, reason });
    return p.done;
  }

  /** Max length: close this file and continue in the next, without a gap. */
  private rollover(): void {
    void this.stop('max-length');
    // Pre-roll 0: the next file starts at the latest keyframe, overlapping
    // the previous one by < 1 s instead of leaving a gap.
    this.onRollover(this.start(undefined, 0));
  }

  private onMessage(msg: FromEncoder): void {
    switch (msg.type) {
      case 'ready':
        prerollStatus.set({ kind: 'buffering', codec: msg.codec, audioProblem: msg.audioProblem });
        break;
      case 'unsupported':
        console.warn(msg.message);
        prerollStatus.set({ kind: 'unsupported', message: msg.message });
        break;
      case 'error':
        console.error('Encoder:', msg.message);
        break;
      case 'started': {
        const p = this.clips.get(msg.id);
        if (!p) return;
        p.startedAt = Date.now() - msg.offsetMs; // the clip begins before "now"
        p.mime = {
          mimeType: `video/mp4;codecs=${msg.codec}${msg.audioCodec ? `,${msg.audioCodec}` : ''}`,
          ext: 'mp4',
          container: 'video/mp4',
        };
        p.sink = this.sinkFactory(msg.id, p.startedAt, p.mime, { preRollMs: Math.round(msg.offsetMs) });
        for (const b of p.early.splice(0)) this.write(p, b);
        break;
      }
      case 'data': {
        const p = this.clips.get(msg.id);
        if (!p) return;
        if (p.sink) this.write(p, msg.bytes);
        else p.early.push(msg.bytes);
        break;
      }
      case 'done': {
        const p = this.clips.get(msg.id);
        if (!p) return;
        this.clips.delete(msg.id);
        const unexpected = p.requested === null;
        if (this.current === msg.id) {
          this.current = null;
          if (this.maxTimer) clearTimeout(this.maxTimer);
          this.maxTimer = null;
        }
        void this.finish(p, msg.durationMs, msg.reason).then(() => {
          if (unexpected) this.onUnexpectedStop(msg.reason);
        });
        break;
      }
    }
  }

  private write(p: Pending, bytes: ArrayBuffer): void {
    p.bytes += bytes.byteLength;
    const blob = new Blob([bytes]);
    // In order: the OPFS file is append-only.
    p.writes = p.writes.then(() => p.sink!.write(blob));
  }

  private async finish(p: Pending, durationMs: number, reason: StopReason): Promise<void> {
    if (!p.sink) {
      p.resolve(null); // stopped before the first keyframe: nothing was written
      return;
    }
    try {
      await p.writes;
      const meta: ClipMeta = { id: p.id, startedAt: p.startedAt, durationMs: Math.round(durationMs), bytes: p.bytes, mime: p.mime, reason };
      await p.sink.finish(meta);
      this.onClip(meta);
      p.resolve(meta);
    } catch (err) {
      console.error('Saving clip failed', err);
      p.resolve(null);
    }
  }
}
