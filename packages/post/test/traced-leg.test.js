// KB-FF-COMPATLEG1: the traced effects' compatibility legs required a compatibility device from every browser, which
// Firefox, having no such level, answers with a full one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertLegDevice, tracedLeg } from './traced-leg.js';

const level = 'webgpu compatibility level (fragment storage buffers 4)';

test('Chromium must give the level, and a full device fails its compatibility legs', () => {
  for (const mode of ['compatibility', 'short']) {
    const leg = tracedLeg(mode, 'chromium');
    assert.deepEqual(leg, { full: false, page: mode });
    assertLegDevice(assert, leg, mode, level);
    assert.throws(() => assertLegDevice(assert, leg, mode, 'webgpu'));
  }
});

test('a browser with no compatibility level traces both legs on the full device', () => {
  for (const engine of ['firefox', 'webkit'])
    for (const mode of ['compatibility', 'short']) {
      const leg = tracedLeg(mode, engine);
      assert.deepEqual(leg, { full: true, page: 'compatibility' });
      assertLegDevice(assert, leg, mode, 'webgpu');
      assert.throws(() => assertLegDevice(assert, leg, mode, 'webgl2-layer (full)'));
    }
});

test('the other modes are the same in every browser', () => {
  for (const engine of ['chromium', 'firefox']) {
    assert.deepEqual(tracedLeg(undefined, engine), { full: false, page: undefined });
    const leg = tracedLeg('half-float', engine);
    assert.throws(() => assertLegDevice(assert, leg, 'half-float', 'webgpu'));
    assertLegDevice(assert, leg, 'half-float', 'webgl2-layer (half-float)');
  }
});

test('both traced browser checks take their leg from here', () => {
  for (const name of ['rt-reflections-browser.mjs', 'rt-gi-browser.mjs']) {
    const source = readFileSync(new URL(name, import.meta.url), 'utf8');
    assert.match(source, /tracedLeg\(mode, page\.context\(\)\.browser\(\)\.browserType\(\)\.name\(\)\)/, name);
    assert.match(source, /mode: leg\.page/, name);
    assert.match(source, /assertLegDevice\(assert, leg, mode, device\)/, name);
  }
});
