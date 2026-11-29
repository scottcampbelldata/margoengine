import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../../dist/soft.js';
import { TissueSolver } from '../../dist/tissue.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { boneStiffness, createTissueFixture as system, elastic, length, mass, step } from './tissue-fixture.js';

const bound = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 16 * 2 ** -23 * length, `${actual} versus ${expected}`);

await Physics.load();

test('live kinematic skeletal positions drive an attachment through the bodies field', async () => {
  const { world, tissue, bone } = await system(false, [0.125, 0, 0.03125]);
  world.advance(1);
  assert.deepEqual(tissue.particlePosition(3), [0.125, 0, 0.53125]);
  bone.setPosition([0.25, 0.125, 0.0625]);
  world.advance(2);
  assert.deepEqual(tissue.particlePosition(3), [0.25, 0.125, 0.5625]);
  bone.setRotation([0, 1, 0, 0]);
  world.advance(3);
  assert.deepEqual(tissue.particlePosition(3), [0.25, 0.125, -0.4375]);
  bone.setType('dynamic');
  assert.throws(() => world.advance(4), /Tissue bones must remain fixed or kinematic/);
});

test('a sliding attachment transfers the analytic normal response and leaves tangential motion free', async () => {
  const first = await system(true, [0, 0, 0.03125]);
  const second = await system(true, [0.5, 0, 0.03125]);
  const saved = first.world.takeSnapshot();
  first.world.advance(1);
  second.world.advance(1);
  const impulse = (step * boneStiffness * 0.03125) / (1 + (step * step * boneStiffness) / mass);
  const elasticStiffness = (elastic * length) / 6;
  const expected = length + (step * impulse) / (mass + step * step * elasticStiffness);
  bound(first.tissue.particlePosition(3)[2], expected);
  assert.deepEqual(
    second.tissue.particlePosition(3),
    first.tissue.particlePosition(3),
    'sliding ignores a tangential bone shift',
  );
  const replay = await system(true, [0, 0, 0.03125]);
  replay.world.restoreSnapshot(saved.bytes);
  replay.world.advance(1);
  assert.equal(replay.world.hash(), first.world.hash());
});

test('a sliding plane keeps the physical stiff limit with extreme finite gains and normal scale', async (t) => {
  const stroke = 0.03125;
  const control = { localNormal: [0, 0, 1], stiffness: Number.MAX_VALUE, damping: Number.MAX_VALUE };
  const a = await system(true, [0, 0, stroke], { plane: control });
  const b = await system(true, [0, 0, stroke], { plane: { ...control, localNormal: [0, 0, Number.MIN_VALUE] } });
  const c = await system(true, [0, 0, stroke], { plane: { ...control, localNormal: [0, 0, Number.MAX_VALUE] } });
  t.after(() => [a, b, c].forEach(({ physics }) => physics.dispose()));
  for (const { world } of [a, b, c]) world.advance(1);
  // With c/k = 1 s and both gains tending to infinity, backward Euler gives v = stroke / (1 + h).
  const axial = (elastic * length) / 6;
  const expected = length + (step * mass * stroke) / ((1 + step) * (mass + step * step * axial));
  bound(a.tissue.particlePosition(3)[2], expected);
  assert.equal(a.world.hash(), b.world.hash());
  assert.equal(a.world.hash(), c.world.hash());
});

test('missing tissue bindings and invalid capacities name the repair before pinning any particle', async (t) => {
  const { physics, soft, tissue, bone } = await system(true, [0, 0, 0]);
  t.after(() => physics.dispose());
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics });
  const binding = { tissue, bone, particle: 3, localPoint: [0, 0, length] };
  const coded = (repair) => (error) =>
    error.name === 'MargoError' &&
    error.code === 'state' &&
    repair.test(error.message) &&
    /#soft-bodies/.test(error.message);
  assert.throws(
    () => world.add(new TissueSolver(), { soft, bindings: [binding, undefined] }),
    coded(/Supply a body, particle and bone/),
  );
  assert.equal(tissue.isParticlePinned(3), false);
  const capacityWorld = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics });
  assert.throws(
    () => capacityWorld.add(new TissueSolver(), { soft, bindings: [binding], capacity: 0 }),
    coded(/Adjust capacity/),
  );
  assert.equal(tissue.isParticlePinned(3), false);
});

test('a prescribed tissue stroke gives byte-exact replay at 24, 30 and 60 fps across a signed cell shift', async (t) => {
  let reference;
  for (const fps of [24, 30, 60]) {
    const { world, tissue, bone, physics } = await system(true, [0, 0, 0], { fps, plane: { damping: 8 } });
    t.after(() => physics.dispose());
    for (let frame = 1; frame <= fps / 2; frame++) world.advance(frame);
    world.shiftOrigin([-31, 4, 7]);
    const ready = world.takeSnapshot();
    function take() {
      bone.setPosition([0.25, 0, 0.03125]);
      for (let frame = fps / 2 + 1; frame <= fps; frame++) world.advance(frame);
      const driven = tissue.particlePosition(3);
      assert.ok(driven[2] > length);
      bone.setPosition([0.25, 0, 0]);
      for (let frame = fps + 1; frame <= fps * 2; frame++) world.advance(frame);
      const result = world.takeSnapshot();
      assert.ok(tissue.particlePosition(3).every(Number.isFinite));
      return result;
    }
    const first = take();
    world.restoreSnapshot(ready.bytes);
    assert.equal(world.hash(), ready.hash);
    assert.deepEqual(take().bytes, first.bytes);
    reference ??= first.bytes;
    assert.deepEqual(first.bytes, reference);
  }
});

test('1,024 native tissue cells advance with their sliding attachments and restore the whole batch', async (t) => {
  const width = 32;
  const count = width * width;
  const stroke = 0.03125;
  const positions = [];
  const cells = [];
  const pins = [];
  const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: step });
  t.after(() => physics.dispose());
  const bone = physics.addBody(null, { type: 'kinematicPosition', position: [0, 0, stroke] });
  for (let cell = 0; cell < count; cell++) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    const base = cell * 4;
    positions.push([x, y, 0], [x + length, y, 0], [x, y + length, 0], [x, y, length]);
    cells.push(base, base + 1, base + 2, base + 3);
    pins.push(base, base + 1, base + 2);
  }
  const soft = await SoftBodies.attach(physics, { substeps: 1, iterations: 2 });
  soft.cellDamping = 0;
  const material = Object.assign(new CellMaterial(), {
    youngsModulus: elastic,
    poissonRatio: 0,
    deformationDamping: 0,
  });
  const tissue = soft.create(
    new SoftBodyDesc(positions)
      .setCells(cells, material)
      .setSolver('vertex-block')
      .setParticleRadius(0)
      .setPinnedParticles(pins)
      .setParticleMass(mass)
      .setLinearDamping(0),
  );
  const bindings = Array.from({ length: count }, (_, cell) => ({
    tissue,
    bone,
    particle: 4 * cell + 3,
    localPoint: positions[4 * cell + 3],
    sliding: { localNormal: [0, 0, 1], stiffness: boneStiffness, damping: 0 },
  }));
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(new RigidSolver(), { physics })
    .add(new TissueSolver(), { soft, bindings })
    .couple(['rigid', 'tissue'], 'staggered');
  const initial = world.takeSnapshot();
  world.advance(1);
  const after = world.takeSnapshot();
  const impulse = (step * boneStiffness * stroke) / (1 + (step * step * boneStiffness) / mass);
  const expected = length + (step * impulse) / (mass + (step * step * (elastic * length)) / 6);
  assert.equal(tissue.numCells(), count);
  for (const { particle } of bindings) bound(tissue.particlePosition(particle)[2], expected);
  world.restoreSnapshot(initial.bytes);
  world.advance(1);
  assert.deepEqual(world.takeSnapshot().bytes, after.bytes);
});
