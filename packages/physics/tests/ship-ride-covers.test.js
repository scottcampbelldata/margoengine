// A ridden ship's steel hatch covers (`ShipRide` `hatchCovers`): a made-up 60 m barge, breached aft, with a 6 x 3 m hatch
// over her fore hold closed by a 12 mm steel cover. As her stern floods she trims by the stern until her fore deck goes
// under; the head of the sea on the cover grows until its own steel gives way (`HatchCoverSolver`), and only then does
// the hold flood. Nothing is given by hand: the pressure is read from the ride's one state.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SpectralSea } from '../dist/sea.js';
import { ShipRide, rideBakeKey } from '../dist/ship-ride.js';
import { shipState } from '../dist/schedule.js';
import { hatchCoverCapacity, STRUCTURAL_MATERIALS } from '../dist/structure.js';

await Physics.load();
const IDX = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
const box = (a, b) => ({
  vertices: [a[0], a[1], a[2], b[0], a[1], a[2], b[0], b[1], a[2], a[0], b[1], a[2], a[0], a[1], b[2], b[0], a[1], b[2], b[0], b[1], b[2], a[0], b[1], b[2]],
  indices: IDX,
});
const calm = () => new SpectralSea({ waves: { frequencies: Float64Array.of(0.03), directions: Float64Array.of(0), energy: Float64Array.of(0), depth: Infinity, density: 1025 } });
const cover = {
  length: 3.4,
  width: 6.4,
  plate: 0.012,
  opening: 3,
  stiffener: { height: 0.1, thickness: 0.01, spacing: 0.8 },
  material: STRUCTURAL_MATERIALS.shipGradeA,
};
const ride = (ship = {}) =>
  ShipRide.create({
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea: calm(),
    hullSolver: { slamming: false, greenWater: false },
    ships: [
      {
        model: [box([-30, -4, -5], [30, 2, 5])],
        draft: 4,
        depth: 6,
        heading: 90,
        speed: 0,
        position: [0, 0],
        metacentricHeight: 1,
        compartments: [
          { name: 'aft', mesh: box([-29, -3.9, -4.8], [0, 1.9, 4.8]) },
          { name: 'hold', mesh: box([1, -3.9, -4.8], [29, 1.9, 4.8]) },
        ],
        openings: [
          { name: 'breach', from: 'aft', to: 'outside', centre: [-15, -3, 4.8], normal: [0, 0, 1], width: 3, height: 1.5, opens: 1 },
          { name: 'aft vent', from: 'aft', to: 'outside', centre: [-15, 1.9, 0], normal: [0, 1, 0], width: 1, height: 1 },
          { name: 'hatch', from: 'hold', to: 'outside', centre: [15, 1.9, 0], normal: [0, 1, 0], axis: [0, 0, 1], width: 6, height: 3 },
        ],
        hatchCovers: [{ opening: 'hatch', cover, centre: [15, 1.9, 0] }],
        ...ship,
      },
    ],
  });

test('a steel hatch cover keeps her hold dry until its own steel gives way under the sea, then the hold floods', async () => {
  const r = await ride(),
    state = shipState(r),
    resting = hatchCoverCapacity(cover, 9.81, 1025).resting;
  let broke = null;
  for (let t = 1; t <= 48; t++) {
    const c = state.state(t).ship,
      k = c.covers[0];
    assert.deepEqual(c, r.condition(0), "shipState carries the ride's condition");
    assert.equal(k.name, 'hatch');
    if (!broke && k.broken) broke = { t, pressure: k.pressure, mode: k.mode, water: c.compartments[1].water };
    if (!k.broken) {
      assert.equal(c.compartments[1].water, 0, `the hold is dry while its cover holds: ${t} s`);
      assert.ok(k.utilisation < 1 || k.pressure > 0.9 * resting, `its steel is loaded only by water on it: ${JSON.stringify(k)}`);
    }
  }
  assert.ok(broke, 'the cover gives way');
  assert.equal(broke.mode, 'torn', 'its own steel tears');
  assert.ok(broke.t > 30, `only once her fore deck is under: ${broke.t} s`);
  assert.ok(broke.pressure > resting, `under more than it can carry: ${broke.pressure} Pa against ${resting} Pa`);
  assert.ok(broke.water < 100, `the hold floods from the break: ${broke.water} m^3 then`);
  assert.ok(r.condition(0).compartments[1].water > 500, `and fills after it: ${r.condition(0).compartments[1].water} m^3`);
});

test('a hatch cover must close an opening she has, one only, with nothing else opening it', async () => {
  await assert.rejects(ride({ hatchCovers: [{ opening: 'hatchway', cover, centre: [15, 1.9, 0] }] }), /hatchway/);
  await assert.rejects(
    ride({ hatchCovers: [{ opening: 'hatch', cover, centre: [15, 1.9, 0] }, { opening: 'hatch', cover, centre: [15, 1.9, 0] }] }),
    /two hatch covers close "hatch"/,
  );
  await assert.rejects(ride({ hatchCovers: [{ opening: 'breach', cover, centre: [-15, -3, 4.8] }] }), /breach/);
});

test("a cover that gives its opening whole (AssetDamage's, whose ship() leaves it out) brings it into her openings", async () => {
  const named = await ride(),
    hatch = { name: 'hatch', from: 'hold', to: 'outside', centre: [15, 1.9, 0], normal: [0, 1, 0], axis: [0, 0, 1], width: 6, height: 3 },
    whole = await ride({
      openings: [
        { name: 'breach', from: 'aft', to: 'outside', centre: [-15, -3, 4.8], normal: [0, 0, 1], width: 3, height: 1.5, opens: 1 },
        { name: 'aft vent', from: 'aft', to: 'outside', centre: [-15, 1.9, 0], normal: [0, 1, 0], width: 1, height: 1 },
      ],
      hatchCovers: [{ opening: hatch, cover, centre: [15, 1.9, 0] }],
    });
  assert.equal(rideBakeKey(whole, { frames: 2 }), rideBakeKey(named, { frames: 2 }), 'the same ship either way');
  whole.advance(1);
  named.advance(1);
  assert.deepEqual(whole.condition(0), named.condition(0));
  assert.equal(whole.condition(0).covers[0].name, 'hatch');
});
