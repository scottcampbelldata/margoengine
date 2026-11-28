// Holing a plate (FIRE-05 into SEA-10), against Sandia's quasi-static punch tests of mild steel plates (VanGoethem, Cordova
// and Reu, "C6 Plate Puncture Testing Report", SAND2012-7930, 2013, unlimited release): 16-gauge plates clamped 6 inches
// across, pushed by flat cylindrical punches (Table 1, Figure 55). The shear strength and failure strain were fitted on the
// 1-inch punch; the 0.5-inch punch is held out.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MILD_STEEL_PLATE, platePerforation } from '../dist/explosive.js';

const IN = 0.0254,
  LBF = 4.4482216;
const plate = { thickness: 0.06 * IN, span: 3 * IN };

test("Sandia's 1-inch punch (the fit) and 0.5-inch punch (held out): force, deflection at tearing and the work to push through", () => {
  // Read from Figure 55: the load climbs close to linearly to the peak, so the work is half the peak times the deflection.
  for (const [punch, load, deflection, bound] of [
    [1, 4450, 15.5e-3, 0.03],
    [0.5, 2500, 12.0e-3, 0.25],
  ]) {
    const p = platePerforation(punch * IN, plate.thickness, plate.span);
    const work = (load * LBF * deflection) / 2;
    assert.ok(Math.abs(p.force / (load * LBF) - 1) < bound, `${punch} in force ${p.force} N against ${load * LBF}`);
    assert.ok(
      Math.abs(p.deflection / deflection - 1) < bound,
      `${punch} in deflection ${p.deflection} against ${deflection}`,
    );
    assert.ok(Math.abs(p.energy / work - 1) < bound, `${punch} in work ${p.energy} J against ${work}`);
  }
  // A thick plate a narrow striker cannot dish: it pushes out a plug, pi d h^2 tau / 2.
  const thick = platePerforation(0.01, 0.02, 0.004);
  assert.ok(Math.abs(thick.energy - (Math.PI * 0.01 * 0.02 * 0.02 * MILD_STEEL_PLATE.shearStrength) / 2) < 1e-9);
  assert.throws(
    () => platePerforation(0, 1, 1),
    (e) => e?.code === 'unsupported',
  );
});
