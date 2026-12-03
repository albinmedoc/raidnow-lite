import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

class FakeEvent {
  constructor(type, { bubbles = true, key = '' } = {}) {
    this.type = type;
    this.bubbles = bubbles;
    this.key = key;
    this.defaultPrevented = false;
    this.propagationStopped = false;
    this.target = null;
    this.currentTarget = null;
  }

  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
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
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.parentElement = null;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.className = '';
    this.classList = new FakeClassList(this);
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.type = '';
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }

  prepend(child) {
    child.parentElement = this;
    this.children.unshift(child);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      this.dataset[key] = String(value);
    }
  }

  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatchEvent(event) {
    if (!event.target) event.target = this;
    event.currentTarget = this;
    for (const listener of this.listeners.get(event.type) || []) listener.call(this, event);
    if (event.bubbles && !event.propagationStopped && this.parentElement) this.parentElement.dispatchEvent(event);
    return !event.defaultPrevented;
  }

  click() {
    if (!this.disabled) this.dispatchEvent(new FakeEvent('click'));
  }

  press(key) {
    const down = new FakeEvent('keydown', { key });
    this.dispatchEvent(down);
    if (key === ' ') this.dispatchEvent(new FakeEvent('keyup', { key }));
    if (!down.defaultPrevented && (key === 'Enter' || key === ' ')) this.click();
  }

  matches(selector) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const match = selector.match(/^([a-z]+)(?:\.([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i);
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

  get innerText() {
    return `${this.textContent}${this.children.map((child) => child.innerText).join('')}`;
  }
}

const document = { createElement: (tagName) => new FakeElement(tagName) };

async function loadCreateLobbyPlayerRow() {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function createLobbyPlayerRow');
  const end = source.indexOf('\nfunction renderHostedPlayerCountdowns', start);
  assert.ok(start >= 0 && end > start, 'createLobbyPlayerRow source must be present');
  const functionSource = source.slice(start, end);
  const lobbyPlayerPresentation = () => ({
    trainerName: 'DemoGuest',
    isMe: false,
    countryFlag: '🇸🇪',
    countryCode: 'se',
    levelText: 'TL 47',
    rating: { text: '4★', title: 'Raid NOW-rating 4 av 5' },
    ready: true
  });
  const friendMarkPresentation = (marked) => ({
    marked: marked === true,
    ariaPressed: String(marked === true),
    badgeText: marked === true ? 'Vänförfrågan skickad' : 'Markera vänförfrågan'
  });
  return Function(
    'document',
    'lobbyPlayerPresentation',
    'friendMarkPresentation',
    'friendMarkKeyAction',
    `${functionSource}; return createLobbyPlayerRow;`
  )(document, lobbyPlayerPresentation, friendMarkPresentation, (key) => key === 'Enter' || key === ' ');
}

function hostedPlayer() {
  return { id: 'guest-1', trainerName: 'DemoGuest', canKick: true, kickAvailableAt: '2026-12-03T12:00:00.000Z' };
}

test('hosted player details stay ordinary accessible content beside a native friend toggle', async () => {
  const createLobbyPlayerRow = await loadCreateLobbyPlayerRow();
  const row = createLobbyPlayerRow(hostedPlayer(), { hosted: true, kickAllowed: true, onFriendToggle: () => true });
  const identity = row.querySelector('.lobby-player-identity');
  const friendButton = row.querySelector('button.host-player-friend-control');
  const countdown = row.querySelector('.host-player-kick-countdown');

  assert.ok(identity);
  assert.equal(identity.getAttribute('role'), null);
  assert.equal(identity.getAttribute('aria-label'), null);
  assert.equal(identity.getAttribute('aria-pressed'), null);
  assert.equal(identity.hasAttribute('tabindex'), false);
  assert.match(identity.innerText, /DemoGuest/);
  assert.match(identity.innerText, /TL 47/);
  assert.match(identity.innerText, /4★/);
  assert.ok(countdown);
  assert.equal(countdown.getAttribute('role'), 'status');

  assert.ok(friendButton);
  assert.equal(friendButton.tagName, 'BUTTON');
  assert.equal(friendButton.type, 'button');
  assert.equal(friendButton.getAttribute('aria-pressed'), 'false');
  assert.match(friendButton.innerText, /Markera vänförfrågan/);
});

test('hosted friend controls toggle once per pointer or native keyboard activation and Kicka never toggles', async () => {
  const createLobbyPlayerRow = await loadCreateLobbyPlayerRow();
  let toggles = 0;
  let marked = false;
  let kicks = 0;
  const row = createLobbyPlayerRow(hostedPlayer(), {
    hosted: true,
    kickAllowed: true,
    onFriendToggle: () => {
      toggles += 1;
      marked = !marked;
      return marked;
    },
    onKick: () => { kicks += 1; }
  });
  const identity = row.querySelector('.lobby-player-identity');
  const friendButton = row.querySelector('button.host-player-friend-control');
  const kickButton = row.querySelector('button[data-host-kick]');

  identity.click();
  assert.equal(toggles, 1);
  friendButton.click();
  assert.equal(toggles, 2);
  friendButton.press('Enter');
  assert.equal(toggles, 3);
  friendButton.press(' ');
  assert.equal(toggles, 4);
  kickButton.click();
  assert.equal(toggles, 4);
  assert.equal(kicks, 1);
});
