import test from 'node:test';
import assert from 'node:assert/strict';
import { consolidationColumn } from '@margoengine/physics/hydraulics';

const specimen = { thickness: 12, diffusivity: 1e-5, compressibility: 1.4e-8, density: 1000, cells: 64 };

test('a one-sided head fall leads to linear head loss and the closed-form drained settlement', () => {
  const result = consolidationColumn({ ...specimen, bottomDrawdown: 9, times: [0, 1e4, 1e5, 1e6, 1e7, 1e9, 1e10] });
  const late = result.at(-1);
  assert.equal(result[0].settlement, 0);
  assert.ok(result.every((frame, i) => i === 0 || frame.settlement > result[i - 1].settlement));
  assert.ok(Math.abs(late.drawdown[32] - 4.5) < 1e-4);
  const drained = (9 * 12 * 1000 * 9.81 * 1.4e-8) / 2;
  assert.ok(Math.abs(late.settlement - drained) < 1e-6);
  assert.equal(late.displacement.at(-1), 0);
});

test('the saturated column is still before a head fall and keeps the prescribed drain boundaries', () => {
  const times = [0, 20, 60, 240];
  const noFall = consolidationColumn({ ...specimen, times });
  assert.ok(noFall.every((frame) => frame.settlement === 0));
  const drained = consolidationColumn({ ...specimen, times, topDrawdown: 5, bottomDrawdown: 5 });
  assert.equal(drained[1].drawdown[0], 5);
  assert.equal(drained[1].drawdown.at(-1), 5);
  assert.ok(drained[1].drawdown[20] < 1e-5);
  assert.throws(() => consolidationColumn({ ...specimen, times: [0, 2, 1] }), /increasing/);
  assert.throws(() => consolidationColumn({ ...specimen, times, diffusivity: 0 }), /coefficient of consolidation/);
});
