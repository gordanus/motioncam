// Picks the recording format once, by asking the browser what it supports.
// Pure given `isSupported` (pass MediaRecorder.isTypeSupported) — unit tested.
//
// Fallback chain, best first:
//   1. MP4 + H.264 ("avc1"): plays everywhere (gallery apps, WhatsApp, Viber,
//      Windows), hardware-encoded on phones. Chrome records MP4 since v126.
//   2. WebM + H.264: same efficient codec, less universally playable container.
//   3. WebM + VP9 / VP8: always available in Chrome, software encode on many
//      phones (warmer, more battery), and some apps won't accept .webm.
// With audio, MP4 pairs with AAC (mp4a.40.2), WebM with Opus.

export interface MimeChoice {
  /** Exact string passed to MediaRecorder. */
  mimeType: string;
  /** File extension for export/download. */
  ext: 'mp4' | 'webm';
  /** Plain container type for Blob / File objects. */
  container: 'video/mp4' | 'video/webm';
}

const VIDEO_ONLY = [
  'video/mp4;codecs=avc1',
  'video/mp4;codecs=avc1.42E01F',
  'video/mp4',
  'video/webm;codecs=h264',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

const WITH_AUDIO = [
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function candidates(audio: boolean): readonly string[] {
  return audio ? WITH_AUDIO : VIDEO_ONLY;
}

export function pickMime(isSupported: (type: string) => boolean, audio = false): MimeChoice | null {
  for (const mimeType of candidates(audio)) {
    if (!isSupported(mimeType)) continue;
    const mp4 = mimeType.startsWith('video/mp4');
    return { mimeType, ext: mp4 ? 'mp4' : 'webm', container: mp4 ? 'video/mp4' : 'video/webm' };
  }
  return null;
}

/** e.g. motioncam-2026-12-14_09-31-05.mp4 (local time; filesystem-safe). */
export function clipFilename(startedAt: number, ext: string): string {
  const d = new Date(startedAt);
  const p = (n: number) => String(n).padStart(2, '0');
  return `motioncam-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.${ext}`;
}
