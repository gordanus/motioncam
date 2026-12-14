// Settings screen. Milestone 4: recording timings. Sensitivity lives on the
// Live screen next to the motion bar so it can be tuned while watching.
// Milestone 8 adds resolution/fps, audio, camera choice and retention.
import { recordingMime } from '../controller';
import { limits, settings, updateSettings, type Settings } from '../settings';
import { h, type Screen } from './dom';

type NumKey = keyof typeof limits;

function numberField(key: NumKey, label: string, unit: string, hint: string, step = 1): HTMLElement {
  const { min, max } = limits[key];
  const input = h('input', {
    type: 'number',
    min,
    max,
    step,
    inputMode: 'decimal',
    value: settings.get()[key],
    onchange: () => {
      updateSettings({ [key]: Number(input.value) } as Partial<Settings>);
      input.value = String(settings.get()[key]); // show the clamped value
    },
  });
  return h(
    'label',
    { class: 'field' },
    h('span', null, label),
    h('div', { class: 'row check' }, input, h('span', { class: 'muted' }, unit)),
    h('span', { class: 'muted small' }, `${hint} (${min}–${max} ${unit})`),
  );
}

export const settingsScreen: Screen = (root) => {
  root.append(
    h(
      'section',
      { class: 'screen' },
      h('h2', null, 'Settings'),
      numberField('armDelaySec', 'Arming countdown', 's', 'Time to leave the room after tapping Arm'),
      numberField('noMotionStopSec', 'Stop recording after no motion for', 's', 'Shorter = smaller clips, but may split one visit into several'),
      numberField('maxClipMin', 'Maximum clip length', 'min', 'Longer recordings continue in a new file', 0.5),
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
  return () => {};
};
