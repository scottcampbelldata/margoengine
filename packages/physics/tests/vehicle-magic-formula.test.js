// The Magic Formula 6.1 tyre against its own published equations (Besselink, Schmeitz and Pacejka 2010, appendix), written out
// here a second time with the plain Math functions: pure-slip curves with every load, pressure and shift term, camber through the
// explicit camber stiffness, the combined-slip weights, the trail and residual moment, rolling resistance and the relaxation lengths.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MargoError } from '@margoengine/math/errors';
import { magicFormula, magicFormulaDefaults, magicFormulaTyre, pacejkaTyre } from '../dist/index.js';

const close = (actual, expected, relative, message) =>
  assert.ok(
    Math.abs(actual - expected) <= relative * Math.max(1, Math.abs(expected)),
    `${message}: ${actual} is not within ${relative} (relative) of ${expected}`,
  );
const sgn = (x) => (x < 0 ? -1 : 1);
const mf = (B, C, E, x) => Math.sin(C * Math.atan(B * x - E * (B * x - Math.atan(B * x))));
const cosMf = (B, C, E, x) => Math.cos(C * Math.atan(B * x - E * (B * x - Math.atan(B * x))));

// A set with every term this model reads switched on, of a passenger tyre's order of size.
const set = {
  ...magicFormulaDefaults,
  pCx1: 1.6,
  pDx1: 1.05,
  pDx2: -0.08,
  pDx3: 2,
  pEx1: 0.1,
  pEx2: 0.3,
  pEx3: 0.05,
  pEx4: 0.002,
  pKx1: 21.7,
  pKx2: 13.7,
  pKx3: -0.4,
  pHx1: 2e-4,
  pHx2: 1e-3,
  pVx1: 1e-5,
  pVx2: 2e-5,
  ppx1: -0.35,
  ppx2: 0.38,
  ppx3: -0.1,
  ppx4: 0.07,
  rBx1: 13,
  rBx2: 9.7,
  rBx3: 0.5,
  rCx1: 1,
  rEx1: -0.44,
  rEx2: -0.47,
  rHx1: -1e-4,
  pCy1: 1.34,
  pDy1: 0.88,
  pDy2: -0.065,
  pDy3: 0.5,
  pEy1: -0.8,
  pEy2: -0.6,
  pEy3: 0.1,
  pEy4: -6.7,
  pEy5: 0.2,
  pKy1: -15.3,
  pKy2: 1.7,
  pKy3: 0.37,
  pKy4: 2,
  pKy5: 0.1,
  pKy6: -0.9,
  pKy7: -0.23,
  pHy1: -1.8e-3,
  pHy2: 3.5e-3,
  pVy1: -6.6e-3,
  pVy2: 0.036,
  pVy3: -0.16,
  pVy4: -0.49,
  ppy1: -0.63,
  ppy2: -0.065,
  ppy3: -0.17,
  ppy4: 0.28,
  ppy5: 0.1,
  rBy1: 10.6,
  rBy2: 7.8,
  rBy3: 2e-3,
  rBy4: 0.3,
  rCy1: 1.06,
  rEy1: 0.31,
  rEy2: 5e-3,
  rHy1: 9.5e-3,
  rHy2: 9.8e-3,
  rVy1: 0.05,
  rVy2: 5e-4,
  rVy3: 0.1,
  rVy4: 94.6,
  rVy5: 1.9,
  rVy6: 23.8,
};
const Fz0 = 4000,
  R0 = 0.31,
  pi0 = 220000,
  pi = 250000,
  dpi = (pi - pi0) / pi0;

/** The pure-slip forces and stiffnesses, straight from the appendix. */
const reference = (kappa, alpha, Fz, gamma) => {
  const p = set,
    dfz = (Fz - Fz0) / Fz0,
    g = Math.sin(gamma),
    a = Math.tan(alpha);
  const kx = kappa + p.pHx1 + p.pHx2 * dfz,
    Dx = (p.pDx1 + p.pDx2 * dfz) * (1 + p.ppx3 * dpi + p.ppx4 * dpi * dpi) * (1 - p.pDx3 * g * g) * Fz,
    Ex = Math.min(1, (p.pEx1 + p.pEx2 * dfz + p.pEx3 * dfz * dfz) * (1 - p.pEx4 * sgn(kx))),
    Kx = Fz * (p.pKx1 + p.pKx2 * dfz) * Math.exp(p.pKx3 * dfz) * (1 + p.ppx1 * dpi + p.ppx2 * dpi * dpi),
    fx0 = Dx * mf(Kx / (p.pCx1 * Dx), p.pCx1, Ex, kx) + Fz * (p.pVx1 + p.pVx2 * dfz);
  const SVyg = Fz * (p.pVy3 + p.pVy4 * dfz) * g,
    Ky =
      p.pKy1 *
      Fz0 *
      (1 + p.ppy1 * dpi) *
      (1 - p.pKy3 * Math.abs(g)) *
      Math.sin(p.pKy4 * Math.atan(Fz / ((p.pKy2 + p.pKy5 * g * g) * (1 + p.ppy2 * dpi) * Fz0))),
    Kyg = Fz * (p.pKy6 + p.pKy7 * dfz) * (1 + p.ppy5 * dpi),
    ay = a + p.pHy1 + p.pHy2 * dfz + (Kyg * g - SVyg) / Ky,
    Dy = (p.pDy1 + p.pDy2 * dfz) * (1 + p.ppy3 * dpi + p.ppy4 * dpi * dpi) * (1 - p.pDy3 * g * g) * Fz,
    Ey = Math.min(1, (p.pEy1 + p.pEy2 * dfz) * (1 + p.pEy5 * g * g - (p.pEy3 + p.pEy4 * g) * sgn(ay))),
    fy0 = Dy * mf(Ky / (p.pCy1 * Dy), p.pCy1, Ey, ay) + Fz * (p.pVy1 + p.pVy2 * dfz) + SVyg;
  // Combined (equations of G_x_alpha and G_y_kappa with S_Vy_kappa).
  const Bxa = (p.rBx1 + p.rBx3 * g * g) * Math.cos(Math.atan(p.rBx2 * kappa)),
    Exa = Math.min(1, p.rEx1 + p.rEx2 * dfz),
    gxa = cosMf(Bxa, p.rCx1, Exa, a + p.rHx1) / cosMf(Bxa, p.rCx1, Exa, p.rHx1),
    Byk = (p.rBy1 + p.rBy4 * g * g) * Math.cos(Math.atan(p.rBy2 * (a - p.rBy3))),
    Eyk = Math.min(1, p.rEy1 + p.rEy2 * dfz),
    SHyk = p.rHy1 + p.rHy2 * dfz,
    gyk = cosMf(Byk, p.rCy1, Eyk, kappa + SHyk) / cosMf(Byk, p.rCy1, Eyk, SHyk),
    muy = Dy / Fz,
    SVyk =
      muy *
      Fz *
      (p.rVy1 + p.rVy2 * dfz + p.rVy3 * g) *
      Math.cos(Math.atan(p.rVy4 * a)) *
      Math.sin(p.rVy5 * Math.atan(p.rVy6 * kappa));
  return { fx0, fy0, Kx, Ky, Dx, gxa, gyk, fx: gxa * fx0, fy: gyk * fy0 + SVyk };
};

const evaluate = magicFormula({ coefficients: set, nominalLoad: Fz0, radius: R0, nominalPressure: pi0, pressure: pi });

test('MF 6.1 pure and combined slip match the published equations over slips, loads and camber', () => {
  let cases = 0;
  for (const Fz of [1500, 4000, 7000])
    for (const gamma of [-0.08, 0, 0.05])
      for (const kappa of [-0.6, -0.08, -0.01, 0, 0.004, 0.05, 0.3])
        for (const alpha of [-0.3, -0.04, 0, 0.01, 0.12]) {
          const got = evaluate({ slipRatio: kappa, slipAngle: alpha, load: Fz, camber: gamma }),
            want = reference(kappa, alpha, Fz, gamma),
            at = `Fz ${Fz}, gamma ${gamma}, kappa ${kappa}, alpha ${alpha}`;
          close(got.fx0, want.fx0, 1e-9, `Fx0 at ${at}`);
          close(got.fy0, want.fy0, 1e-9, `Fy0 at ${at}`);
          close(got.gxa, want.gxa, 1e-9, `G_x_alpha at ${at}`);
          close(got.gyk, want.gyk, 1e-9, `G_y_kappa at ${at}`);
          close(got.fx, want.fx, 1e-9, `Fx at ${at}`);
          close(got.fy, want.fy, 1e-9, `Fy at ${at}`);
          close(got.kx, want.Kx, 1e-9, `K_x at ${at}`);
          close(got.ky, want.Ky, 1e-9, `K_y at ${at}`);
          cases++;
        }
  assert.equal(cases, 315);
});

test('MF 6.1 curves keep their closed-form landmarks: the slope K at zero slip, the peak D, the weights 1 at zero cross slip', () => {
  const Fz = 5200,
    want = reference(0, 0, Fz, 0),
    shift = set.pHx1 + set.pHx2 * ((Fz - Fz0) / Fz0),
    h = 1e-6,
    slope =
      (evaluate({ slipRatio: -shift + h, slipAngle: 0, load: Fz }).fx0 -
        evaluate({ slipRatio: -shift - h, slipAngle: 0, load: Fz }).fx0) /
      (2 * h);
  close(slope, want.Kx, 1e-6, 'the longitudinal slip stiffness is the slope at the shifted origin');
  let peak = 0;
  for (let k = 0; k < 0.5; k += 1e-4) peak = Math.max(peak, evaluate({ slipRatio: k, slipAngle: 0, load: Fz }).fx0);
  const SVx = Fz * (set.pVx1 + set.pVx2 * ((Fz - Fz0) / Fz0));
  close(peak, want.Dx + SVx, 1e-6, 'the peak of the pure longitudinal force is D_x plus its vertical shift');
  for (const kappa of [-0.4, 0, 0.2]) assert.equal(evaluate({ slipRatio: kappa, slipAngle: 0, load: Fz }).gxa, 1);
  // The weights fall as the cross slip grows: braking costs side force and cornering costs braking force.
  const g = (alpha) => evaluate({ slipRatio: -0.1, slipAngle: alpha, load: Fz });
  assert.ok(g(0.05).gxa < 1 && g(0.15).gxa < g(0.05).gxa, 'G_x_alpha falls with the slip angle');
  assert.ok(g(0.05).gyk < 1, 'G_y_kappa is under 1 when braking');
});

test('the default MF 6.1 set reproduces the fast tier exactly in pure longitudinal slip, and is the uncited set it says it is', () => {
  const tyre = magicFormulaTyre(),
    fast = pacejkaTyre();
  for (const load of [2000, 4000, 8000])
    for (const kappa of [-0.5, -0.05, 0.02, 0.1, 0.8])
      close(
        tyre.forces({ slipRatio: kappa, slipAngle: 0, load }).longitudinal,
        fast.forces({ slipRatio: kappa, slipAngle: 0, load }).longitudinal,
        1e-12,
        `kappa ${kappa} at ${load} N`,
      );
  // Cornering stiffness at the nominal load: 11.7 Fz0 a radian, the fast tier's B C D.
  const ky = magicFormula()({ slipRatio: 0, slipAngle: 0, load: 4000 }).ky;
  close(ky, -11.7 * 4000, 1e-12, 'the default cornering stiffness (ISO sign)');
  // A positive slip angle gives a positive `lateral` (the ISO side force negated), as every TyreModel does.
  assert.ok(tyre.forces({ slipRatio: 0, slipAngle: 0.05, load: 4000 }).lateral > 0);
});

test('the aligning moment is the pneumatic trail times the side force at small slip, and turns the wheel back', () => {
  const tyre = magicFormulaTyre({ radius: R0 });
  for (const load of [2000, 4000, 6000]) {
    const alpha = 1e-4,
      f = tyre.forces({ slipRatio: 0, slipAngle: alpha, load }),
      trail = R0 * magicFormulaDefaults.qDz1 * (load / 4000);
    close(f.aligningMoment / f.lateral, trail, 1e-4, `the trail at ${load} N is R0 qDz1 Fz / Fz0`);
    assert.ok(f.aligningMoment > 0, 'positive for a positive slip angle');
  }
  // The trail falls to nothing as the tyre slides: past the peak the moment is far below trail x force.
  const slide = tyre.forces({ slipRatio: 0, slipAngle: 0.5, load: 4000 });
  assert.ok(slide.aligningMoment < 0.2 * R0 * 0.12 * slide.lateral, 'the trail collapses in a slide');
});

test('rolling resistance follows equation 16: the coefficient at the nominal state, Fz to the 0.85 and pressure to the -0.4', () => {
  const at = (load, pressure, speed = 0) =>
    magicFormulaTyre({ radius: R0, pressure }).forces({ slipRatio: 0, slipAngle: 0, load, speed }).rollingResistance;
  close(at(4000, 220000), R0 * 4000 * 0.01, 1e-12, 'R0 Fz0 qsy1 at the nominal load and pressure');
  close(at(8000, 220000) / at(4000, 220000), 2 ** 0.85, 1e-12, 'twice the load');
  close(at(4000, 264000) / at(4000, 220000), 1.2 ** -0.4, 1e-12, 'a fifth more pressure');
  const fast = magicFormulaTyre({ radius: R0, coefficients: { qsy3: 0.002, qsy4: 0.0003 } }),
    v = 40;
  close(
    fast.forces({ slipRatio: 0, slipAngle: 0, load: 4000, speed: v }).rollingResistance,
    R0 * 4000 * (0.01 + 0.002 * (v / 16.7) + 0.0003 * (v / 16.7) ** 4),
    1e-12,
    'the speed terms',
  );
});

test('relaxation lengths are the slip stiffnesses over the contact stiffnesses (equations 19 and 20)', () => {
  const tyre = magicFormulaTyre(),
    nominal = tyre.relaxationLength({ slipRatio: 0, slipAngle: 0, load: 4000 });
  close(nominal.longitudinal, (25.08 * 4000) / 400000, 1e-12, 'sigma_kappa = K_x / c_x');
  close(nominal.lateral, (11.7 * 4000) / 104000, 1e-12, 'sigma_alpha = K_y / c_y');
  const stiffer = magicFormulaTyre({ coefficients: { pcfy1: 0.5 } }).relaxationLength({
      slipRatio: 0,
      slipAngle: 0,
      load: 8000,
    }),
    base = magicFormulaTyre().relaxationLength({ slipRatio: 0, slipAngle: 0, load: 8000 });
  close(stiffer.lateral, base.lateral / 1.5, 1e-12, 'c_y grows by pcfy1 dfz');
  assert.deepEqual(tyre.relaxationLength({ slipRatio: 0, slipAngle: 0, load: 0 }), { longitudinal: 0, lateral: 0 });
});

test('a coefficient, size or stiffness that cannot be used is refused with a coded error naming it', () => {
  const refused = (make, name) =>
    assert.throws(
      make,
      (error) => error instanceof MargoError && error.code === 'unsupported' && error.message.includes(name),
    );
  refused(() => magicFormulaTyre({ coefficients: { pKy1: Number.NaN } }), 'pKy1');
  refused(() => magicFormulaTyre({ nominalLoad: 0 }), 'nominalLoad');
  refused(() => magicFormulaTyre({ radius: -1 }), 'radius');
  refused(() => magicFormulaTyre({ lateralStiffness: 0 }), 'lateralStiffness');
  refused(() => magicFormulaTyre({ coefficients: { pDx1: 0 } }), 'pDx1');
  const none = magicFormulaTyre().forces({ slipRatio: 0.1, slipAngle: 0.1, load: 0 });
  assert.equal(none.longitudinal, 0);
  assert.equal(none.lateral, 0);
});
