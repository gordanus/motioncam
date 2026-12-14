// Arming + record-on-motion orchestration:
//   ARMING      → countdown timer → COUNTDOWN_DONE
//   MONITORING  → motion gate says 'start' → MOTION_START + recorder.start
//   RECORDING   → gate says 'stop' → recorder.stop + MOTION_END
//   leaving armed states (disarm / error) → finalize any clip in progress

import { dispatch, machine } from './app';
import { camera } from './camera/camera';
import { createGate } from './motion/gate';
import { motion } from './motion/motion';
import { RESOLUTIONS } from './camera/describe';
import { pickMime, type MimeChoice } from './recorder/mime';
import { ClipRecorder, defaultRecorderOptions } from './recorder/recorder';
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
/** Format used when the stream has a microphone track (audio setting on). */
let recordingMimeWithAudio: MimeChoice | null = null;

const START_CHECKS = 3;
/** The thumbnail is taken this long into a clip, when the subject is in view. */
const THUMB_DELAY_MS = 1000;

/** Saves a thumbnail for clip `id` a moment after it started. */
function scheduleThumbnail(id: string | null): void {
  if (!id) return;
  setTimeout(async () => {
    const cam = camera.get();
    if (cam.kind !== 'live') return;
    const jpeg = await captureThumbnail(cam.stream);
    if (jpeg) await saveThumbnail(id, jpeg).catch((err) => console.warn('Saving thumbnail failed', err));
  }, THUMB_DELAY_MS);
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

  settings.subscribe((s) => {
    gate.setOptions({ stopAfterMs: s.noMotionStopSec * 1000 });
    recorder?.setOptions({ maxClipMs: s.maxClipMin * 60_000, videoBitsPerSecond: RESOLUTIONS[s.resolution].videoBitsPerSecond });
  });

  if (recorder) {
    // Camera died mid-clip: the clip is saved with what we have; go back to
    // MONITORING so the next motion (after the camera resumes) starts a new one.
    recorder.onUnexpectedStop = () => {
      gate.reset();
      dispatch({ type: 'MOTION_END' });
    };
    recorder.onRollover = scheduleThumbnail;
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
      void recorder?.stop(m.state === 'ERROR' ? 'error' : 'disarmed');
    }
  });

  // --- Motion → recording --------------------------------------------------
  let lastSeq = motion.get().seq;
  motion.subscribe((mo) => {
    // The store also changes for status/stall updates; only feed real checks.
    if (mo.seq === lastSeq) return;
    lastSeq = mo.seq;
    const state = machine.get().state;
    if (mo.status !== 'running' || (state !== 'MONITORING' && state !== 'RECORDING')) return;

    const ev = gate.feed(mo.motion, performance.now());
    if (ev === 'start' && state === 'MONITORING') {
      const cam = camera.get();
      if (recorder && cam.kind === 'live') {
        dispatch({ type: 'MOTION_START' });
        // The mime must name an audio codec iff the stream has a mic track.
        const withAudio = cam.stream.getAudioTracks().length > 0 && recordingMimeWithAudio;
        recorder.setMime(withAudio || recordingMime!);
        scheduleThumbnail(recorder.start(cam.stream));
      }
    } else if (ev === 'stop' && state === 'RECORDING') {
      void recorder?.stop('motion-ended');
      dispatch({ type: 'MOTION_END' });
    }
  });
}
