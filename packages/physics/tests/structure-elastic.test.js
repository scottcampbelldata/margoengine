// The implicit elastic solve of a structure's rigid elements and face springs (src/structure/elastic.ts) against closed
// forms: a brick cantilever's first frequency and its sag under its own weight (S. P. Timoshenko's beam, the frequency from
// Huang's clamped-free frequency equation), its energy as it rings, a failed face's element falling free, and a restored
// state stepping on to the same bits.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ElasticStructure } from '../dist/structure-elastic.js';

// Solid brick in lime mortar (E 4 GPa, 1,800 kg/m^3, Poisson 0.2), a wall 2.7 m high and 225 mm thick (a nine-inch wall), a
// metre of it: Euler-Bernoulli's first frequency 7.43 Hz.
const E = 4e9,
  G = E / 2.4,
  rho = 1800,
  L = 2.7,
  d = 0.225,
  w = 1,
  kappa = 5 / 6,
  A = d * w,
  // About the face's in-plane axis across the wall (bending through the wall's thickness) and along it, and its torsion
  // (a solid rectangle's, Roark).
  Ithin = (w * d ** 3) / 12,
  Iwide = (d * w ** 3) / 12,
  J = w * d ** 3 * (1 / 3 - 0.21 * (d / w) * (1 - d ** 4 / (12 * w ** 4)));

/**
 * A wall standing on the ground as n elements, each joined to the one below across its face (to the ground across its
 * bottom face, half an element long, so twice the stiffness): the springs of the face, G A / L across, E A / L along, E I
 * / L about each in-plane axis, G J / L about the normal.
 */
function wall(n, options = {}, damping = 0) {
  const l = L / n,
    elements = [],
    springs = [];
  for (let i = 0; i < n; i++) {
    const m = rho * A * l;
    elements.push({
      mass: m,
      inertia: [(m * (l * l + w * w)) / 12, (m * (d * d + w * w)) / 12, (m * (d * d + l * l)) / 12],
      position: [0, (i + 0.5) * l, 0],
    });
    const len = i === 0 ? l / 2 : l,
      k = [
        (kappa * G * A) / len,
        (kappa * G * A) / len,
        (E * A) / len,
        (E * Iwide) / len,
        (E * Ithin) / len,
        (G * J) / len,
      ];
    springs.push({
      a: i - 1,
      b: i,
      point: [0, i * l, 0],
      u: [1, 0, 0],
      v: [0, 0, 1],
      normal: [0, 1, 0],
      stiffness: k,
      ...(damping ? { damping: k.map((x) => damping * x) } : {}),
    });
  }
  return new ElasticStructure(elements, springs, options);
}

/** The wall's first frequency through its thickness by Timoshenko's beam (Huang 1961, clamped-free; shear coefficient 5/6). */
function timoshenko() {
  const r2 = Ithin / A / (L * L),
    s2 = (E * Ithin) / (kappa * G * A * L * L),
    F = (b) => {
      const q = Math.sqrt((r2 - s2) ** 2 + 4 / (b * b)),
        alpha = Math.sqrt((-(r2 + s2) + q) / 2),
        beta = Math.sqrt((r2 + s2 + q) / 2);
      return (
        2 +
        (b * b * (r2 - s2) ** 2 + 2) * Math.cosh(b * alpha) * Math.cos(b * beta) -
        ((b * (r2 + s2)) / Math.sqrt(1 - b * b * r2 * s2)) * Math.sinh(b * alpha) * Math.sin(b * beta)
      );
    };
  let lo = 1,
    hi = 5;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (Math.sign(F(mid)) === Math.sign(F(lo))) lo = mid;
    else hi = mid;
  }
  return ((lo + hi) / 2 / (2 * Math.PI * L * L)) * Math.sqrt((E * Ithin) / (rho * A));
}

/** Its ringing through the thickness from a swing given its top, `amplitude` m/s, over `seconds` at 60 frames a second. */
function ring(n, amplitude, seconds, options) {
  const s = wall(n, { gravity: [0, 0, 0], ...options });
  for (let i = 0; i < n; i++) s.state[i * 13 + 7] = amplitude * ((i + 0.5) / n) ** 2;
  const xs = [];
  for (let f = 0; f < 60 * seconds; f++) {
    s.step(1 / 60);
    xs.push(s.position(n - 1)[0]);
  }
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length,
    ups = [];
  for (let i = 1; i < xs.length; i++)
    if (xs[i - 1] < mean && xs[i] >= mean) ups.push(i - 1 + (mean - xs[i - 1]) / (xs[i] - xs[i - 1]));
  return { frequency: ((ups.length - 1) * 60) / (ups[ups.length - 1] - ups[0]), structure: s };
}

test("a brick wall rings at Timoshenko's first frequency at 8 substeps a frame, converging as its elements grow", () => {
  // At the material's own stiffness (the rigid world's soft joints, held to a quarter of the substep rate, read 1.28 Hz
  // here). Timoshenko's 7.394 Hz is 0.52 % below Euler-Bernoulli's for a wall 12 times as high as it is thick. Measured:
  // -1.85 %, -0.52 %, -0.17 % and -0.085 % at 5, 10, 20 and 40 elements, the last the trapezoidal rule's own period error at
  // the substep, (w h)^2 / 12 = 0.08 %. Held: each count closer than the one before, and 40 within 0.2 %.
  const exact = timoshenko(),
    errors = [5, 10, 20, 40].map((n) => ring(n, 0.01, 3).frequency / exact - 1);
  for (let i = 1; i < errors.length; i++)
    assert.ok(Math.abs(errors[i]) < Math.abs(errors[i - 1]), `off Timoshenko's ${exact} Hz by ${errors}`);
  assert.ok(Math.abs(errors[3]) < 2e-3, `40 elements off Timoshenko's ${exact} Hz by ${errors[3]}`);
});

test("the wall lying level sags under its own weight as Timoshenko's cantilever, second order in its elements", () => {
  // Level, the wall bends through its thickness under q = rho A g: the tip element's centre, x = L - l / 2, sags q x^2 (6 L^2
  // - 4 L x + x^2) / 24 EI and q (L x - x^2 / 2) / kappa G A. Damped at 5 % of critical on its first mode (stiffness
  // proportional) to settle. Measured +1.03 %, +0.25 % and +0.062 % at 10, 20 and 40 elements (a quarter each doubling);
  // held to 1.5 %, 0.4 % and 0.1 %.
  const bounds = { 10: 0.015, 20: 0.004, 40: 0.001 },
    beta = (2 * 0.05) / (2 * Math.PI * timoshenko());
  for (const n of [10, 20, 40]) {
    const l = L / n,
      elements = [],
      springs = [];
    for (let i = 0; i < n; i++) {
      const m = rho * A * l;
      elements.push({
        mass: m,
        inertia: [(m * (d * d + w * w)) / 12, (m * (l * l + w * w)) / 12, (m * (d * d + l * l)) / 12],
        position: [(i + 0.5) * l, 0, 0],
      });
      const len = i === 0 ? l / 2 : l,
        k = [
          (kappa * G * A) / len,
          (kappa * G * A) / len,
          (E * A) / len,
          (E * Iwide) / len,
          (E * Ithin) / len,
          (G * J) / len,
        ];
      springs.push({
        a: i - 1,
        b: i,
        point: [i * l, 0, 0],
        u: [0, 1, 0],
        v: [0, 0, 1],
        normal: [1, 0, 0],
        stiffness: k,
        damping: k.map((x) => beta * x),
      });
    }
    const s = new ElasticStructure(elements, springs);
    for (let f = 0; f < 360; f++) s.step(1 / 60);
    const q = rho * A * 9.81,
      x = L - l / 2,
      exact =
        (q * x * x * (6 * L * L - 4 * L * x + x * x)) / (24 * E * Ithin) +
        (q * (L * x - (x * x) / 2)) / (kappa * G * A),
      sag = -s.position(n - 1)[1];
    assert.ok(Math.abs(sag / exact - 1) < bounds[n], `${n} elements sagged ${sag} m, Timoshenko ${exact} m`);
  }
});

test('a ringing wall keeps its energy, and what it does not keep it loses: it never gains', () => {
  // Undamped, no weight: the trapezoidal rule keeps a linear spring's energy, and a Newton step on the springs at the
  // substep's end puts in their turned arms and frames. At a swing of 0.1 m/s at the top (about twice the swing a lime wall
  // cracks at) it loses 3.3e-5 of its energy in 10 s, at 1 m/s 3.3e-3, steadily: the springs' turn measured as a rotation
  // vector is not the exact gradient of their energy on the rotation group. Held: within 1e-4 and 1e-2 of the start, and
  // never above it.
  for (const [amplitude, bound] of [
    [0.1, 1e-4],
    [1, 1e-2],
  ]) {
    const s = wall(20, { gravity: [0, 0, 0] });
    for (let i = 0; i < 20; i++) s.state[i * 13 + 7] = amplitude * ((i + 0.5) / 20) ** 2;
    const start = s.energy(),
      total = start.elastic + start.kinetic;
    let most = 0;
    for (let f = 0; f < 600; f++) {
      s.step(1 / 60);
      const e = s.energy(),
        change = (e.elastic + e.kinetic) / total - 1;
      assert.ok(change <= 1e-9, `at ${amplitude} m/s the energy rose by ${change} at frame ${f}`);
      most = Math.max(most, -change);
    }
    assert.ok(most < bound, `at ${amplitude} m/s the energy fell by ${most}`);
  }
});

test('a failed face lets its element go: it falls free, and the rest stands', () => {
  // The wall at rest under its weight; the face under its top element fails, and that element has no spring left: free, it
  // falls g t^2 / 2 in half a second (to 1e-9 m), while the element below stays within a millimetre of where it stood.
  const n = 10,
    s = wall(n, {}, 1e-3);
  for (let f = 0; f < 120; f++) s.step(1 / 60);
  assert.equal(s.free(n - 1), false);
  s.breakSpring(n - 1);
  assert.equal(s.free(n - 1), true);
  assert.equal(s.free(n - 2), false);
  const top = s.position(n - 1)[1],
    below = s.position(n - 2)[1],
    speed = s.velocity(n - 1)[1];
  for (let f = 0; f < 30; f++) s.step(1 / 60);
  const fell = top - s.position(n - 1)[1],
    exact = -speed * 0.5 + (9.81 * 0.25) / 2;
  assert.ok(Math.abs(fell - exact) < 1e-9, `the free element fell ${fell} m, g t^2 / 2 ${exact} m`);
  assert.ok(Math.abs(s.position(n - 2)[1] - below) < 1e-3, 'the element below stays');
});

test('a restored structure steps on to the same bits, its preconditioner refactored for the springs it held', () => {
  const run = (s, frames) => {
    for (let f = 0; f < frames; f++) s.step(1 / 60);
  };
  const a = wall(12, {}, 1e-3);
  for (let i = 0; i < 12; i++) a.state[i * 13 + 7] = 0.05 * ((i + 0.5) / 12) ** 2;
  run(a, 30);
  a.breakSpring(11);
  run(a, 10);
  const saved = a.takeState();
  run(a, 40);
  const b = wall(12, {}, 1e-3);
  b.restoreState(saved);
  run(b, 40);
  assert.deepEqual(Array.from(b.state), Array.from(a.state));
  assert.throws(() => b.restoreState(new Float64Array(3)), { name: 'MargoError', message: /takeState/ });
});

test('an elastic structure refuses what it cannot be made of, naming the fix', () => {
  const element = { mass: 1, inertia: [1, 1, 1], position: [0, 0, 0] },
    spring = {
      a: -1,
      b: 0,
      point: [0, 0, 0],
      u: [1, 0, 0],
      v: [0, 0, 1],
      normal: [0, 1, 0],
      stiffness: [1, 1, 1, 1, 1, 1],
    };
  const refused = (message) => ({ name: 'MargoError', message });
  assert.throws(() => new ElasticStructure([], []), refused(/at least one element/));
  assert.throws(() => new ElasticStructure([{ ...element, mass: 0 }], []), refused(/mass/));
  assert.throws(() => new ElasticStructure([element], [{ ...spring, b: 3 }]), refused(/joins two different elements/));
  assert.throws(
    () => new ElasticStructure([element], [{ ...spring, stiffness: [1, 1, -1, 1, 1, 1] }]),
    refused(/stiffness/),
  );
  assert.throws(() => new ElasticStructure([element], [], { substeps: 0 }), refused(/substeps/));
  assert.throws(() => new ElasticStructure([element], []).step(0), refused(/finite time/));
});
