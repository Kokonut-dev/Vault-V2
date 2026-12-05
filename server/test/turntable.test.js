/**
 * Now Playing turntable (easter egg): spin the cover like a record.
 *   - the record maths (1.8 s per turn, the ±π seam, resting upright),
 *   - the worklet really plays the music backwards when the record turns
 *     backwards, at the speed (and pitch) of the hand, and the motor brings
 *     it back to speed after letting go,
 *   - the player hands the record over and back without the play button
 *     flickering, and any control takes it back,
 *   - the gesture: a tap stays a tap, a clockwise turn moves forward by
 *     1.8 s per turn, anticlockwise moves back.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const DOCS = path.join(__dirname, '..', '..', 'docs');
const mod = (rel) => import(pathToFileURL(path.join(DOCS, 'js', rel)).href);

// ---------------------------------------------------------------- the maths

test('record maths: one turn is 1.8 s, the seam is a small step, it rests upright', async () => {
  const m = await mod('utils/turntableMath.js');
  assert.ok(Math.abs(m.SECONDS_PER_TURN - 1.8) < 1e-9, '33⅓ rpm');
  assert.ok(Math.abs(m.radiansToSeconds(Math.PI * 2) - 1.8) < 1e-9);
  assert.ok(Math.abs(m.radiansToSeconds(-Math.PI) + 0.9) < 1e-9, 'half a turn back = 0.9 s back');
  // Clockwise on screen (y down) is a growing angle.
  assert.ok(m.angleAround(0, 10, 0, 0) > m.angleAround(10, 0, 0, 0));
  // Crossing ±π: a small step either way, never a whole turn.
  assert.ok(Math.abs(m.angleDelta(Math.PI - 0.1, -Math.PI + 0.1) - 0.2) < 1e-9);
  assert.ok(Math.abs(m.angleDelta(-Math.PI + 0.1, Math.PI - 0.1) + 0.2) < 1e-9);
  assert.equal(m.clampTime(-3, 100), 0);
  assert.equal(m.clampTime(130, 100), 100);
  assert.equal(m.restingAngle(370, 1), 720, 'keeps turning forward to upright');
  assert.equal(m.restingAngle(370, -1), 360, 'backwards: the upright behind it');
  assert.equal(m.restingAngle(-10, -1), -360);
  // Motor: from a 4× flick towards 1×, it slows and travels further than 1×.
  const later = m.motorAfter(4, 1, 0.5, 2);
  assert.ok(later.rate > 1 && later.rate < 1.5);
  assert.ok(later.travelled > 2);
  assert.ok(m.smoothRate(0, 2, 0.016) > 0 && m.smoothRate(0, 2, 0.016) < 2, 'smoothed, not jumpy');
});

// ---------------------------------------------------------------- the worklet

function loadWorklet(sampleRate = 48000) {
  const sandbox = { sampleRate, currentTime: 0, Math, Float32Array, Number };
  const posted = [];
  sandbox.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: (m) => posted.push(m), onmessage: null }; } };
  sandbox.registerProcessor = (name, cls) => { sandbox.registered = { name, cls }; };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(DOCS, 'js', 'worklets', 'turntable-processor.js'), 'utf8'), sandbox);
  assert.equal(sandbox.registered.name, 'vault-turntable');
  const node = new sandbox.registered.cls();
  const send = (m) => node.port.onmessage({ data: m });
  // Render `seconds` of audio; `each(t)` runs before every 128-frame block
  // (the main thread's messages).
  const render = (seconds, each) => {
    const frames = Math.round(seconds * sampleRate / 128) * 128;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    for (let off = 0; off < frames; off += 128) {
      each?.(sandbox.currentTime);
      const l = new Float32Array(128), r = new Float32Array(128);
      node.process([], [[l, r]]);
      left.set(l, off); right.set(r, off);
      sandbox.currentTime += 128 / sampleRate;
    }
    return { left, right };
  };
  return { node, send, render, posted, sandbox, sampleRate };
}

/** A 440 Hz tone that gets steadily louder: forwards it swells, backwards it fades. */
function swellingTone(seconds, sampleRate) {
  const n = seconds * sampleRate;
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / sampleRate) * (i / n);
  return ch;
}
const rms = (a, from, to) => { let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i]; return Math.sqrt(s / (to - from)); };
const crossings = (a, from, to) => { let c = 0; for (let i = from + 1; i < to; i++) if ((a[i - 1] < 0) !== (a[i] < 0)) c += 1; return c; };

/** The hand turning the record at `rate` from `start` (messages every ~16 ms, like pointer events). */
function hand(w, start, rate, { from = 0 } = {}) {
  let next = 0;
  let first = true;
  return (t) => {
    if (t < next) return;
    next = t + 0.016;
    w.send({ type: 'hand', pos: start + rate * t, vel: rate, at: t, ...(first ? { reset: true, from } : {}) });
    first = false;
  };
}

test('turning the record backwards plays the music backwards', () => {
  const w = loadWorklet();
  const ch = swellingTone(4, w.sampleRate);
  w.send({ type: 'load', channels: [ch, ch] });
  const out = w.render(2, hand(w, 3.5, -1)).left; // from 3.5 s, backwards at normal speed
  const sr = w.sampleRate;
  const early = rms(out, 0.1 * sr, 0.3 * sr);
  const late = rms(out, 1.6 * sr, 1.8 * sr);
  assert.ok(early > 0.3, `audible (${early})`);
  assert.ok(late < early * 0.7, `a swell played backwards fades (${early.toFixed(3)} → ${late.toFixed(3)})`);
  // Same pitch as forwards at 1×: 440 Hz ≈ 880 zero crossings a second.
  const hz = crossings(out, 0.5 * sr, 1.5 * sr) / 2;
  assert.ok(Math.abs(hz - 440) < 15, `${hz} Hz`);
  assert.ok(Math.abs(w.node.pos / sr - 1.5) < 0.05, `the head went back 2 s (${w.node.pos / sr})`);

  // And forwards it swells, as recorded.
  const f = loadWorklet();
  f.send({ type: 'load', channels: [ch, ch] });
  const fwd = f.render(2, hand(f, 0.5, 1)).left;
  assert.ok(rms(fwd, 1.6 * sr, 1.8 * sr) > rms(fwd, 0.1 * sr, 0.3 * sr) * 1.4);
});

test('the speed of the hand is the speed and pitch of the music; a still record is silent', () => {
  const w = loadWorklet();
  const sr = w.sampleRate;
  const ch = swellingTone(8, sr).map((v, i, a) => v / (i / a.length || 1)); // steady tone
  w.send({ type: 'load', channels: [ch] });
  const fast = w.render(1, hand(w, 1, 2)).left;
  const hz = crossings(fast, 0.3 * sr, 0.9 * sr) / 2 / 0.6;
  assert.ok(Math.abs(hz - 880) < 30, `2× forward is an octave up (${hz.toFixed(0)} Hz)`);

  const back = loadWorklet();
  back.send({ type: 'load', channels: [ch] });
  const rev = back.render(1, hand(back, 6, -0.5)).left;
  const revHz = crossings(rev, 0.3 * sr, 0.9 * sr) / 2 / 0.6;
  assert.ok(Math.abs(revHz - 220) < 15, `half speed backwards is an octave down (${revHz.toFixed(0)} Hz)`);

  // Held still: the record stops under the finger, and stops sounding.
  const still = loadWorklet();
  still.send({ type: 'load', channels: [ch] });
  const held = still.render(0.6, hand(still, 2, 0, { from: 1 })).left;
  assert.ok(rms(held, 0.4 * sr, 0.6 * sr) < 0.01, 'silent while held');
  assert.ok(Math.abs(still.node.pos / sr - 2) < 0.02, 'barely moved after the catch');
});

test('letting go: the motor brings it to speed (or to a stop) and says so', () => {
  const w = loadWorklet();
  const sr = w.sampleRate;
  const ch = swellingTone(10, sr);
  w.send({ type: 'load', channels: [ch, ch] });
  w.render(0.2, hand(w, 3, -3)); // a quick backwards flick…
  w.send({ type: 'motor', rate: 1 }); // …and let go on a playing deck
  w.render(2);
  const settled = w.posted.find(m => m.type === 'settled');
  assert.ok(settled, 'reports when it is at speed');
  assert.ok(Math.abs(settled.rate - 1) < 0.01);
  assert.ok(Math.abs(w.node.vel - 1) < 0.01, 'playing at 1×');
  assert.ok(w.posted.some(m => m.type === 'pos'), 'reports its position');

  // Hand-over: re-sync to where the player picked up, fade out, go idle.
  w.send({ type: 'jump', pos: 4 });
  w.send({ type: 'fade', seconds: 0.04 });
  const tail = w.render(0.2).left;
  assert.ok(w.posted.some(m => m.type === 'faded'));
  assert.equal(w.node.mode, 'idle');
  assert.ok(rms(tail, 0.1 * sr, 0.2 * sr) === 0, 'silent after the fade');

  // A paused deck: a flick slows to a stop.
  const p = loadWorklet();
  p.send({ type: 'load', channels: [ch, ch] });
  p.render(0.2, hand(p, 3, 4));
  p.send({ type: 'motor', rate: 0 });
  p.render(3);
  assert.ok(p.posted.some(m => m.type === 'settled'));
  assert.ok(Math.abs(p.node.vel) < 0.05);
  assert.ok(p.posted.find(m => m.type === 'settled').at < 3.2 - 1.2, 'a stopped deck brakes within ~2 s');
  assert.ok(p.node.pos / sr > 3.8 + 1, `the flick carried it on (${(p.node.pos / sr).toFixed(2)} s)`);
});

test('the record stops at either end instead of reading past the track', () => {
  const w = loadWorklet();
  const sr = w.sampleRate;
  const ch = swellingTone(1, sr);
  w.send({ type: 'load', channels: [ch] });
  const out = w.render(1, hand(w, 0.3, -2)).left;
  assert.equal(w.node.pos, 0);
  assert.ok(out.every(Number.isFinite));
});

// ---------------------------------------------------------------- the browser

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="now-playing" class="now-playing active"><div class="now-playing-art" id="now-playing-art"><img id="now-playing-img" alt=""></div></div>
</body></html>`, { url: 'https://kokonut-dev.github.io/Vault-V2/', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.CustomEvent = dom.window.CustomEvent;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
window.matchMedia = globalThis.matchMedia;
let rafQueue = [];
globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
globalThis.cancelAnimationFrame = () => {};
window.VAULT_CONFIG = { apiBaseUrl: 'https://kokonut-dev.github.io', basePath: '/Vault-V2' };
localStorage.setItem('vault_token', 'test-token');
globalThis.fetch = async () => new Response('{}', { status: 404 });

/** A media element that plays, pauses and seeks (events included). */
class FakeAudio extends dom.window.EventTarget {
  constructor() { super(); this.paused = true; this.currentTime = 0; this.duration = 200; this.volume = 1; this.muted = false; this.src = ''; this.playbackRate = 1; }
  get currentSrc() { return this.src; }
  setAttribute(k, v) { this[k] = v; }
  getAttribute(k) { return this[k] || null; }
  removeAttribute(k) { if (k === 'src') this.src = ''; }
  load() {}
  play() { if (this.paused) { this.paused = false; this.dispatchEvent(new dom.window.Event('play')); } return Promise.resolve(); }
  pause() { if (!this.paused) { this.paused = true; this.dispatchEvent(new dom.window.Event('pause')); } }
}
globalThis.Audio = FakeAudio;

const tick = () => new Promise(r => setTimeout(r, 0));

test('the player hands the record over and back: the play button never flickers, the clock follows', async () => {
  const { store } = await mod('store.js');
  const { initAudioPlayer, playItem } = await mod('components/audioPlayer.js');
  initAudioPlayer();
  const item = { id: 'song-1', type: 'music', title: 'Song', duration: 200, path: '/music/Song.mp3', filename: 'Song.mp3' };
  await playItem(item);
  const audio = window.VAULT_AUDIO.getElement();
  assert.ok(audio && !audio.paused, 'playing');
  audio.currentTime = 42;

  const source = window.VAULT_AUDIO.scratchSource();
  assert.equal(source.decodable, true, 'a library file from this server can be decoded');
  assert.match(source.src, /\/api\/media\/stream\/song-1\?token=/);

  const playing = [];
  store.subscribe('isPlaying', (v) => playing.push(v));
  const times = [];
  window.addEventListener('vault:timeupdate', (e) => times.push(e.detail.currentTime));

  let cancelled = 0;
  const session = window.VAULT_AUDIO.beginScratch({ onCancel: () => { cancelled += 1; } });
  assert.equal(session.time, 42);
  assert.equal(session.wasPlaying, true);
  assert.ok(audio.paused, 'the element pauses under the record');
  await tick();
  assert.equal(window.VAULT_AUDIO.beginScratch(), null, 'one hand at a time');

  window.VAULT_AUDIO.scratchPosition(39.5);
  assert.equal(times.at(-1), 39.5, 'the clock follows the record');
  assert.equal(window.VAULT_AUDIO.currentTime(), 39.5, 'so do lyrics (activeMedia reads currentTime)');

  let audibleAt = null;
  await window.VAULT_AUDIO.endScratch({ pos: 40, play: true, onAudible: (t) => { audibleAt = t; } });
  assert.equal(audio.currentTime, 40, 'picks up where the record is');
  assert.ok(!audio.paused, 'playing again');
  assert.equal(audio.muted, false, 'unmuted once it is heard');
  assert.equal(audibleAt, 40);
  assert.ok(!playing.includes(false), `the play button never showed "paused" (${playing})`);
  assert.equal(cancelled, 0);

  // Paused before the spin: it stays paused at the new spot.
  audio.pause();
  await tick();
  const s2 = window.VAULT_AUDIO.beginScratch({});
  assert.equal(s2.wasPlaying, false);
  await window.VAULT_AUDIO.endScratch({ pos: 10, play: false });
  assert.ok(audio.paused);
  assert.equal(audio.currentTime, 10);

  // Any control takes the record back first: here play/pause mid-spin.
  audio.play();
  window.VAULT_AUDIO.beginScratch({ onCancel: () => { cancelled += 1; } });
  window.VAULT_AUDIO.scratchPosition(77);
  window.dispatchEvent(new CustomEvent('vault:player-action', { detail: { action: 'playPause' } }));
  await tick();
  assert.equal(cancelled, 1, 'the turntable let go');
  assert.equal(audio.currentTime, 77, 'from where the record was');
  assert.equal(window.VAULT_AUDIO.currentTime(), 77);
});

test('the gesture: a tap is a tap; clockwise moves forward 1.8 s a turn, anticlockwise moves back', async () => {
  const art = document.getElementById('now-playing-art');
  art.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400 });
  art.setPointerCapture = () => {};
  art.releasePointerCapture = () => {};
  const calls = [];
  let pos = 30;
  window.VAULT_AUDIO = {
    // No Web Audio here: the turntable still moves the playhead (heard on release).
    scratchHost: () => null,
    scratchSource: () => ({ src: 'https://kokonut-dev.github.io/api/media/stream/x', duration: 200, decodable: true }),
    beginScratch: (o) => { calls.push(['begin']); return { src: 'x', duration: 200, decodable: true, wasPlaying: true, time: pos, onCancel: o.onCancel }; },
    scratchPosition: (p) => { pos = p; },
    endScratch: async (o) => { calls.push(['end', o]); pos = o.pos; },
  };
  const { attachTurntable } = await mod('components/turntable.js');
  attachTurntable(art);
  assert.ok(art.querySelector('.np-record'), 'grooves overlay');
  assert.equal(art.querySelector('img').draggable, false);

  let t = 1000;
  const fire = (type, x, y, buttons = 1) => {
    const e = new dom.window.MouseEvent(type, { clientX: x, clientY: y, button: 0, buttons, bubbles: true, cancelable: true });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    Object.defineProperty(e, 'isPrimary', { value: true });
    Object.defineProperty(e, 'pointerType', { value: 'mouse' });
    Object.defineProperty(e, 'timeStamp', { value: (t += 16) });
    art.dispatchEvent(e);
  };
  const flush = () => { const q = rafQueue; rafQueue = []; q.forEach(fn => fn()); };
  // Around the centre (200, 200) at radius 150, starting at 3 o'clock.
  const at = (deg) => [200 + 150 * Math.cos(deg * Math.PI / 180), 200 + 150 * Math.sin(deg * Math.PI / 180)];

  // A tap: no spin.
  fire('pointerdown', ...at(0));
  fire('pointerup', ...at(0), 0);
  assert.equal(calls.length, 0, 'a tap does not grab the record');

  // One full turn clockwise.
  fire('pointerdown', ...at(0));
  for (let d = 10; d <= 360; d += 10) fire('pointermove', ...at(d));
  assert.ok(art.classList.contains('is-record') && art.classList.contains('is-scratching'), 'it became a record');
  flush();
  assert.ok(Math.abs(pos - 31.8) < 0.01, `forward 1.8 s (${pos})`);
  assert.match(art.style.getPropertyValue('--np-spin'), /^360(\.00)?deg$/);
  fire('pointerup', ...at(360), 0);
  await tick();
  const end = calls.find(c => c[0] === 'end');
  assert.ok(end, 'handed back on release');
  assert.ok(Math.abs(end[1].pos - 31.8) < 0.01);
  assert.equal(end[1].play, true, 'it was playing, so it plays on');
  assert.ok(!art.classList.contains('is-scratching'));

  // Half a turn anticlockwise from 9 o'clock (through the ±180° seam).
  calls.length = 0;
  pos = 30;
  fire('pointerdown', ...at(180));
  for (let d = 170; d >= 0; d -= 10) fire('pointermove', ...at(d));
  flush();
  assert.ok(Math.abs(pos - 29.1) < 0.01, `back 0.9 s (${pos})`);
  fire('pointerup', ...at(0), 0);
  await tick();
  assert.ok(Math.abs(calls.find(c => c[0] === 'end')[1].pos - 29.1) < 0.01);
});

test('wired into Now Playing: loaded on first touch, styled as a picture disc', () => {
  const mini = fs.readFileSync(path.join(DOCS, 'js', 'components', 'miniPlayer.js'), 'utf8');
  assert.match(mini, /import\('\.\/turntable\.js'\)/, 'lazy: costs nothing until the cover is touched');
  const css = fs.readFileSync(path.join(DOCS, 'css', 'player.css'), 'utf8');
  assert.match(css, /\.now-playing-art\s*\{[^}]*touch-action:\s*none/);
  assert.match(css, /\.now-playing-art\.is-record\s*\{\s*border-radius:\s*50%/);
  assert.ok(fs.readFileSync(path.join(DOCS, 'css', 'vault.css'), 'utf8').includes('np-record'), 'vault.css rebuilt');
});

test('a mouse press on the cover is a grab, never a picture drag (PC: grab before the code loaded)', () => {
  // The browser's own image drag fires dragstart → pointercancel, so the
  // record never engaged when the cover was pressed before turntable.js arrived.
  const html = fs.readFileSync(path.join(DOCS, 'index.html'), 'utf8');
  const img = new JSDOM(html).window.document.getElementById('now-playing-img');
  assert.equal(img.draggable, false, 'the cover image is not draggable');
  const css = fs.readFileSync(path.join(DOCS, 'css', 'player.css'), 'utf8');
  assert.match(css, /\.now-playing-art img\s*\{[^}]*-webkit-user-drag:\s*none/);
  const mini = fs.readFileSync(path.join(DOCS, 'js', 'components', 'miniPlayer.js'), 'utf8');
  assert.match(mini, /addEventListener\('dragstart',\s*\(e\)\s*=>\s*e\.preventDefault\(\)\)/, 'dragstart is refused');
  assert.match(mini, /e\.button === 0 && e\.cancelable\) e\.preventDefault\(\)/, 'the first press is claimed before the code loads');
  assert.match(mini, /nowPlaying\.classList\.contains\('active'\)\) wakeTurntable/, 'loads as Now Playing opens');
});
