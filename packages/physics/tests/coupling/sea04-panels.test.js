// SEA-04 piece 1c (KB-SEA04-STEM1): HullSolver's wake `panels` tier hands the steady Rankine panel solve (a hull no
// water goes through) to WakeSolver as a moving surface pressure. The towed Wigley of Kajitani et al. (1983) through
// the real HullSolver, WakeSolver and rigid world: the grid carries the impermeable solve's pattern with the panels tier
// and not with the volume source, the same bits after a restore, and the refusals. The panel rows write pressure only,
// so they add no water.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { WakeSolver } from '../../dist/sea.js';
import { HullSolver, volumeBelow } from '../../dist/seakeeping.js';
import { shipPressure, steadyShipWaves } from '../../dist/ship-waves.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';
import { model, stations } from '../fixtures/kajitani-wigley-1983.js';

const g = 9.8,
  rho = 1000,
  L = model.length,
  B = model.beam,
  T = model.draft;

// The Wigley parabolic hull, 48 stations by 24 levels, with a dry vertical closure (as scripts/sea04-stem.mjs).
function meshWigley() {
  const levels = 24,
    count = 48;
  const side = Array.from({ length: levels }, (_, j) => {
    const y = (-T * (levels - j - 1)) / levels;
    return [y, 1 - (y / T) ** 2];
  });
  const section = [[-T, 0], ...side, [0.1, 1], [0.1, -1], ...side.map(([y, z]) => [y, -z]).reverse()];
  const stride = section.length,
    vertices = new Float64Array(3 * (count + 1) * stride),
    indices = [];
  for (let i = 0; i <= count; i++) {
    const x = L * (i / count - 0.5),
      width = (B / 2) * (1 - ((2 * x) / L) ** 2);
    for (let j = 0; j < stride; j++) {
      const [y, f] = section[j],
        a = i * stride + j;
      vertices.set([x, y, width * f], 3 * a);
      if (i === count) continue;
      const b = a + stride,
        d = i * stride + ((j + 1) % stride);
      indices.push(a, b, d + stride, a, d + stride, d);
    }
  }
  return { vertices, indices: Uint32Array.from(indices) };
}

function tow(Fn, wakeOptions, cellSize = 0.025) {
  const mesh = meshWigley(),
    U = Fn * Math.sqrt(g * L),
    dt = 1 / 60;
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -g, 0], memory: worldMemory(false) });
  const physics = new Physics(null, { arena: world.arena, gravity: [0, -g, 0], fixedTimestep: dt, substeps: 1 });
  const body = physics.addBody(null, {
    position: [-4, 0, 0],
    linearVelocity: [U, 0, 0],
    enabledTranslations: [true, false, false],
    enabledRotations: [false, false, false],
    colliders: { shape: 'box', halfExtents: [L / 2, T, B / 2], mass: rho * volumeBelow(mesh, [0, 1, 0], 0) },
  });
  // The volume source's radius as scripts/sea04-stem.mjs; the panel lattice on the wake's own cells.
  const minimumRadius = wakeOptions.panels ? cellSize : cellSize / Math.sqrt(2);
  const hull = new HullSolver('hull', { minimumRadius, advance: true, ...wakeOptions });
  const wake = new WakeSolver('wake', hull.wakeSourceField);
  world
    .add(new RigidSolver(), { physics })
    .add(hull, {
      hulls: [{ row: body.row, mesh }],
      sea: { density: rho, elevation: () => 0 },
      addedMass: false,
      drag: false,
      diffraction: false,
      drift: false,
      greenWater: false,
      radiation: false,
      rollDamping: false,
      slamming: false,
    })
    .add(wake, {
      cells: [12 / cellSize, 4 / cellSize],
      cellSize,
      depth: 2.35,
      sponge: Math.round(0.5 / cellSize),
      density: rho,
    })
    .couple(['hull', 'wake', 'rigid'], 'staggered');
  return { world, wake, body, physics, U, ticks: Math.round((2.5 * L) / (U * dt)) };
}

// The waterline height at a station (2x/L, the stem at -1), port and starboard averaged, over U^2 / g.
const station = (wake, origin, U, s) => {
  const x = origin - (s * L) / 2,
    b = (B / 2) * (1 - s * s);
  return ((wake.sample(x, b).height + wake.sample(x, -b).height) / 2) * (g / (U * U));
};

test('the towed Wigley wake carries the impermeable hull pattern with the panels tier, not with the volume source', async (t) => {
  await Physics.load();
  const Fn = 0.267;
  const runs = [{}, { panels: shipPressure }].map((options) => {
    const run = tow(Fn, options);
    run.world.advance(run.ticks);
    return run;
  });
  // The hull writes its sources at the pose it starts the step from: the wake lags the body by one step.
  const origin = runs[1].body.position[0] - runs[1].U / 60;
  const { U } = runs[1],
    unit = (U * U) / g;
  const hull = { length: L, draft: T, halfBreadth: (x, d) => (B / 2) * (1 - ((2 * x) / L) ** 2) * (1 - (d / T) ** 2) };
  const steady = steadyShipWaves(hull, { speed: U, gravity: g });
  const scored = runs.map(({ wake }) => {
    // Along the bow waterline (2x/L from -0.95 to -0.6), against the panel solve that lets no water through the hull.
    const bow = stations.slice(1, 9).map((s) => station(wake, origin, U, s) - steady.waterline((-s * L) / 2) / unit);
    // Out over the waves, a quarter to a third of a length off the centreplane, from ahead of the stem to past the stern.
    let miss = 0,
      size = 0;
    for (const z of [0.2, 0.4, 0.6, 0.8])
      for (let x = 1.2; x >= -1.6; x -= 0.1) {
        const e = steady.elevation(x, z);
        miss += (wake.sample(origin + x, z).height - e) ** 2;
        size += e * e;
      }
    return { bow: Math.sqrt(bow.reduce((a, d) => a + d * d, 0) / bow.length), field: Math.sqrt(miss / size) };
  });
  const [volume, panels] = scored;
  t.diagnostic(`volume ${JSON.stringify(volume)} panels ${JSON.stringify(panels)}`);
  // The volume source's bow is 0.09 U^2 / g RMS off the impermeable solve and its waves 1.9 times their RMS off; the
  // panels tier is 0.009 and 0.26 (bounds 0.03, the size of the bumps the taper drops from the solve's 93 mm spacing,
  // and 0.35).
  assert.ok(volume.bow > 0.06 && volume.field > 0.45, `volume ${JSON.stringify(volume)}`);
  assert.ok(panels.bow < 0.03 && panels.field < 0.35, `panels ${JSON.stringify(panels)}`);
  for (const run of runs) run.physics[Symbol.dispose]?.();
});

test('the panels tier replays the same bits after a restore', async () => {
  await Physics.load();
  const run = tow(0.316, { panels: shipPressure }, 0.05);
  run.world.advance(30);
  const saved = run.world.takeSnapshot();
  run.world.advance(30);
  const first = Float64Array.from(run.wake.heights());
  run.world.restoreSnapshot(saved.bytes);
  run.world.advance(30);
  const second = run.wake.heights();
  assert.ok(first.every((h, i) => Object.is(h, second[i])));
  assert.ok(first.every(Number.isFinite) && first.some((h) => h !== 0));
  run.physics[Symbol.dispose]?.();
});

test('the panels tier refuses a wrong setup with a coded error naming the fix', () => {
  const coded = (fn, text) => assert.throws(fn, (e) => e.code === 'state' && e.message.includes(text));
  coded(() => new HullSolver('hull', { panels: shipPressure }), 'advance: true');
  coded(() => new HullSolver('hull', { advance: true, panels: 'shipPressure' }), 'Pass shipPressure');
  coded(
    () =>
      new HullSolver('hull', { advance: true, panels: shipPressure, reaction: { cells: [64, 32], cellSize: 0.05 } }),
    'Leave out reaction or panels',
  );
  const wigley = {
    length: L,
    draft: T,
    halfBreadth: (x, d) => (B / 2) * (1 - ((2 * x) / L) ** 2) * (1 - (d / T) ** 2),
  };
  for (const bad of [{ density: 0 }, { cellSize: L }, { band: L }])
    assert.throws(
      () => shipPressure(wigley, { speed: 1, ...bad }),
      (e) => e.code === 'unsupported' && e.message.includes('ship-waves'),
    );
});
