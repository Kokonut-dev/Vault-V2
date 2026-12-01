/**
 * Queue panel, Liked Songs (which replaced Favourites) and the /favourites
 * redirect, in a DOM.
 *
 *   - The queue opens from any [data-queue-toggle] button, from Q (the
 *     `vault:queue-toggle` event) and from "Show queue" on the toast; it
 *     shows Now playing / Next up / Played, reorders with Alt+↑/↓, removes,
 *     and Clear can be undone. "Add to queue" no longer pops it open.
 *   - Films can't be queued (the audio player can't play them).
 *   - Liked Songs lists the songs and, under "Also liked", the films and
 *     other things you hearted, so nothing from Favourites is lost.
 *   - /favourites lands on /liked; the sidebar has no Favourites entry.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const JS_ROOT = pathToFileURL(path.join(__dirname, '..', '..', 'docs', 'js')).href + '/';

function installDom(url = 'http://localhost:4000/liked') {
  const dom = new JSDOM('<!doctype html><html><body><button id="mini-queue" data-queue-toggle aria-expanded="false">Queue</button><div id="view-container"></div></body></html>', {
    url,
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.sessionStorage = dom.window.sessionStorage;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.Event = dom.window.Event;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Element = dom.window.Element;
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.scrollTo = () => {};
  localStorage.setItem('vault_media_token', 'test-media-token');
  window.VAULT_CONFIG = { apiBaseUrl: 'http://localhost:4000', basePath: '' };
  return dom;
}

const song = (id, title, duration = 60) => ({ id, type: 'music', title, artist: 'Artist', album: 'Album', duration, filename: `${id}.mp3`, path: `/music/${id}.mp3` });
const songs = [song('s1', 'One'), song('s2', 'Two'), song('s3', 'Three'), song('s4', 'Four')];
const film = { id: 'f1', type: 'movie', title: 'A Film', filename: 'film.mp4', path: '/movies/film.mp4' };

const titles = (selector) => [...document.querySelectorAll(`${selector} .queue-item-title`)].map((el) => el.textContent.trim());

test('queue panel: sections, open/close, reorder, remove, clear + undo, add-to-queue toast', async () => {
  installDom();
  const { store } = await import(`${JS_ROOT}store.js`);
  const { initQueuePanel, isQueueOpen } = await import(`${JS_ROOT}components/queuePanel.js`);
  initQueuePanel();

  // Empty: opens (Q → vault:queue-toggle) and explains how to fill it.
  store.set('queue', [], true);
  store.set('queueIndex', -1, true);
  window.dispatchEvent(new CustomEvent('vault:queue-toggle'));
  assert.equal(isQueueOpen(), true);
  assert.match(document.querySelector('.queue-empty').textContent, /Play next/);
  assert.equal(document.getElementById('mini-queue').getAttribute('aria-expanded'), 'true');
  window.dispatchEvent(new CustomEvent('vault:escape'));
  assert.equal(isQueueOpen(), false, 'Escape closes it');

  // Playing Two out of four.
  store.set('queue', songs, true);
  store.set('queueIndex', 1, true);
  document.getElementById('mini-queue').click();
  assert.equal(isQueueOpen(), true, 'the player-bar button opens it');
  assert.deepEqual(titles('.queue-item-current'), ['Two']);
  assert.deepEqual(titles('.queue-item-next'), ['Three', 'Four']);
  assert.deepEqual(titles('.queue-item-played'), ['One']);
  assert.ok(document.querySelector('.queue-item-current [data-np-slot]'), 'now-playing bars go in front of the title');
  assert.equal(document.querySelector('.queue-item-current .queue-remove'), null, 'the playing song has no remove button');

  // Alt+↓ moves an upcoming song and keeps focus on it.
  const first = document.querySelector('.queue-item-next .queue-item-main');
  first.focus();
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
  assert.deepEqual(titles('.queue-item-next'), ['Four', 'Three']);
  assert.equal(document.activeElement.closest('.queue-item').querySelector('.queue-item-title').textContent.trim(), 'Three');
  assert.equal(store.get('queueIndex'), 1, 'the playing song stays put');

  // Remove.
  document.querySelector('.queue-item-next [data-remove]').click();
  assert.deepEqual(titles('.queue-item-next'), ['Three']);

  // Clear Next up, then Undo.
  document.getElementById('queue-clear').click();
  assert.deepEqual(titles('.queue-item-next'), []);
  assert.deepEqual(store.get('queue').map((s) => s.id), ['s1', 's2'], 'played + current are kept');
  [...document.querySelectorAll('.toast-action')].pop().click();
  assert.deepEqual(titles('.queue-item-next'), ['Three']);

  // Clicking an upcoming song plays it from the queue.
  let played = null;
  window.addEventListener('vault:play', (e) => { played = e.detail; }, { once: true });
  document.querySelector('.queue-item-next .queue-item-main').click();
  assert.equal(played.item.id, 's3');
  assert.equal(played.index, 2);

  // Close, then "Add to queue": it does NOT pop open; the toast offers it.
  document.getElementById('queue-close').click();
  assert.equal(isQueueOpen(), false);
  window.dispatchEvent(new CustomEvent('vault:queue', { detail: { item: songs[3], next: true } }));
  assert.equal(isQueueOpen(), false, 'queueing a song does not open the panel by itself');
  assert.equal(store.get('queue')[store.get('queueIndex') + 1].id, 's4', 'Play next goes right after the current song');
  const show = [...document.querySelectorAll('.toast-action')].find((b) => /Show queue/.test(b.textContent));
  assert.ok(show, 'the toast has a Show queue button');
  show.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(isQueueOpen(), true);

  // Films can't go in the audio queue.
  const before = store.get('queue').length;
  window.dispatchEvent(new CustomEvent('vault:queue', { detail: { item: film, next: false } }));
  assert.equal(store.get('queue').length, before);
});

test('Liked Songs lists liked songs and, under "Also liked", the other things you hearted', async () => {
  installDom();
  const { store } = await import(`${JS_ROOT}store.js`);
  const { renderLiked } = await import(`${JS_ROOT}views/liked.js`);
  store.set('library', [...songs, film]);
  store.set('favourites', ['s1', 'f1', 's3']);
  const container = document.getElementById('view-container');
  renderLiked(container);

  assert.match(container.querySelector('.liked-meta').textContent, /2 songs/);
  assert.ok(container.querySelector('.liked-cover .liked-disc .liked-label svg'), 'the record cover with the heart label');
  const others = container.querySelector('.liked-others');
  assert.ok(others, 'Also liked section');
  assert.match(others.textContent, /A Film/);

  store.set('favourites', ['s1']);
  assert.equal(container.querySelector('.liked-others'), null, 'no section when only songs are liked');
});

test('/favourites redirects to /liked and the sidebar has no Favourites entry', async () => {
  installDom('http://localhost:4000/favourites?x=1');
  const { Router } = await import(`${JS_ROOT}router.js`);
  const router = new Router();
  let rendered = null;
  router.addRoute('/liked', () => { rendered = '/liked'; });
  router.addRedirect('/favourites', '/liked');
  await router.handleRoute();
  assert.equal(rendered, '/liked');
  assert.equal(window.location.pathname, '/liked');
  assert.equal(window.location.search, '?x=1', 'the query string is kept');
  assert.equal(router.currentRoute, '/liked');

  const sidebarSource = require('node:fs').readFileSync(path.join(__dirname, '..', '..', 'docs', 'js', 'components', 'sidebar.js'), 'utf8');
  assert.doesNotMatch(sidebarSource, /route: '\/favourites'/);
  assert.match(sidebarSource, /route: '\/liked'/);
});
