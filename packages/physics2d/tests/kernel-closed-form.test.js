// Three kernel features checked against closed forms, through the public API, on both Wasm builds (SIMD and scalar): the
// gear joint, the distance joint's spring and rolling resistance. Commit 59d4e4a66e found the committed Wasm without them
// and no test noticed. Each build runs in a process of its own (a page loads one kernel), prints its measurements as JSON
// and this file asserts them. KERNEL_WASM_DIR, when set, loads that folder's physics2d.wasm / physics2d-scalar.wasm instead
// of the shipped ones (how the tests were shown to fail on the old bytes).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const index = new URL('../dist/index.js', import.meta.url).href;
const dir = process.env.KERNEL_WASM_DIR;

const script = (simd) => `
  const { Physics2D } = await import(${JSON.stringify(index)});
  const { readFileSync } = await import('node:fs');
  const wasm = ${JSON.stringify(dir ?? null)} === null ? undefined : readFileSync(${JSON.stringify(dir ?? '')} + (${simd} ? '/physics2d.wasm' : '/physics2d-scalar.wasm'));
  await Physics2D.load({ simd: ${simd}, wasm });
  const out = {};
  // A feature the loaded Wasm lacks fails its own test, not the others.
  const attempt = (name, make) => { try { out[name] = make(); } catch (error) { out[name] = { error: String(error) }; } };
  const dt = 1 / 60;
  const world = (gravity) => new Physics2D(null, { gravity, pixelsPerMeter: 1, interpolate: false });

  // Gear: two discs on fixed pivots, geared at ratio r, the first spun free (no motor) with the second at rest.
  // Moment of inertia of a disc I = m R^2 / 2 (a body's mass m, a circle's radius R).
  attempt('gear', () => [2.5, -0.5].map((ratio) => {
    const physics = world([0, 0]);
    const ground = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] });
    const make = (x, radius, mass) => physics.addBody(null, { position: [x, 0], canSleep: false, colliders: { shape: 'circle', radius, mass, sensor: true } });
    const a = make(-2, 0.5, 1), b = make(2, 0.8, 3);
    const pivotA = physics.addJoint(ground, a, { type: 'revolute', anchorA: [-2, 0], anchorB: [0, 0] });
    const pivotB = physics.addJoint(ground, b, { type: 'revolute', anchorA: [2, 0], anchorB: [0, 0] });
    physics.addJoint(a, b, { type: 'gear', jointA: pivotA, jointB: pivotB, ratio });
    const w0 = 3;
    a.angularVelocity = w0;
    const turns = [0, 0];
    let last = [a.rotation, b.rotation];
    for (let i = 0; i < 300; i++) {
      physics.step();
      // The turn of each, unwrapped (rotation may wrap).
      for (const [k, body] of [a, b].entries()) {
        let d = body.rotation - last[k];
        d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
        turns[k] += d;
        last[k] = body.rotation;
      }
    }
    const result = { ratio, w0, wa: a.angularVelocity, wb: b.angularVelocity, turnA: turns[0], turnB: turns[1], ia: 0.5 * 1 * 0.25, ib: 0.5 * 3 * 0.64 };
    physics.dispose();
    return result;
  }));

  // The same gear on a carrier that spins (gears on a car's body: the gear holds the discs' turns relative to it), the
  // carrier too heavy for the gear to turn it. The discs' speeds relative to the carrier follow the same law.
  attempt('carried', () => {
    const physics = world([0, 0]);
    const make = (x, radius, mass, type) => physics.addBody(null, { type, position: [x, 0], canSleep: false, colliders: { shape: 'circle', radius, mass, sensor: true } });
    const carrier = make(0, 4, 1e6, 'dynamic'), a = make(-2, 0.5, 1, 'dynamic'), b = make(2, 0.8, 3, 'dynamic');
    carrier.angularVelocity = 1;
    a.angularVelocity = 1;
    b.angularVelocity = 1;
    const pivotA = physics.addJoint(carrier, a, { type: 'revolute', anchorA: [-2, 0], anchorB: [0, 0] });
    const pivotB = physics.addJoint(carrier, b, { type: 'revolute', anchorA: [2, 0], anchorB: [0, 0] });
    physics.addJoint(a, b, { type: 'gear', jointA: pivotA, jointB: pivotB, ratio: 2.5 });
    a.angularVelocity = 1 + 3;
    for (let i = 0; i < 300; i++) physics.step();
    const result = { ratio: 2.5, w0: 3, wa: a.angularVelocity - carrier.angularVelocity, wb: b.angularVelocity - carrier.angularVelocity, ia: 0.5 * 0.25, ib: 0.5 * 3 * 0.64 };
    physics.dispose();
    return result;
  });

  // Distance joint with a spring: a mass pulled out to 1 m past the length, let go, in no gravity.
  const spring = (kind, mass, damping) => {
    const physics = world([0, 0]);
    // At the default substeps: the kernel steps a spring by its exact map (joint.rs spring_step, KB-PHYS2D-SPRINGLOSS1);
    // the soft step's implicit row lost 22 percent of the amplitude a cycle here.
    const anchor = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] });
    const weight = physics.addBody(null, { position: [3, 0], canSleep: false, colliders: { shape: 'circle', radius: 0.1, mass, sensor: true } });
    if (kind === 'distance') physics.addJoint(anchor, weight, { type: 'distance', length: 2, spring: { hertz: 1.5, damping } });
    else physics.addJoint(anchor, weight, { type: 'spring', restLength: 2, stiffness: mass * (2 * Math.PI * 1.5) ** 2, damping: 2 * damping * mass * 2 * Math.PI * 1.5 });
    const x = [];
    for (let i = 0; i < 600; i++) {
      physics.step();
      x.push(weight.position[0] - 2);
    }
    physics.dispose();
    return x;
  };
  attempt('spring', () => {
    const all = {};
    for (const kind of ['distance', 'spring'])
      for (const [mass, damping] of [[1, 0], [4, 0], [1, 0.1]]) all[kind + ':' + mass + ':' + damping] = spring(kind, mass, damping);
    return all;
  });

  // A chain of 20 balls of 1 kg on distance springs of 0.5 m, a 100 kg ball on the end, hung from a fixed point and let
  // fall from level (y down), springs far stiffer than the substep follows (KB-PHYS2D-STIFFCHAIN1): the most kinetic and
  // gravitational energy it ever has, from 0 at rest, and its fastest ball.
  const chain = (hertz, substeps) => {
    const physics = world([0, 9.81]);
    physics.setSolver({ substeps });
    let prev = physics.addBody(null, { type: 'fixed', position: [0, 0], colliders: [] });
    const balls = [];
    for (let i = 0; i < 20; i++) {
      const mass = i === 19 ? 100 : 1;
      const ball = physics.addBody(null, { position: [0.5 * (i + 1), 0], canSleep: false, colliders: { shape: 'circle', radius: 0.05, mass, sensor: true } });
      physics.addJoint(prev, ball, { type: 'distance', length: 0.5, spring: { hertz, damping: 0 } });
      balls.push([ball, mass]);
      prev = ball;
    }
    let most = -Infinity, fastest = 0;
    for (let i = 0; i < 600; i++) {
      physics.step();
      let energy = 0;
      for (const [ball, mass] of balls) {
        const [vx, vy] = ball.linearVelocity;
        energy += 0.5 * mass * (vx * vx + vy * vy) - mass * 9.81 * ball.position[1];
        fastest = Math.max(fastest, Math.hypot(vx, vy));
      }
      most = Math.max(most, energy);
    }
    physics.dispose();
    return { hertz, substeps, most, fastest };
  };
  attempt('stiffChain', () => [[80, 1], [1000, 1], [1000, 4]].map(([hertz, substeps]) => chain(hertz, substeps)));

  // Rolling resistance: a disc rolling on a floor, 5 m/s and no slip, with and without it.
  const roll = (coefficient) => {
    const physics = world([0, 9.81]);
    physics.addBody(null, { type: 'fixed', position: [0, 0.5], colliders: { shape: 'box', width: 4000, height: 1, friction: 1 } });
    const wheel = physics.addBody(null, {
      position: [0, -0.5], linearVelocity: [5, 0], angularVelocity: 10, canSleep: false,
      colliders: { shape: 'circle', radius: 0.5, mass: 1, friction: 1, rollingResistance: coefficient },
    });
    const speed = [];
    for (let i = 0; i < 480; i++) {
      physics.step();
      speed.push([wheel.linearVelocity[0], wheel.angularVelocity]);
    }
    physics.dispose();
    return speed;
  };
  attempt('roll', () => ({ none: roll(0), mu: roll(0.1) }));
  console.log(JSON.stringify(out));
`;

const measure = (simd) =>
  JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', script(simd)], {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    })
      .trim()
      .split('\n')
      .pop(),
  );

const builds = [
  ['SIMD', true],
  ['scalar', false],
];
const results = new Map(builds.map(([name, simd]) => [name, measure(simd)]));

const near = (actual, expected, relative, what) =>
  assert.ok(
    Math.abs(actual - expected) <= relative * Math.abs(expected),
    `${what}: ${actual}, expected ${expected} within ${relative * 100}%`,
  );

for (const [name] of builds) {
  const m = () => results.get(name);

  test(`${name}: gear joint holds its ratio between two driven discs (Planck.js's gear joint)`, () => {
    assert.equal(m().gear.error, undefined, 'the gear joint is in the loaded Wasm');
    for (const g of m().gear) {
      // The gear holds thetaA + ratio * thetaB constant, so wA = -ratio * wB, and the turns obey it too.
      near(g.wa, -g.ratio * g.wb, 0.01, `ratio ${g.ratio}: wA = -ratio * wB`);
      near(g.turnA, -g.ratio * g.turnB, 0.01, `ratio ${g.ratio}: the turns`);
      // A rigid impulse P along the row (1 on A, ratio on B) from rest: wA = w0 - P / IA and wB = -P ratio / IB with
      // wA + ratio wB = 0, so P = w0 / (1 / IA + ratio^2 / IB) and wA = w0 ratio^2 IA / (IB + ratio^2 IA).
      const expected = (g.w0 * g.ratio ** 2 * g.ia) / (g.ib + g.ratio ** 2 * g.ia);
      near(g.wa, expected, 0.01, `ratio ${g.ratio}: the speed the impulse leaves A at`);
      assert.equal(Math.sign(g.wb), -Math.sign(g.ratio) * Math.sign(g.wa), 'a negative ratio turns them the same way');
    }
  });

  test(`${name}: a gear on a spinning carrier holds the same ratio between the discs' turns relative to it`, () => {
    assert.equal(m().carried.error, undefined, 'a gear on a moving carrier is in the loaded Wasm');
    const g = m().carried;
    near(g.wa, -g.ratio * g.wb, 0.01, 'wA = -ratio * wB, relative to the carrier');
    near(
      g.wa,
      (g.w0 * g.ratio ** 2 * g.ia) / (g.ib + g.ratio ** 2 * g.ia),
      0.01,
      'the relative speed the impulse leaves A at',
    );
  });

  test(`${name}: a distance joint's spring rings at 1 / (2 pi sqrt(m / k)) and decays as exp(-zeta omega t)`, () => {
    assert.equal(m().spring.error, undefined, "the distance joint's spring is in the loaded Wasm");
    const dt = 1 / 60;
    // Peaks of x(t) = A exp(-zeta omega t) cos(omega_d t), omega_d = omega sqrt(1 - zeta^2): the first at t = 0, then every
    // 2 pi / omega_d, each A exp(-2 pi zeta / sqrt(1 - zeta^2)) of the last. Stiffness k = m omega^2 (the joint's hertz is
    // per unit of mass), so T = 2 pi sqrt(m / k) = 1 / hertz whatever the mass.
    const peaks = (x) => {
      const out = [];
      for (let i = 1; i < x.length - 1; i++)
        if (x[i] > x[i - 1] && x[i] >= x[i + 1] && x[i] > 1e-3) {
          // Parabolic peak position and height.
          const a = x[i - 1],
            b = x[i],
            c = x[i + 1],
            shift = (0.5 * (a - c)) / (a - 2 * b + c);
          out.push({ t: (i + shift) * dt, height: b - 0.25 * (a - c) * shift });
        }
      return out;
    };
    const hertz = 1.5,
      omega = 2 * Math.PI * hertz;
    for (const kind of ['distance', 'spring']) {
      for (const mass of [1, 4]) {
        const p = peaks(m().spring[`${kind}:${mass}:0`]);
        assert.ok(p.length >= 5, `${kind}: ${p.length} peaks`);
        const period = (p[p.length - 1].t - p[0].t) / (p.length - 1);
        near(period, 2 * Math.PI * Math.sqrt(mass / (mass * omega * omega)), 0.02, `${kind}, ${mass} kg: the period`);
        const kept = (p[p.length - 1].height / p[0].height) ** (1 / (p.length - 1));
        // The exact map's eigenvalues have modulus 1, so only float rounding is left: a tenth of a percent a cycle.
        assert.ok(
          Math.abs(kept - 1) < 1e-3,
          `${kind}, ${mass} kg: an undamped spring keeps its amplitude a cycle (kept ${kept})`,
        );
        near(period, 1 / hertz, 1e-3, `${kind}, ${mass} kg: the period to a tenth of a percent`);
      }
      const zeta = 0.1;
      const p = peaks(m().spring[`${kind}:1:${zeta}`]);
      assert.ok(p.length >= 5, `${kind} damped: ${p.length} peaks`);
      const period = (p[p.length - 1].t - p[0].t) / (p.length - 1);
      near(period, (2 * Math.PI) / (omega * Math.sqrt(1 - zeta * zeta)), 0.02, `${kind}: the damped period`);
      // The integrator's own loss is the undamped run's; the joint's damping is what the damped run adds to it.
      const undamped = peaks(m().spring[`${kind}:1:0`]);
      const factor = Math.exp((-2 * Math.PI * zeta) / Math.sqrt(1 - zeta * zeta));
      for (let i = 1; i < p.length; i++)
        near(
          p[i].height / p[i - 1].height / (undamped[i].height / undamped[i - 1].height),
          factor,
          0.02,
          `${kind}: peak ${i} over the one before`,
        );
    }
  });

  test(`${name}: a spring chain far stiffer than the substep with a 100:1 end never gains energy (KB-PHYS2D-STIFFCHAIN1)`, () => {
    assert.equal(m().stiffChain.error, undefined, 'the stiff chain ran');
    for (const c of m().stiffChain) {
      // From rest its kinetic and gravitational energy can never pass 0 (the springs' own is never negative): 1 J against
      // the 9.8 kJ the end ball gives up falling 10 m. Before the fix it ran to 1e8 m/s.
      assert.ok(
        Number.isFinite(c.most) && c.most < 1,
        `${c.hertz} Hz, ${c.substeps} substeps: energy rose to ${c.most} J`,
      );
      assert.ok(c.fastest < 30, `${c.hertz} Hz, ${c.substeps} substeps: a ball reached ${c.fastest} m/s`);
    }
  });

  test(`${name}: rolling resistance slows a rolling disc at mu g / (1 + I / (m R^2)) (Box2D's rolling resistance)`, () => {
    const speed = m().roll;
    assert.equal(speed.error, undefined, 'rolling resistance is in the loaded Wasm');
    // No resistance: it keeps rolling at 5 m/s.
    near(speed.none[479][0], 5, 0.01, 'a disc with none keeps its speed');
    // The contact holds a torque of at most mu m g R against the roll. With no slip a = alpha R and I alpha = tau + f R,
    // m a = -f give alpha = tau / (I + m R^2), so a = mu g / (1 + I / (m R^2)); a disc has I = m R^2 / 2: a = 2 mu g / 3.
    const mu = 0.1,
      g = 9.81,
      expected = (2 * mu * g) / 3;
    for (const [from, to] of [
      [30, 150],
      [150, 390],
    ]) {
      const rate = (speed.mu[from][0] - speed.mu[to][0]) / ((to - from) / 60);
      near(rate, expected, 0.03, `deceleration between steps ${from} and ${to}`);
    }
    // It keeps rolling without slip: v = omega R.
    near(speed.mu[300][0], 0.5 * speed.mu[300][1], 0.02, 'v = omega R while it slows');
  });
}
