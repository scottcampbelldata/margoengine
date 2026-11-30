// SEA-10 sinking (Fitzgerald film lane, G2): a hull gone under the sea falls at the speed its form drag allows with the
// solver's defaults, its trapped air holds the sea's pressure at depth, and the form drag damps all six axes of a fully
// submerged hull, each against its closed form; the runs replay to the same hash.
// Closed forms: Newton's impact drag 1/2 rho C (v . n)^2 with Hoerner's C = 1.05 (Hoerner, *Fluid-Dynamic Drag*, 1965),
// Boyle's isothermal air p V = m R T, the sea's hydrostatic head rho g h.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import {
  AIR_DENSITY,
  ATMOSPHERE,
  FORM_DRAG,
  GRAVITY,
  HullSolver,
  PERMEABILITY,
  SEA_WATER,
} from '../../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();

/** A box of `size` (x, y, z) about `offset`, each face a grid of n by n cells, wound outward. */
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

const still = { density: SEA_WATER, elevation: () => 0 };

/** A 4 by 1 by 2 m box half again as dense as the sea, let go 5 m down, every HullSolver setting at its default. */
function sinkingBox(rate = { num: 60, den: 1 }) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    mass = 1.5 * SEA_WATER * 8,
    body = physics.addBody(null, { position: [0, -5, 0], colliders: { shape: 'box', halfExtents: [2, 0.5, 1], mass } }),
    world = new PhysicsWorld({ rate })
      .add(new RigidSolver(), { physics })
      .add(new HullSolver(), { hulls: [{ row: body.row, mesh: boxMesh([4, 1, 2]) }], sea: still })
      .couple(['hull', 'rigid'], 'staggered');
  return Object.assign(world, { body, mass });
}

test('SEA-10 sinking: a hull under the sea falls at its form-drag terminal speed with the default surface models', () => {
  // v = sqrt(2 (m - rho V) g / (rho C A)). Before the surface fade, the strip radiation kept its floating heave damping
  // 90 m down: 12 percent slow at 5 s and 1.9 percent slow at 30 s. Measured with the fade: 4e-5 at 5 s, 1e-5 at 30 s.
  const world = sinkingBox(),
    { body, mass } = world,
    terminal = Math.sqrt((2 * (mass - SEA_WATER * 8) * GRAVITY) / (SEA_WATER * FORM_DRAG * 4 * 2));
  let f = 0;
  for (const [seconds, bound] of [
    [5, 2e-3],
    [30, 2e-3],
  ]) {
    while (f < seconds * 60) world.advance(++f);
    const v = -body.linearVelocity[1];
    assert.ok(Math.abs(v - terminal) < bound * terminal, `at ${seconds} s it falls at ${v} m/s against ${terminal}`);
  }
  const w = body.angularVelocity;
  assert.ok(Math.hypot(w[0], w[1], w[2]) < 1e-6, 'it falls flat, turning nowhere');
});

test('SEA-10 sinking: a sinking hull, the same state at 24, 30 and 60 frames a second', () =>
  frameRateIndependent(sinkingBox));
test('SEA-10 sinking: a sinking hull, a seek equals a continuous run', () =>
  seekEqualsContinuous(() => sinkingBox({ num: 24, den: 1 })));

/**
 * A 4 by 2 by 2 m box hull with one 3 by 1.6 by 1.6 m compartment open to the sea at its floor (0.5 by 0.5 m) and no vent,
 * 1.3 times as heavy as the sea it displaces, let go just under the surface: its air is held and pressed as it sinks.
 */
function trappedAir(rate = { num: 60, den: 1 }) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    mass = 1.3 * SEA_WATER * 16,
    body = physics.addBody(null, { position: [0, -1.5, 0], colliders: { shape: 'box', halfExtents: [2, 1, 1], mass } });
  body.enabledRotations = [false, false, false];
  const hull = new HullSolver(),
    world = new PhysicsWorld({ rate })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [
          {
            row: body.row,
            mesh: boxMesh([4, 2, 2]),
            compartments: [{ mesh: boxMesh([3, 1.6, 1.6]) }],
            openings: [{ from: 0, to: 'outside', centre: [0, -0.8, 0], normal: [0, -1, 0], width: 0.5, height: 0.5 }],
          },
        ],
        sea: still,
      })
      .couple(['hull', 'rigid'], 'staggered');
  return Object.assign(world, { body, hull, mass });
}

test('SEA-10 sinking: trapped air holds the sea pressure at 161 m and sets the terminal speed there', () => {
  // The Fitzgerald lies 161 m down: the sea's pressure there is 1 + rho g 161 / p_atm = 16.97 atmospheres. The air keeps
  // its mass (no vent, no air below the opening), so Boyle's law gives its volume; the water it lets in is added weight.
  // Measured: the air 2.9e-4 under the sea's pressure at its water's surface (16.91 atmospheres), the fall 3.5e-4 slow.
  const world = trappedAir(),
    { body, hull, mass } = world,
    free = PERMEABILITY * 3 * 1.6 * 1.6;
  let f = 0;
  while (body.position[1] > -161 && f < 200 * 60) world.advance(++f);
  assert.ok(body.position[1] <= -161, `reached ${body.position[1]} m`);
  const [{ waterVolume, airMass }] = hull.floodedCompartments(body.row);
  assert.ok(Math.abs(airMass - AIR_DENSITY * free) < 1e-9 * airMass, `the air is all still there: ${airMass} kg`);
  const pressure = ((ATMOSPHERE / AIR_DENSITY) * airMass) / (free - waterVolume),
    // The compartment's floor is 0.8 m under the body's centre, its free plan area 0.95 x 3 x 1.6.
    surface = body.position[1] - 0.8 + waterVolume / (PERMEABILITY * 3 * 1.6),
    sea = ATMOSPHERE + SEA_WATER * GRAVITY * -surface;
  assert.ok(pressure / ATMOSPHERE > 16.5, `${pressure / ATMOSPHERE} atmospheres`);
  assert.ok(Math.abs(pressure - sea) < 1e-3 * sea, `air at ${pressure} Pa against the sea's ${sea} Pa`);
  const v = -body.linearVelocity[1],
    terminal = Math.sqrt(
      (2 * (mass + SEA_WATER * waterVolume - SEA_WATER * 16) * GRAVITY) / (SEA_WATER * FORM_DRAG * 8),
    );
  assert.ok(Math.abs(v - terminal) < 0.02 * terminal, `falls at ${v} m/s against ${terminal} at 161 m`);
});

test('SEA-10 sinking: a hull holding air, a seek equals a continuous run', () =>
  seekEqualsContinuous(() => trappedAir({ num: 24, den: 1 })));

/**
 * A neutrally buoyant 4 by 2 by 3 m box 50 m down, given a speed along or a spin about one axis, every HullSolver
 * setting at its default but the added mass (so the closed form's inertia is the body's own).
 */
function submergedBox({ velocity = [0, 0, 0], spin = [0, 0, 0] }) {
  const size = [4, 2, 3],
    mass = SEA_WATER * size[0] * size[1] * size[2],
    physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, -GRAVITY, 0] }),
    body = physics.addBody(null, {
      position: [0, -50, 0],
      linearVelocity: velocity,
      angularVelocity: spin,
      colliders: { shape: 'box', halfExtents: size.map((s) => s / 2), mass },
    }),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(new HullSolver(), { hulls: [{ row: body.row, mesh: boxMesh(size) }], sea: still, addedMass: false })
      .couple(['hull', 'rigid'], 'staggered');
  return { world, body, size, mass };
}

test('SEA-10 sinking: form drag damps all six axes of a fully submerged hull as Newton’s drag says', () => {
  // Along axis k: m dv/dt = -1/2 rho C A_k v^2, so v = v0 / (1 + k v0 t / m), k = 1/2 rho C A_k. About axis k, with half
  // sizes p and q across it and s along it: each face's half that faces the turn takes 1/2 rho C (w r)^2, its moment
  // integrated over the face, K_k = rho C s (p^4 + q^4) / 2 and w = w0 / (1 + K_k w0 t / I_k). The roll about the body's
  // x axis was left to the floating hull's Ikeda damping even 50 m down, where the hull's sides drag it, and the green
  // water's deck, 50 m under the sea, ran away (5459 m/s in a second). Measured: every axis within 1.6e-3 at 10 s.
  const seconds = 10;
  for (let axis = 0; axis < 3; axis++) {
    for (const turning of [false, true]) {
      const u = [0, 0, 0];
      u[axis] = turning ? 0.5 : 1;
      const { world, body, size, mass } = submergedBox(turning ? { spin: u } : { velocity: u }),
        half = size.map((s) => s / 2),
        [p, q] = half.filter((_, k) => k !== axis);
      for (let f = 1; f <= seconds * 60; f++) world.advance(f);
      const got = (turning ? body.angularVelocity : body.linearVelocity)[axis],
        coefficient = turning
          ? (SEA_WATER * FORM_DRAG * half[axis] * (p ** 4 + q ** 4)) / 2 / ((mass * (4 * p * p + 4 * q * q)) / 12)
          : (0.5 * SEA_WATER * FORM_DRAG * 4 * p * q) / mass,
        want = u[axis] / (1 + coefficient * u[axis] * seconds);
      assert.ok(want < 0.8 * u[axis], `the drag takes a fifth at least: ${want} of ${u[axis]}`);
      assert.ok(
        Math.abs(got - want) < 0.01 * want,
        `${turning ? 'turning about' : 'moving along'} axis ${axis}: ${got} against ${want}`,
      );
    }
  }
});
