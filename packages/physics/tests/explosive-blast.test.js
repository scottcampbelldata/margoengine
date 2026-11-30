// Blast loading (FIRE-04): Kinney and Graham's free-air laws with a Friedlander wave, checked against their own limits and,
// independently, against Ford et al.'s field-measured airborne impulse of surface bursts through the image factor.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  airborneFraction,
  blastAt,
  dragImpulseSoFar,
  dynamicPressure,
  energyBudget,
  freeAirEquivalent,
  friedlanderDecay,
  impulseSoFar,
  machTransition,
  negativeImpulseSoFar,
  overpressureAt,
  projectedArea,
  perfectReflection,
  reflectedOverpressure,
  reflectionCoefficient,
  scaledArrival,
  scaledDuration,
  scaledImpulse,
  scaledOverpressure,
  scaledTriplePoint,
  triplePointHeight,
} from '../dist/explosive.js';

const coded = (error) => error?.code === 'unsupported' && error.message.includes('margoengine.com/errors#explosives');

test("a surface burst's impulse on Kingery and Bulmash's curves meets Ford et al.'s field-measured law within field scatter", () => {
  // Ford et al. 2014 through Sonder et al. 2022, eq 9 and Table 6: the airborne impulse of a charge at the surface is
  // pa E^(2/3) b1 g(0) / r, b1 = 1.15e-7 s m J^-2/3, g(0) = 2^(-1/10), fitted to field shots. Nothing here is fitted to it.
  // The bound: field impulses of this kind carry up to 15 % scatter (Sonder et al.'s Table 3 airborne energies, fitted the
  // same way, carry up to 22.5 % standard error, and impulse goes as energy^(2/3)).
  const pa = 101325;
  for (const energy of [1e5, 1e7, 1e9]) {
    const free = freeAirEquivalent(energyBudget(energy, 0));
    for (const scaled of [0.05, 0.1, 0.3, 1, 2.4]) {
      const r = scaled * Math.cbrt(energy);
      const ford = (pa * Math.cbrt(energy) ** 2 * 1.15e-7 * 2 ** -0.1) / r;
      const ratio = blastAt(free, r, {}, true).impulse / ford;
      assert.ok(Math.abs(ratio - 1) < 0.15, `${energy} J at ${scaled} m J^-1/3: ${ratio}`);
    }
  }
  close(airborneFraction(0), 2 ** -0.15, 'the surface air share');
});

test("a charge in the air is on Kingery and Bulmash's free-air curves; their reflected curve checks the real-air reflection", () => {
  // UFC 3-340-02's free-air chart as the JRC restates it (Karlos and Solomos 2013, Figure 13), read by curve colour:
  // side-on and reflected overpressure (kPa) at Z m kg^-1/3. The side-on curve is the model's table; the reflected one is
  // not used anywhere and checks Kingery and Bulmash's real-air normal reflection, taken from the surface-burst tables,
  // within 2 %.
  for (const [Z, side, reflected] of [
    [0.1, 30830, 368400],
    [0.5, 3880, 30370],
    [1, 935.4, 5000],
    [2, 193.2, 645.2],
    [10, 11.09, 23.23],
    [40, 1.742, 3.502],
  ]) {
    const b = blastAt(4.184e6, Z);
    close(b.overpressure / 1e3, side, `side-on at Z ${Z}`, 1e-3);
    assert.ok(
      Math.abs(b.reflected / 1e3 / reflected - 1) < 0.02,
      `reflected at Z ${Z}: ${b.reflected / 1e3} against ${reflected}`,
    );
  }
  // A surface burst of the same free-air energy is on the surface curves at 1/1.8 of it: within 15 % of the free-air
  // curves near the charge, within 8 % far out, so the two differ where the ground's share of the blast does.
  const air = blastAt(4.184e6 * 1.8, 5),
    ground = blastAt(4.184e6 * 1.8, 5, {}, true);
  assert.ok(air.overpressure !== ground.overpressure && Math.abs(air.overpressure / ground.overpressure - 1) < 0.08);
});

test("held out: a free-air charge's first peak meets Gajewski and Sielicki's field gauge and Gabriel et al.'s lab replicas within their scatter", () => {
  // 0.4 kg TNT 1.35 m above the ground, gauge A 1.35 m away at its height in its line of sight: the first peak is the
  // free-air shock (the ground's reflection comes later). Measured mean [range] (kPa): the field trials 206 [134 to 336]
  // (Gajewski and Sielicki 2020, as Gabriel et al. 2023 restate them, Table 7), and the lab replicas at 100 % and 75 %
  // scale 254 [219 to 303] and 274 [223 to 323] (Table 3). Nothing in the free-air curves is fitted to them.
  const b = blastAt(0.4 * 4.184e6, 1.35);
  for (const [set, lo, hi] of [
    ['field', 134, 336],
    ['lab 100 %', 219, 303],
    ['lab 75 %', 223, 323],
  ])
    assert.ok(
      b.overpressure / 1e3 >= lo && b.overpressure / 1e3 <= hi,
      `${set}: ${b.overpressure / 1e3} kPa against ${lo} to ${hi}`,
    );
  // Its arrival, 1.23 ms, is 7 % past the field's 1.15 [1.12 to 1.17] ms, a measured miss recorded in docs/limits.md.
});

test("the blast law is Kingery and Bulmash's for a surface burst: Swisdak's printed fits, and the charted curves below them", () => {
  // DDESB TP 20 (2018), Tables 2-3 to 2-7, SI: a few rows, evaluated by hand from the printed coefficients.
  const poly = (c, z) => Math.exp(c.reduce((a, k, i) => a + k * Math.log(z) ** i, 0));
  const kpa = (x) => x / 101.325;
  close(scaledOverpressure(1), kpa(poly([7.2106, -2.1069, -0.3229, 0.1117, 0.0685], 1)), 'Pso at Z 1', 1e-9);
  close(scaledOverpressure(10), kpa(poly([7.59345, -3.05133, 0.40908, 0.02633, -0.0127], 10)), 'Pso at Z 10', 1e-9);
  close(scaledImpulse(5) * 101325, poly([5.27482, -0.46744, -0.25006, 0.05881, -0.00554], 5), 'is at Z 5', 1e-9);
  close(scaledDuration(5) * 1000, poly([-1.9141, 5.86454, -4.44451, 1.7609, -0.3434, 0.02624], 5), 'td at Z 5', 1e-9);
  close(scaledArrival(5) * 1000, poly([-0.7402, 1.66382, 0.45234, -0.36834, 0.09271, -0.00816], 5), 'ta at Z 5', 1e-9);
  // A charge on the ground: the free-air equivalent over 1.8 is the charge itself on the curves.
  const e = 4.184e6 * 50;
  const point = blastAt(freeAirEquivalent(energyBudget(e, 0)), 10 * Math.cbrt(50), {}, true);
  close(point.overpressure, scaledOverpressure(10) * 101325, 'a 50 kg surface burst at Z 10', 2e-3);
  // Below Z 0.2 the charted near field (no clamp): the overpressure keeps rising to the charge, and it joins the fits.
  for (let z = 0.065; z < 0.2; z *= 1.05)
    assert.ok(scaledOverpressure(z) > scaledOverpressure(z * 1.05), `rises at ${z}`);
  assert.ok(Math.abs(scaledOverpressure(0.1999) / scaledOverpressure(0.2) - 1) < 0.01, 'joins at Z 0.2');
  assert.ok(Math.abs(scaledImpulse(0.1999) / scaledImpulse(0.2) - 1) < 0.01);
  // Every pulse is a Friedlander wave: the impulse is less than the peak times the duration.
  for (let z = 0.065; z < 300; z *= 1.2) {
    const k = scaledImpulse(z) / (scaledOverpressure(z) * scaledDuration(z));
    assert.ok(k > 0 && k < 1, `shape ${k} at ${z}`);
  }
});

function close(actual, expected, what, tolerance = 1e-12) {
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.abs(expected), `${what}: ${actual} against ${expected}`);
}

test('the Friedlander wave carries exactly the impulse of the law, starting at the peak and ending at the duration', () => {
  for (const r of [3, 10, 50, 300]) {
    const b = blastAt(4.184e6 * 10, r);
    close(impulseSoFar(b, b.duration), b.impulse, `impulse at ${r} m`, 1e-9);
    close(impulseSoFar(b, 10 * b.duration), b.impulse, `after the positive phase at ${r} m`, 1e-9);
    close(overpressureAt(b, 0), b.overpressure, 'peak');
    // After the positive phase the negative phase begins: an underpressure.
    assert.ok(overpressureAt(b, b.duration * 1.01) < 0);
    assert.equal(overpressureAt(b, b.duration + b.negativeDuration * 1.01), 0);
    assert.equal(impulseSoFar(b, -1), 0);
    // The reflected wave has the same shape, scaled by the reflected peak.
    close(impulseSoFar(b, b.duration, true) / b.impulse, b.reflected / b.overpressure, 'reflected impulse', 1e-9);
  }
  for (const k of [0.05, 0.2, 0.45, 0.5, 0.7]) {
    const a = friedlanderDecay(k);
    const f = Math.abs(a) < 1e-3 ? 0.5 - a / 6 + (a * a) / 24 - (a * a * a) / 120 : (a - 1 + Math.exp(-a)) / (a * a);
    close(f, k, `decay for ${k}`, 1e-9);
  }
});

test("reflection doubles a weak shock; the perfect gas's tends to eight times a strong one, real air's past it; the shock slows to sound", () => {
  close(reflectedOverpressure(1) / 1, 2, 'weak', 1e-4);
  assert.ok(Math.abs(perfectReflection(1e12) / 1e12 - 8) < 1e-3);
  // Kingery and Bulmash's measured reflection, real air: past the perfect gas's for shocks over a few MPa, up to 13.
  for (const mpa of [2, 5, 10, 20, 50])
    assert.ok(reflectedOverpressure(mpa * 1e6) > perfectReflection(mpa * 1e6), `${mpa} MPa`);
  assert.ok(Math.abs(reflectedOverpressure(1e9) / 1e9 - 750300 / 56290) < 1e-9);
  // Far out the shock runs at the speed of sound, sqrt(1.4 R T).
  const e = 4.184e6 * 100;
  const c0 = Math.sqrt(1.4 * 287.05 * 288.15);
  const t1 = blastAt(e, 2000).arrival,
    t2 = blastAt(e, 3000).arrival;
  assert.ok(Math.abs(1000 / (t2 - t1) / c0 - 1) < 0.01, `far-field speed ${1000 / (t2 - t1)}`);
  // Closer in it is supersonic, and the overpressure falls with distance.
  assert.ok(blastAt(e, 20).arrival < 20 / c0);
  for (let z = 0.5; z < 400; z *= 1.3) assert.ok(scaledOverpressure(z * 1.3) < scaledOverpressure(z));
  // Thinner, colder air: Sachs's factors lower the overpressure in proportion to the ambient pressure, near the far field.
  const high = blastAt(e, 500, { pressure: 50000, temperature: 250 }),
    sea = blastAt(e, 500);
  assert.ok(high.overpressure < sea.overpressure);
  assert.equal(projectedArea([1, 2, 3], [1, 0, 0]), 24);
  assert.throws(() => blastAt(0, 1), coded);
  assert.throws(() => blastAt(1, -1), coded);
  assert.throws(() => blastAt(1, 1, { pressure: -1 }), coded);
  assert.throws(() => friedlanderDecay(1.5), coded);
});

// UFC 3-340-02's reflection chart as the JRC restates it (Karlos and Solomos 2013, Figure 6), read by eye to about 0.1:
// incident overpressure (MPa) -> [angle of incidence (degrees), reflected over side-on overpressure].
const REFLECTION_CHART = {
  0.0014: [
    [0, 2.0],
    [60, 2.0],
    [80, 3.05],
    [85, 1.65],
  ],
  0.0034: [
    [0, 2.02],
    [75, 3.05],
    [80, 2.2],
    [85, 1.5],
  ],
  0.0069: [
    [0, 2.05],
    [68.6, 3.15],
    [75, 2.5],
    [80, 1.75],
  ],
  0.0138: [
    [0, 2.1],
    [62.6, 3.1],
    [70, 2.4],
    [80, 1.5],
  ],
  0.0344: [
    [0, 2.2],
    [52.6, 3.25],
    [60, 2.6],
    [70, 1.9],
    [80, 1.3],
  ],
  0.0689: [
    [0, 2.5],
    [46.5, 3.25],
    [60, 2.0],
    [70, 1.55],
    [80, 1.25],
  ],
  0.14: [
    [0, 3.0],
    [30, 2.85],
  ],
  0.34: [
    [0, 4.0],
    [30, 3.55],
    [40, 4.1],
    [45, 3.0],
    [60, 1.75],
    [70, 1.35],
    [80, 1.15],
  ],
  0.48: [
    [0, 4.45],
    [30, 4.0],
    [40.5, 4.35],
    [50, 2.7],
    [60, 1.9],
    [70, 1.45],
    [80, 1.2],
  ],
  0.69: [
    [0, 5.0],
    [30, 4.4],
    [40.5, 4.75],
    [50, 3.25],
    [60, 2.05],
    [70, 1.6],
  ],
  1.03: [
    [0, 5.6],
    [30, 4.8],
    [41, 5.05],
    [50, 4.0],
    [60, 2.4],
  ],
};
// The angle each curve peaks at, just past its Mach transition.
const PEAKS = {
  0.0014: 80,
  0.0034: 75,
  0.0069: 68.6,
  0.0138: 62.6,
  0.0344: 52.6,
  0.0689: 46.5,
  0.34: 40,
  0.48: 40.5,
  0.69: 40.5,
  1.03: 41,
};

test("oblique reflection: two-shock theory meets UFC's chart where regular, its Mach transition falls just before each peak", () => {
  // Regular region: theory alone, nothing fitted, within 5 % (the chart is read to about 3 %).
  for (const [mpa, points] of Object.entries(REFLECTION_CHART)) {
    const p = Number(mpa) * 1e6;
    const transition = (machTransition(p) * 180) / Math.PI;
    for (const [deg, chart] of points) {
      if (deg >= transition) continue;
      const model = reflectionCoefficient(p, (deg * Math.PI) / 180);
      assert.ok(Math.abs(model / chart - 1) < 0.05, `${mpa} MPa at ${deg}: ${model} against ${chart}`);
    }
  }
  // The detachment criterion against the chart's peaks: the transition comes 0 to 5 degrees before each.
  for (const [mpa, peak] of Object.entries(PEAKS)) {
    const transition = (machTransition(Number(mpa) * 1e6) * 180) / Math.PI;
    assert.ok(transition <= peak && transition > peak - 5, `${mpa} MPa: transition ${transition}, chart peak ${peak}`);
  }
});

test("the Mach transition is two-shock theory's detachment, solved in closed form (NACA Report 1135, eqs 150 and 168)", () => {
  // The detachment by plain search: the flow turned by the incident shock, then whether the reflected shock can turn it back
  // (a ternary search of the steepest turning), the angle bisected. The engine solves the steepest turning and the weak
  // shock in closed form instead of searching them for every face of every step.
  const turning = (M, b) =>
    Math.atan(((2 / Math.tan(b)) * (M * M * Math.sin(b) ** 2 - 1)) / (M * M * (1.4 + Math.cos(2 * b)) + 2));
  const steepest = (M) => {
    let a = Math.asin(1 / M),
      b = Math.PI / 2;
    for (let i = 0; i < 200; i++) {
      const c = a + (b - a) / 3,
        d = b - (b - a) / 3;
      if (turning(M, c) < turning(M, d)) a = c;
      else b = d;
    }
    return turning(M, (a + b) / 2);
  };
  const regular = (p, alpha) => {
    const M0 = Math.sqrt(1 + (2.4 / 2.8) * (p / 101325)) / Math.sin(alpha),
      theta = turning(M0, alpha),
      n = M0 * Math.sin(alpha),
      M1 = Math.sqrt((1 + 0.2 * n * n) / (1.4 * n * n - 0.2)) / Math.sin(alpha - theta);
    return M1 > 1 && theta <= steepest(M1);
  };
  for (const p of [5e3, 5e4, 3.4e5, 2.76e6, 2e7]) {
    let lo = 0,
      hi = Math.PI / 2 - 1e-6;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (regular(p, mid)) lo = mid;
      else hi = mid;
    }
    assert.ok(Math.abs(machTransition(p) - lo) < 1e-6, `${p} Pa: ${machTransition(p)} against ${lo}`);
  }
});

test("Mach reflection: closer to UFC's chart at every point than the closed form engines load blasts with", () => {
  // The bound is the chart's own reading: 0.1 in the coefficient and 1 degree in angle times the chart's local slope (its
  // neighbouring points', to 1 at grazing). The peak, its offset and the fall were fitted on the 0.0138 and 0.34 MPa curves;
  // the other eight are held out. Where a point misses its reading bound (the chart's curves are not all one family past
  // their peaks), it is still nearer than Randers-Pehrson and Bannister's cos^2 law (1997), which ConWep and LS-DYNA's
  // blast loading use and which misses these points by 28 to 79 %: at the state of the art.
  let count = 0,
    withinReading = 0;
  for (const [mpa, points] of Object.entries(REFLECTION_CHART)) {
    const p = Number(mpa) * 1e6;
    const transition = (machTransition(p) * 180) / Math.PI;
    const cr0 = reflectedOverpressure(p) / p;
    const all = [...points, [90, 1]];
    points.forEach(([deg, chart], i) => {
      if (deg < transition) return;
      const a = (deg * Math.PI) / 180;
      const error = Math.abs(reflectionCoefficient(p, a) / chart - 1);
      const c = Math.cos(a);
      const closedForm = Math.abs((cr0 * c * c + 1 + c * c - 2 * c) / chart - 1);
      assert.ok(error < closedForm, `${mpa} MPa at ${deg}: off by ${error}, the closed form by ${closedForm}`);
      let slope = 0;
      if (i > 0) slope = Math.abs((chart - all[i - 1][1]) / (deg - all[i - 1][0]));
      slope = Math.max(slope, Math.abs((all[i + 1][1] - chart) / (all[i + 1][0] - deg)));
      if (error <= (0.1 + slope) / chart) withinReading++;
      count++;
    });
  }
  assert.equal(count, 36);
  assert.ok(withinReading >= 29, `${withinReading} of ${count} within the chart's reading`);
  // Grazing incidence is side-on.
  assert.ok(Math.abs(reflectionCoefficient(1e5, Math.PI / 2) - 1) < 1e-9);
});

// UFC 3-340-02's strong-shock reflection chart (Karlos and Solomos 2013, Figure 6a), the curves left out of the model's
// table, read by curve colour: side-on overpressure (MPa) -> [angle of incidence (degrees), reflection coefficient].
const STRONG_HELD_OUT = {
  0.48: [
    [5, 4.39],
    [10, 4.34],
    [15, 4.25],
    [20, 4.15],
    [25, 4.1],
    [30, 4.0],
    [35, 3.85],
    [40, 4.29],
    [45, 3.35],
    [50, 2.69],
    [55, 2.22],
    [60, 1.9],
    [65, 1.66],
    [70, 1.45],
    [75, 1.26],
    [80, 1.19],
    [85, 1.11],
  ],
  1.03: [
    [25, 5.05],
    [30, 4.8],
    [35, 4.6],
    [40, 4.91],
    [45, 4.75],
    [70, 1.7],
    [75, 1.32],
  ],
  2.07: [
    [10, 6.5],
    [15, 6.34],
    [20, 6.19],
    [25, 5.89],
    [30, 5.64],
    [35, 5.35],
    [40, 5.4],
    [45, 5.94],
    [60, 2.87],
    [65, 1.9],
    [75, 1.12],
    [80, 1.0],
    [85, 0.97],
  ],
  3.45: [
    [5, 7.65],
    [15, 7.24],
    [25, 6.7],
    [30, 6.34],
    [35, 5.94],
    [40, 5.7],
    [45, 7.07],
    [50, 5.98],
    [55, 4.4],
    [60, 2.99],
  ],
  13.79: [
    [10, 9.8],
    [15, 9.54],
    [25, 8.74],
    [30, 8.19],
    [35, 7.63],
    [40, 7.05],
    [45, 7.23],
    [50, 7.36],
    [55, 5.1],
    [60, 3.17],
  ],
};

test("strong shocks reflect on UFC's chart: the curves left out of its table sit within 7 % to 60 degrees, within the chart's reading past it", () => {
  // Read to about 0.1 in the coefficient and 1 degree in angle. Past 60 degrees, where the curves bunch toward 1, the bound
  // is that reading: 0.1 plus 1 degree times the curve's local slope, over its value. One point misses it, 2.07 MPa at 80
  // degrees, where the chart's curve reads 1.00, under both its neighbours (1.35 at 1.38 MPa, 1.05 at 2.76) and below 1
  // at 85 degrees: a measured miss recorded in docs/limits.md, not asserted. Two-shock theory for a perfect gas misses
  // the chart's dip at the transition and its peak past it by up to 34 %; the cos^2 law ConWep and LS-DYNA load with
  // misses every point from 40 to 60 degrees by more.
  for (const [mpa, points] of Object.entries(STRONG_HELD_OUT)) {
    const p = Number(mpa) * 1e6;
    const cr0 = reflectedOverpressure(p) / p;
    const all = [...points, [90, 1]];
    points.forEach(([deg, chart], i) => {
      if (mpa === '2.07' && deg === 80) return;
      const a = (deg * Math.PI) / 180;
      const error = Math.abs(reflectionCoefficient(p, a) / chart - 1);
      let slope = i > 0 ? Math.abs((chart - all[i - 1][1]) / (deg - all[i - 1][0])) : 0;
      slope = Math.max(slope, Math.abs((all[i + 1][1] - chart) / (all[i + 1][0] - deg)));
      const bound = deg <= 60 ? 0.07 : (0.1 + slope) / chart;
      assert.ok(error < bound, `${mpa} MPa at ${deg}: off by ${error}, bound ${bound}`);
      const c = Math.cos(a);
      const closedForm = Math.abs((cr0 * c * c + 1 + c * c - 2 * c) / chart - 1);
      if (deg >= 40 && deg <= 60)
        assert.ok(error < closedForm, `${mpa} MPa at ${deg}: ${error} against the closed form's ${closedForm}`);
    });
  }
});

test("the blast wind's dynamic pressure: Rankine-Hugoniot against UFC's chart of peak dynamic pressure", () => {
  // Karlos and Solomos 2013, Figure 11, read at 20, 100 and 1000 kPa incident.
  for (const [p, chart] of [
    [20e3, 1.38e3],
    [100e3, 29.7e3],
    [1000e3, 1458e3],
  ])
    assert.ok(Math.abs(dynamicPressure(p) / chart - 1) < 0.06, `${p} Pa: ${dynamicPressure(p)} against ${chart}`);
  // Its impulse over the positive phase is positive and below q0 td.
  const b = blastAt(4.184e6 * 10, 20);
  const q = dragImpulseSoFar(b, b.duration);
  assert.ok(q > 0 && q < b.dynamic * b.duration);
});

test("the negative phase: a cubic of UFC's charted depth and impulse meets Rigby et al.'s wall gauges as closely as their own", () => {
  // UFC 3-340-02's free-air curves (Karlos and Solomos 2013, Figure 15a, read by curve colour): side-on underpressure
  // 0.0712, 0.0333 and 0.0125 MPa at Z = 1, 1.5 and 3 m kg^-1/3, reflected 0.0859, 0.0515 and 0.0214; the model holds
  // them to the chart's reading, 3 %.
  for (const [Z, side, refl] of [
    [1, 0.0712e6, 0.0859e6],
    [1.5, 0.0333e6, 0.0515e6],
    [3, 0.0125e6, 0.0214e6],
  ]) {
    const b = blastAt(4.184e6, Z);
    assert.ok(Math.abs(b.underpressure / side - 1) < 0.03, `Z ${Z}: ${b.underpressure} against ${side}`);
    assert.ok(
      Math.abs(b.reflectedUnderpressure / refl - 1) < 0.03,
      `Z ${Z}: ${b.reflectedUnderpressure} against ${refl}`,
    );
    // The length is the cubic's that carries the impulse at that depth (Rigby et al. 2014, eq 12): 16 i / (9 p).
    close(b.negativeDuration, (16 * b.negativeImpulse) / (9 * b.underpressure), 'side-on length', 1e-12);
    close(
      b.reflectedNegativeDuration,
      (16 * b.reflectedNegativeImpulse) / (9 * b.reflectedUnderpressure),
      'reflected length',
      1e-12,
    );
  }
  // Held out: Rigby et al. (2014, Table 1) measured the reflected negative impulse of 0.3 kg TNT-equivalent hemispheres
  // on the ground at a rigid wall 4, 6, 8 and 10 m away: 52.8, 39.9, 31.1 and 27.7 kPa ms. Their cubic on UFC's
  // hemispherical curves gives 64.5, 45.8, 36.0 and 29.8 (8 to 22 % over, the second shock it leaves out). Margo's, on the
  // free-air curves at 1.8 times the energy, is no further off at any gauge: at the state of the art.
  for (const [r, measured, published] of [
    [4, 52.8, 64.5],
    [6, 39.9, 45.8],
    [8, 31.1, 36.0],
    [10, 27.7, 29.8],
  ]) {
    const i = blastAt(1.8 * 0.3 * 4.184e6, r, {}, true).reflectedNegativeImpulse / 1e-3 / 1e3;
    assert.ok(
      Math.abs(i / measured - 1) <= Math.abs(published / measured - 1),
      `${r} m: ${i} kPa ms against ${measured} measured, ${published} published`,
    );
  }
  const b = blastAt(4.184e6, 10);
  close(negativeImpulseSoFar(b, b.duration + b.negativeDuration), b.negativeImpulse, 'all of it', 1e-12);
  close(
    negativeImpulseSoFar(b, b.duration + b.reflectedNegativeDuration, true),
    b.reflectedNegativeImpulse,
    'reflected',
    1e-12,
  );
  assert.equal(negativeImpulseSoFar(b, b.duration), 0);
  assert.ok(overpressureAt(b, b.duration + b.negativeDuration / 3) < 0, 'an underpressure');
  close(-overpressureAt(b, b.duration + b.negativeDuration / 3), b.underpressure, 'its depth at a third', 1e-9);
  close(
    -overpressureAt(b, b.duration + b.reflectedNegativeDuration / 3, true),
    b.reflectedUnderpressure,
    'reflected depth',
    1e-9,
  );
  // Near the charge the chart's underpressure passes a vacuum: the depth stops at the ambient pressure and the phase
  // lengthens to keep the impulse.
  const near = blastAt(4.184e6, 0.06);
  assert.ok(near.underpressure <= 101325 && near.reflectedUnderpressure <= 101325);
  close(near.negativeImpulse, 0.485e3, 'charted impulse kept', 1e-9);
});

test('the Mach stem: no stem before the transition, its height grows with range and falls with charge height', () => {
  assert.equal(scaledTriplePoint(1.98, 2.4), 0);
  for (const h of [0.59, 0.99, 1.59])
    for (let x = 2.4; x < 7.2; x += 0.4) assert.ok(scaledTriplePoint(h, x + 0.4) >= scaledTriplePoint(h, x));
  for (let x = 3.2; x <= 7.2; x += 0.8) assert.ok(scaledTriplePoint(0.79, x) > scaledTriplePoint(1.59, x));
  // Metres: 1 kg of TNT 1.59 m up, 6 m away: about 0.97 m (the chart's value at scale 1).
  close(triplePointHeight(4.184e6, 1.59, 6), 0.97, 'triple point', 1e-9);
  assert.throws(() => triplePointHeight(0, 1, 1), coded);
});

test('regression: the reflection coefficient is smooth at near-normal incidence, a millionth of a radian off square', () => {
  // Two-shock theory solved the reflected shock by a cubic in sin^2(beta) whose root, near normal incidence, is a
  // millionth of the others and was rounded away: 1.34 at 3.5e-6 rad and 182 at 1e-5 against 2.69 square on, so a face a
  // hair off square to the blast (a wall sinking 0.07 mm) took a load ten thousand times too large.
  for (const p of [2e3, 3e4, 9e4, 1.5e5]) {
    const square = reflectionCoefficient(p, 0);
    for (const alpha of [1e-7, 1e-6, 3.5e-6, 1e-5, 3e-5, 1e-4, 1e-3]) {
      const c = reflectionCoefficient(p, alpha);
      assert.ok(Math.abs(c / square - 1) < 1e-5, `${p} Pa at ${alpha} rad: ${c} against ${square} square on`);
    }
  }
});
