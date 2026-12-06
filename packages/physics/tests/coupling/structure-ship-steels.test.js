// Rolled ship and structural steels in STRUCTURAL_MATERIALS: each grade's mean strengths follow from its rule minimum
// (IACS UR W11 Rev.9, 2017, Tables 6 and 7) by the JCSS Probabilistic Model Code Part 3 (2001) Table A, and the older
// mild steel from ASTM A7's minimums (CISC historical listing). A hatch cover's collapse pressure follows its steel.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hatchCoverCapacity, STRUCTURAL_MATERIALS } from '../../dist/structure.js';

// JCSS Table A: mean yield = f_sp exp(-u v) - C with u = -1.75, v = 0.07, C = 20 MPa; mean tensile with v = 0.04.
const yieldMean = (min) => min * Math.exp(1.75 * 0.07) - 20e6;
const tensileMean = (min) => min * Math.exp(1.75 * 0.04);

const GRADES = {
  shipGradeA: [235e6, 400e6],
  shipGradeB: [235e6, 400e6],
  shipGradeD: [235e6, 400e6],
  shipGradeE: [235e6, 400e6],
  shipAH32: [315e6, 440e6],
  shipAH36: [355e6, 490e6],
  // ASTM A7: tensile 60 ksi least, yield half of it and at least 33 ksi.
  steelA7: [Math.max(0.5 * 413.7e6, 227.5e6), 413.7e6],
};

for (const [key, [fy, fu]] of Object.entries(GRADES)) {
  test(`${key} pins its mean strengths to its rule minimums`, () => {
    const m = STRUCTURAL_MATERIALS[key];
    assert.ok(m, `${key} is listed`);
    assert.ok(Math.abs(m.yield - yieldMean(fy)) < 0.5e6, `${key} yield ${m.yield} against ${yieldMean(fy)}`);
    assert.ok(Math.abs(m.tensile - tensileMean(fu)) < 0.5e6, `${key} tensile ${m.tensile} against ${tensileMean(fu)}`);
    assert.ok(m.yield > fy && m.tensile > fu, 'means stand above the minimums');
    assert.equal(m.compressive, m.tensile);
    assert.ok(Math.abs(m.cohesion - 0.58 * m.tensile) < 0.5e6, 'shear strength is 0.58 f_u');
    assert.equal(m.youngs, 210e9);
    assert.equal(m.density, 7850);
    assert.equal(m.rotationCapacity, 0.1);
    assert.ok(m.source.length > 20, 'it names its source');
  });
}

test('A, B, D and E are one strength; AH36 is stronger than AH32, stronger than A', () => {
  const s = STRUCTURAL_MATERIALS;
  for (const k of ['shipGradeB', 'shipGradeD', 'shipGradeE']) {
    assert.equal(s[k].yield, s.shipGradeA.yield);
    assert.equal(s[k].tensile, s.shipGradeA.tensile);
  }
  assert.ok(s.shipAH36.yield > s.shipAH32.yield && s.shipAH32.yield > s.shipGradeA.yield);
  assert.ok(s.shipAH36.tensile > s.shipAH32.tensile && s.shipAH32.tensile > s.shipGradeA.tensile);
});

test("a hatch cover's collapse pressure scales with its steel's yield", () => {
  const cover = { length: 2.3, width: 4, plate: 0.008, opening: 2, edges: 'resting' };
  const a = hatchCoverCapacity({ ...cover, material: STRUCTURAL_MATERIALS.shipGradeA }, 9.81),
    h = hatchCoverCapacity({ ...cover, material: STRUCTURAL_MATERIALS.shipAH36 }, 9.81),
    ratio = STRUCTURAL_MATERIALS.shipAH36.yield / STRUCTURAL_MATERIALS.shipGradeA.yield;
  assert.ok(Math.abs(h.plasticMoment / a.plasticMoment - ratio) < 1e-9);
  assert.ok(h.resting > a.resting);
});
