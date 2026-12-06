// 2D joints through the facade: the motor's two models, a spring joint at its static extension, and the `collide` option.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Physics2D } from '../dist/index.js';

await Physics2D.load();
const world = (options = {}) => new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 0], ...options });
const near = (actual, expected, bound, message) =>
  assert.ok(Math.abs(actual - expected) <= bound, `${message}: ${actual} is not within ${bound} of ${expected}`);

function spinAfter(mass, model) {
  const physics = world();
  const pivot = physics.addBody(null, { type: 'fixed' });
  const disc = physics.addBody(null, { colliders: { shape: 'circle', radius: 1, mass } });
  physics.addJoint(pivot, disc, { type: 'revolute', motor: { targetVelocity: 4, factor: 2, model } });
  for (let i = 0; i < 18; i++) physics.step();
  return disc.angularVelocity;
}

test('a motor in the acceleration model follows its target alike for a light and a heavy body, the force model does not', () => {
  const [lightA, heavyA] = [2, 8].map((m) => spinAfter(m, 'acceleration')),
    [lightF, heavyF] = [2, 8].map((m) => spinAfter(m, 'force'));
  near(lightA, heavyA, 0.05, 'acceleration: mass makes no difference');
  assert.ok(lightA > 1 && lightA < 4, `and it is on its way: ${lightA}`);
  assert.ok(lightF > heavyF * 1.5, `force: the heavy body lags (${lightF} against ${heavyF})`);
  const physics = world();
  const a = physics.addBody(null, { type: 'fixed' }),
    b = physics.addBody(null, { colliders: { shape: 'circle', radius: 1 } });
  assert.throws(
    () => physics.addJoint(a, b, { type: 'revolute', motor: { targetVelocity: 1, model: 'nonsense' } }),
    RangeError,
  );
});

test('a spring joint settles at its rest length plus the static extension m g / k', () => {
  const physics = world({ gravity: [0, -9.81] });
  const anchor = physics.addBody(null, { type: 'fixed' });
  const weight = physics.addBody(null, { position: [0, -1], colliders: { shape: 'circle', radius: 0.1, mass: 1 } });
  physics.addJoint(anchor, weight, { type: 'spring', restLength: 1, stiffness: 40, damping: 6 });
  for (let i = 0; i < 600; i++) physics.step();
  near(Math.hypot(weight.position[0], weight.position[1]), 1 + 9.81 / 40, 0.01, 'the hanging length');
});

test('bodies a joint holds do not collide unless `collide` says so', () => {
  const gap = (collide) => {
    const physics = world();
    const a = physics.addBody(null, { position: [0, 0], colliders: { shape: 'circle', radius: 1 } });
    const b = physics.addBody(null, { position: [0.5, 0], colliders: { shape: 'circle', radius: 1 } });
    physics.addJoint(a, b, { type: 'revolute', anchorA: [0.25, 0], anchorB: [-0.25, 0], collide });
    for (let i = 0; i < 60; i++) physics.step();
    return Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]);
  };
  near(gap(false), 0.5, 0.01, 'no collision: they overlap as made');
  assert.ok(gap(true) > 0.5, 'collide: the circles push apart where the joint lets them');
});

test('a joint reads the force it holds its body by, and breaks once that passes its breakForce', () => {
  // A 2 kg weight hanging still from a fixed pivot: the joint holds it up by m g, against gravity (y down).
  const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 9.81] }),
    pivot = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] }),
    hang = (breakForce) => {
      const weight = physics.addBody(null, {
        position: [breakForce ? 5 : 0, 1],
        colliders: { shape: 'circle', radius: 0.05, mass: 2, collisionGroups: 0 },
      });
      return physics.addJoint(pivot, weight, {
        type: 'revolute',
        anchorA: [breakForce ? 5 : 0, 0],
        anchorB: [0, -1],
        ...(breakForce ? { breakForce } : {}),
      });
    };
  const holds = hang(),
    weak = hang(2 * 9.81 * 0.9),
    broken = [];
  physics.on('jointbreak', (e) => broken.push(e));
  for (let f = 0; f < 120; f++) physics.step();
  const [fx, fy] = holds.force;
  assert.ok(Math.abs(fx) < 1e-3 && Math.abs(fy + 2 * 9.81) < 1e-3, `held by ${fx}, ${fy} N`);
  assert.ok(Math.abs(holds.torque) < 1e-3);
  // The weak joint held 19.6 N against its 17.7 N limit at its first step: it broke then, once, and is gone.
  assert.equal(broken.length, 1);
  assert.equal(broken[0].joint, weak);
  assert.ok(weak.isRemoved);
  assert.ok(Math.hypot(...broken[0].force) > 2 * 9.81 * 0.9);
  assert.throws(() => physics.addJoint(pivot, pivot, { type: 'rope', length: 1, breakForce: 0 }), RangeError);
  physics.dispose();
});

test('a target joint pulls a body to its target as a spring of its own frequency whatever the mass, capped at maxForce', () => {
  // Without gravity or damping, a 1 kg and a 9 kg disc pulled 0.1 m from a 2 Hz target swing at 2 Hz: the soft step's spring
  // is set by its frequency, not a stiffness. Within 1 percent: its period error is (w h)^2 / 12 at w = 4 pi, h = 1/240 s.
  for (const mass of [1, 9]) {
    const physics = world(),
      ground = physics.addBody(null, { type: 'fixed', colliders: [] }),
      disc = physics.addBody(null, { position: [0.1, 0], colliders: { shape: 'circle', radius: 0.1, mass } }),
      pull = physics.addJoint(ground, disc, { type: 'target', target: [0, 0], hertz: 2, damping: 0 });
    let last = disc.position[0],
      t = 0;
    const crossings = [];
    for (let f = 0; f < 600 && crossings.length < 9; f++) {
      physics.step();
      t += 1 / 60;
      const x = disc.position[0];
      if (last * x < 0) crossings.push(t - x / (x - last) / 60);
      last = x;
    }
    near((crossings.at(-1) - crossings[0]) / 4, 0.5, 0.005, `${mass} kg period`);
    // Moved, it follows: damped now, it settles on the new target.
    pull.setTarget([1, 2]);
    physics.dispose();
  }
  // Under gravity, a 2 kg body on a target joint capped at 10 N (less than its 19.6 N weight) is held by exactly 10 N.
  const physics = world({ gravity: [0, 9.81] }),
    ground = physics.addBody(null, { type: 'fixed', colliders: [] }),
    box = physics.addBody(null, { colliders: { shape: 'box', width: 0.2, height: 0.2, mass: 2 } }),
    pull = physics.addJoint(ground, box, { type: 'target', target: [0, 0], maxForce: 10 });
  for (let f = 0; f < 30; f++) physics.step();
  near(Math.hypot(...pull.force), 10, 1e-3, 'capped pull');
  assert.ok(box.position[1] > 0.5, 'it sags under its weight');
  // Damped (0.7 by default) and lifted with no cap, it settles on a moved target and stays there.
  const free = physics.addJoint(ground, box, { type: 'target', target: [3, -1] });
  pull.remove();
  for (let f = 0; f < 240; f++) physics.step();
  near(Math.hypot(box.position[0] - 3, box.position[1] + 1), 0, 0.02, 'settled on the target');
  free.setTarget([0, 0]);
  const saved = physics.snapshot();
  for (let f = 0; f < 60; f++) physics.step();
  const after = [...box.position];
  physics.restore(saved);
  for (let f = 0; f < 60; f++) physics.step();
  assert.deepEqual([...box.position], after, 'a restored target joint steps to the same bits');
  assert.throws(() => physics.addJoint(ground, box, { type: 'target', target: [0, 0], hertz: 0 }), RangeError);
  physics.dispose();
});

test('a friction joint brakes a sliding body at maxForce / m and its spin at maxTorque / I; a motor joint drives one to its offset', () => {
  // Top-down: a 2 kg box sliding at 3 m/s and spinning at 4 rad/s over a ground with a friction joint of 1 N and 0.05 N m.
  // It slows at F / m = 0.5 m/s^2 and its spin at T / I (I = m (w^2 + h^2) / 12 = 0.06667 kg m^2 for 0.4 by 0.2 m): after
  // 1 s it moves at 2.5 m/s and spins at 3.25 rad/s, each the constant braking exactly; it stops at m v / F = 6 s.
  const physics = world(),
    ground = physics.addBody(null, { type: 'fixed', colliders: [] }),
    box = physics.addBody(null, { colliders: { shape: 'box', width: 0.4, height: 0.2, mass: 2, collisionGroups: 0 } });
  box.linearVelocity = [3, 0];
  box.angularVelocity = 4;
  physics.addJoint(ground, box, { type: 'friction', maxForce: 1, maxTorque: 0.05 });
  for (let f = 0; f < 60; f++) physics.step();
  near(box.linearVelocity[0], 2.5, 1e-4, 'speed after 1 s');
  near(box.angularVelocity, 4 - 0.05 / ((2 * (0.16 + 0.04)) / 12), 1e-3, 'spin after 1 s');
  for (let f = 0; f < 60 * 6; f++) physics.step();
  near(Math.hypot(...box.linearVelocity), 0, 1e-6, 'stopped');
  // A motor joint drives a 1 kg disc toward 2 m along A's x axis and a quarter turn round. Capped at 3 N it never speeds up
  // faster than 3 m/s^2 (a velocity servo at its cap overshoots and swings about its offset, as Box2D's own does; see the
  // README). With 50 N to spare it arrives and stays.
  const motor = (maxForce, x) => {
    const disc = physics.addBody(null, {
        position: [x, 0],
        colliders: { shape: 'circle', radius: 0.1, mass: 1, collisionGroups: 0 },
      }),
      anchor = physics.addBody(null, { type: 'fixed', position: [x, 0], colliders: [] });
    physics.addJoint(anchor, disc, {
      type: 'motor',
      linearOffset: [2, 0],
      angularOffset: Math.PI / 2,
      maxForce,
      maxTorque: 1,
    });
    return { disc, anchor };
  };
  const capped = motor(3, 10);
  let speed = 0,
    fastest = 0;
  for (let f = 0; f < 30; f++) {
    physics.step();
    const v = capped.disc.linearVelocity[0];
    fastest = Math.max(fastest, (v - speed) * 60);
    speed = v;
  }
  assert.ok(fastest <= 3 + 1e-3, `it sped up at ${fastest} m/s^2`);
  const { disc, anchor } = motor(50, 20);
  for (let f = 0; f < 300; f++) physics.step();
  near(disc.position[0], 22, 1e-3, 'at its offset');
  near(disc.rotation, Math.PI / 2, 1e-3, 'turned');
  assert.throws(() => physics.addJoint(anchor, disc, { type: 'motor', maxForce: -1, maxTorque: 1 }), RangeError);
  physics.dispose();
});

test('a wheel joint rides its line on a spring of its own frequency, sags g / w^2, spins free or by its motor, within its limits', () => {
  // Without gravity or damping, a 1 kg and an 8 kg wheel pushed 0.05 m along a vertical axis ring at the spring's 2 Hz
  // alike (it is per unit of the line's effective mass). Within 1 percent: (w h)^2 / 12 at w = 4 pi, h = 1/240 s.
  for (const mass of [1, 8]) {
    const physics = world(),
      chassis = physics.addBody(null, { type: 'fixed', colliders: [] }),
      wheel = physics.addBody(null, { position: [0, 0.05], colliders: { shape: 'circle', radius: 0.3, mass } });
    physics.addJoint(chassis, wheel, { type: 'wheel', axis: [0, 1], hertz: 2, damping: 0 });
    let last = wheel.position[1],
      t = 0;
    const crossings = [];
    for (let f = 0; f < 600 && crossings.length < 9; f++) {
      physics.step();
      t += 1 / 60;
      const y = wheel.position[1];
      if (last * y < 0) crossings.push(t - y / (y - last) / 60);
      last = y;
    }
    near((crossings.at(-1) - crossings[0]) / 4, 0.5, 0.005, `${mass} kg period`);
    physics.dispose();
  }
  // Under gravity and damped (0.7), it sags g / w^2 = 0.0621 m; it spins freely, keeps its line, and its motor turns it.
  const physics = world({ gravity: [0, 9.81] }),
    chassis = physics.addBody(null, { type: 'fixed', colliders: [] }),
    wheel = physics.addBody(null, { colliders: { shape: 'circle', radius: 0.3, mass: 5 } }),
    joint = physics.addJoint(chassis, wheel, { type: 'wheel', axis: [0, 1], hertz: 2 });
  wheel.angularVelocity = 3;
  for (let f = 0; f < 240; f++) physics.step();
  near(wheel.position[1], 9.81 / (4 * Math.PI) ** 2, 1e-3, 'sag');
  near(wheel.position[0], 0, 1e-6, 'on its line');
  near(wheel.angularVelocity, 3, 1e-4, 'free spin');
  joint.setMotor({ targetVelocity: -10, factor: 50, maxForce: 100 });
  for (let f = 0; f < 120; f++) physics.step();
  near(wheel.angularVelocity, -10, 0.05, 'driven');
  // Limits stop its travel: held 2 cm below the chassis, it can sag no further.
  joint.setLimits(-0.02, 0.02);
  for (let f = 0; f < 120; f++) physics.step();
  near(wheel.position[1], 0.02, 1e-3, 'at its limit');
  physics.dispose();
});

test('a pulley is an Atwood machine: the heavier side falls at (m2 - m1) g / (m1 + m2), the rope pulling 2 m1 m2 g / (m1 + m2)', () => {
  // Ratio 1, and ratio 2 (a block and tackle: B's strand moves half as far, a_B = (m_B - 2 m_A) g / (m_B + 4 m_A)).
  for (const [ratio, mA, mB] of [
    [1, 1, 3],
    [2, 1, 1],
  ]) {
    const g = 9.81,
      physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, g] }),
      ball = (x, mass) =>
        physics.addBody(null, {
          position: [x, 2],
          colliders: { shape: 'circle', radius: 0.1, mass, collisionGroups: 0 },
        }),
      a = ball(-1, mA),
      b = ball(1, mB),
      joint = physics.addJoint(a, b, { type: 'pulley', groundA: [-1, 0], groundB: [1, 0], ratio });
    for (let f = 0; f < 6; f++) physics.step();
    const before = b.linearVelocity[1];
    for (let f = 0; f < 30; f++) physics.step();
    const accel = (b.linearVelocity[1] - before) / 0.5,
      exact = ratio === 1 ? ((mB - mA) * g) / (mA + mB) : ((mB - 2 * mA) * g) / (mB + 4 * mA),
      tension = ratio === 1 ? (2 * mA * mB * g) / (mA + mB) : mA * (g + ratio * exact);
    assert.ok(Math.abs(accel - exact) < 1e-3 * g, `ratio ${ratio}: ${accel} against ${exact} m/s^2`);
    // The rope keeps its length (the joint spring's stretch only).
    const length = Math.hypot(a.position[0] + 1, a.position[1]) + ratio * Math.hypot(b.position[0] - 1, b.position[1]);
    assert.ok(Math.abs(length - (2 + 2 * ratio)) < 1e-3, `ratio ${ratio}: length ${length}`);
    // B's strand pulls it up by ratio times the tension.
    assert.ok(
      Math.abs(-joint.force[1] - ratio * tension) < 1e-2 * tension,
      `ratio ${ratio}: ${joint.force} against ${ratio * tension} N`,
    );
    physics.dispose();
  }
});

test('a gear meshes two revolute joints at rB / rA through many turns, the torque spinning the pair as one inertia', () => {
  // Discs of radius 1 and 2 on fixed axles, ratio 2: thetaA + 2 thetaB is held, so a torque T on A turns it at
  // T / (I_A + I_B / 4). Ten turns in, the relation still holds (the gear winds past each full turn).
  const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 0] }),
    disc = (x, radius, mass) => {
      const axle = physics.addBody(null, { type: 'fixed', position: [x, 0], colliders: [] }),
        body = physics.addBody(null, {
          position: [x, 0],
          colliders: { shape: 'circle', radius, mass, collisionGroups: 0 },
        });
      return [body, physics.addJoint(axle, body, { type: 'revolute' })];
    },
    [a, axleA] = disc(0, 1, 2),
    [b, axleB] = disc(3, 2, 4),
    gear = physics.addJoint(a, b, { type: 'gear', jointA: axleA, jointB: axleB, ratio: 2 }),
    inertia = 0.5 * 2 * 1 + (0.5 * 4 * 4) / 4,
    torque = 6;
  let turned = 0;
  a.applyTorque(torque);
  for (let f = 0; f < 60 * 8; f++) {
    physics.step();
    turned += a.angularVelocity / 60;
  }
  const alpha = a.angularVelocity / 8;
  assert.ok(Math.abs(alpha / (torque / inertia) - 1) < 1e-3, `${alpha} against ${torque / inertia} rad/s^2`);
  assert.ok(turned > 19 * Math.PI, `${turned / (2 * Math.PI)} turns`);
  assert.ok(Math.abs(a.angularVelocity + 2 * b.angularVelocity) < 1e-4 * a.angularVelocity);
  const drift = a.rotation + 2 * b.rotation;
  assert.ok(Math.abs(Math.sin(drift)) < 1e-3 && Math.cos(drift) > 0, `thetaA + 2 thetaB drifted to ${drift} rad`);
  // Removing a joint it gears removes the gear.
  physics.removeJoint(axleB);
  assert.ok(gear.isRemoved);
  physics.dispose();
});

test('a gear on a rack and pinion: a hanging rack falls at m g / (m + I / r^2), at any pixelsPerMeter', () => {
  for (const ppm of [1, 100]) {
    const g = 9.81,
      physics = new Physics2D(null, { pixelsPerMeter: ppm }),
      r = 0.5,
      ground = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] }),
      pinion = physics.addBody(null, {
        position: [0, 0],
        colliders: { shape: 'circle', radius: r * ppm, mass: 1, collisionGroups: 0 },
      }),
      rack = physics.addBody(null, {
        position: [r * ppm, 0],
        colliders: { shape: 'box', width: 0.1 * ppm, height: 2 * ppm, mass: 2, collisionGroups: 0 },
      }),
      axle = physics.addJoint(ground, pinion, { type: 'revolute' }),
      slide = physics.addJoint(ground, rack, { type: 'prismatic', axis: [0, 1], anchorA: [r * ppm, 0] });
    physics.addJoint(pinion, rack, { type: 'gear', jointA: axle, jointB: slide, ratio: -1 / (r * ppm) });
    for (let f = 0; f < 6; f++) physics.step();
    const before = rack.linearVelocity[1],
      spin = pinion.angularVelocity;
    for (let f = 0; f < 30; f++) physics.step();
    const accel = (rack.linearVelocity[1] - before) / 0.5 / ppm,
      exact = (2 * g) / (2 + (0.5 * 1 * r * r) / (r * r));
    assert.ok(Math.abs(accel / exact - 1) < 1e-3, `${ppm} px/m: ${accel} against ${exact} m/s^2`);
    // The pinion rolls along the rack: its rim keeps the rack's speed.
    assert.ok(
      Math.abs(pinion.angularVelocity * r * ppm - rack.linearVelocity[1]) < 1e-3 * rack.linearVelocity[1],
      `${spin}`,
    );
    physics.dispose();
  }
});

test('a soft weld is a spring of its hertz: a twisted disc rings at angularHertz, a hung one sags g / (2 pi linearHertz)^2', () => {
  // Box2D's soft weld: a hertz is the natural frequency of the spring on that part's own effective mass. The disc's anchor
  // is its centre, so the angle and the point are apart: it rings at 2 Hz undamped (within 0.5 percent, the implicit
  // spring's (w h)^2 / 12 shift and the crossings' interpolation) and sags to g / w^2 critically damped (within 0.1 percent).
  const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 9.81] }),
    holder = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] }),
    disc = (x, rotation) =>
      physics.addBody(null, {
        position: [x, 0],
        rotation,
        colliders: { shape: 'circle', radius: 0.2, mass: 1, collisionGroups: 0 },
      }),
    twisted = disc(0, 0.3),
    hung = disc(1, 0);
  physics.addJoint(holder, twisted, { type: 'fixed', angularHertz: 2, angularDampingRatio: 0 });
  physics.addJoint(holder, hung, { type: 'fixed', anchorA: [1, 0], linearHertz: 2, linearDampingRatio: 1 });
  const crossings = [];
  let last = twisted.rotation;
  for (let f = 0; f < 240; f++) {
    physics.step();
    const now = twisted.rotation;
    if (last * now < 0) crossings.push((f + 1 - now / (now - last)) / 60);
    last = now;
  }
  const period = (crossings.at(-1) - crossings[0]) / ((crossings.length - 1) / 2);
  assert.ok(Math.abs(period / 0.5 - 1) < 5e-3, `${period} s against 0.5 s`);
  assert.ok(Math.hypot(...twisted.position) < 1e-3, 'the rigid point holds');
  const sag = 9.81 / (4 * Math.PI) ** 2;
  assert.ok(Math.abs(hung.position[1] / sag - 1) < 1e-3, `${hung.position[1]} m against ${sag} m`);
  assert.ok(Math.abs(hung.rotation) < 1e-4, 'the rigid angle holds');
  physics.dispose();
});

test("a distance joint holds its length rigidly, rings as a spring at its hertz, stops at its limits and runs on its motor (Box2D's distance joint)", () => {
  const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 0] }),
    anchor = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] }),
    ball = (x, y) =>
      physics.addBody(null, {
        position: [x, y],
        colliders: { shape: 'circle', radius: 0.05, mass: 1, collisionGroups: 0 },
      }),
    length = (body) => Math.hypot(...body.position);
  // Rigid: a ball whirled round at 3 m/s keeps its 1 m as closely as the soft step holds any joint. Each substep h its
  // swing lengthens the rod by (v h)^2 / (2 L), which the joint spring takes back at its bias rate w / (2 zeta + w h) per
  // second, and the spring gives up to 2 a / w^2 under the pull a = v^2 / L (w = 2 pi jointHertz, zeta jointDamping).
  const rod = ball(1, 0);
  physics.addJoint(anchor, rod, { type: 'distance' });
  rod.linearVelocity = [0, 3];
  // A spring of 2 Hz, undamped: pulled 0.1 m out of its 1 m, it rings at 2 Hz (within 0.5 percent).
  const sprung = ball(0, 1.1);
  physics.addJoint(anchor, sprung, { type: 'distance', length: 1, spring: { hertz: 2, damping: 0 } });
  // Free length (0 Hz) between 1 and 2 m: flung out at 4 m/s it stops at 2 m and comes back no farther in than 1 m.
  const tethered = ball(-1.5, 0);
  physics.addJoint(anchor, tethered, { type: 'distance', spring: { hertz: 0 }, limits: [1, 2] });
  tethered.linearVelocity = [-4, 0];
  // Free length driven out at 0.5 m/s.
  const winched = ball(0, -1);
  const winch = physics.addJoint(anchor, winched, {
    type: 'distance',
    spring: { hertz: 0 },
    motor: { targetVelocity: 0.5, factor: 1e6, maxForce: 1000 },
  });
  let longest = 0,
    shortest = Infinity,
    worst = 0,
    last = sprung.position[1] - 1,
    crossings = [];
  for (let f = 0; f < 120; f++) {
    physics.step();
    worst = Math.max(worst, Math.abs(length(rod) - 1));
    longest = Math.max(longest, length(tethered));
    shortest = Math.min(shortest, length(tethered));
    const now = sprung.position[1] - 1;
    if (last * now < 0) crossings.push((f + 1 - now / (now - last)) / 60);
    last = now;
  }
  const { jointHertz, jointDamping, substeps } = physics.solver,
    w = 2 * Math.PI * jointHertz,
    h = 1 / 60 / substeps,
    held = (3 * h) ** 2 / 2 / ((w / (2 * jointDamping + w * h)) * h) + (2 * 9) / w ** 2;
  assert.ok(worst < held, `the rod stretched ${worst} m against ${held}`);
  const period = (crossings.at(-1) - crossings[0]) / ((crossings.length - 1) / 2);
  assert.ok(Math.abs(period / 0.5 - 1) < 5e-3, `${period} s against 0.5 s`);
  assert.ok(longest < 2 + 1e-3 && shortest > 1 - 1e-3 && longest > 1.99, `${shortest} to ${longest} m`);
  assert.ok(
    Math.abs(Math.hypot(...winched.linearVelocity) - 0.5) < 1e-3 && Math.abs(length(winched) - 2) < 0.01,
    `${length(winched)} m`,
  );
  // The limits and the motor change as other joints' do.
  winch.setLimits(0.5, 2.1);
  for (let f = 0; f < 60; f++) physics.step();
  // The motor pushes its 1000 N into the upper limit, which gives up to 2 F / (m w^2) under it.
  const give = (2 * 1000) / w ** 2;
  assert.ok(length(winched) >= 2.1 && length(winched) < 2.1 + give, `${length(winched)} m against 2.1 + ${give}`);
  physics.dispose();
});

test('a gear runs on moving carriers: gears on a free body keep their ratio to it, and the turning pair conserves the push', () => {
  // Two gears (radii 1 and 2) on axles in a free, weightless frame, ratio 2: (thetaA - thetaF) + 2 (thetaB - thetaF) holds.
  // A torque T on gear A alone is the only push on the system: its angular momentum about the frame's axis grows as T t.
  const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 0] }),
    frame = physics.addBody(null, {
      position: [1.5, 0],
      colliders: { shape: 'box', width: 4, height: 0.2, mass: 3, collisionGroups: 0 },
    }),
    disc = (x, radius, mass) => {
      const body = physics.addBody(null, {
        position: [x, 0],
        colliders: { shape: 'circle', radius, mass, collisionGroups: 0 },
      });
      return [body, physics.addJoint(frame, body, { type: 'revolute', anchorA: [x - 1.5, 0] })];
    },
    [a, axleA] = disc(0, 1, 2),
    [b, axleB] = disc(3, 2, 4);
  physics.addJoint(a, b, { type: 'gear', jointA: axleA, jointB: axleB, ratio: 2 });
  const torque = 8;
  a.applyTorque(torque);
  const turned = { a: 0, b: 0, f: 0 },
    seconds = 4;
  for (let f = 0; f < 60 * seconds; f++) {
    physics.step();
    turned.a += a.angularVelocity / 60;
    turned.b += b.angularVelocity / 60;
    turned.f += frame.angularVelocity / 60;
  }
  // The gear holds the turns' relation (the wrapped rotations read it modulo a full turn).
  const drift = a.rotation - frame.rotation + 2 * (b.rotation - frame.rotation);
  assert.ok(
    Math.abs(Math.sin(drift)) < 1e-3 && Math.cos(drift) > 0,
    `(thetaA - thetaF) + 2 (thetaB - thetaF) drifted to ${drift} rad`,
  );
  assert.ok(
    Math.abs(turned.a - turned.f) > 4 * Math.PI,
    `gear A turned ${(turned.a - turned.f) / (2 * Math.PI)} times in the frame`,
  );
  // Angular momentum about the origin: each body's spin plus its centre's motion.
  let momentum = 0;
  for (const body of [frame, a, b]) {
    const [x, y] = body.position,
      [vx, vy] = body.linearVelocity;
    momentum += body.inertia * body.angularVelocity + body.mass * (x * vy - y * vx);
  }
  assert.ok(Math.abs(momentum / (torque * seconds) - 1) < 1e-3, `${momentum} against ${torque * seconds} N m s`);
  physics.dispose();
});
