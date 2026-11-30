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
