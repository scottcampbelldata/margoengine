import test from 'node:test';
import assert from 'node:assert/strict';
import { corridorBand } from '../dist/corridor.js';

// A railway formation graded on a 0.5 m grid: a 1 in 40 grade along x, a 0.6 m embankment with 1:1.5 shoulders across z.
const s = 0.5;
const graded = (x, z) => 500 + x / 40 + Math.max(0, 0.6 - Math.max(0, Math.abs(z) - 4) / 1.5);
const lattice = (x, z) => graded(Math.round(x / s) * s, Math.round(z / s) * s);
const bilinear = (x, z) => {
  const i = Math.floor(x / s), j = Math.floor(z / s), u = x / s - i, v = z / s - j, h = (a, b) => graded((i + a) * s, (j + b) * s);
  return h(0, 0) * (1 - u) * (1 - v) + h(1, 0) * u * (1 - v) + h(0, 1) * (1 - u) * v + h(1, 1) * u * v;
};
// Coarse ground drawn 32 m apart (a clipmap ring 3 km out): the embankment is not in it.
const coarse = (x, z) => 500 + x / 40 + 0.1 * Math.sin(z / 32);

test('inside the core the band draws the grid itself, within maxError of its bilinear surface, at any coarse ground', () => {
  const band = corridorBand({ heights: lattice, spacing: s, centreline: [[-100, 0], [100, 0]], halfWidth: 9 });
  let worst = 0;
  for (let k = 0; k < 4000; k++) {
    const x = -90 + 180 * ((k * 0.618034) % 1), z = -8.9 + 17.8 * ((k * 0.414214) % 1);
    assert.equal(band.weightAt(x, z), 1);
    worst = Math.max(worst, Math.abs(band.heightAt(x, z, coarse) - bilinear(x, z)));
  }
  assert.ok(worst <= band.maxError + 1e-9, `${worst} > ${band.maxError}`);
  assert.ok(band.maxError < 0.005, String(band.maxError)); // inside the contact check's 5 mm window
  // Against the coarse ground the embankment's crest is 0.5 m off: what the band replaces.
  assert.ok(Math.abs(coarse(0, 0) - bilinear(0, 0)) > 0.4);
});

test('the band meets the coarse ground at its outer edge: no crack and no step, and it cuts only where it draws', () => {
  const band = corridorBand({ heights: lattice, spacing: s, centreline: [[-100, 0], [100, 0]], halfWidth: 9, blend: 4 });
  // The outermost drawn cells' outer corners lie on the coarse ground.
  for (const x of [-50.25, 0.25, 33.75]) {
    const z = [...Array(40).keys()].map((k) => 9 + k * s).find((z) => !band.contains(x, z + 0.25));
    assert.ok(z !== undefined && z <= 9 + 4 * s + s);
    assert.ok(Math.abs(band.heightAt(x, z - 1e-6, coarse) - coarse(x, z)) < 1e-3, `x ${x} z ${z}`);
    assert.equal(band.contains(x, z + 0.25), false);
    assert.equal(band.heightAt(x, z + 0.25, coarse), undefined);
  }
  // Continuous across the blend: no jump bigger than the slope allows between points 1 cm apart.
  let jump = 0;
  for (let z = 8; band.contains(10.1, z + 0.01); z += 0.01) jump = Math.max(jump, Math.abs(band.heightAt(10.1, z + 0.01, coarse) - band.heightAt(10.1, z, coarse)));
  assert.ok(jump < 0.01, String(jump));
});

test('a mask instead of a centreline, the cost per cell, and bad options', () => {
  const band = corridorBand({ heights: lattice, spacing: s, mask: (x, z) => Math.abs(z) <= 5 && Math.abs(x) <= 20, bounds: [-20, -5, 20, 5], blend: 2 });
  assert.equal(band.weightAt(0, 0), 1);
  assert.ok(band.contains(0, 5.4) && !band.contains(0, 7));
  assert.equal(band.bytes, (band.cells.length / 2) * 28);
  assert.equal(band.corners.length, band.cells.length * 2);
  assert.throws(() => corridorBand({ heights: lattice, spacing: s, centreline: [[0, 0]], halfWidth: 3 }), RangeError);
  assert.throws(() => corridorBand({ heights: lattice, spacing: 0, centreline: [[0, 0], [1, 0]], halfWidth: 3 }), RangeError);
  assert.throws(() => corridorBand({ heights: lattice, spacing: s, centreline: [[0, 0], [1, 0]], halfWidth: 3, blend: 0 }), RangeError);
});
