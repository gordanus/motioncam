// User settings, persisted to localStorage: a few hundred bytes, read
// synchronously at startup (the camera and detector need them before the
// first frame), and kept separate from the clip database so clearing clips
// never resets the setup.
//
// Everything read back is validated by sanitizeSettings() (pure, unit
// tested): unknown or out-of-range values fall back to defaults, so an old or
// corrupted entry can never break startup.
import { FRAME_RATES, RESOLUTIONS, type FacingMode, type FrameRate, type Resolution } from './camera/describe';
import { DEFAULT_SENSITIVITY, MAX_SENSITIVITY, MIN_SENSITIVITY } from './motion/detector';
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
  /** v2 pre-roll: each clip starts this many seconds before the motion. 0 = off. */
  preRollSec: number;
  /** While armed and nothing moves, encode the pre-roll at 10 fps (less heat). */
  powerSaver: boolean;
  /** Retention: clips not marked Keep stay under this size (GB). Oldest go first. */
  maxStorageGB: number;
  /** Retention: delete clips older than this many days; 0 = keep until space runs out. */
  maxAgeDays: number;
  /** Go to the black screen when watching starts and after a minute untouched while armed. */
  blackScreenWhenArmed: boolean;
  /** Back ('environment') or front ('user') camera. */
  facingMode: FacingMode;
  resolution: Resolution;
  frameRate: FrameRate;
  /** Record sound too. Off by default (privacy; see README). */
  audio: boolean;
  /** Camera zoom level; clamped to what the camera offers when applied. */
  zoom: number;
  /** Ask for zoom control when opening the camera (set once that has worked). */
  zoomEnabled: boolean;
}

const KEY = 'motioncam.settings.v1';

export const defaultSettings: Settings = {
  sensitivity: DEFAULT_SENSITIVITY,
  showMotionOverlay: true,
  armDelaySec: 15,
  noMotionStopSec: 10,
  maxClipMin: 5,
  preRollSec: 3,
  powerSaver: true,
  maxStorageGB: 4,
  maxAgeDays: 30,
  blackScreenWhenArmed: true,
  facingMode: 'environment',
  resolution: '720p',
  frameRate: 30,
  audio: false,
  zoom: 1,
  zoomEnabled: false,
};

/** Allowed ranges; values outside are clamped on load and on update. */
export const limits = {
  armDelaySec: { min: 10, max: 30 },
  noMotionStopSec: { min: 3, max: 60 },
  maxClipMin: { min: 0.5, max: 15 },
  preRollSec: { min: 0, max: 10 },
  maxStorageGB: { min: 0.5, max: 200 },
  maxAgeDays: { min: 0, max: 365 },
} as const;

const oneOf = <T>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

/** Turns anything (e.g. parsed JSON from an older version) into valid settings. */
export function sanitizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = defaultSettings;
  const sens = r.sensitivity === undefined || r.sensitivity === null ? NaN : Math.round(Number(r.sensitivity));
  const zoom = Number(r.zoom);
  const out: Settings = {
    ...d,
    sensitivity: Number.isFinite(sens) ? Math.min(MAX_SENSITIVITY, Math.max(MIN_SENSITIVITY, sens)) : d.sensitivity,
    showMotionOverlay: bool(r.showMotionOverlay, d.showMotionOverlay),
    blackScreenWhenArmed: bool(r.blackScreenWhenArmed, d.blackScreenWhenArmed),
    audio: bool(r.audio, d.audio),
    zoom: Number.isFinite(zoom) && zoom > 0 ? zoom : d.zoom,
    zoomEnabled: bool(r.zoomEnabled, d.zoomEnabled),
    powerSaver: bool(r.powerSaver, d.powerSaver),
    facingMode: oneOf<FacingMode>(r.facingMode, ['environment', 'user'], d.facingMode),
    resolution: oneOf(r.resolution, Object.keys(RESOLUTIONS) as Resolution[], d.resolution),
    frameRate: oneOf(r.frameRate, FRAME_RATES, d.frameRate),
  };
  for (const [k, { min, max }] of Object.entries(limits) as [keyof typeof limits, { min: number; max: number }][]) {
    const v = r[k] === undefined || r[k] === null || r[k] === '' ? NaN : Number(r[k]);
    out[k] = Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d[k];
  }
  return out;
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? sanitizeSettings(JSON.parse(raw)) : defaultSettings;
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

/** Applies a change. Switching front/back resets zoom: their ranges differ. */
export function mergeSettings(s: Settings, patch: Partial<Settings>): Settings {
  const switched = patch.facingMode !== undefined && patch.facingMode !== s.facingMode;
  return sanitizeSettings({ ...s, ...(switched ? { zoom: defaultSettings.zoom } : {}), ...patch });
}

export function updateSettings(patch: Partial<Settings>): void {
  settings.set((s) => mergeSettings(s, patch));
}

/** Everything back to defaults (ignore zones and clips are stored separately). */
export function resetSettings(): void {
  settings.set(defaultSettings);
}
