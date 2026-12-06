// The rail class generator (`vehicle-rail`): a wooden car body built from its spec's sourced dimensions and a body
// description, handed to the kit (`buildVehicle`) as a VehicleBody with its sockets, lettering panels and its
// margo-rail-spec v2. One code path makes every car: a coach, a baggage car, a caboose and a boxcar differ only in
// their spec (generator-design 4.1). Car frame: +x forward, +y up from the rail head, +z left; the body is centred on
// x = 0 and z = 0.
//
// - Body shell from a cross-section profile extruded along the car: roofs `arch` (freight and caboose bow roof),
//   `monitor` (clerestory deck with deck lights over a lower deck) and `gable` (boxcar, with a running board); sides
//   `wood-sheathed`, vertical tongue-and-groove boards with a V bead at each joint, below the window heads and over
//   whole freight sides; ends `open-platform` (platform deck, end beam, hood under the roof) or `closed`.
// - Underframe: side and centre sills, end sills, body bolsters, needle beams, queen posts and truss rods with
//   turnbuckles, the iron-rodded wooden frame of the period.
// - Window and door rhythm from a rule string (`pier 15x{window pier}`) solved as a split grammar: fixed openings,
//   flexible piers taking the remaining length equally. Clean room from Wonka, Wimmer, Sillion and Ribarsky 2003,
//   "Instant Architecture", ACM TOG 22(3), https://doi.org/10.1145/882262.882324, and Mueller, Wonka, Haegler, Ulmer
//   and Van Gool 2006, "Procedural Modeling of Buildings", ACM TOG 25(3), https://doi.org/10.1145/1141911.1141931
//   (repeat splits with flexible terminals). The building bay solver (procedural building-bays.ts) places projecting
//   bay windows, not a repeat along a length, so it is not reused here.
// - The margo-rail-spec v2 comes from the same dims as the body, so body and physics cannot disagree; the generator
//   reads its own output back through readRailSpec and its consistency checks before returning (fails closed).
import { MargoError } from '@margoengine/math/errors';
import { readRailSpec, type RailSpecFile, type RailSpecValue } from '@margoengine/physics/rail';
import { parseVehicleSpec, type BodyPiece, type KitGeometry, type Socket, type SpecValue, type VehicleBody, type VehicleSpec } from './kit.js';
import type { WearSubstrate } from './wear.js';

const HELP = 'See https://margoengine.com/errors#vehicle-rail';
const railError = (message: string) => new MargoError('unsupported', `${message} ${HELP}`);

/** The body description of a rail car (the spec's `body`). */
export interface RailBodySpec {
  readonly roof: 'arch' | 'monitor' | 'gable';
  /** What covers the roof. Default 'canvas' (canvas over boards, period passenger practice); boxcars 'painted-wood'. */
  readonly roofing?: 'canvas' | 'painted-wood';
  readonly sides?: 'wood-sheathed';
  readonly ends: 'open-platform' | 'closed';
  /** Doors in the end walls (to the platforms). Default true for open-platform ends. */
  readonly endDoors?: boolean;
  /** Side rhythm, the same both sides: `pier`, `window`, `door`, and `<n>x{...}` repeats. */
  readonly rhythm: string;
  /** Truss rods under the frame. Default 4; 0 for none. */
  readonly trussRods?: number;
  /** A cupola centred `at` metres forward of the car centre (caboose). */
  readonly cupola?: { readonly at: number; readonly windows?: number };
  /** A running board along the roof ridge. Default true for gable roofs. */
  readonly runningBoard?: boolean;
  /** A stove smokejack socket `at` metres forward of the car centre, on the roof. */
  readonly smokejack?: number;
  /** How the car rides: sets the assumed suspension when the spec gives none. */
  readonly ride: 'passenger' | 'freight';
  /** Sheathing board width, m. Default 0.0762 (3 in; assumed, no period figure read). */
  readonly board?: number;
}
/** A rail vehicle spec: the kit's spec with the rail body. */
export type RailVehicleSpec = VehicleSpec & { readonly body: RailBodySpec };

/** One opening of the side rhythm: its span along the car, metres forward of the centre. */
export interface RhythmOpening {
  readonly kind: 'window' | 'door';
  readonly x0: number;
  readonly x1: number;
}

/**
 * Solves a side rhythm along `length` metres: windows `window` wide and doors `door` wide are fixed; piers share the
 * rest equally (each at least `minPier`). Returns the openings from the rear (-x) to the front.
 * @throws MargoError when the rule does not parse, names an opening with no width, or the openings do not fit.
 */
export function solveRhythm(rule: string, length: number, widths: { window?: number; door?: number }, minPier = 0.08): RhythmOpening[] {
  const tokens = expand(rule);
  const piers = tokens.filter((t) => t === 'pier').length;
  if (!piers) throw railError(`Rhythm "${rule}" has no pier to take up the length; put piers between openings.`);
  let fixed = 0;
  for (const t of tokens)
    if (t !== 'pier') {
      const w = widths[t];
      if (!(Number(w) > 0)) throw railError(`Rhythm "${rule}" uses ${t} but the spec gives no ${t}Width.`);
      fixed += w as number;
    }
  const pier = (length - fixed) / piers; // float division: piers share the rest equally
  if (!(pier >= minPier))
    throw railError(`Rhythm "${rule}" needs ${fixed.toFixed(3)} m of openings and ${piers} piers of at least ${minPier} m in ${length} m; give fewer or narrower openings.`);
  const out: RhythmOpening[] = [];
  let x = -length / 2;
  for (const t of tokens) {
    const w = t === 'pier' ? pier : (widths[t] as number);
    if (t !== 'pier') out.push({ kind: t, x0: x, x1: x + w });
    x += w;
  }
  return out;
}
function expand(rule: string): ('pier' | 'window' | 'door')[] {
  const re = /\s*(?:(\d+)\s*x\s*\{([^{}]*)\}|(pier|window|door))/y;
  const out: ('pier' | 'window' | 'door')[] = [];
  let m: RegExpExecArray | null,
    at = 0;
  re.lastIndex = 0;
  while (at < rule.length && (m = re.exec(rule))) {
    if (m[3]) out.push(m[3] as 'pier');
    else for (let k = 0; k < Number(m[1]); k++) out.push(...expand(m[2]));
    at = re.lastIndex;
  }
  if (rule.slice(at).trim() || !out.length) throw railError(`Rhythm "${rule}" does not parse at "${rule.slice(at).trim()}"; use pier, window, door and <n>x{...}.`);
  return out;
}

// ---- geometry ------------------------------------------------------------------------------------------------------
type V3 = readonly [number, number, number];
class Mesh {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly indices: number[] = [];
  /** A planar polygon (convex, or a fan from its first point) facing `n`; the winding follows `n`. */
  poly(pts: readonly V3[], n: V3): this {
    const b = this.positions.length / 3;
    for (const p of pts) this.positions.push(p[0], p[1], p[2]), this.normals.push(n[0], n[1], n[2]);
    const [a, c, d] = [pts[0], pts[1], pts[2]];
    const cx = (c[1] - a[1]) * (d[2] - a[2]) - (c[2] - a[2]) * (d[1] - a[1]),
      cy = (c[2] - a[2]) * (d[0] - a[0]) - (c[0] - a[0]) * (d[2] - a[2]),
      cz = (c[0] - a[0]) * (d[1] - a[1]) - (c[1] - a[1]) * (d[0] - a[0]);
    const flip = cx * n[0] + cy * n[1] + cz * n[2] < 0;
    for (let k = 1; k + 1 < pts.length; k++) this.indices.push(...(flip ? [b, b + k + 1, b + k] : [b, b + k, b + k + 1]));
    return this;
  }
  /** An axis-aligned box. */
  box(lo: V3, hi: V3): this {
    const [x0, y0, z0] = lo,
      [x1, y1, z1] = hi;
    this.poly([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]);
    this.poly([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0]);
    this.poly([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [0, 1, 0]);
    this.poly([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
    this.poly([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
    return this.poly([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [0, 0, -1]);
  }
  /** A round rod of `sides` faces from a to b, radius r. */
  rod(a: V3, b: V3, r: number, sides = 6): this {
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      l = Math.hypot(...d),
      t: V3 = [d[0] / l, d[1] / l, d[2] / l];
    const ref: V3 = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = norm(cross(t, ref)),
      v = cross(t, u);
    for (let k = 0; k < sides; k++) {
      const a0 = (2 * Math.PI * k) / sides,
        a1 = (2 * Math.PI * (k + 1)) / sides,
        am = (a0 + a1) / 2; // float division: face centre angle
      const o = (ang: number): V3 => [u[0] * Math.cos(ang) * r + v[0] * Math.sin(ang) * r, u[1] * Math.cos(ang) * r + v[1] * Math.sin(ang) * r, u[2] * Math.cos(ang) * r + v[2] * Math.sin(ang) * r];
      const p0 = o(a0),
        p1 = o(a1),
        nm = norm(o(am));
      this.poly([add(a, p0), add(a, p1), add(b, p1), add(b, p0)], nm);
    }
    return this;
  }
  geometry(): KitGeometry {
    return { positions: this.positions, normals: this.normals, indices: this.indices };
  }
}
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** A wall plane: point(a, b) = origin + a u + b up, facing n. */
interface Plane {
  readonly at: (a: number, b: number, out?: number) => V3;
  readonly n: V3;
}
const sidePlane = (s: 1 | -1, w: number): Plane => ({ at: (a, b, o = 0) => [a, b, s * (w + o)], n: [0, 0, s] });
const endPlane = (e: 1 | -1, x: number): Plane => ({ at: (a, b, o = 0) => [e * (x + o), b, a], n: [e, 0, 0] });

interface Hole {
  readonly a0: number;
  readonly a1: number;
  readonly b0: number;
  readonly b1: number;
}
/**
 * A wall over [a0, a1] x [b0, b1] with rectangular holes, sheathed with vertical V-jointed boards below `flatAbove`
 * (flat above it) when `board` is given; `flat` gets only flat faces (the lower LODs). Each hole gets its reveal.
 */
function wall(m: Mesh, p: Plane, a0: number, a1: number, b0: number, b1: number, holes: readonly Hole[], board: number | undefined, flatAbove = Infinity, reveal = 0.04) {
  const xs = [...new Set([a0, a1, ...holes.flatMap((h) => [h.a0, h.a1])])].sort((x, y) => x - y);
  for (let i = 0; i + 1 < xs.length; i++) {
    const xa = xs[i],
      xb = xs[i + 1];
    if (xb - xa < 1e-6) continue;
    const mid = (xa + xb) / 2; // float division: interval centre
    const cut = holes.filter((h) => h.a0 <= mid && h.a1 >= mid).sort((h, k) => h.b0 - k.b0);
    let y = b0;
    const spans: [number, number][] = [];
    for (const h of cut) {
      if (h.b0 > y) spans.push([y, h.b0]);
      y = Math.max(y, h.b1);
    }
    if (b1 > y) spans.push([y, b1]);
    for (const [ya, yb] of spans) {
      const split = Math.min(Math.max(flatAbove, ya), yb);
      if (board && split > ya) boards(m, p, a0, xa, xb, ya, split, board);
      else if (split > ya) m.poly([p.at(xa, ya), p.at(xb, ya), p.at(xb, split), p.at(xa, split)], p.n);
      if (yb > split) m.poly([p.at(xa, split), p.at(xb, split), p.at(xb, yb), p.at(xa, yb)], p.n);
    }
  }
  for (const h of holes) {
    const inn = (a: number, b: number) => p.at(a, b, -reveal);
    m.poly([p.at(h.a0, h.b0), inn(h.a0, h.b0), inn(h.a0, h.b1), p.at(h.a0, h.b1)], dirOf(p, 1, 0));
    m.poly([p.at(h.a1, h.b0), p.at(h.a1, h.b1), inn(h.a1, h.b1), inn(h.a1, h.b0)], dirOf(p, -1, 0));
    m.poly([p.at(h.a0, h.b0), p.at(h.a1, h.b0), inn(h.a1, h.b0), inn(h.a0, h.b0)], dirOf(p, 0, 1));
    m.poly([p.at(h.a0, h.b1), inn(h.a0, h.b1), inn(h.a1, h.b1), p.at(h.a1, h.b1)], dirOf(p, 0, -1));
  }
}
/** The unit direction of plane coordinates (da, db). */
function dirOf(p: Plane, da: number, db: number): V3 {
  const o = p.at(0, 0),
    q = p.at(da, db);
  return norm([q[0] - o[0], q[1] - o[1], q[2] - o[2]]);
}
/** How deep a board joint's V bead cuts into the wall's face. */
const BEAD = 0.004;
/** Vertical boards on [xa, xb] x [ya, yb], on a grid from `origin`, each joint a V bead 8 mm wide and BEAD deep. */
function boards(m: Mesh, p: Plane, origin: number, xa: number, xb: number, ya: number, yb: number, w: number) {
  const g = 0.004,
    d = BEAD,
    tilt = Math.SQRT1_2;
  const first = origin + Math.ceil((xa - origin) / w - 1e-9) * w; // float division: the board grid
  const joints: number[] = [];
  for (let x = first; x < xb - 1e-9; x += w) if (x > xa + 1e-9) joints.push(x);
  let x = xa;
  for (const j of [...joints, xb]) {
    const left = x > xa ? g : 0,
      right = j < xb ? g : 0;
    m.poly([p.at(x + left, ya), p.at(j - right, ya), p.at(j - right, yb), p.at(x + left, yb)], p.n);
    if (right) {
      const n1 = dirOf(p, tilt, 0),
        nn = norm([p.n[0] * tilt + n1[0], p.n[1] * tilt + n1[1], p.n[2] * tilt + n1[2]]);
      m.poly([p.at(j - g, ya), p.at(j, ya, -d), p.at(j, yb, -d), p.at(j - g, yb)], nn);
      const n2 = dirOf(p, -tilt, 0),
        mm = norm([p.n[0] * tilt + n2[0], p.n[1] * tilt + n2[1], p.n[2] * tilt + n2[2]]);
      m.poly([p.at(j, ya, -d), p.at(j + g, ya), p.at(j + g, yb), p.at(j, yb, -d)], mm);
    }
    x = j;
  }
}
/** A flat-faced box in a plane's coordinates: [a0, a1] x [b0, b1], out from the face by [o0, o1]. */
function planeBox(m: Mesh, p: Plane, a0: number, a1: number, b0: number, b1: number, o0: number, o1: number) {
  const c = (a: number, b: number, o: number) => p.at(a, b, o);
  const pts = [c(a0, b0, o0), c(a1, b1, o1)];
  const lo: V3 = [Math.min(pts[0][0], pts[1][0]), Math.min(pts[0][1], pts[1][1]), Math.min(pts[0][2], pts[1][2])];
  const hi: V3 = [Math.max(pts[0][0], pts[1][0]), Math.max(pts[0][1], pts[1][1]), Math.max(pts[0][2], pts[1][2])];
  m.box(lo, hi);
}

/** A cross-section point: across the car (z >= 0, mirrored) and height; `wall` marks a clerestory wall segment. */
type Profile = readonly (readonly [number, number])[];
/** Extrudes a half profile (from the eaves edge to the centre line), mirrored, along [x0, x1], with end caps. */
function extrude(m: Mesh, half: Profile, x0: number, x1: number, base: number, caps = true) {
  const full: [number, number][] = [...half.map(([z, y]) => [z, y] as [number, number]), ...[...half].reverse().map(([z, y]) => [-z, y] as [number, number])];
  for (let k = 0; k + 1 < full.length; k++) {
    const [za, ya] = full[k],
      [zb, yb] = full[k + 1];
    if (Math.hypot(zb - za, yb - ya) < 1e-9) continue;
    const n = norm([0, za - zb, yb - ya]);
    m.poly([[x0, ya, za], [x1, ya, za], [x1, yb, zb], [x0, yb, zb]], n[1] < -0.99 ? [0, -1, 0] : n);
  }
  if (!caps) return;
  for (const [x, e] of [[x1, 1], [x0, -1]] as const) {
    const ring = full.filter((p, i) => i === 0 || Math.hypot(p[0] - full[i - 1][0], p[1] - full[i - 1][1]) > 1e-9);
    m.poly([[x, base, 0], ...ring.map(([z, y]) => [x, y, z] as V3)], [e, 0, 0]);
  }
}
/** A prism along [x0, x1] over a (z, y) cross-section ring, either winding; its caps fan from the ring's first point. */
function prism(m: Mesh, ring: readonly (readonly [number, number])[], x0: number, x1: number) {
  let area = 0;
  for (let k = 0; k < ring.length; k++) {
    const [za, ya] = ring[k],
      [zb, yb] = ring[(k + 1) % ring.length];
    area += za * yb - zb * ya;
  }
  for (let k = 0; k < ring.length; k++) {
    const [za, ya] = ring[k],
      [zb, yb] = ring[(k + 1) % ring.length];
    if (Math.hypot(zb - za, yb - ya) < 1e-9) continue;
    const n = norm(area > 0 ? [0, za - zb, yb - ya] : [0, zb - za, ya - yb]);
    m.poly([[x0, ya, za], [x1, ya, za], [x1, yb, zb], [x0, yb, zb]], n);
  }
  for (const [x, e] of [[x1, 1], [x0, -1]] as const) m.poly(ring.map(([z, y]) => [x, y, z] as V3), [e, 0, 0]);
}
/** Height of a mirrored half profile at |z| (linear between points). */
function heightAt(half: Profile, z: number): number {
  const a = Math.abs(z);
  for (let k = 0; k + 1 < half.length; k++) {
    const [za, ya] = half[k],
      [zb, yb] = half[k + 1];
    if (a <= za + 1e-9 && a >= zb - 1e-9) return za === zb ? Math.max(ya, yb) : ya + ((yb - ya) * (za - a)) / (za - zb); // float division: linear
  }
  return half[half.length - 1][1];
}

// ---- the generator -------------------------------------------------------------------------------------------------
/** The dims a car needs (more by feature: windows, doors, platforms, cupola). */
const NEEDED = ['gauge', 'bodyLength', 'bodyWidth', 'floorHeight', 'eavesHeight', 'roofHeight', 'truckHeight', 'truckCentres', 'truckWheelbase', 'wheelRadius', 'tareMass', 'bogieMass', 'axleMass'];

/** Reads and checks a rail vehicle spec (the kit's checks plus the rail body). */
export function parseRailSpec(json: unknown): RailVehicleSpec {
  const spec = parseVehicleSpec(json) as RailVehicleSpec;
  if (spec.class !== 'rail') throw railError(`Spec ${spec.id} is class ${spec.class}; the rail generator builds class rail.`);
  const b = spec.body as RailBodySpec | undefined;
  if (!b || typeof b !== 'object') throw railError(`Spec ${spec.id} has no body; give { roof, ends, rhythm, ride }.`);
  if (!['arch', 'monitor', 'gable'].includes(b.roof)) throw railError(`Spec ${spec.id} body.roof must be arch, monitor or gable.`);
  if (!['open-platform', 'closed'].includes(b.ends)) throw railError(`Spec ${spec.id} body.ends must be open-platform or closed.`);
  if (!['passenger', 'freight'].includes(b.ride)) throw railError(`Spec ${spec.id} body.ride must be passenger or freight.`);
  if (typeof b.rhythm !== 'string') throw railError(`Spec ${spec.id} body.rhythm must be a rule string such as "pier 12x{window pier}".`);
  const tokens = expand(b.rhythm);
  const need = [...NEEDED];
  if (tokens.includes('window')) need.push('windowWidth', 'windowHeight', 'windowSill');
  if (tokens.includes('door')) need.push('doorWidth', 'doorHeight');
  if (b.ends === 'open-platform') need.push('platformDepth');
  if (b.endDoors ?? b.ends === 'open-platform') need.push('endDoorWidth', 'endDoorHeight');
  if (b.cupola) need.push('cupolaLength', 'cupolaWidth', 'cupolaHeight');
  for (const k of need) if (!spec.dims[k]) throw railError(`Spec ${spec.id} needs dims.${k} (with its unit, kind and source).`);
  for (const [k, d] of Object.entries(spec.dims))
    if (k !== 'gauge' && !k.endsWith('Mass') && typeof d.value === 'number' && d.unit !== 'm' && !NON_LENGTH.has(k))
      throw railError(`Spec ${spec.id} dims.${k} is in ${d.unit}; give lengths in m.`);
  return spec;
}
const NON_LENGTH = new Set(['conicity', 'primaryStiffness', 'primaryDamping', 'secondaryStiffness', 'secondaryDamping', 'brakeTorque', 'centreHeight', 'bounce']);

/** What {@link railBody} made, for reports and tests. */
export interface RailBodyReport {
  readonly openings: readonly RhythmOpening[];
  readonly pier: number;
}


/**
 * The running board's width, metres: 0.64 m, so a library walk section (24 in, 0.61 m wide, its saddles at its edges)
 * bears on the board across its whole width.
 */
export const RUNNING_BOARD = 0.64;
/** The length of a roof walk end section, metres: 8 ft (2.44 m), the `roof_walk` socket at its middle. */
export const WALK_SECTION = 2.44;
/**
 * Builds the body of a rail car from its spec: the shell pieces (LOD0 with beaded boards, lower LODs flat), sockets for
 * the library parts and lettering panels, and its margo-rail-spec v2 (checked by readRailSpec).
 * @throws MargoError naming the missing dim, an unbuildable rhythm, or the rail spec value readRailSpec refuses.
 */
export function railBody(json: unknown): VehicleBody & { readonly report: RailBodyReport } {
  const spec = parseRailSpec(json),
    b = spec.body,
    v = (k: string) => {
      const d = spec.dims[k];
      return (d?.value as number) ?? NaN;
    };
  const L = v('bodyLength') / 2, // float division: half lengths
    W = v('bodyWidth') / 2,
    floor = v('floorHeight'),
    eaves = v('eavesHeight'),
    top = v('roofHeight'),
    truck = v('truckHeight'),
    centres = v('truckCentres') / 2,
    P = b.ends === 'open-platform' ? v('platformDepth') : 0,
    overhang = spec.dims.roofOverhang ? v('roofOverhang') : 0.08,
    board = b.board ?? 0.0762;
  const sill = floor - 0.05 - truck; // sill depth under the 50 mm floor, down to the truck bolster
  if (!(sill >= 0.15 && sill <= 0.6))
    throw railError(`Spec ${spec.id}: floorHeight ${floor} m over truckHeight ${truck} m leaves ${sill.toFixed(3)} m for the sills; period sills are 0.15 to 0.6 m deep.`);
  if (!(eaves > floor + 1.8)) throw railError(`Spec ${spec.id}: eavesHeight ${eaves} m leaves under 1.8 m over the floor at ${floor} m.`);
  if (!(top > eaves + 0.1)) throw railError(`Spec ${spec.id}: roofHeight ${top} m must be over eavesHeight ${eaves} m.`);
  if (!(centres + v('truckWheelbase') / 2 + v('wheelRadius') < L + P)) throw railError(`Spec ${spec.id}: the trucks stand out past the car ends; check truckCentres.`);

  // Openings, the same on both sides.
  const openings = solveRhythm(b.rhythm, 2 * L - 0.16, { window: spec.dims.windowWidth ? v('windowWidth') : undefined, door: spec.dims.doorWidth ? v('doorWidth') : undefined });
  const pierTokens = expand(b.rhythm).filter((t) => t === 'pier').length;
  const fixed = openings.reduce((s, o) => s + o.x1 - o.x0, 0);
  const pier = (2 * L - 0.16 - fixed) / pierTokens; // float division: report
  const sillY = floor + (spec.dims.windowSill ? v('windowSill') : 0),
    headY = sillY + (spec.dims.windowHeight ? v('windowHeight') : 0),
    doorTop = floor + (spec.dims.doorHeight ? v('doorHeight') : 0);
  const holes: Hole[] = openings.map((o) => (o.kind === 'window' ? { a0: o.x0, a1: o.x1, b0: sillY, b1: headY } : { a0: o.x0, a1: o.x1, b0: floor, b1: doorTop }));
  const passenger = openings.some((o) => o.kind === 'window');
  if (openings.some((o) => o.kind === 'door') && !(doorTop + 0.09 <= eaves - 0.12))
    throw railError(`Spec ${spec.id}: a ${(doorTop - floor).toFixed(3)} m side door's top track would run into the plate under the ${eaves} m eaves; lower doorHeight to ${(eaves - 0.21 - floor).toFixed(3)} m or less.`);
  const flatAbove = passenger ? headY + 0.02 : Infinity;

  // Roof half profiles, eaves edge to centre line. The eaves run level from the overhang's edge in to the wall's face,
  // and the roof rises from there: so the roof bears on the wall plate along its length at every level of detail, not
  // only where LOD0's soffit boards touch it (KB-RAILBODY-SOCKETS1: a lower level's roof stood the overhang off the car).
  const R = W + overhang,
    rise = top - eaves;
  let half: [number, number][];
  let clerestory: { z: number; y0: number; y1: number } | undefined;
  if (b.roof === 'gable') half = [[R, eaves], [W, eaves], [0, top]];
  else if (b.roof === 'arch') half = [[R, eaves], ...arc(W, eaves, 0, top, 8)];
  else {
    const cw = W * 0.62,
      deck = eaves + rise * 0.3,
      wallTop = deck + rise * 0.42;
    half = [[R, eaves], ...arc(W, eaves, cw, deck, 4), ...arc(cw, wallTop, 0, top, 6)];
    clerestory = { z: cw, y0: deck, y1: wallTop };
  }
  const hood = b.ends === 'open-platform' ? P - 0.05 : 0.08;

  // LOD0 and flat meshes.
  const shell = [new Mesh(), new Mesh()],
    trim = new Mesh(),
    glass = new Mesh(),
    roof = [new Mesh(), new Mesh()],
    frame = new Mesh(),
    iron = new Mesh(),
    doors = new Mesh();
  for (const [lod, m] of shell.entries())
    for (const s of [1, -1] as const) wall(m, sidePlane(s, W), -L, L, floor, eaves, holes, lod ? undefined : board, flatAbove);
  // End walls (a = z across), with an end door.
  const endHoles: Hole[] = (b.endDoors ?? b.ends === 'open-platform') ? [{ a0: -v('endDoorWidth') / 2, a1: v('endDoorWidth') / 2, b0: floor, b1: floor + v('endDoorHeight') }] : [];
  for (const [lod, m] of shell.entries()) for (const e of [1, -1] as const) wall(m, endPlane(e, L), -W, W, floor, eaves, endHoles, lod ? undefined : board);
  for (const e of [1, -1] as const)
    for (const h of endHoles) {
      // A panelled end door, shut, set in its reveal.
      const p = endPlane(e, L);
      planeBox(doors, p, h.a0 + 0.01, h.a1 - 0.01, h.b0, h.b1 - 0.01, -0.045, -0.035);
      planeBox(glass, p, h.a0 + 0.1, h.a1 - 0.1, h.b1 - 0.75, h.b1 - 0.15, -0.035, -0.03);
      planeBox(trim, p, h.a0 - 0.06, h.a1 + 0.06, h.b1, h.b1 + 0.08, 0, 0.03);
    }
  // Window and door detail on the sides.
  for (const s of [1, -1] as const) {
    const p = sidePlane(s, W);
    for (const o of openings) {
      if (o.kind === 'window') {
        // Two sashes meeting at the meeting rail, each pane up to the rail's face (KB-KIT-OVERLAP1: one pane ran through it).
        const meet = (sillY + headY) / 2; // float division: mid height
        planeBox(glass, p, o.x0 + 0.04, o.x1 - 0.04, sillY + 0.04, meet - 0.02, -0.034, -0.03);
        planeBox(glass, p, o.x0 + 0.04, o.x1 - 0.04, meet + 0.02, headY - 0.04, -0.034, -0.03);
        planeBox(trim, p, o.x0 + 0.01, o.x1 - 0.01, meet - 0.02, meet + 0.02, -0.04, -0.01); // meeting rail
        planeBox(trim, p, o.x0 - 0.05, o.x1 + 0.05, sillY - 0.05, sillY, 0, 0.035); // sill
        planeBox(trim, p, o.x0 - 0.05, o.x1 + 0.05, headY, headY + 0.07, 0, 0.03); // head
        for (const x of [o.x0, o.x1]) planeBox(trim, p, x - 0.035, x + 0.035, sillY, headY, 0, 0.02); // casings
      } else {
        // A sliding door hung outside the wall on a top track, shut over its opening.
        // It stands on the side sill facing's top (KB-KIT-OVERLAP1: it hung 60 mm down through the facing).
        const dp: Plane = { at: (a, y, off = 0) => p.at(a, y, 0.035 + off), n: p.n };
        wall(doors, dp, o.x0 - 0.04, o.x1 + 0.04, floor + 0.04, doorTop + 0.03, [], board);
        planeBox(doors, p, o.x0 - 0.04, o.x1 + 0.04, floor + 0.04, doorTop + 0.03, 0, 0.035);
        planeBox(iron, p, o.x0 - 0.1, o.x1 + o.x1 - o.x0 + 0.1, doorTop + 0.03, doorTop + 0.09, 0, 0.06); // track
        for (const x of [o.x0 + 0.1, o.x1 - 0.1]) planeBox(iron, p, x - 0.03, x + 0.03, floor + 0.04, doorTop + 0.03, 0.035, 0.05); // straps
      }
    }
    planeBox(trim, p, -L, L, floor - 0.12, floor + 0.04, 0, 0.04); // side sill facing
    planeBox(trim, p, -L, L, eaves - 0.12, eaves, 0, 0.025); // plate (eaves moulding)
    if (passenger) {
      // The belt rail stops at each side door's edges (KB-KIT-OVERLAP1: it ran through the doors).
      let x = -L;
      for (const o of [...openings.filter((k) => k.kind === 'door' && k.x0 - 0.04 < L), { x0: L + 0.04, x1: L }].sort((a, b) => a.x0 - b.x0)) {
        if (o.x0 - 0.04 > x) planeBox(trim, p, x, o.x0 - 0.04, sillY - 0.11, sillY - 0.05, 0, 0.03);
        x = Math.max(x, o.x1 + 0.04);
      }
    }
    for (const e of [1, -1]) planeBox(trim, p, e * L - 0.05, e * L + 0.05, floor - 0.12, eaves, 0, 0.05); // corner posts
  }
  // Roof, with the hood over the platforms, soffits and fascia.
  for (const [lod, m] of roof.entries()) {
    extrude(m, half, -L - hood, L + hood, eaves);
    if (!lod) for (const s of [1, -1]) m.box([-L - hood, eaves - 0.07, s > 0 ? R - 0.025 : -R], [L + hood, eaves + 0.01, s > 0 ? R : -R + 0.025]);
  }
  if (clerestory)
    for (const s of [1, -1] as const) {
      const p = sidePlane(s, clerestory.z);
      for (const o of openings.filter((k) => k.kind === 'window')) {
        const c = (o.x0 + o.x1) / 2; // float division: centred over the window below
        planeBox(glass, p, c - 0.2, c + 0.2, clerestory.y0 + 0.05, clerestory.y1 - 0.05, 0.002, 0.006); // on the trim's face
        planeBox(trim, p, c - 0.24, c + 0.24, clerestory.y0 + 0.02, clerestory.y1 - 0.02, 0, 0.002);
      }
    }
  const roofAt = (z: number) => heightAt(half, z);
  if (b.runningBoard ?? b.roof === 'gable') {
    // RUNNING_BOARD wide, so a library walk section (2 ft wide, its saddles at its edges) bears on it end to end.
    const h = RUNNING_BOARD / 2;
    // The board lies on the ridge and its saddles fill down to the roof's slope, touching it (KB-KIT-OVERLAP1: the
    // board sat 5 mm into the ridge and the saddles' square feet stood 20 mm into the slopes).
    trim.box([-L - 0.05, top, -h], [L + 0.05, top + 0.04, h]);
    const reach = h - 0.03,
      foot = [...half.map(([z]) => z).filter((z) => z < reach && z > 0), 0].map((z) => [z, roofAt(z)] as [number, number]);
    for (let x = -L + 0.4; x < L; x += 1.2)
      for (const s of [1, -1] as const) prism(trim, [[s * reach, top], [s * reach, roofAt(reach)], ...foot.map(([z, y]) => [s * z, y] as [number, number])], x - 0.04, x + 0.04); // saddles
  }
  // Cupola: a boarded box on the roof with windows on all sides and its own bow roof.
  if (b.cupola) {
    const cl = v('cupolaLength') / 2,
      cwid = v('cupolaWidth') / 2,
      cx = b.cupola.at,
      ctop = v('cupolaHeight'),
      ceaves = ctop - 0.18,
      // The cupola stands on the roof: its side walls from the roof line at their foot, its end walls down to the
      // roof's curve, touching it and never passing into it (KB-KIT-OVERLAP1: walls 20 mm into the roof). The foot is
      // the roof's height at the board beads' roots, the wall's innermost line, since the roof rises inward. The whole
      // cupola stands `seat` clear of the roof: its end walls cross the bow roof's crown where the roof is level, so an
      // edge laid on it would graze it over centimetres once float rounding moves it a few micrometres (a car placed
      // hundreds of metres from the origin).
      seat = 0.0005,
      cbase = roofAt(cwid - BEAD) + seat;
    if (!(ceaves > top + 0.5)) throw railError(`Spec ${spec.id}: cupolaHeight ${ctop} m leaves no cupola over the roof at ${top} m.`);
    const n = b.cupola.windows ?? 2,
      cwin = Math.min(0.5, (2 * cl - 0.1 * (n + 1)) / n), // float division: windows share the side
      wy0 = ceaves - 0.12 - 0.5,
      wy1 = ceaves - 0.12;
    const sideHoles: Hole[] = Array.from({ length: n }, (_, k) => {
      const c = cx - cl + ((k + 0.5) * 2 * cl) / n; // float division: even spacing
      return { a0: c - cwin / 2, a1: c + cwin / 2, b0: wy0, b1: wy1 };
    });
    const endHole: Hole[] = [{ a0: -cwid + 0.15, a1: cwid - 0.15, b0: wy0, b1: wy1 }];
    for (const [lod, m] of shell.entries()) {
      for (const s of [1, -1] as const) wall(m, sidePlane(s, cwid), cx - cl, cx + cl, cbase, ceaves, sideHoles, lod ? undefined : board, wy1 + 0.02);
      for (const e of [1, -1] as const) {
        const p: Plane = { at: (a, y, off = 0) => [cx + e * (cl + off), y, a], n: [e, 0, 0] };
        wall(m, p, -cwid, cwid, top + seat, ceaves, endHole, lod ? undefined : board, wy1 + 0.02);
        // The skirt from the roof's curve up to the crown, where the boarded end wall starts.
        const zs = [cwid, ...half.map(([z]) => z).filter((z) => z < cwid && z > 0), 0];
        // Fanned from its top outer corner: every chord from there stays above the roof's curve, which falls away
        // outward (a fan from a point on the curve cut under it).
        for (const sign of [1, -1] as const) m.poly([p.at(sign * cwid, top + seat), ...zs.map((z) => p.at(sign * z, roofAt(z) + seat))], p.n);
      }
    }
    for (const s of [1, -1] as const) for (const h of sideHoles) planeBox(glass, sidePlane(s, cwid), h.a0 + 0.03, h.a1 - 0.03, h.b0 + 0.03, h.b1 - 0.03, -0.034, -0.03);
    for (const e of [1, -1] as const) {
      const h = endHole[0];
      planeBox(glass, { at: (a, y, off = 0) => [cx + e * (cl + off), y, a], n: [e, 0, 0] }, h.a0 + 0.03, h.a1 - 0.03, h.b0 + 0.03, h.b1 - 0.03, -0.034, -0.03);
    }
    for (const m of roof) extrude(m, arc(cwid + 0.08, ceaves, 0, ctop, 6), cx - cl - 0.08, cx + cl + 0.08, ceaves);
  }
  // Floor, platforms and the underframe.
  const under = floor - 0.05;
  // Truss rods: across the car, their radius (the bolsters are slotted for them).
  const rods = b.trussRods ?? 4,
    ROD = 0.019,
    rodZ = Array.from({ length: rods }, (_, k) => -W + 0.25 + ((2 * W - 0.5) * k) / Math.max(1, rods - 1)); // float division: even spacing
  frame.box([-L - P, under, -W], [L + P, floor, W]); // floor (and platform decks)
  for (const z of [W - 0.06, -W + 0.06, 0.2, -0.2]) frame.box([-L - P, truck, z - 0.06], [L + P, under, z + 0.06]); // side and centre sills
  for (const e of [1, -1]) {
    frame.box([e * L - 0.08, truck, -W], [e * L + 0.08, under, W]); // end sills
    // Body bolsters, their underside on the truck's (KB-KIT-OVERLAP1: 20 mm into it), slotted where the truss rods pass.
    const slots = rodZ.map((z) => [z - ROD - 0.002, z + ROD + 0.002]).filter(([a, b]) => b > -W + 0.1 && a < W - 0.1);
    let z0 = -W + 0.1;
    for (const [a, b] of [...slots, [W - 0.1, W - 0.1]]) {
      if (a > z0) frame.box([e * centres - 0.15, truck, z0], [e * centres + 0.15, under, a]);
      if (a < W - 0.1) frame.box([e * centres - 0.15, truck, a], [e * centres + 0.15, truck + 0.06 - ROD - 0.002, b]);
      if (a < W - 0.1) frame.box([e * centres - 0.15, truck + 0.06 + ROD + 0.002, a], [e * centres + 0.15, under, b]);
      z0 = b;
    }
    if (P) {
      frame.box([e * (L + P) - 0.12 * Math.max(e, 0), truck - 0.05, -W + 0.05], [e * (L + P) + 0.12 * Math.max(-e, 0), floor, W - 0.05]); // platform end beam
      for (const z of [W - 0.1, -W + 0.1]) iron.rod([e * L, floor + 0.95, z], [e * (L + P - 0.05), floor + 0.95, z], 0.016); // platform rails
      for (const z of [W - 0.1, -W + 0.1]) iron.rod([e * (L + P - 0.05), floor, z], [e * (L + P - 0.05), floor + 0.97, z], 0.018); // end posts
      iron.rod([e * (L + P - 0.05), floor + 0.95, W - 0.1], [e * (L + P - 0.05), floor + 0.95, 0.45], 0.016);
      iron.rod([e * (L + P - 0.05), floor + 0.95, -W + 0.1], [e * (L + P - 0.05), floor + 0.95, -0.45], 0.016);
    }
  }
  if (rods) {
    const needle = Math.max(0.6, centres * 0.32),
      low = truck - 0.42;
    if (!(low > 0.3)) throw railError(`Spec ${spec.id}: the truss rods would hang ${low.toFixed(3)} m over the rail; raise truckHeight.`);
    for (const e of [1, -1]) frame.box([e * needle - 0.07, truck - 0.18, -W + 0.1], [e * needle + 0.07, truck, W - 0.1]); // needle beams
    for (let k = 0; k < rods; k++) {
      const z = rodZ[k];
      const pts: V3[] = [[-L + 0.1, truck + 0.06, z], [-centres + 0.35, truck + 0.06, z], [-needle, low, z], [needle, low, z], [centres - 0.35, truck + 0.06, z], [L - 0.1, truck + 0.06, z]];
      for (let i = 0; i + 1 < pts.length; i++) iron.rod(pts[i], pts[i + 1], ROD);
      for (const e of [1, -1]) iron.box([e * needle - 0.03, low, z - 0.03], [e * needle + 0.03, truck - 0.18, z + 0.03]); // queen posts
      iron.box([-0.18, low - 0.03, z - 0.03], [0.18, low + 0.03, z + 0.03]); // turnbuckle
    }
  }

  const roofing: WearSubstrate = b.roofing === 'painted-wood' ? 'painted-wood' : 'canvas';
  const pieces: BodyPiece[] = [
    { name: 'carbody', geometry: shell[0].geometry(), lods: [shell[1].geometry()], material: { color: 'base', roughness: 0.55 }, substrate: 'painted-wood' },
    { name: 'roof', geometry: roof[0].geometry(), lods: [roof[1].geometry()], material: { color: 'roof', roughness: 0.9 }, substrate: roofing },
    { name: 'frame', geometry: frame.geometry(), material: { color: 'trim', roughness: 0.7 }, substrate: 'painted-wood', flex: true, bears: true },
    { name: 'trim', geometry: trim.geometry(), material: { color: 'trim', roughness: 0.5 }, substrate: 'painted-wood', detail: 'detail' },
    { name: 'glass', geometry: glass.geometry(), material: { color: 'glass', roughness: 0.08 }, substrate: 'glass', detail: 'detail' },
    { name: 'ironwork', geometry: iron.geometry(), material: { color: 'ironwork', roughness: 0.75, metalness: 0.2 }, substrate: 'bare-iron', detail: 'detail' },
  ];
  if (doors.indices.length) pieces.push({ name: 'doors', geometry: doors.geometry(), material: { color: 'base', roughness: 0.55 }, substrate: 'painted-wood', detail: 'detail' });

  // Sockets: left side (+z) ones are mirrored by the part uses.
  const ends = { front: 1, rear: -1 } as const;
  const sockets: Record<string, Socket> = {
    truck_front: { at: [centres, truck, 0] },
    truck_rear: { at: [-centres, truck, 0] },
    // Hung under the frame: seated up onto its underside (KB-KIT-OVERLAP1: its hangers stood 50 mm into the floor).
    brake_rigging: { at: [0, truck - 0.05, 0], face: [0, -1, 0] },
  };
  for (const [name, e] of Object.entries(ends)) {
    const xEnd = e * (L + P);
    sockets[`coupler_${name}`] = { at: [xEnd, truck - 0.02, 0], forward: [e, 0, 0], face: [e, 0, 0] };
    // A step hangs from the floor's underside by the side, as under a platform, so its hangers bear on the floor
    // (KB-RAILBODY-SOCKETS1: a closed end's stood 20 mm out from the side and 20 mm under the sills, touching nothing).
    sockets[`step_${name}`] = { at: [e * (L + P - 0.35), under, W - 0.05], forward: [e, 0, 0], face: [0, -1, 0] };
    // On the side wall's face (KB-RAILBODY-SOCKETS1: it stood 40 mm out, and across the corner post): clear of the
    // corner post, and on a car with windows below the belt rail, so both feet bear on the boards.
    sockets[`grab_${name}`] = { at: [e * (L - 0.45), passenger ? sillY - 0.11 - 0.3 : floor + 1.0, W], forward: [1, 0, 0], face: [0, 0, 1] };
    // A platform brake staff stands on the platform; a closed end's on the end wall, its wheel at the roof.
    sockets[`brake_${name}`] = P
      ? { at: [xEnd - e * 0.12, floor, W - 0.35], forward: [e, 0, 0], face: [0, 1, 0] }
      : { at: [e * (L + 0.08), eaves - 1.0, W - 0.35], forward: [e, 0, 0], face: [e, 0, 0] };
    // A marker lamp hangs on the end wall's face below the eaves, clear of the roof's hood over a platform
    // (KB-KIT-OVERLAP1: at 0.25 m under the eaves a 0.35 m lamp stood into the roof and 0.13 m into the wall).
    sockets[`lamp_${name}`] = { at: [e * (L + 0.02), eaves - 0.5, W - 0.12], forward: [e, 0, 0], face: [e, 0, 0] };
  }
  // The centre of the end walk section on the board (KB-RAILBODY-ROOFWALK1): an 8 ft section ending flush with the
  // board's end, so its ladder drops past the end of the car; before, it stood 0.3 m in and hung its ladder 1 m out.
  if (b.runningBoard ?? b.roof === 'gable')
    sockets.roof_walk = { at: [L + 0.05 - WALK_SECTION / 2, top + 0.04, 0], forward: [1, 0, 0], face: [0, 1, 0] };
  // On the curved roof the jack's flat base meets the roof's high side (KB-KIT-OVERLAP1: its low side stood in it).
  if (b.smokejack !== undefined) sockets.smokejack = { at: [b.smokejack, roofAt(0.35), 0.35], face: [0, 1, 0] };
  // Lettering panels lie on the bare wall: a passenger car's letterboard between the window heads and the plate, a
  // freight car's band and every number panel in the longest stretch of wall no door (shut or slid open along its
  // track) or window trim covers at that height. KB-KIT-OVERLAP1: the letterboard was forced 0.2 m tall over the
  // plate and roof, and the freight band and numbers ran behind the side doors, so trim, doors and roof crossed paint.
  const band = passenger ? { y: headY + 0.12, h: eaves - 0.14 - headY - 0.12 } : { y: floor + (eaves - floor) * 0.55, h: 0.45 };
  if (!(band.h > 0)) throw railError(`Spec ${spec.id}: the window heads at ${headY.toFixed(3)} m leave no letterboard under the ${eaves} m eaves; lower windowSill or windowHeight.`);
  const covers = openings.map((o) =>
    o.kind === 'door' ? { x0: o.x0 - 0.1, x1: 2 * o.x1 - o.x0 + 0.1, y0: floor - 0.12, y1: doorTop + 0.09 } : { x0: o.x0 - 0.05, x1: o.x1 + 0.05, y0: sillY - 0.05, y1: headY + 0.07 },
  );
  const clear = (y0: number, y1: number): [number, number] => {
    let best: [number, number] = [0, 0],
      at = -L + 0.4;
    for (const c of [...covers.filter((k) => k.y0 < y1 && k.y1 > y0).sort((a, b) => a.x0 - b.x0), { x0: L - 0.4, x1: Infinity }]) {
      const end = c.x1 === Infinity ? L - 0.4 : Math.min(c.x0 - 0.05, L - 0.4);
      if (end - at > best[1] - best[0]) best = [at, end];
      at = Math.max(at, c.x1 + 0.05);
    }
    if (!(best[1] - best[0] > 0.5)) throw railError(`Spec ${spec.id}: no stretch of bare wall for lettering between ${y0.toFixed(3)} and ${y1.toFixed(3)} m.`);
    return best;
  };
  const [b0, b1] = clear(band.y, band.y + band.h),
    numY = floor + 0.15,
    [n0, n1] = clear(numY, numY + 0.35),
    nw = Math.min(1.4, n1 - n0),
    nc = (n0 + n1) / 2; // float division: centred
  const panels = {
    letterboard_left: { origin: [b0, band.y, W] as V3, u: [b1 - b0, 0, 0] as V3, v: [0, band.h, 0] as V3 },
    letterboard_right: { origin: [b1, band.y, -W] as V3, u: [b0 - b1, 0, 0] as V3, v: [0, band.h, 0] as V3 },
    number_left: { origin: [nc - nw / 2, numY, W] as V3, u: [nw, 0, 0] as V3, v: [0, 0.35, 0] as V3 },
    number_right: { origin: [nc + nw / 2, numY, -W] as V3, u: [-nw, 0, 0] as V3, v: [0, 0.35, 0] as V3 },
  };
  return {
    pieces,
    sockets,
    panels,
    causes: { forward: [1, 0, 0], up: [0, 1, 0] },
    spec: railSpecOf(spec),
    report: { openings, pier },
  };
}

/** A circular-ish bow from (z0, y0) to (z1, y1), `n` segments: a quarter ellipse, flat at the top. */
function arc(z0: number, y0: number, z1: number, y1: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k <= n; k++) {
    const t = (k / n) * (Math.PI / 2); // float division: even steps
    out.push([z1 + (z0 - z1) * Math.cos(t), y0 + (y1 - y0) * Math.sin(t)]);
  }
  return out;
}

// ---- the rail spec -------------------------------------------------------------------------------------------------
const RANK = ['assumed', 'typical', 'geometry', 'measured'] as const;
/** Bounce the car rides at when its spec gives no suspension, Hz (assumed; see railSpecOf). */
export const RAIL_RIDE = Object.freeze({ passenger: 1.2, freight: 2.5 });
/** Secondary to primary series ratio 2 kp / ks of the Manchester Benchmarks coach (2 x 4,880 / 860 kN/m). */
const BENCH_RATIO = (2 * 4880) / 860; // float division: stiffness ratio

/**
 * The car's margo-rail-spec v2. Masses, pivots, wheelbase and wheel radius come from the spec's dims with their
 * provenance; `sprungMass` is the tare less bogies and wheelsets. Where the spec gives no conicity, suspension, brake
 * torque or centre height, they are `assumed` with their reasoning: the body bounces at RAIL_RIDE (passenger 1.2 Hz
 * near the 1.08 Hz of the Manchester Benchmarks coach, Iwnicki 1998, https://doi.org/10.1080/00423119808969454;
 * freight on stiff springs 2.5 Hz) with the benchmark's 2 kp / ks ratio, 25% (secondary) and 10% (primary) damping,
 * brakes that stop the empty car at 1 m/s^2, a 1 in 20 tread taper, and the centre of mass 45% of the way from floor
 * to eaves.
 */
export function railSpecOf(spec: RailVehicleSpec): RailSpecFile {
  const sources: Record<string, { title: string; url?: string }> = { generator: { title: '@margoengine/vehicles/rail: read off the generated body' } };
  for (const [k, s] of Object.entries(spec.sources)) sources[k] = { title: s.title, ...(s.url ? { url: s.url } : {}) };
  const dim = (k: string) => spec.dims[k] as SpecValue;
  const pass = (k: string, unit: string, value = dim(k).value): RailSpecValue => {
    const d = dim(k);
    if (d.kind === 'assumed') return { value: value as number, unit, kind: 'assumed', assumed: d.assumed as string };
    if (d.kind === 'geometry') return { value: value as number, unit, kind: 'geometry', source: 'generator', note: `read off ${d.from}` };
    return { value: value as number, unit, kind: d.kind, source: d.source as string };
  };
  const derived = (keys: readonly string[], value: number | number[], unit: string, working: string): RailSpecValue => {
    const kind = RANK[Math.min(...keys.map((k) => RANK.indexOf(dim(k).kind)))];
    if (kind === 'assumed') return { value, unit, kind, assumed: working };
    const from = [...new Set(keys.map((k) => (dim(k).kind === 'geometry' ? 'generator' : (dim(k).source as string))))];
    return { value, unit, kind, from, derived: working };
  };
  const num = (k: string) => dim(k).value as number;
  const tare = num('tareMass'),
    bogie = num('bogieMass'),
    axle = num('axleMass'),
    sprung = tare - 2 * (bogie + 2 * axle);
  if (!(sprung > 0)) throw railError(`Spec ${spec.id}: tareMass ${tare} kg is less than two trucks of ${bogie} kg with four wheelsets of ${axle} kg.`);
  const r = num('wheelRadius'),
    ride = RAIL_RIDE[spec.body.ride];
  const ks = ((2 * Math.PI * ride) ** 2 * sprung * (1 + BENCH_RATIO)) / (2 * BENCH_RATIO); // float division: series springs, 2 bogies
  const kp = (BENCH_RATIO * ks) / 2; // float division: per axle
  const own = (k: string, unit: string, value: number, reasoning: string): RailSpecValue => (spec.dims[k] ? pass(k, unit) : { value, unit, kind: 'assumed', assumed: reasoning });
  const values: Record<string, RailSpecValue> = {
    tareMass: pass('tareMass', 'kg'),
    sprungMass: derived(['tareMass', 'bogieMass', 'axleMass'], sprung, 'kg', `tareMass ${tare} - 2 x (bogieMass ${bogie} + 2 x axleMass ${axle})`),
    bogieMass: pass('bogieMass', 'kg'),
    axleMass: pass('axleMass', 'kg'),
    centreHeight: own('centreHeight', 'm', num('floorHeight') + 0.45 * (num('eavesHeight') - num('floorHeight')), 'the loaded wooden body centre of mass 45% of the way from floor to eaves (floor, sills and frame heavier than the roof)'),
    bogiePivots: derived(['truckCentres'], [num('truckCentres') / 2, -num('truckCentres') / 2], 'm', 'truckCentres / 2 either side of the car centre'),
    bogieWheelbase: pass('truckWheelbase', 'm'),
    wheelRadius: pass('wheelRadius', 'm'),
    driveTorque: { value: 0, unit: 'N m', kind: 'geometry', source: 'generator', note: 'an unpowered car' },
    conicity: own('conicity', '', 0.05, 'a new cast-iron wheel turned to a 1 in 20 tread taper'),
    secondaryStiffness: own('secondaryStiffness', 'N/m', ks, `the body bouncing at ${ride} Hz (${spec.body.ride}) on two trucks, secondary to primary as the Manchester Benchmarks coach (2 kp / ks = ${BENCH_RATIO.toFixed(2)})`),
    primaryStiffness: own('primaryStiffness', 'N/m', kp, 'the Manchester Benchmarks coach ratio to the secondary stiffness'),
    secondaryDamping: own('secondaryDamping', 'N s/m', 2 * 0.25 * Math.sqrt((ks * sprung) / 2), '25% of critical on the body share of each truck'),
    primaryDamping: own('primaryDamping', 'N s/m', 2 * 0.1 * Math.sqrt((kp * sprung) / 8), '10% of critical on each axle share of the body'),
  };
  values.brakeTorque = own('brakeTorque', 'N m', (tare / 4) * r, 'shoe brakes stopping the empty car at 1 m/s^2: tare x 1 m/s^2 shared by its 4 axles, times the wheel radius');
  const file: RailSpecFile = {
    format: 'margo-rail-spec',
    version: 2,
    statement: `Generated by @margoengine/vehicles/rail from ${spec.id}.vehicle.json; every value keeps the provenance of the dims it came from.`,
    gauge: pass('gauge', 'm'),
    sources,
    vehicles: { [spec.id]: { modelledOn: spec.modelledOn, values } },
  };
  // Fail closed: the spec must read and its car must pass the mass and bounce checks.
  const read = readRailSpec(file);
  read.car(spec.id);
  return file;
}
