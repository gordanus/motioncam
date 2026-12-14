import { describe, expect, it } from 'vitest';
import { reconcile, type FileInfo, type RecordLike } from '../src/storage/reconcile';

const rec = (id: string, status: RecordLike['status'] = 'done'): RecordLike => ({ id, file: `${id}.mp4`, status });
const file = (id: string, size = 1000): FileInfo => ({ name: `${id}.mp4`, size });

describe('reconcile', () => {
  it('leaves a consistent store alone', () => {
    expect(reconcile([rec('a'), rec('b')], [file('a'), file('b')])).toEqual({
      interrupted: [],
      dropRecords: [],
      dropFiles: [],
    });
  });

  it('marks a clip that was mid-recording as interrupted with its real size', () => {
    const plan = reconcile([rec('a', 'recording')], [file('a', 5_000_000)]);
    expect(plan.interrupted).toEqual([{ id: 'a', bytes: 5_000_000 }]);
    expect(plan.dropRecords).toEqual([]);
  });

  it('drops records whose file is missing or empty (and the empty file)', () => {
    const plan = reconcile([rec('gone'), rec('empty', 'recording')], [file('empty', 0)]);
    expect(plan.dropRecords.sort()).toEqual(['empty', 'gone']);
    expect(plan.dropFiles).toEqual(['empty.mp4']);
    expect(plan.interrupted).toEqual([]);
  });

  it('deletes orphan files that have no record', () => {
    expect(reconcile([rec('a')], [file('a'), file('orphan')]).dropFiles).toEqual(['orphan.mp4']);
  });

  it('never touches a file that is being written right now', () => {
    const plan = reconcile([rec('live', 'recording')], [file('live', 0), file('new', 0)], new Set(['live.mp4', 'new.mp4']));
    expect(plan).toEqual({ interrupted: [], dropRecords: [], dropFiles: [] });
  });
});
