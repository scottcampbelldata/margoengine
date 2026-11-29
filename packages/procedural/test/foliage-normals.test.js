import assert from 'node:assert/strict';
import test from 'node:test';
import { generateFirSprayLevels } from '../dist/fir-sprays.js';
import { shapeFoliageNormals } from '../dist/foliage-normals.js';

const unit = (v) => {
  const l = Math.hypot(...v);
  return v.map((c) => c / l);
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at = (array, v) => [array[v * 3], array[v * 3 + 1], array[v * 3 + 2]];
const close = (a, b, label, slack = 1e-5) =>
  a.forEach((c, k) => assert.ok(Math.abs(c - b[k]) < slack, `${label}: ${a} wants ${b}`));
const mean = (list) => list.reduce((s, v) => s + v, 0) / list.length;

/** Small level leaf cards, wound both ways, at the given middles. Their normals point up. */
function cloud(centres) {
  const positions = [],
    indices = [];
  centres.forEach(([x, y, z], c) => {
    positions.push(x - 0.1, y, z - 0.1, x + 0.1, y, z - 0.1, x - 0.1, y, z + 0.1, x + 0.1, y, z + 0.1);
    const a = c * 4;
    indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3, a, a + 1, a + 2, a + 1, a + 3, a + 2);
  });
  const count = positions.length / 3;
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from({ length: count * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0)),
    uvs: new Float32Array(count * 2),
    indices: Uint32Array.from(indices),
  };
}
/** `n` points spread evenly through a ball (Fibonacci directions, cube-root radii). */
const ball = (n, centre, radius) =>
  Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n,
      side = Math.sqrt(1 - y * y),
      turn = i * 2.399963,
      r = radius * Math.cbrt(((i * 0.7548776662) % 1) + 0.001);
    return [centre[0] + r * side * Math.cos(turn), centre[1] + r * y, centre[2] + r * side * Math.sin(turn)];
  });
const unitLengths = (normals) => {
  for (let v = 0; v < normals.length / 3; v++)
    assert.ok(Math.abs(Math.hypot(...at(normals, v)) - 1) < 1e-5, `normal ${v} is a unit vector`);
};

test('foliage normals with no step set come back as they were, and the input is never written', () => {
  const [near] = generateFirSprayLevels({ height: 9, crownBase: 1, radius: 2 }),
    kept = near.normals.slice(),
    out = shapeFoliageNormals(near, {});
  assert.deepEqual(out.normals, near.normals);
  assert.notEqual(out.normals, near.normals);
  assert.equal(out.positions, near.positions);
  assert.equal(out.colors, undefined);
  shapeFoliageNormals(near, { crown: { amount: 1 }, puff: 1, up: 0.5, interior: { minimum: 0.2 } });
  assert.deepEqual(near.normals, kept);
});

test('foliage crown shapes turn each normal to the cone, ellipsoid or point they name', () => {
  const options = { height: 12, crownBase: 2, radius: 3 },
    [near] = generateFirSprayLevels({ ...options, crownNormals: 0 }),
    [fir] = generateFirSprayLevels({ ...options, crownNormals: 0.7 }),
    crown = { base: 2, top: 12, radius: 3 };
  const cone = shapeFoliageNormals(near, { crown: { ...crown, shape: 'cone', amount: 0.7 } });
  // The fir sprays' own option mixes the same cone in (it differs only for a vertex on the stem).
  for (let v = 0; v < near.positions.length / 3; v++) close(at(cone.normals, v), at(fir.normals, v), 'fir cone');
  const ellipsoid = shapeFoliageNormals(near, { crown: { ...crown, shape: 'ellipsoid', amount: 1 } }),
    point = shapeFoliageNormals(near, { crown: { ...crown, shape: 'point', anchor: 0.5, amount: 1 } });
  for (let v = 0; v < near.positions.length / 3; v++) {
    const [x, y, z] = at(near.positions, v);
    close(at(ellipsoid.normals, v), unit([x / 9, (y - 7) / 25, z / 9]), 'ellipsoid');
    close(at(point.normals, v), unit([x, y - 7, z]), 'point');
  }
});

test('the surface crown shape follows each lobe of an irregular crown', () => {
  const lobes = [
      [-3, 4, 0],
      [3, 6, 0],
    ],
    mesh = cloud(lobes.flatMap((centre) => ball(900, centre, 2))),
    surface = shapeFoliageNormals(mesh, { crown: { amount: 1, reach: 1.2 } }),
    whole = shapeFoliageNormals(mesh, { crown: { amount: 1, shape: 'ellipsoid' } });
  unitLengths(surface.normals);
  const facing = (result) => {
    const cosines = [];
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const p = at(mesh.positions, v),
        own = lobes[v < 900 * 4 ? 0 : 1],
        away = [p[0] - own[0], p[1] - own[1], p[2] - own[2]];
      if (Math.hypot(...away) > 1.5) cosines.push(dot(at(result.normals, v), unit(away)));
    }
    return mean(cosines);
  };
  const [follows, wraps] = [facing(surface), facing(whole)];
  assert.ok(follows > 0.85, `surface normals face out of their own lobe: ${follows}`);
  assert.ok(follows > wraps + 0.15, `a single ellipsoid does not: ${wraps} against ${follows}`);
});

test('foliage branches, puff and unify shape the clumps and the cards', () => {
  const mesh = cloud([
    [2, 1, 0],
    [0, 3, 2],
  ]);
  const branch = shapeFoliageNormals(mesh, { branches: { amount: 1 } });
  close(at(branch.normals, 0), unit([1.9, 0, -0.1]), 'away from the stem at the card height');
  close(at(branch.normals, 7), unit([0.1, 0, 2.1]), 'the second card has its own anchor');
  const given = shapeFoliageNormals(mesh, {
    branches: { amount: 1, groups: new Array(8).fill(0), anchors: [0, 0, 0] },
  });
  close(at(given.normals, 7), unit(at(mesh.positions, 7)), 'away from the given anchor');
  const puff = shapeFoliageNormals(mesh, { puff: 1 });
  close(at(puff.normals, 0), unit([-1, 0, -1]), 'away from the card middle');
  close(at(puff.normals, 3), unit([1, 0, 1]), 'the other corner the other way');
  const again = shapeFoliageNormals(puff, { unify: 1 });
  // The four corners average to nothing, so each keeps its own; with a lean the card takes its average.
  close(at(again.normals, 0), at(puff.normals, 0), 'no average, no change');
  const leant = shapeFoliageNormals(shapeFoliageNormals(mesh, { puff: 0.5 }), { unify: 1 });
  for (let v = 0; v < 4; v++) close(at(leant.normals, v), [0, 1, 0], 'one normal a card');
});

test('foliage lean, elevation and up bend the normals the way they name', () => {
  const mesh = cloud([[2, 1, 0]]),
    from = at(mesh.positions, 3),
    out = unit([from[0], 0, from[2]]),
    first = (options) => at(shapeFoliageNormals(mesh, options).normals, 3);
  close(first({ lean: { out: 1 } }), unit([out[0], 1, out[2]]), 'out');
  close(first({ lean: { around: 1 } }), unit([out[2], 1, -out[0]]), 'around');
  close(first({ lean: { out: 1, up: -1 } }), out, 'down to level');
  close(
    first({ elevation: [-30, 30] }),
    [out[0] * Math.cos(Math.PI / 6), 0.5, out[2] * Math.cos(Math.PI / 6)],
    'range',
  );
  close(first({ lean: { out: 1 }, up: 1 }), [0, 1, 0], 'up');
});

test('foliage smooth averages the faces at a position without cancelling a card wound both ways', () => {
  const mesh = cloud([[0, 0, 0]]);
  mesh.normals = Float32Array.from({ length: 12 }, (_, i) => [0.6, 0.8, 0][i % 3]);
  const smooth = shapeFoliageNormals(mesh, { smooth: 1 });
  for (let v = 0; v < 4; v++) close(at(smooth.normals, v), [0, 1, 0], 'the face normal on the vertex side');
});

test('foliage interior darkens the middle of the crown to its minimum and keeps the colours under it', () => {
  const mesh = cloud([...ball(600, [0, 4, 0], 2), [30, 4, 0]]);
  mesh.colors = new Float32Array((mesh.positions.length / 3) * 4).fill(0.5);
  const { colors, normals } = shapeFoliageNormals(mesh, { interior: { minimum: 0.2, full: 0.8, reach: 1 } });
  assert.deepEqual(normals, mesh.normals);
  const inner = [],
    outer = [];
  for (let v = 0; v < 600 * 4; v++) {
    const r = Math.hypot(mesh.positions[v * 3], mesh.positions[v * 3 + 1] - 4, mesh.positions[v * 3 + 2]);
    if (r < 0.5) inner.push(colors[v * 4]);
    if (r > 1.8) outer.push(colors[v * 4]);
    assert.equal(colors[v * 4 + 3], 0.5, 'alpha is kept');
  }
  assert.ok(mean(inner) < mean(outer) * 0.6, `inside ${mean(inner)} against the rim ${mean(outer)}`);
  assert.ok(Math.abs(Math.min(...inner, ...outer) - 0.1) < 1e-6, 'the minimum, times the colour under it');
  assert.ok(Math.max(...colors) <= 0.5);
});

test('foliage normals refuse values outside their ranges with RangeError', () => {
  const mesh = cloud([[1, 1, 0]]);
  for (const options of [
    { smooth: 2 },
    { puff: -0.1 },
    { up: Number.NaN },
    { stem: [Number.NaN, 0] },
    { crown: { amount: 1.5 } },
    { crown: { amount: 1, shape: 'sphere' } },
    { crown: { amount: 1, base: 3, top: 2 } },
    { crown: { amount: 1, reach: 0 } },
    { branches: { amount: 1, groups: [0] } },
    { branches: { amount: 1, groups: [0, 0, 0, 1.5] } },
    { branches: { amount: 1, anchors: [0, 0] } },
    { lean: { up: -2 } },
    { elevation: [10, -10] },
    { interior: { minimum: 0.5, full: 0 } },
    { interior: { minimum: 0.5, exponent: 0 } },
  ])
    assert.throws(() => shapeFoliageNormals(mesh, options), RangeError, JSON.stringify(options));
  assert.throws(() => shapeFoliageNormals({}, {}), TypeError);
});
