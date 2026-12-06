// Real-GPU check (run from the repository root after building packages):
//   node packages/terrain/test/hex.browser.mjs
// A layer texture repeats every 4 m, and with one read a spot the repeat drew a regular grid wherever a stretch of
// ground filled the view: Above the Treeline's foreground turf and its alpine rock faces showed the tile lattice at film
// distance. `TerrainLayer.tiling` 'hex' (the default) reads each spot at random offsets on a hexagonal lattice (Heitz
// and Neyret 2018; Mikkelsen 2022). Straight down from 18.4 m (bump.html `repeat`), one repeat spans about 48 pixels:
// with 'grid' the ground correlates with itself one repeat over (above 0.9 at the best lag of 40 to 56 pixels); with
// 'hex' it may not (under 0.5), by rule, through painted weights and with bump relief and macro tone; and hex keeps
// the texture's own contrast (its luma deviation at least 0.7 of the grid's).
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
      ['grid', { tiling: 'grid' }, 'repeat'],
      ['hex', {}, 'repeat'],
      ['hexWeighted', {}, 'repeat', true],
      ['hexSurface', { bump: 0.5, macro: 0.3 }, 'repeat'],
      ['gridSurface', { bump: 0.5, macro: 0.3, tiling: 'grid' }, 'repeat'],
    ];
    for (const [name, ...shot] of shots)
      assert.deepEqual(await page.evaluate((a) => window.check.show(...a), [name, ...shot]), [], name);
    assert.deepEqual(pageErrors, []);
    const best = (name) =>
      page.evaluate((n) => {
        let top = -1;
        for (let lag = 40; lag <= 56; lag++)
          top = Math.max(top, window.check.correlation(n, lag, 0), window.check.correlation(n, 0, lag));
        return top;
      }, name);
    const result = {};
    for (const [name] of shots)
      result[name] = {
        lag: await best(name),
        deviation: (await page.evaluate((n) => window.check.stats(n), name)).deviation,
      };
    for (const name of ['grid', 'gridSurface'])
      assert.ok(
        result[name].lag > 0.9,
        `${name}: the plain repeat lines up one repeat over, ${result[name].lag.toFixed(3)}`,
      );
    for (const name of ['hex', 'hexWeighted', 'hexSurface'])
      assert.ok(
        result[name].lag < 0.5,
        `${name}: hex tiling draws no grid, correlation ${result[name].lag.toFixed(3)}`,
      );
    for (const name of ['hex', 'hexWeighted'])
      assert.ok(
        result[name].deviation >= 0.7 * result.grid.deviation,
        `${name}: hex keeps the texture's contrast, ${result[name].deviation.toFixed(2)} of ${result.grid.deviation.toFixed(2)}`,
      );
    console.log(
      `ok terrain hex tiling: ${Object.entries(result)
        .map(([n, r]) => `${n} lag ${r.lag.toFixed(3)} deviation ${r.deviation.toFixed(2)}`)
        .join(', ')}`,
    );
  },
  () => context.close(),
);
watchExit();
