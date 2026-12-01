// Rectangle, tube and emissive-triangle lights of the triangle-mesh bakes (./mesh, ./directional, ./gpu, ./probes).
// Internal: not an entry. The CPU code here and the WGSL in gpu.ts are the same estimator, line for line, so a CPU and a
// GPU bake agree within their Monte Carlo error (tests/area-lights.test.js, tests/gpu.browser.mjs).
//
// - Rectangles are sampled uniformly in solid angle by the area-preserving map of C. Urena, M. Fajardo and A. King, "An
//   Area-Preserving Parametrization for Spherical Rectangles", Computer Graphics Forum 32(4) (EGSR 2013) 59-66,
//   https://doi.org/10.1111/cgf.12151: the estimate of irradiance is L cos(theta_x) Omega per unshadowed sample. Where
//   the rectangle subtends under 1e-3 sr (far or small: the spherical angles' sum loses float32 digits), points are
//   sampled uniformly by area instead, L cos cos A / d^2 (P. Shirley, C. Wang and K. Zimmerman, "Monte Carlo Techniques
//   for Direct Lighting Calculations", ACM TOG 15(1), 1996, https://doi.org/10.1145/226150.226151). Both are unbiased.
// - A tube is a Lambertian cylinder of uniform radiance. A convex emitter of uniform radiance L gives irradiance L times
//   the projected solid angle of its outline (radiance is constant along rays), so each receiver samples the rectangle
//   facing it whose long sides are the two generators where the planes through the receiver touch the cylinder (the
//   chord r^2 / d in front of the axis, half-width r sqrt(1 - r^2 / d^2)), its ends pushed out to cover the whole
//   outline; a sample counts only where its ray meets the cylinder's side between the ends (the ray's quadratic), and
//   the shadow ray ends at that point. The estimate is exact in expectation for the glowing side. The same idea of a
//   line light as a receiver-facing rectangle: E. Heitz and S. Hill, "Real-Time Line- and Disk-Light Shading with
//   Linearly Transformed Cosines", SIGGRAPH 2017 course "Physically Based Shading in Theory and Practice".
// - Emissive triangles are chosen in proportion to their power (mean RGB radiance times area) from a cumulative table,
//   then sampled uniformly by area (Shirley et al. 1996; the square-root warp of G. Turk, "Generating Random Points in
//   Triangles", Graphics Gems, 1990). With bounces, a path that hits an emitter counts its emission too, and both
//   estimators are weighted by the power heuristic (E. Veach and L. Guibas, "Optimally Combining Sampling Techniques
//   for Monte Carlo Rendering", SIGGRAPH 1995, https://doi.org/10.1145/218380.218498; E. Veach, "Robust Monte Carlo
//   Methods for Light Transport Simulation", PhD thesis, Stanford, 1997, ch. 9), so no light is counted twice. Arvo's
//   solid-angle sampling of spherical triangles (J. Arvo, "Stratified Sampling of Spherical Triangles", SIGGRAPH 1995,
//   https://doi.org/10.1145/218380.218500) was weighed and not used: MIS with the cosine paths already covers the near
//   field, where area sampling is weak, and it keeps the GPU kernel smaller.
import type { RectAreaLight, Vec3 } from '@margoengine/math';
import { finiteVector } from '@margoengine/math/validate';
import { rectFrame } from '../../shared/rect-frame.js';

/** A rectangle light: the engine's `RectAreaLight` (position, direction, width, height, up, color, intensity, twoSided). */
export interface LightmapRectLight extends RectAreaLight {
  /**
   * Total emitted power (radiant flux) in place of `intensity`: radiance = power / (pi * width * height), halved again
   * when `twoSided`. Default unset (use `intensity`, which is radiance).
   */
  power?: number;
}

/**
 * A tube light: a straight Lambertian cylinder of uniform radiance from `start` to `end`, such as a fluorescent or LED
 * tube or a lamp in an opal diffuser. Its ends do not emit.
 */
export interface TubeLight {
  /** Centre of one end, world units. */
  start: Vec3;
  /** Centre of the other end. */
  end: Vec3;
  /** Radius of the glowing cylinder, world units, above 0 (a diffuser's half-width). */
  radius: number;
  /** Linear RGB, multiplied by `intensity`. Default [1, 1, 1]. */
  color?: Vec3;
  /** Emitted radiance. Default 1. */
  intensity?: number;
  /** Total emitted power in place of `intensity`: radiance = power / (2 pi^2 radius length). Default unset. */
  power?: number;
}

/** Floats per packed light, the GPU baker's light record. */
export const AREA_FLOATS = 16;
/** Packed kinds: 4 a rectangle, 5 a tube (0 to 3 are the bvh/bake light types on the GPU). */
export const RECT = 4,
  TUBE = 5;
/** Below this solid angle (sr) a rectangle is sampled by area, not by solid angle. */
export const SMALL_ANGLE = 1e-3;

function radianceOf(
  color: ArrayLike<number> | undefined,
  intensity: number | undefined,
  power: number | undefined,
  perPower: number,
  label: string,
): number[] {
  const rgb = color ?? [1, 1, 1];
  finiteVector(rgb, 3, `${label} color`);
  if (power !== undefined && intensity !== undefined)
    throw new TypeError(`${label} takes intensity or power, not both; drop one`);
  const scale = power !== undefined ? power / perPower : (intensity ?? 1);
  if (!(scale >= 0 && scale < Infinity) || ![0, 1, 2].every((c) => rgb[c] >= 0 && rgb[c] * scale < Infinity))
    throw new RangeError(`${label} color, intensity and power must be finite and 0 or more; lower or fix them`);
  return [rgb[0] * scale, rgb[1] * scale, rgb[2] * scale];
}

/**
 * Validates and packs rectangle and tube lights, 16 floats each: rectangle (4, v | radiance, twoSided | u | corner),
 * tube (5, radius | radiance | end - start | start). `u` and `v` are the rectangle's edge vectors, `u x v` its normal.
 */
export function packAreaLights(
  rects: readonly LightmapRectLight[] = [],
  tubes: readonly TubeLight[] = [],
  fn: string,
): Float32Array {
  if (!Array.isArray(rects) || !Array.isArray(tubes))
    throw new TypeError(`${fn} areaLights and tubeLights must be arrays`);
  const out = new Float32Array((rects.length + tubes.length) * AREA_FLOATS);
  rects.forEach((light, i) => {
    const label = `${fn} area light ${i}`;
    finiteVector(light?.position, 3, `${label} position`);
    finiteVector(light.direction, 3, `${label} direction`);
    if (light.up) finiteVector(light.up, 3, `${label} up`);
    if (!(Math.hypot(...light.direction) > 1e-10))
      throw new RangeError(`${label} direction is degenerate; pass a nonzero normal`);
    if (!(light.width > 0 && light.width < Infinity && light.height > 0 && light.height < Infinity))
      throw new RangeError(`${label} width and height must be finite and positive; give the rectangle a real size`);
    const { right, up } = rectFrame(light.direction, light.up, label),
      area = light.width * light.height,
      L = radianceOf(light.color, light.intensity, light.power, Math.PI * area * (light.twoSided ? 2 : 1), label),
      u = right.map((c) => c * light.width),
      v = up.map((c) => c * light.height),
      o = i * AREA_FLOATS;
    out.set([RECT, v[0], v[1], v[2], L[0], L[1], L[2], light.twoSided ? 1 : 0, u[0], u[1], u[2], 0], o);
    out.set(
      [0, 1, 2].map((a) => light.position[a] - u[a] / 2 - v[a] / 2),
      o + 12,
    );
  });
  tubes.forEach((light, i) => {
    const label = `${fn} tube light ${i}`;
    finiteVector(light?.start, 3, `${label} start`);
    finiteVector(light.end, 3, `${label} end`);
    const axis = [0, 1, 2].map((a) => light.end[a] - light.start[a]),
      length = Math.hypot(axis[0], axis[1], axis[2]);
    if (!(light.radius > 0 && light.radius < Infinity) || !(length > 2e-6 * light.radius))
      throw new RangeError(`${label} needs a finite radius above 0 and distinct ends; give the tube a real size`);
    const L = radianceOf(light.color, light.intensity, light.power, 2 * Math.PI ** 2 * light.radius * length, label),
      o = (rects.length + i) * AREA_FLOATS;
    out.set([TUBE, light.radius, 0, 0, L[0], L[1], L[2], 0, axis[0], axis[1], axis[2], 0], o);
    out.set(light.start, o + 12);
  });
  return out;
}

/**
 * One sample of the rectangle with corner `c` and perpendicular edges `u`, `v` (emitting toward `u x v`, or both ways),
 * seen from `p` with unit normal `n` (null: no cosine, for radiance). Writes the sampled point (xyz) and the irradiance estimate's weight (L excluded:
 * cos(theta_x) Omega, or cos cos A / d^2) to `out`; false when the sample adds nothing. Mirrors `rectSample` in gpu.ts.
 */
export function rectSample(
  c: ArrayLike<number>,
  u: ArrayLike<number>,
  v: ArrayLike<number>,
  twoSided: boolean,
  p: ArrayLike<number>,
  n: ArrayLike<number> | null,
  r1: number,
  r2: number,
  out: number[],
): boolean {
  const lu = Math.hypot(u[0], u[1], u[2]),
    lv = Math.hypot(v[0], v[1], v[2]),
    x = [u[0] / lu, u[1] / lu, u[2] / lu],
    y = [v[0] / lv, v[1] / lv, v[2] / lv],
    z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]],
    d = [c[0] - p[0], c[1] - p[1], c[2] - p[2]];
  let z0 = d[0] * z[0] + d[1] * z[1] + d[2] * z[2];
  // One-sided: the light faces +z, so the receiver must lie on that side (c - p has a negative z).
  if ((!twoSided && !(z0 < 0)) || !(Math.abs(z0) > 1e-6 * (lu + lv))) return false;
  if (z0 > 0) {
    z0 = -z0;
    z[0] = -z[0];
    z[1] = -z[1];
    z[2] = -z[2];
  }
  const x0 = d[0] * x[0] + d[1] * x[1] + d[2] * x[2],
    y0 = d[0] * y[0] + d[1] * y[1] + d[2] * y[2],
    x1 = x0 + lu,
    y1 = y0 + lv,
    // z components of the inner normals of the four planes through p and each edge (Urena et al. 2013, section 3).
    n0 = -y0 / Math.hypot(z0, y0),
    n1 = x1 / Math.hypot(z0, x1),
    n2 = y1 / Math.hypot(z0, y1),
    n3 = -x0 / Math.hypot(z0, x0),
    acos = (t: number) => Math.acos(Math.max(-1, Math.min(1, t))),
    g2 = acos(-n2 * n3),
    g3 = acos(-n3 * n0),
    omega = acos(-n0 * n1) + acos(-n1 * n2) + g2 + g3 - 2 * Math.PI;
  let qx: number, qy: number;
  if (omega > SMALL_ANGLE) {
    const k = 2 * Math.PI - g2 - g3,
      au = r1 * omega + k,
      s = Math.sin(au),
      fu = (Math.cos(au) * n0 - n2) / (s >= 0 ? Math.max(s, 1e-7) : Math.min(s, -1e-7)),
      cu = Math.max(-1, Math.min(1, (fu > 0 ? 1 : -1) / Math.sqrt(fu * fu + n0 * n0))),
      xu = Math.max(x0, Math.min(x1, (-cu * z0) / Math.max(Math.sqrt(1 - cu * cu), 1e-7))),
      dd = Math.sqrt(xu * xu + z0 * z0),
      h0 = y0 / Math.sqrt(dd * dd + y0 * y0),
      h1 = y1 / Math.sqrt(dd * dd + y1 * y1),
      hv = h0 + r2 * (h1 - h0),
      hv2 = hv * hv;
    qx = xu;
    qy = hv2 < 1 - 1e-6 ? (hv * dd) / Math.sqrt(1 - hv2) : y1;
  } else {
    qx = x0 + r1 * lu;
    qy = y0 + r2 * lv;
  }
  const w = [0, 1, 2].map((a) => qx * x[a] + qy * y[a] + z0 * z[a]),
    distance = Math.hypot(w[0], w[1], w[2]),
    cosine = n ? (n[0] * w[0] + n[1] * w[1] + n[2] * w[2]) / distance : 1;
  if (!(cosine > 0)) return false;
  for (let a = 0; a < 3; a++) out[a] = p[a] + w[a];
  out[3] = omega > SMALL_ANGLE ? cosine * omega : (cosine * (-z0 / distance) * lu * lv) / (distance * distance);
  return true;
}

/**
 * One sample of packed light `k` from `p` (normal `n`): `out` gets the point, the weight (see {@link rectSample}) and
 * the light's radiance at 4 to 6. A tube becomes the rectangle through its axis that faces `p`.
 */
export function areaSample(
  packed: Float32Array,
  k: number,
  p: ArrayLike<number>,
  n: ArrayLike<number> | null,
  r1: number,
  r2: number,
  out: number[],
): boolean {
  const o = k * AREA_FLOATS;
  out[4] = packed[o + 4];
  out[5] = packed[o + 5];
  out[6] = packed[o + 6];
  if (packed[o] === RECT)
    return rectSample(
      packed.subarray(o + 12, o + 15),
      packed.subarray(o + 8, o + 11),
      packed.subarray(o + 1, o + 4),
      packed[o + 7] > 0,
      p,
      n,
      r1,
      r2,
      out,
    );
  const r = packed[o + 1],
    a = packed.subarray(o + 12, o + 15),
    t = packed.subarray(o + 8, o + 11),
    length = Math.hypot(t[0], t[1], t[2]),
    e = [t[0] / length, t[1] / length, t[2] / length],
    w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]],
    along = w[0] * e[0] + w[1] * e[1] + w[2] * e[2],
    f = [w[0] - along * e[0], w[1] - along * e[1], w[2] - along * e[2]],
    distance = Math.hypot(f[0], f[1], f[2]);
  // A receiver on or inside the cylinder sees none of its outside.
  if (!(distance > r * (1 + 1e-6))) return false;
  // The chord through the two tangent generators: r^2 / d in front of the axis, half-width r sqrt(1 - r^2 / d^2), its
  // ends pushed out so it covers the whole outline (a side point nearer than the chord projects farther along).
  const ahead = (r * r) / (distance * distance),
    h = r * Math.sqrt(1 - ahead),
    grow = (distance - (r * r) / distance) / (distance - r),
    lo = Math.min(0, along - along * grow),
    hi = Math.max(length, along + (length - along) * grow),
    g = [0, 1, 2].map((i) => (e[(i + 1) % 3] * f[(i + 2) % 3] - e[(i + 2) % 3] * f[(i + 1) % 3]) / distance);
  if (
    !rectSample(
      [0, 1, 2].map((i) => a[i] + lo * e[i] + ahead * f[i] - h * g[i]),
      [(hi - lo) * e[0], (hi - lo) * e[1], (hi - lo) * e[2]],
      [2 * h * g[0], 2 * h * g[1], 2 * h * g[2]],
      true,
      p,
      n,
      r1,
      r2,
      out,
    )
  )
    return false;
  // The ray through the sample meets the cylinder's side between its ends, or the sample is off the tube.
  const d = [out[0] - p[0], out[1] - p[1], out[2] - p[2]],
    de = d[0] * e[0] + d[1] * e[1] + d[2] * e[2],
    dp = [d[0] - de * e[0], d[1] - de * e[1], d[2] - de * e[2]],
    A = dp[0] * dp[0] + dp[1] * dp[1] + dp[2] * dp[2],
    B = dp[0] * f[0] + dp[1] * f[1] + dp[2] * f[2],
    root = B * B - A * (distance * distance - r * r);
  if (!(root >= 0 && A > 0)) return false;
  const hit = (-B - Math.sqrt(root)) / A,
    axial = along + hit * de;
  if (!(axial >= 0 && axial <= length)) return false;
  for (let i = 0; i < 3; i++) out[i] = p[i] + hit * d[i];
  return true;
}

/** Emissive triangles of a scene, chosen in proportion to power. */
export interface Emitters {
  /** Per face of the scene: emitted RGB radiance and the area pdf of light sampling (0 for a face that emits nothing). */
  face: Float32Array;
  /** Emitting faces in table order, and the cumulative share of power up to and including each. */
  faces: Uint32Array;
  cdf: Float32Array;
}

/**
 * Per-face emission of the mesh (`triangles` faces) then each occluder, each given as 3 values for all its faces or 3
 * per face (linear RGB radiance, 0 or more), as one table over the combined `positions` / `indices`. Null when nothing
 * emits.
 */
export function emittersOf(
  fn: string,
  parts: readonly {
    emissive?: ArrayLike<number>;
    faces: number;
    label: string;
  }[],
  positions: Float32Array,
  indices: Uint32Array,
): Emitters | null {
  const total = parts.reduce((s, part) => s + part.faces, 0),
    face = new Float32Array(total * 4);
  let any = false,
    at = 0;
  for (const { emissive, faces, label } of parts) {
    if (emissive !== undefined) {
      if (!emissive || (emissive.length !== 3 && emissive.length !== faces * 3))
        throw new RangeError(`${fn} ${label} emissive needs 3 values, or 3 per triangle`);
      for (let i = 0; i < emissive.length; i++)
        if (!(emissive[i] >= 0 && emissive[i] < 3.4e38))
          throw new RangeError(`${fn} ${label} emissive must be finite and 0 or more; pass linear RGB radiance`);
      for (let t = 0; t < faces; t++)
        for (let c = 0; c < 3; c++) {
          const value = emissive.length === 3 ? emissive[c] : emissive[t * 3 + c];
          face[(at + t) * 4 + c] = value;
          any ||= value > 0;
        }
    }
    at += faces;
  }
  if (!any) return null;
  const power = new Float64Array(total),
    order: number[] = [];
  let sum = 0;
  for (let t = 0; t < total; t++) {
    const mean = (face[t * 4] + face[t * 4 + 1] + face[t * 4 + 2]) / 3;
    if (!(mean > 0)) continue;
    const v = [0, 1, 2].map((k) => indices[t * 3 + k] * 3),
      e1 = [0, 1, 2].map((a) => positions[v[1] + a] - positions[v[0] + a]),
      e2 = [0, 1, 2].map((a) => positions[v[2] + a] - positions[v[0] + a]),
      area =
        Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
    if (!(area > 0)) continue;
    power[t] = mean * area;
    sum += power[t];
    order.push(t);
  }
  if (!(sum > 0 && sum < Infinity)) {
    if (sum === 0) return null;
    throw new RangeError(`${fn} emissive power overflows; lower the emission`);
  }
  const faces = Uint32Array.from(order),
    cdf = new Float32Array(order.length);
  let running = 0;
  order.forEach((t, k) => {
    running += power[t];
    cdf[k] = k === order.length - 1 ? 1 : running / sum;
    // Area pdf of the light strategy at this face: its share of power over its area.
    face[t * 4 + 3] = (face[t * 4] + face[t * 4 + 1] + face[t * 4 + 2]) / 3 / sum;
  });
  return { face, faces, cdf };
}

/** The table entry `r` (0 to 1) picks: the first with a cumulative share above it. */
export function pickEmitter(cdf: Float32Array, r: number): number {
  let lo = 0,
    hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] > r) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * The power-heuristic weight (Veach and Guibas 1995) of a strategy whose `n`-sample density over the other's is
 * `ratio`: ratio^2 / (1 + ratio^2). Written so a huge or zero ratio stays finite.
 */
export function powerWeight(ratio: number): number {
  return ratio > 1 ? 1 / (1 + 1 / (ratio * ratio)) : (ratio * ratio) / (1 + ratio * ratio);
}

/**
 * One light-strategy sample of the emitters from `p` (normal `n`): `out` gets the point, the weight cos_x cos_l /
 * (d^2 pdf_A), the face's radiance at 4 to 6, and at 7 the light strategy's solid-angle density over the cosine
 * strategy's, pdf_A d^2 / cos_l / (cos_x / pi), for the MIS weight. Returns the face, or -1 when the sample adds nothing.
 * Mirrors `emitterSample` in gpu.ts.
 */
export function emitterSample(
  em: Emitters,
  positions: Float32Array,
  indices: Uint32Array,
  p: ArrayLike<number>,
  n: ArrayLike<number>,
  r0: number,
  r1: number,
  r2: number,
  out: number[],
): number {
  const t = em.faces[pickEmitter(em.cdf, r0)],
    v0 = indices[t * 3] * 3,
    v1 = indices[t * 3 + 1] * 3,
    v2 = indices[t * 3 + 2] * 3,
    su = Math.sqrt(r1),
    b1 = (1 - r2) * su,
    b2 = r2 * su,
    e1 = [0, 1, 2].map((a) => positions[v1 + a] - positions[v0 + a]),
    e2 = [0, 1, 2].map((a) => positions[v2 + a] - positions[v0 + a]),
    g = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]],
    gl = Math.hypot(g[0], g[1], g[2]),
    w = [0, 1, 2].map((a) => positions[v0 + a] + b1 * e1[a] + b2 * e2[a] - p[a]),
    distance = Math.hypot(w[0], w[1], w[2]),
    cx = (n[0] * w[0] + n[1] * w[1] + n[2] * w[2]) / distance,
    // Front faces (counterclockwise) emit.
    cl = -(g[0] * w[0] + g[1] * w[1] + g[2] * w[2]) / (gl * distance),
    pdf = em.face[t * 4 + 3];
  if (!(cx > 0 && cl > 0 && distance > 0)) return -1;
  for (let a = 0; a < 3; a++) {
    out[a] = p[a] + w[a];
    out[4 + a] = em.face[t * 4 + a];
  }
  out[3] = (cx * cl) / (distance * distance * pdf);
  out[7] = (pdf * distance * distance * Math.PI) / (cl * cx);
  return t;
}

/** What the CPU bakes sample: packed rectangles and tubes, the emitters, and the scene they are shadowed against. */
export interface AreaScene {
  packed: Float32Array;
  emitters: Emitters | null;
  positions: Float32Array;
  indices: Uint32Array;
  bvh: {
    raycastFirst(ray: { origin: ArrayLike<number>; direction: ArrayLike<number> }, options: object): unknown;
  };
  bias: number;
}

/**
 * Area, tube and emissive irradiance at `p` (unit normal `n`, on scene face `own`), added to `out` (RGB). Each rectangle
 * and tube takes `side` x `side` jittered samples, the emitters `side` x `side` (jittered on each triangle); with `paths` > 0 cosine paths
 * from `p` also count emission they hit, so the emitter samples carry the power-heuristic weight against them. With
 * `parts` (6 per light, the emitters last), adds each light's irradiance and its luminance-weighted direction there.
 */
export function areaIrradiance(
  scene: AreaScene,
  p: ArrayLike<number>,
  n: ArrayLike<number>,
  own: number,
  side: number,
  paths: number,
  random: () => number,
  out: Float64Array | number[],
  at = 0,
  parts?: Float64Array,
  partsAt = 0,
): void {
  const { packed, emitters, bias } = scene,
    lights = packed.length / AREA_FLOATS,
    sample = [0, 0, 0, 0, 0, 0, 0, 0],
    count = side * side,
    add = (part: number, weight: number, lightFace: number) => {
      const w = [sample[0] - p[0], sample[1] - p[1], sample[2] - p[2]],
        distance = Math.hypot(w[0], w[1], w[2]),
        far = distance - bias;
      for (let a = 0; a < 3; a++) w[a] /= distance;
      if (
        far > bias &&
        scene.bvh.raycastFirst(
          { origin: p, direction: w },
          {
            near: bias,
            far,
            includeFace: (f: number) => f !== own && f !== lightFace,
          },
        )
      )
        return;
      const e = [0, 1, 2].map((c) => (sample[4 + c] * weight) / count);
      for (let c = 0; c < 3; c++) out[at + c] += e[c];
      if (parts) {
        const o = partsAt + part * 6,
          y = 0.2126 * e[0] + 0.7152 * e[1] + 0.0722 * e[2];
        for (let c = 0; c < 3; c++) {
          parts[o + c] += e[c];
          parts[o + 3 + c] += y * w[c];
        }
      }
    };
  for (let k = 0; k < lights; k++)
    for (let s = 0; s < count; s++)
      if (areaSample(packed, k, p, n, ((s % side) + random()) / side, (Math.floor(s / side) + random()) / side, sample))
        add(k, sample[3], -1);
  if (!emitters) return;
  for (let s = 0; s < count; s++) {
    // The triangle by power, then a jittered stratum of the unit square warped onto it.
    const face = emitterSample(
      emitters,
      scene.positions,
      scene.indices,
      p,
      n,
      random(),
      ((s % side) + random()) / side,
      (Math.floor(s / side) + random()) / side,
      sample,
    );
    if (face < 0 || face === own) continue;
    add(lights, sample[3] * (paths > 0 ? powerWeight((count * sample[7]) / paths) : 1), face);
  }
}

/**
 * The cosine strategy's share of emission a path from a vertex with normal `n` finds on scene face `face` at
 * `distance` along unit `direction`, against `count` light samples there per `paths` paths: the power-heuristic weight
 * times pi (cosine sampling's estimate of irradiance is pi times radiance). 0 unless the face emits toward the vertex.
 */
export function emissionHit(
  em: Emitters,
  face: number,
  front: boolean,
  faceNormal: ArrayLike<number>,
  n: ArrayLike<number>,
  direction: ArrayLike<number>,
  distance: number,
  count: number,
  paths: number,
): number {
  const pdf = em.face[face * 4 + 3];
  if (!front || !(em.face[face * 4] + em.face[face * 4 + 1] + em.face[face * 4 + 2] > 0)) return 0;
  const cl = Math.abs(faceNormal[0] * direction[0] + faceNormal[1] * direction[1] + faceNormal[2] * direction[2]),
    cx = n[0] * direction[0] + n[1] * direction[1] + n[2] * direction[2];
  if (!(cx > 0 && cl > 0)) return 0;
  // Cosine density over light density, each times its sample count.
  return Math.PI * powerWeight((paths * cx * cl) / (Math.PI * count * pdf * distance * distance));
}
