// Skin under environment light: the spherical-harmonic irradiance blurred over a sphere by the diffusion profile scales
// each band by the profile's Legendre coefficient (Funk-Hecke). Band 0 is kept, so a uniform room returns the albedo
// exactly; for one Gaussian the coefficients close (the Langevin function), and every profile only damps the bands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skin, skinAmbientBands, skinCurvature, skinMeanFreePath, skinPublishedProfile } from '../dist/skin.js';

const size = 64;
const radiusAt = (column) => 1 / skinCurvature((column + 0.5) / size);

test("one Gaussian's band scales match the closed form on the sphere: coth a - 1/a and 1 - 3 g1 / a", () => {
  // Variance 0.5 mm^2: past 7 mm the Gaussian is e^(-49), so the table's reach covers the whole kernel.
  const v = 0.5,
    bands = skinAmbientBands(size, [[v, 1, 1, 1]]);
  for (const column of [0, 10, 30, 50, 63]) {
    const a = radiusAt(column) ** 2 / v,
      g1 = a > 50 ? 1 - 1 / a : 1 / Math.tanh(a) - 1 / a,
      g2 = 1 - (3 * g1) / a;
    for (let c = 0; c < 3; c++) {
      assert.ok(
        Math.abs(bands[column * 4 + c] - g1) < 1e-3,
        `column ${column} g1 ${bands[column * 4 + c]} against ${g1}`,
      );
      assert.ok(
        Math.abs(bands[(size + column) * 4 + c] - g2) < 1e-3,
        `column ${column} g2 ${bands[(size + column) * 4 + c]} against ${g2}`,
      );
    }
  }
});

test('the profile only damps the bands: 1 when flat, falling with curvature, red first, never gaining light', () => {
  for (const profile of [skinPublishedProfile, { radius: skinMeanFreePath }]) {
    const bands = skinAmbientBands(size, profile),
      g = (row, column, c) => bands[(row * size + column) * 4 + c];
    for (let c = 0; c < 3; c++) {
      assert.ok(g(0, 0, c) > 0.999 && g(1, 0, c) > 0.998, `flat colour ${c}: ${g(0, 0, c)}, ${g(1, 0, c)}`);
      for (let column = 1; column < size; column++) {
        assert.ok(g(0, column, c) <= g(0, column - 1, c) + 1e-6, `g1 rises at ${column}`);
        assert.ok(g(1, column, c) <= g(1, column - 1, c) + 1e-6, `g2 rises at ${column}`);
        // A positive kernel cannot amplify a band, and damps the higher one more.
        assert.ok(g(0, column, c) <= 1 && g(1, column, c) <= g(0, column, c) + 1e-6 && g(1, column, c) > -0.5);
      }
    }
    // At a 4 mm radius (the nose's wing, a lip) red has lost more of its shading than green, green more than blue.
    const column = Math.round(Math.sqrt(1 / 4) * size - 0.5);
    assert.ok(g(0, column, 0) < g(0, column, 1) && g(0, column, 1) < g(0, column, 2), 'red blurs furthest');
    assert.ok(g(1, column, 0) < 0.9, `red's second band at 4 mm: ${g(1, column, 0)}`);
  }
});

test("skin reroutes EnvironmentLighting's diffuse irradiance through the band scales and leaves other ambients alone", () => {
  const ibl =
      'fn iblShade(n:vec3f)->vec3f {\n  let irradiance = iblIrradiance(sh, iblRotate(n, params));\n  return irradiance;\n}',
    out = skin().lit(ibl);
  assert.ok(out.includes('let irradiance = margoSkinIrradiance(sh, params, n);'));
  assert.ok(!out.includes('iblIrradiance(sh, iblRotate(n, params))'));
  // Band 0 (the room's mean) goes through unscaled: the albedo under a uniform room is kept exactly.
  assert.match(out, /return sh\[0\]\.rgb\*0\.282094792\+b1\*/);
  const plain = 'fn other()->vec3f {return vec3f(0);}';
  assert.equal(skin().lit(plain), plain);
});
