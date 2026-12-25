// Main-thread side of motion detection: feeds the camera to the worker,
// pushes settings, and publishes results (level, motion flag, overlay map).
// Heavy lifting happens in worker.ts; this file only moves handles around.

import { camera } from '../camera/camera';
import { settings } from '../settings';
import { createStore } from '../store';
import { sensitivityToParams } from './detector';
import type { FromWorker, ToWorker } from './protocol';
import { decodeZones, encodeZones, type ZoneGrid } from './zones';

/** ~5 checks per second, per the design: plenty to catch a person walking. */
export const CHECK_INTERVAL_MS = 200;
/** No result for this long while the camera claims to be live = stalled. */
const STALL_MS = 5000;

export interface MotionState {
  status: 'off' | 'running' | 'unsupported' | 'error';
  /** Latest fraction of changed pixels (0–1). */
  score: number;
  /** Latest single-check verdict (not debounced — that's the recorder's job). */
  motion: boolean;
  /** Current areaThreshold, so the UI can draw the trigger line. */
  threshold: number;
  /** Frames stopped arriving although the camera is "live". */
  stalled: boolean;
  message?: string;
  /** Increments once per analyzed frame, so consumers can tell checks apart. */
  seq: number;
}

export const motion = createStore<MotionState>({
  status: 'off',
  score: 0,
  motion: false,
  threshold: sensitivityToParams(settings.get().sensitivity).areaThreshold,
  stalled: false,
  seq: 0,
});

export type HeatListener = (heat: Uint8Array, width: number, height: number) => void;
const heatListeners = new Set<HeatListener>();

/** Receive the changed-pixel map on every check (overlay drawing). */
export function onHeat(fn: HeatListener): () => void {
  heatListeners.add(fn);
  sendOverlayFlag();
  return () => {
    heatListeners.delete(fn);
    sendOverlayFlag();
  };
}

let worker: Worker | null = null;
let feeding: { stream: MediaStream; track: MediaStreamTrack } | null = null;
let lastResultAt = 0;

// Ignore zones: painted on the Live screen, saved in localStorage, sent to
// the worker whenever they change.
const ZONES_KEY = 'motioncam.zones.v1';
function loadZones(): ZoneGrid {
  try {
    return decodeZones(localStorage.getItem(ZONES_KEY));
  } catch {
    return decodeZones(null);
  }
}
export const ignoreZones = createStore<ZoneGrid>(loadZones());
ignoreZones.subscribe((z) => {
  send({ type: 'zones', zones: z });
  try {
    localStorage.setItem(ZONES_KEY, encodeZones(z));
  } catch {
    /* not persisted */
  }
});

function send(msg: ToWorker, transfer: Transferable[] = []): void {
  worker?.postMessage(msg, transfer);
}

function sendParams(): void {
  const params = sensitivityToParams(settings.get().sensitivity);
  send({ type: 'params', params, intervalMs: CHECK_INTERVAL_MS });
  motion.set((m) => ({ ...m, threshold: params.areaThreshold }));
}

function sendOverlayFlag(): void {
  send({ type: 'overlay', on: heatListeners.size > 0 && settings.get().showMotionOverlay });
}

export function setZones(z: ZoneGrid): void {
  ignoreZones.set(z);
}

// MediaStreamTrackProcessor isn't in TypeScript's DOM lib (the spec exposes
// it to workers), but Chrome also provides it on Window.
type MSTPCtor = new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> };
const WindowMSTP = (globalThis as { MediaStreamTrackProcessor?: MSTPCtor }).MediaStreamTrackProcessor;

function startFeeding(stream: MediaStream): void {
  stopFeeding();
  const src = stream.getVideoTracks()[0];
  if (!src || !worker) return;

  // A clone, so stopping/cancelling our pipeline never affects the preview
  // or (later) the MediaRecorder, which keep using the original track.
  const track = src.clone();
  feeding = { stream, track };
  try {
    if (WindowMSTP) {
      // Chrome path: build the frame stream here, hand the stream to the
      // worker (ReadableStreams are transferable). Frames never touch the
      // main thread's JS.
      const readable = new WindowMSTP({ track }).readable;
      send({ type: 'start', readable }, [readable]);
    } else {
      // Standard path: transfer the track; the worker makes the processor.
      send({ type: 'start', track }, [track]);
    }
    lastResultAt = performance.now();
    motion.set((m) => ({ ...m, status: 'running', stalled: false, message: undefined }));
  } catch (err) {
    track.stop();
    feeding = null;
    motion.set((m) => ({
      ...m,
      status: 'unsupported',
      message: `Motion detection is not supported in this browser (${err instanceof Error ? err.message : String(err)}). Use current Chrome for Android.`,
    }));
  }
}

function stopFeeding(): void {
  if (!feeding) return;
  send({ type: 'stop' });
  feeding.track.stop();
  feeding = null;
  motion.set((m) => ({ ...m, status: m.status === 'running' ? 'off' : m.status, score: 0, motion: false, stalled: false }));
}

const thumbWaiters = new Map<string, (jpeg: Blob | null) => void>();

/**
 * Thumbnail for clip `id`: the frame with the most motion over the next ~3 s,
 * with the moving area outlined (picked in the worker). Null if motion
 * detection isn't running or nothing arrives in time; then use a plain grab.
 */
export function captureMotionThumbnail(id: string): Promise<Blob | null> {
  if (!worker || !feeding) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(null), 5000);
    const done = (jpeg: Blob | null) => {
      clearTimeout(timer);
      thumbWaiters.delete(id);
      resolve(jpeg);
    };
    thumbWaiters.set(id, done);
    send({ type: 'thumb-start', id });
  });
}

function onMessage(ev: MessageEvent<FromWorker>): void {
  const msg = ev.data;
  switch (msg.type) {
    case 'result': {
      lastResultAt = performance.now();
      motion.set((m) => ({ ...m, score: msg.score, motion: msg.motion, stalled: false, seq: m.seq + 1 }));
      if (msg.heat) {
        const heat = new Uint8Array(msg.heat);
        for (const fn of heatListeners) fn(heat, msg.width, msg.height);
      }
      break;
    }
    case 'thumb':
      thumbWaiters.get(msg.id)?.(msg.jpeg);
      break;
    case 'ended':
      // Our cloned track ended (camera stopped). camera.ts reports why.
      feeding = null;
      motion.set((m) => ({ ...m, status: 'off', score: 0, motion: false }));
      break;
    case 'error':
      motion.set((m) => ({ ...m, status: 'error', message: `Motion detection failed: ${msg.message}` }));
      break;
  }
}

/** Start the worker and follow the camera. Call once at startup. */
export function initMotion(): void {
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = onMessage;
  worker.onerror = (e) => motion.set((m) => ({ ...m, status: 'error', message: `Motion worker crashed: ${e.message}` }));
  sendParams();
  sendOverlayFlag();
  send({ type: 'zones', zones: ignoreZones.get() });

  settings.subscribe((s, prev) => {
    if (s.sensitivity !== prev.sensitivity) sendParams();
    if (s.showMotionOverlay !== prev.showMotionOverlay) sendOverlayFlag();
  });

  // Zooming changes the whole picture: drop the learned background, and once
  // more shortly after, since the lens can still be moving when it reports done.
  // 400 ms = 2 checks, so a leftover frame can't reach the 3 that start a clip.
  let lastZoom: number | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const followZoom = (zoom: number | undefined) => {
    if (zoom === lastZoom) return;
    lastZoom = zoom;
    send({ type: 'reset' });
    clearTimeout(settle);
    settle = setTimeout(() => send({ type: 'reset' }), 400);
  };

  const follow = () => {
    const c = camera.get();
    if (c.kind === 'live') {
      followZoom(c.info.zoom?.value);
      if (feeding?.stream !== c.stream) startFeeding(c.stream);
    } else {
      lastZoom = undefined; // a new stream settles its zoom again
      stopFeeding();
    }
  };
  camera.subscribe(follow);
  follow();

  // Watchdog: a camera can silently stop delivering frames without firing
  // mute/ended. If no result arrives for STALL_MS, say so.
  setInterval(() => {
    const c = camera.get();
    const m = motion.get();
    const stalled =
      m.status === 'running' && c.kind === 'live' && !c.muted && performance.now() - lastResultAt > STALL_MS;
    if (stalled !== m.stalled) motion.set({ ...m, stalled });
  }, 1000);
}
