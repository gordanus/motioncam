// Live screen: camera preview + arm/disarm.
// The camera stream lives in camera.ts, not here, so switching to another tab
// doesn't stop it; this screen only attaches the stream to a <video>.
import { dispatch, machine } from '../app';
import { camera, cameraPermission, enableZoom, setZoom, startCamera, stopCamera, zoomKnown, type CameraStatus } from '../camera/camera';
import { MAX_SENSITIVITY, MIN_SENSITIVITY } from '../motion/detector';
import { ignoreZones, motion, onHeat } from '../motion/motion';
import { countIgnored } from '../motion/zones';
import { settings, updateSettings } from '../settings';
import { armingEndsAt, recordingMime, recordingSince } from '../controller';
import { isArmed } from '../state';
import { wakeLock } from '../wakelock';
import { blackScreen, enterBlackScreen } from './blackscreen';
import { h, type Screen } from './dom';
import { createZoneEditor } from './zone-editor';

function fmtInfo(s: Extract<CameraStatus, { kind: 'live' }>): string {
  const { width, height, frameRate, label } = s.info;
  const parts = [];
  if (width && height) parts.push(`${width}×${height}`);
  if (frameRate) parts.push(`${Math.round(frameRate)} fps`);
  if (label) parts.push(label);
  parts.push(s.info.audio ? 'sound on' : 'no sound');
  if (s.info.audioProblem) parts.push(s.info.audioProblem);
  if (s.info.zoomProblem) parts.push(s.info.zoomProblem);
  return parts.join(' · ');
}

const wakeText: Record<string, string> = {
  off: 'Screen may sleep',
  active: 'Screen kept on',
  waiting: 'Screen lock: waiting',
  failed: 'Screen lock: failed',
  unsupported: 'Screen lock: unsupported',
};

export const liveScreen: Screen = (root) => {
  const video = h('video', { muted: true, playsInline: true, autoplay: true, disablePictureInPicture: true });
  const heatCanvas = h('canvas', { class: 'heat' });
  const overlay = h('div', { class: 'overlay' });
  const countdown = h('div', { class: 'countdown', hidden: true });
  const zoneEditor = createZoneEditor((editing) => preview.classList.toggle('editing-zones', editing));
  const preview = h('div', { class: 'preview' }, video, heatCanvas, zoneEditor.canvas, countdown, overlay);

  // Size the box to the real stream aspect ratio (portrait phones often get
  // a rotated 720×1280 stream even though we asked for 1280×720).
  const fitAspect = () => {
    if (video.videoWidth && video.videoHeight) {
      preview.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
      zoneEditor.setAspect(video.videoWidth / video.videoHeight);
    }
  };
  video.addEventListener('loadedmetadata', fitAspect);
  video.addEventListener('resize', fitAspect);

  // --- Motion overlay: changed pixels from the worker, drawn in red ---------
  // The canvas is the detector's working size (e.g. 160×90) and CSS stretches
  // it over the video; both share the stream's aspect ratio so they line up.
  const heatCtx = heatCanvas.getContext('2d')!;
  let heatImg: ImageData | null = null;
  const drawHeat = (heat: Uint8Array, w: number, hgt: number) => {
    if (heatCanvas.width !== w || heatCanvas.height !== hgt || !heatImg) {
      heatCanvas.width = w;
      heatCanvas.height = hgt;
      heatImg = heatCtx.createImageData(w, hgt);
    }
    const px = heatImg.data;
    for (let i = 0, j = 0; i < heat.length; i++, j += 4) {
      px[j] = 255;
      px[j + 1] = 40;
      px[j + 2] = 40;
      px[j + 3] = heat[i] ? 150 : 0;
    }
    heatCtx.putImageData(heatImg, 0, 0);
  };

  // --- Motion level meter + sensitivity -------------------------------------
  // Log scale centred on the trigger threshold: the left edge is 1/10 of
  // the threshold, the right edge 10×. Linear would leave the bar either
  // pinned or invisible, since real scores span several orders of magnitude.
  const meterFill = h('div', { class: 'meter-fill' });
  const meter = h('div', { class: 'meter', title: 'Motion level' }, meterFill, h('div', { class: 'meter-mark' }));
  const meterText = h('span', { class: 'small muted' });
  const sensValue = h('strong');
  const sensSlider = h('input', {
    type: 'range',
    min: MIN_SENSITIVITY,
    max: MAX_SENSITIVITY,
    step: 1,
    value: settings.get().sensitivity,
    oninput: () => updateSettings({ sensitivity: Number(sensSlider.value) }),
  });
  const overlayToggle = h('input', {
    type: 'checkbox',
    checked: settings.get().showMotionOverlay,
    onchange: () => updateSettings({ showMotionOverlay: overlayToggle.checked }),
  });
  // Front/back switch (also in Settings). Not while armed: it restarts the camera.
  const switchBtn = h('button', {
    class: 'btn',
    onclick: () => updateSettings({ facingMode: settings.get().facingMode === 'user' ? 'environment' : 'user' }),
  });
  // --- Zoom ------------------------------------------------------------------
  // Hidden while armed: zooming looks like motion and would start a recording.
  let zoomDragging = false;
  const zoomLabel = h('strong');
  const zoomSlider = h('input', {
    type: 'range',
    oninput: () => {
      zoomDragging = true;
      zoomLabel.textContent = fmtZoom(Number(zoomSlider.value));
      void setZoom(Number(zoomSlider.value));
    },
    onchange: () => {
      zoomDragging = false;
      saveZoom(Number(zoomSlider.value));
    },
  });
  const fmtZoom = (z: number) => `${z.toFixed(1)}×`;
  const zoomNote = h('p', { class: 'small muted', hidden: true });
  const saveZoom = (zoom: number) => {
    updateSettings({ zoom }); // app.ts passes it on to the camera
    const zones = countIgnored(ignoreZones.get()) > 0;
    zoomNote.textContent = zones ? 'Check your ignore zones: they don’t move with the zoom.' : '';
    zoomNote.hidden = !zones;
  };
  const zoomReset = h('button', { class: 'btn small', onclick: () => saveZoom(1) }, 'Reset');
  const zoomRow = h('div', { class: 'row between' }, h('span', null, 'Zoom ', zoomLabel), zoomSlider, zoomReset);
  const zoomEnable = h(
    'button',
    {
      class: 'btn',
      onclick: async () => {
        zoomEnable.disabled = true;
        const ok = await enableZoom();
        zoomEnable.disabled = false;
        if (ok) updateSettings({ zoomEnabled: true });
        zoomNote.textContent = ok ? '' : 'Zoom is not available: this camera doesn’t offer it to Chrome, or permission was refused.';
        zoomNote.hidden = ok;
      },
    },
    'Enable zoom',
  );
  const renderZoom = (s: CameraStatus, armed: boolean) => {
    const z = s.kind === 'live' ? s.info.zoom : undefined;
    zoomRow.hidden = armed || !z;
    zoomEnable.hidden = armed || s.kind !== 'live' || !!z || !s.info.zoomChecked || !zoomKnown();
    if (armed) zoomNote.hidden = true;
    if (!z || zoomDragging) return;
    zoomSlider.min = String(z.min);
    zoomSlider.max = String(z.max);
    zoomSlider.step = String(z.step);
    zoomSlider.value = String(z.value);
    zoomLabel.textContent = fmtZoom(z.value);
  };
  const motionPanel = h(
    'div',
    { class: 'panel' },
    zoomRow,
    zoomNote,
    h('div', { class: 'row between' }, h('span', null, 'Motion level'), meterText),
    meter,
    h('label', { class: 'row between' }, h('span', null, 'Sensitivity ', sensValue), sensSlider),
    h('label', { class: 'row check' }, overlayToggle, h('span', null, 'Show changed pixels on the preview')),
    h('div', { class: 'row' }, zoneEditor.openButton, switchBtn, zoomEnable),
  );

  const renderMotion = () => {
    const m = motion.get();
    const active = m.status === 'running';
    const pos = active && m.score > 0 ? Math.min(1, Math.max(0, (Math.log10(m.score / m.threshold) + 1) / 2)) : 0;
    meterFill.style.width = `${(pos * 100).toFixed(1)}%`;
    meter.classList.toggle('hot', active && m.motion);
    meterText.textContent = active
      ? `${(m.score * 100).toFixed(2)}% changed · trigger ${(m.threshold * 100).toFixed(2)}%`
      : 'not running';
    if (!active) heatCtx.clearRect(0, 0, heatCanvas.width, heatCanvas.height);
  };
  const renderSettings = () => {
    const s = settings.get();
    sensValue.textContent = String(s.sensitivity);
    sensSlider.value = String(s.sensitivity);
    overlayToggle.checked = s.showMotionOverlay;
    switchBtn.textContent = s.facingMode === 'user' ? 'Use back camera' : 'Use front camera';
    heatCanvas.hidden = !s.showMotionOverlay;
  };

  const info = h('p', { class: 'muted small' });
  const stateLabel = h('p', { class: 'arm-status' });

  const armBtn = h(
    'button',
    {
      class: 'btn primary',
      onclick: async () => {
        // Arming needs a working camera; starting it here also covers the
        // first-time permission prompt (which wants a user gesture anyway).
        if (await startCamera()) dispatch({ type: 'ARM' });
      },
    },
    'Arm',
  );
  const disarmBtn = h('button', { class: 'btn', onclick: () => dispatch({ type: 'DISARM' }) }, 'Disarm');
  const resetBtn = h('button', { class: 'btn', onclick: () => dispatch({ type: 'RESET' }) }, 'Reset');
  const camOffBtn = h('button', { class: 'btn secondary', onclick: stopCamera }, 'Stop camera');
  const screenOffBtn = h('button', { class: 'btn secondary', onclick: () => enterBlackScreen(true) }, 'Black screen');

  // Dev-only shortcuts for testing on the desk.
  const sim = import.meta.env.DEV
    ? h(
        'div',
        { class: 'row sim' },
        h('button', { class: 'btn small', onclick: () => dispatch({ type: 'COUNTDOWN_DONE' }) }, 'sim: skip countdown'),
        h(
          'button',
          {
            class: 'btn small',
            // Fires `ended` the way the browser does when it kills the camera.
            onclick: () => {
              const s = camera.get();
              if (s.kind === 'live') s.stream.getVideoTracks()[0]?.dispatchEvent(new Event('ended'));
            },
          },
          'sim: camera killed',
        ),
      )
    : null;

  const renderOverlay = (s: CameraStatus) => {
    const start = (label: string) => h('button', { class: 'btn primary', onclick: () => void startCamera() }, label);
    switch (s.kind) {
      case 'off':
        overlay.replaceChildren(start('Start camera'));
        break;
      case 'starting':
        overlay.replaceChildren(h('span', null, 'Starting camera…'));
        break;
      case 'live':
        overlay.replaceChildren(...(s.muted ? [h('span', null, 'Camera paused by the system…')] : []));
        break;
      case 'stopped':
        overlay.replaceChildren(
          h('button', { class: 'overlay-tap', onclick: () => void startCamera() },
            h('strong', null, 'Camera stopped — tap to resume'),
            h('span', { class: 'small' }, s.reason),
          ),
        );
        break;
      case 'error':
        overlay.replaceChildren(h('p', { class: 'error-text' }, s.message), start('Try again'));
        break;
    }
    overlay.hidden = overlay.childElementCount === 0;
  };

  const fmtClock = (ms: number) => {
    const sec = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  };
  const renderArmStatus = () => {
    const m = machine.get();
    stateLabel.className = `arm-status ${m.state.toLowerCase()}`;
    countdown.hidden = m.state !== 'ARMING';
    switch (m.state) {
      case 'IDLE':
      case 'DISARMED':
        stateLabel.textContent = recordingMime
          ? 'Not armed.'
          : 'Not armed. This browser cannot record video — motion is shown but nothing will be saved.';
        break;
      case 'ARMING': {
        const end = armingEndsAt.get();
        const left = Math.max(0, end ? Math.ceil((end - Date.now()) / 1000) : 0);
        stateLabel.textContent = `Arming in ${left} s — leave the room.`;
        countdown.textContent = String(left);
        break;
      }
      case 'MONITORING':
        stateLabel.textContent = 'Armed — watching for motion.';
        break;
      case 'RECORDING': {
        const since = recordingSince.get();
        stateLabel.textContent = `● REC ${since ? fmtClock(Date.now() - since) : ''}`;
        break;
      }
      case 'ERROR':
        stateLabel.textContent = `Error — ${m.error}`;
        break;
    }
  };
  const ticker = setInterval(renderArmStatus, 500);

  const render = () => {
    const m = machine.get();
    const s = camera.get();

    if (s.kind === 'live') {
      if (video.srcObject !== s.stream) {
        video.srcObject = s.stream;
        video.play().catch(() => {}); // autoplay of a muted stream is allowed
      }
    } else if (video.srcObject) {
      video.srcObject = null;
    }
    renderOverlay(s);

    info.textContent = [s.kind === 'live' ? fmtInfo(s) : '', wakeText[wakeLock.get().status]]
      .filter(Boolean)
      .join(' · ');
    renderArmStatus();

    const armed = isArmed(m.state);
    armBtn.hidden = armed || m.state === 'ERROR';
    disarmBtn.hidden = !armed;
    resetBtn.hidden = m.state !== 'ERROR';
    camOffBtn.hidden = armed || s.kind !== 'live';
    screenOffBtn.hidden = !armed;
    switchBtn.hidden = armed;
    renderZoom(s, armed);
  };

  root.append(
    h(
      'section',
      { class: 'screen' },
      preview,
      // Arm controls right under the preview, so arming never needs a scroll.
      h('div', { class: 'row arm-controls' }, armBtn, disarmBtn, screenOffBtn, resetBtn, camOffBtn),
      zoneEditor.toolbar,
      stateLabel,
      info,
      motionPanel,
      sim,
    ),
  );
  render();
  renderMotion();
  renderSettings();

  // Start automatically if permission was granted before (no prompt shown).
  if (camera.get().kind === 'off') {
    void cameraPermission().then((p) => {
      if (p === 'granted' && camera.get().kind === 'off') void startCamera();
    });
  }

  const unsubs = [
    machine.subscribe(render),
    camera.subscribe(render),
    wakeLock.subscribe(render),
    motion.subscribe(renderMotion),
    settings.subscribe(renderSettings),
    onHeat(drawHeat),
    // Black screen covers the preview: stop drawing video frames meanwhile.
    blackScreen.subscribe((on) => (on ? video.pause() : void video.play().catch(() => {}))),
    zoneEditor.dispose,
  ];
  return () => {
    clearInterval(ticker);
    unsubs.forEach((u) => u());
    video.srcObject = null;
  };
};
