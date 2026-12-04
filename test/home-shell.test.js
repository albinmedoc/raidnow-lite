import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const publicUrl = new URL('../public/', import.meta.url);

async function asset(name) {
  return readFile(new URL(name, publicUrl), 'utf8');
}

function permanentHomeSections(html) {
  return [...html.matchAll(/<section\b[^>]*data-home-section="([^"]+)"[^>]*>[\s\S]*?<\/section>/g)]
    .map((match) => ({ name: match[1], html: match[0], index: match.index }));
}

function idCount(html, id) {
  return (html.match(new RegExp(`\\bid="${id}"`, 'g')) || []).length;
}

test('idle home shell has exactly Popular then Actions as permanent sections', async () => {
  const html = await asset('index.html');
  const sections = permanentHomeSections(html);

  assert.deepEqual(sections.map((section) => section.name), ['popular', 'actions']);
  assert.ok(sections[0].index < sections[1].index);
  assert.match(sections[0].html, /<h2\b[^>]*>Populärast just nu<\/h2>/);
  assert.match(sections[0].html, /id="popularRaidGrid"/);

  const permanentMarkup = sections.map((section) => section.html).join('\n');
  for (const id of ['raidGrid', 'quickSelection', 'activeSelection', 'bossSearch', 'rankFilter', 'filterButton', 'profileForm', 'resetBrowser']) {
    assert.equal(permanentMarkup.includes(`id="${id}"`), false, `${id} must not be a permanent home section control`);
  }
});

test('action home section contains exactly the two native primary actions', async () => {
  const html = await asset('index.html');
  const actions = permanentHomeSections(html).find((section) => section.name === 'actions')?.html || '';
  const buttons = [...actions.matchAll(/<button\b([^>]*)>([^<]+)<\/button>/g)]
    .map((match) => ({ attributes: match[1], label: match[2].trim() }));

  assert.deepEqual(buttons.map((button) => button.label), ['Skapa lobby', 'Sök lobby']);
  assert.deepEqual(buttons.map((button) => /\btype="button"/.test(button.attributes)), [true, true]);
  assert.deepEqual(buttons.map((button) => /\bclass="[^"]*primary/.test(button.attributes)), [true, true]);
  assert.match(actions, /<h2\b/);
  assert.match(actions, /<p\b[^>]*id="hostAvailabilityMessage"[^>]*aria-live="polite"/);
});

test('workflow containers and critical controls remain unique outside the permanent home sections', async () => {
  const html = await asset('index.html');
  const sections = permanentHomeSections(html);
  const firstPermanentIndex = Math.min(...sections.map((section) => section.index));

  for (const id of ['statusCard', 'matchedPanel', 'hostLobbyPanel']) {
    assert.equal(idCount(html, id), 1, `${id} must remain unique`);
    assert.ok(html.indexOf(`id="${id}"`) < firstPermanentIndex, `${id} must remain a conditional workflow before the home sections`);
  }

  for (const id of [
    'popularRaidGrid', 'openHostLobby', 'openSearchLobby', 'hostAvailabilityMessage', 'searchDialog', 'raidGrid', 'quickStartSearch',
    'hostLobbyDialog', 'filterDialog', 'profileDialog', 'bossSearch', 'rankFilter', 'filterButton',
    'hostLobbyForm', 'resetBrowser', 'notificationButton'
  ]) assert.equal(idCount(html, id), 1, `${id} must exist exactly once`);

  assert.match(html, /<section id="hostLobbyPanel"[^>]*class="[^"]*hidden/);
  assert.match(html, /<dialog id="searchDialog"/);
});

test('home action buttons open the existing host path and search dialog shell', async () => {
  const source = await asset('app.js');

  const hostController = source.slice(source.indexOf('const hostedLobbyOpen ='), source.indexOf('let qrReturnFocus'));
  assert.match(hostController, /hostedLobbyAvailabilityKnown: state\.hostedLobbyAvailabilityKnown/);
  assert.match(hostController, /workerLocked: isWorkerLocked\(workerState\)/);
  assert.match(hostController, /matched: workerState === 'matched'/);
  assert.match(hostController, /liveReadOnly:/);
  assert.match(hostController, /state\.hostedLobbyAuthorizationPending = pending;[\s\S]*?updateControls\(\)/);
  assert.match(hostController, /if \(!\$\('#profileDialog'\)\.open\) \$\('#profileDialog'\)\.showModal\(\)/);
  assert.match(hostController, /if \(!\$\('#hostLobbyDialog'\)\.open\) \$\('#hostLobbyDialog'\)\.showModal\(\)/);

  const hostHandler = source.slice(source.indexOf("$('#openHostLobby').addEventListener"), source.indexOf("$('#openSearchLobby').addEventListener"));
  assert.match(hostHandler, /addEventListener\('click', \(\) => hostedLobbyOpen\.run\(\)\)/);
  assert.match(source, /function openSearchDialog\([^)]*\)[\s\S]*?renderRaids\(\)[\s\S]*?\$\('#searchDialog'\)\.open[\s\S]*?\$\('#searchDialog'\)\.showModal\(\)/);
  assert.match(source, /\$\('#openSearchLobby'\)\.addEventListener\('click', openSearchDialog\)/);
  assert.equal((source.match(/\$\('#openHostLobby'\)\.addEventListener\('click'/g) || []).length, 1);
  assert.equal((source.match(/\$\('#openSearchLobby'\)\.addEventListener\('click'/g) || []).length, 1);

  const refresh = source.slice(source.indexOf('async function refreshHostedLobby()'), source.indexOf('async function loadRaids'));
  assert.match(refresh, /state\.hostedLobbyAvailabilityKnown = false/);
  assert.match(refresh, /hostAvailabilityMessage/);
  assert.doesNotMatch(refresh, /hostLobbyMessage/);
  const render = source.slice(source.indexOf('function renderHostedLobby(status)'), source.indexOf('async function mutateHostedLobby'));
  assert.match(render, /state\.hostedLobbyAvailabilityKnown = true/);
  assert.match(render, /\$\('#hostAvailabilityMessage'\)\.textContent = ''/);
});
