import { MargoError } from '@margoengine/math/errors';
import { canShareMemory, isShared, MAX_MEMORY_PAGES, STACK_BYTES } from '../world/memory.js';
import {
  type Cell,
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

const WORD = Float64Array.BYTES_PER_ELEMENT;
const CONFIG_WORDS = 13;
const WORK_WORDS = 6;
const MAX_WASM_BYTES = MAX_MEMORY_PAGES * 65_536;
const MAX_SLICE_BYTES = 0x7fff_ffff;
const LAYOUT = 1;

type Vector = readonly [number, number, number];
type Span = readonly [number, number];

interface ClockRange {
  readonly start: number;
  readonly end: number;
}

/** One rectangular opening in an internal, X-normal plane. Chamber exteriors are sealed. */
export interface SmokeFlowDoorway {
  /** Interior X face between cells faceX−1 and faceX. */
  readonly faceX: number;
  /** Half-open range of cell rows along Y. */
  readonly y: Span;
  /** Half-open range of cell columns along Z. */
  readonly z: Span;
  /** Time in seconds at which the door starts to pass air. Default 0. */
  readonly opensAt?: number;
  /** Time in seconds at which the door seals again. Default open indefinitely. */
  readonly closesAt?: number;
}

/** Initial density, temperature anomaly and native staggered velocities, with X fastest in all arrays. */
export interface SmokeFlowInitial {
  /** Nonnegative marker density in kg/m³, nx × ny × nz. Default zero. */
  readonly density?: ArrayLike<number>;
  /** Temperature above ambient in K, nx × ny × nz. Default zero. */
  readonly temperature?: ArrayLike<number>;
  /** X velocities in m/s, (nx+1) × ny × nz. Default zero. */
  readonly u?: ArrayLike<number>;
  /** Y velocities in m/s, nx × (ny+1) × nz. Default zero. */
  readonly v?: ArrayLike<number>;
  /** Z velocities in m/s, nx × ny × (nz+1). Default zero. */
  readonly w?: ArrayLike<number>;
}

/** Authored vapour and heating rates, integrated over their overlap with each solver tick. */
export interface SmokeFlowSource {
  /** Nonnegative marker density per second, kg/(m³ s), one value per cell. Default zero. */
  readonly density?: ArrayLike<number>;
  /** Temperature anomaly source in K/s, one value per cell. Default zero. */
  readonly temperature?: ArrayLike<number>;
  /** Time in seconds at which rates start. Default 0. */
  readonly startsAt?: number;
  /** Time in seconds at which rates end. Default active indefinitely. */
  readonly endsAt?: number;
}

/** Geometry, boundary and initial inputs of a Boussinesq chamber. */
export interface SmokeFlowParams {
  /** Positive whole grid dimensions along X, Y and Z. */
  readonly cells: Vector;
  /** Uniform cell spacing in metres. */
  readonly spacing: number;
  /** First cell centre in metres relative to the world cell. Default [0, 0, 0]. */
  readonly origin?: Vector;
  /** Ambient absolute temperature in K. Default 293.15. */
  readonly referenceTemperature?: number;
  /** Internal partition and opening. Omit for one chamber. */
  readonly doorway?: SmokeFlowDoorway;
  /** Initial state. Fields default to zero. */
  readonly initial?: SmokeFlowInitial;
  /** Optional placed heat and visible vapour supply. */
  readonly source?: SmokeFlowSource;
}

/** Placement and addressing of the cell-centred fields. */
export interface SmokeFlowGrid {
  readonly cells: Vector;
  readonly spacing: number;
  readonly origin: Vector;
  readonly cell: Cell;
}

/** Last accepted pressure projection, transport and doorway measurements. */
export interface SmokeFlowWork {
  /** Conjugate-gradient pressure iterations. */
  readonly iterations: number;
  /** Largest absolute cell divergence in s⁻¹ before projection. */
  readonly divergenceBefore: number;
  /** Largest absolute cell divergence in s⁻¹ after projection. */
  readonly divergenceAfter: number;
  /** Largest Courant number checked during the step. */
  readonly maxCourant: number;
  /** Doorway flow in the +X direction, m³/s. */
  readonly doorOutflow: number;
  /** Magnitude of doorway flow in the −X direction, m³/s. */
  readonly doorInflow: number;
}

/** Copies of the accepted staggered face velocities, in m/s. */
export interface SmokeFlowVelocities {
  readonly u: Float64Array;
  readonly v: Float64Array;
  readonly w: Float64Array;
}

/** Options for loading a native smoke solver and pacing it on the world clock. */
export interface SmokeFlowLoadOptions {
  /** Unique solver identity. Default 'smoke-flow'. */
  readonly id?: string;
  /** Dyadic rate level. Default 0 (60 Hz). */
  readonly rate?: RateLevel;
  /** Cancels loading the native assets. */
  readonly signal?: AbortSignal;
}

interface Kernel {
  readonly __stack_pointer: WebAssembly.Global;
  smoke_flow_step(
    accepted: number,
    trial: number,
    config: number,
    source: number,
    scratch: number,
    work: number,
    dt: number,
    doorOpen: number,
    sourceScale: number,
  ): number;
}

interface Shape {
  readonly cells: Vector;
  readonly spacing: number;
  readonly origin: Vector;
  readonly count: number;
  readonly uCount: number;
  readonly vCount: number;
  readonly wCount: number;
  readonly words: number;
}

interface Binding {
  readonly host: SolverHost;
  readonly kernel: Kernel;
  readonly shape: Shape;
  readonly door?: ClockRange;
  readonly source?: ClockRange;
  readonly state: Region;
  readonly density: Region;
  readonly temperature: Region;
  readonly receipts: Region;
  readonly trial: number;
  readonly config: number;
  readonly rates: number;
  readonly scratch: number;
  readonly trialWork: number;
}

function smokeError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-smoke-flow'), {
    cause,
  });
}

function positive(value: number, label: string): number {
  if (!(value > 0 && Number.isFinite(value))) throw smokeError(`Supply a finite positive ${label}.`);
  return value;
}

function vector(raw: Vector, label: string): Vector {
  if (!raw || raw.length !== 3 || !Number.isFinite(raw[0]) || !Number.isFinite(raw[1]) || !Number.isFinite(raw[2]))
    throw smokeError(`Supply three finite components for the ${label}.`);
  return [raw[0], raw[1], raw[2]];
}

function clockRange(start = 0, end = Infinity): ClockRange {
  if (!(start >= 0 && Number.isFinite(start) && typeof end === 'number' && end >= start))
    throw smokeError('Set nonnegative cue times in seconds with the end at or after the start.');
  return { start, end };
}

function opening(span: Span, length: number, axis: string): Span {
  if (
    !span ||
    span.length !== 2 ||
    !Number.isSafeInteger(span[0]) ||
    !Number.isSafeInteger(span[1]) ||
    span[0] < 0 ||
    span[0] >= span[1] ||
    span[1] > length
  )
    throw smokeError(`Choose a nonempty half-open doorway ${axis} range inside the grid.`);
  return [span[0], span[1]];
}

function shapeOf(params: SmokeFlowParams): Shape {
  if (!params) throw smokeError('Supply the chamber dimensions and cell spacing.');
  const cells = vector(params.cells, 'chamber dimensions');
  const [nx, ny, nz] = cells;
  if (!cells.every((axis) => Number.isSafeInteger(axis) && axis > 0))
    throw smokeError('Use positive whole chamber dimensions along each axis.');
  const spacing = positive(params.spacing, 'cell spacing in metres');
  const origin = vector(params.origin ?? [0, 0, 0], 'first cell centre');
  const count = nx * ny * nz;
  const uCount = (nx + 1) * ny * nz;
  const vCount = nx * (ny + 1) * nz;
  const wCount = nx * ny * (nz + 1);
  const words = 2 * count + uCount + vCount + wCount;
  const storage = (2 * words + 6 * count + CONFIG_WORDS + 2 * WORK_WORDS) * WORD + STACK_BYTES + WORD;
  if (!Number.isSafeInteger(storage) || words * WORD > MAX_SLICE_BYTES || storage >= MAX_WASM_BYTES)
    throw smokeError('The chamber exceeds the Wasm arena. Reduce its dimensions or split it into smaller grids.');
  const area = spacing * spacing;
  const volume = area * spacing;
  if (!(volume > 0 && Number.isFinite(volume) && Number.isFinite(1 / spacing)))
    throw smokeError('Use a representable cell size in metres for finite face areas and cell volumes.');
  for (let axis = 0; axis < 3; axis++) {
    const first = origin[axis]!;
    if (!Number.isFinite(first + cells[axis]! * spacing) || first + spacing === first)
      throw smokeError('Place the chamber near the world cell origin so its spacing remains representable.');
  }
  return { cells, spacing, origin, count, uCount, vCount, wCount, words };
}

function copyArray(
  view: Float64Array,
  source: ArrayLike<number> | undefined,
  label: string,
  nonnegative = false,
): void {
  if (source === undefined) return;
  if (!source || source.length !== view.length)
    throw smokeError(`Supply one ${label} value per matching grid location.`);
  for (let i = 0; i < view.length; i++) {
    const value = source[i];
    if (!Number.isFinite(value) || (nonnegative && value! < 0))
      throw smokeError(`Use finite ${nonnegative ? 'nonnegative ' : ''}${label} values.`);
    view[i] = value!;
  }
}

function rangeFraction(range: ClockRange | undefined, start: number, dt: number): number {
  if (!range) return 0;
  const overlap = Math.min(start + dt, range.end) - Math.max(start, range.start);
  return Math.max(0, Math.min(1, overlap / dt));
}

function view(memory: WebAssembly.Memory, byteOffset: number, words: number): Float64Array {
  return new Float64Array(memory.buffer, byteOffset, words);
}

function checkSealedFaces(velocity: Float64Array, shape: Shape): void {
  const [nx, ny, nz] = shape.cells;
  const uStride = nx + 1;
  const vPlane = nx * (ny + 1);
  const wPlane = nx * ny;
  const vOffset = shape.uCount;
  const wOffset = vOffset + shape.vCount;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const start = (k * ny + j) * uStride;
      if (velocity[start] !== 0 || velocity[start + nx] !== 0)
        throw smokeError('Use zero initial X velocity on both sealed end faces.');
    }
    for (let i = 0; i < nx; i++) {
      const bottom = vOffset + k * vPlane + i;
      if (velocity[bottom] !== 0 || velocity[bottom + nx * ny] !== 0)
        throw smokeError('Use zero initial Y velocity on the sealed floor and ceiling.');
    }
  }
  for (let i = 0; i < wPlane; i++) {
    if (velocity[wOffset + i] !== 0 || velocity[wOffset + nz * wPlane + i] !== 0)
      throw smokeError('Use zero initial Z velocity on both sealed side faces.');
  }
}

async function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  signal?.throwIfAborted();
  try {
    let wasm: WebAssembly.Module;
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      wasm = await WebAssembly.compile(await readFile(url, { signal }));
    } else {
      const response = await fetch(url, { signal });
      if (!response.ok) throw smokeError(`Smoke flow HTTP ${response.status}. Serve its native Wasm file.`, 'failed');
      wasm =
        response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/wasm'
          ? await WebAssembly.compileStreaming(response)
          : await WebAssembly.compile(await response.arrayBuffer());
    }
    signal?.throwIfAborted();
    return wasm;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw smokeError('Serve the smoke flow assets and use a SIMD-capable Wasm runtime.', 'failed', cause);
  }
}

/** A native Cartesian-grid solver for buoyant vapour and exchange flow between two chambers. */
export class SmokeFlowSolver implements Solver<SmokeFlowParams> {
  /** Cell-centred f64 smoke marker density, X fastest, layout 1. */
  readonly densityField: FieldDescriptor;
  /** Cell-centred f64 temperature anomaly, X fastest, layout 1. */
  readonly temperatureField: FieldDescriptor;
  #binding?: Binding;

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly plain: WebAssembly.Module,
    private readonly shared?: WebAssembly.Module,
  ) {
    this.densityField = Object.freeze({
      name: id + '/density',
      kind: 'uniformGrid',
      quantity: 'smokeDensity',
      unit: 'kg/m³',
      centring: 'cell',
    });
    this.temperatureField = Object.freeze({
      name: id + '/temperature',
      kind: 'uniformGrid',
      quantity: 'temperatureAnomaly',
      unit: 'K',
      centring: 'cell',
    });
  }

  /** Load the native kernel with optional cancellation. Use one loaded instance per world. */
  static async load(options: SmokeFlowLoadOptions = {}): Promise<SmokeFlowSolver> {
    if (!options || typeof options !== 'object') throw smokeError('Supply smoke flow load options.');
    const { id = 'smoke-flow', rate = 0, signal } = options;
    if (typeof id !== 'string' || !id.trim() || !isRateLevel(rate))
      throw smokeError('Give smoke flow a nonempty solver ID and a rate level from 0 to 7.');
    const [plain, shared] = await Promise.all([
      compile(new URL(/* @vite-ignore */ './smoke-flow-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? compile(new URL(/* @vite-ignore */ './smoke-flow-kernel-shared.wasm?no-inline', import.meta.url), signal)
        : undefined,
    ]);
    return new SmokeFlowSolver(id, rate, plain, shared);
  }

  /** Declare the two cell fields and fixed world rate. */
  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [
        { field: this.densityField, access: 'write' },
        { field: this.temperatureField, access: 'write' },
      ],
      rate: this.rate,
      stableRate: () => this.rate,
    };
  }

  /** Allocate the chamber and copy its author inputs. */
  init(host: SolverHost, params: SmokeFlowParams): void {
    if (this.#binding) throw smokeError('Use a newly loaded smoke solver for each PhysicsWorld.');
    const shape = shapeOf(params);
    const [nx, ny, nz] = shape.cells;
    const reference = positive(params.referenceTemperature ?? 293.15, 'reference temperature in kelvins');
    const door = params.doorway;
    const face = door?.faceX ?? 0;
    if (door && (!Number.isSafeInteger(face) || face < 1 || face >= nx))
      throw smokeError('Put the doorway on an interior X face between two chambers.');
    const y = door ? opening(door.y, ny, 'Y') : [0, ny];
    const z = door ? opening(door.z, nz, 'Z') : [0, nz];
    const doorClock = door ? clockRange(door.opensAt, door.closesAt) : undefined;
    const sourceClock = params.source ? clockRange(params.source.startsAt, params.source.endsAt) : undefined;
    const module = isShared(host.memory) ? this.shared : this.plain;
    if (!module) throw smokeError('Load shared Wasm support or create a plain-memory PhysicsWorld.');
    const allocated: Region[] = [];
    const allocate = (name: string, bytes: number, type: 'f64' | 'u8' = 'f64') => {
      const region = host.allocate(name, bytes, type, LAYOUT);
      allocated.push(region);
      return region;
    };
    try {
      const { exports } = new WebAssembly.Instance(module, { env: { memory: host.memory } });
      const kernel = exports as unknown as Kernel;
      if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.smoke_flow_step !== 'function')
        throw smokeError('Use the Wasm kernel matching the smoke flow package.', 'failed');
      const state = allocate('smoke-grid', shape.words * WORD);
      const receipts = allocate('smoke-work', WORK_WORDS * WORD);
      const buffers = allocate(
        'smoke-native-trial',
        (shape.words + CONFIG_WORDS + 6 * shape.count + WORK_WORDS) * WORD,
      );
      const stack = allocate('smoke-stack', STACK_BYTES + WORD, 'u8');
      const top = stack.byteOffset + stack.byteLength;
      kernel.__stack_pointer.value = top - (top % 16);
      const trial = buffers.byteOffset;
      const config = trial + shape.words * WORD;
      const rates = config + CONFIG_WORDS * WORD;
      const scratch = rates + 2 * shape.count * WORD;
      const trialWork = scratch + 4 * shape.count * WORD;
      const density: Region = { ...state, name: 'smoke-density', byteLength: shape.count * WORD };
      const temperature: Region = {
        ...density,
        name: 'smoke-temperature',
        byteOffset: state.byteOffset + density.byteLength,
      };

      view(host.memory, config, CONFIG_WORDS).set([
        nx,
        ny,
        nz,
        shape.spacing,
        reference,
        ...host.gravity,
        face,
        ...y,
        ...z,
      ]);
      const initial = params.initial;
      const stateWords = view(host.memory, state.byteOffset, shape.words);
      const velocity = stateWords.subarray(2 * shape.count);
      copyArray(stateWords.subarray(0, shape.count), initial?.density, 'marker density', true);
      const initialAnomaly = stateWords.subarray(shape.count, 2 * shape.count);
      copyArray(initialAnomaly, initial?.temperature, 'temperature anomaly');
      for (const value of initialAnomaly) {
        const kelvins = reference + value;
        if (!(kelvins > 0 && Number.isFinite(kelvins)))
          throw smokeError('Give each cell a finite initial temperature above absolute zero.');
      }
      copyArray(velocity.subarray(0, shape.uCount), initial?.u, 'X velocity');
      copyArray(velocity.subarray(shape.uCount, shape.uCount + shape.vCount), initial?.v, 'Y velocity');
      copyArray(velocity.subarray(shape.uCount + shape.vCount), initial?.w, 'Z velocity');
      checkSealedFaces(velocity, shape);
      copyArray(view(host.memory, rates, shape.count), params.source?.density, 'density source', true);
      copyArray(
        view(host.memory, rates + shape.count * WORD, shape.count),
        params.source?.temperature,
        'temperature source',
      );

      this.#binding = {
        host,
        kernel,
        shape,
        door: doorClock,
        source: sourceClock,
        state,
        density,
        temperature,
        receipts,
        trial,
        config,
        rates,
        scratch,
        trialWork,
      };
    } catch (cause) {
      for (const region of allocated.reverse()) host.free(region);
      if (cause instanceof MargoError) throw cause;
      throw smokeError('Use worldMemory() and a chamber small enough for its native arena.', 'failed', cause);
    }
  }

  #attached(): Binding {
    if (!this.#binding) throw smokeError('Add the smoke flow solver to a PhysicsWorld before using it.');
    return this.#binding;
  }

  /** Advance a complete native trial and publish only after its checks pass. */
  step(context: StepContext, dt: number): void {
    if (!(dt > 0 && Number.isFinite(dt)) || !Number.isSafeInteger(context?.tick) || context.tick < 0)
      throw smokeError('Pass a positive interval and a nonnegative integer world tick.');
    const { host, kernel, shape, door, source, state, receipts, trial, config, rates, scratch, trialWork } =
      this.#attached();
    const start = context.tick * dt;
    if (!Number.isFinite(start + dt)) throw smokeError('Use a finite smoke flow clock interval.');
    const doorOpen = door !== undefined && start >= door.start && start < door.end;
    const status = kernel.smoke_flow_step(
      state.byteOffset,
      trial,
      config,
      rates,
      scratch,
      trialWork,
      dt,
      Number(doorOpen),
      rangeFraction(source, start, dt),
    );
    if (status === 2)
      throw smokeError('Increase the dyadic rate or reduce authored speed and buoyancy to resolve cell transport.');
    if (status === 3)
      throw smokeError(
        'Increase the dyadic rate or revise chamber dimensions and forcing to resolve the pressure projection.',
      );
    if (status === 1)
      throw smokeError('Use finite representable velocities, marker density, temperature and grid settings.');
    if (status !== 0) throw smokeError('Rebuild the matching native smoke flow kernel.', 'failed');
    view(host.memory, state.byteOffset, shape.words).set(view(host.memory, trial, shape.words));
    view(host.memory, receipts.byteOffset, WORK_WORDS).set(view(host.memory, trialWork, WORK_WORDS));
  }

  /** This phase uses authored heating and doorway cues. */
  importPorts(_tick: number): void {}

  /** Publish the scalar fields with the current signed solver cell. */
  exportPorts(tick: number): readonly Port[] {
    const { host, density, temperature } = this.#attached();
    const cell = host.cell;
    return [
      { field: this.densityField.name, region: density, tick, cell },
      { field: this.temperatureField.name, region: temperature, tick, cell },
    ];
  }

  /** The combined state and accepted work are the replay regions. */
  stateRegions(): readonly Region[] {
    const { state, receipts } = this.#attached();
    return [state, receipts];
  }

  /** The pressure workspace has no state between steps. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Placement for decoding the X-fast scalar fields. */
  grid(): SmokeFlowGrid {
    const { host, shape } = this.#attached();
    return { cells: [...shape.cells], spacing: shape.spacing, origin: [...shape.origin], cell: host.cell };
  }

  /** Copy the accepted marker density. */
  density(): Float64Array {
    const { host, density, shape } = this.#attached();
    return view(host.memory, density.byteOffset, shape.count).slice();
  }

  /** Copy the accepted temperature anomaly. */
  temperature(): Float64Array {
    const { host, temperature, shape } = this.#attached();
    return view(host.memory, temperature.byteOffset, shape.count).slice();
  }

  /** Copy each accepted staggered velocity component into its own array. */
  velocities(): SmokeFlowVelocities {
    const { host, state, shape } = this.#attached();
    const begin = state.byteOffset + 2 * shape.count * WORD;
    const v = begin + shape.uCount * WORD;
    const w = v + shape.vCount * WORD;
    return {
      u: view(host.memory, begin, shape.uCount).slice(),
      v: view(host.memory, v, shape.vCount).slice(),
      w: view(host.memory, w, shape.wCount).slice(),
    };
  }

  /** Return the accepted projection and doorway receipts of the most recent tick. */
  work(): SmokeFlowWork {
    const { host, receipts } = this.#attached();
    const [iterations, divergenceBefore, divergenceAfter, maxCourant, doorOutflow, doorInflow] = view(
      host.memory,
      receipts.byteOffset,
      WORK_WORDS,
    );
    return {
      iterations: iterations!,
      divergenceBefore: divergenceBefore!,
      divergenceAfter: divergenceAfter!,
      maxCourant: maxCourant!,
      doorOutflow: doorOutflow!,
      doorInflow: doorInflow!,
    };
  }
}
