import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { BLANK, openBrowser } from './browser.js';
import { pairCoverage, selectCompositionRows } from './support/composition-contracts.mjs';
import { compositionJobs, runLanes, runScene } from './support/composition-run.mjs';
import { showHelp } from './support/help.mjs';

if (
  !showHelp(
    'node scripts/composition-browser-tests.mjs [--packages=taa,dof] [--lanes=3]\nRun selected C2 rows on both backends at 1x and 4x MSAA, on up to --lanes browsers at once.',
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
  const lanes = process.argv.find((a) => a.startsWith('--lanes='))?.slice(8);
  // One native browser or one compatibility browser a lane, the latter on the default ANGLE backend.
  const open = async ({ backend }) => {
    const browser = await openBrowser({
      startPath: `/tests/composition/${rows[0].id}.html`,
      openPath: BLANK,
      port: 'free',
      compat: backend === 'webgl2-compat',
    });
    const pageErrors = [];
    browser.page.on('pageerror', (error) => pageErrors.push(error.message));
    return { page: browser.page, close: () => browser.close(), pageErrors };
  };
  const run = async ({ page, pageErrors }, { backend, row }) => {
    await page.goto(new URL(`/tests/composition/${row.id}.html`, page.url()).href);
    await page.waitForFunction(() => !!window.composition, null, { timeout: 60_000 });
    for (const samples of [1, 4]) {
      const label = `${row.id} ${backend} ${samples}x ${row.members.join('+')}`;
      console.log(`RUN ${label}`);
      const result = await runScene(() => page.evaluate((samples) => window.composition.run(samples), samples), {
        label,
        probe: () =>
          page.evaluate(() => JSON.stringify(globalThis.__margoPipelines ?? null)).then((p) => `pipelines ${p}`),
      });
      assert.deepEqual(result.errors, [], `${row.id} ${row.members.join('+')}`);
      assert.deepEqual(pageErrors, [], `${row.id}: browser error`);
      results.push({ backend, ...result });
      console.log(`PASS ${row.id} ${backend} ${samples}x ${row.members.join('+') || '(baseline)'}`);
    }
  };
  await runLanes(compositionJobs(rows), { ...(lanes === undefined ? {} : { lanes: Number(lanes) }), open, run });
  // The report lists native WebGPU first, then the layer, each by scene and sample count, whatever order they ran in.
  const key = (r) => `${r.backend === 'webgpu' ? 0 : 1} ${r.id} ${r.samples}`;
  results.sort((a, b) => key(a).localeCompare(key(b)));
  const coverage = pairCoverage(
    matrix.target,
    rows.map((r) => r.members),
  );
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/composition.json', `${JSON.stringify({ coverage, results }, null, 2)}\n`);
  console.log(`C2 passed on both backends at 1x and 4x: ${coverage.covered}/${coverage.total} pairs`);
}
