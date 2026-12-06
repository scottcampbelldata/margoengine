// Soft volumes at the ends of their documented ranges (P8, SOFT-04 and SOFT-06, point 5): no NaN, no energy gain, no
// blow-up. Each body starts at its rest shape, at rest or thrown at the ground, so it holds no elastic or gas energy to
// give; gravity is the only force that works on it and the ground pushes without moving, so its kinetic plus potential
// energy can only fall. Bound: at every step that sum stays at or under what it started with, and every particle stays
// finite and above the floor's far side.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

/** A UV sphere, wound counter-clockwise seen from outside, with a seam and poles for `volume` to weld. */
const sphereGeometry = (r, w, h) => {
  const positions = [],
    indices = [];
  for (let iy = 0; iy <= h; iy++)
    for (let ix = 0; ix <= w; ix++) {
      const phi = (2 * Math.PI * ix) / w,
        theta = (Math.PI * iy) / h;
      positions.push(-r * Math.cos(phi) * Math.sin(theta), r * Math.cos(theta), r * Math.sin(phi) * Math.sin(theta));
    }
  const at = (ix, iy) => iy * (w + 1) + ix;
  for (let iy = 0; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const [a, b, c, d] = [at(ix + 1, iy), at(ix, iy), at(ix, iy + 1), at(ix + 1, iy + 1)];
      if (iy !== 0) indices.push(a, b, d);
      if (iy !== h - 1) indices.push(b, c, d);
    }
  return { positions, indices };
};

const G = 9.81;

/** Drops a body made by `make` from 1 m above the floor at `speed` downward and checks its energy and state each step. */
async function drop(label, make, speed, steps = 360) {
  const physics = new Physics(null);
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [10, 0.5, 10] },
  });
  const soft = await SoftBodies.attach(physics),
    desc = make().setTranslation([0, 1.5, 0]),
    body = soft.create(desc),
    n = body.numParticles(),
    masses = desc.resolvedMasses();
  assert.equal(masses.length, n, `${label}: a mass per particle`);
  for (let i = 0; i < n; i++) body.setParticleVelocity(i, [0, -speed, 0]);
  const energy = () => {
    const x = body.particlePositions(),
      v = body.particleVelocities();
    let sum = 0;
    for (let i = 0; i < n; i++)
      sum += masses[i] * (0.5 * (v[3 * i] ** 2 + v[3 * i + 1] ** 2 + v[3 * i + 2] ** 2) + G * x[3 * i + 1]);
    return sum;
  };
  const start = energy();
  for (let step = 0; step < steps; step++) {
    physics.step();
    const x = body.particlePositions();
    assert.ok(x.every(Number.isFinite), `${label}: finite at step ${step}`);
    assert.ok(
      Math.min(...x.filter((_, i) => i % 3 === 1)) > -1,
      `${label}: still above the floor's far side at step ${step}`,
    );
    const now = energy();
    assert.ok(now <= start, `${label}: energy ${now} J past the ${start} J it started with at step ${step}`);
  }
  physics.dispose();
}

const ball = () => sphereGeometry(0.4, 16, 12);

test('a surface soft volume gains no energy at the ends of its stiffness, damping and speed', async () => {
  for (const [label, options, speed] of [
    ['floppy, undamped', { stiffness: 0.5, damping: 0 }, 0],
    ['stiff, undamped', { stiffness: 2000, damping: 0 }, 0],
    ['heavily damped', { stiffness: 50, damping: 50 }, 0],
    ['sealed gas at the air', { pressure: 101325 }, 0],
    ['thrown at 20 m/s', {}, 20],
    ['dense and thrown at 20 m/s', { density: 5000 }, 20],
  ])
    await drop(`surface, ${label}`, () => SoftBodyDesc.volume(ball(), options), speed);
});

test('a cells soft volume gains no energy from a soft gel to a hard rubber, nearly incompressible, and thrown', async () => {
  const cells = (youngsModulus, poissonRatio) =>
    Object.assign(new CellMaterial(), { youngsModulus, poissonRatio, density: 1100 });
  for (const [label, material, speed] of [
    ['10 kPa gel', cells(1e4, 0.3), 0],
    ['100 MPa rubber', cells(1e8, 0.3), 0],
    ['Poisson 0.49', cells(1e6, 0.49), 0],
    ['thrown at 20 m/s', cells(1e6, 0.3), 20],
  ])
    await drop(`cells, ${label}`, () => SoftBodyDesc.volume(ball(), { tier: 'cells', material }), speed, 240);
});

// KB-SOFT-STIFFMODE1: a forward Gauss-Seidel sweep of stiff edges left a mode whose violation the next piece's prediction
// carried back as a velocity and grew: an undamped surface ball of 2000 Hz edges gained 2.2 times its internal kinetic energy
// a step in free flight at 2 passes, 2.3 at 1. The edges now sweep forward and backward in pairs each piece (soft-kernel
// world.rs, `pass_head`). Bound: with no damping and nothing touching it, the ball's kinetic energy about its centre of mass
// can only come from rounding. In its frame (frame.rs) a particle within 0.5 m of the centre holds its position to 2^-25 m,
// so the velocity a piece reads from its move, (x - px) / h, is off by at most q = 2^-25 / h, and each piece adds at most
// half the mass times q^2 to that energy: over 240 pieces of 1/480 s, 6.3e-6 J for this 257 kg ball. The growing mode
// passed that bound at step 7 at 2 passes and near step 12 at 1.
test('a stiff undamped surface ball holds no growing internal mode in free flight at 1, 2 and 3 passes (KB-SOFT-STIFFMODE1)', async () => {
  for (const iterations of [1, 2, 3]) {
    const physics = new Physics(null),
      soft = await SoftBodies.attach(physics, { iterations }),
      desc = SoftBodyDesc.volume(ball(), { stiffness: 2000, damping: 0 }).setTranslation([0, 1.5, 0]),
      body = soft.create(desc),
      n = body.numParticles(),
      masses = desc.resolvedMasses(),
      mass = masses.reduce((s, m) => s + m, 0),
      h = 1 / 60 / 8,
      quantum = 2 ** -25 / h;
    for (let step = 1; step <= 30; step++) {
      physics.step();
      const v = body.particleVelocities(),
        mean = [0, 1, 2].map((k) => masses.reduce((s, m, i) => s + m * v[3 * i + k], 0) / mass);
      let internal = 0;
      for (let i = 0; i < n; i++)
        for (let k = 0; k < 3; k++) internal += 0.5 * masses[i] * (v[3 * i + k] - mean[k]) ** 2;
      const bound = 8 * step * 0.5 * mass * quantum ** 2;
      assert.ok(
        internal <= bound,
        `${iterations} passes: ${internal} J about the centre at step ${step}, past ${bound} J`,
      );
    }
    physics.dispose();
  }
});
