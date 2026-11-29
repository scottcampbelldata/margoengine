// The GPU cloth tied both ways to rigid bodies (SOFT-01 point 4, SOFT-01 <-> DYN-01), on its CPU twin (the same passes the
// GPU runs): `cloth.attach(i, body)` on a dynamic body solves the body inside the cloth's substeps with its own mass and
// inertia (Mueller et al. 2020), so momentum passes whole between cloth and body, a box hung from a strip hangs there
// without ringing, and the body's swing and turn move the cloth.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { GPUCloth } from '../dist/gpu-cloth.js';
import { SoftBodyDesc } from '../dist/soft.js';

await Physics.load();
await GPUCloth.load();

const G = 9.81;
const masses = new Map();

/** Each free particle's mass, place and velocity as the next substep starts from it (pinned particles left out). */
async function clothMotion(cloth, desc, dt) {
  const { state } = await cloth.snapshot();
  if (!masses.has(desc)) masses.set(desc, (await new GPUCloth(desc, { airDensity: 0 }).snapshot()).state);
  const free = masses.get(desc),
    N = cloth.count,
    out = [];
  for (let i = 0; i < N; i++) {
    if (free[i * 4 + 3] === 0) continue;
    const x = [0, 1, 2].map((k) => state[i * 4 + k]);
    // The stored velocity plus the last substep's corrections (the integrate's next velocity before damping).
    const v = [0, 1, 2].map((k) => state[(N + i) * 4 + k] + (state[i * 4 + k] - state[(2 * N + i) * 4 + k]) / dt);
    out.push({ m: 1 / free[i * 4 + 3], x, v });
  }
  return out;
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mat = (m, v) => [0, 1, 2].map((r) => m[3 * r] * v[0] + m[3 * r + 1] * v[1] + m[3 * r + 2] * v[2]);

/** The kinetic and potential energy of the cloth's free particles and of the box, J. */
async function systemEnergy(cloth, desc, dt, box, mass) {
  let e = 0;
  for (const { m, x, v } of await clothMotion(cloth, desc, dt))
    e += m * (0.5 * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) + G * x[1]);
  const v = box.linearVelocity,
    w = box.angularVelocity,
    spin = mat(box.effectiveAngularInertia, w);
  return (
    e +
    mass * (0.5 * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) + G * box.worldCenterOfMass[1]) +
    0.5 * (w[0] * spin[0] + w[1] * spin[1] + w[2] * spin[2])
  );
}

test('a tie to a free body passes momentum whole, and angular momentum to first order in the substep, with nothing outside', async () => {
  // No gravity anywhere. A 6 by 6 sheet moving sideways at 1 m/s, its corner particle tied to a still 2 kg box off the
  // box's centre: the cloth drags the box and turns it. The tie's impulse passes whole, so cloth and box keep their
  // momentum to float32 rounding: a particle's velocity from its places near 1 m rounds by 6e-8 m / dt, on its 2e-4 kg,
  // at random over 36 particles and 960 to 1920 substeps, about 4e-6 kg m/s, 5e-4 of the 0.0075 there is. Their angular momentum is kept as position based
  // dynamics keeps it: a correction dx made from a start moving at a relative velocity v leaves m dt v x dx, so the loss is
  // first order in the substep and halves when the substeps double (the cloth's own edges do the same).
  const run = async (substeps) => {
    const physics = new Physics(null);
    physics.gravity = [0, 0, 0];
    const box = physics.addBody(null, {
      position: [0.1, 1, 0],
      canSleep: false,
      colliders: { shape: 'box', halfExtents: [0.1, 0.05, 0.05], mass: 2 },
    });
    const dt = 1 / 60 / substeps;
    const desc = SoftBodyDesc.cloth([0.2, 1, 0], [0.05, 0, 0], [0, 0, 0.05], 6, 6);
    const cloth = new GPUCloth(desc, {
      physics,
      gravity: [0, 0, 0],
      airDensity: 0,
      damping: 0,
      substeps,
      tethers: false,
    });
    const s = await cloth.snapshot();
    for (let i = 0; i < cloth.count; i++) s.state[(cloth.count + i) * 4 + 2] = 1;
    cloth.restore(s);
    cloth.attach(0, box); // particle 0 at (0.2, 1, 0): the box's +x end, 0.1 m off its centre
    const total = async () => {
      const p = [0, 0, 0],
        l = [0, 0, 0];
      for (const { m, x, v } of await clothMotion(cloth, desc, dt)) {
        const xl = cross(x, v);
        for (let k = 0; k < 3; k++) {
          p[k] += m * v[k];
          l[k] += m * xl[k];
        }
      }
      const c = box.worldCenterOfMass,
        v = box.linearVelocity,
        spin = mat(box.effectiveAngularInertia, box.angularVelocity),
        orbit = cross(c, v);
      for (let k = 0; k < 3; k++) {
        p[k] += 2 * v[k];
        l[k] += 2 * orbit[k] + spin[k];
      }
      return { p, l };
    };
    const start = await total();
    for (let k = 0; k < 60; k++) {
      physics.step();
      cloth.step();
    }
    const out = { start, end: await total(), w: box.angularVelocity, v: box.linearVelocity };
    physics.dispose();
    return out;
  };
  const coarse = await run(16),
    fine = await run(32);
  for (const { start, end, w, v } of [coarse, fine]) {
    assert.ok(Math.abs(w[1]) > 0.1, `the off-centre tie turns the box: ${w}`);
    assert.ok(v[2] > 0.003, `and drags it: ${v}`);
    const p0 = Math.hypot(...start.p);
    for (let k = 0; k < 3; k++)
      assert.ok(Math.abs(end.p[k] - start.p[k]) <= 5e-4 * p0, `momentum ${end.p} against ${start.p}`);
  }
  const lost = ({ start, end }) => Math.hypot(...[0, 1, 2].map((k) => end.l[k] - start.l[k])) / Math.hypot(...start.l);
  const ratio = lost(fine) / lost(coarse);
  assert.ok(
    ratio > 0.4 && ratio < 0.6,
    `angular momentum lost ${lost(coarse)} at 16 substeps, ${lost(fine)} at 32 (ratio ${ratio})`,
  );
  assert.ok(lost(fine) < 0.02, `angular momentum lost ${lost(fine)} at 32 substeps`);
});

test('a box hung from a strip by ties both ways hangs there, the energy of cloth and box never rising; one way it falls', async () => {
  // A strip 0.4 m wide and 1 m long pinned along its top in the world, its bottom row tied to a 1 kg box under it, let go
  // at rest. The strip takes the box's weight and stretches up to its tethers' 1 %, the box dropping into it, so the
  // energy of cloth and box can only fall from where it started (the edges are rigid: they hold no energy). A body that
  // answered the cloth a frame late would ring and grow.
  const nu = 5,
    nv = 11,
    d = 0.1;
  const desc = SoftBodyDesc.cloth([0, 2, 0], [d, 0, 0], [0, -d, 0], nu, nv).setPinnedParticles(
    Array.from({ length: nu }, (_, i) => i * nv),
  );
  const run = async (twoWay) => {
    const physics = new Physics(null);
    const box = physics.addBody(null, {
      position: [0.2, 0.95, 0],
      canSleep: false,
      colliders: { shape: 'box', halfExtents: [0.2, 0.05, 0.05], mass: 1 },
    });
    const cloth = new GPUCloth(desc, { physics, airDensity: 0, damping: 2 });
    for (let i = 0; i < nu; i++) cloth.attach(i * nv + nv - 1, box, undefined, { twoWay });
    const dt = 1 / 60 / 30;
    const e0 = await systemEnergy(cloth, desc, dt, box, 1);
    let most = -Infinity;
    const peaks = [-Infinity];
    for (let k = 0; k < 240; k++) {
      physics.step();
      cloth.step();
      if (!twoWay) continue;
      const e = await systemEnergy(cloth, desc, dt, box, 1);
      most = Math.max(most, e);
      if (k % 60 === 0) peaks.push(-Infinity);
      peaks[peaks.length - 1] = Math.max(peaks[peaks.length - 1], e);
    }
    const out = {
      y: box.position[1],
      v: Math.hypot(...box.linearVelocity),
      w: Math.hypot(...box.angularVelocity),
      e0,
      most,
      peaks: peaks.slice(1),
    };
    physics.dispose();
    return out;
  };
  const held = await run(true);
  // The bottom row hangs within the tethers' 1 + slack of the strip's 1 m below the top pins, the box 0.05 m under it.
  assert.ok(held.y > 2 - 1.01 - 0.05 - 1e-3 && held.y < 0.95 + 1e-3, `the held box hangs at ${held.y}`);
  // float32 heights near 1 m round to 6e-8 m: on 1.1 kg that is 1e-6 J; the bound allows 100 times that.
  assert.ok(held.most <= held.e0 + 1e-4, `energy rose to ${held.most} J from ${held.e0} J`);
  // And it does not ring up: each second's most is no more than the second's before.
  for (let k = 1; k < held.peaks.length; k++)
    assert.ok(held.peaks[k] <= held.peaks[k - 1] + 1e-4, `the energy rang up: ${held.peaks}`);
  const dropped = await run(false);
  assert.ok(dropped.y < -10, `one way, the box falls away: ${dropped.y}`);
});

test('a swung box turns and swings the strip it hangs from, and the energy of cloth and box never rises', async () => {
  // A 2 kg box tied by one corner to the bottom of a hanging strip, let go turning and moving: the strip twists and swings
  // with it (the body moves the cloth), and with no damping the energy of the two only falls (the ties and edges are
  // rigid, so position based dynamics may only lose it).
  const physics = new Physics(null);
  const nu = 3,
    nv = 9,
    d = 0.05;
  const box = physics.addBody(null, {
    position: [0.15, 1.53, 0],
    linearVelocity: [0, 0, 1],
    angularVelocity: [0, 3, 0],
    canSleep: false,
    colliders: { shape: 'box', halfExtents: [0.15, 0.05, 0.05], mass: 2 },
  });
  const desc = SoftBodyDesc.cloth([0, 2, 0], [d, 0, 0], [0, -d, 0], nu, nv).setPinnedParticles(
    Array.from({ length: nu }, (_, i) => i * nv),
  );
  const cloth = new GPUCloth(desc, { physics, airDensity: 0, damping: 0 });
  cloth.attach(nv - 1, box, [0, 1.6, 0]); // the strip's bottom-left particle, on the box's top -x edge
  const dt = 1 / 60 / 30;
  const e0 = await systemEnergy(cloth, desc, dt, box, 2);
  let most = -Infinity;
  for (let k = 0; k < 120; k++) {
    physics.step();
    cloth.step();
    most = Math.max(most, await systemEnergy(cloth, desc, dt, box, 2));
  }
  const p = cloth.positions();
  // The strip's free bottom row moved off its plane z = 0 with the box.
  assert.ok(Math.abs(p[3 * (2 * nv - 1) + 2]) > 0.01, `the strip swung with the box: z ${p[3 * (2 * nv - 1) + 2]}`);
  assert.ok(most <= e0 + 1e-4, `the energy rose to ${most} J from ${e0} J`);
  physics.dispose();
});

test('ties both ways step to the same bits on 1 and 4 threads, and again after a restore', async () => {
  // The ties pass runs on one thread in pin order, so the threads change nothing; a restore clears the ties' corrections,
  // so the same body pose and cloth state step the same again.
  const run = async (threads) => {
    await GPUCloth.load(undefined, { threads });
    const physics = new Physics(null);
    const box = physics.addBody(null, {
      position: [0.15, 1.53, 0],
      angularVelocity: [0, 2, 0],
      canSleep: false,
      colliders: { shape: 'box', halfExtents: [0.15, 0.05, 0.05], mass: 2 },
    });
    const desc = SoftBodyDesc.cloth([0, 2, 0], [0.05, 0, 0], [0, -0.05, 0], 3, 9).setPinnedParticles([0, 9, 18]);
    const cloth = new GPUCloth(desc, { physics, threads });
    cloth.attach(8, box, [0, 1.6, 0]).attach(26, box, [0.1, 1.6, 0]);
    const pose = () => [...box.position, ...box.rotation, ...box.linearVelocity, ...box.angularVelocity];
    const steps = async () => {
      for (let k = 0; k < 30; k++) {
        physics.step();
        cloth.step();
      }
      return { hash: await cloth.hash(), pose: pose() };
    };
    const start = { snap: await cloth.snapshot(), pose: pose() };
    const first = await steps();
    box.setPosition(start.pose.slice(0, 3));
    box.setRotation(start.pose.slice(3, 7));
    box.setLinearVelocity(start.pose.slice(7, 10));
    box.setAngularVelocity(start.pose.slice(10, 13));
    cloth.restore(start.snap);
    const again = await steps();
    cloth.dispose();
    physics.dispose();
    return { first, again };
  };
  const one = await run(1),
    four = await run(4);
  assert.deepEqual(four.first, one.first, 'four threads step as one does');
  assert.equal(one.again.hash, one.first.hash, 'a restore steps the same cloth again');
  assert.deepEqual(one.again.pose, one.first.pose, 'and the same body');
  await GPUCloth.load(undefined, { threads: 1 });
});

test('attach refuses a twoWay that is not true or false, and a 33rd body tied both ways, with a coded error', () => {
  const physics = new Physics(null);
  const cloth = new GPUCloth(SoftBodyDesc.cloth([0, 2, 0], [0.05, 0, 0], [0, -0.05, 0], 6, 6), { physics });
  const body = (k) =>
    physics.addBody(null, { position: [k, 0, 0], colliders: { shape: 'sphere', radius: 0.01, mass: 1 } });
  assert.throws(
    () => cloth.attach(0, body(0), undefined, { twoWay: 'yes' }),
    (e) => e.name === 'MargoError' && /twoWay/.test(e.message),
  );
  for (let k = 0; k < 33; k++) cloth.attach(k, body(k));
  assert.throws(
    () => cloth.step(),
    (e) => e.name === 'MargoError' && /at most 32 bodies/.test(e.message) && /twoWay: false/.test(e.message),
  );
  for (let k = 32; k < 33; k++) cloth.attach(k, body(k), undefined, { twoWay: false });
  cloth.step();
  physics.dispose();
});
