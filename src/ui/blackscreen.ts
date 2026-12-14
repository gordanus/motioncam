// "Black screen" mode: a full-screen near-black overlay with a dim clock and a
// status dot, so the phone looks off while the camera keeps working.
//
// Why not just turn the screen off? A web page can't: Chrome stops camera
// capture ~15 s after the screen locks. So the screen stays on (wake lock)
// and we draw black instead — on an OLED panel black pixels are switched off
// and draw almost no power. The page can't change the backlight brightness;
// on LCD phones lower it by hand.
//
// - Tap anywhere: back to the normal controls (Live screen).
// - Entered automatically (setting, on by default) when watching starts after
//   the countdown, and after a minute without touching the screen while armed.
// - Left automatically when disarmed, or on ERROR so the problem is visible.
// - The clock drifts every minute so nothing stays lit in one spot (burn-in).
import { machine } from '../app';
import { recordingSince } from '../controller';
import { settings } from '../settings';
import { createStore } from '../store';
import { h } from './dom';
import { activeWarnings } from './status';

export const blackScreen = createStore(false);

/** Armed and untouched this long → black screen (when the setting is on). */
const IDLE_MS = 60_000;

let wentFullscreen = false;

/**
 * @param fromGesture true when called from a tap: only then may the page go
 *                    full screen (hiding Android's status/navigation bars).
 */
export function enterBlackScreen(fromGesture = false): void {
  if (blackScreen.get()) return;
  blackScreen.set(true);
  if (fromGesture && !document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement
      .requestFullscreen({ navigationUI: 'hide' })
      .then(() => (wentFullscreen = true))
      .catch(() => {});
  }
}

export function exitBlackScreen(): void {
  if (!blackScreen.get()) return;
  blackScreen.set(false);
  if (wentFullscreen && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  wentFullscreen = false;
}

const fmtElapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function mountBlackScreen(): void {
  const clock = h('div', { class: 'bs-clock' });
  const dot = h('span', { class: 'bs-dot' });
  const label = h('span');
  const warn = h('div', { class: 'bs-warn' });
  const content = h('div', { class: 'bs-content' }, clock, h('div', { class: 'bs-status' }, dot, label), warn);
  const root = h('div', { class: 'blackscreen', hidden: true, role: 'button', 'aria-label': 'Tap to show controls' }, content);
  document.body.append(root);

  // `click`, not `pointerdown`: hiding on pointerdown would let the same tap
  // land on whatever button is underneath.
  root.addEventListener('click', () => {
    exitBlackScreen();
    if (!location.hash.startsWith('#/live')) location.hash = '#/live';
  });

  const render = () => {
    const now = new Date();
    clock.textContent = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    const st = machine.get().state;
    dot.className = `bs-dot ${st.toLowerCase()}`;
    const since = recordingSince.get();
    label.textContent =
      st === 'RECORDING' ? `REC ${since ? fmtElapsed(Date.now() - since) : ''}` : st === 'ARMING' ? 'arming' : 'watching';
    const w = activeWarnings.get()[0];
    warn.textContent = w ? w.text : '';
    warn.className = `bs-warn ${w?.level ?? ''}`;
  };

  // Burn-in protection: move the content to a random spot every minute.
  const drift = () => {
    const x = Math.round((Math.random() - 0.5) * 40);
    const y = Math.round((Math.random() - 0.5) * 50);
    content.style.transform = `translate(${x}vw, ${y}vh)`;
  };

  let tick: ReturnType<typeof setInterval> | null = null;
  let driftTimer: ReturnType<typeof setInterval> | null = null;
  blackScreen.subscribe((on) => {
    root.hidden = !on;
    document.body.classList.toggle('blacked-out', on);
    if (tick) clearInterval(tick);
    if (driftTimer) clearInterval(driftTimer);
    tick = driftTimer = null;
    if (on) {
      render();
      drift();
      tick = setInterval(render, 1000);
      driftTimer = setInterval(drift, 60_000);
    }
  });
  activeWarnings.subscribe(() => blackScreen.get() && render());

  // --- Automatic enter / exit ---------------------------------------------
  machine.subscribe((m, prev) => {
    if (m.state === 'MONITORING' && prev.state === 'ARMING' && settings.get().blackScreenWhenArmed) enterBlackScreen();
    if (m.state === 'ERROR' || m.state === 'IDLE' || m.state === 'DISARMED') exitBlackScreen();
    if (blackScreen.get()) render();
  });

  let lastTouch = Date.now();
  const touched = () => (lastTouch = Date.now());
  document.addEventListener('pointerdown', touched, { capture: true, passive: true });
  document.addEventListener('keydown', touched, { capture: true });
  setInterval(() => {
    const st = machine.get().state;
    const watching = st === 'MONITORING' || st === 'RECORDING';
    if (watching && settings.get().blackScreenWhenArmed && Date.now() - lastTouch > IDLE_MS) enterBlackScreen();
  }, 5000);

  // The user left full screen (back gesture): keep the black overlay but
  // don't try to leave full screen again later.
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) wentFullscreen = false;
  });
}
