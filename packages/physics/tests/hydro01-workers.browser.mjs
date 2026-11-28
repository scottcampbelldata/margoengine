import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, preview } from 'vite';
import { openBrowser } from '../../../scripts/browser.js';
import { expectedHydroWork, hydroCases, hydroCell } from './fixtures/hydro01-workers.mjs';

const output = resolve('test-results');
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(output, 'hydro01-worker-consumer-'));
try {
  await writeFile(join(root, 'index.html'), '<script type="module" src="./index.js"></script>');
  await writeFile(
    join(root, 'index.js'),
    `
    window.hydroWorkers = new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./world.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => { worker.terminate(); resolve(data); };
      worker.onerror = ({ message }) => { worker.terminate(); reject(new Error(message)); };
    });
  `,
  );
  await writeFile(
    join(root, 'world.js'),
    `
    import { followHydro } from '../../packages/physics/tests/fixtures/hydro01-workers.mjs';
    const ChromiumWorker = globalThis.Worker;
    let starts = 0, stops = 0;
    globalThis.Worker = class extends ChromiumWorker {
      constructor(url, config) { super(url, config); starts++; }
      terminate() { stops++; super.terminate(); }
    };
    async function verify() {
      const runs = [];
      for (const threads of [0, 1, 2, 4]) runs.push(await followHydro('basin', threads));
      return { isolated: crossOriginIsolated, helpers: [starts, stops], runs };
    }
    void verify().then(
      result => postMessage(result),
      error => postMessage({ error: error.stack ?? String(error) }),
    );
  `,
  );
  await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    build: { target: 'es2022' },
    worker: { format: 'es' },
  });
  const assets = join(root, 'dist/assets');
  const files = await readdir(assets);
  for (const [variant, pattern] of [
    ['shallow-step-kernel', /^shallow-step-kernel-(?!shared-).*\.wasm$/],
    ['shallow-step-kernel-shared', /^shallow-step-kernel-shared-.*\.wasm$/],
  ]) {
    const matches = files.filter((name) => pattern.test(name));
    assert.equal(matches.length, 1, `Keep ${variant} as a separate packaged Wasm asset.`);
    assert.deepEqual(
      await readFile(join(assets, matches[0])),
      await readFile(new URL(`../dist/${variant}.wasm`, import.meta.url)),
    );
  }
  assert.equal(files.filter((name) => /^solver-phase-thread-.*\.js$/.test(name)).length, 1);
  const app = await preview({
    root,
    configFile: false,
    logLevel: 'warn',
    preview: {
      host: '127.0.0.1',
      port: 0,
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    },
  });
  try {
    const { page, close } = await openBrowser({
      startPath: '/tools/shot/blank.html',
      port: 'free',
      softwareAdapterOk: true,
    });
    try {
      const address = app.httpServer.address();
      assert.ok(address && typeof address === 'object');
      await page.goto(`http://127.0.0.1:${address.port}/`);
      const result = await page.evaluate(() =>
        Promise.race([
          window.hydroWorkers,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('The packaged water stage helpers did not finish.')), 20_000),
          ),
        ]),
      );
      assert.equal(result.error, undefined, result.error);
      assert.ok(result.isolated);
      assert.deepEqual(result.helpers, [4, 4]);
      const reference = result.runs[0].accepted;
      assert.deepEqual(reference.physical.cell, hydroCell);
      assert.ok(reference.physical.wet > reference.physical.initialWet);
      assert.ok(reference.physical.budget.inflow > 0 && reference.physical.budget.rain > 0);
      for (const [i, threads] of [1, 2, 4].entries()) {
        const { accepted, replay } = result.runs[i + 1];
        assert.deepEqual(accepted.physical, reference.physical);
        assert.deepEqual(accepted.snapshot, reference.snapshot);
        assert.deepEqual(accepted, replay);
        const { columns, rows } = hydroCases.basin;
        for (const { substeps, native } of accepted.work)
          assert.deepEqual(native, expectedHydroWork(columns * rows, substeps, threads));
      }
      console.log(
        'HYDRO-01 packaged conservative stage work',
        reference.snapshot.hash,
        JSON.stringify(result.runs[3].accepted.work.at(-1)),
      );
    } finally {
      await close();
    }
  } finally {
    await app.close();
  }
} finally {
  // mkdtemp created this exact child of the ignored test-results directory.
  await rm(root, { recursive: true, force: true });
}
