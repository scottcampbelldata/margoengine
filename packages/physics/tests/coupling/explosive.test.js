// ExplosionSolver (FIRE-05) in a world: the same at any frame rate, a snapshot and restore re-runs it bit for bit, its
// `explosions` field reaches a solver that reads it (as the blast, crater and plume solvers do), and its case fragments
// keep the case's mass, leave with no net momentum at Gurney's speed and fly as the closed form says.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXPLOSION_WORDS, ExplosionSolver, FRAGMENT_WORDS, gurneyVelocity, metalSpeed } from '../../dist/explosive.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

/** A coded input error of the explosive entry: code `unsupported` and the help link. */
const coded = (error) => error?.code === 'unsupported' && error.message.includes('margoengine.com/errors#explosives');

const charges = [
  { position: [0, 1, 0], time: 0.05, mass: 10, case: { mass: 20, fragments: 64 } },
  { position: [30, 0, 0], time: 0.2, mass: 1000, depth: 4 },
];

/** A solver that reads the explosions field: what the blast solver will see, the air energy of every charge gone off. */
class Listener {
  constructor(field) {
    this.field = field;
    this.id = 'listener';
    this.region = null;
  }
  describe() {
    return { id: this.id, rate: 0, stableRate: () => 0, fields: [{ field: this.field, access: 'read' }] };
  }
  init(host) {
    this.host = host;
    this.region = host.allocate('heard', 8, 'f64', 1);
  }
  step(context) {
    const port = context.inputs.get(this.field.name);
    const rows = new Float64Array(this.host.memory.buffer, port.region.byteOffset, port.region.byteLength / 8);
    let air = 0;
    for (let i = 0; i < rows.length; i += EXPLOSION_WORDS) if (rows[i + 9] === 1) air += rows[i + 5];
    new Float64Array(this.host.memory.buffer, this.region.byteOffset, 1)[0] = air;
  }
  heard() {
    return new Float64Array(this.host.memory.buffer, this.region.byteOffset, 1)[0];
  }
  exportPorts() {
    return [];
  }
  importPorts() {}
  stateRegions() {
    return [this.region];
  }
  extraState() {
    return [];
  }
}

const make = (rate = { num: 24, den: 1 }) => {
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, { charges });
  return world;
};

test('ExplosionSolver steps the same at 24, 30 and 60 frames a second', () => {
  frameRateIndependent(make, { seconds: 1 });
});

test('ExplosionSolver: a snapshot and restore re-runs it bit for bit', () => {
  seekEqualsContinuous(() => make());
});

test('the explosions field reaches a solver that reads it: each charge’s air energy once it has gone off, and not before', () => {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, { charges });
  const listener = new Listener(solver.explosionsField);
  world.add(listener, {});
  world.advance(2);
  assert.equal(listener.heard(), 0, 'nothing has gone off at 1/30 s');
  world.advance(6);
  assert.equal(listener.heard(), solver.charge(0).air, 'the first charge at 0.05 s');
  world.advance(18);
  assert.equal(listener.heard(), solver.charge(0).air + solver.charge(1).air, 'and the buried one at 0.2 s');
  assert.ok(solver.charge(1).air < 0.2 * solver.charge(1).energy, 'the buried charge sends little into the air');
  // The row splits the ground's share for the crater and seismic solvers; the charge 1 m up is in the air and digs nothing.
  const buried = solver.charge(1);
  assert.ok(Math.abs(buried.groundShock + buried.craterWork + buried.heat - buried.ground) < 1e-9 * buried.energy);
  assert.ok(buried.craterRadius > 0 && buried.craterWork > 0);
  assert.equal(solver.charge(0).craterRadius, 0);
  assert.equal(solver.charge(0).air, solver.charge(0).energy);
});

test('the case fragments carry the case mass, leave with no net momentum at Gurney’s speed, and a buried case stays put', () => {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, { charges });
  const f = solver.fragments();
  assert.equal(f.length, 64 * FRAGMENT_WORDS, 'only the surface charge throws fragments');
  let mass = 0;
  const p = [0, 0, 0];
  const speed = metalSpeed(
    gurneyVelocity({ name: 'TNT', heatOfDetonation: 1.09 * 4.184e6, gurney: 2370 }),
    'cylinder',
    2,
  );
  for (let i = 0; i < f.length; i += FRAGMENT_WORDS) {
    mass += f[i + 6];
    for (let k = 0; k < 3; k++) p[k] += f[i + 6] * f[i + 3 + k];
    const v = Math.hypot(f[i + 3], f[i + 4], f[i + 5]);
    assert.ok(Math.abs(v - speed) < 1e-9 * speed, `fragment speed ${v} against ${speed}`);
    // A cylinder's fragments fly across its axis (up).
    assert.ok(Math.abs(f[i + 4]) < 1e-9 * speed);
  }
  assert.ok(Math.abs(mass - 20) < 1e-12, `case mass ${mass}`);
  for (const k of [0, 1, 2]) assert.ok(Math.abs(p[k]) < 1e-9 * 20 * speed, `momentum ${p}`);
});

test('with no drag a fragment flies the closed-form arc, and with drag it lands shorter', () => {
  const flight = (dragCoefficient) => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
    const solver = new ExplosionSolver();
    world.add(solver, {
      charges: [{ position: [0, 100, 0], mass: 1, case: { mass: 2, fragments: 2, dragCoefficient } }],
    });
    world.advance(60);
    return solver.fragments();
  };
  const free = flight(0);
  // The step integrates gravity after the velocity (semi-implicit Euler): after n steps of h the drop is g h^2 n(n+1)/2.
  const n = 60,
    h = 1 / 60,
    drop = 9.81 * h * h * ((n * (n + 1)) / 2);
  for (let i = 0; i < free.length; i += FRAGMENT_WORDS) {
    assert.ok(Math.abs(free[i + 1] - (100 - drop)) < 1e-9, `height ${free[i + 1]} against ${100 - drop}`);
  }
  const dragged = flight(1);
  assert.ok(Math.hypot(dragged[0], dragged[2]) < Math.hypot(free[0], free[2]) * 0.9, 'drag shortens the flight');
});

test('bad charges are refused with the fix', () => {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  assert.throws(() => world.add(new ExplosionSolver('a'), { charges: [] }), coded);
  assert.throws(() => world.add(new ExplosionSolver('b'), { charges: [{ position: [0, 0, 0] }] }), /mass .* or energy/);
  assert.throws(
    () => world.add(new ExplosionSolver('c'), { charges: [{ position: [0, 0, 0], mass: 1, case: { mass: 100 } }] }),
    /0\.2 to 10/,
  );
  assert.throws(
    () =>
      world.add(new ExplosionSolver('d'), {
        charges: [{ position: [0, 0, 0], mass: 1, case: { mass: 1, fragments: 3 } }],
      }),
    coded,
  );
});

test('film direction: aim and spread put every fragment in the cone, speedScale scales the launch, and both are seeded', () => {
  const launch = (film, seed = 0) => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
    const solver = new ExplosionSolver();
    world.add(solver, { seed, charges: [{ position: [0, 1, 0], mass: 10, case: { mass: 20, fragments: 400 }, film }] });
    return solver.fragments();
  };
  const physical = launch(undefined);
  const aimed = launch({ aim: [0, 2, 0], spread: 0.3, speedScale: 0.5 });
  const speed = Math.hypot(physical[3], physical[4], physical[5]);
  let inside = 0;
  for (let i = 0; i < aimed.length; i += FRAGMENT_WORDS) {
    const v = [aimed[i + 3], aimed[i + 4], aimed[i + 5]];
    const s = Math.hypot(...v);
    assert.ok(Math.abs(s - 0.5 * speed) < 1e-9 * speed, `speed ${s}`);
    // Inside the 0.3 rad cone round +y, and spread over it rather than piled on the axis.
    assert.ok(v[1] / s >= Math.cos(0.3) - 1e-12, `angle ${Math.acos(v[1] / s)}`);
    if (v[1] / s < Math.cos(0.15)) inside++;
  }
  assert.ok(inside > 400 * 0.6, `${inside} of 400 in the outer ring (its share of the cap is 0.75)`);
  // The masses are the physical ones; another seed scatters them another way; the same seed gives the same bits.
  for (let i = 6; i < aimed.length; i += FRAGMENT_WORDS) assert.equal(aimed[i], physical[i]);
  assert.notDeepEqual(launch({ aim: [0, 1, 0] }, 1), launch({ aim: [0, 1, 0] }, 2));
  assert.deepEqual(launch({ aim: [0, 1, 0] }, 3), launch({ aim: [0, 1, 0] }, 3));
  const refused = (film) =>
    assert.throws(
      () =>
        new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new ExplosionSolver(), {
          charges: [{ position: [0, 1, 0], mass: 1, case: { mass: 2 }, film }],
        }),
      coded,
    );
  refused({ aim: [0, 0, 0] });
  refused({ aim: [0, 1, 0], spread: 4 });
  refused({ speedScale: 0 });
});

test("a buried charge throws its crater's rock by the point-source law, between the rim's speed and Roth's, in Kuz-Ram's sizes", async () => {
  const { energyBudget, EXPLOSIVES, kuzRamMedian, MASSIVE_DOLOMITE, rockFactor, rockThrowSpeed, ROCK_UNIFORMITY } =
    await import('../../dist/explosive.js');
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  const charge = {
    position: [0, -2, 0],
    mass: 100,
    depth: 2,
    ejecta: { rock: 'limestone', pieces: 400, density: 2600 },
  };
  world.add(solver, { charges: [charge], groundHeight: -10 });
  const f = solver.fragments();
  assert.equal(f.length, 400 * FRAGMENT_WORDS);
  const budget = energyBudget(100 * EXPLOSIVES.tnt.heatOfDetonation, 2);
  const fastest = rockThrowSpeed(EXPLOSIVES.tnt.gurney, 100 / budget.craterMass, 'limestone');
  const R = budget.craterRadius,
    slowest = 0.3 * Math.sqrt(9.81 * R),
    mu = 0.55;
  assert.ok(fastest > slowest);
  const sizes = [],
    shares = [];
  for (let i = 0; i < f.length; i += FRAGMENT_WORDS) {
    const v = Math.hypot(f[i + 3], f[i + 4], f[i + 5]);
    assert.ok(v >= slowest * (1 - 1e-12) && v <= fastest * (1 + 1e-12), `speed ${v}`);
    assert.ok(Math.abs(Math.asin(f[i + 4] / v) - Math.PI / 4) < 1e-9, 'at 45 degrees');
    assert.ok(Math.abs(f[i + 1]) < 1e-12, 'from the ground surface');
    // The faster, the nearer the centre: x = R (v / v*)^(-mu).
    const x = Math.hypot(f[i], f[i + 2]);
    assert.ok(Math.abs(x - R * (v / slowest) ** -mu) < 1e-9 * R, `launched at ${x}`);
    shares.push((v / slowest) ** (-3 * mu));
    sizes.push(Math.cbrt((6 * f[i + 6]) / (Math.PI * 2600)));
  }
  // The share of the mass faster than v, (v / v*)^(-3 mu), is uniform between Roth's fastest and the rim.
  const floor = (fastest / slowest) ** (-3 * mu);
  shares.sort((a, b) => a - b);
  let ksShare = 0;
  shares.forEach((x, i) => {
    const cdf = (x - floor) / (1 - floor);
    ksShare = Math.max(ksShare, Math.abs(cdf - i / shares.length), Math.abs(cdf - (i + 1) / shares.length));
  });
  assert.ok(ksShare < 1.63 / Math.sqrt(shares.length), `speed law KS ${ksShare}`);
  // Sizes drawn as Rosin-Rammler of Stagg's uniformity about the Kuz-Ram size for the charge over the crater's rock
  // (massive dolomite by default): Kolmogorov-Smirnov at the 1 % level.
  sizes.sort((a, b) => a - b);
  const median = kuzRamMedian(rockFactor(MASSIVE_DOLOMITE), 100 / (budget.craterMass / 1800), 100);
  const xc = median / Math.log(2) ** (1 / ROCK_UNIFORMITY);
  let ks = 0;
  sizes.forEach((x, i) => {
    const cdf = 1 - Math.exp(-((x / xc) ** ROCK_UNIFORMITY));
    ks = Math.max(ks, Math.abs(cdf - i / sizes.length), Math.abs(cdf - (i + 1) / sizes.length));
  });
  assert.ok(ks < 1.63 / Math.sqrt(sizes.length), `KS ${ks}`);
  world.advance(1200);
  // After 20 s every piece over 2 cm has come down; only fine pieces falling near their settling speed are in the air.
  const after = solver.fragments();
  for (let i = 0; i < after.length; i += FRAGMENT_WORDS) {
    const size = Math.cbrt((6 * after[i + 6]) / (Math.PI * 2600));
    if (after[i + 7] === 1) assert.ok(size < 0.02, `a ${size} m piece still flying`);
  }
  assert.throws(
    () =>
      new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new ExplosionSolver(), {
        charges: [{ ...charge, ejecta: { mu: 2 } }],
      }),
    coded,
  );
});

test("the thrown rock's blanket falls with range as Sonder et al.'s measured ejecta deposits do", () => {
  // Sonder et al. 2022 (Figure 5): ejecta collected in boxes 2.5 to 13.5 m from their 90 g charges 0.3 m down in loose
  // fill; the mass per area falls as r^-3.7, r^-3.3 and r^-3.8 (pads 1 and 2), r^-3.5 and r^-3.1 (pad 3) and r^-2.9
  // (pad 4), leaving out the two directions their jets dominate (exponential). Nothing here was set from them.
  const measured = [3.7, 3.3, 3.8, 3.5, 3.1, 2.9];
  const mean = measured.reduce((a, b) => a + b, 0) / measured.length;
  const spread = Math.sqrt(measured.reduce((a, x) => a + (x - mean) ** 2, 0) / (measured.length - 1));
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, {
    charges: [{ position: [0, -0.3, 0], energy: 4.37e5, depth: 0.3, ejecta: { pieces: 20000, mu: 0.4 } }],
    soil: { density: 1800 },
  });
  world.advance(600);
  const f = solver.fragments();
  const edges = [2.5, 3.5, 5, 7, 10, 13.5];
  const mass = new Array(edges.length - 1).fill(0);
  for (let i = 0; i < f.length; i += FRAGMENT_WORDS) {
    assert.equal(f[i + 7], 2, 'every piece has landed');
    const r = Math.hypot(f[i], f[i + 2]);
    for (let b = 0; b < mass.length; b++) if (r >= edges[b] && r < edges[b + 1]) mass[b] += f[i + 6];
  }
  // The log-log slope of mass per area against range over their boxes' span.
  const points = mass.map((m, b) => [
    Math.log(Math.sqrt(edges[b] * edges[b + 1])),
    Math.log(m / (Math.PI * (edges[b + 1] ** 2 - edges[b] ** 2))),
  ]);
  const mx = points.reduce((a, p) => a + p[0], 0) / points.length,
    my = points.reduce((a, p) => a + p[1], 0) / points.length;
  const slope =
    points.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / points.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
  // One blast against the measured blasts' scatter: within two of their standard deviations of their mean.
  assert.ok(Math.abs(-slope - mean) < 2 * spread, `blanket falls as r^${slope}, measured ${mean} +/- ${spread}`);
});
