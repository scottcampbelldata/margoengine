import type { MutableVec3, Vec3 } from '@margoengine/math';
import { MargoError } from '@margoengine/math/errors';
import type { FlowField, FlowSample } from '@margoengine/math/fields';
import { cos, hypot, ln, sin } from '@margoengine/math/pinned';
import { pointMotion, pointVelocity } from '../../../shared/point-motion.js';
import {
  type Cell,
  type FieldDescriptor,
  isRateLevel,
  type Port,
  rateOf,
  type RateLevel,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import { RandomStream, solverNumber } from '../world/random.js';
import { BODIES_FIELD, BODY_IMPULSES_FIELD, BODY_WORDS as RIGID_WORDS, IMPULSE_WORDS } from '../world/solvers/rigid.js';
import { SWIM_WAKE_LAYOUT, SWIM_WAKE_WORDS } from '../life/wake.js';
import { loadSchoolKernel, schoolKernel, type SchoolKernelBuilds } from './kernel.js';

import {
  SCHOOL_INTENT_FIELD,
  SCHOOL_KINEMATICS_FIELD,
  SCHOOL_LAYOUT,
  SCHOOL_PREDATORS_FIELD,
  SCHOOL_WAKE_FIELD,
} from './ports.js';

const BODY_WORDS = 6;
const INTENT_WORDS = 3;
const MEDIUM_WORDS = 4;
const ORIGIN: Cell = [0, 0, 0];

/** A member or predator positioned within the origin cell. Velocity is in world axes. */
export interface SchoolBody {
  readonly position: Vec3;
  readonly velocity: Vec3;
}

/** A member's starting state and, in point-mass mode, its locomotion parameters. */
export interface SchoolMember extends SchoolBody {
  /** Inertial mass, kg (default 1). */
  readonly mass?: number;
  /** Drag coefficient times the reference area, m² (default 0). */
  readonly dragArea?: number;
  /** Peak thrust, N (default 1). */
  readonly maxThrust?: number;
  /** Maximum lateral acceleration relative to the medium, m/s² (default 2). */
  readonly maxLateralAcceleration?: number;
  /** Minimum local radius of a propulsive turn, m (default 0.2). */
  readonly minimumTurnRadius?: number;
}

/** School settings, declared before the solver is added to the world. */
export interface SchoolOptions {
  /** Unique solver id (default 'school'). */
  readonly id?: string;
  /** 60 * 2^level ticks per second (default 0). */
  readonly level?: RateLevel;
  /** 'point-mass' simulates locomotion. 'intent' reads the kinematics port and leaves locomotion to the body solver. */
  readonly mode?: 'point-mass' | 'intent';
  /** Declare and use the predators port instead of the static state in params (default false). */
  readonly readPredators?: boolean;
  /** Override registry field names when several groups have their own ports. */
  readonly fields?: {
    readonly intent?: string;
    readonly kinematics?: string;
    readonly predators?: string;
  };
  /**
   * Read the rigid `bodies` port so members steer around the bodies named in `params.obstacles` (default false). A
   * point-mass school also meets them: a member inside a body's sphere takes a plastic contact impulse and the body
   * the equal and opposite one, through `bodyImpulses`, so the pair's momentum is conserved.
   */
  readonly readBodies?: boolean;
  /**
   * Publish `SCHOOL_WAKE_FIELD`, the impulse each point-mass member's thrust and drag put into the medium every tick
   * (default false), so the medium's momentum balances the school's. Point-mass mode only.
   */
  readonly writeWake?: boolean;
  /** Registry name of the wake port when several schools publish one (default `schoolWakeImpulse`). */
  readonly wakeField?: string;
  /**
   * Threads that share the members' neighbour queries, 1 to 8 (default 1). Above 1 needs shared world memory (Node,
   * or a cross-origin isolated page); every count gives the same bits. Dispose the solver to stop its workers.
   */
  readonly threads?: number;
  /** Cancellation for loading and compiling the optional Wasm asset. */
  readonly signal?: AbortSignal;
}

/**
 * A placed event: from `time` for `duration` seconds, members within `radius` of `position` add a pull toward it
 * (a target, positive `weight`) or a push away from it (a startle, negative `weight`) to their social direction. It
 * steers the intent only, so thrust, drag and the turn limits still bound the motion.
 */
export interface SchoolEvent {
  /** Simulation time at which it starts, seconds. */
  readonly time: number;
  /** How long it lasts, seconds (default Infinity). */
  readonly duration?: number;
  /** Centre, in the school's origin cell, m. */
  readonly position: Vec3;
  /** Members inside this distance respond, m. */
  readonly radius: number;
  /**
   * Strength against a social direction of length 1 (default 1): positive toward the centre, negative away. It falls
   * linearly to 0 at `radius`.
   */
  readonly weight?: number;
}

/**
 * A rigid body members keep clear of: the sphere of `radius` about its centre of mass in the `bodies` port (a hull, a
 * diver, a rock). Members inside `radius + margin` turn away, harder the deeper they are.
 */
export interface SchoolObstacle {
  /** The body's row in the `bodies` port (`body.row` of a `Physics` body). */
  readonly body: number;
  /** Radius of the sphere members keep out of, m. */
  readonly radius: number;
  /** Width of the shell outside the sphere in which members turn away, m (default the repulsion radius). */
  readonly margin?: number;
  /** Turn strength at the sphere against a social direction of length 1 (default 1). */
  readonly strength?: number;
}

/** Initial rows and rules. Distances are in metres, speeds in m/s. */
export interface SchoolParams {
  readonly members: readonly SchoolMember[];
  /** Predators of constant velocity, initialized at the time the solver is added. */
  readonly predators?: readonly SchoolBody[];
  /** Number of predator rows on the optional port (default 0). */
  readonly predatorCount?: number;
  /** Priority repulsion inside this radius (default 0.5). */
  readonly repulsionRadius?: number;
  /** Heading alignment between the repulsion and orientation radii (default 2). */
  readonly orientationRadius?: number;
  /** Cohesion outside the orientation radius out to this sensing radius (default 6). */
  readonly attractionRadius?: number;
  /**
   * Topological neighbours: the most social neighbours a member ranks, nearest first by distance and then row, inside
   * the sensing radius (default 7, the six to seven neighbours a starling interacts with whatever their distance,
   * Ballerini et al. 2008). Pass the member count for the metric zones of Couzin et al. (2002).
   */
  readonly neighbours?: number;
  /** Cosine of the half-angle of the field of view for social neighbours (default -1, full view). */
  readonly visionDot?: number;
  /** Escape when predicted closest distance is below this radius (default 2). */
  readonly predatorRadius?: number;
  /** Time ahead searched for a predator encounter, seconds (default 1). */
  readonly predictionSeconds?: number;
  /** Desired cruise speed relative to the medium (default 1). */
  readonly cruiseSpeed?: number;
  /** Velocity response time for the thrust controller in seconds (default 0.5). */
  readonly responseSeconds?: number;
  /** Local medium used for orientation and field of view. Point-mass dynamics also read its drag and velocity. */
  readonly flow?: FlowField;
  /** Fallback medium density, kg/m³, if flow is absent (default 1.225). */
  readonly density?: number;
  /** Must match the world when a flow/port has another origin cell. Defaults to 4096 m. */
  readonly cellSize?: number;
  /**
   * Standard deviation, in radians from 0 to pi, of each tangent component of a random deflection of every member's
   * direction each tick (default 0, none): the spherically wrapped Gaussian of Couzin et al. (2002), who use 0.05.
   */
  readonly noise?: number;
  /**
   * Seed of the noise, a whole number from 0 to 4294967295 (default: the world's seed). The numbers are a pure
   * function of the seed, the solver id, the tick and the member row, so a seek, a restore or another frame rate
   * replays them.
   */
  readonly seed?: number;
  /** Placed events that steer members toward or away from a point for a time (default none). */
  readonly events?: readonly SchoolEvent[];
  /** Rigid bodies the members keep clear of, read live from the `bodies` port; needs `readBodies` (default none). */
  readonly obstacles?: readonly SchoolObstacle[];
}

/** Deterministic work counts of a school's most recent step: the same inputs give the same counts on every host. */
export interface SchoolWork {
  /** Members stepped. */
  members: number;
  /** Threads that shared the step. */
  threads: number;
  /** Distances measured against candidates of the neighbour grid (each member looks in its own and adjoining bins). */
  candidates: number;
  /** Neighbours kept after the sensing radius, the field of view and the rank limit. */
  ranked: number;
}

/** A copied member reading. Vectors can be reused across reads. */
export interface SchoolReading {
  position: MutableVec3;
  velocity: MutableVec3;
  intent: MutableVec3;
}

// The largest and the smallest positive magnitude a setting takes, in its SI unit (README, "Ranges and errors").
// Inside them no product of the step leaves the f64 range, which the extremes test steps through.
const LARGEST = 1e12;
const SMALLEST = 1e-9;

/** An input outside the documented range: a coded error whose message names the value and the fix. */
function refuse(message: string): MargoError {
  return new MargoError('unsupported', message + ' See https://margoengine.com/errors#physics-schooling');
}

function nonnegative(value: number, name: string): number {
  if (!(value >= 0 && value <= LARGEST))
    throw refuse(name + ' must be from 0 to 1e12 in SI units (got ' + value + '); pass a value in that range.');
  return value;
}

function positive(value: number, name: string): number {
  if (!(value >= SMALLEST && value <= LARGEST))
    throw refuse(name + ' must be from 1e-9 to 1e12 in SI units (got ' + value + '); pass a value in that range.');
  return value;
}

/** A lateral acceleration limit: 0 to 1e12 m/s², or Infinity for none. */
function lateral(value: number): number {
  return value === Infinity ? value : nonnegative(value, 'maxLateralAcceleration');
}

function count(value: number, name: string, minimum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > 0xffff_ffff)
    throw refuse(name + ' must be a row count at least ' + minimum + ' and fit in a Wasm index.');
  return value;
}

function writeBody(array: Float64Array, index: number, body: SchoolBody): void {
  const { position, velocity } = body;
  if (
    !position ||
    position.length !== 3 ||
    ![...position].every((x) => Number.isFinite(Math.fround(x))) ||
    !velocity ||
    velocity.length !== 3 ||
    ![...velocity].every((x) => Number.isFinite(Math.fround(x)))
  )
    throw refuse('School bodies need finite position and velocity triples in simulation units.');
  array.set(position, index);
  array.set(velocity, index + 3);
}

function words(host: SolverHost, region: Region): Float64Array {
  return new Float64Array((region.memory ?? host.memory).buffer, region.byteOffset, region.byteLength / 8);
}

function readRows(
  host: SolverHost,
  port: Port | undefined,
  rows: Float64Array,
  cell: Cell,
  cellSize: number,
  field: FieldDescriptor,
): void {
  if (!port) throw new MargoError('state', 'Connect a writer for ' + field.name + ' before stepping the school.');
  if (port.region.type !== 'f64' || port.region.layout !== SCHOOL_LAYOUT || port.region.byteLength !== rows.byteLength)
    throw refuse(field.name + ' needs SCHOOL_LAYOUT and exactly one six-f64 row per configured body.');
  const source = words(host, port.region);
  const tx = (port.cell[0] - cell[0]) * cellSize;
  const ty = (port.cell[1] - cell[1]) * cellSize;
  const tz = (port.cell[2] - cell[2]) * cellSize;
  rows.set(source);
  for (let j = 0; j < rows.length; j += BODY_WORDS) {
    rows[j]! += tx;
    rows[j + 1]! += ty;
    rows[j + 2]! += tz;
    for (let k = 0; k < BODY_WORDS; k++)
      if (!Number.isFinite(Math.fround(rows[j + k]!)))
        throw refuse(field.name + ' must provide finite body rows in simulation units.');
  }
}

/** Collective animal motion with local sensing, predictive predator avoidance and optional SI point-mass dynamics. */
export class SchoolSolver implements Solver<SchoolParams>, Disposable {
  private host: SolverHost | undefined;
  private stepKernel: ReturnType<typeof schoolKernel> | undefined;
  private readonly fields: {
    intent: FieldDescriptor;
    kinematics: FieldDescriptor;
    predators: FieldDescriptor;
    wake: FieldDescriptor;
  };
  private readonly options: Required<
    Pick<SchoolOptions, 'id' | 'level' | 'mode' | 'readPredators' | 'readBodies' | 'writeWake'>
  >;
  private obstacles: Required<SchoolObstacle>[] = [];
  private wake: Region | undefined;
  private impulses: Region | undefined;
  private readonly before: MutableVec3 = [0, 0, 0];
  private motion: Region | undefined;
  private intent: Region | undefined;
  private predatorState: Region | undefined;
  private nextMotion: Region | undefined;
  private nextIntent: Region | undefined;
  private nextPredators: Region | undefined;
  private nextMedium: Region | undefined;
  private counts: Region | undefined;
  private schoolSize = 0;
  private predatorSize = 0;
  private rules: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
  private response = 0.5;
  private cruiseSpeed = 1;
  private density = 1.225;
  private cellSize = 4096;
  private flow: FlowField | undefined;
  private dynamics: {
    settings: ReturnType<typeof pointMotion>;
    thrust: number;
    area: number;
  }[] = [];
  private readonly flowSample: FlowSample = {
    velocity: [0, 0, 0],
    density: 0,
    temperature: 0,
  };
  private readonly force: MutableVec3 = [0, 0, 0];
  private readonly velocity: MutableVec3 = [0, 0, 0];
  private readonly ambient: MutableVec3 = [0, 0, 0];
  private noise = 0;
  private seed: number | undefined;
  private random: RandomStream | undefined;
  private readonly draw: [number, number] = [0, 0];
  private events: Required<SchoolEvent>[] = [];
  private readonly reading: SchoolReading = {
    position: [0, 0, 0],
    velocity: [0, 0, 0],
    intent: [0, 0, 0],
  };
  private readonly basis: number[] = new Array<number>(16).fill(0);

  private constructor(
    private readonly modules: SchoolKernelBuilds,
    options: SchoolOptions,
  ) {
    const {
      id = 'school',
      level = 0,
      mode = 'point-mass',
      readPredators = false,
      readBodies = false,
      writeWake = false,
      fields,
    } = options;
    if (!isRateLevel(level) || (mode !== 'point-mass' && mode !== 'intent'))
      throw refuse('Use rate level 0–7 and mode point-mass or intent for a school.');
    if (writeWake && mode !== 'point-mass')
      throw refuse('writeWake needs mode point-mass; in intent mode the body solver owns the momentum.');
    this.options = { id, level, mode, readPredators, readBodies, writeWake };
    this.fields = {
      intent: fields?.intent === undefined ? SCHOOL_INTENT_FIELD : { ...SCHOOL_INTENT_FIELD, name: fields.intent },
      kinematics:
        fields?.kinematics === undefined
          ? SCHOOL_KINEMATICS_FIELD
          : { ...SCHOOL_KINEMATICS_FIELD, name: fields.kinematics },
      predators:
        fields?.predators === undefined
          ? SCHOOL_PREDATORS_FIELD
          : { ...SCHOOL_PREDATORS_FIELD, name: fields.predators },
      wake: options.wakeField === undefined ? SCHOOL_WAKE_FIELD : { ...SCHOOL_WAKE_FIELD, name: options.wakeField },
    };
  }

  /** Loads the optional Wasm and creates a solver. Add it to a PhysicsWorld with SchoolParams. */
  static async load(options: SchoolOptions = {}): Promise<SchoolSolver> {
    return new SchoolSolver(await loadSchoolKernel(options.signal, options.threads ?? 1), options);
  }

  /** Stops the helper workers of a threaded school; a one-thread school holds none. */
  [Symbol.dispose](): void {
    this.modules.pool?.close();
  }

  describe(): SolverDescription {
    const { id, level, mode, readPredators, readBodies, writeWake } = this.options;
    return {
      id,
      rate: level,
      stableRate: () => level,
      fields: [
        { field: this.fields.intent, access: 'write' },
        ...(mode === 'intent' ? [{ field: this.fields.kinematics, access: 'read' as const }] : []),
        ...(readPredators ? [{ field: this.fields.predators, access: 'read' as const }] : []),
        ...(readBodies ? [{ field: BODIES_FIELD, access: 'read' as const }] : []),
        ...(readBodies && mode === 'point-mass' ? [{ field: BODY_IMPULSES_FIELD, access: 'accumulate' as const }] : []),
        ...(writeWake ? [{ field: this.fields.wake, access: 'write' as const }] : []),
      ],
    };
  }

  init(host: SolverHost, params: SchoolParams): void {
    if (this.host) throw new MargoError('state', 'This school already belongs to a world. Load another instance.');
    const { members, predators = [], flow } = params;
    if (!Array.isArray(members) || members.length === 0)
      throw refuse('A school needs at least one member position and velocity.');
    if (!Array.isArray(predators) || (this.options.readPredators && predators.length !== 0))
      throw refuse('Provide constant-velocity predators in params or read the predator port.');
    if (
      flow &&
      (typeof flow.sample !== 'function' ||
        !flow.cell ||
        flow.cell.length !== 3 ||
        !flow.cell.every(Number.isSafeInteger))
    )
      throw refuse('The school flow must implement the FlowField sampling and cell contract.');

    const repulsion = nonnegative(params.repulsionRadius ?? 0.5, 'repulsionRadius');
    const orientation = nonnegative(params.orientationRadius ?? 2, 'orientationRadius');
    const attraction = positive(params.attractionRadius ?? 6, 'attractionRadius');
    const vision = params.visionDot ?? -1;
    if (
      repulsion > orientation ||
      orientation > attraction ||
      !(Math.fround(attraction * 2) > 0 && Number.isFinite(Math.fround(attraction * 2)))
    )
      throw refuse('Set positive attraction and nonnegative repulsion and orientation radii in ascending order.');
    if (!(Number.isFinite(vision) && vision >= -1 && vision <= 1))
      throw refuse('Set visionDot to a cosine from -1 to 1.');
    const neighbours = count(params.neighbours ?? 7, 'neighbours', 1);
    const threat = nonnegative(params.predatorRadius ?? 2, 'predatorRadius');
    const prediction = nonnegative(params.predictionSeconds ?? 1, 'predictionSeconds');
    const cellSize = positive(params.cellSize ?? 4096, 'cellSize');
    this.rules = [repulsion, orientation, attraction, vision, neighbours, threat, prediction];
    this.response = positive(params.responseSeconds ?? 0.5, 'responseSeconds');
    this.cruiseSpeed = nonnegative(params.cruiseSpeed ?? 1, 'cruiseSpeed');
    this.density = nonnegative(params.density ?? 1.225, 'density');
    this.cellSize = cellSize;
    this.flow = flow;
    const { noise = 0, seed, events = [] } = params;
    if (!(noise >= 0 && noise <= Math.PI))
      throw refuse('noise must be from 0 to pi radians (got ' + noise + '); pass a deflection in that range.');
    if (seed !== undefined && !(Number.isInteger(seed) && seed >= 0 && seed <= 0xffff_ffff))
      throw refuse('seed must be a whole number from 0 to 4294967295 (got ' + seed + '); pass one 32-bit word.');
    if (!Array.isArray(events)) throw refuse('events must be an array of placed events; pass [] for none.');
    this.noise = noise;
    this.seed = seed;
    this.events = events.map((event: SchoolEvent) => {
      const { position, weight = 1, duration = Infinity } = event;
      if (!position || position.length !== 3 || ![...position].every((x) => Number.isFinite(Math.fround(x))))
        throw refuse('A school event needs a finite position triple in simulation units.');
      if (!(Math.abs(weight) <= LARGEST))
        throw refuse('event weight must be from -1e12 to 1e12 (got ' + weight + '); pass a value in that range.');
      return {
        time: nonnegative(event.time, 'event time'),
        duration: duration === Infinity ? duration : positive(duration, 'event duration'),
        position: [position[0], position[1], position[2]],
        radius: positive(event.radius, 'event radius'),
        weight,
      };
    });
    this.schoolSize = count(members.length, 'members', 1);
    this.predatorSize = this.options.readPredators
      ? count(params.predatorCount ?? 0, 'predatorCount', 0)
      : predators.length;
    this.dynamics =
      this.options.mode === 'point-mass'
        ? members.map((member: SchoolMember) => ({
            settings: pointMotion({
              mass: positive(member.mass ?? 1, 'mass'),
              maxLateralAcceleration: lateral(member.maxLateralAcceleration ?? 2),
              minimumTurnRadius: nonnegative(member.minimumTurnRadius ?? 0.2, 'minimumTurnRadius'),
            }),
            thrust: nonnegative(member.maxThrust ?? 1, 'maxThrust'),
            area: nonnegative(member.dragArea ?? 0, 'dragArea'),
          }))
        : [];

    const bodyBytes = members.length * BODY_WORDS * 8;
    const intentBytes = members.length * INTENT_WORDS * 8;
    const predatorBytes = this.predatorSize * BODY_WORDS * 8;
    this.stepKernel = schoolKernel(this.modules, host, this.schoolSize);
    this.motion = host.allocate('school-motion', bodyBytes, 'f64', SCHOOL_LAYOUT);
    this.intent = host.allocate('school-intent', intentBytes, 'f64', SCHOOL_LAYOUT);
    this.predatorState = host.allocate('school-predators', predatorBytes, 'f64', SCHOOL_LAYOUT);
    this.nextMotion = host.allocate('school-motion-next', bodyBytes, 'f64', SCHOOL_LAYOUT);
    this.nextIntent = host.allocate('school-intent-next', intentBytes, 'f64', SCHOOL_LAYOUT);
    this.nextPredators = host.allocate('school-predators-next', predatorBytes, 'f64', SCHOOL_LAYOUT);
    this.nextMedium = host.allocate('school-medium-next', members.length * MEDIUM_WORDS * 8, 'f64', SCHOOL_LAYOUT);
    this.counts = host.allocate('school-work', 16 * this.modules.threads, 'f64', SCHOOL_LAYOUT);
    const { obstacles = [] } = params;
    if (!Array.isArray(obstacles) || (obstacles.length > 0 && !this.options.readBodies))
      throw refuse(
        'obstacles must be an array, and steering around bodies needs SchoolSolver.load({ readBodies: true }).',
      );
    const touch = this.options.readBodies && this.options.mode === 'point-mass';
    const rows = touch ? host.bodyRows() : Infinity;
    this.obstacles = obstacles.map((obstacle: SchoolObstacle) => {
      const { body, strength = 1 } = obstacle;
      if (!(Number.isSafeInteger(body) && body >= 0 && body < rows))
        throw refuse('An obstacle body must be a row of the bodies port (got ' + body + '); pass body.row.');
      return {
        body,
        radius: positive(obstacle.radius, 'obstacle radius'),
        margin: nonnegative(obstacle.margin ?? repulsion, 'obstacle margin'),
        strength: nonnegative(strength, 'obstacle strength'),
      };
    });
    if (touch) this.impulses = host.allocate('school-impulses', rows * IMPULSE_WORDS * 8, 'f64', 1);
    if (this.options.writeWake)
      this.wake = host.allocate('school-wake', members.length * SWIM_WAKE_WORDS * 8, 'f64', SWIM_WAKE_LAYOUT);
    const initial = words(host, this.motion);
    const predatorWords = words(host, this.predatorState);
    members.forEach((member, i) => writeBody(initial, i * BODY_WORDS, member));
    predators.forEach((predator, i) => writeBody(predatorWords, i * BODY_WORDS, predator));
    this.host = host;
  }

  step(context: StepContext, dt: number): void {
    const { host, motion, intent, predatorState, nextMotion, nextIntent, nextPredators, nextMedium, stepKernel } = this;
    const counts = this.counts;
    if (
      !host ||
      !motion ||
      !intent ||
      !predatorState ||
      !nextMotion ||
      !nextIntent ||
      !nextPredators ||
      !nextMedium ||
      !counts ||
      !stepKernel
    )
      throw new MargoError('state', 'Add the school to a PhysicsWorld before stepping.');
    const rows = words(host, nextMotion);
    const predatorRows = words(host, nextPredators);
    if (this.options.mode === 'intent')
      readRows(
        host,
        context.inputs.get(this.fields.kinematics.name),
        rows,
        context.cell,
        this.cellSize,
        this.fields.kinematics,
      );
    else rows.set(words(host, motion));

    if (this.options.readPredators && predatorRows.length > 0)
      readRows(
        host,
        context.inputs.get(this.fields.predators.name),
        predatorRows,
        context.cell,
        this.cellSize,
        this.fields.predators,
      );
    else predatorRows.set(words(host, predatorState));

    const medium = words(host, nextMedium);
    this.sampleMedium(context, rows, medium);
    const status = stepKernel(
      nextMotion.byteOffset,
      this.schoolSize,
      nextMedium.byteOffset,
      nextPredators.byteOffset,
      this.predatorSize,
      nextIntent.byteOffset,
      ...this.rules,
      counts.byteOffset,
    );
    if (status !== 0) throw refuse('School members do not fit the neighbour grid. Use a consistent simulation scale.');
    const desired = words(host, nextIntent);
    const view = this.options.readBodies ? this.bodyView(context) : undefined;
    if (view) this.avoid(rows, desired, view);
    this.direct(context, rows, desired);
    for (let i = 0; i < desired.length; i++) desired[i]! *= this.cruiseSpeed;
    if (this.options.mode === 'point-mass') this.move(dt, rows, desired, medium);
    if (this.impulses) {
      const out = words(host, this.impulses);
      out.fill(0);
      if (view) this.touch(rows, view, out);
    }
    if (!this.options.readPredators) {
      for (let j = 0; j < predatorRows.length; j += BODY_WORDS)
        for (let k = 0; k < 3; k++) predatorRows[j + k]! += predatorRows[j + 3 + k]! * dt;
    }
    words(host, motion).set(rows);
    words(host, intent).set(desired);
    words(host, predatorState).set(predatorRows);
  }

  /** Steers the kernel's unit directions by the placed events active this tick, then deflects each by the noise. */
  private direct(context: StepContext, rows: Float64Array, desired: Float64Array): void {
    const { noise, draw } = this;
    const t = context.tick / rateOf(context.level);
    for (const { time, duration, position, radius, weight } of this.events) {
      if (t < time || t - time >= duration) continue;
      for (let i = 0; i < this.schoolSize; i++) {
        const j = i * BODY_WORDS;
        const k = i * INTENT_WORDS;
        const x = position[0] - rows[j]!;
        const y = position[1] - rows[j + 1]!;
        const z = position[2] - rows[j + 2]!;
        const distance = hypot(x, y, z);
        if (distance >= radius || distance === 0) continue;
        const pull = (weight * (1 - distance / radius)) / distance;
        const dx = desired[k]! + pull * x;
        const dy = desired[k + 1]! + pull * y;
        const dz = desired[k + 2]! + pull * z;
        const length = hypot(dx, dy, dz);
        // A pull that cancels the social direction exactly leaves it as it was.
        if (!(length > 0)) continue;
        desired[k] = dx / length;
        desired[k + 1] = dy / length;
        desired[k + 2] = dz / length;
      }
    }
    if (noise === 0) return;
    const random = (this.random ??= new RandomStream(this.seed ?? context.seed, solverNumber(this.options.id)));
    for (let i = 0; i < this.schoolSize; i++) {
      const k = i * INTENT_WORDS;
      const x = desired[k]!;
      const y = desired[k + 1]!;
      const z = desired[k + 2]!;
      const length = hypot(x, y, z);
      if (length === 0) continue;
      // Box-Muller: a Rayleigh angle about a uniformly random tangent, which is a Gaussian of s.d. `noise` on each
      // tangent axis (Couzin et al. 2002, the spherically wrapped Gaussian). 1 - u is in (0, 1], so its log is finite.
      random.unitF64(context.tick, i, 0, draw);
      const angle = noise * Math.sqrt(-2 * ln(1 - draw[0]));
      const turn = 2 * Math.PI * draw[1];
      // A tangent basis: e1 is the direction crossed with the world axis it leans on least, e2 completes it.
      const ax = Math.abs(x);
      const ay = Math.abs(y);
      const az = Math.abs(z);
      let e1x: number, e1y: number, e1z: number;
      if (ax <= ay && ax <= az) [e1x, e1y, e1z] = [0, z, -y];
      else if (ay <= az) [e1x, e1y, e1z] = [-z, 0, x];
      else [e1x, e1y, e1z] = [y, -x, 0];
      const n = hypot(e1x, e1y, e1z);
      e1x /= n;
      e1y /= n;
      e1z /= n;
      const e2x = (y * e1z - z * e1y) / length;
      const e2y = (z * e1x - x * e1z) / length;
      const e2z = (x * e1y - y * e1x) / length;
      const along = cos(angle);
      const across = sin(angle) * length;
      const c = cos(turn) * across;
      const s = sin(turn) * across;
      desired[k] = x * along + e1x * c + e2x * s;
      desired[k + 1] = y * along + e1y * c + e2y * s;
      desired[k + 2] = z * along + e1z * c + e2z * s;
    }
  }

  private sampleMedium(context: StepContext, rows: Float64Array, medium: Float64Array): void {
    const { flow, density, cellSize } = this;
    const t = context.tick / rateOf(context.level);
    const shift = flow ? context.cell.map((value, i) => (value - flow.cell[i]!) * cellSize) : ORIGIN;
    for (let i = 0; i < this.schoolSize; i++) {
      const j = i * BODY_WORDS;
      const ambientAt = i * MEDIUM_WORDS;
      const sample = flow?.sample(
        rows[j]! + shift[0]!,
        rows[j + 1]! + shift[1]!,
        rows[j + 2]! + shift[2]!,
        t,
        this.flowSample,
      );
      const ambient = sample?.velocity ?? ORIGIN;
      const rho = sample ? nonnegative(sample.density, 'flow density') : density;
      if (ambient.length !== 3 || !ambient.every((x) => Number.isFinite(Math.fround(x))))
        throw refuse(
          'The school flow sampled a non-finite velocity. Provide a finite velocity triple from FlowField.sample.',
        );
      medium.set(ambient, ambientAt);
      medium[ambientAt + 3] = rho;
    }
  }

  private move(dt: number, rows: Float64Array, intent: Float64Array, medium: Float64Array): void {
    const { response, force, velocity, ambient } = this;
    const wake = this.wake && words(this.host!, this.wake);
    for (let i = 0; i < this.schoolSize; i++) {
      const j = i * BODY_WORDS;
      const k = i * INTENT_WORDS;
      const ambientAt = i * MEDIUM_WORDS;
      const { settings, thrust, area } = this.dynamics[i]!;
      const drag = 0.5 * medium[ambientAt + 3]! * area;
      for (let axis = 0; axis < 3; axis++) ambient[axis] = medium[ambientAt + axis]!;
      settings.dragRate = drag / settings.mass;
      settings.fluidVelocity = ambient;
      const dragAtCruise = drag * hypot(intent[k]!, intent[k + 1]!, intent[k + 2]!);
      // Explicit tracking is stable while dt / response is at most 1. A response time shorter than the tick would
      // overshoot the target further each tick, so it closes the whole error in one tick instead.
      const time = response > dt ? response : dt;
      for (let axis = 0; axis < 3; axis++) {
        velocity[axis] = rows[j + axis + 3]!;
        const target = intent[k + axis]!;
        force[axis] = (settings.mass * (target - velocity[axis]! + ambient[axis]!)) / time + dragAtCruise * target;
      }
      const total = hypot(force[0], force[1], force[2]);
      if (total > thrust) {
        const scale = thrust / total;
        force[0] *= scale;
        force[1] *= scale;
        force[2] *= scale;
      }
      this.before[0] = velocity[0];
      this.before[1] = velocity[1];
      this.before[2] = velocity[2];
      pointVelocity(velocity, force, dt, settings, Infinity, velocity);
      for (let axis = 0; axis < 3; axis++) {
        rows[j + axis]! += velocity[axis]! * dt;
        rows[j + axis + 3] = velocity[axis]!;
        if (!Number.isFinite(Math.fround(rows[j + axis]!)))
          throw refuse(
            'A school member moved outside its numerical range. Use an origin cell closer to the member and consistent simulation units.',
          );
      }
      if (wake) {
        // Thrust and drag are the only forces on a point member, and each pushes the medium back as hard, so the
        // medium takes exactly minus the member's momentum change (Newton's third law, no gravity in the model).
        const w = i * SWIM_WAKE_WORDS;
        for (let axis = 0; axis < 3; axis++) {
          wake[w + axis] = rows[j + axis]!;
          wake[w + 3 + axis] = -settings.mass * (velocity[axis]! - this.before[axis]!);
        }
        wake[w + 6] = this.rules[0] > 0 ? this.rules[0] : this.rules[2];
        wake[w + 7] = 1;
      }
    }
  }

  /** The `bodies` port as f32 words and its shift into the school's cell, or undefined before a body solver writes. */
  private bodyView(context: StepContext): { words: Float32Array; shift: [number, number, number] } | undefined {
    const port = context.inputs.get(BODIES_FIELD.name);
    if (!port) return undefined;
    const { region } = port;
    if (region.type !== 'f32' || region.byteLength % (RIGID_WORDS * 4) !== 0)
      throw refuse('The bodies port must be the RigidSolver f32 body set; connect a RigidSolver for readBodies.');
    const view = new Float32Array(
      (region.memory ?? this.host!.memory).buffer,
      region.byteOffset,
      region.byteLength / 4,
    );
    for (const { body } of this.obstacles)
      if ((body + 1) * RIGID_WORDS > view.length)
        throw refuse('Obstacle body ' + body + ' is beyond the bodies port; pass a row the RigidSolver holds.');
    const { cellSize } = this;
    return {
      words: view,
      shift: [
        (port.cell[0] - context.cell[0]) * cellSize,
        (port.cell[1] - context.cell[1]) * cellSize,
        (port.cell[2] - context.cell[2]) * cellSize,
      ],
    };
  }

  /**
   * Turns members away from the obstacle spheres: inside the shell of `margin` outside a sphere a member adds the
   * outward normal, weighted by `strength` and by its depth into the shell (0 at its edge, 1 at the sphere), to its
   * social direction and renormalizes it, the priority repulsion of Couzin et al. (2002) applied to a body.
   */
  private avoid(rows: Float64Array, desired: Float64Array, view: { words: Float32Array; shift: number[] }): void {
    const { words: bodies, shift } = view;
    for (const { body, radius, margin, strength } of this.obstacles) {
      const at = body * RIGID_WORDS;
      const cx = bodies[at + 7]! + shift[0]!;
      const cy = bodies[at + 8]! + shift[1]!;
      const cz = bodies[at + 9]! + shift[2]!;
      const shell = radius + margin;
      for (let i = 0; i < this.schoolSize; i++) {
        const j = i * BODY_WORDS;
        const k = i * INTENT_WORDS;
        const x = rows[j]! - cx;
        const y = rows[j + 1]! - cy;
        const z = rows[j + 2]! - cz;
        const distance = hypot(x, y, z);
        if (distance >= shell) continue;
        const depth = margin > 0 ? (shell - distance) / margin : 1;
        // At the centre itself the normal is up, a fixed choice so the run replays.
        const push = distance > 0 ? (strength * depth) / distance : 0;
        const dx = desired[k]! + push * x;
        const dy = desired[k + 1]! + (distance > 0 ? push * y : strength * depth);
        const dz = desired[k + 2]! + push * z;
        const length = hypot(dx, dy, dz);
        if (!(length > 0)) continue;
        desired[k] = dx / length;
        desired[k + 1] = dy / length;
        desired[k + 2] = dz / length;
      }
    }
  }

  /**
   * Plastic contacts of point members with the obstacle spheres: a member inside a sphere is put back on its surface
   * (a position change, no momentum) and, while it closes on the body, takes the normal impulse that stops the
   * closing, J = -v_n / (1 / m + 1 / M); the body takes -J through `bodyImpulses`. The sphere is about the centre of
   * mass, so the impulse has no lever arm and the body no angular impulse; the momentum of the pair is unchanged.
   */
  private touch(rows: Float64Array, view: { words: Float32Array; shift: number[] }, out: Float64Array): void {
    const { words: bodies, shift } = view;
    for (const { body, radius } of this.obstacles) {
      const at = body * RIGID_WORDS;
      const cx = bodies[at + 7]! + shift[0]!;
      const cy = bodies[at + 8]! + shift[1]!;
      const cz = bodies[at + 9]! + shift[2]!;
      const inverse = bodies[at + 16]!;
      for (let i = 0; i < this.schoolSize; i++) {
        const j = i * BODY_WORDS;
        let nx = rows[j]! - cx;
        let ny = rows[j + 1]! - cy;
        let nz = rows[j + 2]! - cz;
        const distance = hypot(nx, ny, nz);
        if (distance >= radius) continue;
        if (distance > 0) {
          nx /= distance;
          ny /= distance;
          nz /= distance;
        } else [nx, ny, nz] = [0, 1, 0];
        rows[j] = cx + nx * radius;
        rows[j + 1] = cy + ny * radius;
        rows[j + 2] = cz + nz * radius;
        const closing =
          (rows[j + 3]! - bodies[at + 10]!) * nx +
          (rows[j + 4]! - bodies[at + 11]!) * ny +
          (rows[j + 5]! - bodies[at + 12]!) * nz;
        if (closing >= 0) continue;
        const mass = this.dynamics[i]!.settings.mass;
        const impulse = -closing / (1 / mass + inverse);
        rows[j + 3]! += (impulse * nx) / mass;
        rows[j + 4]! += (impulse * ny) / mass;
        rows[j + 5]! += (impulse * nz) / mass;
        const b = body * IMPULSE_WORDS;
        out[b]! -= impulse * nx;
        out[b + 1]! -= impulse * ny;
        out[b + 2]! -= impulse * nz;
      }
    }
  }

  /** Copies one member's current state and desired medium-relative velocity. */
  read(
    row: number,
    out: SchoolReading = {
      position: [0, 0, 0],
      velocity: [0, 0, 0],
      intent: [0, 0, 0],
    },
  ): SchoolReading {
    const { host, motion, intent } = this;
    if (!host || !motion || !intent) throw new MargoError('state', 'Add the school to a PhysicsWorld before reading.');
    if (!Number.isInteger(row) || row < 0 || row >= this.schoolSize)
      throw refuse('School row must name a configured member.');
    const bodies = words(host, motion);
    const targets = words(host, intent);
    for (let axis = 0; axis < 3; axis++) {
      out.position[axis] = bodies[row * BODY_WORDS + axis]!;
      out.velocity[axis] = bodies[row * BODY_WORDS + axis + 3]!;
      out.intent[axis] = targets[row * INTENT_WORDS + axis]!;
    }
    return out;
  }

  /**
   * One member's instance matrix, 16 numbers in column order (right, up, forward, position), for
   * `instances.setMatrixAt(row, school.matrix(row))` on a `DynamicInstances` (`@margoengine/culling/dynamic`): +Z of
   * the model points along the member's velocity (its intent while it is at rest), with world +Y up.
   */
  matrix(row: number, out: Float32Array | number[] = new Float32Array(16)): Float32Array | number[] {
    const { position, velocity, intent } = this.read(row, this.reading);
    let [fx, fy, fz] = velocity;
    let n = hypot(fx, fy, fz);
    if (n === 0) {
      [fx, fy, fz] = intent;
      n = hypot(fx, fy, fz);
    }
    if (n === 0) {
      fz = 1;
      n = 1;
    }
    fx /= n;
    fy /= n;
    fz /= n;
    // right = up x forward with world +Y as up; a heading within a millionth of vertical takes world +Z instead.
    let rx = fz;
    let ry = 0;
    let rz = 0 - fx; // 0 - x, not -x, so a zero stays +0 in the matrix
    let r = hypot(rx, ry, rz);
    if (r < 1e-6) {
      rx = 0 - fy;
      ry = fx;
      rz = 0;
      r = hypot(rx, ry, rz);
    }
    rx /= r;
    ry /= r;
    rz /= r;
    out[0] = rx;
    out[1] = ry;
    out[2] = rz;
    out[3] = 0;
    out[4] = fy * rz - fz * ry;
    out[5] = fz * rx - fx * rz;
    out[6] = fx * ry - fy * rx;
    out[7] = 0;
    out[8] = fx;
    out[9] = fy;
    out[10] = fz;
    out[11] = 0;
    out[12] = position[0];
    out[13] = position[1];
    out[14] = position[2];
    out[15] = 1;
    return out;
  }

  /**
   * Every member's pose, 7 numbers a row (x y z qx qy qz qw), for `engine.writePoses(ids, school.poses(out, model))`:
   * the rotation of {@link SchoolSolver.matrix} times `model`, the unit quaternion that turns the model's nose onto +Z
   * and its back onto +Y (default identity; a model whose nose is -X takes `[0, Math.SQRT1_2, 0, Math.SQRT1_2]`).
   */
  poses(
    out: Float32Array | number[] = new Float32Array(this.schoolSize * 7),
    model: readonly number[] = [0, 0, 0, 1],
  ): Float32Array | number[] {
    const [mx = NaN, my = NaN, mz = NaN, mw = NaN] = model;
    if (!(model.length === 4 && Math.abs(Math.sqrt(mx * mx + my * my + mz * mz + mw * mw) - 1) <= 1e-6))
      throw refuse('model must be a unit quaternion [x, y, z, w]; pass [0, 0, 0, 1] for a model facing +Z.');
    if (!(out.length >= this.schoolSize * 7)) throw refuse('poses needs 7 numbers a member; pass a longer array.');
    const m = this.basis;
    for (let row = 0, at = 0; row < this.schoolSize; row++, at += 7) {
      this.matrix(row, m);
      // Rij is row i, column j of the rotation; the matrix is column order, so Rij = m[4 j + i].
      const [r00, r10, r20, , r01, r11, r21, , r02, r12, r22] = m as [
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
      // Its quaternion, from the largest of the trace and the diagonal terms, so no square root takes a value near 0.
      let qx: number, qy: number, qz: number, qw: number;
      const trace = r00 + r11 + r22;
      if (trace > 0) {
        const s = 2 * Math.sqrt(trace + 1);
        [qx, qy, qz, qw] = [(r21 - r12) / s, (r02 - r20) / s, (r10 - r01) / s, s / 4];
      } else if (r00 >= r11 && r00 >= r22) {
        const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
        [qx, qy, qz, qw] = [s / 4, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s];
      } else if (r11 >= r22) {
        const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
        [qx, qy, qz, qw] = [(r01 + r10) / s, s / 4, (r12 + r21) / s, (r02 - r20) / s];
      } else {
        const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
        [qx, qy, qz, qw] = [(r02 + r20) / s, (r12 + r21) / s, s / 4, (r10 - r01) / s];
      }
      out[at] = m[12]!;
      out[at + 1] = m[13]!;
      out[at + 2] = m[14]!;
      // Hamilton product q * model: the model turns first, then the heading.
      out[at + 3] = qw * mx + qx * mw + qy * mz - qz * my;
      out[at + 4] = qw * my - qx * mz + qy * mw + qz * mx;
      out[at + 5] = qw * mz + qx * my - qy * mx + qz * mw;
      out[at + 6] = qw * mw - qx * mx - qy * my - qz * mz;
    }
    return out;
  }

  /**
   * The impulse the whole school put into the medium over its most recent tick, N s, the sum of its
   * `SCHOOL_WAKE_FIELD` rows (zero before the first). Needs `writeWake`.
   */
  mediumImpulse(out: MutableVec3 = [0, 0, 0]): MutableVec3 {
    const { host, wake } = this;
    if (!host || !wake) throw new MargoError('state', 'Load the school with writeWake and add it to a world first.');
    const rows = words(host, wake);
    out[0] = out[1] = out[2] = 0;
    for (let w = 0; w < rows.length; w += SWIM_WAKE_WORDS)
      for (let axis = 0; axis < 3; axis++) out[axis]! += rows[w + 3 + axis]!;
    return out;
  }

  /** Work counts of the most recent step (all zero before the first). They are scratch, not snapshot state. */
  work(out: SchoolWork = { members: 0, threads: 1, candidates: 0, ranked: 0 }): SchoolWork {
    const { host, counts } = this;
    if (!host || !counts) throw new MargoError('state', 'Add the school to a PhysicsWorld before reading its work.');
    // One pair a thread; each sum is of whole numbers below 2^53, so it is exact in any order.
    const pairs = words(host, counts);
    out.members = this.schoolSize;
    out.threads = this.modules.threads;
    out.candidates = 0;
    out.ranked = 0;
    for (let i = 0; i < pairs.length; i += 2) {
      out.candidates += pairs[i]!;
      out.ranked += pairs[i + 1]!;
    }
    return out;
  }

  exportPorts(tick: number): readonly Port[] {
    if (!this.intent) return [];
    const ports: Port[] = [
      {
        field: this.fields.intent.name,
        region: this.intent,
        tick,
        cell: ORIGIN,
      },
    ];
    if (this.impulses)
      ports.push({
        field: BODY_IMPULSES_FIELD.name,
        region: this.impulses,
        tick,
        cell: ORIGIN,
      });
    if (this.wake)
      ports.push({
        field: this.fields.wake.name,
        region: this.wake,
        tick,
        cell: ORIGIN,
      });
    return ports;
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    return this.motion && this.intent && this.predatorState ? [this.motion, this.intent, this.predatorState] : [];
  }

  // The last tick's body impulses and medium impulses: outputs, restored with the state so a restored world hands its
  // readers the same pushes.
  extraState(): readonly Region[] {
    return [...(this.impulses ? [this.impulses] : []), ...(this.wake ? [this.wake] : [])];
  }
}
