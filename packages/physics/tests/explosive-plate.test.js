// Holing a plate (FIRE-05 into SEA-10), against Sandia's quasi-static punch tests of mild steel plates (VanGoethem, Cordova
// and Reu, "C6 Plate Puncture Testing Report", SAND2012-7930, 2013, unlimited release): 16-gauge plates clamped 6 inches
// across, pushed by flat cylindrical punches (Table 1, Figure 55). Fitted: the shear strength on the 1-inch peak, the edge
// radius on the ratio of the two peaks, the failure strain on the 1-inch deflection. Held out: the 0.5-inch deflection,
// bounded by the replicates' own scatter.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MILD_STEEL_PLATE, platePerforation } from '../dist/explosive.js';

const IN = 0.0254,
  LBF = 4.4482216;
const plate = { thickness: 0.06 * IN, span: 3 * IN };
// Each replicate's peak (lbf) and deflection at tearing (mm), read from Figure 55. Sample 11's record stops before it tore.
const ONE_INCH = { peaks: [4500, 4470, 4480, 4522, 4848, 4450], tears: [15.37, 15.69, 15.85, 15.55, 15.7, 15.25] };
const HALF_INCH = { peaks: [2500, 2510, 2500, 2490], tears: [12.22, 12.01, 11.63, 12.38] };
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v) => Math.sqrt(v.reduce((a, b) => a + (b - mean(v)) ** 2, 0) / (v.length - 1));

test("Sandia's punch tests: the fitted means are met, and the held-out 0.5-inch tearing deflection falls inside the replicates' scatter", () => {
  const one = platePerforation(1 * IN, plate.thickness, plate.span);
  const half = platePerforation(0.5 * IN, plate.thickness, plate.span);
  // The fit: both peaks and the 1-inch deflection reproduce their means.
  assert.ok(Math.abs(one.force / (mean(ONE_INCH.peaks) * LBF) - 1) < 0.005, `1-inch force ${one.force}`);
  assert.ok(Math.abs(half.force / (mean(HALF_INCH.peaks) * LBF) - 1) < 0.005, `0.5-inch force ${half.force}`);
  assert.ok(Math.abs(one.deflection * 1e3 - mean(ONE_INCH.tears)) < 0.01, `1-inch deflection ${one.deflection}`);
  // Held out: within two standard deviations of the 0.5-inch replicates.
  const miss = half.deflection * 1e3 - mean(HALF_INCH.tears);
  assert.ok(
    Math.abs(miss) < 2 * sd(HALF_INCH.tears),
    `0.5-inch deflection ${half.deflection * 1e3} mm against ${mean(HALF_INCH.tears)} +/- ${sd(HALF_INCH.tears)}`,
  );
  // The load rises close to linearly, so the work is half the peak times the deflection; the held-out work to push
  // through is within two standard deviations of the replicates' own (each replicate's half peak times its tearing
  // deflection).
  assert.ok(Math.abs(half.energy - (half.force * half.deflection) / 2) < 1e-9);
  const works = HALF_INCH.peaks.map((p, i) => (p * LBF * HALF_INCH.tears[i] * 1e-3) / 2);
  assert.ok(
    Math.abs(half.energy - mean(works)) < 2 * sd(works),
    `0.5-inch work ${half.energy} J against ${mean(works)} +/- ${sd(works)}`,
  );
  // A thick plate a narrow striker cannot dish: it pushes out a plug, pi d h^2 tau / 2.
  const thick = platePerforation(0.01, 0.02, 0.004);
  assert.ok(Math.abs(thick.energy - (Math.PI * 0.01 * 0.02 * 0.02 * MILD_STEEL_PLATE.shearStrength) / 2) < 1e-9);
  assert.throws(
    () => platePerforation(0, 1, 1),
    (e) => e?.code === 'unsupported',
  );
  assert.throws(
    () => platePerforation(0.01, 0.001, 0.1, 1e8, 0.2, -1),
    (e) => e?.code === 'unsupported',
  );
});
