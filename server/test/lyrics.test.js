'use strict';
// Lyrics: Song.txt and Song.lrc next to the audio file are read when the
// lyrics are asked for (so files added later work without a rescan), in
// common encodings, and LRC timing variants are understood.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('fs-extra');
const express = require('express');
const { parseLyrics, decodeText, lyricsFor } = require('../services/lyrics');

test('LRC: repeated timestamps, [mm:ss:xx], offset, ID tags and word timings', () => {
  const parsed = parseLyrics('[ar:Someone]\n[ti:Song]\n[offset:+500]\n[00:01.00][00:30.50]Chorus <00:01.20>line\n[00:12:34]Verse\n[00:20.00]   \n[02:05.5]Last');
  assert.equal(parsed.synced, true);
  assert.deepEqual(parsed.lines, [
    { time: 0.5, text: 'Chorus line' },
    { time: 11.84, text: 'Verse' },
    { time: 30, text: 'Chorus line' },
    { time: 125, text: 'Last' },
  ]);
});

test('plain text keeps verses and drops a BOM', () => {
  const parsed = parseLyrics('\uFEFFFirst line\r\nSecond line\r\n\r\nNext verse\r\n');
  assert.equal(parsed.synced, false);
  assert.equal(parsed.plain, 'First line\nSecond line\n\nNext verse');
  assert.equal(parseLyrics('  \n\n').plain, null);
});

test('text files saved by Windows tools decode correctly', () => {
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Café', 'utf16le')])), 'Café');
  assert.equal(decodeText(Buffer.from([0x43, 0x61, 0x66, 0xe9])), 'Café', 'Windows-1252');
  assert.equal(decodeText(Buffer.from('Ça va', 'utf8')), 'Ça va');
});

test('sidecars: Song.txt is found (any case), .lrc wins, tag lyrics are the fallback', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-lyrics-'));
  t.after(() => fs.remove(dir));
  const song = path.join(dir, '01 - Song.flac');
  await fs.writeFile(song, 'x');
  const tags = path.join(dir, 'tags.txt');
  await fs.writeFile(tags, 'From the tags');

  assert.deepEqual(lyricsFor({ path: song, lyricsPath: tags }), { synced: false, lines: [], lyrics: 'From the tags', source: 'tags' });

  await fs.writeFile(path.join(dir, '01 - song.TXT'), 'Line one\nLine two');
  assert.deepEqual(lyricsFor({ path: song, lyricsPath: tags }), { synced: false, lines: [], lyrics: 'Line one\nLine two', source: 'file' });

  await fs.writeFile(path.join(dir, '01 - Song.lrc'), '[00:05.00]Synced');
  const synced = lyricsFor({ path: song });
  assert.equal(synced.synced, true);
  assert.deepEqual(synced.lines, [{ time: 5, text: 'Synced' }]);

  // A .txt that holds LRC timestamps is synced too.
  await fs.remove(path.join(dir, '01 - Song.lrc'));
  await fs.writeFile(path.join(dir, '01 - song.TXT'), '[00:01.00]Timed in a txt');
  assert.equal(lyricsFor({ path: song }).synced, true);

  assert.deepEqual(lyricsFor({ path: path.join(dir, 'other.mp3') }), { synced: false, lines: [], lyrics: null, source: null });
});

test('GET /api/media/lyrics/:id serves a .txt sidecar that was added after the scan', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-lyrics-route-'));
  const song = path.join(dir, 'Track.mp3');
  await fs.writeFile(song, 'x');
  const library = require('../services/library');
  const original = library.getById;
  library.getById = (id) => (id === 'song' ? { id: 'song', type: 'music', path: song } : null);
  const app = express();
  app.use('/api/media', require('../routes/media'));
  const server = app.listen(0);
  t.after(async () => { library.getById = original; server.close(); await fs.remove(dir); });
  const base = `http://127.0.0.1:${server.address().port}/api/media/lyrics`;

  let body = await (await fetch(`${base}/song`)).json();
  assert.equal(body.lyrics, null);
  assert.deepEqual(body.lines, []);

  await fs.writeFile(path.join(dir, 'Track.txt'), 'Now there are lyrics\n<script>alert(1)</script>');
  const res = await fetch(`${base}/song`);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  body = await res.json();
  assert.equal(body.synced, false);
  assert.equal(body.source, 'file');
  assert.equal(body.lyrics, 'Now there are lyrics\n<script>alert(1)</script>', 'raw text — the client escapes it');

  assert.equal((await fetch(`${base}/missing`)).status, 404);
});
