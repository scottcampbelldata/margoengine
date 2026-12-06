// LIFE-04 point 3: GPUFlock `path` (Reynolds 1999 path following), the steering behaviour Yuka has as
// FollowPathBehavior and the GPU bird demos lack: a boid predicted off the tube around a polyline seeks a point further
// along it. Through the CPU twin (the WGSL `pathTarget` is compiled and compared on a GPU in flocking-check.html).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createFlockState,
  flockPathTarget,
  flockStateHash,
  MAX_FLOCK_PATH_POINTS,
  resolveFlockParams,
  stepFlockCPU,
} from '../dist/flocking.js';

const FLOCK_STEP_WGSL = readFileSync(new URL('../src/flocking-shaders.ts', import.meta.url), 'utf8');
const coded = (e) => e?.code === 'unsupported' && /errors#flocking/.test(e.message);
const pathOf = (path, extra = {}) => resolveFlockParams({ path, ...extra }).path;

test('GPUFlock path: defaults, arc lengths and refused values', () => {
  assert.equal(resolveFlockParams({}).path, null);
  const p = resolveFlockParams({
    path: {
      points: [
        [0, 0, 0],
        [3, 4, 0],
        [3, 4, 12],
      ],
    },
  });
  assert.equal(p.path.radius, p.neighborRadius);
  assert.equal(p.path.lookahead, 2 * p.neighborRadius);
  assert.equal(p.path.predictSeconds, 0.5);
  assert.equal(p.path.strength, 2.5);
  assert.equal(p.path.loop, false);
  assert.deepEqual([p.path.points[3], p.path.points[7], p.path.points[11], p.path.length], [0, 5, 17, 17]);
  // The closing segment of a loop counts: 17 + 13.
  assert.equal(
    pathOf({
      points: [
        [0, 0, 0],
        [3, 4, 0],
        [3, 4, 12],
      ],
      loop: true,
    }).length,
    30,
  );
  const many = Array.from({ length: MAX_FLOCK_PATH_POINTS + 1 }, (_, i) => [i, 0, 0]);
  for (const bad of [
    { points: [[0, 0, 0]] },
    { points: many },
    {
      points: [
        [1, 1, 1],
        [1, 1, 1],
      ],
    },
    {
      points: [
        [0, 0, 0],
        [1, Number.NaN, 0],
      ],
    },
    {
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
      radius: -1,
    },
    {
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
      lookahead: 0,
    },
    {
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
      predictSeconds: -0.1,
    },
    {
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
      strength: Number.POSITIVE_INFINITY,
    },
    {},
  ])
    assert.throws(() => resolveFlockParams({ path: bad }), coded, JSON.stringify(bad));
});

test('GPUFlock path: the target is the closed-form point ahead of the nearest one', () => {
  const out = [0, 0, 0];
  const line = pathOf({
    points: [
      [0, 0, 0],
      [10, 0, 0],
    ],
    radius: 1,
    lookahead: 2,
  });
  assert.equal(flockPathTarget(line, 3, 0.5, 0, out), false, 'inside the tube');
  assert.equal(flockPathTarget(line, 3, 0, 1, out), false, 'on the tube wall');
  assert.equal(flockPathTarget(line, 3, 2, 0, out), true);
  assert.deepEqual(out, [5, 0, 0]);
  assert.equal(flockPathTarget(line, 9.5, 3, 0, out), true);
  assert.deepEqual(out, [10, 0, 0], 'held at the last point');
  assert.equal(flockPathTarget(line, -4, 0, 3, out), true);
  assert.deepEqual(out, [2, 0, 0], 'before the first point, from the first point');
  // A 10 m square loop: from the middle of the last side, lookahead 7 wraps past the first corner.
  const sq = pathOf({
    points: [
      [0, 0, 0],
      [10, 0, 0],
      [10, 0, 10],
      [0, 0, 10],
    ],
    loop: true,
    radius: 0,
    lookahead: 7,
  });
  assert.equal(flockPathTarget(sq, -1, 0, 5, out), true);
  assert.deepEqual(out, [2, 0, 0]);
  // A tie between two segments goes to the first: the middle of a U, 2 m from both long sides.
  const u = pathOf({
    points: [
      [0, 0, 0],
      [10, 0, 0],
      [10, 4, 0],
      [0, 4, 0],
    ],
    radius: 0,
    lookahead: 1,
  });
  assert.equal(flockPathTarget(u, 5, 2, 0, out), true);
  assert.deepEqual(out, [6, 0, 0]);
});

test('GPUFlock path: the WGSL twin reads the same uniform slots', () => {
  for (const s of [
    'fn pathTarget(f: vec3f) -> vec4f',
    'pathTarget(myPos + myVel * sim.pathB.y)',
    'path: array<vec4f, 16>',
  ])
    assert.ok(FLOCK_STEP_WGSL.includes(s), s);
  // No WGSL reserved word in the new code (loop and target are reserved).
  const fn = FLOCK_STEP_WGSL.slice(FLOCK_STEP_WGSL.indexOf('fn pathTarget'), FLOCK_STEP_WGSL.indexOf('fn hashCell'));
  assert.doesNotMatch(fn, /\b(let|var) (loop|target)\b/);
});

// A 40 m wide octagon loop in a 60 m sphere: the flock starts anywhere in it and has 20 s to find the loop.
const ring = Array.from({ length: 8 }, (_, k) => [
  20 * Math.cos((k * Math.PI) / 4),
  0,
  20 * Math.sin((k * Math.PI) / 4),
]);
const flight = (path, seed = 5) => {
  const o = { count: 128, seed, bounds: { shape: 'sphere', radius: 60 }, path };
  const s = createFlockState(o);
  for (let i = 0; i < 1200; i++) stepFlockCPU(s, o, 1 / 60);
  const p = resolveFlockParams(o);
  const out = [0, 0, 0];
  let off = 0,
    inside = 0,
    along = 0;
  for (let b = 0; b < o.count; b++) {
    const x = s.boids[b * 8],
      y = s.boids[b * 8 + 1],
      z = s.boids[b * 8 + 2];
    const d = Math.abs(Math.hypot(x, z) - 20 * Math.cos(Math.PI / 8)) + Math.abs(y); // within an octagon side's sag
    off += d;
    if (p.path && !flockPathTarget({ ...p.path, radius: 3 * p.path.radius }, x, y, z, out)) inside++;
    // The ring runs from +x towards +z: the sign of (x vz - z vx).
    along += Math.sign(x * s.boids[b * 8 + 6] - z * s.boids[b * 8 + 4]);
  }
  return { off: off / o.count, inside: inside / o.count, along: along / o.count, hash: flockStateHash(s.boids) };
};

test('GPUFlock path: a flock flies the loop in its direction, and replays bit for bit', () => {
  const free = flight(null);
  const held = flight({ points: ring, loop: true });
  assert.ok(held.off < free.off / 4, `mean distance to the ring ${held.off} with the path, ${free.off} without`);
  assert.ok(held.inside > 0.9, `${held.inside} of the flock within three tube radii`);
  assert.ok(held.along > 0.9, `${held.along}: the flock flies the path's way round`);
  assert.equal(flight({ points: ring, loop: true }).hash, held.hash, 'same seed, same flight');
  // Reversed points, reversed flight.
  assert.ok(flight({ points: [...ring].reverse(), loop: true }).along < -0.9);
});
