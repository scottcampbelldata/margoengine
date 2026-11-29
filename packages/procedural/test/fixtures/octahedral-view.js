// A CPU model of @margoengine/lod's octahedral imposter (packages/lod/src/imposter.ts) baked with `foliage`, for judging
// a tree's far ring against its near tree on the crown-view grid (fixtures/crown-view.js).
//
// `octahedralAtlas` bakes as `Imposter.bake` does: frames by frames orthographic views over the bounding sphere, view
// (i, j) looking down the octahedral (or, with `hemisphere`, hemi-octahedral) direction of (i / (frames - 1),
// j / (frames - 1)) with lod's screen basis, each frameSize by frameSize texels. Each texel is `samples` by `samples`
// subsamples of the surface litView lights (fixtures/lit-view.js `surfaceView`: alpha cut leaves, the shading normal
// turned to the view that sees it, the normal map applied), resolved as lod's `resolveCode` does with `foliage`: alpha
// the covered share (8 bits), the albedo premultiplied by it, the covered subsamples' mean depth (radius units), their
// mean normal kept as its direction and its length r (the spread, 31 steps), their mean n_y^2 and their mean
// max(0, n_y) (8 bits each). An empty
// texel holds a zero normal and, with `dilate` (default, as lod resolves), the mean depth of the covered subsamples of
// the 8 texels around it (0 when none is). A view is baked the first time a draw reads it.
//
// `octahedralView` draws the atlas as lod's `imposterShader` does, seen from far away (an orthographic eye): the three
// views around the eye's direction with the vertex stage's barycentric weights; each pixel's ray reprojected onto each
// view's plane through the centre with `steps` parallax steps on that view's depth; alpha and albedo bilinear on level
// 0; depth, normal and the two n_y moments at the nearest texel, those weighted by that texel's own alpha (so an empty
// texel adds nothing), the depth by the bilinear alpha. A soft bake's coverage is the views' alpha read Catmull-Rom
// (lod's `lod_cover`, `cubicWeights`; `coverage: 'bilinear'` reads the summed bilinear alpha as before), a binary
// bake's 2 alpha - 0.5, drawn as alpha to coverage on n by n samples a pixel with crown-view's ordered thresholds. With a
// sun the albedo takes lod's `lod_leaf_up` (`leafShade` with the third moment; `moments: 2` the two-moment lobe
// alone), or with `lambert` max(0, n . l) of the blended direction; with
// `occlude` crown-view's occlusion term at the reconstructed depth.
import { surfaceView } from "./lit-view.js";

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  unit = (v) => mul(v, 1 / (Math.hypot(...v) || 1)),
  sgn = (v) => (v >= 0 ? 1 : -1),
  clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// lod's octDecode, octEncode and frameBasis.
export function octDecode(x, y) {
  const h = 1 - Math.abs(x) - Math.abs(y);
  return unit(
    h < 0
      ? [(1 - Math.abs(y)) * sgn(x), h, (1 - Math.abs(x)) * sgn(y)]
      : [x, h, y],
  );
}
export function octEncode(d) {
  const s = Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]),
    x = d[0] / s,
    y = d[2] / s;
  return d[1] < 0
    ? [(1 - Math.abs(y)) * sgn(x), (1 - Math.abs(x)) * sgn(y)]
    : [x, y];
}
// lod's hemi-octahedral pair (the upper hemisphere over the whole square; a direction below the horizon reads as the
// horizon).
export function hemiDecode(x, y) {
  const px = (x + y) / 2,
    pz = (x - y) / 2;
  return unit([px, 1 - Math.abs(px) - Math.abs(pz), pz]);
}
export function hemiEncode(d) {
  const y = Math.max(0, d[1]),
    s = Math.abs(d[0]) + y + Math.abs(d[2]),
    px = d[0] / s,
    pz = d[2] / s;
  return [px + pz, px - pz];
}
function frameBasis(d) {
  const r = unit(cross(Math.abs(d[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0], d));
  return [r, cross(d, r)];
}

// The bake of `parts` (as litView takes them) over the sphere (center, radius).
export function octahedralAtlas(
  parts,
  {
    frames = 22,
    frameSize = 64,
    samples = 4,
    hemisphere = true,
    center,
    radius,
    dilate = true,
  },
) {
  const decode = hemisphere ? hemiDecode : octDecode;
  const tiles = new Map(),
    n = frames,
    fs = frameSize,
    s = samples;
  function tile(i, j) {
    const key = j * n + i;
    if (tiles.has(key)) return tiles.get(key);
    const d = decode((i / (n - 1)) * 2 - 1, (j / (n - 1)) * 2 - 1),
      [r, u] = frameBasis(d),
      S = fs * s,
      view = surfaceView(parts, d, r, u, center, (2 * radius) / S, S, S),
      alpha = new Float32Array(fs * fs),
      lum = new Float32Array(fs * fs),
      normal = new Float32Array(fs * fs * 3),
      depth = new Float32Array(fs * fs),
      count = new Uint16Array(fs * fs),
      second = new Float32Array(fs * fs),
      third = new Float32Array(fs * fs);
    for (let y = 0; y < fs; y++)
      for (let x = 0; x < fs; x++) {
        let covered = 0,
          l = 0,
          z = 0,
          yy = 0,
          up = 0,
          m = [0, 0, 0];
        for (let dy = 0; dy < s; dy++)
          for (let dx = 0; dx < s; dx++) {
            const k = (y * s + dy) * S + x * s + dx;
            if (!view.kind[k]) continue;
            covered++;
            l += view.albedo[k];
            z += view.depth[k];
            m = add(m, [
              view.normal[k * 3],
              view.normal[k * 3 + 1],
              view.normal[k * 3 + 2],
            ]);
            yy += view.normal[k * 3 + 1] ** 2;
            up += Math.max(0, view.normal[k * 3 + 1]);
          }
        const t = y * fs + x;
        if (!covered) continue;
        count[t] = covered;
        alpha[t] = Math.round((covered / (s * s)) * 255) / 255;
        lum[t] = (l / (s * s)) * (alpha[t] / (covered / (s * s)));
        depth[t] = z / covered / radius;
        second[t] = Math.round((yy / covered) * 255) / 255;
        third[t] = Math.round((up / covered) * 255) / 255;
        normal.set(
          mul(unit(m), Math.round((Math.hypot(...m) / covered) * 31) / 31),
          t * 3,
        );
      }
    // lod's resolve: an empty texel takes its 8 neighbours' covered subsamples' mean depth.
    if (dilate) {
      const own = Float32Array.from(depth);
      for (let y = 0; y < fs; y++)
        for (let x = 0; x < fs; x++) {
          if (count[y * fs + x]) continue;
          let z = 0,
            k = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const X = x + dx,
                Y = y + dy;
              if (X < 0 || Y < 0 || X >= fs || Y >= fs) continue;
              z += own[Y * fs + X] * count[Y * fs + X];
              k += count[Y * fs + X];
            }
          if (k) depth[y * fs + x] = z / k;
        }
    }
    const out = { alpha, lum, normal, depth, second, third };
    tiles.set(key, out);
    return out;
  }
  return {
    frames,
    frameSize,
    samples,
    hemisphere,
    center,
    radius,
    tile,
    get baked() {
      return tiles.size;
    },
  };
}

// lod's `lod_leaf`: E[max(0, n . l)] for normals of mean `mean` (length r, the spread) and mean n_y^2 `yy`, taking
// n . l as a Gaussian with that mean and the lobe's variance: n_y's own, the rest of 1 - r^2 shared evenly by the two
// horizontal axes (two moments as LEAN mapping keeps them, Olano and Baker 2010); the rectified mean is
// mu Phi(mu / s) + s phi(mu / s), Phi in Page's (1977) tanh form. With `up`, the mean max(0, n_y), lod's `lod_leaf_up`:
// the lobe's error under an overhead sun, up less the lobe there, added back weighted by max(0, l_y)^2.
const Phi = (z) =>
  0.5 * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z * z * z)));
export function leafShade(mean, yy, l, up) {
  if (up !== undefined)
    return Math.max(
      0,
      leafShade(mean, yy, l) +
        (up - leafShade(mean, yy, [0, 1, 0])) * Math.max(0, l[1]) ** 2,
    );
  const r = Math.min(1, Math.hypot(...mean)),
    vy = Math.max(0, yy - mean[1] * mean[1]),
    h = Math.max(0, (1 - r * r - vy) / 2),
    mu = dot(mean, l),
    s = Math.sqrt(
      Math.max(1e-8, vy * l[1] * l[1] + h * (l[0] * l[0] + l[2] * l[2])),
    ),
    z = clamp(mu / s, -8, 8);
  return mu * Phi(z) + (s * Math.exp(-0.5 * z * z)) / Math.sqrt(2 * Math.PI);
}

export function octahedralView(atlas, az, el, extent, cy, options = {}) {
  const {
      samples = 4,
      cells = 400,
      sun = null,
      occlude = false,
      radius: crownRadius = extent,
      steps = 4,
      lambert = false,
      moments = 3,
      coverage: read = "cubic",
    } = options,
    soft = options.soft ?? atlas.samples > 1,
    d = [
      Math.cos(el) * Math.sin(az),
      Math.sin(el),
      Math.cos(el) * Math.cos(az),
    ],
    u = unit([Math.cos(az), 0, -Math.sin(az)]),
    v = cross(d, u),
    origin = [0, cy, 0],
    pixel = (2 * extent) / cells,
    W = cells * samples,
    kind = new Uint8Array(W * W),
    lum = new Float32Array(W * W),
    L = sun ? unit(sun) : null,
    { frames: n, frameSize: fs, center: c, radius: R } = atlas,
    ray = mul(d, -1);
  // The vertex stage's three views and weights.
  const decode = atlas.hemisphere ? hemiDecode : octDecode,
    g = (atlas.hemisphere ? hemiEncode : octEncode)(d).map((e) =>
      clamp((e * 0.5 + 0.5) * (n - 1), 0, n - 1),
    ),
    base = g.map((e) => Math.min(Math.floor(e), n - 2)),
    f = [g[0] - base[0], g[1] - base[1]],
    views =
      f[0] + f[1] < 1
        ? [
            [base[0], base[1], 1 - f[0] - f[1]],
            [base[0] + 1, base[1], f[0]],
            [base[0], base[1] + 1, f[1]],
          ]
        : [
            [base[0] + 1, base[1] + 1, f[0] + f[1] - 1],
            [base[0] + 1, base[1], 1 - f[1]],
            [base[0], base[1] + 1, 1 - f[0]],
          ];
  const prepared = views.map(([i, j, w]) => {
    const dk = decode((i / (n - 1)) * 2 - 1, (j / (n - 1)) * 2 - 1),
      [rk, uk] = frameBasis(dk),
      dn = dot(ray, dk);
    return {
      w,
      dk,
      rk,
      uk,
      denom: Math.abs(dn) < 1e-6 ? -1e-6 : dn,
      data: w > 0 ? atlas.tile(i, j) : null,
    };
  });
  const half = 0.5 / fs,
    cellOf = (p, k) => {
      const l = mul(sub(p, c), 1 / R);
      return [dot(l, k.rk) * 0.5 + 0.5, -dot(l, k.uk) * 0.5 + 0.5];
    },
    inner = (cc) => cc.map((e) => clamp(e, half, 1 - half)),
    nearest = (cc) =>
      clamp(Math.floor(cc[1] * fs), 0, fs - 1) * fs +
      clamp(Math.floor(cc[0] * fs), 0, fs - 1),
    bilinear = (arr, cc) => {
      const fx = cc[0] * fs - 0.5,
        fy = cc[1] * fs - 0.5,
        x0 = Math.floor(fx),
        y0 = Math.floor(fy),
        ax = fx - x0,
        ay = fy - y0,
        at = (X, Y) => arr[clamp(Y, 0, fs - 1) * fs + clamp(X, 0, fs - 1)];
      return (
        (1 - ay) * ((1 - ax) * at(x0, y0) + ax * at(x0 + 1, y0)) +
        ay * ((1 - ax) * at(x0, y0 + 1) + ax * at(x0 + 1, y0 + 1))
      );
    },
    // lod's cubicWeights and lod_cover: Catmull-Rom over the 4 by 4 texels around, taps inside the tile, clamped 0..1.
    cubic = (t) => [
      (((-t + 2) * t - 1) * t) / 2,
      ((3 * t - 5) * t * t + 2) / 2,
      (((-3 * t + 4) * t + 1) * t) / 2,
      ((t - 1) * t * t) / 2,
    ],
    catmullRom = (arr, cc) => {
      const fx = cc[0] * fs - 0.5,
        fy = cc[1] * fs - 0.5,
        x0 = Math.floor(fx),
        y0 = Math.floor(fy),
        wx = cubic(fx - x0),
        wy = cubic(fy - y0);
      let sum = 0;
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++)
          sum +=
            wy[j] *
            wx[i] *
            arr[
              clamp(y0 - 1 + j, 0, fs - 1) * fs + clamp(x0 - 1 + i, 0, fs - 1)
            ];
      return clamp(sum, 0, 1);
    };
  if (read !== "cubic" && read !== "bilinear")
    throw new RangeError("octahedralView coverage is 'cubic' or 'bilinear'");
  for (let y = 0; y < cells; y++)
    for (let x = 0; x < cells; x++) {
      const p0 = add(
        add(origin, mul(u, (x + 0.5 - cells / 2) * pixel)),
        mul(v, (cells / 2 - y - 0.5) * pixel),
      );
      let a = 0,
        l = 0,
        along = 0,
        own = 0,
        yy = 0,
        up = 0,
        cover = 0,
        m = [0, 0, 0];
      for (const k of prepared) {
        if (!k.data) continue;
        const start = dot(sub(c, p0), k.dk) / k.denom;
        let cell = cellOf(add(p0, mul(ray, start)), k);
        for (let step = 0; step < steps; step++)
          cell = cellOf(
            add(
              p0,
              mul(
                ray,
                start + (k.data.depth[nearest(inner(cell))] * R) / k.denom,
              ),
            ),
            k,
          );
        if (!(Math.abs(cell[0] - 0.5) < 0.5 && Math.abs(cell[1] - 0.5) < 0.5))
          continue;
        const at = inner(cell),
          t = nearest(at),
          weight = k.w * bilinear(k.data.alpha, at),
          texel = k.w * k.data.alpha[t];
        a += weight;
        if (soft && read === "cubic") cover += k.w * catmullRom(k.data.alpha, at);
        l += k.w * bilinear(k.data.lum, at);
        along += (start + (k.data.depth[t] * R) / k.denom) * weight;
        own += texel;
        m = add(
          m,
          mul(
            [
              k.data.normal[t * 3],
              k.data.normal[t * 3 + 1],
              k.data.normal[t * 3 + 2],
            ],
            texel,
          ),
        );
        yy += k.data.second[t] * texel;
        up += k.data.third[t] * texel;
      }
      if (a <= 1e-6) continue;
      const coverage = soft
        ? read === "cubic"
          ? cover
          : a
        : clamp(2 * a - 0.5, 0, 1);
      let value = l / a;
      if (L)
        value *=
          own <= 1e-6
            ? leafShade([0, 0, 0], 1 / 3, L)
            : lambert
              ? Math.max(0, dot(unit(m), L))
              : leafShade(
                  mul(m, 1 / own),
                  yy / own,
                  L,
                  moments === 3 ? up / own : undefined,
                );
      if (occlude) {
        const z = dot(sub(add(p0, mul(ray, along / a)), origin), d);
        value *=
          0.45 +
          0.55 *
            Math.min(
              1,
              Math.max(0, (z + crownRadius) / (2 * crownRadius)) * 1.3,
            );
      }
      for (let sy = 0; sy < samples; sy++)
        for (let sx = 0; sx < samples; sx++) {
          if (coverage <= (sy * samples + sx + 0.5) / (samples * samples))
            continue;
          const i = (y * samples + sy) * W + x * samples + sx;
          kind[i] = 1;
          lum[i] = value;
        }
    }
  return { W, H: W, kind, lum, samples };
}

// The bounding sphere `Imposter.bake` takes: the centre of the parts' box and the farthest vertex from it, times 1.01.
export function boundingSphere(parts) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (const { geometry: g } of parts)
    for (let i = 0; i < g.positions.length; i += 3)
      for (let r = 0; r < 3; r++) {
        min[r] = Math.min(min[r], g.positions[i + r]);
        max[r] = Math.max(max[r], g.positions[i + r]);
      }
  const center = [0, 1, 2].map((r) => (min[r] + max[r]) / 2);
  let radius = 0;
  for (const { geometry: g } of parts)
    for (let i = 0; i < g.positions.length; i += 3)
      radius = Math.max(
        radius,
        Math.hypot(
          g.positions[i] - center[0],
          g.positions[i + 1] - center[1],
          g.positions[i + 2] - center[2],
        ),
      );
  return { center, radius: radius * 1.01 };
}
