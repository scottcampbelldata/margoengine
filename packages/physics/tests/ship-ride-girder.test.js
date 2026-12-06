// A ridden ship's hull girder from the one physics state (`ShipRide` `girder` on `HullGirderSolver`): a made-up 100 m
// barge with 8 mm plating and a midship hold. Breached on both sides at once, the hold floods evenly, so the barge sags
// with no list or trim. Her weight (spread as her displacement), the sea's pressure on each strip and the floodwater load
// her girder each step: in still water before the damage her midship carries almost nothing, then the sagging moment
// grows with the water until her midship section reaches its ultimate strength (Smith's method, IACS UR S11A Annex 3)
// and breaks there in bending. The crack bound to her girder then opens, and the duct under the hold floods
// through it. Nothing is given by hand.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SpectralSea } from '../dist/sea.js';
import { ShipRide, rideBakeKey } from '../dist/ship-ride.js';
import { shipState } from '../dist/schedule.js';

await Physics.load();
const IDX = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
const box = (a, b) => ({
  vertices: [a[0], a[1], a[2], b[0], a[1], a[2], b[0], b[1], a[2], a[0], b[1], a[2], a[0], a[1], b[2], b[0], a[1], b[2], b[0], b[1], b[2], a[0], b[1], b[2]],
  indices: IDX,
});
const calm = () => new SpectralSea({ waves: { frequencies: Float64Array.of(0.03), directions: Float64Array.of(0), energy: Float64Array.of(0), depth: Infinity, density: 1025 } });
const source = { kind: 'stated', note: 'a made-up barge' },
  corners = [[5, 0], [-5, 0], [-5, 6], [5, 6]];
// A 10 x 6 m box section of 8 mm plate, unstiffened: weak on purpose, so the flooding breaks her.
const section = { frameSpacing: 0.9, panels: corners.map((start, i) => ({ name: `side ${i}`, start, end: corners[(i + 1) % 4], thickness: 0.008, source })) };
const compartments = [
  { name: 'hold', mesh: box([-15, -2.9, -4.8], [15, 1.9, 4.8]) },
  { name: 'duct', mesh: box([-15, -3.9, -4.8], [15, -3.1, 4.8]) },
];
const openings = [
  { name: 'breach port', from: 'hold', to: 'outside', centre: [0, -2.5, -4.8], normal: [0, 0, -1], width: 2, height: 0.8, opens: 2 },
  { name: 'breach starboard', from: 'hold', to: 'outside', centre: [0, -2.5, 4.8], normal: [0, 0, 1], width: 2, height: 0.8, opens: 2 },
  { name: 'vent', from: 'hold', to: 'outside', centre: [5, 1.9, 0], normal: [0, 1, 0], width: 1, height: 1 },
  // The bottom under the hold cracks where her girder breaks.
  { name: 'crack', from: 'duct', to: 'outside', centre: [0, -3.9, 0], normal: [0, -1, 0], width: 4, height: 4, girder: true },
];
const ride = (ship = {}) =>
  ShipRide.create({
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea: calm(),
    hullSolver: { slamming: false, greenWater: false },
    ships: [
      {
        model: [box([-50, -4, -5], [50, 2, 5])],
        draft: 4,
        depth: 6,
        heading: 90,
        speed: 0,
        position: [0, 0],
        metacentricHeight: 1,
        girder: { section, directions: 8, steps: 20 },
        compartments,
        openings,
        ...ship,
      },
    ],
  });

test('a flooded hold sags her girder until her midship breaks in bending, and the crack bound to it opens', async () => {
  const r = await ride(),
    state = shipState(r);
  const still = state.state(1.9).ship.girder;
  assert.ok(still.utilisation < 0.1 && still.broken.length === 0, `in still water her weight and buoyancy balance: ${still.utilisation}`);
  let last = still.utilisation,
    broke = null,
    dryAtBreak = null;
  for (let t = 2.5; t <= 50; t += 0.5) {
    const c = state.state(t).ship,
      g = c.girder;
    assert.deepEqual(c, r.condition(0), "shipState carries the ride's condition");
    if (!broke && g.broken.length) {
      broke = g.broken[0];
      dryAtBreak = c.compartments[1].water;
      continue;
    }
    if (broke) {
      // Past it she is in pieces, each girder loaded from its own piece's motion: the first break stays as it was, and a
      // piece's own break (this weak plating breaks the flooded halves again) comes later, at another station.
      assert.ok(c.pieces.length >= 2, `she is in pieces: ${c.pieces.length}`);
      assert.deepEqual(g.broken[0], broke);
      for (const b of g.broken.slice(1)) assert.ok(b.time > broke.time && b.edge !== broke.edge, `a piece's own break: ${JSON.stringify(b)}`);
      continue;
    }
    assert.ok(Math.abs(c.list) < 0.05 && Math.abs(c.trim) < 0.05, `she floods evenly: list ${c.list}, trim ${c.trim}`);
    assert.deepEqual(c.pieces, [], 'whole until she breaks');
    // Sagging once the water outweighs the still-water residue (her weight is spread by displacement station by station).
    if (g.utilisation > 0.1) assert.ok(g.moment < 0, `sagging: ${g.moment} N m at ${t} s`);
    assert.ok(g.utilisation >= last - 1e-9 || t < 6, `the moment grows with the water: ${g.utilisation} after ${last} at ${t} s`);
    assert.equal(c.compartments[1].water, 0, 'the duct is dry while she holds');
    last = g.utilisation;
  }
  assert.ok(broke, 'she breaks');
  assert.equal(broke.edge, 20, 'at midship, where the sagging moment of an even flood is greatest');
  assert.equal(broke.x, 0);
  assert.equal(broke.mode, 'bending');
  assert.ok(broke.time > 20 && broke.time < 45, `after the hold has taken on water: ${broke.time} s`);
  assert.ok(dryAtBreak < 50, `the crack opens at the break: ${dryAtBreak} m^3 in the duct then`);
  assert.ok(r.condition(0).compartments[1].water > 30, `and the duct floods through it: ${r.condition(0).compartments[1].water} m^3`);
});

test('the girder keys the bake, and an opening bound to a girder she does not have is refused', async () => {
  const withGirder = await ride({ compartments: undefined, openings: undefined }),
    without = await ride({ compartments: undefined, openings: undefined, girder: undefined });
  assert.notEqual(rideBakeKey(withGirder, { frames: 2 }), rideBakeKey(without, { frames: 2 }));
  assert.equal(without.condition(0).girder, null);
  await assert.rejects(ride({ girder: undefined }), /"girder" opens it when her girder breaks; give her a girder/);
  await assert.rejects(ride({ girder: { directions: 8 } }), /her midship section or its capacity, one of them/);
});
