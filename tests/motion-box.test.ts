import { describe, expect, it } from 'vitest';
import { motionBox } from '../src/motion/detector';

const W = 160;
const H = 120;

function map(rects: [number, number, number, number][]): Uint8Array {
  const m = new Uint8Array(W * H);
  for (const [x0, y0, w, h] of rects) for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) m[y * W + x] = 255;
  return m;
}

describe('motionBox', () => {
  it('returns null when nothing changed', () => {
    expect(motionBox(new Uint8Array(W * H), W, H)).toBeNull();
  });

  it('boxes a single moving blob (padded by one cell)', () => {
    const b = motionBox(map([[60, 40, 20, 30]]), W, H)!;
    // cells 6–7 × 4–6, padded → x 50..90, y 30..80
    expect(b.x * W).toBeCloseTo(50);
    expect(b.y * H).toBeCloseTo(30);
    expect(b.w * W).toBeCloseTo(40);
    expect(b.h * H).toBeCloseTo(50);
  });

  it('ignores scattered single-pixel noise', () => {
    const m = new Uint8Array(W * H);
    for (let i = 0; i < m.length; i += 37) m[i] = 255; // ~2.7 % of pixels, spread out
    expect(motionBox(m, W, H)).toBeNull();
  });

  it('covers two separate blobs', () => {
    const b = motionBox(map([[10, 10, 10, 10], [150, 110, 10, 10]]), W, H)!; // corner cells: padding reaches the edges
    expect(b.x).toBe(0);
    expect(b.y).toBe(0);
    expect(b.x + b.w).toBe(1);
    expect(b.y + b.h).toBe(1);
  });

  it('does not count pixels inside an ignore zone', () => {
    const mask = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < 80; x++) mask[y * W + x] = 1;
    expect(motionBox(map([[20, 20, 30, 30]]), W, H, mask)).toBeNull();
    expect(motionBox(map([[20, 20, 30, 30], [100, 60, 20, 20]]), W, H, mask)!.x * W).toBeCloseTo(90);
  });
});
