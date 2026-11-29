// The implicit elastic solve of a structure's element springs (BREAK-02): rigid elements joined across their faces by
// springs of the face's exact stiffness per axis (normal E A / L, shear G A / L, bending E I / L about each in-plane axis,
// torsion G J / L), stepped together in one sparse direct solve, so a wall rings at its own frequency at any stiffness and
// a few substeps a frame.
//
// The model is the rigid-body-spring model of a structure (T. Kawai, "New discrete models and their application to seismic
// response analysis of structures", Nucl. Eng. Des. 48, 1978; the applied element method, K. Meguro and H. Tagel-Din,
// 2000): each element six degrees of freedom, each face a six-axis spring between the two elements' anchors at its centre,
// in a frame carried by the first element. Its time step is the trapezoidal rule on the stiffness (J. Crank and P.
// Nicolson, 1947; N. M. Newmark's average acceleration, 1959): the springs' impulse over a substep h is their force at the
// substep's middle, -h K (d + h J (v + v') / 4), the poses move h (v + v') / 2, and a linear spring keeps its energy at any
// h. The damping is backward Euler on the relative speed. Each substep solves (M + h C + h^2 K / 4) v' = M v + h f - h^2 K v /
// 4 for every element's v' at once, with the current poses' K and arms, by the conjugate gradient method (M. R. Hestenes and
// E. Stiefel, 1952) preconditioned by an exact LDL^T factor of the same matrix at the structure's rest pose: a structure
// moves little before it fails, so a substep takes a step or two of it. The factor is ordered by reverse Cuthill-McKee
// (E. Cuthill and J. McKee, 1969) and held in its envelope (A. George and J. W. H. Liu, "Computer Solution of Large Sparse
// Positive Definite Systems", Prentice-Hall, 1981). What it is factored for (the rest pose, and which springs it held) is
// the solver's own state, so a restored world refactors it alike and steps on to the same bits.
import { atan2, cos, hypot, sin } from '@margoengine/math/pinned';
import type { PhysicsBody } from '../body.js';
import type { PhysicsJoint } from '../joints.js';
import type { Physics } from '../physics.js';
import { invalidStructure } from './errors.js';

type V3 = [number, number, number];
type Q = [number, number, number, number];

/** An element: its mass and principal moments with their frame, and where it stands at rest and how it moves at first. */
export interface ElasticElement {
  /** kg. */
  readonly mass: number;
  /** Principal moments of inertia about the centre of mass, kg m^2, along `frame`'s axes. */
  readonly inertia: readonly [number, number, number];
  /** Centre of mass at rest, m. */
  readonly position: readonly [number, number, number];
  /** Orientation at rest, a unit quaternion [x, y, z, w] (default none). Its principal axes are this turned. */
  readonly rotation?: readonly [number, number, number, number];
}

/** A face's spring between elements `a` and `b` (-1 for the ground or anything that does not move). */
export interface ElasticSpring {
  readonly a: number;
  readonly b: number;
  /** The face's centre at rest, m: both elements' anchors. */
  readonly point: readonly [number, number, number];
  /** The face's axes at rest: two in its plane and its normal from a to b, unit and at right angles. */
  readonly u: readonly [number, number, number];
  readonly v: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  /** Stiffness along u, v and the normal (N/m: G A / L, G A / L, E A / L) and about them (N m/rad: E I_u / L, E I_v / L, G J / L). */
  readonly stiffness: readonly [number, number, number, number, number, number];
  /** Damping along and about the same axes, N s/m and N m s/rad (default none). */
  readonly damping?: readonly [number, number, number, number, number, number];
  /**
   * A ductile face's plastic moment, N m (default none: elastic): its bending about u and v together holds no more than this
   * (a plastic hinge, Neal 1977), turning on at that moment; `plasticTurn` reads how far.
   */
  readonly plasticMoment?: number;
  /**
   * Damping as a ratio of critical at the structure's first mode (stiffness proportional, Rayleigh: c = 2 zeta k / w_1, w_1
   * found when the structure is made), in place of `damping`: a material's damping as its structure rings with it.
   */
  readonly dampingRatio?: number;
}

/** Options of {@link ElasticStructure}. */
export interface ElasticOptions {
  /** Substeps a step (default 8). */
  readonly substeps?: number;
  /** The conjugate gradient's relative residual (default 1e-10) and its most steps a substep (default 50). */
  readonly tolerance?: number;
  readonly maxIterations?: number;
  /** Gravity, m/s^2 (default [0, -9.81, 0]). */
  readonly gravity?: readonly [number, number, number];
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];
const mul = (a: ArrayLike<number>, b: ArrayLike<number>): Q => [
  a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
  a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
  a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
  a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
];
const conj = (q: ArrayLike<number>): Q => [-q[0]!, -q[1]!, -q[2]!, q[3]!];
const rotate = (q: ArrayLike<number>, p: ArrayLike<number>): V3 => {
  const t = scale(cross(q, p), 2);
  return add(add(p as V3, scale(t, q[3]!)), cross(q, t));
};
/** The rotation vector of unit quaternion q, the short way round. */
function rotationVector(q: ArrayLike<number>): V3 {
  const sign = q[3]! < 0 ? -1 : 1,
    s = hypot(q[0]!, q[1]!, q[2]!);
  if (!(s > 1e-12)) return [2 * sign * q[0]!, 2 * sign * q[1]!, 2 * sign * q[2]!];
  const angle = (2 * atan2(s, sign * q[3]!)) / s;
  return [angle * sign * q[0]!, angle * sign * q[1]!, angle * sign * q[2]!];
}
/** The unit quaternion of rotation vector w. */
function fromRotationVector(w: V3): Q {
  const angle = hypot(w[0], w[1], w[2]);
  if (!(angle > 1e-12)) {
    const q: Q = [w[0] / 2, w[1] / 2, w[2] / 2, 1];
    const n = 1 / Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return [q[0] * n, q[1] * n, q[2] * n, q[3] * n];
  }
  const s = sin(angle / 2) / angle;
  return [w[0] * s, w[1] * s, w[2] * s, cos(angle / 2)];
}
const normalize = (q: Q): Q => {
  const n = 1 / Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return [q[0] * n, q[1] * n, q[2] * n, q[3] * n];
};

// State words per element: centre (3), rotation (4), velocity (3), spin (3).
const EWORDS = 13;

/**
 * A structure's elements and face springs, stepped implicitly together. Each element is a free rigid body to its springs;
 * `breakSpring` takes a face out, and an element with no spring left is reported free (`free`), for the caller to hand to
 * the rigid world. Loads come in as forces and torques per element each step.
 */
export class ElasticStructure {
  readonly count: number;
  readonly springCount: number;
  /** Each element's centre, rotation, velocity and spin (13 words), the structure's state with `live` and `factored`. */
  readonly state: Float64Array;
  /** 1 for each spring that holds, 0 once broken. */
  readonly live: Uint8Array;
  /** The springs the preconditioner's factor holds (a copy of `live` when it was last factored), state too. */
  readonly factored: Uint8Array;
  /** Each spring's stiffness scale along its normal and in bending (2 words, default 1), for a crack band's softening. */
  readonly scales: Float64Array;
  /** Each spring's plastic turn about u and v, rad (2 words). */
  readonly plastic: Float64Array;
  /** Conjugate gradient steps the last substep took, and in all. */
  iterations = 0;
  totalIterations = 0;
  /** Times the preconditioner was factored. */
  factorizations = 0;

  private readonly elements: readonly ElasticElement[];
  private readonly springs: readonly ElasticSpring[];
  private readonly substeps: number;
  private readonly tolerance: number;
  private readonly maxIterations: number;
  private readonly gravity: V3;
  /** Each spring's anchors in its elements' frames and its axes in a's frame (or the world for the ground). */
  private readonly anchorA: Float64Array;
  private readonly anchorB: Float64Array;
  private readonly axes: Float64Array;
  /** Each spring's rest turn of b relative to a (a's conjugate times b at rest). */
  private readonly restTurn: Float64Array;
  private readonly restRotation: Float64Array;
  private readonly restCentre: Float64Array;
  // The preconditioner: the envelope LDL^T of the rest system, its order and its row starts.
  private order = new Int32Array(0);
  private rank = new Int32Array(0);
  private first = new Int32Array(0);
  private rowStart = new Int32Array(0);
  private envelope = new Float64Array(0);
  private diagonal = new Float64Array(0);
  private factoredFor = -1;
  private readonly forces: Float64Array;
  private readonly torques: Float64Array;
  // Per spring, the world matrices this substep: its 6x6 stiffness K (two 3x3 blocks) and h C + h^2 K / 4, and its arms.
  private readonly kt: Float64Array;
  private readonly kr: Float64Array;
  private readonly wt: Float64Array;
  private readonly wr: Float64Array;
  private readonly armA: Float64Array;
  private readonly armB: Float64Array;
  // Per element, its mass and world inertia this substep.
  private readonly inertiaWorld: Float64Array;
  private readonly work: Float64Array[];

  constructor(elements: readonly ElasticElement[], springs: readonly ElasticSpring[], options: ElasticOptions = {}) {
    const n = elements.length;
    if (!(n >= 1)) throw invalidStructure('An elastic structure has at least one element.');
    for (const e of elements)
      if (!(e.mass > 0 && Number.isFinite(e.mass)) || !e.inertia.every((i) => i > 0 && Number.isFinite(i)))
        throw invalidStructure("An element's mass and moments of inertia are finite and above 0.");
    for (const s of springs) {
      if (!(s.b >= 0 && s.b < n && s.a >= -1 && s.a < n && s.a !== s.b))
        throw invalidStructure('A spring joins two different elements, or one and the ground (-1).');
      if (
        !s.stiffness.every((k) => k >= 0 && Number.isFinite(k)) ||
        !(s.damping ?? [0]).every((c) => c >= 0 && Number.isFinite(c))
      )
        throw invalidStructure("A spring's stiffness and damping are finite and 0 or more.");
    }
    const substeps = options.substeps ?? 8;
    if (!(Number.isInteger(substeps) && substeps >= 1 && substeps <= 1024))
      throw invalidStructure('Elastic substeps are a whole number from 1 to 1024.');
    this.elements = elements;
    this.springs = springs;
    this.count = n;
    this.springCount = springs.length;
    this.substeps = substeps;
    this.tolerance = options.tolerance ?? 1e-10;
    this.maxIterations = options.maxIterations ?? 50;
    this.gravity = [...(options.gravity ?? [0, -9.81, 0])] as V3;
    this.state = new Float64Array(n * EWORDS);
    this.restCentre = new Float64Array(n * 3);
    this.restRotation = new Float64Array(n * 4);
    elements.forEach((e, i) => {
      const q = e.rotation ?? [0, 0, 0, 1];
      this.state.set([...e.position, ...q, 0, 0, 0, 0, 0, 0], i * EWORDS);
      this.restCentre.set(e.position, i * 3);
      this.restRotation.set(q, i * 4);
    });
    const m = springs.length;
    this.live = new Uint8Array(m).fill(1);
    this.scales = new Float64Array(2 * m).fill(1);
    this.holding = new Int32Array(n);
    this.plastic = new Float64Array(2 * m);
    this.factored = new Uint8Array(m);
    this.anchorA = new Float64Array(m * 3);
    this.anchorB = new Float64Array(m * 3);
    this.axes = new Float64Array(m * 9);
    this.restTurn = new Float64Array(m * 4);
    springs.forEach((s, k) => {
      const qa = s.a < 0 ? [0, 0, 0, 1] : (elements[s.a]!.rotation ?? [0, 0, 0, 1]),
        qb = elements[s.b]!.rotation ?? [0, 0, 0, 1],
        ca = s.a < 0 ? [0, 0, 0] : elements[s.a]!.position;
      this.anchorA.set(rotate(conj(qa), sub(s.point, ca)), k * 3);
      this.anchorB.set(rotate(conj(qb), sub(s.point, elements[s.b]!.position)), k * 3);
      this.axes.set([...rotate(conj(qa), s.u), ...rotate(conj(qa), s.v), ...rotate(conj(qa), s.normal)], k * 9);
      this.restTurn.set(mul(conj(qa), qb), k * 4);
    });
    this.forces = new Float64Array(n * 3);
    this.torques = new Float64Array(n * 3);
    this.kt = new Float64Array(m * 9);
    this.kr = new Float64Array(m * 9);
    this.wt = new Float64Array(m * 9);
    this.wr = new Float64Array(m * 9);
    this.armA = new Float64Array(m * 3);
    this.armB = new Float64Array(m * 3);
    this.inertiaWorld = new Float64Array(n * 9);
    this.work = Array.from({ length: 6 }, () => new Float64Array(n * 6));
    this.countHolding();
    for (const spring of springs) this.damping.push([...(spring.damping ?? [0, 0, 0, 0, 0, 0])]);
    if (springs.some((spring) => spring.dampingRatio !== undefined)) {
      this.firstMode = this.lowestMode();
      springs.forEach((spring, k) => {
        if (spring.dampingRatio === undefined) return;
        const beta = this.firstMode > 0 ? (2 * spring.dampingRatio) / this.firstMode : 0;
        this.damping[k] = spring.stiffness.map((x) => beta * x);
      });
    }
  }

  /**
   * The structure's first angular frequency by Rayleigh's quotient on its static deflection under a load in proportion to
   * its mass (Lord Rayleigh, The Theory of Sound, 1877: the static deflection under the structure's own weight gives the
   * first mode's frequency within a fraction of a percent): the deflection solved exactly by the rest factor of M + s K, s
   * so large that the mass barely holds it (a structure nothing holds in place moves whole and reads 0), in each of the three
   * directions, the lowest. Only the rest pose and the springs go in, so it comes out the same each time.
   */
  private lowestMode(): number {
    const n = this.count,
      N = 6 * n,
      // s = h^2 / 4 at h = 2 s: K dominates for any mode above 0.5 rad/s.
      h = 2;
    this.factored.set(this.live);
    const saved = this.damping;
    this.damping = saved.map(() => [0, 0, 0, 0, 0, 0]);
    this.factor(h);
    const load = new Float64Array(N),
      u = new Float64Array(N),
      Mu = new Float64Array(N),
      Ku = new Float64Array(N);
    let lowest = Number.POSITIVE_INFINITY;
    this.prepare(h, true);
    for (let axis = 0; axis < 3; axis++) {
      load.fill(0);
      for (let i = 0; i < n; i++) load[i * 6 + axis] = this.elements[i]!.mass;
      this.precondition(load, u);
      this.applyWeighted(u, Mu, h, 0, 0);
      this.applyWeighted(u, Ku, h, 0, 1);
      let uMu = 0,
        uKu = 0;
      for (let i = 0; i < N; i++) {
        uMu += u[i]! * Mu[i]!;
        uKu += u[i]! * (Ku[i]! - Mu[i]!);
      }
      if (uMu > 0) lowest = Math.min(lowest, uKu / uMu);
    }
    this.damping = saved;
    this.factoredFor = -1;
    this.factorizations = 0;
    return lowest > 0 && Number.isFinite(lowest) ? Math.sqrt(lowest) : 0;
  }

  /**
   * The structure's state: each element's pose and motion, the springs that hold, the springs its preconditioner was
   * factored for and the last substep's conjugate gradient steps (which decide when it is factored again). A structure
   * given it back with `restoreState` refactors for the same springs and steps on to the same bits.
   */
  takeState(): Float64Array {
    const m = this.springCount,
      out = new Float64Array(this.state.length + 6 * m + 1);
    out.set(this.state);
    for (let k = 0; k < m; k++) {
      out[this.state.length + k] = this.live[k]!;
      out[this.state.length + m + k] = this.factored[k]!;
    }
    out[this.state.length + 2 * m] = this.iterations;
    out.set(this.scales, this.state.length + 2 * m + 1);
    out.set(this.plastic, this.state.length + 4 * m + 1);
    return out;
  }

  /** Puts back what {@link ElasticStructure.takeState} took. */
  restoreState(saved: Float64Array): void {
    const m = this.springCount;
    if (!(saved instanceof Float64Array) || saved.length !== this.state.length + 6 * m + 1)
      throw invalidStructure("An elastic structure's state is the Float64Array its takeState() gave; pass that one.");
    this.state.set(saved.subarray(0, this.state.length));
    for (let k = 0; k < m; k++) {
      this.live[k] = saved[this.state.length + k]!;
      this.factored[k] = saved[this.state.length + m + k]!;
    }
    this.iterations = saved[this.state.length + 2 * m]!;
    this.scales.set(saved.subarray(this.state.length + 2 * m + 1, this.state.length + 4 * m + 1));
    this.plastic.set(saved.subarray(this.state.length + 4 * m + 1));
    this.countHolding();
    // The factor is rebuilt at the next substep, for the springs it was factored for.
    this.factoredFor = -1;
    this.restored = true;
  }

  private restored = false;

  /** Sets the force (N) and torque (N m) on element `i` for the next steps, beside gravity. */
  setLoad(
    i: number,
    force: readonly [number, number, number],
    torque: readonly [number, number, number] = [0, 0, 0],
  ): void {
    this.forces.set(force, i * 3);
    this.torques.set(torque, i * 3);
  }

  /**
   * Scales spring `k`'s stiffness along its normal by `axial` and in bending by `bending`, each from 0 to 1 (a crack band's
   * softening): the solve takes it from the next substep, its factor left as it is.
   */
  setScale(k: number, axial: number, bending: number): void {
    if (!(axial >= 0 && axial <= 1 && bending >= 0 && bending <= 1))
      throw invalidStructure("A spring's stiffness scale is from 0 to 1 along its normal and in bending.");
    this.scales[2 * k] = axial;
    this.scales[2 * k + 1] = bending;
  }

  /** Spring `k`'s plastic turn about its face's u and v, rad (0 for an elastic face). */
  plasticTurn(k: number): [number, number] {
    return [this.plastic[2 * k]!, this.plastic[2 * k + 1]!];
  }

  /** Spring k's damping per axis: as given, or its ratio at the first mode times its stiffness. */
  private dampingOf(k: number): readonly number[] {
    return this.damping[k]!;
  }

  private damping: number[][] = [];
  /** The structure's first angular frequency, rad/s, as found when it was made (0 when nothing holds it in place). */
  firstMode = 0;

  /** Spring k's stiffness per axis: at rest as built (the factor's), or now, with its scales. */
  private stiffnessOf(k: number, rest: boolean): readonly number[] {
    const st = this.springs[k]!.stiffness;
    if (rest) return st;
    const axial = this.scales[2 * k]!,
      bending = this.scales[2 * k + 1]!;
    return [st[0], st[1], st[2] * axial, st[3] * bending, st[4] * bending, st[5]];
  }

  /** Takes spring `k` out for good: its face has failed. */
  breakSpring(k: number): void {
    if (!this.live[k]) return;
    this.live[k] = 0;
    const s = this.springs[k]!;
    this.holding[s.b]!--;
    if (s.a >= 0) this.holding[s.a]!--;
  }

  /** True when element `i` has no spring left: it moves as a free body from here on. */
  free(i: number): boolean {
    return this.holding[i] === 0;
  }

  /** Each element's live springs, from `live`. */
  private countHolding(): void {
    this.holding.fill(0);
    for (let k = 0; k < this.springCount; k++) {
      if (!this.live[k]) continue;
      const s = this.springs[k]!;
      this.holding[s.b]!++;
      if (s.a >= 0) this.holding[s.a]!++;
    }
  }

  private readonly holding: Int32Array;

  /** Element `i`'s centre, rotation, velocity and spin. */
  position(i: number): V3 {
    return [this.state[i * EWORDS]!, this.state[i * EWORDS + 1]!, this.state[i * EWORDS + 2]!];
  }
  rotation(i: number): Q {
    const o = i * EWORDS + 3;
    return [this.state[o]!, this.state[o + 1]!, this.state[o + 2]!, this.state[o + 3]!];
  }
  velocity(i: number): V3 {
    const o = i * EWORDS + 7;
    return [this.state[o]!, this.state[o + 1]!, this.state[o + 2]!];
  }
  spin(i: number): V3 {
    const o = i * EWORDS + 10;
    return [this.state[o]!, this.state[o + 1]!, this.state[o + 2]!];
  }

  /**
   * Spring `k`'s force on element b and its torque about the face's centre (N, N m), world axes: what the face carries, for
   * its stresses. Read after a step: the springs at the step's end.
   */
  springLoad(k: number): { force: V3; torque: V3; frameTorque: V3 } {
    const { translation, turn, frame } = this.displacement(k, false);
    const st = this.stiffnessOf(k, false);
    const local = [dot(translation, frame[0]), dot(translation, frame[1]), dot(translation, frame[2])],
      angle = [
        dot(turn, frame[0]) - this.plastic[2 * k]!,
        dot(turn, frame[1]) - this.plastic[2 * k + 1]!,
        dot(turn, frame[2]),
      ];
    let force: V3 = [0, 0, 0],
      torque: V3 = [0, 0, 0],
      frameTorque: V3 = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      force = add(force, scale(frame[a]!, -st[a]! * local[a]!));
      torque = add(torque, scale(frame[a]!, -st[3 + a]! * angle[a]!));
      // The face's axes turn with element a, so turning a changes the energy through them where the stiffness differs
      // by axis: dU/dphi_a = sum k (f . d) (f x d), a torque on a of minus that (zero for a spring alike every way).
      frameTorque = sub(frameTorque, scale(cross(frame[a]!, translation), st[a]! * local[a]!));
      frameTorque = sub(frameTorque, scale(cross(frame[a]!, turn), st[3 + a]! * angle[a]!));
    }
    return { force, torque, frameTorque };
  }

  /** The springs' elastic energy and the elements' kinetic energy, J. */
  energy(): { elastic: number; kinetic: number } {
    let elastic = 0,
      kinetic = 0;
    for (let k = 0; k < this.springCount; k++) {
      if (!this.live[k]) continue;
      const { translation, turn, frame } = this.displacement(k, false),
        st = this.stiffnessOf(k, false);
      for (let a = 0; a < 3; a++) {
        const angle = dot(turn, frame[a]!) - (a < 2 ? this.plastic[2 * k + a]! : 0);
        elastic += 0.5 * (st[a]! * dot(translation, frame[a]!) ** 2 + st[3 + a]! * angle ** 2);
      }
    }
    for (let i = 0; i < this.count; i++) {
      const v = this.velocity(i),
        w = this.spin(i),
        e = this.elements[i]!,
        q = mul(this.rotation(i), e.rotation ? conj(e.rotation) : [0, 0, 0, 1]),
        principal = mul(q, e.rotation ?? [0, 0, 0, 1]),
        local = rotate(conj(principal), w);
      kinetic += 0.5 * e.mass * dot(v, v);
      kinetic += 0.5 * (e.inertia[0] * local[0] ** 2 + e.inertia[1] * local[1] ** 2 + e.inertia[2] * local[2] ** 2);
    }
    return { elastic, kinetic };
  }

  /** Advances the structure by `dt` seconds, in its substeps. */
  step(dt: number): void {
    if (!(dt > 0 && Number.isFinite(dt))) throw invalidStructure('An elastic step is a finite time above 0 s.');
    const h = dt / this.substeps;
    for (let s = 0; s < this.substeps; s++) this.substep(h);
  }

  /** Spring k's displacement: b's anchor less a's (world), b's turn past its rest turn on a (world), and its frame. */
  private displacement(k: number, rest: boolean): { translation: V3; turn: V3; frame: V3[]; armA: V3; armB: V3 } {
    const s = this.springs[k]!,
      pose = (i: number): { c: V3; q: Q } => {
        if (i < 0) return { c: [0, 0, 0], q: [0, 0, 0, 1] };
        if (rest)
          return {
            c: [this.restCentre[i * 3]!, this.restCentre[i * 3 + 1]!, this.restCentre[i * 3 + 2]!],
            q: [
              this.restRotation[i * 4]!,
              this.restRotation[i * 4 + 1]!,
              this.restRotation[i * 4 + 2]!,
              this.restRotation[i * 4 + 3]!,
            ],
          };
        return { c: this.position(i), q: this.rotation(i) };
      },
      a = pose(s.a),
      b = pose(s.b),
      armA = rotate(a.q, this.anchorA.subarray(k * 3, k * 3 + 3)),
      armB = rotate(b.q, this.anchorB.subarray(k * 3, k * 3 + 3)),
      translation = sub(add(b.c, armB), add(a.c, armA)),
      r0 = this.restTurn.subarray(k * 4, k * 4 + 4),
      // b = E a r0, so E = b conj(r0) conj(a): the turn past rest, in the world.
      turn = rotationVector(mul(mul(b.q, conj(r0)), conj(a.q))),
      ax = this.axes,
      frame = [0, 1, 2].map((j) => rotate(a.q, ax.subarray(k * 9 + 3 * j, k * 9 + 3 * j + 3)));
    return { translation, turn, frame, armA, armB };
  }

  /** Each spring's world matrices and arms, at the poses now or at rest, for a substep of `h`. */
  private prepare(h: number, rest: boolean): void {
    for (let k = 0; k < this.springCount; k++) {
      const { frame, armA, armB } = this.displacement(k, rest),
        st = this.stiffnessOf(k, rest),
        c = this.dampingOf(k);
      this.armA.set(armA, k * 3);
      this.armB.set(armB, k * 3);
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) {
          let kt = 0,
            kr = 0,
            wt = 0,
            wr = 0;
          for (let a = 0; a < 3; a++) {
            const f = frame[a]![i]! * frame[a]![j]!;
            kt += st[a]! * f;
            kr += st[3 + a]! * f;
            wt += (h * c[a]! + (h * h * st[a]!) / 4) * f;
            wr += (h * c[3 + a]! + (h * h * st[3 + a]!) / 4) * f;
          }
          this.kt[k * 9 + 3 * i + j] = kt;
          this.kr[k * 9 + 3 * i + j] = kr;
          this.wt[k * 9 + 3 * i + j] = wt;
          this.wr[k * 9 + 3 * i + j] = wr;
        }
    }
    for (let i = 0; i < this.count; i++) {
      const e = this.elements[i]!,
        q = rest ? (e.rotation ?? [0, 0, 0, 1]) : mul(this.rotation(i), conj(e.rotation ?? [0, 0, 0, 1])),
        principal = rest ? q : mul(q, e.rotation ?? [0, 0, 0, 1]),
        axes = [rotate(principal, [1, 0, 0]), rotate(principal, [0, 1, 0]), rotate(principal, [0, 0, 1])];
      for (let r = 0; r < 3; r++)
        for (let col = 0; col < 3; col++)
          this.inertiaWorld[i * 9 + 3 * r + col] =
            e.inertia[0] * axes[0]![r]! * axes[0]![col]! +
            e.inertia[1] * axes[1]![r]! * axes[1]![col]! +
            e.inertia[2] * axes[2]![r]! * axes[2]![col]!;
    }
  }

  /** out = A x, A = M + sum J^T (h C + h^2 K / 4) J over the live springs, with the matrices `prepare` left. */
  private apply(x: Float64Array, out: Float64Array, which: Uint8Array): void {
    const n = this.count;
    for (let i = 0; i < n; i++) {
      const m = this.elements[i]!.mass,
        o = i * 6,
        I = this.inertiaWorld,
        p = i * 9;
      out[o] = m * x[o]!;
      out[o + 1] = m * x[o + 1]!;
      out[o + 2] = m * x[o + 2]!;
      for (let r = 0; r < 3; r++)
        out[o + 3 + r] = I[p + 3 * r]! * x[o + 3]! + I[p + 3 * r + 1]! * x[o + 4]! + I[p + 3 * r + 2]! * x[o + 5]!;
    }
    for (let k = 0; k < this.springCount; k++) {
      if (!which[k]) continue;
      const s = this.springs[k]!;
      this.springApply(k, s.a, s.b, x, out, this.wt, this.wr);
    }
  }

  /** Adds J^T W J x of spring k to out (W its two 3x3 blocks `wt` and `wr`), J the relative twist at its anchors. */
  private springApply(
    k: number,
    a: number,
    b: number,
    x: Float64Array,
    out: Float64Array,
    wt: Float64Array,
    wr: Float64Array,
  ): void {
    const ra = this.armA.subarray(k * 3, k * 3 + 3),
      rb = this.armB.subarray(k * 3, k * 3 + 3);
    // Relative velocity at the anchors and relative spin.
    let dv: V3 = [0, 0, 0],
      dw: V3 = [0, 0, 0];
    if (b >= 0) {
      const o = b * 6,
        v: V3 = [x[o]!, x[o + 1]!, x[o + 2]!],
        w: V3 = [x[o + 3]!, x[o + 4]!, x[o + 5]!];
      dv = add(dv, add(v, cross(w, rb)));
      dw = add(dw, w);
    }
    if (a >= 0) {
      const o = a * 6,
        v: V3 = [x[o]!, x[o + 1]!, x[o + 2]!],
        w: V3 = [x[o + 3]!, x[o + 4]!, x[o + 5]!];
      dv = sub(dv, add(v, cross(w, ra)));
      dw = sub(dw, w);
    }
    const p = k * 9,
      f: V3 = [0, 1, 2].map(
        (r) => wt[p + 3 * r]! * dv[0] + wt[p + 3 * r + 1]! * dv[1] + wt[p + 3 * r + 2]! * dv[2],
      ) as V3,
      t: V3 = [0, 1, 2].map(
        (r) => wr[p + 3 * r]! * dw[0] + wr[p + 3 * r + 1]! * dw[1] + wr[p + 3 * r + 2]! * dw[2],
      ) as V3;
    if (b >= 0) {
      const o = b * 6,
        torque = add(t, cross(rb, f));
      for (let j = 0; j < 3; j++) {
        out[o + j]! += f[j]!;
        out[o + 3 + j]! += torque[j]!;
      }
    }
    if (a >= 0) {
      const o = a * 6,
        torque = add(t, cross(ra, f));
      for (let j = 0; j < 3; j++) {
        out[o + j]! -= f[j]!;
        out[o + 3 + j]! -= torque[j]!;
      }
    }
  }

  /** Factors the rest system's matrix over the live springs: reverse Cuthill-McKee, then the envelope LDL^T. */
  private factor(h: number): void {
    const n = this.count,
      N = 6 * n;
    this.factoredFor = h;
    this.factorizations++;
    // The element graph of the factored springs.
    const neighbours: number[][] = Array.from({ length: n }, () => []);
    for (let k = 0; k < this.springCount; k++) {
      const s = this.springs[k]!;
      if (!this.factored[k] || s.a < 0) continue;
      neighbours[s.a]!.push(s.b);
      neighbours[s.b]!.push(s.a);
    }
    for (const list of neighbours) list.sort((x, y) => x - y);
    // Reverse Cuthill-McKee from a least-connected element of each part, its neighbours in order of degree.
    const seen = new Uint8Array(n),
      sequence: number[] = [];
    while (sequence.length < n) {
      let start = -1;
      for (let i = 0; i < n; i++)
        if (!seen[i] && (start < 0 || neighbours[i]!.length < neighbours[start]!.length)) start = i;
      seen[start] = 1;
      let head = sequence.length;
      sequence.push(start);
      while (head < sequence.length) {
        const at = sequence[head++]!,
          next = neighbours[at]!.filter((j) => !seen[j]).sort(
            (x, y) => neighbours[x]!.length - neighbours[y]!.length || x - y,
          );
        for (const j of next) {
          seen[j] = 1;
          sequence.push(j);
        }
      }
    }
    sequence.reverse();
    this.order = Int32Array.from(sequence);
    this.rank = new Int32Array(n);
    sequence.forEach((element, r) => {
      this.rank[element] = r;
    });
    // Each degree of freedom's first column in the envelope: its element's earliest neighbour's (or its own) first.
    this.first = new Int32Array(N);
    for (let r = 0; r < n; r++) {
      const element = sequence[r]!;
      let low = r;
      for (const j of neighbours[element]!) low = Math.min(low, this.rank[j]!);
      for (let d = 0; d < 6; d++) this.first[6 * r + d] = 6 * low;
    }
    this.rowStart = new Int32Array(N + 1);
    for (let i = 0; i < N; i++) this.rowStart[i + 1] = this.rowStart[i]! + (i - this.first[i]!);
    this.envelope = new Float64Array(this.rowStart[N]!);
    this.diagonal = new Float64Array(N);
    // The matrix's columns, one unit vector at a time per element's six: A e_j, scattered into the envelope (rest pose).
    this.prepare(h, true);
    const e = new Float64Array(N),
      column = new Float64Array(N);
    const permuted = (element: number, d: number) => 6 * this.rank[element]! + d;
    for (let element = 0; element < n; element++)
      for (let d = 0; d < 6; d++) {
        e.fill(0);
        e[element * 6 + d] = 1;
        column.fill(0);
        this.applyLocal(element, e, column);
        const j = permuted(element, d);
        // Only the rows the column touches: the element itself and its neighbours.
        for (const other of [element, ...neighbours[element]!])
          for (let dd = 0; dd < 6; dd++) {
            const i = permuted(other, dd),
              value = column[other * 6 + dd]!;
            if (i === j) this.diagonal[i] = value;
            else if (i > j) this.envelope[this.rowStart[i]! + (j - this.first[i]!)] = value;
          }
      }
    // The envelope LDL^T in place: row i's l_ij = (a_ij - sum_k l_ik d_k l_jk) / d_j, then d_i.
    const L = this.envelope,
      D = this.diagonal,
      start = this.rowStart,
      first = this.first;
    for (let i = 0; i < N; i++) {
      const fi = first[i]!,
        ri = start[i]! - fi;
      for (let j = fi; j < i; j++) {
        const fj = first[j]!,
          rj = start[j]! - fj,
          low = fi > fj ? fi : fj;
        // Row i's entries left of j hold l_ik d_k until the row is done; row j's are final, l_jk.
        let sum = L[ri + j]!;
        for (let k = low; k < j; k++) sum -= L[ri + k]! * L[rj + k]!;
        L[ri + j] = sum;
      }
      // sum held l_ij d_j: divide by d_j and take d_i.
      let d = D[i]!;
      for (let j = fi; j < i; j++) {
        const lij = L[ri + j]! / D[j]!;
        d -= lij * L[ri + j]!;
        L[ri + j] = lij;
      }
      D[i] = d;
    }
  }

  /** out = A e for an e that is nonzero on `element` only: its own mass and inertia, and its live factored springs. */
  private applyLocal(element: number, x: Float64Array, out: Float64Array): void {
    const m = this.elements[element]!.mass,
      o = element * 6,
      I = this.inertiaWorld,
      p = element * 9;
    out[o] += m * x[o]!;
    out[o + 1] += m * x[o + 1]!;
    out[o + 2] += m * x[o + 2]!;
    for (let r = 0; r < 3; r++)
      out[o + 3 + r] += I[p + 3 * r]! * x[o + 3]! + I[p + 3 * r + 1]! * x[o + 4]! + I[p + 3 * r + 2]! * x[o + 5]!;
    for (let k = 0; k < this.springCount; k++) {
      const s = this.springs[k]!;
      if (!this.factored[k] || (s.a !== element && s.b !== element)) continue;
      this.springApply(k, s.a, s.b, x, out, this.wt, this.wr);
    }
  }

  /** z = P^-1 r with the factor (in the elements' order). */
  private precondition(r: Float64Array, z: Float64Array): void {
    const N = 6 * this.count,
      y = this.work[5]!,
      L = this.envelope,
      D = this.diagonal,
      start = this.rowStart,
      first = this.first;
    for (let element = 0; element < this.count; element++)
      for (let d = 0; d < 6; d++) y[6 * this.rank[element]! + d] = r[element * 6 + d]!;
    for (let i = 0; i < N; i++) {
      const fi = first[i]!,
        ri = start[i]! - fi;
      let sum = y[i]!;
      for (let k = fi; k < i; k++) sum -= L[ri + k]! * y[k]!;
      y[i] = sum;
    }
    for (let i = 0; i < N; i++) y[i] = y[i]! / D[i]!;
    for (let i = N - 1; i >= 0; i--) {
      const fi = first[i]!,
        ri = start[i]! - fi,
        yi = y[i]!;
      for (let k = fi; k < i; k++) y[k] = y[k]! - L[ri + k]! * yi;
    }
    for (let element = 0; element < this.count; element++)
      for (let d = 0; d < 6; d++) z[element * 6 + d] = y[6 * this.rank[element]! + d]!;
  }

  /** out = the springs' generalized force at the poses now: each live spring's force and torque on b, and back on a. */
  private springForces(out: Float64Array): void {
    out.fill(0);
    for (let k = 0; k < this.springCount; k++) {
      if (!this.live[k]) continue;
      const s = this.springs[k]!,
        { armA, armB } = this.displacement(k, false),
        load = this.springLoad(k),
        fb = load.force,
        tb = add(load.torque, cross(armB, fb));
      for (let j = 0; j < 3; j++) {
        out[s.b * 6 + j]! += fb[j]!;
        out[s.b * 6 + 3 + j]! += tb[j]!;
      }
      if (s.a >= 0) {
        const ta = add(add(scale(load.torque, -1), cross(armA, scale(fb, -1))), load.frameTorque);
        for (let j = 0; j < 3; j++) {
          out[s.a * 6 + j]! -= fb[j]!;
          out[s.a * 6 + 3 + j]! += ta[j]!;
        }
      }
    }
  }

  /** out = M x + (each live spring's J^T W J x, W its blocks weighted c h for the damping and k w for the stiffness). */
  private applyWeighted(x: Float64Array, out: Float64Array, h: number, damping: number, stiffness: number): void {
    const none = new Uint8Array(this.springCount);
    this.apply(x, out, none);
    const wt = new Float64Array(9),
      wr = new Float64Array(9);
    for (let k = 0; k < this.springCount; k++) {
      if (!this.live[k]) continue;
      const s = this.springs[k]!,
        c = this.dampingOf(k),
        st = this.stiffnessOf(k, false),
        frame = this.displacement(k, false).frame;
      wt.fill(0);
      wr.fill(0);
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
          for (let a = 0; a < 3; a++) {
            const f = frame[a]![i]! * frame[a]![j]!;
            wt[3 * i + j]! += (damping * h * c[a]! + stiffness * st[a]!) * f;
            wr[3 * i + j]! += (damping * h * c[3 + a]! + stiffness * st[3 + a]!) * f;
          }
      this.springApplyLocal(k, s.a, s.b, x, out, wt, wr);
    }
  }

  /** Solves A x = rhs by conjugate gradients preconditioned by the rest factor, from x as it is; returns its steps. */
  private solve(rhs: Float64Array, x: Float64Array): number {
    const N = 6 * this.count,
      r = this.work[4]!,
      z = new Float64Array(N),
      pdir = new Float64Array(N),
      Ap = new Float64Array(N);
    this.apply(x, Ap, this.live);
    let norm = 0;
    for (let i = 0; i < N; i++) {
      r[i] = rhs[i]! - Ap[i]!;
      norm += rhs[i]! * rhs[i]!;
    }
    const goal = this.tolerance * this.tolerance * norm;
    this.precondition(r, z);
    pdir.set(z);
    let rz = 0;
    for (let i = 0; i < N; i++) rz += r[i]! * z[i]!;
    let steps = 0;
    for (; steps < this.maxIterations; steps++) {
      let rr = 0;
      for (let i = 0; i < N; i++) rr += r[i]! * r[i]!;
      if (rr <= goal) break;
      this.apply(pdir, Ap, this.live);
      let pAp = 0;
      for (let i = 0; i < N; i++) pAp += pdir[i]! * Ap[i]!;
      const alpha = rz / pAp;
      for (let i = 0; i < N; i++) {
        x[i] = x[i]! + alpha * pdir[i]!;
        r[i] = r[i]! - alpha * Ap[i]!;
      }
      this.precondition(r, z);
      let next = 0;
      for (let i = 0; i < N; i++) next += r[i]! * z[i]!;
      const beta = next / rz;
      rz = next;
      for (let i = 0; i < N; i++) pdir[i] = z[i]! + beta * pdir[i]!;
    }
    return steps;
  }

  /** Moves every element's pose by h (v + v') / 2 (v the substep's start velocity) and, with `keep`, sets its velocity to v'. */
  private move(h: number, vp: Float64Array, v: Float64Array, keep: boolean): void {
    const x = this.state;
    for (let i = 0; i < this.count; i++) {
      const o = i * EWORDS,
        spin: V3 = [0, 1, 2].map((a) => (vp[i * 6 + 3 + a]! + v[i * 6 + 3 + a]!) / 2) as V3;
      for (let a = 0; a < 3; a++) {
        x[o + a] = x[o + a]! + (h * (vp[i * 6 + a]! + v[i * 6 + a]!)) / 2;
        if (keep) {
          x[o + 7 + a] = v[i * 6 + a]!;
          x[o + 10 + a] = v[i * 6 + 3 + a]!;
        }
      }
      x.set(normalize(mul(fromRotationVector(scale(spin, h)), this.rotation(i))), o + 3);
    }
  }

  /**
   * One substep of the trapezoidal rule: M (v' - v) = h g_ext + h (f(x) + f(x')) / 2 - h C v', x' = x + h (v + v') / 2, v the
   * substep's start velocity and g_ext the loads (gravity among them), so a structure at rest under its weight stays put.
   * Its first solve takes f(x') as f(x) - K h (v + v') / 2 (A = M + h C + h^2 K / 4); one
   * Newton step on the same A then puts in f(x') as the springs give it at x', turned frames and arms included, so a ringing
   * structure keeps its energy at any size of swing, not only a small one (linearised alone, the frames' turn gained 1e-3 of
   * the energy in 10 s at a swing of 1 m/s).
   */
  private substep(h: number): void {
    const n = this.count,
      N = 6 * n,
      g = this.gravity,
      x = this.state;
    if (this.restored) {
      this.restored = false;
      this.factor(h);
    }
    if (this.factoredFor !== h || this.factored.some((f, k) => f !== this.live[k])) {
      // A spring that broke since leaves the factor a preconditioner of a stiffer structure: refactor only when it has
      // gone stale (more than a quarter of the steps allowed), so a collapse does not refactor every substep.
      if (this.factoredFor !== h || this.iterations > this.maxIterations / 4) {
        this.factored.set(this.live);
        this.factor(h);
      }
    }
    this.prepare(h, false);
    const vp = this.work[0]!,
      rhs = this.work[1]!,
      f0 = this.work[2]!,
      v = this.work[3]!,
      v0 = new Float64Array(N);
    for (let i = 0; i < n; i++)
      for (let a = 0; a < 3; a++) {
        v0[i * 6 + a] = x[i * EWORDS + 7 + a]!;
        v0[i * 6 + 3 + a] = x[i * EWORDS + 10 + a]!;
      }
    for (let i = 0; i < n; i++) {
      const o = i * EWORDS,
        m = this.elements[i]!.mass,
        I = this.inertiaWorld,
        p = i * 9,
        torque = [this.torques[i * 3]!, this.torques[i * 3 + 1]!, this.torques[i * 3 + 2]!],
        w = [x[o + 10]!, x[o + 11]!, x[o + 12]!];
      for (let a = 0; a < 3; a++) vp[i * 6 + a] = x[o + 7 + a]! + h * (g[a]! + this.forces[i * 3 + a]! / m);
      // The spin's kick, through the inverse of the world inertia (3x3, by its adjugate).
      const M = I.subarray(p, p + 9),
        c00 = M[4]! * M[8]! - M[5]! * M[7]!,
        c01 = M[2]! * M[7]! - M[1]! * M[8]!,
        c02 = M[1]! * M[5]! - M[2]! * M[4]!,
        c11 = M[0]! * M[8]! - M[2]! * M[6]!,
        c12 = M[2]! * M[3]! - M[0]! * M[5]!,
        c22 = M[0]! * M[4]! - M[1]! * M[3]!,
        det = M[0]! * c00 + M[1]! * (M[5]! * M[6]! - M[3]! * M[8]!) + M[2]! * (M[3]! * M[7]! - M[4]! * M[6]!);
      const dw = [
        (c00 * torque[0]! + c01 * torque[1]! + c02 * torque[2]!) / det,
        (c01 * torque[0]! + c11 * torque[1]! + c12 * torque[2]!) / det,
        (c02 * torque[0]! + c12 * torque[1]! + c22 * torque[2]!) / det,
      ];
      for (let a = 0; a < 3; a++) vp[i * 6 + 3 + a] = w[a]! + h * dw[a]!;
    }
    // First solve: A v' = M v_p + h f(x) - h^2 K v / 4, M v_p = M v + h g_ext.
    this.springForces(f0);
    const Mvp = new Float64Array(N);
    this.applyWeighted(vp, Mvp, h, 0, 0);
    this.applyWeighted(v0, rhs, h, 0, (-h * h) / 4);
    const Mv0 = new Float64Array(N);
    this.applyWeighted(v0, Mv0, h, 0, 0);
    for (let i = 0; i < N; i++) rhs[i] = rhs[i]! - Mv0[i]! + Mvp[i]! + h * f0[i]!;
    v.set(vp);
    let steps = this.solve(rhs, v);
    // Newton on the trapezoidal rule: R = M (v' - v_p) + h C v' - h (f(x) + f(x')) / 2, with f(x') at the poses v' gives.
    const kept = x.slice(),
      f1 = this.work[5]!.length === N ? new Float64Array(N) : new Float64Array(N);
    this.move(h, v0, v, false);
    this.springForces(f1);
    x.set(kept);
    const residual = new Float64Array(N),
      Mv = new Float64Array(N),
      delta = new Float64Array(N);
    this.applyWeighted(v, residual, h, 1, 0);
    this.applyWeighted(vp, Mv, h, 0, 0);
    for (let i = 0; i < N; i++) rhs[i] = -(residual[i]! - Mv[i]! - (h * (f0[i]! + f1[i]!)) / 2);
    steps += this.solve(rhs, delta);
    for (let i = 0; i < N; i++) v[i] = v[i]! + delta[i]!;
    this.iterations = steps;
    this.totalIterations += steps;
    this.move(h, v0, v, true);
    this.yieldHinges();
  }

  /**
   * Each ductile face's return to its plastic moment: where its bending moment about u and v, k (theta - theta_p), passes
   * M_p, its plastic turn takes the excess, radially (the closest point on the circle |M| = M_p), so the moment stays M_p.
   */
  private yieldHinges(): void {
    for (let k = 0; k < this.springCount; k++) {
      const most = this.springs[k]!.plasticMoment;
      if (most === undefined || !this.live[k]) continue;
      const { turn, frame } = this.displacement(k, false),
        st = this.stiffnessOf(k, false),
        eu = dot(turn, frame[0]!) - this.plastic[2 * k]!,
        ev = dot(turn, frame[1]!) - this.plastic[2 * k + 1]!,
        mu = st[3]! * eu,
        mv = st[4]! * ev,
        moment = hypot(mu, mv, 0);
      if (!(moment > most)) continue;
      const excess = 1 - most / moment;
      this.plastic[2 * k] = this.plastic[2 * k]! + excess * eu;
      this.plastic[2 * k + 1] = this.plastic[2 * k + 1]! + excess * ev;
    }
  }

  /** Adds J^T W J x of spring k with explicit blocks W (`wt`, `wr`, 9 words each) to out. */
  private springApplyLocal(
    k: number,
    a: number,
    b: number,
    x: Float64Array,
    out: Float64Array,
    wt: Float64Array,
    wr: Float64Array,
  ): void {
    const save = (arr: Float64Array, from: Float64Array) => {
      const kept = arr.slice(k * 9, k * 9 + 9);
      arr.set(from, k * 9);
      return kept;
    };
    const keptT = save(this.wt, wt),
      keptR = save(this.wr, wr);
    this.springApply(k, a, b, x, out, this.wt, this.wr);
    this.wt.set(keptT, k * 9);
    this.wr.set(keptR, k * 9);
  }
}

/**
 * A face between two elements as StructureSolver records it: its elements (a may be -1, the ground), its centre, axes and
 * sides, the spring length between the elements' centres along its normal (the ground: the element's whole size along it,
 * twice its half), and its material.
 */
export interface ElasticFace {
  readonly a: number;
  readonly b: number;
  readonly point: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly u: readonly [number, number, number];
  readonly v: readonly [number, number, number];
  readonly sizeU: number;
  readonly sizeV: number;
  readonly length: number;
  /** Young's modulus, Pa. */
  readonly youngs: number;
  /** Poisson's ratio (default 0.2). */
  readonly poisson?: number;
  /** The material's damping as a ratio of critical at the structure's first mode (default 0.05; stiffness proportional). */
  readonly damping?: number;
  /** A ductile face's plastic moment, N m (default none: elastic). */
  readonly plasticMoment?: number;
}

/**
 * The applied element method's springs of a face (K. Meguro and H. Tagel-Din, 2000), per axis over the spring length L:
 * shear G A / L along u and v (G = E / 2 (1 + nu)), axial E A / L along the normal, bending E I_u / L about u (I_u = sizeU
 * sizeV^3 / 12) and E I_v / L about v (I_v = sizeV sizeU^3 / 12), and twist G J / L about the normal (J of the rectangle,
 * Roark: (1/3 - 0.21 t / w (1 - t^4 / 12 w^4)) w t^3, w its longer side and t its shorter).
 */
export function faceStiffness(face: ElasticFace): [number, number, number, number, number, number] {
  const E = face.youngs,
    nu = face.poisson ?? 0.2,
    G = E / (2 * (1 + nu)),
    a = face.sizeU,
    b = face.sizeV,
    L = face.length,
    area = a * b,
    w = Math.max(a, b),
    t = Math.min(a, b),
    J = (1 / 3 - 0.21 * (t / w) * (1 - t ** 4 / (12 * w ** 4))) * w * t ** 3;
  if (!(E > 0 && Number.isFinite(E) && nu > -1 && nu < 0.5 && a > 0 && b > 0 && L > 0 && Number.isFinite(a + b + L)))
    throw invalidStructure(
      "A face has a Young's modulus above 0, Poisson's ratio from -1 to 0.5, and sides and length above 0.",
    );
  return [
    (G * area) / L,
    (G * area) / L,
    (E * area) / L,
    (E * a * b ** 3) / 12 / L,
    (E * b * a ** 3) / 12 / L,
    (G * J) / L,
  ];
}

/** What a step of {@link ElasticBodies} did: springs solved, conjugate gradient steps and factorizations, in all. */
export interface ElasticWork {
  readonly springs: number;
  readonly iterations: number;
  readonly factorizations: number;
}

/**
 * A structure's elements as bodies of the rigid world, held by their faces' springs in one implicit solve. Each step the
 * rigid world moves the bodies first, with everything it has (gravity, contacts, impulses a blast or a flow gives them) and
 * no springs: what that changed of each element's velocity and spin is the element's load over the step. The springs'
 * solve then steps the structure over the same time from where it left it, with those loads, in its substeps, and sets the
 * bodies' poses and motion to its own. A face's elements do not collide while it holds (a free joint between them); a
 * released face lets them, and an element with no face left is the rigid world's alone. Its state (`takeState`) is the
 * structure's, beside the world's snapshot.
 */
export class ElasticBodies {
  readonly structure: ElasticStructure;
  /** For each face, its spring, or -1 for a face between two bodies that do not move (no spring). */
  private readonly spring: Int32Array;
  /** For each face, -1 when its spring runs from b's body to a's (the face was given with the moving element as a). */
  private readonly sign: Int8Array;
  /** For each moving element, its body; and each element's place among them (-1 for one that does not move). */
  private readonly moving: PhysicsBody[] = [];
  private readonly place: Int32Array;
  private readonly filters: (PhysicsJoint | undefined)[] = [];
  private readonly faceCount: number;
  private steps = 0;

  /**
   * @param bodies Element i's body (a fixed body is an element that does not move).
   * @param faces The faces between them.
   * @param options The springs' solve (its gravity is the rigid world's, read from the bodies, so it is ignored).
   * @param ground The ground's body, for its faces' contact filter (default none).
   */
  constructor(
    physics: Physics,
    bodies: readonly PhysicsBody[],
    faces: readonly ElasticFace[],
    options: ElasticOptions = {},
    ground?: PhysicsBody,
  ) {
    this.faceCount = faces.length;
    this.place = new Int32Array(bodies.length).fill(-1);
    const elements: ElasticElement[] = [];
    bodies.forEach((body, i) => {
      if (body.type !== 'dynamic') return;
      this.place[i] = this.moving.length;
      this.moving.push(body);
      elements.push({
        mass: body.mass,
        inertia: body.principalInertia,
        position: body.worldCenterOfMass,
        rotation: mul(body.rotation, body.inertiaFrame),
      });
    });
    if (elements.length === 0) throw invalidStructure('An elastic structure has at least one element that moves.');
    const springs: ElasticSpring[] = [];
    this.spring = new Int32Array(faces.length).fill(-1);
    this.sign = new Int8Array(faces.length).fill(1);
    faces.forEach((face, k) => {
      const pa = face.a < 0 ? -1 : this.place[face.a]!,
        pb = this.place[face.b]!;
      const bodyA = face.a < 0 ? ground : bodies[face.a],
        bodyB = bodies[face.b]!;
      this.filters.push(bodyA ? physics.addJoint(bodyA, bodyB, { type: 'generic' }) : undefined);
      if (pa < 0 && pb < 0) return;
      // The spring runs from the element that does not move (or the first) to the one that does.
      const flip = pb < 0,
        a = flip ? -1 : pa,
        b = flip ? pa : pb,
        n = flip ? scale([...face.normal] as V3, -1) : ([...face.normal] as V3),
        u = [...face.u] as V3,
        v = flip ? scale([...face.v] as V3, -1) : ([...face.v] as V3),
        stiffness = faceStiffness(face);
      this.sign[k] = flip ? -1 : 1;
      this.spring[k] = springs.length;
      springs.push({
        a,
        b,
        point: face.point,
        u,
        v,
        normal: n,
        stiffness,
        dampingRatio: face.damping ?? 0.05,
        ...(face.plasticMoment !== undefined ? { plasticMoment: face.plasticMoment } : {}),
      });
    });
    this.structure = new ElasticStructure(elements, springs, { ...options, gravity: [0, 0, 0] });
  }

  /** Steps the springs over `dt` after the rigid world's step of it, and puts the bodies where they leave them. */
  step(dt: number): void {
    const s = this.structure;
    this.steps++;
    for (let i = 0; i < this.moving.length; i++) {
      const body = this.moving[i]!;
      if (s.free(i)) continue;
      // The rigid world's change of the element's motion over the step, as its load: its mass times the change of velocity,
      // its inertia (at the step's start) times the change of spin, over dt.
      const v0 = s.velocity(i),
        w0 = s.spin(i),
        v = body.linearVelocity,
        w = body.angularVelocity,
        q = s.rotation(i),
        e = sub(w, w0),
        local = rotate(conj(q), e),
        inertia = body.principalInertia,
        torque = rotate(q, [inertia[0] * local[0], inertia[1] * local[1], inertia[2] * local[2]]);
      s.setLoad(i, scale(sub(v, v0), body.mass / dt), scale(torque, 1 / dt));
    }
    s.step(dt);
    for (let i = 0; i < this.moving.length; i++) {
      if (s.free(i)) continue;
      const body = this.moving[i]!,
        q = s.rotation(i),
        rotation = normalize(mul(q, conj(body.inertiaFrame))),
        centre = s.position(i),
        origin = sub(centre, rotate(rotation, body.centerOfMass));
      body.setPosition(origin, false);
      body.setRotation(rotation, false);
      body.setLinearVelocity(s.velocity(i), false);
      body.setAngularVelocity(s.spin(i), false);
    }
  }

  /** Face k's force and torque (world, on b, about the face's centre), N and N m; zero for a released face. */
  load(k: number): { force: V3; torque: V3 } {
    const spring = this.spring[k]!;
    if (spring < 0 || !this.structure.live[spring]) return { force: [0, 0, 0], torque: [0, 0, 0] };
    const { force, torque } = this.structure.springLoad(spring),
      sign = this.sign[k]!;
    return { force: scale(force, sign), torque: scale(torque, sign) };
  }

  /** Lets face k go for good: its spring leaves the solve and its elements meet by contact. */
  release(k: number): void {
    const spring = this.spring[k]!;
    if (spring >= 0) this.structure.breakSpring(spring);
    const filter = this.filters[k];
    if (filter?.valid) filter.contactsEnabled = true;
  }

  /** True while face k holds. */
  holds(k: number): boolean {
    const spring = this.spring[k]!;
    return spring < 0 ? this.filters[k]?.contactsEnabled === false : this.structure.live[spring] === 1;
  }

  /** Face k's stiffness scale along its normal and in bending, each 0 to 1 (a crack band), from the next step. */
  setScale(k: number, axial: number, bending: number): void {
    const spring = this.spring[k]!;
    if (spring >= 0) this.structure.setScale(spring, axial, bending);
  }

  /** Face k's plastic turn about u and v, rad. */
  plasticTurn(k: number): [number, number] {
    const spring = this.spring[k]!;
    if (spring < 0) return [0, 0];
    const turn = this.structure.plasticTurn(spring);
    return this.sign[k]! < 0 ? [turn[0], -turn[1]] : turn;
  }

  /** Work done in all: springs solved (live springs times steps), conjugate gradient steps and factorizations. */
  get work(): ElasticWork {
    return {
      springs: this.springsSolved,
      iterations: this.structure.totalIterations,
      factorizations: this.structure.factorizations,
    };
  }

  private get springsSolved(): number {
    let live = 0;
    for (let k = 0; k < this.structure.springCount; k++) live += this.structure.live[k]!;
    return live * this.steps;
  }

  /** The springs' state, beside the world's snapshot: give it back with {@link ElasticBodies.restoreState}. */
  takeState(): Float64Array {
    return this.structure.takeState();
  }

  restoreState(state: Float64Array): void {
    this.structure.restoreState(state);
  }

  get faces(): number {
    return this.faceCount;
  }
}
