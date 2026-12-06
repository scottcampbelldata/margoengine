// TexturedScatter's distance LOD bookkeeping (KB-SCATTER-TEXTUREDLOD1): screen-size bands, the placement grid and
// stable slots, against closed forms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bandEnd, CellSlots, lodBand, PlacementCells, placementOf } from '../src/textured-cells.ts';

const at = (x, y, z, s = 1) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, z, 1];
/** A 20 x 20 grid of unit copies 2 m apart, from (0, 0, 0) to (38, 0, 38). */
const grid = (scale = () => 1) =>
  new Float32Array(Array.from({ length: 400 }, (_, i) => at((i % 20) * 2, 0, Math.floor(i / 20) * 2, scale(i))).flat());

test('lodBand: whole up to the pixel threshold, imposter past the band, linear between', () => {
  // r = 1, s = 1, footprint 0.01 m per metre, 50 rows: the copy covers 50 rows at d = 2 / (0.01 * 50) = 4 m.
  assert.equal(lodBand(3, 1, 1, 0.01, 50, 0.25), 0);
  assert.equal(lodBand(4, 1, 1, 0.01, 50, 0.25), 0);
  assert.ok(Math.abs(lodBand(4.5, 1, 1, 0.01, 50, 0.25) - 0.5) < 1e-12);
  assert.equal(lodBand(5, 1, 1, 0.01, 50, 0.25), 1);
  assert.equal(lodBand(50, 1, 1, 0.01, 50, 0.25), 1);
  // Twice the scale reaches twice as far.
  assert.ok(Math.abs(lodBand(9, 2, 1, 0.01, 50, 0.25) - 0.5) < 1e-12);
  assert.ok(Math.abs(bandEnd(1, 1, 0.01, 50, 0.25) - 5) < 1e-12);
  assert.equal(bandEnd(1, 1, 0, 50, 0.25), Infinity);
  assert.deepEqual(placementOf([0, 0, 3, 0, 2, 0, 0, 0, 0, 0, 1, 0, 7, 8, 9, 1]), [7, 8, 9, 3]);
});

test('PlacementCells bins every copy once, in placement order within a cell, with its height and scale range', () => {
  const cells = new PlacementCells(grid((i) => 1 + (i % 3)));
  assert.equal(cells.copies.length, 400);
  assert.deepEqual(
    [...cells.copies].sort((a, b) => a - b),
    Array.from({ length: 400 }, (_, i) => i),
  );
  assert.ok(cells.nx * cells.nz >= 25 && cells.nx <= 256 && cells.nz <= 256);
  for (let c = 0; c < cells.nx * cells.nz; c++)
    for (let k = cells.start[c]; k < cells.start[c + 1]; k++) {
      const i = cells.copies[k],
        x = cells.places[i * 4],
        z = cells.places[i * 4 + 2];
      assert.ok(k === cells.start[c] || cells.copies[k - 1] < i);
      assert.equal(Math.floor((x - cells.minX) / cells.side) + Math.floor((z - cells.minZ) / cells.side) * cells.nx, c);
      assert.ok(cells.scale[c] >= cells.places[i * 4 + 3]);
      assert.equal(cells.low[c], 0);
    }
});

test('near cells hold every copy that is not past its band, and the slots count matches a closed form', () => {
  const cells = new PlacementCells(grid()),
    eye = [19, 1.5, 19],
    // 1 m bounding radius, footprint 0.002, 64 rows, band 0.25: band end 2 * 1.25 / (0.002 * 64) = 19.53 m.
    reach = (s) => bandEnd(s, 1, 0.002, 64, 0.25),
    near = cells.near(eye, reach),
    inside = new Set(near.flatMap((c) => [...cells.copies.subarray(cells.start[c], cells.start[c + 1])]));
  let whole = 0,
    fade = 0,
    far = 0;
  for (let i = 0; i < 400; i++) {
    const [x, y, z] = cells.places.subarray(i * 4, i * 4 + 3),
      t = lodBand(Math.hypot(x - eye[0], y - eye[1], z - eye[2]), 1, 1, 0.002, 64, 0.25);
    if (t < 1) assert.ok(inside.has(i), `copy ${i} at band ${t} is outside the near cells`);
    if (t === 0) whole++;
    else if (t < 1) fade++;
    else far++;
  }
  // Whole within 15.625 m of the eye (1.5 m up): copies on the 2 m lattice within sqrt(15.625^2 - 1.5^2) = 15.55 m.
  let closed = 0;
  for (let i = 0; i < 400; i++)
    if (Math.hypot((i % 20) * 2 - 19, Math.floor(i / 20) * 2 - 19) <= Math.sqrt(15.625 ** 2 - 2.25)) closed++;
  assert.equal(whole, closed);
  assert.ok(fade > 0 && far > 0 && whole + fade + far === 400);
  assert.ok(inside.size < 400);
});

test('slots stay put for copies that stay near; cells that leave free theirs for the next', () => {
  const cells = new PlacementCells(grid()),
    slots = new CellSlots(cells, 4),
    reach = (s) => bandEnd(s, 1, 0.002, 64, 0.25);
  const first = slots.update(cells.near([0, 1.5, 0], reach));
  assert.ok(first.grown && slots.capacity >= slots.used);
  const before = Int32Array.from(slots.slotOf),
    second = slots.update(cells.near([4, 1.5, 0], reach));
  for (let i = 0; i < 400; i++)
    if (before[i] >= 0 && slots.slotOf[i] >= 0) assert.equal(slots.slotOf[i], before[i], `copy ${i} moved slot`);
  for (const slot of second.changed) {
    const copy = slots.copyAt[slot];
    assert.ok(copy === -1 || slots.slotOf[copy] === slot);
  }
  // Every slot in use maps back to its copy, and no two copies share one.
  const seen = new Set();
  for (let i = 0; i < 400; i++)
    if (slots.slotOf[i] >= 0) {
      assert.equal(slots.copyAt[slots.slotOf[i]], i);
      assert.ok(!seen.has(slots.slotOf[i]));
      seen.add(slots.slotOf[i]);
    }
  // Far away, every slot frees; coming back reuses them without growing.
  const used = slots.used;
  slots.update([]);
  assert.ok(slots.slotOf.every((s) => s === -1));
  const back = slots.update(cells.near([0, 1.5, 0], reach));
  assert.equal(back.grown, false);
  assert.equal(slots.used, used);
});
