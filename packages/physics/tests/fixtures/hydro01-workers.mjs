import { TerrainBed } from '@margoengine/physics/earth';
import {
  FORCING_WORDS,
  ShallowWaterSolver,
  SURFACE_WATER_FIELD,
  SURFACE_WATER_FORCING_FIELD,
  SURFACE_WATER_POTENTIAL_FIELD,
} from '@margoengine/physics/hydro';
import { PhysicsWorld, regionWords, worldMemory } from '@margoengine/physics/world';

const start = [-190_771_004, 62_018_302, -84_713_021];
const shift = [46_713, -79_101, 29_138];
export const hydroCell = start.map((value, axis) => value - shift[axis]);
export const hydroCases = {
  basin: { columns: 19, rows: 11, dx: 0.12, dz: 0.093, dry: true },
  open: { columns: 17, rows: 13, dx: 0.16, dz: 0.125, dry: false },
};

class CoastalForcing {
  constructor({ columns, rows }) {
    this.columns = columns;
    this.rows = rows;
  }

  describe() {
    return {
      id: 'hydro-measured-input',
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: SURFACE_WATER_POTENTIAL_FIELD, access: 'accumulate' },
        { field: SURFACE_WATER_FORCING_FIELD, access: 'accumulate' },
      ],
    };
  }

  init(host) {
    this.host = host;
    const cells = this.columns * this.rows;
    this.pressure = host.allocate(SURFACE_WATER_POTENTIAL_FIELD.name, 8 * cells, 'f64', 1);
    this.stress = host.allocate(SURFACE_WATER_FORCING_FIELD.name, 8 * FORCING_WORDS * cells, 'f64', 1);
    this.step({ tick: 0 });
  }

  step({ tick }) {
    const potential = regionWords(this.host.memory, this.pressure);
    const forcing = regionWords(this.host.memory, this.stress);
    for (let i = 0; i < potential.length; i++) {
      const x = i % this.columns;
      const z = Math.floor(i / this.columns);
      potential[i] = 0.016 * Math.sin(0.29 * x - 0.53 * z - 0.093 * tick);
      forcing.set(
        [0.019 * Math.cos(0.31 * x - 0.19 * z), -0.016 * Math.sin(0.34 * z + 0.12 * tick), 0.024, -0.013, 0.06],
        FORCING_WORDS * i,
      );
    }
  }

  exportPorts(tick) {
    const { cell } = this.host;
    return [
      { field: SURFACE_WATER_POTENTIAL_FIELD.name, region: this.pressure, tick, cell },
      { field: SURFACE_WATER_FORCING_FIELD.name, region: this.stress, tick, cell },
    ];
  }

  importPorts() {}
  stateRegions() {
    return [this.pressure, this.stress];
  }
  extraState() {
    return [];
  }
}

export function expectedHydroWork(cells, substeps, threads) {
  const pairs = Math.floor(cells / 2);
  const workers = Array.from({ length: threads }, (_, part) => {
    const lo = Math.floor((part * pairs) / threads);
    const hi = Math.floor(((part + 1) * pairs) / threads);
    const paired = 2 * (hi - lo) * substeps;
    const rows = paired + (part + 1 === threads ? (cells % 2) * substeps : 0);
    return { predictorRows: rows, correctorRows: rows, pairedPredictorRows: paired, pairedCorrectorRows: paired };
  });
  return {
    threads,
    substeps,
    predictorRows: cells * substeps,
    correctorRows: cells * substeps,
    pairedPredictorRows: 2 * pairs * substeps,
    pairedCorrectorRows: 2 * pairs * substeps,
    workers,
  };
}

export async function followHydro(kind, threads = 1, shared = threads > 1, Water = ShallowWaterSolver) {
  const { columns, rows, dx, dz, dry } = hydroCases[kind];
  const width = columns * dx;
  const depth = rows * dz;
  const elevations = new Float64Array((columns + 1) * (rows + 1));
  for (let x = 0; x <= columns; x++) {
    for (let z = 0; z <= rows; z++) elevations[x * (rows + 1) + z] = 0.019 * x + 0.065 * Math.sin(0.37 * z);
  }

  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory: worldMemory(shared), cellSize: 1024 });
  const water = threads ? await Water.load({ threads }) : new Water();
  const terrain = new TerrainBed();
  try {
    world.add(terrain, { columns, rows, width, depth, centre: [width / 2, depth / 2], elevations }, start);
    world.add(new CoastalForcing(hydroCases[kind]), {}, start);
    world.add(
      water,
      {
        bed: terrain.bed,
        depth: (x, z) => (dry && x > 0.42 * width ? 0 : 0.51 + 0.023 * Math.cos(x - 0.21 * z)),
        velocity: (x, z) => [0.22 + 0.05 * Math.sin(z), -0.13 + 0.027 * Math.cos(x)],
        roughness: (x) => 0.023 + 0.006 * x,
        courant: 0.24,
        coriolis: { latitude: 0.62, north: 0.37 },
        sides: dry ? {} : { maxX: 'open', minZ: { level: 0.77 } },
        inflows: [{ position: [0.5 * dx, 0.5 * dz], discharge: (t) => 0.0021 * (1 + 0.1 * Math.sin(t)) }],
        fieldCellSize: 1024,
        rain: {
          get cell() {
            return terrain.bed.cell;
          },
          sample: () => ({ rain: { rate: 22 } }),
        },
      },
      start,
    );
    world.couple(['hydro-measured-input', 'water'], 'staggered');
    const initialVolume = water.volume();
    const wetCount = () =>
      regionWords(world.memory, water.stateRegions()[0]).reduce(
        (count, value, i) => count + Number(i % 3 === 0 && value > 1e-6),
        0,
      );
    const initialWet = wetCount();
    world.advance(3);
    const checkpoint = world.takeSnapshot();

    function run() {
      world.shiftOrigin(shift);
      const work = [];
      let prior = water.work.substeps;
      for (let frame = 4; frame <= 12; frame++) {
        world.advance(frame);
        work.push({ substeps: water.work.substeps - prior, native: water.readNativeWork?.() });
        prior = water.work.substeps;
      }
      const port = world.fields.port(SURFACE_WATER_FIELD.name);
      const physical = {
        cell: Array.from(port.cell),
        initialWet,
        wet: wetCount(),
        initialVolume,
        volume: water.volume(),
        budget: water.budget,
        accepted: water.stateRegions().map((region) => regionWords(world.memory, region).slice()),
        published: regionWords(world.memory, port.region).slice(),
      };
      return { physical, snapshot: world.takeSnapshot(), work };
    }

    const accepted = run();
    world.restoreSnapshot(checkpoint.bytes);
    return { accepted, replay: run() };
  } finally {
    if (water[Symbol.dispose]) water[Symbol.dispose]();
    else water.close?.();
  }
}
