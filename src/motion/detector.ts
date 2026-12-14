// Motion detection math. Pure functions over small grayscale frames — no DOM,
// no canvas — so it is unit tested directly (tests/detector.test.ts).
//
// Pipeline per check (~5×/s on a ~160×120 frame):
//   1. gray frame f (0..255), background model b (float, same size)
//   2. brightness normalization: remap f so its mean / contrast match b's
//   3. diff |f' − b| per pixel; count pixels above pixelThreshold
//      (pixels inside ignore zones are skipped entirely)
//   4. score = changed / considered;  motion = score > areaThreshold
//   5. update background: b ← b·(1−α) + f·α

export interface DetectorParams {
  /** Per-pixel gray-level difference (0–255) that counts as "changed". */
  pixelThreshold: number;
  /** Fraction of considered pixels that must change to count as motion. */
  areaThreshold: number;
  /**
   * Background learning rate per check. At 5 checks/s, α = 0.03 gives a
   * time constant of ~1/(0.03·5) ≈ 7 s: slow lighting drift (sunset, clouds)
   * is absorbed, a person walking through is not. Someone who stands still
   * for ~15–20 s fades into the background — fine for a "record while things
   * move" camera.
   */
  alpha: number;
}

export interface Detector {
  readonly width: number;
  readonly height: number;
  /** Running-average background, null until the first frame. */
  bg: Float32Array | null;
}

export interface Analysis {
  /** Fraction of considered pixels that changed (0–1). */
  score: number;
  motion: boolean;
  changed: number;
  /** Pixels not covered by an ignore zone. */
  considered: number;
}

export function createDetector(width: number, height: number): Detector {
  return { width, height, bg: null };
}

/** Drop the background model (e.g. after the camera restarted). */
export function resetDetector(d: Detector): void {
  d.bg = null;
}

/**
 * RGBA → 8-bit luma using integer Rec.601 weights (0.299, 0.587, 0.114
 * scaled by 256 → 77, 150, 29). Color is irrelevant for motion and gray
 * frames are 4× smaller to diff.
 */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, out?: Uint8Array): Uint8Array {
  const n = rgba.length >> 2;
  const g = out ?? new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    g[i] = (77 * rgba[j]! + 150 * rgba[j + 1]! + 29 * rgba[j + 2]!) >> 8;
  }
  return g;
}

/** Limits on the contrast gain so a nearly flat frame (lens covered, pitch
 * dark) doesn't get its sensor noise amplified into "motion". */
const MIN_GAIN = 0.25;
const MAX_GAIN = 4;
/** Below this standard deviation a frame is treated as flat: offset only. */
const FLAT_STD = 2;

/**
 * Compares `frame` against the background, then updates the background.
 *
 * @param mask     optional ignore mask (1 = ignore), same size as the frame.
 * @param changedOut optional buffer receiving 255 for changed pixels, 0
 *                   otherwise — used to draw the live motion overlay.
 */
export function analyze(
  d: Detector,
  frame: Uint8Array,
  p: DetectorParams,
  mask?: Uint8Array | null,
  changedOut?: Uint8Array | null,
): Analysis {
  const n = d.width * d.height;
  if (frame.length !== n) throw new Error(`frame size ${frame.length} ≠ ${d.width}×${d.height}`);

  if (!d.bg) {
    // First frame: it *is* the background. Nothing to compare yet.
    d.bg = Float32Array.from(frame);
    changedOut?.fill(0);
    return { score: 0, motion: false, changed: 0, considered: countConsidered(mask, n) };
  }
  const bg = d.bg;

  // --- Brightness normalization ------------------------------------------
  // A light switching on or auto-exposure kicking in changes nearly every
  // pixel at once, roughly as f ≈ gain·scene + offset. Matching the frame's
  // mean and standard deviation to the background's undoes such a global
  // change, so it doesn't read as motion, while a *local* change (a person)
  // barely moves the global statistics and still stands out.
  // Statistics use only considered pixels, so a flickering TV inside an
  // ignore zone can't skew them.
  let sumF = 0, sumB = 0, sumF2 = 0, sumB2 = 0, considered = 0;
  for (let i = 0; i < n; i++) {
    if (mask && mask[i]) continue;
    const f = frame[i]!;
    const b = bg[i]!;
    sumF += f;
    sumB += b;
    sumF2 += f * f;
    sumB2 += b * b;
    considered++;
  }

  let changed = 0;
  if (considered > 0) {
    const meanF = sumF / considered;
    const meanB = sumB / considered;
    const stdF = Math.sqrt(Math.max(0, sumF2 / considered - meanF * meanF));
    const stdB = Math.sqrt(Math.max(0, sumB2 / considered - meanB * meanB));
    const gain = stdF < FLAT_STD || stdB < FLAT_STD ? 1 : Math.min(MAX_GAIN, Math.max(MIN_GAIN, stdB / stdF));
    const thr = p.pixelThreshold;

    for (let i = 0; i < n; i++) {
      if (mask && mask[i]) {
        if (changedOut) changedOut[i] = 0;
        continue;
      }
      const norm = (frame[i]! - meanF) * gain + meanB;
      const hit = Math.abs(norm - bg[i]!) > thr;
      if (hit) changed++;
      if (changedOut) changedOut[i] = hit ? 255 : 0;
    }
  } else {
    changedOut?.fill(0);
  }

  // --- Background update (exponential running average) --------------------
  // Uses the raw frame so the model follows real, gradual brightness changes;
  // the normalization above covers the fast ones in between.
  const a = p.alpha;
  for (let i = 0; i < n; i++) bg[i] = bg[i]! + a * (frame[i]! - bg[i]!);

  const score = considered > 0 ? changed / considered : 0;
  return { score, motion: score > p.areaThreshold, changed, considered };
}

function countConsidered(mask: Uint8Array | null | undefined, n: number): number {
  if (!mask) return n;
  let c = 0;
  for (let i = 0; i < n; i++) if (!mask[i]) c++;
  return c;
}

export const MIN_SENSITIVITY = 1;
export const MAX_SENSITIVITY = 10;
// Default chosen by testing on the real phone in a real room (Milestone 8).
export const DEFAULT_SENSITIVITY = 2;

/**
 * Maps a 1–10 sensitivity (10 = most sensitive) to detector thresholds.
 * pixelThreshold goes linearly 40 → 15 gray levels; areaThreshold goes
 * geometrically 3 % → 0.2 % of the frame (geometric, because the useful range
 * spans an order of magnitude: a person across the room covers ~1 %, close up
 * 20 %+). Default 2 ≈ 37 levels / 2.2 %; 5 ≈ 29 levels / 0.9 %.
 */
export function sensitivityToParams(sensitivity: number): DetectorParams {
  const s = Math.min(MAX_SENSITIVITY, Math.max(MIN_SENSITIVITY, sensitivity));
  const t = (s - MIN_SENSITIVITY) / (MAX_SENSITIVITY - MIN_SENSITIVITY);
  return {
    pixelThreshold: Math.round(40 - 25 * t),
    areaThreshold: 0.03 * Math.pow(0.002 / 0.03, t),
    alpha: 0.03,
  };
}

/** Working size for detection: long side `longSide` px, keeping aspect. */
export function workingSize(srcW: number, srcH: number, longSide = 160): { width: number; height: number } {
  if (srcW <= 0 || srcH <= 0) return { width: longSide, height: Math.round((longSide * 3) / 4) };
  const k = longSide / Math.max(srcW, srcH);
  return { width: Math.max(1, Math.round(srcW * k)), height: Math.max(1, Math.round(srcH * k)) };
}

/** A rectangle as fractions (0–1) of the frame. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Cell size (working-frame pixels) for motionBox. */
const BOX_CELL = 10;
/** A cell counts as moving when this share of its considered pixels changed. */
const BOX_CELL_FILL = 0.2;

/**
 * Where in the frame things moved, for outlining the clip thumbnail.
 *
 * Single changed pixels are mostly sensor noise, so the changed map is first
 * grouped into ~10×10 px cells; only cells where ≥ 20 % of the (non-ignored)
 * pixels changed count. The box is the bounding box of those cells, padded
 * by one cell. Returns null when no cell qualifies.
 *
 * @param changed width*height map, non-zero = changed (analyze's changedOut).
 * @param mask    optional ignore mask (1 = ignore); ignored pixels don't count.
 */
export function motionBox(changed: Uint8Array, width: number, height: number, mask?: Uint8Array | null): Box | null {
  const cols = Math.ceil(width / BOX_CELL);
  const rows = Math.ceil(height / BOX_CELL);
  let c0 = cols, c1 = -1, r0 = rows, r1 = -1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let hit = 0, considered = 0;
      const yEnd = Math.min(height, (r + 1) * BOX_CELL);
      const xEnd = Math.min(width, (c + 1) * BOX_CELL);
      for (let y = r * BOX_CELL; y < yEnd; y++) {
        for (let x = c * BOX_CELL; x < xEnd; x++) {
          const i = y * width + x;
          if (mask && mask[i]) continue;
          considered++;
          if (changed[i]) hit++;
        }
      }
      if (considered > 0 && hit >= considered * BOX_CELL_FILL) {
        if (c < c0) c0 = c;
        if (c > c1) c1 = c;
        if (r < r0) r0 = r;
        if (r > r1) r1 = r;
      }
    }
  }
  if (c1 < 0) return null;
  // Pad by one cell so the outline doesn't cut through the subject.
  const x0 = Math.max(0, (c0 - 1) * BOX_CELL);
  const y0 = Math.max(0, (r0 - 1) * BOX_CELL);
  const x1 = Math.min(width, (c1 + 2) * BOX_CELL);
  const y1 = Math.min(height, (r1 + 2) * BOX_CELL);
  return { x: x0 / width, y: y0 / height, w: (x1 - x0) / width, h: (y1 - y0) / height };
}
