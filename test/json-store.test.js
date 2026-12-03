import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '../src/core/json-store.js';

test('persists merged state atomically as JSON', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'raidnow-lite-'));
  const path = join(dir, 'state.json');
  const store = await JsonStore.open(path, { profile: {}, preferences: {} });
  await store.update({ profile: { trainerName: 'Albin123' } });
  await store.update({ preferences: { rank: '5' } });
  assert.equal(store.get().profile.trainerName, 'Albin123');
  assert.equal(JSON.parse(await readFile(path, 'utf8')).preferences.rank, '5');
});

test('failed persistence leaves committed memory unchanged and does not poison later updates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'raidnow-lite-failed-write-'));
  const path = join(dir, 'state.json');
  const temporary = `${path}.${process.pid}.tmp`;
  const store = await JsonStore.open(path, { obligation: 'close', recovered: false });
  await mkdir(temporary);

  let persistenceError;
  try {
    await store.update({ obligation: 'none' });
  } catch (error) {
    persistenceError = error;
  }

  assert.equal(persistenceError?.code, 'EISDIR');
  assert.deepEqual(store.get(), { obligation: 'close', recovered: false });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { obligation: 'close', recovered: false });

  await rm(temporary, { recursive: true });
  assert.deepEqual(await store.update({ recovered: true }), { obligation: 'close', recovered: true });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { obligation: 'close', recovered: true });
});

test('concurrent updates derive from the latest successfully committed state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'raidnow-lite-queued-write-'));
  const path = join(dir, 'state.json');
  const store = await JsonStore.open(path, { base: true });

  const first = store.update({ first: true });
  const second = store.update({ second: true });

  assert.deepEqual(await first, { base: true, first: true });
  assert.deepEqual(await second, { base: true, first: true, second: true });
  assert.deepEqual(store.get(), { base: true, first: true, second: true });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { base: true, first: true, second: true });
});
