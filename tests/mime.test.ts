import { describe, expect, it } from 'vitest';
import { clipFilename, pickMime } from '../src/recorder/mime';

const supports = (...types: string[]) => (t: string) => types.includes(t);

describe('pickMime', () => {
  it('prefers MP4/H.264 when available', () => {
    expect(pickMime(supports('video/webm', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9'))).toEqual({
      mimeType: 'video/mp4;codecs=avc1',
      ext: 'mp4',
      container: 'video/mp4',
    });
  });

  it('falls back to WebM/H.264, then VP9, then VP8', () => {
    expect(pickMime(supports('video/webm;codecs=h264', 'video/webm;codecs=vp9'))?.mimeType).toBe(
      'video/webm;codecs=h264',
    );
    expect(pickMime(supports('video/webm;codecs=vp9', 'video/webm;codecs=vp8'))?.mimeType).toBe(
      'video/webm;codecs=vp9',
    );
    expect(pickMime(supports('video/webm;codecs=vp8'))).toEqual({
      mimeType: 'video/webm;codecs=vp8',
      ext: 'webm',
      container: 'video/webm',
    });
  });

  it('uses audio codec strings only when audio is on', () => {
    const s = supports('video/mp4;codecs=avc1', 'video/mp4;codecs=avc1,mp4a.40.2');
    expect(pickMime(s, false)?.mimeType).toBe('video/mp4;codecs=avc1');
    expect(pickMime(s, true)?.mimeType).toBe('video/mp4;codecs=avc1,mp4a.40.2');
  });

  it('returns null when nothing is supported', () => {
    expect(pickMime(() => false)).toBeNull();
  });
});

describe('clipFilename', () => {
  it('is local-time, sortable and filesystem-safe', () => {
    const t = new Date(2026, 11, 14, 9, 5, 7).getTime();
    expect(clipFilename(t, 'mp4')).toBe('motioncam-2026-12-14_09-05-07.mp4');
  });
});
