import type { Bed } from '@margoengine/math/fields';
import { BedChange, bedVertexCount } from '../earth/bed.js';
import { regionWords } from '../world/memory.js';
import type { Cell, Port, Region, SolverHost } from '../world/solver.js';
import { granularMpmError } from './errors.js';

export type LayerRaster = (
  points: number,
  count: number,
  grid: number,
  columns: number,
  rows: number,
  volumes: number,
) => void;

/** Converts changes in the layer's material volume into shared bed-height changes. */
export class GranularLayer {
  private readonly change: BedChange;
  private readonly shape: Region;
  private readonly previous: Region;
  private readonly next: Region;
  private readonly initial: Region;
  private readonly installation: Region;

  constructor(
    private readonly host: SolverHost,
    private readonly bed: Bed,
    private readonly cellSize: number,
    private readonly raster: LayerRaster,
  ) {
    const count = bedVertexCount(bed);
    const allocate = (name: string, size: number) => host.allocate(name, 8 * size, 'f64', 1);
    this.change = new BedChange(host, bed, 'granular-layer-bedChange');
    this.shape = allocate('granular-layer-grid', 6);
    this.previous = allocate('granular-layer-prior-volume', count);
    this.next = allocate('granular-layer-volume-trial', count);
    this.initial = allocate('granular-layer-volume-baseline-trial', count);
    this.installation = allocate('granular-layer-seeded', 1);
    const shape = [
      bed.centre[0] - bed.width / 2.0,
      bed.centre[1] - bed.depth / 2.0,
      bed.columns / bed.width,
      bed.rows / bed.depth,
      0,
      0,
    ];
    if (!shape.every(Number.isFinite))
      throw granularMpmError('Use representable dimensions and centre for the receiving bed grid.');
    this.words(this.shape).set(shape);
  }

  prepare(from: Region, trial: Region, count: number, cell: Cell): Region {
    const baseline = this.words(this.installation)[0] === 0 ? this.initial : this.previous;
    if (baseline === this.initial) this.evaluate(from, count, cell, baseline);
    this.evaluate(trial, count, cell, this.next);
    const previous = this.words(baseline);
    const current = this.words(this.next);
    const area = this.change.area;
    for (let i = 0; i < area.length; i++) {
      const change = (current[i]! - previous[i]!) / area[i]!;
      if (
        !(current[i]! >= 0 && previous[i]! >= 0 && area[i]! > 0) ||
        !Number.isFinite(area[i]!) ||
        !Number.isFinite(change)
      )
        throw granularMpmError(
          'Use material volumes and receiving bed dimensions that keep the projected change finite.',
        );
    }
    return baseline;
  }

  commit(baseline: Region): void {
    const current = this.words(this.next);
    const previous = this.words(baseline);
    const delta = this.change.deltas;
    const area = this.change.area;
    for (let i = 0; i < area.length; i++) delta[i] = (current[i]! - previous[i]!) / area[i]!;
    this.words(this.previous).set(current);
    this.words(this.installation)[0] = 1;
  }

  port(tick: number): Port {
    return this.change.port(tick, this.bed.cell);
  }

  regions(): readonly Region[] {
    return [this.previous, this.installation, this.change.state];
  }

  private evaluate(points: Region, count: number, cell: Cell, volume: Region): void {
    const shape = this.words(this.shape);
    const bedCell = this.bed.cell;
    const x = (cell[0] - bedCell[0]) * this.cellSize;
    const z = (cell[2] - bedCell[2]) * this.cellSize;
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw granularMpmError('Use compatible cell origins for the granular layer and receiving bed.');
    shape[4] = x;
    shape[5] = z;
    this.raster(points.byteOffset, count, this.shape.byteOffset, this.bed.columns, this.bed.rows, volume.byteOffset);
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }
}
