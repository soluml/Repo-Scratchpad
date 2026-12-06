import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NoteStore, slugify } from '../src/store.ts';

async function tempFolder(t: { after: (fn: () => Promise<void>) => void }) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'scratchpad-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  return folder;
}

test('labels become readable file names', () => {
  assert.equal(slugify('stars-and-swipes/stars-and-swipes'), 'stars-and-swipes-stars-and-swipes');
  assert.equal(slugify('My Repo!'), 'my-repo');
  assert.equal(slugify('.hidden'), 'hidden');
  assert.equal(slugify(''), 'notes');
});

test('notes round-trip with their edit time', async (t) => {
  const folder = await tempFolder(t);
  const store = new NoteStore(folder);
  await store.write('repo:abc', 'owner/repo', { text: 'hello', updatedAt: 1_700_000_000_123 });
  await store.write('global', '', { text: 'no folder', updatedAt: 1_700_000_000_000 });

  assert.deepEqual(await fs.readdir(folder).then((names) => names.sort()), [
    'notes--global.md',
    'owner-repo--repo-abc.md',
  ]);
  assert.deepEqual(await new NoteStore(folder).readAll(), {
    'repo:abc': { text: 'hello', updatedAt: 1_700_000_000_123 },
    global: { text: 'no folder', updatedAt: 1_700_000_000_000 },
  });
});

test('hand edits are picked up as newer notes', async (t) => {
  const folder = await tempFolder(t);
  const store = new NoteStore(folder);
  await store.write('repo:abc', 'owner/repo', { text: 'old', updatedAt: 1_000 });
  await fs.writeFile(path.join(folder, 'owner-repo--repo-abc.md'), 'edited');

  const notes = await store.readAll();
  assert.equal(notes['repo:abc'].text, 'edited');
  assert.ok(notes['repo:abc'].updatedAt > 1_000);
});

test('a scope keeps its file when its label changes', async (t) => {
  const folder = await tempFolder(t);
  const store = new NoteStore(folder);
  await store.write('local:abc', 'main-worktree', { text: 'a', updatedAt: 1_000 });
  await store.readAll();
  await store.write('local:abc', 'other-worktree', { text: 'b', updatedAt: 2_000 });
  assert.deepEqual(await fs.readdir(folder), ['main-worktree--local-abc.md']);
});

test('files saved without a label are renamed once it is known', async (t) => {
  const folder = await tempFolder(t);
  const store = new NoteStore(folder);
  await store.write('repo:abc', '', { text: 'migrated', updatedAt: 1_000 });
  await store.write('repo:abc', 'owner/repo', { text: 'edited', updatedAt: 2_000 });
  assert.deepEqual(await fs.readdir(folder), ['owner-repo--repo-abc.md']);
});

test('conflicts are kept in their own folder and not read as notes', async (t) => {
  const folder = await tempFolder(t);
  const store = new NoteStore(folder);
  const file = await store.saveConflict('repo:abc', 'owner/repo', { text: 'lost edit', updatedAt: 0 });
  assert.equal(path.basename(file), 'owner-repo--repo-abc.1970-01-01T00-00-00.000Z.md');
  assert.equal(await fs.readFile(file, 'utf8'), 'lost edit');
  assert.deepEqual(await store.readAll(), {});
});

test('a missing folder reads as no notes', async (t) => {
  const folder = await tempFolder(t);
  assert.deepEqual(await new NoteStore(path.join(folder, 'missing')).readAll(), {});
});
