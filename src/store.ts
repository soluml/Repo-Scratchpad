import fs from 'node:fs/promises';
import path from 'node:path';
import type { NoteRecord, NotesMap } from './notes';

const EXTENSION = '.md';
/** Separates the readable part of a file name from the scope id */
const SEPARATOR = '--';
const CONFLICTS_FOLDER = 'conflicts';
/** Readable name used when a scope's label is not known yet */
const UNKNOWN_NAME = 'notes';

/** `repo:abc` becomes `repo-abc`, which is safe in a file name */
const toId = (key: string) => key.replace(':', '-');
const fromId = (id: string) => id.replace('-', ':');

/** Turn a label like `owner/repo` into `owner-repo` */
export function slugify(label: string): string {
  const slug = label
    .toLowerCase()
    .replaceAll(/[^\d.a-z]+/g, '-')
    .replaceAll(/^[.-]+|-+$/g, '')
    .slice(0, 60);
  return slug || UNKNOWN_NAME;
}

/**
 * Notes stored as one Markdown file per scope, so Settings Sync can never
 * remove them. A file's modification time is when its notes were last
 * edited; an empty file records that the notes were cleared.
 *
 * File names are `<label>--<scope id>.md`. The label is only there to make
 * files easy to find: a scope keeps its file even if its label changes.
 */
export class NoteStore {
  /** File name of each scope, filled in by `readAll` */
  private files = new Map<string, string>();
  /** Writes run one at a time, in order */
  private queue: Promise<unknown> = Promise.resolve();

  private readonly folder: string;

  public constructor(folder: string) {
    this.folder = folder;
  }

  /** Read every scope's notes, and pick up files edited by hand */
  public readAll(): Promise<NotesMap> {
    return this.enqueue(async () => {
      let names: string[];
      try {
        names = await fs.readdir(this.folder);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return {};
        }
        throw error;
      }

      const notes: NotesMap = {};
      this.files.clear();
      for (const name of names) {
        const separator = name.lastIndexOf(SEPARATOR);
        if (separator === -1 || !name.endsWith(EXTENSION)) {
          continue;
        }
        const key = fromId(
          name.slice(separator + SEPARATOR.length, -EXTENSION.length),
        );
        const file = path.join(this.folder, name);
        try {
          const [text, stats] = await Promise.all([
            fs.readFile(file, 'utf8'),
            fs.stat(file),
          ]);
          const record = { text, updatedAt: Math.round(stats.mtimeMs) };
          // Two files for one scope: keep the newer one
          if (!notes[key] || record.updatedAt > notes[key].updatedAt) {
            notes[key] = record;
            this.files.set(key, name);
          }
        } catch {
          // Deleted while we were reading it
        }
      }
      return notes;
    });
  }

  /** Save a scope's notes, with their edit time as the file's mtime */
  public write(key: string, label: string, record: NoteRecord) {
    return this.enqueue(async () => {
      const existing = this.files.get(key);
      const wanted = this.fileName(key, label);
      // Give files migrated without a label a readable name once it's known
      const name =
        existing && (!label || !existing.startsWith(UNKNOWN_NAME + SEPARATOR))
          ? existing
          : wanted;

      await fs.mkdir(this.folder, { recursive: true });
      const file = path.join(this.folder, name);
      await this.writeFile(file, record);
      if (existing && existing !== name) {
        await fs.rm(path.join(this.folder, existing), { force: true });
      }
      this.files.set(key, name);
    });
  }

  /** Keep the losing side of a conflict next to the notes */
  public saveConflict(key: string, label: string, record: NoteRecord) {
    return this.enqueue(async () => {
      const folder = path.join(this.folder, CONFLICTS_FOLDER);
      await fs.mkdir(folder, { recursive: true });
      const stamp = new Date(record.updatedAt)
        .toISOString()
        .replaceAll(':', '-');
      const name = this.fileName(key, label).replace(
        EXTENSION,
        `.${stamp}${EXTENSION}`,
      );
      const file = path.join(folder, name);
      await this.writeFile(file, record);
      return file;
    });
  }

  private fileName(key: string, label: string) {
    return `${slugify(label)}${SEPARATOR}${toId(key)}${EXTENSION}`;
  }

  /** Write via a temporary file so a crash never leaves half a note */
  private async writeFile(file: string, record: NoteRecord) {
    const temporary = `${file}.tmp`;
    await fs.writeFile(temporary, record.text);
    const time = new Date(record.updatedAt);
    await fs.utimes(temporary, time, time);
    await fs.rename(temporary, file);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
