// A lit orthographic view of tree parts on the crown-view grid (fixtures/crown-view.js: 400 by 400 cells, `extent`
// metres from the centre to the edge, seen from azimuth `az` and elevation `el`), for judging normals: each pixel's
// value is its albedo luminance times the sunlight a Lambertian surface takes, max(0, n . sun). The shading normal is
// what a double-sided draw uses (a back face flips its interpolated vertex normal) and, where a part has a `normal`
// map, the normal Scatter's textured pass decodes: the cotangent frame of Schueler (2006, 2013) from the surface's
// screen derivatives, ported line by line from scatterPerturb in packages/scatter/src/maps.ts.
const lin = (b) => {
  const v = b / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  unit = (v) => mul(v, 1 / (Math.hypot(...v) || 1));

// scatterPerturb (packages/scatter/src/maps.ts).
export function perturb(n, dp1, dp2, duv1, duv2, t) {
  const a = cross(dp2, n),
    b = cross(n, dp1),
    e = dot(dp1, a) >= 0 ? 1 : -1,
    tu = mul(add(mul(a, duv1[0]), mul(b, duv2[0])), e),
    tv = mul(add(mul(a, duv1[1]), mul(b, duv2[1])), -e),
    m = Math.max(dot(tu, tu), dot(tv, tv));
  if (!(m > 1e-30)) return n;
  const s = 1 / Math.sqrt(m);
  return unit(add(add(mul(tu, s * t[0]), mul(tv, s * t[1])), mul(n, t[2])));
}

export function litView(parts, az, el, extent, cy, sun) {
  const d = [
      Math.cos(el) * Math.sin(az),
      Math.sin(el),
      Math.cos(el) * Math.cos(az),
    ],
    u = unit([Math.cos(az), 0, -Math.sin(az)]),
    v = cross(d, u),
    s = surfaceView(parts, d, u, v, [0, cy, 0], extent / 200, 400, 400),
    L = unit(sun),
    lum = new Float32Array(s.W * s.H);
  for (let i = 0; i < lum.length; i++)
    if (s.kind[i])
      lum[i] =
        s.albedo[i] *
        Math.max(
          0,
          s.normal[i * 3] * L[0] +
            s.normal[i * 3 + 1] * L[1] +
            s.normal[i * 3 + 2] * L[2],
        );
  return { W: s.W, H: s.H, kind: s.kind, lum };
}

// The surface litView lights, on any orthographic grid: W by H cells of `cell` metres, centred on `origin`, looking
// down -d with screen right u and up v. Per cell: `kind` (1 leaf, 2 wood, 0 none), `depth` along d from `origin`, the
// albedo's linear luminance and the shading normal (three floats a cell).
export function surfaceView(parts, d, u, v, origin, cell, W, H) {
  const kind = new Uint8Array(W * H),
    depth = new Float32Array(W * H).fill(-Infinity),
    albedoOut = new Float32Array(W * H),
    normalOut = new Float32Array(W * H * 3);
  for (const {
    geometry: g,
    atlas,
    normal,
    albedo = [0.09, 0.075, 0.06],
  } of parts) {
    const P = g.positions,
      N = g.normals,
      I = g.indices,
      UV = g.uvs,
      n = P.length / 3,
      q = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const p = [
        P[i * 3] - origin[0],
        P[i * 3 + 1] - origin[1],
        P[i * 3 + 2] - origin[2],
      ];
      q[i * 3] = W / 2 + dot(p, u) / cell;
      q[i * 3 + 1] = H / 2 - dot(p, v) / cell;
      q[i * 3 + 2] = dot(p, d);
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
      const pa = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]],
        e1 = sub([P[b * 3], P[b * 3 + 1], P[b * 3 + 2]], pa),
        e2 = sub([P[c * 3], P[c * 3 + 1], P[c * 3 + 2]], pa),
        geo = cross(e1, e2),
        front = dot(geo, d) > 0,
        // Screen derivatives on the surface: a step of one pixel right (u) or down (-v), carried along the view to
        // the triangle's plane, and the uv change of that step.
        onPlane = (s) => sub(s, mul(d, dot(s, geo) / dot(d, geo))),
        dp1 = onPlane(mul(u, cell)),
        dp2 = onPlane(mul(v, -cell)),
        g11 = dot(e1, e1),
        g12 = dot(e1, e2),
        g22 = dot(e2, e2),
        det = g11 * g22 - g12 * g12,
        uvOf = (s) => {
          const r1 = dot(s, e1),
            r2 = dot(s, e2),
            al = (r1 * g22 - r2 * g12) / det,
            be = (r2 * g11 - r1 * g12) / det;
          return [
            al * (UV[b * 2] - UV[a * 2]) + be * (UV[c * 2] - UV[a * 2]),
            al * (UV[b * 2 + 1] - UV[a * 2 + 1]) +
              be * (UV[c * 2 + 1] - UV[a * 2 + 1]),
          ];
        },
        duv1 = normal ? uvOf(dp1) : null,
        duv2 = normal ? uvOf(dp2) : null;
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
          let albedoLum,
            k = -1;
          if (atlas) {
            const tu = w0 * UV[a * 2] + w1 * UV[b * 2] + w2 * UV[c * 2],
              tv = w0 * UV[a * 2 + 1] + w1 * UV[b * 2 + 1] + w2 * UV[c * 2 + 1],
              tx = Math.min(atlas.width - 1, Math.floor(tu * atlas.width)),
              ty = Math.min(atlas.height - 1, Math.floor(tv * atlas.height));
            k = (ty * atlas.width + tx) * 4;
            if (atlas.data[k + 3] < 128) continue;
            albedoLum =
              0.2126 * lin(atlas.data[k]) +
              0.7152 * lin(atlas.data[k + 1]) +
              0.0722 * lin(atlas.data[k + 2]);
          } else
            albedoLum =
              0.2126 * albedo[0] + 0.7152 * albedo[1] + 0.0722 * albedo[2];
          let sn = unit(
            [0, 1, 2].map(
              (j) => w0 * N[a * 3 + j] + w1 * N[b * 3 + j] + w2 * N[c * 3 + j],
            ),
          );
          if (!front) sn = mul(sn, -1);
          if (normal && k >= 0) {
            const m = [0, 1, 2].map((j) => (normal.data[k + j] / 255) * 2 - 1);
            sn = perturb(sn, dp1, dp2, duv1, duv2, [
              m[0],
              m[1],
              Math.max(m[2], 0),
            ]);
          }
          albedoOut[i] = albedoLum;
          normalOut.set(sn, i * 3);
          depth[i] = z;
          kind[i] = atlas ? 1 : 2;
        }
    }
  }
  return { W, H, kind, depth, albedo: albedoOut, normal: normalOut };
}
