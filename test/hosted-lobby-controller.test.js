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
  timeRemaining: 'under-five',
  startDate: '2026/11/27 16:23:35', endsAt: '2026-11-27T07:28:34.000Z',
  pokemonId: 'ピカチュウ(太陽の冠)', pokemonName: 'Pikachu', currentWeather: 'cloudy',
  gymColor: 'mystic', passType: 'remote', maxUsers: 5, weatherBoosted: false,
  guestLevel: 5, guestRating: 'all', private: false, invitationOnly: false, hot: true, megaPokemonEntry: false
};
const template = {
  timeRemaining: input.timeRemaining,
  pokemonId: input.pokemonId,
  currentWeather: input.currentWeather,
  gymColor: input.gymColor,
  passType: input.passType,
  maxUsers: input.maxUsers,
  weatherBoosted: input.weatherBoosted,
  guestLevel: input.guestLevel,
  guestRating: input.guestRating,
  private: input.private,
  invitationOnly: input.invitationOnly,
  hot: input.hot,
  megaPokemonEntry: input.megaPokemonEntry
};

function reopenWith(preparedInput, preparedTemplate = template, preparedProfile = profile) {
  return {
    prepare: async () => ({ profile: preparedProfile, input: preparedInput, template: preparedTemplate })
  };
}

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

  const creating = controller.create({ profile, input, template });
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

test('host create persists an explicit canonical template when adapter input omits timeRemaining', async () => {
  const productionInput = { ...input };
  delete productionInput.timeRemaining;
  const { controller, read } = createController({
    async createHostedLobby(receivedInput) {
      assert.deepEqual(receivedInput, productionInput);
      return { raidId: 'raid-9' };
    }
  });
  await controller.restore(null);

  await controller.create({ profile, input: productionInput, template });

  assert.deepEqual(read().reopenTemplate, template);
  assert.equal('trainerCode' in read().reopenTemplate, false);
  assert.equal('startDate' in read().reopenTemplate, false);
  assert.equal('endsAt' in read().reopenTemplate, false);
});

test('reopen-at-expiry capability is stable before expiry and fails closed for incomplete or busy state', async () => {
  const clock = new FakeClock();
  const gate = deferred();
  const { controller } = createController({
    async createHostedLobby() { return { raidId: 'raid-9' }; },
    async startHostedLobby() { await gate.promise; return { started: true }; }
  }, null, { now: clock.now });
  await controller.restore(null);
  await controller.create({ profile, input, template });

  assert.equal(controller.status().expired, false);
  assert.equal(controller.status().canReopen, false);
  assert.equal(controller.status().canReopenWhenExpired, true);

  const starting = controller.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.status().canReopenWhenExpired, false);
  gate.resolve();
  await starting;

  const noTemplate = createController({}, {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-old', summary: input },
    started: false, operation: null, uncertain: null, lastError: null, opSequence: 1
  });
  await noTemplate.controller.restore(noTemplate.read());
  assert.equal(noTemplate.controller.status().canReopenWhenExpired, false);

  const uncertain = createController({}, {
    schemaVersion: 2,
    lobby: { state: 'active', raidId: 'raid-old', summary: input }, reopenTemplate: template,
    started: false, operation: null, uncertain: { kind: 'close', raidId: 'raid-old' }, lastError: null, opSequence: 1
  });
  await uncertain.controller.restore(uncertain.read());
  assert.equal(uncertain.controller.status().canReopenWhenExpired, false);
});

test('expiry is passive while running, behind another operation, and during shutdown', async () => {
  const clock = new FakeClock();
  const gate = deferred();
  const calls = [];
  const { controller } = createController({
    async createHostedLobby() { return { raidId: 'raid-9' }; },
    async startHostedLobby() { calls.push('start'); await gate.promise; return { started: true }; },
    async closeHostedLobby(raidId) { calls.push(raidId); return { closed: true }; }
  }, null, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await controller.restore(null);
  await controller.create({ profile, input, template });
  const starting = controller.start();
  await new Promise((resolve) => setImmediate(resolve));
  clock.tick(299_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['start']);
  assert.equal(controller.status().expired, true);

  const shuttingDown = controller.shutdown();
  gate.resolve();
  await starting;
  await shuttingDown;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['start']);
  assert.equal(controller.status().state, 'active');
});

test('restored expired hosted lobby remains active and manually manageable without an automatic close', async () => {
  const clock = new FakeClock();
  const calls = [];
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const saved = {
    schemaVersion: 1,
    lobby: { state: 'active', raidId: 'raid-restored', summary: input },
    started: true, operation: null, uncertain: null, closeRetryBlocked: true, lastError: null, opSequence: 4
  };
  const { controller, read } = createController({
    async closeHostedLobby(id) { calls.push(id); return { closed: true }; }
  }, saved, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  await controller.restore(saved);
  clock.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  assert.equal(controller.status().state, 'active');
  assert.equal(controller.status().expired, true);
  assert.equal(controller.status().canClose, true);
  assert.equal(controller.status().canReopen, false);
  assert.equal(read().schemaVersion, 2);
  assert.equal(read().reopenTemplate, null);
  assert.equal('closeRetryBlocked' in read(), false);
  await controller.close();
  assert.deepEqual(calls, ['raid-restored']);
});

test('reopen serially closes an expired started lobby, persists the close, then creates a replacement', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const calls = [];
  let createCalls = 0;
  const { controller, writes, read } = createController({
    async createHostedLobby(receivedInput, receivedProfile) {
      createCalls += 1;
      calls.push(['create', receivedInput, receivedProfile]);
      return { raidId: createCalls === 1 ? 'raid-9' : 'raid-new' };
    },
    async closeHostedLobby(raidId) {
      calls.push(['close', raidId]);
      return { closed: true };
    },
    async startHostedLobby() { return { started: true }; },
    async getHostedLobbyStatus() {
      return { players: [{ id: 'guest-old' }], count: 1, readyCount: 0, raidDeleted: false };
    }
  }, null, { now: clock.now });
  await controller.restore(null);
  await controller.create({ profile, input, template });
  await controller.refresh();
  await controller.start();

  const savedTemplate = controller.getReopenTemplate();
  assert.deepEqual(savedTemplate, {
    timeRemaining: input.timeRemaining, pokemonId: input.pokemonId, currentWeather: input.currentWeather,
    gymColor: input.gymColor, passType: input.passType, guestRating: input.guestRating,
    maxUsers: input.maxUsers, guestLevel: input.guestLevel, weatherBoosted: input.weatherBoosted,
    private: input.private, invitationOnly: input.invitationOnly, hot: input.hot, megaPokemonEntry: input.megaPokemonEntry
  });
  savedTemplate.pokemonId = 'mutated';
  assert.equal(controller.getReopenTemplate().pokemonId, input.pokemonId);
  assert.equal(JSON.stringify(read().reopenTemplate).includes(profile.trainerCode), false);
  assert.equal('startDate' in read().reopenTemplate, false);
  assert.equal('endsAt' in read().reopenTemplate, false);
  assert.equal(controller.status().canReopen, true);

  const replacementInput = { ...input, startDate: '2026/11/27 16:30:00', endsAt: '2026-11-27T07:35:00.000Z' };
  delete replacementInput.timeRemaining;
  const status = await controller.reopen(reopenWith(replacementInput, controller.getReopenTemplate()));

  assert.deepEqual(calls.slice(-2).map(([kind, value]) => [kind, kind === 'close' ? value : value.pokemonId]), [
    ['close', 'raid-9'], ['create', input.pokemonId]
  ]);
  const confirmedCloseWrite = writes.find((snapshot, index) => snapshot.lobby.state === 'none' && writes[index + 1]?.operation?.kind === 'create');
  assert.ok(confirmedCloseWrite);
  assert.equal(status.state, 'active');
  assert.equal(status.raidId, 'raid-new');
  assert.equal(status.started, false);
  assert.deepEqual(status.players, []);
  assert.equal(status.summary.endsAt, replacementInput.endsAt);
  assert.deepEqual(controller.getReopenTemplate(), { ...template, pokemonId: input.pokemonId });
});

test('reopen rejects before expiry and when a complete saved template is unavailable', async () => {
  const clock = new FakeClock();
  const calls = [];
  const { controller } = createController({
    async createHostedLobby() { calls.push('create'); return { raidId: 'raid-9' }; },
    async closeHostedLobby() { calls.push('close'); return { closed: true }; }
  }, null, { now: clock.now });
  await controller.restore(null);
  await controller.create({ profile, input, template });
  await assert.rejects(() => controller.reopen(reopenWith(input, controller.getReopenTemplate())), (error) => error.status === 409);
  assert.deepEqual(calls, ['create']);

  const v1 = {
    schemaVersion: 1, lobby: { state: 'active', raidId: 'raid-old', summary: input }, started: false,
    operation: null, uncertain: null, lastError: null, opSequence: 1
  };
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const restored = createController({
    async closeHostedLobby() { calls.push('close'); return { closed: true }; },
    async createHostedLobby() { calls.push('create-again'); return { raidId: 'raid-new' }; }
  }, v1, { now: clock.now });
  await restored.controller.restore(v1);
  assert.equal(restored.controller.status().canReopen, false);
  await assert.rejects(() => restored.controller.reopen(reopenWith(input, null)), (error) => error.status === 409);
  assert.deepEqual(calls, ['create']);
});

test('schema v2 retains only a complete canonical reopen template without guessing invalid fields', async () => {
  const base = {
    schemaVersion: 2, lobby: { state: 'active', raidId: 'raid-old', summary: input }, started: false,
    operation: null, uncertain: null, lastError: null, opSequence: 1
  };
  const validTemplate = {
    timeRemaining: input.timeRemaining, pokemonId: input.pokemonId, currentWeather: input.currentWeather,
    gymColor: input.gymColor, passType: input.passType, maxUsers: input.maxUsers,
    weatherBoosted: input.weatherBoosted, guestLevel: input.guestLevel, guestRating: input.guestRating,
    private: input.private, invitationOnly: input.invitationOnly, hot: input.hot, megaPokemonEntry: input.megaPokemonEntry
  };
  const valid = createController({}, { ...base, reopenTemplate: validTemplate });
  await valid.controller.restore({ ...base, reopenTemplate: validTemplate });
  assert.deepEqual(valid.controller.getReopenTemplate(), validTemplate);

  for (const invalidTemplate of [
    { ...validTemplate, hot: undefined },
    { ...validTemplate, timeRemaining: 'guessed-bucket' },
    { ...validTemplate, currentWeather: 'hurricane' },
    { ...validTemplate, guestLevel: 41 },
    { ...validTemplate, passType: 'remote', maxUsers: 10 }
  ]) {
    const restored = createController({}, { ...base, reopenTemplate: invalidTemplate });
    await restored.controller.restore({ ...base, reopenTemplate: invalidTemplate });
    assert.equal(restored.controller.status().state, 'active');
    assert.equal(restored.controller.getReopenTemplate(), null);
    assert.equal(restored.controller.status().canReopen, false);
  }
});

test('reopen failure boundaries never create before a confirmed close and never restore the old raid after close', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const template = {
    timeRemaining: input.timeRemaining, pokemonId: input.pokemonId, currentWeather: input.currentWeather,
    gymColor: input.gymColor, passType: input.passType, maxUsers: input.maxUsers,
    weatherBoosted: input.weatherBoosted, guestLevel: input.guestLevel, guestRating: input.guestRating,
    private: input.private, invitationOnly: input.invitationOnly, hot: input.hot, megaPokemonEntry: input.megaPokemonEntry
  };
  const saved = {
    schemaVersion: 2, lobby: { state: 'active', raidId: 'raid-old', summary: input }, reopenTemplate: template,
    started: true, operation: null, uncertain: null, lastError: null, opSequence: 4
  };
  const replacementInput = { ...input, startDate: '2026/11/27 16:30:00', endsAt: '2026-11-27T07:35:00.000Z' };

  for (const certainty of ['definite', 'unknown']) {
    let closeCalls = 0;
    let createCalls = 0;
    const closeFailure = certainty === 'definite'
      ? new CliCommandError({ code: 'UPSTREAM_REJECTION', exitCode: 7, command: 'host close', status: 'failed', message: 'Rejected.' })
      : new CliCommandError({ code: 'WRITE_OUTCOME_UNKNOWN', exitCode: 9, command: 'host close', status: 'unknown', message: 'Unknown.' });
    const { controller } = createController({
      async closeHostedLobby() { closeCalls += 1; throw closeFailure; },
      async createHostedLobby() { createCalls += 1; return { raidId: 'raid-new' }; }
    }, saved, { now: clock.now });
    await controller.restore(saved);
    if (certainty === 'definite') {
      await assert.rejects(() => controller.reopen(reopenWith(replacementInput)), (error) => error.status === 409);
    } else {
      const status = await controller.reopen(reopenWith(replacementInput));
      assert.equal(status.uncertainOperation, 'close');
    }
    assert.equal(closeCalls, 1);
    assert.equal(createCalls, 0);
    assert.equal(controller.status().raidId, 'raid-old');
    assert.equal(controller.status().state, 'active');
  }

  for (const certainty of ['definite', 'unknown']) {
    let closeCalls = 0;
    let createCalls = 0;
    const createFailure = certainty === 'definite'
      ? new CliCommandError({ code: 'UPSTREAM_REJECTION', exitCode: 7, command: 'host create', status: 'failed', message: 'Rejected.' })
      : new CliCommandError({ code: 'WRITE_OUTCOME_UNKNOWN', exitCode: 9, command: 'host create', status: 'unknown', message: 'Unknown.' });
    const { controller } = createController({
      async closeHostedLobby() { closeCalls += 1; return { closed: true }; },
      async createHostedLobby() { createCalls += 1; throw createFailure; }
    }, saved, { now: clock.now });
    await controller.restore(saved);
    if (certainty === 'definite') {
      await assert.rejects(() => controller.reopen(reopenWith(replacementInput)), (error) => error.status === 409);
      assert.equal(controller.status().state, 'none');
    } else {
      const status = await controller.reopen(reopenWith(replacementInput));
      assert.equal(status.state, 'unknown');
      assert.equal(status.uncertainOperation, 'create');
    }
    assert.equal(closeCalls, 1);
    assert.equal(createCalls, 1);
    assert.equal(controller.status().raidId, null);
    assert.ok(controller.status().error);
  }
});

test('reopen restores prior state and dispatches no adapter call when close intent persistence fails', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const template = {
    timeRemaining: input.timeRemaining, pokemonId: input.pokemonId, currentWeather: input.currentWeather,
    gymColor: input.gymColor, passType: input.passType, maxUsers: input.maxUsers,
    weatherBoosted: input.weatherBoosted, guestLevel: input.guestLevel, guestRating: input.guestRating,
    private: input.private, invitationOnly: input.invitationOnly, hot: input.hot, megaPokemonEntry: input.megaPokemonEntry
  };
  const saved = {
    schemaVersion: 2, lobby: { state: 'active', raidId: 'raid-old', summary: input }, reopenTemplate: template,
    started: false, operation: null, uncertain: null, lastError: null, opSequence: 4
  };
  let restored = false;
  let calls = 0;
  let persisted = null;
  const controller = new HostedLobbyController({
    adapter: {
      async closeHostedLobby() { calls += 1; return { closed: true }; },
      async createHostedLobby() { calls += 1; return { raidId: 'raid-new' }; }
    },
    now: clock.now,
    persist: async (snapshot) => {
      if (restored && snapshot.operation?.kind === 'close') throw new Error('disk full');
      persisted = structuredClone(snapshot);
    }
  });
  await controller.restore(saved);
  restored = true;
  await assert.rejects(() => controller.reopen(reopenWith({ ...input, endsAt: '2026-11-27T07:35:00.000Z' })), /disk full/);
  assert.equal(calls, 0);
  assert.equal(controller.status().state, 'active');
  assert.equal(controller.status().raidId, 'raid-old');
  assert.equal(controller.status().operation, null);
  assert.equal(persisted.lobby.raidId, 'raid-old');
});

test('confirmed manual close with failed none persistence keeps a conservative live obligation', async () => {
  const saved = {
    schemaVersion: 2,
    lobby: { state: 'active', raidId: 'raid-old', summary: input },
    reopenTemplate: template,
    started: true,
    operation: null,
    uncertain: null,
    lastError: null,
    opSequence: 4
  };
  const persistenceError = new Error('disk full');
  let restored = false;
  let closeCalls = 0;
  let createCalls = 0;
  const controller = new HostedLobbyController({
    adapter: {
      async closeHostedLobby(raidId) {
        closeCalls += 1;
        assert.equal(raidId, 'raid-old');
        return { closed: true };
      },
      async createHostedLobby() {
        createCalls += 1;
        return { raidId: 'raid-new' };
      }
    },
    persist: async (snapshot) => {
      if (restored && snapshot.lobby.state === 'none') throw persistenceError;
    }
  });
  await controller.restore(saved);
  restored = true;

  await assert.rejects(() => controller.close(), (error) => error === persistenceError);

  const status = controller.status();
  assert.equal(closeCalls, 1);
  assert.equal(status.state, 'unknown');
  assert.equal(status.raidId, 'raid-old');
  assert.equal(status.uncertainOperation, 'close');
  assert.equal(status.operation, null);
  assert.equal(status.canCreate, false);
  assert.equal(status.canReopen, false);
  assert.equal(controller.hasObligation(), true);

  await assert.rejects(
    () => controller.create({ profile, input, template }),
    (error) => error.status === 409
  );
  assert.equal(createCalls, 0);
});

test('restart after confirmed reopen close with failed none persistence restores the old raid as unknown', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const saved = {
    schemaVersion: 2, lobby: { state: 'active', raidId: 'raid-old', summary: input }, reopenTemplate: template,
    started: true, operation: null, uncertain: null, lastError: null, opSequence: 4
  };
  let durable = structuredClone(saved);
  let closeCalls = 0;
  let createCalls = 0;
  const controller = new HostedLobbyController({
    adapter: {
      async closeHostedLobby() { closeCalls += 1; return { closed: true }; },
      async createHostedLobby() { createCalls += 1; return { raidId: 'raid-new' }; }
    },
    now: clock.now,
    persist: async (snapshot) => {
      if (snapshot.lobby.state === 'none') throw new Error('disk full');
      durable = structuredClone(snapshot);
    }
  });
  await controller.restore(saved);

  await assert.rejects(
    () => controller.reopen(reopenWith({ ...input, endsAt: '2026-11-27T07:35:00.000Z' })),
    /disk full/
  );
  assert.equal(closeCalls, 1);
  assert.equal(createCalls, 0);
  assert.equal(durable.operation.kind, 'close');
  const liveStatus = controller.status();
  assert.equal(liveStatus.state, 'unknown');
  assert.equal(liveStatus.raidId, 'raid-old');
  assert.equal(liveStatus.uncertainOperation, 'close');
  assert.equal(liveStatus.operation, null);
  assert.equal(liveStatus.canCreate, false);
  assert.equal(liveStatus.canReopen, false);
  assert.equal(controller.hasObligation(), true);

  const restored = createController({
    async closeHostedLobby() { closeCalls += 1; return { closed: true }; },
    async createHostedLobby() { createCalls += 1; return { raidId: 'raid-new' }; }
  }, durable, { now: clock.now });
  await restored.controller.restore(durable);

  const status = restored.controller.status();
  assert.equal(status.state, 'unknown');
  assert.equal(status.raidId, 'raid-old');
  assert.equal(status.uncertainOperation, 'close');
  assert.equal(status.canReopen, false);
  assert.equal(status.canClose, false);
  assert.equal(closeCalls, 1);
  assert.equal(createCalls, 0);
});

test('reopen preflights create capability before persisting or closing the active lobby', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const saved = {
    schemaVersion: 2, lobby: { state: 'active', raidId: 'raid-old', summary: input }, reopenTemplate: template,
    started: false, operation: null, uncertain: null, lastError: null, opSequence: 4
  };
  let closeCalls = 0;
  const { controller, writes } = createController({
    async closeHostedLobby() { closeCalls += 1; return { closed: true }; }
  }, saved, { now: clock.now });
  await controller.restore(saved);
  const writesAfterRestore = writes.length;

  await assert.rejects(
    () => controller.reopen(reopenWith({ ...input, endsAt: '2026-11-27T07:35:00.000Z' })),
    (error) => error.status === 501 && error.code === 'HOSTED_LOBBY_UNAVAILABLE'
  );
  assert.equal(closeCalls, 0);
  assert.equal(writes.length, writesAfterRestore);
  assert.equal(controller.status().state, 'active');
  assert.equal(controller.status().raidId, 'raid-old');
});

test('reopen prepares inside the mailbox behind an in-flight hosted operation', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const gate = deferred();
  const calls = [];
  let createCalls = 0;
  const { controller } = createController({
    async createHostedLobby() { createCalls += 1; calls.push('create'); return { raidId: createCalls === 1 ? 'raid-old' : 'raid-new' }; },
    async startHostedLobby() { calls.push('start'); await gate.promise; return { started: true }; },
    async closeHostedLobby() { calls.push('close'); return { closed: true }; }
  }, null, { now: clock.now });
  await controller.restore(null);
  await controller.create({ profile, input, template });
  const starting = controller.start();
  await new Promise((resolve) => setImmediate(resolve));
  let prepared = false;
  const reopening = controller.reopen({
    prepare: async (savedTemplate) => {
      prepared = true;
      assert.deepEqual(savedTemplate, template);
      savedTemplate.pokemonId = 'mutated-clone';
      return {
        profile,
        input: { ...input, startDate: '2026/11/27 16:30:00', endsAt: '2026-11-27T07:35:00.000Z' },
        template
      };
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['create', 'start']);
  assert.equal(prepared, false);
  gate.resolve();
  await starting;
  const status = await reopening;
  assert.equal(prepared, true);
  assert.deepEqual(calls, ['create', 'start', 'close', 'create']);
  assert.equal(status.raidId, 'raid-new');
  assert.equal(controller.getReopenTemplate().pokemonId, template.pokemonId);
});

test('reopen preparation failure dispatches no close or create writes', async () => {
  const clock = new FakeClock();
  clock.nowMs = Date.parse(input.endsAt) + 1;
  const writes = [];
  const saved = {
    schemaVersion: 2, lobby: { state: 'active', raidId: 'raid-old', summary: input }, reopenTemplate: template,
    started: false, operation: null, uncertain: null, lastError: null, opSequence: 4
  };
  const { controller } = createController({
    async closeHostedLobby() { writes.push('close'); return { closed: true }; },
    async createHostedLobby() { writes.push('create'); return { raidId: 'raid-new' }; }
  }, saved, { now: clock.now });
  await controller.restore(saved);

  await assert.rejects(
    () => controller.reopen({ prepare: async () => { throw Object.assign(new Error('Boss removed.'), { status: 400 }); } }),
    (error) => error.status === 400 && error.message === 'Boss removed.'
  );

  assert.deepEqual(writes, []);
  assert.equal(controller.status().state, 'active');
  assert.equal(controller.status().raidId, 'raid-old');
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
  const status = await controller.create({ profile, input, template });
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
  const status = await controller.create({ profile, input, template });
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
