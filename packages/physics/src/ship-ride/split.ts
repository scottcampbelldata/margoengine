// A ridden ship that breaks: when her hull girder fails at a station, her hull, her watertight spaces and her weight are
// cut there into two pieces, and `splitHull` (seakeeping/split.ts) starts each piece as the whole's rigid part at that
// instant, with its share of the floodwater, air and cargo, so mass, water, air, cargo, momentum and angular momentum
// balance across the break. From then on each piece floats, floods, trims and sinks on its own body, and its own girder
// is loaded from its own motion. Sources: J. K. Paik and A. K. Thayamballi, Ultimate Limit State Design of Steel-Plated
// Structures, Wiley, 2003, ch. 8 (a hull girder past its ultimate strength collapses at that section and the hull parts
// there); H. Goldstein, C. Poole and J. Safko, Classical Mechanics, 3rd ed., Addison-Wesley, 2002, ch. 5 (the parts'
// masses, first moments and inertias, each about its own centre plus m (|r|^2 E - r r^T), make up the whole's);
// C. G. J. Jacobi, Journal fuer die reine und angewandte Mathematik 30, 51-94, 1846, and G. H. Golub and C. F. Van Loan,
// Matrix Computations, 4th ed., Johns Hopkins, 2013, section 8.5 (a symmetric 3 x 3 inertia's principal axes by Jacobi
// rotations); P. Ruponen, Progressive Flooding of a Damaged Passenger Ship, doctoral thesis, Helsinki University of
// Technology, 2007 (water in a space stands level across gravity, so a cut space's water parts by the volume under that
// level on each side).
import type { WeightItem } from '../hull-girder/loads.js';
import { floodLevel } from '../hull-girder/loads.js';
import { Solid, cut } from '../decomposition/mesh.js';
import { volumeBelow, type Compartment, type Opening } from '../seakeeping/flooding.js';
import type { HullFloodedCompartment } from '../seakeeping/hull-params.js';
import type { HullPiece } from '../seakeeping/split.js';
import type { HullMesh, Vec3 } from '../seakeeping/wetted.js';

type Quat = [number, number, number, number];
type V3 = [number, number, number];

/** A point mass of a piece (kg, body frame): negative for cargo already lost through a breach when it broke. */
export interface PointMass {
  readonly mass: number;
  readonly at: Vec3;
}

/** How a piece's mass lies: its share of the ship's weight items, point masses, and the ship's roll radius. */
export interface MassModel {
  readonly items: readonly WeightItem[];
  readonly points: readonly PointMass[];
  /** The ship's roll radius of gyration, m: each item's own spread about its axis. */
  readonly roll: number;
}

/** Mass, centre (body frame) and inertia about that centre (row-major 3 x 3) of a mass model. */
export interface MassProperties {
  readonly mass: number;
  readonly centre: [number, number, number];
  readonly tensor: number[];
}

/**
 * The mass properties of `model`: each item a mass spread evenly along x from `from` to `to` at (y, z), with its own
 * spread of radius `roll` about its axis (half of it in y and half in z), and each point mass at its place.
 */
export function massProperties(model: MassModel): MassProperties {
  let mass = 0;
  const first: V3 = [0, 0, 0],
    second = new Array<number>(9).fill(0),
    k2 = model.roll * model.roll;
  const add = (m: number, at: readonly number[], own: readonly number[]) => {
    mass += m;
    for (let i = 0; i < 3; i++) first[i]! += m * at[i]!;
    const rr = at[0]! * at[0]! + at[1]! * at[1]! + at[2]! * at[2]!;
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) second[i * 3 + j]! += m * ((i === j ? rr : 0) - at[i]! * at[j]!) + (i === j ? own[i]! : 0);
  };
  for (const w of model.items) {
    const l = Math.abs(w.to - w.from),
      along = (w.mass * l * l) / 12;
    add(w.mass, [(w.from + w.to) / 2, w.y ?? 0, w.z ?? 0], [w.mass * k2, along + (w.mass * k2) / 2, along + (w.mass * k2) / 2]);
  }
  for (const p of model.points) add(p.mass, p.at, [0, 0, 0]);
  const centre: V3 = [first[0] / mass, first[1] / mass, first[2] / mass],
    rr = centre[0] * centre[0] + centre[1] * centre[1] + centre[2] * centre[2];
  // About its own centre: the parallel-axis theorem taken back.
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) second[i * 3 + j]! -= mass * ((i === j ? rr : 0) - centre[i]! * centre[j]!);
  return { mass, centre, tensor: second };
}

/** A model's items scaled to sum to `mass`. */
export function scaledItems(items: readonly WeightItem[], mass: number): WeightItem[] {
  const sum = items.reduce((s, w) => s + w.mass, 0);
  return items.map((w) => ({ ...w, mass: (w.mass * mass) / sum }));
}

/** The principal moments of a symmetric 3 x 3 tensor and the rotation of their axes (x, y, z, w), by Jacobi rotations. */
export function principalAxes(tensor: readonly number[]): { moments: [number, number, number]; frame: [number, number, number, number] } {
  const a = [...tensor],
    v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[1]! * a[1]! + a[2]! * a[2]! + a[5]! * a[5]!,
      scale = a[0]! * a[0]! + a[4]! * a[4]! + a[8]! * a[8]!;
    if (!(off > 1e-30 * scale)) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      const apq = a[p * 3 + q]!;
      if (apq === 0) continue;
      const theta = (a[q * 3 + q]! - a[p * 3 + p]!) / (2 * apq),
        t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)),
        c = 1 / Math.sqrt(t * t + 1),
        s = t * c;
      // A <- J^T A J, V <- V J, J the rotation in the (p, q) plane.
      for (let k = 0; k < 3; k++) {
        const akp = a[k * 3 + p]!,
          akq = a[k * 3 + q]!;
        a[k * 3 + p] = c * akp - s * akq;
        a[k * 3 + q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p * 3 + k]!,
          aqk = a[q * 3 + k]!;
        a[p * 3 + k] = c * apk - s * aqk;
        a[q * 3 + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k * 3 + p]!,
          vkq = v[k * 3 + q]!;
        v[k * 3 + p] = c * vkp - s * vkq;
        v[k * 3 + q] = s * vkp + c * vkq;
      }
    }
  }
  // The eigenvectors are V's columns; a right-handed frame keeps the rotation proper.
  const det =
    v[0]! * (v[4]! * v[8]! - v[5]! * v[7]!) - v[1]! * (v[3]! * v[8]! - v[5]! * v[6]!) + v[2]! * (v[3]! * v[7]! - v[4]! * v[6]!);
  if (det < 0) for (let k = 0; k < 3; k++) v[k * 3 + 2] = -v[k * 3 + 2]!;
  return { moments: [Math.max(0, a[0]!), Math.max(0, a[4]!), Math.max(0, a[8]!)], frame: quatOfMatrix(v) };
}

/** The quaternion of a rotation matrix (row-major), by Shepperd's method. */
function quatOfMatrix(m: readonly number[]): Quat {
  const r = (i: number, j: number) => m[i * 3 + j]!,
    trace = r(0, 0) + r(1, 1) + r(2, 2);
  let q: Quat;
  if (trace > 0) {
    const t = Math.sqrt(trace + 1) * 2;
    q = [(r(2, 1) - r(1, 2)) / t, (r(0, 2) - r(2, 0)) / t, (r(1, 0) - r(0, 1)) / t, t / 4];
  } else if (r(0, 0) > r(1, 1) && r(0, 0) > r(2, 2)) {
    const t = Math.sqrt(1 + r(0, 0) - r(1, 1) - r(2, 2)) * 2;
    q = [t / 4, (r(0, 1) + r(1, 0)) / t, (r(0, 2) + r(2, 0)) / t, (r(2, 1) - r(1, 2)) / t];
  } else if (r(1, 1) > r(2, 2)) {
    const t = Math.sqrt(1 + r(1, 1) - r(0, 0) - r(2, 2)) * 2;
    q = [(r(0, 1) + r(1, 0)) / t, t / 4, (r(1, 2) + r(2, 1)) / t, (r(0, 2) - r(2, 0)) / t];
  } else {
    const t = Math.sqrt(1 + r(2, 2) - r(0, 0) - r(1, 1)) * 2;
    q = [(r(0, 2) + r(2, 0)) / t, (r(1, 2) + r(2, 1)) / t, t / 4, (r(1, 0) - r(0, 1)) / t];
  }
  const n = Math.hypot(...q);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** A closed mesh cut by the plane x = `at`: its aft (x below) and fore parts, each closed by a cap, or null when it lies on one side. */
export function cutAt(mesh: HullMesh, at: number): [Solid, Solid] | null {
  const solid = new Solid(Float64Array.from(mesh.vertices), Uint32Array.from(mesh.indices), new Int32Array(mesh.indices.length / 3).fill(-1));
  return cut(solid, { normal: [1, 0, 0], offset: at }, 0);
}

/** A cut solid as a hull mesh. */
const asMesh = (s: Solid): HullMesh => ({ vertices: s.positions, indices: s.triangles });

/** The y and z extent and centre of a cut part's cap (its triangles cut from the plane). */
function capRectangle(s: Solid): { centre: [number, number]; width: number; height: number } | null {
  let ylo = Infinity,
    yhi = -Infinity,
    zlo = Infinity,
    zhi = -Infinity;
  for (let k = 0; k < s.cap.length; k++) {
    if (s.cap[k]! < 0) continue;
    for (let c = 0; c < 3; c++) {
      const v = s.triangles[k * 3 + c]! * 3;
      ylo = Math.min(ylo, s.positions[v + 1]!);
      yhi = Math.max(yhi, s.positions[v + 1]!);
      zlo = Math.min(zlo, s.positions[v + 2]!);
      zhi = Math.max(zhi, s.positions[v + 2]!);
    }
  }
  if (!(yhi > ylo && zhi > zlo)) return null;
  return { centre: [(ylo + yhi) / 2, (zlo + zhi) / 2], width: zhi - zlo, height: yhi - ylo };
}

/** The volume and centroid of a closed mesh. */
function volumeOf(mesh: HullMesh): { volume: number; centroid: V3 } {
  const moment: [number, number, number] = [0, 0, 0],
    volume = volumeBelow(mesh, [0, 1, 0], Infinity, moment);
  return { volume, centroid: [moment[0] / volume, moment[1] / volume, moment[2] / volume] };
}

/** A part of a ridden ship: its hull, spaces and openings (body frame), and how its mass lies. */
export interface PartShape {
  /** Its x range along the ship, body frame, m. */
  readonly from: number;
  readonly to: number;
  readonly mesh: HullMesh;
  readonly compartments: readonly Compartment[];
  /** The ship's compartment each of its compartments is (or is a part of), by index. */
  readonly origin: readonly number[];
  readonly openings: readonly Opening[];
  /** For each opening: shut until this part's girder breaks at the station nearest it (`girder: true`). */
  readonly bound: readonly boolean[];
  readonly mass: MassModel;
}

/** A part broken at `x`: the two pieces for `splitHull`, the whole as it hands them over, and the pieces' shapes. */
export interface PartBreak {
  /** The whole with its cut spaces as their parts (water, air and cargo shared out), for `splitHull`. */
  readonly hull: { readonly row: number; readonly mesh: HullMesh; readonly compartments: readonly Compartment[] };
  readonly contents: readonly HullFloodedCompartment[];
  /** The aft piece, then the fore. */
  readonly pieces: readonly [HullPiece, HullPiece];
  readonly shapes: readonly [PartShape, PartShape];
}

/**
 * Breaks `part` at `x` (body frame), its body at `centre` (its centre of mass now, body frame) and `up` (up in its body
 * frame, against gravity), with the hull solver's contents of its spaces: each space the plane cuts is cut too, its
 * water parted by the volume under its level on each side, its air by the free space left and its cargo by volume, and
 * each part gets the torn end as an opening to the sea. Openings go to the piece their centre is in; one whose space is
 * now in the other piece opens to the sea. `opened(k)` says whether opening k opens at this break (its girder seam
 * broke here); the rest of those bound to the girder stay shut until their piece breaks nearest them.
 */
export function breakPart(
  part: PartShape,
  row: number,
  x: number,
  centre: Vec3,
  up: Vec3,
  contents: readonly HullFloodedCompartment[],
  opened: (k: number) => boolean,
  boundOpening: (k: number) => boolean,
): PartBreak | null {
  const hull = cutAt(part.mesh, x);
  if (!hull) return null;
  // Each space whole to a side, or cut into its two parts.
  const spaces: Compartment[] = [],
    held: HullFloodedCompartment[] = [],
    origin: number[] = [],
    side: (0 | 1)[] = [],
    torn: (ReturnType<typeof capRectangle> | null)[] = [],
    // The index in `spaces` of each of the part's compartments on each side, or -1.
    where: [number, number][] = [];
  part.compartments.forEach((c, k) => {
    const into = cutAt(c.mesh, x),
      now = contents[k]!;
    if (!into) {
      let lo = Infinity;
      for (let i = 0; i < c.mesh.vertices.length; i += 3) lo = Math.min(lo, c.mesh.vertices[i]!);
      const s: 0 | 1 = lo >= x ? 1 : 0;
      where.push(s ? [-1, spaces.length] : [spaces.length, -1]);
      spaces.push(c);
      held.push(now);
      origin.push(part.origin[k]!);
      side.push(s);
      torn.push(null);
      return;
    }
    const permeability = c.permeability ?? 0.95,
      parts = into.map(asMesh),
      volumes = parts.map((m) => volumeOf(m).volume),
      whole = volumes[0]! + volumes[1]!,
      level = floodLevel(c.mesh, up, now.waterVolume, permeability),
      aftWater = Math.min(now.waterVolume, permeability * volumeBelow(parts[0]!, up, level)),
      water = [aftWater, now.waterVolume - aftWater],
      free = volumes.map((v, s) => Math.max(0, permeability * v - water[s]!)),
      freeSum = free[0]! + free[1]!,
      airShare = freeSum > 0 ? free.map((f) => f / freeSum) : volumes.map((v) => v / whole),
      cargoShare = volumes.map((v) => v / whole);
    const pair: [number, number] = [-1, -1];
    for (const s of [0, 1] as const) {
      pair[s] = spaces.length;
      spaces.push({
        ...c,
        mesh: parts[s]!,
        water: water[s]!,
        ...(c.cargo ? { cargo: { ...c.cargo, mass: c.cargo.mass * cargoShare[s]! } } : {}),
      });
      held.push({ ...now, waterVolume: water[s]!, airMass: now.airMass * airShare[s]!, cargoMass: now.cargoMass * cargoShare[s]! });
      origin.push(part.origin[k]!);
      side.push(s);
      torn.push(capRectangle(into[s]!));
    }
    where.push(pair);
  });

  // The pieces' mass: the part's items and points cut at x, and the cargo already lost from each space taken off where
  // the hull solver held it (the space's centroid), as splitHull takes it off the whole.
  const clip = (w: WeightItem, s: 0 | 1): WeightItem | null => {
    const lo = Math.min(w.from, w.to),
      hi = Math.max(w.from, w.to);
    if (hi === lo) return (lo < x ? 0 : 1) === s ? w : null;
    const a = s ? Math.max(lo, x) : lo,
      b = s ? hi : Math.min(hi, x);
    if (!(b > a)) return null;
    return { ...w, mass: (w.mass * (b - a)) / (hi - lo), from: a, to: b };
  };
  const lost: PointMass[][] = [[], []];
  spaces.forEach((c, k) => {
    const gone = (c.cargo?.mass ?? 0) - held[k]!.cargoMass;
    if (gone > 0) lost[side[k]!]!.push({ mass: -gone, at: volumeOf(c.mesh).centroid });
  });
  const models = ([0, 1] as const).map(
    (s): MassModel => ({
      items: part.mass.items.map((w) => clip(w, s)).filter((w): w is WeightItem => w !== null),
      points: [...part.mass.points.filter((p) => (p.at[0] < x ? 0 : 1) === s), ...lost[s]!],
      roll: part.mass.roll,
    }),
  );
  const whole = massProperties(part.mass),
    // The body's centre less the model's: a list given by hand moves the centre across; every piece moves with it.
    shift = [0, 1, 2].map((k) => centre[k]! - whole.centre[k]!);

  // Openings: to the piece their centre is in, by that piece's own space indices.
  const pieceOpenings: Opening[][] = [[], []],
    pieceBound: boolean[][] = [[], []];
  const local = (s: 0 | 1) => {
    const map = new Map<number, number>();
    spaces.forEach((_, k) => {
      if (side[k] === s) map.set(k, map.size);
    });
    return map;
  };
  const locals = [local(0), local(1)];
  part.openings.forEach((o, k) => {
    const s: 0 | 1 = o.centre[0] < x ? 0 : 1,
      at = (c: number | 'outside') => (c === 'outside' ? -1 : where[c]![s]!),
      from = at(o.from),
      to = at(o.to);
    const { girderJoint: _joint, opens: _opens, ...free } = o,
      open = opened(k),
      shut = !open && (boundOpening(k) || o.girderJoint !== undefined),
      // Opened by this break: open from now on. Still bound to a girder: shut until its piece breaks nearest it.
      rest: Omit<Opening, 'from' | 'to'> = open ? free : shut ? { ...free, opens: Infinity } : o;
    const own = (c: number) => locals[s]!.get(c)!,
      into = (c: number) => (c < 0 ? ('outside' as const) : own(c));
    if (from >= 0) pieceOpenings[s]!.push({ ...rest, from: own(from), to: into(to) });
    else if (to >= 0)
      pieceOpenings[s]!.push({
        ...rest,
        from: own(to),
        to: 'outside',
        normal: [-o.normal[0], -o.normal[1], -o.normal[2]],
      });
    else return;
    pieceBound[s]!.push(shut);
  });
  // Each cut space's torn end opens to the sea.
  spaces.forEach((_, k) => {
    const rect = torn[k];
    if (!rect) return;
    const s = side[k]!;
    pieceOpenings[s]!.push({
      from: locals[s]!.get(k)!,
      to: 'outside',
      centre: [x, rect.centre[0], rect.centre[1]],
      normal: [s ? -1 : 1, 0, 0],
      axis: [0, 0, 1],
      width: rect.width,
      height: rect.height,
    });
    pieceBound[s]!.push(false);
  });

  const lo = part.from,
    hi = part.to;
  const shapes = ([0, 1] as const).map(
    (s): PartShape => ({
      from: s ? x : lo,
      to: s ? hi : x,
      mesh: asMesh(hull[s]!),
      compartments: spaces.filter((_, k) => side[k] === s),
      origin: origin.filter((_, k) => side[k] === s),
      openings: pieceOpenings[s]!,
      bound: pieceBound[s]!,
      mass: models[s]!,
    }),
  ) as [PartShape, PartShape];
  const pieces = shapes.map((shape, s): HullPiece => {
    const m = massProperties(shape.mass),
      axes = principalAxes(m.tensor);
    return {
      mesh: shape.mesh,
      mass: m.mass,
      centerOfMass: [m.centre[0] + shift[0]!, m.centre[1] + shift[1]!, m.centre[2] + shift[2]!],
      principalInertia: axes.moments,
      inertiaFrame: axes.frame,
      compartments: spaces.map((_, k) => k).filter((k) => side[k] === s),
      openings: shape.openings,
    };
  }) as [HullPiece, HullPiece];
  return { hull: { row, mesh: part.mesh, compartments: spaces }, contents: held, pieces, shapes };
}
