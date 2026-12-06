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

test('a new install receives notes it has never seen', () => {
  const remote = { 'repo:a': note('from elsewhere', 100) };
  const result = mergeNotes({}, remote, {});
  assert.deepEqual(result.toLocal, remote);
  assert.deepEqual(result.published, remote);
  assert.deepEqual(result.conflicts, []);
});

test('notes missing from the synced map are kept and published again', () => {
  // The failure from 0.1: another machine published without this repo
  const local = { 'repo:a': note('keep me', 100) };
  const remote = { 'repo:b': note('other repo', 200) };
  const result = mergeNotes(local, remote, { 'repo:a': 100 });
  assert.deepEqual(result.toLocal, { 'repo:b': remote['repo:b'] });
  assert.deepEqual(result.published, { ...local, ...remote });
});

test('notes missing locally are restored from the synced map', () => {
  const remote = { 'repo:a': note('restore me', 100) };
  const result = mergeNotes({}, remote, { 'repo:a': 100 });
  assert.deepEqual(result.toLocal, remote);
  assert.deepEqual(result.published, remote);
});

test('the newer edit wins without a conflict when only one side changed', () => {
  const local = { 'repo:a': note('old', 100) };
  const remote = { 'repo:a': note('new', 200) };
  const pulled = mergeNotes(local, remote, { 'repo:a': 100 });
  assert.deepEqual(pulled.toLocal, remote);
  assert.deepEqual(pulled.published, remote);
  assert.deepEqual(pulled.conflicts, []);
  assert.deepEqual(pulled.base, { 'repo:a': 200 });

  const pushed = mergeNotes(remote, local, { 'repo:a': 100 });
  assert.deepEqual(pushed.toLocal, {});
  assert.deepEqual(pushed.published, remote);
  assert.deepEqual(pushed.conflicts, []);
});

test('edits on both sides keep the older text as a conflict', () => {
  const local = { 'repo:a': note('mine', 300) };
  const remote = { 'repo:a': note('theirs', 200) };
  const result = mergeNotes(local, remote, { 'repo:a': 100 });
  assert.deepEqual(result.published, local);
  assert.deepEqual(result.toLocal, {});
  assert.deepEqual(result.conflicts, [
    { key: 'repo:a', record: remote['repo:a'] },
  ]);
});

test('differing notes with no shared history keep both', () => {
  const local = { 'repo:a': note('mine', 100) };
  const remote = { 'repo:a': note('theirs', 200) };
  const result = mergeNotes(local, remote, {});
  assert.deepEqual(result.toLocal, remote);
  assert.deepEqual(result.conflicts, [
    { key: 'repo:a', record: local['repo:a'] },
  ]);
});

test('clearing notes is synced and does not count as a conflict', () => {
  const local = { 'repo:a': note('', 300) };
  const remote = { 'repo:a': note('text', 100) };
  const result = mergeNotes(local, remote, { 'repo:a': 100 });
  assert.deepEqual(result.published, local);
  assert.deepEqual(result.conflicts, []);

  const pulled = mergeNotes(remote, local, { 'repo:a': 100 });
  assert.deepEqual(pulled.toLocal, local);
});

test('matching notes need no changes', () => {
  const notes = { 'repo:a': note('same', 100) };
  const result = mergeNotes(notes, { ...notes }, {});
  assert.deepEqual(result.toLocal, {});
  assert.deepEqual(result.conflicts, []);
  assert.ok(sameNotes(result.published, notes));
});

test('exact timestamp ties resolve the same way on both machines', () => {
  const a = { 'repo:a': note('apple', 100) };
  const b = { 'repo:a': note('banana', 100) };
  assert.deepEqual(
    mergeNotes(a, b, {}).published,
    mergeNotes(b, a, {}).published,
  );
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
