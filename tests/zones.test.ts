import { describe, expect, it } from 'vitest';
import { countIgnored, createZoneGrid, decodeZones, encodeZones, isEmpty, paintCircle, paintRect, rasterize } from '../src/motion/zones';

describe('zones', () => {
  it('an empty grid rasterizes to null (no mask work needed)', () => {
    expect(rasterize(createZoneGrid(), 160, 120)).toBeNull();
  });

  it('a rect maps onto the right pixels at any working size', () => {
    const g = paintRect(createZoneGrid(), 0.5, 0, 1, 0.5); // top-right quarter
    for (const [w, h] of [[160, 120], [160, 90], [90, 160]] as const) {
      const m = rasterize(g, w, h)!;
      expect(m[0]).toBe(0); // top-left
      expect(m[w - 1]).toBe(1); // top-right
      expect(m[(h - 1) * w + (w - 1)]).toBe(0); // bottom-right
      const ignored = m.reduce((a, v) => a + v, 0);
      expect(ignored / (w * h)).toBeCloseTo(0.25, 1);
    }
  });

  it('paint is immutable and erase undoes it', () => {
    const g0 = createZoneGrid();
    const g1 = paintCircle(g0, 0.5, 0.5, 0.1, 1);
    expect(isEmpty(g0)).toBe(true);
    expect(isEmpty(g1)).toBe(false);
    const g2 = paintCircle(g1, 0.5, 0.5, 0.2, 0);
    expect(isEmpty(g2)).toBe(true);
  });

  it('circle brush covers its center and not far corners', () => {
    const g = paintCircle(createZoneGrid(), 0.25, 0.25, 0.1, 1);
    const m = rasterize(g, 160, 120)!;
    expect(m[30 * 160 + 40]).toBe(1);
    expect(m[110 * 160 + 150]).toBe(0);
  });
});

describe('encodeZones / decodeZones', () => {
  it('round-trips a painted grid', () => {
    const g = paintRect(paintCircle(createZoneGrid(), 0.3, 0.4, 0.12, 1), 0.7, 0, 1, 0.5);
    const s = encodeZones(g);
    expect(s.startsWith('32x24:')).toBe(true);
    expect(s.length).toBe(6 + 192);
    const back = decodeZones(s);
    expect(Array.from(back.cells)).toEqual(Array.from(g.cells));
    expect(countIgnored(back)).toBe(countIgnored(g));
    expect(countIgnored(back)).toBeGreaterThan(0);
  });

  it('gives an empty grid for missing, malformed or differently sized data', () => {
    for (const bad of [null, '', 'garbage', '16x12:' + '0'.repeat(48), '32x24:zz', '32x24:' + 'f'.repeat(10)]) {
      const g = decodeZones(bad);
      expect(g.cols).toBe(32);
      expect(isEmpty(g)).toBe(true);
    }
  });
});
