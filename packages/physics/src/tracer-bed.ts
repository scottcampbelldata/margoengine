import type { Bed } from '@margoengine/math/fields';
import {
  BED_EROSION_GRID_FIELD,
  BED_EROSION_LAYOUT,
  type bedErosionFields,
  bedErosionGrid,
} from './earth/bed-erosion.js';
import { BedChange, bedVertexAreas } from './earth/bed.js';
import { tracerError } from './tracer-errors.js';
import { regionWords } from './world/memory.js';
import type { Port, Region, SolverHost, StepContext } from './world/solver.js';

class BedFootprint {
  private readonly x0: number;
  private readonly z0: number;

  constructor(protected readonly bed: Bed) {
    this.x0 = bed.centre[0] - bed.width / 2;
    this.z0 = bed.centre[1] - bed.depth / 2;
  }

  contains(x: number, z: number): boolean {
    return x >= this.x0 && x <= this.x0 + this.bed.width && z >= this.z0 && z <= this.z0 + this.bed.depth;
  }

  triangle(x: number, z: number) {
    const { columns, rows, width, depth } = this.bed;
    const u = Math.min(columns, Math.max(0, ((x - this.x0) * columns) / width));
    const v = Math.min(rows, Math.max(0, ((z - this.z0) * rows) / depth));
    const column = Math.min(columns - 1, Math.floor(u));
    const row = Math.min(rows - 1, Math.floor(v));
    const a = u - column;
    const b = v - row;
    const base = (rows + 1) * column + row;
    const diagonal = a + b > 1;
    // Same two triangles as TerrainBed and the collision heightfield.
    const indices = [diagonal ? base + rows + 2 : base, base + rows + 1, base + 1];
    const weights = diagonal ? [a + b - 1, 1 - b, 1 - a] : [1 - (a + b), a, b];
    return { indices, weights };
  }
}

/** Conservative exchange between the mobile bed layer and the tracer's sediment parcels. */
export class TracerBedExchange extends BedFootprint {
  private readonly change: BedChange;
  private readonly stock: Region;

  constructor(
    private readonly host: SolverHost,
    bed: Bed,
    private readonly bulkDensity: number,
    thickness: number,
  ) {
    super(bed);
    this.change = new BedChange(host, bed, 'tracer-bed-change');
    const area = this.change.area;
    this.stock = host.allocate('tracer-mobile-bed-mass', area.length * 8, 'f64', 1);
    const available = this.available();
    for (let i = 0; i < area.length; i++) available[i] = bulkDensity * thickness * area[i]!;
  }

  clear(): void {
    this.change.clear();
  }

  erode(x: number, z: number, amount: number): number {
    return this.contains(x, z) ? this.move(x, z, amount, -1) : 0;
  }

  deposit(x: number, z: number, amount: number): void {
    this.move(x, z, amount, 1);
  }

  port(tick: number): Port {
    return this.change.port(tick, this.bed.cell);
  }

  regions(): readonly Region[] {
    return [this.stock, this.change.state];
  }

  private available(): Float64Array {
    return regionWords(this.host.memory, this.stock) as Float64Array;
  }

  private move(x: number, z: number, amount: number, sign: -1 | 1): number {
    const { indices, weights } = this.triangle(x, z);
    const available = this.available();
    const elevation = this.change.deltas;
    let moved = 0;
    let limited = false;
    for (let i = 0; i < 3; i++) {
      const index = indices[i]!;
      const requested = amount * weights[i]!;
      // Each vertex contributes its own remaining mobile mass. A bare vertex must not
      // prevent pickup from its neighbours in the same triangle.
      const movedHere = sign < 0 ? Math.min(requested, available[index]!) : requested;
      const change = sign * movedHere;
      moved += movedHere;
      limited ||= movedHere < requested;
      available[index]! += change;
      elevation[index]! += change / (this.bulkDensity * this.change.area[index]!);
    }
    return limited ? Math.min(amount, moved) : amount;
  }
}

const HEADER = 3; // Written tick, pending parcel count, pending dry mass.
const PARCEL = 4; // x, y, z and requested dry mass.

/** Tracer-side staging for bed parcels whose mass must be accepted before release. */
export class SharedTracerBedExchange extends BedFootprint {
  private readonly volumeMass: Float64Array;
  private readonly request: Region;
  private readonly pending: Region;
  private readonly grid: readonly number[];

  constructor(
    private readonly host: SolverHost,
    bed: Bed,
    bulkDensity: number,
    capacity: number,
    private readonly fields: ReturnType<typeof bedErosionFields>,
  ) {
    super(bed);
    this.grid = bedErosionGrid(bed);
    this.volumeMass = bedVertexAreas(bed).map((area) => {
      const mass = bulkDensity * area;
      if (!(mass > 0 && Number.isFinite(mass)))
        throw tracerError(
          'unsupported',
          'Shared sediment mass per metre is outside numeric range. Use physical bed dimensions, density and porosity.',
        );
      return mass;
    });
    this.request = host.allocate('tracer-bed-request', 2 * this.volumeMass.length * 8, 'f64', BED_EROSION_LAYOUT);
    this.pending = host.allocate('tracer-bed-pending', (HEADER + PARCEL * capacity) * 8, 'f64', 1);
    this.words(this.pending)[0] = -1;
  }

  regions(): readonly Region[] {
    return [this.request, this.pending];
  }

  port(tick: number): Port {
    return { field: this.fields.request.name, region: this.request, tick, cell: this.host.cell };
  }

  clear(): void {
    this.words(this.request).fill(0);
  }

  deposit(x: number, z: number, amount: number): void {
    this.add(x, z, amount, 0);
  }

  propose(position: readonly [number, number, number], amount: number, dx: number, dz: number): boolean {
    const [x, y, z] = position;
    if (!this.contains(x + dx, z + dz)) return false;
    this.add(x + dx, z + dz, amount, this.volumeMass.length);
    const pending = this.words(this.pending);
    const at = HEADER + pending[1]! * PARCEL;
    pending[at] = x;
    pending[at + 1] = y;
    pending[at + 2] = z;
    pending[at + 3] = amount;
    pending[1]! += 1;
    pending[2]! += amount;
    return true;
  }

  get proposedMass(): number {
    return this.words(this.pending)[2]!;
  }

  get writtenTick(): number {
    return this.words(this.pending)[0]!;
  }

  markWritten(tick: number): void {
    this.words(this.pending)[0] = tick;
  }

  settle(
    context: StepContext,
    dx: number,
    dz: number,
    emit: (x: number, y: number, z: number, accepted: number) => void,
  ): void {
    const grid = context.inputs.get(BED_EROSION_GRID_FIELD.name);
    if (
      !grid ||
      grid.region.type !== 'f64' ||
      grid.region.layout !== BED_EROSION_LAYOUT ||
      grid.region.byteLength !== this.grid.length * 8 ||
      !grid.cell.every((value, axis) => value === this.bed.cell[axis]) ||
      !this.words(grid.region).every((value, index) => value === this.grid[index])
    )
      throw tracerError(
        'unsupported',
        'Shared sediment must use the live TerrainBed grid. Pass that terrain’s bed to every writer.',
      );
    if (this.writtenTick < 0) return;
    const accepted = this.accepted(context.inputs.get(this.fields.accepted.name));
    if (!accepted || this.writtenTick !== context.tick - 1)
      throw tracerError(
        'state',
        'A shared-bed sediment receipt is missing. Step all sediment writers before TerrainBed at 60 Hz.',
      );
    const depths = this.words(this.request);
    const pending = this.words(this.pending);
    const count = this.volumeMass.length;
    const end = HEADER + PARCEL * pending[1]!;
    for (let at = HEADER; at < end; at += PARCEL) {
      const x = pending[at]!,
        y = pending[at + 1]!,
        z = pending[at + 2]!;
      const mass = pending[at + 3]!;
      const { indices, weights } = this.triangle(x + dx, z + dz);
      let moved = 0;
      for (let i = 0; i < 3; i++) {
        const index = indices[i]!;
        const claim = depths[count + index]!;
        if (claim > 0) moved += mass * weights[i]! * (accepted[index]! / claim);
      }
      if (moved > 0) emit(x, y, z, Math.min(mass, moved));
    }
    pending.fill(0, 1, end);
  }

  /** Dry mass already taken from the bed and awaiting the tracer's next step. */
  inTransit(): number {
    const received = this.accepted(this.host.port(this.fields.accepted.name));
    return received?.reduce((mass, depth, vertex) => mass + depth * this.volumeMass[vertex]!, 0) ?? 0;
  }

  private accepted(port: Port | undefined): Float64Array | undefined {
    if (!port || port.tick !== this.writtenTick || this.writtenTick < 0) return undefined;
    if (
      port.region.type !== 'f64' ||
      port.region.layout !== BED_EROSION_LAYOUT ||
      port.region.byteLength !== this.volumeMass.length * 8
    )
      throw tracerError(
        'unsupported',
        'A shared-bed receipt uses the wrong vertex grid. Join TerrainBed with the same grid and layout.',
      );
    const accepted = this.words(port.region);
    const depths = this.words(this.request);
    for (let vertex = 0; vertex < accepted.length; vertex++) {
      const amount = accepted[vertex]!;
      if (!(amount >= 0 && amount <= depths[this.volumeMass.length + vertex]!))
        throw tracerError(
          'unsupported',
          'A shared bed accepted more than the finite erosion requested. Supply the current TerrainBed receipt.',
        );
    }
    return accepted;
  }

  private add(x: number, z: number, amount: number, offset: number): void {
    const depths = this.words(this.request);
    const { indices, weights } = this.triangle(x, z);
    for (let i = 0; i < 3; i++) {
      const index = indices[i]!;
      depths[offset + index]! += (amount * weights[i]!) / this.volumeMass[index]!;
    }
  }

  private words(region: Region): Float64Array {
    return regionWords(region.memory ?? this.host.memory, region) as Float64Array;
  }
}
