import { describe, expect, it } from 'vitest';
import { fmtSpan, transitionEntries } from '../src/log/rules';
import type { Machine } from '../src/state';

const m = (state: Machine['state'], error?: string): Machine => ({ state, error });
const T = 1_000_000;

describe('transitionEntries', () => {
  it('logs arming with the countdown, then watching', () => {
    expect(transitionEntries(m('IDLE'), m('ARMING'), T, null, 15)).toEqual([
      { t: T, kind: 'armed', text: 'Armed — 15 s countdown' },
    ]);
    expect(transitionEntries(m('ARMING'), m('MONITORING'), T, null, 15)).toEqual([
      { t: T, kind: 'watching', text: 'Watching for motion' },
    ]);
  });

  it('logs one motion event with its start time and length when it ends', () => {
    expect(transitionEntries(m('MONITORING'), m('RECORDING'), T, null, 15)).toEqual([]);
    expect(transitionEntries(m('RECORDING'), m('MONITORING'), T + 45_000, T, 15)).toEqual([
      { t: T, kind: 'motion', text: 'Motion — 45 s' },
    ]);
  });

  it('disarming while recording logs the motion and the disarm', () => {
    const e = transitionEntries(m('RECORDING'), m('DISARMED'), T + 125_000, T, 15);
    expect(e.map((x) => x.text)).toEqual(['Motion — 2 min 05 s', 'Disarmed']);
  });

  it('cancelling the countdown, errors and reset', () => {
    expect(transitionEntries(m('ARMING'), m('DISARMED'), T, null, 15)[0]!.text).toBe('Arming cancelled');
    expect(transitionEntries(m('MONITORING'), m('ERROR', 'Camera lost'), T, null, 15)[0]!.text).toBe('Error: Camera lost');
    expect(transitionEntries(m('ERROR', 'x'), m('IDLE'), T, null, 15)[0]!.text).toBe('Reset after error');
  });

  it('no entry when nothing changed', () => {
    expect(transitionEntries(m('MONITORING'), m('MONITORING'), T, null, 15)).toEqual([]);
  });

  it('formats spans', () => {
    expect(fmtSpan(400)).toBe('1 s');
    expect(fmtSpan(59_400)).toBe('59 s');
    expect(fmtSpan(61_000)).toBe('1 min 01 s');
  });
});
