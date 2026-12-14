// Settings screen: recording timings and clip clean-up (retention).
// Sensitivity lives on the Live screen next to the motion bar so it can be
// tuned while watching; ignore zones are painted on the Live screen too.
// Milestone 8 adds resolution/fps, audio, camera choice.
import { recordingMime } from '../controller';
import { limits, settings, updateSettings, type Settings } from '../settings';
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

export const settingsScreen: Screen = (root) => {
  const usage = h('p', { class: 'muted small' });
  const renderUsage = () => {
    const si = storageInfo.get();
    usage.textContent = si
      ? `App storage now: ${fmtBytes(si.usage)} used, ${fmtBytes(Math.max(0, si.quota - si.usage))} available.` +
        (si.persisted === false ? ' Storage is not permanent yet — install the app to protect clips.' : '')
      : '';
  };
  renderUsage();
  const unsub = storageInfo.subscribe(renderUsage);
  root.append(
    h(
      'section',
      { class: 'screen' },
      h('h2', null, 'Settings'),
      numberField('armDelaySec', 'Arming countdown', 's', 'Time to leave the room after tapping Arm'),
      numberField('noMotionStopSec', 'Stop recording after no motion for', 's', 'Shorter = smaller clips, but may split one visit into several'),
      numberField('maxClipMin', 'Maximum clip length', 'min', 'Longer recordings continue in a new file', 0.5),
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
      numberField('maxStorageGB', 'Keep clips up to', 'GB', 'Total size of clips not marked Keep (≈ 50 min of 720p per GB)', 0.5),
      numberField('maxAgeDays', 'Delete clips older than', 'days', '0 = never delete by age'),
      usage,
      h(
        'p',
        { class: 'muted small' },
        recordingMime
          ? `Recording format: ${recordingMime.mimeType} (≈ 19 MB per recorded minute at 720p). Audio is off.`
          : 'This browser cannot record video.',
      ),
      h('p', { class: 'muted small' }, `Version ${__APP_VERSION__}`),
    ),
  );
  return unsub;
};
