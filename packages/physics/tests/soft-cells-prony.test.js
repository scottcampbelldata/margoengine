// A soft volume's cells with a Prony series for their relaxing arm (P8, SOFT-04 and SOFT-06, point 2).
//
// `CellMaterial.relaxation` takes an array of {strength, time}: the Prony series of Simo (1987, eq. 3.11) in the form of
// Holzapfel (1996), every term relaxing the same isochoric stress, so a cell stretched at once and held carries
// (1 + sum strength_i exp(-t / time_i)) times its elastic tension. The first term stays in the cells' own columns and
// the rest go in the kernel's Prony rows, so a single term, alone or in an array, steps bit for bit as before the series.
//
// The probe is soft-cells-network.test.js's: one unit tetrahedron, stretched with its volume kept and three corners
// pinned, the force on the free corner read from the speed it gains.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const ONE_TERM_HASH = 3243719785;

const RATE = 1000,
  STEPS = 60,
  HELD = [1.3, 1, 1 / 1.3],
  HEAVY = 1e7,
  REST = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  ARM = { strength: 1.5, time: 0.02 },
  SERIES = [
    { strength: 1.5, time: 0.02 },
    { strength: 4, time: 0.002 },
    { strength: 0.6, time: 0.2 },
  ];
const base = (extra) =>
  Object.assign(new CellMaterial(), { youngsModulus: 1e6, poissonRatio: 0.45, deformationDamping: 0, ...extra });

async function rig() {
  const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / RATE });
  const soft = await SoftBodies.attach(physics, { substeps: 1, iterations: 4 });
  const cell = (material, axis = 0, mass = HEAVY) => {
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
        point.map((value, j) => (value - REST[free][j]) * HELD[j]),
      ),
    );
    return body;
  };
  return { physics, soft, cell };
}

/** The force along `axis` on the free corner over each of `steps` steps, from the speed it gains. */
function forces(r, body, steps, between, axis = 0) {
  const out = [];
  let last = 0;
  for (let n = 0; n < steps; n++) {
    between?.(n);
    r.soft.stepOnce(1 / RATE);
    const speed = body.particleVelocity(axis + 1)[axis];
    out.push(HEAVY * (speed - last) * RATE);
    last = speed;
  }
  return out;
}

/** The held cell's tension: the force along the stretch less the third axis's, which takes off the free pressure. */
async function tensions(material, steps) {
  const run = async (axis) => {
    const r = await rig(),
      out = forces(r, r.cell(material, axis), steps, undefined, axis);
    r.physics.dispose();
    return out;
  };
  const [along, across] = [await run(0), await run(2)];
  return along.map((force, n) => force - (HELD[2] / HELD[0]) * across[n]);
}

test('one Prony term, alone or in an array, steps bit for bit as the arm did before the series', async () => {
  const runs = [];
  for (const relaxation of [ARM, [ARM]]) {
    const r = await rig(),
      body = r.cell(base({ relaxation }));
    runs.push({ forces: forces(r, body, STEPS), hash: r.soft.hash() });
    // One term needs no Prony rows, so its state layout is the arm's own columns.
    assert.ok(!r.soft.stateColumns().some(([name]) => name === 'cell.prony'));
    r.physics.dispose();
  }
  assert.deepEqual(runs[1], runs[0]);
  // The hash of the same run on the kernel before the Prony rows (9e7c592db9).
  assert.equal(runs[0].hash, ONE_TERM_HASH);
});

test('a cell held under a Prony series relaxes along the sum of its terms', async () => {
  const elastic = (await tensions(base({}), 1))[0],
    relaxing = await tensions(base({ relaxation: SERIES }), STEPS);
  assert.ok(Math.abs(elastic) > 1e3, `the held cell pulls (${elastic} N)`);
  relaxing.forEach((force, n) => {
    // Each term's own recurrence, as the one-term test in soft-cells-network.test.js: advanced with the stretch on half
    // a step early and read at the step's end, step n carries exp(-(n + 3/2) h / time_i) of term i's overstress.
    const expected =
        elastic * (1 + SERIES.reduce((sum, t) => sum + t.strength * Math.exp(-(n + 1.5) / RATE / t.time), 0)),
      // As there: float32 speeds, n^2 2^-23 on two of them, and the arm's float32 stresses, now one per term.
      bound = 1e-5 * SERIES.length + 3 * (n + 1) ** 2 * 2 ** -23;
    assert.ok(
      Math.abs(force / expected - 1) <= bound,
      `step ${n}: ${force} N against ${expected} N (off by ${force / expected - 1}, bound ${bound})`,
    );
  });
});

test("a Prony series's overstress is carried when the rows are laid anew, and replays after a snapshot", async () => {
  const material = base({ relaxation: SERIES });
  const plain = await rig(),
    straight = forces(plain, plain.cell(material), 30);
  // The same cell behind another body's rows; that body is removed part way, which lays the cell's rows anew.
  const moved = await rig(),
    other = moved.cell(base({}), 0, 1),
    shifted = forces(moved, moved.cell(material), 30, (n) => {
      if (n === 12) moved.soft.remove(other);
    });
  assert.deepEqual(shifted, straight);
  // A snapshot taken mid-relaxation holds every term: restored into a fresh world, the rest of the run is the same.
  const first = await rig(),
    body = first.cell(material);
  forces(first, body, 10);
  const saved = first.soft.stateColumns().map(([name, view]) => [name, view.slice()]);
  assert.ok(saved.some(([name]) => name === 'cell.prony'));
  const rest = forces(first, body, 20);
  const second = await rig(),
    again = second.cell(material),
    target = new Map(second.soft.stateColumns());
  for (const [name, view] of saved) target.get(name).set(view);
  assert.deepEqual(forces(second, again, 20).slice(1), rest.slice(1));
  for (const r of [plain, moved, first, second]) r.physics.dispose();
});

test('a Prony series the cells cannot hold is refused with a coded error', () => {
  const cells = (relaxation) => new SoftBodyDesc(REST).setCells([0, 1, 2, 3], base({ relaxation }));
  const many = Array.from({ length: 17 }, (_, k) => ({ strength: 0.1, time: 10 ** (k / 4 - 3) }));
  for (const relaxation of [[], many, [ARM, { strength: 0, time: 1 }], [ARM, { strength: 1, time: Number.NaN }]])
    assert.throws(() => cells(relaxation), { code: 'state' }, JSON.stringify(relaxation));
  assert.doesNotThrow(() => cells(many.slice(1)));
});
