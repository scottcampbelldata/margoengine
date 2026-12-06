// A tree's openness from the forest's cover map (KB-LOOK-FLAGPOLE1): a tree at a stand's edge, beside a clearing or a
// line cut through the forest takes a deeper crown than one inside a closed stand, with no scene naming which is which.
import test from 'node:test';
import assert from 'node:assert/strict';
import { coniferForm, opennessBands, standOpenness } from '../dist/conifers.js';

// 100 x 100 cells of 4 m: a closed stand with a 3-cell (12 m) line cut through it at x 48 to 50, and open ground for
// x < 10.
const W = 100,
  cover = new Uint8Array(W * W);
for (let z = 0; z < W; z++) for (let x = 0; x < W; x++) cover[z * W + x] = x < 10 || (x >= 48 && x <= 50) ? 0 : 230;

test('an edge tree is open, an interior one closed, and an edge tree gets the deeper crown', () => {
  const open = standOpenness(cover, W, W, { cell: 4 }),
    at = (x, z = 50) => open[z * W + x],
    edge = at(10), // the first forest cell beside the open ground
    cut = at(51), // beside the line cut
    interior = at(30); // 20 cells, 80 m, from any gap
  assert.ok(edge > 0.9 && cut > 0.9, `edge ${edge}, along the cut ${cut}`);
  assert.ok(interior < 0.2, `interior ${interior}`);
  assert.ok(at(13) < edge && at(13) > interior, `12 m in: ${at(13)}`);
  const deep = coniferForm('norway-spruce', { age: 'old', open: edge }),
    shallow = coniferForm('norway-spruce', { age: 'old', open: interior });
  assert.ok(
    deep.crownLength > shallow.crownLength * 1.2,
    `edge crown ${deep.crownLength} m, interior ${shallow.crownLength} m`,
  );
});

test('the bands give back the cover and route each cell by its openness', () => {
  const open = standOpenness(cover, W, W, { cell: 4 }),
    { levels, maps } = opennessBands(cover, open, [0, 0.5, 1]);
  assert.deepEqual(levels, [0, 0.5, 1]);
  for (let k = 0; k < cover.length; k++) {
    const total = maps[0][k] + maps[1][k] + maps[2][k];
    assert.ok(Math.abs(total - cover[k]) <= 1, `cell ${k}: ${total} against ${cover[k]}`);
  }
  assert.ok(maps[2][50 * W + 10] > 200 && maps[0][50 * W + 10] === 0, 'the edge tree stands in the open band');
  assert.ok(maps[0][50 * W + 30] > 150 && maps[2][50 * W + 30] === 0, 'the interior tree stands in the closed band');
});

test('errors', () => {
  assert.throws(() => standOpenness(cover, 10, 10, { cell: 4 }), RangeError);
  assert.throws(() => standOpenness(cover, W, W, { cell: 0 }), RangeError);
  assert.throws(() => standOpenness(cover, W, W, { cell: 4, gap: 2 }), RangeError);
  assert.throws(() => opennessBands(cover, new Float32Array(3)), RangeError);
  assert.throws(() => opennessBands(cover, new Float32Array(cover.length), [0.5, 0]), RangeError);
});
