// Screen Wake Lock: keeps the screen from dimming/locking while the camera is
// needed (a locked screen kills camera capture in Chrome).
//
// Web-API facts:
//  - navigator.wakeLock.request('screen') only works while the page is
//    visible, and the browser releases the lock automatically whenever the
//    page is hidden. It is NOT re-acquired automatically — we do that on
//    `visibilitychange`.
//  - The request can be refused (e.g. Android battery saver), and the system
//    may release a held lock at any time; the sentinel fires `release`.

import { createStore } from './store';

export type WakeLockState =
  | { status: 'off' }
  | { status: 'active' }
  /** Wanted, but page is hidden; will re-acquire when visible. */
  | { status: 'waiting' }
  | { status: 'failed'; message: string }
  | { status: 'unsupported' };

export const wakeLock = createStore<WakeLockState>({ status: 'off' });

let wanted = false;
let sentinel: WakeLockSentinel | null = null;
let acquiring: Promise<void> | null = null;

function supported(): boolean {
  return 'wakeLock' in navigator;
}

function acquire(): Promise<void> {
  acquiring ??= doAcquire().finally(() => (acquiring = null));
  return acquiring;
}

async function doAcquire(): Promise<void> {
  if (!wanted) return;
  if (!supported()) return wakeLock.set({ status: 'unsupported' });
  if (document.visibilityState !== 'visible') return wakeLock.set({ status: 'waiting' });
  if (sentinel && !sentinel.released) return wakeLock.set({ status: 'active' });

  try {
    const s = await navigator.wakeLock.request('screen');
    if (!wanted) {
      await s.release();
      return;
    }
    sentinel = s;
    s.addEventListener('release', () => {
      if (sentinel === s) sentinel = null;
      if (!wanted) return;
      wakeLock.set(
        document.visibilityState === 'visible'
          ? { status: 'failed', message: 'The system released the screen wake lock.' }
          : { status: 'waiting' },
      );
    });
    wakeLock.set({ status: 'active' });
  } catch (err) {
    wakeLock.set({
      status: 'failed',
      message: `Screen wake lock refused${err instanceof Error && err.message ? `: ${err.message}` : ''}. Battery saver may block it.`,
    });
  }
}

/** Turn "keep the screen on" on or off. Idempotent. */
export function keepAwake(on: boolean): void {
  if (on === wanted) return;
  wanted = on;
  if (on) {
    void acquire();
  } else {
    const s = sentinel;
    sentinel = null;
    void s?.release();
    wakeLock.set({ status: 'off' });
  }
}

/** Manual retry, e.g. from a tap on the warning. */
export function retryWakeLock(): void {
  if (wanted) void acquire();
}

/** Install page-level listeners. Call once at startup. */
export function initWakeLock(): void {
  document.addEventListener('visibilitychange', () => {
    if (!wanted) return;
    if (document.visibilityState === 'visible') void acquire();
    else wakeLock.set({ status: 'waiting' });
  });
}
