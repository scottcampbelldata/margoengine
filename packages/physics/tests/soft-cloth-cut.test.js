// A woven sheet cut to an outline (KB-SOFT-DISKDRAPE1): `SoftBodyDesc.cloth(..., inside)` keeps the cells whose centre the
// outline accepts, with their threads, so a round cloth is still woven: threads that hold their length and a shear a thousand
// times softer. Laid on a round table its overhang falls and folds. The same outline as a triangle mesh (`trimesh`) holds
// every edge at its length, 3V - 3 - b rigid rows on 3V coordinates, which leaves it only folds along its own mesh lines
// (the locking of inextensible triangle meshes, Goldenthal et al. 2007, section 3): it stayed flat.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { FABRICS, SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const R = 0.15,
  TABLE = 0.09,
  THICK = 0.002,
  round = (x, _y, z) => Math.hypot(x, z) < R,
  // Gürarda and Çeven's lightest viscose (P6): 104 g/m^2, bending 0.00767 gf cm^2/cm.
  fabric = { ...FABRICS.cottonShirting, bending: { warp: 0.00767, weft: 0.00767 }, arealDensity: 0.104 },
  disk = (n) => {
    const d = (2 * R) / (n - 1);
    return SoftBodyDesc.cloth([-R, THICK + 0.001, -R], [d, 0, 0], [0, 0, d], n, n, round)
      .setFabric(fabric)
      .setParticleRadius(THICK);
  },
  laid = async (n, solver) => {
    const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 });
    // The table's top is at y = 0.
    physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.01, 0],
      colliders: { shape: 'cylinder', radius: TABLE, halfHeight: 0.01, friction: 0.5 },
    });
    const soft = await SoftBodies.attach(physics),
      desc = disk(n);
    if (solver) desc.setSolver(solver);
    return { physics, cloth: soft.create(desc) };
  },
  shape = (cloth) => {
    const p = cloth.particlePositions();
    let low = Infinity,
      high = -Infinity,
      reach = 0,
      centre = 0,
      near = Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const r = Math.hypot(p[i], p[i + 2]);
      low = Math.min(low, p[i + 1]);
      high = Math.max(high, p[i + 1]);
      reach = Math.max(reach, r);
      if (r < near) [near, centre] = [r, p[i + 1]];
    }
    return { low, high, reach, centre };
  };

test('a cut sheet keeps the cells inside its outline, weighs what they weigh and has no grid', async () => {
  const n = 13,
    d = (2 * R) / (n - 1);
  let cells = 0;
  for (let i = 0; i + 1 < n; i++)
    for (let j = 0; j + 1 < n; j++) if (round(-R + (i + 0.5) * d, 0, -R + (j + 0.5) * d)) cells++;
  const physics = new Physics(null, { gravity: [0, 0, 0] }),
    soft = await SoftBodies.attach(physics),
    cloth = soft.create(disk(n));
  assert.ok(cells > 0 && cells < (n - 1) ** 2, 'the outline cuts the sheet');
  assert.equal(cloth.triangles().length, cells * 6, 'two triangles a kept cell');
  assert.ok(cloth.masses.length < n * n, 'the corners are gone');
  assert.equal(cloth.grid, null, 'a cut sheet is not a whole grid');
  const mass = cloth.masses.reduce((a, b) => a + b, 0),
    expected = fabric.arealDensity * cells * d * d;
  assert.ok(Math.abs(mass - expected) < 1e-6 * expected, `the kept cells' weight: ${mass} against ${expected}`);
  const { reach } = shape(cloth);
  assert.ok(reach < R + d, `no particle past a cell of the outline: ${reach}`);
  // An outline that accepts every cell is the whole sheet.
  const whole = soft.create(SoftBodyDesc.cloth([1, 0, 0], [d, 0, 0], [0, 0, d], n, n, () => true)),
    plain = soft.create(SoftBodyDesc.cloth([2, 0, 0], [d, 0, 0], [0, 0, d], n, n));
  assert.equal(whole.masses.length, plain.masses.length);
  assert.deepEqual(Array.from(whole.triangles()), Array.from(plain.triangles()));
  assert.deepEqual(Array.from(whole.masses), Array.from(plain.masses));
  assert.throws(
    () => SoftBodyDesc.cloth([0, 0, 0], [d, 0, 0], [0, 0, d], n, n, () => false),
    /no cells/,
    'an outline that keeps nothing is refused',
  );
});

for (const [solver, n, steps] of [
  [undefined, 11, 15],
  ['vertex-block', 13, 90],
])
  test(`a round cloth laid on a round table drapes over its rim (${solver ?? 'the exact solve'})`, {
    timeout: 240_000,
  }, async () => {
    const { physics, cloth } = await laid(n, solver),
      before = shape(cloth);
    for (let i = 0; i < steps; i++) physics.step();
    const after = shape(cloth);
    // 6 cm of cloth overhang the table. A sheet that cannot shear stays flat (it was at 2 mm and stayed there).
    assert.ok(after.low < -0.02, `the overhang fell below the table top: ${after.low} m`);
    assert.ok(Math.abs(after.centre - THICK) < 1e-3, `the middle lies on the table: ${after.centre} m`);
    assert.ok(after.high < 0.012, `nothing was thrown up: ${after.high} m`);
    // The rim comes in as it folds down, and the threads hold: nothing lies further out than it started.
    assert.ok(after.reach < before.reach, `the rim came in: ${after.reach} from ${before.reach}`);
    for (const v of cloth.particlePositions()) assert.ok(Number.isFinite(v));
  });
