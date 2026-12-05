/**
 * The record under the stylus (AudioWorklet, loaded by components/turntable.js).
 *
 * Holds the decoded track and a read head that can move at any speed in
 * either direction, so turning the cover backwards really plays the music
 * backwards, slowed down or sped up with the pitch, like vinyl.
 *
 * Modes (set from the main thread over `port`):
 *   hand   the finger is on the record. The main thread sends where the hand
 *          has put the record (seconds) and how fast it's moving; the head
 *          follows smoothly, extrapolating between pointer events.
 *   motor  the hand let go: the speed eases towards the motor's speed
 *          (1 = playing, 0 = stopped) — a flick keeps spinning for a moment.
 *   idle   silent.
 *
 * Reports back: `pos` (~40×/s), `settled` once the motor has the record at
 * speed, `faded` after a fade-out finished.
 */
/* global AudioWorkletProcessor, registerProcessor, sampleRate, currentTime */

const MAX_RATE = 16;            // fastest the head moves (× normal speed)
const EXTRAPOLATE = 0.05;       // s: how far to project the hand between events
const HAND_SMOOTH = 0.006;      // s: how quickly the head picks up the hand's speed
const HAND_CATCH_UP = 0.025;    // s: how firmly it corrects towards the hand's position
const MOTOR_UP = 0.2;           // s: motor bringing a held record up to speed
const MOTOR_DOWN = 0.4;         // s: a flick slowing back down to speed
const BRAKE = 0.3;              // s: a stopped deck braking
const AT_SPEED = 0.01;          // close enough to the motor's speed to hand over (17 cents)
const STOPPED = 0.03;           // close enough to still (and nearly silent: see level)
const JUMP_XFADE = 0.012;       // s: crossfade when the head is re-synced
const REPORT_EVERY = 1024;      // frames between position reports

class TurntableProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.channels = null;
    this.length = 0;
    this.mode = 'idle';
    this.pos = 0;          // read head, frames
    this.vel = 0;          // frames per frame = playback speed
    this.handPos = 0;      // frames
    this.handVel = 0;
    this.handAt = 0;       // context time of the hand sample
    this.motorRate = 1;
    this.settled = false;
    this.level = 0;        // speed-dependent loudness (a still record is silent)
    this.gain = 1;         // fade-out
    this.fadeStep = 0;
    this.oldPos = 0;       // previous head during a re-sync crossfade
    this.xfade = 0;        // remaining crossfade, 1 → 0
    this.sinceReport = 0;
    this.lp = [[0, 0, 0, 0], [0, 0, 0, 0]]; // x1 x2 y1 y2 per channel
    this.dc = [[0, 0], [0, 0]];             // x1 y1 per channel
    this.handA = 1 - Math.exp(-1 / (HAND_SMOOTH * sampleRate));
    this.catchUp = 1 / (HAND_CATCH_UP * sampleRate);
    this.dcR = 1 - (2 * Math.PI * 20) / sampleRate;
    this.port.onmessage = (event) => this.onMessage(event.data || {});
  }

  onMessage(m) {
    switch (m.type) {
      case 'load':
        this.channels = m.channels;
        this.length = m.channels[0].length;
        break;
      case 'unload':
        this.channels = null;
        this.length = 0;
        this.mode = 'idle';
        break;
      case 'hand': {
        const pos = m.pos * sampleRate;
        if (this.mode === 'idle' || m.reset) {
          this.pos = pos;
          this.vel = Number(m.from) || 0; // the speed the record had when caught
          this.level = Math.min(1, Math.abs(this.vel) * 5);
          this.gain = 1;
          this.fadeStep = 0;
          this.xfade = 0;
        }
        this.mode = 'hand';
        this.handPos = pos;
        this.handVel = Number(m.vel) || 0;
        this.handAt = Number(m.at) || currentTime;
        break;
      }
      case 'motor':
        this.mode = 'motor';
        this.motorRate = Number(m.rate) || 0;
        this.settled = false;
        break;
      case 'jump': // re-sync the head (to where the player picked up)
        this.oldPos = this.pos;
        this.pos = m.pos * sampleRate;
        this.xfade = 1;
        break;
      case 'fade':
        this.fadeStep = 1 / Math.max(1, (Number(m.seconds) || 0.03) * sampleRate);
        break;
      case 'stop':
        this.mode = 'idle';
        break;
      default:
    }
  }

  /** 4-point Hermite interpolation of channel `c` at fractional frame `p`. */
  read(c, p) {
    const i = Math.floor(p);
    if (i < 1 || i >= this.length - 2) {
      return i >= 0 && i < this.length ? c[i] : 0;
    }
    const t = p - i;
    const xm1 = c[i - 1], x0 = c[i], x1 = c[i + 1], x2 = c[i + 2];
    const a = (3 * (x0 - x1) - xm1 + x2) * 0.5;
    const b = 2 * x1 + xm1 - (5 * x0 + x2) * 0.5;
    const d = (x1 - xm1) * 0.5;
    return ((a * t + b) * t + d) * t + x0;
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const left = out[0];
    const right = out[1] || null;
    const n = left.length;
    if (this.mode === 'idle' || !this.channels) {
      left.fill(0);
      if (right) right.fill(0);
      return true;
    }

    // Faster than normal, the music's top end folds back as noise: low-pass
    // it at the speeded-up Nyquist, like the stylus can't track it anyway.
    const speed = Math.max(1, Math.abs(this.vel));
    const fc = Math.max(250, Math.min(0.45 * sampleRate, (0.45 * sampleRate) / speed));
    const w = (2 * Math.PI * fc) / sampleRate;
    const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    const b0 = ((1 - cos) / 2) / a0, b1 = (1 - cos) / a0, b2 = b0;
    const a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;

    const towards = this.mode === 'motor' && Math.abs(this.motorRate) > Math.abs(this.vel) && Math.sign(this.vel || this.motorRate) === Math.sign(this.motorRate);
    const tau = towards ? MOTOR_UP : (this.motorRate === 0 ? BRAKE : MOTOR_DOWN);
    const motorA = 1 - Math.exp(-1 / (tau * sampleRate));
    const xfadeStep = 1 / (JUMP_XFADE * sampleRate);
    const c0 = this.channels[0];
    const c1 = this.channels[1] || c0;
    const end = this.length;

    for (let i = 0; i < n; i++) {
      if (this.mode === 'hand') {
        let dt = currentTime + i / sampleRate - this.handAt;
        if (dt < 0) dt = 0; else if (dt > EXTRAPOLATE) dt = EXTRAPOLATE;
        const target = this.handPos + this.handVel * dt * sampleRate;
        const want = this.handVel + (target - this.pos) * this.catchUp;
        this.vel += (want - this.vel) * this.handA;
      } else {
        this.vel += (this.motorRate - this.vel) * motorA;
      }
      if (this.vel > MAX_RATE) this.vel = MAX_RATE; else if (this.vel < -MAX_RATE) this.vel = -MAX_RATE;
      this.pos += this.vel;
      if (this.pos < 0) { this.pos = 0; if (this.vel < 0) this.vel = 0; }
      else if (this.pos > end) { this.pos = end; if (this.vel > 0) this.vel = 0; }

      let l = this.read(c0, this.pos);
      let r = c1 === c0 ? l : this.read(c1, this.pos);
      if (this.xfade > 0) {
        this.oldPos += this.vel;
        const k = this.xfade;
        l = l * (1 - k) + this.read(c0, this.oldPos) * k;
        r = r * (1 - k) + (c1 === c0 ? this.read(c0, this.oldPos) : this.read(c1, this.oldPos)) * k;
        this.xfade = Math.max(0, this.xfade - xfadeStep);
      }

      // A barely moving record is quiet; a still one is silent.
      const levelTarget = Math.min(1, Math.abs(this.vel) * 5);
      this.level += (levelTarget - this.level) * 0.002;
      if (this.fadeStep) this.gain = Math.max(0, this.gain - this.fadeStep);
      const g = this.level * this.gain;

      // low-pass, then DC blocker (no thump when the record stops on a sample)
      const fl = this.lp[0], fr = this.lp[1];
      const yl = b0 * l + b1 * fl[0] + b2 * fl[1] - a1 * fl[2] - a2 * fl[3];
      fl[1] = fl[0]; fl[0] = l; fl[3] = fl[2]; fl[2] = yl;
      const yr = b0 * r + b1 * fr[0] + b2 * fr[1] - a1 * fr[2] - a2 * fr[3];
      fr[1] = fr[0]; fr[0] = r; fr[3] = fr[2]; fr[2] = yr;
      const dl = this.dc[0], dr = this.dc[1];
      const ol = yl - dl[0] + this.dcR * dl[1]; dl[0] = yl; dl[1] = ol;
      const or = yr - dr[0] + this.dcR * dr[1]; dr[0] = yr; dr[1] = or;

      left[i] = ol * g;
      if (right) right[i] = or * g;
    }

    const at = currentTime + n / sampleRate;
    if (this.mode === 'motor' && !this.settled
      && Math.abs(this.vel - this.motorRate) < (this.motorRate === 0 ? STOPPED : AT_SPEED)) {
      this.settled = true;
      this.port.postMessage({ type: 'settled', pos: this.pos / sampleRate, rate: this.vel, at });
    }
    this.sinceReport += n;
    if (this.sinceReport >= REPORT_EVERY) {
      this.sinceReport = 0;
      this.port.postMessage({ type: 'pos', pos: this.pos / sampleRate, rate: this.vel, at });
    }
    if (this.fadeStep && this.gain === 0) {
      this.fadeStep = 0;
      this.mode = 'idle';
      this.port.postMessage({ type: 'faded', pos: this.pos / sampleRate, at });
    }
    return true;
  }
}

registerProcessor('vault-turntable', TurntableProcessor);
