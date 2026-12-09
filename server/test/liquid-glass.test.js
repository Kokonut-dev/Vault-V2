/**
 * Liquid glass on the player bar, the search box and the other floating
 * surfaces (top bar, phone tab bar, menus, toasts, dialogs), a clear lens over
 * the whole surface:
 *   - the lens ramps magnify towards the middle along each axis; the capsule
 *     normal map is neutral in the middle and samples inwards at the rim; the
 *     highlight is brightest at the top,
 *   - 9-slice tiles cover the surface exactly and the ramps stretch, so a
 *     resize redraws nothing; the total reach is capped,
 *   - only Chromium refracts (backdrop-filter with an SVG url()),
 *   - whenever it's showing it refracts (three channels at different
 *     strengths), fading in from the blur; when it hides it ramps back to blur
 *     and zero bend and the filter comes off; scrolling costs nothing,
 *   - the veil of page colour over the clear lens,
 *   - the setting, reduced transparency and hidden surfaces turn it off,
 *   - the shape waits for a size, and a pill's radius is half its height,
 *   - menus, toasts and dialogs get the glass when they arrive and drop it
 *     when they leave; the top bar only once the page scrolls under it,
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
globalThis.MutationObserver = window.MutationObserver;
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

test('the rim map: still in the middle, the rim samples inwards', async () => {
  const lg = await mod('utils/liquidGlass.js');
  const f = lg.roundedRectField(1, 32, 200, 64, 20); // left edge, middle height
  assert.ok(Math.abs(f.dist - 1) < 1e-9 && f.nx === -1 && f.ny === 0);
  const c = lg.roundedRectField(2, 2, 200, 64, 20); // corner: diagonal normal, outside the curve
  assert.ok(c.nx < 0 && c.ny < 0 && Math.abs(Math.hypot(c.nx, c.ny) - 1) < 1e-9 && c.dist < 0);
  assert.equal(lg.lensProfile(0), 1);
  assert.equal(lg.lensProfile(1), 0);
  assert.ok(lg.lensProfile(0.3) > lg.lensProfile(0.6), 'strongest at the edge');

  const S = 20;
  const { size, data } = lg.buildDisplacementMap(S, 20, 16);
  assert.equal(size, 41);
  const px = (x, y) => Array.from(data.slice((y * size + x) * 4, (y * size + x) * 4 + 4));
  assert.deepEqual(px(S, S), [128, 128, 0, 255], 'middle: no displacement from the rim');
  const left = px(0, S), top = px(S, 0), right = px(size - 1, S), bottom = px(S, size - 1);
  assert.ok(left[0] > 200 && left[1] === 128, 'left edge samples to the right (inwards)');
  assert.ok(right[0] < 60, 'right edge samples to the left');
  assert.ok(top[1] > 200 && top[0] === 128, 'top edge samples downwards');
  assert.ok(bottom[1] < 60, 'bottom edge samples upwards');
});

test('the lens across the whole surface: magnifies towards the middle, bends harder at the edges', async () => {
  const lg = await mod('utils/liquidGlass.js');
  assert.equal(lg.lensRamp(0), 0);
  assert.equal(lg.lensRamp(1), 1);
  assert.equal(lg.lensRamp(-1), -1);
  assert.ok(lg.lensRamp(0.5) < 0.5 && lg.lensRamp(0.5) > 0.25, 'mostly even, steeper towards the edge');
  const x = lg.buildLensRamp(256, false);
  assert.deepEqual([x.width, x.height], [256, 1]);
  const R = (i) => x.data[i * 4];
  assert.ok(R(0) > 250 && R(255) < 6, 'left edge samples rightwards, right edge leftwards');
  assert.ok(Math.abs(R(127) - 128) <= 1 && Math.abs(R(128) - 128) <= 1, 'still in the middle');
  for (let i = 1; i < 256; i++) assert.ok(R(i) <= R(i - 1), 'smooth: no reversals');
  assert.ok(x.data.every((v, i) => i % 4 !== 1 || v === 128), 'horizontal ramp leaves G neutral');
  const y = lg.buildLensRamp(256, true);
  assert.deepEqual([y.width, y.height], [1, 256]);
  assert.ok(y.data[1] > 250 && y.data[255 * 4 + 1] < 6, 'top samples downwards');
  assert.ok(y.data.every((v, i) => i % 4 !== 0 || v === 128), 'vertical ramp leaves R neutral');
});

test('the veil: page colour over the clear lens', async () => {
  const lg = await mod('utils/liquidGlass.js');
  const m = lg.veilMatrix([22, 23, 25], 0.5).trim().split(/\s+/).map(Number);
  assert.equal(m.length, 20);
  assert.deepEqual([m[0], m[6], m[12], m[18]], [0.5, 0.5, 0.5, 1], 'half the image, alpha kept');
  assert.ok(Math.abs(m[4] - (22 / 255) * 0.5) < 1e-3 && Math.abs(m[14] - (25 / 255) * 0.5) < 1e-3, 'plus half the colour');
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

test('a lens whenever it shows: fades in from the blur, three channels, off while hidden', async () => {
  const { store } = await mod('store.js');
  const lg = await mod('utils/liquidGlass.js');
  let now = 1000;
  globalThis.performance.now = () => now;
  const tick = (ms) => { now += ms; const f = frames; frames = []; f.forEach(fn => fn(now)); };
  const settle = () => { for (let i = 0; i < 30; i++) tick(16); };
  const mutations = () => new Promise(r => setTimeout(r, 0)); // MutationObserver callbacks

  const el = document.createElement('div');
  el.className = 'mini-player active';
  let width = 780;
  Object.defineProperty(el, 'offsetWidth', { get: () => width });
  Object.defineProperty(el, 'offsetHeight', { value: 64 });
  const child = document.createElement('div');
  el.append(child);
  document.body.append(el);
  const g = lg.attachLiquidGlass(el, { bezel: 16, bend: 17, magnify: 0.06, isVisible: () => el.classList.contains('active') });

  assert.ok(el.classList.contains('lg-on'), 'the highlight picture is on');
  assert.ok(el.style.getPropertyValue('--lg-rim').startsWith('url("data:image/png'), 'highlight picture');
  const filter = document.getElementById(el.style.getPropertyValue('--lg-url').slice(5, -1));
  assert.ok(filter && filter.closest('svg.lg-defs'), 'one SVG filter, kept aside');
  assert.equal(filter.getAttribute('color-interpolation-filters'), 'sRGB', 'exact displacement (no linearRGB shift)');
  assert.equal(filter.getAttribute('width'), '780');
  assert.equal(filter.querySelectorAll('feImage').length, 10, '9-slice rim (8 tiles + flat middle) + 2 lens ramps');
  const rampX = filter.querySelector('feImage[result="rx0"]');
  assert.deepEqual([rampX.getAttribute('width'), rampX.getAttribute('height'), rampX.getAttribute('preserveAspectRatio')], ['780', '64', 'none'], 'the ramps stretch over the bar');
  // 780 wide × 6% → 23.4 px of lens + 17 px of rim = 40.4 > 40: capped.
  const slope = (res, c) => Number(filter.querySelector(`feComponentTransfer[result="${res}"] feFunc${c}`).getAttribute('slope'));
  assert.ok(Math.abs(slope('rim', 'R') - 17 / 40) < 1e-3, 'rim share of the reach');
  assert.ok(Math.abs(slope('rx', 'R') - 23 / 40) < 1e-3, 'lens share, magnifying a little less to fit');
  assert.ok(slope('ry', 'G') < 0.05, 'across the height the lens is small');
  const scales = () => [...filter.querySelectorAll('feDisplacementMap')].map(d => Number(d.getAttribute('scale')));
  const fade = filter.lastElementChild;
  const blur = filter.querySelector('feGaussianBlur');
  assert.equal(fade.getAttribute('operator'), 'arithmetic');

  // Showing: the filter is on straight away and fades in from the blur.
  assert.ok(el.classList.contains('lg-live'), 'showing: the lens is on, no movement needed');
  tick(16); tick(16);
  const mid = scales();
  assert.ok(mid[1] > 0 && mid[1] < 80, 'ramping up');
  const k2 = Number(fade.getAttribute('k2'));
  assert.ok(k2 > 0 && k2 < 1 && Math.abs(k2 + Number(fade.getAttribute('k3')) - 1) < 1e-3, 'blur fading to clear');
  settle();
  const [r, gr, b] = scales();
  assert.equal(gr, 2 * lg.MAX_REACH, 'map 0..255 → ±40 px');
  assert.ok(r < gr && gr < b, 'blue bends most, red least: the colour fringe');
  assert.ok(Math.abs((b - gr) / 2 - 2.5) < 0.01 && Math.abs((gr - r) / 2 - 2.5) < 0.01, 'the fringe is ±2.5 px where the bend is strongest (displacement = scale / 2)');
  assert.deepEqual([fade.getAttribute('k2'), fade.getAttribute('k3'), blur.getAttribute('stdDeviation')], ['1.000', '0.000', '0.00'], 'fully clear: no blur left to pay for');

  // It stays: time passing and scrolling change nothing, and nothing is scheduled.
  await new Promise(r => setTimeout(r, 400));
  document.dispatchEvent(new window.Event('scroll'));
  settle();
  assert.ok(el.classList.contains('lg-live'), 'still a lens when nothing moves');
  assert.equal(g.strength, 1);
  assert.equal(frames.length, 0, 'no animation frames while it just sits there');

  // Hidden (the bar's .active goes): back to the blur, then the filter comes off.
  el.classList.remove('active');
  await mutations();
  settle();
  assert.deepEqual(scales(), [0, 0, 0]);
  assert.equal(fade.getAttribute('k3'), '1.000', 'back to the blur before the filter comes off');
  assert.equal(el.classList.contains('lg-live'), false, 'hidden: no filter');
  child.dispatchEvent(new window.Event('transitionrun', { bubbles: true }));
  el.dispatchEvent(new window.Event('transitionrun'));
  assert.equal(el.classList.contains('lg-live'), false, 'hidden surfaces never refract');

  // Shown again.
  el.classList.add('active');
  await mutations();
  assert.ok(el.classList.contains('lg-live'), 'shown again: the lens is back');
  settle();

  // A resize only moves the tiles.
  width = 600;
  ros.at(-1).cb([]);
  assert.equal(filter.getAttribute('width'), '600');
  assert.equal(filter.querySelector('feImage[result="t-br"]').getAttribute('x'), String(600 - 16)); // tile = max(radius, bezel); jsdom has no radius
  assert.equal(rampX.getAttribute('width'), '600');
  assert.ok(Math.abs(slope('rx', 'R') - 18 / 35) < 1e-3, '600 × 6% = 18 px of lens, under the cap now');
  assert.ok(el.classList.contains('lg-live'));

  // Settings → Liquid glass off: everything comes off; on: the lens is back.
  store.set('liquidGlass', false, true);
  assert.equal(localStorage.getItem('vault_liquid_glass'), 'false');
  assert.equal(el.classList.contains('lg-on'), false);
  assert.equal(el.classList.contains('lg-live'), false);
  assert.equal(filter.isConnected, false, 'filter removed');
  store.set('liquidGlass', true, true);
  assert.ok(el.classList.contains('lg-on') && el.classList.contains('lg-live'));

  // Reduced transparency: off as well.
  media['(prefers-reduced-transparency: reduce)'] = true;
  g.sync();
  assert.equal(el.classList.contains('lg-on'), false);
  media = {};
  g.sync();
  lg._resetLiquidGlass();
});

test('search: opening and closing the overlay shows and hides the lens', async () => {
  const lg = await mod('utils/liquidGlass.js');
  const backdrop = document.createElement('div');
  backdrop.className = 'search-modal-backdrop';
  const box = document.createElement('div');
  box.className = 'search-modal';
  Object.defineProperty(box, 'offsetWidth', { value: 640 });
  Object.defineProperty(box, 'offsetHeight', { value: 317 });
  backdrop.append(box);
  document.body.append(backdrop);
  lg.attachLiquidGlass(box, { bezel: 18, bend: 19, magnify: 0.05, isVisible: () => backdrop.classList.contains('active'), watch: [backdrop] });
  assert.ok(box.classList.contains('lg-on'));
  assert.equal(box.classList.contains('lg-live'), false, 'closed: no filter');
  backdrop.classList.add('active');
  await new Promise(r => setTimeout(r, 0));
  assert.ok(box.classList.contains('lg-live'), 'open: the lens is on');
  lg._resetLiquidGlass();
});

test('without Chromium: the picture, no filter, nothing to run', async () => {
  const lg = await mod('utils/liquidGlass.js');
  nav.userAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const el = document.createElement('div');
  Object.defineProperty(el, 'offsetWidth', { value: 300 });
  Object.defineProperty(el, 'offsetHeight', { value: 60 });
  document.body.append(el);
  const g = lg.attachLiquidGlass(el);
  assert.ok(el.classList.contains('lg-on'));
  assert.equal(g.refracts, false);
  document.dispatchEvent(new window.Event('scroll'));
  g.refresh();
  assert.equal(el.classList.contains('lg-live'), false);
  lg._resetLiquidGlass();
  nav.userAgent = CHROME;
});

/** A div with a size we control (jsdom does no layout). */
function box(w, h, cls = '') {
  const el = document.createElement('div');
  el.className = cls;
  let size = { w, h };
  Object.defineProperty(el, 'offsetWidth', { get: () => size.w });
  Object.defineProperty(el, 'offsetHeight', { get: () => size.h });
  el.resize = (nw, nh) => { size = { w: nw, h: nh }; };
  return el;
}
const tick = () => new Promise(r => setTimeout(r, 0)); // MutationObserver callbacks

test('the shape waits for a size; a pill\'s radius is half its height', async () => {
  const lg = await mod('utils/liquidGlass.js');
  const el = box(0, 0);
  document.body.append(el);
  const realStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (node) => (node === el ? { borderTopLeftRadius: '999px' } : realStyle(node)); // jsdom has no radius
  const g = lg.attachLiquidGlass(el, { bezel: 14, isVisible: () => el.offsetWidth > 0 });
  assert.equal(el.classList.contains('lg-on'), false, 'hidden: nothing drawn yet');
  assert.equal(g.refracts, false);
  assert.equal(document.querySelectorAll('.lg-defs filter').length, 0, 'and no filter');

  el.resize(360, 60); // shown (display: none → flex)
  ros.at(-1).cb([]);
  assert.ok(el.classList.contains('lg-on') && el.classList.contains('lg-live'), 'drawn and live once it has a size');
  assert.equal(el.style.getPropertyValue('--lg-rim-width'), '30px', '999px → 30px: half of 60, not a 2000px picture');
  const first = el.style.getPropertyValue('--lg-url');

  el.resize(500, 60); // wider: same shape, the tiles just move
  ros.at(-1).cb([]);
  assert.equal(el.style.getPropertyValue('--lg-url'), first);
  el.resize(500, 48); // a different height: a new pill
  ros.at(-1).cb([]);
  assert.equal(el.style.getPropertyValue('--lg-rim-width'), '24px');
  assert.ok(el.classList.contains('lg-live'));
  assert.equal(document.querySelectorAll('.lg-defs filter').length, 1, 'the old filter went');
  globalThis.getComputedStyle = realStyle;
  lg._resetLiquidGlass();
});

test('the other surfaces: menus, toasts and dialogs come and go with their glass; the top bar only when scrolled', async () => {
  const lg = await mod('utils/liquidGlass.js');
  const surfaces = await mod('utils/liquidGlassSurfaces.js');
  const filters = () => document.querySelectorAll('.lg-defs filter').length;
  document.body.innerHTML = '';
  const header = box(990, 60, 'header glass');
  header.id = 'header';
  document.body.append(header);
  const stack = document.createElement('div');
  stack.id = 'toast-container';
  document.body.append(stack);
  surfaces.initLiquidGlassSurfaces();

  // Top bar: transparent at the top, a lens once the page scrolls under it.
  assert.ok(header.classList.contains('lg-on'));
  assert.equal(header.classList.contains('lg-live'), false, 'at the top: no lens');
  document.body.classList.add('is-scrolled');
  await tick();
  assert.ok(header.classList.contains('lg-live'), 'scrolled: a lens');
  document.body.classList.remove('is-scrolled');
  await tick();
  for (let i = 0; i < 30; i++) { const f = frames; frames = []; f.forEach(fn => fn(performance.now() + 1000 * (i + 1))); }
  assert.equal(header.classList.contains('lg-live'), false, 'back at the top: off again');
  const base = filters();

  // A context menu: glass when it opens, gone with it.
  const menu = box(232, 300, 'context-menu');
  document.body.append(menu);
  await tick();
  assert.ok(menu.classList.contains('lg-on'));
  assert.equal(menu.classList.contains('lg-live'), false, 'not yet .active');
  menu.classList.add('active');
  await tick();
  assert.ok(menu.classList.contains('lg-live'), 'open: a lens');
  assert.equal(filters(), base + 1);
  menu.remove();
  await tick();
  assert.equal(filters(), base, 'closed and removed: its filter goes too');
  assert.equal(menu._liquidGlass, undefined);

  // A toast, in the toast stack.
  const t = box(320, 64, 'toast success');
  stack.append(t);
  await tick();
  t.classList.add('show');
  await tick();
  assert.ok(t.classList.contains('lg-live'), 'toast: a lens while it shows');
  t.remove();
  await tick();
  assert.equal(filters(), base);

  // A dialog: the box inside the overlay, live while the overlay is .active.
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop active';
  const dialog = box(600, 400, 'modal');
  backdrop.append(dialog);
  document.body.append(backdrop);
  await tick();
  assert.ok(dialog.classList.contains('lg-live'), 'dialog: a lens');
  backdrop.remove();
  await tick();
  assert.equal(filters(), base, 'dialog closed: filter gone');

  // The phone tab bar: only while it's displayed.
  const nav = box(0, 0, 'bottom-nav');
  nav.id = 'bottom-nav';
  document.body.append(nav);
  await tick();
  assert.equal(nav.classList.contains('lg-on'), false, 'desktop: hidden, nothing drawn');
  nav.resize(360, 60);
  ros.at(-1).cb([]);
  assert.ok(nav.classList.contains('lg-live'), 'phone: a lens');

  surfaces._resetLiquidGlassSurfaces();
  lg._resetLiquidGlass();
  document.body.innerHTML = '';
});

test('wired in: player bar, search, stylesheet and Settings', () => {
  const css = read('css/glass.css');
  assert.match(css, /\.lg-on\.lg-live \{\s*backdrop-filter: var\(--lg-url\) saturate\(190%\)/);
  assert.match(css, /\.lg-on::after \{[^}]*border-image: var\(--lg-rim/);
  assert.match(css, /\.mini-player \{ --lg-blur: calc\(var\(--glass-blur-effective\) \+ 12px\); --lg-veil: 0\.55; \}/, 'same blur as the bar at rest, and a veil over the clear lens');
  assert.match(css, /\.search-modal \{ --lg-blur: [^;]+; --lg-veil: 0; \}/, 'search is already dimmed behind');
  assert.match(css, /\.lg-probe \{[^}]*color: var\(--bg-primary\);[^}]*opacity: var\(--lg-veil/, 'the veil is the page colour');
  // The overlay behind search must not be a backdrop root (no backdrop-filter
  // and no fading opacity on it), or the lens sees only its dim colour.
  const root = css.match(/\.search-modal-backdrop:has\(> \.search-modal\.lg-on\) \{([^}]*)\}/)[1];
  assert.match(root, /opacity: 1;/);
  assert.match(root, /backdrop-filter: none;/);
  assert.match(css, /\.search-modal-backdrop:has\(> \.search-modal\.lg-on\)::before \{[^}]*backdrop-filter: blur\(3px\)/, 'its blur moved to a layer inside');
  assert.match(css, /\.search-modal-backdrop\.active > \.search-modal\.lg-on \{ opacity: 1; \}/, 'the box fades by itself');
  assert.ok(read('css/vault.css').includes('lg-live'), 'vault.css rebuilt');
  assert.match(read('css/accessibility.css'), /prefers-reduced-transparency[\s\S]*\.mini-player[\s\S]*backdrop-filter: none !important/, 'reduced transparency still wins');
  assert.match(read('js/components/miniPlayer.js'), /attachLiquidGlass\(miniPlayer, \{[\s\S]*isVisible: \(\) => miniPlayer\.classList\.contains\('active'\)/);
  assert.match(read('js/components/searchModal.js'), /attachLiquidGlass\(backdrop\.querySelector\('\.search-modal'\), \{[\s\S]*watch: \[backdrop\]/);
  assert.doesNotMatch(read('js/utils/liquidGlass.js'), /addEventListener\('scroll'/, 'no work on scroll');
  assert.match(read('js/app-extras.js'), /initBottomNav\(\);\s*initLiquidGlassSurfaces\(\);/, 'the other surfaces, after the tab bar exists');
  assert.match(css, /:is\(\.header, \.bottom-nav, \.context-menu, \.toast, \.modal\)\.lg-on\.lg-live \{[^}]*backdrop-filter: var\(--lg-url\)/, 'beats body.is-scrolled .header and the theme fills');
  const dialogRoot = css.match(/\.modal-backdrop:has\(> \.modal\.lg-on\) \{([^}]*)\}/)[1];
  assert.match(dialogRoot, /opacity: 1;/, 'the dialog overlay is not a backdrop root either');
  assert.match(dialogRoot, /backdrop-filter: none;/);
  assert.match(css, /\.toast\.lg-on,\s*\.modal\.lg-on \{ position: relative; \}/, 'room for the rim picture');
  for (const sel of ['.sidebar', '.now-playing', '.queue-panel', '.video-']) {
    assert.ok(!read('js/utils/liquidGlassSurfaces.js').includes(`has(node, '${sel.slice(1)}')`), `no glass on ${sel}`);
  }
  const device = read('js/views/settings/device.js');
  assert.match(device, /id: 'liquid-glass-toggle'/);
  assert.match(device, /store\.set\('liquidGlass', e\.target\.checked, true\)/);
  assert.match(read('js/store.js'), /liquidGlass: 'vault_liquid_glass'/);
});
