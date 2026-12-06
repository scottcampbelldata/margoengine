// The pupil's light reflex: Watson and Yellott's unified size formula (2012) and the reflex's latency and asymmetric speed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pupil, pupilDiameter } from '../dist/pupil.js';

test('pupilDiameter follows the unified formula: wide in the dark, narrow in bright light, less wide with age', () => {
  // Stanley and Davies's terms worked by hand for a 60 degree field, both eyes, at the reference age.
  const hand = (l) => {
    const f = ((l * Math.PI * 900 * 1) / 846) ** 0.41;
    return 7.75 - (5.75 * f) / (f + 2);
  };
  for (const l of [0.001, 0.1, 10, 1000, 100000])
    assert.ok(Math.abs(pupilDiameter(l) - hand(l)) < 1e-9, `at ${l} cd/m2`);
  assert.ok(pupilDiameter(0.01) > 6.5 && pupilDiameter(0.01) < 7.5, 'about 7 mm in the dark');
  assert.ok(pupilDiameter(5000) > 2 && pupilDiameter(5000) < 2.6, 'about 2 mm in bright light');
  assert.ok(
    pupilDiameter(0.01, { age: 70 }) < pupilDiameter(0.01, { age: 25 }) - 0.5,
    'older pupils open less in the dark',
  );
  assert.ok(pupilDiameter(10, { eyes: 1 }) > pupilDiameter(10), 'one eye lit opens wider');
  for (const bad of [0, -1, Number.NaN]) assert.throws(() => pupilDiameter(bad), RangeError);
  assert.throws(() => pupilDiameter(1, { age: 0 }), RangeError);
  assert.throws(() => pupilDiameter(1, { eyes: 3 }), RangeError);
});

// The demo's pupil never reacted to light; a pupil now waits out the reflex's latency, constricts most of the way in
// under half a second after it, and dilates over seconds.
test('a pupil waits its latency, constricts fast and dilates slowly', () => {
  const p = pupil({ luminance: 20, hippus: 0 }),
    dark = p.diameter,
    bright = pupilDiameter(5000);
  p.luminance = 5000;
  p.update(0.2);
  assert.equal(p.diameter, dark, 'nothing moves before the 0.22 s latency');
  p.update(0.35);
  const share = (dark - p.diameter) / (dark - bright);
  assert.ok(share > 0.9, `${(share * 100).toFixed(0)}% of the constriction by 0.55 s`);
  p.update(3);
  p.luminance = 20;
  p.update(0.22 + 0.35);
  const back = (p.diameter - bright) / (dark - bright);
  assert.ok(back < 0.4, `dilation is slow: ${(back * 100).toFixed(0)}% back in the same time`);
  p.update(8);
  assert.ok(Math.abs(p.diameter - dark) < 0.01, 'and it settles at the dark size');
});

test('a pupil gives the same diameter for one long step or many short ones, and the same hippus for a seed', () => {
  const a = pupil({ luminance: 3, seed: 4 }),
    b = pupil({ luminance: 3, seed: 4 });
  a.luminance = b.luminance = 800;
  a.update(1.7);
  for (let i = 0; i < 170; i++) b.update(0.01);
  assert.ok(Math.abs(a.diameter - b.diameter) < 1e-9, `${a.diameter} vs ${b.diameter}`);
  const c = pupil({ seed: 5 });
  c.update(1.7);
  assert.notEqual(c.diameter, pupil({ seed: 4 }).update(1.7), 'another seed drifts its own way');
  assert.ok(a.share() > 0.05 && a.share() < 0.9);
  assert.throws(() => a.update(-1), RangeError);
  assert.throws(() => (a.luminance = 0), RangeError);
  assert.throws(() => pupil({ latency: 2 }), RangeError);
});
