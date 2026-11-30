// A hull that breaks into pieces (SEA-10, the Fitzgerald film lane, G1): one hull's body and its flooding become several
// bodies, each taking its share of the water, the air, the cargo and the motion, with the ledgers of all of them balanced.
//
// At the instant of a break the pieces are the whole's rigid parts, so each moves as the whole did there (Euler's rigid
// body kinematics): its centre of mass at v + w x (c_i - c), turning at w. Their masses and first moments sum to the
// whole's, and their inertias about the whole's centre (each about its own, plus m_i (|r|^2 E - r r^T) by the parallel-axis
// theorem) sum to the whole's: then the linear momentum m v and the angular momentum I w + m c x v are the same before and
// after (Goldstein, Poole and Safko, *Classical Mechanics*, 3rd ed., Addison-Wesley, 2002, ch. 5). Each compartment goes whole to
// one piece with its accepted water, air and remaining cargo, so those sum exactly. The pieces' masses include their cargo
// still aboard; cargo already lost through a breach belongs to neither.

import { floodError } from './flood-errors.js';
import { type Compartment, type Opening, volumeBelow } from './flooding.js';
import type { Hull, HullFloodedCompartment } from './hull-params.js';
import type { HullMesh, Vec3 } from './wetted.js';

type Quat = readonly [number, number, number, number];

/** A rigid body's motion and mass, as a `PhysicsBody` gives them. */
export interface HullSplitBody {
  /** Body origin, world, m, and its rotation (x, y, z, w). */
  readonly position: Vec3;
  readonly rotation: Quat;
  /** Its centre of mass's velocity (world, m/s) and its spin (world, rad/s). */
  readonly linearVelocity: Vec3;
  readonly angularVelocity: Vec3;
  /** Its mass (kg), centre of mass (body frame, m), principal inertia (kg m^2) and the frame of those axes in the body. */
  readonly mass: number;
  readonly centerOfMass: Vec3;
  readonly principalInertia: Vec3;
  readonly inertiaFrame: Quat;
}

/** One piece of a hull that breaks: its shape, its mass, and which of the whole's compartments it keeps. */
export interface HullPiece {
  /** Its closed hull mesh in the whole's body frame. */
  readonly mesh: HullMesh;
  /** Its mass with its cargo aboard (kg), centre of mass (whole's body frame), principal inertia about it and its frame. */
  readonly mass: number;
  readonly centerOfMass: Vec3;
  readonly principalInertia: Vec3;
  readonly inertiaFrame?: Quat;
  /** The whole's compartments it keeps, by index; each compartment goes to exactly one piece. */
  readonly compartments: readonly number[];
  /** Its openings, `from` and `to` naming its own compartments in the order of `compartments` (the torn end, a vent). */
  readonly openings?: readonly Opening[];
}

/** A piece's start: its hull (give it a `row`), the body to make for it, and how it moves. */
export interface HullSplitPiece {
  /** Its hull, the compartments carrying their accepted water, air and cargo. Add the new body's `row`. */
  readonly hull: Omit<Hull, 'row'>;
  /** Its body: the whole's pose, the piece's mass properties in that frame. */
  readonly position: Vec3;
  readonly rotation: Quat;
  readonly mass: number;
  readonly centerOfMass: Vec3;
  readonly principalInertia: Vec3;
  readonly inertiaFrame: Quat;
  /** Its centre of mass's velocity and its spin, world. */
  readonly linearVelocity: Vec3;
  readonly angularVelocity: Vec3;
}

/** What the split moved: each quantity summed over the whole before and over the pieces after. */
export interface HullSplitLedger {
  /** kg: the whole's mass less its lost cargo, and the pieces'. */
  readonly mass: readonly [number, number];
  /** m^3 of floodwater, kg of air, kg of cargo aboard. */
  readonly water: readonly [number, number];
  readonly air: readonly [number, number];
  readonly cargo: readonly [number, number];
  /** kg m/s, world. */
  readonly momentum: readonly [Vec3, Vec3];
  /** kg m^2/s about the world's origin. */
  readonly angularMomentum: readonly [Vec3, Vec3];
}

/** The pieces' starts and the ledger. */
export interface HullSplit {
  readonly pieces: readonly HullSplitPiece[];
  readonly ledger: HullSplitLedger;
}

/** Relative tolerance of the mass, centre and inertia balance: the rigid kernel holds a body's mass properties in float32. */
const BALANCE = 1e-6;

function rotate(q: Quat, v: Vec3): [number, number, number] {
  const [x, y, z, w] = q,
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

function vec(f: (k: number) => number): [number, number, number] {
  return [f(0), f(1), f(2)];
}

function cross(a: Vec3, b: Vec3): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** The inertia tensor (row-major 3 by 3, world) of principal moments `d` along the axes of frame `q`. */
function tensor(d: Vec3, q: Quat): number[] {
  const axes = [rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1])],
    t = new Array<number>(9).fill(0);
  for (let k = 0; k < 3; k++)
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) t[i * 3 + j]! += d[k]! * axes[k]![i]! * axes[k]![j]!;
  return t;
}

/** Adds m (|r|^2 E - r r^T) to `t`: the parallel-axis term of a mass m at r from the axis point. */
function shift(t: number[], m: number, r: Vec3): void {
  const rr = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) t[i * 3 + j]! += m * ((i === j ? rr : 0) - r[i]! * r[j]!);
}

function times(t: readonly number[], w: Vec3): [number, number, number] {
  return vec((i) => t[i * 3]! * w[0] + t[i * 3 + 1]! * w[1] + t[i * 3 + 2]! * w[2]);
}

function finite(v: readonly number[] | undefined, n: number): boolean {
  return v?.length === n && v.every(Number.isFinite);
}

/**
 * Breaks `hull` (its body `body`, its accepted compartments `contents` from `HullSolver.floodedCompartments`) into
 * `pieces`. The pieces' masses, centres and inertias must make up the whole's (less the cargo it has lost) within 1e-6 (the kernel holds them in float32);
 * each compartment goes to one piece. Remove the whole's body and hull, make a body for each piece with what it returns
 * (`physics.addBody` then `setMassProperties`), and pass the pieces' hulls, with their rows, to a new `HullSolver`.
 * @throws MargoError `unsupported` for pieces that do not make up the whole, a compartment given to none or two, or
 * contents that are not the hull's.
 */
export function splitHull(
  hull: Hull,
  body: HullSplitBody,
  contents: readonly HullFloodedCompartment[],
  pieces: readonly HullPiece[],
): HullSplit {
  const compartments = hull.compartments ?? [];
  if (contents.length !== compartments.length)
    throw floodError(
      'unsupported',
      `The hull has ${compartments.length} compartments and ${contents.length} contents; pass HullSolver.floodedCompartments(row).`,
    );
  if (
    !(body.mass > 0) ||
    ![body.position, body.linearVelocity, body.angularVelocity, body.centerOfMass, body.principalInertia].every((v) =>
      finite(v, 3),
    ) ||
    !finite(body.rotation, 4) ||
    !finite(body.inertiaFrame, 4)
  )
    throw floodError('unsupported', 'Pass the whole hull body: a positive mass and finite pose, motion and inertia.');
  if (pieces.length < 2) throw floodError('unsupported', 'Split a hull into two pieces or more.');
  const owner = new Array<number>(compartments.length).fill(-1);
  pieces.forEach((piece, p) => {
    if (
      !(piece.mass > 0) ||
      !finite(piece.centerOfMass, 3) ||
      !finite(piece.principalInertia, 3) ||
      piece.principalInertia.some((d) => !(d >= 0)) ||
      (piece.inertiaFrame !== undefined && !finite(piece.inertiaFrame, 4))
    )
      throw floodError('unsupported', `Piece ${p} needs a positive mass and a finite centre and inertia of 0 or more.`);
    for (const c of piece.compartments) {
      if (!Number.isInteger(c) || c < 0 || c >= compartments.length || owner[c] !== -1)
        throw floodError(
          'unsupported',
          `Piece ${p} names compartment ${c}; give each of the hull's ${compartments.length} compartments to one piece.`,
        );
      owner[c] = p;
    }
  });
  if (owner.includes(-1))
    throw floodError(
      'unsupported',
      `Compartment ${owner.indexOf(-1)} goes to no piece; give it to the piece holding it.`,
    );

  // The whole now: the rigid body less the cargo already lost through its breaches, which the hull solver holds as an
  // upward weight on it (its share of each compartment taken at the compartment's centroid).
  const q = body.rotation,
    rigid = body.centerOfMass,
    w = body.angularVelocity,
    whole = tensor(body.principalInertia, multiply(q, body.inertiaFrame)),
    gone = compartments.map((c, i) => (c.cargo?.mass ?? 0) - contents[i]!.cargoMass),
    lost = gone.reduce((sum, m) => sum + m, 0),
    mass = body.mass - lost,
    firstMoment: [number, number, number] = [rigid[0] * body.mass, rigid[1] * body.mass, rigid[2] * body.mass];
  if (!(mass > 0))
    throw floodError(
      'unsupported',
      `The hull's cargo lost (${lost} kg) is its whole mass; pass the body it is held on.`,
    );
  compartments.forEach((c, i) => {
    if (!(gone[i]! > 0)) return;
    const moment: [number, number, number] = [0, 0, 0],
      volume = volumeBelow(c.mesh, [0, 1, 0], Infinity, moment),
      at = vec((k) => moment[k]! / volume);
    for (let k = 0; k < 3; k++) firstMoment[k]! -= gone[i]! * at[k]!;
    shift(
      whole,
      -gone[i]!,
      rotate(
        q,
        vec((k) => at[k]! - rigid[k]!),
      ),
    );
  });
  const centre = vec((k) => firstMoment[k]! / mass),
    moved = rotate(
      q,
      vec((k) => centre[k]! - rigid[k]!),
    );
  // About the remaining mass's own centre (the parallel-axis theorem taken back), moving as the rigid body does there.
  shift(whole, -mass, moved);
  const v = vec((k) => cross(w, moved)[k]! + body.linearVelocity[k]!),
    origin = vec((k) => rotate(q, centre)[k]! + body.position[k]!),
    sumMass = pieces.reduce((sum, p) => sum + p.mass, 0),
    first = vec((k) => pieces.reduce((sum, p) => sum + p.mass * p.centerOfMass[k]!, 0) / sumMass),
    made = new Array<number>(9).fill(0);
  if (!(Math.abs(sumMass - mass) <= BALANCE * mass))
    throw floodError(
      'unsupported',
      `The pieces weigh ${sumMass} kg and the hull ${mass} kg with its lost cargo taken off; make the pieces' masses its.`,
    );
  const scale = Math.max(...pieces.map((p) => Math.hypot(...p.centerOfMass.map((c, k) => c - centre[k]!))), 1);
  if (!(Math.hypot(...first.map((c, k) => c - centre[k]!)) <= BALANCE * scale))
    throw floodError(
      'unsupported',
      `The pieces' centre of mass is ${first.join(', ')} and the hull's ${centre.join(', ')}; move the pieces' centres to make it up.`,
    );
  const offsets = pieces.map((p) =>
    rotate(
      q,
      vec((k) => p.centerOfMass[k]! - centre[k]!),
    ),
  );
  pieces.forEach((p, i) => {
    const t = tensor(p.principalInertia, multiply(q, p.inertiaFrame ?? [0, 0, 0, 1]));
    shift(t, p.mass, offsets[i]!);
    for (let k = 0; k < 9; k++) made[k]! += t[k]!;
  });
  const size = Math.max(...[0, 4, 8].map((k) => Math.abs(whole[k]!)), 1e-300);
  if (made.some((value, k) => !(Math.abs(value - whole[k]!) <= BALANCE * size)))
    throw floodError(
      'unsupported',
      "The pieces' inertias about the hull's centre do not make up the hull's; take each about its own centre in the hull's frame.",
    );

  const out = pieces.map((p, i): HullSplitPiece => {
    const keep = p.compartments.map((c): Compartment => {
      const was = compartments[c]!,
        held = contents[c]!;
      return {
        ...was,
        water: held.waterVolume,
        air: held.airMass,
        ...(was.cargo ? { cargo: { ...was.cargo, mass: held.cargoMass } } : {}),
      };
    });
    const { compartments: _whole, openings: _openings, row: _row, ...rest } = hull;
    return {
      hull: { ...rest, mesh: p.mesh, compartments: keep, ...(p.openings ? { openings: p.openings } : {}) },
      position: vec((k) => body.position[k]!),
      rotation: [...q] as Quat,
      mass: p.mass,
      centerOfMass: vec((k) => p.centerOfMass[k]!),
      principalInertia: vec((k) => p.principalInertia[k]!),
      inertiaFrame: [...(p.inertiaFrame ?? [0, 0, 0, 1])] as Quat,
      linearVelocity: vec((k) => cross(w, offsets[i]!)[k]! + v[k]!),
      angularVelocity: vec((k) => w[k]!),
    };
  });

  const momentum = (m: number, u: Vec3): Vec3 => vec((k) => m * u[k]!),
    angular = (spin: Vec3, inertia: number[], m: number, at: Vec3, u: Vec3): Vec3 =>
      vec((k) => times(inertia, spin)[k]! + m * cross(at, u)[k]!),
    sum = (vs: Vec3[]): Vec3 => vec((k) => vs.reduce((s, x) => s + x[k]!, 0)),
    total = (key: 'waterVolume' | 'airMass' | 'cargoMass', list: readonly HullFloodedCompartment[]) =>
      list.reduce((s, c) => s + c[key], 0),
    after = out.flatMap((p) =>
      p.hull.compartments!.map((c) => ({ waterVolume: c.water!, airMass: c.air!, cargoMass: c.cargo?.mass ?? 0 })),
    );
  const ledger: HullSplitLedger = {
    mass: [mass, sumMass],
    water: [total('waterVolume', contents), total('waterVolume', after)],
    air: [total('airMass', contents), total('airMass', after)],
    cargo: [total('cargoMass', contents), total('cargoMass', after)],
    momentum: [momentum(mass, v), sum(out.map((p) => momentum(p.mass, p.linearVelocity)))],
    angularMomentum: [
      angular(w, whole, mass, origin, v),
      sum(
        out.map((p, i) => {
          const t = tensor(p.principalInertia, multiply(q, p.inertiaFrame));
          return angular(
            w,
            t,
            p.mass,
            vec((k) => offsets[i]![k]! + origin[k]!),
            p.linearVelocity,
          );
        }),
      ),
    ],
  };
  return { pieces: out, ledger };
}

/** The product of two unit quaternions (x, y, z, w): a then b in b's frame. */
function multiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
