import { MargoError } from '@margoengine/math/errors';
import {
  type FieldDescriptor,
  isRateLevel,
  type Port,
  type RateLevel,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';

const STATE_WORDS = 16;
const CONSTANT_WORDS = 12;
const LAYOUT = 1;
const PAGE = 65_536;
const WORD = Float64Array.BYTES_PER_ELEMENT;
const INPUT = PAGE;
const CONSTANTS = INPUT + STATE_WORDS * WORD;
const OUTPUT = CONSTANTS + CONSTANT_WORDS * WORD;
const DEFAULT_LINE_SPEED = 0.4559808;

/** Axial dimensions and inertia of a projector reel before the film on it is counted. */
export interface ProjectorReel {
  /** Empty hub radius in metres. */
  readonly hubRadius: number;
  /** Empty reel and reflected shaft moment of inertia, kg m². */
  readonly dryInertia: number;
  /** Initial wound film length in metres. */
  readonly initialLength: number;
  /** Viscous bearing coefficient, N m s/rad. Default 0. */
  readonly viscousDrag?: number;
}

/** A prescribed mean gate drive with passive feed drag and torque-limited take-up. */
export interface ProjectorTransportParams {
  readonly feed: ProjectorReel;
  readonly takeUp: ProjectorReel;
  /** Opposing feed brake torque in N m, including static hold at zero speed. */
  readonly feedBrake: number;
  /** Maximum drive torque on the take-up clutch, N m. */
  readonly takeUpTorque: number;
  /** Linear tension per positive span extension, N/m. Default 1800. Zero disconnects tension. */
  readonly spanStiffness?: number;
  /** Fixed geometric length of the feed span in metres. Default 0.25. */
  readonly feedSpanLength?: number;
  /** Fixed geometric length of the take-up span in metres. Default 0.25. */
  readonly takeUpSpanLength?: number;
  /** Film thickness in metres. Default 0.00014. */
  readonly filmThickness?: number;
  /** Film mass per unit length in kg/m. Default 0.00686. */
  readonly filmLinearDensity?: number;
  /** Gate line speed at full command in m/s. Default 0.4559808 (35 mm, four perforations at 24 fps). */
  readonly lineSpeed?: number;
  /** Time of the gate and motor cue on the world clock in seconds. Default 0. */
  readonly startTime?: number;
  /** Seconds to reach full gate speed and clutch torque. Default 0.5. Zero starts directly at the cue. */
  readonly rampTime?: number;
}

/** Accepted state of one projector reel and its adjacent film span. */
export interface ProjectorReelState {
  readonly length: number;
  readonly radius: number;
  /** Nonnegative winding or unwinding speed in rad/s for the respective reel. */
  readonly angularSpeed: number;
  /** Accumulated angle in radians, increasing in the respective reel's forward direction. */
  readonly angle: number;
  /** Unilateral span tension, N. */
  readonly tension: number;
  /** Span extension in metres. Negative values store slack. */
  readonly extension: number;
}

/** Accepted transport, motor and work readings after a world tick. */
export interface ProjectorTransportState {
  readonly feed: ProjectorReelState;
  readonly takeUp: ProjectorReelState;
  /** Cumulative film travel through the driven gate, metres. */
  readonly filmAdvanced: number;
  /** Mean gate speed over the last accepted tick, m/s. */
  readonly lineSpeed: number;
  /** Mean applied take-up drive torque over the last accepted tick, N m. */
  readonly motorTorque: number;
  /** Number of accepted native steps. Each step resolves two reels and spans. */
  readonly workSteps: number;
}

interface Kernel {
  readonly __stack_pointer: WebAssembly.Global;
  projector_step(
    state: number,
    constants: number,
    dt: number,
    gateSpeed: number,
    motorTorque: number,
    output: number,
  ): number;
}

interface Drive {
  readonly start: number;
  readonly ramp: number;
  readonly speed: number;
  readonly torque: number;
}

function projectorError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-projector'), {
    cause,
  });
}

function nonnegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw projectorError(`Give ${label} a finite nonnegative value.`);
  return value;
}

function positive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) throw projectorError(`Give ${label} a finite positive value.`);
  return value;
}

function reelValues(raw: ProjectorReel, label: string, thickness: number) {
  if (!raw) throw projectorError(`Provide the ${label} reel geometry, inertia and initial film length.`);
  const hub = positive(raw.hubRadius, `${label} hub radius`);
  const dry = positive(raw.dryInertia, `${label} dry axial inertia`);
  const length = nonnegative(raw.initialLength, `${label} film length`);
  const drag = nonnegative(raw.viscousDrag ?? 0, `${label} bearing drag`);
  const radius = Math.sqrt(hub * hub + (thickness * length) / Math.PI);
  if (!(radius >= hub && Number.isFinite(radius)))
    throw projectorError(
      `Use a nearer-to-scale ${label} hub and film length so the wound roll radius is representable.`,
    );
  return { hub, dry, length, drag, radius };
}

function rampAverage(tick: number, dt: number, drive: Drive): number {
  const from = tick * dt - drive.start;
  const to = (tick + 1) * dt - drive.start;
  if (to <= 0) return 0;
  if (from >= drive.ramp) return 1;
  const left = Math.max(0, from);
  const right = to;
  const saturated = Math.max(0, right - Math.max(left, drive.ramp));
  if (drive.ramp === 0) return Math.min(1, saturated / dt);
  const a = Math.min(left, drive.ramp);
  const b = Math.min(right, drive.ramp);
  // Trapezoid over the ramp segment plus the part of the tick after it reaches full command.
  const rampArea = (b - a) * (0.5 * (a / drive.ramp) + 0.5 * (b / drive.ramp));
  return Math.min(1, (rampArea + saturated) / dt);
}

async function loadProjectorKernel(signal?: AbortSignal): Promise<{ memory: WebAssembly.Memory; kernel: Kernel }> {
  signal?.throwIfAborted();
  const url = new URL(/* @vite-ignore */ './projector-kernel.wasm?no-inline', import.meta.url);
  try {
    let bytes: BufferSource;
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      bytes = await readFile(url, { signal });
    } else {
      const response = await fetch(url, { signal });
      if (!response.ok)
        throw projectorError(`Projector kernel HTTP ${response.status}. Serve its Wasm asset.`, 'failed');
      bytes = await response.arrayBuffer();
    }
    const memory = new WebAssembly.Memory({ initial: 2, maximum: 65536 });
    const module = await WebAssembly.compile(bytes);
    signal?.throwIfAborted();
    const kernel = new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Kernel;
    if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.projector_step !== 'function')
      throw projectorError('Rebuild and serve the projector kernel paired with this package version.', 'failed');
    kernel.__stack_pointer.value = PAGE;
    return { memory, kernel };
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw projectorError('Run with Wasm support and serve the optional projector kernel asset.', 'failed', cause);
  }
}

/** Drives a two-reel film transport with one clock, native reel dynamics and unilateral span tension. */
export class ProjectorTransportSolver implements Solver<ProjectorTransportParams> {
  /** Layout 1 publishes lengths, angular speeds, angles, extensions, travel, tensions, radii, commands and work. */
  readonly transportField: FieldDescriptor;
  #state?: { host: SolverHost; region: Region; drive: Drive };

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly native: Awaited<ReturnType<typeof loadProjectorKernel>>,
  ) {
    this.transportField = Object.freeze({
      name: id + '/transport',
      kind: 'scalarSeries',
      quantity: 'projectorTransport',
      unit: 'm, rad/s, rad, N, N m',
      centring: 'cell',
    });
  }

  /** Loads the optional native solver. Default ID 'projector', default rate level 2 (240 Hz). */
  static async load(
    options: { id?: string; rate?: RateLevel; signal?: AbortSignal } = {},
  ): Promise<ProjectorTransportSolver> {
    const { id = 'projector', rate = 2, signal } = options;
    if (typeof id !== 'string' || !id.trim() || !isRateLevel(rate))
      throw projectorError('Give the projector a nonempty world ID and a rate level from 0 to 7.');
    return new ProjectorTransportSolver(id, rate, await loadProjectorKernel(signal));
  }

  /** Declare the transport port and fixed dyadic rate. */
  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [{ field: this.transportField, access: 'write' }],
      rate: this.rate,
      stableRate: () => this.rate,
    };
  }

  /** Initialize a zero-speed transport with unloaded film spans. */
  init(host: SolverHost, params: ProjectorTransportParams): void {
    if (this.#state) throw projectorError('Load a new projector solver for each PhysicsWorld.');
    if (!params) throw projectorError('Supply the projector reel and drive settings.');
    const thickness = positive(params.filmThickness ?? 0.00014, 'film thickness');
    const density = positive(params.filmLinearDensity ?? 0.00686, 'film linear density');
    const feed = reelValues(params.feed, 'feed', thickness);
    const take = reelValues(params.takeUp, 'take-up', thickness);
    if (feed.length === 0) throw projectorError('Wind a positive initial film length onto the feed reel.');
    const drive = {
      start: nonnegative(params.startTime ?? 0, 'drive start time'),
      ramp: nonnegative(params.rampTime ?? 0.5, 'drive ramp time'),
      speed: nonnegative(params.lineSpeed ?? DEFAULT_LINE_SPEED, 'gate line speed'),
      torque: nonnegative(params.takeUpTorque, 'take-up drive torque'),
    };
    const brake = nonnegative(params.feedBrake, 'feed brake torque');
    const stiffness = nonnegative(params.spanStiffness ?? 1800, 'film span stiffness');
    const feedSpan = positive(params.feedSpanLength ?? 0.25, 'feed span length');
    const takeSpan = positive(params.takeUpSpanLength ?? 0.25, 'take-up span length');
    const region = host.allocate('transport', STATE_WORDS * WORD, 'f64', LAYOUT);
    const values = new Float64Array(host.memory.buffer, region.byteOffset, STATE_WORDS);
    values[0] = feed.length;
    values[1] = take.length;
    values[11] = feed.radius;
    values[12] = take.radius;
    new Float64Array(this.native.memory.buffer, CONSTANTS, CONSTANT_WORDS).set([
      feed.hub,
      take.hub,
      feed.dry,
      take.dry,
      thickness,
      density,
      brake,
      feed.drag,
      take.drag,
      stiffness,
      feedSpan,
      takeSpan,
    ]);
    this.#state = { host, region, drive };
  }

  #data() {
    if (!this.#state) throw projectorError('Add the projector to a PhysicsWorld before stepping or reading it.');
    return this.#state;
  }

  #values(): Float64Array {
    const { host, region } = this.#data();
    return new Float64Array(host.memory.buffer, region.byteOffset, STATE_WORDS);
  }

  /** Run the torque and tension solve, then publish one complete accepted transport state. */
  step(context: StepContext, dt: number): void {
    const { drive } = this.#data();
    const fraction = rampAverage(context.tick, dt, drive);
    const { memory, kernel } = this.native;
    new Float64Array(memory.buffer, INPUT, STATE_WORDS).set(this.#values());
    const status = kernel.projector_step(INPUT, CONSTANTS, dt, drive.speed * fraction, drive.torque * fraction, OUTPUT);
    if (status === 2)
      throw projectorError('The feed reel cannot supply this tick. Add film or reduce the take duration.');
    if (status === 1)
      throw projectorError('Use finite projector geometry, inertia and drive settings at a valid world rate.');
    if (status !== 0)
      throw projectorError(
        'Use a shorter step, gentler drive or longer film span so the transport state stays representable.',
      );
    const result = new Float64Array(memory.buffer, OUTPUT, STATE_WORDS);
    if (!result.every(Number.isFinite))
      throw projectorError(
        'Serve the matching projector transport kernel and retry after its invalid result.',
        'failed',
      );
    this.#values().set(result);
  }

  /** This transport tier takes its authored commands from the world clock. */
  importPorts(_tick: number): void {}

  /** Publish a complete accepted f64 state row as layout 1. */
  exportPorts(tick: number): readonly Port[] {
    const data = this.#data();
    return [{ field: this.transportField.name, region: data.region, tick, cell: data.host.cell }];
  }

  /** The world snapshots the complete accepted transport row. */
  stateRegions(): readonly Region[] {
    return [this.#data().region];
  }

  /** The native stage has no extra dynamic history. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Read the reels, tensions, gate travel and accepted work. */
  state(): ProjectorTransportState {
    const values = this.#values();
    const reel = (i: number): ProjectorReelState => ({
      length: values[i]!,
      angularSpeed: values[2 + i]!,
      angle: values[4 + i]!,
      extension: values[6 + i]!,
      tension: values[9 + i]!,
      radius: values[11 + i]!,
    });
    return {
      feed: reel(0),
      takeUp: reel(1),
      filmAdvanced: values[8]!,
      lineSpeed: values[13]!,
      motorTorque: values[14]!,
      workSteps: values[15]!,
    };
  }
}
