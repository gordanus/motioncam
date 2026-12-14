// Pre-roll ring buffers: the last few seconds of *encoded* video/audio, kept
// in memory while armed so a clip can begin before the motion that started
// it. Pure (works on anything shaped like a WebCodecs chunk) — unit tested in
// tests/preroll.test.ts.
//
// Video can only start decoding at a keyframe, so video is kept as whole
// GOPs (a keyframe plus the delta frames after it). The encoder makes a
// keyframe every ~1 s, so a clip asked to start N s back really starts
// N…N+1 s back, always on a keyframe.

/** The parts of EncodedVideoChunk / EncodedAudioChunk we need. Times in µs. */
export interface TimedChunk {
  readonly timestamp: number;
  readonly type: 'key' | 'delta';
}

/** Safety cap so a stuck encoder (no keyframes) can't grow memory forever. */
const MAX_ITEMS = 2000;

export class VideoPreroll<T extends TimedChunk> {
  private items: T[] = [];

  /** @param spanUs how far back clips may need to start, µs. */
  constructor(public spanUs: number) {}

  get length(): number {
    return this.items.length;
  }

  /** Newest timestamp seen, or null when empty. */
  get latest(): number | null {
    return this.items.length ? this.items[this.items.length - 1]!.timestamp : null;
  }

  push(c: T): void {
    // Nothing can be decoded before the first keyframe.
    if (!this.items.length && c.type !== 'key') return;
    this.items.push(c);
    this.trim();
  }

  /**
   * Drops the oldest GOP while the next GOP alone still reaches back
   * `spanUs` from the newest frame — so a keyframe at or before
   * (latest − spanUs) is always kept.
   */
  private trim(): void {
    const latest = this.latest!;
    for (;;) {
      const second = this.items.findIndex((c, i) => i > 0 && c.type === 'key');
      if (second < 0) break;
      const fits = this.items[second]!.timestamp <= latest - this.spanUs;
      if (!fits && this.items.length <= MAX_ITEMS) break;
      this.items.splice(0, second);
    }
    if (this.items.length > MAX_ITEMS) this.items.splice(0, this.items.length - MAX_ITEMS);
  }

  /**
   * Chunks for a clip that should start at `startUs`: from the latest
   * keyframe at or before it (or the oldest keyframe kept, if the buffer
   * doesn't reach that far). Empty if there is no keyframe yet.
   */
  takeFrom(startUs: number): T[] {
    let from = -1;
    for (let i = 0; i < this.items.length; i++) {
      const c = this.items[i]!;
      if (c.type !== 'key') continue;
      if (c.timestamp <= startUs || from < 0) from = i;
      if (c.timestamp > startUs) break;
    }
    return from < 0 ? [] : this.items.slice(from);
  }

  clear(): void {
    this.items = [];
  }
}

/** Audio: every chunk decodes on its own, so keep a plain time window. */
export class AudioPreroll<T extends { readonly timestamp: number }> {
  private items: T[] = [];

  /** @param spanUs keep at least this much, µs (callers add a margin). */
  constructor(public spanUs: number) {}

  get length(): number {
    return this.items.length;
  }

  push(c: T): void {
    this.items.push(c);
    const cutoff = c.timestamp - this.spanUs;
    let drop = 0;
    while (drop < this.items.length && this.items[drop]!.timestamp < cutoff) drop++;
    if (this.items.length - drop > MAX_ITEMS) drop = this.items.length - MAX_ITEMS;
    if (drop) this.items.splice(0, drop);
  }

  /** Chunks at or after `startUs` (audio before the first video frame is dropped). */
  takeFrom(startUs: number): T[] {
    return this.items.filter((c) => c.timestamp >= startUs);
  }

  clear(): void {
    this.items = [];
  }
}
