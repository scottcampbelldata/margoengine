// Real-GPU proof (run from the repository root after building packages):
//   node packages/scatter/test/place.browser.mjs
// scatterPlacements (KB-SCATTER-CPUPLACE1) places on the CPU the instances the distribute pass places on the GPU:
// for density, clumps, clearings, paths and exclusions, and a density map, the two sets agree but for instances on the
// edge of a float32 rule, and each shared instance's transform agrees to a millimetre.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';

const context = await openBrowser({ startPath: '/packages/scatter/test/place.html', port: 'free' }),
  { page, hardware } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(m.text());
});
await runSuite(
  async () => {
    console.log('adapter', JSON.stringify(hardware.webgpu));
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const r = await page.evaluate(() => window.check.run());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(pageErrors, []);
    for (const [name, c] of Object.entries(r.cases)) {
      assert.ok(c.gpu > 1000, `${name}: ${c.gpu} instances on the GPU`);
      assert.ok(c.both >= 0.995 * Math.max(c.gpu, c.cpu), `${name}: ${c.both} shared of ${c.gpu} GPU and ${c.cpu} CPU`);
      assert.ok(c.worst < 1e-3, `${name}: transforms differ by ${c.worst}`);
    }
    console.log('ok scatter place', JSON.stringify(r.cases));
  },
  () => context.close(),
);
watchExit();
