/**
 * /api/server — run the server from the app (admin only for changes).
 *
 *   GET  /            status: version, uptime, supervised?, network, autostart
 *   POST /restart     restart (needs the launcher — `npm start`)
 *   POST /stop        stop; the app's Start button brings it back
 *   PUT  /autostart   { enabled, startServer } start the launcher at sign-in
 *   PUT  /network     { lan: true|false } listen for other devices or not
 *   PUT  /keep-awake  { enabled } stop the computer sleeping while Vault runs
 *   GET  /factory-reset  what "Delete all data" deletes and keeps
 *   POST /factory-reset  { password, totpCode?, confirm: "DELETE" } delete all
 *                        of Vault's data (media kept) on the next start, then
 *                        restart (services/factoryReset.js)
 */
const express = require('express');
const os = require('os');
const router = express.Router();
const { getConfig, saveConfig } = require('../config');
const lifecycle = require('../services/lifecycle');
const autostart = require('../services/autostart');
const remoteAccess = require('../services/remoteAccess');
const keepAwake = require('../utils/keepAwake');
const factoryReset = require('../services/factoryReset');
const authService = require('../services/authService');
const { requireAdmin, isAdminProfile } = require('../middleware/requireAdmin');
const logger = require('../utils/logger');

function info() {
  const config = getConfig();
  return {
    version: require('../package.json').version || '3.0.0',
    pid: process.pid,
    uptime: process.uptime(),
    node: process.version,
    platform: process.platform,
    hostname: os.hostname(),
    supervised: lifecycle.supervised(),
    launcherPort: lifecycle.launcherPort(),
    network: {
      host: config.server.host,
      port: config.server.port,
      lan: remoteAccess.listensOnAllInterfaces(config.server.host),
    },
    autostart: autostart.status(),
    keepAwake: keepAwake.status(keepAwakeEnabled(config)),
  };
}

function keepAwakeEnabled(config = getConfig()) {
  if (process.env.VAULT_KEEP_AWAKE === '0') return false;
  return config.server?.keepAwake !== false;
}

const NOT_SUPERVISED = {
  error: 'This server was started without the Vault launcher, so it can\'t be restarted from here. Start it with "npm start" (or the Start Vault shortcut) once and these buttons will work.',
  code: 'NOT_SUPERVISED',
};

// Non-admin profiles see what the (read-only) settings page shows, not the
// process internals.
router.get('/', (req, res) => {
  const full = info();
  if (isAdminProfile(req.profileId)) return res.json(full);
  const { pid, launcherPort, uptime, node, ...shown } = full;
  return res.json(shown);
});

router.post('/restart', requireAdmin, (req, res) => {
  if (!lifecycle.supervised()) return res.status(409).json(NOT_SUPERVISED);
  logger.info('[Server] Restart requested from the app');
  lifecycle.exitSoon(lifecycle.RESTART_CODE);
  res.status(202).json({ message: 'Restarting', restarting: true });
});

router.post('/stop', requireAdmin, (req, res) => {
  if (!lifecycle.supervised()) return res.status(409).json(NOT_SUPERVISED);
  logger.info('[Server] Stop requested from the app');
  lifecycle.exitSoon(0);
  res.status(202).json({ message: 'Stopping', stopping: true, launcherPort: lifecycle.launcherPort() });
});

router.put('/autostart', requireAdmin, async (req, res) => {
  try {
    const { enabled, startServer } = req.body || {};
    const result = enabled
      ? await autostart.enable({ startServer: Boolean(startServer) })
      : await autostart.disable();
    res.json(result);
  } catch (err) {
    res.status(err.code === 'UNSUPPORTED' ? 409 : 500).json({ error: err.message, code: err.code || 'AUTOSTART_FAILED' });
  }
});

router.put('/network', requireAdmin, (req, res) => {
  const lan = req.body?.lan;
  if (typeof lan !== 'boolean') return res.status(400).json({ error: 'lan must be true or false', code: 'INVALID' });
  const config = getConfig();
  const next = lan ? '0.0.0.0' : '127.0.0.1';
  const changed = config.server.host !== next && remoteAccess.listensOnAllInterfaces(config.server.host) !== lan;
  if (changed) {
    config.server.host = next;
    saveConfig(config);
    logger.info(`[Server] Network access ${lan ? 'opened to the local network' : 'limited to this computer'}`);
  }
  res.json({ ...info(), restartRequired: changed });
});

router.put('/keep-awake', requireAdmin, (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false', code: 'INVALID' });
  const config = getConfig();
  if (config.server.keepAwake !== enabled) {
    config.server.keepAwake = enabled;
    saveConfig(config);
  }
  // Applies right away — no restart needed.
  keepAwake.apply(keepAwakeEnabled());
  logger.info(`[Power] Keep this computer awake: ${enabled ? 'on' : 'off'}`);
  res.json(info());
});

// ---------------------------------------------------------------------------
// Delete all data (factory reset)
// ---------------------------------------------------------------------------
function resetPlanForPeople() {
  const { deletes, blocked, kept } = factoryReset.plan();
  return {
    deletes: deletes.map(({ path: p, label }) => ({ path: p, label })),
    blocked: blocked.map(({ path: p, label, because, keptPath }) => ({ path: p, label, because, keptPath })),
    kept,
    supervised: lifecycle.supervised(),
    totpRequired: authService.isTotpEnabled(),
    confirmWord: factoryReset.CONFIRM_WORD,
  };
}

router.get('/factory-reset', requireAdmin, (req, res) => {
  res.json(resetPlanForPeople());
});

// Wrong passwords: a few tries, then a pause — the password is the last line
// between a signed-in admin profile (maybe someone else at an open browser)
// and losing everything.
const RESET_MAX_FAILS = 5;
const RESET_LOCK_MS = 15 * 60 * 1000;
let resetFails = [];

router.post('/factory-reset', requireAdmin, (req, res) => {
  const now = Date.now();
  resetFails = resetFails.filter(t => now - t < RESET_LOCK_MS);
  if (resetFails.length >= RESET_MAX_FAILS) {
    const retryAfter = Math.ceil((resetFails[0] + RESET_LOCK_MS - now) / 1000);
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({ error: 'Too many wrong passwords. Try again in a few minutes.', code: 'RESET_LOCKED', retryAfter });
  }

  const { password, totpCode, confirm } = req.body || {};
  if (typeof confirm !== 'string' || confirm.trim() !== factoryReset.CONFIRM_WORD) {
    return res.status(400).json({ error: `Type ${factoryReset.CONFIRM_WORD} to confirm`, code: 'CONFIRM_REQUIRED', fields: { confirm: `Type ${factoryReset.CONFIRM_WORD} to confirm` } });
  }
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Enter the Vault password', code: 'PASSWORD_REQUIRED', fields: { password: 'Enter the Vault password' } });
  }
  // 400, not 401, for a wrong password: the app treats 401 as "signed out".
  const config = getConfig();
  if (!authService.validateCredentials(config.auth.username, password)) {
    resetFails.push(now);
    logger.warn('[Reset] Delete all data refused: wrong password');
    return res.status(400).json({ error: 'That password is not right', code: 'WRONG_PASSWORD', fields: { password: 'That password is not right' } });
  }
  if (authService.isTotpEnabled()) {
    if (typeof totpCode !== 'string' || !authService.verifyTotpCode(totpCode.replace(/\s+/g, ''))) {
      resetFails.push(now);
      logger.warn('[Reset] Delete all data refused: wrong authenticator code');
      return res.status(400).json({ error: 'Enter the current code from your authenticator app', code: 'INVALID_TOTP', fields: { totpCode: 'Enter the current code from your authenticator app' } });
    }
  }

  const plan = resetPlanForPeople();
  if (plan.blocked.length) {
    const first = plan.blocked[0];
    return res.status(409).json({
      error: `Vault can't delete everything safely: ${first.path} contains your ${first.because.toLowerCase()} (${first.keptPath}). Move your media out of it, or delete Vault's data by hand.`,
      code: 'RESET_UNSAFE',
      blocked: plan.blocked,
    });
  }

  try {
    factoryReset.schedule({ by: req.profileId || 'default', from: req.ip || '' });
  } catch (err) {
    logger.error(`[Reset] Could not schedule delete all data: ${err.message}`);
    return res.status(500).json({ error: `Couldn't start deleting: ${err.message}`, code: 'RESET_FAILED' });
  }
  resetFails = [];
  const restarting = lifecycle.supervised();
  logger.warn(`[Reset] Delete all data requested by profile ${req.profileId || 'default'} — ${restarting ? 'restarting' : 'stopping'} to finish`);
  // Under the launcher Vault restarts straight into first-time setup. Without
  // it the server stops; the deletion finishes the next time it starts (a
  // Docker restart policy does that by itself).
  lifecycle.exitSoon(restarting ? lifecycle.RESTART_CODE : 0);
  return res.status(202).json({ resetting: true, restarting, launcherPort: lifecycle.launcherPort() });
});

/** Tests only. */
router._resetFactoryResetLimiter = () => { resetFails = []; };

module.exports = router;
