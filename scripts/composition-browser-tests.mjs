import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { BLANK, openBrowser } from './browser.js';
import { pairCoverage, selectCompositionRows } from './support/composition-contracts.mjs';
import { runScene } from './support/composition-run.mjs';
import { showHelp } from './support/help.mjs';

if (
  !showHelp(
    'node scripts/composition-browser-tests.mjs [--packages=taa,dof]\nRun selected C2 rows on both backends at 1x and 4x MSAA.',
  )
) {
  const matrix = JSON.parse(readFileSync(new URL('../tests/composition/generated.json', import.meta.url), 'utf8'));
  const packages = process.argv
    .find((a) => a.startsWith('--packages='))
    ?.slice(11)
    .split(',')
    .map((p) => p.replace('@margoengine/', ''));
  const rows = selectCompositionRows(matrix, packages);
  assert.ok(rows.length, 'No composition scenes selected');
  const results = [];
  let browser;
  try {
    // One native browser, then one compatibility browser on the default ANGLE backend, for every row.
    for (const compat of [false, true]) {
      browser = await openBrowser({
        startPath: `/tests/composition/${rows[0].id}.html`,
        openPath: BLANK,
        port: 'free',
        compat,
      });
      const pageErrors = [];
      browser.page.on('pageerror', (error) => pageErrors.push(error.message));
      for (const row of rows) {
        await browser.page.goto(new URL(`/tests/composition/${row.id}.html`, browser.page.url()).href);
        await browser.page.waitForFunction(() => !!window.composition, null, { timeout: 60_000 });
        for (const samples of [1, 4]) {
          console.log(`RUN ${row.id} ${compat ? 'webgl2-compat' : 'webgpu'} ${samples}x ${row.members.join('+')}`);
          const page = browser.page;
          const result = await runScene(() => page.evaluate((samples) => window.composition.run(samples), samples), {
            label: `${row.id} ${compat ? 'webgl2-compat' : 'webgpu'} ${samples}x ${row.members.join('+')}`,
            probe: () =>
              page.evaluate(() => JSON.stringify(globalThis.__margoPipelines ?? null)).then((p) => `pipelines ${p}`),
          });
          assert.deepEqual(result.errors, [], `${row.id} ${row.members.join('+')}`);
          assert.deepEqual(pageErrors, [], `${row.id}: browser error`);
          results.push({
            backend: compat ? 'webgl2-compat' : 'webgpu',
            ...result,
          });
          console.log(
            `PASS ${row.id} ${compat ? 'webgl2-compat' : 'webgpu'} ${samples}x ${row.members.join('+') || '(baseline)'}`,
          );
        }
      }
      await browser.close();
      browser = undefined;
    }
    const coverage = pairCoverage(
      matrix.target,
      rows.map((r) => r.members),
    );
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/composition.json', `${JSON.stringify({ coverage, results }, null, 2)}\n`);
    console.log(`C2 passed on both backends at 1x and 4x: ${coverage.covered}/${coverage.total} pairs`);
  } finally {
    await browser?.close();
  }
}
