import { MargoError } from '@margoengine/math/errors';
import { canShareMemory, STACK_BYTES } from '../world/memory.js';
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

const WORD = Float64Array.BYTES_PER_ELEMENT;
const GRAIN_WORDS = 15;
const PLANE_WORDS = 4;
const CONFIG_WORDS = 7;
const SCRATCH_WORDS = 8;
const WORK_WORDS = 4;
const LAYOUT = 1;

type Vector = readonly [number, number, number];
type Rotation = readonly [number, number, number, number];

const ZERO: Vector = [0, 0, 0];
const IDENTITY: Rotation = [0, 0, 0, 1];

/** Initial state of a spherical contact proxy. Coordinates are local to the solver's world cell. */
export interface RockfallGrain {
  /** Centre in metres. */
  readonly position: Vector;
  /** Contact radius in metres. */
  readonly radius: number;
  /** Mass in kilograms. Inertia is that of a uniform solid sphere. */
  readonly mass: number;
  /** Centre velocity in metres per second. Default zero. */
  readonly velocity?: Vector;
  /** Angular velocity in radians per second in world axes. Default zero. */
  readonly angularVelocity?: Vector;
  /** Unit rotation as [x, y, z, w]. A nonzero input is normalized. Default identity. */
  readonly rotation?: Rotation;
}

/** A fixed infinite boundary. All grain centres belong on its inward side. */
export interface RockfallPlane {
  /** Inward normal. A finite nonzero vector is normalized. */
  readonly normal: Vector;
  /** Signed distance in metres along the unit normal, measured from the solver's cell origin. */
  readonly offset: number;
}

/** Spherical grains, fixed boundaries and coefficients for the compliant contacts. */
export interface RockfallParams {
  /** At least one grain in authored order. */
  readonly grains: readonly RockfallGrain[];
  /** An intersection of inward half spaces. Default empty. */
  readonly planes?: readonly RockfallPlane[];
  /** Normal stiffness in N/m. Default 50,000. */
  readonly normalStiffness?: number;
  /** Normal damping as a fraction of critical damping, from 0 to 1. Default 0.2. */
  readonly dampingRatio?: number;
  /** Coulomb sliding friction. Default 0.5. */
  readonly slidingFriction?: number;
  /** Dimensionless rolling resistance. Default 0.015. */
  readonly rollingFriction?: number;
}

/** Accepted grain position, orientation and motion. */
export type RockfallGrainState = Required<RockfallGrain>;

/** Spatial and contact work from the most recent accepted native step. */
export interface RockfallWork {
  /** Pairs whose intervals overlapped along the sweep axis. */
  readonly candidatePairs: number;
  /** Overlapping grain pairs resolved by the narrow phase. */
  readonly pairContacts: number;
  /** Overlapping grain-plane pairs resolved by the narrow phase. */
  readonly planeContacts: number;
  /** Greatest contact overlap, in metres. */
  readonly peakOverlap: number;
}

/** Optional solver identity, native rate and load cancellation. */
export interface RockfallLoadOptions {
  /** Unique world ID. Default 'rockfall'. */
  readonly id?: string;
  /** Dyadic rate level. Default 3 (480 Hz). */
  readonly rate?: RateLevel;
  /** Cancels loading the native kernel. */
  readonly signal?: AbortSignal;
}

interface Kernel {
  readonly __stack_pointer: WebAssembly.Global;
  rockfall_step(
    from: number,
    trial: number,
    count: number,
    planes: number,
    planeCount: number,
    config: number,
    scratch: number,
    dt: number,
    work: number,
  ): number;
}

interface NativeBuffers {
  readonly trial: number;
  readonly planes: number;
  readonly config: number;
  readonly scratch: number;
  readonly trialWork: number;
}

function rockfallError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-rockfall'), {
    cause,
  });
}

function finiteTuple(value: readonly number[], count: number, label: string): void {
  if (!value || value.length !== count) throw rockfallError(`Supply ${count} finite components for ${label}.`);
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(value[i])) throw rockfallError(`Supply ${count} finite components for ${label}.`);
  }
}

function unitTuple(value: readonly number[], count: number, label: string): number[] {
  finiteTuple(value, count, label);
  const scale = Math.max(...Array.from(value, Math.abs));
  if (scale === 0) throw rockfallError(`Supply a nonzero vector for ${label}.`);
  const result = Array.from(value, (component) => component / scale);
  const norm = Math.sqrt(result.reduce((squared, component) => squared + component * component, 0));
  return result.map((component) => component / norm);
}

function positive(value: number, label: string): number {
  if (!(value > 0 && Number.isFinite(value))) throw rockfallError(`Give ${label} a finite positive value.`);
  return value;
}

function coefficient(value: number, label: string, maximum = Number.MAX_VALUE): number {
  if (!(value >= 0 && value <= maximum))
    throw rockfallError(`Give ${label} a finite nonnegative value${maximum === 1 ? ' from 0 to 1' : ''}.`);
  return value;
}

function vector(words: Float64Array, start: number): Vector {
  return [words[start]!, words[start + 1]!, words[start + 2]!];
}

async function loadKernel(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  signal?.throwIfAborted();
  try {
    let module: WebAssembly.Module;
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      module = await WebAssembly.compile(await readFile(url, { signal }));
    } else {
      const response = await fetch(url, { signal });
      if (!response.ok) throw rockfallError(`Rockfall kernel HTTP ${response.status}. Serve its Wasm asset.`, 'failed');
      module =
        response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/wasm'
          ? await WebAssembly.compileStreaming(response)
          : await WebAssembly.compile(await response.arrayBuffer());
    }
    signal?.throwIfAborted();
    return module;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw rockfallError('Use a SIMD-capable Wasm runtime and serve the optional rockfall kernel.', 'failed', cause);
  }
}

/** Advance compliant granular contacts and spin on the PhysicsWorld clock using a native spatial sweep. */
export class RockfallSolver implements Solver<RockfallParams> {
  /** Layout 1 grain rows contain x, y, z, radius, mass, vx, vy, vz, wx, wy, wz, qx, qy, qz, qw as f64. */
  readonly grainsField: FieldDescriptor;
  #state?: {
    host: SolverHost;
    kernel: Kernel;
    grains: Region;
    work: Region;
    buffers: NativeBuffers;
    count: number;
    planeCount: number;
  };

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly plain: WebAssembly.Module,
    private readonly shared?: WebAssembly.Module,
  ) {
    this.grainsField = Object.freeze({
      name: id + '/grains',
      kind: 'particleSet',
      quantity: 'rockfallGrains',
      unit: 'm, kg, m/s, rad/s, 1',
      centring: 'particle',
    });
  }

  /** Load the optional SIMD Wasm solver. Each world takes its own instance. */
  static async load(options: RockfallLoadOptions = {}): Promise<RockfallSolver> {
    if (!options || typeof options !== 'object') throw rockfallError('Supply a rockfall load options object.');
    const { id = 'rockfall', rate = 3, signal } = options;
    if (typeof id !== 'string' || !id.trim() || !isRateLevel(rate))
      throw rockfallError('Give rockfall a nonempty world ID and a rate level from 0 to 7.');
    const [plain, shared] = await Promise.all([
      loadKernel(new URL(/* @vite-ignore */ './rockfall-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? loadKernel(new URL(/* @vite-ignore */ './rockfall-kernel-shared.wasm?no-inline', import.meta.url), signal)
        : undefined,
    ]);
    return new RockfallSolver(id, rate, plain, shared);
  }

  /** Declare the accepted grain port and fixed dyadic rate. */
  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [{ field: this.grainsField, access: 'write' }],
      rate: this.rate,
      stableRate: () => this.rate,
    };
  }

  /** Initialize in the given world. Copy author input and publish world-owned state. */
  init(host: SolverHost, params: RockfallParams): void {
    if (this.#state) throw rockfallError('Load a fresh rockfall solver for each PhysicsWorld.');
    if (!Array.isArray(params?.grains) || !params.grains.length)
      throw rockfallError('Supply one or more grains with finite SI positions, radii and masses.');
    const planes = params.planes ?? [];
    if (!Array.isArray(planes)) throw rockfallError('Supply boundaries as an array of rockfall planes.');

    const count = params.grains.length;
    const planeCount = planes.length;
    const grainWords = count * GRAIN_WORDS;
    const workWords = WORK_WORDS + planeCount * 3;
    const config = [
      ...host.gravity,
      positive(params.normalStiffness ?? 50_000, 'normal stiffness'),
      coefficient(params.dampingRatio ?? 0.2, 'normal damping ratio', 1),
      coefficient(params.slidingFriction ?? 0.5, 'sliding friction'),
      coefficient(params.rollingFriction ?? 0.015, 'rolling resistance'),
    ];
    const trialWords = grainWords + planeCount * PLANE_WORDS + CONFIG_WORDS + count * SCRATCH_WORDS + workWords;
    const stackBytes = STACK_BYTES + WORD;
    if ((grainWords + workWords + trialWords) * WORD + stackBytes >= 0x1_0000_0000)
      throw rockfallError('The grains and planes exceed native linear memory. Reduce their count.');
    const inputs = new Float64Array(grainWords);
    for (let i = 0; i < count; i++) {
      const grain = params.grains[i];
      const label = `grain ${i}`;
      if (!grain) throw rockfallError(`Supply the properties for ${label}.`);
      const radius = positive(grain.radius, `${label} radius`);
      const mass = positive(grain.mass, `${label} mass`);
      const velocity = grain.velocity ?? ZERO;
      const spin = grain.angularVelocity ?? ZERO;
      finiteTuple(grain.position, 3, `${label} position`);
      finiteTuple(velocity, 3, `${label} velocity`);
      finiteTuple(spin, 3, `${label} angular velocity`);
      const q = unitTuple(grain.rotation ?? IDENTITY, 4, `${label} rotation`);
      inputs.set([...grain.position, radius, mass, ...velocity, ...spin, ...q], i * GRAIN_WORDS);
    }
    const boundaries = new Float64Array(planeCount * PLANE_WORDS);
    for (let i = 0; i < planeCount; i++) {
      const plane = planes[i];
      if (!plane || !Number.isFinite(plane.offset))
        throw rockfallError(`Supply a finite signed offset for rockfall plane ${i}.`);
      boundaries.set([...unitTuple(plane.normal, 3, `plane ${i} normal`), plane.offset], i * PLANE_WORDS);
    }
    const shared = typeof SharedArrayBuffer !== 'undefined' && host.memory.buffer instanceof SharedArrayBuffer;
    const module = shared ? this.shared : this.plain;
    if (!module) throw rockfallError('Shared Wasm is unavailable. Create a plain-memory PhysicsWorld.');
    let kernel: Kernel;
    try {
      kernel = new WebAssembly.Instance(module, { env: { memory: host.memory } }).exports as unknown as Kernel;
    } catch (cause) {
      throw rockfallError('Use worldMemory() and rebuild the matching rockfall kernel.', 'failed', cause);
    }
    if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.rockfall_step !== 'function')
      throw rockfallError('Rebuild and serve the rockfall kernel paired with this package version.', 'failed');
    const owned: Region[] = [];
    const allocate = (name: string, bytes: number, type: 'f64' | 'u8') => {
      const region = host.allocate(name, bytes, type, LAYOUT);
      owned.push(region);
      return region;
    };
    try {
      const grains = allocate('grains', grainWords * WORD, 'f64');
      const work = allocate('rockfall-work', workWords * WORD, 'f64');
      const trialMemory = allocate('rockfall-trial', trialWords * WORD, 'f64');
      const stack = allocate('rockfall-stack', stackBytes, 'u8');
      const stackEnd = stack.byteOffset + stack.byteLength;
      kernel.__stack_pointer.value = stackEnd - (stackEnd % 16);
      const trial = trialMemory.byteOffset;
      const planeOffset = trial + grainWords * WORD;
      const configOffset = planeOffset + boundaries.byteLength;
      const scratch = configOffset + CONFIG_WORDS * WORD;
      const trialWork = scratch + count * SCRATCH_WORDS * WORD;
      const buffers = { trial, planes: planeOffset, config: configOffset, scratch, trialWork };
      const memory = host.memory.buffer;
      new Float64Array(memory, grains.byteOffset, grainWords).set(inputs);
      new Float64Array(memory, planeOffset, boundaries.length).set(boundaries);
      new Float64Array(memory, configOffset, CONFIG_WORDS).set(config);
      this.#state = { host, kernel, grains, work, buffers, count, planeCount };
    } catch (cause) {
      for (const region of owned.reverse()) host.free(region);
      throw rockfallError(
        'World storage could not grow. Reduce the number of rockfall grains or planes.',
        'failed',
        cause,
      );
    }
  }

  #data() {
    if (!this.#state) throw rockfallError('Add the rockfall solver to a PhysicsWorld before stepping or reading it.');
    return this.#state;
  }

  #view(region: Region): Float64Array {
    return new Float64Array(this.#data().host.memory.buffer, region.byteOffset, region.byteLength / WORD);
  }

  /** Solve one step. A refused native trial leaves the accepted rows and impulses intact. */
  step(_context: StepContext, dt: number): void {
    const { host, kernel, grains, work, buffers, count, planeCount } = this.#data();
    const status = kernel.rockfall_step(
      grains.byteOffset,
      buffers.trial,
      count,
      buffers.planes,
      planeCount,
      buffers.config,
      buffers.scratch,
      dt,
      buffers.trialWork,
    );
    if (status === 2)
      throw rockfallError(
        'The rockfall step exceeds its compliant-contact or travel bound. Increase the rate, reduce stiffness or speed, or separate deeply overlapping grains.',
      );
    if (status === 1)
      throw rockfallError(
        'The rockfall trial has unresolvable geometry or motion. Keep centres inside their planes, separate deeply overlapping grains, and use finite positions, sizes, masses and speeds near the scene scale.',
      );
    if (status !== 0)
      throw rockfallError('Rebuild and serve the rockfall kernel paired with this package version.', 'failed');
    const memory = host.memory.buffer;
    this.#view(grains).set(new Float64Array(memory, buffers.trial, grains.byteLength / WORD));
    this.#view(work).set(new Float64Array(memory, buffers.trialWork, work.byteLength / WORD));
  }

  /** The current authored boundaries are fixed. */
  importPorts(_tick: number): void {}

  /** Publish accepted grain rows referenced to the solver's current world cell. */
  exportPorts(tick: number): readonly Port[] {
    const { host, grains } = this.#data();
    return [{ field: this.grainsField.name, region: grains, tick, cell: host.cell }];
  }

  /** The accepted grain rows, contact work and boundary reactions are snapshot state. */
  stateRegions(): readonly Region[] {
    const { grains, work } = this.#data();
    return [grains, work];
  }

  /** The native trial buffers have no persistent history. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Copy all accepted grain rows in authored order. */
  grains(): Float64Array {
    return this.#view(this.#data().grains).slice();
  }

  /** Read one grain's contact proxy, motion and rotation. */
  sample(index: number): RockfallGrainState {
    const { count, grains } = this.#data();
    if (!Number.isInteger(index) || index < 0 || index >= count)
      throw rockfallError('Use an existing grain index between zero and the grain count minus one.');
    const words = this.#view(grains);
    const start = index * GRAIN_WORDS;
    return {
      position: vector(words, start),
      radius: words[start + 3]!,
      mass: words[start + 4]!,
      velocity: vector(words, start + 5),
      angularVelocity: vector(words, start + 8),
      rotation: [words[start + 11]!, words[start + 12]!, words[start + 13]!, words[start + 14]!],
    };
  }

  /** Read the spatial sweep and contact work from the last accepted tick. */
  work(): RockfallWork {
    const words = this.#view(this.#data().work);
    return { candidatePairs: words[0]!, pairContacts: words[1]!, planeContacts: words[2]!, peakOverlap: words[3]! };
  }

  /** Read the impulse the grains applied to an authored plane in the last accepted tick, in N s. */
  planeImpulse(index: number): Vector {
    const { planeCount, work } = this.#data();
    if (!Number.isInteger(index) || index < 0 || index >= planeCount)
      throw rockfallError('Use an existing plane index between zero and the plane count minus one.');
    return vector(this.#view(work), WORK_WORDS + index * 3);
  }
}
