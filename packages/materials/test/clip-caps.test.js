import test from 'node:test';
import assert from 'node:assert/strict';
import { checkClosed, sectionArea } from '../dist/clip-caps.js';

/** A box from (x0, y0, z0) to (x1, y1, z1), split per face (24 vertices) as a renderer's box is, wound outward. */
function box([x0, y0, z0], [x1, y1, z1]) {
  const faces = [
    [
      [x0, y0, z0],
      [x0, y1, z0],
      [x1, y1, z0],
      [x1, y0, z0],
    ],
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ],
    [
      [x0, y1, z0],
      [x0, y1, z1],
      [x1, y1, z1],
      [x1, y1, z0],
    ],
    [
      [x0, y0, z0],
      [x0, y0, z1],
      [x0, y1, z1],
      [x0, y1, z0],
    ],
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x1, y0, z1],
    ],
  ];
  const positions = [],
    indices = [];
  for (const f of faces) {
    const at = positions.length / 3;
    positions.push(...f.flat());
    indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  return { positions, normals: new Array(positions.length).fill(0), indices };
}
const code = (c) => (e) => e?.code === c && /errors#materials-clip-caps/.test(e.message);

test('a closed box passes; dropping one face or flipping one is refused with a coded state error', () => {
  const closed = box([0, 0, 0], [2, 1, 1]);
  checkClosed(closed);
  const open = { ...closed, indices: closed.indices.slice(6) };
  assert.throws(() => checkClosed(open), code('state'));
  assert.throws(() => checkClosed(open), /4 edges border one face/);
  const flipped = { ...closed, indices: [...closed.indices] };
  [flipped.indices[1], flipped.indices[2]] = [flipped.indices[2], flipped.indices[1]];
  assert.throws(() => checkClosed(flipped), code('state'));
});

test('the cut area of a box is its cross-section, at any slant, through any transform', () => {
  const b = box([-1, -0.5, -0.25], [1, 0.5, 0.25]);
  // Square to x: 1 x 0.5.
  assert.ok(Math.abs(sectionArea(b, [-1, 0, 0, 0.3]) - 0.5) < 1e-12);
  // Slanted 30 degrees about z, through the middle: the long side grows by 1 / cos 30.
  const a = Math.PI / 6;
  assert.ok(Math.abs(sectionArea(b, [-Math.cos(a), -Math.sin(a), 0, 0]) - 0.5 / Math.cos(a)) < 1e-12);
  // Missed entirely.
  assert.equal(sectionArea(b, [1, 0, 0, 5]), 0);
  // The same box moved 3 m up and scaled 2 times by a column-major matrix: four times the area at y = 3.
  const m = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 3, 0, 1];
  assert.ok(Math.abs(sectionArea(b, [0, -1, 0, 3], m) - 4 * 2 * 0.5) < 1e-12);
});

test('a hole counts negative: a box inside a box (inner wound inward) cuts as a frame', () => {
  const outer = box([-1, -1, -1], [1, 1, 1]),
    inner = box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]),
    at = outer.positions.length / 3,
    reversed = [];
  for (let i = 0; i < inner.indices.length; i += 3)
    reversed.push(at + inner.indices[i], at + inner.indices[i + 2], at + inner.indices[i + 1]);
  const shell = {
    positions: [...outer.positions, ...inner.positions],
    normals: [...outer.normals, ...inner.normals],
    indices: [...outer.indices, ...reversed],
  };
  checkClosed(shell);
  assert.ok(Math.abs(sectionArea(shell, [0, -1, 0, 0]) - (4 - 1)) < 1e-12);
});

test('bad planes and indices are refused', () => {
  const b = box([0, 0, 0], [1, 1, 1]);
  assert.throws(() => sectionArea(b, [0, 0, 0, 1]), RangeError);
  assert.throws(() => sectionArea(b, [0, 1, 0]), RangeError);
  assert.throws(() => checkClosed({ ...b, indices: [0, 1, 99] }), RangeError);
});
