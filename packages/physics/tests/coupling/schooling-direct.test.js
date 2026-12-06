// LIFE-04 point 7: directing a school for film. Seeded noise, placed events and the instance matrix, each steering the
// intent only, so the locomotion limits still hold and every run replays.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SchoolSolver } from '@margoengine/physics/schooling';
import { PhysicsWorld } from '@margoengine/physics/world';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const rate = { num: 60, den: 1 };

// A loose shoal cruising along +z, placed by a fixed generator.
function shoal(count, spread = 3) {
  let seed = 0x1234abcd;
  const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 2;
  return Array.from({ length: count }, () => ({
    position: [next() * spread, next() * spread, next() * spread],
    velocity: [0.1 * next(), 0.1 * next(), 1],
  }));
}

async function world(params, options = {}, fps = rate) {
  const school = await SchoolSolver.load();
  return { school, world: new PhysicsWorld({ rate: fps, ...options }).add(school, params) };
}

function meanDistance(school, count, to) {
  let sum = 0;
  for (let row = 0; row < count; row++) {
    const { position } = school.read(row);
    sum += Math.hypot(position[0] - to[0], position[1] - to[1], position[2] - to[2]);
  }
  return sum / count;
}

test('LIFE-04 direct: a seed with no noise and no events leaves a school bit for bit as it was', async () => {
  const members = shoal(64);
  const plain = await world({ members });
  const seeded = await world({ members, seed: 7, noise: 0, events: [] });
  // An event that has not started yet changes nothing either.
  const waiting = await world({ members, events: [{ time: 5, position: [0, 0, 0], radius: 50 }] });
  for (const each of [plain, seeded, waiting]) each.world.advance(60);
  assert.equal(seeded.world.hash(), plain.world.hash());
  assert.equal(waiting.world.hash(), plain.world.hash());
});

test('LIFE-04 direct: noise deflects each heading by a Gaussian of the set deviation on each tangent axis', async () => {
  // 4,096 members 10 m apart sense nobody (the sensing radius is 1 m) and cannot accelerate, so each one's intent is
  // its own heading (+z), deflected once. Deflection angle squared is exponential with mean 2 sigma^2 and standard
  // deviation 2 sigma^2, so the mean of N lies within 2 sigma^2 (1 +- 4 / sqrt(N)) at four standard errors; each
  // tangent component has mean 0 and deviation sigma, so its mean lies within 4 sigma / sqrt(N).
  const N = 4096;
  const sigma = 0.05; // Couzin et al. (2002)
  const members = Array.from({ length: N }, (_, i) => ({
    position: [(i % 16) * 10, ((i >> 4) % 16) * 10, (i >> 8) * 10],
    velocity: [0, 0, 1],
    maxThrust: 0,
  }));
  const params = { members, attractionRadius: 1, orientationRadius: 0.5, repulsionRadius: 0.25, noise: sigma };
  const run = async (seed, worldSeed) => {
    const { school, world: w } = await world({ ...params, seed }, worldSeed === undefined ? {} : { seed: worldSeed });
    w.advance(1);
    return members.map((_, row) => [...school.read(row).intent]);
  };
  const intents = await run(11);
  let square = 0;
  let x = 0;
  let y = 0;
  for (const d of intents) {
    assert.ok(Math.abs(Math.hypot(...d) - 1) <= 1e-12, 'a deflected direction keeps unit length');
    square += Math.atan2(Math.hypot(d[0], d[1]), d[2]) ** 2;
    x += d[0];
    y += d[1];
  }
  const mean = square / N;
  assert.ok(Math.abs(mean - 2 * sigma ** 2) <= (2 * sigma ** 2 * 4) / Math.sqrt(N), 'mean square angle ' + mean);
  assert.ok(Math.abs(x / N) <= (4 * sigma) / Math.sqrt(N), 'mean x deflection ' + x / N);
  assert.ok(Math.abs(y / N) <= (4 * sigma) / Math.sqrt(N), 'mean y deflection ' + y / N);
  assert.deepEqual(await run(11), intents, 'the same seed draws the same deflections');
  assert.notDeepEqual(await run(12), intents, 'another seed draws others');
  // With no seed of its own a school takes the world's.
  assert.deepEqual(await run(undefined, 11), intents);
});

const directed = (members) => ({
  members,
  noise: 0.05,
  seed: 3,
  events: [
    { time: 0.25, duration: 1, position: [4, 0, 2], radius: 30, weight: 2 },
    { time: 0.5, duration: 0.25, position: [0, 0, 0.5], radius: 4, weight: -3 },
  ],
});

test('LIFE-04 direct: a noisy, directed school replays at 24, 30 and 60 fps and through snapshot restore', async () => {
  const members = shoal(32);
  const worlds = await Promise.all(
    Array.from({ length: 5 }, (_, i) => world(directed(members), {}, { num: i < 3 ? [24, 30, 60][i] : 24, den: 1 })),
  );
  const byRate = new Map(worlds.slice(0, 3).map((each, i) => [[24, 30, 60][i], each.world]));
  frameRateIndependent((fps) => byRate.get(fps.num), { seconds: 2 });
  const rest = worlds.slice(3).map((each) => each.world);
  seekEqualsContinuous(() => rest.shift());
});

test('LIFE-04 direct: a placed target draws the school and a startle spreads it, within the locomotion limits', async () => {
  const count = 64;
  const members = shoal(count);
  const target = [8, 0, 3];
  const event = { time: 0.5, duration: 2, position: target, radius: 40, weight: 2 };
  const plain = await world({ members });
  const drawn = await world({ members, events: [event] });
  plain.world.advance(30);
  drawn.world.advance(30);
  assert.equal(drawn.world.hash(), plain.world.hash(), 'nothing changes before the event starts at 0.5 s');
  const before = meanDistance(drawn.school, count, target);
  const fastest = Math.max(...members.map((member) => Math.hypot(...member.velocity)));
  for (let frame = 31; frame <= 150; frame++) {
    drawn.world.advance(frame);
    for (let row = 0; row < count; row++)
      assert.ok(Math.hypot(...drawn.school.read(row).velocity) <= fastest * (1 + 1e-12), 'no member gains speed');
  }
  plain.world.advance(150);
  const after = meanDistance(drawn.school, count, target);
  assert.ok(after < before, 'the school closed on the target: ' + after + ' from ' + before);
  assert.ok(after < meanDistance(plain.school, count, target), 'and is nearer than the undirected school');

  // A startle at the centre of the shoal: the members move apart faster than the undirected school does.
  const centre = [0, 0, 0.5];
  const startled = await world({
    members,
    events: [{ time: 0, duration: 1, position: centre, radius: 6, weight: -4 }],
  });
  const calm = await world({ members });
  startled.world.advance(60);
  calm.world.advance(60);
  const moved = [0, 0, 1.5];
  assert.ok(meanDistance(startled.school, count, moved) > meanDistance(calm.school, count, moved));
});

test('LIFE-04 direct: noise, seed and events outside their range are refused with a coded error', async () => {
  const members = shoal(2);
  const event = { time: 0, position: [0, 0, 0], radius: 1 };
  const bad = [
    { noise: -0.1 },
    { noise: 4 },
    { noise: NaN },
    { seed: 1.5 },
    { seed: -1 },
    { seed: 2 ** 32 },
    { events: {} },
    { events: [{ ...event, radius: 0 }] },
    { events: [{ ...event, time: -1 }] },
    { events: [{ ...event, duration: 0 }] },
    { events: [{ ...event, weight: Infinity }] },
    { events: [{ ...event, position: [0, NaN, 0] }] },
    { events: [{ ...event, position: [0, 0] }] },
  ];
  for (const params of bad) {
    const school = await SchoolSolver.load();
    assert.throws(
      () => new PhysicsWorld({ rate }).add(school, { members, ...params }),
      (error) => error.code === 'unsupported' && /errors#physics-schooling/.test(error.message),
      JSON.stringify(params),
    );
  }
});

test('LIFE-04 direct: the instance matrix is a rotation with +Z along the velocity, at the member position', async () => {
  const members = [
    { position: [1, 2, 3], velocity: [0, 0, 2] },
    { position: [-4, 5, 6], velocity: [0, 3, 0] },
    { position: [7, -8, 9], velocity: [1, -2, 0.5] },
    { position: [0, 0, 0], velocity: [0, 0, 0] },
  ];
  const { school } = await world({ members });
  assert.deepEqual([...school.matrix(0)], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
  assert.deepEqual([...school.matrix(3)], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'at rest: identity');
  for (const [row, member] of members.slice(0, 3).entries()) {
    const m = school.matrix(row, new Array(16));
    const [r, u, f] = [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11)];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const speed = Math.hypot(...member.velocity);
    for (const [a, b, want] of [
      [r, r, 1],
      [u, u, 1],
      [f, f, 1],
      [r, u, 0],
      [r, f, 0],
      [u, f, 0],
    ])
      assert.ok(Math.abs(dot(a, b) - want) <= 1e-12, 'orthonormal, row ' + row);
    assert.ok(Math.abs(dot(f, member.velocity) - speed) <= 1e-12 * speed, 'forward is the heading');
    // Right-handed: right x up = forward.
    assert.ok(Math.abs(r[0] * u[1] - r[1] * u[0] - f[2]) <= 1e-12);
    assert.deepEqual(m.slice(12), [...member.position, 1]);
  }
});

test('LIFE-04 direct: poses feed engine.writePoses, turning a model nose onto each heading', async () => {
  const members = [
    { position: [1, 2, 3], velocity: [0, 0, 2] },
    { position: [-4, 5, 6], velocity: [0, 3, 0] },
    { position: [7, -8, 9], velocity: [1, -2, 0.5] },
    { position: [0, 1, 0], velocity: [-3, 0, -0.1] },
  ];
  const { school } = await world({ members });
  // Rotates v by the unit quaternion q (x y z w): v + 2 w (u x v) + 2 u x (u x v).
  const rotate = (q, v) => {
    const [x, y, z, w] = q;
    const c = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]];
    const cc = [y * c[2] - z * c[1], z * c[0] - x * c[2], x * c[1] - y * c[0]];
    return v.map((value, i) => value + 2 * w * c[i] + 2 * cc[i]);
  };
  // A model whose nose is -X and back +Y, as the coral garden's fish.
  for (const [model, nose] of [
    [
      [0, 0, 0, 1],
      [0, 0, 1],
    ],
    [
      [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      [-1, 0, 0],
    ],
  ]) {
    const poses = school.poses(new Array(members.length * 7), model);
    for (const [row, member] of members.entries()) {
      const q = poses.slice(row * 7 + 3, row * 7 + 7);
      assert.ok(Math.abs(Math.hypot(...q) - 1) <= 1e-12, 'unit quaternion, row ' + row);
      assert.deepEqual(poses.slice(row * 7, row * 7 + 3), member.position);
      const m = school.matrix(row, new Array(16));
      const heading = rotate(q, nose);
      // The model's back is the inverse of `model` applied to +Y; the pose turns it onto the matrix's up.
      const back = rotate(q, rotate([-model[0], -model[1], -model[2], model[3]], [0, 1, 0]));
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs(heading[i] - m[8 + i]) <= 1e-12, 'nose along the heading, row ' + row);
        assert.ok(Math.abs(back[i] - m[4 + i]) <= 1e-12, 'back along the matrix up, row ' + row);
      }
    }
  }
  assert.throws(
    () => school.poses(undefined, [0, 0, 0, 2]),
    (error) => error.code === 'unsupported',
  );
  assert.throws(
    () => school.poses(new Float32Array(7)),
    (error) => error.code === 'unsupported',
  );
});
