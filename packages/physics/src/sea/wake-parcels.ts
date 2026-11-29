import { MargoError } from '@margoengine/math/errors';
import { DFSPH_PARCEL_LAYOUT, DFSPH_PARCEL_WORDS } from '../dfsph/exchange.js';
import type { DfsphSolver } from '../dfsph/index.js';
import { regionWords } from '../world/memory.js';
import type {
  Cell,
  FieldDescriptor,
  Port,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import { type WakeSourceGrid, wakePatch } from './submerged-wake.js';
import { WAKE_HEIGHT_FIELD, WAKE_LAYOUT } from './wake.js';

const PART_LAYOUT = 1;
const PART_WORDS = 8;
const LAYOUT = 1;
const F64 = Float64Array.BYTES_PER_ELEMENT;
const WORDS = DFSPH_PARCEL_WORDS;
/** nx,nz,dx,x0,z0,depth,density,volume,px,pz,last settled ticket. */
export const WAKE_PARCEL_STATE_WORDS = 11;

type Position = readonly [number, number, number];
export type WakeParcelCommand = { readonly emit: Position } | { readonly returnRow: number };
export interface WakeParcelCommands {
  /** Ordered actions at the start of a 60 Hz tick. Defaults to no transfer. */
  readonly commands?: (tick: number) => readonly WakeParcelCommand[];
}
export interface WakeParcelExchangeOptions {
  readonly liquid: Pick<DfsphSolver, 'parcelFields' | 'particleField' | 'particleVolume'>;
  /** Match the DFSPH solver's parcelCapacity. */
  readonly capacity: number;
  /** Radius of the local volume redistribution, in metres. Use at least one wake cell. */
  readonly radius: number;
  /** Identifier of this endpoint. Defaults to wakeParcels. */
  readonly id?: string;
}

export interface WakeParcelTransport {
  readonly volume: number;
  readonly momentum: readonly [number, number];
  readonly current: readonly [number, number];
}

/** @internal */
export function parcelFailure(fix: string): MargoError {
  return new MargoError('state', `${fix} See https://margoengine.com/errors#physics-wake`);
}

function requirePort(
  port: Port | undefined,
  field: FieldDescriptor,
  tick: number,
  cell: Cell,
  memory: WebAssembly.Memory,
  layout: number,
  count: number,
  exact = true,
): Float64Array {
  const region = port?.region;
  const owner = region?.memory ?? memory;
  if (
    port?.field !== field.name ||
    port.tick !== tick ||
    port.cell?.length !== 3 ||
    cell.some((x, i) => x !== port.cell[i]) ||
    region?.type !== 'f64' ||
    region.layout !== layout ||
    !Number.isSafeInteger(region.byteOffset) ||
    region.byteOffset < 0 ||
    region.byteOffset % F64 ||
    !Number.isSafeInteger(region.byteLength) ||
    region.byteLength <= 0 ||
    (exact ? region.byteLength !== count * F64 : region.byteLength % (count * F64) !== 0) ||
    !(owner instanceof WebAssembly.Memory) ||
    region.byteOffset + region.byteLength > owner.buffer.byteLength
  )
    throw parcelFailure(
      'Use the wake, parcel planner and DFSPH at the same 60 Hz rate and signed cell with their matching registered fields.',
    );
  return regionWords(owner, region) as Float64Array;
}

function physicalVolume(height: Float64Array, grid: WakeSourceGrid, depth: number): number {
  let sum = 0;
  for (const value of height) sum += value;
  return (grid.nx * grid.nz * depth + sum) * grid.dx * grid.dx;
}

function fullDisc(grid: WakeSourceGrid, x: number, z: number, radius: number): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(z) &&
    x - radius >= grid.x0 &&
    x + radius <= grid.x0 + grid.nx * grid.dx &&
    z - radius >= grid.z0 &&
    z + radius <= grid.z0 + grid.nz * grid.dx
  );
}

function gridOf(state: Float64Array): WakeSourceGrid {
  const [nx, nz, dx, x0, z0] = state;
  return { nx: nx!, nz: nz!, dx: dx!, x0: x0!, z0: z0! };
}

/**
 * Plans whole DFSPH parcels against the preceding accepted wake state. For this finite-depth
 * periodic linear tier, the affine potential U·x holds real depth-uniform horizontal transport.
 * The periodic perturbation potential has zero depth-integrated Eulerian mean to first order.
 * Use the same cell and 60 Hz staggered order: planner, DFSPH, then wake. Establish matching
 * rest density with at least one live particle before emitting. Actual accepted receipts settle volume and
 * horizontal impulse. Vertical momentum and local shear need a different receiver.
 * After an error inside the group, restore the whole-world snapshot taken before that tick and advance again: the
 * run then matches one that never failed, bit for bit. Advancing without the restore is refused, because DFSPH may
 * already have stepped.
 */
export class WakeParcelExchange implements Solver<WakeParcelCommands> {
  readonly id: string;
  readonly transport: FieldDescriptor;
  /** @internal */ readonly requests: FieldDescriptor;
  /** @internal */ readonly receipts: FieldDescriptor;
  /** @internal */ readonly particleField: FieldDescriptor;
  /** @internal */ readonly capacity: number;
  /** @internal */ readonly radius: number;
  private readonly liquid: WakeParcelExchangeOptions['liquid'];
  private host!: SolverHost;
  private request!: Region;
  private history!: Region;
  private candidates!: Float64Array;
  private commands?: WakeParcelCommands['commands'];
  private debit = new Float64Array(0);
  private patch = new Float64Array(0);

  constructor(options: WakeParcelExchangeOptions) {
    const { liquid, capacity, radius, id = 'wakeParcels' } = options ?? {};
    if (
      typeof id !== 'string' ||
      !id.length ||
      !liquid?.parcelFields ||
      !liquid.particleField ||
      !Number.isSafeInteger(capacity) ||
      capacity < 1 ||
      capacity > 0x1fffff ||
      !(Number.isFinite(radius) && radius > 0)
    )
      throw parcelFailure(
        'Choose a real DFSPH parcel interface, matching bounded parcelCapacity and positive source radius.',
      );
    this.id = id;
    this.liquid = liquid;
    this.requests = liquid.parcelFields.requests;
    this.receipts = liquid.parcelFields.receipts;
    this.particleField = liquid.particleField;
    this.capacity = capacity;
    this.radius = radius;
    this.transport = Object.freeze({
      name: `${id}.transport`,
      kind: 'scalarSeries',
      quantity: 'wakeMeanTransport',
      unit: 'grid, m, kg/m³, m³, kg m/s, index',
      centring: 'cell',
    });
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: this.requests, access: 'write' },
        { field: this.transport, access: 'read' },
        { field: WAKE_HEIGHT_FIELD, access: 'read' },
        { field: this.particleField, access: 'read' },
      ],
    };
  }

  init(host: SolverHost, { commands }: WakeParcelCommands = {}): void {
    if (commands !== undefined && typeof commands !== 'function')
      throw parcelFailure('Provide a pure compact parcel command callback returning a bounded array.');
    this.host = host;
    this.commands = commands;
    this.candidates = new Float64Array(this.capacity * WORDS);
    this.request = host.allocate(this.requests.name, this.candidates.byteLength, 'f64', DFSPH_PARCEL_LAYOUT);
    this.history = host.allocate(`${this.id}.ticketMassAndTick`, 3 * F64, 'f64', LAYOUT);
    this.words(this.history)[2] = -1;
  }

  step({ inputs, tick, level, cell }: StepContext): void {
    if (level !== 0) throw parcelFailure('Set this wake parcel group to the 60 Hz base rate.');
    const previousTick = this.words(this.history)[2]!;
    if (!Number.isSafeInteger(tick) || tick < 0 || tick < previousTick)
      throw parcelFailure('Advance parcel planning in clock order, or restore the earlier world snapshot first.');
    if (tick === previousTick) {
      // Planned, but the wake never accepted it: a member failed after this planner ran, and DFSPH may have stepped.
      if (inputs.get(this.transport.name)?.tick === tick - 1)
        throw parcelFailure(
          'A solver in the wake parcel group failed part way through this tick. You must restore the whole-world snapshot taken before it, then advance again.',
        );
      return;
    }
    const commands = this.commands ? this.commands(tick) : [];
    if (!Array.isArray(commands) || commands.length > this.capacity)
      throw parcelFailure('Keep the number of parcel commands within the shared parcel capacity.');
    this.candidates.fill(0);
    if (commands.length === 0) {
      this.words(this.request).set(this.candidates);
      this.words(this.history)[2] = tick;
      return;
    }
    const volume = this.liquid.particleVolume;
    const { memory } = this.host;
    const state = requirePort(
      inputs.get(this.transport.name),
      this.transport,
      tick - 1,
      cell,
      memory,
      LAYOUT,
      WAKE_PARCEL_STATE_WORDS,
    );
    const grid = gridOf(state);
    const h = requirePort(
      inputs.get(WAKE_HEIGHT_FIELD.name),
      WAKE_HEIGHT_FIELD,
      tick - 1,
      cell,
      memory,
      WAKE_LAYOUT,
      grid.nx * grid.nz,
    );
    const particles = requirePort(
      inputs.get(this.particleField.name),
      this.particleField,
      tick - 1,
      cell,
      memory,
      PART_LAYOUT,
      PART_WORDS,
      false,
    );
    const expectedMass = state[6]! * volume;
    const history = this.words(this.history);
    let ticket = history[0]!;
    let bodyMass = history[1]!;
    if (!(volume > 0 && expectedMass > 0 && Number.isFinite(expectedMass)))
      throw parcelFailure('Match the DFSPH rest density and particle volume to the wake water.');
    for (let slot = 7; slot < particles.length; slot += PART_WORDS) {
      const mass = particles[slot]!;
      if (mass === 0) continue;
      if (
        !(mass > 0 && Math.abs(mass - expectedMass) <= 4 * Number.EPSILON * expectedMass) ||
        (bodyMass && mass !== bodyMass)
      )
        throw parcelFailure('Match the DFSPH rest density and particle volume to the wake water.');
      bodyMass = mass;
    }
    if (!bodyMass)
      throw parcelFailure('Establish the matching wake and DFSPH density with one active initial particle.');
    if (this.debit.length !== h.length) {
      this.debit = new Float64Array(h.length);
      this.patch = new Float64Array(h.length);
    }
    this.debit.fill(0);
    const returns = new Set<number>();
    let count = 0;
    for (const command of commands) {
      if (!command || typeof command !== 'object' || 'emit' in command === 'returnRow' in command)
        throw parcelFailure('Provide each parcel command as emit: [x,y,z] or returnRow: body index.');
      const at = count * WORDS;
      const next = ticket + 1;
      if (!Number.isSafeInteger(next))
        throw parcelFailure('Restart the parcel exchange before its safe integer ticket range ends.');
      if ('emit' in command) {
        const p = command.emit;
        if (p?.length !== 3 || ![p[0], p[1], p[2]].every(Number.isFinite) || !fullDisc(grid, p[0], p[2], this.radius))
          throw parcelFailure('Place the emitted parcel in a finite, fully supported wake source disc.');
        this.patch.fill(0);
        wakePatch(grid, p[0], p[2], this.radius, -volume, this.patch);
        if (h.some((eta, i) => this.patch[i]! < 0 && !(state[5]! + eta + this.debit[i]! + this.patch[i]! > 0)))
          continue;
        for (let i = 0; i < h.length; i++) this.debit[i]! += this.patch[i]!;
        const px = bodyMass * (state[8]! / (state[6]! * state[7]!));
        const pz = bodyMass * (state[9]! / (state[6]! * state[7]!));
        if (!(Number.isFinite(px) && Number.isFinite(pz)))
          throw parcelFailure('Keep the wake parcel departure momentum finite.');
        this.candidates.set([next, -1, p[0], p[1], p[2], volume, px, 0, pz], at);
      } else {
        const row = command.returnRow;
        if (!Number.isSafeInteger(row) || row < 0 || returns.has(row) || (row + 1) * PART_WORDS > particles.length)
          throw parcelFailure('Return each DFSPH particle row at most once and within its published capacity.');
        returns.add(row);
        const i = row * PART_WORDS;
        if (particles[i + 7]! === 0) continue;
        if (
          !(Math.abs(particles[i + 7]! - bodyMass) <= 4 * Number.EPSILON * bodyMass) ||
          !fullDisc(grid, particles[i]!, particles[i + 2]!, this.radius)
        )
          throw parcelFailure('Return a matching-density particle within the whole supported wake source disc.');
        // DFSPH ignores the position and impulse of a negative request. Preserve the accepted source row in those
        // words for exact receipt identity after DFSPH compacts the particle array.
        const x = particles[i]!,
          y = particles[i + 1]!,
          z = particles[i + 2]!;
        const px = -bodyMass * particles[i + 3]!,
          py = -bodyMass * particles[i + 4]!,
          pz = -bodyMass * particles[i + 5]!;
        if (![y, px, py, pz].every(Number.isFinite)) throw parcelFailure('Return finite DFSPH positions and impulses.');
        this.candidates.set([next, row, x, y, z, -volume, px, py, pz], at);
      }
      ticket = next;
      count++;
    }
    this.words(this.request).set(this.candidates);
    history[0] = ticket;
    history[1] = bodyMass;
    history[2] = tick;
  }

  exportPorts(tick: number): readonly Port[] {
    return [{ field: this.requests.name, region: this.request, tick, cell: this.host.cell }];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [this.history, this.request];
  }

  extraState(): readonly Region[] {
    return [];
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }
}

/** @internal */
export class WakeParcelBank {
  readonly region: Region;
  private readonly trial = new Float64Array(WAKE_PARCEL_STATE_WORDS);

  constructor(
    private readonly host: SolverHost,
    private readonly exchange: WakeParcelExchange,
    private readonly grid: WakeSourceGrid,
    private readonly depth: number,
    private readonly density: number,
    height: Float64Array,
    current: readonly [number, number],
  ) {
    if (!Number.isFinite(depth) || exchange.radius < grid.dx || !height.every((h) => depth + h > 0))
      throw parcelFailure(
        'Use a closed, finite-depth wake with positive water columns and a parcel radius at least one cell wide.',
      );
    const volume = physicalVolume(height, grid, depth);
    const mass = density * volume;
    const px = mass * current[0],
      pz = mass * current[1];
    if (!(mass > 0 && Number.isFinite(mass) && Number.isFinite(px) && Number.isFinite(pz)))
      throw parcelFailure('Use finite basin mass and initial horizontal transport.');
    this.region = host.allocate(exchange.transport.name, WAKE_PARCEL_STATE_WORDS * F64, 'f64', LAYOUT);
    this.words().set([grid.nx, grid.nz, grid.dx, grid.x0, grid.z0, depth, density, volume, px, pz, 0]);
  }

  receive(context: StepContext, height: Float64Array): readonly [number, number] {
    const { memory } = this.host;
    const ex = this.exchange;
    const rows = ex.capacity * WORDS;
    const ask = requirePort(
      context.inputs.get(ex.requests.name),
      ex.requests,
      context.tick,
      context.cell,
      memory,
      DFSPH_PARCEL_LAYOUT,
      rows,
    );
    const got = requirePort(
      context.inputs.get(ex.receipts.name),
      ex.receipts,
      context.tick,
      context.cell,
      memory,
      DFSPH_PARCEL_LAYOUT,
      rows,
    );
    const particles = requirePort(
      context.inputs.get(ex.particleField.name),
      ex.particleField,
      context.tick,
      context.cell,
      memory,
      PART_LAYOUT,
      PART_WORDS,
      false,
    );
    const next = this.trial;
    next.set(this.words());
    const settled = next[10]!;
    const emitted = new Set<number>();
    for (let at = 0; at < got.length; at += WORDS) {
      const ticket = got[at]!;
      const wanted = ask[at]!;
      if (!Number.isSafeInteger(ticket) || ticket < 0 || !Number.isSafeInteger(wanted) || wanted < 0)
        throw parcelFailure('Use nonnegative safe integer DFSPH receipt and request tickets, with zero for padding.');
      // DFSPH retains its last receipt bytes when it receives no new requests.
      if (wanted <= settled && ticket <= settled) continue;
      if (ticket !== wanted || ticket !== next[10]! + 1)
        throw parcelFailure('Settle each DFSPH receipt against its matching current request and unique ticket.');
      next[10] = ticket;
      const volume = got[at + 5]!;
      const x = got[at + 2]!,
        y = got[at + 3]!,
        z = got[at + 4]!;
      const px = got[at + 6]!,
        py = got[at + 7]!,
        pz = got[at + 8]!;
      if (volume === 0) {
        if (got[at + 1] !== -1 || px !== 0 || py !== 0 || pz !== 0)
          throw parcelFailure('Refuse a parcel with no accepted particle row, volume or momentum.');
        continue;
      }
      if (
        volume !== ask[at + 5] ||
        ![px, py, pz, y].every(Number.isFinite) ||
        x !== ask[at + 2] ||
        y !== ask[at + 3] ||
        z !== ask[at + 4] ||
        !fullDisc(this.grid, x, z, ex.radius)
      )
        throw parcelFailure('Settle only finite, whole reserved parcels on both sides of the wet wake boundary.');
      if (volume < 0) {
        if (got[at + 1] !== -1 || px !== ask[at + 6] || py !== ask[at + 7] || pz !== ask[at + 8])
          throw parcelFailure('Match the returned DFSPH impulse to the authorized source particle.');
      } else {
        const row = got[at + 1]!;
        const mass = particles[row * PART_WORDS + 7]!;
        const expected = this.density * volume;
        if (
          !Number.isSafeInteger(row) ||
          row < 0 ||
          emitted.has(row) ||
          !(mass > 0 && Math.abs(mass - expected) <= 4 * Number.EPSILON * expected)
        )
          throw parcelFailure(
            'A successful emission must identify a unique live DFSPH particle slot of the reserved mass.',
          );
        // DFSPH forms the velocity by dividing the reservation by particle mass, then reports mass times that velocity.
        if ([px, py, pz].some((value, i) => value !== mass * (ask[at + 6 + i]! / mass)))
          throw parcelFailure('Match the emitted DFSPH impulse to the reserved parcel momentum.');
        emitted.add(row);
      }
      wakePatch(this.grid, x, z, ex.radius, -volume, height);
      next[8]! -= px;
      next[9]! -= pz;
    }
    this.refreshVolume(height);
    const mass = this.density * next[7]!;
    return [next[8]! / mass, next[9]! / mass];
  }

  private refreshVolume(height: Float64Array): void {
    const volume = physicalVolume(height, this.grid, this.depth);
    const mass = this.density * volume;
    if (
      !(mass > 0 && Number.isFinite(mass)) ||
      !Number.isFinite(this.trial[8]! / mass) ||
      !Number.isFinite(this.trial[9]! / mass) ||
      !height.every((h) => this.depth + h > 0)
    )
      throw parcelFailure(
        'Keep the closed dispersive parcel tier wet and within finite mass and horizontal transport.',
      );
    this.trial[7] = volume;
  }

  finish(height: Float64Array): void {
    this.refreshVolume(height);
  }

  accept(): void {
    this.words().set(this.trial);
  }

  read(): WakeParcelTransport {
    const bank = this.words();
    const mass = this.density * bank[7]!;
    return {
      volume: bank[7]!,
      momentum: [bank[8]!, bank[9]!],
      current: [bank[8]! / mass, bank[9]! / mass],
    };
  }

  private words(): Float64Array {
    return regionWords(this.host.memory, this.region) as Float64Array;
  }
}
