import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { addTerrainRockfall } from '../dist/rockfall-terrain.js';

await Physics.load();

const grid = {
  rows: 2,
  columns: 4,
  width: 8,
  depth: 6,
  centre: [13, -8],
  datumY: 3,
  elevations: [2.5, 2, 2.5, 1.5, 1, 1.5, 0.5, 0, 0.5, 0.5, 0, 0.5, 1.5, 1, 1.5],
};
const points = [-0.25, -0.25, -0.25, 0.25, -0.25, -0.25, -0.25, -0.25, 0.25, 0.25, -0.25, 0.25, 0, 0.31, 0];

test('terrain rockfall follows the heightfield grid and catches a falling convex rock', () => {
  using physics = new Physics(null, { fixedTimestep: 1 / 120 });
  const {
    ground,
    rocks: [rock],
  } = addTerrainRockfall(physics, grid, [
    {
      points,
      position: [10, 7, -8],
      linearVelocity: [0, -40, 0],
      restitution: 0,
    },
  ]);
  const hit = (x, z) => physics.raycast([x, 10, z], [0, -1, 0], { exclude: rock });
  assert.equal(hit(9, -8).point[1], 5);
  assert.equal(hit(13, -8).point[1], 3);
  assert.equal(hit(13, -11).point[1], 3.5);
  assert.equal(hit(8, -8), null);
  const contacts = [];
  for (let i = 0; i < 240; i++) {
    physics.step();
    if (physics.touching(rock, ground)) contacts.push(rock.position);
    assert.ok(rock.position[1] >= 3, `rock penetrated the terrain at frame ${i}`);
  }
  assert.ok(contacts.length > 0, 'the convex rock contacted the actual heightfield');
  assert.ok(rock.position[0] > 10.5, `rock should move downslope: ${rock.position}`);
});

test('terrain rockfall rolls back its bodies when a later rock has no convex volume', () => {
  using physics = new Physics(null);
  const before = physics.addBody(null, { type: 'fixed', colliders: [] });
  assert.throws(() => addTerrainRockfall(physics, grid, [{ points }, { points: [0, 0, 0] }]), /convex|points/i);
  assert.deepEqual(physics.getBodies(), [before]);
  assert.throws(() => addTerrainRockfall(physics, grid, [{ points, mass: 0 }]), /positive mass or density/);
  assert.deepEqual(physics.getBodies(), [before]);
});
