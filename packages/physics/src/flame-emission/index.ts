import { MargoError } from '@margoengine/math/errors';
import { compileWasmAsset } from '../../../shared/wasm-asset.js';
import { thermalInputWords } from '../thermal/inputs.js';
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

/** Source fields and identity of a gray radiant emission observer. */
export interface FlameEmissionLoadOptions {
  /** Cell-centred f64 smoke marker density in kg/m³. */
  readonly densityField: FieldDescriptor;
  /** Cell-centred f64 temperature anomaly in K. Match the smoke density grid. */
  readonly temperatureField: FieldDescriptor;
  /** Unique solver ID and output prefix. Defaults to 'flame-emission'. */
  readonly id?: string;
  /** Dyadic observation level. Defaults to 0 (60 Hz). */
  readonly rate?: RateLevel;
  /** Cancels the native asset load with the signal's reason. */
  readonly signal?: AbortSignal;
}

/** Parameters of the linear absorption and gray radiant source approximation. */
export interface FlameEmissionOptions {
  /** Number of cells in each input grid. */
  readonly cellCount: number;
  /** Source grid's absolute ambient temperature in K. Defaults to 293.15. */
  readonly referenceTemperature?: number;
  /** Gray mass absorption coefficient in m²/kg. Defaults to 1. Use zero for a clear medium. */
  readonly massAbsorption?: number;
}

interface Kernel {
  readonly __stack_pointer: WebAssembly.Global;
  flame_emission_step(
    density: number,
    anomaly: number,
    accepted: number,
    trial: number,
    count: number,
    reference: number,
    massAbsorption: number,
  ): number;
}

interface State {
  readonly host: SolverHost;
  readonly kernel: Kernel;
  readonly count: number;
  readonly options: Region;
  readonly emission: Region;
  readonly trial: Region;
  readonly densityCopy: Region;
  readonly anomalyCopy: Region;
}

function emissionError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-flame-emission'), {
    cause,
  });
}

function source(field: FieldDescriptor | undefined, quantity: string, unit: string): FieldDescriptor {
  if (
    !field ||
    field.kind !== 'uniformGrid' ||
    field.centring !== 'cell' ||
    field.quantity !== quantity ||
    field.unit !== unit ||
    typeof field.name !== 'string' ||
    field.name.trim() === ''
  )
    throw emissionError(`Supply a cell-centred ${quantity} grid in ${unit} from the smoke flow.`);
  return Object.freeze({ ...field });
}

function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  return compileWasmAsset(
    url,
    signal,
    (message, cause) => emissionError(message, 'failed', cause),
    (status) => `Flame emission kernel HTTP ${status}. Serve the matching Wasm asset.`,
    'Use a SIMD-capable Wasm runtime and serve the flame emission assets.',
  );
}

function words(memory: WebAssembly.Memory, region: Region): Float64Array {
  return new Float64Array(memory.buffer, region.byteOffset, region.byteLength / F64);
}

function input(port: Port | undefined, cell: Cell, copy: Region, host: SolverHost): number {
  const region = port?.region;
  if (!region || region.type !== 'f64' || region.layout !== LAYOUT || region.byteLength !== copy.byteLength)
    throw emissionError('Publish layout 1 f64 smoke density and anomaly grids with the declared cell count.');
  if (!port.cell.every((axis, i) => axis === cell[i]))
    throw emissionError('Place both source grids and flame emission in the same signed world cell.');
  const values = thermalInputWords(host.memory, region);
  if (!region.memory || region.memory === host.memory) return region.byteOffset;
  words(host.memory, copy).set(values);
  return copy.byteOffset;
}

/** Gray radiant source above ambient, from a live advected density and temperature grid. */
export class FlameEmission implements Solver<FlameEmissionOptions> {
  /** Layout 1 f64 cell-centred radiant source in W/(m³ sr), in input cell order. */
  readonly emissionField: FieldDescriptor;
  #state?: State;

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly densityField: FieldDescriptor,
    private readonly temperatureField: FieldDescriptor,
    private readonly plain: WebAssembly.Module,
    private readonly shared?: WebAssembly.Module,
  ) {
    this.emissionField = Object.freeze({
      name: id + '/emission',
      kind: 'uniformGrid',
      quantity: 'radiantSource',
      unit: 'W/(m³ sr)',
      centring: 'cell',
    });
  }

  /** Loads the optional native module. Attach each loaded solver to one PhysicsWorld. */
  static async load(options: FlameEmissionLoadOptions): Promise<FlameEmission> {
    const { id = 'flame-emission', rate = 0, signal } = options ?? {};
    if (typeof id !== 'string' || id.length === 0 || id.trim() !== id || !isRateLevel(rate))
      throw emissionError('Give flame emission a nonempty ID without outer whitespace and a dyadic rate from 0 to 7.');
    const density = source(options?.densityField, 'smokeDensity', 'kg/m³');
    const temperature = source(options?.temperatureField, 'temperatureAnomaly', 'K');
    if (new Set([density.name, temperature.name, id + '/emission']).size !== 3)
      throw emissionError('Use distinct names for the density, temperature and emission fields.');
    signal?.throwIfAborted();
    const [plain, shared] = await Promise.all([
      compile(new URL(/* @vite-ignore */ './flame-emission-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? compile(new URL(/* @vite-ignore */ './flame-emission-kernel-shared.wasm?no-inline', import.meta.url), signal)
        : undefined,
    ]);
    signal?.throwIfAborted();
    return new FlameEmission(id, rate, density, temperature, plain, shared);
  }

  /** Declares both source fields and the derived emission field. */
  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      fields: [
        { field: this.densityField, access: 'read' },
        { field: this.temperatureField, access: 'read' },
        { field: this.emissionField, access: 'write' },
      ],
    };
  }

  /** Allocates the emission field and native scratch in the world arena. */
  init(host: SolverHost, options: FlameEmissionOptions): void {
    if (this.#state) throw emissionError('Load a fresh flame emission observer for each world.');
    const count = options?.cellCount;
    const bytes = count * F64;
    const stackBytes = STACK_BYTES + 16;
    if (!Number.isSafeInteger(count) || count < 1 || 6 * bytes + stackBytes + 2 * F64 >= MAX_MEMORY_PAGES * 65_536)
      throw emissionError('Match cellCount to the source grids and use a positive size that fits the world arena.');
    const reference = options.referenceTemperature ?? 293.15;
    const absorption = options.massAbsorption ?? 1;
    if (!Number.isFinite(reference) || reference <= 0 || !Number.isFinite(absorption) || absorption < 0)
      throw emissionError('Use a finite positive ambient temperature in K and a finite nonnegative mass absorption.');
    const module = isShared(host.memory) ? this.shared : this.plain;
    if (!module) throw emissionError('Use plain world memory or enable shared Wasm memory.');

    const allocations: Region[] = [];
    const allocate = (name: string, size: number, type: 'f64' | 'u8' = 'f64') => {
      const region = host.allocate(name, size, type, LAYOUT);
      allocations.push(region);
      return region;
    };
    try {
      const { exports } = new WebAssembly.Instance(module, { env: { memory: host.memory } });
      const kernel = exports as unknown as Kernel;
      if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.flame_emission_step !== 'function')
        throw emissionError('Serve the flame emission kernels matching this package version.', 'failed');
      const stack = allocate('flame-emission-stack', stackBytes, 'u8');
      const data = {
        host,
        kernel,
        count,
        options: allocate('flame-emission-options', 2 * F64),
        emission: allocate('flame-emission', bytes),
        trial: allocate('flame-emission-trial', bytes),
        densityCopy: allocate('flame-density-copy', bytes),
        anomalyCopy: allocate('flame-anomaly-copy', bytes),
      };
      const top = stack.byteOffset + stack.byteLength;
      kernel.__stack_pointer.value = top - (top % 16);
      words(host.memory, data.options).set([reference, absorption]);
      const density = host.port(this.densityField.name);
      const temperature = host.port(this.temperatureField.name);
      if (density && temperature) this.#update(data, density, temperature, host.cell);
      this.#state = data;
    } catch (cause) {
      for (const region of allocations.reverse()) host.free(region);
      if (cause instanceof MargoError) throw cause;
      throw emissionError('Use worldMemory() and a smaller grid if the emission arena cannot grow.', 'failed', cause);
    }
  }

  #attached(): State {
    if (!this.#state) throw emissionError('Add flame emission to a PhysicsWorld before reading or stepping it.');
    return this.#state;
  }

  #update(data: State, density: Port | undefined, temperature: Port | undefined, cell: Cell): void {
    const { host, kernel, emission, trial, densityCopy, anomalyCopy, options, count } = data;
    const densityOffset = input(density, cell, densityCopy, host);
    const anomalyOffset = input(temperature, cell, anomalyCopy, host);
    const [reference, absorption] = words(host.memory, options);
    const status = kernel.flame_emission_step(
      densityOffset,
      anomalyOffset,
      emission.byteOffset,
      trial.byteOffset,
      count,
      reference!,
      absorption!,
    );
    if (status !== 0)
      throw emissionError(
        'Supply finite nonnegative densities and temperatures above absolute zero, and keep the radiant source representable.',
      );
  }

  /** This observer reads both sources through the step context. */
  importPorts(_tick: number): void {}

  /** Updates the accepted gray source from the most recent available grid temperatures and densities. */
  step(context: StepContext, _dt: number): void {
    this.#update(
      this.#attached(),
      context.inputs.get(this.densityField.name),
      context.inputs.get(this.temperatureField.name),
      context.cell,
    );
  }

  /** Publishes the current radiant source in the signed world cell. */
  exportPorts(tick: number): readonly Port[] {
    const { host, emission } = this.#attached();
    return [{ field: this.emissionField.name, region: emission, tick, cell: host.cell }];
  }

  /** Snapshots the accepted field and model parameters. */
  stateRegions(): readonly Region[] {
    const { emission, options } = this.#attached();
    return [emission, options];
  }

  /** This gray optical calculation has no time integration history. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Copies the accepted gray radiant source in W/(m³ sr). */
  readEmission(): Float64Array {
    const { host, emission } = this.#attached();
    return words(host.memory, emission).slice();
  }
}
