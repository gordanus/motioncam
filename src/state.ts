// App state machine (pure: no DOM, no timers — callers drive it with events).
//
//   IDLE ─ARM→ ARMING ─COUNTDOWN_DONE→ MONITORING ─MOTION_START→ RECORDING
//                                          ↑                          │
//                                          └──────MOTION_END──────────┘
//   ARMING / MONITORING / RECORDING ─DISARM→ DISARMED ─ARM→ ARMING
//   any state ─FAIL→ ERROR ─RESET→ IDLE

export type AppState = 'IDLE' | 'ARMING' | 'MONITORING' | 'RECORDING' | 'DISARMED' | 'ERROR';

export type AppEvent =
  | { type: 'ARM' }
  | { type: 'COUNTDOWN_DONE' }
  | { type: 'MOTION_START' }
  | { type: 'MOTION_END' }
  | { type: 'DISARM' }
  | { type: 'FAIL'; reason: string }
  | { type: 'RESET' };

export interface Machine {
  state: AppState;
  /** Human-readable reason, set only while in ERROR. */
  error?: string;
}

export const initialMachine: Machine = { state: 'IDLE' };

const table: Record<AppState, Partial<Record<AppEvent['type'], AppState>>> = {
  IDLE: { ARM: 'ARMING' },
  ARMING: { COUNTDOWN_DONE: 'MONITORING', DISARM: 'DISARMED' },
  MONITORING: { MOTION_START: 'RECORDING', DISARM: 'DISARMED' },
  RECORDING: { MOTION_END: 'MONITORING', DISARM: 'DISARMED' },
  DISARMED: { ARM: 'ARMING' },
  ERROR: { RESET: 'IDLE' },
};

/**
 * Returns the next machine. Events that are not valid in the current state
 * are ignored (same object returned), so stray/late events — e.g. a motion
 * message from the worker arriving just after disarm — are harmless.
 */
export function transition(m: Machine, ev: AppEvent): Machine {
  if (ev.type === 'FAIL') return { state: 'ERROR', error: ev.reason };
  const next = table[m.state][ev.type];
  return next ? { state: next } : m;
}

/** True while the camera should be running and watched. */
export function isArmed(s: AppState): boolean {
  return s === 'ARMING' || s === 'MONITORING' || s === 'RECORDING';
}
