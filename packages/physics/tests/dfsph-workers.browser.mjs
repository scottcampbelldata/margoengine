import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { build, preview } from 'vite';
import { openBrowser } from '../../../scripts/browser.js';
import { particleCount, shiftedCell } from './fixtures/dfsph-workers.mjs';

const output = resolve('test-results');
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(output, 'dfsph-worker-consumer-'));
assert.equal(dirname(root), output);
try {
  await writeFile(join(root, 'index.html'), '<script type="module" src="./index.js"></script>');
  await writeFile(
    join(root, 'index.js'),
    `
    import { DfsphSolver } from '@margoengine/physics/dfsph';
    import { worldMemory } from '@margoengine/physics/world';

    window.dfsphWorkers = (async () => {
      const windowError = await DfsphSolver.load(worldMemory(true), { threads: 4 }).then(
        (solver) => { solver.dispose(); return null; },
        ({ name, code, message }) => ({ name, code, message }),
      );
      const worker = new Worker(new URL('./world.js', import.meta.url), { type: 'module' });
      try {
        const results = await new Promise((resolve, reject) => {
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = ({ message }) => reject(new Error(message));
          worker.onmessageerror = () => reject(new Error('The DFSPH host returned an unreadable result.'));
        });
        return { windowError, ...results };
      } finally {
        worker.terminate();
      }
    })();
  `,
  );
  await writeFile(
    join(root, 'world.js'),
    `
    import { verifyDfsphWorkers } from '../../packages/physics/tests/fixtures/dfsph-workers.mjs';
    void verifyDfsphWorkers().then(
      (result) => postMessage(result),
      (error) => postMessage({ error: error.stack ?? String(error) }),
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
    ['dfsph-kernel', /^dfsph-kernel-(?!shared-|threaded-).*\.wasm$/],
    ['dfsph-kernel-shared', /^dfsph-kernel-shared-.*\.wasm$/],
    ['dfsph-kernel-threaded', /^dfsph-kernel-threaded-.*\.wasm$/],
  ]) {
    const matches = files.filter((name) => pattern.test(name));
    assert.equal(matches.length, 1, 'Bundle ' + variant + ' as a separate Wasm asset.');
    assert.deepEqual(
      await readFile(join(assets, matches[0])),
      await readFile(new URL('../dist/' + variant + '.wasm', import.meta.url)),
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
      await page.goto('http://127.0.0.1:' + address.port + '/');
      await page.waitForFunction(() => window.dfsphWorkers instanceof Promise, null, { timeout: 15_000 });
      const result = await page.evaluate(async () => {
        let timer;
        try {
          return await Promise.race([
            window.dfsphWorkers,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('The packaged DFSPH workers did not finish.')), 30_000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      });
      assert.equal(result.error, undefined, result.error);
      assert.equal(result.windowError?.name, 'MargoError');
      assert.equal(result.windowError?.code, 'unsupported');
      assert.match(result.windowError?.message, /worker|threads:\s*1/i);
      assert.equal(result.isolated, true);
      assert.ok(
        result.exact,
        'Exact signed world mismatch in packaged 1/2/4 runs: ' +
          JSON.stringify(
            result.runs.map(({ checkpoint, accepted }) => [checkpoint.hash, ...accepted.map(({ hash }) => hash)]),
          ),
      );

      for (const [i, threads] of [1, 2, 4].entries()) {
        const { shared, helpers, checkpoint, accepted, replayed } = result.runs[i];
        assert.ok(shared && replayed);
        assert.deepEqual(helpers, [threads - 1, threads - 1]);
        assert.equal(checkpoint.statistics.particles, particleCount);
        assert.ok(checkpoint.statistics.densityIterations > 0 && checkpoint.statistics.viscosityIterations > 0);
        const baseline = result.runs[0].accepted;
        for (const [frame, state] of accepted.entries()) {
          assert.deepEqual(state.particleCell, shiftedCell);
          assert.deepEqual(state.impactCell, shiftedCell);
          assert.equal(state.mass, checkpoint.mass);
          assert.equal(state.statistics.particles, particleCount);
          assert.ok(state.statistics.cachedPressurePairs > particleCount);
          assert.ok(state.impact[4] > 0 && state.impact[5] > 0 && state.impact[6] > 0);
          const { work } = state;
          assert.deepEqual(
            work.map(({ participant }) => participant),
            Array.from({ length: threads }, (_, rank) => rank),
          );
          for (const lane of work) {
            for (const count of [lane.residualCalls, lane.particleRows, lane.neighborEvaluations])
              assert.ok(Number.isSafeInteger(count) && count > 0);
          }
          const serial = baseline[frame].work[0];
          assert.ok(work.every(({ residualCalls }) => residualCalls === serial.residualCalls));
          const sum = (field) => work.reduce((value, lane) => value + lane[field], 0);
          assert.equal(sum('particleRows'), serial.particleRows);
          assert.equal(sum('neighborEvaluations'), serial.neighborEvaluations);
          assert.equal(serial.particleRows, serial.residualCalls * particleCount);
          const split = (rank) => Math.floor((rank * particleCount) / threads);
          assert.deepEqual(
            work.map(({ particleRows }) => particleRows),
            work.map(({ participant: rank }) => (split(rank + 1) - split(rank)) * serial.residualCalls),
          );
        }
      }
      const final = result.runs[2].accepted.at(-1);
      console.log('FLUID-01 packaged DFSPH workers', {
        hash: final.hash,
        bytes: final.bytes,
        particles: particleCount,
        work: final.work,
        impact: final.impact.slice(4),
      });
    } finally {
      await close();
    }
  } finally {
    await app.close();
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
