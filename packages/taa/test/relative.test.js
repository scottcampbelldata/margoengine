// KB-SHOT-SUBVEL1: 1.6 km from the origin a still surface 3 m from a moving camera read false motion, because every
// velocity pass projected world positions with this frame's and last frame's float32 view-projections, whose
// translations round differently as the camera moves. Over a 64-sub-frame step scaled to a frame (128 times) that was
// pixels (the rail-line probe: median 3.08 px within 10 m). relativeCamera builds both matrices relative to this frame's
// eye; the shader maths is emulated here in float32, as the GPU does it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from '../../core/dist/camera.js';
import { jitterProjection } from '../src/jitter.ts';
import { relativeCamera, relativeState } from '../src/relative.ts';

const f = Math.fround;
const width = 1920,
  height = 1080;
// A float32 matrix times a float32 point, summed in float32 as a shader does.
const project = (m, p) => {
  const out = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let c = 0; c < 4; c++) s = f(s + f(f(m[c * 4 + r]) * f(p[c])));
    out[r] = s;
  }
  return out;
};
const uv = (c) => [(c[0] / c[3]) * 0.5 + 0.5, (-c[1] / c[3]) * 0.5 + 0.5];
// The same camera in float64 (the look-at and WebGPU perspective core's Camera.update rounds to float32): the true motion.
const exact = (camera) => {
  const p = camera.position,
    t = camera.target,
    unit = (v) => v.map((x) => x / Math.hypot(...v));
  const z = unit(p.map((x, i) => x - t[i])),
    x = unit([z[2], 0, -z[0]]),
    y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const dot = (a) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
  const view = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x), -dot(y), -dot(z), 1];
  const g = 1 / Math.tan((camera.fov * Math.PI) / 360),
    d = camera.near - camera.far,
    projection = [
      g / (width / height),
      0,
      0,
      0,
      0,
      g,
      0,
      0,
      0,
      0,
      -camera.near / d,
      -1,
      0,
      0,
      (-camera.far * camera.near) / d,
      0,
    ];
  const m = new Float64Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) m[c * 4 + r] += projection[k * 4 + r] * view[c * 4 + k];
  // Rounded, it is the camera's own matrix.
  for (let i = 0; i < 16; i++) assert.equal(Math.fround(m[i]), camera.matrix[i]);
  return m;
};
const exactUV = (m, p) => {
  const c = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) c[r] += m[k * 4 + r] * (k < 3 ? p[k] : 1);
  return uv(c);
};
const look = (position, direction) =>
  new Camera({ fov: 45, near: 0.1, far: 5000, position, target: position.map((x, i) => x + direction[i] * 400) });

// A camera moving 1.6 mm a step (6 m/s over a 64-sub-frame step of a 1/30 s half shutter) along the rail-line view.
function rig(subframes) {
  const step = 0.5 / 30 / subframes,
    direction = [0.993, 0.012, -0.119],
    before = [-1560, 1180, 55],
    now = before.map((x, i) => x + direction[i] * 6 * step);
  const a = look(before, direction),
    b = look(now, direction);
  a.update(width / height, true);
  b.update(width / height, true);
  return { a, b, scale: 1 / 30 / step, direction, now };
}
// Still points `distance` metres ahead, spread over the view.
function points(now, direction, distance) {
  const out = [];
  for (let k = 0; k < 200; k++) {
    const s = ((k * 0.618) % 1) - 0.5,
      t = ((k * 0.414) % 1) - 0.5;
    const d = [direction[0] - s * 0.1, direction[1] + t * 0.3 - 0.1, direction[2] + s * 0.7],
      l = Math.hypot(...d);
    out.push(now.map((x, i) => f(x + (d[i] / l) * distance)));
  }
  return out;
}
const median = (values) => values.sort((x, y) => x - y)[values.length >> 1];

test('relativeCamera: still surfaces 3 m from a camera 1.6 km out read no motion over a short step', () => {
  const { a, b, scale, direction, now } = rig(64);
  const out = new Float32Array(36),
    state = relativeState();
  // Last frame first, so the state holds its projection column, then this frame.
  relativeCamera(out, state, a.matrix, a.position, a.matrix, a.position, [0, 0]);
  assert.equal(relativeCamera(out, state, b.matrix, b.position, a.matrix, a.position, [0, 0]), true);
  const origin = [out[32], out[33], out[34]],
    current = out.subarray(0, 16),
    previous = out.subarray(16, 32),
    trueNow = exact(b),
    trueBefore = exact(a);
  for (const distance of [3, 10, 50]) {
    const world = [],
      relative = [];
    for (const p of points(now, direction, distance)) {
      const truth = [0, 1].map((i) => exactUV(trueNow, p)[i] - exactUV(trueBefore, p)[i]);
      const w1 = uv(project(b.matrix, [...p, 1])),
        w0 = uv(project(a.matrix, [...p, 1]));
      world.push(Math.hypot(w1[0] - w0[0] - truth[0], w1[1] - w0[1] - truth[1]) * width * scale);
      const q = [f(p[0] - origin[0]), f(p[1] - origin[1]), f(p[2] - origin[2]), 1];
      const r1 = uv(project(current, q)),
        r0 = uv(project(previous, q));
      relative.push(Math.hypot(r1[0] - r0[0] - truth[0], r1[1] - r0[1] - truth[1]) * width * scale);
    }
    // The world matrices' error (the bug, about 0.6 px at 3 m) and the relative one's, a hundredth of a pixel at most.
    if (distance === 3) assert.ok(median(world) > 0.2, `world-space error at 3 m ${median(world)}`);
    assert.ok(Math.max(...relative) < 0.01, `relative error at ${distance} m: ${Math.max(...relative)} px`);
  }
});

test('relativeCamera: jittered frames keep the jitter difference and nothing else', () => {
  const { a, b, direction, now } = rig(8);
  const ja = jitterProjection(new Float32Array(16), a.matrix, 3, width, height),
    jb = jitterProjection(new Float32Array(16), b.matrix, 4, width, height);
  const out = new Float32Array(36),
    state = relativeState();
  // Last frame's jitter minus this frame's, in clip x and y per w (jitterProjection's offsets).
  const offset = (frame, base) => {
    let value = 0,
      s = 1,
      i = frame + 1;
    while (i) {
      s /= base;
      value += (i % base) * s;
      i = Math.floor(i / base);
    }
    return value - 0.5;
  };
  const jitter = [(2 * (offset(3, 2) - offset(4, 2))) / width, (-2 * (offset(3, 3) - offset(4, 3))) / height];
  relativeCamera(out, state, ja, a.position, ja, a.position, [0, 0]);
  assert.equal(relativeCamera(out, state, jb, b.position, ja, a.position, jitter), true);
  const origin = [out[32], out[33], out[34]];
  for (const p of points(now, direction, 3)) {
    const q = [f(p[0] - origin[0]), f(p[1] - origin[1]), f(p[2] - origin[2]), 1];
    const r1 = uv(project(out.subarray(0, 16), q)),
      r0 = uv(project(out.subarray(16, 32), q));
    const w1 = exactUV(exact(b), p),
      w0 = exactUV(exact(a), p);
    // The jitter difference in uv, as `TAAVelocity.jitter` gives it.
    const jx = (offset(4, 2) - offset(3, 2)) / width,
      jy = (offset(4, 3) - offset(3, 3)) / height;
    assert.ok(Math.abs(r1[0] - r0[0] - (w1[0] - w0[0] + jx)) * width < 1e-3);
    assert.ok(Math.abs(r1[1] - r0[1] - (w1[1] - w0[1] + jy)) * height < 1e-3);
  }
});

test('relativeCamera: a matrix its eye did not make keeps the world matrices', () => {
  const { a, b } = rig(8);
  const out = new Float32Array(36),
    state = relativeState();
  relativeCamera(out, state, a.matrix, a.position, a.matrix, a.position, [0, 0]);
  // The camera moved but its position was not updated with it: K jumps by the move.
  assert.equal(relativeCamera(out, state, b.matrix, a.position, a.matrix, a.position, [0, 0]), false);
  assert.deepEqual(Array.from(out.subarray(0, 16)), Array.from(b.matrix));
  assert.deepEqual(Array.from(out.subarray(16, 32)), Array.from(a.matrix));
  assert.deepEqual(Array.from(out.subarray(32, 36)), [0, 0, 0, 0]);
  // No eye at all.
  assert.equal(relativeCamera(out, relativeState(), b.matrix, undefined, a.matrix, undefined, [0, 0]), false);
});
