/**
 * Now Playing turntable — an easter egg: grab the cover and spin it like a
 * record.
 *
 * Drag around the cover and it becomes a disc under your hand. Clockwise
 * plays forward, anticlockwise plays the music backwards, and how far and
 * how fast you turn it is how far and how fast the music moves (one turn is
 * 1.8 s of music, the speed of a 33⅓ rpm record), pitch included. Hold it
 * still and it's silent. Let go and the motor brings it back up to speed (or
 * to a stop when the track was paused); a flick keeps spinning for a moment.
 *
 * A media element can't play backwards, so while the record is in your hand
 * the player's element pauses (audioPlayer.js: beginScratch) and the decoded
 * track plays from an AudioWorklet (worklets/turntable-processor.js) through
 * the same EQ/normaliser graph. Once the motor has the record at speed, the
 * element picks up from the exact spot and the worklet fades out
 * (endScratch). The track is downloaded and decoded on the first press, so
 * nothing extra is fetched unless someone actually grabs the record. Where it
 * can't be decoded (a converted stream, a podcast on another host, an old
 * browser), spinning still moves the playhead; it just isn't heard until you
 * let go.
 */
import { store } from '../store.js';
import {
  angleAround, angleDelta, radiansToSeconds, secondsToDegrees,
  smoothRate, clampTime, restingAngle,
} from '../utils/turntableMath.js';

const ENGAGE_PX = 6;              // movement before a press becomes a spin (a tap stays a tap)
const SPINDLE = 0.12;             // near the centre the angle is meaningless: ignore it
const STILL_AFTER = 0.035;        // s without movement: the hand is holding the record still
const HANDOVER_LEAD = 0.06;       // s: the element takes a moment to start
const MAX_DECODE_SECONDS = 20 * 60;
const MAX_DECODE_BYTES = 160 * 1024 * 1024;
const PLAYING_DEG_PER_S = secondsToDegrees(1);
const WORKLET_URL = new URL('../worklets/turntable-processor.js', import.meta.url);

const audioApi = () => window.VAULT_AUDIO || null;
const outputLevel = () => (store.get('isMuted') ? 0 : Math.min(1, Math.max(0, Number(store.get('volume') ?? 0.8) || 0)));

// ---------------------------------------------------------------------------
// Engine: the worklet and the decoded track
// ---------------------------------------------------------------------------

let engine = null;   // { ctx, node, gain, ok, ready }
let track = null;    // { key, ok, controller, promise }
let report = { pos: 0, rate: 0, at: 0 }; // last position the worklet reported
let onReport = () => {};

function ensureEngine() {
  const host = audioApi()?.scratchHost?.();
  const ctx = host?.context;
  if (!ctx || !ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return null;
  if (engine && engine.ctx === ctx) return engine;
  const e = { ctx, node: null, gain: null, ok: false, level: -1 };
  // iPhone: Web Audio obeys the silent switch unless the page plays as
  // media, and the paused element no longer makes it one.
  try { if (navigator.audioSession && navigator.audioSession.type === 'auto') navigator.audioSession.type = 'playback'; } catch {}
  e.ready = ctx.audioWorklet.addModule(WORKLET_URL.href).then(() => {
    e.node = new AudioWorkletNode(ctx, 'vault-turntable', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
    });
    e.gain = ctx.createGain();
    e.gain.gain.value = 0;
    e.node.connect(e.gain);
    e.gain.connect(host.input);
    e.node.port.onmessage = (event) => {
      const m = event.data || {};
      if (m.type === 'pos' || m.type === 'settled' || m.type === 'faded') {
        report = { pos: m.pos, rate: m.type === 'faded' ? 0 : m.rate, at: m.at };
      }
      onReport(m);
    };
    e.ok = true;
    return e;
  }).catch((err) => {
    console.warn('[Turntable] Web Audio worklet unavailable:', err?.message || err);
    return null;
  });
  engine = e;
  return e;
}

function post(message, transfer) {
  if (engine?.ok) engine.node.port.postMessage(message, transfer || []);
}

/** Download and decode the playing track into the worklet (once per track). */
function loadTrack(source) {
  if (!source) return null;
  if (track && track.key === source.src) return track;
  unloadTrack();
  const t = { key: source.src, ok: false, controller: new AbortController() };
  track = t;
  t.promise = (async () => {
    if (!source.decodable || source.duration > MAX_DECODE_SECONDS) return false;
    const e = ensureEngine();
    if (!e || !(await e.ready) || track !== t) return false;
    const res = await fetch(source.src, { signal: t.controller.signal });
    if (!res.ok) return false;
    if ((Number(res.headers.get('content-length')) || 0) > MAX_DECODE_BYTES) {
      t.controller.abort();
      return false;
    }
    const bytes = await res.arrayBuffer();
    if (track !== t) return false;
    const decoded = await e.ctx.decodeAudioData(bytes);
    if (track !== t) return false;
    const channels = [];
    for (let c = 0; c < Math.min(2, decoded.numberOfChannels); c++) channels.push(decoded.getChannelData(c).slice());
    post({ type: 'load', channels }, channels.map(ch => ch.buffer));
    t.ok = true;
    return true;
  })().catch((err) => {
    if (err?.name !== 'AbortError') console.warn('[Turntable] Could not decode this track:', err?.message || err);
    return false;
  });
  return t;
}

function unloadTrack() {
  if (!track) return;
  try { track.controller.abort(); } catch {}
  track = null;
  post({ type: 'unload' });
}

function engineLive() {
  return Boolean(track?.ok && engine?.ok && engine.ctx.state === 'running');
}

/** Where the record is right now, from the worklet's last report. */
function workletPos(duration) {
  const now = engine?.ctx?.currentTime ?? report.at;
  return clampTime(report.pos + report.rate * Math.max(0, now - report.at), duration);
}

/** The player's volume and mute apply to the record too. */
function syncLevel(now = false) {
  if (!engine?.ok) return;
  const level = outputLevel();
  if (level === engine.level) return;
  engine.level = level;
  const param = engine.gain.gain;
  if (now) {
    param.cancelScheduledValues(engine.ctx.currentTime);
    param.setValueAtTime(level, engine.ctx.currentTime);
  } else {
    param.setTargetAtTime(level, engine.ctx.currentTime, 0.015);
  }
}

// ---------------------------------------------------------------------------
// The record under the hand
// ---------------------------------------------------------------------------

export function attachTurntable(art, firstDown = null) {
  if (!art || art.dataset.turntable) return;
  art.dataset.turntable = 'on';
  const img = art.querySelector('img');
  if (img) img.draggable = false;
  if (!art.querySelector('.np-record')) { // index.html has one (Settings → Album covers uses it too)
    const grooves = document.createElement('div');
    grooves.className = 'np-record';
    grooves.setAttribute('aria-hidden', 'true');
    art.appendChild(grooves);
  }

  // idle → pending (pressed) → hand (spinning) → motor (let go) → handing → idle
  let state = 'idle';
  let session = null;      // from beginScratch
  let live = false;        // the worklet is what you hear
  let pointerId = null;
  let startX = 0, startY = 0, cx = 0, cy = 0, radius = 1;
  let lastAngle = 0;
  let rotation = 0;        // degrees the disc has turned
  let handPos = 0;         // where the hand has put the record (s)
  let handRate = 0;        // how fast it's moving it (× normal speed)
  let lastMoveAt = 0;      // s (performance clock)
  let releasePos = 0, releaseRotation = 0, lastDirection = 1;
  let raf = 0;
  let settleTimer = 0;

  const paint = () => art.style.setProperty('--np-spin', `${rotation.toFixed(2)}deg`);
  const nowS = () => performance.now() / 1000;

  function sendHand(extra = {}) {
    if (!live) return;
    post({ type: 'hand', pos: handPos, vel: handRate, at: engine.ctx.currentTime, ...extra });
  }

  function goLive(from) {
    live = true;
    report = { pos: handPos, rate: from, at: engine.ctx.currentTime };
    syncLevel(true);
    sendHand({ reset: true, from });
  }

  function onDown(e) {
    if (e.button !== 0 || !e.isPrimary || state === 'handing') return;
    if (!document.getElementById('now-playing')?.classList.contains('active')) return;
    const source = audioApi()?.scratchSource?.();
    if (!source && state !== 'motor') return;
    if (e.cancelable) e.preventDefault(); // no image drag, no text selection
    pointerId = e.pointerId;
    try { art.setPointerCapture(pointerId); } catch { /* already released */ }
    const rect = art.getBoundingClientRect();
    cx = rect.left + rect.width / 2;
    cy = rect.top + rect.height / 2;
    radius = Math.max(1, Math.min(rect.width, rect.height) / 2);
    startX = e.clientX;
    startY = e.clientY;
    lastAngle = angleAround(e.clientX, e.clientY, cx, cy);
    if (state === 'motor') { grab(e.timeStamp); return; } // caught a spinning record
    loadTrack(source); // start fetching now: by the time the drag engages it may be ready
    state = 'pending';
  }

  function grab(timeStamp) {
    if (state === 'motor') {
      // Still turning from the last spin: the hand catches it mid-spin.
      handPos = workletPos(session.duration);
      handRate = live ? report.rate : 0;
    } else {
      clearTimeout(settleTimer);
      art.classList.remove('is-settling');
      session = audioApi()?.beginScratch?.({ onCancel: drop });
      if (!session) { reset(); return; }
      handPos = session.time;
      handRate = 0;
      rotation %= 360;
      paint();
      live = false;
      loadTrack(session);
      if (engineLive()) {
        goLive(session.wasPlaying ? 1 : 0); // a playing record brakes under the finger
      } else if (track) {
        const mine = session;
        track.promise.then((ok) => {
          // Ready mid-spin: from here on you hear it.
          if (ok && session === mine && state === 'hand' && !live && engineLive()) goLive(0);
        });
      }
    }
    state = 'hand';
    lastMoveAt = (timeStamp || performance.now()) / 1000;
    art.classList.add('is-record', 'is-scratching');
    startLoop();
  }

  function moveTo(x, y, timeStamp) {
    const a = angleAround(x, y, cx, cy);
    if (Math.hypot(x - cx, y - cy) < radius * SPINDLE) { lastAngle = a; return; }
    const turned = angleDelta(lastAngle, a);
    lastAngle = a;
    const next = clampTime(handPos + radiansToSeconds(turned), session.duration);
    const moved = next - handPos; // the record can't turn past either end
    const t = timeStamp / 1000;
    const dt = t - lastMoveAt;
    if (dt > 0) handRate = smoothRate(dt > STILL_AFTER ? 0 : handRate, moved / dt, dt);
    if (moved) lastDirection = Math.sign(moved);
    handPos = next;
    rotation += secondsToDegrees(moved);
    lastMoveAt = t;
    sendHand();
  }

  function onMove(e) {
    if (e.pointerId !== pointerId) return;
    if (!(e.buttons & 1) && e.pointerType === 'mouse') { onUp(e); return; } // missed the release
    if (state === 'pending') {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < ENGAGE_PX) return;
      grab(e.timeStamp);
      if (state !== 'hand') return;
    }
    if (state !== 'hand') return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ev of (events.length ? events : [e])) moveTo(ev.clientX, ev.clientY, ev.timeStamp || e.timeStamp);
    paint();
  }

  function onUp(e) {
    if (e && e.pointerId !== pointerId) return;
    try { if (pointerId != null) art.releasePointerCapture(pointerId); } catch {}
    pointerId = null;
    if (state === 'pending') { state = 'idle'; return; } // a plain tap
    if (state !== 'hand') return;
    art.classList.remove('is-scratching');
    if (nowS() - lastMoveAt > STILL_AFTER) handRate = 0; // held still, then let go
    if (live) {
      // Let go: the flick keeps it turning, the motor takes over.
      sendHand();
      post({ type: 'motor', rate: session.wasPlaying ? 1 : 0 });
      releasePos = handPos;
      releaseRotation = rotation;
      state = 'motor';
    } else {
      handOver(handPos);
    }
  }

  onReport = (m) => {
    if (state !== 'motor' || !session) return;
    if (m.type === 'settled') { handOver(m.pos + m.rate * Math.max(0, engine.ctx.currentTime - m.at)); return; }
    // Ran off the end while the motor was pulling it forward.
    if (m.type === 'pos' && session.wasPlaying && m.pos >= session.duration - 0.05) handOver(session.duration);
  };

  function handOver(pos) {
    if (!session || state === 'handing') return;
    const mine = session;
    state = 'handing';
    const play = mine.wasPlaying;
    const at = clampTime(pos + (play && live ? HANDOVER_LEAD : 0), Math.max(0, mine.duration - 0.05));
    audioApi().scratchPosition(at);
    audioApi().endScratch({
      pos: at,
      play,
      onAudible: (time) => {
        // The player is heard from `time`: line the record up with it, then
        // let it go quiet underneath.
        if (!live) return;
        if (Number.isFinite(time)) post({ type: 'jump', pos: time });
        post({ type: 'fade', seconds: 0.04 });
      },
    }).finally(() => {
      if (session !== mine) return;
      if (live && !play) post({ type: 'fade', seconds: 0.02 });
      finish(play);
    });
  }

  /** The player took the record back (a control, another track). */
  function drop() {
    if (live) post({ type: 'fade', seconds: 0.015 });
    try { if (pointerId != null) art.releasePointerCapture(pointerId); } catch {}
    pointerId = null;
    finish(false);
  }

  /** Back to the cover: turn on to an upright angle, then square up. */
  function finish(spinning) {
    session = null;
    live = false;
    state = 'idle';
    stopLoop();
    art.classList.remove('is-scratching');
    const target = restingAngle(rotation, spinning ? 1 : lastDirection);
    const degrees = Math.abs(target - rotation);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const ms = reduce || degrees < 0.5 ? 0
      : Math.round(Math.min(1100, Math.max(260, spinning ? (degrees / PLAYING_DEG_PER_S) * 1600 : 380)));
    art.style.setProperty('--np-settle', `${ms}ms`);
    if (ms) art.classList.add('is-settling');
    rotation = target;
    paint();
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      art.classList.remove('is-settling', 'is-record');
      rotation = 0;
      paint();
    }, ms);
  }

  function reset() {
    state = 'idle';
    try { if (pointerId != null) art.releasePointerCapture(pointerId); } catch {}
    pointerId = null;
  }

  function frame() {
    raf = requestAnimationFrame(frame);
    if (!session) return;
    let shown = handPos;
    if (state === 'hand') {
      if (handRate !== 0 && nowS() - lastMoveAt > STILL_AFTER) {
        handRate = 0; // the hand stopped: so does the record
        sendHand();
      }
      if (live) shown = workletPos(session.duration);
    } else if (state === 'motor' || state === 'handing') {
      if (live) {
        shown = workletPos(session.duration);
        if (state === 'motor') {
          rotation = releaseRotation + secondsToDegrees(shown - releasePos);
          paint();
        }
      }
    }
    if (state !== 'handing') audioApi()?.scratchPosition?.(shown);
    syncLevel();
  }

  function startLoop() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  art.addEventListener('pointerdown', onDown);
  art.addEventListener('pointermove', onMove);
  art.addEventListener('pointerup', onUp);
  art.addEventListener('pointercancel', onUp);
  art.addEventListener('lostpointercapture', (e) => { if (e.pointerId === pointerId) onUp(e); });
  art.addEventListener('dragstart', (e) => e.preventDefault());
  // A spin is not a click on whatever is under the cover.
  art.addEventListener('click', (e) => { if (art.classList.contains('is-record')) e.stopPropagation(); }, true);

  // A different track: free the old one's decoded audio.
  window.addEventListener('vault:track-changed', () => {
    const source = audioApi()?.scratchSource?.();
    if (track && (!source || source.src !== track.key)) unloadTrack();
  });

  if (firstDown) onDown(firstDown);
}
