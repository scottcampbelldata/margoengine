// The GPU cloth's colliders on dynamic bodies, both ways (SOFT-01 point 4, SOFT-01 <-> DYN-01), on its CPU twin (the
// same passes the GPU runs): a collider riding on a dynamic body solves the body inside the cloth's substeps, as a tie
// both ways does, so a cloth thrown at a free ball pushes it and a cloth falling on a free box weighs on it, momentum
// passing whole, the energy never rising, the same bits on 1 and 4 threads and after a restore.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { GPUCloth } from '../dist/gpu-cloth.js';
import { SoftBodyDesc } from '../dist/soft.js';

await Physics.load();
await GPUCloth.load();

/** Each particle's mass, place and velocity as the next substep starts from it. */
async function clothMotion(cloth, dt) {
  const { state } = await cloth.snapshot(),
    N = cloth.count,
    out = [];
  for (let i = 0; i < N; i++) {
    const x = [0, 1, 2].map((k) => state[i * 4 + k]);
    const v = [0, 1, 2].map((k) => state[(N + i) * 4 + k] + (state[i * 4 + k] - state[(2 * N + i) * 4 + k]) / dt);
    out.push({ m: 1 / state[i * 4 + 3], x, v });
  }
  return out;
}

/** Momentum (kg m/s) and kinetic energy (J) of the cloth and the body. */
async function totals(cloth, dt, body, mass) {
  const p = [0, 0, 0];
  let e = 0;
  for (const { m, v } of await clothMotion(cloth, dt)) {
    for (let k = 0; k < 3; k++) p[k] += m * v[k];
    e += 0.5 * m * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
  }
  const v = body.linearVelocity,
    w = body.angularVelocity,
    I = body.effectiveAngularInertia;
  for (let k = 0; k < 3; k++) p[k] += mass * v[k];
  e += 0.5 * mass * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
  for (let r = 0; r < 3; r++) e += 0.5 * w[r] * (I[3 * r] * w[0] + I[3 * r + 1] * w[1] + I[3 * r + 2] * w[2]);
  return { p, e };
}

const SUB = 30,
  DT = 1 / 60 / SUB;

test('a sheet met by a free ball pushes it back, momentum whole and the energy never rising; one way the ball feels nothing', async () => {
  // No gravity. A free 9 by 9 sheet at rest, a 0.2 kg ball of 0.1 m flying up into its middle at 1 m/s, off centre so
  // the sheet wraps it unevenly. Momentum passes whole between them (float32 rounding of the velocities, as the ties:
  // 5e-4 of the 0.2 kg m/s there is), and the contacts, position projections, only take energy away.
  const run = async (twoWay) => {
    const physics = new Physics(null);
    physics.gravity = [0, 0, 0];
    const ball = physics.addBody(null, {
      position: [0.21, 0.8, 0.19],
      linearVelocity: [0, 1, 0],
      canSleep: false,
      colliders: { shape: 'sphere', radius: 0.1, mass: 0.2 },
    });
    const desc = SoftBodyDesc.cloth([0, 1, 0], [0.05, 0, 0], [0, 0, 0.05], 9, 9);
    const cloth = new GPUCloth(desc, { physics, gravity: [0, 0, 0], airDensity: 0, damping: 0, substeps: SUB });
    cloth.addCollider({ shape: 'sphere', radius: 0.1, body: ball, twoWay, friction: 0.4 });
    const start = await totals(cloth, DT, ball, 0.2);
    let most = start.e;
    for (let k = 0; k < 45; k++) {
      physics.step();
      cloth.step();
      most = Math.max(most, (await totals(cloth, DT, ball, 0.2)).e);
    }
    const end = await totals(cloth, DT, ball, 0.2),
      v = ball.linearVelocity;
    physics.dispose();
    return { start, end, most, v };
  };
  const both = await run(true),
    one = await run(false);
  assert.ok(both.v[1] < 0.9, `the sheet slows the ball: ${both.v}`);
  for (let k = 0; k < 3; k++)
    assert.ok(
      Math.abs(both.end.p[k] - both.start.p[k]) <= 5e-4 * 0.2,
      `momentum ${both.end.p} against ${both.start.p}`,
    );
  assert.ok(both.most <= both.start.e * (1 + 1e-4), `energy rose to ${both.most} from ${both.start.e}`);
  assert.ok(both.end.e < both.start.e, `and fell: ${both.end.e} from ${both.start.e}`);
  assert.deepEqual(one.v, [0, 1, 0], 'one way the ball flies on');
});

test("a sheet falling on a free box weighs on it: the box takes the sheet's weight, the momentum accounted to the impulse of gravity", async () => {
  // The rigid world has no gravity, so nothing but the cloth moves the 0.5 kg box; the cloth falls under its own. Once it
  // lands it pushes the box down, and cloth and box together gain exactly the impulse gravity gave the cloth, M g t
  // (rounding as above), and the energy of cloth and box never rises above where it began. One way the box never moves.
  const run = async (twoWay) => {
    const physics = new Physics(null);
    physics.gravity = [0, 0, 0];
    const box = physics.addBody(null, {
      position: [0.2, 0.9, 0.2],
      canSleep: false,
      colliders: { shape: 'box', halfExtents: [0.15, 0.05, 0.15], mass: 0.5 },
    });
    const desc = SoftBodyDesc.cloth([0, 1, 0], [0.05, 0, 0], [0, 0, 0.05], 9, 9);
    const cloth = new GPUCloth(desc, { physics, gravity: [0, -9.81, 0], airDensity: 0, substeps: SUB });
    cloth.addCollider({ shape: 'box', halfExtents: [0.15, 0.05, 0.15], body: box, twoWay });
    const start = await totals(cloth, DT, box, 0.5);
    const M = (await clothMotion(cloth, DT)).reduce((s, { m }) => s + m, 0);
    // Kinetic energy and the cloth's height in gravity: the edges are rigid, so it can only fall.
    const energy = async () =>
      (await totals(cloth, DT, box, 0.5)).e +
      (await clothMotion(cloth, DT)).reduce((s, { m, x }) => s + m * 9.81 * x[1], 0);
    const e0 = await energy();
    let most = e0;
    const frames = 60;
    for (let k = 0; k < frames; k++) {
      physics.step();
      cloth.step();
      most = Math.max(most, await energy());
    }
    const end = await totals(cloth, DT, box, 0.5),
      v = box.linearVelocity;
    physics.dispose();
    return { start, end, v, impulse: M * 9.81 * (frames / 60), M, e0, most };
  };
  const both = await run(true),
    one = await run(false);
  assert.ok(both.v[1] < -0.05, `the sheet pushes the box down: ${both.v}`);
  const gained = both.end.p[1] - both.start.p[1];
  assert.ok(
    Math.abs(gained + both.impulse) <= 5e-4 * both.impulse,
    `cloth and box gained ${gained} kg m/s down, gravity gave ${-both.impulse}`,
  );
  assert.ok(
    Math.abs(both.end.p[0]) + Math.abs(both.end.p[2]) <= 5e-4 * both.impulse,
    `and none sideways: ${both.end.p}`,
  );
  assert.ok(both.most <= both.e0 + 1e-4 * both.M * 9.81, `energy rose to ${both.most} from ${both.e0}`);
  assert.deepEqual(one.v, [0, 0, 0], 'one way the box stays put');
});

test('colliders on free bodies step to the same bits on 1 and 4 threads, and again after a restore', async () => {
  const run = async (threads) => {
    await GPUCloth.load(undefined, { threads });
    const physics = new Physics(null);
    physics.gravity = [0, 0, 0];
    const box = physics.addBody(null, {
      position: [0.2, 0.9, 0.2],
      angularVelocity: [0, 1, 0.5],
      canSleep: false,
      colliders: { shape: 'box', halfExtents: [0.15, 0.05, 0.15], mass: 0.5 },
    });
    const desc = SoftBodyDesc.cloth([0, 1, 0], [0.05, 0, 0], [0, 0, 0.05], 9, 9);
    const cloth = new GPUCloth(desc, { physics, threads, substeps: 10, gravity: [0, -9.81, 0] });
    cloth.addCollider({ shape: 'box', halfExtents: [0.15, 0.05, 0.15], body: box });
    const pose = () => [...box.position, ...box.rotation, ...box.linearVelocity, ...box.angularVelocity];
    const steps = async () => {
      for (let k = 0; k < 30; k++) {
        physics.step();
        cloth.step();
      }
      return { hash: await cloth.hash(), pose: pose() };
    };
    const start = { snap: await cloth.snapshot(), pose: pose() };
    const first = await steps();
    box.setPosition(start.pose.slice(0, 3));
    box.setRotation(start.pose.slice(3, 7));
    box.setLinearVelocity(start.pose.slice(7, 10));
    box.setAngularVelocity(start.pose.slice(10, 13));
    cloth.restore(start.snap);
    const again = await steps();
    cloth.dispose();
    physics.dispose();
    return { first, again };
  };
  const one = await run(1),
    four = await run(4);
  assert.ok(Math.abs(one.first.pose[8]) > 1e-3, `the cloth moves the box: ${one.first.pose.slice(7, 10)}`);
  assert.deepEqual(four.first, one.first, 'four threads step as one does');
  assert.equal(one.again.hash, one.first.hash, 'a restore steps the same cloth again');
  assert.deepEqual(one.again.pose, one.first.pose, 'and the same body');
  await GPUCloth.load(undefined, { threads: 1 });
});

test('addCollider refuses a twoWay that is not true or false, with a coded error', () => {
  const cloth = new GPUCloth(SoftBodyDesc.cloth([0, 1, 0], [0.1, 0, 0], [0, 0, 0.1], 3, 3));
  assert.throws(
    () => cloth.addCollider({ shape: 'sphere', radius: 0.1, twoWay: 1 }),
    (e) => e.name === 'MargoError' && /twoWay is true or false/.test(e.message),
  );
  cloth.dispose();
});

test('a panel in front of a leg swinging at a walk keeps its thickness off the leg every frame and never passes through', async () => {
  // A trouser's front panel, 0.25 by 0.8 m, pinned along its top at the hip, in front of a 0.06 m leg capsule swung about
  // the hip as a walk swings it: 0.45 rad either way at 1 Hz (a 0.85 m leg, the knee's speed up to 1.2 m/s and the foot's
  // 2.4 m/s), the collider moved by its pose each frame, interpolated over the substeps. The collider pass ends every
  // substep, so each frame every free particle is the thickness (1 cm) off the leg, to float32 rounding, and none is behind it.
  const r = 0.06,
    half = 0.425,
    thickness = 0.01,
    hip = [0, 1, 0];
  const desc = SoftBodyDesc.cloth([-0.125, 1, r + thickness], [0.25 / 5, 0, 0], [0, -0.8 / 16, 0], 6, 17);
  const cloth = new GPUCloth(desc.setPinnedParticles(Array.from({ length: 6 }, (_, i) => i * 17)), {
    thickness,
    airDensity: 0,
  });
  const leg = (t) => {
    const a = 0.45 * Math.sin(2 * Math.PI * t),
      // Turned by a about +x: the leg's foot swings toward +z (forward) as a grows.
      q = [-Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
    return { a, q, centre: [0, hip[1] - half * Math.cos(a), half * Math.sin(a)] };
  };
  const pose = leg(0);
  const c = cloth.addCollider({
    shape: 'capsule',
    radius: r,
    halfHeight: half,
    position: pose.centre,
    rotation: pose.q,
  });
  let worst = Infinity,
    behind = 0;
  for (let k = 1; k <= 120; k++) {
    const p = leg(k / 60);
    c.position = p.centre;
    c.rotation = p.q;
    cloth.step();
    const x = cloth.positions();
    for (let i = 0; i < cloth.count; i++) {
      // The pinned waist row is held, not collided (the leg's top swings into it).
      if (i % 17 === 0) continue;
      // The particle in the leg's frame: its axis along y, forward +z.
      const d = [x[3 * i] - p.centre[0], x[3 * i + 1] - p.centre[1], x[3 * i + 2] - p.centre[2]],
        ca = Math.cos(p.a),
        sa = Math.sin(p.a),
        ly = d[1] * ca - d[2] * sa,
        lz = d[1] * sa + d[2] * ca,
        y = Math.max(-half, Math.min(half, ly));
      worst = Math.min(worst, Math.hypot(d[0], ly - y, lz) - r);
      if (lz < 0 && Math.abs(d[0]) < r && Math.abs(ly) < half) behind++;
    }
  }
  assert.ok(worst >= thickness - 1e-5, `a particle came ${worst} m off the leg (thickness ${thickness})`);
  assert.ok(worst <= thickness + 1e-3, `the leg met the panel: closest ${worst} m`);
  assert.equal(behind, 0, 'and none passed behind it');
  cloth.dispose();
});
