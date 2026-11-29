// Each fragment's first ground contact (FIRE-05, `landings()`): when within its step it touched, where, and the kinetic
// energy it came down with, for the dust a landing throws up. Recorded by the kernel and its TypeScript twin alike, the
// same at any frame rate, and leaving the fragments' own flight untouched.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ExplosionSolver, flyFragments, LANDING_WORDS, machDragTable } from '../dist/explosive.js';
import { PhysicsWorld } from '../dist/world.js';

test('a thrown fragment records when and where it first touched and the energy it came down with', () => {
  // No drag: the vacuum arc, 20 m/s at 45 degrees, lands 2 vy / g later at vx times that, at its launch speed.
  const v = 20,
    m = 3,
    g = 9.81;
  const f = new Float64Array([0, 0, 0, v * Math.SQRT1_2, v * Math.SQRT1_2, 0, m, 1]);
  const landings = new Float64Array(LANDING_WORDS).fill(-1);
  for (let k = 0; k < 2000 && f[7] === 1; k++)
    flyFragments(
      f,
      new Float64Array(3),
      new Float64Array(1),
      1,
      1 / 240,
      (k + 1) / 240,
      [0, -g, 0],
      0,
      null,
      machDragTable(),
      1,
      'soil',
      landings,
    );
  const T = (2 * v * Math.SQRT1_2) / g;
  assert.ok(Math.abs(landings[0] - T) < 5e-3, `touched at ${landings[0]} s against ${T}`);
  assert.ok(Math.abs(landings[1] - v * Math.SQRT1_2 * T) < 0.1 && landings[2] === 0 && landings[3] === 0);
  assert.ok(Math.abs(landings[4] / (0.5 * m * v * v) - 1) < 0.01, `energy ${landings[4]} J`);
  // The first contact is kept through the bounces after it.
  const first = landings[0];
  for (let k = 0; k < 100; k++)
    flyFragments(
      f,
      new Float64Array(3),
      new Float64Array(1),
      1,
      1 / 240,
      2 + k / 240,
      [0, -g, 0],
      0,
      null,
      machDragTable(),
      1,
      'soil',
      landings,
    );
  assert.equal(landings[0], first);
});

async function run(fps, kernel) {
  const options = { id: 'store' };
  const charges = kernel ? await ExplosionSolver.load(options) : new ExplosionSolver('store');
  const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, gravity: [0, -9.81, 0] }).add(charges, {
    charges: [{ position: [0, -3, 0], time: 0.1, mass: 200, depth: 3, ejecta: { pieces: 60 } }],
    groundHeight: 0,
  });
  world.advance(fps * 20);
  return { charges, world };
}

test('the kernel and its twin record the same landings, at 24 and 60 frames a second, and the flight is untouched', async () => {
  const a = await run(24, true),
    b = await run(60, true),
    c = await run(24, false);
  const la = a.charges.landings(),
    lb = b.charges.landings(),
    lc = c.charges.landings();
  assert.deepEqual(Array.from(la), Array.from(lb), 'the same at any frame rate');
  assert.deepEqual(Array.from(la), Array.from(lc), 'the kernel as its twin');
  assert.deepEqual(Array.from(a.charges.fragments()), Array.from(c.charges.fragments()));
  // Every piece has come down: its contact after the charge went off, on the ground, with energy.
  const rows = a.charges.fragments();
  let landed = 0;
  for (let i = 0; i < rows.length / 8; i++) {
    const l = i * LANDING_WORDS;
    if (rows[i * 8 + 7] === 0) {
      assert.equal(la[l], -1);
      continue;
    }
    assert.ok(la[l] > 0.1 && la[l] < 20 && la[l + 2] === 0 && la[l + 4] > 0, `piece ${i}: ${la.slice(l, l + 5)}`);
    landed++;
  }
  assert.ok(landed > 0);
});
