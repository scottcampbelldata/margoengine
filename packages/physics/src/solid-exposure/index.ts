import { MargoError } from '@margoengine/math/errors';
import { compileWasmAsset } from '../../../shared/wasm-asset.js';
import { thermalInputWords } from '../thermal/inputs.js';
import { canShareMemory, isShared, MAX_MEMORY_PAGES, STACK_BYTES } from '../world/memory.js';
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

const LAYOUT = 1;
const WORD_BYTES = Float64Array.BYTES_PER_ELEMENT;

/** Identity and source of a solid exposure solver. */
export interface SolidExposureLoadOptions {
  /** Cell-centred f64 temperature field in kelvin. Use the same cell order and origin as this solver. */
  readonly temperatureField: FieldDescriptor;
  /** Unique solver ID and output prefix. Defaults to 'solid-exposure'. */
  readonly id?: string;
  /** Dyadic observation level. Defaults to 0 (60 samples per second). */
  readonly rate?: RateLevel;
  /** Cancels loading with the signal's reason. */
  readonly signal?: AbortSignal;
}

/** Setup for a thermal exposure record on a solid specimen. */
export interface SolidExposureOptions {
  /** Number of cells in the temperature field. */
  readonly cellCount: number;
  /** Temperature at time zero in K, uniform or in field order. Defaults to 293.15 K. */
  readonly initialTemperature?: number | ArrayLike<number>;
  /** Artistic reference in K above which exposure accumulates. Defaults to 373.15 K. */
  readonly referenceTemperature?: number;
}

interface ExposureKernel {
  readonly __stack_pointer: WebAssembly.Global;
  solid_exposure_step(
    temperature: number,
    previous: number,
    exposure: number,
    trial: number,
    count: number,
    reference: number,
    dt: number,
  ): number;
}

interface Attachment {
  readonly host: SolverHost;
  readonly kernel: ExposureKernel;
  readonly previous: Region;
  readonly exposure: Region;
  readonly reference: Region;
  readonly trial: Region;
  readonly sourceCopy: Region;
  readonly count: number;
}

function exposureError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-solid-exposure'), {
    cause,
  });
}

function kelvin(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && Number.isFinite(value);
}

function initialTemperatures(value: number | ArrayLike<number>, count: number): Float64Array {
  if (typeof value === 'number') {
    if (!kelvin(value)) throw exposureError('Set initialTemperature to a finite nonnegative kelvin value.');
    return new Float64Array(count).fill(value);
  }
  if (value?.length !== count)
    throw exposureError('Match initialTemperature to the temperature field or pass a uniform kelvin value.');
  const copy = new Float64Array(count);
  for (let cell = 0; cell < count; cell++) {
    const temperature = value[cell];
    if (!kelvin(temperature))
      throw exposureError('Set every initial temperature to a finite nonnegative kelvin value.');
    copy[cell] = temperature;
  }
  return copy;
}

function words(host: SolverHost, region: Region): Float64Array {
  return new Float64Array(host.memory.buffer, region.byteOffset, region.byteLength / WORD_BYTES);
}

function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  return compileWasmAsset(
    url,
    signal,
    (message, cause) => exposureError(message, 'failed', cause),
    (status) => `Solid exposure kernel HTTP ${status}. Serve the matching Wasm asset.`,
    'Use a SIMD-capable Wasm runtime and serve the solid exposure assets.',
  );
}

/**
 * Accumulates the time integral of positive temperature excess on a cell grid.
 * Use the accepted exposure for an authored surface finish or as a thermal history diagnostic.
 * The source temperature is read-only and the exposure is not a material decomposition model.
 */
export class SolidExposure implements Solver<SolidExposureOptions> {
  /** Layout 1, one cumulative f64 value in K s per cell, in source field order. */
  readonly exposureField: FieldDescriptor;
  #attachment?: Attachment;

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly temperatureField: FieldDescriptor,
    private readonly plain: WebAssembly.Module,
    private readonly shared?: WebAssembly.Module,
  ) {
    this.exposureField = Object.freeze({
      name: id + '/exposure',
      kind: 'uniformGrid',
      quantity: 'thermalExposure',
      unit: 'K s',
      centring: 'cell',
    });
  }

  /** Loads the feature-local native module. Add each loaded solver to one PhysicsWorld. */
  static async load(options: SolidExposureLoadOptions): Promise<SolidExposure> {
    const { temperatureField: field, id = 'solid-exposure', rate = 0, signal } = options ?? {};
    if (typeof id !== 'string' || id.length === 0 || id.trim() !== id || !isRateLevel(rate))
      throw exposureError('Give solid exposure a nonempty ID without outer whitespace and a dyadic rate from 0 to 7.');
    if (
      !field ||
      field.kind !== 'uniformGrid' ||
      field.centring !== 'cell' ||
      field.quantity !== 'temperature' ||
      field.unit !== 'K' ||
      typeof field.name !== 'string' ||
      field.name.trim() === '' ||
      field.name === id + '/exposure'
    )
      throw exposureError('Supply a separate cell-centred uniform temperature field in K.');
    signal?.throwIfAborted();
    const source = Object.freeze({ ...field });
    const [plain, shared] = await Promise.all([
      compile(new URL(/* @vite-ignore */ './solid-exposure-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? compile(new URL(/* @vite-ignore */ './solid-exposure-kernel-shared.wasm?no-inline', import.meta.url), signal)
        : undefined,
    ]);
    signal?.throwIfAborted();
    return new SolidExposure(id, rate, source, plain, shared);
  }

  /** Declares the thermal input and exposure output. */
  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      fields: [
        { field: this.temperatureField, access: 'read' },
        { field: this.exposureField, access: 'write' },
      ],
    };
  }

  /** Allocates accepted history and native trial storage in the world arena. */
  init(host: SolverHost, options: SolidExposureOptions): void {
    if (this.#attachment) throw exposureError('Load a fresh solid exposure solver for each world.');
    const count = options?.cellCount;
    const referenceTemperature = options?.referenceTemperature ?? 373.15;
    const stackBytes = STACK_BYTES + 16;
    const bytes = count * WORD_BYTES;
    // Four working planes and two registry mirrors, in addition to constants and the native stack.
    if (!Number.isSafeInteger(count) || count < 1 || 6 * bytes + WORD_BYTES + stackBytes >= MAX_MEMORY_PAGES * 65_536)
      throw exposureError('Set cellCount to a positive integer matching a temperature grid that fits the world arena.');
    if (!kelvin(referenceTemperature))
      throw exposureError('Set referenceTemperature to a finite nonnegative kelvin value.');
    const module = isShared(host.memory) ? this.shared : this.plain;
    if (!module) throw exposureError('Use plain world memory or enable shared Wasm memory.');

    const regions: Region[] = [];
    const allocate = (name: string, byteLength: number, type: 'f64' | 'u8' = 'f64') => {
      const region = host.allocate(name, byteLength, type, LAYOUT);
      regions.push(region);
      return region;
    };
    try {
      const initial = initialTemperatures(options.initialTemperature ?? 293.15, count);
      const instance = new WebAssembly.Instance(module, { env: { memory: host.memory } });
      const kernel = instance.exports as unknown as ExposureKernel;
      if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.solid_exposure_step !== 'function')
        throw exposureError('Serve the solid exposure kernels matching this package version.', 'failed');
      const stack = allocate('exposure-stack', stackBytes, 'u8');
      const previous = allocate('previous-temperature', bytes);
      const exposure = allocate('thermal-exposure', bytes);
      const trial = allocate('exposure-trial', bytes);
      const sourceCopy = allocate('exposure-temperature-copy', bytes);
      const reference = allocate('exposure-reference', WORD_BYTES);
      const top = stack.byteOffset + stack.byteLength;
      kernel.__stack_pointer.value = top - (top % 16);
      words(host, previous).set(initial);
      words(host, reference)[0] = referenceTemperature;
      this.#attachment = { host, kernel, count, previous, exposure, reference, trial, sourceCopy };
    } catch (cause) {
      for (const region of regions.reverse()) host.free(region);
      if (cause instanceof MargoError) throw cause;
      throw exposureError(
        'Use worldMemory() and fewer cells if the solid exposure arena cannot grow.',
        'failed',
        cause,
      );
    }
  }

  #state(): Attachment {
    if (!this.#attachment) throw exposureError('Add solid exposure to a PhysicsWorld before reading or stepping it.');
    return this.#attachment;
  }

  /** The temperature input enters through the step's declared ports. */
  importPorts(_tick: number): void {}

  /** Integrates the excess between the last accepted and current available temperature. */
  step(context: StepContext, dt: number): void {
    const { host, kernel, previous, exposure, reference, trial, sourceCopy, count } = this.#state();
    const input = context.inputs.get(this.temperatureField.name);
    const region = input?.region;
    if (!region || region.type !== 'f64' || region.layout !== LAYOUT || region.byteLength !== exposure.byteLength)
      throw exposureError('Publish one layout 1 f64 temperature per solid exposure cell.');
    if (!input.cell.every((axis, i) => axis === context.cell[i]))
      throw exposureError('Place solid exposure and its temperature grid in the same signed world cell.');
    const temperature = thermalInputWords(host.memory, region);
    const local = !region.memory || region.memory === host.memory;
    if (!local) words(host, sourceCopy).set(temperature);
    const status = kernel.solid_exposure_step(
      local ? region.byteOffset : sourceCopy.byteOffset,
      previous.byteOffset,
      exposure.byteOffset,
      trial.byteOffset,
      count,
      words(host, reference)[0]!,
      dt,
    );
    if (status !== 0)
      throw exposureError(
        'Supply finite nonnegative temperatures and a representable exposure with a positive tick duration.',
      );
  }

  /** Publishes the accepted exposure in the live origin cell. */
  exportPorts(tick: number): readonly Port[] {
    const { host, exposure } = this.#state();
    return [{ field: this.exposureField.name, region: exposure, tick, cell: host.cell }];
  }

  /** Snapshots the accepted history and reference temperature. */
  stateRegions(): readonly Region[] {
    const { previous, exposure, reference } = this.#state();
    return [previous, exposure, reference];
  }

  /** The native scratch banks carry no persistent state. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Copies cumulative excess exposure in K s, in the source field's cell order. */
  readExposure(): Float64Array {
    const { host, exposure } = this.#state();
    return words(host, exposure).slice();
  }
}
