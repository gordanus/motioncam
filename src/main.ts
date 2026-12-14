import './ui/styles.css';
import { initApp } from './app';
import { initController } from './controller';
import { initEventLog } from './log/eventlog';
import { initPower } from './power';
import { initLibrary } from './storage/library';
import { mountBlackScreen } from './ui/blackscreen';
import { clipsScreen } from './ui/clips';
import type { Screen } from './ui/dom';
import { liveScreen } from './ui/live';
import { logScreen } from './ui/log';
import { settingsScreen } from './ui/settings';
import { mountStatus } from './ui/status';

// Hash routing: works from any sub-path and needs no server rewrites.
const routes: Record<string, Screen> = {
  live: liveScreen,
  clips: clipsScreen,
  log: logScreen,
  settings: settingsScreen,
};

const screenRoot = document.getElementById('screen')!;
let cleanup: (() => void) | null = null;

function currentRoute(): string {
  const name = location.hash.replace(/^#\/?/, '');
  return name in routes ? name : 'live';
}

function navigate(): void {
  const name = currentRoute();
  cleanup?.();
  screenRoot.replaceChildren();
  cleanup = routes[name]!(screenRoot);
  for (const a of document.querySelectorAll<HTMLAnchorElement>('nav a')) {
    a.toggleAttribute('aria-current', a.dataset.route === name);
  }
}

// Tells the inline safety net in index.html that the app started.
(window as Window & { __motioncamBooted?: boolean }).__motioncamBooted = true;
initApp();
initController();
initEventLog();
void initLibrary();
void initPower();
mountStatus(document.getElementById('status')!);
mountBlackScreen();
window.addEventListener('hashchange', navigate);
navigate();

// Service worker = offline app shell. Production only: in dev it would cache
// Vite's modules and serve stale code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.error('SW registration failed', err));
  });
}
