const NAME_COLLATOR = new Intl.Collator(['sv', 'en'], {
  sensitivity: 'base',
  numeric: true,
  ignorePunctuation: true
});

export function filterPokemonBosses(catalog = [], { query = '', rank = '0' } = {}) {
  const normalizedQuery = String(query || '').trim().toLocaleLowerCase('en');
  const normalizedRank = String(rank || '0');
  return catalog.filter((boss) => {
    if (normalizedRank !== '0' && String(boss.rank) !== normalizedRank) return false;
    if (!normalizedQuery) return true;
    return [boss.displayName, ...(Array.isArray(boss.pokemon) ? boss.pokemon : [])]
      .some((value) => String(value || '').toLocaleLowerCase('en').includes(normalizedQuery));
  });
}

export function sortPokemonBosses(catalog = [], sort = 'popularity') {
  const indexed = catalog.map((boss, index) => ({ boss, index }));
  if (sort === 'popularity') {
    indexed.sort((left, right) =>
      (Number(right.boss.waitingCount) || 0) - (Number(left.boss.waitingCount) || 0) ||
      left.index - right.index
    );
  } else if (sort === 'name-asc' || sort === 'name-desc') {
    const direction = sort === 'name-asc' ? 1 : -1;
    indexed.sort((left, right) =>
      direction * NAME_COLLATOR.compare(String(left.boss.displayName || ''), String(right.boss.displayName || '')) ||
      left.index - right.index
    );
  } else if (sort === 'rank') {
    indexed.sort((left, right) => {
      const leftRank = String(left.boss.rank ?? '');
      const rightRank = String(right.boss.rank ?? '');
      const leftNumber = Number(leftRank);
      const rightNumber = Number(rightRank);
      const leftNumeric = leftRank !== '' && Number.isFinite(leftNumber);
      const rightNumeric = rightRank !== '' && Number.isFinite(rightNumber);
      if (leftNumeric && rightNumeric) return rightNumber - leftNumber || left.index - right.index;
      if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
      return NAME_COLLATOR.compare(rightRank, leftRank) || left.index - right.index;
    });
  }
  return indexed.map(({ boss }) => boss);
}

export function togglePokemonSelection(selectedIds = [], id, mode = 'multiple') {
  const selected = [...new Set(Array.from(selectedIds))];
  if (mode === 'single') return selected.includes(id) ? [] : [id];
  if (selected.includes(id)) return selected.filter((selectedId) => selectedId !== id);
  return [...selected, id];
}

export function reconcilePokemonSelection(selectedIds = [], catalog = []) {
  const catalogIds = new Set(catalog.map((boss) => boss.id));
  return [...new Set(Array.from(selectedIds))].filter((id) => catalogIds.has(id));
}

export function preselectPopularPokemon(catalog = []) {
  const [popular] = sortPokemonBosses(catalog, 'popularity');
  return popular ? [popular.id] : [];
}
