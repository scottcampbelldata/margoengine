// Alpha mips keep each area's coverage, not only the whole image's (KB-SCATTER-MIPCOVER1). mipChain used one alpha
// scale per level, bisected so the whole level's coverage at the cut matched level 0 (Castano 2010). On an atlas whose
// areas lose coverage at different rates that is wrong in both directions: a broadleaf's atlas holds leaf tiles in its
// top half and the far ring's baked boards in its bottom half, so the boards thinned to a third of their coverage by
// mip 6 while the leaf tiles thickened to make up the total, and any change to the boards moved the near leaves too.
// Each level is now scaled per block of 8 x 8 texels against the same area of level 0.
import test from 'node:test';
import assert from 'node:assert/strict';

const { mipChain } = await import('../src/maps.ts');

// Share of the texels of rows y0..y1 of a level whose alpha reaches the 0.5 cut.
const covered = (level, w, y0, y1) => {
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) if (level[(y * w + x) * 4 + 3] >= 127.5) n++;
  return n / ((y1 - y0) * w);
};

// A 128 x 128 atlas of anti-aliased blobs (smooth value noise cut with a ramp a few texels wide, so alpha has no ties at the cut). Top half: small blobs, about
// a texel across, which a box filter drops under the cut. Bottom half: blobs about 8 texels across, which keep their
// coverage. On the old single scale the bottom half rose from 0.394 to 0.430 at mip 3 and the top half fell to 0.289.
const hash = (x, y) => {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const noise = (x, y, s) => {
  const fx = x / s,
    fy = y / s,
    ix = Math.floor(fx),
    iy = Math.floor(fy),
    u = fx - ix,
    v = fy - iy,
    a = u * u * (3 - 2 * u),
    b = v * v * (3 - 2 * v);
  return (
    (hash(ix, iy) * (1 - a) + hash(ix + 1, iy) * a) * (1 - b) +
    (hash(ix, iy + 1) * (1 - a) + hash(ix + 1, iy + 1) * a) * b
  );
};
const blob = (x, y, s, t) => Math.round(255 * Math.min(1, Math.max(0, (noise(x + 0.5, y + 0.5, s) - t) * 5.3 + 0.5)));
function atlas(bottom = true) {
  const W = 128,
    H = 128,
    d = new Uint8Array(W * H * 4).fill(255);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      d[(y * W + x) * 4 + 3] = y < H / 2 ? blob(x, y, 2.5, 0.62) : bottom ? blob(x, y, 16, 0.55) : 0;
  return { W, H, d };
}

test('each half of an atlas keeps its own level-0 coverage at every mip with 8 texels a side', () => {
  const { W, H, d } = atlas();
  const chain = mipChain(d, W, H, 'color', 0.5),
    top0 = covered(chain.levels[0], W, 0, H / 2),
    bottom0 = covered(chain.levels[0], W, H / 2, H);
  assert.ok(top0 > 0.3 && top0 < 0.33 && bottom0 > 0.38 && bottom0 < 0.41, `fixture ${top0} ${bottom0}`);
  // Down to the level whose halves are one block tall.
  for (let k = 1; H >> k >= 16; k++) {
    const w = W >> k,
      h = H >> k;
    assert.ok(Math.abs(covered(chain.levels[k], w, 0, h / 2) - top0) <= 0.015, `top half at mip ${k}`);
    assert.ok(Math.abs(covered(chain.levels[k], w, h / 2, h) - bottom0) <= 0.015, `bottom half at mip ${k}`);
  }
});

test("one half's mips do not depend on the other half", () => {
  const W = 128,
    H = 128,
    a = mipChain(atlas(true).d, W, H, 'color', 0.5),
    b = mipChain(atlas(false).d, W, H, 'color', 0.5);
  for (let k = 1; H >> k >= 16; k++) {
    const w = W >> k,
      h = H >> k,
      rows = (w * h * 4) / 2;
    assert.deepEqual(a.levels[k].subarray(0, rows), b.levels[k].subarray(0, rows), `top half at mip ${k}`);
  }
});

test('an image with even coverage keeps the whole-image result, and colour and normal maps are unscaled', () => {
  // Solid opaque squares everywhere keep their coverage under a box filter: no block needs a scale.
  const W = 64,
    d = new Uint8Array(W * W * 4).fill(255);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) d[(y * W + x) * 4 + 3] = x % 16 < 8 && y % 16 < 8 ? 255 : 0;
  const chain = mipChain(d, W, W, 'color', 0.5);
  for (let k = 1; k < 4; k++) assert.equal(covered(chain.levels[k], W >> k, 0, W >> k), 0.25);
  const plain = mipChain(d, W, W, 'normal');
  assert.equal(plain.levels[1][3], 255);
});
