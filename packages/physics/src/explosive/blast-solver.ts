// The blast as a solver of the physics framework (FIRE-04): it reads an ExplosionSolver's `explosions` field (FIRE-05) and,
// for every charge gone off, loads the rigid bodies the blast reaches. Each body takes, over each step, the reflected
// positive-phase impulse that arrives in it (the closed-form Friedlander integral between the step's start and end, so a
// step's length does not change the total), times its box's area seen from the charge, along the line from the charge, at
// its box's centre, through `bodyImpulses`; a breakable target takes the same impulse as an impact. `pressureAt` gives the
// overpressure anywhere at any time for sound and camera shake (SOUND-01, PA-66).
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
  private total = 0;

  /** @param explosions - the `explosionsField` of the ExplosionSolver whose charges make the blasts. */
  constructor(
    readonly explosions: FieldDescriptor,
    readonly id = 'blast',
  ) {
    if (!explosions || explosions.kind !== 'particleSet' || !explosions.name.endsWith(':explosions'))
      throw invalidExplosive("A BlastSolver reads an ExplosionSolver's explosionsField; pass it.");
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
    for (let o = 0; o + EXPLOSION_WORDS <= rows.length; o += EXPLOSION_WORDS) {
      const time = rows[o + 3]!;
      if (!(time < end) || rows[o + 5]! <= 0) continue;
      const energy = BlastSolver.energyOf(rows, o);
      const reach = this.reach(energy);
      const src: Vec3 = [rows[o]!, rows[o + 1]!, rows[o + 2]!];
      const far = blastAt(energy, reach, this.air);
      // Past the reach's arrival and both phases, nothing is left to apply.
      if (start - time > far.arrival + far.duration + Math.max(far.negativeDuration, far.reflectedNegativeDuration))
        continue;
      const found = this.physics!.intersectAabb(
        [src[0] - reach, src[1] - reach, src[2] - reach],
        [src[0] + reach, src[1] + reach, src[2] + reach],
      );
      for (const body of found) {
        if (body.type !== 'dynamic' || body.colliders.length === 0) continue;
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
        let incident: Wave = { point: blastAt(energy, r, this.air), direction: n, strength: 1 };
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
    return [{ field: BODY_IMPULSES_FIELD.name, region: this.impulses!, tick, cell: [0, 0, 0] }];
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    return [this.impulses!, this.delivered!];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** The work so far. */
  get counts(): BlastCounts {
    return { loads: this.loads, impulse: this.total };
  }

  /**
   * The side-on overpressure at `point` at world `time` (Pa), summed over every charge of the explosions field whose shock has
   * reached it and whose positive phase is not over: for a microphone, a listener or a camera's shake.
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
    let p = 0;
    for (let o = 0; o + EXPLOSION_WORDS <= rows.length; o += EXPLOSION_WORDS) {
      if (!(rows[o + 3]! <= time) || rows[o + 5]! <= 0) continue;
      const r = hypot(point[0] - rows[o]!, point[1] - rows[o + 1]!, point[2] - rows[o + 2]!);
      if (!(r > 0)) continue;
      const blast: BlastPoint = blastAt(BlastSolver.energyOf(rows, o), r, this.air);
      p += overpressureAt(blast, time - rows[o + 3]! - blast.arrival);
    }
    return p;
  }
}
