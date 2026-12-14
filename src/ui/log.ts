// Event log screen: "14:32  Motion — 45 s", grouped by day, newest first.
import { clearEventLog, eventLog, type LogEntry } from '../storage/events';
import { h, type Screen } from './dom';

function dayLabel(t: number): string {
  const d = new Date(t);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

function row(e: LogEntry): HTMLElement {
  const el = h(
    e.kind === 'motion' ? 'button' : 'div',
    { class: `log-row ${e.kind}`, title: new Date(e.t).toLocaleString() },
    h('span', { class: 'log-time' }, time(e.t)),
    h('span', { class: 'log-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'log-text' }, e.text),
  );
  // Motion entries open the clip list (the clip starts at the same time).
  if (e.kind === 'motion') el.addEventListener('click', () => (location.hash = '#/clips'));
  return el;
}

export const logScreen: Screen = (root) => {
  const list = h('div', { class: 'log-list' });
  const empty = h('p', { class: 'muted' }, 'Nothing logged yet.');
  let confirm: ReturnType<typeof setTimeout> | null = null;
  const clearBtn = h(
    'button',
    {
      class: 'btn small',
      onclick: async () => {
        if (!confirm) {
          clearBtn.textContent = 'Tap again to clear';
          confirm = setTimeout(() => {
            confirm = null;
            clearBtn.textContent = 'Clear log';
          }, 3000);
          return;
        }
        clearTimeout(confirm);
        confirm = null;
        clearBtn.textContent = 'Clear log';
        await clearEventLog();
      },
    },
    'Clear log',
  );

  const render = () => {
    const es = eventLog.get();
    empty.hidden = es.length > 0;
    clearBtn.hidden = es.length === 0;
    const out: HTMLElement[] = [];
    let day = '';
    for (const e of es) {
      const d = dayLabel(e.t);
      if (d !== day) {
        day = d;
        out.push(h('h3', { class: 'log-day' }, d));
      }
      out.push(row(e));
    }
    list.replaceChildren(...out);
  };

  root.append(
    h(
      'section',
      { class: 'screen' },
      h('div', { class: 'row between' }, h('h2', null, 'Log'), clearBtn),
      h('p', { class: 'muted small' }, 'Arming, motion events with their length, camera drop-outs, charger and clean-up. Tap a motion event to see the clips.'),
      empty,
      list,
    ),
  );
  render();
  const unsub = eventLog.subscribe(render);
  return () => {
    unsub();
    if (confirm) clearTimeout(confirm);
  };
};
