import { MargoError } from '@margoengine/math/errors';
import { compileWasmAsset } from '../../../shared/wasm-asset.js';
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

const LAYOUT = 1;
const F64 = Float64Array.BYTES_PER_ELEMENT;
const MIN_NORMAL = Number.MIN_VALUE / Number.EPSILON;

/** Loader options for one record of wildfire observations. */
export interface WildfireHistoryLoadOptions {
  /** Unique world ID and field prefix. Defaults to 'wildfire-history'. */
  readonly id?: string;
  /** Dyadic observation level. Defaults to 0 (60 Hz). */
  readonly rate?: RateLevel;
  /** Cancels loading with the signal's reason. */
  readonly signal?: AbortSignal;
}

/** A static rectangular grid of recorded wildfire observations for historical playback. */
export interface WildfireHistoryOptions {
  /** Number of cells along +X. */
  readonly columns: number;
  /** Number of cells along +Z. */
  readonly rows: number;
  /** Cell width in metres. Cells are square in the X–Z plane. */
  readonly spacing: number;
  /** First recorded times in source seconds, X fastest. Use +Infinity where never observed. */
  readonly firstSeen: ArrayLike<number>;
  /** Source seconds per world second. Defaults to 1. Use zero to hold the initial record. */
  readonly secondsPerSecond?: number;
  /** Source time in seconds at world zero. Defaults to 0. */
  readonly startsAt?: number;
}

/** The tile footprint in the world. Cell centres are half a cell from each local edge. */
export interface WildfireHistoryGrid {
  /** Number of cells along +X. */
  readonly columns: number;
  /** Number of cells along +Z. */
  readonly rows: number;
  /** Cell width in metres. */
  readonly spacing: number;
  /** Signed world origin cell. */
  readonly cell: Cell;
}

/** Summary from the last accepted observation time. */
export interface WildfireHistoryCoverage {
  /** Source time in seconds. */
  readonly archiveTime: number;
  /** Number of cells ever observed by that time. */
  readonly observedCells: number;
  /** Observed cell count times cell area in square metres. */
  readonly observedArea: number;
}

interface Kernel {
  readonly __stack_pointer: WebAssembly.Global;
  wildfire_history_step(
    firstSeen: number,
    accepted: number,
    receipt: number,
    trial: number,
    count: number,
    archiveTime: number,
  ): number;
}

interface Attachment {
  readonly host: SolverHost;
  readonly kernel: Kernel;
  readonly columns: number;
  readonly rows: number;
  readonly firstSeen: Region;
  readonly age: Region;
  readonly receipt: Region;
  readonly trial: Region;
  readonly config: Region;
}

function archiveError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-wildfire-history'), {
    cause,
  });
}

function words(host: SolverHost, region: Region): Float64Array {
  return new Float64Array(host.memory.buffer, region.byteOffset, region.byteLength / F64);
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  return compileWasmAsset(
    url,
    signal,
    (message, cause) => archiveError(message, 'failed', cause),
    (status) => `Wildfire history kernel HTTP ${status}. Serve the matching Wasm asset.`,
    'Use a SIMD-capable Wasm runtime and serve the wildfire history assets.',
  );
}

/** Replays observed wildfire coverage and elapsed time since the first report for each cell. */
export class WildfireHistory implements Solver<WildfireHistoryOptions> {
  /** Layout 1 f64 observation age in seconds. A value of −1 marks unobserved cells. */
  readonly ageField: FieldDescriptor;
  #data?: Attachment;

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly plain: WebAssembly.Module,
    private readonly shared?: WebAssembly.Module,
  ) {
    this.ageField = Object.freeze({
      name: id + '/observation-age',
      kind: 'uniformGrid',
      quantity: 'wildfireObservationAge',
      unit: 's',
      centring: 'cell',
    });
  }

  /** Loads the local native playback module. Attach each loaded instance to one world. */
  static async load(options: WildfireHistoryLoadOptions = {}): Promise<WildfireHistory> {
    const { id = 'wildfire-history', rate = 0, signal } = options ?? {};
    if (typeof id !== 'string' || id.length === 0 || id.trim() !== id || !isRateLevel(rate))
      throw archiveError('Give wildfire history a nonempty ID without outer whitespace and a dyadic rate from 0 to 7.');
    signal?.throwIfAborted();
    const [plain, shared] = await Promise.all([
      compile(new URL(/* @vite-ignore */ './wildfire-history-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? compile(
            new URL(/* @vite-ignore */ './wildfire-history-kernel-shared.wasm?no-inline', import.meta.url),
            signal,
          )
        : undefined,
    ]);
    signal?.throwIfAborted();
    return new WildfireHistory(id, rate, plain, shared);
  }

  /** Registers the observation grid at a fixed dyadic rate. */
  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      fields: [{ field: this.ageField, access: 'write' }],
    };
  }

  /** Copies and validates the archive, then publishes its requested starting time. */
  init(host: SolverHost, options: WildfireHistoryOptions): void {
    if (this.#data) throw archiveError('Load fresh wildfire history for each world.');
    const columns = options?.columns;
    const rows = options?.rows;
    const count = columns * rows;
    const bytes = count * F64;
    const stackBytes = STACK_BYTES + 16;
    if (
      !Number.isSafeInteger(columns) ||
      !Number.isSafeInteger(rows) ||
      columns < 1 ||
      rows < 1 ||
      options?.firstSeen?.length !== count
    )
      throw archiveError('Supply matching positive grid dimensions and one first-seen value per cell.');
    if (!Number.isSafeInteger(count) || 5 * bytes + stackBytes + 5 * F64 >= MAX_MEMORY_PAGES * 65_536)
      throw archiveError('Use fewer archive cells to fit the input, trial and publication in the world arena.');
    const spacing = options.spacing;
    const cellArea = spacing * spacing;
    if (!nonnegative(spacing) || !(cellArea > 0) || !Number.isFinite(cellArea * count))
      throw archiveError('Use a positive finite spacing and a representable area.');
    const startsAt = options.startsAt ?? 0;
    const speed = options.secondsPerSecond ?? 1;
    if (!nonnegative(startsAt) || !nonnegative(speed))
      throw archiveError('Use finite nonnegative archive start and playback rate.');
    const module = isShared(host.memory) ? this.shared : this.plain;
    if (!module) throw archiveError('Use plain world memory or enable shared Wasm memory.');

    const allocations: Region[] = [];
    const allocate = (name: string, size: number, type: 'f64' | 'u8' = 'f64') => {
      const region = host.allocate(name, size, type, LAYOUT);
      allocations.push(region);
      return region;
    };
    try {
      const source = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const time = options.firstSeen[i];
        if (!nonnegative(time) && time !== Number.POSITIVE_INFINITY)
          throw archiveError('Use finite nonnegative first-seen times and +Infinity for unobserved cells.');
        source[i] = time;
      }
      const { exports } = new WebAssembly.Instance(module, { env: { memory: host.memory } });
      const kernel = exports as unknown as Kernel;
      if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.wildfire_history_step !== 'function')
        throw archiveError('Serve the wildfire history kernels matching this package version.', 'failed');
      const stack = allocate('wildfire-history-stack', stackBytes, 'u8');
      const data = {
        host,
        kernel,
        columns,
        rows,
        firstSeen: allocate('wildfire-first-seen', bytes),
        age: allocate('wildfire-observation-age', bytes),
        receipt: allocate('wildfire-coverage', 2 * F64),
        trial: allocate('wildfire-archive-trial', bytes),
        config: allocate(`wildfire-archive-config-${columns}x${rows}`, 3 * F64),
      };
      const top = stack.byteOffset + stack.byteLength;
      kernel.__stack_pointer.value = top - (top % 16);
      words(host, data.config).set([spacing, startsAt, speed]);
      words(host, data.firstSeen).set(source);
      this.#accept(data, startsAt);
      this.#data = data;
    } catch (cause) {
      for (const region of allocations.reverse()) host.free(region);
      if (cause instanceof MargoError) throw cause;
      throw archiveError('Use worldMemory() and fewer archive cells if the arena cannot grow.', 'failed', cause);
    }
  }

  #accept(data: Attachment, archiveTime: number): void {
    const { kernel, firstSeen, age, trial, receipt, columns, rows } = data;
    const result = kernel.wildfire_history_step(
      firstSeen.byteOffset,
      age.byteOffset,
      receipt.byteOffset,
      trial.byteOffset,
      columns * rows,
      archiveTime,
    );
    if (result !== 0) throw archiveError('Use finite nonnegative first-seen times and +Infinity for unobserved cells.');
  }

  #attached(): Attachment {
    if (!this.#data) throw archiveError('Add wildfire history to a PhysicsWorld before reading or stepping it.');
    return this.#data;
  }

  /** Playback uses the authored static observations. */
  importPorts(_tick: number): void {}

  /** Evaluates the observations at the end of this world tick. */
  step(context: StepContext, dt: number): void {
    const data = this.#attached();
    if (!(dt > 0 && Number.isFinite(dt)) || !Number.isSafeInteger(context?.tick + 1) || context.tick < 0)
      throw archiveError('Use a finite positive dyadic step and a nonnegative integer tick.');
    const [, startsAt, speed] = words(data.host, data.config);
    const steps = context.tick + 1;
    const sourceStep = dt * speed!;
    // Preserve grid-aligned survey times. Apply the tick count earlier when one source step is subnormal.
    const elapsed = sourceStep >= MIN_NORMAL ? steps * sourceStep : steps * dt * speed!;
    const archiveTime = startsAt! + (speed === 0 ? 0 : elapsed);
    if (!Number.isFinite(archiveTime))
      throw archiveError('Choose a smaller archive start or playback rate so the observation time stays finite.');
    this.#accept(data, archiveTime);
  }

  /** Publishes accepted ages at the current signed origin. */
  exportPorts(tick: number): readonly Port[] {
    const { host, age } = this.#attached();
    return [{ field: this.ageField.name, region: age, tick, cell: host.cell }];
  }

  /** Snapshots the copied archive, authored clock, coverage and last accepted ages. */
  stateRegions(): readonly Region[] {
    const { age, receipt, firstSeen, config } = this.#attached();
    return [firstSeen, config, age, receipt];
  }

  /** Native trial cells carry no persistent state. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Copies the accepted grid of seconds since first observation. */
  readAge(): Float64Array {
    const { host, age } = this.#attached();
    return words(host, age).slice();
  }

  /** Reports the accepted grid coverage and archive time. */
  coverage(): WildfireHistoryCoverage {
    const { host, config, receipt } = this.#attached();
    const spacing = words(host, config)[0]!;
    const [archiveTime, observedCells] = words(host, receipt);
    return {
      archiveTime: archiveTime!,
      observedCells: observedCells!,
      observedArea: observedCells! * (spacing * spacing),
    };
  }

  /** Returns current grid dimensions, local spacing and signed origin. */
  grid(): WildfireHistoryGrid {
    const { host, config, columns, rows } = this.#attached();
    return { columns, rows, spacing: words(host, config)[0]!, cell: host.cell };
  }
}
