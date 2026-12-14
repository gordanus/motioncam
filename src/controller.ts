// Arming + record-on-motion orchestration:
//   ARMING      → countdown timer → COUNTDOWN_DONE
//   MONITORING  → motion gate says 'start' → MOTION_START + recorder.start
//   RECORDING   → gate says 'stop' → recorder.stop + MOTION_END
//   leaving armed states (disarm / error) → finalize any clip in progress
//
// Two recorders:
//   - WebCodecsRecorder (v2 pre-roll): while MONITORING it keeps encoding the
//     last few seconds, so a clip can start before the motion. Used when the
//     browser supports it and pre-roll is > 0 s.
//   - ClipRecorder (MediaRecorder): the fallback, starts at the motion.

import { dispatch, machine } from './app';
import { camera } from './camera/camera';
import { createGate } from './motion/gate';
import { captureMotionThumbnail, motion } from './motion/motion';
import { RESOLUTIONS } from './camera/describe';
import { pickMime, type MimeChoice } from './recorder/mime';
import { ClipRecorder, defaultRecorderOptions, type StopReason } from './recorder/recorder';
import { WebCodecsRecorder, webCodecsSupported } from './recorder/webcodecs-recorder';
import { captureThumbnail } from './recorder/thumbnail';
import { settings } from './settings';
import { isArmed } from './state';
import { opfsSink, saveThumbnail, storageError } from './storage/library';
import { createStore } from './store';

/** Epoch ms when the arming countdown ends (null when not arming). */
export const armingEndsAt = createStore<number | null>(null);

/** Epoch ms when the current clip started (null when not recording). */
export const recordingSince = createStore<number | null>(null);

/** Format chosen at startup (null = this browser can't record). */
export let recordingMime: MimeChoice | null = null;
/** Whether this browser can do pre-roll (WebCodecs + MediaStreamTrackProcessor). */
export let prerollSupported = false;
/** Format used when the stream has a microphone track (audio setting on). */
let recordingMimeWithAudio: MimeChoice | null = null;

const START_CHECKS = 3;
/** Pre-roll encoding rate while nothing moves, with the power saver on. */
const POWER_SAVER_FPS = 10;
/** Plain-frame fallback is taken this long into a clip, when the subject is in view. */
const THUMB_DELAY_MS = 1000;

/**
 * Saves a thumbnail for clip `id`. Preferred: the motion worker's pick, the
 * frame with the most motion in the first ~3 s with the moving area
 * outlined. Fallback (motion detection not running): a plain frame 1 s in.
 */
function scheduleThumbnail(id: string | null): void {
  if (!id) return;
  void (async () => {
    let jpeg = await captureMotionThumbnail(id);
    if (!jpeg) {
      await new Promise((r) => setTimeout(r, THUMB_DELAY_MS));
      const cam = camera.get();
      if (cam.kind !== 'live') return;
      jpeg = await captureThumbnail(cam.stream);
    }
    if (jpeg) await saveThumbnail(id, jpeg).catch((err) => console.warn('Saving thumbnail failed', err));
  })();
}

export function initController(): void {
  recordingMime =
    typeof MediaRecorder === 'undefined' ? null : pickMime((t) => MediaRecorder.isTypeSupported(t), false);
  if (!recordingMime) console.warn('No supported MediaRecorder format; recording disabled.');
  recordingMimeWithAudio =
    typeof MediaRecorder === 'undefined' ? null : pickMime((t) => MediaRecorder.isTypeSupported(t), true);

  const s0 = settings.get();
  const gate = createGate({ startChecks: START_CHECKS, stopAfterMs: s0.noMotionStopSec * 1000 });
  const recorder = recordingMime
    ? new ClipRecorder(recordingMime, opfsSink, {
        ...defaultRecorderOptions,
        maxClipMs: s0.maxClipMin * 60_000,
        videoBitsPerSecond: RESOLUTIONS[s0.resolution].videoBitsPerSecond,
      })
    : null;

  const preOpts = (s = settings.get()) => ({
    bitrate: RESOLUTIONS[s.resolution].videoBitsPerSecond,
    frameRate: s.frameRate,
    preRollMs: s.preRollSec * 1000,
    idleFps: s.powerSaver ? POWER_SAVER_FPS : null,
    maxClipMs: s.maxClipMin * 60_000,
  });
  prerollSupported = webCodecsSupported();
  const pre = prerollSupported ? new WebCodecsRecorder(opfsSink, preOpts(s0)) : null;
  /** The recorder holding the clip in progress, if any. */
  let active: ClipRecorder | WebCodecsRecorder | null = null;
  const stopActive = (reason: StopReason) => {
    void active?.stop(reason);
    active = null;
  };

  // Pre-roll buffering runs only while watching with a live camera.
  const followPreroll = () => {
    if (!pre) return;
    const st = machine.get().state;
    const cam = camera.get();
    const want = settings.get().preRollSec > 0 && (st === 'MONITORING' || st === 'RECORDING') && cam.kind === 'live';
    if (want && cam.kind === 'live') {
      pre.attach(cam.stream); // no-op if already on this stream
      return;
    }
    if (active === pre) {
      // Camera gone mid-clip: save what we have and go back to MONITORING
      // (the MediaRecorder path gets the same via onUnexpectedStop).
      stopActive('stream-ended');
      gate.reset();
      if (st === 'RECORDING') dispatch({ type: 'MOTION_END' });
    }
    pre.detach();
  };
  camera.subscribe(followPreroll);

  settings.subscribe((s, prev) => {
    gate.setOptions({ stopAfterMs: s.noMotionStopSec * 1000 });
    recorder?.setOptions({ maxClipMs: s.maxClipMin * 60_000, videoBitsPerSecond: RESOLUTIONS[s.resolution].videoBitsPerSecond });
    pre?.setOptions(preOpts(s));
    // New pre-roll length: rebuild the buffer (unless a clip is running).
    if (pre && s.preRollSec !== prev.preRollSec && active !== pre) {
      pre.detach();
      followPreroll();
    }
  });

  // Camera died mid-clip: the clip is saved with what we have; go back to
  // MONITORING so the next motion (after the camera resumes) starts a new one.
  for (const r of [recorder, pre]) {
    if (!r) continue;
    r.onUnexpectedStop = () => {
      if (active !== r && active !== null) return;
      active = null;
      gate.reset();
      dispatch({ type: 'MOTION_END' });
    };
    r.onRollover = scheduleThumbnail;
  }

  // Storage failure (full disk, OPFS error) while armed → loud ERROR state;
  // leaving the armed state (below) finalizes the clip with what was saved.
  storageError.subscribe((err) => {
    if (err && isArmed(machine.get().state)) dispatch({ type: 'FAIL', reason: err.message });
  });

  // --- Arming countdown ----------------------------------------------------
  let countdown: ReturnType<typeof setTimeout> | null = null;
  machine.subscribe((m, prev) => {
    if (m.state === 'ARMING' && prev.state !== 'ARMING') {
      const ms = settings.get().armDelaySec * 1000;
      armingEndsAt.set(Date.now() + ms);
      countdown = setTimeout(() => dispatch({ type: 'COUNTDOWN_DONE' }), ms);
    } else if (m.state !== 'ARMING' && prev.state === 'ARMING') {
      if (countdown) clearTimeout(countdown);
      countdown = null;
      armingEndsAt.set(null);
    }

    if (m.state === 'MONITORING' && prev.state === 'ARMING') gate.reset();
    // Reset after an error: forget the storage failure so arming is retried
    // (if the disk is still full, the next clip reports it again).
    if (prev.state === 'ERROR' && m.state !== 'ERROR') storageError.set(null);
    if (m.state === 'RECORDING' && prev.state !== 'RECORDING') recordingSince.set(Date.now());
    if (m.state !== 'RECORDING' && prev.state === 'RECORDING') recordingSince.set(null);

    // Disarmed or failed while recording: finalize the clip.
    if (!isArmed(m.state) && isArmed(prev.state)) {
      gate.reset();
      stopActive(m.state === 'ERROR' ? 'error' : 'disarmed');
    }
    followPreroll();
  });

  // --- Motion → recording --------------------------------------------------
  let lastSeq = motion.get().seq;
  motion.subscribe((mo) => {
    // The store also changes for status/stall updates; only feed real checks.
    if (mo.seq === lastSeq) return;
    lastSeq = mo.seq;
    const state = machine.get().state;
    if (mo.status !== 'running' || (state !== 'MONITORING' && state !== 'RECORDING')) return;

    // First sign of motion: get the pre-roll encoder back to full frame rate
    // now, before the debounce confirms it, so the action is smooth.
    if (mo.motion) pre?.boost();

    const ev = gate.feed(mo.motion, performance.now());
    if (ev === 'start' && state === 'MONITORING') {
      const cam = camera.get();
      if (pre?.ready && settings.get().preRollSec > 0) {
        dispatch({ type: 'MOTION_START' });
        active = pre;
        scheduleThumbnail(pre.start());
      } else if (recorder && cam.kind === 'live') {
        dispatch({ type: 'MOTION_START' });
        // The mime must name an audio codec iff the stream has a mic track.
        const withAudio = cam.stream.getAudioTracks().length > 0 && recordingMimeWithAudio;
        recorder.setMime(withAudio || recordingMime!);
        active = recorder;
        scheduleThumbnail(recorder.start(cam.stream));
      }
    } else if (ev === 'stop' && state === 'RECORDING') {
      stopActive('motion-ended');
      dispatch({ type: 'MOTION_END' });
    }
  });
}
