// KB-PROCEDURAL-SPRAYBLADES1: a conifer standing beside the camera crossed the frame as huge flat triangles. Every near
// and middle spray sampled the imposter image's solid half, so a branch several metres long drew as one opaque blade.
// The levels now map the sprays onto a needle-shoot cut-out in the image, and the imposter is baked from the same one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONIFER_SPECIES,
  CONIFER_SPECIES_IDS,
  SPRAY_FAR_SHARE,
  coniferLevels,
  generateConiferImposter,
  generateConiferMesh,
} from '../dist/conifers.js';

const alphaAt = (image, u, v) => {
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width))),
    y = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
  return image.data[(y * image.width + x) * 4 + 3];
};
// Each canopy triangle as its area, the share of it the image draws at the cut-off, and where along its branch it lies
// (the mesh's own u), sampled at the centres of 400 equal sub-triangles.
function triangles(levels, mesh, ring) {
  const g = levels.canopy[ring],
    uv = levels.textures.uvs[ring],
    p = g.positions,
    out = [],
    N = 20,
    cut = levels.textures.alphaCutoff * 255;
  for (let t = 0; t < g.indices.length; t += 3) {
    const [a, b, c] = [g.indices[t], g.indices[t + 1], g.indices[t + 2]],
      e = [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]),
      f = [0, 1, 2].map((k) => p[c * 3 + k] - p[a * 3 + k]),
      area = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2;
    let drawn = 0,
      n = 0;
    for (let i = 0; i < N; i++)
      for (let j = 0; i + j < N; j++)
        for (const o of i + j < N - 1 ? [1 / 3, 2 / 3] : [1 / 3]) {
          const wb = (i + o) / N,
            wc = (j + o) / N,
            wa = 1 - wb - wc,
            at = (k) => wa * uv[a * 2 + k] + wb * uv[b * 2 + k] + wc * uv[c * 2 + k];
          n++;
          if (alphaAt(levels.textures.baseColor, at(0), at(1)) >= cut) drawn++;
        }
    const along = [a, b, c].map((i) => mesh.canopy.uvs[i * 2]);
    out.push({ area, share: drawn / n, from: Math.min(...along), to: Math.max(...along) });
  }
  return out;
}

test('a near and a middle conifer spray drawn with its image is needle shoots, not a solid blade', () => {
  const shares = [];
  for (const species of CONIFER_SPECIES_IDS) {
    const levels = coniferLevels(species, { age: 'mature' });
    for (const ring of [0, 1]) {
      const mesh = generateConiferMesh(species, { age: 'mature', detail: ring === 0 ? 2 : 1 }),
        all = triangles(levels, mesh, ring),
        // Past the whorl's closed hub, where the branch stands alone.
        out = all.filter((t) => t.from > 0.3),
        area = out.reduce((s, t) => s + t.area, 0),
        drawn = out.reduce((s, t) => s + t.area * t.share, 0) / area,
        largest = Math.max(...out.map((t) => t.area)),
        solid = out.filter((t) => t.area > largest / 4 && t.share > 0.93);
      // One cut-out serves every species, so every species draws the same share; how low it may go is the crown gap's
      // test below, not a bound of its own.
      assert.ok(drawn < 0.85, `${species} ring ${ring}: ${drawn.toFixed(3)} of the outer sprays drawn`);
      shares[ring] ??= drawn;
      assert.ok(
        Math.abs(drawn - shares[ring]) < 0.005,
        `${species} ring ${ring}: ${drawn.toFixed(3)} against ${shares[ring]}`,
      );
      assert.equal(solid.length, 0, `${species} ring ${ring}: ${solid.length} large spray triangles drawn solid`);
      // KB-LOOK-TV-SPECKLE: a whorl's sprays still meet round the stem, so the hub stays whole.
      const hub = all.filter((t) => t.to <= 0.13);
      // A spiralled species (the cedar) builds no hub: its sprays start out along the branch.
      assert.equal(hub.length > 0, CONIFER_SPECIES[species].whorled, `${species} ring ${ring}: hub triangles`);
      for (const t of hub) assert.equal(t.share, 1, `${species} ring ${ring}: the hub is closed`);
    }
  }
});

test('the imposter is baked from the same shoots, and the cut-out can be turned off', () => {
  for (const species of CONIFER_SPECIES_IDS) {
    const near = generateConiferMesh(species, { age: 'mature' }),
      cut = generateConiferImposter(near),
      solid = generateConiferImposter(near, { cutout: false }),
      ratio = cut.coverage / solid.coverage;
    assert.ok(ratio > 0.7 && ratio < 0.98, `${species}: imposter coverage ${ratio.toFixed(3)} of the solid sprays'`);
    // The solid needle colour stays opaque round its uv, for the parts that draw no cut-out.
    const [u, v] = cut.solidUv;
    for (const [du, dv] of [
      [0, 0],
      [-8, -8],
      [8, 8],
    ])
      assert.equal(alphaAt(cut.image, u + du / 256, v + dv / 256), 255, `${species}: solid texel ${du}, ${dv}`);
    assert.equal(solid.sprayRegion, undefined);
    const plain = coniferLevels(species, { age: 'mature', cutout: false });
    for (let ring = 0; ring < 2; ring++)
      for (let k = 0; k < plain.textures.uvs[ring].length; k += 2) {
        assert.equal(plain.textures.uvs[ring][k], plain.textures.uvs[ring][0]);
        assert.equal(plain.textures.uvs[ring][k + 1], plain.textures.uvs[ring][1]);
      }
  }
});

// The side gap of a crown's cone as its near ring draws it: the share of 5 cm cells inside the cone that no drawn spray
// covers, seen level from 8 azimuths, a cell drawn where its centre falls on a triangle and the image's alpha there is
// at least `cut`. Beside it the gap Beer-Lambert gives through the same cone with the crown's own extinction (STAR x
// Massman's needle area density, ConiferCrownLight.extinction), shoots placed at random.
function crownGap(levels, uvs = levels.textures.uvs[0], cut = 128, ring = 0) {
  const cr = levels.crown,
    img = levels.textures.baseColor,
    g = levels.canopy[ring],
    P = g.positions,
    I = g.indices,
    C = 0.05,
    y0 = cr.height - cr.radius[1],
    y1 = cr.height + cr.radius[1],
    rb = cr.radius[0],
    rad = (y) => rb + (rb * cr.tip - rb) * ((y - y0) / (y1 - y0));
  let cells = 0,
    covered = 0,
    beer = 0;
  for (let a = 0; a < 8; a++) {
    const c = Math.cos((a * Math.PI) / 4),
      s = Math.sin((a * Math.PI) / 4),
      W = Math.ceil((2 * rb) / C) + 2,
      H = Math.ceil((y1 - y0) / C),
      drawn = new Uint8Array(W * H);
    for (let t = 0; t < I.length; t += 3) {
      const v = [I[t], I[t + 1], I[t + 2]],
        x = v.map((i) => W / 2 + (P[i * 3] * c + P[i * 3 + 2] * s) / C),
        y = v.map((i) => (y1 - P[i * 3 + 1]) / C),
        area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
      if (Math.abs(area) < 1e-12) continue;
      for (let yy = Math.max(0, Math.floor(Math.min(...y))); yy <= Math.min(H - 1, Math.ceil(Math.max(...y))); yy++)
        for (let xx = Math.max(0, Math.floor(Math.min(...x))); xx <= Math.min(W - 1, Math.ceil(Math.max(...x))); xx++) {
          const o = yy * W + xx;
          if (drawn[o]) continue;
          const qx = xx + 0.5,
            qy = yy + 0.5,
            w1 = ((qx - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (qy - y[0])) / area,
            w2 = ((x[1] - x[0]) * (qy - y[0]) - (qx - x[0]) * (y[1] - y[0])) / area,
            w0 = 1 - w1 - w2;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const u = w0 * uvs[v[0] * 2] + w1 * uvs[v[1] * 2] + w2 * uvs[v[2] * 2],
            vv = w0 * uvs[v[0] * 2 + 1] + w1 * uvs[v[1] * 2 + 1] + w2 * uvs[v[2] * 2 + 1];
          if (alphaAt(img, u, vv) >= cut) drawn[o] = 1;
        }
    }
    for (let yy = 0; yy < H; yy++)
      for (let xx = 0; xx < W; xx++) {
        const off = Math.abs((xx + 0.5 - W / 2) * C),
          r = rad(y1 - (yy + 0.5) * C);
        if (off >= r) continue;
        cells++;
        covered += drawn[yy * W + xx];
        beer += Math.exp(-cr.extinction * 2 * Math.sqrt(r * r - off * off));
      }
  }
  return { gap: 1 - covered / cells, beer: beer / cells };
}

test('the cut-out leaves a mature Douglas-fir crown the gap its needle density gives', () => {
  // The share the cut-out draws is set by the crown it stands for: a mature Douglas-fir's near ring, solid sprays, leaves
  // 0.349 of its cone open where Beer-Lambert with Massman's needle density gives 0.556; with the shoots cut out it
  // leaves 0.558. A cut-out drawing more than about half of each spray (the 0.5 the first test asked) would close the
  // crown past what the needles cover.
  const levels = coniferLevels('douglas-fir', { age: 'mature' }),
    { gap, beer } = crownGap(levels);
  assert.ok(Math.abs(beer - 0.556) < 0.005, `Beer-Lambert gap ${beer.toFixed(3)}`);
  assert.ok(Math.abs(gap - beer) < 0.03, `cut-out gap ${gap.toFixed(3)} against ${beer.toFixed(3)}`);
  // The guard still fails the defects it is for: solid blades (the bug) close the crown, and a thinned cut-out (the
  // texels at least 15 of 16 samples covered) opens it.
  const solid = new Float32Array(levels.textures.uvs[0].length);
  for (let k = 0; k < solid.length; k += 2) [solid[k], solid[k + 1]] = [0.75, 15 / 16];
  const blades = crownGap(levels, solid).gap,
    thin = crownGap(levels, undefined, 240).gap;
  assert.ok(Math.abs(blades - beer) > 0.15, `solid sprays ${blades.toFixed(3)}`);
  assert.ok(Math.abs(thin - beer) > 0.03, `thinned cut-out ${thin.toFixed(3)}`);
});

test('far sprays draw their whole outline: the middle ring is more open than its crown even solid', () => {
  // SPRAY_FAR_SHARE is ln g_B / ln g_s clamped to 1, g_B the crown's Beer-Lambert gap and g_s the middle ring's gap with
  // solid sprays. While the middle ring stays this sparse the share is 1; once it is denser, derive it again.
  assert.equal(SPRAY_FAR_SHARE, 1);
  for (const species of CONIFER_SPECIES_IDS)
    for (const age of ['pole', 'mature']) {
      const levels = coniferLevels(species, { age }),
        solid = new Float32Array(levels.textures.uvs[1].length);
      for (let k = 0; k < solid.length; k += 2) [solid[k], solid[k + 1]] = [0.75, 15 / 16];
      const { gap, beer } = crownGap(levels, solid, 128, 1),
        share = Math.log(beer) / Math.log(gap);
      assert.ok(
        share >= 1,
        `${species} ${age}: middle ring solid gap ${gap.toFixed(3)}, Beer ${beer.toFixed(3)}, share ${share.toFixed(2)}`,
      );
      assert.deepEqual(levels.textures.coverageFar, [1, 1, undefined]);
    }
  assert.equal(coniferLevels('douglas-fir', { age: 'mature', cutout: false }).textures.coverageFar, undefined);
});
