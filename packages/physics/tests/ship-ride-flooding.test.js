// A ridden ship that floods through the physics (`ShipRide` compartments and openings on the HullSolver's progressive
// flooding; Ruponen 2007, Dankowski 2013): a made-up 60 x 10 x 6 m barge at 4 m draught with one hold off her
// centreline. Her schedule's torpedo opens a breach low on her starboard side; the hold floods, she lists to starboard,
// her deck edge goes under (where a wall-sided hull's righting arm falls away: Principles of Naval Architecture, vol. I,
// ch. II), and with more water in her than her 1,200 m^3 of reserve buoyancy she sinks. Nothing is given by hand: list,
// trim, freeboard and the hold's water are read from the one physics state, through the ride and through `shipState`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SpectralSea } from '../dist/sea.js';
import { ShipRide, rideBakeKey, rideFlood, readHull } from '../dist/ship-ride.js';
import { pathRoute, readSchedule, shipState } from '../dist/schedule.js';
import { regularSea } from './ship-ride-hull.js';

await Physics.load();
const IDX = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
/** A box from corner a to corner b, wound outward. */
const box = (a, b) => ({
  vertices: [a[0], a[1], a[2], b[0], a[1], a[2], b[0], b[1], a[2], a[0], b[1], a[2], a[0], a[1], b[2], b[0], a[1], b[2], b[0], b[1], b[2], a[0], b[1], b[2]],
  indices: IDX,
});
const hull = box([-30, -4, -5], [30, 2, 5]); // keel at -4, deck at 2: 4 m draught leaves 2 m of freeboard
const compartments = [{ name: 'hold', mesh: box([-28, -3.9, -3.5], [28, 1.9, 4.8]) }];
const openings = [
  { name: 'breach', from: 'hold', to: 'outside', centre: [0, -3, 4.8], normal: [0, 0, 1], width: 3, height: 1.5, damage: 'torpedo' },
  // Vents high on her port side, the last of her to go under as she lists to starboard, so the hold's air escapes.
  { name: 'vent fore', from: 'hold', to: 'outside', centre: [20, 1.9, -3], normal: [0, 1, 0], width: 1, height: 1 },
  { name: 'vent aft', from: 'hold', to: 'outside', centre: [-20, 1.9, -3], normal: [0, 1, 0], width: 1, height: 1 },
];
const route = pathRoute([
  [0, 0, 0],
  [2000, 0, 0],
]);
const schedule = (at) =>
  readSchedule(
    {
      format: 'margo-schedule',
      version: 1,
      reference: 'midship',
      entries: [{ start: { time: 0, at: 0, speed: 0 } }, { name: 'hit', damage: { what: 'torpedo', at, cause: 'torpedo' } }],
    },
    route,
  );
const ride = (ship = {}) =>
  ShipRide.create({
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea: regularSea(SpectralSea, { amplitude: 0, frequency: 0.03 }).sea,
    hullSolver: { slamming: false, greenWater: false },
    ships: [{ model: [hull], draft: 4, depth: 6, heading: 90, speed: 0, position: [0, 0], metacentricHeight: 1, compartments, openings, ...ship }],
  });

test('a torpedo opens her hold: she floods, lists to starboard, her deck edge goes under and she sinks, all from the physics', async () => {
  const plan = schedule(2),
    r = await ride({ schedule: plan }),
    state = shipState(r, { schedule: plan });
  const before = state.state(1.9).ship;
  assert.equal(before.compartments[0].water, 0, 'the hold is dry before the torpedo');
  assert.ok(Math.abs(before.list) < 1e-6 && before.freeboard > 1.99, `upright at her draught: ${before.list} deg, ${before.freeboard} m`);
  let water = 0,
    listed = NaN,
    deckUnder = NaN,
    sunk = NaN;
  for (let t = 2.5; t <= 90 && Number.isNaN(sunk); t += 0.5) {
    const s = state.state(t),
      c = s.ship;
    assert.deepEqual(c, r.condition(0), 'shipState carries the ride\'s own condition');
    assert.ok(c.compartments[0].water >= water - 1e-6 || c.sunk, `the hold only fills: ${c.compartments[0].water} after ${water} m^3 at ${t} s`);
    water = c.compartments[0].water;
    if (Number.isNaN(listed) && c.list > 5) listed = t;
    if (Number.isNaN(deckUnder) && c.freeboard < 0) deckUnder = t;
    if (c.sunk) sunk = t;
  }
  assert.ok(listed < 15, `she lists 5 degrees to starboard within 15 s: ${listed} s`);
  assert.ok(deckUnder > listed && deckUnder < 45, `then her deck edge goes under: ${deckUnder} s`);
  assert.ok(sunk > deckUnder && sunk < 90, `and past it she goes down, wholly under, within 90 s: ${sunk} s`);
  assert.ok(water > 1200, `more water in her than her 1,200 m^3 of reserve buoyancy: ${water} m^3`);
  assert.ok(r.body(0).position[1] < -2, 'her body is below the surface');
});

test('damage keys the bake, and what cannot flood is refused', async () => {
  const early = await ride({ schedule: schedule(2) }),
    late = await ride({ schedule: schedule(3) }),
    dry = await ride({ compartments: undefined, openings: undefined });
  assert.notEqual(rideBakeKey(early, { frames: 2 }), rideBakeKey(late, { frames: 2 }), 'the damage time keys the bake');
  assert.deepEqual(dry.condition(0).compartments, [], 'a ship with no compartments has none in her condition');
  await assert.rejects(ride({ openings: openings.slice(1), schedule: schedule(2) }), /fires damage "torpedo" at 2 s, but none of her openings is bound to it/);
  await assert.rejects(ride({ compartments: undefined, openings: undefined, schedule: schedule(2) }), /no compartments or openings/);
  await assert.rejects(ride({ openings: [{ ...openings[0], from: 'engine room' }] }), /"from" names one of her compartments \(hold\)/);
  await assert.rejects(ride({ compartments: [compartments[0], compartments[0]] }), /a name, unique in the ship/);
  await assert.rejects(ride({ hull: { compartments: [] } }), /give them once/);
  // Never opened: without the torpedo in her schedule the breach stays shut, and she stays dry and upright.
  const quiet = await ride();
  quiet.advance(5);
  const still = quiet.condition(0);
  assert.ok(still.compartments[0].water < 1e-9 && Math.abs(still.list) < 1e-3, `dry and upright: ${still.compartments[0].water} m^3, ${still.list} deg`);
});

test('compartments and openings given in the model\'s frame reach the hull solver in the body\'s', () => {
  // A model with its bow toward -Z and its keel at y 10: the body frame is x bow, y up, z starboard, origin amidships on
  // the design waterline.
  const model = [box([-5, 10, -30], [5, 16, 30])],
    offsets = readHull(model, { forward: [0, 0, -1], draft: 4, depth: 6 });
  const flood = rideFlood(
    0,
    offsets,
    [{ name: 'tank', mesh: box([-4, 11, -20], [4, 15, -10]) }],
    [{ from: 'tank', to: 'outside', centre: [4, 12, -15], normal: [1, 0, 0], width: 1, height: 1, damage: 'mine' }],
    [{ what: 'mine', time: 12 }],
    10,
  );
  const o = flood.openings[0];
  // Forward is -Z, up +Y, so starboard (forward x up) is +X: the opening at model x 4 is 4 m to starboard, 15 m forward,
  // 2 m under the waterline at y 14, facing starboard, and it opens 2 s into a ride that starts at film time 10.
  assert.deepEqual(o.centre.map((v) => Math.round(v * 1e9) / 1e9), [15, -2, 4]);
  assert.deepEqual(o.normal.map((v) => Math.round(v * 1e9) / 1e9), [0, 0, 1]);
  assert.equal(o.opens, 2);
  const v = flood.compartments[0].mesh.vertices;
  let lowest = Infinity;
  for (let i = 1; i < v.length; i += 3) lowest = Math.min(lowest, v[i]);
  assert.ok(Math.abs(lowest + 3) < 1e-9, `the tank's floor is 3 m under the waterline: ${lowest}`);
});
