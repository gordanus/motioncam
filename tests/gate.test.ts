import { describe, expect, it } from 'vitest';
import { createGate } from '../src/motion/gate';

const opts = { startChecks: 3, stopAfterMs: 10_000 };

describe('motion gate', () => {
  it('needs 3 consecutive motion checks to start', () => {
    const g = createGate(opts);
    expect(g.feed(true, 0)).toBeNull();
    expect(g.feed(true, 200)).toBeNull();
    expect(g.feed(true, 400)).toBe('start');
    expect(g.active).toBe(true);
  });

  it('a gap resets the streak (single noisy frames never start)', () => {
    const g = createGate(opts);
    let t = 0;
    for (let i = 0; i < 20; i++) {
      expect(g.feed(true, (t += 200))).toBeNull();
      expect(g.feed(true, (t += 200))).toBeNull();
      expect(g.feed(false, (t += 200))).toBeNull();
    }
    expect(g.active).toBe(false);
  });

  it('stops only after stopAfterMs without any motion', () => {
    const g = createGate(opts);
    g.feed(true, 0);
    g.feed(true, 200);
    g.feed(true, 400); // start, lastMotion = 400
    expect(g.feed(false, 5_000)).toBeNull();
    expect(g.feed(false, 10_399)).toBeNull();
    expect(g.feed(false, 10_400)).toBe('stop');
    expect(g.active).toBe(false);
  });

  it('any motion while active extends the recording', () => {
    const g = createGate(opts);
    g.feed(true, 0);
    g.feed(true, 200);
    g.feed(true, 400);
    expect(g.feed(false, 9_000)).toBeNull();
    expect(g.feed(true, 9_200)).toBeNull(); // single blip is enough to extend
    expect(g.feed(false, 15_000)).toBeNull();
    expect(g.feed(false, 19_200)).toBe('stop');
  });

  it('after stopping it needs a fresh 3-check streak', () => {
    const g = createGate(opts);
    g.feed(true, 0);
    g.feed(true, 200);
    g.feed(true, 400);
    g.feed(false, 10_400); // stop
    expect(g.feed(true, 10_600)).toBeNull();
    expect(g.feed(true, 10_800)).toBeNull();
    expect(g.feed(true, 11_000)).toBe('start');
  });

  it('reset and setOptions', () => {
    const g = createGate(opts);
    g.feed(true, 0);
    g.feed(true, 200);
    g.reset();
    expect(g.feed(true, 400)).toBeNull();
    g.setOptions({ startChecks: 1, stopAfterMs: 1000 });
    g.reset();
    expect(g.feed(true, 600)).toBe('start');
    expect(g.feed(false, 1600)).toBe('stop');
  });
});
