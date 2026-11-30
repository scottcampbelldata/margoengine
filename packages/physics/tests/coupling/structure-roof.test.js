// A pre-war house's pitched roof under the blast load of Jarrett's category Ca (K 28, 75.5 m from 250 kg: FIRE-04's roof
// load there peaks at 9.1 kPa with 84 Pa s, a triangular pulse of 18.5 ms) (BREAK-02). By hand, a common rafter, continuous
// over its purlin, takes 17 MPa over the purlin, well under its timber's 43 MPa bending strength, and the house's roof
// stands under it. The rafter's moment over its purlin converges on that closed form as the rafter is cut finer, at first
// order: a member continuous over a support reads its support moment low by its pieces' coarseness, so the house cuts each
// span of its rafters and purlins in 12.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { brickHouse, brickHouseConnections, STRUCTURAL_MATERIALS, StructureSolver } from '../../dist/structure.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

await Physics.load();

const IN = 0.0254,
  PITCH = (40 * Math.PI) / 180,
  RAFTER = { breadth: 2 * IN, depth: 4.5 * IN },
  // Ca's roof load: FIRE-04's peak and impulse on the house's roof at K 28, a triangle of their duration.
  CA = { peak: 9100, duration: (2 * 84) / 9100 };

/** Is element `e` a common rafter's piece (turned with the roof, 2 by 4.5 in; the braces share the section at another turn)? */
const isRafter = (e) =>
  e.rotation !== undefined &&
  Math.abs(Math.abs(e.rotation[0]) - Math.sin(PITCH / 2)) < 1e-9 &&
  Math.abs(e.halfExtents[0] - RAFTER.breadth / 2) < 1e-9 &&
  Math.abs(e.halfExtents[1] - RAFTER.depth / 2) < 1e-9;

/** The pressure of a triangular pulse at time `t` after its start, Pa. */
const pulse = (t, { peak, duration }) => (t >= 0 && t < duration ? peak * (1 - t / duration) : 0);

/** The pulse's mean over the frame from `t` to `t + dt`, Pa (as a solver loads a face through a frame). */
const frameMean = (t, dt, load) => {
  let sum = 0;
  for (let k = 0; k < 64; k++) sum += pulse(t + ((k + 0.5) * dt) / 64, load);
  return sum / 64;
};

/**
 * The peak bending stress over the purlin of a common rafter, continuous over its purlin between its eaves and ridge, under
 * a uniform pressure pulse square to the roof: each equal span pinned at its far end and, by symmetry, clamped over the
 * purlin (L the span along the slope, m its mass a metre with the covering it carries, EI and S its stiffness and section
 * modulus, `tributary` the width of roof it carries). Modal superposition of the pinned-clamped beam's first seven modes (tan
 * beta = tanh beta; phi = sin(beta x / L) - sin(beta) / sinh(beta) sinh(beta x / L)), each damped 5 percent of critical
 * (modal damping, as Chopra's Dynamics of Structures takes it), stepped through the pulse (Duhamel's integral, by the
 * semi-implicit Euler rule at 2 us); its moment over the purlin EI sum_n Y_n phi_n''(L), phi_n''(L) = -2 (beta / L)^2
 * sin(beta), with the dead load's w L^2 / 8 of the same sign added.
 */
function rafterPeak(load, { L, m, EI, S, tributary, dead, zeta = 0.05 }) {
  const betas = [3.92660231, 7.06858275, 10.21017612, 13.35176878, 16.49336143, 19.63495408, 22.77654674],
    N = 400,
    dx = L / N;
  const modes = betas.map((b) => {
    const c = Math.sin(b) / Math.sinh(b),
      phi = (x) => Math.sin((b * x) / L) - c * Math.sinh((b * x) / L);
    let mass = 0,
      share = 0;
    for (let k = 0; k < N; k++) {
      const p = phi((k + 0.5) * dx);
      mass += m * p * p * dx;
      share += p * dx;
    }
    return {
      w: ((b * b) / (L * L)) * Math.sqrt(EI / m),
      mass,
      share,
      curvature: -2 * ((b * b) / (L * L)) * Math.sin(b),
      q: 0,
      v: 0,
    };
  });
  const dt = 2e-6;
  let peak = 0;
  for (let t = 0; t < 0.08; t += dt) {
    const p = pulse(t, load) * tributary;
    let M = 0;
    for (const md of modes) {
      md.v += ((p * md.share) / md.mass - 2 * zeta * md.w * md.v - md.w * md.w * md.q) * dt;
      md.q += md.v * dt;
      M += EI * md.curvature * md.q;
    }
    peak = Math.max(peak, Math.abs(M));
  }
  return (peak + dead) / S;
}

/** The closed form's sizes from the default house's own rafters and covering. */
function rafterForm() {
  const elements = brickHouse({ centre: [0, 0, 0] }),
    timber = STRUCTURAL_MATERIALS.timberBaltic,
    rafters = elements.filter(isRafter),
    covering = elements.filter((e) => e.material.name.startsWith('plain tiles')),
    // The house's rafters: 12 pieces a span (brickHouse's memberPieces), two spans a rafter.
    perSide = rafters.length / 24 / 2,
    L = 12 * 2 * rafters[0].halfExtents[2],
    tributary = 8 / perSide,
    coveringMass = covering.reduce(
      (s, e) => s + 8 * e.halfExtents[0] * e.halfExtents[1] * e.halfExtents[2] * e.material.density,
      0,
    ),
    m = timber.density * RAFTER.breadth * RAFTER.depth + coveringMass / (2 * perSide * 2 * L),
    EI = (timber.youngs * RAFTER.breadth * RAFTER.depth ** 3) / 12,
    S = (RAFTER.breadth * RAFTER.depth ** 2) / 6;
  return { perSide, L, m, EI, S, tributary, timber };
}

/**
 * One common rafter on rigid supports, as the closed form takes it: level, no gravity, its eaves and ridge ends and its purlin
 * pinned to fixed blocks 2 mm under it, `pieces` a span, the covering it carries in its mass; under Ca's pulse at 960 frames
 * a second. Its face over the purlin's greatest bending stress, Pa.
 */
function rafterRig(pieces, { L, m, S, tributary }) {
  const rate = 960,
    physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / rate }),
    timber = { ...STRUCTURAL_MATERIALS.timberBaltic, density: m / (RAFTER.breadth * RAFTER.depth) },
    piece = L / pieces,
    y = 1,
    // A pin: a steel connection that carries shear and holds no moment to speak of (a plastic moment of 3 N m).
    pin = {
      material: { ...STRUCTURAL_MATERIALS.steelS275, rotationCapacity: 10 },
      section: { area: 1e-3, inertia: [1e-12, 1e-12], elastic: [1e-8, 1e-8], plastic: [1e-8, 1e-8] },
    },
    elements = [
      ...Array.from({ length: 2 * pieces }, (_, k) => ({
        position: [(k + 0.5) * piece, y, 0],
        halfExtents: [piece / 2, RAFTER.depth / 2, RAFTER.breadth / 2],
        material: timber,
      })),
      ...[0, L, 2 * L].map((x) => ({
        position: [x, y - RAFTER.depth / 2 - 0.002 - 0.05, 0],
        halfExtents: [0.05, 0.05, 0.05],
        material: timber,
        fixed: true,
      })),
    ],
    connections = [
      [2 * pieces, 0, 0],
      [2 * pieces + 1, pieces - 1, L],
      [2 * pieces + 2, 2 * pieces - 1, 2 * L],
    ].map(([a, b, x]) => ({
      a,
      b,
      point: [x, y - RAFTER.depth / 2 - 0.001, 0],
      normal: [0, 1, 0],
      size: [0.01, 0.01],
      ...pin,
    })),
    structure = new StructureSolver('rafter'),
    world = new PhysicsWorld({ rate: { num: rate, den: 1 }, gravity: [0, 0, 0] })
      .add(structure, { physics, elements, connections, settle: 100 })
      .add(new RigidSolver(), { physics });
  world.advance(10);
  const bodies = structure.bodies,
    ends = new Set([bodies[pieces - 1], bodies[pieces]]),
    over = physics.getJoints().find((j) => ends.has(j.bodyA) && ends.has(j.bodyB));
  let peak = 0;
  for (let frame = 11; frame <= 10 + rate * 0.08; frame++) {
    const p = frameMean((frame - 11) / rate, 1 / rate, CA);
    for (let k = 0; k < 2 * pieces; k++) bodies[k].resetForces().addForce([0, -p * tributary * piece, 0]);
    world.advance(frame);
    const { low, high } = over.stepPeaks;
    peak = Math.max(peak, ...[4, 5].map((k) => Math.max(Math.abs(low[k]), Math.abs(high[k])) / S));
  }
  physics.dispose();
  return peak;
}

test("a common rafter's moment over its purlin under Ca's roof pulse converges on its closed form as it is cut finer", () => {
  const form = rafterForm(),
    closed = rafterPeak(CA, { ...form, dead: 0 }),
    read = [3, 6, 12].map((pieces) => rafterRig(pieces, form) / closed);
  // Measured: 42, 62 and 81 percent of the closed form's 17.1 MPa at 3, 6 and 12 pieces a span (the house's rafters are cut
  // in 3): first-order convergence from below, each halving of the pieces about halving what is missing.
  assert.ok(Math.abs(closed / 17.1e6 - 1) < 0.02, `closed form ${closed} Pa`);
  for (const [k, r] of read.entries())
    assert.ok(Math.abs(r - [0.42, 0.62, 0.81][k]) < 0.03, `${[3, 6, 12][k]} pieces a span: ${r} of the closed form`);
});

test("a pre-war house's pitched roof stands under Ca's roof pulse, as the rafter's closed form says", () => {
  const { perSide, L, m, EI, S, tributary, timber } = rafterForm(),
    form = { L, m, EI, S, tributary, dead: (m * 9.81 * Math.cos(PITCH) * L * L) / 8 };
  assert.equal(
    perSide,
    18,
    'eighteen pairs of common rafters, 15 in apart, set out from the middle clear of the two trusses',
  );
  // By hand, with its dead load: well under the timber's 43 MPa bending strength.
  const byHand = rafterPeak(CA, form);
  assert.ok(byHand < 0.45 * timber.bending, `${byHand} Pa under Ca's pulse`);
  // The house, settled, its covering pressed square by the pulse frame by frame (its mean over each sixtieth of a second, as
  // FIRE-04 loads a face), run 2 s on.
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [50, 0.5, 50] },
  });
  const house = { centre: [0, 0, 0] },
    elements = brickHouse(house),
    structure = new StructureSolver('house'),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] })
      .add(structure, { physics, elements, connections: brickHouseConnections(house), ground: 0 })
      .add(new RigidSolver(), { physics }),
    failed = [];
  structure.onFailure((f) => failed.push(f));
  world.advance(66);
  const before = structure.bodies.map((b) => b.position[1]);
  for (let frame = 67; frame <= 66 + 120; frame++) {
    const p = frameMean((frame - 67) / 60, 1 / 60, CA);
    elements.forEach((e, k) => {
      if (!e.material.name.startsWith('plain tiles')) return;
      // Square to the roof, into it: the covering's own down (its turn's -y).
      const [x, y, z, w] = e.rotation,
        down = [-(2 * (x * y - w * z)), -(1 - 2 * (x * x + z * z)), -(2 * (y * z + w * x))],
        area = 4 * e.halfExtents[0] * e.halfExtents[2];
      structure.bodies[k].resetForces().addForce(down.map((d) => d * p * area));
    });
    world.advance(frame);
  }
  const rafters = failed.filter((f) => {
      const it = structure.interfaces[f.index];
      return it.a >= 0 && isRafter(elements[it.a]) && isRafter(elements[it.b]);
    }),
    drop = Math.max(...elements.map((e, k) => (isRafter(e) ? before[k] - structure.bodies[k].position[1] : 0)));
  assert.deepEqual(rafters, [], `no rafter cracks (${failed.length} faces failed in all)`);
  assert.ok(drop < 0.05, `the roof stands: its rafters dropped at most ${drop} m in 2 s`);
});
