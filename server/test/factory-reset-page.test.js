/**
 * Settings → Delete all data, in jsdom against the shapes
 * GET/POST /api/server/factory-reset send: the button stays disabled until
 * the password and DELETE are typed, the authenticator field only shows when
 * two-step sign-in is on, Cancel in the final dialog really cancels, server
 * field errors appear next to the field, a successful run signs this browser
 * out and waits for the restart, and non-admins get a read-only notice.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const docs = (...p) => pathToFileURL(path.join(__dirname, '..', '..', 'docs', 'js', ...p)).href;

async function until(fn, ms = 4000, label = '') {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out ${label}`);
    await new Promise(r => setTimeout(r, 15));
  }
}

const dom = new JSDOM('<!doctype html><html><body><main id="host"></main></body></html>', { url: 'http://localhost:4000/settings', pretendToBeVisual: true });
const w = dom.window;
Object.assign(globalThis, { window: w, document: w.document, localStorage: w.localStorage, CustomEvent: w.CustomEvent, HTMLElement: w.HTMLElement, Node: w.Node, MutationObserver: w.MutationObserver });
globalThis.CSS = w.CSS || { escape: s => String(s) };
Object.defineProperty(globalThis, 'navigator', { value: w.navigator, configurable: true });
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
w.matchMedia = globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
w.VAULT_CONFIG = { apiBaseUrl: 'http://localhost:4000', basePath: '' };

// The page waits for the server to go down and come back after a restart;
// answer "down" once, then "up".
let healthCalls = 0;
globalThis.fetch = async (url) => {
  if (String(url).includes('/api/health')) {
    healthCalls += 1;
    if (healthCalls === 1) throw new TypeError('Failed to fetch');
    return new Response('{"status":"ok"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const dialog = () => document.querySelector('.modal-backdrop');
const plan = (over = {}) => ({
  deletes: [
    { path: '/srv/vault/config.json', label: 'Settings (config.json)' },
    { path: '/srv/vault/data', label: 'Profiles, accounts, history, playlists, trash and backups' },
  ],
  blocked: [],
  kept: [
    { path: '/srv/vault/media', label: 'Media folder' },
    { path: '/mnt/films', label: 'Library folder' },
    { path: '/srv/vault/bin', label: 'Helper programs (ffmpeg)' },
  ],
  supervised: true,
  totpRequired: false,
  confirmWord: 'DELETE',
  ...over,
});

function type(input, value) {
  input.value = value;
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
}

async function mount(api, setup) {
  const { resetSection } = await import(docs('views', 'settings', 'reset.js'));
  setup(api);
  const host = document.getElementById('host');
  host.innerHTML = '';
  const node = resetSection({ select: () => {} });
  host.append(node);
  return node;
}

test('Delete all data: guarded form, final confirm, field errors, then restart into setup', async () => {
  const { api } = await import(docs('api.js'));
  const calls = [];
  let answer = null;
  const s = await mount(api, (a) => {
    a.factoryResetPlan = async () => plan();
    a.factoryReset = async (body) => { calls.push(body); return answer(body); };
  });

  await until(() => s.querySelector('[data-kept] code'), 2000, 'plan painted');
  assert.match(s.querySelector('[data-kept]').textContent, /\/srv\/vault\/media/);
  assert.match(s.querySelector('[data-kept]').textContent, /\/mnt\/films/);
  assert.match(s.querySelector('.reset-details').textContent, /\/srv\/vault\/data/);

  const password = s.querySelector('#reset-password');
  const confirmInput = s.querySelector('#reset-confirm');
  const button = s.querySelector('#reset-start');
  assert.equal(s.querySelector('#reset-totp').closest('.setting-row').hidden, true, 'no authenticator field without two-step sign-in');
  assert.equal(button.disabled, true);
  type(password, 'secret');
  assert.equal(button.disabled, true, 'still needs DELETE');
  type(confirmInput, 'delete');
  assert.equal(button.disabled, true, 'lower-case is not enough');
  type(confirmInput, 'DELETE');
  assert.equal(button.disabled, false);

  // Cancel in the final dialog deletes nothing.
  s.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await until(dialog, 2000, 'confirm dialog');
  assert.match(dialog().textContent, /can’t be undone/);
  dialog().querySelector('[id$="-cancel"]').click();
  await until(() => !dialog(), 3000, 'dialog closed');
  assert.equal(calls.length, 0, 'Cancel still deleted');

  // A wrong password comes back as a field error next to the password.
  answer = () => { throw Object.assign(new Error('That password is not right'), { status: 400, code: 'WRONG_PASSWORD', fields: { password: 'That password is not right' } }); };
  s.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await until(dialog, 2000, 'confirm dialog again');
  dialog().querySelector('[id$="-ok"]').click();
  await until(() => calls.length === 1, 2000, 'request sent');
  await until(() => document.getElementById('reset-password-error'), 2000, 'field error');
  await until(() => !dialog(), 3000, 'dialog closed');
  assert.equal(password.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(calls[0], { password: 'secret', totpCode: undefined, confirm: 'DELETE' });

  // The right password: this browser is signed out and the page waits for the restart.
  localStorage.setItem('vault_token', 'old-token');
  answer = () => ({ resetting: true, restarting: true });
  type(password, 'right');
  s.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await until(dialog, 2000, 'confirm dialog third time');
  dialog().querySelector('[id$="-ok"]').click();
  await until(() => calls.length === 2, 2000, 'second request');
  assert.equal(localStorage.getItem('vault_token'), null, 'the old sign-in is removed');
  assert.equal(password.value, '', 'the password is cleared from the page');
  await until(() => /All Vault data was deleted/.test(s.textContent), 8000, 'done message');
  assert.ok(s.querySelector('[data-reload]'), 'offers to go to setup');
});

test('with two-step sign-in, the code is required and sent', async () => {
  const { api } = await import(docs('api.js'));
  const calls = [];
  const s = await mount(api, (a) => {
    a.factoryResetPlan = async () => plan({ totpRequired: true, supervised: false });
    a.factoryReset = async (body) => { calls.push(body); return { resetting: true, restarting: false }; };
  });
  await until(() => !s.querySelector('#reset-totp').closest('.setting-row').hidden, 2000, 'totp field shown');
  type(s.querySelector('#reset-password'), 'pw');
  type(s.querySelector('#reset-confirm'), 'DELETE');
  assert.equal(s.querySelector('#reset-start').disabled, true, 'needs the code');
  type(s.querySelector('#reset-totp'), ' 123456 ');
  assert.equal(s.querySelector('#reset-start').disabled, false);
  s.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await until(dialog, 2000, 'confirm');
  dialog().querySelector('[id$="-ok"]').click();
  await until(() => calls.length === 1, 2000, 'sent');
  assert.equal(calls[0].totpCode, '123456');
  // Without the launcher the server stops; the page says how to finish.
  await until(() => /Vault stopped/.test(s.textContent), 2000, 'stopped message');
});

test('a setup the server calls unsafe can’t be started', async () => {
  const { api } = await import(docs('api.js'));
  const s = await mount(api, (a) => {
    a.factoryResetPlan = async () => plan({ blocked: [{ path: '/srv/vault/data', label: 'Profiles…', because: 'Library folder', keptPath: '/srv/vault/data/music' }] });
    a.factoryReset = async () => { throw new Error('should not be called'); };
  });
  await until(() => /can’t delete everything safely/.test(s.textContent), 2000, 'unsafe notice');
  type(s.querySelector('#reset-password'), 'pw');
  type(s.querySelector('#reset-confirm'), 'DELETE');
  assert.equal(s.querySelector('#reset-start').disabled, true);
});

test('non-admin profiles see a read-only notice and no working controls', async () => {
  const { api } = await import(docs('api.js'));
  const s = await mount(api, (a) => {
    a.factoryResetPlan = async () => { throw Object.assign(new Error('Only an admin profile can change server settings'), { status: 403, code: 'ADMIN_REQUIRED' }); };
    a.getProfiles = async () => ({ profiles: [{ id: 'default', name: 'Owner', isAdmin: true }, { id: 'kid', name: 'Kid', isAdmin: false }], activeProfileId: 'kid' });
  });
  await until(() => /isn’t an admin/.test(s.textContent), 2000, 'read-only notice');
  assert.ok([...s.querySelectorAll('form input, form button')].every(n => n.disabled));
});
