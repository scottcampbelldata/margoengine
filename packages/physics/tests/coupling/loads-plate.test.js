// A loose plate sinking through still water (KB-LOADS-PLATEFALL1, the Fitzgerald film's G3 hatch cover): with the plate law
// (`LoadBody.plate`, Andersen, Pesavento and Wang, J. Fluid Mech. 541, 2005) it flutters as `FallingSolver` (AERO-05) does,
// where the compact drag alone kept its first tilt and slid 800 m along its own plane. Its energy changes only by the drag's
// work, and it meets the coupling harness. The hatch cover's Reynolds number is about 4 million; APW fitted their law at
// about 100 to 1,000, so at this size both solvers extrapolate it: the test holds the character, not a measured fall.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FallingSolver, PLATE_LAW } from '../../dist/falling.js';
import { Physics } from '../../dist/index.js';
import { ellipsoidAddedMass, LoadSolver, PLATE_LAW as LOADS_PLATE_LAW } from '../../dist/loads.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

await Physics.load();

const g = 9.81,
  rho = 1000,
  hz = 60,
  mass = 6350,
  half = [7.3, 0.0079, 1.75],
  tilt = 0.18;
const still = {
  medium: 'water',
  cell: [0, 0, 0],
  sample: (_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) => {
    out.velocity[0] = out.velocity[1] = out.velocity[2] = 0;
    out.density = rho;
    out.temperature = 288;
    return out;
  },
};

/** The G3 hatch cover released at 10 m depth, its long axis along x, turned `tilt` about it. */
function hatch({ plate = true, rate = { num: hz, den: 1 } } = {}) {
  const physics = new Physics(null, { fixedTimestep: 1 / hz, gravity: [0, -g, 0] });
  const body = physics.addBody(null, {
    position: [0, -10, 0],
    rotation: [Math.sin(tilt / 2), 0, 0, Math.cos(tilt / 2)],
    colliders: { shape: 'box', halfExtents: half, mass },
  });
  const loads = new LoadSolver();
  const world = new PhysicsWorld({ rate, gravity: [0, -g, 0] })
    .add(new RigidSolver(), { physics })
    .add(loads, {
      sea: { cell: [0, 0, 0], density: rho, elevation: () => 0, water: still },
      bodies: [{ row: body.row, shape: { box: half }, ...(plate && { plate }) }],
    })
    .couple(['loads', 'rigid'], 'staggered');
  return { world, body, loads };
}

/** Pitch-rate reversals, net turns and the largest pitch rate after the first 10 s, and the drift, over `seconds`. */
function fall(spin, position, advance, seconds) {
  let previous = 0,
    reversals = 0,
    turns = 0,
    swing = 0;
  const start = position();
  for (let f = 1; f <= seconds * hz; f++) {
    advance(f);
    const w = spin();
    if (f > 10 * hz) {
      if (previous * w < 0) reversals++;
      turns += w / hz / (2 * Math.PI);
      swing = Math.max(swing, Math.abs(w));
    }
    previous = w;
  }
  const end = position();
  return { reversals, turns, swing, across: Math.abs(end[2] - start[2]), down: start[1] - end[1] };
}

test("the plate law's defaults are the falling solver's", () => {
  assert.equal(LOADS_PLATE_LAW, PLATE_LAW);
  assert.deepEqual(
    { ...PLATE_LAW },
    {
      translationalLift: 1.2,
      rotationalLift: Math.PI,
      edgeDrag: 0.4,
      faceDrag: 2.4,
      spinDragLinear: 0.2,
      spinDragQuadratic: 0.2,
    },
  );
});

test('the G3 hatch cover flutters as FallingSolver does instead of sliding along its plane (KB-LOADS-PLATEFALL1)', async () => {
  const seconds = 90;
  // Without the plate law: the compact drag keeps the first tilt and slides (the bug's repro, kept as the contrast).
  const bare = hatch({ plate: false });
  const slid = fall(
    () => bare.body.angularVelocity[0],
    () => [...bare.body.position],
    (f) => bare.world.advance(f),
    seconds,
  );
  // With it.
  const { world, body, loads } = hatch();
  const ours = fall(
    () => body.angularVelocity[0],
    () => [...body.position],
    (f) => world.advance(f),
    seconds,
  );
  // FallingSolver given the same plate: chord 3.5, span 14.6, thickness 0.0158 in water, the same tilt.
  const falling = await FallingSolver.load();
  const air = {
    medium: 'air',
    cell: [0, 0, 0],
    sample(_x, _y, _z, _t, out) {
      out.density = rho;
      out.temperature = 288;
      out.velocity[0] = out.velocity[1] = out.velocity[2] = 0;
      return out;
    },
  };
  const reference = new PhysicsWorld({ rate: { num: hz, den: 1 }, gravity: [0, -g, 0] }).add(falling, {
    bodies: [
      {
        kind: 'plate',
        mass,
        chord: 2 * half[2],
        span: 2 * half[0],
        thickness: 2 * half[1],
        angle: tilt,
        spanDirection: [1, 0, 0],
      },
    ],
    wind: air,
  });
  const theirs = fall(
    () => falling.pose(0).angularVelocity[0],
    () => [...falling.pose(0).position],
    (f) => reference.advance(f),
    seconds,
  );
  console.log(
    `G3 over ${seconds} s: plate law ${ours.reversals} reversals, ${ours.turns.toFixed(2)} turns, ${ours.across.toFixed(1)} m across, ${ours.down.toFixed(1)} m down; FallingSolver ${theirs.reversals}, ${theirs.turns.toFixed(2)}, ${theirs.across.toFixed(1)} m, ${theirs.down.toFixed(1)} m; compact drag alone ${slid.reversals}, ${slid.turns.toFixed(2)}, ${slid.across.toFixed(1)} m, ${slid.down.toFixed(1)} m`,
  );
  // The contrast: without the law the pitch rate only flickers about 0 and the plate slides far along its plane.
  assert.ok(slid.swing < 0.05, `the bare compact drag pitched at up to ${slid.swing} rad/s`);
  assert.ok(slid.across > 300, `the bare compact drag slid ${slid.across} m`);
  // Flutter: the pitch rate reverses again and again and the plate makes no net turn (tumbling makes whole turns).
  assert.ok(ours.reversals >= 20 && ours.swing > 0.2, `${ours.reversals} reversals, up to ${ours.swing} rad/s`);
  assert.ok(Math.abs(ours.turns) < 0.5, `${ours.turns} net turns`);
  assert.ok(Math.abs(theirs.turns) < 0.5 && theirs.reversals >= 20, 'FallingSolver flutters too');
  // FallingSolver's character within a stated band: reversal count within 30 %, the descent within 30 %, and the drift
  // across under twice the reference's (the 3D body adds its out-of-plane damping and Lamb's 3D added mass).
  assert.ok(Math.abs(ours.reversals / theirs.reversals - 1) <= 0.3, `${ours.reversals} against ${theirs.reversals}`);
  assert.ok(Math.abs(ours.down / theirs.down - 1) <= 0.3, `${ours.down} m against ${theirs.down} m down`);
  assert.ok(ours.across <= 2 * theirs.across, `${ours.across} m against ${theirs.across} m across`);
  // It stays in its flight plane: the slide along the span stays under a metre.
  assert.ok(Math.abs(body.position[0]) < 1, `${body.position[0]} m along the span`);
  const load = loads.bodyLoad(0).plate;
  assert.ok(load && load.power <= 0 && Number.isFinite(load.centreOfPressure));
});

test("the falling plate's energy changes only by the drag's work", () => {
  const { world, body, loads } = hatch();
  const volume = 8 * half[0] * half[1] * half[2],
    s = Math.sqrt(5 / 3),
    added = ellipsoidAddedMass([half[0] * s, half[1] * s, half[2] * s]).map((c) => c * rho * volume),
    // The rigid box's inertia and the plate's added inertia (pi rho l (a^2 - b^2)^2 / 8 about span and chord).
    strip = (l, a, b) => (Math.PI * rho * l * (a * a - b * b) ** 2) / 8,
    inertia = [
      (mass * (half[1] ** 2 + half[2] ** 2)) / 3 + strip(2 * half[0], half[2], half[1]),
      (mass * (half[0] ** 2 + half[2] ** 2)) / 3,
      (mass * (half[0] ** 2 + half[1] ** 2)) / 3 + strip(2 * half[2], half[0], half[1]),
    ];
  const local = (q, v) => {
    // Rotate v by the inverse of q: v + 2 w (p x v) + 2 p x (p x v), p = -(x, y, z).
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
      p = [-q[0], -q[1], -q[2]],
      t = cross(p, v),
      u = cross(p, t);
    return [0, 1, 2].map((k) => v[k] + 2 * q[3] * t[k] + 2 * u[k]);
  };
  const energy = () => {
    const q = body.rotation,
      v = local(q, body.linearVelocity),
      w = local(q, body.angularVelocity);
    let e = (mass - rho * volume) * g * body.position[1];
    for (let i = 0; i < 3; i++) e += 0.5 * (mass + added[i]) * v[i] ** 2 + 0.5 * inertia[i] * w[i] ** 2;
    return e;
  };
  const e0 = energy();
  let worked = 0,
    peak = -Infinity;
  for (let f = 1; f <= 40 * hz; f++) {
    world.advance(f);
    worked += loads.bodyLoad(0).plate.power / hz;
    peak = Math.max(peak, energy() - worked - e0);
  }
  const lost = e0 - energy();
  console.log(`G3 energy over 40 s: ${lost.toFixed(0)} J lost, the drag's work ${(-worked).toFixed(0)} J`);
  assert.ok(lost > 0 && -worked > 0);
  // Energy plus the drag's work is constant to the step's error: within 5 % of the work, and never 5 % above the start.
  assert.ok(Math.abs(lost / -worked - 1) <= 0.05, `${lost} J lost against ${-worked} J of drag work`);
  assert.ok(peak <= 0.05 * -worked, `the budget rose ${peak} J`);
});

test('a plate body meets the coupling harness', () => {
  const make = (rate = { num: 24, den: 1 }) => hatch({ rate }).world;
  frameRateIndependent(make);
  seekEqualsContinuous(() => make());
});
