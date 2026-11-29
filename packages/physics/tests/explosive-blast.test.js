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
      const ratio = blastAt(free, r).impulse / ford;
      assert.ok(Math.abs(ratio - 1) < 0.15, `${energy} J at ${scaled} m J^-1/3: ${ratio}`);
    }
  }
  close(airborneFraction(0), 2 ** -0.15, 'the surface air share');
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
  const point = blastAt(freeAirEquivalent(energyBudget(e, 0)), 10 * Math.cbrt(50));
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
    assert.ok(Math.abs(b.reflectedUnderpressure / refl - 1) < 0.03, `Z ${Z}: ${b.reflectedUnderpressure} against ${refl}`);
    // The length is the cubic's that carries the impulse at that depth (Rigby et al. 2014, eq 12): 16 i / (9 p).
    close(b.negativeDuration, (16 * b.negativeImpulse) / (9 * b.underpressure), 'side-on length', 1e-12);
    close(b.reflectedNegativeDuration, (16 * b.reflectedNegativeImpulse) / (9 * b.reflectedUnderpressure), 'reflected length', 1e-12);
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
    const i = blastAt(1.8 * 0.3 * 4.184e6, r).reflectedNegativeImpulse / 1e-3 / 1e3;
    assert.ok(
      Math.abs(i / measured - 1) <= Math.abs(published / measured - 1),
      `${r} m: ${i} kPa ms against ${measured} measured, ${published} published`,
    );
  }
  const b = blastAt(4.184e6, 10);
  close(negativeImpulseSoFar(b, b.duration + b.negativeDuration), b.negativeImpulse, 'all of it', 1e-12);
  close(negativeImpulseSoFar(b, b.duration + b.reflectedNegativeDuration, true), b.reflectedNegativeImpulse, 'reflected', 1e-12);
  assert.equal(negativeImpulseSoFar(b, b.duration), 0);
  assert.ok(overpressureAt(b, b.duration + b.negativeDuration / 3) < 0, 'an underpressure');
  close(-overpressureAt(b, b.duration + b.negativeDuration / 3), b.underpressure, 'its depth at a third', 1e-9);
  close(-overpressureAt(b, b.duration + b.reflectedNegativeDuration / 3, true), b.reflectedUnderpressure, 'reflected depth', 1e-9);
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
