// The deck water's drawing (SEA-11 J1): the sheet is the physics' accepted grid and nothing else, its whitewater stands
// at fronts and steps, its runoff is the weir's flow, and a seeked world draws the same sheet as one run straight there.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DECK_RUNOFF_WORDS, deckRunoff, deckWaterSheet } from '../dist/deck-water.js';
import { Physics } from '@margoengine/physics';
import { HullSolver, SEA_WATER } from '@margoengine/physics/seakeeping';
import { PhysicsWorld, RigidSolver } from '@margoengine/physics/world';

const grid = (nx, nz, depth, height = () => 0) => ({
  nx,
  nz,
  x0: 0,
  z0: 0,
  dx: 1,
  dz: 1,
  height: Float64Array.from({ length: nx * nz }, (_, c) => height(c % nx, Math.floor(c / nx))),
  depth: Float64Array.from({ length: nx * nz }, (_, c) => depth(c % nx, Math.floor(c / nx))),
});

test('J1 deck water: a dry deck draws nothing, and the sheet stands at bed plus depth only over wet cells', () => {
  assert.equal(deckWaterSheet(grid(6, 4, () => 0)), undefined, 'a dry deck draws no sheet');
  // Wet on x < 3 only, 0.2 m deep; the front clipped where the depth crosses 1 mm, between cells 2 and 3.
  const sheet = deckWaterSheet(grid(6, 4, (i) => (i < 3 ? 0.2 : 0)));
  for (let v = 0; v < sheet.positions.length / 3; v++) {
    const x = sheet.positions[3 * v],
      y = sheet.positions[3 * v + 1],
      h = sheet.uvs1[2 * v];
    assert.ok(x <= 3.5 + 1e-6, `vertex at x ${x} is over the wet cells or their front`);
    assert.ok(Math.abs(y - h) < 1e-6 && h >= 0.001 - 1e-7, `the surface is bed + depth (${y}, ${h})`);
  }
  for (let v = 0; v < sheet.normals.length; v += 3) assert.ok(sheet.normals[v + 1] > 0, 'the sheet faces up');
});

test('J1 deck water: a still level lake is clear; a front over dry deck and water over a coaming are white', () => {
  const lake = deckWaterSheet(grid(6, 4, () => 0.3));
  assert.ok(
    lake.uvs1.every((w, k) => k % 2 === 0 || w === 0),
    'a level lake has no whitewater',
  );
  // A front: 0.3 m falling to 0.03 m, then dry.
  const front = grid(8, 3, (i) => (i < 4 ? 0.3 : i === 4 ? 0.03 : 0)),
    fw = deckWaterSheet(front);
  const whitest = Math.max(...fw.uvs1.filter((_, k) => k % 2 === 1));
  assert.ok(whitest > 0.5, `the front's whitewater ${whitest}`);
  // A 0.4 m coaming on cells 3 and 4 with 0.1 m running over it and falling off its aft edge onto the deck.
  const coaming = grid(
      8,
      3,
      (i) => (i < 3 ? 0.5 : i < 5 ? 0.1 : 0.2),
      (i) => (i === 3 || i === 4 ? 0.4 : 0),
    ),
    c = deckWaterSheet(coaming, { front: 0 });
  const atStep = c.uvs1.filter(
    (_, k) => k % 2 === 1 && c.positions[(k - 1) * 1.5] > 3.9 && c.positions[(k - 1) * 1.5] < 4.6,
  );
  assert.ok(
    Math.max(...atStep) >= 0.8 * (0.4 / 0.5),
    `the water falling off the coaming is white (${Math.max(...atStep)})`,
  );
});

test("J1 deck water: runoff leaves each wet edge at the weir's critical flow", () => {
  const surface = grid(3, 2, () => 0.3),
    runoff = deckRunoff(surface);
  // 3 by 2 cells: 10 edge faces, all wet.
  assert.equal(runoff.length / DECK_RUNOFF_WORDS, 10);
  let total = 0;
  for (let k = 0; k < runoff.length; k += DECK_RUNOFF_WORDS) {
    const speed = Math.hypot(runoff[k + 3], runoff[k + 4], runoff[k + 5]);
    assert.ok(Math.abs(speed - Math.sqrt(9.81 * 0.2)) < 1e-5, `leaves at sqrt(g 2h/3): ${speed}`);
    total += runoff[k + 6];
  }
  const weir = 10 * Math.sqrt(9.81) * 0.2 ** 1.5;
  assert.ok(Math.abs(total - weir) < 1e-4 * weir, `flow ${total} against the weir's ${weir} m^3/s`);
  assert.equal(deckRunoff(grid(3, 2, () => 0)).length, 0, 'a dry deck sends nothing');
});

test('J1 deck water: a world seeked to a time draws the same sheet as one run straight there, to the bit', async () => {
  await Physics.load();
  const make = () => {
    const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
      body = physics.addBody(null, {
        position: [0, -0.2, 0],
        rotation: [0, 0, Math.sin(-0.15), Math.cos(-0.15)],
        linearVelocity: [0.5, -1, 0],
        colliders: { shape: 'box', halfExtents: [2, 0.5, 1], mass: 0.6 * SEA_WATER * 8 },
      }),
      hull = new HullSolver(),
      v = [],
      ix = [];
    // A 4 by 1 by 2 m box, two triangles a face.
    for (const x of [-2, 2]) for (const y of [-0.5, 0.5]) for (const z of [-1, 1]) v.push(x, y, z);
    ix.push(0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3);
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [
          {
            row: body.row,
            mesh: { vertices: Float64Array.from(v), indices: Uint32Array.from(ix) },
            deck: {
              coamings: [{ x: [-0.8, 0.8], z: [-0.5, 0.5], height: 0.15 }],
              bulwark: 0.1,
              ports: [{ x: [-1.5, 1.5], open: 0.3 }],
            },
          },
        ],
        sea: { density: SEA_WATER, elevation: () => 0 },
      })
      .couple(['hull', 'rigid'], 'staggered');
    return { world, hull, body };
  };
  const straight = make();
  straight.world.advance(30);
  const expected = deckWaterSheet(straight.hull.deckSurface(straight.body.row));
  assert.ok(expected, 'the sea came aboard by frame 30');
  const seeking = make(),
    start = seeking.world.takeSnapshot();
  seeking.world.advance(60);
  seeking.world.restoreSnapshot(start.bytes);
  seeking.world.advance(30);
  const drawn = deckWaterSheet(seeking.hull.deckSurface(seeking.body.row));
  for (const key of ['positions', 'normals', 'uvs', 'uvs1', 'indices'])
    assert.deepEqual(Array.from(drawn[key]), Array.from(expected[key]), `${key} the same`);
});
