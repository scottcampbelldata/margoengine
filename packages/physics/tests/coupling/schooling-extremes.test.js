// LIFE-04 point 5: the documented range of every school setting, stepped at its ends, and a coded refusal outside it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SchoolSolver } from '@margoengine/physics/schooling';
import { PhysicsWorld } from '@margoengine/physics/world';

const origin = [0, 0, 0];
const rate = { num: 60, den: 1 };
const still = (position) => ({ position, velocity: origin });

function shoal(count, spread, speed) {
  let seed = 0x9e3779b9;
  const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 2;
  return Array.from({ length: count }, () => ({
    position: [next() * spread, next() * spread, next() * spread],
    velocity: [next() * speed, next() * speed, next() * speed],
  }));
}

// With no current, the tracking force only moves a velocity toward its target of length cruiseSpeed and drag only
// shrinks it, so no member is ever faster than the larger of its fastest start and the cruise speed.
async function bounded(params, { level = 0, frames = 240 } = {}) {
  const school = await SchoolSolver.load({ level });
  const world = new PhysicsWorld({ rate }).add(school, params);
  const fastest = Math.max(...params.members.map((member) => Math.hypot(...member.velocity)));
  const limit = Math.max(params.cruiseSpeed ?? 1, fastest) * (1 + 1e-12);
  const out = { position: [0, 0, 0], velocity: [0, 0, 0], intent: [0, 0, 0] };
  for (let frame = 0; frame < frames; frame++) {
    world.advance(frame + 1);
    for (let row = 0; row < params.members.length; row++) {
      const { position, velocity, intent } = school.read(row, out);
      assert.ok([...position, ...velocity, ...intent].every(Number.isFinite), 'finite at frame ' + frame);
      assert.ok(Math.hypot(...velocity) <= limit, 'speed ' + Math.hypot(...velocity) + ' within ' + limit);
    }
  }
}

test('LIFE-04 extremes: a school stays finite and gains no speed at each end of its documented range', async () => {
  const strong = (member) => ({ ...member, mass: 1e-9, maxThrust: 1e12, maxLateralAcceleration: Infinity });
  // Every member on one point, at rest: no direction exists between any pair.
  await bounded({ members: Array.from({ length: 32 }, () => still([1, 2, 3])) });
  // The shortest response with the largest thrust on the lightest member: before the one-tick cap each tick
  // overshot the target by dt / response, 1.7e7 times, and the speed passed 1e19 m/s within a frame.
  await bounded({ members: shoal(32, 3, 2).map(strong), responseSeconds: 1e-9, cruiseSpeed: 3 });
  // The densest medium on the largest drag area and the lightest member.
  await bounded({
    members: shoal(32, 3, 2).map((member) => ({ ...strong(member), dragArea: 1e12 })),
    density: 1e12,
  });
  // The fastest clock, the slowest response, the tightest turn limits and zero thrust.
  await bounded({ members: shoal(32, 3, 2).map(strong), responseSeconds: 1e12 }, { level: 7, frames: 4 });
  await bounded({
    members: shoal(32, 3, 2).map((member) => ({ ...member, maxLateralAcceleration: 0, minimumTurnRadius: 1e12 })),
  });
  await bounded({ members: shoal(32, 3, 2).map((member) => ({ ...member, maxThrust: 0 })) });
  // The smallest and the largest zones, one neighbour, a blind cone, and a predator at rest on a member.
  await bounded({ members: shoal(32, 3, 2), repulsionRadius: 0, orientationRadius: 0, attractionRadius: 1e-9 });
  await bounded({
    members: shoal(32, 3, 2),
    repulsionRadius: 1e12,
    orientationRadius: 1e12,
    attractionRadius: 1e12,
    neighbours: 1,
    visionDot: 1,
  });
  const members = shoal(32, 3, 2);
  await bounded({
    members,
    predators: [{ position: members[0].position, velocity: origin }],
    predatorRadius: 1e12,
    predictionSeconds: 1e12,
  });
  // A hundred seconds of a larger school at its defaults.
  await bounded({ members: shoal(256, 8, 1) }, { frames: 6000 });
});

test('LIFE-04 extremes: every setting outside its range is refused with a coded error that names the fix', async () => {
  const member = still(origin);
  const refused = [
    [{ members: [] }, /at least one member/],
    [{ members: [{ position: [0, Number.NaN, 0], velocity: origin }] }, /finite position and velocity/],
    [{ members: [{ ...member, mass: 0 }] }, /mass must be from 1e-9 to 1e12/],
    [{ members: [{ ...member, mass: 1e13 }] }, /mass must be from 1e-9 to 1e12/],
    [{ members: [{ ...member, maxThrust: -1 }] }, /maxThrust must be from 0 to 1e12/],
    [{ members: [{ ...member, dragArea: Infinity }] }, /dragArea must be from 0 to 1e12/],
    [{ members: [{ ...member, maxLateralAcceleration: Number.NaN }] }, /maxLateralAcceleration must be from 0/],
    [{ members: [{ ...member, minimumTurnRadius: -1 }] }, /minimumTurnRadius must be from 0/],
    [{ members: [member], responseSeconds: 0 }, /responseSeconds must be from 1e-9 to 1e12 .*got 0/],
    [{ members: [member], cruiseSpeed: 1e13 }, /cruiseSpeed must be from 0 to 1e12/],
    [{ members: [member], density: -1 }, /density must be from 0 to 1e12/],
    [{ members: [member], attractionRadius: 0 }, /attractionRadius must be from 1e-9 to 1e12/],
    [{ members: [member], repulsionRadius: 3 }, /radii in ascending order/],
    [{ members: [member], visionDot: 2 }, /visionDot to a cosine/],
    [{ members: [member], neighbours: 0 }, /neighbours must be a row count/],
    [{ members: [member], predatorRadius: Number.NaN }, /predatorRadius must be from 0/],
    [{ members: [member], predictionSeconds: -1 }, /predictionSeconds must be from 0/],
    [{ members: [member], cellSize: 0 }, /cellSize must be from 1e-9/],
    [{ members: [member], predators: [{ position: origin }] }, /finite position and velocity/],
    [{ members: [member], flow: {} }, /FlowField sampling and cell contract/],
  ];
  const coded = (pattern) => (error) => {
    assert.equal(error.name, 'MargoError');
    assert.equal(error.code, 'unsupported');
    assert.match(error.message, pattern);
    assert.match(error.message, / See https:\/\/margoengine\.com\/errors#physics-schooling$/);
    return true;
  };
  for (const [params, pattern] of refused) {
    const school = await SchoolSolver.load();
    assert.throws(() => new PhysicsWorld({ rate }).add(school, params), coded(pattern));
  }
  await assert.rejects(SchoolSolver.load({ level: 8 }), coded(/rate level 0–7/));
  await assert.rejects(SchoolSolver.load({ mode: 'boids' }), coded(/mode point-mass or intent/));
  // A member that leaves the range of its cell while running is refused too, not carried on as Infinity.
  const school = await SchoolSolver.load();
  const world = new PhysicsWorld({ rate }).add(school, {
    members: [{ position: [3.4e38, 0, 0], velocity: [3e38, 0, 0], maxThrust: 0 }],
  });
  assert.throws(() => world.advance(1), coded(/outside its numerical range/));
  assert.throws(() => school.read(1), coded(/row must name a configured member/));
});
