// Status bar: state badge + warnings (camera stopped, wake lock lost, motion
// pipeline stalled, storage low, ...). Battery warnings come in Milestone 7.
import { machine } from '../app';
import { camera, restartCamera, startCamera } from '../camera/camera';
import { motion } from '../motion/motion';
import { storageInfo } from '../storage/library';
import { computeWarnings, type Warning } from '../warnings';
import { retryWakeLock, wakeLock } from '../wakelock';
import { h } from './dom';

const onTap: Partial<Record<Warning['kind'], () => void>> = {
  camera: () => void startCamera(),
  motion: () => void restartCamera(),
  wakelock: retryWakeLock,
  storage: () => {
    location.hash = '#/clips';
  },
};

export function mountStatus(root: HTMLElement): void {
  const badge = h('span', { class: 'badge' });
  const list = h('div', { class: 'warnings', role: 'status', 'aria-live': 'polite' });
  root.append(h('div', { class: 'status-row' }, h('span', { class: 'brand' }, 'MotionCam'), badge), list);

  let lastKey = '';
  const render = () => {
    const m = machine.get();
    badge.textContent = m.state;
    badge.dataset.state = m.state;

    const si = storageInfo.get();
    const store = si && { freeBytes: si.quota > 0 ? si.quota - si.usage : null, blockedByKept: si.blockedByKept };
    const ws = computeWarnings(m, camera.get(), wakeLock.get(), motion.get(), store ?? undefined);
    // The motion store updates ~5×/s; only touch the DOM when warnings change.
    const key = JSON.stringify(ws);
    if (key === lastKey) return;
    lastKey = key;
    list.replaceChildren(
      ...ws.map((w) => {
        const tap = onTap[w.kind];
        return tap
          ? h('button', { class: `warning ${w.level}`, onclick: tap }, w.text)
          : h('div', { class: `warning ${w.level}` }, w.text);
      }),
    );
  };
  render();
  machine.subscribe(render);
  camera.subscribe(render);
  wakeLock.subscribe(render);
  storageInfo.subscribe(render);
  motion.subscribe((m, prev) => {
    if (m.status !== prev.status || m.stalled !== prev.stalled || m.message !== prev.message) render();
  });
}
