// A soft volume's network membrane against Treloar's measured rubber (P8, SOFT-04 and SOFT-06, point 2).
//
// `membrane.network` makes the sheet the nonaffine network of Davidson and Goulbourne (J. Mech. Phys. Solids 61, 2013):
// W = Gc [I1 / 6 - lm^2 ln(3 lm^2 - I1)] + Ge sum (lambda_i + 1 / lambda_i). Its three constants are fitted here to
// Treloar's (1944) uniaxial test alone (tests/data/treloar-1944.json), and his equibiaxial and pure-shear tests are held
// out: the kernel's own sheet, stretched as each test stretched its sample, must give the measured nominal stress within
// the 95% prediction interval of the uniaxial fit.
//
// The kernel is probed on a thin prism of sheet. Its six particles are placed by the test's deformation (stretches l1, l2
// and thickness 1 / (l1 l2), so the gas it holds keeps its volume and pushes on nothing), five are pinned, and the free
// one's velocity after one step is the force on it. On the right triangle a, b, c with legs L the nodal force at b is
// -(L / 2) H (P11, P21), P the nominal stress, so P11 = -2 F_x / (L H). The prism's walls add a force in proportion to
// its height; two heights take it off exactly. The free corner is heavy (200 kg) and sits at the origin, so it moves
// by nanometres, which a float32 at the origin holds to seven figures.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const data = JSON.parse(readFileSync(new URL('./data/treloar-1944.json', import.meta.url), 'utf8'));
const MPA = 1e6;
const MODES = {
  uniaxial: (l) => [l, 1 / Math.sqrt(l), 1 / Math.sqrt(l)],
  equibiaxial: (l) => [l, l, 1 / (l * l)],
  pureShear: (l) => [l, 1, 1 / l],
};
/** The measured points of a mode past the unloaded one: [stretches, nominal stress in Pa]. */
const measured = (mode) => data[mode].stretch.slice(1).map((l, k) => [MODES[mode](l), data[mode].stress[k + 1] * MPA]);

// The law's nominal stress along the first axis with none through the thickness, as Gc times one term and Ge times
// another: sigma_1 - sigma_3 = 2 W1 (l1^2 - l3^2) + l1 g'(l1) - l3 g'(l3), W1 = dW/dI1 and g = Ge (l + 1 / l).
function basis(lm, [a, , c]) {
  const [a2, c2] = [a * a, c * c],
    b2 = 1 / (a2 * c2),
    gap = 3 * lm * lm - (a2 + b2 + c2);
  if (!(gap > 0)) return null;
  const slope = (l) => 1 - 1 / (l * l);
  return [(2 * (1 / 6 + (lm * lm) / gap) * (a2 - c2)) / a, (a * slope(a) - c * slope(c)) / a];
}
const nominal = ({ gc, ge, lm }, stretch) => {
  const terms = basis(lm, stretch);
  return gc * terms[0] + ge * terms[1];
};

// The fit: for each locking stretch on a grid of 0.01 the two moduli are a linear least-squares problem. A residual is
// weighed by its reading plus the first load Treloar recorded in the fitted test, so the small loads, read off to two
// figures, do not rule the fit.
const FLOOR = data.uniaxial.stress[1] * MPA;
const weigh = (reading) => reading + FLOOR;
function fitUniaxial() {
  const rows = measured('uniaxial');
  let best = null;
  for (let step = 430; step <= 900; step++) {
    const lm = step / 100,
      terms = rows.map(([stretch]) => basis(lm, stretch));
    if (terms.some((t) => t === null)) continue;
    let [s11, s12, s22, r1, r2] = [0, 0, 0, 0, 0];
    rows.forEach(([, reading], k) => {
      const w = 1 / weigh(reading) ** 2,
        [p, q] = terms[k];
      s11 += w * p * p;
      s12 += w * p * q;
      s22 += w * q * q;
      r1 += w * p * reading;
      r2 += w * q * reading;
    });
    const det = s11 * s22 - s12 * s12,
      gc = (r1 * s22 - r2 * s12) / det,
      ge = (r2 * s11 - r1 * s12) / det;
    if (!(gc > 0 && ge >= 0)) continue;
    const sse = rows.reduce(
      (sum, [, reading], k) => sum + ((gc * terms[k][0] + ge * terms[k][1] - reading) / weigh(reading)) ** 2,
      0,
    );
    if (!best || sse < best.sse) best = { gc, ge, lm, sse };
  }
  return best;
}

// The 95% prediction interval of a new reading: t sqrt(s^2 (1 + j^T (J^T J)^-1 j)), with J the weighed sensitivities of
// the 13 fitted readings to (Gc, Ge, lm), j those of the new one, s^2 the residual variance at 13 - 3 degrees of freedom
// and t(0.975, 10) = 2.228. A mode that leans on a constant the uniaxial test fixes poorly has the wider interval.
const STUDENT_T = 2.228;
function predictionInterval(fit) {
  const sensitivity = (stretch, reading) => {
    const terms = basis(fit.lm, stretch),
      e = 1e-5,
      slope = (nominal({ ...fit, lm: fit.lm + e }, stretch) - nominal({ ...fit, lm: fit.lm - e }, stretch)) / (2 * e);
    return [terms[0], terms[1], slope].map((v) => v / weigh(reading));
  };
  const a = [0, 1, 2].map(() => [0, 0, 0]);
  for (const [stretch, reading] of measured('uniaxial')) {
    const j = sensitivity(stretch, reading);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) a[r][c] += j[r] * j[c];
  }
  const minor = (r, c) => {
    const [r0, r1] = [0, 1, 2].filter((k) => k !== r),
      [c0, c1] = [0, 1, 2].filter((k) => k !== c);
    return a[r0][c0] * a[r1][c1] - a[r0][c1] * a[r1][c0];
  };
  const det = a[0][0] * minor(0, 0) - a[0][1] * minor(0, 1) + a[0][2] * minor(0, 2),
    inverse = [0, 1, 2].map((r) => [0, 1, 2].map((c) => (((r + c) % 2 ? -1 : 1) * minor(c, r)) / det)),
    variance = fit.sse / (13 - 3);
  return (stretch, reading) => {
    const j = sensitivity(stretch, reading);
    let leverage = 0;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) leverage += j[r] * inverse[r][c] * j[c];
    return STUDENT_T * Math.sqrt(variance * (1 + leverage)) * weigh(reading);
  };
}

const fit = fitUniaxial();
/** The fit as `membrane` options: the small-strain shear modulus is Gc (1 / 3 + 2 lm^2 / (3 (lm^2 - 1))) + Ge. */
const THICKNESS = 1e-3;
const shearModulus = fit.gc * (1 / 3 + (2 * fit.lm ** 2) / (3 * (fit.lm ** 2 - 1))) + fit.ge;
const membrane = {
  shearModulus,
  thickness: THICKNESS,
  network: { lockingStretch: fit.lm, entanglement: fit.ge / shearModulus },
};

const L = 0.1,
  MASS = 200;

/** A world of one step a call, at `rate` steps a second, with no gravity. */
async function prober(rate) {
  const physics = new Physics(null, {
    gravity: [0, 0, 0],
    fixedTimestep: 1 / rate,
  });
  const soft = await SoftBodies.attach(physics, { substeps: 1, iterations: 4 });
  /** The force along x on the free corner of a prism of the given height stretched by `stretch`. */
  const force = (stretch, height) => {
    // The free corner b is at the origin, where a float32 holds its small move exactly enough.
    const rest = [
      [-L, 0, 0],
      [0, 0, 0],
      [-L, L, 0],
      [-L, 0, -height],
      [0, 0, -height],
      [-L, L, -height],
    ];
    // Top, bottom, and the three walls, each wound to face out.
    const indices = [0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0];
    const body = soft.create(
      SoftBodyDesc.volume({ positions: rest.flat(), indices }, { pressure: 1, ambientPressure: 1, membrane })
        .setParticleMass(MASS)
        .setParticleRadius(0)
        .setLinearDamping(0)
        .setAirDrag(false)
        .setPinnedParticles([0, 2, 3, 4, 5]),
    );
    rest.forEach((point, p) =>
      body.setParticlePosition(
        p,
        point.map((v, k) => v * stretch[k]),
      ),
    );
    physics.step();
    const fx = MASS * body.particleVelocity(1)[0] * rate;
    soft.remove(body);
    return fx;
  };
  // Two heights: the walls' share is in proportion to the height, so 2 F(h / 2) - F(h) is the sheet's alone.
  const stress = (stretch) => (-2 * (2 * force(stretch, L / 2) - force(stretch, L))) / (L * THICKNESS);
  return { stress, physics };
}

test('the uniaxial fit leaves residuals the law can be trusted by', () => {
  // Measured: lm 4.93, Gc 0.221 MPa, Ge 0.144 MPa, a residual deviation of 3.2% of (reading + first load).
  assert.ok(fit.lm > 4.3 && fit.lm < 9, `the locking stretch is inside its grid (${fit.lm})`);
  const deviation = Math.sqrt(fit.sse / 10);
  assert.ok(deviation < 0.05, `residual deviation ${deviation}`);
  // The neo-Hookean sheet, fitted the same way, misses the stiffening: its deviation is several times the network's.
  const rows = measured('uniaxial');
  let [top, bottom] = [0, 0];
  for (const [[l], reading] of rows) {
    const shape = l - 1 / (l * l),
      w = 1 / weigh(reading) ** 2;
    top += w * shape * reading;
    bottom += w * shape * shape;
  }
  const mu = top / bottom,
    plain = Math.sqrt(
      rows.reduce((sum, [[l], reading]) => sum + ((mu * (l - 1 / (l * l)) - reading) / weigh(reading)) ** 2, 0) / 12,
    );
  assert.ok(plain > 4 * deviation, `neo-Hookean ${plain} against the network's ${deviation}`);
});

test("the kernel's network sheet gives Treloar's held-out equibiaxial and pure-shear stresses", async () => {
  const coarse = await prober(3840),
    fine = await prober(7680),
    interval = predictionInterval(fit);
  let held = 0,
    tightest = 0;
  for (const mode of ['uniaxial', 'equibiaxial', 'pureShear']) {
    for (const [stretch, reading] of measured(mode)) {
      const whole = coarse.stress(stretch),
        half = fine.stress(stretch),
        // The step's own error is O(h^2) (the corner starts at rest), so two rates take its leading term off.
        estimate = (4 * half - whole) / 3,
        exact = nominal(fit, stretch),
        // What is left: the remainder of that extrapolation, and float32 rest shapes and moduli (2^-23 each, which the
        // law's slope near its lock amplifies about twenty times): 1e-5 of the stress.
        numerical = Math.abs(half - whole) / 3 + 1e-5 * Math.abs(exact);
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
  // Measured: the tightest held-out point, equibiaxial at a stretch of 2.5, uses 99.9% of its interval (the law reads
  // 11.7% of reading plus first load high there); pure shear uses at most 43%.
  assert.ok(tightest <= 1);
  coarse.physics.dispose();
  fine.physics.dispose();
});

/** A closed ball: an octahedron split `levels` times, each new vertex pushed onto the sphere. Outward wound. */
function ball(radius, levels) {
  const positions = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  let faces = [
    [0, 2, 4],
    [2, 1, 4],
    [1, 3, 4],
    [3, 0, 4],
    [2, 0, 5],
    [1, 2, 5],
    [3, 1, 5],
    [0, 3, 5],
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
  return {
    positions: positions.flat().map((v) => v * radius),
    indices: faces.flat(),
  };
}

const corner = (p, i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
function areaAndVolume({ positions: p, indices }) {
  let [area, volume] = [0, 0];
  for (let k = 0; k < indices.length; k += 3) {
    const [a, b, c] = [corner(p, indices[k]), corner(p, indices[k + 1]), corner(p, indices[k + 2])],
      u = [0, 1, 2].map((j) => b[j] - a[j]),
      v = [0, 1, 2].map((j) => c[j] - a[j]),
      n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    area += Math.hypot(...n) / 2;
    volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
  }
  return { area, volume };
}

const AMBIENT = 101325;

test('a network balloon blown to three times its radius holds the pressure of the closed form', async () => {
  // A sphere of rest radius R stretched by l all round stores 4 pi R^2 psi(l) and holds 4/3 pi R^3 l^3, so its
  // overpressure is psi'(l) / (R l^2) = 2 H P(l) / (R l^2), P the law's equibiaxial nominal stress; the mesh's own
  // area over volume stands for 3 / R, as a mesh dilated uniformly is this closed form exactly.
  const mesh = ball(0.1, 3),
    { area, volume } = areaAndVolume(mesh),
    lambda = 3,
    overpressure = (l) => (2 * THICKNESS * nominal(fit, MODES.equibiaxial(l)) * area) / (3 * volume * l * l),
    physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / 120 }),
    soft = await SoftBodies.attach(physics),
    // The fill that holds it at lambda: p V0 = (ambient + overpressure) V0 lambda^3.
    fill = (AMBIENT + overpressure(lambda)) * lambda ** 3,
    body = soft.create(
      SoftBodyDesc.volume(mesh, { pressure: fill, density: 50, membrane }).setAirDrag(false).setLinearDamping(20),
    );
  for (let i = 0; i < 600; i++) physics.step();
  const state = body.gasState(),
    stretch = Math.cbrt(state.volume / volume);
  // The bounds of the neo-Hookean ball (soft-membrane.test.js): the passes' convergence and float32 positions leave the
  // stretch within 1e-4 and the pressure held within 1e-3 of the closed form at the stretch it settled at.
  assert.ok(Math.abs(stretch - lambda) < 1e-4, `stretch ${stretch}`);
  const held = state.pressure - AMBIENT;
  assert.ok(Math.abs(held / overpressure(stretch) - 1) < 1e-3, `held ${held} Pa against ${overpressure(stretch)} Pa`);
  // A neo-Hookean sheet of the same modulus holds less by here (measured: 2496 Pa against the network's 3055 Pa).
  const plain = ((2 * shearModulus * THICKNESS * area) / (3 * volume)) * (1 / stretch - 1 / stretch ** 7);
  assert.ok(held > plain, `network ${held} Pa, neo-Hookean ${plain} Pa`);
  physics.dispose();
});

test('a network balloon thrown past its lock comes back finite, and replays after a snapshot', async () => {
  const { PhysicsWorld, RigidSolver, SoftSolver } = await import('../dist/world.js');
  async function thrown() {
    const mesh = ball(0.1, 2),
      physics = new Physics(null, {
        gravity: [0, 0, 0],
        fixedTimestep: 1 / 120,
      }),
      soft = await SoftBodies.attach(physics),
      world = new PhysicsWorld({
        rate: { num: 120, den: 1 },
        gravity: [0, 0, 0],
      })
        .add(new RigidSolver(), { physics })
        .add(new SoftSolver(), { soft })
        .couple(['soft', 'rigid'], 'staggered'),
      body = soft.create(
        SoftBodyDesc.volume(mesh, {
          pressure: 1.2 * AMBIENT,
          density: 50,
          membrane,
        })
          .setAirDrag(false)
          .setLinearDamping(5),
      );
    // Ten times the radius: I1 = 200, far past 3 lm^2 = 73.
    for (let p = 0; p < body.numParticles(); p++)
      body.setParticlePosition(
        p,
        corner(mesh.positions, p).map((v) => 10 * v),
      );
    return { world, physics, body, mesh };
  }
  const first = await thrown(),
    snapshot = first.world.takeSnapshot();
  first.world.advance(240);
  const radius = Math.hypot(...first.body.particlePosition(0));
  assert.ok(Number.isFinite(radius) && radius < 0.5, `radius ${radius} m`);
  const second = await thrown();
  second.world.restoreSnapshot(snapshot.bytes);
  second.world.advance(240);
  assert.equal(second.world.hash(), first.world.hash());
  first.physics.dispose();
  second.physics.dispose();
});

test('a network it cannot use is refused with a coded error', () => {
  const mesh = ball(0.1, 1),
    make = (network, extra = {}) =>
      SoftBodyDesc.volume(mesh, {
        pressure: AMBIENT,
        membrane: { shearModulus: 4e5, thickness: 1e-3, ...extra, network },
      });
  for (const network of [
    null,
    {},
    { lockingStretch: 1 },
    { lockingStretch: Infinity },
    { lockingStretch: 5, entanglement: 1 },
    { lockingStretch: 5, entanglement: -0.1 },
  ])
    assert.throws(() => make(network), { code: 'unsupported' });
  // A burst stretch the network cannot reach: 9^2 + 2 / 9 is past 0.99 x 3 x 5^2.
  assert.throws(() => make({ lockingStretch: 5 }, { burstStretch: 9 }), {
    code: 'unsupported',
  });
  make({ lockingStretch: 5, entanglement: 0.4 }, { burstStretch: 6 });
});

/** A UV sphere, w segments round and h down, wound to face out (a vertex per segment at each pole, a seam where it wraps). */
function uvSphere(r, w, h) {
  const positions = [],
    indices = [],
    at = (ix, iy) => iy * (w + 1) + ix;
  for (let iy = 0; iy <= h; iy++)
    for (let ix = 0; ix <= w; ix++) {
      const phi = (2 * Math.PI * ix) / w,
        theta = (Math.PI * iy) / h;
      positions.push(-r * Math.cos(phi) * Math.sin(theta), r * Math.cos(theta), r * Math.sin(phi) * Math.sin(theta));
    }
  for (let iy = 0; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const [a, b, c, d] = [at(ix + 1, iy), at(ix, iy), at(ix, iy + 1), at(ix + 1, iy + 1)];
      if (iy !== 0) indices.push(a, b, d);
      if (iy !== h - 1) indices.push(b, c, d);
    }
  return { positions, indices };
}

test('a balloon let go at nine atmospheres stays a ball where it was', async () => {
  // Three faults met here. The rebound once carried the sheet through itself in one step's prediction, after which its
  // gas had no volume and no pass could move it: gasState threw from step 20 on (KB-SOFT-MEMBRANEIMPLODE1). A particle
  // solved alone against the whole pressure leapt out through its neighbours, leaving a tangle metres across with the
  // right signed volume (KB-SOFT-MEMBRANESPIKE1). And the passes left a net push in the body, so it flew off at 20 m/s
  // (KB-SOFT-MEMBRANEDRIFT1).
  for (const network of [undefined, membrane.network]) {
    const physics = new Physics(null, { gravity: [0, 0, 0] }),
      soft = await SoftBodies.attach(physics),
      mesh = uvSphere(0.1, 24, 16),
      body = soft.create(
        SoftBodyDesc.volume(mesh, {
          pressure: 900_000,
          membrane: { shearModulus: 371e3, thickness: 0.5e-3, network },
        }).setAirDrag(false),
      );
    for (let i = 0; i < 240; i++) {
      physics.step();
      assert.ok(body.gasState().volume > 0);
    }
    const state = body.gasState(),
      p = body.particlePositions(),
      n = p.length / 3,
      centre = [0, 1, 2].map((a) => p.reduce((sum, v, k) => (k % 3 === a ? sum + v : sum), 0) / n),
      round = Math.cbrt((3 * state.volume) / (4 * Math.PI));
    let farthest = 0;
    for (let k = 0; k < p.length; k += 3)
      farthest = Math.max(farthest, Math.hypot(p[k] - centre[0], p[k + 1] - centre[1], p[k + 2] - centre[2]));
    // A ball: no particle farther from the middle than 1.25 times the radius of a sphere of its volume (measured 1.02
    // to 1.07, the undamped shell still ringing; the tangle had 20 times). Nothing pushed it, so its middle stays within
    // a millimetre with the air's drag off (it was 18 m away). The sheet holds at most a few kPa, so the gas is within 10 kPa
    // of the air outside.
    assert.ok(farthest < 1.25 * round, `farthest ${farthest} m of a ball of ${round} m`);
    assert.ok(Math.hypot(...centre) < 1e-3, `centre ${centre}`);
    assert.ok(Math.abs(state.pressure - AMBIENT) < 10e3, `pressure ${state.pressure} Pa`);
    physics.dispose();
  }
});
