// What a blast does to trees (blast-damage.ts): the forest wind risk model's turning moment coefficient (Hale et al.
// 2015) under the blast's dynamic pressure, against the green wood's breaking moment and the measured anchorage.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anchorageMoment,
  BLAST_TREES,
  blastFate,
  blastTurningMoment,
  breakingMoment,
  criticalBlast,
} from '../dist/view.js';

const RHO = 1.2226;

test("the turning moment coefficient's own critical wind: u = sqrt(M_crit / (1.136 x 111.7 dbh^2 h)), the blast's q = rho u^2 / 2", () => {
  // Hale et al. (2015), eqs 9 to 12: TC = 111.7 dbh^2 h, M = 1.136 TC u(h)^2; at the critical moment the wind's speed is
  // the critical wind speed, and the blast that fells the tree is the dynamic pressure of that wind.
  for (const [name, tree] of Object.entries(BLAST_TREES)) {
    const { pressure, fate } = criticalBlast(tree),
      M =
        fate === 'broken' ? breakingMoment(tree.mor, tree.dbh) : anchorageMoment(tree.anchorage, tree.dbh, tree.height),
      u = Math.sqrt(M / (1.136 * 111.7 * tree.dbh ** 2 * tree.height));
    assert.ok(Math.abs(pressure - 0.5 * RHO * u * u) < 1e-9 * pressure, name);
    assert.ok(Math.abs(blastTurningMoment(tree.dbh, tree.height, pressure) - M) < 1e-6 * M, name);
    // The model's critical winds lie in the 20 to 40 m/s its critical wind speeds generally span (Hale et al. 2015).
    assert.ok(u > 15 && u < 45, `${name}: ${u} m/s`);
  }
});

test("the green wood breaks at (pi / 32) MOR f_knot dbh^3: oak's 61.6 MPa, f_knot within its published 0.8 to 1", () => {
  const oak = BLAST_TREES.oak;
  assert.equal(oak.mor, 61.6e6);
  assert.ok(Math.abs(breakingMoment(oak.mor, 0.54) - (Math.PI / 32) * 61.6e6 * 0.9 * 0.54 ** 3) < 1e-6);
  assert.ok(breakingMoment(oak.mor, 0.54, 0.8) < breakingMoment(oak.mor, 0.54, 1));
  assert.throws(() => breakingMoment(oak.mor, 0.54, 0.75), RangeError);
  // Ash's green value is derived: 103.6 MPa at 12 % times white ash's green to 12 % ratio, 66,000 / 106,000.
  assert.ok(Math.abs(BLAST_TREES.ash.mor - 103.6e6 * (66000 / 106000)) < 1);
});

test("ash's measured anchorage (Detter et al. 2023, Fig. 1): about 75, 145 and 203 kNm at dbh^2 h 2.5, 5 and 7.3 m^3, and it uproots first", () => {
  const { anchorage } = BLAST_TREES.ash,
    at = (size) => anchorageMoment(anchorage, 1, size);
  for (const [size, read] of [
    [2.5, 75e3],
    [5, 145e3],
    [7.3, 203e3],
  ])
    assert.ok(Math.abs(at(size) / read - 1) < 0.1, `${size} m^3: ${at(size)} N m against ${read} read`);
  // At its reference size (dbh 0.34 m, 25 m) the root plate gives well before the stem: it is uprooted.
  assert.equal(criticalBlast(BLAST_TREES.ash).fate, 'uprooted');
  assert.equal(criticalBlast(BLAST_TREES.oak).fate, 'broken');
});

test('a tree falls at its critical pressure, stands just under it; a species with no data stands', () => {
  for (const tree of Object.values(BLAST_TREES))
    for (const scale of [0.5, 1, 1.5]) {
      const { pressure, fate } = criticalBlast(tree, scale);
      assert.equal(blastFate(tree, pressure * 1.001, scale), fate);
      assert.equal(blastFate(tree, pressure * 0.999, scale), 'standing');
    }
  // Scaled alike in dbh and height, a stem's breaking moment and its load both grow as the scale cubed, so breaking needs
  // the same pressure at any size; an ash's anchorage saturates with size (Detter et al.), so a big ash goes sooner.
  const oak = [0.5, 1, 2].map((s) => criticalBlast(BLAST_TREES.oak, s).pressure);
  assert.ok(Math.abs(oak[0] / oak[2] - 1) < 1e-9);
  assert.ok(criticalBlast(BLAST_TREES.ash, 1.5).pressure < criticalBlast(BLAST_TREES.ash, 1).pressure);
  assert.equal(blastFate(undefined, 1e6), 'standing');
  assert.throws(() => blastTurningMoment(0.3, 20, -1), RangeError);
});

test('a bad blast or stem throws a coded RangeError that links to its help (errors page)', () => {
  for (const bad of [
    () => blastTurningMoment(0.3, 20, -1),
    () => blastTurningMoment(0, 20, 1000),
    () => breakingMoment(0, 0.5),
    () => criticalBlast(BLAST_TREES.oak, 0),
  ])
    assert.throws(bad, (e) => e instanceof RangeError && /margoengine\.com\/errors#biomes/.test(e.message));
});

test("a root plate is Štofko's: its width from the stem's diameter, its depth set by how wet the soil is", async () => {
  // Štofko 2010, Table 5: AWrp = 208.291 + 5.016 dbh (cm, R^2 0.23); Trp waterlogged = 27.212 + 0.232 dbh - 0.797 CW
  // (CW at its site's 5.13 m mean), well drained 83.939 + 0.908 dbh. Table 3's means: 409 and 421 cm wide, 31 and 122 cm
  // deep at mean dbh 32 and 42 cm.
  const { rootPlateSize } = await import('../dist/view.js'),
    wet = rootPlateSize(0.3198, 'waterlogged'),
    dry = rootPlateSize(0.4232, 'well-drained');
  assert.ok(Math.abs(2 * wet.radius - 3.68) < 0.01 && Math.abs(2 * dry.radius - 4.21) < 0.01);
  assert.ok(Math.abs(wet.thickness - 0.305) < 0.01, `the waterlogged mean, 31 cm: ${wet.thickness}`);
  assert.ok(Math.abs(dry.thickness - 1.224) < 0.01, `the well-drained mean, 122 cm: ${dry.thickness}`);
  // A 54 cm oak on wet clay: a plate 4.8 m across and 0.36 m deep; wider with the stem, deeper in drained soil.
  const oak = rootPlateSize(0.54, 'waterlogged');
  assert.ok(Math.abs(oak.radius - 2.396) < 0.001 && Math.abs(oak.thickness - 0.357) < 0.001);
  assert.ok(rootPlateSize(0.6).radius > rootPlateSize(0.3).radius);
  assert.ok(rootPlateSize(0.4, 'well-drained').thickness > rootPlateSize(0.4, 'waterlogged').thickness);
  assert.throws(() => rootPlateSize(0), RangeError);
  assert.throws(() => rootPlateSize(0.3, 'sandy'), RangeError);
});
