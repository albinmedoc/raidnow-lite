export const HOSTED_FRIEND_STORAGE_KEY = 'raidnow.hostedFriendMarks.v1';
export const MAX_HOSTED_FRIEND_PLAYER_IDS = 50;

const STORAGE_VERSION = 1;
const MAX_ID_LENGTH = 128;
const MAX_STORAGE_LENGTH = 8192;

function validId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_ID_LENGTH
    && value === value.trim()
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function normalizedRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.version !== STORAGE_VERSION || !validId(value.raidId) || !Array.isArray(value.playerIds)) return null;
  if (value.playerIds.length > MAX_HOSTED_FRIEND_PLAYER_IDS) return null;
  const playerIds = [];
  const seen = new Set();
  for (const playerId of value.playerIds) {
    if (!validId(playerId)) return null;
    if (!seen.has(playerId)) {
      seen.add(playerId);
      playerIds.push(playerId);
    }
  }
  return { version: STORAGE_VERSION, raidId: value.raidId, playerIds };
}

function readRecord(storage) {
  try {
    const raw = storage?.getItem?.(HOSTED_FRIEND_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_STORAGE_LENGTH) return null;
    return normalizedRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeRecord(storage, raidId, playerIds) {
  if (!validId(raidId)) return false;
  const record = normalizedRecord({ version: STORAGE_VERSION, raidId, playerIds: [...playerIds] });
  if (!record) return false;
  const serialized = JSON.stringify(record);
  if (serialized.length > MAX_STORAGE_LENGTH || typeof storage?.setItem !== 'function') return false;
  try {
    storage.setItem(HOSTED_FRIEND_STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

export function clearHostedFriendMarks(storage) {
  try { storage?.removeItem?.(HOSTED_FRIEND_STORAGE_KEY); } catch {}
}

export function readHostedFriendMarks(storage, raidId) {
  if (!validId(raidId)) return new Set();
  const record = readRecord(storage);
  return record?.raidId === raidId ? new Set(record.playerIds) : new Set();
}

export function toggleHostedFriendMark(storage, raidId, playerId) {
  const persistedMarks = readHostedFriendMarks(storage, raidId);
  if (!validId(raidId) || !validId(playerId)) return persistedMarks;
  const nextMarks = new Set(persistedMarks);
  if (nextMarks.has(playerId)) nextMarks.delete(playerId);
  else if (nextMarks.size < MAX_HOSTED_FRIEND_PLAYER_IDS) nextMarks.add(playerId);
  else return persistedMarks;
  return writeRecord(storage, raidId, nextMarks) ? nextMarks : persistedMarks;
}

export function reconcileHostedFriendMarks(storage, currentRaidId, status = {}) {
  if (status?.state === 'none') {
    clearHostedFriendMarks(storage);
    return { raidId: null, playerIds: [] };
  }

  const nextRaidId = validId(status?.raidId) ? status.raidId : null;
  const previousRaidId = validId(currentRaidId) ? currentRaidId : null;
  const storedRaidId = readRecord(storage)?.raidId || null;
  if (nextRaidId && ((previousRaidId && nextRaidId !== previousRaidId) || (storedRaidId && nextRaidId !== storedRaidId))) {
    clearHostedFriendMarks(storage);
  }
  const raidId = nextRaidId || previousRaidId;
  return { raidId, playerIds: raidId ? [...readHostedFriendMarks(storage, raidId)] : [] };
}

export function friendMarkPresentation(marked) {
  const active = marked === true;
  return {
    marked: active,
    ariaPressed: String(active),
    badgeText: active ? 'Vänförfrågan skickad' : 'Markera vänförfrågan'
  };
}
