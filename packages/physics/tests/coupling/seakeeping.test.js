// The hull solver's coupling checks (docs/physics-framework.md, section 10): `HullSolver` before `RigidSolver`, a box hull on
// a regular wave, held to the harness (the same state at 24, 30 and 60 frames a second, a seek equal to a continuous run),
// the load reaching the hull it names, and a box let go above its draft heaving at the period its buoyancy gives it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hostMath } from '../../../../scripts/check-pinned-math.mjs';
import { Physics } from '../../dist/index.js';
import { finiteQuayPointSource, FiniteQuayWake } from '../../dist/loads.js';
import {
  bakeHullPanels,
  bakeWakeAdvancePoints,
  bakeWakeWaterplane,
  GRAVITY,
  hullMemory,
  SEA_VISCOSITY,
  FORM_DRAG,
  HULL_BREACH_WORDS,
  HULL_BREACHES_FIELD,
  HullSolver,
  hullSections,
  heaveSection,
  heaveAddedMassInfinite,
  lateralSection,
  lewisForm,
  SEA_WATER,
  stillWaterline,
  volumeBelow,
  wettedLoads,
} from '../../dist/seakeeping.js';
import {
  SpectralSea,
  SUBMERGED_WAKE_LAYOUT,
  SUBMERGED_WAKE_WORDS,
  WAKE_SOURCE_LAYOUT,
  WAKE_SOURCE_WORDS,
  WakeSolver,
} from '../../dist/sea.js';
import { SoftBodies, SoftBodyDesc } from '../../dist/soft.js';
import { kvlcc2Waterline } from './kvlcc2-waterline.js';
import { freeSection, vHull } from './sections.js';
import {
  BODIES_FIELD,
  BODY_WORDS,
  BODY_FORCES_FIELD,
  DECK_CLAIMS_FIELD,
  DECK_INFLOW_FIELD,
  DECK_INFLOW_WORDS,
  FORCE_WORDS,
  PhysicsWorld,
  RigidSolver,
  SoftSolver,
  worldMemory,
} from '../../dist/world.js';
import { effectBothWays, frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();

/** A box hull of `size` (x, y, z), each face a grid of n by n cells, wound outward. */
function boxMesh([sx, sy, sz], [ox, oy, oz] = [0, 0, 0], n = 4) {
  const h = [sx / 2, sy / 2, sz / 2],
    vertices = [],
    indices = [];
  for (const [axis, sign] of [
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [2, 1],
    [2, -1],
  ]) {
    const [u, v] = [0, 1, 2].filter((a) => a !== axis),
      first = vertices.length / 3;
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n; j++) {
        const p = [0, 0, 0];
        p[axis] = sign * h[axis];
        p[u] = -h[u] + (2 * h[u] * i) / n;
        p[v] = -h[v] + (2 * h[v] * j) / n;
        vertices.push(p[0] + ox, p[1] + oy, p[2] + oz);
      }
    const at = (i, j) => first + i * (n + 1) + j;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (const t of [
          [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
          [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
        ]) {
          const p = t.map((k) => [vertices[3 * k] - ox, vertices[3 * k + 1] - oy, vertices[3 * k + 2] - oz]),
            e1 = [0, 1, 2].map((c) => p[1][c] - p[0][c]),
            e2 = [0, 1, 2].map((c) => p[2][c] - p[0][c]),
            nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          indices.push(...(nrm[axis] * sign > 0 ? t : [t[0], t[2], t[1]]));
        }
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

const [L, D, B, T] = [4, 1.5, 2, 0.5];
/** A 20 m wave of 0.2 m along x, in deep water. */
const k = (2 * Math.PI) / 20,
  w = Math.sqrt(GRAVITY * k),
  wave = {
    density: SEA_WATER,
    elevation: (x, _z, t) => 0.2 * Math.cos(k * x - w * t),
    pressure: (x, y, _z, t) => {
      const eta = 0.2 * Math.cos(k * x - w * t);
      return -SEA_WATER * GRAVITY * y + SEA_WATER * GRAVITY * 0.2 * Math.cos(k * x - w * t) * Math.exp(k * (y - eta));
    },
  };

/** Two box hulls of the mass that floats them at draft T, on `sea`; the solver loads hull `which` (both for 2, none for -1). */
function make(rate = { num: 24, den: 1 }, which = 2, sea = wave, options = {}) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    mass = SEA_WATER * L * B * T,
    boxes = [0, 8].map((x) =>
      physics.addBody(null, {
        position: [x, D / 2 - T, 0],
        colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
      }),
    ),
    mesh = boxMesh([L, D, B]),
    hulls = (which === 2 ? boxes : which < 0 ? [] : [boxes[which]]).map((b) => ({ row: b.row, mesh })),
    world = new PhysicsWorld({ rate }).add(new RigidSolver(), { physics });
  if (hulls.length) world.add(new HullSolver(), { hulls, sea, ...options }).couple(['hull', 'rigid'], 'staggered');
  return Object.assign(world, { boxes, physics });
}

test('HullSolver: the same state at 24, 30 and 60 frames a second', () => frameRateIndependent(make));
test('HullSolver: a seek equals a continuous run', () => seekEqualsContinuous(() => make()));
test('HullSolver: the load reaches the hull it names', () => {
  effectBothWays(
    (side) => make({ num: 24, den: 1 }, side),
    (world, side) => world.boxes[side].position[1],
  );
});

/**
 * A solver that drives body `row` along `axis` (1 heave, 2 sway) with f0 sin(w t), t the middle of each step; over the first
 * `ramp` seconds the force grows as (1 - cos(pi t / ramp)) / 2, so the start excites little but the frequency w.
 */
function driver(row, f0, w, axis = 1, ramp = 0) {
  let region, host;
  return {
    describe: () => ({
      id: 'drive',
      rate: 0,
      stableRate: () => 0,
      fields: [{ field: BODY_FORCES_FIELD, access: 'accumulate' }],
    }),
    init(h) {
      host = h;
      // The world's body rows, as every solver that pushes on bodies covers.
      region = h.allocate('drive', h.bodyRows() * FORCE_WORDS * 8, 'f64', 1);
    },
    step(context) {
      const words = new Float64Array(host.memory.buffer, region.byteOffset, region.byteLength / 8);
      words.fill(0);
      const t = (context.tick + 0.5) / 60,
        grow = t < ramp ? (1 - Math.cos((Math.PI * t) / ramp)) / 2 : 1;
      words[row * FORCE_WORDS + axis] = grow * f0 * Math.sin(w * t);
    },
    exportPorts: (tick) => [{ field: 'bodyForces', region, tick, cell: [0, 0, 0] }],
    importPorts() {},
    stateRegions: () => [region],
    extraState: () => [],
  };
}

/** A box hull alone in still water, its own world, driven by `drive` when given; `mesh` and `mass` for another hull. */
function single(options = {}, drive, mesh = boxMesh([L, D, B]), mass = SEA_WATER * L * B * T) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    box = physics.addBody(null, {
      position: [0, D / 2 - T, 0],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
    }),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics }).add(new HullSolver(), {
      hulls: [{ row: box.row, mesh }],
      sea: { density: SEA_WATER, elevation: () => 0 },
      ...options,
    });
  if (drive) world.add(driver(box.row, ...drive), {}).couple(['drive', 'hull', 'rigid'], 'staggered');
  else world.couple(['hull', 'rigid'], 'staggered');
  return { world, box };
}

test('HullSolver: driven up and down, a box heaves as Cummins equation in the frequency domain says', () => {
  // Heave of amplitude F / |C - (m + A(w)) w^2 + i w B(w)| at each driving frequency w (Journee and Massie, Offshore
  // Hydromechanics, 2001, eqs. 6.20-6.31), A(w) and B(w) the box section's added mass and damping (Ursell-Tasai, the same
  // section for every station) times its length: the time-domain solver (its added mass at infinite frequency and its
  // radiation memory, Cummins 1962) must give the frequency-domain answer. Its own errors: the kernel taken from its
  // frequencies with B(w) linear between them, and the step (the load taken where a held load is energy-neutral, the
  // radiation carried there, O((w dt)^2)); measured 0.05, 0.57 and 0.35 percent at 60 steps a second, so a bound of 3
  // percent leaves room for the strips alone.
  const rho = SEA_WATER,
    m = rho * L * B * T,
    C = rho * GRAVITY * L * B,
    form = lewisForm(B, T, B * T),
    f0 = 2000;
  for (const w of [2.5, 2.9, 3.5]) {
    // Potential flow, as the frequency-domain answer is: no form drag.
    const { world, box } = single({ drag: false }, [f0, w]),
      rest = D / 2 - T;
    let amplitude = 0;
    for (let f = 1; f <= 40 * 60; f++) {
      world.advance(f);
      if (f > 30 * 60) amplitude = Math.max(amplitude, Math.abs(box.position[1] - rest));
    }
    const s = heaveSection(form, w, rho, GRAVITY),
      expected = f0 / Math.hypot(C - (m + s.addedMass * L) * w * w, w * s.damping * L);
    assert.ok(
      Math.abs(amplitude - expected) <= 0.03 * expected,
      `at ${w} rad/s: heave ${amplitude} m against ${expected} m`,
    );
  }
});

test('HullSolver: let go above its draft, a box settles as its damping says; without the water it carries, it heaves at its bare period', () => {
  // Its natural frequency w_n solves w^2 (m + A(w)) = C, and its damping ratio is B(w_n) / (2 sqrt((m + A) C)), 0.17 for this
  // box: after 10 s its heave is e^(-0.17 w_n 10) = 0.7 percent of the 5 cm it was let go from. With neither its added mass
  // nor its radiation it heaves on at 2 pi sqrt(m / C) (Journee and Massie, section 6.3).
  const { world, box } = single(),
    rest = D / 2 - T;
  box.setPosition([0, rest + 0.05, 0]);
  let late = 0;
  for (let f = 1; f <= 660; f++) {
    world.advance(f);
    if (f > 600) late = Math.max(late, Math.abs(box.position[1] - rest));
  }
  assert.ok(late <= 0.02 * 0.05, `it settles: ${late} m left after 10 s`);
  const bare = single({ addedMass: false, radiation: false }),
    crossings = [];
  bare.box.setPosition([0, rest + 0.05, 0]);
  let last = 0.05;
  for (let f = 1; f <= 600; f++) {
    bare.world.advance(f);
    const now = bare.box.position[1] - rest;
    if (last > 0 && now <= 0) crossings.push(f - now / (now - last));
    last = now;
  }
  const period = (crossings.at(-1) - crossings[0]) / (crossings.length - 1) / 60,
    expected = 2 * Math.PI * Math.sqrt((SEA_WATER * L * B * T) / (SEA_WATER * GRAVITY * L * B));
  assert.ok(Math.abs(period - expected) <= 0.02 * expected, `bare: period ${period} s against ${expected} s`);
});

/** The complex amplitudes of `signals` (sampled at 60 Hz from frame `from`) at frequency w: x(t) = Re(X e^(i w t)). */
function amplitudes(signals, w, from) {
  return signals.map((x) => {
    // Least squares on [cos, sin, 1, t]: the motion at w, a constant and a drift.
    const n = x.length - from,
      rows = [];
    for (let f = from; f < x.length; f++) {
      const t = (f + 1) / 60;
      rows.push([Math.cos(w * t), Math.sin(w * t), 1, t, x[f]]);
    }
    const N = Array.from({ length: 4 }, () => new Array(5).fill(0));
    for (const r of rows) for (let a = 0; a < 4; a++) for (let b = 0; b < 5; b++) N[a][b] += r[a] * r[b];
    for (let c = 0; c < 4; c++)
      for (let r = c + 1; r < 4; r++) {
        const f = N[r][c] / N[c][c];
        for (let k = c; k < 5; k++) N[r][k] -= f * N[c][k];
      }
    const sol = new Array(4).fill(0);
    for (let r = 3; r >= 0; r--) {
      let v = N[r][4];
      for (let k = r + 1; k < 4; k++) v -= N[r][k] * sol[k];
      sol[r] = v / N[r][r];
    }
    void n;
    // x = c cos + s sin = Re((c - i s) e^(i w t)).
    return [sol[0], -sol[1]];
  });
}

/** Solves the 2 by 2 complex system [[a, b], [c, d]] X = [f, g] (complex numbers as [re, im]). */
function solve2(a, b, c, d, f, g) {
  const mul = (x, y) => [x[0] * y[0] - x[1] * y[1], x[0] * y[1] + x[1] * y[0]],
    sub = (x, y) => [x[0] - y[0], x[1] - y[1]],
    div = (x, y) => {
      const m = y[0] * y[0] + y[1] * y[1];
      return [(x[0] * y[0] + x[1] * y[1]) / m, (x[1] * y[0] - x[0] * y[1]) / m];
    },
    det = sub(mul(a, d), mul(b, c));
  return [div(sub(mul(f, d), mul(b, g)), det), div(sub(mul(a, g), mul(c, f)), det)];
}

test('HullSolver: driven sideways, a box sways and rolls as the coupled frequency-domain equations say', () => {
  // Sway z and roll about x, coupled through the water (a24, b24 of each section about the centre of gravity, 0.25 m above
  // the waterline): [C - w^2 (M + A(w)) + i w B(w)] X = F with C the roll restoring rho g V GM (GM = KB + BM - KG, a box's:
  // T/2 + B^2/(12 T) - D/2) and nothing in sway. The radiation memory and the lateral added mass at infinite frequency must
  // give that. Driven above the roll's resonance (about 1.6 rad/s), the drift sway has no spring to hold is taken out with
  // the fit. The roll's own oscillation near 1.6 rad/s is barely damped (its potential damping is small there), so a drive
  // switched on at once leaves it ringing through the fit, which then moved by 3 to 7 percent with the window; the drive
  // grows over 10 s instead, and the fit holds within 0.1 percent from 20, 40 or 60 s. Measured 0.3 to 1.1 percent off at
  // 60 steps a second and 0.05 to 0.9 at 240 (the step's own error and the strips' floor): a bound of 3 percent.
  const rho = SEA_WATER,
    m = rho * L * B * T,
    ixx = (m * (D * D + B * B)) / 12,
    gm = T / 2 + (B * B) / (12 * T) - D / 2,
    c44 = rho * GRAVITY * L * B * T * gm,
    form = lewisForm(B, T, B * T),
    // The centre of gravity's depth under the waterline (body y: waterline T - D/2, centre 0): 0.25 m above it.
    pivot = T - D / 2 - 0,
    f0 = 2000;
  for (const w of [3, 4]) {
    // Potential flow, as the frequency-domain answer is: no form drag.
    const { world, box } = single({ drag: false }, [f0, w, 2, 10]),
      sway = [],
      roll = [];
    for (let f = 1; f <= 40 * 60; f++) {
      world.advance(f);
      sway.push(box.position[2]);
      roll.push(2 * box.rotation[0]);
    }
    const [X2, X4] = amplitudes([sway, roll], w, 20 * 60),
      s = lateralSection(form, w, rho, pivot, GRAVITY),
      a = (x) => x * L,
      [P2, P4] = solve2(
        [-w * w * (m + a(s.sway.addedMass)), w * a(s.sway.damping)],
        [-w * w * a(s.swayOfRoll.addedMass), w * a(s.swayOfRoll.damping)],
        [-w * w * a(s.rollOfSway.addedMass), w * a(s.rollOfSway.damping)],
        [c44 - w * w * (ixx + a(s.roll.addedMass)), w * a(s.roll.damping)],
        [0, -f0],
        [0, 0],
      );
    const close = (got, want, what) =>
      assert.ok(
        Math.hypot(got[0] - want[0], got[1] - want[1]) <= 0.03 * Math.hypot(...want),
        `at ${w} rad/s, ${what}: ${got} against ${want}`,
      );
    close(X2, P2, 'sway');
    close(X4, P4, 'roll');
  }
});

test('HullSolver: on a hull uneven fore and aft, heave drives pitch with the sign the strips give it', () => {
  // A wide short body aft (3 m by 2 m) and a narrow long one forward (1.5 m by 2.83 m), so its centre of buoyancy is at
  // its centre of mass (no trim) but its sections' added mass and damping are not even about it: heave and pitch couple
  // through A15 = sum a33 x and B15 = sum b33 x. Driven in heave, its pitch must follow with the phase that coupling gives
  // (a coupling of the wrong sign leaves the amplitudes and turns the pitch half a cycle): the coupled 2 by 2 equations, C
  // taken from the hull's own load (finite differences of wettedLoads). Measured 1.2 percent off in heave and 1.0 in pitch
  // at 60 steps a second (0.6 in pitch at 240): a bound of 3 percent. With the radiation force held from the step's start
  // while the load is taken 7/16 of the way in, the pitch was 5.2 percent off, an error first order in the step.
  const rho = SEA_WATER,
    lf = Math.sqrt(8),
    [ba, bf] = [3, 1.5],
    aft = boxMesh([2, D, ba], [-1, 0, 0]),
    fore = boxMesh([lf, D, bf], [lf / 2, 0, 0]),
    count = aft.vertices.length / 3,
    mesh = {
      vertices: Float64Array.from([...aft.vertices, ...fore.vertices]),
      indices: Uint32Array.from([...aft.indices, ...fore.indices.map((i) => i + count)]),
    },
    volume = (2 * ba + lf * bf) * T,
    m = rho * volume,
    izz = (m * (L * L + D * D)) / 12,
    rest = D / 2 - T,
    // Restoring, from the load itself: heave and pitch moved a little each way from rest.
    load = (dy, angle) =>
      wettedLoads(
        mesh,
        { position: [0, rest + dy, 0], rotation: [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)] },
        { density: rho, elevation: () => 0 },
        0,
        [0, rest + dy, 0],
      ),
    h = 1e-4,
    c11 = -(load(h, 0).force[1] - load(-h, 0).force[1]) / (2 * h),
    c15 = -(load(0, h).force[1] - load(0, -h).force[1]) / (2 * h),
    c51 = -(load(h, 0).torque[2] - load(-h, 0).torque[2]) / (2 * h),
    c55 = -(load(0, h).torque[2] - load(0, -h).torque[2]) / (2 * h),
    // The strips' coefficients at w, in the body's axes: heave-pitch sum a x, pitch sum a x^2.
    strips = (w) => {
      let [a11, a15, a55, b11, b15, b55] = [0, 0, 0, 0, 0, 0];
      for (const [b, x0, x1] of [
        [ba, -2, 0],
        [bf, 0, lf],
      ]) {
        const s = heaveSection(lewisForm(b, T, b * T), w, rho, GRAVITY),
          [i0, i1, i2] = [x1 - x0, (x1 * x1 - x0 * x0) / 2, (x1 ** 3 - x0 ** 3) / 3];
        a11 += s.addedMass * i0;
        a15 += s.addedMass * i1;
        a55 += s.addedMass * i2;
        b11 += s.damping * i0;
        b15 += s.damping * i1;
        b55 += s.damping * i2;
      }
      return { a11, a15, a55, b11, b15, b55 };
    },
    w = 3,
    f0 = 3000,
    { world, box } = single({ drag: false }, [f0, w, 1], mesh, m),
    heave = [],
    pitch = [];
  for (let f = 1; f <= 40 * 60; f++) {
    world.advance(f);
    heave.push(box.position[1] - rest);
    pitch.push(2 * box.rotation[2]);
  }
  const [X1, X5] = amplitudes([heave, pitch], w, 25 * 60),
    k = strips(w),
    [P1, P5] = solve2(
      [c11 - w * w * (m + k.a11), w * k.b11],
      [c15 - w * w * k.a15, w * k.b15],
      [c51 - w * w * k.a15, w * k.b15],
      [c55 - w * w * (izz + k.a55), w * k.b55],
      [0, -f0],
      [0, 0],
    );
  // The test tells the coupling's sign: with it turned round, the pitch would be far off.
  const [, F5] = solve2(
    [c11 - w * w * (m + k.a11), w * k.b11],
    [c15 + w * w * k.a15, -w * k.b15],
    [c51 + w * w * k.a15, -w * k.b15],
    [c55 - w * w * (izz + k.a55), w * k.b55],
    [0, -f0],
    [0, 0],
  );
  assert.ok(
    Math.hypot(F5[0] - P5[0], F5[1] - P5[1]) > 0.5 * Math.hypot(...P5),
    'a turned coupling would pitch otherwise',
  );
  assert.ok(Math.hypot(P5[0], P5[1]) > (0.1 * Math.hypot(P1[0], P1[1])) / L, 'the hull pitches noticeably');
  for (const [got, want, what] of [
    [X1, P1, 'heave'],
    [X5, P5, 'pitch'],
  ])
    assert.ok(
      Math.hypot(got[0] - want[0], got[1] - want[1]) <= 0.03 * Math.hypot(...want),
      `${what}: ${got} against ${want}`,
    );
});

test('HullSolver forward speed follows both heave-pitch cross terms and the quadratic pitch term of ordinary strip theory', async () => {
  await Physics.load({ threads: true });
  const rho = SEA_WATER;
  const [length, depth, beam, draft] = [4, 0.5, 0.7, 0.25];
  const mass = rho * length * beam * draft;
  const inertia = (mass * (length * length + depth * depth)) / 12;
  const speed = 2;
  const frequency = 3;
  const excitation = 80;
  const mesh = boxMesh([length, depth, beam]);
  const rest = depth / 2 - draft;
  const section = heaveSection(lewisForm(beam, draft, beam * draft), frequency, rho, GRAVITY);
  const heaveMass = section.addedMass * length;
  const heaveDamping = section.damping * length;
  const pitchMass = (section.addedMass * length ** 3) / 12;
  const pitchDamping = (section.damping * length ** 3) / 12;
  const restoringHeave = rho * GRAVITY * length * beam;
  const restoringPitch = (rho * GRAVITY * beam * length ** 3) / 12 - (mass * GRAVITY * (depth - draft)) / 2;
  const [wantHeave, wantPitch] = solve2(
    [restoringHeave - frequency ** 2 * (mass + heaveMass), frequency * heaveDamping],
    [-speed * heaveDamping, -frequency * speed * heaveMass],
    [speed * heaveDamping, frequency * speed * heaveMass],
    [
      restoringPitch - frequency ** 2 * (inertia + pitchMass) - speed ** 2 * heaveMass,
      frequency * pitchDamping + (speed ** 2 * heaveDamping) / frequency,
    ],
    [0, -excitation],
    [0, 0],
  );
  const hashes = [];
  for (const shared of [false, true]) {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory: worldMemory(shared) });
    using physics = new Physics(null, { arena: world.arena, fixedTimestep: 1 / 60 });
    const body = physics.addBody(null, {
      position: [0, rest, 0],
      linearVelocity: [speed, 0, 0],
      enabledTranslations: [true, true, false],
      enabledRotations: [false, false, true],
      colliders: { shape: 'box', halfExtents: [length / 2, depth / 2, beam / 2], mass },
    });
    world.add(new RigidSolver(), { physics });
    world.add(new HullSolver(), {
      hulls: [{ row: body.row, mesh, course: { speed } }],
      sea: { density: rho, elevation: () => 0 },
      drag: false,
      slamming: false,
      greenWater: false,
      memory: 20,
    });
    world.add(driver(body.row, excitation, frequency, 1, 4));
    world.couple(['drive', 'hull', 'rigid'], 'staggered');
    const heave = [];
    const pitch = [];
    for (let frame = 1; frame <= 38 * 60; frame++) {
      body.setLinearVelocity([speed, body.linearVelocity[1], 0]);
      world.advance(frame);
      heave.push(body.position[1] - rest);
      pitch.push(2 * body.rotation[2]);
    }
    const [actualHeave, actualPitch] = amplitudes([heave, pitch], frequency, 25 * 60);
    const cases = [
      ['heave', actualHeave, wantHeave],
      ['pitch', actualPitch, wantPitch],
    ].map(([label, actual, want]) => ({
      label,
      actual,
      want,
      error: Math.hypot(actual[0] - want[0], actual[1] - want[1]) / Math.hypot(...want),
    }));
    assert.ok(
      cases.every(({ error }) => error <= 0.03),
      JSON.stringify({
        cases,
        inertia: body.principalInertia,
        velocity: body.linearVelocity,
        angle: pitch.at(-1),
        heave: heave.at(-1),
      }),
    );
    const snapshot = world.takeSnapshot();
    world.advance(40 * 60);
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    world.advance(40 * 60);
    assert.equal(world.hash(), hash);
    hashes.push(hash);
  }
  assert.equal(hashes[0], hashes[1]);
});

test('HullSolver forward speed gives no radiation load from an unchanged fully trimmed course', () => {
  const trim = 0.05;
  const mesh = boxMesh([L, D, B]);
  const loads = [];
  for (const [speed, waterRelative] of [
    [0, undefined],
    [1, undefined],
    [1.25, 1],
  ]) {
    using physics = new Physics(null, { fixedTimestep: 1 / 60 });
    const body = physics.addBody(null, {
      position: [0, D / 2 - T, 0],
      rotation: [0, 0, Math.sin(trim / 2), Math.cos(trim / 2)],
      linearVelocity: [speed, 0, 0],
      lockRotations: true,
      enabledTranslations: [true, false, false],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: SEA_WATER * L * B * T },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, course: { trim, speed: waterRelative } }],
        sea: { density: SEA_WATER, elevation: () => 0 },
        drag: false,
        slamming: false,
        greenWater: false,
        rollDamping: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(120);
    const { region } = hull.exportPorts(120)[0];
    const load = new Float64Array(world.memory.buffer, region.byteOffset + body.row * FORCE_WORDS * 8, FORCE_WORDS);
    loads.push(Array.from(load));
  }
  for (const load of loads.slice(1)) {
    for (const axis of [1, 5]) assert.ok(Math.abs(load[axis] - loads[0][axis]) < 1e-3, `${load} vs ${loads[0]}`);
  }
});

test('a fixed heading gives ordinary-strip sway, roll and yaw cross loads at advancing speed', (context) => {
  const [length, depth, beam, draft] = [4, 0.5, 0.7, 0.25];
  const mesh = boxMesh([length, depth, beam]);
  const steps = 60;
  const rate = Math.PI;
  const amplitude = 0.001;
  const speed = 1.2;
  const section = lateralSection(lewisForm(beam, draft, beam * draft), rate, SEA_WATER, 0, GRAVITY);
  const swayMass = section.sway.addedMass * length;
  const swayDamping = section.sway.damping * length;
  const rollMass = ((section.rollOfSway.addedMass + section.swayOfRoll.addedMass) * length) / 2;
  const rollDamping = ((section.rollOfSway.damping + section.swayOfRoll.damping) * length) / 2;

  function play(forward, driven) {
    const world = new PhysicsWorld({ rate: { num: steps, den: 1 }, bodyRows: 1, memory: worldMemory(false) });
    // A forced-oscillation rig prescribes the body state and leaves the solver's force response available to measure.
    let region;
    const words = () => new Float32Array(world.memory.buffer, region.byteOffset, BODY_WORDS);
    const rig = {
      describe: () => ({
        id: 'rig',
        fields: [
          { field: BODIES_FIELD, access: 'write' },
          { field: BODY_FORCES_FIELD, access: 'write' },
        ],
        rate: 0,
        stableRate: () => 0,
      }),
      init(host) {
        region = host.allocate('motion', BODY_WORDS * 4, 'f32', 2);
        words()[6] = 1;
        words()[16] = 1 / (SEA_WATER * length * beam * draft);
        words()[23] = words()[24] = 1;
      },
      step({ tick }) {
        const angle = (rate * tick) / steps;
        const yaw = driven === 'yaw' ? amplitude * Math.sin(angle) : 0;
        const roll = driven === 'roll' ? amplitude * Math.sin(angle) : 0;
        const body = words();
        body[3] = Math.sin(roll / 2);
        body[4] = Math.sin(yaw / 2);
        body[6] = Math.cos((yaw + roll) / 2);
        body[10] = forward;
        body[12] = driven === 'sway' ? amplitude * rate * Math.cos(angle) : 0;
        body[13] = driven === 'roll' ? amplitude * rate * Math.cos(angle) : 0;
        body[14] = driven === 'yaw' ? amplitude * rate * Math.cos(angle) : 0;
      },
      exportPorts: (tick) => [{ field: BODIES_FIELD.name, region, tick, cell: [0, 0, 0] }],
      importPorts() {},
      stateRegions: () => [region],
      extraState: () => [],
    };
    const hull = new HullSolver();
    world
      .add(rig, {})
      .add(hull, {
        hulls: [{ row: 0, mesh, course: { speed: forward, lateralHeading: 0 } }],
        sea: { elevation: () => 0, density: SEA_WATER },
        drag: false,
        slamming: false,
        greenWater: false,
        rollDamping: false,
        diffraction: false,
      })
      .couple(['rig', 'hull'], 'staggered');
    const reported = hull.stateRegions().find((region) => region.name === 'radiated');
    const real = [0, 0, 0];
    const quadrature = [0, 0, 0];
    const begin = 24 * steps;
    const end = 36 * steps;
    for (let frame = 1; frame <= end; frame++) {
      world.advance(frame);
      if (frame > begin) {
        const words = new Float64Array(world.memory.buffer, reported.byteOffset, 7);
        const phase = (rate * (frame - 1)) / steps;
        for (let k = 0; k < 3; k++) {
          real[k] += (words[k + 3] * Math.cos(phase) * 2) / (end - begin);
          quadrature[k] += (words[k + 3] * Math.sin(phase) * 2) / (end - begin);
        }
      }
    }
    return [real, quadrature];
  }
  const yaw = play(speed, 'yaw');
  const noYaw = play(0, 'yaw');
  const sway = play(speed, 'sway');
  const noSway = play(0, 'sway');
  const roll = play(speed, 'roll');
  const noRoll = play(0, 'roll');
  const received = [
    [yaw[0][0] - noYaw[0][0], yaw[1][0] - noYaw[1][0]],
    [yaw[0][1] - noYaw[0][1], yaw[1][1] - noYaw[1][1]],
    [sway[0][2] - noSway[0][2], sway[1][2] - noSway[1][2]],
    [roll[0][2] - noRoll[0][2], roll[1][2] - noRoll[1][2]],
    [yaw[0][2] - noYaw[0][2], yaw[1][2] - noYaw[1][2]],
  ];
  // STF Eqs. 43–54, with engine yaw opposite the sectional slope.
  const expected = [
    [-speed * swayMass * rate, -speed * swayDamping],
    [-speed * rollMass * rate, -speed * rollDamping],
    [speed * swayMass * rate, speed * swayDamping],
    [speed * rollMass * rate, speed * rollDamping],
    [(-(speed ** 2) * swayDamping) / rate, speed ** 2 * swayMass],
  ].map((pair) => pair.map((value) => value * amplitude));
  const errors = received.map((pair, i) => {
    const target = expected[i];
    return Math.hypot(pair[0] - target[0], pair[1] - target[1]) / Math.hypot(...target);
  });
  for (const [i, error] of errors.entries()) {
    assert.ok(error < 0.01, JSON.stringify({ i, error, received, expected }));
  }
  context.diagnostic(JSON.stringify({ errors }));
});

test('HullSolver forward speed rejects a broad hull beyond its longitudinal restoring range', () => {
  const size = [4, 1, 2];
  using physics = new Physics(null, { fixedTimestep: 1 / 60 });
  const body = physics.addBody(null, {
    colliders: { shape: 'box', halfExtents: [2, 0.5, 1], mass: SEA_WATER * 4 },
  });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(new RigidSolver(), { physics })
    .add(new HullSolver(), {
      hulls: [{ row: body.row, mesh: boxMesh(size), course: { speed: 2 } }],
      sea: { density: SEA_WATER, elevation: () => 0 },
    })
    .couple(['hull', 'rigid'], 'staggered');
  assert.throws(() => world.advance(1), /ordinary-strip pitch stability range\. Use a speed below 1\.[0-9]+ m\/s/);
});

test('HullSolver forward speed roll follows the ITTC lift, friction and eddy terms', () => {
  const [length, depth, breadth, draft] = [8, 1, 1.5, 0.5];
  const mass = SEA_WATER * length * breadth * draft;
  const mesh = boxMesh([length, depth, breadth]);
  const p = 0.125;
  const dt = 1 / 60;
  const inertiaOwn = (mass * (depth ** 2 + breadth ** 2)) / 12;
  const memory = hullMemory(mesh, mass, [0, 0, 0], SEA_WATER, dt);
  const added = memory.lateralInfinite;
  const inertia = inertiaOwn + added[21];
  const gm = breadth ** 2 / (12 * draft) - draft / 2;
  const frequency = Math.sqrt((mass * GRAVITY * gm) / inertia);
  const friction = memory.rollFriction * Math.sqrt(2 * Math.PI * SEA_VISCOSITY * frequency);
  const normalizedLift = (2 * Math.PI * draft) / length + 0.3 * ((4.1 * breadth) / length - 0.045);
  // At this draft the centre of gravity is on the waterline. Eq. 33's lever bracket is one.
  const lift = 0.5 * SEA_WATER * length * draft ** 3 * normalizedLift * 0.3 * 0.5;
  const theorizedMoment = (speed) => {
    const k = 0.04 * frequency * length;
    const c =
      (memory.rollEddy * p * k ** 2) / (speed ** 2 + k ** 2) +
      friction * (1 + (4.1 * speed) / (frequency * length)) +
      lift * speed;
    return (-c * p) / (1 + (dt * c) / inertia);
  };
  const held = (velocity, course) => {
    using physics = new Physics(null, { fixedTimestep: dt, substeps: 1 });
    const body = physics.addBody(null, {
      linearVelocity: [velocity, 0, 0],
      angularVelocity: [p, 0, 0],
      colliders: { shape: 'box', halfExtents: [length / 2, depth / 2, breadth / 2], mass },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, course }],
        sea: { elevation: () => 0 },
        greenWater: false,
        slamming: false,
        drag: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    const forces = new Float64Array(world.memory.buffer, region.byteOffset, region.byteLength / 8);
    return forces[body.row * FORCE_WORDS + 3];
  };
  const still = held(0, { speed: 0 });
  // Eliminate the freely coupled sway row of the added-mass solve, then compare the change in held torque.
  const fold = inertiaOwn / (inertia - (added[15] * added[20]) / (mass + added[14]));
  for (const [actual, speed] of [
    [held(1, {}), 1],
    [held(1.5, { speed: 1 }), 1],
    [held(2, {}), 2],
    [held(-1, {}), 0],
  ]) {
    const expected = fold * (theorizedMoment(speed) - theorizedMoment(0));
    assert.ok(
      Math.abs(actual - still - expected) < 1e-5 * Math.max(1, Math.abs(expected)),
      'at ' + speed + ' m/s, held torque change ' + (actual - still) + ' against ' + expected,
    );
  }
});

test('HullSolver bilge keel damping follows measured-range drag, wet span and forward lift', () => {
  const dt = 1 / 60;
  const mesh = boxMesh([L, D, B]);
  const mass = SEA_WATER * L * B * T;
  const frequency = (2 * Math.PI) / 2.4;
  const rootDepth = 0.45;
  const armSide = 0.68;
  const length = 3;
  const breadth = 0.1;
  const keels = [-1, 1].map((side) => ({
    root: [0, -rootDepth, side * armSide],
    span: [-0.06, side * 0.08],
    length,
    rollFrequency: frequency,
  }));
  const portMass = 1 / Math.fround(1 / mass);
  const inertia = 1 / Math.fround(12 / (mass * (D * D + B * B)));
  const mem = hullMemory(mesh, portMass, [0, 0, 0], SEA_WATER, dt);
  const rollInertia = inertia + mem.lateralInfinite[21];
  const arm = 0.6 * rootDepth + 0.8 * armSide;
  const run = (y, rate, bilgeKeels, speed = 0, rollDamping = true) => {
    using physics = new Physics(null, { fixedTimestep: dt, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, y, 0],
      angularVelocity: [rate, 0, 0],
      linearVelocity: [speed, 0, 0],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, bilgeKeels, course: speed ? { speed } : undefined }],
        sea: { elevation: () => 0 },
        addedMass: speed > 0,
        radiation: speed > 0,
        rollDamping,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    const forces = new Float64Array(world.memory.buffer, region.byteOffset, region.byteLength / 8);
    return forces[body.row * FORCE_WORDS + 3];
  };
  for (const [y, rate, fraction, speed = 0] of [
    [D / 2 - T, 0.001, 1],
    [D / 2 - T, 0.125, 1],
    [D / 2 - T, -0.125, 1],
    [D / 2 - T, 0.28, 1],
    [D / 2 - T, 0.4, 1],
    [0.5, 0.125, 1 / 6],
    [2, 0.125, 0],
    [D / 2 - T, 0.125, 1, 1],
  ]) {
    const f = 1.3;
    const effectiveWidth = breadth * fraction;
    const amplitude = Math.abs(rate) / frequency;
    const kc = (Math.PI * arm * amplitude * f) / effectiveWidth;
    // The experimental fit bounds the force coefficient below Ikeda's range. Evaluate the published polynomial
    // with host math in this reference. Only the transition interval mixes the two independently evaluated forces.
    const logKc = Math.log(Math.max(kc, 0.3));
    const wassermann = 0.47 * logKc ** 2 - 4.94 * logKc + 13.75;
    const ikeda = 22.5 / kc + 2.4;
    const transition = Math.max(0, Math.min(1, kc - 3));
    const weight = 3 * transition ** 2 - 2 * transition ** 3;
    const cd = kc >= 4 ? ikeda : (1 - weight) * wassermann + weight * ikeda;
    const cDrag = SEA_WATER * length * effectiveWidth * f * f * arm ** 3 * cd * Math.abs(rate);
    const liftArm = arm + breadth / 2;
    const transverse = liftArm * Math.abs(rate);
    const relative = Math.hypot(speed, transverse);
    const attack = Math.atan2(transverse, speed);
    const normalLift = (Math.PI * SEA_WATER * effectiveWidth ** 2 * attack * speed * relative) / 2;
    const cKeel = cDrag + (2 * normalLift * liftArm) / Math.abs(rate);
    const added = mem.lateralInfinite;
    const inertiaRatio = (Math.min(30, 2 * kc) / 10.1969) ** 2.1764;
    const cm = 1.12 + 3.3528 / (1 + 1 / inertiaRatio);
    const plateMass = (Math.PI * SEA_WATER * effectiveWidth ** 2 * length * cm) / 2;
    const fold = (plates) => {
      if (!speed) return 1;
      // The pair's heave and pitch couplings cancel. The heave block does not contribute to the roll impulse.
      const cross = added[15] - 0.6 * liftArm * plates;
      const sway = portMass + added[14] + 0.36 * plates;
      return inertia / (rollInertia + liftArm * liftArm * plates - (cross * cross) / sway);
    };
    const inviscid = run(y, rate, undefined, speed, false);
    const plateInviscid = speed ? run(y, rate, keels, speed, false) : inviscid;
    // Remove each inviscid force and invert the held-time impulse with that hull's inertia.
    const viscous = (held, baseline, plates) => {
      const moment = (held - baseline) / fold(plates);
      return -moment / (rate + (dt * moment) / (speed ? rollInertia : inertia));
    };
    const bare = run(y, rate, undefined, speed);
    const fitted = run(y, rate, keels, speed);
    const actual = viscous(fitted, plateInviscid, plateMass) - viscous(bare, inviscid, 0);
    assert.ok(
      Math.abs(actual - cKeel) < 1e-5 * Math.max(1, cKeel),
      JSON.stringify({ y, rate, speed, fraction, actual, expected: cKeel }),
    );
    if (fraction) assert.ok((fitted - bare) * rate < 0, 'bilge drag removes roll energy');
  }
  const plates = [-1, 1].map((side) => ({
    root: [0, -D / 2, (side * B) / 2],
    span: [-0.06, side * 0.08],
    length,
    rollFrequency: frequency,
  }));
  const detached = plates.map((plate, i) => ({
    ...plate,
    // Translate parallel to the plate normal so the roll arm and total wet breadth stay fixed.
    root: [0, plate.root[1] + 0.016, plate.root[2] + (i ? 0.012 : -0.012)],
  }));
  const cornerArm = (0.6 * D) / 2 + (0.8 * B) / 2;
  const f = 1.3;
  const y = D / 2 - T;
  for (const rate of [0.125, -0.125]) {
    const kc = (Math.PI * cornerArm * Math.abs(rate) * f) / (frequency * breadth);
    const logKc = Math.log(kc);
    const drag = 0.47 * logKc ** 2 - 4.94 * logKc + 13.75;
    const suction = (0.3 * kc + 1.95) * breadth;
    const floor = B / 2;
    const aftWall = Math.min(T, suction);
    const aftFloor = Math.min(floor, suction);
    // The analytic moment of a pressure strip with a linearly changing normal lever.
    const ahead = 1.2 * ((floor * floor) / 3 + T * (D / 4 - T / 6));
    const aft = (drag - 1.2) * (aftWall * (D / 2 - aftWall / 2) + aftFloor * (floor - aftFloor / 2));
    const expected = 0.5 * SEA_WATER * length * (f * cornerArm) ** 2 * Math.abs(rate) * (ahead + aft);
    const inviscid = run(y, rate, undefined, 0, false);
    const coefficient = (held) => {
      const moment = held - inviscid;
      return -moment / (rate + (dt * moment) / inertia);
    };
    const actual = coefficient(run(y, rate, plates)) - coefficient(run(y, rate, detached));
    assert.ok(Math.abs(actual - expected) < 1e-5 * expected, JSON.stringify({ actual, expected, rate }));
  }
  assert.throws(() => run(D / 2 - T, 0.125, [{ root: [0, -0.4, 0.7], span: [0, 0], length }]), /nonzero finite span/);
});

test('HullSolver roll damping uses the selected carried inertia', async () => {
  const dt = 1 / 60;
  const rate = 0.25;
  const mesh = boxMesh([L, D, B]);
  const waterline = Math.fround(T - D / 2);
  const mass = SEA_WATER * L * B * T;
  const portMass = 1 / Math.fround(1 / mass);
  const dryInertia = 1 / Math.fround(12 / (mass * (D ** 2 + B ** 2)));
  const memory = hullMemory(mesh, portMass, [0, 0, 0], SEA_WATER, dt);
  const panels = await bakeHullPanels(mesh, { waterline, frequencies: [0.4, 0.8], headings: 0 });
  const coupled = panels.infiniteMass.slice();
  const pitchInertia = 1 / Math.fround(12 / (mass * (L ** 2 + D ** 2)));
  const yawInertia = 1 / Math.fround(12 / (mass * (L ** 2 + B ** 2)));
  for (const [i, own] of [portMass, portMass, portMass, dryInertia, yawInertia, pitchInertia].entries())
    coupled[7 * i] += own;
  // Eliminate the other axes to recover the roll moment accepted after added-mass coupling.
  const eliminated = [0, 1, 2, 4, 5];
  for (const [i, axis] of eliminated.entries()) {
    const remaining = [...eliminated.slice(i + 1), 3];
    for (const row of remaining)
      for (const column of remaining)
        coupled[6 * row + column] -= (coupled[6 * row + axis] * coupled[6 * axis + column]) / coupled[7 * axis];
  }
  const heldMoment = ({ carried, rollDamping, elevation = -waterline }) => {
    using physics = new Physics(null, { fixedTimestep: dt, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, elevation, 0],
      angularVelocity: [rate, 0, 0],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -GRAVITY, 0] })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, panels }],
        sea: { elevation: () => 0 },
        radiation: false,
        addedMass: carried,
        rollDamping,
        drag: false,
        slamming: false,
        greenWater: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    return new Float64Array(world.memory.buffer, region.byteOffset, region.byteLength / 8)[body.row * FORCE_WORDS + 3];
  };
  const stiffness = SEA_WATER * GRAVITY * L * (B ** 3 / 12 + B * T * ((T - D) / 2));
  for (const carried of [true, false]) {
    const inertia = dryInertia + (carried ? panels.infiniteMass[21] : 0);
    const natural = Math.sqrt(stiffness / inertia);
    const damping = memory.rollEddy * rate + memory.rollFriction * Math.sqrt(2 * Math.PI * SEA_VISCOSITY * natural);
    const expected =
      ((-damping * rate) / (1 + (dt * damping) / inertia)) * (dryInertia / (carried ? coupled[21] : inertia));
    const actual = heldMoment({ carried, rollDamping: true }) - heldMoment({ carried, rollDamping: false });
    assert.ok(Math.abs(actual / expected - 1) < 2e-5, JSON.stringify({ carried, expected, actual }));
  }
  assert.equal(heldMoment({ carried: true, rollDamping: true, elevation: D }), 0, 'a dry hull has no water drag');
});

test('HullSolver applies no exterior water load to a fully airborne hull', (context) => {
  const mesh = boxMesh([L, D, B]);
  const calm = { density: SEA_WATER, elevation: () => 0 };
  const beamSea = oneWave(0.3, 2, 3, 6);
  const cases = [
    ['added inertia', calm, { radiation: false }],
    ['radiation and course', calm, { course: { speed: 1, lateralHeading: 0 } }],
    ['diffraction', beamSea, { addedMass: false, radiation: false }],
    ['drift', beamSea, { addedMass: false, radiation: false, diffraction: false, drift: true }],
  ];
  for (const [label, sea, options] of cases) {
    using physics = new Physics(null, { fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, 3 * D, 0],
      linearVelocity: [1, 0, 0.75],
      angularVelocity: [0.2, 0, 0],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: SEA_WATER * L * B * T },
    });
    const hull = new HullSolver();
    const { course, ...settings } = options;
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, course }],
        sea,
        memory: 2,
        drag: false,
        rollDamping: false,
        drift: false,
        greenWater: false,
        slamming: false,
        ...settings,
      })
      .couple(['hull', 'rigid'], 'staggered');
    body.addForce([0, 0, 1_000]);
    const samples = [];
    for (let frame = 1; frame <= 4; frame++) {
      world.advance(frame);
      const { region } = hull.exportPorts(frame)[0];
      const loads = new Float64Array(world.memory.buffer, region.byteOffset + body.row * FORCE_WORDS * 8, 6);
      samples.push(Math.max(...loads.map(Math.abs)));
    }
    assert.ok(body.position[1] > 2 * D, 'the hull stayed above every wave');
    context.diagnostic(`${label}: ${Math.max(...samples)} maximum component`);
    assert.ok(
      samples.every((load) => load === 0),
      `${label}: ${samples}`,
    );
  }
});

test('HullSolver re-entry after a dry interval starts a fresh radiation history and replays', () => {
  const mesh = boxMesh([L, D, B]);
  const wetY = D / 2 - T;
  const enter = (startedWet) => {
    using physics = new Physics(null, { fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, wetY, 0],
      linearVelocity: [1, 0.5, 0.75],
      angularVelocity: [0.2, 0.1, 0.15],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: SEA_WATER * L * B * T },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, course: { speed: 1, lateralHeading: 0 } }],
        sea: { elevation: (_x, _z, t) => ((startedWet && t < 3 / 60) || t >= 6 / 60 ? 0 : -3 * D) },
        memory: 2,
        drag: false,
        drift: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(3);
    world.advance(4);
    const snapshot = world.takeSnapshot();
    const land = () => {
      body.setPosition([0, wetY - 0.05, 0]);
      body.setRotation([0, 0, 0, 1]);
      body.setLinearVelocity([1, -0.25, 0.125]);
      body.setAngularVelocity([0, 0, 0.1]);
      world.advance(7);
      const { region } = hull.exportPorts(7)[0];
      return Array.from(new Float64Array(world.memory.buffer, region.byteOffset + body.row * FORCE_WORDS * 8, 6));
    };
    const load = land();
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    assert.deepEqual(land(), load);
    assert.equal(world.hash(), hash);
    return load;
  };
  const fresh = enter(false);
  assert.ok(fresh[1] > 0, 'the re-entered hull feels water');
  assert.deepEqual(enter(true), fresh);
});

test('HullSolver bilge keel inertia opposes wet normal acceleration and counts baked geometry once', async () => {
  const mass = SEA_WATER * L * B * T;
  const representedMass = 1 / Math.fround(1 / mass);
  const mesh = boxMesh([L, D, B]);
  const length = 3;
  const breadth = 0.1;
  const keels = [-1, 1].map((side) => ({
    root: [0, -0.4, (side * B) / 2],
    span: [0, side * breadth],
    length,
  }));
  const heldForce = (y, bilgeKeels, addedMass = true, panels, rollRate = 0) => {
    using physics = new Physics(null, { fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, y, 0],
      angularVelocity: [rollRate, 0, 0],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -GRAVITY, 0] })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, bilgeKeels, panels }],
        sea: { elevation: () => 0 },
        addedMass,
        radiation: false,
        rollDamping: false,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    const forces = new Float64Array(world.memory.buffer, region.byteOffset, region.byteLength / 8);
    return forces[body.row * FORCE_WORDS + 1];
  };
  for (const [y, wet] of [
    [0.3, true],
    [0.45, false],
  ]) {
    const draft = D / 2 - Math.fround(y);
    const hydro = SEA_WATER * GRAVITY * L * B * draft;
    const own = representedMass * GRAVITY;
    const bare = L * heaveAddedMassInfinite(B, lewisForm(B, draft, B * draft), SEA_WATER);
    const plates = wet ? (1.12 * Math.PI * SEA_WATER * breadth * breadth * length) / 2 : 0;
    const fold = (extra) => own + (representedMass * (hydro - own)) / (representedMass + bare + extra);
    const measured = heldForce(y, keels) - heldForce(y, undefined);
    assert.ok(Math.abs(measured - (fold(plates) - fold(0))) < 1e-7, JSON.stringify({ y, measured }));
    assert.ok(Math.abs(heldForce(y, keels, false) - hydro) < 1e-7);
  }

  const y = 0.3;
  const panels = await bakeHullPanels(mesh, { waterline: -y, frequencies: [0.4, 0.8], headings: 0 });
  const resolved = keels.map((keel) => ({ ...keel, includedInPanels: true }));
  assert.throws(() => heldForce(y, resolved), /only with a Hull.panels response/);
  const bakedOnly = heldForce(y, undefined, true, panels);
  const resolvedAtRest = heldForce(y, resolved, true, panels);
  const separatelyModelled = heldForce(y, keels, true, panels);
  assert.equal(resolvedAtRest, bakedOnly, 'the table already carries the wet plate linear inertia');
  assert.ok(separatelyModelled !== bakedOnly, 'a plate omitted from the bake still adds its linear inertia');
  const rollRate = 0.5;
  const rolling = heldForce(y, undefined, true, panels, rollRate);
  const rollingWithPlate = heldForce(y, resolved, true, panels, rollRate);
  assert.ok(rollingWithPlate !== rolling, 'the baked plate retains the excursion-dependent contribution');
});

test('HullSolver reproduces held-out Irkal BK10 roll damping at two step sizes', () => {
  // Irkal et al. (2016), Tables 1–2 and figures 2–3: a 0.58 m parallel section on a fixed roll bearing.
  // The tank's prescribed 20 degree release belongs to the input. Damping and period are independent outputs.
  const length = 0.58;
  const breadth = 0.3;
  const depth = 0.2;
  const draft = 0.12;
  const radius = 0.025;
  const kg = 0.08;
  const mass = 20.88;
  const rollInertia = 0.2258; // Bifilar pendulum, the value in parentheses in Table 2.
  const plateBreadth = 0.01;
  const release = Math.PI / 9;
  const shoulder = breadth / 2 - radius;
  const shoulderY = radius - kg;
  const profile = [[depth - kg, breadth / 2]];
  for (const side of [1, -1]) {
    for (let i = 0; i <= 8; i++) {
      const theta = (-((side === 1 ? 0 : 1) + i / 8) * Math.PI) / 2;
      profile.push([shoulderY + radius * Math.sin(theta), side * shoulder + radius * Math.cos(theta)]);
    }
  }
  profile.push([depth - kg, -breadth / 2]);
  const rows = profile.length;
  const vertices = Float64Array.from([-length / 2, length / 2].flatMap((x) => profile.flatMap(([y, z]) => [x, y, z])));
  const triangles = [];
  for (let i = 0; i < rows; i++) {
    const j = (i + 1) % rows;
    triangles.push(i, j, rows + j, i, rows + j, rows + i);
  }
  for (let i = 1; i < rows - 1; i++) triangles.push(0, i + 1, i, rows, rows + i, rows + i + 1);
  const mesh = { vertices, indices: Uint32Array.from(triangles) };
  const plates = [-1, 1].map((side) => ({
    root: [0, shoulderY - radius / Math.sqrt(2), side * (shoulder + radius / Math.sqrt(2))],
    span: [-plateBreadth / Math.sqrt(2), (side * plateBreadth) / Math.sqrt(2)],
    length,
  }));
  const decay = (level, bilgeKeels) => {
    const hz = 60 * (1 << level);
    using physics = new Physics(null, { fixedTimestep: 1 / hz, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, kg - draft, 0],
      rotation: [Math.sin(release / 2), 0, 0, Math.cos(release / 2)],
      enabledTranslations: [false, false, false],
      enabledRotations: [true, false, false],
      colliders: { shape: 'box', halfExtents: [length / 2, depth / 2, breadth / 2], mass },
    });
    body.setMassProperties({
      mass,
      centerOfMass: [0, 0, 0],
      inertia: [
        rollInertia,
        (mass * (length * length + breadth * breadth)) / 12,
        (mass * (length * length + depth * depth)) / 12,
      ],
    });
    const world = new PhysicsWorld({ rate: { num: hz, den: 1 }, gravity: [0, -9.81, 0] })
      .add(new RigidSolver(), { physics })
      .add(new HullSolver(), {
        level,
        hulls: [{ row: body.row, mesh, bilgeKeels }],
        sea: { density: 1000, elevation: () => 0 },
        viscosity: 1e-6,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    const peaks = [];
    let before = release;
    let last = release;
    for (let step = 1; step <= 7 * hz && peaks.length < 5; step++) {
      world.advance(step);
      const value = 2 * Math.atan2(body.rotation[0], body.rotation[3]);
      if (step > hz / 2 && last > 0 && last > before && last > value) {
        const curvature = (value + before - 2 * last) / 2;
        const slope = (value - before) / 2;
        const extremum = -slope / (2 * curvature);
        peaks.push([(step - 1 + extremum) / hz, last + slope * extremum + curvature * extremum * extremum]);
      }
      before = last;
      last = value;
    }
    assert.equal(peaks.length, 5, 'five positive peaks after release, as in the experiment');
    const decrement = Math.log(peaks[0][1] / peaks[4][1]) / 4;
    const damping = decrement / Math.hypot(2 * Math.PI, decrement);
    const period = ((peaks[4][0] - peaks[0][0]) / 4) * Math.sqrt(1 - damping * damping);
    return { damping, period };
  };
  const bare = decay(1, undefined);
  for (const level of [1, 2]) {
    const actual = decay(level, plates);
    // Table 6, BK10 at d=0.12 m: the published mean and standard deviation over four tank runs.
    assert.ok(Math.abs(actual.damping - 0.077) <= 0.00203, JSON.stringify({ level, ...actual }));
    assert.ok(actual.damping > bare.damping, 'the plates increase free-roll damping');
    assert.ok(actual.period > bare.period, 'the plates lengthen the period');
  }
  // Table 8 also reports a measured 1.196 s for BK10. The simulated period is roughly 1.124 s.
  // That period residual remains open and has no inflated passing tolerance.
});

test('HullSolver 3D surge mass converges for a floating hemisphere', () => {
  const radius = 1;
  const density = 1000;
  const force = 900;
  const displaced = (2 * Math.PI * radius ** 3 * density) / 3;
  const makeHull = (rings, around) => {
    const vertices = [0, -radius, 0];
    for (let j = 1; j <= rings; j++) {
      const theta = (j * Math.PI) / (2 * rings);
      for (let i = 0; i < around; i++) {
        const azimuth = (2 * Math.PI * i) / around;
        vertices.push(
          radius * Math.sin(theta) * Math.cos(azimuth),
          j === rings ? 0 : -radius * Math.cos(theta),
          radius * Math.sin(theta) * Math.sin(azimuth),
        );
      }
    }
    vertices.push(0, 0, 0);
    const top = 1 + rings * around;
    const indices = [];
    for (let i = 0; i < around; i++) {
      const j = (i + 1) % around;
      indices.push(0, 1 + i, 1 + j);
      for (let row = 0; row < rings - 1; row++) {
        const lower = 1 + row * around;
        const upper = lower + around;
        indices.push(lower + i, upper + i, upper + j, lower + i, upper + j, lower + j);
      }
      indices.push(top, top - around + j, top - around + i);
    }
    return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
  };
  const measure = (mesh, surgeAddedMass, y = 0, depth = Infinity) => {
    using physics = new Physics(null, { fixedTimestep: 1 / 60, substeps: 1 });
    const mass = density * volumeBelow(mesh, [0, 1, 0], 0);
    const body = physics.addBody(null, {
      position: [0, y, 0],
      enabledTranslations: [true, false, false],
      lockRotations: true,
      colliders: { shape: 'box', halfExtents: [radius, radius / 2, radius], mass },
    });
    const sea =
      depth === Infinity
        ? { density, elevation: () => 0 }
        : new SpectralSea({
            waves: {
              frequencies: new Float64Array([1]),
              directions: new Float64Array([0]),
              energy: new Float64Array([0]),
              depth,
              density,
            },
          });
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(new HullSolver(), {
        hulls: [{ row: body.row, mesh, surgeAddedMass }],
        sea,
        radiation: false,
        rollDamping: false,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    body.addForce([force, 0, 0]);
    world.advance(12);
    const previous = body.linearVelocity[0];
    world.advance(42);
    const normalAcceleration = 2 * (body.linearVelocity[0] - previous);
    return (force / normalAcceleration - body.mass) / displaced;
  };
  const coarse = makeHull(6, 18);
  const fine = makeHull(10, 24);
  const low = measure(coarse, true);
  const high = measure(fine, true);
  // Hulme (1982) equation 5.15: the normalized infinite-frequency surge limit 0.273239.
  const reference = 0.273239;
  assert.ok(Math.abs(high - reference) < 0.01 * reference, JSON.stringify({ low, high, reference }));
  assert.ok(Math.abs(high - reference) < 0.65 * Math.abs(low - reference));
  assert.ok(Math.abs(measure(coarse, undefined)) < 2e-6, 'the optional impulse path is off by default');
  assert.ok(Math.abs(measure(coarse, true, 2)) < 2e-6, 'a fully dry hull carries no surge water');
  const shallow = measure(coarse, true, 0, 1.15);
  // Independently integrate the same 198 planar faces in a Python/NumPy image solve with a rigid bed.
  assert.ok(Math.abs(shallow - 0.315714) < 5e-4, JSON.stringify({ shallow, low }));
  assert.ok(shallow > low, 'the closer bed increases surge inertia in this geometry');
  assert.throws(() => measure(coarse, true, 0, 0.9), /draft smaller than the local water depth/);
});

test('HullSolver infers its forward course through the mean current while retaining wave encounter', () => {
  const held = (currentSpeed, speed) => {
    using physics = new Physics(null, { fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, D / 2 - T, 0],
      linearVelocity: [1, 0.06, 0],
      angularVelocity: [0.125, 0, 0.08],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: SEA_WATER * L * B * T },
    });
    const sea = new SpectralSea({
      waves: {
        frequencies: Float64Array.of(0.42),
        directions: Float64Array.of(Math.PI),
        energy: Float64Array.of(0.004),
        depth: 4,
        density: SEA_WATER,
      },
      current: {
        cell: [0, 0, 0],
        medium: 'water',
        sample(_x, _y, _z, _t, out) {
          out.velocity[0] = currentSpeed;
          out.velocity[1] = 0;
          out.velocity[2] = 0.24;
          out.density = SEA_WATER;
          out.temperature = 288.15;
          return out;
        },
      },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh: boxMesh([L, D, B]), course: { speed, trim: 0.03 } }],
        sea,
        drift: false,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    const row = new Float64Array(world.memory.buffer, region.byteOffset + body.row * FORCE_WORDS * 8, FORCE_WORDS);
    return Array.from(row);
  };
  const predicted = held(0.25, 0.75);
  assert.deepEqual(
    held(0.25, undefined),
    predicted,
    'the centreline current feeds radiation, diffraction and viscous roll',
  );
  const throughGround = held(0.25, 1);
  assert.ok(Math.abs(predicted[1] - throughGround[1]) > 5 && Math.abs(predicted[3] - throughGround[3]) > 1);
  assert.deepEqual(held(1, undefined), held(1, 0), 'a hull that drifts with the tide has zero advective course');
});

test('HullSolver short-wave reflection uses pinned operations in the force helper', () => {
  const source = readFileSync(new URL('../../src/seakeeping/wave-reflection.ts', import.meta.url), 'utf8');
  assert.deepEqual(hostMath(source), []);
});

test('HullSolver short-wave reflection loads the wetted bow in the rigid force port', () => {
  const density = 1024;
  const amplitude = 0.125;
  const mass = density * L * B * T;
  const mesh = boxMesh([L, D, B]);
  const held = (
    velocity,
    waveRows,
    { enabled = true, y = D / 2 - T, current = [0, 0, 0], rotation = [0, 0, 0, 1], hullMesh = mesh } = {},
  ) => {
    using physics = new Physics(null, { fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, y, 0],
      linearVelocity: velocity,
      rotation,
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
    });
    const sea = {
      density,
      elevation: () => 0,
      sample: () => ({ current }),
      waveCount: waveRows.length,
      waveComponents(_t, out) {
        waveRows.forEach((wave, i) => out.set(wave, 4 * i));
        return waveRows.length;
      },
    };
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh: hullMesh, shortWaveResistance: enabled }],
        sea,
        addedMass: false,
        radiation: false,
        rollDamping: false,
        diffraction: false,
        drift: false,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    return Array.from(
      new Float64Array(world.memory.buffer, region.byteOffset + body.row * FORCE_WORDS * 8, FORCE_WORDS),
    );
  };
  const compare = (actual, expected) => {
    assert.ok(Math.abs(actual - expected) < 1e-9, JSON.stringify({ actual, expected }));
  };
  const scale = 0.5 * density * GRAVITY * B * amplitude ** 2;
  const speedFactor = 1 + 10 / Math.sqrt(GRAVITY * L);
  const head = [-2, 0, amplitude, 0];
  const oblique = [-1.5, 2, amplitude / 2, 0.7];
  // Independently evaluated modified Bessel values at k_e d, using SciPy.
  const staticReflection = 0.896920592356178;
  const advancingReflection = 0.9995143633665055;
  const obliqueReflection = 0.9995456009710303;
  const stationary = held([0, 0, 0], [head]);
  const advancing = held([1, 0, 0], [head, oblique]);
  compare(stationary[0], -scale * staticReflection);
  compare(advancing[0], -scale * speedFactor * (advancingReflection + (0.6 ** 2 * obliqueReflection) / 4));
  compare(advancing[2], 0);
  compare(held([0, 0, 0], [[2, 0, amplitude, 0]])[0], -stationary[0]);
  compare(held([0, 0, 0], [[-0.125, 0, amplitude, 0]])[0], -scale * 3.818900788618694e-5);
  compare(held([0, 0, 0], [[0, 2, amplitude, 0]])[0], 0);
  compare(held([1, 0, 0], [head, oblique], { enabled: false })[0], 0);
  for (const y of [3, -3]) compare(held([1, 0, 0], [head], { y })[0], 0);
  assert.deepEqual(held([0, 0, 0], [[-2, 0, amplitude, 2.2]]), stationary);
  assert.deepEqual(held([1.25, 0, 0], [head, oblique], { current: [0.25, 0, 0] }), advancing);
  const halfTurn = Math.SQRT1_2;
  const rotated = held([0, 0, 0], [[0, -2, amplitude, 1.1]], { rotation: [0, -halfTurn, 0, halfTurn] });
  assert.ok(Math.abs(rotated[0]) < 1e-5);
  assert.ok(Math.abs(rotated[2] - stationary[0]) < 1e-5, 'the pressure follows the turned waterline');
  const slender = boxMesh([2 * L, D, B]);
  for (let i = 0; i < slender.vertices.length; i += 3) {
    slender.vertices[i + 2] *= 1 - Math.abs(slender.vertices[i] / L);
  }
  // A diamond waterline's forward normals have n_x² = 1/17. Its open forward projection is B.
  const slenderFactor = 1 + (68 - 310 / 17) / Math.sqrt(GRAVITY * 2 * L);
  const slenderLoad = held([1, 0, 0], [head], { hullMesh: slender });
  compare(slenderLoad[0], (-scale * advancingReflection * slenderFactor) / 17);
});

test('HullSolver short-wave reflection agrees with held-out KVLCC2 short head-wave resistance', (proof) => {
  // Park, Lee and Kim (2014), Tables 1–2 and 12. A, lambda, speed, dimensions and water properties are inputs.
  const length = 3.2;
  const beam = 0.58;
  const draft = 0.208;
  const freeboard = 0.3 - draft;
  const gravity = 9.799;
  const density = 997.8;
  const speed = 0.142 * Math.sqrt(gravity * length);
  const amplitude = 0.016;
  const wavenumber = (2 * Math.PI) / (0.5 * length);
  const frequency = Math.sqrt(gravity * wavenumber) / (2 * Math.PI);
  const sea = new SpectralSea({
    gravity,
    waves: {
      frequencies: Float64Array.of(frequency),
      directions: Float64Array.of(Math.PI),
      energy: Float64Array.of((amplitude * amplitude) / (4 * Math.PI * frequency)),
      depth: Infinity,
      density,
    },
  });
  const held = (mesh, shortWaveResistance) => {
    using physics = new Physics(null, { fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      linearVelocity: [speed, 0, 0],
      colliders: {
        shape: 'box',
        halfExtents: [length / 2, (draft + freeboard) / 2, beam / 2],
        mass: density * volumeBelow(mesh, [0, 1, 0], 0),
      },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -gravity, 0] })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, shortWaveResistance }],
        sea,
        gravity: [0, -gravity, 0],
        addedMass: false,
        radiation: false,
        rollDamping: false,
        diffraction: false,
        drift: false,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    const row = new Float64Array(world.memory.buffer, region.byteOffset + body.row * FORCE_WORDS * 8, FORCE_WORDS);
    return row[0];
  };

  // Table 12: independent mean and expanded 95% uncertainty from 16 tank runs at lambda/L = 0.5.
  const measured = 2.932;
  const uncertainty = 0.4643;
  const scale = (density * gravity * amplitude * amplitude * beam * beam) / length;
  const predicted = [2, 1].map((stride) => {
    const mesh = kvlcc2Waterline(length, draft, freeboard, stride);
    return (held(mesh, false) - held(mesh, true)) / scale;
  });
  for (const load of predicted)
    assert.ok(Math.abs(load - measured) <= uncertainty, JSON.stringify({ predicted, measured, uncertainty }));
  assert.ok(Math.abs(predicted[0] - predicted[1]) < 0.01 * predicted[1], JSON.stringify(predicted));
  proof.diagnostic(
    `Normalized resistance ${predicted.map((value) => value.toFixed(4)).join(' and ')} vs ${measured} ± ${uncertainty}`,
  );
});

function radiatingBox(linearVelocity, angularVelocity, memory, y = D / 2 - T, advance = false, current = 0) {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory });
  const physics = new Physics(null, { arena: world.arena, fixedTimestep: 1 / 60, substeps: 1 });
  // Use an exactly representable reciprocal body mass for the submerged area checks.
  const density = advance ? 1024 : SEA_WATER;
  const body = physics.addBody(null, {
    position: [0, y, 0],
    linearVelocity,
    angularVelocity,
    colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: density * L * B * T },
  });
  const hull = new HullSolver('hull', { minimumRadius: 0.35, advance });
  const wake = new WakeSolver('wake', hull.wakeSourceField);
  world
    .add(new RigidSolver(), { physics })
    .add(hull, {
      hulls: [{ row: body.row, mesh: boxMesh([L, D, B]) }],
      sea: { density, elevation: () => 0, sample: () => ({ current: [current, 0, 0] }) },
      radiation: false,
      rollDamping: false,
      drag: false,
      greenWater: false,
      slamming: false,
    })
    .add(wake, { cells: [48, 32], cellSize: 0.25, depth: 3, sponge: 0, density })
    .couple(['hull', 'wake', 'rigid'], 'staggered');
  return { world, hull, wake, body, physics };
}

function readHullWake(world, hull) {
  const { region } = hull.exportPorts(world.tick).find(({ field }) => field === hull.wakeSourceField.name);
  assert.equal(region.layout, WAKE_SOURCE_LAYOUT);
  const samples = new Float64Array(world.memory.buffer, region.byteOffset, region.byteLength / 8);
  const rows = Array.from({ length: samples.length / WAKE_SOURCE_WORDS }, (_, i) => {
    const [x, z, radius, pressure, volume] = samples.subarray(i * WAKE_SOURCE_WORDS, (i + 1) * WAKE_SOURCE_WORDS);
    return { x, z, radius, pressure, volume };
  });
  return rows;
}

test('HullSolver wake source: vertical waterplane flux reaches the dispersive wake exactly', async () => {
  await Physics.load({ threads: true });
  const hashes = [];
  for (const shared of [false, true]) {
    const { world, hull, wake, physics } = radiatingBox([0, -0.25, 0], [0, 0, 0], worldMemory(shared));
    using _rigid = physics;
    world.advance(1);
    const rows = readHullWake(world, hull);
    assert.equal(rows.length, 48);
    const expected = (L * B * 0.25) / 60;
    assert.ok(rows.every(({ volume, pressure, radius }) => volume > 0 && pressure === 0 && radius > 0));
    nearWake(
      rows.reduce((sum, row) => sum + row.volume, 0),
      expected,
    );
    nearWake(
      wake.heights().reduce((sum, h) => sum + h * 0.25 ** 2, 0),
      expected,
    );
    world.advance(30);
    const saved = world.takeSnapshot();
    world.advance(90);
    const hash = world.hash();
    assert.ok(Math.abs(wake.sample(3.5, 0).height) > 1e-4, 'radiated wave travels beyond the footprint');
    world.restoreSnapshot(saved.bytes);
    world.advance(90);
    assert.equal(world.hash(), hash);
    hashes.push(hash);
  }
  assert.equal(hashes[0], hashes[1]);
});

function nearWake(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 4096 * Number.EPSILON, String(actual) + ' compared with ' + expected);
}

test('HullSolver wake source: pitch and roll drive reciprocal dipoles while steady surge emits no vertical flux', () => {
  const n = 24;
  for (const [v, spin, expectedX, expectedZ] of [
    [[1, 0, 0], [0, 0, 0], 0, 0],
    [[0, 0, 0], [0, 0, 0.25], (-B * L ** 3 * (1 - 1 / n ** 2)) / (12 * 4 * 60), 0],
    [[0, 0, 0], [0.25, 0, 0], 0, (L * B ** 3) / (12 * 4 * 60)],
  ]) {
    const { world, hull, wake, physics } = radiatingBox(v, spin);
    using _rigid = physics;
    world.advance(1);
    const rows = readHullWake(world, hull);
    nearWake(
      rows.reduce((sum, row) => sum + row.volume, 0),
      0,
    );
    nearWake(
      rows.reduce((sum, row) => sum + row.x * row.volume, 0),
      expectedX,
    );
    nearWake(
      rows.reduce((sum, row) => sum + row.z * row.volume, 0),
      expectedZ,
    );
    const heights = wake.heights();
    nearWake(
      heights.reduce((sum, h) => sum + h * 0.25 ** 2, 0),
      0,
    );
    if (expectedX || expectedZ) {
      assert.ok(heights.some((h) => h > 0));
      assert.ok(heights.some((h) => h < 0));
    } else {
      assert.ok(heights.every((h) => h === 0));
    }
  }
});

test('HullSolver wake source ignores hulls wholly above or below the water surface', () => {
  for (const y of [-3, 3]) {
    const { world, hull, wake, physics } = radiatingBox([1, -0.25, 0], [0, 0, 0], undefined, y, true);
    using _rigid = physics;
    world.advance(1);
    assert.ok(readHullWake(world, hull).every(({ volume }) => volume === 0));
    assert.ok(wake.heights().every((h) => h === 0));
  }
});

test('HullSolver wake source: translation lifts the leading waterline and conserves displaced volume', async () => {
  await Physics.load({ threads: true });
  const hashes = [];
  for (const shared of [false, true]) {
    const { world, hull, wake, physics } = radiatingBox(
      [1, 0, 0],
      [0, 0, 0],
      worldMemory(shared),
      undefined,
      true,
      0.25,
    );
    using _rigid = physics;
    world.advance(1);
    const rows = readHullWake(world, hull);
    assert.equal(rows.length, 3 * 24 + 1);
    const dV = (B * T * 0.75) / 60;
    const leading = rows.at(-1);
    const trailing = rows[48];
    nearWake(leading.volume, dV);
    nearWake(trailing.volume, -dV);
    nearWake(leading.x, L / 2);
    nearWake(trailing.x, -L / 2);
    assert.ok(rows.every(({ z, pressure }) => pressure === 0 && Number.isFinite(z)));
    assert.ok(
      rows.slice(0, 48).every(({ volume }) => volume === 0),
      'a level hull emits no vertical flux',
    );
    assert.ok(
      rows.slice(49, -1).every(({ volume }) => Math.abs(volume) < 1e-14),
      'the prism is uniform inside',
    );
    nearWake(
      rows.reduce((volume, row) => volume + row.x * row.volume, 0),
      L * dV,
    );
    nearWake(
      wake.heights().reduce((volume, h) => volume + h * 0.25 ** 2, 0),
      0,
    );
    assert.ok(wake.sample(L / 2, 0).height > 0 && wake.sample(-L / 2, 0).height < 0);
    world.advance(12);
    const snapshot = world.takeSnapshot();
    world.advance(25);
    const hash = world.hash();
    assert.ok(Math.abs(wake.sample(3.5, 0).height) > 1e-4, 'outgoing wave reaches a gauge beyond the bow');
    world.restoreSnapshot(snapshot.bytes);
    world.advance(25);
    assert.equal(world.hash(), hash);
    hashes.push(hash);
  }
  assert.equal(hashes[0], hashes[1]);

  for (const [speed, current] of [
    [-1, 0],
    [0.25, 0.25],
  ]) {
    const { world, hull, wake, physics } = radiatingBox([speed, 0, 0], [0, 0, 0], undefined, undefined, true, current);
    using _rigid = physics;
    world.advance(1);
    const rows = readHullWake(world, hull);
    const dV = (B * T * (speed - current)) / 60;
    nearWake(rows.at(-1).volume, dV);
    nearWake(rows[48].volume, -dV);
    if (dV === 0) assert.ok(wake.heights().every((h) => h === 0));
    else assert.ok(wake.sample(-L / 2, 0).height > 0 && wake.sample(L / 2, 0).height < 0);
  }
});

test('HullSolver wake pressure returns its own wave-making resistance to the moving hull', async (proof) => {
  await Physics.load({ threads: true });
  const density = 1024;
  const mass = density * L * B * T;
  const cellSize = 0.25;
  const frames = 60;
  const mesh = boxMesh([L, D, B], undefined, 16);
  const forceTolerance = 4096 * Number.EPSILON * density * GRAVITY * B * D * D;
  const impulseTolerance = mass * frames * 2 ** -24;
  const run = (feedback, shared) => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory: worldMemory(shared) });
    using physics = new Physics(null, { arena: world.arena, fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      position: [0, D / 2 - T, 0],
      linearVelocity: [1, 0, 0],
      enabledTranslations: [true, false, false],
      enabledRotations: [false, false, false],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
    });
    const hull = new HullSolver('hull', { minimumRadius: 0.35, advance: true });
    const wake = new WakeSolver('wake', hull.wakeSourceField);
    const sea = new SpectralSea({
      waves: {
        frequencies: Float64Array.of(0.5),
        directions: Float64Array.of(0),
        energy: Float64Array.of(0),
        depth: 3,
        density,
      },
      patches: feedback ? [wake] : [],
    });
    world
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh }],
        sea,
        radiation: false,
        addedMass: false,
        rollDamping: false,
        drag: false,
        diffraction: false,
        drift: false,
        greenWater: false,
        slamming: false,
      })
      .add(wake, { cells: [64, 48], cellSize, depth: 3, sponge: 4, density })
      .couple(['hull', 'wake', 'rigid'], 'staggered');
    world.advance(1);
    const breaks = [-B / 2];
    for (let z = wake.grid.origin[1] + 0.5 * cellSize; z < B / 2; z += cellSize) {
      if (z > -B / 2) breaks.push(z);
    }
    breaks.push(B / 2);
    const pressureIntegral = (x) => {
      let integral = 0;
      let left = T + wake.sample(x, breaks[0]).height;
      for (let i = 1; i < breaks.length; i++) {
        const right = T + wake.sample(x, breaks[i]).height;
        assert.ok(Math.min(left, right) > 0 && Math.max(left, right) < D);
        // At a fixed x the sampled depth is affine between these cell centres.
        integral += ((breaks[i] - breaks[i - 1]) * (left * left + left * right + right * right)) / 3;
        left = right;
      }
      return 0.5 * density * GRAVITY * integral;
    };
    let impulse = 0;
    let pressureWork = 0;
    let maxResidual = 0;
    let snapshot;
    for (let frame = 2; frame <= frames; frame++) {
      const [x] = body.position;
      const before = body.linearVelocity[0];
      const predicted = feedback ? pressureIntegral(x - L / 2) - pressureIntegral(x + L / 2) : 0;
      world.advance(frame);
      const { region } = hull.exportPorts(world.tick)[0];
      const force = new Float64Array(
        world.memory.buffer,
        region.byteOffset + body.row * FORCE_WORDS * 8,
        FORCE_WORDS,
      )[0];
      maxResidual = Math.max(maxResidual, Math.abs(force - predicted));
      impulse += force / 60;
      pressureWork += (force * (before + body.linearVelocity[0])) / 120;
      if (frame === 15) snapshot = world.takeSnapshot();
    }
    const speed = body.linearVelocity[0];
    const gauge = wake.sample(3.5, 0).height;
    assert.ok(maxResidual <= forceTolerance, JSON.stringify({ maxResidual, forceTolerance }));
    assert.ok(Math.abs(mass * (speed - 1) - impulse) <= impulseTolerance);
    assert.ok(Math.abs(0.5 * mass * (speed * speed - 1) - pressureWork) <= impulseTolerance);
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    world.advance(frames);
    assert.equal(world.hash(), hash);
    return { hash, speed, gauge, maxResidual, impulse, pressureWork };
  };
  const control = run(false, false);
  const returning = run(true, false);
  assert.deepEqual(run(true, true), returning);
  assert.equal(control.speed, 1);
  assert.ok(control.gauge > 0 && returning.gauge > 0, 'both setups generate a travelling wake');
  assert.ok(
    returning.speed < control.speed && returning.pressureWork < 0,
    'only the coupled wake takes energy from surge',
  );
  proof.diagnostic(JSON.stringify(returning));
});

test('HullSolver wake reaction takes from the hull what its rows give the wake (KB-LOADS-WAKEWORK)', async (proof) => {
  await Physics.load({ threads: true });
  const { RealFft2 } = await import('@margoengine/math/fft');
  const density = 1024;
  const mass = density * L * B * T;
  const cells = [64, 48];
  const cellSize = 0.25;
  const depth = 3;
  const frames = 60;
  const dt = 1 / 60;
  const fft = new RealFft2(...cells);
  const mesh = boxMesh([L, D, B], undefined, 16);
  const run = ({ submerged = false, heave = false, spin = false, gravity } = {}) => {
    const world = new PhysicsWorld({
      rate: { num: 60, den: 1 },
      memory: worldMemory(false),
      ...(gravity ? { gravity: [0, -gravity, 0] } : {}),
    });
    using physics = new Physics(null, { arena: world.arena, fixedTimestep: dt, substeps: 1 });
    const body = physics.addBody(null, {
      // Let go 5 cm high when heave is free, so the hull also pumps the surface vertically.
      position: [0, D / 2 - T + (heave ? 0.05 : 0), 0],
      linearVelocity: [1.25, 0, 0],
      // Rolling and pitching, so the waterplane also pumps the surface through its first moments.
      angularVelocity: spin ? [0.3, 0, 0.1] : [0, 0, 0],
      enabledTranslations: [true, heave, false],
      enabledRotations: [spin, false, spin],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
    });
    const reaction = { cells, cellSize, depth };
    const hull = new HullSolver(
      'hull',
      submerged
        ? { minimumRadius: 0.35, submergedAdvance: [0, 0.25, 0.5], reaction }
        : { minimumRadius: 0.35, advance: true, reaction },
    );
    const wake = new WakeSolver('wake', hull.wakeSourceField, hull.submergedWakeSource);
    const sea = new SpectralSea({
      waves: {
        frequencies: Float64Array.of(0.5),
        directions: Float64Array.of(0),
        energy: Float64Array.of(0),
        depth,
        density,
      },
    });
    world
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh }],
        sea,
        radiation: false,
        addedMass: false,
        rollDamping: false,
        drag: false,
        diffraction: false,
        drift: false,
        greenWater: false,
        slamming: false,
      })
      // A periodic wake with no sponge keeps every joule it is given.
      .add(wake, { cells, cellSize, depth, sponge: 0, density })
      .couple(['hull', 'wake', 'rigid'], 'staggered');
    const waveEnergy = () => {
      const [, potentialRegion] = wake.stateRegions();
      const phi = fft.forward(
        new Float64Array(world.memory.buffer, potentialRegion.byteOffset, potentialRegion.byteLength / 8),
      );
      const half = cells[0] / 2 + 1;
      // The wake weighs its water with the world's gravity.
      let sum = wake.heights().reduce((total, h) => total + Math.hypot(...world.gravity) * h * h, 0);
      let kinetic = 0;
      for (let z = 0; z < cells[1]; z++) {
        const kz = (2 * Math.PI * (z < cells[1] / 2 ? z : z - cells[1])) / (cells[1] * cellSize);
        for (let x = 0; x < half; x++) {
          const k = Math.hypot((2 * Math.PI * x) / (cells[0] * cellSize), kz);
          const at = 2 * (z * half + x);
          kinetic +=
            (x === 0 || x === cells[0] / 2 ? 1 : 2) * k * Math.tanh(k * depth) * (phi[at] ** 2 + phi[at + 1] ** 2);
        }
      }
      sum += kinetic / (cells[0] * cells[1]);
      return 0.5 * density * cellSize ** 2 * sum;
    };
    const published = () => {
      const { region } = world.fields.port(BODIES_FIELD.name);
      const at = region.byteOffset + 4 * (body.row * BODY_WORDS + 10);
      return new Float32Array(world.memory.buffer, at, 6).slice();
    };
    world.advance(1);
    const startWave = waveEnergy();
    const startBody = 0.5 * mass * body.linearVelocity[0] ** 2;
    let given = 0;
    let scale = 0;
    let defect = 0;
    let ratio = 0;
    let turning = 0;
    let snapshot;
    for (let frame = 2; frame <= frames; frame++) {
      // The velocities the hull makes this step's rows from.
      const v = published();
      world.advance(frame);
      const [fx, fy, fz, tx, ty, tz] = hull.wakeReaction(body.row);
      // Sway is locked and yaw moves no waterplane volume; a hull that cannot turn takes no torque worth counting.
      assert.ok(Math.abs(fz * v[2]) === 0 && ty === 0);
      if (spin) turning = Math.max(turning, Math.abs(tx), Math.abs(tz));
      const terms = [fx * v[0], fy * v[1], tx * v[3], tz * v[5]];
      for (const term of terms) {
        given -= term * dt;
        scale += Math.abs(term) * dt;
      }
      // One symplectic Euler step: m (v'² - v²) / 2 = F v dt + F² dt² / (2 m).
      defect += (fx * fx * dt * dt) / (2 * mass);
      ratio = Math.max(ratio, (Math.abs(fx) * dt) / (2 * mass * Math.abs(v[0])));
      if (frame === 15) snapshot = world.takeSnapshot();
    }
    const gained = waveEnergy() - startWave;
    const lost = startBody - 0.5 * mass * body.linearVelocity[0] ** 2;
    const hash = world.hash();
    world.restoreSnapshot(snapshot.bytes);
    world.advance(frames);
    assert.equal(world.hash(), hash);
    return { gained, given, scale, lost, defect, ratio, turning };
  };
  for (const options of [
    {},
    { submerged: true },
    { heave: true },
    { submerged: true, heave: true },
    { spin: true },
    { submerged: true, heave: true, spin: true },
    // The wake weighs its water with the world's gravity, not the hull's 9.81 (Mars here), and so must the reaction.
    { gravity: 3.72 },
  ]) {
    const { gained, given, scale, lost, defect, ratio, turning } = run(options);
    assert.ok(gained > 1000, 'the hull makes a wake worth measuring');
    assert.equal(turning > 0, options.spin === true, 'roll and pitch, and only they, draw a torque');
    // The reverse of the source: what the reaction takes at the velocities the rows used is what the wake gains.
    // Bound: one rounding per cell of the grid sums, on the summed size of the terms.
    const rounding = cells[0] * cells[1] * Number.EPSILON * scale;
    assert.ok(Math.abs(gained - given) <= rounding, JSON.stringify({ gained, given, rounding }));
    if (!options.heave && !options.spin) {
      // Surge alone has no other force. The rigid step's kinetic energy differs from F v dt by F² dt² / (2 m) a
      // step, which is at most |F| dt / (2 m |v|) of the work. The rigid columns are f32: half an ulp of v a step.
      const single = mass * 1.25 ** 2 * frames * 2 ** -24;
      assert.ok(Math.abs(lost - (given - defect)) <= single, JSON.stringify({ lost, given, defect, single }));
      assert.ok(defect <= given * ratio && ratio < 0.01, JSON.stringify({ defect, ratio }));
    }
    proof.diagnostic(JSON.stringify({ ...options, gained, given, lost, defect }));
  }
  assert.throws(
    () =>
      new HullSolver('hull', {
        pointAdvance: finiteQuayPointSource('hull.advancingPoints'),
        reaction: { cells, cellSize, depth },
      }),
    { code: 'state', message: /not pointAdvance.*errors#ship-seakeeping/ },
  );
  assert.throws(() => new HullSolver('hull', { advance: true, reaction: { cells: [63, 48], cellSize } }), {
    code: 'state',
    message: /You must pass the receiving WakeSolver's cells, cellSize, centre and depth.*errors#ship-seakeeping/,
  });
});

/** A box hull of `size` alone in still water of `density`, its body of `massProperties`, let go at `position` and `rotation`. */
function released(size, massProperties, position, rotation, options = {}, density = SEA_WATER) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, -GRAVITY, 0] }),
    box = physics.addBody(null, {
      position,
      rotation,
      colliders: { shape: 'box', halfExtents: size.map((s) => s / 2), massProperties },
    }),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(new HullSolver(), {
        hulls: [{ row: box.row, mesh: boxMesh(size) }],
        sea: { density, elevation: () => 0 },
        ...options,
      })
      .couple(['hull', 'rigid'], 'staggered');
  return { world, box };
}

/** The peaks of |x| in `signal`, one a half cycle (where the sign turns), from the value let go at. */
function swings(signal, start) {
  const peaks = [];
  let best = Math.abs(start),
    sign = Math.sign(start);
  for (const x of signal) {
    if (Math.sign(x) === -sign && x !== 0) {
      peaks.push(best);
      best = 0;
      sign = -sign;
    }
    if (Math.sign(x) === sign) best = Math.max(best, Math.abs(x));
  }
  return peaks;
}

test('HullSolver: held up by its buoyancy alone, a hull heaves and rolls on at the amplitude it was let go at', () => {
  // With neither added mass, radiation nor roll damping, nothing takes energy away: the load must be taken where a load held
  // through the rigid step neither feeds the motion nor drains it. The rigid step moves a body by (v + F dt (s + 1) /
  // (2 s m)) dt over its s substeps, so that is (s - 1) / (2 s) of the step, not its middle; taken at the middle, this box
  // lost 31 percent of its heave in 8 cycles at 60 steps a second (a numerical damping of pi w dt / (2 s) a cycle). Its centre
  // of mass is off its origin, which the pose taken on must turn about (rolling, the origin moves by w x r too).
  const [l, d, b, t] = [1, 0.1, 0.3, 0.05],
    m = 1000 * l * b * t,
    mass = {
      mass: m,
      centerOfMass: [0, 0.0125, 0],
      principalInertia: [0.236, (m * (l * l + b * b)) / 12, (m * (l * l + d * d)) / 12],
    },
    // Nothing that damps: no radiation, roll damping or form drag.
    off = { addedMass: false, radiation: false, rollDamping: false, drag: false },
    heave = released([l, d, b], mass, [0, d / 2 - t + 0.01, 0], [0, 0, 0, 1], off, 1000),
    angle = (10 * Math.PI) / 180,
    roll = released([l, d, b], mass, [0, d / 2 - t, 0], [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)], off, 1000),
    rest = d / 2 - t,
    [ys, rs] = [[], []];
  for (let f = 1; f <= 6 * 60; f++) {
    heave.world.advance(f);
    roll.world.advance(f);
    ys.push(heave.box.position[1] - rest);
    rs.push(2 * Math.asin(roll.box.rotation[0]));
  }
  const up = swings(ys, 0.01).slice(0, 17),
    over = swings(rs, angle).slice(0, 13);
  assert.ok(up.length === 17 && over.length === 13, `whole swings: ${up.length}, ${over.length}`);
  for (const [peaks, from, what] of [
    [up, 0.01, 'heave'],
    [over, angle, 'roll'],
  ])
    for (const p of peaks) assert.ok(Math.abs(p - from) <= 0.01 * from, `${what} swings at ${p} against ${from}`);
});

test("HullSolver: a box let go heeled rolls down as Jung, Chang and Jo's measured box did", () => {
  // Jung, Chang and Jo (2006), https://doi.org/10.1061/(ASCE)0733-9399(2006)132:2(190), and Jung, Suh and Chun (2007,
  // sections 2–3), https://scispace.com/pdf/experimental-study-on-the-eddy-making-damping-effect-at-the-2e3kf1qo6d.pdf.
  // The nominal 0.90 m span box is 0.30 m wide and 0.10 m high. The hinge through its centre of gravity is 0.05 m above
  // the keel at still water level, with roll as the sole free axis. The dry inertia of 0.236 kg m² is for the whole box.
  // Displaced mass defines strip draft. The strips assume deep water. At the reported roll frequency k times the tank
  // depth is 4.2, with k the gravity-wave number.
  const [l, d, b, t] = [0.9, 0.1, 0.3, 0.05],
    density = 1000,
    gm = (b * b) / (12 * t) - t / 2,
    mass = density * l * b * t,
    angle = (15 * Math.PI) / 180,
    decay = (hinged, options) => {
      using physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, -GRAVITY, 0] });
      const box = physics.addBody(null, {
          position: [0, d / 2 - t, 0],
          rotation: [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)],
          enabledTranslations: [!hinged, !hinged, !hinged],
          enabledRotations: [true, !hinged, !hinged],
          colliders: {
            shape: 'box',
            halfExtents: [l / 2, d / 2, b / 2],
            massProperties: {
              mass,
              centerOfMass: [0, 0, 0],
              principalInertia: [0.236, (mass * (l * l + b * b)) / 12, (mass * (l * l + d * d)) / 12],
            },
          },
        }),
        world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
          .add(new RigidSolver(), { physics })
          .add(new HullSolver(), {
            hulls: [{ row: box.row, mesh: boxMesh([l, d, b]) }],
            sea: { density, elevation: () => 0 },
            viscosity: 1e-6,
            ...options,
          })
          .couple(['hull', 'rigid'], 'staggered'),
        roll = [],
        times = [];
      let last = 0;
      for (let f = 1; f <= 8 * 60; f++) {
        world.advance(f);
        if (hinged) assert.equal(Math.hypot(...box.position, box.rotation[1], box.rotation[2]), 0);
        const now = 2 * Math.asin(box.rotation[0]);
        if (last > 0 && now <= 0) times.push(f - now / (now - last));
        last = now;
        roll.push(now);
      }
      // The trendline through the origin of each swing's loss against its mean, down to 0.5 degrees.
      const peaks = swings(roll, angle).map((p) => (p * 180) / Math.PI);
      let xy = 0,
        xx = 0;
      for (let i = 0; i + 1 < peaks.length && peaks[i + 1] > 0.5; i++) {
        const mean = (peaks[i] + peaks[i + 1]) / 2;
        xy += mean * (peaks[i] - peaks[i + 1]);
        xx += mean * mean;
      }
      return { K: xy / xx, period: (times.at(-1) - times[0]) / (times.length - 1) / 60 };
    },
    // Convert the measured equivalent linear damping (0.519 N m s for the whole box) to the half-cycle extinction slope
    // using the measured period, b = K T ΔGM / π². GM comes from the actual hinge and sectional geometry.
    measured = (0.519 * Math.PI * Math.PI) / (0.93 * mass * GRAVITY * gm),
    full = decay(true, {}),
    potentialOnly = { rollDamping: false, drag: false },
    hingedPotential = decay(true, potentialOnly),
    // Open the constraints on the same hull to isolate the radiation effect of letting it sway.
    freePotential = decay(false, potentialOnly);
  assert.ok(Math.abs(full.K - measured) <= 0.12 * measured, `K ${full.K} against the measured ${measured}`);
  assert.ok(Math.abs(full.period - 0.93) <= 0.05 * 0.93, `period ${full.period} s against the measured 0.93 s`);
  assert.ok(freePotential.K < measured / 3, `free radiation-only box: K ${freePotential.K}`);
  assert.ok(hingedPotential.K > freePotential.K, `hinged radiation-only box: K ${hingedPotential.K}`);
  assert.ok(hingedPotential.K < full.K / 2, `viscous damping should dominate the hinged box: K ${hingedPotential.K}`);
});

test("HullSolver: on a SpectralSea's long swell, a box rides up and down as its frequency-domain response says", () => {
  // The framework's sea (SpectralSea, @margoengine/physics/sea) as the hull's: one wave of 0.3 m at about 0.049 Hz (a
  // 20.6 s swell, 650 m long), from a spectrum with all its energy in one bin. In waves this long the box's heave is
  // X = (C - w^2 A(w) + i w B(w)) e^(-k T) E / (C - (m + A(w)) w^2 + i w B(w)), E the surface's own motion over the box
  // (fitted from the sea), C the waterplane's stiffness, e^(-k T) the waves' pressure at the keel (Froude-Krylov, Smith's
  // correction) and A, B the box's heave added mass and damping (Ursell-Tasai), which the relative motion principle also
  // gives the diffraction (a two-dimensional section's added mass grows as the frequency falls, so even this swell's
  // diffraction is 4 percent of its load); a box 4 m long in a 650 m wave takes the wave as one (sinc(k L / 2) =
  // 1 - 6e-5); the surface is taken over the box as it moves. Measured 0.04 percent: a bound of 1 percent.
  const nf = 34,
    nd = 24,
    frequencies = Float64Array.from({ length: nf }, (_, i) => 0.04 * (1 / 0.04) ** (i / (nf - 1))),
    directions = Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy = new Float64Array(nf * nd),
    [i, a] = [2, 0.3],
    df = (frequencies[i + 1] - frequencies[i - 1]) / 2;
  energy[i * nd] = (a * a) / (2 * df * ((2 * Math.PI) / nd));
  const sea = new SpectralSea({
      waves: { frequencies, directions, energy, depth: Infinity, density: SEA_WATER },
      seed: 7,
      gravity: GRAVITY,
    }),
    w = 2 * Math.PI * frequencies[i],
    k = (w * w) / GRAVITY,
    { world, box } = single({ sea }),
    rest = D / 2 - T,
    heave = [],
    surface = [];
  // Nothing holds a floating box along the wave: let go at rest in moving water, it would drift with the difference and
  // see the swell further along. It starts with the water's motion at its place, as a body long afloat has.
  box.setLinearVelocity(sea.sample(0, 0, 0).velocity);
  for (let f = 1; f <= 100 * 60; f++) {
    world.advance(f);
    heave.push(box.position[1] - rest);
    surface.push(sea.elevation(box.position[0], box.position[2], f / 60));
  }
  const [X, E] = amplitudes([heave, surface], w, 40 * 60),
    s = heaveSection(lewisForm(B, T, B * T), w, SEA_WATER, GRAVITY),
    m = SEA_WATER * L * B * T,
    C = SEA_WATER * GRAVITY * L * B,
    h = solve2(
      [C - (m + s.addedMass * L) * w * w, w * s.damping * L],
      [0, 0],
      [0, 0],
      [1, 0],
      // Froude-Krylov and the diffraction of the relative motion principle, eq. 8.47 (along = L sinc(k L / 2)).
      [
        (C - w * w * s.addedMass * L) * Math.exp(-k * T) * ((2 / (k * L)) * Math.sin((k * L) / 2)),
        w * s.damping * L * Math.exp(-k * T) * ((2 / (k * L)) * Math.sin((k * L) / 2)),
      ],
      [0, 0],
    )[0],
    want = [h[0] * E[0] - h[1] * E[1], h[0] * E[1] + h[1] * E[0]];
  assert.ok(Math.abs(Math.hypot(...E) - a) <= 0.01 * a, `the sea's swell: ${Math.hypot(...E)} m`);
  assert.ok(Math.hypot(X[0] - want[0], X[1] - want[1]) <= 0.01 * Math.hypot(...want), `heave ${X} against ${want}`);
  // A sea made in another origin cell is refused, naming the fix.
  const far = single({ sea: Object.assign(Object.create(sea), { cell: [1, 0, 0] }) });
  assert.throws(
    () => far.world.advance(1),
    (error) => error.code === 'state' && /make the sea in the hull's cell/.test(error.message),
  );
});

/** A SpectralSea of one wave of amplitude `a` and angular frequency near `w` along x (the spectrum's bin nearest), deep. */
function oneWave(a, w, seed = 3, direction = 0, patches) {
  const nf = 34,
    nd = 24,
    lo = Math.log(0.04),
    // A grid whose bin `i` sits exactly at w / 2 pi, the rest log-spaced around it.
    f = w / (2 * Math.PI),
    i = 17,
    step = (Math.log(f) - lo) / i,
    frequencies = Float64Array.from({ length: nf }, (_, n) => Math.exp(lo + n * step)),
    directions = Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy = new Float64Array(nf * nd),
    df = (frequencies[i + 1] - frequencies[i - 1]) / 2;
  energy[i * nd + direction] = (a * a) / (2 * df * ((2 * Math.PI) / nd));
  return new SpectralSea({
    waves: { frequencies, directions, energy, depth: Infinity, density: SEA_WATER },
    seed,
    patches,
    gravity: GRAVITY,
  });
}

test('HullSolver forward encounter correction follows incident strip loads in head and following waves', () => {
  const [length, depth, beam, draft] = [4, 0.5, 0.7, 0.25];
  const mass = SEA_WATER * length * beam * draft;
  const mesh = boxMesh([length, depth, beam]);
  const form = lewisForm(beam, draft, beam * draft);
  const omega = 3;
  const phaseSpeed = GRAVITY / omega;
  const speed = 1;
  const dt = 1 / 60;
  const inertia = (mass * (length ** 2 + depth ** 2)) / 12;
  const infinite = heaveAddedMassInfinite(beam, form, SEA_WATER);
  const run = (sea, speed, hullMesh = mesh, wake) => {
    using physics = new Physics(null, { fixedTimestep: dt, substeps: 1 });
    const body = physics.addBody(null, {
      linearVelocity: [speed, 0, 0],
      enabledTranslations: [true, false, false],
      lockRotations: true,
      colliders: { shape: 'box', halfExtents: [length / 2, depth / 2, beam / 2], mass },
    });
    const hull = new HullSolver();
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
    if (wake)
      world.add(wake, {
        cells: [32, 32],
        cellSize: 0.25,
        depth: 3,
        sponge: 0,
        waterBelow: true,
        initial: (x) => [0, 0.02 * Math.sin((Math.PI * x) / 2)],
      });
    world
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh: hullMesh, course: { speed } }],
        sea,
        drift: false,
        greenWater: false,
        slamming: false,
        drag: false,
      })
      .couple(wake ? ['wake', 'hull', 'rigid'] : ['hull', 'rigid'], 'staggered');
    world.advance(1);
    const { region } = hull.exportPorts(1)[0];
    const forces = new Float64Array(world.memory.buffer, region.byteOffset, region.byteLength / 8);
    return [forces[body.row * FORCE_WORDS + 1], forces[body.row * FORCE_WORDS + 5]];
  };
  const waterOnly = (sea) => ({
    elevation: sea.elevation.bind(sea),
    pressure: sea.pressure.bind(sea),
    water: sea.water,
    density: sea.density,
    cell: sea.cell,
  });
  const difference = (sea, speed, hullMesh) => {
    const a = run(sea, speed, hullMesh);
    const b = run(waterOnly(sea), speed, hullMesh);
    return [a[0] - b[0], a[1] - b[1]];
  };
  for (const heading of [0, 12]) {
    const sea = oneWave(0.05, omega, 3, heading);
    const rows = new Float32Array(4);
    assert.equal(sea.waveComponents(dt / 2, rows), 1);
    const [kx, kz, amplitude, phase] = rows;
    const k = Math.hypot(kx, kz);
    const ground = Math.sqrt(GRAVITY * k);
    const encounter = ground - kx * speed;
    const section = heaveSection(form, Math.abs(encounter), SEA_WATER, GRAVITY);
    const damping = section.damping * (ground / encounter - 1);
    const massTerm = (section.addedMass - infinite) * (ground - encounter);
    const orbital = amplitude * ground * Math.exp(-k * draft);
    const span = (2 * Math.sin((kx * length) / 2)) / kx;
    const first = (2 * Math.sin((kx * length) / 2) - kx * length * Math.cos((kx * length) / 2)) / (kx * kx);
    const force = orbital * span * (damping * Math.sin(phase) - massTerm * Math.cos(phase));
    const moment = orbital * first * (damping * Math.cos(phase) + massTerm * Math.sin(phase));
    const expected = [
      (force * mass) / (mass + infinite * length),
      (moment * inertia) / (inertia + (infinite * length ** 3) / 12),
    ];
    const actual = difference(sea, speed);
    for (let axis = 0; axis < 2; axis++)
      assert.ok(
        Math.abs(actual[axis] - expected[axis]) <= 0.025 * Math.abs(expected[axis]),
        JSON.stringify({ heading, encounter, actual, expected }),
      );
  }
  // Independently integrate the term containing M'(x) by parts. For beam waves the endpoint
  // contribution reduces to M(bow) - M(stern). Advancing into or along waves also scales it by ω/ωe.
  const taper = 0.28;
  const shape = {
    ...mesh,
    vertices: Float64Array.from(mesh.vertices, (value, i) =>
      i % 3 === 2 ? value * (1 + (taper * 2 * mesh.vertices[i - 2]) / length) : value,
    ),
  };
  for (const heading of [6, 12, 0]) {
    const sea = oneWave(0.05, omega, 3, heading);
    const rows = new Float32Array(4);
    sea.waveComponents(dt / 2, rows);
    const [kx, kz, amplitude, phase] = rows;
    const k = Math.hypot(kx, kz);
    const frequency = Math.sqrt(GRAVITY * k);
    const encounter = frequency - kx * speed;
    const orbital = amplitude * frequency * Math.exp(-k * draft);
    const encounterRatio = frequency / encounter;
    const sectionOf = (x) => {
      const b = beam * (1 + (2 * taper * x) / length);
      const form = lewisForm(b, draft, b * draft);
      const { addedMass, damping } = heaveSection(form, encounter, SEA_WATER, GRAVITY);
      return { addedMass, damping, infinite: heaveAddedMassInfinite(b, form, SEA_WATER) };
    };
    const left = -(length / 2);
    const right = length / 2;
    const first = sectionOf(left).addedMass * Math.sin(phase + kx * left);
    const last = sectionOf(right).addedMass * Math.sin(phase + kx * right);
    const slices = 100;
    const ds = length / slices;
    let gradientForce = last - first;
    let gradientMoment = right * last - left * first;
    let force = 0;
    let moment = 0;
    let a00 = 0;
    let a01 = 0;
    let a11 = 0;
    for (let i = 0; i < slices; i++) {
      const x = left + (i + 0.5) * ds;
      const a = sectionOf(x);
      const angle = phase + kx * x;
      const sn = Math.sin(angle);
      const cs = Math.cos(angle);
      const excitation =
        a.damping * (encounterRatio - 1) * sn - (a.addedMass - a.infinite) * (frequency - encounter) * cs;
      gradientForce -= ds * a.addedMass * kx * cs;
      gradientMoment -= ds * a.addedMass * (sn + x * kx * cs);
      force += ds * excitation;
      moment += ds * x * excitation;
      a00 += ds * a.infinite;
      a01 += ds * a.infinite * x;
      a11 += ds * a.infinite * x * x;
    }
    force = orbital * (force - speed * encounterRatio * gradientForce);
    moment = orbital * (moment - speed * encounterRatio * gradientMoment);
    const determinant = (mass + a00) * (inertia + a11) - a01 * a01;
    const expected = [
      (mass * ((inertia + a11) * force - a01 * moment)) / determinant,
      (inertia * ((mass + a00) * moment - a01 * force)) / determinant,
    ];
    const actual = difference(sea, speed, shape);
    for (let axis = 0; axis < 2; axis++)
      assert.ok(
        Math.abs(actual[axis] - expected[axis]) <= 0.035 * Math.abs(expected[axis]),
        JSON.stringify({ label: 'tapered hull wave excitation', heading, actual, expected }),
      );
  }

  const matched = oneWave(0.05, 5, 3, 0);
  const c = (phaseSpeed * omega) / 5;
  const near = [c - 1e-4, c, c + 1e-4].map((u) => difference(matched, u));
  assert.ok(near.flat().every(Number.isFinite));
  assert.ok(
    near[0].every((load, axis) => Math.abs(load - near[2][axis]) < 0.005 * Math.abs(near[1][axis])),
    JSON.stringify(near),
  );

  // The tapered hull has the extra odd gradient term around stationary encounter. Its slope
  // can be larger than the prism’s. The two one-sided differences must still meet continuously.
  const taperNear = [c - 1e-4, c, c + 1e-4].map((u) => difference(matched, u, shape));
  assert.ok(taperNear.flat().every(Number.isFinite));
  for (let axis = 0; axis < 2; axis++) {
    const before = taperNear[1][axis] - taperNear[0][axis];
    const after = taperNear[2][axis] - taperNear[1][axis];
    assert.ok(
      Math.abs(before - after) <= 0.005 * Math.max(Math.abs(before), Math.abs(after)),
      JSON.stringify({ axis, taperNear }),
    );
  }

  // The incident spectral correction is additive to the original live subsurface WakeSolver flow.
  const patch = (spectral) => {
    const wake = new WakeSolver();
    const sea = oneWave(0.05, omega, 3, 0, [wake]);
    return run(spectral ? sea : waterOnly(sea), speed, mesh, wake);
  };
  const base = oneWave(0.05, omega, 3, 0);
  const unpatched = run(waterOnly(base), speed);
  const observed = patch(false);
  assert.ok(
    Math.hypot(observed[0] - unpatched[0], observed[1] - unpatched[1]) > 0.01,
    JSON.stringify({ label: 'live subsurface wake motion', observed, unpatched }),
  );
  const patched = patch(true);
  const unpatchedCorrection = difference(base, speed);
  for (let axis = 0; axis < 2; axis++)
    assert.ok(Math.abs(patched[axis] - observed[axis] - unpatchedCorrection[axis]) < 1e-9);
});

test('HullSolver forward-course deck contact agrees with a rotating-plane Coulomb calculation', async () => {
  await Physics.load({ threads: true });
  const dt = 1 / 60;
  const halfWidth = 0.08;
  const contactHeight = D / 2 + halfWidth;
  const hashes = [];
  for (const [amplitude, shared] of [
    [0, false],
    [0.15, false],
    [0.15, true],
  ]) {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory: worldMemory(shared) });
    using physics = new Physics(null, { arena: world.arena, fixedTimestep: dt, substeps: 8 });
    const deck = physics.addBody(null, {
      position: [0, D / 2 - T, 0],
      linearVelocity: [1, 0, 0],
      enabledRotations: [true, false, false],
      enabledTranslations: [true, true, false],
      colliders: {
        shape: 'box',
        halfExtents: [L / 2, D / 2, B / 2],
        mass: SEA_WATER * L * B * T,
        friction: 0.95,
        frictionCombine: 'min',
      },
    });
    const props = [0.03, 0.95].map((friction, i) =>
      physics.addBody(null, {
        position: [i - 0.5, D - T + halfWidth, 0],
        linearVelocity: [1, 0, 0],
        colliders: {
          shape: 'box',
          halfExtents: [halfWidth, halfWidth, halfWidth],
          mass: 5,
          friction,
          frictionCombine: 'min',
        },
      }),
    );
    world
      .add(new RigidSolver(), { physics })
      .add(new HullSolver(), {
        hulls: [{ row: deck.row, mesh: boxMesh([L, D, B]), course: { speed: 1 } }],
        sea: oneWave(amplitude, 1.9, 3, 6),
        drift: false,
        greenWater: false,
        slamming: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
    const peaks = {
      roll: 0,
      loose: 0,
      highFriction: 0,
      contactHeightError: 0,
      slipError: 0,
      referenceSpeed: 0,
      frictionDemand: 0,
    };
    let previous = { verticalSpeed: 0, rate: 0, angle: 0 };
    let referenceZ = 0;
    let referenceSpeed = 0;
    let snapshot;
    for (let frame = 1; frame <= 360; frame++) {
      world.advance(frame);
      if (amplitude && frame === 180) snapshot = world.takeSnapshot();
      const next = {
        verticalSpeed: deck.linearVelocity[1],
        rate: deck.angularVelocity[0],
        angle: 2 * Math.asin(deck.rotation[0]),
      };
      const angle = (previous.angle + next.angle) / 2;
      const rollRate = (previous.rate + next.rate) / 2;
      const verticalAcceleration = (next.verticalSpeed - previous.verticalSpeed) / dt;
      const angularAcceleration = (next.rate - previous.rate) / dt;
      const effectiveGravity = GRAVITY + verticalAcceleration;
      // Independent point-mass dynamics on a plane measured from the hull. The rolling frame contributes Euler,
      // centrifugal and Coriolis acceleration. Normal and tangential equations are projected along the actual deck.
      const normal =
        effectiveGravity * Math.cos(angle) -
        contactHeight * rollRate ** 2 -
        2 * rollRate * referenceSpeed -
        angularAcceleration * referenceZ;
      assert.ok(normal > 0, 'the reference remains on the deck');
      const drive =
        effectiveGravity * Math.sin(angle) - contactHeight * angularAcceleration + rollRate ** 2 * referenceZ;
      const freeSpeed = referenceSpeed + dt * drive;
      const nextSpeed = Math.sign(freeSpeed) * Math.max(0, Math.abs(freeSpeed) - dt * 0.03 * normal);
      referenceZ += ((referenceSpeed + nextSpeed) * dt) / 2;
      referenceSpeed = nextSpeed;
      previous = next;
      const [, deckY, deckZ] = deck.position;
      const cos = Math.cos(next.angle);
      const sin = Math.sin(next.angle);
      const relative = props.map(({ position: [, y, z] }) => [
        cos * (y - deckY) + sin * (z - deckZ),
        cos * (z - deckZ) - sin * (y - deckY),
      ]);
      peaks.roll = Math.max(peaks.roll, Math.abs(next.angle));
      peaks.loose = Math.max(peaks.loose, Math.abs(relative[0][1]));
      peaks.highFriction = Math.max(peaks.highFriction, Math.abs(relative[1][1]));
      peaks.contactHeightError = Math.max(peaks.contactHeightError, Math.abs(relative[1][0] - contactHeight));
      peaks.slipError = Math.max(peaks.slipError, Math.abs(relative[0][1] - referenceZ));
      peaks.referenceSpeed = Math.max(peaks.referenceSpeed, Math.abs(referenceSpeed));
      peaks.frictionDemand = Math.max(peaks.frictionDemand, Math.abs(drive) / normal);
    }
    if (amplitude) {
      assert.ok(peaks.roll > 0.05 && peaks.loose > halfWidth, JSON.stringify(peaks));
      assert.ok(peaks.frictionDemand > 0.03 && peaks.frictionDemand < 0.95, JSON.stringify(peaks));
      assert.ok(peaks.slipError <= dt * peaks.referenceSpeed, JSON.stringify(peaks));
      const hash = world.hash();
      world.restoreSnapshot(snapshot.bytes);
      world.advance(360);
      assert.equal(world.hash(), hash);
      hashes.push(hash);
    } else {
      assert.ok(peaks.roll < 1e-6 && peaks.loose < 1e-6, JSON.stringify(peaks));
    }
    assert.ok(peaks.highFriction < 0.00003 && peaks.contactHeightError < 0.00025, JSON.stringify(peaks));
  }
  assert.equal(hashes[0], hashes[1]);
});

test("HullSolver: in head seas a box heaves as strip theory's relative motion principle says, diffraction with it", () => {
  // Journee and Massie eqs. 8.45-8.47: each section takes the Froude-Krylov load (from the pressure over the wetted surface)
  // and the diffraction load M33'(w) z*'' + N33'(w) z*', z* the wave's motion at the depth of the section's mean wave
  // pressure (for a box section in head seas exactly its draft, z* = e^(-k T) z). Its heave is then
  //   X = int (rho g B - w^2 a33' + i w b33') e^(-k T) E e^(-i k x) dx / (C - (m + A33) w^2 + i w B33),
  // E the wave over the box's centre (fitted from the sea), heave and pitch apart for a box even fore and aft. The
  // equations' box is free in heave and pitch alone, and so is this one (a floating box would drift through the wave's
  // phase). Measured 0.5, 0.6 and 1.0 percent off at 60 steps a second, and 82 to 267 percent without the diffraction: a
  // bound of 3 percent.
  for (const w of [2.5, 3, 3.5]) {
    const sea = oneWave(0.05, w),
      k = (w * w) / GRAVITY,
      run = (options) => {
        const { world, box } = single({ sea, ...options }),
          rest = D / 2 - T,
          heave = [],
          surface = [];
        // Free in heave and pitch alone, as the equations are: nothing holds a floating box along the wave, which would
        // drift it through the wave's phase.
        box.enabledTranslations = [false, true, false];
        box.enabledRotations = [false, false, true];
        for (let f = 1; f <= 40 * 60; f++) {
          world.advance(f);
          heave.push(box.position[1] - rest);
          surface.push(sea.elevation(box.position[0], box.position[2], f / 60));
        }
        return amplitudes([heave, surface], w, 20 * 60);
      },
      [X, E] = run({}),
      [Y] = run({ diffraction: false }),
      s = heaveSection(lewisForm(B, T, B * T), w, SEA_WATER, GRAVITY),
      m = SEA_WATER * L * B * T,
      C = SEA_WATER * GRAVITY * L * B,
      along = (2 / k) * Math.sin((k * L) / 2),
      force = [
        (SEA_WATER * GRAVITY * B - w * w * s.addedMass) * Math.exp(-k * T) * along,
        w * s.damping * Math.exp(-k * T) * along,
      ],
      F = [force[0] * E[0] - force[1] * E[1], force[0] * E[1] + force[1] * E[0]],
      [want] = solve2([C - (m + s.addedMass * L) * w * w, w * s.damping * L], [0, 0], [0, 0], [1, 0], F, [0, 0]),
      off = (got) => Math.hypot(got[0] - want[0], got[1] - want[1]) / Math.hypot(...want);
    assert.ok(Math.abs(Math.hypot(...E) - 0.05) <= 1e-3 * 0.05, `the sea's wave: ${Math.hypot(...E)} m`);
    assert.ok(off(X) <= 0.03, `at ${w} rad/s, heave ${X} against ${want}`);
    assert.ok(off(Y) > 0.5, `without diffraction the heave is far off: ${Y}`);
  }
});

test('HullSolver: held in beam seas a box takes the Froude-Krylov and diffraction loads in sway and roll', () => {
  // The waves along z (beam on). Held still, the hull's load is the Froude-Krylov force and moment (the pressure over the
  // wetted surface) and the diffraction of each section, (i w a(w) + b(w)) U in sway and in the sway-roll coupling, U the
  // water's horizontal velocity at the section's centroid depth: the load the solver hands the rigid solver must be that
  // (the added-mass fold off, the body held by its locks). The motions these loads drive are the driven test's; a box free
  // in sway is not compared, as the waves' mean drift (second order, from the pressure over the moving wetted surface)
  // pushes it away, and one held by locks the solver does not know of is not the equations' body. Measured 0.1 to 1.5
  // percent off, and 50 to 390 percent without the diffraction: a bound of 3 percent.
  const rho = SEA_WATER,
    m = rho * L * B * T,
    form = lewisForm(B, T, B * T),
    pivot = T - D / 2,
    rest = D / 2 - T,
    mesh = boxMesh([L, D, B]);
  for (const w of [2.5, 3.5]) {
    const sea = oneWave(0.05, w, 5, 6),
      run = (seconds) => {
        const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
          box = physics.addBody(null, {
            position: [0, rest, 0],
            colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: m },
          }),
          hull = new HullSolver(),
          world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
            .add(new RigidSolver(), { physics })
            .add(hull, { hulls: [{ row: box.row, mesh }], sea, rollDamping: false, addedMass: false })
            .couple(['hull', 'rigid'], 'staggered');
        box.enabledTranslations = [false, false, false];
        box.enabledRotations = [false, false, false];
        const [fz, mx] = [[], []];
        for (let f = 1; f <= seconds * 60; f++) {
          world.advance(f);
          const { region } = hull.exportPorts(0)[0],
            held = new Float64Array(world.memory.buffer, region.byteOffset + box.row * FORCE_WORDS * 8, FORCE_WORDS);
          fz.push(held[2]);
          mx.push(held[3]);
        }
        return { fz, mx };
      },
      s = lateralSection(form, w, rho, pivot, GRAVITY),
      a24 = (s.rollOfSway.addedMass + s.swayOfRoll.addedMass) / 2,
      b24 = (s.rollOfSway.damping + s.swayOfRoll.damping) / 2,
      times = (c, z) => [c[0] * z[0] - c[1] * z[1], c[0] * z[1] + c[1] * z[0]],
      add = (a, b) => [a[0] + b[0], a[1] + b[1]],
      off = (got, want) => Math.hypot(got[0] - want[0], got[1] - want[1]) / Math.hypot(...want),
      // The Froude-Krylov load on the box at rest and the water's velocity at its centroid depth, at the steps' middles.
      [fk2, fk4, u] = [[], [], []];
    for (let f = 1; f <= 40 * 60; f++) {
      const t = (f - 0.5) / 60,
        loads = wettedLoads(mesh, { position: [0, rest, 0], rotation: [0, 0, 0, 1] }, sea, t, [0, rest, 0]);
      fk2.push(loads.force[2]);
      fk4.push(loads.torque[0]);
      u.push(sea.water.sample(0, -T / 2, 0, t).velocity[2]);
    }
    const fitHalf = (signals, from) =>
        amplitudes(signals, w, from).map(([c, d]) => {
          // amplitudes() takes sample f at f / 60; these are at (f - 1/2) / 60: turn the phase back by w / 120.
          const r = [Math.cos(w / 120), -Math.sin(w / 120)];
          return times([c, d], r);
        }),
      [F2, M4, U] = fitHalf([fk2, fk4, u], 20 * 60),
      want2 = add(F2, times([s.sway.damping * L, w * s.sway.addedMass * L], U)),
      want4 = add(M4, times([b24 * L, w * a24 * L], U)),
      held = run(40),
      // The solver takes the sea at each step's middle: the held load is fitted at those times too.
      [G2, G4] = fitHalf([held.fz, held.mx], 20 * 60);
    assert.ok(off(G2, want2) <= 0.03, `at ${w} rad/s, sway force ${G2} against ${want2}`);
    assert.ok(off(G4, want4) <= 0.03, `at ${w} rad/s, roll moment ${G4} against ${want4}`);
    assert.ok(off(F2, want2) > 0.3 && off(M4, want4) > 0.3, 'without the diffraction the loads are far off');
  }
});

test('HullSolver: moored in beam waves, a box drifts with the waves it sends back, as a wall does in short ones', () => {
  // The mean drift of a section in beam waves is the momentum the waves carry, 1/2 rho g a^2 |R|^2 per metre (Maruo; a wall
  // sending everything back takes 1/2 rho g a^2, Journee and Massie eq. 6.106), R the wave it sends back free. A deep box
  // (4 m wide, 2 m draft, 3 m high: it stands upright), 4 m long, held on a soft damped mooring across the waves, in one
  // wave of 0.05 m: its mean offset times the mooring's stiffness is the drift. R from the free section's two-dimensional
  // scattering (the energy test's): the time domain's mean (the Froude-Krylov pressure over its moving surface and the
  // solver's drift, which is the far field less the part that pressure gives) must be the far field. Measured, as parts
  // of the wall's 1/2 rho g a^2 L: 0.855 against 0.873 at 3 rad/s, 0.998 against 1.000 at 8.7, and 0.043 against 0.002 in
  // the long wave at 1.2 (the residual of the motions the time domain gives against the frequency domain's): bounds of 3
  // percent of the wall's at 3 and 8.7, and the long wave under 6 percent.
  const [L, D, B, T] = [4, 3, 4, 2],
    a = 0.05,
    m = SEA_WATER * L * B * T,
    wall = 0.5 * SEA_WATER * GRAVITY * a * a * L;
  for (const w of [1.2, 3, 8.7]) {
    const sea = oneWave(a, w, 5, 6),
      physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, -GRAVITY, 0] }),
      box = physics.addBody(null, {
        position: [0, D / 2 - T, 0],
        colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: m },
      });
    // Across the waves (z), heave and roll; a mooring of natural period 31 s, damped at 0.3 of critical.
    box.enabledTranslations = [false, true, true];
    box.enabledRotations = [true, false, false];
    const k = 1.5 * m * 0.2 * 0.2,
      c = 2 * 0.3 * 0.2 * 1.5 * m;
    physics.on('beforestep', (dt) => box.applyImpulse([0, 0, (-k * box.position[2] - c * box.linearVelocity[2]) * dt]));
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(new HullSolver(), { hulls: [{ row: box.row, mesh: boxMesh([L, D, B]) }], sea, rollDamping: false })
      .couple(['hull', 'rigid'], 'staggered');
    let sum = 0,
      n = 0;
    for (let f = 1; f <= 200 * 60; f++) {
      world.advance(f);
      if (f > 80 * 60) {
        sum += box.position[2];
        n++;
      }
    }
    const mean = (k * sum) / n,
      r = Math.hypot(...freeSection([B, T, D], w).scattered.reflected),
      far = wall * r * r;
    if (w < 2) assert.ok(mean < 0.06 * wall, `at ${w} rad/s the long wave barely drifts it: ${mean} N`);
    else assert.ok(Math.abs(mean - far) <= 0.03 * wall, `at ${w} rad/s: mean drift ${mean} N against ${far} N`);
  }
});

test("HullSolver: held with its deck under still water, a box's deck fills to the sea, and a liquid that claims the deck takes its load", () => {
  // Green water's quasi-static case: a box held 0.2 m deeper than its deck. The sea comes over its edges (Ritter's dam break
  // at each), fills the deck to the still-water level, and stands there: the hull then takes the whole submerged box's
  // buoyancy, rho g D L B, the deck water's weight standing in for the pressure its deck would have from the sea (the deck's
  // faces take none of their own while there is deck water to count). The water coming aboard is published in
  // `deckInflow`. A liquid solver that owns the deck (`deckClaims` 1 at the box's row) takes the on-deck load itself, and
  // the hull solver leaves its own out: the hull then holds only the sea's pressure on its sides and bottom.
  const [l, d, b] = [4, 1, 2],
    sink = 0.2,
    run = (claimed) => {
      const physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, -GRAVITY, 0] }),
        body = physics.addBody(null, {
          position: [0, -d / 2 - sink, 0],
          colliders: { shape: 'box', halfExtents: [l / 2, d / 2, b / 2], mass: 1000 },
        });
      body.enabledTranslations = [false, false, false];
      body.enabledRotations = [false, false, false];
      const hull = new HullSolver(),
        world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics }).add(hull, {
          hulls: [{ row: body.row, mesh: boxMesh([l, d, b]) }],
          sea: { density: SEA_WATER, elevation: () => 0 },
          addedMass: false,
          radiation: false,
          rollDamping: false,
        });
      if (claimed) world.add(claimer(body.row), {}).couple(['claims', 'hull', 'rigid'], 'staggered');
      else world.couple(['hull', 'rigid'], 'staggered');
      let came = 0,
        row = -1;
      for (let f = 1; f <= 600; f++) {
        world.advance(f);
        const port = hull.exportPorts(0)[1],
          records = new Float64Array(world.memory.buffer, port.region.byteOffset, port.region.byteLength / 8);
        for (let r = 0; r < records[0]; r++) {
          const o = 1 + r * DECK_INFLOW_WORDS;
          came += records[o + 14] / 60;
          row = records[o];
        }
      }
      const held = new Float64Array(
        world.memory.buffer,
        hull.exportPorts(0)[0].region.byteOffset + body.row * 48,
        6,
      )[1];
      return { held, came, row, row0: body.row };
    },
    open = run(false),
    owned = run(true),
    whole = SEA_WATER * GRAVITY * d * l * b,
    sides = SEA_WATER * GRAVITY * (d + sink) * l * b;
  assert.ok(Math.abs(open.held - whole) <= 1e-4 * whole, `the hull holds ${open.held} N against ${whole} N`);
  // A hull wholly under the sea has no green water of its own (f4fffc145): its deck takes the sea's pressure and nothing
  // comes aboard. A liquid solver that claims the deck is what brings the sea over the edges, so the inflow is the claimed
  // run's.
  assert.equal(open.came, 0, 'a hull wholly under the sea takes no green water of its own');
  assert.ok(owned.row === owned.row0, 'the inflow names the hull');
  // The port counts what came over the edges, and some ran back out before the deck settled: at least what it holds.
  assert.ok(owned.came >= 0.999 * sink * l * b, `${owned.came} m^3 came aboard, the deck holds ${sink * l * b}`);
  assert.ok(Math.abs(owned.held - sides) <= 1e-4 * sides, `claimed: the hull holds ${owned.held} N against ${sides} N`);
});

/** A stand-in for a liquid solver that owns hull `row`'s on-deck load: it writes 1 into `deckClaims` there. */
function claimer(row) {
  let region, host;
  return {
    describe: () => ({
      id: 'claims',
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: DECK_CLAIMS_FIELD, access: 'write' },
        { field: DECK_INFLOW_FIELD, access: 'read' },
      ],
    }),
    init(h) {
      host = h;
      region = h.allocate('claims', (row + 1) * 8, 'f64', 1);
    },
    step() {
      new Float64Array(host.memory.buffer, region.byteOffset, row + 1)[row] = 1;
    },
    exportPorts: (tick) => [{ field: 'deckClaims', region, tick, cell: [0, 0, 0] }],
    importPorts() {},
    stateRegions: () => [region],
    extraState: () => [],
  };
}

test('HullSolver: a wedge coming down into still water at a steady speed slams as Wagner says, until its chine is wet', () => {
  // A 30 degree V hull 4 m long, 1 m half-breadth at its chine, so heavy (and with the rigid world's gravity off) that it
  // enters at a steady 2 m/s: the slamming force (the hull's load with slamming less without) is Wagner's, rho pi^3 V^2 h L /
  // (4 tan(beta)^2) at its depth h when the load is taken, 7/16 of each step on; once the chine is wet the flow leaves the
  // hull and the impact ends (past one level of the section's table beyond it). Measured within 0.02 percent at 60 steps a
  // second: a bound of 0.1 percent.
  const beta = Math.PI / 6,
    b = 1,
    length = 4,
    speed = 2,
    rho = 1025,
    mesh = vHull(beta, b, length),
    run = (slamming) => {
      const physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, 0, 0] }),
        body = physics.addBody(null, {
          position: [0, 0.001, 0],
          linearVelocity: [0, -speed, 0],
          colliders: { shape: 'box', halfExtents: [length / 2, 0.3, b], mass: 1e7 },
        });
      body.enabledRotations = [false, false, false];
      const hull = new HullSolver(),
        world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics }).add(hull, {
          hulls: [{ row: body.row, mesh }],
          sea: { density: rho, elevation: () => 0 },
          gravity: [0, 0, 0],
          addedMass: false,
          radiation: false,
          rollDamping: false,
          greenWater: false,
          slamming,
        });
      const out = [];
      for (let f = 1; f <= 15; f++) {
        const before = -body.position[1],
          v = -body.linearVelocity[1];
        world.advance(f);
        out.push({
          depth: before + (7 / 16) * v * (1 / 60),
          v,
          held: new Float64Array(world.memory.buffer, hull.exportPorts(0)[0].region.byteOffset + body.row * 48, 6)[1],
        });
      }
      return out;
    },
    on = run(true),
    off = run(false),
    chine = (2 * b * Math.tan(beta)) / Math.PI;
  for (let k = 1; k < on.length; k++) {
    const { depth, v } = on[k],
      slam = on[k].held - off[k].held;
    if (depth < chine - 0.01) {
      const wagner = (rho * Math.PI ** 3 * v * v * depth * length) / (4 * Math.tan(beta) ** 2);
      assert.ok(Math.abs(slam - wagner) <= 0.001 * wagner, `at ${depth} m: ${slam} N against Wagner's ${wagner} N`);
    } else if (depth > chine + 0.025) {
      // What is left is the runs' own difference (the slam slowed the body a little, so its buoyancy differs).
      const atChine = (rho * Math.PI ** 3 * v * v * chine * length) / (4 * Math.tan(beta) ** 2);
      assert.ok(Math.abs(slam) < 1e-3 * atChine, `past the chine, ${slam} N`);
    }
  }
});

/**
 * A 20 by 4 by 8 m box barge floating at 2 m (its centre of mass in its middle) with a wing tank on its starboard side,
 * x -5 to 5, the full depth, z 2.5 to 4, holed in its side at the bottom and vented in its top; `rate` frames a second.
 */
function floodedBarge(rate = { num: 60, den: 1 }) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    mass = SEA_WATER * 20 * 8 * 2,
    body = physics.addBody(null, { colliders: { shape: 'box', halfExtents: [10, 2, 4], mass } }),
    hull = new HullSolver(),
    world = new PhysicsWorld({ rate })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [
          {
            row: body.row,
            mesh: boxMesh([20, 4, 8]),
            compartments: [{ mesh: boxMesh([10, 4, 1.5], [0, 0, 3.25]) }],
            openings: [
              { from: 0, to: 'outside', centre: [0, -1.5, 4], normal: [0, 0, 1], width: 2, height: 0.5 },
              { from: 0, to: 'outside', centre: [0, 2, 3.25], normal: [0, 1, 0], width: 0.3, height: 0.3 },
            ],
          },
        ],
        sea: { density: SEA_WATER, elevation: () => 0 },
        greenWater: false,
      })
      .couple(['hull', 'rigid'], 'staggered');
  return Object.assign(world, { body, hull, mass });
}

test('HullSolver: a barge holed in a wing tank heels and sinks to the lost-buoyancy equilibrium', () => {
  // The floodwater as added weight (the tank's water, its level square to gravity, at its centre) comes to rest where
  // the hydrostatics of lost buoyancy put it: the hull's displacement less the tank's under the sea equal to the barge's
  // mass, its centre under the centre of mass. Measured at 120 s: heel 13.70066 against 13.70085 degrees, sinkage within
  // 0.04 mm.
  const world = floodedBarge(),
    { body, mass } = world;
  for (let f = 1; f <= 120 * 60; f++) world.advance(f);
  const hull = boxMesh([20, 4, 8]),
    tank = boxMesh([10, 4, 1.5], [0, 0, 3.25]),
    // Heeled phi about x at height h: the body's frame's up is (0, cos, -sin); the sea's surface is the plane u . p = -h.
    lost = (h, phi) => {
      const u = [0, Math.cos(phi), -Math.sin(phi)],
        mh = [0, 0, 0],
        mt = [0, 0, 0],
        v = volumeBelow(hull, u, -h, mh) - 0.95 * volumeBelow(tank, u, -h, mt),
        m = [0, 1, 2].map((k) => mh[k] - 0.95 * mt[k]);
      return [v - mass / SEA_WATER, m[1] * Math.sin(phi) + m[2] * Math.cos(phi)];
    };
  let h = 0,
    phi = 0;
  for (let it = 0; it < 40; it++) {
    const f0 = lost(h, phi),
      e = 1e-7,
      fh = lost(h + e, phi),
      fp = lost(h, phi + e),
      J = [(fh[0] - f0[0]) / e, (fp[0] - f0[0]) / e, (fh[1] - f0[1]) / e, (fp[1] - f0[1]) / e],
      det = J[0] * J[3] - J[1] * J[2];
    h -= (J[3] * f0[0] - J[1] * f0[1]) / det;
    phi -= (-J[2] * f0[0] + J[0] * f0[1]) / det;
  }
  const heel = (2 * Math.asin(body.rotation[0]) * 180) / Math.PI,
    want = (phi * 180) / Math.PI;
  assert.ok(want > 13 && want < 14.5, `the statics heel it ${want} degrees`);
  assert.ok(Math.abs(heel - want) < 1e-3, `heeled ${heel} degrees against ${want}`);
  assert.ok(Math.abs(body.position[1] - h) < 1e-4, `sunk to ${body.position[1]} m against ${h}`);
});

test('HullSolver: a flooding hull writes its breaches: the sea coming in, the air going out, where they are', () => {
  const world = floodedBarge(),
    { body, hull } = world;
  for (let f = 1; f <= 30; f++) world.advance(f);
  const port = hull.exportPorts(world.tick).find((p) => p.field === HULL_BREACHES_FIELD.name),
    words = new Float64Array(world.memory.buffer, port.region.byteOffset, port.region.byteLength / 8);
  assert.equal(words[0], 2, 'one record an opening to the outside');
  const record = (k) => words.subarray(1 + k * HULL_BREACH_WORDS, 1 + (k + 1) * HULL_BREACH_WORDS),
    [breach, vent] = [record(0), record(1)],
    q = body.rotation,
    turn = (v) => {
      const t = [2 * (q[1] * v[2] - q[2] * v[1]), 2 * (q[2] * v[0] - q[0] * v[2]), 2 * (q[0] * v[1] - q[1] * v[0])];
      return [
        v[0] + q[3] * t[0] + (q[1] * t[2] - q[2] * t[1]),
        v[1] + q[3] * t[1] + (q[2] * t[0] - q[0] * t[2]),
        v[2] + q[3] * t[2] + (q[0] * t[1] - q[1] * t[0]),
      ];
    };
  assert.equal(breach[0], body.row);
  assert.deepEqual([breach[1], vent[1]], [0, 1]);
  // The breach's centre and normal in the world (the pose its last step took, a little behind the body's now).
  const centre = turn([0, -1.5, 4]).map((c, k) => c + body.position[k]);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(breach[2 + k] - centre[k]) < 0.01, `centre ${k}: ${breach[2 + k]}`);
  assert.ok(Math.abs(Math.hypot(breach[5], breach[6], breach[7]) - 1) < 1e-12 && breach[7] > 0.9);
  assert.equal(breach[8], 1, 'its open area, 2 by 0.5 m');
  assert.ok(breach[9] < -1, `the sea comes in: ${breach[9]} m^3/s`);
  assert.ok(vent[10] > 0 && Math.abs(vent[11] - vent[10] / 1.225) < 1e-15, `air out: ${vent[10]} kg/s`);
  assert.deepEqual([breach[12], breach[13]], [0, 0], 'no cargo');
  assert.ok(breach[14] > 1 && vent[14] < 0, 'the breach under the sea, the vent above it');
  assert.equal(breach[15], 29, 'the solver step it is for, its 30th');
});

test('HullSolver: a flooding hull, the same state at 24, 30 and 60 frames a second', () =>
  frameRateIndependent(floodedBarge));
test('HullSolver: a flooding hull, a seek equals a continuous run', () =>
  seekEqualsContinuous(() => floodedBarge({ num: 24, den: 1 })));

test('HullSolver: a box going down under the sea falls at the speed its form drag allows', () => {
  // A 4 by 1 by 2 m box half again as dense as the sea, flat side down, all its motion along y: with the form drag on its
  // bottom face, 1/2 rho C A v^2, it comes to the speed where that holds its weight less its buoyancy,
  // v = sqrt(2 (m - rho V) g / (rho C A)), C = 1.05 (Hoerner's cube); its sides move along themselves and take none.
  // Without the drag (and with no free surface to radiate into) it would fall faster and faster.
  const size = [4, 1, 2],
    volume = size[0] * size[1] * size[2],
    mass = 1.5 * SEA_WATER * volume,
    run = (drag) => {
      const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
        body = physics.addBody(null, {
          position: [0, -5, 0],
          colliders: { shape: 'box', halfExtents: [2, 0.5, 1], mass },
        });
      body.enabledRotations = [false, false, false];
      const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
        .add(new RigidSolver(), { physics })
        .add(new HullSolver(), {
          hulls: [{ row: body.row, mesh: boxMesh(size) }],
          sea: { density: SEA_WATER, elevation: () => 0 },
          greenWater: false,
          radiation: false,
          drag,
        })
        .couple(['hull', 'rigid'], 'staggered');
      for (let f = 1; f <= 30 * 60; f++) world.advance(f);
      return -body.linearVelocity[1];
    },
    terminal = Math.sqrt((2 * (mass - SEA_WATER * volume) * GRAVITY) / (SEA_WATER * FORM_DRAG * size[0] * size[2]));
  const v = run(true);
  assert.ok(Math.abs(v - terminal) < 1e-3 * terminal, `falls at ${v} m/s against ${terminal}`);
  assert.ok(run(false) > 10 * terminal, 'without it, ever faster');
});

test('HullSolver with cloth: a curtain in a barge that lists as it floods hangs plumb', async () => {
  // The holed barge of the test above, its hull a sensor so the cloth inside it meets nothing, a 1 by 1.5 m curtain hung
  // from its deckhead by its top row (attached to the hull's body). The hull, the soft and the rigid solver share the
  // world, each covering the world's body rows (the hull's covered only up to its own row before, and the world refused
  // the two). As the barge lists to 13.7 degrees the curtain swings and, its air drag damping it, comes to hang along
  // gravity: leaning from the cabin's walls by the list. Measured 0.014 degrees from plumb at 90 s: a bound of 0.05.
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    mass = SEA_WATER * 20 * 8 * 2,
    body = physics.addBody(null, { colliders: { shape: 'box', halfExtents: [10, 2, 4], mass, sensor: true } }),
    soft = await SoftBodies.attach(physics),
    [nu, nv, height] = [6, 21, 1.5],
    curtain = soft.create(
      SoftBodyDesc.cloth([-0.5, 1.8, -2], [1 / (nu - 1), 0, 0], [0, -height / (nv - 1), 0], nu, nv).setParticleMass(
        0.005,
      ),
    );
  for (let i = 0; i < nu; i++) curtain.attachParticle(i * nv, body);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(new RigidSolver(), { physics })
    .add(new HullSolver(), {
      hulls: [
        {
          row: body.row,
          mesh: boxMesh([20, 4, 8]),
          compartments: [{ mesh: boxMesh([10, 4, 1.5], [0, 0, 3.25]) }],
          openings: [
            { from: 0, to: 'outside', centre: [0, -1.5, 4], normal: [0, 0, 1], width: 2, height: 0.5 },
            { from: 0, to: 'outside', centre: [0, 2, 3.25], normal: [0, 1, 0], width: 0.3, height: 0.3 },
          ],
        },
      ],
      sea: { density: SEA_WATER, elevation: () => 0 },
      greenWater: false,
    })
    .add(new SoftSolver(), { soft })
    .couple(['hull', 'soft', 'rigid'], 'staggered');
  for (let f = 1; f <= 90 * 60; f++) world.advance(f);
  const mean = (j) => {
      const m = [0, 0, 0];
      for (let i = 0; i < nu; i++) {
        const p = curtain.particlePosition(i * nv + j);
        for (let k = 0; k < 3; k++) m[k] += p[k] / nu;
      }
      return m;
    },
    top = mean(0),
    bottom = mean(nv - 1),
    lean = (Math.atan2(Math.hypot(bottom[0] - top[0], bottom[2] - top[2]), top[1] - bottom[1]) * 180) / Math.PI,
    heel = (2 * Math.asin(body.rotation[0]) * 180) / Math.PI;
  assert.ok(heel > 13 && heel < 14.5, `the barge lists ${heel} degrees`);
  assert.ok(lean < 0.05, `the curtain hangs ${lean} degrees from plumb`);
});

function rotateHullTriangles(mesh, offset) {
  const { vertices, indices } = mesh;
  const rotated = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i += 3) {
    const shift = (i / 3 + offset) % 3;
    for (let j = 0; j < 3; j++) rotated[i + j] = indices[i + ((j + shift) % 3)];
  }
  return { vertices, indices: rotated };
}

test('hull strips integrate the same closed section regardless of each triangle’s starting corner', () => {
  const mesh = boxMesh([2, 1, 1.5], [0, 0.1, 0.75]);
  for (const variant of [mesh, ...[0, 1, 2].map((offset) => rotateHullTriangles(mesh, offset))]) {
    for (const section of hullSections(variant, 0.25, 9)) {
      nearWake(section.breadth, 1.5);
      nearWake(section.draft, 0.65);
      nearWake(section.area, 1.5 * 0.65);
      nearWake(section.centroid, 0.65 / 2);
    }
  }
});

test('a boat built in code and its imported GLB hull have identical buoyancy, righting and wake', async () => {
  const { exportGLB, splitGLB, readAccessor } = await import('@margoengine/exporters');
  const codeHull = boxMesh([4, 1, 2], [0, 0, 0], 2);
  for (let i = 0; i < codeHull.vertices.length; i += 3) {
    const [x, y] = codeHull.vertices.subarray(i, i + 2);
    // Flare the sides and taper the forward end of the closed displacement mesh.
    codeHull.vertices[i + 2] *= (0.875 + 0.25 * y) * (1 - Math.max(0, x) / 8);
  }
  const glb = splitGLB(
    exportGLB({
      nodes: [
        { name: 'Workboat displacement hull', geometry: { positions: codeHull.vertices, indices: codeHull.indices } },
      ],
    }),
  );
  const primitive = glb.json.meshes[0].primitives[0];
  const importedHull = {
    vertices: readAccessor(glb, primitive.attributes.POSITION).values,
    indices: readAccessor(glb, primitive.indices).values,
  };

  function run(mesh, finite) {
    const density = 1025,
      depth = 3,
      world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory: worldMemory(false) });
    using physics = new Physics(null, { arena: world.arena, fixedTimestep: 1 / 60, substeps: 1 });
    const body = physics.addBody(null, {
      rotation: [Math.sin(0.06), 0, 0, Math.cos(0.06)],
      linearVelocity: [1.25, 0, 0],
      colliders: { shape: 'convexHull', points: mesh.vertices, mass: 2400 },
    });
    const points = finite ? finiteQuayPointSource('hull.advancingPoints') : undefined;
    const hull = new HullSolver(
      'hull',
      points
        ? { minimumRadius: 0.25, pointAdvance: points }
        : { minimumRadius: 0.25, submergedAdvance: [0, 0.25, 0.55] },
    );
    const cells = [48, 32],
      cellSize = 0.25;
    const wake = finite
      ? new FiniteQuayWake('wake', { surface: hull.wakeSourceField, points })
      : new WakeSolver('wake', hull.wakeSourceField, hull.submergedWakeSource);
    const waterline = stillWaterline(mesh, body.mass, density);
    const wakeWaterplane = finite
      ? { plane: bakeWakeWaterplane(mesh, waterline, { maxPanelSize: 0.5 }), radius: 0.15 }
      : undefined;
    const wakeAdvancePoints = finite
      ? {
          geometry: bakeWakeAdvancePoints(mesh, waterline, { depths: [0, 0.25, 0.75], panelSizes: [0.25, 0.5] }),
          radius: 0.15,
        }
      : undefined;
    const sea = finite
      ? wake.seaSurface()
      : new SpectralSea({
          waves: {
            frequencies: Float64Array.of(0.5),
            directions: Float64Array.of(0),
            energy: Float64Array.of(0),
            depth,
            density,
          },
          patches: [wake],
        });
    world
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh, wakeWaterplane, wakeAdvancePoints }],
        sea,
        radiation: false,
        addedMass: false,
        rollDamping: false,
        drag: false,
        diffraction: false,
        drift: false,
        greenWater: false,
        slamming: false,
      })
      .add(
        wake,
        finite
          ? { cells, cellSize, origin: [-6, -4], depths: [0, 0.25, 0.55, 1.5, depth], density, pressureAtDepth: true }
          : { cells, cellSize, depth, sponge: 0, density },
      )
      .couple(['hull', 'wake', 'rigid'], 'staggered');

    const zero = world.takeSnapshot();
    world.advance(1);
    assert.ok(body.linearVelocity[1] > 0, 'buoyancy lifts the initially immersed boat');
    assert.ok(body.angularVelocity[0] < 0, 'buoyancy rights the initially heeled boat');
    world.advance(40);
    assert.ok(
      wake.heights().some((height) => Math.abs(height) > 1e-4),
      'the moving hull leaves a physical wake',
    );
    const hash = world.hash();
    world.restoreSnapshot(zero.bytes);
    world.advance(40);
    assert.equal(world.hash(), hash);
    return {
      hash,
      height: Float64Array.from(wake.heights()),
      rigid: [...body.position, ...body.rotation, ...body.linearVelocity, ...body.angularVelocity],
    };
  }

  assert.deepEqual(run(importedHull, false), run(codeHull, false));
  assert.deepEqual(run(importedHull, true), run(codeHull, true));
});

test('submerged HullSolver wake preserves an eccentric waterplane, fixed work and a real frame-zero replay', async () => {
  await Physics.load({ threads: true });
  for (const shared of [false, true]) {
    const sim = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory: worldMemory(shared) });
    using physics = new Physics(null, { arena: sim.arena, fixedTimestep: 1 / 60, substeps: 1 });
    const density = 1024;
    const mesh = rotateHullTriangles(boxMesh([2, 1, 1], [0, 0, 0.25]), shared ? 1 : 0);
    const body = physics.addBody(null, {
      linearVelocity: [1.5, 0, 0],
      enabledTranslations: [true, false, false],
      lockRotations: true,
      colliders: { shape: 'convexHull', points: mesh.vertices, mass: density },
    });
    const dx = 0.25,
      depth = 2,
      cells = [48, 32];
    const hull = new HullSolver('hull', { minimumRadius: dx, submergedAdvance: [0, 0.125, 0.5] });
    const wake = new WakeSolver('wake', hull.wakeSourceField, hull.submergedWakeSource);
    sim
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh }],
        sea: { density, elevation: () => 0 },
        addedMass: false,
        radiation: false,
        rollDamping: false,
        drag: false,
        greenWater: false,
        slamming: false,
      })
      .add(wake, { cells, cellSize: dx, depth, sponge: 0, density })
      .couple(['hull', 'wake', 'rigid'], 'staggered');

    const zero = sim.takeSnapshot();
    const initial = sim.hash();
    sim.advance(1);
    assert.ok(readHullWake(sim, hull).every(({ pressure, volume }) => pressure === 0 && volume === 0));
    assert.deepEqual(wake.submergedSourceWork(), { rows: 8, transforms: 2 });
    const { region } = sim.fields.port(hull.submergedWakeSource.field.name);
    assert.equal(region.layout, SUBMERGED_WAKE_LAYOUT);
    const words = new Float64Array((region.memory ?? sim.memory).buffer, region.byteOffset, region.byteLength / 8);
    let arithmeticVolume = 0;
    for (const [band, thickness] of [
      [0, 0.125],
      [1, 0.375],
    ]) {
      for (const sign of [-1, 1]) {
        let volume = 0,
          firstLateralMoment = 0;
        for (let i = 0; i < words.length; i += SUBMERGED_WAKE_WORDS) {
          if (words[i + 3] !== band || Math.sign(words[i + 4]) !== sign) continue;
          volume += words[i + 4];
          firstLateralMoment += words[i + 1] * words[i + 4];
        }
        nearWake(volume, (sign * 1.5 * thickness) / 60);
        nearWake(firstLateralMoment, 0.25 * volume);
        arithmeticVolume += volume;
      }
    }
    nearWake(arithmeticVolume, 0);
    nearWake(
      wake.heights().reduce((sum, h) => sum + h * 0.25 ** 2, 0),
      0,
    );
    assert.ok(wake.heights().some((h) => h > 0) && wake.heights().some((h) => h < 0));

    // A rectangular hull has uniform flux over its two submerged end faces. For a longitudinal
    // mode both faces lie halfway between grid centres. Their bilinear scatter adds cos(k dx/2),
    // and integration from the surface to draft adds the exact vertical Green transfer.
    const waveNumber = Math.PI / 2;
    const projectedDraft =
      (Math.sinh(waveNumber * depth) - Math.sinh(waveNumber * (depth - 0.5))) /
      (waveNumber * Math.cosh(waveNumber * depth));
    const omega = Math.sqrt(-sim.gravity[1] * waveNumber * Math.tanh(waveNumber * depth));
    const expectedMode = 2 * (1.5 / 60) * projectedDraft * Math.cos((waveNumber * dx) / 2) * Math.cos(omega / 60);
    const longitudinalMode = wake.heights().reduce((sum, h, i) => {
      const x = ((i % cells[0]) + 0.5 - cells[0] / 2) * dx;
      return sum + h * dx * dx * Math.sin(waveNumber * x);
    }, 0);
    nearWake(longitudinalMode, expectedMode);

    sim.advance(17);
    const expected = sim.hash();
    sim.restoreSnapshot(zero.bytes);
    assert.equal(sim.hash(), initial);
    sim.advance(17);
    assert.equal(sim.hash(), expected);
  }
});

test('the submerged source configuration rejects multiple advancing sources and incompatible depths', () => {
  assert.throws(
    () => new HullSolver('hull', { advance: true, submergedAdvance: [0, 0.5] }),
    /set submergedAdvance or advance, not both/,
  );
  assert.throws(() => new HullSolver('hull', { submergedAdvance: [0, 0.25, 0.25] }), /depth edges must start at zero/);
  const sparseDepths = new Array(2);
  sparseDepths[0] = 0;
  assert.throws(() => new HullSolver('hull', { submergedAdvance: sparseDepths }), /depth edges must start at zero/);
  const hull = new HullSolver('hull', { submergedAdvance: [0, 0.5] });
  assert.throws(
    () =>
      new PhysicsWorld().add(new WakeSolver('wake', undefined, hull.submergedWakeSource), {
        cells: [8, 8],
        depth: 0.4,
        sponge: 0,
      }),
    /bands extend below the bed/,
  );
});
