// The blast as a solver of the physics framework (FIRE-04): it reads an ExplosionSolver's `explosions` field (FIRE-05) and,
// for every charge gone off, loads the rigid bodies the blast reaches. Each body takes, over each step, the reflected
// positive-phase impulse that arrives in it (the closed-form Friedlander integral between the step's start and end, so a
// step's length does not change the total), times its box's area seen from the charge, along the line from the charge, at
// its box's centre, through `bodyImpulses`; a breakable target takes the same impulse as an impact. `pressureAt` gives the
// overpressure anywhere at any time for sound and camera shake (SOUND-01, PA-66). A structure (BREAK-02) that publishes its
// exposed faces in a `'<id>:faces'` field has those bodies loaded face by face instead (face-load.ts), and reads each face's
// load back from the blast's `'<id>:faceLoads'` field.
import type { Vec3 } from '@margoengine/math';
import { MargoError } from '@margoengine/math/errors';
import { atan2, hypot, pow } from '@margoengine/math/pinned';
import type { Physics } from '../physics.js';
import type {
  FieldDescriptor,
  Port,
  RateLevel,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import { rateOf } from '../world/solver.js';
import { BODIES_FIELD, BODY_IMPULSES_FIELD, BODY_WORDS, IMPULSE_WORDS } from '../world/solvers/rigid.js';
import {
  type Atmosphere,
  type BlastPoint,
  blastAt,
  machTransition,
  overpressureAt,
  reflectionCoefficient,
  scaledOverpressure,
  triplePointHeight,
} from './blast.js';
import { apertureTransmission } from './aperture.js';
import { colliderFaces } from './body-faces.js';
import {
  GROUND_LOAD_WORDS,
  type GroundLoadCharge,
  type GroundLoadGrid,
  groundLoad,
  groundLoadField,
} from './ground-load.js';
import { freeAirEquivalent } from './charge.js';
import { type FaceWave, faceImpulse, facePressure, faceWave } from './face-load.js';
import {
  type BentPath,
  echoArrival,
  MACH_ECHO,
  type Obstacle,
  pathOverGround,
  pathRoundBox,
  scaleBlast,
  shadowFactor,
  type Wall,
  wallImage,
} from './shield.js';
import { invalidExplosive } from './errors.js';
import {
  ENVELOPE_WORDS,
  envelopesField,
  fillRoom,
  INTERIOR_WORDS,
  type RoomVent,
  VENT_WORDS,
  ventsField,
} from './room.js';
import { EXPLOSION_WORDS, type ImpactTarget, pushesBodies } from './solver.js';

/** What a {@link BlastSolver} is made from. */
export interface BlastParams {
  /** The rigid world whose bodies the blast loads (the Physics the RigidSolver steps). */
  readonly physics: Physics;
  /** The air (default 101,325 Pa, 288.15 K). */
  readonly air?: Atmosphere;
  /** The side-on overpressure below which the blast is not applied, Pa (default 200: a window pane's tenth). */
  readonly threshold?: number;
  /**
   * What takes each body's blast impulse as an impact (the BreakableSolver in the same world, BREAK-01). The blast pushes
   * the body itself, so a BreakableWorld, whose `applyImpact` pushes too, is refused.
   */
  readonly breakables?: ImpactTarget;
  /** A body's drag coefficient in the blast wind, on its area seen from the charge (default 1, a front wall's). */
  readonly dragCoefficient?: number;
  /** Whether the negative phase pulls on the faces (default true). */
  readonly negativePhase?: boolean;
  /**
   * The ground's height, m, for a charge in the air: its blast reflects off the ground, as a Mach stem up to the triple point
   * and as a second, reflected wave above it (default 0; null for no ground).
   */
  readonly groundHeight?: number | null;
  /**
   * The terrain's height at (x, z), m, for shielding by hills and ridges (default none): a face behind a crest takes the
   * wave diffracted over it.
   */
  readonly terrain?: (x: number, z: number) => number;
}

/**
 * Words of a face in a structure's `'<id>:faces'` field (layout {@link FACE_LAYOUT}, f64): the body row it belongs to, its
 * centre's offset from the body's origin (3) and its outward unit normal (3), both in the body's own frame (that of
 * `PhysicsBody.position` and `rotation`, not the centre of mass), its area m^2, its envelope's id, the envelope's height H,
 * its width W across the blast and its depth along it, m. The blast places each face from its body's pose as it steps, so a
 * face moves with its body between the structure's steps. A row whose body row is below 0 is empty; one of area 0 loads
 * nothing but marks its body as the structure's (an element shielded inside it), which then takes no free-air box load
 * either.
 */
export const FACE_WORDS = 12;
/** The layout version of a faces field: 2 since 2026-11-30, the centre and normal in the body's frame (1: in the world's). */
export const FACE_LAYOUT = 2;

/** The error for a faces field the blast cannot read. */
function facesLayoutError(name: string, region: Region | undefined): MargoError {
  return region?.type === 'f64' && region.layout === 1
    ? invalidExplosive(
        `${name} is a faces field of layout 1 (centres and normals in world axes); write layout ${FACE_LAYOUT}: each face's centre offset and outward normal in its body's own frame (FACE_LAYOUT).`,
      )
    : invalidExplosive(
        `Add the structure that writes ${name} (f64, layout ${FACE_LAYOUT}) to the world before the BlastSolver.`,
      );
}
/**
 * Words of a face's load in the blast's `'<id>:faceLoads'` field (layout {@link FACE_LOAD_LAYOUT}, f64), one row per face
 * row of the faces fields in the order given: the net pressure at the step's end, Pa (positive inward); the inward impulse
 * so far, N s (applied to the face's body by the blast; layout 1, before 2026-11-29, held the step's alone, which a reader
 * polling once a frame undercounts when the blast steps faster than the frames); the world time the first wave reached
 * it, s (-1 before); and the highest pressure so far, Pa.
 */
export const FACE_LOAD_WORDS = 4;
/** The layout version of a face loads field. */
export const FACE_LOAD_LAYOUT = 2;

/** The descriptor of the `'<id>:faces'` field a structure with id `id` writes its exposed faces to. */
export function facesField(id: string): FieldDescriptor {
  return {
    name: `${id}:faces`,
    kind: 'surfaceSampleSet',
    quantity: 'face body row, centre, outward normal, area, envelope id, height, width and depth',
    unit: '1, m, 1, m^2, 1, m, m, m',
    centring: 'particle',
  };
}

/** What a {@link BlastSolver} is built with, beyond the explosions it reads. */
export interface BlastOptions {
  /** The faces fields of the structures it loads face by face (default none; see {@link facesField}). */
  readonly faces?: FieldDescriptor | readonly FieldDescriptor[];
  /**
   * Envelope ids (word 8 of the faces fields) whose fronts are sealed: walls whose edges the structure round them closes, so
   * the reflected wave is never relieved round them (a wall set in a larger front or between wing walls, as in a blast test
   * rig). Their faces toward the charge take the reflected pulse whole, its impulse the chart's (`faceWave`'s `sealed`).
   * Default none: every front clears round its envelope's edges (UFC 3-340-02's clearing time).
   */
  readonly unrelieved?: readonly number[];
  /**
   * Fill the structures' rooms through their openings (default false): each faces field's structure also writes
   * `envelopesField(id)` (its rooms' volumes) and `ventsField(id)` (its openings, open as they break), and its inner faces
   * (word 8 of a faces row -(envelope id + 1), the normal into the room) take the room's pressure outward. The air through
   * each opening is isentropic nozzle flow ({@link fillRoom}), driven by the outside load at it; the rooms' pressures are
   * the blast's `'<id>:interior'` field and {@link BlastSolver.interiorPressure}.
   */
  readonly rooms?: boolean;
  /**
   * Gather the blast over the ground (default none): on `grid`'s cells at their centres on the bed (`height(x, z)`,
   * default flat at 0), the peak side-on overpressure, peak dynamic pressure, dynamic-pressure impulse, first arrival and
   * the strongest wave's duration of every charge gone off ({@link groundLoad}, open field), as the blast's
   * `'<id>:ground-load'` field ({@link groundLoadField}, {@link GROUND_LOAD_WORDS} words a cell) and
   * {@link BlastSolver.groundLoadAt}: what strips and fells plants. Filled when a charge goes off, then settled.
   */
  readonly ground?: { readonly grid: GroundLoadGrid; readonly height?: (x: number, z: number) => number };
}

/** One face to load: its centre and outward normal, area, the H, W and depth that set its clearing and span, the
 * obstacle it belongs to (it does not shield itself), and its envelope's top for a rear wall (null for a free body). */
interface FaceSpec {
  readonly c: Vec3;
  readonly n: Vec3;
  readonly area: number;
  readonly H: number;
  readonly W: number;
  readonly depth: number;
  readonly own: number;
  readonly rearTop: number | null;
}

/** A charge going off: where, its free-air energy, whether on the ground, when, and the step's span. */
interface ChargeSpec {
  readonly src: Vec3;
  readonly energy: number;
  readonly surface: boolean;
  readonly time: number;
  readonly start: number;
  readonly end: number;
}

/** What stands in the blast's way: obstacles by owner (envelopes by id, bodies by -1 - row) and the walls that reflect. */
interface Scene {
  readonly obstacles: Map<number, Obstacle>;
  readonly walls: { env: number; wall: Wall }[];
}

/** A room: its envelope id, volume, m^3, and the box it fills (corners in its body's frame, and that body's pose). */
interface Room {
  readonly env: number;
  readonly volume: number;
  readonly box: {
    readonly lo: Vec3;
    readonly hi: Vec3;
    readonly at: Vec3;
    readonly q: readonly [number, number, number, number];
  } | null;
}

/** The vector (x, y, z) turned by the unit quaternion q = (x, y, z, w): v + 2 w (u x v) + 2 u x (u x v), u its vector part. */
function turn(q: readonly [number, number, number, number], x: number, y: number, z: number): Vec3 {
  const [qx, qy, qz, qw] = q,
    tx = 2 * (qy * z - qz * y),
    ty = 2 * (qz * x - qx * z),
    tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
}

// A room's box: a world point in its frame and back.
const intoBox = (box: NonNullable<Room['box']>, p: Vec3): Vec3 =>
  turn([-box.q[0], -box.q[1], -box.q[2], box.q[3]], p[0] - box.at[0], p[1] - box.at[1], p[2] - box.at[2]);
const outOfBox = (box: NonNullable<Room['box']>, p: Vec3): Vec3 => {
  const t = turn(box.q, p[0], p[1], p[2]);
  return [t[0] + box.at[0], t[1] + box.at[1], t[2] + box.at[2]];
};
/**
 * Refuses an envelopes field not in rows of {@link ENVELOPE_WORDS} (the 3-word rows before rooms had boxes among them),
 * or with a row whose vent count or body row is not a whole number or whose box is inside out on one axis only.
 */
function checkEnvelopes(name: string, words: Float64Array): void {
  if (words.length % ENVELOPE_WORDS !== 0)
    throw invalidExplosive(
      `${name} holds ${words.length} words, not rows of ${ENVELOPE_WORDS}: [envelope id, volume, vent count, body row, box least corner x y z, box greatest corner x y z] (the 3-word rows of before 2026-12 no longer load).`,
    );
  for (let r = 0; r < words.length; r += ENVELOPE_WORDS) {
    const count = words[r + 2]!,
      row = words[r + 3]!,
      size = [0, 1, 2].map((i) => words[r + 7 + i]! - words[r + 4 + i]!);
    if (!Number.isInteger(count) || count < 0 || !Number.isInteger(row) || row < -1)
      throw invalidExplosive(`Room ${r / ENVELOPE_WORDS} of ${name} needs a whole vent count and a body row of -1 or more; got ${count} and ${row}.`);
    if (size.some((d) => !Number.isFinite(d)) || (size.some((d) => d > 0) && !size.every((d) => d > 0)))
      throw invalidExplosive(`Room ${r / ENVELOPE_WORDS} of ${name} needs a box with extent on all three axes, or none (all six corner words equal); got sizes ${size.join(', ')}.`);
  }
}

// Whether a world point lies inside a room's box.
const inBox = (box: NonNullable<Room['box']>, p: Vec3): boolean => {
  const l = intoBox(box, p);
  return [0, 1, 2].every((i) => l[i]! >= box.lo[i]! && l[i]! <= box.hi[i]!);
};
// The box's axis an opening's normal runs along most.
const axisOf = (box: NonNullable<Room['box']>, normal: Vec3): number => {
  const m = turn([-box.q[0], -box.q[1], -box.q[2], box.q[3]], normal[0], normal[1], normal[2]).map(Math.abs);
  return m[0]! >= m[1]! && m[0]! >= m[2]! ? 0 : m[1]! >= m[2]! ? 1 : 2;
};

/** The area of the wall an opening with normal `normal` is cut in: the room's box across it, or a cube's face of its volume. */
function wallArea(room: Room, normal: Vec3): number {
  if (!room.box) return pow(room.volume, 2 / 3);
  const k = axisOf(room.box, normal),
    size = [0, 1, 2].map((i) => room.box!.hi[i]! - room.box!.lo[i]!);
  return size[(k + 1) % 3]! * size[(k + 2) % 3]!;
}

/** The highest order of the room echoes the shock through an opening reaches a face by (walls bounced off on the way). */
const ECHO_ORDER = 10;

/**
 * The image points of the face at `face` in the room's box for the wave from the opening at `vent` (normal `normal`), up
 * to {@link ECHO_ORDER} reflections off its walls (J. B. Allen and D. A. Berkley, "Image method for efficiently
 * simulating small-room acoustics", JASA 65, 1979), each with the turn that brings the path to its image back to the
 * way it meets the face. The opening's own wall is not an image plane for the wave leaving it (the opening radiates
 * into the room only, which the transmitted strength already holds), so its images there are those of the far wall's.
 * Coincident images (a face on a wall) are kept once.
 */
function roomEchoes(
  box: NonNullable<Room['box']>,
  face: Vec3,
  vent: Vec3,
  normal: Vec3,
): { point: Vec3; flip: ((d: Vec3) => Vec3) | null }[] {
  const f = intoBox(box, face),
    v = intoBox(box, vent),
    k = axisOf(box, normal);
  // Per axis: [coordinate, order] for each image up to ECHO_ORDER reflections. The images of a point x between walls lo
  // and hi (L apart) are lo + 2nL + (x - lo), n walls bounced off twice, and lo + 2nL - (x - lo), |2n - 1| walls.
  // Along the opening's axis a path leaves the opening's wall, so the first wall it meets (the mirror applied last) is
  // the far one: those images are x mirrored alternately in the two walls, the far wall outermost.
  const along = [0, 1, 2].map((i) => {
    const lo = box.lo[i]!,
      hi = box.hi[i]!,
      x = f[i]!,
      out: [number, number][] = [[x, 0]];
    if (i === k) {
      const near = Math.abs(v[i]! - lo) <= Math.abs(v[i]! - hi) ? lo : hi,
        far = near === lo ? hi : lo;
      for (let m = 1; m <= ECHO_ORDER; m++) {
        let y = x;
        for (let w = m; w >= 1; w--) y = 2 * (w % 2 === 1 ? far : near) - y;
        out.push([y, m]);
      }
      return out;
    }
    const l = hi - lo;
    for (let n = -ECHO_ORDER; n <= ECHO_ORDER; n++) {
      if (n !== 0 && 2 * Math.abs(n) <= ECHO_ORDER) out.push([lo + 2 * n * l + (x - lo), 2 * Math.abs(n)]);
      if (Math.abs(2 * n - 1) <= ECHO_ORDER) out.push([lo + 2 * n * l - (x - lo), Math.abs(2 * n - 1)]);
    }
    return out;
  });
  const size = Math.max(...[0, 1, 2].map((i) => box.hi[i]! - box.lo[i]!)),
    out: { point: Vec3; flip: ((d: Vec3) => Vec3) | null }[] = [],
    seen: Vec3[] = [];
  for (let order = 0; order <= ECHO_ORDER; order++)
    for (const [x, ox] of along[0]!)
      for (const [y, oy] of along[1]!)
        for (const [z, oz] of along[2]!) {
          if (ox! + oy! + oz! !== order) continue;
          const p: Vec3 = [x!, y!, z!];
          if (seen.some((s) => Math.abs(s[0] - p[0]) + Math.abs(s[1] - p[1]) + Math.abs(s[2] - p[2]) < 1e-9 * size)) continue;
          seen.push(p);
          const sign: Vec3 = [ox! % 2 ? -1 : 1, oy! % 2 ? -1 : 1, oz! % 2 ? -1 : 1];
          out.push({
            point: outOfBox(box, p),
            flip:
              order === 0
                ? null
                : (d: Vec3) => {
                    const l = intoBox({ ...box, at: [0, 0, 0] }, d);
                    return outOfBox({ ...box, at: [0, 0, 0] }, [l[0] * sign[0], l[1] * sign[1], l[2] * sign[2]]);
                  },
          });
        }
  return out;
}

/** Steps a positive phase is resolved into while a wave is on what the blast loads. */
const STEPS_A_PHASE = 8;

/** Slots of a charge and body's delivered impulse: a vector for the incident wave, one for the ground-reflected wave. */
const SLOTS = 6;

/** The work a step did. */
export interface BlastCounts {
  /** Body loads applied in all (one a body a charge a step that had impulse). */
  readonly loads: number;
  /** Face loads applied in all (one a face a charge a step that had impulse). */
  readonly faceLoads: number;
  /** Face waves worked out in all, direct, diffracted round an obstacle, and reflected off a wall (channelling). */
  readonly faceWaves: number;
  readonly shadowed: number;
  readonly reflections: number;
  /** The total impulse given to bodies so far, N s. */
  readonly impulse: number;
}

/** The air blast of explosions on the rigid bodies they reach. */
export class BlastSolver implements Solver<BlastParams> {
  private host: SolverHost | null = null;
  private physics: Physics | null = null;
  private air: Atmosphere = {};
  private threshold = 200;
  private breakables: ImpactTarget | null = null;
  private impulses: Region | null = null;
  /** The impulse per area each charge has delivered to each body so far, Pa s (charges by body rows). */
  private delivered: Region | null = null;
  private rows = 0;
  private drag = 1;
  private negative = true;
  private groundHeight: number | null = 0;
  private loads = 0;
  private faceCount = 0;
  private waveCount = 0;
  private shadowCount = 0;
  private reflectionCount = 0;
  private terrain: ((x: number, z: number) => number) | null = null;
  private total = 0;
  /** The faces fields read, and the face loads written (null without faces). */
  readonly facesFields: readonly FieldDescriptor[];
  readonly faceLoadsField: FieldDescriptor | null;
  private faceLoads: Region | null = null;
  /** The impulse each charge has delivered to each face so far, N s (charges by faces). */
  private faceDelivered: Region | null = null;
  private faceRows = 0;
  /** The envelopes whose fronts are sealed (`BlastOptions.unrelieved`). */
  private readonly unrelieved: ReadonlySet<number>;
  /** The rooms and openings read, and the rooms' pressures written (`BlastOptions.rooms`; empty and null without). */
  private readonly envelopeFields: readonly FieldDescriptor[];
  private readonly ventFields: readonly FieldDescriptor[];
  readonly interiorField: FieldDescriptor | null;
  /** Each room's envelope id, overpressure and rate; each opening's outside overpressure at the last step's end. */
  private interior: Region | null = null;
  private ventOutside: Region | null = null;
  private roomRows = 0;
  private ventRows = 0;
  /** The world time it has stepped to, s: its step level follows from it (`stableRate`). */
  private clock: Region | null = null;
  /** The blast over the ground (`BlastOptions.ground`; null without): its grid and bed, the field, and its cells. */
  private readonly ground: { readonly grid: GroundLoadGrid; readonly height: (x: number, z: number) => number } | null;
  readonly groundLoadField: FieldDescriptor | null;
  private groundLoads: Region | null = null;
  /** How many charges the ground load holds (it is refilled when another goes off). */
  private groundFired: Region | null = null;

  /**
   * @param explosions - the `explosionsField` of the ExplosionSolver whose charges make the blasts.
   * @param options - the structures' faces fields it loads face by face.
   */
  constructor(
    readonly explosions: FieldDescriptor,
    readonly id = 'blast',
    options: BlastOptions = {},
  ) {
    if (!explosions || explosions.kind !== 'particleSet' || !explosions.name.endsWith(':explosions'))
      throw invalidExplosive("A BlastSolver reads an ExplosionSolver's explosionsField; pass it.");
    const faces = options.faces === undefined ? [] : Array.isArray(options.faces) ? options.faces : [options.faces];
    for (const f of faces as readonly FieldDescriptor[])
      if (!f || f.kind !== 'surfaceSampleSet' || !f.name.endsWith(':faces'))
        throw invalidExplosive("faces must be structures' faces fields ('<id>:faces'); make them with facesField(id).");
    this.facesFields = faces as readonly FieldDescriptor[];
    const sealed = options.unrelieved ?? [];
    if (!(Array.isArray(sealed) && sealed.every((id) => Number.isInteger(id) && id >= 0)))
      throw invalidExplosive(
        `unrelieved is a list of envelope ids, whole numbers of 0 or more (word 8 of the faces fields); got ${JSON.stringify(options.unrelieved)}.`,
      );
    this.unrelieved = new Set(sealed);
    if (options.rooms && faces.length === 0)
      throw invalidExplosive('rooms fills the rooms of structures that publish faces; pass their faces fields too.');
    const structures = options.rooms ? faces.map((f) => (f as FieldDescriptor).name.slice(0, -':faces'.length)) : [];
    this.envelopeFields = structures.map(envelopesField);
    this.ventFields = structures.map(ventsField);
    this.interiorField = options.rooms
      ? {
          name: `${id}:interior`,
          kind: 'surfaceSampleSet',
          quantity: 'room envelope id, overpressure and its rate',
          unit: '1, Pa, Pa/s',
          centring: 'particle',
        }
      : null;
    if (options.ground !== undefined) {
      const { grid, height = () => 0 } = options.ground ?? ({} as NonNullable<BlastOptions['ground']>);
      if (typeof height !== 'function')
        throw invalidExplosive('ground.height is the bed height at (x, z), a function; leave it out for flat at 0.');
      groundLoad([], grid);
      this.ground = { grid, height };
      this.groundLoadField = groundLoadField(id);
    } else {
      this.ground = null;
      this.groundLoadField = null;
    }
    this.faceLoadsField =
      faces.length > 0
        ? {
            name: `${id}:faceLoads`,
            kind: 'surfaceSampleSet',
            quantity: 'face net pressure, inward impulse so far, arrival time and peak pressure',
            unit: 'Pa, N s, s, Pa',
            centring: 'particle',
          }
        : null;
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => this.stableLevel(),
      fields: [
        { field: this.explosions, access: 'read' },
        { field: BODIES_FIELD, access: 'read' },
        { field: BODY_IMPULSES_FIELD, access: 'accumulate' },
        ...this.facesFields.map((field) => ({ field, access: 'read' as const })),
        ...(this.faceLoadsField ? [{ field: this.faceLoadsField, access: 'write' as const }] : []),
        ...[...this.envelopeFields, ...this.ventFields].map((field) => ({ field, access: 'read' as const })),
        ...(this.interiorField ? [{ field: this.interiorField, access: 'write' as const }] : []),
        ...(this.groundLoadField ? [{ field: this.groundLoadField, access: 'write' as const }] : []),
      ],
    };
  }

  init(host: SolverHost, params: BlastParams): void {
    if (!params?.physics || typeof params.physics.intersectAabb !== 'function')
      throw invalidExplosive('A BlastSolver needs the Physics whose bodies it loads: world.add(blast, {physics}).');
    const threshold = params.threshold ?? 200;
    if (!(Number.isFinite(threshold) && threshold > 0))
      throw invalidExplosive(`Blast threshold must be a finite number of pascals above 0; got ${threshold}.`);
    if (params.breakables !== undefined && typeof params.breakables?.applyImpact !== 'function')
      throw invalidExplosive('breakables must have applyImpact(point, impulse), as a BreakableSolver does.');
    // The blast delivers every load through bodyImpulses; a target that pushes as well would count it twice.
    if (pushesBodies(params.breakables))
      throw invalidExplosive(
        'breakables is a BreakableWorld, whose applyImpact pushes the body on top of the blast: give the BreakableSolver in the same world instead.',
      );
    // Check the air now, with its fix.
    blastAt(1, 1, params.air ?? {});
    this.physics = params.physics;
    this.air = params.air ?? {};
    this.threshold = threshold;
    this.breakables = params.breakables ?? null;
    this.host = host;
    this.rows = host.bodyRows();
    this.impulses = host.allocate('blast-impulses', this.rows * IMPULSE_WORDS * 8, 'f64', 1);
    // The charges are the explosions field's rows, so the explosive solver goes into the world first.
    const port = host.port(this.explosions.name);
    if (!port)
      throw invalidExplosive(
        'Add the ExplosionSolver to the world before the BlastSolver that reads its explosions field.',
      );
    const charges = Math.floor(port.region.byteLength / 8 / EXPLOSION_WORDS);
    this.delivered = host.allocate('blast-delivered', Math.max(1, charges * this.rows * SLOTS) * 8, 'f64', 1);
    this.clock = host.allocate('blast-clock', 8, 'f64', 1);
    if (this.ground) {
      const { columns, rows } = this.ground.grid;
      this.groundLoads = host.allocate('blast-ground-load', columns * rows * GROUND_LOAD_WORDS * 8, 'f64', 1);
      this.groundFired = host.allocate('blast-ground-fired', 8, 'f64', 1);
      groundLoad([], this.ground.grid, this.ground.height, this.air, this.groundView());
    }
    const drag = params.dragCoefficient ?? 1;
    if (!(Number.isFinite(drag) && drag >= 0))
      throw invalidExplosive(`Drag coefficient must be a finite number of 0 or more; got ${drag}.`);
    this.drag = drag;
    this.negative = params.negativePhase ?? true;
    const ground = params.groundHeight === undefined ? 0 : params.groundHeight;
    if (ground !== null && !Number.isFinite(ground))
      throw invalidExplosive(`Ground height must be a finite number of metres, or null for none; got ${ground}.`);
    this.groundHeight = ground;
    if (params.terrain !== undefined && typeof params.terrain !== 'function')
      throw invalidExplosive('terrain must be a function (x, z) => height in metres.');
    this.terrain = params.terrain ?? null;
    // One face load row a face row of every faces field, in order.
    let faceRows = 0;
    for (const field of this.facesFields) {
      const facePort = host.port(field.name);
      if (!facePort || facePort.region.type !== 'f64' || facePort.region.layout !== FACE_LAYOUT)
        throw facesLayoutError(field.name, facePort?.region);
      faceRows += Math.floor(facePort.region.byteLength / 8 / FACE_WORDS);
    }
    this.faceRows = faceRows;
    if (this.faceLoadsField) {
      this.faceLoads = host.allocate(
        'blast-face-loads',
        Math.max(1, faceRows) * FACE_LOAD_WORDS * 8,
        'f64',
        FACE_LOAD_LAYOUT,
      );
      new Float64Array(host.memory.buffer, this.faceLoads.byteOffset, this.faceLoads.byteLength / 8).fill(-1);
      const loads = new Float64Array(host.memory.buffer, this.faceLoads.byteOffset, this.faceLoads.byteLength / 8);
      for (let i = 0; i < loads.length; i += FACE_LOAD_WORDS) {
        loads[i] = 0;
        loads[i + 1] = 0;
        loads[i + 3] = 0;
      }
      this.faceDelivered = host.allocate('blast-face-delivered', Math.max(1, charges * faceRows) * 8, 'f64', 1);
    }
    if (this.interiorField) {
      // One interior row a room of every envelopes field, in order; one outside pressure an opening.
      let rooms = 0,
        vents = 0;
      const ids: number[] = [];
      for (const [i, field] of this.envelopeFields.entries()) {
        const room = host.port(field.name)?.region,
          vent = host.port(this.ventFields[i]!.name)?.region;
        if (!room || room.type !== 'f64' || room.layout !== 1 || !vent || vent.type !== 'f64' || vent.layout !== 1)
          throw invalidExplosive(
            `Add the structure that writes ${field.name} and ${this.ventFields[i]!.name} (f64, layout 1) to the world before the BlastSolver, or leave rooms off.`,
          );
        const words = new Float64Array((room.memory ?? host.memory).buffer, room.byteOffset, room.byteLength / 8);
        checkEnvelopes(field.name, words);
        for (let r = 0; r + ENVELOPE_WORDS <= words.length; r += ENVELOPE_WORDS) ids.push(words[r]!);
        rooms += Math.floor(words.length / ENVELOPE_WORDS);
        vents += Math.floor(vent.byteLength / 8 / VENT_WORDS);
      }
      this.roomRows = rooms;
      this.ventRows = vents;
      this.interior = host.allocate('blast-interior', Math.max(1, rooms) * INTERIOR_WORDS * 8, 'f64', 1);
      const rows = new Float64Array(host.memory.buffer, this.interior.byteOffset, rooms * INTERIOR_WORDS);
      ids.forEach((id, k) => (rows[k * INTERIOR_WORDS] = id));
      this.ventOutside = host.allocate('blast-vent-outside', Math.max(1, vents) * 8, 'f64', 1);
    }
  }

  private live(): SolverHost {
    if (!this.host)
      throw new MargoError('state', 'BlastSolver is not in a world yet; add it with world.add(blast, {physics}).');
    return this.host;
  }

  /** The blast of a row of the explosions field: its free-air energy (twice the air energy for a hemisphere on the ground). */
  private static energyOf(row: Float64Array, o: number): number {
    return freeAirEquivalent({ air: row[o + 5]!, ground: row[o + 6]! });
  }

  /**
   * The level it must step at for the next 60th of a second: while a wave is on what it loads (from one 60th of a second
   * before the wave reaches the nearest face or body in reach until its phases have passed the farthest), the level whose
   * step resolves the shortest positive phase there into STEPS_A_PHASE steps; level 0 otherwise. A step delivers the
   * impulse its waves pushed in up to its end, so a coarser step holds a millisecond load back to the step's end.
   */
  private stableLevel(): RateLevel {
    const host = this.host,
      port = host?.port(this.explosions.name);
    if (!host || !port || !this.clock) return 0;
    const now = new Float64Array(host.memory.buffer, this.clock.byteOffset, 1)[0]!,
      next = now + 1 / 60,
      rows = new Float64Array(
        (port.region.memory ?? host.memory).buffer,
        port.region.byteOffset,
        port.region.byteLength / 8,
      );
    // What the blasts load: the faces' centres and the rigid bodies' boxes.
    const faces: Vec3[] = [];
    for (const words of this.worldFaces(host.port(BODIES_FIELD.name)?.region))
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS)
        if (words[f]! >= 0 && words[f + 7]! > 0) faces.push([words[f + 1]!, words[f + 2]!, words[f + 3]!]);
    let level = 0;
    for (let o = 0; o + EXPLOSION_WORDS <= rows.length; o += EXPLOSION_WORDS) {
      const time = rows[o + 3]!;
      if (!(time < next) || rows[o + 5]! <= 0) continue;
      const energy = BlastSolver.energyOf(rows, o),
        reach = this.reach(energy),
        surface = rows[o + 6]! > 0,
        src: Vec3 = [rows[o]!, rows[o + 1]!, rows[o + 2]!];
      let near = Infinity,
        far = 0;
      const at = (p: readonly number[]) => {
        const r = hypot(p[0]! - src[0], p[1]! - src[1], p[2]! - src[2]);
        if (r <= reach) {
          near = Math.min(near, r);
          far = Math.max(far, r);
        }
      };
      for (const c of faces) at(c);
      for (const body of this.physics?.intersectAabb(
        [src[0] - reach, src[1] - reach, src[2] - reach],
        [src[0] + reach, src[1] + reach, src[2] + reach],
      ) ?? []) {
        if (body.type !== 'dynamic' || body.colliders.length === 0) continue;
        const box = body.colliders[0]!.aabb();
        at([(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]);
      }
      if (!(near < Infinity)) continue;
      const first = blastAt(energy, Math.max(near, 1e-3), this.air, surface),
        last = blastAt(energy, Math.max(far, 1e-3), this.air, surface);
      const from = time + first.arrival - 1 / 60,
        to = time + last.arrival + last.duration + Math.max(last.negativeDuration, last.reflectedNegativeDuration);
      if (!(from < next && to > now)) continue;
      let need = 0;
      while (need < 7 && 60 * (1 << need) * first.duration < STEPS_A_PHASE) need++;
      level = Math.max(level, need);
    }
    return level as RateLevel;
  }

  /** The distance, m, beyond which the blast of `energy` J is under the threshold. */
  private reach(energy: number): number {
    const pa = this.air.pressure ?? 101325;
    let lo = 1e-3,
      hi = 1e5;
    for (let i = 0; i < 80; i++) {
      const mid = Math.sqrt(lo * hi);
      if (scaledOverpressure(mid) * pa > this.threshold) lo = mid;
      else hi = mid;
    }
    // Z in m kg^-1/3; back to metres in the reference air (Sachs's factor is close to 1 near the ground).
    return hi * pow(energy / 4.184e6, 1 / 3) * 1.05;
  }

  step(context: StepContext, _dt: number): void {
    const host = this.live();
    const rate = rateOf(context.level);
    const start = context.tick / rate,
      end = (context.tick + 1) / rate;
    new Float64Array(host.memory.buffer, this.clock!.byteOffset, 1)[0] = end;
    const port = context.inputs.get(this.explosions.name);
    const bodiesPort = context.inputs.get(BODIES_FIELD.name)?.region;
    if (!port || !bodiesPort || bodiesPort.type !== 'f32' || bodiesPort.layout !== 2)
      throw new MargoError(
        'state',
        "The blast needs the ExplosionSolver's explosions and the rigid solver's layout-2 bodies; add both to the world.",
      );
    const rows = new Float64Array(
      (port.region.memory ?? host.memory).buffer,
      port.region.byteOffset,
      port.region.byteLength / 8,
    );
    const bodies = new Float32Array(
      (bodiesPort.memory ?? host.memory).buffer,
      bodiesPort.byteOffset,
      bodiesPort.byteLength / 4,
    );
    if (this.ground) this.fillGround(rows, end);
    const impulses = new Float64Array(host.memory.buffer, this.impulses!.byteOffset, this.impulses!.byteLength / 8);
    impulses.fill(0);
    const delivered = new Float64Array(host.memory.buffer, this.delivered!.byteOffset, this.delivered!.byteLength / 8);
    // The structures' faces, and the bodies they cover: those load through their faces, not their boxes.
    // The faces where their bodies stand now (their rows are in the bodies' frames).
    const faceArrays = this.worldFaces(bodiesPort, context.inputs);
    const faced = new Set<number>();
    for (const words of faceArrays) {
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS)
        // A row of no area still names a body of the structure (one shielded inside it): it takes no free-air box load.
        if (words[f]! >= 0) faced.add(words[f]!);
    }
    const faceLoads = this.faceLoads
      ? new Float64Array(host.memory.buffer, this.faceLoads.byteOffset, this.faceLoads.byteLength / 8)
      : null;
    if (faceLoads) for (let i = 0; i < faceLoads.length; i += FACE_LOAD_WORDS) faceLoads[i] = 0;
    const tops = faceArrays.length > 0 ? BlastSolver.envelopeTops(faceArrays) : null;
    const scene = faceArrays.length > 0 ? BlastSolver.envelopes(faceArrays, tops!) : null;
    // The rooms and their openings where they stand now, and the outside pressure each opening takes this step.
    const rooms = this.interiorField ? this.roomsNow(bodies, faceArrays, context.inputs) : null;
    const outside = rooms ? new Float64Array(rooms.vents.length) : null;
    // The shock each inner face takes through its room's openings this step: impulse N s, pressure Pa, first arrival s.
    const shock = rooms
      ? {
          impulse: new Float64Array(this.faceRows),
          pressure: new Float64Array(this.faceRows),
          peak: new Float64Array(this.faceRows),
          arrival: new Float64Array(this.faceRows).fill(-1),
        }
      : null;
    for (let o = 0; o + EXPLOSION_WORDS <= rows.length; o += EXPLOSION_WORDS) {
      const time = rows[o + 3]!;
      if (!(time < end) || rows[o + 5]! <= 0) continue;
      const energy = BlastSolver.energyOf(rows, o);
      const reach = this.reach(energy);
      const src: Vec3 = [rows[o]!, rows[o + 1]!, rows[o + 2]!];
      // A charge on or in the ground blasts on the surface-burst curves; one in the air on the free-air curves.
      const surface = rows[o + 6]! > 0;
      const far = blastAt(energy, reach, this.air, surface);
      // Past the reach's arrival and both phases, nothing is left to apply.
      if (start - time > far.arrival + far.duration + Math.max(far.negativeDuration, far.reflectedNegativeDuration))
        continue;
      const spec: ChargeSpec = { src, energy, surface, time, start, end };
      // The bodies in reach that are not a structure's: loaded on their colliders' faces, and in the way of the blast for
      // the rest, their boxes shielding and their upright faces of a square metre or more reflecting.
      const found = this.physics!.intersectAabb(
        [src[0] - reach, src[1] - reach, src[2] - reach],
        [src[0] + reach, src[1] + reach, src[2] + reach],
      );
      const loaded: { row: number; faces: ReturnType<typeof colliderFaces>; centre: Vec3; half: Vec3 }[] = [];
      const obstacles = new Map<number, Obstacle>(scene?.obstacles ?? []);
      const walls = [...(scene?.walls ?? [])];
      for (const body of found) {
        if (body.type !== 'dynamic' || body.colliders.length === 0 || faced.has(body.row)) continue;
        const row = body.row;
        if (row * BODY_WORDS + 16 >= bodies.length || !(bodies[row * BODY_WORDS + 16]! > 0)) continue;
        const min: [number, number, number] = [Infinity, Infinity, Infinity],
          max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
        const faces = [];
        for (const collider of body.colliders) {
          const box = collider.aabb();
          for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k]!, box.min[k]!);
            max[k] = Math.max(max[k]!, box.max[k]!);
          }
          faces.push(...colliderFaces(collider));
        }
        const centre: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
        const half: Vec3 = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
        if (!(hypot(centre[0] - src[0], centre[1] - src[1], centre[2] - src[2]) <= reach)) continue;
        loaded.push({ row, faces, centre, half });
        obstacles.set(-1 - row, { min, max });
        for (const face of faces)
          if (Math.abs(face.normal[1]) < 0.5 && face.area >= 1)
            walls.push({
              env: -1 - row,
              wall: { centre: face.centre, normal: face.normal, halfWidth: face.a, halfHeight: face.b },
            });
      }
      const world: Scene = { obstacles, walls };
      if (faceLoads) this.loadFaces(o / EXPLOSION_WORDS, spec, faceArrays, tops!, world, faceLoads, bodies, impulses);
      if (rooms)
        for (const [k, v] of rooms.vents.entries()) {
          const shape = rooms.shapes.get(v.env);
          const load = this.loadOn(
            {
              c: v.c,
              n: v.n,
              area: v.area,
              H: shape?.[0] ?? 0,
              W: shape?.[1] ?? 0,
              depth: shape?.[2] ?? 0,
              own: v.env,
              rearTop: tops?.get(v.env) ?? null,
            },
            spec,
            world,
          );
          if (load) outside![k] = outside![k]! + load.pressure;
        }
      if (rooms) this.shockThroughOpenings(o / EXPLOSION_WORDS, spec, rooms, faceArrays, shock!);
      for (const { row, faces, centre } of loaded) {
        const slot = ((o / EXPLOSION_WORDS) * this.rows + row) * SLOTS;
        if (slot + SLOTS > delivered.length) continue;
        // Each face's impulse so far, inward at its centre, summed over the body with its moment about the body's centre
        // of mass, less what was delivered: so a body that moves during the blast gets the whole of it once.
        const o7 = row * BODY_WORDS;
        const com: Vec3 = [bodies[o7 + 7]!, bodies[o7 + 8]!, bodies[o7 + 9]!];
        const target = [0, 0, 0, 0, 0, 0];
        for (const face of faces) {
          const load = this.loadOn(
            {
              c: face.centre,
              n: face.normal,
              area: face.area,
              H: face.b,
              W: 2 * face.a,
              depth: 2 * face.a,
              own: -1 - row,
              rearTop: null,
            },
            spec,
            world,
          );
          if (!load) continue;
          const j: Vec3 = [-face.normal[0] * load.target, -face.normal[1] * load.target, -face.normal[2] * load.target];
          const arm: Vec3 = [face.centre[0] - com[0], face.centre[1] - com[1], face.centre[2] - com[2]];
          target[0] += j[0];
          target[1] += j[1];
          target[2] += j[2];
          target[3] += arm[1] * j[2] - arm[2] * j[1];
          target[4] += arm[2] * j[0] - arm[0] * j[2];
          target[5] += arm[0] * j[1] - arm[1] * j[0];
        }
        const dj = [0, 0, 0, 0, 0, 0];
        for (let k = 0; k < 6; k++) {
          dj[k] = target[k]! - delivered[slot + k]!;
          delivered[slot + k] = target[k]!;
        }
        if (dj.every((v) => v === 0)) continue;
        const w = row * IMPULSE_WORDS;
        for (let k = 0; k < 6; k++) impulses[w + k] = impulses[w + k]! + dj[k]!;
        this.breakables?.applyImpact(centre, [dj[0]!, dj[1]!, dj[2]!]);
        this.loads++;
        this.total += hypot(dj[0]!, dj[1]!, dj[2]!);
      }
    }
    if (rooms) this.fillRooms(rooms, outside!, end - start, faceArrays, faceLoads, bodies, impulses, shock!);
  }

  /**
   * The structures' rooms (volume by envelope id), each opening where it stands now (world centre and outward normal from
   * its body's live pose, or as given for a fixed one) with its open area, and each envelope's H, W and depth from its
   * outside faces (for an opening's clearing).
   */
  private roomsNow(
    bodies: Float32Array,
    faceArrays: readonly Float64Array[],
    inputs: ReadonlyMap<string, Port>,
  ): {
    rooms: Room[];
    vents: { env: number; c: Vec3; n: Vec3; area: number }[];
    shapes: Map<number, [number, number, number]>;
  } {
    const host = this.live(),
      rooms: Room[] = [],
      vents: { env: number; c: Vec3; n: Vec3; area: number }[] = [],
      shapes = new Map<number, [number, number, number]>();
    const read = (field: FieldDescriptor, words: number) => {
      const region = inputs.get(field.name)?.region;
      if (!region || region.type !== 'f64' || region.layout !== 1)
        throw invalidExplosive(`The blast's rooms need ${field.name} (f64, layout 1); add its structure.`);
      const all = new Float64Array((region.memory ?? host.memory).buffer, region.byteOffset, region.byteLength / 8);
      return all.subarray(0, Math.floor(all.length / words) * words);
    };
    for (const [i, field] of this.envelopeFields.entries()) {
      const region = inputs.get(field.name)?.region;
      if (region) checkEnvelopes(field.name, new Float64Array((region.memory ?? host.memory).buffer, region.byteOffset, region.byteLength / 8));
      const room = read(field, ENVELOPE_WORDS);
      for (let r = 0; r < room.length; r += ENVELOPE_WORDS) {
        const row = room[r + 3]!,
          lo: Vec3 = [room[r + 4]!, room[r + 5]!, room[r + 6]!],
          hi: Vec3 = [room[r + 7]!, room[r + 8]!, room[r + 9]!];
        let box: Room['box'] = null;
        if (hi[0] > lo[0] && hi[1] > lo[1] && hi[2] > lo[2]) {
          let at: Vec3 = [0, 0, 0],
            q: [number, number, number, number] = [0, 0, 0, 1];
          if (row >= 0) {
            const o = row * BODY_WORDS;
            if (o + 7 > bodies.length)
              throw invalidExplosive(
                `Room ${r / ENVELOPE_WORDS} of ${field.name} names body row ${row}, which the rigid bodies field does not hold.`,
              );
            at = [bodies[o]!, bodies[o + 1]!, bodies[o + 2]!];
            q = [bodies[o + 3]!, bodies[o + 4]!, bodies[o + 5]!, bodies[o + 6]!];
          }
          box = { lo, hi, at, q };
        }
        rooms.push({ env: room[r]!, volume: room[r + 1]!, box });
      }
      const vent = read(this.ventFields[i]!, VENT_WORDS);
      for (let v = 0; v < vent.length; v += VENT_WORDS) {
        const row = vent[v + 1]!,
          offset: Vec3 = [vent[v + 2]!, vent[v + 3]!, vent[v + 4]!],
          normal: Vec3 = [vent[v + 5]!, vent[v + 6]!, vent[v + 7]!];
        let c = offset,
          n = normal;
        if (row >= 0) {
          const o = row * BODY_WORDS;
          if (o + 7 > bodies.length)
            throw invalidExplosive(
              `Vent ${v / VENT_WORDS} of ${this.ventFields[i]!.name} names body row ${row}, which the rigid bodies field does not hold.`,
            );
          const q: [number, number, number, number] = [bodies[o + 3]!, bodies[o + 4]!, bodies[o + 5]!, bodies[o + 6]!],
            t = turn(q, offset[0], offset[1], offset[2]);
          c = [bodies[o]! + t[0], bodies[o + 1]! + t[1], bodies[o + 2]! + t[2]];
          n = turn(q, normal[0], normal[1], normal[2]);
        }
        vents.push({ env: vent[v]!, c, n, area: Math.max(0, vent[v + 8]!) });
      }
    }
    for (const words of faceArrays)
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS) {
        const env = words[f + 8]!;
        if (words[f]! >= 0 && env >= 0 && words[f + 7]! > 0 && !shapes.has(env))
          shapes.set(env, [words[f + 9]!, words[f + 10]!, words[f + 11]!]);
      }
    return { rooms, vents, shapes };
  }

  /**
   * Each room's pressure over the step (fillRoom, through its openings from their outside pressures at the last step's end
   * to this one's), and its inner faces pushed outward by it: the overpressure's integral over the step times each face's
   * area, against the face's normal (into the room), at the face's centre.
   */
  private fillRooms(
    rooms: ReturnType<BlastSolver['roomsNow']>,
    outside: Float64Array,
    dt: number,
    faceArrays: readonly Float64Array[],
    faceLoads: Float64Array | null,
    bodies: Float32Array,
    impulses: Float64Array,
    shock: { impulse: Float64Array; pressure: Float64Array; peak: Float64Array; arrival: Float64Array },
  ): void {
    const host = this.live(),
      interior = new Float64Array(host.memory.buffer, this.interior!.byteOffset, this.roomRows * INTERIOR_WORDS),
      last = new Float64Array(host.memory.buffer, this.ventOutside!.byteOffset, this.ventRows),
      ambient = this.air.pressure ?? 101325,
      temperature = this.air.temperature ?? 288.15,
      impulseOf = new Map<number, number>(),
      pressureOf = new Map<number, number>();
    for (const [k, room] of rooms.rooms.entries()) {
      const o = k * INTERIOR_WORDS;
      if (!(room.volume > 0)) {
        interior[o] = room.env;
        continue;
      }
      const vents: RoomVent[] = [];
      for (const [v, vent] of rooms.vents.entries())
        if (vent.env === room.env) vents.push({ area: vent.area, from: last[v]!, to: outside[v]! });
      const next = fillRoom(room.volume, interior[o + 1]!, vents, dt, ambient, temperature);
      interior[o] = room.env;
      interior[o + 1] = next.pressure;
      interior[o + 2] = next.rate;
      impulseOf.set(room.env, next.impulse);
      pressureOf.set(room.env, next.pressure);
    }
    last.set(outside.subarray(0, last.length));
    let index = 0;
    for (const words of faceArrays)
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS, index++) {
        const row = words[f]!,
          env = -words[f + 8]! - 1,
          area = words[f + 7]!;
        if (!(row >= 0 && env >= 0 && area > 0) || !impulseOf.has(env)) continue;
        // The shock through the openings is the leading edge of the same inflow the fill takes in, not more of it: while
        // the room is above ambient the face takes the larger push of the two, and only a room drawn below ambient adds
        // its suction to the shock's.
        const fill = impulseOf.get(env)! * area,
          through = shock.impulse[index]!,
          dj = fill >= 0 ? Math.max(fill, through) : fill + through,
          p = Math.max(pressureOf.get(env)!, shock.pressure[index]!);
        if (faceLoads) {
          const out = index * FACE_LOAD_WORDS;
          faceLoads[out] = p;
          faceLoads[out + 1] = faceLoads[out + 1]! + dj;
          if (faceLoads[out + 2]! < 0 && (shock.arrival[index]! >= 0 || p !== 0))
            faceLoads[out + 2] = shock.arrival[index]! >= 0 ? shock.arrival[index]! : this.clockNow();
          faceLoads[out + 3] = Math.max(faceLoads[out + 3]!, p, shock.peak[index]!);
        }
        if (dj === 0) continue;
        // The room's pressure pushes the face out of the room: against its normal, which points in.
        this.push(
          impulses,
          bodies,
          row,
          [words[f + 1]!, words[f + 2]!, words[f + 3]!],
          [-words[f + 4]! * dj, -words[f + 5]! * dj, -words[f + 6]! * dj],
        );
        this.faceCount++;
        this.total += Math.abs(dj);
      }
  }

  /**
   * The shock that enters each room through its open openings and reaches its inner faces, for charge number `charge`
   * over the step: the blast along the shortest path from the charge through the opening's centre to the face, weakened
   * by its turn there as a wave bent round an edge (shadowFactor: Whitham's wall shock, or half the incident wave), and
   * reflected on the face at its incidence, never cleared (the room is closed round it). The wave at the opening is the
   * charge's, with the echoes of the charge's own room where it stands in one; the opening passes the plane wave's share
   * for its share of the wall (apertureTransmission); in the room the wave and its echoes off the box's walls add, each
   * with both phases. The strongest opening's waves load each face. Held out on Sochet, Gault and Hakenholz 2019
   * (docs/limits.md).
   */
  private shockThroughOpenings(
    charge: number,
    spec: ChargeSpec,
    rooms: ReturnType<BlastSolver['roomsNow']>,
    faceArrays: readonly Float64Array[],
    shock: { impulse: Float64Array; pressure: Float64Array; peak: Float64Array; arrival: Float64Array },
  ): void {
    const host = this.live(),
      delivered = new Float64Array(
        host.memory.buffer,
        this.faceDelivered!.byteOffset,
        this.faceDelivered!.byteLength / 8,
      ),
      ambient = this.air.pressure ?? 101325,
      temperature = this.air.temperature ?? 288.15,
      c0 = Math.sqrt(1.4 * 287.05 * temperature),
      { src, energy, surface, time, start, end } = spec,
      roomOf = new Map(rooms.rooms.map((r) => [r.env, r]));
    let index = 0;
    for (const words of faceArrays)
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS, index++) {
        const row = words[f]!,
          env = -words[f + 8]! - 1,
          area = words[f + 7]!,
          slot = charge * this.faceRows + index;
        if (!(row >= 0 && env >= 0 && area > 0) || slot >= delivered.length) continue;
        const c: Vec3 = [words[f + 1]!, words[f + 2]!, words[f + 3]!],
          n: Vec3 = [words[f + 4]!, words[f + 5]!, words[f + 6]!];
        const room = roomOf.get(env);
        let best: { target: number; pressure: number; peak: number; arrival: number } | null = null;
        for (const v of rooms.vents) {
          if (v.env !== env || !(v.area > 0)) continue;
          const a: Vec3 = [v.c[0] - src[0], v.c[1] - src[1], v.c[2] - src[2]],
            la = hypot(a[0], a[1], a[2]);
          if (!(la > 0)) continue;
          // At the opening: the charge's wave and, where the charge stands in a room of its own, that room's echoes onto
          // the opening, both phases each (the same image sources, the first wall a path back from the opening meets the
          // far one: the opening's own wall reflects the wave as the plate of the theory below); the incident strength is
          // their sum's highest, at one of their arrivals.
          const open = blastAt(energy, la, this.air, surface),
            home = rooms.rooms.find((r) => r.env !== env && r.box && inBox(r.box, src)),
            echoes: { point: BlastPoint; at: number }[] = [{ point: open, at: open.arrival }];
          if (home) {
            const far = this.reachFrom(energy, 0, 1, surface);
            for (const echo of roomEchoes(home.box!, src, v.c, v.n).slice(1)) {
              const l = hypot(echo.point[0] - v.c[0], echo.point[1] - v.c[1], echo.point[2] - v.c[2]);
              if (l > far) continue;
              const p = blastAt(energy, l, this.air, surface);
              echoes.push({ point: p, at: p.arrival });
            }
          }
          let incident = open.overpressure;
          for (const e of echoes)
            incident = Math.max(
              incident,
              echoes.reduce((sum, o) => sum + (e.at >= o.at ? overpressureAt(o.point, e.at - o.at) : 0), 0),
            );
          // Through the opening: the plane wave's share for the opening's share of the wall it is cut in, carried on as
          // a share of the charge's own wave there.
          const pass = room
            ? (incident / open.overpressure) *
              apertureTransmission(incident, Math.min(1, v.area / wallArea(room, v.n)), ambient, temperature)
            : 1;
          if (!(pass > 0)) continue;
          // The wave straight from the opening and its echoes off the room's walls (image sources on its box), each with
          // its negative phase: the echoes overlap ever more as they come later, and only waves with both phases sum to
          // a bounded pressure (positive phases alone grow without bound in a closed box). Echoes beyond the reach at
          // which the wave falls below the threshold are not built.
          const waves: { wave: FaceWave; at: number }[] = [],
            reach = this.reachFrom(energy, la, pass, surface);
          for (const echo of room?.box ? roomEchoes(room.box, c, v.c, v.n) : [{ point: c, flip: null }]) {
            const b: Vec3 = [echo.point[0] - v.c[0], echo.point[1] - v.c[1], echo.point[2] - v.c[2]],
              lb = hypot(b[0], b[1], b[2]);
            if (!(lb > 0) || lb > reach) continue;
            const cross = hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]),
              turn = atan2(cross, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]),
              free = blastAt(energy, la + lb, this.air, surface);
            if (end - time < free.arrival) continue;
            const point = scaleBlast(free, pass * shadowFactor(free.overpressure, turn, ambient), ambient);
            if (point.overpressure < this.threshold) continue;
            // Its way in at the face: the path to the image turned back by each wall it bounced off.
            const d = echo.flip ? echo.flip(b) : b;
            // Into the room: the face's normal points in, so it faces the wave where the normal leans back toward it.
            const cos = -(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / lb,
              wave = faceWave(
                point,
                cos,
                0,
                0,
                0,
                ambient,
                c0,
                true,
              );
            waves.push({ wave, at: point.arrival });
          }
          if (waves.length === 0) continue;
          // The waves add (each weak against the air's pressure): the impulse so far, the pressure at the step's end and
          // the highest at the end or as a front arrives within the step.
          const sum = (t: number) => waves.reduce((p, w) => p + facePressure(w.wave, t - w.at), 0),
            target = area * waves.reduce((j, w) => j + faceImpulse(w.wave, end - time - w.at), 0),
            pressure = sum(end - time);
          let peak = pressure;
          for (const w of waves) if (w.at > start - time && w.at <= end - time) peak = Math.max(peak, sum(w.at));
          const arrival = time + Math.min(...waves.map((w) => w.at));
          if (!best || target > best.target) best = { target, pressure, peak, arrival };
        }
        if (!best) continue;
        const dj = best.target - delivered[slot]!;
        delivered[slot] = best.target;
        shock.impulse[index] = shock.impulse[index]! + dj;
        shock.pressure[index] = Math.max(shock.pressure[index]!, best.pressure);
        shock.peak[index] = Math.max(shock.peak[index]!, best.peak);
        if (shock.arrival[index]! < 0 || best.arrival < shock.arrival[index]!) shock.arrival[index] = best.arrival;
      }
  }

  // The ground load's cells, over the solver's memory.
  private groundView(): Float64Array {
    return new Float64Array(this.live().memory.buffer, this.groundLoads!.byteOffset, this.groundLoads!.byteLength / 8);
  }

  // Refills the ground load from every charge gone off by `end` when one more has (the explosions field's rows).
  private fillGround(rows: Float64Array, end: number): void {
    const fired: GroundLoadCharge[] = [];
    for (let o = 0; o + EXPLOSION_WORDS <= rows.length; o += EXPLOSION_WORDS)
      if (rows[o + 3]! < end && rows[o + 5]! > 0)
        fired.push({
          position: [rows[o]!, rows[o + 1]!, rows[o + 2]!],
          time: rows[o + 3]!,
          air: rows[o + 5]!,
          ground: rows[o + 6]!,
        });
    const count = new Float64Array(this.live().memory.buffer, this.groundFired!.byteOffset, 1);
    if (fired.length === count[0]) return;
    groundLoad(fired, this.ground!.grid, this.ground!.height, this.air, this.groundView());
    count[0] = fired.length;
  }

  /**
   * The blast over the ground in the cell under (x, z) (`BlastOptions.ground`): peak side-on overpressure, Pa; peak dynamic
   * pressure, Pa; dynamic-pressure impulse, Pa s; first arrival, s (-1 before any wave); the strongest wave's
   * positive-phase duration, s; and the way its wind blows across the ground, a unit [windX, windZ] away from its charge
   * ([0, 0] before any wave or right over the charge), the way a tree it fells falls. Null outside the grid.
   * @throws MargoError (`unsupported`) without a ground grid.
   */
  groundLoadAt(
    x: number,
    z: number,
  ):
    | readonly [
        overpressure: number,
        dynamic: number,
        impulse: number,
        arrival: number,
        duration: number,
        windX: number,
        windZ: number,
      ]
    | null {
    if (!this.ground) throw invalidExplosive('This blast gathers no ground load; give BlastOptions.ground.');
    const { origin, cell, columns, rows } = this.ground.grid,
      c = Math.floor((x - origin[0]) / cell),
      r = Math.floor((z - origin[1]) / cell);
    if (!(c >= 0 && c < columns && r >= 0 && r < rows)) return null;
    const o = (c + r * columns) * GROUND_LOAD_WORDS,
      v = this.groundView();
    return [v[o]!, v[o + 1]!, v[o + 2]!, v[o + 3]!, v[o + 4]!, v[o + 5]!, v[o + 6]!];
  }

  /**
   * How far past an opening `la` m from a charge of `energy` its wave, carried on at `pass` of the charge's own, stays at
   * or above the threshold, m (the overpressure falls with distance; found by bisection).
   */
  private reachFrom(energy: number, la: number, pass: number, surface: boolean): number {
    const above = (l: number) =>
      la + l <= 0 || pass * blastAt(energy, la + l, this.air, surface).overpressure >= this.threshold;
    let lo = 0,
      hi = 1;
    if (!above(lo)) return 0;
    while (above(hi) && hi < 1e7) hi *= 2;
    if (above(hi)) return hi;
    for (let i = 0; i < 40; i++) {
      const m = 0.5 * (lo + hi);
      if (above(m)) lo = m;
      else hi = m;
    }
    return hi;
  }

  /** The world time the blast has stepped to, s. */
  private clockNow(): number {
    return new Float64Array(this.live().memory.buffer, this.clock!.byteOffset, 1)[0]!;
  }

  /**
   * The overpressure, Pa, in the room of envelope `envelopeId` at the last step's end (0 before the blast reaches it, or
   * for a room the solver does not fill).
   */
  interiorPressure(envelopeId: number): number {
    const host = this.live();
    if (!this.interior) return 0;
    const rows = new Float64Array(host.memory.buffer, this.interior.byteOffset, this.roomRows * INTERIOR_WORDS);
    for (let o = 0; o < rows.length; o += INTERIOR_WORDS) if (rows[o] === envelopeId) return rows[o + 1]!;
    return 0;
  }

  /**
   * Each envelope's top, m: its highest roof face (a face whose normal is within 60 degrees of up), else its highest face
   * centre plus half its height.
   */
  private static envelopeTops(faceArrays: readonly Float64Array[]): Map<number, number> {
    const roofs = new Map<number, number>(),
      walls = new Map<number, number>();
    for (const words of faceArrays)
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS) {
        // Inner faces (a room's, word 8 below 0) are not the envelope's.
        if (!(words[f]! >= 0 && words[f + 7]! > 0 && words[f + 8]! >= 0)) continue;
        const env = words[f + 8]!,
          y = words[f + 2]!;
        if (words[f + 5]! > 0.5) roofs.set(env, Math.max(roofs.get(env) ?? -Infinity, y));
        else walls.set(env, Math.max(walls.get(env) ?? -Infinity, y + words[f + 9]! / 2));
      }
    for (const [env, y] of walls) if (!roofs.has(env)) roofs.set(env, y);
    return roofs;
  }

  /**
   * The envelopes as obstacles (the box of their faces' centres across, their height down from their top) and their upright
   * faces as walls that reflect (as wide as their area over the envelope's height).
   */
  private static envelopes(
    faceArrays: readonly Float64Array[],
    tops: Map<number, number>,
  ): { obstacles: Map<number, Obstacle>; walls: { env: number; wall: Wall }[] } {
    const boxes = new Map<number, [number, number, number, number, number]>();
    const walls: { env: number; wall: Wall }[] = [];
    for (const words of faceArrays)
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS) {
        if (!(words[f]! >= 0 && words[f + 7]! > 0 && words[f + 8]! >= 0)) continue;
        const env = words[f + 8]!,
          x = words[f + 1]!,
          z = words[f + 3]!,
          H = words[f + 9]!;
        const box = boxes.get(env) ?? [Infinity, -Infinity, Infinity, -Infinity, H];
        box[0] = Math.min(box[0], x);
        box[1] = Math.max(box[1], x);
        box[2] = Math.min(box[2], z);
        box[3] = Math.max(box[3], z);
        box[4] = Math.max(box[4], H);
        boxes.set(env, box);
        if (Math.abs(words[f + 5]!) < 0.5 && H > 0)
          walls.push({
            env,
            wall: {
              centre: [x, words[f + 2]!, z],
              normal: [words[f + 4]!, words[f + 5]!, words[f + 6]!],
              halfWidth: words[f + 7]! / H / 2,
              halfHeight: H / 2,
            },
          });
      }
    const obstacles = new Map<number, Obstacle>();
    for (const [env, [x0, x1, z0, z1, H]] of boxes) {
      const top = tops.get(env) ?? 0;
      obstacles.set(env, { min: [x0, top - H, z0], max: [x1, top, z1] });
    }
    return { obstacles, walls };
  }

  /**
   * The way the wave reaches `target` from `src`: null if nothing blocks it, else the longest of the bent paths round the
   * obstacles (other than envelope `own`) and over the terrain that block it.
   */
  private shadowPath(src: Vec3, target: Vec3, obstacles: Map<number, Obstacle>, own: number): BentPath | null {
    let worst: BentPath | null = null;
    for (const [env, box] of obstacles) {
      if (env === own) continue;
      const path = pathRoundBox(src, target, box);
      if (path && (!worst || path.length > worst.length)) worst = path;
    }
    if (this.terrain) {
      const path = pathOverGround(src, target, this.terrain);
      if (path && (!worst || path.length > worst.length)) worst = path;
    }
    return worst;
  }

  /**
   * The wave a wall reflects from the charge at `src` to `target` (its image found): the image's blast, as the regular
   * reflection's excess at the reflection point up to the image's own (a rigid wall), a Mach reflection's share of it
   * past the transition, arriving as {@link echoArrival} times it; null where the reflection adds nothing.
   */
  private echo(
    src: Vec3,
    target: Vec3,
    image: { distance: number; at: Vec3; cos: number },
    energy: number,
    surface: boolean,
    ambient: number,
    c0: number,
  ): BlastPoint | null {
    const direct = blastAt(energy, image.distance, this.air, surface);
    const toWall = hypot(image.at[0] - src[0], image.at[1] - src[1], image.at[2] - src[2]);
    const atWall = blastAt(energy, Math.max(toWall, 1e-3), this.air, surface);
    const c = Math.min(1, image.cos);
    const alpha = atan2(Math.sqrt(1 - c * c), c);
    const cr = reflectionCoefficient(atWall.overpressure, alpha, ambient);
    if (!(cr > 1)) return null;
    const share = Math.min(cr - 1, 1) * (alpha > machTransition(atWall.overpressure, ambient) ? MACH_ECHO : 1);
    const reach = hypot(target[0] - src[0], target[1] - src[1], target[2] - src[2]);
    if (!(reach > 0)) return null;
    const incident = blastAt(energy, reach, this.air, surface);
    const way: Vec3 = [(target[0] - src[0]) / reach, (target[1] - src[1]) / reach, (target[2] - src[2]) / reach];
    const arrival = echoArrival(atWall.arrival, image.at, target, way, incident.overpressure, ambient, c0);
    return { ...scaleBlast(direct, share, ambient), arrival };
  }

  /**
   * The blast of one charge on one face over the step: the impulse it has pushed in so far (N s, the face's area times the
   * waves' impulse per area), its net pressure at the step's end, when the first wave reached it and the step's highest
   * pressure; null until a wave could have reached it. The waves: the direct one (bent round what stands between and
   * weakened by the turn), the echoes of walls that face the charge and the face, and for a charge in the air over the
   * ground its reflection there (a Mach stem below the triple point, merged with the direct wave), each with its negative
   * phase.
   */
  private loadOn(
    face: FaceSpec,
    charge: ChargeSpec,
    scene: Scene,
  ): { target: number; pressure: number; arrival: number; peak: number } | null {
    const { c, n, area, H, W, depth, own, rearTop } = face;
    // A structure's front sealed by what stands round it is never relieved (an envelope's id is 0 or more; a body's is not).
    const sealed = own >= 0 && this.unrelieved.has(own);
    const { src, energy, surface, time, start, end } = charge;
    const ambient = this.air.pressure ?? 101325;
    const c0 = Math.sqrt(1.4 * 287.05 * (this.air.temperature ?? 288.15));
    // Until the earliest any wave could reach the face (its nearest point by the straight line, which every bent or
    // reflected path is at least as long as), there is nothing to work out.
    const straight = hypot(c[0] - src[0], c[1] - src[1], c[2] - src[2]);
    const nearest = Math.max(straight - (H + W + depth), straight * 1e-3);
    if (end - time < blastAt(energy, nearest, this.air, surface).arrival) return null;
    this.waveCount++;
    const waves: { wave: FaceWave; arrival: number; primary: boolean }[] = [];
    const incidence = (from: Vec3) => {
      const d: Vec3 = [c[0] - from[0], c[1] - from[1], c[2] - from[2]];
      const l = hypot(d[0], d[1], d[2]);
      return l > 0 ? -(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / l : 1;
    };
    // The ground under a charge in the air: its reflection, or below the triple point the Mach stem.
    const height = this.groundHeight === null ? 0 : src[1] - this.groundHeight;
    let stem: BlastPoint | null = null,
      groundEcho: { point: BlastPoint; from: Vec3 } | null = null;
    if (this.groundHeight !== null && !surface && height > 0) {
      const across = hypot(c[0] - src[0], c[2] - src[2]);
      const onGround = blastAt(energy, hypot(across, height), this.air);
      const alphaGround = atan2(across, height);
      const groundCr = reflectionCoefficient(onGround.overpressure, alphaGround, ambient);
      const transition = machTransition(onGround.overpressure, ambient);
      const tripleHeight = alphaGround > transition ? triplePointHeight(energy, height, across) : 0;
      if (tripleHeight > 0 && c[1] - this.groundHeight < tripleHeight && across > 0)
        stem = scaleBlast(onGround, groundCr, ambient);
      else if (groundCr > 1) {
        const image: Vec3 = [src[0], 2 * this.groundHeight - src[1], src[2]];
        const ri = hypot(c[0] - image[0], c[1] - image[1], c[2] - image[2]);
        if (ri > 0)
          groundEcho = { point: scaleBlast(blastAt(energy, ri, this.air), groundCr - 1, ambient), from: image };
      }
    }
    // The direct wave: seen from the charge, or round what stands between.
    const lookout: Vec3 = [c[0] + n[0] * 0.01, c[1] + n[1] * 0.01, c[2] + n[2] * 0.01];
    const bent = stem ? null : this.shadowPath(src, lookout, scene.obstacles, own);
    const from: Vec3 = stem ? [src[0], c[1], src[2]] : bent ? bent.via : src;
    const leg = hypot(c[0] - from[0], c[1] - from[1], c[2] - from[2]);
    if (!(leg > 0)) return null;
    const r = bent ? bent.length : straight;
    const cos = incidence(from);
    // Where the face's wave starts: a face toward the charge at its centre; one along the wave at its near edge, half its
    // span nearer; a structure's rear wall at its envelope's back top edge, the wave then crossing its height.
    let distance = r,
      span = 0;
    if (cos <= 0) {
      if (cos < -0.5 && !bent && rearTop !== null) {
        distance = hypot(c[0] - src[0], rearTop - src[1], c[2] - src[2]);
        span = Math.max(0, rearTop - c[1]) * 2;
      } else {
        // The span the wave crosses: a structure's depth along it; a body face's extent times the sine of its incidence.
        span = rearTop === null && own < 0 ? depth * Math.sqrt(Math.max(0, 1 - cos * cos)) : depth;
        distance = Math.max(r - span / 2, r * 1e-3);
      }
    }
    let point: BlastPoint;
    if (stem) point = stem;
    else {
      const free = blastAt(energy, distance, this.air, surface);
      if (bent) this.shadowCount++;
      point = bent ? scaleBlast(free, shadowFactor(free.overpressure, bent.turn, ambient), ambient) : free;
    }
    if (point.overpressure < this.threshold) return null;
    waves.push({
      wave: faceWave(this.phases(point), cos, H, W, span, ambient, c0, sealed),
      arrival: point.arrival,
      primary: true,
    });
    if (groundEcho && groundEcho.point.overpressure >= this.threshold) {
      const gcos = incidence(groundEcho.from);
      waves.push({
        wave: faceWave(this.phases(groundEcho.point), gcos, H, W, gcos <= 0 ? depth : 0, ambient, c0, sealed),
        arrival: groundEcho.point.arrival,
        primary: false,
      });
    }
    // Channelling: the walls of others that face the charge and this face reflect a second wave to it.
    for (const { env: other, wall } of scene.walls) {
      if (other === own) continue;
      const image = wallImage(src, c, wall);
      if (!image) continue;
      this.reflectionCount++;
      const echo = this.echo(src, c, image, energy, surface, ambient, c0);
      if (!echo || echo.overpressure < this.threshold) continue;
      const ecos = incidence(image.at);
      waves.push({
        wave: faceWave(this.phases(echo), ecos, H, W, ecos <= 0 ? depth : 0, ambient, c0, sealed),
        arrival: echo.arrival,
        primary: false,
      });
    }
    let target = 0,
      pressure = 0,
      peak = -Infinity;
    for (const { wave, arrival, primary } of waves) {
      const since = end - time - arrival;
      target += area * faceImpulse(wave, since);
      if (since > 0) pressure += facePressure(wave, since);
      if (primary) {
        // The step's highest pressure: at its end, at the wave's arrival, and for a face along the wave where its span's
        // average peaks (once the wave has crossed it, or the positive phase has passed, whichever is first), if inside.
        const before = start - time - arrival;
        for (const at of [0, Math.min(wave.crossing, wave.point.duration)])
          if (at > before && at <= since) peak = Math.max(peak, facePressure(wave, at));
      }
    }
    return { target, pressure, arrival: time + point.arrival, peak: Math.max(peak, pressure) };
  }

  /** The blast point as the solver applies it: without its negative phase when `negativePhase` is off. */
  private phases(point: BlastPoint): BlastPoint {
    if (this.negative) return point;
    return { ...point, negativeImpulse: 0, underpressure: 0, reflectedNegativeImpulse: 0, reflectedUnderpressure: 0 };
  }

  /** Pushes `impulse` (N s, a vector) into body `row` at world point `at`. */
  private push(impulses: Float64Array, bodies: Float32Array, row: number, at: Vec3, j: Vec3): void {
    const o = row * BODY_WORDS,
      w = row * IMPULSE_WORDS;
    if (o + 9 >= bodies.length || w + 5 >= impulses.length) return;
    const arm: Vec3 = [at[0] - bodies[o + 7]!, at[1] - bodies[o + 8]!, at[2] - bodies[o + 9]!];
    impulses[w] = impulses[w]! + j[0];
    impulses[w + 1] = impulses[w + 1]! + j[1];
    impulses[w + 2] = impulses[w + 2]! + j[2];
    impulses[w + 3] = impulses[w + 3]! + (arm[1] * j[2] - arm[2] * j[1]);
    impulses[w + 4] = impulses[w + 4]! + (arm[2] * j[0] - arm[0] * j[2]);
    impulses[w + 5] = impulses[w + 5]! + (arm[0] * j[1] - arm[1] * j[0]);
  }

  /**
   * Loads the structures' faces with charge number `charge`: each face's impulse so far less what was delivered, applied to
   * its body inward at its centre, and its row of the face loads.
   */
  private loadFaces(
    charge: number,
    spec: ChargeSpec,
    faceArrays: readonly Float64Array[],
    tops: Map<number, number>,
    scene: Scene,
    faceLoads: Float64Array,
    bodies: Float32Array,
    impulses: Float64Array,
  ): void {
    const host = this.live();
    const delivered = new Float64Array(
      host.memory.buffer,
      this.faceDelivered!.byteOffset,
      this.faceDelivered!.byteLength / 8,
    );
    let index = 0;
    for (const words of faceArrays)
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS, index++) {
        const row = words[f]!,
          area = words[f + 7]!;
        // An inner face (word 8 below 0) takes its room's pressure (fillRooms), not the blast outside.
        if (!(row >= 0 && area > 0 && words[f + 8]! >= 0)) continue;
        const slot = charge * this.faceRows + index;
        if (slot >= delivered.length) continue;
        const env = words[f + 8]!;
        const face: FaceSpec = {
          c: [words[f + 1]!, words[f + 2]!, words[f + 3]!],
          n: [words[f + 4]!, words[f + 5]!, words[f + 6]!],
          area,
          H: words[f + 9]!,
          W: words[f + 10]!,
          depth: words[f + 11]!,
          own: env,
          rearTop: tops.get(env) ?? null,
        };
        const load = this.loadOn(face, spec, scene);
        if (!load) continue;
        const dj = load.target - delivered[slot]!;
        delivered[slot] = load.target;
        const out = index * FACE_LOAD_WORDS;
        if (spec.end - spec.time > load.arrival - spec.time) {
          faceLoads[out] = faceLoads[out]! + load.pressure;
          if (faceLoads[out + 2]! < 0 || load.arrival < faceLoads[out + 2]!) faceLoads[out + 2] = load.arrival;
          if (load.peak > faceLoads[out + 3]!) faceLoads[out + 3] = load.peak;
        }
        if (dj === 0) continue;
        faceLoads[out + 1] = faceLoads[out + 1]! + dj;
        // Pressure pushes inward, against the outward normal, at the face's centre.
        this.push(impulses, bodies, row, face.c, [-face.n[0] * dj, -face.n[1] * dj, -face.n[2] * dj]);
        this.faceCount++;
        this.total += Math.abs(dj);
      }
  }

  exportPorts(tick: number): readonly Port[] {
    this.live();
    const ports: Port[] = [{ field: BODY_IMPULSES_FIELD.name, region: this.impulses!, tick, cell: [0, 0, 0] }];
    if (this.faceLoadsField && this.faceLoads)
      ports.push({ field: this.faceLoadsField.name, region: this.faceLoads, tick, cell: [0, 0, 0] });
    if (this.interiorField && this.interior)
      ports.push({ field: this.interiorField.name, region: this.interior, tick, cell: [0, 0, 0] });
    if (this.groundLoadField && this.groundLoads)
      ports.push({ field: this.groundLoadField.name, region: this.groundLoads, tick, cell: [0, 0, 0] });
    return ports;
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    return [
      this.impulses!,
      this.delivered!,
      this.clock!,
      ...(this.faceLoads ? [this.faceLoads] : []),
      ...(this.faceDelivered ? [this.faceDelivered] : []),
      ...(this.interior ? [this.interior, this.ventOutside!] : []),
      ...(this.groundLoads ? [this.groundLoads, this.groundFired!] : []),
    ];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /**
   * Face `index`'s load (its row across the faces fields in order): the net pressure at the last step's end, Pa; the inward
   * impulse so far, N s; the time the first wave reached it, s (-1 before); and the highest pressure so far, Pa.
   * @throws MargoError (`unsupported`) for an index outside the faces.
   */
  faceLoad(index: number): readonly [pressure: number, impulse: number, arrival: number, peak: number] {
    const host = this.live();
    if (!this.faceLoads || !(Number.isInteger(index) && index >= 0 && index < this.faceRows))
      throw invalidExplosive(`Face index must be a whole number from 0 to ${this.faceRows - 1}; got ${index}.`);
    const loads = new Float64Array(host.memory.buffer, this.faceLoads.byteOffset, this.faceLoads.byteLength / 8);
    const o = index * FACE_LOAD_WORDS;
    return [loads[o]!, loads[o + 1]!, loads[o + 2]!, loads[o + 3]!];
  }

  /** The work so far. */
  get counts(): BlastCounts {
    return {
      loads: this.loads,
      faceLoads: this.faceCount,
      faceWaves: this.waveCount,
      shadowed: this.shadowCount,
      reflections: this.reflectionCount,
      impulse: this.total,
    };
  }

  /**
   * The side-on overpressure at `point` at world `time` (Pa), summed over every charge of the explosions field whose shock has
   * reached it: the wave bent round the structures' envelopes and over the terrain where they stand between, and the waves
   * their walls reflect (as the faces take them), for a microphone, a listener or a camera's shake.
   */
  pressureAt(point: Vec3, time: number): number {
    const host = this.live();
    const port = host.port(this.explosions.name);
    if (!port) return 0;
    const rows = new Float64Array(
      (port.region.memory ?? host.memory).buffer,
      port.region.byteOffset,
      port.region.byteLength / 8,
    );
    const scene = this.portScene();
    const ambient = this.air.pressure ?? 101325;
    let p = 0;
    for (let o = 0; o + EXPLOSION_WORDS <= rows.length; o += EXPLOSION_WORDS) {
      if (!(rows[o + 3]! <= time) || rows[o + 5]! <= 0) continue;
      const src: Vec3 = [rows[o]!, rows[o + 1]!, rows[o + 2]!];
      const energy = BlastSolver.energyOf(rows, o);
      const since = time - rows[o + 3]!;
      const surface = rows[o + 6]! > 0;
      // The rigid bodies about the line from the charge to the point stand in the way too, and their faces reflect.
      const obstacles = new Map<number, Obstacle>(scene?.obstacles ?? []);
      const walls = [...(scene?.walls ?? [])];
      if (this.physics) {
        const lo: Vec3 = [Math.min(src[0], point[0]), Math.min(src[1], point[1]), Math.min(src[2], point[2])];
        const hi: Vec3 = [Math.max(src[0], point[0]), Math.max(src[1], point[1]), Math.max(src[2], point[2])];
        const pad = 0.5 * hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        for (const body of this.physics.intersectAabb(
          [lo[0] - pad, lo[1] - pad, lo[2] - pad],
          [hi[0] + pad, hi[1] + pad, hi[2] + pad],
        )) {
          if (body.colliders.length === 0) continue;
          const min: [number, number, number] = [Infinity, Infinity, Infinity],
            max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
          for (const collider of body.colliders) {
            const box = collider.aabb();
            for (let k = 0; k < 3; k++) {
              min[k] = Math.min(min[k]!, box.min[k]!);
              max[k] = Math.max(max[k]!, box.max[k]!);
            }
            for (const face of colliderFaces(collider))
              if (Math.abs(face.normal[1]) < 0.5 && face.area >= 1)
                walls.push({
                  env: -1 - body.row,
                  wall: { centre: face.centre, normal: face.normal, halfWidth: face.a, halfHeight: face.b },
                });
          }
          obstacles.set(-1 - body.row, { min, max });
        }
      }
      // The direct wave, bent round what stands between and weakened by the turn.
      const bent = this.shadowPath(src, point, obstacles, -1);
      const r = bent ? bent.length : hypot(point[0] - src[0], point[1] - src[1], point[2] - src[2]);
      if (!(r > 0)) continue;
      const free = blastAt(energy, r, this.air, surface);
      const blast = bent ? scaleBlast(free, shadowFactor(free.overpressure, bent.turn, ambient), ambient) : free;
      p += overpressureAt(blast, since - blast.arrival);
      // And the walls' reflections.
      for (const { wall } of walls) {
        const image = wallImage(src, point, wall);
        if (!image) continue;
        const c0 = Math.sqrt(1.4 * 287.05 * (this.air.temperature ?? 288.15));
        const echo = this.echo(src, point, image, energy, surface, ambient, c0);
        if (echo) p += overpressureAt(echo, since - echo.arrival);
      }
    }
    return p;
  }

  /**
   * The overpressure at `point`, Pa, sampled `rate` times a second for `seconds` from world time `start` (as
   * {@link pressureAt}): a microphone's or listener's signal, or a camera's shake to drive.
   * @throws MargoError (`unsupported`) for a rate or length that is not finite and above 0.
   */
  pressureSeries(point: Vec3, start: number, seconds: number, rate = 48000): Float32Array {
    if (!(Number.isFinite(rate) && rate > 0 && Number.isFinite(seconds) && seconds > 0 && Number.isFinite(start)))
      throw invalidExplosive(
        `Give a finite start, a length above 0 s and a rate above 0 Hz; got ${start}, ${seconds}, ${rate}.`,
      );
    const n = Math.ceil(seconds * rate);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = this.pressureAt(point, start + i / rate);
    return out;
  }

  /**
   * Each faces field's rows in world axes: a face's centre at its body's origin plus the body's rotation of its offset, its
   * normal turned by the same rotation, from the bodies field's poses (f32 origin and x y z w quaternion). `inputs` are the
   * step's ports (the host's latest otherwise); a field not yet published is left out.
   * @throws MargoError for a faces field of another layout, or a face whose body row the bodies field does not hold.
   */
  private worldFaces(bodiesRegion: Region | undefined, inputs?: ReadonlyMap<string, Port>): Float64Array[] {
    const host = this.live(),
      out: Float64Array[] = [];
    const bodies = bodiesRegion
      ? new Float32Array(
          (bodiesRegion.memory ?? host.memory).buffer,
          bodiesRegion.byteOffset,
          bodiesRegion.byteLength / 4,
        )
      : null;
    for (const field of this.facesFields) {
      const region = (inputs ?? null)?.get(field.name)?.region ?? (inputs ? undefined : host.port(field.name)?.region);
      if (!region) {
        if (inputs)
          throw invalidExplosive(`The blast needs ${field.name} (f64, layout ${FACE_LAYOUT}); add its structure.`);
        continue;
      }
      if (region.type !== 'f64' || region.layout !== FACE_LAYOUT) throw facesLayoutError(field.name, region);
      const words = new Float64Array(
        new Float64Array((region.memory ?? host.memory).buffer, region.byteOffset, region.byteLength / 8),
      );
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS) {
        const row = words[f]!;
        if (!(row >= 0)) continue;
        const o = row * BODY_WORDS;
        if (!bodies || o + 7 > bodies.length)
          throw invalidExplosive(
            `Face ${f / FACE_WORDS} of ${field.name} names body row ${row}, which the rigid bodies field does not hold; add the RigidSolver with that body.`,
          );
        const q: [number, number, number, number] = [bodies[o + 3]!, bodies[o + 4]!, bodies[o + 5]!, bodies[o + 6]!],
          c = turn(q, words[f + 1]!, words[f + 2]!, words[f + 3]!),
          n = turn(q, words[f + 4]!, words[f + 5]!, words[f + 6]!);
        words[f + 1] = bodies[o]! + c[0];
        words[f + 2] = bodies[o + 1]! + c[1];
        words[f + 3] = bodies[o + 2]! + c[2];
        words[f + 4] = n[0];
        words[f + 5] = n[1];
        words[f + 6] = n[2];
      }
      out.push(words);
    }
    return out;
  }

  /** The envelopes and walls of the faces fields as they stand (null without faces). */
  private portScene(): { obstacles: Map<number, Obstacle>; walls: { env: number; wall: Wall }[] } | null {
    if (this.facesFields.length === 0) return null;
    const host = this.live();
    const arrays = this.worldFaces(host.port(BODIES_FIELD.name)?.region);
    return arrays.length > 0 ? BlastSolver.envelopes(arrays, BlastSolver.envelopeTops(arrays)) : null;
  }
}
