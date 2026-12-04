import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const publicUrl = new URL('../public/', import.meta.url);
const rootUrl = new URL('../', import.meta.url);

async function asset(name) {
  return readFile(new URL(name, publicUrl), 'utf8');
}

test('container configuration exposes secure Web Push settings without embedding secrets', async () => {
  const [dockerfile, compose, example] = await Promise.all([
    readFile(new URL('Dockerfile', rootUrl), 'utf8'),
    readFile(new URL('compose.yaml', rootUrl), 'utf8'),
    readFile(new URL('.env.example', rootUrl), 'utf8')
  ]);
  assert.match(dockerfile, /HOST=0\.0\.0\.0/);
  for (const name of ['HOST', 'PUBLIC_ORIGIN', 'RAIDNOW_COOKIE_SECURE', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'PUSH_ALLOWED_HOSTS']) {
    assert.match(compose, new RegExp(`${name}:`));
    assert.match(example, new RegExp(`^${name}=`, 'm'));
  }
  assert.match(example, /^VAPID_PRIVATE_KEY=$/m);
  assert.doesNotMatch(example, /BEGIN PRIVATE KEY|eyJ[A-Za-z0-9_-]+\./);
});

test('PWA manifest and HTML expose installable Swedish metadata and local icons', async () => {
  const [html, manifestSource, icon192, icon512, apple] = await Promise.all([
    asset('index.html'),
    asset('manifest.webmanifest'),
    readFile(new URL('icons/icon-192.png', publicUrl)),
    readFile(new URL('icons/icon-512.png', publicUrl)),
    readFile(new URL('icons/apple-touch-icon.png', publicUrl))
  ]);
  const manifest = JSON.parse(manifestSource);
  assert.equal(manifest.lang, 'sv');
  assert.equal(manifest.name, 'Raid NOW Lite');
  assert.equal(manifest.short_name, 'Raid NOW');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192' && icon.purpose.includes('maskable')));
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose.includes('maskable')));
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/);
  assert.match(html, /<link rel="icon" href="\/icons\/icon-192\.png">/);
  for (const image of [icon192, icon512, apple]) assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(icon192.length > 1000);
  assert.ok(icon512.length > 1000);
});

test('workflow banner is actor-derived and renderStatus owns its visibility', async () => {
  const source = await asset('app.js');
  const actor = await readFile(new URL('../src/core/autojoin-state-machine.js', import.meta.url), 'utf8');
  assert.match(source, /workflowStatusPresentation\(status\)/);
  assert.match(source, /const leaveRevision = state\.statusRevision/);
  assert.match(source, /mutationStatusDecision\(leaveRevision, state\.statusRevision\)/);
  assert.match(source, /state\.statusRevision = decision\.nextRevision/);
  assert.match(source, /refreshStatusAfterMutation\(\)/);
  assert.doesNotMatch(source, /leaveCompletionPending|renderLeaveCompletion|leaveCompletionDisplay/);
  assert.doesNotMatch(source, /errorTarget/);
  assert.match(actor, /Raid NOW-kön städas innan du kan söka igen/);
  assert.match(actor, /Raiden är avslutad i Lite\. Du kan ändra valen och söka igen\./);
  const renderStatusSource = source.slice(source.indexOf('function renderStatus'), source.indexOf('async function loadProfile'));
  assert.match(renderStatusSource, /statusCard/);
  assert.doesNotMatch(source.slice(0, source.indexOf('function renderStatus')), /statusCard/);
  assert.doesNotMatch(source.slice(source.indexOf('async function loadProfile')), /statusCard/);
});

test('ended raid details switch back to search without a generic internal error', async () => {
  const source = await asset('app.js');
  assert.match(source, /error\.data\?\.code === 'RAID_ENDED'/);
  assert.match(source, /shouldShowEndedRaidNotice\(requestedRaidId, state\.activeRaidId, requestGeneration, state\.activeRaidRequestGeneration\)/);
  assert.match(source, /isActiveRaidRequestCurrent\([\s\S]*?requestedRaidId,[\s\S]*?state\.activeRaidId,[\s\S]*?requestGeneration,[\s\S]*?state\.activeRaidRequestGeneration[\s\S]*?\)/);
  const leaveInvalidations = source.match(/state\.activeRaidRequestGeneration \+= 1/g) || [];
  assert.ok(leaveInvalidations.length >= 2);
  assert.doesNotMatch(source, /\$\('#searchMessage'\)\.textContent = 'Raiden har avslutats\. Sökningen återupptas…'/);
  assert.match(source, /await refreshAutoJoinStatus\(\)/);
});

test('browser periodically reconciles status when an SSE update is missed', async () => {
  const source = await asset('app.js');
  assert.match(source, /async function refreshAutoJoinStatus/);
  assert.match(source, /api\('\/api\/autojoin\/status'\)/);
  assert.match(source, /setInterval\(refreshAutoJoinStatus, 5_000\)/);
  assert.match(source, /applyStatusIfUnchanged\(startRevision, state\.statusRevision, status, renderStatus\)/);
  assert.match(source, /visibilitychange/);
  assert.match(source, /clearInterval\(state\.statusTimer\)/);
});

test('hosted lobby UI exposes semantic creation, guest controls and recovery without browser raid ids', async () => {
  const [html, source, css, helpers] = await Promise.all([asset('index.html'), asset('app.js'), asset('styles.css'), asset('ui-helpers.js')]);
  for (const id of [
    'hostLobbyPanel', 'openHostLobby', 'hostLobbyDialog', 'hostLobbyForm', 'hostPokemon', 'hostPokemonGrid',
    'hostCurrentWeather', 'hostWeatherGrid', 'hostRaidTimeRemaining', 'hostGymColor', 'hostPassType', 'hostMaxUsers', 'hostGuestLevel',
    'hostGuestRating', 'hostWeatherBoosted', 'hostLobbyPlayers', 'startHostedRaid',
    'closeHostedLobby', 'reopenHostedLobby', 'abandonHostedLobby', 'hostLobbyCountdown'
  ]) assert.match(html, new RegExp(`id="${id}"`));
  for (const value of ['neutral', 'valor', 'mystic', 'instinct', 'remote', 'local', 'unknown', 'cloudy', 'all']) {
    assert.match(html, new RegExp(`value="${value}"`));
  }
  assert.doesNotMatch(html, /name="raidId"|id="hostRaidId"/);
  assert.doesNotMatch(html, /id="hostStartDate"|type="datetime-local"/);
  assert.match(html, /data-host-time="under-five"/);
  assert.match(html, /data-host-time="at-least-five"/);
  assert.match(html, /class="host-weather-option[^"]*"[^>]*data-weather="cloudy"/);
  assert.match(html, /class="host-weather-option[^"]*"[^>]*data-weather="rain"/);
  assert.match(source, /root:\s*\$\('#hostPokemonGrid'\)[\s\S]*?selectionMode:\s*'single'/);
  assert.doesNotMatch(source, /renderHostedPokemonOptions|host-pokemon-option|appendShadowBadge/);
  assert.match(source, /timeRemaining:\s*\$\('#hostRaidTimeRemaining'\)\.value/);
  assert.doesNotMatch(source, /hostedWireDate|defaultHostedStartDate/);
  assert.match(source, /ArrowLeft.*ArrowRight.*ArrowUp.*ArrowDown/);
  assert.match(source, /option\.tabIndex = active \? 0 : -1/);
  assert.match(source, /weatherImage\.addEventListener\('error'/);
  assert.match(html, /data-host-time="at-least-five"[^>]*tabindex="0"/);
  assert.match(html, /data-host-time="under-five"[^>]*tabindex="-1"/);
  for (const endpoint of [
    '/api/hosted-lobby', '/api/hosted-lobby/start', '/api/hosted-lobby/reopen', '/api/hosted-lobby/kick',
    '/api/hosted-lobby/close', '/api/hosted-lobby/abandon'
  ]) assert.ok(source.includes(endpoint));
  assert.match(source, /Stäng den nuvarande lobbyn och öppna en ny med samma inställningar\?/);
  assert.match(source, /mutateHostedLobby\('\/api\/hosted-lobby\/reopen',\s*\{ method: 'POST', body: JSON\.stringify\(\{ profile: state\.profile \}\) \}\)/);
  assert.doesNotMatch(source, /Tiden är slut · lobbyn avslutas/);
  assert.match(helpers, /Tiden är slut, men lobbyn är kvar tills du stänger eller öppnar den igen\./);
  assert.match(source, /reopenHostedLobby/);
  assert.match(source, /body:\s*JSON\.stringify\(\{ guestId \}\)/);
  assert.doesNotMatch(source, /JSON\.stringify\(\{[^}]*raidId[^}]*guestId/);
  assert.match(source, /setInterval\(refreshHostedLobby, 5_000\)/);
  assert.match(source, /createStatusOrdering\(\)/);
  assert.match(source, /hostedLobbyOrdering\.captureRead\(\)/);
  assert.match(source, /hostedLobbyOrdering\.beginMutation\(\)/);
  assert.match(source, /hostedLobbyOrdering\.beginMutation\(\);\s*renderHostedLobbyCountdown\(\);/);
  assert.match(source, /hostedLobbyOrdering\.applyRead\(startRevision, status, renderHostedLobby\)/);
  assert.match(source, /hostedLobbyOrdering\.finishMutation\(mutationRevision, status, renderHostedLobby\)/);
  assert.match(source, /const current = hostedLobbyOrdering\.finishMutation\(mutationRevision\)/);
  assert.match(source, /if \(!current\) return \{ stale: true \};\s*renderHostedLobbyCountdown\(\);\s*throw error;/);
  assert.match(source, /if \(!current\) return \{ stale: true \}/);
  assert.match(source, /status\.summary\?\.pokemonName/);
  assert.match(source, /hostedLobbyCountdownPresentation\(state\.hostedLobby\?\.summary\?\.endsAt/);
  assert.match(source, /hostedLobbyExpiryPresentation\(state\.hostedLobby, countdown, hostedLobbyOrdering\.mutationInFlight\)/);
  assert.match(source, /hostedPlayerKickPresentation\(row\.dataset\.kickAvailableAt/);
  assert.match(source, /data-kick-available-at/);
  assert.doesNotMatch(source, /countdown\.textContent\s*=\s*[^;]*(?:Kan kickas om|Kan kickas nu)/);
  assert.match(source, /countdown\.setAttribute\('aria-label', presentation\.kickable \? 'Kan kickas nu' : `Kan kickas om \$\{presentation\.secondsRemaining\} sekunder`\)/);
  assert.match(source, /countdown\.setAttribute\('aria-live', presentation\.kickable \? 'polite' : 'off'\)/);
  const playerCountdownSource = source.slice(source.indexOf('function renderHostedPlayerCountdowns'), source.indexOf('function renderHostedLobbyCountdown'));
  assert.doesNotMatch(playerCountdownSource, /request\(|fetch\(|\/api\//);
  const lobbyCountdownSource = source.slice(source.indexOf('function renderHostedLobbyCountdown'), source.indexOf('function renderActiveRaidCountdown'));
  assert.doesNotMatch(lobbyCountdownSource, /request\(|fetch\(|mutateHostedLobby|\/api\//);
  const hostedLobbySource = source.slice(source.indexOf('function renderHostedLobby(status)'), source.indexOf('async function mutateHostedLobby'));
  assert.ok(hostedLobbySource.indexOf('players.replaceChildren()') < hostedLobbySource.lastIndexOf('renderHostedLobbyCountdown()'));
  assert.match(source, /setInterval\(renderHostedLobbyCountdown, 1_000\)/);
  assert.match(html, /id="activeRaidCountdown"/);
  assert.match(source, /hostedLobbyCountdownPresentation\(state\.activeRaidEndsAt/);
  assert.match(source, /setInterval\(renderActiveRaidCountdown, 1_000\)/);
  const closeBrowserResourcesSource = source.slice(source.indexOf('function closeBrowserResources()'), source.indexOf('function resumeBrowserResources()'));
  assert.match(closeBrowserResourcesSource, /clearInterval\(state\.activeRaidCountdownTimer\)/);
  assert.match(css, /\.host-lobby-dialog-card\{[^}]*overflow-y:auto/);
  assert.match(css, /\.host-player-name\{[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.host-player-row\{[^}]*min-width:0/);
  assert.match(css, /@media\(max-width:390px\)\{[^}]*\.active-raid-heading \.actions\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.host-pokemon-picker\{/);
  assert.doesNotMatch(css, /\.host-pokemon-(?:grid|option)/);
  assert.match(css, /\.host-weather-grid\{/);
  assert.match(css, /\.host-lobby-dialog-card\{[^}]*width:auto;[^}]*min-width:0/);
  assert.match(css, /\.host-lobby-time-control\{[^}]*min-width:0/);
  assert.match(css, /#reopenHostedLobby\{[^}]*max-width:100%/);
  assert.match(css, /@media\(max-width:390px\)\{[^}]*\.host-lobby-time-control\{[^}]*width:100%/);
  assert.doesNotMatch(css, /\.host-lobby-dialog-card\{[^}]*width:(?:720px|min\(|calc\()/);
  assert.doesNotMatch(css, /\.host-lobby-dialog-card\{[^}]*(?:max-width:none|overflow-x:hidden)/);
});

test('hosted and joined lobby views use one shared player-card renderer', async () => {
  const source = await asset('app.js');
  assert.match(source, /function createLobbyPlayerRow\(player,/);
  assert.equal((source.match(/createLobbyPlayerRow\(player/g) || []).length, 3);
  const hosted = source.slice(source.indexOf('function renderHostedLobby(status)'), source.indexOf('async function mutateHostedLobby'));
  const joined = source.slice(source.indexOf('async function loadActiveRaid()'), source.indexOf('function updateActiveRaidPolling'));
  assert.match(hosted, /createLobbyPlayerRow\(player,/);
  assert.match(joined, /createLobbyPlayerRow\(player\)/);
  assert.doesNotMatch(joined, /document\.createElement\('div'\); row\.className = 'player-row'/);
  assert.doesNotMatch(hosted, /document\.createElement\('article'\); row\.className = 'host-player-row'/);
});

test('shared picker raid cards visibly identify Shadow Pokemon', async () => {
  const [source, css, icon] = await Promise.all([asset('pokemon-picker.js'), asset('styles.css'), asset('icons/shadow.svg')]);
  assert.match(source, /if \(boss\.shadow === true\)/);
  assert.match(source, /shadow\.src = SHADOW_ICON_URL/);
  assert.match(source, /shadow\.addEventListener\('error',[\s\S]*?shadow\.src = '\/icons\/shadow\.svg'/);
  assert.match(source, /shadow\.alt = ''/);
  assert.match(source, /parts\.push\('Shadow'\)/);
  assert.doesNotMatch(source, /shadow\.textContent = 'Shadow'/);
  assert.match(css, /\.shadow-icon\{/);
  assert.match(icon, /<svg/);
});

test('service worker caches only an explicit shell and bypasses APIs, SSE, mutations, and external images', async () => {
  const source = await asset('service-worker.js');
  assert.match(source, /raidnow-shell-v37/);
  assert.doesNotMatch(source, /raidnow-shell-v36/);
  assert.match(source, /const SHELL_ASSETS = \[/);
  assert.match(source, /'\/pokemon-picker\.js'/);
  assert.match(source, /'\/search-picker-integration\.js'/);
  assert.match(source, /'\/host-picker-integration\.js'/);
  assert.match(source, /'\/utc-instant\.js'/);
  assert.match(source, /'\/hosted-friend-storage\.js'/);
  assert.match(source, /'\/icons\/shadow\.svg'/);
  assert.doesNotMatch(source, /media\.pokemongo-get\.com|shiny_icon\.png/);
  assert.match(source, /request\.method !== 'GET'/);
  assert.match(source, /url\.origin !== self\.location\.origin/);
  assert.match(source, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(source, /event\.respondWith\(networkFirstNavigation/);
  assert.match(source, /caches\.delete/);
  assert.doesNotMatch(source, /cache\.put\([^\n]*(api|events)/i);
});

test('notification setup requires a direct tap, registers push with the server, and includes iOS guidance', async () => {
  const [html, source] = await Promise.all([asset('index.html'), asset('app.js')]);
  assert.match(html, /iOS\/iPadOS 16\.4\+/);
  assert.match(html, /hemskärmen/i);
  assert.match(html, /id="installButton"/);
  assert.match(source, /beforeinstallprompt/);
  assert.match(source, /installPrompt\.prompt\(\)/);
  assert.match(source, /navigator\.serviceWorker\.register\('\/service-worker\.js'\)/);
  assert.match(source, /pushManager\.subscribe/);
  assert.match(source, /\/api\/push\/config/);
  assert.match(source, /\/api\/push\/subscriptions/);
  const click = source.indexOf("$('#notificationButton').addEventListener('click'");
  const permission = source.indexOf('Notification.requestPermission()');
  assert.ok(click >= 0 && permission > click);
  assert.doesNotMatch(source.slice(0, click), /Notification\.requestPermission/);
  assert.doesNotMatch(source, /new Notification\(/);
});

test('browser UI exposes local boss search, trainer identity, and safe reset controls', async () => {
  const html = await asset('index.html');
  const source = await asset('app.js');
  assert.match(html, /id="bossSearch"/);
  assert.match(html, /id="trainerNameLabel"/);
  assert.match(html, /id="resetBrowser"/);
  assert.match(html, /Återställ denna webbläsare/);
  assert.match(html, /id="abandonSearch"/);
  assert.match(html, /Glöm sökningen lokalt/);
  assert.match(source, /\/api\/autojoin\/abandon/);
  assert.match(source, /eventuell.*Raid NOW-kö/is);
  assert.match(html, /id="activeSelection"/);
  assert.match(html, /Populärast just nu/);
  assert.match(html, /id="popularRaidGrid"/);
  for (const id of ['hostRating', 'hostCountry', 'weatherBoost', 'hostLevel']) assert.match(html, new RegExp(`id="${id}"`));
  const filterDialog = html.slice(html.indexOf('id="filterDialog"'));
  assert.match(filterDialog, /<option value="0">TL 5\+<\/option>/);
  assert.doesNotMatch(filterDialog, /<option value="5">TL 5\+<\/option>/);
  assert.doesNotMatch(html, /guest6|6 eller fler|Invite 6/i);
});

test('profile dialog lazily exposes history and blocked trainers', async () => {
  const [html, source, css] = await Promise.all([
    asset('index.html'),
    asset('app.js'),
    asset('styles.css')
  ]);
  for (const id of ['showProfileHistory', 'showProfileBlocks', 'profileHistoryPanel', 'joinedHistoryList', 'kickedHistoryList', 'profileBlocksPanel', 'blockedTrainerList']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(source, /\/api\/profile\/history/);
  assert.match(source, /\/api\/profile\/blocks/);
  assert.match(source, /document\.createElement/);
  assert.match(source, /\.textContent =/);
  assert.match(css, /profile-history-card/);
  assert.match(css, /profile-panel/);
  assert.match(css, /blocked-trainer-card strong\{min-width:0;overflow-wrap:anywhere\}/);
});

test('shared picker boss cards are compact, omit Japanese labels, and use a local Dynamax icon', async () => {
  const [appSource, pickerSource, css, icon] = await Promise.all([
    asset('app.js'),
    asset('pokemon-picker.js'),
    asset('styles.css'),
    asset('icons/dynamax.svg')
  ]);
  assert.match(appSource, /popularBosses\(state\.catalog, 5\)/);
  assert.match(pickerSource, /waitingCount/);
  assert.match(pickerSource, /\/icons\/dynamax\.svg/);
  assert.doesNotMatch(pickerSource, /description\.textContent = \(boss\.pokemon/);
  assert.match(css, /grid-template-columns:repeat\(auto-fill,minmax\(150px,1fr\)\)/);
  assert.match(icon, /<svg/);
});

test('shared picker boss cards show shiny eligibility and available hundo CP values', async () => {
  const [source, css] = await Promise.all([
    asset('pokemon-picker.js'),
    asset('styles.css')
  ]);
  assert.match(source, /boss\.shinyAvailable/);
  assert.match(source, /boss\.maxCP20/);
  assert.match(source, /boss\.maxCP25/);
  assert.match(source, /shiny-badge/);
  assert.match(source, /shiny\.src = SHINY_ICON_URL/);
  assert.match(source, /shiny\.alt = ''/);
  assert.match(source, /shiny\.title = 'Shiny tillgänglig'/);
  assert.match(source, /shiny\.addEventListener\('error',[\s\S]*?shiny\.hidden = true/);
  assert.match(source, /boss-cp/);
  assert.match(source, /Hundo CP utan väderboost/);
  assert.match(source, /Hundo CP med väderboost/);
  assert.match(css, /\.shiny-badge/);
  assert.match(css, /\.boss-cp/);
});

test('hosted player identity is a native browser-local friend toggle without visible button chrome', async () => {
  const [source, css] = await Promise.all([asset('app.js'), asset('styles.css')]);
  assert.match(source, /from '\.\/hosted-friend-storage\.js'/);
  assert.doesNotMatch(source, /identity\.setAttribute\('aria-label'/);
  assert.doesNotMatch(source, /identity\.tabIndex|identity\.setAttribute\('tabindex'/);
  assert.doesNotMatch(source, /friendMarkKeyAction|identity\.addEventListener\('keydown'/);
  assert.match(source, /const identity = document\.createElement\('button'\)/);
  assert.match(source, /identity\.type = 'button'/);
  assert.match(source, /identity\.setAttribute\('aria-pressed', friendPresentation\.ariaPressed\)/);
  assert.match(source, /friendState\.className = 'host-player-friend-state sr-only'/);
  assert.match(source, /toggleHostedFriendMark\(localStorage, state\.hostedFriendRaidId, player\.id\)/);
  assert.match(source, /badgeText/);
  const playerRow = source.slice(source.indexOf('function createLobbyPlayerRow'), source.indexOf('function renderHostedPlayerCountdowns'));
  const kickHandler = playerRow.slice(playerRow.indexOf("kick.addEventListener('click'"));
  assert.doesNotMatch(kickHandler, /toggleHostedFriendMark|toggleFriendMark/);
  assert.match(css, /\.host-player-row\.friend-request-sent\{/);
  assert.match(css, /\.lobby-player-identity\{/);
  assert.match(css, /\.lobby-player-identity:focus-visible\{/);
  assert.match(css, /\.sr-only\{/);
  assert.match(css, /\.host-player-row>button\[data-host-kick\]\{/);
  assert.match(css, /@media\(max-width:390px\)[\s\S]*?\.lobby-player-identity,\.host-player-row>button\[data-host-kick\]\{[^}]*width:100%/);
});

test('browser app loads the full catalog and owns selection/reset lifecycle locally', async () => {
  const source = await asset('app.js');
  assert.match(source, /\/api\/raids\?rank=0/);
  assert.match(source, /reconcileSelection/);
  assert.match(source, /catalogForWorkerView/);
  assert.match(source, /const active = Boolean\(activeServerSelection\(\)\)/);
  assert.match(source, /createPokemonPicker/);
  assert.match(source, /searchPokemonPicker\.setCatalog\(searchCatalog\)/);
  assert.match(source, /const reconciledIds = searchPokemonPicker\.setSelectedIds\(selectedIds\)/);
  assert.match(source, /nextStaleWarningCount/);
  assert.match(source, /staleWarningCount:\s*0/);
  assert.match(source, /loadRaids\(\{ dismissStaleWarning: true \}\)/);
  assert.match(source, /saveLocalSelection/);
  assert.match(source, /clearLocalSelection/);
  assert.match(source, /clearLocalProfile/);
  assert.match(source, /\/api\/session\/reset/);
  assert.match(source, /createBrowserResetController/);
  assert.match(source, /suspend:\s*closeBrowserResources/);
  assert.match(source, /resume:\s*resumeBrowserResources/);
  assert.match(source, /events\.close\(\)/);
});

test('browser UI is anonymous-only and keeps raid-load errors visible without credential recovery', async () => {
  const [html, source, serverSource] = await Promise.all([
    asset('index.html'),
    asset('app.js'),
    readFile(new URL('../src/app.js', import.meta.url), 'utf8')
  ]);
  const init = source.slice(source.indexOf('async function init()'));
  assert.match(init, /await loadProfile\(\);\s*await loadRaids\(\);/);
  assert.match(source, /Kunde inte hämta raider:/);
  assert.doesNotMatch(serverSource, /hasToken[^\n]*return sendJson\(response, 401/);
  assert.doesNotMatch(html, /copy\(document\.querySelector/);
  for (const forbidden of ['connectionDialog', 'sessionForm', 'loginForm', '/api/login', '/api/session/import']) {
    assert.equal(html.includes(forbidden), false);
    assert.equal(source.includes(forbidden), false);
  }
  assert.doesNotMatch(source, /showModal\(\)[^\n]*(session|login)|connectionDialog[^\n]*showModal/i);
  assert.doesNotMatch(`${html}\n${source}`, /session-token|befintlig session-token|logga in med konto|lösenord|avancerad återställning/i);
});

test('browser copy control exposes a selectable grouped code and safe fallback', async () => {
  const [html, source] = await Promise.all([asset('index.html'), asset('app.js')]);
  assert.match(html, /id="activeRaidCode"/);
  assert.match(html, />Hostens trainer code</);
  assert.match(html, /class="trainer-code"/);
  assert.match(source, /qr\?\.grouped/);
  assert.match(source, /const button = event\.currentTarget;/);
  assert.doesNotMatch(source, /await copyText\(code\);\s*\n\s*event\.currentTarget/);
  assert.match(source, /execCommand\('copy'\)/);
  assert.match(source, /Kopiering misslyckades.*markera koden/);
});

test('matched raid UI keeps copy and exposes an accessible local QR dialog', async () => {
  const [html, source, css, helpers] = await Promise.all([
    asset('index.html'),
    asset('app.js'),
    asset('styles.css'),
    asset('ui-helpers.js')
  ]);
  assert.match(html, /id="copyCode"/);
  assert.match(html, /id="readyRaid"/);
  assert.match(html, />Redo</);
  assert.match(html, /id="showQrCode"/);
  assert.match(html, />Visa QR-kod</);
  assert.match(html, /<dialog id="trainerCodeQrDialog"/);
  assert.match(html, /id="trainerCodeQrImage"/);
  assert.match(html, /id="trainerCodeQrFallback"/);
  assert.match(html, /id="copyQrCode"/);
  assert.match(html, /id="activeRaidQrImage"/);
  assert.match(html, /class="active-raid-qr"/);
  assert.match(source, /createTrainerCodeQrController/);
  assert.match(source, /activeRaidQrImage/);
  assert.match(source, /lobbyPlayerPresentation/);
  assert.match(helpers, /player\.rating/);
  assert.match(helpers, /countryFlag/);
  assert.match(helpers, /formatRaidRating/);
  assert.match(helpers, /Raid NOW-rating/);
  assert.match(source, /setHostTrainerCode\(details\.raid\.rpl_code\)/);
  assert.match(source, /\/api\/active-raid\/ready/);
  assert.match(source, /error\.data\?\.retryAllowed === false/);
  assert.match(source, /readyRaid/);
  assert.match(source, /isValidTrainerCode\(details\.raid\.rpl_code\)/);
  assert.match(source, /state\.activeRaidId !== raidId/);
  const pollingSource = source.slice(source.indexOf('function updateActiveRaidPolling'), source.indexOf('function applySelectionPreferences'));
  const renderStatusSource = source.slice(source.indexOf('function renderStatus'), source.indexOf('async function loadProfile'));
  assert.match(pollingSource, /readyRaid'\)\.disabled = true/);
  assert.doesNotMatch(renderStatusSource, /readyRaid'\)\.disabled = true/);
  assert.doesNotMatch(source, /setHostTrainerCode\(status\.raid\.rpl_code\)/);
  assert.match(source, /setHostTrainerCode\(null\)/);
  assert.doesNotMatch(source, /state\.profile\.trainerCode[^\n]*createTrainerCodeQr/);
  assert.match(css, /@media\(min-width:801px\)\{[\s\S]*?\.active-raid-qr\{display:flex/);
  assert.match(css, /@media\(max-width:520px\)\{[\s\S]*?\.player-row\{align-items:flex-start;flex-direction:column/);
});

test('unknown raid recovery has a leave control outside confirmed matched details', async () => {
  const [html, source] = await Promise.all([asset('index.html'), asset('app.js')]);
  assert.match(html, /id="recoverLeaveRaid"/);
  assert.match(html, /Lämna och återställ raid/);
  assert.match(source, /activeRaidPresentation\(status\)/);
  assert.match(source, /recoveryRaid/);
});

test('production files contain no external QR image service URL', async () => {
  const roots = [new URL('../public/', import.meta.url), new URL('../src/', import.meta.url)];
  const files = [];
  async function collect(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
      if (entry.isDirectory()) await collect(url);
      else files.push(url);
    }
  }
  for (const root of roots) await collect(root);
  const production = (await Promise.all(files.map((file) => readFile(file, 'utf8')))).join('\n');
  assert.doesNotMatch(production, /api\.qrserver\.com|quickchart\.io\/qr|chart\.googleapis\.com/i);
});

test('the vendored QR browser module is served with a JavaScript MIME type', async () => {
  const serverSource = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(serverSource, /'\.mjs':\s*'text\/javascript; charset=utf-8'/);
});

test('320px cascade keeps picker controls within the viewport and trainer identity visible', async () => {
  const css = await asset('styles.css');
  const tabletRule = css.lastIndexOf('@media(max-width:800px)');
  const mobileRule = css.lastIndexOf('@media(max-width:390px)');

  assert.ok(tabletRule >= 0, 'expected a <=800px picker rule');
  assert.ok(mobileRule > tabletRule, 'the final <=390px rule must follow the final <=800px rule');

  const mobileCss = css.slice(mobileRule);
  assert.match(mobileCss, /\.search-dialog \.toolbar\{[^}]*grid-template-columns:1fr/);
  assert.match(mobileCss, /\.search-dialog \.toolbar input\[type=search\]\{[^}]*grid-column:auto/);
  assert.match(mobileCss, /\.search-dialog \.quick-actions\{[^}]*flex-direction:column/);
  assert.match(mobileCss, /\.search-dialog \.quick-actions button\{[^}]*width:100%/);
  assert.match(css, /\.header-actions\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.header-actions \.icon-text-button\{[^}]*min-width:0[^}]*overflow:hidden/);
  assert.match(css, /\.trainer-name\{[^}]*display:inline-block[^}]*min-width:12px[^}]*max-width:/);
  assert.doesNotMatch(css, /\.trainer-name\{[^}]*display:none/);
  assert.match(css, /\.trainer-code\{[^}]*user-select:text/);
});
