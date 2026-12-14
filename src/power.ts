// Battery / charger state via the Battery Status API (navigator.getBattery).
// Chrome for Android supports it; other browsers may not — then the status is
// 'unsupported' and no charger warning is shown.
//
// The app assumes the phone is plugged in: a camera running with the screen
// on drains a battery in a few hours.
import { createStore } from './store';

export type PowerState =
  | { status: 'unknown' }
  | { status: 'unsupported' }
  | { status: 'ok'; charging: boolean; /** 0..1 */ level: number };

export const power = createStore<PowerState>({ status: 'unknown' });

// Not in TypeScript's DOM lib (the API is Chromium-only).
interface BatteryManager extends EventTarget {
  charging: boolean;
  level: number;
}
type NavigatorWithBattery = Navigator & { getBattery?: () => Promise<BatteryManager> };

export async function initPower(): Promise<void> {
  const nav = navigator as NavigatorWithBattery;
  if (typeof nav.getBattery !== 'function') {
    power.set({ status: 'unsupported' });
    return;
  }
  try {
    const b = await nav.getBattery();
    const update = () => power.set({ status: 'ok', charging: b.charging, level: b.level });
    b.addEventListener('chargingchange', update);
    b.addEventListener('levelchange', update);
    update();
  } catch {
    power.set({ status: 'unsupported' });
  }
}
