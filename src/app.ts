// Shared app-wide state, so screens and the status bar observe the same
// machine, plus the glue between camera, wake lock and the state machine.
import { camera, initCamera } from './camera/camera';
import { initMotion } from './motion/motion';
import { initialMachine, isArmed, transition, type AppEvent } from './state';
import { createStore } from './store';
import { initWakeLock, keepAwake } from './wakelock';

export const machine = createStore(initialMachine);

export function dispatch(ev: AppEvent): void {
  machine.set((m) => transition(m, ev));
}

/** Wire subsystems together. Call once at startup. */
export function initApp(): void {
  initCamera();
  initWakeLock();
  initMotion();

  const sync = () => {
    const cam = camera.get();
    const armed = isArmed(machine.get().state);

    // Keep the screen on whenever the camera is in use or we're armed: a
    // locked screen kills the camera within seconds.
    keepAwake(armed || cam.kind === 'live' || cam.kind === 'starting');

    // Armed and the camera could not be (re)started → loud ERROR state.
    // (A 'stopped' camera is not an error yet: it auto-resumes when the page
    // is visible again, and only becomes 'error' if that fails.)
    if (armed && cam.kind === 'error') dispatch({ type: 'FAIL', reason: `Camera lost: ${cam.message}` });
  };
  camera.subscribe(sync);
  machine.subscribe(sync);
  sync();
}
