// Cells graded toward a point (P8, SOFT-04 and SOFT-06, point 2): `SoftBodyDesc.volume(mesh, {tier: 'cells', refine})`.
//
// The lattice is stuffed in space stretched radially about `refine.at` and mapped back (soft-stuffing.ts,
// `radialGrading`), so cells are refine.cellSize across at the point and grow by `growth` a metre to the volume's
// cellSize. Checked on a ball refined at its lowest point to a quarter of its cells: the cells within a sixth of a
// cell of the point have a quarter of the uniform mesh's mean edge (measured 0.26; the bound, 20%, is the spread of a
// lattice cell's own edges, the cube side against sqrt(3)/2 of it, and of the cut cells at the surface), the cells
// fill the ball at least as closely as the uniform mesh does (both are short of it by the stuffing's chordal error,
// 1.6% and 1.2% measured), and every cell keeps its handedness.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MargoError } from '@margoengine/math/errors';
import { SoftBodyDesc } from '../dist/soft.js';

const R = 0.0125;

function sphere(r, w, h) {
  const positions = [0, r, 0],
    indices = [],
    at = (ix, iy) => (iy === 0 ? 0 : iy === h ? 1 + (h - 1) * w : 1 + (iy - 1) * w + (ix % w));
  for (let iy = 1; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const phi = (2 * Math.PI * ix) / w,
        th = (Math.PI * iy) / h;
      positions.push(-r * Math.cos(phi) * Math.sin(th), r * Math.cos(th), r * Math.sin(phi) * Math.sin(th));
    }
  positions.push(0, -r, 0);
  for (let iy = 0; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const [a, b, c, d] = [at(ix + 1, iy), at(ix, iy), at(ix, iy + 1), at(ix + 1, iy + 1)];
      if (iy !== 0) indices.push(a, b, d);
      if (iy !== h - 1) indices.push(b, c, d);
    }
  return { positions, indices };
}

/** Each cell's signed volume, its centre's distance from `at` and its mean edge length. */
function cells(desc, at) {
  const p = desc.positions,
    c = desc.cells,
    out = [];
  const v = (i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
  const sub = (a, b) => a.map((x, k) => x - b[k]);
  for (let t = 0; t < c.length; t += 4) {
    const [a, b, d, e] = [c[t], c[t + 1], c[t + 2], c[t + 3]].map(v);
    const [u, w, z] = [sub(b, a), sub(d, a), sub(e, a)];
    const volume =
      (u[0] * (w[1] * z[2] - w[2] * z[1]) - u[1] * (w[0] * z[2] - w[2] * z[0]) + u[2] * (w[0] * z[1] - w[1] * z[0])) /
      6;
    const centre = [0, 1, 2].map((k) => (a[k] + b[k] + d[k] + e[k]) / 4);
    const pairs = [
      [a, b],
      [a, d],
      [a, e],
      [b, d],
      [b, e],
      [d, e],
    ];
    const edge = pairs.reduce((s, [x, y]) => s + Math.hypot(...sub(x, y)), 0) / 6;
    out.push({ volume, distance: Math.hypot(...sub(centre, at)), edge });
  }
  return out;
}

const SIZE = (2 * R) / 8,
  AT = [0, -R, 0];

test('a ball refined at its lowest point has quarter-size cells there and still fills the ball', () => {
  const uniform = cells(SoftBodyDesc.volume(sphere(R, 192, 96), { tier: 'cells', cellSize: SIZE }), AT);
  const graded = cells(
    SoftBodyDesc.volume(sphere(R, 192, 96), { tier: 'cells', cellSize: SIZE, refine: { at: AT, cellSize: SIZE / 4 } }),
    AT,
  );
  assert.ok(
    graded.every((cell) => cell.volume > 0),
    'every cell keeps its handedness',
  );
  const mean = (list) => list.reduce((s, cell) => s + cell.edge, 0) / list.length;
  const near = mean(graded.filter((cell) => cell.distance < SIZE / 6)) / mean(uniform);
  assert.ok(Math.abs(near / 0.25 - 1) < 0.2, `cell edge near the point over the uniform mesh's: ${near.toFixed(3)}`);
  const total = (list) => list.reduce((s, cell) => s + cell.volume, 0);
  const ball = (4 / 3) * Math.PI * R ** 3;
  assert.ok(
    Math.abs(total(graded) / ball - 1) <= Math.abs(total(uniform) / ball - 1),
    `volume of the ball filled: graded ${(total(graded) / ball).toFixed(4)}, uniform ${(total(uniform) / ball).toFixed(4)}`,
  );
  assert.ok(graded.length > uniform.length, 'more cells, near the point');
});

test('refine is checked: a point, a size below the cells, a growth up to 1, and the cells tier', () => {
  const mesh = sphere(R, 24, 12);
  const refused = (refine, tier = 'cells') => {
    assert.throws(
      () => SoftBodyDesc.volume(mesh, { tier, cellSize: SIZE, refine }),
      (error) => error instanceof MargoError && /refine/.test(error.message),
    );
  };
  refused({ at: [0, Number.NaN, 0], cellSize: SIZE / 4 });
  refused({ at: [0, -R], cellSize: SIZE / 4 });
  refused({ at: AT, cellSize: SIZE });
  refused({ at: AT, cellSize: 0 });
  refused({ at: AT, cellSize: SIZE / 4, growth: 0 });
  refused({ at: AT, cellSize: SIZE / 4, growth: 1.5 });
  refused({ at: AT, cellSize: SIZE / 4 }, 'surface');
});
