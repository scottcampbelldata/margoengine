// textures.coverageFar (KB-PROCEDURAL-SPRAYBLADES1): a coverage ring's far mips rise from level 0's share of its drawn
// outline to a far share. A conifer spray cut out with the sky between its shoots near the camera keeps that half share
// in box mips, so far crowns read as a pale veil; asked for 0.85 from mip 5, the mean alpha over the ring's triangles
// must read 0.85 there, level 0 and the levels above the rise unchanged byte for byte, the cut ring's texels untouched
// and the drawn colour the same. Also KB-SCATTER-MIPSTRADDLE1: a coarse texel half a coverage ring's and half no ring's
// took the cut's alpha rescale, so the spray's side texels read 255 or 0 at mip 5 instead of their mean coverage.
import test from 'node:test';
import assert from 'node:assert/strict';

const { mipChain, plainTexels, farShares, outlineTexels, checkTextures, chainsOf, coverageFarRings } = await import(
  '../src/maps.ts'
);

const W = 128,
  H = 128;
// Left half: small anti-aliased blobs the cut ring draws (they lose coverage in a box filter, so the cut rescales
// them). Right half, rows 0 to 96: diagonal shoots 6 texels wide with 6-texel gaps, the coverage rings' region.
function atlas() {
  const d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4,
        r = Math.hypot(((x % 6) - 2.5) / 2, ((y % 6) - 2.5) / 2);
      d[o] = 40 + ((x * 7) % 90);
      d[o + 1] = 120 + ((y * 5) % 100);
      d[o + 2] = 60;
      d[o + 3] = x < W / 2 ? Math.round(255 * Math.min(1, Math.max(0, 1.6 - r))) : y < 96 && (x + y) % 12 < 6 ? 255 : 0;
    }
  return d;
}
// The coverage rings' mesh: a hexagon inside the region (it reaches none of the region's sides), in uv.
const hex = [];
for (let k = 0; k < 6; k++) {
  const a = (k * Math.PI) / 3;
  hex.push((96 + 26 * Math.cos(a)) / W, (48 + 40 * Math.sin(a)) / H);
}
const softUv = Float32Array.of(96 / W, 48 / H, ...hex),
  softIdx = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 1],
  cutUv = Float32Array.of(0, 0, 0.5, 0, 0.5, 1, 0, 1),
  cutIdx = [0, 1, 2, 0, 2, 3];
const textures = (coverageFar, extra = {}) => ({
  uvs: [softUv, softUv, cutUv],
  baseColor: { width: W, height: H, data: atlas() },
  alphaCoverage: [true, true, false],
  coverageFar,
  ...extra,
});
const chains = (t) => chainsOf(t, t.uvs, [softIdx, softIdx, cutIdx]).base;
const outline = outlineTexels(softUv, softIdx, W, H);

// Mean alpha over the outline at level L, each texel weighted by the outline's share of its level-0 footprint.
function drawn(chain, L) {
  const w = W >> L,
    s = 1 << L,
    level = chain.levels[L];
  let num = 0,
    den = 0;
  for (let y = 0; y < H >> L; y++)
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) m += outline[(y * s + j) * W + x * s + i];
      num += (m * level[(y * w + x) * 4 + 3]) / 255;
      den += m;
    }
  return num / den;
}

test("outlineTexels covers the texel centres inside a ring's uv triangles", () => {
  const m = outlineTexels(Float32Array.of(0, 0, 1, 0, 0, 1), [0, 1, 2], 4, 4);
  assert.deepEqual([...m], [1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0]);
  // Repeat: a triangle one map to the right covers the same texels.
  assert.deepEqual([...outlineTexels(Float32Array.of(1, 0, 2, 0, 1, 1), undefined, 4, 4)], [...m]);
  let n = 0;
  for (const v of outline) n += v;
  assert.ok(n > 2600 && n < 2800, `hexagon ${n} texels`);
});

test('coverageFar lifts the far mips of the outline to the share, leaving level 0 and the near levels as they were', () => {
  const plainChain = chains(textures(undefined)),
    far = chains(textures([0.85, 0.85, undefined])),
    start = drawn(plainChain, 0);
  assert.ok(start > 0.45 && start < 0.55, `level-0 share ${start}`);
  for (let L = 0; L < 3; L++) assert.deepEqual(far.levels[L], plainChain.levels[L], `level ${L} changed`);
  // Box mips keep about level 0's share (the pale veil); the far share rises a third of the way at mip 3, two thirds
  // at mip 4, and holds 0.85 from mip 5.
  assert.ok(Math.abs(drawn(plainChain, 5) - start) < 0.04, `box mip 5 ${drawn(plainChain, 5)}`);
  const want = [start, start, start, start + (0.85 - start) / 3, start + ((0.85 - start) * 2) / 3, 0.85, 0.85];
  for (let L = 3; L <= 5; L++)
    assert.ok(Math.abs(drawn(far, L) - want[L]) < 0.006, `mip ${L}: ${drawn(far, L)} for ${want[L]}`);
  // The cut ring's half is the same texels with or without it.
  for (let L = 0; L < far.levels.length; L++) {
    const w = Math.max(1, W >> L);
    for (let y = 0; y < Math.max(1, H >> L); y++)
      for (let x = 0; x < w / 2; x++)
        for (let c = 0; c < 4; c++) {
          const i = (y * w + x) * 4 + c;
          assert.equal(far.levels[L][i], plainChain.levels[L][i], `cut texel ${x},${y} of mip ${L}`);
        }
  }
});

test('coverageFar scales the premultiplied colour with the alpha, so the drawn colour stays the same', () => {
  const plainChain = chains(textures(undefined)),
    far = chains(textures(0.85)),
    lin = (c) => ((c / 255 + 0.055) / 1.055) ** 2.4;
  let checked = 0;
  for (const L of [4, 5]) {
    const a = plainChain.levels[L],
      b = far.levels[L];
    for (let i = 0; i < a.length; i += 4)
      if (b[i + 3] !== a[i + 3] && a[i + 3] > 40) {
        checked++;
        for (let c = 0; c < 3; c++) {
          const before = lin(a[i + c]) / (a[i + 3] / 255),
            after = lin(b[i + c]) / (b[i + 3] / 255);
          assert.ok(
            Math.abs(after - before) < 0.02 * Math.max(before, 0.05),
            `mip ${L} texel ${i / 4} ${before} ${after}`,
          );
        }
      }
  }
  assert.ok(checked > 3, `${checked} scaled texels`);
});

test('coverageFarLevels moves the rise; a share under level 0 thins the far mips', () => {
  const plainChain = chains(textures(undefined)),
    late = chains(textures(0.85, { coverageFarLevels: [5, 6] })),
    thin = chains(textures(0.3)),
    start = drawn(plainChain, 0);
  for (let L = 0; L < 5; L++) assert.deepEqual(late.levels[L], plainChain.levels[L]);
  assert.ok(Math.abs(drawn(late, 5) - (start + (0.85 - start) / 2)) < 0.006, `late mip 5 ${drawn(late, 5)}`);
  assert.ok(Math.abs(drawn(late, 6) - 0.85) < 0.01, `late mip 6 ${drawn(late, 6)}`);
  assert.ok(Math.abs(drawn(thin, 5) - 0.3) < 0.006, `thin mip 5 ${drawn(thin, 5)}`);
});

test("a coarse texel half a coverage ring's and half no ring's keeps its box mean (KB-SCATTER-MIPSTRADDLE1)", () => {
  // The coverage rings' rectangle ends inside the region: columns 70 to 126 and rows 8 to 88 of the shoots.
  const rect = Float32Array.of(70 / W, 8 / H, 126 / W, 8 / H, 126 / W, 88 / H, 70 / W, 88 / H),
    plain = plainTexels([rect, rect, cutUv], [true, true, false], W, H),
    data = atlas(),
    cut = mipChain(data, W, H, 'color', 0.5, plain),
    box = mipChain(data, W, H, 'color', 0);
  assert.equal(plain[10 * W + 127], 2, 'a texel no ring reaches');
  let straddling = 0;
  for (let L = 1; L < cut.levels.length; L++) {
    const s = 1 << L,
      w = Math.max(1, W >> L);
    for (let y = 0; y < Math.max(1, H >> L); y++)
      for (let x = 0; x < w; x++) {
        let soft = 0,
          cutIn = 0;
        for (let j = 0; j < s && y * s + j < H; j++)
          for (let i = 0; i < s && x * s + i < W; i++) {
            const v = plain[(y * s + j) * W + x * s + i];
            soft += v === 1;
            cutIn += v === 0;
          }
        if (!soft || cutIn) continue;
        if (soft < s * s) straddling++;
        assert.equal(
          cut.levels[L][(y * w + x) * 4 + 3],
          box.levels[L][(y * w + x) * 4 + 3],
          `mip ${L} texel ${x},${y}`,
        );
      }
  }
  assert.ok(straddling > 10, `${straddling} straddling texels`);
});

test('textures.coverageFar and coverageFarLevels are checked', () => {
  const image = { width: 1, height: 1, data: new Uint8Array(4) },
    t = (extra) => ({ uvs: [0, 0], baseColor: image, alphaCoverage: [true, true, false], ...extra });
  assert.deepEqual(coverageFarRings(t({ coverageFar: 0.8 })), [0.8, 0.8, undefined]);
  assert.deepEqual(coverageFarRings(t({})), [undefined, undefined, undefined]);
  checkTextures(t({ coverageFar: [0.85, undefined, undefined], coverageFarLevels: [2, 4] }), [1, 1, 1]);
  for (const bad of [
    { coverageFar: 1.2 },
    { coverageFar: [0.5, 0.5] },
    { coverageFar: -0.1 },
    { coverageFar: Number.NaN },
  ])
    assert.throws(() => checkTextures(t(bad), [1, 1, 1]), RangeError, JSON.stringify(bad));
  for (const bad of [[0, 3], [4, 3], [3.5, 5], [3, 17], [3]])
    assert.throws(
      () => checkTextures(t({ coverageFar: 0.85, coverageFarLevels: bad }), [1, 1, 1]),
      RangeError,
      `${bad}`,
    );
  assert.throws(() => checkTextures(t({ coverageFar: [0.5, 0.5, 0.5] }), [1, 1, 1]), TypeError);
  assert.throws(
    () => checkTextures({ uvs: [0, 0], baseColor: image, coverageFar: 0.85 }, [1, 1, 1]),
    /set alphaCoverage/,
  );
  // Rings with different shares over the same texels.
  const both = textures([0.85, 0.6, undefined]),
    plain = plainTexels(both.uvs, [true, true, false], W, H);
  assert.throws(() => farShares(both, both.uvs, [softIdx, softIdx, cutIdx], plain, W, H), RangeError);
});
