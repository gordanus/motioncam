/// <reference lib="webworker" />
// Encoder worker (v2 pre-roll). While armed it encodes every camera frame
// with WebCodecs and keeps the last few seconds of *encoded* chunks in a ring
// buffer (preroll.ts). When motion starts, a clip is opened: the buffered
// chunks, then the live ones, are written into a fragmented MP4 by Mediabunny
// and streamed to the main thread, which appends them to the OPFS file.
//
// Why not MediaRecorder? It only records from the moment start() is called;
// there's no way to include frames from before. Encoding continuously costs
// some CPU/battery while armed (hardware H.264 on phones keeps that small).
//
// Fragmented MP4 = a small header, then self-contained ~1 s fragments, so a
// file cut off by a crash still plays up to the last complete fragment.

import { EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output, StreamTarget } from 'mediabunny';
import type { EncoderSettings, FromEncoder, ToEncoder } from './encoder-protocol';
import { AudioPreroll, VideoPreroll } from './preroll';
import type { StopReason } from './stop-reason';

declare const self: DedicatedWorkerGlobalScope;

/** A keyframe at least this often: pre-roll precision and fragment length. */
const KEYFRAME_EVERY_US = 1_000_000;
/** Encoder falling behind (slow phone): drop frames instead of queueing. */
const MAX_ENCODE_QUEUE = 8;
const US = 1000;
/** After a motion hint, stay at full frame rate this long (ms). */
const BOOST_HOLD_MS = 5000;

function post(msg: FromEncoder, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// --- Codec choice ------------------------------------------------------------
// H.264 first (plays everywhere, hardware-encoded on phones). Level 4.0
// (…28) covers up to 1080p30. VP9 in MP4 as a fallback (Chrome/Android play it).
const VIDEO_CODECS: { codec: string; box: 'avc' | 'vp9' }[] = [
  { codec: 'avc1.640028', box: 'avc' },
  { codec: 'avc1.4d0028', box: 'avc' },
  { codec: 'avc1.42e028', box: 'avc' },
  { codec: 'vp09.00.40.08', box: 'vp9' },
];

async function pickVideoConfig(w: number, h: number, s: EncoderSettings): Promise<{ config: VideoEncoderConfig; box: 'avc' | 'vp9' } | null> {
  for (const { codec, box } of VIDEO_CODECS) {
    const config: VideoEncoderConfig = {
      codec,
      width: w,
      height: h,
      bitrate: s.bitrate,
      framerate: s.frameRate,
      latencyMode: 'realtime',
      bitrateMode: 'variable',
      ...(box === 'avc' ? { avc: { format: 'avc' } } : {}),
    };
    try {
      const r = await VideoEncoder.isConfigSupported(config);
      if (r.supported) return { config: r.config ?? config, box };
    } catch {
      /* try the next one */
    }
  }
  return null;
}

async function pickAudioConfig(sampleRate: number, channels: number): Promise<{ config: AudioEncoderConfig; box: 'aac' | 'opus' } | null> {
  // AAC first: it plays everywhere (gallery, WhatsApp, Viber). Some
  // platform encoders only accept certain bitrates (e.g. not 64 kbit/s), so
  // try a common one, then the encoder's default. Opus (also fine in MP4 for
  // Chrome/Android) as the fallback.
  const tries: [string, 'aac' | 'opus', number | undefined][] = [
    ['mp4a.40.2', 'aac', 128_000],
    ['mp4a.40.2', 'aac', undefined],
    ['opus', 'opus', 64_000],
  ];
  for (const [codec, box, bitrate] of tries) {
    const config: AudioEncoderConfig = { codec, sampleRate, numberOfChannels: channels, ...(bitrate ? { bitrate } : {}) };
    try {
      if ((await AudioEncoder.isConfigSupported(config)).supported) return { config, box };
    } catch {
      /* next */
    }
  }
  return null;
}

// --- State -------------------------------------------------------------------
interface Clip {
  id: string;
  output: Output;
  video: EncodedVideoPacketSource;
  audio: EncodedAudioPacketSource | null;
  /** Timestamp (µs, camera clock) of the clip's first frame. */
  t0: number;
  lastTs: number;
  /** Packets are added strictly in order through this chain (backpressure). */
  chain: Promise<void>;
  sentVideoMeta: boolean;
  sentAudioMeta: boolean;
  failed: boolean;
}

let generation = 0;
let settings: EncoderSettings = { bitrate: 2_500_000, frameRate: 30, preRollMs: 3000, idleFps: null };
let videoEncoder: VideoEncoder | null = null;
let videoBox: 'avc' | 'vp9' = 'avc';
let videoCodec = '';
let videoSize = '';
let videoMeta: EncodedVideoChunkMetadata | undefined;
let lastKeyTs = -Infinity;
// --- Power saver -------------------------------------------------------------
// While nothing happens, the pre-roll buffer only needs to show the empty
// room, so most frames are skipped (10 fps instead of 30): roughly a third
// of the encoder work, so less heat on the shelf. The controller sends
// 'boost' on the very first motion check (before recording is confirmed),
// and an open clip always gets every frame, so the action stays smooth.
let boostUntil = 0;
let lastEncodedTs = -Infinity;
function fullRate(): boolean {
  return settings.idleFps === null || clip !== null || pendingStart !== null || performance.now() < boostUntil;
}
let audioEncoder: AudioEncoder | null = null;
let audioBox: 'aac' | 'opus' | null = null;
let audioState: 'none' | 'ok' | 'failed' = 'none';
let audioMeta: EncodedAudioChunkMetadata | undefined;
let readers: ReadableStreamDefaultReader<VideoFrame | AudioData>[] = [];
let vBuf = new VideoPreroll<EncodedVideoChunk>(0);
let aBuf = new AudioPreroll<EncodedAudioChunk>(0);
let clip: Clip | null = null;
/** A start that arrived before the first keyframe existed. */
let pendingStart: { id: string; preRollMs: number } | null = null;

// --- Clip writing --------------------------------------------------------------
function addVideo(c: Clip, chunk: EncodedVideoChunk): void {
  if (chunk.timestamp < c.t0) return;
  c.lastTs = Math.max(c.lastTs, chunk.timestamp);
  const packet = EncodedPacket.fromEncodedChunk(chunk).clone({ timestamp: (chunk.timestamp - c.t0) / 1e6 });
  // The first packet must carry the decoder config (avcC etc.).
  const meta = c.sentVideoMeta ? undefined : videoMeta;
  c.sentVideoMeta = true;
  c.chain = c.chain.then(() => (c.failed ? undefined : c.video.add(packet, meta)));
}

function addAudio(c: Clip, chunk: EncodedAudioChunk): void {
  if (!c.audio || chunk.timestamp < c.t0) return;
  const packet = EncodedPacket.fromEncodedChunk(chunk).clone({ timestamp: (chunk.timestamp - c.t0) / 1e6 });
  const meta = c.sentAudioMeta ? undefined : audioMeta;
  c.sentAudioMeta = true;
  const audio = c.audio;
  c.chain = c.chain.then(() => (c.failed ? undefined : audio.add(packet, meta)));
}

function openClip(id: string, preRollMs: number): void {
  const latest = vBuf.latest;
  const chunks = latest === null ? [] : vBuf.takeFrom(latest - preRollMs * US);
  if (!chunks.length || !videoMeta?.decoderConfig) {
    pendingStart = { id, preRollMs }; // opens at the first keyframe
    return;
  }
  pendingStart = null;
  const t0 = chunks[0]!.timestamp;
  let written = 0;
  const target = new StreamTarget(
    new WritableStream({
      write(ch) {
        // Fragmented MP4 is written front to back. Our OPFS sink can only
        // append, so a write anywhere else would corrupt the file.
        if (ch.position !== written) throw new Error(`Non-sequential MP4 write at ${ch.position}, expected ${written}`);
        written += ch.data.byteLength;
        const copy = ch.data.slice(); // own buffer, so it can be transferred
        post({ type: 'data', id, bytes: copy.buffer }, [copy.buffer]);
      },
    }),
  );
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1 }), target });
  const video = new EncodedVideoPacketSource(videoBox);
  output.addVideoTrack(video, { frameRate: settings.frameRate });
  const audio = audioBox && audioMeta?.decoderConfig ? new EncodedAudioPacketSource(audioBox) : null;
  if (audio) output.addAudioTrack(audio);

  const c: Clip = { id, output, video, audio, t0, lastTs: t0, chain: output.start(), sentVideoMeta: false, sentAudioMeta: false, failed: false };
  c.chain = c.chain.catch((e) => failClip(c, e));
  clip = c;
  post({ type: 'started', id, offsetMs: Math.max(0, (latest! - t0) / US), codec: videoCodec, audioCodec: audio ? (audioBox === 'aac' ? 'mp4a.40.2' : 'opus') : null });

  // Interleave buffered audio and video by time (the muxer wants that).
  const aChunks = audio ? aBuf.takeFrom(t0) : [];
  let ai = 0;
  for (const v of chunks) {
    while (ai < aChunks.length && aChunks[ai]!.timestamp <= v.timestamp) addAudio(c, aChunks[ai++]!);
    addVideo(c, v);
  }
  while (ai < aChunks.length) addAudio(c, aChunks[ai++]!);
}

function failClip(c: Clip, e: unknown): void {
  if (c.failed) return;
  c.failed = true;
  post({ type: 'error', message: `Writing the clip failed: ${errText(e)}` });
}

function closeClip(reason: StopReason): void {
  const c = clip;
  if (!c) return;
  clip = null;
  void c.chain
    .then(() => (c.failed ? c.output.cancel() : c.output.finalize()))
    .catch((e) => failClip(c, e))
    .finally(() => post({ type: 'done', id: c.id, durationMs: Math.max(0, (c.lastTs - c.t0) / US), reason: c.failed ? 'error' : reason }));
}

// --- Encoding -------------------------------------------------------------------
function onVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
  if (meta?.decoderConfig) videoMeta = meta;
  vBuf.push(chunk);
  if (clip) addVideo(clip, chunk);
  else if (pendingStart && chunk.type === 'key') openClip(pendingStart.id, pendingStart.preRollMs);
}

function onAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): void {
  if (meta?.decoderConfig) audioMeta = meta;
  aBuf.push(chunk);
  if (clip) addAudio(clip, chunk);
}

async function ensureVideoEncoder(frame: VideoFrame, gen: number): Promise<boolean> {
  const w = frame.displayWidth;
  const h = frame.displayHeight;
  const size = `${w}x${h}`;
  if (videoEncoder && size === videoSize) return true;
  // First frame, or the camera changed size (rotation): (re)configure.
  if (clip) closeClip('stream-ended');
  videoEncoder?.close();
  videoEncoder = null;
  vBuf.clear();
  videoMeta = undefined;
  videoSize = size;
  const pick = await pickVideoConfig(w, h, settings);
  if (gen !== generation) return false;
  if (!pick) {
    post({ type: 'unsupported', message: `This browser can't encode ${size} video with WebCodecs.` });
    return false;
  }
  videoBox = pick.box;
  videoCodec = pick.config.codec;
  videoEncoder = new VideoEncoder({
    output: onVideoChunk,
    error: (e) => {
      post({ type: 'error', message: `Video encoder: ${errText(e)}` });
      if (clip) closeClip('error');
      videoEncoder = null;
      videoSize = '';
    },
  });
  videoEncoder.configure(pick.config);
  lastKeyTs = -Infinity;
  lastEncodedTs = -Infinity;
  post({ type: 'ready', codec: videoCodec, audioCodec: audioBox });
  return true;
}

async function ensureAudioEncoder(data: AudioData, gen: number): Promise<boolean> {
  if (audioState === 'ok') return true;
  if (audioState === 'failed') return false;
  const pick = await pickAudioConfig(data.sampleRate, data.numberOfChannels);
  if (gen !== generation) return false;
  if (!pick) {
    audioState = 'failed';
    post({ type: 'ready', codec: videoCodec, audioCodec: null, audioProblem: 'This browser cannot encode audio — recording without sound.' });
    return false;
  }
  audioBox = pick.box;
  audioEncoder = new AudioEncoder({
    output: onAudioChunk,
    error: (e) => {
      audioState = 'failed';
      post({ type: 'error', message: `Audio encoder: ${errText(e)}` });
    },
  });
  audioEncoder.configure(pick.config);
  audioState = 'ok';
  return true;
}

async function pumpVideo(readable: ReadableStream<VideoFrame>, gen: number): Promise<void> {
  const r = readable.getReader();
  readers.push(r as ReadableStreamDefaultReader<VideoFrame | AudioData>);
  try {
    for (;;) {
      const { value: frame, done } = await r.read();
      if (done || gen !== generation) {
        frame?.close();
        break;
      }
      try {
        if (!(await ensureVideoEncoder(frame, gen))) continue;
        const enc = videoEncoder!;
        if (enc.encodeQueueSize > MAX_ENCODE_QUEUE) continue; // behind: drop this frame
        // Idle: skip frames closer than 1/idleFps to the last encoded one
        // (5 ms tolerance so camera timestamp jitter doesn't halve the rate).
        if (!fullRate() && frame.timestamp - lastEncodedTs < 1e6 / settings.idleFps! - 5000) continue;
        lastEncodedTs = frame.timestamp;
        const keyFrame = frame.timestamp - lastKeyTs >= KEYFRAME_EVERY_US;
        if (keyFrame) lastKeyTs = frame.timestamp;
        enc.encode(frame, { keyFrame });
      } finally {
        frame.close(); // the encoder keeps its own reference
      }
    }
  } catch (e) {
    if (gen === generation) post({ type: 'error', message: `Camera frames: ${errText(e)}` });
  }
  // Camera track ended (screen locked, camera taken): end the clip.
  if (gen === generation && clip) closeClip('stream-ended');
}

async function pumpAudio(readable: ReadableStream<AudioData>, gen: number): Promise<void> {
  const r = readable.getReader();
  readers.push(r as ReadableStreamDefaultReader<VideoFrame | AudioData>);
  try {
    for (;;) {
      const { value: data, done } = await r.read();
      if (done || gen !== generation) {
        data?.close();
        break;
      }
      try {
        if (await ensureAudioEncoder(data, gen)) audioEncoder!.encode(data);
      } finally {
        data.close();
      }
    }
  } catch {
    /* audio is best-effort; video carries on */
  }
}

function detach(): void {
  generation++;
  if (clip) closeClip('disarmed');
  pendingStart = null;
  for (const r of readers) void r.cancel().catch(() => {});
  readers = [];
  for (const e of [videoEncoder, audioEncoder]) {
    try {
      e?.close();
    } catch {
      /* already closed */
    }
  }
  videoEncoder = null;
  audioEncoder = null;
  audioBox = null;
  audioState = 'none';
  videoSize = '';
  videoMeta = audioMeta = undefined;
  vBuf.clear();
  aBuf.clear();
}

self.onmessage = (ev: MessageEvent<ToEncoder>) => {
  const msg = ev.data;
  switch (msg.type) {
    case 'attach': {
      detach();
      settings = msg.settings;
      // Keep pre-roll + 1 s (keyframe spacing) of video; audio a bit more.
      vBuf = new VideoPreroll<EncodedVideoChunk>(settings.preRollMs * US);
      aBuf = new AudioPreroll<EncodedAudioChunk>((settings.preRollMs + 2000) * US);
      const gen = generation;
      void pumpVideo(msg.video, gen);
      if (msg.audio) void pumpAudio(msg.audio, gen);
      break;
    }
    case 'detach':
      detach();
      break;
    case 'boost':
      boostUntil = performance.now() + BOOST_HOLD_MS;
      break;
    case 'idle-fps':
      settings = { ...settings, idleFps: msg.fps };
      break;
    case 'start':
      if (clip) closeClip('max-length');
      openClip(msg.id, msg.preRollMs);
      break;
    case 'stop':
      if (pendingStart?.id === msg.id) {
        pendingStart = null;
        post({ type: 'done', id: msg.id, durationMs: 0, reason: msg.reason });
      } else if (clip?.id === msg.id) {
        closeClip(msg.reason);
      }
      break;
  }
};
