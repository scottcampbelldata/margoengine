// @margoengine/physics/rail track: the one railway alignment every rail consumer reads (the solver's wheel contacts,
// posing, sound and cameras). A C1 cubic Hermite curve through the top-of-rail points with knots at their chord
// distances and the three-point (Bessel) tangents (C. de Boor, A Practical Guide to Splines, Springer 1978, ch. IV),
// so its distance is close to the arc length even where the points are unevenly spaced, and its height and grade have
// no step. It replaced the solver's own RailRoute (straight segments between stations with blended tangents, a C0 line
// whose rail heights stepped in grade at every station) on 2026-12-05, when the two rail systems became one.
import { MargoError } from '@margoengine/math/errors';
import { cos, sin } from '@margoengine/math/pinned';
import { railNumber } from './contact.js';
import { bakeKey } from '../ship-ride/bake-format.js';

/** A point or direction on a rail alignment: [x, y, z]. */
export type RailPoint = readonly [number, number, number];

/**
 * One station of an authored track section (see {@link railTrackAtSwitches}): top-of-rail centre in metres, cant in
 * radians (+ raising the left rail, left of travel) and optional per-rail roughness heights in metres.
 */
export interface RailStation {
  readonly centre: RailPoint;
  readonly cant?: number;
  readonly leftHeight?: number;
  readonly rightHeight?: number;
}

/**
 * A named stretch of rail made from stations, with the names of the routes that leave it at a turnout (the first
 * is the normal alignment).
 */
export interface RailSection {
  readonly name: string;
  readonly stations: readonly RailStation[];
  /** Named outgoing routes at a turnout. The first is the normal alignment. */
  readonly next?: readonly string[];
}

/**
 * One sample of a rail track ({@link RailTrack.sample}), `right` = forward x up, cant + raising the left rail, plan
 * curvature per metre + turning left: centre line point, tangent, right and up directions, cant, curvature, left and
 * right rail heights and whether the track is supported there.
 */
export interface RailSample {
  readonly centre: RailPoint;
  readonly tangent: RailPoint;
  readonly right: RailPoint;
  readonly up: RailPoint;
  readonly cant: number;
  readonly curvature: number;
  readonly leftHeight: number;
  readonly rightHeight: number;
  readonly supported: boolean;
}

/** Settings of a {@link RailTrack}. */
export interface RailTrackOptions {
  /** Top of rail on the track centreline, `[x, y, z]` metres in the world (+y up), in order; two or more, any spacing. */
  points: ArrayLike<ArrayLike<number>>;
  /** Cant (superelevation) at each point, radians, positive raising the left rail (left of travel). Default 0. */
  cant?: ArrayLike<number>;
  /**
   * Each point's chainage, the survey's own running metre, increasing. A survey's chainage is not always the length
   * of the curve (its pieces can meet with a gap); {@link RailTrack.distanceAt} and {@link RailTrack.chainageAt}
   * convert. Default: the distance along the curve.
   */
  chainage?: ArrayLike<number>;
  /** Tunnels, viaducts, stations and the like by chainage, `from` before `to`. Default none. */
  structures?: readonly { readonly type: string; readonly from: number; readonly to: number }[];
  /**
   * For a track whose data has no `cant`: cant designed from its curves, the equilibrium cant for the line speed
   * `speed` (m/s; tan(cant) = v^2 / (g R), the outer rail raised), limited to `max` radians (default 0.107: EN 13803's
   * 160 mm over the 1500 mm rail-centre base; metre gauge practice is about 90 to 100 mm over 1055 mm, 0.085 to 0.095),
   * read over the plan-curvature `window` (default 20 m) so it ramps over the transitions. Ignored when `cant` is given.
   */
  designCant?: { readonly speed: number; readonly max?: number; readonly window?: number };
  /**
   * Indices of points where the curve keeps the incoming piece's direction (a turnout's switch toe, where sections
   * join): the track before such a point does not depend on the branch taken after it. Default none.
   */
  joins?: readonly number[];
  /** Each point's left rail (left of travel) height offset, metres: surveyed roughness, a joint. Default 0. */
  leftHeight?: ArrayLike<number>;
  /** Each point's right rail height offset, metres. Default 0. */
  rightHeight?: ArrayLike<number>;
}

/** A structure on the track: its chainage `from` and `to` and its distance `start` and `end` along the curve. */
export interface RailStructure {
  readonly type: string;
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly end: number;
}

const smoothstep = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Index of the last knot at or before `s` in increasing `knots` (0 below the first). */
function knot(knots: Float64Array, s: number): number {
  let lo = 0,
    hi = knots.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (s < knots[mid]) hi = mid;
    else lo = mid;
  }
  return lo;
}
/** `s` from increasing `from` to `to`, linear between knots and straight on past either end (slope 1). */
function remap(from: Float64Array, to: Float64Array, s: number): number {
  const last = from.length - 1;
  if (s <= from[0]) return to[0] + s - from[0];
  if (s >= from[last]) return to[last] + s - from[last];
  const i = knot(from, s);
  return to[i] + ((to[i + 1] - to[i]) * (s - from[i])) / (from[i + 1] - from[i]);
}

/** A frame on the track: the rail-top centre and unit axes; `right` is `forward` x `up`. */
export interface RailFrame {
  readonly position: Float64Array;
  readonly forward: Float64Array;
  readonly up: Float64Array;
  readonly right: Float64Array;
}

const frame = (): RailFrame => ({
  position: new Float64Array(3),
  forward: new Float64Array(3),
  up: new Float64Array(3),
  right: new Float64Array(3),
});

/** A railway track: its centreline as a smooth (C1) curve of distance, banked by its cant. */
export class RailTrack {
  /** The track's length along the curve, metres. */
  readonly length: number;
  /** Each point's distance along the track, metres (the first is 0). */
  readonly distances: Float64Array;
  /** Each point's chainage (the `chainage` option, else the distances). */
  readonly chainages: Float64Array;
  /** The structures, in chainage order, with their distances. */
  readonly structures: readonly RailStructure[];
  /** Largest absolute roughness offset of either rail, metres. */
  readonly maxHeightOffset: number;
  /**
   * A content hash (FNV-1a, 64 bit, hex) of everything that shapes the track, as given: its points, chainages, cant
   * (or the designCant it is derived from), rail heights, joins and structures. Only inputs, never derived values: a
   * page and a bake job in another runtime, whose Math.hypot or Math.atan may differ in the last bit, key the same
   * track the same (KB-RAIL-BAKEKEY1). Two tracks with the same key run every train the same way; a rail bake is keyed by
   * it, so a bake cached for one survey is never read for another of the same length.
   */
  readonly key: string;
  private readonly p: Float64Array;
  private readonly m: Float64Array;
  private readonly cant: Float64Array;
  private readonly left: Float64Array;
  private readonly right: Float64Array;
  /**
   * @throws RangeError for fewer than two points, a point that is not finite, a repeated point, a bad cant, a chainage
   * that does not increase or a structure that is not finite or ends before it starts.
   */
  constructor(options: RailTrackOptions) {
    const points = options?.points,
      n = points?.length ?? 0;
    if (!(n >= 2)) throw new RangeError('Invalid rail track; pass two or more points');
    const p = (this.p = new Float64Array(n * 3)),
      d = (this.distances = new Float64Array(n)),
      cant = (this.cant = new Float64Array(n));
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) p[i * 3 + k] = Number(points[i]?.[k]);
      cant[i] = options.cant ? Number(options.cant[i]) : 0;
      if (i > 0)
        d[i] = d[i - 1] + Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2], p[i * 3 + 2] - p[i * 3 - 1]);
      if (
        !(Number.isFinite(d[i]) && p.subarray(i * 3, i * 3 + 3).every(Number.isFinite)) ||
        (i > 0 && !(d[i] > d[i - 1]))
      )
        throw new RangeError('Invalid rail track; pass finite [x, y, z] points, each apart from the one before');
      if (!(Math.abs(cant[i]) < 0.7)) throw new RangeError('Invalid rail cant; pass radians below 0.7 in size');
    }
    this.length = d[n - 1];
    const heights = (values: ArrayLike<number> | undefined, side: string) => {
      const out = new Float64Array(n);
      if (values === undefined) return out;
      if (values.length !== n) throw new RangeError(`Invalid ${side} rail heights; pass one per point`);
      for (let i = 0; i < n; i++)
        if (!Number.isFinite((out[i] = Number(values[i]))))
          throw new RangeError(`Invalid ${side} rail height; pass finite metres`);
      return out;
    };
    this.left = heights(options.leftHeight, 'left');
    this.right = heights(options.rightHeight, 'right');
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(this.left[i]), Math.abs(this.right[i]));
    this.maxHeightOffset = peak;
    const ch = (this.chainages = options.chainage ? Float64Array.from(options.chainage, Number) : d.slice());
    if (ch.length !== n || !ch.every((c, i) => Number.isFinite(c) && (i === 0 || c > ch[i - 1])))
      throw new RangeError('Invalid rail chainage; pass one increasing finite chainage per point');
    this.structures = (options.structures ?? [])
      .map(({ type, from, to }) => {
        if (typeof type !== 'string' || !(Number.isFinite(from) && Number.isFinite(to) && to >= from))
          throw new RangeError('Invalid rail structure; pass a type and a finite chainage from and to, from first');
        return { type, from, to, start: this.distanceAt(from), end: this.distanceAt(to) };
      })
      .sort((a, b) => a.from - b.from);
    const joins = new Set(options.joins ?? []);
    for (const j of joins)
      if (!(Number.isInteger(j) && j > 0 && j < n - 1))
        throw new RangeError('Invalid rail join; pass inner point indices');
    // Slopes per metre at the knots: one-sided at the ends and joins, Bessel inside (de Boor 1978).
    const m = (this.m = new Float64Array(n * 3));
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 3; k++) {
        const a = i > 0 ? (p[i * 3 + k] - p[i * 3 - 3 + k]) / (d[i] - d[i - 1]) : NaN,
          b = i < n - 1 ? (p[i * 3 + 3 + k] - p[i * 3 + k]) / (d[i + 1] - d[i]) : NaN;
        m[i * 3 + k] =
          i === 0
            ? b
            : i === n - 1 || joins.has(i)
              ? a
              : ((d[i + 1] - d[i]) * a + (d[i] - d[i - 1]) * b) / (d[i + 1] - d[i - 1]);
      }
    const design = options.designCant;
    // The cant as given, for the key: the per-point cant, or the designCant inputs it is derived from.
    const cantInput = options.cant
      ? cant.slice()
      : design
        ? [1, Number(design.speed), Number(design.max ?? 0.107), Number(design.window ?? 20)]
        : [0];
    if (design && !options.cant) {
      const { speed, max = 0.107, window = 20 } = design;
      if (!(speed >= 0 && speed < Infinity && max >= 0 && max < 0.7 && window > 0 && window < Infinity))
        throw new RangeError(
          'Invalid designCant; pass a speed of 0 or more m/s, a max below 0.7 rad and a window above 0 m',
        );
      // Equilibrium cant tan(c) = v^2 k / g, the outer rail raised (a right-hand curve, k < 0, raises the left rail),
      // limited to max; read over the curvature window, so it ramps in and out over the transitions.
      for (let i = 0; i < n; i++) {
        const c = Math.atan((-speed * speed * this.curvature(d[i], window)) / 9.80665);
        cant[i] = Math.max(-max, Math.min(max, c));
      }
    }
    this.key = bakeKey([
      p,
      options.chainage ? ch : [],
      cantInput,
      this.left,
      this.right,
      [...joins].sort((a, b) => a - b),
      JSON.stringify(this.structures.map(({ type, from, to }) => [type, from, to])),
    ]);
  }
  /**
   * The track at `distance` metres: rail-top centre, forward along increasing distance, and up and right banked by the
   * cant. Past either end the track runs straight on. @throws RangeError for a distance that is not finite.
   */
  at(distance: number, out: RailFrame = frame()): RailFrame {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    const { p, m, distances: d } = this,
      last = d.length - 1,
      s = Math.min(Math.max(distance, 0), this.length);
    let lo = 0,
      hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (s < d[mid]) hi = mid;
      else lo = mid;
    }
    const h = d[hi] - d[lo],
      u = (s - d[lo]) / h,
      u2 = u * u,
      u3 = u2 * u,
      extra = distance - s,
      { position, forward, up, right } = out;
    for (let k = 0; k < 3; k++) {
      const a = p[lo * 3 + k],
        b = p[hi * 3 + k],
        ma = m[lo * 3 + k] * h,
        mb = m[hi * 3 + k] * h;
      forward[k] =
        ((6 * u2 - 6 * u) * a + (3 * u2 - 4 * u + 1) * ma + (6 * u - 6 * u2) * b + (3 * u2 - 2 * u) * mb) / h;
      position[k] = (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * ma + (3 * u2 - 2 * u3) * b + (u3 - u2) * mb;
    }
    const f = Math.hypot(forward[0], forward[1], forward[2]);
    for (let k = 0; k < 3; k++) {
      forward[k] /= f;
      position[k] += forward[k] * extra;
    }
    // Level right (forward x world up) and up, then turned about forward by the cant.
    const l = Math.hypot(forward[0], forward[2]),
      rx = -forward[2] / l,
      rz = forward[0] / l,
      c = this.cant[lo] + (this.cant[hi] - this.cant[lo]) * u,
      cc = cos(c),
      sc = sin(c),
      level = [-rz * forward[1], rz * forward[0] - rx * forward[2], rx * forward[1]];
    right[0] = rx * cc - level[0] * sc;
    right[1] = -level[1] * sc;
    right[2] = rz * cc - level[2] * sc;
    for (let k = 0; k < 3; k++) up[k] = level[k] * cc + (k === 1 ? 0 : k === 0 ? rx : rz) * sc;
    return out;
  }
  /**
   * The track at `distance` for a wheel: the {@link RailTrack.at} frame, cant, the exact plan curvature of the curve
   * there (per metre, + turning left; 0 on the straight run past either end), each rail's height offset (linear between
   * points) and whether the rails are there (`supported`: within 0 to {@link RailTrack.length}).
   * @throws MargoError for a distance that is not finite.
   */
  sample(distance: number): RailSample {
    railNumber(distance, 'rail arclength');
    const f = this.at(distance);
    const { p, m, distances: d } = this,
      s = Math.min(Math.max(distance, 0), this.length),
      lo = Math.min(knot(d, s), d.length - 2),
      h = d[lo + 1] - d[lo],
      u = (s - d[lo]) / h;
    let curvature = 0;
    if (distance >= 0 && distance <= this.length) {
      // Plan curvature of the Hermite piece: (z' x'' - x' z'') / (x'^2 + z'^2)^(3/2), derivatives in u.
      const first = [0, 2].map((k) => {
        const a = p[lo * 3 + k],
          b = p[lo * 3 + 3 + k],
          ma = m[lo * 3 + k] * h,
          mb = m[lo * 3 + 3 + k] * h;
        return [
          (6 * u * u - 6 * u) * a + (3 * u * u - 4 * u + 1) * ma + (6 * u - 6 * u * u) * b + (3 * u * u - 2 * u) * mb,
          (12 * u - 6) * a + (6 * u - 4) * ma + (6 - 12 * u) * b + (6 * u - 2) * mb,
        ];
      });
      const [[x1, x2], [z1, z2]] = first,
        plan = x1 * x1 + z1 * z1;
      if (plan > 0) curvature = (z1 * x2 - x1 * z2) / (plan * Math.sqrt(plan));
    }
    const vec = (v: Float64Array): RailPoint => [v[0], v[1], v[2]];
    return {
      centre: vec(f.position),
      tangent: vec(f.forward),
      right: vec(f.right),
      up: vec(f.up),
      cant: this.cant[lo] + (this.cant[lo + 1] - this.cant[lo]) * u,
      curvature,
      leftHeight: this.left[lo] + (this.left[lo + 1] - this.left[lo]) * u,
      rightHeight: this.right[lo] + (this.right[lo + 1] - this.right[lo]) * u,
      supported: distance >= 0 && distance <= this.length,
    };
  }
  /** The distance along the track at a chainage, linear between points, metre for metre past either end. */
  distanceAt(chainage: number): number {
    if (!Number.isFinite(chainage)) throw new RangeError('Invalid rail chainage; pass finite metres');
    return remap(this.chainages, this.distances, chainage);
  }
  /** The chainage at a distance along the track: the inverse of {@link RailTrack.distanceAt}. */
  chainageAt(distance: number): number {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    return remap(this.distances, this.chainages, distance);
  }
  /**
   * The distance along the track of its point nearest `point` `[x, y, z]` in plan (x and z; height is ignored, so a
   * camera above the line finds the line under it): the nearest point, then a golden-section search over the curve
   * either side of it. @throws RangeError for a point that is not finite.
   */
  nearest(point: ArrayLike<number>): number {
    const x = Number(point?.[0]),
      z = Number(point?.[2]);
    if (!(Number.isFinite(x) && Number.isFinite(z))) throw new RangeError('Invalid point; pass finite [x, y, z]');
    const { p, distances: d } = this,
      n = d.length;
    let best = 0,
      near = Infinity;
    for (let i = 0; i < n; i++) {
      const e = (p[i * 3] - x) ** 2 + (p[i * 3 + 2] - z) ** 2;
      if (e < near) (near = e), (best = i);
    }
    const f = frame(),
      gap = (s: number) => {
        const q = this.at(s, f).position;
        return (q[0] - x) ** 2 + (q[2] - z) ** 2;
      },
      r = (Math.sqrt(5) - 1) / 2;
    let a = d[Math.max(0, best - 1)],
      b = d[Math.min(n - 1, best + 1)];
    for (let k = 0; k < 60 && b - a > 1e-7; k++) {
      const c = b - r * (b - a),
        e = a + r * (b - a);
      if (gap(c) < gap(e)) b = e;
      else a = c;
    }
    return (a + b) / 2;
  }
  /**
   * Plan curvature at `distance`, per metre, positive turning left: the change of the track's heading between
   * `window / 2` metres either side, over `window`. Default window 20 m, about a coach length, so survey noise in
   * the points does not show. @throws RangeError for a distance that is not finite or a window not above 0.
   */
  curvature(distance: number, window = 20): number {
    if (!(window > 0 && window < Infinity)) throw new RangeError('Invalid curvature window; pass metres above 0');
    const a = this.at(distance - window / 2).forward,
      b = this.at(distance + window / 2).forward;
    // Heading change in plan: the angle from a to b about +y, + to the left (+x is left of +z forward).
    return Math.atan2(b[0] * a[2] - b[2] * a[0], a[0] * b[0] + a[2] * b[2]) / window;
  }
  /**
   * The grade at `distance`: the rise over the plan distance between `window / 2` metres either side, positive going
   * uphill along increasing distance (0.035 is 35 metres per kilometre, 35 per mille). Default window 100 m, so a survey's
   * point noise and a vertical curve's ends do not show. @throws RangeError for a distance that is not finite or a
   * window not above 0.
   */
  grade(distance: number, window = 100): number {
    if (!(window > 0 && window < Infinity)) throw new RangeError('Invalid grade window; pass metres above 0');
    const a = this.at(distance - window / 2).position,
      b = this.at(distance + window / 2).position;
    return (b[1] - a[1]) / Math.hypot(b[0] - a[0], b[2] - a[2]);
  }
  /** The structure at `distance` along the track (of `type`, when given), the first by chainage; null for none. */
  structureAt(distance: number, type?: string): RailStructure | null {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    return (
      this.structures.find(
        (s) => distance >= s.start && distance <= s.end && (type === undefined || s.type === type),
      ) ?? null
    );
  }
  /**
   * How far a point at `distance` is inside a structure of `type`, 0 to 1: 0 more than `fade` metres outside, 1 more
   * than `fade` metres in, a smoothstep between (lamps on in a tunnel, a viaduct's open air). Default fade 10 m.
   * @throws RangeError for a distance that is not finite or a fade below 0.
   */
  cover(distance: number, type: string, fade = 10): number {
    if (!Number.isFinite(distance)) throw new RangeError('Invalid rail distance; pass finite metres');
    if (!(fade >= 0 && fade < Infinity)) throw new RangeError('Invalid fade; pass 0 or more metres');
    let most = 0;
    for (const s of this.structures) {
      if (s.type !== type) continue;
      const inside =
        fade === 0
          ? +(distance >= s.start && distance <= s.end)
          : smoothstep((distance - s.start + fade) / (2 * fade)) *
            (1 - smoothstep((distance - s.end + fade) / (2 * fade)));
      most = Math.max(most, inside);
    }
    return most;
  }
}

/**
 * The track through a network of named sections at the chosen turnouts: from `start`, each section's stations, then
 * the section `switches` names for it (else its first `next`), until a section with none. Sections join at a common
 * station. @throws MargoError for an unknown, repeated or unjoined section or a turnout choice it does not offer.
 */
export function railTrackAtSwitches(
  sections: readonly RailSection[],
  start: string,
  switches: Readonly<Record<string, string>> = {},
): RailTrack {
  const routes = new Map(sections.map((section) => [section.name, section]));
  if (routes.size !== sections.length) throw new MargoError('state', 'Use a unique name for each rail section.');
  const visited = new Set<string>();
  const result: RailStation[] = [];
  const joins: number[] = [];
  let name: string | undefined = start;
  while (name !== undefined) {
    const section = routes.get(name);
    if (!section || visited.has(name) || section.stations.length < 2)
      throw new MargoError('state', 'Use a finite route through known rail sections with two or more stations.');
    const previous = result.at(-1);
    const entrance = section.stations[0]!;
    if (
      previous &&
      Math.hypot(
        previous.centre[0] - entrance.centre[0],
        previous.centre[1] - entrance.centre[1],
        previous.centre[2] - entrance.centre[2],
      ) > 1e-8
    )
      throw new MargoError('state', 'You must join turnout sections at a common centreline station.');
    if (previous) joins.push(result.length - 1);
    result.push(...section.stations.slice(previous ? 1 : 0));
    visited.add(name);
    const next: string | undefined = switches[name] ?? section.next?.[0];
    if (next !== undefined && !section.next?.includes(next))
      throw new MargoError('state', 'You must select an authored outgoing rail section at the turnout.');
    name = next;
  }
  return railTrack(result, joins);
}

/** A {@link RailTrack} from stations ({@link RailStation}: centre, cant, rail heights) and optional joins. */
export function railTrack(stations: readonly RailStation[], joins?: readonly number[]): RailTrack {
  if (!Array.isArray(stations) || stations.length < 2)
    throw new MargoError('state', 'Provide an array of two or more rail stations.');
  for (const station of stations)
    if (station?.centre?.length !== 3)
      throw new MargoError('state', 'Give each rail station three centre coordinates [x, y, z] in metres.');
  return new RailTrack({
    points: stations.map((s) => s.centre),
    cant: stations.map((s) => s.cant ?? 0),
    leftHeight: stations.map((s) => s.leftHeight ?? 0),
    rightHeight: stations.map((s) => s.rightHeight ?? 0),
    ...(joins?.length ? { joins } : {}),
  });
}
