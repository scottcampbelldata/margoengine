import { MargoError } from '@margoengine/math/errors';
import { compileWasmAsset } from '../../../shared/wasm-asset.js';
import { canShareMemory, isShared, MAX_MEMORY_PAGES, STACK_BYTES } from '../world/memory.js';
import {
  BASE_RATE,
  type Cell,
  type FieldDescriptor,
  isRateLevel,
  type Port,
  RATE_LEVELS,
  type RateLevel,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';

const LAYOUT = 1;
const F64 = Float64Array.BYTES_PER_ELEMENT;
const SMALL_SIGNAL = 0.05;
const COURANT = Math.SQRT1_2;

/** Native loader options for a single acoustic tube. */
export interface AcousticTubeLoadOptions {
  /** Unique world ID and field prefix. Defaults to 'acoustic-tube'. */
  readonly id?: string;
  /** Preferred dyadic level. Defaults to 0. The solver may choose a finer level for stability. */
  readonly rate?: RateLevel;
  /** Cancels the lazy native asset load with the signal's reason. */
  readonly signal?: AbortSignal;
}

/** A uniform tube with two rigid, stationary ends and a quiescent reference medium. */
export interface AcousticTubeOptions {
  /** Number of cell-centred pressure samples, ordered along +X. */
  readonly cells: number;
  /** Cell width in metres. Cell `i` has centre at `(i + 0.5) * spacing` relative to the tube's origin. */
  readonly spacing: number;
  /** Small-amplitude sound speed in m/s. Defaults to 343. */
  readonly soundSpeed?: number;
  /** Undisturbed density in kg/m³. Defaults to 1.2. */
  readonly referenceDensity?: number;
  /** Pressure perturbation in Pa, uniform or one value per cell. Defaults to zero. */
  readonly initialPressure?: number | ArrayLike<number>;
  /** Particle velocity in m/s, one value per face including both zero end faces. Defaults to zero. */
  readonly initialVelocity?: ArrayLike<number>;
}

/** Placement of the uniform pressure grid in the world. */
export interface AcousticTubeGrid {
  /** Number of cells. There is one additional velocity face. */
  readonly cells: number;
  /** Cell width in metres. */
  readonly spacing: number;
  /** Signed origin cell. Local tube positions run along +X. */
  readonly cell: Cell;
}

interface Kernel {
  readonly __stack_pointer: WebAssembly.Global;
  acoustic_tube_step(
    state: number,
    published: number,
    trial: number,
    count: number,
    courant: number,
    bulk: number,
    soundSpeed: number,
  ): number;
}

interface Attachment {
  readonly host: SolverHost;
  readonly kernel: Kernel;
  readonly cells: number;
  readonly model: Region;
  readonly state: Region;
  readonly published: Region;
  readonly pressure: Region;
  readonly velocity: Region;
  readonly trial: Region;
}

function tubeError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-acoustic-tube'), {
    cause,
  });
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function words(host: SolverHost, region: Region): Float64Array {
  return new Float64Array(host.memory.buffer, region.byteOffset, region.byteLength / F64);
}

function stableLevel(travel: number): RateLevel {
  for (let level = 0; level < RATE_LEVELS; level++)
    if (travel * (1 / (BASE_RATE * (1 << level))) <= COURANT) return level as RateLevel;
  throw tubeError('Increase spacing or reduce sound speed so the tube resolves at the 7,680 Hz world rate.');
}

function normalized(input: number | ArrayLike<number>, count: number, scale: number, name: string): Float64Array {
  const uniform = typeof input === 'number';
  if (!uniform && input?.length !== count) throw tubeError(`Supply ${count} values for ${name} or use the default.`);
  const result = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const value = uniform ? input : input[i];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw tubeError(`Supply finite values for ${name}.`);
    const scaled = value / scale;
    if (Math.abs(scaled) > SMALL_SIGNAL || (value !== 0 && scaled === 0))
      throw tubeError(`Supply representable ${name} values within the 5% small-signal range.`);
    result[i] = scaled === 0 ? 0 : scaled;
  }
  return result;
}

function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  return compileWasmAsset(
    url,
    signal,
    (message, cause) => tubeError(message, 'failed', cause),
    (status) => `Acoustic tube kernel HTTP ${status}. Serve the matching Wasm asset.`,
    'Use a SIMD-capable Wasm runtime and serve the acoustic tube assets.',
  );
}

/** Lossless small-amplitude pressure and particle velocity in a straight, rigid-ended tube. */
export class AcousticTube implements Solver<AcousticTubeOptions> {
  /** Layout 1 f64 pressure perturbation in Pa, one value per cell. */
  readonly pressureField: FieldDescriptor;
  /** Layout 1 f64 particle velocity in m/s, one value per face. */
  readonly velocityField: FieldDescriptor;
  #data?: Attachment;

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly plain: WebAssembly.Module,
    private readonly shared?: WebAssembly.Module,
  ) {
    this.pressureField = Object.freeze({
      name: id + '/pressure',
      kind: 'uniformGrid',
      quantity: 'acousticPressurePerturbation',
      unit: 'Pa',
      centring: 'cell',
    });
    this.velocityField = Object.freeze({
      name: id + '/velocity',
      kind: 'uniformGrid',
      quantity: 'velocity',
      unit: 'm/s',
      centring: 'face',
    });
  }

  /** Loads the local native modules. Add a loaded tube to one world. */
  static async load(options: AcousticTubeLoadOptions = {}): Promise<AcousticTube> {
    const { id = 'acoustic-tube', rate = 0, signal } = options ?? {};
    if (typeof id !== 'string' || id.length === 0 || id.trim() !== id || !isRateLevel(rate))
      throw tubeError('Give the acoustic tube a nonempty ID without outer whitespace and a dyadic rate from 0 to 7.');
    signal?.throwIfAborted();
    const [plain, shared] = await Promise.all([
      compile(new URL(/* @vite-ignore */ './acoustic-tube-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? compile(new URL(/* @vite-ignore */ './acoustic-tube-kernel-shared.wasm?no-inline', import.meta.url), signal)
        : undefined,
    ]);
    signal?.throwIfAborted();
    return new AcousticTube(id, rate, plain, shared);
  }

  /** Declares the two output fields and the minimum stable level for the authored grid. */
  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => {
        const data = this.#data;
        return data ? stableLevel(words(data.host, data.model)[2]!) : 0;
      },
      fields: [
        { field: this.pressureField, access: 'write' },
        { field: this.velocityField, access: 'write' },
      ],
    };
  }

  /** Validates the physical and clock range, then allocates accepted and trial banks. */
  init(host: SolverHost, options: AcousticTubeOptions): void {
    if (this.#data) throw tubeError('Load a fresh acoustic tube for each world.');
    const cells = options?.cells;
    const spacing = options?.spacing;
    const soundSpeed = options?.soundSpeed ?? 343;
    const density = options?.referenceDensity ?? 1.2;
    const bulk = density * soundSpeed * soundSpeed;
    const stackBytes = STACK_BYTES + 16;
    const bytes = (2 * cells + 1) * F64;
    if (!Number.isSafeInteger(cells) || cells < 1 || 5 * bytes + stackBytes + 4 * F64 >= MAX_MEMORY_PAGES * 65_536)
      throw tubeError('Supply a positive cell count that fits the tube and its publications in the world arena.');
    if (
      !positive(spacing) ||
      !positive(soundSpeed) ||
      !positive(density) ||
      !positive(bulk) ||
      !positive(cells * spacing)
    )
      throw tubeError('Use positive finite cell spacing, sound speed, density, tube length and bulk modulus.');
    const travel = soundSpeed / spacing;
    stableLevel(travel);
    const module = isShared(host.memory) ? this.shared : this.plain;
    if (!module) throw tubeError('Use plain world memory or enable shared Wasm memory.');

    const allocations: Region[] = [];
    const allocate = (name: string, size: number, type: 'f64' | 'u8' = 'f64') => {
      const region = host.allocate(name, size, type, LAYOUT);
      allocations.push(region);
      return region;
    };
    try {
      const p = normalized(options.initialPressure ?? 0, cells, bulk, 'initial pressure');
      const v = normalized(options.initialVelocity ?? 0, cells + 1, soundSpeed, 'initial velocity');
      if (v[0] !== 0 || v[cells] !== 0) throw tubeError('Set the two rigid end-face velocities to zero.');
      const instance = new WebAssembly.Instance(module, { env: { memory: host.memory } });
      const kernel = instance.exports as unknown as Kernel;
      if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.acoustic_tube_step !== 'function')
        throw tubeError('Serve the acoustic tube kernels matching this package version.', 'failed');
      const stack = allocate('acoustic-tube-stack', stackBytes, 'u8');
      const model = allocate('acoustic-tube-model', 4 * F64);
      const state = allocate('acoustic-tube-normalized', bytes);
      const published = allocate('acoustic-tube-si', bytes);
      const trial = allocate('acoustic-tube-trial', bytes);
      const pressure = { ...published, name: 'tube-pressure', byteLength: cells * F64 };
      const velocity = {
        ...published,
        name: 'tube-velocity',
        byteOffset: published.byteOffset + cells * F64,
        byteLength: (cells + 1) * F64,
      };
      const top = stack.byteOffset + stack.byteLength;
      kernel.__stack_pointer.value = top - (top % 16);
      words(host, model).set([bulk, soundSpeed, travel, spacing]);
      const values = words(host, state);
      values.set(p);
      values.set(v, cells);
      if (
        kernel.acoustic_tube_step(state.byteOffset, published.byteOffset, trial.byteOffset, cells, 0, bulk, soundSpeed)
      )
        throw tubeError('Check the initial pressure and velocity against the small-signal and rigid-end bounds.');
      this.#data = { host, kernel, cells, model, state, published, pressure, velocity, trial };
    } catch (cause) {
      for (const region of allocations.reverse()) host.free(region);
      if (cause instanceof MargoError) throw cause;
      throw tubeError('Use worldMemory() and fewer cells if the acoustic arena cannot grow.', 'failed', cause);
    }
  }

  #attached(): Attachment {
    if (!this.#data) throw tubeError('Add the acoustic tube to a PhysicsWorld before reading or stepping it.');
    return this.#data;
  }

  /** The closed tube has no external drive. */
  importPorts(_tick: number): void {}

  /** Advances pressure and face velocity with one stable symmetric staggered step. */
  step(_context: StepContext, dt: number): void {
    const { host, kernel, cells, model, state, published, trial } = this.#attached();
    const [bulk, speed, travel] = words(host, model);
    const courant = dt * travel!;
    if (!positive(dt) || !(courant >= 0 && courant <= COURANT))
      throw tubeError("Use the tube's stable dyadic step. Increase the clock rate or widen the cells.");
    const status = kernel.acoustic_tube_step(
      state.byteOffset,
      published.byteOffset,
      trial.byteOffset,
      cells,
      courant,
      bulk!,
      speed!,
    );
    if (status === 2)
      throw tubeError('Reduce the pressure or particle velocity amplitude to stay within the 5% small-signal range.');
    if (status !== 0)
      throw tubeError('Restore a valid closed tube state or reset to finite small-signal pressures and velocities.');
  }

  /** Publishes the two current SI fields in the live signed origin cell. */
  exportPorts(tick: number): readonly Port[] {
    const { host, pressure, velocity } = this.#attached();
    const cell = host.cell;
    return [
      { field: this.pressureField.name, region: pressure, tick, cell },
      { field: this.velocityField.name, region: velocity, tick, cell },
    ];
  }

  /** Snapshots the material, normalized integration state and published fields. */
  stateRegions(): readonly Region[] {
    const { model, state, published } = this.#attached();
    return [model, state, published];
  }

  /** Trial values have no persistent history. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Returns the placement and spacing of this straight tube. */
  grid(): AcousticTubeGrid {
    const { host, cells, model } = this.#attached();
    return { cells, spacing: words(host, model)[3]!, cell: host.cell };
  }

  /** Copies the current pressure perturbations in Pa. */
  readPressure(): Float64Array {
    const { host, pressure } = this.#attached();
    return words(host, pressure).slice();
  }

  /** Copies the current particle velocities in m/s, including both rigid end faces. */
  readVelocity(): Float64Array {
    const { host, velocity } = this.#attached();
    return words(host, velocity).slice();
  }
}
