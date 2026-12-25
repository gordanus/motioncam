// Pure helpers for the camera: constraint building and turning getUserMedia
// failures into messages a person can act on. No DOM access — unit tested.

export type FacingMode = 'environment' | 'user';

export interface CameraOptions {
  facingMode: FacingMode;
  width: number;
  height: number;
  frameRate: number;
  /** Also capture the microphone (off by default — see README privacy note). */
  audio: boolean;
}

export type Resolution = '480p' | '720p' | '1080p';

/**
 * Resolution presets with the recording bitrate that suits each. Size per
 * recorded minute ≈ bitrate × 60 / 8: 480p ≈ 9 MB, 720p ≈ 19 MB, 1080p ≈ 38 MB.
 * 720p is the default: readable faces at room scale at a sane file size.
 */
export const RESOLUTIONS: Record<Resolution, { width: number; height: number; videoBitsPerSecond: number }> = {
  '480p': { width: 854, height: 480, videoBitsPerSecond: 1_200_000 },
  '720p': { width: 1280, height: 720, videoBitsPerSecond: 2_500_000 },
  '1080p': { width: 1920, height: 1080, videoBitsPerSecond: 5_000_000 },
};

export const FRAME_RATES = [15, 24, 30] as const;
export type FrameRate = (typeof FRAME_RATES)[number];

/** Recorded megabytes per minute for a preset (video only; audio adds ~1 MB). */
export function mbPerMinute(r: Resolution): number {
  return Math.round((RESOLUTIONS[r].videoBitsPerSecond * 60) / 8 / 1e6);
}

export function cameraOptions(facingMode: FacingMode, resolution: Resolution, frameRate: number, audio: boolean): CameraOptions {
  const { width, height } = RESOLUTIONS[resolution];
  return { facingMode, width, height, frameRate, audio };
}

export const defaultCameraOptions: CameraOptions = cameraOptions('environment', '720p', 30, false);

/**
 * Everything is `ideal`, never `exact`: an `exact` constraint the device
 * can't meet makes getUserMedia reject with OverconstrainedError, while
 * `ideal` just gets the closest match (e.g. a laptop webcam has no
 * "environment" camera but should still work for development).
 * Audio only when opted in. Echo cancellation / noise suppression are for
 * calls; for a room recording they would cut quiet sounds, so they're off.
 */
export function buildConstraints(o: CameraOptions, withZoom = false): MediaStreamConstraints {
  return {
    audio: o.audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: true } : false,
    video: {
      facingMode: { ideal: o.facingMode },
      width: { ideal: o.width },
      height: { ideal: o.height },
      frameRate: { ideal: o.frameRate },
      // Asks for permission to control zoom; it doesn't set a zoom level.
      // (TypeScript's DOM types don't know `zoom`.)
      ...(withZoom ? ({ zoom: true } as MediaTrackConstraints) : {}),
    },
  };
}

// --- Zoom ---------------------------------------------------------------------
export interface ZoomRange {
  min: number;
  max: number;
  step: number;
}

/** The camera's zoom range from track.getCapabilities(), or null if it has none. */
export function zoomRange(capabilities: unknown): ZoomRange | null {
  const z = (capabilities as { zoom?: Partial<ZoomRange> } | null | undefined)?.zoom;
  const min = Number(z?.min);
  const max = Number(z?.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
  const step = Number(z?.step);
  return { min, max, step: step > 0 ? step : 0.1 };
}

export function clampZoom(value: number, r: ZoomRange): number {
  return Math.min(r.max, Math.max(r.min, value));
}

export const INSECURE_CONTEXT_MESSAGE =
  'Camera API unavailable: the page must be opened over HTTPS or via http://localhost.';

/** Maps a getUserMedia rejection to a human-readable, actionable message. */
export function describeCameraError(err: unknown): string {
  const name = typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : '';
  switch (name) {
    case 'NotAllowedError':
      return 'Camera permission denied. In Chrome tap the icon left of the address → Permissions → Camera → Allow, then try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No suitable camera was found on this device.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera could not be started — another app may be using it. Close other camera apps and try again.';
    case 'SecurityError':
      return INSECURE_CONTEXT_MESSAGE;
    default: {
      const msg = err instanceof Error ? err.message : String(err);
      return `The camera could not be started: ${msg || 'unknown error'}.`;
    }
  }
}
