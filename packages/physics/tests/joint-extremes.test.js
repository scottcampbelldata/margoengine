// DYN-03 point 5 (docs/physics-parity-bar.md P3): joints at the ends of their documented range (docs/limits.md, "Joint
// extremes"). Across end-mass ratios 1/100 to 10,000, chains of 1 to 512 links, links of 2 mm to 200 m, whirls to 1,000
// rad/s and runs of 20,000 steps, nothing goes non-finite, the anchors stay within 0.1% of a link of each other and the
// energy never rises by more than 0.1% of the chain's m g L n; input outside the range is refused with a coded error.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

await Physics.load();

const G = 9.81;
/** v turned by the unit quaternion q. */
function turn([x, y, z, w], [vx, vy, vz]) {
  const tx = 2 * (y * vz - z * vy),
    ty = 2 * (z * vx - x * vz),
    tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx];
}

/**
 * A chain of `n` balls (radius L / 4) on ball joints, laid out level from a fixed post and let fall: the last ball weighs
 * `ratio` kg, the others 1 kg. Returns the largest anchor gap over L, the largest energy rise over m g L n, and whether
 * every reading stayed finite.
 */
function chain({ n = 8, L = 0.2, ratio = 1, steps = 600, type = 'spherical' }) {
  const physics = new Physics(null, {}),
    post = physics.addBody(null, { type: 'fixed', colliders: [] }),
    r = L / 4,
    links = [];
  let prev = post;
  for (let i = 0; i < n; i++) {
    const m = i === n - 1 ? ratio : 1,
      body = physics.addBody(null, {
        position: [(i + 0.5) * L, 0, 0],
        colliders: { shape: 'sphere', radius: r, mass: m },
      });
    physics.addJoint(prev, body, {
      type,
      axis: [0, 0, 1],
      anchorA: [i === 0 ? 0 : L / 2, 0, 0],
      anchorB: [-L / 2, 0, 0],
    });
    links.push({ body, m, I: 0.4 * m * r * r });
    prev = body;
  }
  const energy = () =>
    links.reduce((e, { body, m, I }) => {
      const v = body.linearVelocity,
        w = body.angularVelocity;
      return (
        e +
        0.5 * m * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) +
        0.5 * I * (w[0] ** 2 + w[1] ** 2 + w[2] ** 2) +
        m * G * body.position[1]
      );
    }, 0);
  const scale = links.reduce((s, { m }) => s + m, 0) * G * L * n,
    start = energy();
  let rise = 0,
    gap = 0,
    finite = true;
  for (let s = 0; s < steps && finite; s++) {
    physics.step(1 / 60);
    const e = energy();
    finite = Number.isFinite(e);
    rise = Math.max(rise, (e - start) / scale);
    let end = [0, 0, 0];
    for (const { body } of links) {
      const q = body.position,
        back = turn(body.rotation, [-L / 2, 0, 0]),
        front = turn(body.rotation, [L / 2, 0, 0]);
      gap = Math.max(gap, Math.hypot(q[0] + back[0] - end[0], q[1] + back[1] - end[1], q[2] + back[2] - end[2]) / L);
      end = [q[0] + front[0], q[1] + front[1], q[2] + front[2]];
    }
  }
  physics.dispose();
  return { finite, rise, gap };
}

const holds = (what, c) => {
  const got = chain(c);
  assert.ok(got.finite, `${what}: finite`);
  assert.ok(got.gap < 1e-3, `${what}: anchor gap ${got.gap} of a link`);
  assert.ok(got.rise < 1e-3, `${what}: energy rise ${got.rise} of m g L n`);
};

test('mass ratios 1/100 to 10,000 at the end of a chain', () => {
  for (const ratio of [0.01, 1, 100, 1e4]) holds(`end mass ${ratio}`, { ratio });
});

test('chains of 1 to 512 links', () => {
  for (const n of [1, 64]) holds(`${n} links`, { n });
  holds('512 links', { n: 512, steps: 120 });
});

test('links of 2 mm to 200 m', () => {
  for (const L of [0.002, 200]) holds(`${L} m links`, { L });
});

test('a long run: a double pendulum for 20,000 steps, on ball joints and on hinges', () => {
  for (const type of ['spherical', 'revolute']) holds(`${type}, 20,000 steps`, { n: 2, steps: 20000, type });
});

test('a whirl about a hinge to 1,000 rad/s: no energy gained, the anchor held, a spin about the centre kept exactly', () => {
  for (const [w, r] of [
    [10, 0.1],
    [100, 0.1],
    [1000, 0.1],
    [1000, 0],
  ]) {
    const physics = new Physics(null, { gravity: [0, 0, 0] }),
      post = physics.addBody(null, { type: 'fixed', colliders: [] }),
      ball = physics.addBody(null, { position: [r, 0, 0], colliders: { shape: 'sphere', radius: 0.05, mass: 1 } });
    physics.addJoint(post, ball, { type: 'revolute', axis: [0, 0, 1], anchorB: [-r, 0, 0] });
    ball.setAngularVelocity([0, 0, w]);
    ball.setLinearVelocity([0, r * w, 0]);
    let fastest = w,
      gap = 0;
    for (let i = 0; i < 600; i++) {
      physics.step(1 / 60);
      fastest = Math.max(fastest, ball.angularVelocity[2]);
      gap = Math.max(gap, Math.abs(Math.hypot(...ball.position) - r));
    }
    assert.ok(
      Number.isFinite(fastest) && fastest <= w * (1 + 1e-5),
      `${w} rad/s at ${r} m: no speed gained (${fastest})`,
    );
    assert.ok(gap < 1e-5, `${w} rad/s at ${r} m: anchor gap ${gap} m`);
    // An orbit at 10 rad/s keeps its speed; at 100 and above it loses some (docs/limits.md); a spin on the axis loses none.
    if (w === 10 || r === 0)
      assert.ok(ball.angularVelocity[2] > w * (1 - 1e-4), `${w} rad/s kept: ${ball.angularVelocity[2]}`);
    physics.dispose();
  }
});

test('out-of-range joint input is refused with a coded error naming the fix', () => {
  const physics = new Physics(null, {}),
    a = physics.addBody(null, { type: 'fixed', colliders: [] }),
    b = physics.addBody(null, { colliders: { shape: 'sphere', radius: 0.1, mass: 1 } });
  const refused = [
    [{ type: 'spherical', anchorA: [Number.NaN, 0, 0] }, /finite/],
    [{ type: 'spherical', anchorB: [Number.POSITIVE_INFINITY, 0, 0] }, /finite/],
    [{ type: 'revolute', axis: [0, 0, 0] }, /nonzero/],
    [{ type: 'revolute', axis: [0, 0, 1], limits: [1, -1] }, /min <= max/],
    [{ type: 'revolute', axis: [0, 0, 1], motor: { targetVelocity: 1, maxForce: -1 } }, /maxForce/],
    [{ type: 'revolute', axis: [0, 0, 1], motor: { targetVelocity: Number.NaN } }, /targetVelocity must be finite/],
    [{ type: 'revolute', axis: [0, 0, 1], motor: { targetPosition: Number.POSITIVE_INFINITY } }, /targetPosition/],
    [{ type: 'revolute', axis: [0, 0, 1], motor: { targetPosition: 1, stiffness: -5 } }, /stiffness .*energy/],
    [{ type: 'revolute', axis: [0, 0, 1], motor: { targetVelocity: 1, damping: -1 } }, /damping .*energy/],
    [{ type: 'spherical', breakForce: -1 }, /Break limits/],
    [{ type: 'rope', length: -1 }, /length/],
  ];
  for (const [options, message] of refused)
    assert.throws(() => physics.addJoint(a, b, options), { code: 'unsupported', message }, JSON.stringify(options));
  const ball = physics.addJoint(a, b, { type: 'spherical' });
  assert.throws(() => ball.setRotationMotor([0, 0, 0, 1], { targetVelocity: [0, Number.NaN, 0] }), {
    code: 'unsupported',
    message: /targetVelocity must be finite/,
  });
  physics.dispose();
});
