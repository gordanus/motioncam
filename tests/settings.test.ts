import { describe, expect, it } from 'vitest';
import { defaultSettings, sanitizeSettings } from '../src/settings';

describe('sanitizeSettings', () => {
  it('gives defaults for nothing / garbage', () => {
    expect(sanitizeSettings(undefined)).toEqual(defaultSettings);
    expect(sanitizeSettings('nope')).toEqual(defaultSettings);
    expect(sanitizeSettings({})).toEqual(defaultSettings);
  });

  it('defaults keep audio off, use the back camera at 720p, 3 s pre-roll', () => {
    expect(defaultSettings).toMatchObject({ audio: false, facingMode: 'environment', resolution: '720p', preRollSec: 3, powerSaver: true });
    expect(sanitizeSettings({ powerSaver: false }).powerSaver).toBe(false);
    expect(sanitizeSettings({ powerSaver: 'yes' }).powerSaver).toBe(true);
    expect(sanitizeSettings({ preRollSec: 0 }).preRollSec).toBe(0);
    expect(sanitizeSettings({ preRollSec: 60 }).preRollSec).toBe(10);
  });

  it('keeps valid values', () => {
    const s = { ...defaultSettings, sensitivity: 8, facingMode: 'user', resolution: '1080p', frameRate: 15, audio: true, maxAgeDays: 0 };
    expect(sanitizeSettings(s)).toEqual(s);
  });

  it('settings saved by an older version get the new fields as defaults', () => {
    const old = { sensitivity: 6, armDelaySec: 20 }; // Milestone 4 shape
    expect(sanitizeSettings(old)).toEqual({ ...defaultSettings, sensitivity: 6, armDelaySec: 20 });
  });

  it('clamps numbers and rejects unknown choices', () => {
    const s = sanitizeSettings({
      sensitivity: 99,
      armDelaySec: 2,
      maxStorageGB: '1e9',
      noMotionStopSec: 'x',
      facingMode: 'sideways',
      resolution: '4k',
      frameRate: 60,
      audio: 'yes',
    });
    expect(s).toMatchObject({
      sensitivity: 10,
      armDelaySec: 10,
      maxStorageGB: 200,
      noMotionStopSec: defaultSettings.noMotionStopSec,
      facingMode: 'environment',
      resolution: '720p',
      frameRate: 30,
      audio: false,
    });
  });
});
