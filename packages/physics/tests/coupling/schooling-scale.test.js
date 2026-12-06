// LIFE-04 point 6: schools of 10^4 and 10^5 members, with the kernel's deterministic work counts, on 1 to 8 threads.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SchoolSolver } from '@margoengine/physics/schooling';
import { PhysicsWorld, worldMemory } from '@margoengine/physics/world';

const rate = { num: 60, den: 1 };
const ATTRACTION = 1;
const REPULSION = 0.25;

// One member per cubic metre on average, placed by a fixed generator, each cruising at 1 m/s on its own heading.
function shoal(count) {
  let seed = 0x2545f491;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const side = Math.cbrt(count);
  return Array.from({ length: count }, () => {
    const position = [next() * side, next() * side, next() * side];
    const z = 2 * next() - 1;
    const turn = 2 * Math.PI * next();
    const flat = Math.sqrt(1 - z * z);
    return { position, velocity: [flat * Math.cos(turn), flat * Math.sin(turn), z] };
  });
}

async function run(count, frames) {
  const members = shoal(count);
  const school = await SchoolSolver.load();
  const world = new PhysicsWorld({ rate }).add(school, {
    members,
    repulsionRadius: REPULSION,
    orientationRadius: 0.5,
    attractionRadius: ATTRACTION,
  });
  world.advance(1);
  const first = school.work();
  if (frames > 1) world.advance(frames);
  const out = { position: [0, 0, 0], velocity: [0, 0, 0], intent: [0, 0, 0] };
  let sum = 0;
  for (let row = 0; row < count; row++) {
    const { position, velocity } = school.read(row, out);
    assert.ok([...position, ...velocity].every(Number.isFinite));
    assert.ok(Math.hypot(...velocity) <= 1 + 1e-12, 'no member is faster than its start and cruise speed of 1 m/s');
    sum += position[0] + 2 * position[1] + 3 * position[2];
  }
  return { members, first, last: school.work(), sum };
}

// The grid bin is twice the sensing radius, so a member measures the 27 bins around it: at one member per cubic
// metre a bin of 2 m holds 8, and no member can measure more than 27 * 8 = 216 on average.
const PER_MEMBER = 27 * (2 * ATTRACTION) ** 3;

test('LIFE-04 scale: 10,000 members measure a bounded neighbourhood and rank their 7 nearest true neighbours', async () => {
  const count = 10_000;
  const { members, first, last } = await run(count, 4);
  assert.equal(first.members, count);
  assert.ok(first.candidates <= count * PER_MEMBER, 'candidates ' + first.candidates);
  assert.ok(first.candidates < (count * (count - 1)) / 50, 'far below the all-pairs count');
  // The exact answer by all pairs in f64: a member ranks the members from the repulsion to the sensing radius, at most
  // its 7 topological neighbours (the default).
  const zone = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const a = members[i].position;
    for (let j = i + 1; j < count; j++) {
      const b = members[j].position;
      const distance = Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
      if (distance >= REPULSION && distance <= ATTRACTION) {
        zone[i]++;
        zone[j]++;
      }
    }
  }
  let ranked = 0;
  for (const n of zone) ranked += Math.min(n, 7);
  assert.ok(
    zone.some((n) => n > 7),
    'some members have more than 7 in their zone',
  );
  assert.equal(first.ranked, ranked);
  assert.ok(last.candidates <= count * PER_MEMBER && last.ranked <= last.candidates);
});

test('LIFE-04 scale: 100,000 members cost ten times 10,000, not a hundred, and replay to the same counts', async () => {
  const small = await run(10_000, 1);
  const large = await run(100_000, 2);
  const again = await run(100_000, 2);
  assert.equal(large.first.members, 100_000);
  assert.ok(large.first.candidates <= 100_000 * PER_MEMBER, 'candidates ' + large.first.candidates);
  // Work per member only rises toward the interior value as the surface share of the school falls: the ratio is at
  // least 10 and at most the 216 of an endless school over the measured small-school mean.
  const ratio = large.first.candidates / small.first.candidates;
  assert.ok(ratio >= 10 && ratio <= (10 * PER_MEMBER) / (small.first.candidates / 10_000), 'ratio ' + ratio);
  assert.deepEqual(again.first, large.first);
  assert.deepEqual(again.last, large.last);
  assert.equal(again.sum, large.sum);
});

test('LIFE-04 threads: 1 to 8 threads give the same bits and the same work counts as one', async () => {
  // 20,000 members so every part holds rows from many grid bins; three frames so later steps read threaded output.
  const count = 20_000;
  const members = shoal(count);
  const params = { members, repulsionRadius: REPULSION, orientationRadius: 0.5, attractionRadius: ATTRACTION };
  const runOn = async (threads) => {
    const school = await SchoolSolver.load({ threads });
    try {
      const world = new PhysicsWorld({ rate }).add(school, params);
      world.advance(3);
      const rows = new Float64Array(count * 9);
      const out = { position: [0, 0, 0], velocity: [0, 0, 0], intent: [0, 0, 0] };
      for (let row = 0; row < count; row++) {
        const { position, velocity, intent } = school.read(row, out);
        rows.set([...position, ...velocity, ...intent], row * 9);
      }
      return { hash: world.hash(), rows, work: school.work() };
    } finally {
      school[Symbol.dispose]();
    }
  };
  const one = await runOn(1);
  assert.equal(one.work.threads, 1);
  for (const threads of [2, 3, 4, 8]) {
    const many = await runOn(threads);
    assert.equal(many.hash, one.hash, threads + ' threads');
    assert.deepEqual(new Uint8Array(many.rows.buffer), new Uint8Array(one.rows.buffer), threads + ' threads');
    assert.deepEqual(many.work, { ...one.work, threads }, threads + ' threads');
  }
});

test('LIFE-04 threads: a thread count outside 1 to 8, or threads on plain world memory, is refused', async () => {
  for (const threads of [0, 9, 1.5, NaN])
    await assert.rejects(
      SchoolSolver.load({ threads }),
      (error) => error.code === 'unsupported' && /errors#physics-schooling/.test(error.message),
    );
  const school = await SchoolSolver.load({ threads: 2 });
  try {
    const world = new PhysicsWorld({ rate, memory: worldMemory(false) });
    assert.throws(
      () => world.add(school, { members: shoal(8) }),
      (error) => error.code === 'unsupported' && /shared world memory/.test(error.message),
    );
  } finally {
    school[Symbol.dispose]();
  }
});
