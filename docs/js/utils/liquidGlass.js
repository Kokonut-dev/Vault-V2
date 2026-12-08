/**
 * Liquid glass: the player bar and the search box bend what's behind their
 * edges like a thick glass slab, split it into a faint colour fringe
 * (chromatic aberration) and catch a highlight along the top.
 *
 * Two states, so it costs nothing at rest:
 *   - At rest it's an image. A highlight/rim picture (drawn once per shape)
 *     sits on the edge, and the backdrop gets the plain CSS blur it always
 *     had. No SVG filter runs.
 *   - While something moves (the page scrolls under the bar, the bar slides
 *     in, the search box opens or grows, the pointer moves over it) the
 *     backdrop goes through an SVG filter: a capsule normal map drives three
 *     feDisplacementMaps, one per colour channel at slightly different
 *     strengths, so the edge refracts with a fringe. The middle keeps the
 *     usual frosted blur, so text stays readable. The strength ramps up, and
 *     back down to exactly zero before the filter is removed, so going back to
 *     rest is seamless.
 *
 * Both images are 9-slice: the corners are drawn once per radius and bezel,
 * and the edges stretch. A resize only moves the filter's tiles; nothing is
 * redrawn. The refraction needs a Chromium browser (backdrop-filter with an
 * SVG url()). Elsewhere you get the at-rest look, which is just the image.
 */
import { store } from '../store.js';

export const IDLE_MS = 350;   // this long without movement counts as at rest
export const RAMP_UP_MS = 160;
export const RAMP_DOWN_MS = 280;
const SVG_NS = 'http://www.w3.org/2000/svg';

// ---------------------------------------------------------------------------
// The shape: pure maths, also used by the tests
// ---------------------------------------------------------------------------

/**
 * Distance from the edge of a rounded rectangle (positive inside) and the
 * outward normal there. (px, py) are measured from the top-left corner.
 */
export function roundedRectField(px, py, w, h, r) {
  const cx = px - w / 2;
  const cy = py - h / 2;
  const qx = Math.abs(cx) - (w / 2 - r);
  const qy = Math.abs(cy) - (h / 2 - r);
  const sx = cx < 0 ? -1 : 1;
  const sy = cy < 0 ? -1 : 1;
  if (qx > 0 && qy > 0) {
    const len = Math.hypot(qx, qy);
    return { dist: r - len, nx: (qx / len) * sx, ny: (qy / len) * sy };
  }
  if (qx > qy) return { dist: r - qx, nx: sx, ny: 0 };
  return { dist: r - qy, nx: 0, ny: sy };
}

/** How strongly the slab bends light, 0..1 across the bezel (t = 0 at the edge). */
export const lensProfile = (t) => (t >= 1 || t < 0 ? 0 : (1 - t) * (1 - t));

/** Where the sharp, refracted rim shows instead of the frosted middle. */
export function rimMask(t) {
  if (t <= 0.55) return 1;
  if (t >= 1) return 0;
  const u = (t - 0.55) / 0.45;
  return 1 - u * u * (3 - 2 * u);
}

/**
 * The normal map for a (2S+1)² rounded square; its corners and middle row
 * and column are the 9 slices. R/G = where to sample from (128 = here; the
 * rim samples inwards), B = the rim mask.
 */
export function buildDisplacementMap(S, radius, bezel) {
  const n = 2 * S + 1;
  const data = new Uint8ClampedArray(n * n * 4);
  const r = Math.min(S, Math.max(radius, bezel));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 4;
      const f = roundedRectField(x + 0.5, y + 0.5, n, n, r);
      const t = f.dist / bezel;
      const m = f.dist < 0 ? 0 : lensProfile(t);
      data[o] = 128 - 127 * f.nx * m;
      data[o + 1] = 128 - 127 * f.ny * m;
      data[o + 2] = f.dist < 0 ? 0 : 255 * rimMask(t);
      data[o + 3] = 255;
    }
  }
  return { size: n, data };
}

/**
 * The at-rest picture for the same shape, at `k` pixels per CSS pixel: a
 * bright line along the lit top edge, a faint hairline all round, light
 * gathering inside the bottom edge, and a thin warm/cool fringe.
 */
export function buildRimImage(S, radius, bezel, k = 1) {
  const n = (2 * S + 1) * k;
  const css = 2 * S + 1;
  const data = new Uint8ClampedArray(n * n * 4);
  const lx = -0.29, ly = -0.957; // towards the light: above, a little to the left
  const bump = (t, c, w) => Math.exp(-(((t - c) / w) ** 2));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const f = roundedRectField((x + 0.5) / k, (y + 0.5) / k, css, css, radius);
      const cover = Math.min(1, Math.max(0, f.dist * k + 0.5));
      if (cover <= 0) continue;
      const t = f.dist / bezel;
      const band = t < 1 ? (1 - t) ** 3 : 0;
      const hair = Math.exp(-Math.max(0, f.dist) / 0.9);
      const dot = f.nx * lx + f.ny * ly;
      const lit = Math.max(0, dot);
      const unlit = Math.max(0, -dot);
      const white = 0.62 * lit ** 1.6 * hair + 0.16 * lit * lit * band + 0.1 * hair + 0.1 * unlit * unlit * band;
      const warm = t < 1 ? 0.07 * bump(t, 0.12, 0.12) : 0;
      const cool = t < 1 ? 0.06 * bump(t, 0.42, 0.16) : 0;
      const a = Math.min(1, white + warm + cool);
      if (a <= 0.002) continue;
      const o = (y * n + x) * 4;
      data[o] = (255 * white + 255 * warm + 110 * cool) / (white + warm + cool);
      data[o + 1] = (255 * white + 160 * warm + 175 * cool) / (white + warm + cool);
      data[o + 2] = (255 * white + 100 * warm + 255 * cool) / (white + warm + cool);
      data[o + 3] = 255 * a * cover;
    }
  }
  return { size: n, data };
}

/** Where the 9 slices of the map go for a w×h element (tile size S). */
export function sliceLayout(w, h, S) {
  const s = Math.max(1, Math.min(S, Math.floor(w / 2), Math.floor(h / 2)));
  const mw = Math.max(0, w - 2 * s);
  const mh = Math.max(0, h - 2 * s);
  return {
    tl: [0, 0, s, s], tr: [w - s, 0, s, s], bl: [0, h - s, s, s], br: [w - s, h - s, s, s],
    t: [s, 0, mw, s], b: [s, h - s, mw, s], l: [0, s, s, mh], r: [w - s, s, s, mh],
  };
}

// ---------------------------------------------------------------------------
// Images (canvas → data URL), cached per shape
// ---------------------------------------------------------------------------

const imageCache = new Map();

function toDataUrl({ size, data }, crop = null) {
  if (typeof document === 'undefined') return '';
  const full = document.createElement('canvas');
  full.width = size;
  full.height = size;
  const ctx = full.getContext?.('2d');
  if (!ctx) return '';
  ctx.putImageData(new ImageData(data, size, size), 0, 0);
  if (!crop) return full.toDataURL('image/png');
  const [x, y, w, h] = crop;
  const part = document.createElement('canvas');
  part.width = w;
  part.height = h;
  part.getContext('2d').drawImage(full, x, y, w, h, 0, 0, w, h);
  return part.toDataURL('image/png');
}

function shapeImages(S, radius, bezel, k) {
  const key = `${S}|${radius}|${bezel}|${k}`;
  if (imageCache.has(key)) return imageCache.get(key);
  const map = buildDisplacementMap(S, radius, bezel);
  const n = map.size;
  const slices = {
    tl: [0, 0, S, S], tr: [S + 1, 0, S, S], bl: [0, S + 1, S, S], br: [S + 1, S + 1, S, S],
    t: [S, 0, 1, S], b: [S, S + 1, 1, S], l: [0, S, S, 1], r: [S + 1, S, S, 1],
  };
  const tiles = {};
  for (const [name, crop] of Object.entries(slices)) tiles[name] = toDataUrl(map, crop);
  const images = { tiles, rim: toDataUrl(buildRimImage(S, radius, bezel, k)), rimSlice: S * k, size: n };
  imageCache.set(key, images);
  return images;
}

// ---------------------------------------------------------------------------
// Can this browser refract?
// ---------------------------------------------------------------------------

export function canRefract(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (typeof CSS === 'undefined' || !CSS.supports?.('backdrop-filter', 'url(#a)')) return false;
  const brands = nav?.userAgentData?.brands;
  if (Array.isArray(brands) && brands.some(b => /Chromium/i.test(b.brand))) return true;
  const ua = nav?.userAgent || '';
  return /\bChrome\/\d+/.test(ua) && !/\bFirefox\//.test(ua); // userAgentData is HTTPS-only
}

const media = (q) => typeof matchMedia === 'function' && matchMedia(q).matches;
export const glassWanted = () => store.get('liquidGlass') !== false
  && !media('(prefers-reduced-transparency: reduce)') && !media('(forced-colors: active)');

// ---------------------------------------------------------------------------
// One glass surface
// ---------------------------------------------------------------------------

let defs = null;
let nextId = 0;
const instances = new Set();

function svgDefs() {
  if (defs?.isConnected) return defs;
  defs = document.createElementNS(SVG_NS, 'svg');
  defs.setAttribute('aria-hidden', 'true');
  defs.setAttribute('focusable', 'false');
  defs.setAttribute('width', '0');
  defs.setAttribute('height', '0');
  defs.classList.add('lg-defs');
  document.body.appendChild(defs);
  return defs;
}

const svg = (name, attrs = {}, parent = null) => {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (parent) parent.appendChild(node);
  return node;
};

const CHANNEL = {
  R: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
  G: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
  B: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
};

/**
 * The filter: frosted middle (the usual blur), and a sharp rim refracted
 * through the normal map, one displacement per colour channel.
 */
function buildFilter(id, images) {
  const f = svg('filter', {
    id, x: 0, y: 0, width: 1, height: 1,
    filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse',
    'color-interpolation-filters': 'sRGB',
  });
  svg('feFlood', { 'flood-color': 'rgb(128,128,0)', result: 'flat' }, f);
  const tiles = {};
  for (const name of Object.keys(images.tiles)) {
    tiles[name] = svg('feImage', { href: images.tiles[name], preserveAspectRatio: 'none', result: `t-${name}` }, f);
  }
  const merge = svg('feMerge', { result: 'map' }, f);
  svg('feMergeNode', { in: 'flat' }, merge);
  for (const name of Object.keys(tiles)) svg('feMergeNode', { in: `t-${name}` }, merge);
  const disp = {};
  for (const c of ['R', 'G', 'B']) {
    disp[c] = svg('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: 0, xChannelSelector: 'R', yChannelSelector: 'G', result: `d${c}` }, f);
    svg('feColorMatrix', { in: `d${c}`, type: 'matrix', values: CHANNEL[c], result: `c${c}` }, f);
  }
  svg('feBlend', { in: 'cR', in2: 'cG', mode: 'screen', result: 'cRG' }, f);
  svg('feBlend', { in: 'cRG', in2: 'cB', mode: 'screen', result: 'sharp' }, f);
  svg('feColorMatrix', { in: 'map', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0', result: 'mask0' }, f);
  const ct = svg('feComponentTransfer', { in: 'mask0', result: 'mask' }, f);
  const slope = svg('feFuncA', { type: 'linear', slope: 0, intercept: 0 }, ct);
  svg('feComposite', { in: 'sharp', in2: 'mask', operator: 'in', result: 'rim' }, f);
  const blur = svg('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: 0, edgeMode: 'duplicate', result: 'soft' }, f);
  const out = svg('feMerge', {}, f);
  svg('feMergeNode', { in: 'soft' }, out);
  svg('feMergeNode', { in: 'rim' }, out);
  return { filter: f, tiles, disp, slope, blur };
}

/**
 * Make `el` liquid glass.
 *   bezel        width of the curved edge (px)
 *   scale        how far the edge pulls the backdrop (px at full strength)
 *   aberration   fringe: blue bends this much more, red this much less
 *   wakeOnScroll the page scrolling under it counts as movement
 *   isVisible    () => boolean; no live filter while it's hidden
 */
export function attachLiquidGlass(el, opts = {}) {
  if (!el || el._liquidGlass) return el?._liquidGlass || null;
  const o = { bezel: 16, scale: 34, aberration: 0.14, wakeOnScroll: false, isVisible: () => true, ...opts };
  const id = `lg-${++nextId}`;
  const refract = canRefract();
  let parts = null;      // filter nodes, when refracting
  let images = null;
  let on = false;
  let strength = 0;      // 0 at rest … 1 fully refracting
  let target = 0;
  let raf = 0;
  let lastFrame = 0;
  let lastMotion = 0;
  let idleTimer = 0;
  let size = { w: 0, h: 0 };
  let ro = null;

  const radiusOf = () => Math.max(0, Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0));
  const blurOf = () => {
    const probe = document.createElement('span');
    probe.className = 'lg-probe';
    el.appendChild(probe);
    const px = parseFloat(getComputedStyle(probe).width); // layout px: unaffected by an opening scale()
    probe.remove();
    return Number.isFinite(px) ? px : 0;
  };

  function layout() {
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    if (!w || !h || (w === size.w && h === size.h)) return;
    size = { w, h };
    if (!parts) return;
    parts.filter.setAttribute('width', w);
    parts.filter.setAttribute('height', h);
    const L = sliceLayout(w, h, images.size >> 1);
    for (const [name, node] of Object.entries(parts.tiles)) {
      const [x, y, tw, th] = L[name];
      node.setAttribute('x', x);
      node.setAttribute('y', y);
      node.setAttribute('width', Math.max(0, tw));
      node.setAttribute('height', Math.max(0, th));
    }
  }

  function paintStrength() {
    if (!parts) return;
    const s = strength;
    const a = o.aberration;
    parts.disp.R.setAttribute('scale', (o.scale * s * (1 - a)).toFixed(2));
    parts.disp.G.setAttribute('scale', (o.scale * s).toFixed(2));
    parts.disp.B.setAttribute('scale', (o.scale * s * (1 + a)).toFixed(2));
    parts.slope.setAttribute('slope', s.toFixed(3));
  }

  function frame(now) {
    raf = 0;
    const dt = Math.max(0, now - lastFrame);
    lastFrame = now;
    const step = dt / (target > strength ? RAMP_UP_MS : RAMP_DOWN_MS);
    strength = target > strength ? Math.min(target, strength + step) : Math.max(target, strength - step);
    paintStrength();
    if (strength === 0 && target === 0) {
      el.classList.remove('lg-live'); // at rest: the plain blur, no filter
      return;
    }
    if (strength !== target) raf = requestAnimationFrame(frame);
  }

  function rampTo(value) {
    target = value;
    if (value > 0 && !el.classList.contains('lg-live')) {
      layout();
      parts.blur.setAttribute('stdDeviation', blurOf().toFixed(2));
      el.classList.add('lg-live');
    }
    if (!raf && strength !== target) {
      lastFrame = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }

  function checkIdle() {
    idleTimer = 0;
    const quiet = performance.now() - lastMotion;
    if (quiet < IDLE_MS) { idleTimer = setTimeout(checkIdle, IDLE_MS - quiet); return; }
    rampTo(0);
  }

  /** Something moved: refract for a moment. */
  function wake() {
    if (!on || !parts || !o.isVisible()) return;
    lastMotion = performance.now();
    if (target !== 1) rampTo(1);
    if (!idleTimer) idleTimer = setTimeout(checkIdle, IDLE_MS);
  }

  const onResize = () => { layout(); wake(); };
  // Only the surface's own transitions move it (not a progress bar inside).
  const onOwnTransition = (e) => { if (e.target === el) wake(); };

  function enable() {
    if (on) return;
    on = true;
    const radius = radiusOf();
    const S = Math.ceil(Math.max(radius, o.bezel));
    const k = Math.min(3, Math.max(1, Math.round(window.devicePixelRatio || 1)));
    images = shapeImages(S, Math.max(0, radius - 1), o.bezel, k);
    el.classList.add('lg-on');
    if (images.rim) {
      el.style.setProperty('--lg-rim', `url("${images.rim}")`);
      el.style.setProperty('--lg-rim-slice', String(images.rimSlice));
      el.style.setProperty('--lg-rim-width', `${S}px`);
    }
    el.style.setProperty('--lg-bezel', `${o.bezel}px`);
    if (refract && images.tiles.tl) {
      parts = buildFilter(id, images);
      svgDefs().appendChild(parts.filter);
      el.style.setProperty('--lg-url', `url(#${id})`);
      size = { w: 0, h: 0 };
      layout();
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(onResize);
        ro.observe(el);
      }
      el.addEventListener('pointermove', wake, { passive: true });
      el.addEventListener('transitionrun', onOwnTransition);
      el.addEventListener('transitionend', onOwnTransition);
    }
  }

  function disable() {
    if (!on) return;
    on = false;
    if (raf) cancelAnimationFrame(raf);
    clearTimeout(idleTimer);
    raf = 0;
    idleTimer = 0;
    strength = 0;
    target = 0;
    ro?.disconnect();
    ro = null;
    el.removeEventListener('pointermove', wake);
    el.removeEventListener('transitionrun', onOwnTransition);
    el.removeEventListener('transitionend', onOwnTransition);
    parts?.filter.remove();
    parts = null;
    el.classList.remove('lg-on', 'lg-live');
    for (const p of ['--lg-rim', '--lg-rim-slice', '--lg-rim-width', '--lg-bezel', '--lg-url']) el.style.removeProperty(p);
  }

  const sync = () => (glassWanted() ? enable() : disable());
  const handle = {
    el, wake, sync, enable, disable,
    get live() { return el.classList.contains('lg-live'); },
    get strength() { return strength; },
    get refracts() { return !!parts; },
    wakeOnScroll: o.wakeOnScroll,
    detach() { disable(); instances.delete(handle); delete el._liquidGlass; },
  };
  el._liquidGlass = handle;
  instances.add(handle);
  ensureGlobalListeners();
  sync();
  return handle;
}

// ---------------------------------------------------------------------------
// Movement that concerns every surface
// ---------------------------------------------------------------------------

let globalsBound = false;
function ensureGlobalListeners() {
  if (globalsBound || typeof window === 'undefined') return;
  globalsBound = true;
  const all = (onlyScroll) => () => { for (const g of instances) if (!onlyScroll || g.wakeOnScroll) g.wake(); };
  document.addEventListener('scroll', all(true), { capture: true, passive: true });
  window.addEventListener('resize', all(false), { passive: true });
  window.addEventListener('vault:route-changed', all(true)); // the page animates in under the bar
  store.subscribe('liquidGlass', () => { for (const g of instances) g.sync(); });
  if (typeof matchMedia === 'function') {
    for (const q of ['(prefers-reduced-transparency: reduce)', '(forced-colors: active)']) {
      try { matchMedia(q).addEventListener('change', () => { for (const g of instances) g.sync(); }); } catch { /* old Safari */ }
    }
  }
}

export function _resetLiquidGlass() {
  for (const g of [...instances]) g.detach();
  imageCache.clear();
  defs?.remove();
  defs = null;
}
