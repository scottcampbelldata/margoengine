// The native hydrostatics of many floating bodies (SEA-12, parity bar P12 point 6): with its Rust/Wasm kernel loaded
// (`LoadSolver.load()`), the LoadSolver takes every compact body's displaced volume and its moments in one batch
// (loads-kernel/src/hydrostatics.rs: closed meshes under the level sea, ellipsoids and capsules), the same operations
// in the same order as the TypeScript path. The proof is the bits: a mixed scene of boxes, a hull, a cylinder, spheres
// and capsules, thrown about and spinning, steps to the same forces, the same poses and the same world hash on both
// paths, and the work is counted (rows and triangles), not timed.
//
// The drag is in the same kernel (loads-kernel/src/drag.rs): the water's push on the displaced and added mass, the
// quadratic drag an axis by the Reynolds number and the spin's damping, one row a wet body, on the same threads. The
// same scenes prove it, one of them in a current that changes in time and place.
//
// The windage is there too (loads-kernel/src/wind.rs): each body's silhouette above the water to its relative wind (a
// box's hull, a mesh's union of triangles, an ellipse, a capsule's stadium) and the wind's drag on it, in rounds with
// the air sampled between them. The scenes with a wind that veers with height and place prove it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { floating, LoadSolver } from '../dist/loads.js';
import { PhysicsWorld, regionWords, RigidSolver, worldMemory } from '../dist/world.js';

await Physics.load();
const RHO = 1000,
  G = 9.81,
  RATE = 60;

const water = (wave, current, speed = 1) => ({
  cell: [0, 0, 0],
  density: RHO,
  elevation: (x, z, t) => (wave ? 0.05 * Math.fround(Math.round(8 * (x + z + t)) / 8) : 0),
  water: {
    medium: 'water',
    cell: [0, 0, 0],
    sample: (_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 288 }) => {
      out.velocity[0] = current ? speed * (0.4 + 0.25 * _t + 0.1 * _z) : 0;
      out.velocity[1] = current ? 0.05 * _x : 0;
      out.velocity[2] = current ? -0.3 + 0.1 * _t : 0;
      out.density = RHO;
      return out;
    },
  },
});

/** A wind that strengthens and veers with height and place, so a silhouette's centroid turns the relative wind. */
const WIND = {
  cell: [0, 0, 0],
  medium: 'air',
  sample: (x, y, z, t) => ({
    velocity: [6 + 0.8 * y + 0.3 * z + 0.5 * t, 0.2, 2 - 1.5 * y + 0.2 * x],
    density: 1.225,
    temperature: 288,
  }),
};

/** The diamond hull of the floating tests. */
const HULL = [
  0, 0.35, -0.6, 0, -0.35, -0.6, 0.35, 0, -0.6, -0.35, 0, -0.6, 0, 0.35, 0.6, 0, -0.35, 0.6, 0.35, 0, 0.6, -0.35, 0,
  0.6,
];
const SPECS = [
  { colliders: { shape: 'box', halfExtents: [0.5, 0.2, 0.3], density: 500 }, turn: [0.3, 0.1, 0.2] },
  { colliders: { shape: 'box', halfExtents: [0.2, 0.2, 0.2], density: 300 }, turn: [1.1, 0.4, 0.7] },
  { colliders: { shape: 'convexHull', points: HULL, density: 400 }, turn: [0.2, 0.9, 0.1] },
  { colliders: { shape: 'cylinder', radius: 0.3, halfHeight: 0.25, density: 600 }, turn: [0.5, 0, 0.3] },
  { colliders: { shape: 'sphere', radius: 0.25, density: 450 }, turn: [0, 0, 0] },
  { colliders: { shape: 'sphere', radius: 0.1, density: 900 }, turn: [0, 0, 0] },
  { colliders: { shape: 'capsule', radius: 0.15, halfHeight: 0.3, density: 350 }, turn: [0.9, 0.2, 0.4] },
  { colliders: { shape: 'capsule', radius: 0.1, halfHeight: 0.4, density: 700 }, turn: [0.1, 0.3, 1.2] },
  { colliders: { shape: 'box', halfExtents: [0.3, 0.3, 0.3], density: 2500 }, turn: [0.4, 0.4, 0.4] },
];

/** The scene on the TypeScript path or the native one: thrown in from different heights, spinning. */
async function scene(
  native,
  { wave = false, current = false, wind = false, shared = false, options = {}, threads = 1 } = {},
) {
  const world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -G, 0], memory: worldMemory(shared) }),
    physics = new Physics(null, { fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
    bodies = SPECS.map(({ colliders, turn }, k) => {
      const angle = Math.hypot(...turn),
        s = angle ? Math.sin(angle / 2) / angle : 0;
      return physics.addBody(null, {
        position: [2 * (k % 3) - 2, 0.3 * (k % 4) - 0.2, 2 * Math.floor(k / 3) - 2],
        rotation: [turn[0] * s, turn[1] * s, turn[2] * s, Math.cos(angle / 2)],
        linearVelocity: [0.2 * (k % 2), -0.5 * (k % 3), 0.1],
        angularVelocity: [0.7 * (k % 2), 0.3, -0.4 * (k % 3)],
        colliders,
      });
    }),
    sea = water(wave, current),
    loads = native ? await LoadSolver.load({ threads }) : new LoadSolver();
  world
    .add(new RigidSolver(), { physics })
    .add(loads, {
      sea,
      ...(wind ? { wind: WIND } : {}),
      bodies: await floating(physics, bodies, { sea, radiation: 'none', ...options }),
    })
    .couple(['loads', 'rigid'], 'staggered');
  return {
    world,
    physics,
    bodies,
    loads,
    forces: () => Array.from(regionWords(world.arena.memory, loads.exportPorts(0)[0].region)),
  };
}

test('SEA-12 native hydrostatics: a mixed floating scene steps to the same bits as the TypeScript path', async () => {
  for (const config of [
    {},
    { wave: true },
    { shared: true },
    { options: { rollDamping: false, drag: 0 } },
    { current: true },
    { wave: true, current: true, options: { drag: [0.9, 1.1, 0.7] } },
    { wind: true },
    { wind: true, wave: true, current: true, shared: true },
  ]) {
    let wet = 0,
      silhouettes = 0,
      turned = 0;
    const ts = await scene(false, config),
      native = await scene(true, config);
    for (let frame = 1; frame <= 240; frame++) {
      ts.world.advance(frame);
      native.world.advance(frame);
      // The held wrenches, f64, before the rigid step rounds anything.
      assert.deepEqual(native.forces(), ts.forces(), `forces at frame ${frame} (${JSON.stringify(config)})`);
      // One drag row for each body in the water at the step, and none on the TypeScript path.
      const rows = native.loads.workCounts().dragRows;
      assert.equal(rows, ts.bodies.filter((_, k) => ts.loads.bodyLoad(k).submerged > 0).length, `frame ${frame}`);
      assert.equal(ts.loads.workCounts().dragRows, 0);
      wet += rows;
      // The windage: a row for every body, each closed by the kernel with one to four silhouettes, none left to
      // the TypeScript path, in five rounds at most.
      const wind = native.loads.workCounts();
      assert.equal(wind.windRows, config.wind ? SPECS.length : 0, `frame ${frame}`);
      assert.equal(wind.windLeft, 0);
      assert.ok(wind.windSilhouettes <= 4 * wind.windRows && wind.windRounds <= 5);
      assert.equal(ts.loads.workCounts().windRows, 0);
      silhouettes += wind.windSilhouettes;
      if (wind.windSilhouettes > wind.windRows) turned++;
    }
    for (const [k, body] of ts.bodies.entries()) {
      assert.deepEqual(native.bodies[k].position, body.position, `body ${k} position`);
      assert.deepEqual(native.bodies[k].rotation, body.rotation, `body ${k} rotation`);
      assert.deepEqual(native.bodies[k].linearVelocity, body.linearVelocity, `body ${k} velocity`);
      assert.ok(body.position.every(Number.isFinite), `body ${k} is finite`);
    }
    // The work: one row a body, a second for each that carries water (its gradient's lifted sea); every triangle of
    // a mesh body (a box 12, the hull's fan 12, the cylinder's 64-sided prism 256) once a row. The TypeScript path
    // counts none.
    const made = native.loads.workCounts(),
      meshes = [12, 12, 12, 256, 12];
    assert.equal(ts.loads.workCounts().hydrostaticRows, 0);
    assert.equal(made.hydrostaticRows, 2 * SPECS.length);
    assert.equal(made.hydrostaticTriangles, 2 * meshes.reduce((sum, n) => sum + n, 0));
    assert.ok(wet > 120 * SPECS.length, `the bodies spend the run in the water (${wet} drag rows)`);
    if (config.wind) {
      assert.ok(silhouettes >= 240 * SPECS.length, `a silhouette or more a body a frame (${silhouettes})`);
      assert.ok(turned > 100, `the veering wind turns silhouettes in most frames (${turned})`);
    }
    ts.physics[Symbol.dispose]();
    native.physics[Symbol.dispose]();
  }
});

test('SEA-12 native hydrostatics on 1, 2, 4 and 8 threads gives the same bits, the rows split evenly in order', async () => {
  const ts = await scene(false, { current: true, wind: true }),
    reference = [];
  let windWork;
  for (let frame = 1; frame <= 120; frame++) {
    ts.world.advance(frame);
    reference.push(ts.forces());
  }
  for (const threads of [1, 2, 4, 8]) {
    const run = await scene(true, { shared: true, threads, current: true, wind: true });
    for (let frame = 1; frame <= 120; frame++) {
      run.world.advance(frame);
      assert.deepEqual(run.forces(), reference[frame - 1], `${threads} threads, frame ${frame}`);
    }
    for (const [k, body] of ts.bodies.entries()) assert.deepEqual(run.bodies[k].position, body.position);
    // 18 rows: part p of n takes rows floor(18 p / n) to floor(18 (p + 1) / n).
    const {
      hydrostaticRows,
      hydrostaticShares,
      dragRows,
      dragShares,
      windRows,
      windSilhouettes,
      windRounds,
      windLeft,
    } = run.loads.workCounts();
    // The windage's rows, silhouettes and rounds are the same at every thread count.
    assert.equal(windRows, 9);
    assert.equal(windLeft, 0);
    windWork ??= [windSilhouettes, windRounds];
    assert.deepEqual([windSilhouettes, windRounds], windWork, `${threads} threads`);
    assert.equal(hydrostaticRows, 18);
    // The drag's rows, one a wet body (one of the nine is in the air at this step), split the same way.
    assert.equal(dragRows, 8);
    assert.deepEqual(
      dragShares,
      { 1: [8], 2: [4, 4], 4: [2, 2, 2, 2], 8: [1, 1, 1, 1, 1, 1, 1, 1] }[threads],
      `${threads} threads`,
    );
    assert.deepEqual(
      hydrostaticShares,
      { 1: [18], 2: [9, 9], 4: [4, 5, 4, 5], 8: [2, 2, 2, 3, 2, 2, 2, 3] }[threads],
      `${threads} threads`,
    );
    run.loads[Symbol.dispose]();
    run.physics[Symbol.dispose]();
  }
  ts.physics[Symbol.dispose]();
  // Threads need shared memory, and a count from 1 to 8.
  await assert.rejects(LoadSolver.load({ threads: 9 }), { code: 'unsupported', message: /1 to 8/ });
  const plain = await LoadSolver.load({ threads: 2 });
  assert.throws(
    () =>
      new PhysicsWorld({ rate: { num: RATE, den: 1 }, bodyRows: 4, memory: worldMemory(false) }).add(plain, {
        sea: water(),
        bodies: [{ row: 0, shape: { sphere: 1 } }],
      }),
    { code: 'unsupported', message: /for loads threads/ },
  );
  plain[Symbol.dispose]();
});

test('SEA-12 native drag and wind: a row the TypeScript path refuses is refused the same way', async () => {
  for (const native of [false, true]) {
    const world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -G, 0] }),
      physics = new Physics(null, { fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
      ball = physics.addBody(null, { position: [0, 0, 0], colliders: { shape: 'sphere', radius: 0.25, density: 450 } }),
      sea = water(false, true, 1e200),
      loads = native ? await LoadSolver.load() : new LoadSolver();
    world
      .add(new RigidSolver(), { physics })
      .add(loads, { sea, bodies: await floating(physics, [ball], { sea, radiation: 'none' }) })
      .couple(['loads', 'rigid'], 'staggered');
    assert.throws(
      () => world.advance(1),
      { code: 'unsupported', message: /Reynolds number is finite/ },
      `native ${native}`,
    );
    physics[Symbol.dispose]();
    // Air with no temperature: the kernel leaves the row, and the TypeScript path raises its own error.
    const windy = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -G, 0] }),
      second = new Physics(null, { fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
      box = second.addBody(null, {
        position: [0, 0, 0],
        colliders: { shape: 'box', halfExtents: [0.3, 0.3, 0.3], density: 400 },
      }),
      still = water(false, false),
      solver = native ? await LoadSolver.load() : new LoadSolver();
    windy
      .add(new RigidSolver(), { physics: second })
      .add(solver, {
        sea: still,
        wind: { ...WIND, sample: () => ({ velocity: [5, 0, 0], density: 1.2, temperature: 0 }) },
        bodies: await floating(second, [box], { sea: still, radiation: 'none' }),
      })
      .couple(['loads', 'rigid'], 'staggered');
    assert.throws(() => windy.advance(1), { code: 'unsupported', message: /air temperature/ }, `native ${native}`);
    second[Symbol.dispose]();
  }
});

test('SEA-12 native hydrostatics replays after a snapshot, on the path it was taken on and on the other', async () => {
  const native = await scene(true),
    ts = await scene(false);
  for (let frame = 1; frame <= 60; frame++) {
    native.world.advance(frame);
    ts.world.advance(frame);
  }
  const saved = native.world.takeSnapshot();
  native.world.advance(180);
  ts.world.advance(180);
  const later = native.forces();
  assert.deepEqual(later, ts.forces());
  native.world.restoreSnapshot(saved.bytes).advance(180);
  assert.deepEqual(native.forces(), later);
  native.physics[Symbol.dispose]();
  ts.physics[Symbol.dispose]();
});
