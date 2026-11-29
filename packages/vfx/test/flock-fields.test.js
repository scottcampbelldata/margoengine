// LIFE-04 point 3: GPUFlock obstacles of any shape, given by a signed distance field (a mesh baked with bakeSDF of
// @margoengine/bvh/sdf, a hull, terrain), here through the CPU twin, the WGSL solver's reference (the WGSL `fieldAt`
// is compiled on a GPU in flocking-check.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFlockState,
  MAX_FLOCK_FIELD_SAMPLES,
  MAX_FLOCK_FIELDS,
  resolveFlockParams,
  sampleFlockField,
  stepFlockCPU,
} from '../dist/flocking.js';

/** A field of `sdf(x, y, z)` sampled on n^3 corners over the cube [-half, half]^3, as MeshSDF lays it out. */
const bake = (sdf, n, half) => {
  const data = new Float32Array(n * n * n);
  const h = (2 * half) / (n - 1);
  for (let k = 0; k < n; k++)
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) data[i + n * (j + n * k)] = sdf(-half + i * h, -half + j * h, -half + k * h);
  return { data, size: [n, n, n], min: [-half, -half, -half], max: [half, half, half] };
};
const sphere = (r) => (x, y, z) => Math.hypot(x, y, z) - r;
// The box's exact distance (Quilez): outside, the length of the positive part; inside, the largest negative axis.
const box = (b) => (x, y, z) => {
  const qx = Math.abs(x) - b[0],
    qy = Math.abs(y) - b[1],
    qz = Math.abs(z) - b[2];
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
};

test('GPUFlock fields: the sampled distance and gradient of a sphere field match the closed form', () => {
  const n = 33,
    half = 4,
    h = (2 * half) / (n - 1),
    r = 2;
  const p = resolveFlockParams({ count: 1, fields: [{ field: bake(sphere(r), n, half) }] });
  const g = [0, 0, 0];
  for (const [x, y, z] of [
    [2.5, 0.3, -0.7],
    [-1.1, 1.9, 0.4],
    [0.2, -0.3, 3.1],
    [-0.6, 0.1, 0.5],
  ]) {
    const d = sampleFlockField(p.fields[0], x, y, z, g);
    const rr = Math.hypot(x, y, z);
    // Trilinear error of |p| - r: at most 3 h^2 / 8 times its largest curvature 1 / |p| over the cell.
    const bound = (3 * h * h) / (8 * (rr - Math.sqrt(3) * h));
    assert.ok(Math.abs(d - (rr - r)) <= bound, `distance at ${[x, y, z]}: ${d} vs ${rr - r}, bound ${bound}`);
    // The gradient's angle from the radial direction is within the cell's angular size.
    const cos = (g[0] * x + g[1] * y + g[2] * z) / rr;
    assert.ok(Math.acos(Math.min(1, cos)) <= (Math.sqrt(3) * h) / (rr - Math.sqrt(3) * h), `gradient at ${[x, y, z]}`);
    assert.ok(Math.abs(Math.hypot(...g) - 1) < 1e-12);
  }
  // Outside the grid the way to it is added and points out: exact along an axis. Across the face the slope is the face
  // cell's forward difference, (sqrt(4^2 + h^2) - 4) / h < h / 8 on each axis before normalizing.
  assert.ok(Math.abs(sampleFlockField(p.fields[0], 10, 0, 0, g) - 8) < 1e-6);
  assert.ok(g[0] > 0 && Math.abs(g[1] / g[0]) <= h / 8 && Math.abs(g[2] / g[0]) <= h / 8, `gradient ${g}`);
});

test('GPUFlock fields: position, rotation and a live body place the field', () => {
  // A slab 4 m long in x, 1 m in y and z, turned a quarter about y and moved to (10, 0, 0): its long side now runs in z.
  const field = bake(box([2, 0.5, 0.5]), 41, 2.5);
  const s = Math.SQRT1_2;
  const placed = { field, position: [10, 0, 0], rotation: [0, s, 0, s] };
  const p = resolveFlockParams({ count: 1, fields: [placed] });
  const g = [0, 0, 0];
  assert.ok(Math.abs(sampleFlockField(p.fields[0], 10, 0, 1.5, g) - -0.5) < 1e-6, 'inside along the long side, now z');
  assert.ok(Math.abs(sampleFlockField(p.fields[0], 11.5, 0, 0, g) - 1) < 1e-6, 'outside across it, now x');
  assert.ok(Math.abs(g[0] - 1) < 1e-6, `gradient ${g}`);
  // The same through a body, read each time the options resolve; a quaternion of any length is normalized.
  const hull = { position: [0, 5, 0], rotation: [0, 0, 0, 2] };
  const opts = { count: 1, fields: [{ field, body: hull }] };
  assert.ok(Math.abs(sampleFlockField(resolveFlockParams(opts).fields[0], 2.5, 5, 0, g) - 0.5) < 1e-6);
  hull.position = [0, -5, 0];
  assert.ok(Math.abs(sampleFlockField(resolveFlockParams(opts).fields[0], 0, -5, 1.5, g) - 1) < 1e-6);
});

test('GPUFlock fields: a flock flown at a box steers round it and no boid ever enters it', () => {
  const field = bake(box([2, 2, 2]), 25, 4);
  const shape = box([2, 2, 2]);
  const run = (fields) => {
    // The flock's own rules off, so only the field turns them; at least 8 m/s, so they cannot just stop short.
    const bounds = { shape: 'box', halfSize: [30, 30, 30] };
    const options = { count: 200, seed: 7, bounds, fields, separation: 0, alignment: 0, cohesion: 0, minSpeed: 8 };
    const state = createFlockState(options);
    // A column of boids 12 m off along z, flying straight at the box at 8 m/s.
    for (let i = 0; i < 200; i++) {
      state.boids.set(
        [((i % 10) - 4.5) * 0.35, ((Math.floor(i / 10) % 10) - 4.5) * 0.35, -12 - Math.floor(i / 100)],
        i * 8,
      );
      state.boids.set([0, 0, 8], i * 8 + 4);
    }
    let nearest = Infinity,
      inside = 0;
    for (let s = 0; s < 120; s++) {
      stepFlockCPU(state, options, 1 / 60);
      for (let i = 0; i < 200; i++) {
        const d = shape(state.boids[i * 8], state.boids[i * 8 + 1], state.boids[i * 8 + 2]);
        nearest = Math.min(nearest, d);
        if (d < 0) inside++;
      }
    }
    return { nearest, inside };
  };
  const free = run([]);
  assert.ok(free.inside > 0, 'without the field the column flies through the box');
  const kept = run([{ field }]);
  assert.equal(kept.inside, 0);
  // The boids keep their own radius (scale 0.42 times 0.35) off the box as the field reads it. Trilinear reading
  // overstates a convex distance by at most (sum of the 8 corner distances) / 8 minus the true one at a box corner's
  // cell centre: (3 + 3 sqrt 2 + sqrt 3) h / 8 - (sqrt 3 / 2) h = 0.256 h, h = 8 / 24 m.
  const h = 8 / 24;
  assert.ok(kept.nearest >= 0.42 * 0.35 - 0.256 * h, `nearest ${kept.nearest}`);
});

test('GPUFlock fields: bad fields are refused with a coded error naming the fix', () => {
  const field = bake(sphere(1), 5, 2);
  const bad = [
    { field: { ...field, data: field.data.subarray(1) } },
    { field: { ...field, data: Float32Array.from(field.data, (v, i) => (i === 3 ? Number.NaN : v)) } },
    { field: { ...field, size: [5, 5, 1] } },
    { field: { ...field, max: [2, -3, 2] } },
    { field, rotation: [0, 0, 0, 0] },
    { field, margin: 0 },
    { field, strength: -1 },
    { field, body: {} },
    {},
  ];
  for (const f of bad) assert.throws(() => resolveFlockParams({ count: 1, fields: [f] }), { code: 'unsupported' });
  assert.throws(() => resolveFlockParams({ count: 1, fields: Array(MAX_FLOCK_FIELDS + 1).fill({ field }) }), {
    code: 'unsupported',
  });
  const big = { data: { length: MAX_FLOCK_FIELD_SAMPLES + 1 }, size: [512, 512, 5], min: [0, 0, 0], max: [1, 1, 1] };
  assert.throws(() => resolveFlockParams({ count: 1, fields: [{ field: big }] }), /lower resolution/);
});
