import { describe, expect, it } from 'vitest';
import {
  buildConstraints,
  clampZoom,
  zoomRange,
  cameraOptions,
  mbPerMinute,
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

describe('camera options', () => {
  it('maps resolution presets to sizes and builds audio constraints only when asked', () => {
    const o = cameraOptions('user', '1080p', 15, true);
    expect(o).toEqual({ facingMode: 'user', width: 1920, height: 1080, frameRate: 15, audio: true });
    const c = buildConstraints(o);
    expect(c.audio).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: true });
    expect((c.video as MediaTrackConstraints).width).toEqual({ ideal: 1920 });
  });
  it('sizes per minute scale with the preset', () => {
    expect(mbPerMinute('480p')).toBe(9);
    expect(mbPerMinute('720p')).toBe(19);
    expect(mbPerMinute('1080p')).toBe(38);
  });
});

describe('zoom', () => {
  it('asks for zoom control only when told to', () => {
    expect(buildConstraints(defaultCameraOptions).video).not.toHaveProperty('zoom');
    expect(buildConstraints(defaultCameraOptions, true).video).toMatchObject({ zoom: true, width: { ideal: 1280 } });
  });

  it('reads the range, or null when the camera has no usable zoom', () => {
    expect(zoomRange({ zoom: { min: 1, max: 8, step: 0.1 } })).toEqual({ min: 1, max: 8, step: 0.1 });
    expect(zoomRange({ zoom: { min: 1, max: 8, step: 0 } })!.step).toBe(0.1);
    expect(zoomRange({ zoom: { min: 1, max: 1 } })).toBeNull();
    expect(zoomRange({ zoom: {} })).toBeNull();
    expect(zoomRange({})).toBeNull();
    expect(zoomRange(undefined)).toBeNull();
  });

  it('clamps to the range', () => {
    const r = { min: 0.6, max: 4, step: 0.1 };
    expect([0.1, 1, 9].map((z) => clampZoom(z, r))).toEqual([0.6, 1, 4]);
  });
});
