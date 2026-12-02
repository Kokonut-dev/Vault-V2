/**
 * Data safety: saves survive a crash or power cut, a damaged file is
 * restored from its last good copy, and a broken config.json never makes
 * Vault fall back to factory settings (which offered first-time setup again
 * and let it overwrite the owner's password, grid and every setting).
 *
 * The config tests run in child processes with VAULT_CONFIG_PATH pointing at
 * a temp file, so they never touch server/config.json or other tests' fakes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SERVER_DIR = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-data-safety-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const fileUtils = require('../utils/fileUtils');

function freshDir(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ------------------------------------------------------------- data files

test('writeJsonAtomic keeps the previous version as .bak and leaves no temp file', async () => {
  const dir = freshDir('atomic');
  const file = path.join(dir, 'playlists.json');
  await fileUtils.writeJsonAtomic(file, [{ id: 1 }]);
  assert.equal(fs.existsSync(`${file}.bak`), false, 'first save: nothing to keep yet');
  await fileUtils.writeJsonAtomic(file, [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')), [{ id: 1 }], 'the version before the save');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ id: 1 }, { id: 2 }]);
  // Within a minute the backup isn't refreshed (bounds disk work during scans).
  await fileUtils.writeJsonAtomic(file, [{ id: 3 }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')), [{ id: 1 }]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['playlists.json', 'playlists.json.bak']);
});

test('a backup left from before the file was deleted is replaced, not restored later', async () => {
  const dir = freshDir('stale');
  const file = path.join(dir, 'library.json');
  fs.writeFileSync(`${file}.bak`, '["old"]'); // the user deleted library.json to start over
  await fileUtils.writeJsonAtomic(file, ['new']);
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), '["new"]');
  const cfg = path.join(dir, 'config.json');
  fs.writeFileSync(`${cfg}.bak`, '{"auth":"old password"}');
  fileUtils.writeFileAtomicSync(cfg, '{"auth":"new password"}');
  assert.equal(fs.readFileSync(`${cfg}.bak`, 'utf8'), '{"auth":"new password"}');
});

test('a damaged data file is restored from its last good copy', async () => {
  const dir = freshDir('restore');
  const file = path.join(dir, 'history.json');
  await fileUtils.writeJsonAtomic(file, [{ itemId: 'a' }]);
  await fileUtils.writeJsonAtomic(file, [{ itemId: 'a' }, { itemId: 'b' }]);
  fs.writeFileSync(file, ''); // what a power cut can leave behind

  const seen = [];
  const value = fileUtils.readJsonOrQuarantine(file, [], { onCorrupt: (info) => seen.push(info) });
  assert.deepEqual(value, [{ itemId: 'a' }], 'the last good copy');
  assert.equal(seen[0].restored, true);
  assert.ok(seen[0].backup && fs.existsSync(seen[0].backup), 'the damaged file is kept aside');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ itemId: 'a' }], 'restored on disk too, not only in memory');
  assert.match(fileUtils.describeCorrupt(seen[0]), /restored the last good copy \(history\.json\.bak\)/);
});

test('no usable backup: the store starts empty, and the wrong shape counts as damage', () => {
  const dir = freshDir('no-backup');
  const file = path.join(dir, 'favourites.json');
  fs.writeFileSync(file, '[{"id":');
  fs.writeFileSync(`${file}.bak`, '{"not":"a list"}');
  const seen = [];
  assert.deepEqual(fileUtils.readJsonOrQuarantine(file, [], { onCorrupt: (info) => seen.push(info) }), []);
  assert.equal(seen[0].restored, false);
  assert.equal(fs.existsSync(file), false, 'nothing written over the damaged copy');
  assert.match(fileUtils.describeCorrupt(seen[0]), /no usable backup; starting fresh/);
});

test('a readable file without a backup gets one when it is loaded', () => {
  const file = path.join(freshDir('first-backup'), 'accounts.json');
  fs.writeFileSync(file, '{"accounts":[]}');
  assert.deepEqual(fileUtils.readJsonOrQuarantine(file, {}), { accounts: [] });
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), '{"accounts":[]}');
});

test('a byte-order mark (Windows Notepad) is not damage', () => {
  const file = path.join(freshDir('bom'), 'profiles.json');
  fs.writeFileSync(file, '\uFEFF{"a":1}');
  assert.deepEqual(fileUtils.readJsonOrQuarantine(file, {}), { a: 1 });
});

test('writeFileAtomicSync never keeps a file that does not parse as the backup', () => {
  const dir = freshDir('sync');
  const file = path.join(dir, 'config.json');
  fileUtils.writeFileAtomicSync(file, '{"v":1}');
  fileUtils.writeFileAtomicSync(file, '{"v":2}');
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), '{"v":1}');
  fs.writeFileSync(file, '{"v":3,}'); // a typo made by hand while Vault runs
  fileUtils.writeFileAtomicSync(file, '{"v":4}');
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), '{"v":1}', 'the typo did not replace the good copy');
  fileUtils.writeFileAtomicSync(file, '{"v":5}', { backup: false });
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), '{"v":1}');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"v":5}');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['config.json', 'config.json.bak']);
});

// ---------------------------------------------------------------- config

/** Run a snippet with config.js pointed at `configPath`; returns its JSON output. */
function inChild(configPath, code) {
  const res = spawnSync(process.execPath, ['-e', code], {
    cwd: SERVER_DIR,
    env: { ...process.env, VAULT_CONFIG_PATH: configPath, VAULT_DATA_DIR: path.dirname(configPath) },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split('\n');
  return { out: JSON.parse(lines[lines.length - 1]), log: res.stdout + res.stderr };
}

const GOOD = { auth: { username: 'owner', passwordHash: '$2a$10$abcdefghijklmnopqrstuv' }, media: { paths: { music: '/srv/music' } } };

test('config: a broken config.json is restored from config.json.bak', () => {
  const dir = freshDir('config-restore');
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(`${file}.bak`, JSON.stringify(GOOD));
  fs.writeFileSync(file, '{\n  "auth": {\n    "username": "owner",,\n');
  const { out, log } = inChild(file, `
    const c = require('./config');
    const cfg = c.loadConfig();
    console.log(JSON.stringify({ user: cfg.auth.username, music: cfg.media.paths.music, error: c.configError(), fromFile: c.loadedFromFile() }));
  `);
  assert.deepEqual(out, { user: 'owner', music: '/srv/music', error: null, fromFile: true });
  assert.match(log, /Restored the last good copy from config\.json\.bak/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), GOOD, 'config.json is good again on disk');
  const broken = fs.readdirSync(dir).find(f => f.startsWith('config.json.broken-'));
  assert.ok(broken, 'the hand-edited file is kept');
  assert.match(fs.readFileSync(path.join(dir, broken), 'utf8'), /"owner",,/);
});

test('config: broken with no backup → no factory settings, nothing saved over it', () => {
  const dir = freshDir('config-broken');
  const file = path.join(dir, 'config.json');
  const text = '{\n  "server": {\n    "port": 4000,\n  },\n}';
  fs.writeFileSync(file, text);
  const { out } = inChild(file, `
    const c = require('./config');
    c.loadConfig();
    let saveError = null;
    try { c.saveConfig(c.getConfig()); } catch (err) { saveError = err.message; }
    const guard = require('./services/setupGuard');
    console.log(JSON.stringify({ error: c.configError(), message: c.describeConfigError(), saveError, pending: guard.pending() }));
  `);
  assert.equal(out.error.problem, 'line 4, column 3: Expected double-quoted property name');
  assert.match(out.message, /^config\.json can't be read \(line 4, column 3: .*\) and there's no backup to restore\. Fix it in a text editor/);
  assert.match(out.saveError, /Settings were not saved/);
  assert.equal(fs.readFileSync(file, 'utf8'), text, "the user's file is untouched");
  assert.deepEqual(fs.readdirSync(dir), ['config.json']);
  assert.equal(out.pending, true, 'the factory settings are in memory (the server itself refuses to start)');
});

test('config: the server refuses to start on an unreadable config.json and says why', () => {
  const home = freshDir('config-server');
  fs.writeFileSync(path.join(home, 'config.json'), '');
  const env = { ...process.env, VAULT_HOME: home, VAULT_DATA_DIR: path.join(home, 'data'), VAULT_PORT: '0', VAULT_KEEP_AWAKE: '0' };
  delete env.VAULT_CONFIG_PATH;
  const res = spawnSync(process.execPath, ['index.js'], { cwd: SERVER_DIR, env, encoding: 'utf8', timeout: 20000 });
  assert.equal(res.status, 78, `exit code (stdout: ${res.stdout.slice(-400)} stderr: ${res.stderr.slice(-400)})`);
  assert.match(res.stdout + res.stderr, /Error: config\.json can't be read \(the file is empty\)/);
  assert.equal(fs.readFileSync(path.join(home, 'config.json'), 'utf8'), '', 'nothing written');
});

test('config: a good config.json gets a backup at start, and saves refresh it', () => {
  const dir = freshDir('config-backup');
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, `\uFEFF${JSON.stringify(GOOD)}`);
  const { out } = inChild(file, `
    const c = require('./config');
    const cfg = c.loadConfig();
    const before = require('fs').existsSync(process.env.VAULT_CONFIG_PATH + '.bak');
    cfg.server.port = 4321;
    c.saveConfig(cfg);
    console.log(JSON.stringify({ before, user: cfg.auth.username }));
  `);
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  assert.deepEqual(out, { before: true, user: 'owner' });
  assert.equal(read(`${file}.bak`).auth.username, 'owner');
  assert.equal(read(file).server.port, 4321);
  assert.equal(read(`${file}.bak`).server, undefined, 'the backup is the version before the save');
});

test('config: JSON errors name the line and column on every Node version', () => {
  const { describeJsonError } = require('../config')._internals;
  const text = '{\n  "a": 1,\n}';
  // Node 20's wording
  assert.equal(describeJsonError(new SyntaxError('Unexpected token } in JSON at position 12'), text), 'line 3, column 1: Unexpected token }');
  // Node 22's wording
  assert.equal(describeJsonError(new SyntaxError('Expected double-quoted property name in JSON at position 12 (line 3 column 1)'), text), 'line 3, column 1: Expected double-quoted property name');
});

test('config: a config.json that breaks while Vault runs never re-opens first-time setup', () => {
  const dir = freshDir('config-runtime');
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(GOOD));
  const { out } = inChild(file, `
    const c = require('./config');
    c.loadConfig();
    const guard = require('./services/setupGuard');
    const before = guard.pending();
    require('fs').writeFileSync(process.env.VAULT_CONFIG_PATH, '{"auth": {');
    console.log(JSON.stringify({ before, after: guard.pending() }));
  `);
  assert.deepEqual(out, { before: false, after: false });
});
