import { MargoError } from '@margoengine/math/errors';
import type { NativePhasePool } from '../native-phase-pool.js';
import { isShared, regionWords } from '../world/memory.js';
import {
  rateOf,
  type FieldDescriptor,
  type Port,
  type RateLevel,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import {
  BRAKE,
  carFrequency,
  carOf,
  carRow,
  COUPLER,
  DISTANCE,
  DRIVE,
  initCar,
  readCar,
  SPEED,
  stepCar,
  type Car,
  type RailCarSpec,
  type RailCarState,
} from './car.js';
import { railNumber } from './contact.js';
import type { RailBake, RailBakeOptions } from './bake.js';
import { followSchedule, makePlan, planSchedule, type Plan, type RailFinding, type RailSchedule } from './scheduled.js';
import { bindWireKernel, loadWireKernel, type RailWireWorkCounts } from './kernel.js';
import {
  makeWire,
  readPantograph,
  readWire,
  stepWire,
  type PantographReading,
  type RailWireReading,
  type RailWireSpec,
  type Wire,
} from './wire.js';

export { railCreepForce, type RailAdhesion, type RailCreep } from './contact.js';
export {
  RailTrack,
  railTrack,
  railTrackAtSwitches,
  type RailFrame,
  type RailPoint,
  type RailSample,
  type RailSection,
  type RailStation,
  type RailStructure,
  type RailTrackOptions,
} from './track.js';
export {
  RailRun,
  RailTimetable,
  readRailSchedule,
  type RailRunOptions,
  type RailScheduleFile,
  type RailScheduleJSON,
  type RailScheduleRunJSON,
  type RailSpeedChange,
} from './schedule.js';
export type { RailFinding, RailFindingCode, RailSchedule } from './scheduled.js';
export type { RailBake, RailBakeOptions } from './bake.js';
export { RAIL_EXAMPLE_CAR, RAIL_GAUGES, RAIL_HEAD_OFFSET } from './car.js';
export type { RailAxleSpec, RailBogieSpec, RailCarSpec, RailCarState, RailGauge, RailWheelset } from './car.js';
export type { RailWireWorkCounts, RailWireWorkerWork } from './kernel.js';
export {
  readRailSpec,
  RAIL_SPEC_VALUES,
  RAIL_BOUNCE_BAND,
  type RailSpec,
  type RailSpecError,
  type RailSpecFile,
  type RailSpecKind,
  type RailSpecSource,
  type RailSpecValue,
  type RailSpecVehicle,
} from './spec.js';
export type { PantographSpec, PantographReading, RailWireReading, RailWireSpec } from './wire.js';

/**
 * Layout version of the rail car records the rail solver publishes. Layout 2: each car's record (see
 * {@link RailSolver.record}) is a 20-word header, then 6 words per bogie, then 6 per axle.
 */
export const RAIL_CAR_LAYOUT = 2;

/**
 * How two cars are coupled. Each type gives the coupler's breaking limits, from its standard:
 * - `'buffers-and-chain'` (European screw coupling and side buffers, the default): tension 850 kN, the standard screw
 *   coupling of UIC leaflet 826 (2004); compression 2000 kN, the longitudinal proof load at the buffers of EN 12663-2
 *   (2010) for wagon bodies.
 * - `'knuckle'` (AAR, North America): tension 2.891 MN, the 650,000 lbf minimum ultimate strength of an AAR Grade E
 *   knuckle (AAR Manual of Standards M-211); compression 4.448 MN, the 1,000,000 lbf squeeze load of AAR M-1001.
 * - `'link-and-pin'` (19th century): no published standard, so its slack and both limits must be given.
 */
export type RailCouplerType = 'buffers-and-chain' | 'knuckle' | 'link-and-pin';

const COUPLER_LIMITS: Record<RailCouplerType, { tension?: number; compression?: number }> = {
  'buffers-and-chain': { tension: 850e3, compression: 2e6 },
  knuckle: { tension: 650000 * 4.4482216152605, compression: 1e6 * 4.4482216152605 },
  'link-and-pin': {},
};

/** A sprung wagon connection with separate tension and buffer compression, and its breaking limits. */
export interface RailCoupler {
  readonly front: number;
  readonly rear: number;
  readonly restDistance: number;
  /** Default `'buffers-and-chain'`; sets the limits below unless they are given. */
  readonly type?: RailCouplerType;
  readonly slack?: number;
  readonly tensionStiffness?: number;
  readonly bufferStiffness?: number;
  readonly damping?: number;
  /** Most pull the coupler holds, N. Default from `type`. */
  readonly tensionLimit?: number;
  /** Most push the buffers or coupler take, N. Default from `type`. */
  readonly compressionLimit?: number;
}

/**
 * Options for the rail solver: its ID, an optional layout-1 f64 wetness field with values in [0, 1] and the
 * number of native catenary participants including the caller (default 1).
 */
export interface RailSolverOptions {
  readonly id?: string;
  /** Optional layout-1 f64 field containing relative wetness in [0, 1]. */
  readonly wetnessField?: FieldDescriptor;
  /** Native catenary participants including the caller. Defaults to 1. */
  readonly threads?: number;
}

/** What the rail solver is made from: the cars, their couplers and an optional overhead wire. */
export interface RailSolverParams {
  readonly cars: readonly RailCarSpec[];
  readonly couplers?: readonly RailCoupler[];
  readonly wire?: RailWireSpec;
  /**
   * Scheduled mode: every car's distance and speed follow this timetable exactly (each keeps its offset from the
   * timetable's distance at `at`, and its `speed` must be left out or equal the timetable's). The solver works out the
   * drive and brake effort and simulates everything else; {@link RailSolver.findings} lists what the cars cannot
   * deliver. `setControls` is refused in this mode.
   */
  readonly schedule?: RailSchedule;
}

/**
 * Controls for a rail car: normalized traction torque from -1 to 1 and normalized brake torque from 0 to 1.
 */
export interface RailControls {
  /** Normalized traction torque from -1 to 1. */
  readonly drive?: number;
  /** Normalized brake torque from 0 to 1. */
  readonly brake?: number;
}

interface Running {
  readonly host: SolverHost;
  readonly cars: readonly Car[];
  readonly region: Region;
  readonly couplers: readonly Required<RailCoupler>[];
  readonly wire?: Wire;
  readonly candidateCars: Region;
  readonly candidateWire?: Region;
  readonly rate: RateLevel;
  readonly plan?: Plan;
}

function makeCoupler(spec: RailCoupler, cars: readonly Car[]): Required<RailCoupler> {
  const front = cars[spec.front],
    rear = cars[spec.rear];
  if (!front || !rear || front === rear || front.track !== rear.track || front.distance <= rear.distance)
    throw new MargoError('state', 'Use a leading and trailing car on the same surveyed route for a coupler.');
  const type = spec.type ?? 'buffers-and-chain';
  const limits = COUPLER_LIMITS[type];
  if (!limits)
    throw new MargoError('state', "Choose a coupler type of 'buffers-and-chain', 'knuckle' or 'link-and-pin'.");
  const given = (value: number | undefined, fallback: number | undefined, what: string) => {
    if (value === undefined && fallback === undefined)
      throw new MargoError('state', `Give a ${type} coupler its ${what}; it has no standard value.`);
    return railNumber((value ?? fallback)!, `coupler ${what}`, 0);
  };
  return {
    front: spec.front,
    rear: spec.rear,
    type,
    restDistance: railNumber(spec.restDistance, 'distance between coupled car centres', Number.MIN_VALUE),
    slack: given(spec.slack, type === 'link-and-pin' ? undefined : 0.03, 'slack'),
    tensionStiffness: railNumber(spec.tensionStiffness ?? 450000, 'draft gear stiffness', 0),
    bufferStiffness: railNumber(spec.bufferStiffness ?? 820000, 'buffer stiffness', 0),
    damping: railNumber(spec.damping ?? 21000, 'coupler damping', 0),
    tensionLimit: given(spec.tensionLimit, limits.tension, 'tension limit'),
    compressionLimit: given(spec.compressionLimit, limits.compression, 'compression limit'),
  };
}

function solveCouplers(state: Running, cars: Float64Array): void {
  for (const car of state.cars) cars[car.offset + COUPLER] = 0;
  for (const spec of state.couplers) {
    const front = state.cars[spec.front]!.offset,
      rear = state.cars[spec.rear]!.offset;
    const gap = cars[front + DISTANCE]! - cars[rear + DISTANCE]! - spec.restDistance;
    const displacement = Math.max(0, Math.abs(gap) - spec.slack);
    if (displacement === 0) continue;
    const direction = Math.sign(gap);
    const stiffness = gap > 0 ? spec.tensionStiffness : spec.bufferStiffness;
    const velocity = cars[front + SPEED]! - cars[rear + SPEED]!;
    const force = direction * Math.max(0, stiffness * displacement + direction * spec.damping * velocity);
    cars[front + COUPLER] = cars[front + COUPLER]! - force;
    cars[rear + COUPLER] = cars[rear + COUPLER]! + force;
  }
}

function stableLevel(cars: readonly Car[], couplers: readonly Required<RailCoupler>[], wire?: Wire): RateLevel {
  let frequency = wire?.frequency ?? 0;
  for (const car of cars) frequency = Math.max(frequency, carFrequency(car));
  let coupling = 0;
  for (const spec of couplers) {
    const inverseMass = 1 / cars[spec.front]!.totalMass + 1 / cars[spec.rear]!.totalMass; // float division: relative mass
    coupling = Math.max(
      coupling,
      Math.sqrt(inverseMass * Math.max(spec.tensionStiffness, spec.bufferStiffness)),
      inverseMass * spec.damping,
    );
  }
  // Guard the explicit damping and symplectic spring update at dt * frequency <= 0.4.
  const required = 2.5 * Math.max(frequency, coupling);
  for (let level = 0; level <= 7; level++) if (rateOf(level as RateLevel) >= required) return level as RateLevel;
  throw new MargoError(
    'state',
    'Increase rail node spacing or reduce the configured stiffness to fit the world clock.',
  );
}

/** Sprung rail running gear, shared wheelset rotation, couplers and an optional tensioned overhead wire. */
export class RailSolver implements Solver<RailSolverParams> {
  readonly id: string;
  readonly carField: FieldDescriptor;
  readonly wireField: FieldDescriptor;
  private readonly weather?: FieldDescriptor;
  private readonly threads: number;
  private state?: Running;
  private compiled?: WebAssembly.Module;
  private pool?: NativePhasePool;
  private work?: RailWireWorkCounts;
  private disposed = false;

  constructor({ id, wetnessField }?: RailSolverOptions);
  constructor(options: RailSolverOptions = {}) {
    if (!options || typeof options !== 'object')
      throw new MargoError('state', 'Pass rail solver options as an object or omit them.');
    const { id = 'rail', wetnessField, threads = 1 } = options;
    if (typeof id !== 'string' || id.length === 0)
      throw new MargoError('state', 'Give the railway solver a nonempty ID.');
    if (wetnessField && (wetnessField.unit !== '1' || !wetnessField.name))
      throw new MargoError('state', 'Use a named dimensionless relative wetness field for rails.');
    if (threads !== 1 && threads !== 2 && threads !== 4)
      throw new MargoError('state', 'Use 1, 2 or 4 native catenary participants.');
    this.threads = threads;
    this.id = id;
    this.weather = wetnessField && { ...wetnessField };
    this.carField = { name: `${id}:cars`, kind: 'bodySet', quantity: 'railCarState', unit: 'SI', centring: 'particle' };
    this.wireField = {
      name: `${id}:wire`,
      kind: 'meshVertexSet',
      quantity: 'catenaryState',
      unit: 'SI',
      centring: 'vertex',
    };
  }

  /** Load the optional catenary kernel and helpers for the owning world's memory mode. */
  static async load(
    memory: WebAssembly.Memory,
    options?: RailSolverOptions,
    signal?: AbortSignal,
  ): Promise<RailSolver> {
    const solver = new RailSolver(options);
    if (!(memory instanceof WebAssembly.Memory))
      throw new MargoError('state', 'Pass the world memory from PhysicsWorld when loading the railway kernel.');
    if (solver.threads > 1 && !isShared(memory))
      throw new MargoError('unsupported', 'Use worldMemory(true) for railway workers or choose threads: 1.');
    solver.compiled = await loadWireKernel(memory, signal);
    if (solver.threads > 1) {
      const { createNativePhasePool } = await import('../native-phase-pool.js');
      solver.pool = await createNativePhasePool(solver.threads, {
        subject: 'Rail wire',
        phaseExport: 'rail_wire_thread_phase',
        phase: 'catenary',
        signal,
      });
    }
    return solver;
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => this.state?.rate ?? 0,
      fields: [
        { field: this.carField, access: 'write' },
        { field: this.wireField, access: 'write' },
        ...(this.weather ? [{ field: this.weather, access: 'read' as const, optional: true }] : []),
      ],
    };
  }

  init(host: SolverHost, params: RailSolverParams): void {
    if (this.disposed) throw new MargoError('disposed', 'Railway solver is disposed. Load a new solver.');
    if (this.state && this.pool)
      throw new MargoError('attached', 'Catenary workers are already bound. Load a new solver for the other world.');
    if (!Array.isArray(params?.cars) || !params.cars.length)
      throw new MargoError('state', 'Provide at least one railway car in an array.');
    if (params.wire && !this.compiled)
      throw new MargoError('state', 'Use RailSolver.load(world.memory) to simulate a contact wire.');
    if (this.threads > 1 && !params.wire)
      throw new MargoError('state', 'Configure a catenary to use railway workers or choose threads: 1.');
    const schedule = params.schedule;
    const start =
      schedule &&
      makePlan(
        schedule,
        params.cars.map((c) => c?.distance),
        [],
      );
    let words = 0;
    const cars = params.cars.map((spec) => {
      let car: Car;
      if (!start) car = carOf(spec, host.gravity, words);
      else {
        const speed = start.timetable.speed(start.at);
        if (spec?.speed !== undefined && spec.speed !== speed)
          throw new MargoError('state', "Leave a scheduled rail car's speed out or set it to the timetable's speed.");
        car = carOf({ ...spec, speed }, host.gravity, words);
      }
      words += car.words;
      return car;
    });
    const couplers = params.couplers?.map((spec) => makeCoupler(spec, cars)) ?? [];
    const plan =
      schedule &&
      makePlan(
        schedule,
        cars.map((c) => c.distance),
        couplers,
      );
    const all = new Set<string>();
    for (const { front, rear } of couplers) {
      const pair = `${front}:${rear}`;
      if (all.has(pair)) throw new MargoError('state', 'Use one coupler for each car connection.');
      all.add(pair);
    }
    const region = host.allocate('cars', words * Float64Array.BYTES_PER_ELEMENT, 'f64', RAIL_CAR_LAYOUT);
    try {
      const wire = params.wire && makeWire(host, params.wire, cars, bindWireKernel(host, this.compiled!, this.pool));
      const rate = stableLevel(cars, couplers, wire);
      const candidateCars = host.allocate('candidate-cars', region.byteLength, 'f64', RAIL_CAR_LAYOUT);
      const candidateWire = wire && host.allocate('candidate-wire', wire.region.byteLength, 'f64', wire.region.layout);
      const state = { host, cars, couplers, region, wire, rate, candidateCars, candidateWire, plan };
      const table = this.table(state);
      for (const car of cars) initCar(carRow(table, car), car);
      this.work = undefined;
      this.state = state;
    } catch (cause) {
      if (this.pool) this.dispose();
      throw cause;
    }
  }

  step(context: StepContext, dt: number): void {
    const state = this.running();
    const { host, cars, wire, candidateCars, candidateWire } = state;
    if (!(dt > 0 && dt <= 1 / rateOf(state.rate)))
      throw new MargoError(
        'state',
        'Railway interval is outside the stable range. It must be above 0 and within the rail rate, so step it on the PhysicsWorld clock.',
      );
    const source = this.weather && context.inputs.get(this.weather.name);
    if (source && (source.region.type !== 'f64' || source.region.layout !== 1))
      throw new MargoError('state', 'Use a layout-1 f64 relative wetness port for rail adhesion.');
    const water = source ? (regionWords(host.memory, source.region) as Float64Array) : undefined;
    if (water) for (const car of cars) railNumber(water[car.wetnessWord]!, 'published rail wetness', 0, 1);
    const accepted = this.table(state);
    const table = regionWords(host.memory, candidateCars) as Float64Array;
    table.set(accepted);
    const plan = state.plan;
    const rows = (i: number) => carRow(table, cars[i]!);
    // Timetable seconds at the end of this step.
    const time = plan ? plan.at + (context.tick + 1) / rateOf(context.level) : 0; // float division: tick to seconds
    if (plan) planSchedule(plan, cars, state.couplers, rows, host.gravity, time);
    else solveCouplers(state, table);
    let work: RailWireWorkCounts | undefined;
    const acceptedWire = wire && (regionWords(host.memory, wire.region) as Float64Array);
    const stagedWire = candidateWire && (regionWords(host.memory, candidateWire) as Float64Array);
    if (wire && stagedWire && acceptedWire) {
      stagedWire.set(acceptedWire);
      work = stepWire(wire, cars, candidateCars, dt, candidateWire);
    }
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]!;
      stepCar(carRow(table, car), car, host.gravity, water ? water[car.wetnessWord]! : car.wetness, dt);
    }
    if (plan) followSchedule(plan, cars, rows, (car) => (water ? water[car.wetnessWord]! : car.wetness), time);
    if (!table.every(Number.isFinite) || (stagedWire && !stagedWire.every(Number.isFinite)))
      throw new MargoError('state', 'Railway forces exceed finite range. Reduce the loads, speeds or stiffness.');
    accepted.set(table);
    if (acceptedWire && stagedWire) acceptedWire.set(stagedWire);
    this.work = work;
  }

  importPorts(_tick: number): void {}

  exportPorts(tick: number): readonly Port[] {
    const state = this.running();
    const cell = state.host.cell;
    const car = { field: this.carField.name, region: state.region, tick, cell };
    return state.wire ? [car, { field: this.wireField.name, region: state.wire.region, tick, cell }] : [car];
  }

  stateRegions(): readonly Region[] {
    const { region, wire } = this.running();
    return wire ? [region, wire.region] : [region];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** Write held controls in snapshot memory before the next world advance. */
  setControls(index: number, { drive = 0, brake = 0 }: RailControls): void {
    const state = this.running();
    this.car(state, index);
    if (state.plan)
      throw new MargoError(
        'state',
        'A scheduled rail solver sets its own drive and brake; change the timetable instead.',
      );
    const torque = railNumber(drive, 'rail drive command', -1, 1);
    const braking = railNumber(brake, 'rail brake command', 0, 1);
    const row = carRow(this.table(state), this.car(state, index));
    row[DRIVE] = torque;
    row[BRAKE] = braking;
  }

  read(index: number): RailCarState {
    const state = this.running();
    const car = this.car(state, index);
    return readCar(carRow(this.table(state), car), car);
  }

  /**
   * Where car `index`'s record lies in {@link carField}'s f64 words: its first word, its length and its bogie and axle
   * counts (layout {@link RAIL_CAR_LAYOUT}: a 20-word header, then 6 words per bogie, then 6 per axle).
   */
  record(index: number): {
    readonly offset: number;
    readonly words: number;
    readonly bogies: number;
    readonly axles: number;
  } {
    const car = this.car(this.running(), index);
    return { offset: car.offset, words: car.words, bogies: car.bogies.length, axles: car.axles.length };
  }

  /**
   * What a scheduled train could not deliver so far, oldest first: each a stretch of time, a car and a shortfall
   * (empty when the schedule can be run, and always empty without a schedule).
   */
  findings(): readonly RailFinding[] {
    return (this.running().plan?.findings ?? []).map((f) => ({ ...f }));
  }

  readWire(arclength: number): RailWireReading {
    return readWire(this.wire(), arclength);
  }

  readPantograph(index: number): PantographReading {
    return readPantograph(this.wire(), index);
  }

  /** Work performed by the last accepted wire step computed by this instance. */
  wireWorkCounts(): RailWireWorkCounts | undefined {
    this.running();
    return this.work;
  }

  /** Releases optional catenary workers after the world's final railway step. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pool?.close();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  private wire(): Wire {
    const wire = this.running().wire;
    if (!wire) throw new MargoError('state', 'Configure a contact wire before reading it.');
    return wire;
  }

  private running(): Running {
    if (this.disposed) throw new MargoError('disposed', 'Railway solver is disposed. Load a new solver.');
    if (!this.state) throw new MargoError('state', 'Add the railway solver to a PhysicsWorld first.');
    return this.state;
  }

  private table({ host, region }: Running): Float64Array {
    return regionWords(host.memory, region) as Float64Array;
  }

  private car(state: Running, index: number): Car {
    const car = state.cars[index];
    if (!Number.isSafeInteger(index) || !car) throw new MargoError('state', 'Choose a configured rail car index.');
    return car;
  }
}

/**
 * A deterministic bake of a scheduled train ({@link RailBake}): each run simulated from its own start on first read and
 * cached, so picture, sound and cameras read any car's state at any time. Loads the bake and the physics world it steps
 * on only when called.
 * @throws MargoError for a missing timetable, cars or end; reading a run the train cannot deliver throws a `failed`
 * MargoError carrying its findings.
 */
export async function loadRailBake(options: RailBakeOptions, signal?: AbortSignal): Promise<RailBake> {
  signal?.throwIfAborted();
  const { RailBake } = await import('./bake.js');
  signal?.throwIfAborted();
  return new RailBake(options);
}
