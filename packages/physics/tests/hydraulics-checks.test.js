// HYDRO-07, @margoengine/physics/hydraulics: defects found on verification, each with the case that showed it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hydraulicJump } from '@margoengine/physics/hydraulics';

const g = 9.80665;

test("the jump's roller length is NaN where Hager's fit gives none, not a clamped 0", () => {
  // L_r / y1 = 160 tanh(F1 / 20) - 12 is negative below F1 = 20 atanh(12 / 160); it was clamped to a 0 m roller.
  const y1 = 0.1,
    jump = (f1) => hydraulicJump({ upstreamDepth: y1, upstreamSpeed: f1 * Math.sqrt(g * y1), gravity: g }),
    edge = 20 * Math.atanh(12 / 160);
  for (const f1 of [1.05, 1.3, edge * 0.999]) {
    const j = jump(f1);
    assert.ok(Number.isNaN(j.rollerLength) && j.rollerFitted === false, `F1 ${f1}: ${j.rollerLength}`);
    // The rest of the jump stands: Belanger's depth holds at any supercritical approach.
    assert.ok(j.downstreamDepth > y1);
  }
  for (const f1 of [edge * 1.001, 2, 6]) {
    const j = jump(f1);
    assert.ok(j.rollerFitted && j.rollerLength > 0);
    assert.ok(Math.abs(j.rollerLength - (160 * Math.tanh(f1 / 20) - 12) * y1) < 1e-12);
  }
});
