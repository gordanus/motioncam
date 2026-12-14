import { describe, expect, it } from 'vitest';
import {
  buildConstraints,
  defaultCameraOptions,
  describeCameraError,
  INSECURE_CONTEXT_MESSAGE,
} from '../src/camera/describe';

describe('buildConstraints', () => {
  it('asks for video only, with ideal (not exact) values', () => {
    const c = buildConstraints(defaultCameraOptions);
    expect(c.audio).toBe(false);
    expect(c.video).toEqual({
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    });
  });

  it('honours the front camera option', () => {
    const c = buildConstraints({ ...defaultCameraOptions, facingMode: 'user' });
    expect((c.video as MediaTrackConstraints).facingMode).toEqual({ ideal: 'user' });
  });
});

describe('describeCameraError', () => {
  const err = (name: string, message = '') => new DOMException(message, name);

  it('explains permission denial with how to fix it', () => {
    expect(describeCameraError(err('NotAllowedError'))).toMatch(/permission denied.*Allow/i);
  });

  it('covers missing / unsatisfiable camera', () => {
    expect(describeCameraError(err('NotFoundError'))).toMatch(/no suitable camera/i);
    expect(describeCameraError(err('OverconstrainedError'))).toMatch(/no suitable camera/i);
  });

  it('covers camera busy', () => {
    expect(describeCameraError(err('NotReadableError'))).toMatch(/another app/i);
  });

  it('covers insecure context', () => {
    expect(describeCameraError(err('SecurityError'))).toBe(INSECURE_CONTEXT_MESSAGE);
  });

  it('falls back to the raw message for unknown errors', () => {
    expect(describeCameraError(new Error('boom'))).toBe('The camera could not be started: boom.');
    expect(describeCameraError(undefined)).toMatch(/could not be started/);
  });
});
