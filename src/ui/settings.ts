// Settings screen: camera, recording timings, black screen, clean-up.
// Sensitivity lives on the Live screen next to the motion bar so it can be
// tuned while watching; ignore zones are painted on the Live screen too.
// Everything is saved immediately (localStorage, see settings.ts).
import { machine } from '../app';
import { FRAME_RATES, mbPerMinute, RESOLUTIONS, type Resolution } from '../camera/describe';
import { prerollSupported, recordingMime } from '../controller';
import { prerollStatus } from '../recorder/webcodecs-recorder';
import { isArmed } from '../state';
import { limits, resetSettings, settings, updateSettings, type Settings } from '../settings';
import { storageInfo } from '../storage/library';
import { fmtBytes } from './clips';
import { h, type Screen } from './dom';

type NumKey = keyof typeof limits;

function numberField(key: NumKey, label: string, unit: string, hint: string, step = 1): HTMLElement {
  const { min, max } = limits[key];
  const save = (v: number) => {
    updateSettings({ [key]: v } as Partial<Settings>);
    input.value = String(settings.get()[key]); // show the clamped value
  };
  const input = h('input', {
    type: 'number',
    min,
    max,
    step,
    inputMode: 'decimal',
    value: settings.get()[key],
    onchange: () => save(Number(input.value)),
  });
  // −/+ buttons: easier than the keyboard on a phone mounted on a shelf.
  const bump = (dir: 1 | -1) => () => save(Math.round((settings.get()[key] + dir * step) * 100) / 100);
  return h(
    'div',
    { class: 'field' },
    h('span', null, label),
    h(
      'div',
      { class: 'stepper' },
      h('button', { class: 'btn', type: 'button', 'aria-label': `Decrease ${label}`, onclick: bump(-1) }, '−'),
      input,
      h('button', { class: 'btn', type: 'button', 'aria-label': `Increase ${label}`, onclick: bump(1) }, '+'),
      h('span', { class: 'muted' }, unit),
    ),
    h('span', { class: 'muted small' }, `${hint} (${min}–${max} ${unit})`),
  );
}

type BoolKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

function checkField(key: BoolKey, label: string, hint: string): HTMLElement {
  const input = h('input', {
    type: 'checkbox',
    checked: settings.get()[key],
    onchange: () => updateSettings({ [key]: input.checked } as Partial<Settings>),
  });
  return h(
    'div',
    { class: 'field' },
    h('label', { class: 'row check' }, input, h('span', null, label)),
    h('span', { class: 'muted small' }, hint),
  );
}

/** Row of buttons for a small set of choices (easier than a <select> on a phone). */
function choiceField<K extends keyof Settings>(
  key: K,
  label: string,
  choices: readonly { value: Settings[K]; label: string }[],
  hint: () => string,
): { el: HTMLElement; update: () => void } {
  const hintEl = h('span', { class: 'muted small' });
  const buttons = choices.map((c) =>
    h('button', { class: 'btn', type: 'button', onclick: () => updateSettings({ [key]: c.value } as Partial<Settings>) }, c.label),
  );
  const update = () => {
    const v = settings.get()[key];
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(choices[i]!.value === v)));
    hintEl.textContent = hint();
  };
  update();
  return { el: h('div', { class: 'field' }, h('span', null, label), h('div', { class: 'row choices' }, ...buttons), hintEl), update };
}

export const settingsScreen: Screen = (root) => {
  let unsubs: (() => void)[] = [];

  const build = () => {
    unsubs.forEach((u) => u());
    unsubs = [];
    root.replaceChildren();

    const usage = h('p', { class: 'muted small' });
    const renderUsage = () => {
      const si = storageInfo.get();
      usage.textContent = si
        ? `App storage now: ${fmtBytes(si.usage)} used, ${fmtBytes(Math.max(0, si.quota - si.usage))} available.` +
          (si.persisted === false ? ' Storage is not permanent yet — install the app to protect clips.' : '')
        : '';
    };
    renderUsage();

    // --- Camera: changing these restarts the camera, so locked while armed.
    const facing = choiceField('facingMode', 'Camera', [
      { value: 'environment', label: 'Back' },
      { value: 'user', label: 'Front' },
    ], () => 'The back camera is usually much better; the front one lets you see the screen while setting up.');
    const res = choiceField(
      'resolution',
      'Resolution',
      (Object.keys(RESOLUTIONS) as Resolution[]).map((r) => ({ value: r, label: r })),
      () => {
        const r = settings.get().resolution;
        const gb = Math.round(1024 / mbPerMinute(r));
        return `≈ ${mbPerMinute(r)} MB per recorded minute (≈ ${gb} min per GB). Higher = more detail, bigger files, warmer phone.`;
      },
    );
    const fps = choiceField(
      'frameRate',
      'Frame rate',
      FRAME_RATES.map((f) => ({ value: f, label: `${f} fps` })),
      () => '15 fps is enough for a security camera and runs cooler; 30 fps gives smoother video. File size stays about the same.',
    );
    const audio = checkField(
      'audio',
      'Record sound',
      'Off by default. Recording conversations of people who don’t know about it is a privacy issue — only turn this on for your own space. Chrome will ask for microphone permission.',
    );
    const cameraBox = h('fieldset', { class: 'fieldset' }, facing.el, res.el, fps.el, audio);
    const lockNote = h('p', { class: 'notice' }, 'Disarm to change camera settings — they restart the camera.');
    const renderLock = () => {
      const armed = isArmed(machine.get().state);
      cameraBox.disabled = armed;
      lockNote.hidden = !armed;
    };
    renderLock();

    const format = h('p', { class: 'muted small' });
    const saver = checkField(
      'powerSaver',
      'Save power while waiting',
      'Until something moves, the seconds kept before motion are recorded at 10 fps instead of full speed, so the phone stays cooler. Recording itself is always full speed.',
    );
    const saverInput = saver.querySelector('input')!;

    const renderFormat = () => {
      const s = settings.get();
      const ps = prerollStatus.get();
      const preOn = s.preRollSec > 0 && prerollSupported && ps.kind !== 'unsupported';
      saverInput.disabled = !preOn;
      saverInput.checked = s.powerSaver;
      const pre =
        s.preRollSec === 0
          ? 'pre-roll off'
          : !prerollSupported || ps.kind === 'unsupported'
            ? 'pre-roll unavailable in this browser'
            : `${s.preRollSec} s pre-roll${s.powerSaver ? ' (10 fps while waiting)' : ''}`;
      format.textContent = recordingMime
        ? `Recording format: ${recordingMime.container === 'video/mp4' ? 'MP4 (H.264)' : 'WebM'}, ${s.resolution} at up to ${s.frameRate} fps, sound ${s.audio ? 'on' : 'off'}, ${pre}.`
        : 'This browser cannot record video.';
    };
    renderFormat();

    let confirm: ReturnType<typeof setTimeout> | null = null;
    const resetBtn = h(
      'button',
      {
        class: 'btn',
        onclick: () => {
          if (!confirm) {
            resetBtn.textContent = 'Tap again to reset';
            confirm = setTimeout(() => {
              confirm = null;
              resetBtn.textContent = 'Reset all settings';
            }, 3000);
            return;
          }
          clearTimeout(confirm);
          resetSettings();
          build(); // fields read their values when created
        },
      },
      'Reset all settings',
    );

    root.append(
      h(
        'section',
        { class: 'screen' },
        h('h2', null, 'Settings'),
        h('h3', null, 'Camera'),
        lockNote,
        cameraBox,
        h('h3', null, 'Recording'),
        numberField('armDelaySec', 'Arming countdown', 's', 'Time to leave the room after tapping Arm'),
        numberField('noMotionStopSec', 'Stop recording after no motion for', 's', 'Shorter = smaller clips, but may split one visit into several'),
        numberField('maxClipMin', 'Maximum clip length', 'min', 'Longer recordings continue in a new file', 0.5),
        numberField(
          'preRollSec',
          'Include before motion',
          's',
          prerollSupported
            ? 'Each clip starts this long before the motion (0 = off). While armed the phone keeps encoding video, so it runs a little warmer'
            : 'Not available in this browser — clips start at the motion',
        ),
        saver,
        format,
        h('h3', null, 'Black screen'),
        checkField(
          'blackScreenWhenArmed',
          'Turn the screen black while armed',
          'When watching starts, and after a minute untouched. The camera keeps working; tap the screen to get the controls back. On OLED screens black uses almost no power.',
        ),
        h('h3', null, 'Automatic clean-up'),
        h(
          'p',
          { class: 'muted small' },
          'When a limit is reached, the oldest clips are deleted first. Clips marked ★ Keep are never deleted automatically and don’t count toward the size limit. Clean-up also keeps at least 500 MB of phone storage free so recording never stops for lack of space.',
        ),
        numberField('maxStorageGB', 'Keep clips up to', 'GB', 'Total size of clips not marked Keep', 0.5),
        numberField('maxAgeDays', 'Delete clips older than', 'days', '0 = never delete by age'),
        usage,
        h('h3', null, 'Reset'),
        h('p', { class: 'muted small' }, 'Puts every setting above (and sensitivity) back to its default. Clips, the log and ignore zones are not touched.'),
        h('div', { class: 'row' }, resetBtn),
        h('p', { class: 'muted small' }, `Version ${__APP_VERSION__}`),
      ),
    );

    unsubs.push(
      storageInfo.subscribe(renderUsage),
      machine.subscribe(renderLock),
      prerollStatus.subscribe(renderFormat),
      settings.subscribe(() => {
        facing.update();
        res.update();
        fps.update();
        renderFormat();
      }),
      () => confirm && clearTimeout(confirm),
    );
  };

  build();
  return () => unsubs.forEach((u) => u());
};
