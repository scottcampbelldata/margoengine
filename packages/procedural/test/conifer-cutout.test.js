// KB-PROCEDURAL-SPRAYBLADES1: a conifer standing beside the camera crossed the frame as huge flat triangles. Every near
// and middle spray sampled the imposter image's solid half, so a branch several metres long drew as one opaque blade.
// The levels now map the sprays onto a needle-shoot cut-out in the image, and the imposter is baked from the same one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONIFER_SPECIES,
  CONIFER_SPECIES_IDS,
  coniferDensityCap,
  coniferLevels,
  generateConiferImposter,
  generateConiferMesh,
} from '../dist/conifers.js';
import { short } from './alps-known.js';

const alphaAt = (image, u, v) => {
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width))),
    y = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
  return image.data[(y * image.width + x) * 4 + 3];
};
// The alpha a ring draws at its uv (u, v), as scatter reads it: a ring with a `repeat` region (the middle ring's
// boughs, KB-PROCEDURAL-SHOOTSCALE3) reads the region's texel at fract(uv) times its outline's alpha read once over
// `copies` (scatter `textures.outline`), every other ring the image at the uv. Reading the middle ring's uvs straight
// into the image (they run 0 to `copies`) drew almost none of it (KB-PROCEDURAL-CUTOUTREAD1).
const ringAlpha = (levels, ring, u, v) => {
  const { baseColor: img, repeat, outline } = levels.textures,
    r = repeat?.[ring];
  if (!r) return alphaAt(img, u, v);
  const fu = u - Math.floor(u),
    fv = v - Math.floor(v),
    tile = alphaAt(img, r[0] + fu * (r[2] - r[0]), r[1] + fv * (r[3] - r[1])),
    o = outline?.[ring];
  if (!o) return tile;
  const [ou0, ov0, ou1, ov1] = o.region;
  return (tile * alphaAt(img, ou0 + (u / o.copies[0]) * (ou1 - ou0), ov0 + (v / o.copies[1]) * (ov1 - ov0))) / 255;
};
// The atlas's solid hub texel: the imposter's square stands at the top of the image (the middle ring's tile and
// outline square below it), so a solid row 15/16 down that square sits at 15/16 of its height.
const solidUv = (levels) => [0.75, ((15 / 16) * levels.textures.baseColor.width) / levels.textures.baseColor.height];
// Each canopy triangle as its area, the share of it the image draws at the cut-off, and where along its branch it lies
// (the mesh's own u), sampled at the centres of N^2 equal sub-triangles (400 by default; a frond's single triangle
// spans the whole shoot pattern, which 400 alias, so its check takes 40,000, once a uv triple).
function triangles(levels, mesh, ring, cut = levels.textures.alphaCutoff * 255, uv = levels.textures.uvs[ring], N = 20) {
  const g = levels.canopy[ring],
    p = g.positions,
    out = [],
    seen = new Map();
  for (let t = 0; t < g.indices.length; t += 3) {
    const [a, b, c] = [g.indices[t], g.indices[t + 1], g.indices[t + 2]],
      e = [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]),
      f = [0, 1, 2].map((k) => p[c * 3 + k] - p[a * 3 + k]),
      area = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2;
    const tag = [a, b, c].map((i) => `${uv[i * 2]} ${uv[i * 2 + 1]}`).join(' ');
    let drawn = 0,
      n = 0;
    if (seen.has(tag)) [drawn, n] = seen.get(tag);
    else for (let i = 0; i < N; i++)
      for (let j = 0; i + j < N; j++)
        for (const o of i + j < N - 1 ? [1 / 3, 2 / 3] : [1 / 3]) {
          const wb = (i + o) / N,
            wc = (j + o) / N,
            wa = 1 - wb - wc,
            at = (k) => wa * uv[a * 2 + k] + wb * uv[b * 2 + k] + wc * uv[c * 2 + k];
          n++;
          if ((uv === levels.textures.uvs[ring] ? ringAlpha(levels, ring, at(0), at(1)) : alphaAt(levels.textures.baseColor, at(0), at(1))) >= cut) drawn++;
        }
    seen.set(tag, [drawn, n]);
    const along = [a, b, c].map((i) => (mesh.canopy ?? mesh).uvs[i * 2]);
    out.push({ area, share: drawn / n, from: Math.min(...along), to: Math.max(...along) });
  }
  return out;
}

// The share of the cut-out's outline past t = 0.3 (where a branch stands alone) its image draws at `density`, from two
// images of `mesh`: the outline is what a density no layout reaches draws.
function outlineShare(mesh, density) {
  const full = generateConiferImposter(mesh, { density: 1e6, normals: false }),
    at = generateConiferImposter(mesh, { density, normals: false }),
    [u0, v0, u1, v1] = full.sprayRegion,
    W = full.image.width,
    H = full.image.height;
  let outline = 0,
    drawn = 0;
  for (let y = Math.ceil(v0 * H); y < Math.floor(v1 * H); y++) {
    if ((y + 0.5 - v0 * H) / ((v1 - v0) * H) <= 0.3) continue;
    for (let x = Math.ceil(u0 * W); x < Math.floor(u1 * W); x++) {
      const k = (y * W + x) * 4 + 3;
      if (full.image.data[k] >= 128) {
        outline++;
        if (at.image.data[k] >= 128) drawn++;
      }
    }
  }
  return drawn / outline;
}

// The outer sprays' drawn share, by area, through the image at alpha `cut` (or `uv` in place of the levels').
const outerShare = (levels, mesh, cut, uv) => {
  const out = triangles(levels, mesh, 0, cut, uv).filter((t) => t.from > 0.3),
    area = out.reduce((s, t) => s + t.area, 0);
  return { out, drawn: out.reduce((s, t) => s + t.area * t.share, 0) / area };
};

// KB-PROCEDURAL-SHOOTSCALE1: the near ring's fronds, one triangle each from the hub's end (along 0.14) to the tip, and
// the share of them, by area, the image draws at alpha `cut` (or `uv` in place of the levels').
const frondShare = (levels, cut, uv) => {
  const out = triangles(levels, levels.canopy[0], 0, cut, uv, 200).filter((t) => t.from > 0.13 && t.to > 0.99),
    area = out.reduce((s, t) => s + t.area, 0);
  return { out, drawn: out.reduce((s, t) => s + t.area * t.share, 0) / area };
};
// The share of the image's frond triangle (across 0 and 1 at along 0.14, the tip at along 1) drawn at `density`, at
// the centres of 80,000 equal sub-triangles.
function frondImageShare(mesh, density) {
  const img = generateConiferImposter(mesh, { density, normals: false }),
    [u0, v0, u1, v1] = img.sprayRegion,
    N = 200;
  let drawn = 0,
    n = 0;
  for (let i = 0; i < N; i++)
    for (let j = 0; i + j < N; j++)
      for (const o of i + j < N - 1 ? [1 / 3, 2 / 3] : [1 / 3]) {
        const wb = (i + o) / N,
          wc = (j + o) / N,
          wa = 1 - wb - wc,
          across = wb + 0.5 * wc,
          along = 0.14 * (wa + wb) + wc;
        n++;
        if (alphaAt(img.image, u0 + across * (u1 - u0), v0 + along * (v1 - v0)) >= 128) drawn++;
      }
  return drawn / n;
}

test('the density cap is where the sky between shoots closes to one texel: 1.068 at 256 in the frond outline', () => {
  // KB-PROCEDURAL-CROWNGAP1: the cap was 1.15 by eye on the cut-out (1.3 a filled leaf with slits, 1.5 a blade), and
  // derived from the cut-out's own shoots and texels 1.138. KB-PROCEDURAL-SHOOTSCALE1: the near ring's fronds are
  // triangles tapering from their base, and the outline takes their chord, so the shoots end sooner towards the tip,
  // their mean taper rises and the same one-texel gap is met at 1.068. A finer image holds denser shoots apart.
  assert.ok(Math.abs(coniferDensityCap() - 1.068) < 0.02, `cap ${coniferDensityCap()}`);
  assert.ok(coniferDensityCap(128) < coniferDensityCap() && coniferDensityCap() < coniferDensityCap(512));
  assert.throws(() => coniferDensityCap(300), RangeError);
});

test('a near conifer spray drawn with its image is needle shoots, not a solid blade nor a thinned cut-out', () => {
  // The near ring's share (the middle ring's grown boughs draw the same cut-out, KB-PROCEDURAL-MIDPLATES1). Its fronds (KB-PROCEDURAL-SHOOTSCALE1) draw what the cut-out's frond
  // triangle draws at the cap: each frond is that triangle mapped flat onto its own, so a drawn share within 0.04 of the
  // image's is the cut-out as built. Solid sprays draw all of it and the thinned cut-out (texels at least 15 of 16
  // samples covered) 0.08 or more under it, outside both bounds.
  const cap = coniferDensityCap();
  for (const species of CONIFER_SPECIES_IDS) {
    const levels = coniferLevels(species, { age: 'mature' }),
      mesh = generateConiferMesh(species, { age: 'mature', detail: 2 }),
      density = levels.sprays.density,
      share = frondImageShare(mesh, density),
      most = share + 0.04,
      least = share - 0.04,
      { out, drawn } = frondShare(levels),
      largest = Math.max(...out.map((t) => t.area)),
      solid = out.filter((t) => t.area > largest / 4 && t.share > 0.93);
    assert.ok(density <= cap + 1e-12, `${species}: density ${density} over the cap ${cap}`);
    assert.ok(drawn <= most && drawn >= least, `${species}: ${drawn.toFixed(3)} drawn, ${least.toFixed(3)} to ${most.toFixed(3)}`);
    assert.equal(solid.length, 0, `${species}: ${solid.length} large spray triangles drawn solid`);
    // The guard fails what it is for: whole sprays over the cap's share, the thinned cut-out under the crown's.
    const whole = new Float32Array(levels.textures.uvs[0].length);
    for (let k = 0; k < whole.length; k += 2) [whole[k], whole[k + 1]] = solidUv(levels);
    assert.ok(frondShare(levels, undefined, whole).drawn > most, `${species}: solid sprays pass`);
    assert.ok(frondShare(levels, 240).drawn < least, `${species}: a thinned cut-out passes`);
    // KB-LOOK-TV-SPECKLE: a whorl's sprays still meet round the stem, so the hub stays whole, in both rings.
    for (const ring of [0, 1]) {
      const hub = triangles(levels, levels.canopy[ring], ring).filter(
        (t) => t.to <= 0.13,
      );
      // A spiralled species (the cedar) builds no cupped hub, its sprays start out along the branch, but every
      // species' near upright band stands from the stem into the internodes (test/conifer-column.test.js).
      assert.equal(hub.length > 0, CONIFER_SPECIES[species].whorled || ring === 0, `${species} ring ${ring}: hub triangles`);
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
// the tree's own needle area density, ConiferCrownLight.extinction), shoots placed at random.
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
          if ((uvs === levels.textures.uvs[ring] ? ringAlpha(levels, ring, u, vv) : alphaAt(img, u, vv)) >= cut) drawn[o] = 1;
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

test('every live crown, near and middle, leaves the gap its needle density gives (KB-PROCEDURAL-CROWNGAP1)', () => {
  // The rings are solved on a coarser raster (4 azimuths, 300 cells up the crown); measured here on 8 azimuths in 5 cm
  // cells. Before the solve a mature white pine drew 0.762 against 0.661 and a larch 0.767 against 0.545, and the middle
  // ring of a mature Douglas-fir 0.882 against 0.556.
  for (const species of CONIFER_SPECIES_IDS)
    for (const age of ['pole', 'mature', 'old']) {
      const levels = coniferLevels(species, { age });
      for (const ring of [0, 1]) {
        const { gap, beer } = crownGap(levels, levels.textures.uvs[ring], 128, ring);
        // KB-PROCEDURAL-ALPSCROWN1: pinned in conifer-alps.test.js.
        if (short(ring ? 'middle' : 'near', species, age)) continue;
        assert.ok(Math.abs(gap - beer) < 0.03, `${species} ${age} ring ${ring}: gap ${gap.toFixed(3)}, Beer ${beer.toFixed(3)}`);
      }
    }
});

test('the crown gap guard still fails the defects it is for', () => {
  // Solid blades (the bug of KB-PROCEDURAL-SPRAYBLADES1) close the crown, and a thinned cut-out (the texels at least 15
  // of 16 samples covered) opens it, each further from Beer than the 0.03 the gap check above allows. The bound is the
  // check's own: the old 0.15 was set against the gap drawn before the needle density was measured (Brown 1978).
  const levels = coniferLevels('douglas-fir', { age: 'mature' }),
    { beer } = crownGap(levels),
    solid = new Float32Array(levels.textures.uvs[0].length);
  for (let k = 0; k < solid.length; k += 2) [solid[k], solid[k + 1]] = solidUv(levels);
  const blades = crownGap(levels, solid).gap,
    thin = crownGap(levels, undefined, 240).gap;
  assert.ok(Math.abs(blades - beer) > 0.03, `solid sprays ${blades.toFixed(3)}, Beer ${beer.toFixed(3)}`);
  assert.ok(Math.abs(thin - beer) > 0.03, `thinned cut-out ${thin.toFixed(3)}, Beer ${beer.toFixed(3)}`);
});

// Spray layers over each cell of the crown's side view (8 azimuths, 5 cm cells, in the cone): the far crown's stacking.
function layers(levels, ring) {
  const cr = levels.crown,
    g = levels.canopy[ring],
    P = g.positions,
    I = g.indices,
    C = 0.05,
    y0 = cr.height - cr.radius[1],
    y1 = cr.height + cr.radius[1],
    rb = cr.radius[0],
    rad = (y) => rb + (rb * cr.tip - rb) * ((y - y0) / (y1 - y0)),
    out = [];
  for (let a = 0; a < 8; a++) {
    const c = Math.cos((a * Math.PI) / 4),
      s = Math.sin((a * Math.PI) / 4),
      W = Math.ceil((2 * rb) / C) + 2,
      H = Math.ceil((y1 - y0) / C),
      n = new Uint16Array(W * H);
    for (let t = 0; t < I.length; t += 3) {
      const v = [I[t], I[t + 1], I[t + 2]],
        x = v.map((i) => W / 2 + (P[i * 3] * c + P[i * 3 + 2] * s) / C),
        y = v.map((i) => (y1 - P[i * 3 + 1]) / C),
        area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
      if (Math.abs(area) < 1e-12) continue;
      for (let yy = Math.max(0, Math.floor(Math.min(...y))); yy <= Math.min(H - 1, Math.ceil(Math.max(...y))); yy++)
        for (let xx = Math.max(0, Math.floor(Math.min(...x))); xx <= Math.min(W - 1, Math.ceil(Math.max(...x))); xx++) {
          const qx = xx + 0.5,
            qy = yy + 0.5,
            w1 = ((qx - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (qy - y[0])) / area,
            w2 = ((x[1] - x[0]) * (qy - y[0]) - (qx - x[0]) * (y[1] - y[0])) / area;
          if (w1 >= 0 && w2 >= 0 && 1 - w1 - w2 >= 0) n[yy * W + xx]++;
        }
    }
    for (let yy = 0; yy < H; yy++)
      for (let xx = 0; xx < W; xx++)
        if (Math.abs((xx + 0.5 - W / 2) * C) < rad(y1 - (yy + 0.5) * C)) out.push(n[yy * W + xx]);
  }
  return out;
}

test('far crowns keep the gap: each spray layer passes 1 - c of a pixel, c its level-0 share, which box mips keep', () => {
  // Far off a spray's texels blend to their mean, its share c of the outline, and alpha to coverage (or the hashed test)
  // passes a share 1 - c of a pixel through each layer independently, so a cell under n layers stays open by (1 - c)^n.
  // With the middle ring's own layer counts this meets the needles' gap: no far share is needed (coverageFar unset).
  // The Poisson guess ln g_B / ln g_s from whole sprays (whorls clump them, so it is not Poisson) asked 0.56 for a
  // mature Douglas-fir and drew far crowns denser than near ones on frames.
  for (const species of CONIFER_SPECIES_IDS) {
    const levels = coniferLevels(species, { age: 'mature' }),
      mesh = generateConiferMesh(species, { age: 'mature', detail: 1 }),
      all = triangles(levels, mesh, 1),
      share = all.reduce((s, t) => s + t.area * t.share, 0) / all.reduce((s, t) => s + t.area, 0),
      n = layers(levels, 1),
      open = n.reduce((s, k) => s + (1 - share) ** k, 0) / n.length;
    assert.equal(levels.textures.coverageFar, undefined);
    // KB-PROCEDURAL-ALPSCROWN1: the krummholz crown's middle ring, pinned in conifer-alps.test.js.
    if (short('middle', species, 'mature')) continue;
    assert.ok(
      Math.abs(open - levels.sprays.beer) < 0.03,
      `${species}: far gap ${open.toFixed(3)} at share ${share.toFixed(3)}, Beer ${levels.sprays.beer.toFixed(3)}`,
    );
  }
});
