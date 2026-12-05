/**
 * /api/transfer and /api/server/keep-awake:
 *   - export links are admin-only, expire, and stream a valid zip whose
 *     Content-Length matches the body (browsers show real progress),
 *   - import is admin-only once set up, open in a brand-new server's wizard,
 *   - "keep running when locked" is admin-only, saved, and applied at once.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const configModule = require('../config');
const memory = structuredClone(configModule.DEFAULT_CONFIG);
memory.server = { ...memory.server, host: '127.0.0.1', port: 4000, keepAwake: true };
memory.auth = { ...memory.auth, username: 'admin', jwtSecret: 'test-secret-'.padEnd(48, 'x') };
configModule.getConfig = () => memory;
configModule.saveConfig = (next) => Object.assign(memory, next);

const jsonStore = require('../utils/jsonStore');
jsonStore.createJsonStore = (_name, defaultValue) => {
  let data = structuredClone(defaultValue);
  return { get: () => data, set: (next) => { data = next; }, update: (fn) => { data = fn(data) ?? data; return data; }, save: () => {}, flush: async () => {} };
};

const profiles = require('../services/profiles');
profiles.get = (id) => ({ default: { id: 'default', name: 'admin', isAdmin: true }, kid: { id: 'kid', name: 'Kid', isAdmin: false } }[id] || null);

// Never spawn caffeinate & co. from tests.
const keepAwake = require('../utils/keepAwake');
const spawned = [];
keepAwake._setPlatform('darwin');
keepAwake._setSpawn((cmd, args) => {
  const proc = new (require('node:events'))();
  proc.kill = () => { proc.killed = true; };
  proc.unref = () => {};
  spawned.push({ cmd, args, proc });
  return proc;
});

const transfer = require('../services/transfer');
const zip = require('../utils/zipStream');
const authService = require('../services/authService');
const sessions = require('../services/sessions');
const { authMiddleware } = require('../middleware/auth');
require('./helpers/terms').autoAcceptTerms(); // not a Terms of Use test (see test/terms.test.js)
const transferRouter = require('../routes/transfer');

function tokenFor(profileId) {
  const session = sessions.create({ username: 'admin', profileId, req: { headers: {}, ip: '127.0.0.1' }, label: 'test' });
  return authService.generateAccessToken('admin', { sid: session.id, profileId });
}

let server;
let port;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/transfer', transferRouter);
  app.use('/api/server', authMiddleware, require('../routes/serverControl'));
  app.use('/api/system', authMiddleware, require('../routes/system'));
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  port = server.address().port;
});
test.after(() => { keepAwake.stop(); return new Promise(r => server.close(r)); });

function call(method, urlPath, { body, token } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch { /* binary */ }
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('export links: admin only, expire, and stream a zip with an exact Content-Length', async () => {
  transferRouter._internals.access.needsSetup = () => false;
  const original = transfer.planExport;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-dl-'));
  const film = path.join(tmp, 'Film.mkv');
  fs.writeFileSync(film, Buffer.alloc(50000, 7));
  transfer.planExport = async ({ includeMedia }) => ({
    entries: [
      { name: 'vault-transfer.json', data: Buffer.from(JSON.stringify({ format: 'vault-transfer', version: 1, includesMedia: includeMedia })) },
      ...(includeMedia ? [{ name: 'media/Movies/Film.mkv', size: 50000, path: film, mtime: new Date() }] : []),
    ],
    manifest: {},
  });
  try {
    assert.equal((await call('POST', '/api/transfer/export-link', { body: { media: true } })).status, 401);
    assert.equal((await call('POST', '/api/transfer/export-link', { body: { media: true }, token: tokenFor('kid') })).status, 403);

    const link = await call('POST', '/api/transfer/export-link', { body: { media: true }, token: tokenFor('default') });
    assert.equal(link.status, 200);
    assert.match(link.body.url, /^\/api\/transfer\/download\/[\w-]{20,}$/);
    assert.match(link.body.fileName, /^Vault transfer - .+\.zip$/);

    // No Authorization header needed: the link itself is the credential, so
    // it can be opened on the new computer.
    const dl = await call('GET', link.body.url);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['content-type'], 'application/zip');
    assert.match(dl.headers['content-disposition'], /attachment; filename=/);
    assert.equal(Number(dl.headers['content-length']), dl.raw.length);
    const file = path.join(tmp, 'dl.zip');
    fs.writeFileSync(file, dl.raw);
    const entries = await zip.listZip(file);
    assert.deepEqual(entries.map(e => e.name), ['vault-transfer.json', 'media/Movies/Film.mkv']);
    assert.deepEqual(await zip.readEntry(file, entries[1]), Buffer.alloc(50000, 7));

    assert.equal((await call('GET', '/api/transfer/download/not-a-real-ticket')).status, 410);
    const { tickets } = transferRouter._internals;
    const ticket = link.body.url.split('/').pop();
    tickets.get(ticket).expires = Date.now() - 1;
    assert.equal((await call('GET', link.body.url)).status, 410, 'expired links stop working');
  } finally {
    transfer.planExport = original;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('export links: an attempt the browser drops (insecure-download block, then Keep) can be retried; a finished download uses the link up', async () => {
  transferRouter._internals.access.needsSetup = () => false;
  const original = transfer.planExport;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-dl-'));
  const film = path.join(tmp, 'Film.mkv');
  const SIZE = 32 * 1024 * 1024; // bigger than the socket buffers, so the first attempt really stops midway
  fs.writeFileSync(film, Buffer.alloc(SIZE, 3));
  transfer.planExport = async () => ({
    entries: [
      { name: 'vault-transfer.json', data: Buffer.from('{"format":"vault-transfer","version":1}') },
      { name: 'media/Movies/Film.mkv', size: SIZE, path: film, mtime: new Date() },
    ],
    manifest: {},
  });
  const { tickets, MAX_ATTEMPTS } = transferRouter._internals;
  try {
    const link = await call('POST', '/api/transfer/export-link', { body: { media: true }, token: tokenFor('default') });
    const ticket = link.body.url.split('/').pop();

    // Attempt 1: the browser reads the headers, then drops the connection.
    const status = await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: link.body.url }, (res) => {
        res.once('data', () => { req.destroy(); resolve(res.statusCode); });
      });
      req.on('error', (err) => (err.code === 'ECONNRESET' ? null : reject(err)));
    });
    assert.equal(status, 200);
    for (let i = 0; i < 50 && tickets.get(ticket).attempts === 1 && !tickets.get(ticket).used; i++) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 100));
    assert.equal(tickets.get(ticket).used, undefined, 'a dropped attempt doesn’t use the link up');

    // HEAD checks don't count as attempts.
    assert.equal((await call('HEAD', link.body.url)).status, 200);
    assert.equal(tickets.get(ticket).attempts, 1);

    // Attempt 2 ("Keep"): the whole file arrives.
    const dl = await call('GET', link.body.url);
    assert.equal(dl.status, 200);
    assert.equal(dl.raw.length, Number(dl.headers['content-length']));
    const file = path.join(tmp, 'dl.zip');
    fs.writeFileSync(file, dl.raw);
    const entries = await zip.listZip(file);
    assert.equal(entries[1].size, SIZE);
    assert.equal(tickets.get(ticket).used, true);

    // Finished once: the link is used up.
    assert.equal((await call('GET', link.body.url)).status, 410);

    // Endless retries aren't allowed either.
    const again = await call('POST', '/api/transfer/export-link', { body: { media: false }, token: tokenFor('default') });
    tickets.get(again.body.url.split('/').pop()).attempts = MAX_ATTEMPTS;
    assert.equal((await call('GET', again.body.url)).status, 410);
  } finally {
    transfer.planExport = original;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('export links opened in a browser show a download page first (http:// downloads from https:// pages are silently dropped)', async () => {
  transferRouter._internals.access.needsSetup = () => false;
  const original = transfer.planExport;
  transfer.planExport = async () => ({ entries: [{ name: 'vault-transfer.json', data: Buffer.from('{}') }], manifest: {} });
  const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  const get = (urlPath, accept) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, headers: accept ? { Accept: accept } : {} }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
  const { tickets } = transferRouter._internals;
  try {
    const link = await call('POST', '/api/transfer/export-link', { body: { media: false }, token: tokenFor('default') });
    assert.equal(link.body.downloadUrl, `${link.body.url}?download=1`);
    const ticket = link.body.url.split('/').pop();

    // A browser navigation gets the page, which doesn't use up an attempt.
    const pageRes = await get(link.body.url, BROWSER);
    assert.equal(pageRes.status, 200);
    assert.match(pageRes.headers['content-type'], /^text\/html/);
    assert.equal(pageRes.headers['cache-control'], 'no-store');
    assert.match(pageRes.text, /<a class="txd-btn" id="txd-download" href="\?download=1" download="Vault transfer - [^"]+ \(settings only\)\.zip">/);
    assert.match(pageRes.text, /Library and settings, no media files/);
    assert.match(pageRes.text, /<p class="txd-file-meta">\d[\d.,]* (bytes|KB|MB|GB|TB) · /, 'shows the package size');
    assert.match(pageRes.text, /Insecure download blocked/);
    assert.match(pageRes.text, /Link works for another (1 h \d+ min|2 h)/);
    assert.match(pageRes.text, /Import from another Vault/);
    // Strict-CSP friendly: no inline scripts, styles or handlers.
    assert.doesNotMatch(pageRes.text, /<script>|<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i);
    // Everything it links exists in the client the server serves.
    const docs = path.join(__dirname, '..', '..', 'docs');
    const assets = [...pageRes.text.matchAll(/(?:href|src)="(\/[^"?]+)"/g)].map(m => m[1]);
    assert.ok(assets.includes('/css/transfer-download.css') && assets.includes('/js/transfer-download.js') && assets.includes('/css/variables.css'));
    for (const asset of assets) assert.ok(fs.existsSync(path.join(docs, asset)), `${asset} exists in docs/`);
    assert.equal(tickets.get(ticket).attempts, undefined);

    // The page’s button (a browser asking for HTML) gets the .zip.
    const zipRes = await get(link.body.downloadUrl, BROWSER);
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers['content-type'], 'application/zip');
    assert.match(zipRes.headers['content-disposition'], /^attachment;/);
    assert.equal(tickets.get(ticket).used, true);

    // Used up: browsers get a readable page, other clients plain text.
    const gonePage = await get(link.body.url, BROWSER);
    assert.equal(gonePage.status, 410);
    assert.match(gonePage.headers['content-type'], /^text\/html/);
    assert.match(gonePage.text, /This link no longer works/);
    assert.match(gonePage.text, /Copy link/);
    assert.doesNotMatch(gonePage.text, /txd-download/, 'no Download button on an expired link');
    const goneText = await get(link.body.url, '*/*');
    assert.equal(goneText.status, 410);
    assert.match(goneText.headers['content-type'], /^text\/plain/);

    // curl, wget and download managers still get the .zip from the plain link.
    const other = await call('POST', '/api/transfer/export-link', { body: { media: false }, token: tokenFor('default') });
    const direct = await get(other.body.url, '*/*');
    assert.equal(direct.status, 200);
    assert.equal(direct.headers['content-type'], 'application/zip');
  } finally {
    transfer.planExport = original;
  }
});

test('import: admin only on a configured server, open in a new server’s setup wizard', async () => {
  transferRouter._internals.access.needsSetup = () => false;
  assert.equal((await call('POST', '/api/transfer/inspect', { body: { source: '/nope.zip' } })).status, 401);
  assert.equal((await call('POST', '/api/transfer/inspect', { body: { source: '/nope.zip' }, token: tokenFor('kid') })).status, 403);
  const admin = await call('POST', '/api/transfer/inspect', { body: { source: '/definitely/missing.zip' }, token: tokenFor('default') });
  assert.equal(admin.status, 400);
  assert.equal(admin.body.code, 'NOT_FOUND');

  transferRouter._internals.access.needsSetup = () => true;
  const wizard = await call('GET', '/api/transfer');
  assert.equal(wizard.status, 200);
  assert.equal(wizard.body.setupMode, true);
  assert.ok(path.isAbsolute(wizard.body.defaults.mediaDir));
  const bad = await call('POST', '/api/transfer/import', { body: { source: '/definitely/missing.zip', mediaDir: '/tmp/x' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.field, 'source');
  const relative = await call('POST', '/api/transfer/import', { body: { source: '/x.zip', mediaDir: 'media' } });
  assert.equal(relative.status, 400);
  assert.equal(relative.body.field, 'mediaDir');
  // Export never opens up, even before setup.
  assert.equal((await call('POST', '/api/transfer/export-link', { body: {} })).status, 401);
  transferRouter._internals.access.needsSetup = () => false;
});

test('keep running when locked: status for everyone, admin-only switch that applies immediately', async () => {
  const info = await call('GET', '/api/server', { token: tokenFor('kid') });
  assert.equal(info.status, 200);
  assert.equal(info.body.keepAwake.supported, true);
  assert.equal(info.body.keepAwake.enabled, true);
  assert.match(info.body.keepAwake.note, /lid/);

  assert.equal((await call('PUT', '/api/server/keep-awake', { body: { enabled: false }, token: tokenFor('kid') })).status, 403);
  assert.equal((await call('PUT', '/api/server/keep-awake', { body: { enabled: 'yes' }, token: tokenFor('default') })).status, 400);

  const on = await call('PUT', '/api/server/keep-awake', { body: { enabled: true }, token: tokenFor('default') });
  assert.equal(on.status, 200);
  assert.equal(on.body.keepAwake.active, true);
  const last = spawned.at(-1);
  assert.equal(last.cmd, '/usr/bin/caffeinate');
  assert.deepEqual(last.args.slice(0, 4), ['-i', '-m', '-s', '-w']);
  assert.equal(last.args[4], String(process.pid), 'tied to the server process, so a crash releases it');

  const off = await call('PUT', '/api/server/keep-awake', { body: { enabled: false }, token: tokenFor('default') });
  assert.equal(off.body.keepAwake.enabled, false);
  assert.equal(off.body.keepAwake.active, false);
  assert.equal(last.proc.killed, true);
  assert.equal(memory.server.keepAwake, false, 'saved to config.json');
});

test('keep-awake commands per platform', () => {
  const win = keepAwake.command(1234, 'win32');
  assert.equal(win.cmd, 'powershell.exe');
  assert.match(win.args.at(-1), /SetThreadExecutionState\(\[uint32\]2147483649\)/);
  assert.match(win.args.at(-1), /Wait-Process -Id 1234/);
  assert.equal(keepAwake.command(1234, 'darwin').args.at(-1), '1234');
  assert.equal(keepAwake.command(1234, 'aix'), null);
});

test('system console: kids can read status but not restore, delete or download backups', async () => {
  const kid = tokenFor('kid');
  assert.equal((await call('POST', '/api/system/backups/restore', { body: { name: 'x.zip' }, token: kid })).status, 403);
  assert.equal((await call('DELETE', '/api/system/backups/x.zip', { token: kid })).status, 403);
  assert.equal((await call('GET', '/api/system/backups', { token: kid })).status, 403);
  assert.equal((await call('GET', '/api/system/logs', { token: kid })).status, 403);
  assert.equal((await call('DELETE', '/api/system/cache', { token: kid })).status, 403);
  assert.equal((await call('GET', '/api/system/capabilities', { token: kid })).status, 200);
  assert.equal((await call('GET', '/api/system/backups', { token: tokenFor('default') })).status, 200);
});
