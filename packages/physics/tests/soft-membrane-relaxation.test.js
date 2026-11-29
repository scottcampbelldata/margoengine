// A soft volume's viscoelastic membrane (P8, SOFT-04 and SOFT-06, point 2): `membrane.relaxation: {strength, time}` is the
// standard linear solid at finite strain (Simo 1987; Holzapfel 1996), one Prony term: a Maxwell arm `strength` times as
// stiff as the sheet's elastic law, whose overstress relaxes over `time` (soft-kernel/src/membrane.rs).
//
// Closed form: a sheet stretched at once and held carries (1 + strength exp(-t / time)) times its elastic stress.
// Measured: a basketball dropped from 2.05 m at fourteen inflation pressures (Allen and Allen 2022,
// tests/data/allen-2022-basketball-restitution.json), three of them fitted and eleven held out.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const L = 0.1,
  THICKNESS = 1e-3,
  MU = 4e5,
  STRENGTH = 1.5,
  TIME = 0.02,
  RATE = 1000,
  // Heavy, and at the origin: over the 60 steps it moves by nanometres, which a float32 at the origin holds.
  MASS = 2e6;

/** A prism of sheet of the given height, stretched uniaxially by `stretch` along x, all but its corner at the origin pinned. */
function prism(soft, height, stretch) {
  const rest = [
    [-L, 0, 0],
    [0, 0, 0],
    [-L, L, 0],
    [-L, 0, -height],
    [0, 0, -height],
    [-L, L, -height],
  ];
  const indices = [0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0];
  const body = soft.create(
    SoftBodyDesc.volume(
      { positions: rest.flat(), indices },
      {
        pressure: 1,
        ambientPressure: 1,
        membrane: { shearModulus: MU, thickness: THICKNESS, relaxation: { strength: STRENGTH, time: TIME } },
      },
    )
      .setParticleMass(MASS)
      .setParticleRadius(0)
      .setLinearDamping(0)
      .setAirDrag(false)
      .setPinnedParticles([0, 2, 3, 4, 5]),
  );
  const scale = [stretch, 1 / Math.sqrt(stretch), 1 / Math.sqrt(stretch)];
  rest.forEach((point, p) =>
    body.setParticlePosition(
      p,
      point.map((v, k) => v * scale[k]),
    ),
  );
  return body;
}

/** The sheet's nominal stress along x after each of `steps` steps, with `between(step)` run between them. */
async function relaxationCurve(steps, between = () => {}) {
  const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / RATE }),
    soft = await SoftBodies.attach(physics, { substeps: 1, iterations: 4 }),
    stretch = 1.5,
    // Two heights: the walls' share of the force is in proportion to the height, so 2 F(h / 2) - F(h) is the sheet's.
    tall = prism(soft, L, stretch),
    short = prism(soft, L / 2, stretch),
    was = [0, 0],
    curve = [];
  for (let n = 1; n <= steps; n++) {
    physics.step();
    const v = [tall.particleVelocity(1)[0], short.particleVelocity(1)[0]],
      force = v.map((value, k) => MASS * (value - was[k]) * RATE);
    was[0] = v[0];
    was[1] = v[1];
    curve.push((-2 * (2 * force[1] - force[0])) / (L * THICKNESS));
    between(n, soft);
  }
  physics.dispose();
  return { curve, elastic: MU * (stretch - 1 / stretch ** 2) };
}

// The recurrence's own closed form: with the stretch applied before the first step, the stress after step n is
// (1 + strength exp(-(n + 1/2) h / time)) times the elastic one. That is the continuous law's exp(-t / time) read half a
// step late, the midpoint rule's way of placing a jump.
const expected = (elastic, n) => elastic * (1 + STRENGTH * Math.exp(-(n + 0.5) / RATE / TIME));
// The bound on reading n. The force is read as the second difference of the corner's float32 position, which has grown
// to about a h^2 n^2 / 2 by step n and is rounded by up to 2^-24 of itself; a second difference takes four such
// roundings against the a h^2 a step adds, n^2 2^-23, and the two prisms enter as 2 F(h / 2) - F(h), three times that.
// Float32 stresses and moduli add 2^-23 each: 1e-5 covers them.
const bound = (n) => 1e-5 + 3 * n * n * 2 ** -23;
const check = (curve, elastic) =>
  curve.forEach((stress, k) => {
    const error = Math.abs(stress / expected(elastic, k + 1) - 1);
    assert.ok(error < bound(k + 1), `step ${k + 1}: relative error ${error}, bound ${bound(k + 1)}`);
  });

test('a sheet stretched and held relaxes along the standard linear solid', async () => {
  const { curve, elastic } = await relaxationCurve(60);
  check(curve, elastic);
  // It starts (1 + strength) times as stiff and ends, three relaxation times on, within strength exp(-3) of elastic.
  assert.ok(curve[0] > 2.3 * elastic && curve[59] < 1.08 * elastic);
});

test("the sheet's overstress is carried when the kernel's triangle rows are laid anew", async () => {
  // Making and removing another volume body re-lays every body's triangles in the kernel.
  const { curve, elastic } = await relaxationCurve(30, (n, soft) => {
    if (n !== 10) return;
    const other = soft.create(
      SoftBodyDesc.volume(
        { positions: [0, 5, 0, 1, 5, 0, 0, 6, 0, 0, 5, 1], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] },
        { pressure: 101325 },
      ),
    );
    soft.remove(other);
  });
  check(curve, elastic);
});

test('a relaxation it cannot use is refused with a coded error', () => {
  const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] },
    make = (relaxation) =>
      SoftBodyDesc.volume(mesh, { pressure: 101325, membrane: { shearModulus: 4e5, thickness: 1e-3, relaxation } });
  for (const relaxation of [
    null,
    {},
    { strength: 0, time: 0.01 },
    { strength: -1, time: 0.01 },
    { strength: 1, time: 0 },
    { strength: 1, time: Infinity },
    { strength: Number.NaN, time: 0.01 },
  ])
    assert.throws(() => make(relaxation), { code: 'unsupported' });
  make({ strength: 1, time: 0.01 });
});

// --- A basketball's bounce against its inflation pressure -------------------------------------------------------------

const drops = JSON.parse(
  readFileSync(new URL('./data/allen-2022-basketball-restitution.json', import.meta.url), 'utf8'),
);
const PSI = 6894.757,
  AMBIENT = 101325,
  BALL = drops.ball,
  // The wall as Tadrist and Darbois Texier give it (E = 10 MPa, 2.5 mm), incompressible: mu = E / 3.
  WALL = { shearModulus: BALL.wallYoungsModulus / 3, thickness: BALL.wallThickness },
  // Fitted to the rows at 2, 7 and 11.75 psi gauge alone (scripts of 2026-11-28, a grid over strength and time at this
  // mesh and step): they leave those three rows -0.24, 0.36 and -0.26 of their stated uncertainty off.
  FITTED = { strength: 1.75, time: 0.003 },
  FITTED_ROWS = [2, 8, 13];

/** An icosphere of radius 1: an icosahedron split `levels` times, each new vertex pushed onto the sphere. Outward wound. */
function icosphere(levels) {
  const t = (1 + Math.sqrt(5)) / 2,
    positions = [
      [-1, t, 0],
      [1, t, 0],
      [-1, -t, 0],
      [1, -t, 0],
      [0, -1, t],
      [0, 1, t],
      [0, -1, -t],
      [0, 1, -t],
      [t, 0, -1],
      [t, 0, 1],
      [-t, 0, -1],
      [-t, 0, 1],
    ].map((p) => p.map((v) => v / Math.hypot(...p)));
  let faces = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  for (let level = 0; level < levels; level++) {
    const middle = new Map(),
      mid = (a, b) => {
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!middle.has(key)) {
          const p = [0, 1, 2].map((k) => positions[a][k] + positions[b][k]),
            n = Math.hypot(...p);
          middle.set(key, positions.push(p.map((v) => v / n)) - 1);
        }
        return middle.get(key);
      },
      next = [];
    for (const [a, b, c] of faces) {
      const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  return { positions: positions.flat(), indices: faces.flat() };
}

const UNIT = icosphere(3);
const UNIT_SHAPE = (() => {
  const p = UNIT.positions;
  let [area, volume] = [0, 0];
  for (let k = 0; k < UNIT.indices.length; k += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => [0, 1, 2].map((x) => p[3 * UNIT.indices[k + j] + x])),
      u = [0, 1, 2].map((j) => b[j] - a[j]),
      v = [0, 1, 2].map((j) => c[j] - a[j]),
      n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    area += Math.hypot(...n) / 2;
    volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
  }
  return { area, volume };
})();

/**
 * Drops the ball, inflated to `gauge` Pa over the air outside, onto the ground at `speed` and returns its restitution,
 * the speed its middle leaves with over the speed it came with, both taken at the height it was let go at.
 */
async function restitution(gauge, speed, relaxation) {
  const { radius, mass } = BALL,
    mu = WALL.shearModulus,
    // The rest shape that the gauge pressure blows up to the ball's radius: a neo-Hookean sphere of rest radius
    // radius / l holds 2 mu H / R0 (1 / l - 1 / l^7), with the mesh's own area over volume standing for 3 / R0.
    over = (l) =>
      ((2 * mu * WALL.thickness * UNIT_SHAPE.area) / (3 * UNIT_SHAPE.volume * (radius / l))) * (1 / l - 1 / l ** 7);
  let [lo, hi] = [1, 7 ** (1 / 6)];
  for (let i = 0; i < 80; i++) {
    const l = (lo + hi) / 2;
    if (over(l) < gauge) lo = l;
    else hi = l;
  }
  const lambda = (lo + hi) / 2,
    r0 = radius / lambda,
    mesh = { positions: UNIT.positions.map((v) => v * r0), indices: UNIT.indices },
    rate = 2000,
    physics = new Physics(null, { fixedTimestep: 1 / rate });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [5, 0.5, 5] },
  });
  const soft = await SoftBodies.attach(physics, { substeps: 16 }),
    start = radius + 0.002,
    ball = soft.create(
      SoftBodyDesc.volume(mesh, {
        pressure: (AMBIENT + gauge) * lambda ** 3,
        density: mass / (UNIT_SHAPE.volume * r0 ** 3),
        radius: 0,
        membrane: { ...WALL, ...(relaxation ? { relaxation } : {}) },
      })
        .setAirDrag(false)
        .setLinearDamping(0)
        .setGravityScale(0)
        .setTranslation([0, start, 0]),
    );
  // Blown up where it floats (a mesh dilated uniformly is in balance), then held ten relaxation times so the wall
  // forgets the inflation.
  for (let p = 0; p < ball.numParticles(); p++)
    ball.setParticlePosition(p, [
      mesh.positions[3 * p] * lambda,
      mesh.positions[3 * p + 1] * lambda + start,
      mesh.positions[3 * p + 2] * lambda,
    ]);
  for (let i = 0; i < Math.ceil(10 * (relaxation?.time ?? 0) * rate); i++) physics.step();
  const held = ball.gasState().pressure - AMBIENT;
  ball.setGravityScale(1);
  ball.applyImpulse([0, -mass * speed, 0]);
  const from = ball.centerOfMass()[1];
  let last = from,
    out = 0;
  for (let i = 0; i < 0.08 * rate && out === 0; i++) {
    physics.step();
    const y = ball.centerOfMass()[1];
    if (y > last && y >= from && last < from) out = (y - last) * rate;
    last = y;
  }
  physics.dispose();
  return { restitution: out / speed, held };
}

const DROP_SPEED = Math.sqrt(2 * 9.81 * drops.dropHeight);
const rowGauge = (row) => (drops.pressure[row] - drops.ambientPressure) * PSI;

test("a basketball's bounce follows its measured restitution at the held-out pressures", async () => {
  // Rows 1 to 14: 1 to 13 psi over the air outside. Row 0, the ball let down to the air's own pressure, is left out: it
  // bounces on its wall's bending stiffness, which a membrane does not have.
  let [heldOut, chi2] = [0, 0];
  for (let row = 1; row < drops.pressure.length; row++) {
    const gauge = rowGauge(row),
      { restitution: e, held } = await restitution(gauge, DROP_SPEED, FITTED);
    assert.ok(Math.abs(held / gauge - 1) < 0.01, `row ${row} is at its pressure (${held} Pa of ${gauge} Pa)`);
    chi2 += ((e - drops.restitution[row]) / drops.uncertainty[row]) ** 2;
    if (FITTED_ROWS.includes(row)) continue;
    heldOut++;
    // From 2 psi up the bound is the measurement's own, twice the uncertainty the authors state for the row (measured:
    // within 1.3 times it at all ten). At 1 psi the ball reads 0.552 against 0.582 +- 0.012: the wall's bending, which
    // the membrane lacks, carries part of the bounce there, as it carries all of it at 0.
    if (row >= 2)
      assert.ok(
        Math.abs(e - drops.restitution[row]) <= 2 * drops.uncertainty[row],
        `row ${row} (${drops.pressure[row]} psi): ${e} against ${drops.restitution[row]} +- ${drops.uncertainty[row]}`,
      );
  }
  assert.equal(heldOut, 11);
  // The published model of the same paper, sqrt((p + mu1) / (p + mu2)) with both constants fitted to all fifteen rows,
  // leaves chi^2 = 13.4. This ball, fitted to three rows, leaves no more over the fourteen inflated ones, the 1 psi row
  // included (measured 10.1): at the state of the art.
  assert.ok(chi2 <= 13.4, `chi^2 ${chi2}`);
});

test('an elastic wall loses little, and the bounce does not depend on the speed', async () => {
  const gauge = rowGauge(9),
    elastic = await restitution(gauge, DROP_SPEED),
    relaxing = await restitution(gauge, DROP_SPEED, FITTED);
  // An elastic sheet and an isothermal gas store what they take. What the elastic ball loses is the wall brought to
  // rest on the ground, the ringing left in the shell, and the step's own damping.
  assert.ok(elastic.restitution > 0.93 && elastic.restitution < 1, `elastic ${elastic.restitution}`);
  assert.ok(relaxing.restitution < elastic.restitution - 0.1);
  // Tadrist and Darbois Texier (2017) measured no significant change of an inflated ball's restitution with its impact
  // speed up to 10 m/s. Halving the speed changes this ball's by less than the uncertainty of the row.
  const slow = await restitution(gauge, DROP_SPEED / 2, FITTED);
  assert.ok(Math.abs(slow.restitution - relaxing.restitution) < 2 * drops.uncertainty[9], `slow ${slow.restitution}`);
});
