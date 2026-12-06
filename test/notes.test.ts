import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeNotes, type NoteRecord, sameNotes } from '../src/notes.ts';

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
