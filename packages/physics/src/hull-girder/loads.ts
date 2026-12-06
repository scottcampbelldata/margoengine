// Hull-girder loads (Fitzgerald structure plan S3): the shear force and bending moment along a hull, from every load
// on it, at stations along its length (the body's x). The hull is cut into stations by planes x = edges[k]; every load,
// whatever makes it, is added to the station it acts in as a force and its moment about the body's origin (body axes,
// y up, z across). The section's load at an edge is then the resultant of everything on the part of the hull with smaller
// x, about a point on that edge: its six words N, Vy, Vz (force) and T, My, Mz (moment) are the internal forces that
// part's steel carries across the cut. With y up, Mz is the vertical bending moment, hogging positive; My the horizontal
// bending moment; T the torsion; Vy the vertical shear (the net upward load on the smaller-x part). The beam statement is
// the classical one of a ship's longitudinal strength: q(x) the net upward load a metre, dV/dx = q and, with hogging
// positive, dM/dx = -V (Hughes and Paik, *Ship Structural Analysis and Design*, SNAME 2010, ISBN 978-0-939773-78-3,
// https://sname.org/ship-structural-analysis-and-design, its hull girder response chapter; Jensen, *Load and Global
// Response of Ships*, Elsevier Ocean Engineering 4, 2001, https://shop.elsevier.com/books/load-and-global-response-of-ships/jensen/978-0-08-043953-2,
// its hull girder response chapter), here summed from the loads themselves, station by station, in f64 and a fixed order,
// so a station's sum is the hull's total wrench and, for a hull in balance (still or moving, with its inertia added),
// N, V and M close to zero at the far end.
//
// The loads (each one an `add...` function, called once a step for the ones in play):
// - weight and inertia of the steel, outfit and cargo (`addWeight`): mass items spread evenly over x ranges or put at
//   points, each station's share at its own centre, under gravity less the body's acceleration at that point
//   (d'Alembert: f = m (g - a0 - alpha x r - omega x (omega x r))), a line item's own rotary inertia included;
// - the sea (`addSea`): the water's pressure integrated over each station's strip of the hull's wetted surface by the
//   seakeeping entry's own `wettedLoads` (nonlinear Froude-Krylov over the instantaneous wetted surface, the waves' own
//   pressure: Faltinsen, *Sea Loads on Ships and Offshore Structures*, Cambridge 1990, ch. 3 and, for slamming, ch. 9,
//   https://assets.cambridge.org/97805214/58702/description/9780521458702_description.htm);
// - flood water (`addFloodWater`): each compartment's water at its level, found from its volume (`volumeBelow`), cut by
//   the station planes, at each slab's centroid;
// - deck water (`addDeckWater`): the green-water grid's depth over each deck cell (`HullDeckSurface`);
// - slamming (`addSlamming`): the HullSolver's own von Karman and Wagner momentum force, (dm/dh) V^2 over each slam
//   station's width, from the same tables (`slamStations`, `slamSlope`), spread over the bays it covers;
// - point loads (`addPointLoad`): grounding, soil and other contact forces at their points.

import {
  GRAVITY,
  type HullMesh,
  type HullPose,
  type Quat,
  type SeaQuery,
  type Vec3,
  type WettedDrag,
  type WettedLoads,
  wettedLoadsMany,
} from '../seakeeping/wetted.js';
import { volumeBelow } from '../seakeeping/flooding.js';
import { type SlamStation, slamSlope } from '../seakeeping/slamming.js';
import { heaveAddedMassInfinite, hullSections, lewisForm, swayAddedMassRigidLid } from '../seakeeping/strips.js';

/** f64 words of a section's load at an edge: N, Vy, Vz, T, My, Mz. */
export const SECTION_WORDS = 6;

/** The body's motion, all in body axes: the acceleration of its origin (inertial, m/s^2), its spin and its spin's rate. */
export interface BodyMotion {
  readonly acceleration: Vec3;
  readonly angularVelocity: Vec3;
  readonly angularAcceleration: Vec3;
}

/** The frame the masses are weighed in: gravity in body axes (`bodyGravity`) and, for a moving hull, its motion. */
export interface LoadFrame {
  readonly gravity: Vec3;
  readonly motion?: BodyMotion;
}

/** A mass spread evenly over x from `from` to `to` (equal for a point mass), at height `y` and across `z` (body frame). */
export interface WeightItem {
  /** kg. */
  readonly mass: number;
  readonly from: number;
  readonly to: number;
  /** Default 0. */
  readonly y?: number;
  /** Default 0. */
  readonly z?: number;
}

/** A deck's green water: the grid of `deckOf` and the depth over each cell (`HullSolver.deckSurface`). */
export interface DeckWater {
  readonly nx: number;
  readonly nz: number;
  readonly x0: number;
  readonly z0: number;
  readonly dx: number;
  readonly dz: number;
  readonly height: ArrayLike<number>;
  readonly depth: ArrayLike<number>;
}

/** A compartment for `addFloodWater`: its closed mesh (body frame, wound outward) and the share of it water can fill. */
export interface FloodSpace {
  readonly mesh: HullMesh;
  /** Default 0.95, as `Compartment.permeability`. */
  readonly permeability?: number;
}

function rotate(q: Quat, v: Vec3): [number, number, number] {
  const [x, y, z, w] = q,
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

function unrotate(q: Quat, v: Vec3): [number, number, number] {
  return rotate([-q[0], -q[1], -q[2], q[3]], v);
}

/** Gravity (`g` down the world's y) in the axes of a body turned by `rotation`. */
export function bodyGravity(rotation: Quat, g = GRAVITY): [number, number, number] {
  return unrotate(rotation, [0, -g, 0]);
}

/** `count` equal stations from `from` to `to`: their `count + 1` edges. */
export function stationEdges(from: number, to: number, count: number): Float64Array {
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError(`Station count ${count} is not a whole number of 1 or more.`);
  if (!(Number.isFinite(from) && Number.isFinite(to) && to > from))
    throw new RangeError(`Stations from ${from} to ${to} are not a finite range with to above from.`);
  const edges = new Float64Array(count + 1);
  for (let k = 0; k <= count; k++) edges[k] = from + ((to - from) * k) / count;
  edges[count] = to;
  return edges;
}

/**
 * The loads on a hull's stations over one step. Bucket 0 holds what acts forward of the first edge (x < edges[0]),
 * bucket k + 1 station k (edges[k] to edges[k + 1]) and the last bucket what acts past the last edge, so every load on
 * the hull is kept: with edges spanning the hull the first and last buckets are empty.
 */
export class StationLoads {
  readonly edges: Float64Array;
  /** Force on each bucket, N, body axes (3 words a bucket). */
  readonly force: Float64Array;
  /** Moment of each bucket's loads about the body's origin, N m, body axes. */
  readonly torque: Float64Array;
  /** Mass weighed in each bucket this step, kg. */
  readonly mass: Float64Array;

  constructor(edges: ArrayLike<number>) {
    if (edges.length < 2) throw new RangeError('Stations need 2 or more edges.');
    for (let k = 0; k < edges.length; k++) {
      if (!Number.isFinite(edges[k]!)) throw new RangeError(`Station edge ${k} is not finite.`);
      if (k > 0 && !(edges[k]! > edges[k - 1]!))
        throw new RangeError(`Station edges must rise: edge ${k} is not above edge ${k - 1}.`);
    }
    this.edges = Float64Array.from(edges);
    const buckets = edges.length + 1;
    this.force = new Float64Array(3 * buckets);
    this.torque = new Float64Array(3 * buckets);
    this.mass = new Float64Array(buckets);
  }

  /** Stations between the edges. */
  get stations(): number {
    return this.edges.length - 1;
  }

  /** Clears every load, for the next step. */
  clear(): void {
    this.force.fill(0);
    this.torque.fill(0);
    this.mass.fill(0);
  }

  /** The bucket a point at `x` falls in (an edge belongs to the station after it). */
  bucket(x: number): number {
    const e = this.edges;
    if (x < e[0]!) return 0;
    if (x >= e[e.length - 1]!) return e.length;
    let lo = 0,
      hi = e.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (e[mid]! <= x) lo = mid;
      else hi = mid;
    }
    return lo + 1;
  }

  /** Adds a force `f` acting at `r` (body frame) to bucket `b`. */
  addAt(b: number, r: Vec3, f: Vec3): void {
    const F = this.force,
      T = this.torque;
    F[3 * b]! += f[0];
    F[3 * b + 1]! += f[1];
    F[3 * b + 2]! += f[2];
    T[3 * b]! += r[1] * f[2] - r[2] * f[1];
    T[3 * b + 1]! += r[2] * f[0] - r[0] * f[2];
    T[3 * b + 2]! += r[0] * f[1] - r[1] * f[0];
  }

  /** Adds a pure moment `m` (body axes) to bucket `b`. */
  addMoment(b: number, m: Vec3): void {
    this.torque[3 * b]! += m[0];
    this.torque[3 * b + 1]! += m[1];
    this.torque[3 * b + 2]! += m[2];
  }

  /**
   * Weighs a mass `m` at `r` in bucket `b` under `frame`: m (g - a(r)). `length` is the extent along x of a mass spread
   * evenly on a line through r, whose rotary inertia m length^2 / 12 about y and z takes -(I alpha + omega x I omega).
   */
  addMass(b: number, m: number, r: Vec3, frame: LoadFrame, length = 0): void {
    if (!(m > 0)) return;
    this.mass[b]! += m;
    const g = frame.gravity,
      motion = frame.motion;
    if (!motion) {
      this.addAt(b, r, [m * g[0], m * g[1], m * g[2]]);
      return;
    }
    const a = motion.acceleration,
      w = motion.angularVelocity,
      al = motion.angularAcceleration,
      // alpha x r and omega x (omega x r).
      ar = [al[1] * r[2] - al[2] * r[1], al[2] * r[0] - al[0] * r[2], al[0] * r[1] - al[1] * r[0]],
      wr = [w[1] * r[2] - w[2] * r[1], w[2] * r[0] - w[0] * r[2], w[0] * r[1] - w[1] * r[0]],
      wwr = [w[1] * wr[2]! - w[2] * wr[1]!, w[2] * wr[0]! - w[0] * wr[2]!, w[0] * wr[1]! - w[1] * wr[0]!];
    this.addAt(b, r, [
      m * (g[0] - a[0] - ar[0]! - wwr[0]!),
      m * (g[1] - a[1] - ar[1]! - wwr[1]!),
      m * (g[2] - a[2] - ar[2]! - wwr[2]!),
    ]);
    if (length > 0) {
      // I = diag(0, J, J) about the line's centre; -(I alpha + omega x (I omega)).
      const J = (m * length * length) / 12,
        Iw = [0, J * w[1], J * w[2]];
      this.addMoment(b, [
        -(0 + w[1] * Iw[2]! - w[2] * Iw[1]!),
        -(J * al[1] + w[2] * Iw[0]! - w[0] * Iw[2]!),
        -(J * al[2] + w[0] * Iw[1]! - w[1] * Iw[0]!),
      ]);
    }
  }

  /**
   * Spreads a mass `m` evenly over x from `from` to `to` at height y and across z, each bucket its overlap's share at
   * the overlap's middle (a point mass when from equals to).
   */
  addLine(m: number, from: number, to: number, y: number, z: number, frame: LoadFrame): void {
    if (!(m > 0)) return;
    if (!(to >= from)) throw new RangeError(`A weight from x ${from} to ${to} must have to at or above from.`);
    if (to === from) {
      this.addMass(this.bucket(from), m, [from, y, z], frame);
      return;
    }
    const e = this.edges,
      first = this.bucket(from),
      last = this.bucket(to);
    for (let b = first; b <= last; b++) {
      const lo = Math.max(from, b === 0 ? -Infinity : e[b - 1]!),
        hi = Math.min(to, b === e.length ? Infinity : e[b]!);
      if (!(hi > lo)) continue;
      this.addMass(b, (m * (hi - lo)) / (to - from), [(lo + hi) / 2, y, z], frame, hi - lo);
    }
  }
}

/** Adds the weight and inertia of `items` (steel, outfit, machinery, cargo, fuel: the hull's weight curve). */
export function addWeight(loads: StationLoads, items: readonly WeightItem[], frame: LoadFrame): void {
  for (const item of items) {
    if (!(item.mass >= 0) || !Number.isFinite(item.mass))
      throw new RangeError(`A weight item's mass ${item.mass} is not a finite 0 or more.`);
    loads.addLine(item.mass, item.from, item.to, item.y ?? 0, item.z ?? 0, frame);
  }
}

/** Adds a force (body axes) at a point (body frame): grounding, soil or any other contact. */
export function addPointLoad(loads: StationLoads, point: Vec3, force: Vec3): void {
  loads.addAt(loads.bucket(point[0]), point, force);
}

// Sutherland-Hodgman against x <= e (keep = -1) or x >= e (keep = 1), on a flat list of points.
function clipX(poly: readonly number[], e: number, keep: 1 | -1): number[] {
  const out: number[] = [],
    n = poly.length / 3;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n,
      da = keep * (poly[3 * i]! - e),
      db = keep * (poly[3 * j]! - e);
    if (da >= 0) out.push(poly[3 * i]!, poly[3 * i + 1]!, poly[3 * i + 2]!);
    if (da >= 0 !== db >= 0) {
      const f = da / (da - db);
      out.push(
        poly[3 * i]! + f * (poly[3 * j]! - poly[3 * i]!),
        poly[3 * i + 1]! + f * (poly[3 * j + 1]! - poly[3 * i + 1]!),
        poly[3 * i + 2]! + f * (poly[3 * j + 2]! - poly[3 * i + 2]!),
      );
    }
  }
  return out;
}

/**
 * A closed hull mesh (body frame) cut into the strips of `loads`'s buckets by the station planes, for `addSea`: each
 * triangle clipped, its pieces fanned back to triangles with their winding. Build once; the hull's shape does not move.
 */
export function hullStrips(mesh: HullMesh, edges: ArrayLike<number>): HullMesh[] {
  const loads = new StationLoads(edges),
    e = loads.edges,
    buckets = e.length + 1,
    verts: number[][] = Array.from({ length: buckets }, () => []),
    v = mesh.vertices,
    idx = mesh.indices;
  const emit = (b: number, poly: readonly number[]): void => {
    const out = verts[b]!;
    for (let i = 3; i + 5 < poly.length; i += 3)
      out.push(
        poly[0]!,
        poly[1]!,
        poly[2]!,
        poly[i]!,
        poly[i + 1]!,
        poly[i + 2]!,
        poly[i + 3]!,
        poly[i + 4]!,
        poly[i + 5]!,
      );
  };
  for (let k = 0; k + 2 < idx.length; k += 3) {
    let rest: number[] = [];
    let lo = Infinity,
      hi = -Infinity;
    for (let c = 0; c < 3; c++) {
      const a = 3 * idx[k + c]!;
      rest.push(v[a]!, v[a + 1]!, v[a + 2]!);
      lo = Math.min(lo, v[a]!);
      hi = Math.max(hi, v[a]!);
    }
    let b = loads.bucket(lo);
    while (b < e.length && e[b]! < hi) {
      const below = clipX(rest, e[b]!, -1);
      if (below.length >= 9) emit(b, below);
      rest = clipX(rest, e[b]!, 1);
      b++;
      if (rest.length < 9) break;
    }
    if (rest.length >= 9) emit(b, rest);
  }
  return verts.map((list) => ({
    vertices: Float64Array.from(list),
    indices: Uint32Array.from({ length: list.length / 3 }, (_, i) => i),
  }));
}

/**
 * The sea's surface heights at one time, each place asked once (KB-PHYS-ADDSEACOST1). The strips repeat the hull's
 * vertices (every strip triangle carries its own corners, and a station plane's cut points belong to the strips on both
 * sides of it) and two triangles sharing a waterline-cut edge make the same secant steps along it, so `wettedLoads` over
 * the strips asked the sea about 5.7 times for each distinct place. The table keys a place by the bits of its x and z, so
 * a repeat gets the very number the sea gave the first time and the loads keep their bits. Open addressing with linear
 * probing; a generation stamp empties it between calls without clearing.
 */
class SurfaceHeights {
  // Four 32-bit words a slot: the bits of x, then of z.
  private keys = new Uint32Array(0);
  private values = new Float64Array(0);
  private stamps = new Uint32Array(0);
  private mask = -1;
  private generation = 0;
  private filled = 0;
  private readonly pair = new Float64Array(2);
  private readonly bits = new Uint32Array(this.pair.buffer);
  private asked = new Float64Array(0);
  private answers = new Float64Array(0);

  /** Empties the table for a new time, with room for about `places` places before it grows. */
  start(places: number): void {
    if (4 * places > 3 * (this.mask + 1)) this.allocate(places);
    this.generation = (this.generation + 1) >>> 0;
    if (this.generation === 0) {
      this.stamps.fill(0);
      this.generation = 1;
    }
    this.filled = 0;
  }

  private allocate(places: number): void {
    let size = 1024;
    while (3 * size < 4 * places) size *= 2;
    this.keys = new Uint32Array(4 * size);
    this.values = new Float64Array(size);
    this.stamps = new Uint32Array(size);
    this.mask = size - 1;
    this.generation = 1;
    this.filled = 0;
  }

  // The first slot to probe for the place whose bits are in `bits`.
  private home(): number {
    const w = this.bits,
      h = Math.imul(
        w[0]! ^ Math.imul(w[1]!, 0x9e3779b1) ^ Math.imul(w[2]!, 0x85ebca77) ^ Math.imul(w[3]!, 0xc2b2ae3d),
        0x27d4eb2f,
      );
    return (h ^ (h >>> 15)) & this.mask;
  }

  // Writes the place in `bits` with height `h` into the free slot it probes to (the place is not in the table).
  private insert(h: number): void {
    const w = this.bits;
    let slot = this.home();
    while (this.stamps[slot] === this.generation) slot = (slot + 1) & this.mask;
    const k = 4 * slot;
    this.keys[k] = w[0]!;
    this.keys[k + 1] = w[1]!;
    this.keys[k + 2] = w[2]!;
    this.keys[k + 3] = w[3]!;
    this.stamps[slot] = this.generation;
    this.values[slot] = h;
    this.filled++;
  }

  /** The surface's height over (x, z) at `t`: the stored one when this place was asked before, else `sea`'s. */
  height(sea: SeaQuery, x: number, z: number, t: number): number {
    const p = this.pair,
      w = this.bits;
    p[0] = x;
    p[1] = z;
    const keys = this.keys,
      now = this.generation;
    for (let slot = this.home(); this.stamps[slot] === now; slot = (slot + 1) & this.mask) {
      const k = 4 * slot;
      if (keys[k] === w[0] && keys[k + 1] === w[1] && keys[k + 2] === w[2] && keys[k + 3] === w[3])
        return this.values[slot]!;
    }
    const h = sea.elevation(x, z, t);
    if (4 * (this.filled + 1) > 3 * (this.mask + 1)) this.grow();
    // A grow reuses `pair` for the places it moves: put this one back before inserting it.
    p[0] = x;
    p[1] = z;
    this.insert(h);
    return h;
  }

  /**
   * The surface's heights at `count` places (x, z pairs) at `t` into `out`: the stored ones where a place was asked
   * before, the rest from `sea` in one batch (its `elevations` where it has one), each new place asked once.
   */
  heights(sea: SeaQuery, places: Float64Array, count: number, t: number, out: Float64Array): void {
    if (2 * count > this.asked.length) this.asked = new Float64Array(2 * Math.max(count, this.asked.length));
    const asked = this.asked;
    let fresh = 0;
    for (let i = 0; i < count; i++) {
      const x = places[2 * i]!,
        z = places[2 * i + 1]!,
        slot = this.find(x, z);
      if (slot >= 0) {
        out[i] = this.values[slot]!;
        continue;
      }
      // A new place: held with NaN until the batch answers it, so a repeat in this batch is not asked again.
      if (4 * (this.filled + 1) > 3 * (this.mask + 1)) this.grow();
      this.pair[0] = x;
      this.pair[1] = z;
      this.insert(NaN);
      asked[2 * fresh] = x;
      asked[2 * fresh + 1] = z;
      fresh++;
      out[i] = NaN;
    }
    if (fresh === 0) return;
    if (fresh > this.answers.length) this.answers = new Float64Array(Math.max(fresh, 2 * this.answers.length));
    const answers = this.answers;
    if (sea.elevations) sea.elevations(asked, fresh, t, answers);
    else for (let j = 0; j < fresh; j++) answers[j] = sea.elevation(asked[2 * j]!, asked[2 * j + 1]!, t);
    for (let j = 0; j < fresh; j++) this.values[this.find(asked[2 * j]!, asked[2 * j + 1]!)] = answers[j]!;
    for (let i = 0; i < count; i++)
      if (Number.isNaN(out[i])) out[i] = this.values[this.find(places[2 * i]!, places[2 * i + 1]!)]!;
  }

  // The slot holding place (x, z), or -1.
  private find(x: number, z: number): number {
    const p = this.pair,
      w = this.bits,
      keys = this.keys,
      now = this.generation;
    p[0] = x;
    p[1] = z;
    for (let slot = this.home(); this.stamps[slot] === now; slot = (slot + 1) & this.mask) {
      const k = 4 * slot;
      if (keys[k] === w[0] && keys[k + 1] === w[1] && keys[k + 2] === w[2] && keys[k + 3] === w[3]) return slot;
    }
    return -1;
  }

  // Moves every stored place into a table twice the size.
  private grow(): void {
    const { keys, values, stamps, generation } = this,
      size = this.mask + 1,
      w = this.bits;
    this.allocate(2 * size);
    for (let s = 0; s < size; s++) {
      if (stamps[s] !== generation) continue;
      w[0] = keys[4 * s]!;
      w[1] = keys[4 * s + 1]!;
      w[2] = keys[4 * s + 2]!;
      w[3] = keys[4 * s + 3]!;
      this.insert(values[s]!);
    }
  }
}

// Each StationLoads keeps its own height table, reused step after step.
const heightTables = new WeakMap<StationLoads, SurfaceHeights>();

/**
 * Adds the sea's load on each strip (`hullStrips`) of a hull at `pose` in `sea` at time `t`, by `wettedLoads` (with its
 * form `drag` when given), turned into body axes about the body's origin. The sea's height is asked once for each
 * distinct place in the call (the strips share their cut points and waterline edges), so `sea.elevation` must be a
 * function of the place and the time alone, as every sea in the engine is.
 */
export function addSea(
  loads: StationLoads,
  strips: readonly HullMesh[],
  pose: HullPose,
  sea: SeaQuery,
  t: number,
  drag?: WettedDrag,
): void {
  if (strips.length !== loads.edges.length + 1)
    throw new RangeError(
      `${strips.length} strips do not match ${loads.edges.length + 1} station buckets. Build them with hullStrips on the same edges.`,
    );
  let heights = heightTables.get(loads);
  if (!heights) heightTables.set(loads, (heights = new SurfaceHeights()));
  let corners = 0;
  for (const strip of strips) corners += strip.vertices.length / 3;
  heights.start(corners);
  const table = heights,
    density = sea.density,
    remembered: SeaQuery = sea.pressure
      ? {
          density,
          elevation: (x, z, time) => table.height(sea, x, z, time),
          elevations: (places, count, time, into) => table.heights(sea, places, count, time, into),
          pressure: (x, y, z, time) => sea.pressure!(x, y, z, time),
          pressures: sea.pressures && ((points, count, time, into) => sea.pressures!(points, count, time, into)),
        }
      : {
          density,
          elevation: (x, z, time) => table.height(sea, x, z, time),
          elevations: (places, count, time, into) => table.heights(sea, places, count, time, into),
        };
  // Every strip's pieces at once, so the sea answers all their quadrature points in one batch (`wettedLoadsMany`): the
  // same bits as one `wettedLoads` a strip.
  const meshes: HullMesh[] = [],
    buckets: number[] = [];
  strips.forEach((strip, b) => {
    if (strip.indices.length === 0) return;
    meshes.push(strip);
    buckets.push(b);
  });
  const outs = meshes.map((): WettedLoads => ({ force: [0, 0, 0], torque: [0, 0, 0], area: 0 }));
  wettedLoadsMany(meshes, pose, remembered, t, pose.position, outs, drag);
  outs.forEach((out, s) => {
    const b = buckets[s]!,
      f = unrotate(pose.rotation, out.force),
      m = unrotate(pose.rotation, out.torque);
    for (let i = 0; i < 3; i++) {
      loads.force[3 * b + i]! += f[i]!;
      loads.torque[3 * b + i]! += m[i]!;
    }
  });
}

// The volume of a closed mesh where x <= b and u . p <= s, and its first moment: tetrahedra from an apex on both planes,
// so neither cap adds anything. Planes closer than 1e-6 rad to parallel are taken as parallel (one plane, or a slab).
function cutVolume(mesh: HullMesh, b: number, u: Vec3, s: number, moment: [number, number, number]): number {
  const perp = u[1] * u[1] + u[2] * u[2];
  if (perp < 1e-12) {
    // u along +-x: x <= b and u_x x <= s.
    if (u[0] > 0) return halfVolume(mesh, Math.min(b, s / u[0]), moment);
    const from = s / u[0];
    if (!(from < b)) {
      moment[0] = moment[1] = moment[2] = 0;
      return 0;
    }
    const m0: [number, number, number] = [0, 0, 0],
      v1 = halfVolume(mesh, b, moment),
      v0 = halfVolume(mesh, from, m0);
    moment[0] -= m0[0];
    moment[1] -= m0[1];
    moment[2] -= m0[2];
    return v1 - v0;
  }
  const k = (s - u[0] * b) / perp,
    apex: Vec3 = [b, k * u[1], k * u[2]];
  return clippedVolume(mesh, apex, (p) => [p[0] - b, u[0] * p[0] + u[1] * p[1] + u[2] * p[2] - s], moment);
}

function halfVolume(mesh: HullMesh, b: number, moment: [number, number, number]): number {
  return clippedVolume(mesh, [b, 0, 0], (p) => [p[0] - b], moment);
}

// Clip each triangle to where every plane function is <= 0, then sum signed tetrahedra to `apex`.
function clippedVolume(
  mesh: HullMesh,
  apex: Vec3,
  planes: (p: readonly number[]) => number[],
  moment: [number, number, number],
): number {
  const v = mesh.vertices,
    idx = mesh.indices;
  let volume = 0,
    mx = 0,
    my = 0,
    mz = 0;
  for (let k = 0; k + 2 < idx.length; k += 3) {
    let poly: number[] = [];
    for (let c = 0; c < 3; c++) {
      const a = 3 * idx[k + c]!;
      poly.push(v[a]!, v[a + 1]!, v[a + 2]!);
    }
    const count = planes([poly[0]!, poly[1]!, poly[2]!]).length;
    for (let q = 0; q < count && poly.length >= 9; q++) {
      const out: number[] = [],
        n = poly.length / 3;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n,
          pa = [poly[3 * i]!, poly[3 * i + 1]!, poly[3 * i + 2]!],
          pb = [poly[3 * j]!, poly[3 * j + 1]!, poly[3 * j + 2]!],
          da = planes(pa)[q]!,
          db = planes(pb)[q]!;
        if (da <= 0) out.push(pa[0]!, pa[1]!, pa[2]!);
        if (da <= 0 !== db <= 0) {
          const f = da / (da - db);
          out.push(pa[0]! + f * (pb[0]! - pa[0]!), pa[1]! + f * (pb[1]! - pa[1]!), pa[2]! + f * (pb[2]! - pa[2]!));
        }
      }
      poly = out;
    }
    for (let i = 3; i + 5 < poly.length; i += 3) {
      const ax = poly[0]! - apex[0],
        ay = poly[1]! - apex[1],
        az = poly[2]! - apex[2],
        bx = poly[i]! - apex[0],
        by = poly[i + 1]! - apex[1],
        bz = poly[i + 2]! - apex[2],
        cx = poly[i + 3]! - apex[0],
        cy = poly[i + 4]! - apex[1],
        cz = poly[i + 5]! - apex[2],
        w = (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
      volume += w;
      mx += (w * (ax + bx + cx)) / 4;
      my += (w * (ay + by + cy)) / 4;
      mz += (w * (az + bz + cz)) / 4;
    }
  }
  moment[0] = mx + volume * apex[0];
  moment[1] = my + volume * apex[1];
  moment[2] = mz + volume * apex[2];
  return volume;
}

/**
 * The level `s` (along `up`, body frame) at which the water `water` (m^3) stands in a compartment whose free share is
 * `permeability`: permeability x volumeBelow(mesh, up, s) = water, by bisection to the last bit (the volume rises with
 * the level). A full compartment returns its top.
 */
export function floodLevel(mesh: HullMesh, up: Vec3, water: number, permeability = 0.95): number {
  const v = mesh.vertices;
  let lo = Infinity,
    hi = -Infinity;
  for (let i = 0; i < v.length; i += 3) {
    const d = up[0] * v[i]! + up[1] * v[i + 1]! + up[2] * v[i + 2]!;
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  if (!(water > 0)) return lo;
  if (water >= permeability * volumeBelow(mesh, up, hi)) return hi;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (!(mid > lo && mid < hi)) break;
    if (permeability * volumeBelow(mesh, up, mid) < water) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Adds each compartment's flood water: `water[i]` m^3 (`HullFloodedCompartment.waterVolume`) standing level across the
 * frame's gravity in `spaces[i]`, of `density` kg/m^3, cut into slabs by the station planes, each slab's mass at its
 * centroid weighed under `frame`.
 */
export function addFloodWater(
  loads: StationLoads,
  spaces: readonly FloodSpace[],
  water: readonly number[],
  density: number,
  frame: LoadFrame,
): void {
  if (water.length !== spaces.length)
    throw new RangeError(`${water.length} water volumes do not match ${spaces.length} compartments.`);
  const g = frame.gravity,
    length = Math.sqrt(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]);
  if (!(length > 0)) throw new RangeError('Flood water needs a gravity to stand level across.');
  const up: Vec3 = [-g[0] / length, -g[1] / length, -g[2] / length],
    e = loads.edges;
  spaces.forEach((space, i) => {
    const w = water[i]!;
    if (!(w > 0)) return;
    const perm = space.permeability ?? 0.95,
      s = floodLevel(space.mesh, up, w, perm),
      total: [number, number, number] = [0, 0, 0],
      all = volumeBelow(space.mesh, up, s, total);
    let before = 0;
    const mBefore: [number, number, number] = [0, 0, 0];
    for (let b = 0; b <= e.length; b++) {
      const moment: [number, number, number] = [0, 0, 0],
        upto = b < e.length ? cutVolume(space.mesh, e[b]!, up, s, moment) : all;
      if (b === e.length) moment.splice(0, 3, ...total);
      const slab = upto - before;
      if (slab > 0) {
        const r: Vec3 = [
          (moment[0] - mBefore[0]) / slab,
          (moment[1] - mBefore[1]) / slab,
          (moment[2] - mBefore[2]) / slab,
        ];
        loads.addMass(b, density * perm * slab, r, frame);
      }
      before = upto;
      mBefore[0] = moment[0];
      mBefore[1] = moment[1];
      mBefore[2] = moment[2];
    }
  });
}

/** Adds the green water on the deck: each cell's depth times its area, of `density`, at half its depth over the deck. */
export function addDeckWater(loads: StationLoads, deck: DeckWater, density: number, frame: LoadFrame): void {
  const { nx, nz, x0, z0, dx, dz, height, depth } = deck;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const at = j * nx + i,
        h = depth[at]!,
        y = height[at]!;
      if (!(h > 0) || Number.isNaN(y)) continue;
      const x = x0 + i * dx;
      loads.addLine(density * h * dx * dz, x, x + dx, y + h / 2, z0 + (j + 0.5) * dz, frame);
    }
}

/**
 * Adds slamming as the HullSolver takes it (`slamStations`, SEA-11): at each slam station its keel's depth h under the
 * sea's surface and h's rate over the step from `previous` (stations + 1 words, word 0 set once a step has been seen,
 * updated here); where the section comes down into the water it takes (dm/dh) V^2 of its width up the body's y, spread
 * evenly over the stations its width covers, at its keel and across at `z`.
 */
export function addSlamming(
  loads: StationLoads,
  stations: readonly SlamStation[],
  pose: HullPose,
  sea: SeaQuery,
  t: number,
  dt: number,
  previous: Float64Array,
  z = 0,
): void {
  if (previous.length !== stations.length + 1)
    throw new RangeError(`Slam state needs ${stations.length + 1} words, not ${previous.length}.`);
  if (!(dt > 0)) throw new RangeError(`Slam step ${dt} must be above 0.`);
  const seen = previous[0] === 1,
    e = loads.edges;
  stations.forEach((station, s) => {
    const r = rotate(pose.rotation, [station.x, station.keel, z]),
      px = pose.position[0] + r[0],
      py = pose.position[1] + r[1],
      pz = pose.position[2] + r[2],
      h = sea.elevation(px, pz, t) - py,
      rate = seen ? (h - previous[1 + s]!) / dt : 0;
    if (!Number.isFinite(h) || !Number.isFinite(rate))
      throw new RangeError('Slam depth or rate is not finite. Use a finite sea and pose.');
    previous[1 + s] = h;
    if (!(rate > 0)) return;
    const f = slamSlope(station, h) * rate * rate * station.width;
    if (!(f > 0)) return;
    const from = station.x - station.width / 2,
      to = station.x + station.width / 2;
    for (let b = loads.bucket(from); b <= loads.bucket(to); b++) {
      const lo = Math.max(from, b === 0 ? -Infinity : e[b - 1]!),
        hi = Math.min(to, b === e.length ? Infinity : e[b]!);
      if (!(hi > lo)) continue;
      loads.addAt(b, [(lo + hi) / 2, station.keel, z], [0, (f * (hi - lo)) / station.width, 0]);
    }
  });
  previous[0] = 1;
}

/**
 * The section's load at every edge (`SECTION_WORDS` a edge, `edges.length` edges): the resultant of every load on the
 * part of the hull with smaller x, about the point (edge, `y`, `z`): N, Vy, Vz, T, My, Mz. With y up, Mz is the vertical
 * bending moment, hogging positive, and Vy the vertical shear; take `y` at the section's neutral axis.
 */
export function sectionLoads(loads: StationLoads, y = 0, z = 0, out?: Float64Array): Float64Array {
  const e = loads.edges,
    n = e.length,
    result = out ?? new Float64Array(SECTION_WORDS * n);
  if (result.length < SECTION_WORDS * n) throw new RangeError(`The section buffer needs ${SECTION_WORDS * n} words.`);
  const F = loads.force,
    T = loads.torque;
  let fx = 0,
    fy = 0,
    fz = 0,
    tx = 0,
    ty = 0,
    tz = 0;
  for (let k = 0; k < n; k++) {
    fx += F[3 * k]!;
    fy += F[3 * k + 1]!;
    fz += F[3 * k + 2]!;
    tx += T[3 * k]!;
    ty += T[3 * k + 1]!;
    tz += T[3 * k + 2]!;
    const cx = e[k]!,
      o = SECTION_WORDS * k;
    result[o] = fx;
    result[o + 1] = fy;
    result[o + 2] = fz;
    // tau about c = tau about the origin - c x F.
    result[o + 3] = tx - (y * fz - z * fy);
    result[o + 4] = ty - (z * fx - cx * fz);
    result[o + 5] = tz - (cx * fy - y * fx);
  }
  return result;
}

/**
 * How the hydrodynamic reaction a hull's loads leave out is shared among its stations (`addReaction`): a weight a bucket
 * for the vertical plane (heave and pitch) and one for the horizontal plane (sway and yaw), and each bucket's x.
 */
export interface StationReaction {
  /** Body x each bucket's share acts at, m (`edges.length + 1` words, the buckets of `StationLoads`). */
  readonly x: Float64Array;
  /** Vertical-plane weight a bucket: its heave added mass at infinite frequency, kg. */
  readonly vertical: Float64Array;
  /** Horizontal-plane weight a bucket: its sway added mass under a rigid lid, kg. */
  readonly horizontal: Float64Array;
}

/**
 * Each station's added mass, from its strip (`hullStrips`) cut through its middle under the still waterline `waterline`
 * (body y): the heave added mass at infinite frequency and the sway added mass under a rigid lid of its Lewis section
 * (strips.ts, Journee and Massie, *Offshore Hydromechanics*, TU Delft 2001, sections 7.3 and 8.3; Lewis 1929), times the
 * station's length. These are the weights strip theory gives the radiation load of a rigid-body motion: a section's
 * heave reaction is -a33(x) (a_y + alpha_z x) plus its damping b33(x) times the same pattern of velocity (Salvesen, Tuck
 * and Faltinsen, "Ship motions and sea loads", SNAME Transactions 78, 1970,
 * https://www.sname.org/proceedings/ship-motions-and-sea-loads). Build once, with `hullStrips` on the same edges.
 */
export function stationAddedMass(
  strips: readonly HullMesh[],
  edges: ArrayLike<number>,
  waterline: number,
  density: number,
): StationReaction {
  const e = new StationLoads(edges).edges,
    buckets = e.length + 1;
  if (strips.length !== buckets)
    throw new RangeError(
      `${strips.length} strips do not match ${buckets} station buckets. Build them with hullStrips.`,
    );
  if (!Number.isFinite(waterline)) throw new RangeError('Give the still waterline as a finite body y.');
  if (!(density > 0)) throw new RangeError(`Water density ${density} must be above 0.`);
  const x = new Float64Array(buckets),
    vertical = new Float64Array(buckets),
    horizontal = new Float64Array(buckets);
  for (let b = 1; b < e.length; b++) {
    const length = e[b]! - e[b - 1]!;
    x[b] = (e[b - 1]! + e[b]!) / 2;
    const strip = strips[b]!;
    if (strip.indices.length === 0) continue;
    const [s] = hullSections(strip, waterline, 1);
    if (!s || !(s.breadth > 0 && s.draft > 0)) continue;
    const form = lewisForm(s.breadth, s.draft, s.area);
    vertical[b] = heaveAddedMassInfinite(s.breadth, form, density) * length;
    horizontal[b] = swayAddedMassRigidLid(s.draft, form, density) * length;
  }
  x[0] = e[0]!;
  x[e.length] = e[e.length - 1]!;
  return { x, vertical, horizontal };
}

// The pair c0, c1 with sum w (c0 + c1 x) = a and sum w x (c0 + c1 x) = b: a load in w that varies linearly along x.
function linearShare(w: Float64Array, x: Float64Array, a: number, b: number): [number, number] {
  let s0 = 0,
    s1 = 0,
    s2 = 0;
  for (let i = 0; i < w.length; i++) {
    s0 += w[i]!;
    s1 += w[i]! * x[i]!;
    s2 += w[i]! * x[i]! * x[i]!;
  }
  const det = s0 * s2 - s1 * s1;
  if (!(s0 > 0) || !(det > 1e-12 * s0 * s2))
    throw new RangeError(
      'The reaction weights need two or more stations with weight. Build them with stationAddedMass.',
    );
  return [(a * s2 - b * s1) / det, (s0 * b - s1 * a) / det];
}

/**
 * Adds the hydrodynamic reaction the stations' loads leave out, so the hull's loads are in balance: the radiation, added
 * mass, diffraction, slamming and damping loads a seakeeping solver puts on the moving hull but the girder's own load
 * functions do not (`addSea` is the Froude-Krylov pressure only). A hull whose inertia is taken from its real motion
 * (`addWeight` with `LoadFrame.motion`) moves under all of them, so the sum of its girder loads is minus their sum
 * (Newton's second law); left out, that sum stands at the far end of the girder and every section between carries a
 * spurious part of it, a bending moment that grows along the hull (KB-PHYS-GIRDERBALANCE1). Strip theory shares a rigid
 * hull's radiation load among its sections as their added mass times the motion at each section, linear along x for heave
 * and pitch, sway and yaw (`stationAddedMass`; Salvesen, Tuck and Faltinsen 1970; Jensen, *Load and Global Response of
 * Ships*, Elsevier 2001, its hull girder response chapter): the missing vertical force and pitch moment go on the buckets
 * as `vertical[b] (c0 + c1 x_b)`, the lateral ones as `horizontal[b] (d0 + d1 x_b)`, the axial force in proportion to
 * `vertical` and the torsion as moments in proportion to `horizontal`, all at height `y` on the centreline. Call it
 * last, after every other load. Returns the force and moment (about the body's origin) it added.
 */
export function addReaction(
  loads: StationLoads,
  reaction: StationReaction,
  y = 0,
): { force: [number, number, number]; torque: [number, number, number] } {
  const buckets = loads.edges.length + 1;
  if (reaction.x.length !== buckets || reaction.vertical.length !== buckets || reaction.horizontal.length !== buckets)
    throw new RangeError(
      `The reaction needs ${buckets} words a weight. Build it with stationAddedMass on the same edges.`,
    );
  const { force: F, torque: T } = totalLoad(loads),
    { x, vertical: wv, horizontal: wh } = reaction;
  let sv = 0,
    sh = 0;
  for (let b = 0; b < buckets; b++) {
    sv += wv[b]!;
    sh += wh[b]!;
  }
  // Axial: -Fx shared as the vertical weights, at height y (its moment about z, -y fx, is taken up by the vertical pair).
  // Vertical: sum fy = -Fy and sum x fy - y sum fx = -Tz. Horizontal: sum fz = -Fz and -sum x fz = -Ty.
  const [c0, c1] = linearShare(wv, x, -F[1], -T[2] - y * F[0]),
    [d0, d1] = linearShare(wh, x, -F[2], T[1]),
    // Torsion left after the lateral forces' own moment about x (y fz at height y): a pure moment.
    twist = -T[0] + y * F[2];
  for (let b = 0; b < buckets; b++) {
    if (!(wv[b]! > 0 || wh[b]! > 0)) continue;
    loads.addAt(b, [x[b]!, y, 0], [(-F[0] * wv[b]!) / sv, wv[b]! * (c0 + c1 * x[b]!), wh[b]! * (d0 + d1 * x[b]!)]);
    loads.addMoment(b, [(twist * wh[b]!) / sh, 0, 0]);
  }
  return { force: [-F[0], -F[1], -F[2]], torque: [-T[0], -T[1], -T[2]] };
}

/** The hull's total load (all buckets): force and moment about the body's origin, body axes. */
export function totalLoad(loads: StationLoads): { force: [number, number, number]; torque: [number, number, number] } {
  const force: [number, number, number] = [0, 0, 0],
    torque: [number, number, number] = [0, 0, 0];
  for (let b = 0; b <= loads.edges.length; b++)
    for (let i = 0; i < 3; i++) {
      force[i]! += loads.force[3 * b + i]!;
      torque[i]! += loads.torque[3 * b + i]!;
    }
  return { force, torque };
}
