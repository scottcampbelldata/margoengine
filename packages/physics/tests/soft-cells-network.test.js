// A soft volume's cells as a chain network with a relaxing arm (P8, SOFT-04 and SOFT-06, point 2).
//
// `CellMaterial.network` makes vertex-block cells the nonaffine network of Davidson and Goulbourne (J. Mech. Phys.
// Solids 61, 2013), the law `membrane.network` gives a sheet. Its three constants are fitted to Treloar's (1944)
// uniaxial test alone (tests/treloar-network-fit.js), and his equibiaxial and pure-shear tests are held out: the
// kernel's own cell, stretched as each test stretched its sample, must give the measured nominal stress within the 95%
// prediction interval of the uniaxial fit.
//
// `CellMaterial.relaxation: {strength, time}` is the standard linear solid at finite strain (Simo 1987; Holzapfel
// 1996): a cell stretched at once and held carries (1 + strength exp(-t / time)) times its elastic stress.
//
// The kernel is probed on one unit tetrahedron, stretched with its volume kept and three corners pinned. The free
// corner sits at the origin, where a float32 holds its small move to seven figures, and what it gains in speed over a
// step is the force on it: the corner along axis k carries -P_kk / 6, P the nominal stress and 1 / 6 the cell's rest
// volume. The pressure a kept volume leaves free is taken off with the stress through the third axis.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../dist/soft.js';
import { fitUniaxial, measured, nominal, predictionInterval } from './treloar-network-fit.js';

await Physics.load();

const fit = fitUniaxial();
const shearModulus = fit.gc * (1 / 3 + (2 * fit.lm ** 2) / (3 * (fit.lm ** 2 - 1))) + fit.ge;
const POISSON = 0.45;
const base = (extra) =>
  Object.assign(new CellMaterial(), {
    youngsModulus: 2 * (1 + POISSON) * shearModulus,
    poissonRatio: POISSON,
    deformationDamping: 0,
    ...extra,
  });
const NETWORK = { lockingStretch: fit.lm, entanglement: fit.ge / shearModulus };
const REST = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

async function rig(rate) {
  const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / rate });
  const soft = await SoftBodies.attach(physics, { substeps: 1, iterations: 4 });
  /** A unit cell of `material` stretched to `stretch`, the corner along `axis` free at the origin and `mass` kg. */
  const cell = (material, stretch, axis, mass) => {
    const free = axis + 1,
      body = soft.create(
        new SoftBodyDesc(REST)
          .setCells([0, 1, 2, 3], material)
          .setSolver('vertex-block')
          .setParticleMass(mass)
          .setParticleRadius(0)
          .setLinearDamping(0)
          .setPinnedParticles([0, 1, 2, 3].filter((particle) => particle !== free)),
      );
    REST.forEach((point, p) =>
      body.setParticlePosition(
        p,
        point.map((value, j) => (value - REST[free][j]) * stretch[j]),
      ),
    );
    return body;
  };
  /** The nominal stress along `axis` after one step from rest. */
  const stress = (material, stretch, axis) => {
    const mass = 2e4,
      body = cell(material, stretch, axis, mass);
    soft.stepOnce(1 / rate);
    const value = -6 * mass * body.particleVelocity(axis + 1)[axis] * rate;
    soft.remove(body);
    return value;
  };
  /** That stress with none through the third axis: the kept volume's free pressure taken off. */
  const tension = (material, stretch) =>
    stress(material, stretch, 0) - (stretch[2] / stretch[0]) * stress(material, stretch, 2);
  return { physics, soft, cell, tension, rate };
}

test("the kernel's network cell gives Treloar's held-out equibiaxial and pure-shear stresses", async () => {
  const coarse = await rig(3840),
    fine = await rig(7680),
    material = base({ network: NETWORK }),
    interval = predictionInterval(fit);
  let held = 0,
    tightest = 0;
  for (const mode of ['uniaxial', 'equibiaxial', 'pureShear']) {
    for (const [stretch, reading] of measured(mode)) {
      const whole = coarse.tension(material, stretch),
        half = fine.tension(material, stretch),
        // The step's own error is O(h^2) (the corner starts at rest), so two rates take its leading term off.
        estimate = (4 * half - whole) / 3,
        exact = nominal(fit, stretch),
        // What is left: the remainder of that extrapolation, and float32 rest shapes, positions and moduli (2^-23 each,
        // which the law's slope near its lock amplifies about twenty times, on two readings): 2e-5 of the stress.
        numerical = Math.abs(half - whole) / 3 + 2e-5 * Math.abs(exact);
      assert.ok(
        Math.abs(estimate - exact) <= numerical,
        `${mode} at ${stretch[0]}: the kernel ${estimate} Pa, the law ${exact} Pa, bound ${numerical} Pa`,
      );
      const allowance = interval(stretch, reading) + numerical;
      assert.ok(
        Math.abs(estimate - reading) <= allowance,
        `${mode} at ${stretch[0]}: the kernel ${estimate} Pa, Treloar ${reading} Pa, allowance ${allowance} Pa`,
      );
      if (mode !== 'uniaxial') {
        held++;
        tightest = Math.max(tightest, Math.abs(estimate - reading) / allowance);
      }
    }
  }
  assert.equal(held, 26);
  assert.ok(tightest <= 1);
  coarse.physics.dispose();
  fine.physics.dispose();
});

// --- The relaxing arm ---------------------------------------------------------------------------------------------------

const ARM = { strength: 1.5, time: 0.02 },
  RATE = 1000,
  STEPS = 60,
  HELD = [1.3, 1, 1 / 1.3],
  // Heavy enough that the corner moves a micrometre over the run: the strain it adds is a millionth.
  HEAVY = 1e7;

/** The force along `axis` on the free corner over each of `steps` steps, from the speed it gains. */
function forces(r, body, steps, between, axis = 0) {
  const out = [];
  let last = 0;
  for (let n = 0; n < steps; n++) {
    between?.(n);
    r.soft.stepOnce(1 / r.rate);
    const speed = body.particleVelocity(axis + 1)[axis];
    out.push(HEAVY * (speed - last) * r.rate);
    last = speed;
  }
  return out;
}

/**
 * The tension of a `material` cell held at `stretch` over each of `steps` steps: the corner force along the first axis
 * less the third axis's times stretch[2] / stretch[0], which takes off a pressure (any stress along C^-1) as `tension`
 * does. The arm (Simo 1987) carries only the isochoric stress, so it is the tension that relaxes.
 */
async function tensions(material, stretch, steps) {
  const run = async (axis) => {
    const r = await rig(RATE),
      out = forces(r, r.cell(material, stretch, axis, HEAVY), steps, undefined, axis);
    r.physics.dispose();
    return out;
  };
  const [along, across] = [await run(0), await run(2)];
  return along.map((force, n) => force - (stretch[2] / stretch[0]) * across[n]);
}

for (const [label, law] of [
  ['neo-Hookean', {}],
  ['network', { network: NETWORK }],
]) {
  test(`a ${label} cell stretched and held relaxes along the standard linear solid`, async () => {
    const elastic = (await tensions(base(law), HELD, 1))[0],
      relaxing = await tensions(base({ ...law, relaxation: ARM }), HELD, STEPS);
    assert.ok(Math.abs(elastic) > 1e3, `the held cell pulls (${elastic} N)`);
    relaxing.forEach((force, n) => {
      // The recurrence's own closed form: the overstress is first advanced with the stretch already on, half a step
      // early, and each step's stress is read at its end, so step n (from 0) carries exp(-(n + 3/2) h / time) of it.
      const expected = elastic * (1 + ARM.strength * Math.exp(-(n + 1.5) / RATE / ARM.time)),
        // The speed is read off float32 positions that have grown to about a h^2 n^2 / 2, each rounded by 2^-24 of
        // itself, against the a h^2 a step adds: n^2 2^-23, on two speeds. The corner's own move and the float32
        // stresses of the arm (2^-23 on each of three) add 1e-5.
        bound = 1e-5 + 3 * (n + 1) ** 2 * 2 ** -23;
      assert.ok(
        Math.abs(force / expected - 1) <= bound,
        `step ${n}: ${force} N against ${expected} N (off by ${force / expected - 1}, bound ${bound})`,
      );
    });
    // It starts (1 + strength) times as stiff and ends, three relaxation times on, within strength exp(-3) of elastic.
    assert.ok(relaxing[0] / elastic > 1 + 0.9 * ARM.strength);
    assert.ok(relaxing[STEPS - 1] / elastic < 1 + ARM.strength * Math.exp(-3));
  });

  // The arm relaxes the isochoric stress only and keeps the bulk elastic (Simo 1987): a cell squeezed in volume alone,
  // with no change of shape, carries its elastic pressure and no overstress. An arm on the whole stress would stiffen
  // the bulk too, (1 + strength) times at once and up to some 300 times for a glassy rubber.
  test(`a relaxing ${label} cell squeezed in volume alone carries its elastic pressure only`, async () => {
    const squeeze = [0.97, 0.97, 0.97],
      // A hundred times heavier than the relaxing test's corner, so the shear its own move makes, which the glassy arm
      // takes 300 times over, stays below a millionth of the pressure.
      mass = 100 * HEAVY,
      r = await rig(RATE),
      elastic = forces(r, r.cell(base(law), squeeze, 0, mass), 1)[0],
      relaxing = forces(r, r.cell(base({ ...law, relaxation: { strength: 300, time: 0.02 } }), squeeze, 0, mass), 10);
    assert.ok(Math.abs(elastic) > 10, `the squeezed cell pushes (${(elastic * mass) / HEAVY} N)`);
    relaxing.forEach((force, n) => {
      // As the relaxing test's: float32 speeds and the corner's own move; the arm's state is a float32 zero here.
      const bound = 1e-5 + 3 * (n + 1) ** 2 * 2 ** -23;
      assert.ok(Math.abs(force / elastic - 1) <= bound, `step ${n}: ${force} N against ${elastic} N, bound ${bound}`);
    });
    r.physics.dispose();
  });
}

test("a cell's overstress is carried when the kernel's rows are laid anew, and replays after a snapshot", async () => {
  const material = base({ network: NETWORK, relaxation: ARM });
  const plain = await rig(RATE),
    straight = forces(plain, plain.cell(material, HELD, 0, HEAVY), 30);
  // The same cell behind another body's rows; that body is removed part way, which lays the cell's rows anew.
  const moved = await rig(RATE),
    other = moved.cell(base({}), [1, 1, 1], 0, 1),
    shifted = forces(moved, moved.cell(material, HELD, 0, HEAVY), 30, (n) => {
      if (n === 12) moved.soft.remove(other);
    });
  assert.deepEqual(shifted, straight);
  // A snapshot taken mid-relaxation holds the arm: restored into a fresh world, the rest of the run is the same.
  const first = await rig(RATE),
    body = first.cell(material, HELD, 0, HEAVY);
  forces(first, body, 10);
  const saved = first.soft.stateColumns().map(([name, view]) => [name, view.slice()]);
  assert.ok(saved.some(([name]) => name === 'cell.rx2'));
  const rest = forces(first, body, 20);
  const second = await rig(RATE),
    again = second.cell(material, HELD, 0, HEAVY),
    target = new Map(second.soft.stateColumns());
  for (const [name, view] of saved) target.get(name).set(view);
  assert.deepEqual(forces(second, again, 20).slice(1), rest.slice(1));
  // A world with no relaxing cell keeps the state layout it had.
  const bare = await rig(RATE);
  bare.cell(base({ network: NETWORK }), HELD, 0, HEAVY);
  assert.ok(!bare.soft.stateColumns().some(([name]) => /^cell.rx/.test(name)));
  for (const r of [plain, moved, first, second, bare]) r.physics.dispose();
});

test('an inverted relaxing network cell comes back finite', async () => {
  const r = await rig(60),
    body = r.soft.create(
      new SoftBodyDesc(REST)
        .setCells([0, 1, 2, 3], base({ network: NETWORK, relaxation: ARM }))
        .setSolver('vertex-block')
        .setPinnedParticles([0, 1, 2])
        .setParticleRadius(0)
        .setParticleMass(20)
        .setLinearDamping(2),
    );
  body.setParticlePosition(3, [0.2, 0.08, -0.5]);
  for (let n = 0; n < 120; n++) r.soft.stepOnce(1 / 60);
  assert.ok(body.particlePosition(3).every(Number.isFinite));
  assert.ok(body.particlePosition(3)[2] > 0, `the corner is back through its base (${body.particlePosition(3)})`);
  r.physics.dispose();
});

test('a network or a relaxation the cells cannot use is refused with a coded error', async () => {
  const cells = (material) => new SoftBodyDesc(REST).setCells([0, 1, 2, 3], material);
  for (const network of [
    { lockingStretch: 1 },
    { lockingStretch: Infinity },
    { lockingStretch: 5, entanglement: 1 },
    { lockingStretch: 5, entanglement: -0.1 },
  ])
    assert.throws(() => cells(base({ network })), { code: 'state' }, JSON.stringify(network));
  for (const relaxation of [
    { strength: 0, time: 0.01 },
    { strength: -1, time: 0.01 },
    { strength: 1, time: 0 },
    { strength: 1, time: Infinity },
    { strength: Number.NaN, time: 0.01 },
  ])
    assert.throws(() => cells(base({ relaxation })), { code: 'state' }, JSON.stringify(relaxation));
  // Not with a rubber curve as well, with plastic flow, or on another solver.
  assert.throws(() => cells(base({ network: NETWORK, rubber: { lockingStretch: 4 } })), { code: 'state' });
  assert.throws(() => cells(base({ network: NETWORK, yieldStrain: 0.1 })), { code: 'state' });
  assert.throws(() => cells(base({ relaxation: ARM, yieldStrain: 0.1 })), { code: 'state' });
  const r = await rig(60);
  for (const extra of [{ network: NETWORK }, { relaxation: ARM }]) {
    assert.throws(() => r.soft.create(cells(base(extra))), { code: 'state' });
    const body = r.soft.create(cells(base(extra)).setSolver('vertex-block'));
    assert.throws(() => body.setSolver('projective'), { code: 'state' });
    assert.equal(body.solver, 'vertex-block');
  }
  r.physics.dispose();
});
