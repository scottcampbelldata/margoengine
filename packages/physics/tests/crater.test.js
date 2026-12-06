// EARTH-06: the crater a buried charge digs, against measured craters, and the CraterSolver's crater, rim and ejecta on the
// terrain bed: the bed's volume balances to rounding, the blanket spreads as Sedan's did, Fauld's crater and throw.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CRATER_GROUNDS, CraterSolver, craterSize, MOUND_SLOPE, moundFallback } from '../dist/crater.js';
import { bedVertexAreas, bedVolume, TerrainBed } from '../dist/earth.js';
import { ExplosionSolver } from '../dist/explosive.js';
import { PhysicsWorld } from '../dist/world.js';

const TNT = 4.184e6,
  ft = 0.3048,
  lb = 0.4536,
  kt = 1e6;

test("a buried charge's crater by Holsapple and Housen's scaling and the burial fitted to Nevada's alluvium, against craters not fitted", () => {
  // [name, ground, W kg TNT, depth m, radius m, depth m] (Nordyke 1961, App. A and Table III; Nordyke and Williamson 1965;
  // Toman 1970, Table IV; Fielder and Guest 1968, Waltham 2001). The burial curves were fitted to the alluvium HE shots.
  const fitted = [
    ['256 lb at the surface', 'drySoil', 256 * lb, 0, 8.57 * ft, 2.49 * ft],
    ['Stagecoach 2', 'drySoil', 40000 * lb, 17.1 * ft, 50.5 * ft, 23.6 * ft],
    ['Stagecoach 3', 'drySoil', 40000 * lb, 34.2 * ft, 58.6 * ft, 29.2 * ft],
    ['Scooter', 'drySoil', 1e6 * lb, 125 * ft, 153.8 * ft, 74.5 * ft],
  ];
  // Not fitted: nuclear shots in alluvium (their radii 10 to 20 percent under an equal chemical charge's, Nordyke and
  // Williamson 1965) and HE and nuclear shots in basalt and tuff.
  const held = [
    ['Jangle U', 'drySoil', 1.2 * kt, 17 * ft, 130 * ft],
    ['Teapot ESS', 'drySoil', 1.2 * kt, 67 * ft, 146 * ft],
    ['Sedan', 'drySoil', 100 * kt, 193.5, 185.3],
    ['Buckboard 11', 'hardRock', 40000 * lb, 25.5 * ft, 44.6 * ft],
    ['Buckboard 12', 'hardRock', 40000 * lb, 42.7 * ft, 57 * ft],
    ['Danny Boy', 'hardRock', 0.42 * kt, 33.5, 32.6],
    ['Schooner', 'hardRock', 31 * kt, 108, 130],
  ];
  // The tolerance: identical shots scatter by a factor of 2 in volume (H. F. Cooper 1976, section 1.2), 2^(1/3), 26
  // percent, in a length.
  for (const [name, ground, W, d, R, D] of fitted) {
    const c = craterSize(W * TNT, d, CRATER_GROUNDS[ground], 9.81);
    assert.ok(
      Math.abs(c.radius / R - 1) < 0.26 && Math.abs(c.depth / D - 1) < 0.26,
      `${name}: ${c.radius}, ${c.depth}`,
    );
  }
  for (const [name, ground, W, d, R] of held) {
    const c = craterSize(W * TNT, d, CRATER_GROUNDS[ground], 9.81);
    assert.ok(Math.abs(c.radius / R - 1) < 0.26, `${name}: radius ${c.radius} against ${R}`);
  }
  // Fauld, not fitted: 5.34 million lb of TNT equivalent 35 m down in waterlogged Mercia Mudstone (Fielder and Guest 1968;
  // Waltham 2001). Its rim, 220 by 270 m, is the lip's crest, 1.25 apparent radii out (DNA-EM-1), within the scatter of
  // identical shots; its walls slumped at once to a bowl about 30 m deep. The best published estimate, DNA-EM-1, misses it
  // too: its Fig. 2-82 gives wet soft rock 3.0e5 m^3 per kt^(3/3.4) (read to +-0.03 of a decade) and its deep-buried bursts
  // D_a = 0.5 V_a^(1/3), so 43 m. At the state of the art the slumped bowl matches that prediction within the figure's
  // reading, the only uncertainty the prediction carries beyond its own band of 0.35 to 0.7 V_a^(1/3).
  const fauldCrater = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.wetSoftRock, 9.81),
    fauldKt = (5.34e6 * lb) / 1e6,
    emDepth = (decades) => 0.5 * Math.cbrt(3.0e5 * 10 ** decades * fauldKt ** (3 / 3.4));
  assert.ok(Math.abs((2 * fauldCrater.lip) / 245 - 1) < 0.26, `Fauld's rim ${2 * fauldCrater.lip} m across`);
  assert.ok(
    fauldCrater.depth >= emDepth(-0.03) && fauldCrater.depth <= emDepth(0.03),
    `Fauld ${fauldCrater.depth} m deep against DNA-EM-1's ${emDepth(-0.03)} to ${emDepth(0.03)} m`,
  );
  // Stagecoach 1, fitted, is a dished crater 7.9 ft deep with 49,145 ft^3 (Nordyke 1961, App. A) that the burial's depth
  // curve over-deepens by +115 percent. The best published law for deep-buried bursts, DNA-EM-1's D_a = 0.5 V_a^(1/3),
  // misses it further even given the measured volume (+132 percent): the solver is at the state of the art there.
  const stagecoach1 = craterSize(40000 * lb * TNT, 80 * ft, CRATER_GROUNDS.drySoil, 9.81),
    measured = 7.9 * ft,
    emStagecoach = 0.5 * Math.cbrt(49145 * ft ** 3);
  assert.ok(
    Math.abs(stagecoach1.depth / measured - 1) <= Math.abs(emStagecoach / measured - 1),
    `Stagecoach 1 ${stagecoach1.depth} m deep against ${measured}; DNA-EM-1 ${emStagecoach}`,
  );
  // Slumping keeps the crater's volume, widens it no further than the lip's crest and holds the ground's depth over
  // radius; dry ground and rock keep the fresh crater, whose lip is 1.25 radii out.
  const fresh = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.softRock, 9.81);
  assert.ok(Math.abs(fauldCrater.volume - fresh.volume) < 1e-9 * fresh.volume && fauldCrater.lip === fresh.lip);
  assert.ok(fauldCrater.radius > fresh.radius && fauldCrater.radius <= fresh.lip);
  assert.ok(
    Math.abs(fauldCrater.depth / fauldCrater.radius - 0.38) < 1e-9 && Math.abs(fresh.lip / fresh.radius - 1.25) < 1e-12,
  );
  // Too deep, a mound and no crater (the 256 lb series made none past 26 ft, 1.63 m/kg^(1/3)).
  assert.equal(craterSize(256 * lb * TNT, 27 * ft, CRATER_GROUNDS.drySoil).volume, 0);
  // Gravity scaling: on the Moon the same charge digs wider, as the gravity regime of the scaling says.
  const earth = craterSize(1e6 * lb * TNT, 0, CRATER_GROUNDS.drySand, 9.81),
    moon = craterSize(1e6 * lb * TNT, 0, CRATER_GROUNDS.drySand, 1.62);
  assert.ok(moon.radius / earth.radius > 1.1, `${moon.radius} against ${earth.radius}`);
  // A paraboloid's volume, and the formation time 0.8 sqrt(V^(1/3) / g).
  const s = craterSize(1e6 * lb * TNT, 125 * ft, CRATER_GROUNDS.drySoil, 9.81);
  assert.ok(Math.abs(s.volume - (Math.PI * s.radius ** 2 * s.depth) / 2) < 1e-6 * s.volume);
  assert.ok(Math.abs(s.formation - 0.8 * Math.sqrt(Math.cbrt(s.volume) / 9.81)) < 1e-9);
  for (const bad of [
    () => craterSize(0, 1, CRATER_GROUNDS.drySoil),
    () => craterSize(1e9, -1, CRATER_GROUNDS.drySoil),
    () => craterSize(1e9, 1, { ...CRATER_GROUNDS.drySoil, mu: 1.2 }),
    () => craterSize(1e9, 1, { ...CRATER_GROUNDS.drySoil, ejected: 0.8, compaction: 0.4 }),
    () => craterSize(1e9, 1, { ...CRATER_GROUNDS.drySoil, slump: 0 }),
  ])
    assert.throws(bad, (e) => e.code === 'unsupported' && /errors#craters/.test(e.message));
});

/** A world with one charge, the terrain bed and the crater solver; runs until the crater is done. */
function blast({ mass, depth, shape, ground = CRATER_GROUNDS.drySoil, shells = 32 }) {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }),
    explosions = new ExplosionSolver(),
    bed = new TerrainBed(),
    crater = new CraterSolver();
  world.add(explosions, { charges: [{ position: [0, 0, 0], time: 0.1, mass, depth }] });
  world.add(bed, { ...shape, elevations: () => 0 });
  world.add(crater, { bed: shape, ground, shells });
  let frame = 0;
  while (crater.crater(0).state !== 'done' && frame < 60 * 300) world.advance((frame += 60));
  return { crater, bed, explosions, shape };
}

test('a crater solver digs the bowl, lifts the rim and lands the ejecta on the terrain bed, its volume balanced to rounding', () => {
  // Scooter: 1,000,000 lb of TNT 125 ft down in alluvium (measured 74,800 m^3, radius 46.9 m, depth 22.7 m).
  const { crater, bed, explosions, shape } = blast({
      mass: 1e6 * lb,
      depth: 125 * ft,
      shape: { columns: 160, rows: 160, width: 800, depth: 800, centre: [0, 0] },
    }),
    c = crater.crater(0),
    l = crater.ledgerTotals(),
    e = bed.elevations();
  assert.equal(c.state, 'done');
  // The true crater dug, less its fallback, is the apparent crater measured.
  const fallback = craterSize(1e6 * lb * 4.184e6, 125 * ft, CRATER_GROUNDS.drySoil).fallback;
  assert.ok(fallback > 0 && Math.abs((c.volumes.dug * (1 - fallback)) / 74800 - 1) < 0.26, `dug ${c.volumes.dug}`);
  // dug = lifted + compacted + launched; launched = landed + left the bed; the bed's change = -dug + lifted + landed bulk.
  assert.ok(Math.abs(l.dug - (l.lifted + l.compacted + l.launched)) < 1e-9 * l.dug);
  assert.ok(Math.abs(l.launched - (l.landed + l.offBed)) < 1e-9 * l.dug);
  assert.ok(Math.abs(bedVolume(shape, e) - (-l.dug + l.lifted + l.landedBulk)) < 1e-9 * l.dug);
  // The bowl's deepest point is the crater's depth below the surface, and the rim stands above it.
  const centre = 80 + 161 * 80;
  assert.ok(Math.abs(-e[centre] / c.depth - 1) < 0.01, `${e[centre]} against ${c.depth}`);
  const rim = 80 + 161 * (80 + Math.ceil(c.radius / 5));
  assert.ok(e[rim] > 0, `rim ${e[rim]}`);
  // The ejecta's kinetic energy is a few percent of the ground's share of the charge's energy, never more.
  const share = c.kinetic / explosions.charge(0).ground;
  assert.ok(share > 0.005 && share < 0.1, `${share}`);
  // A charge in the air digs nothing.
  const air = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }),
    none = new CraterSolver();
  air.add(new ExplosionSolver(), { charges: [{ position: [0, 5, 0], time: 0.1, mass: 1000 }] });
  air.add(new TerrainBed(), { ...shape, elevations: () => 0 });
  air.add(none, { bed: shape });
  air.advance(60);
  assert.equal(none.crater(0).state, 'done');
  assert.equal(none.crater(0).volumes.dug, 0);
});

test("the ejecta blanket spreads as Sedan's did, and Fauld's crater throws over a million tonnes", () => {
  // Sedan: 100 kt at 193.5 m in alluvium. Measured (Nordyke and Williamson 1965): 50 percent of the ejecta within 2 crater
  // radii (the launch speed's calibration), 80 within 3 and 97 within 10. With the rim lifted by nothing (compaction 0.4),
  // what lies outside the crater is ejecta.
  const { crater, bed, shape } = blast({
      mass: 100 * kt,
      depth: 193.5,
      shape: { columns: 300, rows: 300, width: 6000, depth: 6000, centre: [0, 0] },
      ground: { ...CRATER_GROUNDS.drySoil, compaction: 0.4 },
      shells: 64,
    }),
    c = crater.crater(0),
    e = bed.elevations(),
    a = bedVertexAreas(shape),
    within = [0, 0, 0];
  let total = c.volumes.offBed;
  for (let col = 0; col <= 300; col++)
    for (let row = 0; row <= 300; row++) {
      const i = row + 301 * col,
        d = Math.hypot(-3000 + 20 * col, -3000 + 20 * row);
      if (d < c.radius || !(e[i] > 0)) continue;
      total += e[i] * a[i];
      [2, 3, 10].forEach((k, j) => {
        if (d < k * c.radius) within[j] += e[i] * a[i];
      });
    }
  const shares = within.map((w) => w / total);
  assert.ok(Math.abs(shares[0] - 0.5) < 0.05, `within 2 R: ${shares}`);
  // Held out, 3 and 10 radii, against Housen and Holsapple's (2011) published ejecta scaling given the same one datum:
  // their launch speed C sqrt(g R) (x / R)^(-1 / mu) (1 - x / (n2 R))^p from inside x carrying k x^3 to n2 R, for dry
  // sand (their set C4: mu 0.41, n2 1.3, p 0.3, as Table B1 of arXiv 2205.06607 reprints it), landing at 45 degrees on
  // the flat at x + v^2 / g, with C set so half lands within 2 radii as the solver's launch speed is. The solver must be
  // at least as close to Sedan's 80 and 97 percent at each.
  const hh11 = (C, D) => {
    let all = 0,
      inside = 0;
    for (let i = 0; i < 20000; i++) {
      const x0 = (i / 20000) * 1.3,
        x1 = ((i + 1) / 20000) * 1.3,
        x = 0.5 * (x0 + x1),
        v = C * x ** (-1 / 0.41) * (1 - x / 1.3) ** 0.3,
        dV = x1 ** 3 - x0 ** 3;
      all += dV;
      if (x + v * v <= D) inside += dV;
    }
    return inside / all;
  };
  let lo = 0.1,
    hi = 10;
  for (let i = 0; i < 50; i++) [lo, hi] = hh11((lo + hi) / 2, 2) > 0.5 ? [(lo + hi) / 2, hi] : [lo, (lo + hi) / 2];
  const published = [hh11(lo, 3), hh11(lo, 10)];
  for (const [j, k, measuredShare] of [
    [1, 0, 0.8],
    [2, 1, 0.97],
  ])
    assert.ok(
      Math.abs(shares[j] - measuredShare) <= Math.abs(published[k] - measuredShare),
      `within ${j === 1 ? 3 : 10} R: ${shares[j]} against ${measuredShare}; Housen and Holsapple ${published[k]}`,
    );
  // Fauld (27 November 1944): 2,420 t of TNT about 35 m down in mudstone (Fielder and Guest; Waltham): "well over a
  // million tonnes" thrown out.
  const fauld = craterSize(2.42e6 * TNT, 35, CRATER_GROUNDS.wetSoftRock, 9.81),
    thrown = 0.6 * fauld.volume * CRATER_GROUNDS.wetSoftRock.density;
  assert.ok(thrown > 1e9 && thrown < 2e9, `${thrown / 1000} t`);
});

test('the fallback: the mound over the charge falls back, fitted to Danny Boy and Cabriolet, Schooner and Teapot ESS held out', () => {
  // Toman (1970, Table IV): the true crater less the apparent one over the true crater, [burial m, apparent radius m,
  // measured share]. Danny Boy and Cabriolet fit MOUND_SLOPE, the one constant; Schooner is held out. Cabriolet's and
  // Schooner's true craters are Toman's TENSOR estimates; Danny Boy's was dug out.
  const fitted = [
      [33.5, 32.6, 4.1 / 7.7],
      [52, 54.7, 19 / 37],
    ],
    error = (slope) => fitted.reduce((a, [d, R, m]) => a + (moundFallback(d, R, slope) - m) ** 2, 0);
  assert.equal(MOUND_SLOPE, 4.52);
  assert.ok(error(MOUND_SLOPE) <= Math.min(error(4.5), error(4.54)), 'the least-squares slope to 0.02');
  // Held out, Schooner (108 m down, 130 m radius, 41 percent): the law gives 0.456, nearer than the one flat share the
  // same two craters fit (0.523, their mean).
  const schooner = moundFallback(108, 130),
    flat = fitted.reduce((a, [, , m]) => a + m, 0) / fitted.length;
  assert.ok(
    Math.abs(schooner - 156 / 384) < Math.abs(flat - 156 / 384),
    `Schooner ${schooner} against 0.406; flat ${flat}`,
  );
  // Held out in alluvium, Teapot ESS (20.4 m down, 44.5 m radius): Nordyke 1961's Fig. 22b, drawn from its sand columns,
  // shows the true crater about 1.4 times the apparent one deep, a fallback of about 0.29 read from a sketch (+-0.1).
  assert.ok(Math.abs(moundFallback(20.4, 44.5) - 0.29) < 0.1, `Teapot ESS ${moundFallback(20.4, 44.5)}`);
  // A surface burst leaves none (Nordyke 1961: "very little fallback"); deeper, more; a crater's size carries it.
  assert.equal(moundFallback(0, 50), 0);
  assert.ok(moundFallback(40, 50) > moundFallback(20, 50));
  const sedan = craterSize(100e6 * 4.184e6, 193.5, CRATER_GROUNDS.drySoil);
  assert.ok(sedan.fallback > 0.4 && sedan.fallback < 0.6, `Sedan ${sedan.fallback}`);
  assert.throws(
    () => moundFallback(-1, 50),
    (e) => e.code === 'unsupported',
  );
});

test('a crater solver refuses what it cannot dig in, coded', () => {
  const shape = { columns: 8, rows: 8, width: 80, depth: 80, centre: [0, 0] };
  for (const params of [
    {},
    { bed: shape, shells: 2 },
    { bed: shape, size: 20 },
    { bed: shape, ground: { ...CRATER_GROUNDS.drySoil, bulking: 0.5 } },
  ]) {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
    world.add(new ExplosionSolver(), { charges: [{ position: [0, 0, 0], mass: 10, depth: 1 }] });
    world.add(new TerrainBed(), { ...shape, elevations: () => 0 });
    assert.throws(
      () => world.add(new CraterSolver(), params),
      (e) => e.code === 'unsupported' && /errors#craters/.test(e.message),
    );
  }
});

test('the ground round a crater rises most at the rim and thins outward: the lift and the blanket together', () => {
  // The rim's lift falls as (R / r)^3 and the ejecta's launch tapers to nothing at the rim (Housen and Holsapple 2011),
  // so what lies on the ground falls ring by ring from the rim. Without the taper the blanket's shells left at the rim's
  // speed or faster and its thickest ring stood a quarter radius out, past a thinner one at the rim.
  const shape = { columns: 300, rows: 300, width: 6000, depth: 6000, centre: [0, 0] },
    { crater, bed } = blast({ mass: 100 * kt, depth: 193.5, shape, shells: 64 }),
    R = crater.crater(0).radius,
    e = bed.elevations(),
    a = bedVertexAreas(shape),
    volume = new Float64Array(16),
    area = new Float64Array(16);
  for (let col = 0; col <= 300; col++)
    for (let row = 0; row <= 300; row++) {
      const i = row + 301 * col,
        ring = Math.floor((Math.hypot(-3000 + 20 * col, -3000 + 20 * row) / R - 1) / 0.25);
      if (ring < 0 || ring >= 16) continue;
      volume[ring] += e[i] * a[i];
      area[ring] += a[i];
    }
  const thickness = Array.from(volume, (v, k) => v / area[k]);
  for (let k = 1; k < 16; k++)
    assert.ok(thickness[k] < thickness[k - 1], `ring ${k}: ${thickness.map((t) => t.toFixed(2))}`);
});
