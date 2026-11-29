// LIFE-04 point 4 on the GPU flock: it reads the air or water it moves in and the bodies around it, here through its
// CPU twin, the WGSL solver's reference (the WGSL itself is compiled on a GPU in flocking-check.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFlockState,
  FLOCK_FLOW_FLOATS,
  resolveFlockParams,
  sampleFlockFlow,
  stepFlockCPU,
} from '../dist/flocking.js';

/** A FlowField whose velocity is `at(x, y, z, t)`. */
const field = (at) => ({
  medium: 'air',
  cell: [0, 0, 0],
  sample(x, y, z, t, out = { velocity: [0, 0, 0], density: 1.2, temperature: 288 }) {
    const v = at(x, y, z, t);
    out.velocity[0] = v[0];
    out.velocity[1] = v[1];
    out.velocity[2] = v[2];
    return out;
  },
});

// One boid far from any wall and with no neighbour steers by nothing, so a flow only carries it.
const lone = (flow, position = [0, 0, 0]) => {
  const options = { count: 1, bounds: { shape: 'box', halfSize: [400, 400, 400] }, flow };
  const state = createFlockState(options);
  state.boids.set(position, 0);
  state.boids.set([0, 0, 6], 4);
  return { state, options };
};

const run = ({ state, options }, calls, dt) => {
  for (let i = 0; i < calls; i++) stepFlockCPU(state, options, dt);
  return [state.boids[0], state.boids[1], state.boids[2]];
};

test('GPUFlock flow: a current carries a boid by its velocity times the time, on top of its own flight', () => {
  const still = run(lone(null), 30, 1 / 30);
  const carried = run(lone(field(() => [3, 0, -1])), 30, 1 / 30);
  // 1 s of a (3, 0, -1) m/s current, to f32 rounding of positions near 6 m over 30 steps.
  assert.ok(Math.abs(carried[0] - still[0] - 3) < 1e-4, `x drift ${carried[0] - still[0]}`);
  assert.ok(Math.abs(carried[1] - still[1]) < 1e-4);
  assert.ok(Math.abs(carried[2] - still[2] + 1) < 1e-4, `z drift ${carried[2] - still[2]}`);
});

test('GPUFlock flow: the lattice is trilinear, so a shear is exact, and the flow is sampled on the flock clock', () => {
  const shear = field((_x, y) => [0.1 * y, 0, 0]);
  const p = resolveFlockParams({ count: 1, bounds: { shape: 'box', halfSize: [400, 400, 400] }, flow: shear });
  const lattice = sampleFlockFlow(p, 0, new Float32Array(FLOCK_FLOW_FLOATS));
  assert.equal(lattice[7], 1, 'the on flag');
  const up = run(lone(shear, [0, 50, 0]), 20, 1 / 20);
  const down = run(lone(shear, [0, -50, 0]), 20, 1 / 20);
  const level = run(lone(null, [0, 50, 0]), 20, 1 / 20);
  assert.ok(Math.abs(up[0] - level[0] - 5) < 1e-3, `the boid 50 m up drifts ${up[0] - level[0]} m in 1 s`);
  assert.ok(Math.abs(down[0] - level[0] + 5) < 1e-3, `the boid 50 m down drifts ${down[0] - level[0]} m`);
  // A gust that grows with time: each step call samples it at the clock's start, which the state carries.
  const gust = lone(field((_x, _y, _z, t) => [t, 0, 0]));
  const quiet = lone(null);
  const a = run(gust, 4, 0.25);
  const b = run(quiet, 4, 0.25);
  assert.equal(gust.state.time, 1);
  // Held over each 0.25 s call at 0, 0.25, 0.5 and 0.75 m/s.
  assert.ok(Math.abs(a[0] - b[0] - 0.375) < 1e-4, `gust drift ${a[0] - b[0]}`);
});

test('GPUFlock bodies: an obstacle or a predator given a body follows it live', () => {
  const rock = { position: [10, 0, 0] };
  const hawk = { position: [0, 5, 0], linearVelocity: [0, -2, 0] };
  const options = {
    count: 8,
    obstacles: [{ position: [0, 0, 0], radius: 1, body: rock }],
    predators: [{ position: [0, 0, 0], body: hawk }],
  };
  let p = resolveFlockParams(options);
  assert.deepEqual(p.obstacles[0].position, [10, 0, 0]);
  assert.deepEqual(p.predators[0].velocity, [0, -2, 0]);
  rock.position = [2, 3, 4];
  hawk.position[1] = 1;
  p = resolveFlockParams(options);
  assert.deepEqual(p.obstacles[0].position, [2, 3, 4]);
  assert.deepEqual(p.predators[0].position, [0, 1, 0]);
  // The twin steps against the body where it is now: a boid placed inside it is put back on its surface.
  const state = createFlockState(options);
  state.boids.set([2, 3, 4.2], 0);
  stepFlockCPU(state, options, 1 / 60);
  assert.ok(Math.hypot(state.boids[0] - 2, state.boids[1] - 3, state.boids[2] - 4) >= 1);
  assert.throws(() => resolveFlockParams({ ...options, obstacles: [{ position: [0, 0, 0], radius: 1, body: {} }] }), {
    code: 'unsupported',
  });
  assert.throws(() => resolveFlockParams({ count: 8, flow: { sample: 3 } }), { code: 'unsupported' });
});
