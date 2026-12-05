/**
 * Delete all of Vault's data on this server (Settings → Delete all data).
 *
 * Every service keeps its data in memory and writes it back on shutdown, so
 * deleting files while the server runs would just be undone. Instead the
 * request writes a marker (HOME/.factory-reset) and the server restarts; the
 * next start deletes everything here, at the very top of index.js, before
 * config, the library or any other store is loaded (like transferApply.js).
 *
 * Deleted: config.json (and its .bak / .broken-* copies), the data folder
 * (profiles, accounts, sessions, watch history, playlists, likes, the trash,
 * zip backups, terms records, mail key), cache, logs, unfinished uploads,
 * transfer staging and before-transfer backups.
 *
 * Kept: media files (the default media folder and every library folder),
 * downloaded helper programs (bin/), the program itself and HTTPS
 * certificates. A folder that contains — or is — something kept is never
 * deleted; it is skipped and reported instead.
 *
 * Built-in modules and dependency-free utils only (it runs before
 * dotenv and everything else).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require('../utils/paths');
const logger = require('../utils/logger'); // dependency-free, so safe this early

const MARKER_NAME = '.factory-reset';
const CONFIRM_WORD = 'DELETE';

const markerPath = () => path.join(paths.HOME, MARKER_NAME);

function exists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

const norm = (p) => {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

/** a is b, or a is inside b. */
function within(a, b) {
  const rel = path.relative(norm(b), norm(a));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(paths.CONFIG_PATH, 'utf8'));
  } catch {
    return null;
  }
}

/** Every media folder the config points at (resolved like config.js does). */
function libraryFolders(config = readConfig()) {
  const media = config?.media || {};
  const out = [];
  for (const dir of Object.values(media.paths || {})) {
    if (typeof dir === 'string' && dir) out.push(paths.resolveHome(dir));
  }
  for (const lib of Array.isArray(media.libraries) ? media.libraries : []) {
    if (!lib) continue;
    const dirs = Array.isArray(lib.paths) && lib.paths.length ? lib.paths : (lib.path ? [lib.path] : []);
    for (const d of dirs) if (typeof d === 'string' && d) out.push(paths.resolveHome(d));
  }
  return [...new Set(out)];
}

/** What must survive, with a reason for the report. */
function protectedFolders(config = readConfig()) {
  const list = [
    { path: paths.MEDIA_DIR, label: 'Media folder' },
    ...libraryFolders(config).map(p => ({ path: p, label: 'Library folder' })),
    { path: paths.BIN_DIR, label: 'Helper programs' },
    { path: paths.SERVER_DIR, label: 'Vault program' },
    { path: paths.DOCS_DIR, label: 'Vault program' },
    { path: path.join(paths.SERVER_DIR, 'certs'), label: 'HTTPS certificates' },
    { path: paths.HOME, label: 'Vault folder' },
    { path: os.homedir(), label: 'Home folder' },
    { path: path.parse(path.resolve(paths.HOME)).root, label: 'Drive' },
  ];
  const seen = new Set();
  return list.filter(p => p.path && !seen.has(norm(p.path)) && seen.add(norm(p.path)));
}

/** Matching files next to config.json: config.json.bak, config.json.broken-<time>. */
function configCopies() {
  const dir = path.dirname(paths.CONFIG_PATH);
  const base = path.basename(paths.CONFIG_PATH);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { /* none */ }
  return names
    .filter(n => n === `${base}.bak` || n.startsWith(`${base}.broken-`))
    .map(n => path.join(dir, n));
}

function stagingLeftovers(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { /* none */ }
  return names.filter(n => n.startsWith('.transfer-staging')).map(n => path.join(dir, n));
}

/** Everything a reset deletes, labelled for people. */
function targets() {
  const list = [
    { path: paths.CONFIG_PATH, label: 'Settings (config.json)' },
    ...configCopies().map(p => ({ path: p, label: 'Settings backup' })),
    { path: paths.DATA_DIR, label: 'Profiles, accounts, history, playlists, trash and backups' },
    { path: paths.CACHE_DIR, label: 'Artwork, thumbnails and converted files' },
    { path: paths.LOGS_DIR, label: 'Logs' },
    { path: paths.UPLOADS_DIR, label: 'Unfinished uploads' },
  ];
  for (const base of new Set([paths.HOME, paths.SERVER_DIR])) {
    list.push({ path: path.join(base, 'backups'), label: 'Backups made before an import' });
    for (const p of stagingLeftovers(base)) list.push({ path: p, label: 'Unfinished import' });
  }
  const seen = new Set();
  return list.filter(t => !seen.has(norm(t.path)) && seen.add(norm(t.path)));
}

/**
 * The plan: what will be deleted, what is skipped because something that
 * must be kept is inside it, and what is kept.
 */
function plan(config = readConfig()) {
  const keep = protectedFolders(config);
  const deletes = [];
  const blocked = [];
  for (const t of targets()) {
    const clash = keep.find(k => within(k.path, t.path));
    if (clash) blocked.push({ ...t, because: clash.label, keptPath: clash.path });
    else deletes.push({ ...t, exists: exists(t.path) });
  }
  const kept = [
    { path: paths.MEDIA_DIR, label: 'Media folder' },
    ...libraryFolders(config).filter(p => !within(p, paths.MEDIA_DIR)).map(p => ({ path: p, label: 'Library folder' })),
    { path: paths.BIN_DIR, label: 'Helper programs (ffmpeg)' },
  ];
  return { deletes, blocked, kept };
}

function pending() {
  return exists(markerPath());
}

/** Ask for a reset on the next start. */
function schedule({ by = 'admin', from = '' } = {}) {
  fs.mkdirSync(paths.HOME, { recursive: true });
  fs.writeFileSync(markerPath(), `${JSON.stringify({ requestedAt: new Date().toISOString(), by, from }, null, 2)}\n`);
}

function cancel() {
  try { fs.rmSync(markerPath(), { force: true }); } catch { /* gone */ }
}

/**
 * Runs at the top of index.js. Deletes everything in the plan when a reset
 * was requested. The marker is removed afterwards no matter what, so a path
 * that can't be deleted never makes every later start wipe the new data.
 * (A crash halfway — power cut — leaves the marker, so the next start
 * finishes the job before anything new is written.)
 *
 * @returns {null | { deleted: string[], failed: {path, error}[], skipped: object[] }}
 */
function applyPendingReset(log = { log: logger.info, warn: logger.warn }) {
  if (!pending()) return null;
  let request = {};
  try { request = JSON.parse(fs.readFileSync(markerPath(), 'utf8')); } catch { /* still reset */ }

  const { deletes, blocked } = plan();
  const deleted = [];
  const failed = [];
  try {
    for (const t of deletes) {
      if (!exists(t.path)) continue;
      try {
        fs.rmSync(t.path, { recursive: true, force: true, maxRetries: 3 });
        deleted.push(t.path);
      } catch (err) {
        failed.push({ path: t.path, error: err.message });
      }
    }
  } finally {
    cancel();
  }

  log.log?.(`[Reset] Deleted all Vault data${request.requestedAt ? ` (requested ${request.requestedAt})` : ''}: ${deleted.length} item(s). Media folders were kept. Vault will start with first-time setup.`);
  for (const b of blocked) log.warn?.(`[Reset] Kept ${b.path}: it contains your ${b.because.toLowerCase()} (${b.keptPath})`);
  for (const f of failed) log.warn?.(`[Reset] Could not delete ${f.path}: ${f.error}`);
  return { deleted, failed, skipped: blocked };
}

module.exports = {
  MARKER_NAME,
  CONFIRM_WORD,
  markerPath,
  plan,
  pending,
  schedule,
  cancel,
  applyPendingReset,
  _internals: { within, libraryFolders, protectedFolders, targets },
};
