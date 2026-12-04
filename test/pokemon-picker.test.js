import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterPokemonBosses,
  preselectPopularPokemon,
  reconcilePokemonSelection,
  sortPokemonBosses,
  togglePokemonSelection
} from '../public/pokemon-picker.js';

const catalog = [
  { id: '5\u0000ザシアン', rank: '5', pokemon: ['ザシアン'], displayName: 'Zacian (Crowned Sword)', waitingCount: 8 },
  { id: '3\u0000ピカチュウ', rank: '3', pokemon: ['ピカチュウ'], displayName: 'Pikachu', waitingCount: 3 },
  { id: '1\u0000MrMime', rank: '1', pokemon: ['MrMime'], displayName: 'Mr. Mime', waitingCount: 3 }
];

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
