# MotionCam

Turns a spare Android phone into a motion-triggered security camera. It watches the camera, records when something moves, and keeps the clips **on the phone, inside the browser's storage**. No server, no cloud, no account; works offline after the first load.

## Status

- Milestone 1 (skeleton): app shell, navigation, state-machine stub, installable PWA with offline shell.
- Milestone 2 (camera live): back-camera preview, screen wake lock, auto-resume after the app was backgrounded, "camera stopped — tap to resume" fallback, status-bar warnings.
- Milestone 3 (motion detection): frame differencing in a Web Worker (~5 checks/s on a 160 px frame), brightness normalization, ignore-zone support in the detector, live motion-level bar, sensitivity slider, red changed-pixel overlay.
- Milestone 4 (record on motion): arming countdown, MediaRecorder (MP4/H.264 preferred, WebM fallback), start after 3 consecutive motion checks, stop after N s without motion, max clip length with automatic continuation.
- Milestone 5 (storage): clips are written to OPFS while recording (in place, from a worker, so a crash loses at most ~1 s) with metadata and a thumbnail in IndexedDB; clip list with in-app playback, download and delete; on startup, clips cut off by a crash are kept and marked "interrupted".
- Milestone 6 (export & retention): Share (Android share sheet: Viber, WhatsApp, Drive, ...) and Download; ★ Keep flag; automatic clean-up (unit tested) deleting the oldest non-kept clips past a size limit (default 4 GB, kept clips don't count) or age limit (default 30 days), and always keeping 500 MB of phone storage free; persistent-storage request; storage usage and low-storage warnings.
- Milestone 7 (arming UX): big countdown on the preview; black-screen mode (dim drifting clock + status dot, automatic after the countdown and after a minute untouched, tap to wake; Chrome can't dim the backlight, so on LCD phones lower brightness by hand); ignore-zone painting on the preview (saved across restarts); event log tab (arming, motion events with length, camera drop-outs, charger, clean-up); charger-unplugged / low-battery warnings.
- Milestone 8 (polish): camera settings — back/front (also a quick switch on Live), 480p / 720p / 1080p with matching bitrates (≈ 9 / 19 / 38 MB per minute), 15 / 24 / 30 fps, optional sound (off by default; falls back to video-only if the microphone is refused) — locked while armed since they restart the camera; all settings validated on load (unit tested) so older saved settings upgrade cleanly; "Reset all settings".

All v1 milestones are done.

### v2 — pre-roll (done, tested on the phone)

Each clip also contains the seconds *before* the motion, so the moment someone enters the frame is not lost.

- Setting: Settings → **Include before motion**, default 3 s, 0 (off) to 10 s. The recording-format line there shows whether pre-roll is active; clip cards show e.g. "3 s before motion".
- How: while armed, frames are encoded continuously with WebCodecs (H.264, keyframe every second; AAC sound when on) into an in-memory ring buffer in a worker. When motion starts, the buffer plus the live frames are written as one fragmented MP4 by [Mediabunny](https://mediabunny.dev) and streamed to OPFS like before — crash recovery, thumbnails, clean-up and the clip list work unchanged.
- Max clip length still splits long recordings into back-to-back files without a gap; if the camera drops mid-clip, the clip is saved and the app returns to watching.
- Fallback: browsers without WebCodecs, or pre-roll set to 0, use the v1 MediaRecorder path (recording starts at the motion).
- Cost: the phone encodes video the whole time it is armed, so it runs a little warmer. If that is a problem, set pre-roll to 0.

### Since v2

- Better thumbnails: each clip's thumbnail is the frame with the most motion in its first ~3 s, with the moving area outlined in amber (ignore zones excluded). Falls back to a plain frame 1 s in if motion detection isn't running.
- Power saver (on by default, Settings → "Save power while waiting"): while armed and nothing moves, the pre-roll is encoded at 10 fps instead of full rate, about a third of the encoder work, so the phone stays cooler. The first motion check switches back to full rate, before recording is even confirmed, so the action itself is always smooth; only the quiet seconds at the start of a clip are at 10 fps.
- Camera zoom (Live screen, while not armed; phone test pending): uses the camera's own zoom, so the preview, motion detection and recordings should all get the zoomed picture. Saved and restored when the camera restarts; switching front/back resets it. If no slider shows, tap **Enable zoom** (Chrome may ask for permission); some cameras don't offer zoom to Chrome. Ignore zones don't move with the zoom, so check them after changing it.

### Out of scope

Remote notifications, live remote viewing, cloud backup, native screen-off recording, iOS (see `CLAUDE.md`) — these need a server or a native app.

### Tuning motion sensitivity

On the Live screen the **Motion level** bar is log-scaled around the trigger line (the white mark in the middle): left edge = 1/10 of the trigger, right edge = 10×. The bar turns red when a check counts as motion. Aim for a sensitivity where the empty room stays well left of the mark and a person walking across the far side of the room crosses it. Sensitivity 1 = needs ~3 % of the picture to change, 10 = ~0.2 %. The default is 2 (needs ~2.2 % of the picture to change), which worked well in testing on the real phone; raise it if small or distant movement is missed.

## Commands

| Task | Command |
|---|---|
| Install deps | `npm install` |
| Dev server | `npm run dev` |
| Build | `npm run build` |
| Preview prod build | `npm run preview` |
| Unit tests | `npm run test` |
| Type check | `npm run typecheck` |
| Regenerate icons | `npm run icons` |

The service worker is only registered in production builds. To test install/offline, use `npm run build` then `npm run preview`.

## Testing on the phone

1. On the phone: enable Developer options → USB debugging. Connect over USB.
2. On the laptop, open `chrome://inspect` in desktop Chrome, click **Port forwarding**, add `5173 → localhost:5173` (dev) and/or `4173 → localhost:4173` (preview), enable it.
3. On the phone, open `http://localhost:5173` (or `4173`). `localhost` counts as a secure context, so camera APIs work without HTTPS certificates.
4. Use the **inspect** link in `chrome://inspect` to see the phone's console.

For everyday use, deploy `dist/` to a free HTTPS static host (GitHub Pages, Cloudflare Pages, Azure Static Web Apps) and install it from Chrome's menu → *Install app*.

## Known limitations

- **Screen must stay on and the app in the foreground.** Browsers stop camera capture when the screen locks or the tab goes to the background. The app holds a wake lock and offers a black-screen mode instead. True screen-off recording would need a native Android app with a foreground service — out of scope.
- **Android / Chrome only.** iOS Safari's PWA camera handling is unreliable (camera freezes when backgrounded); not supported.
- **Pre-roll needs WebCodecs** (current Chrome for Android has it). Without it, or with pre-roll set to 0, recording starts when motion is detected and the ~1 s before is lost. Right after arming or after the camera restarts, the buffer holds less than the full pre-roll.

## Where recordings live

Clips are stored in the browser's private storage on this phone (Origin Private File System + IndexedDB). **Clearing the site's data or uninstalling the app deletes them.** Use Share or Download on a clip to keep a copy elsewhere. Chrome may also clear site storage when the phone is very low on space unless the storage is marked persistent — installing the app usually grants that; the Clips screen says if it was not granted.

## Privacy

Point the camera only at your own space and keep audio off (the default). Recording people who haven't been told, or shared/public areas, can conflict with Serbia's personal-data-protection rules. Recordings stay on this phone unless you export them.
