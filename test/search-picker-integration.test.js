import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  activeSelectionPresentation,
  bossesForExactIds,
  capturePendingProfileContinuations,
  clearPendingProfileContinuations,
  createPopularPickerActivation,
  createSearchDialogReturnFocus,
  pickerFilterState,
  pickerViewCatalog,
  searchStartDecision,
  selectionIsLocked
} from '../public/search-picker-integration.js';

const publicUrl = new URL('../public/', import.meta.url);
const asset = (name) => readFile(new URL(name, publicUrl), 'utf8');

test('search and popular surfaces instantiate the shared picker without legacy checkbox cards', async () => {
  const [html, source] = await Promise.all([asset('index.html'), asset('app.js')]);

  assert.match(source, /import \{ createPokemonPicker \} from '\.\/pokemon-picker\.js'/);
  assert.equal((source.match(/createPokemonPicker\(\{/g) || []).length, 3);
  assert.match(source, /root:\s*\$\('#raidGrid'\)[\s\S]*?selectionMode:\s*'multiple'/);
  assert.match(source, /root:\s*\$\('#popularRaidGrid'\)/);
  assert.doesNotMatch(source, /function createBossCard\(/);
  assert.doesNotMatch(source, /setAttribute\('role', 'checkbox'\)/);
  assert.doesNotMatch(source, /aria-checked[^\n]*state\.selected/);
  assert.match(source, /searchDialogReturnFocus/);
  assert.match(source, /typeof returnFocusTarget === 'string'[\s\S]*?capturePopular\(returnFocusTarget\)/);
  assert.match(source, /\$\('#searchDialog'\)\.addEventListener\('close',[\s\S]*?searchDialogReturnFocus\.restore\(\)/);
  assert.match(html, /<button id="closeSearchDialog"[^>]*value="cancel"/);
  assert.match(html, /<button id="closeProfileDialog"[^>]*value="cancel"/);

  const searchClose = source.slice(
    source.indexOf('function closeSearchDialogAndRestore'),
    source.indexOf('function sameIds')
  );
  assert.match(searchClose, /event\?\.preventDefault\(\)/);
  assert.match(searchClose, /if \(dialog\.open\) dialog\.close\('cancel'\)/);
  assert.match(searchClose, /searchDialogReturnFocus\.restore\(\)/);
  assert.match(searchClose, /\$\('#closeSearchDialog'\)\.addEventListener\('click', closeSearchDialogAndRestore\)/);
  assert.match(searchClose, /\$\('#searchDialog'\)\.addEventListener\('cancel', closeSearchDialogAndRestore\)/);

  const profileSubmit = source.slice(
    source.indexOf("$('#profileForm').addEventListener('submit'"),
    source.indexOf("$('#openHostLobby').addEventListener('click'")
  );
  assert.match(profileSubmit, /capturePendingProfileContinuations\(state\)[\s\S]*?\$\('#profileDialog'\)\.close\(\)/);
  assert.match(profileSubmit, /\$\('#closeProfileDialog'\)\.addEventListener\('click', \(\) => clearPendingProfileContinuations\(state\)\)/);
  assert.match(profileSubmit, /\$\('#profileDialog'\)\.addEventListener\('cancel', \(\) => clearPendingProfileContinuations\(state\)\)/);
  assert.match(profileSubmit, /\$\('#profileDialog'\)\.addEventListener\('close', \(\) => clearPendingProfileContinuations\(state\)\)/);
});

const catalog = [
  { id: '5\u0000same', rank: '5', pokemon: ['same'], displayName: 'Tier Five', waitingCount: 9 },
  { id: '3\u0000same', rank: '3', pokemon: ['same'], displayName: 'Tier Three', waitingCount: 4 },
  { id: '1\u0000other', rank: '1', pokemon: ['other'], displayName: 'Other', waitingCount: 1 }
];

test('exact picker IDs synchronize multi-selection to authoritative boss objects', () => {
  assert.deepEqual(
    bossesForExactIds(catalog, ['3\u0000same', 'missing', '5\u0000same']),
    [catalog[1], catalog[0]]
  );
});

test('active picker catalog keeps exact server-owned selection visible regardless of local filters', () => {
  assert.deepEqual(pickerViewCatalog(catalog, ['3\u0000same'], { active: true }), [catalog[1]]);
  assert.deepEqual(pickerViewCatalog(catalog, ['3\u0000same'], { active: false }), catalog);
});

test('search controls map text, rank and sort while active selection clears only view filters', () => {
  const controls = { query: 'same', rank: '3', sort: 'name-desc' };
  assert.deepEqual(pickerFilterState(controls), {
    filters: { query: 'same', rank: '3' },
    sort: 'name-desc'
  });
  assert.deepEqual(pickerFilterState(controls, { active: true }), {
    filters: { query: '', rank: '0' },
    sort: 'name-desc'
  });
});

test('server-owned search, matched raid, hosted lobby and read-only mode lock picker controls', () => {
  for (const workerState of ['starting', 'searching', 'retrying', 'joining', 'stopping', 'reconciling', 'matched']) {
    assert.equal(selectionIsLocked({ workerState }), true, workerState);
  }
  assert.equal(selectionIsLocked({ workerState: 'idle', hostedLobbyActive: true }), true);
  assert.equal(selectionIsLocked({ workerState: 'idle', liveReadOnly: true }), true);
  assert.equal(selectionIsLocked({ workerState: 'idle' }), false);
});

test('popular activation selects the clicked exact boss, persists through the owner, opens search, and never starts it', () => {
  const calls = [];
  const activate = createPopularPickerActivation({
    getCatalog: () => catalog,
    applySelection: (bosses) => calls.push(['selection', bosses]),
    persistSelection: () => calls.push(['persist']),
    openSearch: (id) => calls.push(['open', id]),
    startSearch: () => calls.push(['start'])
  });

  assert.deepEqual(activate('3\u0000same'), ['3\u0000same']);
  assert.deepEqual(calls, [
    ['selection', [catalog[1]]],
    ['persist'],
    ['open', '3\u0000same']
  ]);
});

test('search start blocks empty selection and snapshots exact IDs while profile completion is pending', () => {
  assert.deepEqual(searchStartDecision([], true), { action: 'blocked', pendingIds: [] });
  assert.deepEqual(searchStartDecision(['3\u0000same', '5\u0000same'], false), {
    action: 'profile',
    pendingIds: ['3\u0000same', '5\u0000same']
  });
  assert.deepEqual(searchStartDecision(['3\u0000same'], true), {
    action: 'start',
    pendingIds: ['3\u0000same']
  });
});

test('cancelling the profile prompt clears stale search and host continuations', () => {
  const pending = { pendingStart: ['3\u0000same'], pendingHost: true };

  clearPendingProfileContinuations(pending);

  assert.deepEqual(pending, { pendingStart: null, pendingHost: false });
  assert.deepEqual(capturePendingProfileContinuations(pending), {
    pendingStart: null,
    pendingHost: false
  });
});

test('successful profile save atomically captures and clears only the intentional continuations', () => {
  const exactIds = ['3\u0000same', '5\u0000same'];
  const pending = { pendingStart: exactIds, pendingHost: true };

  const captured = capturePendingProfileContinuations(pending);

  assert.deepEqual(captured, { pendingStart: exactIds, pendingHost: true });
  assert.notEqual(captured.pendingStart, exactIds);
  assert.deepEqual(pending, { pendingStart: null, pendingHost: false });
});

test('popular return focus resolves the current option by exact ID and falls back when it disappeared', () => {
  const calls = [];
  let present = true;
  const fallback = { focus: () => calls.push('fallback') };
  const returnFocus = createSearchDialogReturnFocus({
    popularPicker: {
      focusOption: (id) => {
        calls.push(['popular', id]);
        return present;
      }
    },
    fallback
  });

  returnFocus.capturePopular('3\u0000same');
  assert.equal(returnFocus.restore(), true);
  assert.deepEqual(calls, [['popular', '3\u0000same']]);

  present = false;
  returnFocus.capturePopular('5\u0000same');
  assert.equal(returnFocus.restore(), false);
  assert.deepEqual(calls, [
    ['popular', '3\u0000same'],
    ['popular', '5\u0000same'],
    'fallback'
  ]);
});

test('ordinary search-dialog return focus keeps the opening lobby button', () => {
  const calls = [];
  const fallback = { focus: () => calls.push('fallback') };
  const opener = { focus: () => calls.push('opener') };
  const returnFocus = createSearchDialogReturnFocus({ popularPicker: {}, fallback });

  returnFocus.captureNode(opener);

  assert.equal(returnFocus.restore(), true);
  assert.deepEqual(calls, ['opener']);
});

test('search-dialog return focus consumes its target and a missing target is a no-op', () => {
  const calls = [];
  const fallback = { focus: () => calls.push('fallback') };
  const opener = { focus: () => calls.push('opener') };
  const returnFocus = createSearchDialogReturnFocus({ popularPicker: {}, fallback });

  assert.equal(returnFocus.restore(), false);
  assert.deepEqual(calls, []);

  returnFocus.captureNode(opener);
  assert.equal(returnFocus.restore(), true);
  assert.equal(returnFocus.restore(), false);
  assert.deepEqual(calls, ['opener']);
});

test('active selection summary stays ordered and clears without a server-owned selection', () => {
  assert.deepEqual(activeSelectionPresentation({
    source: 'server',
    serverSelectionLabels: ['Sableye', 'saknas-id', 'Zacian']
  }), {
    hidden: false,
    text: 'Söker efter: Sableye, saknas-id, Zacian'
  });
  assert.deepEqual(activeSelectionPresentation({ source: 'local', serverSelectionLabels: ['Sableye'] }), {
    hidden: true,
    text: ''
  });
  assert.deepEqual(activeSelectionPresentation(null), { hidden: true, text: '' });
});

test('matched active selection summary is outside the hidden status card and owned by status rendering', async () => {
  const [html, source] = await Promise.all([asset('index.html'), asset('app.js')]);
  const statusStart = html.indexOf('<section id="statusCard"');
  const statusEnd = html.indexOf('</section>', statusStart);
  const summaryIndex = html.indexOf('id="activeSearchSelection"');
  const matchedStart = html.indexOf('<section id="matchedPanel"');

  assert.ok(statusStart >= 0 && statusEnd < summaryIndex && summaryIndex < matchedStart);
  assert.match(html.slice(statusEnd, matchedStart), /id="activeSearchSelection"[^>]*class="[^"]*hidden/);
  const renderStatusSource = source.slice(source.indexOf('function renderStatus'), source.indexOf('async function loadProfile'));
  assert.match(renderStatusSource, /const showSearchStatus =[\s\S]*?classList\.toggle\('hidden', !showSearchStatus\)/);
  assert.doesNotMatch(renderStatusSource.match(/const showSearchStatus =[^;]+;/)?.[0] || '', /matched/);
  assert.match(renderStatusSource, /activeSelectionPresentation\(reconciliation\)/);
  assert.match(renderStatusSource, /activeSearchSelection/);
  assert.match(renderStatusSource, /\.textContent = activeSelection\.text/);
  assert.match(renderStatusSource, /classList\.toggle\('hidden', activeSelection\.hidden\)/);
});

test('search dialog exposes picker sort, summary/action layout, responsive controls, and v37 shell caching', async () => {
  const [html, css, worker] = await Promise.all([
    asset('index.html'), asset('styles.css'), asset('service-worker.js')
  ]);

  assert.match(html, /<select id="bossSort"[^>]*aria-label="Sortera Pokémon"/);
  for (const [value, label] of [
    ['popularity', 'Popularitet'], ['name-asc', 'Namn A–Ö'], ['name-desc', 'Namn Ö–A'], ['rank', 'Raidnivå']
  ]) assert.match(html, new RegExp(`<option value="${value}">${label}</option>`));
  assert.match(html, /id="quickSelection"/);
  assert.match(html, /id="quickStartSearch"/);
  assert.match(css, /\.pokemon-picker-option\{/);
  assert.match(css, /\.pokemon-picker-option:focus-visible\{/);
  assert.match(css, /@media\(max-width:390px\)[\s\S]*?\.search-dialog \.toolbar\{[^}]*grid-template-columns:1fr/);
  assert.match(css, /@media\(max-width:390px\)[\s\S]*?\.search-dialog \.quick-actions\{[^}]*flex-direction:column/);
  assert.match(worker, /raidnow-shell-v37/);
  assert.doesNotMatch(worker, /raidnow-shell-v36/);
  assert.match(worker, /'\/pokemon-picker\.js'/);
  assert.match(worker, /'\/search-picker-integration\.js'/);
  assert.match(worker, /'\/host-picker-integration\.js'/);
  assert.doesNotMatch(worker, /media\.pokemongo-get\.com|shiny_icon\.png/);
});
