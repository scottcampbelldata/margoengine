// Entrainment by a granular flow (`GranularFlowOptions.entrainment`, McDougall and Hungr 2005): a layer running over
// erodible bed takes it up at E h |u|, at rest, so its discharge is kept and its depth grows at E (hu) exactly; its volume
// grows as exp(E s) with the distance s it travels until the erodible depth is gone; and on a live terrain the bed it took
// is the terrain lost.
import assert from 'node:assert/strict';
import test from 'node:test';
import { TerrainBed } from '../dist/earth.js';
import { GranularFlowSolver } from '../dist/granular-flow.js';
import { PhysicsWorld } from '../dist/world.js';

const near = (a, b, tolerance, message) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} is not within ${tolerance} of ${b}`);

test('a uniform layer on erodible bed deepens at E (hu), its discharge kept', async () => {
  // A flat bed, no friction, no drag: a uniform layer moving at 2 m/s has no net flux in the middle of the grid.
  const E = 0.01,
    h0 = 0.5,
    u0 = 2,
    grid = { columns: 41, rows: 41, width: 410, depth: 410, centre: [0, 0] },
    flow = await GranularFlowSolver.load(),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }).add(flow, {
      grid,
      depth: h0,
      velocity: [u0, 0],
      friction: 0,
      turbulence: Number.POSITIVE_INFINITY,
      entrainment: { growth: E, depth: 1 },
    });
  world.advance(30);
  const mid = flow.sample(20, 20);
  // h u = h0 u0 throughout, so dh/dt = E h0 u0: after half a second, h0 + E h0 u0 t.
  near(mid.depth, h0 + E * h0 * u0 * 0.5, 1e-9, 'depth');
  near(mid.discharge[0], h0 * u0, 1e-9, 'discharge kept');
  near(mid.bedElevation, -(E * h0 * u0 * 0.5), 1e-9, 'the bed gave what the layer took');
});

test('a flow down a slope grows as exp(E s) with the distance it travels, and stops taking where the bed runs out', async () => {
  const E = 0.004,
    grid = { columns: 120, rows: 3, width: 1200, depth: 30, centre: [0, 0] },
    slope = 0.3,
    bed = Float64Array.from({ length: 360 }, (_, i) => -slope * (i % 120) * 10),
    release = Float64Array.from({ length: 360 }, (_, i) => (i % 120 < 6 ? 3 : 0)),
    flow = await GranularFlowSolver.load(),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }).add(flow, {
      grid,
      bed,
      depth: release,
      friction: 0.1,
      turbulence: 1000,
      entrainment: { growth: E, depth: 0.5 },
    });
  const density = 1600,
    v0 = flow.mass / density;
  // The mean distance travelled: the integral over time of the flow's mean speed (its discharge over its volume).
  let travelled = 0;
  for (let f = 1; f <= 300; f++) {
    let volume = 0,
      moving = 0;
    for (let i = 0; i < 120; i++)
      for (let j = 0; j < 3; j++) {
        const c = flow.sample(i, j);
        volume += c.depth;
        moving += Math.hypot(c.discharge[0], c.discharge[1]);
      }
    world.advance(f);
    travelled += (moving / volume) * (1 / 60);
  }
  const grown = flow.mass / density / v0;
  near(Math.log(grown), E * travelled, 0.02 * E * travelled, 'log of the volume growth');
  near(flow.entrained, flow.mass / density - v0, 1e-6 * v0, 'the volume taken is the volume gained');
});

test('on a live terrain the bed the flow took is the terrain lost', async () => {
  const grid = { columns: 30, rows: 3, width: 300, depth: 30, centre: [0, 0] },
    terrain = new TerrainBed(),
    flow = await GranularFlowSolver.load({ depositToTerrain: true }),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const elevations = Float64Array.from({ length: 31 * 4 }, (_, k) => -0.25 * Math.floor(k / 4) * 10);
  world.add(terrain, { ...grid, elevations });
  world.add(flow, {
    grid,
    depth: Float64Array.from({ length: 90 }, (_, i) => (i % 30 < 4 ? 2 : 0)),
    friction: 0.15,
    entrainment: { growth: 0.005, depth: 0.4 },
  });
  world.couple(['granularFlow', 'bed'], 'staggered');
  // The terrain's volume over the datum: each vertex's elevation times its share of the area (a quarter cell at a corner,
  // half at an edge, a whole cell inside).
  const dx = 10,
    dz = 10,
    volume = () => {
      const z = terrain.bed.elevations;
      let sum = 0;
      for (let i = 0; i <= 30; i++)
        for (let j = 0; j <= 3; j++) {
          const share = (i === 0 || i === 30 ? 0.5 : 1) * (j === 0 || j === 3 ? 0.5 : 1);
          sum += z[i * 4 + j] * share * dx * dz;
        }
      return sum;
    };
  const before = volume();
  world.advance(120);
  assert.ok(flow.entrained > 1, `entrained ${flow.entrained} m^3`);
  // What left the terrain is what the flow took, less what it laid back down (its deposit, at the moving density).
  const lost = before - volume() + flow.depositBudget.mass / 1600;
  near(lost, flow.entrained, 1e-3 * flow.entrained, 'terrain lost against volume entrained');
});
