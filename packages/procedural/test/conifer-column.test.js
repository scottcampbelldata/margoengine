// KB-LOOK-TV-SPECKLE, rail-line: the speckles left on the timber-valley rail-line were single pixels of smoke sky in the
// inner tenth of near conifer crowns, between whorls, seen from the side. A spray's upright band started 12 percent along
// its branch, so between two whorls the column round the stem held only the stem and what the outer sprays put in front
// of it. Upright hub strips drawn solid into the internodes then closed it past Beer-Lambert where the fronds already
// stood across it (a mature Douglas-fir, a mature Swiss stone pine: KB-PROCEDURAL-ALPSCROWN1). The inner crown between
// whorls is now fronds (internodal and epicormic shoots, Ishii and Ford 2001), and the fronds that can stand in front of
// the column take their own key in each of six bands of the crown, the one that leaves that band's column its
// Beer-Lambert gap, so the column is as open as the crown it stands in: neither the old open column nor a closed one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONIFER_SPECIES_IDS, coniferLevels } from '../dist/conifers.js';

const alphaAt = (image, u, v) => {
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width))),
    y = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
  return image.data[(y * image.width + x) * 4 + 3];
};

// Marks the 5 cm cells of a level side view (azimuth c, s) whose centre falls on a triangle, where `uvs` is given only
// where the image's alpha there is at least `cut` (test/conifer-cutout.test.js, crownGap).
function raster(g, uvs, img, cut, W, H, C, c, s, y1, drawn) {
  const P = g.positions,
    I = g.indices;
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
        if (!uvs) {
          drawn[o] = 1;
          continue;
        }
        const u = w0 * uvs[v[0] * 2] + w1 * uvs[v[1] * 2] + w2 * uvs[v[2] * 2],
          vv = w0 * uvs[v[0] * 2 + 1] + w1 * uvs[v[1] * 2 + 1] + w2 * uvs[v[2] * 2 + 1];
        if (alphaAt(img, u, vv) >= cut) drawn[o] = 1;
      }
  }
}

// The side gap of the column round the stem (the inner tenth of the cone's base radius either side of the axis, the
// stem's own cells aside) as the near ring draws it with its cut-out, seen level from 8 azimuths, beside the gap
// Beer-Lambert gives each of those cells through the cone with the crown's extinction: the target the crown-gap guard
// of test/conifer-cutout.test.js holds the whole cone to.
function columnGap(levels, column = 0.1) {
  const cr = levels.crown,
    img = levels.textures.baseColor,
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
      drawn = new Uint8Array(W * H),
      stem = new Uint8Array(W * H);
    raster(levels.canopy[0], levels.textures.uvs[0], img, 128, W, H, C, c, s, y1, drawn);
    raster(levels.trunk[0], undefined, img, 128, W, H, C, c, s, y1, stem);
    for (let yy = 0; yy < H; yy++)
      for (let xx = 0; xx < W; xx++) {
        const o = yy * W + xx,
          off = Math.abs((xx + 0.5 - W / 2) * C),
          r = rad(y1 - (yy + 0.5) * C);
        if (off >= r || off >= column * rb || stem[o]) continue;
        cells++;
        covered += drawn[o];
        beer += Math.exp(-cr.extinction * 2 * Math.sqrt(r * r - off * off));
      }
  }
  return { gap: 1 - covered / cells, beer: beer / cells };
}

test('a near conifer`s column round the stem is as open as Beer-Lambert puts it, between whorls (KB-LOOK-TV-SPECKLE)', () => {
  // A mature Douglas-fir: before the first fix its column was 0.423 open against the 0.330 Beer-Lambert gives it, with
  // solid upright strips 0.231 against 0.336; solved band by band, inside the 0.03 the crown-gap guard of
  // test/conifer-cutout.test.js holds whole crowns to.
  const { gap, beer } = columnGap(coniferLevels('douglas-fir', { age: 'mature' }));
  assert.ok(Math.abs(gap - beer) < 0.03, `column gap ${gap.toFixed(3)} against Beer-Lambert ${beer.toFixed(3)}`);
  // Every species and age: before, columns were 0.04 to 0.15 more open than Beer-Lambert (0.147 a pole white pine), then
  // up to 0.23 closed (a mature Swiss stone pine); now within 0.1 either side (-0.003 to +0.06: the bottom band's column
  // below the lowest whorl holds no branches, where the cone does).
  for (const species of CONIFER_SPECIES_IDS)
    for (const age of ['pole', 'mature']) {
      const c = columnGap(coniferLevels(species, { age }));
      assert.ok(
        Math.abs(c.gap - c.beer) < 0.1,
        `${species} ${age}: column gap ${c.gap.toFixed(3)} against ${c.beer.toFixed(3)}`,
      );
    }
});
