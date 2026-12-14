// Grabs one frame from the live camera as a small JPEG for the clip list.
//
// Uses a clone of the track + MediaStreamTrackProcessor (Chrome exposes it on
// Window) to pull a single VideoFrame, draws it onto a small OffscreenCanvas
// and encodes a JPEG. The clone is stopped right after, so the preview,
// motion detection and recording are untouched.

const THUMB_WIDTH = 320;

type MSTPCtor = new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> };

export async function captureThumbnail(stream: MediaStream): Promise<Blob | null> {
  const Processor = (globalThis as { MediaStreamTrackProcessor?: MSTPCtor }).MediaStreamTrackProcessor;
  const src = stream.getVideoTracks()[0];
  if (!Processor || !src || src.readyState !== 'live') return null;

  const track = src.clone();
  const reader = new Processor({ track }).readable.getReader();
  try {
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 3000));
    const result = await Promise.race([reader.read(), timeout]);
    const frame = result && !result.done ? result.value : null;
    if (!frame) return null;
    try {
      const w = THUMB_WIDTH;
      const h = Math.max(1, Math.round((frame.displayHeight / frame.displayWidth) * w));
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext('2d')!.drawImage(frame, 0, 0, w, h);
      return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
    } finally {
      frame.close();
    }
  } catch (err) {
    console.warn('Thumbnail capture failed', err);
    return null;
  } finally {
    void reader.cancel().catch(() => {});
    track.stop();
  }
}
