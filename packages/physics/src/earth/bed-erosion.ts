import { MargoError } from '@margoengine/math/errors';
import type { BedGrid } from '@margoengine/math/fields';
import { regionWords } from '../world/memory.js';
import type { FieldDescriptor, Port, Region, SolverHost, StepContext } from '../world/solver.js';

/** Layout of a sediment request (deposit depths then erosion depths) and its erosion receipt. */
export const BED_EROSION_LAYOUT = 1;

export const BED_EROSION_GRID_FIELD: FieldDescriptor = {
  name: 'bedErosion:grid',
  kind: 'scalarSeries',
  quantity: 'terrainGrid',
  unit: 'mixed',
  centring: 'cell',
};

export function bedErosionGrid(shape: Omit<BedGrid, 'cell'>): number[] {
  return [shape.columns, shape.rows, shape.width, shape.depth, ...shape.centre];
}

/**
 * The sediment writer owns the request. TerrainBed owns its receipt. Both use nonnegative metres
 * of bed elevation on the TerrainBed's own grid. The request's first plane deposits sediment;
 * its second plane asks to erode it. The receipt's only plane is erosion actually accepted.
 */
export function bedErosionFields(writer: string): { request: FieldDescriptor; accepted: FieldDescriptor } {
  if (typeof writer !== 'string' || writer.trim() === '')
    throw new MargoError('unsupported', 'Bed erosion needs a named writer. Supply its nonempty solver id.');
  const field = { kind: 'heightfield', quantity: 'height', unit: 'm', centring: 'vertex' } as const;
  return {
    request: { ...field, name: `bedErosion:${writer}:request` },
    accepted: { ...field, name: `bedErosion:${writer}:accepted` },
  };
}

interface Receipt {
  readonly fields: ReturnType<typeof bedErosionFields>;
  readonly region: Region;
  readonly next: Float64Array;
}

/** The terrain's side of the sediment transfer. Only published receipts are persistent world state. */
export class BedErosion {
  readonly states: readonly Region[];
  private readonly receipts: readonly Receipt[];
  private readonly deposits: Float64Array;
  private readonly demand: Float64Array;
  private readonly grid: Region;

  constructor(
    private readonly host: SolverHost,
    fields: readonly ReturnType<typeof bedErosionFields>[],
    count: number,
    shape: Omit<BedGrid, 'cell'>,
  ) {
    const coordinates = bedErosionGrid(shape);
    this.grid = host.allocate('bed-erosion-grid', coordinates.length * 8, 'f64', BED_EROSION_LAYOUT);
    (regionWords(host.memory, this.grid) as Float64Array).set(coordinates);
    this.receipts = fields.map((fields) => ({
      fields,
      region: host.allocate(fields.accepted.name, count * Float64Array.BYTES_PER_ELEMENT, 'f64', BED_EROSION_LAYOUT),
      next: new Float64Array(count),
    }));
    this.states = [this.grid, ...this.receipts.map(({ region }) => region)];
    this.deposits = new Float64Array(count);
    this.demand = new Float64Array(count);
  }

  prepare(context: StepContext): void {
    const count = this.demand.length;
    this.deposits.fill(0);
    this.demand.fill(0);
    for (const { fields, next } of this.receipts) {
      const packet = context.inputs.get(fields.request.name);
      if (
        !packet ||
        packet.tick !== context.tick ||
        packet.region.type !== 'f64' ||
        packet.region.layout !== BED_EROSION_LAYOUT ||
        packet.region.byteLength !== count * 2 * Float64Array.BYTES_PER_ELEMENT
      )
        throw new MargoError(
          'state',
          `Bed erosion received no current request on "${fields.request.name}". Use the terrain grid and stagger its writers before TerrainBed at 60 Hz.`,
        );
      const values = regionWords(packet.region.memory ?? this.host.memory, packet.region) as Float64Array;
      for (let i = 0; i < count; i++) {
        const deposit = values[i]!;
        const demand = values[count + i]!;
        const totalDeposit = this.deposits[i]! + deposit;
        const totalDemand = this.demand[i]! + demand;
        if (!(deposit >= 0 && demand >= 0 && Number.isFinite(totalDeposit) && Number.isFinite(totalDemand)))
          throw new MargoError(
            'unsupported',
            'Bed erosion request depths exceed numeric range. Use finite nonnegative depths with a finite total at each vertex.',
          );
        this.deposits[i] = totalDeposit;
        this.demand[i] = totalDemand;
        next[i] = demand;
      }
    }
  }

  deposit(vertex: number): number {
    return this.deposits[vertex]!;
  }

  requested(vertex: number): number {
    return this.demand[vertex]!;
  }

  accept(vertex: number, requested: number, removed: number): void {
    const fraction = requested > 0 ? removed / requested : 0;
    for (const { next } of this.receipts) next[vertex]! *= fraction;
  }

  commit(): void {
    for (const { region, next } of this.receipts) {
      (regionWords(this.host.memory, region) as Float64Array).set(next);
    }
  }

  ports(tick: number): Port[] {
    const cell = this.host.cell;
    const ports = this.receipts.map(({ fields, region }) => ({
      field: fields.accepted.name,
      region,
      tick,
      cell,
    }));
    ports.push({ field: BED_EROSION_GRID_FIELD.name, region: this.grid, tick, cell });
    return ports;
  }
}
