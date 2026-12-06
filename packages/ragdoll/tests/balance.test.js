// @margoengine/ragdoll/balance: a powered ragdoll on the real Knight rig, on a floor in a stepping solver world, pushed by
// setting the upper body moving. The controller is an assist, and these tests read what it gave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ragdoll } from '../dist/index.js';
import { addRagdollBalance } from '../dist/balance.js';
import { fitRagdollShapes } from '../dist/hulls.js';
import { addRagdollMotors } from '../dist/powered.js';
import { humanoidProfile, ragdollOptions } from '../dist/profile.js';
import { conjugateQuaternion, multiplyQuaternions, rotateByQuaternion as rotate } from '@margoengine/math/quat';
import { realRig } from './rig.js';
import { bones, figure, figures, kin, roundDifferently, seedSan } from './figures.js';

const rtest = (name, fn) => test(name, { timeout: 60_000 }, fn);
async function standing({ balance = true, rounding, ...options } = {}) {
  const rig = await realRig('kaykit/adventurers/characters/Knight.glb');
  rig.frames(1);
  const ragdoll = Ragdoll.attach(
    rig.physics,
    ragdollOptions(humanoidProfile(rig.model.nodes, { bones: bones(rig), mass: 30 }), rig.model.nodes),
  );
  fitRagdollShapes(ragdoll, rig.model);
  if (rounding) roundDifferently(ragdoll, rounding.ulps, rounding.seed);
  const motors = addRagdollMotors(ragdoll, { frequency: 8 }),
    feet = [rig.node('foot.l'), rig.node('foot.r')],
    keeper = balance ? addRagdollBalance(ragdoll, motors, { feet, ...options }) : null,
    hips = ragdoll.bones[0].body,
    height = hips.position[1],
    upper = ragdoll.bones.filter((part) => !/leg|foot|toes/.test(part.node.name));
  ragdoll.activate();
  const push = (x, z) => {
    for (const { body } of upper) {
      const v = body.linearVelocity;
      body.setLinearVelocity([v[0] + x, v[1], v[2] + z]);
    }
  };
  return { rig, ragdoll, motors, keeper, hips, height, push, feet };
}

rtest(
  'without it the character folds up; with it the same character settles, stands and takes no more steps',
  async () => {
    const limp = await standing({ balance: false });
    limp.rig.frames(180);
    // On the earlier solver the ankles rolled over under the standing weight and the hips sank to 0.74 of their height. A straight pose needs
    // about no ankle torque, a rod on a spherical or a cone motor sags by the closed form m g L / 2k, and the kernel's motors hold
    // the pose (docs/limits.md, Ragdoll balance): the character stands on its motors and what it still lacks is the balance
    // that catches a push.
    assert.ok(
      limp.hips.position[1] > limp.height * 0.95,
      `motors alone hold the pose (${limp.hips.position[1]} of ${limp.height})`,
    );
    limp.rig.dispose();

    const { rig, keeper, hips, height } = await standing();
    // Letting go of a straight-legged pose sags and takes a few steps (docs/limits.md); after that nothing moves.
    rig.frames(120);
    const start = [...hips.position],
      settled = keeper.steps;
    rig.frames(240);
    assert.equal(keeper.state, 'standing');
    assert.ok(hips.position[1] > height * 0.8, `standing (${hips.position[1]} of ${height})`);
    assert.ok(keeper.tilt < 0.15, `upright (${keeper.tilt} rad)`);
    assert.ok(Math.hypot(hips.position[0] - start[0], hips.position[2] - start[2]) < 0.1, 'and stays where it was');
    assert.equal(keeper.steps, settled, 'no step unasked');
    rig.dispose();
  },
);

rtest('the floor supports the full ragdoll weight through its feet after push recovery', async (t) => {
  const { rig, ragdoll, keeper, push, feet } = await standing({ carry: 0 });
  const { physics } = rig;
  try {
    const floor = physics.getColliders().find((collider) => collider.body.type === 'fixed');
    assert.ok(floor, 'the world has a floor collider');
    const footBodies = new Set(feet.map((node) => ragdoll.part(node).body));
    const footImpulses = new Map(Array.from(footBodies, (foot) => [foot, 0]));
    const weight = ragdoll.bones.reduce((sum, { body }) => sum + body.mass, 0) * -physics.gravity[1];
    const sampleSteps = 60;
    const timestep = physics.fixedTimestep;
    rig.frames(180);
    const stepsBefore = keeper.steps;
    push(0, 1);
    rig.frames(240);
    assert.ok(keeper.steps > stepsBefore, 'the ragdoll steps to recover');
    assert.equal(keeper.state, 'standing');
    assert.equal(keeper.carried, 0, 'no external balance assist');
    const off = physics.on('contactforce', ({ colliderA, colliderB, bodyA, bodyB, impulse }) => {
      const other = colliderA === floor ? bodyB : colliderB === floor ? bodyA : null;
      if (footBodies.has(other)) footImpulses.set(other, footImpulses.get(other) + impulse);
    });
    try {
      rig.frames(sampleSteps, timestep);
    } finally {
      off();
    }
    const loads = [...footImpulses.values()];
    const reaction = loads.reduce((sum, load) => sum + load, 0) / (sampleSteps * timestep);
    assert.ok(
      loads.every((load) => load > 0),
      'both feet carry weight',
    );
    assert.ok(Math.abs(reaction - weight) < 0.02 * weight, reaction + ' N reaction for ' + weight + ' N weight');
    t.diagnostic('Floor reaction ' + reaction.toFixed(2) + ' N for ' + weight.toFixed(2) + ' N body weight');
  } finally {
    rig.dispose();
  }
});

// A motor holds a limb against its weight from where the limb's mass lies. As a rod along each bone, Knight's neck reckoned
// 0.0028 kg m2 against 0.96, its cap lost to the weight of the head, and the head fell to its cone limit.
for (const name of ['Knight', 'Barbarian', 'Ranger', 'Rogue', 'Mage'])
  test(`${name}'s motors hold up its head with no balance to help`, { timeout: 60_000 }, async () => {
    const [path, map, mass] = kin(name),
      rig = await realRig(path);
    rig.frames(1);
    const nodes = map(rig),
      ragdoll = Ragdoll.attach(
        rig.physics,
        ragdollOptions(humanoidProfile(rig.model.nodes, { bones: nodes, mass }), rig.model.nodes),
      );
    fitRagdollShapes(ragdoll, rig.model);
    addRagdollMotors(ragdoll, { frequency: 8 });
    ragdoll.activate();
    const head = ragdoll.part(nodes.head),
      neck = ragdoll.bones[head.parent],
      turn = () => multiplyQuaternions(conjugateQuaternion(neck.body.rotation), head.body.rotation),
      start = turn();
    rig.frames(60);
    const change = multiplyQuaternions(turn(), conjugateQuaternion(start)),
      angle = 2 * Math.acos(Math.min(1, Math.abs(change[3])));
    assert.ok(angle < 0.02, `the head turned ${angle} rad`);
    rig.dispose();
  });

// A character that settles settles whatever the rounding of its hull points: it stands where it stood, at the height it was
// asked for, on its own legs, with no step after the first second. The command is stance 0.97 of the height over the feet.
const HELD_HEIGHT = 0.398;
for (const ulps of [1, 4, 16])
  test(`it settles on its own legs with its hull points ${ulps} rounding steps off`, { timeout: 300_000 }, async () => {
    const failures = [];
    for (let seed = 1; seed <= 8; seed++) {
      const { rig, ragdoll, keeper, hips } = await standing({ rounding: { ulps, seed } }),
        fail = (what) => failures.push(`seed ${seed}: ${what}`);
      let steps = 0,
        settled,
        drift = 0,
        off = 0,
        carried = 0;
      for (let frame = 1; frame <= 360; frame++) {
        rig.frames(1);
        if (frame === 60) {
          settled = [...hips.position];
          steps = keeper.steps;
        }
        if (settled) drift = Math.max(drift, Math.hypot(hips.position[0] - settled[0], hips.position[2] - settled[2]));
        if (frame >= 120) off = Math.max(off, Math.abs(hips.position[1] - HELD_HEIGHT));
        carried = Math.max(carried, keeper.carried);
      }
      let mass = 0;
      const speed = [0, 0, 0];
      for (const { body } of ragdoll.bones) {
        mass += body.mass;
        body.linearVelocity.forEach((v, k) => (speed[k] += v * body.mass));
      }
      const still = Math.hypot(...speed) / mass;
      if (keeper.steps !== steps) fail(`${keeper.steps - steps} steps after frame 60`);
      if (drift >= 0.05) fail(`hips drifted ${drift} m`);
      if (off >= 0.02) fail(`hips ${off} m off the height asked for`);
      if (still >= 0.02) fail(`centre of mass at ${still} m/s`);
      if (carried !== 0) fail(`an outside force carried ${carried} of its weight`);
      rig.dispose();
    }
    assert.deepEqual(failures, []);
  });

// Knight's bounds as shares of the hip height, so a bigger figure is held to the same standing: 0.05 m and 0.02 m on 0.406 m.
// Feet that stand stay where they stand: a solver motor on a knee slid them 0.045 m in five seconds on RiggedFigure and 0.007 m
// on Seed-san and Mage, with a body otherwise at rest and friction nowhere near its limit.
const FOOT_SLIDE = 0.002;
// Hips that stand stay over those feet, within 0.5 percent of their height. A stance knee's torque is capped by the body's
// weight on the leg's shorter lever: capped by the limb's own inertia instead, Mage's knee ran short of what it carries and its
// hips wandered 0.0038 m where they read 0.0005, with every other bound still met.
const HIPS_DRIFT = 0.005;
for (const [name, entry] of Object.entries(figures))
  test(`${name} settles on its own legs, whatever the rounding of its hull points`, { timeout: 300_000 }, async () => {
    const failures = [];
    for (const ulps of [1, 4, 16])
      for (let seed = 1; seed <= 8; seed++) {
        const { rig, ragdoll, keeper, hips, feet } = await figure(entry, { ulps, seed }),
          size = hips.position[1],
          fail = (what) => failures.push(`${ulps} steps, seed ${seed}: ${what}`);
        let steps = 0,
          settled,
          stood,
          drift = 0,
          slide = 0;
        const heights = [];
        for (let frame = 1; frame <= 360; frame++) {
          rig.frames(1);
          if (frame === 60) {
            settled = [...hips.position];
            stood = feet.map((foot) => [...foot.position]);
            steps = keeper.steps;
          }
          if (settled) {
            drift = Math.max(drift, Math.hypot(hips.position[0] - settled[0], hips.position[2] - settled[2]));
            feet.forEach(
              ({ position }, i) =>
                (slide = Math.max(slide, Math.hypot(position[0] - stood[i][0], position[2] - stood[i][2]))),
            );
          }
          if (frame >= 120) heights.push(hips.position[1]);
        }
        const speed = [0, 0, 0];
        let mass = 0;
        for (const { body } of ragdoll.bones) {
          mass += body.mass;
          body.linearVelocity.forEach((v, k) => (speed[k] += v * body.mass));
        }
        const still = Math.hypot(...speed) / mass;
        if (keeper.state === 'fallen') fail('it fell');
        if (keeper.steps !== steps) fail(`${keeper.steps - steps} steps after frame 60`);
        if (drift >= HIPS_DRIFT * size) fail(`hips drifted ${drift} m`);
        if (slide >= FOOT_SLIDE) fail(`a foot slid ${slide} m`);
        if (Math.max(...heights) - Math.min(...heights) >= (0.02 / 0.406) * size)
          fail('its hips did not hold their height');
        if (still >= 0.02) fail(`centre of mass at ${still} m/s`);
        if (keeper.carried !== 0) fail('an outside force carried it');
        rig.dispose();
      }
    assert.deepEqual(failures, []);
  });

// The torques go through the solver's passes as forces. As impulses before the first pass, 16 passes crept every figure
// at about 0.03 m/s where 10 held, and RiggedFigure and Seed-san fell: more solver work must never read worse.
async function creep(entry, passes, rounding) {
  const { rig, ragdoll, keeper, hips } = await figure(entry, rounding, passes),
    size = hips.position[1];
  rig.frames(60);
  const start = [...hips.position],
    steps = keeper.steps;
  rig.frames(300);
  const drift = Math.hypot(hips.position[0] - start[0], hips.position[2] - start[2]),
    mass = ragdoll.bones.reduce((sum, { body }) => sum + body.mass, 0),
    momentum = [0, 0, 0];
  for (const { body } of ragdoll.bones) body.linearVelocity.forEach((v, k) => (momentum[k] += v * body.mass));
  const read = { drift, size, speed: Math.hypot(...momentum) / mass, state: keeper.state, late: keeper.steps - steps };
  rig.dispose();
  return read;
}
for (const [name, entry] of Object.entries({ Knight: kin('Knight'), ...figures }))
  test(`${name} at 16 solver passes reads no worse than at 10`, { timeout: 120_000 }, async () => {
    for (const seed of [1, 2, 3]) {
      const rounding = { ulps: 4, seed },
        ten = await creep(entry, 10, rounding),
        sixteen = await creep(entry, 16, rounding);
      assert.equal(sixteen.state, 'standing', `seed ${seed} stands`);
      assert.equal(sixteen.late, 0, `seed ${seed} takes no late step`);
      assert.ok(sixteen.speed < 0.02, `seed ${seed} is still (${sixteen.speed} m/s)`);
      // Under a millimetre the two are the same: rounding picks which reads smaller.
      assert.ok(
        sixteen.drift <= Math.max(ten.drift, 0.001),
        `seed ${seed} drifts ${sixteen.drift} m at 16, ${ten.drift} m at 10`,
      );
    }
  });

// The controller reads how the hips moved from where they went. What a body reports at the end of a step is what the solver's
// last pass left: Seed-san's hips reported 0.02 m/s one way while moving 0.008 m/s the other, and at 10 passes the height's
// spring rang on that at half the frame rate, 0.026 m/s, for as long as it stood.
test('Seed-san stands quiet at 10 solver passes, whatever the rounding of its hull points', {
  timeout: 120_000,
}, async () => {
  const failures = [];
  for (const ulps of [1, 4, 16])
    for (let seed = 1; seed <= 8; seed++) {
      const { rig, ragdoll } = await figure(seedSan, { ulps, seed }, 10),
        mass = ragdoll.bones.reduce((sum, { body }) => sum + body.mass, 0);
      let most = 0;
      rig.frames(300);
      for (let frame = 0; frame < 60; frame++) {
        rig.frames(1);
        const momentum = [0, 0, 0];
        for (const { body } of ragdoll.bones) body.linearVelocity.forEach((v, k) => (momentum[k] += v * body.mass));
        most = Math.max(most, Math.hypot(...momentum) / mass);
      }
      if (most >= 0.005) failures.push(`${ulps} steps, seed ${seed}: ${most} m/s`);
      rig.dispose();
    }
  assert.deepEqual(failures, []);
});

// What steadies the solver reckons with rods, while the motors' gains come from where the mass lies. The same added inertia from
// the true figure shook RiggedFigure at 0.009 m/s at 20 passes, on 85 of 96 roundings, where rods read 0.0007.
test('RiggedFigure stands quiet at 20 solver passes, whatever the rounding of its hull points', {
  timeout: 120_000,
}, async () => {
  const failures = [];
  for (const ulps of [1, 4, 16])
    for (let seed = 1; seed <= 8; seed++) {
      const { rig, ragdoll } = await figure(figures.RiggedFigure, { ulps, seed }, 20);
      rig.frames(240);
      let was = ragdoll.bones.map(({ body }) => [...body.position]),
        most = 0;
      for (let frame = 0; frame < 120; frame++) {
        rig.frames(1);
        const now = ragdoll.bones.map(({ body }) => [...body.position]);
        now.forEach(
          (at, i) => (most = Math.max(most, Math.hypot(at[0] - was[i][0], at[1] - was[i][1], at[2] - was[i][2]) * 60)),
        );
        was = now;
      }
      if (most >= 0.005) failures.push(`${ulps} steps, seed ${seed}: a bone at ${most} m/s`);
      rig.dispose();
    }
  assert.deepEqual(failures, []);
});

// A contact keeps four points for the solver. A fitted boot's sole has many, a few millimetres apart in height, and which
// four were kept changed with the slightest turn: the foot dropped on a point left out and the body shook.
rtest(
  'a foot stands on a flat sole of four corners, every one of them in the solver, and dispose puts its hull back',
  async () => {
    const { rig, ragdoll, keeper, feet } = await standing(),
      parts = feet.map((foot) => ragdoll.part(foot));
    for (const part of parts) {
      const heights = [];
      for (let i = 0; i < part.shape.points.length; i += 3) {
        const at = [part.shape.points[i], part.shape.points[i + 1], part.shape.points[i + 2]];
        heights.push(rotate(at, part.body.rotation)[1]);
      }
      const lowest = Math.min(...heights);
      assert.equal(heights.filter((height) => height < lowest + 1e-5).length, 4, 'four corners on one plane');
    }
    rig.frames(120);
    for (const part of parts) {
      const corners = new Set(
        rig.physics.contactPoints(part.body).map(([x, , z]) => `${x.toFixed(3)} ${z.toFixed(3)}`),
      );
      assert.equal(corners.size, 4, 'and the solver has all four');
    }
    keeper.dispose();
    rig.dispose();

    const plain = await standing({ balance: false }),
      fitted = plain.ragdoll.part(plain.feet[0]).shape;
    plain.rig.dispose();
    const again = await standing(),
      foot = again.ragdoll.part(again.feet[0]);
    again.keeper.dispose();
    assert.deepEqual([...foot.shape.points], [...fitted.points], 'dispose gives the fitted hull back');
    again.rig.dispose();
  },
);

rtest(
  'it holds its torques as forces: they leave with dispose and with a bone gone kinematic, and leave a force of yours alone',
  async () => {
    const { rig, ragdoll, keeper, feet } = await standing(),
      foot = ragdoll.part(feet[0]).body,
      torque = () => Math.hypot(...foot.appliedTorque);
    rig.frames(120);
    assert.ok(torque() > 0, 'the ankle holds a torque while it stands');
    foot.addForce([3, 0, 0]);
    rig.frames(2);
    keeper.dispose();
    assert.equal(torque() < 1e-4, true, `dispose takes the torque off (${torque()} N m)`);
    assert.ok(Math.abs(foot.appliedForce[0] - 3) < 1e-4, 'and leaves the force of yours');
    rig.dispose();

    const second = await standing(),
      body = second.ragdoll.part(second.feet[0]).body;
    second.rig.frames(120);
    second.ragdoll.deactivate(0);
    second.rig.frames(2);
    second.keeper.dispose();
    second.ragdoll.activate();
    assert.ok(Math.hypot(...body.appliedTorque) < 1e-4, 'nothing is left to come back with the body');
    second.rig.dispose();
  },
);

rtest('what it adds to the solver stays on the character and goes with dispose', async () => {
  const plain = await standing({ balance: false }),
    foot = (ragdoll) => ragdoll.bones.find((part) => part.node.name === 'foot.l').body,
    inertia = (body) => body.principalInertia[0];
  plain.rig.frames(1);
  const alone = inertia(foot(plain.ragdoll));
  plain.rig.dispose();
  const { rig, ragdoll, keeper } = await standing(),
    passes = rig.physics.solverIterations,
    // The world gathers contact forces only while someone listens (KB2208: the controller reads each foot's load).
    listening = (type) => rig.physics.listeners.get(type)?.size ?? 0;
  rig.frames(1);
  assert.ok(inertia(foot(ragdoll)) > alone * 2, 'the foot is harder to spin while it balances');
  assert.ok(foot(ragdoll).additionalPgsIterations > 0, 'and its island gets more solver passes');
  assert.equal(listening('contactforce'), 1, 'it listens for how hard the ground presses on its feet');
  const steppers = listening('beforestep');
  keeper.dispose();
  rig.frames(1);
  assert.ok(Math.abs(inertia(foot(ragdoll)) - alone) < 1e-6 * alone, 'dispose puts the inertia back');
  assert.equal(foot(ragdoll).additionalPgsIterations, 0, 'and the passes');
  assert.equal(listening('contactforce'), 0, 'and stops listening');
  assert.equal(listening('beforestep'), steppers - 1, 'and its step');
  assert.equal(rig.physics.solverIterations, passes, 'the world is never touched');
  rig.dispose();
});

// The swing foot's motor target used to be its standing rotation in the world, heading included, never clamped: under a body
// turned about the vertical it asked the ankle for more twist than the cone has, and once a cone joint held the ankle, motor
// and limit fought through the shin (KB-PHYS-SWITCH-BAL1). The target is now level, heads with the hips, and stays inside.
rtest('a swing foot is sent a level target inside its ankle limits, however far the body has turned', async () => {
  const { rig, keeper } = await standing();
  const about = (axis, angle) => [...axis.map((v) => v * Math.sin(angle / 2)), Math.cos(angle / 2)];
  for (const leg of keeper.legs) {
    const spec = leg.foot.spec,
      axis = leg.foot.axis;
    for (const yaw of [-2.5, -1, -0.3, 0.3, 1, 2.5]) {
      const turned = multiplyQuaternions(about([0, 1, 0], yaw), keeper.standing),
        target = keeper.levelFoot(leg, turned, keeper.standing),
        d = multiplyQuaternions(conjugateQuaternion(leg.foot.rest), target);
      if (d[3] < 0) for (let k = 0; k < 4; k++) d[k] = -d[k];
      const along = d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2],
        twist = 2 * Math.atan2(along, d[3]),
        swing =
          2 *
          Math.atan2(
            Math.hypot(d[0] - axis[0] * along, d[1] - axis[1] * along, d[2] - axis[2] * along),
            Math.hypot(along, d[3]),
          );
      assert.ok(swing <= spec.swing + 1e-6, `yaw ${yaw}: swing ${swing} inside ${spec.swing}`);
      assert.ok(
        twist >= spec.twist[0] - 1e-6 && twist <= spec.twist[1] + 1e-6,
        `yaw ${yaw}: twist ${twist} inside ${spec.twist}`,
      );
    }
  }
  rig.dispose();
});

for (const [label, x, z] of [
  ['forward', 0, 1.5],
  ['backward', 0, -1.5],
  ['to its left', 1.5, 0],
  ['to its right', -1.5, 0],
])
  rtest(`pushed ${label} it steps that way, catches itself and stands`, async () => {
    const { rig, ragdoll, keeper, hips, height, push, feet } = await standing();
    rig.frames(120);
    const before = keeper.steps,
      was = hips.position,
      bodies = feet.map((foot) => ragdoll.part(foot).body),
      feetWere = bodies.map((body) => [...body.position]);
    const along = (a, b) => ((a[0] - b[0]) * x + (a[2] - b[2]) * z) / Math.hypot(x, z);
    let went = 0,
      moved = 0;
    push(x, z);
    rig.frames(240, 1 / 60, () => {
      went = Math.max(went, along(hips.position, was));
      bodies.forEach((body, i) => (moved = Math.max(moved, along(body.position, feetWere[i]))));
    });
    assert.notEqual(keeper.state, 'fallen');
    assert.ok(keeper.steps > before, 'it stepped');
    assert.ok(hips.position[1] > height * 0.8, `still up (${hips.position[1]} of ${height})`);
    assert.ok(keeper.tilt < 0.3, `upright (${keeper.tilt} rad)`);
    assert.ok(went > 0.02, `the body went with the push (${went} m)`);
    assert.ok(moved > 0.02, `and a foot went that way (${moved} m)`);
    rig.frames(120);
    const speed = Math.hypot(...hips.linearVelocity);
    assert.ok(speed < 0.5, `and it has stopped (${speed} m/s)`);
    rig.dispose();
  });

rtest('a harder blow than the caps hold knocks it over, the assist stops, and reset stands it again', async () => {
  const { rig, keeper, push, ragdoll } = await standing({ maxUpright: 10 });
  rig.frames(120);
  push(0, 6);
  rig.frames(180);
  assert.equal(keeper.state, 'fallen');
  assert.equal(keeper.carried, 0, 'no help is given once down');
  assert.ok(keeper.tilt > 1, `down (${keeper.tilt} rad)`);
  assert.equal(ragdoll.active, true);
  keeper.reset();
  assert.equal(keeper.state, 'standing');
  rig.dispose();
});

rtest('the help it gives is capped and reported', async () => {
  const { rig, keeper } = await standing({ carry: 0.5 });
  let most = 0;
  rig.frames(240, 1 / 60, () => (most = Math.max(most, keeper.carried)));
  // At most 1.5 times the carried share of the upper body's weight: the upper body is about 0.6 of the mass.
  assert.ok(most > 0.1 && most <= 0.5 * 1.5, `carried ${most} of the body's weight at most`);
  rig.dispose();
});

rtest('options and rigs are checked, and dispose hands the legs back', async () => {
  const { rig, ragdoll, motors, keeper, feet } = await standing();
  assert.throws(() => addRagdollBalance(null, motors, { feet }), { name: 'MargoError' });
  assert.throws(() => addRagdollBalance(ragdoll, {}, { feet }), { name: 'MargoError' });
  assert.throws(() => addRagdollBalance(ragdoll, motors, {}), { name: 'MargoError' });
  assert.throws(() => addRagdollBalance(ragdoll, motors, { feet: [rig.engine.createMesh(), feet[1]] }), {
    name: 'MargoError',
    message: /not a bone/,
  });
  assert.throws(() => addRagdollBalance(ragdoll, motors, { feet: [rig.node('head'), feet[1]] }), {
    name: 'MargoError',
    message: /knee hinge/,
  });
  assert.throws(() => addRagdollBalance(ragdoll, motors, { feet, carry: 2 }), { name: 'MargoError' });
  keeper.dispose();
  keeper.dispose();
  assert.throws(() => keeper.reset(), { code: 'disposed' });
  rig.frames(120);
  assert.equal(keeper.steps, 0, 'nothing runs after dispose');
  rig.dispose();
});

// KB2208: push recovery. Each figure stands 120 frames, then its upper body is set moving.
const pushes = { forward: [0, 1], backward: [0, -1], left: [1, 0], right: [-1, 0] };
async function pushed(entry, direction, speed, seed) {
  const standing = await figure(entry, { ulps: 4, seed }),
    { rig, ragdoll } = standing,
    [x, z] = pushes[direction],
    upper = ragdoll.bones.filter((part) => !/leg|foot|toes|thigh|shin/i.test(part.node.name));
  rig.frames(120);
  return {
    ...standing,
    push() {
      for (const { body } of upper) {
        const v = body.linearVelocity;
        body.setLinearVelocity([v[0] + x * speed, v[1], v[2] + z * speed]);
      }
    },
  };
}
/** Radians a body has turned from `rest` about any horizontal axis: how far off level a foot is. */
const offLevel = (rotation, rest) => {
  const up = rotate([0, 1, 0], multiplyQuaternions(rotation, conjugateQuaternion(rest)));
  return Math.acos(Math.min(1, up[1]));
};

// Seed-san stood with its centre of mass 0.001 m in front of its ankles over a heel of 0.030 m: 0.10 m/s of backward
// margin. Pushed back at 0.2 m/s it stood 52 frames with the capture point behind its heels, stepped late and fell. It now
// stands a quarter of its sole in from the heel.
rtest('Seed-san takes a 0.2 m/s push backward on flat feet', async () => {
  for (const seed of [1, 2]) {
    const { rig, keeper, feet, push } = await pushed(seedSan, 'backward', 0.2, seed),
      rest = feet.map((foot) => [...foot.rotation]);
    push();
    rig.frames(60);
    const tilts = feet.map((foot, i) => offLevel(foot.rotation, rest[i]));
    assert.notEqual(keeper.state, 'fallen', `seed ${seed} stands`);
    assert.ok(keeper.tilt < 0.3, `seed ${seed} upright (${keeper.tilt} rad)`);
    for (const tilt of tilts) assert.ok(tilt < 0.05, `seed ${seed}: a foot is ${tilt} rad off level`);
    rig.frames(180);
    assert.notEqual(keeper.state, 'fallen', `seed ${seed} still stands`);
    rig.dispose();
  }
});

// KB2208 stage 2: once a step has caught a push and the capture point lies inside one sole, the other foot steps back to its
// rest place beside it. Knight caught a 1 m/s push backward and one to its right and stood split, its feet 0.108 m and
// 0.082 m from where they stood beside each other, past `stepTrigger` (0.075 m); gathered, 0.032 m and 0.029 m.
rtest('Knight gathers its feet after a step catches a 1 m/s push', async () => {
  for (const direction of ['backward', 'right']) {
    const { rig, ragdoll, keeper, feet, push } = await pushed(kin('Knight'), direction, 1, 1),
      apart = () => [feet[0].position[0] - feet[1].position[0], feet[0].position[2] - feet[1].position[2]],
      rest = apart(),
      bone = (part) => ragdoll.bones[part.parent],
      length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
      [foot] = ragdoll.bones.filter((part) => part.body === feet[0]),
      shin = bone(foot),
      thigh = bone(shin),
      trigger =
        0.2 * (length(thigh.body.position, shin.body.position) + length(shin.body.position, foot.body.position));
    push();
    rig.frames(240);
    const now = apart(),
      off = Math.hypot(now[0] - rest[0], now[1] - rest[1]);
    assert.notEqual(keeper.state, 'fallen', `${direction}: stands`);
    assert.ok(
      off <= trigger,
      `${direction}: the feet stand ${off} m from their rest stance, past stepTrigger ${trigger} m`,
    );
    rig.dispose();
  }
});

// KB2208 (a): a step was reckoned from the hips' origin, not the hip joint. On the KayKit figures the hip joints sit 0.114 m
// above the origin, so Knight planned steps 0.25 m out from a hip joint 0.37 m up, 0.044 m past what its 0.377 m leg reaches;
// the foot came down in the air. The hips now sink through a step until the swing leg, from its own hip joint over where the
// hips stand once the foot is down, reaches the place it lands.
rtest('a Knight step lands where its leg reaches from its own hip joint', async () => {
  for (const direction of ['forward', 'backward', 'left', 'right']) {
    const { rig, keeper, push } = await pushed(kin('Knight'), direction, 1.5, 1);
    push();
    let steps = 0;
    for (let i = 0; i < 120 && keeper.state !== 'fallen'; i++) {
      rig.frames(1);
      const [a, b] = keeper.legs,
        leg = a.swing ? a : b.swing ? b : null;
      if (!leg) continue;
      const other = leg === a ? b : a,
        to = leg.swing.to,
        landed = [keeper.aim(leg, to), keeper.aim(other, other.plant)],
        over = keeper.hipsOverFeet,
        hip = [0, 2].map((k) => (landed[0][k] + landed[1][k]) / 2 + over[k] + leg.hip[k]),
        // `held` is the height the hips are held to; before the sink they were held at `stance` through a step too.
        height = keeper.floor + (keeper.held ?? keeper.height * keeper.stanceNow) + leg.hip[1],
        reach = Math.hypot(to[0] - hip[0], to[1] - height, to[2] - hip[1]);
      assert.ok(
        reach <= leg.thigh + leg.shin,
        `${direction}: the step lands ${reach} m from the hip joint, past the ${leg.thigh + leg.shin} m leg`,
      );
      steps++;
    }
    assert.ok(steps > 0, `${direction}: it stepped`);
    rig.dispose();
  }
});

// KB2208 (b), fault 3: the ankle torque of a stance foot was held to the sole as it lay flat, and not at all through a step,
// so a stance foot was turned onto its heel past the angle where its ankle stands over the heel's edge, atan(heel / ankle
// height), and the weight then tips it further: Seed-san's stance foot reached 0.56 rad through its first step after a 1 m/s
// push backward, past its 0.374 rad. The bound now comes from the sole as it lies, through a step too.
rtest('Seed-san stands its first step on a flat stance foot', async () => {
  for (const [direction, speed] of [
    ['backward', 1],
    ['backward', 0.5],
    ['left', 1],
  ]) {
    const { rig, keeper, push } = await pushed(seedSan, direction, speed, 1),
      legs = keeper.legs,
      rest = legs.map((leg) => [...leg.foot.body.rotation]),
      tips = legs.map((leg) => {
        const points = leg.foot.shape.points;
        let lowest = Infinity;
        for (let i = 0; i < points.length; i += 3)
          lowest = Math.min(lowest, rotate([points[i], points[i + 1], points[i + 2]], leg.foot.body.rotation)[1]);
        return Math.atan2(leg.sole.back, -lowest);
      });
    push();
    let first = -1;
    for (let i = 0; i < 120; i++) {
      rig.frames(1);
      if (first < 0) first = legs.findIndex((leg) => leg.swing);
      if (first < 0) continue;
      if (!legs[first].swing) break;
      const stance = 1 - first,
        tilt = offLevel(legs[stance].foot.body.rotation, rest[stance]);
      assert.ok(
        tilt < tips[stance],
        `${direction} ${speed} m/s: the stance foot is ${tilt} rad on its heel, past the ${tips[stance]} rad its weight returns from`,
      );
    }
    assert.ok(first >= 0, `${direction} ${speed} m/s: it stepped`);
    rig.dispose();
  }
});

/** The feet's distance from their rest stance beside each other, across the ground, m. */
const offRest = (keeper) => {
  const [a, b] = keeper.legs,
    off = [0, 2].map((k) => a.plant[k] - b.plant[k] - keeper.stanceLine[k]);
  return Math.hypot(off[0], off[1]);
};

// KB-RAGDOLL-SEEDSANMID1: pushed forward at 0.9 to 1.1 m/s, Seed-san's first step landed its ankle half a stance beside the
// capture point, which then lay over neither sole and near the line between the feet. No step was called for and `gather`
// freed no foot, so it stood split 37 to 123 frames, its hips up to 0.53 rad off vertical, its feet sliding, and fell. The body
// is now carried over the nearer foot and the other steps in beside it.
test('Seed-san brings its feet together straight after a forward step and stands', { timeout: 300_000 }, async () => {
  for (const seed of [1, 7, 11])
    for (const speed of [0.9, 1, 1.1]) {
      const { rig, keeper, push } = await pushed(seedSan, 'forward', speed, seed),
        label = `seed ${seed}, ${speed} m/s`,
        within = Math.ceil(keeper.stepTime * 60);
      let first = -1,
        landed = -1,
        second = -1,
        steps = keeper.steps;
      push();
      for (let f = 1; f <= 600 && keeper.state !== 'fallen'; f++) {
        rig.frames(1);
        if (keeper.steps !== steps) {
          if (first < 0) first = keeper.legs.findIndex((leg) => leg.swing);
          else if (second < 0) second = f;
          steps = keeper.steps;
        }
        if (first >= 0 && landed < 0 && !keeper.legs[first].swing) landed = f;
      }
      assert.ok(landed > 0, `${label}: the first step lands`);
      assert.ok(
        second > 0 && second - landed <= within,
        `${label}: the second step starts ${second < 0 ? 'never' : `${second - landed} frames`} after the first lands, not within stepTime (${within} frames)`,
      );
      assert.notEqual(keeper.state, 'fallen', `${label}: stands at frame 600`);
      const off = offRest(keeper);
      assert.ok(
        off <= keeper.trigger,
        `${label}: the feet stand ${off} m from their rest stance, past stepTrigger ${keeper.trigger} m`,
      );
      rig.dispose();
    }
});

// The gate on that carry (KB-RAGDOLL-FOLLOWTHROUGH1): it acts only on a heel shorter than a quarter of its sole. Given to every
// figure it cost the others steps and falls: pushed forward at 1 m/s Ranger took 15, 4 and 17 steps on seeds 1, 7 and 11 and fell
// on 11, Knight 4, and RiggedFigure 5, 9 and 8 and fell on 7 and 11. Main takes 1, 1 and 2 on every seed and stands.
test('Ranger, Knight and RiggedFigure step after a 1 m/s forward push as before and stand', {
  timeout: 120_000,
}, async () => {
  for (const [name, entry, want] of [
    ['Ranger', figures.Ranger, 1],
    ['Knight', kin('Knight'), 1],
    ['RiggedFigure', figures.RiggedFigure, 2],
  ])
    for (const seed of [1, 7, 11]) {
      const { rig, keeper, push } = await pushed(entry, 'forward', 1, seed),
        before = keeper.steps;
      push();
      rig.frames(240);
      assert.equal(keeper.steps - before, want, `${name}, seed ${seed}: steps after the push`);
      assert.equal(keeper.state, 'standing', `${name}, seed ${seed}: stands`);
      rig.dispose();
    }
});

// The step model against the trace (KB-RAGDOLL-SEEDSANMID1, plan 3). Seed-san pushed forward, its first step: the foot is down
// the frame after the swing ends, ceil(T / dt) + 1 frames from the trigger, within one frame; it lands past where it was sent
// (the hips lead where they are wanted and the swing does not brake); and the capture point at touchdown, from the stance ankle,
// is within half a sole of what the trace gave on 2026-11-29. A fix planned from a predicted landing time or place (a motor lag,
// a constant centre of pressure) has this to answer to.
test('Seed-san first forward step lands when and past where the trace says', { timeout: 120_000 }, async () => {
  const dt = 1 / 60,
    traced = { 0.9: 0.248, 1: 0.283, 1.5: 0.493 };
  for (const speed of [0.9, 1, 1.5]) {
    const { rig, keeper, push } = await pushed(seedSan, 'forward', speed, 1),
      legs = keeper.legs;
    push();
    let i = -1,
      plan = null,
      down = null;
    for (let f = 1; f <= 60 && !down; f++) {
      rig.frames(1);
      if (!plan) {
        i = legs.findIndex((leg) => leg.swing);
        if (i < 0) continue;
        const stance = legs[1 - i],
          at = stance.plant[2];
        plan = {
          f,
          at,
          time: legs[i].swing.time,
          to: legs[i].swing.to[2] - at,
          half: (stance.sole.front + stance.sole.back) / 2,
        };
      }
      const foot = legs[i].foot.body;
      if (!legs[i].swing && foot.position[1] - keeper.floor < 0.004 && f - plan.f > 2)
        down = { frames: f - plan.f + 1, landed: foot.position[2] - plan.at, capture: keeper.capture[2] - plan.at };
    }
    assert.ok(down, `${speed} m/s: the first step is down within 60 frames`);
    const want = Math.ceil(plan.time / dt) + 1;
    assert.ok(
      Math.abs(down.frames - want) <= 1,
      `${speed} m/s: down ${down.frames} frames after the trigger, not ${want}`,
    );
    assert.ok(
      down.landed > plan.to,
      `${speed} m/s: landed ${down.landed} m out, short of the ${plan.to} m it was sent`,
    );
    assert.ok(
      Math.abs(down.capture - traced[speed]) <= plan.half,
      `${speed} m/s: the capture point is ${down.capture} m ahead at touchdown, past half a sole (${plan.half} m) from ${traced[speed]} m`,
    );
    rig.dispose();
  }
});

/** True when the keeper's capture point lies outside the hull of both planted soles across the ground, its base of support. */
const offSupport = (keeper) => {
  const forward = keeper.forward,
    side = [forward[2], 0, -forward[0]],
    along = (v, axis) => v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2],
    points = [];
  for (const { plant, sole } of keeper.legs) {
    const f = along(plant, forward),
      l = along(plant, side);
    points.push(
      [f + sole.front, l + sole.left],
      [f + sole.front, l - sole.right],
      [f - sole.back, l + sole.left],
      [f - sole.back, l - sole.right],
    );
  }
  points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const turn = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]),
    chain = (list) => {
      const out = [];
      for (const p of list) {
        while (out.length > 1 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
        out.push(p);
      }
      out.pop();
      return out;
    },
    hull = [...chain(points), ...chain([...points].reverse())],
    at = [along(keeper.capture, forward), along(keeper.capture, side)];
  return hull.some((p, i) => turn(p, hull[(i + 1) % hull.length], at) < 0);
};

// KB-RAGDOLL-SEEDSANLOW1 (plan 4b, stage 1): pushed backward at 0.4 to 0.6 m/s, Seed-san's capture point lay behind both
// heels from the first frame, outside the base of support, where no pressure point under the feet stops the fall, yet the
// step waited for `stepTrigger` from the line between the feet: frame 35, 24 and 16 at 0.4, 0.5 and 0.6 m/s on seed 1, the
// trunk let go meanwhile. The step now starts once the capture point leaves the hull of both soles.
test('Seed-san steps as soon as a backward push takes the capture point out of both soles', {
  timeout: 180_000,
}, async () => {
  for (const seed of [1, 7, 11])
    for (const speed of [0.4, 0.5, 0.6]) {
      const { rig, keeper, push } = await pushed(seedSan, 'backward', speed, seed),
        label = `seed ${seed}, ${speed} m/s`,
        before = keeper.steps;
      let left = -1,
        stepped = -1;
      push();
      for (let f = 1; f <= 60 && stepped < 0; f++) {
        rig.frames(1);
        if (left < 0 && offSupport(keeper)) left = f;
        if (keeper.steps !== before) stepped = f;
      }
      assert.ok(left > 0, `${label}: the capture point leaves both soles`);
      assert.ok(
        stepped > 0 && stepped - left <= 1,
        `${label}: the step starts ${stepped < 0 ? 'later than frame 60' : `at frame ${stepped}`}, the capture point left both soles at frame ${left}`,
      );
      rig.dispose();
    }
});

// KB-RAGDOLL-SEEDSANSIDE1 (plan 4b, stage 1): pushed left at 1 m/s, Seed-san waited 10 frames for `stepTrigger` while its
// inner foot rose past `LIFTED`, and `lifted` then stepped that foot across first: a crossing step lands inside the capture
// point and catches nothing. The step now starts on the frame the point leaves both soles, before the inner foot lifts, and
// the landing check takes the outer foot. Pushed right it already stepped the outer foot.
test('Seed-san pushed sideways at 1 m/s steps the outer foot first', { timeout: 120_000 }, async () => {
  for (const direction of ['left', 'right'])
    for (const seed of [1, 7, 11]) {
      const { rig, keeper, push } = await pushed(seedSan, direction, 1, seed),
        [x, z] = pushes[direction],
        out = keeper.legs.map(({ plant }) => plant[0] * x + plant[2] * z),
        outer = out[0] > out[1] ? 0 : 1,
        before = keeper.steps;
      push();
      let leg = -1;
      for (let f = 1; f <= 30 && leg < 0; f++) {
        rig.frames(1);
        if (keeper.steps !== before) leg = keeper.legs.findIndex((one) => one.swing);
      }
      assert.ok(leg >= 0, `${direction}, seed ${seed}: it steps within 30 frames`);
      assert.equal(
        leg,
        outer,
        `${direction}, seed ${seed}: the first step is the ${leg === outer ? 'outer' : 'inner'} foot`,
      );
      rig.dispose();
    }
});

// The guard on that trigger: plan 4's stage 1 also put the landing check ahead of `lifted`, and on Barbarian pushed left at
// 1.45 and right at 1.55 m/s it swung the only loaded foot, carrying 3.8 to 4.7 body weights, while the other was 0.03 to
// 0.06 m in the air, and the figure fell (KB-RAGDOLL-SEEDSANSIDE1). The trigger alone leaves the KayKit figures bit-identical.
test('Barbarian pushed hard sideways takes the steps it took before and stands', { timeout: 120_000 }, async () => {
  for (const [direction, speed, want] of [
    ['left', 1.45, 3],
    ['right', 1.55, 4],
  ]) {
    const { rig, keeper, push } = await pushed(figures.Barbarian, direction, speed, 1),
      before = keeper.steps;
    push();
    rig.frames(240);
    assert.equal(keeper.steps - before, want, `${direction} ${speed} m/s: steps after the push`);
    assert.equal(keeper.state, 'standing', `${direction} ${speed} m/s: stands`);
    rig.dispose();
  }
});
