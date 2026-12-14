// Pure helpers for the camera: constraint building and turning getUserMedia
// failures into messages a person can act on. No DOM access — unit tested.

export type FacingMode = 'environment' | 'user';

export interface CameraOptions {
  facingMode: FacingMode;
  width: number;
  height: number;
  frameRate: number;
}

// 720p is a good balance for a security cam: readable faces at room scale,
// ~15–30 MB/min as H.264. Settings UI for these arrives in Milestone 8.
export const defaultCameraOptions: CameraOptions = {
  facingMode: 'environment',
  width: 1280,
  height: 720,
  frameRate: 30,
};

/**
 * Everything is `ideal`, never `exact`: an `exact` constraint the device
 * can't meet makes getUserMedia reject with OverconstrainedError, while
 * `ideal` just gets the closest match (e.g. a laptop webcam has no
 * "environment" camera but should still work for development).
 * Audio is always off here; recording audio is a separate opt-in later.
 */
export function buildConstraints(o: CameraOptions): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      facingMode: { ideal: o.facingMode },
      width: { ideal: o.width },
      height: { ideal: o.height },
      frameRate: { ideal: o.frameRate },
    },
  };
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
