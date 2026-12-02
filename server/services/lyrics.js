/**
 * Lyrics for a song: a sidecar file next to the audio, or the lyrics the
 * scanner found in the file's tags.
 *
 *   Song.mp3 + Song.lrc   synced lyrics ([mm:ss.xx] timestamps)
 *   Song.mp3 + Song.txt   plain lyrics (or synced, if it has timestamps)
 *
 * Sidecars are looked up when the lyrics are asked for, not only at scan
 * time: a file added (or fixed) later shows up straight away, without a
 * rescan. Matching is case-insensitive (`Song.LRC`, `song.txt`), the text is
 * decoded from UTF-8, UTF-16 (what Windows Notepad saves as "Unicode") or
 * Windows-1252, and files over 512 KB are ignored.
 */
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 512 * 1024;
const SIDECAR_EXTS = ['.lrc', '.txt']; // in order of preference

/** The sidecar lyrics file for an audio file, or null. */
function findSidecar(filePath) {
  if (!filePath) return null;
  const dir = path.dirname(filePath);
  const stem = path.basename(filePath, path.extname(filePath)).toLowerCase();
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const ext of SIDECAR_EXTS) {
    const name = names.find(n => n.toLowerCase() === stem + ext);
    if (!name) continue;
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_BYTES) return full;
    } catch { /* gone */ }
  }
  return null;
}

/** Bytes → text: BOM-aware UTF-8 / UTF-16, falling back to Windows-1252. */
function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  // UTF-16 without a BOM: every other byte of plain text is a zero.
  const sample = buffer.subarray(0, 400);
  let zeros = 0;
  for (let i = 1; i < sample.length; i += 2) if (sample[i] === 0) zeros++;
  if (sample.length >= 4 && zeros > sample.length / 4) return buffer.toString('utf16le');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // Not valid UTF-8: most likely an older Windows/Mac text file.
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

// [mm:ss], [mm:ss.x], [mm:ss.xx], [mm:ss.xxx] and the [mm:ss:xx] variant
const STAMP_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const LEADING_STAMPS_RE = /^(\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/;
// ID tags: [ar:Artist] [ti:Title] [al:Album] [by:…] [offset:+250] [length:…]
const TAG_RE = /^\s*\[([a-z#]+):(.*)\]\s*$/i;
// Enhanced LRC word timings: <00:12.34>
const WORD_STAMP_RE = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function stampSeconds(match) {
  const [, minutes, seconds, frac] = match;
  const fraction = frac ? Number(frac) / 10 ** frac.length : 0;
  return Number(minutes) * 60 + Number(seconds) + fraction;
}

/**
 * Parse lyrics text. Returns `{ synced, lines: [{ time, text }], plain }`:
 * synced lyrics have `lines` (sorted, an `[offset:]` tag applied); plain
 * lyrics have `plain` (ID tags removed). Both are empty for blank text.
 */
function parseLyrics(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let offset = 0;
  const lines = [];
  const plain = [];
  for (const line of raw.split('\n')) {
    const tag = TAG_RE.exec(line);
    if (tag && !/^\d+$/.test(tag[1])) {
      if (tag[1].toLowerCase() === 'offset') {
        const ms = Number(tag[2].trim());
        // A positive offset shows lyrics sooner.
        if (Number.isFinite(ms)) offset = ms / 1000;
      }
      continue;
    }
    const lead = LEADING_STAMPS_RE.exec(line);
    if (lead) {
      const words = line.slice(lead[0].length).replace(WORD_STAMP_RE, '').trim();
      for (const match of lead[0].matchAll(STAMP_RE)) {
        if (words) lines.push({ time: stampSeconds(match), text: words });
      }
      continue;
    }
    plain.push(line.replace(WORD_STAMP_RE, ''));
  }

  if (lines.length) {
    lines.sort((x, y) => x.time - y.time);
    return {
      synced: true,
      lines: lines.map(l => ({ time: Math.max(0, Math.round((l.time - offset) * 1000) / 1000), text: l.text })),
      plain: null,
    };
  }
  const body = plain.join('\n').replace(/^\n+|\s+$/g, '');
  return { synced: false, lines: [], plain: body || null };
}

function readText(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    return decodeText(fs.readFileSync(file));
  } catch {
    return null;
  }
}

/**
 * Lyrics for a library item: `{ synced, lines, lyrics, source }` where
 * `source` is `file` (sidecar), `online` (found online, kept in Vault's
 * cache because the music folder is read-only), `tags` (from the audio
 * file, cached by the scanner) or null.
 */
function lyricsFor(item) {
  const candidates = [
    ['file', findSidecar(item?.path)],
    // Found online for a song in a read-only folder (services/lyricsOnline).
    ['online', require('./lyricsOnline').cachedOnlineFile(item?.id)],
    ['tags', item?.lyricsPath],
  ];
  for (const [source, file] of candidates) {
    if (!file) continue;
    const text = readText(file);
    if (text === null) continue;
    const parsed = parseLyrics(text);
    if (parsed.synced || parsed.plain) {
      return { synced: parsed.synced, lines: parsed.lines, lyrics: parsed.plain, source };
    }
  }
  return { synced: false, lines: [], lyrics: null, source: null };
}

module.exports = { lyricsFor, findSidecar, parseLyrics, decodeText, MAX_BYTES };
