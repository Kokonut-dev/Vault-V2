'use strict';
// MusicBrainz in Fix metadata: songs are found by title + artist (recordings),
// the request is polite (contact User-Agent, one per second, cached), and
// applying a match changes music fields only — it used to rename the song to
// its album and write poster.jpg into the music folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('fs-extra');

const configModule = require('../config');
const memory = { metadata: { providers: { musicbrainz: { enabled: true }, tmdb: { enabled: false }, nfo: { enabled: true } } } };
configModule.getConfig = () => memory;
const agent = require('../services/agent');

const RECORDING = {
  recordings: [{
    id: 'rec-1',
    score: 100,
    title: 'Karma Police',
    length: 264000,
    'artist-credit': [{ name: 'Radiohead', joinphrase: '' }],
    'first-release-date': '1997-05-21',
    releases: [
      { id: 'rel-comp', title: 'Best Of', status: 'Official', date: '2008-06-02', 'release-group': { id: 'rg-comp', 'primary-type': 'Album', 'secondary-types': ['Compilation'] }, media: [{ position: 1, track: [{ number: '7' }] }] },
      { id: 'rel-single', title: 'Karma Police', status: 'Official', date: '1997-08-25', 'release-group': { id: 'rg-single', 'primary-type': 'Single' }, media: [{ position: 1, track: [{ number: '1' }] }] },
      { id: 'rel-ok', title: 'OK Computer', status: 'Official', date: '1997-05-21', 'release-group': { id: 'rg-ok', 'primary-type': 'Album' }, media: [{ position: 1, track: [{ number: '6' }] }] },
    ],
  }],
};

function mockFetch(t, handler) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers || {}, at: Date.now() });
    return handler(String(url));
  };
  t.after(() => { global.fetch = original; });
  return calls;
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('a song is searched as a recording with title and artist, and the album edition is picked', async (t) => {
  const calls = mockFetch(t, () => json(RECORDING));
  const { results, errors, off } = await agent.searchMatches({ query: 'Karma Police', type: 'music', artist: 'Radiohead', album: 'Unknown Album' });
  assert.deepEqual(errors, []);
  assert.deepEqual(off, []);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/ws/2/recording/');
  assert.equal(url.searchParams.get('query'), 'recording:"Karma Police" AND artist:"Radiohead"', 'placeholder album is not a search term');
  assert.match(calls[0].headers['User-Agent'], /^Vault\/\S+ \( https:\/\/github\.com\/Kokonut-dev\/Vault-V2 \)$/, 'MusicBrainz wants a contact in the UA');

  const [hit] = results;
  assert.equal(hit.kind, 'recording');
  assert.equal(hit.title, 'Karma Police');
  assert.equal(hit.artist, 'Radiohead');
  assert.equal(hit.album, 'OK Computer', 'the official studio album wins over a single or a compilation');
  assert.equal(hit.year, '1997');
  assert.equal(hit.track, 6);
  assert.equal(hit.poster, 'https://coverartarchive.org/release-group/rg-ok/front-500');

  // Same search again: from the cache, no second request.
  await agent.searchMatches({ query: 'Karma Police', type: 'music', artist: 'Radiohead' });
  assert.equal(calls.length, 1);
});

test('only an album searches releases; quotes in names are escaped', async (t) => {
  const calls = mockFetch(t, () => json({ releases: [{ id: 'r1', title: 'Say "Yes"', date: '2001', 'track-count': 11, 'artist-credit': [{ name: 'A', joinphrase: ' & ' }, { name: 'B' }], 'release-group': { id: 'rg1' } }] }));
  const { results } = await agent.searchMatches({ query: '', type: 'music', album: 'Say "Yes"', artist: 'A & B' });
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/ws/2/release/');
  assert.equal(url.searchParams.get('query'), 'release:"Say \\"Yes\\"" AND artist:"A & B"');
  assert.equal(results[0].kind, 'album');
  assert.equal(results[0].artist, 'A & B');
  assert.equal(results[0].tracks, 11);
});

test('requests are spaced at least a second apart', async (t) => {
  const calls = mockFetch(t, () => json({ recordings: [] }));
  await Promise.all([
    agent.searchMatches({ query: 'Song one', type: 'music' }),
    agent.searchMatches({ query: 'Song two', type: 'music' }),
  ]);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].at - calls[0].at >= 1000, `gap was ${calls[1].at - calls[0].at} ms`);
});

test('errors come back per provider in words; a switched-off provider is reported', async (t) => {
  mockFetch(t, () => json({ error: 'slow down' }, 503));
  const busy = await agent.searchMatches({ query: 'Rate limited song', type: 'music' });
  assert.deepEqual(busy.results, []);
  assert.equal(busy.errors[0].provider, 'musicbrainz');
  assert.match(busy.errors[0].message, /busy/);

  memory.metadata.providers.musicbrainz.enabled = false;
  t.after(() => { memory.metadata.providers.musicbrainz.enabled = true; });
  const off = await agent.searchMatches({ query: 'Anything', type: 'music' });
  assert.deepEqual(off.off, ['musicbrainz']);
  const tv = await agent.searchMatches({ query: 'Anything', type: 'tv' });
  assert.deepEqual(tv.off, ['tmdb'], 'the dialog\'s "tv" type reaches TMDB');
});

test('applying a song keeps it a song: music fields only, cover in Vault\'s covers folder', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-mb-'));
  t.after(() => fs.remove(dir));
  const song = path.join(dir, 'track06.mp3');
  await fs.writeFile(song, 'x');

  const safeFetch = require('../utils/safeFetch');
  const originalStream = safeFetch.safeFetchStream;
  const requested = [];
  safeFetch.safeFetchStream = async (url) => {
    requested.push(url);
    const { Readable } = require('node:stream');
    const res = Readable.from([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])]);
    res.headers = { 'content-type': 'image/png' };
    return { res };
  };
  t.after(() => { safeFetch.safeFetchStream = originalStream; });

  mockFetch(t, () => json(RECORDING));
  const { results } = await agent.searchMatches({ query: 'Karma Police', type: 'music', artist: 'Radiohead', album: 'OK Computer' });
  const item = { id: 'song-1', type: 'music', path: song, title: 'track06', overview: 'kept', genres: ['Rock'] };
  const { patch, coverSaved } = await agent.applyMatch(item, results[0]);

  assert.equal(patch.title, 'Karma Police', 'the song title, not the album title');
  assert.equal(patch.album, 'OK Computer');
  assert.equal(patch.artist, 'Radiohead');
  assert.equal(patch.year, 1997);
  assert.equal(patch.track, 6);
  assert.equal(patch.metadataSource, 'musicbrainz');
  for (const key of ['overview', 'genres', 'rating', 'posterPath', 'backdropPath']) assert.ok(!(key in patch), `${key} untouched`);
  assert.equal(coverSaved, true);
  assert.deepEqual(requested, ['https://coverartarchive.org/release-group/rg-ok/front-500']);
  assert.match(path.basename(patch.coverArtPath), /^cover-mb-song-1-\d+\.png$/);
  assert.ok(await fs.pathExists(patch.coverArtPath));
  assert.ok(!(await fs.pathExists(path.join(dir, 'poster.jpg'))), 'nothing is written into the music folder');

  // No art in the Cover Art Archive: the details still apply.
  safeFetch.safeFetchStream = async () => { throw new Error('HTTP 404'); };
  const again = await agent.applyMatch(item, results[0]);
  assert.equal(again.coverSaved, false);
  assert.ok(!('coverArtPath' in again.patch));
  assert.equal(again.patch.title, 'Karma Police');
  await fs.remove(patch.coverArtPath);
});

test('applying an album sets album details but leaves the song title alone', async () => {
  const { patch } = await agent.applyMatch({ id: 's2', title: 'Airbag' }, { provider: 'musicbrainz', kind: 'album', id: 'r9', title: 'OK Computer', album: 'OK Computer', artist: 'Radiohead', year: '1997' }, { downloadArtwork: false });
  assert.ok(!('title' in patch));
  assert.equal(patch.album, 'OK Computer');
  assert.equal(patch.year, 1997);
});
