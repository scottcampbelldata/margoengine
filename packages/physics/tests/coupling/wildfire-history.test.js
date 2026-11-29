import assert from 'node:assert/strict';
import test from 'node:test';
import { WildfireHistory } from '../../dist/wildfire-history.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const baseRate = { num: 60, den: 1 };
const dt = 1 / baseRate.num;
const zero = [0, 0, 0];
const first = [-211, 19, -48];
const delta = [37, -11, 52];
const shifted = [-248, 30, -100];
const noObservation = Infinity;

function scene(history, settings, { presentation = baseRate, shared = false, cell = zero } = {}) {
  const world = new PhysicsWorld({ rate: presentation, gravity: zero, memory: worldMemory(shared) });
  world.add(history, settings, cell);
  return { history, world };
}

async function make(settings, options) {
  return scene(await WildfireHistory.load(), settings, options);
}

function assertSnapshot(world, expected) {
  const actual = world.takeSnapshot();
  assert.equal(actual.hash, expected.hash);
  assert.deepEqual(actual.bytes, expected.bytes);
}

function assertPublication({ history, world }, cell) {
  assert.equal(history.ageField.centring, 'cell');
  assert.equal(history.ageField.unit, 's');
  const direct = history.exportPorts(world.tick).find((port) => port.field === history.ageField.name);
  const retained = world.fields.port(history.ageField.name);
  for (const port of [retained, direct]) {
    assert.deepEqual(port.cell, cell);
    assert.equal(port.region.layout, 1);
    assert.equal(port.region.type, 'f64');
    assert.deepEqual(regionWords(world.memory, port.region), history.readAge());
  }
}

test('an observed cell appears exactly at its recorded threshold while unobserved neighbours stay unknown', async () => {
  const startsAt = 3_600.5;
  const firstSeen = Float64Array.of(
    startsAt - 1.5,
    startsAt,
    noObservation,
    startsAt + 1,
    startsAt + 1.5,
    noObservation,
    startsAt + 2,
    startsAt + 600,
    noObservation,
    noObservation,
    startsAt + 1_200,
    noObservation,
  );
  const spacing = 20;
  const subject = await make({ columns: 4, rows: 3, spacing, firstSeen, startsAt, secondsPerSecond: 60 });
  const { history, world } = subject;
  // The playback owns the recorded array. Editing the caller's buffer cannot erase an unknown cell.
  firstSeen.fill(0);
  const check = (frame, expected, observedCells) => {
    if (frame !== 0) world.advance(frame);
    assert.deepEqual(history.readAge(), Float64Array.from(expected));
    assert.deepEqual(history.coverage(), {
      archiveTime: startsAt + frame,
      observedCells,
      observedArea: observedCells * 400,
    });
    assertPublication(subject, zero);
  };
  check(0, [1.5, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1], 2);
  check(1, [2.5, 1, -1, 0, -1, -1, -1, -1, -1, -1, -1, -1], 3);
  check(2, [3.5, 2, -1, 1, 0.5, -1, 0, -1, -1, -1, -1, -1], 5);
  check(599, [600.5, 599, -1, 598, 597.5, -1, 597, -1, -1, -1, -1, -1], 5);
  check(600, [601.5, 600, -1, 599, 598.5, -1, 598, 0, -1, -1, -1, -1], 6);
  check(1_200, [1_201.5, 1_200, -1, 1_199, 1_198.5, -1, 1_198, 600, -1, -1, 0, -1], 7);
  check(2_400, [2_401.5, 2_400, -1, 2_399, 2_398.5, -1, 2_398, 1_800, -1, -1, 1_200, -1], 7);
  const copy = history.readAge();
  copy.fill(0);
  assert.equal(history.readAge()[2], -1);
  assert.equal(history.readAge()[0], 2_401.5);
});

test('a snapshot from a differently shaped observation grid leaves the accepted archive intact', async () => {
  const firstSeen = [0, 1, 2, 3, Infinity, 5];
  const source = await make({ columns: 3, rows: 2, spacing: 375, firstSeen, startsAt: 2 });
  const target = await make({ columns: 2, rows: 3, spacing: 375, firstSeen, startsAt: 3 });
  const accepted = target.world.takeSnapshot();
  assert.throws(() => target.world.restoreSnapshot(source.world.takeSnapshot().bytes), /wildfire-archive-config/);
  assertSnapshot(target.world, accepted);
  assert.equal(target.history.coverage().observedCells, 4);
});

test('a frozen archive keeps both recorded ages and unknown coverage through world time', async () => {
  const settings = {
    columns: 3,
    rows: 2,
    spacing: 12.5,
    firstSeen: Float64Array.of(0, 99.75, 100, 100.125, noObservation, noObservation),
    startsAt: 100,
    secondsPerSecond: 0,
  };
  const subject = await make(settings);
  const expected = Float64Array.of(100, 0.25, 0, -1, -1, -1);
  for (const frame of [0, 1, 61, 300]) {
    subject.world.advance(frame);
    assert.deepEqual(subject.history.readAge(), expected);
    assert.deepEqual(subject.history.coverage(), { archiveTime: 100, observedCells: 3, observedArea: 468.75 });
    assertPublication(subject, zero);
  }
});

test('a high archive epoch preserves small time differences as well as old recorded observations', async () => {
  const epoch = 2 ** 45;
  const subject = await make({
    columns: 3,
    rows: 2,
    spacing: 2.5,
    startsAt: epoch,
    secondsPerSecond: 15,
    firstSeen: Float64Array.of(epoch - 100.25, epoch, epoch + 0.25, epoch + 0.375, 0.125, noObservation),
  });
  const check = (frame, expected, observedCells) => {
    subject.world.advance(frame);
    assert.deepEqual(subject.history.readAge(), Float64Array.from(expected));
    assert.deepEqual(subject.history.coverage(), {
      archiveTime: epoch + frame / 4,
      observedCells,
      observedArea: observedCells * 6.25,
    });
  };
  check(0, [100.25, 0, -1, -1, epoch - 0.125, -1], 3);
  check(1, [100.5, 0.25, 0, -1, epoch + 0.125, -1], 4);
  check(2, [100.75, 0.5, 0.25, 0.125, epoch + 0.375, -1], 5);
  check(8, [102.25, 2, 1.75, 1.625, epoch + 1.875, -1], 5);
});

test('an invalid or overflowing archive clock preserves the prior fields and allows a clean next tick', async () => {
  const origin = Number.MAX_VALUE / 4;
  const settings = {
    columns: 3,
    rows: 2,
    spacing: 12.5,
    startsAt: origin,
    secondsPerSecond: origin,
    firstSeen: Float64Array.of(0, origin, origin + 1e305, noObservation, origin * 2, noObservation),
  };
  for (const shared of [false, true]) {
    const subject = await make(settings, { shared, cell: first });
    const control = await make(settings, { shared, cell: first });
    subject.world.advance(1);
    const { history, world } = subject;
    const accepted = world.takeSnapshot();
    const previous = history.readAge();
    const coverage = history.coverage();
    assert.equal(coverage.archiveTime, origin + dt * origin);
    assert.equal(coverage.observedCells, 3);
    assert.ok(previous[2] > 0);
    const context = { tick: 1, level: 0, seed: 1, inputs: new Map(), cell: first };
    const errors = [
      [context, Number.NaN, /Use a finite positive dyadic step and a nonnegative integer tick/],
      [{ ...context, tick: -1 }, dt, /Use a finite positive dyadic step and a nonnegative integer tick/],
      [
        { ...context, tick: 1_000 },
        dt,
        /Choose a smaller archive start or playback rate so the observation time stays finite/,
      ],
    ];
    for (const [attempt, interval, message] of errors) {
      assert.throws(() => history.step(attempt, interval), {
        name: 'MargoError',
        code: 'state',
        message: new RegExp(message.source + '.*#physics-wildfire-history'),
      });
      assertSnapshot(world, accepted);
      assert.deepEqual(history.readAge(), previous);
      assert.deepEqual(history.coverage(), coverage);
      assertPublication(subject, first);
    }
    world.advance(2);
    control.world.advance(2);
    assert.ok(history.coverage().archiveTime > coverage.archiveTime);
    assertSnapshot(world, control.world.takeSnapshot());
  }
});

test('invalid recorded values and grid settings report repairs before attachment', async () => {
  const history = await WildfireHistory.load();
  const world = new PhysicsWorld({ rate: baseRate, memory: worldMemory(false) });
  const good = { columns: 2, rows: 2, spacing: 10, firstSeen: [0, noObservation, 0, 1] };
  const variants = [
    [{ firstSeen: [0] }, /Supply matching positive grid dimensions and one first-seen value per cell/],
    [
      { firstSeen: [0, noObservation, 0, -1] },
      /Use finite nonnegative first-seen times and \+Infinity for unobserved cells/,
    ],
    [{ startsAt: -1 }, /Use finite nonnegative archive start and playback rate/],
    [{ secondsPerSecond: Infinity }, /Use finite nonnegative archive start and playback rate/],
    [{ spacing: 1e200 }, /Use a positive finite spacing and a representable area/],
  ];
  for (const [changed, message] of variants)
    assert.throws(() => world.add(history, { ...good, ...changed }), {
      name: 'MargoError',
      code: 'state',
      message: new RegExp(message.source + '.*#physics-wildfire-history'),
    });
  world.add(history, good);
  assert.deepEqual(history.readAge(), Float64Array.of(0, -1, 0, -1));
  assert.deepEqual(history.coverage(), { archiveTime: 0, observedCells: 2, observedArea: 200 });
});

test('the full 66,563-cell signed archive preserves every recorded time, gap and final lane', async () => {
  const columns = 257;
  const rows = 259;
  const spacing = 12.5;
  const count = columns * rows;
  const startsAt = 96;
  const frame = 47;
  const end = startsAt + 2 * frame;
  const firstSeen = Float64Array.from({ length: count }, (_, index) => {
    const x = index % columns;
    const y = Math.floor(index / columns);
    return (x + y) % 11 === 0 ? noObservation : 120 + ((7 * x + 11 * y) % 91);
  });
  firstSeen[0] = 0;
  firstSeen[columns - 1] = noObservation;
  firstSeen[count - 1] = end;
  const subject = await make(
    { columns, rows, spacing, firstSeen, startsAt, secondsPerSecond: 120 },
    { shared: true, cell: first },
  );
  const { history, world } = subject;
  world.advance(13);
  const checkpoint = world.takeSnapshot();
  world.advance(frame - 1);
  assert.equal(history.readAge()[count - 1], -1);
  world.advance(frame);
  const allAges = history.readAge();
  assert.equal(allAges.length, count);
  let cellsSeen = 0;
  for (let index = 0; index < count; index++) {
    const elapsed = end - firstSeen[index];
    if (elapsed >= 0) cellsSeen++;
    assert.equal(allAges[index], elapsed >= 0 ? elapsed : -1);
  }
  assert.ok(cellsSeen > 0 && cellsSeen < count);
  assert.equal(allAges[0], end);
  assert.equal(allAges[columns - 1], -1);
  assert.equal(allAges[count - 1], 0);
  assert.deepEqual(history.coverage(), {
    archiveTime: end,
    observedCells: cellsSeen,
    observedArea: cellsSeen * 156.25,
  });
  assert.deepEqual(history.grid(), { columns, rows, spacing, cell: first });
  assertPublication(subject, first);
  const accepted = world.takeSnapshot();
  world.restoreSnapshot(checkpoint.bytes);
  world.advance(frame, { maxTicks: 333 });
  world.settle();
  assertSnapshot(world, accepted);
});

test('archive playback replays at 24, 30 and 60 fps across signed origins and memory modes', async () => {
  const settings = {
    columns: 3,
    rows: 2,
    spacing: 16,
    startsAt: 60,
    secondsPerSecond: 1_200,
    firstSeen: Float64Array.of(0, 150, 500, 1_200, noObservation, 1_300),
  };
  const histories = await Promise.all(Array.from({ length: 5 }, () => WildfireHistory.load()));
  const attach = (presentation) => scene(histories.pop(), settings, { presentation, cell: first }).world;
  frameRateIndependent(attach);
  seekEqualsContinuous(() => attach({ num: 24, den: 1 }), { frames: 24, at: 8 });
  const subject = await make(settings, { cell: first });
  const shared = await make(settings, { cell: first, shared: true });
  const { history, world } = subject;
  world.advance(17);
  const checkpoint = world.takeSnapshot();
  world.advance(60);
  shared.world.advance(60);
  assertSnapshot(shared.world, world.takeSnapshot());
  world.restoreSnapshot(checkpoint.bytes);
  assertPublication(subject, first);
  const before = history.readAge();
  const coverage = history.coverage();
  world.shiftOrigin(delta);
  assert.deepEqual(history.grid().cell, shifted);
  assert.deepEqual(history.readAge(), before);
  assert.deepEqual(history.coverage(), coverage);
  assertPublication(subject, shifted);
  const shiftedCheckpoint = world.takeSnapshot();
  world.advance(60);
  const accepted = world.takeSnapshot();
  assert.deepEqual(history.readAge(), shared.history.readAge());
  assert.deepEqual(history.coverage(), shared.history.coverage());
  world.restoreSnapshot(shiftedCheckpoint.bytes);
  assertPublication(subject, shifted);
  world.advance(60);
  assertSnapshot(world, accepted);
});
