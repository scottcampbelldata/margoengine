import type { Vec3 } from '../math.js';
import { DYNAMIC_BASE } from '../world/memory.js';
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
import {
  createGpuRigidBroadPhase,
  type GpuRigidBroadPhase,
  type GpuRigidGrid,
  type GpuRigidWork,
  GridAddress,
} from './broad-phase.js';
import { BODY_WORDS, contactError, ensureCapacity, loadGpuRigidKernel } from './contacts.js';

const DEFAULT_RATE = 2;
const DEFAULT_PASSES = 12;
const MAX_PASSES = 128;
const LAYOUT = 1;
const WORK_WORDS = 4;
const SETTINGS_WORDS = 12;
const F64_BYTES = Float64Array.BYTES_PER_ELEMENT;
const BODY_BYTES = BODY_WORDS * F64_BYTES;
const MAX_PAIR_STORAGE = 0x7fff_fff8;
const FLOAT32_SUBNORMAL = 1.401298464324817e-45;
const FLOAT32_ROUNDING_MARGIN = 1.1920928955078125e-7;

/** Parameters for a sealed, axis-aligned local tray of frictionless spheres. */
export interface RigidSphereSettlingParams {
  /** Initial interleaved [x,y,z,radius] rows in local metres. */
  readonly spheres: Float32Array;
  /** Initial velocity triples in m/s. Default all zero. */
  readonly velocities?: Float64Array;
  /** Positive sphere masses in kg. Default 1 kg per sphere. */
  readonly masses?: Float64Array;
  /** The lower interior faces of the tray in local metres. */
  readonly lower: Vec3;
  /** The upper interior faces of the tray in local metres. */
  readonly upper: Vec3;
  /** Largest allowed centre translation per tick in metres. Sizes the neighbor search. */
  readonly maxTravel: number;
  /** Number of sequential contact passes. Default 12. */
  readonly passes?: number;
}

/** Work performed by the accepted native step. */
export interface RigidSphereSettlingWork {
  readonly pairVisits: number;
  readonly pairImpulses: number;
  readonly planeImpulses: number;
  readonly maxTravelObserved: number;
}

interface State {
  readonly host: SolverHost;
  readonly bodies: Region;
  readonly work: Region;
  readonly count: number;
  readonly grid: GpuRigidGrid;
  readonly address: GridAddress;
  readonly settings: Float64Array<ArrayBuffer>;
}

function finiteTriple(value: Vec3): boolean {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  );
}

function initialBodies(params: RigidSphereSettlingParams): {
  bodies: Float64Array<ArrayBuffer>;
  grid: GpuRigidGrid;
  settings: Float64Array<ArrayBuffer>;
} {
  const { spheres, velocities, masses, lower, upper, maxTravel, passes = DEFAULT_PASSES } = params ?? {};
  const count = spheres?.length / 4;
  if (
    !(spheres instanceof Float32Array) ||
    !Number.isInteger(count) ||
    count <= 0 ||
    (velocities !== undefined && (!(velocities instanceof Float64Array) || velocities.length !== count * 3)) ||
    (masses !== undefined && (!(masses instanceof Float64Array) || masses.length !== count))
  ) {
    throw contactError('Supply nonempty XYZR rows and matching optional velocity and mass arrays for settling.');
  }
  if (!finiteTriple(lower) || !finiteTriple(upper) || lower.some((value, axis) => !(upper[axis]! > value))) {
    throw contactError('Give the settling tray finite lower and upper coordinates with positive interior widths.');
  }
  if (
    !(Number.isFinite(maxTravel) && maxTravel > 0) ||
    !Number.isInteger(passes) ||
    passes < 1 ||
    passes > MAX_PASSES
  ) {
    throw contactError(`Choose a positive travel in metres and between 1 and ${MAX_PASSES} contact passes per tick.`);
  }
  if (DYNAMIC_BASE + count * BODY_BYTES * 2 >= 0x1_0000_0000) {
    throw contactError('Use fewer spheres so both current and trial rows fit the native batch memory.');
  }
  const bodies = new Float64Array(BODY_WORDS * count);
  let maxRadius = 0;
  for (let row = 0; row < count; row++) {
    const body = row * BODY_WORDS;
    const source = row * 4;
    const radius = spheres[source + 3]!;
    const mass = masses?.[row] ?? 1;
    if (!(Number.isFinite(radius) && radius > 0 && Number.isFinite(mass) && mass > 0))
      throw contactError(`Give sphere ${row} a positive finite radius and mass.`);
    for (let axis = 0; axis < 3; axis++) {
      const center = spheres[source + axis]!;
      const velocity = velocities?.[row * 3 + axis] ?? 0;
      if (!Number.isFinite(center) || !(center - lower[axis]! >= radius && upper[axis]! - center >= radius)) {
        throw contactError(`Place sphere ${row} completely inside the settling tray.`);
      }
      if (!Number.isFinite(velocity)) throw contactError(`Give sphere ${row} a finite velocity in m/s.`);
      bodies[body + axis] = center;
      bodies[body + 4 + axis] = velocity;
    }
    bodies[body + 3] = radius;
    bodies[body + 7] = mass;
    if (radius > maxRadius) maxRadius = radius;
  }

  // A pair can close by at most twice maxTravel. The extra radius also covers conversion of the two centres to f32.
  const scale = Math.max(...lower.map(Math.abs), ...upper.map(Math.abs));
  const slack = scale * FLOAT32_ROUNDING_MARGIN + FLOAT32_SUBNORMAL;
  const requiredRadius = maxRadius + maxTravel + slack;
  const paddedRadius = Math.fround(requiredRadius * (1 + 2 * FLOAT32_ROUNDING_MARGIN));
  const width = 2 * paddedRadius;
  if (!Number.isFinite(width) || paddedRadius < requiredRadius || !Number.isFinite(Math.fround(scale)))
    throw contactError('Use a nearer local origin or smaller travel so the sphere candidate grid fits float32.');
  const origin = [lower[0] - width, lower[1] - width, lower[2] - width] as const;
  const axisCells = (axis: 0 | 1 | 2) => Math.ceil((upper[axis] - lower[axis]) / width) + 2;
  const cells = [axisCells(0), axisCells(1), axisCells(2)] as const;
  return {
    bodies,
    grid: { origin, cells, cellWidth: width },
    settings: Float64Array.of(0, 0, 0, 0, ...lower, ...upper, maxTravel, passes),
  };
}

function view(host: SolverHost, region: Region): Float64Array {
  return new Float64Array(host.memory.buffer, region.byteOffset, region.byteLength / F64_BYTES);
}

function paddedSpheres(data: State): Float32Array<ArrayBuffer> {
  const bodies = view(data.host, data.bodies);
  const packed = new Float32Array(data.count * 4);
  for (let row = 0; row < data.count; row++) {
    const body = row * BODY_WORDS;
    const sphere = row * 4;
    packed[sphere] = bodies[body]!;
    packed[sphere + 1] = bodies[body + 1]!;
    packed[sphere + 2] = bodies[body + 2]!;
    packed[sphere + 3] = data.grid.cellWidth * 0.5;
  }
  return packed;
}

function rowsAfter(rows: number[], body: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >>> 1);
    if (rows[mid]! <= body) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function cpuCandidates(data: State, spheres: Float32Array): Uint32Array<ArrayBuffer> {
  const keys = data.address.pack(spheres);
  const occupied = new Map<number, number[]>();
  for (let row = 0; row < keys.length; row++) {
    const key = keys[row]!;
    const cell = occupied.get(key);
    if (cell) cell.push(row);
    else occupied.set(key, [row]);
  }
  const [nx, ny, nz] = data.grid.cells;
  const layer = nx * ny;
  // Same row and neighbor-cell order as the GPU. Count before allocating, including when a dense bin is refused.
  const visit = (output?: Uint32Array): number => {
    let words = 0;
    for (let row = 0; row < keys.length; row++) {
      const key = keys[row]!;
      const x = key % nx;
      const y = ((key - x) / nx) % ny;
      const z = (key - y * nx - x) / layer;
      for (let iz = Math.max(0, z - 1); iz <= Math.min(nz - 1, z + 1); iz++)
        for (let iy = Math.max(0, y - 1); iy <= Math.min(ny - 1, y + 1); iy++)
          for (let ix = Math.max(0, x - 1); ix <= Math.min(nx - 1, x + 1); ix++) {
            const members = occupied.get(iz * layer + iy * nx + ix);
            if (!members) continue;
            const first = rowsAfter(members, row);
            if (!output) words += 2 * (members.length - first);
            else
              for (let i = first; i < members.length; i++) {
                output[words++] = row;
                output[words++] = members[i]!;
              }
          }
    }
    return words;
  };
  const count = visit();
  if (count * Uint32Array.BYTES_PER_ELEMENT > MAX_PAIR_STORAGE) {
    throw contactError('Use a smaller settling batch or travel margin so its full candidate list fits native memory.');
  }
  const pairs = new Uint32Array(count);
  visit(pairs);
  return pairs;
}

function samePacked(a: Float32Array, b: Float32Array): boolean {
  return a.length === b.length && a.every((coordinate, i) => coordinate === b[i]);
}

/** Deterministic dense-sphere settling with a native response and optional WebGPU candidate generation. */
export class RigidSphereSettlingSolver implements Solver<RigidSphereSettlingParams> {
  /** Layout 1 publishes f64 [x,y,z,radius,vx,vy,vz,mass] rows in the solver's origin cell. */
  readonly poseField: FieldDescriptor;
  #state?: State;
  #gpu?: { device: GPUDevice; search: GpuRigidBroadPhase };
  #prepared?: { spheres: Float32Array; pairs: Uint32Array };
  #preparing = false;
  #disposed = false;
  #backend: 'cpu' | 'webgpu' = 'cpu';

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly native: Awaited<ReturnType<typeof loadGpuRigidKernel>>,
  ) {
    this.poseField = Object.freeze({
      name: id + '/poses',
      kind: 'particleSet',
      quantity: 'sphereState',
      unit: 'm, m/s, kg',
      centring: 'particle',
    });
  }

  /** Load the private native contact kernel. Defaults are id 'sphereSettling' and rate level 2 (240 Hz). */
  static async load(
    options: { id?: string; rate?: RateLevel; signal?: AbortSignal } = {},
  ): Promise<RigidSphereSettlingSolver> {
    const { id = 'sphereSettling', rate = DEFAULT_RATE, signal } = options;
    if (typeof id !== 'string' || !id.trim() || !isRateLevel(rate))
      throw contactError('Give the settling solver a nonempty ID and a world rate level from 0 to 7.');
    return new RigidSphereSettlingSolver(id, rate, await loadGpuRigidKernel(signal));
  }

  /** Declare the fixed clock rate and the published sphere rows. */
  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [{ field: this.poseField, access: 'write' }],
      rate: this.rate,
      stableRate: () => this.rate,
    };
  }

  /** Allocate and initialize the accepted body and work rows. */
  init(host: SolverHost, params: RigidSphereSettlingParams): void {
    if (this.#disposed || this.#state)
      throw contactError('Load a fresh settling solver for each world and dispose it after use.');
    const initial = initialBodies(params);
    const address = new GridAddress(initial.grid);
    const bodies = host.allocate('bodies', initial.bodies.byteLength, 'f64', LAYOUT);
    const work = host.allocate('work', WORK_WORDS * F64_BYTES, 'f64', LAYOUT);
    view(host, bodies).set(initial.bodies);
    this.#state = {
      host,
      bodies,
      work,
      count: initial.bodies.length / BODY_WORDS,
      grid: initial.grid,
      address,
      settings: initial.settings,
    };
  }

  #data(): State {
    if (!this.#state || this.#disposed)
      throw contactError('Add a live settling solver to a PhysicsWorld before querying or stepping it.');
    return this.#state;
  }

  /** Prepare WebGPU candidates at the current pose. The next tick checks the packed pose before consuming them. */
  async prepareGpu(device: GPUDevice, options: { signal?: AbortSignal } = {}): Promise<GpuRigidWork> {
    const { signal } = options;
    signal?.throwIfAborted();
    const data = this.#data();
    if (this.#preparing)
      throw contactError('Wait for the preceding GPU settling preparation before submitting another.');
    this.#preparing = true;
    this.#prepared = undefined;
    try {
      if (!this.#gpu || this.#gpu.device !== device) {
        this.#gpu?.search.dispose();
        this.#gpu = undefined;
        const search = await createGpuRigidBroadPhase(device, data.grid, { signal });
        if (this.#disposed) {
          search.dispose();
          throw contactError('Keep the solver alive until GPU settling preparation completes.', 'disposed');
        }
        this.#gpu = { device, search };
      }
      const spheres = paddedSpheres(data);
      const result = await this.#gpu.search.candidates(spheres, { signal });
      this.#data();
      signal?.throwIfAborted();
      this.#prepared = { spheres, pairs: result.pairs };
      return result.work;
    } finally {
      this.#preparing = false;
    }
  }

  /** Advance one dyadic world tick. Invalid candidate or trial data leave the accepted rows intact. */
  step(_context: StepContext, dt: number): void {
    const data = this.#data();
    const packed = paddedSpheres(data);
    const staged = this.#prepared;
    this.#prepared = undefined;
    const useGpu = staged !== undefined && samePacked(packed, staged.spheres);
    const pairs = useGpu ? staged.pairs : cpuCandidates(data, packed);
    const bodyCount = data.count;
    const input = DYNAMIC_BASE;
    const trial = input + data.bodies.byteLength;
    const candidate = trial + data.bodies.byteLength;
    const settings = candidate + pairs.byteLength;
    const receipt = settings + SETTINGS_WORDS * F64_BYTES;
    const { memory, kernel } = this.native;
    ensureCapacity(memory, receipt + WORK_WORDS * F64_BYTES);
    new Float64Array(memory.buffer, input, bodyCount * BODY_WORDS).set(view(data.host, data.bodies));
    new Uint32Array(memory.buffer, candidate, pairs.length).set(pairs);
    data.settings[0] = dt;
    data.settings.set(data.host.gravity, 1);
    new Float64Array(memory.buffer, settings, SETTINGS_WORDS).set(data.settings);
    const status = kernel.gpu_rigid_settle(input, bodyCount, candidate, pairs.length / 2, settings, trial, receipt);
    if (status === 2) throw contactError('Separate coincident sphere centres to give each contact a normal.');
    if (status === 5)
      throw contactError(
        'Increase maxTravel or use a faster world rate so every sphere fits the candidate travel margin.',
      );
    if (status === 1)
      throw contactError('Use finite sphere and box data and keep each sphere initially inside the tray.');
    if (status !== 0)
      throw contactError(
        'Use a nearer local origin, smaller speeds or a faster rate so the settled step is representable.',
      );
    const work = new Float64Array(memory.buffer, receipt, WORK_WORDS);
    if (!work.every((word) => Number.isFinite(word) && word >= 0))
      throw contactError('Serve the matching native settling asset and retry after an invalid work receipt.', 'failed');
    view(data.host, data.bodies).set(new Float64Array(memory.buffer, trial, bodyCount * BODY_WORDS));
    view(data.host, data.work).set(work);
    this.#backend = useGpu ? 'webgpu' : 'cpu';
  }

  /** This sphere tier has no input ports. */
  importPorts(_tick: number): void {}

  /** Publish accepted sphere rows in the current signed cell. */
  exportPorts(tick: number): readonly Port[] {
    const data = this.#data();
    return [{ field: this.poseField.name, region: data.bodies, tick, cell: data.host.cell }];
  }

  /** The world snapshots the body rows. */
  stateRegions(): readonly Region[] {
    return [this.#data().bodies];
  }

  /** The world snapshots work diagnostics with the body rows. */
  extraState(): readonly Region[] {
    return [this.#data().work];
  }

  /** Read a detached interleaved XYZR array suitable for drawing. */
  spheres(): Float32Array<ArrayBuffer> {
    const { host, bodies, count } = this.#data();
    const state = view(host, bodies);
    const poses = new Float32Array(count * 4);
    for (let row = 0; row < count; row++) {
      const src = row * BODY_WORDS;
      const dst = row * 4;
      poses[dst] = state[src]!;
      poses[dst + 1] = state[src + 1]!;
      poses[dst + 2] = state[src + 2]!;
      poses[dst + 3] = state[src + 3]!;
    }
    return poses;
  }

  /** Read detached f64 velocity triples. */
  velocities(): Float64Array<ArrayBuffer> {
    const { host, bodies, count } = this.#data();
    const state = view(host, bodies);
    const velocities = new Float64Array(count * 3);
    for (let row = 0; row < count; row++) {
      const src = row * BODY_WORDS + 4;
      const dst = row * 3;
      velocities[dst] = state[src]!;
      velocities[dst + 1] = state[src + 1]!;
      velocities[dst + 2] = state[src + 2]!;
    }
    return velocities;
  }

  /** Read the accepted native work record. */
  work(): RigidSphereSettlingWork {
    const { host, work } = this.#data();
    const [pairVisits, pairImpulses, planeImpulses, maxTravelObserved] = view(host, work);
    return {
      pairVisits: pairVisits!,
      pairImpulses: pairImpulses!,
      planeImpulses: planeImpulses!,
      maxTravelObserved: maxTravelObserved!,
    };
  }

  /** Candidate route of the last successful step on this instance. This diagnostic is outside the physics state hash. */
  candidateBackend(): 'cpu' | 'webgpu' {
    return this.#backend;
  }

  /** Release the borrowed device's search resources after the world finishes stepping. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#prepared = undefined;
    this.#gpu?.search.dispose();
    this.#gpu = undefined;
  }
}
