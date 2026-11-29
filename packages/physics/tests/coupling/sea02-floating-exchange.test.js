// SEA-02 <-> SEA-12: what a floating body takes from the sea and gives back, with the energy accounted (parity bar P10
// point 4). The sea does work on the body through buoyancy and Froude-Krylov pressure; the body gives work back by making
// its own waves (its coupled radiation memory, Cummins 1962), which carry energy off to the open sea. `bodyLoad().waves`
// reports that trade for each settled step, and three things follow from linear wave theory:
// 1. The waves' account closes exactly every step: given = held change + radiated, radiated never negative (passivity).
// 2. In a steady regular swell a free heaving body absorbs nothing on the mean (Newman, "Marine Hydrodynamics", 1977,
//    section 6.18; Falnes, "Ocean Waves and Oscillating Systems", 2002, chapter 6): over whole periods the sea's work on
//    the body equals what the body radiates back, and that power is (1/2) w² B33 X3², B33 the memory's own heave damping
//    at the swell's frequency and X3 the body's heave amplitude.
// 3. The radiated waves of a heaving body carry no mean momentum at first order: the waves' load averages to zero over
//    whole periods (the drift force is second order in the swell's height).
// The body is Kramer et al.'s 300 mm sphere (Energies 14(2) 269, 2021), as in tests/loads-floating-radiation.test.js,
// near its heave resonance (8.30 rad/s) in a 2 mm swell: k a = 0.014, linear.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { floating, LoadSolver } from '../../dist/loads.js';
import { SpectralSea } from '../../dist/sea.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

await Physics.load();
const RHO = 998.2,
  G = 9.82,
  R = 0.15,
  M = 7.056,
  RATE = 240,
  A = 0.002,
  F = 8.3 / (2 * Math.PI);

/** One wave of amplitude A at frequency F running along the sea's first direction, in deep fresh water. */
function swell() {
  const frequencies = Float64Array.of(F - 0.1, F, F + 0.1),
    directions = Float64Array.from({ length: 24 }, (_, j) => (2 * Math.PI * j) / 24),
    energy = new Float64Array(3 * 24);
  energy[24] = (A * A) / (2 * 0.1 * ((2 * Math.PI) / 24));
  return new SpectralSea({ waves: { frequencies, directions, energy, depth: Infinity, density: RHO }, gravity: G });
}

async function run(seconds, native = false) {
  const physics = new Physics(null, { fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
    body = physics.addBody(null, {
      position: [0, 0, 0],
      colliders: { shape: 'sphere', radius: R, mass: M },
      linearDamping: 0,
      angularDamping: 0,
      // Heave alone: a free sphere also surges and drifts down the swell (nothing holds it) and pitches about its low
      // centre of mass with almost no damping, so it never settles to a steady swing to judge.
      lockRotations: true,
      enabledTranslations: [false, true, false],
    });
  body.setMassProperties({ mass: M, centerOfMass: [0, -0.0348, 0], inertia: [0.098251, 0.073052, 0.098254] });
  const sea = swell(),
    bodies = await floating(physics, body, { sea: { density: RHO }, gravity: G, drag: 0, spinDrag: 0 }),
    loads = native ? await LoadSolver.load() : new LoadSolver(),
    world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -G, 0] })
      .add(new RigidSolver(), { physics })
      .add(loads, { sea, bodies, level: 2 })
      .couple(['loads', 'rigid'], 'staggered');
  const steps = [];
  for (let f = 1; f <= RATE * seconds; f++) {
    world.advance(f);
    const y = body.worldCenterOfMass[1];
    steps.push({ t: f / RATE, y, energy: body.kineticEnergy + M * G * y, waves: loads.bodyLoad(0).waves });
  }
  return { steps, profile: bodies[0].coupledRadiation, rows: loads.workCounts().radiationRows };
}

/** The memory's heave damping at `w`: the sum of S w y d² / (x² + y²) over its modes (K(iw) = B + i w (A - A_inf)). */
function damping(profile, w) {
  let b = 0;
  for (const mode of profile.resonances) {
    const x = mode.frequency ** 2 - w * w,
      y = mode.decayRate * w;
    b += ((mode.strength * w * y) / (x * x + y * y)) * mode.direction[1] ** 2;
  }
  return b;
}

/**
 * The same damping as the memory steps it, backward Euler at `dt`: S Re(H(z)) at z = exp(i w dt), H the step's map
 * from input to q, dt / (1 + λ dt + w0² dt² - 1/z + w0² dt² (1/z) / (1 - 1/z)).
 */
function stepped(profile, w, dt) {
  let b = 0;
  for (const mode of profile.resonances) {
    const k = mode.frequency ** 2 * dt * dt,
      zr = Math.cos(w * dt),
      zi = -Math.sin(w * dt),
      // 1 - z^-1
      dr = 1 - zr,
      di = -zi,
      dd = dr * dr + di * di,
      // k z^-1 / (1 - z^-1)
      fr = (k * (zr * dr + zi * di)) / dd,
      fi = (k * (zi * dr - zr * di)) / dd,
      denr = 1 + mode.decayRate * dt + k - zr + fr,
      deni = -zi + fi;
    b += ((mode.strength * dt * denr) / (denr * denr + deni * deni)) * mode.direction[1] ** 2;
  }
  return b;
}

/** The amplitude of a series at angular frequency w, by least squares on its mean, cos and sin. */
function amplitude(ts, xs, w) {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  let cc = 0,
    ss = 0,
    cs = 0,
    xc = 0,
    xsn = 0;
  ts.forEach((t, i) => {
    const c = Math.cos(w * t),
      s = Math.sin(w * t),
      x = xs[i] - mean;
    cc += c * c;
    ss += s * s;
    cs += c * s;
    xc += x * c;
    xsn += x * s;
  });
  const det = cc * ss - cs * cs;
  return Math.hypot((xc * ss - xsn * cs) / det, (xsn * cc - xc * cs) / det);
}

test('SEA-02 <-> SEA-12 a floating body in a swell: the energy it takes and gives back is accounted', async () => {
  const { steps, profile } = await run(24),
    w = 2 * Math.PI * F,
    period = 1 / F;
  // 1. Every settled step closes its own account: rounding only (16 ulp of the largest term).
  let held = 0,
    radiated = 0;
  for (const { waves } of steps) {
    assert.ok(waves.settled, 'every step of a body in the water settles one');
    assert.ok(waves.radiated >= 0, `the waves never hand energy back from the open sea (${waves.radiated} J)`);
    const off = waves.given - (waves.held - held) - waves.radiated,
      scale = Math.max(Math.abs(waves.given), waves.held, held, waves.radiated);
    assert.ok(Math.abs(off) <= 16 * Number.EPSILON * scale, `the waves' account is off by ${off} J`);
    held = waves.held;
    radiated += waves.radiated;
  }
  assert.ok(radiated > 0);
  // 2. Steady state after 14 s (the transient decays as exp(-0.7 t), 5e-5 of its start), over the last 25 whole periods.
  const count = Math.round(25 * period * RATE),
    tail = steps.slice(-count - 1),
    window = tail.slice(1),
    given = window.reduce((sum, s) => sum + s.waves.given, 0),
    out = window.reduce((sum, s) => sum + s.waves.radiated, 0),
    // The sea's work on the body is its energy change plus what it gave its waves.
    work = tail.at(-1).energy - tail[0].energy + given,
    seconds = window.length / RATE;
  // Over whole periods the body keeps none of it: it radiates what the sea gives. Bound: the window's part period, up to
  // half a step's share of a period's exchange both ways (2 x 0.5 / 29 of a period's work in 25 periods: 0.14 %), and
  // the settled step's one-step lag against the rigid state (the same size): 0.5 %.
  assert.ok(Math.abs(work - out) <= 0.005 * out, `the sea did ${work} J on the body, which radiated ${out} J`);
  // That power is the memory's damping at the swell's frequency times the motion it shows.
  const heave = amplitude(
      window.map((s) => s.t),
      window.map((s) => s.y),
      w,
    ),
    expected = 0.5 * w * w * stepped(profile, w, 1 / RATE) * heave ** 2,
    power = out / seconds,
    kernel = damping(profile, w);
  // Bound: the memory's exposure follows the wet fraction over the swing, its square root in the load and in the input:
  // the power's first-order change in heave / R averages out over a period and leaves its square, (1.5 heave / 2 R)²
  // = 0.03 %, and the part period (0.14 %): 0.5 %.
  assert.ok(heave > A, `the sphere heaves ${heave} m near its resonance in a ${A} m swell`);
  assert.ok(Math.abs(power - expected) <= 0.005 * expected, `radiated ${power} W against ${expected} W`);
  // The stepped memory's damping is the fitted kernel's to backward Euler's first order, w dt (3.5 % at 240 steps a
  // second; measured 2.6 % low).
  const stepping = Math.abs(stepped(profile, w, 1 / RATE) - kernel) / kernel;
  assert.ok(stepping <= w / RATE, `the stepped damping is ${stepping} off the kernel's ${kernel} N s/m`);
  // 3. The radiated waves carry no mean momentum at first order: their load on the body averages out over the periods.
  const mean = window.reduce((sum, s) => sum + s.waves.force[1], 0) / window.length,
    swing = Math.max(...window.map((s) => Math.abs(s.waves.force[1])));
  // Bound: the part period as above (0.14 % of the swing) and second order, k a of the swing (1.4 %): 2 %.
  assert.ok(Math.abs(mean) <= 0.02 * swing, `the waves' mean load ${mean} N against a swing of ${swing} N`);
});

test('SEA-02 <-> SEA-12 the trade is the same twice and on the native path: the waves account is deterministic', async () => {
  const a = await run(1),
    b = await run(1, true);
  assert.ok(a.steps.at(-1).waves.radiated > 0);
  assert.equal(a.rows, 0, 'the TypeScript path steps the memory itself');
  assert.equal(b.rows, 1, "the native kernel steps the body's memory");
  assert.deepEqual(
    a.steps.map((s) => [s.y, s.waves.given, s.waves.radiated, s.waves.held]),
    b.steps.map((s) => [s.y, s.waves.given, s.waves.radiated, s.waves.held]),
  );
});
