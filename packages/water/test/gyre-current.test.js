import assert from 'node:assert/strict';
import test from 'node:test';
import { TRACER_FIELD, TracerSolver } from '@margoengine/physics/tracers';
import { PhysicsWorld, regionWords } from '@margoengine/physics/world';
import { gyreCurrent } from '../dist/gyre-current.js';

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} versus ${expected}`);

test('gyre current reaches authored speeds, fades at its boundaries and reuses the flow sample', () => {
  const field = gyreCurrent({ center: [10, 20], radius: 100, swirl: -0.5, convergence: 0.1, mixedLayerDepth: 30 });
  const x = 10 + 100 / Math.sqrt(5);
  const sample = { velocity: [0, 0, 0], density: 0, temperature: 0 };
  assert.equal(field.sample(x, 0, 20, 7, sample), sample);
  close(sample.velocity[0], -0.1);
  close(sample.velocity[2], -0.5);
  close(field.sample(x, -15, 20, 0).velocity[2], -0.125);
  for (const [a, y, z] of [
    [10, 0, 20],
    [110, 0, 20],
    [x, -30, 20],
    [1e307, 0, 20],
  ])
    for (const velocity of field.sample(a, y, z, 0).velocity) close(velocity, 0);
  assert.throws(() => gyreCurrent({ radius: 0 }), /Invalid gyre settings/);
  assert.throws(() => gyreCurrent({ convergence: -1 }), /Invalid gyre settings/);
  assert.throws(() => gyreCurrent({ cell: [0.2, 0, 0] }), /Invalid gyre centre or cell/);
  assert.throws(() => gyreCurrent({ center: new Array(2) }), /Invalid gyre centre or cell/);
});

test('gyre current advects a floating tracer toward its centre across origin cells', () => {
  const cell = [7, 0, -2];
  const water = gyreCurrent({ cell, radius: 10, swirl: 0.8, convergence: 0.35 });
  const tracer = new TracerSolver();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, cellSize: 64 });
  world
    .add(tracer, {
      water,
      cellSize: 64,
      horizontalDiffusivity: 0,
      verticalDiffusivity: 0,
      sources: [{ material: 'oil', position: [4 - 64, 0, 0], rate: 60, stop: 1 / 60 }],
    })
    .setCell('tracers', [8, 0, -2]);
  world.advance(60);
  const { region } = tracer.exportPorts(60).find((port) => port.field === TRACER_FIELD.name);
  const [x, y, z] = regionWords(world.arena.memory, region);
  assert.equal(tracer.budget.surface, 1);
  assert.equal(y, 0);
  assert.ok(z > 0.5 && z < 1, `rotated into +Z: ${z}`);
  assert.ok(Math.hypot(x + 64, z) < 3.8, `closer to the centre: ${x + 64}, ${z}`);
});
