import type { ComputeContext } from '@margoengine/compute';
import { MargoError, type MargoErrorCode } from '@margoengine/math/errors';
import { GPU_RIGID_GROUP_SIZE, checkOffsetsShader, countPairsShader, writePairsShader } from './broad-phase-shaders.js';

const U32_MAX = 0xffff_ffff;
type Triple = readonly [x: number, y: number, z: number];

/** Local half-open XYZ grid. The width of one cell must cover the largest sphere's diameter. */
export interface GpuRigidGrid {
  readonly origin: Triple;
  readonly cells: Triple;
  readonly cellWidth: number;
}

/** Lifetime of one GPU operation. */
export interface GpuRigidOptions {
  readonly signal?: AbortSignal;
}

/** Work observed by GPU readback for one broad-phase request. */
export interface GpuRigidWork {
  readonly spheres: number;
  readonly occupiedCells: number;
  readonly candidatePairs: number;
}

/** Detached pairs of canonical sphere row IDs, followed by the GPU's work counts. */
export interface GpuRigidCandidates {
  /** Flat `[a,b]` rows with `a < b`. Ordered by a, then b's X-fast cell ID, then b. */
  readonly pairs: Uint32Array<ArrayBuffer>;
  readonly work: GpuRigidWork;
}

/** A GPU broad phase over sphere centers. Exact sphere distance belongs to the caller's narrow phase. */
export interface GpuRigidBroadPhase {
  /** Sphere rows are `[x,y,z,radius]` in local metres. All pairs in the 27 neighboring bins are candidates. */
  candidates(spheres: Float32Array, options?: GpuRigidOptions): Promise<GpuRigidCandidates>;
  /** Release the compute context and its workloads. The caller still owns the device. */
  dispose(): void;
  [Symbol.dispose](): void;
}

function error(message: string, code: MargoErrorCode = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#gpu-rigid'), { cause });
}

type Dyadic = { readonly numerator: bigint; readonly exponent: number };

function decompose(value: number, bits: DataView): Dyadic {
  if (value === 0) return { numerator: 0n, exponent: 0 };
  bits.setFloat64(0, value);
  const word = bits.getBigUint64(0);
  const exponent = Number((word >> 52n) & 0x7ffn);
  const fraction = word & ((1n << 52n) - 1n);
  const numerator = exponent === 0 ? fraction : fraction | (1n << 52n);
  return { numerator: word >> 63n ? -numerator : numerator, exponent: exponent === 0 ? -1074 : exponent - 1075 };
}

export class GridAddress {
  readonly cells: Triple;
  readonly volume: number;
  private readonly origin: Triple;
  private readonly width: number;
  private readonly bits = new DataView(new ArrayBuffer(8));
  private readonly exactOrigin: readonly Dyadic[];
  private readonly exactWidth: Dyadic;

  constructor(grid: GpuRigidGrid) {
    if (
      !grid ||
      !Array.isArray(grid.origin) ||
      grid.origin.length !== 3 ||
      ![grid.origin[0], grid.origin[1], grid.origin[2]].every(Number.isFinite) ||
      !Array.isArray(grid.cells) ||
      grid.cells.length !== 3 ||
      ![grid.cells[0], grid.cells[1], grid.cells[2]].every(
        (n) => Number.isSafeInteger(n) && n > 0 && n <= 0x7fff_ffff,
      ) ||
      !Number.isFinite(grid.cellWidth) ||
      grid.cellWidth <= 0
    ) {
      throw error('Choose a finite local origin, positive cell width and three positive grid dimensions.');
    }
    const [nx, ny, nz] = grid.cells;
    const volume = nx * ny * nz;
    if (volume > U32_MAX || grid.cells.some((n) => !Number.isFinite(n * grid.cellWidth))) {
      throw error('Reduce the grid dimensions or cell width so the cell keys and extents fit.');
    }
    this.cells = [nx, ny, nz];
    this.volume = volume;
    this.origin = [grid.origin[0]!, grid.origin[1]!, grid.origin[2]!];
    this.width = grid.cellWidth;
    this.exactOrigin = this.origin.map((x) => decompose(x, this.bits));
    this.exactWidth = decompose(this.width, this.bits);
  }

  private axis(value: number, axis: number): number {
    const origin = this.origin[axis]!;
    const cells = this.cells[axis]!;
    const quotient = (value - origin) / this.width;
    if (!Number.isFinite(quotient) || value < origin || quotient >= cells + 1) return -1;
    let cell = Math.floor(quotient);
    // Subtraction and division can round a center onto the wrong side of a grid
    // face. Close to an integer, floor the exact quotient of the IEEE operands.
    if (Math.abs(quotient - Math.round(quotient)) <= 4 * Number.EPSILON * Math.max(1, quotient)) {
      const v = decompose(value, this.bits);
      const o = this.exactOrigin[axis]!;
      const w = this.exactWidth;
      const exponent = Math.min(v.exponent, o.exponent, w.exponent);
      const scaled = (x: Dyadic) => x.numerator << BigInt(x.exponent - exponent);
      cell = Number((scaled(v) - scaled(o)) / scaled(w));
    }
    return cell < cells ? cell : -1;
  }

  pack(spheres: Float32Array): Uint32Array<ArrayBuffer> {
    const keys = new Uint32Array(spheres.length / 4);
    const [nx, ny] = this.cells;
    for (let row = 0; row < keys.length; row++) {
      const at = row * 4;
      const radius = spheres[at + 3]!;
      if (!(Number.isFinite(radius) && radius > 0 && 2 * radius <= this.width)) {
        throw error(`Use a finite positive radius no larger than half a cell for sphere ${row}.`);
      }
      const x = this.axis(spheres[at]!, 0);
      const y = this.axis(spheres[at + 1]!, 1);
      const z = this.axis(spheres[at + 2]!, 2);
      if (x < 0 || y < 0 || z < 0) {
        throw error(`Move sphere ${row}'s center into the half-open local grid or enlarge the grid.`);
      }
      keys[row] = (z * ny + y) * nx + x;
    }
    return keys;
  }
}

function bind(context: ComputeContext, address: GridAddress): GpuRigidBroadPhase {
  const countKernel = context.kernel(countPairsShader, { label: 'gpu-rigid.count-pairs' });
  const checkKernel = context.kernel(checkOffsetsShader, { label: 'gpu-rigid.check-offsets' });
  const writeKernel = context.kernel(writePairsShader, { label: 'gpu-rigid.write-pairs' });
  const bits = Math.max(1, 32 - Math.clz32(address.volume - 1));
  const limits = context.device.limits;
  const storage = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);
  const dispose = () => {
    countKernel.dispose();
    checkKernel.dispose();
    writeKernel.dispose();
    context.dispose();
  };
  return {
    async candidates(spheres, { signal } = {}) {
      signal?.throwIfAborted();
      if (context.disposed)
        throw error('Create a new GPU rigid broad phase before submitting more spheres.', 'disposed');
      if (!(spheres instanceof Float32Array) || spheres.length % 4 !== 0) {
        throw error('Pack the sphere centers and radii into complete Float32Array XYZR rows.');
      }
      const n = spheres.length / 4;
      if (!n) return { pairs: new Uint32Array(), work: { spheres: 0, occupiedCells: 0, candidatePairs: 0 } };
      if (Math.ceil(n / GPU_RIGID_GROUP_SIZE) > limits.maxComputeWorkgroupsPerDimension || 4 * (n + 1) > storage) {
        throw error('Use fewer spheres so one broad-phase request fits the device dispatch and storage limits.');
      }

      const input = address.pack(spheres);
      try {
        using keys = context.array(input, 'u32');
        using rows = context.arange(0, n, 1, 'u32');
        const sorted = context.sortByKey(keys, rows, { bits });
        using sortedKeys = sorted.keys;
        using sortedRows = sorted.values;
        using counts = context.empty([n + 1], 'u32');
        using receipt = context.zeros(4, 'u32');
        const [nx, ny, nz] = address.cells;
        const grid = { count: n, nx, ny, nz };
        const common = { keys, sortedKeys, sortedRows, grid };
        countKernel.run({ ...common, counts, receipt }, { count: n });
        using offsets = context.scan(counts, { exclusive: true });
        checkKernel.run({ offsets, receipt, range: { count: n } }, { count: n });
        const [total, occupiedCells, spheresWorked, wrapped] = await receipt.read({ signal });
        signal?.throwIfAborted();
        if (wrapped !== 0 || total! > 0x8000_0000 || total! * 8 > storage) {
          throw error('Use fewer spheres per region or smaller cells so the full candidate list fits device storage.');
        }
        if (spheresWorked !== n || !(occupiedCells! > 0 && occupiedCells! <= n) || total! > (n * (n - 1)) / 2) {
          throw error('Recreate the broad phase after an invalid GPU work receipt.', 'failed');
        }
        const work = { spheres: spheresWorked, occupiedCells: occupiedCells!, candidatePairs: total! };
        if (total === 0) return { pairs: new Uint32Array(), work };
        using pairs = context.empty([total! * 2], 'u32');
        writeKernel.run({ ...common, offsets, pairs }, { count: n });
        return { pairs: await pairs.read({ signal }), work };
      } catch (cause) {
        signal?.throwIfAborted();
        if (cause instanceof MargoError && cause.message.includes('#gpu-rigid')) throw cause;
        if (context.disposed)
          throw error('Create a new GPU rigid broad phase to finish this request.', 'disposed', cause);
        throw error(
          'Recreate the GPU rigid broad phase with a live device and a request that fits its limits.',
          'failed',
          cause,
        );
      }
    },
    dispose,
    [Symbol.dispose]: dispose,
  };
}

/** Create the optional GPU sphere broad phase on a borrowed WebGPU device. */
export async function createGpuRigidBroadPhase(
  device: GPUDevice,
  grid: GpuRigidGrid,
  { signal }: GpuRigidOptions = {},
): Promise<GpuRigidBroadPhase> {
  signal?.throwIfAborted();
  const address = new GridAddress(grid);
  if (!device || typeof device.createComputePipeline !== 'function' || !device.queue) {
    throw error('Pass a live WebGPU device from the engine or navigator.gpu.', 'unsupported');
  }
  let context: ComputeContext | undefined;
  try {
    const { createCompute } = await import('@margoengine/compute');
    signal?.throwIfAborted();
    context = await createCompute({ device, backend: 'webgpu', signal });
    signal?.throwIfAborted();
    return bind(context, address);
  } catch (cause) {
    context?.dispose();
    signal?.throwIfAborted();
    throw error('Create the broad phase with a live WebGPU device that can compile its WGSL shaders.', 'failed', cause);
  }
}
