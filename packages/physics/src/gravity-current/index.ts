// Dusty gravity currents over terrain (EARTH-03): a blast's base surge, a pyroclastic density current, a powder avalanche's
// dust cloud, a dust front. One depth-averaged current on the terrain bed's cells (./scheme.ts: well-balanced HLL over the
// bed, wet and dry fronts), its grains settling, air entrained, heat mixed, the bed's drag and lift-off where it turns
// lighter than the air (./model.ts, after de' Michieli Vitturi, Esposti Ongaro and Engwell's IMEX_SfloW2D v2), its deposit
// laid on the bed through `bedChange`. Every value it steps on is world state, so a snapshot replays it exactly.
import { BED_CHANGE_FIELD, BED_FIELD, BED_LAYOUT, BedChange, type BedShape, bedVertexCount } from '../earth/bed.js';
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
import { MargoError } from '@margoengine/math/errors';
import { hypot } from '@margoengine/math/pinned';
import {
  ambientOf,
  type CurrentAmbient,
  frontResistance,
  frontRichardson,
  type GrainClass,
  settlingSpeed,
  type SourceResult,
  sourceStep,
} from './model.js';
import { advanceCurrent, CurrentScratch, DRY, stableStep } from './scheme.js';

export {
  ambientOf,
  entrainmentCoefficient,
  frontFroude,
  frontResistance,
  frontRichardson,
  HINDERED,
  mixture,
  settlingSpeed,
} from './model.js';
export type { CurrentAmbient, GrainClass } from './model.js';

/** A coded refusal of the gravity-current entry. */
function currentError(message: string, code: 'unsupported' | 'state' = 'unsupported'): MargoError {
  return new MargoError(code, `${message} See https://margoengine.com/errors#gravity-currents`);
}

/** A column of dusty gas let go at `time` s: a cylinder at `position` [x, z] m, `radius` and `height` m. */
export interface CurrentRelease {
  readonly position: readonly [number, number];
  readonly radius: number;
  readonly height: number;
  /** Each grain class's volume fraction, 0 to the packed 0.62 in all. */
  readonly fractions: readonly number[];
  /** The gas's temperature, K (default the ambient's). */
  readonly temperature?: number;
  /** When it is let go, s (default 0). */
  readonly time?: number;
}

/** What a {@link GravityCurrentSolver} is made from. */
export interface GravityCurrentParams {
  /** The terrain bed's grid (the TerrainBed's shape): the current runs on its cells. */
  readonly bed: BedShape;
  /** The grain classes, 1 to 8. */
  readonly grains: readonly GrainClass[];
  /** The air (or water) around it (defaults in `ambientOf`). */
  readonly ambient?: CurrentAmbient;
  /** The ambient's depth over the bed, m (default Infinity, open air): a current filling more of it runs slower (Fr(h / H)). */
  readonly ambientDepth?: number;
  /** The bed's drag coefficient f (default 0.004; IMEX_SfloW2D v2 gives 0.001 to 0.02). */
  readonly friction?: number;
  /** The deposit's packed solids fraction (default 0.6): its thickness is the settled volume over it. */
  readonly packing?: number;
  /** Columns let go (default none). */
  readonly releases?: readonly CurrentRelease[];
  /** Let the current leave across the grid's edges (default true); false holds it in by walls. */
  readonly open?: boolean;
  /** Its rate level (default 0). */
  readonly rate?: RateLevel;
}

/** Words of the ledger: released volume, entrained, lofted, left the grid (m^3), lofted heat (J); then per class released, settled, lofted, left (m^3). */
const LEDGER_HEAD = 5;

/** Runs dusty gravity currents on the terrain bed. Reads `bed` (when a TerrainBed is in the world), adds to `bedChange`, and publishes `${id}:current`. */
export class GravityCurrentSolver implements Solver<GravityCurrentParams> {
  readonly currentField: FieldDescriptor;
  private host!: SolverHost;
  private shape!: BedShape;
  private grains: readonly GrainClass[] = [];
  private speeds: number[] = [];
  private ambient!: Required<CurrentAmbient>;
  private friction = 0.004;
  private ambientDepth = Number.POSITIVE_INFINITY;
  private floors!: Float64Array;
  private packing = 0.6;
  private open = true;
  private level: RateLevel = 0;
  private g = 9.80665;
  private releases: readonly CurrentRelease[] = [];
  private cells = 0;
  private state!: Region;
  private ledger!: Region;
  private released!: Region;
  private change!: BedChange;
  private scratch!: CurrentScratch;
  private gp!: Float64Array;
  private bedCells!: Float64Array;
  private out!: SourceResult;
  private cell: Cell = [0, 0, 0];
  private work = { steps: 0, faces: 0 };

  /** @param id The solver's id (default `'current'`). */
  constructor(readonly id = 'current') {
    this.currentField = {
      name: `${id}:current`,
      kind: 'uniformGrid',
      quantity: 'gravity current depth, discharge, grain fractions and temperature per cell',
      unit: 'm, m^2/s, 1, K',
      centring: 'cell',
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.level,
      stableRate: () => this.level,
      fields: [
        { field: BED_FIELD, access: 'read' },
        { field: BED_CHANGE_FIELD, access: 'accumulate' },
        { field: this.currentField, access: 'write' },
      ],
    };
  }

  init(host: SolverHost, params: GravityCurrentParams): void {
    if (!params?.bed)
      throw currentError("A GravityCurrentSolver needs the bed's grid: world.add(solver, {bed, grains}).");
    const { columns, rows, width, depth } = params.bed;
    this.shape = { columns, rows, width, depth, centre: params.bed.centre ?? [0, 0] };
    const grains = params.grains ?? [];
    if (!(grains.length >= 1 && grains.length <= 8))
      throw currentError(`A gravity current carries 1 to 8 grain classes (got ${grains.length}); pass them.`);
    for (const k of grains)
      if (!(k.diameter >= 0 && k.density > 0 && Number.isFinite(k.diameter * k.density)))
        throw currentError(
          `A grain class is {diameter, density}, m and kg/m^3, 0 or more and above 0 (got ${k.diameter}, ${k.density}).`,
        );
    const friction = params.friction ?? 0.004,
      packing = params.packing ?? 0.6;
    if (!(friction >= 0 && friction <= 1)) throw currentError(`The bed's drag f is 0 to 1 (got ${friction}).`);
    if (!(packing > 0 && packing <= 1))
      throw currentError(`The deposit's packing is above 0 and at most 1 (got ${packing}).`);
    const [gx, gy, gz] = host.gravity;
    this.g = hypot(gx, gy, gz);
    if (!(this.g > 0))
      throw currentError('A gravity current needs gravity: it is its weight that drives it. Give the world gravity.');
    this.host = host;
    this.cell = host.cell;
    this.grains = grains;
    this.ambient = ambientOf(params.ambient);
    this.speeds = grains.map((k) => settlingSpeed(k, this.ambient, this.g));
    this.friction = friction;
    this.ambientDepth = params.ambientDepth ?? Number.POSITIVE_INFINITY;
    if (!(this.ambientDepth > 0))
      throw currentError(`The ambient's depth is above 0 m, or Infinity for open air (got ${this.ambientDepth}).`);
    this.packing = packing;
    this.open = params.open ?? true;
    this.level = params.rate ?? 0;
    this.releases = params.releases ?? [];
    for (const r of this.releases) {
      const solids = r.fractions.reduce((a, b) => a + b, 0);
      if (r.fractions.length !== grains.length || !(solids >= 0 && solids <= 0.62) || !(r.radius > 0 && r.height > 0))
        throw currentError(
          `A release is {position, radius, height, fractions} with one fraction per grain class, 0.62 in all at most, and a radius and height above 0 (got ${r.fractions.length} fractions, ${solids} in all, ${r.radius}, ${r.height}).`,
        );
    }
    this.cells = columns * rows;
    const K = grains.length,
      fields = 3 + K + 1;
    this.state = host.allocate('state', this.cells * fields * 8, 'f64', BED_LAYOUT);
    this.ledger = host.allocate('ledger', (LEDGER_HEAD + 4 * K) * 8, 'f64', BED_LAYOUT);
    this.released = host.allocate('released', Math.max(1, this.releases.length), 'u8', BED_LAYOUT);
    this.change = new BedChange(host, this.shape);
    this.scratch = new CurrentScratch(this.cells, K + 1);
    this.floors = new Float64Array(this.cells);
    this.gp = new Float64Array(this.cells);
    this.bedCells = new Float64Array(this.cells);
    this.out = {
      settled: Array.from({ length: K }, () => new Float64Array(this.cells)),
      lofted: { volume: 0, grains: new Float64Array(K), heat: 0 },
      entrained: 0,
    };
  }

  /** The current's arrays as views of the world's memory (taken afresh: memory may grow). */
  private arrays() {
    const words = regionWords(this.host.memory, this.state) as Float64Array,
      n = this.cells,
      K = this.grains.length,
      at = (j: number) => words.subarray(j * n, (j + 1) * n);
    return { h: at(0), hu: at(1), hv: at(2), hs: Array.from({ length: K + 1 }, (_, k) => at(3 + k)) };
  }

  private f64(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  step(context: StepContext, dt: number): void {
    this.cell = context.cell;
    this.change.clear();
    const { columns, rows, width, depth, centre } = this.shape,
      dx = width / columns,
      dz = depth / rows,
      area = dx * dz,
      grid = { columns, rows, dx, dz },
      K = this.grains.length,
      ledger = this.f64(this.ledger);
    // The bed under each cell: the mean of its four corners (flat without a TerrainBed).
    const port = context.inputs.get(BED_FIELD.name),
      vertices = port ? (regionWords(this.host.memory, port.region) as Float32Array) : null;
    for (let c = 0; c < columns; c++)
      for (let r = 0; r < rows; r++) {
        const v = (cc: number, rr: number) => (vertices ? vertices[rr + (rows + 1) * cc]! : 0);
        this.bedCells[c + columns * r] = 0.25 * (v(c, r) + v(c + 1, r) + v(c, r + 1) + v(c + 1, r + 1));
      }
    const time = (context.tick + 1) * dt,
      flags = regionWords(this.host.memory, this.released) as Uint8Array,
      s = this.arrays();
    // Columns let go this step: cells whose centres lie within each column's radius fill to its height.
    this.releases.forEach((rel, i) => {
      if (flags[i] || (rel.time ?? 0) > time) return;
      flags[i] = 1;
      const [px, pz] = rel.position,
        T = rel.temperature ?? this.ambient.temperature;
      for (let c = 0; c < columns; c++)
        for (let r = 0; r < rows; r++) {
          const x = centre[0] - width / 2 + (c + 0.5) * dx,
            z = centre[1] - depth / 2 + (r + 0.5) * dz;
          if (hypot(x - px, z - pz) > rel.radius) continue;
          const j = c + columns * r;
          s.h[j]! += rel.height;
          for (let k = 0; k < K; k++) {
            s.hs[k]![j]! += rel.fractions[k]! * rel.height;
            ledger[LEDGER_HEAD + 4 * k]! += rel.fractions[k]! * rel.height * area;
          }
          s.hs[K]![j]! += T * rel.height;
          ledger[0]! += rel.height * area;
        }
    });
    // The step in stable substeps: fluxes, then the sources split after them.
    let left = dt;
    this.sources(s, 0, area, ledger);
    while (left > 1e-12) {
      const sub = Math.min(left, stableStep(grid, s, this.gp, 0.4));
      const gone = advanceCurrent(grid, s, this.gp, this.bedCells, sub, this.open, this.scratch);
      ledger[3]! += gone[0]!;
      for (let k = 0; k < K; k++) ledger[LEDGER_HEAD + 4 * k + 3]! += gone[1 + k]!;
      frontRichardson(s, grid, this.ambientDepth, this.floors);
      this.sources(s, sub, area, ledger);
      frontResistance(s, grid, this.ambientDepth, sub);
      left -= sub;
      this.work.steps++;
    }
    this.work.faces = this.scratch.faces;
  }

  /** The sources over `dt`: settled grains to the bed as deposit, lofted and entrained volumes to the ledger. */
  private sources(s: ReturnType<GravityCurrentSolver['arrays']>, dt: number, area: number, ledger: Float64Array): void {
    sourceStep(
      s,
      this.grains,
      this.speeds,
      this.ambient,
      this.g,
      this.friction,
      dt,
      area,
      this.gp,
      this.out,
      this.floors,
    );
    if (dt === 0) return;
    const K = this.grains.length,
      { columns, rows } = this.shape,
      deltas = this.change.deltas,
      vertexArea = this.change.area;
    ledger[1]! += this.out.entrained;
    ledger[2]! += this.out.lofted.volume;
    ledger[4]! += this.out.lofted.heat;
    for (let k = 0; k < K; k++) {
      ledger[LEDGER_HEAD + 4 * k + 2]! += this.out.lofted.grains[k]!;
      const settled = this.out.settled[k]!;
      for (let c = 0; c < columns; c++)
        for (let r = 0; r < rows; r++) {
          const volume = settled[c + columns * r]! * area;
          if (volume === 0) continue;
          ledger[LEDGER_HEAD + 4 * k + 1]! += volume;
          // The cell's deposit, bulked by the packing, shared among its four corners by volume.
          for (const [cc, rr] of [
            [c, r],
            [c + 1, r],
            [c, r + 1],
            [c + 1, r + 1],
          ] as const) {
            const v = rr + (rows + 1) * cc;
            deltas[v]! += volume / this.packing / 4 / vertexArea[v]!;
          }
        }
    }
  }

  exportPorts(tick: number): readonly Port[] {
    return [
      this.change.port(tick, this.cell),
      { field: this.currentField.name, region: this.state, tick, cell: this.cell },
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [this.state, this.ledger, this.released, this.change.state];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** The current at cell (c, r): depth, m, velocity [u, v], m/s, each class's volume fraction and the temperature, K. */
  sample(
    c: number,
    r: number,
  ): { depth: number; velocity: [number, number]; fractions: number[]; temperature: number } {
    const { columns, rows } = this.shape;
    if (!(Number.isInteger(c) && Number.isInteger(r) && c >= 0 && r >= 0 && c < columns && r < rows))
      throw currentError(`No cell (${c}, ${r}): the grid is ${columns} by ${rows}.`, 'state');
    const s = this.arrays(),
      j = c + columns * r,
      d = s.h[j]!,
      K = this.grains.length;
    return {
      depth: d,
      velocity: d > DRY ? [s.hu[j]! / d, s.hv[j]! / d] : [0, 0],
      fractions: Array.from({ length: K }, (_, k) => (d > DRY ? s.hs[k]![j]! / d : 0)),
      temperature: d > DRY ? s.hs[K]![j]! / d : this.ambient.temperature,
    };
  }

  /**
   * The ledger, m^3: released, entrained and lofted volume and what left the grid, the lofted heat over the ambient's, J,
   * and per class released, settled (on the bed), lofted and left. Released + entrained = in the current + settled +
   * lofted + left, to rounding.
   */
  ledgerTotals(): {
    released: number;
    entrained: number;
    lofted: number;
    left: number;
    loftedHeat: number;
    grains: { released: number; settled: number; lofted: number; left: number }[];
  } {
    const l = this.f64(this.ledger);
    return {
      released: l[0]!,
      entrained: l[1]!,
      lofted: l[2]!,
      left: l[3]!,
      loftedHeat: l[4]!,
      grains: this.grains.map((_, k) => ({
        released: l[LEDGER_HEAD + 4 * k]!,
        settled: l[LEDGER_HEAD + 4 * k + 1]!,
        lofted: l[LEDGER_HEAD + 4 * k + 2]!,
        left: l[LEDGER_HEAD + 4 * k + 3]!,
      })),
    };
  }

  /** The volume of the current now, m^3, and each class's. */
  holds(): { volume: number; grains: number[] } {
    const s = this.arrays(),
      { columns, rows, width, depth } = this.shape,
      area = (width / columns) * (depth / rows),
      K = this.grains.length;
    let volume = 0;
    const grains = new Array<number>(K).fill(0);
    for (let j = 0; j < this.cells; j++) {
      volume += s.h[j]! * area;
      for (let k = 0; k < K; k++) grains[k]! += s.hs[k]![j]! * area;
    }
    return { volume, grains };
  }

  /** The last step's deterministic work: substeps and faces evaluated. */
  workCounts(): { steps: number; faces: number } {
    return { ...this.work };
  }
}

/** The vertex count of a bed grid, re-exported for callers sizing a bed. */
export { bedVertexCount };
