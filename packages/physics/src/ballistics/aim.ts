// A firing solution (BREAK-04): the launch velocity that carries a shot of a given muzzle speed to a placed target,
// through the same flight `fly` follows (drag, wind, the Earth's turning and a spinning shot's drift).
//
// The height a shot has where it has gone the target's horizontal distance, h(e), rises with the elevation e to a
// greatest height and falls past it. The greatest is found by golden-section search; the low arc is the root of
// h(e) = target height below it, the high arc the root above it, each by halving. The aim then turns across the
// bearing by the miss to the side, and the elevation is found again, until the side miss is under the tolerance:
// wind, drift and the Coriolis term move a shot only a little sideways, so a few turns do. Ours; it uses no source
// beyond the flight law (flight.ts).
import { atan2, cos, sin } from '@margoengine/math/pinned';
import { ballisticsError } from './errors.js';
import { FLIGHT_WORDS, type FlightModel, stepFlight } from './flight.js';

type Vec3 = readonly [number, number, number];

/** How `aim` searches. */
export interface AimOptions {
  /** `'low'`, the flatter arc (default), or `'high'`, the lobbed one. */
  readonly arc?: 'low' | 'high';
  /** The flight's step, s, 1e-5 to 0.1 (default 1/240). */
  readonly dt?: number;
  /** How close the shot passes the target, m, 1e-4 to 10 (default 0.01). */
  readonly tolerance?: number;
  /** The longest flight followed, s, above 0 and up to 600 (default 300). */
  readonly maxTime?: number;
}

/** A firing solution. */
export interface Aim {
  /** The launch velocity, m/s: pass it to `fly` or `BallisticsSolver.fire`. */
  readonly velocity: [number, number, number];
  /** The elevation above the horizontal, rad. */
  readonly elevation: number;
  /** How far the aim is laid right of the target's bearing, seen from above, rad (wind, drift and the Earth). */
  readonly windage: number;
  /** Time of flight to the target, s. */
  readonly time: number;
  /** How far from the target the shot passes, m (under the tolerance). */
  readonly miss: number;
  /** Runge-Kutta steps taken over every trial flight: the work count. */
  readonly steps: number;
}

const s = new Float64Array(FLIGHT_WORDS),
  last = new Float64Array(FLIGHT_WORDS);
const GOLD = (Math.sqrt(5) - 1) / 2;

/**
 * The launch velocity that carries a shot fired from `from` at `speed` m/s to `target`, on the low or high arc.
 * @throws MargoError (`unsupported`) for a bad speed, place or option, a target straight above or below, or one out
 * of reach (the message names the farthest the shot goes at the target's height).
 */
export function aim(f: FlightModel, from: Vec3, target: Vec3, speed: number, options: AimOptions = {}): Aim {
  const arc = options.arc ?? 'low',
    dt = options.dt ?? 1 / 240,
    tolerance = options.tolerance ?? 0.01,
    maxTime = options.maxTime ?? 300;
  const finite = (v: Vec3): boolean =>
    !!v && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
  if (!finite(from) || !finite(target))
    throw ballisticsError("aim's from or target is not three finite numbers; pass [x, y, z] in metres.");
  if (!(speed > 0 && speed <= 3000)) throw ballisticsError(`aim's speed is ${speed}; pass m/s above 0, up to 3,000.`);
  if (arc !== 'low' && arc !== 'high') throw ballisticsError(`aim's arc is ${arc}; pass 'low' or 'high'.`);
  if (!(dt >= 1e-5 && dt <= 0.1)) throw ballisticsError(`aim's dt is ${dt}; pass seconds from 1e-5 to 0.1.`);
  if (!(tolerance >= 1e-4 && tolerance <= 10))
    throw ballisticsError(`aim's tolerance is ${tolerance}; pass metres from 1e-4 to 10.`);
  if (!(maxTime > 0 && maxTime <= 600))
    throw ballisticsError(`aim's maxTime is ${maxTime}; pass seconds above 0, up to 600.`);
  const tx = target[0] - from[0],
    ty = target[1] - from[1],
    tz = target[2] - from[2],
    distance = Math.sqrt(tx * tx + tz * tz);
  if (!(distance >= 1e-3))
    throw ballisticsError(
      'The target is straight above or below the muzzle; place it at least 1 mm away across the ground.',
    );
  const bearing = atan2(tz, tx);
  let steps = 0,
    side = 0,
    time = 0,
    tried = Number.NaN;
  // The shot's height over the muzzle where it has gone `distance` along the bearing `heading`; `side` and `time` are
  // left at that crossing. A shot that comes down through the target's height short of it is not flown on: it reads
  // the target's height less the distance it fell short by, which is below the target, rises with the elevation the
  // way the true height does, and meets it where the shot just reaches. -Infinity where it never comes down.
  const heightAt = (elevation: number, heading: number, step = dt): number => {
    tried = elevation;
    const ce = cos(elevation),
      ux = ce * cos(heading),
      uz = ce * sin(heading),
      bx = tx / distance,
      bz = tz / distance;
    s.fill(0);
    s.set(from, 0);
    s[3] = speed * ux;
    s[4] = speed * sin(elevation);
    s[5] = speed * uz;
    if (f.spin) s[7] = f.spin.perMetre * speed;
    const limit = Math.ceil(maxTime / step);
    let along = 0;
    for (let n = 0; n < limit; n++) {
      last.set(s);
      steps += stepFlight(f, s, step);
      const ahead = (s[0]! - from[0]) * bx + (s[2]! - from[2]) * bz;
      if (ahead >= distance) {
        // Linear between the two states either side of the crossing: continuous in the elevation, so halving holds.
        const k = (distance - along) / (ahead - along),
          at = (i: number): number => last[i]! + k * (s[i]! - last[i]!);
        side = (at(2) - from[2]) * bx - (at(0) - from[0]) * bz;
        time = at(6);
        return at(1) - from[1];
      }
      along = ahead;
      if (s[4]! < 0 && s[1]! - from[1] < ty) return ty - (distance - ahead);
    }
    return Number.NEGATIVE_INFINITY;
  };
  const LOW = -(Math.PI / 2 - 1e-9),
    HIGH = Math.PI / 2 - 1e-9;
  let heading = bearing,
    elevation = 0,
    rise = 0;
  // The elevation of the greatest height at the target's distance, by golden section, once: laying the aim across
  // by the small side misses barely moves it.
  // The search only brackets the roots, so it flies in steps eight times as long (at most 0.1 s).
  const coarse = Math.min(8 * dt, 0.1);
  // The last elevation the search met whose shot reached the target's distance within maxTime.
  let reached = Number.NaN;
  const probe = (elevation: number): number => {
    const height = heightAt(elevation, heading, coarse);
    if (height !== Number.NEGATIVE_INFINITY) reached = elevation;
    return height;
  };
  let a = LOW,
    b = HIGH,
    c = b - GOLD * (b - a),
    d = a + GOLD * (b - a),
    hc = probe(c),
    hd = probe(d);
  while (b - a > 1e-6) {
    if (hc >= hd) {
      b = d;
      d = c;
      hd = hc;
      c = b - GOLD * (b - a);
      hc = probe(c);
    } else {
      a = c;
      c = d;
      hc = hd;
      d = a + GOLD * (b - a);
      hd = probe(d);
    }
  }
  let top = (a + b) / 2,
    most = heightAt(top, heading);
  // A short maxTime puts the greatest height on the edge of the shots that reach the distance in time (steeper ones
  // are still short of it when time runs out): step back to that edge from the reaching side, by halving.
  if (most === Number.NEGATIVE_INFINITY && Number.isFinite(reached)) {
    let lo = reached,
      hi = top,
      at = heightAt(lo, heading);
    if (at !== Number.NEGATIVE_INFINITY) {
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2,
          m = heightAt(mid, heading);
        if (m === Number.NEGATIVE_INFINITY) hi = mid;
        else {
          lo = mid;
          at = m;
        }
      }
      top = lo;
      most = at;
    }
  }
  if (!(most >= ty)) throw ballisticsError(outOfReach(distance, ty, most));
  for (let turn = 0; turn < 16; turn++) {
    // The root of h(e) = ty on the chosen side of the top: false position with the Illinois halving of a stale end,
    // and plain halving while an end never reaches the target's distance.
    let lo = arc === 'low' ? LOW : top,
      hi = arc === 'low' ? top : HIGH,
      flo = heightAt(lo, heading) - ty,
      fhi = heightAt(hi, heading) - ty,
      kept = 0;
    elevation = arc === 'low' ? hi : lo;
    rise = arc === 'low' ? fhi : flo;
    for (let i = 0; i < 100 && hi - lo > 1e-12 && !(Math.abs(rise) < tolerance / 10); i++) {
      const mid = Number.isFinite(flo) && Number.isFinite(fhi) ? (lo * fhi - hi * flo) / (fhi - flo) : (lo + hi) / 2;
      const fm = heightAt(mid, heading) - ty;
      elevation = mid;
      rise = fm;
      // Same sign as the low end (below the target on the low arc's rising side): the root is above mid.
      if (fm < 0 === flo < 0) {
        lo = mid;
        flo = fm;
        if (kept === 1) fhi /= 2;
        kept = 1;
      } else {
        hi = mid;
        fhi = fm;
        if (kept === -1) flo /= 2;
        kept = -1;
      }
    }
    // side and time are the last trial's: make it the chosen elevation's.
    if (tried !== elevation) rise = heightAt(elevation, heading) - ty;
    if (Math.abs(side) < tolerance && Math.abs(rise) < tolerance) break;
    // Lay the aim across by the side miss, seen from the muzzle.
    heading -= atan2(side, distance);
  }
  const miss = Math.sqrt(rise * rise + side * side);
  if (!(miss < tolerance))
    throw ballisticsError(
      `aim could not bring the shot within ${tolerance} m of the target (it passes ${miss} m off); pass a larger tolerance or a smaller dt.`,
      'state',
    );
  const ce = cos(elevation);
  let windage = heading - bearing;
  if (windage > Math.PI) windage -= 2 * Math.PI;
  if (windage < -Math.PI) windage += 2 * Math.PI;
  return {
    velocity: [speed * ce * cos(heading), speed * sin(elevation), speed * ce * sin(heading)],
    elevation,
    windage,
    time,
    miss,
    steps,
  };
}

function outOfReach(distance: number, ty: number, most: number): string {
  const at = Number.isFinite(most)
    ? `the farthest it goes at the target's height is ${(distance + most - ty).toFixed(1)} m`
    : 'it never comes down in time';
  return `The target ${distance.toFixed(1)} m away and ${ty.toFixed(1)} m up is out of reach at this speed: ${at}; pass a faster shot or a nearer target.`;
}

/** How `rangeCard` zeroes the sight and reads the flight. */
export interface RangeCardOptions {
  /** The sight's height over the bore, m, 0 to 0.5 (default 0.038, a scope's 1.5 in.). */
  readonly sightHeight?: number;
  /** The zero: the range along the line of sight where the shot crosses it, m, 1 to 5,000 (default 100). */
  readonly zero?: number;
  /** The look angle, the line of sight above the horizontal, rad, -1.2 to 1.2 (uphill positive; default 0). */
  readonly look?: number;
  /**
   * The flight the sight was zeroed in (default the card's own): pass the zeroing day's air (calm, standard) to read a
   * card for today's wind and weather off a sight zeroed then, as a calculator does.
   */
  readonly zeroModel?: FlightModel;
  /** The flight's step, s, 1e-5 to 0.1 (default 1/240). */
  readonly dt?: number;
  /** The longest flight followed, s, above 0 and up to 600 (default 300). */
  readonly maxTime?: number;
}

/** One row of a range card. */
export interface RangeRow {
  /** Range along the line of sight, m. */
  readonly range: number;
  /** Height over the line of sight, m (negative below it: the drop to hold or dial over). */
  readonly drop: number;
  /** Distance right of the plane of the line of sight, m (wind, spin drift and the Earth's turning). */
  readonly windage: number;
  /** The drop as an angle from the sight, rad (a correction up is minus it; 1 mil is 0.001, 1 MOA 2.909e-4). */
  readonly dropAngle: number;
  /** The windage as an angle from the sight, rad (right positive). */
  readonly windageAngle: number;
  /** The shot's speed over the ground, m/s. */
  readonly speed: number;
  /** Time of flight, s. */
  readonly time: number;
}

/** A range card: the bore's elevation the zero sets, and the shot at each range. */
export interface RangeCard {
  /** The bore's elevation above the line of sight, rad. */
  readonly elevation: number;
  readonly rows: RangeRow[];
  /** Runge-Kutta steps taken, the zeroing's included: the work count. */
  readonly steps: number;
}

const card = new Float64Array(FLIGHT_WORDS),
  before = new Float64Array(FLIGHT_WORDS);

/**
 * A range card, as a ballistic calculator prints one: the bore is zeroed so the shot crosses the line of sight at
 * `zero` (with `aim`, in `options.zeroModel`), then the shot is flown in `f` at `speed` m/s, and its drop and windage
 * from the line of sight, speed and time are read where it passes each range (m along the line of sight, rising). The
 * line of sight runs along the world's +x, tilted up by the look angle, +z to its right; a row between two steps is
 * read on the straight line between them, as `aim` reads its target.
 * @throws MargoError (`unsupported`) for a bad speed, range or option, or a range the shot does not reach in
 * `maxTime` (the message names the farthest it read).
 */
export function rangeCard(
  f: FlightModel,
  speed: number,
  ranges: readonly number[],
  options: RangeCardOptions = {},
): RangeCard {
  const h = options.sightHeight ?? 0.038,
    zero = options.zero ?? 100,
    look = options.look ?? 0,
    dt = options.dt ?? 1 / 240,
    maxTime = options.maxTime ?? 300;
  if (!(h >= 0 && h <= 0.5)) throw ballisticsError(`rangeCard's sightHeight is ${h}; pass metres from 0 to 0.5.`);
  if (!(zero >= 1 && zero <= 5000)) throw ballisticsError(`rangeCard's zero is ${zero}; pass metres from 1 to 5,000.`);
  if (!(Math.abs(look) <= 1.2)) throw ballisticsError(`rangeCard's look is ${look}; pass radians from -1.2 to 1.2.`);
  if (!(Array.isArray(ranges) && ranges.length >= 1 && ranges.length <= 1000))
    throw ballisticsError("rangeCard's ranges are not a list of 1 to 1,000 distances; pass metres, rising.");
  for (let i = 0; i < ranges.length; i++)
    if (!(ranges[i]! > 0 && ranges[i]! <= 1e5 && (i === 0 || ranges[i]! > ranges[i - 1]!)))
      throw ballisticsError(
        `rangeCard's range ${ranges[i]} is not above 0, up to 100,000 m and past the one before; pass them rising.`,
      );
  const cl = cos(look),
    sl = sin(look);
  const zeroed = aim(options.zeroModel ?? f, [0, 0, 0], [zero * cl, h + zero * sl, 0], speed, {
    dt,
    maxTime,
    tolerance: 1e-4,
  });
  card.fill(0);
  card.set(zeroed.velocity, 3);
  if (f.spin) card[7] = f.spin.perMetre * speed;
  // Along and across the line of sight, from the sight.
  const along = (s: Float64Array): number => s[0]! * cl + (s[1]! - h) * sl;
  const over = (s: Float64Array): number => (s[1]! - h) * cl - s[0]! * sl;
  const rows: RangeRow[] = [];
  let steps = zeroed.steps;
  const limit = Math.ceil(maxTime / dt);
  for (let n = 0; n < limit && rows.length < ranges.length; n++) {
    before.set(card);
    steps += stepFlight(f, card, dt);
    const a0 = along(before),
      a1 = along(card);
    while (rows.length < ranges.length && a1 >= ranges[rows.length]!) {
      const range = ranges[rows.length]!;
      const k = a1 > a0 ? (range - a0) / (a1 - a0) : 1,
        at = (i: number): number => before[i]! + k * (card[i]! - before[i]!);
      const drop = over(before) + k * (over(card) - over(before)),
        windage = at(2),
        vx = at(3),
        vy = at(4),
        vz = at(5);
      rows.push({
        range,
        drop,
        windage,
        dropAngle: atan2(drop, range),
        windageAngle: atan2(windage, range),
        speed: Math.sqrt(vx * vx + vy * vy + vz * vz),
        time: at(6),
      });
    }
  }
  if (rows.length < ranges.length)
    throw ballisticsError(
      `The shot does not reach ${ranges[rows.length]} m along the line of sight in ${maxTime} s (it reads ${rows.length} of ${ranges.length} ranges); pass nearer ranges or a longer maxTime.`,
    );
  return {
    elevation: atan2(zeroed.velocity[1], Math.sqrt(zeroed.velocity[0] ** 2 + zeroed.velocity[2] ** 2)) - look,
    rows,
    steps,
  };
}
