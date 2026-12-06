/** One scope's notes, as stored locally and in the synced map */
export interface NoteRecord {
  /** Note text; an empty string records that the notes were cleared */
  text: string;
  /** When the text was last edited, in milliseconds since the epoch */
  updatedAt: number;
}

/** Notes by scope key */
export type NotesMap = Record<string, NoteRecord>;

/** When each scope was last in step with the synced map, by scope key */
export type SyncBase = Record<string, number>;

export interface MergeResult {
  /** Records to write to local files because the synced copy is newer */
  toLocal: NotesMap;
  /** The full map to publish for Settings Sync */
  published: NotesMap;
  /** New sync base: the updatedAt of every published record */
  base: SyncBase;
  /** Losing sides of edits made on both ends since the last sync */
  conflicts: Array<{ key: string; record: NoteRecord }>;
}

/** Pick the newer record; break exact ties on text so every machine agrees */
function newer(a: NoteRecord, b: NoteRecord): NoteRecord {
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt > b.updatedAt ? a : b;
  }
  return a.text >= b.text ? a : b;
}

/**
 * Merge local notes with the synced map, one scope at a time.
 *
 * Nothing is ever deleted: a scope missing from either side is copied from
 * the other, so an install that has not seen a repository yet cannot drop
 * its notes. Clearing notes is recorded as an empty text with a timestamp.
 *
 * When both sides differ, the newer edit wins. If both were edited since
 * they were last in step (per `base`), the losing text is returned as a
 * conflict so it can be kept.
 */
export function mergeNotes(
  local: NotesMap,
  remote: NotesMap,
  base: SyncBase,
): MergeResult {
  const result: MergeResult = {
    toLocal: {},
    published: {},
    base: {},
    conflicts: [],
  };

  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const mine = local[key];
    const theirs = remote[key];
    let winner: NoteRecord;

    if (mine && theirs) {
      winner = newer(mine, theirs);
      if (winner !== mine) {
        result.toLocal[key] = theirs;
      }

      const loser = winner === mine ? theirs : mine;
      const lastInStep = base[key];
      const bothChanged =
        lastInStep === undefined ||
        (mine.updatedAt > lastInStep && theirs.updatedAt > lastInStep);
      if (bothChanged && loser.text !== winner.text && loser.text !== '') {
        result.conflicts.push({ key, record: loser });
      }
    } else if (theirs) {
      winner = theirs;
      result.toLocal[key] = theirs;
    } else {
      winner = mine;
    }

    result.published[key] = winner;
    result.base[key] = winner.updatedAt;
  }

  return result;
}

/** Whether two maps hold the same records */
export function sameNotes(a: NotesMap, b: NotesMap): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        b[key] !== undefined &&
        a[key].text === b[key].text &&
        a[key].updatedAt === b[key].updatedAt,
    )
  );
}

export interface LegacyMigration {
  /** Records to write to local files */
  toLocal: NotesMap;
  /** Local versions replaced by version 0.1 notes, to keep as conflicts */
  conflicts: Array<{ key: string; record: NoteRecord }>;
  /** Every legacy key handled, to skip on later startups */
  migrated: string[];
}

/**
 * Work out how to copy notes from version 0.1 (text by scope key) into
 * files. Each key is copied once: `migrated` lists keys already handled.
 *
 * A file can already exist when an earlier 0.2 build ran on the same
 * profile and 0.1 was used again since. The 0.1 text is then the one the
 * user saw last, so it wins, and the file's text is kept as a conflict.
 */
export function planLegacyMigration(
  legacy: Record<string, string | undefined>,
  local: NotesMap,
  migrated: readonly string[],
  now: number,
): LegacyMigration {
  const result: LegacyMigration = {
    toLocal: {},
    conflicts: [],
    migrated: [...migrated],
  };
  for (const [key, text] of Object.entries(legacy)) {
    if (migrated.includes(key)) {
      continue;
    }
    result.migrated.push(key);
    const existing = local[key];
    if (!text || existing?.text === text) {
      continue;
    }
    result.toLocal[key] = { text, updatedAt: now };
    if (existing && existing.text !== '') {
      result.conflicts.push({ key, record: existing });
    }
  }
  return result;
}
