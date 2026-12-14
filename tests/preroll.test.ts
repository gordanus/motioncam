import { describe, expect, it } from 'vitest';
import { AudioPreroll, VideoPreroll, type TimedChunk } from '../src/recorder/preroll';

const S = 1_000_000; // 1 s in µs
/** 30 fps video with a keyframe every second, from t=0 to `seconds`. */
function feed(buf: VideoPreroll<TimedChunk>, seconds: number, fps = 30): void {
  for (let i = 0; i < seconds * fps; i++) {
    buf.push({ timestamp: Math.round((i * S) / fps), type: i % fps === 0 ? 'key' : 'delta' });
  }
}

describe('VideoPreroll', () => {
  it('keeps at least the pre-roll span, as whole GOPs', () => {
    const b = new VideoPreroll<TimedChunk>(3 * S);
    feed(b, 20);
    const latest = b.latest!;
    const clip = b.takeFrom(latest - 3 * S);
    expect(clip[0]!.type).toBe('key');
    // Starts 3–4 s back
    expect(latest - clip[0]!.timestamp).toBeGreaterThanOrEqual(3 * S);
    expect(latest - clip[0]!.timestamp).toBeLessThan(4 * S);
    // Memory stays bounded: ~4–5 s of frames, not 20 s
    expect(b.length).toBeLessThanOrEqual(5 * 30);
  });

  it('always starts on a keyframe, at or before the requested time', () => {
    const b = new VideoPreroll<TimedChunk>(5 * S);
    feed(b, 10);
    const start = 7.5 * S;
    const clip = b.takeFrom(start);
    expect(clip[0]).toEqual({ timestamp: 7 * S, type: 'key' });
    expect(clip.at(-1)!.timestamp).toBe(b.latest);
  });

  it('pre-roll 0 starts at the latest keyframe (≤ 1 s back)', () => {
    const b = new VideoPreroll<TimedChunk>(0);
    feed(b, 6.5);
    const clip = b.takeFrom(b.latest!);
    expect(clip[0]).toEqual({ timestamp: 6 * S, type: 'key' });
  });

  it('when the buffer is shorter than asked, starts at the oldest keyframe', () => {
    const b = new VideoPreroll<TimedChunk>(3 * S);
    feed(b, 1.5); // only 1.5 s encoded since arming
    expect(b.takeFrom(b.latest! - 3 * S)[0]).toEqual({ timestamp: 0, type: 'key' });
  });

  it('ignores frames before the first keyframe; empty until one arrives', () => {
    const b = new VideoPreroll<TimedChunk>(3 * S);
    b.push({ timestamp: 0, type: 'delta' });
    expect(b.length).toBe(0);
    expect(b.takeFrom(0)).toEqual([]);
  });

  it('a stuck encoder without keyframes cannot grow memory forever', () => {
    const b = new VideoPreroll<TimedChunk>(3 * S);
    b.push({ timestamp: 0, type: 'key' });
    for (let i = 1; i < 10_000; i++) b.push({ timestamp: i * 33_333, type: 'delta' });
    expect(b.length).toBeLessThanOrEqual(2000);
  });
});

describe('AudioPreroll', () => {
  it('keeps a time window and returns chunks from the video start on', () => {
    const a = new AudioPreroll<{ timestamp: number }>(4 * S);
    for (let t = 0; t <= 10 * S; t += 20_000) a.push({ timestamp: t });
    const got = a.takeFrom(7 * S);
    expect(got[0]!.timestamp).toBe(7 * S);
    expect(got.at(-1)!.timestamp).toBe(10 * S);
    expect(a.takeFrom(5 * S)[0]!.timestamp).toBeGreaterThanOrEqual(6 * S); // older than the window: gone
  });
});
