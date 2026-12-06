// A ridden ship that breaks into pieces from the one physics state (`ShipRide` with a `girder`, `splitHull`): a made-up
// 100 m barge of 12 mm plate floods a midship hold through breaches on both sides, sags and breaks at midship. The ride
// cuts her hull, hold, duct and weight there into two pieces; each starts as the whole's rigid part at the break, with
// its share of the water and air, so mass, water, air, momentum and angular momentum balance across it. Each half then
// floats on its own body, its torn end flooding, and once a breach in its own end tank opens it sinks on its own: the
// aft half, holed wider, first. Nothing is given by hand.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SpectralSea } from '../dist/sea.js';
import { ShipRide, bakeRide } from '../dist/ship-ride.js';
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
const section = { frameSpacing: 0.9, panels: corners.map((start, i) => ({ name: `side ${i}`, start, end: corners[(i + 1) % 4], thickness: 0.012, source })) };
const ship = {
  model: [box([-50, -4, -5], [50, 2, 5])],
  draft: 4,
  depth: 6,
  heading: 90,
  speed: 0,
  position: [0, 0],
  metacentricHeight: 1,
  girder: { section, directions: 8, steps: 20 },
  compartments: [
    { name: 'hold', mesh: box([-15, -2.9, -4.8], [15, 1.9, 4.8]) },
    { name: 'duct', mesh: box([-15, -3.9, -4.8], [15, -3.1, 4.8]) },
    { name: 'aft tank', mesh: box([-48, -3.9, -4.8], [-15.2, 1.9, 4.8]) },
    { name: 'fore tank', mesh: box([15.2, -3.9, -4.8], [48, 1.9, 4.8]) },
  ],
  openings: [
    { name: 'breach port', from: 'hold', to: 'outside', centre: [0, -2.5, -4.8], normal: [0, 0, -1], width: 2, height: 0.8, opens: 2 },
    { name: 'breach starboard', from: 'hold', to: 'outside', centre: [0, -2.5, 4.8], normal: [0, 0, 1], width: 2, height: 0.8, opens: 2 },
    { name: 'vent', from: 'hold', to: 'outside', centre: [5, 1.9, 0], normal: [0, 1, 0], width: 1, height: 1 },
    // Each end tank is holed after the break, the aft one wider; each is vented.
    { name: 'aft breach', from: 'aft tank', to: 'outside', centre: [-30, -3, 4.8], normal: [0, 0, 1], width: 3, height: 1.5, opens: 75 },
    { name: 'aft vent', from: 'aft tank', to: 'outside', centre: [-30, 1.9, 0], normal: [0, 1, 0], width: 1, height: 1 },
    { name: 'fore breach', from: 'fore tank', to: 'outside', centre: [30, -3, 4.8], normal: [0, 0, 1], width: 1, height: 0.5, opens: 75 },
    { name: 'fore vent', from: 'fore tank', to: 'outside', centre: [30, 1.9, 0], normal: [0, 1, 0], width: 1, height: 1 },
  ],
};
const ride = () =>
  ShipRide.create({ physics: new Physics(null, { fixedTimestep: 1 / 60 }), sea: calm(), hullSolver: { slamming: false, greenWater: false }, ships: [ship] });
const close = (a, b, scale, what) => assert.ok(Math.abs(a - b) <= 1e-6 * scale, `${what}: ${a} before, ${b} after`);

test('a barge that breaks at midship becomes two pieces whose ledger balances, and each half sinks on its own', async () => {
  const r = await ride(),
    state = shipState(r);
  let before = null;
  r.advance(40);
  // Step by step, so the condition is read the step she breaks.
  for (let n = 40 * 60 + 1; !r.splits(0).length; n++) {
    assert.ok(n < 90 * 60, 'she breaks within 90 s');
    before = r.condition(0);
    assert.deepEqual(before.pieces, [], 'whole until she breaks');
    r.advance(n / 60);
  }
  const [split] = r.splits(0),
    { ledger } = split,
    after = r.condition(0);
  assert.equal(split.x, 0, 'at midship');
  assert.ok(split.time > 40 && split.time < 90, `once the hold has taken on water: ${split.time} s`);
  assert.equal(after.girder.broken.length, 1);
  // The ledger: the pieces make up the whole she was at the break.
  close(ledger.mass[0], ledger.mass[1], ledger.mass[0], 'mass');
  close(ledger.water[0], ledger.water[1], ledger.water[0], 'water');
  close(ledger.air[0], ledger.air[1], ledger.air[0], 'air');
  const p = ledger.mass[0] * 1; // kg m/s of 1 m/s: the scale of her momentum
  for (let k = 0; k < 3; k++) {
    close(ledger.momentum[0][k], ledger.momentum[1][k], p, `momentum ${k}`);
    close(ledger.angularMomentum[0][k], ledger.angularMomentum[1][k], p * 50, `angular momentum ${k}`);
  }
  // Two pieces, stern first, cut at the break, each half her mass, her compartments' water carried across.
  assert.equal(after.pieces.length, 2);
  const [aft, fore] = after.pieces;
  assert.deepEqual([aft.to, fore.from], [0, 0]);
  assert.ok(aft.from < -45 && fore.to > 45);
  close(aft.mass + fore.mass, ledger.mass[1], ledger.mass[1] * 10, 'the pieces weigh what she did');
  assert.ok(Math.abs(aft.mass - fore.mass) < 1e-3 * aft.mass, `two equal halves: ${aft.mass} and ${fore.mass} kg`);
  assert.deepEqual(aft.compartments.map((c) => c.name), ['hold', 'duct', 'aft tank']);
  assert.deepEqual(fore.compartments.map((c) => c.name), ['hold', 'duct', 'fore tank']);
  // Read at the break, the pieces hold the water the split handed over; her own condition sums them.
  close(after.compartments.reduce((s, c) => s + c.water, 0), ledger.water[1], ledger.water[1], 'water aboard');
  assert.ok(before.compartments[0].water > 0 && after.compartments[0].water > before.compartments[0].water);
  assert.equal(after.compartments[0].water, aft.compartments[0].water + fore.compartments[0].water);
  assert.equal(r.pieces(0).length, 2);
  assert.equal(r.pieces(0)[0].body, r.body(0), 'the stern piece keeps her own body');

  // Each half on its own: each sinks once its own end tank floods, the wider-holed aft half first.
  const sunk = [null, null];
  for (let t = Math.ceil(split.time); t <= 130 && sunk.includes(null); t += 1) {
    const c = state.state(t).ship;
    assert.deepEqual(c, r.condition(0), "shipState carries the ride's condition, pieces and all");
    assert.equal(c.pieces.length, 2, 'no other break');
    // Gone down: wholly under by 10 m (a half floating on end bobs its top under and up again before that).
    c.pieces.forEach((piece, k) => {
      if (sunk[k] === null && piece.reserve < -10) sunk[k] = t;
    });
    assert.equal(c.sunk, c.pieces.every((piece) => piece.sunk), 'she is sunk once every piece is under');
  }
  assert.ok(sunk[0] !== null && sunk[1] !== null, `both halves sink: ${sunk}`);
  assert.ok(sunk[0] > 75 && sunk[1] > 75, `after their end tanks are holed: ${sunk}`);
  assert.ok(sunk[0] < sunk[1], `the aft half, holed wider, first: ${sunk}`);
  const end = r.condition(0);
  assert.ok(end.pieces[0].compartments[2].water > 1000 && end.pieces[1].compartments[2].water > 300, 'each through its own end tank');
});

test('a bake keeps a ship that breaks inside it, each piece replaying where a live ride has it, and pitch and yaw radii are refused with a girder', async () => {
  // A bake once refused this ride ("a bake does not keep pieces yet"); 09f872ed2 (KB-RIDE-PIECEBAKE1) made it keep each
  // piece instead, so the test asks for that, and for more than the refusal checked: the same ride, live, has the same pieces.
  const bake = bakeRide(await ride(), { frames: 24 * 90 });
  assert.ok(bake.pieces, 'she broke inside the bake');
  const [whole, broken] = bake.pieces.events;
  assert.deepEqual(whole, { frame: 0, ship: 0, pieces: [] }, 'whole at the start');
  assert.equal(broken.pieces.length, 2, 'two pieces');
  assert.equal(broken.pieces[0].body, 0, 'the stern piece keeps her own body');
  assert.equal(broken.pieces[0].to, broken.pieces[1].from, 'cut at one station');
  const live = await ride();
  for (let f = broken.frame + (broken.frame % 2); f < 24 * 90; f += 48) {
    const t = f / 24;
    live.advance(t);
    const want = live.pieces(0),
      got = bake.shipPieces(0, t);
    assert.equal(got.length, want.length, `pieces at ${t} s`);
    got.forEach((piece, k) => {
      assert.deepEqual(piece.position, [...want[k].body.position], `piece ${k} at ${t} s`);
      assert.deepEqual(piece.rotation, [...want[k].body.rotation], `piece ${k} turn at ${t} s`);
    });
  }
  await assert.rejects(
    ShipRide.create({ physics: new Physics(null, { fixedTimestep: 1 / 60 }), sea: calm(), ships: [{ ...ship, gyration: { pitch: 20 } }] }),
    /with a girder her pitch and yaw inertia come from her weight items/,
  );
});
