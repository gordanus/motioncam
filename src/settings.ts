// User settings. Persisted to localStorage for now (small, synchronous,
// survives reloads); Milestone 8 revisits persistence alongside the full
// settings screen.
import { DEFAULT_SENSITIVITY } from './motion/detector';
import { createStore } from './store';

export interface Settings {
  /** 1–10, see sensitivityToParams(). */
  sensitivity: number;
  /** Show the red changed-pixel overlay on the live preview. */
  showMotionOverlay: boolean;
  /** Countdown after tapping Arm, so you can leave the room. 10–30 s. */
  armDelaySec: number;
  /** Stop recording after this long with no motion at all. */
  noMotionStopSec: number;
  /** Split recordings into files of at most this length. */
  maxClipMin: number;
  /** Retention: all clips together stay under this size (GB). Oldest go first. */
  maxStorageGB: number;
  /** Retention: delete clips older than this many days; 0 = keep until space runs out. */
  maxAgeDays: number;
  /** Go to the black screen when watching starts and after a minute untouched while armed. */
  blackScreenWhenArmed: boolean;
}

const KEY = 'motioncam.settings.v1';

export const defaultSettings: Settings = {
  sensitivity: DEFAULT_SENSITIVITY,
  showMotionOverlay: true,
  armDelaySec: 15,
  noMotionStopSec: 10,
  maxClipMin: 5,
  maxStorageGB: 4,
  maxAgeDays: 30,
  blackScreenWhenArmed: true,
};

/** Allowed ranges; values outside are clamped on load and on update. */
export const limits = {
  armDelaySec: { min: 10, max: 30 },
  noMotionStopSec: { min: 3, max: 60 },
  maxClipMin: { min: 0.5, max: 15 },
  maxStorageGB: { min: 0.5, max: 200 },
  maxAgeDays: { min: 0, max: 365 },
} as const;

function clamp(s: Settings): Settings {
  const out = { ...s };
  for (const [k, { min, max }] of Object.entries(limits) as [keyof typeof limits, { min: number; max: number }][]) {
    const v = Number(out[k]);
    out[k] = Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : defaultSettings[k];
  }
  return out;
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? clamp({ ...defaultSettings, ...(JSON.parse(raw) as Partial<Settings>) }) : defaultSettings;
  } catch {
    return defaultSettings;
  }
}

export const settings = createStore<Settings>(load());

settings.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage full / disabled: settings just won't persist */
  }
});

export function updateSettings(patch: Partial<Settings>): void {
  settings.set((s) => clamp({ ...s, ...patch }));
}
