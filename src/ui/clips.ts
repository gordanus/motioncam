// Clips screen. Milestone 4: session clips held in memory (lost on reload).
// Milestone 5 moves them to on-device storage with thumbnails; Milestone 6
// adds share / keep / retention.
import { clips, deleteClip, type Clip } from '../recorder/clips';
import { h, type Screen } from './dom';

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

const reasonText: Record<Clip['reason'], string> = {
  'motion-ended': 'motion ended',
  'max-length': 'max length — continues in next clip',
  disarmed: 'disarmed',
  'stream-ended': 'camera stopped',
  error: 'recording error',
};

function clipCard(c: Clip): HTMLElement {
  const when = new Date(c.startedAt).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return h(
    'article',
    { class: 'clip' },
    h('strong', null, when),
    h('span', { class: 'muted small' }, `${fmtDuration(c.durationMs)} · ${fmtBytes(c.bytes)} · ${c.mime.ext.toUpperCase()} · ${reasonText[c.reason]}`),
    h('video', { src: c.url, controls: true, preload: 'metadata', playsInline: true }),
    h(
      'div',
      { class: 'row' },
      h('a', { class: 'btn', href: c.url, download: c.filename }, 'Download'),
      h('button', { class: 'btn', onclick: () => deleteClip(c.id) }, 'Delete'),
    ),
  );
}

export const clipsScreen: Screen = (root) => {
  const list = h('div', { class: 'screen-list' });
  const render = () => {
    const cs = clips.get();
    list.replaceChildren(...(cs.length ? cs.map(clipCard) : [h('p', null, 'No clips yet. Arm the camera and walk past it.')]));
  };
  root.append(
    h(
      'section',
      { class: 'screen' },
      h('h2', null, 'Clips'),
      h(
        'p',
        { class: 'notice' },
        'Preview build: clips are kept only until the app is closed or reloaded. Saving to the phone comes in the next update — use Download to keep one now.',
      ),
      list,
    ),
  );
  render();
  return clips.subscribe(render);
};
