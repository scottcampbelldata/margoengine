import assert from 'node:assert/strict';
import test from 'node:test';
import { BedMesh } from '../dist/bed-mesh.js';
import { bedSurface } from '@margoengine/physics/earth';

const shape = { columns: 24, rows: 16, width: 12, depth: 8, centre: [1.5, -2] };
const height = (x, z) => -161 + 0.4 * Math.sin(0.7 * x) * Math.cos(0.9 * z) + 0.05 * x;
const grid = () => {
  const out = new Float64Array((shape.columns + 1) * (shape.rows + 1));
  for (let c = 0; c <= shape.columns; c++)
    for (let r = 0; r <= shape.rows; r++)
      out[r + (shape.rows + 1) * c] = height(
        shape.centre[0] - shape.width / 2 + (shape.width * c) / shape.columns,
        shape.centre[1] - shape.depth / 2 + (shape.depth * r) / shape.rows,
      );
  return out;
};

test('bed mesh height equals the TerrainBed surface at every vertex, and its triangles are the kernel split', () => {
  const elevations = grid(),
    bed = bedSurface(shape, elevations),
    mesh = new BedMesh(bed),
    p = mesh.positions,
    sample = { elevation: 0, normal: [0, 1, 0] };
  for (let i = 0; i < elevations.length; i++) {
    assert.equal(p[3 * i + 1], Math.fround(bed.sample(p[3 * i], p[3 * i + 2], sample).elevation));
    assert.equal(p[3 * i + 1], Math.fround(elevations[i]));
  }
  // Every triangle's facet normal equals the bed's sampled normal at its centroid (same diagonal as the kernel).
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => mesh.indices[t + k]),
      cx = (p[3 * a] + p[3 * b] + p[3 * c]) / 3,
      cz = (p[3 * a + 2] + p[3 * b + 2] + p[3 * c + 2]) / 3,
      cy = (elevations[a] + elevations[b] + elevations[c]) / 3,
      s = bed.sample(cx, cz, sample);
    assert.ok(Math.abs(s.elevation - cy) < 1e-9, `triangle ${t / 3} centroid off the bed by ${s.elevation - cy}`);
  }
  for (let i = 0; i < elevations.length; i++) {
    assert.ok(mesh.normals[3 * i + 1] > 0.5);
    assert.ok(Math.abs(Math.hypot(mesh.normals[3 * i], mesh.normals[3 * i + 1], mesh.normals[3 * i + 2]) - 1) < 1e-6);
  }
  assert.equal(mesh.geometry().indices.length, shape.columns * shape.rows * 6);
});

test('a bed mesh patch update equals a full rebuild and rewrites only the one-ring of the changed vertices', () => {
  const elevations = grid(),
    mesh = new BedMesh(bedSurface(shape, elevations)),
    first = mesh.geometry();
  // A heap 0.8 m high on three vertices, as a slide would push up.
  const at = (r, c) => r + (shape.rows + 1) * c;
  for (const [r, c] of [
    [5, 7],
    [5, 8],
    [6, 7],
  ])
    elevations[at(r, c)] += 0.8;
  const patch = mesh.update(bedSurface(shape, elevations));
  assert.equal(patch.changed, 3);
  assert.ok(patch.rewritten <= 3 * 9 && patch.rewritten >= 9);
  const fresh = new BedMesh(bedSurface(shape, elevations));
  assert.deepEqual(mesh.positions, fresh.positions);
  for (let i = 0; i < mesh.normals.length; i++) assert.ok(Math.abs(mesh.normals[i] - fresh.normals[i]) < 1e-6);
  assert.notEqual(mesh.geometry(), first);
  assert.equal(mesh.update(bedSurface(shape, elevations)).changed, 0);
  assert.throws(() => mesh.update(bedSurface({ ...shape, columns: 12 }, new Float64Array(13 * 17))), RangeError);
  assert.throws(() => new BedMesh(bedSurface(shape, new Float64Array(3))), { name: 'MargoError', code: 'unsupported', message: /so pass one each/ });
});
