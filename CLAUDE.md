# MotionCam — phone security-camera web app (handoff for Claude Code)

## What this is

A web app (installable PWA) that turns a spare Android phone into a motion-triggered security camera. It watches the camera feed, starts recording when it detects motion, stops when motion stops, and stores the clips **on the phone**, inside the browser's own storage. Everything runs locally — no server, no cloud, no account.

It is built by and for one person (Gordan) for his own home use. Typical setup: an old phone on a shelf, plugged into a charger, screen on, app open and armed.

The owner is an experienced developer (Power Platform / Dynamics 365, strong with TypeScript-adjacent work) but this is a browser/Web-API project, so explain Web-API quirks briefly when they matter.

## The one hard constraint everyone forgets

A web page **cannot keep the camera running with the screen locked or the app in the background.** Chrome disables camera capture ~15 seconds after the screen locks, and a backgrounded tab loses the stream. So this app only works **in the foreground with the screen awake.** Design around that, don't fight it:

- Hold a **Screen Wake Lock** while armed; re-acquire it on `visibilitychange` when the page becomes visible again (the lock is released automatically when the page is hidden).
- Offer a **"black screen" mode**: a full-screen near-black overlay with a dim clock + status dot, so the screen looks off (and OLED panels draw almost no power) while the camera keeps working.
- Assume the phone is **plugged in**; warn if it isn't.
- Detect when the stream dies (track `ended`/`mute` events, screen was locked) and show a clear "camera stopped — tap to resume" state instead of silently failing.

If the owner ever needs true screen-off / background recording, that requires a **native Android app with a foreground service** — out of scope here. Note it once, don't try to hack around it in the web app.

## Hard constraints

- **Local only.** No backend, no cloud upload, no account, no analytics, no third-party calls at runtime. The app must work fully offline after first load.
- **HTTPS required** for camera access. Dev over `http://localhost` is fine; on the phone use a dev server reachable over HTTPS or Chrome remote debugging (see below).
- **Recordings stay on the device** in browser storage (OPFS). Be explicit in the UI that clearing site data / uninstalling the PWA deletes them.
- **Audio off by default.**
- Free tools and hosting only.

## Tech stack

Use the **latest stable** versions; check before pinning, don't trust remembered version numbers.

| Concern | Choice |
|---|---|
| Language | TypeScript |
| Build | Vite |
| UI | Keep it light — plain TS + a small reactive layer, or React only if it genuinely helps. No heavy UI framework. |
| Camera | `navigator.mediaDevices.getUserMedia` (back camera, `facingMode: "environment"`) |
| Motion detection | Canvas / `OffscreenCanvas` frame differencing in a **Web Worker** |
| Recording | `MediaRecorder` — prefer MP4/H.264 (`video/mp4;codecs=avc1`), check `MediaRecorder.isTypeSupported()` and fall back to `video/webm`. (Chrome for Android supports MP4 recording in current versions.) |
| Clip storage | **OPFS** (Origin Private File System) for the video files |
| Metadata | **IndexedDB** (clip list: id, start time, duration, size, thumbnail blob, "keep" flag) |
| Persistence | `navigator.storage.persist()` + show `navigator.storage.estimate()` usage |
| Stay awake | Screen Wake Lock API |
| Sharing out | Web Share API (`navigator.share` with files) + plain download fallback |
| PWA | Web App Manifest + service worker (offline app shell; **do not** try to run the camera from the service worker — it can't) |

Target: current Chrome for Android. Don't spend effort on iOS Safari — its PWA camera handling is buggy (camera freezes when backgrounded), and the owner is on Android. Note that limitation in the README, don't work around it.

## Project layout (suggestion)

```
src/
  main.ts                app bootstrap, routing between screens
  camera/                getUserMedia setup, device selection, stream lifecycle
  motion/
    worker.ts            motion detection in a Web Worker (OffscreenCanvas)
    detector.ts          pure diff algorithm (background model, thresholds) — UNIT TESTED
    zones.ts             ignore-zone mask
  recorder/              MediaRecorder wrapper, clip segmentation, mime selection
  storage/
    opfs.ts              write/read/delete video files in OPFS
    db.ts                IndexedDB metadata (clips, settings, event log)
    retention.ts         auto-cleanup by age / total size — UNIT TESTED
  ui/
    live.ts              live preview + motion overlay + ignore-zone editor
    blackscreen.ts       armed "screen off" overlay
    clips.ts             clip list, player, share, delete, keep
    settings.ts          sensitivity, timings, resolution, limits
    status.ts            battery/storage/charger/camera warnings
  state.ts               app state machine (see below)
  pwa/                   manifest, service worker, icons
tests/                   unit tests for detector.ts, retention.ts, zones.ts
```

## State machine

`IDLE → ARMING (countdown) → MONITORING → RECORDING → (back to MONITORING) → DISARMED`

- **ARMING**: countdown (configurable 10–30 s) so the owner can leave the room.
- **MONITORING**: run motion detection, no recording.
- **RECORDING**: motion confirmed → recording; stays recording until "no motion for N seconds", then back to MONITORING and finalize the clip.
- Any state can hit **ERROR** (camera lost, storage full) — surface it loudly.

## Motion detection (the core)

Run in a Web Worker so the UI stays smooth. ~5 checks/second is plenty.

1. Downscale the current frame to a small working size (e.g. 160×120) on an `OffscreenCanvas`, convert to grayscale.
2. Keep a **background model** as a running average: `bg = bg*(1-α) + frame*α` with small α (slow adaptation), so gradual light changes don't trigger.
3. Diff current frame vs background; count pixels whose difference exceeds `pixelThreshold`.
4. Motion = (changed pixels / total) > `areaThreshold`.
5. **Debounce**: require motion in **3 consecutive checks** to start recording; require **N seconds** of no-motion to stop.
6. **Brightness normalization**: before diffing, normalize overall frame brightness so a light switching on / auto-exposure doesn't read as motion.
7. **Ignore zones**: a mask the user paints over regions to exclude (window with trees, a TV, a clock). Excluded pixels don't count.
8. Expose a **sensitivity** control that maps to `pixelThreshold` + `areaThreshold`, and show a live "motion level" bar so the owner can tune it against their room.

Put the diff math in `detector.ts` as a pure function (frame in, motion-score out) with **unit tests** covering: no motion, localized motion, whole-frame brightness change (must NOT trigger), motion inside an ignore zone (must NOT trigger).

## Camera zoom

**Built (added and confirmed on the phone 2026-12-25).** Hardware zoom only, via `track.applyConstraints({ advanced: [{ zoom }] })` in `camera.ts`; no software crop fallback.

- Normal startup never asks for zoom permission; only the **Enable zoom** button does (`video.zoom: true`, then saved as `zoomEnabled`).
- `restoreZoom()` runs before the camera is published as `live` and waits briefly for the picture to settle. Otherwise the detector learns the un-zoomed picture and starts a false recording after a camera restart while armed.
- A zoom change sends `reset` to the motion worker. The control is hidden while armed, and ignore zones don't follow the zoom.

## Recording

- Start `MediaRecorder` on the live stream when RECORDING begins; `stop()` after the no-motion timeout.
- **Max clip length** (e.g. 5 min): if exceeded, finalize and immediately start a new clip, so files stay manageable.
- On `dataavailable`, write the blob to **OPFS**; write a metadata row to IndexedDB with start time, duration, byte size, and a **thumbnail** (grab one frame to a canvas → JPEG blob).
  - **Built (after v2, done and confirmed on the phone):** the thumbnail is picked by the motion worker (`thumb-start` message, `captureMotionThumbnail` in `motion.ts`): the frame with the highest motion score in the first ~3 s of the clip, 320 px JPEG, with the moving area outlined in amber. The area comes from `motionBox()` in `detector.ts` (unit tested): changed pixels grouped into 10 px cells, a cell counts at ≥ 20 % changed (drops sensor noise), ignore zones excluded, padded by one cell; no outline if the box covers ≥ 90 % of the frame. Fallback: the old plain grab 1 s in (`recorder/thumbnail.ts`) when motion detection isn't running.
- Pick mime once at startup via `isTypeSupported()`: try `video/mp4;codecs=avc1,mp4a.40.2` (or video-only avc1), else `video/webm;codecs=h264`, else `video/webm;codecs=vp9`/`vp8`. Store which was used so playback/export label the file correctly.
- **v1: no pre-roll** (recording starts at motion, loses the ~1 s before). Still the behaviour of the MediaRecorder fallback path.
- **v2 pre-roll** (optional, harder): keep a rolling buffer so the seconds before motion are saved too. Approaches, pick when you get there: (a) run a second "segment" recorder restarting every few seconds and prepend the last finished segment, or (b) WebCodecs encode into a keyframe ring buffer and mux with an MP4 muxer library. Don't build this in v1.
  - **Built (v2, done and confirmed on the phone):** approach (b). `src/recorder/encoder-worker.ts` encodes with WebCodecs (H.264, keyframe every 1 s; audio AAC at 128 kbit/s, else AAC default bitrate, else Opus — some platform AAC encoders reject 64 kbit/s) into `preroll.ts` ring buffers (unit tested) and muxes fragmented MP4 with **Mediabunny** (pinned exact version; dependency approved by the owner). `webcodecs-recorder.ts` is the main-thread facade and feeds the existing `opfsSink`, so crash recovery, thumbnails and retention are shared. `StopReason` lives in `stop-reason.ts` so the worker build has no DOM/MediaRecorder types.
  - Setting `preRollSec` (default 3, 0 = off, max 10). The controller uses the WebCodecs path when it is supported and pre-roll > 0, otherwise MediaRecorder (`recorder.ts`). The encoder is attached only while MONITORING/RECORDING with a live camera.
  - **Power saver** (setting `powerSaver`, default on, added and confirmed on the phone 2026-12-14): while idle (no clip open/pending, no boost) the encoder worker encodes only 10 fps (`idleFps`). The controller calls `pre.boost()` on every positive motion check (before the 3-check debounce) → full rate for 5 s; an open clip is always full rate.
  - Clip records carry optional `preRollMs` (shown on clip cards). Max-length rollover reopens the next clip from the latest keyframe (no gap); camera loss mid-clip saves the clip and returns to MONITORING.

## Storage & retention

- Video files in **OPFS** under e.g. `/clips/<id>.mp4`. Metadata in IndexedDB.
- Call `navigator.storage.persist()` at setup so clips survive storage pressure; if it returns false, warn the owner.
- **Retention** (`retention.ts`, unit-tested): keep within a configurable limit (by total GB and/or by age in days); delete oldest non-"keep" clips first. Never delete a clip flagged **keep**.
- Show current usage from `navigator.storage.estimate()`.
- **Export**: play in-app; `navigator.share({ files })` to send a clip to Viber/WhatsApp/Drive; plain `<a download>` fallback to the Downloads folder. Make it obvious these files are *inside the browser*, and exporting is how they leave.
- Rough sizing to surface in the UI: 720p H.264 ≈ 15–30 MB per minute recorded.

## v1 feature list

- Arm / disarm with countdown.
- Live preview with motion overlay + ignore-zone painting.
- Black-screen armed mode (dim clock + recording dot; tap to wake controls).
- Settings: sensitivity, min motion area, no-motion stop delay, max clip length, resolution/fps, audio on/off (default off), retention limits, back/front camera.
- Clip list: timestamp, duration, size, thumbnail; play, share, download, delete, "keep forever".
- Event log: "14:32 motion — 45 s".
- Status bar: warnings for unplugged charger (Battery Status API where available), low storage, camera stream lost, wake-lock lost.
- PWA install + fully offline.

## Out of scope for v1 (mention, don't build)

Remote push notification to another phone (needs a backend + Web Push), live remote viewing (WebRTC + signaling server), cloud backup, native screen-off recording, iOS support.

## Development workflow (VS Code + terminal)

The owner works in **VS Code** and runs Claude Code in the **integrated terminal**. All routine work is terminal-driven.

| Task | Command |
|---|---|
| Install deps | `npm install` |
| Dev server | `npm run dev` |
| Build | `npm run build` |
| Preview prod build | `npm run preview` |
| Unit tests | `npm run test` (Vitest) |
| Type check | `npm run typecheck` (`tsc --noEmit`) |

**Testing on the real phone (needed — camera + OPFS don't fully work on desktop):**

- Easiest: Chrome **remote debugging** over USB. Enable USB debugging on the phone, connect it, then in desktop Chrome open `chrome://inspect`, and **port-forward** the Vite dev port (e.g. 5173) to the phone. The phone can then open `http://localhost:5173` — which counts as a secure context, so the camera works without needing HTTPS certs.
- Alternative: serve the dev server over HTTPS (Vite `server.https`) on the LAN and open the phone to the laptop's IP; you'll need to accept a self-signed cert.
- For "real" use, deploy the built static site to a free HTTPS host (GitHub Pages / Cloudflare Pages / Azure Static Web Apps) and install it as a PWA on the phone.

First session: confirm OS/shell, Node version, that `npm` works, and the phone model + Android/Chrome version (camera codec and MP4 support vary). Set up the Vite + TS + Vitest skeleton before features.

## Milestones (keep the app runnable after each)

1. **Skeleton** — Vite + TS + Vitest, app shell, state machine stub, empty screens, PWA manifest + service worker (offline shell). *Done when:* installs as a PWA and navigates.
2. **Camera live** — getUserMedia back camera, live preview, wake lock, resume-on-visibility, graceful "camera stopped" state. *Done when:* preview runs on the phone and survives switching away and back.
3. **Motion detection** — worker + `detector.ts` (with unit tests), live motion-level bar, sensitivity slider. *Done when:* the bar reacts to real movement and ignores a light turning on.
4. **Record on motion** — MediaRecorder, start/stop by motion with debounce + no-motion delay, max clip length, mime selection. *Done when:* walking past produces one clip that stops shortly after you leave.
5. **Storage** — OPFS write, IndexedDB metadata, thumbnails, clip list with in-app playback. *Done when:* clips persist across app restarts and play back.
6. **Export & retention** — share + download, `persist()`, retention cleanup (unit-tested), storage usage display, "keep" flag.
7. **Arming UX** — countdown, black-screen mode, ignore-zone painting, event log, status/warnings.
8. **Polish** — settings persistence, front/back toggle, tuning defaults against a real room.
9. **v2 Pre-roll** — WebCodecs ring buffer + Mediabunny MP4, setting 0–10 s (default 3), MediaRecorder fallback. *Done when:* a clip starts ~3 s before the person enters the frame.
10. **Better thumbnails** — frame with the most motion, moving area outlined. *Done when:* a walk-past clip's thumbnail shows the person boxed, not an empty room.

**Status:** milestones 1–8 (v1), 9 (v2 pre-roll) and 10 (better thumbnails), plus the power saver and camera zoom, are done and tested on the owner's phone. Remaining ideas are in "Out of scope" and need a server or a native app.

## Working agreements for Claude Code

- One milestone at a time; `npm run build` + `npm run typecheck` + `npm run test` clean before moving on.
- Ask before adding any dependency; never add anything that makes a network call at runtime. No analytics.
- Heavy work (frame diffing) stays in the Web Worker; keep the main thread responsive.
- Comment the non-obvious bits: the background-model math, brightness normalization, the mime fallback chain, OPFS usage.
- When something can only be verified on the phone (camera, wake lock, OPFS, black-screen behavior), say exactly what to test and what "good" looks like, and have the owner check via `chrome://inspect`.
- Commit after each milestone if the owner uses git.

## Privacy note to keep in the README

Point the camera only at your own space; keep audio off by default. Recording people who haven't been told, or shared/public areas, can conflict with Serbia's personal-data-protection rules. Recordings live only on this phone unless the owner exports them.

## Manual test checklist (phone)

- [ ] Preview works; after switching to another app and back, it resumes (wake lock re-acquired).
- [ ] Person walking through → recording starts within ~1 s, stops ~N s after they leave.
- [ ] Turning a light on/off does NOT trigger recording.
- [ ] Movement only inside an ignore zone does NOT trigger.
- [ ] Clips persist after closing and reopening the PWA.
- [ ] Clip plays back; share sends it to another app; download saves it.
- [ ] Retention deletes oldest clips past the limit but never "keep" clips.
- [ ] Black-screen mode: screen looks off, recording still happens, tap wakes controls.
- [ ] Warning shown when charger unplugged / storage low / camera lost.
- [ ] Works with Wi-Fi/data off (fully offline) after install.
