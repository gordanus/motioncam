// Automatic clean-up of old clips. Pure — unit tested in tests/retention.test.ts.
//
// Rules, applied in order:
//   1. Never touch a clip marked "keep", or one that is still recording.
//   2. Age limit: delete clips older than maxAgeDays (0 = no age limit).
//   3. Size limit: while the clips that are NOT kept exceed maxBytes, delete
//      the oldest. Kept clips don't count: otherwise, once kept clips filled
//      the budget, every new recording would be deleted the moment it ended.
//   4. Free-space floor: if the phone's remaining storage for this app is
//      below minFreeBytes, delete oldest clips until that much would be free —
//      so a camera left running keeps recording the newest events instead of
//      stopping with "storage full". Here kept clips can block: then
//      `blockedByKept` is set so the UI can say so.

export interface RetentionClip {
  id: string;
  startedAt: number;
  bytes: number;
  keep: boolean;
  status: 'recording' | 'done' | 'interrupted';
}

export interface RetentionLimits {
  /** Max total size of all clips, bytes. */
  maxBytes: number;
  /** Delete clips older than this many days; 0 = no age limit. */
  maxAgeDays: number;
  /** Keep at least this much storage free (needs freeBytes). */
  minFreeBytes: number;
}

export interface RetentionPlan {
  /** Clip ids to delete, oldest first. */
  remove: string[];
  /** Bytes that deleting `remove` frees. */
  freedBytes: number;
  /** Limits can't be met because the remaining clips are all kept/recording. */
  blockedByKept: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param freeBytes storage still available to the app (quota − usage), or
 *                  null if unknown — then the free-space floor is skipped.
 */
export function planRetention(
  clips: readonly RetentionClip[],
  limits: RetentionLimits,
  now: number,
  freeBytes: number | null = null,
): RetentionPlan {
  const deletable = (c: RetentionClip) => !c.keep && c.status !== 'recording';
  const oldestFirst = [...clips].sort((a, b) => a.startedAt - b.startedAt);
  const remove = new Set<string>();
  let budgetUsed = clips.reduce((n, c) => n + (c.keep ? 0 : c.bytes), 0);
  let freed = 0;

  const drop = (c: RetentionClip) => {
    remove.add(c.id);
    budgetUsed -= c.bytes;
    freed += c.bytes;
  };
  const candidates = () => oldestFirst.filter((c) => deletable(c) && !remove.has(c.id));

  // 2. Age.
  if (limits.maxAgeDays > 0) {
    const cutoff = now - limits.maxAgeDays * DAY_MS;
    for (const c of candidates()) if (c.startedAt < cutoff) drop(c);
  }

  // 3. Size budget for non-kept clips.
  for (const c of candidates()) {
    if (budgetUsed <= limits.maxBytes) break;
    drop(c);
  }

  // 4. Free-space floor (deletions above already count toward it).
  const needFree = () => freeBytes !== null && freeBytes + freed < limits.minFreeBytes;
  for (const c of candidates()) {
    if (!needFree()) break;
    drop(c);
  }

  return {
    remove: [...remove],
    freedBytes: freed,
    blockedByKept: budgetUsed > limits.maxBytes || needFree(),
  };
}
