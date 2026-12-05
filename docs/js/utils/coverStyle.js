/**
 * Album covers as records (Settings → Appearance → Album covers):
 *   'cover'    square artwork, as it comes (the default)
 *   'record'   the cover is a picture disc (round, grooves, spindle) in Now
 *              Playing and in the player bar
 *   'spinning' that disc turns at 33⅓ rpm while music plays: it spins up when
 *              the music starts and runs down when you pause, like a deck
 *
 * Shown through html[data-cover-style] (absent for 'cover'). The spin is a
 * Web Animation of the CSS `rotate` property, so it runs on the compositor (no
 * per-frame script while it turns at speed) and adds to the `transform` the
 * hand puts on the Now Playing cover (components/turntable.js). While the
 * hand has the record, the platter waits. Motion set to Reduced or Off (or the
 * system's "reduce motion") keeps the record still.
 */
import { store } from '../store.js';
import { SECONDS_PER_TURN, motorAfter } from './turntableMath.js';
import { resolveMotion } from './pageTransition.js';

export const COVER_STYLES = Object.freeze(['cover', 'record', 'spinning']);
/** Platter time constants (s): quick to start, a little longer to run down. */
export const SPIN_UP_TAU = 0.35;
export const RUN_DOWN_TAU = 0.6;
const AT_SPEED = 0.004; // within this of the target counts as there

export const normaliseCoverStyle = (value) => (COVER_STYLES.includes(value) ? value : 'cover');
export const getCoverStyle = () => normaliseCoverStyle(store.get('coverStyle'));

export function setCoverStyle(style) {
  const next = normaliseCoverStyle(style);
  store.set('coverStyle', next, true);
  return next;
}

/** Whether the record turns on its own right now (style + motion setting). */
export const spinAllowed = (style = getCoverStyle(), motion = resolveMotion()) => style === 'spinning' && motion === 'full';

/**
 * The platter's speed (× 33⅓ rpm) after `dt` seconds: towards 1 while the
 * music plays, towards 0 when it's paused, landing exactly on either.
 */
export function rampSpeed(speed, playing, dt) {
  const target = playing ? 1 : 0;
  const { rate } = motorAfter(speed, target, playing ? SPIN_UP_TAU : RUN_DOWN_TAU, Math.max(0, dt));
  return Math.abs(rate - target) < AT_SPEED ? target : rate;
}

// ---------------------------------------------------------------------------
// The two covers
// ---------------------------------------------------------------------------

let covers = [];   // { box, img }
let anims = [];
let speed = 0;
let raf = 0;
let last = 0;
let started = false;

const held = () => covers.some(({ box }) => box.classList.contains('is-record'));

function paintStyle() {
  const style = getCoverStyle();
  if (style === 'cover') delete document.documentElement.dataset.coverStyle;
  else document.documentElement.dataset.coverStyle = style;
}

function ensureAnims() {
  if (anims.length) return true;
  if (!covers.length || !covers.every(({ img }) => typeof img.animate === 'function')) return false;
  anims = covers.map(({ img }) => {
    const a = img.animate([{ rotate: '0deg' }, { rotate: '360deg' }], {
      duration: SECONDS_PER_TURN * 1000,
      iterations: Infinity,
    });
    a.pause();
    return a;
  });
  return true;
}

function dropAnims() {
  anims.forEach(a => a.cancel());
  anims = [];
  speed = 0;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}

/** Put the speed (or a pause, while held or stopped) onto both covers. */
function applySpeed() {
  if (!anims.length) return;
  const t = anims[0].currentTime;
  const stopped = speed <= 0 || held();
  for (const a of anims) {
    if (a !== anims[0] && t != null) a.currentTime = t; // the two covers turn as one
    if (stopped) {
      if (a.playState !== 'paused') a.pause();
    } else {
      if (a.playbackRate !== speed) a.playbackRate = speed;
      if (a.playState !== 'running') a.play();
    }
  }
}

function frame(now) {
  raf = 0;
  const dt = Math.max(0, (now - last) / 1000); // exact for any step, so slow frames don't slow the platter
  last = now;
  const playing = !!store.get('isPlaying');
  if (!held()) speed = rampSpeed(speed, playing, dt);
  applySpeed();
  if (speed !== (playing ? 1 : 0)) raf = requestAnimationFrame(frame);
}

/** Re-read the style, motion and play state and set the platter going. */
export function syncCoverSpin() {
  if (!started) return;
  paintStyle();
  if (!spinAllowed()) { if (anims.length) dropAnims(); return; }
  if (!ensureAnims()) return;
  const target = store.get('isPlaying') ? 1 : 0;
  if (speed !== target && !raf) {
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
  applySpeed();
}

/**
 * Wire up the Now Playing cover and the player-bar cover. Pairs are
 * `{ box, img }`; missing elements are skipped.
 */
export function initCoverStyle(pairs = []) {
  covers = pairs.filter(p => p && p.box && p.img);
  started = true;
  paintStyle();
  store.subscribe('coverStyle', syncCoverSpin);
  store.subscribe('isPlaying', syncCoverSpin);
  if (typeof MutationObserver === 'function') {
    // The hand takes the record (turntable.js adds .is-record) and gives it back.
    const watch = new MutationObserver(syncCoverSpin);
    covers.forEach(({ box }) => watch.observe(box, { attributes: true, attributeFilter: ['class'] }));
    // Settings → Motion (html[data-motion], also follows the system setting).
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
  }
  syncCoverSpin();
}

export function _resetCoverStyle() {
  dropAnims();
  covers = [];
  started = false;
}
