// What goes into the event log when the app state changes. Pure — unit
// tested in tests/log-rules.test.ts. The wiring lives in log/eventlog.ts.
import type { LogEntry } from '../storage/db';
import type { Machine } from '../state';

export function fmtSpan(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

const ARMED = new Set(['ARMING', 'MONITORING', 'RECORDING']);

/**
 * Log entries for one state change.
 * @param recStart when the current RECORDING span began (for "Motion — 45 s").
 */
export function transitionEntries(
  prev: Machine,
  next: Machine,
  now: number,
  recStart: number | null,
  armDelaySec: number,
): LogEntry[] {
  if (prev.state === next.state) return [];
  const out: LogEntry[] = [];
  // One entry per motion event, stamped with its start, written when it ends
  // (so it carries the length). Clips split by max length stay one event.
  if (prev.state === 'RECORDING' && recStart !== null) {
    out.push({ t: recStart, kind: 'motion', text: `Motion — ${fmtSpan(now - recStart)}` });
  }
  if (next.state === 'ARMING') out.push({ t: now, kind: 'armed', text: `Armed — ${armDelaySec} s countdown` });
  if (next.state === 'MONITORING' && prev.state === 'ARMING') out.push({ t: now, kind: 'watching', text: 'Watching for motion' });
  if (next.state === 'DISARMED' && ARMED.has(prev.state)) {
    out.push({ t: now, kind: 'disarmed', text: prev.state === 'ARMING' ? 'Arming cancelled' : 'Disarmed' });
  }
  if (next.state === 'ERROR') out.push({ t: now, kind: 'error', text: `Error: ${next.error ?? 'unknown'}` });
  if (prev.state === 'ERROR' && next.state === 'IDLE') out.push({ t: now, kind: 'app', text: 'Reset after error' });
  return out;
}
