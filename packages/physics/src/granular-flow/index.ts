import { MargoError } from '@margoengine/math/errors';
import { cos, sin } from '@margoengine/math/pinned';
import { BED_CHANGE_FIELD, BED_FIELD, BED_LAYOUT, BedChange, bedVertexCount, type BedShape } from '../earth/bed.js';
import { WAKE_SOURCE_LAYOUT, WAKE_SOURCE_WORDS } from '../sea/wake.js';
import { SEISMIC_LAYOUT, SEISMIC_SURFACE_WORDS } from '../seismic/ports.js';
import { regionWords } from '../world/memory.js';
import type { FieldDescriptor, FieldUse, Port, Region, Solver, SolverHost, StepContext } from '../world/solver.js';
import {
  bindGranularFlowKernel,
  loadGranularFlowBuilds,
  type GranularFlowBuilds,
  type GranularFlowKernel,
} from './kernel.js';

/** Layout of the granular flow port. */
export const GRANULAR_FLOW_LAYOUT = 1;
/** Each row contains vertical depth, X and Z discharge, and bed elevation, in SI units. */
export const GRANULAR_FLOW_WORDS = 4;

/**
 * Options for loading the granular flow solver: its field namespace (default 'granularFlow'), live terrain,
 * deposition to terrain and marine displacement (all default false), an optional seismic ground field and an
 * `AbortSignal`.
 */
export interface GranularFlowLoadOptions {
  /** Field namespace. Default 'granularFlow'. */
  readonly id?: string;
  /** Use a registered TerrainBed instead of the fixed bed option. Default false. */
  readonly liveTerrain?: boolean;
  /** Read the live bed and transfer arrested material into it. Default false. */
  readonly depositToTerrain?: boolean;
  /** Publish signed submerged-volume changes for SeaSource consumers. Default false. */
  readonly marineDisplacement?: boolean;
  /** The layout-1 groundField of a registered SeismicGround, extended across Z. Optional. */
  readonly groundField?: FieldDescriptor;
  /**
   * Material pouring in: each a layout-1 f64 field of bulk volume flow in m^3/s (a `DamBreach`'s `mudField`, a chute, a
   * debris source), the word it reads (default 0), the point [x, z] m on the grid where it enters and the velocity [u, v]
   * m/s it enters with (default still). Default none.
   */
  readonly inflows?: readonly GranularInflow[];
  /**
   * A dilute current above the flow that takes material up from it (an EARTH-03 `GravityCurrentSolver`'s
   * `suspensionField`): a layout-1 f64 field of the bulk depth a second each cell gives up, m/s. The flow publishes what
   * it gave as `suspendedField`. Default none.
   */
  readonly suspension?: FieldDescriptor;
  /**
   * Take momentum from obstacles in the flow (walls, a house): other solvers accumulate into `obstacleField`, two f64 words a
   * cell (the X and Z momentum, kg m/s, they hand the flow this step, the reaction to the push the flow gave them), and the
   * flow takes it at its next step as discharge, Δq = Δp / (ρ A), so the momentum the obstacle gained the flow lost. Default
   * false.
   */
  readonly obstacles?: boolean;
  /** Cancel loading of the optional native kernels. */
  readonly signal?: AbortSignal;
}

/** A source of material into the granular flow ({@link GranularFlowLoadOptions.inflows}). */
export interface GranularInflow {
  /** A layout-1 f64 field of bulk volume flow, m^3/s. */
  readonly field: FieldDescriptor;
  /** The word of the field to read. Default 0. */
  readonly word?: number;
  /** Where it enters, [x, z] metres in the grid's frame. */
  readonly position: readonly [number, number];
  /** The velocity it enters with, [u, v] m/s. Default [0, 0]. */
  readonly velocity?: readonly [number, number];
}

/** Scalar or one value per cell in row-major order (X varies fastest). */
type GridValues = number | ArrayLike<number>;

/** Pouliquen–Forterre start/stop fit. Angles are in degrees and thickness is in metres. */
export interface GranularRoughness {
  /** Limiting thick-layer stopping angle. */
  readonly thickStopAngle: number;
  /** Limiting thin-layer stopping angle. */
  readonly thinStopAngle: number;
  /** Limiting thick-layer starting angle. */
  readonly thickStartAngle: number;
  /** Stopping-curve transition length, metres. */
  readonly thickness: number;
  /** Froude slope of the steady uniform laboratory fit. */
  readonly beta: number;
  /** Stopping-curve form. Default 'rational' (2002). Use 'exponential' for the 1999 fits. */
  readonly curve?: 'rational' | 'exponential';
  /** Interpolation exponent below beta. Default 0.001. */
  readonly slowExponent?: number;
}

/**
 * How flowing granular material consolidates: the consolidated density in kg/m³ (default the moving density) and
 * the along-bed speed in m/s below which it consolidates (default 0).
 */
export interface GranularDeposition {
  /** Consolidated density in kilograms per cubic metre. Default the moving density. */
  readonly density?: number;
  /** Upper along-bed speed in metres per second for consolidation. Default 0. */
  readonly stopSpeed?: number;
}

/**
 * Accounting of material placed in the terrain bed: the mass in kg, the horizontal momentum absorbed in kg·m/s
 * and the horizontal kinetic energy dissipated in joules.
 */
export interface GranularDepositBudget {
  /** Total mass placed in TerrainBed, kilograms. */
  readonly mass: number;
  /** Horizontal momentum absorbed by the fixed bed, kilogram metres per second. */
  readonly impulse: readonly [number, number];
  /** Horizontal kinetic energy dissipated in consolidation, joules. */
  readonly horizontalKineticEnergy: number;
}

/**
 * What a granular flow is made from: the grid, fixed bed elevations, initial depth and velocity in m and m/s,
 * basal friction (default 0.35 without roughness), optional roughness and pore support, and deposition.
 */
export interface GranularFlowOptions {
  /** Rectangular grid. When coupled, use the shape and world cell of TerrainBed. */
  readonly grid: BedShape;
  /** Fixed bed elevations in metres. Default 0. The live bed replaces this on the first world step. */
  readonly bed?: GridValues;
  /** Initial vertical layer depth in metres. Default 0. */
  readonly depth?: GridValues;
  /** Initial horizontal X and Z speeds in metres per second. Default [0, 0]. */
  readonly velocity?: readonly [GridValues, GridValues];
  /** Dry basal Coulomb coefficient. Default 0.35 without roughness. */
  readonly friction?: number;
  /** Depth and speed dependent basal stress, or the measured 0.5 mm glass-bead fit. Optional. */
  readonly roughness?: 'glass-beads' | GranularRoughness;
  /** Fraction of basal normal stress supported by prescribed pore pressure. Default 0 (dry). */
  readonly poreSupport?: number;
  /** Voellmy turbulent coefficient in metres per second squared. Default 2000 without roughness and Infinity with roughness. */
  readonly turbulence?: number;
  /** Constant bulk density in kilograms per cubic metre. Default 1600. */
  readonly density?: number;
  /** Arrested-layer transfer parameters when depositToTerrain is enabled. */
  readonly deposition?: GranularDeposition;
  /** Reference water surface in metres from the world cell, default 0. Requires marineDisplacement. */
  readonly seaLevel?: number;
  /**
   * Entrainment of the bed it runs over (McDougall and Hungr 2005): `growth` E per metre of travel (the flow's volume grows
   * as exp(E s) over the distance s it travels; back-analysed debris flows and avalanches run from about 0.001 to 0.02 per
   * metre) and the erodible `depth` of bed in metres, a value or one per cell. The bed taken up starts at rest, so the flow
   * slows as it bulks; the bed lowers by what it gave, and with depositToTerrain the terrain does too. Default none.
   */
  readonly entrainment?: { readonly growth: number; readonly depth: GridValues };
}

/**
 * Volume accounting of granular material below the sea surface: current submerged occupancy and the signed
 * volume change since the first terrain sample, in m³.
 */
export interface GranularMarineBudget {
  /** Current submerged occupancy of loose and consolidated material, cubic metres. */
  readonly occupiedVolume: number;
  /** Signed volume change since the first terrain sample, cubic metres. */
  readonly displacedVolume: number;
}

/** One cell of the granular flow: depth, X and Z discharge, bed elevation and surface elevation. */
export interface GranularFlowSample {
  readonly depth: number;
  readonly discharge: readonly [number, number];
  readonly bedElevation: number;
  readonly surfaceElevation: number;
}

interface DepositState {
  readonly change: BedChange;
  readonly areas: Region;
  readonly deltas: Region;
  readonly params: Region;
  readonly trialBudget: Region;
}

interface MarineState {
  readonly history: Region;
  readonly next: Region;
  readonly source: Region;
  readonly sourceTrial: Region;
  readonly grid: Region;
  readonly budget: Region;
  readonly trialBudget: Region;
}

interface State {
  readonly host: SolverHost;
  readonly kernel: GranularFlowKernel;
  readonly grid: BedShape;
  readonly count: number;
  readonly dx: number;
  readonly dz: number;
  readonly gravity: number;
  readonly friction: number;
  readonly turbulence: number;
  readonly roughness?: Region;
  readonly grainLoad: number;
  readonly density: number;
  readonly state: Region;
  readonly working: Region;
  readonly trial: Region;
  readonly ledger: Region;
  readonly deposit?: DepositState;
  readonly marine?: MarineState;
  readonly shaking?: Region;
  /** Bulk volume and mass that came in through the inflows, m^3 and kg. */
  readonly inflowLedger?: Region;
  /** Obstacles: the momentum handed in this step, two words a cell, and the total taken so far, kg m/s. */
  readonly obstacle?: { readonly pending: Region; readonly taken: Region };
  /** Per cell: the erodible depth left, the depth entrained so far and in the last step, m. */
  readonly erosion?: Region;
  readonly erosionTrial?: Region;
  readonly suspension?: Region;
  readonly suspensionTrial?: Region;
  readonly growth: number;
  readonly inflowCells: readonly number[];
  readonly regions: readonly Region[];
}

function granularError(message: string): MargoError {
  return new MargoError('state', message + ' See https://margoengine.com/errors#granular-flow');
}

function finitePair(value: readonly [number, number] | undefined): boolean {
  return value?.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

function finite(value: number, label: string, lower = -Infinity): number {
  if (!Number.isFinite(value) || value < lower)
    throw granularError(`Invalid granular ${label}. Use finite values in the documented SI range.`);
  return value;
}

const GLASS_BEADS: GranularRoughness = {
  thickStopAngle: 21,
  thinStopAngle: 30.7,
  thickStartAngle: 22.2,
  thickness: 0.00065,
  beta: 0.136,
};

function roughnessWords(profile: GranularRoughness): readonly number[] {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile))
    throw granularError('Invalid granular roughness. Choose glass-beads or provide the start and stop profile object.');
  const low = finite(profile.thickStopAngle, 'thick-layer stopping angle', 0);
  const high = finite(profile.thinStopAngle, 'thin-layer stopping angle', low);
  const start = finite(profile.thickStartAngle, 'thick-layer starting angle', low);
  if (high >= 90 || start >= 90) throw granularError('Invalid granular roughness angles. Use values below 90 degrees.');
  const tangent = (degrees: number) => {
    const radians = degrees * (Math.PI / 180);
    return sin(radians) / cos(radians);
  };
  const curve = profile.curve ?? 'rational';
  if (curve !== 'rational' && curve !== 'exponential')
    throw granularError('Invalid granular stopping curve. Choose rational or exponential.');
  return [
    tangent(low),
    tangent(high),
    tangent(start),
    finite(profile.thickness, 'roughness thickness', Number.MIN_VALUE),
    finite(profile.beta, 'roughness Froude coefficient', Number.MIN_VALUE),
    finite(profile.slowExponent ?? 0.001, 'low-speed roughness exponent', Number.MIN_VALUE),
    curve === 'exponential' ? 1 : 0,
  ];
}

function optionAt(values: GridValues, i: number, name: string, lower = -Infinity): number {
  return finite(typeof values === 'number' ? values : values[i]!, name, lower);
}

function words(state: State, region: Region): Float64Array {
  return new Float64Array(
    state.host.memory.buffer,
    region.byteOffset,
    region.byteLength / Float64Array.BYTES_PER_ELEMENT,
  );
}

/** Depth-averaged natural slides with mass-conservative transport and Coulomb–Voellmy resistance. */
export class GranularFlowSolver implements Solver<GranularFlowOptions> {
  /** Cell-centred granular state using GRANULAR_FLOW_LAYOUT. */
  readonly flowField: FieldDescriptor;
  /** The momentum obstacles hand the flow (with `obstacles`): two f64 words a cell, X and Z, kg m/s, accumulated. */
  readonly obstacleField: FieldDescriptor;
  /** Layout-1 SeaSource rows describing motion of the occupied volume. */
  readonly seaSourceField: FieldDescriptor;
  /**
   * With `suspension`: two f64 words a cell, the bulk depth rate asked of it (m/s) and the bulk depth it has given up so
   * far (m), what the current above takes up.
   */
  readonly suspendedField: FieldDescriptor;
  private readonly fields: readonly FieldUse[];
  private runtime?: State;

  private constructor(
    private readonly builds: GranularFlowBuilds,
    private readonly id: string,
    private readonly liveTerrain: boolean,
    private readonly depositToTerrain: boolean,
    private readonly marineDisplacement: boolean,
    private readonly groundField?: FieldDescriptor,
    private readonly inflows: readonly GranularInflow[] = [],
    private readonly suspensionField?: FieldDescriptor,
    private readonly obstacles = false,
  ) {
    if (
      suspensionField &&
      (!suspensionField.name || suspensionField.unit !== 'm/s' || suspensionField.centring !== 'cell')
    )
      throw granularError('A granular suspension reads a cell-centred bulk depth rate field in m/s; pass one.');
    if (!Array.isArray(inflows)) throw granularError('List the granular inflows as an array of source fields.');
    for (const inflow of inflows) {
      if (!inflow?.field?.name || inflow.field.unit !== 'm^3/s')
        throw granularError('A granular inflow reads a named volume-flow field in m^3/s; pass one.');
      if (inflow.word !== undefined && !(Number.isSafeInteger(inflow.word) && inflow.word >= 0))
        throw granularError('A granular inflow word is a whole number of 0 or more. Give an in-range field index.');
      if (!finitePair(inflow.position))
        throw granularError('Give a granular inflow its point as [x, z], two finite metres.');
      if (inflow.velocity !== undefined && !finitePair(inflow.velocity))
        throw granularError('Give a granular inflow velocity as [u, v], two finite m/s.');
    }
    if (typeof id !== 'string' || !id.trim() || id !== id.trim())
      throw granularError('Invalid granular flow ID. Use a nonempty name without outer whitespace.');
    this.flowField = Object.freeze({
      name: `${id}.flow`,
      kind: 'uniformGrid',
      centring: 'cell',
      quantity: 'granularFlowState',
      unit: 'SI',
    });
    this.suspendedField = Object.freeze({
      name: `${id}.suspended`,
      kind: 'uniformGrid',
      centring: 'cell',
      quantity: 'granularSuspension',
      unit: 'm/s, m',
    });
    this.obstacleField = Object.freeze({
      name: `${id}.obstacleMomentum`,
      kind: 'uniformGrid',
      centring: 'cell',
      quantity: 'obstacleMomentum',
      unit: 'SI',
    });
    this.seaSourceField = Object.freeze({
      name: `${id}.seaSource`,
      kind: 'scalarSeries',
      centring: 'cell',
      quantity: 'seaSource',
      unit: 'SI',
    });
    this.fields = [
      { field: this.flowField, access: 'write' },
      ...(marineDisplacement ? [{ field: this.seaSourceField, access: 'write' as const }] : []),
      ...(obstacles ? [{ field: this.obstacleField, access: 'write' as const }] : []),
      ...(suspensionField
        ? [
            { field: suspensionField, access: 'read' as const },
            { field: this.suspendedField, access: 'write' as const },
          ]
        : []),
      ...(groundField ? [{ field: groundField, access: 'read' as const }] : []),
      ...(liveTerrain ? [{ field: BED_FIELD, access: 'read' as const }] : []),
      ...(depositToTerrain ? [{ field: BED_CHANGE_FIELD, access: 'accumulate' as const }] : []),
      ...[...new Set(inflows.map((inflow) => inflow.field.name))].map((name) => ({
        field: inflows.find((inflow) => inflow.field.name === name)!.field,
        access: 'read' as const,
      })),
    ];
  }

  /** Loads the optional SIMD kernels. */
  static async load(options: GranularFlowLoadOptions = {}): Promise<GranularFlowSolver> {
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw granularError('Supply a granular flow loading options object or omit it.');
    const {
      id = 'granularFlow',
      liveTerrain = false,
      depositToTerrain = false,
      marineDisplacement = false,
      groundField,
      inflows,
      suspension,
      obstacles = false,
      signal,
    } = options;
    return new GranularFlowSolver(
      await loadGranularFlowBuilds(signal),
      id,
      liveTerrain || depositToTerrain,
      depositToTerrain,
      marineDisplacement,
      groundField,
      inflows ?? [],
      suspension,
      obstacles === true,
    );
  }

  describe() {
    return { id: this.id, fields: this.fields, rate: 0 as const, stableRate: () => 0 as const };
  }

  init(host: SolverHost, options: GranularFlowOptions): void {
    if (this.runtime) throw granularError('Granular flow is already attached. Load a new solver for another world.');
    if (!options?.grid) throw granularError('Supply the granular flow grid with cell counts and dimensions in metres.');
    if (!finitePair(options.grid.centre))
      throw granularError('A granular flow grid centre is [x, z], two finite metres from its cell origin.');
    try {
      bedVertexCount(options.grid);
    } catch (cause) {
      // bedVertexCount throws MargoError since ebefad9ee (it was RangeError); both carry a message that says what to pass.
      if (cause instanceof RangeError || cause instanceof MargoError)
        throw Object.assign(granularError(cause.message), { cause });
      throw cause;
    }
    const grid: BedShape = { ...options.grid, centre: [options.grid.centre[0], options.grid.centre[1]] };
    const count = grid.columns * grid.rows;
    const dx = grid.width / grid.columns;
    const dz = grid.depth / grid.rows;
    finite(dx * dz, 'cell area', Number.MIN_VALUE);
    finite(dx + dz, 'cell size', Number.MIN_VALUE);
    const gravity = finite(-host.gravity[1], 'downward gravity', this.groundField ? Number.MIN_VALUE : 0);
    if (options.seaLevel !== undefined && !this.marineDisplacement)
      throw granularError('Granular seaLevel requires a marine field. Enable marineDisplacement when loading.');
    const seaLevel = finite(options.seaLevel ?? 0, 'sea datum');
    const marineRadius = this.marineDisplacement
      ? finite(Math.sqrt((dx * dz) / Math.PI), 'marine footprint radius', Number.MIN_VALUE)
      : 0;
    if (this.marineDisplacement) {
      for (const [centre, span] of [
        [grid.centre[0], grid.width],
        [grid.centre[1], grid.depth],
      ] as const) {
        finite(centre - span / 2, 'marine near edge');
        finite(centre + span / 2, 'marine far edge');
      }
    }
    const poreSupport = finite(options.poreSupport ?? 0, 'pore pressure fraction', 0);
    if (poreSupport > 1) throw granularError('Invalid granular pore support. Set the fraction between zero and one.');
    if (options.roughness && options.friction !== undefined)
      throw granularError('Granular basal resistance has two models. Choose roughness or constant friction.');
    const profile =
      options.roughness === undefined
        ? undefined
        : roughnessWords(options.roughness === 'glass-beads' ? GLASS_BEADS : options.roughness);
    const friction = finite(options.friction ?? 0.35, 'friction', 0);
    const requestedTurbulence = options.turbulence ?? (profile ? Infinity : 2000);
    const turbulence =
      requestedTurbulence === Infinity ? Infinity : finite(requestedTurbulence, 'turbulence', Number.MIN_VALUE);
    const density = finite(options.density ?? 1600, 'bulk density', Number.MIN_VALUE);
    if (options.deposition && !this.depositToTerrain)
      throw granularError('Granular deposition options require a bed connection. Load with depositToTerrain enabled.');
    const depositDensity = finite(options.deposition?.density ?? density, 'deposit density', Number.MIN_VALUE);
    const stopSpeed = finite(options.deposition?.stopSpeed ?? 0, 'deposit arrest speed', 0);
    const entrainment = options.entrainment;
    const growth = entrainment ? finite(entrainment.growth, 'entrainment growth rate', 0) : 0;
    if (entrainment && typeof entrainment.depth !== 'number' && entrainment.depth?.length !== count)
      throw granularError('Invalid granular erodible depth. Provide one value per cell or a scalar.');
    const depth = options.depth ?? 0;
    const bed = options.bed ?? 0;
    const velocity = options.velocity ?? [0, 0];
    if (velocity.length !== 2) throw granularError('Supply granular velocity as X and Z grid values, in m/s.');
    const velocityX = velocity[0];
    const velocityZ = velocity[1];
    for (const input of [depth, bed, velocityX, velocityZ])
      if (typeof input !== 'number' && input?.length !== count)
        throw granularError('Invalid granular grid values. Provide one value per cell or a scalar.');
    const bytes = count * GRANULAR_FLOW_WORDS * Float64Array.BYTES_PER_ELEMENT;
    const initial = new Float64Array(count * GRANULAR_FLOW_WORDS);
    for (let i = 0; i < count; i++) {
      const h = optionAt(depth, i, 'depth', 0);
      const vx = optionAt(velocityX, i, 'X velocity');
      const vz = optionAt(velocityZ, i, 'Z velocity');
      const b = optionAt(bed, i, 'bed elevation');
      finite(b + h, 'surface elevation');
      const at = GRANULAR_FLOW_WORDS * i;
      initial[at] = h;
      initial[at + 1] = finite(h * vx, 'X discharge');
      initial[at + 2] = finite(h * vz, 'Z discharge');
      initial[at + 3] = b;
    }

    const x0 = grid.centre[0] - grid.width / 2,
      z0 = grid.centre[1] - grid.depth / 2;
    const inflowCells = this.inflows.map(({ position }) => {
      const i = Math.floor((position[0] - x0) / dx),
        j = Math.floor((position[1] - z0) / dz);
      if (!(i >= 0 && j >= 0 && i < grid.columns && j < grid.rows))
        throw granularError('Put each granular inflow inside the grid.');
      return i + grid.columns * j;
    });
    const kernel = bindGranularFlowKernel(host, this.builds);
    const allocate = (name: string) => host.allocate(name, bytes, 'f64', GRANULAR_FLOW_LAYOUT);
    const state = allocate('granular-flow-state');
    const working = allocate('granular-flow-working');
    const trial = allocate('granular-flow-trial');
    const amount = Float64Array.BYTES_PER_ELEMENT;
    const ledger = host.allocate(
      'granular-flow-ledger',
      amount * (this.depositToTerrain ? 5 : 1),
      'f64',
      GRANULAR_FLOW_LAYOUT,
    );
    const deposit = this.depositToTerrain ? this.allocateDeposit(host, grid) : undefined;
    const roughness = profile
      ? host.allocate(
          'granular-roughness',
          profile.length * Float64Array.BYTES_PER_ELEMENT,
          'f64',
          GRANULAR_FLOW_LAYOUT,
        )
      : undefined;
    const marine = this.marineDisplacement ? this.allocateMarine(host, count) : undefined;
    const shaking = this.groundField
      ? host.allocate('granular-shaking', grid.columns * 2 * amount, 'f64', SEISMIC_LAYOUT)
      : undefined;
    const inflowLedger = this.inflows.length
      ? host.allocate('granular-inflow-ledger', 2 * amount, 'f64', GRANULAR_FLOW_LAYOUT)
      : undefined;
    const erosion = entrainment
      ? host.allocate('granular-erodible', 3 * count * amount, 'f64', GRANULAR_FLOW_LAYOUT)
      : undefined;
    const erosionTrial = erosion
      ? host.allocate('granular-erodible-trial', erosion.byteLength, 'f64', GRANULAR_FLOW_LAYOUT)
      : undefined;
    const suspension = this.suspensionField
      ? host.allocate('granular-suspension', 2 * count * amount, 'f64', GRANULAR_FLOW_LAYOUT)
      : undefined;
    const suspensionTrial = suspension
      ? host.allocate('granular-suspension-trial', suspension.byteLength, 'f64', GRANULAR_FLOW_LAYOUT)
      : undefined;
    const obstacle = this.obstacles
      ? {
          pending: host.allocate('granular-obstacle-pending', 2 * count * amount, 'f64', GRANULAR_FLOW_LAYOUT),
          taken: host.allocate('granular-obstacle-taken', 2 * amount, 'f64', GRANULAR_FLOW_LAYOUT),
        }
      : undefined;
    const regions = [state, ledger];
    if (inflowLedger) regions.push(inflowLedger);
    if (obstacle) regions.push(obstacle.pending, obstacle.taken);
    if (erosion) regions.push(erosion);
    if (suspension) regions.push(suspension);
    if (roughness) regions.push(roughness);
    if (deposit) regions.push(deposit.change.state);
    if (marine) regions.push(marine.history, marine.source, marine.budget);
    const s: State = {
      host,
      kernel,
      grid,
      count,
      dx,
      dz,
      gravity,
      friction,
      turbulence,
      roughness,
      grainLoad: 1 - poreSupport,
      density,
      state,
      working,
      trial,
      ledger,
      deposit,
      marine,
      shaking,
      inflowLedger,
      obstacle,
      inflowCells,
      erosion,
      erosionTrial,
      suspension,
      suspensionTrial,
      growth,
      regions,
    };
    words(s, state).set(initial);
    if (erosion && entrainment) {
      const cells = words(s, erosion);
      for (let i = 0; i < count; i++)
        cells[3 * i] = finite(
          typeof entrainment.depth === 'number' ? entrainment.depth : entrainment.depth[i]!,
          'erodible depth',
          0,
        );
    }
    if (roughness && profile) words(s, roughness).set(profile);
    if (deposit) {
      words(s, deposit.areas).set(deposit.change.area);
      words(s, deposit.params).set([depositDensity, density, stopSpeed]);
    }
    if (marine)
      words(s, marine.grid).set([
        grid.centre[0] - grid.width / 2,
        grid.centre[1] - grid.depth / 2,
        dx,
        dz,
        seaLevel,
        marineRadius,
      ]);
    this.runtime = s;
  }

  private allocateDeposit(host: SolverHost, grid: BedShape): DepositState {
    const change = new BedChange(host, grid, 'granular-flow-bed-change');
    const amount = Float64Array.BYTES_PER_ELEMENT;
    return {
      change,
      areas: host.allocate('granular-flow-vertex-area', change.state.byteLength, 'f64', BED_LAYOUT),
      deltas: host.allocate('granular-flow-delta-trial', change.state.byteLength, 'f64', BED_LAYOUT),
      params: host.allocate('granular-flow-deposit-model', 3 * amount, 'f64', GRANULAR_FLOW_LAYOUT),
      trialBudget: host.allocate('granular-flow-deposit-trial', 4 * amount, 'f64', GRANULAR_FLOW_LAYOUT),
    };
  }

  private allocateMarine(host: SolverHost, count: number): MarineState {
    const allocate = (name: string, length: number, layout = GRANULAR_FLOW_LAYOUT) =>
      host.allocate(name, length * Float64Array.BYTES_PER_ELEMENT, 'f64', layout);
    return {
      history: allocate('granular-marine-history', 2 * count),
      next: allocate('granular-marine-next', 2 * count),
      source: allocate('granular-marine-source', WAKE_SOURCE_WORDS * count, WAKE_SOURCE_LAYOUT),
      sourceTrial: allocate('granular-marine-source-trial', WAKE_SOURCE_WORDS * count, WAKE_SOURCE_LAYOUT),
      grid: allocate('granular-marine-grid', 6),
      budget: allocate('granular-marine-budget', 3),
      trialBudget: allocate('granular-marine-budget-trial', 3),
    };
  }

  private attached(): State {
    if (!this.runtime) throw granularError('Granular flow is unattached. Add it to a PhysicsWorld first.');
    return this.runtime;
  }

  private readBed(context: StepContext, s: State, work: Float64Array): void {
    const port = context.inputs.get(BED_FIELD.name);
    const { columns, rows } = s.grid;
    if (
      !port ||
      port.region.layout !== BED_LAYOUT ||
      port.region.type !== 'f32' ||
      port.region.byteLength !== bedVertexCount(s.grid) * Float32Array.BYTES_PER_ELEMENT ||
      !port.cell.every((value, i) => value === context.cell[i])
    )
      throw granularError(
        'Invalid granular flow terrain. Use a registered TerrainBed with the same shape and world cell.',
      );
    const bed = regionWords(s.host.memory, port.region);
    const stride = rows + 1;
    for (let z = 0; z < rows; z++) {
      for (let x = 0; x < columns; x++) {
        const vertex = x * stride + z;
        // Each triangle contributes its vertices with one third of its area.
        const lower = bed[vertex]! / 6 + bed[vertex + 1]! / 3;
        const upper = bed[vertex + stride]! / 3 + bed[vertex + stride + 1]! / 6;
        work[GRANULAR_FLOW_WORDS * (x + z * columns) + 3] = finite(lower + upper, 'registered bed');
      }
    }
  }

  private readGround(context: StepContext, s: State, descriptor: FieldDescriptor, target: Region): void {
    const port = context.inputs.get(descriptor.name);
    const stride = SEISMIC_SURFACE_WORDS;
    const rowBytes = stride * Float64Array.BYTES_PER_ELEMENT;
    if (
      !port ||
      port.region.type !== 'f64' ||
      port.region.layout !== SEISMIC_LAYOUT ||
      port.region.byteLength < rowBytes ||
      port.region.byteLength % rowBytes !== 0 ||
      !port.cell.every((value, i) => value === context.cell[i])
    )
      throw granularError('Invalid granular ground motion. Use the SeismicGround field in the same world cell.');
    const ground = regionWords(s.host.memory, port.region);
    for (let at = 0; at < ground.length; at += stride) {
      const x = finite(ground[at]!, 'ground sample X');
      finite(ground[at + 5]!, 'ground X acceleration');
      finite(ground[at + 6]!, 'ground Y acceleration');
      if (at > 0 && x <= ground[at - stride]!)
        throw granularError('Granular ground samples are unordered. Use strictly increasing X positions.');
    }
    const out = words(s, target);
    const west = s.grid.centre[0] - s.grid.width / 2;
    let low = 0;
    for (let x = 0; x < s.grid.columns; x++) {
      const point = west + (x + 0.5) * s.dx;
      while (low + stride < ground.length && ground[low + stride]! <= point) low += stride;
      const high = Math.min(ground.length - stride, low + stride);
      const span = ground[high]! - ground[low]!;
      const mix = span > 0 ? Math.max(0, Math.min(1, (point - ground[low]!) / span)) : 0;
      out[2 * x] = finite((1 - mix) * ground[low + 5]! + mix * ground[high + 5]!, 'interpolated ground X');
      out[2 * x + 1] = finite((1 - mix) * ground[low + 6]! + mix * ground[high + 6]!, 'interpolated ground Y');
    }
  }

  step(context: StepContext, dt: number): void {
    const s = this.attached();
    if (!Number.isFinite(dt) || dt <= 0) throw granularError('Give the granular flow a positive finite world step.');
    const work = words(s, s.working);
    work.set(words(s, s.state));
    if (this.liveTerrain) this.readBed(context, s, work);
    if (s.shaking && this.groundField) this.readGround(context, s, this.groundField, s.shaking);
    if (s.obstacle) this.takeObstacles(s, work);
    const inflow = s.inflowLedger && this.pourIn(context, s, work, dt, s.inflowLedger);
    if (s.erosion && s.erosionTrial) words(s, s.erosionTrial).set(words(s, s.erosion));
    // A live bed this flow does not write is read fresh each step: lower it by what the flow has taken from it.
    if (s.erosion && this.liveTerrain && !this.depositToTerrain)
      s.kernel.granular_eroded_bed(s.working.byteOffset, s.erosion.byteOffset, s.count);
    const substeps = s.kernel.granular_step(
      s.working.byteOffset,
      s.trial.byteOffset,
      s.grid.columns,
      s.grid.rows,
      dt,
      s.dx,
      s.dz,
      s.gravity,
      s.friction,
      s.turbulence,
      s.roughness?.byteOffset ?? 0,
      s.grainLoad,
      s.shaking?.byteOffset ?? 0,
      s.erosionTrial?.byteOffset ?? 0,
      s.growth,
    );
    if (substeps < 0)
      throw granularError('Granular flow exceeded its finite-volume step range. Check layer depth, speed and spacing.');
    if (s.suspension && s.suspensionTrial) this.suspend(context, s, dt);
    if (s.deposit) {
      this.prepareDeposit(s, s.deposit);
      if (
        s.erosionTrial &&
        s.kernel.granular_erosion_changes(
          s.erosionTrial.byteOffset,
          s.deposit.deltas.byteOffset,
          s.deposit.areas.byteOffset,
          s.grid.columns,
          s.grid.rows,
          s.dx,
          s.dz,
        ) !== 0
      )
        throw granularError('Granular entrainment exceeded the bed change range. Use finite erodible depths.');
    }
    const advanced = s.deposit ? s.trial : s.working;
    if (s.marine) this.prepareMarine(s, s.marine, advanced);
    if (s.deposit) {
      s.deposit.change.deltas.set(words(s, s.deposit.deltas));
      words(s, s.ledger).set(words(s, s.deposit.trialBudget), 1);
    }
    if (s.marine) {
      words(s, s.marine.source).set(words(s, s.marine.sourceTrial));
      words(s, s.marine.history).set(words(s, s.marine.next));
      words(s, s.marine.budget).set(words(s, s.marine.trialBudget));
    }
    // Commit these ledgers with the layer after every finite-volume and coupling check.
    if (s.erosion && s.erosionTrial) words(s, s.erosion).set(words(s, s.erosionTrial));
    if (s.suspension && s.suspensionTrial) words(s, s.suspension).set(words(s, s.suspensionTrial));
    if (s.inflowLedger && inflow) words(s, s.inflowLedger).set(inflow);
    words(s, s.state).set(words(s, advanced));
    words(s, s.ledger)[0] = substeps;
  }

  /**
   * Gives up what the current above asks of each cell this step (its rate over `dt`, at most the cell's depth) from the
   * advanced layer, with the layer's own velocity; the running totals are what the current takes up.
   */
  private suspend(context: StepContext, s: State, dt: number): void {
    const cells = words(s, s.suspensionTrial!);
    cells.set(words(s, s.suspension!));
    const port = context.inputs.get(this.suspensionField!.name);
    const asked = port ? regionWords(s.host.memory, port.region) : undefined;
    if (asked && (asked.length !== s.count || !(asked instanceof Float64Array)))
      throw granularError('Invalid granular suspension. Use one f64 bulk depth rate per cell of the flow grid.');
    for (let i = 0; i < s.count; i++) cells[2 * i] = asked ? finite(asked[i]!, 'suspension rate', 0) : 0;
    if (s.kernel.granular_suspend(s.working.byteOffset, s.suspensionTrial!.byteOffset, s.count, dt) !== 0)
      throw granularError('Invalid granular suspension. Use finite rates of 0 m/s or more.');
  }

  /** Hands each cell the momentum obstacles gave it, as discharge Δq = Δp / (ρ A), and counts it. */
  private takeObstacles(s: State, work: Float64Array): void {
    const pending = words(s, s.obstacle!.pending),
      taken = words(s, s.obstacle!.taken),
      perArea = 1 / (s.density * s.dx * s.dz);
    for (let i = 0; i < s.count; i++) {
      const px = pending[2 * i]!,
        pz = pending[2 * i + 1]!;
      if (px === 0 && pz === 0) continue;
      const at = GRANULAR_FLOW_WORDS * i;
      work[at + 1] = work[at + 1]! + px * perArea;
      work[at + 2] = work[at + 2]! + pz * perArea;
      taken[0] = taken[0]! + px;
      taken[1] = taken[1]! + pz;
    }
    pending.fill(0);
  }

  /** Stage the incoming depth, momentum and accounting for this step. */
  private pourIn(
    context: StepContext,
    s: State,
    work: Float64Array,
    dt: number,
    ledger: Region,
  ): readonly [number, number] {
    const accounted = words(s, ledger);
    let addedVolume = accounted[0]!;
    let addedMass = accounted[1]!;
    const area = s.dx * s.dz;
    for (const [k, inflow] of this.inflows.entries()) {
      const port = context.inputs.get(inflow.field.name);
      if (!port?.region) continue;
      const region = port.region,
        word = inflow.word ?? 0;
      if (region.type !== 'f64' || region.layout !== 1 || region.byteLength < (word + 1) * 8)
        throw granularError(
          `Granular inflow ${inflow.field.name} has no f64 word ${word} in layout 1; bind a layout-1 discharge field.`,
        );
      const q = new Float64Array((region.memory ?? s.host.memory).buffer, region.byteOffset, word + 1)[word]!;
      if (!(q >= 0) || !Number.isFinite(q))
        throw granularError(
          `Granular inflow ${inflow.field.name} gave ${q} m^3/s; publish a finite discharge of 0 or more.`,
        );
      const volume = q * dt,
        depth = volume / area,
        at = GRANULAR_FLOW_WORDS * s.inflowCells[k]!,
        u = inflow.velocity?.[0] ?? 0,
        v = inflow.velocity?.[1] ?? 0;
      const nextDepth = work[at]! + depth;
      const nextX = work[at + 1]! + depth * u;
      const nextZ = work[at + 2]! + depth * v;
      addedVolume += volume;
      addedMass += volume * s.density;
      if (![nextDepth, nextX, nextZ, addedVolume, addedMass].every(Number.isFinite))
        throw granularError(
          `Granular inflow ${inflow.field.name} exceeded the finite depth, discharge or mass range. Use a smaller supply or inlet speed.`,
        );
      work[at] = nextDepth;
      work[at + 1] = nextX;
      work[at + 2] = nextZ;
    }
    return [addedVolume, addedMass];
  }

  /** The bed volume the flow has entrained so far, m^3 (0 without entrainment). */
  get entrained(): number {
    const s = this.attached();
    if (!s.erosion) return 0;
    const cells = words(s, s.erosion);
    let sum = 0;
    for (let i = 0; i < s.count; i++) sum += cells[3 * i + 1]!;
    return sum * s.dx * s.dz;
  }

  /** Bulk volume and mass that came in through the inflows so far, m^3 and kg. */
  get inflowBudget(): { readonly volume: number; readonly mass: number } {
    const s = this.attached();
    if (!s.inflowLedger) return { volume: 0, mass: 0 };
    const ledger = words(s, s.inflowLedger);
    return { volume: ledger[0]!, mass: ledger[1]! };
  }

  private prepareDeposit(s: State, deposit: DepositState): void {
    const trialBudget = words(s, deposit.trialBudget);
    trialBudget.set(words(s, s.ledger).subarray(1));
    const result = s.kernel.granular_deposit(
      s.working.byteOffset,
      s.trial.byteOffset,
      deposit.deltas.byteOffset,
      deposit.areas.byteOffset,
      deposit.trialBudget.byteOffset,
      deposit.params.byteOffset,
      s.grid.columns,
      s.grid.rows,
      s.dx,
      s.dz,
      s.gravity,
      s.friction,
      s.roughness?.byteOffset ?? 0,
      s.grainLoad,
      s.shaking?.byteOffset ?? 0,
    );
    if (result !== 0)
      throw granularError(
        'Granular deposition exceeded its mass or field range. Use finite physical depths and densities.',
      );
  }

  private prepareMarine(s: State, marine: MarineState, advanced: Region): void {
    const result = s.kernel.granular_sea_source(
      s.state.byteOffset,
      advanced.byteOffset,
      marine.history.byteOffset,
      marine.next.byteOffset,
      marine.sourceTrial.byteOffset,
      s.deposit?.deltas.byteOffset ?? 0,
      marine.grid.byteOffset,
      marine.budget.byteOffset,
      marine.trialBudget.byteOffset,
      s.grid.columns,
      s.grid.rows,
    );
    if (result !== 0)
      throw granularError(
        'Granular marine displacement exceeded its finite volume range. Check the sea datum, bed and grid spacing.',
      );
  }

  importPorts(_tick: number): void {
    const s = this.attached();
    if (!s.obstacle) return;
    const pending = words(s, s.obstacle.pending),
      sum = s.host.port(this.obstacleField.name);
    if (!sum) {
      pending.fill(0);
      return;
    }
    const added = new Float64Array(
      (sum.region.memory ?? s.host.memory).buffer,
      sum.region.byteOffset,
      sum.region.byteLength / 8,
    );
    if (added.length !== 2 * s.count)
      throw granularError(
        `Obstacle momentum for ${this.obstacleField.name} has ${added.length} words; give two (X, Z) for each of the grid's ${s.count} cells.`,
      );
    for (let i = 0; i < added.length; i++) {
      if (!Number.isFinite(added[i]!))
        throw granularError(`Obstacle momentum ${added[i]} at word ${i}; hand the flow finite kg m/s.`);
      pending[i] = added[i]!;
    }
  }

  /** The total X and Z momentum obstacles have handed the flow, kg m/s (with `obstacles`; else 0). */
  get obstacleMomentum(): readonly [number, number] {
    const s = this.attached();
    if (!s.obstacle) return [0, 0];
    const taken = words(s, s.obstacle.taken);
    return [taken[0]!, taken[1]!];
  }

  exportPorts(tick: number): readonly Port[] {
    const s = this.attached();
    const ports: Port[] = [{ field: this.flowField.name, region: s.state, tick, cell: [0, 0, 0] }];
    if (s.deposit) ports.push(s.deposit.change.port(tick));
    if (s.marine) ports.push({ field: this.seaSourceField.name, region: s.marine.source, tick, cell: [0, 0, 0] });
    if (s.suspension) ports.push({ field: this.suspendedField.name, region: s.suspension, tick, cell: [0, 0, 0] });
    return ports;
  }

  stateRegions(): readonly Region[] {
    return this.attached().regions;
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** State in one grid cell at the last completed world step. */
  sample(x: number, z: number): GranularFlowSample {
    const s = this.attached();
    if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || x >= s.grid.columns || z < 0 || z >= s.grid.rows)
      throw granularError('Granular sample is outside the grid. Use in-range integer X and Z indices.');
    const at = GRANULAR_FLOW_WORDS * (x + z * s.grid.columns);
    const w = words(s, s.state);
    return {
      depth: w[at]!,
      discharge: [w[at + 1]!, w[at + 2]!],
      bedElevation: w[at + 3]!,
      surfaceElevation: w[at]! + w[at + 3]!,
    };
  }

  /** Mass in kilograms represented by the current grid. */
  get mass(): number {
    const s = this.attached();
    const w = words(s, s.state);
    let sum = 0;
    for (let i = 0; i < s.count; i++) sum += w[GRANULAR_FLOW_WORDS * i]!;
    return sum * s.dx * s.dz * s.density;
  }

  /** The bulk volume given up to a current above (`suspension`), m^3, so far. */
  get suspended(): number {
    const s = this.attached();
    if (!s.suspension) return 0;
    const cells = words(s, s.suspension);
    let sum = 0;
    for (let i = 0; i < s.count; i++) sum += cells[2 * i + 1]!;
    return sum * s.dx * s.dz;
  }

  /** Cumulative mass, horizontal impulse and kinetic energy transferred to the fixed bed. */
  get depositBudget(): GranularDepositBudget {
    const s = this.attached();
    const ledger = words(s, s.ledger);
    return { mass: ledger[1] ?? 0, impulse: [ledger[2] ?? 0, ledger[3] ?? 0], horizontalKineticEnergy: ledger[4] ?? 0 };
  }

  /** Submerged material volume and the signed change for water displacement. */
  get marineBudget(): GranularMarineBudget {
    const s = this.attached();
    if (!s.marine) return { occupiedVolume: 0, displacedVolume: 0 };
    const budget = words(s, s.marine.budget);
    return { occupiedVolume: budget[2]!, displacedVolume: budget[2]! - budget[1]! };
  }

  /** Number of positivity-limited subdivisions in the last world step. */
  get lastSubsteps(): number {
    const s = this.attached();
    return words(s, s.ledger)[0]!;
  }
}
