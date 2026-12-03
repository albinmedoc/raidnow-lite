import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutoJoinWorker } from './core/autojoin-worker.js';
import { HostedLobbyController } from './core/hosted-lobby-controller.js';
import { CliCommandError } from './adapters/cli-process-runner.js';
import { normalizeSearchSelection } from './core/search-selection.js';
import { normalizeProfile, validateProfile } from './core/validation.js';
import { buildRaidBossCatalog, enrichRaids, groupRaidBosses } from './core/raid-catalog.js';
import { canonicalizePushSubscription, MAX_PUSH_SUBSCRIPTIONS, pushSubscriptionId } from './core/web-push.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const DEFAULT_MUTATION_LIMIT = 30;
const DEFAULT_MUTATION_WINDOW_MS = 60_000;
const DEFAULT_SSE_HEARTBEAT_MS = 15_000;
const MUTATION_ROUTES = new Set([
  'POST /api/login', 'POST /api/session/import', 'PUT /api/profile',
  'POST /api/autojoin/start', 'POST /api/autojoin/stop',
  'POST /api/autojoin/abandon',
  'POST /api/hosted-lobby', 'POST /api/hosted-lobby/start',
  'POST /api/hosted-lobby/reopen', 'POST /api/hosted-lobby/kick',
  'POST /api/hosted-lobby/close', 'POST /api/hosted-lobby/abandon',
  'POST /api/active-raid/ready', 'POST /api/active-raid/leave', 'POST /api/session/reset',
  'POST /api/push/subscriptions', 'DELETE /api/push/subscriptions'
]);
const STATEFUL_API_METHODS = new Map([
  ['/api/profile', new Set(['GET', 'PUT'])],
  ['/api/profile/history', new Set(['GET'])],
  ['/api/profile/blocks', new Set(['GET'])],
  ['/api/login', new Set(['POST'])],
  ['/api/session/import', new Set(['POST'])],
  ['/api/config', new Set(['GET'])],
  ['/api/raids', new Set(['GET'])],
  ['/api/autojoin/status', new Set(['GET'])],
  ['/api/active-raid', new Set(['GET'])],
  ['/api/autojoin/start', new Set(['POST'])],
  ['/api/autojoin/stop', new Set(['POST'])],
  ['/api/autojoin/abandon', new Set(['POST'])],
  ['/api/hosted-lobby', new Set(['GET', 'POST'])],
  ['/api/hosted-lobby/start', new Set(['POST'])],
  ['/api/hosted-lobby/reopen', new Set(['POST'])],
  ['/api/hosted-lobby/kick', new Set(['POST'])],
  ['/api/hosted-lobby/close', new Set(['POST'])],
  ['/api/hosted-lobby/abandon', new Set(['POST'])],
  ['/api/active-raid/ready', new Set(['POST'])],
  ['/api/active-raid/leave', new Set(['POST'])],
  ['/api/session/reset', new Set(['POST'])],
  ['/api/push/subscriptions', new Set(['POST', 'DELETE'])],
  ['/api/events', new Set(['GET'])]
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

function publicProfileHistory(entries) {
  if (!Array.isArray(entries)) throw new TypeError('Invalid profile history.');
  return entries.map((entry) => ({
    displayTime: entry?.displayTime,
    pokemonId: entry?.pokemonId,
    pokemonName: entry?.pokemonName,
    imageUrl: entry?.imageUrl,
    trainerName: entry?.trainerName,
    level: entry?.level,
    country: entry?.country,
    rating: entry?.rating
  }));
}

function publicBlocks(entries) {
  if (!Array.isArray(entries)) throw new TypeError('Invalid blocked trainers.');
  return entries.map((entry) => ({ trainerName: entry?.trainerName }));
}

async function readJson(request, maxBodyBytes) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBodyBytes) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

const HOST_RAID_SPAN_SECONDS = 45 * 60;
const HOST_TIME_REMAINING_SECONDS = new Map([
  ['under-five', 4 * 60 + 59],
  // Raid NOW's own host UI encodes the upper bucket as exactly 05:00; mirror that wire behavior.
  ['at-least-five', 5 * 60]
]);

function hostedStartDate(timeRemaining, nowMs) {
  const remainingSeconds = HOST_TIME_REMAINING_SECONDS.get(timeRemaining);
  if (remainingSeconds === undefined) return '';
  const startedAt = new Date(nowMs - (HOST_RAID_SPAN_SECONDS - remainingSeconds) * 1000);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(startedAt).map(({ type, value }) => [type, value]));
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function normalizeHostedLobbyInput(input, bosses, nowMs) {
  const profile = normalizeProfile(input.profile ?? {});
  const profileErrors = validateProfile(profile);
  if (Object.keys(profileErrors).length) throw new HttpError(400, 'Complete your profile first.');
  const timeRemaining = String(input.timeRemaining ?? '');
  const boss = bosses.find((entry) => entry?.pokemon === String(input.pokemonId ?? ''));
  const remainingSeconds = HOST_TIME_REMAINING_SECONDS.get(timeRemaining);
  const template = {
    timeRemaining,
    pokemonId: String(input.pokemonId ?? ''),
    currentWeather: String(input.currentWeather ?? ''),
    gymColor: String(input.gymColor ?? ''),
    passType: String(input.passType ?? ''),
    maxUsers: Number(input.maxUsers),
    weatherBoosted: input.weatherBoosted,
    guestLevel: Number(input.guestLevel),
    guestRating: String(input.guestRating ?? ''),
    private: input.private,
    invitationOnly: input.invitationOnly,
    hot: input.hot,
    megaPokemonEntry: input.megaPokemonEntry
  };
  const value = {
    startDate: hostedStartDate(timeRemaining, nowMs),
    endsAt: Number.isFinite(remainingSeconds) ? new Date(nowMs + remainingSeconds * 1_000).toISOString() : '',
    pokemonId: template.pokemonId,
    pokemonName: String(boss?.displayName || input.pokemonId || '').slice(0, 256),
    currentWeather: template.currentWeather,
    gymColor: template.gymColor,
    passType: template.passType,
    maxUsers: template.maxUsers,
    weatherBoosted: template.weatherBoosted,
    guestLevel: template.guestLevel,
    guestRating: template.guestRating,
    private: template.private,
    invitationOnly: template.invitationOnly,
    hot: template.hot,
    megaPokemonEntry: template.megaPokemonEntry
  };
  const weather = new Set(['unknown', 'sunny', 'clear-night', 'partly-cloudy', 'partly-cloudy-night', 'cloudy', 'rain', 'snow', 'windy', 'fog']);
  const colors = new Set(['neutral', 'valor', 'mystic', 'instinct']);
  const passTypes = new Set(['remote', 'local']);
  const ratings = new Set(['all', '0', '1', '2', '3', '4', '5']);
  const booleans = ['weatherBoosted', 'private', 'invitationOnly', 'hot', 'megaPokemonEntry'];
  const valid = HOST_TIME_REMAINING_SECONDS.has(timeRemaining)
    && isValidHostedStartDate(value.startDate)
    && value.pokemonId.length > 0 && value.pokemonId.length <= 256
    && bosses.some((boss) => boss?.pokemon === value.pokemonId)
    && weather.has(value.currentWeather) && colors.has(value.gymColor) && passTypes.has(value.passType)
    && Number.isInteger(value.maxUsers) && value.maxUsers >= 1 && value.maxUsers <= 10
    && !(value.passType === 'remote' && value.maxUsers === 10)
    && [5, 40, 50, 60, 70].includes(value.guestLevel) && ratings.has(value.guestRating)
    && booleans.every((key) => typeof value[key] === 'boolean');
  if (!valid) throw new HttpError(400, 'Invalid hosted lobby settings.');
  return { profile, input: value, template };
}

function isValidHostedStartDate(value) {
  const match = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
  return !Number.isNaN(date.getTime())
    && date.getUTCFullYear() === year
    && date.getUTCMonth() + 1 === month
    && date.getUTCDate() === day
    && date.getUTCHours() === hour
    && date.getUTCMinutes() === minute
    && date.getUTCSeconds() === second;
}

export function createApp({ adapter, store, sessionManager = null, pushNotifier = null, pollIntervalMs = 15_000, scanIntervalMs = 1_000, publicDir, mode = 'demo', liveWrites = false, anonymousOnly = false, logger = console, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, mutationLimit = DEFAULT_MUTATION_LIMIT, mutationWindowMs = DEFAULT_MUTATION_WINDOW_MS, sseHeartbeatMs = DEFAULT_SSE_HEARTBEAT_MS, now = Date.now }) {
  const defaultWorker = sessionManager ? null : new AutoJoinWorker({
    adapter,
    pollIntervalMs,
    scanIntervalMs,
    persist: (snapshot) => store.update({ autoJoin: snapshot })
  });
  const defaultHostedLobby = sessionManager ? null : new HostedLobbyController({
    adapter,
    now,
    persist: (snapshot) => store.update({ hostedLobby: snapshot })
  });
  const defaultClients = new Set();
  const defaultContext = { adapter, store, worker: defaultWorker, hostedLobby: defaultHostedLobby, clients: defaultClients, restoreError: null };
  const mutationBuckets = new WeakMap();
  const workflowStartGates = new WeakMap();
  const publicPath = publicDir instanceof URL ? fileURLToPath(publicDir) : publicDir;

  function publish(clients, event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) client.write(payload);
  }

  async function withWorkflowStartGate(context, operation) {
    const previous = workflowStartGates.get(context) ?? Promise.resolve();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    workflowStartGates.set(context, previous.catch(() => {}).then(() => held));
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
    }
  }

  if (defaultWorker) {
    defaultWorker.on('state', (state) => {
      publish(defaultClients, 'status', state);
    });
    defaultWorker.on('matched', (raid) => publish(defaultClients, 'matched', raid));
    defaultWorker.on('workerError', () => {
      try {
        logger?.error?.('Auto Join worker failed.', { code: 'WORKER_FAILED' });
      } catch {
        // Logging must not turn a contained worker failure into a process failure.
      }
    });
  }

  const pushConfig = pushNotifier?.publicConfig?.() ?? { enabled: false, publicKey: null };
  const ready = sessionManager
    ? sessionManager.ready()
    : Promise.all([defaultWorker.restore(store.get().autoJoin), defaultHostedLobby.restore(store.get().hostedLobby)]);

  const server = http.createServer(async (request, response) => {
    let context;
    let releaseContext = false;
    try {
      const url = new URL(request.url, 'http://localhost');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
      response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), accelerometer=(), gyroscope=(), magnetometer=()');
      if (url.pathname.startsWith('/api/')) response.setHeader('Cache-Control', 'no-store');
      await ready;

      if (request.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(response, 200, { ok: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/push/config') {
        return sendJson(response, 200, pushConfig);
      }

      if (request.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const requested = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
        const safe = normalize(requested).replace(/^(\.\.[/\\])+/, '');
        const filePath = join(publicPath, safe);
        try {
          const content = await readFile(filePath);
          const headers = { 'content-type': MIME[extname(filePath)] || 'application/octet-stream' };
          if (url.pathname === '/service-worker.js') headers['cache-control'] = 'no-cache';
          response.writeHead(200, headers);
          response.end(content);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          if (extname(url.pathname)) return sendJson(response, 404, { message: 'Not found.' });
          const content = await readFile(join(publicPath, 'index.html'));
          response.writeHead(200, { 'content-type': MIME['.html'] });
          response.end(content);
        }
        return;
      }

      if (!url.pathname.startsWith('/api/')) return sendJson(response, 404, { message: 'Not found.' });
      if (url.pathname === '/api/health') {
        response.setHeader('Allow', 'GET');
        return sendJson(response, 405, { message: 'Method not allowed.' });
      }
      if (url.pathname === '/api/push/config') {
        response.setHeader('Allow', 'GET');
        return sendJson(response, 405, { message: 'Method not allowed.' });
      }
      const allowedMethods = STATEFUL_API_METHODS.get(url.pathname);
      if (!allowedMethods) return sendJson(response, 404, { message: 'Not found.' });
      if (!allowedMethods.has(request.method)) {
        response.setHeader('Allow', [...allowedMethods].join(', '));
        return sendJson(response, 405, { message: 'Method not allowed.' });
      }
      if (anonymousOnly && request.method === 'POST' && ['/api/login', '/api/session/import'].includes(url.pathname)) {
        return sendJson(response, 404, { message: 'Not found.' });
      }

      context = sessionManager
        ? await sessionManager.resolve(request, response, { lease: true })
        : defaultContext;
      releaseContext = Boolean(sessionManager);
      const { adapter: activeAdapter, store: activeStore, worker, hostedLobby, clients, restoreError } = context;
      const restoreLocked = Boolean(restoreError);
      const restoreFailure = { state: 'error', error: 'Auto Join restore failed; saved work remains locked for retry.' };
      if (MUTATION_ROUTES.has(`${request.method} ${url.pathname}`)) {
        const timestamp = now();
        const bucket = mutationBuckets.get(context) ?? [];
        while (bucket.length && bucket[0] <= timestamp - mutationWindowMs) bucket.shift();
        if (bucket.length >= mutationLimit) return sendJson(response, 429, { message: 'Too many session mutations.' });
        bucket.push(timestamp);
        mutationBuckets.set(context, bucket);
      }

      if (request.method === 'GET' && url.pathname === '/api/profile') {
        const profile = activeStore.get().profile ?? {};
        if (sessionManager && Object.keys(profile).length) await activeStore.update({ profile: {} });
        return sendJson(response, 200, profile);
      }
      if (request.method === 'GET' && url.pathname === '/api/profile/history') {
        if (!activeAdapter.listJoinedHistory || !activeAdapter.listKickedHistory) {
          return sendJson(response, 501, { message: 'Profile history is unavailable in this mode.' });
        }
        const [joined, kicked] = await Promise.all([
          activeAdapter.listJoinedHistory(),
          activeAdapter.listKickedHistory()
        ]);
        return sendJson(response, 200, {
          joined: publicProfileHistory(joined),
          kicked: publicProfileHistory(kicked)
        });
      }
      if (request.method === 'GET' && url.pathname === '/api/profile/blocks') {
        if (!activeAdapter.listBlocks) {
          return sendJson(response, 501, { message: 'Blocked trainers are unavailable in this mode.' });
        }
        return sendJson(response, 200, { blocks: publicBlocks(await activeAdapter.listBlocks()) });
      }
      if (request.method === 'POST' && url.pathname === '/api/login') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        const credentials = await readJson(request, maxBodyBytes);
        if (!credentials.email || !credentials.password) return sendJson(response, 400, { message: 'Email and password are required.' });
        if (!activeAdapter.login) return sendJson(response, 400, { message: 'Login is unavailable in this mode.' });
        const result = await activeAdapter.login({ email: credentials.email, password: credentials.password });
        if (result?.status !== 'success' || !result.token) return sendJson(response, 401, { message: result?.text || 'Raid NOW login failed.' });
        const current = activeStore.get().profile ?? {};
        const profile = normalizeProfile({
          trainerName: result.rplu_tid || current.trainerName,
          trainerCode: result.rplu_code || current.trainerCode,
          level: result.rplu_level || current.level,
          countryCode: result.rplu_country_code || current.countryCode || 'world'
        });
        await activeStore.update(sessionManager
          ? { account: { token: result.token, email: credentials.email } }
          : { profile, account: { token: result.token, email: credentials.email } });
        return sendJson(response, 200, { profile });
      }
      if (request.method === 'POST' && url.pathname === '/api/session/import') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        const input = await readJson(request, maxBodyBytes);
        const token = String(input.token || '').trim();
        if (!token) return sendJson(response, 400, { message: 'A Raid NOW session token is required.' });
        if (!activeAdapter.setToken) return sendJson(response, 400, { message: 'Session import is unavailable in this mode.' });
        activeAdapter.setToken(token);
        await activeStore.update({ account: { token, type: 'anonymous' } });
        return sendJson(response, 200, { connected: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/config') {
        return sendJson(response, 200, { mode, liveWrites, anonymousOnly, pollIntervalMs, loggedIn: activeAdapter.hasToken ? activeAdapter.hasToken() : true });
      }
      if (request.method === 'PUT' && url.pathname === '/api/profile') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        const profile = normalizeProfile(await readJson(request, maxBodyBytes));
        const errors = validateProfile(profile);
        if (Object.keys(errors).length) return sendJson(response, 400, { errors });
        if (activeAdapter.updateProfile) await activeAdapter.updateProfile(profile);
        if (!sessionManager) await activeStore.update({ profile });
        return sendJson(response, 200, profile);
      }
      if (request.method === 'GET' && url.pathname === '/api/raids') {
        if (activeAdapter.listCurrentRaidBosses) {
          let bosses = buildRaidBossCatalog(await activeAdapter.listCurrentRaidBosses());
          const rank = String(url.searchParams.get('rank') || '0');
          if (rank !== '0') bosses = bosses.filter((boss) => boss.rank === rank);
          return sendJson(response, 200, { raids: [], bosses, fetchedAt: new Date().toISOString() });
        }
        const raids = enrichRaids(await activeAdapter.listRaids({
          page: Number(url.searchParams.get('page') || 1),
          rank: url.searchParams.get('rank') || 0
        }));
        return sendJson(response, 200, { raids, bosses: groupRaidBosses(raids), fetchedAt: new Date().toISOString() });
      }
      if (request.method === 'GET' && url.pathname === '/api/hosted-lobby') {
        return sendJson(response, 200, await hostedLobby.refresh());
      }
      if (request.method === 'POST' && url.pathname === '/api/hosted-lobby') {
        return await withWorkflowStartGate(context, async () => {
          if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
          if (!['idle', 'stopped', 'error'].includes(worker.status().state)) return sendJson(response, 409, { message: 'Stop Auto Join before hosting a lobby.' });
          if (!activeAdapter.listCurrentRaidBosses) return sendJson(response, 501, { message: 'Hosted lobbies are unavailable in this mode.' });
          const body = await readJson(request, maxBodyBytes);
          const normalized = normalizeHostedLobbyInput(body, await activeAdapter.listCurrentRaidBosses(), now());
          if (!['idle', 'stopped', 'error'].includes(worker.status().state)) return sendJson(response, 409, { message: 'Stop Auto Join before hosting a lobby.' });
          const status = await hostedLobby.create(normalized);
          return sendJson(response, status.state === 'active' ? 201 : 202, status);
        });
      }
      if (request.method === 'POST' && url.pathname === '/api/hosted-lobby/reopen') {
        return await withWorkflowStartGate(context, async () => {
          if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
          if (!['idle', 'stopped', 'error'].includes(worker.status().state)) return sendJson(response, 409, { message: 'Stop Auto Join before reopening a lobby.' });
          if (!activeAdapter.listCurrentRaidBosses) return sendJson(response, 501, { message: 'Hosted lobbies are unavailable in this mode.' });
          const body = await readJson(request, maxBodyBytes);
          if (!body || typeof body !== 'object' || Array.isArray(body)
            || Object.keys(body).some((key) => key !== 'profile')) {
            return sendJson(response, 400, { message: 'Only profile may be supplied when reopening a lobby.' });
          }
          if (!['idle', 'stopped', 'error'].includes(worker.status().state)) return sendJson(response, 409, { message: 'Stop Auto Join before reopening a lobby.' });
          const status = await hostedLobby.reopen({
            prepare: async (savedTemplate) => {
              const bosses = await activeAdapter.listCurrentRaidBosses();
              const capturedNow = now();
              return normalizeHostedLobbyInput({ profile: body.profile, ...savedTemplate }, bosses, capturedNow);
            }
          });
          return sendJson(response, status.state === 'active' && !status.uncertainOperation ? 201 : 202, status);
        });
      }
      if (request.method === 'POST' && url.pathname === '/api/hosted-lobby/start') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        return sendJson(response, 200, await hostedLobby.start());
      }
      if (request.method === 'POST' && url.pathname === '/api/hosted-lobby/kick') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        const body = await readJson(request, maxBodyBytes);
        return sendJson(response, 200, await hostedLobby.kick(String(body.guestId ?? '')));
      }
      if (request.method === 'POST' && url.pathname === '/api/hosted-lobby/close') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        return sendJson(response, 200, await hostedLobby.close());
      }
      if (request.method === 'POST' && url.pathname === '/api/hosted-lobby/abandon') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        return sendJson(response, 200, await hostedLobby.abandon());
      }
      if (request.method === 'GET' && url.pathname === '/api/autojoin/status') {
        return sendJson(response, 200, restoreLocked ? restoreFailure : worker.status());
      }
      if (request.method === 'GET' && url.pathname === '/api/active-raid') {
        const status = worker.status();
        if (status.state !== 'matched' || !status.raid?.rpl_id) return sendJson(response, 404, { message: 'There is no active raid.' });
        if (!activeAdapter.listRaidPlayers) return sendJson(response, 501, { message: 'Player details are unavailable in this mode.' });
        const raidId = status.raid.rpl_id;
        const [detailsResult, exactResult] = await Promise.allSettled([
          activeAdapter.listRaidPlayers(raidId),
          activeAdapter.findRaid ? activeAdapter.findRaid(raidId) : undefined
        ]);
        const details = detailsResult.status === 'fulfilled' ? detailsResult.value : null;
        const exactRaid = exactResult.status === 'fulfilled' ? exactResult.value : null;
        const exactRaidMissing = Boolean(activeAdapter.findRaid) && exactResult.status === 'fulfilled' && exactRaid === null;
        const trainerMissingFromPopulatedRaid = Array.isArray(details?.players)
          && details.players.length > 0
          && !details.players.some((player) => player?.isMe === true);
        if (details?.raidDeleted === true || (detailsResult.status === 'rejected' && exactRaidMissing) || trainerMissingFromPopulatedRaid) {
          await worker.matchedRaidEnded(raidId);
          return sendJson(response, 410, {
            code: 'RAID_ENDED',
            message: trainerMissingFromPopulatedRaid
              ? 'Du är inte längre med i raiden. Sökningen återupptas.'
              : 'Raiden har avslutats. Sökningen återupptas.'
          });
        }
        if (detailsResult.status === 'rejected') throw detailsResult.reason;
        const raid = exactRaid || status.raid;
        return sendJson(response, 200, { raid: enrichRaids([raid])[0], ...details, fetchedAt: new Date().toISOString() });
      }
      if (request.method === 'POST' && url.pathname === '/api/autojoin/start') {
        return await withWorkflowStartGate(context, async () => {
          if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
          if (hostedLobby.hasObligation()) return sendJson(response, 409, { message: 'Close or resolve the hosted lobby before starting Auto Join.' });
          if (!['idle', 'stopped', 'error'].includes(worker.status().state)) return sendJson(response, 409, { message: 'An Auto Join search is already active.' });
          const input = await readJson(request, maxBodyBytes);
          const profile = sessionManager
            ? normalizeProfile(input.profile ?? {})
            : activeStore.get().profile ?? {};
          const errors = validateProfile(profile);
          if (Object.keys(errors).length) return sendJson(response, 400, { message: 'Complete your profile first.', errors });
          const selection = normalizeSearchSelection(input);
          if (hostedLobby.hasObligation()) return sendJson(response, 409, { message: 'Close or resolve the hosted lobby before starting Auto Join.' });
          const status = await worker.start({ profile, selection });
          return sendJson(response, 200, status);
        });
      }
      if (request.method === 'POST' && url.pathname === '/api/autojoin/stop') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        return sendJson(response, 200, await worker.stop());
      }
      if (request.method === 'POST' && url.pathname === '/api/autojoin/abandon') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        return sendJson(response, 200, await worker.abandonLocal());
      }
      if (request.method === 'POST' && url.pathname === '/api/active-raid/ready') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        const status = worker.status();
        if (status.state !== 'matched' || !status.raid?.rpl_id) return sendJson(response, 404, { message: 'There is no active raid.' });
        if (!activeAdapter.markRaidReady) return sendJson(response, 501, { message: 'Ready reporting is unavailable in this mode.' });
        try {
          await activeAdapter.markRaidReady(status.raid.rpl_id);
          return sendJson(response, 200, { ready: true });
        } catch (error) {
          if (!(error instanceof CliCommandError) || error.exitCode !== 9) throw error;
          try {
            const details = await activeAdapter.listRaidPlayers(status.raid.rpl_id);
            const me = details.players?.find((player) => player.isMe);
            if (me?.ready === true) return sendJson(response, 200, { ready: true, reconciled: true });
            if (me?.ready === false) {
              return sendJson(response, 409, {
                code: 'READY_NOT_CONFIRMED',
                retryAllowed: true,
                message: 'Redo-anropet kunde inte bekräftas och spelarlistan visar att du inte är redo.'
              });
            }
          } catch {
            // Preserve the unknown write outcome below when reconciliation cannot be read safely.
          }
          return sendJson(response, 409, {
            code: 'READY_OUTCOME_UNKNOWN',
            retryAllowed: false,
            message: 'Resultatet av Redo-anropet är osäkert. Knappen förblir avstängd tills sidan kan bekräfta din status.'
          });
        }
      }
      if (request.method === 'POST' && url.pathname === '/api/active-raid/leave') {
        if (restoreLocked) return sendJson(response, 409, { message: restoreFailure.error });
        return sendJson(response, 200, await worker.leaveRaid());
      }
      if (request.method === 'POST' && url.pathname === '/api/session/reset') {
        if (!sessionManager) return sendJson(response, 400, { message: 'Session reset is unavailable in this mode.' });
        sessionManager.release(context);
        releaseContext = false;
        await sessionManager.reset(request, response, context);
        return sendJson(response, 200, { reset: true });
      }
      if (url.pathname === '/api/push/subscriptions') {
        if (!pushConfig.enabled || !pushNotifier?.enabled) return sendJson(response, 503, { message: 'Push notifications are not configured.' });
        if (request.method === 'POST') {
          let subscription;
          try {
            const input = await readJson(request, Math.min(maxBodyBytes, 16_384));
            subscription = pushNotifier?.canonicalizeSubscription
              ? pushNotifier.canonicalizeSubscription(input)
              : canonicalizePushSubscription(input);
          } catch (error) {
            if (error instanceof HttpError) throw error;
            return sendJson(response, 400, { message: error.message });
          }
          if (sessionManager?.addPushSubscription) {
            try {
              const result = await sessionManager.addPushSubscription(context, subscription);
              return sendJson(response, result.created ? 201 : 200, { subscribed: true, id: result.id });
            } catch (error) {
              if (error.code === 'PUSH_SUBSCRIPTION_CAPACITY') return sendJson(response, 409, { message: error.message });
              throw error;
            }
          }
          const current = activeStore.get().pushSubscriptions ?? [];
          const id = pushSubscriptionId(subscription.endpoint);
          const index = current.findIndex((entry) => entry.id === id);
          if (index === -1 && current.length >= MAX_PUSH_SUBSCRIPTIONS) return sendJson(response, 409, { message: 'Too many push subscriptions for this session.' });
          const next = current.slice();
          const record = { id, ...subscription };
          if (index === -1) next.push(record);
          else next[index] = record;
          await activeStore.update({ pushSubscriptions: next });
          return sendJson(response, index === -1 ? 201 : 200, { subscribed: true, id });
        }
        const input = await readJson(request, Math.min(maxBodyBytes, 4_096));
        const id = typeof input.id === 'string' && /^[a-f0-9]{32}$/.test(input.id)
          ? input.id
          : (typeof input.endpoint === 'string' ? pushSubscriptionId(input.endpoint) : null);
        if (!id) return sendJson(response, 400, { message: 'A valid subscription id or endpoint is required.' });
        if (sessionManager?.removePushSubscription) {
          try {
            return sendJson(response, 200, await sessionManager.removePushSubscription(context, id));
          } catch (error) {
            if (error.code === 'PUSH_SUBSCRIPTION_NOT_FOUND') return sendJson(response, 404, { message: error.message });
            throw error;
          }
        }
        const current = activeStore.get().pushSubscriptions ?? [];
        const next = current.filter((entry) => entry.id !== id);
        if (next.length === current.length) return sendJson(response, 404, { message: 'Push subscription not found.' });
        await activeStore.update({ pushSubscriptions: next });
        return sendJson(response, 200, { removed: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/events') {
        let release;
        try {
          release = sessionManager && typeof sessionManager.addSseClient === 'function'
            ? sessionManager.addSseClient(context, response)
            : (() => {
                if (clients.size >= 3) throw new HttpError(429, 'Too many open event streams.');
                clients.add(response);
                return () => clients.delete(response);
              })();
        } catch (error) {
          if (error.code === 'SESSION_RATE_LIMIT') throw new HttpError(429, error.message);
          throw error;
        }
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          connection: 'keep-alive'
        });
        let heartbeat;
        const close = () => {
          clearInterval(heartbeat);
          release();
        };
        try {
          response.write(`event: status\ndata: ${JSON.stringify(restoreLocked ? restoreFailure : worker.status())}\n\n`);
        } catch {
          close();
          return;
        }
        heartbeat = setInterval(() => {
          try {
            response.write(': heartbeat\n\n');
          } catch {
            close();
          }
        }, sseHeartbeatMs);
        heartbeat.unref?.();
        request.once('close', close);
        response.once('error', close);
        return;
      }

      return sendJson(response, 404, { message: 'Not found.' });
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const explicitStatus = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
        ? error.status
        : null;
      const status = explicitStatus || ({ SESSION_CAPACITY: 503, SESSION_CONFLICT: 409, SESSION_RATE_LIMIT: 429, SESSION_SHUTTING_DOWN: 503 }[error.code]) || 500;
      if (status === 500) {
        try { logger?.error?.('Unexpected request failure.', { code: 'INTERNAL_ERROR' }); } catch {}
        sendJson(response, 500, { message: 'Ett internt fel uppstod.' });
      } else {
        const body = { message: error.message || String(error) };
        if (typeof error.code === 'string') body.code = error.code;
        sendJson(response, status, body);
      }
    } finally {
      if (releaseContext) sessionManager.release?.(context);
    }
  });

  return { server, worker: sessionManager || defaultWorker, ready };
}
