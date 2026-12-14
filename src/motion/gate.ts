// Debounce between raw per-check motion verdicts and recording.
// Pure (time is passed in) — unit tested in tests/gate.test.ts.
//
//  - START needs motion in `startChecks` consecutive checks (default 3, i.e.
//    ~0.6 s at 5 checks/s) so a single noisy frame can't start a clip.
//  - STOP needs `stopAfterMs` with no motion at all; any single motion check
//    while recording restarts that countdown.

export interface GateOptions {
  startChecks: number;
  stopAfterMs: number;
}

export type GateEvent = 'start' | 'stop' | null;

export interface MotionGate {
  readonly active: boolean;
  /** Feed one check result. Returns 'start'/'stop' on the edge, else null. */
  feed(motion: boolean, now: number): GateEvent;
  reset(): void;
  setOptions(o: Partial<GateOptions>): void;
}

export function createGate(options: GateOptions): MotionGate {
  let opts = { ...options };
  let active = false;
  let streak = 0;
  let lastMotionAt = 0;

  return {
    get active() {
      return active;
    },
    feed(motion, now) {
      if (!active) {
        streak = motion ? streak + 1 : 0;
        if (streak >= opts.startChecks) {
          active = true;
          streak = 0;
          lastMotionAt = now;
          return 'start';
        }
        return null;
      }
      if (motion) {
        lastMotionAt = now;
        return null;
      }
      if (now - lastMotionAt >= opts.stopAfterMs) {
        active = false;
        return 'stop';
      }
      return null;
    },
    reset() {
      active = false;
      streak = 0;
    },
    setOptions(o) {
      opts = { ...opts, ...o };
    },
  };
}
