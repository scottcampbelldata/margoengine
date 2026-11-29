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
  dragImpulseSoFar,
  impulseSoFar,
  machTransition,
  negativeImpulseSoFar,
  overpressureAt,
  projectedArea,
  reflectionCoefficient,
  scaledOverpressure,
  triplePointHeight,
} from './blast.js';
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
import { EXPLOSION_WORDS, type ImpactTarget } from './solver.js';

/** What a {@link BlastSolver} is made from. */
export interface BlastParams {
  /** The rigid world whose bodies the blast loads (the Physics the RigidSolver steps). */
  readonly physics: Physics;
  /** The air (default 101,325 Pa, 288.15 K). */
  readonly air?: Atmosphere;
  /** The side-on overpressure below which the blast is not applied, Pa (default 200: a window pane's tenth). */
  readonly threshold?: number;
  /** What takes each body's blast impulse as an impact (a BreakableWorld, BREAK-01). */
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
 * centre (3), its outward unit normal (3), its area m^2, its envelope's id, the envelope's height H, its width W across the
 * blast and its depth along it, m. A row whose body row is below 0 or whose area is 0 is empty.
 */
export const FACE_WORDS = 12;
/** The layout version of a faces field. */
export const FACE_LAYOUT = 1;
/**
 * Words of a face's load in the blast's `'<id>:faceLoads'` field (layout {@link FACE_LOAD_LAYOUT}, f64), one row per face
 * row of the faces fields in the order given: the net pressure at the step's end, Pa (positive inward); the inward impulse
 * this step, N s (applied to the face's body by the blast); the world time the first wave reached it, s (-1 before); and
 * the highest pressure so far, Pa.
 */
export const FACE_LOAD_WORDS = 4;
/** The layout version of a face loads field. */
export const FACE_LOAD_LAYOUT = 1;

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
}

/** Slots of a charge and body's delivered impulse: a vector for the incident wave, one for the ground-reflected wave. */
const SLOTS = 6;

/** A wave a body meets: the blast at its distance, the way it travels, and its strength over the free-air blast's. */
interface Wave {
  readonly point: BlastPoint;
  readonly direction: Vec3;
  readonly strength: number;
}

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
    this.faceLoadsField =
      faces.length > 0
        ? {
            name: `${id}:faceLoads`,
            kind: 'surfaceSampleSet',
            quantity: 'face net pressure, inward impulse this step, arrival time and peak pressure',
            unit: 'Pa, N s, s, Pa',
            centring: 'particle',
          }
        : null;
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: this.explosions, access: 'read' },
        { field: BODIES_FIELD, access: 'read' },
        { field: BODY_IMPULSES_FIELD, access: 'accumulate' },
        ...this.facesFields.map((field) => ({ field, access: 'read' as const })),
        ...(this.faceLoadsField ? [{ field: this.faceLoadsField, access: 'write' as const }] : []),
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
      throw invalidExplosive('breakables must have applyImpact(point, impulse), as a BreakableWorld does.');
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
        throw invalidExplosive(
          `Add the structure that writes ${field.name} (f64, layout ${FACE_LAYOUT}) to the world before the BlastSolver.`,
        );
      faceRows += Math.floor(facePort.region.byteLength / 8 / FACE_WORDS);
    }
    this.faceRows = faceRows;
    if (this.faceLoadsField) {
      this.faceLoads = host.allocate('blast-face-loads', Math.max(1, faceRows) * FACE_LOAD_WORDS * 8, 'f64', FACE_LOAD_LAYOUT);
      new Float64Array(host.memory.buffer, this.faceLoads.byteOffset, this.faceLoads.byteLength / 8).fill(-1);
      const loads = new Float64Array(host.memory.buffer, this.faceLoads.byteOffset, this.faceLoads.byteLength / 8);
      for (let i = 0; i < loads.length; i += FACE_LOAD_WORDS) {
        loads[i] = 0;
        loads[i + 1] = 0;
        loads[i + 3] = 0;
      }
      this.faceDelivered = host.allocate('blast-face-delivered', Math.max(1, charges * faceRows) * 8, 'f64', 1);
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
    const impulses = new Float64Array(host.memory.buffer, this.impulses!.byteOffset, this.impulses!.byteLength / 8);
    impulses.fill(0);
    const delivered = new Float64Array(host.memory.buffer, this.delivered!.byteOffset, this.delivered!.byteLength / 8);
    // The structures' faces, and the bodies they cover: those load through their faces, not their boxes.
    const faceArrays: Float64Array[] = [];
    const faced = new Set<number>();
    for (const field of this.facesFields) {
      const region = context.inputs.get(field.name)?.region;
      if (!region || region.type !== 'f64' || region.layout !== FACE_LAYOUT)
        throw new MargoError('state', `The blast needs ${field.name} (f64, layout ${FACE_LAYOUT}); add its structure.`);
      const words = new Float64Array((region.memory ?? host.memory).buffer, region.byteOffset, region.byteLength / 8);
      faceArrays.push(words);
      for (let f = 0; f + FACE_WORDS <= words.length; f += FACE_WORDS)
        if (words[f]! >= 0 && words[f + 7]! > 0) faced.add(words[f]!);
    }
    const faceLoads = this.faceLoads
      ? new Float64Array(host.memory.buffer, this.faceLoads.byteOffset, this.faceLoads.byteLength / 8)
      : null;
    if (faceLoads)
      for (let i = 0; i < faceLoads.length; i += FACE_LOAD_WORDS) {
        faceLoads[i] = 0;
        faceLoads[i + 1] = 0;
      }
    const tops = faceArrays.length > 0 ? BlastSolver.envelopeTops(faceArrays) : null;
    const scene = faceArrays.length > 0 ? BlastSolver.envelopes(faceArrays, tops!) : null;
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
      if (faceLoads)
        this.loadFaces(o / EXPLOSION_WORDS, src, energy, surface, time, start, end, faceArrays, tops!, scene!, faceLoads, bodies, impulses);
      const found = this.physics!.intersectAabb(
        [src[0] - reach, src[1] - reach, src[2] - reach],
        [src[0] + reach, src[1] + reach, src[2] + reach],
      );
      for (const body of found) {
        if (body.type !== 'dynamic' || body.colliders.length === 0 || faced.has(body.row)) continue;
        const row = body.row;
        if (row * BODY_WORDS + 16 >= bodies.length || !(bodies[row * BODY_WORDS + 16]! > 0)) continue;
        const min = [Infinity, Infinity, Infinity],
          max = [-Infinity, -Infinity, -Infinity];
        for (const collider of body.colliders) {
          const box = collider.aabb();
          for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k]!, box.min[k]!);
            max[k] = Math.max(max[k]!, box.max[k]!);
          }
        }
        const centre: Vec3 = [(min[0]! + max[0]!) / 2, (min[1]! + max[1]!) / 2, (min[2]! + max[2]!) / 2];
        const half: Vec3 = [(max[0]! - min[0]!) / 2, (max[1]! - min[1]!) / 2, (max[2]! - min[2]!) / 2];
        const d: Vec3 = [centre[0] - src[0], centre[1] - src[1], centre[2] - src[2]];
        const r = hypot(d[0], d[1], d[2]);
        if (!(r > 0) || r > reach) continue;
        const n: Vec3 = [d[0] / r, d[1] / r, d[2] / r];
        const slot = ((o / EXPLOSION_WORDS) * this.rows + row) * SLOTS;
        if (slot + SLOTS > delivered.length) continue;
        // The waves it meets: the incident one, and for a charge in the air its reflection off the ground, merged with it
        // into a Mach stem below the triple point.
        let incident: Wave = { point: blastAt(energy, r, this.air, surface), direction: n, strength: 1 };
        let reflectedWave: Wave | null = null;
        const height = this.groundHeight === null ? 0 : src[1] - this.groundHeight;
        if (this.groundHeight !== null && rows[o + 6]! === 0 && height > 0) {
          const across = hypot(d[0], d[2]);
          const toGround = hypot(across, height);
          const onGround = blastAt(energy, toGround, this.air);
          const alphaGround = atan2(across, height);
          const groundCr = reflectionCoefficient(onGround.overpressure, alphaGround, this.air.pressure ?? 101325);
          const transition = machTransition(onGround.overpressure, this.air.pressure ?? 101325);
          const stem = alphaGround > transition ? triplePointHeight(energy, height, across) : 0;
          if (stem > 0 && centre[1] - this.groundHeight < stem && across > 0)
            incident = {
              point: onGround,
              direction: [d[0] / across, 0, d[2] / across],
              strength: groundCr,
            };
          else {
            const image: Vec3 = [centre[0] - src[0], centre[1] - (2 * this.groundHeight - src[1]), centre[2] - src[2]];
            const ri = hypot(image[0], image[1], image[2]);
            if (ri > 0 && groundCr > 1)
              reflectedWave = {
                point: blastAt(energy, ri, this.air),
                direction: [image[0] / ri, image[1] / ri, image[2] / ri],
                strength: groundCr - 1,
              };
          }
        }
        const j = [0, 0, 0];
        const since = end - time;
        // Each wave's arrived impulse on the box, as a vector, less what was delivered: so a body that moves during the
        // blast gets the whole of it once.
        const deliver = (wave: Wave | null, base: number) => {
          const target = wave ? this.load(wave, half, since) : [0, 0, 0];
          for (let k = 0; k < 3; k++) {
            j[k] = j[k]! + target[k]! - delivered[slot + base + k]!;
            delivered[slot + base + k] = target[k]!;
          }
        };
        deliver(incident, 0);
        deliver(reflectedWave, 3);
        if (j[0] === 0 && j[1] === 0 && j[2] === 0) continue;
        const at = row * BODY_WORDS,
          w = row * IMPULSE_WORDS;
        const arm: Vec3 = [centre[0] - bodies[at + 7]!, centre[1] - bodies[at + 8]!, centre[2] - bodies[at + 9]!];
        const [jx, jy, jz] = j as [number, number, number];
        impulses[w] = impulses[w]! + jx;
        impulses[w + 1] = impulses[w + 1]! + jy;
        impulses[w + 2] = impulses[w + 2]! + jz;
        impulses[w + 3] = impulses[w + 3]! + (arm[1] * jz - arm[2] * jy);
        impulses[w + 4] = impulses[w + 4]! + (arm[2] * jx - arm[0] * jz);
        impulses[w + 5] = impulses[w + 5]! + (arm[0] * jy - arm[1] * jx);
        this.breakables?.applyImpact(centre, [jx, jy, jz]);
        this.loads++;
        this.total += hypot(jx, jy, jz);
      }
    }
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
        if (!(words[f]! >= 0 && words[f + 7]! > 0)) continue;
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
        if (!(words[f]! >= 0 && words[f + 7]! > 0)) continue;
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
   * Loads the structures' faces with charge `charge` (at `src`, of `energy` J, gone off at `time`) over the step from `start`
   * to `end`: each face's wave by face-load.ts, its impulse so far less what was delivered applied to its body inward at its
   * centre, and its row of the face loads.
   */
  private loadFaces(
    charge: number,
    src: Vec3,
    energy: number,
    surface: boolean,
    time: number,
    start: number,
    end: number,
    faceArrays: readonly Float64Array[],
    tops: Map<number, number>,
    scene: { obstacles: Map<number, Obstacle>; walls: { env: number; wall: Wall }[] },
    faceLoads: Float64Array,
    bodies: Float32Array,
    impulses: Float64Array,
  ): void {
    const host = this.live();
    const ambient = this.air.pressure ?? 101325;
    const c0 = Math.sqrt(1.4 * 287.05 * (this.air.temperature ?? 288.15));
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
        if (!(row >= 0 && area > 0)) continue;
        const slot = charge * this.faceRows + index;
        if (slot >= delivered.length) continue;
        const c: Vec3 = [words[f + 1]!, words[f + 2]!, words[f + 3]!];
        const n: Vec3 = [words[f + 4]!, words[f + 5]!, words[f + 6]!];
        const H = words[f + 9]!,
          W = words[f + 10]!,
          depth = words[f + 11]!;
        const env = words[f + 8]!;
        // Until the earliest any wave could reach the face (its nearest point by the straight line, which every bent or
        // reflected path is at least as long as), there is nothing to work out.
        const straight = hypot(c[0] - src[0], c[1] - src[1], c[2] - src[2]);
        const nearest = Math.max(straight - (H + W + depth), straight * 1e-3);
        if (end - time < blastAt(energy, nearest, this.air, surface).arrival) continue;
        // Seen from the charge, or round what stands between: then the wave comes from the edge it bent at, the blast at
        // the bent path's length, weakened by the turn.
        const lookout: Vec3 = [c[0] + n[0] * 0.01, c[1] + n[1] * 0.01, c[2] + n[2] * 0.01];
        const bent = this.shadowPath(src, lookout, scene.obstacles, env);
        const from = bent ? bent.via : src;
        const d: Vec3 = [c[0] - from[0], c[1] - from[1], c[2] - from[2]];
        const leg = hypot(d[0], d[1], d[2]);
        if (!(leg > 0)) continue;
        const r = bent ? bent.length : leg;
        const cos = -(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / leg;
        // Where the face's wave starts: a face toward the charge at its centre; one along the wave at its near edge, half
        // its span nearer; one turned away (a rear wall) at the envelope's back top edge, the wave then crossing its height.
        let distance = r,
          span = 0;
        if (cos <= 0) {
          if (cos < -0.5 && !bent) {
            const top = tops.get(env) ?? c[1];
            distance = hypot(c[0] - src[0], top - src[1], c[2] - src[2]);
            span = Math.max(0, top - c[1]) * 2;
          } else {
            span = depth;
            distance = Math.max(r - depth / 2, r * 1e-3);
          }
        }
        const free = blastAt(energy, distance, this.air, surface);
        this.waveCount++;
        if (bent) this.shadowCount++;
        const point = bent ? scaleBlast(free, shadowFactor(free.overpressure, bent.turn, ambient), ambient) : free;
        if (point.overpressure < this.threshold) continue;
        const wave: FaceWave = faceWave(point, cos, H, W, span, ambient, c0);
        // Channelling: the walls of other envelopes that face the charge and this face reflect a second wave to it.
        const echoes: { wave: FaceWave; arrival: number }[] = [];
        for (const { env: other, wall } of scene.walls) {
          if (other === env) continue;
          const image = wallImage(src, c, wall);
          if (!image) continue;
          this.reflectionCount++;
          const echo = this.echo(src, c, image, energy, surface, ambient, c0);
          if (!echo) continue;
          if (echo.overpressure < this.threshold) continue;
          const e: Vec3 = [c[0] - image.at[0], c[1] - image.at[1], c[2] - image.at[2]];
          const le = hypot(e[0], e[1], e[2]);
          if (!(le > 0)) continue;
          const ecos = -(n[0] * e[0] + n[1] * e[1] + n[2] * e[2]) / le;
          echoes.push({ wave: faceWave(echo, ecos, H, W, ecos <= 0 ? depth : 0, ambient, c0), arrival: echo.arrival });
        }
        const since = end - time - point.arrival;
        let target = area * faceImpulse(wave, since);
        for (const echo of echoes) target += area * faceImpulse(echo.wave, end - time - echo.arrival);
        const dj = target - delivered[slot]!;
        delivered[slot] = target;
        const out = index * FACE_LOAD_WORDS;
        if (since > 0) {
          let pressure = facePressure(wave, since);
          for (const echo of echoes) pressure += facePressure(echo.wave, end - time - echo.arrival);
          faceLoads[out] = faceLoads[out]! + pressure;
          const arrived = time + point.arrival;
          if (faceLoads[out + 2]! < 0 || arrived < faceLoads[out + 2]!) faceLoads[out + 2] = arrived;
          // The step's highest pressure: at its end, at the wave's arrival, and for a face along the wave where its span's
          // average peaks (once the wave has crossed it, or the positive phase has passed, whichever is first), if inside.
          let peak = pressure;
          const from = start - time - point.arrival;
          for (const at of [0, Math.min(wave.crossing, point.duration)])
            if (at > from && at <= since) peak = Math.max(peak, facePressure(wave, at));
          if (peak > faceLoads[out + 3]!) faceLoads[out + 3] = peak;
        }
        if (dj === 0) continue;
        faceLoads[out + 1] = faceLoads[out + 1]! + dj;
        // Pressure pushes inward, against the outward normal, at the face's centre.
        const j: Vec3 = [-n[0] * dj, -n[1] * dj, -n[2] * dj];
        const at = row * BODY_WORDS,
          w = row * IMPULSE_WORDS;
        if (at + 9 >= bodies.length || w + 5 >= impulses.length) continue;
        const arm: Vec3 = [c[0] - bodies[at + 7]!, c[1] - bodies[at + 8]!, c[2] - bodies[at + 9]!];
        impulses[w] = impulses[w]! + j[0];
        impulses[w + 1] = impulses[w + 1]! + j[1];
        impulses[w + 2] = impulses[w + 2]! + j[2];
        impulses[w + 3] = impulses[w + 3]! + (arm[1] * j[2] - arm[2] * j[1]);
        impulses[w + 4] = impulses[w + 4]! + (arm[2] * j[0] - arm[0] * j[2]);
        impulses[w + 5] = impulses[w + 5]! + (arm[0] * j[1] - arm[1] * j[0]);
        this.faceCount++;
        this.total += Math.abs(dj);
      }
  }

  /**
   * The impulse, N s, a wave has given a box of half extents `half` by `since` seconds after the detonation (diffraction and
   * drag loading). The faces it meets take the side-on pressure (positive phase, then negative), plus the reflected excess
   * over side-on at each face's angle of incidence until that face clears, 4 S / ((1 + S / G) c0) with S and G the smaller
   * and larger of its half sides (UFC 3-340-02's clearing time, as the JRC restates it, eq 13); the faces behind take the
   * same side-on pressure a transit time L / U later, pushing back; and the blast wind drags on the area it sees.
   */
  private load(wave: Wave, half: Vec3, since: number): number[] {
    const { point, direction, strength } = wave;
    const ambient = this.air.pressure ?? 101325;
    const c0 = Math.sqrt(1.4 * 287.05 * (this.air.temperature ?? 288.15));
    const t = since - point.arrival;
    const out = [0, 0, 0];
    if (!(t > 0)) return out;
    const p = point.overpressure * strength;
    const sideOn = (tt: number) =>
      strength * (impulseSoFar(point, tt) - (this.negative ? negativeImpulseSoFar(point, tt) : 0));
    const length =
      2 * (Math.abs(direction[0]) * half[0] + Math.abs(direction[1]) * half[1] + Math.abs(direction[2]) * half[2]);
    const transit = length / (c0 * Math.sqrt(1 + ((2.4 / 2.8) * p) / ambient));
    const behind = sideOn(t - transit);
    const front = sideOn(t);
    for (let axis = 0; axis < 3; axis++) {
      const c = direction[axis]!;
      if (!(Math.abs(c) > 1e-12)) continue;
      const a = half[(axis + 1) % 3]!,
        b = half[(axis + 2) % 3]!;
      const area = 4 * a * b;
      const alpha = atan2(Math.sqrt(Math.max(0, 1 - c * c)), Math.abs(c));
      const cr = reflectionCoefficient(p, Math.min(alpha, Math.PI / 2), ambient);
      const S = Math.min(a, b),
        G = Math.max(a, b);
      const clearing = (4 * S) / ((1 + S / G) * c0);
      const excess = (cr - 1) * strength * impulseSoFar(point, Math.min(t, clearing));
      // The facing face pushes along the wave's travel on this axis; the one behind pushes back.
      out[axis] = Math.sign(c) * area * (front + excess - behind);
    }
    const q = strength * strength * dragImpulseSoFar(point, t);
    const drag = projectedArea(half, direction) * this.drag * q;
    for (let k = 0; k < 3; k++) out[k] = out[k]! + direction[k]! * drag;
    return out;
  }

  exportPorts(tick: number): readonly Port[] {
    this.live();
    const ports: Port[] = [{ field: BODY_IMPULSES_FIELD.name, region: this.impulses!, tick, cell: [0, 0, 0] }];
    if (this.faceLoadsField && this.faceLoads)
      ports.push({ field: this.faceLoadsField.name, region: this.faceLoads, tick, cell: [0, 0, 0] });
    return ports;
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    return [
      this.impulses!,
      this.delivered!,
      ...(this.faceLoads ? [this.faceLoads] : []),
      ...(this.faceDelivered ? [this.faceDelivered] : []),
    ];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /**
   * Face `index`'s load (its row across the faces fields in order): the net pressure at the last step's end, Pa; the inward
   * impulse that step, N s; the time the first wave reached it, s (-1 before); and the highest pressure so far, Pa.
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
      // The direct wave, bent round what stands between and weakened by the turn.
      const bent = this.shadowPath(src, point, scene?.obstacles ?? new Map(), -1);
      const r = bent ? bent.length : hypot(point[0] - src[0], point[1] - src[1], point[2] - src[2]);
      if (!(r > 0)) continue;
      const free = blastAt(energy, r, this.air, surface);
      const blast = bent ? scaleBlast(free, shadowFactor(free.overpressure, bent.turn, ambient), ambient) : free;
      p += overpressureAt(blast, since - blast.arrival);
      // And the walls' reflections.
      for (const { wall } of scene?.walls ?? []) {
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
      throw invalidExplosive(`Give a finite start, a length above 0 s and a rate above 0 Hz; got ${start}, ${seconds}, ${rate}.`);
    const n = Math.ceil(seconds * rate);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = this.pressureAt(point, start + i / rate);
    return out;
  }

  /** The envelopes and walls of the faces fields as they stand (null without faces). */
  private portScene(): { obstacles: Map<number, Obstacle>; walls: { env: number; wall: Wall }[] } | null {
    if (this.facesFields.length === 0) return null;
    const host = this.live();
    const arrays: Float64Array[] = [];
    for (const field of this.facesFields) {
      const region = host.port(field.name)?.region;
      if (!region) continue;
      arrays.push(new Float64Array((region.memory ?? host.memory).buffer, region.byteOffset, region.byteLength / 8));
    }
    return arrays.length > 0 ? BlastSolver.envelopes(arrays, BlastSolver.envelopeTops(arrays)) : null;
  }
}
