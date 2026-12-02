/**
 * Online metadata agents (opt-in).
 *
 * Nothing here runs unless a provider is explicitly enabled in config, and
 * every result is cached on disk so the library keeps working offline.
 *
 *  - `musicbrainz` — free, no key. Albums/artists + Cover Art Archive art.
 *  - `tmdb`        — needs an API key (movies/TV: poster, backdrop, synopsis,
 *                    cast, genres, rating, runtime).
 *  - `nfo`         — local `.nfo` / `*.info.json` sidecars (always available).
 */
const fs = require('fs-extra');
const path = require('path');
const { getConfig } = require('../config');
const logger = require('../utils/logger');
const { createJsonStore } = require('../utils/jsonStore');

const cache = createJsonStore('agent-cache.json', {});
// MusicBrainz asks every app for "name/version ( contact )" and throttles or
// blocks requests with a vague User-Agent — the old one had no contact.
const VERSION = (() => { try { return require('../package.json').version; } catch { return '3'; } })();
const USER_AGENT = `Vault/${VERSION} ( https://github.com/Kokonut-dev/Vault-V2 )`;

function providerConfig(name) {
  const config = getConfig();
  return config.metadata?.providers?.[name] || { enabled: false };
}

function isEnabled(name) {
  const cfg = providerConfig(name);
  if (!cfg.enabled) return false;
  if (name === 'tmdb') return !!cfg.apiKey;
  return true;
}

function cacheKey(provider, query) {
  return `${provider}:${String(query).toLowerCase().replace(/\s+/g, ' ').trim()}`;
}

function cacheGet(key, ttlHours = 24 * 30) {
  const all = cache.get();
  const hit = all[key];
  if (!hit) return null;
  if (Date.now() - new Date(hit.at).getTime() > ttlHours * 3600 * 1000) return null;
  return hit.value;
}

function cacheSet(key, value) {
  const all = cache.get();
  all[key] = { at: new Date().toISOString(), value };
  // keep the cache bounded
  const keys = Object.keys(all);
  if (keys.length > 2000) keys.slice(0, 500).forEach(k => delete all[k]);
  cache.set(all);
}

const MAX_ARTWORK_BYTES = 20 * 1024 * 1024;

async function downloadImage(url) {
  const { safeFetchStream } = require('../utils/safeFetch');
  const { res } = await safeFetchStream(url, { allowPrivate: false, timeoutMs: 20000, accept: 'image/*' });
  const type = String(res.headers['content-type'] || '');
  if (!/^image\//i.test(type)) {
    res.resume();
    throw new Error(`not an image (${type || 'no content type'})`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > MAX_ARTWORK_BYTES) {
      res.destroy();
      throw new Error('image too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    // Provider APIs (fixed hosts) — but never wait forever on one.
    signal: options.signal || AbortSignal.timeout(15000),
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(options.headers || {}) },
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// TMDB
// ---------------------------------------------------------------------------
// The Fix metadata dialog says `tv`; older callers said `show` / `series`.
const TV_TYPES = new Set(['tv', 'show', 'series']);

async function tmdbSearch(query, type = 'movie', year = null) {
  const cfg = providerConfig('tmdb');
  const isTv = TV_TYPES.has(type);
  const endpoint = isTv ? 'tv' : 'movie';
  const params = new URLSearchParams({ api_key: cfg.apiKey, query, include_adult: 'false' });
  if (year) params.set(isTv ? 'first_air_date_year' : 'year', String(year));
  const data = await fetchJson(`https://api.themoviedb.org/3/search/${endpoint}?${params}`);
  return (data.results || []).slice(0, 10).map(r => ({
    provider: 'tmdb',
    kind: endpoint,
    id: String(r.id),
    title: r.title || r.name,
    year: (r.release_date || r.first_air_date || '').slice(0, 4) || null,
    overview: r.overview || '',
    poster: r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : null,
    backdrop: r.backdrop_path ? `https://image.tmdb.org/t/p/w1280${r.backdrop_path}` : null,
    rating: r.vote_average || null,
  }));
}

/**
 * The age rating from a TMDb record: the configured region first (e.g.
 * "NL"), then the US, then any region that has one.
 */
function tmdbCertification(data, region) {
  const byRegion = new Map();
  for (const entry of data.content_ratings?.results || []) {
    if (entry.rating) byRegion.set(entry.iso_3166_1, entry.rating);
  }
  for (const entry of data.release_dates?.results || []) {
    const cert = (entry.release_dates || []).map(r => r.certification).find(Boolean);
    if (cert) byRegion.set(entry.iso_3166_1, cert);
  }
  const wanted = [String(region || '').toUpperCase(), 'US'].filter(Boolean);
  for (const code of wanted) if (byRegion.has(code)) return code === 'US' ? byRegion.get(code) : `${code}:${byRegion.get(code)}`;
  const [code, cert] = byRegion.entries().next().value || [];
  return cert ? `${code}:${cert}` : null;
}

async function tmdbDetails(id, kind = 'movie') {
  const cfg = providerConfig('tmdb');
  const extra = kind === 'tv' ? 'content_ratings' : 'release_dates';
  const data = await fetchJson(`https://api.themoviedb.org/3/${kind}/${id}?api_key=${cfg.apiKey}&append_to_response=credits,images,${extra}`);
  const isTv = kind === 'tv';
  return {
    provider: 'tmdb',
    id: String(data.id),
    kind,
    title: data.title || data.name,
    year: ((data.release_date || data.first_air_date) || '').slice(0, 4) || null,
    overview: data.overview || '',
    tagline: data.tagline || null,
    contentRating: tmdbCertification(data, cfg.region),
    runtime: data.runtime || (data.episode_run_time && data.episode_run_time[0]) || null,
    genres: (data.genres || []).map(g => g.name),
    rating: data.vote_average || null,
    poster: data.poster_path ? `https://image.tmdb.org/t/p/w500${data.poster_path}` : null,
    backdrop: data.backdrop_path ? `https://image.tmdb.org/t/p/w1280${data.backdrop_path}` : null,
    cast: ((data.credits && data.credits.cast) || []).slice(0, 12).map(c => ({
      name: c.name,
      character: c.character,
      image: c.profile_path ? `https://image.tmdb.org/t/p/w185${c.profile_path}` : null,
    })),
    directors: ((data.credits && data.credits.crew) || []).filter(c => c.job === 'Director').map(c => c.name),
    images: ((data.images && data.images.posters) || []).slice(0, 12).map(p => ({
      url: `https://image.tmdb.org/t/p/w500${p.file_path}`,
      language: p.iso_639_1,
      votes: p.vote_average,
    })),
  };
}

// ---------------------------------------------------------------------------
// MusicBrainz + Cover Art Archive
//
// - Songs are looked up as *recordings* (title + artist), which also gives
//   the album, year, track number and the album's cover. Searching releases
//   (albums) named after the song — what this used to do with the dialog's
//   song title — rarely found anything.
// - MusicBrainz allows one request per second per app; requests are queued.
// - Answers are cached for a week (agent-cache.json).
// ---------------------------------------------------------------------------
const MB_BASE = 'https://musicbrainz.org/ws/2';
const MB_GAP_MS = 1100;
let mbQueue = Promise.resolve();
let mbLast = 0;

/** Run `fn` no sooner than MB_GAP_MS after the previous MusicBrainz call. */
function mbThrottle(fn) {
  const run = mbQueue.then(async () => {
    const wait = mbLast + MB_GAP_MS - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    mbLast = Date.now();
    return fn();
  });
  mbQueue = run.catch(() => {});
  return run;
}

async function mbFetch(pathAndQuery) {
  const url = `${MB_BASE}${pathAndQuery}`;
  const key = cacheKey('musicbrainz', url);
  const hit = cacheGet(key, 24 * 7);
  if (hit) return hit;
  let data;
  try {
    data = await mbThrottle(() => fetchJson(url));
  } catch (err) {
    // Say what happened in words the dialog can show.
    if (/^503\b/.test(err.message)) throw new Error('MusicBrainz is busy (rate limit) — try again in a moment');
    if (/^(400|403)\b/.test(err.message)) throw new Error(`MusicBrainz refused the request (${err.message})`);
    if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new Error('MusicBrainz did not answer in time');
    // Undici reports DNS, refused and reset connections as "fetch failed".
    if (err.message === 'fetch failed' || err.cause?.code) throw new Error(`MusicBrainz could not be reached — is this server online?${err.cause?.code ? ` (${err.cause.code})` : ''}`);
    throw err;
  }
  cacheSet(key, data);
  return data;
}

/** A value for a Lucene phrase: `"…"` with quotes and backslashes escaped. */
function phrase(value) {
  return `"${String(value).replace(/[\\"]/g, '\\$&')}"`;
}

/** Placeholder tags from the scanner aren't search terms. */
function realTag(value) {
  const text = String(value || '').trim();
  return text && !/^unknown( artist| album)?$/i.test(text) ? text : '';
}

function creditName(credits) {
  return (credits || []).map(c => `${c.name || c.artist?.name || ''}${c.joinphrase || ''}`).join('').trim() || null;
}

function coverUrl({ releaseGroupId, releaseId }, size = 500) {
  // The release group (the album across all its editions) has art far more
  // often than one particular pressing.
  if (releaseGroupId) return `https://coverartarchive.org/release-group/${releaseGroupId}/front-${size}`;
  if (releaseId) return `https://coverartarchive.org/release/${releaseId}/front-${size}`;
  return null;
}

/** The release to take album/year/track from: an official album, earliest first. */
function pickRelease(releases = []) {
  const rank = (r) => {
    const type = r['release-group']?.['primary-type'];
    const secondary = r['release-group']?.['secondary-types'] || [];
    let score = 0;
    if (r.status === 'Official') score -= 4;
    if (type === 'Album') score -= 3;
    else if (type === 'EP') score -= 2;
    else if (type === 'Single') score -= 1;
    if (secondary.length) score += 3; // compilations, live, soundtracks…
    return score;
  };
  return [...releases].sort((a, b) => rank(a) - rank(b) || String(a.date || '9999').localeCompare(String(b.date || '9999')))[0] || null;
}

async function musicbrainzSearchRecordings({ title, artist = '', album = '' }) {
  const parts = [`recording:${phrase(title)}`];
  if (realTag(artist)) parts.push(`artist:${phrase(artist)}`);
  if (realTag(album)) parts.push(`release:${phrase(album)}`);
  const data = await mbFetch(`/recording/?query=${encodeURIComponent(parts.join(' AND '))}&fmt=json&limit=10`);
  return (data.recordings || []).map((r) => {
    const release = pickRelease(r.releases);
    const media = (release?.media || [])[0];
    const track = (media?.track || [])[0];
    const releaseGroupId = release?.['release-group']?.id || null;
    return {
      provider: 'musicbrainz',
      kind: 'recording',
      id: r.id,
      title: r.title,
      artist: creditName(r['artist-credit']),
      album: release?.title || null,
      year: (release?.date || r['first-release-date'] || '').slice(0, 4) || null,
      track: track?.number && /^\d+$/.test(track.number) ? Number(track.number) : null,
      disc: media?.position || null,
      duration: r.length ? Math.round(r.length / 1000) : null,
      releaseId: release?.id || null,
      releaseGroupId,
      poster: coverUrl({ releaseGroupId, releaseId: release?.id }),
      thumb: coverUrl({ releaseGroupId, releaseId: release?.id }, 250),
      score: r.score ?? null,
      overview: '',
    };
  });
}

async function musicbrainzSearchReleases({ album, artist = '' }) {
  const parts = [`release:${phrase(album)}`];
  if (realTag(artist)) parts.push(`artist:${phrase(artist)}`);
  const data = await mbFetch(`/release/?query=${encodeURIComponent(parts.join(' AND '))}&fmt=json&limit=8`);
  return (data.releases || []).map((r) => {
    const releaseGroupId = r['release-group']?.id || null;
    return {
      provider: 'musicbrainz',
      kind: 'album',
      id: r.id,
      title: r.title,
      album: r.title,
      year: (r.date || '').slice(0, 4) || null,
      artist: creditName(r['artist-credit']),
      tracks: r['track-count'] || null,
      releaseId: r.id,
      releaseGroupId,
      poster: coverUrl({ releaseGroupId, releaseId: r.id }),
      thumb: coverUrl({ releaseGroupId, releaseId: r.id }, 250),
      score: r.score ?? null,
      overview: '',
    };
  });
}

/**
 * `title` → songs (recordings); only `album` → albums. Artist and album
 * narrow either search.
 */
async function musicbrainzSearch({ artist = '', album = '', title = '' }) {
  if (realTag(title)) return musicbrainzSearchRecordings({ title, artist, album });
  if (realTag(album)) return musicbrainzSearchReleases({ album, artist });
  return [];
}

// ---------------------------------------------------------------------------
// Local .nfo / info.json sidecars
// ---------------------------------------------------------------------------
function readNfo(filePath) {
  const dir = path.dirname(filePath);
  const stem = path.basename(filePath, path.extname(filePath));
  const candidates = [
    path.join(dir, `${stem}.nfo`),
    path.join(dir, `${stem}.info.json`),
    path.join(dir, 'movie.nfo'),
    path.join(dir, 'tvshow.nfo'),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      if (candidate.endsWith('.json')) {
        const data = fs.readJsonSync(candidate);
        // yt-dlp writes `age_limit` (a plain age, 0 = everyone).
        const age = Number.isInteger(data.age_limit) && data.age_limit > 0 ? String(data.age_limit) : null;
        const label = data.contentRating || data.content_rating || data.certification || age;
        return { provider: 'nfo', source: candidate, ...data, contentRating: label ? String(label) : null };
      }
      const xml = fs.readFileSync(candidate, 'utf8');
      const pick = tag => {
        const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
        return m ? m[1].trim() : null;
      };
      return {
        provider: 'nfo',
        source: candidate,
        title: pick('title'),
        year: pick('year'),
        overview: pick('plot') || pick('outline'),
        rating: pick('rating') ? Number(pick('rating')) : null,
        // Kodi/Jellyfin/Emby put the age rating in <mpaa> ("PG-13",
        // "NL:12", "Rated R"); some tools use <certification>.
        contentRating: pick('mpaa') || pick('certification') || null,
        genres: [...xml.matchAll(/<genre[^>]*>([\s\S]*?)<\/genre>/gi)].map(m => m[1].trim()),
        poster: pick('poster') || pick('thumb'),
        backdrop: pick('fanart') || null,
      };
    } catch {}
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Which providers are usable right now (used by the Settings UI). */
/**
 * `enabled` = the provider is actually used for matching. `switchedOn` is the
 * stored on/off flag and `hasKey` whether an API key is saved — TMDb needs
 * both, so the Server page can say *why* it isn't active. Keys never leave
 * the server.
 */
function status() {
  const tmdb = providerConfig('tmdb');
  const musicbrainz = providerConfig('musicbrainz');
  const nfo = providerConfig('nfo');
  const lrclib = providerConfig('lrclib');
  return {
    tmdb: { enabled: isEnabled('tmdb'), requiresKey: true, switchedOn: !!tmdb.enabled, hasKey: !!tmdb.apiKey },
    musicbrainz: { enabled: isEnabled('musicbrainz'), requiresKey: false, switchedOn: !!musicbrainz.enabled, hasKey: false },
    nfo: { enabled: nfo.enabled !== false, requiresKey: false, switchedOn: nfo.enabled !== false, hasKey: false },
    lrclib: { enabled: isEnabled('lrclib'), requiresKey: false, switchedOn: !!lrclib.enabled, hasKey: false },
  };
}

/**
 * Search the providers that fit `type`. Returns `{ results, errors, off }`:
 * `errors` are `{ provider, message }` and `off` lists the providers that
 * would have been asked but are switched off (or lack a key), so the dialog
 * can say so instead of a bare "No matches found".
 */
async function searchMatches({ query = '', type = 'movie', year = null, artist = '', album = '' }) {
  const results = [];
  const errors = [];
  const off = [];

  if (type === 'movie' || TV_TYPES.has(type)) {
    if (!isEnabled('tmdb')) off.push('tmdb');
    else if (query) {
      try {
        results.push(...await tmdbSearch(query, type, year));
      } catch (err) {
        errors.push({ provider: 'tmdb', message: err.message });
      }
    }
  }

  if (type === 'music' || type === 'audiobook') {
    if (!isEnabled('musicbrainz')) off.push('musicbrainz');
    else {
      try {
        results.push(...await musicbrainzSearch({ title: query, artist, album }));
      } catch (err) {
        errors.push({ provider: 'musicbrainz', message: err.message });
      }
    }
  }

  return { results, errors, off };
}

/**
 * Fetch a full record and (optionally) download artwork + sidecar to disk.
 * Artwork files are written as `poster.jpg` / `backdrop.jpg` next to the media
 * file, which the scanner already understands — so it survives a rescan and the
 * library stays consistent.
 */
async function applyMatch(item, match, options = {}) {
  const { downloadArtwork = true } = options;
  if (match.provider === 'musicbrainz') return applyMusicMatch(item, match, { downloadArtwork });
  let details = match;

  if (match.provider === 'tmdb' && !match.cast) {
    details = await tmdbDetails(match.id, match.kind || 'movie');
  }

  const dir = path.dirname(item.path);
  const written = {};

  async function download(url, name) {
    if (!url || !downloadArtwork) return null;
    const target = path.join(dir, name);
    try {
      // The URL comes from the match the browser sent, so it goes through
      // safeFetch (no LAN/loopback/metadata addresses, redirects re-checked),
      // must be an image, and is capped in size. A plain fetch() let any
      // profile make the server download any URL next to a media file.
      const buffer = await downloadImage(url);
      await fs.writeFile(target, buffer);
      written[name] = target;
      return target;
    } catch (err) {
      logger.warn(`[Agent] artwork download failed (${name}): ${err.message}`);
      return null;
    }
  }

  await download(details.poster, 'poster.jpg');
  await download(details.backdrop, 'backdrop.jpg');

  const patch = {
    title: details.title || item.title,
    year: details.year || item.year,
    description: details.overview || item.description,
    genre: (details.genres && details.genres[0]) || item.genre,
    genres: details.genres || item.genres || [],
    rating: details.rating ? Math.round(details.rating * 10) / 10 : item.rating,
    cast: details.cast || item.cast || [],
    tagline: details.tagline || item.tagline || null,
    contentRating: details.contentRating || item.contentRating || null,
    metadataSource: details.provider,
    metadataSourceId: details.id || null,
    metadataMatchedAt: new Date().toISOString(),
  };
  if (written['poster.jpg']) patch.posterPath = written['poster.jpg'];
  if (written['backdrop.jpg']) patch.backdropPath = written['backdrop.jpg'];
  if (details.runtime && !item.duration) patch.duration = details.runtime * 60;

  return { patch, details };
}

/** `.png` / `.webp` / `.jpg` from the first bytes of an image. */
function imageExtension(buffer) {
  if (buffer.length > 8 && buffer[0] === 0x89 && buffer.toString('latin1', 1, 4) === 'PNG') return '.png';
  if (buffer.length > 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  return '.jpg';
}

/**
 * A MusicBrainz song or album picked in Fix metadata.
 *
 * Only music fields change: title (songs only), artist, album, year, track
 * and disc. Before, the movie path ran: the song was renamed to the *album*
 * title and its description, genres and rating were blanked.
 *
 * The cover is saved in Vault's own covers folder for this item. The movie
 * path wrote `poster.jpg` into the music folder, which the scanner then gave
 * to every song in that folder — and in the folder above it.
 */
async function applyMusicMatch(item, match, { downloadArtwork }) {
  const patch = {
    metadataSource: 'musicbrainz',
    metadataSourceId: match.id || null,
    metadataMatchedAt: new Date().toISOString(),
  };
  const set = (key, value) => {
    if (value !== undefined && value !== null && value !== '') patch[key] = value;
  };
  if (match.kind === 'recording') {
    set('title', match.title);
    set('track', Number.isInteger(match.track) && match.track > 0 ? match.track : null);
    set('disc', Number.isInteger(match.disc) && match.disc > 0 ? match.disc : null);
  }
  set('artist', match.artist);
  set('album', match.album || (match.kind === 'album' ? match.title : null));
  const year = parseInt(match.year, 10);
  if (year > 0) patch.year = year;

  let coverSaved = false;
  if (downloadArtwork && match.poster) {
    try {
      const buffer = await downloadImage(match.poster);
      const dir = require('../utils/paths').cacheDir('covers');
      await fs.ensureDir(dir);
      // `cover-` marks it as a chosen cover for the scanner (kept over rescans).
      const file = path.join(dir, `cover-mb-${item.id}-${Date.now()}${imageExtension(buffer)}`);
      await fs.writeFile(file, buffer);
      // An earlier MusicBrainz cover for this item is replaced, not piled up.
      const previous = item.coverArtPath && path.basename(item.coverArtPath).startsWith(`cover-mb-${item.id}-`) ? item.coverArtPath : null;
      if (previous && path.dirname(path.resolve(previous)) === path.resolve(dir)) await fs.remove(previous).catch(() => {});
      patch.coverArtPath = file;
      coverSaved = true;
    } catch (err) {
      // Many releases have no art in the Cover Art Archive (404): keep the
      // item's own cover and say so.
      logger.warn(`[Agent] no cover from MusicBrainz for ${item.id}: ${err.message}`);
    }
  }
  return { patch, details: match, coverSaved };
}

async function flush() {
  await cache.flush();
}

module.exports = { status, searchMatches, applyMatch, readNfo, tmdbCertification, tmdbDetails, tmdbSearch, musicbrainzSearch, flush, isEnabled };
