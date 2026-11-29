// Rock a charge throws (FIRE-05), against civil blasting measurements: Roth's flyrock velocities from granite bench faces
// (US Bureau of Mines OFR 77-81, 1979, Table 2) and his observed flyrock ranges from production mine shots (Table 4), and
// Stagg's fully screened dolomite bench blasts (Int. J. Surface Mining 1(4), 1987, Table 2).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DRAG_WORDS,
  kuzRamMedian,
  MASSIVE_DOLOMITE,
  rockFactor,
  fragmentDrag,
  flyFragments,
  machDragTable,
  MACH_STEPS,
  NEWTON_SPHERE_DRAG,
  newtonDragCorrection,
  ROCK_THROW,
  ROCK_UNIFORMITY,
  rockFragmentSize,
  rockThrowSpeed,
  SOUND_SPEED,
} from '../dist/explosive.js';

// Roth's Table 2: [reference, observed v^2 (m/s)^2 normalized to sqrt(2E) = D/3 = 2300 m/s, c/m x 1e4]. Rows Roth did not
// use (his footnote c) are left out. The law's constants were refitted on References 4 and 15; 16 and 5 are held out.
const TABLE2 = [
  [15, 1050, 4.68],
  [15, 234, 2.25],
  [15, 254, 2.18],
  [15, 174, 1.95],
  [15, 104, 1.96],
  [15, 94, 1.8],
  [15, 90.3, 2.1],
  [4, 480, 2.54],
  [4, 3730, 11.7],
  [4, 5695, 18.32],
  [4, 28500, 83.27],
  [16, 349, 2.53],
  [16, 753, 3.17],
  [16, 1202, 4.93],
  [5, 3885, 12.86],
  [5, 2304, 9.92],
  [5, 4826, 17.32],
];

test("Roth's granite flyrock: fitted on two sources, the held-out sources' velocities fall within the fit's own scatter", () => {
  const error = ([, v2, cm]) => rockThrowSpeed(2300, cm * 1e-4, 'granite') / Math.sqrt(v2) - 1;
  const fit = TABLE2.filter(([ref]) => ref === 4 || ref === 15);
  const held = TABLE2.filter(([ref]) => ref === 16 || ref === 5);
  const scatter = Math.sqrt(fit.reduce((a, row) => a + error(row) ** 2, 0) / fit.length);
  for (const row of held)
    assert.ok(
      Math.abs(error(row)) < scatter,
      `reference ${row[0]} at c/m ${row[2]}e-4: ${error(row)}, scatter ${scatter}`,
    );
  // Below c/m = lambda / kappa (1.5e-4) rock breaks but is not thrown, as Roth found.
  assert.equal(rockThrowSpeed(2300, 1.4e-4, 'granite'), 0);
  assert.ok(Math.abs(ROCK_THROW.granite.lambda / ROCK_THROW.granite.kappa - 1.53e-4) < 1e-6);
});

// Table 4 (p. 26): vertical-face shots with an observed range, not shale and not bench tops. [rock, c/m x 1e4,
// sqrt(2E) ft/s, observed range ft]. Neither law used these shots.
const SHOTS = [
  ['granite', 2.9, 6350, 325],
  ['granite', 2.18, 6710, 100],
  ['granite', 2.71, 6710, 100],
  ['granite', 5.2, 6200, 300],
  ['granite', 2.42, 6480, 50],
  ['limestone', 4.52, 6580, 300],
  ['limestone', 4.2, 6550, 350],
  ['limestone', 9.4, 6580, 900],
  ['limestone', 3.78, 4670, 120],
  ['limestone', 4.24, 6450, 250],
];
const FT = 0.3048;

test("Roth's production mine shots: the thrown rock's 45-degree range against the observed flyrock range", () => {
  const shots = SHOTS,
    ft = FT;
  const logs = shots.map(([rock, cm, gurney, observed]) => {
    const v = rockThrowSpeed(gurney * ft, cm * 1e-4, rock);
    return Math.log((v * v) / 9.81 / (observed * ft));
  });
  const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
  const spread = Math.sqrt(logs.reduce((a, b) => a + (b - mean) ** 2, 0) / (logs.length - 1));
  // Bounds from the shots' own scatter: the mean within two standard errors, every shot within 2.5 spreads.
  assert.ok(Math.abs(mean) < (2 * spread) / Math.sqrt(logs.length), `mean log ratio ${mean}, spread ${spread}`);
  for (const value of logs) assert.ok(Math.abs(value - mean) < 2.5 * spread, `shot log ratio ${value}`);
});

// Stagg's Table 2: pounds of rock in each screen fraction, from -3/16 in up to 12 to 24 in, for 19 shots.
const SIEVES = [3 / 16, 3 / 8, 3 / 4, 1.5, 3, 6, 12];
const STAGG = [
  [208, 243, 268, 535, 639, 1389, 1607, 241],
  [172, 243, 263, 570, 675, 1987, 2022, 241],
  [215, 237, 258, 498, 523, 1628, 1941, 159],
  [188, 216, 257, 466, 596, 1656, 1745, 117],
  [196, 182, 196, 356, 421, 1197, 1173, 1415],
  [232, 259, 320, 552, 631, 1372, 2100, 172],
  [305, 318, 391, 587, 572, 1149, 800, 0],
  [233, 255, 298, 557, 639, 1521, 1147, 0],
  [238, 238, 276, 452, 516, 1550, 1857, 520],
  [217, 240, 253, 541, 612, 1911, 1718, 266],
  [167, 182, 208, 466, 521, 1657, 2092, 462],
  [244, 250, 246, 471, 512, 1607, 2019, 536],
  [242, 247, 309, 522, 630, 1801, 1546, 446],
  [246, 275, 342, 522, 590, 1197, 876, 0],
  [202, 234, 302, 548, 635, 1219, 911, 0],
  [203, 194, 198, 377, 449, 1132, 1507, 688],
  [268, 235, 258, 454, 501, 1131, 1022, 143],
  [71, 60, 61, 123, 138, 364, 550, 178],
  [295, 249, 270, 486, 541, 1060, 1110, 422],
];
const passing = (weights) => {
  const total = weights.reduce((a, b) => a + b, 0);
  let sum = 0;
  return SIEVES.map((_, i) => (sum += weights[i]) / total);
};
// The best one-scale fit of a passing curve, and its rms misfit (a log scan of the scale).
function bestScale(points, curve) {
  let best = Infinity;
  for (let lx = -1; lx < 2; lx += 0.001) {
    const scale = 10 ** lx;
    const e = points.reduce((a, p, i) => a + (curve(SIEVES[i], scale) - p) ** 2, 0);
    if (e < best) best = e;
  }
  return Math.sqrt(best / points.length);
}

test("Stagg's screened muckpiles: Rosin-Rammler with Stagg's uniformity holds the held-out shots; Mott's distribution does not", () => {
  // The uniformity was fitted on the even-numbered shots; the odd ones are held out, fitted by their size scale alone.
  const rr = (x, xc) => 1 - Math.exp(-((x / xc) ** ROCK_UNIFORMITY));
  const fit = STAGG.filter((_, i) => i % 2 === 0).map((w) => bestScale(passing(w), rr));
  const held = STAGG.filter((_, i) => i % 2 === 1).map((w) => bestScale(passing(w), rr));
  const worst = Math.max(...fit);
  for (const e of held) assert.ok(e < worst, `held-out rms ${e} against the fit's worst ${worst}`);
  // Mott's N(>m) = N0 exp(-sqrt(m/mu)), as a mass passing size x (m ~ x^3): 1 - e^-u (1 + u + u^2/2), u = (x/x0)^(3/2).
  const mott = (x, x0) => {
    const u = (x / x0) ** 1.5;
    return 1 - Math.exp(-u) * (1 + u + (u * u) / 2);
  };
  for (const w of STAGG) assert.ok(bestScale(passing(w), mott) > 0.1, 'Mott misses blasted rock');
  // The sampler: a fraction q of the mass passes rockFragmentSize(q).
  const xc = 0.1;
  for (const q of [0.1, 0.5, 0.9]) assert.ok(Math.abs(rr(rockFragmentSize(q, xc), xc) - q) < 1e-12);
});

// The rock's best Rosin-Rammler size scale for a shot's passing curve, inches (the same log scan).
function scaleOf(points) {
  let best = Infinity,
    at = 0;
  for (let lx = -1; lx < 2; lx += 0.001) {
    const scale = 10 ** lx;
    const e = points.reduce((a, p, i) => a + (1 - Math.exp(-((SIEVES[i] / scale) ** ROCK_UNIFORMITY)) - p) ** 2, 0);
    if (e < best) [best, at] = [e, scale];
  }
  return at;
}

test("Roth's mine shots flown through the air: rock of Stagg's measured size, with its shape's drag, lands within the shots' scatter", () => {
  // Roth (p. 21) took vacuum arcs because "the effects of air friction are quite small for typical flyrock sizes"; here the
  // rock flies with the drag the engine gives it. Its size is the median of Stagg's nineteen fitted size scales, its
  // shape the default impact fragment's, its density 2600 kg/m^3.
  const scales = STAGG.map((w) => scaleOf(passing(w))).sort((a, b) => a - b);
  const x = scales[9] * 0.0254;
  assert.ok(x > 0.05 && x < 0.5, `Stagg's median size ${x} m`);
  const density = 2600,
    air = 1.225;
  const cd = NEWTON_SPHERE_DRAG * newtonDragCorrection({}, density / air);
  const m = (density * Math.PI * x ** 3) / 6;
  const row = fragmentDrag(air, cd, x, m);
  const range = (v) => {
    const f = new Float64Array([0, 0, 0, v * Math.SQRT1_2, v * Math.SQRT1_2, 0, m, 1]);
    for (let k = 0; k < 100000 && f[7] === 1; k++)
      flyFragments(
        f,
        Float64Array.from(row),
        new Float64Array(1),
        1,
        1 / 240,
        k / 240,
        [0, -9.81, 0],
        0,
        null,
        machDragTable(),
        MACH_STEPS / SOUND_SPEED,
      );
    assert.equal(f[7], 2, 'it lands');
    return f[0];
  };
  const vacuum = [],
    dragged = [];
  for (const [rock, cm, gurney, observed] of SHOTS) {
    const v = rockThrowSpeed(gurney * FT, cm * 1e-4, rock);
    vacuum.push(Math.log((v * v) / 9.81 / (observed * FT)));
    dragged.push(Math.log(range(v) / (observed * FT)));
  }
  const mean = dragged.reduce((a, b) => a + b, 0) / dragged.length;
  const spread = Math.sqrt(
    vacuum.reduce((a, b) => a + (b - vacuum.reduce((p, q) => p + q, 0) / vacuum.length) ** 2, 0) / (vacuum.length - 1),
  );
  // The same bounds as the vacuum check: the mean within two standard errors, every shot within 2.5 spreads.
  assert.ok(Math.abs(mean) < (2 * spread) / Math.sqrt(dragged.length), `mean log ratio ${mean}, spread ${spread}`);
  for (const value of dragged) assert.ok(Math.abs(value - mean) < 2.5 * spread, `shot log ratio ${value}`);
  // And the drag is small, as Roth found: it shortens every range by less than the shots' own scatter.
  for (let i = 0; i < SHOTS.length; i++) {
    assert.ok(dragged[i] < vacuum[i], 'drag shortens the range');
    assert.ok(vacuum[i] - dragged[i] < spread, `shot ${i}: drag takes ${vacuum[i] - dragged[i]} of ${spread}`);
  }
  assert.equal(DRAG_WORDS, row.length);
});

test("Kuz-Ram's median size, rock factor rated from Stagg's dolomite, against his 18 screened muckpiles with nothing fitted", () => {
  // Stagg (1987): 144 g of 60 % extra-high-density dynamite a hole, 15 in burden, 45 in bench, 21 or 30 in spacing (Table
  // 1; RS-23 was a single hole and is left out). The dolomite: specific gravity 2.65, P and S waves 14,800 and 8,100 ft/s,
  // massive, three horizontal bedding planes in the bench and no joints.
  const spacing = {
    3: 30,
    4: 30,
    5: 30,
    6: 30,
    9: 21,
    10: 21,
    11: 21,
    12: 21,
    13: 30,
    14: 30,
    15: 30,
    16: 30,
    17: 30,
    18: 21,
    19: 21,
    21: 21,
    22: 21,
    24: 21,
  };
  // STAGG's rows, in Table 2's order; RS-23, the single hole, is skipped.
  const shots = [3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24];
  const ft = 0.3048,
    inch = 0.0254;
  const vp = 14800 * ft,
    vs = 8100 * ft;
  const modulus = (2650 * vs * vs * (3 * vp * vp - 4 * vs * vs)) / (vp * vp - vs * vs);
  assert.ok(Math.abs(modulus - MASSIVE_DOLOMITE.modulus) < 0.05e9, `E ${modulus}`);
  const A = rockFactor(MASSIVE_DOLOMITE);
  assert.ok(Math.abs(A - 0.06 * (50 + 50 + 10 + (25 * 2.65 - 50) + 41.6 / 3)) < 1e-12, `A ${A}`);
  // Each shot's measured median: the 50 % point of its passing curve, log-linear between screens (24 in the largest).
  const sieves = [...SIEVES, 24];
  const median = (weights) => {
    const total = weights.reduce((a, b) => a + b, 0);
    let sum = 0;
    const passing = weights.map((w) => (sum += w) / total);
    const i = passing.findIndex((p) => p >= 0.5);
    const lo = passing[i - 1],
      x0 = sieves[i - 1];
    return Math.exp(Math.log(x0) + ((Math.log(sieves[i]) - Math.log(x0)) * (0.5 - lo)) / (passing[i] - lo));
  };
  // The 60 % extra dynamite's weight strength against ANFO: 112 (a 60 % extra gelatin's bulk strength 195 at 1.43 g/cc,
  // ANFO 0.82) to 120 (a commercial extra gelatin's data sheet); both ends are checked.
  for (const strength of [112, 120]) {
    const logs = STAGG.filter((_, k) => shots[k] !== 23).map((weights, k) => {
      const shot = shots.filter((n) => n !== 23)[k];
      const powder = 0.144 / (15 * inch * spacing[shot] * inch * 45 * inch);
      return Math.log((median(weights) * inch) / kuzRamMedian(A, powder, 0.144, strength));
    });
    const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
    const spread = Math.sqrt(logs.reduce((a, x) => a + (x - mean) ** 2, 0) / (logs.length - 1));
    // The mean within two standard errors of the shots' own spread (their delays scatter them; Kuz-Ram has no delay).
    assert.ok(
      Math.abs(mean) < (2 * spread) / Math.sqrt(logs.length),
      `strength ${strength}: mean ${mean}, spread ${spread}`,
    );
  }
  assert.throws(() => rockFactor({ ...MASSIVE_DOLOMITE, modulus: 60e9 }), /strength/);
});
