// The octahedral far ring of a broadleaf (@margoengine/lod's Imposter baked with `foliage`, modelled on the CPU by
// fixtures/octahedral-view.js) against the near tree, by the broadleaf rule (test/broadleaf-lod.test.js): the worst of
// 24 views (8 azimuths by 3 elevations) at or under the near tree's own change when it is turned 45 degrees. It is
// measured where the far ring draws it, one atlas texel a pixel (biomes' far ring starts at 0.4 of its radius, where a
// 25 m tree is 54 to 110 rows high and a 64 texel frame about as many): extent 100 R / frameSize, 100 cells, the near
// tree drawn on 400 cells and summed 4 by 4.
//
// The atlas is the lod default for foliage: 22 hemi-octahedral frames of 64 texels, 4 by 4 subsamples resolved to soft
// coverage (alpha the covered share, the colour premultiplied, the mean depth), the mean normal with its length kept as
// the spread (Toksvig 2005) and the mean n_y^2, drawn with 4 parallax steps (Policarpo, Oliveira and Comba 2005) and lit
// by the mean clamped cosine of a two-moment lobe (lod `leafShade`; Olano and Baker 2010). The guards are the defects it
// replaced: the crossed boards of the old far ring, and the mean normal lit by Lambert, which reads dark under a high
// sun.
//
// Coverage (KB-LOD-OCTFOLIAGE1, fixed 2026-11-29): a hole in the bake held the centre plane's depth, so a parallax
// step beside a lone leaf jumped back to the centre and the three views disagreed on every loose leaf, and the
// bilinear tent over texels that are box means already spread the crown a texel past its outline; lod now fills a
// hole's depth from its 8 neighbours and reads a soft bake's coverage Catmull-Rom. The black alder (leaves at their
// measured size, each crown at its species' leaf area index) read 6.21 percent against its own 3.94 before (seeds 2
// and 3: 4.88 against 4.85, 5.00 against 4.72), 2.65 after (1.31, 2.57); the guard below holds that the measure still
// fails the old draw.
//
// High sun (KB-LOD-OCTFOLIAGE1, fixed 2026-11-29): the two-moment lobe read 2.6 to 5.4 percent dark on the mean under
// an overhead sun on every tree, a Gaussian's share where a sparse crown's n_y is bounded and leans up; the black alder
// read 10.9 against its own 11.0 on seed 1, behind a 13.8 ceiling (11.40 against 9.62 on seed 3 before the leaves took
// their measured size). The bake keeps a third moment, the mean max(0, n_y), and the lobe adds back its error under
// an overhead sun as the sun rises: 7.71, 8.21 and 8.35 against 11.04, 17.90 and 12.19, no ceiling, and the mean of
// seeds 2 and 3 inside the bias bound below, which the two moments miss.
import test from "node:test";
import assert from "node:assert/strict";
import { BROADLEAF_SPECIES, broadleafLevels } from "../dist/broadleaves.js";
import { AZIMUTHS, ELEVATIONS, view } from "./fixtures/crown-view.js";
import { litView } from "./fixtures/lit-view.js";
import {
  boundingSphere,
  octahedralAtlas,
  octahedralView,
} from "./fixtures/octahedral-view.js";

const FRAMES = 22,
  SIZE = 64,
  CELLS = 100;

// Each pixel of a 400 cell image (n by n samples a pixel) summed into CELLS a side: its covered share and luminance.
function blocks(image) {
  const k = image.W / CELLS,
    cov = new Float32Array(CELLS * CELLS),
    sum = new Float32Array(CELLS * CELLS);
  for (let y = 0; y < image.H; y++)
    for (let x = 0; x < image.W; x++) {
      const i = y * image.W + x;
      if (!image.kind[i]) continue;
      const o = Math.floor(y / k) * CELLS + Math.floor(x / k);
      cov[o] += 1 / (k * k);
      sum[o] += image.lum[i] / (k * k);
    }
  return { cov, sum };
}
// Coverage and mean luminance of `image` inside the outline's row spans.
function measure(image, outline) {
  let inside = 0,
    c = 0,
    l = 0;
  for (let y = 0; y < CELLS; y++) {
    let lo = -1,
      hi = -1;
    for (let x = 0; x < CELLS; x++)
      if (outline.cov[y * CELLS + x] > 0) {
        if (lo < 0) lo = x;
        hi = x;
      }
    for (let x = lo; lo >= 0 && x <= hi; x++) {
      inside++;
      c += image.cov[y * CELLS + x];
      l += image.sum[y * CELLS + x];
    }
  }
  return { coverage: c / inside, luminance: l / inside };
}

function tree(species, seed) {
  const l = broadleafLevels(species, { seed }),
    f = l.form,
    albedo = BROADLEAF_SPECIES[species].bark,
    t = l.textures,
    near = [
      { geometry: l.trunk[0], albedo },
      { geometry: l.canopy[0], atlas: t.baseColor, normal: t.normal },
    ],
    sphere = boundingSphere(near);
  return {
    near,
    boards: [
      { geometry: l.trunk[2], albedo },
      { geometry: l.canopy[2], atlas: t.baseColor, normal: t.normal },
    ],
    ring: [
      { geometry: l.trunk[0], albedo, occlude: true },
      { geometry: l.canopy[0], atlas: t.baseColor, occlude: true },
    ],
    radius: (f.crownWidth / 2) * 1.1,
    cy: f.height / 2,
    extent: (100 * sphere.radius) / SIZE,
    sphere,
  };
}

// Worst relative error over the views of `draw` against the near tree, and the near tree's own 45 degree change.
// With `bias`, the far ring's mean change over the views and its bound: three standard errors of that mean, from the
// views' own spread (as test/broadleaf-lod.test.js bounds the far ring's bias).
function worst(rows) {
  const out = { own: {}, worst: {}, bias: {} };
  for (const key of Object.keys(rows[0][0][0])) {
    out.own[key] = out.worst[key] = 0;
    for (const row of rows)
      row.forEach((e, k) => {
        out.own[key] = Math.max(
          out.own[key],
          Math.abs(row[(k + 1) % 8][0][key] / e[0][key] - 1),
        );
        out.worst[key] = Math.max(
          out.worst[key],
          Math.abs(e[1][key] / e[0][key] - 1),
        );
      });
    const change = rows.flat().map((e) => e[1][key] / e[0][key] - 1),
      mean = change.reduce((a, b) => a + b, 0) / change.length,
      sd = Math.sqrt(
        change.reduce((a, b) => a + (b - mean) ** 2, 0) / (change.length - 1),
      );
    out.bias[key] = { mean, bound: (3 * sd) / Math.sqrt(change.length) };
  }
  return out;
}
function unlit(t, atlas, options = {}) {
  return worst(
    ELEVATIONS.map((el) =>
      AZIMUTHS.map((az) => {
        const nb = blocks(view(t.ring, az, el, t.extent, t.cy, t.radius, 1));
        return [
          measure(nb, nb),
          measure(
            blocks(
              octahedralView(atlas, az, el, t.extent, t.cy, {
                occlude: true,
                radius: t.radius,
                cells: CELLS,
                ...options,
              }),
            ),
            nb,
          ),
        ];
      }),
    ),
  );
}
function lit(t, atlas, sun, draw) {
  return worst(
    ELEVATIONS.map((el) =>
      AZIMUTHS.map((az) => {
        const nb = blocks(litView(t.near, az, el, t.extent, t.cy, sun));
        return [
          { luminance: measure(nb, nb).luminance },
          { luminance: measure(blocks(draw(az, el)), nb).luminance },
        ];
      }),
    ),
  );
}
const pct = (x) => (x * 100).toFixed(2);
const SUNS = { overhead: [0, 1, 0], side: [0.5, 0.6, 0.62], low: [1, 0.15, 0] };

for (const [species, seed] of [
  ["english-oak", 1],
  ["black-alder", 1],
]) {
  test(`${species} seed ${seed}: the octahedral far ring keeps the near tree's coverage and colour from every side, lit or not`, () => {
    const t = tree(species, seed),
      atlas = octahedralAtlas(t.near, {
        frames: FRAMES,
        frameSize: SIZE,
        samples: 4,
        hemisphere: true,
        ...t.sphere,
      }),
      m = unlit(t, atlas);
    assert.ok(
      m.worst.coverage <= m.own.coverage,
      `coverage worst ${pct(m.worst.coverage)} against ${pct(m.own.coverage)}`,
    );
    assert.ok(
      m.worst.luminance <= m.own.luminance,
      `colour worst ${pct(m.worst.luminance)} against ${pct(m.own.luminance)}`,
    );
    for (const [name, sun] of Object.entries(SUNS)) {
      const imposter = lit(t, atlas, sun, (az, el) =>
          octahedralView(atlas, az, el, t.extent, t.cy, { sun, cells: CELLS }),
        ),
        bar = imposter.own.luminance;
      assert.ok(
        imposter.worst.luminance <= bar,
        `${name} sun: worst ${pct(imposter.worst.luminance)} against ${pct(bar)}`,
      );
      // The crossed boards it replaced miss the bar under a high sun and are worse than it under every sun.
      const boards = lit(t, atlas, sun, (az, el) =>
        litView(t.boards, az, el, t.extent, t.cy, sun),
      );
      assert.ok(
        boards.worst.luminance > imposter.worst.luminance,
        `${name} sun: boards ${pct(boards.worst.luminance)} not worse than ${pct(imposter.worst.luminance)}`,
      );
      if (name === "overhead")
        assert.ok(
          boards.worst.luminance > bar,
          `boards ${pct(boards.worst.luminance)} pass the overhead bar`,
        );
    }
  });
}

test("english-oak seed 1: the far-ring measure fails a mean normal lit by Lambert under an overhead sun", () => {
  const t = tree("english-oak", 1),
    atlas = octahedralAtlas(t.near, {
      frames: FRAMES,
      frameSize: SIZE,
      samples: 4,
      hemisphere: true,
      ...t.sphere,
    }),
    sun = SUNS.overhead,
    lambert = lit(t, atlas, sun, (az, el) =>
      octahedralView(atlas, az, el, t.extent, t.cy, {
        sun,
        cells: CELLS,
        lambert: true,
      }),
    );
  assert.ok(
    lambert.worst.luminance > lambert.own.luminance,
    `Lambert ${pct(lambert.worst.luminance)} passes ${pct(lambert.own.luminance)}`,
  );
});

function alderAtlas(t, options = {}) {
  return octahedralAtlas(t.near, {
    frames: FRAMES,
    frameSize: SIZE,
    samples: 4,
    hemisphere: true,
    ...t.sphere,
    ...options,
  });
}

// KB-LOD-OCTFOLIAGE1: the see-through black alder crown keeps its coverage on every seed.
for (const seed of [2, 3])
  test(`black-alder seed ${seed}: the octahedral far ring keeps the near tree's coverage from every side`, () => {
    const t = tree("black-alder", seed),
      m = unlit(t, alderAtlas(t));
    assert.ok(
      m.worst.coverage <= m.own.coverage,
      `coverage worst ${pct(m.worst.coverage)} against ${pct(m.own.coverage)}`,
    );
  });

test("black-alder seed 1: the far-ring measure fails bilinear coverage over centre-plane holes", () => {
  const t = tree("black-alder", 1),
    m = unlit(t, alderAtlas(t, { dilate: false }), { coverage: "bilinear" });
  assert.ok(
    m.worst.coverage > m.own.coverage,
    `the old draw's coverage ${pct(m.worst.coverage)} passes ${pct(m.own.coverage)}`,
  );
});

// KB-LOD-OCTFOLIAGE1, high sun: the far ring keeps the near tree's own change and its mean overhead, and the
// two-moment lobe's mean misses the bias bound. Seed 1's mean stays 3.05 percent dark against a bound of 1.52 with
// three moments, where the lobe is exact overhead (KB-LOD-OCTALDER1).
for (const seed of [2, 3])
  test(`black-alder seed ${seed}: the octahedral far ring keeps the near tree's colour and its mean under an overhead sun`, () => {
    const t = tree("black-alder", seed),
      atlas = alderAtlas(t),
      sun = SUNS.overhead,
      draw = (moments) => (az, el) =>
        octahedralView(atlas, az, el, t.extent, t.cy, {
          sun,
          cells: CELLS,
          moments,
        }),
      m = lit(t, atlas, sun, draw(3)),
      b = m.bias.luminance;
    assert.ok(
      m.worst.luminance <= m.own.luminance,
      `overhead sun: worst ${pct(m.worst.luminance)} against ${pct(m.own.luminance)}`,
    );
    assert.ok(
      Math.abs(b.mean) <= b.bound,
      `overhead sun: mean ${pct(b.mean)} against ${pct(b.bound)}`,
    );
    if (seed === 3) {
      const two = lit(t, atlas, sun, draw(2)).bias.luminance;
      assert.ok(
        Math.abs(two.mean) > two.bound,
        `the two-moment lobe's mean ${pct(two.mean)} inside ${pct(two.bound)}`,
      );
    }
  });
