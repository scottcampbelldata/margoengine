import assert from 'node:assert/strict';
import test from 'node:test';
import { DfsphSolver, DFSPH_PARCEL_LAYOUT, DFSPH_PARCEL_WORDS } from '../../dist/dfsph.js';
import { Physics } from '../../dist/index.js';
import { BODIES_FIELD, PhysicsWorld, RigidSolver, regionWords, worldMemory } from '../../dist/world.js';

const RATE = { num: 60, den: 1 };
const DT = 1 / RATE.num;
const ZERO = [0, 0, 0];
const CELL = [-9, 17, -111];
const WRITER_CELL = [-8, 17, -111];
const SHIFT = [5, -13, 39];
const SHIFTED_CELL = [-14, 30, -150];
const CFL_REFUSAL_SPEED = 1e12;
const RETRY_SPEED = 0.75;
const PARTICLE_MASS = 1000 * 0.5 ** 3;
const params = {
  capacity: 2,
  spacing: 0.5,
  bounds: [
    [-8, 0, -8],
    [8, 8, 8],
  ],
  wallPressure: false,
  viscosity: 0,
  particles: [{ position: [0, 0.26, 0], velocity: [0, -1, 0] }],
};

function parcelWriter(liquid, velocity) {
  const field = liquid.parcelFields.requests;
  let host;
  let region;
  return {
    id: 'test-parcel-writer',
    describe() {
      return { id: this.id, rate: 0, stableRate: () => 0, fields: [{ field, access: 'write' }] };
    },
    init(owner) {
      host = owner;
      region = host.allocate('test-liquid-parcel', DFSPH_PARCEL_WORDS * 8, 'f64', DFSPH_PARCEL_LAYOUT);
    },
    step({ tick }) {
      if (tick !== 1) return;
      const momentum = PARTICLE_MASS * velocity();
      regionWords(host.memory, region).set([1, -1, 4 - 4096, 4, 4, liquid.particleVolume, momentum, 0, 0]);
    },
    exportPorts(tick) {
      return [{ field: field.name, region, tick, cell: host.cell }];
    },
    importPorts() {},
    stateRegions: () => [region],
    extraState: () => [],
  };
}

function bankBytes(world, region) {
  return new Uint8Array((region.memory ?? world.memory).buffer, region.byteOffset, region.byteLength).slice();
}

function acceptedBanks(world, solver) {
  return [...solver.stateRegions(), ...solver.extraState()].map((region) => ({
    name: region.name,
    bytes: bankBytes(world, region),
  }));
}

function acceptedPorts(world, solver) {
  return [solver.particleField, solver.impactField, solver.parcelFields.receipts].map(({ name }) => {
    const { cell, tick, region } = world.fields.port(name);
    return { name, cell, tick, bytes: bankBytes(world, region) };
  });
}

function numbers(world, descriptor) {
  return [...regionWords(world.memory, world.fields.port(descriptor.name).region)];
}

test('a native travel rejection preserves DFSPH particles, warm start, impacts and the parcel ticket for retry', async () => {
  for (const shared of [false, true]) {
    const world = new PhysicsWorld({ rate: RATE, gravity: ZERO, memory: worldMemory(shared) });
    const liquid = await DfsphSolver.load(world.memory, { parcelCapacity: 1, impacts: true });
    let attemptedSpeed = CFL_REFUSAL_SPEED;
    const request = parcelWriter(liquid, () => attemptedSpeed);
    world.add(request, {}, WRITER_CELL).add(liquid, params, CELL);
    world.couple([request.id, liquid.id], 'staggered');

    for (const port of acceptedPorts(world, liquid)) assert.deepEqual(port.cell, CELL);
    for (const port of liquid.exportPorts(-1)) assert.deepEqual(port.cell, CELL);
    world.advance(1);
    assert.equal(liquid.statistics.particles, 1);
    assert.deepEqual(numbers(world, liquid.impactField), [DT, 0, 0, 0, 125, 62.5, 1]);
    assert.deepEqual(numbers(world, liquid.parcelFields.receipts), Array(DFSPH_PARCEL_WORDS).fill(0));
    const rewind = world.takeSnapshot();
    const shift = () => {
      world.shiftOrigin(SHIFT);
      for (const port of acceptedPorts(world, liquid)) assert.deepEqual(port.cell, SHIFTED_CELL);
      for (const port of liquid.exportPorts(0)) assert.deepEqual(port.cell, SHIFTED_CELL);
    };
    shift();

    const owned = acceptedBanks(world, liquid);
    const published = acceptedPorts(world, liquid);
    // The CFL travel radius is 0.2 m and dt*v/travel is more than 2^32 even though all request words are finite.
    assert.throws(() => world.advance(2), { code: 'failed', message: /DFSPH.*travel|DFSPH.*resolution/i });
    assert.deepEqual(acceptedBanks(world, liquid), owned);
    assert.deepEqual(acceptedPorts(world, liquid), published);
    assert.equal(liquid.statistics.particles, 1);

    attemptedSpeed = RETRY_SPEED;
    world.advance(2);
    assert.equal(liquid.statistics.particles, 2);
    assert.deepEqual(numbers(world, liquid.parcelFields.receipts), [
      1,
      1,
      4,
      4,
      4,
      liquid.particleVolume,
      PARTICLE_MASS * RETRY_SPEED,
      0,
      0,
    ]);
    assert.deepEqual(liquid.sample(1).position, [4 + DT * RETRY_SPEED, 4, 4]);
    assert.deepEqual(liquid.sample(1).velocity, [RETRY_SPEED, 0, 0]);
    assert.equal(world.fields.port(liquid.parcelFields.receipts.name).tick, 1);
    world.advance(3); // The retained ticket is repeated by the writer under a new port stamp.
    assert.equal(liquid.statistics.particles, 2);
    const accepted = world.takeSnapshot();
    world.restoreSnapshot(rewind.bytes);
    shift();
    world.advance(3);
    assert.deepEqual(world.takeSnapshot().bytes, accepted.bytes);
  }
});

test('a malformed rigid body layout cannot commit a prepared DFSPH parcel', async () => {
  await Physics.load({ threads: false });
  const world = new PhysicsWorld({ rate: RATE, gravity: ZERO, memory: worldMemory(false) });
  const physics = new Physics(null, { arena: world.arena, gravity: ZERO, fixedTimestep: DT });
  try {
    const plate = physics.addBody(null, {
      position: [6, 4, 6],
      colliders: { shape: 'box', halfExtents: [0.1, 0.5, 0.5], mass: 2, sensor: true },
    });
    const rigid = new RigidSolver();
    world.add(rigid, { physics, capacity: physics.kernel.capacity }, CELL);
    const liquid = await DfsphSolver.load(world.memory, { rigid: true, parcelCapacity: 1, impacts: true });
    const request = parcelWriter(liquid, () => RETRY_SPEED);
    world.add(request, {}, WRITER_CELL).add(
      liquid,
      {
        ...params,
        boundaries: [{ body: plate.row, halfExtents: [0.1, 0.5, 0.5] }],
      },
      CELL,
    );
    world.couple([request.id, rigid.id, liquid.id], 'staggered');
    world.advance(1);

    request.step({ tick: 1 });
    const [requestPort] = request.exportPorts(1);
    const live = world.fields.port(BODIES_FIELD.name);
    const bad = { ...live, region: { ...live.region, layout: live.region.layout + 1 } };
    const inputs = new Map([
      [requestPort.field, requestPort],
      [live.field, bad],
    ]);
    const context = { tick: 1, level: 0, seed: 0, inputs, cell: CELL };
    const before = acceptedBanks(world, liquid);
    const published = acceptedPorts(world, liquid);
    assert.throws(() => liquid.step(context, DT), { code: 'state', message: /bodies port|body.*layout/i });
    assert.deepEqual(acceptedBanks(world, liquid), before);
    assert.deepEqual(acceptedPorts(world, liquid), published);

    world.advance(2);
    assert.equal(liquid.statistics.particles, 2);
    assert.deepEqual(numbers(world, liquid.parcelFields.receipts), [
      1,
      1,
      4,
      4,
      4,
      liquid.particleVolume,
      PARTICLE_MASS * RETRY_SPEED,
      0,
      0,
    ]);
    assert.equal(world.fields.port(liquid.parcelFields.receipts.name).tick, 1);
  } finally {
    physics.dispose();
  }
});

test('DFSPH cubic density remains finite when the inverse support cubed overflows or underflows', async () => {
  for (const [spacing, support, rest] of [
    [5e-106, 1e-105, 1e12],
    [1e100, 1e110, 1e-30],
  ]) {
    const q = spacing / support;
    const extent = 4 * spacing;
    // m W(0) and m W(spacing) for the cubic kernel. The dimensionless spacing/support ratio keeps all factors in range.
    const self = rest * q ** 3 * (8 / Math.PI);
    const neighbor = q < 0.5 ? 1 - 6 * q ** 2 + 6 * q ** 3 : 2 * (1 - q) ** 3;
    for (const positions of [[ZERO], [ZERO, [spacing, 0, 0]]]) {
      const world = new PhysicsWorld({ rate: RATE, gravity: ZERO });
      const liquid = await DfsphSolver.load(world.memory);
      world.add(liquid, {
        spacing,
        support,
        density: rest,
        bounds: [
          [-extent, -extent, -extent],
          [extent, extent, extent],
        ],
        wallPressure: false,
        viscosity: 0,
        particles: positions.map((position) => ({ position })),
      });
      const expected = self * (1 + (positions.length - 1) * neighbor);
      const check = () => {
        for (const [row, position] of positions.entries()) {
          const particle = liquid.sample(row);
          assert.ok(
            Math.abs(particle.density - expected) <= 64 * Number.EPSILON * expected,
            `h=${support} m: density ${particle.density} kg/m³, expected ${expected}`,
          );
          assert.deepEqual(particle.position, position);
          assert.deepEqual(particle.velocity, ZERO);
        }
      };
      check();
      world.advance(1);
      check();
    }
  }
});
