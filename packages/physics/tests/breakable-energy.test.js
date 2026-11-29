// @margoengine/physics/breakable, the energy fracture tier (BREAK-01): `criterion: 'energy'`.
// Model and data: L. M. Tavares, "Review and Further Validation of a Practical Single-Particle Breakage Model", KONA
// Powder and Particle Journal 39 (2022) 62-83, https://doi.org/10.14356/kona.2022012 (CC BY 4.0). Fragment size at
// high rates: D. E. Grady, "Local inertial effects in dynamic fragmentation", J. Appl. Phys. 53 (1982) 322-325.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import {
  BreakableWorld,
  FRACTURE_MATERIALS,
  breakageProbability,
  fragmentFineness,
  fragmentPassing,
  gradyFragmentSize,
  impactDamage,
  medianFractureEnergy,
} from '../dist/breakable.js';

await Physics.load();

const sphereSize = (volume) => Math.cbrt((6 * volume) / Math.PI);

/** One free cube of `side` metres, struck once at its top face with `ek` J/kg. Returns what came of it. */
function strike(options, side, ek, hits = 1) {
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const world = new BreakableWorld(physics, { maxDebris: 2000 });
  const volume = side ** 3;
  const mass = volume * options.density;
  let energy = 0;
  const body = world.add(null, {
    size: [side, side, side],
    criterion: 'energy',
    onBreak: (event) => {
      energy += event.energy;
    },
    ...options,
  });
  let fragments = [];
  let count = 0;
  while (count < hits && !body.broken) {
    // An impulse J on a free piece of mass m gives it J² / (2 m), so J = m sqrt(2 E_k) delivers E_k per kilogram.
    fragments = body.applyImpact([0, side / 2, 0], mass * Math.sqrt(2 * ek), 100);
    count++;
  }
  const result = {
    broken: body.broken,
    hits: count,
    energy,
    volumes: fragments.map((f) => f.volume),
    health: body.bonds.length > 0 ? Math.min(...body.bonds.filter((b) => !b.broken).map((b) => b.health), 1) : 1,
    cells: body.cells.length,
    words: Array.from(world.takeSnapshot().words),
  };
  world.dispose();
  physics.dispose();
  return result;
}

test("the model's equations and Tavares' tables, checked against the paper", () => {
  // Eqn. 10 by hand: quartz at 3 mm, E50 = 43.4 [1 + (3.48 / 3)^1.61].
  const quartz3mm = 43.4 * (1 + (3.48 / 3) ** 1.61);
  assert.ok(Math.abs(medianFractureEnergy('quartz', 0.003) - quartz3mm) < 1e-9);
  // Small pieces are tougher, and a large piece tends to E∞.
  assert.ok(medianFractureEnergy('quartz', 0.0005) > 10 * medianFractureEnergy('quartz', 0.05));
  assert.ok(Math.abs(medianFractureEnergy('quartz', 10) - 43.4) < 0.01);

  // Eqn. 7: half the pieces break at E50; one σ above the median in ln E, the normal's 84.13 %.
  assert.ok(Math.abs(breakageProbability('quartz', 0.003, quartz3mm) - 0.5) < 1e-6);
  const sigma = Math.sqrt(0.7);
  assert.ok(Math.abs(breakageProbability('quartz', 0.003, quartz3mm * Math.exp(sigma)) - 0.841345) < 1e-5);
  // Eqn. 8: with an upper truncation every piece breaks at E_max, and E* = E_max E / (E_max - E) below it.
  const capped = { ...FRACTURE_MATERIALS.quartz, eMaxRatio: 4 };
  assert.equal(breakageProbability(capped, 0.003, 4 * quartz3mm), 1);
  // At E = 2 E50 with E_max = 4 E50, E* = 4 E50, so ln(E*/E50) / σ = ln 4 / σ.
  const z = Math.log(4) / sigma;
  const phi = (x) => {
    // The normal integral by Simpson's rule, independent of the module's own erf.
    let sum = 0;
    const n = 2000;
    for (let i = 0; i <= n; i++) {
      const t = (x * i) / n;
      sum += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * Math.exp((-t * t) / 2);
    }
    return 0.5 + ((x / n / 3) * sum) / Math.sqrt(2 * Math.PI);
  };
  assert.ok(Math.abs(breakageProbability(capped, 0.003, 2 * quartz3mm) - phi(z)) < 1e-6);
  // Eqn. 9: only the share e of the energy stresses the piece.
  const soft = { ...FRACTURE_MATERIALS.quartz, stiffnessShare: 0.5 };
  assert.ok(Math.abs(breakageProbability(soft, 0.003, 2 * quartz3mm) - 0.5) < 1e-6);

  // Eqn. 12: the damage solves D = [2γ / (2γ - 5D + 5) · eE_k / E]^(2γ/5), grows with the energy, and is 1 at E.
  for (const gamma of [1.5, 3.5, 8.1]) {
    let last = 0;
    for (const ratio of [0.1, 0.3, 0.6, 0.9, 0.99]) {
      const d = impactDamage({ ...FRACTURE_MATERIALS.quartz, gamma }, ratio * 100, 100);
      const residual = d - (((2 * gamma) / (2 * gamma - 5 * d + 5)) * ratio) ** ((2 * gamma) / 5);
      assert.ok(Math.abs(residual) < 1e-9, `gamma ${gamma} ratio ${ratio}: residual ${residual}`);
      assert.ok(d > last && d < 1);
      last = d;
    }
    assert.equal(impactDamage({ ...FRACTURE_MATERIALS.quartz, gamma }, 100, 100), 1);
  }

  // Table 4 prints A, b′ and their product: the product checks the transcription of both columns (b′ has 2 to 3 digits).
  const product = {
    apatite: 0.52,
    quartz: 0.68,
    galena: 0.78,
    syenite: 0.97,
    granulite: 1.27,
    ironOre: 1.27,
    basalt: 1.31,
    gneiss: 1.5,
    copperOre: 1.96,
    marble: 6.04,
  };
  for (const [name, ab] of Object.entries(product)) {
    const m = FRACTURE_MATERIALS[name];
    assert.ok(Math.abs(m.a * m.bPrime - ab) < 0.03, `${name}: A b' = ${m.a * m.bPrime}, table ${ab}`);
    // Eqn. 22: the fineness of primary breakage, at E = E50, is A [1 - exp(-b′)].
    const primary = fragmentFineness(name, 0.02, medianFractureEnergy(name, 0.02));
    assert.ok(Math.abs(primary - m.a * (1 - Math.exp(-m.bPrime))) < 1e-9);
    // The paper: primary breakage gives t10 from about 0.5 % to, exceptionally, above 5 %.
    assert.ok(primary > 0.45 && primary < 6.1, `${name}: primary t10 ${primary}`);
  }

  // Eqn. 16 with Table 2: t_n is the incomplete beta function of t10. Checked at n = 2 (α 0.959, β 5.780) and n = 4
  // (α 1.105, β 2.619) against the integral done here by the midpoint rule on u = x^α, which has no end singularity.
  const beta = (x, a, b) => {
    const part = (to) => {
      let sum = 0;
      const n = 20000;
      const top = to ** a;
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n) * top;
        sum += (1 - u ** (1 / a)) ** (b - 1);
      }
      return (sum * top) / n / a;
    };
    return part(x) / part(1);
  };
  for (const t10 of [2, 10, 30]) {
    assert.ok(Math.abs(fragmentPassing(t10, 0.5) - 100 * beta(t10 / 100, 0.959, 5.78)) < 0.01, `t2 at t10 ${t10}`);
    assert.ok(Math.abs(fragmentPassing(t10, 0.25) - 100 * beta(t10 / 100, 1.105, 2.619)) < 0.01, `t4 at t10 ${t10}`);
    assert.ok(Math.abs(fragmentPassing(t10, 0.1) - t10) < 1e-12);
    let last = 0;
    for (let s = 0; s <= 1; s += 0.01) {
      const pass = fragmentPassing(t10, s);
      assert.ok(pass >= last - 1e-12 && pass <= 100, 'the passing curve rises with size');
      last = pass;
    }
  }

  // Grady (1982): s = (sqrt(24) K / (ρ c ε̇))^(2/3) with K² = ρ c² G is (24 G / (ρ ε̇²))^(1/3).
  const [g, rho, c, rate] = [50, 2700, 5000, 1e4];
  const k = Math.sqrt(rho * c * c * g);
  assert.ok(
    Math.abs(gradyFragmentSize(g, rho, rate) / ((Math.sqrt(24) * k) / (rho * c * rate)) ** (2 / 3) - 1) < 1e-12,
  );
});

test('measured, not fitted: Pedra Sul granulite of 31.5 to 26.5 mm breaks at 360 J/kg and not at 9 J/kg', () => {
  // Tavares (2022), Fig. 17 and its text: drop-weight tests on Pedra Sul granulite of 31.5-26.5 mm. Above 360 J/kg
  // every particle broke in the first impact; at 9 J/kg none did (surface breakage only). The model's E∞, d0 and φ
  // (Table 1) were fitted to impact-load-cell fracture energies, not to these tests.
  const size = Math.sqrt(0.0315 * 0.0265);
  const high = breakageProbability('granulite', size, 360);
  const low = breakageProbability('granulite', size, 9);
  // A plain lognormal (no E_max is published for this stone) leaves ln(360 / 123.4) / 0.9 = 1.19 σ: 88 %.
  assert.ok(high > 0.88 && high < 0.89, `at 360 J/kg: ${high}`);
  // With the upper truncation the model allows (Eqn. 8), here E_max = 4 E50, it is the measured "all".
  assert.ok(breakageProbability({ ...FRACTURE_MATERIALS.granulite, eMaxRatio: 4 }, size, 360) > 0.99);
  // 9 J/kg is 2.9 σ below the median: fewer than 1 in 400, the measured "none" for a test of 30 to 100 particles.
  assert.ok(low < 0.0025, `at 9 J/kg: ${low}`);
});

test('pieces drawn by seed break in the share the measured distribution gives', () => {
  const side = 0.05;
  const size = sphereSize(side ** 3);
  const median = medianFractureEnergy('quartz', size);
  const count = 150;
  for (const ratio of [0.5, 1, 2.5]) {
    let broke = 0;
    for (let seed = 1; seed <= count; seed++)
      if (strike({ fracture: 'quartz', density: 2650, cellCount: 4, seed }, side, ratio * median).broken) broke++;
    const p = breakageProbability('quartz', size, ratio * median);
    // Three standard deviations of a count of `count` draws.
    const bound = 3 * Math.sqrt((p * (1 - p)) / count);
    assert.ok(
      Math.abs(broke / count - p) < bound,
      `at ${ratio} E50: ${broke}/${count} broke, expected ${p} ± ${bound}`,
    );
  }
});

test('a hit below the fracture energy weakens the piece, and enough of them break it', () => {
  const side = 0.05;
  const median = medianFractureEnergy('quartz', sphereSize(side ** 3));
  let tested = 0;
  for (let seed = 1; seed <= 40 && tested < 5; seed++) {
    const options = { fracture: 'quartz', density: 2650, cellCount: 6, seed };
    const once = strike(options, side, 0.5 * median);
    if (once.broken) continue;
    tested++;
    assert.ok(once.health < 1 && once.health > 0, `seed ${seed}: one hit leaves health ${once.health}`);
    const weak = strike(options, side, 0.5 * median, 400);
    assert.ok(weak.broken, `seed ${seed}: repeated hits at 0.5 E50 break the piece`);
    assert.ok(weak.hits > 1);
    const strong = strike(options, side, 0.8 * median, 400);
    assert.ok(
      strong.broken && strong.hits <= weak.hits,
      `seed ${seed}: ${strong.hits} hits at 0.8 against ${weak.hits}`,
    );
  }
  assert.equal(tested, 5);
  // A tap a thousand times below the fracture energy leaves nothing, however often.
  const tapped = strike({ fracture: 'quartz', density: 2650, cellCount: 6, seed: 1 }, side, 1e-3 * median, 300);
  assert.ok(!tapped.broken && tapped.health === 1);
});

test('fragments follow the measured size curve, and the cracks never cost more than the impact gave', () => {
  const side = 0.3;
  const volume = side ** 3;
  const seeds = 6;
  for (const [name, density] of [
    ['granulite', 2790],
    ['marble', 2680],
  ]) {
    const size = sphereSize(volume);
    const median = medianFractureEnergy(name, size);
    let lastCount = 0;
    for (const ratio of [3, 8, 20, 50]) {
      const ek = ratio * median;
      let broke = 0;
      let t2 = 0;
      let t4 = 0;
      let count = 0;
      for (let seed = 1; seed <= seeds; seed++) {
        const hit = strike({ fracture: name, density, cellCount: 256, seed }, side, ek);
        if (!hit.broken) continue;
        broke++;
        count += hit.volumes.length;
        const total = hit.volumes.reduce((a, b) => a + b, 0);
        // Mass is kept: the pieces are the body (cells under a millionth of it are dropped as slivers).
        assert.ok(Math.abs(total / volume - 1) < 3e-4, `${name} seed ${seed}: volume ${total / volume}`);
        // The cracks took energy, and no more than the impact gave.
        assert.ok(hit.energy > 0 && hit.energy <= ek * volume * density * (1 + 1e-9), `${name}: ${hit.energy} J`);
        const passing = (n) => hit.volumes.reduce((s, v) => s + (Math.cbrt(v / volume) < 1 / n ? v : 0), 0) / total;
        t2 += 100 * passing(2);
        t4 += 100 * passing(4);
      }
      assert.ok(broke >= seeds - 1, `${name} at ${ratio} E50: ${broke} of ${seeds} broke`);
      const t10 = fragmentFineness(name, size, ek);
      // A piece of half the body's size holds 1/8 of its mass, so one piece astride the sieve moves t2 by 12.5 points;
      // at a quarter of the size four such pieces move t4 by 6.25.
      const [want2, want4] = [fragmentPassing(t10, 0.5), fragmentPassing(t10, 0.25)];
      assert.ok(Math.abs(t2 / broke - want2) < 12.5, `${name} at ${ratio} E50: t2 ${t2 / broke}, curve ${want2}`);
      assert.ok(Math.abs(t4 / broke - want4) < 6.25, `${name} at ${ratio} E50: t4 ${t4 / broke}, curve ${want4}`);
      // More energy, more pieces.
      assert.ok(count / broke > lastCount, `${name} at ${ratio} E50: ${count / broke} pieces after ${lastCount}`);
      lastCount = count / broke;
    }
  }
});

test('a dropped lump breaks by the energy its landing loses, and a resting one does not wear', () => {
  const drop = (height) => {
    const physics = new Physics(null);
    physics.addBody(null, {
      type: 'fixed',
      position: [0, -0.5, 0],
      colliders: { shape: 'box', halfExtents: [50, 0.5, 50], restitution: 0 },
    });
    const world = new BreakableWorld(physics);
    let energy = 0;
    const body = world.add(null, {
      size: [0.1, 0.1, 0.1],
      position: [0, 0.05 + height, 0],
      density: 3210,
      criterion: 'energy',
      fracture: 'apatite',
      restitution: 0,
      cellCount: 24,
      seed: 3,
      onBreak: (event) => {
        energy += event.energy;
      },
    });
    const health = () => Math.min(1, ...body.bonds.map((b) => (b.broken ? 1 : b.health)));
    for (let i = 0; i < 90; i++) physics.step();
    const landed = health();
    for (let i = 0; i < 240; i++) physics.step();
    const out = { broken: body.broken, energy, landed, health: health() };
    world.dispose();
    physics.dispose();
    return out;
  };
  // Apatite of this size has E50 = 1.5 [1 + (19.3 / 124)^1.62] = 1.57 J/kg. A fall of 1.6 m lands with g h = 15.7 J/kg,
  // ten times that: 99.7 % of such lumps break. The cracks cannot take more than the fall gave: m g h = 3.21 kg × 15.7.
  const high = drop(1.6);
  assert.ok(high.broken, 'a 1.6 m fall breaks the lump');
  assert.ok(high.energy > 0 && high.energy < 3.21 * 9.81 * 1.65, `cracks took ${high.energy} J`);
  // A fall of 2 mm lands with 0.02 J/kg, 80 times below: it stays whole, a little weakened by the landing (Eqn. 12),
  // and four seconds at rest afterwards wear nothing more.
  const low = drop(0.002);
  assert.ok(!low.broken && low.landed > 0.95, `health after landing ${low.landed}`);
  assert.equal(low.health, low.landed);
});

test("a runtime split refines to Grady's fragment size at a high rate, up to 256 cells", () => {
  const side = 0.3;
  const median = medianFractureEnergy('granulite', sphereSize(side ** 3));
  const options = { fracture: 'granulite', density: 2790, fractureMode: 'impact', cellCount: 4, seed: 2 };
  // Grady's size with the piece's own energy per crack area gives V / s³ = (π / 48) E_k / E cells: below the 4 asked
  // for until E_k is 61 times the fracture energy, which is at most a few E50.
  const slow = strike(options, side, 6 * median);
  assert.ok(slow.broken && slow.cells <= 4, `slow: ${slow.cells} cells`);
  const fast = strike(options, side, 3000 * median);
  assert.ok(fast.broken && fast.cells > 16 && fast.cells <= 256, `fast: ${fast.cells} cells`);
  const blast = strike(options, side, 1e6 * median);
  assert.ok(blast.cells > 200 && blast.cells <= 256, `blast: ${blast.cells} cells`);
});

test('the same seed gives the same break, twice and after a snapshot restore', () => {
  const side = 0.3;
  const median = medianFractureEnergy('granulite', sphereSize(side ** 3));
  for (const fractureMode of ['prefractured', 'impact']) {
    const options = { fracture: 'granulite', density: 2790, cellCount: 32, seed: 7, fractureMode };
    const a = strike(options, side, 0.6 * median, 50);
    const b = strike(options, side, 0.6 * median, 50);
    assert.ok(a.broken && a.hits > 1, `${fractureMode}: breaks after ${a.hits} hits`);
    assert.deepEqual(a.words, b.words);
    assert.equal(a.hits, b.hits);

    // Weaken, snapshot, weaken again, restore: the state is the snapshot's, and the rest of the run is the first run's.
    assert.ok(a.hits > 2, `${fractureMode}: ${a.hits} hits`);
    const physics = new Physics(null, { gravity: [0, 0, 0] });
    const world = new BreakableWorld(physics, { maxDebris: 2000 });
    const mass = side ** 3 * 2790;
    const body = world.add(null, { size: [side, side, side], criterion: 'energy', ...options });
    const hit = () => body.applyImpact([0, side / 2, 0], mass * Math.sqrt(2 * 0.6 * median), 100);
    hit();
    const kernel = physics.takeSnapshot();
    const state = world.takeSnapshot();
    hit();
    assert.ok(!body.broken);
    assert.notDeepEqual(Array.from(world.takeSnapshot().words), Array.from(state.words));
    physics.restoreSnapshot(kernel);
    world.restoreSnapshot(state);
    assert.deepEqual(Array.from(world.takeSnapshot().words), Array.from(state.words));
    let hits = 1;
    while (!body.broken && hits < 50) {
      hit();
      hits++;
    }
    assert.equal(hits, a.hits);
    assert.deepEqual(Array.from(world.takeSnapshot().words), a.words);
    world.dispose();
    physics.dispose();
  }
});

test('values outside the model are refused with a coded error naming the fix', () => {
  const physics = new Physics(null);
  const world = new BreakableWorld(physics);
  const refused = (options, pattern) =>
    assert.throws(
      () => world.add(null, { criterion: 'energy', ...options }),
      (error) => error.code === 'unsupported' && pattern.test(error.message),
    );
  refused({ criterion: 'stress' }, /criterion must be 'impulse' or 'energy'/);
  refused({ fracture: 'cheese' }, /fracture must be a FractureMaterial or one of apatite/);
  refused({ fracture: { eInf: -1, d0: 0.001, phi: 1 } }, /fracture\.eInf must be from/);
  refused({ fracture: { eInf: 50, d0: 0.001, phi: 1, sigma: 9 } }, /fracture\.sigma must be from/);
  refused({ fracture: { eInf: 50, d0: 0.001, phi: 1, eMaxRatio: 1 } }, /fracture\.eMaxRatio must be above 1/);
  refused({ fracture: { eInf: 50, d0: 0.001, phi: 1, stiffnessShare: 0 } }, /fracture\.stiffnessShare must be from/);
  assert.throws(() => medianFractureEnergy('quartz', 0), { code: 'unsupported' });
  assert.throws(() => breakageProbability('quartz', 0.01, -1), { code: 'unsupported' });
  assert.throws(() => fragmentPassing(120, 0.5), { code: 'unsupported' });
  assert.throws(() => gradyFragmentSize(0, 1, 1), { code: 'unsupported' });
  // The fast tier is the default and takes no fracture material.
  assert.equal(world.add(null, {}).criterion, 'impulse');
  world.dispose();
  physics.dispose();
});

test('a cell with a face a few millionths of its size across still gets its collider (256 cells)', () => {
  // Seed 4 of a 0.3 m and a 3 m box and seed 8 of a 1 m box each cut a cell with three corners within 3.5e-5 of the
  // cell's span of each other; the kernel refused that hull as not convex and the break threw.
  for (const [side, seed] of [
    [0.3, 4],
    [1, 8],
    [3, 4],
  ]) {
    const physics = new Physics(null, { gravity: [0, 0, 0] });
    const world = new BreakableWorld(physics, { maxDebris: 1000 });
    const body = world.add(null, {
      size: [side, side, side],
      // The geometry is the test; at the default 1 kg/m³ the 0.3 m box's pieces are under the 0.5 g range.
      density: 1000,
      cellCount: 256,
      seed,
      bondStrength: 1,
      splitIslands: true,
    });
    const fragments = body.applyImpact([0, 0, 0], 1e6, 100);
    assert.ok(fragments.length > 200, `side ${side}: ${fragments.length} fragments`);
    world.dispose();
    physics.dispose();
  }
});
