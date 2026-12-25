/// <reference lib="webworker" />
// Motion worker: pulls frames from the camera, downsizes them on an
// OffscreenCanvas, and runs the detector — all off the main thread.
//
// Frames arrive as a ReadableStream<VideoFrame> (MediaStreamTrackProcessor).
// The camera delivers ~30 fps; we analyze one frame every `intervalMs`
// (~5/s) and close the rest immediately. VideoFrames hold GPU/camera
// buffers, so every frame MUST be closed or the camera stalls.

import { analyze, createDetector, motionBox, resetDetector, sensitivityToParams, toGray, workingSize, type Box, type Detector } from './detector';
import type { FromWorker, ToWorker, WorkerTrack } from './protocol';
import { createZoneGrid, rasterize, type ZoneGrid } from './zones';

declare const self: DedicatedWorkerGlobalScope;

let params = sensitivityToParams(5);
let intervalMs = 200;
let zones: ZoneGrid = createZoneGrid();
let overlay = false;

let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let ownTrack: WorkerTrack | null = null;

// The lib's MediaStreamTrackProcessorInit lacks `track`; this is the real
// shape. Looked up lazily: not every browser exposes it in workers.
type TrackProcessorCtor = new (init: { track: WorkerTrack }) => { readable: ReadableStream<VideoFrame> };
const trackProcessor = () =>
  (globalThis as { MediaStreamTrackProcessor?: TrackProcessorCtor }).MediaStreamTrackProcessor;
let generation = 0;

// Per-size state, rebuilt when the camera resolution/orientation changes.
let detector: Detector | null = null;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let gray: Uint8Array = new Uint8Array(0);
let mask: Uint8Array | null = null;

// --- Thumbnail picking -------------------------------------------------------
// While a session runs, every analyzed frame with a higher motion score than
// the best so far is drawn (small) onto a canvas; at the end the moving area
// is outlined and the canvas becomes the clip's JPEG thumbnail. Uses the
// frames this worker already has, so no extra camera access is needed.
const THUMB_WIDTH = 320;
const THUMB_WINDOW_MS = 3000;
/** Boxes covering nearly the whole frame (camera shake, light) aren't outlined. */
const MAX_OUTLINE_AREA = 0.9;
interface ThumbSession {
  id: string;
  best: number;
  canvas: OffscreenCanvas | null;
  box: Box | null;
  timer: ReturnType<typeof setTimeout>;
}
let thumb: ThumbSession | null = null;

function startThumb(id: string): void {
  if (thumb) void finishThumb();
  thumb = { id, best: -1, canvas: null, box: null, timer: setTimeout(() => void finishThumb(), THUMB_WINDOW_MS) };
}

function considerThumb(frame: VideoFrame, score: number, changed: Uint8Array, w: number, h: number): void {
  const t = thumb;
  if (!t || score <= t.best) return;
  t.best = score;
  const tw = THUMB_WIDTH;
  const th = Math.max(1, Math.round((frame.displayHeight / frame.displayWidth) * tw));
  if (!t.canvas || t.canvas.height !== th) t.canvas = new OffscreenCanvas(tw, th);
  t.canvas.getContext('2d')!.drawImage(frame, 0, 0, tw, th);
  t.box = motionBox(changed, w, h, mask);
}

async function finishThumb(): Promise<void> {
  const t = thumb;
  if (!t) return;
  thumb = null;
  clearTimeout(t.timer);
  let jpeg: Blob | null = null;
  try {
    if (t.canvas) {
      const b = t.box;
      if (b && b.w * b.h < MAX_OUTLINE_AREA) {
        const c = t.canvas.getContext('2d')!;
        const W = t.canvas.width, H = t.canvas.height;
        const lw = Math.max(2, Math.round(W / 120));
        const x = Math.max(lw / 2, b.x * W), y = Math.max(lw / 2, b.y * H);
        const w = Math.min(W - lw / 2, (b.x + b.w) * W) - x, h = Math.min(H - lw / 2, (b.y + b.h) * H) - y;
        // Dark halo under an amber line: visible on bright and dark scenes.
        c.lineJoin = 'round';
        c.strokeStyle = 'rgba(0,0,0,0.55)';
        c.lineWidth = lw + 2;
        c.strokeRect(x, y, w, h);
        c.strokeStyle = '#ffb020';
        c.lineWidth = lw;
        c.strokeRect(x, y, w, h);
      }
      jpeg = await t.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
    }
  } catch {
    jpeg = null; // the main thread falls back to a plain frame grab
  }
  post({ type: 'thumb', id: t.id, jpeg });
}

function post(msg: FromWorker, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

function ensureSize(srcW: number, srcH: number): void {
  const { width, height } = workingSize(srcW, srcH);
  if (detector && detector.width === width && detector.height === height) return;
  detector = createDetector(width, height);
  canvas = new OffscreenCanvas(width, height);
  // willReadFrequently: keep the canvas in CPU memory, since we call
  // getImageData every check (avoids a GPU→CPU readback each time).
  ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  gray = new Uint8Array(width * height);
  mask = rasterize(zones, width, height);
}

function process(frame: VideoFrame): void {
  ensureSize(frame.displayWidth, frame.displayHeight);
  const d = detector!;
  const c = ctx!;
  // drawImage with a smaller destination = hardware downscale; the
  // averaging also smooths away much of the per-pixel sensor noise.
  c.drawImage(frame, 0, 0, d.width, d.height);
  const img = c.getImageData(0, 0, d.width, d.height);
  toGray(img.data, gray);

  const heat = overlay || thumb ? new Uint8Array(d.width * d.height) : null;
  const r = analyze(d, gray, params, mask, heat);
  if (thumb && heat) considerThumb(frame, r.score, heat, d.width, d.height);
  post(
    { type: 'result', score: r.score, motion: r.motion, width: d.width, height: d.height, heat: overlay ? heat?.buffer : undefined },
    overlay && heat ? [heat.buffer] : [],
  );
}

async function run(readable: ReadableStream<VideoFrame>, gen: number): Promise<void> {
  const r = readable.getReader();
  reader = r;
  let last = -Infinity;
  try {
    for (;;) {
      const { value: frame, done } = await r.read();
      if (done || gen !== generation) {
        frame?.close();
        break;
      }
      try {
        const now = performance.now();
        if (now - last >= intervalMs) {
          last = now;
          process(frame);
        }
      } finally {
        frame.close();
      }
    }
    if (gen === generation) post({ type: 'ended' });
  } catch (err) {
    if (gen === generation) post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
}

function stop(): void {
  generation++;
  void finishThumb(); // camera gone: send what we have
  void reader?.cancel().catch(() => {});
  reader = null;
  ownTrack?.stop();
  ownTrack = null;
  detector = null; // fresh background model next start
}

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data;
  switch (msg.type) {
    case 'start': {
      stop();
      const gen = generation;
      let readable = msg.readable;
      if (msg.track) {
        ownTrack = msg.track;
        const Processor = trackProcessor();
        if (!Processor) {
          post({ type: 'error', message: 'MediaStreamTrackProcessor is not available in workers.' });
          return;
        }
        readable = new Processor({ track: msg.track }).readable;
      }
      if (!readable) {
        post({ type: 'error', message: 'No video source given to the motion worker.' });
        return;
      }
      void run(readable, gen);
      break;
    }
    case 'stop':
      stop();
      break;
    case 'reset':
      if (detector) resetDetector(detector);
      break;
    case 'params':
      params = msg.params;
      intervalMs = msg.intervalMs;
      break;
    case 'zones':
      zones = msg.zones;
      if (detector) mask = rasterize(zones, detector.width, detector.height);
      break;
    case 'overlay':
      overlay = msg.on;
      break;
    case 'thumb-start':
      startThumb(msg.id);
      break;
  }
};
