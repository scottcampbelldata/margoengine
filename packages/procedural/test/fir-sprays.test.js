import assert from 'node:assert/strict';
import test from 'node:test';
import { generateFirSprayLevels } from '../dist/fir-sprays.js';

test('fir spruce sprays preserve seeded boughs and their atlas regions through three distance levels', () => {
  const regions = [[0.2, 0.3, 0.7, 0.8]];
  const [near, middle, far] = generateFirSprayLevels({ regions });
  assert.deepEqual(generateFirSprayLevels({ regions }), [near, middle, far]);
  assert.notDeepEqual(generateFirSprayLevels({ seed: 17, regions })[0].positions, near.positions);
  assert.ok(near.indices.length > middle.indices.length && middle.indices.length > far.indices.length);

  for (const mesh of [near, middle, far]) {
    const vertices = mesh.positions.length / 3;
    assert.equal(mesh.uvs.length, vertices * 2);
    assert.equal(mesh.normals.length, vertices * 3);
    assert.ok(mesh.positions.every(Number.isFinite));
    assert.ok(mesh.indices.every((index) => index < vertices));
    assert.ok(
      mesh.uvs.every((value, i) => value >= regions[0][i % 2] - 1e-6 && value <= regions[0][(i % 2) + 2] + 1e-6),
    );
    for (let i = 0; i < mesh.normals.length; i += 3)
      assert.ok(Math.abs(Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]) - 1) < 1e-6);
  }
  // All levels start with the first primary bough: the same root and direction, its reach grown by the ring's length
  // factor (1 middle, 1.3 far) so the ring keeps the near ring's foliage area.
  const mid = (p, i) => [0, 1, 2].map((k) => (p[i + k] + p[i + 3 + k]) / 2);
  const root = mid(near.positions, 0),
    reach = mid(near.positions, 18).map((v, k) => v - root[k]);
  for (const [mesh, long] of [
    [middle, 1],
    [far, 1.3],
  ]) {
    mid(mesh.positions, 0).forEach((v, k) => assert.ok(Math.abs(v - root[k]) < 1e-5, 'same root'));
    mid(mesh.positions, 6).forEach((v, k) => assert.ok(Math.abs(v - root[k] - long * reach[k]) < 1e-4, 'same reach'));
  }
  const doubled = generateFirSprayLevels({ height: 37.28, crownBase: 11, radius: 6.58 })[0];
  assert.ok(Math.max(...doubled.positions.filter((_, i) => i % 3 === 1)) > 36);
});

test('fir sprays reject invalid dimensions, seed, or UV rectangles', () => {
  for (const options of [
    { height: 0 },
    { radius: Number.POSITIVE_INFINITY },
    { crownBase: 19 },
    { seed: -1 },
    { regions: [] },
    { regions: [[0, 0.8, 0.4, 0.7]] },
    { regions: [[0, 0, 1.1, 1]] },
  ])
    assert.throws(() => generateFirSprayLevels(options), RangeError);
});

// Above the Treeline look round 4: the far ring dropped half the sprays and kept their size, so firs seen from 700 m
// up were bare grey stems with a few cards. Each ring now covers about the near ring's foliage area.
test('fir spray rings keep the foliage area of the near ring', () => {
  const area = ({ positions, indices }) => {
    let sum = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].map((k) => positions.slice(k * 3, k * 3 + 3));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return sum;
  };
  for (const options of [{}, { height: 9, crownBase: 1.1, radius: 1.6, seed: 5 }]) {
    const [near, middle, far] = generateFirSprayLevels(options).map(area);
    assert.ok(Math.abs(middle / near - 1) < 0.12, `middle ring area ${(middle / near).toFixed(3)} of the near ring`);
    assert.ok(Math.abs(far / near - 1) < 0.15, `far ring area ${(far / near).toFixed(3)} of the near ring`);
  }
});

// Treeline look: spray normals point about 60 degrees up or more all round, so under a high sun every side of a crown
// lights alike. `crownNormals` turns them to the outward normal of the crown's cone.
/** Each triangle's vertex numbers, in ascending order. */
const corners = ({ indices }) =>
  Array.from({ length: indices.length / 3 }, (_, t) => [...indices.slice(t * 3, t * 3 + 3)].sort((a, b) => a - b));

test('crownNormals turns foliage normals to the crown cone and moves nothing else', () => {
  const options = { height: 12, crownBase: 2, radius: 3 },
    plain = generateFirSprayLevels(options);
  assert.deepEqual(generateFirSprayLevels({ ...options, crownNormals: 0 }), plain);
  const side = Math.hypot(10, 3),
    out = 10 / side,
    up = 3 / side;
  const cone = generateFirSprayLevels({ ...options, crownNormals: 1 }),
    half = generateFirSprayLevels({ ...options, crownNormals: 0.5 });
  for (const [ring, mesh] of plain.entries()) {
    for (const other of [cone[ring], half[ring]]) {
      assert.deepEqual(other.positions, mesh.positions);
      assert.deepEqual(other.uvs, mesh.uvs);
      // The same triangles; a spray whose crown normal lies on its other side is wound to face it.
      assert.deepEqual(corners(other), corners(mesh));
    }
    // Mean cosine between each normal and the way out from the stem: the side a sun lights is the side it is on.
    let before = 0,
      after = 0;
    const count = mesh.positions.length / 3;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const reach = Math.hypot(mesh.positions[i], mesh.positions[i + 2]);
      assert.ok(reach > 1e-6);
      const want = [(mesh.positions[i] / reach) * out, up, (mesh.positions[i + 2] / reach) * out],
        n = [0, 1, 2].map((k) => cone[ring].normals[i + k]);
      n.forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 1e-6, `cone normal ${n} wants ${want}`));
      const mixed = [0, 1, 2].map((k) => (mesh.normals[i + k] + want[k]) / 2),
        length = Math.hypot(...mixed);
      mixed.forEach((v, k) => assert.ok(Math.abs(half[ring].normals[i + k] - v / length) < 1e-6));
      before += (mesh.normals[i] * mesh.positions[i] + mesh.normals[i + 2] * mesh.positions[i + 2]) / reach / count;
      after += (n[0] * mesh.positions[i] + n[2] * mesh.positions[i + 2]) / reach / count;
    }
    assert.ok(before < after / 2, `spray normals lean outward far less than the cone: ${before} against ${after}`);
    assert.ok(Math.abs(after - out) < 1e-6, `cone normals lean outward by the cone's ${out}: ${after}`);
  }
  for (const crownNormals of [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, '1'])
    assert.throws(() => generateFirSprayLevels({ crownNormals }), RangeError);
});
// KB-PROCEDURAL-FIRMIDDLE1: the middle ring kept one side arm a bough and grew the main spray to the near ring's area,
// but the main spray lies near flat and the arms are the rolled cards a side camera sees, so seen level the middle ring
// was thinner than the near one. Its side-on area (each card's area times the horizontal part of its normal,
// the mean over a turn of a level camera's projected area up to 2 / pi) measured 0.856 to 0.875 of the near ring's; with
// every spray kept as one plane it is 0.965, and textured with the fir atlas seen level it covers 0.99 of the near
// ring's pixels at 200 pixels tall and 0.97 at 80 (0.93 and 0.74 before).
test("the middle fir ring shows a level camera the near ring's side-on foliage area", () => {
  const measure = ({ positions: p, indices: ix }) => {
    let side = 0,
      all = 0;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3,
        b = ix[t + 1] * 3,
        c = ix[t + 2] * 3,
        ux = p[b] - p[a],
        uy = p[b + 1] - p[a + 1],
        uz = p[b + 2] - p[a + 2],
        vx = p[c] - p[a],
        vy = p[c + 1] - p[a + 1],
        vz = p[c + 2] - p[a + 2],
        nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      side += Math.hypot(nx, nz) / 2;
      all += Math.hypot(nx, ny, nz) / 2;
    }
    return { side, all };
  };
  for (const options of [{}, { crownBase: 1.1 }, { height: 9, crownBase: 2.1, radius: 1.72, seed: 7 }]) {
    const [near, middle] = generateFirSprayLevels(options).map(measure);
    assert.ok(middle.side / near.side > 0.93, `middle side-on area ${(middle.side / near.side).toFixed(3)} of near`);
    assert.ok(Math.abs(middle.all / near.all - 1) < 0.03, `middle area ${(middle.all / near.all).toFixed(3)} of near`);
  }
});
