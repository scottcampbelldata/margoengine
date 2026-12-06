// BREAK-04: drag from a projectile's shape, McCoy's MC DRAG (BRL ARBRL-TR-02293, 1981). Checked against the report's
// own printed output for the BRL-1 bullet (Fig. 26) and the 155 mm M549 shell (Fig. 28), against the official G7 table
// from the G7 outline, and for its refusals.
import assert from 'node:assert/strict';
import test from 'node:test';
import { G6_ESTIMATE, G7, G7_SHAPE, G8_ESTIMATE, MCDRAG_MACH, dragCoefficient, mcDrag } from '../dist/ballistics.js';

// The report's printed total drag coefficients at its 24 Mach numbers (to 0.001).
const BRL1 = [
  0.112, 0.111, 0.111, 0.112, 0.113, 0.118, 0.135, 0.158, 0.198, 0.281, 0.313, 0.316, 0.308, 0.297, 0.286, 0.276, 0.267,
  0.258, 0.242, 0.228, 0.209, 0.183, 0.162, 0.145,
];
const M549 = [
  0.129, 0.131, 0.133, 0.137, 0.139, 0.147, 0.162, 0.187, 0.225, 0.309, 0.336, 0.327, 0.319, 0.309, 0.298, 0.288, 0.279,
  0.27, 0.254, 0.239, 0.22, 0.192, 0.169, 0.152,
];
const brl1 = {
  diameter: 0.0057,
  length: 5.48,
  noseLength: 3,
  ogiveRadius: 18.55,
  boattailLength: 1,
  baseDiameter: 0.754,
};
const m549 = {
  diameter: 0.155,
  length: 5.645,
  noseLength: 3.015,
  ogiveRadius: 18.86,
  meplat: 0.09,
  boattailLength: 0.58,
  baseDiameter: 0.848,
  bandDiameter: 1.02,
};

test('McDrag reproduces the report printed BRL-1 and M549 drag, the subsonic boattail rule apart', () => {
  for (const [shape, table] of [
    [brl1, BRL1],
    [m549, M549],
  ]) {
    const law = mcDrag(shape);
    assert.equal(law.mach.length, 25);
    assert.equal(law.mach[0], 0);
    for (let i = 0; i < 24; i++) {
      const m = MCDRAG_MACH[i],
        got = law.cd[i + 1],
        sum =
          law.parts.head[i + 1] +
          law.parts.boattail[i + 1] +
          law.parts.band[i + 1] +
          law.parts.skin[i + 1] +
          law.parts.base[i + 1];
      assert.ok(Math.abs(sum - got) < 1e-12);
      if (m >= 0.9 && m < 1) {
        // Below Mach 1 the report states no boattail rule; Lock's fourth-power rise from the head's critical Mach
        // number lies under the program's by up to 9% of the total (docs/limits.md).
        assert.ok(got <= table[i] + 0.002 && got >= table[i] * 0.905, `Mach ${m}: ${got} against ${table[i]}`);
      } else {
        // Each of five printed parts rounds by 0.0005; Fig. 6's reading adds 0.0006 at most on a 1.02 band. At Mach 1
        // the program carries a transonic meplat term the report does not state, about 0.25 dM^2 (docs/limits.md).
        const meplat = m === 1 ? 0.3 * (shape.meplat ?? 0) ** 2 : 0;
        assert.ok(Math.abs(got - table[i]) <= 0.002 + meplat, `Mach ${m}: ${got} against ${table[i]}`);
      }
    }
  }
});

test('McDrag on the G7 outline against the official G7 table: 11% subsonic, 9% transonic, 4% supersonic rms', () => {
  const law = mcDrag(G7_SHAPE);
  const err = MCDRAG_MACH.map((m, i) => law.cd[i + 1] / dragCoefficient(G7, m) - 1);
  const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
  // The figures docs/limits.md states for G6_ESTIMATE and G8_ESTIMATE.
  assert.ok(rms(err.slice(0, 5)) < 0.115, `subsonic ${rms(err.slice(0, 5))}`);
  assert.ok(rms(err.slice(5, 11)) < 0.095, `transonic ${rms(err.slice(5, 11))}`);
  assert.ok(rms(err.slice(11)) < 0.042, `supersonic ${rms(err.slice(11))}`);
  assert.ok(Math.max(...err.map(Math.abs)) < 0.17);
  // The estimates are drag laws: positive, flat base above the boattailed G7 at Mach 2.
  for (const est of [G6_ESTIMATE, G8_ESTIMATE]) {
    assert.ok(est.cd.every((c) => c > 0.1 && c < 1));
    assert.ok(dragCoefficient(est, 2) > dragCoefficient(law, 2));
  }
  assert.match(G6_ESTIMATE.name, /estimate/);
});

// The BRL aero range's measured drag (the solid curves of McCoy's Figs. 16 and 23), read off the figures by pixel at
// the program's Mach numbers. The reading holds to 0.003: the same trace of each figure's printed-program curve
// meets the printed output to 0.003 at supersonic speeds.
const RANGE = [
  [
    brl1,
    BRL1,
    {
      1.2: 0.331,
      1.3: 0.319,
      1.4: 0.308,
      1.5: 0.298,
      1.6: 0.289,
      1.7: 0.281,
      1.8: 0.273,
      2: 0.258,
      2.2: 0.246,
      2.5: 0.229,
    },
  ],
  [
    m549,
    M549,
    {
      0.6: 0.115,
      0.7: 0.113,
      0.8: 0.117,
      0.85: 0.117,
      0.9: 0.135,
      0.925: 0.147,
      0.95: 0.18,
      0.975: 0.227,
      1: 0.285,
      1.1: 0.333,
      1.2: 0.327,
      1.3: 0.317,
      1.4: 0.305,
      1.5: 0.296,
      1.6: 0.286,
      1.7: 0.278,
      1.8: 0.27,
      2: 0.254,
      2.2: 0.241,
    },
  ],
];

test('McDrag against the BRL aero range: as close to the measured drag as the printed program', () => {
  const band = (m) => (m < 0.9 ? 0 : m <= 1 ? 1 : 2);
  // McCoy's Fig. 25: the program's 1-sigma error against free-flight data is 6% subsonic, 11% transonic, 3% above.
  const sigma = [0.06, 0.11, 0.03];
  const sq = { ours: [0, 0, 0], mccoy: [0, 0, 0], n: [0, 0, 0] };
  for (const [shape, table, range] of RANGE) {
    const law = mcDrag(shape);
    for (const [key, meas] of Object.entries(range)) {
      const m = Number(key),
        i = MCDRAG_MACH.indexOf(m),
        ours = law.cd[i + 1],
        mccoy = table[i],
        b = band(m);
      assert.ok(i >= 0);
      // Within McCoy's stated scatter, or no further off than his own program where it misses (the M549 subsonic,
      // 17% over; the BRL-1 above Mach 2, 6 to 9% under), plus the 0.004 of reading two curves off a figure.
      const bound = Math.max(sigma[b] * meas, Math.abs(mccoy - meas)) + 0.004;
      assert.ok(Math.abs(ours - meas) <= bound, `Mach ${m}: ${ours} against measured ${meas} (bound ${bound})`);
      sq.ours[b] += (ours / meas - 1) ** 2;
      sq.mccoy[b] += (mccoy / meas - 1) ** 2;
      sq.n[b]++;
    }
  }
  // Band by band, ours is within one point of McCoy's printed program (rms over both shells; docs/limits.md).
  for (let b = 0; b < 3; b++) {
    const ours = Math.sqrt(sq.ours[b] / sq.n[b]),
      mccoy = Math.sqrt(sq.mccoy[b] / sq.n[b]);
    assert.ok(ours <= mccoy + 0.01, `band ${b}: ours ${ours} against McCoy ${mccoy}`);
  }
});

test('McDrag refuses shapes beyond the method', () => {
  for (const bad of [
    { ...brl1, noseLength: 0.9 },
    { ...brl1, boattailLength: 1.6, length: 6 },
    { ...brl1, baseDiameter: 0.6 },
    { ...brl1, diameter: 0.5 },
    { ...brl1, ogiveRadius: 8 },
    { ...brl1, length: 3.5 },
    { ...brl1, boattailLength: 0 },
    { ...brl1, meplat: Number.NaN },
  ])
    assert.throws(() => mcDrag(bad), /McDrag/);
});
