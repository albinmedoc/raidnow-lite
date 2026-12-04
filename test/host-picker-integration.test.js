import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  hostCreateSubmitDisabled,
  hostPokemonSelection
} from '../public/host-picker-integration.js';

const publicUrl = new URL('../public/', import.meta.url);
const asset = (name) => readFile(new URL(name, publicUrl), 'utf8');

const catalog = [
  { id: '5\u0000same', rank: '5', pokemon: ['same'], displayName: 'Tier Five' },
  { id: '3\u0000same', rank: '3', pokemon: ['same'], displayName: 'Tier Three' },
  { id: '1\u0000other', rank: '1', pokemon: ['other'], displayName: 'Other' }
];

test('host selection accepts only one unambiguous exact boss with one canonical upstream pokemon identifier', () => {
  const invalid = { selectedIds: [], boss: null, pokemonId: '' };
  const oversized = 'x'.repeat(257);
  const cases = [
    {
      name: 'canonical one-element array',
      catalog: [{ id: 'x', pokemon: ['pokemon-id'] }],
      expectedPokemonId: 'pokemon-id'
    },
    {
      name: 'backward-compatible direct canonical string',
      catalog: [{ id: 'x', pokemon: 'pokemon-id' }],
      expectedPokemonId: 'pokemon-id'
    },
    {
      name: 'duplicate IDs with different mappings',
      catalog: [{ id: 'x', pokemon: ['first'] }, { id: 'x', pokemon: ['second'] }]
    },
    {
      name: 'duplicate IDs with identical mappings',
      catalog: [{ id: 'x', pokemon: ['same'] }, { id: 'x', pokemon: ['same'] }]
    },
    { name: 'empty array', catalog: [{ id: 'x', pokemon: [] }] },
    { name: 'multi-value array', catalog: [{ id: 'x', pokemon: ['first', 'second'] }] },
    { name: 'non-string array value', catalog: [{ id: 'x', pokemon: [123] }] },
    { name: 'blank string', catalog: [{ id: 'x', pokemon: [''] }] },
    { name: 'whitespace-only string', catalog: [{ id: 'x', pokemon: ['   '] }] },
    { name: 'padded string', catalog: [{ id: 'x', pokemon: [' pokemon-id '] }] },
    { name: 'oversized string', catalog: [{ id: 'x', pokemon: [oversized] }] },
    { name: 'object', catalog: [{ id: 'x', pokemon: { id: 'pokemon-id' } }] },
    { name: 'null', catalog: [{ id: 'x', pokemon: null }] },
    { name: 'undefined', catalog: [{ id: 'x', pokemon: undefined }] }
  ];

  for (const testCase of cases) {
    const boss = testCase.catalog[0];
    const expected = testCase.expectedPokemonId
      ? { selectedIds: ['x'], boss, pokemonId: testCase.expectedPokemonId }
      : invalid;
    assert.deepEqual(hostPokemonSelection(testCase.catalog, ['x']), expected, testCase.name);
  }

  assert.deepEqual(hostPokemonSelection(catalog, ['3\u0000same']), {
    selectedIds: ['3\u0000same'],
    boss: catalog[1],
    pokemonId: 'same'
  });
  assert.deepEqual(hostPokemonSelection(catalog, ['3\u0000same', '1\u0000other']), invalid);
});

test('host selection clears stale exact IDs instead of falling back or auto-selecting', () => {
  assert.deepEqual(hostPokemonSelection(catalog, ['missing']), {
    selectedIds: [],
    boss: null,
    pokemonId: ''
  });
  assert.deepEqual(hostPokemonSelection(catalog, []), {
    selectedIds: [],
    boss: null,
    pokemonId: ''
  });
});

test('host submit uses the same resolver validity and stays disabled for pending or locked workflows', () => {
  const invalidCatalogs = [
    [{ id: 'x', pokemon: ['first'] }, { id: 'x', pokemon: ['second'] }],
    [{ id: 'x', pokemon: ['same'] }, { id: 'x', pokemon: ['same'] }],
    [{ id: 'x', pokemon: [] }],
    [{ id: 'x', pokemon: ['first', 'second'] }],
    [{ id: 'x', pokemon: [123] }],
    [{ id: 'x', pokemon: [''] }],
    [{ id: 'x', pokemon: [' padded '] }],
    [{ id: 'x', pokemon: ['x'.repeat(257)] }],
    [{ id: 'x', pokemon: { id: 'pokemon-id' } }],
    [{ id: 'x', pokemon: null }],
    [{ id: 'x', pokemon: undefined }]
  ];

  assert.equal(hostCreateSubmitDisabled({ catalog, selectedIds: [] }), true);
  assert.equal(hostCreateSubmitDisabled({ catalog, selectedIds: ['missing'] }), true);
  assert.equal(hostCreateSubmitDisabled({ catalog, selectedIds: ['3\u0000same', '1\u0000other'] }), true);
  for (const invalidCatalog of invalidCatalogs) {
    assert.equal(hostCreateSubmitDisabled({ catalog: invalidCatalog, selectedIds: ['x'] }), true);
  }
  assert.equal(hostCreateSubmitDisabled({ catalog, selectedIds: ['3\u0000same'] }), false);
  assert.equal(hostCreateSubmitDisabled({ catalog: [{ id: 'x', pokemon: 'pokemon-id' }], selectedIds: ['x'] }), false);
  assert.equal(hostCreateSubmitDisabled({ catalog, selectedIds: ['3\u0000same'], createPending: true }), true);
  assert.equal(hostCreateSubmitDisabled({ catalog, selectedIds: ['3\u0000same'], workflowLocked: true }), true);
  assert.equal(hostCreateSubmitDisabled({ catalog, selectedIds: ['3\u0000same'], liveReadOnly: true }), true);
});

test('host modal reuses the shared single picker and removes the dedicated renderer', async () => {
  const [html, source] = await Promise.all([asset('index.html'), asset('app.js')]);

  assert.equal((source.match(/createPokemonPicker\(\{/g) || []).length, 3);
  assert.match(source, /root:\s*\$\('#hostPokemonGrid'\)[\s\S]*?selectionMode:\s*'single'/);
  assert.match(source, /hostPokemonSelection\(state\.catalog, selectedIds\)/);
  assert.match(source, /pokemonId:\s*\$\('#hostPokemon'\)\.value/);
  assert.match(html, /id="hostPokemon"[^>]*name="pokemonId"[^>]*type="hidden"/);
  assert.match(html, /id="hostPokemonGrid"[^>]*class="[^"]*raid-grid/);
  assert.match(html, /id="createHostedLobby"[^>]*type="submit"[^>]*disabled/);
  assert.doesNotMatch(source, /renderHostedPokemonOptions|bindHostedChoiceGroup\(\$\('#hostPokemonGrid'/);
  assert.doesNotMatch(source, /host-pokemon-option/);
});

test('host catalog refresh reconciles invalid selection and submit guards before pending state or requests', async () => {
  const source = await asset('app.js');
  const refresh = source.slice(source.indexOf('function renderHostPokemonPicker'), source.indexOf('function selectHostedChoice'));
  const submit = source.slice(source.indexOf("$('#hostLobbyForm').addEventListener('submit'"), source.indexOf("$('#startHostedRaid').addEventListener('click'"));

  assert.match(refresh, /const reconciledIds = hostPokemonPicker\.setCatalog\(state\.catalog\)/);
  assert.match(refresh, /applyHostPokemonSelection\(reconciledIds\)/);
  assert.match(submit, /const selection = hostPokemonSelection\(state\.catalog, hostPokemonPicker\.getSelectedIds\(\)\)/);
  assert.match(submit, /if \(!selection\.boss\)\s*\{[\s\S]*?applyHostPokemonSelection\(\[\]\);[\s\S]*?Välj en giltig Pokémon innan du skapar lobbyn\.[\s\S]*?return;[\s\S]*?\}/);
  assert.ok(submit.indexOf('const selection = hostPokemonSelection') < submit.indexOf('state.hostedLobbyCreatePending = true'));
  assert.ok(submit.indexOf('return;') < submit.indexOf('state.hostedLobbyCreatePending = true'));
  assert.ok(submit.indexOf('state.hostedLobbyCreatePending = true') < submit.indexOf("mutateHostedLobby('/api/hosted-lobby'"));
  assert.match(submit, /pokemonId:\s*\$\('#hostPokemon'\)\.value/);
  assert.match(submit, /finally\s*\{[\s\S]*?state\.hostedLobbyCreatePending = false;[\s\S]*?updateControls\(\)/);
  assert.doesNotMatch(submit, /finally\s*\{\s*submit\.disabled = false/);
});
