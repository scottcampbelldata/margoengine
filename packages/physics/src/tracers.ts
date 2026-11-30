// Tracers and slicks in water (SEA-15 of docs/physics-solvers.md): dye, discoloured water, silt and cargo plumes and oil
// slicks as particles carried by the water's velocity at their depth, spread by turbulence, settling by grain size onto
// the bed or floating on the surface and drifting with the wind, as a solver of the physics framework. Each particle
// carries a mass of one material, so what was released, what is in the water and what lies on the bed always add up, and
// the colour of discoloured water follows the concentration of what is in it.
//
// - Turbulent spreading is a random walk: each step a particle moves by sqrt(2 K dt) times a standard normal number along
//   each axis, K the eddy diffusivity (horizontal and vertical), so a cloud's variance grows as 2 K t, the solution of
//   the diffusion equation (Einstein 1905; Taylor 1921), with the normal numbers from the framework's counter-based random
//   numbers by the Box-Muller transform (Box and Muller 1958).
// - A grain settles at Ferguson and Church's speed, w = R g D^2 / (C1 nu + sqrt(0.75 C2 R g D^3)), R = (rho_s - rho_w) /
//   rho_w, C1 = 18 (Stokes's limit), C2 the turbulent drag of the grain's shape (0.4 for spheres to 1.2 for angular natural
//   grains; R. I. Ferguson and M. Church, J. Sediment. Res. 74, 2004, as restated by Metelkin and Vowinckel,
//   arXiv:2410.12477, eqs. 2 and 3, read); a lighter-than-water droplet rises by the same law with R < 0.
// - Floating material (oil, fuel) stays on the surface and drifts with the water there plus a share of the wind 10 m above
//   it, the wind drift factor (3 percent by default, the traditional constant; Liu, Li and Mu, Frontiers in Marine Science
//   2023, read in its abstract).
//
// Finite oil spills add Fay's axisymmetric spreading and optional Stiver–Mackay evaporation. Use a depth profile for
// vertical turbulence where mixing varies with depth. Horizontal mixing can use a constant or a scale law.
// Settled parcels remain in the bed ledger. Breaking waves can entrain buoyant oil droplets from a finite slick.

import type {
  Bed,
  FlowField,
  FlowSample,
  SeaSurface,
  SeaSurfaceSample,
  WaveSpectrumSample,
  Wind,
} from '@margoengine/math/fields';
import { cos, exp, hypot, ln, pow, sin } from '@margoengine/math/pinned';
import { DEFAULT_GRAVITY, gravityMagnitude } from '@margoengine/math/gravity';
import { RandomStream, solverNumber } from '@margoengine/math/random';
import { oneMinusExp } from './ageing/processes.js';
import { SWIM_WAKE_FIELD, SWIM_WAKE_LAYOUT, SWIM_WAKE_WORDS } from './life/wake.js';
import { tracerError } from './tracer-errors.js';
import { type FinGapStress, finGapRimStress, type TracerFinGap } from './tracer-fin-gap.js';
import type { TracerRandomKernel } from './tracer-random-kernel.js';
import { BED_EROSION_GRID_FIELD, bedErosionFields } from './earth/bed-erosion.js';
import { BED_CHANGE_FIELD } from './earth/bed.js';
import { SharedTracerBedExchange, TracerBedExchange } from './tracer-bed.js';
import { type BedWashGrid, bedWashGrid, type TracerBedWash } from './tracer-bed-wash.js';
import {
  depthDiffusivity,
  type HorizontalDispersionLaw,
  horizontalDispersionLaw,
  horizontalSpread,
  type TracerDiffusionKnot,
  type TracerHorizontalDispersion,
  turbulentVerticalStep,
} from './tracer-diffusion.js';
import {
  advanceOilDissolution,
  type OilDissolution,
  oilDissolution,
  type TracerOilDissolution,
  type TracerOilSoluteMass,
} from './tracer-dissolution.js';
import {
  emulsionParameters,
  emulsionProperties,
  emulsionWaterVolume,
  emulsionWindFactor,
  type TracerOilEmulsion,
  type TracerOilEmulsification,
} from './tracer-emulsion.js';
import {
  type EvaporationRates,
  evaporatedFraction,
  evaporationRates,
  type TracerFingasOilEvaporation,
  type TracerOilEvaporation,
} from './tracer-evaporation.js';
import { type FayCoefficients, fayAreaTime, fayCoefficients, fayRadius, fedOilRadius } from './tracer-fay.js';
import {
  checkFlocConditions,
  flocDiameter,
  flocFallSpeed,
  flocShearLimit,
  type FlocKinetics,
  freshwaterFlocFallSpeed,
  type TracerFlocEnvironment,
  type TracerFreshwaterFlocSettling,
} from './tracer-floc.js';
import {
  oilBreaking,
  type OilDispersionLaw,
  oilDispersionLaw,
  type TracerLiOilDispersion,
  type TracerOilDispersion,
  type TracerOilDispersionOptions,
} from './tracer-oil-dispersion.js';
import { stokesAt, type StokesProfile, stokesProfile } from './tracer-stokes.js';
import { evaluateWallJet, wallJetProfile } from './tracer-wall-jet.js';
import {
  advanceFedWax,
  FED_WAX_FILM_MEAN,
  type FedWaxFilm,
  fedWaxFilm,
  fedWaxMassRadius,
  WAX_FILM_MEAN,
  waxLimit,
  waxMassRadius,
  waxRadius,
} from './tracer-wax.js';
import { BREACH_CARGO, HULL_BREACH_WORDS, HULL_BREACHES_FIELD } from './world/flooding.js';
import { regionWords } from './world/memory.js';
import type {
  Cell,
  FieldDescriptor,
  Port,
  RateLevel,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from './world/solver.js';

export {
  type SubmergedJet,
  type SubmergedJetWallFlowOptions,
  submergedJetWallFlow,
  submergedJetWallShear,
} from './tracer-wall-jet.js';
export {
  loadTracerRandomKernel,
  type TracerRandomKernel,
  type TracerRandomWorkCounts,
  type TracerRandomWorkerWork,
} from './tracer-random-kernel.js';
export type { TracerDiffusionKnot, TracerHorizontalDispersion } from './tracer-diffusion.js';
export type { TracerBedWash } from './tracer-bed-wash.js';
export type { TracerFinGap } from './tracer-fin-gap.js';
export type { TracerFingasOilEvaporation, TracerOilEvaporation } from './tracer-evaporation.js';
export { SwimVortexWake, type SwimVortexWakeParams } from './tracer-wake/solver.js';
export type { TracerOilEmulsion, TracerOilEmulsification } from './tracer-emulsion.js';
export type { TracerOilDissolution, TracerOilSolute, TracerOilSoluteMass } from './tracer-dissolution.js';
export type { TracerFlocConditions, TracerFlocEnvironment, TracerFreshwaterFlocSettling } from './tracer-floc.js';
export {
  johansenOilDropMedian,
  type TracerBreakerExposure,
  type TracerJohansenSpectrum,
  type TracerLiOilDispersion,
  type TracerOilDispersion,
} from './tracer-oil-dispersion.js';

/** The registry field of the tracers: each particle's position (x, y, z) and mass, owned by {@link TracerSolver}. */
export const TRACER_FIELD: FieldDescriptor = {
  name: 'tracers',
  kind: 'particleSet',
  quantity: 'mass',
  unit: 'kg',
  centring: 'particle',
};
/** The layout of a tracer solver's regions. */
export const TRACER_LAYOUT = 1;

/** What a tracer is made of. */
export interface TracerMaterial {
  /** Its density, kg/m^3: above the water's it sinks, below it rises; a dissolved dye takes the water's. */
  density: number;
  /** Grain or droplet diameter, m (default 0: dissolved, it neither settles nor rises). */
  diameter?: number;
  /** Turbulent drag of the grain's shape, C2 (default 1: natural grains; 0.4 for spheres). */
  shape?: number;
  /** Whether it floats on the surface as a slick (default false). */
  floats?: boolean;
  /** The share of the wind a floating slick drifts at (default 0.03). */
  windage?: number;
  /** Its colour in the water, linear RGB 0 to 1. */
  colour: readonly [number, number, number];
}

/** Materials a scene can release. */
export const TRACER_MATERIALS = {
  /** A dye such as fluorescein: dissolved, bright green. */
  dye: { density: 1000, colour: [0.1, 0.8, 0.2] },
  /** Fine silt from a river or a stirred bed: 40 micrometres of quartz, brown. */
  silt: { density: 2650, diameter: 4e-5, colour: [0.45, 0.35, 0.2] },
  /** Sand: 0.25 mm of quartz. */
  sand: { density: 2650, diameter: 2.5e-4, colour: [0.7, 0.6, 0.4] },
  /** Iron ore fines (hematite): 0.1 mm, red. */
  ironOre: { density: 5200, diameter: 1e-4, colour: [0.55, 0.12, 0.06] },
  /** Coal dust: 0.5 mm, black. */
  coal: { density: 1400, diameter: 5e-4, colour: [0.05, 0.05, 0.05] },
  /** Grain (wheat): 4 mm, pale. */
  grain: { density: 1300, diameter: 4e-3, colour: [0.8, 0.7, 0.4] },
  /** Crude oil: a floating slick, dark. */
  oil: { density: 870, floats: true, colour: [0.03, 0.03, 0.02] },
} as const satisfies Record<string, TracerMaterial>;

/** A source of tracer. */
export interface TracerSource {
  /** What it releases: a material or the name of one of {@link TRACER_MATERIALS}. */
  material: TracerMaterial | keyof typeof TRACER_MATERIALS;
  /** Where, m from the solver's cell origin: fixed, or a function of time (a breach in a moving hull). */
  position: readonly [number, number, number] | ((time: number) => readonly [number, number, number]);
  /** How fast, kg/s: constant or a function of time (a breach's outflow). */
  rate: number | ((time: number) => number);
  /** When it starts and stops, s on the world clock (default from 0, never stopping). */
  start?: number;
  stop?: number;
  /** First-order biodegradation half-life of this submerged component, seconds. Default leaves its mass intact. */
  biodegradationHalfLife?: number;
}

/** Erodible bed material for a tracer solver with bed-jet coupling enabled. */
export interface TracerBedJets {
  /** The mobile fraction of the bed. Default 'sand'. */
  material?: 'sand' | 'silt';
  /** Override the preset with measured grain properties, including a positive diameter and sinking density. */
  grains?: TracerMaterial;
  /** Wall stress model. Default 'wall-jet', with 'footprint' for clearances below one jet diameter. */
  shear?: 'wall-jet' | 'footprint';
  /** Sample bed-normal plate motion of a swimmer's pectoral fins by body row and world time. Uses squeeze-flow
   * shear beneath the fin within one jet diameter for a supplied sample. Default uses the momentum footprint. */
  finGap?: (body: number, time: number) => TracerFinGap | undefined;
  /** Resolve the developing turbulent wall layer between two and four diameters. Defaults to true for wall-jet shear. */
  turbulentTransition?: boolean;
  /** Half the bedform height or the equivalent roughness height, m. The fin-jet default and minimum are 1% of local water depth. */
  suspensionReferenceHeight?: number;
  /** Shields threshold for initiation of motion. Default: the Soulsby–Whitehouse curve for the selected grain. */
  criticalShields?: number;
  /** Optional linear erosion rate at unit excess stress, kg/m²/s. Default: van Rijn's grain-dependent pick-up. */
  erodibility?: number;
  /** Apply van Rijn et al. (2019) high-stress damping for clean, densely packed sand (default false). */
  denseSand?: boolean;
  /** Total erodible bed mass in this simulation cell, kg. Default Infinity. */
  availableMass?: number;
  /** Mobile layer for {@link TracerSolver.withBedChange}. Its thickness must fit above the terrain's bedrock. */
  mobileLayer?: { thickness: number; porosity: number };
}

/** The grain-size or material mixture at an opening that publishes cargo outflow. */
export interface BreachTracerMix {
  /** Rigid body row of the hull that owns the opening. */
  body: number;
  /** Index in that hull's openings array. */
  opening: number;
  /** Positive dry-mass shares summing to one. */
  fractions: readonly { material: TracerMaterial | keyof typeof TRACER_MATERIALS; fraction: number }[];
}

/** One finite batch or constant-rate oil release, represented by a spreading patch of floating tracer parcels. */
export interface TracerOilSpill {
  /** Oil mass in kg. */
  mass: number;
  /** X and Z, m from the tracer solver's origin cell. */
  position: readonly [number, number];
  /** Time of release on the world clock, s (default 0). */
  start?: number;
  /** Time to feed the total mass uniformly into one gravity-spreading patch, s. Default 0 releases the whole mass at once. */
  releaseDuration?: number;
  /** Air–water tension minus oil–air and oil–water tensions, N/m. Use zero for gravity-only spreading. */
  spreadingCoefficient: number;
  /** Shear yield stress in Pa for a coherent waxy film (default 0). Positive values require gravity spreading without weathering. */
  yieldStress?: number;
  /** Initial floating oil (default the `oil` preset). */
  material?: TracerMaterial;
  /** Slots reserved for this release (default 128, at least two). Counts against `capacity`. */
  parcels?: number;
  /** Stiver–Mackay vapour loss from the expanding slick (default no evaporation). */
  evaporation?: TracerOilEvaporation;
  /** Vapour loss by Fingas's time-temperature relation. Use in place of `evaporation`. */
  fingasEvaporation?: TracerFingasOilEvaporation;
  /** Wind-dependent water uptake in the floating oil (default none). */
  emulsification?: TracerOilEmulsification;
  /** Dissolution and optional first-order biodegradation in a well-mixed water volume (default none). */
  dissolution?: TracerOilDissolution;
  /** Delvigne–Sweeney entrainment under breaking waves, with buoyant resurfacing (default none). */
  dispersion?: TracerOilDispersion;
  /** Li (2017) fractional entrainment under breaking waves, with buoyant resurfacing (default none). */
  liDispersion?: TracerLiOilDispersion;
}

/** Turbulent flocculation of one cohesive sediment, using a fractal dimension of two. */
export interface TracerFlocculation {
  /** Material to evolve (default the `silt` preset). The material diameter is its primary grain diameter. */
  material?: TracerMaterial | 'silt';
  /** Initial floc diameter in metres (default the primary grain diameter). */
  initialDiameter?: number;
  /** Winterwerp's aggregation coefficient k_A, m²/kg. */
  aggregation: number;
  /** Winterwerp's breakup coefficient k_B, s^(1/2)/m². Must be positive. */
  breakup: number;
  /** Floc yield force in newtons, enabling Kuprenas shear-limited breakup. Omit to use Winterwerp. */
  yieldForce?: number;
  /** Dry concentration and shear rate, fixed or sampled at each parcel. */
  environment: TracerFlocEnvironment;
  /** Use the depth-averaged freshwater equilibrium fall speed from supplied site conditions. Default uses fractal drag. */
  freshwaterSettling?: TracerFreshwaterFlocSettling;
}

/** Settings of a {@link TracerSolver}; each has a default. */
export interface TracerParams {
  /** The sources. */
  sources?: readonly TracerSource[];
  /** Finite oil releases with radial spreading (default none). */
  oilSpills?: readonly TracerOilSpill[];
  /** Live surface, wave velocity at depth, and water density (default: flat, still water). */
  sea?: SeaSurface;
  /** Override the water's velocity at any depth (default: sea.water when supplied). */
  water?: FlowField;
  /** Optional caller-owned Wasm kernel for the parcel random walk. Keep it open while the world uses it. */
  randomKernel?: TracerRandomKernel;
  /** Wave-averaged Stokes drift from a fixed directional spectrum. Use `water` for the mean current in this mode. */
  stokesSpectrum?: WaveSpectrumSample;
  /** Size of an origin cell, m. Match the PhysicsWorld setting (default 4096). */
  cellSize?: number;
  /** The wind over the water, for floating slicks (default none). */
  wind?: Wind;
  /** Still-water height in the sea's origin cell, or fixed local water height without a sea (default 0 m). */
  waterLevel?: number;
  /** The bed: a terrain bed, or a depth below the surface everywhere, m (default 30 m). */
  bed?: Bed | number;
  /** Density of the water, kg/m^3 (default: sea density, or 1025 without a sea). */
  waterDensity?: number;
  /** Kinematic viscosity of the water, m^2/s (default 1e-6). */
  viscosity?: number;
  /** Horizontal eddy diffusivity, m^2/s (default 0.1). With `horizontalDispersion`, this is the reference value. */
  horizontalDiffusivity?: number;
  /** Optional horizontal scale law for the unresolved spreading of each release. */
  horizontalDispersion?: TracerHorizontalDispersion;
  /** Optional resuspension by a near-bed propeller or thruster flow. */
  bedWash?: TracerBedWash;
  /** Optional aggregation, breakup and settling of cohesive sediment. */
  flocculation?: TracerFlocculation;
  /** Vertical eddy diffusivity, m^2/s (default 0.001). */
  verticalDiffusivity?: number;
  /** Optional depth-dependent vertical diffusivity. Linear between knots, constant outside, overriding the scalar. */
  verticalDiffusivityProfile?: readonly TracerDiffusionKnot[];
  /** The mass each particle carries, kg (default 1). */
  particleMass?: number;
  /** The most particles at once (default 20000); a source that would pass it releases heavier particles meanwhile. */
  capacity?: number;
  /**
   * The breaches of damaged hulls whose cargo it takes (`hullBreaches`, written by a `HullSolver` with compartments): up to
   * this many breaches, each released as its cargo's material at its centre at its outflow's rate (default 64; 0 none).
   * The hull solver must step in the tracers' origin cell.
   */
  breaches?: number;
  /** Per-opening cargo mixtures (default: one material from the port's cargo code). */
  breachMixes?: readonly BreachTracerMix[];
  /** Erodible layer struck by the swimming wake when bed-jet coupling is enabled. */
  bedJets?: TracerBedJets;
}

/** Columns of a particle: x, y, z, mass, material, state (0 free, 1 in the water, 2 on the surface, 3 on the bed). */
const STRIDE = 6;
const RANDOM_BATCH_SIZE = 4096;

interface TracerUndoRegion {
  readonly region: Region;
  readonly stride: number;
  saved: Uint8Array;
}
const FREE = 0;
const WATER = 1;
const SURFACE = 2;
const BED = 3;

function finiteTracerVector(value: readonly number[] | undefined): value is readonly [number, number, number] {
  return value?.length === 3 && Number.isFinite(value[0]) && Number.isFinite(value[1]) && Number.isFinite(value[2]);
}

function tracerVelocity(value: readonly number[] | undefined, field: string): readonly [number, number, number] {
  if (!finiteTracerVector(value))
    throw tracerError(
      'failed',
      `The ${field} gave an invalid velocity. Return three finite velocity components in m/s.`,
    );
  return value;
}
const ORIGIN: Cell = [0, 0, 0];
const JET_PARCELS = 4;
const JET_CORE_RINGS = 32;
const JET_OUTER_RINGS = 16;
const GAUSS_OFFSET = Math.sqrt(1 / 3) / 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const FLAT_BED_NORMAL = [0, 1, 0] as const;

interface JetBed {
  material: number;
  threshold: number;
  pickupScale: number;
  pickupExponent: number;
  dampingStress: number;
  limit: number;
  suspensionReferenceHeight: number;
  turbulentTransition: boolean;
  finGap?: TracerBedJets['finGap'];
  rings?: Float64Array;
}

interface CargoFraction {
  material: number;
  share: number;
  slot: number;
}

interface OilSpillState {
  first: number;
  count: number;
  material: number;
  mass: number;
  position: readonly [number, number];
  start: number;
  releaseDuration: number;
  profile: FayCoefficients;
  waxStoppingRadius?: number;
  waxFeed?: FedWaxFilm;
  evaporation?: EvaporationRates;
  emulsification?: Required<TracerOilEmulsification>;
  dissolution?: OilDissolution;
  drops?: { first: number; law: OilDispersionLaw; materials: readonly number[] };
}

function pickupRate(shear: number, bed: JetBed): number {
  const excess = (shear - bed.threshold) / bed.threshold;
  if (!(excess > 0)) return 0;
  return (bed.pickupScale * pow(excess, bed.pickupExponent)) / Math.max(1, shear / bed.dampingStress);
}

/** Invert the cumulative ring weights and sample an area inside the selected ring. */
function pickupRadius(rings: Float64Array, target: number): number {
  let innerSquared = 0;
  let accumulated = 0;
  for (let i = 0; i < rings.length; i += 2) {
    const outerSquared = rings[i]!;
    const next = rings[i + 1]!;
    if (target < next)
      return Math.sqrt(innerSquared + ((target - accumulated) / (next - accumulated)) * (outerSquared - innerSquared));
    innerSquared = outerSquared;
    accumulated = next;
  }
  return Math.sqrt(innerSquared);
}

/** Ferguson and Church's settling speed, m/s, of a grain of `material` in water of `density` and viscosity `nu` (negative rises). */
export function settlingVelocity(
  material: TracerMaterial,
  density = 1025,
  nu = 1e-6,
  g = gravityMagnitude(DEFAULT_GRAVITY),
): number {
  const d = material.diameter ?? 0;
  if (!(d > 0)) return 0;
  const r = (material.density - density) / density,
    magnitude = r < 0 ? -r : r,
    c2 = material.shape ?? 1,
    w = (magnitude * g * d * d) / (18 * nu + pow(0.75 * c2 * magnitude * g * d * d * d, 0.5));
  return r < 0 ? -w : w;
}

/**
 * Tracers and slicks in water: particles of material from its sources, carried, spread, settled and floated. A framework
 * solver (`Solver`): add it to a `PhysicsWorld` with its {@link TracerParams}.
 */
export class TracerSolver implements Solver<TracerParams> {
  private readonly id: string;
  private readonly useBedJets: boolean;
  private writeBedChange = false;
  private sharedBed?: { porosity: number; fields: ReturnType<typeof bedErosionFields> };
  private sharedExchange?: SharedTracerBedExchange;
  private outputField = TRACER_FIELD;
  private host!: SolverHost;
  private cell: Cell = ORIGIN;
  private params!: Required<
    Omit<
      TracerParams,
      | 'sea'
      | 'water'
      | 'randomKernel'
      | 'stokesSpectrum'
      | 'wind'
      | 'bed'
      | 'sources'
      | 'oilSpills'
      | 'horizontalDispersion'
      | 'flocculation'
      | 'verticalDiffusivityProfile'
      | 'bedJets'
      | 'bedWash'
      | 'breaches'
      | 'breachMixes'
    >
  > & {
    bed: Bed | number;
  };
  private sources: { material: number; source: TracerSource }[] = [];
  private readonly oilSpills: OilSpillState[] = [];
  private aqueousDecay?: {
    readonly ledger: Region;
    readonly rates: ReadonlyMap<number, number>;
    readonly fractions: Float64Array;
  };
  private spillRadii?: Region;
  private spillVapour?: Region;
  private spillWater?: Region;
  private spillDropletOutflow?: Region;
  private spillEntrained?: Region;
  private spillEmulsion?: Region;
  private spillSolutes?: Region;
  private dropletOwners?: Map<number, number>;
  private depthDiffusivity?: ReturnType<typeof depthDiffusivity>;
  private horizontalLaw?: HorizontalDispersionLaw;
  private dispersionAges?: Region;
  private flocculation?: { material: number; kinetics: FlocKinetics; sizes: Region };
  private stokes?: StokesProfile;
  private readonly stokesVelocity: [number, number] = [0, 0];
  private emissionCapacity = 0;
  private materials: TracerMaterial[] = [];
  private settling: number[] = [];
  private sea?: SeaSurface;
  private readonly seaOffset: [number, number, number] = [0, 0, 0];
  private readonly bedOffset: [number, number, number] = [0, 0, 0];
  private readonly seaSample: SeaSurfaceSample = {
    height: 0,
    normal: [0, 1, 0],
    velocity: [0, 0, 0],
    current: [0, 0, 0],
    depth: Infinity,
    density: 0,
  };
  private water: FlowField | undefined;
  private wind: Wind | undefined;
  private random!: RandomStream;
  private randomKernel?: TracerRandomKernel;
  private normalBatch?: { readonly rows: Uint32Array; readonly values: Float64Array };
  private undo?: TracerUndoRegion[];
  private stepping = false;
  private particles!: Region;
  private ledger!: Region;
  private jetBed?: JetBed;
  private bedWash?: BedWashGrid;
  private bedExchange?: TracerBedExchange | SharedTracerBedExchange;
  /** Breaches it takes cargo from, and each breach cargo's material (by its code in BREACH_CARGO, -1 for none). */
  private breachSlots = 0;
  private breachMaterials: number[] = [];
  private breachMixes?: Map<string, readonly CargoFraction[]>;
  private g = gravityMagnitude(DEFAULT_GRAVITY);
  private readonly flow: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };

  /**
   * @param id The solver's id (default `'tracers'`).
   * @param options Enable `bedJets` to receive `SwimSolver` water impulses (default false).
   */
  constructor(id = 'tracers', options: { bedJets?: boolean } = {}) {
    this.id = id;
    this.useBedJets = options.bedJets ?? false;
  }

  /** Receives fin impulses and exchanges their suspended sediment with a live TerrainBed. */
  static withBedChange(id = 'tracers'): TracerSolver {
    const solver = new TracerSolver(id, { bedJets: true });
    solver.writeBedChange = true;
    return solver;
  }

  /** Exchanges sediment between a live TerrainBed and the supplied wash field. */
  static withBedWash(id = 'tracers'): TracerSolver {
    const solver = new TracerSolver(id);
    solver.writeBedChange = true;
    return solver;
  }

  /**
   * Exchanges sediment with the named TerrainBed writer account. The bed's actual bedrock sets
   * the available material. Pass packed bed porosity and enable `bedJets` for swimmer wake input
   * (default false). Supply a wash, jets, or both. Put the id in TerrainBed's `sedimentWriters`.
   * Outputs `tracers` for id `tracers`, otherwise `<id>:tracers`.
   */
  static withSharedBed(
    id: string,
    { porosity, bedJets = false }: { porosity: number; bedJets?: boolean },
  ): TracerSolver {
    if (!(porosity >= 0 && porosity < 1))
      throw tracerError(
        'unsupported',
        'Shared bed porosity is outside range. Supply a finite porosity from zero to less than one.',
      );
    const solver = new TracerSolver(id, { bedJets });
    solver.sharedBed = { porosity, fields: bedErosionFields(id) };
    if (id !== 'tracers') solver.outputField = { ...TRACER_FIELD, name: `${id}:tracers` };
    return solver;
  }

  describe(): SolverDescription {
    const shared = this.sharedBed?.fields;
    return {
      id: this.id,
      fields: [
        { field: this.outputField, access: 'write' },
        ...(this.useBedJets ? [{ field: SWIM_WAKE_FIELD, access: 'read' as const }] : []),
        ...(this.writeBedChange ? [{ field: BED_CHANGE_FIELD, access: 'accumulate' as const }] : []),
        ...(shared
          ? [
              { field: shared.request, access: 'write' as const },
              { field: shared.accepted, access: 'read' as const },
              { field: BED_EROSION_GRID_FIELD, access: 'read' as const },
            ]
          : []),
        // The cargo leaving damaged hulls, when a hull solver writes it.
        { field: HULL_BREACHES_FIELD, access: 'read', optional: true },
      ],
      rate: 0 as RateLevel,
      stableRate: () => 0 as RateLevel,
    };
  }

  init(host: SolverHost, params: TracerParams = {}): void {
    this.depthDiffusivity = params.verticalDiffusivityProfile && depthDiffusivity(params.verticalDiffusivityProfile);
    const {
      sources = [],
      sea,
      water,
      wind,
      cellSize = 4096,
      waterLevel = 0,
      bed = 30,
      waterDensity = sea?.density ?? 1025,
      viscosity = 1e-6,
      horizontalDiffusivity = 0.1,
      verticalDiffusivity = 0.001,
      particleMass = 1,
      capacity = 20000,
      breaches = 64,
    } = params;
    if (!(Number.isInteger(breaches) && breaches >= 0 && breaches <= 65536))
      throw tracerError(
        'unsupported',
        `A tracer solver takes 0 to 65536 whole breaches (got ${breaches}); pass a whole number.`,
      );
    for (const [name, value] of [
      ['water density', waterDensity],
      ['viscosity', viscosity],
      ['particle mass', particleMass],
    ] as const)
      if (!(value > 0 && Number.isFinite(value)))
        throw tracerError(
          'unsupported',
          `A tracer solver's ${name} is a finite number above 0 (got ${value}); pass one.`,
        );
    for (const [name, value] of [
      ['horizontal diffusivity', horizontalDiffusivity],
      ['vertical diffusivity', verticalDiffusivity],
    ] as const)
      if (!(value >= 0 && Number.isFinite(value)))
        throw tracerError(
          'unsupported',
          `A tracer solver's ${name} is a finite number, 0 or more (got ${value}); pass one.`,
        );
    if (!(Number.isInteger(capacity) && capacity >= 1 && capacity <= 1 << 22))
      throw tracerError(
        'unsupported',
        `A tracer solver holds 1 to 4194304 whole particles (got ${capacity}); pass a whole number.`,
      );
    if (!Number.isFinite(waterLevel))
      throw tracerError('unsupported', `The water level is a finite height (got ${waterLevel}); pass one.`);
    if (!(Number.isInteger(cellSize) && cellSize >= 1 && cellSize <= 1 << 20 && (cellSize & (cellSize - 1)) === 0))
      throw tracerError(
        'unsupported',
        'Tracer cells must be powers of two from 1 to 2^20 m; use the PhysicsWorld cell size.',
      );
    if (typeof bed === 'number' && !(bed > 0 && Number.isFinite(bed)))
      throw tracerError(
        'unsupported',
        `A water depth is a finite number of metres above 0 (got ${bed}); pass one, or a terrain bed.`,
      );
    const horizontalLaw =
      params.horizontalDispersion && horizontalDispersionLaw(params.horizontalDispersion, horizontalDiffusivity);
    this.bedWash = params.bedWash && bedWashGrid(params.bedWash, waterDensity);
    if ((this.writeBedChange || this.sharedBed) && !this.useBedJets && !this.bedWash)
      throw tracerError('unsupported', 'A tracer wash exchange needs a wash field; supply bedWash options.');
    this.host = host;
    const [gx, gy, gz] = host.gravity;
    this.g = hypot(gx, gy, gz);
    this.stokes = params.stokesSpectrum && stokesProfile(params.stokesSpectrum, this.g);
    this.params = {
      cellSize,
      waterLevel,
      bed,
      waterDensity,
      viscosity,
      horizontalDiffusivity,
      verticalDiffusivity,
      particleMass,
      capacity,
    };
    this.sea = sea;
    this.water = water;
    this.wind = wind;
    this.randomKernel = params.randomKernel;
    const aqueousRates = new Map<number, number>();
    sources.forEach((source, n) => {
      const material: TracerMaterial =
        typeof source.material === 'string' ? TRACER_MATERIALS[source.material] : source.material;
      if (!material)
        throw tracerError(
          'unsupported',
          `Source ${n}'s material is not one of ${Object.keys(TRACER_MATERIALS).join(', ')}; pass one or a material.`,
        );
      if (!(material.density > 0 && Number.isFinite(material.density)))
        throw tracerError(
          'unsupported',
          `Source ${n}'s material density is a finite number of kg/m^3 above 0 (got ${material.density}); pass one.`,
        );
      if (typeof source.position !== 'function' && !finiteTracerVector(source.position))
        throw tracerError(
          'unsupported',
          `Source ${n} has an invalid position. Supply three finite local metre coordinates.`,
        );
      if (!finiteTracerVector(material.colour))
        throw tracerError(
          'unsupported',
          `Source ${n} has an invalid colour. Supply three finite linear RGB components.`,
        );
      if (typeof source.rate === 'number' && !(source.rate >= 0 && Number.isFinite(source.rate)))
        throw tracerError(
          'unsupported',
          `Source ${n}'s rate is a finite number of kg/s, 0 or more (got ${source.rate}); pass one.`,
        );
      const halfLife = source.biodegradationHalfLife;
      if (halfLife === undefined) {
        this.sources.push({ material: this.materialIndex(material), source });
        return;
      }
      if (material.floats)
        throw tracerError(
          'unsupported',
          'Aqueous biodegradation needs a submerged source. Use a non-floating material for this component.',
        );
      const rate = Math.LN2 / halfLife;
      if (!(halfLife > 0 && Number.isFinite(halfLife) && rate > 0 && Number.isFinite(rate)))
        throw tracerError(
          'unsupported',
          'Aqueous biodegradation needs a positive finite half-life in seconds. Set one for the component or omit it.',
        );
      // Give this source its own material row so its kinetics do not change other releases of the same material.
      const index = this.materialIndex({ ...material });
      aqueousRates.set(index, rate);
      this.sources.push({ material: index, source });
    });
    if (this.useBedJets || this.bedWash) {
      const {
        material = 'sand',
        grains: customGrains,
        shear = 'wall-jet',
        finGap,
        turbulentTransition = shear === 'wall-jet',
        suspensionReferenceHeight = 0,
        criticalShields,
        erodibility,
        denseSand = false,
        availableMass = Infinity,
      } = params.bedJets ?? {};
      const grains: TracerMaterial = customGrains ?? TRACER_MATERIALS[material];
      const diameter = grains?.diameter;
      if (
        (material !== 'sand' && material !== 'silt') ||
        !grains ||
        grains.floats ||
        diameter === undefined ||
        !(diameter > 0 && Number.isFinite(diameter) && Number.isFinite(grains.density)) ||
        (shear !== 'wall-jet' && shear !== 'footprint') ||
        (criticalShields !== undefined && !(criticalShields > 0 && Number.isFinite(criticalShields))) ||
        (erodibility !== undefined && !(erodibility >= 0 && Number.isFinite(erodibility))) ||
        !(availableMass >= 0)
      )
        throw tracerError(
          'unsupported',
          'Invalid erodible tracer bed; pass sinking grains with a finite diameter, supported shear, positive Shields and nonnegative erosion and mass.',
        );
      if (!(suspensionReferenceHeight >= 0 && Number.isFinite(suspensionReferenceHeight)))
        throw tracerError(
          'unsupported',
          'Invalid tracer bed reference height; pass a finite, nonnegative suspensionReferenceHeight in metres.',
        );
      if (typeof turbulentTransition !== 'boolean' || (turbulentTransition && shear !== 'wall-jet'))
        throw tracerError(
          'unsupported',
          'Turbulent transition uses the radial wall jet; set turbulentTransition to a boolean and use wall-jet shear when enabled.',
        );
      if (finGap !== undefined && (typeof finGap !== 'function' || shear !== 'wall-jet' || !this.useBedJets))
        throw tracerError('unsupported', 'Use a finGap sampler with wall-jet shear and enable swimmer bed jets.');
      if (
        typeof denseSand !== 'boolean' ||
        (denseSand && ((!customGrains && material === 'silt') || erodibility !== undefined))
      )
        throw tracerError(
          'unsupported',
          'Dense-sand damping applies to van Rijn sand pickup; pass a boolean and omit linear erodibility and the silt preset when enabled.',
        );
      if (!(waterDensity < grains.density && this.g > 0))
        throw tracerError(
          'unsupported',
          'The tracer bed requires sinking grains under gravity; use water less dense than the grains and nonzero gravity.',
        );
      const reducedGravity = ((grains.density - waterDensity) / waterDensity) * this.g;
      const grainSize = diameter * pow(reducedGravity / viscosity / viscosity, 1 / 3);
      // Soulsby–Whitehouse (1997) onset and van Rijn (1984) dry sediment mass flux per bed area.
      const shields = criticalShields ?? 0.3 / (1 + 1.2 * grainSize) + 0.055 * (1 - exp(-0.02 * grainSize));
      const threshold = shields * (grains.density - waterDensity) * this.g * diameter;
      const pickupScale =
        erodibility ?? 0.00033 * grains.density * Math.sqrt(reducedGravity * diameter) * pow(grainSize, 0.3);
      if (!(threshold > 0 && Number.isFinite(threshold) && Number.isFinite(pickupScale)))
        throw tracerError(
          'unsupported',
          'The tracer bed shear threshold or pick-up rate is outside numeric range; use physical water density, viscosity and gravity.',
        );
      this.jetBed = {
        material: this.materialIndex(grains),
        threshold,
        pickupScale,
        pickupExponent: erodibility === undefined ? 1.5 : 1,
        // Van Rijn et al. (2019), Eq. 5: divide by the grain Shields number once it exceeds one.
        dampingStress: denseSand ? (grains.density - waterDensity) * this.g * diameter : Infinity,
        limit: availableMass,
        suspensionReferenceHeight,
        finGap,
        turbulentTransition,
        rings:
          this.useBedJets && shear === 'wall-jet'
            ? new Float64Array(2 * (JET_CORE_RINGS + JET_OUTER_RINGS))
            : undefined,
      };
      if (this.writeBedChange) {
        const layer = params.bedJets?.mobileLayer;
        if (
          typeof bed === 'number' ||
          !layer ||
          !(layer.thickness > 0 && Number.isFinite(layer.thickness) && layer.porosity >= 0 && layer.porosity < 1)
        )
          throw tracerError(
            'unsupported',
            'Tracer bed change needs a live TerrainBed and a finite positive mobile layer with porosity in [0, 1); pass both.',
          );
        this.bedExchange = new TracerBedExchange(host, bed, grains.density * (1 - layer.porosity), layer.thickness);
      }
      if (this.sharedBed) {
        if (typeof bed === 'number' || params.bedJets?.mobileLayer)
          throw tracerError(
            'unsupported',
            'Shared sediment uses the live bedrock floor. Pass TerrainBed.bed and put the soil depth on TerrainBed rather than in bedJets.mobileLayer.',
          );
        const { porosity, fields } = this.sharedBed;
        this.sharedExchange = new SharedTracerBedExchange(host, bed, grains.density * (1 - porosity), capacity, fields);
        this.bedExchange = this.sharedExchange;
      }
    }
    // Each breach cargo's material, registered here so a particle's material index means the same after a restore.
    this.breachSlots = breaches;
    this.breachMaterials = BREACH_CARGO.map((name) =>
      name === 'none' ? -1 : this.materialIndex(TRACER_MATERIALS[name]),
    );
    this.initOilSpills(params.oilSpills ?? [], capacity);
    const base = 4 + this.sources.length + Number(this.jetBed !== undefined) + breaches;
    const ledgerWords = this.initBreachMixes(params.breachMixes ?? [], base);
    this.random = new RandomStream(0, solverNumber(this.id));
    this.particles = host.allocate('particles', capacity * STRIDE * 8, 'f64', TRACER_LAYOUT);
    if (params.flocculation) this.initFlocculation(params.flocculation, capacity);
    if (horizontalLaw && horizontalLaw.rate > 0 && horizontalLaw.power > 1) {
      this.horizontalLaw = horizontalLaw;
      this.dispersionAges = host.allocate('horizontal-dispersion-ages', capacity * 8, 'f64', 1);
    }
    // Released, in the water, on the surface, on the bed (kg), each source's mass not yet released as a particle, the
    // bed jets' and each breach's.
    this.ledger = host.allocate('ledger', ledgerWords * 8, 'f64', TRACER_LAYOUT);
    if (aqueousRates.size) {
      this.aqueousDecay = {
        ledger: host.allocate('tracer-aqueous-loss', 8, 'f64', 1),
        rates: aqueousRates,
        fractions: new Float64Array(this.materials.length),
      };
    }
  }

  private initFlocculation(options: TracerFlocculation, capacity: number): void {
    const { material = 'silt', aggregation, breakup, yieldForce, environment, freshwaterSettling } = options;
    const grain: TracerMaterial = material === 'silt' ? TRACER_MATERIALS.silt : material;
    const primary = grain.diameter ?? 0;
    const initial = options.initialDiameter ?? primary;
    const { viscosity, waterDensity } = this.params;
    const relativeDensity = grain.density / waterDensity - 1;
    const stokesFactor = (relativeDensity * this.g * primary) / (18 * viscosity);
    if (
      !(
        primary > 0 &&
        initial >= primary &&
        !grain.floats &&
        stokesFactor > 0 &&
        aggregation >= 0 &&
        breakup > 0 &&
        [primary, initial, stokesFactor, aggregation, breakup].every(Number.isFinite)
      )
    )
      throw tracerError(
        'unsupported',
        'Flocculation needs finite kinetic coefficients and sinking primary grains; supply a positive grain diameter and breakup coefficient.',
      );
    if (typeof environment !== 'function') checkFlocConditions(environment);
    const kinetics = {
      primary,
      initial,
      aggregation,
      breakup,
      waterViscosity: viscosity,
      stokesFactor,
      equilibriumFallSpeed:
        freshwaterSettling === undefined
          ? undefined
          : freshwaterFlocFallSpeed(freshwaterSettling, relativeDensity, viscosity, this.g),
      shearLimit: yieldForce === undefined ? undefined : flocShearLimit(yieldForce, waterDensity, viscosity),
      environment: typeof environment === 'function' ? environment : { ...environment },
    };
    flocFallSpeed(kinetics, initial);
    this.flocculation = {
      material: this.materialIndex(grain),
      kinetics,
      sizes: this.host.allocate('floc-diameters', capacity * 8, 'f64', 1),
    };
  }

  private initOilSpills(spills: readonly TracerOilSpill[], capacity: number): void {
    const { waterDensity, viscosity } = this.params;
    let first = capacity;
    let soluteWords = 0;
    for (const spill of spills) {
      const {
        mass,
        position,
        spreadingCoefficient,
        yieldStress = 0,
        start = 0,
        releaseDuration = 0,
        parcels = 128,
        material = TRACER_MATERIALS.oil,
      } = spill;
      if (!(Number.isInteger(parcels) && parcels >= 2 && parcels <= first))
        throw tracerError(
          'unsupported',
          'Oil spill parcels cannot resolve a patch or exceed available slots; use at least two whole parcels within tracer capacity.',
        );
      if (
        !(
          mass / parcels > 0 &&
          Number.isFinite(mass) &&
          Number.isFinite(start) &&
          start >= 0 &&
          position.length === 2 &&
          position.every(Number.isFinite) &&
          material.floats &&
          material.density > 0 &&
          material.density < waterDensity &&
          spreadingCoefficient >= 0 &&
          Number.isFinite(spreadingCoefficient)
        )
      )
        throw tracerError(
          'unsupported',
          'Oil spreading needs finite mass, position, time and tension with oil lighter than the water; pass positive mass, nonnegative time and tension, and a floating material.',
        );
      const volume = mass / material.density;
      const reducedGravity = this.g * (1 - material.density / waterDensity);
      if (!(yieldStress >= 0 && Number.isFinite(yieldStress)))
        throw tracerError(
          'unsupported',
          'Invalid oil yield stress; pass a finite, nonnegative shear yield stress in Pa.',
        );
      if (!(releaseDuration >= 0 && Number.isFinite(releaseDuration)))
        throw tracerError(
          'unsupported',
          'Invalid oil release duration; pass a finite, nonnegative duration in seconds.',
        );
      if (spill.evaporation && spill.fingasEvaporation)
        throw tracerError(
          'unsupported',
          'Two oil evaporation models were supplied. Use evaporation or fingasEvaporation.',
        );
      const evaporation = spill.evaporation ?? spill.fingasEvaporation;
      if (spill.dispersion && spill.liDispersion)
        throw tracerError('unsupported', 'Two oil dispersion models were supplied. Use dispersion or liDispersion.');
      const dispersion = spill.liDispersion ? { ...spill.liDispersion, model: 'li2017' as const } : spill.dispersion;
      const weathering = evaporation || dispersion || spill.emulsification || spill.dissolution;
      if (releaseDuration > 0 && (spreadingCoefficient || weathering))
        throw tracerError(
          'unsupported',
          'A fed oil patch uses gravity spreading; pass zero tension and omit oil weathering.',
        );
      if (yieldStress > 0 && (spreadingCoefficient || weathering))
        throw tracerError(
          'unsupported',
          'Waxy oil uses a gravity-spreading law; use zero spreading coefficient and omit oil weathering.',
        );
      if (spill.dissolution && (evaporation || dispersion))
        throw tracerError(
          'unsupported',
          'Bulk evaporation and droplet dispersion do not track dissolved constituents; omit both when using dissolution.',
        );
      const profile = fayCoefficients(volume, reducedGravity, waterDensity, viscosity, spreadingCoefficient);
      if (!profile.every(Number.isFinite) || !(fayRadius(profile, 1) > 0))
        throw tracerError(
          'unsupported',
          'Oil spill radius is outside numeric range; use physical oil mass, buoyancy, viscosity and tension.',
        );
      first -= parcels;
      const surfaceFirst = first;
      const drops = dispersion && this.reserveOilDrops(dispersion, material, first);
      const dissolution = spill.dissolution && oilDissolution(spill.dissolution, mass, volume, soluteWords);
      if (dissolution) soluteWords += dissolution.stride * dissolution.solutes.length;
      if (drops) first = drops.first;
      this.oilSpills.push({
        first: surfaceFirst,
        count: parcels,
        material: this.materialIndex(material),
        position,
        mass,
        start,
        releaseDuration,
        profile,
        waxStoppingRadius:
          yieldStress > 0 && releaseDuration === 0
            ? waxLimit(volume, material.density, reducedGravity, yieldStress)
            : undefined,
        waxFeed:
          yieldStress > 0 && releaseDuration > 0
            ? fedWaxFilm(volume, material.density, reducedGravity, yieldStress, waterDensity, viscosity)
            : undefined,
        evaporation: evaporation && evaporationRates(evaporation, volume),
        emulsification: spill.emulsification && emulsionParameters(spill.emulsification, volume, waterDensity),
        dissolution,
        drops,
      });
    }
    this.emissionCapacity = first;
    if (this.oilSpills.length)
      this.spillRadii = this.host.allocate('fay-spill-radii', 8 * this.oilSpills.length, 'f64', 1);
    if (this.oilSpills.some((spill) => spill.evaporation))
      this.spillVapour = this.host.allocate('oil-spill-vapour', 8 * this.oilSpills.length, 'f64', 1);
    if (this.dropletOwners)
      this.spillWater = this.host.allocate('oil-spill-water', 8 * this.oilSpills.length, 'f64', 1);
    if (this.oilSpills.some((spill) => (spill.drops?.law.outflowRate ?? 0) > 0))
      this.spillDropletOutflow = this.host.allocate('oil-spill-droplet-outflow', 8 * this.oilSpills.length, 'f64', 1);
    if (this.oilSpills.some((spill) => spill.drops?.law.trackEntrainment))
      this.spillEntrained = this.host.allocate('oil-spill-entrained', 8 * this.oilSpills.length, 'f64', 1);
    if (this.oilSpills.some((spill) => spill.emulsification))
      this.spillEmulsion = this.host.allocate('oil-spill-emulsion', 8 * this.oilSpills.length, 'f64', 1);
    if (soluteWords > 0) this.spillSolutes = this.host.allocate('oil-spill-solutes', 8 * soluteWords, 'f64', 1);
  }

  private reserveOilDrops(options: TracerOilDispersionOptions, material: TracerMaterial, free: number) {
    const law = oilDispersionLaw(options, free, material.density, this.params.waterDensity, this.g);
    const first = free - law.classes.length;
    this.dropletOwners ??= new Map();
    const materials = law.classes.map(({ diameter }, i) => {
      this.dropletOwners!.set(first + i, this.oilSpills.length);
      return this.materialIndex({ ...material, diameter, floats: false, shape: 0.4 });
    });
    return { first, law, materials };
  }

  private initBreachMixes(mixes: readonly BreachTracerMix[], firstSlot: number): number {
    if (mixes.length === 0) return firstSlot;
    if (this.breachSlots === 0)
      throw tracerError('unsupported', 'Cargo mixtures require hull breaches; set breaches to a positive count.');
    const byOpening = new Map<string, readonly CargoFraction[]>();
    let nextSlot = firstSlot;
    for (const { body, opening, fractions } of mixes) {
      if (!(Number.isSafeInteger(body) && body >= 0 && Number.isSafeInteger(opening) && opening >= 0))
        throw tracerError(
          'unsupported',
          'A cargo mixture needs nonnegative whole body and opening indices; use the hull record indices.',
        );
      const key = `${body}/${opening}`;
      if (byOpening.has(key))
        throw tracerError('unsupported', `Opening ${key} has more than one cargo mixture; combine them into one.`);
      const total = fractions.reduce((sum, entry) => sum + entry.fraction, 0);
      if (!Number.isFinite(total) || Math.abs(total - 1) > Number.EPSILON * 2 * fractions.length)
        throw tracerError('unsupported', `Opening ${key} has invalid cargo shares; use fractions that sum to one.`);
      const entries = fractions.map(({ material, fraction }) => {
        const grain: TracerMaterial | undefined = typeof material === 'string' ? TRACER_MATERIALS[material] : material;
        const diameter = grain?.diameter ?? 0;
        const shape = grain?.shape ?? 1;
        if (
          !(
            grain &&
            grain.density > 0 &&
            Number.isFinite(grain.density) &&
            diameter >= 0 &&
            Number.isFinite(diameter) &&
            shape > 0 &&
            Number.isFinite(shape) &&
            fraction > 0
          )
        )
          throw tracerError(
            'unsupported',
            `Opening ${key} has an invalid cargo fraction; use positive shares and finite valid grain properties.`,
          );
        return { material: this.materialIndex(grain), share: fraction / total, slot: nextSlot++ };
      });
      byOpening.set(key, entries);
    }
    this.breachMixes = byOpening;
    return nextSlot;
  }

  /**
   * Releases the mass waiting in ledger slot `slot` at `at` as particles of `material`, from the free particle `free` on;
   * returns where the next free particle may be. Full, the mass waits for room and its next particle carries all of it.
   */
  private release(
    slot: number,
    at: readonly [number, number, number],
    material: number,
    words: Float64Array,
    book: Float64Array,
    free: number,
  ): number {
    const { particleMass, waterLevel } = this.params;
    const capacity = this.emissionCapacity;
    while (book[slot]! >= particleMass) {
      while (free < capacity && words[free * STRIDE + 5]! !== FREE) free++;
      if (free >= capacity) break;
      const mass = book[slot]!,
        take = free + 1 < capacity ? particleMass : mass,
        p = free * STRIDE,
        floats = this.materials[material]!.floats === true;
      words[p] = at[0];
      words[p + 1] = floats ? waterLevel : at[1];
      words[p + 2] = at[2];
      words[p + 3] = take;
      words[p + 4] = material;
      words[p + 5] = floats ? SURFACE : WATER;
      book[slot]! -= take;
      book[0]! += take;
      book[floats ? 2 : 1]! += take;
    }
    return free;
  }

  private materialIndex(material: TracerMaterial): number {
    const index = this.materials.indexOf(material);
    if (index !== -1) return index;
    this.settling.push(
      material.floats ? 0 : settlingVelocity(material, this.params.waterDensity, this.params.viscosity, this.g),
    );
    return this.materials.push(material) - 1;
  }

  private words(): Float64Array {
    return regionWords(this.host.memory, this.particles) as Float64Array;
  }

  /** Settled ordinary parcels keep their slots. Only the separate oil parcel range recycles rows. */
  private ordinaryParcels(words: Float64Array): number {
    let low = 0,
      high = this.emissionCapacity;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (words[middle * STRIDE + 5] === FREE) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  private book(): Float64Array {
    return regionWords(this.host.memory, this.ledger) as Float64Array;
  }

  /** The bed's height under (x, z), y m. */
  private bedAt(x: number, z: number): number {
    const bed = this.params.bed;
    const [dx, dy, dz] = this.bedOffset;
    const floor =
      typeof bed === 'number'
        ? this.params.waterLevel - this.seaOffset[1] - bed
        : bed.sample(x + dx, z + dz)?.elevation - dy;
    if (!Number.isFinite(floor))
      throw tracerError(
        'failed',
        'The tracer bed has an invalid height. Return a finite metre elevation at each sample.',
      );
    return floor;
  }

  private surfaceAt(x: number, z: number, time: number): number {
    const [dx, dy, dz] = this.seaOffset;
    const surface = this.params.waterLevel - dy + (this.sea ? this.sea.elevation(x + dx, z + dz, time) : 0);
    if (!Number.isFinite(surface))
      throw tracerError(
        'failed',
        'The tracer sea has an invalid height. Return a finite metre elevation at each sample.',
      );
    return surface;
  }

  private flowVelocity(
    field: FlowField,
    x: number,
    y: number,
    z: number,
    time: number,
  ): readonly [number, number, number] {
    const [fx, fy, fz] = field.cell ?? this.cell;
    const { cellSize } = this.params;
    const dx = x + (this.cell[0] - fx) * cellSize;
    const dy = y + (this.cell[1] - fy) * cellSize;
    const dz = z + (this.cell[2] - fz) * cellSize;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz))
      throw tracerError(
        'failed',
        `The ${field.medium} flow location is invalid. Use finite coordinates and matching origin cells.`,
      );
    const sample = field.sample(dx, dy, dz, time, this.flow);
    return tracerVelocity(sample?.velocity, field.medium);
  }

  private flushDispersedOil(dt: number, words: Float64Array, book: Float64Array): void {
    if (!this.spillDropletOutflow) return;
    const outflow = regionWords(this.host.memory, this.spillDropletOutflow) as Float64Array;
    const immersed = regionWords(this.host.memory, this.spillWater!) as Float64Array;
    for (let i = 0; i < this.oilSpills.length; i++) {
      const drops = this.oilSpills[i]!.drops;
      if (!drops || drops.law.outflowRate === 0 || immersed[i] === 0) continue;
      const fraction = oneMinusExp(drops.law.outflowRate * dt);
      let exported = 0;
      for (let slot = drops.first; slot < drops.first + drops.law.classes.length; slot++) {
        const at = slot * STRIDE;
        const mass = words[at + 3]!;
        const remaining = mass - mass * fraction;
        words[at + 3] = remaining;
        if (remaining === 0) words[at + 5] = FREE;
        exported += mass - remaining;
      }
      immersed[i] = Math.max(0, immersed[i]! - exported);
      outflow[i]! += exported;
      book[1]! -= exported;
    }
  }

  private spreadOil(time: number, dt: number, tick: number, words: Float64Array, book: Float64Array): void {
    if (!this.spillRadii) return;
    const radii = regionWords(this.host.memory, this.spillRadii) as Float64Array;
    const vapour = this.spillVapour && (regionWords(this.host.memory, this.spillVapour) as Float64Array);
    const immersed = this.spillWater && (regionWords(this.host.memory, this.spillWater) as Float64Array);
    const outflow =
      this.spillDropletOutflow && (regionWords(this.host.memory, this.spillDropletOutflow) as Float64Array);
    const emulsion = this.spillEmulsion && (regionWords(this.host.memory, this.spillEmulsion) as Float64Array);
    const entrained = this.spillEntrained && (regionWords(this.host.memory, this.spillEntrained) as Float64Array);
    const solutes = this.spillSolutes && (regionWords(this.host.memory, this.spillSolutes) as Float64Array);
    const windFactors =
      emulsion &&
      this.oilSpills.map((spill, i) => {
        const age = time - spill.start;
        if (
          !spill.emulsification ||
          !(age > 0) ||
          spill.mass <= (vapour?.[i] ?? 0) + (immersed?.[i] ?? 0) + (outflow?.[i] ?? 0)
        )
          return 0;
        if (!this.wind) return emulsionWindFactor(0);
        const [x, z] = radii[i] === 0 ? spill.position : this.oilCentre(spill, words);
        const midpoint = time - 0.5 * Math.min(age, dt);
        const velocity = this.flowVelocity(this.wind, x, this.surfaceAt(x, z, midpoint) + 10, z, midpoint);
        return emulsionWindFactor(hypot(velocity[0], velocity[2]));
      });
    // Check all supplied breaker conditions before moving any parcels or transferring mass.
    const waves =
      immersed &&
      this.oilSpills.map((spill, i) => {
        const age = time - spill.start;
        if (!spill.drops || !(age > 0) || spill.mass <= (vapour?.[i] ?? 0) + immersed[i]! + (outflow?.[i] ?? 0))
          return undefined;
        const centre = radii[i] === 0 ? spill.position : this.oilCentre(spill, words);
        return {
          centre,
          ...oilBreaking(
            spill.drops.law,
            centre[0],
            centre[1],
            time - 0.5 * Math.min(age, dt),
            this.materials[spill.material]!.density,
          ),
        };
      });
    for (let i = 0; i < this.oilSpills.length; i++) {
      const spill = this.oilSpills[i]!;
      const age = time - spill.start;
      if (!(age > 0) || vapour?.[i] === spill.mass) continue;
      const { releaseDuration } = spill;
      const released = releaseDuration > 0 ? spill.mass * Math.min(1, age / releaseDuration) : spill.mass;
      if (!(released > 0)) continue;
      const previous = radii[i]!;
      let radius = spill.waxFeed
        ? advanceFedWax(spill.waxFeed, previous, age, dt, releaseDuration, spill.profile[0])
        : releaseDuration > 0
          ? fedOilRadius(spill.profile, age, releaseDuration)
          : fayRadius(spill.profile, age);
      if (spill.waxStoppingRadius) {
        const viscous = spill.profile[1] * Math.sqrt(Math.sqrt(age));
        radius = Math.min(radius, waxRadius(spill.waxStoppingRadius, viscous));
      }
      if (!(radius > 0 && Number.isFinite(radius)))
        throw tracerError(
          'unsupported',
          'The oil spill radius exceeds numeric range; use a physical release mass and time.',
        );
      if (previous === 0) {
        this.seedOil(spill, radius, released, words);
      } else if (radius !== previous) {
        this.expandOil(spill, radius / previous, words, waves?.[i]?.centre ?? this.oilCentre(spill, words));
      }
      radii[i] = radius;
      if (releaseDuration > 0) {
        if (previous > 0 && tick * dt - spill.start < releaseDuration) this.setOilMass(spill, released, words, false);
        continue;
      }
      if (previous === 0) {
        book[0]! += released;
        book[2]! += released;
      }
      const priorAge = Math.max(0, age - dt);
      const unavailable = (immersed?.[i] ?? 0) + (outflow?.[i] ?? 0);
      let remaining = Math.max(0, spill.mass - (vapour?.[i] ?? 0) - unavailable);
      let changed = false;
      if (solutes && spill.dissolution) {
        const areaTime =
          spill.dissolution.transferArea === undefined
            ? fayAreaTime(spill.profile, age) - fayAreaTime(spill.profile, priorAge)
            : 0;
        const transfer = advanceOilDissolution(spill.dissolution, solutes, areaTime, age - priorAge);
        const withdrawn = transfer.dissolved + transfer.biodegraded + transfer.flushed + transfer.evaporated;
        book[1]! += transfer.dissolved;
        book[2]! -= withdrawn;
        remaining = Math.max(0, this.oilSurfaceMass(spill, words) - withdrawn);
        changed = withdrawn !== 0;
      }
      if (vapour && spill.evaporation) {
        const previousMass = vapour[i]!;
        const exposed = spill.mass * evaporatedFraction(spill.evaporation, spill.profile, age);
        const evaporated = spill.drops
          ? previousMass +
            Math.min(remaining, exposed - spill.mass * evaporatedFraction(spill.evaporation, spill.profile, priorAge))
          : exposed;
        if (evaporated > previousMass) {
          vapour[i] = evaporated;
          const transfer = evaporated - previousMass;
          book[2]! -= transfer;
          remaining = Math.max(0, spill.mass - evaporated - unavailable);
          changed = true;
        }
      }
      const wave = waves?.[i];
      if (immersed && wave && remaining > 0) {
        const { rate, depth, mode } = wave;
        if (rate > 0 && depth > 0) {
          const amount =
            mode === 'fractional'
              ? remaining * oneMinusExp(rate * (age - priorAge))
              : Math.min(
                  remaining,
                  rate *
                    (mode === 'sweep'
                      ? age - priorAge
                      : fayAreaTime(spill.profile, age) - fayAreaTime(spill.profile, priorAge)),
                );
          const transfer = this.entrainOil(spill, words, time, tick, amount, depth);
          immersed[i]! += transfer;
          if (entrained && spill.drops?.law.trackEntrainment) entrained[i]! += transfer;
          book[1]! += transfer;
          book[2]! -= transfer;
          if (emulsion && transfer > 0) emulsion[i]! *= (remaining - transfer) / remaining;
          remaining -= transfer;
          changed ||= transfer > 0;
        }
      }
      if (emulsion && spill.emulsification) {
        const oilVolume = remaining / this.materials[spill.material]!.density;
        const oilThickness = oilVolume / radius / radius / Math.PI;
        if (!(remaining > 0)) emulsion[i] = 0;
        else if (oilThickness >= spill.emulsification.minimumOilThickness)
          emulsion[i] = emulsionWaterVolume(
            spill.emulsification,
            oilVolume,
            emulsion[i]!,
            windFactors![i]! * (age - priorAge),
          );
      }
      if (changed)
        this.setOilMass(spill, remaining, words, spill.dissolution !== undefined || (immersed?.[i] ?? 0) > 0);
    }
  }

  private entrainOil(
    spill: OilSpillState,
    words: Float64Array,
    time: number,
    tick: number,
    amount: number,
    depth: number,
  ): number {
    const drops = spill.drops!;
    const bins = drops.law.classes;
    let assigned = 0;
    for (let i = 0; i < bins.length; i++) {
      const slot = drops.first + i;
      const p = slot * STRIDE;
      const surfaceParcel = (spill.first + (i % spill.count)) * STRIDE;
      const x = words[surfaceParcel]!;
      const z = words[surfaceParcel + 2]!;
      const surface = this.surfaceAt(x, z, time);
      const intrusion = Math.min(depth, surface - this.bedAt(x, z));
      if (!(intrusion > 0)) continue;
      const mass = Math.min(amount - assigned, amount * bins[i]!.share);
      if (!(mass > 0)) continue;
      const y = surface - intrusion * ((this.random.block(tick, slot, 1)[0]! + 0.5) / 4294967296);
      const existing = words[p + 3]!;
      if (existing > 0) {
        const mix = mass / (existing + mass);
        words[p]! += (x - words[p]!) * mix;
        words[p + 1]! += (y - words[p + 1]!) * mix;
        words[p + 2]! += (z - words[p + 2]!) * mix;
      } else {
        words[p] = x;
        words[p + 1] = y;
        words[p + 2] = z;
        if (this.dispersionAges) (regionWords(this.host.memory, this.dispersionAges) as Float64Array)[slot] = 0;
      }
      words[p + 3] = existing + mass;
      words[p + 4] = drops.materials[i]!;
      words[p + 5] = WATER;
      assigned += mass;
    }
    return assigned;
  }

  private setOilMass(spill: OilSpillState, mass: number, words: Float64Array, keepPatch: boolean): void {
    const share = mass / spill.count;
    const last = (spill.first + spill.count - 1) * STRIDE;
    for (let p = spill.first * STRIDE; p <= last; p += STRIDE) {
      words[p + 3] = p === last ? mass - share * (spill.count - 1) : share;
      if (mass === 0 && !keepPatch) words[p + 5] = FREE;
    }
  }

  private resurfaceOil(owner: number, p: number, words: Float64Array, book: Float64Array): void {
    const immersed = regionWords(this.host.memory, this.spillWater!) as Float64Array;
    const vapour = this.spillVapour && (regionWords(this.host.memory, this.spillVapour) as Float64Array);
    const outflow =
      this.spillDropletOutflow && (regionWords(this.host.memory, this.spillDropletOutflow) as Float64Array);
    const returned = words[p + 3]!;
    const spill = this.oilSpills[owner]!;
    immersed[owner] = Math.max(0, immersed[owner]! - returned);
    book[1]! -= returned;
    book[2]! += returned;
    words[p + 3] = 0;
    words[p + 5] = FREE;
    this.setOilMass(
      spill,
      Math.max(0, spill.mass - (vapour?.[owner] ?? 0) - immersed[owner]! - (outflow?.[owner] ?? 0)),
      words,
      immersed[owner]! > 0,
    );
  }

  private seedOil(spill: OilSpillState, radius: number, mass: number, words: Float64Array): void {
    const { first, count, position, material } = spill;
    const pairs = Math.floor(count / 2);
    const share = mass / count;
    const massRadius = spill.waxFeed ? fedWaxMassRadius : spill.waxStoppingRadius ? waxMassRadius : Math.sqrt;
    let pairRadius = 0;
    for (let i = 0; i < count; i++) {
      const pair = Math.floor(i / 2);
      const angle = pair * GOLDEN_ANGLE;
      if (i % 2 === 0) pairRadius = pair === pairs ? 0 : radius * massRadius((pair + 0.5) / pairs);
      const signedRadius = i % 2 === 0 ? pairRadius : -pairRadius;
      const p = (first + i) * STRIDE;
      words[p] = position[0] + signedRadius * cos(angle);
      words[p + 1] = this.params.waterLevel;
      words[p + 2] = position[1] + signedRadius * sin(angle);
      words[p + 3] = i + 1 < count ? share : mass - share * (count - 1);
      words[p + 4] = material;
      words[p + 5] = SURFACE;
    }
  }

  private oilCentre(spill: OilSpillState, words: Float64Array): readonly [number, number] {
    const first = spill.first * STRIDE;
    const end = first + spill.count * STRIDE;
    let cx = 0;
    let cz = 0;
    for (let p = first; p < end; p += STRIDE) {
      cx += words[p]! - words[first]!;
      cz += words[p + 2]! - words[first + 2]!;
    }
    return [words[first]! + cx / spill.count, words[first + 2]! + cz / spill.count];
  }

  private expandOil(
    spill: OilSpillState,
    scale: number,
    words: Float64Array,
    [cx, cz]: readonly [number, number],
  ): void {
    const first = spill.first * STRIDE;
    const end = first + spill.count * STRIDE;
    for (let p = first; p < end; p += STRIDE) {
      words[p] = cx + (words[p]! - cx) * scale;
      words[p + 2] = cz + (words[p + 2]! - cz) * scale;
    }
  }

  step(context: StepContext, dt: number): void {
    this.requireAccepted();
    if (!Number.isFinite(dt) || dt <= 0)
      throw tracerError('unsupported', 'Tracer transport needs a finite positive interval. Use the PhysicsWorld step.');
    if (this.sharedExchange?.writtenTick === context.tick) return;
    const previousCell = this.cell;
    const accepted = this.ordinaryParcels(this.words());
    const undo = (this.undo ??= this.stateRegions().map((region) => ({
      region,
      stride:
        region === this.particles
          ? STRIDE * 8
          : region === this.dispersionAges || region === this.flocculation?.sizes
            ? 8
            : 0,
      saved: new Uint8Array(0),
    })));
    for (const entry of undo) this.saveRegion(entry, accepted);
    this.stepping = true;
    try {
      this.advance(context, dt);
      this.sharedExchange?.markWritten(context.tick);
      const used = this.ordinaryParcels(this.words());
      for (const { region, stride } of undo) {
        if (region.type !== 'f64' && region.type !== 'f32') continue;
        const values = regionWords(region.memory ?? this.host.memory, region);
        const end = stride ? (used * stride) / 8 : values.length;
        const reserved = stride ? (this.emissionCapacity * stride) / 8 : end;
        for (let word = 0; word < values.length; word++) {
          if (word === end) word = reserved;
          if (word === values.length) break;
          if (!Number.isFinite(values[word]))
            throw tracerError(
              'failed',
              'A tracer parcel or balance overflowed. Reduce the local scale or release rate.',
            );
        }
      }
    } catch (cause) {
      const next = this.ordinaryParcels(this.words());
      for (const entry of undo) this.restoreRegion(entry, accepted, next);
      this.cell = previousCell;
      throw cause;
    } finally {
      this.stepping = false;
    }
  }

  private stateBytes(region: Region): Uint8Array {
    return new Uint8Array((region.memory ?? this.host.memory).buffer, region.byteOffset, region.byteLength);
  }

  private saveRegion(entry: TracerUndoRegion, used: number): void {
    const bytes = this.stateBytes(entry.region);
    const front = entry.stride ? used * entry.stride : bytes.length;
    const back = entry.stride ? this.emissionCapacity * entry.stride : bytes.length;
    const count = front + bytes.length - back;
    if (entry.saved.length < count)
      entry.saved = new Uint8Array(Math.min(bytes.length, Math.max(count, 2 * entry.saved.length)));
    entry.saved.set(bytes.subarray(0, front));
    entry.saved.set(bytes.subarray(back), front);
  }

  private restoreRegion(entry: TracerUndoRegion, used: number, next: number): void {
    const bytes = this.stateBytes(entry.region);
    const front = entry.stride ? used * entry.stride : bytes.length;
    const back = entry.stride ? this.emissionCapacity * entry.stride : bytes.length;
    bytes.set(entry.saved.subarray(0, front));
    if (entry.stride) bytes.fill(0, front, Math.max(used, next) * entry.stride);
    bytes.set(entry.saved.subarray(front, front + bytes.length - back), back);
  }

  private requireAccepted(): void {
    if (!this.ledger)
      throw tracerError('state', 'Add the tracer solver to a PhysicsWorld before stepping or reading it.');
    if (this.stepping)
      throw tracerError(
        'state',
        'The tracer solver is stepping. Read its accepted parcels and balances between steps.',
      );
  }

  private advance(context: StepContext, dt: number): void {
    this.cell = context.cell;
    const sea = this.sea;
    const column = this.depthDiffusivity;
    const stokes = this.stokes;
    const { bed, cellSize } = this.params;
    if (sea)
      for (let axis = 0; axis < 3; axis++) this.seaOffset[axis] = (context.cell[axis]! - sea.cell[axis]!) * cellSize;
    if (typeof bed !== 'number')
      for (let axis = 0; axis < 3; axis++) this.bedOffset[axis] = (context.cell[axis]! - bed.cell[axis]!) * cellSize;
    if (this.random.seed !== context.seed) this.random = new RandomStream(context.seed, solverNumber(this.id));
    const time = (context.tick + 1) * dt,
      words = this.words(),
      book = this.book(),
      { capacity, horizontalDiffusivity: kh, verticalDiffusivity: kv, waterLevel } = this.params;
    const [seaX, seaY, seaZ] = this.seaOffset;
    const jet = this.jetBed;
    if (this.sharedExchange && jet) {
      let slot = this.ordinaryParcels(words);
      this.sharedExchange.settle(context, this.bedOffset[0], this.bedOffset[2], (x, y, z, amount) => {
        this.emitBedParcel([x, y, z], amount, slot++, jet.material, words, book);
      });
    }
    this.bedExchange?.clear();
    this.flushDispersedOil(dt, words, book);
    this.spreadOil(time, dt, context.tick, words, book);
    // Release: each source's mass this step, in particles of the set mass, the remainder carried to the next step.
    let free = 0;
    for (let s = 0; s < this.sources.length; s++) {
      const { source, material } = this.sources[s]!,
        start = source.start ?? 0,
        stop = source.stop ?? Infinity;
      if (time <= start || time - dt >= stop) continue;
      const rate = typeof source.rate === 'function' ? source.rate(time) : source.rate;
      if (!(rate >= 0 && Number.isFinite(rate)))
        throw tracerError(
          'unsupported',
          `Source ${s} gave a rate of ${rate} kg/s at ${time} s; its rate must be a finite number, 0 or more.`,
        );
      const overlap = (time < stop ? time : stop) - (time - dt > start ? time - dt : start);
      book[4 + s]! += rate * overlap;
      const at = typeof source.position === 'function' ? source.position(time) : source.position;
      if (!finiteTracerVector(at))
        throw tracerError(
          'failed',
          `Source ${s} gave an invalid position. Return three finite local metre coordinates.`,
        );
      free = this.release(4 + s, at, material, words, book, free);
    }
    // The breaches' cargo: each record's outflow over the step, at its centre, as its cargo's material.
    const breaches = context.inputs.get(HULL_BREACHES_FIELD.name);
    if (breaches && this.breachSlots > 0) {
      const [hullX, hullY, hullZ] = breaches.cell;
      const dx = (hullX - context.cell[0]) * cellSize;
      const dy = (hullY - context.cell[1]) * cellSize;
      const dz = (hullZ - context.cell[2]) * cellSize;
      const memory = breaches.region.memory ?? this.host.memory,
        rec = new Float64Array(memory.buffer, breaches.region.byteOffset, breaches.region.byteLength / 8),
        base = 4 + this.sources.length + Number(this.jetBed !== undefined),
        count = Math.min(this.breachSlots, rec[0]!, Math.floor((rec.length - 1) / HULL_BREACH_WORDS));
      for (let k = 0; k < count; k++) {
        const r = 1 + k * HULL_BREACH_WORDS,
          rate = rec[r + 12]!,
          material = this.breachMaterials[rec[r + 13]!] ?? -1;
        if (!(rate > 0 && Number.isFinite(rate)) || material < 0) continue;
        const at = [rec[r + 2]! + dx, rec[r + 3]! + dy, rec[r + 4]! + dz] as const;
        const mixture = this.breachMixes?.get(`${rec[r]}/${rec[r + 1]}`);
        const mass = rate * dt;
        if (mixture) {
          let remaining = mass;
          for (let i = 0; i < mixture.length; i++) {
            const item = mixture[i]!;
            const amount = i + 1 < mixture.length ? Math.min(remaining, mass * item.share) : remaining;
            remaining -= amount;
            book[item.slot]! += amount;
            free = this.release(item.slot, at, item.material, words, book, free);
          }
        } else {
          book[base + k]! += mass;
          free = this.release(base + k, at, material, words, book, free);
        }
      }
    }
    // Motion: the water's velocity (and a slick's windage), settling, and the random walk.
    const baseSpread = pow(2 * kh * dt, 0.5),
      sv = pow(2 * kv * dt, 0.5);
    const horizontalLaw = this.horizontalLaw;
    const ages = this.dispersionAges && (regionWords(this.host.memory, this.dispersionAges) as Float64Array);
    const flocs = this.flocculation;
    const diameters = flocs && (regionWords(this.host.memory, flocs.sizes) as Float64Array);
    const kernel = this.randomKernel;
    const batch =
      kernel &&
      (this.normalBatch ??= {
        rows: new Uint32Array(RANDOM_BATCH_SIZE),
        values: new Float64Array(3 * RANDOM_BATCH_SIZE),
      });
    const ordinary = this.ordinaryParcels(words);
    const liveSlots = ordinary + capacity - this.emissionCapacity;
    const slotOf = (slot: number) => (slot < ordinary ? slot : slot - ordinary + this.emissionCapacity);
    const decay = this.aqueousDecay;
    const transformed = decay && (regionWords(this.host.memory, decay.ledger) as Float64Array);
    if (decay) for (const [material, rate] of decay.rates) decay.fractions[material] = oneMinusExp(rate * dt);
    let normalNext = 0;
    let normalCount = 0;
    for (let cursor = 0; cursor < liveSlots; cursor++) {
      const i = slotOf(cursor),
        p = i * STRIDE,
        state = words[p + 5]!;
      if (state !== WATER && state !== SURFACE) continue;
      const materialIndex = words[p + 4]!;
      if (state === WATER && decay && transformed) {
        const mass = words[p + 3]!;
        const loss = mass * decay.fractions[materialIndex]!;
        if (loss > 0) {
          words[p + 3] = mass - loss;
          const lost = mass - words[p + 3]!;
          book[1]! -= lost;
          transformed[0]! += lost;
        }
        if (words[p + 3] === 0) continue;
      }
      const x = words[p]!,
        y = words[p + 1]!,
        z = words[p + 2]!,
        material = this.materials[materialIndex]!;
      let n0: number, n1: number, n2: number;
      if (batch && kernel) {
        while (normalNext < normalCount && batch.rows[normalNext]! < i) normalNext++;
        if (normalNext === normalCount || batch.rows[normalNext] !== i) {
          normalNext = 0;
          normalCount = 0;
          for (let candidate = cursor; candidate < liveSlots && normalCount < batch.rows.length; candidate++) {
            const slot = slotOf(candidate);
            const status = words[slot * STRIDE + 5];
            if (status === WATER || status === SURFACE) batch.rows[normalCount++] = slot;
          }
          const rows = batch.rows.subarray(0, normalCount);
          const values = batch.values.subarray(0, 3 * normalCount);
          kernel.normals(rows, context.tick, this.random.seed, this.random.solver, values);
        }
        const at = 3 * normalNext++;
        n0 = batch.values[at]!;
        n1 = batch.values[at + 1]!;
        n2 = batch.values[at + 2]!;
      } else [n0, n1, n2] = this.normals(context.tick, i);
      let sh = baseSpread;
      if (horizontalLaw && ages) {
        sh = horizontalSpread(horizontalLaw, ages[i]! * dt, dt);
        ages[i]! += 1;
      }
      let ux = 0,
        uy = 0,
        uz = 0;
      if (this.water) {
        const sampleY = sea && state === SURFACE ? this.surfaceAt(x, z, time) : y;
        const v = this.flowVelocity(this.water, x, sampleY, z, time);
        ux = v[0];
        uy = v[1];
        uz = v[2];
      } else if (sea && !stokes) {
        const sample =
          state === SURFACE
            ? sea.sample(x + seaX, z + seaZ, time, this.seaSample)
            : sea.water.sample(x + seaX, y + seaY - waterLevel, z + seaZ, time, this.flow);
        const v = tracerVelocity(sample?.velocity, 'sea');
        ux = v[0];
        uy = v[1];
        uz = v[2];
      }
      if (stokes) {
        stokesAt(stokes, state === SURFACE ? 0 : waterLevel - seaY - y, this.stokesVelocity);
        ux += this.stokesVelocity[0];
        uz += this.stokesVelocity[1];
      }
      if (state === SURFACE) {
        if (this.wind) {
          const share = material.windage ?? 0.03,
            w = this.flowVelocity(this.wind, x, this.surfaceAt(x, z, time) + 10, z, time);
          ux += share * w[0];
          uz += share * w[2];
        }
        words[p] = x + ux * dt + sh * n0;
        words[p + 2] = z + uz * dt + sh * n2;
        if (sea) words[p + 1] = this.surfaceAt(words[p]!, words[p + 2]!, time);
        continue;
      }
      const nx = x + ux * dt + sh * n0;
      const vertical = column ? turbulentVerticalStep(column, this.surfaceAt(x, z, time) - y, dt, n1) : sv * n1;
      let settling = this.settling[materialIndex]!;
      if (flocs && diameters && materialIndex === flocs.material) {
        const previous = diameters[i] || flocs.kinetics.initial;
        const diameter = flocDiameter(flocs.kinetics, previous, dt, x, y, z, time);
        settling = flocFallSpeed(flocs.kinetics, diameter);
        diameters[i] = diameter;
      }
      let ny = y + (uy - settling) * dt + vertical;
      const nz = z + uz * dt + sh * n2;
      // The surface reflects what is in the water; the bed keeps what reaches it.
      const surface = this.surfaceAt(nx, nz, time);
      const exchange = materialIndex === this.jetBed?.material ? this.bedExchange : undefined;
      const bedX = nx + this.bedOffset[0];
      const bedZ = nz + this.bedOffset[2];
      // TerrainBed extends edge heights for sampling. Mobile sediment is exchanged only over represented bed.
      const floor = exchange && !exchange.contains(bedX, bedZ) ? Number.NEGATIVE_INFINITY : this.bedAt(nx, nz);
      const parentSlick = this.dropletOwners?.get(i);
      if (parentSlick !== undefined) {
        if (ny < floor) ny = 2 * floor - ny;
        if (ny >= surface || floor >= surface) {
          this.resurfaceOil(parentSlick, p, words, book);
          continue;
        }
      }
      if (ny > surface) ny = 2 * surface - ny;
      if (parentSlick === undefined && ny <= floor) {
        ny = floor;
        words[p + 5] = BED;
        book[1]! -= words[p + 3]!;
        book[3]! += words[p + 3]!;
        exchange?.deposit(bedX, bedZ, words[p + 3]!);
      }
      words[p] = nx;
      words[p + 1] = ny;
      words[p + 2] = nz;
    }
    if (this.jetBed) {
      if (this.useBedJets) free = this.entrainBed(context, dt, time, free, this.jetBed);
      if (this.bedWash) this.entrainWash(dt, time, free, this.jetBed, this.bedWash);
    }
  }

  private entrainBed(context: StepContext, dt: number, time: number, free: number, bed: JetBed): number {
    const port = context.inputs.get(SWIM_WAKE_FIELD.name);
    if (!port) return free;
    const { region } = port;
    if (region.layout !== SWIM_WAKE_LAYOUT || region.type !== 'f64' || region.byteLength % (SWIM_WAKE_WORDS * 8))
      throw tracerError(
        'unsupported',
        'The swim wake port has an incompatible layout; connect the current SwimSolver wake output.',
      );
    const wake = regionWords(region.memory ?? this.host.memory, region) as Float64Array;
    const { cellSize, bed: bottom } = this.params;
    const wakeX = (port.cell[0] - context.cell[0]) * cellSize;
    const wakeY = (port.cell[1] - context.cell[1]) * cellSize;
    const wakeZ = (port.cell[2] - context.cell[2]) * cellSize;
    const [bedX, bedY, bedZ] = this.bedOffset;
    const words = this.words(),
      book = this.book(),
      lifted = 4 + this.sources.length,
      capacity = this.emissionCapacity;
    for (let w = 0; w < wake.length; w += SWIM_WAKE_WORDS) {
      const x = wake[w]! + wakeX,
        y = wake[w + 1]! + wakeY,
        z = wake[w + 2]! + wakeZ,
        radius = wake[w + 6]!;
      if (!(wake[w + 7]! > 0 && radius > 0 && y <= this.surfaceAt(x, z, time))) continue;
      const sample = typeof bottom === 'number' ? undefined : bottom.sample(x + bedX, z + bedZ);
      const floor = sample ? sample.elevation - bedY : this.bedAt(x, z);
      const [normalX, normalY, normalZ] = sample?.normal ?? FLAT_BED_NORMAL;
      const impulseX = wake[w + 3]!,
        impulseY = wake[w + 4]!,
        impulseZ = wake[w + 5]!;
      const downward = -(normalX * impulseX + normalY * impulseY + normalZ * impulseZ);
      const height = (y - floor) * normalY;
      const pectoral = (w / SWIM_WAKE_WORDS) % 2 === 1;
      const gap = pectoral ? bed.finGap?.(Math.floor(w / (2 * SWIM_WAKE_WORDS)), time) : undefined;
      if (
        gap !== undefined &&
        !(gap && gap.clearance > 0 && Number.isFinite(gap.clearance) && Number.isFinite(gap.approachSpeed))
      )
        throw tracerError(
          'unsupported',
          'Return a finite positive fin clearance and a finite bed-normal approach speed, or omit the sample.',
        );
      const squeeze =
        gap && gap.clearance < 2 * radius
          ? finGapRimStress(gap, radius, this.params.waterDensity, this.params.viscosity)
          : undefined;
      if (squeeze && (!Number.isFinite(squeeze.linear) || !Number.isFinite(squeeze.quadratic)))
        throw tracerError(
          'unsupported',
          'Fin-gap wall stress exceeds numeric range. Use physical fin clearance and approach speed.',
        );
      if (!(height > 0 && (squeeze || downward > 0))) continue;
      // The jet strikes the tangent plane below the source. Its normal impulse supplies the round-jet model.
      const offsetX = squeeze ? 0 : height * (impulseX / downward),
        offsetZ = squeeze ? 0 : height * (impulseZ / downward),
        centreX = x + offsetX,
        centreZ = z + offsetZ;
      const rings = squeeze || height >= 2 * radius ? bed.rings : undefined;
      const spread = rings ? radius : radius + 0.1 * hypot(height * (impulseY / downward), offsetX, offsetZ);
      const area = Math.PI * spread * spread;
      const rate = rings
        ? this.radialPickup(height, radius, downward / dt, bed, rings, squeeze)
        : pickupRate((0.05 * downward) / (dt * area), bed) * area;
      const mass = Math.min(rate * dt, bed.limit - book[lifted]!);
      if (!(mass > 0 && Number.isFinite(mass))) continue;
      // Project the tangent-plane annuli into the bed's x-z sampling coordinates.
      const denominator = 1 + normalY;
      const axisX = 1 - (normalX * normalX) / denominator,
        axisZ = 1 - (normalZ * normalZ) / denominator,
        crossAxis = (-normalX * normalZ) / denominator;
      for (let parcel = 0; parcel < JET_PARCELS; parcel++) {
        while (free < capacity && words[free * STRIDE + 5] !== FREE) free++;
        if (free === capacity) return free;
        const random = this.random.block(context.tick, w / SWIM_WAKE_WORDS, parcel + 1);
        const angle = (2 * Math.PI * (parcel + (random[0]! + 0.5) / 4294967296)) / JET_PARCELS;
        const quantile = (random[1]! + 0.5) / 4294967296;
        const distance = rings
          ? pickupRadius(rings, (rate * (parcel + quantile)) / JET_PARCELS)
          : spread * pow(0.0625 + 0.7475 * quantile, 0.5);
        const u = distance * cos(angle),
          v = distance * sin(angle),
          px = centreX + axisX * u + crossAxis * v,
          pz = centreZ + crossAxis * u + axisZ * v,
          floor = this.bedAt(px, pz),
          surface = this.surfaceAt(px, pz, time);
        // Van Rijn (1984), Part II, Eq. 37: use the suspension reference plane as the parcel release level.
        const py = floor + Math.max(0.01 * (surface - floor), bed.suspensionReferenceHeight);
        if (!(floor < py && py < surface)) continue;
        const share = mass / JET_PARCELS;
        free = this.liftBedParcel([px, py, pz], share, free, bed, words, book);
      }
    }
    return free;
  }

  private liftBedParcel(
    position: readonly [number, number, number],
    mass: number,
    free: number,
    bed: JetBed,
    words: Float64Array,
    book: Float64Array,
  ): number {
    const shared = this.sharedExchange;
    const requested = Math.min(mass, bed.limit - book[4 + this.sources.length]! - (shared?.proposedMass ?? 0));
    if (!(requested > 0 && Number.isFinite(requested))) return free;
    const [x, , z] = position;
    const [dx, , dz] = this.bedOffset;
    if (shared) return shared.propose(position, requested, dx, dz) ? free + 1 : free;
    const exchange = this.bedExchange as TracerBedExchange | undefined;
    const amount = exchange?.erode(x + dx, z + dz, requested) ?? requested;
    if (!(amount > 0)) return free;
    this.emitBedParcel(position, amount, free, bed.material, words, book);
    return free + 1;
  }

  private emitBedParcel(
    [x, y, z]: readonly [number, number, number],
    amount: number,
    slot: number,
    material: number,
    words: Float64Array,
    book: Float64Array,
  ): void {
    const at = slot * STRIDE;
    words[at] = x;
    words[at + 1] = y;
    words[at + 2] = z;
    words[at + 3] = amount;
    words[at + 4] = material;
    words[at + 5] = WATER;
    book[4 + this.sources.length]! += amount;
    book[0]! += amount;
    book[1]! += amount;
  }

  private entrainWash(dt: number, time: number, free: number, bed: JetBed, wash: BedWashGrid): void {
    const { water, referenceHeight, stressFactor, nx, nz, dx, dz } = wash;
    const { bed: bottom, cellSize } = this.params;
    const shiftX = (this.cell[0] - water.cell[0]) * cellSize;
    const shiftY = (this.cell[1] - water.cell[1]) * cellSize;
    const shiftZ = (this.cell[2] - water.cell[2]) * cellSize;
    const [bedX, bedY, bedZ] = this.bedOffset;
    const words = this.words();
    const book = this.book();
    const capacity = this.emissionCapacity;
    for (let row = 0; row < nz; row++) {
      const z = wash.z + (row + 0.5) * dz;
      for (let column = 0; column < nx; column++) {
        while (free < capacity && words[free * STRIDE + 5] !== FREE) free++;
        if (free === capacity) return;
        const x = wash.x + (column + 0.5) * dx;
        const sample = typeof bottom === 'number' ? undefined : bottom.sample(x + bedX, z + bedZ);
        const floor = sample ? sample.elevation - bedY : this.bedAt(x, z);
        const [normalX, normalY, normalZ] = sample?.normal ?? FLAT_BED_NORMAL;
        const sampleX = x + referenceHeight * normalX;
        const sampleY = floor + referenceHeight * normalY;
        const sampleZ = z + referenceHeight * normalZ;
        const surface = this.surfaceAt(x, z, time);
        if (!(normalY > 0 && floor < surface && sampleY < this.surfaceAt(sampleX, sampleZ, time))) continue;
        const [ux, uy, uz] = water.sample(
          sampleX + shiftX,
          sampleY + shiftY,
          sampleZ + shiftZ,
          time,
          this.flow,
        ).velocity;
        const normalSpeed = ux * normalX + uy * normalY + uz * normalZ;
        const tx = ux - normalSpeed * normalX;
        const ty = uy - normalSpeed * normalY;
        const tz = uz - normalSpeed * normalZ;
        const stress = stressFactor * (tx * tx + ty * ty + tz * tz);
        if (!Number.isFinite(stress))
          throw tracerError(
            'unsupported',
            'Bed wash shear exceeds numeric range; supply finite physical velocities and roughness.',
          );
        const mass = pickupRate(stress, bed) * dt * ((dx * dz) / normalY);
        const startY = floor + Math.min(referenceHeight, 0.5 * (surface - floor));
        free = this.liftBedParcel([x, startY, z], mass, free, bed, words, book);
      }
    }
  }

  private radialPickup(
    height: number,
    radius: number,
    force: number,
    bed: JetBed,
    rings: Float64Array,
    squeeze?: FinGapStress,
  ): number {
    const { waterDensity, viscosity } = this.params;
    // Match the delivered normal momentum to a top-hat circular jet at the source.
    const jet = squeeze
      ? undefined
      : wallJetProfile(
          height,
          2 * radius,
          Math.sqrt(force / (waterDensity * Math.PI * radius * radius)),
          waterDensity,
          viscosity,
          bed.turbulentTransition,
        );
    const scale = squeeze ? radius : height;
    const outer = jet ? Math.max(1, pow((jet.scale * jet.outer) / bed.threshold, 1 / 2.3)) : 1;
    if (!Number.isFinite(outer)) return 0;

    let innerSquared = 0;
    let rate = 0;
    const stretch = pow(outer, 1 / JET_OUTER_RINGS);
    // Keep the two samples of an annulus on the same side of the modelled shear jump.
    const transitionRadius = jet?.transition?.radius ?? 0;
    const transitionRing = Math.round(transitionRadius * JET_CORE_RINGS);
    let wallRadius = 1;
    for (let i = 1; i <= JET_CORE_RINGS + JET_OUTER_RINGS; i++) {
      const nominalRadius = i <= JET_CORE_RINGS ? i / JET_CORE_RINGS : (wallRadius *= stretch);
      const radial = i === transitionRing ? transitionRadius : nominalRadius;
      const outerSquared = scale * radial * (scale * radial);
      const widthSquared = outerSquared - innerSquared;
      // Integrate in squared radius, where the area element is constant, with two-point Gauss–Legendre quadrature.
      const near = Math.sqrt(innerSquared + (0.5 - GAUSS_OFFSET) * widthSquared) / scale;
      const far = Math.sqrt(innerSquared + (0.5 + GAUSS_OFFSET) * widthSquared) / scale;
      const nearStress = squeeze ? near * (squeeze.linear + near * squeeze.quadratic) : evaluateWallJet(jet!, near);
      const farStress = squeeze ? far * (squeeze.linear + far * squeeze.quadratic) : evaluateWallJet(jet!, far);
      const flux = pickupRate(nearStress, bed) + pickupRate(farStress, bed);
      rate += flux * (Math.PI * widthSquared * 0.5);
      const ring = 2 * (i - 1);
      rings[ring] = outerSquared;
      rings[ring + 1] = rate;
      innerSquared = outerSquared;
    }
    return rate;
  }

  /** Three standard normal numbers for particle `i` at `tick`, by Box-Muller from the counter-based stream. */
  private normals(tick: number, i: number): [number, number, number] {
    const block = this.random.block(tick, i, 0),
      u = (k: number) => (block[k]! + 0.5) / 4294967296,
      r1 = pow(-2 * ln(u(0)), 0.5),
      r2 = pow(-2 * ln(u(2)), 0.5),
      a1 = 6.283185307179586 * u(1),
      a2 = 6.283185307179586 * u(3);
    return [r1 * cos(a1), r1 * sin(a1), r2 * cos(a2)];
  }

  exportPorts(tick: number): readonly Port[] {
    this.requireAccepted();
    const tracer = { field: this.outputField.name, region: this.particles, tick, cell: this.cell };
    return this.bedExchange ? [tracer, this.bedExchange.port(tick)] : [tracer];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    const regions = [this.particles, this.ledger];
    if (this.bedExchange) regions.push(...this.bedExchange.regions());
    if (this.aqueousDecay) regions.push(this.aqueousDecay.ledger);
    if (this.spillRadii) regions.push(this.spillRadii);
    if (this.spillVapour) regions.push(this.spillVapour);
    if (this.spillWater) regions.push(this.spillWater);
    if (this.spillDropletOutflow) regions.push(this.spillDropletOutflow);
    if (this.spillEntrained) regions.push(this.spillEntrained);
    if (this.spillEmulsion) regions.push(this.spillEmulsion);
    if (this.spillSolutes) regions.push(this.spillSolutes);
    if (this.dispersionAges) regions.push(this.dispersionAges);
    if (this.flocculation) regions.push(this.flocculation.sizes);
    return regions;
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** Accepted dry sediment, kg, already removed from the shared bed and entering parcels next tick. */
  get sedimentInTransit(): number {
    this.requireAccepted();
    return this.sharedExchange?.inTransit() ?? 0;
  }

  /** The mass, kg: released, in the water, floating on the surface and settled on the bed. */
  get budget(): { released: number; water: number; surface: number; bed: number } {
    this.requireAccepted();
    const b = this.book();
    // A fed patch keeps all its oil at the surface. Read its current share from the parcels so the
    // ledger never accumulates rounding error from adding thousands of small per-tick increments.
    let fed = 0;
    for (const spill of this.oilSpills) if (spill.releaseDuration > 0) fed += this.oilSurfaceMass(spill, this.words());
    return { released: b[0]! + fed, water: b[1]!, surface: b[2]! + fed, bed: b[3]! };
  }

  /** Cumulative oil vapour, kg. Included in `budget.released` and excluded from the liquid and bed terms. */
  get evaporatedMass(): number {
    this.requireAccepted();
    const constituentVapour = this.sumOilSoluteLoss('vapourOffset');
    if (!this.spillVapour) return constituentVapour;
    const vapour = regionWords(this.host.memory, this.spillVapour) as Float64Array;
    return vapour.reduce((total, mass) => total + mass, constituentVapour);
  }

  /** Cumulative biodegraded oil, kg. Included in `budget.released` and excluded from the liquid and bed terms. */
  get biodegradedMass(): number {
    this.requireAccepted();
    const decay = this.aqueousDecay;
    const submerged = decay ? (regionWords(this.host.memory, decay.ledger) as Float64Array)[0]! : 0;
    return this.sumOilSoluteLoss('biodegraded', submerged);
  }

  /** Cumulative dissolved and dispersed oil carried out of flow-through pools, kg. Included in `budget.released` only. */
  get flushedOilMass(): number {
    this.requireAccepted();
    const dissolved = this.sumOilSoluteLoss('flushOffset');
    if (!this.spillDropletOutflow) return dissolved;
    const outflow = regionWords(this.host.memory, this.spillDropletOutflow) as Float64Array;
    return outflow.reduce((total, mass) => total + mass, dissolved);
  }

  /** Gross oil moved from a release into droplets, kg. Counts repeated entrainment when tracking is enabled. */
  oilEntrainedMass(index: number): number | undefined {
    this.requireAccepted();
    if (!this.spillEntrained || !this.oilSpills[index]?.drops?.law.trackEntrainment) return undefined;
    return (regionWords(this.host.memory, this.spillEntrained) as Float64Array)[index];
  }

  private sumOilSoluteLoss(kind: 'biodegraded' | 'flushOffset' | 'vapourOffset', initial = 0): number {
    if (!this.spillSolutes) return initial;
    const solutes = regionWords(this.host.memory, this.spillSolutes) as Float64Array;
    let total = initial;
    for (const { dissolution } of this.oilSpills) {
      if (!dissolution) continue;
      const offset = kind === 'biodegraded' ? 1 : dissolution[kind];
      if (!offset) continue;
      for (let i = 0; i < dissolution.solutes.length; i++)
        total += solutes[dissolution.first + dissolution.stride * i + offset]!;
    }
    return total;
  }

  /** Oil mass by spill, constituent and pathway. Dissolved mass is included in `budget.water`. */
  oilSolute(index: number, solute: number): TracerOilSoluteMass | undefined {
    this.requireAccepted();
    const dissolution = this.oilSpills[index]?.dissolution;
    if (!this.spillSolutes || !dissolution?.solutes[solute]) return undefined;
    const solutes = regionWords(this.host.memory, this.spillSolutes) as Float64Array;
    const first = dissolution.first + dissolution.stride * solute;
    const mass: TracerOilSoluteMass = { dissolved: solutes[first]!, biodegraded: solutes[first + 1]! };
    if (dissolution.flushOffset) mass.flushed = solutes[first + dissolution.flushOffset]!;
    if (dissolution.vapourOffset) mass.evaporated = solutes[first + dissolution.vapourOffset]!;
    return mass;
  }

  /** Nominal axisymmetric film at a finite release's centre in cell-local metres. Thickness is in metres. */
  oilFilm(
    index: number,
  ): { centre: readonly [number, number]; radius: number; meanThickness: number; centreThickness: number } | undefined {
    this.requireAccepted();
    const spill = this.oilSpills[index];
    if (!spill || !this.spillRadii) return undefined;
    const radius = (regionWords(this.host.memory, this.spillRadii) as Float64Array)[index]!;
    if (!(radius > 0)) return undefined;
    const words = this.words();
    const mass = this.oilSurfaceMass(spill, words);
    if (!(mass > 0)) return undefined;
    const water = this.spillEmulsion && (regionWords(this.host.memory, this.spillEmulsion) as Float64Array);
    const volume = mass / this.materials[spill.material]!.density + (water?.[index] ?? 0);
    const meanThickness = volume / radius / radius / Math.PI;
    const profileMean = spill.waxFeed ? FED_WAX_FILM_MEAN : spill.waxStoppingRadius ? WAX_FILM_MEAN : 1;
    return {
      centre: this.oilCentre(spill, words),
      radius,
      meanThickness,
      centreThickness: meanThickness / profileMean,
    };
  }

  /** Water uptake, mixture density and dynamic viscosity of a floating emulsifying release. */
  oilEmulsion(index: number): TracerOilEmulsion | undefined {
    this.requireAccepted();
    const spill = this.oilSpills[index];
    if (!spill?.emulsification || !this.spillEmulsion) return undefined;
    const mass = this.oilSurfaceMass(spill, this.words());
    if (!(mass > 0)) return undefined;
    const water = regionWords(this.host.memory, this.spillEmulsion) as Float64Array;
    return emulsionProperties(
      mass,
      this.materials[spill.material]!.density,
      water[index]!,
      this.params.waterDensity,
      spill.emulsification.oilViscosity,
    );
  }

  private oilSurfaceMass(spill: OilSpillState, words: Float64Array): number {
    // All parcels except the last have equal mass. The final one retains the division remainder.
    const { first, count } = spill;
    return words[first * STRIDE + 3]! * (count - 1) + words[(first + count - 1) * STRIDE + 3]!;
  }

  /** Cumulative kg lifted out of the erodible layer by water jets. Included in `budget.released`. */
  get jetErosion(): number {
    this.requireAccepted();
    return this.jetBed ? this.book()[4 + this.sources.length]! : 0;
  }

  /** Copy each live particle's accepted position, mass, material and state. Consume between world steps. */
  *particlesOf(): Generator<{
    position: [number, number, number];
    mass: number;
    material: number;
    state: 'water' | 'surface' | 'bed';
  }> {
    this.requireAccepted();
    const ordinary = this.ordinaryParcels(this.words());
    for (const [first, end] of [
      [0, ordinary],
      [this.emissionCapacity, this.params.capacity],
    ] as const) {
      for (let from = first; from < end; from += 256) {
        // A generator can be paused by its caller. Hold only a copy, with no view into growable world memory.
        this.requireAccepted();
        const words = this.words().slice(from * STRIDE, Math.min(from + 256, end) * STRIDE);
        for (let p = 0; p < words.length; p += STRIDE) {
          const state = words[p + 5]!;
          if (state === FREE || words[p + 3] === 0) continue;
          yield {
            position: [words[p]!, words[p + 1]!, words[p + 2]!],
            mass: words[p + 3]!,
            material: words[p + 4]!,
            state: state === WATER ? 'water' : state === SURFACE ? 'surface' : 'bed',
          };
        }
      }
    }
  }

  /** The materials of the releases, including the erodible bed layer, in the order particles name them. */
  get materialList(): readonly TracerMaterial[] {
    return this.materials;
  }

  /**
   * Sample equally likely tracer runs at the same time. Give the bounds in the first member's origin cell
   * and use the same cell size in every world. Results in grid order give concentration mean and population
   * standard deviation in kg/m³ and the fraction of members strictly above `threshold` (default 0 kg/m³).
   * Includes water and surface parcels, with the same binning as {@link TracerSolver.concentration}.
   */
  static ensembleConcentration(
    members: readonly TracerSolver[],
    min: readonly [number, number, number],
    max: readonly [number, number, number],
    cells: readonly [number, number, number],
    threshold = 0,
  ): { mean: Float64Array; deviation: Float64Array; exceedance: Float64Array } {
    const first = members?.[0];
    if (!(first instanceof TracerSolver) || !Number.isFinite(threshold) || threshold < 0)
      throw tracerError(
        'unsupported',
        'Give at least one tracer run and a finite nonnegative concentration threshold.',
      );
    const base = first.concentration(min, max, cells).mass;
    const mean = Float64Array.from(base);
    const deviation = new Float64Array(base.length);
    const exceedance = Float64Array.from(base, (concentration) => Number(concentration > threshold));
    const cellSize = first.params.cellSize;
    const [x, y, z] = first.host.cell;
    for (let n = 1; n < members.length; n++) {
      const member = members[n];
      if (!(member instanceof TracerSolver))
        throw tracerError('unsupported', 'Supply an initialized TracerSolver for every ensemble member.');
      member.requireAccepted();
      if (member.params.cellSize !== cellSize)
        throw tracerError(
          'unsupported',
          'Tracer ensemble world cell sizes differ. Use the same cell size for every run.',
        );
      const [a, b, c] = member.host.cell;
      const dx = (x - a) * cellSize;
      const dy = (y - b) * cellSize;
      const dz = (z - c) * cellSize;
      const sample = member.concentration(
        [min[0] + dx, min[1] + dy, min[2] + dz],
        [max[0] + dx, max[1] + dy, max[2] + dz],
        cells,
      ).mass;
      for (let i = 0; i < sample.length; i++) {
        const value = sample[i]!;
        const difference = value - mean[i]!;
        mean[i]! += difference / (n + 1);
        deviation[i]! += difference * (value - mean[i]!);
        exceedance[i]! += Number(value > threshold);
      }
    }
    for (let i = 0; i < mean.length; i++) {
      deviation[i] = Math.sqrt(deviation[i]! / members.length);
      exceedance[i]! /= members.length;
    }
    return { mean, deviation, exceedance };
  }

  /**
   * The concentration in the water on a grid of `cells` over the box from `min` to `max`, kg/m^3 (x fastest, then y, then
   * z), with the colour it gives the water: the mass-weighted colour of the material in each cell and its concentration.
   */
  concentration(
    min: readonly [number, number, number],
    max: readonly [number, number, number],
    cells: readonly [number, number, number],
  ): { mass: Float32Array; colour: Float32Array } {
    this.requireAccepted();
    if (
      !finiteTracerVector(min) ||
      !finiteTracerVector(max) ||
      !finiteTracerVector(cells) ||
      cells.some((count) => !Number.isSafeInteger(count) || count <= 0) ||
      max.some((bound, axis) => bound <= min[axis]!)
    )
      throw tracerError(
        'unsupported',
        'The concentration grid is invalid. Give increasing metre bounds and positive whole cell counts.',
      );
    const [nx, ny, nz] = cells;
    const count = nx * ny * nz;
    const volume = ((((max[0] - min[0]) / nx) * (max[1] - min[1])) / ny) * ((max[2] - min[2]) / nz);
    if (!Number.isSafeInteger(3 * count) || !Number.isFinite(volume) || volume <= 0)
      throw tracerError(
        'unsupported',
        'The concentration grid is outside numerical range. Reduce its dimensions or rescale its bounds.',
      );
    let mass: Float32Array, colour: Float32Array;
    try {
      mass = new Float32Array(count);
      colour = new Float32Array(count * 3);
    } catch (cause) {
      if (!(cause instanceof RangeError)) throw cause;
      throw tracerError(
        'unsupported',
        'The concentration grid does not fit. Query a smaller area or request fewer cells.',
      );
    }
    for (const particle of this.particlesOf()) {
      if (particle.state === 'bed') continue;
      const [x, y, z] = particle.position,
        i = Math.floor(((x - min[0]) / (max[0] - min[0])) * nx),
        j = Math.floor(((y - min[1]) / (max[1] - min[1])) * ny),
        k = Math.floor(((z - min[2]) / (max[2] - min[2])) * nz);
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
      const c = i + nx * (j + ny * k),
        rgb = this.materials[particle.material]!.colour;
      mass[c]! += particle.mass / volume;
      for (let n = 0; n < 3; n++) colour[3 * c + n]! += (particle.mass / volume) * rgb[n]!;
    }
    for (let c = 0; c < mass.length; c++) {
      if (!(mass[c]! > 0)) continue;
      if (!Number.isFinite(mass[c]))
        throw tracerError(
          'failed',
          'The tracer concentration overflowed. Increase cell size or reduce the source mass.',
        );
      for (let n = 0; n < 3; n++) {
        const channel = 3 * c + n;
        if (!Number.isFinite(colour[channel]))
          throw tracerError(
            'failed',
            'A tracer colour sum overflowed. Use finite linear colours and a larger concentration cell.',
          );
        colour[channel]! /= mass[c]!;
      }
    }
    return { mass, colour };
  }
}
