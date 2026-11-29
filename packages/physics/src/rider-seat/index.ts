import { MargoError } from '@margoengine/math/errors';
import { sin } from '@margoengine/math/pinned';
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

const WORD_BYTES = Float64Array.BYTES_PER_ELEMENT;
const STATE_WORDS = 6;
const MODEL_WORDS = 7;
const DRIVE_WORDS = 4;
const LAYOUT = 1;
const TAU = 2 * Math.PI;

/** Vertical motion of the unloaded support point which drives the horse's loaded saddle. */
export interface RiderSeatSupport {
  /** Mean height in metres relative to the solver cell. Default 1.65. */
  readonly height?: number;
  /** Vertical oscillation amplitude in metres. Default 0. */
  readonly amplitude?: number;
  /** Vertical oscillations per second in Hz. Default 2.5. */
  readonly frequency?: number;
  /** Phase in radians at world time zero. Default 0. */
  readonly phase?: number;
}

/** Optional initial heights and vertical motion. Heights default to static loaded balance. */
export interface RiderSeatInitial {
  /** Load-bearing saddle height in metres relative to the solver cell. */
  readonly horseHeight?: number;
  /** Initial saddle speed in m/s, positive up. Default 0. */
  readonly horseVelocity?: number;
  /** Pelvis centre height in metres relative to the solver cell. */
  readonly riderHeight?: number;
  /** Initial pelvis speed in m/s, positive up. Default 0. */
  readonly riderVelocity?: number;
}

/** One supported horse and seated rider in the reduced vertical model. */
export interface MountedSeat {
  /** Effective vertical horse mass, kg. */
  readonly horseMass: number;
  /** Rider mass, kg. Use zero for an unladen control. */
  readonly riderMass: number;
  /** Effective leg support stiffness, N/m. Default 52,000. */
  readonly supportStiffness?: number;
  /** Effective leg support damping, N s/m. Default 5,000. */
  readonly supportDamping?: number;
  /** Compliant saddle and seat stiffness, N/m. Default 35,000. */
  readonly seatStiffness?: number;
  /** Compliant saddle and seat damping, N s/m. Default 1,100. */
  readonly seatDamping?: number;
  /** Uncompressed pelvis height above the saddle in metres. Default 0.25. */
  readonly seatGap?: number;
  readonly support?: RiderSeatSupport;
  readonly initial?: RiderSeatInitial;
}

/** A batch of independent horse and seat pairs in authored order. */
export interface RiderSeatParams {
  readonly seats: readonly MountedSeat[];
}

/** Accepted heights, velocities and supportive impulses from the last completed tick. */
export interface RiderSeatState {
  /** Saddle height, metres. */
  readonly horseHeight: number;
  /** Vertical saddle speed, m/s. */
  readonly horseVelocity: number;
  /** Pelvis height, metres, or unloaded seat marker for a zero rider mass. */
  readonly riderHeight: number;
  /** Vertical pelvis speed, m/s. */
  readonly riderVelocity: number;
  /** Impulse applied to the horse by the external support, N s. */
  readonly supportImpulse: number;
  /** Impulse on the rider from the saddle and opposite on the horse, N s. */
  readonly saddleImpulse: number;
}

/** Loader options for a native mounted seat solver. */
export interface RiderSeatLoadOptions {
  /** Unique solver ID. Default 'rider-seat'. */
  readonly id?: string;
  /** Dyadic clock level. Default 2 (240 Hz). */
  readonly rate?: RateLevel;
  /** Optional cancellation for loading the Wasm assets. */
  readonly signal?: AbortSignal;
}

interface Kernel {
  readonly __stack_pointer: WebAssembly.Global;
  rider_seat_step(
    from: number,
    trial: number,
    model: number,
    drive: number,
    count: number,
    dt: number,
    gravityY: number,
    time: number,
  ): number;
}

interface Attachment {
  readonly host: SolverHost;
  readonly kernel: Kernel;
  readonly state: Region;
  readonly trial: number;
  readonly model: number;
  readonly drive: number;
  readonly count: number;
}

function seatError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#physics-rider-seat'), {
    cause,
  });
}

function finite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw seatError(`Supply a finite ${label}.`);
  return value;
}

function nonnegative(value: number, label: string): number {
  if (!(value >= 0 && Number.isFinite(value))) throw seatError(`Supply a finite nonnegative ${label}.`);
  return value;
}

function positive(value: number, label: string): number {
  if (!(value > 0 && Number.isFinite(value))) throw seatError(`Supply a finite positive ${label}.`);
  return value;
}

function authorSeat(seat: MountedSeat, gravity: number) {
  if (!seat) throw seatError('Give each mounted seat a horse mass and a rider mass.');
  const horse = positive(seat.horseMass, 'horse mass');
  const rider = nonnegative(seat.riderMass, 'rider mass');
  const legK = positive(seat.supportStiffness ?? 52_000, 'support stiffness');
  const legC = nonnegative(seat.supportDamping ?? 5_000, 'support damping');
  const seatK = positive(seat.seatStiffness ?? 35_000, 'seat stiffness');
  const seatC = nonnegative(seat.seatDamping ?? 1_100, 'seat damping');
  const gap = nonnegative(seat.seatGap ?? 0.25, 'seat gap');
  const support = seat.support;
  const height = finite(support?.height ?? 1.65, 'support height');
  const amplitude = nonnegative(support?.amplitude ?? 0, 'support amplitude');
  const frequency = nonnegative(support?.frequency ?? 2.5, 'support frequency');
  finite(TAU * frequency, 'support angular frequency');
  const phase = finite(support?.phase ?? 0, 'support phase') % TAU;
  const auxHeight = amplitude === 0 ? height : height + amplitude * sin(phase);
  const initial = seat.initial;
  const saddle = finite(
    initial?.horseHeight ?? auxHeight + (horse + rider) * (gravity / legK),
    'initial saddle height',
  );
  const horseVelocity = finite(initial?.horseVelocity ?? 0, 'initial saddle velocity');
  const pelvis = finite(
    rider === 0 ? saddle + gap : (initial?.riderHeight ?? saddle + gap + rider * (gravity / seatK)),
    'initial pelvis height',
  );
  const riderVelocity = rider === 0 ? horseVelocity : finite(initial?.riderVelocity ?? 0, 'initial pelvis velocity');
  return {
    model: [horse, rider, legK, legC, seatK, seatC, gap],
    drive: [height, amplitude, frequency, phase],
    state: [saddle, horseVelocity, pelvis, riderVelocity, 0, 0],
  };
}

async function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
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
      if (!response.ok) throw seatError(`Rider seat kernel HTTP ${response.status}. Serve its Wasm asset.`, 'failed');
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
    throw seatError('Use a SIMD-capable Wasm runtime and serve the rider seat assets.', 'failed', cause);
  }
}

function view(host: SolverHost, offset: number, count: number): Float64Array {
  return new Float64Array(host.memory.buffer, offset, count);
}

/** Reciprocal vertical motion of a horse's saddle and the seated rider's pelvis. */
export class RiderSeatSolver implements Solver<RiderSeatParams> {
  /** Layout 1 f64 rows are horseY, horseV, riderY, riderV, support impulse and saddle impulse. */
  readonly seatsField: FieldDescriptor;
  #attachment?: Attachment;

  private constructor(
    private readonly id: string,
    private readonly rate: RateLevel,
    private readonly plain: WebAssembly.Module,
    private readonly shared?: WebAssembly.Module,
  ) {
    this.seatsField = Object.freeze({
      name: id + '/seats',
      kind: 'scalarSeries',
      quantity: 'mountedSeatMotion',
      centring: 'cell',
      unit: 'm, m/s, N s',
    });
  }

  /** Load the optional mounted seat solve. A loaded instance belongs to one PhysicsWorld. */
  static async load(options: RiderSeatLoadOptions = {}): Promise<RiderSeatSolver> {
    if (!options || typeof options !== 'object') throw seatError('Supply rider seat options.');
    const { id = 'rider-seat', rate = 2, signal } = options;
    if (typeof id !== 'string' || !id.trim() || !isRateLevel(rate))
      throw seatError('Give the rider seat a nonempty ID and a dyadic rate level from 0 to 7.');
    const [plain, shared] = await Promise.all([
      compile(new URL(/* @vite-ignore */ './rider-seat-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? compile(new URL(/* @vite-ignore */ './rider-seat-kernel-shared.wasm?no-inline', import.meta.url), signal)
        : undefined,
    ]);
    return new RiderSeatSolver(id, rate, plain, shared);
  }

  /** Declare the accepted mounted seat field and fixed dyadic rate. */
  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      fields: [{ field: this.seatsField, access: 'write' }],
    };
  }

  /** Set up the authored pairs and copy their states into the arena. */
  init(host: SolverHost, params: RiderSeatParams): void {
    if (this.#attachment) throw seatError('Load a fresh rider seat solver for each world.');
    if (!Array.isArray(params?.seats) || params.seats.length === 0)
      throw seatError('Supply at least one mounted seat.');
    const count = params.seats.length;
    const rowBytes = (2 * STATE_WORDS + MODEL_WORDS + DRIVE_WORDS) * WORD_BYTES;
    const stackBytes = STACK_BYTES + WORD_BYTES;
    if (count * rowBytes + stackBytes >= MAX_MEMORY_PAGES * 65_536)
      throw seatError('Use fewer mounted seats to fit the native arena.');
    const gravity = host.gravity[1];
    if (!(gravity <= 0 && Number.isFinite(gravity)))
      throw seatError('Use downward or zero Y gravity for the supported seat model.');
    const inputs = Array.from(params.seats, (seat) => authorSeat(seat, gravity));
    const module = isShared(host.memory) ? this.shared : this.plain;
    if (!module) throw seatError('Use plain world memory or make shared Wasm available.');

    const allocations: Region[] = [];
    const allocate = (name: string, bytes: number, type: 'f64' | 'u8' = 'f64') => {
      const region = host.allocate(name, bytes, type, LAYOUT);
      allocations.push(region);
      return region;
    };
    try {
      const { exports } = new WebAssembly.Instance(module, { env: { memory: host.memory } });
      const kernel = exports as unknown as Kernel;
      if (!(kernel.__stack_pointer instanceof WebAssembly.Global) || typeof kernel.rider_seat_step !== 'function')
        throw seatError('Serve both rider seat kernels matching this package version.', 'failed');
      const state = allocate('mounted-seat-state', count * STATE_WORDS * WORD_BYTES);
      const trialRegion = allocate(
        'mounted-seat-trial',
        count * (STATE_WORDS + MODEL_WORDS + DRIVE_WORDS) * WORD_BYTES,
      );
      const stack = allocate('mounted-seat-stack', stackBytes, 'u8');
      const top = stack.byteOffset + stack.byteLength;
      kernel.__stack_pointer.value = top - (top % 16);
      const trial = trialRegion.byteOffset;
      const model = trial + count * STATE_WORDS * WORD_BYTES;
      const drive = model + count * MODEL_WORDS * WORD_BYTES;
      const rows = view(host, state.byteOffset, count * STATE_WORDS);
      const models = view(host, model, count * MODEL_WORDS);
      const drives = view(host, drive, count * DRIVE_WORDS);
      for (let i = 0; i < count; i++) {
        const seat = inputs[i]!;
        rows.set(seat.state, i * STATE_WORDS);
        models.set(seat.model, i * MODEL_WORDS);
        drives.set(seat.drive, i * DRIVE_WORDS);
      }
      this.#attachment = { host, kernel, state, trial, model, drive, count };
    } catch (cause) {
      for (const region of allocations.reverse()) host.free(region);
      if (cause instanceof MargoError) throw cause;
      throw seatError('Use worldMemory() and fewer mounted seats if the native arena cannot grow.', 'failed', cause);
    }
  }

  #ready(): Attachment {
    if (!this.#attachment) throw seatError('Add the rider seat solver to a PhysicsWorld before using it.');
    return this.#attachment;
  }

  /** Advance the entire batch of seats only after all native trials succeed. */
  step(context: StepContext, dt: number): void {
    const { host, kernel, state, trial, model, drive, count } = this.#ready();
    if (!(dt > 0 && Number.isFinite(dt)) || !Number.isSafeInteger(context?.tick) || context.tick < 0)
      throw seatError('Use a positive tick duration and nonnegative integer world tick.');
    const time = (context.tick + 1) * dt;
    if (!Number.isFinite(time)) throw seatError('Use a representable world time for the mounted seat.');
    const status = kernel.rider_seat_step(state.byteOffset, trial, model, drive, count, dt, host.gravity[1], time);
    if (status === 2)
      throw seatError(
        'Keep the horse and pelvis supported. Reduce the drive amplitude or adjust the contact setup to stay seated.',
      );
    if (status === 1)
      throw seatError('Use representable masses, stiffness, initial motion and drive at the authored scale.');
    if (status !== 0) throw seatError('Rebuild and serve the matching rider seat kernel.', 'failed');
    view(host, state.byteOffset, count * STATE_WORDS).set(view(host, trial, count * STATE_WORDS));
  }

  /** This mounted tier takes its support drive from the world clock. */
  importPorts(_tick: number): void {}

  /** Publish accepted seat rows in the current signed origin cell. */
  exportPorts(tick: number): readonly Port[] {
    const { host, state } = this.#ready();
    return [{ field: this.seatsField.name, region: state, tick, cell: host.cell }];
  }

  /** The world snapshots accepted seat motion and impulses. */
  stateRegions(): readonly Region[] {
    return [this.#ready().state];
  }

  /** Native trial storage has no persistent history. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Copy the complete accepted batch in authored order. */
  seats(): Float64Array {
    const { host, state, count } = this.#ready();
    return view(host, state.byteOffset, count * STATE_WORDS).slice();
  }

  /** Read accepted saddle and pelvis motion and the two supportive impulses. */
  sample(index: number): RiderSeatState {
    const { host, state, count } = this.#ready();
    if (!Number.isInteger(index) || index < 0 || index >= count)
      throw seatError('Choose an existing seat index from the authored batch.');
    const [horseHeight, horseVelocity, riderHeight, riderVelocity, supportImpulse, saddleImpulse] = view(
      host,
      state.byteOffset + index * STATE_WORDS * WORD_BYTES,
      STATE_WORDS,
    );
    return {
      horseHeight: horseHeight!,
      horseVelocity: horseVelocity!,
      riderHeight: riderHeight!,
      riderVelocity: riderVelocity!,
      supportImpulse: supportImpulse!,
      saddleImpulse: saddleImpulse!,
    };
  }
}
