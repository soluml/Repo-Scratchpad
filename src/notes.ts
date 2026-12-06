/** One scope's notes, as stored locally and in the synced map */
export interface NoteRecord {
  /** Note text; an empty string records that the notes were cleared */
  text: string;
  /** When the text was last edited, in milliseconds since the epoch */
  updatedAt: number;
  /** Machine the edit was made on (`vscode.env.machineId`) */
  machine?: string;
  /**
   * `updatedAt` of the newest version from another machine that the edit
   * was based on, so a later merge can tell an update from a conflict
   */
  seen?: number;
}

/** Notes by scope key */
export type NotesMap = Record<string, NoteRecord>;

export interface MergeResult {
  /** Records to write to local files because the synced copy is newer */
  toLocal: NotesMap;
  /** The full map to publish for Settings Sync */
  published: NotesMap;
  /** New value for `received`, see `mergeNotes` */
  received: NotesMap;
  /** Losing sides of edits made without seeing each other */
  conflicts: Array<{ key: string; record: NoteRecord }>;
}

/** Pick the newer record; break exact ties on text so every machine agrees */
function newer(a: NoteRecord, b: NoteRecord): NoteRecord {
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt > b.updatedAt ? a : b;
  }
  return a.text >= b.text ? a : b;
}

/** Whether the losing text was never seen by whoever made the winning one */
function isConflict(winner: NoteRecord, loser: NoteRecord): boolean {
  if (loser.text === winner.text || loser.text === '') {
    return false;
  }
  // Two edits on one machine follow each other
  if (winner.machine !== undefined && winner.machine === loser.machine) {
    return false;
  }
  return winner.seen === undefined || winner.seen < loser.updatedAt;
}

/**
 * Merge local notes with the synced map, one scope at a time.
 *
 * Nothing is ever deleted: a scope missing from either side is copied from
 * the other, so an install that has not seen a repository yet cannot drop
 * its notes. Clearing notes is recorded as an empty text with a timestamp.
 *
 * `local` holds the text and edit time of each local file. `received`
 * holds, per scope, the last record taken in from another machine: a file
 * still matching it is that record, otherwise the file is an edit made on
 * `machine` after seeing it.
 *
 * When both sides differ, the newer edit wins. If its author had not seen
 * the other edit, the other text is returned as a conflict so it can be
 * kept.
 */
export function mergeNotes(
  local: NotesMap,
  remote: NotesMap,
  received: NotesMap,
  machine: string,
): MergeResult {
  const result: MergeResult = {
    toLocal: {},
    published: {},
    received: {},
    conflicts: [],
  };

  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const file = local[key];
    const theirs = remote[key];
    const last = received[key];

    let mine: NoteRecord | undefined;
    if (file) {
      mine =
        last && last.updatedAt === file.updatedAt && last.text === file.text
          ? last
          : {
              text: file.text,
              updatedAt: file.updatedAt,
              machine,
              ...(last && { seen: last.updatedAt }),
            };
    }

    let winner: NoteRecord;
    if (mine && theirs) {
      winner = newer(mine, theirs);
      const loser = winner === mine ? theirs : mine;
      if (winner !== mine) {
        result.toLocal[key] = theirs;
      }
      if (isConflict(winner, loser)) {
        result.conflicts.push({ key, record: loser });
      }
    } else if (theirs) {
      winner = theirs;
      result.toLocal[key] = theirs;
    } else {
      winner = mine!;
    }

    result.published[key] = winner;
    const newest = winner.machine === machine ? last : winner;
    if (newest) {
      result.received[key] = newest;
    }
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
        a[key].updatedAt === b[key].updatedAt &&
        a[key].machine === b[key].machine &&
        a[key].seen === b[key].seen,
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
