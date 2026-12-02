function readableName(name) {
  return String(name || '').replace(/\s*\(/g, ' (');
}

function optionalCP(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function enrichRaids(raids = []) {
  return raids.map((raid) => {
    return {
      ...raid,
      display_name: readableName(raid.displayName || raid.display_name || raid.rpl_pokemon || 'Unknown boss'),
      image: raid.image || ''
    };
  });
}

export function groupRaidBosses(raids = []) {
  const groups = new Map();
  for (const raid of raids) {
    const key = `${raid.rpl_rank || ''}\u0000${raid.rpl_pokemon || ''}`;
    const existing = groups.get(key);
    if (existing) {
      existing.activeRaids += 1;
      continue;
    }
    groups.set(key, {
      id: key,
      rank: String(raid.rpl_rank || ''),
      pokemon: [raid.rpl_pokemon],
      displayName: raid.display_name || raid.rpl_pokemon,
      image: raid.image || '',
      activeRaids: 1
    });
  }
  return [...groups.values()].sort((a, b) => Number(b.rank) - Number(a.rank) || a.displayName.localeCompare(b.displayName));
}

export function buildRaidBossCatalog(currentBosses = []) {
  const bosses = new Map();
  for (const current of currentBosses) {
    const rank = String(current.rank || '');
    const pokemon = String(current.pokemon || '');
    if (!rank || !pokemon) continue;
    const key = `${rank}\u0000${pokemon}`;
    if (bosses.has(key)) continue;
    bosses.set(key, {
      id: key,
      rank,
      pokemon: [pokemon],
      displayName: readableName(current.displayName || pokemon),
      image: current.image || '',
      shadow: pokemon.startsWith('シャドウ'),
      shinyAvailable: current.shinyAvailable === true,
      maxCP20: optionalCP(current.maxCP20),
      maxCP25: optionalCP(current.maxCP25),
      waitingCount: Math.max(0, Number.parseInt(current.waitingCount, 10) || 0)
    });
  }
  return [...bosses.values()].sort((a, b) => Number(b.rank) - Number(a.rank) || a.displayName.localeCompare(b.displayName));
}
