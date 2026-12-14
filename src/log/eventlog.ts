// Feeds the event log from app state: arming, motion events with their
// length, errors, camera drop-outs while armed, charger plugged/unplugged.
// (Clean-up deletions are logged by storage/library.ts.)
import { machine } from '../app';
import { camera } from '../camera/camera';
import { power } from '../power';
import { settings } from '../settings';
import { isArmed } from '../state';
import { loadEventLog, logEvent } from '../storage/events';
import { transitionEntries } from './rules';

export function initEventLog(): void {
  void loadEventLog();
  logEvent('app', 'App opened');

  let recStart: number | null = null;
  machine.subscribe((next, prev) => {
    const now = Date.now();
    for (const e of transitionEntries(prev, next, now, recStart, settings.get().armDelaySec)) logEvent(e.kind, e.text, e.t);
    if (next.state === 'RECORDING' && prev.state !== 'RECORDING') recStart = now;
    if (next.state !== 'RECORDING') recStart = null;
  });

  // Camera drop-outs while armed (the screen was locked, the app went to the
  // background, ...). Resumed = live again after a logged stop.
  let stopLogged = false;
  camera.subscribe((c, prev) => {
    if (!isArmed(machine.get().state)) {
      stopLogged = false;
      return;
    }
    if (c.kind === 'stopped' && prev.kind !== 'stopped') {
      logEvent('camera', `Camera stopped: ${c.reason}`);
      stopLogged = true;
    } else if (c.kind === 'live' && stopLogged) {
      logEvent('camera', 'Camera resumed');
      stopLogged = false;
    }
  });

  power.subscribe((p, prev) => {
    if (p.status !== 'ok' || prev.status !== 'ok' || p.charging === prev.charging) return;
    logEvent('power', p.charging ? 'Charger connected' : `Charger unplugged — battery ${Math.round(p.level * 100)}%`);
  });
}
