// The 2D rigid body against closed forms (DYN-02, point 2): the large-amplitude pendulum's period (the complete elliptic
// integral), the double pendulum's two normal modes, sliding and static friction on a slope, a head-on collision's
// velocities by Newton's restitution, and a bounce's restitution as the soft step applies it. One metre a world unit
// (`pixelsPerMeter: 1`), y down, 60 Hz steps of 4 substeps (the default). Each bound comes from the step: the substep
// integrator's period error ((w h)^2 / 24 for an oscillator of angular frequency w at substep h), the joints' softness (a
// spring at `jointHertz`, 60 Hz), and the zero crossings read from 60 Hz frames by linear interpolation.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics2D } from '../dist/index.js';

await Physics2D.load();
const g = 9.81;
const world = (gravity = [0, g]) => new Physics2D(null, { pixelsPerMeter: 1, gravity });

/** The complete elliptic integral of the first kind K(k), by the arithmetic-geometric mean. */
function ellipticK(k) {
  let a = 1,
    b = Math.sqrt(1 - k * k);
  for (let i = 0; i < 40; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)];
  return Math.PI / (2 * a);
}

/** The period of `x()` from its zero crossings over `periods` periods, stepping `physics` at 60 Hz. */
function period(physics, x, periods) {
  let last = x(),
    t = 0;
  const crossings = [];
  for (let f = 0; f < 60 * 60 && crossings.length < 2 * periods + 1; f++) {
    physics.step();
    t += 1 / 60;
    const now = x();
    if (last * now < 0) crossings.push(t - now / (now - last) / 60);
    last = now;
  }
  return (crossings.at(-1) - crossings[0]) / periods;
}

test('a pendulum swings at the period of its amplitude: 4 sqrt(L/g) K(sin(theta0 / 2)), at the default and the fine tier', () => {
  // A disc of radius r on an arm L: a compound pendulum of length (L^2 + r^2 / 2) / L. At 10 and 90 degrees, at the
  // default 4 substeps within 0.05 percent: the integrator's (w h)^2 / 24 is 2e-5, the joint spring's stretch
  // g / (L (2 pi 60 Hz)^2) 7e-5, the crossings' interpolation (w dt)^2 / 8 of a frame over four periods 3e-5. At 8
  // substeps (the fine tier, `setSolver({ substeps })`) the integrator's term falls to 5e-6 and the rest stay: within
  // 1.5e-4.
  for (const [substeps, bound, degrees] of [
    [4, 5e-4, 10],
    [4, 5e-4, 90],
    [8, 1.5e-4, 10],
    [8, 1.5e-4, 90],
  ]) {
    const physics = world(),
      L = 1,
      r = 0.02,
      theta = (degrees * Math.PI) / 180,
      pivot = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] }),
      bob = physics.addBody(null, {
        position: [L * Math.sin(theta), L * Math.cos(theta)],
        colliders: { shape: 'circle', radius: r, density: 1000 },
      });
    physics.addJoint(pivot, bob, {
      type: 'revolute',
      anchorA: [0, 0],
      anchorB: [-L * Math.sin(theta), -L * Math.cos(theta)],
    });
    physics.setSolver({ substeps });
    const length = (L * L + (r * r) / 2) / L,
      exact = 4 * Math.sqrt(length / g) * ellipticK(Math.sin(theta / 2)),
      measured = period(physics, () => bob.position[0], 4);
    assert.ok(
      Math.abs(measured / exact - 1) < bound,
      `${substeps} substeps, ${degrees} degrees: ${measured} s against ${exact} s`,
    );
    physics.dispose();
  }
});

test('a double pendulum rings in its two normal modes, w^2 = (g / L)(2 -+ sqrt 2)', () => {
  // Equal masses on equal arms, started in each mode's shape (theta2 = +-sqrt 2 theta1, 0.02 rad): each swings at its own
  // frequency. Within 0.2 percent: the crossings read from 60 Hz frames err by (w dt)^2 / 8 of the swing's own tiny
  // amplitude, and the joints' softness lets a trace of the other mode in.
  for (const [ratio, factor] of [
    [Math.SQRT2, 2 - Math.SQRT2],
    [-Math.SQRT2, 2 + Math.SQRT2],
  ]) {
    const physics = world(),
      L = 1,
      r = 0.01,
      t1 = 0.02,
      t2 = ratio * t1,
      pivot = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] }),
      x1 = [L * Math.sin(t1), L * Math.cos(t1)],
      x2 = [x1[0] + L * Math.sin(t2), x1[1] + L * Math.cos(t2)],
      disc = { shape: 'circle', radius: r, density: 1000, collisionGroups: 0 },
      b1 = physics.addBody(null, { position: x1, colliders: disc }),
      b2 = physics.addBody(null, { position: x2, colliders: disc });
    physics.addJoint(pivot, b1, { type: 'revolute', anchorA: [0, 0], anchorB: [-x1[0], -x1[1]] });
    physics.addJoint(b1, b2, { type: 'revolute', anchorA: [0, 0], anchorB: [x1[0] - x2[0], x1[1] - x2[1]] });
    const exact = (2 * Math.PI) / Math.sqrt((g / L) * factor),
      measured = period(physics, () => b1.position[0], 4);
    assert.ok(Math.abs(measured / exact - 1) < 2e-3, `mode ${factor}: ${measured} s against ${exact} s`);
    physics.dispose();
  }
});

test('a block slides down a slope at g (sin theta - mu cos theta), and stays where mu > tan theta', () => {
  // Constant acceleration once sliding: the step integrates it exactly, so within 0.01 percent.
  for (const mu of [0.2, 0.7]) {
    const physics = world(),
      theta = Math.PI / 6,
      n = [Math.sin(theta), -Math.cos(theta)],
      along = [Math.cos(theta), Math.sin(theta)];
    physics.addBody(null, {
      type: 'fixed',
      position: [0, 0],
      rotation: theta,
      colliders: { shape: 'box', width: 40, height: 1, friction: mu },
    });
    const block = physics.addBody(null, {
        position: [n[0] * 0.751, n[1] * 0.751],
        rotation: theta,
        colliders: { shape: 'box', width: 0.5, height: 0.5, friction: mu },
      }),
      speed = () => block.linearVelocity[0] * along[0] + block.linearVelocity[1] * along[1];
    for (let f = 0; f < 30; f++) physics.step();
    const before = speed();
    for (let f = 0; f < 60; f++) physics.step();
    const acceleration = speed() - before,
      exact = Math.max(0, g * (Math.sin(theta) - mu * Math.cos(theta)));
    if (exact > 0)
      assert.ok(Math.abs(acceleration / exact - 1) < 1e-4, `mu ${mu}: ${acceleration} against ${exact} m/s^2`);
    else assert.ok(Math.abs(speed()) < 1e-4, `mu ${mu}: it holds (${speed()} m/s)`);
    physics.dispose();
  }
});

test("two balls meet head on with Newton's restitution: v1' = (m1 - e m2) v1 / (m1 + m2), v2' = (1 + e) m1 v1 / (m1 + m2)", () => {
  // Without gravity the approach speed is the same through the step, so the soft step's restitution is exact.
  const physics = world([0, 0]),
    e = 0.5,
    a = physics.addBody(null, {
      position: [-1, 0],
      colliders: { shape: 'circle', radius: 0.1, mass: 1, restitution: e },
    }),
    b = physics.addBody(null, {
      position: [0, 0],
      colliders: { shape: 'circle', radius: 0.1, mass: 3, restitution: e },
    });
  a.applyImpulse([2, 0]);
  for (let f = 0; f < 120; f++) physics.step();
  assert.ok(Math.abs(a.linearVelocity[0] - ((1 - e * 3) * 2) / 4) < 1e-5, `${a.linearVelocity[0]}`);
  assert.ok(Math.abs(b.linearVelocity[0] - ((1 + e) * 2) / 4) < 1e-5, `${b.linearVelocity[0]}`);
  physics.dispose();
});

test('a falling ball bounces at e times its approach speed at the start of the step it lands in (the soft step)', () => {
  // The soft step (Catto 2024, as Box2D's own) reverses the normal speed a contact had at the start of the step: a ball that
  // lands late in a step has gained up to g dt more, so it leaves at e v_start, between e (v_impact - g dt) and e v_impact.
  for (const e of [0.5, 0.8]) {
    for (const drop of [1, 0.25]) {
      const physics = world(),
        r = 0.1,
        top = 0.9;
      physics.addBody(null, {
        type: 'fixed',
        position: [0, 1],
        colliders: { shape: 'box', width: 10, height: 0.2, restitution: e },
      });
      const ball = physics.addBody(null, {
        position: [0, top - r - drop],
        colliders: { shape: 'circle', radius: r, restitution: e },
      });
      let before = 0,
        after = null;
      for (let f = 0; f < 240 && after === null; f++) {
        const v = ball.linearVelocity[1];
        physics.step();
        if (ball.linearVelocity[1] < 0 && v > 0) [before, after] = [v, -ball.linearVelocity[1]];
      }
      const impact = Math.sqrt(2 * g * drop);
      assert.ok(Math.abs(after - e * before) < 1e-4 * impact, `e ${e} from ${drop} m: ${after} against e ${before}`);
      assert.ok(after <= e * impact + 1e-6 && after >= e * (impact - g / 60), `e ${e} from ${drop} m: ${after}`);
      physics.dispose();
    }
  }
});

test('a disc rolls down a slope at (2/3) g sin theta and rides on it, not into it, at any speed', () => {
  // A solid disc rolling without slipping: a = g sin(theta) / (1 + I / (m r^2)) = (2 / 3) g sin(theta). The soft contact
  // with a fixed body (60 Hz, contactHertz) carries a weight at a compression delta of at most 2 g / w^2 = 0.14 mm (its
  // steady state in the soft step: each substep's impulse m g h, from the spring's bias and scales), which moves the
  // contact point in by delta: the rolling radius, and so the acceleration, within 2 delta / r of exact. A disc's contact point does not
  // turn as the disc does, so its gap holds through the step's turn (it opened by r (1 - cos) of the turn before, and a
  // disc at 8 m/s sank 6 mm into the slope).
  for (const theta of [Math.PI / 6, 0.1]) {
    for (const r of [0.1, 0.5]) {
      const physics = world(),
        n = [Math.sin(theta), -Math.cos(theta)],
        along = [Math.cos(theta), Math.sin(theta)];
      physics.addBody(null, {
        type: 'fixed',
        position: [0, 0],
        rotation: theta,
        colliders: { shape: 'box', width: 400, height: 1, friction: 0.9 },
      });
      const disc = physics.addBody(null, {
          position: [n[0] * (0.5 + r) - 150 * along[0], n[1] * (0.5 + r) - 150 * along[1]],
          colliders: { shape: 'circle', radius: r, friction: 0.9 },
        }),
        gap = () => disc.position[0] * n[0] + disc.position[1] * n[1] - 0.5 - r,
        speed = () => disc.linearVelocity[0] * along[0] + disc.linearVelocity[1] * along[1];
      for (let f = 0; f < 30; f++) physics.step();
      const before = speed();
      let deepest = 0;
      for (let f = 0; f < 120; f++) {
        physics.step();
        deepest = Math.min(deepest, gap());
      }
      const acceleration = (speed() - before) / 2,
        exact = (2 / 3) * g * Math.sin(theta),
        most = (2 * g) / (2 * Math.PI * 60) ** 2;
      assert.ok(deepest > -most, `${theta} rad, r ${r}: ${deepest * 1000} mm into the slope at ${speed()} m/s`);
      assert.ok(
        Math.abs(acceleration / exact - 1) < (2 * -deepest) / r,
        `${theta} rad, r ${r}: ${acceleration} against ${exact} m/s^2`,
      );
      physics.dispose();
    }
  }
});

test('rolling resistance slows a rolling disc at (2/3) C g, holds it on a slope up to tan theta = C, and lets it roll at (2/3) g (sin - C cos) past it', () => {
  // A torque of C N r against the turn (the coefficient of rolling resistance C): a solid disc rolling without slipping
  // decelerates at C g / (1 + I / (m r^2)) on the level and, on a slope, accelerates at (2/3) g (sin theta - C cos theta)
  // where tan theta > C and stays where it is below. Within 2 delta / r of exact, delta the soft contact's most compression
  // 2 g / (2 pi 60 Hz)^2 (see the rolling test above).
  const C = 0.05,
    delta = (2 * g) / (2 * Math.PI * 60) ** 2;
  for (const theta of [0, 0.03, 0.2]) {
    for (const r of [0.1, 0.5]) {
      const physics = world(),
        n = [Math.sin(theta), -Math.cos(theta)],
        along = [Math.cos(theta), Math.sin(theta)];
      physics.addBody(null, {
        type: 'fixed',
        position: [0, 0],
        rotation: theta,
        colliders: { shape: 'box', width: 400, height: 1, friction: 0.9 },
      });
      const disc = physics.addBody(null, {
          position: [n[0] * (0.5 + r) - 150 * along[0], n[1] * (0.5 + r) - 150 * along[1]],
          colliders: { shape: 'circle', radius: r, friction: 0.9, rollingResistance: C },
        }),
        speed = () => disc.linearVelocity[0] * along[0] + disc.linearVelocity[1] * along[1];
      assert.equal(Math.fround(C), disc.colliders[0].rollingResistance());
      if (theta === 0) {
        disc.linearVelocity = [3, 0];
        disc.angularVelocity = 3 / r;
      }
      for (let f = 0; f < 30; f++) physics.step();
      const before = speed();
      for (let f = 0; f < 60; f++) physics.step();
      const acceleration = speed() - before,
        exact = theta === 0 ? -(2 / 3) * C * g : (2 / 3) * g * (Math.sin(theta) - C * Math.cos(theta));
      if (exact > 0 || theta === 0)
        assert.ok(
          Math.abs(acceleration / exact - 1) < (2 * delta) / r,
          `${theta} rad, r ${r}: ${acceleration} against ${exact} m/s^2`,
        );
      else assert.ok(Math.abs(speed()) < 1e-6, `${theta} rad, r ${r}: it holds (${speed()} m/s)`);
      physics.dispose();
    }
  }
});

test('a collider keeps its rolling resistance through a snapshot and a new outline, and refuses a negative one', () => {
  const physics = world(),
    ground = physics.addBody(null, {
      type: 'fixed',
      position: [0, 1],
      colliders: { shape: 'box', width: 40, height: 1 },
    }),
    disc = physics.addBody(null, {
      position: [0, 0.4],
      colliders: { shape: 'circle', radius: 0.1, rollingResistance: 0.2 },
    });
  disc.angularVelocity = 30;
  disc.linearVelocity = [3, 0];
  for (let f = 0; f < 10; f++) physics.step();
  const bytes = physics.snapshot(),
    run = () => {
      for (let f = 0; f < 20; f++) physics.step();
      return [...disc.position, disc.angularVelocity];
    },
    first = run();
  disc.colliders[0].setRollingResistance(0);
  physics.restore(bytes);
  assert.equal(disc.colliders[0].rollingResistance(), Math.fround(0.2));
  assert.deepEqual(run(), first, 'the restored world steps as the first did');
  // A concave outline: several kernel shapes in place of one.
  disc.colliders[0].setShape({
    shape: 'polygon',
    points: [
      [0, 0],
      [0.2, 0],
      [0.2, 0.1],
      [0.1, 0.1],
      [0.1, 0.2],
      [0, 0.2],
    ],
  });
  assert.equal(disc.colliders[0].rollingResistance(), Math.fround(0.2));
  assert.throws(() => disc.colliders[0].setRollingResistance(-1), RangeError);
  assert.throws(
    () => physics.addBody(null, { colliders: { shape: 'circle', radius: 1, rollingResistance: Number.NaN } }),
    RangeError,
  );
  void ground;
  physics.dispose();
});
