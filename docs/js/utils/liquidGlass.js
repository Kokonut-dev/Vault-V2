/**
 * Liquid glass: the player bar, the search box and the other floating
 * surfaces (utils/liquidGlassSurfaces.js) are a clear glass lens.
 * The whole surface magnifies and bends what's behind it, the edge bends it
 * hardest (like the rounded rim of a thick slab), the bend splits into a faint
 * colour fringe (chromatic aberration), and a highlight runs along the top.
 *
 * Whenever the surface is showing, its backdrop goes through an SVG filter.
 * The displacement map is a lens across the whole surface (two stretched
 * ramps, one per axis) plus the capsule normal map of the rim. It drives
 * three feDisplacementMaps, one per colour channel at slightly different
 * strengths, so the bend gets a fringe that grows towards the edge. A veil of
 * the page colour keeps text readable over the clear lens. The highlight/rim
 * is a picture (drawn once per shape) on top.
 *
 * When the surface appears, the plain CSS blur fades into the clear lens.
 * When it hides, the lens fades back to the blur and to exactly zero bend,
 * and the filter comes off, so a hidden surface costs nothing.
 *
 * Nothing is redrawn on a resize. The ramps stretch, the rim map is 9-slice
 * (corners drawn once per radius and bezel, edges stretched), and the
 * amplitudes are filter attributes. Only a pill whose height changes (its
 * radius is half the height) gets a new shape. The shape waits until the
 * surface first has a size, so a hidden one costs nothing to set up. The refraction needs a Chromium browser
 * (backdrop-filter with an SVG url()). Elsewhere you get the at-rest look,
 * which is just the image.
 */
import { store } from '../store.js';

export const RAMP_UP_MS = 160;
export const RAMP_DOWN_MS = 280;
/**
 * The furthest a sample may move (px). The map has 8 bits, so a bigger reach
 * means coarser steps (seams in the lens). And GPUs choke on very large
 * displacement scales: at 2× zoom, scale 200 crashed a renderer.
 */
export const MAX_REACH = 40;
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

/**
 * The normal map for a (2S+1)² rounded square; its corners and middle row
 * and column are the 9 slices. R/G = where to sample from (128 = here; the
 * rim samples inwards).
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
      data[o + 2] = 0;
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

/**
 * The lens across the whole surface, along one axis: u = -1 at one edge, 0 in
 * the middle, 1 at the other edge. Mostly an even magnification, bending a
 * little harder towards the edges, like a dome.
 */
export const lensRamp = (u) => 0.6 * u + 0.4 * u * u * u;

/**
 * The ramp as an image, n px long and 1 px across (stretched over the element).
 * Horizontal: R samples towards the middle (255 at the left edge, 0 at the
 * right). Vertical: the same in G. The other channel stays neutral (128).
 */
export function buildLensRamp(n = 256, vertical = false) {
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = Math.round(128 - 127 * lensRamp((i + 0.5) / (n / 2) - 1));
    data.set(vertical ? [128, v, 0, 255] : [v, 128, 0, 255], i * 4);
  }
  return vertical ? { width: 1, height: n, data } : { width: n, height: 1, data };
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

function toDataUrl({ size, width = size, height = size, data }, crop = null) {
  if (typeof document === 'undefined') return '';
  const full = document.createElement('canvas');
  full.width = width;
  full.height = height;
  const ctx = full.getContext?.('2d');
  if (!ctx) return '';
  ctx.putImageData(new ImageData(data, width, height), 0, 0);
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
  if (!imageCache.has('ramps')) {
    imageCache.set('ramps', { x: toDataUrl(buildLensRamp(256, false)), y: toDataUrl(buildLensRamp(256, true)) });
  }
  const images = {
    tiles, ramps: imageCache.get('ramps'),
    rim: toDataUrl(buildRimImage(S, radius, bezel, k)), rimSlice: S * k, size: n,
  };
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

const MID = 128 / 255; // a neutral map value: no displacement
const VEIL_NONE = '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0';

/** out = in·(1−a) + colour·a, as an feColorMatrix. */
export function veilMatrix([r, g, b], a) {
  const k = (1 - a).toFixed(3);
  const c = (v) => ((v / 255) * a).toFixed(4);
  return `${k} 0 0 0 ${c(r)}  0 ${k} 0 0 ${c(g)}  0 0 ${k} 0 ${c(b)}  0 0 0 1 0`;
}

/** Scale a map's R and/or G around neutral by `amp` (an feFuncR/G pair). */
function ampNode(parent, inName, result, channels) {
  const ct = svg('feComponentTransfer', { in: inName, result }, parent);
  const funcs = {};
  for (const c of channels) funcs[c] = svg(`feFunc${c}`, { type: 'linear', slope: 1, intercept: 0 }, ct);
  return funcs;
}
const setAmp = (funcs, amp) => {
  for (const fn of Object.values(funcs)) {
    fn.setAttribute('slope', amp.toFixed(4));
    fn.setAttribute('intercept', (MID * (1 - amp)).toFixed(4));
  }
};
/** a + b around neutral: the two displacements add up. */
const addMaps = (parent, a, b, result) => svg('feComposite', {
  in: a, in2: b, operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: (-MID).toFixed(5), result,
}, parent);

/**
 * The filter. Map = whole-surface lens (stretched X and Y ramps) + the rim's
 * normal map, each scaled to its share of the displacement. Then one
 * displacement per colour channel (the fringe), and a cross-fade from the
 * blur to that clear, bent backdrop.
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
  const merge = svg('feMerge', { result: 'rim0' }, f);
  svg('feMergeNode', { in: 'flat' }, merge);
  for (const name of Object.keys(tiles)) svg('feMergeNode', { in: `t-${name}` }, merge);
  const amp = { rim: ampNode(f, 'rim0', 'rim', ['R', 'G']) };
  const ramps = {
    x: svg('feImage', { href: images.ramps.x, preserveAspectRatio: 'none', x: 0, y: 0, result: 'rx0' }, f),
    y: svg('feImage', { href: images.ramps.y, preserveAspectRatio: 'none', x: 0, y: 0, result: 'ry0' }, f),
  };
  amp.x = ampNode(f, 'rx0', 'rx', ['R']);
  amp.y = ampNode(f, 'ry0', 'ry', ['G']);
  addMaps(f, 'rx', 'ry', 'lens');
  addMaps(f, 'lens', 'rim', 'map');
  const disp = {};
  for (const c of ['R', 'G', 'B']) {
    disp[c] = svg('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: 0, xChannelSelector: 'R', yChannelSelector: 'G', result: `d${c}` }, f);
    svg('feColorMatrix', { in: `d${c}`, type: 'matrix', values: CHANNEL[c], result: `c${c}` }, f);
  }
  svg('feBlend', { in: 'cR', in2: 'cG', mode: 'screen', result: 'cRG' }, f);
  svg('feBlend', { in: 'cRG', in2: 'cB', mode: 'screen', result: 'bent' }, f);
  // A veil of the page colour over the clear image, so the title and buttons
  // stay readable over a busy page (the blur did that at rest).
  const veil = svg('feColorMatrix', { in: 'bent', type: 'matrix', values: VEIL_NONE, result: 'clear' }, f);
  const blur = svg('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: 0, edgeMode: 'duplicate', result: 'soft' }, f);
  const fade = svg('feComposite', { in: 'clear', in2: 'soft', operator: 'arithmetic', k1: 0, k2: 0, k3: 1, k4: 0 }, f);
  return { filter: f, tiles, ramps, amp, disp, blur, fade, veil };
}

/**
 * Make `el` liquid glass. The blur and the veil (how much of the page colour
 * covers the clear lens) come from CSS: .lg-probe in glass.css.
 *   bezel        width of the curved edge (px)
 *   bend         how far the edge pulls the backdrop in (px at full strength)
 *   magnify      the lens across the whole surface (0.06 = about 6% larger)
 *   fringe       colour fringe where the bend is strongest (px either way)
 *   isVisible    () => boolean; no filter while it's hidden
 *   watch        elements whose class changes show or hide it (default: el)
 */
export function attachLiquidGlass(el, opts = {}) {
  if (!el || el._liquidGlass) return el?._liquidGlass || null;
  const o = { bezel: 16, bend: 17, magnify: 0.06, fringe: 2.5, isVisible: () => true, watch: [el], ...opts };
  const id = `lg-${++nextId}`;
  const refract = canRefract();
  let parts = null;      // filter nodes, when refracting
  let images = null;
  let on = false;
  let strength = 0;      // 0 at rest … 1 fully refracting
  let target = 0;
  let raf = 0;
  let lastFrame = 0;
  let size = { w: 0, h: 0 };
  let reach = 0;         // px: the furthest any channel of the map moves a sample
  let blurPx = 0;        // the at-rest blur, which the filter fades out of
  let ro = null;
  let mo = null;
  let built = false;     // shape drawn and filter set up (needs a size)
  let shapeRadius = -1;

  /** The corner radius, at most half the shorter side (a pill's 999px is half its height). */
  const sized = () => el.offsetWidth > 0 && el.offsetHeight > 0;
  const radiusOf = () => Math.min(
    Math.max(0, Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0)),
    Math.floor(Math.min(el.offsetWidth, el.offsetHeight) / 2),
  );
  /** The theme's blur and veil, from CSS (.lg-probe in glass.css). */
  const probeTheme = () => {
    const probe = document.createElement('span');
    probe.className = 'lg-probe';
    el.appendChild(probe);
    const cs = getComputedStyle(probe);
    const px = parseFloat(cs.width); // layout px: unaffected by an opening scale()
    const rgb = (cs.color.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const a = parseFloat(cs.opacity);
    probe.remove();
    return {
      blur: Number.isFinite(px) ? px : 0,
      veil: rgb.length === 3 && a > 0 && a < 1 ? veilMatrix(rgb, a) : VEIL_NONE,
    };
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
    for (const node of Object.values(parts.ramps)) {
      node.setAttribute('width', w);
      node.setAttribute('height', h);
    }
    // Px each part moves a sample at most; the map holds them as shares of
    // the largest total, so 8 bits go as far as they can.
    let lensX = o.magnify * w / 2;
    let lensY = o.magnify * h / 2;
    const bend = Math.min(o.bend, MAX_REACH / 2);
    const lensMax = Math.max(lensX, lensY);
    if (lensMax + bend > MAX_REACH) { // a wide surface: magnify a little less
      const k = (MAX_REACH - bend) / lensMax;
      lensX *= k;
      lensY *= k;
    }
    reach = Math.max(1, Math.max(lensX, lensY) + bend);
    setAmp(parts.amp.x, lensX / reach);
    setAmp(parts.amp.y, lensY / reach);
    setAmp(parts.amp.rim, bend / reach);
    paintStrength();
  }

  function paintStrength() {
    if (!parts) return;
    const s = strength;
    const a = Math.min(0.3, o.fringe / reach); // the fringe grows with the bend
    const scale = 2 * reach * s;               // map 0..255 → ±reach px
    parts.disp.R.setAttribute('scale', (scale * (1 - a)).toFixed(2));
    parts.disp.G.setAttribute('scale', scale.toFixed(2));
    parts.disp.B.setAttribute('scale', (scale * (1 + a)).toFixed(2));
    // Blur → clear as it ramps up (and back as it ramps down).
    parts.fade.setAttribute('k2', s.toFixed(3));
    parts.fade.setAttribute('k3', (1 - s).toFixed(3));
    parts.blur.setAttribute('stdDeviation', (s >= 1 ? 0 : blurPx).toFixed(2)); // fully clear: no blur to pay for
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
      const theme = probeTheme();
      blurPx = theme.blur;
      parts.veil.setAttribute('values', theme.veil);
      paintStrength(); // starts exactly at the at-rest blur
      el.classList.add('lg-live');
    }
    if (!raf && strength !== target) {
      lastFrame = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }

  /** Refract while it's showing; fade back to the blur and drop the filter while it's hidden. */
  function refresh() {
    if (!on || !parts) return;
    const want = o.isVisible() ? 1 : 0;
    if (want !== target || (want && !el.classList.contains('lg-live'))) rampTo(want);
  }

  const onResize = () => {
    if (!on) return;
    if (!built) { build(); return; }
    if (sized() && radiusOf() !== shapeRadius) { unbuild(); build(); return; } // a pill changed height
    layout();
    refresh();
  };
  // Its own show/hide transitions (not a progress bar inside).
  const onOwnTransition = (e) => { if (e.target === el) refresh(); };

  function enable() {
    if (on) return;
    on = true;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(onResize);
      ro.observe(el);
    }
    build();
  }

  /** Draw the shape and set up the filter, once it has a size. */
  function build() {
    if (built || !sized()) return;
    built = true;
    const radius = shapeRadius = radiusOf();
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
      if (typeof MutationObserver === 'function') {
        mo = new MutationObserver(refresh);
        for (const w of o.watch) if (w) mo.observe(w, { attributes: true, attributeFilter: ['class'] });
      }
      el.addEventListener('transitionrun', onOwnTransition);
      el.addEventListener('transitionend', onOwnTransition);
      refresh();
    }
  }

  function unbuild() {
    if (!built) return;
    built = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    strength = 0;
    target = 0;
    mo?.disconnect();
    mo = null;
    el.removeEventListener('transitionrun', onOwnTransition);
    el.removeEventListener('transitionend', onOwnTransition);
    parts?.filter.remove();
    parts = null;
    el.classList.remove('lg-on', 'lg-live');
    for (const p of ['--lg-rim', '--lg-rim-slice', '--lg-rim-width', '--lg-bezel', '--lg-url']) el.style.removeProperty(p);
  }

  function disable() {
    if (!on) return;
    on = false;
    ro?.disconnect();
    ro = null;
    unbuild();
  }

  const sync = () => (glassWanted() ? enable() : disable());
  const handle = {
    el, refresh, sync, enable, disable,
    get live() { return el.classList.contains('lg-live'); },
    get strength() { return strength; },
    get refracts() { return !!parts; },
    detach() { disable(); instances.delete(handle); delete el._liquidGlass; },
  };
  el._liquidGlass = handle;
  instances.add(handle);
  ensureGlobalListeners();
  sync();
  return handle;
}

// ---------------------------------------------------------------------------
// Settings that concern every surface
// ---------------------------------------------------------------------------

let globalsBound = false;
function ensureGlobalListeners() {
  if (globalsBound || typeof window === 'undefined') return;
  globalsBound = true;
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
