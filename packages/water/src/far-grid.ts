// The far grid of an open-sea Water (`WaterOptions.horizon`, `far`): a polar grid round the camera, laid only over the
// view's wedge of azimuths, whose rings are fine enough out to past the horizon that the sea's long waves keep their
// heights there, so far crests stand against the sky in silhouette instead of fading into a flat sheet. The sea also
// bends away with the earth's curve, so the drawn horizon dips below eye level as a real one does, and near crests can
// cut it.
//
// Sources (read as text; no code):
// - C. Johanson, "Real-time water rendering: introducing the projected grid concept", Master's thesis, Lund University,
//   2004, https://fileadmin.cs.lth.se/graphics/theses/projects/projgrid/projgrid-lq.pdf: a grid laid out from the camera so
//   its vertices spread evenly on the screen, with the displacement applied after; and its failure where the grid is
//   fixed to the screen, vertices swimming over the waves as the camera moves (so here the grid is laid in world
//   metres, fixed while the camera's wedge and height stay, and moves only in whole steps).
// - D. Hinsinger, F. Neyret and M.-P. Cani, "Interactive animation of ocean waves", ACM SIGGRAPH/Eurographics SCA 2002,
//   https://doi.org/10.1145/545261.545274: an adaptive grid sampled densely toward the horizon, each wave kept only
//   where the grid samples it finely enough (Water's swellFilter).
// - E. Bruneton, F. Neyret and N. Holzschuch, "Real-time realistic ocean lighting using seamless transitions from
//   geometry to BRDF", Computer Graphics Forum 29(2), 2010, https://doi.org/10.1111/j.1467-8659.2009.01618.x: the waves
//   a grid cannot carry go to the normal and then the BRDF (Water's seaDetail), the ones it can carry to the geometry.
// - Earth's curve and refraction: the sea a distance d out lies d^2 / (2 R) below the camera's tangent plane, with the
//   ray's own bending folded into an effective radius R = R_earth / (1 - k); k 0.13 is the standard coefficient of
//   terrestrial refraction (C. F. Gauss's value for the survey of Hanover, used throughout geodesy: G. Bomford, Geodesy,
//   4th ed., Oxford, 1980, ch. 3), so the horizon of a calm sea from h metres up is sqrt(2 R h) away, 8.6 km from 5 m.

/** The far grid of a horizon Water: `true` for the defaults, `false` for none, or its sizes. */
export interface WaterFarGridOptions {
  /** Columns across the view's wedge of azimuths, 16 to 2048. Default 512. */
  readonly columns?: number;
  /** Rings from the regular grid's edge out past the horizon, 16 to 4096. Default 1024. */
  readonly rings?: number;
  /** The earth's radius in metres, 0 for a flat sea. Default 6,371,000. */
  readonly earthRadius?: number;
  /** The coefficient of terrestrial refraction, 0 to 0.9. Default 0.13. */
  readonly refraction?: number;
}
/** A far grid's settings with every default applied. */
export interface FarGridSettings {
  readonly columns: number;
  readonly rings: number;
  /** The effective radius of the curve, metres (Infinity for a flat sea). */
  readonly radius: number;
}
/** The wedge of azimuths a view sees of the sea: its middle and its width, radians (width 2 pi for the whole circle). */
export interface FarWedge {
  readonly middle: number;
  readonly width: number;
}
/** The rings' radii: geometric from `inner`, each `growth` times the last, to `knee`, then `step` metres apart to `outer`. */
export interface FarRings {
  readonly inner: number;
  readonly outer: number;
  readonly knee: number;
  /** ln of the geometric part's ratio between neighbouring rings. */
  readonly growth: number;
  /** The rings of the geometric part (fractional). */
  readonly kneeRing: number;
  /** The linear part's spacing, metres. */
  readonly step: number;
}

const TAU = Math.PI * 2;

/** A far grid's settings from `WaterOptions.far`, or null for none. Throws on invalid values. */
export function farGridSettings(
  far: boolean | WaterFarGridOptions | undefined,
  fail: (what: string) => never,
): FarGridSettings | null {
  if (far === false) return null;
  const o: WaterFarGridOptions = far === true || far === undefined ? {} : far;
  if (typeof o !== 'object' || o === null) fail('far takes true, false or {columns, rings, earthRadius, refraction}');
  const columns = o.columns ?? 512,
    rings = o.rings ?? 1024,
    earth = o.earthRadius ?? 6_371_000,
    k = o.refraction ?? 0.13;
  if (!Number.isInteger(columns) || columns < 16 || columns > 2048) fail('far.columns is an integer from 16 to 2048');
  if (!Number.isInteger(rings) || rings < 16 || rings > 4096) fail('far.rings is an integer from 16 to 4096');
  if (!(earth >= 0 && earth < 1e9)) fail('far.earthRadius is 0 (flat) or a radius in metres under 1e9');
  if (!(k >= 0 && k <= 0.9)) fail('far.refraction is from 0 to 0.9');
  return { columns, rings, radius: earth > 0 ? earth / (1 - k) : Infinity };
}

/** How far the horizon of a calm sea lies from an eye `height` metres over it, on a curve of effective radius `radius`. */
export function horizonDistance(height: number, radius: number): number {
  return Number.isFinite(radius) ? Math.sqrt(2 * radius * Math.max(0, height)) : Infinity;
}

/**
 * The wedge of azimuths a perspective view of world-to-clip matrix `m` (column-major, WebGPU clip) sees, with `margin`
 * radians on each side: from its four corner rays (each the view's forward plus or minus its half extents, read off the
 * matrix's rows: row 3 is the forward axis, rows 0 and 1 the right and up axes over the tangents of the half angles). A
 * view that looks too steeply down, sees round more than half the circle, or is not a perspective one, gets the whole
 * circle. `step` is the angle a column covers: the middle is a whole number of steps, so the grid does not swim as the
 * view turns.
 */
export function farWedge(m: ArrayLike<number>, margin: number, columns: number): FarWedge & { step: number } {
  const row = (r: number): [number, number, number] => [m[r]!, m[4 + r]!, m[8 + r]!],
    f = row(3),
    x = row(0),
    y = row(1),
    fl = Math.hypot(...f),
    whole = { middle: 0, width: TAU, step: TAU / columns };
  if (!(fl > 1e-9)) return whole; // orthographic (row 3 has no xyz) or degenerate: the whole circle
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!,
    xx = dot(x, x),
    yy = dot(y, y);
  if (!(xx > 0 && yy > 0)) return whole;
  // Remove the forward part from the side rows (a jittered or skewed projection mixes some in).
  const side = x.map((v, i) => v - (dot(x, f) / (fl * fl)) * f[i]!),
    up = y.map((v, i) => v - (dot(y, f) / (fl * fl)) * f[i]!),
    ox = side.map((v) => v / dot(side, side)),
    oy = up.map((v) => v / dot(up, up)),
    fw = f.map((v) => v / fl),
    forwardFlat = Math.hypot(fw[0]!, fw[2]!);
  if (forwardFlat < 1e-3) return whole;
  const middle = Math.atan2(fw[2]!, fw[0]!);
  let most = 0;
  for (const sx of [-1, 1])
    for (const sy of [-1, 1]) {
      const d = [0, 1, 2].map((i) => fw[i]! + sx * ox[i]! + sy * oy[i]!),
        flat = Math.hypot(d[0]!, d[2]!);
      if (flat < 1e-3 * Math.hypot(...d)) return whole;
      let a = Math.atan2(d[2]!, d[0]!) - middle;
      a -= TAU * Math.round(a / TAU);
      most = Math.max(most, Math.abs(a));
    }
  const width = 2 * (most + margin);
  if (width >= Math.PI * 1.5) return whole;
  // Columns an eighth-octave fraction of the circle wide (2^(n/8) of them round it), so the step changes only when the
  // wedge grows or shrinks by 9%, and the grid holds still while the view turns or tilts a little.
  const step = TAU / 2 ** (Math.floor(8 * Math.log2((TAU * columns) / width)) / 8);
  return { middle: Math.round(middle / step) * step, width: step * columns, step };
}

/**
 * The rings from `inner` to `outer` metres: geometric while a ring's spacing is under `growth0` of its radius, so the
 * first ring after the regular grid is one regular cell (`cell`) out; then evenly `step` apart, `step` as small as
 * `rings` allows. A sea wave keeps its height where the spacing is under a quarter of its wavelength (swellFilter), so
 * the linear part's step is what reaches the horizon.
 */
export function farRings(inner: number, outer: number, cell: number, rings: number): FarRings {
  const growth = Math.log1p(Math.max(1e-4, cell / inner)),
    // the rings needed for a linear step `s`: geometric to the knee s / (e^growth - 1), then (outer - knee) / s
    need = (s: number) => {
      const knee = Math.max(inner, Math.min(outer, s / Math.expm1(growth)));
      return Math.log(knee / inner) / growth + (outer - knee) / s;
    };
  let low = cell,
    high = Math.max(cell, outer);
  if (need(low) <= rings) high = low;
  else
    for (let i = 0; i < 100; i++) {
      const mid = (low + high) / 2;
      if (need(mid) > rings) low = mid;
      else high = mid;
    }
  const step = high,
    knee = Math.max(inner, Math.min(outer, step / Math.expm1(growth)));
  return { inner, outer, knee, growth, kneeRing: Math.log(knee / inner) / growth, step };
}

/** Ring `s` (0 to `rings`, fractional) of {@link farRings}: its radius and spacing, metres. */
export function farRing(r: FarRings, s: number): { radius: number; spacing: number } {
  if (s <= r.kneeRing) {
    const radius = r.inner * Math.exp(s * r.growth);
    return { radius, spacing: radius * Math.expm1(r.growth) };
  }
  return { radius: Math.min(r.outer, r.knee + (s - r.kneeRing) * r.step), spacing: r.step };
}

/**
 * How far a view's far grid reaches: twice the horizon of a calm sea from its eye (so crests past the horizon that rise
 * over it are drawn), at least twice the regular grid's reach, and inside the camera's far plane. Null where the far
 * plane cuts the sea short of the horizon: that view keeps the regular grid's rows (no curve can be drawn there).
 */
export function farReach(eyeHeight: number, inner: number, radius: number, far: number): number | null {
  const reach = Math.max(2 * inner, Number.isFinite(radius) ? 2 * horizonDistance(eyeHeight, radius) : 20_000);
  if (reach > 0.95 * far) return null;
  return reach;
}

/** The far grid's mesh: (columns + 1) x (rings + 1) vertices (column, ring fraction, -2) and its triangles. */
export function farGridMesh(
  columns: number,
  rings: number,
  first: number,
): { positions: Float32Array; triangles: Uint32Array } {
  const positions = new Float32Array((columns + 1) * (rings + 1) * 3),
    triangles = new Uint32Array(columns * rings * 6);
  for (let k = 0; k <= rings; k++)
    for (let c = 0; c <= columns; c++) {
      const o = k * (columns + 1) + c;
      positions.set([c / columns, k / rings, -2], o * 3);
      if (c < columns && k < rings) {
        const a = first + o,
          b = a + columns + 1;
        triangles.set([a, b, a + 1, a + 1, b, b + 1], (k * columns + c) * 6);
      }
    }
  return { positions, triangles };
}
