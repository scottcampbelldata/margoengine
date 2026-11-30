// KB-FF-COMPOSETIME1: on ANGLE Direct3D 11 the layer keeps colour output 0 for a constant and draws target 0 into
// another draw buffer, so a program with several targets has its pixel shader compiled once and not twice
// (device/link-output.ts). Two checks:
// 1. Pixels: every case of test/mrt-slot.html (clear, load, discard, blend, write masks, null targets, seven and eight
//    targets, 4x resolve) gives on the layer, on each real ANGLE back end of the platform, the bytes native WebGPU gives.
// 2. Work (Chromium on Direct3D 11): the browser's trace of one such program holds exactly two pixel shader compiles,
//    the link's, whose one output is the constant, and the draw's, with every target: one compile of the program's
//    outputs, where there were two.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { angleBackends } from './angle-backends.mjs';
import { pixelCompiles } from './support/pixel-compiles.mjs';

const path = '/packages/webgl2-compat/test/mrt-slot.html';

const native = await openBrowser({ startPath: path, port: 'free', compat: false, args: [] });
const browserName = native.hardware.browserName;
let expected;
try {
  await native.page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  const r = await native.page.evaluate(() => window.check.native());
  assert.deepEqual(r.errors, [], 'native WebGPU takes every case');
  expected = r.results;
  // The reference itself: the clear shows beside the triangle and the draw inside it, in the first and the last target.
  const [first, , , last] = expected.four;
  assert.notDeepEqual(first.slice(0, 4), first.slice(28, 32), 'four: the draw and the clear differ in target 0');
  assert.notDeepEqual(last.slice(0, 4), last.slice(28, 32), 'four: the draw and the clear differ in target 3');
  assert.ok(
    expected.discard[0].every((b) => b === 0),
    'discard: a discarded target loads zeros',
  );
} finally {
  await native.close();
}
for (const [backend, renderer, args] of angleBackends(process.platform, browserName)) {
  const context = await openBrowser({ startPath: path, port: 'free', compat: false, args });
  const errors = [];
  context.page.on('pageerror', (error) => errors.push(error.message));
  try {
    assert.match(context.hardware.webglRenderer, renderer);
    await context.page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    // The trace first: the browser answers a program it compiled before from its cache, with no compile.
    const direct3d = /D3D11|Direct3D/.test(context.hardware.webglRenderer);
    if (direct3d && browserName !== 'firefox') {
      const chromium = context.page.context().browser();
      await chromium.startTracing(context.page, { categories: ['gpu.angle', 'disabled-by-default-gpu.angle'] });
      await context.page.evaluate(() => window.check.one('seven'));
      // The page's own program, by its entry point's name in the HLSL (the layer's helper programs are not counted).
      const compiles = pixelCompiles((await chromium.stopTracing()).toString()).filter((c) => /f_qfs/.test(c.source));
      assert.deepEqual(
        compiles.map((c) => [c.targets, c.constant]),
        [
          [1, true],
          [7, false],
        ],
        `${backend}: the pixel shader compiles of a 7-target program, [render targets, writes the constant alone]`,
      );
      console.log(
        `${backend}: a 7-target program compiles its outputs once (link ${compiles[0].ms} ms with a constant ` +
          `output, first draw ${compiles[1].ms} ms)`,
      );
    } else console.log(`${backend}: compile count not run (a Chromium trace of ANGLE Direct3D 11 counts them)`);
    const r = await context.page.evaluate(() => window.check.compat());
    assert.deepEqual(r.errors, [], `${backend}: the layer takes every case`);
    for (const name of Object.keys(expected))
      assert.deepEqual(r.results[name], expected[name], `${backend}: ${name} reads as native WebGPU`);
    assert.deepEqual(errors, []);
    console.log(`${backend}: ${Object.keys(expected).length} multi-target cases give native WebGPU's bytes`);
  } finally {
    await context.close();
  }
}
