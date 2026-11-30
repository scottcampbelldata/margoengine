// The 'fall' ground event of `@margoengine/terrain/ground-change`: a deposit laid from a grid of mass per area (as
// ATMO-06's depositField gives it), its thickness the mass over the bulk density, laid at a steady rate, grey where thick.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GroundChange } from '../dist/ground-change.js';

const grid = (size, resolution) => ({ size: [size, size], origin: [-size / 2, -size / 2], resolution });
// A 2 x 2 cell grid 20 m across: 9 vertices in the bed's layout (row r, column c at r + 3 c), 3.36 kg/m^2 at the middle.
const fall = {
  kind: 'fall',
  grid: { columns: 2, rows: 2, width: 20, depth: 20, centre: [0, 0] },
  mass: [0, 0, 0, 0, 3.36, 0, 0, 0, 0],
  start: 1,
  duration: 100,
};

test("a fall's thickness is its mass over the bulk density, bilinear between vertices, laid at a steady rate", () => {
  const change = new GroundChange({ grid: grid(40, 40), events: [fall] });
  // 3.36 kg/m^2 over Mercia Mudstone's 1,680 kg/m^3: 2 mm at the middle vertex.
  assert.ok(Math.abs(change.sample(0, 0, 200).change - 0.002) < 1e-12);
  assert.ok(Math.abs(change.sample(5, 0, 200).change - 0.001) < 1e-12, 'halfway to the next vertex');
  assert.ok(Math.abs(change.sample(0, 0, 51).change - 0.001) < 1e-12, 'half laid halfway through');
  assert.equal(change.sample(0, 0, 0.5).change, 0, 'nothing before it starts');
  assert.equal(change.sample(15, 15, 200).change, 0, 'nothing where none fell');
  // Grey as ash where thick: half covered at 2 mm (the ash cover's smooth step to 4 mm).
  assert.ok(Math.abs(change.sample(0, 0, 200).ash - 0.5) < 1e-9);
  // KB-SCENES-FAULDSTILLS1 (fr005): a crater's thrown earth fell as white-grey ash over the fields; with cover 'soil' it
  // lies as the fresh soil it is, and no ash.
  const earth = new GroundChange({ grid: grid(40, 40), events: [{ ...fall, cover: 'soil' }] }).sample(0, 0, 200);
  assert.ok(Math.abs(earth.soil - 0.5) < 1e-9 && earth.ash === 0, `soil ${earth.soil}, ash ${earth.ash}`);
  const denser = new GroundChange({ grid: grid(40, 40), events: [{ ...fall, density: 3360 }] });
  assert.ok(Math.abs(denser.sample(0, 0, 200).change - 0.001) < 1e-12);
});

test('a fall it cannot lay is refused', () => {
  for (const bad of [
    { ...fall, mass: [1, 2, 3] },
    { ...fall, mass: [0, 0, 0, 0, -1, 0, 0, 0, 0] },
    { ...fall, grid: { ...fall.grid, columns: 0 } },
    { ...fall, grid: { ...fall.grid, centre: [0] } },
    { ...fall, density: 0 },
    { ...fall, cover: 'snow' },
  ])
    assert.throws(() => new GroundChange({ grid: grid(40, 4), events: [bad] }), RangeError);
});

test("a moved layer (from) sinks the ground where it left and raises it where it arrived, its cover only where it grew", () => {
  // A 4 x 4 cell grid 40 m across (vertex row r, column c at r + 5 c): 3.36 kg/m^2 left the middle vertex (2, 2) and
  // arrived at the next one east (2, 3), both inside the grid.
  const at = (r, c, kg) => Object.assign(new Array(25).fill(0), { [r + 5 * c]: kg }),
    moved = {
      ...fall,
      grid: { columns: 4, rows: 4, width: 40, depth: 40, centre: [0, 0] },
      cover: 'soil',
      mass: at(2, 3, 3.36),
      from: at(2, 2, 3.36),
    },
    change = new GroundChange({ grid: grid(40, 40), events: [moved] }),
    left = change.sample(0, 0, 200),
    arrived = change.sample(10, 0, 200);
  assert.ok(Math.abs(left.change + 0.002) < 1e-12, `the middle sank 2 mm (got ${left.change})`);
  assert.ok(Math.abs(arrived.change - 0.002) < 1e-12, `the east vertex rose 2 mm (got ${arrived.change})`);
  assert.equal(left.soil, 0, 'no fresh cover where the layer left');
  assert.ok(Math.abs(arrived.soil - 0.5) < 1e-9);
  // Laid at the same steady rate, and the volume kept: what sank equals what rose.
  assert.ok(Math.abs(change.sample(0, 0, 51).change + 0.001) < 1e-12);
  let sum = 0;
  for (let x = -19.5; x < 20; x += 1) for (let z = -19.5; z < 20; z += 1) sum += change.sample(x, z, 200).change;
  assert.ok(Math.abs(sum) < 1e-12, `volume ${sum}`);
  for (const bad of [
    { ...moved, from: [1, 2, 3] },
    { ...moved, from: at(2, 2, -1) },
    { ...moved, from: at(2, 2, Number.NaN) },
  ])
    assert.throws(() => new GroundChange({ grid: grid(40, 4), events: [bad] }), RangeError);
});
