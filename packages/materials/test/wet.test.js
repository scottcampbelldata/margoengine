// Wet ground: the share of its dry albedo a surface keeps as it takes up water (presets.ts `wetShare`, `wetAlbedo`).
import assert from 'node:assert/strict';
import test from 'node:test';
import { SURFACES, wetAlbedo, wetShare } from '@margoengine/materials/presets';

test('a wet surface keeps 1 - (1 - saturated)(1 - e^-3m) / (1 - e^-3) of its albedo, most of the drop early', () => {
  assert.equal(wetShare(0), 1, 'dry keeps it all');
  assert.ok(Math.abs(wetShare(1) - 0.6) < 1e-15, 'saturated keeps 0.6 by default');
  assert.ok(Math.abs(wetShare(1, { saturated: 0.45 }) - 0.45) < 1e-15);
  // At field capacity (moisture 0.75) ground keeps 0.6234 of its albedo: a third of the moisture gives over half the drop.
  assert.ok(Math.abs(wetShare(0.75) - 0.6234103975404661) < 1e-15, `${wetShare(0.75)}`);
  assert.ok(1 - wetShare(1 / 3) > 0.5 * (1 - wetShare(1)), 'the first third of the water darkens it most');
  let last = 1;
  for (let m = 0.05; m <= 1; m += 0.05) {
    const share = wetShare(m);
    assert.ok(share < last, `darker at ${m}`);
    last = share;
  }
});

test('a wetted colour is the dry one times the share, channel by channel', () => {
  const dry = SURFACES.redSand.color,
    wet = wetAlbedo(dry, 0.75),
    share = wetShare(0.75);
  for (const k of [0, 1, 2]) assert.equal(wet[k], dry[k] * share);
  assert.deepEqual(wetAlbedo(dry, 0), [...dry]);
});

test('a moisture, a saturated share or a colour out of range is refused', () => {
  for (const m of [-0.1, 1.1, Number.NaN]) assert.throws(() => wetShare(m), RangeError);
  for (const s of [-0.1, 1.5]) assert.throws(() => wetShare(0.5, { saturated: s }), RangeError);
  assert.throws(() => wetAlbedo([0.2, 0.2], 0.5), RangeError);
  assert.throws(() => wetAlbedo([0.2, Number.NaN, 0.2], 0.5), RangeError);
});
