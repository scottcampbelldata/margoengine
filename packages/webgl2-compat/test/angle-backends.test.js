// Regression (KB-FF-ANGLEPICK1, 2026-11-29): bias-browser and d3d11-control-flow forced every ANGLE back end of the
// platform with Chromium's --use-angle, so on native Firefox 161 (which has no such switch and only Direct3D 11 on
// Windows) the Vulkan leg failed "did not match /Vulkan/". On Firefox each now runs the one back end Firefox gives.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ANGLE_BACKENDS, angleBackends } from './angle-backends.mjs';

test("Chromium forces each of the platform's ANGLE back ends; Firefox runs the one it gives", () => {
  assert.deepEqual(
    angleBackends('win32', 'chromium').map(([b, , args]) => [b, args]),
    [
      ['d3d11', ['--use-angle=d3d11']],
      ['vulkan', ['--use-angle=vulkan']],
    ],
  );
  assert.equal(angleBackends('win32', 'chromium')[1][1], ANGLE_BACKENDS.win32[1][1]);
  const firefox = angleBackends('win32', 'firefox');
  assert.deepEqual(
    firefox.map(([b, , args]) => [b, args]),
    [['d3d11', []]],
  );
  assert.match('ANGLE (NVIDIA, NVIDIA GeForce 8800 GTX Direct3D11 vs_5_0 ps_5_0), or similar', firefox[0][1]);
  assert.deepEqual(
    angleBackends('linux', 'firefox').map(([b, , args]) => [b, args]),
    [['default', []]],
  );
  assert.throws(() => angleBackends('aix', 'chromium'), /No ANGLE backends listed for aix/);
  for (const f of ['bias-browser.mjs', 'd3d11-control-flow-browser.mjs']) {
    const source = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.match(source, /angleBackends\(process\.platform, /);
    assert.doesNotMatch(source, /--use-angle=\$\{backend\}/);
  }
});
