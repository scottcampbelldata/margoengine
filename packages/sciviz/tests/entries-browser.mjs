// Real-GPU checks of the sciviz entries that draw (grids, graph, geo), natively and on the WebGL2 compatibility layer
// (one GPU job; from the repository root after building packages):
//   node scripts/run-with-timeout.mjs -- node packages/sciviz/tests/entries-browser.mjs
// Each case must draw (enough lit pixels), and the layer's pixels must match native WebGPU by the layer's parity
// measure: at most 0.1% of pixels with a channel difference d > 2, and mean d at most 0.25. Results go to
// test-results/sciviz-entries.json.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';

process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
const MAX_SHARE = 0.001,
  MAX_MEAN = 0.25;
const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);

async function run(compat) {
  const query = new URLSearchParams({ ...(compat ? { compat: '1' } : {}), ...(only ? { only } : {}) });
  const context = await openBrowser({ startPath: `/packages/sciviz/tests/entries.html?${query}`, port: compat ? 5246 : 5245 });
  const { page, hardware } = context;
  const errors = [],
    logged = [],
    missed = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A case may ask for a file it knows is not there (a map tile, to count it as missing): it names the path in
  // window.expectedMissing. The 404 answers must be exactly those paths, read from the responses, since Firefox prints
  // no console line for one (KB-FF-404LINE1); Chromium's 404 line for such a path is the one console error allowed.
  page.on('response', (r) => {
    if (r.status() === 404) missed.push(new URL(r.url()).pathname);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') logged.push({ text: m.text(), url: m.location().url });
  });
  page.setDefaultTimeout(300_000);
  try {
    await page.waitForFunction(() => window.entriesReady === true);
    const report = await page.evaluate(() => window.runEntryChecks());
    const expected = await page.evaluate(() => window.expectedMissing ?? []);
    for (const { text, url } of logged)
      if (!(/ 404 /.test(text) && expected.includes(new URL(url || 'about:blank').pathname))) errors.push(text);
    assert.deepEqual(errors, []);
    assert.deepEqual(missed.sort(), expected.sort(), 'the 404 answers are the expected ones');
    return { hardware, report };
  } finally {
    await context.close();
  }
}

const native = await run(false),
  layer = await run(true);
const results = [];
for (const name of Object.keys(native.report.images)) {
  const a = Buffer.from(native.report.images[name].data, 'base64'),
    b = Buffer.from(layer.report.images[name].data, 'base64');
  assert.equal(a.length, b.length, name);
  let over = 0,
    sum = 0;
  for (let p = 0; p < a.length; p += 4) {
    const d = Math.max(Math.abs(a[p] - b[p]), Math.abs(a[p + 1] - b[p + 1]), Math.abs(a[p + 2] - b[p + 2]));
    sum += d;
    if (d > 2) over++;
  }
  const count = a.length / 4,
    share = over / count,
    mean = sum / count;
  results.push({ name, lit: native.report.images[name].lit, share, mean });
  assert.ok(native.report.images[name].lit > 500, `${name}: only ${native.report.images[name].lit} lit pixels natively`);
  assert.ok(share <= MAX_SHARE && mean <= MAX_MEAN, `${name}: the WebGL2 layer differs from native (share ${share}, mean ${mean})`);
}
await mkdir('test-results', { recursive: true });
await writeFile(
  'test-results/sciviz-entries.json',
  JSON.stringify({ hardware: native.hardware, checks: native.report.checks, compatChecks: layer.report.checks, results }, null, 2),
);
console.log(JSON.stringify(results));
console.log(`sciviz entries: ${results.length} cases drew natively and on the WebGL2 layer with the same pixels`);
