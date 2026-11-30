import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { ElasticBodies } from '../../dist/structure-elastic.js';

await Physics.load();

test('a column whose lowest joint has cracked rests on the element below it', () => {
  const n = 9,
    l = 0.3,
    E = 4e9,
    physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    ground = physics.addBody(null, { type: 'fixed', position: [0, 0, 0], colliders: [] }),
    bodies = [],
    faces = [];
  for (let i = 0; i < n; i++) {
    bodies.push(
      physics.addBody(null, {
        type: 'dynamic',
        position: [0, (i + 0.5) * l, 0],
        canSleep: false,
        colliders: [{ shape: 'box', halfExtents: [0.225, l / 2, 0.1125], density: 1800 }],
      }),
    );
    faces.push({
      a: i - 1,
      b: i,
      point: [0, i * l, 0],
      normal: [0, 1, 0],
      u: [1, 0, 0],
      v: [0, 0, 1],
      sizeU: 0.45,
      sizeV: 0.225,
      length: i === 0 ? l / 2 : l,
      youngs: E,
    });
  }
  const structure = new ElasticBodies(physics, bodies, faces, {}, ground);
  const frame = () => {
    physics.step();
    structure.step(1 / 60);
  };
  for (let f = 0; f < 30; f++) frame();
  structure.release(1);
  for (let f = 0; f < 30; f++) frame();
  const y = bodies[1].position[1];
  assert.ok(Math.abs(y - 1.5 * l) < 0.005, `element 1 rests at ${1.5 * l} m on element 0, is at ${y}`);
});
