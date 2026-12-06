import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mergeNotes,
  type NoteRecord,
  planLegacyMigration,
  sameNotes,
} from '../src/notes.ts';

const note = (text: string, updatedAt: number): NoteRecord => ({
  text,
  updatedAt,
});

const A = 'machine-a';
const B = 'machine-b';
const from = (
  machine: string,
  text: string,
  updatedAt: number,
  seen?: number,
): NoteRecord => ({
  text,
  updatedAt,
  machine,
  ...(seen !== undefined && { seen }),
});

test('a new install receives notes it has never seen', () => {
  const remote = { 'repo:a': from(B, 'from elsewhere', 100) };
  const result = mergeNotes({}, remote, {}, A);
  assert.deepEqual(result.toLocal, remote);
  assert.deepEqual(result.published, remote);
  assert.deepEqual(result.received, remote);
  assert.deepEqual(result.conflicts, []);
});

test('notes missing from the synced map are kept and published again', () => {
  // The failure from 0.1: another machine published without this repo
  const local = { 'repo:a': note('keep me', 100) };
  const remote = { 'repo:b': from(B, 'other repo', 200) };
  const result = mergeNotes(local, remote, {}, A);
  assert.deepEqual(result.toLocal, { 'repo:b': remote['repo:b'] });
  assert.deepEqual(result.published, {
    'repo:a': from(A, 'keep me', 100),
    'repo:b': remote['repo:b'],
  });
});

test('notes missing locally are restored from the synced map', () => {
  const remote = { 'repo:a': from(B, 'restore me', 100) };
  const result = mergeNotes({}, remote, remote, A);
  assert.deepEqual(result.toLocal, remote);
  assert.deepEqual(result.published, remote);
});

test('an edit based on the other machine\'s version is an update', () => {
  // A received B's version at 100, then edited at 200
  const received = { 'repo:a': from(B, 'v1', 100) };
  const local = { 'repo:a': note('v2', 200) };
  const onA = mergeNotes(local, received, received, A);
  const published = onA.published['repo:a'];
  assert.deepEqual(published, from(A, 'v2', 200, 100));
  assert.deepEqual(onA.conflicts, []);

  // B had not edited since: it takes A's edit without a conflict
  const onB = mergeNotes(
    { 'repo:a': note('v1', 100) },
    { 'repo:a': published },
    {},
    B,
  );
  assert.deepEqual(onB.toLocal, { 'repo:a': published });
  assert.deepEqual(onB.conflicts, []);
});

test('publishing an edit locally does not hide a conflict', () => {
  // Test 2: both machines edit the shared version (100) without syncing.
  const shared = from(B, 'shared', 100);
  // A edits at 300 and publishes it to its own synced map
  const aPublished = mergeNotes(
    { 'repo:a': note('edit on A', 300) },
    { 'repo:a': shared },
    { 'repo:a': shared },
    A,
  );
  assert.deepEqual(aPublished.conflicts, []);
  const aEdit = aPublished.published['repo:a'];

  // B's later edit (400) arrives: A must keep its own text
  const bEdit = from(B, 'edit on B', 400, 0);
  const onA = mergeNotes(
    { 'repo:a': note('edit on A', 300) },
    { 'repo:a': bEdit },
    aPublished.received,
    A,
  );
  assert.deepEqual(onA.toLocal, { 'repo:a': bEdit });
  assert.deepEqual(onA.conflicts, [{ key: 'repo:a', record: aEdit }]);

  // B, merging A's edit, keeps it too
  const onB = mergeNotes(
    { 'repo:a': note('edit on B', 400) },
    { 'repo:a': aEdit },
    {},
    B,
  );
  assert.deepEqual(onB.published['repo:a'].text, 'edit on B');
  assert.deepEqual(onB.conflicts, [{ key: 'repo:a', record: aEdit }]);
});

test('several edits on one machine are not conflicts', () => {
  const remote = { 'repo:a': from(A, 'second edit', 200, 50) };
  const result = mergeNotes(
    {},
    remote,
    {},
    B,
  );
  assert.deepEqual(result.conflicts, []);

  const own = mergeNotes(
    { 'repo:a': note('third edit', 300) },
    { 'repo:a': from(A, 'second edit', 200) },
    {},
    A,
  );
  assert.deepEqual(own.conflicts, []);
  assert.equal(own.published['repo:a'].text, 'third edit');
});

test('clearing notes is synced and does not count as a conflict', () => {
  // A cleared notes it had received from B
  const fromB = { 'repo:a': from(B, 'text', 100) };
  const cleared = mergeNotes({ 'repo:a': note('', 300) }, fromB, fromB, A);
  assert.equal(cleared.published['repo:a'].text, '');
  assert.deepEqual(cleared.conflicts, []);

  const pulled = mergeNotes(
    { 'repo:a': note('text', 100) },
    { 'repo:a': from(A, '', 300, 100) },
    {},
    B,
  );
  assert.deepEqual(pulled.toLocal, { 'repo:a': from(A, '', 300, 100) });
  assert.deepEqual(pulled.conflicts, []);
});

test('matching notes need no changes', () => {
  const synced = from(B, 'same', 100);
  const result = mergeNotes(
    { 'repo:a': note('same', 100) },
    { 'repo:a': synced },
    { 'repo:a': synced },
    A,
  );
  assert.deepEqual(result.toLocal, {});
  assert.deepEqual(result.conflicts, []);
  assert.ok(sameNotes(result.published, { 'repo:a': synced }));
});

test('records from earlier builds without machine info keep both texts', () => {
  const result = mergeNotes(
    { 'repo:a': note('mine', 100) },
    { 'repo:a': note('theirs', 200) },
    {},
    A,
  );
  assert.equal(result.published['repo:a'].text, 'theirs');
  assert.deepEqual(result.conflicts, [
    { key: 'repo:a', record: from(A, 'mine', 100) },
  ]);
});

test('exact timestamp ties resolve the same way on both machines', () => {
  const onA = mergeNotes(
    { 'repo:a': note('apple', 100) },
    { 'repo:a': from(B, 'banana', 100) },
    {},
    A,
  );
  const onB = mergeNotes(
    { 'repo:a': note('banana', 100) },
    { 'repo:a': from(A, 'apple', 100) },
    {},
    B,
  );
  assert.equal(onA.published['repo:a'].text, onB.published['repo:a'].text);
});

test('0.1 notes are copied to files when there are none', () => {
  const plan = planLegacyMigration({ 'repo:a': 'old notes' }, {}, [], 500);
  assert.deepEqual(plan.toLocal, { 'repo:a': note('old notes', 500) });
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.migrated, ['repo:a']);
});

test('0.1 notes win over a file left by an earlier 0.2 run', () => {
  const stale = note('copied at 20:19', 100);
  const plan = planLegacyMigration(
    { 'repo:a': 'restored and edited in 0.1' },
    { 'repo:a': stale },
    [],
    500,
  );
  assert.deepEqual(plan.toLocal, {
    'repo:a': note('restored and edited in 0.1', 500),
  });
  assert.deepEqual(plan.conflicts, [{ key: 'repo:a', record: stale }]);
});

test('matching files are left alone', () => {
  const plan = planLegacyMigration(
    { 'repo:a': 'same' },
    { 'repo:a': note('same', 100) },
    [],
    500,
  );
  assert.deepEqual(plan.toLocal, {});
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.migrated, ['repo:a']);
});

test('0.1 notes are copied only once, so later edits are not overwritten', () => {
  const plan = planLegacyMigration(
    { 'repo:a': 'old notes', 'repo:b': 'new in 0.1' },
    { 'repo:a': note('edited in 0.2', 900) },
    ['repo:a'],
    1000,
  );
  assert.deepEqual(plan.toLocal, { 'repo:b': note('new in 0.1', 1000) });
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.migrated, ['repo:a', 'repo:b']);
});

test('files left by 0.1 notes without a 0.1 copy are kept', () => {
  const plan = planLegacyMigration({}, { 'repo:a': note('only here', 100) }, [], 500);
  assert.deepEqual(plan.toLocal, {});
  assert.deepEqual(plan.migrated, []);
});
