// Camera stream lifecycle.
//
// Web-API facts this module is built around:
//  - getUserMedia() returns a MediaStream: video, plus the microphone only
//    when audio recording is switched on in Settings.
//  - Chrome for Android cuts camera capture when the screen locks (~15 s) or
//    the tab is backgrounded. The track either fires `mute` (temporarily no
//    frames) or `ended` (gone for good — must call getUserMedia again).
//  - track.stop() does NOT fire `ended`, so `ended` always means the browser /
//    OS killed it, never us.
//  - Once permission is granted, getUserMedia can be called again without a
//    user gesture, so we can auto-resume when the page becomes visible.
//    If that fails we fall back to a "tap to resume" state.

import { createStore } from '../store';
import {
  buildConstraints,
  clampZoom,
  defaultCameraOptions,
  describeCameraError,
  INSECURE_CONTEXT_MESSAGE,
  zoomRange,
  type CameraOptions,
  type ZoomRange,
} from './describe';

export interface StreamInfo {
  width?: number;
  height?: number;
  frameRate?: number;
  facingMode?: string;
  label: string;
  /** The stream carries a microphone track. */
  audio: boolean;
  /** Audio was asked for but couldn't be had (permission denied, no mic). */
  audioProblem?: string;
  /** Present when the camera's zoom can be controlled. */
  zoom?: ZoomRange & { value: number };
  /** False while the camera may still report a zoom range (see ZOOM_RECHECK_MS). */
  zoomChecked: boolean;
  /** The chosen zoom couldn't be set; the camera runs without it. */
  zoomProblem?: string;
}

export type CameraStatus =
  | { kind: 'off' }
  | { kind: 'starting' }
  /** muted = the browser temporarily stopped delivering frames. */
  | { kind: 'live'; stream: MediaStream; info: StreamInfo; muted: boolean }
  /** Was running, then the browser/OS ended it. Wants to be resumed. */
  | { kind: 'stopped'; reason: string }
  /** getUserMedia failed. */
  | { kind: 'error'; message: string };

export const camera = createStore<CameraStatus>({ kind: 'off' });

let current: MediaStream | null = null;
let options: CameraOptions = defaultCameraOptions;
/** Bumped on every start/stop so a slow getUserMedia can't win a race. */
let seq = 0;
/** Set when audio was requested but the camera had to start without it. */
let audioProblem: string | null = null;

// --- zoom state (see "zoom" section below) ---
/** Ask for zoom control when opening the camera (owner tapped Enable zoom). */
let zoomWanted = false;
/** Last requested zoom level; re-applied whenever the camera (re)starts. */
let zoomValue = 1;
let zoomProblem: string | null = null;
let zoomChecked = false;
/** Re-publishes the live status with fresh track info. */
let refreshLive: () => void = () => {};

/**
 * New options (from Settings). A running camera restarts with them; the
 * caller makes sure that doesn't happen mid-recording.
 */
export function setCameraOptions(o: CameraOptions): void {
  if (JSON.stringify(o) === JSON.stringify(options)) return;
  options = o;
  const k = camera.get().kind;
  if (k === 'live' || k === 'starting') void restartCamera();
}

export function getCameraOptions(): CameraOptions {
  return options;
}

/**
 * getUserMedia, falling back to video only when the microphone is refused or
 * missing: a security camera without sound beats no camera at all. Likewise
 * without zoom control; the two fall back independently.
 */
async function openStream(opts: CameraOptions): Promise<MediaStream> {
  audioProblem = null;
  const open = async (o: CameraOptions) => {
    if (zoomWanted) {
      try {
        return await navigator.mediaDevices.getUserMedia(buildConstraints(o, true));
      } catch {
        /* zoom control refused (or the camera failed): try without it */
      }
    }
    return navigator.mediaDevices.getUserMedia(buildConstraints(o));
  };
  try {
    return await open(opts);
  } catch (err) {
    if (!opts.audio) throw err;
    const stream = await open({ ...opts, audio: false });
    const name = err instanceof DOMException ? err.name : '';
    audioProblem =
      name === 'NotAllowedError'
        ? 'Microphone permission denied — recording without sound.'
        : 'No usable microphone — recording without sound.';
    return stream;
  }
}

function release(): void {
  current?.getTracks().forEach((t) => t.stop());
  current = null;
}

function infoOf(stream: MediaStream, track: MediaStreamTrack): StreamInfo {
  const s = track.getSettings() as MediaTrackSettings & { zoom?: number };
  const range = rangeOf(track);
  return {
    audio: stream.getAudioTracks().length > 0,
    audioProblem: audioProblem ?? undefined,
    width: s.width,
    height: s.height,
    frameRate: s.frameRate,
    facingMode: s.facingMode,
    label: track.label,
    zoom: range ? { ...range, value: s.zoom ?? clampZoom(zoomValue, range) } : undefined,
    zoomChecked: zoomChecked || range !== null,
    zoomProblem: zoomProblem ?? undefined,
  };
}

function attach(stream: MediaStream): void {
  current = stream;
  const track = stream.getVideoTracks()[0];
  if (!track) {
    release();
    camera.set({ kind: 'error', message: 'The camera returned no video track.' });
    return;
  }

  const setLive = () => {
    if (current !== stream) return;
    camera.set({ kind: 'live', stream, info: infoOf(stream, track), muted: track.muted });
  };

  refreshLive = setLive;
  zoomChecked = false;
  setTimeout(() => {
    if (current !== stream) return;
    zoomChecked = true;
    setLive();
  }, ZOOM_RECHECK_MS);

  track.addEventListener('mute', setLive);
  track.addEventListener('unmute', setLive);
  track.addEventListener('ended', () => {
    if (current !== stream) return;
    release();
    camera.set({
      kind: 'stopped',
      reason: document.hidden
        ? 'The camera was stopped because the app went to the background or the screen locked.'
        : 'The camera stream ended unexpectedly (another app may have taken the camera).',
    });
    maybeAutoResume();
  });

  setLive();
}

/** Starts (or restarts) the camera. Resolves true when live. */
export async function startCamera(opts: CameraOptions = options): Promise<boolean> {
  options = opts;
  const s = camera.get();
  if (s.kind === 'live' && current?.getVideoTracks()[0]?.readyState === 'live') return true;

  const mySeq = ++seq;
  release();
  camera.set({ kind: 'starting' });

  if (!navigator.mediaDevices?.getUserMedia) {
    camera.set({ kind: 'error', message: INSECURE_CONTEXT_MESSAGE });
    return false;
  }
  try {
    const stream = await openStream(opts);
    if (mySeq !== seq) {
      // stopCamera() or another start happened while we waited.
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    // Zoom first, then publish 'live': motion detection and pre-roll must not
    // start on the un-zoomed picture.
    await restoreZoom(stream);
    if (mySeq !== seq) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    if (stream.getVideoTracks()[0]?.readyState === 'ended') {
      // Died while we waited, before attach() could listen for `ended`.
      stream.getTracks().forEach((t) => t.stop());
      camera.set({ kind: 'stopped', reason: 'The camera stream ended unexpectedly.' });
      return false;
    }
    attach(stream);
    return camera.get().kind === 'live';
  } catch (err) {
    if (mySeq === seq) camera.set({ kind: 'error', message: describeCameraError(err) });
    return false;
  }
}

/** Stop and start again, even if the stream looks live (e.g. frames stalled). */
export function restartCamera(): Promise<boolean> {
  seq++;
  release();
  camera.set({ kind: 'off' });
  return startCamera();
}

export function stopCamera(): void {
  seq++;
  release();
  camera.set({ kind: 'off' });
}

/** Whether camera permission is already granted (no prompt will appear). */
export async function cameraPermission(): Promise<PermissionState | 'unknown'> {
  try {
    const p = await navigator.permissions.query({ name: 'camera' as PermissionName });
    return p.state;
  } catch {
    return 'unknown';
  }
}

// --- zoom ------------------------------------------------------------------
// The camera's own zoom, set with applyConstraints on the live track. It acts
// on the camera itself, so the preview, motion detection and recording (which
// use clones of the track) should all get the zoomed picture, at no extra
// per-frame cost.
//  - Chrome fills in the zoom range a moment after getUserMedia resolves, so
//    a missing range right at the start isn't final.
//  - Zoom must be sent alone: Chrome refuses to mix it with size/fps.
//  - It only works while the page is visible.
const ZOOM_RECHECK_MS = 1500;
const ZOOM_APPLY_TIMEOUT_MS = 2000;
const ZOOM_SETTLE_MS = 300;

function rangeOf(track: MediaStreamTrack): ZoomRange | null {
  return zoomRange(track.getCapabilities?.());
}

async function waitForRange(track: MediaStreamTrack): Promise<ZoomRange | null> {
  const end = performance.now() + ZOOM_RECHECK_MS;
  for (;;) {
    const r = rangeOf(track);
    if (r || track.readyState === 'ended' || performance.now() >= end) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
}

async function applyZoom(track: MediaStreamTrack, range: ZoomRange, value: number): Promise<void> {
  const zoom = clampZoom(value, range);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      track.applyConstraints({ advanced: [{ zoom } as MediaTrackConstraintSet] }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), ZOOM_APPLY_TIMEOUT_MS);
      }),
    ]);
    zoomProblem = null;
  } catch (err) {
    console.warn('Setting zoom failed', err);
    zoomProblem = 'Zoom could not be set';
  } finally {
    clearTimeout(timer);
  }
}

/** Puts a freshly opened camera at the chosen zoom. Never throws. */
async function restoreZoom(stream: MediaStream): Promise<void> {
  zoomProblem = null;
  const track = stream.getVideoTracks()[0];
  if (!track || zoomValue === 1) return; // 1× is how cameras start
  const range = await waitForRange(track);
  if (range) {
    await applyZoom(track, range, zoomValue);
    // Let un-zoomed frames still in the pipeline pass before anyone looks:
    // they would read as motion and start a false recording while armed.
    await new Promise((r) => setTimeout(r, ZOOM_SETTLE_MS));
  } else zoomProblem = 'Zoom could not be restored';
}

let zoomBusy = false;
let zoomPending = false;

/**
 * Zoom the running camera. Safe to call for every slider step: one request
 * runs at a time and only the newest value is sent after it.
 */
export async function setZoom(value: number): Promise<void> {
  zoomValue = value;
  zoomPending = true;
  if (zoomBusy) return;
  zoomBusy = true;
  try {
    while (zoomPending) {
      zoomPending = false;
      const track = current?.getVideoTracks()[0];
      const range = track && rangeOf(track);
      if (track && range) await applyZoom(track, range, zoomValue);
    }
  } finally {
    zoomBusy = false;
  }
  refreshLive();
}

/** Saved zoom settings. Applies a changed level without restarting the camera. */
export function setZoomPreference(enabled: boolean, value: number): void {
  zoomWanted = enabled;
  if (value !== zoomValue) void setZoom(value);
}

/** Whether this browser knows about camera zoom at all. */
export function zoomKnown(): boolean {
  const c = navigator.mediaDevices?.getSupportedConstraints?.() as { zoom?: boolean } | undefined;
  return c?.zoom === true;
}

/**
 * Reopens the camera asking for zoom control (may show a permission prompt).
 * True if the camera then offers zoom.
 */
export async function enableZoom(): Promise<boolean> {
  zoomWanted = true;
  let ok = false;
  if (await restartCamera()) {
    const track = current?.getVideoTracks()[0];
    ok = !!track && (await waitForRange(track)) !== null;
  }
  if (!ok) zoomWanted = false;
  refreshLive();
  return ok;
}

// --- auto-resume -----------------------------------------------------------
// Limited to one attempt per 30 s so a camera that dies right after starting
// can't put us in a tight restart loop; after that the user taps to resume.
const AUTO_RESUME_MIN_INTERVAL_MS = 30_000;
let lastAutoResume = -Infinity;

function maybeAutoResume(): void {
  if (document.visibilityState !== 'visible') return; // retried on visibilitychange
  if (camera.get().kind !== 'stopped') return;
  const now = performance.now();
  if (now - lastAutoResume < AUTO_RESUME_MIN_INTERVAL_MS) return;
  lastAutoResume = now;
  void startCamera();
}

/** Install page-level listeners. Call once at startup. */
export function initCamera(): void {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // The track can die while hidden without us seeing `ended` until now;
    // check it directly as well.
    const s = camera.get();
    if (s.kind === 'live' && s.stream.getVideoTracks()[0]?.readyState === 'ended') {
      release();
      camera.set({ kind: 'stopped', reason: 'The camera was stopped while the app was in the background.' });
    }
    maybeAutoResume();
  });
}
