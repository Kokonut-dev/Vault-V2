/**
 * Record maths for the Now Playing turntable (components/turntable.js).
 *
 * The cover behaves like a record on a 33⅓ rpm deck: one full turn is
 * 1.8 seconds of music, clockwise plays forward, anticlockwise plays it
 * backwards. The speed you turn it at is the playback speed (and pitch).
 */

/** Seconds of music per full turn at 33⅓ rpm (60 / 33.333…). */
export const SECONDS_PER_TURN = 60 / (100 / 3);
const TAU = Math.PI * 2;

/** Angle of a point around a centre, in radians. Screen y points down, so
 *  the angle grows clockwise — the way a record turns. */
export function angleAround(x, y, cx, cy) {
  return Math.atan2(y - cy, x - cx);
}

/** Smallest signed difference between two angles: crossing the ±π seam is a
 *  small step, not a whole turn backwards. */
export function angleDelta(from, to) {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
}

export const radiansToSeconds = (radians) => (radians / TAU) * SECONDS_PER_TURN;
export const secondsToRadians = (seconds) => (seconds / SECONDS_PER_TURN) * TAU;
export const secondsToDegrees = (seconds) => (seconds / SECONDS_PER_TURN) * 360;

/**
 * Follow the hand's speed (seconds of music per second) without reacting to
 * every jittery pointer event: an exponential average with a time constant
 * of `tau` seconds, independent of the event rate.
 */
export function smoothRate(previous, instant, dt, tau = 0.03) {
  if (!(dt > 0)) return previous;
  const k = 1 - Math.exp(-dt / tau);
  return previous + (instant - previous) * k;
}

/** Keep a playhead inside the track. */
export function clampTime(seconds, duration) {
  if (!(duration > 0)) return Math.max(0, seconds);
  return Math.min(Math.max(0, seconds), duration);
}

/**
 * Where the cover comes to rest when the record hands back to the player: a
 * whole number of turns, so it lands upright. It keeps turning the way it
 * was going (never snaps back against its spin).
 */
export function restingAngle(degrees, direction = 1) {
  const turns = degrees / 360;
  const whole = direction < 0 ? Math.floor(turns) : Math.ceil(turns);
  return whole * 360;
}

/**
 * The motor after you let go (same model as the worklet): the speed moves
 * towards `target` (1 when the track was playing, 0 when paused) with time
 * constant `tau`. Returns the speed and how far the record turned (seconds of
 * music) after `t` seconds.
 */
export function motorAfter(rate0, target, tau, t) {
  const e = Math.exp(-t / tau);
  return {
    rate: target + (rate0 - target) * e,
    travelled: target * t + (rate0 - target) * tau * (1 - e),
  };
}
