// KB-SKY-BRUNETONAEROSOL1: the sky's turbidity sets the haze as Preetham, Shirley and Smits (1999, sec. 3.1) define it,
// so the sun's direct beam matches measured clear skies. The reference is Navvab, Karayel, Ne'eman and Selkowitz,
// "Analysis of atmospheric turbidity for daylight calculations", Energy and Buildings 6 (1984) 293-303 (LBL-17727),
// fitted to four years of measured direct normal illuminance in San Francisco: E = E0 exp(-a_il m T_il), with the
// illuminance Rayleigh coefficient a_il = 0.1 / (1 + 0.0045 m) (their eq. 20, within 5 percent for suns above 5
// degrees), the illuminance turbidity T_il = 1 + 21.6 beta (eq. 21, Angstrom alpha 1.3) and the air mass of their
// eq. 7 (Mahotkin). Their design values carry about 10 percent uncertainty (Coulson's alpha +-0.2), so with eq. 20's
// 5 percent the optical depth relative to the zenith must agree within 15 percent. The old factor,
// max(0.25, (T - 1) / 2) x 0.003996 /km, put a fortieth of this haze in the air: its sun 10 degrees up was 1.5 to 9 times too
// bright, outside that band at every turbidity checked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hazeScattering, sunlight } from '../dist/index.js';

const Y = [0.2126, 0.7152, 0.0722];
const airMass = (elevation) => {
  const s = Math.sin((elevation * Math.PI) / 180);
  return (-s + Math.sqrt(s * s - 1 + 1.001572 ** 2)) / 0.001572;
};
const coefficient = (m) => 0.1 / (1 + 0.0045 * m);

test('turbidity is the 550 nm haze depth over the molecules: AOD550 = (T - 1) x 0.108, scattering 0.9 of it', () => {
  for (const T of [1.5, 2, 3, 6, 10]) {
    const depth = ((hazeScattering(T) / 0.9) * 1.2) / 0.108;
    assert.ok(Math.abs(depth - (T - 1)) < 1e-3, `T ${T}: haze depth ${depth} molecular depths`);
  }
  // The clearest air keeps the floor it had (a quarter of Bruneton's 0.003996 /km), reached at T 1.0123.
  assert.equal(hazeScattering(1), 0.000999);
  assert.equal(hazeScattering(1.0123), 0.000999);
  assert.ok(hazeScattering(1.0124) > 0.000999);
});

test("the sun's direct beam follows measured clear-sky illuminance against turbidity (Navvab et al. 1984)", () => {
  for (const T of [2, 3, 4, 6])
    for (const elevation of [10, 20, 40, 60]) {
      const s = sunlight(Math.sin((elevation * Math.PI) / 180), 0.001, T),
        beam = Y.reduce((sum, w, i) => sum + w * s[i], 0),
        m = airMass(elevation),
        measured = T * (coefficient(m) * m - coefficient(1)),
        depth = -Math.log(beam);
      assert.ok(
        Math.abs(depth / measured - 1) < 0.15,
        `T ${T}, ${elevation} deg: optical depth below the zenith ${depth.toFixed(3)}, measured ${measured.toFixed(3)}`,
      );
    }
});
