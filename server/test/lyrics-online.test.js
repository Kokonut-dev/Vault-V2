'use strict';
// Lyrics from LRCLIB: candidates for a song, saving the picked one as
// Song.lrc / Song.txt next to it (or in Vault when the folder is read-only),
// polite requests, and "find missing lyrics" for the whole library.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('fs-extra');
const express = require('express');

const configModule = require('../config');
const memory = { metadata: { providers: { lrclib: { enabled: true } } } };
configModule.getConfig = () => memory;
const online = require('../services/lyricsOnline');
const { lyricsFor } = require('../services/lyrics');

const RECORD = {
  id: 101, trackName: 'Karma Police', artistName: 'Radiohead', albumName: 'OK Computer', duration: 264,
  instrumental: false, plainLyrics: 'Karma police\nArrest this man', syncedLyrics: '[00:01.00] Karma police\n[00:03.50] Arrest this man',
};
const PLAIN_ONLY = { id: 102, trackName: 'Karma Police (live)', artistName: 'Radiohead', albumName: 'Live', duration: 300, instrumental: false, plainLyrics: 'Karma police (live)', syncedLyrics: null };
const INSTRUMENTAL = { id: 103, trackName: 'Karma Police (instrumental)', artistName: 'Someone', albumName: '', duration: 264, instrumental: true, plainLyrics: null, syncedLyrics: null };

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function mockFetch(t, handler) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, options = {}) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname, params: Object.fromEntries(u.searchParams), headers: options.headers || {}, at: Date.now() });
    return handler(u, options);
  };
  t.after(() => { global.fetch = original; });
  return calls;
}

async function songDir(t, name = 'Karma Police.mp3') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-lrclib-'));
  t.after(async () => { await fs.chmod(dir, 0o755).catch(() => {}); await fs.remove(dir); });
  const file = path.join(dir, name);
  await fs.writeFile(file, 'x');
  return { dir, file };
}

test('candidates: exact match first, then search results; untagged songs only search', async (t) => {
  const calls = mockFetch(t, (u) => {
    if (u.pathname === '/api/get') return u.searchParams.get('album_name') ? json(RECORD) : json({ statusCode: 404 }, 404);
    if (u.pathname === '/api/search') return json([INSTRUMENTAL, PLAIN_ONLY, RECORD]);
    return json({}, 404);
  });
  const item = { id: 's1', title: '06 Karma Police', artist: 'Radiohead', album: 'OK Computer', duration: 263.7 };
  const { tags, candidates } = await online.findCandidates(item);
  assert.deepEqual(tags, { title: 'Karma Police', artist: 'Radiohead', album: 'OK Computer', duration: 264 });
  const get = calls.find(c => c.path === '/api/get');
  assert.deepEqual(get.params, { track_name: 'Karma Police', artist_name: 'Radiohead', album_name: 'OK Computer', duration: '264' });
  assert.match(get.headers['User-Agent'], /^Vault v\S+ \(https:\/\/github\.com\/Kokonut-dev\/Vault-V2\)$/, 'LRCLIB asks clients to identify themselves');
  assert.deepEqual(candidates.map(c => c.id), [101, 102, 103], 'best match, then plain, instrumental last; no duplicates');
  assert.equal(candidates[0].best, true);
  assert.equal(candidates[0].synced, true);
  assert.equal(candidates[0].preview, 'Karma police / Arrest this man');
  assert.equal(candidates[1].durationOff, 36);

  // No artist tag: LRCLIB's exact lookup needs one, so only a search is made.
  calls.length = 0;
  await online.findCandidates({ id: 's2', title: '02 Lucky', artist: 'Unknown Artist', duration: 0 });
  assert.deepEqual(calls.map(c => c.path), ['/api/search']);
  assert.deepEqual(calls[0].params, { track_name: 'Lucky' });
});

test('requests go one at a time, and a 429 waits for Retry-After', async (t) => {
  let first = true;
  const calls = mockFetch(t, () => {
    if (first) { first = false; return json({ name: 'RateLimitExceeded' }, 429, { 'retry-after': '1' }); }
    return json([]);
  });
  await online.findCandidates({ id: 'r', title: 'Song', duration: 0 }, { title: 'Rate limited' });
  assert.equal(calls.length, 2);
  assert.ok(calls[1].at - calls[0].at >= 1000, `retried after ${calls[1].at - calls[0].at} ms`);
});

test('saving: synced → Song.lrc, plain → Song.txt, never over an existing file unless asked', async (t) => {
  const { dir, file } = await songDir(t);
  const item = { id: 'save-1', path: file };

  const lrc = await online.saveRecord(item, RECORD);
  assert.equal(lrc.location, 'folder');
  assert.equal(lrc.file, path.join(dir, 'Karma Police.lrc'));
  const text = await fs.readFile(lrc.file, 'utf8');
  assert.match(text, /^\[ar:Radiohead\]\n\[ti:Karma Police\]\n\[al:OK Computer\]\n\[re:lrclib\.net via Vault\]\n\[00:01\.00\] Karma police/);
  const shown = lyricsFor(item);
  assert.equal(shown.synced, true);
  assert.equal(shown.source, 'file');
  assert.deepEqual(shown.lines.map(l => l.text), ['Karma police', 'Arrest this man']);

  await assert.rejects(online.saveRecord(item, PLAIN_ONLY), e => e.status === 409 && e.code === 'LYRICS_EXIST');
  await assert.rejects(online.saveRecord(item, INSTRUMENTAL, { replace: true }), e => e.code === 'NO_LYRICS');

  const txt = await online.saveRecord(item, PLAIN_ONLY, { replace: true });
  assert.equal(txt.file, path.join(dir, 'Karma Police.txt'));
  assert.ok(await fs.pathExists(path.join(dir, 'Karma Police.lrc.bak')), 'the replaced file is kept');
  assert.ok(!(await fs.pathExists(path.join(dir, 'Karma Police.lrc'))));
  assert.equal(lyricsFor(item).lyrics, 'Karma police (live)');
});

test('a read-only music folder: the lyrics are kept in Vault instead', async (t) => {
  const { dir, file } = await songDir(t, 'Lucky.flac');
  await fs.chmod(dir, 0o555);
  const item = { id: 'ro-1', path: file };
  const saved = await online.saveRecord(item, RECORD);
  t.after(() => fs.remove(saved.file));
  assert.equal(saved.location, 'vault');
  assert.equal(path.basename(saved.file), 'ro-1.lrc');
  const shown = lyricsFor(item);
  assert.equal(shown.source, 'online');
  assert.equal(shown.synced, true);
});

test('find missing lyrics: exact matches saved, songs with lyrics or without an artist left alone', async (t) => {
  const { dir, file: found } = await songDir(t, 'A.mp3');
  const missing = path.join(dir, 'B.mp3');
  const noArtist = path.join(dir, 'C.mp3');
  const hasLyrics = path.join(dir, 'D.mp3');
  for (const f of [missing, noArtist, hasLyrics]) await fs.writeFile(f, 'x');
  await fs.writeFile(path.join(dir, 'd.TXT'), 'already here');

  const calls = mockFetch(t, (u) => {
    if (u.pathname !== '/api/get') return json([]);
    return u.searchParams.get('track_name') === 'Karma Police' ? json(RECORD) : json({ statusCode: 404 }, 404);
  });
  const songs = [
    { id: 'm1', path: found, title: 'Karma Police', artist: 'Radiohead', duration: 264 },
    { id: 'm2', path: missing, title: 'Unreleased', artist: 'Nobody', duration: 100 },
    { id: 'm3', path: noArtist, title: 'C', artist: 'Unknown Artist' },
    { id: 'm4', path: hasLyrics, title: 'D', artist: 'Radiohead' },
  ];
  const started = online.startFetchMissing(songs);
  assert.equal(started.running, true);
  assert.equal(started.total, 3, 'D already has lyrics');
  for (let i = 0; i < 100 && online.jobStatus().running; i++) await new Promise(r => setTimeout(r, 50));
  const done = online.jobStatus();
  assert.equal(done.running, false);
  assert.equal(done.synced, 1);
  assert.equal(done.notFound, 1);
  assert.equal(done.noArtist, 1);
  assert.equal(done.failed, 0);
  assert.deepEqual(done.notFoundTitles, ['Nobody — Unreleased']);
  assert.ok(await fs.pathExists(path.join(dir, 'A.lrc')));
  assert.ok(calls.every(c => c.path === '/api/get'), 'only exact lookups, never a guess from a search');
});

test('routes: off by default says so; picking an entry saves and returns the lyrics', async (t) => {
  const { dir, file } = await songDir(t, 'Song.mp3');
  const library = require('../services/library');
  const original = library.getById;
  library.getById = (id) => (id === 'song' ? { id: 'song', type: 'music', title: 'Karma Police', artist: 'Radiohead', path: file, duration: 264 } : null);
  const app = express();
  app.use(express.json());
  app.use('/api/media', require('../routes/media'));
  const server = app.listen(0);
  t.after(() => { library.getById = original; server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/media/lyrics`;

  memory.metadata.providers.lrclib.enabled = false;
  const off = await (await fetch(`${base}/song/online`)).json();
  assert.equal(off.enabled, false);
  assert.equal((await fetch(`${base}/song/online`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"lrclibId":101}' })).status, 409);
  memory.metadata.providers.lrclib.enabled = true;

  const realFetch = global.fetch;
  mockFetch(t, (u, options) => {
    if (u.hostname === '127.0.0.1') return realFetch(u, options);
    if (u.pathname === '/api/get/101') return json(RECORD);
    return json({ statusCode: 404 }, 404);
  });
  const res = await fetch(`${base}/song/online`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lrclibId: 101 }) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.location, 'folder');
  assert.equal(body.synced, true);
  assert.equal(body.lines.length, 2);
  assert.ok(await fs.pathExists(path.join(dir, 'Song.lrc')));

  const again = await fetch(`${base}/song/online`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lrclibId: 101 }) });
  assert.equal(again.status, 409, 'an existing file needs replace: true');
  const gone = await fetch(`${base}/song/online`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lrclibId: 999, replace: true }) });
  assert.equal(gone.status, 404);
});
