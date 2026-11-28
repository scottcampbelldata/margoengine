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

test("the fragment masses follow Mott's distribution: sqrt(m) is exponentially distributed", () => {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, { charges: [{ position: [0, 1, 0], mass: 10, case: { mass: 20, fragments: 2000 } }] });
  const f = solver.fragments();
  const roots = [];
  for (let i = 0; i < f.length; i += 2 * FRAGMENT_WORDS) roots.push(Math.sqrt(f[i + 6]));
  roots.sort((a, b) => a - b);
  const mean = roots.reduce((a, b) => a + b, 0) / roots.length;
  // Kolmogorov-Smirnov distance to the exponential of the same mean; 1000 draws: 1.63 / sqrt(1000) at the 1 % level.
  let ks = 0;
  roots.forEach((x, i) => {
    const cdf = 1 - Math.exp(-x / mean);
    ks = Math.max(ks, Math.abs(cdf - i / roots.length), Math.abs(cdf - (i + 1) / roots.length));
  });
  assert.ok(ks < 1.63 / Math.sqrt(roots.length), `KS distance ${ks}`);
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

test("a buried charge throws its crater's rock at Roth's speed, in Stagg's sizes, from the crater's mouth", async () => {
  const { energyBudget, EXPLOSIVES, rockThrowSpeed, ROCK_UNIFORMITY } = await import('../../dist/explosive.js');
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
  const speed = rockThrowSpeed(EXPLOSIVES.tnt.gurney, 100 / budget.craterMass, 'limestone');
  assert.ok(speed > 0);
  const sizes = [];
  for (let i = 0; i < f.length; i += FRAGMENT_WORDS) {
    const v = Math.hypot(f[i + 3], f[i + 4], f[i + 5]);
    assert.ok(Math.abs(v - speed) < 1e-9 * speed, `launch ${v} against ${speed}`);
    const elevation = Math.asin(f[i + 4] / v);
    assert.ok(elevation >= Math.PI / 6 - 1e-9 && elevation <= Math.PI / 3 + 1e-9);
    assert.ok(Math.abs(f[i + 1]) < 1e-12, 'from the ground surface');
    assert.ok(Math.hypot(f[i], f[i + 2]) <= budget.craterRadius + 1e-9, 'inside the crater mouth');
    sizes.push(Math.cbrt((6 * f[i + 6]) / (Math.PI * 2600)));
  }
  // Sizes drawn as Rosin-Rammler of Stagg's uniformity about 0.26 of the depth: Kolmogorov-Smirnov at the 1 % level.
  sizes.sort((a, b) => a - b);
  const xc = 0.26 * 2;
  let ks = 0;
  sizes.forEach((x, i) => {
    const cdf = 1 - Math.exp(-((x / xc) ** ROCK_UNIFORMITY));
    ks = Math.max(ks, Math.abs(cdf - i / sizes.length), Math.abs(cdf - (i + 1) / sizes.length));
  });
  assert.ok(ks < 1.63 / Math.sqrt(sizes.length), `KS ${ks}`);
  world.advance(1200);
  // After 20 s (a 65 m/s throw at up to 60 degrees flies about 12 s) every piece over 2 cm has come down; only fine pieces
  // falling near their settling speed are still in the air.
  const after = solver.fragments();
  for (let i = 0; i < after.length; i += FRAGMENT_WORDS) {
    const size = Math.cbrt((6 * after[i + 6]) / (Math.PI * 2600));
    if (after[i + 7] === 1) assert.ok(size < 0.02, `a ${size} m piece still flying`);
  }
});
