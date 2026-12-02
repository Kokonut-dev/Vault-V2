/**
 * First-run protection: the "setup code".
 *
 * Until an admin account exists, whoever completes setup (or imports a
 * transfer package) owns the server. Vault listens on the home network by
 * default, so without this anyone on the same Wi-Fi could reach a fresh
 * server first and claim it.
 *
 * Rule: setup from *this computer* (a direct loopback request) just works.
 * Setup from any other device — another computer, a phone, Docker's bridge,
 * or anything arriving through a tunnel/proxy — must also send the setup
 * code that the server prints in its own window (and writes to
 * <data>/setup-code.txt, readable only by the account running Vault).
 * Wrong codes count towards the normal per-IP setup lockout.
 */
const crypto = require('crypto');
const fs = require('fs-extra');
const path = require('path');
const { DATA_DIR } = require('../utils/dataDir');
const { isLocalRequest } = require('../utils/clientAddress');
const logger = require('../utils/logger');

const CODE_FILE = path.join(DATA_DIR, 'setup-code.txt');
// No 0/O, 1/I/L: easy to read off a terminal and type on a phone.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
let current = null;

function generate() {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

function normalize(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** The current setup code, created on first use. */
function code() {
  if (!current) {
    current = generate();
    try {
      fs.ensureDirSync(DATA_DIR);
      fs.writeFileSync(CODE_FILE, `${current}\n`, { mode: 0o600 });
    } catch (err) {
      logger.warn(`[Setup] Couldn't write ${CODE_FILE}: ${err.message}`);
    }
  }
  return current;
}

/** Print the code in the server window (called at startup while setup is pending). */
function announce(log = logger) {
  const value = code();
  log.info('──────────────────────────────────────────────────────────');
  log.info(`  First-time setup code: ${value}`);
  log.info('  Only needed when you set Vault up from another device.');
  log.info(`  (Also saved in ${CODE_FILE})`);
  log.info('──────────────────────────────────────────────────────────');
  return value;
}

function provided(req) {
  return req.headers?.['x-vault-setup-code'] || req.body?.setupCode || '';
}

/** Does this request need the code? (Only remote requests do.) */
function required(req) {
  return !isLocalRequest(req);
}

/** Constant-time check of the code this request carries. */
function matches(req) {
  const given = Buffer.from(normalize(provided(req)));
  const expected = Buffer.from(normalize(code()));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * Gate for setup-mode requests. Sends the error response and returns false
 * when the request may not continue.
 */
function allow(req, res) {
  if (!required(req)) return true;
  const authService = require('./authService');
  const ip = authService.getClientIp(req);
  if (authService.isLocked(ip, 'setup')) {
    const remaining = authService.getLockoutTimeRemaining(ip, 'setup');
    res.setHeader('Retry-After', String(Math.max(remaining, 1)));
    res.status(429).json({ error: `Too many wrong setup codes. Try again in ${Math.ceil(remaining / 60)} minutes.`, code: 'LOCKED_OUT', retryAfter: remaining });
    return false;
  }
  if (matches(req)) return true;
  if (provided(req)) {
    authService.recordFailedAttempt(ip, 'setup');
    logger.warn(`[Setup] Wrong setup code from ${ip}`);
  }
  res.status(403).json({
    error: provided(req)
      ? 'That setup code is wrong. Copy it again from the Vault server window.'
      : 'Enter the setup code shown in the Vault server window to set it up from this device.',
    code: 'SETUP_CODE_REQUIRED',
  });
  return false;
}

/**
 * Is first-time setup still pending? True until config.json exists *and*
 * holds the password hash that setup writes. Until then the in-memory config
 * carries the factory login (admin / admin + the default grid pattern).
 * The answer is cached against the file's mtime and size, so asking on every
 * request costs one stat.
 */
let pendingCache = { key: null, pending: true };
function pending() {
  const { CONFIG_PATH } = require('../config');
  let stat;
  try {
    stat = fs.statSync(CONFIG_PATH);
  } catch {
    pendingCache = { key: null, pending: true };
    return true;
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  if (pendingCache.key !== key) {
    let isPending = true;
    try {
      isPending = !fs.readJsonSync(CONFIG_PATH)?.auth?.passwordHash;
    } catch {
      // There *is* a config.json but it can't be read right now (edited by
      // hand while Vault runs, mid-copy…). If the running server loaded the
      // owner's settings from it, setup is done: offering setup again would
      // let someone overwrite the password, grid and every setting. At the
      // next start config.js restores it from config.json.bak or explains
      // what's wrong.
      isPending = !require('../config').loadedFromFile();
    }
    pendingCache = { key, pending: isPending };
  }
  return pendingCache.pending;
}

/**
 * Sign-in and the signed-in API stay on *this computer* until setup is done.
 *
 * Before setup the factory login still works, so if other devices could sign
 * in, anyone on the same Wi-Fi could skip the setup code entirely: log in as
 * admin / admin and change settings or switch on remote access. Other devices
 * may only use the setup routes (which need the setup code) until an owner
 * has chosen a real password. Sends a 403 and returns false when the request
 * has to stop.
 */
function allowSignIn(req, res) {
  if (isLocalRequest(req) || !pending()) return true;
  res.status(403).json({
    error: "Vault hasn't been set up yet. Finish setup first. From this device you'll need the setup code shown in the Vault server window.",
    code: 'SETUP_REQUIRED',
    needsSetup: true,
  });
  return false;
}

/** Express middleware form of allowSignIn. */
function signInGuard(req, res, next) {
  if (allowSignIn(req, res)) next();
}

/** Setup finished: the code is no longer valid or needed. */
function clear() {
  current = null;
  try { fs.removeSync(CODE_FILE); } catch { /* already gone */ }
}

module.exports = { code, announce, required, matches, allow, clear, normalize, pending, allowSignIn, signInGuard, CODE_FILE };
