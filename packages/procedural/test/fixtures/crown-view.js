// The orthographic crown view the broadleaf tests share (KB-PROCEDURAL-OAKBLOB1): a tree drawn from an azimuth and an
// elevation with a z-buffer, leaf cards cut by their atlas' alpha, and the gap measures taken from it.
const lin = (b) => {
  const v = b / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const unit = (v) => {
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
};

// `parts` are { geometry, atlas?, leaf? }: a geometry drawn as bark (kind 2), or as leaves (kind 1) when it comes with an
// atlas image {width, height, data} (a texel counting where its alpha is 128 or more) or `leaf: true` (opaque). The grid has 400 cells across
// the tree's own radius, so one tolerance fits a sapling and an old oak. The picture is centred on the point (0, cy, 0) and `extent` metres reach half way across it.
// With `samples` n above 1 every cell is n by n samples (the grid 400 n across; `pixelCover` counts them a pixel), and a
// part marked `soft` covers a sample where its alpha passes that sample's ordered threshold, (k + 0.5) / n^2 for
// sample k of its pixel: soft alpha drawn as alpha to coverage draws it. The alpha is read once a pixel at its centre,
// as Scatter reads it: bilinear on level 0 where the atlas is magnified, `spanAlpha` where it is minified; its colour
// once a pixel too (`trilinearLum`). Where a texel spans more than a pixel
// (with `samples` above 1), each pixel draws it binary instead with the chance 1 - min(1, (ru + rv) / 2), as Scatter's
// `scatterSharp` does: covered where `pcg` of its cell of 2^ceil(log2 ru) by 2^ceil(log2 rv) texels is under the alpha. A part marked
// `edgeFade` as well, with `keep` (its normal map image), keeps each texel as Scatter's `textures.edgeFade` draws it:
// where the threshold t (the normal map's alpha, read on the level whose texels are at least a pixel, each level's
// texel the first of its block) has (t + 0.5) / 256 under min(1, sqrt(3) |n . d|), n the face normal, d the view.
// Scatter makes both choices once a pixel, so they are made here at the pixel's centre.
// pcg2d (Jarzynski and Olano 2020) of the cell (x, y), its first word as a chance in [0, 1): Scatter's `scatterPcg`.
export function pcg(x, y) {
  let a = x >>> 0,
    b = y >>> 0;
  a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
  b = (Math.imul(b, 1664525) + 1013904223) >>> 0;
  a = (a + Math.imul(b, 1664525)) >>> 0;
  b = (b + Math.imul(a, 1664525)) >>> 0;
  a = (a ^ (a >>> 16)) >>> 0;
  b = (b ^ (b >>> 16)) >>> 0;
  a = (a + Math.imul(b, 1664525)) >>> 0;
  return ((a ^ (a >>> 16)) >>> 8) / 16777216;
}

// The atlas' alpha as box mips (level 0 its own, each level the mean of the 2 by 2 texels under it), kept a atlas.
const alphaMips = new WeakMap();
function alphaLevel(atlas, level) {
  let list = alphaMips.get(atlas);
  if (!list) {
    const a = new Float32Array(atlas.width * atlas.height);
    for (let i = 0; i < a.length; i++) a[i] = atlas.data[i * 4 + 3];
    alphaMips.set(atlas, (list = [{ w: atlas.width, h: atlas.height, a }]));
  }
  while (list.length <= level) {
    const p = list[list.length - 1],
      w = Math.max(1, p.w >> 1),
      h = Math.max(1, p.h >> 1),
      a = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) s += p.a[Math.min(p.h - 1, y * 2 + dy) * p.w + Math.min(p.w - 1, x * 2 + dx)];
        a[y * w + x] = s / 4;
      }
    list.push({ w, h, a });
  }
  return list[level];
}
// A soft part's colour as the GPU samples it once a pixel and writes to every sample it covers: trilinear in linear
// light (an sRGB texture) at the pixel's centre, on level log2(rate) (the sampler's anisotropy not modelled), as the
// atlas' linear luminance, which filters as the colour does. Scatter premultiplies a coverage ring's colour by its
// alpha and divides by the filtered alpha, so the luminance is filtered premultiplied and divided here too. Level 0 is
// the atlas' own; each level the mean of the 2 by 2 texels under it (Scatter's colour mips average in linear light).
const lumMips = new WeakMap();
function trilinearLum(atlas, u, v, rate) {
  let list = lumMips.get(atlas);
  if (!list) {
    const a = new Float32Array(atlas.width * atlas.height);
    for (let i = 0; i < a.length; i++)
      a[i] =
        (atlas.data[i * 4 + 3] / 255) *
        (0.2126 * lin(atlas.data[i * 4]) + 0.7152 * lin(atlas.data[i * 4 + 1]) + 0.0722 * lin(atlas.data[i * 4 + 2]));
    lumMips.set(atlas, (list = [{ w: atlas.width, h: atlas.height, a }]));
  }
  const top = Math.floor(Math.log2(Math.max(atlas.width, atlas.height))),
    lod = Math.min(Math.max(0, Math.log2(rate)), top),
    l0 = Math.floor(lod),
    f = lod - l0;
  while (list.length <= Math.min(l0 + 1, top)) {
    const p = list[list.length - 1],
      w = Math.max(1, p.w >> 1),
      h = Math.max(1, p.h >> 1),
      a = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let t = 0;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) t += p.a[Math.min(p.h - 1, y * 2 + dy) * p.w + Math.min(p.w - 1, x * 2 + dx)];
        a[y * w + x] = t / 4;
      }
    list.push({ w, h, a });
  }
  const bil = (m) => {
    const fx = u * m.w - 0.5,
      fy = v * m.h - 0.5,
      x0 = Math.floor(fx),
      y0 = Math.floor(fy),
      ax = fx - x0,
      ay = fy - y0,
      g = (X, Y) => m.a[Math.max(0, Math.min(m.h - 1, Y)) * m.w + Math.max(0, Math.min(m.w - 1, X))];
    return (
      (1 - ay) * ((1 - ax) * g(x0, y0) + ax * g(x0 + 1, y0)) + ay * ((1 - ax) * g(x0, y0 + 1) + ax * g(x0 + 1, y0 + 1))
    );
  };
  const trilinear = (levels) =>
      f > 0 && l0 + 1 <= top ? (1 - f) * bil(levels[l0]) + f * bil(levels[l0 + 1]) : bil(levels[l0]),
    alphas = [];
  for (let k = 0; k <= Math.min(l0 + 1, top); k++) alphas.push(alphaLevel(atlas, k));
  return trilinear(list) / Math.max(trilinear(alphas) / 255, 1 / 255);
}
// A magnified soft part's alpha as the GPU samples it once a pixel: bilinear on level 0 at the pixel's centre.
function bilinearAlpha(atlas, u, v) {
  const m = alphaLevel(atlas, 0),
    fx = u * m.w - 0.5,
    fy = v * m.h - 0.5,
    x0 = Math.floor(fx),
    y0 = Math.floor(fy),
    ax = fx - x0,
    ay = fy - y0,
    g = (X, Y) => m.a[Math.max(0, Math.min(m.h - 1, Y)) * m.w + Math.max(0, Math.min(m.w - 1, X))];
  return Math.round(
    (1 - ay) * ((1 - ax) * g(x0, y0) + ax * g(x0 + 1, y0)) + ay * ((1 - ax) * g(x0, y0 + 1) + ax * g(x0 + 1, y0 + 1)),
  );
}
// A minified soft part's alpha as Scatter's `scatterSpan` reads it: on level L = floor(log2 rate) (texels 1/2 to 1
// pixel), each axis takes its own texel or the pair under its level L + 1 texel, the pair with the chance
// 1 - min(1, max(0, 2 - r / 2^L)) for that axis' rate r, so each axis' footprint is a pixel on average and the axes
// are independent (their product, a feature's partly covered area, a pixel's on average too).
function spanAlpha(atlas, u, v, rate, ru, rv) {
  const top = Math.floor(Math.log2(Math.max(atlas.width, atlas.height))),
    level = Math.min(Math.floor(Math.log2(rate)), top),
    m = alphaLevel(atlas, level),
    x = Math.max(0, Math.min(m.w - 1, Math.floor(u * m.w))),
    y = Math.max(0, Math.min(m.h - 1, Math.floor(v * m.h))),
    bx = x & ~1,
    by = y & ~1,
    s = 2 ** level,
    pu = Math.min(1, Math.max(0, 2 - ru / s)),
    pv = Math.min(1, Math.max(0, 2 - rv / s)),
    xs =
      pcg(((bx >>> 1) + 0x51ed27) >>> 0, ((by >>> 1) ^ Math.imul(level, 0x9e3779b9)) >>> 0) < pu
        ? [x]
        : [bx, Math.min(m.w - 1, bx + 1)],
    ys =
      pcg(((bx >>> 1) + 0x3c6ef3) >>> 0, ((by >>> 1) ^ Math.imul(level + 64, 0x9e3779b9)) >>> 0) < pv
        ? [y]
        : [by, Math.min(m.h - 1, by + 1)];
  let sum = 0;
  for (const Y of ys) for (const X of xs) sum += m.a[Y * m.w + X];
  return Math.round(sum / (xs.length * ys.length));
}

export function view(parts, az, el, extent, cy, radius = extent, samples = 1) {
  const d = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)],
    u = unit([Math.cos(az), 0, -Math.sin(az)]),
    v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]],
    cell = extent / (200 * samples),
    W = 400 * samples,
    H = 400 * samples,
    kind = new Uint8Array(W * H),
    depth = new Float32Array(W * H).fill(-Infinity),
    lum = new Float32Array(W * H),
    // |cos| of the front face against the view at each sample (the streak measure of edge-on faces).
    facing = new Float32Array(W * H);
  const project = (x, y, z) => [
    W / 2 + (x * u[0] + y * u[1] + z * u[2]) / cell,
    H / 2 - (x * v[0] + (y - cy) * v[1] + z * v[2]) / cell,
    x * d[0] + y * d[1] + z * d[2],
  ];
  for (const {
    geometry: g,
    atlas,
    leaf,
    albedo = [0.09, 0.075, 0.06],
    occlude = false,
    soft = false,
    edgeFade = false,
    keep = null,
  } of parts) {
    if (edgeFade && !keep) throw new Error('edgeFade needs the keep thresholds (the normal map image)');
    const P = g.positions,
      I = g.indices,
      UV = g.uvs,
      n = P.length / 3,
      q = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const [x, y, z] = project(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      q[i * 3] = x;
      q[i * 3 + 1] = y;
      q[i * 3 + 2] = z;
    }
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [I[t], I[t + 1], I[t + 2]],
        ax = q[a * 3],
        ay = q[a * 3 + 1],
        bx = q[b * 3],
        by = q[b * 3 + 1],
        cx = q[c * 3],
        cy2 = q[c * 3 + 1],
        area = (bx - ax) * (cy2 - ay) - (by - ay) * (cx - ax);
      if (!area) continue;
      // The atlas' screen rates in texels a pixel: the larger (rate) and along u and v (ru, rv).
      let rate = 1,
        ru = 1,
        rv = 1;
      if (atlas) {
        const du1 = (UV[b * 2] - UV[a * 2]) * atlas.width,
          dv1 = (UV[b * 2 + 1] - UV[a * 2 + 1]) * atlas.height,
          du2 = (UV[c * 2] - UV[a * 2]) * atlas.width,
          dv2 = (UV[c * 2 + 1] - UV[a * 2 + 1]) * atlas.height,
          dudx = ((du1 * (cy2 - ay) - du2 * (by - ay)) / area) * samples,
          dudy = ((du2 * (bx - ax) - du1 * (cx - ax)) / area) * samples,
          dvdx = ((dv1 * (cy2 - ay) - dv2 * (by - ay)) / area) * samples,
          dvdy = ((dv2 * (bx - ax) - dv1 * (cx - ax)) / area) * samples;
        rate = Math.max(Math.hypot(dudx, dvdx), Math.hypot(dudy, dvdy));
        ru = Math.max(Math.abs(dudx), Math.abs(dudy));
        rv = Math.max(Math.abs(dvdx), Math.abs(dvdy));
      }
      const lod = Math.min(
          Math.max(0, Math.ceil(Math.log2(rate))),
          Math.floor(Math.log2(atlas ? Math.max(atlas.width, atlas.height) : 1)),
        ),
        sharp = soft && samples > 1 && rate < 1,
        lu = Math.ceil(Math.log2(ru)),
        lv = Math.ceil(Math.log2(rv)),
        kk = -lu * 32 - lv,
        k2 = Math.imul(kk * 2, 0x9e3779b9),
        k3 = Math.imul(kk * 2 + 1, 0x9e3779b9),
        binaryChance = 1 - Math.min(1, (ru + rv) / 2);
      const tn = (() => {
        const e = [0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]),
          f = [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]),
          m = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
        return Math.abs(m[0] * d[0] + m[1] * d[1] + m[2] * d[2]) / (Math.hypot(...m) || 1);
      })();
      let fade = 1;
      if (edgeFade) {
        const e = [0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]),
          f = [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]),
          m = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
        fade = Math.min(
          1,
          (Math.sqrt(3) * Math.abs(m[0] * d[0] + m[1] * d[1] + m[2] * d[2])) / (Math.hypot(...m) || 1),
        );
      }
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
        x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx))),
        y0 = Math.max(0, Math.floor(Math.min(ay, by, cy2))),
        y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy2)));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5,
            py = y + 0.5,
            w0 = ((bx - px) * (cy2 - py) - (by - py) * (cx - px)) / area,
            w1 = ((cx - px) * (ay - py) - (cy2 - py) * (ax - px)) / area,
            w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * q[a * 3 + 2] + w1 * q[b * 3 + 2] + w2 * q[c * 3 + 2],
            i = y * W + x;
          if (z <= depth[i]) continue;
          if (atlas) {
            const tu = w0 * UV[a * 2] + w1 * UV[b * 2] + w2 * UV[c * 2],
              tv = w0 * UV[a * 2 + 1] + w1 * UV[b * 2 + 1] + w2 * UV[c * 2 + 1],
              tx = Math.min(atlas.width - 1, Math.floor(tu * atlas.width)),
              ty = Math.min(atlas.height - 1, Math.floor(tv * atlas.height));
            // The pixel's own uv (its centre on the triangle's plane), where Scatter makes its once-a-pixel choices.
            let su = tu,
              sv = tv;
            if (samples > 1) {
              const qx = (Math.floor(x / samples) + 0.5) * samples,
                qy = (Math.floor(y / samples) + 0.5) * samples,
                v0 = ((bx - qx) * (cy2 - qy) - (by - qy) * (cx - qx)) / area,
                v1 = ((cx - qx) * (ay - qy) - (cy2 - qy) * (ax - qx)) / area,
                v2 = 1 - v0 - v1;
              su = v0 * UV[a * 2] + v1 * UV[b * 2] + v2 * UV[c * 2];
              sv = v0 * UV[a * 2 + 1] + v1 * UV[b * 2 + 1] + v2 * UV[c * 2 + 1];
            }
            let alpha = atlas.data[(ty * atlas.width + tx) * 4 + 3];
            if (soft && samples > 1)
              alpha = rate > 1 ? spanAlpha(atlas, su, sv, rate, ru, rv) : bilinearAlpha(atlas, su, sv);
            if (fade < 1) {
              const s = 2 ** lod,
                kx = Math.max(0, Math.min(keep.width - 1, Math.floor((su * keep.width) / s) * s)),
                ky = Math.max(0, Math.min(keep.height - 1, Math.floor((sv * keep.height) / s) * s));
              if ((keep.data[(ky * keep.width + kx) * 4 + 3] + 0.5) / 256 >= fade) alpha = 0;
            }
            if (sharp && alpha > 0 && alpha < 255) {
              const cx0 = Math.floor(su * atlas.width * 2 ** -lu) >>> 0,
                cy0 = Math.floor(sv * atlas.height * 2 ** -lv) >>> 0;
              if (pcg((cx0 + k3) >>> 0, cy0) < binaryChance) alpha = pcg((cx0 + k2) >>> 0, cy0) < alpha / 255 ? 255 : 0;
            }
            if (
              soft ? alpha / 255 <= ((y % samples) * samples + (x % samples) + 0.5) / (samples * samples) : alpha < 128
            )
              continue;
            const o = (ty * atlas.width + tx) * 4;
            lum[i] =
              soft && samples > 1
                ? trilinearLum(atlas, su, sv, rate)
                : 0.2126 * lin(atlas.data[o]) + 0.7152 * lin(atlas.data[o + 1]) + 0.0722 * lin(atlas.data[o + 2]);
          } else lum[i] = 0.2126 * albedo[0] + 0.7152 * albedo[1] + 0.0722 * albedo[2];
          // The occlusion term the imposter bakes: the crown's near side full, its far side darker.
          if (occlude) lum[i] *= 0.45 + 0.55 * Math.min(1, Math.max(0, (z - cy * d[1] + radius) / (2 * radius)) * 1.3);
          depth[i] = z;
          facing[i] = tn;
          kind[i] = atlas || leaf ? 1 : 2;
        }
    }
  }
  // Image row of the point (0, y, 0): where the crown base cuts the picture.
  return { W, H, kind, depth, lum, facing, samples, rowOf: (y) => H / 2 - ((y - cy) * v[1]) / cell };
}

// Covered samples of each 400 by 400 pixel of a `view` drawn with `samples` above 1.
export function pixelCover(image) {
  const n = image.samples,
    w = image.W / n,
    out = new Uint8Array(w * w);
  for (let y = 0; y < image.H; y++)
    for (let x = 0; x < image.W; x++) if (image.kind[y * image.W + x]) out[Math.floor(y / n) * w + Math.floor(x / n)]++;
  return out;
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function hull(points) {
  points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const lower = [],
    upper = [];
  for (const p of points) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (const p of points.slice().reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
// Pixels of `image` (rows above `cutRow` only: the crown, not the bare bole) inside a convex polygon, and how many are covered.
function inside(image, poly, cutRow) {
  let total = 0,
    covered = 0;
  for (let y = 0; y < Math.min(image.H, cutRow); y++) {
    let lo = Infinity,
      hi = -Infinity;
    const py = y + 0.5;
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k],
        b = poly[(k + 1) % poly.length];
      if ((a[1] <= py && b[1] > py) || (b[1] <= py && a[1] > py)) {
        const x = a[0] + ((py - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    }
    for (let x = Math.max(0, Math.ceil(lo - 0.5)); x <= Math.min(image.W - 1, Math.floor(hi - 0.5)); x++) {
      total++;
      if (image.kind[y * image.W + x]) covered++;
    }
  }
  return { total, covered };
}

// The gap measures of one view: `gap` the sky share inside the silhouette's convex hull, `inner` the sky share inside
// that hull shrunk to 0.8 about its centroid, `bark` the bark share of the covered crown pixels.
export function crownStats(image, cutRow) {
  const pts = [];
  let bark = 0,
    covered = 0;
  for (let y = 0; y < Math.min(image.H, cutRow); y++)
    for (let x = 0; x < image.W; x++) {
      const k = image.kind[y * image.W + x];
      if (!k) continue;
      pts.push([x + 0.5, y + 0.5]);
      covered++;
      if (k === 2) bark++;
    }
  const h = hull(pts),
    cx = h.reduce((s, p) => s + p[0], 0) / h.length,
    cy = h.reduce((s, p) => s + p[1], 0) / h.length,
    full = inside(image, h, cutRow),
    small = inside(
      image,
      h.map((p) => [cx + (p[0] - cx) * 0.8, cy + (p[1] - cy) * 0.8]),
      cutRow,
    );
  return {
    gap: 1 - full.covered / full.total,
    inner: 1 - small.covered / small.total,
    bark: bark / covered,
  };
}

export const AZIMUTHS = Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4);
export const ELEVATIONS = [0, (10 * Math.PI) / 180, (30 * Math.PI) / 180];

// Mean gap measures of a tree over 8 azimuths and three elevations (and each view's own, for the bounds).
export function crownMeasures(parts, extent, cy, crownBase) {
  const views = [];
  for (const el of ELEVATIONS)
    for (const az of AZIMUTHS) {
      const image = view(parts, az, el, extent, cy);
      views.push(crownStats(image, image.rowOf(crownBase)));
    }
  const mean = (key) => views.reduce((s, v) => s + v[key], 0) / views.length;
  return { views, gap: mean('gap'), inner: mean('inner'), bark: mean('bark') };
}
