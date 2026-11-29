// Real-GPU regression test of KB-SHADOWS-BACKFACE1: a double-sided surface lit on its back face looked its shadows up
// with the normal offset pointing away from the sun, so it took itself for a caster. back-face.html draws one sheet
// twice from the same points, wound and normalled toward the viewer and turned away; both frames must match, under
// Shadows and under VirtualShadows. Run from the repository root after building core and shadows:
// node scripts/run-with-timeout.mjs --max=5 -- node packages/shadows/test/back-face-browser.mjs [--compat]
// Before the fix 24,346 of the sheet's 74,240 pixels drew differently under Shadows (WebGPU, 2026-11-29).
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

// A pixel differs when a channel is off by more than LEVELS of 255; at most DIFFERENT of the sheet's pixels may.
const LEVELS = 6,
  DIFFERENT = 0.002;

process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
const pageErrors = [];
for (const virtual of [false, true]) {
  const name = virtual ? 'VirtualShadows' : 'Shadows',
    context = await openBrowser({
      startPath: `/packages/shadows/test/back-face.html${virtual ? '?virtual' : ''}`,
      port: 'free',
    }),
    { page } = context;
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()));
  try {
    await page.waitForFunction(() => window.ready, null, { timeout: 120000 });
    const shot = async (face, shadowed) => {
      assert.deepEqual(await page.evaluate(([f, s]) => window.check.show(f, s), [face, shadowed]), []);
      return decodePNG(await page.locator('canvas').screenshot());
    };
    const open = await shot('front', false),
      front = await shot('front', true),
      back = await shot('back', true);
    let sheet = 0,
      different = 0,
      darkened = 0;
    for (let p = 0; p < open.width * open.height * 4; p += 4) {
      // The sheet's lit pixels: brighter than the black background.
      if (open.data[p] + open.data[p + 1] + open.data[p + 2] < 30) continue;
      sheet++;
      const gap = Math.max(...[0, 1, 2].map((k) => Math.abs(front.data[p + k] - back.data[p + k])));
      if (gap > LEVELS) different++;
      if (front.data[p + 1] - back.data[p + 1] > LEVELS) darkened++;
    }
    console.log(JSON.stringify({ name, sheet, different, darkened }));
    assert.ok(sheet > 50000, `${name}: too few sheet pixels, ${sheet}`);
    assert.ok(
      different <= DIFFERENT * sheet,
      `${name}: the back face drew ${different} of ${sheet} pixels differently (${darkened} darker)`,
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close?.();
  }
}
console.log('shadows on a lit back face: ok');
