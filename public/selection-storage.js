export const SELECTION_KEY = 'raidnow_selection_v1';
const VERSION = 1;
const LOCKED_WORKER_STATES = new Set(['starting', 'searching', 'retrying', 'joining', 'stopping', 'reconciling']);

function exactBossId(value) {
  return typeof value === 'string' && /^.+\u0000.+$/u.test(value);
}

function normalizeInteger(value, allowed, fallback = 0) {
  const number = Number(value);
  return Number.isInteger(number) && allowed(number) ? number : fallback;
}

export function normalizeWaitingCount(value) {
  if (typeof value !== 'number') return 0;
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function normalizeSelection(value) {
  if (!value || value.version !== VERSION || !Array.isArray(value.bossIds) || !value.bossIds.every(exactBossId)) return null;
  return {
    version: VERSION,
    bossIds: [...new Set(value.bossIds)],
    hostLevel: normalizeInteger(value.hostLevel, (number) => [0, 40, 50, 60, 70].includes(number)),
    hostRating: normalizeInteger(value.hostRating, (number) => number >= -1 && number <= 5, 3),
    hostCountry: normalizeInteger(value.hostCountry, (number) => [0, 1].includes(number)),
    weatherBoost: normalizeInteger(value.weatherBoost, (number) => [0, 1, 2].includes(number)),
    rankFilter: typeof value.rankFilter === 'string' ? value.rankFilter : '0',
    textFilter: typeof value.textFilter === 'string' ? value.textFilter.slice(0, 100) : ''
  };
}

export function loadLocalSelection(storage = localStorage) {
  try {
    return normalizeSelection(JSON.parse(storage.getItem(SELECTION_KEY) || 'null'));
  } catch {
    return null;
  }
}

export function saveLocalSelection(storage = localStorage, selection = {}) {
  const normalized = normalizeSelection({ version: VERSION, ...selection });
  if (!normalized) throw new TypeError('Selection contains an invalid boss identity.');
  storage.setItem(SELECTION_KEY, JSON.stringify(normalized));
  return normalized;
}

export function clearLocalSelection(storage = localStorage) {
  storage.removeItem(SELECTION_KEY);
}

export function filterBossCatalog(catalog = [], rank = '0', text = '') {
  const selectedRank = String(rank || '0');
  const query = String(text || '').trim().toLocaleLowerCase('en');
  return catalog.filter((boss) => {
    if (selectedRank !== '0' && String(boss.rank) !== selectedRank) return false;
    if (!query) return true;
    const searchable = [boss.displayName, ...(boss.pokemon || [])].join('\n').toLocaleLowerCase('en');
    return searchable.includes(query);
  });
}

export function catalogForWorkerView(catalog = [], selectedIds = new Set(), { active = false, rank = '0', text = '' } = {}) {
  if (active) return catalog.filter((boss) => selectedIds.has(boss.id));
  return filterBossCatalog(catalog, rank, text);
}

export function popularBosses(catalog = [], limit = 5) {
  return catalog
    .map((boss, index) => ({ boss, index }))
    .sort((left, right) => normalizeWaitingCount(right.boss.waitingCount) - normalizeWaitingCount(left.boss.waitingCount) || left.index - right.index)
    .slice(0, Math.max(0, limit))
    .map(({ boss }) => boss);
}

export function reconcileSelection(catalog = [], localSelection = null, serverSelection = null) {
  if (serverSelection && Array.isArray(serverSelection.ranks) && Array.isArray(serverSelection.pokemon)) {
    const bossByPair = new Map();
    for (const boss of catalog) {
      for (const pokemon of boss.pokemon || []) {
        bossByPair.set(`${String(boss.rank)}\u0000${String(pokemon)}`, boss);
      }
    }

    const selected = [];
    const missingServerPokemon = [];
    const serverSelectionLabels = [];
    const seenPairs = new Set();
    const seenBossIds = new Set();
    for (let index = 0; index < serverSelection.pokemon.length; index += 1) {
      const pokemon = String(serverSelection.pokemon[index]);
      const pairKey = `${String(serverSelection.ranks[index] ?? '')}\u0000${pokemon}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      const boss = bossByPair.get(pairKey);
      if (!boss) {
        missingServerPokemon.push(pokemon);
        serverSelectionLabels.push(pokemon);
      } else if (!seenBossIds.has(boss.id)) {
        seenBossIds.add(boss.id);
        selected.push(boss);
        serverSelectionLabels.push(boss.displayName);
      }
    }
    return {
      source: 'server',
      selected,
      staleIds: [],
      missingServerPokemon,
      serverSelectionLabels
    };
  }

  const bossById = new Map(catalog.map((boss) => [boss.id, boss]));
  const selected = [];
  const staleIds = [];
  for (const id of new Set(localSelection?.bossIds || [])) {
    const boss = bossById.get(id);
    if (boss) selected.push(boss);
    else staleIds.push(id);
  }
  return {
    source: 'local',
    selected,
    staleIds,
    missingServerPokemon: [],
    serverSelectionLabels: []
  };
}

export function nextStaleWarningCount(current = 0, reconciliation = null, { dismiss = false } = {}) {
  if (dismiss) return 0;
  return reconciliation?.staleIds?.length || current;
}

export function isWorkerLocked(workerState) {
  return LOCKED_WORKER_STATES.has(workerState);
}
