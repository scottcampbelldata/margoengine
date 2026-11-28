// The breach's mud (HYDRO-05) into the granular flow (EARTH-02), and its water into the shallow water (HYDRO-01): the
// mud on the slope is exactly the share of the outflow and the eroded embankment the breach sent it, the flood the rest
// of the water, and the coupled run scrubs back and replays bit for bit at any frame rate (PA-60's forward-only source).
import assert from 'node:assert/strict';
import test from 'node:test';
import { DamBreach } from '../../dist/breach.js';
import { TerrainBed } from '../../dist/earth.js';
import { GranularFlowSolver } from '../../dist/granular-flow.js';
import { ShallowWaterSolver } from '../../dist/hydro.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const COLUMNS = 30,
  ROWS = 6,
  WIDTH = 300,
  DEPTH = 60,
  SLOPE = 0.12,
  SHARE = 0.4,
  DENSITY = 1700;

async function make(rate = { num: 60, den: 1 }) {
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] }),
    terrain = new TerrainBed(),
    elevations = new Float64Array((COLUMNS + 1) * (ROWS + 1));
  // A valley falling along +x from the dam.
  for (let j = 0; j <= ROWS; j++)
    for (let i = 0; i <= COLUMNS; i++) elevations[i + j * (COLUMNS + 1)] = 40 - SLOPE * (i * (WIDTH / COLUMNS));
  const shape = { columns: COLUMNS, rows: ROWS, width: WIDTH, depth: DEPTH, centre: [0, 0] };
  world.add(terrain, { ...shape, elevations });
  const outlet = [-WIDTH / 2 + 15, 0],
    breach = new DamBreach('dam');
  world.add(breach, {
    dam: { crest: 52, base: 40, crestLength: 60, crestWidth: 4 },
    reservoir: { level: 51, storage: { volume: 3e5, exponent: 2 } },
    failure: { mode: 'instant', start: 0, bottom: 48, width: 4 },
    growth: { model: 'erosion', erodibility: 4e-5, criticalShear: 1, sideSlope: 0.7 },
    mud: { share: SHARE },
  });
  const cells = new Float64Array(COLUMNS * ROWS);
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLUMNS; i++) cells[i + j * COLUMNS] = 40 - SLOPE * ((i + 0.5) * (WIDTH / COLUMNS));
  const mud = await GranularFlowSolver.load({
    id: 'mud',
    inflows: [{ field: breach.mudField, position: outlet, velocity: [2, 0] }],
  });
  world.add(mud, { grid: shape, bed: cells, density: DENSITY, friction: 0.12, poreSupport: 0.6, turbulence: 400 });
  const water = new ShallowWaterSolver('water', breach.runoff(outlet));
  world.add(water, { bed: terrain.bed, sides: { maxX: 'open' } });
  return { world, breach, mud, water };
}

test('the mud holds the share of the outflow and the eroded embankment the breach sent it, the flood the rest', async () => {
  const { world, breach, mud, water } = await make();
  world.advance(300);
  const s = breach.read(),
    { volume } = mud.inflowBudget;
  assert.ok(s.outflowVolume > 100 && s.eroded > 0, `outflow ${s.outflowVolume} m^3, eroded ${s.eroded} m^3`);
  // What the granular flow took in is what it holds (none has left its grid), as mass.
  assert.ok(
    Math.abs(mud.mass - volume * DENSITY) <= 1e-9 * volume * DENSITY,
    `mud ${mud.mass} kg against ${volume * DENSITY}`,
  );
  // And what the breach sent: its share of the outflow and the solids, to within the last step's lag.
  const sent = SHARE * s.outflowVolume + s.eroded,
    lag = (SHARE * s.discharge + s.solidsDischarge) * (1 / 60);
  assert.ok(Math.abs(volume - sent) <= lag + 1e-9 * sent, `mud in ${volume} against sent ${sent}`);
  const poured = water.budget.inflow;
  assert.ok(
    Math.abs(poured - (1 - SHARE) * s.outflowVolume) <= (1 - SHARE) * s.discharge * (1 / 60) + 1e-9 * poured,
    `water ${poured} against ${(1 - SHARE) * s.outflowVolume}`,
  );
});

test('the mud flow scrubs back and replays bit for bit at any frame rate', async () => {
  const made = new Map();
  for (const fps of [24, 30, 60]) made.set(fps, await make({ num: fps, den: 1 }));
  frameRateIndependent((rate) => made.get(rate.num).world, { seconds: 2 });
  const a = await make({ num: 24, den: 1 }),
    b = await make({ num: 24, den: 1 });
  let first = true;
  seekEqualsContinuous(() => {
    const w = first ? a.world : b.world;
    first = false;
    return w;
  });
});
