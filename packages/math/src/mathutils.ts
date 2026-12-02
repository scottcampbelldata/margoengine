/** Multiply degrees by this to get radians (π / 180). */
export const DEG2RAD = Math.PI / 180;
/** Multiply radians by this to get degrees (180 / π). */
export const RAD2DEG = 180 / Math.PI;

/**
 * `value` limited to [min, max] (expects min <= max; NaN `value` returns NaN). With no bounds, 0 to 1: a one-argument
 * clamp that dropped bounds it was given drew the wrong shot in a film (KB-FILM-SHOT2AIM1), so one helper does both.
 */
export const clamp = (value: number, min = 0, max = 1): number => Math.max(min, Math.min(max, value));
/** Linear interpolation: `a` at t = 0, `b` at t = 1; `t` outside 0..1 extrapolates. */
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Where `value` sits between `a` and `b` (0 at a, 1 at b). Returns 0 when a === b. */
export const inverseLerp = (a: number, b: number, value: number): number => (a === b ? 0 : (value - a) / (b - a));
/** Maps `x` from the range [a1, a2] to [b1, b2] linearly (no clamping; a1 === a2 divides by zero). */
export const mapLinear = (x: number, a1: number, a2: number, b1: number, b2: number): number =>
  b1 + ((x - a1) * (b2 - b1)) / (a2 - a1);
/** Frame-rate independent exponential approach of `x` toward `y`; `lambda` is the rate per second, `dt` in seconds. */
export const damp = (x: number, y: number, lambda: number, dt: number): number =>
  lerp(x, y, 1 - Math.exp(-lambda * dt));
/**
 * Hermite smoothstep of `x` between `min` and `max`: 0 at or below min, 1 at or above max, `3t² - 2t³` between
 * (value first; WGSL's and `@margoengine/shader`'s take the edges first).
 */
export const smoothstep = (x: number, min: number, max: number): number => {
  if (x <= min) return 0;
  if (x >= max) return 1;
  x = (x - min) / (max - min);
  return x * x * (3 - 2 * x);
};
/** Like {@link smoothstep} with zero first and second derivatives at both edges: `6t⁵ - 15t⁴ + 10t³`. */
export const smootherstep = (x: number, min: number, max: number): number => {
  if (x <= min) return 0;
  if (x >= max) return 1;
  x = (x - min) / (max - min);
  return x * x * x * (x * (x * 6 - 15) + 10);
};
/** Degrees to radians. */
export const degToRad = (degrees: number): number => degrees * DEG2RAD;
/** Radians to degrees. */
export const radToDeg = (radians: number): number => radians * RAD2DEG;
/** Modulo that is always non-negative for a positive `m`. */
export const euclideanModulo = (n: number, m: number): number => ((n % m) + m) % m;
/** True for a positive integer power of two (1, 2, 4, ...). */
export const isPowerOfTwo = (value: number): boolean =>
  Number.isInteger(value) && value > 0 && 2 ** Math.round(Math.log2(value)) === value;
// Math.log2 rounds (log2(2^50 + 1) is exactly 50), so each result is checked against `value` and moved one step.
/** Smallest power of two >= `value` (expects value > 0; 0 gives 0, negative gives NaN). */
export const ceilPowerOfTwo = (value: number): number => {
  let p = 2 ** Math.ceil(Math.log2(value));
  if (p < value) p *= 2;
  else if (p / 2 >= value) p /= 2;
  return p;
};
/** Largest power of two <= `value` (expects value > 0; 0 gives 0, negative gives NaN). */
export const floorPowerOfTwo = (value: number): number => {
  let p = 2 ** Math.floor(Math.log2(value));
  if (p > value) p /= 2;
  else if (p * 2 <= value) p *= 2;
  return p;
};

// One mulberry32 output (Tommy Ettinger, 2017, public domain) from a state already advanced by its Weyl increment:
// two multiply-xorshift rounds, then the unsigned 32-bit result over 2^32, so values lie in [0, 1).
const mulberry32 = (state: number): number => {
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
// The mulberry32 Weyl increment.
const WEYL = 0x6d2b79f5;

/**
 * Independent generator: same seed, same sequence; floats in [0, 1). mulberry32. The seed is taken as a 32-bit
 * integer (`seed | 0`), so 1.7 acts as 1 and NaN as 0. Each call returns a new, independent stream.
 */
export function createRandom(seed = 0): () => number {
  let state = seed | 0;
  return () => mulberry32((state = (state + WEYL) | 0));
}
/**
 * 32-bit linear congruential generator with the Numerical Recipes constants (Press et al., Numerical Recipes in C,
 * 2nd ed., §7.1): `state = (1664525 * state + 1013904223) mod 2^32`, then `state / 2^32`. Floats in [0, 1). Cheaper
 * and lower quality than {@link createRandom}; its sequences never change. The seed wraps to 32 bits (`seed >>> 0`).
 */
export const createLcgRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
};
// Shared stream of seededRandom. Before any seed it starts from 0x9e3779b9 (2^32 / golden ratio, a common
// "arbitrary but well mixed" 32-bit constant); our own choice.
let sharedState = 0x9e3779b9 | 0;
/**
 * Next value of one shared mulberry32 stream in [0, 1). Passing `seed` restarts the stream from it (as
 * `createRandom(seed)`), and this call already returns the stream's first value.
 */
export function seededRandom(seed?: number): number {
  if (seed !== undefined) sharedState = seed | 0;
  return mulberry32((sharedState = (sharedState + WEYL) | 0));
}
/** Float in [low, high) from `random` (default `Math.random`; pass `createRandom(seed)` for a repeatable stream). */
export const randFloat = (low: number, high: number, random: () => number = Math.random): number =>
  low + random() * (high - low);
/** Integer in [low, high], both inclusive. */
export const randInt = (low: number, high: number, random: () => number = Math.random): number =>
  low + Math.floor(random() * (high - low + 1));
/** Float in (-range / 2, range / 2] from `random` (default `Math.random`). */
export const randFloatSpread = (range: number, random: () => number = Math.random): number => range * (0.5 - random());
