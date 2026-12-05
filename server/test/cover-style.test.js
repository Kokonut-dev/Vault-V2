/**
 * Settings → Appearance → Album covers: Square / Record / Spinning record.
 *   - the platter spins up when the music starts and runs down when it
 *     pauses, at 33⅓ rpm, whatever the frame rate,
 *   - the choice is remembered on this device and shown as html[data-cover-style],
 *   - both covers turn together; the hand on the record (turntable.js) holds
 *     the platter; reduced motion keeps it still,
 *   - the markup, styles and settings control are wired up.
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
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.CustomEvent = dom.window.CustomEvent;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.MutationObserver = dom.window.MutationObserver;
// Node 20 has no global navigator (store.js reads it); newer Nodes do.
if (typeof globalThis.navigator === 'undefined') globalThis.navigator = dom.window.navigator;
let frames = [];
globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
globalThis.cancelAnimationFrame = () => { frames = []; };
let reduceMotion = false;
globalThis.matchMedia = (q) => ({ matches: /reduce/.test(q) && reduceMotion, addEventListener() {} });

const mod = (rel) => import(pathToFileURL(path.join(DOCS, 'js', rel)).href);

test('the platter: up to 33⅓ rpm in about a second, runs down after a pause, lands exactly', async () => {
  const { rampSpeed } = await mod('utils/coverStyle.js');
  let s = 0;
  for (let i = 0; i < 6; i++) s = rampSpeed(s, true, 1 / 60); // 0.1 s
  assert.ok(s > 0.2 && s < 0.35, `starting up: ${s}`);
  for (let i = 0; i < 120; i++) s = rampSpeed(s, true, 1 / 60);
  assert.equal(s, 1, 'at speed after ~2 s, exactly 1');
  const after = rampSpeed(1, false, 0.6);
  assert.ok(after > 0.3 && after < 0.45, 'runs down rather than stopping dead');
  assert.equal(rampSpeed(after, false, 5), 0, 'and comes to rest, exactly 0');
  // The same wall time gives the same speed whether frames are fast or slow.
  let fast = 0; for (let i = 0; i < 30; i++) fast = rampSpeed(fast, true, 0.01);
  const slow = rampSpeed(0, true, 0.3);
  assert.ok(Math.abs(fast - slow) < 1e-9, 'frame-rate independent');
});

test('the choice is remembered and shown on <html>; unknown values fall back to Square', async () => {
  const { store } = await mod('store.js');
  const cs = await mod('utils/coverStyle.js');
  assert.equal(cs.normaliseCoverStyle('vinyl'), 'cover');
  assert.equal(cs.spinAllowed('spinning', 'full'), true);
  assert.equal(cs.spinAllowed('spinning', 'reduced'), false);
  assert.equal(cs.spinAllowed('record', 'full'), false);

  cs.initCoverStyle([]);
  assert.equal(document.documentElement.dataset.coverStyle, undefined, 'square by default');
  cs.setCoverStyle('record');
  assert.equal(localStorage.getItem('vault_cover_style'), 'record');
  assert.equal(document.documentElement.dataset.coverStyle, 'record');
  cs.setCoverStyle('nonsense');
  assert.equal(store.get('coverStyle'), 'cover');
  assert.equal(document.documentElement.dataset.coverStyle, undefined);
  cs._resetCoverStyle();
});

test('spinning: both covers turn as one, the hand holds the platter, reduced motion stops it', async () => {
  const { store } = await mod('store.js');
  const cs = await mod('utils/coverStyle.js');
  const { applyMotionAttribute } = await mod('utils/pageTransition.js');
  // A stand-in for Web Animations: enough to see rate, play/pause and time.
  const made = [];
  const fakeAnimate = function () {
    const a = {
      playState: 'running', playbackRate: 1, currentTime: 0, cancelled: false,
      pause() { this.playState = 'paused'; }, play() { this.playState = 'running'; }, cancel() { this.cancelled = true; },
    };
    made.push(a);
    return a;
  };
  const pair = () => {
    const box = document.createElement('div');
    const img = document.createElement('img');
    img.animate = fakeAnimate;
    box.append(img);
    document.body.append(box);
    return { box, img };
  };
  const np = pair();
  const mini = pair();
  const tick = (ms) => { globalThis.performance.now = () => now; now += ms; const f = frames; frames = []; f.forEach(fn => fn(now)); };
  let now = 1000;
  globalThis.performance.now = () => now;

  store.set('isPlaying', false);
  cs.setCoverStyle('spinning');
  cs.initCoverStyle([np, mini]);
  assert.equal(made.length, 2, 'one animation per cover');
  assert.ok(made.every(a => a.playState === 'paused'), 'still while nothing plays');

  store.set('isPlaying', true);
  for (let i = 0; i < 10; i++) tick(16);
  assert.ok(made.every(a => a.playState === 'running'));
  assert.ok(made[0].playbackRate > 0 && made[0].playbackRate < 1, 'spinning up');
  assert.equal(made[0].playbackRate, made[1].playbackRate, 'together');
  for (let i = 0; i < 200; i++) tick(16);
  assert.equal(made[0].playbackRate, 1, 'at 33⅓ rpm');
  assert.equal(frames.length, 0, 'no per-frame script once at speed');

  made[0].currentTime = 500;
  np.box.classList.add('is-record'); // the hand takes the record
  await new Promise(r => setTimeout(r, 0));
  assert.ok(made.every(a => a.playState === 'paused'), 'held');
  assert.equal(made[1].currentTime, 500, 'the player-bar cover lines up with it');
  np.box.classList.remove('is-record');
  await new Promise(r => setTimeout(r, 0));
  assert.ok(made.every(a => a.playState === 'running'), 'back to the motor after the hand lets go');

  store.set('isPlaying', false);
  for (let i = 0; i < 300; i++) tick(16);
  assert.ok(made.every(a => a.playState === 'paused'), 'run down and stopped on pause');

  reduceMotion = true;
  applyMotionAttribute();
  await new Promise(r => setTimeout(r, 0));
  assert.ok(made.every(a => a.cancelled), 'reduced motion: still record');
  reduceMotion = false;
  cs._resetCoverStyle();
});

test('wired in: discs in both covers, round when chosen, a setting on This device', () => {
  const html = new JSDOM(read('index.html')).window.document;
  assert.ok(html.querySelector('#now-playing-art > .np-record'), 'Now Playing disc');
  assert.ok(html.querySelector('#mini-cover > .np-record.np-record-mini'), 'player-bar disc');
  const css = read('css/player.css');
  assert.match(css, /html\[data-cover-style\] \.now-playing-art,\s*html\[data-cover-style\] \.mini-player-cover \{ border-radius: 50%; \}/);
  assert.match(css, /html\[data-cover-style\] \.np-record \{ opacity: 1; \}/);
  assert.ok(read('css/vault.css').includes('data-cover-style'), 'vault.css rebuilt');
  const device = read('js/views/settings/device.js');
  for (const v of ['cover', 'record', 'spinning']) assert.ok(device.includes(`id: '${v}'`), `option ${v}`);
  assert.match(device, /name="cover-style"/);
  assert.match(read('js/components/miniPlayer.js'), /initCoverStyle\(\[/);
  assert.match(read('js/components/turntable.js'), /if \(!art\.querySelector\('\.np-record'\)\)/, 'turntable reuses the disc');
});
