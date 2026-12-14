import { describe, expect, it } from 'vitest';
import { planRetention, type RetentionClip, type RetentionLimits } from '../src/storage/retention';

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 14, 12);

/** Clip `id` recorded `daysAgo` days ago, `mb` MB big. */
const clip = (id: string, daysAgo: number, mb: number, extra: Partial<RetentionClip> = {}): RetentionClip => ({
  id,
  startedAt: NOW - daysAgo * DAY,
  bytes: mb * MB,
  keep: false,
  status: 'done',
  ...extra,
});

const noLimits: RetentionLimits = { maxBytes: Infinity, maxAgeDays: 0, minFreeBytes: 0 };

describe('planRetention', () => {
  it('does nothing when within limits', () => {
    const plan = planRetention([clip('a', 1, 10), clip('b', 2, 10)], { ...noLimits, maxBytes: 100 * MB }, NOW);
    expect(plan).toEqual({ remove: [], freedBytes: 0, blockedByKept: false });
  });

  it('deletes oldest clips first until under the size limit', () => {
    const clips = [clip('new', 1, 40), clip('old', 5, 40), clip('mid', 3, 40)];
    const plan = planRetention(clips, { ...noLimits, maxBytes: 100 * MB }, NOW);
    expect(plan.remove).toEqual(['old']);
    expect(plan.freedBytes).toBe(40 * MB);
  });

  it('removes as many as needed, still oldest first', () => {
    const clips = [clip('a', 4, 30), clip('b', 3, 30), clip('c', 2, 30), clip('d', 1, 30)];
    expect(planRetention(clips, { ...noLimits, maxBytes: 50 * MB }, NOW).remove).toEqual(['a', 'b', 'c']);
  });

  it('NEVER deletes a kept clip, even when it is the oldest', () => {
    const clips = [clip('kept', 10, 60, { keep: true }), clip('b', 2, 60), clip('c', 1, 60)];
    const plan = planRetention(clips, { ...noLimits, maxBytes: 100 * MB }, NOW);
    expect(plan.remove).toEqual(['b']);
    // ...nor under the free-space floor
    const floor = planRetention(clips, { ...noLimits, minFreeBytes: 10_000 * MB }, NOW, 0);
    expect(floor.remove).toEqual(['b', 'c']);
    expect(floor.blockedByKept).toBe(true);
  });

  it('kept clips do not count toward the size limit, so new recordings survive', () => {
    const clips = [clip('k1', 5, 80, { keep: true }), clip('k2', 4, 80, { keep: true }), clip('new', 0, 10)];
    const plan = planRetention(clips, { ...noLimits, maxBytes: 100 * MB }, NOW);
    expect(plan).toEqual({ remove: [], freedBytes: 0, blockedByKept: false });
  });

  it('reports when kept clips block the free-space floor', () => {
    const clips = [clip('k1', 5, 80, { keep: true }), clip('x', 1, 10)];
    const plan = planRetention(clips, { ...noLimits, minFreeBytes: 500 * MB }, NOW, 100 * MB);
    expect(plan.remove).toEqual(['x']);
    expect(plan.blockedByKept).toBe(true);
  });

  it('never deletes a clip that is still recording', () => {
    const clips = [clip('rec', 0, 500, { status: 'recording' }), clip('a', 1, 10)];
    const plan = planRetention(clips, { ...noLimits, maxBytes: 100 * MB }, NOW);
    expect(plan.remove).toEqual(['a']);
    expect(plan.blockedByKept).toBe(true); // the recording alone is over the limit
  });

  it('deletes clips past the age limit, but not kept ones', () => {
    const clips = [clip('old', 20, 1), clip('oldKept', 30, 1, { keep: true }), clip('recent', 2, 1)];
    expect(planRetention(clips, { ...noLimits, maxAgeDays: 14 }, NOW).remove).toEqual(['old']);
  });

  it('age limit 0 means no age limit', () => {
    expect(planRetention([clip('ancient', 900, 1)], noLimits, NOW).remove).toEqual([]);
  });

  it('includes interrupted clips like finished ones', () => {
    const clips = [clip('int', 3, 60, { status: 'interrupted' }), clip('b', 1, 60)];
    expect(planRetention(clips, { ...noLimits, maxBytes: 100 * MB }, NOW).remove).toEqual(['int']);
  });

  it('frees space when the phone is nearly full, even under the size limit', () => {
    const clips = [clip('a', 3, 100), clip('b', 2, 100), clip('c', 1, 100)];
    const limits = { maxBytes: 10_000 * MB, maxAgeDays: 0, minFreeBytes: 300 * MB };
    // 150 MB free, want 300 → must free 150 MB → two oldest 100 MB clips
    const plan = planRetention(clips, limits, NOW, 150 * MB);
    expect(plan.remove).toEqual(['a', 'b']);
    // Unknown free space → floor skipped
    expect(planRetention(clips, limits, NOW, null).remove).toEqual([]);
  });

  it('age deletions count toward the free-space shortfall', () => {
    const clips = [clip('old', 30, 200), clip('b', 2, 100), clip('c', 1, 100)];
    const limits = { maxBytes: 10_000 * MB, maxAgeDays: 14, minFreeBytes: 300 * MB };
    expect(planRetention(clips, limits, NOW, 150 * MB).remove).toEqual(['old']);
  });
});
