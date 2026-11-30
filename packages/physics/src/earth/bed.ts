// The terrain bed of the physics framework (docs/physics-framework.md, section 4, "terrain bed"; PA-37): one grid of
// elevations that erosion, slides and craters change and that colliders, water and hooves read, as a registry field.
//
// - `TerrainBed` is the solver that owns the field `bed`. It keeps the elevations in f64 (a metre of bed eroded in a
//   century is a few nanometres a frame, which an f32 elevation of a few hundred metres would round away), adds what other
//   solvers accumulate into the field `bedChange` (metres of elevation, summed by contributor id then vertex by the
//   registry), keeps the bed above its bedrock and records the volume the bedrock refused, and publishes the elevations
//   rounded once to f32.
// - `BedSurface` samples a bed: the elevation and normal at a point, on the triangles the physics kernel cuts the grid into,
//   so a ray, a contact and a sample all see one surface.
// - `BedChange` is what a contributor holds: a region of per-vertex changes and its port.
// - `bedVertexAreas` and `bedVolume` give the volume a change moves, exactly for that triangulation, so a contributor that
//   removes a volume here and puts the same volume there conserves mass to rounding.
import { MargoError } from '@margoengine/math/errors';
import type { Bed, BedGrid, BedSample } from '@margoengine/math/fields';
import { regionWords } from '../world/memory.js';
import type {
  Cell,
  FieldDescriptor,
  Port,
  RateLevel,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import { BED_EROSION_GRID_FIELD, BedErosion, bedErosionFields } from './bed-erosion.js';

/** The registry field of the bed: vertex elevations, m, owned by {@link TerrainBed}. */
export const BED_FIELD: FieldDescriptor = {
  name: 'bed',
  kind: 'heightfield',
  quantity: 'bedElevation',
  unit: 'm',
  centring: 'vertex',
};

/**
 * The registry field every bed writer adds to: the change of each vertex's elevation this tick, m (positive deposits,
 * negative erodes). Contributors add; the registry sums them by contributor id, then vertex; {@link TerrainBed} applies them.
 */
export const BED_CHANGE_FIELD: FieldDescriptor = {
  name: 'bedChange',
  kind: 'heightfield',
  quantity: 'height',
  unit: 'm',
  centring: 'vertex',
};

/** The layout of a bed's regions; a reader that knows another version refuses the port. */
export const BED_LAYOUT = 1;

/** A bed's grid without its cell: where it lies and how fine it is (see `BedGrid` in `@margoengine/math/fields`). */
export type BedShape = Omit<BedGrid, 'cell'>;

const ORIGIN: Cell = [0, 0, 0];

/**
 * The number of vertices of a grid, `(columns + 1) * (rows + 1)`.
 * @throws MargoError for a grid that is not whole cells above zero, or a size that is not finite and above zero.
 */
export function bedVertexCount(shape: BedShape): number {
  const { columns, rows, width, depth, centre } = shape;
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1)
    throw new MargoError(
      'unsupported',
      `A bed has whole numbers of cells from 1 up along x and z (got ${columns} by ${rows}); pass both.`,
    );
  if (!(width > 0) || !(depth > 0) || !Number.isFinite(width) || !Number.isFinite(depth))
    throw new MargoError(
      'unsupported',
      `A bed's width and depth are finite sizes above zero in metres (got ${width} by ${depth}); pass both in metres.`,
    );
  if (!centre || centre.length !== 2 || !centre.every(Number.isFinite))
    throw new MargoError(
      'unsupported',
      'A bed centre is [x, z], two finite metres from its cell origin; pass [0, 0] for the middle.',
    );
  const count = (columns + 1) * (rows + 1);
  if (!Number.isSafeInteger(count))
    throw new MargoError(
      'unsupported',
      `A bed of ${columns} by ${rows} cells has more vertices than a whole number can count; use fewer cells.`,
    );
  return count;
}

/**
 * The area each vertex stands for, m^2, so that `sum(elevation * area)` is exactly the volume under the triangulated
 * surface (the integral of the piecewise-linear bed above the datum). A triangle's integral is its area times the mean of
 * its three heights; each cell's four vertices lie on its two triangles once (the two off the diagonal) or twice (the two on
 * it), so a vertex's area is `width * depth / (6 * columns * rows)` times the number of triangles it touches.
 */
export function bedVertexAreas(shape: BedShape): Float64Array {
  const count = bedVertexCount(shape),
    { columns, rows, width, depth } = shape,
    sixth = ((width / columns) * (depth / rows)) / 6,
    out = new Float64Array(count);
  for (let c = 0; c < columns; c++)
    for (let r = 0; r < rows; r++) {
      const at = (row: number, column: number): number => row + (rows + 1) * column;
      // First triangle (r, c), (r + 1, c), (r, c + 1); second (r + 1, c + 1), (r, c + 1), (r + 1, c): the diagonal joins
      // (r + 1, c) and (r, c + 1).
      out[at(r, c)]! += sixth;
      out[at(r + 1, c + 1)]! += sixth;
      out[at(r + 1, c)]! += 2 * sixth;
      out[at(r, c + 1)]! += 2 * sixth;
    }
  return out;
}

/** The volume between the bed and the datum height `datum`, m^3: `sum((elevation - datum) * area)`, below it counting negative. */
export function bedVolume(shape: BedShape, elevations: ArrayLike<number>, datum = 0): number {
  const area = bedVertexAreas(shape);
  if (elevations.length !== area.length)
    throw new MargoError(
      'unsupported',
      `This bed has ${area.length} vertices and got ${elevations.length} elevations; pass one each.`,
    );
  let volume = 0;
  for (let i = 0; i < area.length; i++) volume += (elevations[i]! - datum) * area[i]!;
  return volume;
}

/** A bed sampled on the kernel's triangles. */
class BedSurface implements Bed {
  readonly columns: number;
  readonly rows: number;
  readonly width: number;
  readonly depth: number;
  readonly centre: readonly [number, number];
  private readonly source: () => ArrayLike<number>;

  constructor(
    shape: BedShape,
    private readonly origin: Cell | (() => Cell),
    source: () => ArrayLike<number>,
  ) {
    bedVertexCount(shape);
    this.columns = shape.columns;
    this.rows = shape.rows;
    this.width = shape.width;
    this.depth = shape.depth;
    this.centre = [shape.centre[0], shape.centre[1]];
    this.source = source;
  }

  get cell(): Cell {
    return typeof this.origin === 'function' ? this.origin() : this.origin;
  }

  get elevations(): ArrayLike<number> {
    return this.source();
  }

  sample(x: number, z: number, out: BedSample = { elevation: 0, normal: [0, 1, 0] }): BedSample {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new MargoError('unsupported', `A bed is sampled at finite metres (got ${x}, ${z}); pass a point.`);
    const { columns, rows, width, depth, centre } = this,
      h = this.source(),
      // Grid coordinates, clamped onto the grid so the bed continues at its border's elevation.
      u = Math.min(columns, Math.max(0, ((x - centre[0]) / width + 0.5) * columns)),
      v = Math.min(rows, Math.max(0, ((z - centre[1]) / depth + 0.5) * rows)),
      c = Math.min(columns - 1, Math.floor(u)),
      r = Math.min(rows - 1, Math.floor(v)),
      s = u - c,
      t = v - r,
      stride = rows + 1,
      a = h[r + stride * c]!,
      b = h[r + 1 + stride * c]!,
      d = h[r + stride * (c + 1)]!,
      e = h[r + 1 + stride * (c + 1)]!,
      dx = width / columns,
      dz = depth / rows;
    let slopeX: number, slopeZ: number;
    if (s + t <= 1) {
      // The triangle (r, c), (r + 1, c), (r, c + 1).
      out.elevation = a + s * (d - a) + t * (b - a);
      slopeX = (d - a) / dx;
      slopeZ = (b - a) / dz;
    } else {
      // The triangle (r + 1, c + 1), (r + 1, c), (r, c + 1).
      out.elevation = e + (1 - s) * (b - e) + (1 - t) * (d - e);
      slopeX = (e - b) / dx;
      slopeZ = (e - d) / dz;
    }
    const length = Math.sqrt(slopeX * slopeX + 1 + slopeZ * slopeZ);
    out.normal[0] = -slopeX / length;
    out.normal[1] = 1 / length;
    out.normal[2] = -slopeZ / length;
    return out;
  }
}

/**
 * A bed over plain elevations (a `Float32Array` or an array), for a reader that holds them itself.
 * @throws MargoError for a grid that is not valid, or elevations that are not one per vertex.
 */
export function bedSurface(shape: BedShape, elevations: ArrayLike<number>, cell: Cell = ORIGIN): Bed {
  const count = bedVertexCount(shape);
  if (elevations.length !== count)
    throw new MargoError(
      'unsupported',
      `A bed of ${shape.columns} by ${shape.rows} cells has ${count} vertices; got ${elevations.length} elevations, so pass one each.`,
    );
  return new BedSurface(shape, cell, () => elevations);
}

/**
 * A bed over a port of the field `bed` in the world's memory, read in place. It takes a fresh view when the memory has grown,
 * so it stays valid for the life of the world, and `cell` is the port's.
 * @throws MargoError for a port that is not f32 or not one elevation per vertex, or a layout this module does not know.
 */
export function bedFromPort(memory: WebAssembly.Memory, port: Port, shape: BedShape): Bed {
  const count = bedVertexCount(shape);
  if (port.field !== BED_FIELD.name)
    throw new MargoError('unsupported', `Port "${port.field}" is not the bed; pass the port of field "bed".`);
  if (port.region.layout !== BED_LAYOUT)
    throw new MargoError(
      'unsupported',
      `The bed port has layout ${port.region.layout}; this reader knows layout ${BED_LAYOUT}, so update the reader or the bed to the same version.`,
    );
  if (port.region.type !== 'f32' || port.region.byteLength !== count * 4)
    throw new MargoError(
      'unsupported',
      `The bed port holds ${port.region.byteLength} bytes of ${port.region.type}; a ${shape.columns} by ${shape.rows} bed is ${count} f32 elevations, so pass the shape the bed was made with.`,
    );
  return new BedSurface(shape, port.cell, bedRows(memory, port.region));
}

function bedRows(memory: WebAssembly.Memory, region: Region): () => ArrayLike<number> {
  let buffer: ArrayBufferLike | undefined;
  let view: ArrayLike<number>;
  return () => {
    if (memory.buffer !== buffer) {
      buffer = memory.buffer;
      view = regionWords(memory, region);
    }
    return view;
  };
}

/** What {@link TerrainBed} is made from. */
export interface TerrainBedParams extends BedShape {
  /** The solver's id in the world (default `'bed'`); contributors and readers name the field, not the id. */
  readonly id?: string;
  /**
   * The starting elevations, m: one per vertex in the grid's layout, or a function of (x, z) m from the cell's origin
   * (evaluated once per vertex, in f64).
   */
  readonly elevations: ArrayLike<number> | ((x: number, z: number) => number);
  /**
   * The bedrock, m: the lowest the bed may go at each vertex, one per vertex or a function of (x, z). What a change would
   * cut below it is refused and counted in {@link TerrainBed.refusedVolume}. Default none: the bed has no floor.
   */
  readonly bedrock?: ArrayLike<number> | ((x: number, z: number) => number);
}

const LEDGER = 3;

/**
 * The solver that owns the terrain bed. Each tick it adds what others accumulated into `bedChange` to the elevations, keeps
 * them above the bedrock, and publishes them as the field `bed`. It steps at the base rate; erosion, slides and craters add
 * to it, and colliders, water and hooves read it.
 */
export class TerrainBed implements Solver<TerrainBedParams> {
  private readonly id: string;
  private shape!: BedShape;
  private host!: SolverHost;
  private area!: Float64Array;
  private count = 0;
  private elevation!: Region;
  private bedrock!: Region;
  private pending!: Region;
  private start!: Region;
  private ledger!: Region;
  private startLedger!: Region;
  private heights!: Region;
  private erosion?: BedErosion;
  private readonly sedimentFields: readonly ReturnType<typeof bedErosionFields>[];

  /**
   * @param id The solver's id (default `'bed'`).
   * @param options Opt-in sediment writer ids on this bed. Stagger the writers before the terrain at 60 Hz.
   */
  constructor(id = 'bed', options: { sedimentWriters?: readonly string[] } = {}) {
    this.id = id;
    const writers = [...(options.sedimentWriters ?? [])].sort();
    if (new Set(writers).size !== writers.length)
      throw new MargoError(
        'unsupported',
        'A bed sediment writer was listed more than once. Supply each writer id once.',
      );
    this.sedimentFields = writers.map(bedErosionFields);
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [
        { field: BED_FIELD, access: 'write' },
        { field: BED_CHANGE_FIELD, access: 'write' },
        ...(this.sedimentFields.length ? [{ field: BED_EROSION_GRID_FIELD, access: 'write' as const }] : []),
        ...this.sedimentFields.flatMap(({ request, accepted }) => [
          { field: request, access: 'read' as const },
          { field: accepted, access: 'write' as const },
        ]),
      ],
      rate: 0 as RateLevel,
      stableRate: () => 0 as RateLevel,
    };
  }

  init(host: SolverHost, params: TerrainBedParams): void {
    const { columns, rows, width, depth } = params,
      centre = params.centre ?? [0, 0],
      shape: BedShape = { columns, rows, width, depth, centre },
      count = bedVertexCount(shape);
    this.shape = shape;
    this.host = host;
    this.count = count;
    this.area = bedVertexAreas(shape);
    const evaluate = (
      source: ArrayLike<number> | ((x: number, z: number) => number),
      into: Float64Array,
      what: string,
    ): void => {
      if (typeof source !== 'function' && source.length !== count)
        throw new MargoError(
          'unsupported',
          `A ${columns} by ${rows} bed has ${count} vertices; ${what} has ${source.length} values, one each is needed.`,
        );
      for (let c = 0; c <= columns; c++)
        for (let r = 0; r <= rows; r++) {
          const i = r + (rows + 1) * c,
            value =
              typeof source === 'function'
                ? source(centre[0] - width / 2 + (width * c) / columns, centre[1] - depth / 2 + (depth * r) / rows)
                : source[i]!;
          if (!Number.isFinite(value))
            throw new MargoError('unsupported', `${what} at vertex ${i} is ${value}; pass finite metres.`);
          into[i] = value;
        }
    };
    const start = new Float64Array(count);
    evaluate(params.elevations, start, 'the elevations');
    const floor = new Float64Array(count).fill(Number.NEGATIVE_INFINITY);
    if (this.sedimentFields.length && params.bedrock === undefined)
      throw new MargoError(
        'unsupported',
        'Shared sediment needs a finite mobile bed. Supply bedrock below the starting elevations.',
      );
    if (params.bedrock !== undefined) evaluate(params.bedrock, floor, 'the bedrock');
    for (let i = 0; i < count; i++)
      if (start[i]! < floor[i]!)
        throw new MargoError(
          'unsupported',
          `The bed starts below its bedrock at vertex ${i} (${start[i]} m against ${floor[i]} m); lower the bedrock.`,
        );
    this.elevation = host.allocate('elevation', count * 8, 'f64', BED_LAYOUT);
    this.bedrock = host.allocate('bedrock', count * 8, 'f64', BED_LAYOUT);
    this.pending = host.allocate('pending', count * 8, 'f64', BED_LAYOUT);
    this.start = host.allocate('start', count * 8, 'f64', BED_LAYOUT);
    this.ledger = host.allocate('ledger', LEDGER * 8, 'f64', BED_LAYOUT);
    this.startLedger = host.allocate('startLedger', LEDGER * 8, 'f64', BED_LAYOUT);
    this.heights = host.allocate('heights', count * 4, 'f32', BED_LAYOUT);
    this.words(this.elevation).set(start);
    this.words(this.bedrock).set(floor);
    this.words(this.heights).set(start);
    if (this.sedimentFields.length) this.erosion = new BedErosion(host, this.sedimentFields, count, shape);
  }

  step(context: StepContext, _dt: number): void {
    if (this.erosion && this.host.publishedPort?.(BED_FIELD.name)?.tick === context.tick) return;
    this.erosion?.prepare(context);
    this.words(this.start).set(this.words(this.elevation));
    this.words(this.startLedger).set(this.words(this.ledger));
    try {
      this.apply(this.erosion);
      this.erosion?.commit();
    } catch (error) {
      this.rollback();
      throw error;
    }
  }

  iterate(context: StepContext, _dt: number): void {
    if (this.erosion)
      throw new MargoError(
        'unsupported',
        'Bed sediment receipts need a staggered exchange. Step the sediment writers before TerrainBed.',
      );
    this.rollback();
    this.apply();
  }

  rollback(): void {
    const start = this.words(this.start);
    this.words(this.elevation).set(start);
    this.words(this.ledger).set(this.words(this.startLedger));
    // The published elevations go back too: `apply` writes only the vertices it changes, so a vertex the first try changed
    // and the second leaves alone would keep the first try's elevation.
    (regionWords(this.host.memory, this.heights) as Float32Array).set(start);
  }

  importPorts(_tick: number): void {
    const sum = this.host.port(BED_CHANGE_FIELD.name),
      pending = this.words(this.pending);
    if (!sum) {
      pending.fill(0);
      return;
    }
    const added = regionWords(this.host.memory, sum.region);
    if (added.length !== this.count)
      throw new MargoError(
        'unsupported',
        `Contributions to "bedChange" have ${added.length} values; this bed has ${this.count} vertices, so make each BedChange on the bed's own grid.`,
      );
    for (let i = 0; i < this.count; i++) {
      if (!Number.isFinite(added[i]!))
        throw new MargoError(
          'unsupported',
          `A contribution to "bedChange" is ${added[i]} at vertex ${i}; contribute finite metres.`,
        );
      pending[i] = added[i]!;
    }
  }

  exportPorts(tick: number): readonly Port[] {
    return [
      { field: BED_FIELD.name, region: this.heights, tick, cell: this.host.cell },
      ...(this.erosion?.ports(tick) ?? []),
    ];
  }

  stateRegions(): readonly Region[] {
    return [this.elevation, this.bedrock, this.ledger, this.heights, ...(this.erosion?.states ?? [])];
  }

  extraState(): readonly Region[] {
    return [this.pending, this.start, this.startLedger];
  }

  /** The grid this bed lies on, in the cell the world steps it in. */
  get grid(): BedGrid {
    return { ...this.shape, cell: this.host.cell };
  }

  /** The published elevations and current origin cell, read in place. */
  get bed(): Bed {
    return new BedSurface(this.shape, () => this.host.cell, bedRows(this.host.memory, this.heights));
  }

  /** The elevations in f64, m, a copy. */
  elevations(): Float64Array {
    return this.words(this.elevation).slice();
  }

  /** The volume between the bed and the height `datum`, m^3. */
  volume(datum = 0): number {
    return bedVolume(this.shape, this.words(this.elevation), datum);
  }

  /** The volume of change contributors asked for so far, m^3 (deposits positive, erosion negative), refusals included. */
  requestedVolume(): number {
    return this.words(this.ledger)[0]!;
  }

  /**
   * The volume the bedrock refused so far, m^3: what contributors tried to cut below it. The volume is conserved as
   * `volume() - startVolume = requestedVolume() + refusedVolume()`.
   */
  refusedVolume(): number {
    return this.words(this.ledger)[1]!;
  }

  /** How many steps changed at least one elevation. */
  revisions(): number {
    return this.words(this.ledger)[2]!;
  }

  private apply(erosion?: BedErosion): void {
    const e = this.words(this.elevation),
      p = this.words(this.pending),
      floor = this.words(this.bedrock),
      out = regionWords(this.host.memory, this.heights) as Float32Array,
      ledger = this.words(this.ledger);
    let requested = 0,
      refused = 0,
      changed = false;
    for (let i = 0; i < this.count; i++) {
      const delta = p[i]! + (erosion?.deposit(i) ?? 0);
      if (delta === 0 && !erosion) continue;
      requested += delta * this.area[i]!;
      let next = e[i]! + delta;
      if (next < floor[i]!) {
        refused += (floor[i]! - next) * this.area[i]!;
        next = floor[i]!;
      }
      if (erosion) {
        const demand = erosion.requested(i);
        const elevation = Math.max(next - demand, floor[i]!);
        // Accept only the cut represented in TerrainBed's own doubles.
        const removed = Math.min(demand, next - elevation);
        erosion.accept(i, demand, removed);
        next = elevation;
        requested -= demand * this.area[i]!;
        refused += (demand - removed) * this.area[i]!;
        if (!Number.isFinite(next) || !Number.isFinite(Math.fround(next)))
          throw new MargoError(
            'unsupported',
            'The exchanged sediment puts terrain outside numeric range. Use physical bed elevations and depths.',
          );
      }
      if (next !== e[i]!) {
        e[i] = next;
        out[i] = next;
        changed = true;
      }
    }
    const totalRequested = ledger[0]! + requested;
    const totalRefused = ledger[1]! + refused;
    if (erosion && (!Number.isFinite(totalRequested) || !Number.isFinite(totalRefused)))
      throw new MargoError(
        'unsupported',
        'The bed sediment volume exceeds numeric range. Use physical areas and depths.',
      );
    ledger[0] = totalRequested;
    ledger[1] = totalRefused;
    if (changed) ledger[2]! += 1;
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }
}

/**
 * What a bed writer (erosion, a slide, a crater) holds: a region of per-vertex elevation changes, m, that it fills during
 * its step and exports as its contribution to `bedChange`. The registry adds each export into the contributor's running total,
 * so a writer that exports every step clears the changes after it, or calls {@link BedChange.take}.
 */
export class BedChange {
  private readonly memory: WebAssembly.Memory;
  private readonly region: Region;
  /** The vertex areas of the bed, m^2 (see {@link bedVertexAreas}), for a writer that moves a volume. */
  readonly area: Float64Array;

  /**
   * @param host Where the writer allocates (its `init`'s host).
   * @param shape The bed's grid; the writer must contribute the same grid the bed owner was made from.
   * @param name The region's name in the writer (default `'bedChange'`).
   */
  constructor(host: SolverHost, shape: BedShape, name = 'bedChange') {
    const count = bedVertexCount(shape);
    this.memory = host.memory;
    this.region = host.allocate(name, count * 8, 'f64', BED_LAYOUT);
    this.area = bedVertexAreas(shape);
  }

  /** The changes, m, one per vertex, as a view over the world's memory: take it afresh after any allocation. */
  get deltas(): Float64Array {
    return regionWords(this.memory, this.region) as Float64Array;
  }

  /** The region, to list among the writer's state regions. */
  get state(): Region {
    return this.region;
  }

  /** The port to return from the writer's `exportPorts`, valid at `tick`. */
  port(tick: number, cell: Cell = ORIGIN): Port {
    return { field: BED_CHANGE_FIELD.name, region: this.region, tick, cell };
  }

  /** Clears the changes: call after the port has been returned for the tick. */
  clear(): void {
    this.deltas.fill(0);
  }
}
