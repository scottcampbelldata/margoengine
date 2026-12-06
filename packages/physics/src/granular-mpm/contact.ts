// Two-way contact between rigid shapes and the material points (Hu et al. 2018, ACM TOG 37(4), 146: the grid velocity
// of a node inside a body is projected off the body's surface velocity and the momentum it loses is the body's
// impulse). The kernel projects and sums the impulse per shape (granular-mpm-kernel/src/body.rs); this side builds each
// shape's world pose from the rigid solver's `bodies` port, or moves a kinematic shape at its set velocity, and holds
// the reaction on the body over the rigid solver's next step through `bodyForces` as impulse / dt, so the body gains
// exactly what the grid lost.
import type { Vec3 } from '@margoengine/math';
import { hypot } from '@margoengine/math/pinned';
import { kernelHull } from '../hull.js';
import { regionWords } from '../world/memory.js';
import type { Cell, Port, Region, SolverHost, StepContext } from '../world/solver.js';
import { BODIES_FIELD, BODY_FORCES_FIELD, BODY_WORDS, FORCE_WORDS, bodyRowsOf } from '../world/solvers/rigid.js';
import { granularMpmError } from './errors.js';

/** f64 words of one contact shape row in the kernel. */
export const SHAPE_WORDS = 26;
/** f64 words of one hull face plane in the kernel: outward unit normal, then offset. */
export const FACE_WORDS = 4;

/**
 * A rigid shape the material points push and are pushed by. Give `body` (a rigid kernel row) for two-way coupling, or
 * leave it out for a kinematic shape that moves at `velocity` from `position`.
 */
export interface GranularContact {
  /**
   * Sphere (`radius`), box (`halfExtents`), capsule (`radius`, `halfLength` along its local y) or the convex hull of
   * `points` (a collision hull's vertices). Several hull contacts on one body make a convex set for a concave part.
   */
  readonly shape: 'sphere' | 'box' | 'capsule' | 'hull';
  /** Hull vertices, x y z after x y z in metres, in the shape's frame (after `offset` and `rotation`). */
  readonly points?: ArrayLike<number>;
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

/**
 * A hull's face planes about its vertex mean, sorted by the main axis of each normal (x, y, z; positive first), so a
 * hull of a box's corners lists its faces as the box contact tests them. Returns the planes, the mean and the
 * bounding radius about it.
 */
export function hullPlanes(points: ArrayLike<number>): { planes: number[]; centre: Vec3; radius: number } {
  const { vertices, faces } = kernelHull(points);
  const sum = [0, 0, 0];
  for (const v of vertices) for (let k = 0; k < 3; k++) sum[k]! += v[k]! / vertices.length;
  const centre: Vec3 = [sum[0]!, sum[1]!, sum[2]!];
  const local = vertices.map((v) => [v[0] - centre[0], v[1] - centre[1], v[2] - centre[2]] as Vec3);
  const rows = faces.map((face) => {
    // Newell's normal of the polygon, exact for an axis-aligned face.
    const n = [0, 0, 0];
    for (let i = 0; i < face.length; i++) {
      const a = local[face[i]!]!,
        b = local[face[(i + 1) % face.length]!]!;
      n[0] += (a[1] - b[1]) * (a[2] + b[2]);
      n[1] += (a[2] - b[2]) * (a[0] + b[0]);
      n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const length = hypot(n[0]!, n[1]!, n[2]!);
    if (!(length > 0)) throw granularMpmError('Pass hull points that span a volume.');
    // + 0 turns a negative zero into zero, so a box face's normal has the bits of the box contact's.
    const normal: Vec3 = [n[0]! / length + 0, n[1]! / length + 0, n[2]! / length + 0];
    let offset = -Infinity;
    for (const i of face)
      offset = Math.max(offset, normal[0] * local[i]![0] + normal[1] * local[i]![1] + normal[2] * local[i]![2]);
    let axis = 0;
    for (let k = 1; k < 3; k++) if (Math.abs(normal[k]!) > Math.abs(normal[axis]!)) axis = k;
    return { key: 2 * axis + (normal[axis]! < 0 ? 1 : 0), plane: [...normal, offset] };
  });
  rows.sort((a, b) => a.key - b.key);
  let radius = 0;
  for (const v of local) radius = Math.max(radius, hypot(v[0], v[1], v[2]));
  return { planes: rows.flatMap((row) => row.plane), centre, radius };
}

/**
 * Cuts a triangle mesh into `count` slabs of equal width along `axis` and returns each slab's points for a hull
 * contact: the vertices inside it and the points where mesh edges cross its two cut planes, so neighbouring hulls meet
 * on the cut. A ship's hull is close to convex in every cross-section, so slabs along its length make a convex set
 * that keeps its sheer, flare and the rake of its stem; one hull of the whole piece would fill those in.
 */
export function convexSlices(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  count: number,
  axis: 0 | 1 | 2 = 0,
): number[][] {
  if (!Number.isInteger(count) || count < 1) throw granularMpmError('Choose a whole positive number of slices.');
  const vertices = positions.length / 3;
  if (!Number.isInteger(vertices) || indices.length % 3)
    throw granularMpmError('Pass x, y, z positions and triangles.');
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < vertices; i++) {
    low = Math.min(low, positions[3 * i + axis]!);
    high = Math.max(high, positions[3 * i + axis]!);
  }
  const width = (high - low) / count;
  if (!(width > 0)) throw granularMpmError('Pass a mesh with length along the slicing axis.');
  const slab = (value: number) => Math.min(count - 1, Math.max(0, Math.floor((value - low) / width)));
  const slices: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < vertices; i++)
    slices[slab(positions[3 * i + axis]!)]!.push(positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!);
  for (let t = 0; t < indices.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e]!,
        b = indices[t + ((e + 1) % 3)]!;
      if (a > b) continue;
      const pa = positions[3 * a + axis]!,
        pb = positions[3 * b + axis]!;
      for (let cut = slab(Math.min(pa, pb)) + 1; cut <= slab(Math.max(pa, pb)); cut++) {
        const plane = low + cut * width;
        const f = (plane - pa) / (pb - pa);
        const point = [0, 1, 2].map((k) => positions[3 * a + k]! + f * (positions[3 * b + k]! - positions[3 * a + k]!));
        point[axis] = plane;
        slices[cut - 1]!.push(...point);
        slices[cut]!.push(...point);
      }
    }
  return slices.filter((points) => points.length >= 12);
}

function finite(values: readonly number[], length: number, name: string): void {
  if (values?.length !== length || !values.every(Number.isFinite)) throw granularMpmError(`Pass a finite ${name}.`);
}

/** The contact table: kernel rows, kinematic poses, impulse ledgers and the held body forces. */
export class GranularContacts {
  readonly shapes: Region;
  readonly impulses: Region;
  /** Every hull's face planes, FACE_WORDS each. */
  readonly faces: Region;
  readonly faceCount: number;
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
    const planes: number[] = [];
    this.local = contacts.map((contact) => {
      if (!contact || typeof contact !== 'object') throw granularMpmError('Supply a settings object for each contact.');
      const kind = ['sphere', 'box', 'capsule', 'hull'].indexOf(contact.shape);
      if (kind < 0) throw granularMpmError('Choose a sphere, box, capsule or hull contact shape.');
      const positive = (value: number | undefined, name: string) => {
        if (!(value! > 0 && Number.isFinite(value))) throw granularMpmError(`Pass a finite positive contact ${name}.`);
        return value!;
      };
      let half: Vec3;
      let centre: Vec3 = [0, 0, 0];
      if (kind === 3) {
        const points = contact.points;
        if (!points || typeof points.length !== 'number' || !Array.from(points).every(Number.isFinite))
          throw granularMpmError('Pass the hull points as finite x, y, z numbers.');
        const hull = hullPlanes(points);
        half = [planes.length / FACE_WORDS, hull.planes.length / FACE_WORDS, hull.radius];
        planes.push(...hull.planes);
        centre = hull.centre;
      } else if (kind === 1) {
        finite(contact.halfExtents!, 3, 'box half extents');
        half = contact.halfExtents!.map((v) => positive(v, 'half extent')) as unknown as Vec3;
      } else
        half = [positive(contact.radius, 'radius'), kind === 2 ? positive(contact.halfLength, 'half length') : 0, 0];
      const given = contact.offset ?? [0, 0, 0];
      finite(given, 3, 'contact offset');
      const rotation = contact.rotation ?? [0, 0, 0, 1];
      finite(rotation, 4, 'contact rotation');
      const norm = Math.hypot(...rotation);
      if (Math.abs(norm - 1) > 1e-6) throw granularMpmError('Pass a unit quaternion for the contact rotation.');
      // A hull's planes are about its vertex mean, which becomes the shape centre.
      const shift = kind === 3 ? rotate(rotation as Quat, centre) : [0, 0, 0];
      const offset = [given[0] + shift[0]!, given[1] + shift[1]!, given[2] + shift[2]!];
      const friction = contact.friction ?? 0;
      if (!(friction >= 0 && Number.isFinite(friction))) throw granularMpmError('Pass a finite nonnegative friction.');
      if (contact.body !== undefined && !coupled)
        throw granularMpmError('Load the granular solver with bodies: true to couple contacts to rigid bodies.');
      if (contact.body !== undefined && !(Number.isSafeInteger(contact.body) && contact.body >= 0))
        throw granularMpmError('Choose a nonnegative rigid body row for the contact.');
      if (contact.velocity) finite(contact.velocity, 3, 'kinematic contact velocity');
      return { kind, half, offset: [offset[0]!, offset[1]!, offset[2]!] as Vec3, rotation: rotation as Quat, friction };
    });
    const rigid = contacts.map((c) => c.body).filter((row): row is number => row !== undefined);
    this.rows = coupled ? bodyRowsOf(host, id, rigid) : 0;
    this.shapes = allocate('granular-mpm-contact-shapes', contacts.length * SHAPE_WORDS);
    this.impulses = allocate('granular-mpm-contact-impulses', contacts.length * 6);
    this.faceCount = planes.length / FACE_WORDS;
    this.faces = allocate('granular-mpm-contact-hull-faces', planes.length);
    this.kinematic = allocate('granular-mpm-kinematic-centres', contacts.length * 3);
    this.total = allocate('granular-mpm-contact-impulse-total', contacts.length * 6);
    this.clock = allocate('granular-mpm-contact-clock', 3);
    if (coupled) this.forces = allocate('granular-mpm-body-forces', this.rows * FORCE_WORDS);
    const centres = this.words(this.kinematic);
    this.local.forEach((shape, i) => centres.set(shape.offset, 3 * i));
    this.words(this.faces).set(planes);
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
