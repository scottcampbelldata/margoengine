// A CPU twin of the flame volume's `zone()` (packages/vfx/src/flame.ts, the WGSL shader) for a surface fire on flat
// ground: the same value noise (shared/noise-wgsl.js), fbm and fields in float64. Tests use it to measure what the
// shader's field does where a ray meets the flame (KB-VFX-FLAMELOOK1); flame-zone.test.js checks that the shader still
// writes the expressions mirrored here, so the twin cannot drift from it unnoticed.
const u32 = (x) => x >>> 0;
const mul = (a, b) => Math.imul(a, b) >>> 0;
export function hash1(n) {
  let x = u32(mul(u32(n), 747796405) + 2891336453);
  x = mul(u32((x >>> ((x >>> 28) + 4)) ^ x), 277803737);
  x = u32((x >>> 22) ^ x);
  return x / 4294967295;
}
export const hash3 = (x, y, z) =>
  hash1(
    u32(mul(u32(x), 73856093) ^ mul(u32(y), 19349663) ^ mul(u32(z), 83492791)),
  );
const mix = (a, b, t) => a + (b - a) * t;
export function vnoise3(x, y, z) {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    iz = Math.floor(z);
  const fx = x - ix,
    fy = y - iy,
    fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx),
    sy = fy * fy * (3 - 2 * fy),
    sz = fz * fz * (3 - 2 * fz);
  const h = (i, j, k) => hash3(ix + i, iy + j, iz + k);
  const a = mix(
    mix(h(0, 0, 0), h(1, 0, 0), sx),
    mix(h(0, 1, 0), h(1, 1, 0), sx),
    sy,
  );
  const b = mix(
    mix(h(0, 0, 1), h(1, 0, 1), sx),
    mix(h(0, 1, 1), h(1, 1, 1), sx),
    sy,
  );
  return mix(a, b, sz);
}
export function vnoise1(v) {
  const i = Math.floor(v),
    f = v - i,
    s = f * f * (3 - 2 * f),
    a = u32(i | 0);
  return mix(hash1(a), hash1(a + 1), s);
}
export const fbm = (x, y, z) =>
  0.5161 * vnoise3(x, y, z) +
  0.2581 * vnoise3(x * 2.03 + 17.1, y * 2.03 + 3.7, z * 2.03 + 9.2) +
  0.129 * vnoise3(x * 4.07 + 5.3, y * 4.07 + 11.9, z * 4.07 + 2.1) +
  0.0645 * vnoise3(x * 8.11 + 9.7, y * 8.11 + 1.3, z * 8.11 + 13.4) +
  0.0323 * vnoise3(x * 16.3 + 3.1, y * 16.3 + 7.7, z * 16.3 + 5.9);
export const smoothstep = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
/** The shader's SKIN_SPREAD and FOOT_LIFT (flame.ts); a flame from `surfaceFlame` may override them as skinSpread and footLift. */
export const SKIN_SPREAD = 1.0,
  FOOT_LIFT = 0.25;
/** The shader's FOOT_DEPTH: the troughs reach in from the lot's nearest edge, fading over this span of wavelengths. */
export const FOOT_DEPTH = [0.5, 1.0];
/** McCaffrey's centreline excess temperature share at h flame lengths (the shader's `mccaffrey`). */
export function mccaffrey(h) {
  if (h <= 0.4) return 1;
  const z = h * 0.2;
  return Math.min(
    1,
    z <= 0.2 ? (1.9 / 6.8) ** 2 / z : (1.1 / 6.8) ** 2 * z ** (-5 / 3),
  );
}
/**
 * The uniforms `zone()` reads for an upright surface flame of length `L` (m) and footprint `fp` (m) at time `time` (s),
 * as Flame writes them with the default look (size, tongues, flicker 1) and seed `seed`, leaning `lean` ([x, z] metres
 * across per metre up, the shader's shape.z and shape.w; q stays the point before the lean).
 */
export function surfaceFlame({
  L = 8,
  fp = [14, 8],
  time = 0,
  seed = 0,
  lean = [0, 0],
} = {}) {
  const rise = 0.5 * Math.sqrt(9.81 * L),
    a = fp[0] * fp[1],
    diameter = Math.sqrt((4 * a) / Math.PI),
    f = 1.5 / Math.sqrt(diameter);
  return {
    L,
    sx: fp[0] / 2,
    sy: fp[1] / 2,
    rise,
    f,
    wave: rise / f,
    s: 0.22 * L,
    flicker: 1,
    diameter,
    seed,
    time,
    boxz: -0.16 * L,
    lean,
  };
}
/**
 * The shader's flow frame: a local point q (before the lean) in metres across, along and across the leaning flame's
 * axis (lean [x, z] per metre up), its along-axis coordinate moved back by the rise; the identity for an upright flame.
 */
export function flowFrame(q, lean, rise) {
  const [lx, lz] = lean,
    n = Math.hypot(lx, 1, lz),
    a = [lx / n, 1 / n, lz / n],
    m = Math.hypot(1, lx),
    b1 = [1 / m, -lx / m, 0],
    b2 = [
      b1[1] * a[2] - b1[2] * a[1],
      b1[2] * a[0] - b1[0] * a[2],
      b1[0] * a[1] - b1[1] * a[0],
    ],
    w = [q[0] + lx * q[1], q[1], q[2] + lz * q[1]],
    dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  return [dot(w, b1), dot(w, a) - n * rise, dot(w, b2)];
}
/**
 * The shader's `zone(q)` for a surface fire (no crowns): density, heat (0 to 1), and the field v and height h (flame
 * lengths) it came from. `heatOf(fields)` replaces the heat expression, so a test can compare formulas on one field.
 */
export function zone(q, u, heatOf) {
  const L = u.L;
  let h = q[1] / L;
  if (h < u.boxz / L || h > 2) return { density: 0, heat: 0, v: -9, h };
  const along = u.sx >= u.sy ? q[0] : q[2];
  h /=
    1 +
    0.6 *
      smoothstep(0.5 * L, 2 * L, Math.max(u.sx, u.sy)) *
      (vnoise1(along / (0.8 * L) + 3.7 * u.seed + 0.15 * u.f * u.time) - 0.5);
  const puff = Math.sin(
    2 *
      Math.PI *
      (u.f * u.time - q[1] / u.wave + vnoise1(along / u.diameter + u.seed)),
  );
  const taper = Math.pow(clamp(1 - h / 1.35, 0, 1), 0.6);
  const narrow = Math.min(u.sx, u.sy) + 0.12 * L;
  const ex = Math.max(
      u.sx + 0.12 * L - narrow * (1 - taper) - 0.2 * L * smoothstep(0, 1.3, h),
      0,
    ),
    ez = Math.max(
      u.sy + 0.12 * L - narrow * (1 - taper) - 0.2 * L * smoothstep(0, 1.3, h),
      0,
    );
  const dx = Math.abs(q[0]) - ex,
    dz = Math.abs(q[2]) - ez;
  let inner =
    -(
      Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) +
      Math.min(Math.max(dx, dz), 0)
    ) /
    (0.35 * L + 0.5 * narrow);
  inner += 0.3 * u.flicker * puff * smoothstep(0.1, 0.9, h);
  if (inner < -1.2) return { density: 0, heat: 0, v: -9, h };
  const s = u.s,
    rise = u.rise * u.time;
  const f = flowFrame(q, u.lean ?? [0, 0], rise);
  const wy = f[1] / (2.2 * s);
  const wx = vnoise3(f[0] / s + 31.7, wy, f[2] / s + 7.3) - 0.5,
    wz = vnoise3(f[0] / s + 2.9, wy, f[2] / s + 43.1) - 0.5;
  const p = [f[0] / s + 1.4 * wx, f[1] / (2.6 * s), f[2] / s + 1.4 * wz];
  const n = fbm(p[0], p[1], p[2]);
  const amp = mix(0.35, 1.25, smoothstep(0, 1.1, h));
  let v = inner + amp * (n - 0.5) * 2 - 0.55 * smoothstep(0.45, 1.55, h) + 0.25;
  if (v > -0.35 && v < 0.35) {
    const w = [p[0] * 4 + 2 * wx, p[1] * 1.4, p[2] * 4 + 2 * wz];
    v +=
      (0.24 * (vnoise3(w[0], w[1], w[2]) - 0.5) +
        0.14 *
          (vnoise3(w[0] * 2 + 7.3, w[1] * 2 + 1.1, w[2] * 2 + 3.9) - 0.5)) *
      2 *
      smoothstep(0, 0.6, h + 0.2);
  }
  const fields = { v, h, n, p, wx, wz, q, u };
  const drift = 0.5 * u.f * u.time + 4.1 * u.seed,
    lam = 0.43 * L + 0.16,
    gx = u.footNoise
      ? vnoise3(q[0] / (0.25 * L) + 11.3, drift, 27.9)
      : 0.5 + 0.5 * Math.cos(6.2832 * (q[0] / lam + 0.5 * vnoise3((q[0] / lam) * 0.5 + 11.3, drift, 27.9))),
    gz = u.footNoise
      ? vnoise3(q[2] / (0.25 * L) + 11.3, drift, 61.7)
      : 0.5 + 0.5 * Math.cos(6.2832 * (q[2] / lam + 0.5 * vnoise3((q[2] / lam) * 0.5 + 11.3, drift, 61.7))),
    lift = u.footLift ?? FOOT_LIFT,
    edx = u.sx - Math.abs(q[0]),
    edz = u.sy - Math.abs(q[2]),
    tx = smoothstep(0.4, 0.8, u.sx / u.sy) * (2 * gx - 1),
    tz = smoothstep(0.4, 0.8, u.sy / u.sx) * (2 * gz - 1),
    trough = u.footGrid
      ? Math.max(tx, tz, 0)
      : Math.max(mix(tz, tx, smoothstep(-0.15 * lam, 0.15 * lam, edx - edz)), 0) *
        (1 -
          smoothstep(0.4, 0.8, Math.min(u.sx, u.sy) / Math.max(u.sx, u.sy)) *
            smoothstep(FOOT_DEPTH[0] * lam, FOOT_DEPTH[1] * lam, Math.min(edx, edz)));
  const density =
    smoothstep(0, 0.03, v) *
    smoothstep(0, 0.08, h + 0.3 * (n - 0.5) - lift * trough);
  const skin =
    0.57 * vnoise3(p[0] + 41.3, p[1] + 5.9, p[2] + 23.7) +
    0.29 * vnoise3(p[0] * 2.03 + 8.1, p[1] * 2.03 + 29.3, p[2] * 2.03 + 3.3) +
    0.14 * vnoise3(p[0] * 4.07 + 19.9, p[1] * 4.07 + 13.1, p[2] * 4.07 + 37.7);
  const spread = u.skinSpread ?? SKIN_SPREAD;
  const heat = heatOf
    ? heatOf(fields)
    : clamp(
        2 * v +
          0.55 -
          1.56 * (1 - mccaffrey(h)) +
          spread * mccaffrey(h) * (smoothstep(0.3, 0.7, skin) - 0.5) * 2,
        0,
        1,
      );
  return { density, heat, v, h, n };
}
/** The ramp's temperature for a heat x (Flame's default table: edge 1,000 K, core 2,200 K, cooling 1.2). */
export const rampKelvin = (x, edge = 1000, core = 2200, cooling = 1.2) =>
  edge + (core - edge) * Math.max(x, 0) ** cooling;
/**
 * Where rays from a camera at `eye` (looking along -z at the flame's middle) first meet the flame: the heat there, for
 * an n by n grid of rays over the flame's face, marched in `step`-metre steps with a bisection to the surface.
 */
export function skinSamples(
  u,
  { n = 48, eye = [0, 0.5 * u.L, 40], step = 0.05, heatOf } = {},
) {
  const out = [];
  const top = 1.6 * u.L,
    wide = u.sx + 0.4 * u.L;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const target = [
        -wide + (2 * wide * (i + 0.5)) / n,
        (top * (j + 0.5)) / n,
        0,
      ];
      const d = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]],
        len = Math.hypot(...d);
      for (let k = 0; k < 3; k++) d[k] /= len;
      const t0 = len - (u.sy + 0.4 * u.L) / Math.abs(d[2]),
        t1 = len + (u.sy + 0.4 * u.L) / Math.abs(d[2]);
      let last = t0;
      for (let t = t0; t < t1; t += step) {
        const at = (s) => [
          eye[0] + d[0] * s,
          eye[1] + d[1] * s,
          eye[2] + d[2] * s,
        ];
        const q = at(t);
        if (q[1] < 0) break;
        if (zone(q, u, heatOf).density > 0) {
          let a = last,
            b = t;
          for (let r = 0; r < 8; r++) {
            const m = 0.5 * (a + b);
            if (zone(at(m), u, heatOf).density > 0) b = m;
            else a = m;
          }
          const z = zone(at(b), u, heatOf);
          // What the pixel shows: the march's opacity-weighted heat from the surface in (absorption 2.5 per metre at
          // full density and heat, as FLAME_ABSORPTION), until the flame is opaque or the ray leaves it.
          let trans = 1,
            seen = 0,
            weight = 0;
          for (let s = b; s < t1 && trans > 0.004; s += step) {
            const y = zone(at(s), u, heatOf);
            if (at(s)[1] < 0) break;
            const a =
              1 - Math.exp(-y.density * (0.2 + 0.8 * y.heat) * 2.5 * step);
            seen += trans * a * y.heat;
            weight += trans * a;
            trans *= 1 - a;
          }
          out.push({
            heat: z.heat,
            seen: weight > 0 ? seen / weight : z.heat,
            opacity: 1 - trans,
            h: z.h,
            y: at(b)[1],
          });
          break;
        }
        last = t;
      }
    }
  return out;
}
