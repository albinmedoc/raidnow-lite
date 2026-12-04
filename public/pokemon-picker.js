import { normalizeWaitingCount } from './selection-storage.js';

const NAME_COLLATOR = new Intl.Collator(['sv', 'en'], {
  sensitivity: 'base',
  numeric: true,
  ignorePunctuation: true
});

const SHADOW_ICON_URL = 'https://media.pokemongo-get.com/wp-content/themes/simplicity2-child/enraidimg/ic_shadow_2.png';
const SHINY_ICON_URL = 'https://pokemongo-get.com/wp-content/uploads/2019/02/shiny_icon.png';

function pokemonRankLabel(rank) {
  return ({ '4': 'Mega', '10': 'Dynamax', '11': 'Gigantamax' })[String(rank)] || `Tier ${rank || '?'}`;
}

function pokemonOptionDescription(boss, waitingCount) {
  const parts = [pokemonRankLabel(boss.rank)];
  if (boss.shadow === true) parts.push('Shadow');
  if (boss.shinyAvailable === true) parts.push('Shiny tillgänglig');
  if (Number.isInteger(boss.maxCP20) && boss.maxCP20 > 0) parts.push(`Hundo CP utan väderboost ${boss.maxCP20}`);
  if (Number.isInteger(boss.maxCP25) && boss.maxCP25 > 0) parts.push(`Hundo CP med väderboost ${boss.maxCP25}`);
  parts.push(`${waitingCount} ${waitingCount === 1 ? 'person' : 'personer'} i kö`);
  return parts.join(', ');
}

function createPokemonOption(document, boss, { selected, disabled, onActivate }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `pokemon-picker-option raid-card boss-card${selected ? ' selected' : ''}`;
  button.setAttribute('data-boss-id', boss.id);
  button.setAttribute('aria-pressed', String(selected));
  button.disabled = disabled;

  const top = document.createElement('div');
  top.className = 'raid-top';
  top.setAttribute('aria-hidden', 'true');
  const rank = pokemonRankLabel(boss.rank);
  if (['10', '11'].includes(String(boss.rank))) {
    const icon = document.createElement('img');
    icon.className = 'dynamax-icon';
    icon.src = '/icons/dynamax.svg';
    icon.alt = '';
    icon.title = rank;
    top.append(icon);
  } else {
    const tier = document.createElement('span');
    tier.className = 'tier';
    tier.textContent = rank;
    top.append(tier);
  }

  if (boss.shadow === true) {
    const shadow = document.createElement('img');
    shadow.className = 'shadow-icon';
    shadow.src = SHADOW_ICON_URL;
    shadow.alt = '';
    shadow.title = 'Shadow Pokémon';
    let usingFallback = false;
    shadow.addEventListener('error', () => {
      if (usingFallback) shadow.hidden = true;
      else {
        usingFallback = true;
        shadow.src = '/icons/shadow.svg';
      }
    });
    top.append(shadow);
  }

  if (boss.shinyAvailable === true) {
    const shiny = document.createElement('img');
    shiny.className = 'shiny-badge';
    shiny.src = SHINY_ICON_URL;
    shiny.alt = '';
    shiny.title = 'Shiny tillgänglig';
    shiny.addEventListener('error', () => { shiny.hidden = true; }, { once: true });
    top.append(shiny);
  }
  button.append(top);

  if (boss.image) {
    const image = document.createElement('img');
    image.className = 'boss-image';
    image.src = boss.image;
    image.alt = '';
    image.loading = 'lazy';
    button.append(image);
  }

  const title = document.createElement('h3');
  title.textContent = boss.displayName || 'Okänd boss';
  button.append(title);

  const cp = document.createElement('div');
  cp.className = 'boss-cp';
  cp.setAttribute('aria-hidden', 'true');
  if (Number.isInteger(boss.maxCP20) && boss.maxCP20 > 0) {
    const normal = document.createElement('span');
    normal.textContent = `CP ${boss.maxCP20}`;
    normal.title = `Hundo CP utan väderboost: ${boss.maxCP20}`;
    cp.append(normal);
  }
  if (Number.isInteger(boss.maxCP25) && boss.maxCP25 > 0) {
    const boosted = document.createElement('span');
    boosted.className = 'weather-boosted-cp';
    boosted.textContent = `☀ ${boss.maxCP25}`;
    boosted.title = `Hundo CP med väderboost: ${boss.maxCP25}`;
    cp.append(boosted);
  }
  if (cp.childElementCount) button.append(cp);

  const waitingCount = normalizeWaitingCount(boss.waitingCount);
  const meta = document.createElement('div');
  meta.className = 'meta queue-count';
  meta.setAttribute('aria-hidden', 'true');
  const person = document.createElement('span');
  person.className = 'queue-person';
  person.setAttribute('aria-hidden', 'true');
  const number = document.createElement('span');
  number.textContent = String(waitingCount);
  meta.append(person, number);
  const mark = document.createElement('span');
  mark.className = 'select-mark';
  mark.textContent = selected ? '✓' : '+';
  mark.setAttribute('aria-hidden', 'true');
  button.append(meta, mark);

  const description = document.createElement('span');
  description.className = 'visually-hidden pokemon-picker-description';
  description.setAttribute('style', 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0');
  description.textContent = pokemonOptionDescription(boss, waitingCount);
  button.append(description);
  button.addEventListener('click', onActivate);
  return button;
}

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
      normalizeWaitingCount(right.boss.waitingCount) - normalizeWaitingCount(left.boss.waitingCount) ||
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

export function createPokemonPicker({
  root,
  document = globalThis.document,
  catalog = [],
  selectedIds = [],
  selectionMode = 'multiple',
  filters = {},
  sort = 'popularity',
  disabled: initiallyDisabled = false,
  onSelectionChange = () => {},
  onOptionActivate = () => {}
} = {}) {
  let currentCatalog = [...catalog];
  const normalizeSelection = (ids) => {
    const reconciled = reconcilePokemonSelection(ids, currentCatalog);
    return selectionMode === 'single' ? reconciled.slice(0, 1) : reconciled;
  };
  let selected = normalizeSelection(selectedIds);
  let currentFilters = { query: '', rank: '0', ...filters };
  let currentSort = sort;
  let disabled = Boolean(initiallyDisabled);

  const sameValues = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);
  const sameFilters = (left, right) => {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...keys].every((key) => left[key] === right[key]);
  };

  function focusedOptionId() {
    const active = document.activeElement;
    return active && root.contains(active) && active.classList?.contains('pokemon-picker-option')
      ? active.getAttribute('data-boss-id')
      : null;
  }

  function focusOption(id) {
    if (id === null || id === undefined) return false;
    const option = [...root.querySelectorAll('button.pokemon-picker-option')]
      .find((button) => button.getAttribute('data-boss-id') === id);
    if (!option || option.disabled || option.hidden) return false;
    option.focus();
    return document.activeElement === option;
  }

  function render(focusId = focusedOptionId()) {
    const visibleBosses = sortPokemonBosses(
      filterPokemonBosses(currentCatalog, currentFilters),
      currentSort
    );
    if (!visibleBosses.length) {
      const empty = document.createElement('p');
      empty.className = 'pokemon-picker-empty';
      empty.textContent = currentCatalog.length
        ? 'Inga Pokémon matchar filtret.'
        : 'Inga Pokémon hittades.';
      root.replaceChildren(empty);
      return;
    }
    const buttons = visibleBosses.map((boss) => {
      return createPokemonOption(document, boss, {
        selected: selected.includes(boss.id),
        disabled,
        onActivate: () => {
          selected = togglePokemonSelection(selected, boss.id, selectionMode);
          render(boss.id);
          onSelectionChange([...selected]);
          onOptionActivate(boss.id, [...selected]);
        }
      });
    });
    root.replaceChildren(...buttons);
    focusOption(focusId);
  }

  render();
  return {
    render,
    focusOption,
    getSelectedIds: () => [...selected],
    setCatalog(nextCatalog = []) {
      const catalog = [...nextCatalog];
      if (sameValues(currentCatalog, catalog)) return [...selected];
      currentCatalog = catalog;
      selected = normalizeSelection(selected);
      render();
      return [...selected];
    },
    setSelectedIds(nextSelectedIds = []) {
      const nextSelected = normalizeSelection(nextSelectedIds);
      if (sameValues(selected, nextSelected)) return [...selected];
      selected = nextSelected;
      render();
      return [...selected];
    },
    setFilters(nextFilters = {}) {
      const filters = { ...currentFilters, ...nextFilters };
      if (sameFilters(currentFilters, filters)) return;
      currentFilters = filters;
      render();
    },
    setSort(nextSort) {
      if (currentSort === nextSort) return;
      currentSort = nextSort;
      render();
    },
    setDisabled(value) {
      const nextDisabled = Boolean(value);
      if (nextDisabled === disabled) return;
      disabled = nextDisabled;
      render();
    }
  };
}
