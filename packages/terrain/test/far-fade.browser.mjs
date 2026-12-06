// Real-GPU check (run from the repository root after building packages):
//   node packages/terrain/test/far-fade.browser.mjs
// KB-TREELINE-FARGRAIN1. Mips average a texel's neighbours but keep a layer's repeat, so where one 4 m repeat spans a
// few pixels the ground drew its own tile every few pixels: a regular grain (found tracing Above the Treeline's far
// slopes, whose streaks are mostly the macro tone, still open). The layer's colour now fades to its mean as a repeat shrinks from 32 to 8 pixels across the view. Straight
// down from 147 m (bump.html `tile`), the repeat spans 6 pixels: the ground's sRGB luma deviation must be under 0.75 by
// rule and through painted weights, where the unfaded tiles spread it several levels and correlate at the 6 pixel lag.
// From 6 m (`near`) the texture is untouched and keeps its spread.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';

const context = await openBrowser({ startPath: '/packages/terrain/test/bump.html', port: 'free' }),
  { page } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()));
await runSuite(
  async () => {
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const shots = [
      ['tile', {}, 'tile'],
      ['tileWeighted', {}, 'tile', true],
      ['tileSurface', { bump: 0.5, macro: 0.001 }, 'tile'],
      ['near', {}, 'near'],
    ];
    for (const [name, ...shot] of shots)
      assert.deepEqual(await page.evaluate((a) => window.check.show(...a), [name, ...shot]), [], name);
    const stats = {};
    for (const [name] of shots) stats[name] = await page.evaluate((n) => window.check.stats(n), name);
    assert.deepEqual(pageErrors, []);
    for (const name of ['tile', 'tileWeighted', 'tileSurface'])
      assert.ok(
        stats[name].deviation < 0.75,
        `${name}: far tiles fade to the layer mean, deviation ${stats[name].deviation.toFixed(2)}`,
      );
    assert.ok(stats.near.deviation > 8, `near ground keeps its texture: deviation ${stats.near.deviation.toFixed(2)}`);
    console.log(
      `ok terrain far fade: deviation ${shots.map(([n]) => `${n} ${stats[n].deviation.toFixed(2)}`).join(', ')}`,
    );
  },
  () => context.close(),
);
watchExit();
