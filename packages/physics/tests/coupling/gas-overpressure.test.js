// A gas body in the air's pressure field (SOFT-06 point 4: soft.ts `SoftBodies.overpressure`, `airPressure`). The field's
// area-weighted mean over the body's faces is added to the gas's ambient pressure, and each face's departure from it pushes
// the face, so over the closed surface the body takes the field's whole load, -sum p A n. The reading is one-way: the
// blast's field (FIRE-04, explosive/blast-solver.ts `pressureAt`) is closed form and takes no reaction (docs/limits.md).
import assert from 'node:assert/strict';
import test from 'node:test';
import { BlastSolver, ExplosionSolver } from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { SoftBodies, SoftBodyDesc, SoftBodyMaterial } from '../../dist/soft.js';
import { PhysicsWorld, RigidSolver, SoftSolver } from '../../dist/world.js';

await Physics.load();

async function balloon({ dt = 1 / 60, center = [0, 1, 0], ambientPressure } = {}) {
  const physics = new Physics(null, { fixedTimestep: dt, gravity: [0, 0, 0] });
  const soft = await SoftBodies.attach(physics);
  const material = new SoftBodyMaterial();
  material.edgeSoftness = { naturalFrequency: 4, dampingRatio: 1 };
  material.bendSoftness = { naturalFrequency: 2, dampingRatio: 1 };
  const shell = soft.create(
    SoftBodyDesc.sphere(center, 0.5, { detail: 2 })
      .setParticleMass(0.01)
      .setGravityScale(0)
      .setLinearDamping(0)
      .setAirDrag(false)
      .setMaterial(material)
      .setGasPressure({ pressure: 102_000, ...(ambientPressure === undefined ? {} : { ambientPressure }) }),
  );
  return { physics, soft, shell };
}

function momentum(body) {
  const v = body.particleVelocities(),
    m = body.masses,
    p = [0, 0, 0];
  for (let i = 0; i < m.length; i++) for (let a = 0; a < 3; a++) p[a] += m[i] * v[3 * i + a];
  return p;
}

test('a uniform overpressure field is the same as a fixed ambient pressure that much higher, bit for bit', async () => {
  const field = await balloon(),
    fixed = await balloon({ ambientPressure: 121_325 });
  field.soft.overpressure = () => 20_000;
  const start = field.shell.gasState().volume;
  for (let k = 0; k < 30; k++) {
    field.physics.step();
    fixed.physics.step();
  }
  assert.deepEqual(field.shell.particlePositions(), fixed.shell.particlePositions());
  assert.deepEqual(field.shell.gasState(), fixed.shell.gasState());
  assert.ok(fixed.shell.gasState().volume < start, 'squeezed by the higher ambient');
  // Without the field the gas's ambient pressure is its own again.
  field.soft.overpressure = null;
  field.physics.step();
  assert.equal(field.shell.gasState().ambientPressure, 101_325);
});

test('a linear pressure field gives the body its whole load, -grad p V, and nothing else', async () => {
  // p = 40 x Pa: over the closed faceted surface sum p A n = 40 V x, exact for each flat face with p at its middle, and the
  // uniform part, added to the gas's ambient pressure, sums to no force. So the body's momentum is -40 sum V_k dt along x.
  const dt = 1 / 60,
    { physics, soft, shell } = await balloon({ dt });
  soft.overpressure = { pressureAt: ([x]) => 40 * x };
  let impulse = 0;
  for (let k = 0; k < 20; k++) {
    impulse -= 40 * shell.surfaceVolume() * dt;
    physics.step();
  }
  const p = momentum(shell);
  // The particles' velocities and the per-particle accelerations are f32 columns: 2^-24 relative a write, a few hundred
  // writes summed over 20 steps of the kernel's pieces and passes, so 1e-5 of the impulse.
  assert.ok(Math.abs(p[0] / impulse - 1) < 1e-5, `momentum ${p[0]} N s against the field's impulse ${impulse} N s`);
  assert.ok(Math.abs(p[1]) < 1e-5 * Math.abs(impulse) && Math.abs(p[2]) < 1e-5 * Math.abs(impulse));
  // Its work: the field's force, constant along x while the volume holds, accelerates the centre of mass as it would a
  // point of the body's mass, so the kinetic energy of the mean motion is the impulse's, P^2 / (2 M).
  const total = shell.mass(),
    v = shell.particleVelocities();
  let kinetic = 0;
  for (let i = 0; i < shell.masses.length; i++) kinetic += 0.5 * shell.masses[i] * v[3 * i] ** 2;
  assert.ok(kinetic >= ((p[0] * p[0]) / (2 * total)) * (1 - 1e-5), 'no less than the mean motion carries');
  // Uniform along y and z, the field pulls the body only along x; the gas's ambient reads the field's mean on its faces.
  assert.ok(Math.abs(shell.gasState().ambientPressure - 101_325) < 40 * 1.5, 'the mean within the ball');
});

test('a balloon near a charge reads the blast, is squeezed as the shock passes and pushed away from it', async () => {
  // A 1 kg TNT charge at the origin at 0.05 s and a 0.5 m balloon 4 m away, stepped at 7680 Hz (a framework rate) so the shock's few
  // milliseconds span many steps (the field is read at each step's middle).
  const dt = 1 / 7680,
    { physics, soft, shell } = await balloon({ dt, center: [4, 0, 0] });
  const source = new ExplosionSolver('charge'),
    blast = new BlastSolver(source.explosionsField),
    world = new PhysicsWorld({ rate: { num: 7680, den: 1 }, gravity: [0, 0, 0] })
      .add(new RigidSolver(), { physics })
      .add(new SoftSolver(), { soft })
      .add(source, { charges: [{ position: [0, 0, 0], time: 0.05, mass: 1 }] })
      .add(blast, { physics })
      .couple(['soft', 'rigid'], 'staggered');
  soft.overpressure = blast;
  const start = shell.gasState().volume;
  let least = start,
    worst = 0,
    read = 0,
    before = 0;
  for (let k = 0; k < 800; k++) {
    // What the field gives the faces at the step's middle, from where they start it.
    const x = shell.particlePositions(),
      list = shell.triangles(),
      time = (k + 0.5) * dt;
    let sum = 0,
      area = 0;
    for (let t = 0; t < list.length; t += 3) {
      const [a, b, c] = [list[t], list[t + 1], list[t + 2]].map((i) => [x[3 * i], x[3 * i + 1], x[3 * i + 2]]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
        twice = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
      sum +=
        twice * blast.pressureAt([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3], time);
      area += twice;
    }
    world.advance(k + 1);
    const state = shell.gasState();
    // The ambient is an f32 column: within one of its units in the last place at 1.4e5 Pa (2^-6 Pa).
    worst = Math.max(worst, Math.abs(state.ambientPressure - (101_325 + sum / area)));
    if (sum > 0) read++;
    least = Math.min(least, state.volume);
    // Before the charge goes off the field is zero; only the shell's own f32 sweeps move its momentum, by 0.1 uN s.
    if (time < 0.05) before = Math.hypot(...momentum(shell));
  }
  assert.ok(worst <= 2 ** -6, `the gas's ambient is the blast's mean on its faces (worst ${worst} Pa)`);
  assert.ok(read > 10, 'the shock was over the balloon for many steps');
  assert.ok(least < start, `squeezed: ${least} m^3 from ${start}`);
  const p = momentum(shell);
  assert.ok(p[0] > 1e4 * before, `pushed away: ${p} N s, ${before} before the charge`);
  assert.ok(Math.abs(p[1]) < 1e-3 * p[0] && Math.abs(p[2]) < 1e-3 * p[0], `along the line from the charge: ${p}`);
});
