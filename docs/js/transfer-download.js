// Transfer download page (server/views/transferPage.js). Runs in <head>:
// applies the saved theme before first paint, like landing-head.js. External,
// not inline, so the Content-Security-Policy can forbid inline scripts.
// Everything here is an enhancement — the page works without it.
(function () {
  var root = document.documentElement;
  try {
    var t = localStorage.getItem('vault_theme')
      || (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    if (/^(dark|light|warm|cold|midnight|white)$/.test(t)) root.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked */ }

  // Show only the downloads shortcut for this platform.
  var platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  root.classList.add(/mac|iphone|ipad/i.test(platform) ? 'is-mac' : 'is-not-mac');

  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('txd-download');
    if (!btn) return;
    var label = btn.querySelector('.txd-btn-label');
    var status = document.getElementById('txd-status');
    var help = document.getElementById('txd-help');
    var busy = false;

    btn.addEventListener('click', function (e) {
      // One request at a time: a double click would start two downloads.
      if (busy) { e.preventDefault(); return; }
      busy = true;
      btn.setAttribute('aria-disabled', 'true');
      if (label) label.textContent = 'Starting download…';
      setTimeout(function () {
        if (status) status.textContent = 'Check your browser’s downloads for the file.';
        if (help) help.classList.add('is-emphasis');
      }, 900);
      setTimeout(function () {
        busy = false;
        btn.removeAttribute('aria-disabled');
        if (label) label.textContent = 'Download';
      }, 4000);
    });
  });
})();
