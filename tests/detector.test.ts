import { describe, expect, it } from 'vitest';
import {
  analyze,
  createDetector,
  sensitivityToParams,
  toGray,
  workingSize,
  type DetectorParams,
} from '../src/motion/detector';
import { createZoneGrid, paintRect, rasterize } from '../src/motion/zones';

const W = 160;
const H = 120;
const params: DetectorParams = sensitivityToParams(5);

/** Deterministic PRNG so tests are reproducible. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** A textured "room": smooth gradients + blobs, gray levels ~40–160. */
function scene(): Uint8Array {
  const f = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = 100 + 35 * Math.sin(x / 9) * Math.cos(y / 7) + 20 * Math.sin((x + y) / 23);
      f[y * W + x] = Math.round(v);
    }
  }
  return f;
}

/** Adds ±amp sensor noise. */
function noisy(f: Uint8Array, amp: number, rand: () => number): Uint8Array {
  return f.map((v) => Math.max(0, Math.min(255, Math.round(v + (rand() * 2 - 1) * amp))));
}

/** Pastes a bright w×h block at (x, y) — a "person". */
function withBlock(f: Uint8Array, x: number, y: number, w: number, h: number, value = 230): Uint8Array {
  const out = f.slice();
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) out[j * W + i] = value;
  return out;
}

/** A detector that has learned the base scene for a few frames. */
function trained(base: Uint8Array, rand: () => number) {
  const d = createDetector(W, H);
  for (let i = 0; i < 10; i++) analyze(d, noisy(base, 4, rand), params);
  return d;
}

describe('detector', () => {
  it('reports no motion for a static scene with sensor noise', () => {
    const rand = rng(1);
    const base = scene();
    const d = trained(base, rand);
    for (let i = 0; i < 20; i++) {
      const r = analyze(d, noisy(base, 6, rand), params);
      expect(r.motion).toBe(false);
      expect(r.score).toBeLessThan(0.001);
    }
  });

  it('first frame only initializes the background', () => {
    const d = createDetector(W, H);
    expect(analyze(d, scene(), params)).toEqual({ score: 0, motion: false, changed: 0, considered: W * H });
  });

  it('detects localized motion', () => {
    const rand = rng(2);
    const base = scene();
    const d = trained(base, rand);
    // 20×30 block = 600 px = 3.1 % of the frame (default threshold ≈ 0.9 %)
    const r = analyze(d, noisy(withBlock(base, 60, 40, 20, 30), 4, rand), params);
    expect(r.motion).toBe(true);
    expect(r.changed).toBeGreaterThanOrEqual(500);
    expect(r.score).toBeGreaterThan(params.areaThreshold);
  });

  it('does NOT trigger on a whole-frame brightness change (light on / exposure)', () => {
    const rand = rng(3);
    const base = scene();
    const d = trained(base, rand);
    // Brighter and more contrasty: f' = 1.4·f + 12 (stays inside 0–255)
    const bright = noisy(base.map((v) => Math.round(1.4 * v + 12)), 4, rand);
    const r = analyze(d, bright, params);
    expect(r.motion).toBe(false);
    expect(r.score).toBeLessThan(0.002);

    // ...and dimmer: f' = 0.6·f − 5
    const d2 = trained(base, rand);
    const dim = noisy(base.map((v) => Math.max(0, Math.round(0.6 * v - 5))), 3, rand);
    expect(analyze(d2, dim, params).motion).toBe(false);
  });

  it('still detects motion that coincides with a brightness change', () => {
    const rand = rng(4);
    const base = scene();
    const d = trained(base, rand);
    const frame = withBlock(base.map((v) => Math.round(1.3 * v + 5)), 60, 40, 20, 30, 20);
    expect(analyze(d, frame, params).motion).toBe(true);
  });

  it('does NOT trigger on motion inside an ignore zone', () => {
    const rand = rng(5);
    const base = scene();
    // Ignore the right third of the picture (a "window").
    const mask = rasterize(paintRect(createZoneGrid(), 2 / 3, 0, 1, 1), W, H)!;
    const d = createDetector(W, H);
    for (let i = 0; i < 10; i++) analyze(d, noisy(base, 4, rand), params, mask);

    const inside = withBlock(base, 115, 20, 40, 80); // fully inside the zone
    const r = analyze(d, noisy(inside, 4, rand), params, mask);
    expect(r.motion).toBe(false);
    expect(r.changed).toBe(0);
    expect(r.considered).toBeLessThan(W * H);
  });

  it('same motion outside the ignore zone still triggers', () => {
    const rand = rng(6);
    const base = scene();
    const mask = rasterize(paintRect(createZoneGrid(), 2 / 3, 0, 1, 1), W, H)!;
    const d = createDetector(W, H);
    for (let i = 0; i < 10; i++) analyze(d, noisy(base, 4, rand), params, mask);
    expect(analyze(d, noisy(withBlock(base, 10, 20, 40, 80), 4, rand), params, mask).motion).toBe(true);
  });

  it('a flickering TV inside an ignore zone does not skew normalization', () => {
    const rand = rng(7);
    const base = scene();
    const mask = rasterize(paintRect(createZoneGrid(), 0, 0, 0.5, 0.5), W, H)!;
    const d = createDetector(W, H);
    for (let i = 0; i < 10; i++) analyze(d, noisy(base, 4, rand), params, mask);
    // Top-left quarter goes white (TV), nothing else changes.
    const r = analyze(d, noisy(withBlock(base, 0, 0, 80, 60, 255), 4, rand), params, mask);
    expect(r.motion).toBe(false);
    expect(r.score).toBeLessThan(0.002);
  });

  it('writes the changed-pixel map for the overlay', () => {
    const rand = rng(8);
    const base = scene();
    const d = trained(base, rand);
    const out = new Uint8Array(W * H);
    analyze(d, withBlock(base, 60, 40, 20, 30), params, null, out);
    expect(out[50 * W + 70]).toBe(255); // inside block
    expect(out[5 * W + 5]).toBe(0); // far outside
  });

  it('absorbs an object that stays still (background adapts)', () => {
    const rand = rng(9);
    const base = scene();
    const d = trained(base, rand);
    const parked = withBlock(base, 60, 40, 20, 30);
    let r = analyze(d, noisy(parked, 4, rand), params);
    expect(r.motion).toBe(true);
    // ~30 s at 5 checks/s
    for (let i = 0; i < 150; i++) r = analyze(d, noisy(parked, 4, rand), params);
    expect(r.motion).toBe(false);
  });

  it('treats a whole-frame mask as "nothing to watch"', () => {
    const d = createDetector(W, H);
    const all = new Uint8Array(W * H).fill(1);
    analyze(d, scene(), params, all);
    expect(analyze(d, withBlock(scene(), 0, 0, 80, 80), params, all)).toEqual({
      score: 0,
      motion: false,
      changed: 0,
      considered: 0,
    });
  });

  it('rejects a frame of the wrong size', () => {
    expect(() => analyze(createDetector(W, H), new Uint8Array(10), params)).toThrow();
  });
});

describe('toGray', () => {
  it('converts RGBA with Rec.601 weights', () => {
    const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255]);
    expect([...toGray(rgba)]).toEqual([255, 0, 76, 149]);
  });
});

describe('sensitivityToParams', () => {
  it('is monotonic: higher sensitivity → lower thresholds', () => {
    let prev = sensitivityToParams(1);
    for (let s = 2; s <= 10; s++) {
      const p = sensitivityToParams(s);
      expect(p.pixelThreshold).toBeLessThanOrEqual(prev.pixelThreshold);
      expect(p.areaThreshold).toBeLessThan(prev.areaThreshold);
      prev = p;
    }
  });

  it('spans the documented range and clamps', () => {
    expect(sensitivityToParams(1)).toMatchObject({ pixelThreshold: 40 });
    expect(sensitivityToParams(1).areaThreshold).toBeCloseTo(0.03);
    expect(sensitivityToParams(10)).toMatchObject({ pixelThreshold: 15 });
    expect(sensitivityToParams(10).areaThreshold).toBeCloseTo(0.002);
    expect(sensitivityToParams(99)).toEqual(sensitivityToParams(10));
    expect(sensitivityToParams(-3)).toEqual(sensitivityToParams(1));
  });
});

describe('workingSize', () => {
  it('keeps aspect with the long side at 160', () => {
    expect(workingSize(1280, 720)).toEqual({ width: 160, height: 90 });
    expect(workingSize(720, 1280)).toEqual({ width: 90, height: 160 });
    expect(workingSize(640, 480)).toEqual({ width: 160, height: 120 });
  });
});
