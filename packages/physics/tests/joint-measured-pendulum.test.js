// DYN-03 point 2 (docs/physics-parity-bar.md P3): two hinges against a real double pendulum. The IBM Double Pendulum
// Chaotic dataset (Asseman, Kornuta and Ozcan 2018, CDLA-Sharing 1.0) filmed a real one at 400 frames a second; the
// rigid compound double pendulum of Lagrange's equations (Shinbrot et al. 1992) with joint friction is fitted on runs 0
// to 10 only (scripts/dyn03-double-pendulum-measured.mjs), and Margo's two revolute joints, built from those fitted
// ratios on either tier of `addJointTree`, are started from each held-out window's measured state (runs 11 to 20, four
// windows each) and compared with the film for one Lyapunov time 1 / lambda, the horizon the chaos allows.
//
// The bound is derived from the data, not chosen. Each arm's white marker scatter sigma comes from the film's own
// residual about a local cubic, and the start state's error from that cubic's gains on it. The scatter floor is the
// error a perfect model would still show: the film's scatter plus the start's error grown by the chaos, found by
// starting the fitted model 16 times from starts jittered by that error (a fixed seed). The best model (the fitted
// equations by RK4 at four steps a frame) misses the film by 2.2 to 3.3 times that floor, which is the state of the art
// for a rigid double pendulum (docs/limits.md, "Measured double pendulum"); Margo passes when it departs from the best
// model by less than the floor, over the high-energy and the low-energy half of the windows alike.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Physics } from '../dist/index.js';

await Physics.load();

const DATA = JSON.parse(readFileSync(new URL('./data/ibm-double-pendulum-heldout.json', import.meta.url), 'utf8')),
  { fps: FPS, smoothing: M, lambda: LAMBDA, frames: FRAMES } = DATA,
  { A, B, D1, D2, b1, b2, phi: PHI } = DATA.fit,
  G = 9.81;

/** The local cubic of the fixture script (Savitzky and Golay 1964): value and slope per frame at frame i. */
function smooth(a, i) {
  let s0 = 0,
    s1 = 0,
    s2 = 0,
    s3 = 0,
    p0 = 0,
    p2 = 0,
    p4 = 0,
    p6 = 0;
  for (let x = -M; x <= M; x++) {
    const v = a[i + x];
    (s0 += v), (s1 += v * x), (s2 += v * x * x), (s3 += v * x ** 3);
    (p0 += 1), (p2 += x * x), (p4 += x ** 4), (p6 += x ** 6);
  }
  return [(p4 * s0 - p2 * s2) / (p0 * p4 - p2 * p2), (p6 * s1 - p4 * s3) / (p2 * p6 - p4 * p4)];
}
// The cubic's gains on unit white noise: the hat value at the centre, and the value's and the slope's noise gains.
const unit = (j) => Array.from({ length: 2 * M + 1 }, (_, k) => (k === j ? 1 : 0)),
  rows = Array.from({ length: 2 * M + 1 }, (_, j) => smooth(unit(j), M)),
  GAIN_THETA = Math.hypot(...rows.map((r) => r[0])),
  GAIN_OMEGA = Math.hypot(...rows.map((r) => r[1])) * FPS;

const windows = DATA.windows.map((w) => {
  const t1 = w.theta1.map((v) => v / 1e5),
    t2 = w.theta2.map((v) => v / 1e5),
    a = smooth(t1, M),
    b = smooth(t2, M);
  // Model angles are from straight down; the camera's +x is gravity turned by the fitted tilt.
  const start = [a[0] - PHI, b[0] - PHI, a[1] * FPS, b[1] * FPS],
    [p1, p2, w1, w2] = start,
    energy =
      0.5 * A * w1 * w1 + 0.5 * B * w2 * w2 + Math.cos(p1 - p2) * w1 * w2 - D1 * Math.cos(p1) - D2 * Math.cos(p2);
  return { run: w.run, t1: t1.map((v) => v - PHI), t2: t2.map((v) => v - PHI), start, energy };
});

/** Each arm's white scatter, from every window's residual about the cubic, over 1 minus the hat value. */
const sigma = [0, 1].map((k) => {
  let sum = 0,
    n = 0;
  for (const w of windows) {
    const a = k ? w.t2 : w.t1;
    for (let i = M; i < a.length - M; i++) (sum += (a[i] - smooth(a, i)[0]) ** 2), n++;
  }
  return Math.sqrt(sum / n / (1 - GAIN_THETA ** 2));
});

/** The reference: Lagrange's equations with joint friction, RK4 at four steps a frame. */
function reference([s1, s2, s3, s4]) {
  const f = ([t1, t2, w1, w2]) => {
    const d = t1 - t2,
      co = Math.cos(d),
      si = Math.sin(d),
      wr = w2 - w1,
      r1 = -si * w2 * w2 - D1 * Math.sin(t1) - b1 * w1 + b2 * wr,
      r2 = si * w1 * w1 - D2 * Math.sin(t2) - b2 * wr,
      det = A * B - co * co;
    return [w1, w2, (B * r1 - co * r2) / det, (A * r2 - co * r1) / det];
  };
  let s = [s1, s2, s3, s4];
  const out = [],
    h = 1 / FPS / 4;
  for (let k = 1; k <= FRAMES; k++) {
    for (let j = 0; j < 4; j++) {
      const k1 = f(s),
        k2 = f(s.map((v, i) => v + (h / 2) * k1[i])),
        k3 = f(s.map((v, i) => v + (h / 2) * k2[i])),
        k4 = f(s.map((v, i) => v + h * k3[i]));
      s = s.map((v, i) => v + (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
    }
    out.push([s[0], s[1]]);
  }
  return out;
}

// The fitted ratios as bodies: m2 = 1 kg, l1 = g / D2, c = m2 l1 c2 with c2 = B l1 / 2 (so I2 = c2^2), c1 = l1 / 2.
const L1 = G / D2,
  C2 = (B * L1) / 2,
  C = L1 * C2,
  I2 = B * C - C2 * C2,
  C1 = L1 / 2,
  M1 = ((D1 * C) / G - L1) / C1,
  I1 = A * C - M1 * C1 * C1 - L1 * L1;

/** Margo's two hinges from a measured start, on the given tier; the two arm angles each frame. */
function margo([p1, p2, w1, w2], tier, friction = true) {
  const physics = new Physics(null, { fixedTimestep: 1 / FPS }),
    post = physics.addBody(null, { type: 'fixed', colliders: [] }),
    dir = (p) => [Math.sin(p), -Math.cos(p), 0],
    turn = (p) => [0, 0, Math.sin(p / 2), Math.cos(p / 2)],
    cross = (w, [x, y]) => [-w * y, w * x, 0],
    d1 = dir(p1),
    d2 = dir(p2),
    arm = (position, rotation, velocity, w, mass, inertia) => {
      const body = physics.addBody(null, {
        position,
        rotation,
        colliders: [],
        linearVelocity: velocity,
        angularVelocity: [0, 0, w],
        linearDamping: 0,
        angularDamping: 0,
        canSleep: false,
      });
      body.setMassProperties({ mass, centerOfMass: [0, 0, 0], inertia: [inertia, inertia, inertia] });
      return body;
    },
    v1 = cross(
      w1,
      d1.map((v) => v * C1),
    ),
    e = cross(
      w1,
      d1.map((v) => v * L1),
    ),
    v2 = cross(
      w2,
      d2.map((v) => v * C2),
    ),
    one = arm(
      d1.map((v) => v * C1),
      turn(p1),
      v1,
      w1,
      M1,
      I1,
    ),
    two = arm(
      d1.map((v, i) => v * L1 + d2[i] * C2),
      turn(p2),
      [e[0] + v2[0], e[1] + v2[1], 0],
      w2,
      1,
      I2,
    ),
    hinge = (anchorA, anchorB, damping) => ({
      type: 'revolute',
      axis: [0, 0, 1],
      anchorA,
      anchorB,
      ...(friction && damping > 0 ? { motor: { targetVelocity: 0, damping, model: 'force' } } : {}),
    });
  physics.addJointTree(
    post,
    [
      { body: one, joint: hinge([0, 0, 0], [0, C1, 0], b1 * C) },
      { body: two, parent: one, joint: hinge([0, C1 - L1, 0], [0, C2, 0], b2 * C) },
    ],
    { tier },
  );
  const angle = (body, prev) => {
      const [, , z, w] = body.rotation,
        a = 2 * Math.atan2(z, w);
      return prev + (a - prev) - 2 * Math.PI * Math.round((a - prev) / (2 * Math.PI));
    },
    out = [];
  let a1 = p1,
    a2 = p2;
  for (let k = 1; k <= FRAMES; k++) {
    physics.step();
    (a1 = angle(one, a1)), (a2 = angle(two, a2));
    out.push([a1, a2]);
  }
  return out;
}

/** Mean squared error of both arms over the window between two paths, or against the film. */
const apart = (a, b) => a.reduce((s, [x, y], k) => s + (x - b[k][0]) ** 2 + (y - b[k][1]) ** 2, 0) / FRAMES,
  film = (w) => Array.from({ length: FRAMES }, (_, k) => [w.t1[M + k + 1], w.t2[M + k + 1]]);

/** The scatter floor of a window: the perfect model's mean squared miss from the film's scatter and the chaos alone. */
let seed = 20181203;
const uniform = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648,
  gauss = () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform()),
  spread = [sigma[0] * GAIN_THETA, sigma[1] * GAIN_THETA, sigma[0] * GAIN_OMEGA, sigma[1] * GAIN_OMEGA];
for (const w of windows) {
  w.best = reference(w.start);
  let sum = 0;
  for (let s = 0; s < 16; s++) sum += apart(reference(w.start.map((v, i) => v + gauss() * spread[i])), w.best) / 16;
  w.floor = sum + sigma[0] ** 2 + sigma[1] ** 2;
}
const ranked = [...windows].sort((x, y) => x.energy - y.energy),
  halves = { low: ranked.slice(0, 20), high: ranked.slice(20) },
  root = (set, f) => Math.sqrt(set.reduce((s, w) => s + f(w), 0) / set.length);

test('the fixture holds the held-out runs only, one Lyapunov time long, and the fitted bodies are real', () => {
  assert.deepEqual(
    DATA.heldOut.filter((r) => DATA.train.includes(r)),
    [],
  );
  assert.ok(windows.every((w) => DATA.heldOut.includes(w.run)) && windows.length === 40);
  assert.equal(FRAMES, Math.round(FPS / LAMBDA));
  assert.ok(LAMBDA > 1 && LAMBDA < 10, `lambda ${LAMBDA}`);
  // Positive masses and inertias, and an arm one of 0.1 to 0.2 m at the film's 400 Hz.
  assert.ok(M1 > 0 && I1 > 0 && I2 > 0 && L1 > 0.1 && L1 < 0.2, JSON.stringify({ M1, I1, I2, L1 }));
  // The camera resolves an arm's angle to a few milliradians.
  assert.ok(
    sigma.every((s) => s > 1e-4 && s < 5e-3),
    `sigma ${sigma}`,
  );
  // The floor is a floor: the best model does not beat it on either half.
  for (const set of Object.values(halves))
    assert.ok(root(set, (w) => apart(w.best, film(w))) > root(set, (w) => w.floor));
});

for (const tier of ['impulse', 'multibody'])
  test(`two ${tier} hinges follow the held-out film as well as the best model, within the scatter floor`, () => {
    const report = {};
    for (const [name, set] of Object.entries(halves)) {
      const paths = set.map((w) => margo(w.start, tier)),
        ours = root(set, (w) => apart(paths[set.indexOf(w)], film(w))),
        best = root(set, (w) => apart(w.best, film(w))),
        departs = root(set, (w) => apart(paths[set.indexOf(w)], w.best)),
        floor = root(set, (w) => w.floor);
      report[name] = { ours, best, departs, floor };
      assert.ok(departs <= floor, `${tier} ${name}: ${JSON.stringify(report[name])}`);
      assert.ok(ours <= best + floor, `${tier} ${name}: ${JSON.stringify(report[name])}`);
    }
    console.log(tier, JSON.stringify(report));
  });

test('the check has teeth: hinges without the fitted joint friction miss the film by more than the floor', () => {
  for (const set of Object.values(halves)) {
    const frictionless = root(set, (w) => apart(margo(w.start, 'impulse', false), film(w))),
      best = root(set, (w) => apart(w.best, film(w))),
      floor = root(set, (w) => w.floor);
    assert.ok(frictionless > best + floor, JSON.stringify({ frictionless, best, floor }));
  }
});
