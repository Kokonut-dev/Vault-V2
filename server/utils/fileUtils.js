const fs = require('fs-extra');
const path = require('path');
const crypto = require('crypto');

const fileSizeCache = new Map();
const parseCache = new Map();
const CACHE_TTL = 60000;

function getFileHash(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', data => hash.update(data));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function ensureDir(dir) {
  fs.ensureDirSync(dir);
}

function getFileSize(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.size;
  } catch {
    return 0;
  }
}

async function getFileSizeAsync(filePath) {
  const cached = fileSizeCache.get(filePath);
  if (cached && Date.now() - cached.t < CACHE_TTL) return cached.size;
  try {
    const stat = await fs.stat(filePath);
    fileSizeCache.set(filePath, { size: stat.size, t: Date.now() });
    return stat.size;
  } catch {
    return 0;
  }
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function getExtension(filePath) {
  return path.extname(filePath).toLowerCase();
}

function isMediaFile(filePath, supportedExtensions) {
  const ext = getExtension(filePath);
  return supportedExtensions.includes(ext);
}

function parseMovieFilename(filename) {
  if (parseCache.has(filename)) return parseCache.get(filename);
  
  const base = path.basename(filename, path.extname(filename));
  let title = base;
  let year = null;
  let season = null;
  let episode = null;

  const yearMatch = base.match(/[\(\[]?((?:19|20)\d{2})[\)\]]?/);
  if (yearMatch) {
    year = parseInt(yearMatch[1], 10);
    title = base.substring(0, yearMatch.index).replace(/[\.\-_]+$/g, '').replace(/[\.\-_]/g, ' ').trim();
  }

  const seMatch = base.match(/[Ss](\d{1,2})[Ee](\d{1,3})|(\d{1,2})x(\d{1,3})|[Ss]eason\s*(\d+)\s*[Ee]pisode\s*(\d+)/i);
  if (seMatch) {
    if (seMatch[1] && seMatch[2]) {
      season = parseInt(seMatch[1], 10);
      episode = parseInt(seMatch[2], 10);
    } else if (seMatch[3] && seMatch[4]) {
      season = parseInt(seMatch[3], 10);
      episode = parseInt(seMatch[4], 10);
    } else if (seMatch[5] && seMatch[6]) {
      season = parseInt(seMatch[5], 10);
      episode = parseInt(seMatch[6], 10);
    }
    const seIndex = base.search(/[Ss]\d+[Ee]\d+|\d+x\d+/i);
    if (seIndex > 0) {
      title = base.substring(0, seIndex).replace(/[\.\-_]+$/g, '').replace(/[\.\-_]/g, ' ').trim();
    }
  }

  if (!title) title = base.replace(/[\.\-_]/g, ' ').trim();

  const result = { title: title || base, year, season, episode };
  if (parseCache.size > 500) {
    const firstKey = parseCache.keys().next().value;
    parseCache.delete(firstKey);
  }
  parseCache.set(filename, result);
  return result;
}

async function cleanCache(cacheDir, maxSizeMB) {
  try {
    if (!fs.existsSync(cacheDir)) return;
    const files = await fs.readdir(cacheDir);
    let totalSize = 0;
    const fileInfos = [];
    // Batch stat for speed
    const statPromises = files.map(async (file) => {
      const fp = path.join(cacheDir, file);
      try {
        const stat = await fs.stat(fp);
        if (stat.isFile()) return { path: fp, size: stat.size, mtime: stat.mtimeMs };
      } catch {}
      return null;
    });
    const results = await Promise.all(statPromises);
    for (const info of results) {
      if (info) {
        totalSize += info.size;
        fileInfos.push(info);
      }
    }
    const maxBytes = maxSizeMB * 1024 * 1024;
    if (totalSize > maxBytes) {
      fileInfos.sort((a, b) => a.mtime - b.mtime);
      for (const info of fileInfos) {
        if (totalSize <= maxBytes * 0.8) break;
        try {
          await fs.remove(info.path);
          totalSize -= info.size;
        } catch {}
      }
    }
  } catch (err) {
    console.warn('[Cache] Clean failed:', err.message);
  }
}

// ---------------------------------------------------------------------------
// F-15: non-blocking, crash-safe JSON persistence
// ---------------------------------------------------------------------------

// Per-file write chains — concurrent saves to the same path serialize instead
// of racing on the temp file.
const writeChains = new Map();

// ---------------------------------------------------------------------------
// Durable saves and a last good copy
//
// A save goes: write `<file>.tmp` → fsync it → (keep the current file as
// `<file>.bak`) → rename over `<file>` → fsync the folder.
//
// - The fsyncs are what make "atomic" survive a power cut. Without them the
//   rename can reach the disk before the data does, and on many filesystems
//   (exFAT/FAT32 USB drives, NTFS, APFS, ext4 without auto_da_alloc) the
//   file comes back empty after the plug is pulled.
// - `.bak` is a *copy* (not a hard link), so a file edited in place by hand
//   can't change the backup with it. For data files (writeJsonAtomic) it is
//   refreshed at most once per BACKUP_EVERY_MS per file, which bounds the
//   extra disk work while a scan saves the library over and over; small,
//   rarely saved files (writeFileAtomicSync: config.json) back up on every
//   save. readJsonOrQuarantine and the config loader fall back to it when
//   the main file can't be read.
// ---------------------------------------------------------------------------

const BACKUP_SUFFIX = '.bak';
const BACKUP_EVERY_MS = 60 * 1000;
const lastBackupAt = new Map();

function backupDue(filePath, now = Date.now()) {
  const last = lastBackupAt.get(filePath);
  return last === undefined || now - last >= BACKUP_EVERY_MS;
}

/** fsync a folder so a rename inside it is on disk (no-op on Windows). */
async function syncDir(dir) {
  if (process.platform === 'win32') return;
  let handle;
  try {
    handle = await fs.promises.open(dir, 'r');
    await handle.sync();
  } catch { /* best effort: some filesystems can't fsync a folder */ } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function syncDirSync(dir) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch { /* best effort */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ }
  }
}

/** Copy the current file to `<file>.bak` (via a temp name, so a half-made
 *  backup never replaces a good one). Never throws: a missing backup must
 *  not stop the real save. */
async function keepBackup(filePath) {
  if (!backupDue(filePath)) return true;
  const bak = filePath + BACKUP_SUFFIX;
  const tmp = `${bak}.tmp`;
  try {
    await fs.promises.copyFile(filePath, tmp, fs.constants.COPYFILE_FICLONE);
    await fs.promises.rename(tmp, bak);
    lastBackupAt.set(filePath, Date.now());
    return true;
  } catch (err) {
    // Nothing to keep yet (first save), or no room for the copy.
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    return err.code !== 'ENOENT';
  }
}

/**
 * The file didn't exist before this save, but a `.bak` does: it is left over
 * from before the file was deleted (e.g. "delete config.json to start over")
 * and would bring old data back if the new file were ever damaged. Replace it
 * with the file just written.
 */
function dropStaleBackupSync(filePath) {
  const bak = filePath + BACKUP_SUFFIX;
  if (!fs.existsSync(bak)) return;
  try {
    fs.copyFileSync(filePath, bak);
    lastBackupAt.set(filePath, Date.now());
  } catch { /* best effort */ }
}

/** Sync version for small files. Only a file that still parses as JSON is
 *  kept: config.json can be edited by hand while Vault runs, and a typo must
 *  not become the "last good copy". */
function keepBackupSync(filePath) {
  const bak = filePath + BACKUP_SUFFIX;
  const tmp = `${bak}.tmp`;
  try {
    JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    fs.copyFileSync(filePath, tmp, fs.constants.COPYFILE_FICLONE);
    fs.renameSync(tmp, bak);
    lastBackupAt.set(filePath, Date.now());
    return true;
  } catch (err) {
    // Missing, unreadable or not JSON: leave the existing backup alone.
    try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
    return err.code !== 'ENOENT';
  }
}

/**
 * Write text to a file durably and atomically (see above). Synchronous — for
 * small files that are saved rarely (config.json, the signed-out token list).
 *
 * @param {string} filePath
 * @param {string} text
 * @param {{ backup?: boolean, mode?: number }} [options] `backup: false` skips
 *   the `.bak` copy (used when the current file is the broken one).
 */
function writeFileAtomicSync(filePath, text, options = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const hadFile = options.backup === false ? true : keepBackupSync(filePath);
  const tmp = `${filePath}.tmp`;
  const fd = fs.openSync(tmp, 'w', options.mode);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
  syncDirSync(dir);
  if (!hadFile) dropStaleBackupSync(filePath);
}

/**
 * Write JSON off the event loop, atomically and durably: serialize to
 * `<file>.tmp`, fsync it, keep the current file as `<file>.bak` (at most once
 * a minute), rename over the target and fsync the folder. A crash or power
 * cut mid-save leaves either the old or the new file — never an empty one —
 * and compact output (no `spaces: 2`) keeps large libraries small and fast.
 *
 * @param {string} filePath destination path
 * @param {*} data JSON-serializable value
 * @returns {Promise<void>} resolves when the file is durably replaced
 */
function writeJsonAtomic(filePath, data) {
  const prev = writeChains.get(filePath) || Promise.resolve();
  const next = prev
    .then(async () => {
      const dir = path.dirname(filePath);
      await fs.ensureDir(dir);
      // Serialize when this write runs, so a queued save stores the latest data.
      const text = JSON.stringify(data) ?? 'null';
      const tmpPath = `${filePath}.tmp`;
      const handle = await fs.promises.open(tmpPath, 'w');
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const hadFile = await keepBackup(filePath);
      await fs.promises.rename(tmpPath, filePath);
      await syncDir(dir);
      if (!hadFile) dropStaleBackupSync(filePath);
    });
  // Store the settled state so later writes proceed even after a failure;
  // the caller still sees the rejection.
  writeChains.set(filePath, next.catch(() => {}));
  return next;
}

/**
 * Pipe a file to a response, ending it cleanly if the read fails (file
 * deleted or unreadable mid-way). A bare createReadStream().pipe(res) left
 * the request hanging and could emit an unhandled 'error'.
 */
function pipeFile(file, res) {
  const stream = fs.createReadStream(file);
  stream.on('error', (err) => {
    if (!res.headersSent) res.status(err.code === 'ENOENT' ? 404 : 500).json({ error: 'Could not read file' });
    else res.destroy(err);
  });
  res.on('close', () => stream.destroy());
  return stream.pipe(res);
}

/** Parse a JSON file and check its shape against `fallback` (list vs object). */
function readJsonShaped(filePath, fallback) {
  try {
    // Strip a byte-order mark (Windows Notepad adds one), as readJsonSync did.
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    const wantArray = Array.isArray(fallback);
    const okShape = wantArray ? Array.isArray(value)
      : (fallback && typeof fallback === 'object') ? (value && typeof value === 'object' && !Array.isArray(value))
        : true;
    if (okShape) return { ok: true, value };
    return { ok: false, error: `expected ${wantArray ? 'a list' : 'an object'}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Read a JSON data file for a store. A missing file gives `fallback`. A file
 * that can't be parsed — or isn't the expected shape (array vs object) — is
 * moved aside to `<file>.corrupt-<timestamp>`, so the next save can't
 * overwrite the only copy of the user's data with an empty list. (Before, a
 * single bad byte meant the whole history, playlists or library were
 * silently replaced.)
 *
 * Then the last good copy, `<file>.bak` (kept by every save), is put back in
 * its place and used. Only when there is no usable backup either does the
 * store start from `fallback`.
 *
 * @param {string} filePath
 * @param {*} fallback value used when the file is missing or unreadable
 * @param {{ onCorrupt?: (info: { file: string, backup: string|null, error: string, restored: boolean }) => void }} [options]
 */
function readJsonOrQuarantine(filePath, fallback, options = {}) {
  if (!fs.existsSync(filePath)) return fallback;
  const read = readJsonShaped(filePath, fallback);
  if (read.ok) {
    // Files from before backups existed (or never saved twice) get their
    // first last-good copy now, while they're known to be readable.
    if (!fs.existsSync(filePath + BACKUP_SUFFIX)) {
      try { fs.copyFileSync(filePath, filePath + BACKUP_SUFFIX); } catch { /* read-only: fine */ }
    }
    return read.value;
  }
  const { error } = read;

  let backup = `${filePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.moveSync(filePath, backup, { overwrite: false });
  } catch {
    backup = null;
  }

  // The last good copy goes back in place (on disk too: otherwise, if
  // nothing is saved before the next start, the file would be missing and
  // the store would come back empty).
  let value = fallback;
  let restored = false;
  const bak = filePath + BACKUP_SUFFIX;
  if (fs.existsSync(bak)) {
    const fromBackup = readJsonShaped(bak, fallback);
    if (fromBackup.ok) {
      try {
        fs.copyFileSync(bak, filePath);
        value = fromBackup.value;
        restored = true;
      } catch { /* keep the fallback */ }
    }
  }

  const info = { file: filePath, backup, error, restored };
  if (options.onCorrupt) options.onCorrupt(info);
  else console.error(`[Data] ${describeCorrupt(info)}`);
  return value;
}

/** One line for the log about a file readJsonOrQuarantine had to repair. */
function describeCorrupt({ file, backup, error, restored }) {
  const name = path.basename(file);
  const kept = backup ? `the damaged file was kept at ${backup}` : 'the damaged file could not be moved aside';
  return restored
    ? `${name} was unreadable (${error}); restored the last good copy (${name}${BACKUP_SUFFIX}) — ${kept}.`
    : `${name} is unreadable (${error}) and there is no usable backup; starting fresh — ${kept}.`;
}

/**
 * Wait for every in-flight atomic write (any module) to settle.
 * Called from libraryService.flush() on shutdown so nothing is lost.
 */
function flushWrites() {
  return Promise.allSettled([...writeChains.values()]);
}

// ---------------------------------------------------------------------------
// F-16: Range-aware file streaming (moved here from routes/media.js so the
// transcode cache can reuse the exact same solid implementation).
// ---------------------------------------------------------------------------

function sendFileWithRange(req, res, filePath) {
  const mime = require('mime-types');
  const logger = require('./logger');
  try {
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;
    const contentType = mime.lookup(filePath) || 'application/octet-stream';

    // Use setHeader (not writeHead) so CORS headers from middleware are preserved.
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');

    const onStreamError = (stream) => {
      stream.on('error', (err) => {
        logger.error(`Stream error ${filePath}: ${err.message}`);
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
    };

    if (range) {
      const parts = range.replace(/bytes=/i, '').split('-');
      let start = parseInt(parts[0], 10);
      let end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      if (Number.isNaN(start) || start < 0) start = 0;
      if (Number.isNaN(end) || end >= fileSize) end = fileSize - 1;
      if (start >= fileSize || start > end) {
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        return res.status(416).end();
      }
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', chunkSize);
      const file = fs.createReadStream(filePath, { start, end });
      onStreamError(file);
      file.pipe(res);
    } else {
      res.status(200);
      res.setHeader('Content-Length', fileSize);
      const file = fs.createReadStream(filePath);
      onStreamError(file);
      file.pipe(res);
    }
  } catch (err) {
    logger.error(`Failed to stream ${filePath}: ${err.message}`);
    if (!res.headersSent) res.status(404).json({ error: 'File not found' });
  }
}

module.exports = {
  getFileHash,
  ensureDir,
  getFileSize,
  getFileSizeAsync,
  formatBytes,
  getExtension,
  isMediaFile,
  parseMovieFilename,
  cleanCache,
  writeJsonAtomic,
  writeFileAtomicSync,
  flushWrites,
  sendFileWithRange,
  readJsonOrQuarantine,
  readJsonShaped,
  describeCorrupt,
  BACKUP_SUFFIX,
  pipeFile,
};
