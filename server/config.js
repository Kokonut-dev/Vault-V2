const fs = require('fs-extra');
const path = require('path');
const crypto = require('crypto');

const paths = require('./utils/paths');
const { writeFileAtomicSync, BACKUP_SUFFIX } = require('./utils/fileUtils');

// config.json lives in VAULT_HOME (server/ unless the desktop app moved it).
const CONFIG_PATH = paths.CONFIG_PATH;
const EXAMPLE_PATH = path.join(__dirname, 'config.example.json');

const DEFAULT_CONFIG = {
  server: {
    port: parseInt(process.env.VAULT_PORT || '4000', 10),
    host: process.env.VAULT_HOST || '0.0.0.0',
    // Stop the computer from idle-sleeping (e.g. after the screen locks)
    // while Vault runs — a sleeping computer serves nothing. Screen lock and
    // display sleep are unaffected. VAULT_KEEP_AWAKE=0 turns it off.
    keepAwake: true,
    // Announce <hostname>.local on the LAN so TVs/phones can connect without
    // an IP (opt-in; set VAULT_MDNS=1 or server.mdns.enabled=true).
    mdns: {
      enabled: process.env.VAULT_MDNS === '1',
      hostname: process.env.VAULT_MDNS_HOST || 'vault'
    },
    https: {
      enabled: false,
      keyPath: './certs/key.pem',
      certPath: './certs/cert.pem'
    }
  },
  auth: {
    username: process.env.VAULT_USERNAME || 'admin',
    passwordHash: null,
    jwtSecret: process.env.VAULT_JWT_SECRET || crypto.randomBytes(64).toString('hex'),
    sessionTimeout: process.env.VAULT_SESSION_TIMEOUT || '24h',
    gridPattern: [0, 1, 4, 5, 8, 9, 12, 13],
    gridOrderMatters: false,
    maxAttempts: 5,
    lockoutDurationMinutes: 15,
    // TOTP is optional — the 4x4 grid stays the default second factor.
    totp: { enabled: false, secret: null, recoveryHashes: [] },
    profiles: { enabled: true, requirePinOnSelect: true },
    // Optional Subsonic password (AES-encrypted) so token-auth clients work.
    subsonic: { enabled: false, username: null, passwordEnc: null },
    // The owner's address for "Forgot password?" links (services/recovery.js).
    email: null,
    // "Create a new account" on the sign-in screen (services/accounts.js).
    signup: { enabled: true }
  },
  // Outgoing email for recovery links. The SMTP password is stored encrypted
  // (services/mailer.js); until this is set up, links appear in the server
  // window instead.
  mail: {
    enabled: false,
    host: '',
    port: 587,
    secure: false,
    user: '',
    passEnc: null,
    from: '',
  },
  media: {
    paths: {
      movies: paths.mediaDir('movies'),
      music: paths.mediaDir('music'),
      videos: paths.mediaDir('videos'),
      audiobooks: paths.mediaDir('audiobooks'),
      podcasts: paths.mediaDir('podcasts'),
      comics: paths.mediaDir('comics')
    },
    // Named libraries (Plex/Jellyfin style). When empty, the `paths` above are
    // used as three implicit libraries.
    libraries: [],
    // Per-library glob-ish ignore patterns, e.g. "*/Sample/*" or "*.tmp"
    ignore: [],
    // Scan scheduling: 'off' | 'hourly' | 'daily' | '6h'
    scanSchedule: 'off',
    supportedExtensions: {
      video: ['.mp4', '.mkv', '.webm', '.avi', '.mov', '.wmv', '.flv', '.m4v', '.mpg', '.mpeg'],
      audio: ['.mp3', '.flac', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.m4b', '.aac', '.wma', '.aiff', '.aif', '.alac'],
      subtitle: ['.srt', '.vtt', '.ass', '.ssa']
    },
    maxUploadSizeMB: 10240,
    // 'json' (default, zero-dependency) or 'sqlite' (node:sqlite, Node 22+)
    storage: 'json',
    thumbnail: {
      enabled: true,
      width: 320,
      height: 180
    },
    transcoding: {
      enabled: true,
      cacheDir: paths.cacheDir('transcoded'),
      cacheMaxSizeMB: 5120,
      videoCodec: 'libx264',
      audioCodec: 'aac',
      // 'auto' picks a hardware encoder when ffmpeg reports one, else libx264
      hardwareAcceleration: 'auto',
      maxHeight: 1080,
      segmentSeconds: 6
    },
    trickplay: {
      enabled: true,
      intervalSeconds: 10,
      width: 160
    },
    trash: {
      enabled: true,
      retentionDays: 30
    },
    // Items whose file disappeared stay (flagged "missing", with everyone's
    // favourites/history) this many days before a scan removes them, so an
    // unplugged drive or a moved folder loses nothing. 0 = remove at once.
    missing: {
      retentionDays: 30
    },
    extras: {
      detectTrailers: true,
      detectExtras: true,
      generateChapters: true,
      detectIntro: true,
      introMinSeconds: 10,
      introMaxSeconds: 180
    }
  },
  metadata: {
    // Online metadata agents — all off by default; nothing ever leaves the
    // machine unless a provider is explicitly enabled here.
    providers: {
      musicbrainz: { enabled: false },
      lrclib: { enabled: false },
      tmdb: { enabled: false, apiKey: '' },
      nfo: { enabled: true }
    }
  },
  podcasts: {
    autoDownload: false,
    maxEpisodesPerFeed: 200
  },
  livetv: {
    enabled: false,
    // The main channel list (and its guide).
    m3uUrl: '',
    epgUrl: '',
    mainName: '',
    mainMaxStreams: 0,
    // More channel lists: [{ id, name, url, epgUrl, enabled, maxStreams }]
    sources: [],
    hdhrDiscover: false
  },
  // Torrents (Settings → Torrents). Off until an admin turns it on and
  // acknowledges the responsibility notice.
  torrent: {
    enabled: false,
    acknowledged: false,
    maxActive: 3,
    downloadLimitKBs: 0,
    uploadLimitKBs: 0,
    seedRatio: 0,
    requireInterface: '',
    upnp: false,
    dht: true
  },
  notifications: {
    webhookUrl: '',
    ntfyUrl: '',
    discordWebhook: '',
    telegram: { botToken: '', chatId: '' },
    scrobble: { lastfm: { apiKey: '', apiSecret: '', sessionKey: '' }, listenbrainz: { token: '' } }
  },
  cors: {
    origins: [
      'https://kokonut-dev.github.io',
      'http://localhost:3000',
      'http://localhost:5173',
      'http://127.0.0.1:3000',
      'http://localhost:8080',
      'http://localhost:4000'
    ]
  },
  security: {
    rateLimit: {
      general: { windowMs: 15 * 60 * 1000, max: 2000 },
      auth: { windowMs: 15 * 60 * 1000, max: 10 },
      // Requests, not files: a folder upload sends up to 50 files per
      // request, so 120 covers ~6000 files per 15 minutes. (Was 30.)
      upload: { windowMs: 15 * 60 * 1000, max: 120 }
    }
  },
  onboarding: {
    completedAt: null,
    version: '2.0.0',
    enablement: true,
  }
};

let config = null;

// PR #13 raised the general rate limit 200 -> 2000 (normal app use —
// listen tracking, paginated library loads, view navigation — burns
// through 200 requests in minutes), but only in DEFAULT_CONFIG. Every
// existing install already has `security.rateLimit.general.max: 200`
// written into config.json by setup/onboarding, and mergeDeep lets the
// file win, so the raise never reached the users who were locked out.
// Migrate exactly that legacy shipped default on load; any other
// (deliberately customised) value is left untouched.
const LEGACY_GENERAL_RATE_LIMIT_MAX = 200;
// Same story for uploads: setup wrote the old default (30 requests per 15
// minutes) into every config.json, which a single folder upload can use up.
const LEGACY_UPLOAD_RATE_LIMIT_MAX = 30;

function migrateLegacyRateLimits(fileConfig, mergedConfig) {
  if (
    fileConfig?.security?.rateLimit?.general?.max === LEGACY_GENERAL_RATE_LIMIT_MAX
    && mergedConfig?.security?.rateLimit?.general
  ) {
    mergedConfig.security.rateLimit.general.max = DEFAULT_CONFIG.security.rateLimit.general.max;
    console.log(`[Config] Migrated legacy general rate limit ${LEGACY_GENERAL_RATE_LIMIT_MAX} -> ${DEFAULT_CONFIG.security.rateLimit.general.max} per 15 min (the old default was too low for normal app use)`);
  }
  if (
    fileConfig?.security?.rateLimit?.upload?.max === LEGACY_UPLOAD_RATE_LIMIT_MAX
    && mergedConfig?.security?.rateLimit?.upload
  ) {
    mergedConfig.security.rateLimit.upload.max = DEFAULT_CONFIG.security.rateLimit.upload.max;
    console.log(`[Config] Migrated legacy upload rate limit ${LEGACY_UPLOAD_RATE_LIMIT_MAX} -> ${DEFAULT_CONFIG.security.rateLimit.upload.max} per 15 min (folder uploads send many requests)`);
  }
  return mergedConfig;
}

/**
 * Read a config file. Returns `{ ok: true, value }` or `{ ok: false, error }`
 * where `error` says where the mistake is (line and column) when JSON knows.
 */
function readConfigFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    return { ok: false, error: err.code === 'ENOENT' ? 'the file is missing' : err.message };
  }
  if (!text.trim()) return { ok: false, error: 'the file is empty' };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'it does not hold a { … } settings object' };
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: describeJsonError(err, text) };
  }
}

/** "Unexpected token } … at position 33" → "line 3, column 18: Unexpected token }" */
function describeJsonError(err, text) {
  const message = String(err.message || err).replace(/\s*in JSON at position \d+.*$/s, '').replace(/\s*\(line \d+ column \d+\)\s*$/, '');
  const at = /position (\d+)/.exec(err.message || '');
  if (!at) return message;
  const before = text.slice(0, Number(at[1]));
  const line = before.split('\n').length;
  const column = Number(at[1]) - before.lastIndexOf('\n');
  return `line ${line}, column ${column}: ${message}`;
}

/**
 * config.json exists but can't be read (a typo after editing it by hand, or
 * an empty file after a power cut). Use the last good copy (config.json.bak,
 * written by every save) and put it back in place — the broken file is kept
 * as config.json.broken-<time> so hand edits aren't lost. Returns the parsed
 * settings, or null when there is no usable backup.
 */
function recoverConfig(problem) {
  const backup = readConfigFile(CONFIG_PATH + BACKUP_SUFFIX);
  if (!backup.ok) return null;
  const kept = `${CONFIG_PATH}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.copyFileSync(CONFIG_PATH, kept);
    // backup: false — the current file is the broken one.
    writeFileAtomicSync(CONFIG_PATH, `${JSON.stringify(backup.value, null, 2)}\n`, { backup: false });
  } catch (err) {
    console.error(`[Config] Error: could not restore config.json from its backup: ${err.message}`);
    return null;
  }
  console.warn(`[Config] config.json could not be read (${problem}). Restored the last good copy from config.json.bak; the broken file was kept as ${path.basename(kept)}.`);
  return backup.value;
}

/** Installs from before backups existed get one as soon as they start. */
function ensureBackup() {
  const bak = CONFIG_PATH + BACKUP_SUFFIX;
  if (fs.existsSync(bak)) return;
  try {
    fs.copyFileSync(CONFIG_PATH, bak);
  } catch { /* read-only folder: saving will say so */ }
}

// Set when config.json exists but neither it nor its backup can be read.
// The server refuses to start (index.js) and saveConfig refuses to write, so
// the user's file is never replaced by factory defaults — before, one stray
// comma meant the owner couldn't sign in, first-time setup was offered again
// and finishing it overwrote the password, grid, TOTP and every setting.
let configError = null;
// True when the settings in memory came from config.json (not the factory
// defaults used before first-time setup).
let loadedFromFile = false;

function loadConfig() {
  if (config) return config;

  loadedFromFile = false;
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const read = readConfigFile(CONFIG_PATH);
      const fileConfig = read.ok ? read.value : recoverConfig(read.error);
      if (read.ok) ensureBackup();
      if (fileConfig) {
        configError = null;
        config = migrateLegacyRateLimits(fileConfig, mergeDeep(DEFAULT_CONFIG, fileConfig));
        loadedFromFile = true;
        console.log(read.ok ? '[Config] Loaded from config.json' : '[Config] Loaded from the restored config.json');
      } else {
        configError = { file: CONFIG_PATH, problem: read.error };
        console.error(`[Config] Error: ${describeConfigError()}`);
        // Factory values keep the module usable for the error report, but
        // no password works and nothing is saved over the user's file.
        config = mergeDeep(DEFAULT_CONFIG, {});
      }
    } else {
      console.log('[Config] No config.json found, using defaults + env. Run npm run setup to create one.');
      config = DEFAULT_CONFIG;
      // Generate a default password hash for admin/admin if none exists (for first run)
      if (!config.auth.passwordHash) {
        const bcrypt = require('bcryptjs');
        const defaultPass = 'admin';
        config.auth.passwordHash = bcrypt.hashSync(defaultPass, 10);
        console.log('[Config] Using default credentials admin/admin — CHANGE IMMEDIATELY via setup script!');
      }
    }
  } catch (err) {
    console.error('[Config] Failed to load config, using defaults:', err.message);
    config = DEFAULT_CONFIG;
  }

  // Resolve relative media paths
  for (const key of Object.keys(config.media.paths)) {
    if (!path.isAbsolute(config.media.paths[key])) {
      config.media.paths[key] = paths.resolveHome(config.media.paths[key]);
    }
  }

  if (!path.isAbsolute(config.media.transcoding.cacheDir)) {
    config.media.transcoding.cacheDir = paths.resolveHome(config.media.transcoding.cacheDir);
  }

  return config;
}

function mergeDeep(target, source) {
  const output = { ...target };
  if (isObject(target) && isObject(source)) {
    Object.keys(source).forEach(key => {
      if (isObject(source[key])) {
        if (!(key in target)) Object.assign(output, { [key]: source[key] });
        else output[key] = mergeDeep(target[key], source[key]);
      } else {
        Object.assign(output, { [key]: source[key] });
      }
    });
  }
  return output;
}

function isObject(item) {
  return item && typeof item === 'object' && !Array.isArray(item);
}

/** The part of the live config that is written to config.json. */
function persistedShape(newConfig) {
  return {
    server: newConfig.server,
    auth: {
      username: newConfig.auth.username,
      passwordHash: newConfig.auth.passwordHash,
      jwtSecret: newConfig.auth.jwtSecret,
      sessionTimeout: newConfig.auth.sessionTimeout,
      gridPattern: newConfig.auth.gridPattern,
      gridOrderMatters: newConfig.auth.gridOrderMatters,
      maxAttempts: newConfig.auth.maxAttempts,
      lockoutDurationMinutes: newConfig.auth.lockoutDurationMinutes,
      totp: newConfig.auth.totp,
      profiles: newConfig.auth.profiles,
      subsonic: newConfig.auth.subsonic,
      email: newConfig.auth.email ?? null,
      signup: newConfig.auth.signup
    },
    mail: newConfig.mail,
    media: {
      paths: newConfig.media.paths,
      libraries: newConfig.media.libraries,
      ignore: newConfig.media.ignore,
      scanSchedule: newConfig.media.scanSchedule,
      maxUploadSizeMB: newConfig.media.maxUploadSizeMB,
      transcoding: newConfig.media.transcoding,
      trickplay: newConfig.media.trickplay,
      trash: newConfig.media.trash,
      missing: newConfig.media.missing,
      extras: newConfig.media.extras
    },
    metadata: newConfig.metadata,
    podcasts: newConfig.podcasts,
    livetv: newConfig.livetv,
    torrent: newConfig.torrent,
    notifications: newConfig.notifications,
    cors: newConfig.cors,
    security: newConfig.security,
    // Written by the Google Drive import and Remote access settings; left out
    // of this list they were dropped on the next save of *any* setting (and
    // "keep remote access on" never survived even its own save).
    integrations: newConfig.integrations,
    remoteAccess: newConfig.remoteAccess,
    onboarding: newConfig.onboarding || {
      completedAt: new Date().toISOString(),
      version: '2.0.0',
      enablement: true,
    }
  };
}

/** What's wrong with config.json, in words for the server window / app. */
function describeConfigError() {
  if (!configError) return null;
  // The file's path goes last: the desktop app shows the first 300 characters.
  return `config.json can't be read (${configError.problem}) and there's no backup to restore. `
    + `Fix it in a text editor, then start Vault again. File: ${configError.file}`;
}

function saveConfig(newConfig) {
  if (configError) {
    // Never replace the user's (broken) settings with factory defaults.
    throw new Error(`Settings were not saved: ${describeConfigError()}`);
  }
  const toSave = persistedShape(newConfig);
  // Ensure enablement is true when onboarding exists
  if (toSave.onboarding) {
    toSave.onboarding.enablement = true;
  }
  // Atomic and durable (temp file + fsync + rename), and the previous
  // version is kept as config.json.bak: a crash or power cut mid-write used
  // to be able to leave a truncated config.json.
  writeFileAtomicSync(CONFIG_PATH, `${JSON.stringify(toSave, null, 2)}\n`);
  config = null; // force reload
  return loadConfig();
}

function getConfig() {
  if (!config) loadConfig();
  return config;
}

module.exports = { loadConfig, getConfig, saveConfig, CONFIG_PATH, DEFAULT_CONFIG, configError: () => configError, loadedFromFile: () => loadedFromFile, describeConfigError, _internals: { readConfigFile, describeJsonError, resetForTest: () => { config = null; configError = null; }, persistedShape, migrateLegacyRateLimits, LEGACY_GENERAL_RATE_LIMIT_MAX, LEGACY_UPLOAD_RATE_LIMIT_MAX } };
