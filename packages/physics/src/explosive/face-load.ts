// The blast on one face of a building (FIRE-04 into BREAK-02), by UFC 3-340-02's procedure as Karlos and Solomos (JRC 87200,
// 2013, section 3.2) restate it, but for clearing. A face toward the charge takes the reflected pressure at its angle of
// incidence, both phases, relieved by the rarefaction from its free edges (its two sides and its top) by Hudson's acoustic
// method (./clearing.ts): it matches Tyas et al.'s measured cleared impulses on a finite target within the reflected law's
// own error, where UFC's linear relief over 4 S / ((1 + R) Cr) to the stagnation pressure, which Rigby et al. (2017) find
// holds only for faces some 250 times smaller than their stand-off, overpredicts by 18 to 39 percent; a face along the wave or turned from it takes the side-on pressure plus Cd q with UFC's negative roof and side
// drag, averaged over the span the wave crosses; a rear face loads from the moment the wave passes the envelope's back top
// edge, the drag between them following Glasstone and Dolan's arch. Every face takes the negative phase: a face toward the charge the reflected one, in the share its reflection takes.
import { atan2, exp } from '@margoengine/math/pinned';

const sqrt = Math.sqrt;
import { type FreeEdges, faceRelief } from './clearing.js';
import {
  type BlastPoint,
  dragImpulseSoFar,
  friedlanderDecay,
  impulseSoFar,
  negativeImpulseSoFar,
  overpressureAt,
  reflectionCoefficient,
} from './blast.js';

const GAMMA = 1.4;

/** The temperature ratio across a normal shock of Mach M in air: (2 g M^2 - (g - 1)) ((g - 1) M^2 + 2) / ((g + 1)^2 M^2). */
function temperatureRatio(M: number): number {
  const m2 = M * M;
  return ((2 * GAMMA * m2 - (GAMMA - 1)) * ((GAMMA - 1) * m2 + 2)) / ((GAMMA + 1) * (GAMMA + 1) * m2);
}

/**
 * The speed of sound, m/s, in the air behind a normally reflected shock of side-on overpressure `p` Pa in air at `ambient` Pa
 * whose own sound speed is `c0`: Rankine-Hugoniot for the incident shock, then for the shock reflected into the moving gas,
 * Mr / (Mr^2 - 1) = Ms / (Ms^2 - 1) sqrt(1 + 2 (g - 1) / (g + 1)^2 (Ms^2 - 1) (g + 1 / Ms^2)).
 */
export function reflectedSoundSpeed(p: number, ambient: number, c0: number): number {
  if (!(p > 0)) return c0;
  const ms2 = 1 + ((GAMMA + 1) / (2 * GAMMA)) * (p / ambient);
  const Ms = sqrt(ms2);
  const k =
    (Ms / (ms2 - 1)) * sqrt(1 + ((2 * (GAMMA - 1)) / ((GAMMA + 1) * (GAMMA + 1))) * (ms2 - 1) * (GAMMA + 1 / ms2));
  // Mr / (Mr^2 - 1) = k: Mr^2 - Mr / k - 1 = 0.
  const Mr = (1 / k + sqrt(1 / (k * k) + 4)) / 2;
  return c0 * sqrt(temperatureRatio(Ms) * temperatureRatio(Mr));
}

/** UFC 3-340-02's drag coefficient on roofs and side walls by peak dynamic pressure (JRC 87200, Table 4). */
export function sideDragCoefficient(q: number): number {
  return q <= 170e3 ? -0.4 : q <= 350e3 ? -0.3 : -0.2;
}

/**
 * Glasstone and Dolan's drag coefficient round a semicircular arch against the angle from its base, which is the angle of
 * incidence of the blast on the surface there (The Effects of Nuclear Weapons, 1977, section 4.64 and Figure 4.64, read by
 * eye from the page image to about 0.05): degrees and the coefficient.
 */
const ARCH_DRAG: readonly (readonly [number, number])[] = [
  [0, 1],
  [10, 0.95],
  [20, 0.82],
  [30, 0.68],
  [40, 0.5],
  [45, 0.38],
  [50, 0.22],
  [55, 0],
  [60, -0.2],
  [65, -0.36],
  [70, -0.47],
  [80, -0.6],
  [90, -0.6],
];

/** The share of the way from the arch's drag edge on (-0.6 at 90 degrees) to square on (1 at 0) at `deg` degrees. */
export function archDragShare(deg: number): number {
  const d = Math.min(Math.max(deg, 0), 90);
  let i = 0;
  while (ARCH_DRAG[i + 1]![0] < d) i++;
  const [a, ca] = ARCH_DRAG[i]!,
    [b, cb] = ARCH_DRAG[i + 1]!;
  const cd = ca + ((cb - ca) * (d - a)) / (b - a);
  return (cd + 0.6) / 1.6;
}

/** The front's speed, m/s, of a shock of side-on overpressure `p` in air at `ambient` Pa with sound speed `c0`. */
export function shockSpeed(p: number, ambient: number, c0: number): number {
  return c0 * sqrt(1 + ((GAMMA + 1) / (2 * GAMMA)) * (p / ambient));
}

/** How the wave meets a face: worked out once a step, then asked for its impulse and pressure at any time. */
export interface FaceWave {
  /** The blast where it meets the face. */
  readonly point: BlastPoint;
  /** Whether the face looks toward the wave (its outward normal against the wave's travel). */
  readonly facing: boolean;
  /** The reflection coefficient at the face's angle of incidence (facing faces). */
  readonly cr: number;
  /** The drag coefficient on the dynamic pressure. */
  readonly cd: number;
  /** UFC's clearing time, s (facing faces), kept for reference: the load clears by Hudson's relief over `edges`. */
  readonly clearing: number;
  /** The share of the reflection, 0 to 1 (facing faces): (Cr - 1) / (Cr0 - 1), 1 square on; it scales the reflected excess and its relief. */
  readonly share: number;
  /** The face's free edges the relief comes from (facing faces; none on a sealed front). */
  readonly edges: readonly FreeEdges[];
  /** The ambient sound speed the relief moves at, m/s. */
  readonly c0: number;
  /** The time the wave takes to cross the face, s (faces along or turned from the wave). */
  readonly crossing: number;
  /**
   * The Friedlander decay of the reflected pressure (facing faces): the side-on pulse's, or on a sealed face (`faceWave`'s
   * `sealed`) the one that gives the charted reflected impulse.
   */
  readonly reflectedDecay: number;
}

/**
 * A face's wave. `cos` is the cosine between the face's outward normal and the way back to the charge (above 0 for a face
 * toward it); `height` and `width` its envelope's height and width across the wave (for the clearing time); `span` the length
 * the wave crosses along the face. `sealed` (default false): a face toward the charge that never clears, because the
 * structure round it closes its edges (a wall set in a larger front, between wing walls): it takes the reflected pressure for
 * the whole positive phase, the pulse's decay chosen so a face square to the wave takes the chart's reflected impulse
 * (`point.reflectedImpulse`), and the reflected negative phase in full.
 */
export function faceWave(
  point: BlastPoint,
  cos: number,
  height: number,
  width: number,
  span: number,
  ambient: number,
  c0: number,
  sealed = false,
): FaceWave {
  const ps = point.overpressure;
  if (cos > 0) {
    const c = Math.min(1, cos);
    const alpha = atan2(sqrt(1 - c * c), c);
    const cr = reflectionCoefficient(ps, alpha, ambient);
    const cr0 = point.reflected / ps;
    // UFC's front drag (1) square on and its roof and side drag edge on; between them the shape of Glasstone and Dolan's
    // drag round an arch against its angle (1977, Figure 4.64), taken from its 1 at 0 degrees to its -0.6 at 90.
    const side = sideDragCoefficient(point.dynamic);
    const cd = side + (1 - side) * archDragShare((alpha * 180) / Math.PI);
    const S = Math.min(height, width / 2),
      G = Math.max(height, width / 2);
    // A sealed front (one the structure round it keeps the wave from relieving, as UFC 3-340-02 loads a wall with no
    // free edge near it) never clears: it takes the reflected pulse whole, shaped to the chart's reflected impulse.
    const clearing = sealed ? Infinity : G > 0 ? (4 * S) / ((1 + S / G) * reflectedSoundSpeed(ps, ambient, c0)) : 0;
    // The negative phase follows the positive's reflection while the face has not cleared: a face that clears within the
    // positive phase takes that share of it, one that clears at once the side-on negative phase.
    const share = cr0 > 1 ? Math.min(1, Math.max(0, (cr - 1) / (cr0 - 1))) : 0;
    const reflectedDecay =
      sealed && point.reflected > 0 && point.reflectedImpulse > 0
        ? friedlanderDecay(point.reflectedImpulse / (point.reflected * point.duration))
        : point.decay;
    // The rarefactions: from each side edge across the face's width, from its top down its height (a face stands on the
    // ground, as UFC's S = min(H, W / 2) has it); none on a sealed front.
    const edges: FreeEdges[] = sealed
      ? []
      : [
          ...(width > 0 ? [{ length: width, count: 2 }] : []),
          ...(height > 0 ? [{ length: height, count: 1 }] : []),
        ];
    return { point, facing: true, cr, cd, clearing, share, edges, c0, crossing: 0, reflectedDecay };
  }
  return {
    point,
    facing: false,
    cr: 1,
    cd: sideDragCoefficient(point.dynamic),
    clearing: 0,
    share: 0,
    edges: [],
    c0,
    crossing: Math.max(0, span) / shockSpeed(ps, ambient, c0),
    reflectedDecay: point.decay,
  };
}

/** 8-point Gauss-Legendre nodes and weights on [-1, 1]. */
const GL_X = [
  -0.9602898564975363, -0.7966664774136267, -0.525532409916329, -0.1834346424956498, 0.1834346424956498,
  0.525532409916329, 0.7966664774136267, 0.9602898564975363,
] as const;
const GL_W = [
  0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.362683783378362, 0.362683783378362, 0.3137066458778873,
  0.2223810344533745, 0.1012285362903763,
] as const;

/** The integral of `f` from `a` to `b` by 8-point Gauss-Legendre on `pieces` equal parts. */
function integrate(f: (t: number) => number, a: number, b: number, pieces: number): number {
  if (!(b > a)) return 0;
  const h = (b - a) / pieces;
  let sum = 0;
  for (let k = 0; k < pieces; k++) {
    const mid = a + (k + 0.5) * h;
    for (let i = 0; i < 8; i++) sum += GL_W[i]! * f(mid + (GL_X[i]! * h) / 2);
  }
  return (sum * h) / 2;
}

/** The positive-phase reflected pressure on a facing face `t` s after the wave reached it, before relief. */
function facingPositive(w: FaceWave, t: number): number {
  const { point } = w;
  if (!(t >= 0 && t <= point.duration)) return 0;
  const s = t / point.duration;
  return w.cr * point.overpressure * (1 - s) * exp(-w.reflectedDecay * s);
}

/** The negative phase's pressure (negative) on a facing face, in the reflection's share, before relief. */
function facingNegative(w: FaceWave, t: number): number {
  const side = overpressureAt(w.point, t) < 0 ? overpressureAt(w.point, t) : 0;
  const refl = overpressureAt(w.point, t, true) < 0 ? overpressureAt(w.point, t, true) : 0;
  return side + (refl - side) * w.share;
}

/**
 * The face's mean relief, Pa, `t` s after the wave reached it: Duhamel's sum over the incident pressure's history (its
 * jump at arrival, then its fall and negative phase) of the step relief {@link faceRelief}, in the reflection's share.
 */
function facingRelief(w: FaceWave, t: number): number {
  if (!(t > 0) || w.edges.length === 0 || !(w.share > 0)) return 0;
  const { point } = w,
    p = (x: number) => overpressureAt(point, x),
    step = (x: number) => faceRelief(x, w.edges, w.c0),
    d = point.duration,
    h = 1e-4 * d,
    // The pressure's slope by a centred difference kept to the smooth piece the point lies in (the positive phase, or the
    // negative phase after it).
    slope = (x: number) => {
      const lo = x <= d ? Math.max(x - h, 0) : Math.max(x - h, d),
        hi = x <= d ? Math.min(x + h, d) : x + h;
      return (p(hi) - p(lo)) / (hi - lo);
    };
  // The incident pressure is still past the end of its negative phase: its slope is 0 there.
  const last = d + point.negativeDuration;
  let r = point.overpressure * step(t);
  r += integrate((x) => step(t - x) * slope(x), 0, Math.min(t, d), 4);
  if (t > d) r += integrate((x) => step(t - x) * slope(x), d, Math.min(t, last), 8);
  return w.share * r;
}

/**
 * How long after the wave arrived a facing face's relief still matters, s: past the incident's negative phase by twenty
 * crossings of its widest edge distance (the relief then falls as the inverse square of the time, its steps summing to
 * nothing once the pressure is back to ambient).
 */
function reliefSpan(w: FaceWave): readonly [busy: number, end: number] {
  const widest = w.edges.reduce((m, e) => Math.max(m, e.length), 0),
    pulse = w.point.duration + Math.max(w.point.negativeDuration, w.point.reflectedNegativeDuration);
  // Busy while the incident pulse and the first crossings of the edges' rarefactions last; quiet after.
  return [pulse + (2 * widest) / w.c0, pulse + (20 * widest) / w.c0];
}

/** The side-on and drag pressure a point of a face along the wave takes `t` s after the wave reached it. */
function alongPressure(w: FaceWave, t: number): number {
  const { point } = w;
  if (!(t >= 0)) return 0;
  if (t > point.duration) return overpressureAt(point, t);
  const s = t / point.duration;
  const f = (1 - s) * exp(-point.decay * s);
  return point.overpressure * f + w.cd * point.dynamic * f * f;
}

/** The side-on, drag and negative impulse so far, Pa s, at a point of a face along the wave. */
function alongImpulse(w: FaceWave, t: number): number {
  if (!(t > 0)) return 0;
  return impulseSoFar(w.point, t) + w.cd * dragImpulseSoFar(w.point, t) - negativeImpulseSoFar(w.point, t);
}

/** The net pressure, Pa, on the face `t` s after the wave reached its near edge (positive pushes inward). */
export function facePressure(w: FaceWave, t: number): number {
  if (!(t >= 0)) return 0;
  if (w.facing) return facingPositive(w, t) + facingNegative(w, t) + facingRelief(w, t);
  // The span's average: the wave reaches its far edge `crossing` later.
  if (!(w.crossing > 0)) return alongPressure(w, t);
  return (alongImpulse(w, t) - alongImpulse(w, t - w.crossing)) / w.crossing;
}

/** The impulse per area so far, Pa s (inward), on the face `t` s after the wave reached its near edge. */
export function faceImpulse(w: FaceWave, t: number): number {
  if (!(t > 0)) return 0;
  const { point } = w;
  if (w.facing) {
    const end = Math.min(t, point.duration);
    const positive = integrate((x) => facingPositive(w, x), 0, end, 4);
    const negative =
      negativeImpulseSoFar(point, t) +
      (negativeImpulseSoFar(point, t, true) - negativeImpulseSoFar(point, t)) * w.share;
    // The relief's impulse: it changes fastest early, so the pieces are finer within the positive phase.
    let relief = 0;
    if (w.edges.length > 0 && w.share > 0) {
      const [busy, quiet] = reliefSpan(w),
        f = (x: number) => facingRelief(w, x);
      relief = integrate(f, 0, end, 6);
      if (t > end) relief += integrate(f, end, Math.min(t, busy), 16);
      if (t > busy) relief += integrate(f, busy, Math.min(t, quiet), 8);
    }
    return positive - negative + relief;
  }
  if (!(w.crossing > 0)) return alongImpulse(w, t);
  // The average over the span of the impulse at each point, which the wave reached up to `crossing` later.
  const c = w.crossing;
  return integrate((x) => alongImpulse(w, t - x), 0, Math.min(c, t), 4) / c;
}
