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

// The structure's elements as bodies of the rigid world (`ElasticBodies`), as StructureSolver makes them: boxes of brick,
// joined across each face by the applied element method's springs, the rigid world stepping them first.
const { Physics } = await import('../dist/index.js');
const { ElasticBodies } = await import('../dist/structure-elastic.js');
await Physics.load();

/** The wall of n box bodies on a fixed ground body, its faces' springs (the ground's half an element long). */
function bodyWall(n, { gravity = [0, -9.81, 0], damping = 0.05 } = {}) {
  const physics = new Physics(null, { gravity, fixedTimestep: 1 / 60 }),
    l = L / n,
    bodies = [],
    faces = [];
  const ground = physics.addBody(null, { type: 'fixed', position: [0, 0, 0], colliders: [] });
  for (let i = 0; i < n; i++) {
    bodies.push(
      physics.addBody(null, {
        type: 'dynamic',
        position: [0, (i + 0.5) * l, 0],
        canSleep: false,
        colliders: [{ shape: 'box', halfExtents: [d / 2, l / 2, w / 2], density: rho }],
      }),
    );
    faces.push({
      a: i - 1,
      b: i,
      point: [0, i * l, 0],
      normal: [0, 1, 0],
      u: [1, 0, 0],
      v: [0, 0, 1],
      sizeU: d,
      sizeV: w,
      length: i === 0 ? l / 2 : l,
      youngs: E,
      damping,
    });
  }
  return { physics, bodies, structure: new ElasticBodies(physics, bodies, faces, {}, ground) };
}

const frame = (physics, structure) => {
  physics.step();
  structure.step(1 / 60);
};

test('as bodies of the rigid world, the wall rings at its closed form at 9, 18 and 36 elements, 60 frames and 8 substeps', () => {
  // Undamped, the top swung at 0.01 m/s: measured -0.56 %, -0.13 % and -0.03 % of Timoshenko's 7.394 Hz (-1.08 %, -0.65 %
  // and -0.55 % of Euler-Bernoulli's 7.43 Hz, the difference the wall's shear and rotary inertia); held: each closer than
  // the one before, and within 1 % of Timoshenko's.
  const exact = timoshenko(),
    errors = [];
  for (const n of [9, 18, 36]) {
    const { physics, bodies, structure } = bodyWall(n, { gravity: [0, 0, 0], damping: 0 });
    for (let i = 0; i < n; i++) {
      const v = 0.01 * ((i + 0.5) / n) ** 2;
      bodies[i].setLinearVelocity([v, 0, 0]);
      structure.structure.state[i * 13 + 7] = v;
    }
    const xs = [];
    for (let f = 0; f < 180; f++) {
      frame(physics, structure);
      xs.push(bodies[n - 1].position[0]);
    }
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length,
      ups = [];
    for (let i = 1; i < xs.length; i++)
      if (xs[i - 1] < mean && xs[i] >= mean) ups.push(i - 1 + (mean - xs[i - 1]) / (xs[i] - xs[i - 1]));
    errors.push(((ups.length - 1) * 60) / (ups[ups.length - 1] - ups[0]) / exact - 1);
    physics.dispose();
  }
  for (let i = 0; i < errors.length; i++) {
    assert.ok(Math.abs(errors[i]) < 0.01, `off Timoshenko's ${exact} Hz by ${errors}`);
    if (i > 0) assert.ok(Math.abs(errors[i]) < Math.abs(errors[i - 1]), `closer as elements shrink: ${errors}`);
  }
});

test('pushed at its top, the wall settles where a cantilever under a tip load does', () => {
  // 2 kN sideways on the top element (a force the rigid world holds on its body), damped at the material's 5 % of its first
  // mode: its centre, x = H - l / 2 up, moves P x^3 / 3EI + P x / kappa G A. Without weight (with it, its own weight bearing
  // on the swing adds about N / N_cr, 0.2 %). Held to 1 %, 0.5 % and 0.3 % at 9, 18 and 36 elements.
  const P = 2000,
    bounds = { 9: 0.01, 18: 0.005, 36: 0.003 };
  for (const n of [9, 18, 36]) {
    const { physics, bodies, structure } = bodyWall(n, { gravity: [0, 0, 0] });
    bodies[n - 1].addForce([P, 0, 0]);
    for (let f = 0; f < 360; f++) frame(physics, structure);
    const x = L - L / n / 2,
      exact = (P * x ** 3) / (3 * E * Ithin) + (P * x) / (kappa * G * A),
      moved = bodies[n - 1].position[0];
    assert.ok(Math.abs(moved / exact - 1) < bounds[n], `${n} elements moved ${moved} m, the cantilever ${exact} m`);
    physics.dispose();
  }
});

test("a world restored from its snapshot and the springs' state seeks to the same bits, a released face released for good", () => {
  const { physics, bodies, structure } = bodyWall(12);
  // 1 kN sideways on the top element: past friction (0.6 of its 91 kg's weight, 536 N) once its face has failed.
  bodies[11].addForce([1000, 0, 0]);
  for (let f = 0; f < 40; f++) frame(physics, structure);
  structure.release(11);
  assert.equal(structure.holds(11), false);
  for (let f = 0; f < 5; f++) frame(physics, structure);
  const world = physics.takeSnapshot(),
    springs = structure.takeState();
  for (let f = 0; f < 60; f++) frame(physics, structure);
  const ahead = bodies.map((b) => [...b.position, ...b.rotation, ...b.linearVelocity]);
  physics.restoreSnapshot(world);
  structure.restoreState(springs);
  assert.equal(structure.holds(11), false, 'the released face stays released');
  for (let f = 0; f < 60; f++) frame(physics, structure);
  assert.deepEqual(
    bodies.map((b) => [...b.position, ...b.rotation, ...b.linearVelocity]),
    ahead,
  );
  // The released top element slides on its corners, pushed past friction, and falls off the wall.
  assert.ok(bodies[11].position[1] < bodies[10].position[1] + L / 12 - 1e-3, 'the top element left the wall');
  assert.ok(structure.work.springs > 0 && structure.work.factorizations >= 1);
  physics.dispose();
});

test('a ductile face holds its plastic moment as it turns: a plastic hinge', () => {
  // The wall's base face given a plastic moment of half what a 2 kN push at the top puts on it: past it the face turns for
  // good (its plastic turn grows) and carries M_p and no more, its bending read back within 1e-6 of M_p.
  const n = 6,
    P = 2000,
    l = L / n,
    base = P * (L - l / 2),
    Mp = base / 2,
    physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / 60 }),
    ground = physics.addBody(null, { type: 'fixed', position: [0, 0, 0], colliders: [] }),
    bodies = [],
    faces = [];
  for (let i = 0; i < n; i++) {
    bodies.push(
      physics.addBody(null, {
        type: 'dynamic',
        position: [0, (i + 0.5) * l, 0],
        canSleep: false,
        colliders: [{ shape: 'box', halfExtents: [d / 2, l / 2, w / 2], density: rho }],
      }),
    );
    faces.push({
      a: i - 1,
      b: i,
      point: [0, i * l, 0],
      normal: [0, 1, 0],
      u: [1, 0, 0],
      v: [0, 0, 1],
      sizeU: d,
      sizeV: w,
      length: i === 0 ? l / 2 : l,
      youngs: E,
      ...(i === 0 ? { plasticMoment: Mp } : {}),
    });
  }
  const structure = new ElasticBodies(physics, bodies, faces, {}, ground);
  bodies[n - 1].addForce([P, 0, 0]);
  let most = 0;
  for (let f = 0; f < 30; f++) {
    frame(physics, structure);
    const { torque } = structure.load(0);
    most = Math.max(most, Math.hypot(torque[0], torque[2]));
  }
  assert.ok(most <= Mp * (1 + 1e-6), `the base carried ${most} N m, its plastic moment ${Mp}`);
  assert.ok(most >= Mp * (1 - 1e-6), `the base reached ${most} N m of its ${Mp}`);
  const turn = structure.plasticTurn(0);
  assert.ok(Math.hypot(...turn) > 1e-4, `it turned ${turn} rad for good`);
  physics.dispose();
});

/**
 * A brick wall of `cols` by `rows` box bodies (0.45 by 0.3 by 0.225 m) on a ground box, joined by the applied element
 * method's springs across every head and bed joint, as StructureSolver builds one.
 */
function brickWall(cols, rows) {
  const ux = 0.45,
    uy = 0.3,
    t = 0.225,
    physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    ground = physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: [{ shape: 'box', halfExtents: [20, 0.5, 20] }],
    }),
    bodies = [],
    faces = [],
    beds = [],
    id = (i, j) => j * cols + i;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++)
      bodies.push(
        physics.addBody(null, {
          type: 'dynamic',
          position: [(i + 0.5) * ux, (j + 0.5) * uy, 0],
          canSleep: false,
          colliders: [{ shape: 'box', halfExtents: [ux / 2, uy / 2, t / 2], density: rho, friction: 0.6 }],
        }),
      );
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      if (i + 1 < cols)
        faces.push({
          a: id(i, j),
          b: id(i + 1, j),
          point: [(i + 1) * ux, (j + 0.5) * uy, 0],
          normal: [1, 0, 0],
          u: [0, 1, 0],
          v: [0, 0, 1],
          sizeU: uy,
          sizeV: t,
          length: ux,
          youngs: E,
        });
      (beds[j] ??= []).push(faces.length);
      faces.push({
        a: j === 0 ? -1 : id(i, j - 1),
        b: id(i, j),
        point: [(i + 0.5) * ux, j * uy, 0],
        normal: [0, 1, 0],
        u: [1, 0, 0],
        v: [0, 0, 1],
        sizeU: ux,
        sizeV: t,
        length: j === 0 ? uy / 2 : uy,
        youngs: E,
      });
    }
  return { physics, bodies, faces, beds, id, uy, structure: new ElasticBodies(physics, bodies, faces, {}, ground) };
}

test("a cracked wall's upper part rests on the course below it, still: the released joint's corners hold it", () => {
  // A 6 by 8 wall standing under its weight has its fifth bed joint released all along: the four courses above rest on
  // the course below through the joint's corners, in the solve with the springs. Measured: it settles 0.14 mm (the
  // corners' give under the courses above) within the first second and then holds, its fastest element at 1.5e-13 m/s;
  // its course and the one below stay a brick apart. Rigid contacts there, blind to the springs, let it sink through the
  // wall and the ground.
  const cols = 6,
    rows = 8,
    crack = 4,
    { physics, bodies, beds, id, uy, structure } = brickWall(cols, rows),
    upper = () => {
      let y = 0;
      for (let j = crack; j < rows; j++) for (let i = 0; i < cols; i++) y += bodies[id(i, j)].position[1];
      return y / ((rows - crack) * cols);
    };
  for (let f = 0; f < 60; f++) frame(physics, structure);
  const standing = upper();
  for (const k of beds[crack]) structure.release(k);
  for (let f = 0; f < 60; f++) frame(physics, structure);
  const settled = upper();
  assert.ok(standing - settled < 5e-4, `it settled ${standing - settled} m onto its corners`);
  for (let f = 0; f < 180; f++) frame(physics, structure);
  assert.ok(Math.abs(upper() - settled) < 1e-6, `then it moved ${upper() - settled} m in 3 s`);
  for (let i = 0; i < cols; i++) {
    const gap = bodies[id(i, crack)].position[1] - bodies[id(i, crack - 1)].position[1] - uy;
    assert.ok(Math.abs(gap) < 5e-4, `the courses each side of the crack are ${gap} m off a brick apart`);
  }
  let fastest = 0;
  for (const b of bodies) fastest = Math.max(fastest, Math.hypot(...b.linearVelocity));
  assert.ok(fastest < 1e-6, `at rest: the fastest element moves at ${fastest} m/s`);
  physics.dispose();
});

test("a block rocking on its released base keeps Housner's quarter period and loses his share at each impact", () => {
  // A 0.2 by 1 m concrete block on a released base face, tipped to half its slenderness alpha and let go, at 60 frames and
  // 8 substeps. Housner (1963): it first lands on its other edge after acosh(1 / (1 - theta0 / alpha)) / p, p^2 = 3g / 4R
  // (0.3467 s; measured 0.3470 s), and each impact keeps r = 1 - 1.5 sin^2 alpha of its angular speed (0.9423; measured
  // 0.9370, 0.9340, 0.9366 from the swings' energies). Held to 0.5 % and 1 %.
  const g = 9.81,
    bh = 0.1,
    hh = 0.5,
    physics = new Physics(null, { gravity: [0, -g, 0], fixedTimestep: 1 / 60 }),
    ground = physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: [{ shape: 'box', halfExtents: [5, 0.5, 5] }],
    }),
    block = physics.addBody(null, {
      type: 'dynamic',
      position: [0, hh, 0],
      canSleep: false,
      colliders: [{ shape: 'box', halfExtents: [bh, hh, 0.1], density: 2400 }],
    }),
    face = {
      a: -1,
      b: 0,
      point: [0, 0, 0],
      normal: [0, 1, 0],
      u: [1, 0, 0],
      v: [0, 0, 1],
      sizeU: 2 * bh,
      sizeV: 0.2,
      length: hh,
      youngs: 3e10,
      friction: 0.8,
    },
    structure = new ElasticBodies(physics, [block], [face], {}, ground);
  structure.release(0);
  const alpha = Math.atan(bh / hh),
    R = Math.hypot(bh, hh),
    theta0 = alpha / 2,
    centre = [bh - R * Math.sin(alpha - theta0), R * Math.cos(alpha - theta0), 0],
    rotation = [0, 0, -Math.sin(theta0 / 2), Math.cos(theta0 / 2)];
  block.setPosition(centre, false);
  block.setRotation(rotation, false);
  structure.structure.setElement(0, centre, rotation, [0, 0, 0], [0, 0, 0]);
  const angle = () => -2 * Math.atan2(block.rotation[2], block.rotation[3]),
    height = (theta) => g * R * (Math.cos(alpha - Math.abs(theta)) - Math.cos(alpha)),
    swings = [],
    crossings = [];
  let previous = angle(),
    widest = 0,
    t = 0;
  for (let f = 0; f < 240; f++) {
    frame(physics, structure);
    t += 1 / 60;
    const now = angle();
    if (Math.sign(now) !== Math.sign(previous)) {
      crossings.push(t - now / (now - previous) / 60);
      swings.push(widest);
      widest = 0;
    }
    widest = Math.max(widest, Math.abs(now));
    previous = now;
  }
  const p = Math.sqrt((3 * g) / (4 * R)),
    quarter = Math.acosh(1 / (1 - theta0 / alpha)) / p,
    r = 1 - 1.5 * Math.sin(alpha) ** 2;
  assert.ok(Math.abs(crossings[0] / quarter - 1) < 0.005, `first impact at ${crossings[0]} s, Housner's ${quarter} s`);
  assert.ok(swings.length >= 4, `it rocked ${swings.length} times`);
  for (let i = 1; i < 4; i++) {
    const kept = Math.sqrt(height(swings[i]) / height(swings[i - 1]));
    assert.ok(Math.abs(kept / r - 1) < 0.01, `impact ${i} kept ${kept} of its speed, Housner's ${r}`);
  }
  physics.dispose();
});

test('a wall shattered by a big impulse never gains energy: its faces fail, its pieces fly and fall, and none runs away', () => {
  // A 10 by 8 wall struck out of its plane with 2,000 N s on each of 16 middle bricks (55 kg each: 37 m/s alone), faces
  // failing in tension and Mohr-Coulomb shear: f_t 0.2 MPa, c 0.3 MPa, mu 0.6. Its energy (the springs', the elements'
  // motion and height) is never above what it had after the blow's frame, and no element moves faster than the blow alone
  // would move it. Measured: 133 of 152 faces fail and it only ever loses energy. With the springs' forces put on the
  // bodies for the rigid step, a ringing wall's spring forces came back through the rigid contacts as load (6 % more
  // energy a frame after the blow), and with corners as stiff as the bonds the Newton rounds ran away (NaN).
  const cols = 10,
    rows = 8,
    g = 9.81,
    impulse = 2000,
    { physics, bodies, faces, id, structure } = brickWall(cols, rows),
    total = () => {
      let e = structure.structure.energy().elastic;
      for (const b of bodies) {
        const v = b.linearVelocity,
          s = b.angularVelocity,
          I = b.principalInertia;
        e +=
          0.5 * b.mass * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) +
          0.5 * (I[0] * s[0] ** 2 + I[1] * s[1] ** 2 + I[2] * s[2] ** 2) +
          b.mass * g * b.worldCenterOfMass[1];
      }
      return e;
    },
    judge = () =>
      faces.forEach((face, k) => {
        if (!structure.holds(k)) return;
        const { force } = structure.load(k),
          n = face.normal,
          area = face.sizeU * face.sizeV,
          normal = (force[0] * n[0] + force[1] * n[1] + force[2] * n[2]) / area,
          shear =
            Math.hypot(
              force[0] - normal * area * n[0],
              force[1] - normal * area * n[1],
              force[2] - normal * area * n[2],
            ) / area;
        if (-normal > 0.2e6 || shear > 0.3e6 + 0.6 * Math.max(0, normal)) structure.release(k);
      }),
    step = () => {
      frame(physics, structure);
      judge();
    };
  for (let f = 0; f < 30; f++) step();
  for (let j = 2; j < 6; j++) for (let i = 3; i < 7; i++) bodies[id(i, j)].applyImpulse([0, 0, impulse]);
  step();
  const after = total(),
    most = impulse / bodies[0].mass;
  for (let f = 0; f < 120; f++) {
    step();
    const e = total();
    assert.ok(e <= after * (1 + 1e-9), `frame ${f}: ${e} J, ${after} J after the blow`);
    for (const b of bodies) {
      const speed = Math.hypot(...b.linearVelocity);
      assert.ok(speed <= most, `frame ${f}: an element at ${speed} m/s, past the blow's ${most} m/s`);
    }
  }
  let failed = 0;
  for (let k = 0; k < faces.length; k++) if (!structure.holds(k)) failed++;
  assert.ok(failed > faces.length / 2, `${failed} of ${faces.length} faces failed`);
  physics.dispose();
});

/** A body's kinetic energy, J: its spin turned into its principal axes (its rotation times its inertia frame). */
function kinetic(body) {
  const v = body.linearVelocity,
    w = body.angularVelocity,
    q = body.rotation,
    f = body.inertiaFrame,
    r = [
      q[3] * f[0] + q[0] * f[3] + q[1] * f[2] - q[2] * f[1],
      q[3] * f[1] - q[0] * f[2] + q[1] * f[3] + q[2] * f[0],
      q[3] * f[2] + q[0] * f[1] - q[1] * f[0] + q[2] * f[3],
      q[3] * f[3] - q[0] * f[0] - q[1] * f[1] - q[2] * f[2],
    ],
    [x, y, z, s] = [-r[0], -r[1], -r[2], r[3]],
    t = [2 * (y * w[2] - z * w[1]), 2 * (z * w[0] - x * w[2]), 2 * (x * w[1] - y * w[0])],
    local = [
      w[0] + s * t[0] + (y * t[2] - z * t[1]),
      w[1] + s * t[1] + (z * t[0] - x * t[2]),
      w[2] + s * t[2] + (x * t[1] - y * t[0]),
    ],
    I = body.principalInertia;
  return (
    0.5 * body.mass * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) +
    0.5 * (I[0] * local[0] ** 2 + I[1] * local[1] ** 2 + I[2] * local[2] ** 2)
  );
}

test('a joist struck spinning against the board it holds and the joist it is joined to never gains energy', () => {
  // Two 0.05 by 0.2 by 1 m softwood joists end to end, a 1 m board resting on the second by its released face's corners,
  // falling free; the second struck as a blast's face rows struck a Fauld house's roof joist: 93.5 N s across and 20.35 N
  // m s about its length (1,370 rad/s alone, 2.9 rad a substep at 8 substeps of 60 Hz). Their energy (motion, height and
  // springs) never passes what the blow left. Measured: it keeps at most 8 % of it; the joint shares the spin and the
  // board's corners part. Before, the corners held the spinning joist round on round and the pair ran to 56,000 rad/s
  // (NaN), and a structure nothing holds in place read a first mode of 1e-31 rad/s, its damping 1e29 times its stiffness.
  const g = 9.81,
    physics = new Physics(null, { gravity: [0, -g, 0], fixedTimestep: 1 / 60 }),
    bodies = [0, 1].map((i) =>
      physics.addBody(null, {
        type: 'dynamic',
        position: [0, 0, i + 0.5],
        canSleep: false,
        colliders: [{ shape: 'box', halfExtents: [0.025, 0.1, 0.5], density: 420 }],
      }),
    );
  bodies.push(
    physics.addBody(null, {
      type: 'dynamic',
      position: [0, 0.1125, 1.5],
      canSleep: false,
      colliders: [{ shape: 'box', halfExtents: [0.5, 0.0125, 0.5], density: 420 }],
    }),
  );
  const faces = [
      {
        a: 0,
        b: 1,
        point: [0, 0, 1],
        normal: [0, 0, 1],
        u: [1, 0, 0],
        v: [0, 1, 0],
        sizeU: 0.05,
        sizeV: 0.2,
        length: 1,
        youngs: 11e9,
      },
      {
        a: 1,
        b: 2,
        point: [0, 0.1, 1.5],
        normal: [0, 1, 0],
        u: [1, 0, 0],
        v: [0, 0, 1],
        sizeU: 0.05,
        sizeV: 1,
        length: 0.1125,
        youngs: 11e9,
      },
    ],
    structure = new ElasticBodies(physics, bodies, faces),
    total = () =>
      structure.structure.energy().elastic +
      bodies.reduce((e, b) => e + kinetic(b) + b.mass * g * b.worldCenterOfMass[1], 0);
  assert.equal(structure.structure.firstMode, 0, 'nothing holds it in place: no first mode');
  for (let f = 0; f < 10; f++) frame(physics, structure);
  structure.release(1);
  for (let f = 0; f < 5; f++) frame(physics, structure);
  const before = total();
  bodies[1].applyImpulse([-93.5, 0, 0]);
  bodies[1].applyTorqueImpulse([0, 0, 20.35]);
  physics.step();
  const after = total();
  let most = before;
  for (let f = 0; f < 60; f++) {
    if (f > 0) physics.step();
    structure.step(1 / 60);
    const e = total();
    assert.ok(
      Number.isFinite(e) && e <= after + 1e-6 * Math.abs(after),
      `frame ${f}: ${e} J, ${after} J after the blow`,
    );
    most = Math.max(most, e);
  }
  assert.ok((most - before) / (after - before) < 0.5, `it kept ${(most - before) / (after - before)} of the blow`);
  physics.dispose();
});

/** A column of n brick elements 0.45 by h by 0.225 m on a ground box, its bed faces under brick-lime's law. */
function lawedColumn(n, h, { gravity = [0, -9.81, 0], law = {}, substeps = 8, fold = true } = {}) {
  const physics = new Physics(null, { gravity, fixedTimestep: 1 / 60 }),
    ground = physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: [{ shape: 'box', halfExtents: [5, 0.5, 5] }],
    }),
    bodies = [],
    faces = [];
  for (let i = 0; i < n; i++) {
    bodies.push(
      physics.addBody(null, {
        type: 'dynamic',
        position: [0, (i + 0.5) * h, 0],
        canSleep: false,
        colliders: [{ shape: 'box', halfExtents: [0.225, h / 2, 0.1125], density: 1800, friction: 0.75 }],
      }),
    );
    faces.push({
      a: i - 1,
      b: i,
      point: [0, i * h, 0],
      normal: [0, 1, 0],
      u: [1, 0, 0],
      v: [0, 0, 1],
      sizeU: 0.45,
      sizeV: 0.225,
      length: i === 0 ? h / 2 : h,
      youngs: 4e9,
      tensile: 0.15e6,
      cohesion: 0.22e6,
      friction: 0.75,
      fractureEnergy: 10.8,
      ...law,
    });
  }
  return { physics, bodies, faces, structure: new ElasticBodies(physics, bodies, faces, { substeps, fold }, ground) };
}

test("a face's law holds its stiffness while it is whole: a lawed wall rings as its bonds do", () => {
  // Its nine fibres (Simpson's 3 by 3) give exactly E A / L and E I / L: a 2.7 m column of 18 bricks, swung at 0.01 m/s
  // (no fibre near its strength), rings within 0.1 % of the same column on plain bonds (measured to rounding).
  const ring = (law) => {
    const n = 18,
      h = 0.15,
      { physics, bodies, structure } = lawedColumn(n, h, {
        gravity: [0, 0, 0],
        law: law ? {} : { tensile: undefined },
      });
    for (let i = 0; i < n; i++) {
      const v = 0.01 * ((i + 0.5) / n) ** 2;
      bodies[i].setLinearVelocity([0, 0, v]);
      structure.structure.state[i * 13 + 9] = v;
    }
    const zs = [];
    for (let f = 0; f < 120; f++) {
      frame(physics, structure);
      zs.push(bodies[n - 1].position[2]);
    }
    const mean = zs.reduce((a, b) => a + b, 0) / zs.length,
      ups = [];
    for (let i = 1; i < zs.length; i++)
      if (zs[i - 1] < mean && zs[i] >= mean) ups.push(i - 1 + (mean - zs[i - 1]) / (zs[i] - zs[i - 1]));
    physics.dispose();
    return ((ups.length - 1) * 60) / (ups[ups.length - 1] - ups[0]);
  };
  const lawed = ring(true),
    bonded = ring(false);
  assert.ok(Math.abs(lawed / bonded - 1) < 1e-3, `lawed ${lawed} Hz against bonded ${bonded} Hz`);
});

test('a face pushed past its compressive strength crushes for good, and short of it springs back', () => {
  // A brick on the ground on a face of f_c = 0.1 MPa over its whole bed, and one on two 32 mm face shells: pressed by 0.4
  // of f_c times its bearing it springs back to within 0.01 um; pressed by 1.2 of it for three frames it carries just f_c
  // times its bearing and keeps its set (measured 215 and 235 um) to 1e-9 m two seconds after the press is gone.
  for (const shells of [undefined, 0.032]) {
    const fc = 1e5,
      { physics, bodies, structure } = lawedColumn(1, 0.3, {
        gravity: [0, 0, 0],
        law: { compressive: fc, ...(shells ? { shells } : {}) },
      }),
      b = bodies[0],
      cap = fc * 0.45 * 0.225 * (shells ? (2 * shells) / 0.225 : 1),
      y0 = b.position[1],
      run = (frames) => {
        for (let f = 0; f < frames; f++) frame(physics, structure);
      };
    b.addForce([0, -0.4 * cap, 0]);
    run(60);
    b.addForce([0, 0.4 * cap, 0]);
    run(120);
    assert.ok(
      Math.abs(b.position[1] - y0) < 1e-8,
      `${shells ?? 'whole'}: short of f_c it springs back, ${b.position[1] - y0} m`,
    );
    b.addForce([0, -1.2 * cap, 0]);
    run(3);
    const carried = structure.load(0).force[1];
    assert.ok(Math.abs(carried / cap - 1) < 1e-9, `${shells ?? 'whole'}: it carries ${carried} N, f_c A ${cap} N`);
    b.addForce([0, 1.2 * cap, 0]);
    run(60);
    const set = b.position[1] - y0;
    run(120);
    assert.ok(set < -1e-4, `${shells ?? 'whole'}: it crushed ${set} m`);
    assert.ok(
      Math.abs(b.position[1] - y0 - set) < 1e-9,
      `${shells ?? 'whole'}: its set stays, ${b.position[1] - y0} m`,
    );
    physics.dispose();
  }
});

test("a struck wall's cracking converges as its courses shrink: its sway and its cracks' whole opening", () => {
  // A 2.7 m strip of brick-lime wall (0.45 m by 0.225 m) struck out of its plane by 25 Pa s, at 9, 18 and 36 courses: its
  // bed joints crack over the same 0.9 m above the ground at each, and the cracks' whole opening (each joint's past its
  // elastic stretch, summed) converges at first order, 47.8, 44.9 and 43.6 um (6 % and 3 % apart, a Richardson limit of
  // 42.3), as does the top's sway (1.806, 1.851 and 1.877 mm). Brick-lime's characteristic length E G_f / f_t^2 is 1.9 m,
  // far past its thickness, so its cracking spreads over the zone rather than in one joint, and each joint's own crack
  // halves with its course (16.4, 8.0 and 4.0 um at the base).
  const runs = [0.3, 0.15, 0.075].map((h) => {
    const n = Math.round(2.7 / h),
      { physics, bodies, faces, structure } = lawedColumn(n, h);
    for (let f = 0; f < 72; f++) frame(physics, structure);
    for (const b of bodies) b.applyImpulse([0, 0, 25 * 0.45 * h]);
    const z0 = bodies[n - 1].position[2];
    let sway = 0;
    for (let f = 0; f < 120; f++) {
      frame(physics, structure);
      sway = Math.max(sway, bodies[n - 1].position[2] - z0);
    }
    const cracks = faces.map((_, k) => structure.crack(k)),
      zone = cracks.filter((c) => c > 0).length * h;
    assert.ok(
      faces.every((_, k) => structure.holds(k)),
      'it cracks but holds',
    );
    physics.dispose();
    return { sway, total: cracks.reduce((a, b) => a + b, 0), zone };
  });
  const [coarse, medium, fine] = runs;
  for (const r of runs) assert.ok(Math.abs(r.zone - 0.9) < 1e-9, `the cracked zone is ${r.zone} m`);
  assert.ok(Math.abs(medium.total / fine.total - 1) < 0.05, `cracks ${medium.total} against ${fine.total} m`);
  assert.ok(Math.abs(coarse.total / fine.total - 1) < 0.1, `cracks ${coarse.total} against ${fine.total} m`);
  assert.ok(Math.abs(coarse.total - medium.total) > Math.abs(medium.total - fine.total), 'converging');
  assert.ok(Math.abs(coarse.sway / fine.sway - 1) < 0.05, `sway ${coarse.sway} against ${fine.sway} m`);
});

test('a face whose fibres are all elastic is solved as one: the same wall at a fraction of the work', () => {
  // The 9-course strip struck by 25 Pa s, its faces folded while their fibres are elastic and each fibre on its own:
  // its sway and its cracks agree within 1e-9 (measured 0 and 6e-13: the same sums in another order), for 2.44 times
  // fewer spring evaluations (forces, matrix blocks and products: 1,227,564 against 2,997,720); standing still, 5.31.
  const run = (fold, impulse) => {
    const n = 9,
      h = 0.3,
      { physics, bodies, faces, structure } = lawedColumn(n, h, { fold });
    for (let f = 0; f < 72; f++) frame(physics, structure);
    for (const b of bodies) b.applyImpulse([0, 0, impulse * 0.45 * h]);
    const z0 = bodies[n - 1].position[2];
    let sway = 0;
    for (let f = 0; f < 120; f++) {
      frame(physics, structure);
      sway = Math.max(sway, bodies[n - 1].position[2] - z0);
    }
    const out = {
      sway,
      cracks: faces.reduce((sum, _, k) => sum + structure.crack(k), 0),
      work: structure.work.evaluations,
    };
    physics.dispose();
    return out;
  };
  const folded = run(true, 25),
    apart = run(false, 25);
  assert.ok(Math.abs(folded.sway / apart.sway - 1) < 1e-9, `sway ${folded.sway} against ${apart.sway}`);
  assert.ok(
    folded.cracks > 0 && Math.abs(folded.cracks / apart.cracks - 1) < 1e-9,
    `cracks ${folded.cracks} against ${apart.cracks}`,
  );
  assert.ok(apart.work > 2.4 * folded.work, `work ${folded.work} against ${apart.work}`);
  const still = run(true, 0),
    stillApart = run(false, 0);
  assert.ok(stillApart.work > 4.9 * still.work, `standing: work ${still.work} against ${stillApart.work}`);
});

test('a factor gone stale is made again: a column cracked by a standing push takes a third of the steps', () => {
  // The 9-course strip pushed at its top by a standing 500 N, its base cracking and softening but holding: the springs it
  // holds do not change, but its factor, made before, grows stale as they soften. Factored again once the steps past
  // what the first substep after a factor took add up to a solve's most (50), it takes 16,546 conjugate gradient steps
  // over 4 s (measured) where a factor kept took 59,068, its sway and crack the same to rounding (3.0675 mm, 43.3 um).
  const n = 9,
    h = 0.3,
    { physics, bodies, structure } = lawedColumn(n, h);
  for (let f = 0; f < 30; f++) frame(physics, structure);
  bodies[n - 1].addForce([0, 0, 500]);
  const start = structure.work.iterations;
  for (let f = 0; f < 240; f++) frame(physics, structure);
  const steps = structure.work.iterations - start;
  assert.ok(steps < 25000, `${steps} conjugate gradient steps`);
  assert.ok(structure.work.factorizations > 1, 'it factored again');
  assert.ok(structure.holds(0) && structure.crack(0) > 3e-5, `it cracked (${structure.crack(0)} m) and holds`);
  const sway = bodies[n - 1].position[2];
  assert.ok(Math.abs(sway / 0.0030674864538013935 - 1) < 1e-6, `it swayed ${sway} m`);
  physics.dispose();
});

test('a block rocking on its corners beside a standing wall is solved apart from it: each island its own solve', () => {
  // A 6 by 8 brick-lime wall on lawed faces and, 3 m off, a 0.2 by 1 m concrete block rocking on its released base: two
  // islands of one structure. Each is solved alone (its own conjugate gradients and Newton rounds), so the wall takes its
  // one Newton step a substep while the block's corners land and lift: 3,321,464 spring evaluations over 2 s (measured)
  // where one solve of both took 4,923,338, the block's rock and the wall's top the same to every printed digit.
  const law = { youngs: 4e9, tensile: 0.15e6, cohesion: 0.22e6, friction: 0.75, fractureEnergy: 10.8 },
    physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    ground = physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: [{ shape: 'box', halfExtents: [20, 0.5, 20] }],
    }),
    cols = 6,
    rows = 8,
    ux = 0.45,
    uy = 0.3,
    t = 0.225,
    bodies = [],
    faces = [],
    id = (i, j) => j * cols + i;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++)
      bodies.push(
        physics.addBody(null, {
          type: 'dynamic',
          position: [(i + 0.5) * ux, (j + 0.5) * uy, 0],
          canSleep: false,
          colliders: [{ shape: 'box', halfExtents: [ux / 2, uy / 2, t / 2], density: 1800 }],
        }),
      );
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      if (i + 1 < cols)
        faces.push({
          a: id(i, j),
          b: id(i + 1, j),
          point: [(i + 1) * ux, (j + 0.5) * uy, 0],
          normal: [1, 0, 0],
          u: [0, 1, 0],
          v: [0, 0, 1],
          sizeU: uy,
          sizeV: t,
          length: ux,
          ...law,
        });
      faces.push({
        a: j === 0 ? -1 : id(i, j - 1),
        b: id(i, j),
        point: [(i + 0.5) * ux, j * uy, 0],
        normal: [0, 1, 0],
        u: [1, 0, 0],
        v: [0, 0, 1],
        sizeU: ux,
        sizeV: t,
        length: j === 0 ? uy / 2 : uy,
        ...law,
      });
    }
  const bh = 0.1,
    hh = 0.5,
    block = physics.addBody(null, {
      type: 'dynamic',
      position: [-3, hh, 0],
      canSleep: false,
      colliders: [{ shape: 'box', halfExtents: [bh, hh, 0.1], density: 2400 }],
    });
  bodies.push(block);
  faces.push({
    a: -1,
    b: bodies.length - 1,
    point: [-3, 0, 0],
    normal: [0, 1, 0],
    u: [1, 0, 0],
    v: [0, 0, 1],
    sizeU: 2 * bh,
    sizeV: 0.2,
    length: hh,
    youngs: 3e10,
    friction: 0.8,
  });
  const structure = new ElasticBodies(physics, bodies, faces, {}, ground);
  structure.release(faces.length - 1);
  const alpha = Math.atan(bh / hh),
    R = Math.hypot(bh, hh),
    tilt = alpha / 2,
    centre = [-3 + bh - R * Math.sin(alpha - tilt), R * Math.cos(alpha - tilt), 0],
    rotation = [0, 0, -Math.sin(tilt / 2), Math.cos(tilt / 2)];
  block.setPosition(centre, false);
  block.setRotation(rotation, false);
  structure.structure.setElement(bodies.length - 1, centre, rotation, [0, 0, 0], [0, 0, 0]);
  for (let f = 0; f < 120; f++) frame(physics, structure);
  assert.ok(structure.work.evaluations < 4e6, `${structure.work.evaluations} spring evaluations`);
  assert.ok(Math.abs(block.rotation[2] / -0.011569365859031677 - 1) < 1e-9, `the block rocked to ${block.rotation}`);
  assert.ok(Math.abs(bodies[id(5, 7)].position[1] - 2.2499873638153076) < 1e-9, 'the wall stands');
  physics.dispose();
});
