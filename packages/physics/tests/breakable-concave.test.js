// @margoengine/physics/breakable (BREAK-01, X-41): a concave mesh breaks as itself, through its convex decomposition.
import assert from 'node:assert/strict';
import test from 'node:test';
import { convexDecomposition } from '../dist/decomposition.js';
import { Physics } from '../dist/index.js';
import { BreakableWorld, createPolyhedraFromDecomposition, voronoiFractureDecomposition } from '../dist/breakable.js';

await Physics.load();

/** The corners of a box, as a decomposition part. */
function boxPart(min, max) {
  const points = [];
  for (const x of [min[0], max[0]])
    for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) points.push(x, y, z);
  return { shape: 'convexHull', points: new Float32Array(points) };
}

/** An L of volume 3 (hull 3.5): a 2 x 1 x 1 foot and a 1 x 1 x 1 post on its left end, meeting on a unit square at y = 1. */
const L = {
  shape: 'convexDecomposition',
  parts: [boxPart([0, 0, 0], [2, 1, 1]), boxPart([0, 1, 0], [1, 2, 1])],
  concavity: [0, 0],
};

/** The same L as a closed triangle mesh. */
function lMesh() {
  const outline = [
    [0, 0],
    [2, 0],
    [2, 1],
    [1, 1],
    [1, 2],
    [0, 2],
  ];
  const vertices = [];
  for (const z of [0, 1]) for (const [x, y] of outline) vertices.push(x, y, z);
  const indices = [];
  for (const [a, b, c] of [
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 5],
    [3, 4, 5],
  ]) {
    indices.push(a + 6, b + 6, c + 6); // the cap at z = 1, facing +z
    indices.push(c, b, a); // the cap at z = 0, facing -z
  }
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    indices.push(i, j, j + 6, i, j + 6, i + 6);
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) };
}

/** True for a bond whose two cells are on the two sides of the plane y = 1 where the parts meet. */
const acrossParts = (cells, bond) => cells[bond.cellA].centroid[1] < 1 !== cells[bond.cellB].centroid[1] < 1;

test('a concave L breaks into cells of the L, not its hull: exact volume, an empty notch, and bonds across the parts', () => {
  let whole = 0;
  for (const pattern of ['uniform', 'brick', 'radial'])
    for (let seed = 1; seed <= 6; seed++) {
      const { cells, adjacencies } = voronoiFractureDecomposition(L, { cellCount: 24, seed, pattern, density: 2 });
      const volume = cells.reduce((sum, c) => sum + c.volume, 0);
      // The parts are boxes with float32-exact corners, so the cells' volume is the L's, 3, to rounding, less the cells
      // the clipper drops as too small to be a body: under 1e-6 of their part's volume each (2 m3 at most), and no more of
      // them than sites. Its hull holds 3.5.
      assert.ok(
        volume < 3 + 1e-9 && volume > 3 - 24 * 2e-6,
        `${pattern} seed ${seed}: the cells hold ${volume} m3 of 3`,
      );
      assert.ok(Math.abs(cells.reduce((sum, c) => sum + c.mass, 0) - 2 * volume) < 1e-9);
      cells.forEach((cell, i) => {
        assert.equal(cell.index, i);
        // No cell reaches into the notch (x > 1 and y > 1), which the hull would fill.
        assert.ok(!(cell.boundsMax[0] > 1 + 1e-9 && cell.boundsMax[1] > 1 + 1e-9), `cell ${i} is in the notch`);
      });
      // The parts meet on the unit square y = 1, 0 < x < 1: the bonds across it share out exactly its area, 1 m2.
      const across = adjacencies.filter((bond) => acrossParts(cells, bond));
      assert.ok(across.length >= 1);
      const area = across.reduce((sum, bond) => sum + bond.area, 0);
      // A dropped cell takes its share of the square with it, so the area is exact in the runs that dropped none.
      assert.ok(area < 1 + 1e-9, `${pattern} seed ${seed}: the bonds across the parts cover ${area} m2 of 1`);
      if (Math.abs(volume - 3) < 1e-9) {
        whole++;
        assert.ok(
          Math.abs(area - 1) < 1e-9,
          `${pattern} seed ${seed}: the bonds across the parts cover ${area} m2 of 1`,
        );
      }
      for (const bond of across) {
        assert.ok(Math.abs(bond.centroid[1] - 1) < 1e-9 && bond.centroid[0] > 0 && bond.centroid[0] < 1);
        assert.ok(Math.abs(Math.abs(bond.normal[1]) - 1) < 1e-9);
        assert.ok(bond.cellA < bond.cellB);
      }
    }
  assert.ok(whole >= 9, `only ${whole} of 18 runs kept every cell`);
});

test('the faces where the parts meet are marked interior, the rest stay exterior', () => {
  const [foot, post] = createPolyhedraFromDecomposition(L);
  // The post's whole bottom lies on the foot: interior. The foot's top is half covered (1 m2 of 2): not over half, exterior.
  const bottom = post.faces.filter((f) => f.normal[1] < -0.5);
  assert.equal(bottom.length, 1);
  assert.equal(bottom[0].interior, true);
  assert.equal(post.faces.filter((f) => f.interior).length, 1);
  assert.equal(foot.faces.filter((f) => f.interior).length, 0);
});

test('a real mesh: convexDecomposition of an L prism breaks as the L, and the same seed gives the same cells', () => {
  const parts = convexDecomposition(lMesh(), { seed: 1 });
  assert.ok(parts.parts.length >= 2, 'an L is not convex');
  const a = voronoiFractureDecomposition(parts, { cellCount: 20, seed: 3 });
  const b = voronoiFractureDecomposition(parts, { cellCount: 20, seed: 3 });
  const volume = a.cells.reduce((sum, c) => sum + c.volume, 0);
  // The cells fill the parts' hulls. A part's reported concavity c (a share of the mesh's largest side, 2 m) is at least
  // 0.3 of the radius of the ball holding the volume its hull adds, so a part adds at most 4/3 pi (2 c / 0.3)^3: the
  // cells hold the mesh's 3 m3 to that, and well under the hull's 3.5.
  const added = parts.concavity.reduce((sum, c) => sum + (4 / 3) * Math.PI * ((2 * c) / 0.3) ** 3, 0);
  assert.ok(volume > 3 - 20 * 2e-6 && volume <= 3 + added + 1e-6, `the cells hold ${volume} m3, 3 to ${3 + added}`);
  assert.ok(3 + added < 3.25, `the bound ${3 + added} tells the L from its hull`);
  assert.deepEqual(
    a.cells.map((c) => c.volume),
    b.cells.map((c) => c.volume),
  );
  assert.deepEqual(a.adjacencies, b.adjacencies);
});

test('a concave breakable body weighs what the mesh weighs, and breaks where its parts meet into the two parts', () => {
  const density = 2400;
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const breakable = new BreakableWorld(physics, { debrisLifetime: Infinity });
  const body = breakable.add(null, {
    parts: L,
    density,
    cellCount: 16,
    seed: 2,
    // Weak only where the parts meet, so the L can only come apart there.
    bondStrengthFn: (bond) => (Math.abs(bond.centroid[1] - 1) < 1e-6 && Math.abs(bond.normal[1]) > 0.99 ? 1 : 1e9),
  });
  assert.ok(Math.abs(body.body.mass - 3 * density) / (3 * density) < 1e-6, `the intact L weighs ${body.body.mass} kg`);
  // A ray down the notch misses the L (its hull would stop it at y = 1.5).
  const hit = physics.raycast([1.5, 3, 0.5], [0, -1, 0]);
  assert.ok(hit && Math.abs(hit.point[1] - 1) < 1e-3, `the ray lands on the foot at y = 1, not ${hit?.point[1]}`);

  body.applyImpact([0.5, 1, 0.5], 1e4, 5);
  const masses = body.bodies.map((b) => b.mass).sort((x, y) => x - y);
  assert.equal(masses.length, 2, `the L came apart into ${masses.length} pieces`);
  assert.ok(Math.abs(masses[0] - density) / density < 1e-6, `the post weighs ${masses[0]} kg`);
  assert.ok(Math.abs(masses[1] - 2 * density) / density < 1e-6, `the foot weighs ${masses[1]} kg`);
  for (let i = 0; i < 120; i++) physics.step(1 / 60);
  for (const b of physics.bodies) for (const x of [...b.position, ...b.linearVelocity]) assert.ok(Number.isFinite(x));
  breakable.dispose();
  physics.dispose();
});

test('parts that are not a decomposition are refused with a coded error', () => {
  const physics = new Physics(null);
  const breakable = new BreakableWorld(physics);
  for (const parts of [{}, { shape: 'convexDecomposition', parts: [] }, { shape: 'convexHull', points: [] }])
    assert.throws(
      () => breakable.add(null, { parts }),
      (error) => error.code === 'unsupported' && /convexDecomposition\(mesh\)/.test(error.message),
    );
  breakable.dispose();
  physics.dispose();
});
