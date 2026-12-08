/**
 * Liquid glass on the player bar and the search box:
 *   - the capsule normal map: neutral in the middle, sampling inwards at the
 *     rim, a rim mask for where it's sharp; the highlight is brightest at the top,
 *   - 9-slice tiles cover the surface exactly, so a resize redraws nothing,
 *   - only Chromium refracts (backdrop-filter with an SVG url()),
 *   - at rest there's no filter (just the picture and the usual blur); moving
 *     ramps the refraction up, three channels at different strengths, and it
 *     ramps back to zero before the filter comes off,
 *   - the setting, reduced transparency and hidden surfaces turn it off,
 *   - it's wired into the player bar, search, the stylesheet and Settings.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const DOCS = path.join(__dirname, '..', '..', 'docs');
const read = (rel) => fs.readFileSync(path.join(DOCS, rel), 'utf8');

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:4000/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = window.CustomEvent;
globalThis.HTMLElement = window.HTMLElement;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
// A canvas that "draws" (jsdom has none): enough for the images to exist.
globalThis.ImageData = class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } };
window.HTMLCanvasElement.prototype.getContext = function () { return { putImageData() {}, drawImage() {} }; };
window.HTMLCanvasElement.prototype.toDataURL = function () { return `data:image/png;base64,${this.width}x${this.height}`; };
let frames = [];
globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
globalThis.cancelAnimationFrame = () => { frames = []; };
let media = {};
globalThis.matchMedia = (q) => ({ matches: !!media[q], addEventListener() {} });
let supportsUrl = true;
globalThis.CSS = { supports: (prop, value) => supportsUrl && prop === 'backdrop-filter' && /url\(/.test(value) };
let ros = [];
globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; ros.push(this); } observe() {} disconnect() {} };
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// Node 20 has no navigator, Node 21+ has its own ("Node.js/22"): use one we control.
const nav = { userAgent: CHROME, onLine: true };
Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });

const mod = (rel) => import(pathToFileURL(path.join(DOCS, 'js', rel)).href);

test('the capsule map: still in the middle, the rim samples inwards, the mask marks the sharp rim', async () => {
  const lg = await mod('utils/liquidGlass.js');
  const f = lg.roundedRectField(1, 32, 200, 64, 20); // left edge, middle height
  assert.ok(Math.abs(f.dist - 1) < 1e-9 && f.nx === -1 && f.ny === 0);
  const c = lg.roundedRectField(2, 2, 200, 64, 20); // corner: diagonal normal, outside the curve
  assert.ok(c.nx < 0 && c.ny < 0 && Math.abs(Math.hypot(c.nx, c.ny) - 1) < 1e-9 && c.dist < 0);
  assert.equal(lg.lensProfile(0), 1);
  assert.equal(lg.lensProfile(1), 0);
  assert.ok(lg.lensProfile(0.3) > lg.lensProfile(0.6), 'strongest at the edge');
  assert.equal(lg.rimMask(0.2), 1);
  assert.equal(lg.rimMask(1), 0);

  const S = 20;
  const { size, data } = lg.buildDisplacementMap(S, 20, 16);
  assert.equal(size, 41);
  const px = (x, y) => Array.from(data.slice((y * size + x) * 4, (y * size + x) * 4 + 4));
  assert.deepEqual(px(S, S), [128, 128, 0, 255], 'middle: no displacement, frosted');
  const left = px(0, S), top = px(S, 0), right = px(size - 1, S), bottom = px(S, size - 1);
  assert.ok(left[0] > 200 && left[1] === 128, 'left edge samples to the right (inwards)');
  assert.ok(right[0] < 60, 'right edge samples to the left');
  assert.ok(top[1] > 200 && top[0] === 128, 'top edge samples downwards');
  assert.ok(bottom[1] < 60, 'bottom edge samples upwards');
  assert.equal(left[2], 255, 'the rim is sharp');
});

test('the highlight picture: brightest along the top edge, nothing outside the corner', async () => {
  const lg = await mod('utils/liquidGlass.js');
  const S = 20;
  const { size, data } = lg.buildRimImage(S, 19, 16, 1);
  const alpha = (x, y) => data[(y * size + x) * 4 + 3];
  assert.ok(alpha(S, 0) > alpha(S, size - 1), 'top brighter than bottom');
  assert.ok(alpha(S, 0) > 120, 'a clear highlight on top');
  assert.ok(alpha(S, S) === 0, 'the middle is clear');
  assert.equal(alpha(0, 0), 0, 'outside the rounded corner');
  const hi = lg.buildRimImage(S, 19, 16, 2);
  assert.equal(hi.size, 82, 'drawn at the screen’s pixel density');
});

test('9 slices tile the surface exactly, whatever its size', async () => {
  const lg = await mod('utils/liquidGlass.js');
  for (const [w, h] of [[780, 64], [640, 317], [30, 20]]) {
    const L = lg.sliceLayout(w, h, 20);
    const s = L.tl[2];
    const area = Object.values(L).reduce((a, [, , tw, th]) => a + tw * th, 0) + (w - 2 * s) * (h - 2 * s);
    assert.equal(area, w * h, `${w}×${h}`);
    assert.deepEqual(L.br.slice(0, 2), [w - s, h - s]);
  }
});

test('only Chromium refracts; others get the picture only', async () => {
  const lg = await mod('utils/liquidGlass.js');
  assert.equal(lg.canRefract({ userAgent: CHROME }), true);
  assert.equal(lg.canRefract({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0' }), false);
  assert.equal(lg.canRefract({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15' }), false);
  assert.equal(lg.canRefract({ userAgent: 'x', userAgentData: { brands: [{ brand: 'Chromium' }] } }), true);
  supportsUrl = false;
  assert.equal(lg.canRefract({ userAgent: CHROME }), false);
  supportsUrl = true;
});

test('at rest a picture, moving refracts: ramps up, three channels, ramps to zero, filter off', async () => {
  const { store } = await mod('store.js');
  const lg = await mod('utils/liquidGlass.js');
  let now = 1000;
  globalThis.performance.now = () => now;
  const tick = (ms) => { now += ms; const f = frames; frames = []; f.forEach(fn => fn(now)); };
  const flushTimers = async (ms) => { now += ms; await new Promise(r => setTimeout(r, ms)); };

  const el = document.createElement('div');
  el.className = 'mini-player';
  let width = 780;
  Object.defineProperty(el, 'offsetWidth', { get: () => width });
  Object.defineProperty(el, 'offsetHeight', { value: 64 });
  const child = document.createElement('div');
  el.append(child);
  document.body.append(el);
  let visible = true;
  const g = lg.attachLiquidGlass(el, { bezel: 16, scale: 34, wakeOnScroll: true, isVisible: () => visible });

  assert.ok(el.classList.contains('lg-on'), 'the picture is on');
  assert.ok(el.style.getPropertyValue('--lg-rim').startsWith('url("data:image/png'), 'highlight picture');
  assert.equal(el.classList.contains('lg-live'), false, 'no filter at rest');
  const filter = document.getElementById(el.style.getPropertyValue('--lg-url').slice(5, -1));
  assert.ok(filter && filter.closest('svg.lg-defs'), 'one SVG filter, kept aside');
  assert.equal(filter.getAttribute('color-interpolation-filters'), 'sRGB', 'exact displacement (no linearRGB shift)');
  assert.equal(filter.getAttribute('width'), '780');
  assert.equal(filter.querySelectorAll('feImage').length, 8, '9-slice map (8 tiles + flat middle)');
  const scales = () => [...filter.querySelectorAll('feDisplacementMap')].map(d => Number(d.getAttribute('scale')));
  assert.deepEqual(scales(), [0, 0, 0]);

  // The page scrolls under the bar.
  document.dispatchEvent(new window.Event('scroll'));
  assert.ok(el.classList.contains('lg-live'), 'moving: the filter is on');
  tick(16); tick(16);
  const mid = scales();
  assert.ok(mid[1] > 0 && mid[1] < 34, 'ramping up');
  for (let i = 0; i < 20; i++) tick(16);
  const [r, gr, b] = scales();
  assert.equal(gr, 34);
  assert.ok(r < gr && gr < b, 'blue bends most, red least: the colour fringe');

  // Stops moving: back to zero, then the filter comes off.
  await flushTimers(lg.IDLE_MS + 20);
  for (let i = 0; i < 30; i++) tick(16);
  assert.deepEqual(scales(), [0, 0, 0]);
  assert.equal(el.classList.contains('lg-live'), false, 'at rest again: just the picture');

  // A progress bar animating inside isn't movement; the bar's own slide is.
  child.dispatchEvent(new window.Event('transitionrun', { bubbles: true }));
  assert.equal(el.classList.contains('lg-live'), false);
  el.dispatchEvent(new window.Event('transitionrun'));
  assert.ok(el.classList.contains('lg-live'));
  await flushTimers(lg.IDLE_MS + 20);
  for (let i = 0; i < 30; i++) tick(16);

  // Hidden: nothing runs.
  visible = false;
  document.dispatchEvent(new window.Event('scroll'));
  assert.equal(el.classList.contains('lg-live'), false, 'hidden surfaces never refract');
  visible = true;

  // A resize only moves the tiles.
  width = 600;
  ros.at(-1).cb([]);
  assert.equal(filter.getAttribute('width'), '600');
  assert.equal(filter.querySelector('feImage[result="t-br"]').getAttribute('x'), String(600 - 16)); // tile = max(radius, bezel); jsdom has no radius
  await flushTimers(lg.IDLE_MS + 20);
  for (let i = 0; i < 30; i++) tick(16);

  // Settings → Liquid glass off: everything comes off.
  store.set('liquidGlass', false, true);
  assert.equal(localStorage.getItem('vault_liquid_glass'), 'false');
  assert.equal(el.classList.contains('lg-on'), false);
  assert.equal(filter.isConnected, false, 'filter removed');
  store.set('liquidGlass', true, true);
  assert.ok(el.classList.contains('lg-on'));

  // Reduced transparency: off as well.
  media['(prefers-reduced-transparency: reduce)'] = true;
  g.sync();
  assert.equal(el.classList.contains('lg-on'), false);
  media = {};
  g.sync();
  lg._resetLiquidGlass();
});

test('without Chromium: the picture, no filter, nothing to run', async () => {
  const lg = await mod('utils/liquidGlass.js');
  nav.userAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const el = document.createElement('div');
  document.body.append(el);
  const g = lg.attachLiquidGlass(el);
  assert.ok(el.classList.contains('lg-on'));
  assert.equal(g.refracts, false);
  document.dispatchEvent(new window.Event('scroll'));
  g.wake();
  assert.equal(el.classList.contains('lg-live'), false);
  lg._resetLiquidGlass();
  nav.userAgent = CHROME;
});

test('wired in: player bar, search, stylesheet and Settings', () => {
  const css = read('css/glass.css');
  assert.match(css, /\.lg-on\.lg-live \{\s*backdrop-filter: var\(--lg-url\) saturate\(190%\)/);
  assert.match(css, /\.lg-on::after \{[^}]*border-image: var\(--lg-rim/);
  assert.match(css, /\.mini-player \{ --lg-blur: calc\(var\(--glass-blur-effective\) \+ 12px\); \}/, 'same blur as the bar at rest');
  assert.ok(read('css/vault.css').includes('lg-live'), 'vault.css rebuilt');
  assert.match(read('css/accessibility.css'), /prefers-reduced-transparency[\s\S]*\.mini-player[\s\S]*backdrop-filter: none !important/, 'reduced transparency still wins');
  assert.match(read('js/components/miniPlayer.js'), /attachLiquidGlass\(miniPlayer, \{[\s\S]*wakeOnScroll: true/);
  assert.match(read('js/components/searchModal.js'), /attachLiquidGlass\(backdrop\.querySelector\('\.search-modal'\)/);
  const device = read('js/views/settings/device.js');
  assert.match(device, /id: 'liquid-glass-toggle'/);
  assert.match(device, /store\.set\('liquidGlass', e\.target\.checked, true\)/);
  assert.match(read('js/store.js'), /liquidGlass: 'vault_liquid_glass'/);
});
