import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPokemonPicker,
  filterPokemonBosses,
  preselectPopularPokemon,
  reconcilePokemonSelection,
  sortPokemonBosses,
  togglePokemonSelection
} from '../public/pokemon-picker.js';

class FakeEvent {
  constructor(type, { key = '' } = {}) {
    this.type = type;
    this.key = key;
    this.defaultPrevented = false;
  }

  preventDefault() { this.defaultPrevented = true; }
}

class FakeClassList {
  constructor(element) { this.element = element; }
  values() { return this.element.className.split(/\s+/).filter(Boolean); }
  contains(name) { return this.values().includes(name); }
  toggle(name, force) {
    const values = new Set(this.values());
    const enabled = force === undefined ? !values.has(name) : Boolean(force);
    if (enabled) values.add(name); else values.delete(name);
    this.element.className = [...values].join(' ');
    return enabled;
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = '';
    this.classList = new FakeClassList(this);
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.type = '';
    this.src = '';
    this.alt = '';
    this.title = '';
    this.loading = '';
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) {
    if (this.ownerDocument.activeElement && this.contains(this.ownerDocument.activeElement)) {
      this.ownerDocument.activeElement = null;
    }
    this.children = [...children];
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  dispatchEvent(event) {
    for (const listener of this.listeners.get(event.type) || []) listener.call(this, event);
    return !event.defaultPrevented;
  }
  focus() { if (!this.disabled) this.ownerDocument.activeElement = this; }
  click() { if (!this.disabled) this.dispatchEvent(new FakeEvent('click')); }
  press(key) {
    const event = new FakeEvent('keydown', { key });
    this.dispatchEvent(event);
    if (!event.defaultPrevented && (key === 'Enter' || key === ' ')) this.click();
  }
  matches(selector) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const match = selector.match(/^([\w-]+)(?:\.([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i);
    if (!match) return false;
    const [, tag, className, attribute, value] = match;
    if (this.tagName !== tag.toUpperCase()) return false;
    if (className && !this.classList.contains(className)) return false;
    if (attribute && !this.hasAttribute(attribute)) return false;
    return value === undefined || this.getAttribute(attribute) === value;
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  querySelectorAll(selector) {
    const matches = [];
    for (const child of this.children) {
      if (child.matches(selector)) matches.push(child);
      matches.push(...child.querySelectorAll(selector));
    }
    return matches;
  }
  contains(element) {
    return this === element || this.children.some((child) => child.contains(element));
  }
  get childElementCount() { return this.children.length; }
  get innerText() { return `${this.textContent}${this.children.map((child) => child.innerText).join('')}`; }
}

function createFakeDocument() {
  const document = { activeElement: null };
  document.createElement = (tagName) => new FakeElement(tagName, document);
  return document;
}

const fakeDocument = createFakeDocument();

function accessibleTextParts(element) {
  if (element.getAttribute('aria-hidden') === 'true') return [];
  const ownText = element.tagName === 'IMG' ? element.alt : element.textContent;
  return [ownText, ...element.children.flatMap(accessibleTextParts)].filter(Boolean);
}

const catalog = [
  { id: '5\u0000ザシアン', rank: '5', pokemon: ['ザシアン'], displayName: 'Zacian (Crowned Sword)', waitingCount: 8 },
  { id: '3\u0000ピカチュウ', rank: '3', pokemon: ['ピカチュウ'], displayName: 'Pikachu', waitingCount: 3 },
  { id: '1\u0000MrMime', rank: '1', pokemon: ['MrMime'], displayName: 'Mr. Mime', waitingCount: 3 }
];

test('multiple picker renders native buttons and reports a new ordered selection on click', () => {
  const root = fakeDocument.createElement('div');
  const originalSelection = ['5\u0000ザシアン'];
  const changes = [];
  createPokemonPicker({
    root,
    document: fakeDocument,
    catalog,
    selectedIds: originalSelection,
    selectionMode: 'multiple',
    onSelectionChange: (selectedIds) => changes.push(selectedIds)
  });

  const buttons = root.querySelectorAll('button.pokemon-picker-option');
  assert.equal(buttons.length, 3);
  assert.equal(buttons[0].type, 'button');
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
  buttons[1].click();
  assert.deepEqual(changes, [['5\u0000ザシアン', '3\u0000ピカチュウ']]);
  assert.notEqual(changes[0], originalSelection);
  assert.deepEqual(originalSelection, ['5\u0000ザシアン']);
});

test('single picker is independent and native Enter or Space activation changes selection exactly once', () => {
  const firstRoot = fakeDocument.createElement('div');
  const secondRoot = fakeDocument.createElement('div');
  const firstChanges = [];
  const secondChanges = [];
  createPokemonPicker({
    root: firstRoot, document: fakeDocument, catalog, selectionMode: 'single',
    selectedIds: [catalog[0].id], onSelectionChange: (ids) => firstChanges.push(ids)
  });
  createPokemonPicker({
    root: secondRoot, document: fakeDocument, catalog, selectionMode: 'multiple',
    onSelectionChange: (ids) => secondChanges.push(ids)
  });

  const firstButtons = firstRoot.querySelectorAll('button.pokemon-picker-option');
  firstButtons[1].press('Enter');
  assert.deepEqual(firstChanges, [[catalog[1].id]]);
  assert.equal(firstRoot.querySelectorAll('button.pokemon-picker-option')[1].getAttribute('aria-pressed'), 'true');
  firstRoot.querySelectorAll('button.pokemon-picker-option')[2].press(' ');
  assert.deepEqual(firstChanges, [[catalog[1].id], [catalog[2].id]]);
  assert.deepEqual(secondChanges, []);
  assert.equal(firstButtons[0].listeners.has('keydown'), false);
});

test('option activation reports the exact clicked ID after native selection handling', () => {
  const document = createFakeDocument();
  const root = document.createElement('div');
  const activations = [];
  createPokemonPicker({
    root,
    document,
    catalog,
    selectedIds: [catalog[0].id],
    onOptionActivate: (id, selectedIds) => activations.push([id, selectedIds])
  });

  root.querySelectorAll('button.pokemon-picker-option')[1].click();
  assert.deepEqual(activations, [[catalog[1].id, [catalog[0].id, catalog[1].id]]]);
});

test('native click, Enter and Space activation preserve focus on the replacement option', () => {
  for (const key of [null, 'Enter', ' ']) {
    const document = createFakeDocument();
    const root = document.createElement('div');
    createPokemonPicker({ root, document, catalog });

    const originalButton = root.querySelectorAll('button.pokemon-picker-option')[1];
    originalButton.focus();
    if (key === null) originalButton.click(); else originalButton.press(key);

    const replacementButton = root.querySelectorAll('button.pokemon-picker-option')[1];
    assert.notEqual(replacementButton, originalButton);
    assert.equal(document.activeElement, replacementButton, `focus after ${key === null ? 'click' : JSON.stringify(key)}`);
  }
});

test('single picker normalizes externally supplied selection to at most one catalog ID', () => {
  const root = fakeDocument.createElement('div');
  const picker = createPokemonPicker({
    root, document: fakeDocument, catalog, selectionMode: 'single',
    selectedIds: [catalog[1].id, catalog[0].id]
  });

  assert.deepEqual(picker.getSelectedIds(), [catalog[1].id]);
  picker.setSelectedIds([catalog[2].id, catalog[0].id]);
  assert.deepEqual(picker.getSelectedIds(), [catalog[2].id]);
  assert.equal(root.querySelectorAll('button[aria-pressed="true"]').length, 1);
});

test('disabled picker uses native disabled buttons and cannot change selection', () => {
  const root = fakeDocument.createElement('div');
  const changes = [];
  const picker = createPokemonPicker({
    root, document: fakeDocument, catalog, selectedIds: [catalog[0].id],
    onSelectionChange: (ids) => changes.push(ids)
  });

  picker.setDisabled(true);
  const button = root.querySelectorAll('button.pokemon-picker-option')[1];
  assert.equal(button.disabled, true);
  button.click();
  button.press('Enter');
  assert.deepEqual(changes, []);
  assert.deepEqual(picker.getSelectedIds(), [catalog[0].id]);
});

test('setting the existing disabled state does not replace focused options', () => {
  const document = createFakeDocument();
  const root = document.createElement('div');
  const picker = createPokemonPicker({ root, document, catalog });
  const button = root.querySelectorAll('button.pokemon-picker-option')[1];
  button.focus();

  picker.setDisabled(false);

  assert.equal(root.querySelectorAll('button.pokemon-picker-option')[1], button);
  assert.equal(document.activeElement, button);
});

test('unchanged controller setters preserve the exact focused option node', () => {
  const document = createFakeDocument();
  const root = document.createElement('div');
  const picker = createPokemonPicker({
    root,
    document,
    catalog,
    selectedIds: [catalog[0].id],
    filters: { query: '', rank: '0' },
    sort: 'popularity'
  });
  const button = root.querySelectorAll('button.pokemon-picker-option')[1];
  button.focus();

  assert.deepEqual(picker.setCatalog([...catalog]), [catalog[0].id]);
  assert.deepEqual(picker.setSelectedIds([catalog[0].id]), [catalog[0].id]);
  picker.setFilters({ query: '', rank: '0' });
  picker.setSort('popularity');
  picker.setDisabled(false);

  assert.equal(root.querySelectorAll('button.pokemon-picker-option')[1], button);
  assert.equal(document.activeElement, button);
});

test('changed catalog rerender restores focus to the enabled visible option with the same exact ID', () => {
  const document = createFakeDocument();
  const root = document.createElement('div');
  const picker = createPokemonPicker({ root, document, catalog, sort: 'name-asc' });
  const original = root.querySelectorAll('button.pokemon-picker-option')[1];
  const focusedId = original.getAttribute('data-boss-id');
  original.focus();

  picker.setCatalog([catalog[2], catalog[0], { ...catalog[1], waitingCount: 12 }]);

  const replacement = document.activeElement;
  assert.notEqual(replacement, original);
  assert.equal(replacement.getAttribute('data-boss-id'), focusedId);
  assert.equal(root.contains(replacement), true);
  assert.equal(replacement.disabled, false);
});

test('focusOption focuses a current enabled visible exact ID and reports missing or hidden IDs', () => {
  const document = createFakeDocument();
  const root = document.createElement('div');
  const picker = createPokemonPicker({ root, document, catalog });

  assert.equal(picker.focusOption(catalog[1].id), true);
  assert.equal(document.activeElement.getAttribute('data-boss-id'), catalog[1].id);
  assert.equal(picker.focusOption('missing\u0000boss'), false);

  picker.setFilters({ query: 'Zacian' });
  assert.equal(picker.focusOption(catalog[1].id), false);
});

test('controller updates catalog, selection, filters and sort without replacing the picker instance', () => {
  const root = fakeDocument.createElement('div');
  const sourceCatalog = catalog.map((boss) => Object.freeze({ ...boss }));
  const selectedIds = [catalog[2].id, 'missing'];
  const picker = createPokemonPicker({
    root, document: fakeDocument, catalog: sourceCatalog, selectedIds, sort: 'name-asc'
  });

  assert.deepEqual(root.querySelectorAll('button.pokemon-picker-option').map((button) => button.querySelector('h3').innerText), [
    'Mr. Mime', 'Pikachu', 'Zacian (Crowned Sword)'
  ]);
  picker.setFilters({ query: 'pika', rank: '3' });
  assert.deepEqual(root.querySelectorAll('button.pokemon-picker-option').map((button) => button.querySelector('h3').innerText), ['Pikachu']);
  picker.setFilters({ query: 'not present', rank: '0' });
  assert.match(root.querySelector('.pokemon-picker-empty').innerText, /Inga Pokémon matchar filtret/);
  picker.setSort('popularity');
  picker.setSelectedIds([catalog[0].id, catalog[1].id]);
  picker.setCatalog([sourceCatalog[1], sourceCatalog[2]]);
  assert.deepEqual(picker.getSelectedIds(), [catalog[1].id]);
  assert.deepEqual(selectedIds, [catalog[2].id, 'missing']);
  assert.deepEqual(sourceCatalog.map((boss) => boss.id), catalog.map((boss) => boss.id));
});

test('catalog and external selection setters return reconciled IDs without selection callbacks', () => {
  const document = createFakeDocument();
  const root = document.createElement('div');
  const changes = [];
  const picker = createPokemonPicker({
    root,
    document,
    catalog,
    selectedIds: [catalog[0].id, catalog[1].id],
    onSelectionChange: (ids) => changes.push(ids)
  });

  const afterCatalog = picker.setCatalog([catalog[1], catalog[2]]);
  assert.deepEqual(afterCatalog, [catalog[1].id]);
  afterCatalog.push('owner mutation');
  assert.deepEqual(picker.getSelectedIds(), [catalog[1].id]);

  const afterSelection = picker.setSelectedIds([catalog[2].id, 'missing', catalog[1].id]);
  assert.deepEqual(afterSelection, [catalog[2].id, catalog[1].id]);
  assert.deepEqual(changes, []);
});

test('one accessible option renderer preserves raid card metadata and icon failure behavior', () => {
  const root = fakeDocument.createElement('div');
  const richBoss = {
    id: '10\u0000charizard', rank: '10', pokemon: ['charizard'], displayName: 'Charizard',
    waitingCount: 1, shadow: true, shinyAvailable: true, image: '/bosses/charizard.png',
    maxCP20: 1651, maxCP25: 2064
  };
  createPokemonPicker({ root, document: fakeDocument, catalog: [richBoss], selectedIds: [richBoss.id] });

  const button = root.querySelector('button.pokemon-picker-option');
  assert.equal(button.getAttribute('aria-label'), null);
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(button.classList.contains('selected'), true);
  assert.match(button.innerText, /Charizard/);
  assert.match(button.innerText, /CP 1651/);
  assert.match(button.innerText, /☀ 2064/);
  assert.match(button.innerText, /1/);
  assert.match(button.querySelector('.visually-hidden').innerText, /Dynamax.*Shadow.*Shiny.*Hundo CP utan väderboost 1651.*Hundo CP med väderboost 2064.*1 person i kö/);
  const dynamax = button.querySelector('img.dynamax-icon');
  assert.equal(dynamax.src, '/icons/dynamax.svg');
  const bossImage = button.querySelector('img.boss-image');
  assert.equal(bossImage.src, '/bosses/charizard.png');
  assert.equal(bossImage.loading, 'lazy');
  const shadow = button.querySelector('img.shadow-icon');
  assert.equal(shadow.src, 'https://media.pokemongo-get.com/wp-content/themes/simplicity2-child/enraidimg/ic_shadow_2.png');
  shadow.dispatchEvent(new FakeEvent('error'));
  assert.equal(shadow.src, '/icons/shadow.svg');
  shadow.dispatchEvent(new FakeEvent('error'));
  assert.equal(shadow.hidden, true);
  const shiny = button.querySelector('img.shiny-badge');
  assert.equal(shiny.src, 'https://pokemongo-get.com/wp-content/uploads/2019/02/shiny_icon.png');
  shiny.dispatchEvent(new FakeEvent('error'));
  assert.equal(shiny.hidden, true);
});

test('option exposes each metadata fact once in its accessible name', () => {
  const document = createFakeDocument();
  const root = document.createElement('div');
  const richBoss = {
    id: '10\u0000charizard', rank: '10', displayName: 'Charizard', waitingCount: 2,
    shadow: true, shinyAvailable: true, maxCP20: 1651, maxCP25: 2064
  };
  createPokemonPicker({ root, document, catalog: [richBoss] });

  const button = root.querySelector('button.pokemon-picker-option');
  assert.equal(button.getAttribute('aria-label'), null);
  assert.deepEqual(accessibleTextParts(button), [
    'Charizard',
    'Dynamax, Shadow, Shiny tillgänglig, Hundo CP utan väderboost 1651, Hundo CP med väderboost 2064, 2 personer i kö'
  ]);
  assert.match(button.innerText, /CP 1651/);
  assert.match(button.innerText, /☀ 2064/);
  assert.match(button.innerText, /2/);
});

test('waiting counts render and announce only normalized nonnegative integers', () => {
  const cases = [
    ['absent', undefined, 0],
    ['malformed', 'many', 0],
    ['NaN', Number.NaN, 0],
    ['Infinity', Number.POSITIVE_INFINITY, 0],
    ['negative', -3, 0],
    ['fractional number', 2.9, 2],
    ['fractional string', '4.8', 0]
  ];

  for (const [label, waitingCount, expected] of cases) {
    const document = createFakeDocument();
    const root = document.createElement('div');
    const boss = { id: label, rank: '5', displayName: 'Boss' };
    if (waitingCount !== undefined) boss.waitingCount = waitingCount;
    createPokemonPicker({ root, document, catalog: [boss] });

    const button = root.querySelector('button.pokemon-picker-option');
    assert.equal(button.querySelector('.queue-count').children[1].innerText, String(expected), label);
    assert.match(button.querySelector('.pokemon-picker-description').innerText, new RegExp(`${expected} personer? i kö$`), label);
    assert.doesNotMatch(button.innerText, /NaN|Infinity|-\d|\d+\.\d+/, label);
  }
});

test('ordinary raid option renders its rank label instead of a Dynamax icon', () => {
  const root = fakeDocument.createElement('div');
  createPokemonPicker({ root, document: fakeDocument, catalog: [catalog[0]] });
  const button = root.querySelector('button.pokemon-picker-option');
  assert.equal(button.querySelector('img.dynamax-icon'), null);
  assert.equal(button.querySelector('.tier').innerText, 'Tier 5');
});

test('filters by case-insensitive English display name or upstream Pokémon identifier', () => {
  assert.deepEqual(filterPokemonBosses(catalog, { query: 'CROWNED' }).map((boss) => boss.id), ['5\u0000ザシアン']);
  assert.deepEqual(filterPokemonBosses(catalog, { query: 'ピカ' }).map((boss) => boss.id), ['3\u0000ピカチュウ']);
});

test('filters by exact raid rank while zero and blank include every rank', () => {
  assert.deepEqual(filterPokemonBosses(catalog, { rank: '3' }).map((boss) => boss.id), ['3\u0000ピカチュウ']);
  assert.deepEqual(filterPokemonBosses(catalog, { rank: 0 }).map((boss) => boss.id), catalog.map((boss) => boss.id));
  assert.deepEqual(filterPokemonBosses(catalog, { rank: '' }).map((boss) => boss.id), catalog.map((boss) => boss.id));
});

test('sorts popularity descending with stable original-order ties without mutating the catalog', () => {
  const source = [catalog[1], catalog[2], catalog[0]];
  const sorted = sortPokemonBosses(source, 'popularity');

  assert.deepEqual(sorted.map((boss) => boss.id), ['5\u0000ザシアン', '3\u0000ピカチュウ', '1\u0000MrMime']);
  assert.deepEqual(source.map((boss) => boss.id), ['3\u0000ピカチュウ', '1\u0000MrMime', '5\u0000ザシアン']);
});

test('popularity sorting uses the displayed normalized waiting count with stable ties', () => {
  const bosses = [
    { id: 'fraction-early', waitingCount: 2.1 },
    { id: 'absent' },
    { id: 'infinity', waitingCount: Number.POSITIVE_INFINITY },
    { id: 'nan', waitingCount: Number.NaN },
    { id: 'malformed', waitingCount: 'many' },
    { id: 'negative', waitingCount: -3 },
    { id: 'fraction-late', waitingCount: 2.9 },
    { id: 'integer', waitingCount: 2 }
  ];

  assert.deepEqual(sortPokemonBosses(bosses, 'popularity').map((boss) => boss.id), [
    'fraction-early', 'fraction-late', 'integer',
    'absent', 'infinity', 'nan', 'malformed', 'negative'
  ]);
});

test('sorts display names A–Z and Z–A with Swedish collation and stable ties', () => {
  const bosses = [
    { id: 'upper', displayName: 'Pikachu' },
    { id: 'o', displayName: 'Överqwil' },
    { id: 'z', displayName: 'Zacian' },
    { id: 'e', displayName: 'Éevee' },
    { id: 'lower', displayName: 'pikachu' }
  ];

  assert.deepEqual(sortPokemonBosses(bosses, 'name-asc').map((boss) => boss.id), ['e', 'upper', 'lower', 'z', 'o']);
  assert.deepEqual(sortPokemonBosses(bosses, 'name-desc').map((boss) => boss.id), ['o', 'z', 'upper', 'lower', 'e']);
});

test('sorts raid ranks numerically descending using only ranks present in the catalog', () => {
  const bosses = [
    { id: 'tier-3-a', rank: '3' },
    { id: 'gigantamax', rank: '11' },
    { id: 'tier-5', rank: '5' },
    { id: 'tier-3-b', rank: '3' },
    { id: 'dynamax', rank: '10' },
    { id: 'mega', rank: '4' },
    { id: 'tier-1', rank: '1' }
  ];

  assert.deepEqual(sortPokemonBosses(bosses, 'rank').map((boss) => boss.id), [
    'gigantamax', 'dynamax', 'tier-5', 'mega', 'tier-3-a', 'tier-3-b', 'tier-1'
  ]);
});

test('single selection replaces the previous ID and clears on explicit reselect', () => {
  const selected = ['5\u0000ザシアン'];

  assert.deepEqual(togglePokemonSelection(selected, '3\u0000ピカチュウ', 'single'), ['3\u0000ピカチュウ']);
  assert.deepEqual(togglePokemonSelection(selected, '5\u0000ザシアン', 'single'), []);
  assert.deepEqual(selected, ['5\u0000ザシアン']);
});

test('multiple selection appends new IDs and removes selected IDs without reordering others', () => {
  const selected = new Set(['5\u0000ザシアン', '3\u0000ピカチュウ']);

  assert.deepEqual(togglePokemonSelection(selected, '1\u0000MrMime', 'multiple'), [
    '5\u0000ザシアン', '3\u0000ピカチュウ', '1\u0000MrMime'
  ]);
  assert.deepEqual(togglePokemonSelection(selected, '5\u0000ザシアン', 'multiple'), ['3\u0000ピカチュウ']);
  assert.deepEqual([...selected], ['5\u0000ザシアン', '3\u0000ピカチュウ']);
});

test('reconciles selection against refreshed exact catalog IDs in selection order', () => {
  const selected = ['3\u0000ピカチュウ', 'missing\u0000boss', '5\u0000ザシアン', '5\u0000ピカチュウ'];

  assert.deepEqual(reconcilePokemonSelection(selected, catalog), ['3\u0000ピカチュウ', '5\u0000ザシアン']);
  assert.deepEqual(selected, ['3\u0000ピカチュウ', 'missing\u0000boss', '5\u0000ザシアン', '5\u0000ピカチュウ']);
});

test('preselects exactly one most-popular boss without mutating the catalog', () => {
  const source = Object.freeze([catalog[1], catalog[0], catalog[2]]);

  assert.deepEqual(preselectPopularPokemon(source), ['5\u0000ザシアン']);
  assert.deepEqual(preselectPopularPokemon([]), []);
  assert.deepEqual(source.map((boss) => boss.id), ['3\u0000ピカチュウ', '5\u0000ザシアン', '1\u0000MrMime']);
});
