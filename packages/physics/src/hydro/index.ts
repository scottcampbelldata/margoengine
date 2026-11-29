// Rivers, floods and dam breaks (HYDRO-01 of docs/physics-solvers.md): conservative shallow water on the terrain bed, a
// framework solver. Water runs over a `Bed`: the world's `TerrainBed` (`terrain.bed`, the `BedSurface` over the elevations it
// publishes, read in place every step) or a bed of its own, wets and dries the ground as it goes, loses speed to Manning's bed friction, and
// takes in rivers' inflows, rain and the wind's stress; its sides are walls, open water, a set level (a lake),
// the open sea at a level that lets waves leave, or periodic pairs; and the surf's waves drive it through `surfaceWaterForcing`.
//
// The scheme is the kernel of shallow.ts (Chen and Noelle's hydrostatic reconstruction, HLL with Kurganov and Petrova's
// speeds, WENO-Z or minmod, the semi-implicit Manning friction of Chertock et al.) with two-stage SSP Runge-Kutta (Shu and
// Osher 1988, U1 = U + dt L(U), U' = (U + U1 + dt L(U1)) / 2), in substeps that keep the Courant number at most `courant`,
// as many as each tick needs, each found from the state, so the run is the same bits however it is stepped.
//
// The bed of a cell is the mean of the bed over it on the kernel's two triangles, (z00 + 2 z10 + 2 z01 + z11) / 6 with the
// diagonal's two vertices counted twice (`bedVertexAreas`), so the water's volume is measured on the same surface colliders
// and slides use.
//
// Fields. It owns `surfaceWater`: per cell, depth h (m) and the discharges hu and hv (m^2/s), f32, x fastest.
//
// State: h, hu and hv per cell in f64, and the ledger of water that came in and went out (inflow, rain, the sides).
import type { Bed, FlowField, FlowSample, Precipitation, Wind } from '@margoengine/math/fields';
import { MargoError } from '@margoengine/math/errors';
import { gravityMagnitude } from '@margoengine/math/gravity';
import { cos, hypot, sin } from '@margoengine/math/pinned';
import { type BedShape, bedVertexCount } from '../earth/bed.js';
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
import type { ShallowBlockageFields, ShallowMovingCylinder, ShallowMovingFootprint } from './blockage-contract.js';
import type { CylinderBlockage } from './cylinder.js';
import { shallowError } from './errors.js';
import {
  FORCING_WORDS,
  SURFACE_WATER_FIELD,
  SURFACE_WATER_FORCING_FIELD,
  SURFACE_WATER_LAYOUT,
  SURFACE_WATER_POTENTIAL_FIELD,
  WATER_DENSITY,
} from './fields.js';
import type { RigidCylinderCoupling, RigidCylinderOptions } from './cylinder-rigid.js';
import type { FloodBodyDragBody } from '../loads/flood-body-drag.js';
import type { FloodActuatorWater, FloodLoadsCoupling, FloodLoadsOptions } from '../loads/flood-actuator-settlement.js';
import type {
  ProjectedFloodDragCoupling,
  ProjectedFloodDragOptions,
  ProjectedFloodDragWater,
} from '../loads/flood-drag-settlement.js';
export type { RigidCylinderCoupling, RigidCylinderOptions } from './cylinder-rigid.js';
export type { FloodLoadsCoupling, FloodLoadsOptions } from '../loads/flood-actuator-settlement.js';
export type { ProjectedFloodDragCoupling, ProjectedFloodDragOptions } from '../loads/flood-drag-settlement.js';
import { DRY, manning, type ShallowGrid, type ShallowSide, shallowRates, velocityOf } from './shallow.js';
import {
  bindShallowStep,
  loadShallowStep,
  type ShallowNativeStep,
  type ShallowNativeWorkCounts,
  type ShallowStepBuilds,
  type ShallowStepColumns,
} from './shallow-native.js';

export type { ShallowNativeWorkCounts, ShallowNativeWorkerWork } from './shallow-native.js';

export {
  FORCING_WORDS,
  SURFACE_WATER_FIELD,
  SURFACE_WATER_FORCING_FIELD,
  SURFACE_WATER_LAYOUT,
  SURFACE_WATER_POTENTIAL_FIELD,
  WATER_DENSITY,
} from './fields.js';
export { DRY, manning, type ShallowGrid, type ShallowSide, shallowRates, velocityOf } from './shallow.js';
export {
  SHALLOW_BLOCKAGE_LAYOUT,
  SHALLOW_BLOCKAGE_MOTION_WORDS,
  SHALLOW_BLOCKAGE_REACTION_WORDS,
  SHALLOW_RIGID_BLOCKAGE_LAYOUT,
  SHALLOW_RIGID_BLOCKAGE_MOTION_WORDS,
  type ShallowBlockageFields,
  type ShallowMovingCylinder,
  type ShallowMovingFootprint,
} from './blockage-contract.js';

/** The Earth's rotation rate, rad/s (IERS Conventions 2010). */
export const EARTH_ROTATION = 7.292115e-5;
/** The Earth's mean radius, m (for the beta plane). */
const EARTH_RADIUS = 6.371e6;
/** Manning's n of a natural channel, clean and straight (Chow 1959, table 5-6), s/m^(1/3): the default roughness. */
export const DEFAULT_ROUGHNESS = 0.03;

/** An inflow: `discharge` m^3/s (or a function of time) into the cell at `position` [x, z] m. */
export interface ShallowInflow {
  readonly position: readonly [number, number];
  readonly discharge: number | ((time: number) => number);
}

/** Points where runoff from an upstream drainage solver enters the shallow-water grid. */
export interface ShallowRunoffInput {
  /** Layout-1 f64 outlet discharges, in m³/s, such as a RainfallRunoff outletField. */
  readonly field: FieldDescriptor;
  /** Map each selected index in the upstream outlet grid to [x, z] metres on the shallow-water bed. */
  readonly outlets: ReadonlyArray<ShallowRunoffOutlet>;
}

/**
 * Where one outlet's discharge enters: at `position`, or with `width` (m, or `widthWord`, the field's word holding a width
 * that changes, such as a growing breach) spread evenly over the cells on the line across the flow there, and with
 * `direction` ([x, z], the way the flow leaves) and `velocityWord` (the field's word holding its speed, m/s) bringing the
 * momentum it carries, Q u, not only its water.
 */
export interface ShallowRunoffOutlet {
  readonly sourceCell: number;
  readonly position: readonly [number, number];
  readonly width?: number;
  readonly widthWord?: number;
  readonly direction?: readonly [number, number];
  readonly velocityWord?: number;
}

/**
 * A building standing on the ground: the box from `min` to `max` [x, z] m raises the bed of every cell whose centre is in it
 * by `height` m (the building-block method of Schubert and Sanders 2012), so water flows round it, and over it only when
 * deeper than it is tall.
 */
export interface ShallowBuilding {
  readonly min: readonly [number, number];
  readonly max: readonly [number, number];
  readonly height: number;
}

/** What a {@link ShallowWaterSolver} is made from. */
export interface ShallowWaterParams {
  /**
   * The ground: the world's terrain (`terrain.bed` of a `TerrainBed` added before it, so erosion, slides and craters change
   * the flood) or a bed of its own (`bedSurface` of `@margoengine/physics/earth`), read every step. The water's cells are
   * the bed's.
   */
  readonly bed: Bed;
  /** The water's surface at the start, m: a height or a function of (x, z); cells whose bed is above it start dry. */
  readonly level?: number | ((x: number, z: number) => number);
  /** Or the water's depth at the start, m, a number or a function of (x, z) (default none: dry). */
  readonly depth?: number | ((x: number, z: number) => number);
  /** The water's velocity at the start, [u, v] m/s along x and z as a function of (x, z) (default still). */
  readonly velocity?: (x: number, z: number) => readonly [number, number];
  /** Manning's n, s/m^(1/3), a number or a function of (x, z) (default 0.03, a natural channel; 0 for none). */
  readonly roughness?: number | ((x: number, z: number) => number);
  /**
   * The four sides, each 'wall' (default), 'open', `{level}` (a lake or sea held at a level, m, or a function of time: long waves
   * reflect from it), `{sea}` (the open sea at a level, which lets waves from inside leave), or 'periodic' (with its opposite).
   */
  readonly sides?: {
    readonly minX?: ShallowSide;
    readonly maxX?: ShallowSide;
    readonly minZ?: ShallowSide;
    readonly maxZ?: ShallowSide;
  };
  /** Buildings and walls standing in the water's way (default none). */
  readonly buildings?: readonly ShallowBuilding[];
  /** Rivers and pipes pouring in. */
  readonly inflows?: readonly ShallowInflow[];
  /** Rain falling on the water and the ground, sampled at each cell's bed (default none). */
  readonly rain?: Precipitation;
  /**
   * Air 10 m above the surface. Stress uses the depth-averaged flow relative to the air, rho_a C_D |U_rel| U_rel,
   * with U_rel equal to air minus water velocity and C_D = (0.75 + 0.067 |U_rel|) 1e-3 (Garratt 1977)
   * up to `windDragLimit` (default none).
   */
  readonly wind?: Wind;
  /** Side length in metres for translating weather from another signed origin cell. Omit for co-located fields. */
  readonly fieldCellSize?: number;
  /**
   * The most the wind's drag coefficient C_D reaches (default 2.5e-3, where the sea's roughness saturates in very strong
   * winds, Donelan et al. 2004; Garratt's law reaches it at 26 m/s).
   */
  readonly windDragLimit?: number;
  /**
   * The Earth's rotation: the Coriolis parameter f, 1/s (an f-plane), or `{latitude, north}` (radians; north on the ground
   * plane from -Z toward +X, default 0) for the beta plane f = 2 Omega sin(latitude) + (2 Omega cos(latitude) / R) y about the
   * grid's centre, y northward (default none). It turns the water's momentum by f dt each substep, exactly, so an inertial
   * oscillation keeps its energy.
   */
  readonly coriolis?: number | { readonly latitude: number; readonly north?: number };
  /** The water's density, kg/m^3 (default 1000). */
  readonly density?: number;
  /** The largest Courant number of a substep (default 0.4; at most 0.5, where the scheme keeps depths positive). */
  readonly courant?: number;
  /**
   * Seconds of the water's time per second of world time (default 1): 600 runs ten minutes of a surge or a flood each second,
   * for a timelapse or a long test. The water's own inputs (its inflows' discharges and its sides' levels, and a surge's
   * pressure) are functions of the water's time; fields other solvers publish (the rain, the wind, the tide) are read at the
   * world's time, so give those solvers the same scale.
   */
  readonly timeScale?: number;
  /** Its rate level (default 0, the world's base rate). */
  readonly rate?: RateLevel;
}

const ORIGIN: Cell = [0, 0, 0];
const AIR_DENSITY = 1.225;
/** The wind's drag coefficient in very strong winds, where the sea's roughness saturates (Donelan et al. 2004). */
export const WIND_DRAG_LIMIT = 2.5e-3;
/**
 * The ledger's words: water that came in by the inflows, by rain, and that left over the sides (negative: came in); then
 * the work done, the steps and the Courant substeps taken since the start.
 */
const LEDGER = 5;
const F64 = Float64Array.BYTES_PER_ELEMENT;
type WeatherOffset = { readonly rain: Cell; readonly wind: Cell };
type TrialGrid = ShallowGrid & { bed: Float64Array };

/** A sample of the water: its depth, surface and depth-averaged velocity. */
export interface WaterSample {
  depth: number;
  surface: number;
  velocity: [number, number];
}

/** Conservative shallow water on the ground, a framework solver (`Solver`). */
export class ShallowWaterSolver implements Solver<ShallowWaterParams> {
  private readonly id: string;
  private nativeBuilds?: ShallowStepBuilds;
  private nativeStep?: ShallowNativeStep;
  private disposed = false;
  private cylinder?: CylinderBlockage;
  private cylinderCouplingRate?: RateLevel;
  private projectedDrag?: ProjectedFloodDragWater;
  private floodLoads?: FloodActuatorWater;
  private host!: SolverHost;
  private bedShape!: BedShape;
  private ground!: Bed;
  /** Each cell's raise by the buildings on it, m. */
  private blocks!: Float64Array;
  private grid!: ShallowGrid & { bed: Float64Array; sides: [ShallowSide, ShallowSide, ShallowSide, ShallowSide] };
  private nx = 0;
  private nz = 0;
  private x0 = 0;
  private z0 = 0;
  private g = 0;
  private roughness!: Float64Array;
  private inflows: { cell: number; discharge: number | ((time: number) => number) }[] = [];
  private runoff?: ShallowRunoffInput;
  private runoffCells: ReadonlyArray<{ readonly sourceCell: number; readonly cell: number }> = [];
  private runoffWork = new Float64Array(0);
  /** Each outlet's speed (m/s), unit direction and the cells it spreads over with their shares (and the width they were found for). */
  private runoffSpeed = new Float64Array(0);
  private runoffSpread: { direction: [number, number]; width: number; cells: number[]; shares: number[] }[] = [];
  private rain: Precipitation | undefined;
  private wind: Wind | undefined;
  private windDragLimit = WIND_DRAG_LIMIT;
  private density = WATER_DENSITY;
  /** Each cell's Coriolis parameter, 1/s, or none. */
  private coriolis: Float64Array | undefined;
  /** The forcing potential the contributors summed this tick, m per cell, or none. */
  private potential: Float64Array | undefined;
  /** The grid with the bed raised by the potential, for the reconstruction. */
  private forced: TrialGrid | undefined;
  private trial!: { state: Float64Array; ledger: Float64Array; grid: TrialGrid };
  private auxiliaryState: { region: Region; backup: Uint8Array }[] = [];
  private fieldCellSize: number | undefined;
  private courant = 0.4;
  private level: RateLevel = 0;
  private scale = 1;
  private state!: Region;
  private ledger!: Region;
  private published!: Region;
  private readonly flowSample: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };

  /** @param id The solver's id (default `'water'`).
   * @param runoff Optional drainage outlets supplied through a registry field.
   */
  constructor(id = 'water', runoff?: ShallowRunoffInput) {
    if (typeof id !== 'string' || id.length === 0) throw shallowError('Choose a nonempty shallow-water solver id.');
    this.id = id;
    if (runoff) {
      if (runoff.field.unit !== 'm^3/s')
        throw shallowError('Shallow-water runoff is a discharge; bind an outlet field in m^3/s.');
      const seen = new Set<number>();
      const outlets = runoff.outlets.map((outlet) => {
        const { sourceCell, position, width, widthWord, direction, velocityWord } = outlet;
        if (!Number.isSafeInteger(sourceCell) || sourceCell < 0 || seen.has(sourceCell))
          throw shallowError('Invalid shallow-water runoff outlet; use a unique nonnegative source cell index.');
        if (width !== undefined && !(width >= 0 && Number.isFinite(width)))
          throw shallowError('A runoff outlet width is a finite number of metres, 0 or more.');
        for (const word of [widthWord, velocityWord])
          if (word !== undefined && !(Number.isSafeInteger(word) && word >= 0))
            throw shallowError('A runoff outlet word is a whole number of 0 or more.');
        if (
          direction !== undefined &&
          !(direction.length === 2 && direction.every(Number.isFinite) && hypot(direction[0], direction[1]) > 0)
        )
          throw shallowError('A runoff outlet direction is [x, z], two finite numbers not both 0.');
        if ((velocityWord !== undefined || width !== undefined || widthWord !== undefined) && direction === undefined)
          throw shallowError('Give a runoff outlet that spreads or carries momentum its direction, [x, z].');
        seen.add(sourceCell);
        return { ...outlet, position: [position[0], position[1]] as const };
      });
      this.runoff = { field: { ...runoff.field }, outlets };
    }
  }

  /** Loads optional native SSP Runge–Kutta stages. Participants include the caller and default to one. */
  static async load({
    id,
    runoff,
    threads = 1,
    signal,
  }: {
    id?: string;
    runoff?: ShallowRunoffInput;
    threads?: 1 | 2 | 4;
    signal?: AbortSignal;
  } = {}): Promise<ShallowWaterSolver> {
    const water = new ShallowWaterSolver(id, runoff);
    water.nativeBuilds = await loadShallowStep(signal, threads);
    return water;
  }

  /** Stops the optional native helpers after stopping this world. */
  [Symbol.dispose](): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.nativeStep) this.nativeStep.close();
    else this.nativeBuilds?.[Symbol.dispose]();
  }

  /** Native row and pair counts for the last accepted flood tick. */
  readNativeWork(): ShallowNativeWorkCounts | undefined {
    return this.nativeStep?.workCounts();
  }

  /** Load optional moving cut cells for a full-depth cylinder and open its accepted wall reaction port. */
  static async withCylinder(
    cylinder: ShallowMovingCylinder,
    options: { readonly id?: string; readonly signal?: AbortSignal } = {},
  ): Promise<ShallowWaterSolver> {
    return ShallowWaterSolver.withMovingBlockage(cylinder, options);
  }

  /** Create the optional translating cylinder and its guided rigid predictor and reaction solvers. */
  static async withRigidCylinder(
    cylinder: ShallowMovingCylinder,
    options: RigidCylinderOptions = {},
  ): Promise<RigidCylinderCoupling> {
    return ShallowWaterSolver.withRigidBlockage(cylinder, options);
  }

  /**
   * Create a guided full-depth convex blockage and its same-rate rigid
   * predictor and reaction solvers. Lock Y and rotation and enable X/Z
   * translation. Use the common origin and the body's centre of mass.
   */
  static async withRigidFootprint(
    footprint: ShallowMovingFootprint,
    options: RigidCylinderOptions = {},
  ): Promise<RigidCylinderCoupling> {
    return ShallowWaterSolver.withRigidBlockage(footprint, options);
  }

  /**
   * Settle projected rigid drag after wet/dry water transport. Add the free
   * rigid bodies first, then use the supplied staggered order in the fixed
   * bed origin. Wet and dry cells keep their water volume in this exchange.
   */
  static async withProjectedBodyDrag(
    bodies: readonly FloodBodyDragBody[],
    options: ProjectedFloodDragOptions = {},
  ): Promise<ProjectedFloodDragCoupling> {
    options.signal?.throwIfAborted();
    const { projectedFloodDragCoupling } = await import('../loads/flood-drag-settlement.js');
    options.signal?.throwIfAborted();
    const water = new ShallowWaterSolver(options.id);
    const { endpoint, coupling } = projectedFloodDragCoupling(water, bodies, options);
    water.projectedDrag = endpoint;
    return coupling;
  }

  /**
   * Exchange paddle and wader loads with Hydro after wet/dry transport. Register the water after
   * the body producers are configured. In a same-rate staggered group, step the water before its
   * rigid and legged recipients so they apply its accepted reactions on the same tick.
   */
  static async withFloodLoads(options: FloodLoadsOptions): Promise<FloodLoadsCoupling> {
    options?.signal?.throwIfAborted();
    const { FloodActuatorWater } = await import('../loads/flood-actuator-settlement.js');
    options?.signal?.throwIfAborted();
    const water = new ShallowWaterSolver(options?.id);
    water.floodLoads = new FloodActuatorWater(water, options ?? {});
    return water.floodLoads.coupling;
  }

  private static async withMovingBlockage(
    shape: ShallowMovingCylinder | ShallowMovingFootprint,
    options: { readonly id?: string; readonly signal?: AbortSignal },
    useRigidPrecision = false,
  ): Promise<ShallowWaterSolver> {
    options.signal?.throwIfAborted();
    if (!shape)
      throw new MargoError(
        'unsupported',
        'Provide a moving cylinder radius or a convex guided footprint. See https://margoengine.com/errors#hydrodynamic-loads',
      );
    const { CylinderBlockage } = await import('./cylinder.js');
    options.signal?.throwIfAborted();
    const solver = new ShallowWaterSolver(options.id);
    // Initial storage and the first pose use the same precision as the rigid field.
    const geometry =
      useRigidPrecision && shape.centre?.length === 2
        ? { ...shape, centre: [Math.fround(shape.centre[0]), Math.fround(shape.centre[1])] as const }
        : shape;
    solver.cylinder = new CylinderBlockage(solver.id, geometry);
    return solver;
  }

  private static async withRigidBlockage(
    shape: ShallowMovingCylinder | ShallowMovingFootprint,
    options: RigidCylinderOptions,
  ): Promise<RigidCylinderCoupling> {
    const water = await ShallowWaterSolver.withMovingBlockage(shape, options, true);
    const { rigidCylinderCoupling } = await import('./cylinder-rigid.js');
    options.signal?.throwIfAborted();
    const coupling = rigidCylinderCoupling(water, shape.bodyRow, options);
    water.cylinderCouplingRate = options.rate ?? 0;
    return coupling;
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [
        { field: SURFACE_WATER_FIELD, access: 'write' },
        { field: SURFACE_WATER_FORCING_FIELD, access: 'write' },
        { field: SURFACE_WATER_POTENTIAL_FIELD, access: 'write' },
        ...(this.runoff ? [{ field: this.runoff.field, access: 'read' as const }] : []),
        ...(this.cylinder
          ? [
              { field: this.cylinder.fields.motion, access: 'read' as const },
              { field: this.cylinder.fields.reaction, access: 'write' as const },
            ]
          : []),
        ...(this.projectedDrag
          ? [
              { field: this.projectedDrag.fields.request, access: 'read' as const },
              { field: this.projectedDrag.fields.receipt, access: 'write' as const },
              ...this.projectedDrag.mobilityFields,
            ]
          : []),
        ...(this.floodLoads?.fields ?? []),
      ],
      rate: this.level,
      stableRate: () => this.level,
      timeScale: () => this.scale,
    };
  }

  init(host: SolverHost, params: ShallowWaterParams): void {
    if (this.disposed) throw shallowError('Load a new shallow-water solver after disposing this one.');
    if (this.host) throw shallowError('Create a separate shallow-water solver before attaching another world.');
    const { bed } = params ?? ({} as ShallowWaterParams);
    if (!bed || typeof bed !== 'object' || typeof bed.sample !== 'function' || !bed.elevations)
      throw shallowError(
        "Shallow water runs over a bed: pass {bed}, the terrain's (terrain.bed of a TerrainBed) or one of its own (bedSurface).",
      );
    const shape: BedShape = {
      columns: bed.columns,
      rows: bed.rows,
      width: bed.width,
      depth: bed.depth,
      centre: bed.centre ?? [0, 0],
    };
    try {
      bedVertexCount(shape);
    } catch (cause) {
      throw shallowError(
        'Pass a bed with finite positive width and depth, integer cell counts and a finite centre.',
        cause,
      );
    }
    this.bedShape = shape;
    this.ground = bed;
    this.host = host;
    this.g = gravityMagnitude(host.gravity);
    const nx = shape.columns,
      nz = shape.rows,
      dx = shape.width / nx,
      dz = shape.depth / nz,
      count = nx * nz;
    this.nx = nx;
    this.nz = nz;
    this.x0 = shape.centre[0] - shape.width / 2;
    this.z0 = shape.centre[1] - shape.depth / 2;
    const sides = params.sides ?? {},
      side = (s: ShallowSide | undefined, name: string): ShallowSide => {
        if (s === undefined || s === 'wall' || s === 'open' || s === 'periodic') return s ?? 'wall';
        if (typeof s === 'object' && s !== null) {
          const v = 'sea' in s ? s.sea : (s as { level: unknown }).level;
          if (typeof v === 'function' || Number.isFinite(v)) return s;
        }
        throw shallowError(
          `Side ${name} is 'wall', 'open', 'periodic', {level} or {sea} with a level in metres or a function of time; got ${String(s)}.`,
        );
      };
    for (const [a, b] of [
      ['minX', 'maxX'],
      ['minZ', 'maxZ'],
    ] as const)
      if ((sides[a] === 'periodic') !== (sides[b] === 'periodic'))
        throw shallowError(
          `Sides ${a} and ${b} are periodic together or not at all; make both 'periodic', or neither.`,
        );
    this.grid = {
      nx,
      nz,
      dx,
      dz,
      bed: new Float64Array(count),
      sides: [side(sides.minX, 'minX'), side(sides.maxX, 'maxX'), side(sides.minZ, 'minZ'), side(sides.maxZ, 'maxZ')],
      g: this.g,
      x0: this.x0,
      z0: this.z0,
    };
    const {
      courant = 0.4,
      density = WATER_DENSITY,
      rate = this.cylinderCouplingRate ?? this.projectedDrag?.rate ?? this.floodLoads?.rate ?? 0,
      timeScale = 1,
    } = params;
    if (this.cylinderCouplingRate !== undefined && rate !== this.cylinderCouplingRate)
      throw new MargoError(
        'unsupported',
        'The cylinder and its rigid exchange must share a rate; use the rate passed to withRigidCylinder.',
      );
    if (this.projectedDrag && rate !== this.projectedDrag.rate)
      throw new MargoError(
        'unsupported',
        'Use the rate passed to withProjectedBodyDrag for its water solver. See https://margoengine.com/errors#hydrodynamic-loads',
      );

    if (!(timeScale > 0 && Number.isFinite(timeScale)))
      throw shallowError(
        `A time scale is a finite number of the water's seconds per world second above 0 (got ${timeScale}); pass one, or leave it unset for 1.`,
      );
    this.scale = timeScale;
    if (!(courant > 0 && courant <= 0.5))
      throw shallowError(
        `A Courant number lies in (0, 0.5], where the scheme keeps depths positive (got ${courant}); pass one.`,
      );
    if (!(density > 0 && Number.isFinite(density)))
      throw shallowError(
        `Water's density is a finite number of kg/m^3 above 0 (got ${density}); pass one, or leave it unset for 1000.`,
      );
    if (!(Number.isInteger(rate) && rate >= 0 && rate <= 7))
      throw shallowError(`A rate level is a whole number from 0 to 7 (got ${rate}); pass one.`);
    this.courant = courant;
    this.density = density;
    this.level = rate as RateLevel;
    this.floodLoads?.init(host, bed, density, rate, timeScale);
    this.rain = params.rain;
    this.wind = params.wind;
    this.fieldCellSize = params.fieldCellSize;
    if (this.fieldCellSize !== undefined && !(Number.isFinite(this.fieldCellSize) && this.fieldCellSize > 0))
      throw shallowError('Use a finite positive fieldCellSize in metres.');
    if (
      (this.rain && typeof this.rain.sample !== 'function') ||
      (this.wind && (this.wind.medium !== 'air' || typeof this.wind.sample !== 'function'))
    )
      throw shallowError('Provide a precipitation sampling field and a wind field of air.');
    this.weatherOffsets(host.cell);
    // A field is read at the world's time, its state then; it must run at the water's time scale (one that does not say
    // runs at the world's), or one storm's pressure and wind would drift apart.
    for (const [name, field] of [
      ['wind', this.wind],
      ['rain', this.rain],
    ] as const) {
      const declared = (field as { timeScale?: unknown } | undefined)?.timeScale,
        scale = typeof declared === 'number' ? declared : 1;
      if (field && scale !== this.scale)
        throw new MargoError(
          'state',
          `The water runs ${this.scale} of its seconds a world second and its ${name} field ${scale}${typeof declared === 'number' ? '' : " (it gives no timeScale, so the world's time)"}; give the ${name}'s maker the water's timeScale, or set timeScale: ${this.scale} on a ${name} written as a function of time (it is still read at the world's time t, its weather at t times ${this.scale}).`,
        );
    }
    const windDragLimit = params.windDragLimit ?? WIND_DRAG_LIMIT;
    if (!(windDragLimit > 0 && windDragLimit <= 0.01))
      throw shallowError(
        `The wind's drag coefficient limit lies in (0, 0.01] (got ${windDragLimit}); pass one, or leave it for 2.5e-3.`,
      );
    this.windDragLimit = windDragLimit;
    this.coriolis = this.rotation(params.coriolis, shape);
    this.blocks = new Float64Array(count);
    for (const building of params.buildings ?? []) {
      const { min, max, height } = building ?? ({} as ShallowBuilding);
      if (
        !(
          min?.length === 2 &&
          max?.length === 2 &&
          [...min, ...max].every(Number.isFinite) &&
          min[0] < max[0] &&
          min[1] < max[1]
        )
      )
        throw shallowError(
          'A building is a box {min: [x, z], max: [x, z], height} with min below max on both axes; pass one.',
        );
      if (!(height > 0 && Number.isFinite(height)))
        throw shallowError(`A building's height is a finite number of metres above 0 (got ${height}); pass one.`);
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
          const [x, z] = this.centreOf(i, j);
          if (x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1]) this.blocks[i + nx * j]! += height;
        }
    }
    // The bed at the start (read again every step).
    this.cellBeds(bed.elevations);
    this.roughness = new Float64Array(count);
    const roughness = params.roughness ?? (this.cylinder ? 0 : 0.03);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const [x, z] = this.centreOf(i, j),
          n = typeof roughness === 'function' ? roughness(x, z) : roughness;
        if (!(n >= 0 && Number.isFinite(n)))
          throw shallowError(`Manning's n is 0 or more, in s/m^(1/3) (got ${n} at ${x}, ${z}); pass one.`);
        this.roughness[i + nx * j] = n;
      }
    for (const inflow of params.inflows ?? []) {
      const cell = this.inflowCell(inflow.position);
      if (typeof inflow.discharge !== 'function' && !Number.isFinite(inflow.discharge))
        throw shallowError(`An inflow's discharge is m^3/s or a function of time (got ${inflow.discharge}); pass one.`);
      this.inflows.push({ cell, discharge: inflow.discharge });
    }
    this.runoffCells =
      this.runoff?.outlets.map(({ sourceCell, position }) => ({
        sourceCell,
        cell: this.inflowCell(position),
      })) ?? [];
    this.runoffWork = new Float64Array(this.runoffCells.length);
    this.runoffSpeed = new Float64Array(this.runoffCells.length);
    this.runoffSpread =
      this.runoff?.outlets.map((outlet, i) => {
        const [x, z] = outlet.direction ?? [1, 0],
          length = hypot(x, z);
        const spread = { direction: [x / length, z / length] as [number, number], width: -1, cells: [], shares: [] };
        this.spreadOutlet(spread, outlet.position, outlet.width ?? 0, this.runoffCells[i]!.cell);
        return spread;
      }) ?? [];
    this.state = host.allocate('state', count * 3 * 8, 'f64', SURFACE_WATER_LAYOUT);
    this.ledger = host.allocate('ledger', LEDGER * 8, 'f64', SURFACE_WATER_LAYOUT);
    this.published = host.allocate('published', count * 3 * 4, 'f32', SURFACE_WATER_LAYOUT);
    const [minX, maxX, minZ, maxZ] = this.grid.sides;
    this.projectedDrag?.init(host, params, [
      minX === 'periodic' && maxX === 'periodic',
      minZ === 'periodic' && maxZ === 'periodic',
    ]);
    if (this.cylinder) {
      if (
        this.scale !== 1 ||
        this.runoff ||
        this.inflows.length ||
        this.rain ||
        this.wind ||
        this.coriolis ||
        this.blocks.some((v) => v !== 0) ||
        this.roughness.some((v) => v !== 0)
      )
        throw new MargoError(
          'unsupported',
          'Cylinder cut cells use an unforced periodic channel at unit time scale; remove the bed sources or use standard shallow water.',
        );
      this.cylinder.init(host, this.grid);
    }
    this.trial = {
      state: new Float64Array(count * 3),
      ledger: new Float64Array(LEDGER),
      grid: { ...this.grid, bed: new Float64Array(count) },
    };
    this.nativeStep = this.nativeBuilds && bindShallowStep(this.nativeBuilds, count);
    this.auxiliaryState = this.bodyRegions().map((region) => ({ region, backup: new Uint8Array(region.byteLength) }));
    // The start: a level or a depth, and a velocity, at each cell centre.
    this.fill(params);
    this.validateState(this.words(), this.ledgerWords());
    this.publish();
  }

  /** Each cell's Coriolis parameter from `coriolis`, or none. */
  private rotation(coriolis: ShallowWaterParams['coriolis'], shape: BedShape): Float64Array | undefined {
    if (coriolis === undefined) return undefined;
    const { nx, nz } = this,
      f = new Float64Array(nx * nz);
    if (typeof coriolis === 'number') {
      if (!(Number.isFinite(coriolis) && Math.abs(coriolis) <= 2 * EARTH_ROTATION * 10))
        throw shallowError(
          `A Coriolis parameter is finite 1/s, at most 20 Omega (got ${coriolis}); pass one such as 1.07e-4 at 47 degrees, or {latitude}.`,
        );
      return f.fill(coriolis);
    }
    const { latitude, north = 0 } = coriolis ?? ({} as { latitude: number; north?: number });
    if (!(Math.abs(latitude) <= Math.PI / 2 && Number.isFinite(north)))
      throw shallowError(
        `A latitude lies in [-pi/2, pi/2] radians and north is finite radians (got ${latitude}, ${north}); pass them.`,
      );
    const f0 = 2 * EARTH_ROTATION * sin(latitude),
      beta = (2 * EARTH_ROTATION * cos(latitude)) / EARTH_RADIUS,
      sn = sin(north),
      cn = cos(north);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const [x, z] = this.centreOf(i, j),
          y = (x - shape.centre[0]) * sn - (z - shape.centre[1]) * cn;
        f[i + nx * j] = f0 + beta * y;
      }
    return f;
  }

  /** Optional motion and accepted reaction ports when configured with a translating cylinder. */
  get blockageFields(): ShallowBlockageFields | undefined {
    return this.cylinder?.fields;
  }

  /** Seconds of the water's time per second of world time. */
  get timeScale(): number {
    return this.scale;
  }

  /** The water's density, kg/m^3. */
  get waterDensity(): number {
    return this.density;
  }

  /** The cells on the line across the flow at `position`, `width` m long, each with its share of the outflow. */
  private spreadOutlet(
    spread: { direction: [number, number]; width: number; cells: number[]; shares: number[] },
    position: readonly [number, number],
    width: number,
    centre: number,
  ): void {
    if (width === spread.width) return;
    spread.width = width;
    const counts = new Map<number, number>(),
      step = Math.min(this.grid.dx, this.grid.dz) / 4,
      samples = Math.max(1, Math.ceil(width / step)),
      [ax, az] = [-spread.direction[1], spread.direction[0]];
    if (!(width > 0)) counts.set(centre, 1);
    else
      for (let k = 0; k < samples; k++) {
        const s = ((k + 0.5) / samples - 0.5) * width,
          x = position[0] + ax * s,
          z = position[1] + az * s,
          i = Math.floor((x - this.x0) / this.grid.dx),
          j = Math.floor((z - this.z0) / this.grid.dz);
        // The part of the line off the grid enters at the grid's edge cell.
        const cell = Math.min(this.nx - 1, Math.max(0, i)) + this.nx * Math.min(this.nz - 1, Math.max(0, j));
        counts.set(cell, (counts.get(cell) ?? 0) + 1);
      }
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    spread.cells = [...counts.keys()];
    spread.shares = spread.cells.map((cell) => counts.get(cell)! / total);
  }

  private inflowCell(position: readonly [number, number]): number {
    const [x, z] = position ?? [Number.NaN, Number.NaN];
    const { dx, dz } = this.grid;
    const i = Math.floor((x - this.x0) / dx);
    const j = Math.floor((z - this.z0) / dz);
    if (!(i >= 0 && i < this.nx && j >= 0 && j < this.nz))
      throw shallowError(`An inflow at (${x}, ${z}) lies off the water's grid; put it on the bed.`);
    return i + this.nx * j;
  }

  /** Fills the water at the start from `params` over the cells' beds. */
  private fill(params: ShallowWaterParams): void {
    const { level, depth, velocity } = params;
    if (velocity !== undefined && typeof velocity !== 'function')
      throw shallowError('Pass initial water velocity as a function returning [u, v].');
    const s = this.words(),
      { nx, nz } = this;
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const k = i + nx * j,
          [x, z] = this.centreOf(i, j),
          b = this.grid.bed[k]!,
          top = level === undefined ? undefined : typeof level === 'function' ? level(x, z) : level,
          deep = depth === undefined ? 0 : typeof depth === 'function' ? depth(x, z) : depth;
        let h = top === undefined ? deep : Math.max(0, top - b);
        if (!Number.isFinite(h) || h < 0)
          throw shallowError(`The water at (${x}, ${z}) starts ${h} m deep; pass a level or depth in finite metres.`);
        if (h <= DRY) h = 0;
        const motion = velocity && h > 0 ? velocity(x, z) : [0, 0];
        if (!(motion?.length === 2 && Number.isFinite(motion[0]) && Number.isFinite(motion[1])))
          throw shallowError('Return finite initial water velocities [u, v] in m/s.');
        const [u, v] = motion;
        s[3 * k] = h;
        s[3 * k + 1] = h * u;
        s[3 * k + 2] = h * v;
      }
  }

  private centreOf(i: number, j: number): [number, number] {
    return [this.x0 + (i + 0.5) * this.grid.dx, this.z0 + (j + 0.5) * this.grid.dz];
  }

  /** Each cell's bed, the mean over its two triangles, from vertex elevations in the bed's layout. */
  private cellBeds(elevations: ArrayLike<number>, bed = this.grid.bed): void {
    const { nx, nz } = this,
      stride = nz + 1;
    if (elevations?.length !== (nx + 1) * stride)
      throw shallowError('Supply every vertex of the unchanged shallow-water bed grid.');
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++) {
        const a = elevations[j + stride * i]!,
          b = elevations[j + 1 + stride * i]!,
          d = elevations[j + stride * (i + 1)]!,
          e = elevations[j + 1 + stride * (i + 1)]!;
        const k = i + nx * j;
        const level = (a + e + 2 * (b + d)) / 6 + this.blocks[k]!;
        if (!Number.isFinite(level))
          throw shallowError('Use finite bed elevations and building heights in local metres.');
        bed[k] = level;
      }
  }

  private words(): Float64Array {
    if (!this.host) throw shallowError('Add the shallow-water solver to a world before reading it.');
    return regionWords(this.host.memory, this.state) as Float64Array;
  }

  private ledgerWords(): Float64Array {
    if (!this.host) throw shallowError('Add the shallow-water solver to a world before reading its ledger.');
    return regionWords(this.host.memory, this.ledger) as Float64Array;
  }

  step(context: StepContext, dt: number): void {
    if (this.disposed || !this.host) throw shallowError('Add live shallow water to a world before stepping it.');
    const t0 = context.tick / rateOf(context.level);
    const span = dt * this.scale;
    if (!(dt > 0 && span > 0 && Number.isFinite(span) && Number.isFinite(t0)))
      throw shallowError('Pass a finite positive duration and time scale on a finite world tick.');
    const { state, ledger, grid } = this.trial;
    state.set(this.words());
    ledger.set(this.ledgerWords());
    this.cellBeds(this.ground.elevations, grid.bed);
    const port = this.runoff && context.inputs.get(this.runoff.field.name);
    const runoff = port && this.runoffWork;
    if (port && runoff) {
      const words = this.inputWords(port, this.runoff!.field.name, undefined);
      for (let i = 0; i < this.runoffCells.length; i++) {
        const flow = words[this.runoffCells[i]!.sourceCell]!;
        if (!(flow >= 0 && Number.isFinite(flow)))
          throw shallowError('Publish finite nonnegative runoff discharge for each mapped outlet.');
        runoff[i] = flow;
        const outlet = this.runoff!.outlets[i]!,
          speed = outlet.velocityWord === undefined ? 0 : words[outlet.velocityWord]!,
          width = outlet.widthWord === undefined ? (outlet.width ?? 0) : words[outlet.widthWord]!;
        if (!(Number.isFinite(speed) && speed >= 0) || !(Number.isFinite(width) && width >= 0))
          throw shallowError(
            'Publish a finite outflow speed and width of 0 or more for each runoff outlet that reads them.',
          );
        this.runoffSpeed[i] = speed;
        this.spreadOutlet(this.runoffSpread[i]!, outlet.position, width, this.runoffCells[i]!.cell);
      }
    }
    if (!this.cylinder) {
      this.nativeStep?.begin();
      const weather = this.weatherOffsets(context.cell);
      let elapsed = 0;
      while (elapsed < span) {
        const sub = Math.min(span - elapsed, this.substep(state));
        if (!(sub > 0 && elapsed + sub > elapsed))
          throw shallowError('Use a smaller water duration or finite resolved flow speeds for the Courant substeps.');
        this.advance(state, ledger, grid, t0 + elapsed / this.scale, sub, weather, runoff);
        elapsed += sub;
        ledger[4]! += 1;
      }
    }
    ledger[3]! += 1;

    for (const { region, backup } of this.auxiliaryState) backup.set(this.auxiliaryBytes(region));
    try {
      if (this.cylinder) {
        if (this.forcing || this.potential)
          throw new MargoError(
            'unsupported',
            'Cylinder cut cells use an unforced periodic channel. Disconnect surface forcing or use standard shallow water.',
          );
        ledger[4]! += this.cylinder.step(grid, state, context, dt, this.density, this.courant);
      }
      if (this.projectedDrag) {
        const request = this.projectedDrag.request(context);
        this.projectedDrag.settle(request, state, grid.bed, dt);
      }
      this.floodLoads?.settle(context, dt, state, grid.bed, [
        grid.sides[0] === 'periodic',
        grid.sides[2] === 'periodic',
      ]);
      this.validateState(state, ledger);
    } catch (error) {
      for (const { region, backup } of this.auxiliaryState) this.auxiliaryBytes(region).set(backup);
      throw error;
    }
    // Pure samplers can outlive arena views when another solver grows memory. Open fresh views for acceptance.
    this.words().set(state);
    this.ledgerWords().set(ledger);
    this.grid.bed.set(grid.bed);
    this.nativeStep?.accept();
  }

  private validateState(state: Float64Array, ledger: Float64Array): void {
    if (!state.every((value) => Number.isFinite(Math.fround(value))) || !ledger.every(Number.isFinite))
      throw shallowError('Reduce forcing or duration so water depth, momentum and the volume ledger stay finite.');
  }

  private auxiliaryBytes(region: Region): Uint8Array {
    return new Uint8Array((region.memory ?? this.host.memory).buffer, region.byteOffset, region.byteLength);
  }

  private weatherOffsets(cell: Cell): WeatherOffset {
    const offset = (field: Wind | Precipitation | undefined): Cell => {
      if (!field) return ORIGIN;
      const other = field.cell;
      if (!other || other.length !== 3 || ![other[0], other[1], other[2]].every(Number.isSafeInteger))
        throw shallowError('Give each rain or wind field three signed integer origin coordinates.');
      if (cell[0] === other[0] && cell[1] === other[1] && cell[2] === other[2]) return ORIGIN;
      const size = this.fieldCellSize;
      if (size === undefined)
        throw shallowError('Set fieldCellSize to sample weather from another signed origin cell.');
      const delta: Cell = [(cell[0] - other[0]) * size, (cell[1] - other[1]) * size, (cell[2] - other[2]) * size];
      if (!delta.every(Number.isFinite))
        throw shallowError('Use weather and water cells whose metre offset stays finite.');
      return delta;
    };
    return { rain: offset(this.rain), wind: offset(this.wind) };
  }

  /** The longest substep the Courant bound allows over the wet cells. */
  private substep(s: Float64Array): number {
    const { nx, nz } = this,
      { dx, dz, g } = this.grid;
    let fastest = 0;
    for (let k = 0; k < nx * nz; k++) {
      const h = s[3 * k]!;
      if (h <= DRY) continue;
      const c = Math.sqrt(g * h),
        u = Math.abs(velocityOf(h, s[3 * k + 1]!)) + c,
        v = Math.abs(velocityOf(h, s[3 * k + 2]!)) + c,
        rate = u / dx + v / dz;
      if (rate > fastest) fastest = rate;
    }
    return fastest > 0 ? this.courant / fastest : Number.POSITIVE_INFINITY;
  }

  /** One substep of `dt` of the water's time from world time `t`: SSP Runge-Kutta 2, friction and the sources. */
  private advance(
    s: Float64Array,
    ledger: Float64Array,
    grid: TrialGrid,
    t: number,
    dt: number,
    weather: WeatherOffset,
    runoff?: Float64Array,
  ): void {
    const n = this.nx * this.nz;
    const native = this.nativeStep;
    const { h, hu, hv } = native?.base ?? { h: new Float64Array(n), hu: new Float64Array(n), hv: new Float64Array(n) };
    for (let k = 0; k < n; k++) {
      h[k] = s[3 * k]!;
      hu[k] = s[3 * k + 1]!;
      hv[k] = s[3 * k + 2]!;
    }
    const r0 = this.rates(grid, h, hu, hv, t, weather, runoff, native?.rates);
    const {
      h: h1,
      hu: hu1,
      hv: hv1,
    } = native?.predictor ?? { h: new Float64Array(n), hu: new Float64Array(n), hv: new Float64Array(n) };
    if (native) native.predict(dt);
    else
      for (let k = 0; k < n; k++) {
        h1[k] = h[k]! + dt * r0.h[k]!;
        hu1[k] = hu[k]! + dt * r0.hu[k]!;
        hv1[k] = hv[k]! + dt * r0.hv[k]!;
      }
    this.settle(h1, hu1, hv1, dt);
    const r1 = this.rates(grid, h1, hu1, hv1, t + dt / this.scale, weather, runoff, native?.rates);
    if (native) native.correct(dt);
    else
      for (let k = 0; k < n; k++) {
        h[k] = 0.5 * (h[k]! + h1[k]! + dt * r1.h[k]!);
        hu[k] = 0.5 * (hu[k]! + hu1[k]! + dt * r1.hu[k]!);
        hv[k] = 0.5 * (hv[k]! + hv1[k]! + dt * r1.hv[k]!);
      }
    this.settle(h, hu, hv, dt / 2);
    // The Earth's rotation turns the momentum by f dt: d(u, w)/dt = f (-w, u) with x east and z south, exactly.
    const f = this.coriolis;
    if (f)
      for (let k = 0; k < n; k++) {
        if (!(h[k]! > DRY)) continue;
        const angle = f[k]! * dt,
          c = cos(angle),
          sn = sin(angle),
          a = hu[k]!,
          b = hv[k]!;
        hu[k] = a * c - b * sn;
        hv[k] = a * sn + b * c;
      }
    // The ledger: the step's in and out, as the two stages weigh them.
    ledger[0]! += 0.5 * dt * (r0.inflow + r1.inflow);
    ledger[1]! += 0.5 * dt * (r0.rain + r1.rain);
    ledger[2]! += 0.5 * dt * (r0.out + r1.out);
    for (let k = 0; k < n; k++) {
      s[3 * k] = h[k]!;
      s[3 * k + 1] = hu[k]!;
      s[3 * k + 2] = hv[k]!;
    }
    this.validateState(s, ledger);
  }

  /** The grid the reconstruction sees: the bed raised by the forcing potential, or the bed itself. */
  private forcedGrid(grid: TrialGrid): ShallowGrid {
    const potential = this.potential;
    if (!potential) return grid;
    if (!this.forced) this.forced = { ...grid, bed: new Float64Array(grid.bed.length) };
    const bed = this.forced.bed;
    for (let k = 0; k < bed.length; k++) {
      const raised = grid.bed[k]! + potential[k]!;
      if (!Number.isFinite(raised)) throw shallowError('Reduce the finite shallow-water potential over this bed.');
      bed[k] = raised;
    }
    return this.forced;
  }

  /**
   * dU/dt and the volumes per second the inflows and rain add and the sides take, at world time `t`: the sides and inflows at
   * the water's time, `t` times the time scale, the rain and the wind at `t`.
   */
  private rates(
    grid: TrialGrid,
    h: Float64Array,
    hu: Float64Array,
    hv: Float64Array,
    t: number,
    weather: WeatherOffset,
    runoff?: Float64Array,
    reuse?: ShallowStepColumns,
  ): { h: Float64Array; hu: Float64Array; hv: Float64Array; inflow: number; rain: number; out: number } {
    const n = h.length;
    const {
      h: rh,
      hu: rhu,
      hv: rhv,
    } = reuse ?? { h: new Float64Array(n), hu: new Float64Array(n), hv: new Float64Array(n) };
    if (reuse) {
      rh.fill(0);
      rhu.fill(0);
      rhv.fill(0);
    }
    const own = t * this.scale,
      out = shallowRates(this.forcedGrid(grid), h, hu, hv, own, rh, rhu, rhv),
      area = this.grid.dx * this.grid.dz;
    let inflow = 0,
      rain = 0;
    for (const { cell, discharge } of this.inflows) {
      const q = typeof discharge === 'function' ? discharge(own) : discharge;
      if (!Number.isFinite(q)) throw shallowError(`An inflow's discharge at ${own} s is ${q}; return m^3/s.`);
      rh[cell]! += q / area;
      inflow += q;
    }
    const forcing = this.forcing;
    if (forcing)
      for (let k = 0; k < n; k++)
        if (h[k]! > DRY) {
          rhu[k]! += forcing[FORCING_WORDS * k]!;
          rhv[k]! += forcing[FORCING_WORDS * k + 1]!;
        }
    if (runoff)
      for (let i = 0; i < this.runoffCells.length; i++) {
        const q = runoff[i]!,
          { cells, shares, direction } = this.runoffSpread[i]!,
          // The momentum the outflow brings: Q u along its direction.
          push = q * this.runoffSpeed[i]!;
        for (let k = 0; k < cells.length; k++) {
          const cell = cells[k]!,
            share = shares[k]! / area;
          rh[cell]! += q * share;
          rhu[cell]! += push * direction[0] * share;
          rhv[cell]! += push * direction[1] * share;
        }
        inflow += q;
      }
    if (this.rain || this.wind) {
      const { nx, nz } = this;
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
          const k = i + nx * j,
            [x, z] = this.centreOf(i, j),
            b = grid.bed[k]!;
          if (this.rain) {
            const [dx, dy, dz] = weather.rain;
            const rate = this.rain.sample(x + dx, b + dy, z + dz, t)?.rain?.rate;
            if (!(rate >= 0 && Number.isFinite(rate)))
              throw shallowError('Return a finite nonnegative liquid rain rate in mm/h at every wet or dry cell.');
            const r = rate / 3.6e6;
            rh[k]! += r;
            rain += r * area;
          }
          if (this.wind && h[k]! > DRY) {
            const [dx, dy, dz] = weather.wind;
            const air = this.wind.sample(x + dx, b + h[k]! + 10 + dy, z + dz, t, this.flowSample);
            const velocity = air?.velocity;
            const density = air?.density === 0 ? AIR_DENSITY : air?.density;
            if (
              !(
                velocity?.length === 3 &&
                [velocity[0], velocity[1], velocity[2]].every(Number.isFinite) &&
                density > 0 &&
                Number.isFinite(density)
              )
            )
              throw shallowError(
                'Return finite wind velocity and positive air density, or zero density for standard air.',
              );
            const u = velocity[0] - velocityOf(h[k]!, hu[k]!),
              w = velocity[2] - velocityOf(h[k]!, hv[k]!),
              speed = Math.sqrt(u * u + w * w),
              // Garratt (1977): C_D = (0.75 + 0.067 U10) 1e-3, fitted to 21 m/s; above, the sea's roughness saturates and
              // C_D with it (Donelan et al. 2004: 2.5e-3 from 33 m/s in the laboratory; Powell et al. 2003, 2.6e-3 near 35 m/s).
              cd = Math.min((0.75 + 0.067 * speed) * 1e-3, this.windDragLimit),
              k2 = (density * cd * speed) / this.density;
            rhu[k]! += k2 * u;
            rhv[k]! += k2 * w;
          }
        }
    }
    return { h: rh, hu: rhu, hv: rhv, inflow, rain, out };
  }

  /**
   * Manning's friction over `dt` and the dry cells' momentum. With waves the momentum is Lagrangian: the friction acts on the
   * Eulerian part, h (u - u_S), stirred by the waves' orbital velocity, and the Stokes drift is carried on.
   */
  private settle(h: Float64Array, hu: Float64Array, hv: Float64Array, dt: number): void {
    const out = new Float64Array(2),
      g = this.grid.g,
      forcing = this.forcing;
    for (let k = 0; k < h.length; k++) {
      // The scheme keeps depths at or above 0 under the Courant bound; what rounding leaves below it is no water.
      if (h[k]! < 0) h[k] = 0;
      if (forcing && h[k]! > DRY) {
        const at = FORCING_WORDS * k,
          dx = h[k]! * forcing[at + 2]!,
          dz = h[k]! * forcing[at + 3]!;
        manning(g, this.roughness[k]!, h[k]!, hu[k]! - dx, hv[k]! - dz, dt, out, forcing[at + 4]!);
        hu[k] = out[0]! + dx;
        hv[k] = out[1]! + dz;
        continue;
      }
      manning(g, this.roughness[k]!, h[k]!, hu[k]!, hv[k]!, dt, out);
      hu[k] = out[0]!;
      hv[k] = out[1]!;
    }
  }

  /** Writes the state rounded once to f32 into the published region. */
  private publish(): void {
    const s = this.words(),
      p = regionWords(this.host.memory, this.published) as Float32Array;
    p.set(s);
    const occupied = this.cylinder?.occupiedFractions();
    if (occupied) for (let k = 0; k < occupied.length; k++) if (occupied[k] === 1) p.fill(0, 3 * k, 3 * k + 3);
  }

  /** The waves' forcing contributors summed into `surfaceWaterForcing` this tick, or none. */
  private forcing: Float64Array | undefined;

  importPorts(_tick: number): void {
    const cells = this.nx * this.nz;
    const potential = this.host.port(SURFACE_WATER_POTENTIAL_FIELD.name);
    const forcing = this.host.port(SURFACE_WATER_FORCING_FIELD.name);
    const nextPotential = potential && this.inputWords(potential, SURFACE_WATER_POTENTIAL_FIELD.name, cells);
    const nextForcing = forcing && this.inputWords(forcing, SURFACE_WATER_FORCING_FIELD.name, cells * FORCING_WORDS);
    if (
      (nextPotential && !nextPotential.every(Number.isFinite)) ||
      (nextForcing &&
        !nextForcing.every((value, i) => Number.isFinite(value) && (i % FORCING_WORDS !== 4 || value >= 0)))
    )
      throw shallowError('Supply finite surface forcing and potential, with nonnegative orbital speed.');
    // Own both sums before any later solver can grow or reuse their memory.
    this.potential = this.copyInput(nextPotential, this.potential);
    this.forcing = this.copyInput(nextForcing, this.forcing);
  }

  private copyInput(words: Float64Array | undefined, target: Float64Array | undefined): Float64Array | undefined {
    if (!words) return undefined;
    const destination = target ?? new Float64Array(words.length);
    destination.set(words);
    return destination;
  }

  private inputWords(port: Port, name: string, count: number | undefined): Float64Array {
    const { region, cell } = port;
    const memory = region?.memory ?? this.host.memory;
    if (
      port.field !== name ||
      region?.layout !== 1 ||
      region.type !== 'f64' ||
      !Number.isSafeInteger(region.byteOffset) ||
      region.byteOffset < 0 ||
      region.byteOffset % F64 ||
      !Number.isSafeInteger(region.byteLength) ||
      region.byteLength < 0 ||
      region.byteLength % F64 ||
      !(memory instanceof WebAssembly.Memory) ||
      region.byteOffset + region.byteLength > memory.buffer.byteLength ||
      (count !== undefined && region.byteLength / F64 !== count)
    )
      throw shallowError(
        'Publish aligned layout-1 f64 rows on the required shallow-water grid in their owning memory.',
      );
    if (
      !cell ||
      cell.length !== 3 ||
      ![cell[0], cell[1], cell[2]].every(Number.isSafeInteger) ||
      (count !== undefined && this.host.cell.some((value, i) => value !== cell[i]))
    )
      throw shallowError('Use signed origin coordinates and put dense forcing in the shallow-water cell.');
    return regionWords(memory, region) as Float64Array;
  }

  exportPorts(tick: number): readonly Port[] {
    this.publish();
    const cell = this.host.cell;
    const water = { field: SURFACE_WATER_FIELD.name, region: this.published, tick, cell };
    if (this.cylinder) return [water, this.cylinder.reaction(tick, cell)];
    if (this.floodLoads) return [water, ...this.floodLoads.exportPorts(tick, cell)];
    return this.projectedDrag ? [water, this.projectedDrag.receipt(tick, cell)] : [water];
  }

  stateRegions(): readonly Region[] {
    return [this.state, this.ledger, ...this.bodyRegions()];
  }

  private bodyRegions(): readonly Region[] {
    return [
      ...(this.cylinder?.states() ?? []),
      ...(this.projectedDrag?.stateRegions() ?? []),
      ...(this.floodLoads?.stateRegions() ?? []),
    ];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** The water at (x, z) m: depth, surface and depth-averaged velocity of the cell it is in (dry: depth 0). */
  sample(x: number, z: number, out: WaterSample = { depth: 0, surface: 0, velocity: [0, 0] }): WaterSample {
    const s = this.words(),
      { nx, nz } = this,
      i = Math.min(nx - 1, Math.max(0, Math.floor((x - this.x0) / this.grid.dx))),
      j = Math.min(nz - 1, Math.max(0, Math.floor((z - this.z0) / this.grid.dz))),
      k = i + nx * j,
      h = this.cylinder?.occupiedFractions()[k] === 1 ? 0 : s[3 * k]!;
    out.depth = h;
    out.surface = this.grid.bed[k]! + h;
    out.velocity[0] = velocityOf(h, s[3 * k + 1]!);
    out.velocity[1] = velocityOf(h, s[3 * k + 2]!);
    return out;
  }

  /** The grid the water lies on: the bed's cells (columns along x, rows along z), its size and its centre. */
  get shape(): BedShape {
    if (!this.host)
      throw shallowError('This shallow water is not in a world yet; add it with world.add(water, {bed}) first.');
    return this.bedShape;
  }

  /** The water's volume, m^3. */
  volume(): number {
    const s = this.words();
    if (this.cylinder) return this.cylinder.volume(s, this.grid.dx * this.grid.dz);
    let v = 0;
    for (let k = 0; k < this.nx * this.nz; k++) v += s[3 * k]!;
    return v * this.grid.dx * this.grid.dz;
  }

  /** The work done since the start: the steps taken and the Courant substeps within them (a deterministic count). */
  get work(): { steps: number; substeps: number } {
    const l = this.ledgerWords();
    return { steps: l[3]!, substeps: l[4]! };
  }

  /** The water that came in by the inflows and by rain and that left over the sides since the start, m^3. */
  get budget(): { inflow: number; rain: number; out: number } {
    const l = this.ledgerWords();
    return { inflow: l[0]!, rain: l[1]!, out: l[2]! };
  }

  /**
   * The water as a flow field: depth-averaged velocity below its surface, still air above (for tracers and bodies). It
   * carries the water's `timeScale`, and a solver at another scale is refused it.
   */
  get flow(): FlowField & { readonly timeScale: number } {
    const water = this;
    return {
      medium: 'water',
      get cell() {
        return water.host?.cell ?? ORIGIN;
      },
      timeScale: this.scale,
      sample: (x, y, z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) => {
        const w = this.sample(x, z);
        const under = w.depth > DRY && y <= w.surface;
        out.velocity[0] = under ? w.velocity[0] : 0;
        out.velocity[1] = 0;
        out.velocity[2] = under ? w.velocity[1] : 0;
        out.density = under ? this.density : 0;
        out.temperature = 288.15;
        return out;
      },
    };
  }
}
