// Messages between the main thread (webcodecs-recorder.ts) and the encoder
// worker (encoder-worker.ts). Times in ms unless noted.
import type { StopReason } from './stop-reason';

export interface EncoderSettings {
  /** Video bitrate, bit/s (from the resolution preset). */
  bitrate: number;
  /** Expected camera frame rate (encoder hint). */
  frameRate: number;
  /** How far back clips start. 0 = from the latest keyframe (≤ 1 s). */
  preRollMs: number;
  /**
   * Power saver: while nothing moves (no clip, no recent boost), encode only
   * this many frames per second. null = always full rate.
   */
  idleFps: number | null;
}

export type ToEncoder =
  /**
   * Begin encoding into the pre-roll buffer. `video` is the VideoFrame stream
   * of a cloned camera track; `audio` the AudioData stream of a cloned mic
   * track, when sound is on.
   */
  | { type: 'attach'; video: ReadableStream<VideoFrame>; audio?: ReadableStream<AudioData>; settings: EncoderSettings }
  /** Stop encoding and drop the buffer (any open clip ends as 'disarmed'). */
  | { type: 'detach' }
  /** Open a clip that starts `preRollMs` back (or later, if the buffer is shorter). */
  | { type: 'start'; id: string; preRollMs: number }
  | { type: 'stop'; id: string; reason: StopReason }
  /** Something moved: encode at full rate for the next few seconds. */
  | { type: 'boost' }
  /** Power-saver setting changed while attached. */
  | { type: 'idle-fps'; fps: number | null };

export type FromEncoder =
  /** Encoder configured; `codec` is the WebCodecs codec string in use. */
  | { type: 'ready'; codec: string; audioCodec: string | null; audioProblem?: string }
  /** Clip opened. It begins `offsetMs` before the moment `start` was handled. */
  | { type: 'started'; id: string; offsetMs: number; codec: string; audioCodec: string | null }
  /** Bytes of the MP4 file, in order (append-only). */
  | { type: 'data'; id: string; bytes: ArrayBuffer }
  /** Clip finished (after the last `data`). */
  | { type: 'done'; id: string; durationMs: number; reason: StopReason }
  /** WebCodecs can't encode this camera's video at all: use MediaRecorder. */
  | { type: 'unsupported'; message: string }
  | { type: 'error'; message: string };
