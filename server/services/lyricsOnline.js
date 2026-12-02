/**
 * Lyrics from the internet, via LRCLIB (https://lrclib.net) — a free, open
 * lyrics database with synced (LRC) and plain lyrics. No account or key.
 *
 * Found lyrics are saved as files next to the song, exactly as if you had
 * put them there yourself:
 *
 *   Song.mp3 → Song.lrc   when LRCLIB has synced lyrics
 *            → Song.txt   when it only has plain lyrics
 *
 * so they also work in other players and survive moving the library. When
 * the music folder can't be written to (a read-only share), the file goes
 * into Vault's own cache instead (cache/lyrics/online/<item id>.lrc|txt).
 *
 * Like the other online agents this is off until an admin turns it on
 * (Server → Metadata agents, or the button in the lyrics panel): until then
 * no song titles leave the server.
 *
 * LRCLIB asks clients to identify themselves, send one request at a time
 * with a short pause, and honour Retry-After on 429/503 — all done here.
 */
const fs = require('fs-extra');
const path = require('path');
const paths = require('../utils/paths');
const logger = require('../utils/logger');
const lyrics = require('./lyrics');

const BASE = 'https://lrclib.net/api';
const GAP_MS = 350;
const TIMEOUT_MS = 15000;
const MAX_RETRY_WAIT_S = 30;
const VERSION = (() => { try { return require('../package.json').version; } catch { return '3'; } })();
const USER_AGENT = `Vault v${VERSION} (https://github.com/Kokonut-dev/Vault-V2)`;

function enabled() {
  return require('./agent').isEnabled('lrclib');
}

// ---------------------------------------------------------------------------
// Requests: one at a time, a short pause between, Retry-After honoured.
// ---------------------------------------------------------------------------
let queue = Promise.resolve();
let lastAt = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function queued(fn) {
  const run = queue.then(async () => {
    const wait = lastAt + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await fn();
    } finally {
      lastAt = Date.now();
    }
  });
  queue = run.catch(() => {});
  return run;
}

class LrclibError extends Error {}

/** GET a LRCLIB endpoint. 404 → null. */
function request(pathAndQuery) {
  return queued(async () => {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(`${BASE}${pathAndQuery}`, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new LrclibError('LRCLIB did not answer in time');
        throw new LrclibError(`LRCLIB could not be reached — is this server online?${err.cause?.code ? ` (${err.cause.code})` : ''}`);
      }
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        await res.body?.cancel().catch(() => {});
        const after = Math.min(MAX_RETRY_WAIT_S, Math.max(1, Number(res.headers.get('retry-after')) || 2));
        await sleep(after * 1000 * (1 + Math.random() * 0.3));
        continue;
      }
      if (res.status === 429) throw new LrclibError('LRCLIB is busy (rate limit) — try again in a minute');
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new LrclibError(`LRCLIB answered ${res.status}`);
      }
      // The edge can answer with HTML under load; only trust JSON.
      if (!/json/i.test(res.headers.get('content-type') || '')) throw new LrclibError('LRCLIB sent an unexpected answer');
      return res.json();
    }
  });
}

// ---------------------------------------------------------------------------
// What to search for
// ---------------------------------------------------------------------------
function realTag(value) {
  const text = String(value || '').trim();
  return text && !/^unknown( artist| album)?$/i.test(text) ? text : '';
}

/** "02 Karma Police" / "3 - Lucky" (titles taken from file names) → the song title. */
function cleanTitle(title) {
  return String(title || '').replace(/^\s*(?:0\d{1,2}\s*[-._)]?|\d{1,3}\s*[-._)])\s+(?=\S)/, '').trim();
}

function songTags(item, overrides = {}) {
  const pick = (key, fallback) => (overrides[key] !== undefined ? String(overrides[key]).trim() : fallback);
  const duration = Math.round(Number(item.duration) || 0);
  return {
    title: pick('title', cleanTitle(item.title)),
    artist: pick('artist', realTag(item.artist) || realTag(item.albumArtist)),
    album: pick('album', realTag(item.album)),
    duration: duration >= 1 && duration <= 3600 ? duration : 0,
  };
}

function query(params) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) qs.set(key, String(value));
  return qs.toString();
}

/**
 * LRCLIB's best match for the song's "signature" (title + artist, with album
 * and duration to tell versions apart; it only matches within ±2 s). Needs a
 * title and an artist. Returns a record or null.
 */
async function bestMatch(tags) {
  if (!tags.title || !tags.artist) return null;
  const base = { track_name: tags.title, artist_name: tags.artist, duration: tags.duration || '' };
  const withAlbum = tags.album ? await request(`/get?${query({ ...base, album_name: tags.album })}`) : null;
  return withAlbum || request(`/get?${query(base)}`);
}

async function searchRecords(tags) {
  if (!tags.title && !tags.artist) return [];
  const params = tags.title
    ? { track_name: tags.title, artist_name: tags.artist }
    : { q: tags.artist };
  const list = await request(`/search?${query(params)}`);
  return Array.isArray(list) ? list : [];
}

function previewOf(record) {
  const parsed = lyrics.parseLyrics(record.plainLyrics || record.syncedLyrics || '');
  const text = parsed.synced ? parsed.lines.map(l => l.text) : String(parsed.plain || '').split('\n');
  return text.map(l => l.trim()).filter(Boolean).slice(0, 2).join(' / ');
}

function summary(record, tags, best) {
  const duration = Math.round(Number(record.duration) || 0);
  return {
    id: record.id,
    title: record.trackName || record.name || '',
    artist: record.artistName || '',
    album: record.albumName || '',
    duration,
    durationOff: tags.duration && duration ? Math.abs(duration - tags.duration) : null,
    synced: !!record.syncedLyrics,
    plain: !!record.plainLyrics,
    instrumental: !!record.instrumental,
    best: !!best,
    preview: previewOf(record),
  };
}

/**
 * Candidates for one song: LRCLIB's best match first (when the tags are good
 * enough for one), then search results — instrumental and far-off versions
 * last, synced lyrics before plain ones.
 */
async function findCandidates(item, overrides = {}) {
  const tags = songTags(item, overrides);
  const [best, found] = await Promise.all([bestMatch(tags), searchRecords(tags)]);
  const seen = new Set();
  const list = [];
  if (best?.id) { seen.add(best.id); list.push(summary(best, tags, true)); }
  for (const record of found) {
    if (!record?.id || seen.has(record.id)) continue;
    seen.add(record.id);
    list.push(summary(record, tags, false));
  }
  const rank = (c) => (c.best ? -100 : 0)
    + (c.instrumental || (!c.synced && !c.plain) ? 50 : 0)
    + (c.durationOff === null ? 3 : Math.min(c.durationOff, 20))
    + (c.synced ? 0 : 2);
  list.sort((a, b) => rank(a) - rank(b));
  return { tags, candidates: list.slice(0, 15) };
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------
class SaveError extends Error {
  constructor(message, status = 400, code = 'LYRICS_SAVE_FAILED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function onlineDir() {
  return paths.cacheDir('lyrics', 'online');
}

/** Lyrics Vault saved in its own cache for a song in a read-only folder. */
function cachedOnlineFile(itemId) {
  if (!itemId) return null;
  for (const ext of ['.lrc', '.txt']) {
    const file = path.join(onlineDir(), `${itemId}${ext}`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function lrcHeader(record) {
  const tag = (key, value) => (value ? `[${key}:${String(value).replace(/[\r\n\]]/g, ' ').trim()}]\n` : '');
  return tag('ar', record.artistName) + tag('ti', record.trackName) + tag('al', record.albumName)
    + tag('re', 'lrclib.net via Vault');
}

async function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.remove(tmp).catch(() => {});
    throw err;
  }
}

const READ_ONLY = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * Save a LRCLIB record's lyrics for `item`. An existing lyrics file is only
 * replaced with `replace: true`, and is then kept as `<file>.bak`.
 * Returns `{ file, location: 'folder'|'vault', synced }`.
 */
async function saveRecord(item, record, { replace = false } = {}) {
  if (!item?.path) throw new SaveError('This song has no file', 400);
  const synced = typeof record?.syncedLyrics === 'string' && record.syncedLyrics.trim();
  const plain = typeof record?.plainLyrics === 'string' && record.plainLyrics.trim();
  if (!synced && !plain) {
    throw new SaveError(record?.instrumental ? 'LRCLIB lists this song as instrumental' : 'That entry has no lyrics', 422, 'NO_LYRICS');
  }
  const ext = synced ? '.lrc' : '.txt';
  const text = synced ? `${lrcHeader(record)}${record.syncedLyrics.replace(/\r\n?/g, '\n').trimEnd()}\n` : `${record.plainLyrics.replace(/\r\n?/g, '\n').trimEnd()}\n`;

  const existing = lyrics.findSidecar(item.path);
  if (existing && !replace) throw new SaveError('This song already has a lyrics file', 409, 'LYRICS_EXIST');

  const dir = path.dirname(item.path);
  const target = path.join(dir, `${path.basename(item.path, path.extname(item.path))}${ext}`);
  try {
    if (existing) await fs.move(existing, `${existing}.bak`, { overwrite: true });
    await writeAtomic(target, text);
    // An older copy in Vault's cache would be stale now.
    for (const old of ['.lrc', '.txt']) await fs.remove(path.join(onlineDir(), `${item.id}${old}`)).catch(() => {});
    return { file: target, location: 'folder', synced: !!synced };
  } catch (err) {
    if (!READ_ONLY.has(err.code)) throw err;
    // A lyrics file we couldn't move aside would hide the new one.
    if (existing && fs.existsSync(existing)) {
      throw new SaveError('The music folder is read-only and already has a lyrics file for this song', 409, 'READ_ONLY');
    }
  }
  await fs.ensureDir(onlineDir());
  const file = path.join(onlineDir(), `${item.id}${ext}`);
  await writeAtomic(file, text);
  await fs.remove(path.join(onlineDir(), `${item.id}${ext === '.lrc' ? '.txt' : '.lrc'}`)).catch(() => {});
  return { file, location: 'vault', synced: !!synced };
}

async function saveById(item, lrclibId, options) {
  const id = Number(lrclibId);
  if (!Number.isInteger(id) || id <= 0) throw new SaveError('Unknown lyrics entry', 400);
  const record = await request(`/get/${id}`);
  if (!record) throw new SaveError('LRCLIB no longer has that entry', 404, 'NOT_FOUND');
  return { ...(await saveRecord(item, record, options)), record };
}

// ---------------------------------------------------------------------------
// "Find missing lyrics" for the whole music library
// ---------------------------------------------------------------------------
let job = null;   // the running (or last) run
let cancelRequested = false;

function jobStatus() {
  if (!job) return { running: false };
  const { items, ...rest } = job;
  return rest;
}

function hasLyrics(item, dirCache) {
  if (cachedOnlineFile(item.id)) return true;
  if (item.lyricsPath && fs.existsSync(item.lyricsPath)) return true;
  const dir = path.dirname(item.path || '');
  if (!dirCache.has(dir)) {
    let names = [];
    try { names = fs.readdirSync(dir).map(n => n.toLowerCase()); } catch { /* gone */ }
    dirCache.set(dir, new Set(names));
  }
  const names = dirCache.get(dir);
  const stem = path.basename(item.path, path.extname(item.path)).toLowerCase();
  return names.has(`${stem}.lrc`) || names.has(`${stem}.txt`);
}

/**
 * Look up every song without lyrics and save LRCLIB's best match. Only exact
 * signature matches are saved (title + artist, duration within ±2 s) — never
 * a guess from a keyword search — so songs without an artist tag are skipped.
 */
function startFetchMissing(songs) {
  if (job?.running) return jobStatus();
  if (!enabled()) throw new SaveError('LRCLIB is switched off', 409, 'PROVIDER_OFF');
  const events = require('./events');
  const dirCache = new Map();
  const missing = songs.filter(item => item?.path && !hasLyrics(item, dirCache));
  cancelRequested = false;
  const jobId = `lyrics-${Date.now()}`;
  job = {
    id: jobId,
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: missing.length,
    done: 0,
    synced: 0,
    plain: 0,
    notFound: 0,
    instrumental: 0,
    noArtist: 0,
    failed: 0,
    error: null,
    cancelled: false,
    notFoundTitles: [],
    items: missing,
  };
  events.jobStart(jobId, 'lyrics', 'Finding missing lyrics', missing.length);

  (async () => {
    let consecutiveErrors = 0;
    for (const item of missing) {
      if (cancelRequested) { job.cancelled = true; break; }
      const tags = songTags(item);
      try {
        if (!tags.title || !tags.artist) {
          job.noArtist++;
        } else {
          const record = await bestMatch(tags);
          if (!record) {
            job.notFound++;
            if (job.notFoundTitles.length < 50) job.notFoundTitles.push(`${tags.artist} — ${tags.title}`);
          } else if (!record.syncedLyrics && !record.plainLyrics) {
            job.instrumental++;
          } else {
            const saved = await saveRecord(item, record);
            job[saved.synced ? 'synced' : 'plain']++;
          }
        }
        consecutiveErrors = 0;
      } catch (err) {
        job.failed++;
        logger.warn(`[Lyrics] ${tags.artist} — ${tags.title}: ${err.message}`);
        // LRCLIB down or no internet: stop instead of failing every song.
        if (err instanceof LrclibError && ++consecutiveErrors >= 3) {
          job.error = err.message;
          break;
        }
      }
      job.done++;
      events.jobProgress(jobId, job.done, job.total);
    }
    job.running = false;
    job.finishedAt = new Date().toISOString();
    job.items = null;
    const found = job.synced + job.plain;
    logger.info(`[Lyrics] finished: ${found} found (${job.synced} synced), ${job.notFound} not found, ${job.noArtist} without artist, ${job.failed} failed`);
    events.jobFinish(jobId, job.error ? 'failed' : 'done', { error: job.error || undefined });
    events.broadcast('lyrics:finished', jobStatus());
  })().catch((err) => {
    logger.error(`[Lyrics] fetch-missing crashed: ${err.message}`);
    job.running = false;
    job.error = err.message;
    job.finishedAt = new Date().toISOString();
    events.jobFinish(jobId, 'failed', { error: err.message });
  });

  return jobStatus();
}

function cancelFetchMissing() {
  if (job?.running) cancelRequested = true;
  return jobStatus();
}

module.exports = {
  enabled,
  findCandidates,
  saveById,
  saveRecord,
  cachedOnlineFile,
  startFetchMissing,
  cancelFetchMissing,
  jobStatus,
  songTags,
  cleanTitle,
  SaveError,
  LrclibError,
  USER_AGENT,
};
