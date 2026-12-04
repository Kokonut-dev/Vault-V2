const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const currentLevel = process.env.LOG_LEVEL || 'info';
const BUFFER_LIMIT = 2000;
const buffer = [];

function formatArg(value) {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

function getLogs(limit = 200) {
  const n = Math.min(BUFFER_LIMIT, Math.floor(Number(limit) || 0));
  return n > 0 ? buffer.slice(-n) : [];
}

function log(level, ...args) {
  const at = new Date().toISOString();
  // Keep the server console useful even when nobody has opened the System
  // module yet. The former buffer was attached by system.js on first import,
  // which dropped all startup logs and made the Logs tab appear broken.
  // Same level filter as the console, so debug noise can't push useful
  // entries out of the buffer.
  if (!(LOG_LEVELS[level] <= LOG_LEVELS[currentLevel])) return;
  buffer.push({ at, level, line: args.map(formatArg).join(' ') });
  if (buffer.length > BUFFER_LIMIT) buffer.splice(0, buffer.length - BUFFER_LIMIT);
  const prefix = `[${at}] [${level.toUpperCase()}]`;
  if (level === 'error') console.error(prefix, ...args);
  else if (level === 'warn') console.warn(prefix, ...args);
  else console.log(prefix, ...args);
}

module.exports = {
  getLogs,
  error: (...a) => log('error', ...a),
  warn: (...a) => log('warn', ...a),
  info: (...a) => log('info', ...a),
  debug: (...a) => log('debug', ...a),
};
