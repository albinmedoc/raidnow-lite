const INVALID_HOST_SELECTION = Object.freeze({ selectedIds: [], boss: null, pokemonId: '' });
const MAX_POKEMON_ID_LENGTH = 256;

function usablePokemonId(pokemon) {
  const value = Array.isArray(pokemon)
    ? (pokemon.length === 1 ? pokemon[0] : null)
    : pokemon;
  if (typeof value !== 'string') return '';
  if (!value || value.length > MAX_POKEMON_ID_LENGTH || value !== value.trim()) return '';
  return value;
}

export function hostPokemonSelection(catalog = [], selectedIds = []) {
  const bosses = Array.isArray(catalog) ? catalog : [];
  const ids = Array.isArray(selectedIds) ? selectedIds : [];
  const currentIds = [...new Set(ids)].filter((id) => bosses.some((boss) => boss?.id === id));
  if (currentIds.length !== 1) return { ...INVALID_HOST_SELECTION };

  const selectedId = currentIds[0];
  const matches = bosses.filter((boss) => boss?.id === selectedId);
  if (matches.length !== 1) return { ...INVALID_HOST_SELECTION };

  const boss = matches[0];
  const pokemonId = usablePokemonId(boss.pokemon);
  if (!pokemonId) return { ...INVALID_HOST_SELECTION };

  return { selectedIds: [selectedId], boss, pokemonId };
}

export function hostCreateSubmitDisabled({
  catalog = [],
  selectedIds = [],
  createPending = false,
  workflowLocked = false,
  liveReadOnly = false
} = {}) {
  const selection = hostPokemonSelection(catalog, selectedIds);
  return !selection.boss || createPending || workflowLocked || liveReadOnly;
}
