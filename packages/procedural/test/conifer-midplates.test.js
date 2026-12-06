// KB-PROCEDURAL-MIDPLATES1: past the near ring's few metres the middle ring carried the crown out to 1,000 m in 12 tiers
// of whole sprays, solid plates a crown wide with sky between the tiers. The middle ring now stands the near ring's
// fronds one metric order up (boughs, drawn whole), on the near ring's outlines, as many as leave its cone the near
// ring's gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONIFER_SPECIES, coniferLevels } from '../dist/conifers.js';
import { sprayImage, sprayOutline } from '../src/conifer-cutout.ts';

const AGES = ['sapling', 'pole', 'mature', 'old'];

// Each triangle's length along its longest edge, metres.
function longest(g) {
  const p = g.positions,
    I = g.indices,
    out = [];
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]].map((i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]),
      d = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
    out.push(Math.max(d(a, b), d(b, c), d(c, a)));
  }
  return out.sort((x, y) => x - y);
}

test('the middle ring meets the near ring gap with boughs under 2,000 triangles and a third of the near ring', () => {
  for (const species of Object.keys(CONIFER_SPECIES))
    for (const age of AGES) {
      const levels = coniferLevels(species, { age }),
        tris = (i) => (levels.canopy[i].indices.length + levels.trunk[i].indices.length) / 3,
        { gap, boughs, breadth } = levels.sprays;
      assert.ok(tris(1) < 2000, `${species} ${age}: middle ${tris(1)} triangles`);
      assert.ok(tris(0) > 3 * tris(1), `${species} ${age}: near ${tris(0)}, middle ${tris(1)}`);
      assert.ok(Math.abs(gap[1] - gap[0]) < 0.004, `${species} ${age}: middle gap ${gap[1]} against ${gap[0]}`);
      assert.ok(boughs > 50, `${species} ${age}: ${boughs} boughs`);
      assert.deepEqual(breadth, [1, 1]);
    }
});

test('no middle-ring triangle is a crown-wide plate: the longest stays under half the crown width', () => {
  for (const species of Object.keys(CONIFER_SPECIES))
    for (const age of AGES) {
      const levels = coniferLevels(species, { age }),
        w = longest(levels.canopy[1]),
        p90 = w[Math.floor(w.length * 0.9)];
      assert.ok(
        p90 < 0.5 * levels.form.crownWidth,
        `${species} ${age}: p90 ${p90} against crown ${levels.form.crownWidth}`,
      );
    }
});

// Solid boughs cannot stand in for needles: from 5 to 30 m an overhead crown drew cones of opaque green shards. The
// middle ring's boughs draw the needle cut-out, alpha to coverage, like the near ring's fronds.
test('the middle ring draws its boughs through the needle cut-out, alpha to coverage', () => {
  for (const species of Object.keys(CONIFER_SPECIES)) {
    const levels = coniferLevels(species, { age: 'mature' }),
      { uvs, alphaCoverage } = levels.textures,
      u = uvs[1];
    // Every ring draws as coverage: the far cards too since KB-PROCEDURAL-CONIFERDENSE1 (their texels hold their share of
    // covered samples); this check still expected the far ring cut, a stale expectation since that fix.
    assert.deepEqual(alphaCoverage, [true, true, true], species);
    let spread = 0;
    for (let k = 2; k < u.length; k += 2) spread = Math.max(spread, Math.abs(u[k] - u[0]) + Math.abs(u[k + 1] - u[1]));
    assert.ok(spread > 0.05, `${species}: middle uvs all on one texel (${spread})`);
  }
});

// KB-PROCEDURAL-SHOOTSCALE3: a middle-ring bough is the near ring's frond grown g times (up to 6.8 on an old cedar) and
// mapped the spray cut-out once, so at the hand-over its shoots were g pixels apart where the near ring's were one.
// The boughs now repeat a seamless tile of the cut-out life size (scatter `textures.repeat`): metres per unit of the
// image, the median over a ring's triangles, match the near ring's. A first repeat of the whole cut-out left each
// copy's two top corners and its solid hub rows in every copy (a lattice of sky, pale bars); the tile has neither.
test('SHOOTSCALE3: the middle boughs repeat a tile of the spray cut-out at the near ring scale', () => {
  const scale = (g, uv) => {
    const p = g.positions,
      I = g.indices,
      out = [];
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [I[t], I[t + 1], I[t + 2]],
        P = (i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]],
        [pa, pb, pc] = [P(a), P(b), P(c)],
        e1 = pb.map((v, i) => v - pa[i]),
        e2 = pc.map((v, i) => v - pa[i]),
        area =
          Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2,
        [ua, ub, uc] = [a, b, c].map((k) => [uv[k * 2], uv[k * 2 + 1]]),
        flat = Math.abs((ub[0] - ua[0]) * (uc[1] - ua[1]) - (ub[1] - ua[1]) * (uc[0] - ua[0])) / 2;
      if (flat > 1e-9 && area > 0) out.push(Math.sqrt(area / flat));
    }
    return out.sort((x, y) => x - y)[out.length >> 1];
  };
  for (const species of Object.keys(CONIFER_SPECIES))
    for (const age of AGES) {
      const levels = coniferLevels(species, { age }),
        { uvs, repeat, outline } = levels.textures,
        r = repeat?.[1];
      assert.ok(r, `${species} ${age}: the middle ring repeats the spray cut-out's tile`);
      assert.equal(repeat[0], undefined);
      assert.equal(repeat[2], undefined);
      assert.deepEqual(outline[1].copies, levels.sprays.copies);
      assert.ok(
        levels.sprays.copies.every((c) => Number.isInteger(c) && c >= 1),
        `${species} ${age}: whole copies`,
      );
      // The middle ring's uvs are in copies of the tile: metres per image unit is that over the tile's side.
      const near = scale(levels.canopy[0], uvs[0]),
        middle = scale(levels.canopy[1], uvs[1]) / Math.sqrt((r[2] - r[0]) * (r[3] - r[1]));
      // One copy count a ring: the median bough's shoots at the near ring's scale, rounded to whole tiles, so off by
      // at most half a tile in the fewest copies (0.88 at 4 x 6 on a white pine pole; 0.99 to 1.03 from 8 copies).
      const bound = 0.05 + 0.5 / Math.min(...levels.sprays.copies);
      assert.ok(
        Math.abs(middle / near - 1) < bound,
        `${species} ${age}: middle ${middle} m an image unit, near ${near}`,
      );
    }
});

test('SHOOTSCALE3: the tile repeats without a seam, with needles and sky in every row and corner', () => {
  for (const imposterSize of [256, 1024]) {
    const levels = coniferLevels('douglas-fir', { age: 'mature', imposterSize }),
      { baseColor: img, repeat } = levels.textures,
      [u0, v0, u1, v1] = repeat[1],
      x0 = Math.ceil(u0 * img.width),
      x1 = Math.floor(u1 * img.width),
      y0 = Math.ceil(v0 * img.height),
      y1 = Math.floor(v1 * img.height),
      period = (v1 - v0) * img.height,
      on = (x, y) => img.data[(y * img.width + x) * 4 + 3] >= 128;
    let differ = 0,
      n = 0;
    const quarters = [0, 0, 0, 0],
      sizes = [0, 0, 0, 0];
    for (let y = y0; y < y1; y++) {
      let row = 0;
      for (let x = x0; x < x1; x++) {
        // One period on along, the cut-out's shoots draw the same (the image continues past the tile).
        if (on(x, y) !== on(x, Math.round(y + period))) differ++;
        n++;
        row += on(x, y) ? 1 : 0;
        const q = (y - y0 < (y1 - y0) / 2 ? 0 : 2) + (x - x0 < (x1 - x0) / 2 ? 0 : 1);
        quarters[q] += on(x, y) ? 1 : 0;
        sizes[q]++;
      }
      // No solid hub row repeated across a bough: sky in every row; and needles in every row.
      assert.ok(row > 0 && row < x1 - x0, `${imposterSize}: row ${y - y0} of the tile is ${row} of ${x1 - x0} needles`);
    }
    // Rounding a period to whole texels moves a shoot's edge at most half a texel.
    assert.ok(differ / n < 0.08, `${imposterSize}: ${differ} of ${n} texels differ one period apart`);
    // No empty corner: each quarter of the tile about as full as the whole.
    const whole = quarters.reduce((a, b) => a + b) / n;
    quarters.forEach((q, k) =>
      assert.ok(Math.abs(q / sizes[k] - whole) < 0.15, `${imposterSize}: quarter ${k} ${q / sizes[k]} of ${whole}`),
    );
  }
});

// The tile alone filled each bough to its triangle's straight edges (frames: near-solid flat plates). The outline
// (scatter `textures.outline`) is the cut-out's own, read once over the bough: its uvs over the copies are main's one-copy
// place on the cut-out, so the bough keeps its spray's tapering, ragged outline while its shoots repeat life size.
test('SHOOTSCALE3: each bough reads the cut-out outline once over whole copies of the tile', () => {
  const levels = coniferLevels('western-red-cedar', { age: 'old' }),
    { uvs, outline, baseColor: img, normal } = levels.textures,
    { region, copies } = outline[1],
    size = img.width;
  assert.equal(img.height, 2 * size, 'the outline sits in a second square below the imposter');
  assert.equal(normal.height, 2 * size);
  const W = size / 2,
    rows = Math.floor((size * 13) / 16),
    mask = sprayOutline(W, rows, levels.sprays.density),
    x0 = Math.round(region[0] * size - 0.5),
    y0 = Math.round(region[1] * img.height - 0.5);
  // The outline region holds the cut-out's outline, alpha only: filled between each row's first and last needles.
  let filled = 0;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < W; x++) {
      assert.equal(img.data[((y0 + y) * size + x0 + x) * 4 + 3], mask[y * W + x], `outline texel ${x},${y}`);
      filled += mask[y * W + x] ? 1 : 0;
    }
  const drawn = sprayImage(W, rows, levels.sprays.density).filter((a) => a >= 128).length;
  assert.ok(filled > drawn * 1.2, `the outline fills the sky between shoots (${filled} vs ${drawn} needle texels)`);
  // Every bough vertex over the copies is its place on the cut-out once: inside 0 to 1, and the ring spans it.
  const mid = uvs[1];
  const lo = [Infinity, Infinity],
    hi = [-Infinity, -Infinity];
  for (let k = 0; k < mid.length; k += 2)
    for (const j of [0, 1]) {
      const f = mid[k + j] / copies[j];
      assert.ok(f >= 0 && f <= 1, `vertex ${k / 2}: ${f} over the copies`);
      lo[j] = Math.min(lo[j], f);
      hi[j] = Math.max(hi[j], f);
    }
  assert.ok(hi[0] - lo[0] > 0.8 && hi[1] - lo[1] > 0.8, `the boughs span the cut-out once: ${lo} to ${hi}`);
  assert.ok(copies[0] > 1 && copies[1] > 1, `an old cedar's grown boughs take several tiles: ${copies}`);
});
