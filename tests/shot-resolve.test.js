// The shot resolve's colour filter (tools/shot/pixels.js cubicWeights, KB-SHOT-RESOLVE1): Catmull-Rom (Keys 1981) from
// the supersampled canvas to the shot's size. A box (area) filter shared a canvas pixel between two output pixels at a
// step that is not a whole number and none at a whole one, so its sharpness and its lone-pixel speckle jumped with the
// supersample: on the treeline stills a 2x step gave twice the speckle of 1.5x. Plain data: no browser and no GPU.
import test from 'node:test';
import assert from 'node:assert/strict';
import { blueNoise, cubicWeights, linearToSrgb, resolveFrame, srgbToLinear } from '../tools/shot/pixels.js';

const noise = blueNoise(64);
const STEPS = [1.5, 2, 3];

/** The frame resolved from a one-sample canvas of `w` x `h` output pixels at `step`, `value(x, y)` in output pixels. */
function canvas(w, h, step, value) {
  const W = Math.round(w * step),
    H = Math.round(h * step),
    sum = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      sum.fill(value((x + 0.5) / step, (y + 0.5) / step), (y * W + x) * 3, (y * W + x) * 3 + 3);
  const precise = new Float32Array(w * h * 3),
    rgba = resolveFrame({
      sum,
      width: W,
      height: H,
      count: 1,
      outWidth: w,
      outHeight: h,
      noise,
      noiseSize: 64,
      precise,
    });
  return { rgba, precise };
}

/** Pixels per million at least 24 luma levels above or below all eight neighbours (headless `speckle`'s count). */
function speckle(rgba, w, h) {
  const y = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) y[i] = 0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2];
  let n = 0;
  for (let r = 1; r < h - 1; r++)
    for (let x = 1; x < w - 1; x++) {
      let lo = Infinity,
        hi = -Infinity;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          if (dx || dy) {
            const v = y[(r + dy) * w + x + dx];
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
          }
      const v = y[r * w + x];
      if (v >= hi + 24 || v <= lo - 24) n++;
    }
  return (n / ((w - 2) * (h - 2))) * 1e6;
}

test('cubicWeights: the identity at the same size, weights summed in order exactly 1 at every step', () => {
  const same = cubicWeights(9, 9);
  for (let j = 0; j < 9; j++)
    for (let k = 0; k < same.count[j]; k++)
      assert.equal(same.weights[same.offset[j] + k], same.first[j] + k === j ? 1 : 0, `pixel ${j} tap ${k}`);
  for (const [from, to] of [
    [2880, 1920],
    [3840, 1920],
    [5760, 1920],
    [1621, 1080],
    [7, 3],
  ]) {
    const w = cubicWeights(from, to);
    for (let j = 0; j < to; j++) {
      let s = 0;
      for (let k = 0; k < w.count[j]; k++) s += w.weights[w.offset[j] + k];
      assert.equal(s, 1, `${from} to ${to}, pixel ${j}`);
      assert.ok(w.first[j] >= 0 && w.first[j] + w.count[j] <= from);
    }
  }
});

test('a flat field resolves exactly at 1.5x, 2x and 3x', () => {
  for (const step of STEPS)
    for (const level of [0, 0.18, 0.5, 1]) {
      const { rgba, precise } = canvas(24, 16, step, () => level),
        same = canvas(24, 16, 1, () => level).rgba;
      for (let i = 0; i < precise.length; i++)
        assert.ok(Math.abs(precise[i] - linearToSrgb(level)) < 1e-6, `${step}x level ${level}: ${precise[i]}`);
      assert.deepEqual([...rgba], [...same], `${step}x level ${level}: the same bytes as the unresampled field`);
    }
});

test('speckle falls as the supersample rises: 1.5x, 2x, 3x, on sub-pixel highlights drawn one sample a pixel', () => {
  // Bright specks a fifth of an output pixel across, fixed in the picture (hashed cells of half an output pixel), over
  // mid grey: what a one-sample canvas makes of sub-pixel flower heads and lit blade tips.
  const hash = (x, y) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const value = (x, y) => {
    const cx = Math.floor(x * 2),
      cy = Math.floor(y * 2),
      r = hash(cx, cy);
    if (r > 0.3) return 0.12;
    const px = (cx + 0.2 + 0.6 * hash(cx + 7919, cy)) / 2,
      py = (cy + 0.2 + 0.6 * hash(cx, cy + 7919)) / 2;
    return Math.hypot(x - px, y - py) < 0.1 ? 0.9 : 0.12;
  };
  const w = 320,
    h = 200,
    ppm = STEPS.map((step) => speckle(canvas(w, h, step, value).rgba, w, h));
  for (let k = 1; k < ppm.length; k++)
    assert.ok(
      ppm[k] < ppm[k - 1],
      `speckle at ${STEPS[k]}x (${ppm[k].toFixed(0)}) under ${STEPS[k - 1]}x (${ppm[k - 1].toFixed(0)})`,
    );
});

test('a slanted edge keeps its in-band sharpness and folds back almost nothing (ISO 12233 MTF)', () => {
  // A 5 degree edge, 0.1 to 0.9 linear, drawn one sample a canvas pixel. Its edge spread binned at a quarter pixel across
  // the edge, differentiated, Hamming-windowed and transformed (Burns, PICS 2000). The box filter measured 0.92 at 0.25
  // cycles a pixel and 0.36 at 0.75 at a 2x step; Catmull-Rom 0.93 and 0.05 to 0.10 at 1.5x, 2x and 3x.
  const w = 96,
    h = 96,
    slope = Math.tan((5 * Math.PI) / 180),
    across = Math.cos(Math.atan(slope)),
    bins = 4,
    n = 40 * bins;
  for (const step of STEPS) {
    const { precise } = canvas(w, h, step, (x, y) => (x - w / 2 - slope * (y - h / 2) > 0 ? 0.9 : 0.1)),
      esf = new Float64Array(n),
      count = new Float64Array(n);
    for (let y = 8; y < h - 8; y++)
      for (let x = 8; x < w - 8; x++) {
        const b = Math.floor(((x + 0.5 - w / 2 - slope * (y + 0.5 - h / 2)) * across + 20) * bins);
        if (b >= 0 && b < n) {
          esf[b] += srgbToLinear(precise[(y * w + x) * 3]);
          count[b]++;
        }
      }
    for (let b = 0; b < n; b++) esf[b] /= count[b];
    const lsf = Array.from(
      { length: n - 1 },
      (_, b) => (esf[b + 1] - esf[b]) * (0.54 - 0.46 * Math.cos((2 * Math.PI * b) / (n - 2))),
    );
    const mtf = (f) => {
      let re = 0,
        im = 0;
      lsf.forEach((v, b) => {
        re += v * Math.cos((2 * Math.PI * f * b) / bins);
        im += v * Math.sin((2 * Math.PI * f * b) / bins);
      });
      return Math.hypot(re, im);
    };
    const inBand = mtf(0.25) / mtf(0),
      folded = mtf(0.75) / mtf(0);
    assert.ok(inBand >= 0.92, `${step}x: MTF at 0.25 cycles ${inBand.toFixed(3)}`);
    assert.ok(folded <= 0.1, `${step}x: MTF at 0.75 cycles ${folded.toFixed(3)}`);
  }
});
