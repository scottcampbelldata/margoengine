// KB-FF-SLICEROWS1: native Firefox 161 puts the later slices of a 3D write from the wrong place when the box has fewer
// rows than the data's image rows; packages/shared/write-box.js writes those one slice at a time. The GPU proof is
// bricks-browser.mjs "a small budget holds", whose brick page table is such a write.
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeBox } from '../../shared/write-box.js';

const writes = (dimension, origin, layout, size) => {
  const log = [];
  writeBox({ writeTexture: (...a) => log.push(a) }, { texture: { dimension }, origin }, 'data', layout, size);
  return log.map(([d, data, l, s]) => [d.origin, data, l.offset, l.bytesPerRow, l.rowsPerImage, s]);
};
const layout = { offset: 80, bytesPerRow: 48, rowsPerImage: 5 };

test('a 3D box of several slices with fewer rows than the image goes one slice a write', () => {
  assert.deepEqual(writes('3d', [2, 1, 1], layout, [3, 2, 3]), [
    [[2, 1, 1], 'data', 80, 48, 5, [3, 2, 1]],
    [[2, 1, 2], 'data', 320, 48, 5, [3, 2, 1]],
    [[2, 1, 3], 'data', 560, 48, 5, [3, 2, 1]],
  ]);
});

test('every other write is passed on as it is', () => {
  for (const [dimension, size] of [
    ['3d', [3, 2, 1]],
    ['3d', [3, 5, 3]],
    ['2d', [3, 2, 3]],
  ])
    assert.deepEqual(writes(dimension, [0, 0, 0], layout, size), [[[0, 0, 0], 'data', 80, 48, 5, size]]);
});
