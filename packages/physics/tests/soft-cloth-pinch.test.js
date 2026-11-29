// Cloth caught between two moving bodies (KB-SOFT-PINCH1): a strip hung from its top row, two kinematic capsules closing on it
// from either side until their surfaces are 2 mm apart (less than the sheet's 3.5 cm of thickness), then held. Before the fix
// the strip passed 10 m/s within two steps and went to NaN at 1.4 m/s; now its thickness gives way to the gap (pinch.rs) and a
// particle between the two leaves at the speed of the middle of its gap.
//
// The bounds, derived: closing symmetrically, the middle of the gap stands still, so no particle may pass the capsules' own
// speed. One capsule stopped and the other pushing the strip a distance d across, the pinched row moves at the pusher's speed v
// and the strip below it swings as a pendulum of length L hung from a pivot that moved at v and stopped: its speed over the
// ground stays under 2 v (the pivot's v and a swing relative to it of at most v) plus d sqrt(g / L) (a pendulum let go d out).
// Energy (kinetic and gravity's) while the capsules hold still is never pumped: the most it reaches over each half second is no
// more than over the half second before.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const N = 13,
  SPACING = 0.025,
  RADIUS = 0.05,
  START = 0.12,
  Y = 1.15;

/** Runs the pinch; `stop` is where the second capsule stops (null: it closes with the first, symmetrically). */
async function pinch(speed, gap, stop, { threads = 1, steps = 150 } = {}) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 });
  const soft = await SoftBodies.attach(physics, { threads });
  const cloth = soft.create(SoftBodyDesc.cloth([-0.15, 1.3, 0], [SPACING, 0, 0], [0, -SPACING, 0], N, N));
  for (let i = 0; i < N; i++) cloth.setParticlePinned(i * N, true);
  const capsule = (z) =>
    physics.addBody(null, {
      type: 'kinematicPosition',
      position: [0, Y, z],
      rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
      colliders: { shape: 'capsule', halfHeight: 0.2, radius: RADIUS, friction: 0.5 },
    });
  const a = capsule(START),
    b = capsule(-START);
  const end = stop === null ? RADIUS + gap / 2 : -(stop - RADIUS) + gap + RADIUS;
  let z = START,
    fastest = 0,
    held = 0;
  const energies = [],
    hashes = [];
  for (let s = 0; s < steps; s++) {
    z = Math.max(end, z - speed / 60);
    a.setNextPosition([0, Y, z]);
    b.setNextPosition([0, Y, stop === null ? -z : -Math.max(z, stop)]);
    physics.step();
    hashes.push(soft.hash());
    const v = cloth.particleVelocities(),
      x = cloth.particlePositions();
    let energy = 0;
    for (let i = 0; i < N * N; i++) {
      const q = Math.hypot(v[3 * i], v[3 * i + 1], v[3 * i + 2]);
      assert.ok(Number.isFinite(q), `particle ${i} has a speed at step ${s}`);
      fastest = Math.max(fastest, q);
      energy += 0.5 * q * q + 9.81 * x[3 * i + 1];
    }
    // The capsules have stopped; a few steps on, the hold.
    if (z === end && ++held > 10) energies.push(energy);
  }
  const x = cloth.particlePositions();
  soft.dispose();
  physics.dispose();
  return { fastest, energies, x, hashes };
}

// What f32 positions round the gravity energy by: every particle's height (about 1.2 m) to one unit of its last place, twice.
const ROUNDING = N * N * 9.81 * 2 * 2 ** -23;
/** The first half second of the hold whose most energy is more than the half second's before it, or -1. */
const pumped = (energies) => {
  const most = [];
  for (let k = 0; k + 30 <= energies.length; k += 30) most.push(Math.max(...energies.slice(k, k + 30)));
  return most.findIndex((e, k) => k > 0 && e > most[k - 1] + ROUNDING);
};

for (const speed of [0.1, 0.7, 1.4]) {
  test(`cloth closed on from both sides at ${speed} m/s and held stays at the speed of the middle of the gap`, async () => {
    const { fastest, energies } = await pinch(speed, 0.002, null);
    assert.ok(fastest <= speed, `fastest particle ${fastest} m/s against the capsules' ${speed} m/s`);
    assert.equal(pumped(energies), -1, 'the energy rose over a half second of the hold');
  });
  test(`cloth pushed at ${speed} m/s against a capsule that stopped is held in the gap at bounded speed`, async () => {
    const stop = 0.0667,
      { fastest, energies, x } = await pinch(speed, 0.002, stop);
    const d = stop - RADIUS - 0.001,
      below = (N - 1 - 6) * SPACING,
      bound = 2 * speed + d * Math.sqrt(9.81 / below);
    assert.ok(fastest <= bound, `fastest particle ${fastest} m/s against ${bound}`);
    assert.equal(pumped(energies), -1, 'the energy rose over a half second of the hold');
    // The pinched row (y 1.15) ends in the 2 mm between the two surfaces.
    for (let i = 6; i < N * N; i += N) {
      const z = x[3 * i + 2];
      assert.ok(z > -(stop - RADIUS) && z < -(stop - RADIUS) + 0.002, `particle ${i} at z ${z} is in the gap`);
    }
  });
}

test('cloth between two capsules that overlap each other stays in the middle of the overlap', async () => {
  const { fastest } = await pinch(1.4, -0.004, null);
  assert.ok(fastest <= 1.4, `fastest particle ${fastest} m/s`);
});

test('a pinch steps to the same bits on 1 and 4 threads', async () => {
  const one = await pinch(1.4, 0.002, 0.0667, { steps: 40 }),
    four = await pinch(1.4, 0.002, 0.0667, { threads: 4, steps: 40 });
  assert.deepEqual(four.hashes, one.hashes);
});
