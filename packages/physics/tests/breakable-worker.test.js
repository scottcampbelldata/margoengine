// @margoengine/physics/breakable (BREAK-01 point 6): the Voronoi fracture on a worker thread gives the same bits as
// the main thread, in the order of the calls, with a coded error or a main-thread fallback when no worker can start.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import {
  BreakableWorld,
  createBoxPolyhedron,
  voronoiFractureAsync,
  voronoiFractureBox,
  voronoiFracturePolyhedron,
} from '../dist/breakable.js';

await Physics.load();

const strict = { fallback: false };

/** The corners of a box, as a decomposition part. */
function boxPart(min, max) {
  const points = [];
  for (const x of [min[0], max[0]])
    for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) points.push(x, y, z);
  return { shape: 'convexHull', points: new Float32Array(points) };
}

const L = {
  shape: 'convexDecomposition',
  parts: [boxPart([0, 0, 0], [2, 1, 1]), boxPart([0, 1, 0], [1, 2, 1])],
  concavity: [0, 0],
};

/** Runs `run` with the global Worker replaced by one that cannot start, as on a runtime without module workers. */
async function withoutWorkers(run) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  globalThis.Worker = class {
    constructor() {
      throw new Error('no workers here');
    }
  };
  try {
    return await run();
  } finally {
    if (had) Object.defineProperty(globalThis, 'Worker', had);
    else delete globalThis.Worker;
  }
}

/** Every body's position, rotation and velocities, to the bit. */
function motion(physics, world) {
  const out = [];
  for (const breakable of world.bodies)
    for (const body of breakable.bodies)
      out.push(...body.position, ...body.rotation, ...body.linearVelocity, ...body.angularVelocity);
  return out;
}

test('a worker fracture is the main-thread fracture bit for bit, work counts included', async () => {
  const poly = createBoxPolyhedron(1, 1, 1);
  for (const pattern of ['uniform', 'radial', 'brick']) {
    const sites = voronoiFractureBox([1, 1, 1], { cellCount: 64, seed: 3, pattern }).cells.map((cell) => cell.site);
    assert.equal(sites.length, 64);
    const main = voronoiFracturePolyhedron(poly, sites, 2600, 2);
    const worker = await voronoiFractureAsync(poly, sites, 2600, 2, strict);
    // deepStrictEqual compares prototypes (the cells' core Geometry), typed arrays by element and -0 apart from 0.
    assert.deepStrictEqual(worker, main, pattern);
    assert.ok(main.work.clips > 0 && main.work.cuts > 0);
  }
});

test('addAsync gives the body add gives: cells, bonds, and the same motion after a break', async () => {
  const run = async (add) => {
    const physics = new Physics(null);
    physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: { shape: 'box', halfExtents: [50, 0.5, 50] },
    });
    const world = new BreakableWorld(physics);
    // The 96-cell body is asked for first and its worker finishes last; it still joins first.
    const [big, small, concave] = await add(world, [
      [{ size: [1, 1, 1], position: [0, 0.5, 0], cellCount: 96, seed: 7, pattern: 'radial', density: 2600 }],
      [{ size: [1, 1, 1], position: [3, 0.5, 0], cellCount: 2, seed: 7 }],
      [{ parts: L, position: [-4, 0, 0], cellCount: 10, seed: 5 }],
    ]);
    assert.deepEqual(
      world.bodies.map((body) => body.id),
      [big.id, small.id, concave.id],
    );
    assert.equal(big.cells.length, 96);
    const graph = [big, small, concave].map((body) => ({ cells: body.cells, bonds: body.bonds }));
    big.applyImpact([0, 1, 0], 4000, 1);
    for (let i = 0; i < 20; i++) physics.step();
    assert.ok(big.broken);
    return { graph, motion: motion(physics, world) };
  };
  const main = await run(async (world, bodies) => bodies.map(([options]) => world.add(null, options)));
  const worker = await run((world, bodies) =>
    Promise.all(bodies.map(([options]) => world.addAsync(null, options, strict))),
  );
  assert.deepStrictEqual(worker.graph, main.graph);
  assert.deepStrictEqual(worker.motion, main.motion);
});

test('no worker: fallback cuts the same cells on the main thread, fallback: false is a coded error', async () => {
  const poly = createBoxPolyhedron(1, 2, 1);
  const sites = voronoiFractureBox([1, 2, 1], { cellCount: 12, seed: 1 }).cells.map((cell) => cell.site);
  const main = voronoiFracturePolyhedron(poly, sites, 1);
  await withoutWorkers(async () => {
    assert.deepStrictEqual(await voronoiFractureAsync(poly, sites, 1), main);
    await assert.rejects(
      voronoiFractureAsync(poly, sites, 1, 1, strict),
      (error) =>
        error.name === 'MargoError' &&
        error.code === 'unsupported' &&
        /breakable-thread\.js/.test(error.message) &&
        /errors#physics-breakable/.test(error.message) &&
        /no workers here/.test(error.cause.message),
    );
    const physics = new Physics(null);
    const world = new BreakableWorld(physics);
    const body = await world.addAsync(null, { size: [1, 2, 1], cellCount: 12, seed: 1 });
    assert.equal(body.cells.length, 12);
    await assert.rejects(world.addAsync(null, { size: [1, 2, 1] }, strict), { code: 'unsupported' });
    assert.equal(world.bodies.length, 1);
  });
});

test('addAsync checks its options at the call, stops on its signal and refuses a disposed world', async () => {
  const physics = new Physics(null);
  const world = new BreakableWorld(physics);
  // A bad option is the same coded error add throws, before any worker starts.
  await assert.rejects(world.addAsync(null, { cellCount: 1 }), { code: 'unsupported' });
  await assert.rejects(voronoiFractureAsync(createBoxPolyhedron(1, 1, 1), [[0, 0, 0]], 1), { code: 'unsupported' });

  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(world.addAsync(null, {}, { signal: stopped.signal }), { name: 'AbortError' });
  const midway = new AbortController();
  const pending = world.addAsync(null, { cellCount: 128 }, { signal: midway.signal });
  midway.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(world.bodies.length, 0);

  // A body asked for after a failed one still joins; an 'impact' body has no upfront cells and joins without a worker.
  const later = await world.addAsync(null, { fractureMode: 'impact' }, strict);
  assert.equal(later.cells.length, 0);
  assert.equal(world.bodies.length, 1);

  const late = world.addAsync(null, { cellCount: 8 });
  world.dispose();
  await assert.rejects(late, { code: 'disposed' });
});
