// Startup consistency check between clip metadata (IndexedDB) and video files
// (OPFS). Pure — unit tested in tests/reconcile.test.ts.
//
// The two stores can disagree after a crash, the battery dying, the app being
// killed mid-recording, or a failed delete:
//  - a record still marked 'recording'  → the app died mid-clip. Keep what was
//    written (fragmented MP4 / WebM are playable up to the last chunk) and mark
//    it 'interrupted', using the real file size.
//  - a record whose file is missing or empty → nothing to play; drop it.
//  - a file with no record → orphan (e.g. died between creating the file and
//    writing the record); delete it.

export type ClipStatus = 'recording' | 'done' | 'interrupted';

export interface RecordLike {
  id: string;
  file: string;
  status: ClipStatus;
}

export interface FileInfo {
  name: string;
  size: number;
}

export interface ReconcilePlan {
  /** Records to mark 'interrupted', with the file's actual size. */
  interrupted: { id: string; bytes: number }[];
  dropRecords: string[];
  dropFiles: string[];
}

/**
 * @param activeFiles files currently being written by this session (never
 *                    touched — only relevant if reconcile runs while armed).
 */
export function reconcile(
  records: readonly RecordLike[],
  files: readonly FileInfo[],
  activeFiles: ReadonlySet<string> = new Set(),
): ReconcilePlan {
  const plan: ReconcilePlan = { interrupted: [], dropRecords: [], dropFiles: [] };
  const fileByName = new Map(files.map((f) => [f.name, f]));
  const referenced = new Set<string>();

  for (const r of records) {
    referenced.add(r.file);
    if (activeFiles.has(r.file)) continue;
    const f = fileByName.get(r.file);
    if (!f || f.size === 0) {
      plan.dropRecords.push(r.id);
      if (f) plan.dropFiles.push(f.name);
      continue;
    }
    if (r.status === 'recording') plan.interrupted.push({ id: r.id, bytes: f.size });
  }

  for (const f of files) {
    if (!referenced.has(f.name) && !activeFiles.has(f.name)) plan.dropFiles.push(f.name);
  }
  return plan;
}
