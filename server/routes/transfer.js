/**
 * /api/transfer — move Vault to another computer.
 *
 *   GET  /                    status of the running export/import + defaults
 *   GET  /summary?media=1     what a package would contain and how big it is
 *   POST /export-link         { media } → a download link (valid 2 hours)
 *   GET  /download/:ticket    in a browser: a page with a Download button;
 *                             with ?download=1 (or a non-browser client): the
 *                             .zip itself, streamed. No auth header needed, so
 *                             it also works opened on another device; used up
 *                             by the first download that finishes
 *   POST /export-folder       { dir, media } write the package as a folder
 *                             (e.g. straight onto a USB drive)
 *   POST /inspect             { source } read a package's manifest
 *   POST /import              { source, mediaDir, copyMedia } import from a
 *                             .zip or folder on this computer
 *   POST /import/upload       raw .zip body (?mediaDir=) — import a package
 *                             uploaded from the browser
 *   POST /cancel              stop the running export/import
 *
 * Export is admin-only. Import is admin-only too — except on a brand-new
 * server that hasn't been set up yet, where the setup wizard offers
 * "Import from another Vault" (the same trust level as /api/setup/complete).
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const transfer = require('../services/transfer');
const zip = require('../utils/zipStream');
const lifecycle = require('../services/lifecycle');
const { authMiddleware } = require('../middleware/auth');
const { requireAdmin } = require('../middleware/requireAdmin');
const { CONFIG_PATH } = require('../config');
const logger = require('../utils/logger');

const router = express.Router();
const TICKET_TTL_MS = 2 * 60 * 60 * 1000;
// Unfinished attempts allowed per link (see /download/:ticket).
const MAX_ATTEMPTS = 10;
const tickets = new Map();
let job = null;
let controller = null;

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------
function needsSetup() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return !cfg?.auth?.passwordHash;
  } catch {
    return true;
  }
}

const admin = [authMiddleware, requireAdmin];
const access = { needsSetup };

function adminOrSetup(req, res, next) {
  if (access.needsSetup()) {
    // Importing a package onto a brand-new server sets its account, so the
    // same rule as the setup wizard applies: this computer, or the setup code.
    if (!require('../services/setupGuard').allow(req, res)) return;
    req.setupMode = true;
    return next();
  }
  return authMiddleware(req, res, () => requireAdmin(req, res, next));
}

// ---------------------------------------------------------------------------
// Background job (one at a time)
// ---------------------------------------------------------------------------
function events() {
  try { return require('../services/events'); } catch { return null; }
}

function publicJob() {
  if (!job) return null;
  const { kind, status, phase, bytesDone, bytesTotal, filesDone, filesTotal, current, startedAt, finishedAt, error, code, result, restarting } = job;
  return { kind, status, phase, bytesDone, bytesTotal, filesDone, filesTotal, current, startedAt, finishedAt, error, code, result, restarting };
}

function busy(res) {
  if (job?.status === 'running') {
    res.status(409).json({ error: `A${job.kind === 'import' ? 'n import' : 'n export'} is already running`, code: 'BUSY', job: publicJob() });
    return true;
  }
  return false;
}

function runJob(kind, label, work, { onDone } = {}) {
  controller = new AbortController();
  const id = `transfer_${Date.now()}`;
  job = { id, kind, status: 'running', phase: 'prepare', bytesDone: 0, bytesTotal: 0, filesDone: 0, filesTotal: 0, current: null, startedAt: new Date().toISOString() };
  events()?.jobStart(id, `transfer-${kind}`, label, 0);
  const progress = (p) => {
    Object.assign(job, p);
    events()?.jobProgress(id, Math.round((p.bytesDone || 0) / 1048576), Math.round((p.bytesTotal || 0) / 1048576));
  };
  const current = job;
  Promise.resolve()
    .then(() => work({ onProgress: progress, signal: controller.signal }))
    .then((result) => {
      Object.assign(current, { status: 'done', phase: 'done', result, finishedAt: new Date().toISOString() });
      events()?.jobFinish(id, 'done', {});
      onDone?.(result, current);
    })
    .catch((err) => {
      const cancelled = err.code === 'CANCELLED' || err.name === 'AbortError';
      Object.assign(current, { status: cancelled ? 'cancelled' : 'error', error: cancelled ? 'Cancelled' : err.message, code: err.code || null, finishedAt: new Date().toISOString() });
      events()?.jobFinish(id, cancelled ? 'cancelled' : 'error', { error: err.message });
      if (!cancelled) logger.error(`[Transfer] ${kind} failed: ${err.message}`);
    });
  return current;
}

/** Write everything the running server holds in memory to disk first. */
async function flushAll() {
  const flushers = [
    () => require('../services/library').flush(),
    () => require('../services/library').flushScoped(),
    () => require('../services/extras').flush(),
    () => require('../services/profiles').flush(),
    () => require('../services/sessions').flush(),
    () => require('../services/notifications').flush(),
    () => require('../services/livetv').flush(),
  ];
  await Promise.all(flushers.map(fn => Promise.resolve().then(fn).catch(() => {})));
}

function pauseWatcher() {
  try { require('../services/scanner').stopWatcher(); } catch { /* not loaded */ }
}

function resumeWatcher() {
  try { require('../services/scanner').startWatcher(); } catch { /* not loaded */ }
}

/** After an import: restart (under the launcher) so the new data is loaded. */
function afterImport(result, current) {
  if (lifecycle.supervised()) {
    current.restarting = true;
    logger.info('[Transfer] Import ready — restarting to load it');
    lifecycle.exitSoon(lifecycle.RESTART_CODE, { delayMs: 2500 });
  } else {
    logger.info('[Transfer] Import ready — restart Vault (Ctrl+C, then npm start) to load it');
    resumeWatcher();
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
router.get('/', adminOrSetup, (req, res) => {
  res.json({
    job: publicJob(),
    pendingImport: transfer.hasPendingImport(),
    supervised: lifecycle.supervised(),
    setupMode: Boolean(req.setupMode),
    defaults: { mediaDir: path.join(transfer.SERVER_DIR, 'media') },
    platform: process.platform,
    hostname: require('os').hostname(),
  });
});

router.get('/summary', admin, async (req, res) => {
  try {
    await flushAll();
    res.json(await transfer.summarize({ includeMedia: req.query.media !== '0' }));
  } catch (err) {
    res.status(500).json({ error: err.message, code: 'SUMMARY_FAILED' });
  }
});

router.post('/export-link', admin, (req, res) => {
  const now = Date.now();
  for (const [key, t] of tickets) if (t.expires < now) tickets.delete(key);
  const ticket = crypto.randomBytes(24).toString('base64url');
  const media = req.body?.media !== false;
  tickets.set(ticket, { media, expires: now + TICKET_TTL_MS });
  res.json({
    // Opened in a browser, `url` shows a page with a Download button (see
    // /download/:ticket); `downloadUrl` is the .zip itself.
    url: `/api/transfer/download/${ticket}`,
    downloadUrl: `/api/transfer/download/${ticket}?download=1`,
    expiresAt: new Date(now + TICKET_TTL_MS).toISOString(),
    fileName: `${transfer.packageName()}${media ? '' : ' (settings only)'}.zip`,
  });
});

function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// A browser that opens the link (clicked in a chat app or an email, or pasted
// into the address bar) gets a small page with a Download button instead of
// the .zip straight away. Chromium browsers *silently* drop an http:// download
// started from an https:// page (e.g. a link clicked in web mail or a chat):
// the tab opens, closes, and nothing appears — not even "Keep". A page opened
// from there is fine, and a download started from that (http://) page is held
// back visibly at worst ("Insecure download blocked" → Keep).
// `?download=1`, and clients that don't ask for HTML (curl, download
// managers), get the .zip directly.
function wantsPage(req) {
  if (req.query.download !== undefined) return false;
  return /\btext\/html\b/i.test(req.get('accept') || '');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function minutesLeft(expires) {
  const mins = Math.max(1, Math.round((expires - Date.now()) / 60000));
  if (mins < 60) return `${mins} min`;
  return mins % 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins / 60} h`;
}

function page(res, status, title, body) {
  res.status(status).set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  }).send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${escapeHtml(title)} · Vault</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #161719; color: #e8e8ea; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 34rem; margin: 2rem 1.25rem; padding: 2rem; background: #1f2023; border: 1px solid #2e3034; border-radius: 16px; }
  h1 { margin: 0 0 .25rem; font-size: 1.4rem; }
  p { margin: .75rem 0; }
  .meta { color: #a4a6ab; font-size: .92rem; word-break: break-word; }
  .btn { display: inline-block; margin: 1rem 0 .5rem; padding: .8rem 1.4rem; border-radius: 10px; background: #e8e8ea; color: #161719; font-weight: 600; text-decoration: none; }
  .btn:focus-visible { outline: 3px solid #7aa7ff; outline-offset: 3px; }
  .help { margin-top: 1.25rem; padding: .9rem 1rem; border-radius: 10px; background: #26282c; font-size: .92rem; }
  .help strong { color: #fff; }
  kbd { padding: 0 .3rem; border: 1px solid #45484e; border-radius: 4px; font: inherit; font-size: .85em; }
  .warn { color: #e9c46a; font-size: .88rem; }
</style></head>
<body><main>${body}</main></body></html>`);
}

function goneResponse(req, res) {
  const text = 'This download link has expired or was already used. Create a new one in Vault: Settings → Move to another server.';
  if (!wantsPage(req)) return res.status(410).type('text/plain').send(text);
  return page(res, 410, 'Link expired', `<h1>This link no longer works</h1>
<p>It has expired (links work for 2 hours) or the package was already downloaded with it.</p>
<p class="meta">Make a new one on the computer that runs Vault: <strong>Settings → Move to another server → Copy link</strong>. The new link only works while Vault is running there.</p>`);
}

function landingPage(res, t, fileName) {
  return page(res, 200, 'Download your Vault package', `<h1>Your Vault package</h1>
<p class="meta">${escapeHtml(fileName)}<br>${t.media ? 'Everything: your media files, library and settings.' : 'Library and settings only (no media files).'}</p>
<a class="btn" href="?download=1" download="${escapeHtml(fileName)}">Download</a>
<p class="meta">Works for one complete download, for another ${minutesLeft(t.expires)}. Keep Vault running on the other computer until the download finishes. You can close this page once it shows in your downloads.</p>
<div class="help">
  <p><strong>Nothing happens when you press Download?</strong> Your browser held it back because this address starts with <code>http://</code>. That’s normal for a computer on your own network. Open the downloads list (<kbd>Ctrl</kbd>+<kbd>J</kbd>, or <kbd>⌥</kbd><kbd>⌘</kbd><kbd>L</kbd> on a Mac), find <strong>Insecure download blocked</strong> and choose <strong>Keep</strong>.</p>
</div>
<p class="warn">This package contains your settings and sign-in details. Don’t share this link.</p>`);
}

router.get('/download/:ticket', async (req, res) => {
  const t = tickets.get(req.params.ticket);
  if (!t || t.expires < Date.now() || t.used || (t.attempts || 0) >= MAX_ATTEMPTS) return goneResponse(req, res);
  if (wantsPage(req)) {
    // Showing the page doesn't count as an attempt (link previews, reloads).
    return landingPage(res, t, `${transfer.packageName()}${t.media ? '' : ' (settings only)'}.zip`);
  }
  // The package holds your library and settings, so a link is used up once a
  // download *finishes*. An attempt that stops early doesn't count: browsers
  // drop the first request when they block an http:// download ("Insecure
  // download blocked") and request it again when you press Keep; a download
  // manager may do the same. HEAD checks don't count either.
  if (req.method !== 'HEAD') {
    t.attempts = (t.attempts || 0) + 1;
    logger.info(`[Transfer] Download link opened from ${req.ip}${t.attempts > 1 ? ` (attempt ${t.attempts})` : ''}`);
  }
  let plan;
  try {
    await flushAll();
    const { entries } = await transfer.planExport({ includeMedia: t.media });
    plan = zip.layout(entries);
  } catch (err) {
    logger.error(`[Transfer] Couldn't prepare the download: ${err.message}`);
    res.status(500).type('text/plain').send(`Couldn't prepare the download: ${err.message}`);
    return;
  }
  if (t.used) return goneResponse(req, res); // another attempt finished while this one was preparing
  const fileName = `${transfer.packageName()}${t.media ? '' : ' (settings only)'}.zip`;
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Length': String(plan.totalBytes),
    'Content-Disposition': contentDisposition(fileName),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'none',
  });
  if (req.method === 'HEAD') return res.end();
  logger.info(`[Transfer] Download started: ${plan.entries.length} files, ${transfer.formatBytes(plan.totalBytes)}`);
  try {
    await zip.writeZip(plan, res);
    await new Promise((resolve, reject) => {
      res.once('finish', resolve);
      res.once('close', () => (res.writableFinished ? resolve() : reject(new Error('The download was cancelled'))));
      res.end();
    });
    t.used = true;
    logger.info('[Transfer] Download finished — the link is now used up');
  } catch (err) {
    const left = MAX_ATTEMPTS - t.attempts;
    logger.warn(`[Transfer] Download stopped: ${err.message}.${left > 0 && !t.used ? ' The link can be opened again.' : ''}`);
    res.destroy();
  }
});

router.post('/export-folder', admin, async (req, res) => {
  if (busy(res)) return;
  const dir = String(req.body?.dir || '').trim();
  const includeMedia = req.body?.media !== false;
  if (!dir || !path.isAbsolute(dir)) return res.status(400).json({ error: 'Enter a full folder path, e.g. /Volumes/MyDrive', code: 'INVALID' });
  if (!fs.existsSync(dir)) return res.status(400).json({ error: `The folder ${dir} doesn’t exist (is the drive plugged in?)`, code: 'NOT_FOUND' });
  await flushAll();
  runJob('export', 'Saving a transfer copy', ({ onProgress, signal }) => transfer.exportToFolder({ dir, includeMedia, onProgress, signal }));
  res.status(202).json({ job: publicJob() });
});

router.post('/inspect', adminOrSetup, async (req, res) => {
  try {
    res.json(await transfer.inspect(String(req.body?.source || '').trim()));
  } catch (err) {
    res.status(400).json({ error: err.message, code: err.code || 'INVALID' });
  }
});

function startImport(source, { mediaDir, copyMedia, cleanup }) {
  pauseWatcher();
  return runJob('import', 'Importing from another Vault', async ({ onProgress, signal }) => {
    try {
      return await transfer.importTransfer({ source, mediaDir, copyMedia, onProgress, signal });
    } finally {
      if (cleanup) fs.promises.rm(cleanup, { force: true }).catch(() => {});
    }
  }, { onDone: afterImport });
}

router.post('/import', adminOrSetup, async (req, res) => {
  if (busy(res)) return;
  const source = String(req.body?.source || '').trim();
  const mediaDir = String(req.body?.mediaDir || '').trim() || path.join(transfer.SERVER_DIR, 'media');
  if (!path.isAbsolute(mediaDir)) return res.status(400).json({ error: 'Enter a full folder path for your media', code: 'INVALID', field: 'mediaDir' });
  try {
    await transfer.inspect(source);
  } catch (err) {
    return res.status(400).json({ error: err.message, code: err.code || 'INVALID', field: 'source' });
  }
  startImport(source, { mediaDir, copyMedia: req.body?.copyMedia !== false });
  res.status(202).json({ job: publicJob() });
});

router.post('/import/upload', adminOrSetup, async (req, res) => {
  if (busy(res)) return;
  const mediaDir = String(req.query.mediaDir || '').trim() || path.join(transfer.SERVER_DIR, 'media');
  if (!path.isAbsolute(mediaDir)) return res.status(400).json({ error: 'Enter a full folder path for your media', code: 'INVALID', field: 'mediaDir' });
  const length = Number(req.headers['content-length'] || 0);
  try {
    await fs.promises.mkdir(mediaDir, { recursive: true });
  } catch (err) {
    return res.status(400).json({ error: `Can’t use ${mediaDir}: ${err.message}`, code: 'INVALID', field: 'mediaDir' });
  }
  const free = await transfer.freeBytes(mediaDir);
  // The upload and the unpacked media both need room until the import ends.
  if (free !== null && length && free < length * 2) {
    return res.status(507).json({ error: `Not enough space in ${mediaDir}: importing this ${transfer.formatBytes(length)} package needs about ${transfer.formatBytes(length * 2)} free, and ${transfer.formatBytes(free)} is free. Copy the .zip to this computer and import it by path, or pick a bigger drive.`, code: 'NO_SPACE' });
  }
  const temp = path.join(mediaDir, `.vault-transfer-upload-${Date.now()}.zip`);
  job = { kind: 'import', status: 'running', phase: 'upload', bytesDone: 0, bytesTotal: length, filesDone: 0, filesTotal: 0, startedAt: new Date().toISOString() };
  const uploading = job;
  controller = new AbortController();
  controller.signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })));
  req.on('data', (chunk) => { uploading.bytesDone += chunk.length; });
  try {
    await pipeline(req, fs.createWriteStream(temp));
    await transfer.inspect(temp);
  } catch (err) {
    await fs.promises.rm(temp, { force: true }).catch(() => {});
    const cancelled = err.code === 'CANCELLED' || req.destroyed;
    Object.assign(uploading, { status: cancelled ? 'cancelled' : 'error', error: cancelled ? 'Cancelled' : err.message, finishedAt: new Date().toISOString() });
    if (!res.headersSent) res.status(400).json({ error: err.message, code: err.code || 'UPLOAD_FAILED' });
    return;
  }
  startImport(temp, { mediaDir, copyMedia: true, cleanup: temp });
  res.status(202).json({ job: publicJob() });
});

router.post('/cancel', adminOrSetup, (req, res) => {
  if (job?.status !== 'running' || !controller) return res.json({ job: publicJob() });
  controller.abort();
  resumeWatcher();
  res.json({ job: publicJob(), cancelling: true });
});

module.exports = router;
module.exports._internals = { tickets, access, MAX_ATTEMPTS };
