// FIRE-04, the blast over the ground (`groundLoad`, the `'<id>:ground-load'` field): each cell takes the blast laws the
// BlastSolver loads bodies with, at its centre on the bed, open field; several charges take the largest peaks, the summed
// impulses, the first arrival and the strongest wave's duration.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  airborneFraction,
  blastAt,
  dragImpulseSoFar,
  GROUND_LOAD_WORDS,
  groundLoad,
  groundLoadField,
  scaledDepth,
} from '../dist/explosive.js';

const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('each cell takes the blast of a charge at its centre on the bed: overpressure, dynamic pressure, its impulse, arrival, duration', () => {
  // A 1 t TNT charge on the ground (its free-air equivalent twice its air energy) over a 4 by 3 grid of 25 m cells on a
  // bed sloping 0.1 in x: each cell is blastAt at the distance from the charge to its centre on the bed.
  const grid = { origin: [-50, -40], cell: 25, columns: 4, rows: 3 },
    height = (x) => 0.1 * x,
    charge = { position: [0, 0, 0], time: 2, air: 0.5 * 4.184e9, ground: 0.5 * 4.184e9 },
    load = groundLoad([charge], grid, height);
  assert.equal(load.length, 12 * GROUND_LOAD_WORDS);
  for (let i = 0; i < 12; i++) {
    const x = -50 + ((i % 4) + 0.5) * 25,
      z = -40 + (Math.floor(i / 4) + 0.5) * 25,
      wave = blastAt(4.184e9, Math.hypot(x, height(x), z), {}, true),
      o = i * GROUND_LOAD_WORDS;
    assert.ok(near(load[o], wave.overpressure) && near(load[o + 1], wave.dynamic), `cell ${i}`);
    assert.ok(near(load[o + 2], dragImpulseSoFar(wave, wave.duration)) && near(load[o + 3], 2 + wave.arrival));
    assert.ok(near(load[o + 4], wave.duration));
    // Its wind blows away from the charge along the ground: the unit vector from the charge's place to the cell's.
    assert.ok(near(load[o + 5], x / Math.hypot(x, z)) && near(load[o + 6], z / Math.hypot(x, z)));
    // Rankine-Hugoniot's dynamic pressure behind the shock: 5 p^2 / (2 (p + 7 p0)).
    assert.ok(near(load[o + 1], (5 * load[o] ** 2) / (2 * (load[o] + 7 * 101325))));
  }
  assert.equal(groundLoadField('blast').name, 'blast:ground-load');
});

test("two charges: the largest peaks, the impulses added, the first arrival, the strongest wave's duration", () => {
  const grid = { origin: [0, 0], cell: 10, columns: 1, rows: 1 },
    a = { position: [5, 0, 50], time: 0, air: 1e9, ground: 1e9 },
    b = { position: [5, 0, -200], time: 0.1, air: 4e9, ground: 4e9 },
    one = (c) => groundLoad([c], grid),
    both = groundLoad([a, b], grid),
    [la, lb] = [one(a), one(b)],
    strong = la[1] > lb[1] ? la : lb;
  assert.ok(near(both[0], Math.max(la[0], lb[0])) && near(both[1], Math.max(la[1], lb[1])));
  assert.ok(near(both[2], la[2] + lb[2]) && near(both[3], Math.min(la[3], lb[3])) && near(both[4], strong[4]));
  // The wind's way is the strongest wave's: away from its charge.
  assert.ok(near(both[5], strong[5]) && near(both[6], strong[6]));
  assert.ok(near(Math.hypot(both[5], both[6]), 1));
});

test('a buried charge blasts the ground with its airborne share; one with none blasts nothing; a bad grid is refused', () => {
  // Fauld's 2,420 t 35 m down: Ford et al.'s airborne share of its 1.0e13 J, 13 percent, blasts the surface; the same
  // charge with no air share leaves the ground untouched (arrival -1).
  const E = 2.42e6 * 4.184e6,
    share = airborneFraction(scaledDepth(35, E)),
    grid = { origin: [295, -5], cell: 10, columns: 1, rows: 1 },
    fauld = groundLoad([{ position: [0, -35, 0], air: share * E, ground: (1 - share) * E }], grid);
  assert.ok(share > 0.1 && share < 0.16, String(share));
  // 300 m from the store, the free-air equivalent of twice its air share on the surface-burst curves.
  assert.ok(near(fauld[1], blastAt(2 * share * E, Math.hypot(300, 35), {}, true).dynamic));
  const none = groundLoad([{ position: [0, -35, 0], air: 0, ground: E }], grid);
  assert.deepEqual(Array.from(none), [0, 0, 0, -1, 0, 0, 0]);
  for (const bad of [
    { origin: [0, 0], cell: 0, columns: 1, rows: 1 },
    { origin: [0], cell: 1, columns: 1, rows: 1 },
    { origin: [0, 0], cell: 1, columns: 1.5, rows: 1 },
  ])
    assert.throws(
      () => groundLoad([], bad),
      (e) => e.code === 'unsupported',
    );
  assert.throws(
    () => groundLoad([{ position: [0, 0, 0], air: -1, ground: 0 }], grid),
    (e) => e.code === 'unsupported',
  );
});
