// The event log list the UI reads ("14:32 Motion — 45 s"), backed by the
// IndexedDB `events` store. What gets logged is decided in log/eventlog.ts.
import { createStore } from '../store';
import { addEvent, clearEvents, recentEvents, trimEvents, type LogEntry, type LogKind } from './db';

export type { LogEntry, LogKind } from './db';

/** Entries kept in the database; older ones are trimmed at startup. */
const KEEP = 2000;
/** Entries loaded for display. */
const SHOW = 500;

/** Newest first. */
export const eventLog = createStore<LogEntry[]>([]);

export async function loadEventLog(): Promise<void> {
  try {
    await trimEvents(KEEP);
    const loaded = await recentEvents(SHOW);
    // Entries logged while loading are already in the store: merge by id.
    eventLog.set((cur) => {
      const ids = new Set(loaded.map((e) => e.id));
      return [...cur.filter((e) => !ids.has(e.id)), ...loaded].sort((a, b) => b.t - a.t).slice(0, SHOW);
    });
  } catch (err) {
    console.warn('Loading the event log failed', err);
  }
}

export function logEvent(kind: LogKind, text: string, t = Date.now()): void {
  void addEvent({ t, kind, text })
    .then((saved) => eventLog.set((cur) => [saved, ...cur].sort((a, b) => b.t - a.t).slice(0, SHOW)))
    .catch((err) => console.warn('Logging failed', err));
}

export async function clearEventLog(): Promise<void> {
  await clearEvents();
  eventLog.set([]);
}
