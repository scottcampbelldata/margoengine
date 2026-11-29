import assert from 'node:assert/strict';
import test from 'node:test';
import { FoamSolver, SALT_FOAM_DECAY, SEA_FOAM_FIELD, SEA_FOAM_LAYOUT } from '../../dist/foam.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';

const origin = [-100_002, 70_001, 80_003];
const delta = [12, -21, 32];
const cells = [6, 4];

function fixture() {
  const foam = new FoamSolver();
  const world = new PhysicsWorld({
    rate: { num: 60, den: 1 },
    seed: 42,
    cellSize: 256,
    memory: worldMemory(false),
  });
  const spectrum = {
    frequencies: Float64Array.of(0.5),
    directions: Float64Array.of(0),
    energy: Float64Array.of(0.1),
    depth: Infinity,
    density: 1025,
  };
  world.add(
    foam,
    {
      cells,
      cellSize: 1,
      originCellSize: 256,
      capacity: 12,
      windrows: false,
      decay: SALT_FOAM_DECAY,
      waves: { cell: origin, sample: () => spectrum },
    },
    origin,
  );
  return { foam, world };
}

function publications(world, originCell, tick) {
  const field = world.fields.field(SEA_FOAM_FIELD.name);
  assert.ok(field?.current && field.previous, 'keep both accepted publications');
  return [field.current, field.previous].map(({ port, level }, index) => {
    assert.deepEqual(port.cell, originCell);
    assert.equal(port.tick, tick - index);
    assert.equal(level, 0);
    const { region } = port;
    assert.equal(region.type, 'f32');
    assert.equal(region.layout, SEA_FOAM_LAYOUT);
    assert.equal(region.byteLength, 2 * cells[0] * cells[1] * Float32Array.BYTES_PER_ELEMENT);
    return regionWords(world.memory, region).slice();
  });
}

function query(foam) {
  return { coverage: foam.coverage(-0.5, 1.5), active: foam.activeCoverage(-0.5, 1.5), mean: foam.meanCoverage() };
}

test('SEA-13 direct foam queries read the signed accepted field immediately after restore', () => {
  const { foam, world } = fixture();
  world.advance(12);
  const earlier = world.takeSnapshot();
  // Pin the signed layout-1 snapshot from before the direct-read fix.
  assert.equal(earlier.bytes.byteLength, 2416);
  assert.equal(earlier.hash, '5b870c885fd74e27');
  const savedFields = publications(world, origin, 11);
  const before = { coverage: 1, active: 1, mean: 1 / 24 };
  assert.deepEqual(query(foam), before);

  world.shiftOrigin(delta);
  world.advance(180);
  const shifted = origin.map((cell, axis) => cell - delta[axis]);
  const laterFields = publications(world, shifted, 179);
  assert.notDeepEqual(laterFields[0], savedFields[0]);
  const later = query(foam);
  for (const key of Object.keys(before)) assert.notEqual(later[key], before[key], `later ${key} must differ`);

  world.restoreSnapshot(earlier.bytes);
  assert.deepEqual(world.cellOf('foam'), origin);
  assert.deepEqual(world.takeSnapshot().bytes, earlier.bytes);
  assert.deepEqual(publications(world, origin, 11), savedFields);
  assert.deepEqual(query(foam), before, 'direct reads must agree with the restored publication before another step');
});
