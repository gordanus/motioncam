import { describe, expect, it } from 'vitest';
import { initialMachine, isArmed, transition, type AppEvent, type Machine } from '../src/state';

const run = (events: AppEvent[], from: Machine = initialMachine) => events.reduce(transition, from);

describe('state machine', () => {
  it('follows the arm → monitor → record → monitor → disarm path', () => {
    let m = initialMachine;
    m = transition(m, { type: 'ARM' });
    expect(m.state).toBe('ARMING');
    m = transition(m, { type: 'COUNTDOWN_DONE' });
    expect(m.state).toBe('MONITORING');
    m = transition(m, { type: 'MOTION_START' });
    expect(m.state).toBe('RECORDING');
    m = transition(m, { type: 'MOTION_END' });
    expect(m.state).toBe('MONITORING');
    m = transition(m, { type: 'DISARM' });
    expect(m.state).toBe('DISARMED');
    m = transition(m, { type: 'ARM' });
    expect(m.state).toBe('ARMING');
  });

  it('ignores events that are invalid in the current state', () => {
    expect(transition(initialMachine, { type: 'MOTION_START' })).toBe(initialMachine);
    const arming = run([{ type: 'ARM' }]);
    expect(transition(arming, { type: 'MOTION_START' })).toBe(arming);
    const disarmed = run([{ type: 'ARM' }, { type: 'DISARM' }]);
    expect(transition(disarmed, { type: 'MOTION_END' })).toBe(disarmed);
  });

  it('can disarm during countdown and while recording', () => {
    expect(run([{ type: 'ARM' }, { type: 'DISARM' }]).state).toBe('DISARMED');
    expect(
      run([{ type: 'ARM' }, { type: 'COUNTDOWN_DONE' }, { type: 'MOTION_START' }, { type: 'DISARM' }]).state,
    ).toBe('DISARMED');
  });

  it('reaches ERROR from any state and resets to IDLE', () => {
    const states: AppEvent[][] = [
      [],
      [{ type: 'ARM' }],
      [{ type: 'ARM' }, { type: 'COUNTDOWN_DONE' }],
      [{ type: 'ARM' }, { type: 'COUNTDOWN_DONE' }, { type: 'MOTION_START' }],
      [{ type: 'ARM' }, { type: 'DISARM' }],
    ];
    for (const path of states) {
      const err = transition(run(path), { type: 'FAIL', reason: 'camera lost' });
      expect(err).toEqual({ state: 'ERROR', error: 'camera lost' });
      expect(transition(err, { type: 'ARM' })).toBe(err);
      expect(transition(err, { type: 'RESET' })).toEqual({ state: 'IDLE' });
    }
  });

  it('isArmed covers countdown, monitoring and recording only', () => {
    expect(isArmed('IDLE')).toBe(false);
    expect(isArmed('ARMING')).toBe(true);
    expect(isArmed('MONITORING')).toBe(true);
    expect(isArmed('RECORDING')).toBe(true);
    expect(isArmed('DISARMED')).toBe(false);
    expect(isArmed('ERROR')).toBe(false);
  });
});
