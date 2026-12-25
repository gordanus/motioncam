import { describe, expect, it } from 'vitest';
import type { CameraStatus } from '../src/camera/camera';
import type { Machine } from '../src/state';
import type { WakeLockState } from '../src/wakelock';
import { computeWarnings } from '../src/warnings';

const idle: Machine = { state: 'IDLE' };
const monitoring: Machine = { state: 'MONITORING' };
const off: CameraStatus = { kind: 'off' };
const wakeOff: WakeLockState = { status: 'off' };
const live = (muted = false): CameraStatus => ({
  kind: 'live',
  stream: {} as MediaStream,
  info: { label: 'cam', audio: false, zoomChecked: true },
  muted,
});

describe('computeWarnings', () => {
  it('is empty when everything is fine', () => {
    expect(computeWarnings(idle, off, wakeOff)).toEqual([]);
    expect(computeWarnings(monitoring, live(), { status: 'active' })).toEqual([]);
  });

  it('flags a stopped camera as a tap-to-resume error', () => {
    const w = computeWarnings(monitoring, { kind: 'stopped', reason: 'screen locked' }, { status: 'active' });
    expect(w).toEqual([{ kind: 'camera', level: 'error', text: 'Camera stopped — tap to resume.' }]);
  });

  it('flags a muted camera as a warning', () => {
    expect(computeWarnings(idle, live(true), wakeOff)[0]).toMatchObject({ kind: 'camera', level: 'warn' });
  });

  it('shows camera start errors, but not twice when already in ERROR', () => {
    const cam: CameraStatus = { kind: 'error', message: 'denied' };
    expect(computeWarnings(idle, cam, wakeOff)).toEqual([{ kind: 'camera', level: 'error', text: 'denied' }]);
    const err: Machine = { state: 'ERROR', error: 'Camera lost: denied' };
    expect(computeWarnings(err, cam, wakeOff)).toEqual([
      { kind: 'error', level: 'error', text: 'Camera lost: denied' },
    ]);
  });

  it('wake-lock failure is an error while armed, a warning otherwise', () => {
    const failed: WakeLockState = { status: 'failed', message: 'Refused.' };
    expect(computeWarnings(monitoring, live(), failed)[0]).toMatchObject({ kind: 'wakelock', level: 'error' });
    expect(computeWarnings(idle, live(), failed)[0]).toMatchObject({ kind: 'wakelock', level: 'warn' });
  });

  it('reports a stalled or broken motion pipeline only while the camera is live', () => {
    const stalled = { status: 'running', stalled: true } as const;
    expect(computeWarnings(idle, live(), wakeOff, stalled)[0]).toMatchObject({ kind: 'motion', level: 'error' });
    expect(computeWarnings(idle, off, wakeOff, stalled)).toEqual([]);
    const broken = { status: 'unsupported', stalled: false, message: 'no MSTP' } as const;
    expect(computeWarnings(idle, live(), wakeOff, broken)).toEqual([{ kind: 'motion', level: 'error', text: 'no MSTP' }]);
    expect(computeWarnings(idle, live(), wakeOff, { status: 'running', stalled: false })).toEqual([]);
  });

  it('only nags about unsupported wake lock while armed', () => {
    expect(computeWarnings(idle, live(), { status: 'unsupported' })).toEqual([]);
    expect(computeWarnings(monitoring, live(), { status: 'unsupported' })).toHaveLength(1);
  });
});

describe('computeWarnings: storage', () => {
  const MB = 1024 ** 2;
  const ok = { freeBytes: 5000 * MB, blockedByKept: false };
  it('nothing when there is plenty of space or it is unknown', () => {
    expect(computeWarnings(idle, off, wakeOff, undefined, ok)).toEqual([]);
    expect(computeWarnings(idle, off, wakeOff, undefined, { freeBytes: null, blockedByKept: false })).toEqual([]);
  });
  it('warns when space is low, error when nearly full', () => {
    expect(computeWarnings(idle, off, wakeOff, undefined, { ...ok, freeBytes: 600 * MB })[0]).toMatchObject({
      kind: 'storage',
      level: 'warn',
    });
    expect(computeWarnings(idle, off, wakeOff, undefined, { ...ok, freeBytes: 50 * MB })[0]).toMatchObject({
      kind: 'storage',
      level: 'error',
    });
  });
  it('warns when kept clips block cleanup', () => {
    expect(computeWarnings(idle, off, wakeOff, undefined, { ...ok, blockedByKept: true })[0]).toMatchObject({
      kind: 'storage',
      level: 'warn',
    });
  });
});

describe('computeWarnings: power', () => {
  it('nothing while charging', () => {
    expect(computeWarnings(idle, off, wakeOff, undefined, undefined, { charging: true, level: 0.1 })).toEqual([]);
  });
  it('warns when unplugged, error when the battery is low', () => {
    expect(computeWarnings(idle, off, wakeOff, undefined, undefined, { charging: false, level: 0.64 })[0]).toMatchObject({
      kind: 'power',
      level: 'warn',
      text: 'Not charging — battery 64%. Plug the phone into a charger.',
    });
    expect(computeWarnings(idle, off, wakeOff, undefined, undefined, { charging: false, level: 0.15 })[0]).toMatchObject({
      kind: 'power',
      level: 'error',
    });
  });
});
