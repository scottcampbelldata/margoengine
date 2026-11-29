// LIFE-04 point 4: a school coupled both ways with the neighbours a film puts it with, the water or air it swims in,
// rigid bodies, and LIFE-03 swimmers, with the momentum that crosses each hand-off accounted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadKernel, Physics } from '@margoengine/physics';
import { SwimSolver } from '@margoengine/physics/life';
import { SCHOOL_WAKE_FIELD, SchoolSolver } from '@margoengine/physics/schooling';
import { PhysicsWorld, RigidSolver } from '@margoengine/physics/world';
import { effectBothWays, seekEqualsContinuous } from './harness.js';

const rate = { num: 60, den: 1 };
const zero = [0, 0, 0];

/** A uniform current of water, `u` m/s along +x. */
const current = (u) => ({
  medium: 'water',
  cell: [0, 0, 0],
  sample(_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) {
    out.velocity[0] = u;
    out.velocity[1] = 0;
    out.velocity[2] = 0;
    out.density = 1000;
    out.temperature = 288;
    return out;
  },
});

const fish = (count) =>
  Array.from({ length: count }, (_, i) => ({
    position: [(i % 4) * 0.8, Math.floor(i / 4) * 0.8, 0],
    velocity: [0, 0, 0.5],
    mass: 0.4,
    dragArea: 0.004,
    maxThrust: 2,
  }));

const momentum = (school, members) => {
  const p = [0, 0, 0];
  members.forEach((member, row) => {
    const { velocity } = school.read(row);
    for (let axis = 0; axis < 3; axis++) p[axis] += member.mass * velocity[axis];
  });
  return p;
};

test('LIFE-04 couple: a school in a current puts into the water exactly the momentum its thrust and drag take out', async () => {
  const members = fish(12);
  const school = await SchoolSolver.load({ writeWake: true });
  const world = new PhysicsWorld({ rate, gravity: zero }).add(school, {
    members,
    flow: current(0.6),
    cruiseSpeed: 0.8,
  });
  assert.ok(school.describe().fields.some(({ field, access }) => field === SCHOOL_WAKE_FIELD && access === 'write'));
  const start = momentum(school, members);
  const medium = [0, 0, 0];
  const push = [0, 0, 0];
  for (let frame = 1; frame <= 240; frame++) {
    world.advance(frame);
    school.mediumImpulse(push);
    for (let axis = 0; axis < 3; axis++) medium[axis] += push[axis];
  }
  const end = momentum(school, members);
  // Water to school: the current carries the members downstream (each holds its cruise through the water).
  const drift = members.reduce((sum, _, row) => sum + school.read(row).position[0], 0) / members.length;
  assert.ok(drift > 0.6 * 4 * 0.5, `the members drift ${drift} m with a 0.6 m/s current over 4 s`);
  // School to water: the medium takes minus the members' momentum change, to rounding of a few f64 ulps a tick.
  const scale = members.reduce((sum, m) => sum + m.mass, 0) * 2;
  for (let axis = 0; axis < 3; axis++) {
    const residual = end[axis] - start[axis] + medium[axis];
    assert.ok(Math.abs(residual) <= 240 * 16 * Number.EPSILON * scale, `axis ${axis} residual ${residual}`);
  }
  assert.ok(Math.hypot(...medium) > 0.01, `the school pushes the water as it turns and accelerates (${medium})`);
});

/** A world with a 10 kg sphere body sailing at 2 m/s along +z into a school at rest in still water. */
async function bodyWorld({ touch = true, members = fish(4) } = {}) {
  await loadKernel();
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
  const ball = physics.addBody(null, {
    position: [1.2, 0.4, -3],
    linearVelocity: [0, 0, 2],
    colliders: { shape: 'sphere', radius: 1, mass: 10 },
  });
  const school = await SchoolSolver.load({ readBodies: true, writeWake: true });
  const world = new PhysicsWorld({ rate, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(school, {
      members: members.map((m) => ({ ...m, velocity: [0, 0, 0] })),
      cruiseSpeed: 0,
      density: 1000,
      obstacles: touch ? [{ body: ball.row, radius: 1 }] : [],
    })
    .couple(['school', 'rigid'], 'staggered');
  world.made = { ball, school, members };
  return world;
}

test('LIFE-04 couple: a body ploughing through a school shoves the members and is slowed by them, momentum kept', async () => {
  const worlds = new Map();
  for (const side of [-1, 0, 1]) worlds.set(side, await bodyWorld({ touch: side !== -1 }));
  // Body to school: a member in the body's path is pushed; school to body: the body is slowed.
  effectBothWays(
    (side) => worlds.get(side) ?? worlds.get(0),
    (world, side) => (side === 0 ? world.made.school.read(1).position[2] : world.made.ball.linearVelocity[2]),
    { frames: 120 },
  );
  // The whole exchange, members + body + water, from the start until the members are clear of the body.
  const world = await bodyWorld();
  const { ball, school, members } = world.made;
  const medium = [0, 0, 0];
  const push = [0, 0, 0];
  const frames = 360;
  for (let frame = 1; frame <= frames; frame++) {
    world.advance(frame);
    school.mediumImpulse(push);
    for (let axis = 0; axis < 3; axis++) medium[axis] += push[axis];
  }
  const p = momentum(school, members);
  assert.ok(ball.linearVelocity[2] < 1.9, `the body slows to ${ball.linearVelocity[2]} m/s`);
  const total = p[2] + 10 * ball.linearVelocity[2] + medium[2];
  // The body's velocity is f32: each of its steps rounds its momentum by at most 2^-24 of 20 N s, the rest is f64.
  const bound = frames * 20 * 2 ** -24 + 1e-9;
  assert.ok(Math.abs(total - 20) <= bound, `momentum ${total} N s against 20 (bound ${bound})`);
  for (let row = 0; row < members.length; row++) {
    const { position } = school.read(row);
    const c = ball.position;
    assert.ok(
      Math.hypot(position[0] - c[0], position[1] - c[1], position[2] - c[2]) >= 1 - 1e-6,
      'no member is left inside the body',
    );
  }
});

test('LIFE-04 couple: members turn away from a body before they reach it, and the coupled pair replays', async () => {
  const members = [
    {
      position: [0, 0, -4],
      velocity: [0, 0, 1],
      mass: 0.4,
      dragArea: 0.004,
      maxThrust: 2,
    },
  ];
  await loadKernel();
  const pool = await Promise.all(Array.from({ length: 6 }, () => SchoolSolver.load({ readBodies: true })));
  const make = (obstacles, fps = rate) => {
    const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 60 });
    const rock = physics.addBody(null, {
      position: [0.2, 0, 0],
      colliders: { shape: 'sphere', radius: 1, mass: 50 },
    });
    const school = pool.shift();
    const world = new PhysicsWorld({ rate: fps, gravity: zero })
      .add(new RigidSolver(), { physics })
      .add(school, {
        members,
        density: 1000,
        obstacles: obstacles ? [{ body: rock.row, radius: 1, margin: 1.5 }] : [],
      })
      .couple(['school', 'rigid'], 'staggered');
    return { world, school };
  };
  const blind = make(false);
  blind.world.advance(300);
  // The blind member swims straight through the rock's place; the steering one never touches it.
  let nearest = Infinity;
  const watched = make(true);
  for (let frame = 1; frame <= 300; frame++) {
    watched.world.advance(frame);
    const [x, y, z] = watched.school.read(0).position;
    nearest = Math.min(nearest, Math.hypot(x - 0.2, y, z));
  }
  assert.ok(nearest > 1.1, `the steering member keeps ${nearest} m from the rock centre, outside its 1 m radius`);
  assert.notDeepEqual(watched.school.read(0).position, blind.school.read(0).position);
  seekEqualsContinuous(() => make(true, { num: 24, den: 1 }).world);
});

test('LIFE-04 couple: real LIFE-03 swimmers steer by the school and the school by them; intent carries no momentum', async () => {
  const density = 1025;
  const mass = (density * Math.PI * 0.2 * 0.2) / 6;
  const tail = { amplitude: 0.08, span: 0.16, wavelength: 0.85 };
  const body = (position, velocity) => ({
    position,
    velocity,
    mass,
    length: 1,
    width: 0.2,
    height: 0.2,
    tail,
  });
  const make = async (side) => {
    const [swim, school] = await Promise.all([
      SwimSolver.load({ readSchoolIntent: side !== 1 }),
      SchoolSolver.load({ mode: 'intent' }),
    ]);
    // Side 1 starts the second fish faster, which only the school can hand on to the first.
    const fish = [body([0, -1, 0], [0.3, 0, 0.1]), body([0, -1, 1.2], [0, 0, side === 0 ? 0.6 : 0.2])];
    const world = new PhysicsWorld({ rate }).add(swim, { bodies: fish }).add(school, {
      members: fish,
      cruiseSpeed: 0.8,
      orientationRadius: 2,
      attractionRadius: 6,
    });
    world.couple(['school', 'swim'], 'staggered');
    world.made = { swim, school };
    return world;
  };
  // School to swimmer: with the intent read the fish turns to the school's heading; swimmer to school: a faster
  // neighbour changes the intent the school writes.
  const led = await make(-1);
  const free = await make(1);
  led.advance(120);
  free.advance(120);
  const heading = (w) => {
    const v = w.made.swim.read(0).velocity;
    return v[2] / Math.hypot(v[0], v[1], v[2]);
  };
  assert.ok(
    heading(led) > heading(free),
    `the schooled fish heads ${heading(led)} along the school, alone ${heading(free)}`,
  );
  const quick = await make(0);
  quick.advance(120);
  assert.notDeepEqual(quick.made.school.read(0).intent, led.made.school.read(0).intent);
  // An intent is a command, not a load: the school declares no impulse or force field in intent mode, so the water
  // and the swimmers keep the whole momentum budget (LIFE-03's wake and passive drag ports carry it).
  for (const { field, access } of led.made.school.describe().fields)
    assert.ok(access !== 'accumulate' && field.unit !== 'N s', `${field.name} carries no momentum`);
});
