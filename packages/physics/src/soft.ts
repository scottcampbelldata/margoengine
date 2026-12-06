/// <reference lib="esnext.disposable" preserve="true" />
// Soft bodies: ropes, cloth and particle meshes on their own small Rust kernel (compliant distance constraints, Macklin,
// Mueller and Chentanez, "XPBD", 2016; many small steps, Macklin et al., 2019), coupled both ways with the rigid world.
import { softError } from './soft-error.js';
import { standardDensity } from '@margoengine/math/atmosphere';
import { MargoError } from '@margoengine/math/errors';
import type { FlowField, FlowSample } from '@margoengine/math/fields';
import { atan2 } from '@margoengine/math/pinned';
import { LoadOnce } from '../../shared/load-once.js';
import type { PhysicsBody } from './body.js';
import type { PhysicsCollider } from './collider.js';
import type { NativePhasePool } from './native-phase-pool.js';
import type { ColliderSettings } from './shapes.js';
import { checkVec, multiplyQuat, type Quat, type Vec3 } from './math.js';
import type { Physics, PhysicsAttachment } from './physics.js';
import { planPlaneCut, type SlicePlan, TETRA_EDGES } from './soft-plane-cut.js';
import { makeCutPieces } from './soft-plane-pieces.js';
import { gustAt, type SoftCue, type SoftGust, type SoftPull, targetPull } from './soft-direct.js';
import { type SoftVent, type SoftVentOptions, ventStep, ventThrust } from './soft-vent.js';
import {
  bindSkin,
  boundaryTriangles,
  boundsOf,
  closedSurface,
  cellCavities,
  membraneRest,
  meshVolume,
  MIN_TET_DETERMINANT,
  reaches,
  type Skin,
  tetDeterminant,
  weldMesh,
} from './soft-volume.js';
import { adaptiveTear } from './soft-adaptive-tear.js';
import { radialGrading, stuffMesh } from './soft-stuffing.js';
import { crossesBlade, type SoftDestination, type SoftSplit, splitBody } from './soft-split.js';
import {
  bindTensileSeam,
  type BoundTensileSeam,
  openTensileSeam,
  type SoftTensileSeam,
  UNREPRESENTABLE_CELL,
} from './soft-tensile-seam.js';
import { planNucleatedCut, planTriangleCut } from './soft-triangle-cut.js';

export type { SoftDestination, SoftSplit } from './soft-split.js';
export type { SoftTensileSeam } from './soft-tensile-seam.js';

interface SoftExports extends WebAssembly.Exports {
  soft_fem_tensile_nucleation(first: number, count: number, threshold: number): number;
  soft_fem_coplanar_fracture(
    first: number,
    count: number,
    firstParticle: number,
    particles: number,
    threshold: number,
    opening: number,
    sliding: number,
    tearing: number,
  ): number;
  soft_fem_fracture_axis(): number;
  soft_fem_fracture_edge(): number;
  soft_fem_fracture_face(): number;
  memory: WebAssembly.Memory;
  soft_reserve(particles: number, edges: number, bodies: number, colliders: number): void;
  soft_column(id: number): number;
  soft_step(dt: number, substeps: number, iterations: number, gx: number, gy: number, gz: number): void;
  soft_begin(dt: number): void;
  soft_pre(h: number, iterations: number, gx: number, gy: number, gz: number): void;
  soft_pre_head(h: number, iterations: number, gx: number, gy: number, gz: number): number;
  soft_pass_head(h: number, pass: number, iterations: number): void;
  soft_pass_tail(h: number): void;
  soft_pre_tail(h: number): void;
  soft_threads(parts: number): number;
  soft_thread_phase(job: number, stage: number, part: number, parts: number): number;
  soft_sweep_work(): number;
  soft_apply(h: number, tau: number): void;
  soft_post(h: number): void;
  soft_finish(): void;
  soft_cloth_reserve(triangles: number, contacts: number): number;
  soft_cloth_enable(triangles: number, thickness: number, friction: number): void;
  soft_attach_reserve(attachments: number): void;
  soft_tether_reserve(tethers: number): void;
  soft_bend_reserve(bends: number): void;
  soft_bend_set(s: number, ...words: BendWords): void;
  soft_bend_energy(): number;
  soft_skin_reserve(skins: number): void;
  soft_face_reserve(faces: number): void;
  soft_volume_reserve(triangles: number): void;
  soft_volume(body: number): number;
  soft_torn(): number;
  soft_hash(): number;
  soft_fem_reserve(tets: number, clusters: number, members: number): void;
  soft_fem_fiber(first: number, count: number, x: number, y: number, z: number, modulus: number): void;
  soft_fem_fiber_rows(): number;
  soft_fem_rubber(cell: number, locking: number, transverse: number, spread: number): void;
  soft_fem_rubber_rows(): number;
  soft_fem_prony(cell: number, term: number, strength: number, time: number): void;
  soft_fem_prony_rows(): number;
  soft_fem_orthotropy(first: number, count: number, ...words: number[]): void;
  soft_fem_orthotropy_rows(): number;
  soft_fem_orthotropic_failure(first: number, count: number, ...strengths: number[]): void;
  soft_fem_orthotropic_failure_rows(): number;
  soft_fem_crack_band(first: number, count: number, ...lengths: number[]): void;
  soft_fem_crack_band_rows(): number;
  soft_fem_column(id: number): number;
  soft_tet_set(
    t: number,
    a: number,
    b: number,
    c: number,
    d: number,
    mu: number,
    lambda: number,
    model: number,
  ): number;
  soft_cluster_set(c: number, start: number, count: number, omega: number): void;
  soft_fem_damping(damping: number): void;
  soft_fem_torn(): number;
  soft_fem_trim(tets: number, clusters: number, members: number): void;
  soft_fem_reserve_elements(edges: number, bodies: number): void;
  soft_fem_step_begin(): void;
  soft_fem_proxies(h: number): void;
  soft_fem_implicit_settings(tolerance: number, iterations: number, dense: number): void;
  soft_fem_reserve_particles(particles: number): void;
}

/** The kinds of structural edge a woven sheet has; 0 is any other, with the material's edge softness. */
const THREAD_WARP = 1;
const THREAD_WEFT = 2;
const THREAD_SHEAR = 3;
const PINNED = 1;
const TARGETED = 2;
const TORN = 1;
/** An edge that resists stretch and not squeeze. */
const TENSION = 2;
/** An edge of a sheet (a woven sheet's warp or weft, a triangle mesh's edge): rigid, the kernel holds it exactly, loops and all. */
const SHEET = 4;
/** An edge whose `omega` is a spring stiffness in N/m (a fabric's shear), not a natural frequency. */
const STIFFNESS = 8;
/** An edge of a sheet on the vertex-block solver (cloth_block.rs). */
const BLOCK = 16;
/** A bend edge left out: the body bends by its measured bending elements (bend.rs) instead. */
const OFF = 32;
/** A bending element on the vertex-block solver (bend.rs). */
const BEND_BLOCK = 1;
/** No far corner across a triangle's side (a free edge), for a bending element (bend.rs). */
const NO_BEND = 0xffffffff;
/**
 * A bending element's words for `soft_bend_set` (bend.rs): its corners, the far corner across each side, the rest lengths
 * of its sides and of each far corner to its side's ends, the warp side, the rigidity along and across the warp, its flags.
 */
type BendWords = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
/** A bending rigidity of 1 gf cm^2/cm, KES-FB2's unit of B (a moment times a length per width), in N m: 9.80665e-3 N x 1e-4 m^2 / 0.01 m. */
const GF_CM2_PER_CM = (9.80665e-3 * 1e-4) / 0.01;
/** A shear rigidity of 1 gf/(cm deg), Kawabata's unit, in N/m per radian: 9.80665e-3 N / 0.01 m x 180 / pi. */
const GF_PER_CM_DEGREE = ((9.80665e-3 / 0.01) * 180) / Math.PI;
/** The shear angle KES-F reads the shear hysteresis 2HG at: 0.5 degrees, in degrees. */
const HYSTERESIS_ANGLE = 0.5;
/** A tensile stiffness of 1 gf/cm per unit strain, KES-F's unit of force per width, in N/m. */
const GF_PER_CM = 9.80665e-3 / 0.01;
/**
 * The normal-force coefficient of a flat plate square to the air: 1.17 for a square plate (Hoerner, *Fluid-Dynamic Drag*, 1965,
 * chapter 3), the value `WindForce` and `SailForce` take for a surface the air meets square.
 */
const PLATE_DRAG = 1.17;
/**
 * The pressure coefficient of a closed body's face moving square into the air, taken on its windward faces only: a cube's
 * drag face-on, 1.05 (Hoerner, *Fluid-Dynamic Drag*, 1965, chapter 3). Summed over a sphere's windward half it gives a
 * drag coefficient of 0.525, against the 0.47 measured below the drag crisis (Achenbach 1972).
 */
const CLOSED_DRAG = 1.05;
/** A circular cylinder's drag across the flow below the drag crisis (Hoerner, Fluid-Dynamic Drag, 1965), for Morison's drag. */
const MORISON_DRAG = 1.2;
/** A circular cylinder's added-mass coefficient across the flow (potential flow), for Morison's inertia. */
const MORISON_ADDED = 1;
const INTEGER_COLUMNS = new Set([
  'pflags',
  'pbody',
  'ea',
  'eb',
  'eflags',
  'c_kind',
  'b_on',
  'b_first',
  'b_count',
  'kc',
  'at_p',
  'at_row',
  'bsleep',
  'vtri',
  'vb_on',
  'vb_first',
  'vb_count',
  'fc_a',
  'fc_b',
  'fc_c',
  'fc_row',
  'tt_p',
  'tt_a',
  'sk_p',
]);
const TORN_CELL = 1;
const INTEGER_CELL_COLUMNS = new Set([
  'p0',
  'p1',
  'p2',
  'p3',
  'model',
  'flags',
  'cstart',
  'ccount',
  'member',
  'cbody',
  'nb0',
  'nb1',
  'nb2',
  'nb3',
  'e_flow',
  'bd_tear_max',
  'bd_min_piece',
  'cproxy',
]);
const NO_NEIGHBOUR = 0xffffffff;
const CELL_MODEL = { 'neo-hookean': 0, corotated: 1, volume: 2 } as const;
const INTERIOR_CELL = 2;
const IMPLICIT_CELL = 4;
const VERTEX_BLOCK_CELL = 8;
const PROJECTIVE_CELL = 16;
const SOLVER_MODES: readonly SoftSolver[] = ['constraints', 'fem', 'vertex-block', 'projective'];
const SOLVER_CODE = { constraints: 0, fem: 1, 'vertex-block': 2, projective: 3 } as const;
// pflags is already part of the snapshot. Only the first particle of a body owns its mode bits.
const SOLVER_MODE_SHIFT = 2;
const SOLVER_MODE_MASK = 3 << SOLVER_MODE_SHIFT;

function checkedSolver(solver: SoftSolver): SoftSolver {
  if (typeof SOLVER_CODE[solver] !== 'number')
    throw softError("Use 'constraints', 'fem', 'vertex-block' or 'projective' for a soft solver.");
  return solver;
}

function cellSolverFlag(solver: SoftSolver, model: number): number {
  if (solver === 'vertex-block') return VERTEX_BLOCK_CELL;
  if (solver === 'projective') return PROJECTIVE_CELL;
  return solver === 'fem' && model !== CELL_MODEL.volume ? IMPLICIT_CELL : 0;
}

function checkSolverModel(solver: SoftSolver, model: number): void {
  if (solver === 'vertex-block' && model !== CELL_MODEL['neo-hookean'])
    throw softError('Vertex-block cells use neo-hookean elasticity. Choose the neo-hookean CellMaterial model.');
  if (solver === 'projective' && model !== CELL_MODEL.corotated)
    throw softError('Projective cells use corotated elasticity. Choose the corotated CellMaterial model.');
}

let columnNames: readonly string[] = [];
let cellColumnNames: readonly string[] = [];
// The blueprint (the deflated kernel) is a chunk of its own: an app that imports this entry but never attaches soft bodies
// does not download it.
const compiled = new LoadOnce<WebAssembly.Module>(async () => {
  const blueprint = await import('./soft-wasm.js');
  columnNames = blueprint.softColumns;
  cellColumnNames = blueprint.femColumns;
  const bytes = Uint8Array.from(atob(blueprint.wasmBase64), (c) => c.charCodeAt(0));
  return WebAssembly.compile(
    await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer(),
  );
});

/** The kernel built for a shared memory, loaded only by a soft world with `threads` above 1: a chunk of its own. */
const compiledShared = new LoadOnce<{ module: WebAssembly.Module; initial: number; maximum: number }>(async () => {
  const blueprint = await import('./soft-threads-wasm.js');
  columnNames = blueprint.softColumns;
  cellColumnNames = blueprint.femColumns;
  const bytes = Uint8Array.from(atob(blueprint.wasmBase64), (c) => c.charCodeAt(0));
  const module = await WebAssembly.compile(
    await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer(),
  );
  return { module, initial: blueprint.initialPages, maximum: blueprint.maximumPages };
});

/** The kernel's `soft_threads` region: bytes of control words, then of job words, then a stack a worker. */
const THREAD_WORDS = 64;
const THREAD_STACK = 65536;
/** The most threads a soft world's sweep is split over (`SWEEP_PARTS` in soft-kernel/src/world.rs). */
const MAX_SOFT_THREADS = 8;

/** A spring's stiffness as a frequency and a damping ratio; a natural frequency of 0 makes the constraint rigid. */
export interface SoftSoftness {
  /** Hertz: how fast the constraint's own motion rings. 0 holds it rigid (default for edges). */
  naturalFrequency: number;
  /** 1 settles without overshoot; below 1 rings, above 1 creeps. */
  dampingRatio: number;
}

/**
 * A woven fabric's shear as Kawabata's KES-F shear tester (KES-FB1) measures it: the force per centimetre of width it takes
 * to shear the cloth by an angle (Kawabata, "The Standardization and Analysis of Hand Evaluation", 1980). Real fabric is
 * nearly inextensible along its threads and shears easily across them, three orders of magnitude more easily, which is how a
 * cloth drapes (Goldenthal et al. 2007).
 */
export interface FabricShear {
  /** Shear rigidity G, gf/(cm deg): the slope of the shear force per centimetre of width over the shear angle. */
  readonly rigidity: number;
  /** Shear hysteresis 2HG, gf/cm: the width of the force loop at a shear angle of 0.5 degrees, the energy a shear cycle loses. */
  readonly hysteresis: number;
}

/**
 * A woven fabric's stretch along one direction as KES-F's tensile tester (KES-FB1) measures it: the fabric pulled to 500 gf/cm
 * of width, the strain it reaches there and the energy it took (Kawabata 1980).
 */
export interface FabricTension {
  /** EMT, percent: the strain at 500 gf/cm. */
  readonly strain: number;
  /** WT, gf cm/cm^2: the tensile energy per area to that strain. */
  readonly energy: number;
  /** RT, percent: the share of that energy the fabric gives back as it is let go (its tensile resilience). */
  readonly resilience: number;
}

/** A woven fabric's stretch along its warp and its weft. */
export interface FabricTensile {
  readonly warp: FabricTension;
  readonly weft: FabricTension;
}

/**
 * The tensile stiffness of a fabric along one direction, N/m (force per width per unit strain): the linear spring that stores
 * the energy the fabric was measured to take up to its strain at 500 gf/cm, 2 WT / EMT^2. Real fabric stiffens as it is pulled
 * (its linearity LT is under 1: slack crimp straightens first), so this one spring is the fabric's average over 0 to EMT and
 * holds over that range, up to 500 gf/cm (490 N/m): softer than the fabric at its highest loads and stiffer at its lightest. A
 * thread of a cloth's grid, of rest length l carrying a width s of the cloth (half the way to the thread on each side, so half
 * a cell at the cloth's edge), is a spring of this times s / l, so the cloth stretches alike at any resolution and width.
 */
export function fabricTensileStiffness(tension: FabricTension): number {
  const strain = tension.strain / 100;
  return ((2 * tension.energy) / (strain * strain)) * GF_PER_CM;
}

/**
 * The damping ratio of a fabric's threads: the viscous damping that loses what the measured tensile cycle loses (Jacobsen,
 * "Steady forced vibration as influenced by damping", Transactions of the ASME 52, 1930: zeta = dE / (4 pi E)). Pulled to its
 * strain at 500 gf/cm the fabric takes WT and gives back RT of it, so a cycle to that strain loses (1 - RT) WT against WT
 * stored: zeta = (1 - RT) / (4 pi). The loss is friction between the yarns, about the same at any strain, so a smaller
 * stretch is damped more than this and a larger one less.
 */
export function fabricTensileDamping(tension: FabricTension): number {
  return (1 - tension.resilience / 100) / (4 * Math.PI);
}

/**
 * A woven fabric's bending as KES-F's pure bending tester (KES-FB2) measures it: the slope B of the bending moment per width
 * against the curvature, gf cm^2/cm, for a strip bent along its warp and one bent along its weft (Kawabata 1980). Warp B is
 * the rigidity against a curvature along the warp, which a fold line along the weft makes.
 */
export interface FabricBending {
  /** B along the warp, gf cm^2/cm. */
  readonly warp: number;
  /** B along the weft, gf cm^2/cm. */
  readonly weft: number;
}

/** A fabric's bending rigidity along one direction in N m (moment per width per curvature): KES-FB2's B times 9.80665e-5. */
export function fabricBendingRigidity(b: number): number {
  return b * GF_CM2_PER_CM;
}

/** A woven fabric: its measured shear, stretch and bending and its areal density, with where the numbers come from. */
export interface Fabric {
  readonly name: string;
  readonly shear: FabricShear;
  readonly tensile: FabricTensile;
  /** Its measured bending (KES-FB2), for {@link SoftBodyMaterial.bending}. */
  readonly bending: FabricBending;
  /** Mass per area, kg/m^2. */
  readonly arealDensity: number;
  /** The measurement the numbers come from. */
  readonly source: string;
}

/**
 * The spring a fabric's shear rigidity puts on each diagonal of a cloth's cells, N/m. A cell of sides a and b sheared by a
 * small angle stores G a b gamma^2 / 2 (G in N/m per radian); each diagonal of length L stretches by a b gamma / L, so its two
 * diagonals hold that energy with springs of G L^2 / (2 a b) each: G itself for a square cell, whatever its size, so the
 * cloth shears alike at any resolution.
 */
export function fabricShearStiffness(shear: FabricShear): number {
  return shear.rigidity * GF_PER_CM_DEGREE;
}

/**
 * The damping ratio of a fabric's shear: the viscous damping that loses what the measured hysteresis loses at the angle it is
 * measured at (Jacobsen, "Steady forced vibration as influenced by damping", Transactions of the ASME 52, 1930: zeta =
 * dE / (4 pi E)). A loop of width 2HG over +-0.5 degrees loses 2HG x 2 x 0.5 deg a cycle against G (0.5 deg)^2 / 2 stored, so
 * zeta = 2HG / (pi G 0.5 deg). The hysteresis of a fabric is friction between its threads, the same width at any angle, so a
 * larger shear is damped less than this and a smaller one more.
 */
export function fabricShearDamping(shear: FabricShear): number {
  return shear.hysteresis / (Math.PI * shear.rigidity * HYSTERESIS_ANGLE);
}

/** Luible's thesis, the source of every preset but where said otherwise. */
const LUIBLE =
  'Luible, "Study of mechanical properties in the simulation of 3D garments", doctoral thesis, Universite de Geneve, 2008 (doi:10.13097/archive-ouverte/unige:688), Annex B and Annex C';

/**
 * Woven fabrics as measured, for {@link SoftBodyDesc.setFabric} and {@link SoftBodyMaterial.fabric}: each the mean of the
 * warp and weft values of one fabric of the one published set that measured them all on one instrument (Luible 2008, 42
 * fabrics on the KES-F). Presets are representative, not exact: the same named fabric measured elsewhere differs by up to ten
 * times (a cotton broadcloth's G is 3.5 gf/(cm deg) in Seo and Tamura 2017 against 0.34 here; a wool gabardine's 2.8 against
 * 0.57; JIS silk habutae 0.11 to 0.51 in Miura et al. 2010 and Nakajima and Miura 2013), with weave, finish and humidity.
 */
export const FABRICS = Object.freeze({
  /** Shirt cotton, 100 percent cotton, 120 g/m^2 (sample 2): G 0.367 / 0.321, 2HG 0.258 / 0.196; EMT 5.874 / 5.608 %, WT 9.23 / 9.03, RT 52.03 / 48.48 %; B 0.057 / 0.033. The default cloth. */
  cottonShirting: Object.freeze({
    name: 'cotton shirting',
    shear: Object.freeze({ rigidity: (0.367 + 0.321) / 2, hysteresis: (0.258 + 0.196) / 2 }),
    tensile: Object.freeze({
      warp: Object.freeze({ strain: 5.874, energy: 9.23, resilience: 52.03 }),
      weft: Object.freeze({ strain: 5.608, energy: 9.03, resilience: 48.48 }),
    }),
    bending: Object.freeze({ warp: 0.057, weft: 0.033 }),
    arealDensity: 0.12,
    source: `${LUIBLE}, sample 2`,
  }),
  /** Wool gabardine, 100 percent wool twill, 175 g/m^2 (sample 5): G 0.588 / 0.545, 2HG 0.197 / 0.129; EMT 4.614 / 5.741 %, WT 8.53 / 10.43, RT 70.68 / 67.16 %; B 0.073 / 0.063. */
  woolGabardine: Object.freeze({
    name: 'wool gabardine',
    shear: Object.freeze({ rigidity: (0.588 + 0.545) / 2, hysteresis: (0.197 + 0.129) / 2 }),
    tensile: Object.freeze({
      warp: Object.freeze({ strain: 4.614, energy: 8.53, resilience: 70.68 }),
      weft: Object.freeze({ strain: 5.741, energy: 10.43, resilience: 67.16 }),
    }),
    bending: Object.freeze({ warp: 0.073, weft: 0.063 }),
    arealDensity: 0.175,
    source: `${LUIBLE}, sample 5`,
  }),
  /**
   * Silk, bourette (natural silk) plain weave, 150 g/m^2 (sample 8): G 0.733 / 0.597, 2HG 0.647 / 0.654; EMT 3.372 / 6.913 %, WT 5.78 / 10.38, RT 54.55 / 48.67 %; B 0.040 / 0.040. The thesis's light
   * 15 g/m^2 silk (sample 7) reads a negative hysteresis, under what the instrument resolves, so it is not used.
   */
  silk: Object.freeze({
    name: 'silk',
    shear: Object.freeze({ rigidity: (0.733 + 0.597) / 2, hysteresis: (0.647 + 0.654) / 2 }),
    tensile: Object.freeze({
      warp: Object.freeze({ strain: 3.372, energy: 5.78, resilience: 54.55 }),
      weft: Object.freeze({ strain: 6.913, energy: 10.38, resilience: 48.67 }),
    }),
    bending: Object.freeze({ warp: 0.04, weft: 0.04 }),
    arealDensity: 0.15,
    source: `${LUIBLE}, sample 8`,
  }),
  /**
   * Canvas. No published KES-F measurement of a cotton duck canvas was found; this is the nearest measured fabric, a jute
   * plain weave of 300 g/m^2 (sample 10): G 2.516 / 2.203, 2HG 2.995 / 2.584; EMT 1.439 / 0.963 %, WT 2.63 / 2.88, RT 61.10 / 60.30 %; B 2.725 / 6.479.
   */
  canvas: Object.freeze({
    name: 'canvas (from a measured jute plain weave)',
    shear: Object.freeze({ rigidity: (2.516 + 2.203) / 2, hysteresis: (2.995 + 2.584) / 2 }),
    tensile: Object.freeze({
      warp: Object.freeze({ strain: 1.439, energy: 2.63, resilience: 61.1 }),
      weft: Object.freeze({ strain: 0.963, energy: 2.88, resilience: 60.3 }),
    }),
    bending: Object.freeze({ warp: 2.725, weft: 6.479 }),
    arealDensity: 0.3,
    source: `${LUIBLE}, sample 10 (jute plain weave; no canvas measurement was found)`,
  }),
  /**
   * Sailcloth. No published KES-F measurement of a woven polyester sailcloth was found; this is the nearest measured fabric, a
   * woven polyester plain weave for outdoor wear of 90 g/m^2 (sample 29): G 2.315 / 2.328, 2HG 1.832 / 1.270; EMT 1.977 / 1.882 %, WT 3.88 / 4.075, RT 59.99 / 63.83 %; B 0.027 / 0.046. A real sail is
   * heavier and resin-finished, so stiffer in shear; give it its own measured values where you have them.
   */
  sailcloth: Object.freeze({
    name: 'sailcloth (from a measured polyester plain weave)',
    shear: Object.freeze({ rigidity: (2.315 + 2.328) / 2, hysteresis: (1.832 + 1.27) / 2 }),
    tensile: Object.freeze({
      warp: Object.freeze({ strain: 1.977, energy: 3.88, resilience: 59.99 }),
      weft: Object.freeze({ strain: 1.882, energy: 4.075, resilience: 63.83 }),
    }),
    bending: Object.freeze({ warp: 0.027, weft: 0.046 }),
    arealDensity: 0.09,
    source: `${LUIBLE}, sample 29 (woven polyester outdoor fabric; no sailcloth measurement was found)`,
  }),
} satisfies Record<string, Fabric>);

/** What a soft body is made of (Rapier's `SoftBodyMaterial`, for the elements this entry has). */
export class SoftBodyMaterial {
  /** Structural and shear edges (default rigid: they do not stretch). */
  edgeSoftness: SoftSoftness = { naturalFrequency: 0, dampingRatio: 1 };
  /**
   * The threads of a woven sheet (`cloth`, `clothTube`, `clothAnisotropic`) each have a spring of their own: along the warp (the
   * builder's `du`), along the weft (`dv`) and across the diagonals of each cell, the shear; left out (null, the default),
   * each is {@link SoftBodyMaterial.edgeSoftness}, which is also every other edge's. A natural frequency of 0 holds a thread
   * rigid; a lower one lets it stretch, by about the square of the frequency's ratio between two threads under one load.
   */
  warpSoftness: SoftSoftness | null = null;
  weftSoftness: SoftSoftness | null = null;
  shearSoftness: SoftSoftness | null = null;
  /**
   * The measured shear of a woven sheet's fabric (default {@link FABRICS} `cottonShirting`): with no `shearSoftness`, the
   * diagonals of each cell are springs of the fabric's shear rigidity ({@link fabricShearStiffness}) and damping
   * ({@link fabricShearDamping}), whatever the cloth's resolution and its particles' masses, so the warp and weft hold and the
   * cloth shears and drapes as the fabric does. Null makes the diagonals edges like any other ({@link edgeSoftness}).
   */
  shear: FabricShear | null = FABRICS.cottonShirting.shear;
  /**
   * The measured stretch of a woven sheet's fabric (default {@link FABRICS} `cottonShirting`): with no `warpSoftness` or
   * `weftSoftness`, the threads are springs of the fabric's tensile stiffness ({@link fabricTensileStiffness}) held in the
   * exact solve, so a cloth stretches and sags as the fabric does, whatever the iterations and the load. Null holds the threads
   * inextensible (rigid, {@link edgeSoftness}).
   */
  tensile: FabricTensile | null = FABRICS.cottonShirting.tensile;
  /**
   * The mass per area of a woven sheet's fabric, kg/m^2 (default {@link FABRICS} `cottonShirting`'s 0.12): a woven sheet given
   * no mass of its own weighs this, each particle a third of the area of the triangles around it, so a default cloth weighs
   * what the fabric it stretches like weighs. Null gives every particle 1 kg (Rapier's default).
   */
  arealDensity: number | null = FABRICS.cottonShirting.arealDensity;
  /** Bend edges, which join a particle to the one two along (default 10 Hz, critically damped). */
  bendSoftness: SoftSoftness = { naturalFrequency: 10, dampingRatio: 1 };
  /**
   * The measured bending of a body of triangles (KES-FB2's B, see {@link FabricBending}; default null: the bend edges and
   * {@link bendSoftness}). Set, the body bends as a plate of that rigidity with no Poisson coupling, B/2 per area times its
   * curvature squared along the warp, across it and in twist (the mean of the two), whatever the cloth's resolution; each
   * triangle's curvature comes from the dihedral angles of its sides (Bergou et al., "A quadratic bending model for
   * inextensible surfaces", SGP 2006, gathered per triangle as Cohen-Steiner and Morvan gather them), so the bending energy is
   * quadratic in the positions and solved exactly with the threads. Its bend edges rest. {@link SoftBodyDesc.setFabric} and
   * {@link SoftBodyMaterial.fabric} set it from the fabric. It is for a sheet flat at rest (a cloth): a curved rest shape
   * bends back toward flat.
   */
  bending: FabricBending | null = null;
  /**
   * Stretch past this fraction of an edge's rest length tears it at the end of the step (0, the default, never tears). Only
   * structural and shear edges tear; a torn edge stays torn.
   */
  tearStrain = 0;
  /**
   * Whether a body of triangles with no cells (a cloth, a trimesh) tears through its faces (default false: along its edges).
   * With it a face stretched past `tearStrain` is cut across its greatest stretch from a crack tip or a corner, a vertex
   * inserted where the cut meets the face's far side, and the crack opens behind its tip (Pfaff et al. 2014), so a tear runs
   * where the load sends it, not where the mesh has edges. The body is rebuilt at each cut: listen with `soft.onTear` for the
   * body that replaces it. `maxTearsPerStep` caps the cuts a step (default 8 here).
   */
  adaptiveTearing = false;
  /**
   * The spring that pulls every particle toward its place in the best-fit rotated rest shape, for a body with shape matching
   * on (default rigid, 0 Hz).
   */
  shapeMatchingSoftness: SoftSoftness = { naturalFrequency: 0, dampingRatio: 1 };
  /** The spring that holds a closed surface to its volume (default rigid: the volume is held exactly). */
  volumeSoftness: SoftSoftness = { naturalFrequency: 0, dampingRatio: 1 };
  /**
   * Plastic flow of the structural edges: a stretch or squeeze (per its `edgePlasticFlow`) past this fraction of the rest length
   * moves the rest length, so the edge keeps the set (0, the default, is elastic all the way).
   */
  edgePlasticYield = 0;
  /** How fast an edge flows, per second (0, the default: at once). */
  edgePlasticCreep = 0;
  /** The most an edge's rest length may change in all, as a fraction of the length it was made with (0: no cap). */
  edgePlasticMax = 0;
  /** Which way an edge flows: when squeezed, when stretched or either (default). */
  edgePlasticFlow: 'compression' | 'stretch' | 'both' = 'both';
  /**
   * A structural edge pulled with more force than this, in newtons, tears at the end of the step (0, the default, never). The
   * force is the constraint's multiplier over the step squared, so it reads as the force that holds the edge at its length.
   */
  tearForce = 0;
  /** Seconds over which an edge's load is smoothed before it is tested against its tear threshold, so a spike does not tear (default 0: not smoothed). */
  tearSmoothing = 0;
  /** The most elements this body tears in one step, the most loaded first (0, the default, any number). A load past twice its threshold tears regardless. */
  maxTearsPerStep = 0;
  /** The fewest cells a tear may split off as a piece of its own; a tear that would leave fewer waits (0 or 1, the default: any). */
  minPiece = 0;
  /** Both edge kinds as one spring, Rapier's `SoftBodyMaterial.uniform(freq, damping)`. */
  static uniform(naturalFrequency: number, dampingRatio: number): SoftBodyMaterial {
    const material = new SoftBodyMaterial();
    material.edgeSoftness = { naturalFrequency, dampingRatio };
    material.bendSoftness = { naturalFrequency, dampingRatio };
    // Every edge one spring: the diagonals and the threads too, and Rapier's particles of a kilogram.
    material.shear = null;
    material.tensile = null;
    material.arealDensity = null;
    return material;
  }
  /** The default material with `fabric`'s measured shear (see {@link FABRICS}). */
  static fabric(fabric: Fabric): SoftBodyMaterial {
    const material = new SoftBodyMaterial();
    material.shear = { ...fabric.shear };
    material.tensile = { warp: { ...fabric.tensile.warp }, weft: { ...fabric.tensile.weft } };
    material.arealDensity = fabric.arealDensity;
    material.bending = { ...fabric.bending };
    return material;
  }
  /** @internal */
  clone(): SoftBodyMaterial {
    const copy = new SoftBodyMaterial();
    copy.edgeSoftness = { ...this.edgeSoftness };
    copy.bendSoftness = { ...this.bendSoftness };
    copy.warpSoftness = this.warpSoftness && { ...this.warpSoftness };
    copy.weftSoftness = this.weftSoftness && { ...this.weftSoftness };
    copy.shearSoftness = this.shearSoftness && { ...this.shearSoftness };
    copy.shear = this.shear && { ...this.shear };
    copy.tensile = this.tensile && { warp: { ...this.tensile.warp }, weft: { ...this.tensile.weft } };
    copy.arealDensity = this.arealDensity;
    copy.bending = this.bending && { ...this.bending };
    copy.tearStrain = this.tearStrain;
    copy.adaptiveTearing = this.adaptiveTearing;
    copy.shapeMatchingSoftness = { ...this.shapeMatchingSoftness };
    copy.volumeSoftness = { ...this.volumeSoftness };
    copy.edgePlasticYield = this.edgePlasticYield;
    copy.edgePlasticCreep = this.edgePlasticCreep;
    copy.edgePlasticMax = this.edgePlasticMax;
    copy.edgePlasticFlow = this.edgePlasticFlow;
    copy.tearForce = this.tearForce;
    copy.tearSmoothing = this.tearSmoothing;
    copy.maxTearsPerStep = this.maxTearsPerStep;
    copy.minPiece = this.minPiece;
    return copy;
  }
}

/**
 * How the vertices of a deformable collider follow a soft body (Rapier's `SoftMeshBinding`): `direct(particles)` (vertex `i`
 * is particle `particles[i]`), `directByPosition(eps)` (each vertex is its nearest particle within `eps` metres) and
 * `skinned()` (each vertex is embedded in the tetrahedral cell that holds it, and moves with the cell's corners).
 */
export class SoftMeshBinding {
  /** @internal */
  private constructor(
    readonly mode: 'direct' | 'directByPosition' | 'skinned',
    readonly particles: readonly number[],
    readonly eps: number,
  ) {}
  static direct(particles: ArrayLike<number>): SoftMeshBinding {
    return new SoftMeshBinding('direct', Array.from(particles), 0);
  }
  static directByPosition(eps: number): SoftMeshBinding {
    if (!(eps > 0 && Number.isFinite(eps))) throw softError('eps must be a positive number of metres.');
    return new SoftMeshBinding('directByPosition', [], eps);
  }
  static skinned(): SoftMeshBinding {
    return new SoftMeshBinding('skinned', [], 0);
  }
}

/**
 * What a soft contact hook may edit about one contact of a soft body with a collider before the step uses it (Rapier's
 * `modify_solver_contacts` for soft bodies): the plane (`normal` out of the collider, `point` on it, both at the start of
 * the step), the speed of the surface there, the friction, and whether it counts at all. A contact is a particle's, or a
 * face's (`face` set): the point of one of the body's triangles that faces a collider smaller than the spacing of the
 * particles or lying between them.
 */
export interface SoftContact {
  readonly soft: SoftBody;
  /** The particle, by its index in the body; for a face, the corner with the largest weight. */
  readonly particle: number;
  /** For a face's contact, its three corners by their indices in the body; null for a particle's. */
  readonly face: readonly [number, number, number] | null;
  /** For a face's contact, the weights of its corners at the point facing the collider (they add to 1); null for a particle's. */
  readonly weights: readonly [number, number, number] | null;
  readonly collider: PhysicsCollider;
  /** The particle's velocity now; for a face, the velocity of its point facing the collider. */
  readonly particleVelocity: Vec3;
  normal: Vec3;
  point: Vec3;
  velocity: Vec3;
  friction: number;
  /** Set false to leave the contact out: the particle passes through. */
  enabled: boolean;
}

/** A deformable collider bound to a soft body: where each vertex gets its place. @internal */
interface BoundMesh {
  soft: SoftBody;
  host: PhysicsBody;
  /** Per vertex, the particles it follows (one for a direct binding, four for a skinned one) and their weights. */
  particles: Uint32Array;
  weights: Float32Array;
  per: number;
}

/** Finite-chain rubber with a separate transverse invariant. Uses the native vertex-block solver. */
export interface SoftRubberCurve {
  /** Limiting network stretch of the eight-chain series, dimensionless and greater than 1. */
  readonly lockingStretch: number;
  /** Fraction of the infinitesimal shear modulus carried by the second invariant. Defaults to 0. */
  readonly transverseFraction?: number;
  /** Shape of the logarithmic second-invariant response. Defaults to 3, the Gent–Thomas law. */
  readonly invariantSpread?: number;
}

type RubberWords = readonly [locking: number, transverse: number, spread: number];
const NO_RUBBER: RubberWords = [0, 0, 0];

/** The cells' relaxing arm: its strength and time, then its overstress and the stress it was advanced from (soft-kernel fem.rs). */
const CELL_RELAX_COLUMNS = Array.from({ length: 14 }, (_, k) => `rx${k}`);
/** The Prony terms a cell may hold beyond its first (soft-kernel vertex_block.rs `PRONY_EXTRA`), each 8 words. */
const PRONY_EXTRA = 15;
/** A material's Prony terms: the first in the cells' `rx` columns, the rest in the kernel's `soft_fem_prony` rows. */
function relaxTerms(material: CellMaterial): readonly SoftMembraneRelaxation[] {
  const arm = material.relaxation;
  if (!arm) return [];
  return Array.isArray(arm) ? (arm as readonly SoftMembraneRelaxation[]) : [arm as SoftMembraneRelaxation];
}
/** Whether a body's cells have a Prony series past its first term (`soft_fem_prony` rows). */
function hasPronySeries(body: SoftBody): boolean {
  return relaxTerms(body.cellMaterial).length > 1 || !!body.cellMaterials?.some((m) => relaxTerms(m).length > 1);
}
/** Whether a material needs the isotropic vertex-block solver: a rubber curve, a network or a relaxing arm. */
const needsVertexBlocks = (material: CellMaterial): boolean =>
  !!(material.rubber || material.network || material.relaxation);

/** A network's kernel words: the rubber row with a spread of 0, its second word the entanglements' share. */
function networkWords(material: CellMaterial, network: SoftMembraneNetwork): RubberWords {
  const locking = Math.fround(network.lockingStretch);
  const share = Math.fround(network.entanglement ?? 0);
  if (material.rubber)
    throw new MargoError('state', 'A cell material takes a rubber curve or a network, not both. Clear one of them.');
  if (!Number.isFinite(locking) || locking <= 1 || !(share >= 0 && share < 1))
    throw new MargoError(
      'state',
      `network needs a finite lockingStretch above 1 and an entanglement share from 0 to below 1 (got ${network.lockingStretch} and ${network.entanglement ?? 0}).`,
    );
  if (material.model !== 'neo-hookean' || material.yieldStrain !== 0 || material.tearStrain !== 0)
    throw new MargoError(
      'state',
      'The network needs reversible isotropic elasticity. Use the neo-hookean base and clear plastic and tear strain.',
    );
  // The kernel's volume modulus (soft-kernel rubber.rs): lambda + 2 A'(3) - 4 A''(3), A the chains' energy.
  const [mu, lambda] = material.lame().map(Math.fround) as [number, number];
  const lm2 = locking * locking;
  const gc = (mu * (1 - share)) / (1 / 3 + (2 * lm2) / (3 * (lm2 - 1)));
  const bulk = lambda + 2 * gc * (1 / 6 + lm2 / (3 * lm2 - 3)) - (4 * gc * lm2) / (3 * lm2 - 3) ** 2;
  if (!(mu > 0 && Number.isFinite(bulk) && bulk > 0))
    throw new MargoError(
      'state',
      'The network volume modulus is not positive and finite. Increase the Poisson ratio or the locking stretch.',
    );
  return [locking, share, 0];
}

function rubberWords(material: CellMaterial): RubberWords {
  const { rubber } = material;
  if (material.network) return networkWords(material, material.network);
  if (!rubber) return NO_RUBBER;
  const locking = Math.fround(rubber.lockingStretch);
  const transverse = Math.fround(rubber.transverseFraction ?? 0);
  const spread = Math.fround(rubber.invariantSpread ?? 3);
  if (
    !Number.isFinite(locking) ||
    locking <= 1 ||
    !(transverse >= 0 && transverse < 1) ||
    !Number.isFinite(spread) ||
    spread <= 0
  )
    throw new MargoError(
      'state',
      'Rubber needs a finite locking stretch above 1, transverse fraction from 0 to below 1 and positive spread. Set those three material coefficients.',
    );
  if (material.model !== 'neo-hookean' || material.yieldStrain !== 0 || material.tearStrain !== 0)
    throw new MargoError(
      'state',
      'The finite-chain rubber curve needs reversible isotropic elasticity. Use the neo-hookean base and clear plastic and tear strain.',
    );
  const [mu, lambda] = material.lame().map(Math.fround) as [number, number];
  const inverse = 1 / (locking * locking);
  const x = 3 * inverse;
  const first = 0.5 + x * (0.1 + x * (33 / 1050 + x * (76 / 7000 + (2595 / 673750) * x)));
  const second = inverse * (0.1 + x * (66 / 1050 + x * (228 / 7000 + (10380 / 673750) * x)));
  const chain = (0.5 * mu * (1 - transverse)) / first;
  const bulk = lambda + chain * (2 * first - 4 * second) + (8 * mu * transverse) / spread;
  if (!(mu > 0 && Number.isFinite(bulk) && bulk > 0))
    throw new MargoError(
      'state',
      'The rubber volume modulus is not positive and finite. Increase the Poisson ratio or locking stretch, or reduce the material coefficients.',
    );
  return [locking, transverse, spread];
}

/** The elastic model of a body's cells. */
/**
 * How a body's cells are solved: `'constraints'` (default) as XPBD constraints, whose stiffness grows with the substeps and passes
 * a step is given; `'fem'` as one linear solve a substep (a linearly implicit step, Baraff and Witkin 1998), whose stiffness does not,
 * the choice for very stiff materials. `'vertex-block'` minimizes the exact local implicit energy of each free vertex for
 * stable Neo-Hookean solids. `'projective'` alternates local corotated and volume projections with a global position solve.
 * Both use the soft world's `iterations`. Volume-only cells use constraints.
 */
export type SoftSolver = 'constraints' | 'fem' | 'vertex-block' | 'projective';

/** Additional uniaxial stiffness in a body's rest coordinates, used by the two nonlinear tetrahedron solvers. */
export interface SoftFiber {
  readonly direction: Vec3;
  readonly modulus: number;
}

/** Nine independent elastic constants in the orthotropic material frame. */
export interface SoftOrthotropy {
  /** Young's moduli of X, Y and Z in pascals. */
  readonly youngsModuli: Vec3;
  /** Shear moduli XY, XZ and YZ in pascals. */
  readonly shearModuli: Vec3;
  /** Ratios XY, XZ and YZ. For XY, X stress gives Y contraction. */
  readonly poissonRatios: Vec3;
  /** Optional X axis and a direction in its XY plane, in the rest vertices' coordinates. */
  readonly axes?: readonly [Vec3, Vec3];
  /** Optional separate normal and shear strengths in pascals. */
  readonly strength?: SoftOrthotropicStrength;
}

/** Stress at brittle failure in the orthotropic material frame, in pascals. */
export interface SoftOrthotropicStrength {
  /** X, Y and Z tensile strengths. */
  readonly tensile: Vec3;
  /** Positive magnitudes of X, Y and Z compressive strengths. */
  readonly compressive: Vec3;
  /** XY, XZ and YZ shear strengths. */
  readonly shear: Vec3;
  /** Optional post-peak fracture work per unit area, in joules per square metre. */
  readonly fractureEnergy?: SoftOrthotropicFractureEnergy;
}

/** Directional tensile and shear fracture-energy calibration for irreversible softening. */
export interface SoftOrthotropicFractureEnergy {
  /** X, Y and Z tensile fracture energies. */
  readonly tensile: Vec3;
  /** XY, XZ and YZ shear fracture energies. */
  readonly shear: Vec3;
}

const ORTHOTROPY_WORDS = 18;
const NO_ORTHOTROPY = Array<number>(ORTHOTROPY_WORDS).fill(0);
const STRENGTH_COUNT = 9;
const FAILURE_WORDS = 2 * STRENGTH_COUNT;
const NO_ORTHOTROPIC_FAILURE = Array<number>(STRENGTH_COUNT).fill(0);
const BAND_LIMITS = 6;
const BAND_WORDS = 17;
const NO_CRACK_BAND = Array<number>(BAND_LIMITS).fill(0);

function strengthWords({ tensile, compressive, shear }: SoftOrthotropicStrength): readonly number[] {
  checkVec(tensile, 'Orthotropic tensile strengths');
  checkVec(compressive, 'Orthotropic compressive strengths');
  checkVec(shear, 'Orthotropic shear strengths');
  const strengths = [...tensile, ...compressive, ...shear].map(Math.fround);
  if (strengths.some((strength) => !(strength > 0 && Number.isFinite(strength))))
    throw softError('Orthotropic strengths must be positive finite float32 values. Supply strengths in pascals.');
  return Object.freeze(strengths);
}

function checkStrengthModel(strength: readonly number[] | null, material: CellMaterial): void {
  if (strength && material.tearStrain > 0)
    throw softError('Orthotropic strengths already govern fracture. Set CellMaterial.tearStrain to zero.');
}

function criticalBandLengths(material: SoftOrthotropy, strengths: readonly number[]): readonly number[] | null {
  const energy = material.strength?.fractureEnergy;
  if (!energy) return null;
  checkVec(energy.tensile, 'Tensile fracture energies');
  checkVec(energy.shear, 'Shear fracture energies');
  const stiffness = [...material.youngsModuli, ...material.shearModuli];
  const failure = [...strengths.slice(0, 3), ...strengths.slice(6)];
  const lengths = [...energy.tensile, ...energy.shear].map((work, i) =>
    Math.fround((2 * stiffness[i]! * work) / (failure[i]! * failure[i]!)),
  );
  if (lengths.some((length) => !(length > 0 && Number.isFinite(length))))
    throw softError('Fracture energies give unrepresentable band lengths. Supply positive finite energies in J/m².');
  return Object.freeze(lengths);
}

function unitDirection(direction: Vec3, label: string): Vec3 {
  checkVec(direction, label);
  const scale = Math.max(Math.abs(direction[0]), Math.abs(direction[1]), Math.abs(direction[2]));
  if (scale === 0) throw softError(`${label} must be nonzero. Supply a rest-space direction with a nonzero component.`);
  const x = direction[0] / scale;
  const y = direction[1] / scale;
  const z = direction[2] / scale;
  const length = Math.sqrt(x * x + y * y + z * z);
  return [x / length, y / length, z / length];
}

function softFiber(direction: Vec3, modulus: number): SoftFiber | null {
  checkVec(direction, 'Soft fiber direction');
  const stored = Math.fround(modulus);
  if (!Number.isFinite(stored) || modulus < 0 || (modulus > 0 && stored === 0))
    throw softError('Soft fiber modulus is outside the supported range. Use a finite nonnegative float32 value in Pa.');
  if (modulus === 0) return null;
  const axis = Object.freeze(unitDirection(direction, 'Soft fiber direction'));
  return Object.freeze({ direction: axis, modulus: stored });
}

function orthotropicWords(material: SoftOrthotropy): readonly number[] {
  const { youngsModuli, shearModuli, poissonRatios, axes } = material;
  checkVec(youngsModuli, 'Orthotropic Young’s moduli');
  checkVec(shearModuli, 'Orthotropic shear moduli');
  checkVec(poissonRatios, 'Orthotropic Poisson ratios');
  if (
    [...youngsModuli, ...shearModuli].some((value) => !Number.isFinite(Math.fround(value)) || Math.fround(value) <= 0)
  )
    throw softError(
      'Orthotropic stiffness needs positive moduli. Supply Young’s and shear moduli in the positive float32 range.',
    );
  const [ex, ey, ez] = youngsModuli;
  const a = -poissonRatios[0] * Math.sqrt(ey / ex);
  const b = -poissonRatios[1] * Math.sqrt(ez / ex);
  const c = -poissonRatios[2] * Math.sqrt(ez / ey);
  const det = 1 + 2 * a * b * c - a * a - b * b - c * c;
  if (!(1 - a * a > 0 && det > 0))
    throw softError(
      'Orthotropic compliance is not positive definite. Use a consistent set of moduli and Poisson ratios.',
    );
  const tensor = [
    (ex * (1 - c * c)) / det,
    (ey * (1 - b * b)) / det,
    (ez * (1 - a * a)) / det,
    (Math.sqrt(ex * ey) * (b * c - a)) / det,
    (Math.sqrt(ex * ez) * (a * c - b)) / det,
    (Math.sqrt(ey * ez) * (a * b - c)) / det,
    ...shearModuli,
  ].map(Math.fround);
  const [xx, yy, zz, xy, xz, yz] = tensor as [number, number, number, number, number, number, ...number[]];
  const u = xy / Math.sqrt(xx * yy);
  const v = xz / Math.sqrt(xx * zz);
  const w = yz / Math.sqrt(yy * zz);
  if (
    tensor.some((value) => !Number.isFinite(value)) ||
    [xx, yy, zz, ...tensor.slice(6)].some((value) => value <= 0) ||
    !(1 - u * u > 0 && 1 + 2 * u * v * w - u * u - v * v - w * w > 0)
  )
    throw softError(
      'Orthotropic stiffness cannot be represented by the native solver. Use more moderate moduli and ratios.',
    );
  const x = unitDirection(axes?.[0] ?? [1, 0, 0], 'Orthotropic X axis');
  const tangent = unitDirection(axes?.[1] ?? [0, 1, 0], 'Orthotropic XY direction');
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const z = unitDirection(cross(x, tangent), 'Orthotropic material-plane normal');
  const y = cross(z, x);
  return Object.freeze([...x, ...y, ...z, ...tensor]);
}

/** The elastic model of a body's cells: see {@link CellMaterial.model}. */
export type CellModel = 'neo-hookean' | 'corotated' | 'volume';

/**
 * What the tetrahedral cells of a soft body are made of. The defaults are a soft rubber that is elastic all the way and never
 * tears; set `yieldStrain` for a body that keeps a set (clay, putty, bent metal) and `tearStrain` for one that breaks.
 */
export class CellMaterial {
  /** Stiffness in pascals (default 100 kPa, soft rubber). */
  youngsModulus = 1e5;
  /** How much a stretched body thins: 0 to below 0.5 (default 0.3); near 0.5 it keeps its volume. */
  poissonRatio = 0.3;
  /**
   * `'neo-hookean'` (default) is the stable Neo-Hookean of Smith, de Goes and Kim (2018) held by the constraints of Macklin and
   * Mueller (2021): an inverted cell comes back and nothing locks near zero volume. `'corotated'` is the co-rotated linear
   * elasticity of Mueller and Gross (2004): stiffer for a given modulus at small strain. `'volume'` is one constraint on each cell's
   * volume, held by the bulk modulus, and nothing else: the cheapest, with the shape left to the edges; it never flows or tears.
   */
  model: CellModel = 'neo-hookean';
  /** Optional large-strain response. Null keeps the native Neo-Hookean law. */
  rubber: SoftRubberCurve | null = null;
  /**
   * Makes the cells the chain network of Davidson and Goulbourne (2013), the law `membrane.network` gives a sheet
   * ({@link SoftMembraneNetwork}): chains that lock at `lockingStretch` and entanglements carrying the `entanglement`
   * share of the shear modulus, which `youngsModulus` and `poissonRatio` still set at small strain. Null (default) keeps
   * the neo-Hookean law. Needs the `'vertex-block'` solver, and no `rubber` curve, plastic flow or tearing.
   */
  network: SoftMembraneNetwork | null = null;
  /**
   * Viscoelasticity, the arm `membrane.relaxation` gives a sheet ({@link SoftMembraneRelaxation}): stretched and held,
   * the cells' shear stress starts at (1 + `strength`) times the elastic one and falls to it as exp(-t / `time`). As in
   * Simo (1987) and Holzapfel (1996) the arm relaxes the isochoric (shape-changing) stress only: the bulk stays elastic,
   * so a change of volume alone loads no arm and a glassy, nearly incompressible rubber is not made stiffer in bulk. It
   * acts on whichever elastic law the cells have (neo-Hookean, `rubber` or `network`). An array of up to 16 terms is a
   * Prony series (Simo 1987): each term relaxes the same isochoric stress at its own `strength` and `time`, so a fit to a
   * measured relaxation modulus or a DMA master curve, E(t) = E_inf (1 + sum strength_i exp(-t / time_i)), goes in as it
   * is; one term, alone or in an array, is the standard linear solid. Null (default) is elastic. Needs the
   * `'vertex-block'` solver and no plastic flow.
   */
  relaxation: SoftMembraneRelaxation | readonly SoftMembraneRelaxation[] | null = null;
  /**
   * Damping of the elastic body as a share of critical for a cell's own shear wave (default 0): the cell's constraints lose
   * 2 x this x the cell's wave frequency (shear modulus over density, over its size) of their speed each second, on top of
   * `deformationDamping`. It damps deformation, not the body's motion as a whole.
   */
  elasticDampingRatio = 0;
  /**
   * What the cells' constraints lose of their speed each second, whatever the cell (null, the default: `soft.cellDamping`, 10 per
   * second). Raise it for a body that wobbles after an impact.
   */
  deformationDamping: number | null = null;
  /** Kilograms per cubic metre, for the mass the cells give their particles when no mass was set (default 1000). */
  density = 1000;
  /**
   * Plastic flow: the shape change (the Frobenius norm of the stretch's deviatoric strain) a cell holds before it starts to flow
   * and keep a set, as the multiplicative plasticity of Bargteil et al. (2007). 0 (default) is elastic all the way.
   */
  yieldStrain = 0;
  /** How fast flow follows, per second (default 0: at once, so the cell never holds more than its yield strain). */
  creep = 0;
  /**
   * The most a cell may flow in all, as the sum of the deviatoric strain it has handed to its rest shape (default 0: no cap), so a
   * body bends only so far.
   */
  plasticMax = 0;
  /** Rapier's name for {@link CellMaterial.yieldStrain}. */
  get plasticYield(): number {
    return this.yieldStrain;
  }
  set plasticYield(value: number) {
    this.yieldStrain = value;
  }
  /** Rapier's name for {@link CellMaterial.creep}. */
  get plasticCreep(): number {
    return this.creep;
  }
  set plasticCreep(value: number) {
    this.creep = value;
  }
  /** Seconds over which a cell's load is smoothed before it is tested against `tearStrain` (default 0: not smoothed). */
  tearSmoothing = 0;
  /**
   * How much tougher a cell is that has no outside face and no torn neighbour (default 1: no difference), so tears start at the
   * surface and at damage; the factor multiplies `tearStrain` there.
   */
  interiorStrength = 1;
  /**
   * The stretch (the Frobenius norm of the stretch's strain, about 1.7 times the stretch fraction along one axis) past which a cell
   * is removed at the end of the step (0, the default, never). A torn cell stays torn.
   */
  tearStrain = 0;
  /** @internal */
  clone(): CellMaterial {
    return Object.assign(new CellMaterial(), this, {
      rubber: this.rubber && { ...this.rubber },
      network: this.network && { ...this.network },
      relaxation: Array.isArray(this.relaxation)
        ? relaxTerms(this).map((term) => ({ ...term }))
        : this.relaxation && { ...(this.relaxation as SoftMembraneRelaxation) },
    });
  }
  /** @internal The Lame parameters. */
  lame(): [number, number] {
    const e = this.youngsModulus,
      nu = this.poissonRatio;
    return [e / (2 * (1 + nu)), (e * nu) / ((1 + nu) * (1 - 2 * nu))];
  }
}

function checkCellMaterial(m: CellMaterial): void {
  if (!(m.youngsModulus > 0 && Number.isFinite(m.youngsModulus)))
    throw softError("Young's modulus must be a positive number of pascals.");
  if (!(m.poissonRatio >= 0 && m.poissonRatio < 0.5))
    throw softError("Poisson's ratio must be 0 or more and below 0.5.");
  if (m.model !== 'neo-hookean' && m.model !== 'corotated' && m.model !== 'volume')
    throw softError("Cell model must be 'neo-hookean', 'corotated' or 'volume'.");
  if (!(m.elasticDampingRatio >= 0 && Number.isFinite(m.elasticDampingRatio)))
    throw softError('elasticDampingRatio must be 0 or more.');
  if (m.deformationDamping !== null && !(m.deformationDamping >= 0 && Number.isFinite(m.deformationDamping)))
    throw softError('deformationDamping must be null, 0 or more.');
  for (const [value, label] of [
    [m.plasticMax, 'plasticMax'],
    [m.tearSmoothing, 'tearSmoothing'],
  ] as const)
    if (!(value >= 0 && Number.isFinite(value))) throw softError(`${label} must be 0 or more.`);
  if (!(m.interiorStrength >= 1 && Number.isFinite(m.interiorStrength)))
    throw softError('interiorStrength must be 1 (no difference) or more.');
  if (!(m.density > 0 && Number.isFinite(m.density))) throw softError('Density must be a positive number of kg/m3.');
  for (const [value, label] of [
    [m.yieldStrain, 'yieldStrain'],
    [m.creep, 'creep'],
    [m.tearStrain, 'tearStrain'],
  ] as const)
    if (!(value >= 0 && Number.isFinite(value))) throw softError(`${label} must be 0 or more.`);
  rubberWords(m);
  const terms = relaxTerms(m);
  if (m.relaxation) {
    if (terms.length === 0 || terms.length > PRONY_EXTRA + 1)
      throw new MargoError(
        'state',
        `relaxation is {strength, time} or an array of 1 to ${PRONY_EXTRA + 1} of them (got ${terms.length}); merge terms whose times are close.`,
      );
    for (const arm of terms)
      if (!(arm.strength > 0 && Number.isFinite(arm.strength) && arm.time > 0 && Number.isFinite(arm.time)))
        throw new MargoError(
          'state',
          `relaxation is {strength, time}: a positive multiple of the cells' stiffness and positive seconds (got ${arm.strength} and ${arm.time}).`,
        );
    if (m.model !== 'neo-hookean' || m.yieldStrain !== 0)
      throw new MargoError(
        'state',
        "relaxation needs the neo-hookean base and no plastic flow: the arm's stress is kept in the rest shape. Clear yieldStrain.",
      );
  }
}

/** Where a body's cells, clusters and cluster members sit in the kernel's rows. */
interface CellRange {
  first: number;
  count: number;
  clusterFirst: number;
  clusterCount: number;
  memberFirst: number;
  memberCount: number;
}
/** A cluster of a body: the particles it holds, and what was set for it. */
interface ClusterInfo {
  members: number[];
  /** Natural frequency of its shape matching spring, hertz, and whether it is on. */
  hertz: number;
  matching: boolean;
  stiffness: number;
  edgeSoftness: SoftSoftness | null;
  tearResistance: number;
  proxy: PhysicsBody | null;
  /** The velocities its proxy was last given, to see what the rigid world did to it. */
  lin: Vec3;
  ang: Vec3;
}
const DEFAULT_CLUSTER_HERTZ = 10;

const NO_CELLS: CellRange = { first: 0, count: 0, clusterFirst: 0, clusterCount: 0, memberFirst: 0, memberCount: 0 };

function checkSoftness(softness: SoftSoftness, label: string): void {
  if (!(softness.naturalFrequency >= 0 && Number.isFinite(softness.naturalFrequency)))
    throw softError(`${label}: natural frequency must be 0 (rigid) or a positive number of hertz.`);
  if (!(softness.dampingRatio >= 0 && Number.isFinite(softness.dampingRatio)))
    throw softError(`${label}: damping ratio must be 0 or more.`);
}

function checkMaterial(material: SoftBodyMaterial): void {
  checkSoftness(material.edgeSoftness, 'Edge softness');
  checkSoftness(material.bendSoftness, 'Bend softness');
  if (material.warpSoftness) checkSoftness(material.warpSoftness, 'Warp softness');
  if (material.weftSoftness) checkSoftness(material.weftSoftness, 'Weft softness');
  if (material.shearSoftness) checkSoftness(material.shearSoftness, 'Shear softness');
  if (material.shear) {
    const { rigidity, hysteresis } = material.shear;
    if (!(rigidity > 0 && Number.isFinite(rigidity)))
      throw softError(
        'A fabric shear rigidity is a positive number of gf/(cm deg), as KES-F measures it; pass the measured value.',
      );
    if (!(hysteresis >= 0 && Number.isFinite(hysteresis)))
      throw softError('A fabric shear hysteresis is 0 or more gf/cm, as KES-F measures it; pass the measured value.');
  }
  if (material.tensile)
    for (const t of [material.tensile.warp, material.tensile.weft])
      if (
        !(t.strain > 0 && Number.isFinite(t.strain) && t.energy > 0 && Number.isFinite(t.energy)) ||
        !(t.resilience >= 0 && t.resilience <= 100)
      )
        throw softError(
          'A fabric tension is a positive strain (EMT, percent) and energy (WT, gf cm/cm^2) and a resilience (RT) of 0 to 100 percent, as KES-F measures them; pass the measured values.',
        );
  if (
    material.bending &&
    !(
      material.bending.warp > 0 &&
      Number.isFinite(material.bending.warp) &&
      material.bending.weft > 0 &&
      Number.isFinite(material.bending.weft)
    )
  )
    throw softError(
      'A fabric bending rigidity is a positive B along the warp and the weft in gf cm^2/cm, as KES-FB2 measures it; pass the measured values, or null for bend edges.',
    );
  if (material.arealDensity !== null && !(material.arealDensity > 0 && Number.isFinite(material.arealDensity)))
    throw softError('A fabric areal density is a positive number of kg/m^2, or null; pass one of those.');
  checkSoftness(material.shapeMatchingSoftness, 'Shape matching softness');
  checkSoftness(material.volumeSoftness, 'Volume softness');
  if (!(material.tearStrain >= 0 && Number.isFinite(material.tearStrain)))
    throw softError('tearStrain must be 0 (never) or the stretch fraction that tears an edge.');
  for (const [value, label] of [
    [material.edgePlasticYield, 'edgePlasticYield'],
    [material.edgePlasticCreep, 'edgePlasticCreep'],
    [material.edgePlasticMax, 'edgePlasticMax'],
    [material.tearForce, 'tearForce'],
    [material.tearSmoothing, 'tearSmoothing'],
    [material.maxTearsPerStep, 'maxTearsPerStep'],
    [material.minPiece, 'minPiece'],
  ] as const)
    if (!(value >= 0 && Number.isFinite(value))) throw softError(`${label} must be 0 or more.`);
  if (!['compression', 'stretch', 'both'].includes(material.edgePlasticFlow))
    throw softError("edgePlasticFlow must be 'compression', 'stretch' or 'both'.");
}

/** A rotation is four finite numbers, not all zero, as `PhysicsBody.setRotation` asks (this entry may not import the body). */
function checkRotation(rotation: Quat): void {
  const [x, y, z, w] = rotation,
    squared = rotation.length === 4 ? x * x + y * y + z * z + w * w : 0;
  if (!(squared > 0) || !Number.isFinite(squared))
    throw softError('A rotation must be a quaternion [x, y, z, w] of finite numbers, not all zero.');
}

const count = (value: number, label: string, least: number): number => {
  if (!Number.isInteger(value) || value < least) throw softError(`${label} is a whole number, at least ${least}.`);
  return value;
};

/** Fill parameters for a sealed soft shell at constant temperature. */
export interface SoftGasPressure {
  /** Absolute fill pressure, in Pa. It must be positive. */
  readonly pressure: number;
  /** Fill volume in m³. Defaults to the created mesh volume on a descriptor, or the live volume on a body. */
  readonly volume?: number;
  /** Absolute external pressure, in Pa. Defaults to standard atmosphere (101,325 Pa). */
  readonly ambientPressure?: number;
}

/** The closed isothermal chamber's current state. */
export interface SoftGasState {
  readonly volume: number;
  readonly pressure: number;
  readonly ambientPressure: number;
}

/**
 * A closed triangle mesh for {@link SoftBodyDesc.volume}: a `@margoengine/geometry` primitive (`{positions, indices}`),
 * a core `Geometry` (position and normal, 6 floats a vertex), a loaded glTF primitive (`model.primitives[i]`, 20 floats a vertex),
 * or flat x, y, z `vertices` (`stride` 3, the default).
 */
export type SoftVolumeMesh =
  | {
      /** Floats of the vertices, `stride` a vertex, the position first. */
      readonly vertices: ArrayLike<number>;
      /** Three vertex indices a triangle, wound counter-clockwise seen from outside. */
      readonly indices: ArrayLike<number>;
      /** Floats a vertex (default 6 for a core `Geometry`, 20 for a loaded glTF primitive (`model.primitives[i]`), else 3). */
      readonly stride?: number;
    }
  | {
      /** Flat x, y, z positions, three a vertex. */
      readonly positions: ArrayLike<number>;
      /** Three vertex indices a triangle, wound counter-clockwise seen from outside. */
      readonly indices: ArrayLike<number>;
      /** Texture coordinates, two a vertex (a geometry primitive's `uvs`): kept for drawing in {@link SoftSourceMesh.uvs}. */
      readonly uvs?: ArrayLike<number>;
    };

/** The mesh a body made by {@link SoftBodyDesc.volume} came from, for a renderer to draw it (`@margoengine/gltf/soft-mesh`). */
export interface SoftSourceMesh {
  /** For each vertex of the source mesh, the particle it follows. */
  readonly particles: Uint32Array;
  /** The source triangles, three vertex indices each. */
  readonly indices: Uint32Array;
  /**
   * The source vertices' texture coordinates, two a vertex: a geometry primitive's `uvs` or a glTF primitive's
   * `TEXCOORD_0`; null when the mesh had none.
   */
  readonly uvs: Float32Array | null;
}

/** Options of {@link SoftBodyDesc.volume}; every one has a default. */
/**
 * Finer cells toward a point of a `'cells'` volume ({@link SoftVolumeOptions.refine}): `cellSize` metres at `at` (the mesh's
 * own coordinates, before the body is placed), growing by `growth` metres for each metre away until they reach the
 * volume's `cellSize`. The lattice is stuffed in space stretched radially about the point and mapped back, so the cells
 * still fit the surface and conform, with a few more of them: a contact patch a cell or two wide gets several across it.
 * Near the point a cell is longer along the line to it than across, at most (1 + x) ln(1 + x) / x times, x = the
 * volume's `cellSize` / `refine.cellSize` - 1 (1.85 at a quarter).
 */
export interface SoftVolumeRefine {
  /** The point the cells are finest at, in metres in the mesh's coordinates (a ball's lowest point for its landing). */
  readonly at: Vec3;
  /** The cells' size at `at`, in metres: above 0 and below the volume's `cellSize`. */
  readonly cellSize: number;
  /** Metres of cell gained for each metre away from `at` (default 0.4), above 0 and at most 1. */
  readonly growth?: number;
}

export interface SoftVolumeOptions {
  /** Vertices this close, in metres, become one particle (default 1e-5); 0 welds only exact copies. */
  readonly weld?: number;
  /** The natural frequency of its edge and bend springs, in Hz (default 20): lower is softer, 0 holds them rigid. */
  readonly stiffness?: number;
  /** The damping ratio of those springs (default 0.1, so it bounces; 1 lands dead). */
  readonly damping?: number;
  /** kg/m^3 (default 1000, a water balloon or a jelly): its mass is this times its volume, and it displaces water at it. */
  readonly density?: number;
  /** Contact thickness of its surface in metres (default 0.01): how far it keeps from what it touches. */
  readonly radius?: number;
  /** Absolute fill pressure in Pa: a sealed shell of gas (see {@link SoftBodyDesc.setGasPressure}) in place of a held volume (default none). */
  readonly pressure?: number;
  /** Absolute pressure outside a gas shell, in Pa (default 101,325). */
  readonly ambientPressure?: number;
  /**
   * How the body is built (default `'surface'`). `'surface'` is the fast tier: the mesh's own vertices are the particles, its
   * edges springs of `stiffness` and `damping`, and it holds a volume or a gas. `'cells'` is the high-fidelity tier: the mesh is
   * filled with tetrahedra fitted to its surface (isosurface stuffing, Labelle and Shewchuk 2007), elastic by `material`, and the
   * mesh rides in them as a skin (`body.meshVertices()`), so its squash, bounce and contact follow a measured modulus. Its
   * cells are on the `'vertex-block'` solver, which meets Hertz contact within 6% at the soft world's default passes.
   */
  readonly tier?: 'surface' | 'cells';
  /** `'cells'` tier: the lattice spacing in metres (default an eighth of the mesh's smallest extent); smaller is finer. */
  readonly cellSize?: number;
  /**
   * `'cells'` tier: finer cells toward one point, such as where the body lands (default none: `cellSize` throughout). See
   * {@link SoftVolumeRefine}.
   */
  readonly refine?: SoftVolumeRefine;
  /** `'cells'` tier: what the cells are made of (default `new CellMaterial()`, 100 kPa rubber); its density is `density`. */
  readonly material?: CellMaterial;
  /**
   * `'surface'` tier with a gas fill (`pressure`): the shell is a hyperelastic sheet of rubber in place of springs, an
   * incompressible neo-Hookean membrane of `shearModulus` and `thickness` ({@link SoftMembrane}), so a balloon or a ball
   * inflates, stiffens and squashes as the sheet and the gas balance (default none: the springs of `stiffness`). Its
   * `network` makes it a chain network that stiffens at large stretch, as measured rubber does.
   */
  readonly membrane?: SoftMembrane;
}

/**
 * A hyperelastic membrane for a soft volume's shell ({@link SoftVolumeOptions.membrane}): the incompressible neo-Hookean
 * sheet of Treloar and of Adkins and Rivlin (1952), with energy (`shearModulus` `thickness` / 2) (tr C + 1 / J^2 - 3) per
 * rest area, C the stretch of the sheet in its own plane and J its area stretch. A sphere of rest radius R stretched by
 * lambda then holds the overpressure 2 mu H / R (1 / lambda - 1 / lambda^7), which peaks at lambda = 7^(1/6), about 1.38, as a
 * balloon's does. It has no bending stiffness, so it needs the gas's overpressure to keep its shape.
 */
export interface SoftMembrane {
  /** The sheet's shear modulus in Pa (its small-strain Young's modulus is three times it). */
  readonly shearModulus: number;
  /** The sheet's rest thickness in metres. */
  readonly thickness: number;
  /**
   * The stretch at which the sheet bursts (default none, it never does): once a triangle's greater principal stretch reaches
   * it, the sheet tears there, its gas goes, and {@link SoftBodies.onBurst} reports it. Above 1.
   */
  readonly burstStretch?: number;
  /**
   * Makes the sheet a chain network that stiffens as its chains run out of length ({@link SoftMembraneNetwork}), which
   * the neo-Hookean sheet cannot (default none: neo-Hookean, the fast law, good to a stretch of about 1.5).
   */
  readonly network?: SoftMembraneNetwork;
  /**
   * Makes the sheet viscoelastic ({@link SoftMembraneRelaxation}): it is stiffer when stretched fast and gives back less
   * than it took, so a ball loses energy at each bounce (default none: elastic, the sheet returns all it stores).
   */
  readonly relaxation?: SoftMembraneRelaxation;
}

/**
 * Viscoelasticity for a membrane ({@link SoftMembrane.relaxation}) or for cells ({@link CellMaterial.relaxation}): the standard linear solid at finite strain (Simo
 * 1987), one Prony term. Beside the sheet's elastic law, whose stress is the one it settles to, a Maxwell arm `strength`
 * times as stiff carries an overstress that relaxes over `time`: stretched and held, the sheet's stress starts at
 * (1 + `strength`) times the elastic one and falls to it as exp(-t / `time`). A bounce much shorter than `time` is
 * elastic at the stiffer modulus, one much longer is elastic at the sheet's own, and one that lasts about `time` loses
 * the most.
 */
export interface SoftMembraneRelaxation {
  /** The Maxwell arm's stiffness as a multiple of the elastic law's (the Prony term's modulus over the long-time modulus). Above 0. */
  readonly strength: number;
  /** The arm's relaxation time in seconds. Above 0. */
  readonly time: number;
}

/**
 * A stiffening law for a membrane ({@link SoftMembrane.network}) or for cells ({@link CellMaterial.network}): the nonaffine network of Davidson and Goulbourne
 * (2013), W = Gc [I1 / 6 - lambda_max^2 ln(3 lambda_max^2 - I1)] + Ge sum (lambda_i + 1 / lambda_i), crosslinked chains
 * that lock at `lockingStretch` and entanglements. The membrane's `shearModulus` stays its small-strain shear modulus,
 * Gc (1 / 3 + 2 lambda_max^2 / (3 (lambda_max^2 - 1))) + Ge, of which `entanglement` is the share Ge carries. Fitted to
 * Treloar's (1944) uniaxial test of vulcanised rubber alone (`shearModulus` 3.71e5 Pa, `lockingStretch` 4.93,
 * `entanglement` 0.387) it predicts his equibiaxial and pure-shear tests within their 95% prediction intervals.
 */
export interface SoftMembraneNetwork {
  /** The chain stretch at which the network locks: the sheet's I1 cannot pass 3 `lockingStretch`^2. Above 1. */
  readonly lockingStretch: number;
  /** The share of the small-strain shear modulus that entanglements carry, 0 (default) to below 1. */
  readonly entanglement?: number;
}

/** Reported once a step bursts a membrane ({@link SoftMembrane.burstStretch}). */
export interface SoftBurstEvent {
  body: SoftBody;
  /** The triangles that tore, as `body.triangles()` numbers them (three particle indices each). */
  triangles: number[];
  /** The fill's absolute pressure in Pa the moment before it burst. */
  pressure: number;
}

/** What `debugRender` draws of soft bodies (see {@link SoftBodies.debugRender} and {@link SoftBody.debugRender}). */
export interface SoftDebugOptions {
  /** Each structural edge that has not torn (default true). */
  readonly edges?: boolean;
  /** Colour the edges by strain: green at rest, red stretched, blue squeezed (default false; true for one body's lines). */
  readonly stress?: boolean;
  /** The strain of full colour, a fraction of the rest length (default 0.2). */
  readonly stressRange?: number;
  /** A small cross at each particle (default false). */
  readonly particles?: boolean;
  /** A tick along the normal of each particle's contact with a collider (default false; true for one body's lines). */
  readonly contacts?: boolean;
}

/** The kernel's per-triangle columns of a relaxing membrane: its overstress and the elastic stress it was last stepped from. */
const RELAXING_COLUMNS = ['mt_q0', 'mt_q1', 'mt_q2', 'mt_s0', 'mt_s1', 'mt_s2'] as const;

const VOLUME_HELP = ' See https://margoengine.com/errors#soft-volumes';
const volumeError = (message: string): MargoError => new MargoError('unsupported', message + VOLUME_HELP);

const GAS_VOLUME_MODE = 2;
/** Gas in the cavity of a body of vertex-block cells, solved in the cells' own sweep (soft-kernel/src/vertex_block.rs). */
const CELL_GAS_MODE = 3;

/** The triangles of `list` that are not on the wall `wall`. */
function offWall(list: readonly number[], wall: readonly number[]): number[] {
  const key = (l: ArrayLike<number>, t: number): string => [l[t]!, l[t + 1]!, l[t + 2]!].sort((a, b) => a - b).join();
  const on = new Set<string>(),
    kept: number[] = [];
  for (let t = 0; t < wall.length; t += 3) on.add(key(wall, t));
  for (let t = 0; t < list.length; t += 3) if (!on.has(key(list, t))) kept.push(list[t]!, list[t + 1]!, list[t + 2]!);
  return kept;
}

/**
 * The wall of the one cavity a body of cells holds its gas in (`cellCavities`), checked: the gas is part of the
 * vertex-block sweep, and a wall that could open would let it out.
 */
function cellChamber(desc: SoftBodyDesc, mode: SoftSolver): number[] {
  if (mode !== 'vertex-block' || desc.orthotropy || desc.fiber)
    throw softError(
      "Gas inside a body of cells is solved with its cells' isotropic vertex blocks. Use setSolver('vertex-block') without a fibre or orthotropic stiffness, or a hollow triangle shell (SoftBodyDesc.volume).",
    );
  if (
    [desc.cellMaterial, ...(desc.cellMaterials ?? [])].some((m) => m.tearStrain !== 0 || m.yieldStrain !== 0) ||
    desc.crackBand ||
    desc.tensileSeam ||
    desc.tensileNucleation !== null ||
    desc.coplanarToughness ||
    desc.orthotropicStrength ||
    desc.skin ||
    desc.membrane > 0
  )
    throw softError(
      'Gas inside a body of cells needs a wall that stays whole: clear tearing, plastic flow, cracks, the skin and the membrane, or use a hollow triangle shell (SoftBodyDesc.volume), which vents and bursts.',
    );
  const walls = cellCavities(desc.positions, desc.cells);
  if (walls.length !== 1)
    throw softError(
      walls.length
        ? `Gas inside a body of cells fills one cavity; these cells close around ${walls.length}. Make each chamber its own body.`
        : "Gas inside a body of cells needs a cavity: cells that close around an empty space, as a ball's wall does. Hollow the cells, or drop the gas.",
    );
  return walls[0]!;
}
const STANDARD_ATMOSPHERE = 101325;

function checkedGas({ pressure, volume, ambientPressure = STANDARD_ATMOSPHERE }: SoftGasPressure): SoftGasPressure {
  if (!(pressure > 0 && Number.isFinite(pressure)))
    throw softError('A gas fill needs a positive finite absolute pressure in Pa. Supply the pressure of the fill.');
  if (volume !== undefined && !(volume > 0 && Number.isFinite(volume)))
    throw softError('A gas fill needs a positive finite reference volume in m³. Supply the volume of the fill.');
  if (!(ambientPressure >= 0 && Number.isFinite(Math.fround(ambientPressure))))
    throw softError(
      'External pressure must be finite and non-negative in Pa. Supply ambient pressure or zero for vacuum.',
    );
  return { pressure, volume, ambientPressure };
}

function gasProduct(gas: SoftGasPressure, volume: number): number {
  const product = Math.fround(gas.pressure * (gas.volume ?? volume));
  if (!(product > 0 && Number.isFinite(product)))
    throw softError(
      'The gas pressure-volume product must be a finite positive float32. Adjust the fill or reference volume.',
    );
  return product;
}

/**
 * A soft body before it exists: particles, the edges that hold them and their settings. Builders (`rope`, `cloth`,
 * `clothTube`) and `new SoftBodyDesc(positions)` make one; every setter returns it. Insert it with `SoftBodies.create`.
 */
export class SoftBodyDesc {
  /** @internal */ positions: number[];
  /** @internal */ edgePairs: number[] = [];
  /** @internal Which thread each structural edge is (0 for any other), by index as `edgePairs`. */ edgeKinds: number[] =
    [];
  /**
   * @internal A thread's or a diagonal's spring per unit of its fabric's stiffness: s / l for a thread of length l carrying a
   * width s of the cloth (half the way to the thread on each side), L^2 / (2 a b) for a diagonal of length L across a cell
   * of sides a and b (0 for any other edge).
   */
  edgeShear: number[] = [];
  /** @internal */ bendPairs: number[] = [];
  /** @internal The grid a woven sheet was built on (particle (i, j) is i * nv + j), for its texture coordinates. */
  grid: { nu: number; nv: number; wrap: boolean } | null = null;
  /** @internal A woven sheet, whole or cut to an outline: given no mass, it weighs what its fabric weighs. */
  wovenSheet = false;
  /** @internal */ masses: number[];
  /** @internal */ pinned = new Set<number>();
  /** @internal */ radius: number | null = null;
  /** @internal */ material = new SoftBodyMaterial();
  /** @internal */ gravity = 1;
  /** @internal */ damping = 0;
  /** @internal */ shift: Vec3 = [0, 0, 0];
  /** @internal */ shapeMatching = false;
  /** @internal */ volumeFactor: number | null = null;
  /** @internal */ gas: SoftGasPressure | null = null;
  /** @internal The membrane's shear modulus times its thickness, N/m (SoftVolumeOptions.membrane); 0 for none. */ membrane = 0;
  /** @internal The membrane's burst stretch, or null. */ burstStretch: number | null = null;
  /** @internal A network membrane's Ge H (N/m) and 3 lambda_max^2 (0: neo-Hookean); `membrane` is then Gc H. */ membraneEntangle = 0;
  /** @internal */ membraneLock = 0;
  /** @internal A relaxing membrane's arm: its strength and relaxation time in seconds (0, 0 for none). */ membraneRelax: [
    number,
    number,
  ] = [0, 0];
  /** @internal */ groups: number | undefined = undefined;
  /** @internal */ selfContacts = false;
  /** @internal */ selfFriction = 0;
  /** @internal Dominance group: a body of a higher one is not pushed by this one, and one of a lower one is pushed whole. */
  dominance = 0;
  /** @internal */
  canSleep = true;
  /** @internal Extra constraint passes for this body's step. */
  additionalIterations = 0;
  /** @internal The collider of the body's own surface, made when it is created (null: none, the default). */
  surfaceSettings: Omit<ColliderSettings, 'offset' | 'rotation'> | null = null;
  /** @internal Whether the surface knows its outside (undefined: when the surface is closed). */
  oriented: boolean | undefined = undefined;
  /** @internal Every edge resists stretch only (true), or just the listed ones (indices of the edges, then the bend edges). */
  tension: boolean | number[] = false;
  /** @internal */ triangles: number[] = [];
  /** @internal Four particle indices per tetrahedron. */ cells: number[] = [];
  /** @internal */ cellMaterial = new CellMaterial();
  /** @internal */ cellMaterials: readonly CellMaterial[] | null = null;
  /** @internal */ fiber: SoftFiber | null = null;
  /** @internal */ orthotropy: readonly number[] | null = null;
  /** @internal */ orthotropicStrength: readonly number[] | null = null;
  /** @internal */ crackBand: readonly number[] | null = null;
  /** @internal */ tensileSeam: SoftTensileSeam | null = null;
  /** @internal */ tensileNucleation: number | null = null;
  /** @internal */ coplanarToughness: readonly [opening: number, sliding: number, tearing: number] | null = null;
  /** @internal A split inherits the validated reference volumes from the original cells. */
  inheritedBand = false;
  /** @internal Particle indices of each shape-matching cluster. */ clusterGroups: number[][] = [];
  /** @internal */ clusterHertz = 0;
  /** @internal Whether a mass was given, so the cells' density does not set one. */ massGiven = false;
  /** @internal A mesh that rides in the cells. */ skin: Skin | null = null;
  /** @internal */ solver: SoftSolver = 'constraints';
  /** @internal The mesh `volume` welded: each source vertex's particle, and the source triangles. */
  sourceMesh: SoftSourceMesh | null = null;

  /** Raw particles from flat x, y, z numbers or a list of points; add the elements with `setEdges`. */
  constructor(positions: ArrayLike<number> | readonly Vec3[]) {
    const flat: number[] = [];
    for (let i = 0; i < positions.length; i++) {
      const item = positions[i] as number | Vec3;
      if (typeof item === 'number') flat.push(item);
      else {
        checkVec(item, 'Particle position');
        flat.push(item[0], item[1], item[2]);
      }
    }
    if (flat.length % 3 !== 0 || flat.some((v) => !Number.isFinite(v)))
      throw softError('Particle positions must be finite numbers, three per particle.');
    this.positions = flat;
    this.masses = new Array<number>(flat.length / 3).fill(1);
  }

  /** Number of particles. */
  get particleCount(): number {
    return this.positions.length / 3;
  }

  /**
   * A rope of `particles` particles from `start` to `end`, joined by edges and, unless `bending` is false, by bend edges that
   * give it some stiffness.
   */
  static rope(start: Vec3, end: Vec3, particles: number, { bending = true }: { bending?: boolean } = {}): SoftBodyDesc {
    checkVec(start, 'Rope start');
    checkVec(end, 'Rope end');
    count(particles, 'A rope has particles; the count', 2);
    const points: number[] = [];
    for (let i = 0; i < particles; i++) {
      const t = i / (particles - 1);
      points.push(
        start[0] + (end[0] - start[0]) * t,
        start[1] + (end[1] - start[1]) * t,
        start[2] + (end[2] - start[2]) * t,
      );
    }
    const desc = new SoftBodyDesc(points);
    for (let i = 0; i + 1 < particles; i++) desc.edgePairs.push(i, i + 1);
    if (bending) for (let i = 0; i + 2 < particles; i++) desc.bendPairs.push(i, i + 2);
    return desc;
  }

  /**
   * A sheet of `nu` by `nv` particles: particle (i, j) is at `origin + i*du + j*dv` and has index `i * nv + j`. It has
   * structural edges along both directions, shear edges across each cell and bend edges two along.
   *
   * Pass `inside` to cut the sheet to an outline, as {@link SoftBodyDesc.solid} carves a block: only the cells whose centre
   * (x, y, z) it accepts are kept, with their threads, so a round tablecloth, a pennant or a garment panel is still woven
   * (threads that hold their length, a shear a thousand times softer) and drapes into folds. Particles no kept cell uses are
   * dropped and the rest renumbered in the same order, and the body has no `grid`. Its outline follows the cells, so it steps
   * at the grid's spacing. Cut cloth from a woven sheet, not from {@link SoftBodyDesc.trimesh}: a triangle mesh holds every
   * edge at its length, which leaves it only folds along its own mesh lines (docs/limits.md, "A triangle mesh sheet").
   */
  static cloth(
    origin: Vec3,
    du: Vec3,
    dv: Vec3,
    nu: number,
    nv: number,
    inside?: (x: number, y: number, z: number) => boolean,
  ): SoftBodyDesc {
    return SoftBodyDesc.sheet(origin, du, dv, nu, nv, false, inside);
  }

  /** Like {@link SoftBodyDesc.cloth}, closed around its `u` direction into a tube: particle (nu - 1, j) joins particle (0, j). */
  static clothTube(origin: Vec3, du: Vec3, dv: Vec3, nu: number, nv: number): SoftBodyDesc;
  /**
   * Rapier's `cloth_tube`: `numAlong` rings of `numAround` particles from `origin` to `origin + axis`, the radius going
   * linearly from `radiusStart` to `radiusEnd`; ring `k` is particles `k * numAround` to `(k + 1) * numAround - 1`.
   */
  static clothTube(
    origin: Vec3,
    axis: Vec3,
    radiusStart: number,
    radiusEnd: number,
    numAround: number,
    numAlong: number,
  ): SoftBodyDesc;
  static clothTube(origin: Vec3, a: Vec3, b: number | Vec3, c: number, d: number, e?: number): SoftBodyDesc {
    if (typeof b === 'number') {
      const axis = a,
        radiusStart = b,
        radiusEnd = c,
        around = d,
        along = e!;
      checkVec(origin, 'Tube origin');
      checkVec(axis, 'Tube axis');
      if (!(radiusStart >= 0 && radiusEnd >= 0 && Number.isFinite(radiusStart) && Number.isFinite(radiusEnd)))
        throw softError('Tube radii must be 0 or more metres.');
      count(around, 'A tube has particles around; the count', 3);
      count(along, 'A tube has rings along it; the count', 2);
      const length = Math.hypot(axis[0], axis[1], axis[2]);
      if (!(length > 0)) throw softError('The tube axis must have a length.');
      const k: Vec3 = [axis[0] / length, axis[1] / length, axis[2] / length],
        // Any unit vector across the axis, then the one across both.
        helper: Vec3 = Math.abs(k[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0],
        cross = (p: Vec3, q: Vec3): Vec3 => [
          p[1] * q[2] - p[2] * q[1],
          p[2] * q[0] - p[0] * q[2],
          p[0] * q[1] - p[1] * q[0],
        ],
        n1 = cross(k, helper),
        l1 = Math.hypot(n1[0], n1[1], n1[2]),
        u: Vec3 = [n1[0] / l1, n1[1] / l1, n1[2] / l1],
        v = cross(k, u),
        points: number[] = [];
      // The weave wraps its `u` direction, which here goes around: particle (a, k) is at index a * along + k.
      for (let a_ = 0; a_ < around; a_++)
        for (let ring = 0; ring < along; ring++) {
          const t = ring / (along - 1),
            radius = radiusStart + (radiusEnd - radiusStart) * t,
            angle = (2 * Math.PI * a_) / around;
          points.push(
            origin[0] + axis[0] * t + (u[0] * Math.cos(angle) + v[0] * Math.sin(angle)) * radius,
            origin[1] + axis[1] * t + (u[1] * Math.cos(angle) + v[1] * Math.sin(angle)) * radius,
            origin[2] + axis[2] * t + (u[2] * Math.cos(angle) + v[2] * Math.sin(angle)) * radius,
          );
        }
      const tube = SoftBodyDesc.woven(points, around, along, true);
      // Rapier numbers a tube ring by ring: ring k holds particles k * numAround to (k + 1) * numAround - 1.
      const renumber = (old: number): number => (old % along) * around + Math.floor(old / along);
      const moved = new Array<number>(points.length);
      for (let old = 0; old < around * along; old++) {
        const at = renumber(old);
        for (let c_ = 0; c_ < 3; c_++) moved[at * 3 + c_] = tube.positions[old * 3 + c_]!;
      }
      tube.positions = moved;
      tube.edgePairs = tube.edgePairs.map(renumber);
      tube.bendPairs = tube.bendPairs.map(renumber);
      tube.triangles = tube.triangles.map(renumber);
      return tube;
    }
    count(d, 'A tube has particles around; the count', 3);
    return SoftBodyDesc.sheet(origin, a, b, c, d, true);
  }

  private static sheet(
    origin: Vec3,
    du: Vec3,
    dv: Vec3,
    nu: number,
    nv: number,
    wrap: boolean,
    inside?: (x: number, y: number, z: number) => boolean,
  ): SoftBodyDesc {
    checkVec(origin, 'Cloth origin');
    checkVec(du, 'Cloth du');
    checkVec(dv, 'Cloth dv');
    count(nu, 'Cloth nu', 2);
    count(nv, 'Cloth nv', 2);
    const points: number[] = [];
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++)
        points.push(
          origin[0] + du[0] * i + dv[0] * j,
          origin[1] + du[1] * i + dv[1] * j,
          origin[2] + du[2] * i + dv[2] * j,
        );
    if (!inside) return SoftBodyDesc.woven(points, nu, nv, wrap);
    const kept = new Uint8Array(nu * nv);
    let cells = 0;
    for (let i = 0; i + 1 < nu; i++)
      for (let j = 0; j + 1 < nv; j++)
        if (
          inside(
            origin[0] + du[0] * (i + 0.5) + dv[0] * (j + 0.5),
            origin[1] + du[1] * (i + 0.5) + dv[1] * (j + 0.5),
            origin[2] + du[2] * (i + 0.5) + dv[2] * (j + 0.5),
          )
        ) {
          kept[i * nv + j] = 1;
          cells++;
        }
    if (cells === 0)
      throw softError(
        'The cloth has no cells: `inside` accepted no cell of the sheet; widen the sheet or accept more cells.',
      );
    return SoftBodyDesc.woven(points, nu, nv, wrap, kept);
  }

  /** The edges, triangles and threads of an `nu` by `nv` grid of particles, closed around `u` when `wrap`. */
  private static woven(points: number[], nu: number, nv: number, wrap: boolean, kept?: Uint8Array): SoftBodyDesc {
    const desc = new SoftBodyDesc(points);
    desc.grid = { nu, nv, wrap };
    desc.wovenSheet = true;
    const at = (i: number, j: number): number => (((i % nu) + nu) % nu) * nv + j;
    const last = wrap ? nu : nu - 1;
    // A sheet cut to an outline (`kept`, a flag for each cell by its first corner): a cell out of it is not there, and a
    // thread is there when a cell on either side of it is.
    const cell = (i: number, j: number): boolean =>
        j >= 0 && j + 1 < nv && (wrap || (i >= 0 && i < last)) && (!kept || kept[at(i, j)] === 1),
      weft = (i: number, j: number): boolean => cell(i, j) || cell(i - 1, j),
      warp = (i: number, j: number): boolean => cell(i, j) || cell(i, j - 1);
    for (let i = 0; i < last; i++)
      for (let j = 0; j < nv; j++) {
        if (j + 1 < nv && weft(i, j)) desc.edgePairs.push(at(i, j), at(i, j + 1));
        if (warp(i, j)) desc.edgePairs.push(at(i, j), at(i + 1, j));
        if (cell(i, j)) {
          desc.edgePairs.push(at(i, j), at(i + 1, j + 1), at(i + 1, j), at(i, j + 1));
          desc.triangles.push(at(i, j), at(i, j + 1), at(i + 1, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1));
        }
        if (j + 2 < nv && weft(i, j) && weft(i, j + 1)) desc.bendPairs.push(at(i, j), at(i, j + 2));
        if ((wrap || i + 2 < nu) && warp(i, j) && warp(i + 1, j)) desc.bendPairs.push(at(i, j), at(i + 2, j));
      }
    if (!wrap)
      for (let j = 0; j + 1 < nv; j++) {
        if (weft(nu - 1, j)) desc.edgePairs.push(at(nu - 1, j), at(nu - 1, j + 1));
        if (j + 2 < nv && weft(nu - 1, j) && weft(nu - 1, j + 1)) desc.bendPairs.push(at(nu - 1, j), at(nu - 1, j + 2));
      }
    // Which thread each edge is: along the weft (one `u` row), along the warp (one `v` column) or across a cell.
    const point = (k: number): Vec3 => [points[k * 3]!, points[k * 3 + 1]!, points[k * 3 + 2]!],
      apart = (k: number, l: number): number => {
        const [p, q] = [point(k), point(l)];
        return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      };
    for (let e = 0; e < desc.edgePairs.length; e += 2) {
      const a = desc.edgePairs[e]!,
        b = desc.edgePairs[e + 1]!,
        kind = Math.floor(a / nv) === Math.floor(b / nv) ? THREAD_WEFT : a % nv === b % nv ? THREAD_WARP : THREAD_SHEAR;
      desc.edgeKinds.push(kind);
      // A diagonal's cell: its other two corners share a row with one end and a column with the other. A thread's neighbour
      // across: the next thread of the same kind, one row (warp) or one column (weft) over, or the previous at the edge.
      let factor = 0;
      const [ia, ja, ib, jb] = [Math.floor(a / nv), a % nv, Math.floor(b / nv), b % nv];
      if (kind === THREAD_SHEAR) {
        const side1 = apart(a, ia * nv + jb),
          side2 = apart(a, ib * nv + ja),
          diagonal = apart(a, b);
        factor = side1 > 0 && side2 > 0 ? (diagonal * diagonal) / (2 * side1 * side2) : 0;
      } else if (kind === THREAD_WARP) {
        // Along u (the rows i), at column j: the cloth's width it carries is half the way to the column on each side, so a
        // thread at the cloth's edge carries half a cell and the threads' widths add up to the cloth's.
        const length = apart(a, b),
          across =
            ((cell(ia, ja - 1) ? apart(a, ia * nv + ja - 1) : 0) + (cell(ia, ja) ? apart(a, ia * nv + ja + 1) : 0)) / 2;
        factor = length > 0 ? across / length : 0;
      } else if (kind === THREAD_WEFT) {
        // Along v, in row i: half the way to the row on each side (round the tube when it wraps).
        const rows = points.length / 3 / nv,
          before = ia > 0 ? ia - 1 : wrap ? rows - 1 : -1,
          after = ia + 1 < rows ? ia + 1 : wrap ? 0 : -1,
          length = apart(a, b),
          across =
            ((before >= 0 && before !== ia && cell(before, ja) ? apart(a, before * nv + ja) : 0) +
              (after >= 0 && after !== ia && cell(ia, ja) ? apart(a, after * nv + ja) : 0)) /
            2;
        factor = length > 0 ? across / length : 0;
      }
      desc.edgeShear.push(factor);
    }
    if (!kept) return desc;
    // Drop the particles no kept cell uses and renumber the rest in the same order.
    const used = new Int32Array(nu * nv).fill(-1),
      left: number[] = [];
    for (const k of desc.triangles) used[k] = 0;
    for (let k = 0; k < used.length; k++)
      if (used[k] === 0) {
        used[k] = left.length / 3;
        left.push(points[k * 3]!, points[k * 3 + 1]!, points[k * 3 + 2]!);
      }
    const cut = new SoftBodyDesc(left),
      renumber = (list: number[]): number[] => list.map((k) => used[k]!);
    cut.wovenSheet = true;
    cut.edgePairs = renumber(desc.edgePairs);
    cut.bendPairs = renumber(desc.bendPairs);
    cut.triangles = renumber(desc.triangles);
    cut.edgeKinds = desc.edgeKinds;
    cut.edgeShear = desc.edgeShear;
    return cut;
  }

  /**
   * A woven sheet whose threads have springs of their own: like {@link SoftBodyDesc.cloth}, with the warp along `du` and the
   * weft along `dv`, and the material's `warpSoftness`, `weftSoftness` and `shearSoftness` (and `bendSoftness`) setting how
   * each resists (after Thomaszewski, Wacker and Strasser, 2006, "A consistent bending model for cloth simulation with corotational
   * subdivision finite elements", for the bend, and the separate stretch and shear of Baraff and Witkin, 1998, and Wang, O'Brien and Ramamoorthi, 2011, "Data-driven
   * elastic models for cloth": an orthotropic sheet's stretch along each thread and its shear are separate).
   */
  static clothAnisotropic(
    origin: Vec3,
    du: Vec3,
    dv: Vec3,
    nu: number,
    nv: number,
    warp?: SoftSoftness,
    weft?: SoftSoftness,
    shear?: SoftSoftness,
  ): SoftBodyDesc {
    const desc = SoftBodyDesc.cloth(origin, du, dv, nu, nv);
    // Rapier's `cloth_anisotropic` takes the three springs here; they are the material's thread springs.
    if (warp || weft || shear) {
      const material = desc.material.clone();
      if (warp) material.warpSoftness = { ...warp };
      if (weft) material.weftSoftness = { ...weft };
      if (shear) material.shearSoftness = { ...shear };
      desc.setMaterial(material);
    }
    return desc;
  }

  /**
   * A mesh of triangles as particles at its vertices (flat x, y, z) and edges along its triangle edges, plus bend edges that
   * join the two vertices across each shared edge (unless `bending` is false). Shape matching is on, as in Rapier's `trimesh`,
   * so the body keeps its shape until you soften it with `shapeMatchingSoftness`. `triangles()` gives the mesh back.
   */
  static trimesh(
    vertices: ArrayLike<number>,
    indices: ArrayLike<number>,
    { bending = true }: { bending?: boolean } = {},
  ): SoftBodyDesc {
    const desc = new SoftBodyDesc(vertices);
    if (indices.length % 3 !== 0 || indices.length === 0)
      throw softError('Indices must be triangles, three per triangle.');
    const seen = new Map<number, number>(),
      key = (a: number, b: number): number => (a < b ? a * desc.particleCount + b : b * desc.particleCount + a),
      opposite = new Map<number, number[]>();
    for (let t = 0; t < indices.length; t += 3) {
      const tri = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
      for (const v of tri)
        if (!Number.isInteger(v) || v < 0 || v >= desc.particleCount)
          throw softError(`Triangle index ${v} must be a vertex (0 to ${desc.particleCount - 1}).`);
      if (tri[0] === tri[1] || tri[1] === tri[2] || tri[0] === tri[2])
        throw softError(`Triangle ${t / 3} repeats a vertex; a triangle needs three different vertices.`);
      desc.triangles.push(...tri);
      for (let k = 0; k < 3; k++) {
        const a = tri[k]!,
          b = tri[(k + 1) % 3]!,
          third = tri[(k + 2) % 3]!,
          id = key(a, b);
        if (!seen.has(id)) {
          seen.set(id, desc.edgePairs.length / 2);
          desc.edgePairs.push(Math.min(a, b), Math.max(a, b));
        }
        const list = opposite.get(id) ?? [];
        list.push(third);
        opposite.set(id, list);
      }
    }
    if (bending)
      for (const list of opposite.values())
        if (list.length === 2 && list[0] !== list[1] && !seen.has(key(list[0]!, list[1]!))) {
          seen.set(key(list[0]!, list[1]!), -1);
          desc.bendPairs.push(Math.min(list[0]!, list[1]!), Math.max(list[0]!, list[1]!));
        }
    desc.shapeMatching = true;
    return desc;
  }

  /**
   * Makes the body's triangles collide with each other and with those of other bodies that have it on (Rapier's
   * `setSelfContacts`, default off): cloth falling on itself stays outside itself, a particle radius apart, found before it
   * passes through by a continuous point-triangle and edge-edge search. `friction` is Coulomb's coefficient between touching
   * cloth (default 0.3). The body needs triangles (`cloth`, `clothTube`, `trimesh`). It costs a search every piece of a step.
   */
  setSelfContacts(on: boolean, { friction = 0.3 }: { friction?: number } = {}): this {
    if (!(friction >= 0 && Number.isFinite(friction))) throw softError('Friction must be 0 or more.');
    this.selfContacts = on;
    this.selfFriction = friction;
    return this;
  }

  /**
   * Which colliders the particles meet, as a collider's packed `collisionGroups` word (membership in the high 16 bits, the
   * filter in the low 16): a particle meets a collider when each one's filter has a group the other is a member of.
   * Left out, every collider is met.
   */
  setCollisionGroups(groups: number): this {
    if (!Number.isInteger(groups) || groups < 0 || groups > 0xffffffff)
      throw softError("Collision groups must be a packed 32-bit word, as a collider's collisionGroups.");
    this.groups = groups;
    return this;
  }

  /**
   * A ball of triangles: an icosphere of the given `radius` about `center`, subdivided `detail` times (0 is 12 vertices, 2 the
   * default is 162), with edges, bend edges across shared edges and the volume held (Rapier's `sphere`), so it squashes and
   * springs back as a rubber ball does. Soften it with `setSoftness` and the material's `volumeSoftness`; inflate it with
   * `setVolumeFactor`.
   */
  static sphere(center: Vec3, radius: number, options: number | { detail?: number } = {}): SoftBodyDesc {
    // Rapier's `sphere` takes the number of subdivisions third.
    const detail = typeof options === 'number' ? options : (options.detail ?? 2);
    checkVec(center, 'Sphere centre');
    if (!(radius > 0 && Number.isFinite(radius))) throw softError('Sphere radius must be a positive number of metres.');
    count(detail, 'detail', 0);
    if (detail > 5) throw softError('A sphere is subdivided at most 5 times.');
    const t = (1 + Math.sqrt(5)) / 2;
    const points: Vec3[] = [
      [-1, t, 0],
      [1, t, 0],
      [-1, -t, 0],
      [1, -t, 0],
      [0, -1, t],
      [0, 1, t],
      [0, -1, -t],
      [0, 1, -t],
      [t, 0, -1],
      [t, 0, 1],
      [-t, 0, -1],
      [-t, 0, 1],
    ];
    let faces = [
      0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4,
      2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
    ];
    for (let level = 0; level < detail; level++) {
      const middle = new Map<number, number>(),
        next: number[] = [],
        mid = (a: number, b: number): number => {
          const key = a < b ? a * 100000 + b : b * 100000 + a;
          let m = middle.get(key);
          if (m === undefined) {
            m = points.length;
            points.push([
              (points[a]![0] + points[b]![0]) / 2,
              (points[a]![1] + points[b]![1]) / 2,
              (points[a]![2] + points[b]![2]) / 2,
            ]);
            middle.set(key, m);
          }
          return m;
        };
      for (let f = 0; f < faces.length; f += 3) {
        const a = faces[f]!,
          b = faces[f + 1]!,
          c = faces[f + 2]!,
          ab = mid(a, b),
          bc = mid(b, c),
          ca = mid(c, a);
        next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
      }
      faces = next;
    }
    const vertices: number[] = [];
    for (const p of points) {
      const length = Math.hypot(p[0], p[1], p[2]);
      vertices.push(
        center[0] + (p[0] / length) * radius,
        center[1] + (p[1] / length) * radius,
        center[2] + (p[2] / length) * radius,
      );
    }
    return SoftBodyDesc.trimesh(vertices, faces).setShapeMatching(false).setVolumeFactor(1);
  }

  /**
   * A soft volume from any closed triangle mesh: a
   * `@margoengine/geometry` primitive (`sphereGeometry(0.5)`), a core `Geometry`, a loaded glTF primitive
   * (`model.primitives[i]` of `@margoengine/gltf/pbr`, in its node's own space) or flat positions with indices. Vertices within
   * `weld` metres become one particle, so a mesh split at its normal or UV seams is one closed surface; its edges are
   * springs of `stiffness` Hz and `damping`, so it squashes and bounces, and it holds its volume, or, given `pressure`, is a
   * sealed shell of gas at that absolute pressure. It weighs `density` times its volume (and displaces water at that
   * density) unless `setMass` says otherwise. `body.sourceMesh` keeps each source vertex's particle and texture
   * coordinates, so `drawSoftBody(engine, body, {material})` (`@margoengine/gltf/soft-mesh`) draws the mesh, seams and
   * texture kept. With `tier: 'cells'` it is a solid instead: tetrahedra fitted to the mesh (see {@link SoftVolumeOptions.tier}),
   * elastic by a measured `material`, the mesh riding in them as the skin.
   * @throws MargoError (`unsupported`) for a mesh that is empty, not triangles, open or wound inward after welding, or an
   * option out of range.
   */
  static volume(mesh: SoftVolumeMesh, options: SoftVolumeOptions = {}): SoftBodyDesc {
    const {
      weld = 1e-5,
      stiffness = 20,
      damping = 0.1,
      density = 1000,
      radius = 0.01,
      pressure,
      ambientPressure,
      tier = 'surface',
      cellSize,
      refine,
      material,
      membrane,
    } = options;
    const flat = mesh && 'positions' in mesh,
      vertices = flat ? mesh.positions : mesh?.vertices,
      indices = mesh?.indices,
      stride = flat ? 3 : (mesh?.stride ?? (mesh && 'bounds' in mesh ? 6 : mesh && 'definition' in mesh ? 20 : 3));
    if (!vertices || !indices || typeof vertices.length !== 'number' || typeof indices.length !== 'number')
      throw volumeError(
        'SoftBodyDesc.volume needs a mesh: a geometry primitive {positions, indices}, a Geometry or {vertices, indices, stride}.',
      );
    if (!Number.isInteger(stride) || stride < 3 || vertices.length === 0 || vertices.length % stride !== 0)
      throw volumeError(
        `The mesh's vertices must be whole vertices of ${stride} floats, the position first; pass the stride it has.`,
      );
    const count = vertices.length / stride;
    if (indices.length === 0 || indices.length % 3 !== 0)
      throw volumeError('The mesh needs triangles: indices, three a triangle.');
    for (let i = 0; i < indices.length; i++)
      if (!Number.isInteger(indices[i]) || indices[i]! < 0 || indices[i]! >= count)
        throw volumeError(`Triangle index ${indices[i]} is not a vertex of the mesh (0 to ${count - 1}).`);
    for (let v = 0; v < count; v++)
      for (let a = 0; a < 3; a++)
        if (!Number.isFinite(vertices[v * stride + a]))
          throw volumeError(`Vertex ${v} of the mesh is not three finite numbers.`);
    const positive = (value: number, name: string, zero = false): void => {
      if (!(zero ? value >= 0 : value > 0) || !Number.isFinite(value))
        throw volumeError(`${name} must be a finite number ${zero ? 'of 0 or more' : 'above 0'} (got ${value}).`);
    };
    positive(weld, 'weld (metres)', true);
    positive(stiffness, 'stiffness (Hz)', true);
    positive(damping, 'damping (a ratio)', true);
    positive(density, 'density (kg/m^3)');
    positive(radius, 'radius (metres)', true);
    const welded = weldMesh(vertices, indices, stride, weld);
    if (!closedSurface(welded.triangles))
      throw volumeError(
        'A soft volume needs a closed mesh, each edge shared by two triangles wound one way; weld its seams (raise weld) or close its holes.',
      );
    const volume = meshVolume(welded.positions, welded.triangles);
    if (!(volume > 0))
      throw volumeError("The mesh's triangles face inward (its volume is negative); reverse their winding.");
    if (tier !== 'surface' && tier !== 'cells')
      throw volumeError(`tier is 'surface' or 'cells' (got ${String(tier)}).`);
    // Texture coordinates to draw it with: a geometry primitive's uvs, or TEXCOORD_0 at floats 12 and 13 of a glTF primitive's
    // packed vertex (position and 1, normal, tangent, uv0, uv1, colour).
    const given = flat ? mesh.uvs : undefined,
      uvs =
        given && given.length === count * 2 && Array.from(given).every(Number.isFinite)
          ? Float32Array.from(given)
          : !flat && 'definition' in mesh && stride === 20
            ? Float32Array.from({ length: count * 2 }, (_, i) => vertices[((i / 2) | 0) * 20 + 12 + (i % 2)]!)
            : null;
    if (refine !== undefined && tier !== 'cells')
      throw volumeError(
        "refine grades the cells of the 'cells' tier; the 'surface' tier's particles are the mesh's vertices.",
      );
    if (tier === 'cells') {
      if (pressure !== undefined)
        throw volumeError("A gas fill needs the 'surface' tier, a hollow shell; the 'cells' tier is solid.");
      const { min, max } = boundsOf(welded.positions),
        size = cellSize ?? Math.min(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 8;
      positive(size, 'cellSize (metres)');
      if (material !== undefined && !(material instanceof CellMaterial))
        throw volumeError('material must be a CellMaterial.');
      if (refine !== undefined) {
        const { at, cellSize: fine, growth = 0.4 } = refine ?? ({} as SoftVolumeRefine);
        if (!Array.isArray(at) || at.length !== 3 || !at.every(Number.isFinite))
          throw volumeError("refine.at is a point [x, y, z] in metres, in the mesh's own coordinates.");
        if (!(fine > 0 && fine < size))
          throw volumeError(`refine.cellSize is above 0 and below the cells' size, ${size} m (got ${String(fine)}).`);
        if (!(growth > 0 && growth <= 1))
          throw volumeError(`refine.growth is above 0 and at most 1 metre of cell a metre (got ${String(growth)}).`);
      }
      const grade = refine && radialGrading(refine.at, refine.cellSize, size, refine.growth ?? 0.4),
        stuffed = stuffMesh(grade ? grade.stretch(welded.positions) : welded.positions, welded.triangles, size),
        cellMaterial = (material ?? new CellMaterial()).clone();
      cellMaterial.density = density;
      grade?.relax(stuffed.positions);
      const desc = new SoftBodyDesc(stuffed.positions)
        .setCells(stuffed.cells, cellMaterial)
        .setSurface()
        .setParticleRadius(radius)
        .setDensity(density)
        .setSolver('vertex-block');
      desc.setSkin(
        Float64Array.from({ length: count * 3 }, (_, i) => vertices[((i / 3) | 0) * stride + (i % 3)]!),
        indices,
      );
      // Each source vertex's particle: the corner of its cell it weighs most on.
      const skin = desc.skin!,
        particles = Uint32Array.from({ length: count }, (_, v) => {
          let best = 0;
          for (let k = 1; k < 4; k++) if (skin.weight[v * 4 + k]! > skin.weight[v * 4 + best]!) best = k;
          return desc.cells[skin.cell[v]! * 4 + best]!;
        });
      desc.sourceMesh = { particles, indices: Uint32Array.from(indices), uvs };
      return desc;
    }
    if (membrane !== undefined) {
      if (tier !== 'surface' || pressure === undefined)
        throw volumeError(
          "A membrane is the shell of a gas fill: use the 'surface' tier and give pressure (the fill's absolute pressure in Pa).",
        );
      if (membrane === null || typeof membrane !== 'object')
        throw volumeError('membrane is {shearModulus, thickness}, in Pa and metres.');
      positive(membrane.shearModulus, 'membrane.shearModulus (Pa)');
      positive(membrane.thickness, 'membrane.thickness (metres)');
      if (membrane.burstStretch !== undefined && !(membrane.burstStretch > 1 && Number.isFinite(membrane.burstStretch)))
        throw volumeError(`membrane.burstStretch must be a finite stretch above 1 (got ${membrane.burstStretch}).`);
      const relaxation = membrane.relaxation;
      if (relaxation !== undefined) {
        if (relaxation === null || typeof relaxation !== 'object')
          throw volumeError(
            "membrane.relaxation is {strength, time}, a multiple of the sheet's stiffness and seconds.",
          );
        positive(relaxation.strength, "membrane.relaxation.strength (a multiple of the sheet's stiffness)");
        positive(relaxation.time, 'membrane.relaxation.time (seconds)');
      }
      const network = membrane.network;
      if (network !== undefined) {
        if (network === null || typeof network !== 'object')
          throw volumeError('membrane.network is {lockingStretch, entanglement}.');
        if (!(network.lockingStretch > 1 && Number.isFinite(network.lockingStretch)))
          throw volumeError(
            `membrane.network.lockingStretch must be a finite stretch above 1 (got ${network.lockingStretch}).`,
          );
        const share = network.entanglement ?? 0;
        if (!(share >= 0 && share < 1))
          throw volumeError(`membrane.network.entanglement is a share from 0 to below 1 (got ${share}).`);
        // The least I1 a sheet whose greater stretch is b can have is the uniaxial b^2 + 2 / b.
        if (
          membrane.burstStretch !== undefined &&
          membrane.burstStretch ** 2 + 2 / membrane.burstStretch >= 0.99 * 3 * network.lockingStretch ** 2
        )
          throw volumeError(
            `membrane.burstStretch ${membrane.burstStretch} lies past what the network can reach (lockingStretch ${network.lockingStretch}); lower it or raise lockingStretch.`,
          );
      }
    }
    const desc = SoftBodyDesc.trimesh(welded.positions, welded.triangles)
      .setShapeMatching(false)
      .setSoftness(stiffness, damping)
      .setParticleRadius(radius)
      .setDensity(density)
      .setMass(density * volume);
    if (membrane !== undefined) {
      // The sheet holds the shape; its edges are not springs as well.
      desc.edgePairs = [];
      desc.bendPairs = [];
      desc.edgeKinds = [];
      desc.edgeShear = [];
      desc.membrane = Math.fround(membrane.shearModulus * membrane.thickness);
      if (membrane.network) {
        // shearModulus = Gc (1 / 3 + 2 lm^2 / (3 (lm^2 - 1))) + Ge, the network's small-strain shear modulus.
        const lm2 = membrane.network.lockingStretch ** 2,
          share = membrane.network.entanglement ?? 0,
          sheet = membrane.shearModulus * membrane.thickness;
        desc.membrane = Math.fround((sheet * (1 - share)) / (1 / 3 + (2 * lm2) / (3 * (lm2 - 1))));
        desc.membraneEntangle = Math.fround(sheet * share);
        desc.membraneLock = Math.fround(3 * lm2);
      }
      desc.burstStretch = membrane.burstStretch ?? null;
      if (membrane.relaxation)
        desc.membraneRelax = [Math.fround(membrane.relaxation.strength), Math.fround(membrane.relaxation.time)];
      if (!(desc.membrane > 0 && Number.isFinite(desc.membrane)))
        throw volumeError('membrane.shearModulus times membrane.thickness must be a finite positive float32 (N/m).');
    }
    desc.sourceMesh = { particles: welded.particleOf, indices: Uint32Array.from(indices), uvs };
    return pressure === undefined
      ? desc.setVolumeFactor(1)
      : desc.setGasPressure({ pressure, ...(ambientPressure === undefined ? {} : { ambientPressure }) });
  }

  /**
   * Holds the enclosed volume of the body's closed triangle surface (outward-facing triangles) to `factor` times its volume
   * at creation: 1 keeps it, above 1 inflates, below 1 deflates (Rapier's `setVolumeFactor`). The spring is the material's
   * `volumeSoftness`; `null` turns it off.
   */
  setVolumeFactor(factor: number | null): this {
    if (factor !== null && !(factor > 0 && Number.isFinite(factor)))
      throw softError('Volume factor must be a positive number.');
    this.volumeFactor = factor;
    this.gas = null;
    return this;
  }

  /**
   * Fills a watertight, outward-wound triangle shell with ideal gas and replaces the volume target with pressure. On a
   * body of cells (`'vertex-block'` solver) it fills the one cavity the cells close around, solved in the cells' sweep;
   * the cells' wall must stay whole (no tearing, plastic flow, cracks, cuts, skin or membrane).
   */
  setGasPressure(options: SoftGasPressure): this {
    this.gas = checkedGas(options);
    this.volumeFactor = null;
    return this;
  }

  /**
   * Makes every edge and bend edge resist stretching and not squeezing, as Rapier's `tension_only`: a slack rope does not push,
   * a taut one pulls. With a list, only those edges (indices into the edges, then the bend edges).
   */
  setTensionOnly(edges: boolean | readonly number[] = true): this {
    if (typeof edges !== 'boolean') {
      const total = (this.edgePairs.length + this.bendPairs.length) / 2;
      for (const e of edges)
        if (!Number.isInteger(e) || e < 0 || e >= total) throw softError(`Edge ${e} is not one of the ${total} edges.`);
    }
    this.tension = typeof edges === 'boolean' ? edges : [...edges];
    return this;
  }

  /**
   * The dominance group of the body, from -128 to 127 as a rigid body's (default 0): the particles do not give way to a rigid
   * body of a higher group (it is as immovable to them as a fixed one), and a rigid body of a lower group is moved by the whole
   * correction while the particles hold their place.
   */
  setDominanceGroup(group: number): this {
    if (!Number.isInteger(group) || group < -128 || group > 127)
      throw softError('A dominance group must be a whole number from -128 to 127.');
    this.dominance = group;
    return this;
  }

  /** Whether the body may fall asleep (default true; see {@link SoftBody.canSleep}). */
  setCanSleep(on: boolean): this {
    this.canSleep = on;
    return this;
  }

  /**
   * Extra constraint passes for this body each piece of a step (Rapier's `setAdditionalSolverIterations`): the world runs
   * `iterations` plus the most any of its soft bodies ask for.
   */
  setAdditionalSolverIterations(passes: number): this {
    count(passes, 'passes', 0);
    this.additionalIterations = passes;
    return this;
  }

  /**
   * Gives the body a surface collider of its own when it is created (see {@link SoftBodies.createSurfaceCollider}) with these
   * settings. A body has none by default: its particles and faces meet rigid bodies in the soft step; a surface collider is for
   * rays and queries.
   */
  setSurfaceCollider(settings: Omit<ColliderSettings, 'offset' | 'rotation'> = {}): this {
    this.surfaceSettings = { ...settings };
    return this;
  }

  /** The body has no surface collider of its own (the default). */
  setNoSurfaceCollider(): this {
    this.surfaceSettings = null;
    return this;
  }

  /**
   * Whether the surface collider knows its outside (Rapier's `setOriented`), so a point inside a closed surface is found
   * inside by queries; false makes a shell. Left out, it is oriented when the surface is closed: a body that holds a volume,
   * has a skin, or whose triangles close a surface wound one way (a body of cells' surface, and each piece of a cut).
   */
  setOriented(oriented: boolean): this {
    this.oriented = oriented;
    return this;
  }

  /** Turns shape matching on or off (on for `trimesh`, off otherwise). It pulls the particles toward their rest shape. */
  setShapeMatching(on: boolean): this {
    this.shapeMatching = on;
    return this;
  }

  /**
   * A solid block of tetrahedral cells: `counts` cubes along x, y and z of side `cell` metres from `origin`, each cut into six
   * tetrahedra around a diagonal (Kuhn's triangulation, which matches across the faces of neighbouring cubes). Particle
   * (i, j, k) has index `(i * (ny + 1) + j) * (nz + 1) + k`. Pass `inside` to keep only the cubes whose centre it accepts, which
   * carves a ball, a ring or any other solid out of the grid; particles no kept cube uses are dropped and the rest renumbered in
   * the same order.
   */
  static solid(
    origin: Vec3,
    cell: number,
    counts: readonly [number, number, number],
    inside?: (x: number, y: number, z: number) => boolean,
    material: CellMaterial = new CellMaterial(),
  ): SoftBodyDesc {
    checkVec(origin, 'Block origin');
    if (!(cell > 0 && Number.isFinite(cell))) throw softError('Cell size must be a positive number of metres.');
    const [nx, ny, nz] = counts.map((n) => count(n, 'Cell counts', 1)) as [number, number, number],
      py = ny + 1,
      pz = nz + 1,
      id = (i: number, j: number, k: number): number => (i * py + j) * pz + k,
      used = new Int32Array((nx + 1) * py * pz).fill(-1),
      kept: [number, number, number][] = [];
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < ny; j++)
        for (let k = 0; k < nz; k++)
          if (
            !inside ||
            inside(origin[0] + (i + 0.5) * cell, origin[1] + (j + 0.5) * cell, origin[2] + (k + 0.5) * cell)
          )
            kept.push([i, j, k]);
    if (kept.length === 0)
      throw softError(
        'The solid has no cells: `inside` accepted no cube of the grid; widen the grid or accept more cubes.',
      );
    for (const [i, j, k] of kept)
      for (let a = 0; a < 2; a++)
        for (let b = 0; b < 2; b++) for (let c = 0; c < 2; c++) used[id(i + a, j + b, k + c)] = 0;
    const points: number[] = [];
    for (let i = 0; i <= nx; i++)
      for (let j = 0; j < py; j++)
        for (let k = 0; k < pz; k++)
          if (used[id(i, j, k)] === 0) {
            used[id(i, j, k)] = points.length / 3;
            points.push(origin[0] + i * cell, origin[1] + j * cell, origin[2] + k * cell);
          }
    const tets: number[] = [];
    // The six paths from a cube's first corner to its last along its edges.
    const paths = [
      [0, 4, 6, 7],
      [0, 4, 5, 7],
      [0, 2, 6, 7],
      [0, 2, 3, 7],
      [0, 1, 5, 7],
      [0, 1, 3, 7],
    ];
    for (const [i, j, k] of kept) {
      const corner = (n: number): number => used[id(i + ((n >> 2) & 1), j + ((n >> 1) & 1), k + (n & 1))]!;
      for (const path of paths) tets.push(corner(path[0]!), corner(path[1]!), corner(path[2]!), corner(path[3]!));
    }
    const desc = new SoftBodyDesc(points).setCells(tets, material).setSurface();
    desc.radius = cell * 0.25;
    return desc;
  }

  /** A solid box of tetrahedral cells, `size` metres from `origin`, cut into `counts` cubes along each axis (see {@link SoftBodyDesc.solid}). */
  static box(
    origin: Vec3,
    size: Vec3,
    counts: readonly [number, number, number],
    material: CellMaterial = new CellMaterial(),
  ): SoftBodyDesc {
    checkVec(size, 'Block size');
    const cell = size[0] / counts[0];
    if (
      !(cell > 0) ||
      Math.abs(size[1] / counts[1] - cell) > cell * 1e-6 ||
      Math.abs(size[2] / counts[2] - cell) > cell * 1e-6
    )
      throw softError('A box has cubic cells: size divided by counts must be the same along every axis.');
    return SoftBodyDesc.solid(origin, cell, counts, undefined, material);
  }

  /** Rapier's `cuboid`: a box of cells of `halfExtents` around `centre`, cut into `counts` cubes along each axis (see {@link SoftBodyDesc.box}). */
  static cuboid(
    centre: Vec3,
    halfExtents: Vec3,
    counts: readonly [number, number, number],
    material: CellMaterial = new CellMaterial(),
  ): SoftBodyDesc {
    checkVec(centre, 'Cuboid centre');
    checkVec(halfExtents, 'Cuboid half extents');
    return SoftBodyDesc.box(
      [centre[0] - halfExtents[0], centre[1] - halfExtents[1], centre[2] - halfExtents[2]],
      [halfExtents[0] * 2, halfExtents[1] * 2, halfExtents[2] * 2],
      counts,
      material,
    );
  }

  /**
   * Cells that fill a closed triangle mesh (flat vertices, three indices a triangle, outward): a lattice of cubes of side `size`
   * metres over the mesh's box, every cube kept that holds or touches the mesh, each cut into six tetrahedra. The body contains the
   * mesh rather than following it exactly, as Rapier's `volumetric` does. With `skinned` the mesh rides in the cells as a skin
   * (see {@link SoftBodyDesc.setSkin}), read back with `body.meshVertices()`.
   */
  static volumetric(
    vertices: ArrayLike<number>,
    indices: ArrayLike<number>,
    size: number,
    skinned = false,
    material: CellMaterial = new CellMaterial(),
  ): SoftBodyDesc {
    if (vertices.length % 3 !== 0 || vertices.length === 0 || indices.length % 3 !== 0 || indices.length === 0)
      throw softError('A volumetric body needs a mesh: vertices three numbers each, indices three to a triangle.');
    if (!(size > 0 && Number.isFinite(size))) throw softError('Cell size must be a positive number of metres.');
    for (let i = 0; i < indices.length; i++)
      if (!Number.isInteger(indices[i]) || indices[i]! < 0 || indices[i]! >= vertices.length / 3)
        throw softError(`Index ${indices[i]} must be a vertex (0 to ${vertices.length / 3 - 1}).`);
    const { min, max } = boundsOf(vertices),
      counts = [0, 1, 2].map((a) => Math.max(1, Math.ceil((max[a]! - min[a]!) / size - 1e-9))) as [
        number,
        number,
        number,
      ],
      desc = SoftBodyDesc.solid(min, size, counts, reaches(vertices, indices, size), material);
    return skinned ? desc.setSkin(vertices, indices) : desc;
  }

  /**
   * A mesh that rides in the cells: each of its vertices is bound to the cell that holds it, at that cell's barycentric
   * coordinates, and `body.meshVertices()` reads the vertices where the cells have taken them. Draw the skin, not the cells.
   */
  setSkin(vertices: ArrayLike<number>, indices: ArrayLike<number>): this {
    if (this.cells.length === 0) throw softError('A skin needs cells to ride in: build the body with cells first.');
    this.skin = bindSkin(vertices, indices, this.positions, this.cells);
    return this;
  }

  /** Opens a weak triangular patch automatically when its cell reaches the specified tensile strain. */
  setTensileSeam(seam: SoftTensileSeam | null): this {
    this.tensileSeam = seam;
    return this;
  }

  /** Lets an overstretched cell start or extend a tensile crack inside its volume with no authored path. */
  setTensileNucleation(openingStrain: number | null): this {
    this.tensileNucleation = openingStrain;
    return this;
  }

  /**
   * Continues a straight crack at an existing bonded face under opening, sliding or tearing.
   * The three mode toughnesses are in J/m². Use an elastic isotropic solid in its small-strain
   * range. Supply a finite cut or enable tensile nucleation to start the crack. Pass null to clear.
   */
  setCoplanarFractureToughness(toughness: readonly [opening: number, sliding: number, tearing: number] | null): this {
    if (
      toughness !== null &&
      (!Array.isArray(toughness) ||
        toughness.length !== 3 ||
        [0, 1, 2].some((i) => !(toughness[i]! > 0 && Number.isFinite(toughness[i]))))
    )
      throw softError(
        'A coplanar crack needs three finite positive mode energies in J/m². Pass opening, sliding and tearing toughness.',
      );
    this.coplanarToughness = toughness && [toughness[0], toughness[1], toughness[2]];
    return this;
  }

  /**
   * Gives the body tetrahedral cells: four particle indices per cell, the shape the particles stand in now as the cell's rest
   * shape. A cell listed left-handed has its last two corners swapped. The cells carry the body's elasticity (and its plastic
   * flow and tearing, see {@link CellMaterial}), and when no mass was set they give each particle its share of their density.
   */
  setCells(tets: ArrayLike<number>, material?: CellMaterial): this {
    if (tets.length % 4 !== 0) throw softError('Cells must be four particle indices each.');
    const next: number[] = [];
    for (let t = 0; t < tets.length / 4; t++) {
      const four = [0, 1, 2, 3].map((k) => tets[t * 4 + k]!);
      for (const index of four)
        if (!Number.isInteger(index) || index < 0 || index >= this.particleCount)
          throw softError(`Cell ${t} uses ${index}, which is not a particle; use 0 to ${this.particleCount - 1}.`);
      if (new Set(four).size !== 4)
        throw softError(`Cell ${t} repeats a particle; a cell needs four different particles.`);
      if (!(Math.abs(tetDeterminant(this.positions, four[0]!, four[1]!, four[2]!, four[3]!)) > MIN_TET_DETERMINANT))
        throw softError(
          `Cell ${t} is flat: its four particles lie in one plane; move one off it so the cell has a volume.`,
        );
      next.push(...four);
    }
    this.cells = next;
    this.cellMaterials = null;
    if (material) this.setCellMaterial(material);
    return this;
  }
  /**
   * Adds every edge of every cell as a structural edge that is not one already (rest length the distance now), so the edges and
   * the cells hold the body together: a `'volume'` cell holds only its volume, and these hold its shape. Edges of the cells never
   * overlap an edge set before.
   */
  addCellEdges(): this {
    const have = new Set<number>(),
      n = this.particleCount;
    for (let e = 0; e < this.edgePairs.length; e += 2)
      have.add(
        Math.min(this.edgePairs[e]!, this.edgePairs[e + 1]!) * n + Math.max(this.edgePairs[e]!, this.edgePairs[e + 1]!),
      );
    for (let t = 0; t < this.cells.length; t += 4)
      for (let a = 0; a < 4; a++)
        for (let b = a + 1; b < 4; b++) {
          const i = this.cells[t + a]!,
            j = this.cells[t + b]!,
            key = Math.min(i, j) * n + Math.max(i, j);
          if (!have.has(key)) {
            have.add(key);
            this.edgePairs.push(i, j);
          }
        }
    return this;
  }
  /**
   * Gives the body the triangles of the surface of its cells (every face a single cell has, facing outward): what a surface collider
   * is made of, and how a body of cells that tears gets surfaces on its cracks. `box`, `solid`, `volumetric` and `cuboid` call it.
   */
  setSurface(): this {
    this.triangles = boundaryTriangles(this.cells, this.positions);
    return this;
  }
  /** Picks how the body's cells are solved, Rapier's `setSolver` (see {@link SoftSolver}). */
  setSolver(solver: SoftSolver): this {
    this.solver = checkedSolver(solver);
    return this;
  }
  /** Adds an axial modulus in pascals along a rest-space direction. Zero clears it. */
  setFiberStiffness(direction: Vec3, modulus: number): this {
    this.fiber = softFiber(direction, modulus);
    return this;
  }
  /** Uses a full orthotropic elastic law in the vertex-block solver. Pass null to clear it. */
  setOrthotropicStiffness(material: SoftOrthotropy | null): this {
    const elastic = material ? orthotropicWords(material) : null;
    const strength = material?.strength ? strengthWords(material.strength) : null;
    const band = material && strength ? criticalBandLengths(material, strength) : null;
    this.orthotropy = elastic;
    this.orthotropicStrength = strength;
    this.crackBand = band;
    this.inheritedBand = false;
    return this;
  }
  /** Replaces the cells' material (copied). */
  setCellMaterial(material: CellMaterial): this {
    checkCellMaterial(material);
    this.cellMaterial = material.clone();
    this.cellMaterials = null;
    return this;
  }
  /** Set one reversible Neo-Hookean material per cell, ordered like the tetrahedra. Materials are copied. */
  setCellMaterials(materials: readonly CellMaterial[]): this {
    if (!Array.isArray(materials) || this.cells.length === 0 || materials.length !== this.cells.length / 4)
      throw new MargoError('state', 'Cell materials must match the tetrahedra. Give one material for every cell.');
    const copied = new Map<CellMaterial, CellMaterial>();
    const next = Array.from(materials, (material) => {
      const existing = copied.get(material);
      if (existing) return existing;
      if (!material || material.model !== 'neo-hookean' || material.yieldStrain !== 0 || material.tearStrain !== 0)
        throw new MargoError(
          'state',
          'Layered cells need reversible Neo-Hookean materials. Choose that model and clear plastic and tearing strain.',
        );
      checkCellMaterial(material);
      const [mu, lambda] = material.lame();
      if (
        !(
          Math.fround(mu) > 0 &&
          Number.isFinite(Math.fround(mu + lambda)) &&
          Math.fround(material.density) > 0 &&
          Number.isFinite(Math.fround(material.density))
        )
      )
        throw new MargoError(
          'state',
          'A layer material exceeds the native coefficient range. Use representable pascals and kilograms per cubic metre.',
        );
      const copy = Object.freeze(material.clone());
      copied.set(material, copy);
      return copy;
    });
    this.cellMaterial = next[0]!.clone();
    this.cellMaterials = Object.freeze(next);
    return this;
  }
  /**
   * Groups of particles held to their rest shape by shape matching (Mueller et al. 2005): each group is pulled toward its rest
   * shape turned and moved to where the group stands, as an implicit spring of `hertz` natural frequency, so it is stable at any
   * stiffness. A cluster keeps a body's overall shape whatever the cells do; the groups may overlap.
   */
  setClusters(groups: readonly ArrayLike<number>[], hertz: number): this {
    if (!(hertz > 0 && Number.isFinite(hertz)))
      throw softError('Cluster stiffness must be a positive number of hertz.');
    this.clusterGroups = groups.map((group, g) => {
      if (group.length < 4) throw softError(`Cluster ${g} has at least four particles.`);
      return Array.from(group, (index) => {
        if (!Number.isInteger(index) || index < 0 || index >= this.particleCount)
          throw softError(`Cluster ${g} uses ${index}, which is not a particle; use 0 to ${this.particleCount - 1}.`);
        return index;
      });
    });
    this.clusterHertz = hertz;
    return this;
  }
  /** @internal The masses the body is created with: the cells' density where none was given. */
  resolvedMasses(): number[] {
    if (!this.massGiven && this.cells.length === 0 && this.wovenSheet && this.material.arealDensity) {
      // A woven sheet given no mass weighs what its fabric weighs.
      const masses = this.areaMasses(this.material.arealDensity);
      return masses.map((m, i) => (m > 0 ? m : this.masses[i]!));
    }
    if (this.massGiven || this.cells.length === 0) return this.masses;
    const out = new Array<number>(this.particleCount).fill(0);
    for (let t = 0; t < this.cells.length; t += 4) {
      const density = this.cellMaterials?.[t / 4]?.density ?? this.cellMaterial.density;
      const volume =
        Math.abs(
          tetDeterminant(this.positions, this.cells[t]!, this.cells[t + 1]!, this.cells[t + 2]!, this.cells[t + 3]!),
        ) / 6;
      for (let k = 0; k < 4; k++) out[this.cells[t + k]!]! += (density * volume) / 4;
    }
    return out.map((m, i) => (m > 0 ? m : this.masses[i]!));
  }

  /** Replaces the structural edges, as pairs of particle indices. */
  setEdges(pairs: ArrayLike<number>): this {
    this.edgePairs = this.checkPairs(pairs, 'Edge');
    this.edgeKinds = [];
    this.edgeShear = [];
    return this;
  }
  /** Replaces the bend edges, as pairs of particle indices. */
  setBendEdges(pairs: ArrayLike<number>): this {
    this.bendPairs = this.checkPairs(pairs, 'Bend edge');
    return this;
  }
  /** Adds structural edges between particles that may belong to pieces joined with `append`; rest length is the distance now. */
  addEdges(pairs: ArrayLike<number>): this {
    this.edgePairs.push(...this.checkPairs(pairs, 'Edge'));
    return this;
  }
  private checkPairs(pairs: ArrayLike<number>, label: string): number[] {
    if (pairs.length % 2 !== 0) throw softError(`${label}s must be pairs of particle indices.`);
    const out: number[] = [];
    for (let i = 0; i < pairs.length; i++) {
      const index = pairs[i]!;
      if (!Number.isInteger(index) || index < 0 || index >= this.particleCount)
        throw softError(`${label} index ${index} must be a particle (0 to ${this.particleCount - 1}).`);
      out.push(index);
    }
    for (let i = 0; i < out.length; i += 2)
      if (out[i] === out[i + 1])
        throw softError(`${label} ${i / 2} joins particle ${out[i]} to itself; an edge needs two different particles.`);
    return out;
  }
  /** Merges another description in: its particles follow this one's, and its indices are shifted to match. */
  append(other: SoftBodyDesc): this {
    const base = this.particleCount;
    const byCell =
      this.cellMaterials || other.cellMaterials
        ? [
            ...(this.cellMaterials ?? this.cells.filter((_, i) => i % 4 === 0).map(() => this.cellMaterial)),
            ...(other.cellMaterials ?? other.cells.filter((_, i) => i % 4 === 0).map(() => other.cellMaterial)),
          ]
        : null;
    // Two bodies merged are no longer one grid.
    if (other.particleCount) this.grid = null;
    if (other.particleCount) this.wovenSheet = false;
    this.positions.push(...other.positions);
    for (const t of other.triangles) this.triangles.push(t + base);
    this.shapeMatching = this.shapeMatching || other.shapeMatching;
    this.masses.push(...other.masses);
    // The kinds stay in step with the edges: pad what has none with 0 (any other edge).
    while (this.edgeKinds.length < this.edgePairs.length / 2) this.edgeKinds.push(0);
    for (let e = 0; e < other.edgePairs.length / 2; e++) this.edgeKinds.push(other.edgeKinds[e] ?? 0);
    while (this.edgeShear.length < this.edgePairs.length / 2) this.edgeShear.push(0);
    for (let e = 0; e < other.edgePairs.length / 2; e++) this.edgeShear.push(other.edgeShear[e] ?? 0);
    for (const p of other.edgePairs) this.edgePairs.push(p + base);
    for (const p of other.bendPairs) this.bendPairs.push(p + base);
    for (const p of other.pinned) this.pinned.add(p + base);
    if (other.cells.length && !this.cells.length) {
      this.cellMaterial = other.cellMaterial.clone();
      this.fiber = other.fiber;
      this.orthotropy = other.orthotropy;
      this.orthotropicStrength = other.orthotropicStrength;
      this.crackBand = other.crackBand;
    }
    for (const p of other.cells) this.cells.push(p + base);
    this.cellMaterials = byCell;
    for (const group of other.clusterGroups) this.clusterGroups.push(group.map((p) => p + base));
    if (other.clusterGroups.length && !this.clusterHertz) this.clusterHertz = other.clusterHertz;
    this.massGiven ||= other.massGiven;
    return this;
  }
  /** Particles that never move (infinite mass) unless a kinematic target moves them. */
  setPinnedParticles(indices: ArrayLike<number>): this {
    const next = new Set<number>();
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i]!;
      if (!Number.isInteger(index) || index < 0 || index >= this.particleCount)
        throw softError(`Pinned index ${index} must be a particle (0 to ${this.particleCount - 1}).`);
      next.add(index);
    }
    this.pinned = next;
    return this;
  }
  /**
   * Makes a woven sheet of `fabric` (see {@link FABRICS}): its material's shear the fabric's, and each particle the fabric's
   * areal density times a third of the area of the triangles around it.
   * @throws RangeError for a body with no triangles.
   */
  setFabric(fabric: Fabric): this {
    if (this.triangles.length === 0)
      throw softError('A fabric is a woven sheet; give it a body of triangles (cloth, clothTube, trimesh).');
    if (!(fabric.arealDensity > 0 && Number.isFinite(fabric.arealDensity)))
      throw softError('A fabric needs a positive areal density in kg/m^2; set arealDensity.');
    const material = this.material.clone();
    material.shear = { ...fabric.shear };
    material.tensile = { warp: { ...fabric.tensile.warp }, weft: { ...fabric.tensile.weft } };
    material.arealDensity = fabric.arealDensity;
    material.bending = { ...fabric.bending };
    this.setMaterial(material);
    const masses = this.areaMasses(fabric.arealDensity);
    if (masses.some((m) => !(m > 0)))
      throw softError(
        'Every particle of a fabric lies on a triangle with an area; remove loose particles and degenerate triangles.',
      );
    return this.setMasses(masses);
  }
  /** Each particle `density` (kg/m^2) times a third of the area of the triangles around it. */
  private areaMasses(density: number): number[] {
    const masses = new Array<number>(this.particleCount).fill(0),
      p = this.positions;
    for (let t = 0; t < this.triangles.length; t += 3) {
      const [a, b, c] = [this.triangles[t]! * 3, this.triangles[t + 1]! * 3, this.triangles[t + 2]! * 3],
        u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!],
        v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!],
        area =
          0.5 * Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!),
        share = (density * area) / 3;
      for (const k of [a, b, c]) masses[k / 3]! += share;
    }
    return masses;
  }
  /** Mass of every particle in kilograms (default 1). */
  setParticleMass(mass: number): this {
    if (!(mass > 0 && Number.isFinite(mass))) throw softError('Particle mass must be a positive number of kilograms.');
    this.masses.fill(mass);
    this.massGiven = true;
    return this;
  }
  /** Total mass, shared evenly. */
  setMass(mass: number): this {
    if (!(mass > 0 && Number.isFinite(mass))) throw softError('Mass must be a positive number of kilograms.');
    return this.setParticleMass(mass / this.particleCount);
  }
  /** One mass per particle. */
  setMasses(masses: ArrayLike<number>): this {
    if (masses.length !== this.particleCount) throw softError(`Give ${this.particleCount} masses, one per particle.`);
    const next = Array.from(masses);
    if (next.some((m) => !(m > 0 && Number.isFinite(m)))) throw softError('Every particle mass must be positive.');
    this.masses = next;
    this.massGiven = true;
    return this;
  }
  /** Contact thickness of every particle in metres, and of the body's faces against rigid bodies (default: for a body of triangles the circumradius of its widest triangle; else half the shortest structural edge, or 0.01 with none). */
  setParticleRadius(radius: number): this {
    if (!(radius >= 0 && Number.isFinite(radius))) throw softError('Particle radius must be 0 or more metres.');
    this.radius = radius;
    return this;
  }
  /** Edge and bend edge stiffness as one spring, Rapier's `setSoftness`. */
  setSoftness(naturalFrequency: number, dampingRatio: number): this {
    return this.setMaterial(
      Object.assign(SoftBodyMaterial.uniform(naturalFrequency, dampingRatio), { tearStrain: this.material.tearStrain }),
    );
  }
  /** Replaces the material (copied). */
  setMaterial(material: SoftBodyMaterial): this {
    checkMaterial(material);
    this.material = material.clone();
    return this;
  }
  /** Stretch fraction that tears an edge (0, the default, never): Rapier's `setEdgeTearResistance`. */
  setEdgeTearResistance(strain: number): this {
    const next = this.material.clone();
    next.tearStrain = strain;
    return this.setMaterial(next);
  }
  /** How much gravity pulls: 1 is the world's gravity (default), 0 none. */
  setGravityScale(scale: number): this {
    if (!Number.isFinite(scale)) throw softError('Gravity scale must be a number.');
    this.gravity = scale;
    return this;
  }
  /** Air drag: speed falls off as 1 / (1 + dt * damping) (default 0). */
  setLinearDamping(damping: number): this {
    if (!(damping >= 0 && Number.isFinite(damping))) throw softError('Linear damping must be 0 or more.');
    this.damping = damping;
    return this;
  }
  /**
   * Whether a triangle sheet (a cloth or trimesh without tetrahedral cells) feels the air (default true). Each face takes flat-plate drag from
   * the air moving through it, relative to {@link SoftBodies.wind} (still air when none is set). A `SailForce` on the body
   * supplies its air loads instead, and turns this off while it is attached.
   */
  setAirDrag(on: boolean): this {
    this.airDrag = on;
    return this;
  }
  /** @internal */ airDrag = true;
  /**
   * How the body's faces meet the air ({@link SoftAerodynamics}; every field has a default): each face of a cloth is a thin
   * plate that takes lift and drag as the air meets it, attached flow below its stall and separated flow above. Pass `null` for
   * the defaults (a square plate).
   * @throws RangeError for a value out of its range.
   */
  setAerodynamics(aero: SoftAerodynamics | null): this {
    this.aero = checkedAero(aero ?? {});
    return this;
  }
  /** @internal */ aero: AeroLaw = checkedAero({});
  /**
   * Long range attachments (Kim, Chentanez and Mueller 2012): each free particle is tied to its nearest pinned particle and
   * may stand no farther from it than `stretch` times its rest distance through the cloth (the shortest path over the edges).
   * A hanging sheet then cannot sag past its threads however long it is and however few passes the step takes, which iterating
   * the edges alone only reaches over many passes; slack, folds and swinging stay free. `null` (the default) ties nothing.
   * Anchors are pinned or kinematic particles; the ties are worked out again when a pin changes or the body tears.
   * @throws RangeError for a stretch below 1 or not finite.
   */
  setTethers(stretch: number | null = 1): this {
    this.tethers = checkedTethers(stretch);
    return this;
  }
  /** @internal */ tethers: number | null = null;
  /**
   * Skinned cloth (motion constraints, as character cloth is tied in games and DCC tools): each particle is held within
   * `maxDistance` metres of where the character's skin carries it ({@link SoftBody.setSkinnedPositions}), and, with a
   * `backstop`, no more than that far behind the skin along its normal. A particle with 0 rides the skin exactly (it is
   * pinned to it, and anchors tethers); one with `Infinity` is free. Give one number for every particle or one a particle.
   * The skinned positions start where the particles are when the body is made. `null` removes the constraints.
   * @throws RangeError for a negative or NaN distance, or a list that is not one a particle.
   */
  setSkinConstraints(
    maxDistance: number | ArrayLike<number> | null,
    backstop: number | ArrayLike<number> | null = null,
  ): this {
    if (maxDistance === null) {
      this.skinMax = null;
      this.skinBack = null;
      return this;
    }
    this.skinMax = skinValues(maxDistance, this.particleCount, 'max distance');
    this.skinBack = backstop === null ? null : skinValues(backstop, this.particleCount, 'backstop');
    return this;
  }
  /** @internal Each particle's max distance from its skinned point, or null for a body that is not skinned. */
  skinMax: Float32Array | null = null;
  /** @internal Each particle's backstop (Infinity: none), or null for none. */ skinBack: Float32Array | null = null;
  /**
   * The density of the body's material, kg/m^3, for the water it displaces in {@link SoftBodies.water}: each particle
   * displaces its mass over this, so the water holds it up by that volume's weight and its acceleration pushes on it.
   * Left out, the body displaces nothing (a cloth, whose sheet's added mass and drag the water still takes).
   */
  setDensity(density: number): this {
    if (!(density > 0 && Number.isFinite(density)))
      throw softError("A soft body's density is a finite number of kg/m^3 above 0; pass one.");
    this.density = density;
    return this;
  }
  /** @internal */ density: number | null = null;
  /** Moves every particle by this vector when the body is created. */
  setTranslation(translation: Vec3): this {
    checkVec(translation, 'Translation');
    this.shift = [...translation];
    return this;
  }
}

/** Options of {@link SoftBodies.attach}. */
export interface SoftBodiesOptions {
  /** Stops waiting for the kernel to load. */
  signal?: AbortSignal;
  /** Pieces each fixed step is cut into (default 8): more make stiff bodies stiffer and steadier. */
  substeps?: number;
  /** Constraint passes per piece (default 2). */
  iterations?: number;
  /**
   * Threads that solve the bodies of cells (`tier: 'cells'`), the caller's among them (default 1, at most 8). Each pass
   * sweeps the bodies' cells: with more than one thread the bodies are dealt out in a fixed order, a body whole to one
   * thread and about as many cells to each, and swept at once. Bodies share no cell, so every count steps to the same
   * bits as one thread, and a snapshot taken at one count of threads continues the same at it. One body, however large,
   * is one thread's: threads help a scene of many bodies. Everything else in the step (ropes, cloth, shells, contacts)
   * runs on the caller's thread. More than one needs shared memory and a thread that may wait: Node, or a worker of a
   * cross-origin-isolated page. {@link SoftBodies.threadWork} counts what each thread swept.
   */
  threads?: number;
}

/** Reported once a step tears edges: which edges of which body. */
export interface SoftTearEvent {
  body: SoftBody;
  /** Edge indices, as `body.edges()` numbers them. */
  edges: number[];
  /** Cell indices, as `body.cells()` numbers them: the tetrahedra that tore, empty when only edges did. */
  cells: number[];
  /** Replacements for the old body, empty if the operation kept it. An internal incision can return one body. */
  pieces: SoftBody[];
  /** Where a particle of `body` (numbered as it was) went: a place in each piece it is part of; none when the body stayed whole. */
  destination(particle: number): SoftDestination[];
}

/** A soft body in a world: read and move its particles, apply forces, pin it, tear it. */
export class SoftBody {
  /** @internal */ cellMaterials: readonly CellMaterial[] | null = null;
  /** @internal */ constructor(
    private readonly owner: SoftBodies,
    /** The number that names this body in its world; it drops by one when an earlier body is removed. */
    public handle: number,
    /** @internal */ public firstParticle: number,
    /** @internal */ public particles: number,
    /** @internal */ public firstEdge: number,
    /** @internal */ public edgeTotal: number,
    /** @internal */ public structural: number,
    /** @internal */ public masses: Float32Array,
    /** @internal */ public material: SoftBodyMaterial,
    /** @internal */ public cellRange: CellRange = NO_CELLS,
    /** @internal */ public cellMaterial: CellMaterial = new CellMaterial(),
  ) {}
  /** @internal */ removed = false;
  /** @internal */ cellsTornSeen = new Set<number>();
  /** @internal The principal-strain limit inherited by uncracked regions of a split body. */
  tensileNucleation: number | null = null;
  /** @internal */ coplanarToughness: readonly [opening: number, sliding: number, tearing: number] | null = null;
  /** @internal The skin, and the cells (four particle indices each) it was bound against. */ skin: Skin | null = null;
  /** @internal */ skinCells = new Uint32Array(0);
  /** @internal Where each particle stood when the last step began (x, y, z), for drawing between steps. */ previous =
    new Float32Array(0);
  /** @internal */ clusterInfo: ClusterInfo[] = [];
  /** @internal Native solver mode. It is restored with the cell flags. */
  get solverKind(): SoftSolver {
    return this.owner.cellSolver(this);
  }
  set solverKind(solver: SoftSolver) {
    this.owner.setCellSolver(this, checkedSolver(solver));
  }
  /** The authored rest-space reinforcement, if the body has one. */
  get fiber(): SoftFiber | null {
    this.check();
    return this.owner.cellFiber(this);
  }
  /** @internal The native axes and stiffness copied through a cut. */
  get orthotropy(): readonly number[] | null {
    this.check();
    return this.owner.cellOrthotropy(this);
  }
  /** @internal The first cell's authored failure limits. */
  get orthotropicStrength(): readonly number[] | null {
    this.check();
    return this.owner.cellOrthotropicStrength(this);
  }
  /** @internal The material's critical length per tensile and shear channel. */
  get crackBand(): readonly number[] | null {
    this.check();
    return this.owner.cellCrackBand(this);
  }
  /** @internal The cluster of all the particles, once the root body is asked for. */ rootCluster = -1;
  /** @internal */ force: Vec3 = [0, 0, 0];
  /** @internal */ pointForces = new Map<number, Vec3>();
  /** @internal */ tornSeen = new Set<number>();
  /** @internal The sides a face-cutting tear ran along that are still joined at both ends (slits a later cut opens). */
  crackSides = new Set<string>();
  /** @internal */ triangleList = new Uint32Array(0);
  /** @internal The wall of the cavity a body of cells holds its gas in, wound to face out of the gas, or null. */
  chamber: Uint32Array | null = null;
  /** @internal The gas's own ambient pressure, Pa, that the world's overpressure field is added to (SoftBodies.overpressure). */
  ambientBase = 0;
  /** @internal The fixed body that holds this body's surface collider, once it has one. */
  surface: PhysicsBody | null = null;
  /** @internal The settings its surface collider was made with, to make it again on a snapshot's restore. */
  surfaceSettings: Omit<ColliderSettings, 'offset' | 'rotation'> | null = null;
  /** @internal Whether shape matching holds this body. */ matched = false;
  /** @internal Which thread each structural edge is (see SoftBodyDesc.edgeKinds); empty for a body that is not a woven sheet. */
  edgeKinds = new Uint8Array(0);
  /** @internal A shear edge's spring per unit of shear rigidity (see SoftBodyDesc.edgeShear). */
  edgeShear = new Float32Array(0);
  /** @internal Whether its faces feel the air (SoftBodyDesc.setAirDrag). */ airDrag = true;
  /** @internal Its long range attachments' allowed stretch, or null for none (SoftBodyDesc.setTethers). */ tetherStretch:
    | number
    | null = null;
  /** @internal How many tethers it holds now. */ tetherCount = 0;
  /** @internal How its faces meet the air (SoftBodyDesc.setAerodynamics). */ aero: AeroLaw = checkedAero({});
  /** How the body's faces meet the air ({@link SoftBodyDesc.setAerodynamics}), with every default filled in. */
  get aerodynamics(): Required<SoftAerodynamics> {
    const { aspectRatio, drag, vortexLift, friction } = this.aero;
    return { aspectRatio, drag, vortexLift, friction };
  }
  /** Changes how the body's faces meet the air, from the next step ({@link SoftBodyDesc.setAerodynamics}). */
  setAerodynamics(aero: SoftAerodynamics | null): this {
    this.check();
    this.aero = checkedAero(aero ?? {});
    return this;
  }
  /** The angle in radians, from 0 to pi/2, past which the air leaves its faces (where attached flow would pass the plate's square-on normal force). */
  get stallAngle(): number {
    return this.aero.stall;
  }
  /** @internal Each particle's max distance from its skinned point (see SoftBodyDesc.setSkinConstraints). */
  skinMax: Float32Array | null = null;
  /** @internal Each particle's backstop behind the skin, Infinity for none. */ skinBack: Float32Array | null = null;
  /** @internal Where the skin held each particle at the end of the last step, and where it holds it at the end of the next. */
  skinFrom: Float32Array = new Float32Array(0);
  /** @internal */ skinTo: Float32Array = new Float32Array(0);
  /** @internal The skin's unit normal at each particle (all zero: no backstop there). */ skinNormal = new Float32Array(
    0,
  );
  /** @internal Which particles the skin pinned (a max distance of 0), so that letting them go leaves the user's pins. */
  skinPins = new Uint8Array(0);
  /** Whether the body is tied to a skin ({@link SoftBodyDesc.setSkinConstraints}). */
  get skinned(): boolean {
    return this.skinMax !== null;
  }
  /** The farthest particle `index` may stray from its skinned point (Infinity when the body is not skinned). */
  maxDistance(index: number): number {
    this.check(index);
    return this.skinMax ? this.skinMax[index]! : Number.POSITIVE_INFINITY;
  }
  /** How far particle `index` may go behind the skin along its normal (Infinity: no backstop). */
  backstop(index: number): number {
    this.check(index);
    return this.skinBack ? this.skinBack[index]! : Number.POSITIVE_INFINITY;
  }
  /** Where the skin holds particle `index` at the end of the next step. */
  skinnedPosition(index: number): Vec3 {
    this.check(index);
    if (!this.skinMax)
      throw new MargoError('state', 'The body is not skinned; give it SoftBodyDesc.setSkinConstraints.');
    return [this.skinTo[3 * index]!, this.skinTo[3 * index + 1]!, this.skinTo[3 * index + 2]!];
  }
  /**
   * Ties the body to a skin, or with `null` lets it go ({@link SoftBodyDesc.setSkinConstraints}): the skinned points start
   * where the particles are now, unless the body was skinned already.
   */
  setSkinConstraints(
    maxDistance: number | ArrayLike<number> | null,
    backstop: number | ArrayLike<number> | null = null,
  ): this {
    this.check();
    const max = maxDistance === null ? null : skinValues(maxDistance, this.particles, 'max distance'),
      back = maxDistance === null || backstop === null ? null : skinValues(backstop, this.particles, 'backstop');
    this.applySkin(max, back);
    this.wake();
    return this;
  }
  /** @internal Sets the constraints: pins the particles held at 0 and lets go of those the skin no longer pins. */
  applySkin(max: Float32Array | null, back: Float32Array | null): void {
    const n = this.particles;
    if (max && !this.skinMax) {
      this.skinFrom = this.particlePositions();
      this.skinTo = this.skinFrom.slice();
      this.skinNormal = new Float32Array(3 * n);
      this.skinPins = new Uint8Array(n);
    }
    for (let i = 0; i < n; i++) {
      const held = max !== null && max[i] === 0;
      if (held && !this.skinPins[i]) {
        this.skinPins[i] = 1;
        if (!this.isParticlePinned(i)) this.setParticlePinned(i, true);
        else this.skinPins[i] = 2;
      } else if (!held && this.skinPins[i]) {
        if (this.skinPins[i] === 1) this.setParticlePinned(i, false);
        this.skinPins[i] = 0;
      }
    }
    this.skinMax = max;
    this.skinBack = back;
  }
  /**
   * Where the skin holds each particle at the end of the next step, as flat x, y, z (three numbers a particle), and the skin's
   * outward normal there for the backstop (unit length is not needed; a zero normal has no backstop). Call it each frame
   * before the step with the skinned mesh's vertices ({@link skinVertices} skins them from a skeleton). Over the step each
   * skinned point moves at a steady speed from where it was to these, so a fast arm sweeps its sleeve through the swing, not
   * to its end. With `teleport` the skin jumps (a cut, a respawn): the particles move with their points and keep their speed.
   * @throws RangeError for a list that is not three numbers a particle, or a number that is not finite.
   */
  setSkinnedPositions(
    positions: ArrayLike<number>,
    normals: ArrayLike<number> | null = null,
    { teleport = false }: { teleport?: boolean } = {},
  ): this {
    this.check();
    if (!this.skinMax)
      throw new MargoError('state', 'The body is not skinned; give it SoftBodyDesc.setSkinConstraints.');
    const n = this.particles;
    if (positions.length !== 3 * n)
      throw softError(`Give ${3 * n} skinned coordinates, three a particle (got ${positions.length}).`);
    if (normals !== null && normals.length !== 3 * n)
      throw softError(`Give ${3 * n} normal coordinates, three a particle (got ${normals.length}).`);
    let moved = false;
    for (let k = 0; k < 3 * n; k++) {
      const v = positions[k]!;
      if (!Number.isFinite(v)) throw softError(`Skinned coordinate ${k} is ${v}; give finite numbers.`);
      if (v !== this.skinTo[k]) moved = true;
    }
    if (teleport) {
      const { x, y, z } = this.c;
      for (let i = 0; i < n; i++) {
        const row = this.firstParticle + i;
        x[row] = x[row]! + positions[3 * i]! - this.skinTo[3 * i]!;
        y[row] = y[row]! + positions[3 * i + 1]! - this.skinTo[3 * i + 1]!;
        z[row] = z[row]! + positions[3 * i + 2]! - this.skinTo[3 * i + 2]!;
      }
      this.skinFrom.set(positions);
    }
    this.skinTo.set(positions);
    if (normals !== null)
      for (let i = 0; i < n; i++) {
        const nx = normals[3 * i]!,
          ny = normals[3 * i + 1]!,
          nz = normals[3 * i + 2]!,
          length = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (!Number.isFinite(length)) throw softError(`Normal ${i} is not finite; give finite numbers.`);
        const scale = length > 0 ? 1 / length : 0;
        this.skinNormal[3 * i] = nx * scale;
        this.skinNormal[3 * i + 1] = ny * scale;
        this.skinNormal[3 * i + 2] = nz * scale;
      }
    if (moved || teleport) this.wake();
    return this;
  }
  /** The stretch its long range attachments allow, or null when it has none ({@link SoftBodyDesc.setTethers}). */
  get tethers(): number | null {
    return this.tetherStretch;
  }
  /** How many particles are tied to a pin now. */
  get tetheredParticles(): number {
    return this.tetherCount;
  }
  /** Ties the body's particles to its pins, or with `null` lets them go ({@link SoftBodyDesc.setTethers}). */
  setTethers(stretch: number | null = 1): this {
    this.check();
    this.tetherStretch = checkedTethers(stretch);
    this.owner.tethersDirty = true;
    this.wake();
    return this;
  }
  /** @internal Its material's density (SoftBodyDesc.setDensity), or null when it displaces no water. */ density:
    | number
    | null = null;
  /** @internal The particle radius given to it, for a rope's diameter in the water. */ waterRadius: number | null =
    null;
  /** @internal How many `SailForce`s supply its air loads: while any does, the default drag leaves it alone. */ airLoads = 0;
  /** @internal Whether its surface holds a volume, and the volume at rest. */ volumeOn = false;
  /** @internal A membrane's mu H (N/m, 0 for none) and per triangle its rest shape's inverse (4) and rest area. */ membrane = 0;
  /** @internal */ membraneRest: Float32Array = new Float32Array(0);
  /** @internal A network membrane's Ge H and 3 lambda_max^2 (SoftBodyDesc.membraneLock). */ membraneEntangle = 0;
  /** @internal */ membraneLock = 0;
  /** @internal A relaxing membrane's arm (SoftBodyDesc.membraneRelax), and the kernel row its first triangle was last laid at (-1: not yet). */ membraneRelax: [
    number,
    number,
  ] = [0, 0];
  /** @internal */ membraneRow = -1;
  /** @internal */ burstStretch: number | null = null;
  /** @internal Its open vents (openVent). */ vents: SoftVent[] = [];
  /** @internal Its cues still to come, by time (cue). */ cues: SoftCue[] = [];
  /** @internal The gusts blowing on it, each with the clock time it began (cue). */ gusts: {
    gust: SoftGust;
    start: number;
  }[] = [];
  /** @internal The pulls under way, each with where its particles began and the clock time it began (cue). */ pulls: {
    pull: SoftPull;
    from: number[];
    start: number;
  }[] = [];
  /** @internal The target shape (flat positions) it is drawn toward, its pull in rad/s and the last rotation found. */
  target: Float64Array | null = null;
  /** @internal */ targetOmega = 0;
  /** @internal */ targetRotation: number[] = [0, 0, 0, 1];
  /** @internal The water a closed body displaced at its last step in `SoftBodies.water`, m^3. */ displaced = 0;
  /** @internal */ surfaceRest = 0;
  /** @internal */ canSleepFlag = true;
  /** @internal */ asleep = false;
  /** @internal Seconds the body has been still. */ quiet = 0;
  /** @internal The packed groups the particles meet colliders by; undefined meets every collider. */ collisionGroups:
    | number
    | undefined = undefined;
  /** @internal */ dominance = 0;
  /**
   * The grid of a body built by `cloth`, `clothAnisotropic` or `clothTube`: `nu` by `nv` particles, particle (i, j) at
   * index `i * nv + j`, and whether it closes around `u` (a tube); null for any other body, a merged one included. A
   * renderer reads its texture coordinates from it (`@margoengine/gltf/soft-mesh`).
   */
  grid: { readonly nu: number; readonly nv: number; readonly wrap: boolean } | null = null;
  /**
   * The mesh a body built by `SoftBodyDesc.volume` came from: for each of its vertices the particle it follows
   * (`particles`), and its triangles over those vertices (`indices`); null for any other body, a piece of a split one
   * included. A renderer draws the source mesh, seams and texture coordinates kept, from it (`@margoengine/gltf/soft-mesh`).
   */
  sourceMesh: SoftSourceMesh | null = null;
  /** @internal */ additionalIterations = 0;
  /** @internal */ oriented: boolean | undefined = undefined;
  /** @internal Whether its triangles are in the cloth contact search, and how rough the cloth is. */ selfContacts = false;
  /** @internal */ selfFriction = 0;
  /** @internal How far its triangles are held from each other: its radius, and at most half its shortest edge. */
  selfThickness = 0;

  /** False once the body was removed. */
  get valid(): boolean {
    return !this.removed;
  }
  /**
   * This body's debug lines, for `PhysicsDebugView.add(body)` (`@margoengine/physics/debug-view`): its edges coloured by
   * strain and its contacts (the options of {@link SoftBodies.debugRender}, `stress` and `contacts` on by default), and,
   * for a body that holds a volume or a gas, a cross at its centre of mass, white at its rest volume, towards red as it
   * swells and towards blue as it is squeezed (full colour 20 percent off).
   */
  debugRender(options: SoftDebugOptions = {}): { vertices: Float32Array; colors: Float32Array } {
    this.check();
    const lines = this.owner.debugLines([this], { stress: true, contacts: true, ...options });
    if (!this.volumeOn) return lines;
    const [x, y, z] = this.centerOfMass(),
      ratio = this.owner.surfaceVolume(this) / this.surfaceRest,
      k = Math.min(1, Math.abs(ratio - 1) / 0.2),
      color = ratio >= 1 ? [1, 1 - k, 1 - k, 1] : [1 - k, 1 - k, 1, 1],
      r = 0.05,
      cross = [x - r, y, z, x + r, y, z, x, y - r, z, x, y + r, z, x, y, z - r, x, y, z + r],
      vertices = new Float32Array(lines.vertices.length + cross.length),
      colors = new Float32Array(lines.colors.length + (cross.length / 3) * 4);
    vertices.set(lines.vertices);
    vertices.set(cross, lines.vertices.length);
    colors.set(lines.colors);
    for (let i = lines.colors.length; i < colors.length; i += 4) colors.set(color, i);
    return { vertices, colors };
  }
  /** @internal Whether an optional soft solver may step this body. */
  belongsTo(soft: SoftBodies): boolean {
    return this.owner === soft && this.valid;
  }
  private check(index?: number): void {
    if (this.removed) throw new MargoError('state', 'Soft body was removed; create a new one with SoftBodies.create.');
    if (index !== undefined && (!Number.isInteger(index) || index < 0 || index >= this.particles))
      throw softError(`Particle ${index} must be in this body (0 to ${this.particles - 1}).`);
  }
  private get c(): ReturnType<SoftBodies['columns']> {
    return this.owner.columns();
  }
  numParticles(): number {
    return this.particles;
  }
  /** World position of one particle. */
  particlePosition(index: number): Vec3 {
    this.check(index);
    const { x, y, z } = this.c,
      row = this.firstParticle + index;
    return [x[row]!, y[row]!, z[row]!];
  }
  /**
   * Every particle's position as flat x, y, z: a copy, so it is safe to keep, written into `target` when one is given
   * (three numbers a particle), so a frame loop allocates nothing.
   */
  particlePositions(target?: Float32Array): Float32Array {
    this.check();
    if (target !== undefined && (!(target instanceof Float32Array) || target.length !== this.particles * 3))
      throw softError(
        `particlePositions needs a Float32Array target of ${this.particles * 3} numbers, three a particle.`,
      );
    const { x, y, z } = this.c,
      out = target ?? new Float32Array(this.particles * 3);
    for (let i = 0; i < this.particles; i++) {
      const row = this.firstParticle + i;
      out[i * 3] = x[row]!;
      out[i * 3 + 1] = y[row]!;
      out[i * 3 + 2] = z[row]!;
    }
    return out;
  }
  /**
   * Every particle's position between the last two steps, as flat x, y, z: where it stood when the last step began, moved by
   * `alpha` of the way to where the step left it (the rigid bodies' {@link Physics.sync} does the same), so a body drawn each
   * frame moves smoothly when the frame rate and the step rate differ, and inside a motion-blur shutter. `alpha` defaults to the
   * world's {@link Physics.alpha} and is held to 0..1; at 1 it is {@link SoftBody.particlePositions}. A teleport
   * (`setParticlePosition`) leaves no trail. Writes into `out` when given (three numbers a particle).
   * @throws RangeError for an alpha that is not a number, or an `out` of the wrong length.
   */
  interpolatedPositions(
    alpha: number = this.owner.alpha,
    out: Float32Array = new Float32Array(this.particles * 3),
  ): Float32Array {
    this.check();
    if (!Number.isFinite(alpha))
      throw softError('Interpolation alpha must be a finite number; pass a value from 0 to 1.');
    if (out.length !== this.particles * 3)
      throw softError(
        `out holds ${out.length} numbers for ${this.particles} particles; pass three numbers a particle.`,
      );
    const a = alpha > 1 ? 1 : alpha < 0 ? 0 : alpha,
      { x, y, z } = this.c,
      before = this.previous;
    for (let i = 0; i < this.particles; i++) {
      const row = this.firstParticle + i,
        o = i * 3;
      out[o] = before[o]! + a * (x[row]! - before[o]!);
      out[o + 1] = before[o + 1]! + a * (y[row]! - before[o + 1]!);
      out[o + 2] = before[o + 2]! + a * (z[row]! - before[o + 2]!);
    }
    return out;
  }
  /**
   * The skin's vertices between the last two steps (see {@link SoftBody.interpolatedPositions}): the skin of
   * {@link SoftBody.meshVertices} carried by the interpolated particles. Empty for a body with no skin.
   * @throws RangeError for an alpha that is not a number.
   */
  interpolatedMeshVertices(alpha: number = this.owner.alpha): Float32Array {
    const skin = this.skin;
    if (!skin) {
      this.check();
      return new Float32Array(0);
    }
    const at = this.interpolatedPositions(alpha),
      out = new Float32Array(skin.cell.length * 3);
    for (let i = 0; i < skin.cell.length; i++) {
      const cell = skin.cell[i]!;
      for (let k = 0; k < 4; k++) {
        const p = this.skinCells[cell * 4 + k]! * 3,
          w = skin.weight[i * 4 + k]!;
        out[i * 3] = out[i * 3]! + w * at[p]!;
        out[i * 3 + 1] = out[i * 3 + 1]! + w * at[p + 1]!;
        out[i * 3 + 2] = out[i * 3 + 2]! + w * at[p + 2]!;
      }
    }
    return out;
  }
  /** @internal Keeps where every particle stands now, as the start of the next step. */
  remember(): void {
    const { x, y, z } = this.c;
    if (this.previous.length !== this.particles * 3) this.previous = new Float32Array(this.particles * 3);
    for (let i = 0; i < this.particles; i++) {
      const row = this.firstParticle + i;
      this.previous[i * 3] = x[row]!;
      this.previous[i * 3 + 1] = y[row]!;
      this.previous[i * 3 + 2] = z[row]!;
    }
  }
  particleVelocity(index: number): Vec3 {
    this.check(index);
    const { vx, vy, vz } = this.c,
      row = this.firstParticle + index;
    return [vx[row]!, vy[row]!, vz[row]!];
  }
  particleVelocities(): Float32Array {
    this.check();
    const { vx, vy, vz } = this.c,
      out = new Float32Array(this.particles * 3);
    for (let i = 0; i < this.particles; i++) {
      const row = this.firstParticle + i;
      out[i * 3] = vx[row]!;
      out[i * 3 + 1] = vy[row]!;
      out[i * 3 + 2] = vz[row]!;
    }
    return out;
  }
  /** Teleports a particle: contacts do not see the move. Use {@link SoftBody.setParticleKinematicTarget} to drive one. */
  setParticlePosition(index: number, position: Vec3): this {
    this.check(index);
    this.wake();
    checkVec(position, 'Position');
    const { x, y, z, px, py, pz } = this.c,
      row = this.firstParticle + index;
    x[row] = px[row] = position[0];
    y[row] = py[row] = position[1];
    z[row] = pz[row] = position[2];
    // A teleport leaves no trail between steps.
    if (this.previous.length === this.particles * 3) this.previous.set(position, index * 3);
    return this;
  }
  setParticleVelocity(index: number, velocity: Vec3): this {
    this.check(index);
    this.wake();
    checkVec(velocity, 'Velocity');
    const { vx, vy, vz } = this.c,
      row = this.firstParticle + index;
    vx[row] = velocity[0];
    vy[row] = velocity[1];
    vz[row] = velocity[2];
    return this;
  }
  /** Pins a particle (it holds still, a rigid anchor for the others) or releases it with its mass back and its velocity kept. */
  setParticlePinned(index: number, pinned: boolean): this {
    this.check(index);
    this.wake();
    const { w, pflags } = this.c,
      row = this.firstParticle + index;
    if (pinned) {
      w[row] = 0;
      pflags[row] = pflags[row]! | PINNED;
    } else {
      w[row] = 1 / this.masses[index]!;
      pflags[row] = pflags[row]! & ~(PINNED | TARGETED);
    }
    if (this.tetherStretch !== null) this.owner.tethersDirty = true;
    return this;
  }
  /**
   * Pins a particle to a rigid body at the point where it is now, as Rapier's `attachParticle`: the body's pose carries the
   * particle, and the particle's pull is the body's weight on it, so a rope hangs a crate and a crate drags a rope. A particle
   * may be pinned to several bodies. It ends when the body or this soft body is removed, or with {@link SoftBody.detachParticle}.
   */
  attachParticle(index: number, body: PhysicsBody): this {
    this.check(index);
    this.wake();
    this.owner.attach(this, index, body);
    return this;
  }
  /** Lets a particle go from one rigid body, or from all of them. Returns false when it was not pinned. */
  detachParticle(index: number, body?: PhysicsBody): boolean {
    this.check(index);
    return this.owner.release(this, index, body);
  }
  isParticlePinned(index: number): boolean {
    this.check(index);
    return (this.c.pflags[this.firstParticle + index]! & PINNED) !== 0;
  }
  /**
   * Pins a particle and moves it to `position` over the next step, at a steady speed, so contacts and friction see it move.
   * It stays pinned there.
   */
  setParticleKinematicTarget(index: number, position: Vec3): this {
    this.check(index);
    this.wake();
    checkVec(position, 'Target');
    this.setParticlePinned(index, true);
    const { tx, ty, tz, pflags } = this.c,
      row = this.firstParticle + index;
    tx[row] = position[0];
    ty[row] = position[1];
    tz[row] = position[2];
    pflags[row] = pflags[row]! | TARGETED;
    return this;
  }
  /**
   * The water a closed body displaced at its last step in `SoftBodies.water`, in cubic metres: the volume its surface
   * encloses below the waterline, as the water's pressure on it measures it (0 out of the water, or for a body that holds
   * no volume).
   */
  displacedVolume(): number {
    this.check();
    return this.displaced;
  }
  /** The volume the body's closed triangle surface encloses now, in cubic metres (0 for a body that holds no volume). */
  surfaceVolume(): number {
    this.check();
    return this.volumeOn ? this.owner.surfaceVolume(this) : 0;
  }
  /** Changes the volume the body holds: `factor` times the volume it was made with (null lets it go). */
  setVolumeFactor(factor: number | null): this {
    this.check();
    if (factor !== null && !(factor > 0 && Number.isFinite(factor)))
      throw softError('Volume factor must be a positive number.');
    if (factor !== null && !this.volumeOn)
      throw softError('This body needs a closed triangle surface to hold a volume.');
    this.owner.setVolume(this, factor);
    return this.wake();
  }

  /** Changes the fill of a body created with a closed volume, using its current volume by default. */
  setGasPressure(options: SoftGasPressure): this {
    this.check();
    if (!this.volumeOn)
      throw softError('This body has no closed volume. Create it with SoftBodyDesc.setGasPressure or setVolumeFactor.');
    if (this.cellRange.count && !this.chamber)
      throw softError(
        'This body of cells was made without gas. Give its descriptor a fill with SoftBodyDesc.setGasPressure.',
      );
    const gas = checkedGas(options);
    this.owner.setGas(this, gasProduct(gas, this.owner.surfaceVolume(this)), gas.ambientPressure!);
    return this.wake();
  }

  /** Current absolute pressures in Pa and enclosed volume in m³, or null while the gas constraint is disabled. */
  gasState(): SoftGasState | null {
    this.check();
    return this.owner.gasState(this);
  }

  /**
   * Opens a hole in a gas shell at a particle: every step the gas leaves through it as an ideal gas through an orifice
   * (choked above a pressure ratio of 1.89 for air), taken down by `dischargeCoefficient`, and the jet pushes the shell back
   * at the particle against its outward normal, so a loose balloon flies. The shell's gas stays at one temperature. Vents of
   * one body share its gas's `gasConstant`, `temperature` and `heatCapacityRatio`. Returns the vent's number.
   * @throws MargoError (`unsupported`) for a body that holds no gas or an option out of range.
   */
  openVent(options: SoftVentOptions): number {
    this.vents.push(this.resolveVent(options));
    return this.vents.length - 1;
  }

  /** @internal A vent's settings checked and resolved, as openVent would add them. */
  resolveVent(options: SoftVentOptions): SoftVent {
    this.check();
    if (this.owner.gasState(this) === null)
      throw volumeError(
        'A vent lets gas out of a gas shell; give the body a pressure (SoftVolumeOptions.pressure) first.',
      );
    const {
      particle,
      area,
      dischargeCoefficient = 0.61,
      gasConstant = 287.05,
      temperature = 293.15,
      heatCapacityRatio = 1.4,
    } = options ?? ({} as SoftVentOptions);
    if (!Number.isInteger(particle) || particle < 0 || particle >= this.particles)
      throw volumeError(`A vent's particle must be one of the body's (0 to ${this.particles - 1}); got ${particle}.`);
    const above = (value: number, least: number, name: string): void => {
      if (!(value > least) || !Number.isFinite(value))
        throw volumeError(`${name} must be a finite number above ${least} (got ${value}).`);
    };
    above(area, 0, 'A vent area (m²)');
    above(dischargeCoefficient, 0, 'dischargeCoefficient');
    if (dischargeCoefficient > 1) throw volumeError(`dischargeCoefficient is at most 1 (got ${dischargeCoefficient}).`);
    above(gasConstant, 0, 'gasConstant (J/(kg K))');
    above(temperature, 0, 'temperature (K)');
    above(heatCapacityRatio, 1, 'heatCapacityRatio');
    const vent: SoftVent = { particle, area, dischargeCoefficient, gasConstant, temperature, heatCapacityRatio },
      first = this.vents[0];
    if (
      first &&
      (first.gasConstant !== gasConstant ||
        first.temperature !== temperature ||
        first.heatCapacityRatio !== heatCapacityRatio)
    )
      throw volumeError(
        'The vents of one body let out one gas: give each the same gasConstant, temperature and heatCapacityRatio.',
      );
    return vent;
  }

  /**
   * Places a cue: at `at` seconds of the soft world's clock ({@link SoftBodies.time}) the body takes an impulse, a poke, a
   * blast, a vent, its vents' closing, a target shape, a gust, a pull or a tear (a cloth's film events: a gust blows through
   * its faces' own drag and lift, a pull drags particles as a hand would, a tear parts the edges round a point), at the
   * start of the first step that begins then or later, so a
   * film's events land on the frame the director put them on and replay the same after a snapshot. Cues at one time run in
   * the order they were placed. Each is checked when placed (a vent's gas when it opens).
   * @throws MargoError (`unsupported`) for a cue with no time, a time in the past, or an action out of range.
   */
  cue(cue: SoftCue): this {
    this.check();
    const at = (cue as { at?: unknown })?.at;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < this.owner.time)
      throw volumeError(`A cue's at is a time in seconds, now (${this.owner.time}) or later (got ${String(at)}).`);
    const keys = ['impulse', 'poke', 'blast', 'vent', 'closeVents', 'target', 'gust', 'pull', 'tear'].filter(
      (key) => key in cue,
    );
    if (keys.length !== 1)
      throw volumeError('A cue holds one action: impulse, poke, blast, vent, closeVents, target, gust, pull or tear.');
    const finite = (v: unknown, name: string): void => {
      if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite))
        throw volumeError(`${name} is three finite numbers.`);
    };
    const number = (v: unknown, name: string): void => {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw volumeError(`${name} is a finite number.`);
    };
    if ('impulse' in cue) finite(cue.impulse, 'A cue impulse');
    if ('poke' in cue) {
      finite(cue.poke?.impulse, 'A poke impulse');
      finite(cue.poke?.point, 'A poke point');
      number(cue.poke?.radius, 'A poke radius (metres)');
    }
    if ('blast' in cue) {
      finite(cue.blast?.center, 'A blast centre');
      number(cue.blast?.magnitude, 'A blast magnitude (N s)');
      number(cue.blast?.radius, 'A blast radius (metres)');
    }
    if ('vent' in cue) this.resolveVent(cue.vent);
    if ('target' in cue) this.checkedTarget(cue.target?.shape ?? null, cue.target?.frequency);
    const positive = (v: unknown, name: string): void => {
      if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0))
        throw volumeError(`${name} is a finite number above 0.`);
    };
    if ('gust' in cue) {
      finite(cue.gust?.center, 'A gust centre');
      finite(cue.gust?.velocity, 'A gust velocity (m/s)');
      positive(cue.gust?.radius, 'A gust radius (metres)');
      positive(cue.gust?.duration, 'A gust duration (seconds)');
      if (!(this.triangleList.length > 0))
        throw volumeError('A gust blows on faces: give the body triangles (a cloth).');
    }
    if ('pull' in cue) {
      const list = cue.pull?.particles;
      if (
        !Array.isArray(list) ||
        list.length === 0 ||
        !list.every((i) => Number.isInteger(i) && i >= 0 && i < this.particles)
      )
        throw volumeError(`A pull's particles are indices from 0 to ${this.particles - 1}.`);
      finite(cue.pull.offset, 'A pull offset (metres)');
      positive(cue.pull.duration, 'A pull duration (seconds)');
    }
    if ('tear' in cue) {
      finite(cue.tear?.point, 'A tear point');
      positive(cue.tear?.radius, 'A tear radius (metres)');
    }
    let k = this.cues.length;
    while (k > 0 && this.cues[k - 1]!.at > at) k--;
    this.cues.splice(k, 0, cue);
    return this;
  }

  /** The cues still to come, in the order they will run. */
  pendingCues(): readonly SoftCue[] {
    return [...this.cues];
  }

  /** Drops every cue still to come. */
  clearCues(): this {
    this.cues = [];
    return this;
  }

  /**
   * Draws the body toward a target shape (flat x, y, z, one point a particle) at `frequency` Hz (default 2): each particle is
   * pulled by a spring of its mass times (2 pi frequency)^2 toward the target fitted to where the body is (its centre of
   * mass and the rotation that best fits it, shape matching's goal, Mueller et al. 2005), so the pulls add to no force and
   * no torque: the body changes shape as directed while its momentum, angular momentum and fall are the physics' own.
   * `null` lets it go. The pull is held over each fixed step, so 2 pi frequency times the step is at most 1.
   * @throws MargoError (`unsupported`) for a shape of the wrong length or not finite, or a frequency out of range.
   */
  setTargetShape(shape: ArrayLike<number> | null, { frequency = 2 }: { frequency?: number } = {}): this {
    this.check();
    this.target = this.checkedTarget(shape, frequency);
    this.targetOmega = this.target ? 2 * Math.PI * frequency : 0;
    this.targetRotation = [0, 0, 0, 1];
    return this;
  }

  private checkedTarget(shape: ArrayLike<number> | null, frequency = 2): Float64Array | null {
    if (shape === null) return null;
    if (!shape || shape.length !== this.particles * 3 || !Array.from(shape).every(Number.isFinite))
      throw volumeError(`A target shape is ${this.particles * 3} finite numbers, x, y, z for each particle.`);
    const most = 1 / (2 * Math.PI * this.owner.fixedTimestep);
    if (!(frequency > 0) || !(frequency <= most))
      throw volumeError(
        `A target's frequency is above 0 and at most ${most.toFixed(3)} Hz at this step (got ${frequency}).`,
      );
    return Float64Array.from(shape);
  }

  /** Closes every vent of the body. */
  closeVents(): this {
    this.check();
    this.vents = [];
    return this;
  }

  /** The body's open vents, as {@link SoftBody.openVent} resolved them. */
  openVents(): readonly SoftVent[] {
    return this.vents.map((vent) => ({ ...vent }));
  }

  /** Whether its membrane has burst ({@link SoftMembrane.burstStretch}). */
  isBurst(): boolean {
    for (let k = 4; k < this.membraneRest.length; k += 5) if (this.membraneRest[k] === 0) return true;
    return false;
  }
  /** @internal The spring of a woven sheet's thread, or null for an edge that is none of them. */
  threadSoftness(edge: number): SoftSoftness | null {
    const kind = this.edgeKinds[edge];
    const m = this.material;
    return kind === THREAD_WARP
      ? m.warpSoftness
      : kind === THREAD_WEFT
        ? m.weftSoftness
        : kind === THREAD_SHEAR
          ? m.shearSoftness
          : null;
  }
  /**
   * Whether the body may fall asleep (default true): after two seconds with every particle slower than 2 mm/s it stops being
   * stepped until something touches it (a force, an impulse, a moved or pinned particle, a collider moving past it). Bodies with
   * cells, clusters or particles attached to rigid bodies stay awake.
   */
  get canSleep(): boolean {
    return this.canSleepFlag;
  }
  set canSleep(value: boolean) {
    this.canSleepFlag = value;
    if (!value) this.wake();
  }
  /** Whether the body is asleep now. */
  get sleeping(): boolean {
    return this.asleep;
  }
  /** Puts the body to sleep now, its particles still. */
  sleep(): this {
    this.check();
    this.owner.setSleep(this, true);
    return this;
  }
  /** Wakes the body. */
  wakeUp(): this {
    return this.wake();
  }
  /** @internal */
  wake(): this {
    if (this.asleep && !this.removed) this.owner.setSleep(this, false);
    this.quiet = 0;
    return this;
  }
  /** The triangles of a body built from a mesh (`SoftBodyDesc.trimesh`), as particle indices, three per triangle. */
  triangles(): Uint32Array {
    this.check();
    return this.triangleList.slice();
  }
  /** @internal The number of structural edges. */
  structuralEdges(): number {
    return this.structural;
  }
  /** Structural edges as flat pairs of particle indices (shear edges included; bend edges are in {@link SoftBody.bendEdges}). */
  edges(): Uint32Array {
    this.check();
    return this.pairs(0, this.structural);
  }
  bendEdges(): Uint32Array {
    this.check();
    return this.pairs(this.structural, this.edgeTotal);
  }
  private pairs(from: number, to: number): Uint32Array {
    const { ea, eb } = this.c,
      out = new Uint32Array((to - from) * 2);
    for (let e = from; e < to; e++) {
      out[(e - from) * 2] = ea[this.firstEdge + e]! - this.firstParticle;
      out[(e - from) * 2 + 1] = eb[this.firstEdge + e]! - this.firstParticle;
    }
    return out;
  }
  /** Makes every edge and bend edge of the body resist stretch only (true) or both (false). */
  setTensionOnly(on = true): this {
    this.check();
    const { eflags } = this.c;
    for (let e = 0; e < this.edgeTotal; e++) {
      const row = this.firstEdge + e;
      eflags[row] = on ? eflags[row]! | TENSION : eflags[row]! & ~TENSION;
    }
    return this;
  }
  /** True once an edge (numbered as {@link SoftBody.edges}) has torn. */
  isEdgeTorn(edge: number): boolean {
    this.check();
    if (!Number.isInteger(edge) || edge < 0 || edge >= this.structural)
      throw softError(`Edge ${edge} must be a structural edge.`);
    return (this.c.eflags[this.firstEdge + edge]! & TORN) !== 0;
  }
  /** Tears one edge now. */
  tearEdge(edge: number): this {
    if (this.isEdgeTorn(edge)) return this;
    const { eflags } = this.c;
    eflags[this.firstEdge + edge] = eflags[this.firstEdge + edge]! | TORN;
    // Announced, and split by the world's splitOnTear, at the end of the next step, as a tear the step finds is.
    this.owner.cellTornByHand = true;
    if (this.tetherStretch !== null) this.owner.tethersDirty = true;
    if (this.material.bending) this.owner.bendsDirty = true;
    return this;
  }
  /** How the body's cells are solved. */
  get solver(): SoftSolver {
    return this.solverKind;
  }
  /** Changes how the body's cells are solved, from the next step. */
  setSolver(solver: SoftSolver): this {
    this.check();
    this.owner.setCellSolver(this, checkedSolver(solver));
    return this;
  }
  /** Number of clusters. */
  numClusters(): number {
    return this.clusterInfo.length;
  }
  private checkCluster(cluster: number): ClusterInfo {
    this.check();
    const info = this.clusterInfo[cluster];
    if (!Number.isInteger(cluster) || !info)
      throw softError(`Cluster ${cluster} must be in this body (0 to ${this.clusterInfo.length - 1}).`);
    return info;
  }
  /**
   * Makes a cluster of these particles and returns its number. A cluster has a frame of its own, its centre and the rotation that
   * best fits its particles (Mueller et al. 2005), that {@link SoftBody.clusterProxy} gives as a rigid body. Its shape matching
   * spring is off until `enableClusterShapeMatching` or `hertz` turns it on (hertz above 0).
   */
  addCluster(indices: ArrayLike<number>, hertz = 0): number {
    this.check();
    return this.owner.addCluster(this, indices, hertz);
  }
  /**
   * Removes a cluster and its proxy. Particles that only it held stay; the clusters after it move down by one.
   */
  removeCluster(cluster: number): this {
    this.checkCluster(cluster);
    this.owner.removeCluster(this, cluster);
    return this;
  }
  /**
   * The rigid body that stands for a cluster: it is dynamic, with the cluster's mass and its frame as its pose, and each step it is
   * put where the cluster stands and given the cluster's velocity. Whatever the rigid world does to its velocity (joints,
   * contacts of colliders added to it) is handed to the particles at the next step, so a joint to it holds the cluster. Its
   * rotational inertia is that of a ball of the cluster's spread, and it feels no gravity (the particles do).
   */
  clusterProxy(cluster: number): PhysicsBody {
    this.checkCluster(cluster);
    return this.owner.clusterProxy(this, cluster);
  }
  /** The cluster of every particle, with its proxy: the body's frame (Rapier's root body). Moving it has no effect. */
  rootBody(): PhysicsBody {
    this.check();
    if (this.rootCluster < 0) {
      const all = Array.from({ length: this.particles }, (_, i) => i);
      this.rootCluster = this.addCluster(all, 0);
    }
    return this.clusterProxy(this.rootCluster);
  }
  /** Multiplies Young's modulus (both Lame parameters) of every cell all four of whose particles are in the cluster (default 1). */
  setClusterStiffnessScale(cluster: number, scale: number): this {
    const info = this.checkCluster(cluster);
    if (!(scale >= 0 && Number.isFinite(scale))) throw softError('A stiffness scale must be 0 or more.');
    info.stiffness = scale;
    this.owner.writeCellMaterial(this);
    return this;
  }
  /** Overrides the softness of every structural edge with both ends in the cluster (null gives the body's back). */
  setClusterEdgeSoftness(cluster: number, softness: SoftSoftness | null): this {
    const info = this.checkCluster(cluster);
    if (softness) checkSoftness(softness, 'Cluster edge softness');
    info.edgeSoftness = softness ? { ...softness } : null;
    this.owner.writeMaterial(this);
    return this;
  }
  /** Multiplies the tear thresholds (strain and force) of the cells and edges that lie wholly in the cluster (default 1). */
  setClusterTearResistance(cluster: number, scale: number): this {
    const info = this.checkCluster(cluster);
    if (!(scale > 0 && Number.isFinite(scale))) throw softError('A tear resistance must be a positive number.');
    info.tearResistance = scale;
    this.owner.writeCellMaterial(this);
    this.owner.writeMaterial(this);
    return this;
  }
  /** Turns the cluster's shape matching spring on (at `hertz`, default its last or 10 Hz) or off: it pulls the particles toward the frame. */
  enableClusterShapeMatching(cluster: number, on = true, hertz?: number): this {
    const info = this.checkCluster(cluster);
    if (hertz !== undefined) {
      if (!(hertz > 0 && Number.isFinite(hertz)))
        throw softError('Shape matching stiffness must be a positive number of hertz.');
      info.hertz = hertz;
    }
    info.matching = on;
    this.owner.writeClusterSprings(this);
    return this;
  }
  /** Pins every particle of the cluster, or lets them go. */
  setClusterPinned(cluster: number, pinned: boolean): this {
    const info = this.checkCluster(cluster);
    for (const i of info.members) this.setParticlePinned(i, pinned);
    return this;
  }
  /**
   * Moves the cluster rigidly to a pose over the next step: every particle goes to where its place in the cluster's rest shape
   * lies in that pose, as a kinematic target (so contacts and friction see it move), and it stays pinned there.
   */
  setClusterKinematicTarget(cluster: number, position: Vec3, rotation: Quat = [0, 0, 0, 1]): this {
    const info = this.checkCluster(cluster);
    checkVec(position, 'Cluster position');
    checkRotation(rotation);
    const f = this.owner.cellColumns(),
      start = f.cstart![this.cellRange.clusterFirst + cluster]!;
    info.members.forEach((particle, k) => {
      const q: Vec3 = [f.rest0![start + k]!, f.rest1![start + k]!, f.rest2![start + k]!],
        turned = rotate(rotation, q);
      this.setParticleKinematicTarget(particle, [
        position[0] + turned[0],
        position[1] + turned[1],
        position[2] + turned[2],
      ]);
    });
    return this;
  }
  /** The skin's vertices where the cells have taken them, as flat x, y, z (a copy); empty when the body has no skin. */
  meshVertices(): Float32Array {
    this.check();
    const skin = this.skin;
    if (!skin) return new Float32Array(0);
    const { x, y, z } = this.c,
      out = new Float32Array(skin.cell.length * 3);
    for (let i = 0; i < skin.cell.length; i++) {
      const cell = skin.cell[i]!;
      for (let k = 0; k < 4; k++) {
        const row = this.firstParticle + this.skinCells[cell * 4 + k]!,
          w = skin.weight[i * 4 + k]!;
        out[i * 3] = out[i * 3]! + w * x[row]!;
        out[i * 3 + 1] = out[i * 3 + 1]! + w * y[row]!;
        out[i * 3 + 2] = out[i * 3 + 2]! + w * z[row]!;
      }
    }
    return out;
  }
  /** The skin's triangles (three indices each; a copy). */
  meshIndices(): Uint32Array {
    this.check();
    return this.skin ? this.skin.indices.slice() : new Uint32Array(0);
  }
  /** Number of tetrahedral cells (0 for a rope or cloth). */
  numCells(): number {
    return this.cellRange.count;
  }
  /** The cells as flat groups of four particle indices (a left-handed cell has its last two corners swapped). */
  cells(): Uint32Array {
    this.check();
    const f = this.owner.cellColumns(),
      { first, count } = this.cellRange,
      out = new Uint32Array(count * 4);
    for (let t = 0; t < count; t++)
      for (let k = 0; k < 4; k++) out[t * 4 + k] = f[`p${k}`]![first + t]! - this.firstParticle;
    return out;
  }
  private checkCell(cell: number): void {
    this.check();
    if (!Number.isInteger(cell) || cell < 0 || cell >= this.cellRange.count)
      throw softError(`Cell ${cell} must be in this body (0 to ${this.cellRange.count - 1}).`);
  }
  /** True once a cell has torn away. */
  isCellTorn(cell: number): boolean {
    this.checkCell(cell);
    return (this.owner.cellColumns().flags![this.cellRange.first + cell]! & TORN_CELL) !== 0;
  }
  /** Indices of the cells that have torn. */
  tornCells(): number[] {
    this.check();
    const { flags } = this.owner.cellColumns(),
      out: number[] = [];
    for (let t = 0; t < this.cellRange.count; t++)
      if ((flags![this.cellRange.first + t]! & TORN_CELL) !== 0) out.push(t);
    return out;
  }
  /** Tears one cell away now. */
  tearCell(cell: number): this {
    this.checkCell(cell);
    this.owner.checkWhole(this);
    const { flags } = this.owner.cellColumns(),
      row = this.cellRange.first + cell;
    if ((flags![row]! & TORN_CELL) === 0) {
      flags![row] = flags![row]! | TORN_CELL;
      this.owner.cellTornByHand = true;
    }
    return this;
  }
  /** Volume of the cells that have not torn, in cubic metres, as the particles stand now. */
  volume(): number {
    this.check();
    const f = this.owner.cellColumns(),
      { x, y, z } = this.c,
      position = new Float64Array(this.particles * 3);
    for (let i = 0; i < this.particles; i++) {
      position[i * 3] = x[this.firstParticle + i]!;
      position[i * 3 + 1] = y[this.firstParticle + i]!;
      position[i * 3 + 2] = z[this.firstParticle + i]!;
    }
    let total = 0;
    for (let t = 0; t < this.cellRange.count; t++) {
      const row = this.cellRange.first + t;
      if ((f.flags![row]! & TORN_CELL) !== 0) continue;
      const at = (k: number): number => f[`p${k}`]![row]! - this.firstParticle;
      total += tetDeterminant(position, at(0), at(1), at(2), at(3)) / 6;
    }
    return total;
  }
  /** Volume of the cells that have not torn, as they were made, in cubic metres. */
  restVolume(): number {
    this.check();
    const f = this.owner.cellColumns();
    let total = 0;
    for (let t = 0; t < this.cellRange.count; t++) {
      const row = this.cellRange.first + t;
      if ((f.flags![row]! & TORN_CELL) === 0) total += f.vol0![row]!;
    }
    return total;
  }
  /** Takes back every permanent deformation, of cells and edges alike: the rest shapes and rest lengths are the ones the body was made with. */
  resetPlasticity(): this {
    this.check();
    const f = this.owner.cellColumns(),
      c = this.c,
      { first, count } = this.cellRange;
    for (let t = first; t < first + count; t++) {
      for (let k = 0; k < 9; k++) f[`b${k}`]![t] = f[`o${k}`]![t]!;
      f.flowed![t] = 0;
    }
    for (let e = 0; e < this.edgeTotal; e++) c.rest[this.firstEdge + e] = f.e_rest0![this.firstEdge + e]!;
    return this;
  }
  /** Replaces the cells' material, taking effect at once; a cell keeps the shape it has flowed into. */
  setCellMaterial(material: CellMaterial): this {
    this.check();
    checkCellMaterial(material);
    checkSolverModel(this.solverKind, CELL_MODEL[material.model]);
    if (
      needsVertexBlocks(material) &&
      (this.solverKind !== 'vertex-block' || this.orthotropy || this.coplanarToughness)
    )
      throw new MargoError(
        'state',
        'A rubber curve, a network and relaxation use isotropic vertex blocks. Use vertex-block without a coplanar toughness setting.',
      );
    checkStrengthModel(this.orthotropicStrength, material);
    if (this.coplanarToughness && (material.model === 'volume' || material.yieldStrain > 0 || material.tearStrain > 0))
      throw softError(
        'Coplanar fracture toughness needs isotropic elastic cells. Use an elastic material without plastic flow or another tear rule.',
      );
    this.cellMaterial = material.clone();
    this.cellMaterials = null;
    this.owner.writeCellMaterial(this);
    return this;
  }
  /** A copy of the uniform material, or the first cell's material in a layered body. */
  getCellMaterial(): CellMaterial {
    return this.cellMaterial.clone();
  }
  /** A copy of one tetrahedron's material, using the cell order returned by {@link SoftBody.cells}. */
  cellMaterialAt(cell: number): CellMaterial {
    this.checkCell(cell);
    return (this.cellMaterials?.[cell] ?? this.cellMaterial).clone();
  }
  /** Replaces the material, taking effect on every edge. */
  setMaterial(material: SoftBodyMaterial): this {
    this.check();
    checkMaterial(material);
    this.material = material.clone();
    this.owner.writeMaterial(this);
    return this;
  }
  /** A copy of the material; change it and pass it to {@link SoftBody.setMaterial}. */
  getMaterial(): SoftBodyMaterial {
    return this.material.clone();
  }
  setGravityScale(scale: number): this {
    this.check();
    this.c.gravity_scale[this.handle] = scale;
    return this;
  }
  setLinearDamping(damping: number): this {
    this.check();
    if (!(damping >= 0 && Number.isFinite(damping))) throw softError('Linear damping must be 0 or more.');
    this.c.linear_damping[this.handle] = damping;
    return this;
  }
  /** Total mass in kilograms (pinned particles count). */
  mass(): number {
    let total = 0;
    for (const m of this.masses) total += m;
    return total;
  }
  /** Mass-weighted centre of the free and pinned particles. */
  centerOfMass(): Vec3 {
    this.check();
    const { x, y, z } = this.c;
    let sx = 0,
      sy = 0,
      sz = 0;
    for (let i = 0; i < this.particles; i++) {
      const row = this.firstParticle + i,
        m = this.masses[i]!;
      sx += x[row]! * m;
      sy += y[row]! * m;
      sz += z[row]! * m;
    }
    const total = this.mass();
    return [sx / total, sy / total, sz / total];
  }
  /** A force in newtons on the whole body, shared by mass, until {@link SoftBody.resetForces}. Pinned particles ignore it. */
  addForce(force: Vec3): this {
    this.check();
    this.wake();
    checkVec(force, 'Force');
    this.force = [this.force[0] + force[0], this.force[1] + force[1], this.force[2] + force[2]];
    return this;
  }
  /** A force on one particle until {@link SoftBody.resetForces}. */
  addParticleForce(index: number, force: Vec3): this {
    this.check(index);
    this.wake();
    checkVec(force, 'Force');
    const had = this.pointForces.get(index) ?? [0, 0, 0];
    this.pointForces.set(index, [had[0] + force[0], had[1] + force[1], had[2] + force[2]]);
    return this;
  }
  resetForces(): this {
    this.force = [0, 0, 0];
    this.pointForces.clear();
    return this;
  }
  /** An impulse in newton-seconds on the whole body, shared by mass: every free particle's velocity changes by impulse / mass. */
  applyImpulse(impulse: Vec3): this {
    this.check();
    checkVec(impulse, 'Impulse');
    const total = this.mass();
    for (let i = 0; i < this.particles; i++) this.kick(i, impulse[0] / total, impulse[1] / total, impulse[2] / total);
    return this;
  }
  /** An impulse on one particle: its velocity changes by impulse / its mass. */
  applyParticleImpulse(index: number, impulse: Vec3): this {
    this.check(index);
    checkVec(impulse, 'Impulse');
    const m = this.masses[index]!;
    this.kick(index, impulse[0] / m, impulse[1] / m, impulse[2] / m);
    return this;
  }
  /** An impulse that falls off linearly to nothing at `radius` metres from `point`, scaled by each particle's mass. */
  applyImpulseAtPoint(impulse: Vec3, point: Vec3, radius: number): this {
    this.check();
    checkVec(impulse, 'Impulse');
    checkVec(point, 'Point');
    if (!Number.isFinite(radius)) throw softError('Radius must be a number of metres.');
    const { x, y, z } = this.c;
    for (let i = 0; i < this.particles; i++) {
      const row = this.firstParticle + i,
        d = Math.hypot(x[row]! - point[0], y[row]! - point[1], z[row]! - point[2]),
        // A radius of zero or less gives every particle the whole impulse, as Rapier's does.
        k = radius <= 0 ? 1 / this.masses[i]! : d >= radius ? 0 : (1 - d / radius) / this.masses[i]!;
      if (k > 0) this.kick(i, impulse[0] * k, impulse[1] * k, impulse[2] * k);
    }
    return this;
  }
  /**
   * An impulse of `magnitude` pointing away from `center`, falling linearly to nothing at `radius` metres (a radius of zero or
   * less pushes every particle fully), divided by each particle's mass; a particle exactly at the centre gets nothing.
   */
  applyRadialImpulse(center: Vec3, magnitude: number, radius: number): this {
    this.check();
    checkVec(center, 'Centre');
    if (!Number.isFinite(magnitude) || !Number.isFinite(radius))
      throw softError('Magnitude and radius must be numbers.');
    const { x, y, z } = this.c;
    for (let i = 0; i < this.particles; i++) {
      const row = this.firstParticle + i,
        dx = x[row]! - center[0],
        dy = y[row]! - center[1],
        dz = z[row]! - center[2],
        d = Math.hypot(dx, dy, dz);
      if (d === 0 || (radius > 0 && d >= radius)) continue;
      const k = (magnitude * (radius > 0 ? 1 - d / radius : 1)) / (d * this.masses[i]!);
      this.kick(i, dx * k, dy * k, dz * k);
    }
    return this;
  }
  private kick(index: number, dx: number, dy: number, dz: number): void {
    this.wake();
    const { vx, vy, vz, w } = this.c,
      row = this.firstParticle + index;
    if (w[row] === 0) return;
    vx[row] = vx[row]! + dx;
    vy[row] = vy[row]! + dy;
    vz[row] = vz[row]! + dz;
  }
}

// The integer columns are Uint32Array at run time; typed as Float32Array they index, slice and copy the same, and every
// value in them is a whole number below 2^24.
type Columns = Record<string, Float32Array>;

/**
 * The soft bodies of one {@link Physics} world: `await SoftBodies.attach(physics)`, then `create` bodies. Each fixed step
 * the particles move under gravity, their edges and the rigid world's colliders (spheres, boxes, capsules and half-spaces
 * so far), and every body they press on takes the impulse. Import this entry only where you need it: the `Physics` root
 * entry never loads it.
 */
export class SoftBodies implements PhysicsAttachment {
  private readonly bodies: SoftBody[] = [];
  private readonly listeners = new Set<(event: SoftTearEvent) => void>();
  private readonly burstListeners = new Set<(event: SoftBurstEvent) => void>();
  /** @internal The soft world's clock, seconds: the fixed steps it has taken times their length. */
  clock = 0;
  private view: Columns | null = null;
  private viewBuffer: ArrayBuffer | null = null;
  private capacity = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  /** @internal Whether the bending elements must be worked out again (a body, a material or a tear changed them). */
  bendsDirty = false;
  /** @internal Whether the long range attachments must be worked out again (a body, a pin or a tear changed the paths). */
  tethersDirty = false;
  private rowGroups: number[] = [];
  private contactHook: ((contact: SoftContact) => void) | null = null;
  private readonly pushes = new Map<PhysicsBody, [Vec3, Vec3]>();
  /** Stepped by a framework `SoftSolver`: the Physics attachment's own step does nothing then, so nothing steps twice. */
  private driven = false;
  /** @internal Soft steps taken: one a fixed step, whether the Physics or a world's `SoftSolver` ran it. */
  steps = 0;
  private bound: BoundMesh[] = [];
  private attachments: { soft: SoftBody; index: number; body: PhysicsBody; local: Vec3 }[] = [];
  private readonly tensileFractures = new Map<SoftBody, BoundTensileSeam | number>();
  private particleCount = 0;
  private edgeCount = 0;
  private cellView: Columns | null = null;
  private cellViewBuffer: ArrayBuffer | null = null;
  private cellCapacity = [0, 0, 0, 0, 0];
  private cellTotal = 0;
  private clusterTotal = 0;
  private memberTotal = 0;
  private cellsTornSeen = 0;
  /** @internal A cell or an edge was torn by a call, so the next step reports it. */
  cellTornByHand = false;
  private disposed = false;
  /**
   * How much of the speed along a cell's constraints the cells take out each second (default 10): the damping of the elastic
   * body, so a block that was struck stops ringing. 0 never settles, and a very large value makes the body feel like putty.
   */
  cellDamping = 10;
  /** The relative residual that ends the linear solve of the `'fem'` solver (default 1e-5). */
  femLinearTolerance = 1e-5;
  /** The most passes of that linear solve (default 20). */
  femMaxLinearIterations = 20;
  /**
   * A body with this many unknowns (three a free particle) or fewer is iterated until its residual is gone, as many passes as it
   * has unknowns if need be, as a direct solve would finish (default 600).
   */
  femMaxDenseDofs = 600;
  /**
   * Whether a tear that parts a body makes pieces of it: `'cells'` (default) for bodies of cells, `'all'` also for bodies made
   * of structural edges such as ropes and cloth, or `'never'`. A surface collider follows the resulting pieces.
   */
  splitOnTear: 'cells' | 'all' | 'never' = 'cells';
  /** @internal Fixed step pieces and passes: change them between steps. */
  substeps: number;
  iterations: number;
  /**
   * The air the cloths' faces move through: a velocity in m/s, a function of the point and the time, or a flow field of
   * `@margoengine/math/fields` (its density too), sampled at each face on the world's clock. Null is still air (the default).
   * Give it the wind the scene's `WindForce` and `SailForce` blow with, so every body feels one air.
   */
  wind: Vec3 | ((point: Vec3, time: number) => Vec3) | FlowField | null = null;
  /**
   * The water the bodies are in, or null (the default, none): its surface's height over (x, z) at time t, its velocity
   * (a flow field of `@margoengine/math/fields`, such as `SpectralSea`'s `water`, whose waves' orbits then sway what is in
   * it; still water when left out) and its density (default 1025, sea water). Under its surface each particle takes
   * Morison's loads (Morison, O'Brien, Johnson and Schaaf 1950): the weight of the water it displaces (its body's
   * density, `SoftBodyDesc.setDensity`) upward, the water's acceleration on it and on the water it carries, that water's
   * inertia, and the drag of the water past it: a rope's segments as cylinders across the flow (C_D 1.2, Hoerner 1965;
   * added mass that of their cross-section, C_a 1), a cloth's faces as plates (C_N 1.17) with the added mass of a disk of
   * the sheet's area ((8/3) rho a^3, Lamb's), shared by area. A particle half out of the water takes half. A body that
   * holds a volume or a gas is buoyed instead by the water's hydrostatic pressure on each face below the waterline (clipped
   * where the face crosses it), which sums to the weight of the water its surface displaces whatever its shape, carries a
   * sphere's added mass (half the displaced water) and takes drag on its upstream faces only (C 1.05); its displaced volume
   * is `body.displacedVolume()`.
   */
  water: {
    readonly elevation?: (x: number, z: number, t: number) => number;
    readonly flow?: FlowField;
    readonly density?: number;
  } | null = null;
  private readonly waterSample: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };
  /** Per particle row, the water's steady acceleration this step (x, y, z), taken in each substep. */
  private waterAccel = new Float64Array(0);
  private readonly airSample: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };
  /**
   * The air's pressure over each gas body's own ambient pressure, Pa, as a function of the point and the time or a source
   * with `pressureAt(point, time)` such as `@margoengine/physics/explosive`'s `BlastSolver`, or null (the default: the fixed
   * `ambientPressure` of each body's fill). It is sampled at the middle of every face of each body that holds a gas, at the
   * middle of the step on the world's clock. Its area-weighted mean over the surface is added to the gas's ambient
   * pressure, what the shell and its vents push against, so a balloon is squeezed as a shock passes over it; each face's
   * departure from that mean pushes the face, -(p - mean) A n, so the shock's front pushes it away. Over a closed surface
   * the two are the field's whole pressure load, -sum p A n. One-way: the body takes the field's load and does not change
   * the field (docs/limits.md, soft volumes).
   */
  overpressure: ((point: Vec3, time: number) => number) | { pressureAt(point: Vec3, time: number): number } | null =
    null;

  /** The threads the bodies of cells are solved on ({@link SoftBodiesOptions.threads}). */
  readonly threads: number;
  /** The workers of a world with more than one thread, and where the kernel keeps their control and job words. */
  private readonly pool: NativePhasePool | null;
  private readonly threadRegion: number;

  private constructor(
    private readonly physics: Physics,
    private readonly exports: SoftExports,
    options: SoftBodiesOptions,
    pool: NativePhasePool | null = null,
    threadRegion = 0,
  ) {
    this.substeps = count(options.substeps ?? 8, 'substeps', 1);
    this.iterations = count(options.iterations ?? 2, 'iterations', 1);
    this.pool = pool;
    this.threadRegion = threadRegion;
    this.threads = pool ? pool.count : 1;
    physics.attach(this);
  }

  /**
   * What each thread swept in the last step, the caller's first: the vertices it solved over the step's pieces and
   * passes, and the cells it met at them (each cell once for each of its vertices). The sums are the same at every
   * count of threads; one entry without threads.
   */
  get threadWork(): { readonly vertices: number[]; readonly cells: number[] } {
    const words = new Uint32Array(this.exports.memory.buffer, this.exports.soft_sweep_work(), 2 * MAX_SOFT_THREADS),
      vertices: number[] = [],
      cells: number[] = [];
    for (let part = 0; part < this.threads; part++) {
      vertices.push(words[2 * part]!);
      cells.push(words[2 * part + 1]!);
    }
    return { vertices, cells };
  }

  /** @internal Identity guard for skeletal proxies bound to this soft world. */
  ownsTissueBone(bone: PhysicsBody): boolean {
    return this.physics.getBodies().includes(bone);
  }

  /** Loads the kernel (once per app) and joins `physics`. @throws AbortError when `signal` aborts first. */
  static async attach(physics: Physics, options: SoftBodiesOptions = {}): Promise<SoftBodies> {
    const threads = options.threads ?? 1;
    if (!Number.isSafeInteger(threads) || threads < 1 || threads > MAX_SOFT_THREADS)
      throw softError(`Choose a whole number of soft body threads from 1 to ${MAX_SOFT_THREADS}.`);
    if (threads === 1) {
      const module = await compiled.load(options.signal);
      const instance = await WebAssembly.instantiate(module, {});
      return new SoftBodies(physics, instance.exports as SoftExports, options);
    }
    if (typeof SharedArrayBuffer !== 'function')
      throw softError('Soft body threads need shared memory. Use Node, a cross-origin-isolated page, or threads: 1.');
    const { createNativePhasePool } = await import('./native-phase-pool.js');
    const pool = await createNativePhasePool(threads, {
      subject: 'Soft body',
      phaseExport: 'soft_thread_phase',
      phase: 'cell sweep',
      signal: options.signal,
    });
    try {
      const { module, initial, maximum } = await compiledShared.load(options.signal);
      const memory = new WebAssembly.Memory({ initial, maximum, shared: true });
      const instance = await WebAssembly.instantiate(module, { env: { memory } });
      const exports = { ...instance.exports, memory } as SoftExports;
      const region = exports.soft_threads(threads);
      pool.init({
        module,
        memory,
        control: region,
        job: region + THREAD_WORDS,
        stackTops: Array.from({ length: threads - 1 }, (_, k) => region + 2 * THREAD_WORDS + (k + 1) * THREAD_STACK),
      });
      return new SoftBodies(physics, exports, options, pool, region);
    } catch (cause) {
      pool.close();
      throw cause;
    }
  }

  /** A piece's first half with the bodies of cells swept on the pool's threads (`soft_pre` in the kernel's four parts). */
  private preThreaded(pool: NativePhasePool, h: number, iterations: number, g: readonly number[]): void {
    const e = this.exports,
      job = this.threadRegion + THREAD_WORDS;
    const cells = (e.soft_pre_head(h, iterations, g[0]!, g[1]!, g[2]!) & 1) !== 0;
    new Float32Array(e.memory.buffer, job, 1)[0] = h;
    for (let pass = 0; pass < iterations; pass++) {
      e.soft_pass_head(h, pass, iterations);
      if (cells && pool.phase(0, () => e.soft_thread_phase(job, 0, 0, pool.count)) !== 0)
        throw new MargoError(
          'failed',
          'A soft body thread refused its sweep. Attach a new SoftBodies, or use threads: 1.',
        );
      e.soft_pass_tail(h);
    }
    e.soft_pre_tail(h);
  }

  /**
   * Debug lines of every soft body (Rapier's soft-body debug modes): `edges` draws each structural edge that has not torn, and
   * with `stress` colours it by its strain, green at rest, towards red as it stretches and towards blue as it is squeezed (full
   * colour at `stressRange`, default 0.2 of its rest length); `particles` draws a small cross at each particle; `contacts` draws
   * a tick along the normal of each particle's contact with a collider. Same layout as `physics.debugRender`: `vertices`
   * (two points a segment) and `colors` (r, g, b, a a vertex).
   */
  debugRender(
    options: { edges?: boolean; stress?: boolean; stressRange?: number; particles?: boolean; contacts?: boolean } = {},
  ): { vertices: Float32Array; colors: Float32Array } {
    return this.debugLines(this.bodies, options);
  }

  /** @internal The debug lines of some of its bodies (see {@link SoftBodies.debugRender}). */
  debugLines(bodies: readonly SoftBody[], options: SoftDebugOptions): { vertices: Float32Array; colors: Float32Array } {
    const { edges = true, stress = false, stressRange = 0.2, particles = false, contacts = false } = options,
      positions: number[] = [],
      colors: number[] = [],
      line = (a: readonly number[], b: readonly number[], color: readonly number[]): void => {
        positions.push(a[0]!, a[1]!, a[2]!, b[0]!, b[1]!, b[2]!);
        colors.push(...color, ...color);
      };
    if (!(stressRange > 0) || !Number.isFinite(stressRange))
      throw volumeError(
        `The stress range is a positive fraction of the rest length (got ${stressRange}); pass 0.2, say.`,
      );
    const c = this.columns();
    for (const body of bodies) {
      const at = (row: number): [number, number, number] => [c.x![row]!, c.y![row]!, c.z![row]!];
      if (edges)
        for (let e = 0; e < body.structuralEdges(); e++) {
          const row = body.firstEdge + e;
          if (c.eflags![row]! & TORN) continue;
          const a = at(c.ea![row]!),
            b = at(c.eb![row]!);
          let color: readonly number[] = [0.4, 0.8, 0.5, 1];
          if (stress) {
            const rest = c.rest![row]!,
              strain = rest > 0 ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / rest - 1 : 0,
              k = Math.min(1, Math.abs(strain) / stressRange);
            color =
              strain >= 0
                ? [0.4 + 0.6 * k, 0.8 * (1 - k), 0.5 * (1 - k), 1]
                : [0.4 * (1 - k), 0.8 * (1 - k), 0.5 + 0.5 * k, 1];
          }
          line(a, b, color);
        }
      for (let i = 0; i < body.numParticles(); i++) {
        const row = body.firstParticle + i,
          p = at(row);
        if (particles) {
          const r = Math.max(c.radius![row]!, 0.02);
          line([p[0] - r, p[1], p[2]], [p[0] + r, p[1], p[2]], [0.9, 0.9, 0.9, 1]);
          line([p[0], p[1] - r, p[2]], [p[0], p[1] + r, p[2]], [0.9, 0.9, 0.9, 1]);
          line([p[0], p[1], p[2] - r], [p[0], p[1], p[2] + r], [0.9, 0.9, 0.9, 1]);
        }
        if (contacts && c.kc![row]! > 0) {
          const k: [number, number, number] = [c.kpx![row]!, c.kpy![row]!, c.kpz![row]!];
          line(k, [k[0] + c.knx![row]! * 0.1, k[1] + c.kny![row]! * 0.1, k[2] + c.knz![row]! * 0.1], [1, 0.3, 0.9, 1]);
        }
      }
    }
    return { vertices: new Float32Array(positions), colors: new Float32Array(colors) };
  }
  /** The world's interpolation factor between the last two steps ({@link Physics.alpha}), which drawing soft bodies reads. */
  get alpha(): number {
    return this.physics.alpha;
  }
  /** Every live soft body, oldest first. */
  list(): readonly SoftBody[] {
    return this.bodies;
  }
  /** Calls `listener` after a step that tore edges; returns a function that stops it. */
  onTear(listener: (event: SoftTearEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  /** The soft world's clock in seconds: where the next step starts, what {@link SoftBody.cue} times are on. */
  get time(): number {
    return this.clock;
  }
  /** @internal The physics world's fixed step, seconds. */
  get fixedTimestep(): number {
    return this.physics.fixedTimestep;
  }
  /** Calls `listener` after a step that burst a membrane ({@link SoftMembrane.burstStretch}); returns a function that stops it. */
  onBurst(listener: (event: SoftBurstEvent) => void): () => void {
    this.burstListeners.add(listener);
    return () => void this.burstListeners.delete(listener);
  }
  /** A number that changes whenever any particle moves: equal across two runs that did the same. */
  hash(): number {
    return this.exports.soft_hash() >>> 0;
  }

  /** @internal The columns as typed arrays over the kernel's memory; read them fresh, as growth replaces them. */
  columns(): Columns {
    if (this.disposed)
      throw new MargoError('state', 'SoftBodies was disposed; attach a new one with SoftBodies.attach.');
    const buffer = this.exports.memory.buffer;
    if (this.view && this.viewBuffer === buffer) return this.view;
    const [particles, edges, bodies, colliders, attachments, volumeTriangles, faces, tethers, skins] = this.capacity,
      view: Columns = {};
    columnNames.forEach((name, id) => {
      const rows = rowsOf(
          name,
          particles!,
          edges!,
          bodies!,
          colliders!,
          attachments!,
          volumeTriangles!,
          faces!,
          tethers!,
          skins!,
        ),
        at = this.exports.soft_column(id);
      view[name] = (
        INTEGER_COLUMNS.has(name) ? new Uint32Array(buffer, at, rows) : new Float32Array(buffer, at, rows)
      ) as Float32Array;
    });
    this.viewBuffer = buffer;
    return (this.view = view);
  }

  /** @internal The cell and cluster columns as typed arrays over the kernel's memory; read them fresh, as growth replaces them. */
  cellColumns(): Columns {
    if (this.disposed)
      throw new MargoError('state', 'SoftBodies was disposed; attach a new one with SoftBodies.attach.');
    const buffer = this.exports.memory.buffer;
    if (this.cellView && this.cellViewBuffer === buffer) return this.cellView;
    const [tets, clusters, members, edges, bodies] = this.cellCapacity,
      view: Columns = {};
    cellColumnNames.forEach((name, id) => {
      const rows = /^(cstart|ccount|comega|cproxy|cp[xyz]|cq[xyzw]|cl[xyz]|ca[xyz])$/.test(name)
          ? clusters!
          : /^(member|rest\d)$/.test(name)
            ? members!
            : name.startsWith('e_')
              ? edges!
              : name.startsWith('bd_')
                ? bodies!
                : tets!,
        at = this.exports.soft_fem_column(id);
      view[name] = (
        INTEGER_CELL_COLUMNS.has(name) ? new Uint32Array(buffer, at, rows) : new Float32Array(buffer, at, rows)
      ) as Float32Array;
    });
    this.cellViewBuffer = buffer;
    return (this.cellView = view);
  }

  private reserveCells(tets: number, clusters: number, members: number): void {
    this.exports.soft_fem_reserve(tets, clusters, members);
    this.cellCapacity = [
      Math.max(this.cellCapacity[0]!, tets),
      Math.max(this.cellCapacity[1]!, clusters),
      Math.max(this.cellCapacity[2]!, members),
      this.cellCapacity[3]!,
      this.cellCapacity[4]!,
    ];
    this.view = null;
    this.cellView = null;
  }

  /** Makes room for the per-edge and per-body settings the cells' module keeps. */
  private reserveElements(edges: number, bodies: number): void {
    this.exports.soft_fem_reserve_elements(edges, bodies);
    this.cellCapacity = [
      this.cellCapacity[0]!,
      this.cellCapacity[1]!,
      this.cellCapacity[2]!,
      Math.max(this.cellCapacity[3]!, edges),
      Math.max(this.cellCapacity[4]!, bodies),
    ];
    this.view = null;
    this.cellView = null;
  }

  private reserve(particles: number, edges: number, bodies: number, colliders: number): void {
    this.exports.soft_reserve(particles, edges, bodies, colliders);
    this.view = null;
    this.cellView = null;
    this.capacity = [
      Math.max(this.capacity[0]!, particles),
      Math.max(this.capacity[1]!, edges),
      Math.max(this.capacity[2]!, bodies),
      Math.max(this.capacity[3]!, colliders),
      this.capacity[4]!,
      this.capacity[5]!,
      this.capacity[6]!,
      this.capacity[7]!,
      this.capacity[8]!,
    ];
    this.view = null;
  }

  /** Inserts a soft body: its particles join the world at their positions. */
  create(desc: SoftBodyDesc): SoftBody {
    if (this.disposed)
      throw new MargoError('state', 'SoftBodies was disposed; attach a new one with SoftBodies.attach.');
    const mode = checkedSolver(desc.solver);
    const usesRubber = needsVertexBlocks(desc.cellMaterial) || desc.cellMaterials?.some(needsVertexBlocks);
    if (usesRubber && (mode !== 'vertex-block' || desc.orthotropy || desc.coplanarToughness))
      throw new MargoError(
        'state',
        'A rubber curve, a network and relaxation use isotropic vertex blocks. Choose vertex-block and clear orthotropic and coplanar toughness settings.',
      );

    if (
      desc.cellMaterials &&
      (desc.orthotropy ||
        desc.cellMaterials.some((m) => m.model !== 'neo-hookean' || m.yieldStrain !== 0 || m.tearStrain !== 0))
    )
      throw new MargoError(
        'state',
        'Layered cells use reversible isotropic elasticity. Separate the materials with plasticity or orthotropy into their own bodies.',
      );
    const fiber = desc.fiber && softFiber(desc.fiber.direction, desc.fiber.modulus);
    checkSolverModel(mode, CELL_MODEL[desc.cellMaterial.model]);
    if (desc.orthotropy && (mode !== 'vertex-block' || fiber))
      throw softError(
        'Orthotropic stiffness uses vertex blocks. Select vertex-block and supply either the orthotropic tensor or a separate fiber.',
      );
    checkStrengthModel(desc.orthotropicStrength, desc.cellMaterial);
    const seam = desc.tensileSeam && bindTensileSeam(desc.tensileSeam, desc.positions, desc.cells);
    const nucleus = desc.tensileNucleation;
    if (nucleus !== null && (!Number.isFinite(nucleus) || !(Math.fround(1 + 2 * nucleus) > 1) || !desc.cells.length))
      throw softError(
        'Tensile nucleation needs cells and a positive strain resolvable in f32. Build a solid and increase openingStrain.',
      );
    const toughness = desc.coplanarToughness;
    if (
      toughness &&
      (!desc.cells.length ||
        desc.orthotropy ||
        fiber ||
        desc.cellMaterial.model === 'volume' ||
        desc.cellMaterial.yieldStrain > 0)
    )
      throw softError(
        'Coplanar fracture toughness needs isotropic elastic cells. Build tetrahedra without fibers or plastic flow.',
      );
    if (seam && (nucleus !== null || toughness))
      throw softError('Authored and nucleated cracks use different opening rules. Clear one fracture mode with null.');
    const fracture = seam ?? nucleus ?? (toughness ? 0 : null);
    if (fracture !== null && new Set(desc.cells).size !== desc.particleCount)
      throw softError('A tensile crack needs every particle in a cell. Build a fully tetrahedralized solid.');
    if (
      fracture !== null &&
      (desc.edgePairs.length ||
        desc.bendPairs.length ||
        desc.clusterGroups.length ||
        desc.skin ||
        desc.orthotropicStrength ||
        desc.cellMaterial.tearStrain > 0)
    )
      throw softError(
        'A tensile crack needs tetrahedral cells without springs, clusters, skin or native tear limits. Use a separate solid.',
      );
    if (desc.crackBand && !desc.inheritedBand) {
      const limit = Math.min(...desc.crackBand);
      const maxDeterminant = limit * limit * limit;
      for (let i = 0; i < desc.cells.length; i += 4) {
        const [a, b, c, d] = [desc.cells[i]!, desc.cells[i + 1]!, desc.cells[i + 2]!, desc.cells[i + 3]!];
        if (Math.abs(tetDeterminant(desc.positions, a, b, c, d)) >= maxDeterminant)
          throw softError('A cell is too coarse for the authored fracture energy. Refine the tetrahedra in the solid.');
      }
    }
    const particles = desc.particleCount;
    if (desc.selfContacts && desc.triangles.length === 0)
      throw softError('Self contacts need triangles; build the body with trimesh, cloth or clothTube.');
    if (particles === 0) throw softError('A soft body has at least one particle.');
    // A body that holds its volume needs a closed surface whose triangles face outward.
    // Gas in a body of cells fills the cavity the cells close around, whatever triangles the body was given.
    const chamber = desc.gas && desc.cells.length ? cellChamber(desc, mode) : null,
      // What is left of the body's triangles is its outer skin: what is drawn, wetted and blown on.
      skin = chamber ? offWall(desc.triangles, chamber) : desc.triangles;
    const hasVolume = desc.volumeFactor !== null || desc.gas !== null,
      restVolume = hasVolume ? meshVolume(desc.positions, chamber ?? desc.triangles) : 0;
    if (hasVolume && (!(restVolume > 0) || !closedSurface(skin)))
      throw softError('A body that holds its volume needs a closed surface whose triangles face outward.');
    const gas = desc.gas ? checkedGas(desc.gas) : null,
      gasLoad = gas ? gasProduct(gas, restVolume) : 0;
    const structural = desc.edgePairs.length / 2,
      edges = structural + desc.bendPairs.length / 2,
      firstParticle = this.particleCount,
      firstEdge = this.edgeCount,
      handle = this.bodies.length;
    this.reserve(firstParticle + particles, firstEdge + edges, handle + 1, 0);
    this.reserveElements(firstEdge + edges, handle + 1);
    this.exports.soft_fem_reserve_particles(firstParticle + particles);
    this.particleCount += particles;
    this.edgeCount += edges;
    const c = this.columns(),
      pos = desc.positions,
      masses = Float32Array.from(desc.resolvedMasses());
    // The radius a body gets: half its shortest structural edge, so neighbours do not push one another.
    let shortest = Infinity;
    const length = (a: number, b: number): number =>
      Math.hypot(pos[a * 3]! - pos[b * 3]!, pos[a * 3 + 1]! - pos[b * 3 + 1]!, pos[a * 3 + 2]! - pos[b * 3 + 2]!);
    for (let e = 0; e < structural; e++)
      shortest = Math.min(shortest, length(desc.edgePairs[e * 2]!, desc.edgePairs[e * 2 + 1]!));
    // A body of triangles gets particles that cover them: no triangle has a gap, at its middle, wide enough for a small thing to pass
    // between three spheres (the circumradius of the widest triangle); a rope or a raw mesh gets half its shortest edge.
    let covering = 0;
    for (let t = 0; t + 2 < desc.triangles.length; t += 3) {
      const [a, b, d] = [desc.triangles[t]!, desc.triangles[t + 1]!, desc.triangles[t + 2]!],
        ab = length(a, b),
        bd = length(b, d),
        da = length(d, a),
        s2 = (ab + bd + da) / 2,
        area = Math.sqrt(Math.max(0, s2 * (s2 - ab) * (s2 - bd) * (s2 - da)));
      if (area > 1e-12) covering = Math.max(covering, (ab * bd * da) / (4 * area));
    }
    const half = Number.isFinite(shortest) ? shortest * 0.5 : 0.01;
    const radius = desc.radius ?? (covering > 0 ? covering : half);
    for (let i = 0; i < particles; i++) {
      const row = firstParticle + i;
      c.x[row] = c.px[row] = pos[i * 3]! + desc.shift[0];
      c.y[row] = c.py[row] = pos[i * 3 + 1]! + desc.shift[1];
      c.z[row] = c.pz[row] = pos[i * 3 + 2]! + desc.shift[2];
      c.vx[row] = c.vy[row] = c.vz[row] = 0;
      c.radius[row] = radius;
      c.pbody[row] = handle;
      const pinned = desc.pinned.has(i);
      c.w[row] = pinned ? 0 : 1 / masses[i]!;
      c.pflags[row] = pinned ? PINNED : 0;
    }
    // Shape matching: each particle's offset from the mass-weighted centre of the rest shape.
    let total = 0,
      sx = 0,
      sy = 0,
      sz = 0;
    for (let i = 0; i < particles; i++) {
      total += masses[i]!;
      sx += masses[i]! * pos[i * 3]!;
      sy += masses[i]! * pos[i * 3 + 1]!;
      sz += masses[i]! * pos[i * 3 + 2]!;
    }
    for (let i = 0; i < particles; i++) {
      const row = firstParticle + i;
      c.sw[row] = masses[i]!;
      c.rx[row] = pos[i * 3]! - sx / total;
      c.ry[row] = pos[i * 3 + 1]! - sy / total;
      c.rz[row] = pos[i * 3 + 2]! - sz / total;
      c.slx[row] = c.sly[row] = c.slz[row] = 0;
    }
    c.b_on[handle] = desc.shapeMatching ? 1 : 0;
    c.b_first[handle] = firstParticle;
    c.b_count[handle] = particles;
    c.bqx[handle] = c.bqy[handle] = c.bqz[handle] = c.bqw[handle] = 0;
    const writeEdges = (pairs: number[], first: number): void => {
      for (let e = 0; e < pairs.length / 2; e++) {
        const row = firstEdge + first + e,
          a = pairs[e * 2]!,
          b = pairs[e * 2 + 1]!;
        c.ea[row] = firstParticle + a;
        c.eb[row] = firstParticle + b;
        c.rest[row] = length(a, b);
        c.eflags[row] = 0;
      }
    };
    writeEdges(desc.edgePairs, 0);
    writeEdges(desc.bendPairs, structural);
    for (let e = 0; e < edges; e++)
      if (desc.tension === true || (Array.isArray(desc.tension) && desc.tension.includes(e)))
        c.eflags[firstEdge + e] = c.eflags[firstEdge + e]! | TENSION;
    {
      const fem = this.cellColumns();
      for (let e = 0; e < edges; e++) fem.e_rest0![firstEdge + e] = c.rest[firstEdge + e]!;
    }
    c.gravity_scale[handle] = desc.gravity;
    c.linear_damping[handle] = desc.damping;
    // A new body has not taken a step: its first one finds what it starts inside (the kernel's `ease_out`).
    c.b_ease[handle] = 0;
    const cells = desc.cells.length / 4,
      memberCount = desc.clusterGroups.reduce((sum, group) => sum + group.length, 0),
      range: CellRange = {
        first: this.cellTotal,
        count: cells,
        clusterFirst: this.clusterTotal,
        clusterCount: desc.clusterGroups.length,
        memberFirst: this.memberTotal,
        memberCount,
      };
    if (cells || memberCount) {
      this.reserveCells(this.cellTotal + cells, this.clusterTotal + range.clusterCount, this.memberTotal + memberCount);
      this.cellTotal += cells;
      this.clusterTotal += range.clusterCount;
      this.memberTotal += memberCount;
    }
    const body = new SoftBody(
      this,
      handle,
      firstParticle,
      particles,
      firstEdge,
      edges,
      structural,
      masses,
      desc.material.clone(),
      range,
      desc.cellMaterial.clone(),
    );
    body.cellMaterials = desc.cellMaterials;
    body.triangleList = Uint32Array.from(skin);
    body.chamber = chamber && Uint32Array.from(chamber);
    body.edgeKinds = Uint8Array.from(desc.edgeKinds);
    body.edgeShear = Float32Array.from(desc.edgeShear);
    body.airDrag = desc.airDrag;
    body.aero = desc.aero;
    body.tetherStretch = desc.tethers;
    if (desc.tethers !== null) this.tethersDirty = true;
    if (desc.skinMax) {
      if (desc.skinMax.length !== particles || (desc.skinBack && desc.skinBack.length !== particles))
        throw softError(
          `The skin constraints hold ${desc.skinMax.length} particles but the body has ${particles}; set them after its particles.`,
        );
      body.applySkin(desc.skinMax.slice(), desc.skinBack?.slice() ?? null);
    }
    body.density = desc.density;
    body.waterRadius = desc.radius ?? null;
    body.grid = desc.grid && { ...desc.grid };
    body.sourceMesh = desc.sourceMesh && {
      particles: desc.sourceMesh.particles.slice(),
      indices: desc.sourceMesh.indices.slice(),
      uvs: desc.sourceMesh.uvs && desc.sourceMesh.uvs.slice(),
    };
    if (desc.skin) {
      body.skin = desc.skin;
      body.skinCells = Uint32Array.from(desc.cells);
    }
    body.matched = desc.shapeMatching;
    body.collisionGroups = desc.groups;
    body.selfContacts = desc.selfContacts;
    if (restVolume > 0) {
      body.surfaceRest = restVolume;
      body.volumeOn = true;
    }
    body.selfFriction = desc.selfFriction;
    if (desc.membrane > 0) {
      body.membrane = desc.membrane;
      body.membraneRest = membraneRest(desc.positions, desc.triangles);
      body.burstStretch = desc.burstStretch;
      body.membraneEntangle = desc.membraneEntangle;
      body.membraneLock = desc.membraneLock;
      body.membraneRelax = [...desc.membraneRelax];
    }
    body.selfThickness = Math.min(radius, half);
    body.dominance = desc.dominance;
    body.canSleepFlag = desc.canSleep;
    body.additionalIterations = desc.additionalIterations;
    body.oriented = desc.oriented;
    if (cells) {
      const [mu, lambda] = desc.cellMaterial.lame(),
        model = CELL_MODEL[desc.cellMaterial.model];
      for (let t = 0; t < cells; t++) {
        const [a, b, d, e] = [0, 1, 2, 3].map((k) => firstParticle + desc.cells[t * 4 + k]!) as [
          number,
          number,
          number,
          number,
        ];
        // The cells were checked when they were set, so none is flat.
        this.exports.soft_tet_set(range.first + t, a, b, d, e, mu, lambda, model);
      }
      this.linkCells(range, handle);
    }
    body.clusterInfo = desc.clusterGroups.map((group) => ({
      members: [...group],
      hertz: desc.clusterHertz,
      matching: true,
      stiffness: 1,
      edgeSoftness: null,
      tearResistance: 1,
      proxy: null,
      lin: [0, 0, 0],
      ang: [0, 0, 0],
    }));
    if (memberCount) {
      const members = this.cellColumns().member!;
      let at = range.memberFirst;
      desc.clusterGroups.forEach((group, k) => {
        for (const particle of group) members[at++] = firstParticle + particle;
        this.exports.soft_cluster_set(
          range.clusterFirst + k,
          at - group.length,
          group.length,
          desc.clusterHertz * 2 * Math.PI,
        );
      });
    }
    this.bodies.push(body);
    this.writeFiber(range, fiber);
    this.writeOrthotropy(range, desc.orthotropy);
    this.writeOrthotropicStrength(range, desc.orthotropicStrength);
    this.writeCrackBand(range, desc.crackBand);
    body.remember();
    this.setCellSolver(body, mode);
    this.writeMaterial(body);
    this.writeCellMaterial(body);
    this.syncCloth();
    this.syncVolume();
    if (gas) this.setGas(body, gasLoad, gas.ambientPressure!);
    else this.setVolume(body, desc.volumeFactor);
    // A surface collider only when asked: the particles and the faces meet rigid bodies in the soft step, and a mesh would answer
    // a second time.
    if (desc.surfaceSettings) this.createSurfaceCollider(body, desc.surfaceSettings);
    body.tensileNucleation = nucleus;
    body.coplanarToughness = toughness;
    if (fracture !== null) this.tensileFractures.set(body, fracture);
    return body;
  }

  /**
   * Calls `hook` for each contact a particle has with a collider that asks for it (`collider.setActiveHooks({modifyContacts:
   * true})`), once a step before it is used, so a one-way platform, a conveyor or a sticky patch can edit or drop it (Rapier's
   * `modify_solver_contacts`). Pass null to stop. Rapier's soft hook also offers its edge, vertex and volume-patch candidates,
   * which are its contact solver's own; here a contact is the plane a particle meets.
   */
  setContactHook(hook: ((contact: SoftContact) => void) | null): void {
    this.contactHook = hook;
  }

  /** @internal Puts a body to sleep or wakes it: its particles are left out of the prediction while it sleeps. */
  setSleep(body: SoftBody, asleep: boolean): void {
    this.columns().bsleep[body.handle] = asleep ? 1 : 0;
    body.asleep = asleep;
    body.quiet = 0;
    if (asleep) {
      const { vx, vy, vz } = this.columns();
      for (let i = 0; i < body.particles; i++)
        vx[body.firstParticle + i] = vy[body.firstParticle + i] = vz[body.firstParticle + i] = 0;
    }
  }

  /** Counts how long each body has been still, and puts the ones that may sleep to sleep. */
  private updateSleep(dt: number, c: Columns): void {
    for (const body of this.bodies) {
      if (body.asleep || !body.canSleepFlag) continue;
      if (
        body.cellRange.count > 0 ||
        body.clusterInfo.length > 0 ||
        body.force.some((f) => f !== 0) ||
        body.pointForces.size > 0 ||
        this.attachments.some((a) => a.soft === body)
      ) {
        body.quiet = 0;
        continue;
      }
      let fastest = 0;
      for (let i = 0; i < body.particles; i++) {
        const row = body.firstParticle + i;
        if (c.w[row] === 0) continue;
        fastest = Math.max(fastest, Math.hypot(c.vx[row]!, c.vy[row]!, c.vz[row]!));
      }
      body.quiet = fastest < 0.002 ? body.quiet + dt : 0;
      if (body.quiet >= 2) this.setSleep(body, true);
    }
  }

  /** @internal Initializes the volume target of a newly cut closed piece. */
  setVolumeFactorOf(body: SoftBody, factor: number): void {
    this.syncVolume();
    this.setVolume(body, factor);
  }

  /** @internal The current volume of a body's closed surface. */
  surfaceVolume(body: SoftBody): number {
    return this.exports.soft_volume(body.handle);
  }

  /** @internal Sets the volume a body holds, as a factor of its rest volume, or lets it go. */
  setVolume(body: SoftBody, factor: number | null): void {
    const c = this.columns();
    c.vb_on[body.handle] = factor === null ? 0 : 1;
    c.vb_target[body.handle] = (factor ?? 1) * body.surfaceRest;
    c.vb_ambient[body.handle] = 0;
  }

  /** @internal Stores the fill entirely in native snapshot columns. */
  setGas(body: SoftBody, gas: number, ambientPressure: number): void {
    const c = this.columns();
    c.vb_on[body.handle] = body.chamber ? CELL_GAS_MODE : GAS_VOLUME_MODE;
    c.vb_target[body.handle] = gas;
    c.vb_ambient[body.handle] = ambientPressure;
    body.ambientBase = ambientPressure;
  }

  /** @internal The chamber's current pressure follows its live volume. */
  gasState(body: SoftBody): SoftGasState | null {
    const c = this.columns(),
      row = body.handle;
    if (c.vb_on[row] !== GAS_VOLUME_MODE && c.vb_on[row] !== CELL_GAS_MODE) return null;
    const volume = this.surfaceVolume(body);
    if (!(volume > 0 && Number.isFinite(volume)))
      throw new MargoError(
        'state',
        'The gas shell has lost its positive volume. Restore an outward, uncollapsed shell before sampling pressure.',
      );
    return { volume, pressure: c.vb_target[row]! / volume, ambientPressure: c.vb_ambient[row]! };
  }

  /** Lays the triangles of the bodies that have a closed volume into the kernel. */
  private syncVolume(): void {
    const on = this.bodies.filter((b) => b.volumeOn);
    let triangles = 0;
    for (const b of on) triangles += (b.chamber ?? b.triangleList).length / 3;
    // A relaxing membrane's stresses live in the kernel's triangle rows, which are laid anew here: they are carried over.
    const carried = new Map<SoftBody, Float32Array[]>();
    for (const b of on)
      if (b.membraneRelax[0] > 0 && b.membraneRow >= 0) {
        const was = this.columns();
        carried.set(
          b,
          RELAXING_COLUMNS.map((name) => was[name]!.slice(b.membraneRow, b.membraneRow + b.triangleList.length / 3)),
        );
      }
    this.exports.soft_volume_reserve(triangles);
    this.capacity[5] = Math.max(this.capacity[5]!, triangles);
    this.view = null;
    const c = this.columns();
    let at = 0;
    for (const b of on) {
      c.vb_first[b.handle] = at / 3;
      c.vb_count[b.handle] = (b.chamber ?? b.triangleList).length / 3;
      if (b.membrane > 0 && b.membraneRest.length !== (b.triangleList.length / 3) * 5)
        throw new MargoError(
          'state',
          "A membrane body's triangles changed; a membrane shell cannot be cut or retriangulated. Make a new body.",
        );
      c.vb_mu[b.handle] = b.membrane;
      c.vb_me[b.handle] = b.membraneEntangle;
      c.vb_lock[b.handle] = b.membraneLock;
      c.vb_vs[b.handle] = b.membraneRelax[0];
      c.vb_vt[b.handle] = b.membraneRelax[1];
      if (b.membraneRelax[0] > 0) {
        const kept = carried.get(b);
        RELAXING_COLUMNS.forEach((name, k) => {
          if (kept) c[name]!.set(kept[k]!, at / 3);
          else c[name]!.fill(0, at / 3, at / 3 + b.triangleList.length / 3);
        });
        b.membraneRow = at / 3;
      }
      for (let t = 0, first = at / 3; t < b.triangleList.length / 3 && b.membrane > 0; t++) {
        c.mt_a[first + t] = b.membraneRest[t * 5]!;
        c.mt_b[first + t] = b.membraneRest[t * 5 + 1]!;
        c.mt_c[first + t] = b.membraneRest[t * 5 + 2]!;
        c.mt_d[first + t] = b.membraneRest[t * 5 + 3]!;
        c.mt_area[first + t] = b.membraneRest[t * 5 + 4]!;
      }
      for (const v of b.chamber ?? b.triangleList) c.vtri[at++] = b.firstParticle + v;
    }
  }

  /** @internal Pins a particle to a point fixed in a rigid body: where the particle is now, in the body's frame. */
  attach(soft: SoftBody, index: number, body: PhysicsBody): void {
    if (!body.valid)
      throw new MargoError('state', 'That rigid body was removed; pass a body that is still in the world.');
    if (this.attachments.some((a) => a.soft === soft && a.index === index && a.body === body)) return;
    const p = soft.particlePosition(index),
      q = body.rotation,
      d = [p[0] - body.position[0], p[1] - body.position[1], p[2] - body.position[2]],
      local = rotate([-q[0], -q[1], -q[2], q[3]], d);
    this.attachments.push({ soft, index, body, local });
  }

  /** @internal Lets a particle go: from one body, or from every body it is pinned to. */
  release(soft: SoftBody, index: number, body?: PhysicsBody): boolean {
    const before = this.attachments.length;
    this.attachments = this.attachments.filter(
      (a) => !(a.soft === soft && a.index === index && (!body || a.body === body)),
    );
    return this.attachments.length !== before;
  }

  /** Lays the triangles of the bodies that collide with themselves into the kernel's cloth search. */
  private syncCloth(): void {
    const on = this.bodies.filter((b) => b.selfContacts);
    let triangles = 0,
      thickness = Infinity,
      friction = 0;
    for (const b of on) {
      triangles += b.triangleList.length / 3;
      friction = Math.max(friction, b.selfFriction);
      thickness = Math.min(thickness, b.selfThickness);
    }
    const at = this.exports.soft_cloth_reserve(triangles, Math.max(triangles * 8 + 64, 16384)),
      buffer = new Uint32Array(this.exports.memory.buffer, at, triangles * 3);
    let k = 0;
    for (const b of on) for (const v of b.triangleList) buffer[k++] = b.firstParticle + v;
    this.exports.soft_cloth_enable(triangles, on.length ? thickness : 0, friction);
    this.view = null;
  }

  /** @internal Sets every cluster's spring of a body: on at its stiffness, or off. */
  writeClusterSprings(body: SoftBody): void {
    const f = this.cellColumns();
    body.clusterInfo.forEach((info, k) => {
      f.comega![body.cellRange.clusterFirst + k] = info.matching && info.hertz > 0 ? info.hertz * 2 * Math.PI : 0;
    });
  }

  /**
   * @internal Writes the clusters of a body again from `infos`, in a block at the end of the cluster rows (the old block is left
   * dead, its counts zero, until a removal packs the rows), keeping the rest places of the clusters it had.
   */
  rewriteClusters(
    body: SoftBody,
    infos: ClusterInfo[],
    keep: number[],
    extra?: { members: number[]; hertz: number },
  ): void {
    const old = this.cellColumns(),
      r = body.cellRange,
      oldStart = old.cstart!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount),
      oldCount = old.ccount!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount),
      oldOmega = old.comega!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount),
      oldProxy = old.cproxy!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount),
      rest = [old.rest0!, old.rest1!, old.rest2!].map((column) => column.slice()),
      members = old.member!.slice();
    const newClusters = keep.length + (extra ? 1 : 0),
      newMembers = keep.reduce((sum, k) => sum + oldCount[k]!, 0) + (extra ? extra.members.length : 0);
    this.reserveCells(this.cellTotal, this.clusterTotal + newClusters, this.memberTotal + newMembers);
    const f = this.cellColumns();
    // The old rows go dead.
    for (let k = 0; k < r.clusterCount; k++) {
      f.ccount![r.clusterFirst + k] = 0;
      (f.cproxy as unknown as Uint32Array)[r.clusterFirst + k] = 0;
    }
    const first = this.clusterTotal;
    let at = this.memberTotal;
    keep.forEach((k, row) => {
      (f.cstart as unknown as Uint32Array)[first + row] = at;
      (f.ccount as unknown as Uint32Array)[first + row] = oldCount[k]!;
      f.comega![first + row] = oldOmega[k]!;
      (f.cproxy as unknown as Uint32Array)[first + row] = oldProxy[k]!;
      for (let j = 0; j < oldCount[k]!; j++) {
        (f.member as unknown as Uint32Array)[at + j] = members[oldStart[k]! + j]!;
        f.rest0![at + j] = rest[0]![oldStart[k]! + j]!;
        f.rest1![at + j] = rest[1]![oldStart[k]! + j]!;
        f.rest2![at + j] = rest[2]![oldStart[k]! + j]!;
      }
      at += oldCount[k]!;
    });
    if (extra) {
      for (const particle of extra.members) (f.member as unknown as Uint32Array)[at++] = body.firstParticle + particle;
      this.exports.soft_cluster_set(
        first + keep.length,
        at - extra.members.length,
        extra.members.length,
        extra.hertz > 0 ? extra.hertz * 2 * Math.PI : 0,
      );
    }
    this.clusterTotal += newClusters;
    this.memberTotal += newMembers;
    body.cellRange = {
      ...r,
      clusterFirst: first,
      clusterCount: newClusters,
      memberFirst: this.memberTotal - newMembers,
      memberCount: newMembers,
    };
    body.clusterInfo = infos;
    this.writeClusterSprings(body);
  }

  /** @internal Makes a cluster of a body's particles. */
  addCluster(body: SoftBody, indices: ArrayLike<number>, hertz: number): number {
    if (!(hertz >= 0 && Number.isFinite(hertz)))
      throw softError('Shape matching stiffness must be 0 (off) or a number of hertz.');
    const members = Array.from(indices, (index) => {
      if (!Number.isInteger(index) || index < 0 || index >= body.particles)
        throw softError(`Cluster particle ${index} must be in this body (0 to ${body.particles - 1}).`);
      return index;
    });
    if (members.length < 1) throw softError('A cluster has at least one particle.');
    const info: ClusterInfo = {
      members,
      hertz: hertz || DEFAULT_CLUSTER_HERTZ,
      matching: hertz > 0,
      stiffness: 1,
      edgeSoftness: null,
      tearResistance: 1,
      proxy: null,
      lin: [0, 0, 0],
      ang: [0, 0, 0],
    };
    this.rewriteClusters(
      body,
      [...body.clusterInfo, info],
      body.clusterInfo.map((_, k) => k),
      { members, hertz: info.matching ? hertz : 0 },
    );
    this.writeClusterSprings(body);
    return body.clusterInfo.length - 1;
  }

  /** @internal Removes a cluster of a body and its proxy. */
  removeCluster(body: SoftBody, cluster: number): void {
    const info = body.clusterInfo[cluster]!;
    if (info.proxy) this.physics.removeBody(info.proxy);
    const keep = body.clusterInfo.map((_, k) => k).filter((k) => k !== cluster);
    this.rewriteClusters(
      body,
      keep.map((k) => body.clusterInfo[k]!),
      keep,
    );
    if (body.rootCluster === cluster) body.rootCluster = -1;
    else if (body.rootCluster > cluster) body.rootCluster--;
    this.writeCellMaterial(body);
    this.writeMaterial(body);
  }

  /** @internal The rigid body of a cluster, made when first asked for. */
  clusterProxy(body: SoftBody, cluster: number): PhysicsBody {
    const info = body.clusterInfo[cluster]!;
    if (info.proxy) return info.proxy;
    const f = this.cellColumns(),
      row = body.cellRange.clusterFirst + cluster;
    (f.cproxy as unknown as Uint32Array)[row] = 1;
    this.exports.soft_fem_proxies(1);
    const after = this.cellColumns(),
      c = this.columns(),
      start = after.cstart![row]!;
    let mass = 0,
      spread = 0;
    const px = after.cpx![row]!,
      py = after.cpy![row]!,
      pz = after.cpz![row]!;
    for (let k = 0; k < info.members.length; k++) {
      const particle = body.firstParticle + info.members[k]!,
        m = c.w[particle]! > 0 ? 1 / c.w[particle]! : 1e6;
      mass += m;
      spread += m * ((c.x[particle]! - px) ** 2 + (c.y[particle]! - py) ** 2 + (c.z[particle]! - pz) ** 2);
    }
    void start;
    const proxy = this.physics.addBody(null, {
      type: 'dynamic',
      position: [px, py, pz],
      rotation: [after.cqx![row]!, after.cqy![row]!, after.cqz![row]!, after.cqw![row]!],
      gravityScale: 0,
    });
    const inertia = Math.max((2 / 3) * spread, 1e-9);
    proxy.setMassProperties({ mass, centerOfMass: [0, 0, 0], inertia: [inertia, inertia, inertia] });
    info.proxy = proxy;
    info.lin = [0, 0, 0];
    info.ang = [0, 0, 0];
    return proxy;
  }

  /** @internal What the rigid world did to the proxies' velocities in its step goes to the particles. */
  private takeFromProxies(): void {
    for (const body of this.bodies)
      body.clusterInfo.forEach((info, k) => {
        const proxy = info.proxy;
        if (!proxy || !proxy.valid) return;
        const c = this.columns(),
          f = this.cellColumns(),
          row = body.cellRange.clusterFirst + k,
          lin = proxy.linearVelocity,
          ang = proxy.angularVelocity,
          dv: Vec3 = [lin[0] - info.lin[0], lin[1] - info.lin[1], lin[2] - info.lin[2]],
          dw: Vec3 = [ang[0] - info.ang[0], ang[1] - info.ang[1], ang[2] - info.ang[2]];
        if (dv[0] === 0 && dv[1] === 0 && dv[2] === 0 && dw[0] === 0 && dw[1] === 0 && dw[2] === 0) return;
        const centre = [f.cpx![row]!, f.cpy![row]!, f.cpz![row]!];
        for (const i of info.members) {
          const particle = body.firstParticle + i;
          if (c.w[particle] === 0) continue;
          const rx = c.x[particle]! - centre[0]!,
            ry = c.y[particle]! - centre[1]!,
            rz = c.z[particle]! - centre[2]!;
          c.vx[particle] = c.vx[particle]! + dv[0] + dw[1] * rz - dw[2] * ry;
          c.vy[particle] = c.vy[particle]! + dv[1] + dw[2] * rx - dw[0] * rz;
          c.vz[particle] = c.vz[particle]! + dv[2] + dw[0] * ry - dw[1] * rx;
        }
      });
  }

  /** @internal Puts every proxy where its cluster stands, with the cluster's velocity. */
  private giveToProxies(dt: number): void {
    for (const body of this.bodies)
      body.clusterInfo.forEach((info, k) => {
        const proxy = info.proxy;
        if (!proxy || !proxy.valid) return;
        const f = this.cellColumns(),
          row = body.cellRange.clusterFirst + k;
        info.lin = [f.clx![row]!, f.cly![row]!, f.clz![row]!];
        info.ang = [f.cax![row]!, f.cay![row]!, f.caz![row]!];
        // The rigid step moves the proxy on by one step, so it is put that far back and lands where the cluster is.
        const [x, y, z, w] = [f.cqx![row]!, f.cqy![row]!, f.cqz![row]!, f.cqw![row]!],
          [ox, oy, oz] = info.ang,
          half = 0.5 * dt,
          nx = x - half * (ox * w + oy * z - oz * y),
          ny = y - half * (oy * w + oz * x - ox * z),
          nz = z - half * (oz * w + ox * y - oy * x),
          nw = w - half * (-ox * x - oy * y - oz * z),
          length = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw) || 1;
        proxy.setPosition(
          [f.cpx![row]! - info.lin[0] * dt, f.cpy![row]! - info.lin[1] * dt, f.cpz![row]! - info.lin[2] * dt],
          false,
        );
        proxy.setRotation([nx / length, ny / length, nz / length, nw / length], false);
        proxy.setLinearVelocity(info.lin, false);
        proxy.setAngularVelocity(info.ang, false);
      });
  }

  /** @internal Finds again the cells across each face of a body's cells, after their corners were rewritten. */
  relinkCells(body: SoftBody): void {
    this.linkCells(body.cellRange, body.handle);
  }

  /** @internal The serialized mode for this body, independent of its current tet count. */
  cellSolver(body: SoftBody): SoftSolver {
    const mode = (this.columns().pflags[body.firstParticle]! & SOLVER_MODE_MASK) >>> SOLVER_MODE_SHIFT;
    // Old saves carry the FEM flag in the cell, before there was an explicit body mode.
    if (mode === 0 && body.cellRange.count > 0 && this.cellColumns().flags![body.cellRange.first]! & IMPLICIT_CELL)
      return 'fem';
    return SOLVER_MODES[mode]!;
  }

  /** @internal Applies a fresh solver mode to existing cells without replacing their material or rest shape. */
  setCellSolver(body: SoftBody, solver: SoftSolver): void {
    const f = this.cellColumns();
    const { first, count } = body.cellRange;
    if (
      solver !== 'vertex-block' &&
      (needsVertexBlocks(body.cellMaterial) || body.cellMaterials?.some(needsVertexBlocks))
    )
      throw new MargoError(
        'state',
        'A rubber curve, a network and relaxation need vertex-block. Keep that solver or clear them from the material.',
      );
    if (count > 0) checkSolverModel(solver, f.model![first]!);
    if (solver !== 'vertex-block' && this.cellOrthotropy(body))
      throw softError(
        'A body with orthotropic stiffness needs vertex-block. Choose vertex-block to retain its tensor.',
      );
    const flags = this.columns().pflags;
    flags[body.firstParticle] =
      (flags[body.firstParticle]! & ~SOLVER_MODE_MASK) | (SOLVER_CODE[solver] << SOLVER_MODE_SHIFT);
    for (let t = first; t < first + count; t++) {
      const flags = f.flags![t]! & ~(IMPLICIT_CELL | VERTEX_BLOCK_CELL | PROJECTIVE_CELL);
      f.flags![t] = flags | cellSolverFlag(solver, f.model![t]!);
    }
    // A cloth or rope takes the solver in its edges.
    if (count === 0) this.writeMaterial(body);
  }

  /** @internal Writes a body's material into its cell rows while retaining their rest shapes. */
  writeCellMaterial(body: SoftBody): void {
    const { first, count } = body.cellRange;
    if (count === 0) return;
    const f = this.cellColumns(),
      uniform = body.cellMaterial,
      lame = uniform.lame(),
      mode = cellSolverFlag(body.solverKind, CELL_MODEL[uniform.model]),
      flags = f.flags as unknown as Uint32Array,
      orthotropy = this.cellOrthotropy(body),
      referenceShear = orthotropy && Math.max(orthotropy[15]!, orthotropy[16]!, orthotropy[17]!),
      sets = body.clusterInfo.map((info) => new Set(info.members));
    for (let t = first; t < first + count; t++) {
      let stiffness = 1,
        resistance = 1;
      body.clusterInfo.forEach((info, k) => {
        const inside = [0, 1, 2, 3].every((j) => sets[k]!.has(f[`p${j}`]![t]! - body.firstParticle));
        if (inside) {
          stiffness *= info.stiffness;
          resistance *= info.tearResistance;
        }
      });
      const layer = body.cellMaterials?.[t - first];
      const m = layer ?? uniform;
      const [baseMu, baseLambda] = layer ? layer.lame() : lame;
      f.mu![t] = baseMu * stiffness;
      f.lambda![t] = baseLambda * stiffness;
      (f.model as unknown as Uint32Array)[t] = CELL_MODEL[m.model];
      f.yield_strain![t] = m.yieldStrain;
      f.creep![t] = m.creep;
      f.tear![t] = m.tearStrain * resistance;
      f.flow_max![t] = m.plasticMax;
      const arm = relaxTerms(m)[0];
      f.rx0![t] = arm?.strength ?? 0;
      f.rx1![t] = arm?.time ?? 0;
      f.smooth![t] = m.tearSmoothing;
      f.interior![t] = m.interiorStrength;
      // A cell's shear wave crosses it in size / sqrt(mu / density): damping 2 zeta of that frequency.
      const size = Math.cbrt(6 * f.vol0![t]!),
        wave = Math.sqrt(((referenceShear ?? baseMu) * stiffness) / m.density) / size;
      const rate = (m.deformationDamping ?? this.cellDamping) + 2 * m.elasticDampingRatio * wave;
      f.damp![t] = rate;
      // The implicit solver damps by a factor on the stiffness: the rate over the square of the cell's wave frequency.
      f.imp_beta![t] = wave > 0 ? rate / (wave * wave) : 0;
      flags[t] = (flags[t]! & ~(IMPLICIT_CELL | VERTEX_BLOCK_CELL | PROJECTIVE_CELL)) | mode;
    }
    this.writeRubber(body);
    this.writeProny(body);
  }

  private pronyWords(): Float32Array | undefined {
    const at = this.exports.soft_fem_prony_rows();
    if (at !== 0 && this.cellTotal > 0)
      return new Float32Array(this.exports.memory.buffer, at, 8 * PRONY_EXTRA * this.cellTotal);
  }

  /** Writes the Prony terms past a cell's first (`relaxTerms`) into the kernel's rows, once any cell has one. */
  private writeProny(body: SoftBody): void {
    const { first, count } = body.cellRange;
    if (!hasPronySeries(body) && !this.exports.soft_fem_prony_rows()) return;
    for (let t = 0; t < count; t++) {
      const terms = relaxTerms(body.cellMaterials?.[t] ?? body.cellMaterial);
      for (let k = 1; k <= PRONY_EXTRA; k++)
        this.exports.soft_fem_prony(first + t, k, terms[k]?.strength ?? 0, terms[k]?.time ?? 0);
    }
  }

  private rubberState(): Float32Array | undefined {
    const start = this.exports.soft_fem_rubber_rows();
    if (start !== 0 && this.cellTotal > 0)
      return new Float32Array(this.exports.memory.buffer, start, 3 * this.cellTotal);
  }

  private writeRubber(body: SoftBody): void {
    const { first, count } = body.cellRange;
    if (
      !body.cellMaterial.rubber &&
      !body.cellMaterial.network &&
      !body.cellMaterials?.some((material) => material.rubber || material.network) &&
      !this.exports.soft_fem_rubber_rows()
    )
      return;
    for (let t = 0; t < count; t++)
      this.exports.soft_fem_rubber(first + t, ...rubberWords(body.cellMaterials?.[t] ?? body.cellMaterial));
  }

  private writeFiber({ first, count }: CellRange, fiber: SoftFiber | null): void {
    if (fiber) {
      this.exports.soft_fem_fiber(first, count, ...fiber.direction, fiber.modulus);
    } else {
      this.exports.soft_fem_fiber(first, count, 0, 0, 0, 0);
    }
  }

  private writeOrthotropy({ first, count }: CellRange, words: readonly number[] | null): void {
    this.exports.soft_fem_orthotropy(first, count, ...(words ?? NO_ORTHOTROPY));
  }

  private orthotropyWords(): Float32Array | undefined {
    const at = this.exports.soft_fem_orthotropy_rows();
    if (at !== 0 && this.cellTotal > 0)
      return new Float32Array(this.exports.memory.buffer, at, this.cellTotal * ORTHOTROPY_WORDS);
  }

  /** @internal The material coefficients of a body's first cell, shared by every cell in the body. */
  cellOrthotropy({ cellRange }: SoftBody): readonly number[] | null {
    const view = this.orthotropyWords();
    const at = cellRange.first * ORTHOTROPY_WORDS;
    if (!view || cellRange.count === 0 || view[at + 9] === 0) return null;
    return Array.from(view.subarray(at, at + ORTHOTROPY_WORDS));
  }

  private writeOrthotropicStrength({ first, count }: CellRange, strengths: readonly number[] | null): void {
    this.exports.soft_fem_orthotropic_failure(first, count, ...(strengths ?? NO_ORTHOTROPIC_FAILURE));
  }

  private orthotropicFailureWords(): Float32Array | undefined {
    const at = this.exports.soft_fem_orthotropic_failure_rows();
    if (at !== 0 && this.cellTotal > 0)
      return new Float32Array(this.exports.memory.buffer, at, this.cellTotal * FAILURE_WORDS);
  }

  /** @internal Reads a copy of the authored material strengths from a body's first cell. */
  cellOrthotropicStrength({ cellRange }: SoftBody): readonly number[] | null {
    const view = this.orthotropicFailureWords();
    const at = cellRange.first * FAILURE_WORDS;
    if (!view || cellRange.count === 0 || view[at] === 0) return null;
    return Array.from(view.subarray(at, at + STRENGTH_COUNT));
  }

  /** @internal Copies all authored strength and load rows of a body before changing its topology. */
  copyOrthotropicFailure({ cellRange }: SoftBody): Float32Array | null {
    const view = this.orthotropicFailureWords();
    const first = cellRange.first * FAILURE_WORDS;
    if (!view || cellRange.count === 0 || view[first] === 0) return null;
    return view.slice(first, first + cellRange.count * FAILURE_WORDS);
  }

  /** @internal Carries one or more saved cell histories into the new topology. */
  restoreOrthotropicFailure(first: number, history: Float32Array, start = 0, count = 1): void {
    this.orthotropicFailureWords()!.set(
      history.subarray(start * FAILURE_WORDS, (start + count) * FAILURE_WORDS),
      first * FAILURE_WORDS,
    );
  }

  private writeCrackBand({ first, count }: CellRange, lengths: readonly number[] | null): void {
    this.exports.soft_fem_crack_band(first, count, ...(lengths ?? NO_CRACK_BAND));
  }

  private crackBandWords(): Float32Array | undefined {
    const at = this.exports.soft_fem_crack_band_rows();
    if (at !== 0 && this.cellTotal > 0)
      return new Float32Array(this.exports.memory.buffer, at, this.cellTotal * BAND_WORDS);
  }

  /** @internal The six critical lengths copied into a fragment's descriptor. */
  cellCrackBand({ cellRange }: SoftBody): readonly number[] | null {
    const view = this.crackBandWords();
    const first = cellRange.first * BAND_WORDS;
    if (!view || cellRange.count === 0 || view[first] === 0) return null;
    return Array.from(view.subarray(first, first + BAND_LIMITS));
  }

  /** @internal Copies the irreversible damage state before changing topology. */
  copyCrackBand({ cellRange }: SoftBody): Float32Array | null {
    const view = this.crackBandWords();
    const first = cellRange.first * BAND_WORDS;
    if (!view || cellRange.count === 0 || view[first] === 0) return null;
    return view.slice(first, first + cellRange.count * BAND_WORDS);
  }

  /** @internal Carries the damage histories to the new tetrahedra. */
  restoreCrackBand(first: number, history: Float32Array, start = 0, count = 1): void {
    this.crackBandWords()!.set(history.subarray(start * BAND_WORDS, (start + count) * BAND_WORDS), first * BAND_WORDS);
  }

  private fiberWords(): Float32Array | undefined {
    const at = this.exports.soft_fem_fiber_rows();
    if (at !== 0 && this.cellTotal > 0) return new Float32Array(this.exports.memory.buffer, at, this.cellTotal * 4);
  }

  /** @internal Reads the body's reinforcement from its serialized native rows. */
  cellFiber({ cellRange }: SoftBody): SoftFiber | null {
    const view = this.fiberWords();
    const at = cellRange.first * 4;
    if (!view || cellRange.count === 0 || view[at + 3] === 0) return null;
    return { direction: [view[at]!, view[at + 1]!, view[at + 2]!], modulus: view[at + 3]! };
  }

  /** @internal Finds the cell across each face of a body's cells, marks the ones with no outside face, and names their body. */
  private linkCells(range: CellRange, handle: number): void {
    const f = this.cellColumns(),
      faces = new Map<string, [number, number]>(),
      none = NO_NEIGHBOUR;
    for (let t = range.first; t < range.first + range.count; t++) {
      const corner = [f.p0![t]!, f.p1![t]!, f.p2![t]!, f.p3![t]!];
      (f.cbody as unknown as Uint32Array)[t] = handle;
      (f.flags as unknown as Uint32Array)[t] = (f.flags as unknown as Uint32Array)[t]! & ~INTERIOR_CELL;
      for (let k = 0; k < 4; k++) {
        (f[`nb${k}`] as unknown as Uint32Array)[t] = none;
        const key = corner
          .filter((_, j) => j !== k)
          .sort((a, b) => a - b)
          .join(',');
        const other = faces.get(key);
        if (other) {
          (f[`nb${k}`] as unknown as Uint32Array)[t] = other[0];
          (f[`nb${other[1]}`] as unknown as Uint32Array)[other[0]] = t;
        } else faces.set(key, [t, k]);
      }
    }
    for (let t = range.first; t < range.first + range.count; t++)
      if ([0, 1, 2, 3].every((k) => (f[`nb${k}`] as unknown as Uint32Array)[t] !== none))
        (f.flags as unknown as Uint32Array)[t] = (f.flags as unknown as Uint32Array)[t]! | INTERIOR_CELL;
  }

  /** @internal Writes a body's material into its edge rows. */
  writeMaterial(body: SoftBody): void {
    this.bendsDirty = true;
    const c = this.columns(),
      fem = this.cellColumns(),
      { edgeSoftness, bendSoftness, tearStrain, shapeMatchingSoftness } = body.material;
    c.b_omega[body.handle] = shapeMatchingSoftness.naturalFrequency * 2 * Math.PI;
    c.b_zeta[body.handle] = shapeMatchingSoftness.dampingRatio;
    c.vb_omega[body.handle] = body.material.volumeSoftness.naturalFrequency * 2 * Math.PI;
    c.vb_zeta[body.handle] = body.material.volumeSoftness.dampingRatio;
    const sets = body.clusterInfo.map((info) => new Set(info.members)),
      blocks = body.cellRange.count === 0 && body.solverKind === 'vertex-block';
    for (let e = 0; e < body.edgeTotal; e++) {
      const row = body.firstEdge + e,
        bend = e >= body.structural,
        ends = [c.ea[row]! - body.firstParticle, c.eb[row]! - body.firstParticle];
      let softness = bend ? bendSoftness : (body.threadSoftness(e) ?? edgeSoftness),
        resistance = 1;
      body.clusterInfo.forEach((info, k) => {
        if (!ends.every((end) => sets[k]!.has(end))) return;
        if (!bend && info.edgeSoftness) softness = info.edgeSoftness;
        resistance *= info.tearResistance;
      });
      c.omega[row] = softness.naturalFrequency * 2 * Math.PI;
      c.zeta[row] = softness.dampingRatio;
      // A woven sheet's warp and weft are threads, held exactly with each other when rigid; its diagonals, with no softness
      // of their own, are the fabric's shear: a stiffness, so the kernel takes the particles' masses as they are.
      const kind = bend ? 0 : body.edgeKinds[e],
        shear = body.material.shear;
      let flags = c.eflags[row]! & ~(SHEET | STIFFNESS | BLOCK);
      // A sheet's edges: a woven sheet's threads, or every structural edge of a body of triangles with no cells (a trimesh, a
      // cloth made of one), which has no redundant edge.
      const sheet =
        kind === THREAD_WARP ||
        kind === THREAD_WEFT ||
        (!bend && body.edgeKinds.length === 0 && body.triangleList.length > 0 && body.cellRange.count === 0);
      if (sheet) flags |= SHEET;
      const tensile = body.material.tensile,
        tension =
          tensile && softness === edgeSoftness
            ? kind === THREAD_WARP && !body.material.warpSoftness
              ? tensile.warp
              : kind === THREAD_WEFT && !body.material.weftSoftness
                ? tensile.weft
                : null
            : null;
      c.elimit[row] = 0;
      if (tension && (body.edgeShear[e] ?? 0) > 0) {
        // A thread of the fabric's measured stretch: a stiffness, held in the exact solve with its compliance, and held rigid
        // past the strain it was measured to (its EMT, at 500 gf/cm), where the linear spring no longer describes it.
        c.omega[row] = fabricTensileStiffness(tension) * body.edgeShear[e]!;
        c.zeta[row] = fabricTensileDamping(tension);
        c.elimit[row] = tension.strain / 100;
        flags |= STIFFNESS;
      }
      if (kind === THREAD_SHEAR && !body.material.shearSoftness && shear && softness === edgeSoftness) {
        c.omega[row] = fabricShearStiffness(shear) * (body.edgeShear[e] ?? 1);
        c.zeta[row] = fabricShearDamping(shear);
        flags |= STIFFNESS;
      }
      // A body of edges with no cells on the vertex-block solver: its edges are springs of the block solve (cloth_block.rs).
      if (blocks) flags |= BLOCK;
      // A body of measured bending bends by its bending elements (bend.rs): its bend edges, if it was made with any, rest.
      flags &= ~OFF;
      if (bend && body.material.bending && body.triangleList.length > 0) flags = (flags | OFF) & ~BLOCK;
      c.eflags[row] = flags;
      // The cells' module tears and flows the edges (it smooths the load, shields the interior and keeps the pieces), so the
      // solver's own test is off.
      c.tear[row] = 0;
      const m = body.material,
        flow = { compression: 0, stretch: 1, both: 2 }[m.edgePlasticFlow];
      // A sheet that tears through its faces is not torn at its edges (adaptive-tear.ts decides where it parts).
      const adaptive = m.adaptiveTearing && body.triangleList.length > 0 && body.cellRange.count === 0;
      fem.e_strain![row] = bend || adaptive ? 0 : tearStrain * resistance;
      fem.e_force![row] = bend || adaptive ? 0 : m.tearForce * resistance;
      fem.e_smooth![row] = m.tearSmoothing;
      fem.e_yield![row] = bend ? 0 : m.edgePlasticYield;
      fem.e_creep![row] = m.edgePlasticCreep;
      fem.e_max![row] = m.edgePlasticMax;
      (fem.e_flow as unknown as Uint32Array)[row] = flow;
    }
    (fem.bd_tear_max as unknown as Uint32Array)[body.handle] = body.material.maxTearsPerStep;
    (fem.bd_min_piece as unknown as Uint32Array)[body.handle] = body.material.minPiece;
  }

  /**
   * The whole soft world as one copy, for {@link SoftBodies.restoreSnapshot}: every body (its particles, edges, cells,
   * clusters, tears, pins, targets, skin and tethers, and its settings), the attachments to rigid bodies, and the kernel's
   * memory as it stands between steps, so stepping on from a restore gives the same bits as the first time. A cloth can be
   * scrubbed back and a shot resumed mid-way. It holds the soft kernel's memory, so it is as large as that (a few megabytes for
   * thousands of particles). The world's settings (`wind`, `water`, `substeps`, `iterations`, `splitOnTear`, the contact
   * hook and tear listeners) are yours and are not in it. Take the rigid world's with `physics.takeSnapshot()` beside it.
   */
  takeSnapshot(): SoftSnapshot {
    if (this.disposed)
      throw new MargoError('state', 'SoftBodies was disposed; attach a new one with SoftBodies.attach.');
    const world: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this)) if (!SNAPSHOT_SKIP.has(key)) world[key] = copyState(value);
    const bodies = [...this.bodies];
    return {
      bytes: new Uint8Array(this.exports.memory.buffer).slice(),
      bodies,
      state: {
        world,
        bodies: bodies.map((body) => {
          const own: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(body)) if (key !== 'owner') own[key] = copyState(value);
          return own;
        }),
      },
    };
  }

  /**
   * Puts the soft world back as {@link SoftBodies.takeSnapshot} found it, across bodies made, removed, torn or split since:
   * the bodies of the snapshot are the bodies again (the same `SoftBody` objects, a removed one valid again), and a body made
   * since is removed. A body's surface collider that was removed since is made again with the settings it was made with; a
   * cluster's rigid proxy that was removed is made again when next asked for; an attachment to a rigid body that is gone is
   * dropped; a drawing (`drawSoftBody`) of a body removed since is not brought back, so draw it again.
   * @throws MargoError (`state`) for a snapshot of another soft world or a disposed one.
   */
  restoreSnapshot(snapshot: SoftSnapshot): this {
    if (this.disposed)
      throw new MargoError('state', 'SoftBodies was disposed; attach a new one with SoftBodies.attach.');
    if (snapshot.bodies.some((body) => (body as unknown as { owner: SoftBodies }).owner !== this))
      throw new MargoError(
        'state',
        'That snapshot is of another soft world; restore it with the SoftBodies that took it.',
      );
    const keep = new Set(snapshot.bodies);
    // Bodies made since: their rigid companions go, as remove() takes them.
    for (const body of this.bodies)
      if (!keep.has(body)) {
        for (const info of body.clusterInfo) if (info.proxy?.valid) this.physics.removeBody(info.proxy);
        for (const mesh of this.bound.filter((m) => m.soft === body)) mesh.host.remove();
        body.surface?.remove();
        body.surface = null;
        body.removed = true;
      }
    // The kernel's memory: grown back to the snapshot's size if it was smaller, then written over.
    const memory = this.exports.memory,
      pages = snapshot.bytes.byteLength / 65536 - memory.buffer.byteLength / 65536;
    if (pages > 0) memory.grow(pages);
    // The workers' control words are the pool's, not the world's: a worker may be reading them, so they are not written.
    const bytes = new Uint8Array(memory.buffer),
      skip = this.pool ? this.threadRegion : 0,
      resume = this.pool ? skip + THREAD_WORDS : 0;
    bytes.set(snapshot.bytes.subarray(0, skip));
    bytes.set(snapshot.bytes.subarray(resume), resume);
    bytes.fill(0, snapshot.bytes.byteLength);
    for (const [key, value] of Object.entries(snapshot.state.world))
      (this as Record<string, unknown>)[key] = copyState(value);
    snapshot.bodies.forEach((body, k) => {
      const surface = body.surface,
        settings = body.surfaceSettings;
      for (const [key, value] of Object.entries(snapshot.state.bodies[k]!))
        (body as unknown as Record<string, unknown>)[key] = copyState(value);
      for (const info of body.clusterInfo) if (info.proxy && !info.proxy.valid) info.proxy = null;
      const was = body.surface;
      if (was && !was.valid) {
        body.surface = null;
        this.createSurfaceCollider(body, body.surfaceSettings ?? settings ?? {});
      } else if (!was && surface?.valid) {
        // A surface made since the snapshot goes with it.
        surface.remove();
      }
    });
    // Drawings are the user's: those of the bodies made since went with them above, the rest stay.
    this.bound = this.bound.filter((m) => keep.has(m.soft) && m.host.valid);
    this.attachments = this.attachments.filter((a) => a.body.valid);
    this.view = null;
    this.viewBuffer = null;
    this.cellView = null;
    this.cellViewBuffer = null;
    return this;
  }

  /** Removes a body and its particles; later bodies keep their order, but their numbers shift down by one. */
  remove(body: SoftBody): void {
    if (body.tetherStretch !== null || this.bodies.some((b) => b.tetherStretch !== null)) this.tethersDirty = true;
    this.bendsDirty = true;
    if (body.removed) return;
    const at = this.bodies.indexOf(body);
    if (at < 0)
      throw new MargoError('state', 'That soft body belongs to another world; pass it to the SoftBodies that made it.');
    // Keep the rows of the other bodies, in order, and write them back without the removed one.
    const keep = this.bodies.filter((b) => b !== body),
      fiberSaved = keep.map((b) => this.cellFiber(b)),
      rubber = this.rubberState(),
      rubberSaved =
        rubber &&
        keep.map(({ cellRange }) => rubber.slice(3 * cellRange.first, 3 * (cellRange.first + cellRange.count))),
      prony = this.pronyWords(),
      pronySaved =
        prony &&
        keep.map(({ cellRange }) =>
          prony.slice(8 * PRONY_EXTRA * cellRange.first, 8 * PRONY_EXTRA * (cellRange.first + cellRange.count)),
        ),
      orthotropySaved = keep.map((b) => this.cellOrthotropy(b)),
      fractureSaved = keep.map((b) => this.copyOrthotropicFailure(b)),
      bandSaved = keep.map((b) => this.copyCrackBand(b)),
      c = this.columns(),
      cols = [
        'x',
        'y',
        'z',
        'px',
        'py',
        'pz',
        'vx',
        'vy',
        'vz',
        'w',
        'radius',
        'tx',
        'ty',
        'tz',
        'pflags',
        'rx',
        'ry',
        'rz',
        'slx',
        'sly',
        'slz',
        'sw',
        'cbx',
        'cby',
        'cbz',
        'vbx',
        'vby',
        'vbz',
      ] as const,
      bcols = [
        'b_on',
        'b_omega',
        'b_zeta',
        'bqx',
        'bqy',
        'bqz',
        'bqw',
        'vb_on',
        'vb_omega',
        'vb_zeta',
        'vb_target',
        'vb_ambient',
        'vb_mu',
        'vb_me',
        'vb_lock',
        'vb_vs',
        'vb_vt',
      ] as const,
      ecols = ['rest', 'omega', 'zeta', 'lambda', 'tear', 'eflags'] as const,
      saved = keep.map((b) => ({
        body: b,
        p: cols.map((name) => c[name]!.slice(b.firstParticle, b.firstParticle + b.particles)),
        e: ecols.map((name) => c[name]!.slice(b.firstEdge, b.firstEdge + b.edgeTotal)),
        ea: c.ea.slice(b.firstEdge, b.firstEdge + b.edgeTotal).map((v) => v - b.firstParticle),
        eb: c.eb.slice(b.firstEdge, b.firstEdge + b.edgeTotal).map((v) => v - b.firstParticle),
        b: bcols.map((name) => c[name]![b.handle]!),
        gravity: c.gravity_scale[b.handle]!,
        damping: c.linear_damping[b.handle]!,
        ease: c.b_ease[b.handle]!,
      }));
    // The cells, clusters and cluster members of the others, with particle and member numbers made relative to their body.
    const tetNames = [
        'p0',
        'p1',
        'p2',
        'p3',
        ...Array.from({ length: 9 }, (_, k) => `b${k}`),
        'vol0',
        'mu',
        'lambda',
        'model',
        'yield_strain',
        'creep',
        'tear',
        'flags',
        'damp',
        'imp_beta',
        ...Array.from({ length: 9 }, (_, k) => `o${k}`),
        'flowed',
        'load',
        'flow_max',
        'smooth',
        'interior',
        'cbody',
        'nb0',
        'nb1',
        'nb2',
        'nb3',
        ...CELL_RELAX_COLUMNS,
      ],
      edgeNames = ['e_yield', 'e_creep', 'e_max', 'e_flow', 'e_rest0', 'e_force', 'e_strain', 'e_smooth'],
      bodyNames = ['bd_tear_max', 'bd_min_piece'],
      edgeSaved = keep.map((b) => {
        const f = this.cellColumns();
        return edgeNames.map((name) => f[name]!.slice(b.firstEdge, b.firstEdge + b.edgeTotal));
      }),
      bodySaved = keep.map((b) => {
        const f = this.cellColumns();
        return bodyNames.map((name) => f[name]![b.handle]!);
      }),
      memberNames = ['member', 'rest0', 'rest1', 'rest2'],
      cellSaved = keep.map((b) => {
        const r = b.cellRange;
        if (r.count === 0 && r.memberCount === 0) return null;
        const f = this.cellColumns();
        return {
          tets: tetNames.map((name) => {
            const part = f[name]!.slice(r.first, r.first + r.count);
            if (/^nb\d$/.test(name)) return part.map((v) => (v === NO_NEIGHBOUR ? v : v - r.first));
            return /^p\d$/.test(name) ? part.map((v) => v - b.firstParticle) : part;
          }),
          cstart: f.cstart!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount).map((v) => v - r.memberFirst),
          ccount: f.ccount!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount),
          comega: f.comega!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount),
          cproxy: f.cproxy!.slice(r.clusterFirst, r.clusterFirst + r.clusterCount),
          members: memberNames.map((name) => {
            const part = f[name]!.slice(r.memberFirst, r.memberFirst + r.memberCount);
            return name === 'member' ? part.map((v) => v - b.firstParticle) : part;
          }),
        };
      });
    let particles = 0,
      edges = 0;
    for (const b of keep) {
      particles += b.particles;
      edges += b.edgeTotal;
    }
    this.exports.soft_reserve(particles, edges, keep.length, 0);
    this.view = null;
    this.cellView = null;
    const d = this.columns();
    let pi = 0,
      ei = 0;
    keep.forEach((b, handle) => {
      const s = saved[handle]!;
      cols.forEach((name, k) => d[name]!.set(s.p[k]!, pi));
      for (let i = 0; i < b.particles; i++) d.pbody[pi + i] = handle;
      ecols.forEach((name, k) => d[name]!.set(s.e[k]!, ei));
      for (let e = 0; e < b.edgeTotal; e++) {
        d.ea[ei + e] = s.ea[e]! + pi;
        d.eb[ei + e] = s.eb[e]! + pi;
      }
      bcols.forEach((name, k) => {
        d[name]![handle] = s.b[k]!;
      });
      d.b_first[handle] = pi;
      d.b_count[handle] = b.particles;
      d.gravity_scale[handle] = s.gravity;
      d.linear_damping[handle] = s.damping;
      d.b_ease[handle] = s.ease;
      b.handle = handle;
      b.firstParticle = pi;
      b.firstEdge = ei;
      pi += b.particles;
      ei += b.edgeTotal;
    });
    // Cells, clusters and members follow in the same order, with their particles and members renumbered.
    let tets = 0,
      clusters = 0,
      members = 0;
    for (const b of keep) {
      tets += b.cellRange.count;
      clusters += b.cellRange.clusterCount;
      members += b.cellRange.memberCount;
    }
    this.exports.soft_fem_reserve(tets, clusters, members);
    this.exports.soft_fem_trim(tets, clusters, members);
    this.exports.soft_fem_reserve_elements(edges, keep.length);
    this.exports.soft_fem_reserve_particles(particles);
    this.cellCapacity = [tets, clusters, members, edges, keep.length];
    this.view = null;
    this.cellView = null;
    this.cellTotal = this.clusterTotal = this.memberTotal = 0;
    keep.forEach((b, k) => {
      const saved = cellSaved[k],
        r = b.cellRange,
        next: CellRange = {
          first: this.cellTotal,
          count: r.count,
          clusterFirst: this.clusterTotal,
          clusterCount: r.clusterCount,
          memberFirst: this.memberTotal,
          memberCount: r.memberCount,
        };
      const fem = this.cellColumns();
      edgeNames.forEach((name, n) => fem[name]!.set(edgeSaved[k]![n]!, b.firstEdge));
      bodyNames.forEach((name, n) => {
        fem[name]![k] = bodySaved[k]![n]!;
      });
      if (saved) {
        const f = fem;
        tetNames.forEach((name, n) => {
          const part = saved.tets[n]!;
          if (name === 'cbody') f[name]!.fill(k, next.first, next.first + next.count);
          else if (/^nb\d$/.test(name))
            f[name]!.set(
              part.map((v) => (v === NO_NEIGHBOUR ? v : v + next.first)),
              next.first,
            );
          else f[name]!.set(/^p\d$/.test(name) ? part.map((v) => v + b.firstParticle) : part, next.first);
        });
        f.cstart!.set(
          saved.cstart.map((v) => v + next.memberFirst),
          next.clusterFirst,
        );
        f.ccount!.set(saved.ccount, next.clusterFirst);
        f.comega!.set(saved.comega, next.clusterFirst);
        f.cproxy!.set(saved.cproxy, next.clusterFirst);
        memberNames.forEach((name, n) => {
          const part = saved.members[n]!;
          f[name]!.set(name === 'member' ? part.map((v) => v + b.firstParticle) : part, next.memberFirst);
        });
      }
      b.cellRange = next;
      this.writeFiber(next, fiberSaved[k]!);
      const rubberBatch = rubberSaved?.[k];
      if (rubberBatch)
        for (let t = 0; t < next.count; t++)
          this.exports.soft_fem_rubber(
            next.first + t,
            rubberBatch[3 * t]!,
            rubberBatch[3 * t + 1]!,
            rubberBatch[3 * t + 2]!,
          );
      this.writeOrthotropy(next, orthotropySaved[k]!);
      this.cellTotal += r.count;
      const pronyBatch = pronySaved?.[k];
      if (pronyBatch) this.pronyWords()!.set(pronyBatch, 8 * PRONY_EXTRA * next.first);
      const damage = fractureSaved[k];
      if (damage) this.restoreOrthotropicFailure(next.first, damage, 0, r.count);
      else this.writeOrthotropicStrength(next, null);
      const band = bandSaved[k];
      if (band) this.restoreCrackBand(next.first, band, 0, r.count);
      else this.writeCrackBand(next, null);
      this.clusterTotal += r.clusterCount;
      this.memberTotal += r.memberCount;
    });
    this.particleCount = particles;
    this.edgeCount = edges;
    body.removed = true;
    for (const info of body.clusterInfo) {
      if (info.proxy?.valid) this.physics.removeBody(info.proxy);
      info.proxy = null;
    }
    this.attachments = this.attachments.filter((a) => a.soft !== body);
    this.tensileFractures.delete(body);
    for (const mesh of this.bound.filter((m) => m.soft === body)) mesh.host.remove();
    this.bound = this.bound.filter((m) => m.soft !== body);
    body.surface?.remove();
    body.surface = null;
    this.bodies.splice(at, 1);
    this.syncCloth();
    this.syncVolume();
  }

  /** @internal Steps with the world: forces first, then the kernel's pieces with the rigid world's contacts between them. */
  beforeStep(dt: number): void {
    // A world's SoftSolver steps these bodies in its own step (stepOnce), in the order the world gives it.
    if (this.driven) return;
    this.stepOnce(dt);
  }

  /**
   * @internal After the rigid step: the force and torque the bodies were pushed with come off again (the rigid world keeps a
   * force until it is taken back; the impulse part of a push lands once), as a world's `RigidSolver` lets go of `bodyForces`.
   */
  afterStep(_dt: number): void {
    for (const [body, [force, torque]] of this.pushes) {
      if (!body.valid) continue;
      body.addForce([-force[0], -force[1], -force[2]], undefined, false);
      body.addTorque([-torque[0], -torque[1], -torque[2]], false);
    }
    this.pushes.clear();
  }

  /**
   * Holds `body` with `force` and `torque` for the coming rigid step, and returns what its f32 force and torque columns took
   * (the difference of two f32 values is exact): `afterStep` takes off exactly that, so the body keeps its own force to the
   * bit, where taking off the force itself would leave its rounding behind a little more every step.
   */
  private held(body: PhysicsBody, force: Vec3, torque: Vec3): [Vec3, Vec3] {
    const c = this.physics.kernel.columns,
      row = body.row,
      before = [c.forceX[row]!, c.forceY[row]!, c.forceZ[row]!, c.torqueX[row]!, c.torqueY[row]!, c.torqueZ[row]!];
    body.addForce(force);
    body.addTorque(torque);
    return [
      [c.forceX[row]! - before[0]!, c.forceY[row]! - before[1]!, c.forceZ[row]! - before[2]!],
      [c.torqueX[row]! - before[3]!, c.torqueY[row]! - before[4]!, c.torqueZ[row]! - before[5]!],
    ];
  }

  /** @internal Hands the step to a framework `SoftSolver`: from now on only `stepOnce` steps the bodies. */
  drive(): Physics {
    this.driven = true;
    return this.physics;
  }

  /** @internal The kernel's memory, which the columns lie in (a `SoftSolver`'s state regions, transitional). */
  get kernelMemory(): WebAssembly.Memory {
    return this.exports.memory;
  }

  /**
   * @internal Every column of the kernel, particle, edge, body, contact and cell alike, as [name, view]: the state a world
   * snapshots and hashes for a `SoftSolver`. Empty columns hold nothing, and the face contacts (`fc_*`) and the table of the
   * rigid bodies the contacts meet are built afresh at the start of every step, as many rows as the step finds, so none of
   * them is state.
   */
  stateColumns(): [string, Float32Array | Uint32Array][] {
    const out: [string, Float32Array | Uint32Array][] = [];
    for (const [name, view] of Object.entries(this.columns()))
      if (view.byteLength > 0 && !name.startsWith('fc_') && !COLLIDER_COLUMN.test(name))
        out.push([name, view as Float32Array | Uint32Array]);
    const cell = this.cellColumns();
    // The relaxing arm's columns are state only where a body has one, so a world without keeps the layout it had.
    const relaxing = this.bodies.some(
      (b) => b.cellRange.count > 0 && (b.cellMaterial.relaxation || b.cellMaterials?.some((m) => m.relaxation)),
    );
    for (const [name, view] of Object.entries(cell))
      if (name !== 'load' && view.byteLength > 0 && (relaxing || !/^rx\d+$/.test(name)))
        out.push([`cell.${name}`, view as Float32Array | Uint32Array]);
    if (
      cell.load &&
      this.bodies.some(
        ({ cellRange, cellMaterial }) =>
          cellRange.count > 0 && cellMaterial.tearStrain > 0 && cellMaterial.tearSmoothing > 0,
      )
    )
      out.push(['cell.load', cell.load.subarray(0, this.cellTotal)]);
    const fiber = this.fiberWords();
    if (fiber && this.bodies.some(({ cellRange }) => cellRange.count > 0 && fiber[4 * cellRange.first + 3]! > 0))
      out.push(['cell.fiber', fiber]);
    const rubber = this.rubberState();
    if (rubber?.some((value, i) => i % 3 === 0 && value > 0)) out.push(['cell.rubber', rubber]);
    const prony = this.pronyWords();
    if (prony && this.bodies.some((b) => b.cellRange.count > 0 && hasPronySeries(b))) out.push(['cell.prony', prony]);
    const orthotropy = this.orthotropyWords();
    if (
      orthotropy &&
      this.bodies.some(
        ({ cellRange }) => cellRange.count > 0 && orthotropy[ORTHOTROPY_WORDS * cellRange.first + 9]! > 0,
      )
    )
      out.push(['cell.orthotropy', orthotropy]);
    const fracture = this.orthotropicFailureWords();
    if (
      fracture &&
      this.bodies.some(({ cellRange }) => cellRange.count > 0 && fracture[cellRange.first * FAILURE_WORDS]! > 0)
    )
      out.push(['cell.orthotropicFailure', fracture]);
    const band = this.crackBandWords();
    if (band && this.bodies.some(({ cellRange }) => cellRange.count > 0 && band[cellRange.first * BAND_WORDS]! > 0))
      out.push(['cell.crackBand', band]);
    return out;
  }

  /**
   * @internal One soft step of `dt` seconds, before the rigid world's step of the same length. With `ports` (a world's
   * `SoftSolver`), the pushes on the rigid bodies are written there, six words a kernel body row (the `bodyImpulses` and
   * `bodyForces` fields: linear then angular), for the world to hand to its `RigidSolver`, which holds the forces for its next
   * step only; without, they go through the body API, the forces taken off again at the start of the next soft step.
   */
  stepOnce(dt: number, ports?: { readonly impulses: Float64Array; readonly forces: Float64Array }): void {
    this.steps++;
    if (this.particleCount === 0) return;
    // Where every particle starts the step, for drawing between steps.
    for (const body of this.bodies) body.remember();
    if (this.water) {
      if (this.waterAccel.length < 3 * this.particleCount) this.waterAccel = new Float64Array(3 * this.particleCount);
      this.waterAccel.fill(0);
    }
    this.runCues(dt);
    this.clock += dt;
    this.applyForces(this.columns(), dt);
    this.airPressure(dt);
    this.vent(dt);
    const h = dt / this.substeps,
      g = this.physics.gravity,
      rows = new Map<number, number>(),
      bodies: PhysicsBody[] = [];
    this.reserve(this.particleCount, this.edgeCount, this.bodies.length, 0);
    this.view = null;
    this.exports.soft_fem_damping(this.cellDamping);
    this.exports.soft_fem_implicit_settings(this.femLinearTolerance, this.femMaxLinearIterations, this.femMaxDenseDofs);
    this.findPlanes(dt, rows, bodies);
    this.takeFromProxies();
    if (this.tethersDirty) this.writeTethers();
    if (this.bendsDirty) this.writeBends();
    this.writeSkins(dt);
    this.exports.soft_fem_step_begin();
    this.exports.soft_begin(dt);
    // The passes of the body that asks for the most are the world's (the passes of a coupled island are the largest asked).
    let extra = 0;
    for (const b of this.bodies) extra = Math.max(extra, b.additionalIterations);
    for (let piece = 0; piece < this.substeps; piece++) {
      if (this.water) {
        const w = this.columns(),
          a = this.waterAccel;
        for (let row = 0; row < this.particleCount; row++) {
          if (w.w[row] === 0) continue;
          w.vx[row] = w.vx[row]! + a[3 * row]! * h;
          w.vy[row] = w.vy[row]! + a[3 * row + 1]! * h;
          w.vz[row] = w.vz[row]! + a[3 * row + 2]! * h;
        }
      }
      if (this.pool) this.preThreaded(this.pool, h, this.iterations + extra, g);
      else this.exports.soft_pre(h, this.iterations + extra, g[0], g[1], g[2]);
      // A body touched by many particles settles over a few passes, each meeting the body where the last left it.
      for (let pass = 0; pass < 4; pass++) this.exports.soft_apply(h, h * (piece + 1));
      this.exports.soft_post(h);
    }
    this.exports.soft_finish();
    this.giveToProxies(dt);
    const c = this.columns();
    // The rigid step moves each body the soft bodies pushed: it gets an impulse at its start and a steady force over it, chosen so
    // the rigid world's own substeps carry a free body to the velocity and the place the soft step took it to. A push that
    // stopped a body at the first touch lands at once (as a force spread over the step, it would let the body sink on through
    // the step and be thrown back out the next), and a push that holds a body up is a force, which neither lifts nor drops it.
    // The spin lands whole at the start: the change of angular velocity the soft step gave the body, which it worked out with the
    // body's inertia turning as the body turned. A body at rest takes no turn from what holds it (gravity has no moment about its
    // centre of mass), so nothing creeps. It is handed over as the angular impulse that gives that change through the inertia
    // the body has where the rigid step starts, the pose this step began from (`spinImpulse`), which is the inertia the rigid
    // step turns it with: the moment the soft step's own turning inertia ended at would give a body of very uneven inertia (a
    // thin rod, whose inertia about its own axis is tiny) a spin the soft step never gave.
    // A cluster's proxy is put where its cluster is by giveToProxies; it takes its push as a force and a torque over the step and no
    // motion of its own.
    const hostShare = (this.physics.substeps + 1) / (2 * this.physics.substeps),
      softShare = (this.substeps + 1) / (2 * this.substeps),
      proxies = new Set<PhysicsBody>();
    for (const b of this.bodies) for (const info of b.clusterInfo) if (info.proxy) proxies.add(info.proxy);
    bodies.forEach((body, row) => {
      // A body of a higher dominance group than the soft body's is not pushed by it.
      if (body.type !== 'dynamic' || body.dominance > (this.rowGroups[row] ?? 0)) return;
      const j: Vec3 = [c.jx[row]!, c.jy[row]!, c.jz[row]!],
        k: Vec3 = [c.kx[row]!, c.ky[row]!, c.kz[row]!];
      if (j[0] === 0 && j[1] === 0 && j[2] === 0 && k[0] === 0 && k[1] === 0 && k[2] === 0) return;
      const at = body.row * 6;
      if (ports && at + 6 > ports.impulses.length)
        throw new MargoError(
          'state',
          `A soft body pushed body row ${body.row}, past the ${ports.impulses.length / 6} rows its SoftSolver holds; make the solver with a larger capacity.`,
        );
      if (proxies.has(body)) {
        const force: Vec3 = [j[0] / dt, j[1] / dt, j[2] / dt],
          torque: Vec3 = [k[0] / dt, k[1] / dt, k[2] / dt];
        if (ports) {
          for (let a = 0; a < 3; a++) {
            ports.forces[at + a]! += force[a]!;
            ports.forces[at + 3 + a]! += torque[a]!;
          }
          return;
        }
        const taken = this.held(body, force, torque);
        const had = this.pushes.get(body);
        this.pushes.set(
          body,
          had
            ? [
                [had[0][0] + taken[0][0], had[0][1] + taken[0][1], had[0][2] + taken[0][2]],
                [had[1][0] + taken[1][0], had[1][1] + taken[1][1], had[1][2] + taken[1][2]],
              ]
            : taken,
        );
        return;
      }
      const impulse = startOfStep(body, c, row, j, dt, g, hostShare, softShare),
        force: Vec3 = [(j[0] - impulse[0]) / dt, (j[1] - impulse[1]) / dt, (j[2] - impulse[2]) / dt],
        // The spin change the soft step gave, as the angular impulse that gives it: the rigid step turns an angular impulse
        // into a spin at its start, with the inertia the body has there, which is the pose this step began from.
        turn = spinImpulse(body, [c.avx[row]! - c.a0x[row]!, c.avy[row]! - c.a0y[row]!, c.avz[row]! - c.a0z[row]!]);
      if (ports) {
        for (let a = 0; a < 3; a++) {
          ports.impulses[at + a]! += impulse[a]!;
          ports.impulses[at + 3 + a]! += turn[a]!;
          ports.forces[at + a]! += force[a]!;
        }
        return;
      }
      body.applyImpulse(impulse);
      body.applyTorqueImpulse(turn);
      const [taken] = this.held(body, force, [0, 0, 0]);
      const had = this.pushes.get(body);
      this.pushes.set(
        body,
        had ? [[had[0][0] + taken[0], had[0][1] + taken[1], had[0][2] + taken[2]], had[1]] : [taken, [0, 0, 0]],
      );
    });
    const cellsTorn = this.exports.soft_fem_torn();
    if (this.exports.soft_torn() > 0 || cellsTorn !== this.cellsTornSeen || this.cellTornByHand) {
      this.cellsTornSeen = cellsTorn;
      this.cellTornByHand = false;
      this.report(c);
    }
    if (this.tensileFractures.size > 0) this.openTensileFractures();
    this.burstMembranes();
    this.tearFaces();
    const live = this.columns();
    for (const body of this.bodies) if (body.surface) this.moveSurface(body, live);
    for (const mesh of this.bound) this.moveBound(mesh, live);
    this.updateSleep(dt, live);
  }

  /**
   * Works out every body's long range attachments and hands them to the kernel: from all the body's pinned and kinematic
   * particles at once, Dijkstra's shortest paths over its whole edges (each its rest length) give every free particle its
   * nearest anchor and its distance through the cloth, and the tie's length is that times the body's stretch. A particle no
   * path reaches (a piece torn off) is tied to nothing.
   */
  /**
   * Hands the kernel each skinned particle's point, its speed over the step, its normal and its limits; a particle held at 0
   * rides its point as a pinned particle with a target. The points are where the skin was at the end of the last step.
   */
  private writeSkins(dt: number): void {
    let count = 0;
    for (const body of this.bodies) {
      const max = body.skinMax;
      if (!max) continue;
      const back = body.skinBack;
      for (let i = 0; i < body.particles; i++)
        if (
          max[i]! > 0 &&
          (max[i]! < Number.POSITIVE_INFINITY || (back !== null && back[i]! < Number.POSITIVE_INFINITY))
        )
          count++;
    }
    if (count > this.capacity[8]!) {
      this.capacity[8] = count;
      this.view = null;
    }
    this.exports.soft_skin_reserve(count);
    if (count === 0 && !this.bodies.some((b) => b.skinMax)) return;
    this.view = null;
    const c = this.columns();
    let s = 0;
    for (const body of this.bodies) {
      const max = body.skinMax;
      if (!max) continue;
      const back = body.skinBack,
        from = body.skinFrom,
        to = body.skinTo,
        normal = body.skinNormal;
      for (let i = 0; i < body.particles; i++) {
        const row = body.firstParticle + i;
        if (max[i] === 0) {
          if (c.w[row] === 0 && body.skinPins[i]) {
            c.tx[row] = to[3 * i]!;
            c.ty[row] = to[3 * i + 1]!;
            c.tz[row] = to[3 * i + 2]!;
            c.pflags[row] = c.pflags[row]! | TARGETED;
          }
          continue;
        }
        const backstop = back === null ? Number.POSITIVE_INFINITY : back[i]!;
        if (!(max[i]! < Number.POSITIVE_INFINITY) && !(backstop < Number.POSITIVE_INFINITY)) continue;
        c.sk_p[s] = row;
        c.sk_x[s] = from[3 * i]!;
        c.sk_y[s] = from[3 * i + 1]!;
        c.sk_z[s] = from[3 * i + 2]!;
        c.sk_vx[s] = (to[3 * i]! - from[3 * i]!) / dt;
        c.sk_vy[s] = (to[3 * i + 1]! - from[3 * i + 1]!) / dt;
        c.sk_vz[s] = (to[3 * i + 2]! - from[3 * i + 2]!) / dt;
        c.sk_nx[s] = normal[3 * i]!;
        c.sk_ny[s] = normal[3 * i + 1]!;
        c.sk_nz[s] = normal[3 * i + 2]!;
        c.sk_max[s] = max[i]!;
        const facing = normal[3 * i] !== 0 || normal[3 * i + 1] !== 0 || normal[3 * i + 2] !== 0;
        c.sk_back[s] = facing && backstop < Number.POSITIVE_INFINITY ? backstop : -1;
        s++;
      }
      from.set(to);
    }
  }

  /**
   * The bending elements of every body of measured bending (bend.rs): one a triangle whose sides are whole, with the rest
   * lengths of its sides and of the far corner across each side that another whole triangle shares, the side along the warp
   * (a woven grid's warp thread), and the rigidity along and across the warp.
   */
  private writeBends(): void {
    this.bendsDirty = false;
    const c = this.columns(),
      elements: number[] = [];
    for (const body of this.bodies) {
      const bending = body.material.bending;
      if (!bending || body.triangleList.length === 0) continue;
      const along = fabricBendingRigidity(bending.warp),
        across = fabricBendingRigidity(bending.weft),
        first = body.firstParticle,
        n = body.particles,
        edges = new Map<number, number>(),
        key = (a: number, b: number): number => Math.min(a, b) * n + Math.max(a, b);
      // The whole structural edges, by their ends.
      for (let e = 0; e < body.structural; e++) {
        const row = body.firstEdge + e;
        if ((c.eflags[row]! & TORN) !== 0) continue;
        edges.set(key(c.ea[row]! - first, c.eb[row]! - first), e);
      }
      const list = body.triangleList,
        rest = (a: number, b: number): number => {
          const e = edges.get(key(a, b));
          return e === undefined ? -1 : c.rest[body.firstEdge + e]!;
        },
        // Each edge's triangles' far corners.
        across_ = new Map<number, number[]>();
      for (let t = 0; t < list.length; t += 3)
        for (let k = 0; k < 3; k++) {
          const a = list[t + k]!,
            b = list[t + ((k + 1) % 3)]!,
            far = list[t + ((k + 2) % 3)]!,
            seen = across_.get(key(a, b));
          if (seen) seen.push(far);
          else across_.set(key(a, b), [far]);
        }
      const flag = body.solverKind === 'vertex-block' && body.cellRange.count === 0 ? BEND_BLOCK : 0;
      for (let t = 0; t < list.length; t += 3) {
        const corner = [list[t]!, list[t + 1]!, list[t + 2]!],
          sides = [0, 1, 2].map((k) => rest(corner[k]!, corner[(k + 1) % 3]!));
        // A triangle with a torn side (or a side the body was not made with) bends nothing.
        if (sides.some((l) => !(l > 0))) continue;
        const far = [NO_BEND, NO_BEND, NO_BEND],
          spokes = [0, 0, 0, 0, 0, 0];
        let warp = 3;
        for (let k = 0; k < 3; k++) {
          const a = corner[k]!,
            b = corner[(k + 1) % 3]!,
            e = edges.get(key(a, b))!;
          if (warp === 3 && body.edgeKinds[e] === THREAD_WARP) warp = k;
          const sharing = across_.get(key(a, b))!;
          if (sharing.length !== 2) continue;
          const other = sharing[0] === corner[(k + 2) % 3] ? sharing[1]! : sharing[0]!,
            ra = rest(a, other),
            rb = rest(b, other);
          if (!(ra > 0 && rb > 0)) continue;
          far[k] = first + other;
          spokes[2 * k] = ra;
          spokes[2 * k + 1] = rb;
        }
        // A body of triangles that is not a woven grid bends alike every way: the mean of the two rigidities.
        const isotropic = body.edgeKinds.length === 0;
        elements.push(
          first + corner[0]!,
          first + corner[1]!,
          first + corner[2]!,
          ...far,
          ...sides,
          ...spokes,
          warp,
          isotropic ? (along + across) / 2 : along,
          isotropic ? (along + across) / 2 : across,
          flag,
        );
      }
    }
    const stride = 19,
      count = elements.length / stride;
    this.exports.soft_bend_reserve(count);
    this.view = null;
    for (let s = 0; s < count; s++) {
      const o = stride * s;
      this.exports.soft_bend_set(s, ...(elements.slice(o, o + stride) as BendWords));
    }
  }

  /** The bending energy of every body's measured bending now, J (0 with none; see {@link SoftBodyMaterial.bending}). */
  bendingEnergy(): number {
    if (this.bendsDirty) this.writeBends();
    return this.exports.soft_bend_energy();
  }

  private writeTethers(): void {
    this.tethersDirty = false;
    let c = this.columns();
    const ties: number[] = [];
    for (const body of this.bodies) {
      body.tetherCount = 0;
      const stretch = body.tetherStretch;
      if (stretch === null) continue;
      const n = body.particles,
        first = body.firstParticle,
        start = ties.length,
        distance = new Float64Array(n).fill(Infinity),
        anchor = new Int32Array(n).fill(-1),
        next: number[][] = Array.from({ length: n }, () => []);
      // Along the structural (and shear) edges only: a bend edge spans two of them and would carry a tie across a tear.
      for (let e = 0; e < body.structural; e++) {
        const edge = body.firstEdge + e;
        if ((c.eflags[edge]! & TORN) !== 0) continue;
        const a = c.ea[edge]! - first,
          b = c.eb[edge]! - first,
          rest = c.rest[edge]!;
        if (a < 0 || b < 0 || a >= n || b >= n || !(rest > 0)) continue;
        next[a]!.push(b, rest);
        next[b]!.push(a, rest);
      }
      const heap = new MinHeap();
      for (let i = 0; i < n; i++)
        if (c.w[first + i] === 0) {
          distance[i] = 0;
          anchor[i] = i;
          heap.push(0, i);
        }
      while (heap.size > 0) {
        const [d, i] = heap.pop();
        if (d > distance[i]!) continue;
        const around = next[i]!;
        for (let k = 0; k < around.length; k += 2) {
          const j = around[k]!,
            far = d + around[k + 1]!;
          if (far < distance[j]!) {
            distance[j] = far;
            anchor[j] = anchor[i]!;
            heap.push(far, j);
          }
        }
      }
      for (let i = 0; i < n; i++)
        if (anchor[i]! >= 0 && anchor[i] !== i) ties.push(first + i, first + anchor[i]!, distance[i]! * stretch);
      body.tetherCount = (ties.length - start) / 3;
    }
    const count = ties.length / 3;
    this.exports.soft_tether_reserve(count);
    this.capacity[7] = Math.max(this.capacity[7]!, count);
    this.view = null;
    c = this.columns();
    for (let t = 0; t < count; t++) {
      c.tt_p[t] = ties[3 * t]!;
      c.tt_a[t] = ties[3 * t + 1]!;
      c.tt_len[t] = ties[3 * t + 2]!;
    }
  }

  /**
   * Asks the rigid world once for the step what each free particle will meet: up to four planes each, from the rigid world's
   * swept contact query (every shape, a moving collider swept along its own motion, a deformable mesh's vertex speeds), and
   * hands them to the kernel, which keeps the particle outside every one at each piece of the step. Then the same for each
   * triangle of a body (the face query): a body smaller than the spacing of the particles, or a thin one lying between them,
   * meets the triangle under it, which the kernel holds a thickness (the particles' radius) out of it.
   */
  private findPlanes(dt: number, rows: Map<number, number>, bodies: PhysicsBody[]): void {
    let c = this.columns();
    c.kc.fill(0);
    const g = this.physics.gravity;
    interface Found {
      row: number;
      slot: number;
      collider: number;
      body: number;
      soft: SoftBody;
      normal: Vec3;
      point: Vec3;
      velocity: Vec3;
      curvature: number;
      friction?: number;
    }
    const found: Found[] = [];
    for (const soft of this.bodies) {
      const free: number[] = [];
      for (let i = 0; i < soft.particles; i++) if (c.w[soft.firstParticle + i]! > 0) free.push(soft.firstParticle + i);
      if (free.length === 0) continue;
      const scale = c.gravity_scale[soft.handle]!,
        from = new Float32Array(free.length * 3),
        to = new Float32Array(free.length * 3),
        radius = new Float32Array(free.length),
        margin = new Float32Array(free.length);
      free.forEach((row, k) => {
        const v = [c.vx[row]! + g[0] * scale * dt, c.vy[row]! + g[1] * scale * dt, c.vz[row]! + g[2] * scale * dt];
        from[k * 3] = c.x[row]!;
        from[k * 3 + 1] = c.y[row]!;
        from[k * 3 + 2] = c.z[row]!;
        to[k * 3] = c.x[row]! + v[0]! * dt;
        to[k * 3 + 1] = c.y[row]! + v[1]! * dt;
        to[k * 3 + 2] = c.z[row]! + v[2]! * dt;
        radius[k] = c.radius[row]!;
        // A particle may end the step elsewhere than this guess (other forces, the edges), so planes within twice its move are kept.
        margin[k] = Math.max(0.03, 2 * Math.hypot(v[0]! * dt, v[1]! * dt, v[2]! * dt) + c.radius[row]!);
      });
      // Sensors are left out (query flag 8), and so is the body's own surface collider.
      const hit = this.physics.softContacts({ from, to, radius, margin }, 4, {
        dt,
        flags: 8,
        groups: soft.collisionGroups,
        exclude: soft.surface ?? undefined,
      });
      for (let k = 0; k < free.length; k++)
        for (let slot = 0; slot < 4; slot++) {
          const at = k * 4 + slot;
          if (hit.collider[at] === 0xffffffff) continue;
          // The body's own deformable meshes are not obstacles to it.
          if (this.bound.some((m) => m.soft === soft && m.host.row === hit.body[at])) continue;
          if (
            soft.asleep &&
            Math.hypot(hit.velocity[at * 3]!, hit.velocity[at * 3 + 1]!, hit.velocity[at * 3 + 2]!) > 0.05
          )
            soft.wake();
          found.push({
            row: free[k]!,
            slot,
            collider: hit.collider[at]!,
            body: hit.body[at]!,
            soft,
            normal: [hit.normal[at * 3]!, hit.normal[at * 3 + 1]!, hit.normal[at * 3 + 2]!],
            point: [hit.point[at * 3]!, hit.point[at * 3 + 1]!, hit.point[at * 3 + 2]!],
            velocity: [hit.velocity[at * 3]!, hit.velocity[at * 3 + 1]!, hit.velocity[at * 3 + 2]!],
            curvature: hit.curvature[at]!,
          });
        }
    }
    // The faces: each triangle where its corners are and where they end the step (a pinned corner stays, or goes to its target),
    // as thick as its corners' radius, so the corner balls and the faces make one surface.
    interface FoundFace {
      corners: [number, number, number];
      weights: [number, number, number];
      collider: number;
      body: number;
      soft: SoftBody;
      normal: Vec3;
      point: Vec3;
      velocity: Vec3;
      thickness: number;
      curvature: number;
      friction?: number;
    }
    const faces: FoundFace[] = [];
    // The particle contacts by particle row, to leave out a face contact its corners' contacts already hold: three corners
    // held a radius above one flat face of a collider hold every point of the triangle between them (the face's point is a
    // convex combination of the corners, and the distance to a plane is affine), so its row would only repeat theirs. On a
    // ball resting on the ground nearly every lower triangle has such a contact, and the repeated rows made the exact contact
    // and friction solves grow with their square (KB-SOFT-FACEROWS1). Only a fixed collider's face is left out: against a body
    // that moves, the face row is where the body takes its push back and its friction, and leaving it to the corners let a
    // light box falling on a heavy cloth through (soft.test.js "a contact is stable at a mass ratio of a thousand"). A
    // curved surface, a contact hook, a pinned corner or a corner of another radius keeps its face contact too.
    const byRow = new Map<number, Found[]>();
    for (const f of found) {
      const list = byRow.get(f.row);
      if (list) list.push(f);
      else byRow.set(f.row, [f]);
    }
    const kept = new Map<number, boolean>(),
      keepsFace = (collider: number): boolean => {
        let on = kept.get(collider);
        if (on === undefined) {
          const shape = this.physics.colliderOf(collider);
          on =
            (!!this.contactHook && !!shape?.activeHooks().modifyContacts) ||
            this.physics.bodyOfCollider(collider)?.type !== 'fixed';
          kept.set(collider, on);
        }
        return on;
      },
      heldByCorners = (
        rows: readonly number[],
        collider: number,
        normal: Vec3,
        point: Vec3,
        curvature: number,
        thickness: number,
      ): boolean => {
        // The kernel marks a flat face -1 (`contact_feature`); 0 is a sharp edge or corner, above 0 a curved surface.
        if (!(curvature < 0) || keepsFace(collider)) return false;
        for (const row of rows) {
          if (!(c.w[row]! > 0) || c.radius[row]! < thickness) return false;
          const held = byRow
            .get(row)
            ?.some(
              (f) =>
                f.collider === collider &&
                f.curvature < 0 &&
                f.normal[0] * normal[0] + f.normal[1] * normal[1] + f.normal[2] * normal[2] >= 1 - 1e-6 &&
                Math.abs(
                  (f.point[0] - point[0]) * normal[0] +
                    (f.point[1] - point[1]) * normal[1] +
                    (f.point[2] - point[2]) * normal[2],
                ) <= 1e-6,
            );
          if (!held) return false;
        }
        return true;
      };
    for (const soft of this.bodies) {
      const list = soft.triangleList,
        count = list.length / 3;
      if (count === 0) continue;
      const scale = c.gravity_scale[soft.handle]!,
        from = new Float32Array(count * 9),
        to = new Float32Array(count * 9),
        thickness = new Float32Array(count),
        margin = new Float32Array(count),
        end = (row: number): Vec3 => {
          if (c.w[row]! > 0)
            return [
              c.x[row]! + (c.vx[row]! + g[0] * scale * dt) * dt,
              c.y[row]! + (c.vy[row]! + g[1] * scale * dt) * dt,
              c.z[row]! + (c.vz[row]! + g[2] * scale * dt) * dt,
            ];
          if (c.pflags[row]! & TARGETED) return [c.tx[row]!, c.ty[row]!, c.tz[row]!];
          return [c.x[row]!, c.y[row]!, c.z[row]!];
        };
      for (let t = 0; t < count; t++) {
        let move = 0,
          thick = 0;
        for (let k = 0; k < 3; k++) {
          const row = soft.firstParticle + list[t * 3 + k]!,
            e = end(row);
          from[t * 9 + k * 3] = c.x[row]!;
          from[t * 9 + k * 3 + 1] = c.y[row]!;
          from[t * 9 + k * 3 + 2] = c.z[row]!;
          to[t * 9 + k * 3] = e[0];
          to[t * 9 + k * 3 + 1] = e[1];
          to[t * 9 + k * 3 + 2] = e[2];
          move = Math.max(move, Math.hypot(e[0] - c.x[row]!, e[1] - c.y[row]!, e[2] - c.z[row]!));
          thick = Math.max(thick, c.radius[row]!);
        }
        thickness[t] = thick;
        // The triangle may end the step elsewhere than this guess, so contacts within twice its move past the thickness are kept.
        margin[t] = Math.max(0.01, 2 * move);
      }
      const hit = this.physics.softFaceContacts({ from, to, thickness, margin }, 4, {
        dt,
        flags: 8,
        groups: soft.collisionGroups,
        exclude: soft.surface ?? undefined,
      });
      for (let t = 0; t < count; t++)
        for (let slot = 0; slot < 4; slot++) {
          const at = t * 4 + slot;
          if (hit.collider[at] === 0xffffffff) continue;
          if (this.bound.some((m) => m.soft === soft && m.host.row === hit.body[at])) continue;
          if (
            soft.asleep &&
            Math.hypot(hit.velocity[at * 3]!, hit.velocity[at * 3 + 1]!, hit.velocity[at * 3 + 2]!) > 0.05
          )
            soft.wake();
          if (
            heldByCorners(
              [0, 1, 2].map((k) => soft.firstParticle + list[t * 3 + k]!),
              hit.collider[at]!,
              [hit.normal[at * 3]!, hit.normal[at * 3 + 1]!, hit.normal[at * 3 + 2]!],
              [hit.point[at * 3]!, hit.point[at * 3 + 1]!, hit.point[at * 3 + 2]!],
              hit.curvature[at]!,
              thickness[t]!,
            )
          )
            continue;
          faces.push({
            corners: [list[t * 3]!, list[t * 3 + 1]!, list[t * 3 + 2]!],
            weights: [hit.weights[at * 3]!, hit.weights[at * 3 + 1]!, hit.weights[at * 3 + 2]!],
            collider: hit.collider[at]!,
            body: hit.body[at]!,
            soft,
            normal: [hit.normal[at * 3]!, hit.normal[at * 3 + 1]!, hit.normal[at * 3 + 2]!],
            point: [hit.point[at * 3]!, hit.point[at * 3 + 1]!, hit.point[at * 3 + 2]!],
            velocity: [hit.velocity[at * 3]!, hit.velocity[at * 3 + 1]!, hit.velocity[at * 3 + 2]!],
            thickness: thickness[t]!,
            curvature: hit.curvature[at]!,
          });
        }
    }
    // The bodies the planes and the attachments belong to get a row each, with what the kernel needs to share a contact with
    // them.
    if (this.contactHook) {
      const hook = this.contactHook,
        kept: typeof found = [];
      for (const f of found) {
        const collider = this.physics.colliderOf(f.collider);
        if (!collider || !collider.activeHooks().modifyContacts) {
          kept.push(f);
          continue;
        }
        const row = f.row,
          contact: SoftContact = {
            soft: f.soft,
            particle: row - f.soft.firstParticle,
            face: null,
            weights: null,
            collider,
            particleVelocity: [c.vx[row]!, c.vy[row]!, c.vz[row]!],
            normal: [...f.normal],
            point: [...f.point],
            velocity: [...f.velocity],
            friction: collider.friction(),
            enabled: true,
          };
        hook(contact);
        if (!contact.enabled) continue;
        const length = Math.hypot(...contact.normal);
        if (!(length > 0) || !Number.isFinite(length)) throw softError('A contact normal must have a length.');
        f.normal = [contact.normal[0] / length, contact.normal[1] / length, contact.normal[2] / length];
        f.point = [...contact.point];
        f.velocity = [...contact.velocity];
        f.friction = contact.friction;
        kept.push(f);
      }
      found.length = 0;
      found.push(...kept);
      const keptFaces: FoundFace[] = [];
      for (const f of faces) {
        const collider = this.physics.colliderOf(f.collider);
        if (!collider || !collider.activeHooks().modifyContacts) {
          keptFaces.push(f);
          continue;
        }
        const rows3 = f.corners.map((k) => f.soft.firstParticle + k),
          heaviest =
            f.weights[0] >= f.weights[1] && f.weights[0] >= f.weights[2] ? 0 : f.weights[1] >= f.weights[2] ? 1 : 2,
          contact: SoftContact = {
            soft: f.soft,
            particle: f.corners[heaviest],
            face: [...f.corners],
            weights: [...f.weights],
            collider,
            particleVelocity: [
              rows3.reduce((sum, row, k) => sum + f.weights[k]! * c.vx[row]!, 0),
              rows3.reduce((sum, row, k) => sum + f.weights[k]! * c.vy[row]!, 0),
              rows3.reduce((sum, row, k) => sum + f.weights[k]! * c.vz[row]!, 0),
            ],
            normal: [...f.normal],
            point: [...f.point],
            velocity: [...f.velocity],
            friction: collider.friction(),
            enabled: true,
          };
        hook(contact);
        if (!contact.enabled) continue;
        const length = Math.hypot(...contact.normal);
        if (!(length > 0) || !Number.isFinite(length)) throw softError('A contact normal must have a length.');
        f.normal = [contact.normal[0] / length, contact.normal[1] / length, contact.normal[2] / length];
        f.point = [...contact.point];
        f.velocity = [...contact.velocity];
        f.friction = contact.friction;
        keptFaces.push(f);
      }
      faces.length = 0;
      faces.push(...keptFaces);
    }
    // A row is one rigid body as one soft body's dominance group sees it, so two groups at one body have two rows.
    const key = (bodyRow: number, soft: SoftBody): number => bodyRow * 256 + ((soft.dominance + 128) & 255);
    this.rowGroups = [];
    const live = this.attachments.filter((a) => !a.soft.removed && a.body.valid);
    for (const a of live) {
      if (rows.has(key(a.body.row, a.soft))) continue;
      rows.set(key(a.body.row, a.soft), bodies.length);
      bodies.push(a.body);
      this.rowGroups.push(a.soft.dominance);
    }
    for (const f of [...found, ...faces]) {
      if (rows.has(key(f.body, f.soft))) continue;
      const owner = this.physics.bodyOfCollider(f.collider);
      if (!owner) continue;
      rows.set(key(f.body, f.soft), bodies.length);
      bodies.push(owner);
      this.rowGroups.push(f.soft.dominance);
    }
    this.exports.soft_face_reserve(faces.length);
    this.capacity[6] = Math.max(this.capacity[6]!, faces.length);
    this.exports.soft_attach_reserve(live.length);
    this.capacity[4] = Math.max(this.capacity[4]!, live.length);
    if (bodies.length) this.reserve(this.particleCount, this.edgeCount, this.bodies.length, bodies.length);
    this.view = null;
    c = this.columns();
    const motions = bodies.map((owner) => stepMotion(owner, dt));
    bodies.forEach((owner, row) => this.writeBody(c, row, owner, motions[row]!));
    live.forEach((a, k) => {
      const lever = rotate(a.body.rotation, [
        a.local[0] - a.body.centerOfMass[0],
        a.local[1] - a.body.centerOfMass[1],
        a.local[2] - a.body.centerOfMass[2],
      ]);
      c.at_p[k] = a.soft.firstParticle + a.index;
      c.at_row[k] = rows.get(key(a.body.row, a.soft))! + 1;
      c.at_rx[k] = lever[0];
      c.at_ry[k] = lever[1];
      c.at_rz[k] = lever[2];
    });
    for (const f of found) {
      const table = rows.get(key(f.body, f.soft));
      if (table === undefined) continue;
      const k = f.row * 4 + f.slot,
        v = movedVelocity(bodies[table]!, motions[table]!, f.point, f.velocity);
      c.kc[k] = table + 1;
      c.knx[k] = f.normal[0];
      c.kny[k] = f.normal[1];
      c.knz[k] = f.normal[2];
      c.kpx[k] = f.point[0];
      c.kpy[k] = f.point[1];
      c.kpz[k] = f.point[2];
      c.kvx[k] = v[0];
      c.kvy[k] = v[1];
      c.kvz[k] = v[2];
      c.kf[k] = f.friction ?? this.physics.colliderOf(f.collider)?.friction() ?? 0.5;
      c.kr[k] = f.curvature;
    }
    faces.forEach((f, k) => {
      const table = rows.get(key(f.body, f.soft));
      c.fc_row[k] = table === undefined ? 0 : table + 1;
      c.fc_a[k] = f.soft.firstParticle + f.corners[0];
      c.fc_b[k] = f.soft.firstParticle + f.corners[1];
      c.fc_c[k] = f.soft.firstParticle + f.corners[2];
      c.fc_wa[k] = f.weights[0];
      c.fc_wb[k] = f.weights[1];
      c.fc_wc[k] = f.weights[2];
      c.fc_nx[k] = f.normal[0];
      c.fc_ny[k] = f.normal[1];
      c.fc_nz[k] = f.normal[2];
      c.fc_px[k] = f.point[0];
      c.fc_py[k] = f.point[1];
      c.fc_pz[k] = f.point[2];
      const v = table === undefined ? f.velocity : movedVelocity(bodies[table]!, motions[table]!, f.point, f.velocity);
      c.fc_vx[k] = v[0];
      c.fc_vy[k] = v[1];
      c.fc_vz[k] = v[2];
      c.fc_f[k] = f.friction ?? this.physics.colliderOf(f.collider)?.friction() ?? 0.5;
      c.fc_r[k] = f.thickness;
      c.fc_j[k] = 0;
      c.fc_k[k] = f.curvature;
    });
  }

  /** Writes what the kernel needs to share a contact with a body: where it turns, how it moves, how heavy it is. */
  private writeBody(c: Columns, row: number, body: PhysicsBody, motion: StepMotion): void {
    const r = rotate(body.rotation, body.centerOfMass),
      lv = motion.linear,
      av = motion.angular,
      inverse = inverseMass(body);
    c.mx[row] = body.position[0] + r[0];
    c.my[row] = body.position[1] + r[1];
    c.mz[row] = body.position[2] + r[2];
    c.m0x[row] = c.mx[row]!;
    c.m0y[row] = c.my[row]!;
    c.m0z[row] = c.mz[row]!;
    c.a0x[row] = av[0];
    c.a0y[row] = av[1];
    c.a0z[row] = av[2];
    c.l0x[row] = lv[0];
    c.l0y[row] = lv[1];
    c.l0z[row] = lv[2];
    c.lvx[row] = lv[0];
    c.lvy[row] = lv[1];
    c.lvz[row] = lv[2];
    c.avx[row] = av[0];
    c.avy[row] = av[1];
    c.avz[row] = av[2];
    // Dominance: a rigid body of a higher group than the soft body's is immovable to its particles; of a lower one, it takes the
    // whole correction while the particles hold.
    const group = this.rowGroups[row] ?? 0;
    if (body.dominance > group) for (let k = 0; k < 7; k++) inverse[k] = 0;
    c.dom[row] = group > body.dominance ? 1 : 0;
    // A soft body's surface or deformable collider follows particles of this world: a contact with it is soft against soft.
    c.bmesh[row] = this.bodies.some((b) => b.surface === body) || this.bound.some((m) => m.host === body) ? 1 : 0;
    c.wm[row] = inverse[0]!;
    c.gs[row] = body.gravityScale;
    c.iixx[row] = inverse[1]!;
    c.iixy[row] = inverse[2]!;
    c.iixz[row] = inverse[3]!;
    c.iiyy[row] = inverse[4]!;
    c.iiyz[row] = inverse[5]!;
    c.iizz[row] = inverse[6]!;
    c.jx[row] = c.jy[row] = c.jz[row] = c.kx[row] = c.ky[row] = c.kz[row] = 0;
  }

  /** Runs every cue that is due by the start of this step, by time and then in the order placed. */
  private runCues(dt: number): void {
    for (const body of [...this.bodies]) {
      while (body.cues.length && body.cues[0]!.at <= this.clock + 1e-9) {
        const cue = body.cues.shift()!;
        if ('impulse' in cue) body.applyImpulse(cue.impulse);
        else if ('poke' in cue) body.applyImpulseAtPoint(cue.poke.impulse, cue.poke.point, cue.poke.radius);
        else if ('blast' in cue) body.applyRadialImpulse(cue.blast.center, cue.blast.magnitude, cue.blast.radius);
        else if ('vent' in cue) {
          if (this.gasState(body)) body.openVent(cue.vent);
        } else if ('closeVents' in cue) body.closeVents();
        else if ('gust' in cue) body.gusts.push({ gust: cue.gust, start: cue.at });
        else if ('pull' in cue) {
          const p = body.particlePositions();
          body.pulls.push({
            pull: cue.pull,
            from: cue.pull.particles.flatMap((i) => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!]),
            start: cue.at,
          });
        } else if ('tear' in cue) this.tearAround(body, cue.tear.point, cue.tear.radius);
        else body.setTargetShape(cue.target.shape, { frequency: cue.target.frequency ?? 2 });
      }
      if (!body.removed) this.advancePulls(body, dt);
      body.gusts = body.gusts.filter(({ gust, start }) => this.clock < start + gust.duration);
    }
  }

  /** Tears every edge of `body` whose middle lies within `radius` of `point` (a tear cue). */
  private tearAround(body: SoftBody, point: Vec3, radius: number): void {
    const p = body.particlePositions(),
      pairs = body.edges(),
      r2 = radius * radius,
      edges: number[] = [];
    for (let e = 0; e < pairs.length / 2; e++) {
      const a = pairs[2 * e]!,
        b = pairs[2 * e + 1]!,
        mx = (p[3 * a]! + p[3 * b]!) / 2 - point[0],
        my = (p[3 * a + 1]! + p[3 * b + 1]!) / 2 - point[1],
        mz = (p[3 * a + 2]! + p[3 * b + 2]!) / 2 - point[2];
      if (mx * mx + my * my + mz * mz <= r2) edges.push(e);
    }
    if (edges.length) this.tear(body, { edges });
  }

  /**
   * Moves each pull's particles on to where it has them at the end of this step, at a steady speed over its duration, as
   * kinematic targets (so contacts and friction see them move); the step after it ends lets them go with the speed they
   * moved at, unless the pull holds them.
   */
  private advancePulls(body: SoftBody, dt: number): void {
    if (!body.pulls.length) return;
    const end = this.clock + dt;
    body.pulls = body.pulls.filter(({ pull, from, start }) => {
      const share = (this.clock - start) / pull.duration;
      if (share >= 1 - 1e-9) {
        if (!pull.hold) for (const i of pull.particles) if (i < body.particles) body.setParticlePinned(i, false);
        return false;
      }
      const to = Math.min(1, (end - start) / pull.duration);
      pull.particles.forEach((i, k) => {
        if (i < body.particles)
          body.setParticleKinematicTarget(i, [
            from[3 * k]! + to * pull.offset[0],
            from[3 * k + 1]! + to * pull.offset[1],
            from[3 * k + 2]! + to * pull.offset[2],
          ]);
      });
      return true;
    });
  }

  /**
   * The gas that leaves through each body's vents this step (src/soft-vent.ts), at the volume the shell has now, and the
   * push of its jets: each vent's mean thrust over the step against the surface's outward normal at its particle, on the
   * whole shell, shared by mass, as the gas's pressure on the wall round the hole carries it, so the shell gains the jet's
   * impulse whatever its passes leave unconverged.
   */
  private vent(dt: number): void {
    for (const body of this.bodies) {
      if (!body.vents.length) continue;
      const state = this.gasState(body);
      if (!state) continue;
      const c = this.columns(),
        row = body.handle,
        before = c.vb_target[row]!,
        { product, mass } = ventStep(body.vents, before, state.volume, state.ambientPressure, dt);
      c.vb_target[row] = Math.fround(product);
      const normals = vertexNormals(body, c),
        mean = (before + c.vb_target[row]!) / 2 / state.volume,
        force = [0, 0, 0];
      body.vents.forEach((vent, k) => {
        const push = ventThrust(vent, mean, state.ambientPressure, mass[k]! / dt),
          n = normals[vent.particle]!;
        for (let a = 0; a < 3; a++) force[a] = force[a]! - push * n[a]!;
      });
      const total = body.mass();
      for (let i = body.firstParticle; i < body.firstParticle + body.particles; i++) {
        if (c.w[i] === 0) continue;
        c.ax[i] = c.ax[i]! + force[0]! / total;
        c.ay[i] = c.ay[i]! + force[1]! / total;
        c.az[i] = c.az[i]! + force[2]! / total;
      }
    }
  }

  /**
   * The air's overpressure field on each body that holds a gas (SoftBodies.overpressure): the area-weighted mean over its
   * faces added to the gas's own ambient pressure, and each face's departure from the mean as a force on its corners, a
   * third each, held over the step. Without a field, each gas's ambient pressure is its own again.
   */
  private airPressure(dt: number): void {
    const field = this.overpressure,
      c = this.columns(),
      time = this.clock - dt / 2;
    for (const body of this.bodies) {
      const row = body.handle;
      if (c.vb_on[row] !== GAS_VOLUME_MODE && c.vb_on[row] !== CELL_GAS_MODE) continue;
      if (field === null) {
        if (c.vb_ambient[row] !== Math.fround(body.ambientBase)) c.vb_ambient[row] = body.ambientBase;
        continue;
      }
      const list = body.triangleList,
        first = body.firstParticle,
        faces = list.length / 3,
        // Per face: its pressure, then twice its area vector along the outward normal.
        load = new Float64Array(4 * faces);
      let sum = 0,
        area = 0,
        // Whether every face reads one pressure: then that pressure is the mean, exactly.
        even = true;
      for (let f = 0; f < faces; f++) {
        const a = first + list[3 * f]!,
          b = first + list[3 * f + 1]!,
          d = first + list[3 * f + 2]!,
          ux = c.x[b]! - c.x[a]!,
          uy = c.y[b]! - c.y[a]!,
          uz = c.z[b]! - c.z[a]!,
          vx = c.x[d]! - c.x[a]!,
          vy = c.y[d]! - c.y[a]!,
          vz = c.z[d]! - c.z[a]!,
          nx = uy * vz - uz * vy,
          ny = uz * vx - ux * vz,
          nz = ux * vy - uy * vx,
          middle: Vec3 = [
            (c.x[a]! + c.x[b]! + c.x[d]!) / 3,
            (c.y[a]! + c.y[b]! + c.y[d]!) / 3,
            (c.z[a]! + c.z[b]! + c.z[d]!) / 3,
          ],
          p = typeof field === 'function' ? field(middle, time) : field.pressureAt(middle, time);
        if (!Number.isFinite(p))
          throw softError(`The overpressure field gave ${p} Pa at a face; give a finite pressure in Pa.`);
        const twice = Math.sqrt(nx * nx + ny * ny + nz * nz);
        load.set([p, nx, ny, nz], 4 * f);
        even &&= p === load[0];
        sum += p * twice;
        area += twice;
      }
      const mean = even ? (load[0] ?? 0) : area > 0 ? sum / area : 0;
      c.vb_ambient[row] = body.ambientBase + mean;
      for (let f = 0; f < faces; f++) {
        // A third of -(p - mean) A n on each corner, A n half the cross product.
        const k = -(load[4 * f]! - mean) / 6;
        if (k === 0) continue;
        for (let j = 0; j < 3; j++) {
          const r = first + list[3 * f + j]!,
            w = c.w[r]!;
          if (w === 0) continue;
          c.ax[r] = c.ax[r]! + k * load[4 * f + 1]! * w;
          c.ay[r] = c.ay[r]! + k * load[4 * f + 2]! * w;
          c.az[r] = c.az[r]! + k * load[4 * f + 3]! * w;
        }
      }
    }
  }

  /** Bursts each membrane stretched past its burst stretch: its gas goes and the triangles past it tear. */
  private burstMembranes(): void {
    for (const body of this.bodies) {
      if (body.membrane === 0 || body.burstStretch === null || this.columns().vb_on[body.handle] !== GAS_VOLUME_MODE)
        continue;
      const c = this.columns(),
        rest = body.membraneRest,
        list = body.triangleList,
        torn: number[] = [];
      for (let t = 0; t < list.length / 3; t++)
        if (rest[t * 5 + 4]! > 0 && principalStretch(c, body.firstParticle, list, rest, t) >= body.burstStretch)
          torn.push(t);
      if (!torn.length) continue;
      const pressure = this.gasState(body)!.pressure;
      for (const t of torn) rest[t * 5 + 4] = 0;
      this.setVolume(body, null);
      body.vents = [];
      this.syncVolume();
      const event: SoftBurstEvent = { body, triangles: torn, pressure };
      for (const listener of [...this.burstListeners]) listener(event);
    }
  }

  private applyForces(c: Columns, dt: number): void {
    for (const body of this.bodies) {
      const total = body.mass();
      for (let i = 0; i < body.particles; i++) {
        const row = body.firstParticle + i;
        c.ax[row] = c.ay[row] = c.az[row] = 0;
        if (c.w[row] === 0) continue;
        // The whole-body force is shared by mass, so every particle accelerates by force / total mass. The kernel takes the
        // acceleration with gravity at the start of every piece of the step (KB-SOFT-FORCEKICK1): a kick of the whole step's
        // F dt at its start was damped and solved away before it loaded the body, so a damped body under a steady force came
        // to rest at a fraction of its static deflection.
        let fx = body.force[0] / total,
          fy = body.force[1] / total,
          fz = body.force[2] / total;
        const own = body.pointForces.get(i);
        if (own) {
          fx += own[0] * c.w[row]!;
          fy += own[1] * c.w[row]!;
          fz += own[2] * c.w[row]!;
        }
        c.ax[row] = fx;
        c.ay[row] = fy;
        c.az[row] = fz;
      }
      if (body.target) {
        const positions = new Float64Array(3 * body.particles);
        for (let i = 0; i < body.particles; i++) {
          const row = body.firstParticle + i;
          positions[3 * i] = c.x[row]!;
          positions[3 * i + 1] = c.y[row]!;
          positions[3 * i + 2] = c.z[row]!;
        }
        const { accel, rotation } = targetPull(
          positions,
          body.masses,
          (i) => c.w[body.firstParticle + i]! > 0,
          body.target,
          body.targetOmega,
          body.targetRotation,
        );
        body.targetRotation = rotation;
        // The step's pull as one kick at its start: at one instant the kicks add to no momentum and, about the centre of
        // mass where they were found, to no angular momentum; a force held through the step would turn the body as it moved.
        for (let i = 0; i < body.particles; i++) {
          const row = body.firstParticle + i;
          if (c.w[row] === 0) continue;
          c.vx[row] = c.vx[row]! + accel[3 * i]! * dt;
          c.vy[row] = c.vy[row]! + accel[3 * i + 1]! * dt;
          c.vz[row] = c.vz[row]! + accel[3 * i + 2]! * dt;
        }
      }
      if (body.airDrag && body.airLoads === 0 && body.cellRange.count === 0 && body.triangleList.length > 0)
        this.airDrag(body, c, dt);
      if (this.water) this.waterLoads(body, c, dt);
    }
  }

  /** How much of a particle at (x, y, z) of radius r is under the water's surface at time t, 0 to 1. */
  private submerged(x: number, y: number, z: number, r: number, t: number): number {
    const surface = this.water?.elevation?.(x, z, t) ?? 0,
      depth = surface - y;
    return r > 0 ? Math.min(1, Math.max(0, (depth + r) / (2 * r))) : depth > 0 ? 1 : 0;
  }

  /** The water's velocity at a point and time (still water without a flow). */
  private waterVelocity(x: number, y: number, z: number, t: number): Vec3 {
    const flow = this.water?.flow;
    if (!flow) return [0, 0, 0];
    const v = flow.sample(x, y, z, t, this.waterSample).velocity;
    return [v[0], v[1], v[2]];
  }

  /**
   * The water's loads on a body over a step (SoftBodies.water): per particle, Morison's buoyancy, the water's
   * acceleration on it and on the water it carries, and that water's inertia, taken implicitly (the particle's inverse
   * mass is 1 / (m + m_a) under water, its own back out of it, with gravity's pull on it set to m g / (m + m_a)); per
   * segment or face, the drag of the water past it in the closed form of quadratic drag over the step, centred on
   * the known forcing so a steady balance of gravity, buoyancy and drag can hold at finite step sizes.
   */
  private waterLoads(body: SoftBody, c: Columns, dt: number): void {
    const water = this.water!,
      rho = water.density ?? 1025,
      first = body.firstParticle,
      n = body.particles,
      time = this.physics.stepCount * dt,
      g = this.physics.gravity,
      radius = body.waterRadius ?? 0,
      scale = c.gravity_scale[body.handle]!,
      added = new Float64Array(n),
      share = new Float64Array(n),
      volume = new Float64Array(n);
    // A closed body is buoyed by the water's pressure on its surface (below), not by its particles' share of its volume: the
    // surface's particles under the water are its wetted area, not its submerged volume.
    const closed = body.volumeOn;
    for (let i = 0; i < n; i++) {
      const row = first + i;
      share[i] = this.submerged(c.x[row]!, c.y[row]!, c.z[row]!, radius, time);
      volume[i] = body.density && !closed ? body.masses[i]! / body.density : 0;
    }
    // A segment's volume: each end's shared among the segments that meet there (so a rope's end segments are whole).
    const degree = new Float64Array(n);
    if (body.triangleList.length === 0)
      for (let e = 0; e < body.structural; e++) {
        degree[c.ea[body.firstEdge + e]! - first]! += 1;
        degree[c.eb[body.firstEdge + e]! - first]! += 1;
      }
    const segment = (pa: number, pb: number) =>
      volume[pa - first]! / Math.max(1, degree[pa - first]!) + volume[pb - first]! / Math.max(1, degree[pb - first]!);
    // The water each particle carries: a cloth's sheet as a disk of its area shared by area; a rope's segments as cylinders
    // of their volume (its body's density) or, with none, of its particles' radius.
    const list = body.triangleList;
    if (list.length > 0) {
      let total = 0;
      const area = new Float64Array(n);
      for (let t = 0; t < list.length; t += 3) {
        const [a, b, d] = [first + list[t]!, first + list[t + 1]!, first + list[t + 2]!],
          ux = c.x[b]! - c.x[a]!,
          uy = c.y[b]! - c.y[a]!,
          uz = c.z[b]! - c.z[a]!,
          vx = c.x[d]! - c.x[a]!,
          vy = c.y[d]! - c.y[a]!,
          vz = c.z[d]! - c.z[a]!,
          A =
            Math.sqrt(
              (uy * vz - uz * vy) * (uy * vz - uz * vy) +
                (uz * vx - ux * vz) * (uz * vx - ux * vz) +
                (ux * vy - uy * vx) * (ux * vy - uy * vx),
            ) / 2;
        total += A;
        for (const k of [list[t]!, list[t + 1]!, list[t + 2]!]) area[k]! += A / 3;
      }
      const a = Math.sqrt(total / Math.PI),
        disk = (8 / 3) * rho * a * a * a;
      if (!closed) for (let i = 0; i < n; i++) added[i] = total > 0 ? (disk * area[i]!) / total : 0;
    } else {
      const { ea, eb } = c;
      for (let e = 0; e < body.structural; e++) {
        const pa = ea[body.firstEdge + e]!,
          pb = eb[body.firstEdge + e]!,
          dx = c.x[pb]! - c.x[pa]!,
          dy = c.y[pb]! - c.y[pa]!,
          dz = c.z[pb]! - c.z[pa]!,
          L = Math.sqrt(dx * dx + dy * dy + dz * dz),
          // The segment's cylinder: of its particles' volume along it, as its drag takes it, or of their radius.
          own = segment(pa, pb),
          section = own > 0 ? own : Math.PI * radius * radius * L;
        added[pa - first]! += (MORISON_ADDED * rho * section) / 2;
        added[pb - first]! += (MORISON_ADDED * rho * section) / 2;
      }
    }
    // A closed body: the water's hydrostatic pressure, rho |g| times the depth under the surface above each point, on every
    // face below the waterline, the face clipped where it crosses it. Summed over a closed surface in still water this is
    // the weight of the water the body displaces (Archimedes, by the divergence theorem), exact for the faceted surface
    // whatever its shape; on waves it is the Froude-Krylov load of the undisturbed surface above each corner. The water it
    // carries is that of a sphere, half its submerged volume (potential flow, Lamb 1932, section 92), shared by mass.
    const pressure = closed ? new Float64Array(3 * n) : null;
    if (pressure) {
      const gmag = Math.hypot(g[0], g[1], g[2]) * scale,
        depth = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const row = first + i;
        depth[i] = (water.elevation?.(c.x[row]!, c.z[row]!, time) ?? 0) - c.y[row]!;
      }
      for (let t = 0; t < list.length; t += 3) {
        const k = [list[t]!, list[t + 1]!, list[t + 2]!] as const,
          p = k.map((i) => [c.x[first + i]!, c.y[first + i]!, c.z[first + i]!] as Vec3),
          ux = p[1]![0] - p[0]![0],
          uy = p[1]![1] - p[0]![1],
          uz = p[1]![2] - p[0]![2],
          vx = p[2]![0] - p[0]![0],
          vy = p[2]![1] - p[0]![1],
          vz = p[2]![2] - p[0]![2],
          // Twice the area along the outward normal.
          nx = uy * vz - uz * vy,
          ny = uz * vx - ux * vz,
          nz = ux * vy - uy * vx,
          // The face's mean depth over its wetted part, as a share of its whole area: the pressure's integral over the face
          // is rho |g| wet A along -n, and the area vector is half the cross product.
          wet = wettedDepth(depth[k[0]]!, depth[k[1]]!, depth[k[2]]!);
        if (!(wet > 0)) continue;
        const f = rho * gmag * wet * 0.5;
        for (const i of k) {
          pressure[3 * i] = pressure[3 * i]! - (f * nx) / 3;
          pressure[3 * i + 1] = pressure[3 * i + 1]! - (f * ny) / 3;
          pressure[3 * i + 2] = pressure[3 * i + 2]! - (f * nz) / 3;
        }
      }
      let lift = 0;
      for (let i = 0; i < n; i++) lift += pressure[3 * i + 1]!;
      const displaced = gmag > 0 ? lift / (rho * gmag) : 0,
        total = body.mass();
      for (let i = 0; i < n; i++)
        added[i] = total > 0 ? (0.5 * rho * Math.max(0, displaced) * body.masses[i]!) / total : 0;
      body.displaced = Math.max(0, displaced);
    }
    // Per particle: buoyancy, the water's acceleration on it and its water, and the water's inertia.
    const h = dt / 2;
    for (let i = 0; i < n; i++) {
      const row = first + i,
        m = body.masses[i]!,
        s = share[i]!;
      if (c.w[row] === 0) continue;
      const ma = (closed ? 1 : s) * added[i]!,
        mass = m + ma;
      c.w[row] = 1 / mass;
      if (pressure) {
        const accel = this.waterAccel;
        accel[3 * row] = pressure[3 * i]! / mass + ((m * scale) / mass - scale) * g[0];
        accel[3 * row + 1] = pressure[3 * i + 1]! / mass + ((m * scale) / mass - scale) * g[1];
        accel[3 * row + 2] = pressure[3 * i + 2]! / mass + ((m * scale) / mass - scale) * g[2];
        if (!(s > 0)) continue;
        // The water's own acceleration on what the body displaces and carries.
        const x = c.x[row]!,
          y = c.y[row]!,
          z = c.z[row]!,
          before = this.waterVelocity(x, y, z, time - h),
          after = this.waterVelocity(x, y, z, time + h),
          push = ((rho * (body.displaced * m)) / Math.max(1e-30, body.mass()) + ma) / mass;
        accel[3 * row] = accel[3 * row]! + (push * (after[0] - before[0])) / dt;
        accel[3 * row + 1] = accel[3 * row + 1]! + (push * (after[1] - before[1])) / dt;
        accel[3 * row + 2] = accel[3 * row + 2]! + (push * (after[2] - before[2])) / dt;
        continue;
      }
      if (!(s > 0)) continue;
      const V = s * volume[i]!,
        x = c.x[row]!,
        y = c.y[row]!,
        z = c.z[row]!,
        before = this.waterVelocity(x, y, z, time - h),
        after = this.waterVelocity(x, y, z, time + h),
        // The kernel pulls every particle down by g times its gravity scale; under water its pull is m g scale - rho V g
        // over the mass it moves with.
        pull = (m * scale - rho * V) / mass - scale,
        push = (rho * V + ma) / mass;
      // Accelerations, taken in each substep with gravity's (a jump at the step's start would leave a drift).
      const accel = this.waterAccel;
      accel[3 * row] = pull * g[0] + (push * (after[0] - before[0])) / dt;
      accel[3 * row + 1] = pull * g[1] + (push * (after[1] - before[1])) / dt;
      accel[3 * row + 2] = pull * g[2] + (push * (after[2] - before[2])) / dt;
    }
    // Drag: faces as plates, rope segments as cylinders across the flow.
    // Sample the pure-drag solve between two half-kicks of the known acceleration. Apply just its velocity change
    // before the kernel so contacts still resolve after drag, and leave the acceleration to the kernel's substeps.
    // This centres the velocity split without changing how the constrained step advances positions.
    const accel = this.waterAccel;
    const relativeAtMidstep = (rows: readonly number[]): Vec3 => {
      let x = 0,
        y = 0,
        z = 0;
      let vx = 0,
        vy = 0,
        vz = 0;
      for (const row of rows) {
        x += c.x[row]!;
        y += c.y[row]!;
        z += c.z[row]!;
        vx += c.vx[row]!;
        vy += c.vy[row]!;
        vz += c.vz[row]!;
        if (c.w[row] === 0) continue;
        vx += h * (scale * g[0] + c.ax[row]! + accel[3 * row]!);
        vy += h * (scale * g[1] + c.ay[row]! + accel[3 * row + 1]!);
        vz += h * (scale * g[2] + c.az[row]! + accel[3 * row + 2]!);
      }
      const n = rows.length;
      const flow = this.waterVelocity(x / n, y / n, z / n, time + h);
      return [vx / n - flow[0], vy / n - flow[1], vz / n - flow[2]];
    };
    const quadratic = (k: number, un: number) => un / (1 + k * Math.abs(un) * dt);
    if (list.length > 0) {
      for (let t = 0; t < list.length; t += 3) {
        const a = first + list[t]!,
          b = first + list[t + 1]!,
          d = first + list[t + 2]!,
          under = (share[list[t]!]! + share[list[t + 1]!]! + share[list[t + 2]!]!) / 3,
          w = (c.w[a]! + c.w[b]! + c.w[d]!) / 9;
        if (!(under > 0 && w > 0)) continue;
        const ux = c.x[b]! - c.x[a]!,
          uy = c.y[b]! - c.y[a]!,
          uz = c.z[b]! - c.z[a]!,
          vx = c.x[d]! - c.x[a]!,
          vy = c.y[d]! - c.y[a]!,
          vz = c.z[d]! - c.z[a]!,
          nx = uy * vz - uz * vy,
          ny = uz * vx - ux * vz,
          nz = ux * vy - uy * vx,
          twice = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (!(twice > 0)) continue;
        const rows = [a, b, d];
        const nn: Vec3 = [nx / twice, ny / twice, nz / twice],
          rel = relativeAtMidstep(rows),
          un = rel[0] * nn[0] + rel[1] * nn[1] + rel[2] * nn[2];
        if (un === 0) continue;
        // A closed body's faces take the water on their upstream side only, as in the air (KB-SOFT-CLOSEDDRAG1).
        if (closed && un < 0) continue;
        const k = 0.5 * rho * (closed ? CLOSED_DRAG : PLATE_DRAG) * (twice / 2) * under * w,
          impulse = (quadratic(k, un) - un) / w / 3;
        for (const row of rows) {
          const wr = c.w[row]!;
          c.vx[row] = c.vx[row]! + wr * impulse * nn[0];
          c.vy[row] = c.vy[row]! + wr * impulse * nn[1];
          c.vz[row] = c.vz[row]! + wr * impulse * nn[2];
        }
      }
    } else {
      const { ea, eb } = c;
      for (let e = 0; e < body.structural; e++) {
        const a = ea[body.firstEdge + e]!,
          b = eb[body.firstEdge + e]!,
          under = (share[a - first]! + share[b - first]!) / 2,
          w = (c.w[a]! + c.w[b]!) / 4;
        if (!(under > 0 && w > 0)) continue;
        const ax = c.x[b]! - c.x[a]!,
          ay = c.y[b]! - c.y[a]!,
          az = c.z[b]! - c.z[a]!,
          L = Math.sqrt(ax * ax + ay * ay + az * az);
        if (!(L > 0)) continue;
        const t: Vec3 = [ax / L, ay / L, az / L],
          // Its diameter: of the cylinder its particles' volume makes along it, or twice its particles' radius.
          V = segment(a, b),
          diameter = V > 0 ? Math.sqrt((4 * V) / (Math.PI * L)) : 2 * radius;
        if (!(diameter > 0)) continue;
        const rows = [a, b];
        const rel = relativeAtMidstep(rows),
          along = rel[0] * t[0] + rel[1] * t[1] + rel[2] * t[2],
          cross: Vec3 = [rel[0] - along * t[0], rel[1] - along * t[1], rel[2] - along * t[2]],
          speed = Math.sqrt(cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2]);
        if (!(speed > 0)) continue;
        const k = 0.5 * rho * MORISON_DRAG * diameter * L * under * w,
          impulse = (quadratic(k, speed) - speed) / w / 2;
        for (const row of rows) {
          const wr = c.w[row]!;
          c.vx[row] = c.vx[row]! + (wr * impulse * cross[0]) / speed;
          c.vy[row] = c.vy[row]! + (wr * impulse * cross[1]) / speed;
          c.vz[row] = c.vz[row]! + (wr * impulse * cross[2]) / speed;
        }
      }
    }
  }

  /**
   * The air on a body of triangles: each face a thin plate (its corners' mean velocity less the wind at its middle is u, the
   * angle the air meets it a, rho the flow field's density or the standard atmosphere's at the face's height, ISO 2533). Across
   * the face it takes the normal force q A C_N(a), q = 1/2 rho |u|^2: in attached flow Polhamus's potential and vortex lift,
   * C_N = K_p sin a cos a + K_v sin^2 a (K_p Helmbold's lift slope at the body's aspect ratio), until that reaches the plate's
   * square-on coefficient C_N90; past it the flow has separated, C_N = C_N90 sin a / (0.56 + 0.44 sin a) (Lindenburg 2003, from
   * Hoerner's plates). Along the face it takes the skin friction q A C_f. So a face square to the air is pushed with C_N90, one
   * at a small angle is lifted across the air, and a face edge-on is only rubbed. Both are linear in the face's speed through
   * the air with the rest frozen (C_N / sin a times |u| across, C_f |u| along), and each is taken implicitly over the step,
   * u / (1 + k w dt) with k = 1/2 rho A coefficient |u| and w the face's inverse mass at its middle, so a light cloth in a fast
   * wind comes to the air's speed and never past it; each corner takes a third of the impulse.
   */
  private airDrag(body: SoftBody, c: Columns, dt: number): void {
    const list = body.triangleList,
      first = body.firstParticle,
      time = this.physics.stepCount * dt,
      wind = this.wind,
      sample = this.airSample,
      law = body.aero;
    for (let t = 0; t < list.length; t += 3) {
      const a = first + list[t]!,
        b = first + list[t + 1]!,
        d = first + list[t + 2]!,
        wa = c.w[a]!,
        wb = c.w[b]!,
        wd = c.w[d]!,
        // The face's inverse mass at its middle along any direction: the sum of (1/3)^2 w over its corners.
        w = (wa + wb + wd) / 9;
      if (!(w > 0)) continue;
      const ux = c.x[b]! - c.x[a]!,
        uy = c.y[b]! - c.y[a]!,
        uz = c.z[b]! - c.z[a]!,
        vx = c.x[d]! - c.x[a]!,
        vy = c.y[d]! - c.y[a]!,
        vz = c.z[d]! - c.z[a]!,
        nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx,
        twice = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (!(twice > 0)) continue;
      const area = twice / 2,
        n: Vec3 = [nx / twice, ny / twice, nz / twice],
        middle: Vec3 = [
          (c.x[a]! + c.x[b]! + c.x[d]!) / 3,
          (c.y[a]! + c.y[b]! + c.y[d]!) / 3,
          (c.z[a]! + c.z[b]! + c.z[d]!) / 3,
        ];
      let air: Vec3 = [0, 0, 0],
        rho: number;
      if (wind !== null && typeof wind === 'object' && 'sample' in wind) {
        wind.sample(middle[0], middle[1], middle[2], time, sample);
        air = [sample.velocity[0], sample.velocity[1], sample.velocity[2]];
        rho = sample.density;
      } else {
        if (typeof wind === 'function') air = wind(middle, time);
        else if (wind !== null) air = wind;
        rho = standardDensity(middle[1]);
      }
      for (const { gust, start } of body.gusts) {
        const g = gustAt(gust, middle, this.clock - dt / 2 - start);
        air = [air[0] + g[0], air[1] + g[1], air[2] + g[2]];
      }
      const rx = (c.vx[a]! + c.vx[b]! + c.vx[d]!) / 3 - air[0],
        ry = (c.vy[a]! + c.vy[b]! + c.vy[d]!) / 3 - air[1],
        rz = (c.vz[a]! + c.vz[b]! + c.vz[d]!) / 3 - air[2],
        speed = Math.sqrt(rx * rx + ry * ry + rz * rz);
      // Under the water's surface the water takes the face instead (waterLoads).
      const dry = this.water ? 1 - this.submerged(middle[0], middle[1], middle[2], 0, time) : 1;
      if (!(speed > 0) || !(dry > 0)) continue;
      const un = rx * n[0] + ry * n[1] + rz * n[2];
      // A closed surface is one side of a body, not a sheet in the air on both sides: only the faces moving out into the
      // air take its pressure, at a cube face's coefficient along the normal, and its leeward faces lie in the wake
      // (KB-SOFT-CLOSEDDRAG1).
      if (body.volumeOn) {
        if (!(un > 0)) continue;
        const k = 0.5 * rho * CLOSED_DRAG * area * w * dry,
          jn = (un / (1 + k * un * dt) - un) / w / 3;
        for (const [row, wr] of [
          [a, wa],
          [b, wb],
          [d, wd],
        ] as const) {
          c.vx[row] = c.vx[row]! + wr * jn * n[0];
          c.vy[row] = c.vy[row]! + wr * jn * n[1];
          c.vz[row] = c.vz[row]! + wr * jn * n[2];
        }
        continue;
      }
      const tx = rx - un * n[0],
        ty = ry - un * n[1],
        tz = rz - un * n[2],
        sine = Math.min(1, Math.abs(un) / speed),
        scale = 0.5 * rho * area * speed * w * dry * dt,
        // Across: C_N / sin a, finite edge-on (K_p there). Along: C_f.
        across = plateNormalPerSine(law, sine),
        afterN = un / (1 + scale * across),
        shrinkT = 1 / (1 + scale * law.friction) - 1,
        // The impulse at the face's middle that takes its speed through the air to those; each corner a third.
        jn = (afterN - un) / w / 3,
        jx = jn * n[0] + (shrinkT * tx) / w / 3,
        jy = jn * n[1] + (shrinkT * ty) / w / 3,
        jz = jn * n[2] + (shrinkT * tz) / w / 3;
      for (const [row, wr] of [
        [a, wa],
        [b, wb],
        [d, wd],
      ] as const) {
        c.vx[row] = c.vx[row]! + wr * jx;
        c.vy[row] = c.vy[row]! + wr * jy;
        c.vz[row] = c.vz[row]! + wr * jz;
      }
    }
  }

  /**
   * Gives a body made from triangles (`trimesh`, `cloth`, `clothTube`) a deformable triangle-mesh collider that follows its
   * particles each step, so every rigid shape, meshes and hulls included, meets the moving surface (the collider's contacts
   * see each vertex's speed, so friction and bounce count it). Particles still meet spheres, boxes and capsules directly and
   * push them back; a surface collider is how the other shapes feel the body. It is removed with the body.
   */
  createSurfaceCollider(body: SoftBody, settings: Omit<ColliderSettings, 'offset' | 'rotation'> = {}): PhysicsCollider {
    if (body.removed) throw new MargoError('state', 'Soft body was removed; create a new one with SoftBodies.create.');
    if (body.surface)
      throw new MargoError('state', 'This soft body already has a surface collider; use the one it has.');
    // A body with a skin collides by its skin (Rapier's skin collision): the mesh a game draws is the mesh that is met.
    const skin = body.skin !== null;
    if (!skin && body.triangleList.length === 0)
      throw softError('This body has no triangles or skin; build it with trimesh, cloth, clothTube or setSkin.');
    const host = this.physics.addBody(null, {
      type: 'fixed',
      colliders: {
        shape: 'trimesh',
        vertices: skin ? body.meshVertices() : body.particlePositions(),
        indices: skin ? body.meshIndices() : body.triangleList,
        deformable: true,
        oriented: body.oriented ?? (body.volumeOn || skin || closedSurface(body.triangleList)),
        ...settings,
      },
    });
    body.surface = host;
    body.surfaceSettings = { ...settings };
    return host.colliders[0]!;
  }

  /**
   * A deformable triangle-mesh collider of its own (any mesh, `vertices` flat x, y, z and `indices` three a triangle) whose
   * vertices follow a soft body by `binding`, so every rigid shape meets the mesh as it moves, with each vertex's speed
   * counted (Rapier's `createDeformableCollider`). Its vertices are moved to their particles at once. It goes with the body.
   * @throws RangeError for a binding that does not fit: a particle that is not the body's, a vertex with no particle within
   * `eps`, or a skinned binding on a body with no cells.
   */
  createDeformableCollider(
    soft: SoftBody,
    mesh: { vertices: ArrayLike<number>; indices: ArrayLike<number> },
    binding: SoftMeshBinding,
    settings: Omit<ColliderSettings, 'offset' | 'rotation'> = {},
  ): PhysicsCollider {
    if (soft.removed) throw new MargoError('state', 'Soft body was removed; create a new one with SoftBodies.create.');
    if (this.tensileFractures.has(soft))
      throw new MargoError(
        'state',
        'A tensile crack cannot split a separately bound collider. Use createSurfaceCollider for the fracture surface.',
      );
    const count = mesh.vertices.length / 3;
    if (!Number.isInteger(count) || count < 3)
      throw softError('A mesh has vertices, three numbers each; pass at least three of them.');
    const c = this.columns(),
      near: number[] = [],
      bound: BoundMesh = {
        soft,
        host: null as unknown as PhysicsBody,
        particles: new Uint32Array(0),
        weights: new Float32Array(0),
        per: 1,
      };
    if (binding.mode === 'direct') {
      if (binding.particles.length !== count)
        throw softError(
          `A direct binding names one particle for each of the ${count} vertices; pass one particle for each vertex.`,
        );
      for (const k of binding.particles)
        if (!Number.isInteger(k) || k < 0 || k >= soft.particles)
          throw softError(`Particle ${k} must be in this body (0 to ${soft.particles - 1}).`);
      bound.particles = Uint32Array.from(binding.particles, (k) => soft.firstParticle + k);
      bound.weights = new Float32Array(count).fill(1);
    } else if (binding.mode === 'directByPosition') {
      for (let v = 0; v < count; v++) {
        let best = -1,
          bestD = binding.eps;
        for (let i = 0; i < soft.particles; i++) {
          const row = soft.firstParticle + i,
            d = Math.hypot(
              c.x[row]! - mesh.vertices[v * 3]!,
              c.y[row]! - mesh.vertices[v * 3 + 1]!,
              c.z[row]! - mesh.vertices[v * 3 + 2]!,
            );
          if (d <= bestD) {
            bestD = d;
            best = row;
          }
        }
        if (best < 0) throw softError(`Vertex ${v} has no particle within ${binding.eps} m.`);
        near.push(best);
      }
      bound.particles = Uint32Array.from(near);
      bound.weights = new Float32Array(count).fill(1);
    } else {
      if (soft.cellRange.count === 0)
        throw softError('A skinned binding needs a body of cells: build it with box or solid.');
      const f = this.cellColumns(),
        { first, count: cells } = soft.cellRange;
      bound.per = 4;
      bound.particles = new Uint32Array(count * 4);
      bound.weights = new Float32Array(count * 4);
      for (let v = 0; v < count; v++) {
        const p: Vec3 = [mesh.vertices[v * 3]!, mesh.vertices[v * 3 + 1]!, mesh.vertices[v * 3 + 2]!];
        let bestCell = -1,
          bestWorst = -Infinity,
          bestWeights = [0, 0, 0, 0];
        for (let t = 0; t < cells; t++) {
          const idx = [0, 1, 2, 3].map((k) => f[`p${k}`]![first + t]!),
            a = idx.map((i) => [c.x[i]!, c.y[i]!, c.z[i]!] as Vec3),
            weights = barycentric(a as [Vec3, Vec3, Vec3, Vec3], p);
          // The cell that holds the point has all its weights non-negative; failing that, the one it is nearest to.
          const worst = Math.min(...weights);
          if (worst > bestWorst) {
            bestWorst = worst;
            bestCell = t;
            bestWeights = weights;
          }
        }
        for (let k = 0; k < 4; k++) {
          bound.particles[v * 4 + k] = f[`p${k}`]![first + bestCell]!;
          bound.weights[v * 4 + k] = bestWeights[k]!;
        }
      }
    }
    const positions = this.boundPositions(bound, c, count).positions;
    bound.host = this.physics.addBody(null, {
      type: 'fixed',
      colliders: { shape: 'trimesh', vertices: positions, indices: mesh.indices, deformable: true, ...settings },
    });
    this.bound.push(bound);
    return bound.host.colliders[0]!;
  }

  private boundPositions(
    mesh: BoundMesh,
    c: Columns,
    count: number,
  ): { positions: Float32Array; velocities: Float32Array } {
    const positions = new Float32Array(count * 3),
      velocities = new Float32Array(count * 3);
    for (let v = 0; v < count; v++)
      for (let k = 0; k < mesh.per; k++) {
        const row = mesh.particles[v * mesh.per + k]!,
          w = mesh.weights[v * mesh.per + k]!;
        positions[v * 3] += w * c.x[row]!;
        positions[v * 3 + 1] += w * c.y[row]!;
        positions[v * 3 + 2] += w * c.z[row]!;
        velocities[v * 3] += w * c.vx[row]!;
        velocities[v * 3 + 1] += w * c.vy[row]!;
        velocities[v * 3 + 2] += w * c.vz[row]!;
      }
    return { positions, velocities };
  }

  private moveBound(mesh: BoundMesh, c: Columns): void {
    if (mesh.soft.removed || !mesh.host.valid) return;
    const count = mesh.particles.length / mesh.per,
      { positions, velocities } = this.boundPositions(mesh, c, count);
    mesh.host.colliders[0]!.setVertices(positions, { velocities });
  }

  private moveSurface(body: SoftBody, c: Columns): void {
    if (body.skin) {
      // The skin's vertices ride the cells; their speeds are the cells' corners' speeds by the same weights.
      const positions = body.meshVertices(),
        velocities = new Float32Array(positions.length);
      for (let i = 0; i < body.skin.cell.length; i++)
        for (let k = 0; k < 4; k++) {
          const row = body.firstParticle + body.skinCells[body.skin.cell[i]! * 4 + k]!,
            w = body.skin.weight[i * 4 + k]!;
          velocities[i * 3] = velocities[i * 3]! + w * c.vx[row]!;
          velocities[i * 3 + 1] = velocities[i * 3 + 1]! + w * c.vy[row]!;
          velocities[i * 3 + 2] = velocities[i * 3 + 2]! + w * c.vz[row]!;
        }
      body.surface!.colliders[0]!.setVertices(positions, { velocities });
      return;
    }
    const positions = new Float32Array(body.particles * 3),
      velocities = new Float32Array(body.particles * 3);
    for (let i = 0; i < body.particles; i++) {
      const row = body.firstParticle + i;
      positions[i * 3] = c.x[row]!;
      positions[i * 3 + 1] = c.y[row]!;
      positions[i * 3 + 2] = c.z[row]!;
      velocities[i * 3] = c.vx[row]!;
      velocities[i * 3 + 1] = c.vy[row]!;
      velocities[i * 3 + 2] = c.vz[row]!;
    }
    body.surface!.colliders[0]!.setVertices(positions, { velocities });
  }

  private report(c: Columns): void {
    for (const body of [...this.bodies]) {
      c = this.columns();
      const fresh: number[] = [],
        freshCells: number[] = [];
      for (let e = 0; e < body.structural; e++)
        if ((c.eflags[body.firstEdge + e]! & TORN) !== 0 && !body.tornSeen.has(e)) {
          body.tornSeen.add(e);
          fresh.push(e);
        }
      if (body.cellRange.count) {
        const { flags } = this.cellColumns();
        for (let t = 0; t < body.cellRange.count; t++)
          if ((flags![body.cellRange.first + t]! & TORN_CELL) !== 0 && !body.cellsTornSeen.has(t)) {
            body.cellsTornSeen.add(t);
            freshCells.push(t);
          }
      }
      if (fresh.length && body.tetherStretch !== null) this.tethersDirty = true;
      if (fresh.length && body.material.bending) this.bendsDirty = true;
      if (fresh.length || freshCells.length) this.announce(body, fresh, freshCells, this.splitAfterTear(body));
    }
  }

  /** Cuts the faces of the sheets that tear through their faces and are stretched past their tear strain (adaptive-tear.ts). */
  private tearFaces(): void {
    for (const body of [...this.bodies]) {
      const m = body.material;
      if (!m.adaptiveTearing || !(m.tearStrain > 0) || body.removed || body.asleep) continue;
      if (body.triangleList.length === 0 || body.cellRange.count > 0) continue;
      let made: { split: SoftSplit; cuts: number } | null = null;
      const limit = m.maxTearsPerStep > 0 ? m.maxTearsPerStep : 8,
        split = this.transferCutAttachments(body, () => {
          made = adaptiveTear(this, body, (positions) => new SoftBodyDesc(positions), limit);
          return made?.split ?? null;
        });
      if (!split) continue;
      // A cut that parts the sheet: the pieces become bodies of their own where the world splits torn bodies.
      const piece = split.pieces[0]!,
        parted = this.splitOnTear === 'all' ? this.splitAfterTear(piece) : null;
      this.announce(
        body,
        [],
        [],
        parted
          ? {
              pieces: parted.pieces,
              destinations: (p) => split.destinations(p).flatMap((d) => parted.destinations(d.particle)),
            }
          : split,
      );
    }
  }

  private splitAfterTear(body: SoftBody, cut?: ReadonlySet<number>): SoftSplit | null {
    if (this.splitOnTear === 'never' || (body.cellRange.count === 0 && this.splitOnTear !== 'all')) return null;
    return this.transferCutAttachments(body, () =>
      splitBody(this, body, (positions) => new SoftBodyDesc(positions), cut),
    );
  }

  private transferCutAttachments(body: SoftBody, edit: () => SoftSplit | null): SoftSplit | null {
    if (!this.attachments.some((attachment) => attachment.soft === body)) return edit();
    const before = [...this.attachments];
    const split = edit();
    if (!split) return null;
    const after = new Set(this.attachments);
    const mapped = before.flatMap((attachment) => {
      if (attachment.soft !== body) return after.delete(attachment) ? [attachment] : [];
      if (!attachment.body.valid) return [];
      // Reuse the authored point in the rigid frame even if the current joint stretches.
      return split.destinations(attachment.index).map(({ body, particle }) => ({
        ...attachment,
        soft: body,
        index: particle,
      }));
    });
    this.attachments = [...mapped, ...after];
    return split;
  }

  private announce(body: SoftBody, edges: number[], cells: number[], split: SoftSplit | null): SoftTearEvent {
    const event: SoftTearEvent = {
      body,
      edges,
      cells,
      pieces: split?.pieces ?? [],
      destination: (particle) => split?.destinations(particle) ?? [],
    };
    for (const listener of [...this.listeners]) listener(event);
    return event;
  }

  /**
   * Tears the given cells and edges of a body at once (numbered as `body.cells()` and `body.edges()` do), splits the body where it
   * is parted, and tells the tear listeners. Returns the event: its `pieces` and `destination` say what became of the body.
   */
  tear(
    body: SoftBody,
    { cells = [], edges = [] }: { cells?: readonly number[]; edges?: readonly number[] } = {},
  ): SoftTearEvent {
    if (body.removed) throw new MargoError('state', 'Soft body was removed; create a new one with SoftBodies.create.');
    const freshCells: number[] = [],
      freshEdges: number[] = [];
    for (const cell of cells)
      if (!body.isCellTorn(cell)) {
        body.tearCell(cell);
        body.cellsTornSeen.add(cell);
        freshCells.push(cell);
      }
    for (const edge of edges)
      if (!body.isEdgeTorn(edge)) {
        body.tearEdge(edge);
        body.tornSeen.add(edge);
        freshEdges.push(edge);
      }
    this.cellTornByHand = false;
    return this.announce(body, freshEdges, freshCells, this.splitAfterTear(body));
  }

  /**
   * Cuts a body along a blade, a triangle of three points: every face of its cells that the blade meets is parted, the particles
   * along it are duplicated and the body becomes the pieces the cut leaves. No material is removed. Returns the event.
   */
  cut(body: SoftBody, blade: readonly [Vec3, Vec3, Vec3]): SoftTearEvent {
    if (body.removed) throw new MargoError('state', 'Soft body was removed; create a new one with SoftBodies.create.');
    this.checkWhole(body);
    for (const point of blade) checkVec(point, 'Blade point');
    const f = this.cellColumns(),
      c = this.columns(),
      { first, count } = body.cellRange,
      at = (row: number): Vec3 => [c.x[row]!, c.y[row]!, c.z[row]!],
      cutFaces = new Set<number>();
    // A cell is on the side of the blade's plane its centre is on; a face the blade meets is parted when the cells either side of it
    // are on opposite sides, so no cell is cut in two and no material is removed.
    const [p0, p1, p2] = blade,
      u: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]],
      v: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]],
      normal: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
      side = (t: number): number => {
        let d = 0;
        for (let k = 0; k < 4; k++) {
          const q = at(f[`p${k}`]![t]!);
          d += (normal[0] * (q[0] - p0[0]) + normal[1] * (q[1] - p0[1]) + normal[2] * (q[2] - p0[2])) / 4;
        }
        return d;
      };
    for (let t = first; t < first + count; t++) {
      if ((f.flags![t]! & TORN_CELL) !== 0) continue;
      const corner = [0, 1, 2, 3].map((k) => at(f[`p${k}`]![t]!));
      for (let k = 0; k < 4; k++) {
        const other = f[`nb${k}`]![t]!;
        if (other === NO_NEIGHBOUR || (f.flags![other]! & TORN_CELL) !== 0) continue;
        if (side(t) > 0 === side(other) > 0) continue;
        // The face's centre, carried onto the blade's plane, lies inside the blade.
        const mid = [0, 1, 2, 3]
            .filter((j) => j !== k)
            .reduce(
              (sum, j) => [sum[0]! + corner[j]![0] / 3, sum[1]! + corner[j]![1] / 3, sum[2]! + corner[j]![2] / 3],
              [0, 0, 0],
            ),
          w: Vec3 = [mid[0]! - p0[0], mid[1]! - p0[1], mid[2]! - p0[2]],
          area = normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2],
          cross = (a: Vec3, b: Vec3): number =>
            (a[1] * b[2] - a[2] * b[1]) * normal[0] +
            (a[2] * b[0] - a[0] * b[2]) * normal[1] +
            (a[0] * b[1] - a[1] * b[0]) * normal[2],
          beta = cross(w, v) / area,
          gamma = cross(u, w) / area;
        if (area > 0 && beta >= 0 && gamma >= 0 && beta + gamma <= 1) cutFaces.add(t * 4 + k);
      }
    }
    // An edge the blade passes through tears (cells' own edges lie on faces the cut already parts).
    const torn: number[] = [];
    if (count === 0)
      for (let e = 0; e < body.structural; e++) {
        if (body.isEdgeTorn(e)) continue;
        const p = at(c.ea[body.firstEdge + e]!),
          q = at(c.eb[body.firstEdge + e]!);
        if (crossesBlade([p, q, q], blade)) {
          body.tearEdge(e);
          body.tornSeen.add(e);
          torn.push(e);
        }
      }
    return this.announce(body, torn, [], this.splitAfterTear(body, cutFaces));
  }

  /**
   * Slices a tetrahedral solid along a world-space plane, including through its cells.
   * Returns closed fragments with the original material, rest volume, mass and total linear momentum.
   * Use {@link SoftBodies.cutTriangle} for a finite incision.
   */
  cutPlane(body: SoftBody, origin: Vec3, normal: Vec3): SoftTearEvent {
    this.checkSolidCut(body);
    checkVec(origin, 'Cut-plane origin');
    const direction = unitDirection(normal, 'Cut-plane normal');
    const split = this.splitGeometrically(body, (current, cells) => planPlaneCut(current, cells, origin, direction));
    return this.announce(body, [], [], split);
  }

  /**
   * Cuts a tetrahedral solid through the area of a finite world-space triangle.
   * The lips of an internal incision can separate while the solid remains connected at the cut front.
   */
  cutTriangle(body: SoftBody, blade: readonly [Vec3, Vec3, Vec3]): SoftTearEvent {
    this.checkSolidCut(body);
    if (!Array.isArray(blade) || blade.length !== 3)
      throw softError('A finite blade needs three points. Supply the corners of one world-space triangle.');
    for (const point of blade) checkVec(point, 'Blade point');
    const trackFront = body.tensileNucleation !== null || body.coplanarToughness ? true : undefined;
    const split = this.splitGeometrically(body, (current, cells) => planTriangleCut(current, cells, blade, trackFront));
    return this.announce(body, [], [], split);
  }

  private splitGeometrically(
    body: SoftBody,
    plan: (current: Float32Array, cells: Uint32Array) => SlicePlan | null,
    crackedCell?: number,
    automatic = false,
  ): SoftSplit | null {
    return this.transferCutAttachments(body, () =>
      makeCutPieces(this, body, (positions) => new SoftBodyDesc(positions), plan, crackedCell, automatic),
    );
  }

  private openTensileFractures(): void {
    for (const [body, fracture] of [...this.tensileFractures]) {
      if (body.removed || body.asleep) continue;
      if (typeof fracture === 'number') {
        this.nucleateTensileFracture(body, fracture);
        continue;
      }
      const blade = openTensileSeam(fracture, (particle) => body.particlePosition(particle));
      if (!blade || body.tornCells().length > 0) continue;
      const split = this.splitGeometrically(
        body,
        (current, cells) => planTriangleCut(current, cells, blade),
        undefined,
        true,
      );
      if (split) this.announce(body, [], [fracture.cell], split);
    }
  }

  private nucleateTensileFracture(body: SoftBody, threshold: number): void {
    const { first, count } = body.cellRange;
    const toughness = body.coplanarToughness;
    const choose = (): number =>
      (toughness
        ? this.exports.soft_fem_coplanar_fracture(
            first,
            count,
            body.firstParticle,
            body.particles,
            threshold,
            ...toughness,
          )
        : this.exports.soft_fem_tensile_nucleation(first, count, threshold)) >>> 0;
    const initial = choose();
    if (initial === NO_NEIGHBOUR || body.tornCells().length > 0) return;
    const unrepresentable: number[] = [];
    try {
      for (let row = initial; row !== NO_NEIGHBOUR; row = choose()) {
        const axis = new Float64Array(this.exports.memory.buffer, this.exports.soft_fem_fracture_axis(), 3);
        const direction: Vec3 = [axis[0]!, axis[1]!, axis[2]!];
        const cell = row - first;
        const front = TETRA_EDGES[this.exports.soft_fem_fracture_edge() >>> 0];
        const face = this.exports.soft_fem_fracture_face() >>> 0;
        const split = this.splitGeometrically(
          body,
          (current, cells) => planNucleatedCut(current, cells, cell, direction, front, face),
          cell,
          true,
        );
        if (split) {
          this.announce(body, [], [cell], split);
          return;
        }
        // This candidate stays intact. Independently loaded cells may still make a valid cut.
        const flags = this.cellColumns().flags!;
        flags[row] = flags[row]! | UNREPRESENTABLE_CELL;
        unrepresentable.push(row);
      }
    } finally {
      if (!body.removed && unrepresentable.length > 0) {
        const flags = this.cellColumns().flags!;
        for (const row of unrepresentable) flags[row] = flags[row]! & ~UNREPRESENTABLE_CELL;
      }
    }
  }

  /** @internal A body of cells that holds gas keeps its wall whole. */
  checkWhole(body: SoftBody): void {
    if (body.chamber)
      throw softError(
        'A body of cells that holds gas cannot be cut or torn: its wall must stay whole. Use a hollow triangle shell (SoftBodyDesc.volume), which vents and bursts.',
      );
  }

  private checkSolidCut(body: SoftBody): void {
    if (body.removed || !this.bodies.includes(body))
      throw new MargoError('state', 'The cut needs a live solid in this world. Use the SoftBodies that owns the body.');
    this.checkWhole(body);
    if (
      body.numCells() === 0 ||
      body.edgeTotal > 0 ||
      body.cellRange.clusterCount > 0 ||
      body.skin ||
      this.bound.some((item) => item.soft === body)
    )
      throw new MargoError(
        'state',
        'A geometric cut needs a tetrahedral body without springs, clusters, skin or a bound mesh. Use SoftBodyDesc.box or a finite face cut.',
      );
    if (body.tornCells().length > 0)
      throw new MargoError(
        'state',
        'The solid has pending torn cells. Split it at the tear before making a geometric cut.',
      );
  }

  /** @internal Nothing to do after the sync: the particles are read on demand. */
  afterSync(): void {}
  /** @internal */
  bodyRemoved(_body: PhysicsBody): void {
    this.attachments = this.attachments.filter((a) => a.body !== _body);
  }

  /** Removes every soft body and leaves the world. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.physics.detach(this);
    for (const mesh of this.bound) mesh.host.remove();
    this.bound = [];
    for (const body of this.bodies) {
      body.removed = true;
      body.surface?.remove();
      body.surface = null;
      for (const info of body.clusterInfo) if (info.proxy?.valid) this.physics.removeBody(info.proxy);
    }
    this.bodies.length = 0;
    this.tensileFractures.clear();
    this.listeners.clear();
    this.pool?.close();
  }
  [Symbol.dispose](): void {
    this.dispose();
  }
}

/** What a dynamic body's inverse mass and world inverse inertia are, for the kernel to share a contact's correction with it. */
/**
 * The part of a soft step's push `j` on a body that lands at the start of the rigid step. The soft step took the body's centre
 * `D` past where a free body would be; the rigid step adds an impulse `I` at its start and a force `(j - I) / dt` over its `n`
 * substeps, which move a free body by `I dt / m` plus `(j - I) dt (n + 1) / (2 n m)` (semi-implicit Euler, the rigid kernel's
 * integration). Equal to `D` that gives `I = m (D - c dt j / m) / ((1 - c) dt)` with `c = (n + 1) / 2n`. With one substep a force
 * and an impulse move a body alike, and all of it is a force.
 */
function startOfStep(
  body: PhysicsBody,
  c: Columns,
  row: number,
  j: Vec3,
  dt: number,
  gravity: readonly number[],
  hostShare: number,
  softShare: number,
): Vec3 {
  const wm = inverseMass(body)[0]!;
  if (!(1 - hostShare > 1e-6) || !(wm > 0)) return [0, 0, 0];
  const fall = (axis: number): number => gravity[axis]! * c.gs[row]! * dt * dt * softShare,
    // Where the soft step took the centre, past a free body's fall from where it was at the speed it had.
    beyond: Vec3 = [
      c.mx[row]! - (c.m0x[row]! + c.l0x[row]! * dt + fall(0)),
      c.my[row]! - (c.m0y[row]! + c.l0y[row]! * dt + fall(1)),
      c.mz[row]! - (c.m0z[row]! + c.l0z[row]! * dt + fall(2)),
    ],
    split = (1 - hostShare) * dt;
  return [0, 1, 2].map((a) => (beyond[a]! - hostShare * wm * j[a]! * dt) / (split * wm)) as unknown as Vec3;
}

/** The world rotation of a body's principal axes of inertia. */
function inertiaAxes(body: PhysicsBody): [number, number, number, number] {
  const f = body.inertiaFrame,
    r = body.rotation;
  return [
    r[3] * f[0] + r[0] * f[3] + r[1] * f[2] - r[2] * f[1],
    r[3] * f[1] - r[0] * f[2] + r[1] * f[3] + r[2] * f[0],
    r[3] * f[2] + r[0] * f[1] - r[1] * f[0] + r[2] * f[3],
    r[3] * f[3] - r[0] * f[0] - r[1] * f[1] - r[2] * f[2],
  ];
}

function inverseMass(body: PhysicsBody): number[] {
  if (body.type !== 'dynamic' || !(body.mass > 0)) return [0, 0, 0, 0, 0, 0, 0];
  const q = inertiaAxes(body),
    inertia = body.principalInertia,
    out = [1 / body.mass, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 3; k++) {
    if (!(inertia[k]! > 0)) continue;
    const e: Vec3 = [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0],
      a = rotate(q, e),
      w = 1 / inertia[k]!;
    out[1]! += w * a[0] * a[0];
    out[2]! += w * a[0] * a[1];
    out[3]! += w * a[0] * a[2];
    out[4]! += w * a[1] * a[1];
    out[5]! += w * a[1] * a[2];
    out[6]! += w * a[2] * a[2];
  }
  return out;
}

/**
 * The angular impulse (N m s) that changes `body`'s spin by `spin` (rad/s), as the rigid step applies one at its start:
 * through the body's world inertia there, sum of I_k (a_k . spin) a_k over its principal axes a_k. An axis of no inertia
 * (a locked turn) takes none.
 */
function spinImpulse(body: PhysicsBody, spin: Vec3): Vec3 {
  if (spin[0] === 0 && spin[1] === 0 && spin[2] === 0) return [0, 0, 0];
  const q = inertiaAxes(body),
    inertia = body.principalInertia;
  let x = 0,
    y = 0,
    z = 0;
  for (let k = 0; k < 3; k++) {
    if (!(inertia[k]! > 0)) continue;
    const a = rotate(q, [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]),
      along = inertia[k]! * (a[0] * spin[0] + a[1] * spin[1] + a[2] * spin[2]);
    x += along * a[0];
    y += along * a[1];
    z += along * a[2];
  }
  return [x, y, z];
}

/** The columns of the table of rigid bodies a step's contacts meet, one row each, built afresh at the start of every step. */
const COLLIDER_COLUMN =
  /^(c_kind|cx|cy|cz|q[xyzw]|s[xyz]|friction|lv[xyz]|av[xyz]|m[xyz]|j[xyz]|k[xyz]|wm|gs|dom|bmesh|m0[xyz]|l0[xyz]|a0[xyz]|ro[xyz]|ii(xx|xy|xz|yy|yz|zz))$/;

/** Each particle's outward unit normal: the area-weighted sum of its triangles' normals. */
function vertexNormals(body: SoftBody, c: Columns): [number, number, number][] {
  const out: [number, number, number][] = Array.from({ length: body.particles }, () => [0, 0, 0]),
    list = body.triangleList,
    at = (i: number): Vec3 => {
      const row = body.firstParticle + i;
      return [c.x[row]!, c.y[row]!, c.z[row]!];
    };
  for (let t = 0; t < list.length; t += 3) {
    const [a, b, d] = [at(list[t]!), at(list[t + 1]!), at(list[t + 2]!)],
      u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]],
      n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    for (let k = 0; k < 3; k++) {
      const o = out[list[t + k]!]!;
      o[0] += n[0]!;
      o[1] += n[1]!;
      o[2] += n[2]!;
    }
  }
  for (const n of out) {
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    n[0] /= length;
    n[1] /= length;
    n[2] /= length;
  }
  return out;
}

/** A membrane triangle's greater principal stretch: the root of the larger eigenvalue of C = F^T F (soft-kernel membrane.rs). */
function principalStretch(c: Columns, first: number, list: Uint32Array, rest: Float32Array, t: number): number {
  const at = (k: number): Vec3 => {
      const row = first + list[t * 3 + k]!;
      return [c.x[row]!, c.y[row]!, c.z[row]!];
    },
    [a, b, d] = [at(0), at(1), at(2)],
    e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]],
    [m0, m1, m2, m3] = [rest[t * 5]!, rest[t * 5 + 1]!, rest[t * 5 + 2]!, rest[t * 5 + 3]!],
    f0 = [0, 1, 2].map((k) => m0 * e1[k]! + m2 * e2[k]!),
    f1 = [0, 1, 2].map((k) => m1 * e1[k]! + m3 * e2[k]!),
    c00 = f0[0]! * f0[0]! + f0[1]! * f0[1]! + f0[2]! * f0[2]!,
    c11 = f1[0]! * f1[0]! + f1[1]! * f1[1]! + f1[2]! * f1[2]!,
    c01 = f0[0]! * f1[0]! + f0[1]! * f1[1]! + f0[2]! * f1[2]!,
    mean = (c00 + c11) / 2;
  return Math.sqrt(mean + Math.sqrt(((c00 - c11) / 2) ** 2 + c01 * c01));
}

function rowsOf(
  name: string,
  particles: number,
  edges: number,
  bodies: number,
  colliders: number,
  attachments: number,
  volumeTriangles: number,
  faces: number,
  tethers: number,
  skins: number,
): number {
  if (name === 'vtri') return volumeTriangles * 3;
  if (name.startsWith('fc_')) return faces;
  if (/^vb_/.test(name)) return bodies;
  if (name.startsWith('mt_')) return volumeTriangles;
  if (/^at_(p|row|r[xyz])$/.test(name)) return attachments;
  if (/^tt_(p|a|len)$/.test(name)) return tethers;
  if (name.startsWith('sk_')) return skins;
  if (/^(kc|kn[xyz]|kp[xyz]|kv[xyz]|kf|kj|kr)$/.test(name)) return particles * 4;
  if (/^(ea|eb|rest|omega|zeta|lambda|tear|elimit|eflags)$/.test(name)) return edges;
  if (/^(gravity_scale|linear_damping|b_ease|bsleep|b_on|b_omega|b_zeta|b_first|b_count|bq[xyzw])$/.test(name))
    return bodies;
  if (COLLIDER_COLUMN.test(name)) return colliders;
  return particles;
}

/** How a body moves over the coming step: its velocities, linear (of its centre of mass) and angular. */
interface StepMotion {
  readonly linear: readonly number[];
  readonly angular: readonly number[];
}

/**
 * How `body` moves over the coming step of `dt` seconds. A body placed by `setNextPosition` and `setNextRotation` reaches that
 * pose by the step's end, at the velocities that take it there; the velocities it reports are the last step's until the rigid
 * step that follows works them out, so a soft step taken before it carried the body on at its old speed (KB-SOFT-PINCH1: two
 * kinematic bodies that had stopped were met a piece apart as if still closing, and the cloth between them as if crushed).
 */
function stepMotion(body: PhysicsBody, dt: number): StepMotion {
  if (body.type !== 'kinematicPosition' || !(dt > 0))
    return { linear: body.linearVelocity, angular: body.angularVelocity };
  const q = body.rotation,
    qn = body.nextRotation,
    from = body.position,
    to = body.nextPosition,
    c0 = rotate(q, body.centerOfMass),
    c1 = rotate(qn, body.centerOfMass);
  // The turn from the pose to the next one, the shorter way round, as an angular velocity: angle over dt about its axis.
  let d = multiplyQuat(qn, [-q[0]!, -q[1]!, -q[2]!, q[3]!]);
  if (d[3] < 0) d = [-d[0], -d[1], -d[2], -d[3]];
  const s = Math.hypot(d[0], d[1], d[2]),
    k = s > 1e-12 ? (2 * atan2(s, d[3])) / (s * dt) : 2 / dt;
  return {
    linear: [0, 1, 2].map((j) => (to[j]! + c1[j]! - from[j]! - c0[j]!) / dt),
    angular: [d[0] * k, d[1] * k, d[2] * k],
  };
}

/** A contact's surface velocity at `point`, found with `body`'s reported velocities, moved to those of `motion`. */
function movedVelocity(body: PhysicsBody, motion: StepMotion, point: readonly number[], v: readonly number[]): Vec3 {
  if (body.type !== 'kinematicPosition') return [v[0]!, v[1]!, v[2]!];
  const lv = body.linearVelocity,
    av = body.angularVelocity,
    c = body.worldCenterOfMass,
    r = [point[0]! - c[0], point[1]! - c[1], point[2]! - c[2]],
    w = [motion.angular[0]! - av[0], motion.angular[1]! - av[1], motion.angular[2]! - av[2]];
  return [
    v[0]! + motion.linear[0]! - lv[0] + w[1]! * r[2]! - w[2]! * r[1]!,
    v[1]! + motion.linear[1]! - lv[1] + w[2]! * r[0]! - w[0]! * r[2]!,
    v[2]! + motion.linear[2]! - lv[2] + w[0]! * r[1]! - w[1]! * r[0]!,
  ];
}

function rotate(q: readonly number[], v: readonly number[]): Vec3 {
  const [x, y, z, w] = q as [number, number, number, number],
    tx = 2 * (y * v[2]! - z * v[1]!),
    ty = 2 * (z * v[0]! - x * v[2]!),
    tz = 2 * (x * v[1]! - y * v[0]!);
  return [v[0]! + w * tx + (y * tz - z * ty), v[1]! + w * ty + (z * tx - x * tz), v[2]! + w * tz + (x * ty - y * tx)];
}

/** The barycentric weights of `p` in the tetrahedron `a` (they sum to 1; all are non-negative inside it). */
function barycentric(a: [Vec3, Vec3, Vec3, Vec3], p: Vec3): number[] {
  const m = [0, 1, 2].map((r) => [a[1][r]! - a[0][r]!, a[2][r]! - a[0][r]!, a[3][r]! - a[0][r]!]),
    b = [p[0] - a[0][0], p[1] - a[0][1], p[2] - a[0][2]],
    det = (x: number[][]): number =>
      x[0]![0]! * (x[1]![1]! * x[2]![2]! - x[1]![2]! * x[2]![1]!) -
      x[0]![1]! * (x[1]![0]! * x[2]![2]! - x[1]![2]! * x[2]![0]!) +
      x[0]![2]! * (x[1]![0]! * x[2]![1]! - x[1]![1]! * x[2]![0]!),
    d = det(m);
  if (Math.abs(d) < 1e-20) return [1, 0, 0, 0];
  const solve = (column: number): number => det(m.map((row, r) => row.map((v, c) => (c === column ? b[r]! : v)))) / d,
    w1 = solve(0),
    w2 = solve(1),
    w3 = solve(2);
  return [1 - w1 - w2 - w3, w1, w2, w3];
}

// Sails and flags in the wind (AERO-02): the vortex-lattice load on a cloth.
export { SailForce, type SailOptions } from './sail.js';
// Skinned cloth: the skinned mesh a cloth is held to, from a skeleton's joint matrices.
export { type SkinBinding, type SkinnedVertices, skinVertices } from './soft-skinning.js';
export { type SoftVent, type SoftVentOptions, ventFlow, ventStep, ventThrust } from './soft-vent.js';
export { extractRotation, type SoftCue, type SoftGust, type SoftPull, targetPull } from './soft-direct.js';

/**
 * How the faces of a cloth meet the air ({@link SoftBodyDesc.setAerodynamics}). Each face is a thin plate: attached flow
 * (Polhamus's potential and vortex lift) below its stall, separated flow (Lindenburg's flat plate) above it, and skin friction
 * along it.
 */
export interface SoftAerodynamics {
  /**
   * The cloth's span squared over its area, as the air sees it (default 1, a square): it sets the attached lift slope by
   * Helmbold's formula, 2 pi AR / (2 + sqrt(AR^2 + 4)) per radian, and with it the stall. A flag flown from its short side
   * (twice as long as tall) is 0.5; a sail or a banner held by its long side 2 to 6.
   */
  aspectRatio?: number;
  /** The normal-force coefficient of a face square to the air, C_N90 (default 1.17, a square flat plate, Hoerner 1965). */
  drag?: number;
  /** Polhamus's vortex-lift constant K_v (default pi, the limit for a slender plate, whose edges shed the vortices). */
  vortexLift?: number;
  /** The skin-friction coefficient along a face (default 0.004, a turbulent plate). */
  friction?: number;
}

/** @internal A face's air law with its stall worked out. */
export interface AeroLaw {
  readonly aspectRatio: number;
  readonly drag: number;
  readonly vortexLift: number;
  readonly friction: number;
  /** Helmbold's lift slope at the aspect ratio. */
  readonly slope: number;
  /** The angle past which the flow separates: where attached flow's normal force reaches `drag`. */
  readonly stall: number;
  /** sin(stall). */
  readonly stallSine: number;
}

function checkedAero(aero: SoftAerodynamics): AeroLaw {
  const { aspectRatio = 1, drag = 1.17, vortexLift = Math.PI, friction = 0.004 } = aero;
  if (!(aspectRatio > 0 && Number.isFinite(aspectRatio)))
    throw softError(
      `An aspect ratio is a positive number (got ${aspectRatio}); pass one above 0, or leave it unset for 1.`,
    );
  for (const [value, label] of [
    [drag, 'drag'],
    [vortexLift, 'vortexLift'],
    [friction, 'friction'],
  ] as const)
    if (!(value >= 0 && Number.isFinite(value)))
      throw softError(`The ${label} coefficient is 0 or more (got ${value}); pass a finite number of 0 or above.`);
  const slope = (2 * Math.PI * aspectRatio) / (2 + Math.sqrt(aspectRatio * aspectRatio + 4)),
    attached = (sine: number) => slope * sine * Math.sqrt(1 - sine * sine) + vortexLift * sine * sine;
  // The first angle where attached flow's normal force reaches the square plate's: bisection on sin a, from where it rises.
  let low = 0,
    high = 1;
  if (attached(1) < drag) {
    // Attached flow never reaches it (a very small drag coefficient with no vortex lift): it never separates by this rule.
    low = 1;
  } else
    for (let i = 0; i < 60; i++) {
      const mid = (low + high) / 2;
      if (attached(mid) < drag) low = mid;
      else high = mid;
    }
  return {
    aspectRatio,
    drag,
    vortexLift,
    friction,
    slope,
    stall: atan2(low, Math.sqrt(1 - low * low)),
    stallSine: low,
  };
}

/** A face's normal-force coefficient over the sine of the angle the air meets it: finite edge-on, so it can damp. */
/**
 * The integral of max(d, 0) over a triangle, divided by its area, for d linear over it with corner values a, b, c: the mean
 * depth of its wetted part over the whole face. The positive part of a linear function over a triangle is the triangle the
 * zero line cuts off at the corners where it is positive, so with corners sorted a >= b >= c it is (a + b + c) / 3 when
 * c >= 0, a^3 / (3 (a - b)(a - c)) when only a is positive, and (a + b + c) / 3 - c^3 / (3 (c - a)(c - b)) when only c
 * is negative.
 */
function wettedDepth(d0: number, d1: number, d2: number): number {
  let a = d0,
    b = d1,
    c = d2;
  if (a < b) [a, b] = [b, a];
  if (b < c) [b, c] = [c, b];
  if (a < b) [a, b] = [b, a];
  if (c >= 0) return (a + b + c) / 3;
  if (a <= 0) return 0;
  if (b <= 0) return (a * a * a) / (3 * (a - b) * (a - c));
  return (a + b + c) / 3 - (c * c * c) / (3 * (c - a) * (c - b));
}

function plateNormalPerSine(law: AeroLaw, sine: number): number {
  if (sine < law.stallSine) return law.slope * Math.sqrt(1 - sine * sine) + law.vortexLift * sine;
  return law.drag / (0.56 + 0.44 * sine);
}

/** A soft world as {@link SoftBodies.takeSnapshot} took it. */
export interface SoftSnapshot {
  /** The soft kernel's memory. */
  readonly bytes: Uint8Array;
  /** The bodies it held, in order. */
  readonly bodies: readonly SoftBody[];
  /** @internal The world's and each body's own state, copied. */
  readonly state: { readonly world: Record<string, unknown>; readonly bodies: readonly Record<string, unknown>[] };
}

/** What a soft world's snapshot leaves out: the kernel, its views, and the settings and listeners that are the user's. */
const SNAPSHOT_SKIP = new Set([
  'exports',
  'pool',
  'threads',
  'threadRegion',
  'physics',
  'listeners',
  'view',
  'viewBuffer',
  'cellView',
  'cellViewBuffer',
  'disposed',
  'contactHook',
  'wind',
  'water',
  'substeps',
  'iterations',
  'splitOnTear',
  'cellDamping',
  'femLinearTolerance',
  'femMaxLinearIterations',
  'femMaxDenseDofs',
  'airSample',
  'overpressure',
  'bound',
]);

/**
 * A copy of a piece of state for a snapshot: numbers and typed arrays by value, arrays, maps, sets and plain objects copied
 * through, a value with a `clone()` (a material) cloned; anything else (a body, a rigid body, a function) by reference.
 */
function copyState(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) return (value as unknown as { slice(): unknown }).slice();
  if (Array.isArray(value)) return value.map(copyState);
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, copyState(v)]));
  if (value instanceof Set) return new Set([...value].map(copyState));
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = copyState(v);
    return out;
  }
  if (typeof (value as { clone?: unknown }).clone === 'function') return (value as { clone(): unknown }).clone();
  return value;
}

/** One skin limit a particle, from one number or a list, each 0 or more (Infinity: no limit). */
function skinValues(values: number | ArrayLike<number>, particles: number, label: string): Float32Array {
  const out = new Float32Array(particles);
  if (typeof values === 'number') out.fill(values);
  else {
    if (values.length !== particles)
      throw softError(`Give one ${label} a particle: ${particles} values (got ${values.length}).`);
    for (let i = 0; i < particles; i++) out[i] = values[i]!;
  }
  for (let i = 0; i < particles; i++)
    if (!(out[i]! >= 0))
      throw softError(
        `A ${label} is 0 or more metres, Infinity for none (got ${typeof values === 'number' ? values : values[i]} at particle ${i}).`,
      );
  return out;
}

function checkedTethers(stretch: number | null): number | null {
  if (stretch === null) return null;
  if (!(stretch >= 1) || !Number.isFinite(stretch))
    throw softError(
      `A tether's stretch is 1 or more: how far past its rest distance through the cloth a particle may go (got ${stretch}); pass 1 for none, or null for no tethers.`,
    );
  return stretch;
}

/** A binary min-heap of (key, value) pairs, for the shortest paths of the tethers. */
class MinHeap {
  private keys: number[] = [];
  private values: number[] = [];
  get size(): number {
    return this.keys.length;
  }
  push(key: number, value: number): void {
    const { keys, values } = this;
    let i = keys.length;
    keys.push(key);
    values.push(value);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (keys[up]! <= key) break;
      keys[i] = keys[up]!;
      values[i] = values[up]!;
      i = up;
    }
    keys[i] = key;
    values[i] = value;
  }
  pop(): [number, number] {
    const { keys, values } = this,
      top: [number, number] = [keys[0]!, values[0]!],
      lastKey = keys.pop()!,
      lastValue = values.pop()!;
    if (keys.length > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i,
          mk = lastKey;
        if (l < keys.length && keys[l]! < mk) {
          m = l;
          mk = keys[l]!;
        }
        if (r < keys.length && keys[r]! < mk) m = r;
        if (m === i) break;
        keys[i] = keys[m]!;
        values[i] = values[m]!;
        i = m;
      }
      keys[i] = lastKey;
      values[i] = lastValue;
    }
    return top;
  }
}
