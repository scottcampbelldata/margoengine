// KB-SHOT-SUBVEL1: the shot tool took a probe velocity's own camera step out with reprojectionMotion between the
// engine's float32 view-projections. 1.6 km from the origin their translations round differently for each eye, so a
// still surface 3 m away moved a fraction of a pixel over a 0.26 ms step, pixels once scaled to a frame (128 times at
// 64 sub-frames). relativeViewProjections moves both matrices to the first eye, with one projection translation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { relativeViewProjections, reprojectionMotion } from '../dist/look.js';
import { Camera } from '../../core/dist/camera.js';

const width = 64,
  height = 36;
const camera = (position, direction) => {
  const c = new Camera({
    fov: 45,
    near: 0.1,
    far: 5000,
    position,
    target: position.map((x, i) => x + direction[i] * 400),
  });
  c.update(width / height, true);
  return c;
};
// The same camera's matrix in float64 (core's look-at and WebGPU perspective, before it rounds to float32).
const exact = (c) => {
  const p = c.position,
    unit = (v) => v.map((x) => x / Math.hypot(...v));
  const z = unit(p.map((x, i) => x - c.target[i])),
    x = unit([z[2], 0, -z[0]]),
    y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]],
    dot = (a) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
  const view = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x), -dot(y), -dot(z), 1];
  const g = 1 / Math.tan((c.fov * Math.PI) / 360),
    d = c.near - c.far,
    projection = [g / (width / height), 0, 0, 0, 0, g, 0, 0, 0, 0, -c.near / d, -1, 0, 0, (-c.far * c.near) / d, 0];
  const m = new Float64Array(16);
  for (let col = 0; col < 4; col++)
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) m[col * 4 + r] += projection[k * 4 + r] * view[col * 4 + k];
  for (let i = 0; i < 16; i++) assert.equal(Math.fround(m[i]), c.matrix[i]);
  return m;
};

test('relativeViewProjections: a short camera step far from the origin reprojects a still surface 3 m away exactly', () => {
  const direction = [0.993, 0.012, -0.119],
    before = [-1560, 1180, 55],
    step = 0.5 / 30 / 64,
    now = before.map((x, i) => x + direction[i] * 6 * step),
    scale = 1 / 30 / step;
  const a = camera(now, direction),
    b = camera(before, direction);
  // A wall 3 m ahead, every pixel's NDC depth in the exact current matrix.
  const m = exact(a),
    depth = new Float32Array(width * height);
  const plane = 3 / (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]);
  const ahead = now.map((x, i) => x + direction[i] * plane);
  const c = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) c[r] = m[r] * ahead[0] + m[4 + r] * ahead[1] + m[8 + r] * ahead[2] + m[12 + r];
  depth.fill(c[2] / c[3]);
  const truth = reprojectionMotion(depth, exact(a), exact(b), width, height).data;
  const world = reprojectionMotion(depth, a.matrix, b.matrix, width, height).data;
  const pair = relativeViewProjections(a.matrix, a.position, b.matrix, b.position);
  const relative = reprojectionMotion(depth, pair.viewProjection, pair.nextViewProjection, width, height).data;
  let worst = 0,
    worstWorld = 0;
  for (let i = 0; i < truth.length; i++) {
    worst = Math.max(worst, Math.abs(relative[i] - truth[i]) * scale * (1920 / width));
    worstWorld = Math.max(worstWorld, Math.abs(world[i] - truth[i]) * scale * (1920 / width));
  }
  // At 1,920 px wide and scaled to a frame: the float32 matrices' error (the bug) and the relative pair's.
  assert.ok(worstWorld > 0.2, `world error ${worstWorld} px`);
  assert.ok(worst < 0.01, `relative error ${worst} px`);
});

test('relativeViewProjections: refuses matrices or eyes of the wrong size', () => {
  const m = new Float32Array(16).fill(1);
  assert.throws(() => relativeViewProjections(m, [0, 0], m, [0, 0, 0]), RangeError);
  assert.throws(() => relativeViewProjections(m.subarray(0, 15), [0, 0, 0], m, [0, 0, 0]), RangeError);
  assert.throws(() => relativeViewProjections(m, [0, NaN, 0], m, [0, 0, 0]), RangeError);
});
