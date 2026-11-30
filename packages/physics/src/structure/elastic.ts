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
  /**
   * A contact point (with its friction coefficient), not a bond: it starts out of the solve, `touch` puts it in, and then
   * it pushes only in compression along its normal and holds across it no more than friction times that push (Coulomb).
   * Its rotational stiffness is unused. A released face's corners, so its two elements rest and rock on each other.
   * With `mass` (the reduced mass of its two elements, kg), each axis's stiffness is held to what the substep resolves: a
   * quarter of `mass` times (pi / 2h)^2, so a face's four corners ring at no more than a quarter of the substep rate.
   * With `bounds` ([least, most] of its displacement along u, then v, then how deep it may press, m), it presses only
   * while its displacement keeps it over the face it rests on and no deeper: past them it has swung or slid off.
   */
  readonly contact?: {
    readonly friction: number;
    readonly mass?: number;
    readonly bounds?: readonly [number, number, number, number, number];
    /** The most it pushes, N (default no limit): past it, it shortens for good (crushing). */
    readonly crush?: number;
  };
  /**
   * A fibre of a face's normal law, not a bond: only its stiffness along the normal is used, at its own point on the face.
   * It pulls up to `strength` (N), then softens linearly to nothing at an opening of `opening` (m, its elastic stretch and
   * its crack together: Hillerborg's fictitious crack, the crack band of its spring's length), back to the origin by its
   * secant when it closes and at its whole stiffness in compression; past `opening` it pulls no more. Its largest opening
   * so far is its `reach`. An `opening` no larger than its elastic stretch at `strength` is brittle: past it, nothing.
   * With `crush` (N) it pushes no more than that: past it, it shortens for good (crushing), and its pull and push are
   * measured from where it then stands.
   */
  readonly fibre?: { readonly strength: number; readonly opening: number; readonly crush?: number };
  /**
   * A face's bond under the face's law: its shear along u and v holds no more than `cohesion` (N, c times the face's area,
   * shared by its fibres still whole) plus `friction` times the push of its `fibres` (the springs right after it), and its
   * twist about the normal `twist` times that, the two sharing the cap; the excess slips (Coulomb), and the first slip takes
   * its cohesion for good. Its own normal and bending stiffness are its fibres'.
   */
  readonly law?: {
    readonly cohesion: number;
    readonly friction: number;
    readonly fibres: number;
    /**
     * The twist the face holds for each newton of its shear cap, m (its plastic torsion modulus over its area: b^2 (3a - b)
     * / 6A for sides a >= b): its shear and twist share the cap, (V / V_cap)^2 + (T / T_cap)^2 <= 1.
     */
    readonly twist: number;
  };
}

/** Options of {@link ElasticStructure}. */
export interface ElasticOptions {
  /** Substeps a step (default 8). */
  readonly substeps?: number;
  /** The conjugate gradient's relative residual (default 1e-10) and its most steps a substep (default 50). */
  readonly tolerance?: number;
  readonly maxIterations?: number;
  /**
   * Whether a lawed face whose fibres are all elastic is solved as one (default true): its fibres' forces, matrix and
   * energy from their moments over the face, the same sums to rounding at a ninth of the work. False solves every fibre on
   * its own, for checking.
   */
  readonly fold?: boolean;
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

/**
 * The most Newton rounds a substep takes while its contact points' set changes: a block rocking on its edge at 8 substeps a
 * frame kept Housner's restitution within 0.7 % with 8, where 3 left one impact unresolved (0.40 of its energy kept where
 * 0.89 was due).
 */
const ROUNDS = 8;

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
  /** 1 for each contact point in the solve. */
  readonly touching: Uint8Array;
  /** Each contact point's slip along u and v, m (2 words): where its shear spring now rests; a lawed bond's shear slip. */
  readonly slip: Float64Array;
  /** Each fibre's largest opening so far, m; each lawed bond's share of its cohesion left (1, then 0 once it has slipped). */
  readonly reach: Float64Array;
  /** 1 for each spring that acts: a bond that holds or a contact point in the solve. */
  private readonly acting: Uint8Array;
  /** 1 for each contact point the solve's matrix holds this substep (pressing where the step has it end). */
  private readonly pressed: Uint8Array;
  /** Each pressed contact point's share of its shear stiffness in the matrix: 1 sticking, friction / trial sliding. */
  private readonly grip: Float64Array;
  /** Each contact point's grip when the preconditioner was factored, 0 where it did not press. */
  private readonly held: Float64Array;
  /** Springs evaluated in all (a force, or a product with the solve's matrix): a folded face's fibres count once. */
  springWork = 0;
  /** 1 for each lawed bond whose fibres are folded now (all elastic: solved from their moments). */
  private readonly folded: Uint8Array;
  /**
   * Each lawed bond's fibres' moments (34 words): sum k, sum k A (3), sum k B (3), sum k A A^T, sum k B B^T, sum k A B^T
   * (9 each), A and B their anchors in a's and b's frames; and its fibres' damping over their stiffness (1 word, -1 where
   * it differs between them, and the face never folds).
   */
  private readonly moments: Float64Array;
  private readonly foldRatio: Float64Array;
  /** Each fibre's lawed bond (-1 for any other spring). */
  private readonly fibreOf: Int32Array;
  private readonly fold: boolean;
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
  /** The factor's parts (its element graph's connected parts): each one's ranks [from, to), and each element's part. */
  private parts: [number, number][] = [];
  private partOf = new Int32Array(0);
  /**
   * The substep's islands, the connected parts of the springs that act or that the factor holds (each a whole part of the
   * factor, so its preconditioner keeps to it): each element's island, how many, and which touch a contact point.
   */
  private islandOf = new Int32Array(0);
  private islandCount = 0;
  private islandTouching = new Uint8Array(0);
  /** The elements whose springs this pass of the solve takes (null: all). */
  private only: Uint8Array | null = null;
  /** Per island, from the last `press(true)`: which points' set changed, a grip moved, or something is soft. */
  private islandChanged = new Uint8Array(0);
  private islandGrips = new Uint8Array(0);
  private islandSoft = new Uint8Array(0);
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
  // and its damping C (two 3x3 blocks), world axes.
  private readonly ct: Float64Array;
  private readonly cr: Float64Array;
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
      if (
        s.fibre &&
        !(s.fibre.strength > 0 && s.fibre.opening >= 0 && Number.isFinite(s.fibre.strength + s.fibre.opening))
      )
        throw invalidStructure("A fibre's strength is above 0 and its opening 0 or more, both finite.");
      for (const crush of [s.fibre?.crush, s.contact?.crush])
        if (crush !== undefined && !(crush > 0 && Number.isFinite(crush)))
          throw invalidStructure("A fibre's or contact point's crushing strength is above 0 and finite.");
      if (
        s.law &&
        !(
          s.law.cohesion >= 0 &&
          s.law.friction >= 0 &&
          Number.isFinite(s.law.cohesion + s.law.friction) &&
          Number.isInteger(s.law.fibres) &&
          s.law.fibres >= 0 &&
          s.law.twist >= 0 &&
          Number.isFinite(s.law.twist)
        )
      )
        throw invalidStructure("A face's law has a cohesion and friction 0 or more and a whole number of fibres.");
    }
    springs.forEach((s, k) => {
      for (let j = 1; j <= (s.law?.fibres ?? 0); j++)
        if (!springs[k + j]?.fibre)
          throw invalidStructure(
            "A face's law is followed by its fibres: the springs right after it, each with `fibre`.",
          );
    });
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
    this.fold = options.fold ?? true;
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
    this.live = new Uint8Array(m);
    for (let k = 0; k < m; k++) this.live[k] = springs[k]!.contact ? 0 : 1;
    this.touching = new Uint8Array(m);
    this.slip = new Float64Array(2 * m);
    this.acting = this.live.slice();
    this.pressed = new Uint8Array(m);
    this.grip = new Float64Array(m).fill(1);
    this.held = new Float64Array(m);
    this.reach = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      if (!springs[k]!.contact) this.held[k] = 1;
      if (springs[k]!.law) this.reach[k] = 1;
    }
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
    this.ct = new Float64Array(m * 9);
    this.cr = new Float64Array(m * 9);
    this.wt = new Float64Array(m * 9);
    this.wr = new Float64Array(m * 9);
    this.armA = new Float64Array(m * 3);
    this.armB = new Float64Array(m * 3);
    this.inertiaWorld = new Float64Array(n * 9);
    this.work = Array.from({ length: 6 }, () => new Float64Array(n * 6));
    this.countHolding();
    for (const spring of springs) this.damping.push([...(spring.damping ?? [0, 0, 0, 0, 0, 0])]);
    this.folded = new Uint8Array(m);
    this.fibreOf = new Int32Array(m).fill(-1);
    springs.forEach((spring, k) => {
      for (let j = k + 1; j <= k + (spring.law?.fibres ?? 0); j++) this.fibreOf[j] = k;
    });
    this.moments = new Float64Array(m * 34);
    this.foldRatio = new Float64Array(m).fill(-1);
    springs.forEach((spring, k) => {
      if (!spring.law) return;
      const at = k * 34,
        M = this.moments;
      for (let j = k + 1; j <= k + spring.law.fibres; j++) {
        const kj = springs[j]!.stiffness[2],
          A = this.anchorA.subarray(j * 3, j * 3 + 3),
          B = this.anchorB.subarray(j * 3, j * 3 + 3);
        M[at]! += kj;
        for (let r = 0; r < 3; r++) {
          M[at + 1 + r]! += kj * A[r]!;
          M[at + 4 + r]! += kj * B[r]!;
          for (let c = 0; c < 3; c++) {
            M[at + 7 + 3 * r + c]! += kj * A[r]! * A[c]!;
            M[at + 16 + 3 * r + c]! += kj * B[r]! * B[c]!;
            M[at + 25 + 3 * r + c]! += kj * A[r]! * B[c]!;
          }
        }
      }
    });
    if (springs.some((spring) => spring.dampingRatio !== undefined)) {
      this.firstMode = this.lowestMode();
      springs.forEach((spring, k) => {
        if (spring.dampingRatio === undefined) return;
        const beta = this.firstMode > 0 ? (2 * spring.dampingRatio) / this.firstMode : 0;
        this.damping[k] = spring.stiffness.map((x) => beta * x);
      });
    }
    springs.forEach((spring, k) => {
      if (!spring.law || spring.law.fibres === 0) return;
      let ratio = -2;
      for (let j = k + 1; j <= k + spring.law.fibres; j++) {
        const r = this.damping[j]![2]! / springs[j]!.stiffness[2];
        if (ratio === -2) ratio = r;
        else if (Math.abs(r - ratio) > 1e-12 * Math.abs(ratio)) ratio = -1;
        for (const a of [0, 1, 3, 4, 5]) if (this.damping[j]![a] !== 0) ratio = -1;
      }
      this.foldRatio[k] = ratio;
    });
  }

  /**
   * Lawed bond k's fibres' pose (the same for each fibre): alpha, the elements' centres apart along the face's normal;
   * the normal in a's and b's frames (n_a, n_b) and the world; and the poses. Fibre j's opening is then alpha + n_b . B_j -
   * n_a . A_j, and its force and arms are linear in its anchors, so the face's fibres sum by their moments.
   */
  private facePose(k: number): {
    alpha: number;
    na: V3;
    nb: V3;
    n: V3;
    qa: Q;
    qb: Q;
    gap: V3;
  } {
    const s = this.springs[k]!,
      qa: Q = s.a < 0 ? [0, 0, 0, 1] : this.rotation(s.a),
      qb = this.rotation(s.b),
      ca: V3 = s.a < 0 ? [0, 0, 0] : this.position(s.a),
      gap = sub(this.position(s.b), ca),
      n = rotate(qa, this.axes.subarray(k * 9 + 6, k * 9 + 9));
    return { alpha: dot(n, gap), na: rotate(conj(qa), n), nb: rotate(conj(qb), n), n, qa, qb, gap };
  }

  /** Lawed bond k's fibres' openings now, m (each its fibre's normal displacement), from the face's pose. */
  private faceOpenings(k: number, pose = this.facePose(k)): Float64Array {
    const count = this.springs[k]!.law!.fibres,
      out = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const j = k + 1 + i;
      out[i] =
        pose.alpha +
        dot(pose.nb, this.anchorB.subarray(j * 3, j * 3 + 3)) -
        dot(pose.na, this.anchorA.subarray(j * 3, j * 3 + 3));
    }
    return out;
  }

  /**
   * True for a spring whose part in the solve's matrix is nothing or comes in another way: a contact point that touches
   * but does not press (its blocks are 0), or a folded face's fibre (its bond brings it).
   */
  private idle(k: number): boolean {
    const spring = this.springs[k]!;
    if (spring.contact) return !this.pressed[k];
    return !!spring.fibre && this.fibreOf[k]! >= 0 && this.folded[this.fibreOf[k]!] === 1;
  }

  /** Fibre k's opening now, m, from its face's pose (as its face's other fibres have theirs). */
  private fibreOpening(k: number): number {
    const bond = this.fibreOf[k]!;
    if (bond < 0) return this.contactGap(k)[2];
    const pose = this.facePose(bond);
    return (
      pose.alpha +
      dot(pose.nb, this.anchorB.subarray(k * 3, k * 3 + 3)) -
      dot(pose.na, this.anchorA.subarray(k * 3, k * 3 + 3))
    );
  }

  /** M x for the 3x3 block of lawed bond k's moments at `offset` (or its transpose). */
  private momentTimes(k: number, offset: number, x: V3, transpose = false): V3 {
    const M = this.moments,
      at = k * 34 + offset;
    return [0, 1, 2].map((r) =>
      transpose
        ? M[at + r]! * x[0] + M[at + 3 + r]! * x[1] + M[at + 6 + r]! * x[2]
        : M[at + 3 * r]! * x[0] + M[at + 3 * r + 1]! * x[1] + M[at + 3 * r + 2]! * x[2],
    ) as V3;
  }

  /**
   * A folded face's fibres' forces, from their moments: sum k delta, sum k delta A and sum k delta B (delta each fibre's
   * opening), so its force on b (-n sum k delta), its torques about each centre and its frame's torque, all as the nine
   * fibres' own give them, each once.
   */
  private faceForces(k: number, out: Float64Array): void {
    this.springWork++;
    const s = this.springs[k]!,
      M = this.moments,
      at = k * 34,
      { alpha, na, nb, n, qa, qb, gap } = this.facePose(k),
      kA: V3 = [M[at + 1]!, M[at + 2]!, M[at + 3]!],
      kB: V3 = [M[at + 4]!, M[at + 5]!, M[at + 6]!],
      S0 = M[at]! * alpha + dot(nb, kB) - dot(na, kA),
      // sum k delta B = kB alpha + kBB n_b - kBA n_a; sum k delta A = kA alpha + kAB n_b - kAA n_a.
      SB = sub(add(scale(kB, alpha), this.momentTimes(k, 16, nb)), this.momentTimes(k, 25, na, true)),
      SA = sub(add(scale(kA, alpha), this.momentTimes(k, 25, nb)), this.momentTimes(k, 7, na)),
      F = scale(n, -S0),
      RB = rotate(qb, SB),
      RA = rotate(qa, SA),
      tb = scale(cross(RB, n), -1),
      frame = scale(cross(n, add(scale(gap, S0), sub(RB, RA))), -1),
      ta = add(cross(RA, n), frame);
    for (let j = 0; j < 3; j++) {
      out[s.b * 6 + j]! += F[j]!;
      out[s.b * 6 + 3 + j]! += tb[j]!;
      if (s.a >= 0) {
        out[s.a * 6 + j]! -= F[j]!;
        out[s.a * 6 + 3 + j]! += ta[j]!;
      }
    }
  }

  /**
   * Adds a folded face's fibres' J^T W J x to out, W = sigma k n n^T for each fibre (sigma its weight over its stiffness):
   * the fibres' normal speeds q = n . (v_b - v_a) + B . p_b - A . p_a, p = R^T (n x w), summed by their moments.
   */
  private faceApply(k: number, x: Float64Array, out: Float64Array, sigma: number): void {
    this.springWork++;
    const s = this.springs[k]!,
      M = this.moments,
      at = k * 34,
      { n, qa, qb } = this.facePose(k),
      vb: V3 = [x[s.b * 6]!, x[s.b * 6 + 1]!, x[s.b * 6 + 2]!],
      wb: V3 = [x[s.b * 6 + 3]!, x[s.b * 6 + 4]!, x[s.b * 6 + 5]!],
      va: V3 = s.a >= 0 ? [x[s.a * 6]!, x[s.a * 6 + 1]!, x[s.a * 6 + 2]!] : [0, 0, 0],
      wa: V3 = s.a >= 0 ? [x[s.a * 6 + 3]!, x[s.a * 6 + 4]!, x[s.a * 6 + 5]!] : [0, 0, 0],
      along = dot(n, sub(vb, va)),
      pb = rotate(conj(qb), cross(n, wb)),
      pa = rotate(conj(qa), cross(n, wa)),
      kA: V3 = [M[at + 1]!, M[at + 2]!, M[at + 3]!],
      kB: V3 = [M[at + 4]!, M[at + 5]!, M[at + 6]!],
      Q0 = M[at]! * along + dot(kB, pb) - dot(kA, pa),
      QB = sub(add(scale(kB, along), this.momentTimes(k, 16, pb)), this.momentTimes(k, 25, pa, true)),
      QA = sub(add(scale(kA, along), this.momentTimes(k, 25, pb)), this.momentTimes(k, 7, pa)),
      f = scale(n, sigma * Q0),
      tb = scale(cross(rotate(qb, QB), n), sigma),
      ta = scale(cross(rotate(qa, QA), n), sigma);
    for (let j = 0; j < 3; j++) {
      out[s.b * 6 + j]! += f[j]!;
      out[s.b * 6 + 3 + j]! += tb[j]!;
      if (s.a >= 0) {
        out[s.a * 6 + j]! -= f[j]!;
        out[s.a * 6 + 3 + j]! -= ta[j]!;
      }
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
    // Below 0.5 rad/s the springs no longer outweigh the mass at this s: the structure moved whole (nothing holds it in
    // place), and the quotient is rounding (1e-31 rad/s for two joists afloat, whose damping at that 'mode' was 1e29 times
    // their stiffness and ran the step to NaN).
    return lowest > 0.25 && Number.isFinite(lowest) ? Math.sqrt(lowest) : 0;
  }

  /**
   * The structure's state: each element's pose and motion, the springs that hold, the springs its preconditioner was
   * factored for and the last substep's conjugate gradient steps (which decide when it is factored again). A structure
   * given it back with `restoreState` refactors for the same springs and steps on to the same bits.
   */
  takeState(): Float64Array {
    const m = this.springCount,
      out = new Float64Array(this.state.length + 11 * m + 3 + 7 * this.count);
    out.set(this.state);
    for (let k = 0; k < m; k++) {
      out[this.state.length + k] = this.live[k]!;
      out[this.state.length + m + k] = this.factored[k]!;
    }
    out[this.state.length + 2 * m] = this.iterations;
    out.set(this.scales, this.state.length + 2 * m + 1);
    out.set(this.plastic, this.state.length + 4 * m + 1);
    for (let k = 0; k < m; k++) out[this.state.length + 6 * m + 1 + k] = this.touching[k]!;
    out.set(this.slip, this.state.length + 7 * m + 1);
    out.set(this.restCentre, this.state.length + 9 * m + 1);
    out.set(this.restRotation, this.state.length + 9 * m + 1 + 3 * this.count);
    out.set(this.held, this.state.length + 9 * m + 1 + 7 * this.count);
    out.set(this.reach, this.state.length + 10 * m + 1 + 7 * this.count);
    out[out.length - 2] = this.baseline;
    out[out.length - 1] = this.excess;
    return out;
  }

  /** Puts back what {@link ElasticStructure.takeState} took. */
  restoreState(saved: Float64Array): void {
    const m = this.springCount;
    if (!(saved instanceof Float64Array) || saved.length !== this.state.length + 11 * m + 3 + 7 * this.count)
      throw invalidStructure("An elastic structure's state is the Float64Array its takeState() gave; pass that one.");
    this.state.set(saved.subarray(0, this.state.length));
    for (let k = 0; k < m; k++) {
      this.live[k] = saved[this.state.length + k]!;
      this.factored[k] = saved[this.state.length + m + k]!;
    }
    this.iterations = saved[this.state.length + 2 * m]!;
    this.scales.set(saved.subarray(this.state.length + 2 * m + 1, this.state.length + 4 * m + 1));
    this.plastic.set(saved.subarray(this.state.length + 4 * m + 1, this.state.length + 6 * m + 1));
    for (let k = 0; k < m; k++) this.touching[k] = saved[this.state.length + 6 * m + 1 + k]!;
    this.slip.set(saved.subarray(this.state.length + 7 * m + 1, this.state.length + 9 * m + 1));
    this.restCentre.set(saved.subarray(this.state.length + 9 * m + 1, this.state.length + 9 * m + 1 + 3 * this.count));
    this.restRotation.set(
      saved.subarray(this.state.length + 9 * m + 1 + 3 * this.count, this.state.length + 9 * m + 1 + 7 * this.count),
    );
    this.held.set(
      saved.subarray(this.state.length + 9 * m + 1 + 7 * this.count, this.state.length + 10 * m + 1 + 7 * this.count),
    );
    this.reach.set(saved.subarray(this.state.length + 10 * m + 1 + 7 * this.count, saved.length - 2));
    this.baseline = saved[saved.length - 2]!;
    this.excess = saved[saved.length - 1]!;
    this.countHolding();
    // The factor is rebuilt at the next substep, for the springs it was factored for.
    this.factoredFor = -1;
    this.restored = true;
  }

  private restored = false;
  /** The conjugate gradient steps of the first substep after the last factor (-1 until it has run), state too. */
  private baseline = -1;
  /** The conjugate gradient steps past the baseline since the last factor, state too. */
  private excess = 0;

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
  private dampingOf(k: number, rest = false): readonly number[] {
    // A contact point damps only while it presses: open, its elements part freely. At rest (the factor's), while it
    // pressed when it was factored.
    const spring = this.springs[k]!;
    if (spring.contact && !(this.touching[k] && (rest ? this.held[k]! > 0 : this.pressed[k])))
      return [0, 0, 0, 0, 0, 0];
    const mass = spring.contact?.mass;
    if (mass !== undefined) {
      // Twice critical for its own stiffness on its reduced mass along the normal (a landing corner stays down), the
      // face's ratio of that across it.
      const st = this.contactStiffness(k),
        ratio = spring.dampingRatio ?? 0.05;
      return [0, 1, 2].map((a) => 2 * (a === 2 ? 1 : ratio) * Math.sqrt(st[a]! * mass)).concat([0, 0, 0]);
    }
    // A fibre damps by its share of its stiffness now (a crack open past its strength damps as it pulls: by its secant).
    if (spring.fibre) {
      const share = rest ? this.held[k]! : this.grip[k]!;
      return this.damping[k]!.map((c) => c * share);
    }
    return this.damping[k]!;
  }

  /**
   * Contact point k's stiffness along u, v and its normal, N/m: as built, or, with a `mass`, no more than a quarter of that
   * mass times (pi / 2h)^2 (h the substep), so a face's four corners ring at no more than a quarter of the substep rate.
   * A contact as stiff as the face's bond (h^2 k some 25 times the mass at 8 substeps of 60 Hz) made the Newton rounds of
   * a step where many corners land and lift at once overshoot and run away (a shattering wall); held to what the substep
   * resolves (the soft contact of Catto 2011 and 2024, there at a quarter of the substep rate or 30 Hz), they converge.
   * It is a contact's own give: a 55 kg brick's face at 8 substeps of 60 Hz yields 0.13 mm under 4 kN (four courses).
   */
  private contactStiffness(k: number): readonly number[] {
    const spring = this.springs[k]!,
      st = spring.stiffness,
      mass = spring.contact?.mass,
      h = this.substepLength;
    if (mass === undefined || !(h > 0)) return st;
    const most = (mass / 4) * (Math.PI / (2 * h)) ** 2;
    return [Math.min(st[0]!, most), Math.min(st[1]!, most), Math.min(st[2]!, most), 0, 0, 0];
  }

  /** The substep the springs' matrices were last made for, s. */
  private preparedFor = 0;

  /** The substep a step runs in, s (0 before the first). */
  private substepLength = 0;

  private damping: number[][] = [];
  /** The structure's first angular frequency, rad/s, as found when it was made (0 when nothing holds it in place). */
  firstMode = 0;

  /** Spring k's stiffness per axis: at rest as built (the factor's), or now, with its scales. */
  private stiffnessOf(k: number, rest: boolean): readonly number[] {
    const spring = this.springs[k]!,
      st = spring.stiffness;
    if (spring.contact) {
      // In the solve's matrix only while it presses: open, it holds nothing either way.
      // In the matrix (and its factor) only while it presses: open, it holds nothing either way, and a stiffness in the
      // preconditioner the system does not have stalled the conjugate gradients (a wall cracking 89 faces at once).
      // The factor's: as it pressed and gripped when factored (kept in the state, so a restored world factors alike).
      const grip = rest ? this.held[k]! : this.pressed[k] ? this.grip[k]! : 0;
      if (!this.touching[k] || !(grip > 0)) return [0, 0, 0, 0, 0, 0];
      const held = this.contactStiffness(k);
      return [held[0] * grip, held[1] * grip, held[2], 0, 0, 0];
    }
    if (spring.fibre || spring.law) {
      // A fibre's secant (its pull over its opening), a lawed bond's shear its friction's secant while it slides: as now,
      // or as when the preconditioner was factored (kept in the state).
      const share = rest ? this.held[k]! : this.grip[k]!;
      if (spring.fibre) return [0, 0, st[2] * share, 0, 0, 0];
      return [st[0] * share, st[1] * share, st[2], st[3], st[4], st[5] * share];
    }
    if (rest) return st;
    const axial = this.scales[2 * k]!,
      bending = this.scales[2 * k + 1]!;
    return [st[0], st[1], st[2] * axial, st[3] * bending, st[4] * bending, st[5]];
  }

  /** Takes spring `k` out for good: its face has failed. */
  breakSpring(k: number): void {
    if (!this.live[k]) return;
    this.live[k] = 0;
    this.acting[k] = 0;
    const s = this.springs[k]!;
    this.holding[s.b]!--;
    if (s.a >= 0) this.holding[s.a]!--;
  }

  /** Puts contact point `k` in the solve, its shear spring at rest where its elements stand. */
  touch(k: number): void {
    if (!this.springs[k]!.contact || this.touching[k]) return;
    this.touching[k] = 1;
    this.acting[k] = 1;
    this.slip[2 * k] = 0;
    this.slip[2 * k + 1] = 0;
    this.plastic[2 * k] = 0;
    const s = this.springs[k]!;
    this.holding[s.b]!++;
    if (s.a >= 0) this.holding[s.a]!++;
  }

  /** Takes contact point `k` out of the solve (its elements have parted). */
  untouch(k: number): void {
    if (!this.touching[k]) return;
    this.touching[k] = 0;
    this.acting[k] = 0;
    const s = this.springs[k]!;
    this.holding[s.b]!--;
    if (s.a >= 0) this.holding[s.a]!--;
  }

  /** Contact point k's displacement in its frame (u, v, normal: negative is pressed in), m. */
  contactGap(k: number): V3 {
    const { translation, frame } = this.displacement(k, false);
    return [dot(translation, frame[0]!), dot(translation, frame[1]!), dot(translation, frame[2]!)];
  }

  /** Contact point k's displacement from where its crushing has left it (its normal less its plastic shortening), m. */
  private bearing(k: number, g: readonly number[] = this.contactGap(k)): V3 {
    return [g[0]!, g[1]!, g[2]! - this.plastic[2 * k]!];
  }

  /** Contact point k's push, N, at a displacement `g` from its crushing: its spring's, held to its crush. */
  private contactPush(k: number, g: readonly number[]): number {
    if (!this.touching[k] || !this.presses(k, g)) return 0;
    const push = -this.contactStiffness(k)[2]! * g[2]!,
      crush = this.springs[k]!.contact!.crush;
    return crush !== undefined ? Math.min(push, crush) : push;
  }

  /**
   * Factors the preconditioner again, where the structure stands, for the springs that act and the contact points that
   * press (with their grips) now; what it was factored for goes in the state.
   */
  private refactor(h: number): void {
    this.baseline = -1;
    this.excess = 0;
    this.factored.set(this.acting);
    for (let k = 0; k < this.springCount; k++)
      this.held[k] = this.springs[k]!.contact ? (this.pressed[k] ? this.grip[k]! : 0) : this.grip[k]!;
    this.rebase();
    this.factor(h);
  }

  /**
   * The poses the preconditioner is factored at become the poses now: a structure that has moved far (a blast, a collapse)
   * is factored where it stands, not where it was built, whose springs' arms and frames no longer precondition it (the
   * conjugate gradients stalled on a shattering wall). They are the structure's state, so a restored world factors alike.
   */
  private rebase(): void {
    for (let i = 0; i < this.count; i++) {
      this.restCentre.set(this.position(i), i * 3);
      this.restRotation.set(this.rotation(i), i * 4);
    }
  }

  /**
   * Sets which contact points press at the poses now, and each one's grip: the share of its shear stiffness the matrix
   * takes, 1 while it sticks and, sliding, the friction cap over the shear its spring would pull (the secant of the
   * Coulomb return), so the Newton step's matrix is the force's own slope and not the stiffness of a spring friction no
   * longer lets pull (with it, a sliding corner's step shrank to a seventh each round and the rounds never converged).
   * True when which points press changed; `grips` reports a grip that moved.
   */
  private press(): { changed: boolean; grips: boolean; soft: boolean } {
    let changed = false,
      grips = false,
      soft = false;
    const only = this.only,
      island = this.islandOf.length === this.count ? this.islandOf : undefined;
    this.islandChanged.fill(0);
    this.islandGrips.fill(0);
    this.islandSoft.fill(0);
    for (let k = 0; k < this.springCount; k++) {
      const spring = this.springs[k]!;
      if (spring.fibre) continue;
      if (only && !only[spring.b]) continue;
      // What this spring changed, for its island too.
      const one = this.pressOne(k, spring);
      if (island) {
        const at = island[spring.b]!;
        if (one.changed) this.islandChanged[at] = 1;
        if (one.grips) this.islandGrips[at] = 1;
        if (one.soft) this.islandSoft[at] = 1;
      }
      changed ||= one.changed;
      grips ||= one.grips;
      soft ||= one.soft;
    }
    return { changed, grips, soft };
  }

  /** Spring k's part of `press` (a lawed bond with its fibres, or a contact point): what it changed, through `out`. */
  private pressOne(k: number, spring: ElasticSpring): { changed: boolean; grips: boolean; soft: boolean } {
    let changed = false,
      grips = false,
      soft = false;
    if (spring.law && this.live[k]) {
      // Each fibre past its strength or crushing, and the bond sliding: its secant in the matrix, which set is soft
      // changing as for the contact points. A face whose fibres are all elastic (never past their strength, none
      // crushed, and none past it now) is folded: solved from its fibres' moments, the same sums at a ninth of the work.
      const openings = this.faceOpenings(k);
      let elastic = this.fold && this.foldRatio[k]! >= 0;
      for (let i = 0; i < spring.law.fibres; i++) {
        const j = k + 1 + i;
        if (!this.live[j]) {
          elastic = false;
          continue;
        }
        const fibre = this.fibreState(j, openings[i]!),
          stretch = this.fibreElastic(j),
          now = fibre.share < 1 || this.reach[j]! > stretch ? 1 : 0;
        if (now || this.plastic[2 * j] !== 0 || openings[i]! > stretch) elastic = false;
        if (now) soft = true;
        if (now !== this.pressed[j]) {
          this.pressed[j] = now;
          changed = true;
        }
        if (fibre.share !== this.grip[j]) {
          this.grip[j] = fibre.share;
          grips = true;
        }
      }
      this.folded[k] = elastic ? 1 : 0;
      const share = this.lawShear(k, openings).grip,
        now = share < 1 ? 1 : 0;
      if (now) soft = true;
      if (now !== this.pressed[k]) {
        this.pressed[k] = now;
        changed = true;
      }
      if (share !== this.grip[k]) {
        this.grip[k] = share;
        grips = true;
      }
      return { changed, grips, soft };
    }
    if (!spring.contact) return { changed, grips, soft };
    const g = this.touching[k] ? this.bearing(k) : ([0, 0, 0] as V3),
      now = this.touching[k] && this.presses(k, g) ? 1 : 0;
    if (now !== this.pressed[k]) {
      this.pressed[k] = now;
      changed = true;
    }
    let grip = 1;
    if (now) {
      const st = this.contactStiffness(k),
        trial = hypot(st[0]! * (g[0] - this.slip[2 * k]!), st[1]! * (g[1] - this.slip[2 * k + 1]!), 0),
        most = spring.contact.friction * this.contactPush(k, g);
      if (trial > most) grip = most / trial;
    }
    if (grip !== this.grip[k]) {
      this.grip[k] = grip;
      grips = true;
    }
    return { changed, grips, soft };
  }

  /**
   * Fibre k's widest crack so far, m: its largest opening less its elastic stretch at the pull it then had on its softening
   * (Hillerborg's crack opening w), 0 until it passes its strength.
   */
  fibreCrack(k: number): number {
    const spring = this.springs[k]!,
      { strength, opening: most } = spring.fibre!,
      stiff = spring.stiffness[2],
      elastic = strength / stiff,
      reach = this.reach[k]!;
    if (!(reach > elastic)) return 0;
    const envelope = most > elastic && reach < most ? (strength * (most - reach)) / (most - elastic) : 0;
    return reach - envelope / stiff;
  }

  /** True once fibre k has opened as far as it pulls (w_c, or past its strength for a brittle one). */
  fibreSpent(k: number): boolean {
    const spring = this.springs[k]!;
    return (
      this.reach[k]! >= Math.max(spring.fibre!.opening, this.fibreElastic(k)) && this.reach[k]! > this.fibreElastic(k)
    );
  }

  /** Spring k's point on element a now (world), m: where its face's centre or its fibre is. */
  springAnchor(k: number): V3 {
    const s = this.springs[k]!,
      anchor = this.anchorA.subarray(k * 3, k * 3 + 3);
    if (s.a < 0) return [anchor[0]!, anchor[1]!, anchor[2]!];
    return add(this.position(s.a), rotate(this.rotation(s.a), anchor));
  }

  /**
   * True while contact point k, displaced by g in its frame, presses: in along its normal, and (with `bounds`) still over
   * the face it rests on and no deeper than it may be. A corner swung far past its partner (a timber thrown spinning at
   * a thousand radians a second, two radians a substep) pressed a metre deep between anchors no longer facing each other,
   * and its push threw the element at 660 m/s.
   */
  private presses(k: number, g: readonly number[]): boolean {
    if (!(g[2]! < 0)) return false;
    const bounds = this.springs[k]!.contact?.bounds;
    if (!bounds) return true;
    return g[0]! >= bounds[0] && g[0]! <= bounds[1] && g[1]! >= bounds[2] && g[1]! <= bounds[3] && -g[2]! <= bounds[4];
  }

  /**
   * Each contact point whose two elements spin apart by more than 0.25 rad in a substep of `h` leaves the solve: they are not
   * resting on each other, and a contact point between anchors that turn that far a substep has no face to rest on (a joist
   * struck to 1,000 rad/s against the board it held spun its bonded neighbour up with it, round on round, to 56,000 rad/s).
   * Whatever touches them next is the rigid world's contact, which `ElasticBodies` switches on once all its corners have
   * gone.
   */
  private spinOff(h: number): void {
    for (let k = 0; k < this.springCount; k++) {
      if (!this.touching[k]) continue;
      const s = this.springs[k]!,
        wb = this.spin(s.b),
        relative = s.a >= 0 ? sub(wb, this.spin(s.a)) : wb;
      if (hypot(...relative) * h > 0.25) this.untouch(k);
    }
  }

  /** Fibre k's elastic stretch at its strength, m. */
  private fibreElastic(k: number): number {
    const spring = this.springs[k]!;
    return spring.fibre!.strength / spring.stiffness[2];
  }

  /**
   * Fibre k at the poses now: its opening (m), its pull (N, tension above 0), its share of its stiffness (its secant: 1
   * until its largest opening passes its elastic stretch) and its damage, 0 to 1 (its pull's loss at its largest opening).
   * The largest opening is its `reach` or this opening, whichever is more.
   */
  private fibreState(k: number, given?: number): { opening: number; pull: number; share: number; damage: number } {
    const spring = this.springs[k]!,
      { strength, opening: most } = spring.fibre!,
      stiff = spring.stiffness[2],
      elastic = strength / stiff,
      // Its opening from where its crushing has left it (its plastic shortening, 0 or less).
      opening = (given ?? this.fibreOpening(k)) - this.plastic[2 * k]!,
      reach = Math.max(this.reach[k]!, opening),
      crush = spring.fibre!.crush;
    let damage = 0;
    if (reach > elastic) {
      const envelope = most > elastic && reach < most ? (strength * (most - reach)) / (most - elastic) : 0;
      damage = 1 - envelope / strength;
      if (opening > 0) {
        const share = envelope / (stiff * reach);
        return { opening, pull: share * stiff * opening, share, damage };
      }
    }
    if (opening <= 0 && crush !== undefined && -stiff * opening > crush)
      return { opening, pull: -crush, share: crush / (-stiff * opening), damage };
    if (!(reach > elastic)) return { opening, pull: stiff * opening, share: 1, damage: 0 };
    return { opening, pull: stiff * opening, share: 1, damage };
  }

  /**
   * Lawed bond k's shear and twist at the poses now: its pull along u and v (N) and its twist (N m), each from its slip,
   * held to their shared cap (cohesion times its share left and its fibres' whole share, plus friction times their push,
   * and the twist `twist` times that); `trial` is how far the elastic pull would use the cap (1 at it) and `grip` the share
   * it keeps (1 within it). A joint struck hard enough to spin a joist at 1,000 rad/s lets go within the substep, where an
   * uncapped twist held it and the pair, turning 1.4 rad a substep, ran away.
   */
  private lawShear(
    k: number,
    openings = this.faceOpenings(k),
  ): { fu: number; fv: number; twist: number; grip: number; trial: number } {
    const spring = this.springs[k]!,
      law = spring.law!,
      st = spring.stiffness,
      { translation, turn, frame } = this.displacement(k, false),
      g = [dot(translation, frame[0]!), dot(translation, frame[1]!)];
    let push = 0,
      whole = 0,
      total = 0;
    for (let j = k + 1; j <= k + law.fibres; j++) {
      if (!this.live[j]) continue;
      const fibre = this.fibreState(j, openings[j - k - 1]!),
        weight = this.springs[j]!.stiffness[2];
      push += Math.max(0, -fibre.pull);
      whole += weight * (1 - fibre.damage);
      total += weight;
    }
    let fu = -st[0] * (g[0]! - this.slip[2 * k]!),
      fv = -st[1] * (g[1]! - this.slip[2 * k + 1]!),
      twist = -st[5] * (dot(turn, frame[2]!) - this.plastic[2 * k]!);
    const cap = law.cohesion * this.reach[k]! * (total > 0 ? whole / total : 1) + law.friction * push,
      twistCap = cap * law.twist,
      // Its use of the cap, shear and twist together (1 at the cap); past it both come back to it in proportion.
      trial = Math.sqrt(
        (cap > 0 ? (fu * fu + fv * fv) / (cap * cap) : fu || fv ? Number.POSITIVE_INFINITY : 0) +
          (twistCap > 0 ? (twist * twist) / (twistCap * twistCap) : twist ? Number.POSITIVE_INFINITY : 0),
      );
    let grip = 1;
    if (trial > 1) {
      grip = Number.isFinite(trial) ? 1 / trial : 0;
      fu *= grip;
      fv *= grip;
      twist *= grip;
    }
    return { fu, fv, twist, grip, trial };
  }

  /** True when element `i` has no spring left (no bond and no contact point): it moves as a free body from here on. */
  free(i: number): boolean {
    return this.holding[i] === 0;
  }

  /** Each element's live springs, from `live`. */
  private countHolding(): void {
    this.holding.fill(0);
    for (let k = 0; k < this.springCount; k++) {
      this.acting[k] = this.live[k]! | this.touching[k]!;
      if (!this.acting[k]) continue;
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
    this.springWork++;
    const { translation, turn, frame } = this.displacement(k, false);
    const spring = this.springs[k]!;
    if (spring.contact) {
      // A contact point: its push along the normal in compression only, its shear spring from its slip held to friction
      // times that push, no torque about the point.
      const st = this.contactStiffness(k),
        local = this.bearing(k, [
          dot(translation, frame[0]!),
          dot(translation, frame[1]!),
          dot(translation, frame[2]!),
        ]),
        push = this.contactPush(k, local);
      let fu = -st[0]! * (local[0]! - this.slip[2 * k]!),
        fv = -st[1]! * (local[1]! - this.slip[2 * k + 1]!);
      const shear = hypot(fu, fv, 0),
        most = spring.contact.friction * push;
      if (shear > most) {
        const cut = shear > 0 ? most / shear : 0;
        fu *= cut;
        fv *= cut;
      }
      const components = [fu, fv, push];
      let force: V3 = [0, 0, 0],
        frameTorque: V3 = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        force = add(force, scale(frame[a]!, components[a]!));
        frameTorque = add(frameTorque, scale(cross(frame[a]!, translation), components[a]!));
      }
      return { force, torque: [0, 0, 0], frameTorque };
    }
    if (spring.fibre) {
      // A fibre: its pull along the normal only, at its point.
      const component = -this.fibreState(k).pull;
      return {
        force: scale(frame[2]!, component),
        torque: [0, 0, 0],
        frameTorque: scale(cross(frame[2]!, translation), component),
      };
    }
    if (spring.law) {
      // A lawed bond: its shear and twist held to their cap (its normal and bending are its fibres').
      const { fu, fv, twist } = this.lawShear(k),
        torque = scale(frame[2]!, twist);
      let frameTorque = add(scale(cross(frame[0]!, translation), fu), scale(cross(frame[1]!, translation), fv));
      frameTorque = add(frameTorque, scale(cross(frame[2]!, turn), twist));
      return { force: add(scale(frame[0]!, fu), scale(frame[1]!, fv)), torque, frameTorque };
    }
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
      if (!this.acting[k]) continue;
      const spring = this.springs[k]!;
      if (spring.contact) {
        const g = this.bearing(k),
          st = this.contactStiffness(k),
          push = this.contactPush(k, g);
        if (this.presses(k, g))
          elastic +=
            0.5 *
            ((push * push) / st[2]! +
              st[0]! * (g[0] - this.slip[2 * k]!) ** 2 +
              st[1]! * (g[1] - this.slip[2 * k + 1]!) ** 2);
        continue;
      }
      if (spring.fibre) {
        // Its elastic energy: open, half its pull times its opening (the secant's), what softening took gone for good;
        // pressed, half its push squared over its stiffness, what crushing took gone too.
        const fibre = this.fibreState(k);
        elastic +=
          fibre.opening > 0
            ? 0.5 * fibre.pull * fibre.opening
            : (0.5 * fibre.pull * fibre.pull) / this.springs[k]!.stiffness[2];
        continue;
      }
      if (spring.law) {
        const { fu, fv, twist } = this.lawShear(k),
          st = spring.stiffness;
        elastic +=
          0.5 *
          ((st[0] > 0 ? (fu * fu) / st[0] : 0) +
            (st[1] > 0 ? (fv * fv) / st[1] : 0) +
            (st[5] > 0 ? (twist * twist) / st[5] : 0));
        continue;
      }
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
    this.preparedFor = h;
    for (let k = 0; k < this.springCount; k++) {
      // Only the springs the solve's matrix holds: those that act (the factor's: those it is factored for), a folded face's
      // fibres coming in through their bond.
      if (rest ? !this.factored[k] : !this.acting[k]) continue;
      if (!rest && (this.idle(k) || (this.only && !this.only[this.springs[k]!.b]))) continue;
      this.springWork++;
      const { frame, armA, armB } = this.displacement(k, rest),
        st = this.stiffnessOf(k, rest),
        c = this.dampingOf(k, rest);
      this.armA.set(armA, k * 3);
      this.armB.set(armB, k * 3);
      // A bond's stiffness by the trapezoidal rule (h^2 K / 4); a contact point's force at the substep's end (h^2 K / 2 with
      // the poses' mean move), which loses energy on each impact as a landing must, where the trapezoidal rule's mean of a
      // force switching on and off gave it back with more (a block bounced off its edge faster than it landed).
      const weight = this.springs[k]!.contact ? 0.5 : 0.25;
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) {
          let kt = 0,
            kr = 0,
            ct = 0,
            cr = 0,
            wt = 0,
            wr = 0;
          for (let a = 0; a < 3; a++) {
            const f = frame[a]![i]! * frame[a]![j]!;
            kt += st[a]! * f;
            kr += st[3 + a]! * f;
            ct += c[a]! * f;
            cr += c[3 + a]! * f;
            wt += (h * c[a]! + h * h * st[a]! * weight) * f;
            wr += (h * c[3 + a]! + h * h * st[3 + a]! * weight) * f;
          }
          this.kt[k * 9 + 3 * i + j] = kt;
          this.kr[k * 9 + 3 * i + j] = kr;
          this.ct[k * 9 + 3 * i + j] = ct;
          this.cr[k * 9 + 3 * i + j] = cr;
          this.wt[k * 9 + 3 * i + j] = wt;
          this.wr[k * 9 + 3 * i + j] = wr;
        }
    }
    for (let i = 0; i < this.count; i++) {
      const e = this.elements[i]!,
        q = rest
          ? ([
              this.restRotation[i * 4]!,
              this.restRotation[i * 4 + 1]!,
              this.restRotation[i * 4 + 2]!,
              this.restRotation[i * 4 + 3]!,
            ] as Q)
          : mul(this.rotation(i), conj(e.rotation ?? [0, 0, 0, 1])),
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
    const only = this.only;
    for (let k = 0; k < this.springCount; k++) {
      if (!which[k] || this.idle(k)) continue;
      if (only && !only[this.springs[k]!.b]) continue;
      const s = this.springs[k]!;
      this.springApply(k, s.a, s.b, x, out, this.wt, this.wr);
      // A folded face's fibres: h c + h^2 k / 4 each, its damping c = ratio k.
      if (this.folded[k])
        this.faceApply(k, x, out, this.preparedFor * this.foldRatio[k]! + (this.preparedFor * this.preparedFor) / 4);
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
    this.springWork++;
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
    // Each neighbour once: two elements are joined by a face's bond and its four corners, and a neighbour listed twice
    // was ordered twice, leaving another element out of the order and its diagonal unwritten (a zero pivot, then NaN).
    for (let i = 0; i < n; i++) neighbours[i] = [...new Set(neighbours[i]!)].sort((x, y) => x - y);
    // Reverse Cuthill-McKee from a least-connected element of each part, its neighbours in order of degree.
    const seen = new Uint8Array(n),
      sequence: number[] = [],
      starts: number[] = [];
    while (sequence.length < n) {
      starts.push(sequence.length);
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
    // Each part's ranks, contiguous (the order runs part by part, reversed): its envelope rows reach no other part.
    this.parts = starts.map((s, p) => [n - (starts[p + 1] ?? n), n - s] as [number, number]).reverse();
    this.partOf = new Int32Array(n);
    this.parts.forEach(([from, to], p) => {
      for (let r = from; r < to; r++) this.partOf[sequence[r]!] = p;
    });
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
    const y = this.work[5]!,
      L = this.envelope,
      D = this.diagonal,
      start = this.rowStart,
      first = this.first,
      only = this.only;
    // Part by part: only the parts of the elements in play (each part's rows reach only its own).
    for (const [from, to] of this.parts) {
      if (only && !only[this.order[from]!]) continue;
      for (let r0 = from; r0 < to; r0++) {
        const element = this.order[r0]!;
        for (let d = 0; d < 6; d++) y[6 * r0 + d] = r[element * 6 + d]!;
      }
      for (let i = 6 * from; i < 6 * to; i++) {
        const fi = first[i]!,
          ri = start[i]! - fi;
        let sum = y[i]!;
        for (let k = fi; k < i; k++) sum -= L[ri + k]! * y[k]!;
        y[i] = sum;
      }
      for (let i = 6 * from; i < 6 * to; i++) y[i] = y[i]! / D[i]!;
      for (let i = 6 * to - 1; i >= 6 * from; i--) {
        const fi = first[i]!,
          ri = start[i]! - fi,
          yi = y[i]!;
        for (let k = fi; k < i; k++) y[k] = y[k]! - L[ri + k]! * yi;
      }
      for (let r0 = from; r0 < to; r0++) {
        const element = this.order[r0]!;
        for (let d = 0; d < 6; d++) z[element * 6 + d] = y[6 * r0 + d]!;
      }
    }
  }

  /** out = the springs' generalized force at the poses now: each live spring's force and torque on b, and back on a. */
  private springForces(out: Float64Array, kind: 'all' | 'bond' | 'contact' = 'all'): void {
    out.fill(0);
    for (let k = 0; k < this.springCount; k++) {
      if (!this.acting[k]) continue;
      if (kind !== 'all' && (kind === 'contact') !== !!this.springs[k]!.contact) continue;
      // A folded face's fibres come in once, with its bond.
      if (this.springs[k]!.fibre && this.fibreOf[k]! >= 0 && this.folded[this.fibreOf[k]!]) continue;
      if (this.only && !this.only[this.springs[k]!.b]) continue;
      if (this.folded[k]) this.faceForces(k, out);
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
  private applyWeighted(
    x: Float64Array,
    out: Float64Array,
    h: number,
    damping: number,
    stiffness: number,
    kind: 'all' | 'bond' | 'contact' = 'all',
  ): void {
    const none = new Uint8Array(this.springCount);
    this.apply(x, out, none);
    const wt = new Float64Array(9),
      wr = new Float64Array(9);
    for (let k = 0; k < this.springCount; k++) {
      if (!this.acting[k]) continue;
      if (kind !== 'all' && (kind === 'contact') !== !!this.springs[k]!.contact) continue;
      if (this.idle(k)) continue;
      if (this.only && !this.only[this.springs[k]!.b]) continue;
      if (this.folded[k]) this.faceApply(k, x, out, damping * h * this.foldRatio[k]! + stiffness);
      // Its blocks as `prepare` made them, at the poses now (the substep's start, where every caller has them).
      const s = this.springs[k]!,
        at = k * 9;
      for (let i = 0; i < 9; i++) {
        wt[i] = damping * h * this.ct[at + i]! + stiffness * this.kt[at + i]!;
        wr[i] = damping * h * this.cr[at + i]! + stiffness * this.kr[at + i]!;
      }
      this.springApplyLocal(k, s.a, s.b, x, out, wt, wr);
    }
  }

  /** Solves A x = rhs by conjugate gradients preconditioned by the rest factor, from x as it is; returns its steps. */
  private solve(rhs: Float64Array, x: Float64Array): number {
    const n = this.count,
      N = 6 * n,
      r = this.work[4]!,
      z = new Float64Array(N),
      pdir = new Float64Array(N),
      Ap = new Float64Array(N),
      count = this.islandCount,
      of = this.islandOf,
      outer = this.only,
      norm = new Float64Array(count),
      rz = new Float64Array(count),
      rr = new Float64Array(count),
      pAp = new Float64Array(count),
      next = new Float64Array(count),
      done = new Uint8Array(count),
      active = new Uint8Array(n);
    // Each island its own conjugate gradients, all in one loop: its own step lengths and its own goal (the tolerance on
    // its own right-hand side), its products and preconditioning only while it has not met it. Islands share no spring
    // and no part of the factor, so each is solved exactly as alone.
    this.apply(x, Ap, this.acting);
    for (let e = 0; e < n; e++) {
      if (outer && !outer[e]) continue;
      const i = of[e]!;
      for (let d = 0; d < 6; d++) {
        const at = e * 6 + d;
        r[at] = rhs[at]! - Ap[at]!;
        norm[i]! += rhs[at]! * rhs[at]!;
      }
    }
    const goal = norm.map((v) => this.tolerance * this.tolerance * v);
    this.precondition(r, z);
    for (let e = 0; e < n; e++) {
      if (outer && !outer[e]) continue;
      const i = of[e]!;
      for (let d = 0; d < 6; d++) {
        const at = e * 6 + d;
        pdir[at] = z[at]!;
        rz[i]! += r[at]! * z[at]!;
      }
    }
    let steps = 0;
    for (; steps < this.maxIterations; steps++) {
      rr.fill(0);
      for (let e = 0; e < n; e++) {
        if (outer && !outer[e]) continue;
        const i = of[e]!;
        if (done[i]) continue;
        for (let d = 0; d < 6; d++) rr[i]! += r[e * 6 + d]! * r[e * 6 + d]!;
      }
      let any = false;
      for (let e = 0; e < n; e++) {
        const i = of[e]!;
        if (outer && !outer[e]) {
          active[e] = 0;
          continue;
        }
        if (!done[i] && rr[i]! <= goal[i]!) done[i] = 1;
        active[e] = done[i] ? 0 : 1;
        if (active[e]) any = true;
      }
      if (!any) break;
      this.only = active;
      this.apply(pdir, Ap, this.acting);
      pAp.fill(0);
      for (let e = 0; e < n; e++) {
        if (!active[e]) continue;
        const i = of[e]!;
        for (let d = 0; d < 6; d++) pAp[i]! += pdir[e * 6 + d]! * Ap[e * 6 + d]!;
      }
      for (let e = 0; e < n; e++) {
        if (!active[e]) continue;
        const alpha = rz[of[e]!]! / pAp[of[e]!]!;
        for (let d = 0; d < 6; d++) {
          const at = e * 6 + d;
          x[at] = x[at]! + alpha * pdir[at]!;
          r[at] = r[at]! - alpha * Ap[at]!;
        }
      }
      this.precondition(r, z);
      next.fill(0);
      for (let e = 0; e < n; e++) {
        if (!active[e]) continue;
        const i = of[e]!;
        for (let d = 0; d < 6; d++) next[i]! += r[e * 6 + d]! * z[e * 6 + d]!;
      }
      for (let e = 0; e < n; e++) {
        if (!active[e]) continue;
        const i = of[e]!,
          beta = next[i]! / rz[i]!;
        for (let d = 0; d < 6; d++) pdir[e * 6 + d] = z[e * 6 + d]! + beta * pdir[e * 6 + d]!;
      }
      for (let i = 0; i < count; i++) if (!done[i] && next[i] !== 0) rz[i] = next[i]!;
      this.only = outer;
    }
    this.only = outer;
    return steps;
  }

  /**
   * The substep's islands, from the springs that act or that the factor holds (both from the state): each element's
   * island by union-find over their elements, and which islands touch a contact point.
   */
  private findIslands(): void {
    const n = this.count,
      root = new Int32Array(n);
    for (let i = 0; i < n; i++) root[i] = i;
    const find = (i: number): number => {
      while (root[i] !== i) {
        root[i] = root[root[i]!]!;
        i = root[i]!;
      }
      return i;
    };
    for (let k = 0; k < this.springCount; k++) {
      const s = this.springs[k]!;
      if (s.a < 0 || !(this.acting[k] || this.factored[k])) continue;
      const a = find(s.a),
        b = find(s.b);
      if (a !== b) root[Math.max(a, b)] = Math.min(a, b);
    }
    const index = new Int32Array(n).fill(-1);
    let count = 0;
    this.islandOf = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const top = find(i);
      if (index[top]! < 0) index[top] = count++;
      this.islandOf[i] = index[top]!;
    }
    this.islandCount = count;
    this.islandTouching = new Uint8Array(count);
    for (let k = 0; k < this.springCount; k++)
      if (this.touching[k]) this.islandTouching[this.islandOf[this.springs[k]!.b]!] = 1;
    this.islandChanged = new Uint8Array(count);
    this.islandGrips = new Uint8Array(count);
    this.islandSoft = new Uint8Array(count);
  }

  /**
   * Solves A x = rhs from x as it is; where the factor has gone so stale that the conjugate gradients do not converge in
   * their most steps (many faces failed at once), it is factored again for the springs that hold and the solve runs again
   * from the same start, so a step never goes on with an unconverged answer.
   */
  private solveFresh(rhs: Float64Array, x: Float64Array, h: number): number {
    const start = x.slice();
    let steps = this.solve(rhs, x);
    // Unconverged, whatever went stale (springs failed, contact points landed or lifted, the structure moved): factored
    // again where it stands, for what acts and presses now.
    if (steps < this.maxIterations) return steps;
    this.refactor(h);
    // The factor made every spring's blocks at rest: every island's again, not only those in play.
    const only = this.only;
    this.only = null;
    this.prepare(h, false);
    this.only = only;
    x.set(start);
    steps += this.solve(rhs, x);
    return steps;
  }

  /**
   * Puts element `i` where its own body is (centre of mass, rotation of its principal axes, velocity and spin): for an
   * element with no spring left, so its copy here follows the body it has become.
   */
  setElement(
    i: number,
    centre: readonly [number, number, number],
    rotation: readonly [number, number, number, number],
    velocity: readonly [number, number, number],
    spin: readonly [number, number, number],
  ): void {
    this.state.set([...centre, ...rotation, ...velocity, ...spin], i * EWORDS);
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
    // Which contact points press, from the state as it stands, before anything is factored or solved: the factor holds
    // them, so a restored world, which keeps no such flags, factors alike.
    this.substepLength = h;
    this.spinOff(h);
    this.press();
    if (this.restored) {
      this.restored = false;
      this.factor(h);
    }
    if (this.factoredFor !== h || this.factored.some((f, k) => f !== this.acting[k])) {
      // A spring that broke since leaves the factor a preconditioner of a stiffer structure: refactor only when it has
      // gone stale (more than a quarter of the steps allowed), so a collapse does not refactor every substep.
      if (this.factoredFor !== h || this.iterations > this.maxIterations / 4) this.refactor(h);
    }
    // The same springs, but a factor gone stale all the same (the structure settled under its weight, fibres cracked or
    // softened since): factored again once the steps the substeps since have taken past the first one's (its baseline)
    // add up to the most a solve may take, about what factoring costs. A standing house factored before it settled took 8
    // steps a solve where a fresh factor takes 3.
    if (this.factoredFor === h && this.baseline >= 0 && this.excess > this.maxIterations) this.refactor(h);
    this.findIslands();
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
    this.prepare(h, false);
    // First solve: A v' = M v_p + h f(x) - h^2 K_bond v / 4 - h^2 K_contact v / 2, M v_p = M v + h g_ext.
    this.springForces(f0);
    const Mvp = new Float64Array(N),
      Kc = new Float64Array(N);
    this.applyWeighted(vp, Mvp, h, 0, 0);
    this.applyWeighted(v0, rhs, h, 0, (-h * h) / 4, 'bond');
    this.applyWeighted(v0, Kc, h, 0, (-h * h) / 2, 'contact');
    const Mv0 = new Float64Array(N);
    this.applyWeighted(v0, Mv0, h, 0, 0);
    for (let i = 0; i < N; i++) rhs[i] = rhs[i]! - 2 * Mv0[i]! + Kc[i]! + Mvp[i]! + h * f0[i]!;
    v.set(vp);
    let steps = this.solveFresh(rhs, v, h);
    // Newton on the trapezoidal rule: R = M (v' - v_p) + h C v' - h (f(x) + f(x')) / 2 for the bonds and - h f(x') for the
    // contact points, f(x') at the poses v' gives. The contact points pressing at those poses are the matrix's; where that
    // set changes, the Newton step runs again on it (at most ROUNDS times), so a corner landing in the substep is held by
    // its stiffness in the solve, not kicked by its whole push (which threw a block off its edge). A step that leaves the
    // residual larger than it found it is halved back toward the last point that lowered it (a backtracking line search,
    // Nocedal and Wright 2006, ch. 3 and 11): the contacts' forces are not smooth (a corner lands or lifts, friction caps
    // the shear), and a full step through many landing corners at once overshot and grew without bound (a shattering wall).
    const kept = x.slice(),
      f1 = new Float64Array(N),
      f1Contact = new Float64Array(N),
      f0Bond = new Float64Array(N),
      residual = new Float64Array(N),
      Mv = new Float64Array(N),
      delta = new Float64Array(N),
      accepted = v.slice();
    this.springForces(f0Bond, 'bond');
    this.applyWeighted(vp, Mv, h, 0, 0);
    // Island by island: each its own rounds and line search, an island done once its own step has converged (its set
    // of pressing points unchanged after a round, or nothing in it soft and nothing touching), so a standing wall beside
    // churning rubble takes one Newton step while the rubble takes its rounds.
    const islands = this.islandCount,
      of = this.islandOf,
      best = new Float64Array(islands).fill(Number.POSITIVE_INFINITY),
      reach = new Float64Array(islands).fill(1),
      trial = new Uint8Array(islands),
      going = new Uint8Array(islands).fill(1),
      solving = new Uint8Array(islands),
      size = new Float64Array(islands),
      mask = new Uint8Array(n);
    const inPlay = (which: Uint8Array) => {
      for (let e = 0; e < n; e++) mask[e] = which[of[e]!]!;
      this.only = mask;
    };
    for (let round = 0; round < ROUNDS; round++) {
      if (!going.some((g) => g === 1)) break;
      inPlay(going);
      this.move(h, v0, v, false);
      const { changed, grips } = this.press();
      this.springForces(f1, 'bond');
      this.springForces(f1Contact, 'contact');
      x.set(kept);
      if (changed || grips) this.prepare(h, false);
      this.applyWeighted(v, residual, h, 1, 0);
      size.fill(0);
      for (let e = 0; e < n; e++) {
        if (!mask[e]) continue;
        const i = of[e]!;
        for (let d = 0; d < 6; d++) {
          const at = e * 6 + d;
          rhs[at] = -(residual[at]! - Mv[at]! - (h * (f0Bond[at]! + f1[at]!)) / 2 - h * f1Contact[at]!);
          size[i]! += rhs[at]! * rhs[at]!;
        }
      }
      solving.fill(0);
      for (let i = 0; i < islands; i++) {
        if (!going[i]) continue;
        trial[i] = 0;
        if (!(size[i]! <= best[i]!)) {
          // Worse than its last accepted point: back along the same step, by half.
          reach[i] = reach[i]! / 2;
          trial[i] = 1;
        } else {
          best[i] = size[i]!;
          reach[i] = 1;
          solving[i] = 1;
        }
      }
      for (let e = 0; e < n; e++) {
        if (!mask[e]) continue;
        const i = of[e]!;
        for (let d = 0; d < 6; d++) {
          const at = e * 6 + d;
          if (trial[i]) v[at] = accepted[at]! + reach[i]! * delta[at]!;
          else {
            accepted[at] = v[at]!;
            delta[at] = 0;
          }
        }
      }
      if (!solving.some((g) => g === 1)) continue;
      inPlay(solving);
      steps += this.solveFresh(rhs, delta, h);
      for (let e = 0; e < n; e++) {
        if (!mask[e]) continue;
        for (let d = 0; d < 6; d++) v[e * 6 + d] = v[e * 6 + d]! + delta[e * 6 + d]!;
      }
      for (let i = 0; i < islands; i++) {
        if (!solving[i]) continue;
        if (round > 0 && !this.islandChanged[i]) going[i] = 0;
        else if (!this.islandSoft[i] && !this.islandTouching[i]) going[i] = 0;
      }
    }
    this.only = null;
    // Out of rounds on a halved step not yet weighed: the last point that lowered its residual.
    for (let e = 0; e < n; e++)
      if (going[of[e]!] && trial[of[e]!]) for (let d = 0; d < 6; d++) v[e * 6 + d] = accepted[e * 6 + d]!;
    this.iterations = steps;
    // The first substep after a factor sets what it should take; past it, the extra steps add up.
    if (this.baseline < 0) this.baseline = steps;
    else this.excess += Math.max(0, steps - this.baseline);
    this.totalIterations += steps;
    this.move(h, v0, v, true);
    this.yieldHinges();
    this.slide();
    this.crack();
  }

  /**
   * Each contact point's Coulomb return: pressed, where its shear spring pulls past friction times its push, it slips the
   * excess (the closest point on the friction circle); open, its shear spring rests where it stands.
   */
  private slide(): void {
    for (let k = 0; k < this.springCount; k++) {
      const spring = this.springs[k]!;
      if (spring.law && this.live[k]) {
        // A lawed bond past its cap slips the excess, and its cohesion is gone for good.
        const { trial } = this.lawShear(k);
        if (!(trial > 1)) continue;
        const g = this.contactGap(k),
          { turn, frame } = this.displacement(k, false),
          excess = Number.isFinite(trial) ? 1 - 1 / trial : 1;
        this.slip[2 * k] = this.slip[2 * k]! + excess * (g[0] - this.slip[2 * k]!);
        this.slip[2 * k + 1] = this.slip[2 * k + 1]! + excess * (g[1] - this.slip[2 * k + 1]!);
        this.plastic[2 * k] = this.plastic[2 * k]! + excess * (dot(turn, frame[2]!) - this.plastic[2 * k]!);
        this.reach[k] = 0;
        continue;
      }
      if (!spring.contact || !this.touching[k]) continue;
      const g = this.bearing(k),
        st = this.contactStiffness(k),
        crush = spring.contact.crush;
      // Pushed past its crushing strength, it shortens for good to where it pushes just that.
      if (crush !== undefined && this.presses(k, g) && -st[2]! * g[2] > crush) {
        this.plastic[2 * k] = this.plastic[2 * k]! + g[2] + crush / st[2]!;
        g[2] = -crush / st[2]!;
      }
      if (!this.presses(k, g)) {
        this.slip[2 * k] = g[0];
        this.slip[2 * k + 1] = g[1];
        continue;
      }
      const eu = g[0] - this.slip[2 * k]!,
        ev = g[1] - this.slip[2 * k + 1]!,
        shear = hypot(st[0]! * eu, st[1]! * ev, 0),
        most = -spring.contact.friction * st[2]! * g[2];
      if (!(shear > most)) continue;
      const excess = 1 - most / shear;
      this.slip[2 * k] = this.slip[2 * k]! + excess * eu;
      this.slip[2 * k + 1] = this.slip[2 * k + 1]! + excess * ev;
    }
  }

  /** Each fibre's largest opening, from where the substep leaves it. */
  private crack(): void {
    let openings: Float64Array = new Float64Array(0),
      face = -1;
    for (let k = 0; k < this.springCount; k++) {
      const spring = this.springs[k]!;
      if (!spring.fibre || !this.live[k]) continue;
      // A face's fibres' openings, once for the face.
      const bond = this.fibreOf[k]!;
      if (bond >= 0 && bond !== face) {
        openings = this.faceOpenings(bond);
        face = bond;
      }
      const raw = bond >= 0 ? openings[k - bond - 1]! : this.contactGap(k)[2],
        crush = spring.fibre.crush;
      // Pushed past its crushing strength, it shortens for good to where it pushes just that.
      if (crush !== undefined && -spring.stiffness[2] * (raw - this.plastic[2 * k]!) > crush)
        this.plastic[2 * k] = raw + crush / spring.stiffness[2];
      this.reach[k] = Math.max(this.reach[k]!, raw - this.plastic[2 * k]!);
    }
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
  /**
   * The face's friction coefficient (default 0.6): its shear's Coulomb friction under its law, and its corners' once it is
   * released and its elements rest on each other.
   */
  readonly friction?: number;
  /**
   * The face's tensile strength, Pa (default none: an elastic bond, released only by the caller). With it the face has an
   * interface law in the solve's substeps: its normal stiffness and bending are nine fibres over it (3 by 3, Simpson's
   * weights, so its axial and bending stiffness are exactly E A / L and E I / L, and it rocks about its edges), each pulling
   * up to f_t, then softening linearly over its crack to nothing at `w_c = 2 fractureEnergy / f_t` (and no more past it),
   * closing back by its secant and pushing at its whole stiffness; its shear holds `cohesion` times its uncracked share plus
   * `friction` times its push (Mohr-Coulomb), its twist sharing that cap, then slides with its cohesion gone. Once every fibre has opened past w_c it is
   * released (`holds` false) and rests on its corners. `crack(k)` reads its widest crack.
   */
  readonly tensile?: number;
  /** The face's mode I fracture energy G_f, J/m^2 (default none: brittle, nothing past f_t). */
  readonly fractureEnergy?: number;
  /** The face's cohesion c, Pa (default 1.4 f_t, Lourenco and Rots' brick-mortar joints' ratio). */
  readonly cohesion?: number;
  /**
   * The face's compressive strength f_c over its bearing area, Pa (default none: no limit). Its fibres and its corners each
   * push no more than f_c times their share of the bearing, then shorten for good (crushing, perfectly plastic: no spring
   * back), so a hinge of an arching wall crushes at its edge (McDowell, McKee and Sevin's arching, 1956).
   */
  readonly compressive?: number;
  /**
   * The width of each of the face's two bearing strips along its u side at its v edges, m (default none: the whole face
   * bears): a face-shell bedded hollow block's shells (about 32 mm on a 190 mm block). Its fibres are then on the shells
   * (two Gauss rows on each, three along u), so its axial and bending stiffness and its strength are the shells'.
   */
  readonly shells?: number;
}

/**
 * A face's corner's bounds (see `ElasticSpring.contact`): it rests on the element across the face while its slide keeps
 * it within the face plus a quarter of its shorter side beyond each edge (the ground runs on past the face), and no deeper
 * than that quarter.
 */
function cornerBounds(face: ElasticFace, su: number, sv: number): [number, number, number, number, number] {
  const hu = face.sizeU / 2,
    hv = face.sizeV / 2,
    open = Math.min(face.sizeU, face.sizeV) / 4,
    beyond = face.a < 0 ? Number.POSITIVE_INFINITY : open;
  return [-hu - beyond - su * hu, hu + beyond - su * hu, -hv - beyond - sv * hv, hv + beyond - sv * hv, open];
}

/** A face's fibres' places along u and v (Simpson's 3 points a side) and their weights. */
const FIBRE_PLACES = [-0.5, 0, 0.5] as const;
const FIBRE_WEIGHTS = [1 / 6, 4 / 6, 1 / 6] as const;

/** A face's corners, as signs along its u and v. */
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;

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
  /** Springs evaluated (a force, or a product with the solve's matrix), a folded face's fibres once: the solve's work. */
  readonly evaluations: number;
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
  /** For each face, its first corner's spring and its fibres' count (0 for a face without a law). */
  private readonly corner: Int32Array;
  private readonly fibres: Int32Array;
  /** For each face, -1 when its spring runs from b's body to a's (the face was given with the moving element as a). */
  private readonly sign: Int8Array;
  /** For each moving element, its body; and each element's place among them (-1 for one that does not move). */
  private readonly moving: PhysicsBody[] = [];
  private readonly place: Int32Array;
  private readonly filters: (PhysicsJoint | undefined)[] = [];
  private readonly faceCount: number;
  private faceList: readonly ElasticFace[] = [];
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
    this.corner = new Int32Array(faces.length).fill(-1);
    this.fibres = new Int32Array(faces.length);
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
      const ft = face.tensile;
      if (ft !== undefined) {
        const gf = face.fractureEnergy,
          c = face.cohesion ?? 1.4 * ft;
        if (!(ft > 0 && Number.isFinite(ft)) || !(gf === undefined || (gf >= 0 && Number.isFinite(gf))) || !(c >= 0))
          throw invalidStructure(
            "A face's tensile strength is above 0, and its fracture energy and cohesion 0 or more.",
          );
        if (face.plasticMoment !== undefined)
          throw invalidStructure(
            'A face has a plastic moment (a steel hinge) or a tensile strength (a law), not both.',
          );
        const shells = face.shells,
          area = face.sizeU * face.sizeV,
          opening = gf === undefined ? 0 : (2 * gf) / ft;
        if (shells !== undefined && !(shells > 0 && 2 * shells <= face.sizeV))
          throw invalidStructure("A face's shells are above 0 and together no wider than the face's v side.");
        const fc = face.compressive;
        if (fc !== undefined && !(fc > 0 && Number.isFinite(fc)))
          throw invalidStructure("A face's compressive strength is above 0 and finite.");
        // The fibres' places across v and their shares of the face's area: Simpson's three over the whole face, or two
        // Gauss points (at +-b / 2 sqrt 3) on each shell, each a quarter of the shells' bearing.
        const across: [number, number][] =
            shells === undefined
              ? FIBRE_PLACES.map((x, i) => [x * face.sizeV, FIBRE_WEIGHTS[i]!])
              : [-1, 1].flatMap((side) =>
                  [-1, 1].map((g): [number, number] => [
                    side * (face.sizeV / 2 - shells / 2) + (g * shells) / (2 * Math.sqrt(3)),
                    shells / face.sizeV / 2,
                  ]),
                ),
          bearing = across.reduce((sum, [, w]) => sum + w, 0);
        springs.push({
          a,
          b,
          point: face.point,
          u,
          v,
          normal: n,
          stiffness: [stiffness[0] * bearing, stiffness[1] * bearing, 0, 0, 0, stiffness[5] * bearing],
          dampingRatio: face.damping ?? 0.05,
          law: {
            cohesion: c * area * bearing,
            friction: face.friction ?? 0.6,
            fibres: 3 * across.length,
            twist:
              (Math.min(face.sizeU, face.sizeV) ** 2 *
                (3 * Math.max(face.sizeU, face.sizeV) - Math.min(face.sizeU, face.sizeV))) /
              6 /
              area,
          },
        });
        for (let i = 0; i < 3; i++)
          for (const [place, weight] of across) {
            const share = FIBRE_WEIGHTS[i]! * weight;
            springs.push({
              a,
              b,
              point: add(add([...face.point] as V3, scale(u, FIBRE_PLACES[i]! * face.sizeU)), scale(v, place)),
              u,
              v,
              normal: n,
              stiffness: [0, 0, stiffness[2] * share, 0, 0, 0],
              dampingRatio: face.damping ?? 0.05,
              fibre: {
                strength: ft * area * share,
                opening,
                ...(fc !== undefined ? { crush: fc * area * share } : {}),
              },
            });
          }
        this.fibres[k] = 3 * across.length;
      } else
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
      this.corner[k] = springs.length;
      // Its four corners, contact points from when it fails: a quarter of its bearing's stiffness along and across each,
      // so the elements rest on each other and rock about an edge, the support going to the corners still pressed, each
      // crushing past f_c on a quarter of the bearing.
      const bearing = face.shells !== undefined ? (2 * face.shells) / face.sizeV : 1,
        crush = face.compressive !== undefined ? (face.compressive * face.sizeU * face.sizeV * bearing) / 4 : undefined,
        corner: [number, number, number, number, number, number] = [
          (stiffness[0] * bearing) / 4,
          (stiffness[1] * bearing) / 4,
          (stiffness[2] * bearing) / 4,
          0,
          0,
          0,
        ];
      for (const [su, sv] of CORNERS)
        springs.push({
          a,
          b,
          point: add(add([...face.point] as V3, scale(u, (su * face.sizeU) / 2)), scale(v, (sv * face.sizeV) / 2)),
          u,
          v,
          normal: n,
          stiffness: corner,
          // Damped (by the structure) at twice critical along the normal for its reduced mass: a landing corner stays
          // down, as a block rocking on its edge lands on the next without a bounce (Housner 1963), and across it at the
          // face's ratio.
          dampingRatio: face.damping ?? 0.05,
          contact: {
            friction: face.friction ?? 0.6,
            bounds: cornerBounds(face, su, sv),
            ...(crush !== undefined ? { crush } : {}),
            mass:
              a >= 0
                ? (elements[b]!.mass * elements[a]!.mass) / (elements[b]!.mass + elements[a]!.mass)
                : elements[b]!.mass,
          },
        });
    });
    this.faceList = faces;
    this.structure = new ElasticStructure(elements, springs, { ...options, gravity: [0, 0, 0] });
  }

  /** Steps the springs over `dt` after the rigid world's step of it, and puts the bodies where they leave them. */
  step(dt: number): void {
    const s = this.structure;
    this.steps++;
    for (let i = 0; i < this.moving.length; i++) {
      const body = this.moving[i]!;
      if (s.free(i)) {
        // An element with no face left is the rigid world's: its copy here follows its body and carries no load, so it
        // neither runs away inside the solve (a load left on it accelerated it without end, 7.65 km/s in 4 s, and its size
        // loosened the solve's tolerance for every element still held) nor weighs on the rest.
        s.setLoad(i, [0, 0, 0], [0, 0, 0]);
        s.setElement(
          i,
          body.worldCenterOfMass,
          mul(body.rotation, body.inertiaFrame),
          body.linearVelocity,
          body.angularVelocity,
        );
        continue;
      }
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
        spun = rotate(q, [inertia[0] * local[0], inertia[1] * local[1], inertia[2] * local[2]]);
      s.setLoad(i, scale(sub(v, v0), body.mass / dt), scale(spun, 1 / dt));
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
    // A lawed face cracked through (every fibre open past w_c) holds nothing in tension: it rests on its corners.
    for (let k = 0; k < this.faceList.length; k++) {
      const spring = this.spring[k]!;
      if (this.fibres[k]! > 0 && s.live[spring] && this.crackedThrough(k)) this.release(k);
    }
    this.part();
  }

  /** True when each of face k's fibres has opened as far as it pulls. */
  private crackedThrough(k: number): boolean {
    const spring = this.spring[k]!;
    for (let j = spring + 1; j <= spring + this.fibres[k]!; j++) if (!this.structure.fibreSpent(j)) return false;
    return true;
  }

  /**
   * Each failed face's corners whose elements have parted (opened by a quarter of the face's shorter side, or slid half its
   * longer side along it) leave the solve; once all four have, the rigid world's contact between the two elements is
   * switched on, and an element left with no bond and no corner is the rigid world's alone.
   */
  private part(): void {
    const s = this.structure;
    for (let k = 0; k < this.faceList.length; k++) {
      const spring = this.spring[k]!;
      if (spring < 0 || s.live[spring]) continue;
      const face = this.faceList[k]!,
        open = Math.min(face.sizeU, face.sizeV) / 4;
      let any = false;
      for (let c = 0; c < 4; c++) {
        const corner = this.corner[k]! + c;
        if (!s.touching[corner]) continue;
        // The corner's place on the face (its offset and how far it has slid): past the edge of the element under it by as
        // much as it may open, it rests on nothing (the ground runs on past the face's footprint).
        const g = s.contactGap(corner),
          [su, sv] = CORNERS[c]!,
          u = (su * face.sizeU) / 2 + g[0],
          v = (sv * face.sizeV) / 2 + g[1],
          beyond = face.a < 0 ? Number.POSITIVE_INFINITY : open;
        if (g[2] > open || Math.abs(u) > face.sizeU / 2 + beyond || Math.abs(v) > face.sizeV / 2 + beyond)
          s.untouch(corner);
        else any = true;
      }
      const filter = this.filters[k];
      if (!any && filter?.valid && !filter.contactsEnabled) filter.contactsEnabled = true;
    }
  }

  /** Face k's force and torque (world, on b, about the face's centre), N and N m; zero for a released face. */
  load(k: number): { force: V3; torque: V3 } {
    const spring = this.spring[k]!;
    if (spring < 0 || !this.structure.live[spring]) return { force: [0, 0, 0], torque: [0, 0, 0] };
    const s = this.structure;
    let { force, torque } = s.springLoad(spring);
    // A lawed face's normal force and bending are its fibres': their pulls, and their moments about its centre.
    if (this.fibres[k]! > 0) {
      const centre = s.springAnchor(spring);
      for (let j = spring + 1; j <= spring + this.fibres[k]!; j++) {
        const fibre = s.springLoad(j).force;
        force = add(force, fibre);
        torque = add(torque, cross(sub(s.springAnchor(j), centre), fibre));
      }
    }
    const sign = this.sign[k]!;
    return { force: scale(force, sign), torque: scale(torque, sign) };
  }

  /**
   * Face k's widest crack so far, m: the largest crack opening of its fibres (each's opening past its elastic stretch at
   * the tensile strength, as Hillerborg's crack w beside its band's strain), 0 for a face without a law or never pulled
   * past its strength. Whatever the elements' size, the crack band's w: it goes to w_c as the face lets go.
   */
  crack(k: number): number {
    const spring = this.spring[k]!;
    let widest = 0;
    for (let j = spring + 1; spring >= 0 && j <= spring + this.fibres[k]!; j++)
      widest = Math.max(widest, this.structure.fibreCrack(j));
    return widest;
  }

  /** Lets face k go for good: its spring leaves the solve and its elements meet by contact. */
  release(k: number): void {
    const spring = this.spring[k]!;
    if (spring >= 0 && this.structure.live[spring]) {
      // The bond gives way to its four corners as contact points: the two elements go on resting on each other in the
      // solve, pressing and rocking and sliding under friction, but no longer pulling. The rigid world's contact between
      // them, a step at a time and blind to the springs, held up one element's weight under a cracked joint while the
      // spring-held wall above sank through the course below at g (1 - 1/8) and through the ground; and the springs' own
      // force put on the bodies for the rigid step, so its contacts saw the whole load, fed a ringing wall's spring forces
      // (far past any contact's) through those contacts back in as load, and a shattering wall gained energy.
      const s = this.structure;
      for (let j = spring; j <= spring + this.fibres[k]!; j++) s.breakSpring(j);
      for (let c = 0; c < 4; c++) s.touch(this.corner[k]! + c);
      return;
    }
    // A face already released rests on its corners until they part (`part`); only a face with no spring (between two
    // elements that do not move) hands its contact to the rigid world here.
    if (spring >= 0) return;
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
      evaluations: this.structure.springWork,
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

  /**
   * The springs' state, beside the world's snapshot: give it back with {@link ElasticBodies.restoreState}.
   */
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
