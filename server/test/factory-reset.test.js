/**
 * Settings → Delete all data.
 *
 *   - services/factoryReset.js: on the next start, everything Vault wrote is
 *     deleted (config, data, cache, logs, uploads, backups, unfinished
 *     imports) and media files are kept — the default media folder, library
 *     folders outside it, and downloaded helpers. A folder that contains a
 *     media folder is never deleted. The marker never survives a run, so a
 *     path that can't be deleted doesn't wipe every later start.
 *   - POST /api/server/factory-reset: admin profile only, needs the Vault
 *     password (and the authenticator code when two-step sign-in is on) and
 *     "DELETE", wrong passwords are throttled, then it schedules the reset
 *     and restarts (or stops without the launcher).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// paths.js reads these when it is first required.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-reset-'));
const OUTSIDE = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-reset-library-'));
process.env.VAULT_HOME = HOME;
delete process.env.VAULT_CONFIG_PATH;
delete process.env.VAULT_DATA_DIR;
delete process.env.VAULT_MEDIA_DIR;
delete process.env.VAULT_BIN_DIR;

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const bcrypt = require('bcryptjs');

const paths = require('../utils/paths');
const factoryReset = require('../services/factoryReset');

const write = (rel, content = 'x') => {
  const file = path.isAbsolute(rel) ? rel : path.join(HOME, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};
const has = (rel) => fs.existsSync(path.isAbsolute(rel) ? rel : path.join(HOME, rel));
const quiet = { log() {}, warn() {} };

function fillHome() {
  write('config.json', JSON.stringify({
    media: {
      paths: { movies: './media/movies', music: './media/music' },
      libraries: [{ name: 'Concerts', type: 'video', paths: [path.join(OUTSIDE, 'concerts')] }],
    },
  }));
  write('config.json.bak', '{}');
  write('config.json.broken-2026-01-01T00-00-00-000Z', '{');
  write('data/profiles.json', '{}');
  write('data/history.json', '{}');
  write('data/trash/old-movie.mkv', 'video');
  write('data/backups/vault-backup.zip', 'zip');
  write('data/mail.key', 'secret');
  write('cache/covers/a.jpg', 'img');
  write('logs/vault.log', 'log');
  write('uploads/part', 'partial');
  write('backups/before-transfer-1/data/x.json', '{}');
  write('.transfer-staging/READY', '');
  write('.transfer-staging-failed-1/data/x.json', '{}');
  write('bin/ffmpeg', 'binary');
  write('media/music/Artist/Album/01 Song.mp3', 'audio');
  write('media/movies/Film (2020)/Film.mkv', 'video');
  write(path.join(OUTSIDE, 'concerts', 'live.mp4'), 'video');
}

test('a scheduled reset deletes Vault’s data on the next start and keeps every media file', () => {
  fillHome();
  assert.equal(factoryReset.applyPendingReset(quiet), null, 'nothing happens without a request');
  assert.ok(has('data/profiles.json'));

  factoryReset.schedule({ by: 'default' });
  assert.ok(factoryReset.pending());
  const result = factoryReset.applyPendingReset(quiet);
  assert.ok(result);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.skipped, []);

  for (const gone of ['config.json', 'config.json.bak', 'config.json.broken-2026-01-01T00-00-00-000Z', 'data', 'cache', 'logs', 'uploads', 'backups', '.transfer-staging', '.transfer-staging-failed-1']) {
    assert.equal(has(gone), false, `${gone} should be deleted`);
  }
  for (const kept of ['bin/ffmpeg', 'media/music/Artist/Album/01 Song.mp3', 'media/movies/Film (2020)/Film.mkv', path.join(OUTSIDE, 'concerts', 'live.mp4')]) {
    assert.equal(has(kept), true, `${kept} should be kept`);
  }
  assert.equal(factoryReset.pending(), false, 'the marker is removed');
  assert.equal(factoryReset.applyPendingReset(quiet), null, 'a second start does nothing');
});

test('a folder that holds a media folder is never deleted, and the marker still goes away', () => {
  fillHome();
  // A library inside the data folder (an odd setup, but possible).
  const cfg = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
  cfg.media.libraries.push({ name: 'Inside', type: 'music', paths: [path.join(HOME, 'data', 'my-music')] });
  write('config.json', JSON.stringify(cfg));
  write('data/my-music/track.flac', 'audio');

  const plan = factoryReset.plan();
  assert.ok(plan.blocked.some(b => b.path === paths.DATA_DIR && b.because === 'Library folder'), 'the data folder is reported as unsafe');
  assert.ok(!plan.deletes.some(d => d.path === paths.DATA_DIR));

  factoryReset.schedule();
  const result = factoryReset.applyPendingReset(quiet);
  assert.ok(has('data/my-music/track.flac'), 'media inside the data folder survives');
  assert.ok(result.skipped.length >= 1);
  assert.equal(has('cache'), false, 'everything else is still deleted');
  assert.equal(factoryReset.pending(), false);
});

test('the safety check: a path is "within" itself and its parents only', () => {
  const { within } = factoryReset._internals;
  assert.equal(within('/a/b/c', '/a/b'), true);
  assert.equal(within('/a/b', '/a/b'), true);
  assert.equal(within('/a/bc', '/a/b'), false);
  assert.equal(within('/a', '/a/b'), false);
});

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------
const configModule = require('../config');
const PASSWORD = 'correct horse battery';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const memory = structuredClone(configModule.DEFAULT_CONFIG);
memory.server = { ...memory.server, host: '127.0.0.1', port: 4000 };
memory.auth = { ...memory.auth, username: 'owner', passwordHash: bcrypt.hashSync(PASSWORD, 4), jwtSecret: 'reset-secret-'.padEnd(48, 'x') };
configModule.getConfig = () => memory;
configModule.saveConfig = (next) => Object.assign(memory, next);

const jsonStore = require('../utils/jsonStore');
jsonStore.createJsonStore = (_name, defaultValue) => {
  let data = structuredClone(defaultValue);
  return { get: () => data, set: (next) => { data = next; }, update: (fn) => { data = fn(data) ?? data; return data; }, save: () => {}, flush: async () => {} };
};

const profiles = require('../services/profiles');
profiles.get = (id) => ({
  default: { id: 'default', name: 'Owner', isAdmin: true },
  kid: { id: 'kid', name: 'Kid', isAdmin: false },
}[id] || null);
profiles.toPublic = (p) => (p ? { id: p.id, name: p.name, isAdmin: p.isAdmin } : null);

const authService = require('../services/authService');
const sessions = require('../services/sessions');
const lifecycle = require('../services/lifecycle');
const { authMiddleware } = require('../middleware/auth');
require('./helpers/terms').autoAcceptTerms();
const serverControl = require('../routes/serverControl');

const exits = [];
lifecycle.exitSoon = (code) => { exits.push(code); return true; };

function tokenFor(profileId) {
  const session = sessions.create({ username: 'owner', profileId, req: { headers: {}, ip: '127.0.0.1' }, label: 'test' });
  return authService.generateAccessToken('owner', { sid: session.id, profileId });
}

function totpNow(secret = TOTP_SECRET) {
  const key = require('../utils/totp').base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1e6;
  return String(code).padStart(6, '0');
}

let server;
let port;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/server', authMiddleware, serverControl);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  port = server.address().port;
});
test.after(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.rmSync(OUTSIDE, { recursive: true, force: true });
  return new Promise(r => server.close(r));
});
test.beforeEach(() => {
  serverControl._resetFactoryResetLimiter();
  factoryReset.cancel();
  exits.length = 0;
  memory.auth.totp = { enabled: false, secret: null, recoveryHashes: [] };
  delete process.env.VAULT_SUPERVISED;
});

function call(method, url, { body, token } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, method, path: url,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.status || res.statusCode, headers: res.headers, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('only an admin profile can see the plan or delete anything', async () => {
  const kid = tokenFor('kid');
  assert.equal((await call('GET', '/api/server/factory-reset', { token: kid })).status, 403);
  const res = await call('POST', '/api/server/factory-reset', { token: kid, body: { password: PASSWORD, confirm: 'DELETE' } });
  assert.equal(res.status, 403);
  assert.equal(factoryReset.pending(), false);
  assert.equal((await call('POST', '/api/server/factory-reset', { body: { password: PASSWORD, confirm: 'DELETE' } })).status, 401);

  const plan = await call('GET', '/api/server/factory-reset', { token: tokenFor('default') });
  assert.equal(plan.status, 200);
  assert.equal(plan.body.confirmWord, 'DELETE');
  assert.equal(plan.body.totpRequired, false);
  assert.ok(plan.body.deletes.some(d => d.path === paths.DATA_DIR));
  assert.ok(plan.body.kept.some(k => k.path === paths.MEDIA_DIR));
});

test('it needs DELETE typed and the right password; a wrong password is 400, never 401', async () => {
  const token = tokenFor('default');
  let res = await call('POST', '/api/server/factory-reset', { token, body: { password: PASSWORD, confirm: 'delete it' } });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'CONFIRM_REQUIRED');
  assert.ok(res.body.fields.confirm);

  res = await call('POST', '/api/server/factory-reset', { token, body: { confirm: 'DELETE' } });
  assert.equal(res.body.code, 'PASSWORD_REQUIRED');

  res = await call('POST', '/api/server/factory-reset', { token, body: { password: 'nope', confirm: 'DELETE' } });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'WRONG_PASSWORD');
  assert.ok(res.body.fields.password);
  assert.equal(factoryReset.pending(), false);
  assert.deepEqual(exits, []);
});

test('after five wrong passwords it pauses, even for the right one', async () => {
  const token = tokenFor('default');
  for (let i = 0; i < 5; i++) {
    assert.equal((await call('POST', '/api/server/factory-reset', { token, body: { password: `wrong-${i}`, confirm: 'DELETE' } })).body.code, 'WRONG_PASSWORD');
  }
  const res = await call('POST', '/api/server/factory-reset', { token, body: { password: PASSWORD, confirm: 'DELETE' } });
  assert.equal(res.status, 429);
  assert.equal(res.body.code, 'RESET_LOCKED');
  assert.ok(Number(res.headers['retry-after']) > 0);
  assert.equal(factoryReset.pending(), false);
});

test('with two-step sign-in on, the authenticator code is needed too', async () => {
  memory.auth.totp = { enabled: true, secret: TOTP_SECRET, recoveryHashes: [] };
  const token = tokenFor('default');
  assert.equal((await call('GET', '/api/server/factory-reset', { token })).body.totpRequired, true);

  let res = await call('POST', '/api/server/factory-reset', { token, body: { password: PASSWORD, confirm: 'DELETE' } });
  assert.equal(res.body.code, 'INVALID_TOTP');
  res = await call('POST', '/api/server/factory-reset', { token, body: { password: PASSWORD, confirm: 'DELETE', totpCode: '000000' === totpNow() ? '111111' : '000000' } });
  assert.equal(res.body.code, 'INVALID_TOTP');
  assert.equal(factoryReset.pending(), false);

  res = await call('POST', '/api/server/factory-reset', { token, body: { password: PASSWORD, confirm: 'DELETE', totpCode: totpNow() } });
  assert.equal(res.status, 202);
  assert.equal(factoryReset.pending(), true);
});

test('the right details schedule the reset and restart under the launcher', async () => {
  process.env.VAULT_SUPERVISED = '1';
  const res = await call('POST', '/api/server/factory-reset', { token: tokenFor('default'), body: { password: PASSWORD, confirm: ' DELETE ' } });
  assert.equal(res.status, 202);
  assert.equal(res.body.restarting, true);
  assert.equal(factoryReset.pending(), true);
  assert.deepEqual(exits, [lifecycle.RESTART_CODE]);
  const marker = JSON.parse(fs.readFileSync(factoryReset.markerPath(), 'utf8'));
  assert.equal(marker.by, 'default');
});

test('without the launcher the server stops, and the deletion finishes on the next start', async () => {
  const res = await call('POST', '/api/server/factory-reset', { token: tokenFor('default'), body: { password: PASSWORD, confirm: 'DELETE' } });
  assert.equal(res.status, 202);
  assert.equal(res.body.restarting, false);
  assert.deepEqual(exits, [0]);
  assert.equal(factoryReset.pending(), true);
});

test('index.js runs the reset first, before an import or anything else loads data', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const reset = src.indexOf("require('./services/factoryReset').applyPendingReset()");
  const transfer = src.indexOf("require('./services/transferApply').applyPendingTransfer");
  const dotenv = src.indexOf("require('dotenv')");
  assert.ok(reset > 0, 'index.js applies a pending reset');
  assert.ok(reset < transfer && reset < dotenv, 'the reset runs before the import and before anything loads');
});
