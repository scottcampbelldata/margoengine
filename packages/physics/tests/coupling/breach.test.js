// The dam breach (HYDRO-05) coupled to the shallow water (HYDRO-01): the flood below the dam holds exactly the water the
// breach lets out, the flood rising round the breach drowns it (tailwater, the two-way edge), and the coupled run is
// frame-rate independent and seeks bit for bit.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DamBreach } from '../../dist/breach.js';
import { TerrainBed } from '../../dist/earth.js';
import { ShallowWaterSolver } from '../../dist/hydro.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const COLUMNS = 24,
  ROWS = 8,
  WIDTH = 240,
  DEPTH = 80;
/** A flat valley floor below the dam, walled all round, with the breach opening at its upstream end. */
function make({ rate = { num: 60, den: 1 }, tailwater = true, timeScale = 20 } = {}) {
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] }),
    terrain = new TerrainBed();
  world.add(terrain, {
    columns: COLUMNS,
    rows: ROWS,
    width: WIDTH,
    depth: DEPTH,
    centre: [0, 0],
    elevations: new Float64Array((COLUMNS + 1) * (ROWS + 1)),
  });
  const outlet = [-WIDTH / 2 + 5, 0],
    breach = new DamBreach('dam', { tailwater });
  world.add(breach, {
    dam: { crest: 12, base: 0, crestLength: 80 },
    reservoir: { level: 11, storage: { volume: 4e5, exponent: 2 } },
    failure: { mode: 'instant', start: 0, bottom: 11, width: 0 },
    growth: { model: 'froehlich', time: 60 },
    timeScale,
    ...(tailwater ? { tailwater: { bed: terrain.bed, position: outlet } } : {}),
  });
  const water = new ShallowWaterSolver('water', breach.runoff(outlet));
  world.add(water, { bed: terrain.bed, timeScale });
  return { world, breach, water };
}

test('the flood holds exactly the water the breach lets out', () => {
  const { world, breach, water } = make({ tailwater: false });
  world.advance(180);
  const s = breach.read();
  assert.ok(s.outflowVolume > 1e4, `the breach let out ${s.outflowVolume} m^3`);
  const held = water.volume(),
    poured = water.budget.inflow;
  // The water takes in the outflow the breach published each tick: the same volume, to the last tick's lag.
  assert.ok(Math.abs(held - poured) <= 1e-9 * poured, `flood ${held} against inflow ${poured}`);
  assert.ok(
    Math.abs(poured - s.outflowVolume) <= s.discharge * (1 / 60) * 20 + 1e-6 * poured,
    `inflow ${poured} against outflow ${s.outflowVolume}`,
  );
});

test('a flood rising round the breach drowns it', () => {
  const free = make({ tailwater: false }),
    drowned = make({ tailwater: true });
  free.world.advance(600);
  drowned.world.advance(600);
  const a = free.breach.read(),
    b = drowned.breach.read();
  assert.ok(Number.isFinite(b.tailwater) && b.tailwater > 0, `the tailwater stands at ${b.tailwater} m`);
  // The walled valley fills; the drowned breach lets out less than the free one by the time the flood is deep.
  assert.ok(b.outflowVolume < a.outflowVolume, `drowned ${b.outflowVolume} against free ${a.outflowVolume}`);
});

test('the coupled breach and flood are frame-rate independent and seek bit for bit', () => {
  frameRateIndependent((rate) => make({ rate }).world, { seconds: 2 });
  seekEqualsContinuous(() => make({ rate: { num: 24, den: 1 } }).world);
});

test('the outflow enters the flood across the breach with the momentum it carries', () => {
  // A wide flat valley with no friction, the breach far from the walls: in the first ticks nothing but the outflow pushes
  // the water, so its momentum grows by Q u dt exactly, and the water lands along the breach's width.
  const columns = 60,
    rows = 40,
    width = 300,
    depth = 200,
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }),
    terrain = new TerrainBed();
  world.add(terrain, {
    columns,
    rows,
    width,
    depth,
    centre: [0, 0],
    elevations: new Float64Array((columns + 1) * (rows + 1)),
  });
  const breach = new DamBreach('dam');
  world.add(breach, {
    dam: { crest: 12, base: 0, crestLength: 80 },
    reservoir: { level: 11, storage: { volume: 4e6, exponent: 2 } },
    failure: { mode: 'instant', start: 0, bottom: 2, width: 30 },
    growth: { model: 'prescribed', width: 40, sideSlope: 1, time: 0 },
  });
  const water = new ShallowWaterSolver('water', breach.runoff([0, 0], { direction: [1, 0] }));
  world.add(water, { bed: terrain.bed, roughness: 0 });
  world.advance(1);
  const momentum = () => {
    let px = 0,
      pz = 0,
      wet = new Set();
    const out = { depth: 0, surface: 0, velocity: [0, 0] };
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < columns; i++) {
        const x = -width / 2 + (i + 0.5) * (width / columns),
          z = -depth / 2 + (j + 0.5) * (depth / rows),
          s = water.sample(x, z, out);
        px += s.depth * s.velocity[0] * (width / columns) * (depth / rows);
        pz += s.depth * s.velocity[1] * (width / columns) * (depth / rows);
        if (s.depth > 0) wet.add(j);
      }
    return { px, pz, rows: wet.size };
  };
  const before = momentum();
  world.advance(2);
  const s = breach.read();
  const after = momentum(),
    pushed = (after.px - before.px) * 1;
  // The outflow's momentum over the tick: its discharge times its jet speed (the breach's published word 1).
  const given = s.discharge * s.jetSpeed * (1 / 60);
  assert.ok(Math.abs(pushed - given) <= 0.02 * given, `the flood took ${pushed} N s against Q u dt = ${given}`);
  assert.ok(Math.abs(after.pz - before.pz) < 1e-6 * Math.abs(pushed) + 1e-9, 'none across the flow');
  // Spread over the breach's top width, 40 + 2 * 10 = 60 m: about 12 rows of 5 m cells, not one.
  assert.ok(after.rows >= 10, `${after.rows} rows wet across the breach`);
  assert.ok(s.discharge > 0);
});
