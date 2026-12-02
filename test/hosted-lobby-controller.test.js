import test from 'node:test';
import assert from 'node:assert/strict';
import { CliCommandError } from '../src/adapters/cli-process-runner.js';
import { HostedLobbyController } from '../src/core/hosted-lobby-controller.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createController(adapter, saved = null, dependencies = {}) {
  let persisted = saved;
  const writes = [];
  const controller = new HostedLobbyController({
    adapter,
    ...dependencies,
    persist: async (snapshot) => {
      persisted = structuredClone(snapshot);
      writes.push(structuredClone(snapshot));
    }
  });
  return { controller, writes, read: () => structuredClone(persisted) };
}

const profile = { trainerName: 'Albin123', trainerCode: '123456789012', level: 50, countryCode: 'se' };
const input = {
  startDate: '2026/11/27 16:23:35', endsAt: '2026-11-27T07:28:34.000Z',
  pokemonId: 'ピカチュウ(太陽の冠)', pokemonName: 'Pikachu', currentWeather: 'cloudy',
  gymColor: 'mystic', passType: 'remote', maxUsers: 5, weatherBoosted: false,
  guestLevel: 5, guestRating: 'all', private: false, invitationOnly: false, hot: true, megaPokemonEntry: false
};

class FakeClock {
  nowMs = Date.parse('2026-11-27T07:23:35.000Z');
  timers = new Map();
  nextId = 1;
  now = () => this.nowMs;
  setTimeout = (callback, delay) => {
    const id = this.nextId++;
    this.timers.set(id, { callback, due: this.nowMs + Math.max(0, delay) });
    return id;
  };
  clearTimeout = (id) => this.timers.delete(id);
  tick(ms) {
    this.nowMs += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.due > this.nowMs) continue;
      this.timers.delete(id);
      timer.callback();
    }
  }
}

test('host create persists intent before dispatch and stores only non-secret summary', async () => {
  const gate = deferred();
  let calls = 0;
  const { controller, read } = createController({
    async createHostedLobby(receivedInput, receivedProfile) {
      calls += 1;
      assert.deepEqual(receivedInput, input);
      assert.deepEqual(receivedProfile, profile);
      await gate.promise;
      return { raidId: 'raid-9' };
    }
  });
  await controller.restore(null);

  const creating = controller.create({ profile, input });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(read().operation.kind, 'create');
  assert.equal(read().lobby.state, 'creating');
  assert.equal(JSON.stringify(read()).includes(profile.trainerCode), false);

  gate.resolve();
  const status = await creating;
  assert.equal(status.state, 'active');
  assert.equal(status.raidId, 'raid-9');
  assert.equal(status.summary.pokemonName, 'Pikachu');
  assert.equal(status.summary.endsAt, input.endsAt);
  assert.equal(status.canStart, true);
  assert.equal(read().operation, null);
});

test('automatically closes a hosted lobby exactly once when its raid countdown expires', async () => {
  const clock = new FakeClock();
  const calls = [];
  const { controller, read } = createController({
    async createHostedLobby() { return { raidId: 'raid-9' }; },
    async closeHostedLobby(raidId) { calls.push(raidId); return { closed: true }; }
  }, null, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await controller.restore(null);
  await controller.create({ profile, input });

  clock.tick(298_999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  assert.equal(controller.status().state, 'active');

  clock.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['raid-9']);
  assert.equal(controller.status().state, 'none');
  assert.equal(read().lobby.state, 'none');

  clock.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['raid-9']);
});

test('shutdown cancels the hosted-lobby expiry timer without closing upstream', async () => {
  const clock = new FakeClock();
  const calls = [];
  const { controller } = createController({
    async createHostedLobby() { return { raidId: 'raid-9' }; },
    async closeHostedLobby(raidId) { calls.push(raidId); return { closed: true }; }
  }, null, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await controller.restore(null);
  await controller.create({ profile, input });

  await controller.shutdown();
  clock.tick(299_000);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, []);
  assert.equal(controller.status().state, 'active');
});

test('expiry waits behind an in-flight hosted operation and then closes once', async () => {
  const clock = new FakeClock();
  const gate = deferred();
  const calls = [];
  const { controller } = createController({
    async createHostedLobby() { return { raidId: 'raid-9' }; },
    async startHostedLobby() { calls.push('start'); await gate.promise; return { started: true }; },
    async closeHostedLobby() { calls.push('close'); return { closed: true }; }
  }, null, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await controller.restore(null);
  await controller.create({ profile, input });

  const starting = controller.start();
  await new Promise((resolve) => setImmediate(resolve));
  clock.tick(299_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['start']);

  gate.resolve();
  await starting;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['start', 'close']);
  assert.equal(controller.status().state, 'none');
});

test('shutdown cancels an expiry close queued behind an in-flight hosted operation', async () => {
  const clock = new FakeClock();
  const gate = deferred();
  const calls = [];
  const { controller, read } = createController({
    async createHostedLobby() { return { raidId: 'raid-9' }; },
    async startHostedLobby() { calls.push('start'); await gate.promise; return { started: true }; },
    async closeHostedLobby() { calls.push('close'); return { closed: true }; }
  }, null, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await controller.restore(null);
  await controller.create({ profile, input });

  const starting = controller.start();
  await new Promise((resolve) => setImmediate(resolve));
  clock.tick(299_000);
  await new Promise((resolve) => setImmediate(resolve));
  const shuttingDown = controller.shutdown();

  gate.resolve();
  await starting;
  await shuttingDown;
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, ['start']);
  assert.equal(controller.status().state, 'active');
  assert.equal(read().lobby.state, 'active');
});

test('expiry retries safely after close intent persistence fails before dispatch', async () => {
  const clock = new FakeClock();
  let closeCalls = 0;
  let failCloseIntent = true;
  let persisted = null;
  const controller = new HostedLobbyController({
    adapter: {
      async closeHostedLobby() { closeCalls += 1; return { closed: true }; }
    },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    persist: async (snapshot) => {
      if (snapshot.operation?.kind === 'close' && failCloseIntent) {
        failCloseIntent = false;
        throw new Error('simulated persistence failure');
      }
      persisted = structuredClone(snapshot);
    }
  });
  const saved = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-restored', summary: input },
    started: false,
    operation: null,
    uncertain: null,
    closeRetryBlocked: false,
    lastError: null,
    opSequence: 4
  };
  await controller.restore(saved);

  clock.tick(299_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closeCalls, 0);
  assert.equal(controller.status().operation, null);
  assert.equal(persisted.lobby.state, 'active');

  clock.tick(999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closeCalls, 0);
  clock.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closeCalls, 1);
  assert.equal(controller.status().state, 'none');
});

test('an uncertain automatic close is not retried blindly after expiry or restart', async () => {
  const clock = new FakeClock();
  let calls = 0;
  const { controller, read } = createController({
    async createHostedLobby() { return { raidId: 'raid-9' }; },
    async getHostedLobbyStatus() { return { players: [], count: 0, readyCount: 0, raidDeleted: false }; },
    async closeHostedLobby() {
      calls += 1;
      throw new CliCommandError({ code: 'WRITE_OUTCOME_UNKNOWN', exitCode: 9, command: 'host close', status: 'unknown', message: 'Unknown.' });
    }
  }, null, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await controller.restore(null);
  await controller.create({ profile, input });

  clock.tick(299_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(controller.status().uncertainOperation, 'close');
  const uncertainSaved = read();

  await controller.refresh();
  assert.equal(controller.status().uncertainOperation, null);
  const reconciledSaved = read();
  clock.tick(0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);

  const restoredAfterRead = createController({ async closeHostedLobby() { calls += 1; } }, reconciledSaved, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await restoredAfterRead.controller.restore(reconciledSaved);
  clock.tick(0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);

  let manualCalls = 0;
  const manualRecovery = createController({ async closeHostedLobby() { manualCalls += 1; return { closed: true }; } }, reconciledSaved, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await manualRecovery.controller.restore(reconciledSaved);
  await manualRecovery.controller.close();
  assert.equal(manualCalls, 1);
  assert.equal(manualRecovery.controller.status().state, 'none');

  clock.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);

  const restored = createController({ async closeHostedLobby() { calls += 1; } }, uncertainSaved, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await restored.controller.restore(uncertainSaved);
  clock.tick(0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(restored.controller.status().uncertainOperation, 'close');
});

test('restored expired hosted lobby is closed without requiring a browser request', async () => {
  const clock = new FakeClock();
  const calls = [];
  const saved = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-restored', summary: input },
    started: false,
    operation: null,
    uncertain: null,
    lastError: null,
    opSequence: 4
  };
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const { controller } = createController({
    async closeHostedLobby(raidId) { calls.push(raidId); return { closed: true }; }
  }, saved, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });

  await controller.restore(saved);
  clock.tick(0);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, ['raid-restored']);
  assert.equal(controller.status().state, 'none');
});

test('unknown host create is never retried and requires explicit local abandonment', async () => {
  let calls = 0;
  const { controller, read } = createController({
    async createHostedLobby() {
      calls += 1;
      throw new CliCommandError({ code: 'WRITE_OUTCOME_UNKNOWN', exitCode: 9, command: 'host create', status: 'unknown', message: 'Unknown.' });
    }
  });
  await controller.restore(null);
  const status = await controller.create({ profile, input });
  assert.equal(calls, 1);
  assert.equal(status.state, 'unknown');
  assert.equal(status.uncertainOperation, 'create');
  assert.equal(status.canCreate, false);
  assert.equal(status.canAbandon, true);
  assert.equal(read().operation, null);

  const restored = createController({ async createHostedLobby() { calls += 1; } }, read());
  await restored.controller.restore(read());
  assert.equal(calls, 1);
  assert.equal(restored.controller.status().state, 'unknown');
  assert.equal(restored.controller.status().canAbandon, true);
});

test('restore converts an interrupted hosted-lobby write to uncertainty without dispatching it', async () => {
  let calls = 0;
  const saved = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-9', summary: { pokemonId: '25' } },
    started: false,
    operation: { opId: 4, kind: 'close', raidId: 'raid-9', guestId: null, startedAt: '2026-11-27T12:00:00.000Z' },
    uncertain: null,
    lastError: null,
    opSequence: 4
  };
  const { controller } = createController({ async closeHostedLobby() { calls += 1; } }, saved);
  await controller.restore(saved);
  const status = controller.status();
  assert.equal(calls, 0);
  assert.equal(status.raidId, 'raid-9');
  assert.equal(status.uncertainOperation, 'close');
  assert.equal(status.canClose, false);
  assert.equal(status.canAbandon, true);
});

test('host status reconciles uncertain kick and close outcomes without repeating writes', async () => {
  const savedKick = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-9', summary: { pokemonId: '25' } },
    started: false,
    operation: null,
    uncertain: { kind: 'kick', raidId: 'raid-9', guestId: 'guest-7', recordedAt: '2026-11-27T12:00:00.000Z' },
    lastError: 'Unknown.',
    opSequence: 2
  };
  let statusCalls = 0;
  const kick = createController({
    async getHostedLobbyStatus() {
      statusCalls += 1;
      return { players: [], count: 0, readyCount: 0, raidDeleted: false };
    }
  }, savedKick);
  await kick.controller.restore(savedKick);
  const kickStatus = await kick.controller.refresh();
  assert.equal(statusCalls, 1);
  assert.equal(kickStatus.uncertainOperation, null);
  assert.equal(kickStatus.canStart, true);

  const savedClose = {
    ...savedKick,
    uncertain: { kind: 'close', raidId: 'raid-9', guestId: null, recordedAt: '2026-11-27T12:00:00.000Z' }
  };
  const close = createController({
    async getHostedLobbyStatus() {
      return { players: [], count: 0, readyCount: 0, raidDeleted: true };
    }
  }, savedClose);
  await close.controller.restore(savedClose);
  const closeStatus = await close.controller.refresh();
  assert.equal(closeStatus.state, 'none');
  assert.equal(closeStatus.raidId, null);
  assert.equal(closeStatus.canCreate, true);
});

test('start, kick and close target only the persisted lobby and serialize writes', async () => {
  const calls = [];
  const saved = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-9', summary: { pokemonId: '25' } },
    started: false,
    operation: null,
    uncertain: null,
    lastError: null,
    opSequence: 1
  };
  const { controller } = createController({
    async getHostedLobbyStatus(id) {
      calls.push(['status', id]);
      return { players: [{ id: 'guest-7', trainerName: 'Guest', level: 50, countryCode: 'se', rating: 4, ready: false, kickAvailableAt: '2026-01-01T00:00:00.000Z' }], count: 1, readyCount: 0, raidDeleted: false };
    },
    async kickHostedGuest(id, guestId) { calls.push(['kick', id, guestId]); return { kicked: true }; },
    async startHostedLobby(id) { calls.push(['start', id]); return { started: true }; },
    async closeHostedLobby(id) { calls.push(['close', id]); return { closed: true }; }
  }, saved);
  await controller.restore(saved);
  assert.equal((await controller.kick('guest-7')).state, 'active');
  assert.equal((await controller.start()).started, true);
  assert.equal((await controller.close()).state, 'none');
  assert.deepEqual(calls, [
    ['status', 'raid-9'], ['kick', 'raid-9', 'guest-7'], ['start', 'raid-9'], ['close', 'raid-9']
  ]);
});

test('hosted guests become kickable only at their server-authoritative deadline', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse('2026-12-02T03:00:01.000Z');
  const deadline = '2026-12-02T03:01:21.000Z';
  const calls = [];
  const saved = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-9', summary: { pokemonId: '25' } },
    started: false,
    operation: null,
    uncertain: null,
    closeRetryBlocked: false,
    lastError: null,
    opSequence: 1
  };
  const details = {
    players: [{ id: 'guest-7', trainerName: 'Guest', level: 50, countryCode: 'se', rating: 4, ready: false, isMe: false, kickAvailableAt: deadline }],
    count: 1, readyCount: 0, raidDeleted: false
  };
  const { controller } = createController({
    async getHostedLobbyStatus() { return structuredClone(details); },
    async kickHostedGuest(id, guestId) { calls.push([id, guestId]); return { kicked: true }; }
  }, saved, { now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });

  await controller.restore(saved);
  let status = await controller.refresh();
  assert.equal(status.players[0].isMe, false);
  assert.equal(status.players[0].kickAvailableAt, deadline);
  assert.equal(status.players[0].canKick, false);
  await assert.rejects(() => controller.kick('guest-7'), (error) => error.status === 409 && error.code === 'GUEST_KICK_TOO_EARLY');
  assert.deepEqual(calls, []);

  clock.tick(80_000);
  status = controller.status();
  assert.equal(status.players[0].canKick, true);
  await controller.kick('guest-7');
  assert.deepEqual(calls, [['raid-9', 'guest-7']]);
});

test('hosted guests with missing, malformed, or ambiguous deadlines can never dispatch a kick', async () => {
  const invalidDeadlines = [
    undefined, null, '', ' ', '2026-12-02',
    '2026-12-02T03:01:21+00:00', 'Wed, 02 Dec 2026 03:01:21 GMT',
    '2026-12-02T03:01:21.1Z', '2026-12-02T03:01:21.1234Z'
  ];
  for (const kickAvailableAt of invalidDeadlines) {
    const calls = [];
    const saved = {
      schemaVersion: 1,
      lobby: { state: 'active', raidId: 'raid-9', summary: { pokemonId: '25' } },
      started: false, operation: null, uncertain: null, closeRetryBlocked: false, lastError: null, opSequence: 1
    };
    const player = { id: 'guest-7', trainerName: 'Guest', level: 50, countryCode: 'se', rating: 4, ready: false };
    if (kickAvailableAt !== undefined) player.kickAvailableAt = kickAvailableAt;
    const { controller } = createController({
      async getHostedLobbyStatus() { return { players: [player], count: 1, readyCount: 0, raidDeleted: false }; },
      async kickHostedGuest() { calls.push('kick'); return { kicked: true }; }
    }, saved);
    await controller.restore(saved);
    await assert.rejects(() => controller.kick('guest-7'), (error) => error.status === 409 && error.code === 'GUEST_KICK_TIME_UNAVAILABLE');
    assert.deepEqual(calls, [], String(kickAvailableAt));
  }

  const duplicateCalls = [];
  const saved = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-9', summary: { pokemonId: '25' } },
    started: false, operation: null, uncertain: null, closeRetryBlocked: false, lastError: null, opSequence: 1
  };
  const { controller } = createController({
    async getHostedLobbyStatus() {
      return {
        players: [
          { id: 'guest-7', kickAvailableAt: '2020-01-01T00:00:00Z' },
          { id: 'guest-7', kickAvailableAt: '2099-01-01T00:00:00Z' }
        ],
        count: 2, readyCount: 0, raidDeleted: false
      };
    },
    async kickHostedGuest() { duplicateCalls.push('kick'); return { kicked: true }; }
  }, saved);
  await controller.restore(saved);
  await assert.rejects(() => controller.kick('guest-7'), (error) => error.status === 409 && error.code === 'GUEST_ID_AMBIGUOUS');
  assert.deepEqual(duplicateCalls, []);
});

test('synchronous hosted-lobby adapter failures settle without leaving an in-flight operation', async () => {
  const { controller, read } = createController({
    createHostedLobby() { throw new Error(`failed for ${profile.trainerCode}`); }
  });
  await controller.restore(null);
  const status = await controller.create({ profile, input });
  assert.equal(status.state, 'unknown');
  assert.equal(read().operation, null);
  assert.equal(JSON.stringify(read()).includes(profile.trainerCode), false);
});

test('host controller blocks invalid lifecycle actions and permits explicit abandonment only for uncertainty', async () => {
  const { controller } = createController({});
  await controller.restore(null);
  await assert.rejects(() => controller.start(), (error) => error.status === 409);
  await assert.rejects(() => controller.kick('guest-7'), (error) => error.status === 409);
  await assert.rejects(() => controller.close(), (error) => error.status === 409);
  await assert.rejects(() => controller.abandon(), (error) => error.status === 409);
});
