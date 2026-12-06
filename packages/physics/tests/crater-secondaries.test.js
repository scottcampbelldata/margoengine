// EARTH-06, strikes and secondaries: the crater a body digs by Holsapple's impact scaling (IMPACTS, arXiv 2203.07476,
// eq 3, Tables 1 and 2) and a slow block's by Uehara et al.'s (PRL 90, 2003), the blocks a crater throws (Lee et al.
// 1996's largest, Gault, Shoemaker and Moore 1963's sizes, the point-source launch, Sedan's coherent missiles and reach)
// and, held out, Fauld's secondary craters against Fielder and Guest (Comm. LPL 115, 1968, pp. 111-112 and Fig. 1).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blockLanding,
  COHERENT_EXPONENT,
  COHERENT_SHARE,
  CRATER_GROUNDS,
  craterSize,
  ejectaBlocks,
  ejectaSpeed,
  ejectaSpoil,
  settleSpoil,
  IMPACT_GROUNDS,
  impactCrater,
  LOW_SPEED_GROUNDS,
  lowSpeedCrater,
  THROW_REACH,
} from '../dist/crater.js';

const TNT = 4.184e6,
  lb = 0.4536;

test("a strike's crater is Holsapple's eq 3 with his Table 1 and Table 2, and the normal speed is what counts", () => {
  const g = IMPACT_GROUNDS.wetSoil,
    m = 2000,
    U = 40,
    delta = 2300,
    a = Math.cbrt((3 * m) / (4 * Math.PI * delta)),
    pi2 = (9.80665 * a) / (U * U),
    pi3 = g.strength / (g.density * U * U),
    r = g.density / delta,
    piV =
      g.k1 *
      (pi2 * r ** ((6 * g.nu - 2 - g.mu) / (3 * g.mu)) +
        (g.k2 * pi3 * r ** ((6 * g.nu - 2) / (3 * g.mu))) ** ((2 + g.mu) / 2)) **
        ((-3 * g.mu) / (2 + g.mu)),
    V = (piV * m) / g.density,
    c = impactCrater(m, U, 0, g);
  assert.ok(Math.abs(c.volume / V - 1) < 1e-9, `${c.volume} against ${V}`);
  assert.ok(Math.abs(c.radius - 1.1 * Math.cbrt(V)) < 1e-9 && Math.abs(c.depth - 0.6 * Math.cbrt(V)) < 1e-9);
  assert.ok(Math.abs(c.rim - 1.3 * c.radius) < 1e-12 && Math.abs(c.ejecta - 0.8 * c.volume) < 1e-12);
  assert.ok(Math.abs(c.formation - 0.8 * Math.sqrt(Math.cbrt(V) / 9.80665)) < 1e-12);
  assert.equal(c.regime, 'strength');
  // At 60 degrees off the vertical only half the speed counts: the same as a straight strike at 20 m/s.
  assert.ok(Math.abs(impactCrater(m, U, Math.PI / 3, g).volume / impactCrater(m, 20, 0, g).volume - 1) < 1e-9);
  // Along the ground it digs none.
  assert.equal(impactCrater(m, U, Math.PI / 2, g).volume, 0);
});

test('sand has no strength regime; a big fast strike is in gravity; rock weakens as its crater grows', () => {
  assert.equal(impactCrater(1, 10, 0, IMPACT_GROUNDS.drySand).regime, 'gravity');
  assert.equal(impactCrater(1e10, 2e4, 0, IMPACT_GROUNDS.wetSoil).regime, 'gravity');
  const small = impactCrater(1e-3, 50, 0, IMPACT_GROUNDS.hardRock),
    big = impactCrater(1e6, 500, 0, IMPACT_GROUNDS.hardRock);
  assert.equal(small.strength, IMPACT_GROUNDS.hardRock.strength, 'a lab-sized crater keeps the lab strength');
  // Y = Y0 (0.1 m / D)^(1/4) at the crater it digs.
  const D = 2 * big.radius;
  assert.ok(Math.abs(big.strength - IMPACT_GROUNDS.hardRock.strength * (0.1 / D) ** 0.25) < 1e-6 * big.strength);
});

test('a strike or a ground it cannot use is refused, naming the fix', () => {
  assert.throws(() => impactCrater(0, 10, 0, IMPACT_GROUNDS.wetSoil), /mass and a speed above 0.*errors#craters/);
  assert.throws(() => impactCrater(1, 10, 4, IMPACT_GROUNDS.wetSoil), /0 to pi radians/);
  assert.throws(() => impactCrater(1, 10, 0, { ...IMPACT_GROUNDS.wetSoil, mu: 1.2 }), /mu and nu between 0 and 1/);
});

test("a crater's blocks: Gault, Shoemaker and Moore's mass above the smallest, Lee's largest, the same for a seed", () => {
  const crater = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.wetSoftRock),
    ground = CRATER_GROUNDS.wetSoftRock,
    every = { coherent: 1, coherentExponent: 0 },
    blocks = ejectaBlocks(crater, ground, { smallest: 2, ...every }),
    D = 2 * crater.radius,
    B = 0.25 * D ** 0.7,
    // Thrown: the ground's share of the true crater less its fallback (the mound's, which throws nothing), in place.
    hole = crater.volume / (1 - crater.fallback),
    ejected = 0.6 * (hole - (hole * crater.fallback) / ground.bulking) * ground.density,
    expected = ejected * (1 - (2 / B) ** 0.4),
    mass = blocks.reduce((s, b) => s + b.mass, 0);
  // The sampled mass within 5 percent of the mass the distribution puts above 2 m (sampling, a few hundred big blocks).
  assert.ok(Math.abs(mass / expected - 1) < 0.05, `${mass} kg against ${expected}`);
  for (const b of blocks) assert.ok(b.diameter >= 2 - 1e-9 && b.diameter <= B + 1e-9);
  // Each from inside the crater at the launch law's speed there (ejectaSpeed, tapering to the rim), held to spallation's
  // v_R B / l and to the reach.
  const rim = 1.32 * Math.sqrt(9.80665 * crater.radius);
  for (const b of blocks) {
    const law = ejectaSpeed(b.from, crater.radius, ground, 9.80665);
    assert.ok(b.from <= crater.radius + 1e-9 && b.speed <= law + 1e-9 && b.speed <= (rim * B) / b.diameter + 1e-9);
    assert.ok(b.speed >= Math.min(law, (rim * B) / b.diameter) - 1e-9 || b.speed > 0);
  }
  assert.deepEqual(ejectaBlocks(crater, ground, { smallest: 2, ...every }), blocks);
  assert.notDeepEqual(ejectaBlocks(crater, ground, { smallest: 2, seed: 2, ...every })[0], blocks[0]);
  assert.throws(() => ejectaBlocks(crater, ground, { smallest: 0.05, ...every }), /past the limit.*raise smallest/);
  // Coherent missiles: the chance coherent (l / B)^beta thins the sizes, so the number is the integral of the thinned
  // density, and the share and exponent are refused out of range.
  const thinned = ejectaBlocks(crater, ground, { smallest: 2, coherent: 0.3, coherentExponent: 2 }),
    e = 0.4 - 3 + 2,
    expectedCount = ((6 * ejected * 0.4 * 0.3) / (Math.PI * ground.density * B ** 2.4 * e)) * (B ** e - 2 ** e);
  // Drawn at random: within three standard deviations.
  assert.ok(
    Math.abs(thinned.length - expectedCount) <= 3 * Math.sqrt(expectedCount),
    `${thinned.length} against ${expectedCount}`,
  );
  for (const bad of [{ coherent: 1.5 }, { coherentExponent: 7 }, { reach: 1 }])
    assert.throws(
      () => ejectaBlocks(crater, ground, bad),
      (err) => err.code === 'unsupported',
    );
});

test('a block lands on the ground: 45 degrees and v^2 / g on the flat, short on a hill, long down a slope', () => {
  const block = { diameter: 1, mass: 1000, speed: 30, azimuth: 0, from: 10 };
  const flat = blockLanding(block, [0, 0], () => 0);
  assert.ok(Math.abs(flat.at[0] - (10 + (30 * 30) / 9.80665)) < 1e-6 && Math.abs(flat.at[1]) < 1e-9);
  assert.ok(Math.abs(flat.speed - 30) < 1e-6 && Math.abs(flat.angle - Math.PI / 4) < 1e-6);
  assert.ok(blockLanding(block, [0, 0], (x) => 0.2 * x).at[0] < flat.at[0]);
  assert.ok(blockLanding(block, [0, 0], (x) => -0.2 * x).at[0] > flat.at[0]);
});

test("a slow block's crater is Uehara et al.'s: energy scaling, the normal speed as a fall, refused past its range", () => {
  // Eqs 2 and 3: D = 0.92 (rho_b / (rho_g mu^2))^(1/4) D_b^(3/4) H^(1/4), d = 0.16 (...)^(1/2) D_b^(2/3) H^(1/3).
  const ground = LOW_SPEED_GROUNDS.drySand,
    mu = Math.tan(ground.repose),
    pit = lowSpeedCrater(0.0254, 1100, Math.sqrt(2 * 9.80665 * 1), 0, ground),
    ratio = 1100 / (ground.density * mu * mu);
  assert.ok(Math.abs(2 * pit.radius - 0.92 * ratio ** 0.25 * 0.0254 ** 0.75 * 1) < 1e-12);
  assert.ok(Math.abs(pit.depth - 0.16 * Math.sqrt(ratio) * 0.0254 ** (2 / 3) * 1) < 1e-12);
  // The normal part counts: at 60 degrees off the vertical the fall is a quarter, the crater (1/4)^(1/4) the size.
  const slant = lowSpeedCrater(0.0254, 1100, Math.sqrt(2 * 9.80665 * 4), Math.PI / 3, ground);
  assert.ok(Math.abs(slant.radius / pit.radius - 1) < 1e-9);
  assert.equal(lowSpeedCrater(1, 2000, 10, Math.PI / 2, ground).volume, 0);
  for (const bad of [
    () => lowSpeedCrater(0, 2000, 10, 0, ground),
    () => lowSpeedCrater(1, 7800, 10, 0, ground),
    () => lowSpeedCrater(1, 2000, 10, 0, { density: 1600, repose: 2 }),
  ])
    assert.throws(bad, (e) => e.code === 'unsupported' && /errors#craters/.test(e.message));
});

/** A crater's coherent missiles, where each lands on the flat and the secondary it digs in `soil`. */
function secondaries(crater, ground, soil, seed = 1) {
  return ejectaBlocks(crater, ground, { smallest: 0.25, limit: 1000000, seed }).map((b) => {
    const land = blockLanding(b, [0, 0], () => 0),
      pit = lowSpeedCrater(b.diameter, ground.density, land.speed, land.angle, soil);
    return { across: 2 * pit.radius, block: b.diameter, mass: b.mass, land, range: Math.hypot(...land.at) };
  });
}

test("fitted to Sedan: its missiles' reach, their number and their craters' size over their blocks", () => {
  // Sedan, 100 kt at 193.5 m in alluvium (Nordyke and Williamson 1965, section 6.2): "many hundred" impact craters, the
  // farthest 2,140 m out, each 2 to 4 times its missile. Three constants are fitted to these: THROW_REACH to the 2,140 m
  // (over the apparent radius), COHERENT_SHARE to 500 secondaries of 2 m across and up, COHERENT_EXPONENT so their
  // median is 2 sqrt 2 times their missile, the geometric middle of the 2 to 4.
  const sedan = craterSize(100e6 * TNT, 193.5, CRATER_GROUNDS.drySoil),
    pits = secondaries(sedan, CRATER_GROUNDS.drySoil, LOW_SPEED_GROUNDS.drySand).filter((p) => p.across >= 2),
    ratios = pits.map((p) => p.across / p.block).sort((a, b) => a - b),
    median = ratios[Math.floor(ratios.length / 2)];
  assert.ok(THROW_REACH === 2140 / 185.3 && COHERENT_SHARE === 0.0646 && COHERENT_EXPONENT === 1.95);
  // The fits hold to the sampling of 500 blocks (a count within its sqrt N, the median within the interval its
  // order statistics give at 500, about 6 percent).
  assert.ok(Math.abs(pits.length - 500) < 3 * Math.sqrt(500), `${pits.length} secondaries of 2 m and up`);
  assert.ok(Math.abs(median / (2 * Math.SQRT2) - 1) < 0.06, `median ${median} times the missile`);
  assert.ok(Math.max(...pits.map((p) => p.range)) <= THROW_REACH * sedan.radius + 1e-6);
  // Semi-held-out (the same event, another measurement): Sedan's largest secondary, 40 to 60 m across, at about 300 m.
  // The model's is Lee et al.'s largest block, 17.4 m, digging about 1.2 times itself at its slow landing: about 21 m,
  // a miss (docs/limits.md, Craters). It is wider than its block, as a crater must be, and at least as close to the
  // measured 40 to 60 m as Holsapple's point-source scaling gives for the same block at the same landing.
  const big = pits.reduce((a, p) => (p.across > a.across ? p : a)),
    B = 0.25 * (2 * sedan.radius) ** 0.7,
    point = 2 * impactCrater(big.mass, big.land.speed, big.land.angle, IMPACT_GROUNDS.drySoil, 1700).radius,
    off = (x) => Math.max(0, 40 - x, x - 60);
  assert.ok(
    big.across > big.block && big.block > 0.9 * B && off(big.across) <= off(point),
    `Sedan's largest secondary ${big.across} m from a ${big.block} m block; point-source scaling ${point} m`,
  );
});

test("held out, Fauld's secondaries: the largest inside Roberts's 4 to 11.5 percent; under Fielder and Guest's few thousand", () => {
  // 5.34 million lb of TNT 35 m down in waterlogged Mercia Mudstone (Fielder and Guest 1968), its missiles landing on
  // wet clay. Roberts (1964, as Fielder and Guest give it): non-explosive secondaries are 4 to 11.5 percent of their
  // primary across. Fielder and Guest counted "a few thousand" over 5 m, many dug by live bombs thrown out that exploded
  // where they landed, which no model here makes: the count is an upper bound for the missiles' own.
  const fauld = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.wetSoftRock),
    primary = 2 * fauld.radius;
  for (const seed of [1, 2, 3, 4, 5]) {
    const pits = secondaries(fauld, CRATER_GROUNDS.wetSoftRock, LOW_SPEED_GROUNDS.wetClay, seed),
      largest = Math.max(...pits.map((p) => p.across)) / primary,
      over5 = pits.filter((p) => p.across > 5).length;
    assert.ok(largest >= 0.04 && largest <= 0.115, `seed ${seed}: the largest ${(100 * largest).toFixed(2)} %`);
    assert.ok(over5 > 0 && over5 < 10000, `seed ${seed}: ${over5} secondaries over 5 m`);
  }
});

test("a crater's spoil: what its missiles leave of the fragments lands as broken clods, and the ledger closes", () => {
  // Ejected = coherent missiles (as ejectaBlocks draws them) + spoil (the fragments of 0.25 m and up that break where
  // they land) + fines (finer, the blanket's), and the spoil = what lies on the grid + what lands past it, to rounding.
  const fauld = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.wetSoftRock),
    ground = CRATER_GROUNDS.wetSoftRock,
    options = { smallest: 0.25, height: (x) => 0.02 * x },
    spoil = ejectaSpoil(fauld, ground, options),
    { ejected, coherent, spoil: broken, fines, offGrid } = spoil.ledger,
    onGrid = spoil.mass.reduce((a, m) => a + m, 0) * spoil.cell * spoil.cell;
  assert.ok(Math.abs(coherent + broken + fines - ejected) < 1e-12 * ejected);
  // The fallback (the mound's ground, in place) lies inside the crater, on the grid too.
  const { fallback } = spoil.ledger;
  assert.ok(Math.abs(onGrid + offGrid - broken - fallback) < 1e-9 * broken);
  assert.ok(
    Math.abs(fallback - (fauld.volume / (1 - fauld.fallback)) * (fauld.fallback / ground.bulking) * ground.density) <
      1e-9 * fallback,
  );
  assert.equal(
    coherent,
    ejectaBlocks(fauld, ground, options).reduce((a, b) => a + b.mass, 0),
  );
  // The fines are Gault, Shoemaker and Moore's mass finer than 0.25 m: Me (l / B)^0.4.
  const B = 0.25 * (2 * fauld.radius) ** 0.7;
  assert.ok(Math.abs(fines / (ejected * (0.25 / B) ** 0.4) - 1) < 1e-12);
  // The fragments in each bin weigh the cell's mass: sum over bins of count x (pi / 6) rho l^3 at the bin's sizes.
  const bins = spoil.sizes.length - 1;
  let heaviest = 0;
  for (let i = 0; i < spoil.mass.length; i++) {
    let lo = 0,
      hi = 0;
    for (let k = 0; k < bins; k++) {
      const each = (l) => (Math.PI / 6) * ground.density * l ** 3;
      lo += spoil.counts[i * bins + k] * each(spoil.sizes[k]);
      hi += spoil.counts[i * bins + k] * each(spoil.sizes[k + 1]);
    }
    const kg = spoil.mass[i] * spoil.cell * spoil.cell;
    assert.ok(kg >= lo * (1 - 1e-9) && kg <= hi * (1 + 1e-9), `cell ${i}: ${kg} kg against ${lo} to ${hi}`);
    heaviest = Math.max(heaviest, spoil.mass[i]);
  }
  // Down a slope a throw can land past the reach's square (counted off the grid); on the flat none does. The same seed
  // gives the same field.
  assert.ok(heaviest > 0 && offGrid >= 0);
  assert.equal(ejectaSpoil(fauld, ground, { smallest: 0.25 }).ledger.offGrid, 0);
  assert.deepEqual(ejectaSpoil(fauld, ground, options).mass, spoil.mass);
  assert.throws(
    () => ejectaSpoil(fauld, ground, { cell: 0 }),
    (e) => e.code === 'unsupported',
  );
});

test("the spoil thins outward from the rim: ejecta leaving near the rim land near it (the launch's taper)", () => {
  // Housen and Holsapple's launch speed tapers to nothing at the rim, so the slowest ejecta land beside it: the spoil's
  // mass per area falls ring by ring from the rim out. Without the taper every fragment left at least the rim's speed
  // and landed 1.6 R out or farther, a bare band round the rim and a dense ring beyond.
  const fauld = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.wetSoftRock),
    spoil = ejectaSpoil(fauld, CRATER_GROUNDS.wetSoftRock, { smallest: 0.25 }),
    R = fauld.radius,
    mass = new Float64Array(10),
    area = new Float64Array(10);
  for (let r = 0; r < spoil.rows; r++)
    for (let c = 0; c < spoil.columns; c++) {
      const x = spoil.origin[0] + (c + 0.5) * spoil.cell,
        z = spoil.origin[1] + (r + 0.5) * spoil.cell,
        ring = Math.floor((Math.hypot(x, z) / R - 1) / 0.5);
      if (ring < 0 || ring >= 10) continue;
      mass[ring] += spoil.mass[c + r * spoil.columns];
      area[ring] += 1;
    }
  const perArea = Array.from(mass, (m, k) => m / area[k]);
  for (let k = 1; k < 10; k++) assert.ok(perArea[k] < perArea[k - 1], `ring ${k}: ${perArea.map((v) => v.toFixed(0))}`);
});

test('nothing piles up at the reach: nothing is thrown from the vent, whose mound falls back into the crater', () => {
  // The fastest ejecta of the point-source law would land past Sedan's reach. Held to it, they piled into one ring at
  // the reach, 16 times its inner neighbour's mass. Nothing is thrown from inside the vent instead (law.ts's ventShare:
  // the mound over the charge goes up and falls back), so the ring just inside the reach holds no more than the mean of
  // the four inside it, as in any thinning deposit.
  const fauld = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.wetSoftRock),
    ground = CRATER_GROUNDS.wetSoftRock,
    spoil = ejectaSpoil(fauld, ground, { smallest: 0.25 }),
    R = fauld.radius,
    rings = Math.floor((THROW_REACH - 1) / 0.5),
    mass = new Float64Array(rings),
    area = new Float64Array(rings);
  let inside = 0;
  for (let r = 0; r < spoil.rows; r++)
    for (let c = 0; c < spoil.columns; c++) {
      const x = spoil.origin[0] + (c + 0.5) * spoil.cell,
        z = spoil.origin[1] + (r + 0.5) * spoil.cell,
        d = Math.hypot(x, z) / R,
        ring = Math.floor((d - 1) / 0.5),
        kg = spoil.mass[c + r * spoil.columns] * spoil.cell * spoil.cell;
      // Cells reaching inside the rim.
      if (d - (Math.SQRT1_2 * spoil.cell) / R < 1) inside += kg;
      if (ring < 0 || ring >= rings) continue;
      mass[ring] += kg;
      area[ring] += spoil.cell * spoil.cell;
    }
  const perArea = Array.from(mass, (m, k) => m / area[k]),
    last = perArea[rings - 1],
    before = perArea.slice(rings - 5, rings - 1).reduce((a, v) => a + v, 0) / 4;
  assert.ok(last <= before, `the ring at the reach ${last} kg/m^2 against ${before} inside it`);
  // The fallback lies inside the crater.
  assert.ok(spoil.ledger.fallback > 0 && inside >= spoil.ledger.fallback * (1 - 1e-9));
  const { ejected, coherent, spoil: broken, fines } = spoil.ledger;
  assert.ok(Math.abs(coherent + broken + fines - ejected) < 1e-12 * ejected);
  // No missile is faster than the reach allows: every block lands within it on the flat.
  for (const b of ejectaBlocks(fauld, ground, { smallest: 0.25 }))
    assert.ok(Math.hypot(...blockLanding(b, [0, 0], () => 0).at) <= THROW_REACH * R + 1e-6);
});

test('the spoil settles: none rests on ground steeper than its repose, and what leaves the walls reaches the floor', () => {
  // A bowl 50 m across its rim and 30 m deep (walls up to 50 degrees) with spoil spread evenly over it, settled at wet
  // clay's 25.5 degree repose (LOW_SPEED_GROUNDS.wetClay, the final wall of Pre-Gondola I Bravo's crater in Bearpaw clay
  // shale, Fleming et al. 1970). Clods on the walls stayed where they landed, stuck to slopes no clod holds on.
  const R = 50,
    D = 30,
    bowl = (x, z) => {
      const r = Math.hypot(x, z);
      return r < R ? -D * (1 - (r * r) / (R * R)) : 0;
    },
    columns = 24,
    cell = 5,
    bins = 2,
    cells = columns * columns,
    field = {
      columns,
      rows: columns,
      cell,
      origin: [-60, -60],
      sizes: [0.25, 0.5, 1],
      mass: new Float64Array(cells).fill(10),
      counts: new Float64Array(cells * bins).fill(3),
      launch: new Float64Array(2 * cells).fill(1),
      ledger: { ejected: 0, coherent: 0, spoil: 10 * cells * cell * cell, fines: 0, offGrid: 0, fallback: 0 },
    },
    repose = LOW_SPEED_GROUNDS.wetClay.repose,
    settled = settleSpoil(field, bowl, repose),
    steep = (i) => {
      const x = -60 + ((i % columns) + 0.5) * cell,
        z = -60 + (Math.floor(i / columns) + 0.5) * cell,
        h = cell / 2;
      return (
        Math.hypot((bowl(x + h, z) - bowl(x - h, z)) / cell, (bowl(x, z + h) - bowl(x, z - h)) / cell) >
        Math.tan(repose)
      );
    },
    kg = (f, keep) => f.mass.reduce((a, m, i) => a + (keep(i) ? m * cell * cell : 0), 0);
  // No spoil rests on a steep cell; what left the steep cells is what the ledger says moved, and it all landed on the
  // flatter ones (the bowl has no edge it could leave by, so none went off the grid).
  assert.equal(kg(settled, steep), 0);
  const left = kg(field, steep),
    gained = kg(settled, (i) => !steep(i)) - kg(field, (i) => !steep(i));
  assert.ok(
    left > 0 && Math.abs(settled.ledger.settled - left) < 1e-9 * left,
    `${settled.ledger.settled} against ${left}`,
  );
  assert.ok(Math.abs(gained - left) < 1e-9 * left && settled.ledger.offGrid === 0);
  assert.equal(
    settled.counts.reduce((a, n) => a + n, 0),
    field.counts.reduce((a, n) => a + n, 0),
  );
  // The floor (within 15 m of the centre) holds more than it was given: the walls' spoil reached it.
  const floor = (i) =>
    Math.hypot(-60 + ((i % columns) + 0.5) * cell, -60 + (Math.floor(i / columns) + 0.5) * cell) < 15;
  assert.ok(kg(settled, floor) > 2 * kg(field, floor));
  // The field given is left as it was; a repose out of range is refused.
  assert.ok(field.mass.every((m) => m === 10));
  assert.throws(
    () => settleSpoil(field, bowl, 2),
    (e) => e.code === 'unsupported',
  );
});

// Spoil heaps no steeper than its repose (KB-SPOIL-HEAP1): settling once sent every steep cell's spoil to the first
// flatter cell down its way, all of it into that one cell, so a crater wall's foot held a column of spoil tens of metres
// high in one cell (Fauld: 96,000 kg/m^2, 50 m of loose rock in a 16 m cell), drawn as clumps of clods on the floor.
// Loose spoil stands no steeper than repose: with its bulk density it now spreads as an apron.
test('settled spoil heaps no steeper than its repose, mass and fragments kept', () => {
  const columns = 21,
    cell = 2,
    bins = 2,
    cells = columns * columns,
    mass = new Float64Array(cells),
    counts = new Float64Array(cells * bins),
    launch = new Float64Array(2 * cells).fill(Number.NaN),
    centre = 10 + 10 * columns;
  // 40 t/m^2 in the middle cell of flat ground: 20 m of spoil at 2,000 kg/m^3 on a 2 m cell.
  mass[centre] = 40000;
  counts[centre * bins] = 300;
  counts[centre * bins + 1] = 12;
  launch[2 * centre] = 5;
  launch[2 * centre + 1] = -3;
  const field = {
      columns,
      rows: columns,
      cell,
      origin: [-21, -21],
      mass,
      sizes: [0.25, 0.5, 1],
      counts,
      launch,
      ledger: { ejected: 0, coherent: 0, spoil: 40000 * cell * cell, fines: 0, offGrid: 0, fallback: 0 },
    },
    repose = LOW_SPEED_GROUNDS.wetClay.repose,
    flat = () => 0,
    settled = settleSpoil(field, flat, repose, 2000),
    depth = (i) => settled.mass[i] / 2000;
  // No neighbouring pair stands steeper than repose (to the 1 mm tolerance).
  for (let i = 0; i < cells; i++)
    for (const [dc, dr] of [
      [1, 0],
      [0, 1],
      [1, 1],
      [1, -1],
    ]) {
      const c = (i % columns) + dc,
        r = Math.floor(i / columns) + dr;
      if (c < 0 || c >= columns || r < 0 || r >= columns) continue;
      const rise = Math.abs(depth(i) - depth(c + r * columns)),
        run = cell * Math.hypot(dc, dr);
      assert.ok(rise <= Math.tan(repose) * run + 1.001e-3, `cell ${i}: ${rise} m over ${run} m`);
    }
  // The heap fell from 20 m to an apron a few metres high; mass, fragments and the launch point are kept.
  assert.ok(depth(centre) < 4, `the middle stands ${depth(centre)} m`);
  const kg = settled.mass.reduce((a, m) => a + m, 0) * cell * cell;
  assert.ok(Math.abs(kg - 40000 * cell * cell) < 1e-6 * kg && settled.ledger.offGrid === 0);
  assert.ok(Math.abs(settled.counts.reduce((a, n, k) => a + (k % bins === 0 ? n : 0), 0) - 300) < 1e-9);
  assert.ok(Math.abs(settled.counts.reduce((a, n, k) => a + (k % bins === 1 ? n : 0), 0) - 12) < 1e-9);
  for (let i = 0; i < cells; i++)
    if (settled.mass[i] > 0)
      assert.ok(Math.abs(settled.launch[2 * i] - 5) < 1e-9 && Math.abs(settled.launch[2 * i + 1] + 3) < 1e-9);
  assert.ok(settled.ledger.settled > 0, 'the ledger counts what spread');
  // Without a bulk density the spoil is a thin cover: flat ground keeps it where it lay.
  assert.equal(settleSpoil(field, flat, repose).mass[centre], 40000);
  assert.throws(
    () => settleSpoil(field, flat, repose, 0),
    (e) => e.code === 'unsupported',
  );
});

test("ejectaSpoil's field carries its loose bulk density: the ground's over its bulking", () => {
  const ground = CRATER_GROUNDS.wetSoftRock,
    field = ejectaSpoil(craterSize(4e6 * TNT, 35, ground), ground, { samples: 1000 });
  assert.equal(field.bulk, ground.density / ground.bulking);
});
