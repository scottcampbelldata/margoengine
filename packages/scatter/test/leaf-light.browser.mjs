// Real-GPU proof of leaf light (KB-SCATTER-LEAFLIGHT1, KB-SCATTER-LEAFFACE1) on WebGPU and, with --compat, on the
// WebGL2 compatibility layer. Run from the repository root after building core, scatter and shadows:
//   node scripts/run-with-timeout.mjs --max=5 -- node packages/scatter/test/leaf-light.browser.mjs [--compat]
// 1. A card with the sun behind it is brighter with leaf light than without (the face from screen derivatives).
// 2. The same card in a wall's shadow gains nothing: the lobe is part of the shadowed direct light.
// 3. A card the sun and the viewer see from the same side gains nothing.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

const context = await openBrowser({ startPath: '/packages/scatter/test/leaf-light.html', port: 'free' }),
  { page, hardware } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(m.text());
});

/** The mean green level of a small patch at each card's middle, left then right. */
const cards = async (leaf, sun) => {
  assert.deepEqual(await page.evaluate(([l, s]) => window.check.show(l, s), [leaf, sun]), []);
  const image = await decodePNG(await page.locator('canvas').screenshot()),
    middles = await page.evaluate(() => [-1.5, 1.5].map((x) => window.check.pixel([x, 1, 0])));
  return middles.map(([u, v]) => {
    const x = Math.round(u * image.width),
      y = Math.round(v * image.height);
    let sum = 0;
    for (let dy = -6; dy <= 6; dy++)
      for (let dx = -6; dx <= 6; dx++) sum += image.data[((y + dy) * image.width + x + dx) * 4 + 1];
    return sum / 169;
  });
};

await runSuite(
  async () => {
    console.log('adapter', JSON.stringify(hardware.webgpu), hardware.compat ? 'webgl2 layer' : 'webgpu');
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const behind = { off: await cards(false, -1), on: await cards(true, -1) },
      before = { off: await cards(false, 1), on: await cards(true, 1) };
    console.log('leaf light green levels, left (open) and right (walled) card', JSON.stringify({ behind, before }));
    assert.ok(behind.off[0] > 5, `the card is drawn: ${behind.off[0]}`);
    assert.ok(behind.on[0] > behind.off[0] + 20, `lit from behind: ${behind.off[0]} off, ${behind.on[0]} on`);
    assert.ok(Math.abs(behind.on[1] - behind.off[1]) <= 2, `in shadow: ${behind.off[1]} off, ${behind.on[1]} on`);
    for (const i of [0, 1])
      assert.ok(Math.abs(before.on[i] - before.off[i]) <= 2, `same side: ${before.off[i]} off, ${before.on[i]} on`);
    assert.deepEqual(pageErrors, []);
    console.log('ok scatter leaf light');
  },
  () => context.close(),
);
watchExit();
