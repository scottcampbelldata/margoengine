// LIFE-04 point 3: GPUFlock `wander` (Reynolds 1999), the steering behaviour Yuka has and the GPU bird demos lack:
// each boid steers along its own seeded direction that turns smoothly as it flies, through the CPU twin (the WGSL
// `wanderAt` is compiled and compared on a GPU in flocking-check.html).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createFlockState,
  flockStateHash,
  flockWanderAt,
  pcgHash,
  resolveFlockParams,
  stepFlockCPU,
} from '../dist/flocking.js';

// The WGSL is bundled into dist; its source is read for the constants.
const FLOCK_STEP_WGSL = readFileSync(new URL('../src/flocking-shaders.ts', import.meta.url), 'utf8');
const coded = (e) => e?.code === 'unsupported' && /errors#flocking/.test(e.message);

// The PCG hash recomputed in exact integers.
const pcgRef = (v) => {
  const M = 2n ** 32n;
  const state = (BigInt(v) * 747796405n + 2891336453n) % M;
  const word = (((state >> ((state >> 28n) + 4n)) ^ state) * 277803737n) % M;
  return Number((word >> 22n) ^ word);
};

test('GPUFlock wander: the PCG hash and the WGSL use the same constants', () => {
  for (const v of [0, 1, 7, 1337, 2 ** 31, 2 ** 32 - 1]) assert.equal(pcgHash(v), pcgRef(v), `pcg(${v})`);
  for (const s of ['747796405u', '2891336453u', '277803737u', 'wanderAt(i, myPos)', 'attF + wanF + bndF'])
    assert.ok(FLOCK_STEP_WGSL.includes(s), s);
});

test('GPUFlock wander: the field is bounded, smooth at its scale and differs between boids', () => {
  const p = resolveFlockParams({ wander: 1, wanderScale: 5 });
  const a = [0, 0, 0],
    b = [0, 0, 0];
  let differ = 0;
  for (let k = 0; k < 200; k++) {
    const x = Math.sin(k) * 15,
      y = Math.cos(k * 1.3) * 8,
      z = Math.sin(k * 0.7) * 15;
    flockWanderAt(p, k, x, y, z, a);
    assert.ok(
      a.every((c) => c >= -1 && c <= 1),
      'each component in [-1, 1]',
    );
    // Lipschitz: a wave's slope is at most 6 a period, each direction is unit, so a step of d moves it 6 d / scale.
    const d = 1e-3;
    flockWanderAt(p, k, x + d, y, z, b);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(b[c] - a[c]) <= (6 * d) / 5 + 1e-12);
    flockWanderAt(p, k + 1, x, y, z, b);
    if (a.some((c, j) => c !== b[j])) differ++;
  }
  assert.ok(differ > 190, 'boids have their own phases');
});

test('GPUFlock wander: off by default, a lone boid turns with it and flies straight without', () => {
  assert.equal(resolveFlockParams({}).wander, 0);
  const options = { count: 1, separation: 0, alignment: 0, cohesion: 0, bounds: { shape: 'sphere', radius: 1e4 } };
  const heading = (wander) => {
    const o = { ...options, wander };
    const s = createFlockState(o);
    const v0 = [s.boids[4], s.boids[5], s.boids[6]];
    for (let i = 0; i < 120; i++) stepFlockCPU(s, o, 1 / 60);
    const v1 = [s.boids[4], s.boids[5], s.boids[6]];
    const dot = v0.reduce((t, c, j) => t + c * v1[j], 0) / (Math.hypot(...v0) * Math.hypot(...v1));
    return Math.acos(Math.min(1, dot));
  };
  assert.ok(heading(0) < 1e-5, 'straight without wander');
  assert.ok(heading(1) > 0.05, 'turns with wander');
});

test('GPUFlock wander: the same seed gives the same flock, another seed another; bad values are refused', () => {
  const run = (seed) => {
    const o = { count: 256, seed, wander: 0.8 };
    const s = createFlockState(o);
    for (let i = 0; i < 60; i++) stepFlockCPU(s, o, 1 / 60);
    return flockStateHash(s.boids);
  };
  assert.equal(run(3), run(3));
  // Another seed moves both the start and the wander; the wander alone differs too.
  const base = { count: 256, seed: 3, wander: 0.8 };
  const s1 = createFlockState(base),
    s2 = createFlockState(base);
  const p2 = { ...base, wanderScale: 3 };
  for (let i = 0; i < 30; i++) {
    stepFlockCPU(s1, base, 1 / 60);
    stepFlockCPU(s2, p2, 1 / 60);
  }
  assert.notEqual(flockStateHash(s1.boids), flockStateHash(s2.boids));
  assert.notEqual(run(3), run(4));
  for (const bad of [{ wander: -1 }, { wander: 9 }, { wander: Number.NaN }, { wanderScale: 0 }])
    assert.throws(() => resolveFlockParams(bad), coded, JSON.stringify(bad));
});
