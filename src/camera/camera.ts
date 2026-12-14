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
  defaultCameraOptions,
  describeCameraError,
  INSECURE_CONTEXT_MESSAGE,
  type CameraOptions,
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
 * missing: a security camera without sound beats no camera at all.
 */
async function openStream(opts: CameraOptions): Promise<MediaStream> {
  audioProblem = null;
  try {
    return await navigator.mediaDevices.getUserMedia(buildConstraints(opts));
  } catch (err) {
    if (!opts.audio) throw err;
    const stream = await navigator.mediaDevices.getUserMedia(buildConstraints({ ...opts, audio: false }));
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
  const s = track.getSettings();
  return {
    audio: stream.getAudioTracks().length > 0,
    audioProblem: audioProblem ?? undefined,
    width: s.width,
    height: s.height,
    frameRate: s.frameRate,
    facingMode: s.facingMode,
    label: track.label,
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
