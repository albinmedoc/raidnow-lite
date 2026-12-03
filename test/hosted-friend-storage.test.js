import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOSTED_FRIEND_STORAGE_KEY,
  MAX_HOSTED_FRIEND_PLAYER_IDS,
  clearHostedFriendMarks,
  friendMarkPresentation,
  readHostedFriendMarks,
  reconcileHostedFriendMarks,
  toggleHostedFriendMark
} from '../public/hosted-friend-storage.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    value(key) { return values.get(key); }
  };
}

test('hosted friend marks persist only for the same raid and stable player id', () => {
  const storage = memoryStorage();
  assert.deepEqual([...toggleHostedFriendMark(storage, 'raid-1', 'guest-1')], ['guest-1']);
  assert.deepEqual([...readHostedFriendMarks(storage, 'raid-1')], ['guest-1']);
  assert.deepEqual([...readHostedFriendMarks(storage, 'raid-2')], []);
  assert.doesNotMatch(storage.value(HOSTED_FRIEND_STORAGE_KEY), /trainer|name|DemoGuest/i);
});

test('hosted friend mark toggling is idempotent and removes the second click', () => {
  const storage = memoryStorage();
  toggleHostedFriendMark(storage, 'raid-1', 'guest-1');
  assert.deepEqual([...toggleHostedFriendMark(storage, 'raid-1', 'guest-1')], []);
  assert.deepEqual([...readHostedFriendMarks(storage, 'raid-1')], []);
});

test('malformed, legacy, oversized, and mismatched hosted friend storage fails closed', () => {
  const malformedValues = [
    '{',
    JSON.stringify(['guest-1']),
    JSON.stringify({ version: 0, raidId: 'raid-1', playerIds: ['guest-1'] }),
    JSON.stringify({ version: 1, raidId: 'raid-1', playerIds: 'guest-1' }),
    JSON.stringify({ version: 1, raidId: 'raid-1', playerIds: ['x'.repeat(129)] }),
    JSON.stringify({ version: 1, raidId: 'x'.repeat(129), playerIds: ['guest-1'] }),
    'x'.repeat(9000)
  ];
  for (const raw of malformedValues) {
    const storage = memoryStorage({ [HOSTED_FRIEND_STORAGE_KEY]: raw });
    assert.deepEqual([...readHostedFriendMarks(storage, 'raid-1')], [], raw.slice(0, 40));
  }
});

test('hosted friend marks are capped and invalid ids never enter storage', () => {
  const storage = memoryStorage();
  for (let index = 0; index < MAX_HOSTED_FRIEND_PLAYER_IDS + 5; index += 1) {
    toggleHostedFriendMark(storage, 'raid-1', `guest-${index}`);
  }
  const marks = readHostedFriendMarks(storage, 'raid-1');
  assert.equal(marks.size, MAX_HOSTED_FRIEND_PLAYER_IDS);
  assert.deepEqual([...toggleHostedFriendMark(storage, 'raid-1', '')], [...marks]);
  assert.equal(readHostedFriendMarks(storage, 'raid-1').size, MAX_HOSTED_FRIEND_PLAYER_IDS);
});

test('hosted friend marks refuse an addition whose serialized record exceeds the read limit', () => {
  const storage = memoryStorage();
  const expandingIds = Array.from({ length: MAX_HOSTED_FRIEND_PLAYER_IDS }, (_, index) => {
    const prefix = `guest-${String(index).padStart(2, '0')}-`;
    return `${prefix}${'\\'.repeat(128 - prefix.length)}`;
  });

  let persisted = new Set();
  for (const playerId of expandingIds) {
    const rawBefore = storage.value(HOSTED_FRIEND_STORAGE_KEY);
    const next = toggleHostedFriendMark(storage, 'raid-1', playerId);
    const rawAfter = storage.value(HOSTED_FRIEND_STORAGE_KEY);
    if (rawAfter === rawBefore) {
      assert.deepEqual([...next], [...persisted]);
      assert.deepEqual([...readHostedFriendMarks(storage, 'raid-1')], [...persisted]);
      assert.equal(storage.value(HOSTED_FRIEND_STORAGE_KEY), rawBefore);
      return;
    }
    persisted = next;
  }

  assert.fail('escape-expanded ids should reach the serialized storage limit before the mark cap');
});

test('hosted friend marks return the prior persisted set when storage rejects additions or removals', () => {
  const raw = JSON.stringify({ version: 1, raidId: 'raid-1', playerIds: ['guest-1'] });
  const storage = memoryStorage({ [HOSTED_FRIEND_STORAGE_KEY]: raw });
  storage.setItem = () => { throw new Error('quota exceeded'); };

  assert.deepEqual([...toggleHostedFriendMark(storage, 'raid-1', 'guest-2')], ['guest-1']);
  assert.equal(storage.value(HOSTED_FRIEND_STORAGE_KEY), raw);
  assert.deepEqual([...toggleHostedFriendMark(storage, 'raid-1', 'guest-1')], ['guest-1']);
  assert.equal(storage.value(HOSTED_FRIEND_STORAGE_KEY), raw);
});

test('hosted friend marks survive same-raid rerenders and transient unknown status', () => {
  const storage = memoryStorage();
  toggleHostedFriendMark(storage, 'raid-1', 'guest-1');
  assert.deepEqual(reconcileHostedFriendMarks(storage, null, { state: 'active', raidId: 'raid-1' }), {
    raidId: 'raid-1', playerIds: ['guest-1']
  });
  assert.deepEqual(reconcileHostedFriendMarks(storage, 'raid-1', { state: 'unknown', raidId: 'raid-1' }), {
    raidId: 'raid-1', playerIds: ['guest-1']
  });
  assert.deepEqual(reconcileHostedFriendMarks(storage, 'raid-1', { state: 'unknown' }), {
    raidId: 'raid-1', playerIds: ['guest-1']
  });
});

test('hosted friend marks clear when the lobby is gone or changes raid id', () => {
  const storage = memoryStorage();
  toggleHostedFriendMark(storage, 'raid-1', 'guest-1');
  assert.deepEqual(reconcileHostedFriendMarks(storage, null, { state: 'active', raidId: 'raid-2' }), {
    raidId: 'raid-2', playerIds: []
  });
  assert.equal(storage.value(HOSTED_FRIEND_STORAGE_KEY), undefined);
  toggleHostedFriendMark(storage, 'raid-1', 'guest-1');
  assert.deepEqual(reconcileHostedFriendMarks(storage, 'raid-1', { state: 'active', raidId: 'raid-2' }), {
    raidId: 'raid-2', playerIds: []
  });
  toggleHostedFriendMark(storage, 'raid-2', 'guest-2');
  assert.deepEqual(reconcileHostedFriendMarks(storage, 'raid-2', { state: 'none' }), {
    raidId: null, playerIds: []
  });
  assert.equal(storage.value(HOSTED_FRIEND_STORAGE_KEY), undefined);
  clearHostedFriendMarks(storage);
});

test('friend mark presentation exposes meaningful text in both toggle states', () => {
  assert.deepEqual(friendMarkPresentation(true), {
    marked: true,
    ariaPressed: 'true',
    badgeText: 'Vänförfrågan skickad'
  });
  assert.deepEqual(friendMarkPresentation(false), {
    marked: false,
    ariaPressed: 'false',
    badgeText: 'Markera vänförfrågan'
  });
});
