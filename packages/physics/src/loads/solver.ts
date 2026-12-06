// Hydrodynamic loads on bodies in the water as a solver of the physics framework (SEA-12): divers, debris, buoys, hoses,
// piles and dolphins. Each step it reads where the bodies are from the rigid solver's `bodies` port and holds them through
// `bodyForces` with the water's loads (morison.ts, shapes.ts):
// - a compact body (a diver, a crate, a buoy) displaces water below a locally horizontal surface. Analytic ellipsoid caps
//   and triangle pressure integration give its buoyancy and righting moment. The body also takes Froude-Krylov force rho V a,
//   Lamb added mass, quadratic drag, rotational strip drag and windage.
// - a member (a pile, a dolphin, a hose segment, a diver's limb) by Morison's equation over its wetted length at two Gauss
//   points, its drag and added mass coefficients from its roughness and Keulegan-Carpenter number (DNV-RP-C205), the
//   tangential drag of Eames, and optionally its vortex shedding by Facchinetti's wake oscillator, the lift 1/4 rho U^2 D
//   C_L0 q across the flow; a member on no body is fixed (a pile) and its load is reported.
// The added mass is held implicitly: (I + A D)(F_held + W) = F + W, with dry mobility D and added inertia A, so a body
// far lighter than the water it moves stays stable. The water's velocity and acceleration come from the sea
// (a `SeaSurface`'s `water`) plus any other flows (a ship's race, a river), the acceleration by a centred difference of the
// pure sample in time.
//
// State: the wake oscillators. Couple it before the rigid solver: `world.couple(['loads', 'rigid'], 'staggered')`.
import { pow } from '@margoengine/math/pinned';
import { invalidLoad } from './errors.js';
import { PLATE_LAW, type PlateLawCoefficients, type PlateLawLoad, plateLaw } from '../falling/plate-law.js';
import type { FlowCell, FlowField, FlowSample, SeaSurface, Wind } from '@margoengine/math/fields';
import { DEFAULT_GRAVITY, gravityMagnitude } from '@margoengine/math/gravity';
import { type HullMesh, type WettedLoads, wettedLoads } from '../seakeeping/wetted.js';
import { regionWords } from '../world/memory.js';
import {
  type Port,
  type RateLevel,
  type Region,
  rateOf,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import {
  BODIES_FIELD,
  BODY_FORCES_FIELD,
  BODY_MOBILITY_FIELD,
  BODY_MOBILITY_WORDS,
  BODY_WORDS,
  bodyRowsOf,
  FORCE_WORDS,
} from '../world/solvers/rigid.js';
import { boxSurface, ellipsoidHydrostatics, meshBuoyancyCentre, meshHydrostatics } from './buoyancy.js';
import {
  analyticOutline,
  BUOYANCY,
  BUOYANCY_CENTRE,
  drawWetted,
  LineSink,
  LOAD,
  type LoadLines,
} from './debug-lines.js';
import { type CapsuleDimensions, capsuleHydrostatics, capsuleInertiaAxes, capsuleVolume } from './capsule.js';
import {
  compactDragArea,
  compactDragGeometry,
  type CompactDragGeometry,
  compactSpinTorque,
  type CompactWindLoad,
  compactWindLoad,
} from './compact-drag.js';
import {
  addCoupledRadiation,
  type CoupledWaveExchange,
  coupledWaveExchange,
  holdCoupledRadiation,
  prepareCoupledRadiation,
  type PreparedCoupledRadiation,
  validateCoupledCentre,
} from './coupled-radiation.js';
import {
  bindLoadsKernel,
  loadsStackTop,
  LOADS_DRAG_INPUT_WORDS,
  LOADS_DRAG_OUTPUT_WORDS,
  LOADS_HYDRO_INPUT_WORDS,
  LOADS_RADIATION_INPUT_WORDS,
  LOADS_WIND_WORDS,
  LOADS_HYDRO_OUTPUT_WORDS,
  LOADS_KERNEL_COUPLED_WORDS,
  LOADS_KERNEL_WORDS,
  loadLoadsBuilds,
  type LoadsBuilds,
  type LoadsKernel,
} from './kernel.js';
import { cylinderCoefficients, tangentialDrag, wakeStep } from './morison.js';
import { memberOrbit } from './oscillatory.js';
import { type LocatedWater, localFlow, localSea } from './origin.js';
import { coupledInertia } from './coupled-radiation.js';
import type { LoadRollDamping } from './floating-roll.js';
import type { NativePhasePool } from '../native-phase-pool.js';
import { prepareCoupledRadiationProfile, type LoadCoupledRadiationProfile } from './radiation-coupled-profile.js';
import { rigidMobilityWords } from './rigid-mobility.js';
import {
  type LoadRadiationMode,
  type LoadRadiationResonance,
  prepareRadiation,
  prepareRadiationResonance,
  type RadiationMode,
  type RadiationResonance,
} from './radiation.js';
import { ellipsoidAddedInertia, ellipsoidAddedMass, equivalentEllipsoid } from './shapes.js';
import { smoothOscillatoryCylinder } from './smooth-cylinder.js';
import { flowAcceleration, waterAcceleration, waterVelocity } from './water.js';

type Vec3 = [number, number, number];
const LOADS_LAYOUT = 1;
/** Sea water's kinematic viscosity at 15 degrees C, m^2/s (DNV-RP-C205 table F-1). */
export const SEA_WATER_VISCOSITY = 1.19e-6;

/** The water a {@link LoadSolver} loads bodies in: its surface's height, its flow and its density. */
export type LoadWater = Pick<SeaSurface, 'elevation' | 'water' | 'density'>;

/** A compact body's shape in its frame, in metres. A capsule's straight section runs along local Y. */
export type LoadShape =
  | { readonly ellipsoid: readonly [number, number, number] }
  | { readonly sphere: number }
  | { readonly box: readonly [number, number, number] }
  | { readonly capsule: { readonly radius: number; readonly halfHeight: number } }
  | { readonly mesh: { readonly vertices: ArrayLike<number>; readonly indices: ArrayLike<number> } };

/** A compact body in the water. */
export interface LoadBody {
  readonly row: number;
  readonly shape: LoadShape;
  /** Where the shape's centre is in the body's frame, m (default the body's origin; a mesh's own centroid when a mesh). */
  readonly centre?: readonly [number, number, number];
  /**
   * The shape's turn in the body's frame about its centre, a unit quaternion [x, y, z, w] (default none): a box, capsule
   * or ellipsoid set at an angle on its body, as a collider's `rotation`. A mesh carries its turn in its vertices.
   */
  readonly rotation?: readonly [number, number, number, number];
  /** Drag coefficients along the shape's three axes. The default follows Reynolds number and shape. */
  readonly drag?: number | readonly [number, number, number];
  /** Scale the independent rotational viscous torque, default 1. */
  readonly spinDrag?: number;
  /**
   * Viscous roll damping about axes through the centre of mass (default none): the eddies shed at the bilges and the
   * skin's friction, Ikeda's components. `floating` fills it from the body's sections ({@link bodyRollDamping}).
   */
  readonly rollDamping?: readonly LoadRollDamping[];
  /** Added mass coefficients along its three axes (default Lamb's for the ellipsoid; 0.25 of the body's mass across for a diver, `0.68` for a cube). */
  readonly addedMass?: readonly [number, number, number];
  /** Rotational added inertia in m² per displaced kilogram, or 'ellipsoid' for Lamb's value. Default zero. */
  readonly addedInertia?: 'ellipsoid' | readonly [number, number, number];
  /** Passive exponential radiation kernels in the principal motions at the rigid centre of mass. Default empty. */
  readonly radiation?: readonly LoadRadiationMode[];
  /** Passive resonant radiation kernels in the principal motions at the rigid centre of mass. Default empty. */
  readonly radiationResonances?: readonly LoadRadiationResonance[];
  /** Optional six-motion radiation at the rigid COM, replacing the principal-axis added inertia and radiation options. */
  readonly coupledRadiation?: LoadCoupledRadiationProfile;
  /** 'surface' integrates incident pressure on a box or closed mesh. Default 'compact' uses a local plane and point acceleration. */
  readonly pressureModel?: 'compact' | 'surface';
  /**
   * A flat plate's lift and turning moment (default none): `true`, or the plate law's coefficients to change
   * ({@link PLATE_LAW}). For a box or ellipsoid whose thinnest axis is the plate's normal, its longest the span and the
   * other the chord. In the chord-normal plane the drag, the circulation's lift and the pitch damping are Andersen,
   * Pesavento and Wang's (J. Fluid Mech. 541, 2005, Eqs. 3.7-3.9, the law `physics/falling` uses), and the body's added
   * masses give the Munk couple and the force of the turning added mass, which together move the centre of pressure
   * with the angle of attack: so a loose plate flutters or tumbles as it sinks instead of sliding along its own plane.
   * Its pitch added inertia defaults to the elliptic section's pi rho span (a^2 - b^2)^2 / 8. The law was fitted at
   * Reynolds numbers of about 100 to 1,000; a ship's hatch cover sinks at about 4 million, where it is extrapolated.
   */
  readonly plate?: boolean | Partial<PlateLawCoefficients>;
  /** The wind's drag coefficient on its emerged area. The default follows Reynolds number and shape. */
  readonly windage?: number;
  /**
   * The water this body floats in, when it is not the solver's `sea` (default the solver's): a body that feeds a wake
   * reads the sea without its own waves (`bodyWakes(...).sea(row, sea)`, `@margoengine/physics/sea`), since its
   * radiation already holds their push on it. Of the solver sea's density.
   */
  readonly sea?: LoadWater;
}

/** A member: a slender cylinder from `from` to `to` (in its body's frame, or the world's when it is on no body). */
export interface LoadMember {
  /** The body row it belongs to (default none: fixed in the world, as a pile). */
  readonly row?: number;
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly diameter: number;
  /** Surface roughness k, m (default 5e-5, new steel; marine growth 5e-3 to 5e-2). */
  readonly roughness?: number;
  /** The dominant wave period in seconds (default 8), or Infinity for steady flow. */
  readonly period?: number;
  /** Use the measured smooth-cylinder interpolation for oscillatory flow. Default 'dnv' uses DNV/White. */
  readonly coefficients?: 'dnv' | 'sarpkaya-1976';
  /** Vortex shedding: Strouhal number and fixed-cylinder lift amplitude (default none; {strouhal: 0.2, lift: 0.3}). */
  readonly vortex?: {
    readonly strouhal?: number;
    readonly lift?: number;
  };
  /** Drive the coherent wake with the rigid midpoint's cross-flow acceleration. Default is free shedding. */
  readonly vortexCoupling?: 'body-acceleration';
}

/**
 * A push placed at a time (film direction): `impulse` N s on the body of `row` in the step whose interval holds `time`,
 * at `point` (world metres from the solver's cell, default the centre of mass), held with the water the body carries
 * like its other loads, so a floating body takes it with its added mass. Placed by the tick, so a replay or a restored
 * snapshot pushes at the same step.
 */
export interface LoadImpulse {
  readonly row: number;
  /** Seconds on the world clock. */
  readonly time: number;
  /** N s, world axes. */
  readonly impulse: readonly [number, number, number];
  readonly point?: readonly [number, number, number];
}

/** What a {@link LoadSolver} is made from. */
export interface LoadParams {
  /**
   * The water's surface and motion: a `SeaSurface` (a SpectralSea, a NonlinearSea), or any `{elevation(x, z, t), water,
   * density}` (a flood: `{elevation: (x, z) => shallow.sample(x, z).surface, water: shallow.flow, density: 1000}`).
   */
  readonly sea: LoadWater;
  /** More water moving: currents, a ship's race (`ShipSolver.water`), a river (default none). */
  readonly flows?: readonly FlowField[];
  /** The wind, for the windage of floating bodies (default still air). */
  readonly wind?: Wind;
  readonly bodies?: readonly LoadBody[];
  readonly members?: readonly LoadMember[];
  /** The water's kinematic viscosity, m^2/s (default 1.19e-6). */
  readonly viscosity?: number;
  /** Metres per PhysicsWorld origin cell, default 4096. Match the containing world when it uses another cell size. */
  readonly cellSize?: number;
  /** Body rows its `bodyForces` port covers. Omit to use the world's rigid body capacity. */
  readonly capacity?: number;
  readonly level?: RateLevel;
  /** Pushes placed at times (default none). */
  readonly impulses?: readonly LoadImpulse[];
}

interface BodyRuntime {
  readonly spec: LoadBody;
  /** The water the body reads: its own `sea`, or the solver's. */
  readonly sea: LocatedWater;
  readonly axes: Vec3;
  /** The shape's axes in the body's frame (rows). */
  readonly frame: [Vec3, Vec3, Vec3];
  readonly centre: Vec3;
  readonly volume: number;
  readonly addedMass: Vec3;
  readonly addedInertia: Vec3;
  readonly radiation: readonly RadiationMode[];
  readonly resonances: readonly RadiationResonance[];
  readonly coupledRadiation: PreparedCoupledRadiation | undefined;
  /** The memory's words before this step's update, whether the step updated them, and the settled step's account. */
  readonly waves:
    | { readonly before: Float64Array; updated: boolean; settled: boolean; readonly exchange: CoupledWaveExchange }
    | undefined;
  /** The largest translational added mass a cubic metre under water, kg/m³; 0 for a body that carries no water. */
  readonly carriedScale: number;
  /** Viscous roll damping: the axis, the eddy coefficient, the linear friction coefficient and the reference wet share. */
  readonly roll: readonly { axis: Vec3; eddy: number; linear: number; immersion: number }[];
  readonly dragGeometry: CompactDragGeometry;
  readonly sphere: boolean;
  /** A box's exact half extents, also used for its vertical support. */
  readonly box: Vec3 | undefined;
  readonly capsule: CapsuleDimensions | undefined;
  /** Body-local pressure integration surface relative to the geometric centre. */
  readonly mesh: HullMesh | undefined;
  /** The largest waterplane the shape can show in any attitude, m², for the step's stiffness bound. */
  readonly waterplane: number;
  /** A plate body's law: its coefficients, the shape axes of its chord, normal and span, its semi-chord and span. */
  readonly plate:
    | {
        readonly law: PlateLawCoefficients;
        readonly chord: number;
        readonly normal: number;
        readonly span: number;
        readonly semiChord: number;
        readonly length: number;
        readonly load: PlateLawLoad;
        last: { angleOfAttack: number; lift: number; centreOfPressure: number; power: number };
      }
    | undefined;
  /** What the last step found, for {@link LoadSolver.bodyLoad} and {@link LoadSolver.debugRender}. */
  readonly last: LastLoad;
  /** A closed surface to draw an analytic shape with, body frame about its centre (made on first draw). */
  outline?: HullMesh;
  /** The step's pose, when the native hydrostatics took it ahead of the body's turn. */
  pose?: BodyPose | undefined;
  /** The body's first row in the native hydrostatics batch this step (-1: none); its lifted row follows it. */
  nativeRow: number;
  /** Whether the native batch holds the lifted row the carried water's gradient reads. */
  nativeLifted: boolean;
  /** The body's row in the native drag batch this step (-1: none), and the water's velocity it was taken with. */
  dragRow: number;
  dragFlow: Vec3;
  /** The body's row in the native windage batch this step (-1: none). */
  windRow: number;
  /** The body's row in the native radiation batch this step (-1: none). */
  radiationRow: number;
  /** The body's first word in the native radiation's mode table and in its output. */
  radiationTable: number;
  radiationOutput: number;
  /** A mesh body's vertices (f64) and indices (u32) in the world's memory, for the native hydrostatics. */
  nativeMesh?: { vertices: Region; indices: Region; vertexCount: number; indexCount: number };
}

/** The pose and loads of a compact body at the last step, in the solver's origin cell. */
interface LastLoad {
  active: boolean;
  time: number;
  submerged: number;
  centre: Vec3;
  rotation: [number, number, number, number];
  /** Water height above the shape's centre at the centre, m. */
  depth: number;
  /** The centre of buoyancy from the centre, world axes (analytic shapes; NaN for meshes until asked). */
  offset: Vec3;
  buoyancy: Vec3;
  force: Vec3;
}

/** What the water did to a compact body at the last step: {@link LoadSolver.bodyLoad}. World axes, the solver's origin cell. */
export interface BodyLoad {
  /** Whether the body was in the last step (false before the first step or while its row is empty). */
  readonly active: boolean;
  /** Displaced volume, m^3. */
  readonly submerged: number;
  /** Displaced fraction of the shape's volume, 0 to 1. */
  readonly wet: number;
  /** The shape's centre, m. */
  readonly centre: Vec3;
  /** The centroid of the displaced volume below the local water plane, m (the shape's centre when dry). */
  readonly centreOfBuoyancy: Vec3;
  /** The water's height above the shape's centre at the centre, m: the draft reference of the local plane. */
  readonly depth: number;
  /** Buoyancy, N: rho g V up, or the integrated pressure with `pressureModel: 'surface'`. */
  readonly buoyancy: Vec3;
  /**
   * The water's other loads before the added-mass hold, N, through the shape's centre: Froude-Krylov, the water's
   * acceleration on the added mass, drag and windage.
   */
  readonly force: Vec3;
  /** A plate body's law at the last step ({@link LoadBody.plate}). */
  readonly plate?: PlateLoad;
  /** What the body and its own waves traded, for a body with coupled radiation (`floating`'s default). */
  readonly waves?: BodyWaves;
}

/** What the plate law did at the last step, in the plate's chord-normal plane. */
export interface PlateLoad {
  /** The angle of attack of the plate's velocity through the water, rad, in [-pi/2, pi/2]. */
  readonly angleOfAttack: number;
  /** The circulation's lift, N, across the relative velocity. */
  readonly lift: number;
  /**
   * Where the turning moment puts the normal force, m along the chord from the centre: the Munk couple and the turning
   * added mass's moment over the normal force (0 when the normal force is 0).
   */
  readonly centreOfPressure: number;
  /** The rate of work of the plate's drag and pitch damping on the body, W (never above 0). */
  readonly power: number;
}

/**
 * The energy and momentum a floating body traded with the sea through its own waves (its coupled radiation memory) over
 * the settled step: the step before the last, whose end velocity the rigid step fixed after the loads were taken.
 * `given` = (held now - held a step before) + `radiated`, exactly: the waves' energy is accounted, and `radiated` is
 * never negative (the memory is passive). The sea's own work on the body (buoyancy, Froude-Krylov, drag) is the rest of
 * the body's energy change; over whole periods of a steady swell a free body gives back as much as it takes.
 */
export interface BodyWaves {
  /** Whether the last step settled one: false while the body is out of the step (the rest is then 0). */
  readonly settled: boolean;
  /** Work the body did making its waves over the settled step, J (the radiation load's work, sign reversed). */
  readonly given: number;
  /** Of it and of the energy the waves held, what left for the open sea over the step, J. */
  readonly radiated: number;
  /** The energy held in the waves near the body at the settled step's end, J. */
  readonly held: number;
  /** The waves' load on the body over the settled step, N: the sea took the opposite impulse, `-force` dt. */
  readonly force: Vec3;
  /** Its moment about the centre of mass, N m. */
  readonly torque: Vec3;
}

/** What {@link LoadSolver.debugRender} draws; every field has a default. */
export interface LoadDebugOptions {
  /** The shape's edges below the water, blue (default true). */
  readonly submerged?: boolean;
  /** Where the water's surface cuts the shape, white (default true). */
  readonly waterline?: boolean;
  /** A cross at the centre of buoyancy, magenta (default true). */
  readonly centreOfBuoyancy?: boolean;
  /** Buoyancy from the centre of buoyancy, cyan, and the other loads from the shape's centre, orange (default true). */
  readonly forces?: boolean;
  /**
   * Arrow length in metres per newton (default: each body's own, so its full-immersion buoyancy draws as long as the
   * cube root of its volume times 2).
   */
  readonly forceScale?: number;
}

interface BodyLoads {
  mass: number;
  force: Vec3;
  torque: Vec3;
  added: Float64Array;
  rotational?: Float64Array;
  coupled?: Float64Array;
  /** The carried water's draft-gradient loads, closed on the end-of-step velocity before the hold. */
  rates?: CarriedRate[];
}

/** {@link LoadSolver.poseOf}: the step's start pose and the pose the displaced water is taken at (h-). */
interface BodyPose {
  readonly q: [number, number, number, number];
  readonly cm: Vec3;
  readonly v: Vec3;
  readonly w: Vec3;
  readonly mass: number;
  readonly centre: Vec3;
  readonly axesWorld: [Vec3, Vec3, Vec3];
  readonly surface: number;
  readonly depth: number;
  readonly hq: [number, number, number, number];
  readonly hcm: Vec3;
  readonly hcentre: Vec3;
  readonly haxes: [Vec3, Vec3, Vec3];
  readonly half: number;
  readonly hdepth: number;
}

/**
 * One compact body's carried water as its draft changes: its added inertia a cubic metre under water (6 by 6, world
 * axes about the centre of mass), the gradient of its submerged volume over its pose, and the water's velocity.
 */
interface CarriedRate {
  readonly inertia: Float64Array;
  readonly gradient: Float64Array;
  readonly flow: Vec3;
}

/**
 * The share of a row's inertia its carried water may change by in one step and still be taken as reversible. Past it
 * the step does not resolve the entry or the exit and the irreversible branch is taken (see `carry`).
 */
const CARRIED_STEP = 0.1;

/** A member's load from the last step, world axes: force, N, at its middle, and its wake's lift coefficient. */
export interface MemberLoad {
  force: Vec3;
  lift: number;
}

/** Options for reading a rigid body's mobility. */
export interface LoadSolverOptions {
  /** Read effective mobility when the rigid solver publishes it (default true). Disable for snapshots from before this read was added. */
  readonly readMobility?: boolean;
}

/** The water's loads on bodies and members. `id` is `'loads'` by default. */
export class LoadSolver implements Solver<LoadParams> {
  /** Create a solver that holds body wrenches in one optional Rust/SIMD batch. */
  static async load({
    id = 'loads',
    signal,
    readMobility,
    threads = 1,
  }: LoadSolverOptions & {
    readonly id?: string;
    readonly signal?: AbortSignal;
    /**
     * Threads for the hydrostatics of many bodies, the caller included (default 1, at most 8). More than one needs
     * shared world memory (`worldMemory(true)`) and an agent that can block (Node, or a cross-origin-isolated
     * worker). Every count gives the same bits: each body is one row, and the rows are split, never a body.
     */
    readonly threads?: number;
  } = {}): Promise<LoadSolver> {
    if (!Number.isSafeInteger(threads) || threads < 1 || threads > 8)
      throw invalidLoad('Choose a whole number of loads threads from 1 to 8.');
    const solver = new LoadSolver(id, { readMobility });
    solver.builds = await loadLoadsBuilds(signal);
    if (threads > 1) {
      if (!solver.builds.shared) throw invalidLoad('Use a shared-memory runtime for loads threads, or threads: 1.');
      const { createNativePhasePool } = await import('../native-phase-pool.js');
      solver.pool = await createNativePhasePool(threads, {
        subject: 'Loads',
        phaseExport: 'loads_thread_phase',
        phase: 'hydrostatics',
        signal,
      });
    }
    return solver;
  }

  /** Closes the solver's worker threads, after it is taken out of its world. */
  [Symbol.dispose](): void {
    this.pool?.close();
  }

  private readonly id: string;
  private readonly readMobility: boolean;
  private host!: SolverHost;
  private level: RateLevel = 0;
  private g = 9.81;
  private nu = SEA_WATER_VISCOSITY;
  /** The water of the body being loaded; the solver's own (`shared`) between bodies and for members. */
  private sea!: LocatedWater;
  private shared!: LocatedWater;
  private flows: readonly FlowField[] = [];
  private wind: Wind | undefined;
  private bodies: BodyRuntime[] = [];
  private impulses: readonly LoadImpulse[] = [];
  private members: readonly LoadMember[] = [];
  private memberLoads: MemberLoad[] = [];
  private forces!: Region;
  private wakes!: Region;
  private wakeMotion: Region | undefined;
  private history: Region | undefined;
  /** Each compact body's submerged volume at the last step, with a flag that it is known: two words a body. */
  private carried: Region | undefined;
  private readonly gradientLoads: WettedLoads = { force: [0, 0, 0], torque: [0, 0, 0], area: 0 };
  private hasCoupledRadiation = false;
  private builds: LoadsBuilds | undefined;
  private native: { kernel: LoadsKernel; scratch: Region } | undefined;
  private heldBodies = 0;
  private batchCalls = 0;
  private hydroRows = 0;
  private hydroTriangles = 0;
  /** Packed inputs and outputs of the native hydrostatics: two rows a compact body. */
  private hydro: { input: Region; output: Region; job?: Region } | undefined;
  /** Packed inputs and outputs of the native drag: one row a wet compact body. */
  private drag: { input: Region; output: Region } | undefined;
  private dragRows = 0;
  /** The native windage's rows, one a body in the wind, and each thread's scratch for a mesh's silhouette. */
  private windage: { rows: Region; scratch: Region; scratchBytes: number } | undefined;
  private windRows = 0;
  private windSilhouettes = 0;
  private windRounds = 0;
  private windLeft = 0;
  private windHeights = 0;
  /** The native drag refused a row this step: the TypeScript path takes the step's drag and raises the coded error. */
  private dragRefused = false;
  /**
   * The native radiation memory: a row a body with memory, the bodies' modes (packed once), and each mode's load
   * and inertia of the step. The kernel advances the `radiation` state region itself.
   */
  private radiationBatch: { input: Region; table: Region; output: Region } | undefined;
  private radiationRows = 0;
  private radiationModes = 0;
  private pool: NativePhasePool | undefined;
  private cell: [number, number, number] = [0, 0, 0];
  private sampleCell: FlowCell = [0, 0, 0];
  private cellSize = 4096;
  private readonly sample: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };
  private readonly hydrostatic: WettedLoads = { force: [0, 0, 0], torque: [0, 0, 0], area: 0 };
  private readonly pressure: WettedLoads = { force: [0, 0, 0], torque: [0, 0, 0], area: 0 };

  constructor(id = 'loads', { readMobility = true }: LoadSolverOptions = {}) {
    this.id = id;
    this.readMobility = readMobility;
  }

  /** Counts from the last step. Native workspace size remains fixed for the world's row capacity. */
  workCounts(): {
    readonly heldBodies: number;
    readonly batchCalls: number;
    readonly scratchBytes: number;
    /** Rows and mesh triangles the native hydrostatics batch took in the last step (0 on the TypeScript path). */
    readonly hydrostaticRows: number;
    readonly hydrostaticTriangles: number;
    /** The rows each thread took, the caller first: rows split evenly in order (one entry without threads). */
    readonly hydrostaticShares: readonly number[];
    /** Rows the native drag batch took in the last step, one a wet compact body (0 on the TypeScript path). */
    readonly dragRows: number;
    /** The drag rows each thread took, the caller first, split as the hydrostatic rows are. */
    readonly dragShares: readonly number[];
    /**
     * The native windage of the last step (0 on the TypeScript path): its rows, one a body in the wind; the
     * silhouettes taken (one to four a row, as the relative wind turns); the kernel's rounds (five at most, the air
     * sampled between them); and the rows left to the TypeScript path (a mesh beyond the scratch, or a row it refuses).
     */
    readonly windRows: number;
    readonly windSilhouettes: number;
    readonly windRounds: number;
    readonly windLeft: number;
    /** The heights the meshes' silhouettes were cut at in the last step: the work of the unions of their triangles. */
    readonly windHeights: number;
    /**
     * The native radiation memory of the last step (0 on the TypeScript path): its rows, one a body with memory in
     * the step; the modes advanced (exponential, resonant and coupled); and the rows each thread took, the caller
     * first. A body's modes stay on one thread.
     */
    readonly radiationRows: number;
    readonly radiationModes: number;
    readonly radiationShares: readonly number[];
  } {
    const parts = this.pool?.count ?? 1,
      shares = (rows: number) =>
        Array.from(
          { length: parts },
          (_, part) => Math.floor(((part + 1) * rows) / parts) - Math.floor((part * rows) / parts),
        );
    return {
      heldBodies: this.heldBodies,
      batchCalls: this.batchCalls,
      hydrostaticRows: this.hydroRows,
      hydrostaticTriangles: this.hydroTriangles,
      hydrostaticShares: shares(this.hydroRows),
      dragRows: this.dragRows,
      dragShares: shares(this.dragRows),
      windRows: this.windRows,
      windSilhouettes: this.windSilhouettes,
      windRounds: this.windRounds,
      windLeft: this.windLeft,
      windHeights: this.windHeights,
      radiationRows: this.radiationRows,
      radiationModes: this.radiationModes,
      radiationShares: shares(this.radiationRows),
      scratchBytes: this.native?.scratch.byteLength ?? 0,
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [
        { field: BODIES_FIELD, access: 'read' },
        ...(this.readMobility ? [{ field: BODY_MOBILITY_FIELD, access: 'read' as const, optional: true }] : []),
        { field: BODY_FORCES_FIELD, access: 'accumulate' },
      ],
      rate: this.level,
      stableRate: () => this.level,
    };
  }

  init(host: SolverHost, params: LoadParams): void {
    const {
      sea,
      flows = [],
      wind,
      bodies = [],
      members = [],
      viscosity = SEA_WATER_VISCOSITY,
      cellSize = 4096,
      level = 0,
    } = params ?? ({} as LoadParams);
    if (!sea || typeof sea.elevation !== 'function' || typeof sea.water?.sample !== 'function')
      throw invalidLoad(
        'Loads in the water need the water: pass {sea}, a SeaSurface (a SpectralSea or NonlinearSea) or {elevation, water, density}.',
      );
    if (!(sea.density > 0 && Number.isFinite(sea.density)))
      throw invalidLoad('Invalid water density for hydrodynamic loads; pass positive finite kg/m³.');
    if (!(viscosity > 0 && Number.isFinite(viscosity)))
      throw invalidLoad(`A kinematic viscosity is finite m^2/s above 0 (got ${viscosity}); pass one, or 1.19e-6.`);
    if (!(Number.isInteger(level) && level >= 0 && level <= 7))
      throw invalidLoad(`A rate level is a whole number from 0 to 7 (got ${level}); pass one.`);
    if (!(Number.isFinite(cellSize) && cellSize > 0))
      throw invalidLoad('Invalid hydrodynamic origin cell size; use the positive length in metres from PhysicsWorld.');
    this.host = host;
    this.g = gravityMagnitude(host.gravity ?? DEFAULT_GRAVITY);
    this.cellSize = cellSize;
    const offsetOf = (cell: FlowCell) => this.offsetOf(cell);
    this.sea = this.shared = localSea(sea, offsetOf);
    this.flows = flows.map((flow) => localFlow(flow, offsetOf));
    this.wind = wind && localFlow(wind, offsetOf);
    this.nu = viscosity;
    this.level = level as RateLevel;
    const impulses = params.impulses ?? [];
    if (
      !Array.isArray(impulses) ||
      !impulses.every(
        (p) =>
          Number.isInteger(p?.row) &&
          p.row >= 0 &&
          Number.isFinite(p.time) &&
          p.time >= 0 &&
          Array.isArray(p.impulse) &&
          p.impulse.length === 3 &&
          p.impulse.every(Number.isFinite) &&
          (p.point === undefined || (Array.isArray(p.point) && p.point.length === 3 && p.point.every(Number.isFinite))),
      )
    )
      throw invalidLoad(
        'Invalid placed impulse; give {row, time, impulse: [x, y, z], point?} with a body row, seconds from 0 and N s.',
      );
    this.impulses = impulses.map((p) => ({
      row: p.row,
      time: p.time,
      impulse: [p.impulse[0], p.impulse[1], p.impulse[2]] as const,
      ...(p.point && { point: [p.point[0], p.point[1], p.point[2]] as const }),
    }));
    const rows: number[] = [];
    let radiationWords = 1;
    const dt = 1 / rateOf(this.level);
    this.bodies = bodies.map((spec) => {
      if (!(Number.isInteger(spec?.row) && spec.row >= 0))
        throw invalidLoad(`A body's row is a whole number, 0 or more (got ${spec?.row}); pass the body's row.`);
      rows.push(spec.row);
      let coupled: PreparedCoupledRadiation | undefined;
      if (spec.coupledRadiation !== undefined) {
        if (
          spec.addedMass !== undefined ||
          spec.addedInertia !== undefined ||
          spec.radiation !== undefined ||
          spec.radiationResonances !== undefined
        )
          throw invalidLoad(
            'Coupled radiation already includes water inertia and memory; supply only coupledRadiation.',
          );
        const profile = prepareCoupledRadiationProfile(spec.coupledRadiation);
        if (profile.density !== sea.density)
          throw invalidLoad(
            'Coupled radiation density differs from the water; generate the profile using sea.density.',
          );
        coupled = prepareCoupledRadiation(profile, dt, radiationWords);
        radiationWords += coupled.words;
      }
      if (spec.radiation !== undefined && !Array.isArray(spec.radiation))
        throw invalidLoad('Invalid radiation modes; supply an array of axis, strength and decayTime records.');
      const modes = (spec.radiation ?? []).map((mode) => {
        const prepared = prepareRadiation(mode, dt, radiationWords);
        radiationWords += 2;
        return prepared;
      });
      if (spec.radiationResonances !== undefined && !Array.isArray(spec.radiationResonances))
        throw invalidLoad(
          'Invalid radiation resonances; supply an array of axis, frequency, decayRate and strength records.',
        );
      const resonances = (spec.radiationResonances ?? []).map((mode) => {
        const prepared = prepareRadiationResonance(mode, dt, radiationWords);
        radiationWords += 3;
        return prepared;
      });
      const own = spec.sea;
      if (own !== undefined) {
        if (
          typeof own?.elevation !== 'function' ||
          typeof own.water?.sample !== 'function' ||
          own.density !== sea.density
        )
          throw invalidLoad(
            "Invalid water for a body; pass its sea as {elevation, water, density} of the solver sea's density, or leave it out.",
          );
        this.sea = localSea(own, offsetOf);
      }
      const prepared = this.prepare(spec, modes, resonances, coupled);
      this.sea = this.shared;
      return prepared;
    });
    this.hasCoupledRadiation = this.bodies.some((body) => body.coupledRadiation !== undefined);
    for (const m of members) {
      if (
        !(
          m?.diameter > 0 &&
          Number.isFinite(m.diameter) &&
          m.from?.length === 3 &&
          m.to?.length === 3 &&
          [...m.from, ...m.to].every(Number.isFinite)
        )
      )
        throw invalidLoad(
          'A member is {from: [x, y, z], to: [x, y, z], diameter} in metres, its diameter above 0; pass them.',
        );
      if (m.row !== undefined) {
        if (!(Number.isInteger(m.row) && m.row >= 0))
          throw invalidLoad(
            `A member's row is a whole number, 0 or more, or none for a fixed pile (got ${m.row}); pass one.`,
          );
        rows.push(m.row);
      }
      if (m.period !== undefined && !(m.period > 0))
        throw invalidLoad('Invalid member wave period; pass positive seconds, or Infinity for steady flow.');
      if (m.roughness !== undefined && !(m.roughness >= 0 && Number.isFinite(m.roughness)))
        throw invalidLoad('Invalid member roughness; pass a finite nonnegative roughness in metres.');
      if (m.coefficients !== undefined && m.coefficients !== 'dnv' && m.coefficients !== 'sarpkaya-1976')
        throw invalidLoad("Invalid member coefficient model; choose 'dnv' or 'sarpkaya-1976'.");
      if (m.coefficients === 'sarpkaya-1976' && m.roughness !== undefined && m.roughness !== 0)
        throw invalidLoad(
          "The 'sarpkaya-1976' member model needs a smooth cylinder; set roughness to 0 or select 'dnv'.",
        );
      if (m.vortexCoupling !== undefined) {
        const { strouhal = 0.2, lift = 0.3 } = m.vortex ?? {};
        if (
          m.vortexCoupling !== 'body-acceleration' ||
          m.row === undefined ||
          !m.from.some((value, axis) => value !== m.to[axis]) ||
          !(strouhal > 0 && Number.isFinite(strouhal) && lift >= 0 && Number.isFinite(lift))
        )
          throw invalidLoad(
            'Use body-acceleration vortex coupling on a finite-length rigid member with positive Strouhal number and nonnegative lift.',
          );
      }
    }
    this.members = members;
    this.memberLoads = members.map(() => ({ force: [0, 0, 0], lift: 0 }));
    const capacity = rows.length > 0 ? bodyRowsOf(host, this.id, rows) : (params.capacity ?? 0);
    if (
      !Number.isSafeInteger(capacity) ||
      capacity < 0 ||
      (params.capacity !== undefined && params.capacity !== capacity)
    )
      throw invalidLoad('Invalid hydrodynamic force capacity; omit capacity to use the world body rows.');
    this.forces = host.allocate('forces', Math.max(1, capacity) * FORCE_WORDS * 8, 'f64', LOADS_LAYOUT);
    this.wakes = host.allocate('wakes', Math.max(1, members.length) * 2 * 8, 'f64', LOADS_LAYOUT);
    if (members.some((member) => member.vortexCoupling === 'body-acceleration'))
      this.wakeMotion = host.allocate('wake-motion', members.length * 4 * 8, 'f64', LOADS_LAYOUT);
    if (radiationWords > 1) this.history = host.allocate('radiation', radiationWords * 8, 'f64', LOADS_LAYOUT);
    if (this.bodies.some((b) => b.carriedScale > 0))
      this.carried = host.allocate('carried', this.bodies.length * 2 * 8, 'f64', LOADS_LAYOUT);
    if (this.builds) {
      const kernel = bindLoadsKernel(host, this.builds);
      const stride = this.hasCoupledRadiation ? LOADS_KERNEL_COUPLED_WORDS : LOADS_KERNEL_WORDS;
      const scratch = host.allocate('held-wrench-scratch', Math.max(1, capacity) * stride * 8, 'f64', LOADS_LAYOUT);
      this.native = { kernel, scratch };
      // Each mesh body's surface in the world's memory, and two rows a body: its pose and the pose a sea a little higher.
      for (const b of this.bodies) {
        if (!b.mesh || b.spec.pressureModel === 'surface') continue;
        const vertices = host.allocate(
            `mesh-vertices-${b.spec.row}-${this.bodies.indexOf(b)}`,
            b.mesh.vertices.length * 8,
            'f64',
            LOADS_LAYOUT,
          ),
          indices = host.allocate(
            `mesh-indices-${b.spec.row}-${this.bodies.indexOf(b)}`,
            Math.max(1, b.mesh.indices.length) * 4,
            'u32',
            LOADS_LAYOUT,
          );
        (regionWords(host.memory, vertices) as Float64Array).set(b.mesh.vertices);
        (regionWords(host.memory, indices) as Uint32Array).set(b.mesh.indices);
        b.nativeMesh = {
          vertices,
          indices,
          vertexCount: b.mesh.vertices.length / 3,
          indexCount: b.mesh.indices.length,
        };
      }
      const rows = Math.max(1, 2 * this.bodies.length);
      this.hydro = {
        input: host.allocate('hydrostatics-input', rows * LOADS_HYDRO_INPUT_WORDS * 8, 'f64', LOADS_LAYOUT),
        output: host.allocate('hydrostatics-output', rows * LOADS_HYDRO_OUTPUT_WORDS * 8, 'f64', LOADS_LAYOUT),
      };
      const dragRows = Math.max(1, this.bodies.length);
      this.drag = {
        input: host.allocate('drag-input', dragRows * LOADS_DRAG_INPUT_WORDS * 8, 'f64', LOADS_LAYOUT),
        output: host.allocate('drag-output', dragRows * LOADS_DRAG_OUTPUT_WORDS * 8, 'f64', LOADS_LAYOUT),
      };
      if (this.wind) {
        // A thread's scratch holds the largest mesh's projected points, its triangles' edges and intervals, and the
        // heights its edges cross at: every crossing of a small mesh, 256 a triangle of a large one (a 64-sided cylinder
        // takes about 40 a triangle; a mesh that needs more is left to the TypeScript path and counted).
        let vertices = 8,
          triangles = 12;
        for (const b of this.bodies) {
          vertices = Math.max(vertices, b.nativeMesh?.vertexCount ?? 0);
          triangles = Math.max(triangles, (b.nativeMesh?.indexCount ?? 0) / 3);
        }
        const edges = 3 * triangles,
          heights = Math.min((edges * edges) / 2, 256 * triangles + 4096),
          scratchBytes = 8 * Math.ceil((4096 + 64 * vertices + 512 * triangles + 16 * heights) / 8);
        this.windage = {
          rows: host.allocate('wind-rows', dragRows * LOADS_WIND_WORDS * 8, 'f64', LOADS_LAYOUT),
          scratch: host.allocate('wind-scratch', (this.pool?.count ?? 1) * scratchBytes, 'f64', LOADS_LAYOUT),
          scratchBytes,
        };
      }
      if (this.history) {
        // The modes never change: a coupled body's infinite-frequency mass and modes, then its exponentials and
        // resonances, 12 words a mode (loads-kernel/src/radiation.rs).
        let tableWords = 0,
          outputWords = 0;
        for (const b of this.bodies) {
          const coupled = b.coupledRadiation,
            principal = b.radiation.length + b.resonances.length;
          b.radiationTable = tableWords;
          b.radiationOutput = outputWords;
          tableWords += (coupled ? 36 + 12 * coupled.modes.length : 0) + 12 * principal;
          outputWords += (coupled ? 21 + 8 * coupled.modes.length : 0) + 2 * principal;
        }
        this.radiationBatch = {
          input: host.allocate('radiation-input', dragRows * LOADS_RADIATION_INPUT_WORDS * 8, 'f64', LOADS_LAYOUT),
          table: host.allocate('radiation-table', Math.max(1, tableWords) * 8, 'f64', LOADS_LAYOUT),
          output: host.allocate('radiation-output', Math.max(1, outputWords) * 8, 'f64', LOADS_LAYOUT),
        };
        const table = regionWords(host.memory, this.radiationBatch.table) as Float64Array;
        for (const b of this.bodies) {
          let at = b.radiationTable;
          const coupled = b.coupledRadiation;
          if (coupled) {
            table.set(coupled.infiniteMass, at);
            at += 36;
            for (const mode of coupled.modes) {
              table.set([0, mode.index, mode.inverse, mode.stiffnessTime, mode.strength, 0, ...mode.direction], at);
              at += 12;
            }
          }
          for (const mode of b.radiation) {
            table.set([mode.axis, mode.index, mode.decay, mode.integral, mode.strength], at);
            at += 12;
          }
          for (const mode of b.resonances) {
            table.set([mode.axis, mode.index, mode.inverse, mode.stiffnessTime, mode.strength], at);
            at += 12;
          }
        }
      }
      if (this.pool) {
        if (!(host.memory.buffer instanceof SharedArrayBuffer))
          throw invalidLoad('Use worldMemory(true) for loads threads, or threads: 1.');
        // Three u32 words a stage for the hydrostatics, then the drag; four for the wind; eight for the radiation.
        const job = host.allocate('hydrostatics-job', 72, 'u32', LOADS_LAYOUT),
          control = host.allocate('hydrostatics-control', this.pool.controlWords * 4, 'i32', LOADS_LAYOUT),
          stackTops = Array.from({ length: this.pool.count - 1 }, (_, part) =>
            loadsStackTop(host, `loads-worker-stack-${part + 1}`),
          );
        this.hydro.job = job;
        this.pool.init({
          module: this.builds.shared!,
          memory: host.memory,
          job: job.byteOffset,
          control: control.byteOffset,
          stackTops,
        });
      }
    }
    // The wake oscillators start at the free van der Pol cycle's amplitude, q = 2.
    const wakes = regionWords(host.memory, this.wakes) as Float64Array;
    for (let i = 0; i < members.length; i++) wakes[2 * i] = 2;
  }

  /**
   * A plate body's law in its chord-normal plane (KB-LOADS-PLATEFALL1): the drag, lift and pitch damping of the plate law,
   * the drag and damping held at the end-of-step velocity as the compact drag is, and from the added masses A the Munk
   * couple (A v) x v and the turning added mass's force -(w x (A v) - A (w x v)), v the body's velocity through the water.
   * Those two terms are Kirchhoff's for a body in potential flow (Lamb, "Hydrodynamics", Art. 124; APW 2005, Eqs. 3.1-3.3),
   * and they do no work: with the lift (across v), the energy of body and carried water changes only by the drag's work.
   */
  private plateLoad(
    b: BodyRuntime,
    plate: NonNullable<BodyRuntime['plate']>,
    axesWorld: readonly [Vec3, Vec3, Vec3],
    vr: Vec3,
    w: Vec3,
    mass: number,
    rho: number,
    submerged: number,
    wet: number,
    dt: number,
    force: Vec3,
    torque: Vec3,
    added: Vec3,
    spinInertia: Vec3,
  ): void {
    const c = axesWorld[plate.chord]!,
      n = axesWorld[plate.normal]!,
      s = cross(c, n),
      v: Vec3 = [-vr[0], -vr[1], -vr[2]],
      u = dot(v, c),
      across = dot(v, n),
      spin = dot(w, s);
    // The linear damping's rate U / a, U = sqrt(|m - rho V| g / (pi rho a span)), the falling kernel's time unit.
    const a = plate.semiChord,
      rate = Math.sqrt((Math.abs(mass - rho * submerged) * this.g) / (Math.PI * rho * plate.length * a)) / a;
    const law = { ...plateLaw(plate.law, u, across, spin, a, plate.length, rho, rate, plate.load) },
      drag = law.drag * wet,
      pitch = law.torque * wet;
    added[plate.chord]! += dt * drag;
    added[plate.normal]! += dt * drag;
    if (spin !== 0) spinInertia[plate.span] = (-dt * pitch) / spin;
    // A turn about the chord swings the span broadside through the water: the same strip law turned (the span as its
    // chord, the chord as its span) damps it. Without it the Munk couple of a slide along the span (A_n v_n v_s) turns
    // the plate about its chord against only the viscous torque, and it tumbles end over end.
    const half = plate.length / 2,
      roll = dot(w, c),
      rollRate = Math.sqrt((Math.abs(mass - rho * submerged) * this.g) / (Math.PI * rho * 2 * a * half)) / half,
      rolled = wet * plateLaw(plate.law, 0, 0, roll, half, 2 * a, rho, rollRate, plate.load).torque;
    if (roll !== 0) spinInertia[plate.chord] = (-dt * rolled) / roll;
    // The water this step carries, A v, and A (w x v), in world axes.
    const carried: Vec3 = [0, 0, 0],
      turned: Vec3 = [0, 0, 0],
      wv = cross(w, v);
    for (let i = 0; i < 3; i++) {
      const e = axesWorld[i]!,
        A = b.addedMass[i]! * rho * submerged,
        along = A * dot(v, e),
        turning = A * dot(wv, e);
      for (let k = 0; k < 3; k++) {
        carried[k]! += along * e[k]!;
        turned[k]! += turning * e[k]!;
      }
    }
    const munk = cross(carried, v),
      swing = cross(w, carried);
    for (let k = 0; k < 3; k++) {
      force[k]! += wet * (law.chord * c[k]! + law.normal * n[k]!) - swing[k]! + turned[k]!;
      torque[k]! += pitch * s[k]! + rolled * c[k]! + munk[k]!;
    }
    const normal = wet * law.normal + dot(turned, n) - dot(swing, n);
    plate.last = {
      angleOfAttack: law.angle,
      lift: wet * law.lift,
      centreOfPressure: normal !== 0 ? dot(munk, s) / normal : 0,
      power: plate.last.power - drag * (u * u + across * across) + pitch * spin + rolled * roll,
    };
  }

  /** A plate body's law and axes ({@link LoadBody.plate}), or undefined for a body without one. */
  private preparePlate(
    spec: LoadBody,
    axes: Vec3,
    box: Vec3 | undefined,
    mesh: HullMesh | undefined,
    capsule: CapsuleDimensions | undefined,
  ): BodyRuntime['plate'] {
    const given = spec.plate;
    if (given === undefined || given === false) return undefined;
    if (given !== true && (typeof given !== 'object' || given === null))
      throw invalidLoad("Invalid plate; pass true or an object of the plate law's coefficients.");
    if (capsule || (mesh && !box))
      throw invalidLoad('A plate is a box or an ellipsoid; give the plate a box or ellipsoid shape.');
    if (spec.pressureModel === 'surface')
      throw invalidLoad("A plate takes the compact pressure model; leave pressureModel out or choose 'compact'.");
    const law: PlateLawCoefficients = { ...PLATE_LAW, ...(given === true ? {} : given) };
    for (const key of Object.keys(PLATE_LAW) as (keyof PlateLawCoefficients)[])
      if (!(law[key] >= 0 && Number.isFinite(law[key])))
        throw invalidLoad(`Invalid plate ${key}; pass a finite value of 0 or more.`);
    const half = box ?? axes,
      order = [0, 1, 2].sort((i, j) => half[i]! - half[j]!),
      normal = order[0]!,
      chord = order[1]!,
      span = order[2]!;
    return {
      law,
      chord,
      normal,
      span,
      semiChord: half[chord]!,
      length: 2 * half[span]!,
      load: { chord: 0, normal: 0, lift: 0, drag: 0, torque: 0, angle: 0 },
      last: { angleOfAttack: 0, lift: 0, centreOfPressure: 0, power: 0 },
    };
  }

  /** A body's equivalent ellipsoid, frame and added mass. */
  private prepare(
    spec: LoadBody,
    radiation: readonly RadiationMode[],
    resonances: readonly RadiationResonance[],
    coupledRadiation: PreparedCoupledRadiation | undefined,
  ): BodyRuntime {
    const shape = spec.shape;
    if (!shape || typeof shape !== 'object')
      throw invalidLoad('Missing hydrodynamic shape; pass {ellipsoid}, {sphere}, {box}, {capsule} or {mesh}.');
    let axes: Vec3,
      frame: [Vec3, Vec3, Vec3] = [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      centre: Vec3 = spec.centre ? [spec.centre[0], spec.centre[1], spec.centre[2]] : [0, 0, 0],
      volume: number | undefined,
      mesh: HullMesh | undefined,
      capsule: CapsuleDimensions | undefined,
      box: Vec3 | undefined;
    if (!centre.every(Number.isFinite))
      throw invalidLoad('Invalid hydrodynamic shape centre; pass three finite coordinates in metres.');
    if ('sphere' in shape) {
      const r = shape.sphere;
      axes = [r, r, r];
    } else if ('ellipsoid' in shape) {
      const h = shape.ellipsoid;
      axes = [h?.[0], h?.[1], h?.[2]];
    } else if ('box' in shape) {
      // A box as the ellipsoid of its second moments: semi-axes sqrt(5/3) of its half extents, its volume kept below.
      const h = shape.box;
      box = [h?.[0], h?.[1], h?.[2]];
      axes = box.map((a) => a * Math.sqrt(5 / 3)) as Vec3;
      volume = 8 * box[0] * box[1] * box[2];
      mesh = boxSurface(box);
    } else if ('capsule' in shape) {
      const dimensions = shape.capsule;
      if (
        !dimensions ||
        !Number.isFinite(dimensions.radius) ||
        dimensions.radius <= 0 ||
        !Number.isFinite(dimensions.halfHeight) ||
        dimensions.halfHeight < 0 ||
        !Number.isFinite(dimensions.radius + dimensions.halfHeight)
      )
        throw invalidLoad('Invalid hydrodynamic capsule; pass a positive radius and nonnegative halfHeight in metres.');
      const { radius, halfHeight } = dimensions;
      capsule = { radius, halfHeight };
      axes = capsuleInertiaAxes(radius, halfHeight);
      volume = capsuleVolume(radius, halfHeight);
    } else if ('mesh' in shape) {
      const e = equivalentEllipsoid(shape.mesh);
      axes = e.axes;
      frame = e.directions;
      if (!spec.centre) centre = e.centre;
      volume = e.volume;
      mesh = {
        vertices: Float64Array.from(shape.mesh.vertices, (v, i) => v - e.centre[i % 3]!),
        indices: Uint32Array.from(shape.mesh.indices),
      };
    } else throw invalidLoad('Missing hydrodynamic shape; pass {ellipsoid}, {sphere}, {box}, {capsule} or {mesh}.');
    if (spec.rotation !== undefined) {
      const turn = spec.rotation,
        length =
          Array.isArray(turn) && turn.length === 4
            ? Math.sqrt(turn[0] * turn[0] + turn[1] * turn[1] + turn[2] * turn[2] + turn[3] * turn[3])
            : NaN;
      if (!(Math.abs(length - 1) < 1e-5))
        throw invalidLoad(
          'Invalid hydrodynamic shape rotation; pass a unit quaternion [x, y, z, w] in the body frame.',
        );
      if ('mesh' in shape)
        throw invalidLoad('A mesh shape carries its turn in its vertices; turn them and leave rotation out.');
      const q = turn.map((value) => value / length) as [number, number, number, number];
      frame = frame.map((row) => rotate(q, row)) as [Vec3, Vec3, Vec3];
      if (mesh) {
        const v = mesh.vertices,
          turned = new Float64Array(v.length);
        for (let i = 0; i < v.length; i += 3) turned.set(rotate(q, [v[i]!, v[i + 1]!, v[i + 2]!]), i);
        mesh = { vertices: turned, indices: mesh.indices };
      }
    }
    if (!axes.every((a) => a > 0 && Number.isFinite(a)))
      throw invalidLoad('Invalid hydrodynamic shape size; pass three positive finite dimensions or a positive radius.');
    volume ??= (4 / 3) * Math.PI * axes[0] * axes[1] * axes[2];
    if (!(volume > 0 && Number.isFinite(volume)))
      throw invalidLoad('Hydrodynamic shape volume is outside numeric range; pass physical dimensions in metres.');
    if (spec.pressureModel !== undefined && spec.pressureModel !== 'compact' && spec.pressureModel !== 'surface')
      throw invalidLoad("Invalid pressure model; choose 'compact' or 'surface'.");
    if (spec.pressureModel === 'surface' && (!mesh || typeof this.sea.pressure !== 'function'))
      throw invalidLoad(
        "Surface pressure needs a box or closed mesh and sea.pressure; supply both or choose 'compact'.",
      );
    const drag = spec.drag;
    const validDrag = (coefficient: number) => coefficient >= 0 && Number.isFinite(coefficient);
    if (
      drag !== undefined &&
      !(typeof drag === 'number' ? validDrag(drag) : Array.isArray(drag) && drag.length === 3 && drag.every(validDrag))
    )
      throw invalidLoad(
        'Invalid body drag; give one finite nonnegative coefficient or three coefficients along the shape axes.',
      );
    if (!validDrag(spec.spinDrag ?? 1) || !validDrag(spec.windage ?? 1))
      throw invalidLoad('Invalid wind or spin drag; supply finite nonnegative windage and spinDrag values.');
    const sphere = capsule ? capsule.halfHeight === 0 : Math.max(...axes) < 1.05 * Math.min(...axes),
      addedMass = (
        coupledRadiation ? [0, 0, 0] : spec.addedMass ? [...spec.addedMass] : ellipsoidAddedMass(axes)
      ) as Vec3;
    if (addedMass.length !== 3 || !addedMass.every((coefficient) => coefficient >= 0 && Number.isFinite(coefficient)))
      throw invalidLoad('Invalid hydrodynamic added mass; supply three finite nonnegative coefficients.');
    if (spec.addedInertia !== undefined && spec.addedInertia !== 'ellipsoid' && !Array.isArray(spec.addedInertia))
      throw invalidLoad('Invalid rotational added inertia; give three finite nonnegative m² values or use ellipsoid.');
    const plate = this.preparePlate(spec, axes, box, mesh, capsule);
    const addedInertia =
      spec.addedInertia === 'ellipsoid'
        ? ellipsoidAddedInertia(axes)
        : spec.addedInertia === undefined && plate
          ? plateAddedInertia(plate, box ?? axes, volume)
          : ([...(spec.addedInertia ?? [0, 0, 0])] as Vec3);
    if (
      addedInertia.length !== 3 ||
      !addedInertia.every((coefficient) => coefficient >= 0 && Number.isFinite(coefficient))
    )
      throw invalidLoad('Invalid rotational added inertia; give three finite nonnegative m² values or use ellipsoid.');
    const dragGeometry = compactDragGeometry(volume, axes, frame, mesh, box, capsule);
    if (spec.rollDamping !== undefined && !Array.isArray(spec.rollDamping))
      throw invalidLoad('Invalid roll damping; supply an array of axis, eddy, friction and frequency records.');
    const roll = (spec.rollDamping ?? []).map((r) => {
      const size = Array.isArray(r?.axis) && r.axis.length === 3 ? Math.sqrt(dot(r.axis as Vec3, r.axis as Vec3)) : NaN,
        immersion = r?.immersion ?? 1;
      if (
        !(Math.abs(size - 1) < 1e-6) ||
        ![r.eddy, r.friction, r.frequency].every((value) => value >= 0 && Number.isFinite(value)) ||
        !(immersion > 0 && immersion <= 1)
      )
        throw invalidLoad(
          'Invalid roll damping; give a unit axis, finite nonnegative eddy, friction and frequency, and immersion in (0, 1].',
        );
      return {
        axis: [r.axis[0], r.axis[1], r.axis[2]] as Vec3,
        eddy: r.eddy,
        // Kato's laminar skin friction at the body's natural frequency (seakeeping/viscous.ts).
        linear: r.friction * Math.sqrt(2 * Math.PI * this.nu * r.frequency),
        immersion,
      };
    });
    return {
      spec,
      sea: this.sea,
      axes,
      frame,
      centre,
      volume,
      addedMass,
      addedInertia,
      radiation,
      resonances,
      coupledRadiation,
      waves: coupledRadiation && {
        before: new Float64Array(coupledRadiation.words),
        updated: false,
        settled: false,
        exchange: { given: 0, radiated: 0, held: 0, force: [0, 0, 0], torque: [0, 0, 0] },
      },
      roll,
      carriedScale: coupledRadiation
        ? (coupledRadiation.infiniteMass[0]! + coupledRadiation.infiniteMass[7]! + coupledRadiation.infiniteMass[14]!) /
          (coupledRadiation.immersion * volume)
        : this.sea.density * Math.max(...addedMass, 0),
      dragGeometry,
      sphere,
      box,
      capsule,
      mesh,
      waterplane: largestWaterplane(axes, box, capsule),
      plate,
      nativeRow: -1,
      nativeLifted: false,
      dragRow: -1,
      dragFlow: [0, 0, 0],
      windRow: -1,
      radiationRow: -1,
      radiationTable: 0,
      radiationOutput: 0,
      last: {
        active: false,
        time: 0,
        submerged: 0,
        centre: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        depth: -Infinity,
        offset: [0, 0, 0],
        buoyancy: [0, 0, 0],
        force: [0, 0, 0],
      },
    };
  }

  /** The water's velocity at a point and time: the sea's water plus every flow (water.ts). */
  private water(x: number, y: number, z: number, t: number, out: Vec3): Vec3 {
    return waterVelocity(this.sea, this.flows, x, y, z, t, this.sample, out);
  }

  /** The water's acceleration at a point: a centred difference of its pure velocity over 2 ms (water.ts). */
  private acceleration(x: number, y: number, z: number, t: number, out: Vec3): Vec3 {
    return waterAcceleration(this.sea, this.flows, x, y, z, t, this.sample, out);
  }

  private offsetOf(cell: FlowCell): Vec3 {
    return [
      (this.sampleCell[0] - cell[0]) * this.cellSize,
      (this.sampleCell[1] - cell[1]) * this.cellSize,
      (this.sampleCell[2] - cell[2]) * this.cellSize,
    ];
  }

  step(context: StepContext, _dt: number): void {
    if (this.history && context.level !== this.level)
      throw invalidLoad(
        'Radiation memory needs a fixed rate; match the Loads level to its coupling group or use a staggered group.',
      );
    this.cell = [context.cell[0], context.cell[1], context.cell[2]];
    const port: Port | undefined = context.inputs.get(BODIES_FIELD.name);
    this.sampleCell = port?.cell ?? this.cell;
    const out = regionWords(this.host.memory, this.forces) as Float64Array,
      wakes = regionWords(this.host.memory, this.wakes) as Float64Array,
      wakeMotion = this.wakeMotion ? (regionWords(this.host.memory, this.wakeMotion) as Float64Array) : undefined,
      dt = 1 / rateOf(context.level),
      t = (context.tick + 0.5) / rateOf(context.level),
      rho = this.sea.density,
      history = this.history ? (regionWords(this.host.memory, this.history) as Float64Array) : undefined;
    out.fill(0);
    this.rows.clear();
    const bodies = port
      ? new Float32Array(
          (port.region.memory ?? this.host.memory).buffer,
          port.region.byteOffset,
          port.region.byteLength / 4,
        )
      : undefined;
    const mobility =
      port && bodies && this.readMobility
        ? rigidMobilityWords(
            this.host.memory,
            context.inputs.get(BODY_MOBILITY_FIELD.name),
            port.tick,
            port.cell,
            bodies.length / BODY_WORDS,
          )
        : undefined;
    const carried = this.carried ? (regionWords(this.host.memory, this.carried) as Float64Array) : undefined;
    this.hydroRows = this.hydroTriangles = this.dragRows = 0;
    this.windRows = this.windSilhouettes = this.windRounds = this.windLeft = this.windHeights = 0;
    this.radiationRows = this.radiationModes = 0;
    this.dragRefused = false;
    // The radiation memory before this step's update: the update settles the step before (its velocity is known now).
    if (history)
      for (const b of this.bodies)
        if (b.waves) {
          const { index, words } = b.coupledRadiation!;
          b.waves.before.set(history.subarray(index, index + words));
          b.waves.updated = false;
        }
    if (this.native && this.hydro && bodies) {
      this.hydrostaticsNative(bodies, t, dt);
      this.dragNative(t, dt, rho);
      this.windNative(t);
      this.radiationNative(dt);
    }
    for (const [index, b] of this.bodies.entries()) {
      b.last.active = false;
      const at = b.spec.row * BODY_WORDS;
      // A body that is not in the step carries no water into its next one.
      if (!bodies || at + BODY_WORDS > bodies.length || bodies[at + 23] !== 1 || !(bodies[at + 16]! > 0)) {
        if (carried) carried[2 * index] = 0;
        continue;
      }
      this.sea = b.sea;
      this.loadBody(b, bodies, at, t, dt, rho, history, carried, 2 * index);
    }
    for (const b of this.bodies)
      if (b.waves) {
        b.waves.settled = b.waves.updated;
        if (b.waves.updated) coupledWaveExchange(b.coupledRadiation!, b.waves.before, history!, dt, b.waves.exchange);
      }
    this.sea = this.shared;
    if (this.dragRefused)
      throw invalidLoad(
        'The loads kernel refused a drag row the TypeScript path takes; rebuild the optional Wasm assets.',
      );
    this.members.forEach((m, index) => this.loadMember(m, index, bodies, t, dt, rho, wakes, wakeMotion));
    const late: LoadImpulse[] = [];
    if (bodies && this.impulses.length) this.push(context.tick * dt, dt, bodies, late);
    if (bodies) this.closeRates(bodies, mobility, dt);
    this.heldBodies = this.rows.size;
    this.batchCalls = 0;
    if (this.native && bodies && this.heldBodies > 0 && (!mobility || mobility.buffer === this.host.memory.buffer))
      this.holdNative(bodies, this.native, mobility);
    else this.hold(out, bodies, mobility);
    // A push on a body out of the water (no loads to hold it with) goes straight on its dry mass.
    for (const p of late) {
      const at = p.row * FORCE_WORDS,
        base = p.row * BODY_WORDS,
        force = p.impulse.map((j) => j / dt) as Vec3,
        arm: Vec3 = p.point
          ? sub([...p.point] as Vec3, [bodies![base + 7]!, bodies![base + 8]!, bodies![base + 9]!])
          : [0, 0, 0],
        torque = cross(arm, force);
      for (let k = 0; k < 3; k++) {
        out[at + k]! += force[k]!;
        out[at + 3 + k]! += torque[k]!;
      }
    }
    if (history) history[0] = 1;
  }

  /** Adds the pushes placed in [start, start + dt) to their rows' loads, or to `late` for a body with none. */
  private push(start: number, dt: number, bodies: Float32Array, late: LoadImpulse[]): void {
    for (const p of this.impulses) {
      if (!(p.time >= start && p.time < start + dt)) continue;
      const base = p.row * BODY_WORDS;
      if (base + BODY_WORDS > bodies.length || bodies[base + 23] !== 1)
        throw invalidLoad(`A placed impulse names row ${p.row}, which is not a live rigid body; push a body's row.`);
      const r = this.rows.get(p.row);
      if (!r) {
        late.push(p);
        continue;
      }
      const force = p.impulse.map((j) => j / dt) as Vec3,
        arm: Vec3 = p.point
          ? sub([...p.point] as Vec3, [bodies[base + 7]!, bodies[base + 8]!, bodies[base + 9]!])
          : [0, 0, 0],
        torque = cross(arm, force);
      for (let k = 0; k < 3; k++) {
        r.force[k]! += force[k]!;
        r.torque[k]! += torque[k]!;
      }
    }
  }

  /**
   * A compact body's pose for the step: where it is, and the energy-neutral pose its displaced water is taken at.
   * `undefined` for a body with no mass.
   */
  private poseOf(b: BodyRuntime, bodies: Float32Array, at: number, t: number, dt: number): BodyPose | undefined {
    const q: [number, number, number, number] = [bodies[at + 3]!, bodies[at + 4]!, bodies[at + 5]!, bodies[at + 6]!],
      origin: Vec3 = [bodies[at]!, bodies[at + 1]!, bodies[at + 2]!],
      cm: Vec3 = [bodies[at + 7]!, bodies[at + 8]!, bodies[at + 9]!],
      v: Vec3 = [bodies[at + 10]!, bodies[at + 11]!, bodies[at + 12]!],
      w: Vec3 = [bodies[at + 13]!, bodies[at + 14]!, bodies[at + 15]!],
      inverseMass = bodies[at + 16]!,
      mass = inverseMass > 0 ? 1 / inverseMass : 0;
    if (mass === 0) return undefined;
    if (b.coupledRadiation) validateCoupledCentre(b.coupledRadiation, q, origin, cm);
    const centre = add(origin, rotate(q, b.centre)),
      axesWorld = b.frame.map((d) => rotate(q, d)) as [Vec3, Vec3, Vec3],
      surface = this.sea.elevation(centre[0], centre[2], t);
    if (!Number.isFinite(surface))
      throw invalidLoad('Non-finite hydrodynamic surface height; return a finite elevation in metres.');
    const depth = surface - centre[1];
    // The displaced water is taken at the pose (s - 1) / (2 s) of the step on, the body's velocity and spin carried over
    // it, where a restoring load held through the step neither feeds the motion's energy nor takes it: the rigid step moves
    // a body by (v + F dt (s + 1) / (2 s m)) dt over its s symplectic-Euler substeps (the port gives s), so a load -k x
    // taken at x + theta v dt updates with determinant 1 + (w dt)^2 (1 - theta - (s + 1) / (2 s)), 1 at theta =
    // (s - 1) / (2 s), as the hull solver takes its loads (seakeeping/solver.ts). Taken where the step starts, a floating box
    // gained 1.8 % of its heave amplitude a cycle at 240 steps a second and 20 % at 60 (KB-LOADS-HEAVEGAIN1). The loads
    // that follow the velocity (drag, added mass, radiation, wind) stay at the step's start.
    const substeps = Math.max(1, bodies[at + 24]!),
      ahead = ((substeps - 1) / (2 * substeps)) * dt,
      spinning = ahead > 0 && (w[0] !== 0 || w[1] !== 0 || w[2] !== 0),
      hq = spinning ? turnBy(q, w, ahead) : q,
      shift: Vec3 = [v[0] * ahead, v[1] * ahead, v[2] * ahead],
      hcm = add(cm, shift),
      // The origin rides with the centre of mass and turns about it.
      horigin = spinning
        ? add(hcm, rotate(hq, rotate([-q[0], -q[1], -q[2], q[3]], sub(origin, cm))))
        : add(origin, shift),
      hcentre = spinning ? add(horigin, rotate(hq, b.centre)) : add(centre, shift),
      haxes = spinning ? (b.frame.map((d) => rotate(hq, d)) as [Vec3, Vec3, Vec3]) : axesWorld,
      [ax, ay, az] = b.axes,
      // The ellipsoid's half-height along the vertical (its support function along up).
      h0 = ax * haxes[0][1],
      h1 = ay * haxes[1][1],
      h2 = az * haxes[2][1],
      // Vertical support bounds for the compact and ellipsoid calculations.
      half = b.box
        ? Math.abs(b.box[0] * haxes[0][1]) + Math.abs(b.box[1] * haxes[1][1]) + Math.abs(b.box[2] * haxes[2][1])
        : Math.sqrt(h0 * h0 + h1 * h1 + h2 * h2),
      hsurface = ahead > 0 ? this.sea.elevation(hcentre[0], hcentre[2], t) : surface;
    if (!Number.isFinite(hsurface))
      throw invalidLoad('Non-finite hydrodynamic surface height; return a finite elevation in metres.');
    const hdepth = hsurface - hcentre[1];
    return {
      q,
      cm,
      v,
      w,
      mass,
      centre,
      axesWorld,
      surface,
      depth,
      hq,
      hcm,
      hcentre,
      haxes,
      half,
      hdepth,
    };
  }

  /** A compact body's load, held with its added mass. */
  private loadBody(
    b: BodyRuntime,
    bodies: Float32Array,
    at: number,
    t: number,
    dt: number,
    rho: number,
    history: Float64Array | undefined,
    carried: Float64Array | undefined,
    carriedAt: number,
  ): void {
    const pose = b.pose ?? this.poseOf(b, bodies, at, t, dt);
    b.pose = undefined;
    if (!pose) return;
    const { q, cm, v, w, mass, centre, axesWorld, surface, depth, hq, hcm, hcentre, haxes, half, hdepth } = pose,
      native = b.nativeRow,
      dragRow = b.dragRow,
      windRow = b.windRow,
      radiationRow = b.radiationRow;
    b.nativeRow = b.dragRow = b.windRow = b.radiationRow = -1;
    const densityGravity = rho * this.g;
    const surfacePressure = b.spec.pressureModel === 'surface';
    const force: Vec3 = [0, 0, 0];
    let submerged: number;
    let torque: Vec3;
    // The buoyancy's moment about the centre of mass for a unit specific weight, m^4 (the flat sea's under 'surface').
    let moment: Vec3;
    // The centre of buoyancy from the centre for the analytic shapes; a mesh's is found when asked (bodyLoad).
    let analyticOffset: Vec3 = [NaN, NaN, NaN];
    if (surfacePressure) {
      const pose = { position: hcentre, rotation: hq };
      wettedLoads(
        b.mesh!,
        pose,
        {
          elevation: (x, z, time) => this.sea.elevation(x, z, time),
          pressure: (x, y, z, time) => Math.max(0, this.sea.elevation(x, z, time) - y),
        },
        t,
        hcm,
        this.hydrostatic,
      );
      submerged = Math.max(0, Math.min(b.volume, this.hydrostatic.force[1]));
      moment = [...this.hydrostatic.torque];
      wettedLoads(b.mesh!, pose, this.sea, t, hcm, this.pressure);
      torque = [...this.pressure.torque];
      if (!this.pressure.force.every(Number.isFinite) || !torque.every(Number.isFinite))
        throw invalidLoad(
          'Non-finite mesh pressure load; return finite water elevations and gauge pressure in pascals.',
        );
    } else if (b.mesh) {
      if (native >= 0) this.readHydro(native, this.hydrostatic);
      else meshHydrostatics(b.mesh, hq, hdepth, sub(hcm, hcentre), this.hydrostatic);
      submerged = Math.max(0, Math.min(b.volume, this.hydrostatic.force[1]));
      moment = [this.hydrostatic.torque[0], 0, this.hydrostatic.torque[2]];
      torque = [densityGravity * moment[0], 0, densityGravity * moment[2]];
    } else {
      const offset: Vec3 = [0, 0, 0];
      if (native >= 0) {
        const out = regionWords(this.host.memory, this.hydro!.output) as Float64Array,
          row = native * LOADS_HYDRO_OUTPUT_WORDS;
        submerged = b.capsule ? out[row]! : b.volume * out[row]!;
        offset[0] = out[row + 1]!;
        offset[1] = out[row + 2]!;
        offset[2] = out[row + 3]!;
      } else
        submerged = b.capsule
          ? capsuleHydrostatics(b.capsule, haxes[1], hdepth, b.volume, offset)
          : b.volume * ellipsoidHydrostatics(b.axes, haxes, half, hdepth, offset);
      analyticOffset = offset;
      const buoyancyArm = add(sub(hcentre, hcm), offset);
      torque = cross(buoyancyArm, [0, densityGravity * submerged, 0]);
      moment = cross(buoyancyArm, [0, submerged, 0]);
    }
    // The step must resolve the heave: a buoyancy held over a step of a body whose hydrostatic frequency sqrt(rho g A / m)
    // times dt passes about 1 gains energy each cycle (measured: a 4 mm box at 60 steps a second, w dt 1.17, grew its swing
    // 1.8 times in 10 s; at 0.95 it held). A is the largest waterplane the shape shows and m its dry mass, so the bound is
    // conservative by the added mass.
    if (submerged > 0 && (densityGravity * b.waterplane * dt * dt) / mass > 0.81)
      throw invalidLoad(
        `Body row ${b.spec.row} heaves too fast for the step (hydrostatic frequency times dt ${(Math.sqrt((densityGravity * b.waterplane) / mass) * dt).toFixed(2)}, above 0.9): raise the Loads level (level) or the world's rate, or make the body larger or heavier.`,
      );
    const wet = submerged / b.volume;
    const buoyancy = densityGravity * submerged;
    const last = b.last;
    last.active = true;
    last.time = t;
    last.submerged = submerged;
    // The pose the displaced water was taken at.
    last.centre = hcentre;
    last.rotation = hq;
    last.depth = hdepth;
    last.force = force;
    last.buoyancy = surfacePressure ? [...this.pressure.force] : [0, buoyancy, 0];
    last.offset = analyticOffset;
    let added: Vec3 = [0, 0, 0];
    const spinInertia: Vec3 = [0, 0, 0];
    let flow: Vec3 = [0, 0, 0];
    if (b.plate) b.plate.last = { angleOfAttack: 0, lift: 0, centreOfPressure: 0, power: 0 };
    if (wet > 0 && dragRow >= 0) {
      // The native batch took this body's drag (dragNative): the same operations, the spin torques added here in order.
      const out = regionWords(this.host.memory, this.drag!.output) as Float64Array,
        row = dragRow * LOADS_DRAG_OUTPUT_WORDS;
      flow = b.dragFlow;
      for (let k = 0; k < 3; k++) {
        force[k] = out[row + k]!;
        added[k] = out[row + 6 + k]!;
        spinInertia[k] = out[row + 9 + k]!;
      }
      for (let i = 0; i < 3; i++) {
        const m = out[row + 3 + i]!,
          axis = axesWorld[i]!;
        for (let k = 0; k < 3; k++) torque[k]! += m * axis[k]!;
      }
    } else if (wet > 0) {
      const u = this.water(centre[0], Math.min(centre[1], surface), centre[2], t, flow),
        a = this.acceleration(centre[0], Math.min(centre[1], surface), centre[2], t, [0, 0, 0]),
        vc = add(v, cross(w, sub(centre, cm))),
        vr = sub(u, vc),
        speed = Math.sqrt(dot(vr, vr));
      // Surface pressure already contains the sea's incident acceleration. Only the additional flows
      // still need the velocity-derived displaced-water force.
      const incident = surfacePressure
        ? this.flows.length === 0
          ? [0, 0, 0]
          : flowAcceleration(
              undefined,
              this.flows,
              centre[0],
              Math.min(centre[1], surface),
              centre[2],
              t,
              this.sample,
              [0, 0, 0],
            )
        : a;
      for (let k = 0; k < 3; k++) force[k]! += rho * submerged * incident[k]!;
      // Added mass per axis: its part pushed by the water's acceleration, rho C_A V a; the part the body's own acceleration
      // takes is held implicitly below.
      added = b.addedMass.map((c) => c * rho * submerged) as Vec3;
      for (let i = 0; i < 3; i++) {
        const along = dot(a, axesWorld[i]!);
        for (let k = 0; k < 3; k++) force[k]! += added[i]! * along * axesWorld[i]![k]!;
      }
      // Use the actual projection normal to each principal axis and the local relative speed.
      const geometry = b.dragGeometry;
      const given = b.spec.drag;
      const plate = b.plate;
      for (let i = 0; i < 3; i++) {
        const axis = axesWorld[i]!;
        // A plate's chord and normal drag and its pitch damping are the plate law's, below.
        if (plate && i !== plate.span) {
          // About the normal the compact viscous torque; about the chord the plate law's pitch damping, below.
          const spin = dot(w, axis),
            m = i === plate.normal ? compactSpinTorque(geometry, i, spin, wet, rho, this.nu, b.spec.spinDrag) : 0;
          if (spin !== 0) spinInertia[i] = (-dt * m) / spin;
          for (let k = 0; k < 3; k++) torque[k]! += m * axis[k]!;
          continue;
        }
        const area = compactDragArea(
          geometry,
          speed,
          this.nu,
          geometry.areas[i]!,
          b.sphere,
          typeof given === 'number' ? given : given?.[i],
          i,
        );
        const damping = 0.5 * rho * area * wet * speed;
        const spin = dot(w, axis);
        const f = damping * dot(vr, axis);
        const m = plate ? 0 : compactSpinTorque(geometry, i, spin, wet, rho, this.nu, b.spec.spinDrag);
        if (plate) plate.last.power -= damping * dot(vr, axis) * dot(vr, axis);
        // Freeze the positive slip and spin coefficients, then hold the resulting
        // drag at the end-of-step velocity. This keeps a strong drag from reversing a light body.
        added[i]! += dt * damping;
        if (spin !== 0) spinInertia[i] = (-dt * m) / spin;
        for (let k = 0; k < 3; k++) {
          force[k]! += f * axis[k]!;
          torque[k]! += m * axis[k]!;
        }
      }
      if (plate)
        this.plateLoad(b, plate, axesWorld, vr, w, mass, rho, submerged, wet, dt, force, torque, added, spinInertia);
    }
    const wind = this.wind;
    if (wind) {
      // The native batch closed this body's row with a force (2) or with none (3); any other body, and a row the
      // kernel left, takes the TypeScript path.
      const rows = windRow >= 0 ? (regionWords(this.host.memory, this.windage!.rows) as Float64Array) : undefined,
        row = windRow * LOADS_WIND_WORDS,
        state = rows ? rows[row]! : -1;
      const load: CompactWindLoad | undefined =
        rows && state === 2
          ? {
              force: [rows[row + 58]!, 0, rows[row + 59]!],
              offset: [rows[row + 50]!, rows[row + 51]!, rows[row + 52]!],
            }
          : state === 3
            ? undefined
            : compactWindLoad(
                b.dragGeometry,
                axesWorld,
                q,
                depth,
                v,
                w,
                sub(centre, cm),
                (offset) =>
                  wind.sample(centre[0] + offset[0], centre[1] + offset[1], centre[2] + offset[2], t, this.sample),
                b.sphere,
                b.spec.windage,
              );
      if (load) {
        const arm = cross(load.offset, load.force);
        for (let k = 0; k < 3; k++) {
          force[k]! += load.force[k]!;
          torque[k]! += arm[k]!;
        }
      }
    }
    // The added mass tensor sum_i A_i e_i e_i^T in world axes, held with the row's other loads.
    const acc = this.rowOf(b.spec.row, mass),
      arm = cross(sub(centre, cm), force);
    for (let k = 0; k < 3; k++) {
      acc.force[k]! += force[k]!;
      acc.torque[k]! += torque[k]! + arm[k]!;
    }
    if (surfacePressure) {
      for (let k = 0; k < 3; k++) acc.force[k]! += this.pressure.force[k]!;
    } else acc.force[1] += buoyancy;
    if (carried) {
      const known = carried[carriedAt] === 1,
        before = carried[carriedAt + 1]!;
      carried[carriedAt] = 1;
      carried[carriedAt + 1] = submerged;
      if (known && submerged !== before && b.carriedScale > 0) {
        const pose = { q, hq, hcentre, hcm, haxes, half, hdepth, axesWorld, lifted: b.nativeLifted ? native + 1 : -1 };
        this.carry(b, acc, mass, pose, t, dt, rho, v, w, flow, submerged, before, moment);
      }
    }
    // Eddy making and skin friction in roll: -(eddy |p| + linear) p about each axis, the coefficient frozen at the
    // step's start and held at the end-of-step rate, as the drag is.
    for (const roll of b.roll) {
      const axis = rotate(q, roll.axis),
        p = dot(w, axis),
        c = Math.min(1, wet / roll.immersion) * (roll.eddy * Math.abs(p) + roll.linear);
      if (!(c > 0)) continue;
      for (let k = 0; k < 3; k++) acc.torque[k]! -= c * p * axis[k]!;
      addInertiaAxis((acc.rotational ??= new Float64Array(9)), axis, dt * c);
    }
    for (let axis = 0; axis < 3; axis++) {
      addInertiaAxis(acc.added, axesWorld[axis]!, added[axis]!);
      const inertia = b.addedInertia[axis]! * rho * submerged + spinInertia[axis]!;
      if (inertia > 0) addInertiaAxis((acc.rotational ??= new Float64Array(9)), axesWorld[axis]!, inertia);
    }
    // Either path advances the coupled memory once here, settling the step before.
    if (history && b.waves) b.waves.updated = true;
    if (history && radiationRow >= 0) this.readRadiation(b, acc, axesWorld, wet);
    else if (history) {
      if (b.coupledRadiation) addCoupledRadiation(acc, b.coupledRadiation, q, v, w, wet, dt, history);
      const exposed = Math.sqrt(wet);
      for (const mode of b.radiation) {
        const angular = mode.axis >= 3;
        const direction = axesWorld[mode.axis % 3]!;
        const velocity = dot(angular ? w : v, direction);
        const previous = mode.index;
        if (history[0] === 1)
          history[previous] = mode.decay * history[previous]! + mode.integral * history[previous + 1]! * velocity;
        history[previous + 1] = exposed;
        // Eliminate the end-of-step velocity from the implicit exponential update.
        // Its incremental acceleration contributes a positive term on the inertial side.
        const load = -mode.strength * exposed * (mode.decay * history[previous]! + mode.integral * exposed * velocity);
        const inertia = mode.strength * mode.integral * wet * dt;
        addRadiationWrench(acc, direction, angular, load, inertia);
      }
      for (const resonance of b.resonances) {
        const angular = resonance.axis >= 3;
        const direction = axesWorld[resonance.axis % 3]!;
        const velocity = dot(angular ? w : v, direction);
        const previous = resonance.index;
        if (history[0] === 1) {
          history[previous + 1] =
            resonance.inverse *
            (history[previous + 1]! -
              resonance.stiffnessTime * history[previous]! +
              dt * history[previous + 2]! * velocity);
          history[previous]! += dt * history[previous + 1]!;
        }
        history[previous + 2] = exposed;
        const predicted =
          resonance.inverse *
          (history[previous + 1]! - resonance.stiffnessTime * history[previous]! + dt * exposed * velocity);
        const inertia = resonance.strength * wet * dt * dt * resonance.inverse;
        addRadiationWrench(acc, direction, angular, -resonance.strength * exposed * predicted, inertia);
      }
    }
  }

  /**
   * The hydrostatics of every compact body in one native batch (loads-kernel/src/hydrostatics.rs): two rows a body,
   * its displaced-water pose and the same pose under a sea a little higher (the carried water's gradient), each row
   * independent of the others. The same operations in the same order as the TypeScript path, so the same bits.
   */
  private hydrostaticsNative(bodies: Float32Array, t: number, dt: number): void {
    const { input, output } = this.hydro!,
      words = regionWords(this.host.memory, input) as Float64Array;
    let rows = 0;
    for (const b of this.bodies) {
      b.nativeRow = -1;
      b.pose = undefined;
      const at = b.spec.row * BODY_WORDS;
      if (b.spec.pressureModel === 'surface' || at + BODY_WORDS > bodies.length || bodies[at + 23] !== 1) continue;
      if (!(bodies[at + 16]! > 0)) continue;
      this.sea = b.sea;
      const pose = this.poseOf(b, bodies, at, t, dt);
      if (!pose) continue;
      b.pose = pose;
      b.nativeRow = rows;
      b.nativeLifted = b.carriedScale > 0;
      for (let lifted = 0; lifted < (b.nativeLifted ? 2 : 1); lifted++) {
        const row = rows++ * LOADS_HYDRO_INPUT_WORDS,
          depth = pose.hdepth + (lifted ? pose.half * HYDRO_LIFT : 0);
        if (b.mesh) {
          const mesh = b.nativeMesh!,
            about = sub(pose.hcm, pose.hcentre);
          words[row] = 0;
          words[row + 1] = mesh.vertices.byteOffset;
          words[row + 2] = mesh.vertexCount;
          words[row + 3] = mesh.indices.byteOffset;
          words[row + 4] = mesh.indexCount;
          words.set(pose.hq, row + 5);
          words[row + 9] = depth;
          words.set(about, row + 10);
          this.hydroTriangles += mesh.indexCount / 3;
        } else if (b.capsule) {
          words[row] = 2;
          words[row + 1] = b.capsule.radius;
          words[row + 2] = b.capsule.halfHeight;
          words.set(pose.haxes[1], row + 3);
          words[row + 6] = depth;
          words[row + 7] = b.volume;
        } else {
          words[row] = 1;
          words.set(b.axes, row + 1);
          words.set(pose.haxes[0], row + 4);
          words.set(pose.haxes[1], row + 7);
          words.set(pose.haxes[2], row + 10);
          words[row + 13] = pose.half;
          words[row + 14] = depth;
        }
      }
    }
    this.sea = this.shared;
    this.hydroRows = rows;
    if (rows === 0) return;
    const kernel = this.native!.kernel,
      job = this.hydro!.job,
      pool = this.pool;
    let result: number;
    if (job && pool) {
      (regionWords(this.host.memory, job) as Uint32Array).set([input.byteOffset, output.byteOffset, rows]);
      // The caller takes part 0; a nonzero status is a bad row in some part.
      result = pool.phase(0, () => kernel.loads_thread_phase(job.byteOffset, 0, 0, pool.count));
    } else result = kernel.loads_hydrostatics(input.byteOffset, output.byteOffset, rows, 0, rows);
    if (result !== 0)
      throw invalidLoad(
        `Cannot take the hydrostatics of the batch (status ${result}); supply finite poses and closed meshes with valid indices.`,
      );
  }

  /**
   * The drag of every wet compact body the native hydrostatics took, in one native batch (loads-kernel/src/drag.rs):
   * the water's push on the displaced and added mass, the quadratic drag an axis and the spin's damping, one row a
   * body. The water is sampled here, in body order; the rows are independent and split over the threads. The same
   * operations in the same order as the TypeScript path, so the same bits.
   */
  private dragNative(t: number, dt: number, rho: number): void {
    const { input, output } = this.drag!,
      words = regionWords(this.host.memory, input) as Float64Array;
    let rows = 0;
    for (const b of this.bodies) {
      b.dragRow = -1;
      const pose = b.pose;
      // A plate's drag is the plate law's, taken with its lift in loadBody.
      if (!pose || b.nativeRow < 0 || b.plate) continue;
      const submerged = this.submergedNative(b);
      if (!(submerged / b.volume > 0)) continue;
      const { v, w, cm, centre, axesWorld, surface } = pose,
        geometry = b.dragGeometry,
        given = b.spec.drag,
        row = rows * LOADS_DRAG_INPUT_WORDS;
      this.sea = b.sea;
      const u = this.water(centre[0], Math.min(centre[1], surface), centre[2], t, b.dragFlow),
        a = this.acceleration(centre[0], Math.min(centre[1], surface), centre[2], t, [0, 0, 0]);
      words[row] = b.sphere ? 1 : 0;
      words[row + 1] = geometry.box ? 1 : 0;
      for (let i = 0; i < 3; i++) words[row + 2 + i] = (typeof given === 'number' ? given : given?.[i]) ?? NaN;
      words[row + 5] = b.spec.spinDrag ?? 1;
      words[row + 6] = geometry.diameter;
      words.set(geometry.areas, row + 7);
      words[row + 10] = geometry.surfaceArea;
      words[row + 11] = geometry.equivalentArea;
      words[row + 12] = geometry.sphericity;
      words[row + 13] = geometry.pressureCoefficient;
      words.set(geometry.spinResistance, row + 14);
      words.set(geometry.spinRadiusSquared, row + 17);
      words.set(b.addedMass, row + 20);
      words[row + 23] = b.volume;
      words[row + 24] = submerged;
      words.set(v, row + 25);
      words.set(w, row + 28);
      words.set(sub(centre, cm), row + 31);
      words.set(u, row + 34);
      words.set(a, row + 37);
      words.set(axesWorld[0], row + 40);
      words.set(axesWorld[1], row + 43);
      words.set(axesWorld[2], row + 46);
      words[row + 52] = dt;
      words[row + 53] = rho;
      words[row + 54] = this.nu;
      b.dragRow = rows++;
    }
    this.sea = this.shared;
    this.dragRows = rows;
    if (rows === 0) return;
    const kernel = this.native!.kernel,
      job = this.hydro!.job,
      pool = this.pool;
    let result: number;
    if (job && pool) {
      (regionWords(this.host.memory, job) as Uint32Array).set([input.byteOffset, output.byteOffset, rows], 3);
      result = pool.phase(1, () => kernel.loads_thread_phase(job.byteOffset, 1, 0, pool.count));
    } else result = kernel.loads_drag(input.byteOffset, output.byteOffset, rows, 0, rows);
    if (result !== 0) {
      // A row the TypeScript path throws on (a sphere's Reynolds number out of range): it takes the step and throws.
      this.dragRefused = true;
      for (const b of this.bodies) b.dragRow = -1;
    }
  }

  /** The volume under water of a body the native hydrostatics took, as `loadBody` reads it. */
  private submergedNative(b: BodyRuntime): number {
    if (b.mesh) {
      this.readHydro(b.nativeRow, this.hydrostatic);
      return Math.max(0, Math.min(b.volume, this.hydrostatic.force[1]));
    }
    const share = (regionWords(this.host.memory, this.hydro!.output) as Float64Array)[
      b.nativeRow * LOADS_HYDRO_OUTPUT_WORDS
    ]!;
    return b.capsule ? share : b.volume * share;
  }

  /**
   * The radiation memory of every body the native hydrostatics took, in one native batch
   * (loads-kernel/src/radiation.rs): a row a body, split over the threads by body, since a body's modes share its
   * pose and each body owns its words of the history. The kernel advances the history and writes each mode's load
   * and inertia; `readRadiation` adds them to the shared rigid row in body order. The same operations in the same
   * order as the TypeScript path, so the same bits. The whole batch advances ahead of the bodies' turns, so a step
   * that then throws on a body leaves the later bodies' memory advanced too; a thrown step is not resumed.
   */
  private radiationNative(dt: number): void {
    const memory = this.radiationBatch,
      history = this.history;
    if (!memory || !history) return;
    const words = regionWords(this.host.memory, memory.input) as Float64Array;
    let rows = 0;
    for (const b of this.bodies) {
      b.radiationRow = -1;
      const pose = b.pose,
        coupled = b.coupledRadiation;
      if (!pose || b.nativeRow < 0 || !(coupled || b.radiation.length + b.resonances.length > 0)) continue;
      const row = rows * LOADS_RADIATION_INPUT_WORDS;
      words.set(pose.q, row);
      words.set(pose.v, row + 4);
      words.set(pose.w, row + 7);
      words[row + 10] = this.submergedNative(b) / b.volume;
      words[row + 11] = dt;
      words.set(pose.axesWorld[0], row + 12);
      words.set(pose.axesWorld[1], row + 15);
      words.set(pose.axesWorld[2], row + 18);
      words[row + 21] = b.radiationTable;
      words[row + 22] = coupled ? coupled.modes.length : -1;
      words[row + 23] = b.radiation.length;
      words[row + 24] = b.resonances.length;
      words[row + 25] = coupled?.index ?? 0;
      words[row + 26] = coupled?.immersion ?? 1;
      words[row + 27] = b.radiationOutput;
      this.radiationModes += (coupled?.modes.length ?? 0) + b.radiation.length + b.resonances.length;
      b.radiationRow = rows++;
    }
    this.radiationRows = rows;
    if (rows === 0) return;
    const kernel = this.native!.kernel,
      job = this.hydro!.job,
      pool = this.pool,
      regions = [
        memory.table.byteOffset,
        memory.table.byteLength / 8,
        history.byteOffset,
        history.byteLength / 8,
        memory.output.byteOffset,
        memory.output.byteLength / 8,
      ] as const;
    let result: number;
    if (job && pool) {
      (regionWords(this.host.memory, job) as Uint32Array).set([memory.input.byteOffset, rows, ...regions], 10);
      result = pool.phase(3, () => kernel.loads_thread_phase(job.byteOffset, 3, 0, pool.count));
    } else result = kernel.loads_radiation(memory.input.byteOffset, rows, 0, rows, ...regions);
    if (result !== 0)
      throw invalidLoad(
        `The loads kernel refused the radiation batch (status ${result}); rebuild the optional Wasm assets.`,
      );
  }

  /** Adds a body's radiation loads of the native batch to its rigid row, in the TypeScript path's order. */
  private readRadiation(b: BodyRuntime, acc: BodyLoads, axesWorld: [Vec3, Vec3, Vec3], wet: number): void {
    const out = regionWords(this.host.memory, this.radiationBatch!.output) as Float64Array,
      coupled = b.coupledRadiation;
    let at = b.radiationOutput;
    if (coupled) {
      if (wet > 0) {
        const mass = (acc.coupled ??= new Float64Array(36));
        for (let i = 0; i < 6; i++)
          for (let j = i; j < 6; j++) {
            const value = out[at++]!;
            mass[6 * i + j]! += value;
            if (i !== j) mass[6 * j + i]! += value;
          }
        for (let mode = 0; mode < coupled.modes.length; mode++, at += 8) {
          const wrench = out[at]!,
            inertia = out[at + 1]!;
          for (let i = 0; i < 3; i++) {
            acc.force[i]! += wrench * out[at + 2 + i]!;
            acc.torque[i]! += wrench * out[at + 5 + i]!;
          }
          for (let i = 0; i < 6; i++) {
            const left = inertia * out[at + 2 + i]!;
            for (let j = i; j < 6; j++) {
              const value = left * out[at + 2 + j]!;
              mass[6 * i + j]! += value;
              if (i !== j) mass[6 * j + i]! += value;
            }
          }
        }
      }
      at = b.radiationOutput + 21 + 8 * coupled.modes.length;
    }
    for (const mode of b.radiation) {
      addRadiationWrench(acc, axesWorld[mode.axis % 3]!, mode.axis >= 3, out[at]!, out[at + 1]!);
      at += 2;
    }
    for (const mode of b.resonances) {
      addRadiationWrench(acc, axesWorld[mode.axis % 3]!, mode.axis >= 3, out[at]!, out[at + 1]!);
      at += 2;
    }
  }

  /**
   * The windage of every compact body the native hydrostatics took, in rounds of one native batch
   * (loads-kernel/src/wind.rs). A round takes each open row's silhouette above the water for its relative wind, split
   * over the threads; the air is then sampled here at each silhouette's centroid, in body order; the next round
   * closes a row with its force or turns its silhouette to the new relative wind, four silhouettes a row at most.
   * The same operations in the same order as the TypeScript path (`compactWindLoad`), so the same bits.
   */
  private windNative(t: number): void {
    const wind = this.wind,
      windage = this.windage;
    if (!wind || !windage) return;
    const words = regionWords(this.host.memory, windage.rows) as Float64Array;
    let rows = 0;
    for (const b of this.bodies) {
      b.windRow = -1;
      const pose = b.pose,
        geometry = b.dragGeometry;
      if (!pose || b.nativeRow < 0 || b.spec.windage === 0) continue;
      if (geometry.mesh && (geometry.mesh !== b.mesh || !b.nativeMesh)) continue;
      const row = rows * LOADS_WIND_WORDS,
        mesh = geometry.mesh ? b.nativeMesh : undefined;
      words.fill(0, row, row + LOADS_WIND_WORDS);
      words[row + 3] = mesh ? (geometry.box ? 1 : 0) : geometry.capsule ? 2 : 3;
      if (mesh) {
        words[row + 4] = mesh.vertices.byteOffset;
        words[row + 5] = mesh.vertexCount;
        words[row + 6] = mesh.indices.byteOffset;
        words[row + 7] = mesh.indexCount;
      }
      words.set(geometry.axes, row + 8);
      words.set(pose.axesWorld[0], row + 11);
      words.set(pose.axesWorld[1], row + 14);
      words.set(pose.axesWorld[2], row + 17);
      words.set(pose.q, row + 20);
      words[row + 24] = pose.depth;
      words.set(pose.v, row + 25);
      words.set(pose.w, row + 28);
      words.set(sub(pose.centre, pose.cm), row + 31);
      words[row + 34] = b.spec.windage ?? NaN;
      words[row + 35] = b.sphere ? 1 : 0;
      words[row + 36] = geometry.diameter;
      words.set(geometry.areas, row + 37);
      words[row + 40] = geometry.surfaceArea;
      words[row + 41] = geometry.equivalentArea;
      words[row + 42] = geometry.sphericity;
      words[row + 43] = geometry.pressureCoefficient;
      if (geometry.capsule) {
        words[row + 44] = geometry.capsule.radius;
        words[row + 45] = geometry.capsule.halfHeight;
      }
      // The relative wind of still air: against the body's own way.
      words[row + 46] = -pose.v[0];
      words[row + 47] = -pose.v[2];
      words[row + 60] = geometry.box ? 1 : 0;
      b.windRow = rows++;
    }
    this.windRows = rows;
    if (rows === 0) return;
    const kernel = this.native!.kernel,
      job = this.hydro!.job,
      pool = this.pool,
      at = windage.rows.byteOffset,
      scratch = windage.scratch.byteOffset;
    if (job && pool)
      (regionWords(this.host.memory, job) as Uint32Array).set([at, scratch, rows, windage.scratchBytes], 6);
    // Four silhouettes a row at most, and the round that closes the last.
    for (let round = 0; round < 5; round++) {
      const result =
        job && pool
          ? pool.phase(2, () => kernel.loads_thread_phase(job.byteOffset, 2, 0, pool.count))
          : kernel.loads_wind(at, rows, 0, rows, scratch, windage.scratchBytes);
      if (result !== 0)
        throw invalidLoad('The loads kernel refused the windage batch; rebuild the optional Wasm assets.');
      this.windRounds++;
      let waiting = false;
      for (const b of this.bodies) {
        const row = b.windRow * LOADS_WIND_WORDS;
        if (b.windRow < 0 || words[row] !== 1) continue;
        const { centre } = b.pose!,
          air = wind.sample(
            centre[0] + words[row + 50]!,
            centre[1] + words[row + 51]!,
            centre[2] + words[row + 52]!,
            t,
            this.sample,
          );
        if (!(Number.isFinite(air.density) && air.density >= 0 && air.velocity.every(Number.isFinite)))
          throw invalidLoad('Invalid air field; return finite wind velocity and nonnegative density at the body.');
        words.set(air.velocity, row + 53);
        words[row + 56] = air.density;
        words[row + 57] = air.temperature;
        waiting = true;
      }
      if (!waiting) break;
    }
    for (let row = 0; row < rows * LOADS_WIND_WORDS; row += LOADS_WIND_WORDS) {
      this.windSilhouettes += words[row + 2]!;
      this.windHeights += words[row + 61]!;
      if (words[row] !== 2 && words[row] !== 3) this.windLeft++;
    }
  }

  /** A native mesh row's unit-weight wrench, as `meshHydrostatics` writes it. */
  private readHydro(row: number, out: WettedLoads): void {
    const words = regionWords(this.host.memory, this.hydro!.output) as Float64Array,
      at = row * LOADS_HYDRO_OUTPUT_WORDS;
    out.force[0] = words[at]!;
    out.force[1] = words[at + 1]!;
    out.force[2] = words[at + 2]!;
    out.torque[0] = words[at + 3]!;
    out.torque[1] = words[at + 4]!;
    out.torque[2] = words[at + 5]!;
    out.area = words[at + 6]!;
  }

  /**
   * The carried water's loads as a body's draft changes (KB-LOADS-ADDEDRATE1). The water a body carries has the kinetic
   * energy T = (1/2) u^T A(q) u, with u the body's velocity and spin against the water's and A = V(q) K: K the added
   * inertia a cubic metre under water, V the submerged volume at the pose q. Lagrange's equations (Lamb 1932, art.
   * 135 to 137) give the water's load on the body as -d(A u)/dt + dT/dq: the rate of the momentum the water carries,
   * and the gradient of its energy over the pose, (1/2) (u^T K u) dV/dq. Along the motion the second gives back half
   * of the first's (dA/dt) u, so the body and its water keep (1/2) u^T (m + A) u plus the potential; the first alone
   * (von Karman's slamming force) loses (1/2) u^T (dA/dt) u going in and gains it coming out.
   *
   * In the step: the rigid step is symplectic Euler in the pose the loads are taken at (y = x + theta v dt, see
   * loadBody), so the load is the discrete Euler-Lagrange equation of L = dt ((1/2) u1^T (m + A(y0)) u1 - U(y0)):
   * (m + A(y0)) u1 = (m + A(y-1)) u0 + dt (F(y0) + (1/2) (u1^T K u1) dV/dq(y0)). Its first part, -(V0 - V-1) K u0 / dt,
   * goes on the row here, with the last step's volume as state; the second is quadratic in the velocity the step ends
   * with and is closed on it before the hold (closeRates). dV/dq is the buoyancy wrench's rate over the sea level:
   * dV/dx = -Awp up and dV/dtheta = -Awp (r x up), the waterplane's area and centroid, which are d/dh of the unit
   * buoyancy V up and of its moment, taken by a one-sided difference over a millionth of the body's height.
   *
   * A step in which the carried water changes by more than a tenth of the row's inertia does not resolve the entry or
   * exit, and the reversible form can then hand back more energy than the body brought. Such a step is taken as the
   * irreversible flow it is: going in, the momentum rate alone (the slam, which loses energy to the spray); coming
   * out, neither part (the water falls away with its momentum).
   */
  private carry(
    b: BodyRuntime,
    acc: BodyLoads,
    mass: number,
    pose: CarriedPose,
    t: number,
    dt: number,
    rho: number,
    v: Vec3,
    w: Vec3,
    flow: Vec3,
    submerged: number,
    before: number,
    moment: Vec3,
  ): void {
    const change = submerged - before,
      resolved = b.carriedScale * Math.abs(change) <= CARRIED_STEP * (mass + b.carriedScale * submerged);
    if (!resolved && change < 0) return;
    const inertia = new Float64Array(36);
    if (b.coupledRadiation) coupledInertia(b.coupledRadiation, pose.q, b.volume, inertia);
    else
      for (let axis = 0; axis < 3; axis++) {
        const e = pose.axesWorld[axis]!;
        for (let i = 0; i < 3; i++)
          for (let j = 0; j < 3; j++) {
            inertia[6 * i + j]! += rho * b.addedMass[axis]! * e[i]! * e[j]!;
            inertia[6 * (i + 3) + j + 3]! += rho * b.addedInertia[axis]! * e[i]! * e[j]!;
          }
      }
    // The momentum the water gained or shed over the step, against the water's own velocity.
    const u = [v[0] - flow[0], v[1] - flow[1], v[2] - flow[2], w[0], w[1], w[2]];
    for (let i = 0; i < 6; i++) {
      let carriedMomentum = 0;
      for (let j = 0; j < 6; j++) carriedMomentum += inertia[6 * i + j]! * u[j]!;
      const load = (-change / dt) * carriedMomentum;
      if (i < 3) acc.force[i]! += load;
      else acc.torque[i - 3]! += load;
    }
    if (!resolved || submerged <= 0 || submerged >= b.volume) return;
    const lift = pose.half * HYDRO_LIFT,
      raised = this.displaced(b, pose, lift, t),
      gradient = new Float64Array(6);
    gradient[1] = -(raised[0] - submerged) / lift;
    for (let k = 0; k < 3; k++) gradient[3 + k] = -(raised[1 + k]! - moment[k]!) / lift;
    (acc.rates ??= []).push({ inertia, gradient, flow: [flow[0], flow[1], flow[2]] });
  }

  /** The submerged volume and the unit buoyancy's moment about the centre of mass with the sea `lift` higher. */
  private displaced(b: BodyRuntime, pose: CarriedPose, lift: number, t: number): [number, number, number, number] {
    const out = this.gradientLoads,
      { hq, hcentre, hcm, haxes, half, hdepth } = pose;
    if (pose.lifted >= 0) {
      // The native batch took this pose with the sea `lift` higher: the same evaluation, already made.
      if (b.mesh) {
        this.readHydro(pose.lifted, out);
        return [Math.max(0, Math.min(b.volume, out.force[1])), out.torque[0], 0, out.torque[2]];
      }
      const words = regionWords(this.host.memory, this.hydro!.output) as Float64Array,
        row = pose.lifted * LOADS_HYDRO_OUTPUT_WORDS,
        volume = b.capsule ? words[row]! : b.volume * words[row]!,
        arm = add(sub(hcentre, hcm), [words[row + 1]!, words[row + 2]!, words[row + 3]!]);
      return [volume, -arm[2] * volume, 0, arm[0] * volume];
    }
    if (b.spec.pressureModel === 'surface') {
      wettedLoads(
        b.mesh!,
        { position: hcentre, rotation: hq },
        {
          elevation: (x, z, time) => this.sea.elevation(x, z, time) + lift,
          pressure: (x, y, z, time) => Math.max(0, this.sea.elevation(x, z, time) + lift - y),
        },
        t,
        hcm,
        out,
      );
      return [Math.max(0, Math.min(b.volume, out.force[1])), out.torque[0], out.torque[1], out.torque[2]];
    }
    if (b.mesh) {
      meshHydrostatics(b.mesh, hq, hdepth + lift, sub(hcm, hcentre), out);
      return [Math.max(0, Math.min(b.volume, out.force[1])), out.torque[0], 0, out.torque[2]];
    }
    const offset: Vec3 = [0, 0, 0],
      volume = b.capsule
        ? capsuleHydrostatics(b.capsule, haxes[1], hdepth + lift, b.volume, offset)
        : b.volume * ellipsoidHydrostatics(b.axes, haxes, half, hdepth + lift, offset),
      arm = add(sub(hcentre, hcm), offset);
    return [volume, -arm[2] * volume, 0, arm[0] * volume];
  }

  /**
   * Closes each row's draft-gradient loads on the velocity its step ends with: u1 = u* + sum_j S_j d_j, with u* the end
   * velocity under the row's other loads, d_j the velocity half a unit of gradient j gives and S_j = u1^T K_j u1. The
   * fixed point contracts by the share of the row's inertia the carried water changes by in the step (CARRIED_STEP
   * at most, twice over), so its 16 passes reach rounding.
   */
  private closeRates(bodies: Float32Array, mobility: Float32Array | undefined, dt: number): void {
    for (const [row, r] of this.rows) {
      const rates = r.rates;
      if (!rates) continue;
      const at = row * BODY_WORDS,
        free = freeTranslation(mobility, row),
        angular = mobility ?? bodies,
        inertiaAt = mobility ? row * BODY_MOBILITY_WORDS + 3 : at + 17,
        xx = angular[inertiaAt]!,
        xy = angular[inertiaAt + 1]!,
        xz = angular[inertiaAt + 2]!,
        yy = angular[inertiaAt + 3]!,
        yz = angular[inertiaAt + 4]!,
        zz = angular[inertiaAt + 5]!,
        spin = [xx, xy, xz, xy, yy, yz, xz, yz, zz],
        // The dry mobility: 1 / m along each free axis, and the inverse inertia.
        D = new Float64Array(36);
      for (let i = 0; i < 3; i++) {
        D[7 * i] = free[i]! / r.mass;
        for (let j = 0; j < 3; j++) D[6 * (i + 3) + j + 3] = spin[3 * i + j]!;
      }
      // (1 + A D) held = wrench, as the hold solves it; the step then adds dt D held to the velocity.
      const A = new Float64Array(36);
      if (r.coupled) A.set(r.coupled);
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) {
          A[6 * i + j]! += r.added[3 * i + j]!;
          if (r.rotational) A[6 * (i + 3) + j + 3]! += r.rotational[3 * i + j]!;
        }
      const system = new Float64Array(36);
      for (let i = 0; i < 6; i++)
        for (let j = 0; j < 6; j++) {
          let entry = i === j ? 1 : 0;
          for (let k = 0; k < 6; k++) entry += A[6 * i + k]! * D[6 * k + j]!;
          system[6 * i + j] = entry;
        }
      const gain = (wrench: number[]): number[] => {
        const held = solve6(system, wrench);
        return held.map((_, i) => {
          let rate = 0;
          for (let k = 0; k < 6; k++) rate += D[6 * i + k]! * held[k]!;
          return dt * rate;
        });
      };
      const start = gain([r.force[0], r.force[1] - r.mass * this.g, r.force[2], r.torque[0], r.torque[1], r.torque[2]]);
      for (let i = 0; i < 6; i++) start[i]! += bodies[at + 10 + i]!;
      const steps = rates.map((rate) => gain(Array.from(rate.gradient, (g) => 0.5 * g))),
        energy = (rate: CarriedRate, u: readonly number[]): number => {
          const x = [u[0]! - rate.flow[0], u[1]! - rate.flow[1], u[2]! - rate.flow[2], u[3]!, u[4]!, u[5]!];
          let sum = 0;
          for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) sum += x[i]! * rate.inertia[6 * i + j]! * x[j]!;
          return sum;
        },
        S = rates.map((rate) => energy(rate, start));
      for (let pass = 0; pass < 16; pass++) {
        const end = start.slice();
        for (const [j, step] of steps.entries()) for (let i = 0; i < 6; i++) end[i]! += S[j]! * step[i]!;
        let moved = false;
        for (const [j, rate] of rates.entries()) {
          const next = energy(rate, end);
          if (next !== S[j]) moved = true;
          S[j] = next;
        }
        if (!moved) break;
      }
      for (const [j, rate] of rates.entries())
        for (let k = 0; k < 3; k++) {
          r.force[k]! += 0.5 * S[j]! * rate.gradient[k]!;
          r.torque[k]! += 0.5 * S[j]! * rate.gradient[3 + k]!;
        }
      if (!r.force.every(Number.isFinite) || !r.torque.every(Number.isFinite))
        throw invalidLoad('Non-finite carried-water load; supply physical SI inertia and velocities.');
    }
  }

  /** The loads gathered for a body row this step. */
  private rows = new Map<number, BodyLoads>();
  private rowOf(row: number, mass: number): BodyLoads {
    let r = this.rows.get(row);
    if (!r) {
      r = { mass, force: [0, 0, 0], torque: [0, 0, 0], added: new Float64Array(9) };
      this.rows.set(row, r);
    }
    return r;
  }

  /** Writes each dry-body wrench that produces the acceleration of the body and its carried water. */
  private hold(out: Float64Array, bodies: Float32Array | undefined, mobility: Float32Array | undefined): void {
    for (const [row, r] of this.rows) {
      const m = r.mass,
        W: Vec3 = [0, -m * this.g, 0],
        F = add(r.force, W),
        at = row * FORCE_WORDS,
        free = freeTranslation(mobility, row),
        angular = mobility ?? bodies,
        inertia = mobility ? row * BODY_MOBILITY_WORDS + 3 : row * BODY_WORDS + 17;
      if (r.coupled && bodies) {
        const held = holdCoupledRadiation(r.coupled, r.added, r.rotational, scale(free, 1 / m), angular!, inertia, [
          ...F,
          ...r.torque,
        ]);
        for (let k = 0; k < 3; k++) {
          out[at + k]! += held[k]! - W[k]!;
          out[at + 3 + k]! += held[k + 3]!;
        }
        continue;
      }
      const M = projectTranslation(r.added, free);
      for (let k = 0; k < 3; k++) M[4 * k]! += m;
      const inverse = invert3(M),
        held: Vec3 = [0, 0, 0];
      for (let k = 0; k < 3; k++)
        held[k] = m * (inverse[3 * k]! * F[0] + inverse[3 * k + 1]! * F[1] + inverse[3 * k + 2]! * F[2]);
      const torque = r.rotational && angular ? holdTorque(r.torque, r.rotational, angular, inertia) : r.torque;
      for (let k = 0; k < 3; k++) {
        out[at + k]! += held[k]! - W[k]!;
        out[at + 3 + k]! += torque[k]!;
      }
    }
    this.rows.clear();
  }

  private holdNative(
    bodies: Float32Array,
    { kernel, scratch }: { kernel: LoadsKernel; scratch: Region },
    mobility: Float32Array | undefined,
  ): void {
    const words = regionWords(this.host.memory, scratch) as Float64Array;
    // Keep ordinary 32-word rows at the front and coupled rows at the end of one arena region.
    let regular = 0;
    let coupled = words.length;
    for (const [row, load] of this.rows) {
      const matrix = load.coupled;
      const at = matrix ? coupled - LOADS_KERNEL_COUPLED_WORDS : regular;
      if (matrix) coupled = at;
      else regular += LOADS_KERNEL_WORDS;
      words[at] = row;
      words[at + 1] = load.mass;
      words.set(load.force, at + 2);
      words.set(load.torque, at + 5);
      if (matrix) {
        for (let i = 0; i < 3; i++)
          for (let j = 0; j < 3; j++) {
            const axis = 3 * i + j;
            words[at + 8 + axis] = matrix[6 * i + j]! + load.added[axis]!;
            const angular = matrix[6 * (i + 3) + j + 3]!;
            words[at + 17 + axis] = load.rotational ? angular + load.rotational[axis]! : angular;
            words[at + LOADS_KERNEL_WORDS + axis] = matrix[6 * i + j + 3]!;
          }
      } else {
        words.set(mobility ? projectTranslation(load.added, freeTranslation(mobility, row)) : load.added, at + 8);
        if (load.rotational) words.set(load.rotational, at + 17);
        else words.fill(0, at + 17, at + 26);
      }
      const angular = mobility ?? bodies;
      const inertia = mobility ? row * BODY_MOBILITY_WORDS + 3 : row * BODY_WORDS + 17;
      for (let axis = 0; axis < 6; axis++) words[at + 26 + axis] = angular[inertia + axis]!;
    }
    const forceRows = this.forces.byteLength / (FORCE_WORDS * 8);
    const run = (hold: LoadsKernel['loads_hold'], from: number, count: number): void => {
      if (count === 0) return;
      const result = hold(scratch.byteOffset + from * 8, count, this.forces.byteOffset, forceRows, this.g);
      if (result !== 0)
        throw invalidLoad(
          `Cannot hold hydrodynamic loads at batch row ${result}; supply finite wrenches and physical inertia.`,
        );
      this.batchCalls++;
    };
    run(kernel.loads_hold, 0, regular / LOADS_KERNEL_WORDS);
    const holdCoupled = mobility
      ? (input: number, count: number, output: number, capacity: number, gravity: number) =>
          kernel.loads_hold_coupled_mobility(input, count, output, capacity, gravity, mobility.byteOffset)
      : kernel.loads_hold_coupled;
    run(holdCoupled, coupled, (words.length - coupled) / LOADS_KERNEL_COUPLED_WORDS);
    this.rows.clear();
  }

  /** A member's Morison load at two Gauss points, with its wake oscillator. */
  private loadMember(
    m: LoadMember,
    index: number,
    bodies: Float32Array | undefined,
    t: number,
    dt: number,
    rho: number,
    wakes: Float64Array,
    wakeMotion: Float64Array | undefined,
  ): void {
    const coupled = m.vortexCoupling === 'body-acceleration';
    const motionAt = 4 * index;
    let from: Vec3 = [m.from[0], m.from[1], m.from[2]],
      to: Vec3 = [m.to[0], m.to[1], m.to[2]],
      v: Vec3 = [0, 0, 0],
      w: Vec3 = [0, 0, 0],
      cm: Vec3 = [0, 0, 0],
      mass = 0,
      onBody = false;
    if (coupled) {
      // A circular member uses a canonical local direction for its wake and wet quadrature.
      const first = to.findIndex((coordinate, k) => coordinate !== from[k]);
      if (to[first]! < from[first]!) [from, to] = [to, from];
    }
    if (m.row !== undefined) {
      const at = m.row * BODY_WORDS;
      if (!bodies || at + BODY_WORDS > bodies.length || bodies[at + 23] !== 1) {
        if (coupled) {
          resetMemberWake(wakes, wakeMotion!, index);
          const report = this.memberLoads[index]!;
          report.force = [0, 0, 0];
          report.lift = 0;
        }
        return;
      }
      const q: [number, number, number, number] = [bodies[at + 3]!, bodies[at + 4]!, bodies[at + 5]!, bodies[at + 6]!],
        origin: Vec3 = [bodies[at]!, bodies[at + 1]!, bodies[at + 2]!];
      from = add(origin, rotate(q, from));
      to = add(origin, rotate(q, to));
      v = [bodies[at + 10]!, bodies[at + 11]!, bodies[at + 12]!];
      w = [bodies[at + 13]!, bodies[at + 14]!, bodies[at + 15]!];
      cm = [bodies[at + 7]!, bodies[at + 8]!, bodies[at + 9]!];
      mass = bodies[at + 16]! > 0 ? 1 / bodies[at + 16]! : 0;
      if (mass === 0) return;
      onBody = true;
    } else {
      const offset = this.offsetOf(this.cell);
      from = sub(from, offset);
      to = sub(to, offset);
    }
    const axis = sub(to, from),
      length = Math.sqrt(dot(axis, axis));
    if (!(length > 0)) return;
    const d0 = this.sea.elevation(from[0], from[2], t) - from[1];
    const d1 = this.sea.elevation(to[0], to[2], t) - to[1];
    if (!(Number.isFinite(d0) && Number.isFinite(d1)))
      throw invalidLoad('Non-finite member submergence; return a finite water elevation at both member ends.');
    const wetFrom = d0 < 0 && d1 > 0 ? -d0 / (d1 - d0) : 0;
    const wetTo = d1 < 0 && d0 > 0 ? d0 / (d0 - d1) : 1;
    const wet = d0 <= 0 && d1 <= 0 ? 0 : wetTo - wetFrom;
    const e = scale(axis, 1 / length),
      D = m.diameter,
      area = (Math.PI * D * D) / 4,
      roughness = (m.roughness ?? (m.coefficients === 'sarpkaya-1976' ? 0 : 5e-5)) / D,
      period = m.period ?? 8,
      total: Vec3 = [0, 0, 0],
      moment: Vec3 = [0, 0, 0],
      added = new Float64Array(9);
    const incident = coupled ? ([0, 0, 0] as Vec3) : undefined;
    let liftSum = 0,
      wetSpeed = 0,
      across: Vec3 = [0, 0, 0];
    // Clip the segment against its linear waterline before the two-point Gauss integration.
    for (const g of [0.5 - 0.5 / Math.sqrt(3), 0.5 + 0.5 / Math.sqrt(3)]) {
      if (!(wet > 0)) break;
      const p = add(from, scale(axis, wetFrom + g * wet));
      const u = this.water(p[0], p[1], p[2], t, [0, 0, 0]),
        a = this.acceleration(p[0], p[1], p[2], t, [0, 0, 0]),
        vp = onBody ? add(v, cross(w, sub(p, cm))) : ([0, 0, 0] as Vec3),
        vr = sub(u, vp),
        vrN = sub(vr, scale(e, dot(vr, e))),
        aN = sub(a, scale(e, dot(a, e))),
        speedN = Math.sqrt(dot(vrN, vrN)),
        speed = Math.sqrt(dot(vr, vr)),
        orbital = Number.isFinite(period)
          ? memberOrbit(
              u,
              this.water(p[0], p[1], p[2], t + period / 4, [0, 0, 0]),
              this.water(p[0], p[1], p[2], t + period / 2, [0, 0, 0]),
              vp,
              e,
            )
          : { peak: 0, mean: speedN },
        kc = Number.isFinite(period) ? (orbital.peak * period) / D : 0,
        re = ((orbital.peak + orbital.mean) * D) / this.nu,
        dnv = cylinderCoefficients(kc, roughness, orbital.mean, orbital.peak, re),
        { drag, addedMass } =
          m.coefficients === 'sarpkaya-1976' && orbital.peak > 0 && Number.isFinite(period)
            ? smoothOscillatoryCylinder(kc, (D * D) / (this.nu * period), orbital.mean / orbital.peak, dnv)
            : dnv,
        half = (length * wet) / 2,
        // Normal: rho A a + rho C_A A a, the water's acceleration, and the drag; the member's own acceleration's added mass
        // rho C_A A (I - e e^T) per length is held implicitly with its body.
        fN = add(scale(aN, rho * area * (1 + addedMass) * half), scale(vrN, 0.5 * rho * drag * D * speedN * half)),
        // Eames: the angle phi between the flow and the member, cos phi along it, sin phi across.
        cosPhi = speed > 0 ? Math.abs(dot(vr, e)) / speed : 0,
        sinPhi = speed > 0 ? speedN / speed : 0,
        tangent = 0.5 * rho * tangentialDrag(drag, sinPhi, cosPhi) * D * speed * speed * half * Math.sign(dot(vr, e)),
        f = add(fN, scale(e, tangent));
      if (onBody) {
        const ma = rho * addedMass * area * half;
        for (let r = 0; r < 3; r++)
          for (let c = 0; c < 3; c++) added[3 * r + c]! += ma * ((r === c ? 1 : 0) - e[r]! * e[c]!);
      }
      for (let k = 0; k < 3; k++) total[k]! += f[k]!;
      const arm = onBody ? cross(sub(p, cm), f) : ([0, 0, 0] as Vec3);
      for (let k = 0; k < 3; k++) moment[k]! += arm[k]!;
      if (incident) {
        const perpendicular = sub(u, scale(e, dot(u, e)));
        const stream = Math.sqrt(dot(perpendicular, perpendicular));
        if (!Number.isFinite(stream)) throw invalidLoad('Use a finite incident water speed for rigid vortex coupling.');
        if (stream > 0) {
          // The shedding frequency uses the incident streamwise speed in the cylinder's frame.
          // Body motion transverse to that direction drives q through acceleration.
          const inline = (stream - dot(vp, perpendicular) / stream) / (2 * stream);
          for (let k = 0; k < 3; k++) incident[k]! += inline * perpendicular[k]!;
        }
      } else {
        wetSpeed = Math.max(wetSpeed, speedN);
        if (speedN > 0) across = normalise(cross(e, vrN));
      }
      liftSum += half;
    }
    let liftCoefficient = 0;
    if (incident) {
      wetSpeed = Math.sqrt(dot(incident, incident));
      const motion = wakeMotion!;
      if (!Number.isFinite(wetSpeed)) throw invalidLoad('Use a finite incident water speed for rigid vortex coupling.');
      if (wetSpeed > 0 && wet > 0) {
        across = normalise(cross(e, incident));
        const midpoint = add(from, scale(axis, 0.5));
        const velocity = add(v, cross(w, sub(midpoint, cm)));
        const elapsed = t - motion[motionAt + 3]!;
        const previous: Vec3 = [motion[motionAt]!, motion[motionAt + 1]!, motion[motionAt + 2]!];
        const acceleration =
          motion[motionAt + 3]! > 0 && elapsed > 0 ? dot(sub(velocity, previous), across) / elapsed : 0;
        const omega = (2 * Math.PI * (m.vortex?.strouhal ?? 0.2) * wetSpeed) / D;
        // Facchinetti, de Langre and Biolley (2004), Eqs. 5, 9 and 14. Their A=12 uses the material
        // acceleration, in m/s², divided by diameter. Lift is coherent over the clipped wet interval.
        const drive = (12 * acceleration) / D;
        if (!Number.isFinite(drive))
          throw invalidLoad('Choose a physical member diameter and acceleration for the vortex oscillator.');
        if (!(omega > 0 && omega * dt < Math.PI))
          throw invalidLoad(
            'Resolve vortex shedding below the world step’s Nyquist frequency; raise the Loads and rigid rates or use a larger member diameter.',
          );
        const prior = wakes[2 * index]!;
        const priorDerivative = wakes[2 * index + 1]!;
        const q = wakeStep(wakes, index, omega, drive, dt);
        liftCoefficient = ((m.vortex?.lift ?? 0.3) * q) / 2;
        const lift = scale(across, 0.5 * rho * wetSpeed * wetSpeed * D * liftSum * liftCoefficient);
        const centreOfLift = add(from, scale(axis, (wetFrom + wetTo) / 2));
        const torque = cross(sub(centreOfLift, cm), lift);
        if (![q, wakes[2 * index + 1]!, ...lift, ...torque].every(Number.isFinite)) {
          wakes[2 * index] = prior;
          wakes[2 * index + 1] = priorDerivative;
          throw invalidLoad(
            'Use smaller vortex forcing or a finer fixed world step to keep the wake and wrench finite.',
          );
        }
        motion.set(velocity, motionAt);
        motion[motionAt + 3] = t;
        for (let k = 0; k < 3; k++) {
          total[k]! += lift[k]!;
          moment[k]! += torque[k]!;
        }
      } else resetMemberWake(wakes, motion, index);
    } else if (m.vortex && wetSpeed > 0) {
      const st = m.vortex.strouhal ?? 0.2,
        cl0 = m.vortex.lift ?? 0.3,
        wf = (2 * Math.PI * st * wetSpeed) / D,
        q = wakeStep(wakes, index, wf, 0, dt),
        lift = 0.25 * rho * wetSpeed * wetSpeed * D * cl0 * q;
      for (let k = 0; k < 3; k++) total[k]! += lift * liftSum * across[k]!;
      liftCoefficient = lift / (0.5 * rho * wetSpeed * wetSpeed * D);
    }
    const report = this.memberLoads[index]!;
    report.force = [total[0], total[1], total[2]];
    report.lift = liftCoefficient;
    if (onBody) {
      const acc = this.rowOf(m.row!, mass);
      for (let k = 0; k < 3; k++) {
        acc.force[k]! += total[k]!;
        acc.torque[k]! += moment[k]!;
      }
      for (let k = 0; k < 9; k++) acc.added[k]! += added[k]!;
    }
  }

  /** Member `index`'s load from the last step (a fixed pile's is what it holds the water with). */
  /**
   * What the water did to compact body `index` (its place in `bodies`) at the last step: displaced volume, centre of
   * buoyancy, buoyancy and the other loads. A mesh's centre of buoyancy is integrated when asked.
   * @throws MargoError `unsupported` (errors#hydrodynamic-loads) for an index that names no body.
   */
  bodyLoad(index: number): BodyLoad {
    const b = this.bodies[index];
    if (!b) throw invalidLoad(`There is no body ${index}; pass 0 to ${this.bodies.length - 1}.`);
    const l = b.last,
      offset: Vec3 =
        l.submerged > 0
          ? b.mesh
            ? meshBuoyancyCentre(b.mesh, l.rotation, l.depth, [0, 0, 0])
            : [l.offset[0], l.offset[1], l.offset[2]]
          : [0, 0, 0];
    return {
      active: l.active,
      submerged: l.submerged,
      wet: l.submerged / b.volume,
      centre: [l.centre[0], l.centre[1], l.centre[2]],
      centreOfBuoyancy: add(l.centre, offset),
      depth: l.depth,
      buoyancy: [l.buoyancy[0], l.buoyancy[1], l.buoyancy[2]],
      force: [l.force[0], l.force[1], l.force[2]],
      ...(b.plate && { plate: { ...b.plate.last } }),
      ...(b.waves && {
        waves: {
          settled: b.waves.settled,
          given: b.waves.settled ? b.waves.exchange.given : 0,
          radiated: b.waves.settled ? b.waves.exchange.radiated : 0,
          held: b.waves.settled ? b.waves.exchange.held : 0,
          force: b.waves.settled ? ([...b.waves.exchange.force] as Vec3) : [0, 0, 0],
          torque: b.waves.settled ? ([...b.waves.exchange.torque] as Vec3) : [0, 0, 0],
        },
      }),
    };
  }

  /**
   * The debug view of the compact bodies at the last step, for `PhysicsDebugView.add(loads)`
   * (`@margoengine/physics/debug-view`): each body's edges below the water (blue), its waterline on the water drawn now
   * (white), its centre of buoyancy (magenta cross), its buoyancy (cyan) and the water's other loads (orange). In the
   * solver's origin cell.
   * @throws MargoError `unsupported` (errors#hydrodynamic-loads) for a `forceScale` that is not positive and finite.
   */
  debugRender(options: LoadDebugOptions = {}): LoadLines {
    const { submerged = true, waterline = true, centreOfBuoyancy = true, forces = true, forceScale } = options;
    if (forceScale !== undefined && !(forceScale > 0 && Number.isFinite(forceScale)))
      throw invalidLoad('Invalid debug force scale; pass metres per newton above 0, or leave it out.');
    const out = new LineSink();
    this.bodies.forEach((b, index) => {
      const l = b.last;
      if (!l.active) return;
      if (submerged || waterline) {
        b.outline ??= b.mesh ?? analyticOutline(b.axes, b.frame, b.capsule);
        drawWetted(out, b.outline, l.centre, l.rotation, (x, z) => b.sea.elevation(x, z, l.time), submerged, waterline);
      }
      if (!(l.submerged > 0)) return;
      const load = this.bodyLoad(index),
        size = 2 * pow(b.volume, 1 / 3),
        perNewton = forceScale ?? size / (this.sea.density * this.g * b.volume);
      if (centreOfBuoyancy) out.cross(load.centreOfBuoyancy, 0.08 * size, BUOYANCY_CENTRE);
      if (forces) {
        out.arrow(load.centreOfBuoyancy, scale(load.buoyancy, perNewton), BUOYANCY);
        out.arrow(load.centre, scale(load.force, perNewton), LOAD);
      }
    });
    return out.lines();
  }

  memberLoad(index: number): MemberLoad {
    const load = this.memberLoads[index];
    if (!load) throw invalidLoad(`There is no member ${index}; pass 0 to ${this.memberLoads.length - 1}.`);
    return load;
  }

  importPorts(_tick: number): void {}

  exportPorts(tick: number): readonly Port[] {
    return [{ field: BODY_FORCES_FIELD.name, region: this.forces, tick, cell: this.cell }];
  }

  stateRegions(): readonly Region[] {
    const regions = [this.wakes];
    if (this.history) regions.push(this.history);
    if (this.carried) regions.push(this.carried);
    if (this.wakeMotion) regions.push(this.wakeMotion);
    return regions;
  }

  extraState(): readonly Region[] {
    return [this.forces];
  }
}

/** The largest horizontal section of the shape in any attitude, m²: an ellipsoid's or box's two largest axes, a capsule lying down. */
/**
 * A plate's rotational added inertia per displaced kilogram, m^2: the elliptic section's pi rho l (a^2 - b^2)^2 / 8 (APW
 * 2005, section 3) about its span (a the semi-chord, l the span) and, the same strip turned, about its chord (a the
 * semi-span, l the chord); none about its normal.
 */
function plateAddedInertia(plate: NonNullable<BodyRuntime['plate']>, half: Vec3, volume: number): Vec3 {
  const a = half[plate.chord]!,
    b = half[plate.normal]!,
    l = half[plate.span]!,
    out: Vec3 = [0, 0, 0];
  out[plate.span] = (Math.PI * 2 * l * (a * a - b * b) * (a * a - b * b)) / (8 * volume);
  out[plate.chord] = (Math.PI * 2 * a * (l * l - b * b) * (l * l - b * b)) / (8 * volume);
  return out;
}

function largestWaterplane(axes: Vec3, box: Vec3 | undefined, capsule: CapsuleDimensions | undefined): number {
  if (capsule)
    return Math.max(
      Math.PI * capsule.radius * capsule.radius,
      4 * capsule.radius * capsule.halfHeight + Math.PI * capsule.radius * capsule.radius,
    );
  const [a, b] = [...(box ?? axes)].sort((x, y) => y - x) as Vec3;
  return box ? 4 * a * b : Math.PI * a * b;
}

function resetMemberWake(wakes: Float64Array, motion: Float64Array, index: number): void {
  wakes[2 * index] = 2;
  wakes[2 * index + 1] = 0;
  motion.fill(0, 4 * index, 4 * (index + 1));
}

function addInertiaAxis(matrix: Float64Array, direction: Vec3, coefficient: number): void {
  for (let row = 0; row < 3; row++)
    for (let column = 0; column < 3; column++)
      matrix[row * 3 + column]! += coefficient * direction[row]! * direction[column]!;
}

function addRadiationWrench(loads: BodyLoads, direction: Vec3, angular: boolean, load: number, inertia: number): void {
  const wrench = angular ? loads.torque : loads.force;
  for (let axis = 0; axis < 3; axis++) wrench[axis]! += load * direction[axis]!;
  if (inertia > 0)
    addInertiaAxis(angular ? (loads.rotational ??= new Float64Array(9)) : loads.added, direction, inertia);
}

/** The poses a compact body's loads were taken at: the step's start (q, axesWorld) and its energy-neutral pose. */
interface CarriedPose {
  readonly q: [number, number, number, number];
  readonly hq: [number, number, number, number];
  readonly hcentre: Vec3;
  readonly hcm: Vec3;
  readonly haxes: [Vec3, Vec3, Vec3];
  readonly half: number;
  readonly hdepth: number;
  readonly axesWorld: [Vec3, Vec3, Vec3];
  /** The native batch's row holding this pose under a sea `half * HYDRO_LIFT` higher, or -1. */
  readonly lifted: number;
}

/** The share of a body's half-height the sea is lifted by to difference its buoyancy wrench: 2^-20. */
const HYDRO_LIFT = 1 / 1048576;

/** Solves a 6 by 6 system by elimination with partial pivoting; the system is left as given. */
function solve6(matrix: Float64Array, right: number[]): number[] {
  const m = Float64Array.from(matrix),
    x = right.slice();
  for (let i = 0; i < 6; i++) {
    let pivot = i;
    for (let k = i + 1; k < 6; k++) if (Math.abs(m[6 * k + i]!) > Math.abs(m[6 * pivot + i]!)) pivot = k;
    if (pivot !== i) {
      for (let j = 0; j < 6; j++) [m[6 * i + j], m[6 * pivot + j]] = [m[6 * pivot + j]!, m[6 * i + j]!];
      [x[i], x[pivot]] = [x[pivot]!, x[i]!];
    }
    const diagonal = m[7 * i]!;
    if (!(Number.isFinite(diagonal) && diagonal !== 0))
      throw invalidLoad('Cannot hold the carried water; use physical SI inertia and force values.');
    for (let k = i + 1; k < 6; k++) {
      const factor = m[6 * k + i]! / diagonal;
      for (let j = i; j < 6; j++) m[6 * k + j]! -= factor * m[6 * i + j]!;
      x[k]! -= factor * x[i]!;
    }
  }
  for (let i = 5; i >= 0; i--) {
    for (let k = i + 1; k < 6; k++) x[i]! -= m[6 * i + k]! * x[k]!;
    x[i]! /= m[7 * i]!;
  }
  return x;
}

function freeTranslation(mobility: Float32Array | undefined, row: number): Vec3 {
  if (!mobility) return [1, 1, 1];
  const at = row * BODY_MOBILITY_WORDS;
  const x = mobility[at]!,
    y = mobility[at + 1]!,
    z = mobility[at + 2]!;
  if (![x, y, z].every((value) => Number.isFinite(value) && value >= 0))
    throw invalidLoad('Publish finite nonnegative linear inverse masses in the matching rigid mobility port.');
  return [Number(x > 0), Number(y > 0), Number(z > 0)];
}

function projectTranslation(added: Float64Array, free: Vec3): number[] {
  // Scale columns of A by the dry mobility. A locked row can still carry the hydrodynamic reaction.
  const [x, y, z] = free;
  return [
    added[0]! * x,
    added[1]! * y,
    added[2]! * z,
    added[3]! * x,
    added[4]! * y,
    added[5]! * z,
    added[6]! * x,
    added[7]! * y,
    added[8]! * z,
  ];
}

function holdTorque(torque: Vec3, added: Float64Array, bodies: Float32Array, at: number): Vec3 {
  // Solve (identity + A * dry mobility) * held = torque.
  const xx = bodies[at]!;
  const xy = bodies[at + 1]!;
  const xz = bodies[at + 2]!;
  const yy = bodies[at + 3]!;
  const yz = bodies[at + 4]!;
  const zz = bodies[at + 5]!;
  const mobility = [xx, xy, xz, xy, yy, yz, xz, yz, zz];
  const system = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let row = 0; row < 3; row++)
    for (let column = 0; column < 3; column++)
      for (let k = 0; k < 3; k++) system[row * 3 + column]! += added[row * 3 + k]! * mobility[k * 3 + column]!;
  const inverse = invert3(system);
  const held: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++)
    held[i] = inverse[i * 3]! * torque[0] + inverse[i * 3 + 1]! * torque[1] + inverse[i * 3 + 2]! * torque[2];
  if (!held.every(Number.isFinite))
    throw invalidLoad('Rotational water inertia exceeds numeric range; supply physical SI inertia and torque.');
  return held;
}

/** The rotation `q` turned by the angular velocity `w` (world axes) for `h` seconds: q + (h / 2) [w, 0] q, made a unit. */
function turnBy(
  q: readonly [number, number, number, number],
  w: readonly number[],
  h: number,
): [number, number, number, number] {
  const [x, y, z, s] = q,
    a = (w[0]! * h) / 2,
    b = (w[1]! * h) / 2,
    c = (w[2]! * h) / 2,
    nx = x + (s * a + b * z - c * y),
    ny = y + (s * b + c * x - a * z),
    nz = z + (s * c + a * y - b * x),
    ns = s - (a * x + b * y + c * z),
    length = Math.sqrt(nx * nx + ny * ny + nz * nz + ns * ns);
  return [nx / length, ny / length, nz / length, ns / length];
}

function rotate(q: readonly [number, number, number, number], v: readonly number[]): Vec3 {
  const [x, y, z, w] = q,
    tx = 2 * (y * v[2]! - z * v[1]!),
    ty = 2 * (z * v[0]! - x * v[2]!),
    tz = 2 * (x * v[1]! - y * v[0]!);
  return [v[0]! + w * tx + (y * tz - z * ty), v[1]! + w * ty + (z * tx - x * tz), v[2]! + w * tz + (x * ty - y * tx)];
}
function add(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
}
function sub(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
}
function scale(a: readonly number[], k: number): Vec3 {
  return [a[0]! * k, a[1]! * k, a[2]! * k];
}
function dot(a: readonly number[], b: readonly number[]): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}
function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}
function normalise(a: Vec3): Vec3 {
  const l = Math.sqrt(dot(a, a));
  return l > 0 ? scale(a, 1 / l) : [0, 0, 0];
}

/** The inverse of a 3 by 3 matrix, row-major. */
function invert3(m: readonly number[]): Float64Array {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number],
    A = e * i - f * h,
    B = -(d * i - f * g),
    C = d * h - e * g,
    det = a * A + b * B + c * C,
    out = new Float64Array(9);
  out[0] = A / det;
  out[1] = -(b * i - c * h) / det;
  out[2] = (b * f - c * e) / det;
  out[3] = B / det;
  out[4] = (a * i - c * g) / det;
  out[5] = -(a * f - c * d) / det;
  out[6] = C / det;
  out[7] = -(a * h - b * g) / det;
  out[8] = (a * e - b * d) / det;
  return out;
}
