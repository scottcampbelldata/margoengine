// Whitecaps, foam and spray (SEA-13 of docs/physics-solvers.md): the foam on the sea's surface as a framework solver, made by
// the breakers of the sea's own spectrum (breaking.ts, the breaking ST4's dissipation describes), carried and stretched by the
// water's surface drift, gathered into windrows, and fading as its bubbles burst; ships leave wakes of it; and the spray the
// whitecaps throw into the air (spray.ts).
//
// Breakers are events, not a smooth field. Each statistics cell's spectrum gives, per (frequency, direction) bin, the
// breaking crest length per area Lambda (Leckler et al. 2013), hence N = Lambda / (L_b tau*) breakers per area per second,
// each a crest of length L_b = 0.3 lambda (Duncan 1981) breaking for tau* = 0.8 T (Reul and Chapron 2003, after Phillips et
// al. 2001). The solver draws them as a Poisson process on the world's counter-based random numbers, so the same seed
// gives the same breakers. With a phase-resolving surface, its carrier phase sets the birth position. An active breaker
// is a white patch, its crest across the wave and 0.048 lambda deep, moving at
// the crest speed c: over its life it sweeps a strip 0.8 lambda long. Behind it lies residual foam of whiteness d that
// fades with e-folding time tau_e. d and tau_e are set so that, on average, the foam covers what Leckler et al.'s ST4
// whitecap law gives, W = 0.30 integral of lambda Lambda, with Reul and Chapron's active share of 0.16:
// - d tau_e = 0.2377 T: the residual area-time, 0.84 of kappa lambda L_b tau*, over the strip's area;
// - tau_e scales with the active duration in seawater, approximating the time to peak visible area. The freshwater
//   and explicit constant-decay cases use their configured time while d <= 1.
// - if that time would require d > 1, keep d = 1 and extend tau_e to match the residual area-time.
// So small breakers leave faint foam that is soon gone and storm breakers leave dense foam that trails.
//
// Transport. Foam is carried by the water's surface: the current (a water FlowField), the waves' surface Stokes drift (from
// the spectrum), a wind drift of `windDrift` of U10 (default 0.6 percent, the quasi-Eulerian 0.4 to 0.8 percent of Ardhuin et
// al. 2009), and Langmuir circulation. Above 3 m/s the windrows converge foam into lines along the wind, `spacing` apart
// (default 30 m), sweeping at 1 percent of U10, spun up over 5 minutes (Leibovich 1983). The transport is in flux form with a
// limiter, so foam is conserved, piles into the convergence lines, and is stretched by the flow's shear without
// spreading. Coverage is held at 1; what would pile beyond it thickens the foam that is there.
//
// Ships. Each ship lays its wake foam around and behind its hull each step:
// - the bow waves' breaking along two arms 19.5 degrees off the track, by its Froude number;
// - the stern's white water, two beams long and fully white (Reed and Milgram 2002);
// - the turbulent wake out to one ship length, its width growing as x^(1/5).
// `wakePersistence` is an authored optical e-folding time, 150 s by default. Acoustic wake detection
// measures submerged bubbles over a different window and cannot determine the surface foam e-folding time.
//
// Fields. It owns `seaFoam`: per cell, the foam coverage and the active whitecap coverage, f32, x fastest.
// State: the foam's whiteness and decay rate per cell, the breakers alive, and the windrows' age.
import type {
  FlowField,
  FlowSample,
  SeaSurface,
  WaveSpectrumField,
  WaveSpectrumSample,
  Wind,
} from '@margoengine/math/fields';
import { atan2, cos, exp, hypot, pow, sin } from '@margoengine/math/pinned';
import { RandomStream, solverNumber } from '@margoengine/math/random';
import type { PhysicsBody } from '../body.js';
import { regionWords } from '../world/memory.js';
import {
  type Cell,
  type FieldDescriptor,
  type Port,
  type RateLevel,
  type Region,
  rateOf,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import { ACTIVE_PERIODS, ACTIVE_SHARE, type BreakingStatistics, breakingStatistics, CREST_SHARE } from './breaking.js';
import { whitecapDecayTime } from './decay.js';
import { bagBreakups, sprayFlux } from './spray.js';
import { type ShipFoamWaterline, shipBowWaterline } from './ship-foam.js';
import { spumeFlux } from './spume.js';
import { windSeaCoverage, windSeaMoments } from './wind-sea-coverage.js';
import { bubblePlume, surfaceCurrent } from './plume.js';
import { HULL_BREACH_WORDS, HULL_BREACHES_FIELD } from '../world/flooding.js';
import { foamError } from './errors.js';
import {
  AIR_HEADER,
  AIR_LAYOUT,
  airError,
  airRows,
  BREAKER_AIR,
  BREAKER_WORDS,
  SURFACED_AIR,
  SURFACED_WORDS,
} from './bubble-exchange.js';
import type { FoamTransportKernel, FoamTransportWorkCounts } from './kernel.js';

export type { FoamTransportWorkCounts, FoamTransportWorkerWork } from './kernel.js';
import {
  WAKE_BREAKING_FIELD,
  WAKE_BREAKING_HEADER_WORDS,
  WAKE_BREAKING_LAYOUT,
  WAKE_BREAKING_WORDS,
} from '../sea/wake-breaking.js';

export {
  ACTIVE_PERIODS,
  ACTIVE_SHARE,
  type BreakingStatistics,
  breakingStatistics,
  CREST_SHARE,
  SATURATION_THRESHOLD,
  WHITECAP_COEFFICIENT,
} from './breaking.js';
export { bagBreakups, sprayFlux, sprayPerWhitecap } from './spray.js';
export { type ShipFoamWaterline, shipBowWaterline } from './ship-foam.js';
export { andreasSprayFlux, spumeFlux } from './spume.js';
export { windSeaCoverage } from './wind-sea-coverage.js';
export { whitecapDecayTime } from './decay.js';
export {
  BUBBLE_SLIP,
  type BubblePlumeOptions,
  bubblePlume,
  PLUME_ENTRAINMENT,
  SURFACE_ENTRAINMENT,
  type SurfacingPlume,
  surfaceCurrent,
} from './plume.js';

/** The registry field of the foam: per cell, the foam coverage and the active whitecap coverage (0 to 1), f32. */
export const SEA_FOAM_FIELD: FieldDescriptor = {
  name: 'seaFoam',
  kind: 'uniformGrid',
  quantity: 'foamCoverage',
  unit: '1',
  centring: 'cell',
};
/** The layout of the foam solver's regions. */
export const SEA_FOAM_LAYOUT = 1;

/** Residual foam's e-folding time in sea water, s (Monahan and Zietlow 1969, 3.85 s). */
export const SALT_FOAM_DECAY = 3.8;
/** Residual foam's e-folding time in fresh water, s (2.54 s). */
export const FRESH_FOAM_DECAY = 2.5;
/** The active patch's depth along the wave, as a share of its wavelength: Reul and Chapron's active share of the coverage. */
const ACTIVE_DEPTH = ACTIVE_SHARE * 0.3;
/**
 * The residual foam's whiteness times its persistence per period, d tau_e = 0.2377 T: the residual share of kappa lambda L_b
 * tau* over the strip a breaker leaves, its sweep of 0.8 lambda and its patch's depth.
 */
const RESIDUAL = ((1 - ACTIVE_SHARE) * 0.3 * ACTIVE_PERIODS) / (ACTIVE_PERIODS + ACTIVE_DEPTH);
/** Words of a breaker: x, z, direction x, z, speed, half crest length, half depth, age, life, whiteness, decay rate. */
const BREAKER = 11;
const TWO_PI = 6.283185307179586;
/** The bow waves' arms: Kelvin's half-angle, 19.47 degrees. */
const KELVIN = 0.3398369094541219;

/** A ship whose hull lays wake foam: a rigid body, or a track of its own. */
export interface FoamShip {
  /** The ship's body; its position and velocity (the ship heads the way it moves) are read every step. */
  readonly body?: PhysicsBody;
  /** Or a track: where the ship's centre is and how fast it moves at time t, [x, z] m and [u, w] m/s. */
  readonly track?: (time: number) => { position: readonly [number, number]; velocity: readonly [number, number] };
  /** Length on the waterline, m. */
  readonly length: number;
  /** Beam, m. */
  readonly beam: number;
  /** The bow's actual design draft and half entrance angle. Omit it to use the length-based approximation. */
  readonly waterline?: ShipFoamWaterline;
  /** Waterline width at the stern, m. Defaults to beam. */
  readonly sternWidth?: number;
  /**
   * Where its propellers' races boil up to the surface (a `ShipSolver`'s `wash`): each from `position` [x, z] m along
   * `direction` for `reach` m, `radius` m wide where it surfaces, its water moving at `speed` m/s there (default none).
   */
  readonly wash?: (time: number) => readonly {
    readonly position: readonly [number, number];
    readonly direction: readonly [number, number];
    readonly reach: number;
    readonly radius: number;
    readonly speed: number;
  }[];
}

/** The race speed at the surface that whitens it fully, m/s: the boil behind a working screw (a calibration: docs/limits.md). */
export const WASH_SPEED = 1;

/** What a {@link FoamSolver} is made from. */
export interface FoamParams {
  /** The sea: a wave spectrum field (`WaveSolver.field`, or the solver itself for its friction velocity). */
  readonly waves:
    | WaveSpectrumField
    | { readonly field: WaveSpectrumField; frictionVelocity?(x: number, z: number): number };
  /** Align spectral breaker births to their carriers on this pure, phase-resolving surface (default none). */
  readonly crestSurface?: Pick<SeaSurface, 'cell' | 'elevation'>;
  /** The grid: cells along x and z (default 128 by 128). */
  readonly cells?: readonly [number, number];
  /** Cell size, m (default 2). */
  readonly cellSize?: number;
  /** Side length of each world origin cell, m. Pass PhysicsWorld.cellSize when different from 4096. */
  readonly originCellSize?: number;
  /** The grid's centre, [x, z] m (default [0, 0]). */
  readonly centre?: readonly [number, number];
  /** Spacing of the breaking statistics, m: the spectrum is sampled this far apart (default 64). */
  readonly statistics?: number;
  /** The wind for drift and windrows (default none). Use neutral-equivalent wind at 10 m for wind-sea coverage. */
  readonly wind?: Wind;
  /**
   * With wind, use Hwang–Sletten deep-water wind-sea coverage to set the residual foam area-time.
   * Water level is in the foam cell (default 0 m). In shallow water, outside the wind-sea wave-age
   * range, or without wind, use Leckler's spectral closure.
   */
  readonly windSeaCoverage?: { readonly waterLevel?: number };
  /** Set `'spectral'` to always use Leckler. The default `'auto'` selects Hwang–Sletten in its wind-sea domain. */
  readonly coverageModel?: 'auto' | 'spectral';
  /** The water's current at the surface (default none). */
  readonly current?: FlowField;
  /**
   * Fixed residual e-folding time, s. By default spectral seawater breakers scale with their active duration.
   * Fresh water uses 2.5 s. Foam added without a formation time uses 3.8 s in seawater.
   */
  readonly decay?: number;
  /** The wind drift of the surface, a share of U10 (default 0.006). */
  readonly windDrift?: number;
  /** Langmuir windrows: their spacing, m, sweep speed as a share of U10 and spin-up time, s, or false for none. */
  readonly windrows?: { readonly spacing?: number; readonly speed?: number; readonly spinUp?: number } | false;
  /** Ships laying wake foam. */
  readonly ships?: readonly FoamShip[];
  /**
   * Take the air escaping damaged hulls under water (`hullBreaches`, written by a `HullSolver` with compartments; default
   * true): each breach's bubble plume rises to the surface (`bubblePlume`) and its boil whitens the water out to where
   * its surface current (`surfaceCurrent`) falls under the wash's speed. The hull solver must step in the foam's cell.
   */
  readonly bubbles?: boolean;
  /** The wake foam's e-folding time, s (default 150). */
  readonly wakePersistence?: number;
  /** At most this many breakers alive at once (default 8192). */
  readonly capacity?: number;
  /** Its rate level (default 0, the world's base rate). */
  readonly rate?: RateLevel;
}

const ORIGIN: Cell = [0, 0, 0];
const WIDTH_LIMIT = 4096;
const DIAGONAL = Math.SQRT1_2;
const CREST_COS = [1, DIAGONAL, 0, -DIAGONAL, -1, -DIAGONAL, 0, DIAGONAL];
const CREST_SIN = [0, DIAGONAL, 1, DIAGONAL, 0, -DIAGONAL, -1, -DIAGONAL];

function extent(value: number, label: string): number {
  if (!Number.isFinite(value))
    throw foamError('failed', label + ' exceeds numeric range. Reduce the scene extent or use local origin cells.');
  return value;
}

function relocate(from: Cell, to: Cell | undefined, size: number, out: [number, number, number]): void {
  const target = to ?? ORIGIN;
  if (
    target.length !== 3 ||
    !Number.isSafeInteger(target[0]) ||
    !Number.isSafeInteger(target[1]) ||
    !Number.isSafeInteger(target[2])
  )
    throw foamError('unsupported', 'A foam input has an invalid origin cell. Supply three signed integer coordinates.');
  for (let axis = 0; axis < 3; axis++) out[axis] = extent((from[axis]! - target[axis]!) * size, 'Foam origin offset');
}

function waveSample(sample: WaveSpectrumSample): WaveSpectrumSample {
  if (
    !sample ||
    !(sample.frequencies instanceof Float64Array) ||
    !(sample.directions instanceof Float64Array) ||
    !(sample.energy instanceof Float64Array) ||
    sample.frequencies.length === 0 ||
    sample.directions.length === 0 ||
    sample.energy.length !== sample.frequencies.length * sample.directions.length ||
    !(sample.density > 0 && Number.isFinite(sample.density)) ||
    !(Number.isFinite(sample.depth) || sample.depth === Infinity)
  )
    throw foamError(
      'unsupported',
      'Foam needs finite wave energy bins, positive water density and a valid depth. Return a shaped spectrum.',
    );
  return sample;
}

/** The sea's foam, a framework solver. `id` is `'foam'` unless a world holds more. */
export class FoamSolver implements Solver<FoamParams> {
  private readonly id: string;
  private readonly wakeBreaking?: FieldDescriptor;
  private breakerAir?: Region;
  private nextAir = new Float64Array(0);
  private entrainment: Float64Array[] = [];
  private host!: SolverHost;
  private cell: Cell = ORIGIN;
  private field!: WaveSpectrumField;
  private friction: ((x: number, z: number) => number) | undefined;
  private nx = 0;
  private nz = 0;
  private h = 0;
  private originCellSize = 4096;
  private readonly waveOffset: [number, number, number] = [0, 0, 0];
  private readonly crestOffset: [number, number, number] = [0, 0, 0];
  private readonly windOffset: [number, number, number] = [0, 0, 0];
  private readonly currentOffset: [number, number, number] = [0, 0, 0];
  private readonly bubbleOffset: [number, number, number] = [0, 0, 0];
  private x0 = 0;
  private z0 = 0;
  private g = 9.80665;
  private sx = 0;
  private sz = 0;
  private wind: Wind | undefined;
  private crestSurface?: FoamParams['crestSurface'];
  private coverageWaterLevel = 0;
  private acceptedCoverage?: Region;
  private nextCoverage = new Float64Array(0);
  private residualScale = new Float64Array(0);
  private current: FlowField | undefined;
  private decay = SALT_FOAM_DECAY;
  private fixedBreakerDecay?: number;
  private windDrift = 0.006;
  private rows: { spacing: number; speed: number; spinUp: number } | undefined;
  private ships: readonly FoamShip[] = [];
  private wakeRate = 1 / 150;
  private bubbles = true;
  private capacity = 0;
  private level: RateLevel = 0;
  private random = new RandomStream(0, 0);
  private foam!: Region;
  private breakers!: Region;
  private clock!: Region;
  private published!: Region;
  private spectrum: WaveSpectrumSample | undefined;
  private stats: BreakingStatistics[] = [];
  private frequencies = new Float64Array(0);
  private directions = new Float64Array(0);
  private nextFoam = new Float64Array(0);
  private nextBreakers = new Float64Array(0);
  private nextClock = new Float64Array(0);
  private active = new Float32Array(0);
  private nextPublished = new Float32Array(0);
  private xFaces = new Float64Array(0);
  private zFaces = new Float64Array(0);
  private stepping = false;
  private native: FoamTransportKernel | null = null;
  private acceptedWork: FoamTransportWorkCounts | undefined;

  /** Loads the native SIMD transport. The caller counts as one thread. Two or four need Node or an isolated worker. */
  static async load({
    id,
    wakeBreaking,
    breakingBubbles,
    threads,
    signal,
  }: {
    readonly id?: string;
    readonly wakeBreaking?: FieldDescriptor;
    readonly breakingBubbles?: boolean;
    readonly threads?: number;
    readonly signal?: AbortSignal;
  } = {}): Promise<FoamSolver> {
    const solver = new FoamSolver(id, wakeBreaking, breakingBubbles);
    const { loadFoamKernel } = await import('./kernel.js');
    solver.native = await loadFoamKernel({ threads, signal });
    return solver;
  }

  /** Actual native transport work of the last accepted step that advected foam. Undefined for scalar or still flow. */
  workCounts(): FoamTransportWorkCounts | undefined {
    return this.acceptedWork;
  }

  /** Releases it, as `dispose()` does, for `using`. */
  [Symbol.dispose](): void {
    this.dispose();
  }

  /** Releases this solver's transport workers. */
  dispose(): void {
    if (this.stepping) throw foamError('state', 'Wait for the foam step to finish before disposing its workers.');
    this.native?.close();
    this.native = null;
  }
  private readonly flow: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };

  /**
   * @param id The solver's id (default 'foam').
   * @param breakingBubbles Exchange deep-water breaker air and resurfacing foam with BubbleSolver (default false).
   */
  constructor(
    id = 'foam',
    wakeBreaking?: FieldDescriptor,
    private readonly breakingBubbles = false,
  ) {
    this.id = id;
    if (wakeBreaking) {
      if (
        wakeBreaking.quantity !== WAKE_BREAKING_FIELD.quantity ||
        wakeBreaking.kind !== WAKE_BREAKING_FIELD.kind ||
        wakeBreaking.unit !== 'SI'
      )
        throw foamError('state', 'You must connect the wake’s SI breaking crest field to FoamSolver.');
      this.wakeBreaking = Object.freeze({ ...wakeBreaking });
    }
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [
        { field: SEA_FOAM_FIELD, access: 'write' },
        ...(this.wakeBreaking ? [{ field: this.wakeBreaking, access: 'read' as const }] : []),
        ...(this.breakingBubbles
          ? [
              { field: BREAKER_AIR, access: 'write' as const },
              { field: SURFACED_AIR, access: 'read' as const },
            ]
          : []),
        // The air leaving damaged hulls, when a hull solver writes it.
        { field: HULL_BREACHES_FIELD, access: 'read', optional: true },
      ],
      rate: this.level,
      stableRate: () => this.level,
    };
  }

  init(host: SolverHost, params: FoamParams): void {
    const waves = params?.waves;
    const field =
      waves && typeof (waves as WaveSpectrumField).sample === 'function'
        ? (waves as WaveSpectrumField)
        : (waves as { field?: WaveSpectrumField } | undefined)?.field;
    if (!field || typeof field.sample !== 'function')
      throw foamError(
        'unsupported',
        'Foam needs a sea: pass {waves}, a wave spectrum field (WaveSolver.field) or the WaveSolver itself.',
      );
    this.field = field;
    const solverLike = waves as { frictionVelocity?(x: number, z: number): number };
    this.friction =
      typeof solverLike.frictionVelocity === 'function' ? (x, z) => solverLike.frictionVelocity!(x, z) : undefined;
    const cells = params.cells ?? [128, 128];
    const centre = params.centre ?? [0, 0];
    if (cells.length !== 2 || centre.length !== 2 || !(Number.isFinite(centre[0]) && Number.isFinite(centre[1])))
      throw foamError(
        'unsupported',
        'Foam needs two grid dimensions and a finite centre. Pass cells [nx, nz] and centre [x, z].',
      );
    const [nx, nz] = cells,
      h = params.cellSize ?? 2,
      [cx, cz] = centre;
    const originCellSize = params.originCellSize ?? 4096;
    if (!(originCellSize > 0 && Number.isFinite(originCellSize)))
      throw foamError('unsupported', 'Foam origin cell size must be finite and positive. Pass PhysicsWorld.cellSize.');
    if (!(Number.isInteger(nx) && Number.isInteger(nz) && nx >= 1 && nz >= 1 && nx <= WIDTH_LIMIT && nz <= WIDTH_LIMIT))
      throw foamError(
        'unsupported',
        `Foam cells are 1 to 4096 a side, whole numbers (got ${nx} by ${nz}); pass [nx, nz].`,
      );
    if (!(h > 0 && Number.isFinite(h)))
      throw foamError('unsupported', `A foam cell's size is a finite number of metres above 0 (got ${h}); pass one.`);
    const statistics = params.statistics ?? 64;
    if (!(statistics > 0 && Number.isFinite(statistics)))
      throw foamError(
        'unsupported',
        `The breaking statistics' spacing is a finite number of metres above 0 (got ${statistics}); pass one.`,
      );
    this.nx = nx;
    this.nz = nz;
    this.h = h;
    this.originCellSize = originCellSize;
    const width = extent(nx * h, 'Foam grid width'),
      depth = extent(nz * h, 'Foam grid depth');
    this.x0 = extent(cx - width / 2, 'Foam corner x');
    this.z0 = extent(cz - depth / 2, 'Foam corner z');
    extent(cx + width / 2, 'Foam end x');
    extent(cz + depth / 2, 'Foam end z');
    this.sx = Math.max(1, Math.ceil(width / statistics));
    this.sz = Math.max(1, Math.ceil(depth / statistics));
    if (!Number.isSafeInteger(this.sx * this.sz))
      throw foamError(
        'unsupported',
        'The statistics grid is unrepresentable. Use more metres between spectrum samples.',
      );
    this.host = host;
    const [gx, gy, gz] = host.gravity;
    this.g = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (!(this.g > 0 && Number.isFinite(this.g)))
      throw foamError(
        'unsupported',
        'Foam requires finite positive gravity for breaking waves. Set the world gravity.',
      );
    if (params.wind !== undefined && typeof params.wind?.sample !== 'function')
      throw foamError('unsupported', 'Foam wind needs a sampler. Supply a Wind field or omit wind.');
    if (params.current !== undefined && typeof params.current?.sample !== 'function')
      throw foamError('unsupported', 'Foam current needs a sampler. Supply a water FlowField or omit current.');
    if (params.crestSurface !== undefined && typeof params.crestSurface?.elevation !== 'function')
      throw foamError(
        'unsupported',
        'Foam crest alignment needs a surface elevation query. Pass a SeaSurface or omit crestSurface.',
      );
    this.wind = params.wind;
    this.current = params.current;
    this.crestSurface = params.crestSurface;
    const windSea = params.windSeaCoverage;
    const coverageModel = params.coverageModel ?? 'auto';
    this.coverageWaterLevel = windSea?.waterLevel ?? 0;
    if (coverageModel !== 'auto' && coverageModel !== 'spectral')
      throw foamError('unsupported', "Foam coverage model is unknown. Set coverageModel to 'auto' or 'spectral'.");
    if (
      windSea !== undefined &&
      (!windSea ||
        typeof windSea !== 'object' ||
        Array.isArray(windSea) ||
        !this.wind ||
        !Number.isFinite(this.coverageWaterLevel))
    )
      throw foamError('unsupported', 'Supply windSeaCoverage with neutral wind and a finite local water level.');
    this.cell = host.cell;
    relocate(host.cell, field.cell, originCellSize, this.waveOffset);
    const initial = waveSample(
      field.sample(extent(cx + this.waveOffset[0], 'Wave sample x'), extent(cz + this.waveOffset[2], 'Wave sample z')),
    );
    this.frequencies = initial.frequencies.slice();
    this.directions = initial.directions.slice();
    this.spectrum = { ...initial, energy: new Float64Array(initial.energy.length) };
    const fresh = this.spectrum.density < 1010;
    const decay = params.decay ?? (fresh ? FRESH_FOAM_DECAY : SALT_FOAM_DECAY);
    if (!(decay > 0 && Number.isFinite(decay) && Number.isFinite(1 / decay)))
      throw foamError(
        'unsupported',
        `Foam's decay time is a finite number of seconds above 0 (got ${decay}); pass one.`,
      );
    this.decay = decay;
    this.fixedBreakerDecay = params.decay ?? (fresh ? FRESH_FOAM_DECAY : undefined);
    const windDrift = params.windDrift ?? 0.006;
    if (!(windDrift >= 0 && windDrift < 0.1))
      throw foamError(
        'unsupported',
        `The wind drift is a share of U10 from 0 to 0.1 (got ${windDrift}); pass one, or 0.006.`,
      );
    this.windDrift = windDrift;
    if (params.windrows !== false) {
      const { spacing = 30, speed = 0.01, spinUp = 300 } = params.windrows ?? {};
      if (!(spacing > 0 && speed >= 0 && speed < 0.1 && spinUp > 0) || ![spacing, speed, spinUp].every(Number.isFinite))
        throw foamError(
          'unsupported',
          `Windrows have a spacing above 0 m, a speed from 0 to 0.1 of U10 and a spin-up above 0 s (got ${spacing}, ${speed}, ${spinUp}); pass them, or false for none.`,
        );
      this.rows = { spacing, speed, spinUp };
    }
    this.ships = params.ships ?? [];
    if (!Array.isArray(this.ships))
      throw foamError('unsupported', 'Foam ships must be a list. Pass a list of hulls or tracks.');
    for (const ship of this.ships) {
      if (!ship || (!ship.body && typeof ship.track !== 'function'))
        throw foamError('unsupported', 'A ship is {body, length, beam} or {track(t), length, beam}; pass one of them.');
      if (!(ship.length > 0 && ship.beam > 0 && Number.isFinite(ship.length) && Number.isFinite(ship.beam)))
        throw foamError(
          'unsupported',
          `A ship's length and beam are finite metres above 0 (got ${ship.length} and ${ship.beam}); pass both.`,
        );
      if (ship.waterline) shipBowWaterline(0, this.g, ship.waterline);
      if (ship.sternWidth !== undefined && !(ship.sternWidth > 0 && ship.sternWidth <= ship.beam))
        throw foamError('unsupported', 'Supply a positive stern waterline width no larger than the ship beam.');
    }
    const persistence = params.wakePersistence ?? 150;
    if (!(persistence > 0 && Number.isFinite(persistence) && Number.isFinite(1 / persistence)))
      throw foamError(
        'unsupported',
        `Wake foam's persistence is a finite number of seconds above 0 (got ${persistence}); pass one.`,
      );
    this.wakeRate = 1 / persistence;
    this.bubbles = params.bubbles ?? true;
    const capacity = params.capacity ?? 8192;
    if (!(Number.isInteger(capacity) && capacity >= 1 && capacity <= 1 << 22))
      throw foamError(
        'unsupported',
        `A foam solver holds 1 to 4194304 breakers (got ${capacity}); pass a whole number.`,
      );
    this.capacity = capacity;
    const rate = params.rate ?? 0;
    if (!(Number.isInteger(rate) && rate >= 0 && rate <= 7))
      throw foamError('unsupported', `A rate level is a whole number from 0 to 7 (got ${rate}); pass one.`);
    this.level = rate as RateLevel;
    this.random = new RandomStream(0, solverNumber(this.id));
    const count = nx * nz;
    // Per cell: whiteness, then its decay rate times its whiteness (so mixed foam fades at its mean rate).
    this.foam = host.allocate('foam', count * 2 * 8, 'f64', SEA_FOAM_LAYOUT);
    this.breakers = host.allocate('breakers', capacity * BREAKER * 8, 'f64', SEA_FOAM_LAYOUT);
    // The live breaker count, the windrow age and, when coupled, the last accepted local crest tick.
    this.clock = host.allocate('clock', (this.wakeBreaking ? 3 : 2) * 8, 'f64', SEA_FOAM_LAYOUT);
    if (this.wakeBreaking) this.words(this.clock)[2] = -1;
    this.published = host.allocate('published', count * 2 * 4, 'f32', SEA_FOAM_LAYOUT);
    if (this.wind && coverageModel === 'auto') {
      const tiles = this.sx * this.sz;
      this.acceptedCoverage = host.allocate('windSeaCoverage', tiles * 8, 'f64', SEA_FOAM_LAYOUT);
      this.words(this.acceptedCoverage).fill(-1);
    }
    if (this.breakingBubbles) {
      const words = AIR_HEADER + capacity * BREAKER_WORDS;
      this.breakerAir = host.allocate('breakerAir', words * 8, 'f64', AIR_LAYOUT);
      this.words(this.breakerAir).set([0, this.level, -1]);
    }
    try {
      if (this.acceptedCoverage) {
        this.nextCoverage = new Float64Array(this.sx * this.sz);
        this.residualScale = new Float64Array(this.sx * this.sz);
      }
      if (this.breakerAir) {
        this.nextAir = new Float64Array(this.breakerAir.byteLength / 8);
        this.entrainment = Array.from(
          { length: this.sx * this.sz },
          () => new Float64Array(this.frequencies.length * 2),
        );
      }
      this.nextFoam = new Float64Array(count * 2);
      this.nextBreakers = new Float64Array(capacity * BREAKER);
      this.nextClock = new Float64Array(this.wakeBreaking ? 3 : 2);
      this.active = new Float32Array(count);
      this.nextPublished = new Float32Array(count * 2);
      this.xFaces = new Float64Array((nx + 1) * nz);
      this.zFaces = new Float64Array(nx * (nz + 1));
    } catch (cause) {
      throw Object.assign(foamError('failed', 'Foam scratch could not be allocated. Use fewer cells or breakers.'), {
        cause,
      });
    }
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  step(context: StepContext, dt: number): void {
    if (this.stepping)
      throw foamError(
        'state',
        'The foam step is already running. Sample its accepted coverage without advancing again.',
      );
    this.stepping = true;
    try {
      this.advance(context, dt);
    } finally {
      this.stepping = false;
    }
  }

  private advance(context: StepContext, dt: number): void {
    if (this.random.seed !== context.seed) this.random = new RandomStream(context.seed, solverNumber(this.id));
    const cell = context.cell,
      time = context.tick / rateOf(context.level);
    const { nx, nz, h, active, nextFoam: foam, nextBreakers: breakers, nextClock: clock } = this;
    relocate(cell, this.field.cell, this.originCellSize, this.waveOffset);
    if (this.crestSurface) relocate(cell, this.crestSurface.cell, this.originCellSize, this.crestOffset);
    if (this.wind) relocate(cell, this.wind.cell, this.originCellSize, this.windOffset);
    if (this.current) relocate(cell, this.current.cell, this.originCellSize, this.currentOffset);
    foam.set(this.words(this.foam));
    breakers.set(this.words(this.breakers));
    clock.set(this.words(this.clock));
    active.fill(0);
    this.statistics(time);
    if (this.breakerAir) {
      this.nextAir.fill(0);
      this.nextAir.set([0, context.level, context.tick]);
      this.receiveSurfacing(context, foam);
    }
    // The centre wind sets windrow orientation and the surface wind drift.
    let ux = 0,
      uz = 0;
    if (this.wind) {
      [ux, uz] = this.flowAt(this.wind, this.windOffset, this.x0 + (nx * h) / 2, 10, this.z0 + (nz * h) / 2, time);
    }
    const u10 = extent(Math.sqrt(ux * ux + uz * uz), 'Foam wind speed');
    clock[1] = u10 >= 3 ? extent(clock[1]! + dt, 'Windrow age') : 0;
    this.spawn(context.tick, time, dt, breakers, clock);
    this.sweep(dt, foam, active, breakers, clock);
    this.wakes(time, dt, foam);
    if (this.wakeBreaking) this.localBreakers(context, foam, active, clock);
    if (this.bubbles) this.boils(context, foam);
    const work = this.transport(time, dt, foam, ux, uz, u10, clock[1]!);
    this.fade(dt, foam);
    const p = this.nextPublished;
    for (let k = 0; k < nx * nz; k++) {
      const activeWhite = active[k]!,
        white = foam[2 * k]!,
        weight = foam[2 * k + 1]!;
      if (!(white >= 0 && white <= 1 && weight >= 0 && Number.isFinite(weight)))
        throw foamError(
          'failed',
          'Foam transport produced invalid coverage. Reduce the flow speed or use a finer time step.',
        );
      p[2 * k] = white > activeWhite ? white : activeWhite;
      p[2 * k + 1] = activeWhite;
    }
    // Acquire fresh arena views after all field callbacks and native allocations succeeded.
    this.words(this.foam).set(foam);
    this.words(this.breakers).set(breakers);
    this.words(this.clock).set(clock);
    if (this.breakerAir) this.words(this.breakerAir).set(this.nextAir);
    if (this.acceptedCoverage) this.words(this.acceptedCoverage).set(this.nextCoverage);
    (regionWords(this.host.memory, this.published) as Float32Array).set(p);
    this.cell = cell;
    this.acceptedWork = work;
  }

  private flowAt(
    field: FlowField,
    offset: readonly [number, number, number],
    x: number,
    y: number,
    z: number,
    time: number,
  ): [number, number] {
    const { velocity } = this.sampleFlow(field, offset, x, y, z, time);
    return [velocity[0], velocity[2]];
  }

  private sampleFlow(
    field: FlowField,
    offset: readonly [number, number, number],
    x: number,
    y: number,
    z: number,
    time: number,
  ): FlowSample {
    const sample = field.sample(
      extent(x + offset[0], 'Foam flow sample x'),
      extent(y + offset[1], 'Foam flow sample y'),
      extent(z + offset[2], 'Foam flow sample z'),
      time,
      this.flow,
    );
    const velocity = sample?.velocity;
    if (
      velocity?.length !== 3 ||
      !Number.isFinite(velocity[0]) ||
      !Number.isFinite(velocity[1]) ||
      !Number.isFinite(velocity[2])
    )
      throw foamError('unsupported', 'A foam flow sample is invalid. Return three finite velocity components in m/s.');
    return sample;
  }

  /** The breaking statistics at each statistics cell, from the sea's spectrum there now. */
  private statistics(time: number): void {
    const { sx, sz } = this;
    for (let j = 0; j < sz; j++)
      for (let i = 0; i < sx; i++) {
        const x = this.x0 + (i + 0.5) * ((this.nx * this.h) / sx),
          z = this.z0 + (j + 0.5) * ((this.nz * this.h) / sz),
          spectrum = this.spectrumAt(x, z, this.waveOffset, this.spectrum),
          at = i + sx * j;
        const stats = breakingStatistics(spectrum, this.g, this.stats[at], this.entrainment[at]);
        this.stats[at] = stats;
        if (this.acceptedCoverage) this.coverageAtTile(at, x, z, time, spectrum, stats);
      }
  }

  private spectrumAt(
    x: number,
    z: number,
    offset: readonly [number, number, number],
    out?: WaveSpectrumSample,
  ): WaveSpectrumSample {
    const spectrum = waveSample(
      this.field.sample(extent(x + offset[0], 'Wave sample x'), extent(z + offset[2], 'Wave sample z'), out),
    );
    const { frequencies, directions } = this;
    if (
      spectrum.frequencies.length !== frequencies.length ||
      spectrum.directions.length !== directions.length ||
      !spectrum.frequencies.every((frequency, index) => frequency === frequencies[index]) ||
      !spectrum.directions.every((direction, index) => direction === directions[index])
    )
      throw foamError(
        'unsupported',
        'The spectrum bins changed within the foam grid. Use a wave field with one fixed frequency and direction layout.',
      );
    return spectrum;
  }

  private coverageAtTile(
    tile: number,
    x: number,
    z: number,
    time: number,
    spectrum: WaveSpectrumSample,
    stats: BreakingStatistics,
  ): void {
    this.nextCoverage[tile] = stats.coverage;
    this.residualScale[tile] = 1;
    if (!(stats.coverage > 0)) return;
    const {
      velocity: [ux, , uz],
      density,
    } = this.sampleFlow(this.wind!, this.windOffset, x, this.coverageWaterLevel + 10, z, time);
    if (!(density > 0 && Number.isFinite(density)))
      throw foamError('unsupported', 'Supply a wind sample with finite positive air density for wind-sea coverage.');
    const moments = windSeaMoments(spectrum, stats.wavenumbers, ux, uz, this.g);
    if (!moments) return;
    const windSpeed = extent(Math.sqrt(ux * ux + uz * uz), 'Wind-sea wind speed');
    const target = windSeaCoverage(windSpeed, density, moments.significantHeight, moments.peakPeriod, this.g);
    // Calibrate the residual area-time in the unsaturated limit. Preserve the observed active crest rate,
    // along with the air packets it drives. If active crests already exceed the target, leave only those crests.
    const residual = Math.max(0, target - stats.active);
    this.nextCoverage[tile] = stats.active + residual;
    this.residualScale[tile] = residual / (stats.coverage - stats.active);
  }

  /** The statistics cell of (x, z). */
  private tileAt(x: number, z: number): number {
    const wx = (this.nx * this.h) / this.sx,
      wz = (this.nz * this.h) / this.sz,
      i = Math.min(this.sx - 1, Math.max(0, Math.floor((x - this.x0) / wx))),
      j = Math.min(this.sz - 1, Math.max(0, Math.floor((z - this.z0) / wz)));
    return i + this.sx * j;
  }

  private statsAt(x: number, z: number, stats: readonly BreakingStatistics[]): BreakingStatistics {
    return stats[this.tileAt(x, z)]!;
  }

  /**
   * First harmonic of eight elevations along one carrier wavelength. Its phase gives the displacement to the
   * crest of that scale. Sampling is at birth. The event's dispersion speed then carries the roller and deposits
   * the residual strip. A flat or unresolved profile has no preferred phase.
   */
  private crestDisplacement(
    x: number,
    z: number,
    dx: number,
    dz: number,
    lambda: number,
    t: number,
  ): number | undefined {
    const surface = this.crestSurface!;
    x = extent(x + this.crestOffset[0], 'Foam crest sample x');
    z = extent(z + this.crestOffset[2], 'Foam crest sample z');
    const level = extent(surface.elevation(x, z, t), 'Foam crest elevation');
    let inPhase = 0;
    let quadrature = 0;
    let scale = 0;
    for (let i = 1; i < 8; i++) {
      const distance = ((i < 4 ? i : i - 8) * lambda) / 8;
      const sample = extent(surface.elevation(x + dx * distance, z + dz * distance, t) - level, 'Foam crest relief');
      inPhase += sample * CREST_COS[i]!;
      quadrature += sample * CREST_SIN[i]!;
      scale += Math.abs(sample);
    }
    const amplitude = extent(hypot(inPhase, quadrature), 'Foam carrier amplitude');
    if (amplitude <= 16 * Number.EPSILON * extent(scale, 'Foam carrier relief')) return undefined;
    return (atan2(quadrature, inPhase) / TWO_PI) * lambda;
  }

  /** New breakers this step: a Poisson draw per statistics cell and bin, at the rate the spectrum breaks there. */
  private spawn(tick: number, time: number, dt: number, b: Float64Array, clock: Float64Array): void {
    const { frequencies: fs, directions: ds } = this,
      nf = fs.length,
      nd = ds.length,
      wx = (this.nx * this.h) / this.sx,
      wz = (this.nz * this.h) / this.sz;
    let live = clock[0]!,
      draw = 0;
    const uniform = (): [number, number] => this.random.unitF64(tick, draw++, 1);
    for (let s = 0; s < this.sx * this.sz; s++) {
      const stats = this.stats[s]!,
        si = s % this.sx,
        sj = (s - si) / this.sx;
      for (let bin = 0; bin < nf * nd; bin++) {
        if (!(stats.events[bin]! > 0)) continue;
        // Breakers born up to a sweep and a half crest beyond the grid's edges sweep in, as those of the grid sweep out.
        const alignmentReach = this.crestSurface ? 0.5 + ACTIVE_DEPTH / 2 : 0,
          reach = (0.95 + alignmentReach) * (TWO_PI / stats.wavenumbers[(bin - (bin % nd)) / nd]!),
          left = si === 0 ? reach : 0,
          right = si === this.sx - 1 ? reach : 0,
          below = sj === 0 ? reach : 0,
          above = sj === this.sz - 1 ? reach : 0,
          mean = extent(stats.events[bin]! * (wx + left + right) * (wz + below + above) * dt, 'Breaker event rate');
        // Poisson by inversion of its distribution, one uniform number a draw (mean well under 1 per step and bin).
        let [u] = uniform(),
          count = 0,
          p = exp(-mean),
          sum = p;
        if (p === 0)
          throw foamError(
            'failed',
            'The breaker draw is too dense for one tick. Shorten the tick or use smaller statistics cells.',
          );
        while (u > sum) {
          count++;
          p *= mean / count;
          const next = sum + p;
          if (next === sum && count > mean)
            throw foamError(
              'failed',
              'The breaker probability lost resolution. Shorten the tick or use smaller statistics cells.',
            );
          sum = next;
        }
        const i = (bin - (bin % nd)) / nd,
          k = stats.wavenumbers[i]!,
          lambda = TWO_PI / k,
          sigma = TWO_PI * fs[i]!,
          period = 1 / fs[i]!,
          c = sigma / k,
          theta = ds[bin % nd]!,
          activeTime = ACTIVE_PERIODS * period,
          residual = extent(RESIDUAL * period * (this.residualScale[s] ?? 1), 'Breaker residual area-time'),
          persistence = Math.max(this.fixedBreakerDecay ?? whitecapDecayTime(activeTime), residual),
          whiteness = residual / persistence;
        for (let e = 0; e < count; e++) {
          if (live >= this.capacity) break;
          const [r0, r1] = uniform(),
            at = live * BREAKER;
          b[at] = this.x0 + si * wx - left + r0 * (wx + left + right);
          b[at + 1] = this.z0 + sj * wz - below + r1 * (wz + below + above);
          b[at + 2] = cos(theta);
          b[at + 3] = sin(theta);
          b[at + 4] = c;
          b[at + 5] = (CREST_SHARE * lambda) / 2;
          b[at + 6] = (ACTIVE_DEPTH * lambda) / 2;
          if (this.crestSurface) {
            const dx = b[at + 2]!,
              dz = b[at + 3]!;
            const shift = this.crestDisplacement(b[at]!, b[at + 1]!, dx, dz, lambda, time);
            if (shift !== undefined) {
              // Position the roller immediately ahead of the crest.
              const ahead = shift + b[at + 6]!;
              b[at] = extent(b[at]! + dx * ahead, 'Foam breaker birth x');
              b[at + 1] = extent(b[at + 1]! + dz * ahead, 'Foam breaker birth z');
            }
          }
          b[at + 7] = 0;
          b[at + 8] = activeTime;
          b[at + 9] = whiteness;
          b[at + 10] = 1 / persistence;
          if (this.breakerAir) this.recordEntrainment(s, i, b, at);
          live++;
        }
      }
    }
    clock[0] = live;
  }

  /**
   * Moves the live breakers, marks the active whitecaps where their patches are, and leaves residual foam in the strip each
   * has just left behind (and under the whole patch when it ends), so the active stage and the residual one follow each
   * other; retires the finished breakers.
   */
  private sweep(dt: number, foam: Float64Array, active: Float32Array, b: Float64Array, clock: Float64Array): void {
    let live = clock[0]!,
      at = 0;
    while (at < live) {
      const o = at * BREAKER,
        dx = b[o + 2]!,
        dz = b[o + 3]!,
        half = b[o + 5]!,
        depth = b[o + 6]!,
        travel = b[o + 4]! * dt,
        x = extent(b[o]! + dx * travel, 'Breaker position x'),
        z = extent(b[o + 1]! + dz * travel, 'Breaker position z'),
        whiteness = b[o + 9]!,
        rate = b[o + 10]!,
        done = b[o + 7]! + dt >= b[o + 8]!;
      b[o] = x;
      b[o + 1] = z;
      b[o + 7] = b[o + 7]! + dt;
      this.patch(x, z, dx, dz, half, -depth - travel, depth, (k, along) => {
        if (along >= -depth) {
          active[k] = 1;
          if (!done) return;
        }
        deposit(foam, k, whiteness, rate);
      });
      if (done) {
        // Finished: the last live breaker takes its place.
        live--;
        if (at !== live) b.copyWithin(o, live * BREAKER, live * BREAKER + BREAKER);
        continue;
      }
      at++;
    }
    clock[0] = live;
  }

  private recordEntrainment(tile: number, frequency: number, breakers: Float64Array, at: number): void {
    const volume = this.entrainment[tile]![2 * frequency]!;
    const x = breakers[at]!,
      z = breakers[at + 1]!;
    if (!(volume > 0) || this.cellOf(x, z) < 0) return;
    const index = AIR_HEADER + this.nextAir[0]! * BREAKER_WORDS;
    this.nextAir[index] = x;
    this.nextAir[index + 1] = z;
    this.nextAir[index + 2] = breakers[at + 2]!;
    this.nextAir[index + 3] = breakers[at + 3]!;
    this.nextAir[index + 4] = 2 * breakers[at + 5]!;
    this.nextAir[index + 5] = this.entrainment[tile]![2 * frequency + 1]!;
    this.nextAir[index + 6] = volume;
    this.nextAir[0]!++;
  }

  private receiveSurfacing(context: StepContext, foam: Float64Array): void {
    const port = context.inputs.get(SURFACED_AIR.name);
    if (!port) return;
    const rows = airRows(port, this.host.memory, context.level, SURFACED_WORDS);
    if (rows[2] === -1) return;
    if (rows[2] !== context.tick - 1)
      throw airError('Put FoamSolver before BubbleSolver in the staggered sea air exchange.');
    relocate(context.cell, port.cell, this.originCellSize, this.bubbleOffset);
    for (let at = AIR_HEADER; at < rows.length; at += SURFACED_WORDS) {
      const x = extent(rows[at]! - this.bubbleOffset[0], 'Surfacing x'),
        z = extent(rows[at + 1]! - this.bubbleOffset[2], 'Surfacing z'),
        volume = rows[at + 2]!;
      if (!(volume > 0 && Number.isFinite(volume)))
        throw airError('Publish finite positive volumes for surfaced bubble air.');
      const cell = this.cellOf(x, z);
      if (cell >= 0) deposit(foam, cell, Math.min(1, volume / (this.h * this.h * 1e-3)), 1 / this.decay);
    }
  }

  private localBreakers(context: StepContext, foam: Float64Array, active: Float32Array, clock: Float64Array): void {
    const port = context.inputs.get(this.wakeBreaking!.name);
    if (!port) return;
    const { region } = port;
    const words = region.byteLength / Float64Array.BYTES_PER_ELEMENT;
    const capacity = (words - WAKE_BREAKING_HEADER_WORDS) / WAKE_BREAKING_WORDS;
    if (
      region.type !== 'f64' ||
      region.layout !== WAKE_BREAKING_LAYOUT ||
      !Number.isInteger(capacity) ||
      capacity < 0 ||
      context.cell.some((value, i) => value !== port.cell[i])
    )
      throw foamError('state', 'You must connect the layout-1 f64 breaking crest field in the foam grid’s world cell.');
    const crest = regionWords(region.memory ?? this.host.memory, region) as Float64Array;
    const [written, detected, spacing] = crest;
    if (
      !Number.isInteger(written) ||
      written! < 0 ||
      written! > capacity ||
      !Number.isInteger(detected) ||
      detected! < written! ||
      !(spacing! > 0 && Number.isFinite(spacing))
    )
      throw foamError(
        'state',
        'You must connect a breaking crest producer with valid row counts and finite cell spacing.',
      );
    const fraction = Math.min(1, (spacing! / this.h) * (spacing! / this.h));
    const newTick = clock[2] !== port.tick;
    for (let row = 0; row < written!; row++) {
      const at = WAKE_BREAKING_HEADER_WORDS + row * WAKE_BREAKING_WORDS;
      const cell = this.cellOf(extent(crest[at]!, 'Crest x'), extent(crest[at + 1]!, 'Crest z'));
      if (cell < 0) continue;
      active[cell] = Math.min(1, active[cell]! + fraction);
      if (newTick) deposit(foam, cell, fraction, 1 / this.decay);
    }
    clock[2] = port.tick;
  }

  /** Calls `visit(cell, along)` for each cell whose centre is within +-half across (dx, dz) and from `back` to `front` along it, from (x, z). */
  private patch(
    x: number,
    z: number,
    dx: number,
    dz: number,
    half: number,
    back: number,
    front: number,
    visit: (cell: number, along: number) => void,
  ): void {
    const { nx, nz, h } = this,
      reach = extent(Math.max(-back, front), 'Breaker sweep reach'),
      reachX = Math.abs(dz) * half + Math.abs(dx) * reach,
      reachZ = Math.abs(dx) * half + Math.abs(dz) * reach,
      i0 = Math.max(0, Math.floor((extent(x - reachX, 'Breaker bounds') - this.x0) / h)),
      i1 = Math.min(nx - 1, Math.floor((x + reachX - this.x0) / h)),
      j0 = Math.max(0, Math.floor((z - reachZ - this.z0) / h)),
      j1 = Math.min(nz - 1, Math.floor((z + reachZ - this.z0) / h));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const px = this.x0 + (i + 0.5) * h - x,
          pz = this.z0 + (j + 0.5) * h - z,
          along = px * dx + pz * dz,
          across = -px * dz + pz * dx;
        if (across < -half || across > half || along < back || along > front) continue;
        visit(i + nx * j, along);
      }
  }

  /**
   * The boils of the air escaping damaged hulls this step: each breach letting air out under the surface, its plume's
   * surface current whitening the water as a propeller race's does (`WASH_SPEED`), out to where it is a twentieth of it.
   */
  private boils(context: StepContext, foam: Float64Array): void {
    const port = context.inputs.get(HULL_BREACHES_FIELD.name);
    if (!port) return;
    const c = port.cell;
    if (c[0] !== context.cell[0] || c[1] !== context.cell[1] || c[2] !== context.cell[2])
      throw foamError(
        'state',
        `The hull breaches come from origin cell [${c.join(', ')}] and the foam steps in [${context.cell.join(', ')}]; step the hull solver and the foam in one cell.`,
      );
    const memory = port.region.memory ?? this.host.memory,
      rec = new Float64Array(memory.buffer, port.region.byteOffset, port.region.byteLength / 8),
      count = Math.min(rec[0]!, Math.floor((rec.length - 1) / HULL_BREACH_WORDS));
    for (let k = 0; k < count; k++) {
      const r = 1 + k * HULL_BREACH_WORDS,
        gas = rec[r + 11]!,
        depth = rec[r + 14]!,
        area = rec[r + 8]!;
      if (!(gas > 0 && depth > 0 && area > 0)) continue;
      const plume = bubblePlume(depth, gas, { source: Math.sqrt(area / Math.PI), g: this.g }),
        whiteAt = (d: number) => Math.min(1, surfaceCurrent(plume, d).speed / WASH_SPEED);
      if (!(whiteAt(0) > 0.05)) continue;
      // Out to where the current is a twentieth of the wash's speed (it falls as 1 / r far out), by bisection.
      let lo = 2 * plume.radius,
        hi = lo;
      while (whiteAt(hi) > 0.05 && hi < 1e4) hi *= 2;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (whiteAt(mid) > 0.05) lo = mid;
        else hi = mid;
      }
      this.disk(foam, rec[r + 2]!, rec[r + 4]!, lo, whiteAt, this.wakeRate);
    }
  }

  /** Paints a round patch of foam about (x, z) out to `radius`, its whiteness `shape(r)` at r from the centre. */
  private disk(
    foam: Float64Array,
    x: number,
    z: number,
    radius: number,
    shape: (r: number) => number,
    rate: number,
  ): void {
    const { nx, nz, h } = this,
      i0 = Math.max(0, Math.floor((x - radius - this.x0) / h)),
      i1 = Math.min(nx - 1, Math.floor((x + radius - this.x0) / h)),
      j0 = Math.max(0, Math.floor((z - radius - this.z0) / h)),
      j1 = Math.min(nz - 1, Math.floor((z + radius - this.z0) / h));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const px = this.x0 + (i + 0.5) * h - x,
          pz = this.z0 + (j + 0.5) * h - z,
          d = Math.sqrt(px * px + pz * pz);
        if (d > radius) continue;
        const white = shape(d),
          k = i + nx * j;
        if (white > foam[2 * k]!) {
          foam[2 * k] = white;
          foam[2 * k + 1] = white * rate;
        }
      }
  }

  /** The ships' wake foam this step. */
  private wakes(time: number, _dt: number, foam: Float64Array): void {
    for (const ship of this.ships) {
      // The races' boil: white where a race breaks the surface, as fast as its water moves there, spreading and fading as
      // the established jet does (2.6 D / X): its whiteness falls as start / (start + s) along it.
      const wash = ship.wash?.(time) ?? [];
      if (!Array.isArray(wash))
        throw foamError('unsupported', 'Ship wash needs patch rows. Return a list of wash patches.');
      for (const patch of wash) {
        if (
          !patch ||
          patch.position?.length !== 2 ||
          patch.direction?.length !== 2 ||
          !patch.position.every(Number.isFinite) ||
          !patch.direction.every(Number.isFinite) ||
          !(Number.isFinite(patch.speed) && Number.isFinite(patch.radius) && Number.isFinite(patch.reach))
        )
          throw foamError(
            'unsupported',
            'A wash patch is invalid. Return finite position, direction, speed, radius and reach.',
          );
        const white = Math.min(1, patch.speed / WASH_SPEED),
          { radius, reach } = patch;
        if (!(white > 0 && radius > 0 && reach > 0)) continue;
        this.paint(
          foam,
          patch.position[0],
          patch.position[1],
          patch.direction[0],
          patch.direction[1],
          reach,
          // The established jet's e-folding half width X / sqrt(22.2) = 0.212 X from where it surfaces, 4.71 radii out.
          (x) => [radius + 0.212 * x, (white * 4.71 * radius) / (4.71 * radius + x)],
          this.wakeRate,
        );
      }
      let px: number, pz: number, vx: number, vz: number;
      if (ship.body) {
        if (!ship.body.valid) continue;
        const p = ship.body.position,
          v = ship.body.linearVelocity;
        px = p[0];
        pz = p[2];
        vx = v[0];
        vz = v[2];
      } else {
        const t = ship.track!(time);
        if (!t || t.position?.length !== 2 || t.velocity?.length !== 2)
          throw foamError('unsupported', 'A foam ship track needs position and velocity [x, z]. Return both pairs.');
        [px, pz] = t.position;
        [vx, vz] = t.velocity;
      }
      if (!(Number.isFinite(px) && Number.isFinite(pz) && Number.isFinite(vx) && Number.isFinite(vz)))
        throw foamError(
          'unsupported',
          'A foam ship track has non-finite components. Return finite positions and velocities.',
        );
      const speed = extent(Math.sqrt(vx * vx + vz * vz), 'Ship speed');
      if (!(speed > 0.2)) continue;
      const fx = vx / speed,
        fz = vz / speed,
        { length, beam, sternWidth = beam, waterline } = ship,
        rate = this.wakeRate;
      const [ux, uz] =
        this.current && waterline ? this.flowAt(this.current, this.currentOffset, px, 0, pz, time) : [0, 0];
      const wave = waterline
        ? shipBowWaterline(Math.max(0, (vx - ux) * fx + (vz - uz) * fz), this.g, waterline)
        : undefined;
      const froude = speed / Math.sqrt(this.g * length);
      // The legacy option is a length-based visual ramp. The waterline tier instead projects the
      // measured design draft and entrance angle into an aft-shifted source, with crest height
      // normalized by draft for its visual opacity.
      const bow =
        wave && waterline
          ? Math.min(1, wave.height / waterline.draft)
          : Math.min(1, Math.max(0, (froude - 0.15) / 0.25));
      // Stern white water and the turbulent wake: from the stern aft one ship length, width beam (1 + x / L)^(1/5), whiteness
      // falling as the wake's turbulence does, (x / L + 0.07)^(-4/5) relative to the stern (Reed and Milgram 2002, eq. 26).
      const sternX = px - (fx * length) / 2,
        sternZ = pz - (fz * length) / 2;
      if (wave?.regime !== 'still')
        this.paint(
          foam,
          sternX,
          sternZ,
          -fx,
          -fz,
          length,
          (x) => {
            const white =
                x < 2 * sternWidth
                  ? 1
                  : Math.min(1, pow((x / length + 0.07) / ((2 * sternWidth) / length + 0.07), -0.8)),
              half = (sternWidth / 2) * pow(1 + x / length, 0.2);
            return [half, white];
          },
          rate,
          waterline !== undefined,
        );
      // Bow arms at Kelvin's half-angle each side, half a ship length long, a quarter beam wide.
      if (bow > 0) {
        const crest = length / 2 - (wave?.crestDistance ?? 0),
          bowX = px + fx * crest,
          bowZ = pz + fz * crest;
        for (const side of [-1, 1]) {
          const ax = fx * cos(KELVIN) - side * fz * sin(KELVIN),
            az = fz * cos(KELVIN) + side * fx * sin(KELVIN);
          this.paint(foam, bowX, bowZ, -ax, -az, length / 2, () => [beam / 8, 0.6 * bow], rate);
        }
      }
    }
  }

  /** Whitens the strip from (x, z) along (dx, dz) for `reach` m; `shape(s)` gives its half width and whiteness at s. */
  private paint(
    foam: Float64Array,
    x: number,
    z: number,
    dx: number,
    dz: number,
    reach: number,
    shape: (s: number) => [number, number],
    rate: number,
    diffuse = false,
  ): void {
    // Use a Gaussian transverse source for a known waterline. Match its variance to a uniform strip
    // of the same width: sigma² = half² / 3. Subtract the 4-sigma tail for a continuous finite edge.
    const width = diffuse ? 4 / Math.sqrt(3) : 1,
      tail = diffuse ? exp(-8) : 0,
      { nx, nz, h } = this,
      [widest] = shape(reach),
      r = extent(reach + width * widest, 'Wake foam extent'),
      i0 = Math.max(0, Math.floor((x - r - this.x0) / h)),
      i1 = Math.min(nx - 1, Math.floor((x + r - this.x0) / h)),
      j0 = Math.max(0, Math.floor((z - r - this.z0) / h)),
      j1 = Math.min(nz - 1, Math.floor((z + r - this.z0) / h));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const px = this.x0 + (i + 0.5) * h - x,
          pz = this.z0 + (j + 0.5) * h - z,
          s = px * dx + pz * dz,
          across = Math.abs(-px * dz + pz * dx);
        if (s < 0 || s > reach) continue;
        const [half, white] = shape(s);
        if (across > width * half) continue;
        const offset = across / half,
          coverage = diffuse ? white * ((exp(-1.5 * offset * offset) - tail) / (1 - tail)) : white,
          k = i + nx * j;
        if (coverage > foam[2 * k]!) {
          foam[2 * k] = coverage;
          foam[2 * k + 1] = coverage * rate;
        }
      }
  }

  /** The surface velocity of the foam at (x, z): current, Stokes drift, wind drift and the windrows' convergence. */
  private velocity(
    x: number,
    z: number,
    time: number,
    ux: number,
    uz: number,
    u10: number,
    age: number,
  ): [number, number] {
    let vx = 0,
      vz = 0;
    if (this.current) {
      [vx, vz] = this.flowAt(this.current, this.currentOffset, x, 0, z, time);
    }
    const stokes = this.statsAt(x, z, this.stats).stokes;
    vx += stokes[0] + this.windDrift * ux;
    vz += stokes[1] + this.windDrift * uz;
    if (this.rows && u10 >= 3) {
      // Cells of Langmuir circulation along the wind: at the surface the flow converges onto lines `spacing` apart, the
      // cross-wind speed -A sin(2 pi n / L), n across the wind.
      const ex = ux / u10,
        ez = uz / u10,
        n = -x * ez + z * ex,
        grow = 1 - exp(-age / this.rows.spinUp),
        amplitude = this.rows.speed * u10 * grow,
        across = -amplitude * sin((TWO_PI * n) / this.rows.spacing);
      vx += -ez * across;
      vz += ex * across;
    }
    return [extent(vx, 'Foam face velocity x'), extent(vz, 'Foam face velocity z')];
  }

  /** Carries the foam over `dt` in flux form, along x then z, with the MC-limited upwind face values; substeps keep the Courant number at 1/2. */
  private transport(
    time: number,
    dt: number,
    foam: Float64Array,
    ux: number,
    uz: number,
    u10: number,
    age: number,
  ): FoamTransportWorkCounts | undefined {
    const { nx, nz, h, xFaces: fx, zFaces: fz } = this;
    const n = nx * nz;
    let fastest = 0;
    for (let j = 0; j < nz; j++)
      for (let i = 0; i <= nx; i++) {
        const [vx] = this.velocity(this.x0 + i * h, this.z0 + (j + 0.5) * h, time, ux, uz, u10, age);
        fx[i + (nx + 1) * j] = vx;
        if (Math.abs(vx) > fastest) fastest = Math.abs(vx);
      }
    for (let j = 0; j <= nz; j++)
      for (let i = 0; i < nx; i++) {
        const [, vz] = this.velocity(this.x0 + (i + 0.5) * h, this.z0 + j * h, time, ux, uz, u10, age);
        fz[i + nx * j] = vz;
        if (Math.abs(vz) > fastest) fastest = Math.abs(vz);
      }
    if (!(fastest > 0)) return;
    const steps = Math.max(1, Math.ceil((2 * fastest * dt) / h));
    if (!Number.isSafeInteger(steps))
      throw foamError(
        'failed',
        'Foam CFL substeps exceed representable range. Use a slower flow, a larger cell or a finer time step.',
      );
    if (this.native) {
      this.native.transport(foam, fx, fz, nx, nz, h, dt, steps);
      return this.native.workCounts();
    }
    const sub = dt / steps,
      w = new Float64Array(n),
      q = new Float64Array(n);
    for (let s = 0; s < steps; s++) {
      for (let k = 0; k < n; k++) {
        w[k] = foam[2 * k]!;
        q[k] = foam[2 * k + 1]!;
      }
      this.advect(w, q, fx, true, sub);
      this.advect(w, q, fz, false, sub);
      for (let k = 0; k < n; k++) {
        const white = w[k]! > 0 ? w[k]! : 0;
        // Coverage is held at 1: foam piled beyond it thickens what is there.
        const scale = white > 1 ? 1 / white : 1;
        foam[2 * k] = white * scale;
        foam[2 * k + 1] = (q[k]! > 0 ? q[k]! : 0) * scale;
      }
    }
    return undefined;
  }

  /** One direction of the flux-form transport of the whiteness `w` and its rate-weighted share `q` (they move together). */
  private advect(w: Float64Array, q: Float64Array, faces: Float64Array, alongX: boolean, dt: number): void {
    const { nx, nz, h } = this,
      along = alongX ? nx : nz,
      across = alongX ? nz : nx,
      wOld = w.slice(),
      qOld = q.slice(),
      at = (p: number, line: number): number => (alongX ? p + nx * line : line + nx * p),
      face = (p: number, line: number): number => (alongX ? faces[p + (nx + 1) * line]! : faces[line + nx * p]!),
      value = (field: Float64Array, p: number, line: number): number => (p < 0 || p >= along ? 0 : field[at(p, line)]!),
      mc = (a: number, b: number): number => {
        if (a * b <= 0) return 0;
        const m = Math.min(Math.abs(a + b) / 2, 2 * Math.abs(a), 2 * Math.abs(b));
        return a > 0 ? m : -m;
      };
    for (let line = 0; line < across; line++) {
      // The flux through face p (between cells p - 1 and p), the upwind cell's value extrapolated by its limited slope.
      let previousW = 0,
        previousQ = 0;
      for (let p = 0; p <= along; p++) {
        const u = face(p, line),
          c = (u * dt) / h,
          up = u >= 0 ? p - 1 : p,
          sign = u >= 0 ? 1 : -1,
          faceOf = (field: Float64Array): number => {
            const v = value(field, up, line),
              slope = mc(v - value(field, up - 1, line), value(field, up + 1, line) - v);
            return v + 0.5 * sign * (1 - Math.abs(c)) * slope;
          },
          fluxW = up < 0 || up >= along ? 0 : u * faceOf(wOld),
          fluxQ = up < 0 || up >= along ? 0 : u * faceOf(qOld);
        if (p > 0) {
          const k = at(p - 1, line);
          w[k] = wOld[k]! + (dt / h) * (previousW - fluxW);
          q[k] = qOld[k]! + (dt / h) * (previousQ - fluxQ);
        }
        previousW = fluxW;
        previousQ = fluxQ;
      }
    }
  }

  /** Fades the residual foam: each cell at its mean decay rate, the rate kept with the foam. */
  private fade(dt: number, foam: Float64Array): void {
    for (let k = 0; k < this.nx * this.nz; k++) {
      const w = foam[2 * k]!;
      if (!(w > 0)) continue;
      const rate = extent(foam[2 * k + 1]! / w, 'Foam decay rate'),
        f = exp(-rate * dt);
      foam[2 * k] = w * f;
      foam[2 * k + 1] = foam[2 * k + 1]! * f;
    }
  }

  importPorts(_tick: number): void {}

  exportPorts(tick: number): readonly Port[] {
    const ports = [{ field: SEA_FOAM_FIELD.name, region: this.published, tick, cell: this.cell }];
    if (this.breakerAir) ports.push({ field: BREAKER_AIR.name, region: this.breakerAir, tick, cell: this.cell });
    return ports;
  }

  stateRegions(): readonly Region[] {
    const regions = [this.foam, this.breakers, this.clock];
    if (this.breakerAir) regions.push(this.breakerAir);
    if (this.acceptedCoverage) regions.push(this.acceptedCoverage);
    return regions;
  }

  extraState(): readonly Region[] {
    return [];
  }

  private cellOf(x: number, z: number): number {
    const i = Math.floor((x - this.x0) / this.h),
      j = Math.floor((z - this.z0) / this.h);
    return i >= 0 && j >= 0 && i < this.nx && j < this.nz ? i + this.nx * j : -1;
  }

  /**
   * Lays foam over the box from `min` to `max` [x, z] m: a splash, an impact, a breaking wave of another solver's. Its
   * `whiteness` (0 to 1, default 1) joins what is there as independent overlap, and fades with e-folding `persistence` s
   * (default the solver's residual decay). It shows from the next step.
   * @throws MargoError for a box that is not min below max, or a whiteness or persistence out of range.
   */
  addFoam(
    min: readonly [number, number],
    max: readonly [number, number],
    whiteness = 1,
    persistence = this.decay,
  ): void {
    if (!this.host || this.stepping)
      throw foamError('state', 'Add FoamSolver to a world and wait until its step finishes before depositing foam.');
    if (
      !(
        min?.length === 2 &&
        max?.length === 2 &&
        min[0] < max[0] &&
        min[1] < max[1] &&
        Number.isFinite(min[0]) &&
        Number.isFinite(min[1]) &&
        Number.isFinite(max[0]) &&
        Number.isFinite(max[1])
      )
    )
      throw foamError(
        'unsupported',
        'Foam goes in a box [x, z] from min to max, min below max on both axes; pass two corners.',
      );
    if (!(whiteness >= 0 && whiteness <= 1))
      throw foamError('unsupported', `Foam's whiteness is 0 to 1 (got ${whiteness}); pass one.`);
    if (!(persistence > 0 && Number.isFinite(persistence) && Number.isFinite(1 / persistence)))
      throw foamError(
        'unsupported',
        `Foam's persistence is a finite number of seconds above 0 (got ${persistence}); pass one.`,
      );
    const foam = this.words(this.foam),
      { nx, nz, h } = this,
      i0 = Math.max(0, Math.ceil((min[0] - this.x0) / h - 0.5)),
      i1 = Math.min(nx - 1, Math.floor((max[0] - this.x0) / h - 0.5)),
      j0 = Math.max(0, Math.ceil((min[1] - this.z0) / h - 0.5)),
      j1 = Math.min(nz - 1, Math.floor((max[1] - this.z0) / h - 0.5));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) deposit(foam, i + nx * j, whiteness, 1 / persistence);
  }

  private coverageWords(): Float32Array {
    const accepted = this.host.publishedPort?.(SEA_FOAM_FIELD.name);
    return regionWords(this.host.memory, accepted?.region ?? this.published) as Float32Array;
  }

  /** The accepted foam coverage at (x, z), 0 to 1 (active whitecaps included); 0 off the grid. */
  coverage(x: number, z: number): number {
    const k = this.cellOf(x, z);
    return k < 0 ? 0 : this.coverageWords()[2 * k]!;
  }

  /** The active whitecap coverage at (x, z), 0 to 1 in a cell a breaker crosses now. */
  activeCoverage(x: number, z: number): number {
    const k = this.cellOf(x, z);
    return k < 0 ? 0 : this.coverageWords()[2 * k + 1]!;
  }

  /** The mean foam coverage over the grid, 0 to 1. */
  meanCoverage(): number {
    const p = this.coverageWords();
    let sum = 0;
    for (let k = 0; k < this.nx * this.nz; k++) sum += p[2 * k]!;
    return sum / (this.nx * this.nz);
  }

  /**
   * The selected closure's estimated mean coverage at (x, z), 0 to 1.
   * The spectral default reads the current wave field. The optional wind-sea estimate
   * includes wind sampled at step time and reads its last accepted value.
   */
  expectedCoverage(x: number, z: number): number {
    if (!this.host) throw foamError('state', 'Add FoamSolver to a PhysicsWorld before reading estimated coverage.');
    const tile = this.tileAt(extent(x, 'Foam query x'), extent(z, 'Foam query z'));
    if (this.acceptedCoverage) {
      const estimate = this.words(this.acceptedCoverage)[tile]!;
      if (estimate < 0)
        throw foamError('state', 'Advance the world before reading the accepted wind-sea coverage estimate.');
      return estimate;
    }
    // Query the live wave field after a seek instead of a cache from the last executed foam step.
    // The two default snapshots can keep their original region layout.
    const i = tile % this.sx,
      j = (tile - i) / this.sx;
    const offset: [number, number, number] = [0, 0, 0];
    relocate(this.host.cell, this.field.cell, this.originCellSize, offset);
    return breakingStatistics(
      this.spectrumAt(
        this.x0 + (i + 0.5) * ((this.nx * this.h) / this.sx),
        this.z0 + (j + 0.5) * ((this.nz * this.h) / this.sz),
        offset,
      ),
      this.g,
    ).coverage;
  }

  /** The breakers alive now. */
  get breakerCount(): number {
    return this.words(this.clock)[0]!;
  }

  /**
   * Spray into the air at (x, z): droplets per m^2 per s per micrometre of r80 at `r80` micrometres, the film and jet drops
   * of the foam there (Gong 2003 by the whitecap method).
   */
  spray(x: number, z: number, r80: number): number {
    return sprayFlux(this.coverage(x, z), r80);
  }

  /**
   * Large spray at (x, z), droplets per m^2 per s per micrometre of radius at 80% RH.
   * Reads the local wind at 10 m at time t. Returns undefined outside Andreas's domain.
   */
  spume(x: number, z: number, r80: number, time: number): number | undefined {
    if (!this.host) throw foamError('state', 'Add FoamSolver to a PhysicsWorld before querying spume.');
    if (!this.wind) return spumeFlux(0, r80);
    const offset: [number, number, number] = [0, 0, 0];
    relocate(this.host.cell, this.wind.cell, this.originCellSize, offset);
    const [ux, uz] = this.flowAt(this.wind, offset, x, 10, z, time);
    return spumeFlux(extent(Math.sqrt(ux * ux + uz * uz), 'Spume wind speed'), r80);
  }

  /** Bag-breakup spume events per m^2 per s at (x, z) (Troitskaya et al. 2017), from the waves' friction velocity. */
  bagBreakups(x: number, z: number): number {
    if (!this.friction) return 0;
    const offset: [number, number, number] = [0, 0, 0];
    relocate(this.host.cell, this.field.cell, this.originCellSize, offset);
    return bagBreakups(this.friction(x + offset[0], z + offset[2]));
  }
}

/**
 * Lays foam of whiteness `white` fading at `rate` on cell k, over what is there as independent overlap, 1 - (1 - w)(1 - white),
 * the added share carrying its own rate.
 */
function deposit(foam: Float64Array, k: number, white: number, rate: number): void {
  const w = foam[2 * k]!,
    added = white * (1 - w);
  if (!(added > 0)) return;
  foam[2 * k] = w + added;
  foam[2 * k + 1] = foam[2 * k + 1]! + added * rate;
}
