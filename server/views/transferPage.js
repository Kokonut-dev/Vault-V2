/**
 * The page a transfer link opens in a browser (routes/transfer.js →
 * GET /api/transfer/download/:ticket). It's usually opened on the *new*
 * computer, which has no Vault yet, so it stands alone: Vault's own tokens
 * (css/variables.css), fonts (css/fonts.css) and a small sheet of its own
 * (css/transfer-download.css), like the landing page. No inline styles or
 * scripts, so a strict Content-Security-Policy keeps working;
 * js/transfer-download.js only applies the saved theme and gives feedback
 * after pressing Download. Without CSS or JS the page still reads correctly.
 */

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Same 24×24 line icons as the app (docs/js/utils/icons.js).
const ICONS = {
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  package: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};

function icon(name, size = 18, className = 'txd-icon') {
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
}

const BRAND = `<div class="txd-brand">
      <svg class="txd-mark" width="36" height="36" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect class="txd-mark-tile" width="64" height="64" rx="16"/><path class="txd-mark-arch" fill-rule="evenodd" d="M14 54V32a18 18 0 0 1 36 0v22Zm13.5-24v16.5L41 38.25Z"/></svg>
      <span class="txd-wordmark">Vault</span>
    </div>`;

// Keyboard shortcut for the browser's downloads list. Both are shown without
// JS; the script hides the one that doesn't apply.
const DOWNLOADS_KEYS = '<span class="txd-keys-other"><kbd>Ctrl</kbd>+<kbd>J</kbd></span>'
  + '<span class="txd-keys-sep">, or </span>'
  + '<span class="txd-keys-mac"><kbd>⌥</kbd><kbd>⌘</kbd><kbd>L</kbd><span class="txd-keys-sep"> on a Mac</span></span>';

function shell(title, body, { state }) {
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex, nofollow">
  <meta name="referrer" content="no-referrer">
  <meta name="color-scheme" content="dark light">
  <title>${escapeHtml(title)} · Vault</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <script src="/js/transfer-download.js"></script>
  <link rel="preload" href="/fonts/figtree-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/fraunces-latin-full-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/css/variables.css">
  <link rel="stylesheet" href="/css/fonts.css">
  <link rel="stylesheet" href="/css/transfer-download.css">
</head>
<body class="txd-body">
  <main class="txd" data-state="${state}">
    ${body}
  </main>
</body>
</html>
`;
}

/**
 * @param {object} o
 * @param {string} o.fileName  name the .zip is saved under
 * @param {boolean} o.media    whether media files are included
 * @param {string} o.timeLeft  e.g. "1 h 52 min"
 * @param {string|null} o.size e.g. "51.2 GB" (null when it couldn't be measured quickly)
 */
function renderDownloadPage({ fileName, media, timeLeft, size }) {
  const contents = media ? 'Media, library and settings' : 'Library and settings, no media files';
  return shell('Download your Vault package', `<section class="txd-card" aria-labelledby="txd-title">
    ${BRAND}
    <p class="txd-overline">Move to another server</p>
    <h1 class="txd-title" id="txd-title">Your Vault is ready to move</h1>
    <p class="txd-lead">Download this package, then import it into Vault on this computer.</p>

    <div class="txd-file">
      <span class="txd-file-icon">${icon('package', 22)}</span>
      <div class="txd-file-text">
        <p class="txd-file-name">${escapeHtml(fileName)}</p>
        <p class="txd-file-meta">${size ? `${escapeHtml(size)} · ` : ''}${contents}</p>
      </div>
    </div>

    <a class="txd-btn" id="txd-download" href="?download=1" download="${escapeHtml(fileName)}">${icon('download', 18)}<span class="txd-btn-label">Download</span></a>
    <p class="txd-status" id="txd-status" role="status" aria-live="polite"></p>

    <ul class="txd-facts">
      <li>${icon('clock', 15)}<span>Link works for another ${escapeHtml(timeLeft)}</span></li>
      <li>${icon('check', 15)}<span>One complete download</span></li>
    </ul>

    <div class="txd-callout" id="txd-help">
      ${icon('info', 18)}
      <div>
        <p class="txd-callout-title">Nothing happens when you press Download?</p>
        <p>Your browser held it back because the address starts with <code>http://</code>. That’s normal for a computer on your own network. Open your downloads (${DOWNLOADS_KEYS}) and choose <strong>Keep</strong> next to “Insecure download blocked”.</p>
      </div>
    </div>

    <h2 class="txd-h2">Then</h2>
    <ol class="txd-steps">
      <li><span class="txd-step-n" aria-hidden="true">1</span><p><strong>Keep Vault running</strong> on the other computer until the download finishes.</p></li>
      <li><span class="txd-step-n" aria-hidden="true">2</span><p><strong>Open Vault on this computer</strong> and choose <em>Import from another Vault</em> in the setup wizard, or <em>Settings → Move to another server</em> if it’s already set up.</p></li>
    </ol>

    <p class="txd-note">${icon('lock', 15)}<span>This package holds your settings and sign-in details. Don’t share this link.</span></p>
  </section>`, { state: 'ready' });
}

function renderGonePage() {
  return shell('Link expired', `<section class="txd-card" aria-labelledby="txd-title">
    ${BRAND}
    <span class="txd-badge">${icon('link', 22)}</span>
    <h1 class="txd-title" id="txd-title">This link no longer works</h1>
    <p class="txd-lead">Transfer links work for 2 hours and for one complete download, and only while Vault is running on the other computer.</p>

    <h2 class="txd-h2">Get a new link</h2>
    <ol class="txd-steps">
      <li><span class="txd-step-n" aria-hidden="true">1</span><p>On the computer that runs Vault, open <em>Settings → Move to another server</em>.</p></li>
      <li><span class="txd-step-n" aria-hidden="true">2</span><p>Press <strong>Copy link</strong> and open the new link on this computer.</p></li>
    </ol>
  </section>`, { state: 'gone' });
}

module.exports = { renderDownloadPage, renderGonePage, escapeHtml };
