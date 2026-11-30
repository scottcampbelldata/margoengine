// Two-way contact between rigid shapes and the material points (Hu et al. 2018, ACM TOG 37(4), 146: the grid velocity
// of a node inside a body is projected off the body's surface velocity and the momentum it loses is the body's
// impulse). The kernel projects and sums the impulse per shape (granular-mpm-kernel/src/body.rs); this side builds each
// shape's world pose from the rigid solver's `bodies` port, or moves a kinematic shape at its set velocity, and holds
// the reaction on the body over the rigid solver's next step through `bodyForces` as impulse / dt, so the body gains
// exactly what the grid lost.
import type { Vec3 } from '@margoengine/math';
import { regionWords } from '../world/memory.js';
import type { Cell, Port, Region, SolverHost, StepContext } from '../world/solver.js';
import { BODIES_FIELD, BODY_FORCES_FIELD, BODY_WORDS, FORCE_WORDS, bodyRowsOf } from '../world/solvers/rigid.js';
import { granularMpmError } from './errors.js';

/** f64 words of one contact shape row in the kernel. */
export const SHAPE_WORDS = 26;

/**
 * A rigid shape the material points push and are pushed by. Give `body` (a rigid kernel row) for two-way coupling, or
 * leave it out for a kinematic shape that moves at `velocity` from `position`.
 */
export interface GranularContact {
  /** Sphere (`radius`), box (`halfExtents`) or capsule (`radius`, `halfLength` along its local y). */
  readonly shape: 'sphere' | 'box' | 'capsule';
  /** Sphere or capsule radius in metres. */
  readonly radius?: number;
  /** Box half extents in metres. */
  readonly halfExtents?: Vec3;
  /** Capsule half length of its axis segment in metres. */
  readonly halfLength?: number;
  /** Rigid body row whose pose and velocity the shape follows, and which takes the reaction. */
  readonly body?: number;
  /** Shape centre in the body's frame (with `body`) or in the solver cell (kinematic), metres. Default zero. */
  readonly offset?: Vec3;
  /** Shape rotation as a unit quaternion [x, y, z, w], in the body's frame or the world. Default identity. */
  readonly rotation?: readonly [number, number, number, number];
  /** Kinematic shape velocity in m/s. Default zero. Ignored with `body`. */
  readonly velocity?: Vec3;
  /** Coulomb friction between the material and the shape. Default 0. */
  readonly friction?: number;
}

type Quat = readonly [number, number, number, number];

function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

function multiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a,
    [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function finite(values: readonly number[], length: number, name: string): void {
  if (values?.length !== length || !values.every(Number.isFinite)) throw granularMpmError(`Pass a finite ${name}.`);
}

/** The contact table: kernel rows, kinematic poses, impulse ledgers and the held body forces. */
export class GranularContacts {
  readonly shapes: Region;
  readonly impulses: Region;
  private readonly kinematic: Region;
  private readonly total: Region;
  private readonly clock: Region;
  private readonly forces?: Region;
  private readonly rows: number;
  private readonly local: { kind: number; half: Vec3; offset: Vec3; rotation: Quat; friction: number }[];

  constructor(
    private readonly host: SolverHost,
    private readonly contacts: readonly GranularContact[],
    private readonly id: string,
    private readonly cellSize: number,
    coupled: boolean,
  ) {
    const allocate = (name: string, words: number) => host.allocate(name, 8 * Math.max(words, 1), 'f64', 1);
    this.local = contacts.map((contact) => {
      if (!contact || typeof contact !== 'object') throw granularMpmError('Supply a settings object for each contact.');
      const kind = ['sphere', 'box', 'capsule'].indexOf(contact.shape);
      if (kind < 0) throw granularMpmError('Choose a sphere, box or capsule contact shape.');
      const positive = (value: number | undefined, name: string) => {
        if (!(value! > 0 && Number.isFinite(value))) throw granularMpmError(`Pass a finite positive contact ${name}.`);
        return value!;
      };
      let half: Vec3;
      if (kind === 1) {
        finite(contact.halfExtents!, 3, 'box half extents');
        half = contact.halfExtents!.map((v) => positive(v, 'half extent')) as unknown as Vec3;
      } else half = [positive(contact.radius, 'radius'), kind === 2 ? positive(contact.halfLength, 'half length') : 0, 0];
      const offset = contact.offset ?? [0, 0, 0];
      finite(offset, 3, 'contact offset');
      const rotation = contact.rotation ?? [0, 0, 0, 1];
      finite(rotation, 4, 'contact rotation');
      const norm = Math.hypot(...rotation);
      if (Math.abs(norm - 1) > 1e-6) throw granularMpmError('Pass a unit quaternion for the contact rotation.');
      const friction = contact.friction ?? 0;
      if (!(friction >= 0 && Number.isFinite(friction))) throw granularMpmError('Pass a finite nonnegative friction.');
      if (contact.body !== undefined && !coupled)
        throw granularMpmError('Load the granular solver with bodies: true to couple contacts to rigid bodies.');
      if (contact.body !== undefined && !(Number.isSafeInteger(contact.body) && contact.body >= 0))
        throw granularMpmError('Choose a nonnegative rigid body row for the contact.');
      if (contact.velocity) finite(contact.velocity, 3, 'kinematic contact velocity');
      return { kind, half, offset: [...offset] as Vec3, rotation: rotation as Quat, friction };
    });
    const rigid = contacts.map((c) => c.body).filter((row): row is number => row !== undefined);
    this.rows = coupled ? bodyRowsOf(host, id, rigid) : 0;
    this.shapes = allocate('granular-mpm-contact-shapes', contacts.length * SHAPE_WORDS);
    this.impulses = allocate('granular-mpm-contact-impulses', contacts.length * 6);
    this.kinematic = allocate('granular-mpm-kinematic-centres', contacts.length * 3);
    this.total = allocate('granular-mpm-contact-impulse-total', contacts.length * 6);
    this.clock = allocate('granular-mpm-contact-clock', 3);
    if (coupled) this.forces = allocate('granular-mpm-body-forces', this.rows * FORCE_WORDS);
    const centres = this.words(this.kinematic);
    this.local.forEach((shape, i) => centres.set(shape.offset, 3 * i));
  }

  get count(): number {
    return this.contacts.length;
  }

  /** Writes every shape row for this step: rigid poses from `bodies`, kinematic ones at their current centre. */
  prepare(context: StepContext, cell: Cell): void {
    const rows = this.words(this.shapes);
    const port = context.inputs.get(BODIES_FIELD.name);
    const coupled = this.contacts.some((c) => c.body !== undefined);
    let bodies: Float32Array | undefined;
    let shift: Vec3 = [0, 0, 0];
    if (coupled) {
      if (!port) throw granularMpmError('Add the rigid solver before stepping coupled granular contacts.', 'state');
      if (port.region.type !== 'f32' || port.region.layout !== 2)
        throw granularMpmError('Connect the rigid solver bodies port of layout 2.', 'state');
      const memory = port.region.memory ?? this.host.memory;
      bodies = new Float32Array(memory.buffer, port.region.byteOffset, port.region.byteLength / 4);
      shift = port.cell.map((c, i) => (c - cell[i]!) * this.cellSize) as unknown as Vec3;
      // The body must have stepped once, over a step as long as ours, between our last step and this one, or the
      // force we held would have acted over a different time than the impulse it carries.
      const clock = this.words(this.clock);
      if (clock[2] === 1 && (port.tick - clock[1]! !== context.tick - clock[0]! || port.tick <= clock[1]!))
        throw granularMpmError(
          'Step the rigid solver at the granular solver rate level and couple them staggered, so each held force acts over one granular step.',
          'state',
        );
      clock.set([context.tick, port.tick, 1]);
    }
    const centres = this.words(this.kinematic);
    this.contacts.forEach((contact, i) => {
      const shape = this.local[i]!;
      let centre: Vec3, rotation: Quat, pivot: Vec3, velocity: Vec3, spin: Vec3;
      if (contact.body !== undefined) {
        const at = contact.body * BODY_WORDS;
        if (at + BODY_WORDS > bodies!.length) throw granularMpmError('Choose a body row the rigid port holds.');
        const origin: Vec3 = [bodies![at]! + shift[0], bodies![at + 1]! + shift[1], bodies![at + 2]! + shift[2]];
        const q: Quat = [bodies![at + 3]!, bodies![at + 4]!, bodies![at + 5]!, bodies![at + 6]!];
        const arm = rotate(q, shape.offset);
        centre = [origin[0] + arm[0], origin[1] + arm[1], origin[2] + arm[2]];
        rotation = multiply(q, shape.rotation);
        pivot = [bodies![at + 7]! + shift[0], bodies![at + 8]! + shift[1], bodies![at + 9]! + shift[2]];
        velocity = [bodies![at + 10]!, bodies![at + 11]!, bodies![at + 12]!];
        spin = [bodies![at + 13]!, bodies![at + 14]!, bodies![at + 15]!];
      } else {
        centre = [centres[3 * i]!, centres[3 * i + 1]!, centres[3 * i + 2]!];
        rotation = shape.rotation;
        pivot = centre;
        velocity = contact.velocity ?? [0, 0, 0];
        spin = [0, 0, 0];
      }
      const axes = [rotate(rotation, [1, 0, 0]), rotate(rotation, [0, 1, 0]), rotate(rotation, [0, 0, 1])];
      rows.set(
        [...centre, ...axes.flat(), ...shape.half, shape.kind, ...pivot, ...velocity, ...spin, shape.friction],
        i * SHAPE_WORDS,
      );
    });
  }

  /** After an accepted step: books the impulses, moves kinematic shapes and holds the reaction on the bodies. */
  commit(dt: number): void {
    const impulses = this.words(this.impulses);
    const total = this.words(this.total);
    for (let i = 0; i < impulses.length; i++) total[i]! += impulses[i]!;
    const centres = this.words(this.kinematic);
    this.contacts.forEach((contact, i) => {
      if (contact.body !== undefined || !contact.velocity) return;
      for (let k = 0; k < 3; k++) centres[3 * i + k]! += contact.velocity[k]! * dt;
    });
    if (!this.forces) return;
    const forces = this.words(this.forces);
    forces.fill(0);
    this.contacts.forEach((contact, i) => {
      if (contact.body === undefined) return;
      for (let k = 0; k < 6; k++) forces[contact.body * FORCE_WORDS + k]! += impulses[6 * i + k]! / dt;
    });
    if (!forces.every(Number.isFinite))
      throw granularMpmError('Use contact speeds and masses that keep the body reaction finite.');
  }

  /** Impulse the shape took from the material over the last step, linear then angular about the pivot, N s. */
  last(index: number): { linear: Vec3; angular: Vec3 } {
    return this.read(this.impulses, index);
  }

  /** Impulse the shape has taken from the material since the start, N s. */
  cumulative(index: number): { linear: Vec3; angular: Vec3 } {
    return this.read(this.total, index);
  }

  centre(index: number): Vec3 {
    const rows = this.words(this.shapes);
    return [rows[index * SHAPE_WORDS]!, rows[index * SHAPE_WORDS + 1]!, rows[index * SHAPE_WORDS + 2]!];
  }

  ports(tick: number, cell: Cell): Port[] {
    return this.forces ? [{ field: BODY_FORCES_FIELD.name, region: this.forces, tick, cell }] : [];
  }

  regions(): readonly Region[] {
    return [this.kinematic, this.total, this.clock, ...(this.forces ? [this.forces] : [])];
  }

  private read(region: Region, index: number): { linear: Vec3; angular: Vec3 } {
    if (!Number.isInteger(index) || index < 0 || index >= this.count)
      throw granularMpmError('Choose an existing granular contact index.');
    const w = this.words(region);
    const at = 6 * index;
    return { linear: [w[at]!, w[at + 1]!, w[at + 2]!], angular: [w[at + 3]!, w[at + 4]!, w[at + 5]!] };
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }
}
