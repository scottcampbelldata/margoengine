// @margoengine/physics/schedule routes: one shape for every way a vehicle is led, a track, a road, a sea lane or a path,
// as metres along it. A route gives its frame at a distance (rail-top or lane centre, forward, up, right) and the distance
// of the point nearest a world point, so a schedule written in metres or named marks runs on any of them.
//
// A sea lane follows the marine practice of straight legs between waypoints joined by circular arcs (T. I. Fossen,
// Handbook of Marine Craft Hydrodynamics and Motion Control, Wiley 2011, section 10.3.1, "path generation using
// straight lines and circular arcs"; the shortest such curve under a turning-radius bound is L. E. Dubins, "On curves of
// minimal length with a constraint on average curvature, and with prescribed initial and terminal positions and
// tangents", American Journal of Mathematics 79(3), 497-516, 1957). Each leg may carry a width, a least depth and a speed
// limit, as IMO's ships' routeing measures give a lane (IMO, Ships' Routeing, 2019 edition, part A, General provisions;
// COLREGs rule 10, traffic separation schemes). The ship's own autopilot follows the lane's waypoints by line-of-sight
// steering (`physics/ship` `steerTrack`, Breivik and Fossen, IEEE CDC 2008).
import { MargoError } from '@margoengine/math/errors';
import type { RailTrack } from '../rail/track.js';
import type { ShipTrack } from '../ship/autopilot.js';

/** A route's frame at a distance: the centre, the way forward and its up and right, unit vectors. */
export interface RouteFrame {
  readonly position: Float64Array;
  readonly forward: Float64Array;
  readonly up: Float64Array;
  readonly right: Float64Array;
}

/** What a vehicle is led along: a track, road, sea lane or path, measured in metres from its start. */
export interface Route {
  /** What it is: 'rail', 'road', 'sea' or 'path' (a general polyline or curve). */
  readonly kind: string;
  /** Its length, metres. */
  readonly length: number;
  /** The frame at `distance` metres; past either end the route runs straight on. */
  at(distance: number, out?: RouteFrame): RouteFrame;
  /** The distance along the route of its point nearest `point` `[x, y, z]`, metres. */
  nearest(point: ArrayLike<number>): number;
  /** A rail chainage to a distance (rail routes only). */
  distanceAt?(chainage: number): number;
  /** A distance to a rail chainage (rail routes only). */
  chainageAt?(distance: number): number;
  /**
   * Speed limits along it, m/s, in order (default none): a schedule read onto the route refuses to run its reference
   * faster than the limit where it is (`readSchedule`). Where none is given there is no limit.
   */
  readonly limits?: readonly RouteLimit[];
  /** What makes the route, for a bake's key. */
  key(): string;
}

/** A speed limit over a stretch of a route: from and to, metres along it, and the limit, m/s. */
export interface RouteLimit {
  readonly from: number;
  readonly to: number;
  readonly speed: number;
}

/** The speed limit at `distance` along `route`, m/s (Infinity where none is given). */
export function speedLimitAt(route: Route, distance: number): number {
  let limit = Infinity;
  for (const l of route.limits ?? []) if (distance >= l.from && distance <= l.to) limit = Math.min(limit, l.speed);
  return limit;
}

/** Checks a route's limits: finite stretches in order, each limit above 0 (Infinity allowed). */
export function checkLimits(limits: readonly RouteLimit[], what: string): RouteLimit[] {
  if (!Array.isArray(limits)) throw refuseRoute(`${what}: limits are a list of { from, to, speed }.`);
  return limits.map((l, i) => {
    if (!(finite(l?.from) && finite(l.to) && l.to >= l.from && typeof l.speed === 'number' && l.speed > 0))
      throw refuseRoute(`${what}: limit ${i} needs finite from <= to, metres, and a speed above 0 m/s.`);
    return { from: l.from, to: l.to, speed: l.speed };
  });
}

/** A fresh, zeroed {@link RouteFrame}. */
export const routeFrame = (): RouteFrame => ({
  position: new Float64Array(3),
  forward: new Float64Array(3),
  up: new Float64Array(3),
  right: new Float64Array(3),
});

const refuseRoute = (problem: string) => new MargoError('state', `Route: ${problem}`);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A rail track as a route: its distances, frames, nearest point and chainage are the track's own, unchanged. */
export function railRoute(track: RailTrack): Route {
  if (!track || typeof track.at !== 'function' || typeof track.nearest !== 'function')
    throw refuseRoute('railRoute takes a RailTrack (railTrack or new RailTrack).');
  return {
    kind: 'rail',
    length: track.length,
    at: (distance, out = routeFrame()) => track.at(distance, out),
    nearest: (point) => track.nearest(point),
    distanceAt: (chainage) => track.distanceAt(chainage),
    chainageAt: (distance) => track.chainageAt(distance),
    key: () => `rail:${track.key}`,
  };
}

/** Settings of a {@link pathRoute}. */
export interface PathRouteOptions {
  /** What the route is (default 'path'; a road from `@margoengine/road` is 'road'). */
  readonly kind?: string;
  /**
   * The turning radius at each inner point, metres (one for all, or one per point; default 0, sharp corners): each corner
   * is cut by a circular arc tangent to both legs, shortened when the legs are too short to hold it.
   */
  readonly radius?: number | readonly number[];
  /**
   * Speed limits by leg, m/s, one per leg (points less one; null or Infinity for none), or limits by distance
   * (`{ from, to, speed }`). A rounded corner splits at its middle. Default none.
   */
  readonly limits?: readonly (number | null)[] | readonly RouteLimit[];
}

/** A route through given points: also each point's distance along it. */
export interface PathRoute extends Route {
  /** Each given point's distance along the route, metres (a rounded corner's at its arc's middle). */
  readonly knots: Float64Array;
}

interface Piece {
  /** Distance at its start, its length, and straight (arc null) or an arc about `centre` in plan. */
  readonly from: number;
  readonly length: number;
  readonly a: readonly number[];
  readonly b: readonly number[];
  readonly arc: { centre: readonly number[]; radius: number; start: number; sweep: number; y0: number; y1: number } | null;
}

/** A route through points `[x, y, z]`: straight legs, each inner corner rounded by its radius (Fossen 2011, 10.3.1). */
export function pathRoute(points: readonly (readonly number[])[], options: PathRouteOptions = {}): PathRoute {
  if (!Array.isArray(points) || points.length < 2) throw refuseRoute('a path needs two or more points [x, y, z].');
  for (const [i, p] of points.entries())
    if (!Array.isArray(p) || p.length !== 3 || !p.every(finite)) throw refuseRoute(`point ${i} is not a finite [x, y, z].`);
  for (let i = 1; i < points.length; i++)
    if (Math.hypot(points[i]![0]! - points[i - 1]![0]!, points[i]![2]! - points[i - 1]![2]!) < 1e-9)
      throw refuseRoute(`points ${i - 1} and ${i} are at one place in plan.`);
  const n = points.length,
    radii = points.map((_, i) => {
      const r = typeof options.radius === 'number' || options.radius === undefined ? (options.radius ?? 0) : options.radius[i];
      if (!(finite(r) && r >= 0)) throw refuseRoute(`radius at point ${i} is not finite metres of 0 or more.`);
      return i === 0 || i === n - 1 ? 0 : r;
    });
  const pieces: Piece[] = [];
  // Each given point's distance along the route (a rounded corner's at its arc's middle).
  const knots = new Float64Array(n);
  let s = 0,
    cursor: readonly number[] = points[0]!;
  const push = (a: readonly number[], b: readonly number[], arc: Piece['arc'], length: number) => {
    if (length > 1e-12) pieces.push({ from: s, length, a, b, arc });
    s += length;
  };
  for (let i = 1; i < n; i++) {
    const p = points[i]!;
    if (i === n - 1 || radii[i] === 0) {
      push(cursor, p, null, Math.hypot(p[0]! - cursor[0]!, p[1]! - cursor[1]!, p[2]! - cursor[2]!));
      cursor = p;
      knots[i] = s;
      continue;
    }
    // The arc at corner i: tangent to the incoming and outgoing legs in plan, its tangent points `t` back and on.
    const q = points[i + 1]!,
      d0 = [p[0]! - cursor[0]!, p[2]! - cursor[2]!],
      d1 = [q[0]! - p[0]!, q[2]! - p[2]!],
      l0 = Math.hypot(d0[0]!, d0[1]!),
      l1 = Math.hypot(d1[0]!, d1[1]!),
      u0 = [d0[0]! / l0, d0[1]! / l0],
      u1 = [d1[0]! / l1, d1[1]! / l1],
      turn = Math.atan2(u0[0]! * u1[1]! - u0[1]! * u1[0]!, u0[0]! * u1[0]! + u0[1]! * u1[1]!);
    if (Math.abs(turn) < 1e-9 || Math.abs(Math.abs(turn) - Math.PI) < 1e-9) {
      push(cursor, p, null, Math.hypot(p[0]! - cursor[0]!, p[1]! - cursor[1]!, p[2]! - cursor[2]!));
      cursor = p;
      knots[i] = s;
      continue;
    }
    // Half of each leg at most, so neighbouring arcs never overlap.
    const radius = Math.min(radii[i]!, Math.min(l0, l1 / 2) / Math.tan(Math.abs(turn) / 2)),
      t = radius * Math.tan(Math.abs(turn) / 2),
      lerpY = (from: readonly number[], to: readonly number[], f: number) => from[1]! + (to[1]! - from[1]!) * f,
      enter = [p[0]! - u0[0]! * t, lerpY(cursor, p, (l0 - t) / l0), p[2]! - u0[1]! * t],
      leave = [p[0]! + u1[0]! * t, lerpY(p, q, t / l1), p[2]! + u1[1]! * t],
      side = Math.sign(turn),
      // Left normal of u0 in plan (x, z) is (u0z, -u0x) rotated by the turn's sign.
      centre = [enter[0]! - side * u0[1]! * radius, enter[2]! + side * u0[0]! * radius],
      start = Math.atan2(enter[2]! - centre[1]!, enter[0]! - centre[0]!),
      sweep = turn;
    push(cursor, enter, null, Math.hypot(enter[0]! - cursor[0]!, enter[1]! - cursor[1]!, enter[2]! - cursor[2]!));
    const arcLength = Math.hypot(radius * Math.abs(sweep), leave[1]! - enter[1]!);
    knots[i] = s + arcLength / 2;
    push(enter, leave, { centre, radius, start, sweep, y0: enter[1]!, y1: leave[1]! }, arcLength);
    cursor = leave;
  }
  const length = s,
    kind = options.kind ?? 'path';
  if (typeof kind !== 'string' || !kind) throw refuseRoute('a kind is a name such as "road" or "path".');
  const pieceAt = (d: number): Piece => {
    let lo = 0,
      hi = pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (pieces[mid]!.from <= d) lo = mid;
      else hi = mid - 1;
    }
    return pieces[lo]!;
  };
  const at = (distance: number, out: RouteFrame = routeFrame()): RouteFrame => {
    if (!finite(distance)) throw refuseRoute('a distance is finite metres.');
    const d = Math.min(Math.max(distance, 0), length),
      piece = pieceAt(d),
      f = piece.length > 0 ? (d - piece.from) / piece.length : 0,
      { position, forward, up, right } = out;
    if (piece.arc) {
      const { centre, radius, start, sweep, y0, y1 } = piece.arc,
        angle = start + sweep * f,
        side = Math.sign(sweep),
        rise = (y1 - y0) / piece.length;
      position[0] = centre[0]! + radius * Math.cos(angle);
      position[1] = y0 + (y1 - y0) * f;
      position[2] = centre[1]! + radius * Math.sin(angle);
      const h = Math.sqrt(Math.max(0, 1 - rise * rise));
      forward[0] = -side * Math.sin(angle) * h;
      forward[1] = rise;
      forward[2] = side * Math.cos(angle) * h;
    } else {
      for (let k = 0; k < 3; k++) {
        position[k] = piece.a[k]! + (piece.b[k]! - piece.a[k]!) * f;
        forward[k] = (piece.b[k]! - piece.a[k]!) / piece.length;
      }
    }
    // Past an end the route runs straight on along its end's forward.
    const extra = distance - d;
    for (let k = 0; k < 3; k++) position[k] = position[k]! + forward[k]! * extra;
    // Level right (forward x world up), then up = right x forward.
    const l = Math.hypot(forward[0]!, forward[2]!) || 1;
    right[0] = -forward[2]! / l;
    right[1] = 0;
    right[2] = forward[0]! / l;
    up[0] = right[1]! * forward[2]! - right[2]! * forward[1]!;
    up[1] = right[2]! * forward[0]! - right[0]! * forward[2]!;
    up[2] = right[0]! * forward[1]! - right[1]! * forward[0]!;
    return out;
  };
  const nearest = (point: ArrayLike<number>): number => {
    const x = point[0]!,
      z = point[2]!;
    if (!finite(x) || !finite(z)) throw refuseRoute('a point is a finite [x, y, z].');
    let best = 0,
      bestD = Infinity;
    for (const piece of pieces) {
      let d: number;
      if (piece.arc) {
        const { centre, start, sweep } = piece.arc;
        // The arc's angle nearest the point, clamped to the sweep.
        let delta = Math.atan2(z - centre[1]!, x - centre[0]!) - start;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        const f = Math.min(1, Math.max(0, delta / sweep));
        d = piece.from + f * piece.length;
      } else {
        const ex = piece.b[0]! - piece.a[0]!,
          ez = piece.b[2]! - piece.a[2]!,
          f = Math.min(1, Math.max(0, ((x - piece.a[0]!) * ex + (z - piece.a[2]!) * ez) / (ex * ex + ez * ez)));
        d = piece.from + f * piece.length;
      }
      const p = at(d).position,
        gap = Math.hypot(p[0]! - x, p[2]! - z);
      if (gap < bestD) {
        bestD = gap;
        best = d;
      }
    }
    return best;
  };
  let limits: RouteLimit[] = [];
  const given = options.limits;
  if (given !== undefined) {
    if (!Array.isArray(given)) throw refuseRoute('limits are one per leg, or a list of { from, to, speed }.');
    if (given.length && given.every((l) => l === null || typeof l === 'number')) {
      if (given.length !== n - 1) throw refuseRoute(`a path through ${n} points has ${n - 1} legs; give one limit per leg.`);
      limits = checkLimits(
        (given as (number | null)[]).flatMap((v, i) => (v === null || v === Infinity ? [] : [{ from: knots[i]!, to: knots[i + 1]!, speed: v }])),
        'path',
      );
    } else limits = checkLimits(given as RouteLimit[], 'path');
  }
  const key = `${kind}:${JSON.stringify(points)}:${JSON.stringify(radii)}:${JSON.stringify(limits)}`;
  return { kind, length, at, nearest, knots, ...(limits.length ? { limits } : {}), key: () => key };
}

/** One leg of a {@link SeaLaneOptions} lane: from its waypoint to the next. */
export interface SeaLaneLeg {
  /** The lane's width, metres (default: the lane's `width`). */
  readonly width?: number;
  /** The least charted depth along it, metres (default: the lane's `depth`, else unknown). */
  readonly depth?: number;
  /** The speed limit on it, m/s (default none). */
  readonly speedLimit?: number;
}

/** Settings of a {@link seaLane}. */
export interface SeaLaneOptions {
  /** The waypoints on the water, `[x, z]`, metres: two or more. */
  readonly waypoints: readonly (readonly [number, number])[];
  /** The turning radius at each inner waypoint, metres (default 0: the ship's own autopilot rounds the corners). */
  readonly radius?: number | readonly number[];
  /** The lane's width, metres (default 1852: one nautical mile, a common traffic lane). */
  readonly width?: number;
  /** The least charted depth, metres (default unknown). */
  readonly depth?: number;
  /** Per-leg width, depth and speed limit, one per leg (waypoints less one). */
  readonly legs?: readonly SeaLaneLeg[];
  /** The ship's lookahead and acceptance for its autopilot, metres (defaults as `steerTrack`'s, from her length). */
  readonly lookahead?: number;
  readonly acceptance?: number;
}

/** A sea lane: a route on the water plus what a ship's autopilot and a seaworthiness check read of it. */
export interface SeaLane extends Route {
  readonly kind: 'sea';
  readonly waypoints: readonly (readonly [number, number])[];
  /** Each leg's resolved width, depth (NaN when unknown) and speed limit (Infinity when none). */
  readonly legs: readonly { readonly width: number; readonly depth: number; readonly speedLimit: number }[];
  /** The track `ShipSolver`'s autopilot follows (`control.track`, `ShipRide` `route`). */
  track(): ShipTrack;
  /** The leg (from waypoint `leg`) holding the point at `distance`. */
  legAt(distance: number): number;
  /**
   * Whether a ship of `draught` (metres) and `beam` keeps to the lane: every leg deeper than the draught plus
   * `underKeel` (default 10 percent of the draught, a common under-keel allowance) and wider than the beam. Problems
   * name the leg.
   */
  check(ship: { draught: number; beam: number; underKeel?: number }): string[];
}

/** A sea lane through `waypoints` on the water (y 0), each leg with its width, depth and speed limit. */
export function seaLane(options: SeaLaneOptions): SeaLane {
  const { waypoints } = options ?? ({} as SeaLaneOptions);
  if (!Array.isArray(waypoints) || waypoints.length < 2) throw refuseRoute('a sea lane needs two or more waypoints [x, z].');
  for (const [i, w] of waypoints.entries())
    if (!Array.isArray(w) || w.length !== 2 || !w.every(finite)) throw refuseRoute(`waypoint ${i} is not a finite [x, z].`);
  const width = options.width ?? 1852,
    depth = options.depth ?? NaN;
  if (!(finite(width) && width > 0)) throw refuseRoute('a lane width is finite metres above 0.');
  if (options.depth !== undefined && !(finite(depth) && depth > 0)) throw refuseRoute('a lane depth is finite metres above 0.');
  if (options.legs !== undefined && (!Array.isArray(options.legs) || options.legs.length !== waypoints.length - 1))
    throw refuseRoute(`a lane through ${waypoints.length} waypoints has ${waypoints.length - 1} legs; give one entry per leg.`);
  const legs = waypoints.slice(1).map((_, i) => {
    const leg = options.legs?.[i] ?? {},
      w = leg.width ?? width,
      d = leg.depth ?? depth,
      v = leg.speedLimit ?? Infinity;
    if (!(finite(w) && w > 0)) throw refuseRoute(`leg ${i}: a width is finite metres above 0.`);
    if (leg.depth !== undefined && !(finite(d) && d > 0)) throw refuseRoute(`leg ${i}: a depth is finite metres above 0.`);
    if (leg.speedLimit !== undefined && !(finite(v) && v > 0)) throw refuseRoute(`leg ${i}: a speed limit is finite m/s above 0.`);
    return { width: w, depth: d, speedLimit: v };
  });
  for (const v of [options.lookahead, options.acceptance])
    if (v !== undefined && !(finite(v) && v > 0)) throw refuseRoute('a lookahead or acceptance is finite metres above 0.');
  const path = pathRoute(
    waypoints.map(([x, z]) => [x, 0, z]),
    { kind: 'sea', radius: options.radius, limits: legs.map((l) => l.speedLimit) },
  );
  // Each waypoint's distance along the lane: its nearest point (the corner's arc midpoint for a rounded one).
  const marks = Array.from(path.knots);
  const legAt = (distance: number): number => {
    let leg = 0;
    for (let i = 1; i < marks.length - 1; i++) if (distance >= marks[i]!) leg = i;
    return leg;
  };
  const copy = waypoints.map(([x, z]) => [x, z] as const);
  return {
    ...path,
    kind: 'sea',
    waypoints: copy,
    legs,
    legAt,
    track: () => ({
      waypoints: copy,
      ...(options.lookahead !== undefined ? { lookahead: options.lookahead } : {}),
      ...(options.acceptance !== undefined ? { acceptance: options.acceptance } : {}),
    }),
    check({ draught, beam, underKeel }) {
      if (!(finite(draught) && draught > 0 && finite(beam) && beam > 0)) throw refuseRoute('a ship check takes finite draught and beam above 0.');
      const allowance = underKeel ?? 0.1 * draught,
        problems: string[] = [];
      legs.forEach((leg, i) => {
        if (leg.depth < draught + allowance)
          problems.push(`leg ${i}: depth ${leg.depth} m under the draught ${draught} m plus ${allowance} m under the keel`);
        if (leg.width < beam) problems.push(`leg ${i}: width ${leg.width} m narrower than the beam ${beam} m`);
      });
      return problems;
    },
    key: () => `sea:${path.key()}:${JSON.stringify(legs)}:${options.lookahead ?? ''}:${options.acceptance ?? ''}`,
  };
}
