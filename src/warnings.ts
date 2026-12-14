// Derives status-bar warnings from app state. Pure — unit tested.
// More sources (battery/charger, storage) join in later milestones.

import type { CameraStatus } from './camera/camera';
import { isArmed, type Machine } from './state';
import type { WakeLockState } from './wakelock';

export type WarningKind = 'camera' | 'wakelock' | 'motion' | 'error';

/** The parts of the motion state that produce warnings. */
export interface MotionHealth {
  status: 'off' | 'running' | 'unsupported' | 'error';
  stalled: boolean;
  message?: string;
}

export interface Warning {
  kind: WarningKind;
  text: string;
  /** error = something is not working now; warn = degraded. */
  level: 'error' | 'warn';
}

export function computeWarnings(
  m: Machine,
  cam: CameraStatus,
  wake: WakeLockState,
  mot?: MotionHealth,
): Warning[] {
  const out: Warning[] = [];
  const armed = isArmed(m.state);

  if (m.state === 'ERROR') out.push({ kind: 'error', level: 'error', text: m.error ?? 'Something went wrong.' });

  if (cam.kind === 'stopped') {
    out.push({ kind: 'camera', level: 'error', text: 'Camera stopped — tap to resume.' });
  } else if (cam.kind === 'error' && m.state !== 'ERROR') {
    out.push({ kind: 'camera', level: 'error', text: cam.message });
  } else if (cam.kind === 'live' && cam.muted) {
    out.push({ kind: 'camera', level: 'warn', text: 'Camera paused by the system — no frames arriving.' });
  }

  if (mot && cam.kind === 'live') {
    if (mot.status === 'unsupported' || mot.status === 'error') {
      out.push({ kind: 'motion', level: 'error', text: mot.message ?? 'Motion detection is not working.' });
    } else if (mot.stalled && !cam.muted) {
      out.push({ kind: 'motion', level: 'error', text: 'No frames from the camera for 5 s — tap to restart the camera.' });
    }
  }

  if (wake.status === 'failed') {
    out.push({ kind: 'wakelock', level: armed ? 'error' : 'warn', text: `${wake.message} Tap to retry.` });
  } else if (wake.status === 'unsupported' && armed) {
    out.push({
      kind: 'wakelock',
      level: 'warn',
      text: 'This browser cannot keep the screen on. Set the screen timeout to the maximum.',
    });
  }

  return out;
}
