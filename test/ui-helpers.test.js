import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bossCardAriaLabel,
  countryFlag,
  createBrowserResetController,
  createHostedLobbyOpenController,
  createStatusOrdering,
  applyStatusIfUnchanged,
  formatLobbyPlayerCount,
  deadlineCountdownPresentation,
  hostedLobbyCountdownPresentation,
  hostLobbyCreateControlDisabled,
  hostedLobbyExpiryPresentation,
  hostedPlayerKickPresentation,
  lobbyPlayerPresentation,
  serverClockOffset,
  formatRaidRating,
  formatTrainerCode,
  isActiveRaidRequestCurrent,
  isCurrentMatchedRaid,
  loadActiveRaidDetailsIfCurrent,
  searchStatusDisplay,
  shouldShowEndedRaidNotice,
  mutationStatusDecision,
  activeRaidPresentation,
  queueSelectionFromBosses,
  workflowStatusPresentation
} from '../public/ui-helpers.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('hosted-lobby create control is retryable when freshness is unknown and disabled while authorization is pending', () => {
  assert.equal(hostLobbyCreateControlDisabled({ hostedLobby: { state: 'none', canCreate: true }, hostedLobbyAvailabilityKnown: false }), false);
  assert.equal(hostLobbyCreateControlDisabled({ hostedLobby: null, hostedLobbyAvailabilityKnown: false, workerLocked: true }), true);
  assert.equal(hostLobbyCreateControlDisabled({ hostedLobby: { state: 'none', canCreate: true }, hostedLobbyAvailabilityKnown: false, authorizationPending: true }), true);
  assert.equal(hostLobbyCreateControlDisabled({ hostedLobby: { state: 'none', canCreate: false }, hostedLobbyAvailabilityKnown: true }), true);
});

test('hosted-lobby open requires a fresh success after a later current refresh failure', async () => {
  const state = {
    hostedLobby: { state: 'none', canCreate: true },
    hostedLobbyAvailabilityKnown: true,
    authorizationPending: false,
    availabilityMessage: ''
  };
  let refreshes = 0;
  let opens = 0;
  const controller = createHostedLobbyOpenController({
    getSnapshot: () => state,
    refreshStatus: async () => {
      refreshes += 1;
      state.hostedLobbyAvailabilityKnown = false;
      state.availabilityMessage = 'Kunde inte uppdatera lobbyläget: fortfarande offline';
      return null;
    },
    setPending: (pending) => { state.authorizationPending = pending; },
    open: () => { opens += 1; }
  });

  state.hostedLobbyAvailabilityKnown = false;
  state.availabilityMessage = 'Kunde inte uppdatera lobbyläget: offline';
  assert.equal(await controller.run(), false);

  assert.equal(refreshes, 1);
  assert.equal(opens, 0);
  assert.match(state.availabilityMessage, /fortfarande offline/);
  assert.equal(state.hostedLobby.canCreate, true, 'the active presentation snapshot is preserved');
  assert.equal(state.authorizationPending, false);
});

test('hosted-lobby open rechecks worker locks after an awaited refresh', async () => {
  const gate = deferred();
  const state = {
    hostedLobby: null,
    hostedLobbyAvailabilityKnown: false,
    authorizationPending: false,
    matched: false
  };
  let opens = 0;
  const controller = createHostedLobbyOpenController({
    getSnapshot: () => state,
    refreshStatus: async () => {
      const status = await gate.promise;
      state.hostedLobby = status;
      state.hostedLobbyAvailabilityKnown = true;
      return status;
    },
    setPending: (pending) => { state.authorizationPending = pending; },
    open: () => { opens += 1; }
  });

  const opening = controller.run();
  assert.equal(state.authorizationPending, true);
  state.matched = true;
  gate.resolve({ state: 'none', canCreate: true });

  assert.equal(await opening, false);
  assert.equal(opens, 0);
  assert.equal(state.authorizationPending, false);
});

test('hosted-lobby open is single-flight across concurrent initial clicks', async () => {
  const gate = deferred();
  const state = {
    hostedLobby: null,
    hostedLobbyAvailabilityKnown: false,
    authorizationPending: false
  };
  let refreshes = 0;
  let opens = 0;
  const controller = createHostedLobbyOpenController({
    getSnapshot: () => state,
    refreshStatus: async () => {
      refreshes += 1;
      const status = await gate.promise;
      state.hostedLobby = status;
      state.hostedLobbyAvailabilityKnown = true;
      return status;
    },
    setPending: (pending) => { state.authorizationPending = pending; },
    open: () => { opens += 1; }
  });

  const first = controller.run();
  const second = controller.run();
  assert.equal(first, second);
  assert.equal(refreshes, 1);
  assert.equal(state.authorizationPending, true);
  assert.equal(hostLobbyCreateControlDisabled({
    hostedLobby: state.hostedLobby,
    hostedLobbyAvailabilityKnown: state.hostedLobbyAvailabilityKnown,
    authorizationPending: state.authorizationPending
  }), true);

  gate.resolve({ state: 'none', canCreate: true });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(opens, 1);
  assert.equal(state.authorizationPending, false);

  const later = controller.run();
  assert.notEqual(later, first, 'the completed single-flight must be released');
  assert.equal(await later, true);
  assert.equal(opens, 2);

  const afterImmediateSuccess = controller.run();
  assert.notEqual(afterImmediateSuccess, later, 'an immediate authorization must also release the single-flight');
  assert.equal(await afterImmediateSuccess, true);
  assert.equal(opens, 3);
});

test('deadline countdown is shared by raid and player presentations', () => {
  const deadline = '2026-12-02T03:01:21.000Z';
  assert.deepEqual(deadlineCountdownPresentation(deadline, Date.parse('2026-12-02T03:00:01.000Z')), {
    secondsRemaining: 80,
    expired: false
  });
  assert.deepEqual(deadlineCountdownPresentation(deadline, Date.parse(deadline)), {
    secondsRemaining: 0,
    expired: true
  });
  assert.equal(deadlineCountdownPresentation('invalid', 0), null);
});

test('lobby player presentation is shared by hosted and joined player cards', () => {
  assert.deepEqual(lobbyPlayerPresentation({
    trainerName: 'Misty7', level: 44, countryCode: 'jp', rating: 5, ready: true, isMe: true
  }), {
    trainerName: 'Misty7',
    countryFlag: '🇯🇵',
    countryCode: 'JP',
    levelText: 'TL 44',
    rating: { text: '★ 5/5', title: 'Raid NOW-rating: 5 av 5' },
    ready: true,
    isMe: true
  });
  assert.deepEqual(lobbyPlayerPresentation({}), {
    trainerName: 'Okänd spelare',
    countryFlag: '',
    countryCode: '',
    levelText: 'TL ?',
    rating: { text: '★ —', title: 'Raid NOW-rating saknas' },
    ready: false,
    isMe: false
  });
});

test('hosted lobby countdown uses an authoritative deadline and stops at zero', () => {
  const endsAt = '2026-11-27T12:35:14.000Z';
  assert.deepEqual(hostedLobbyCountdownPresentation(endsAt, Date.parse('2026-11-27T12:30:15.000Z')), {
    secondsRemaining: 299,
    text: '04:59',
    expired: false
  });
  assert.deepEqual(hostedLobbyCountdownPresentation(endsAt, Date.parse(endsAt)), {
    secondsRemaining: 0,
    text: '00:00',
    expired: true
  });
  assert.equal(hostedLobbyCountdownPresentation('invalid', 0), null);
});

test('hosted lobby countdown uses server clock offset instead of the browser clock', () => {
  const clientNow = Date.parse('2026-11-27T12:35:15.000Z');
  const offset = serverClockOffset('2026-11-27T12:30:15.000Z', clientNow);
  assert.equal(offset, -300_000);
  assert.equal(hostedLobbyCountdownPresentation('2026-11-27T12:35:14.000Z', clientNow + offset).text, '04:59');
  assert.equal(serverClockOffset('invalid', clientNow), null);
});

test('hosted lobby expiry presentation crosses from countdown to reopen using one stable status snapshot', () => {
  const status = { state: 'active', raidId: 'raid-1', canReopen: false, canReopenWhenExpired: true };
  const oneSecond = hostedLobbyCountdownPresentation('2026-11-27T12:35:14.000Z', Date.parse('2026-11-27T12:35:13.000Z'));
  assert.deepEqual(hostedLobbyExpiryPresentation(status, oneSecond), {
    mode: 'countdown',
    countdownText: '00:01',
    statusText: 'Lobby raid-1 är öppen.'
  });

  const zero = hostedLobbyCountdownPresentation('2026-11-27T12:35:14.000Z', Date.parse('2026-11-27T12:35:14.000Z'));
  assert.deepEqual(hostedLobbyExpiryPresentation(status, zero), {
    mode: 'reopen',
    countdownText: null,
    statusText: 'Tiden är slut, men lobbyn är kvar tills du stänger eller öppnar den igen.'
  });
});

test('hosted lobby expiry presentation is passive while a local mutation is busy', () => {
  const expired = { secondsRemaining: 0, text: '00:00', expired: true };
  assert.deepEqual(hostedLobbyExpiryPresentation({
    state: 'active', canReopen: true, canReopenWhenExpired: true
  }, expired, true), {
    mode: 'expired',
    countdownText: null,
    statusText: 'Tiden är slut, men lobbyn är kvar tills du stänger eller öppnar den igen.'
  });
  assert.deepEqual(hostedLobbyExpiryPresentation({ state: 'unknown', canReopenWhenExpired: true }, expired), {
    mode: 'hidden',
    countdownText: null,
    statusText: null
  });
});

test('hosted player kick countdown uses the authoritative deadline and becomes kickable at zero', () => {
  const deadline = '2026-12-02T03:01:21.000Z';
  assert.deepEqual(hostedPlayerKickPresentation(deadline, Date.parse('2026-12-02T03:00:01.000Z')), {
    secondsRemaining: 80,
    text: '80s',
    kickable: false
  });
  assert.deepEqual(hostedPlayerKickPresentation(deadline, Date.parse(deadline)), {
    secondsRemaining: 0,
    text: '0s',
    kickable: true
  });
  assert.equal(hostedPlayerKickPresentation('', 0), null);
  for (const value of [
    ' ', '2026-12-02', '2026-12-02T03:01:21+00:00',
    'Wed, 02 Dec 2026 03:01:21 GMT', '2026-12-02T03:01:21.1Z',
    '2026-12-02T03:01:21.1234Z'
  ]) assert.equal(hostedPlayerKickPresentation(value, 0), null, value);
});

test('status ordering rejects reads older than a hosted-lobby mutation', () => {
  const ordering = createStatusOrdering();
  const rendered = [];
  const oldPoll = ordering.captureRead();
  const mutation = ordering.beginMutation();
  assert.equal(ordering.applyRead(oldPoll, 'old-open', (value) => rendered.push(value)), false);
  assert.equal(ordering.finishMutation(mutation, 'closed', (value) => rendered.push(value)), true);
  assert.deepEqual(rendered, ['closed']);
});

test('status ordering lets only the newest hosted-lobby mutation render', () => {
  const ordering = createStatusOrdering();
  const rendered = [];
  const first = ordering.beginMutation();
  const second = ordering.beginMutation();
  assert.equal(ordering.finishMutation(first, 'started', (value) => rendered.push(value)), false);
  assert.equal(ordering.finishMutation(second, 'closed', (value) => rendered.push(value)), true);
  assert.deepEqual(rendered, ['closed']);
});

test('status ordering identifies whether a failed hosted mutation is still current', () => {
  const ordering = createStatusOrdering();
  const current = ordering.beginMutation();
  assert.equal(ordering.finishMutation(current), true);

  const older = ordering.beginMutation();
  const newer = ordering.beginMutation();
  assert.equal(ordering.finishMutation(newer, 'closed', () => {}), true);
  assert.equal(ordering.finishMutation(older), false);
});

test('boss card accessibility names retain shiny and CP metadata for Dynamax bosses', () => {
  assert.equal(bossCardAriaLabel({
    rank: '10', displayName: 'Charizard', shinyAvailable: true, maxCP20: 1651, maxCP25: 2064
  }, 12), 'Dynamax, Charizard, Shiny tillgänglig, Hundo CP utan väderboost 1651, Hundo CP med väderboost 2064, 12 personer i kö');
  assert.equal(bossCardAriaLabel({
    rank: '5', displayName: 'Ordinary Boss', shinyAvailable: false, maxCP20: null, maxCP25: null
  }, 1), 'Tier 5, Ordinary Boss, 1 person i kö');
});

test('boss card accessibility names identify Shadow Pokemon', () => {
  assert.equal(bossCardAriaLabel({
    rank: '3', displayName: 'Pikachu', shadow: true, shinyAvailable: false, maxCP20: null, maxCP25: null
  }, 0), 'Tier 3, Shadow, Pikachu, 0 personer i kö');
});

test('builds paired queue arguments when selected bosses share a tier', () => {
  assert.deepEqual(queueSelectionFromBosses([
    { rank: '5', pokemon: ['150'] },
    { rank: '5', pokemon: ['487'] },
    { rank: '5', pokemon: ['150'] }
  ]), {
    ranks: ['5', '5'],
    pokemon: ['150', '487']
  });
});

test('formats a trainer code into selectable four-digit groups', () => {
  assert.equal(formatTrainerCode('999988887777'), '9999 8888 7777');
  assert.equal(formatTrainerCode(' 9999-8888-7777 '), '9999 8888 7777');
  assert.equal(formatTrainerCode(''), '—');
});

test('formats current and maximum lobby player counts', () => {
  assert.equal(formatLobbyPlayerCount(5, 5), '5/5');
  assert.equal(formatLobbyPlayerCount(5, 9), '5/9');
  assert.equal(formatLobbyPlayerCount(5, null), '5');
});

test('formats zero-star and missing Raid NOW ratings explicitly', () => {
  assert.deepEqual(formatRaidRating(0), {
    text: '★ 0/5',
    title: 'Raid NOW-rating: 0 av 5'
  });
  assert.deepEqual(formatRaidRating(5), {
    text: '★ 5/5',
    title: 'Raid NOW-rating: 5 av 5'
  });
  assert.deepEqual(formatRaidRating(null), {
    text: '★ —',
    title: 'Raid NOW-rating saknas'
  });
});

test('renders country and worldwide flags from normalized player countries', () => {
  assert.equal(countryFlag('se'), '🇸🇪');
  assert.equal(countryFlag('world'), '🌐');
  assert.equal(countryFlag(''), '');
  assert.equal(countryFlag('invalid'), '');
});

test('rejects stale raid details after leaving or changing raids', () => {
  const raid = { rpl_id: 'raid-1' };
  assert.equal(isCurrentMatchedRaid({ state: 'matched', raid }, raid), true);
  assert.equal(isCurrentMatchedRaid({ state: 'idle', raid }, raid), false);
  assert.equal(isCurrentMatchedRaid({ state: 'matched', raid: { rpl_id: 'raid-2' } }, raid), false);
  assert.equal(isCurrentMatchedRaid({ state: 'matched', raid }, { rpl_id: '' }), false);
});

test('unknown raid membership offers recovery leave without showing matched details', () => {
  const raid = { rpl_id: 'raid-1', rpl_pokemon: 'Giratina' };
  assert.deepEqual(activeRaidPresentation({
    state: 'searching', raid, raidMembership: 'unknown', canRequestLeave: true
  }), {
    matchedRaid: null,
    recoveryRaid: raid
  });
  assert.deepEqual(activeRaidPresentation({
    state: 'matched', raid, raidMembership: 'matched', canRequestLeave: true
  }), {
    matchedRaid: raid,
    recoveryRaid: null
  });
  assert.deepEqual(activeRaidPresentation({
    state: 'matched', raid, raidMembership: 'leaving', canRequestLeave: false
  }), {
    matchedRaid: raid,
    recoveryRaid: null
  });
  assert.deepEqual(activeRaidPresentation({
    state: 'searching', raid, raidMembership: 'unknown', canRequestLeave: false
  }), {
    matchedRaid: null,
    recoveryRaid: null
  });
});

test('authoritative workflow notices project to one stable banner presentation', () => {
  assert.deepEqual(workflowStatusPresentation({
    workflowNotice: {
      kind: 'leave-cleanup',
      severity: 'info',
      message: 'Raiden är avslutad i Lite. Raid NOW-kön städas innan du kan söka igen.'
    }
  }), {
    title: 'Raiden lämnas',
    text: 'Raiden är avslutad i Lite. Raid NOW-kön städas innan du kan söka igen.',
    displayState: 'reconciling'
  });
  assert.deepEqual(workflowStatusPresentation({
    workflowNotice: {
      kind: 'leave-complete',
      severity: 'success',
      message: 'Raiden är avslutad i Lite. Du kan ändra valen och söka igen.'
    }
  }), {
    title: 'Raiden är avslutad',
    text: 'Raiden är avslutad i Lite. Du kan ändra valen och söka igen.',
    displayState: 'stopped'
  });
  assert.equal(workflowStatusPresentation({ state: 'matched' }), null);
});

test('terminal status errors override stale informational workflow notices', () => {
  for (const state of ['error', 'matched', 'stopped']) {
    assert.deepEqual(workflowStatusPresentation({
      state,
      error: 'Queue cancellation is unavailable (501).',
      workflowNotice: {
        kind: 'leave-cleanup',
        severity: 'info',
        message: 'Raiden är avslutad i Lite. Raid NOW-kön städas innan du kan söka igen.'
      }
    }), {
      title: 'Sökningen misslyckades',
      text: 'Queue cancellation is unavailable (501).',
      displayState: 'error'
    }, state);
  }
});

test('active raid details resolving during leave cannot restore any raid presentation', async () => {
  let resolveDetails;
  let resolveLeave;
  let generation = 0;
  const raid = { rpl_id: 'raid-1', rpl_code: '999988887777' };
  const presentation = {
    code: '—',
    qr: null,
    meta: 'Lämnar…',
    readyDisabled: true,
    boss: '',
    host: '',
    players: []
  };
  const detailsRequest = new Promise((resolve) => { resolveDetails = resolve; });
  const leaveRequest = new Promise((resolve) => { resolveLeave = resolve; });
  const details = loadActiveRaidDetailsIfCurrent({
    requestDetails: () => detailsRequest,
    requestedRaidId: 'raid-1',
    requestGeneration: generation,
    current: () => ({
      activeRaidId: 'raid-1',
      requestGeneration: generation,
      status: { state: 'matched', raid }
    })
  });

  generation += 1;
  const leaving = leaveRequest;
  resolveDetails({
    raid: { ...raid, rpl_tid: 'Ghost host', rpl_pokemon: 'Giratina' },
    fetchedAt: '2026-11-24T12:00:00.000Z',
    count: 1,
    readyCount: 0,
    players: [{ trainerName: 'Ghost', isMe: true, ready: 0 }]
  });

  const stale = await details;
  if (stale) {
    presentation.code = stale.raid.rpl_code;
    presentation.qr = 'restored';
    presentation.meta = stale.fetchedAt;
    presentation.readyDisabled = false;
    presentation.boss = stale.raid.rpl_pokemon;
    presentation.host = stale.raid.rpl_tid;
    presentation.players = stale.players;
  }

  assert.equal(stale, null);
  assert.deepEqual(presentation, {
    code: '—', qr: null, meta: 'Lämnar…', readyDisabled: true, boss: '', host: '', players: []
  });
  let leaveSettled = false;
  leaving.then(() => { leaveSettled = true; });
  await Promise.resolve();
  assert.equal(leaveSettled, false);
  resolveLeave();
  await leaving;
});

test('active raid details rejecting after leave starts cannot overwrite leave-safe presentation', async () => {
  let rejectDetails;
  let resolveLeave;
  const activeRaidId = 'raid-1';
  let generation = 7;
  const presentation = {
    meta: 'Uppdaterad nyss',
    qr: '9999 8888 7777',
    readyDisabled: false,
    leaveDisabled: false
  };
  const detailsRequest = new Promise((_resolve, reject) => { rejectDetails = reject; });
  const leaveRequest = new Promise((resolve) => { resolveLeave = resolve; });
  const requestedRaidId = activeRaidId;
  const requestGeneration = generation;
  assert.equal(isActiveRaidRequestCurrent(
    requestedRaidId,
    activeRaidId,
    requestGeneration,
    generation
  ), true);
  const details = (async () => {
    try {
      await detailsRequest;
    } catch (error) {
      if (!isActiveRaidRequestCurrent(
        requestedRaidId,
        activeRaidId,
        requestGeneration,
        generation
      )) return;
      presentation.meta = `Kunde inte uppdatera raiden: ${error.message}`;
    }
  })();

  generation += 1;
  presentation.meta = 'Lämnar…';
  presentation.qr = null;
  presentation.readyDisabled = true;
  presentation.leaveDisabled = true;
  const leaving = leaveRequest;
  rejectDetails(new Error('late details failure'));
  await details;

  assert.deepEqual(presentation, {
    meta: 'Lämnar…', qr: null, readyDisabled: true, leaveDisabled: true
  });
  assert.equal(activeRaidId, 'raid-1');
  let leaveSettled = false;
  leaving.then(() => { leaveSettled = true; });
  await Promise.resolve();
  assert.equal(leaveSettled, false);
  resolveLeave();
  await leaving;
});

test('matched leave failure keeps both matched details and the workflow banner visible', () => {
  const status = {
    state: 'matched',
    raidMembership: 'matched',
    canRequestLeave: true,
    raid: { rpl_id: 'raid-1', rpl_pokemon: 'Giratina' },
    workflowNotice: {
      kind: 'leave-unavailable',
      severity: 'error',
      message: 'Raiden kunde inte lämnas eftersom funktionen inte är tillgänglig.'
    }
  };

  assert.equal(activeRaidPresentation(status).matchedRaid, status.raid);
  assert.deepEqual(workflowStatusPresentation(status), {
    title: 'Kunde inte lämna raiden',
    text: 'Raiden kunde inte lämnas eftersom funktionen inte är tillgänglig.',
    displayState: 'error'
  });

  const refreshedDetails = { raid: { ...status.raid, rpl_tid: 'Host' }, fetchedAt: '2026-11-24T12:00:00.000Z' };
  assert.equal(isCurrentMatchedRaid(status, refreshedDetails.raid), true);
  assert.deepEqual(workflowStatusPresentation(status), {
    title: 'Kunde inte lämna raiden',
    text: 'Raiden kunde inte lämnas eftersom funktionen inte är tillgänglig.',
    displayState: 'error'
  });
});

test('unknown recovery failure is visible outside confirmed matched details', () => {
  const status = {
    state: 'reconciling',
    raidMembership: 'unknown',
    canRequestLeave: true,
    raid: { rpl_id: 'raid-1' },
    workflowNotice: {
      kind: 'raid-reconciliation-failed',
      severity: 'error',
      message: 'Raid-medlemskapet kunde inte bekräftas. Lite försöker igen.'
    }
  };
  assert.equal(activeRaidPresentation(status).matchedRaid, null);
  assert.ok(activeRaidPresentation(status).recoveryRaid);
  assert.deepEqual(workflowStatusPresentation(status), {
    title: 'Raiden behöver återställas',
    text: 'Raid-medlemskapet kunde inte bekräftas. Lite försöker igen.',
    displayState: 'error'
  });
});

test('mutation completion invalidates older polls without overwriting a newer SSE status', () => {
  assert.deepEqual(mutationStatusDecision(4, 4), { apply: true, nextRevision: 5 });
  assert.deepEqual(mutationStatusDecision(4, 5), { apply: false, nextRevision: 6 });
});

test('newer SSE beats leave mutation and successful mutation invalidates a later poll', () => {
  const rendered = [];
  let revision = 4;
  const leaveStart = revision;
  const pollStart = revision;

  revision += 1;
  rendered.push('sse-cleanup');
  const mutation = mutationStatusDecision(leaveStart, revision);
  revision = mutation.nextRevision;
  assert.equal(mutation.apply, false);
  assert.equal(applyStatusIfUnchanged(pollStart, revision, { state: 'matched' }, (status) => rendered.push(status.state)), false);
  assert.deepEqual(rendered, ['sse-cleanup']);
});

test('ended raid notice survives recovered SSE state but not leave or a newer match', () => {
  assert.equal(shouldShowEndedRaidNotice('raid-old', null, 4, 4), true);
  assert.equal(shouldShowEndedRaidNotice('raid-old', 'raid-old', 4, 4), true);
  assert.equal(shouldShowEndedRaidNotice('raid-old', 'raid-new', 4, 4), false);
  assert.equal(shouldShowEndedRaidNotice('raid-old', null, 4, 5), false);
});

test('discard delayed status polls after a newer status render', () => {
  const applied = [];
  assert.equal(applyStatusIfUnchanged(4, 5, { state: 'reconciling' }, (status) => applied.push(status)), false);
  assert.deepEqual(applied, []);
  assert.equal(applyStatusIfUnchanged(5, 5, { state: 'idle' }, (status) => applied.push(status)), true);
  assert.deepEqual(applied, [{ state: 'idle' }]);
});

test('keeps the visible search status stable while internal work changes', () => {
  const expected = {
    title: 'Söker i bakgrunden',
    text: 'Du står i kö samtidigt som nya lobbyer bevakas.',
    displayState: 'searching'
  };
  for (const state of ['starting', 'searching', 'joining', 'retrying']) {
    assert.deepEqual(searchStatusDisplay({ state, error: 'Upstream error', directScanDisabled: true }), expected, state);
  }
});

test('browser reset suspends resources before the request and deduplicates clicks', async () => {
  const order = [];
  let resolveRequest;
  const controller = createBrowserResetController({
    suspend() { order.push('suspend'); },
    requestReset() { order.push('request'); return new Promise((resolve) => { resolveRequest = resolve; }); },
    resume() { order.push('resume'); },
    clearLocalData() { order.push('clear'); },
    reload() { order.push('reload'); }
  });

  const first = controller.run();
  const second = controller.run();
  assert.equal(first, second);
  assert.deepEqual(order, ['suspend', 'request']);
  resolveRequest();
  await first;
  assert.deepEqual(order, ['suspend', 'request', 'clear', 'reload']);
});

test('failed browser reset resumes resources and retains local data', async () => {
  const order = [];
  const failure = Object.assign(new Error('conflict'), { status: 409 });
  const controller = createBrowserResetController({
    suspend() { order.push('suspend'); },
    async requestReset() { order.push('request'); throw failure; },
    resume() { order.push('resume'); },
    clearLocalData() { order.push('clear'); },
    reload() { order.push('reload'); }
  });

  await assert.rejects(() => controller.run(), (error) => error === failure);
  assert.deepEqual(order, ['suspend', 'request', 'resume']);
});
