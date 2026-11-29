// EARTH-06, strikes and secondaries: the crater a body digs by Holsapple's impact scaling (IMPACTS, arXiv 2203.07476,
// eq 3, Tables 1 and 2), the blocks a crater throws (Lee et al. 1996's largest, Gault, Shoemaker and Moore 1963's sizes,
// the point-source launch) and, held out, Fauld's secondary craters against Fielder and Guest (Comm. LPL 115, 1968,
// pp. 111-112 and Fig. 1): "a few thousand", most within Roberts's 4 to 11.5 percent of the primary's diameter.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blockLanding,
  CRATER_GROUNDS,
  craterSize,
  ejectaBlocks,
  IMPACT_GROUNDS,
  impactCrater,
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
    blocks = ejectaBlocks(crater, ground, { smallest: 2 }),
    D = 2 * crater.radius,
    B = 0.25 * D ** 0.7,
    ejected = 0.6 * crater.volume * ground.density,
    expected = ejected * (1 - (2 / B) ** 0.4),
    mass = blocks.reduce((s, b) => s + b.mass, 0);
  // The sampled mass within 5 percent of the mass the distribution puts above 2 m (sampling, a few hundred big blocks).
  assert.ok(Math.abs(mass / expected - 1) < 0.05, `${mass} kg against ${expected}`);
  for (const b of blocks) assert.ok(b.diameter >= 2 - 1e-9 && b.diameter <= B + 1e-9);
  // Each at least the rim's speed, at most spallation's v_rim B / l, from inside the crater.
  const rim = 0.78 * Math.sqrt(9.80665 * crater.radius);
  for (const b of blocks)
    assert.ok(b.speed >= rim - 1e-9 && b.speed <= (rim * B) / b.diameter + 1e-9 && b.from <= crater.radius + 1e-9);
  assert.deepEqual(ejectaBlocks(crater, ground, { smallest: 2 }), blocks);
  assert.notDeepEqual(ejectaBlocks(crater, ground, { smallest: 2, seed: 2 })[0], blocks[0]);
  assert.throws(() => ejectaBlocks(crater, ground, { smallest: 0.05 }), /past the limit.*raise smallest/);
});

test('a block lands on the ground: 45 degrees and v^2 / g on the flat, short on a hill, long down a slope', () => {
  const block = { diameter: 1, mass: 1000, speed: 30, azimuth: 0, from: 10 };
  const flat = blockLanding(block, [0, 0], () => 0);
  assert.ok(Math.abs(flat.at[0] - (10 + (30 * 30) / 9.80665)) < 1e-6 && Math.abs(flat.at[1]) < 1e-9);
  assert.ok(Math.abs(flat.speed - 30) < 1e-6 && Math.abs(flat.angle - Math.PI / 4) < 1e-6);
  assert.ok(blockLanding(block, [0, 0], (x) => 0.2 * x).at[0] < flat.at[0]);
  assert.ok(blockLanding(block, [0, 0], (x) => -0.2 * x).at[0] > flat.at[0]);
});

test("held out, Fauld's secondaries: a few thousand over 5 m across; the largest 3.9 percent, under Roberts's 4 (recorded)", () => {
  // 5.34 million lb of TNT 35 m down in waterlogged Mercia Mudstone (Fielder and Guest 1968): its blocks of 2 m and up,
  // each striking the wet soil round it where it lands.
  const crater = craterSize(5.34e6 * lb * TNT, 35, CRATER_GROUNDS.wetSoftRock),
    primary = 2 * crater.radius,
    pits = ejectaBlocks(crater, CRATER_GROUNDS.wetSoftRock, { smallest: 2 }).map((b) => {
      const land = blockLanding(b, [0, 0], () => 0);
      return 2 * impactCrater(b.mass, land.speed, land.angle, IMPACT_GROUNDS.wetSoil, 2100).radius;
    }),
    over5 = pits.filter((d) => d > 5).length,
    largest = Math.max(...pits) / primary;
  assert.ok(over5 >= 1000 && over5 < 10000, `${over5} secondaries over 5 m: "a few thousand"`);
  // A measured miss (docs/limits.md, Craters): compact blocks dig 3.9 % at most, just under the 4 to 11.5 % of Roberts's
  // non-explosive secondaries; Fielder and Guest put Fauld's larger ones, to 20 %, down to live bombs thrown out.
  assert.ok(largest > 0.035 && largest < 0.04, `the largest is ${(100 * largest).toFixed(2)} % of the primary`);
});
