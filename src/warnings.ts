// Derives status-bar warnings from app state. Pure — unit tested.

import type { CameraStatus } from './camera/camera';
import { isArmed, type Machine } from './state';
import type { WakeLockState } from './wakelock';

export type WarningKind = 'camera' | 'wakelock' | 'motion' | 'storage' | 'power' | 'error';

/** Battery state, when the browser reports it. */
export interface PowerHealth {
  charging: boolean;
  /** 0..1 */
  level: number;
}

/** The parts of the storage state that produce warnings. */
export interface StorageHealth {
  /** quota − usage, bytes; null when unknown. */
  freeBytes: number | null;
  /** Retention can't free enough space: the remaining clips are all "keep". */
  blockedByKept: boolean;
}

/** Below this much free space the status bar warns. */
export const LOW_STORAGE_BYTES = 1024 ** 3;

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
  store?: StorageHealth,
  pow?: PowerHealth,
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

  if (pow && !pow.charging) {
    const pct = Math.round(pow.level * 100);
    out.push({
      kind: 'power',
      // Low battery while armed means the camera is about to stop.
      level: pow.level <= 0.2 ? 'error' : 'warn',
      text: `Not charging — battery ${pct}%. Plug the phone into a charger.`,
    });
  }

  if (store?.freeBytes != null && store.freeBytes < LOW_STORAGE_BYTES) {
    const mb = Math.max(0, Math.round(store.freeBytes / 1024 ** 2));
    out.push({
      kind: 'storage',
      level: store.freeBytes < 200 * 1024 ** 2 ? 'error' : 'warn',
      text: `Storage low: ${mb} MB left. Old clips are deleted automatically; free space on the phone or delete kept clips.`,
    });
  } else if (store?.blockedByKept) {
    out.push({
      kind: 'storage',
      level: 'warn',
      text: 'Phone storage is nearly full of clips marked Keep — nothing else can be cleaned up. Tap to see clips.',
    });
  }

  return out;
}
