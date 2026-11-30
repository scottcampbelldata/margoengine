import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  COMPOSITION_LANES,
  SCENE_LIMIT_MS,
  compositionJobs,
  runLanes,
  runScene,
} from '../scripts/support/composition-run.mjs';
import { DEFAULT_MINUTES } from '../scripts/run-with-timeout.mjs';

const never = () => new Promise(() => {});

// Regression (c2-003, 2026-11-10): a scene whose page never answered held the GPU for 195.7 s until the lease monitor
// reclaimed it, with no row named. It must now fail at its own limit with a coded error naming the scene.
test('a scene that never returns fails with ERR_COMPOSITION_STALL naming it and the page state', async () => {
  await assert.rejects(
    runScene(never, { label: 'c2-003 webgl2-compat 1x', limitMs: 20, probe: () => 'pipelines {"pending":2}' }),
    (error) =>
      error.code === 'ERR_COMPOSITION_STALL' &&
      error.message.includes('c2-003 webgl2-compat 1x') &&
      error.message.includes('pipelines {"pending":2}'),
  );
});

test('a page blocked in a native call still fails: the probe is bounded too', async () => {
  await assert.rejects(
    runScene(never, { label: 'blocked', limitMs: 20, probe: never, probeMs: 20 }),
    (error) => error.code === 'ERR_COMPOSITION_STALL' && error.message.includes('did not answer'),
  );
  await assert.rejects(
    runScene(never, {
      label: 'probe error',
      limitMs: 20,
      probe: () => {
        throw new Error('page closed');
      },
    }),
    (error) => error.code === 'ERR_COMPOSITION_STALL' && error.message.includes('page closed'),
  );
});

test('a scene that settles keeps its own result or error', async () => {
  assert.deepEqual(await runScene(async () => ({ errors: [] }), { label: 'ok', limitMs: 1000 }), { errors: [] });
  await assert.rejects(
    runScene(
      async () => {
        throw new Error('probe 0 channel 1');
      },
      { label: 'fails', limitMs: 1000 },
    ),
    /probe 0 channel 1/,
  );
});

test("the scene limit ends well before the suite's own run limit, so the scene is named", () => {
  // runLimitMs in scripts/gpu-package-tests.mjs: at most DEFAULT_MINUTES (10) per run.
  assert.ok(SCENE_LIMIT_MS < 3 * 60_000);
  assert.ok(SCENE_LIMIT_MS < DEFAULT_MINUTES * 60_000);
});

// The tracer rows ran on ANGLE Vulkan while the path tracer never compiled on Direct3D 11 (04f611773). Its staged route
// compiles there now, so every compatibility row runs on the default backend again and none is moved off it.
test('the browser runner bounds every scene and runs every row on the default ANGLE backend', () => {
  const runner = readFileSync(new URL('../scripts/composition-browser-tests.mjs', import.meta.url), 'utf8');
  assert.match(runner, /runScene\(\(\) => page\.evaluate\(/);
  assert.match(runner, /compat: backend === 'webgl2-compat'/);
  assert.match(runner, /runLanes\(compositionJobs\(rows\)/);
  assert.doesNotMatch(runner, /use-angle|browserArgs|compatArgs/);
  assert.doesNotMatch(runner, /await browser\.page\.evaluate\(\(samples\) => window\.composition\.run/);
});

// Regression (KB-FF-COMPOSETIME1, 2026-11-30): one browser at a time ran every scene, so Firefox compiled the voxel
// path tracer's programs fourteen times one after another and the step passed its 600 s limit.
test('the scenes run on several browsers at once, the slowest first, and every one once', async () => {
  const rows = [
    { id: 'c2-001', members: ['post'] },
    { id: 'c2-002', members: ['sky'] },
    { id: 'c2-003', members: ['voxel-pathtracer'] },
  ];
  const jobs = compositionJobs(rows);
  assert.deepEqual(
    jobs.map((j) => `${j.backend} ${j.row.id}`),
    ['webgl2-compat', 'webgpu'].flatMap((b) => ['c2-003', 'c2-001', 'c2-002'].map((id) => `${b} ${id}`)),
  );
  let running = 0,
    most = 0,
    open = 0,
    opened = 0;
  const ran = [];
  await runLanes(jobs, {
    open: async ({ backend }) => {
      opened++;
      open++;
      return { backend, close: async () => void open-- };
    },
    run: async (browser, job) => {
      assert.equal(browser.backend, job.backend, 'a job ran on a browser of the other backend');
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      ran.push(job);
    },
  });
  assert.equal(COMPOSITION_LANES, 3);
  assert.equal(most, 3);
  assert.equal(ran.length, jobs.length);
  assert.equal(new Set(ran).size, jobs.length);
  assert.equal(open, 0, 'a browser stayed open');
  assert.ok(opened <= 2 * COMPOSITION_LANES, `${opened} browsers opened`);
});

test('a failed scene stops the lanes, closes every browser and fails the run with its own error', async () => {
  const jobs = Array.from({ length: 9 }, (_, i) => ({ backend: 'webgpu', i }));
  let open = 0;
  const started = [];
  await assert.rejects(
    runLanes(jobs, {
      lanes: 3,
      open: async () => {
        open++;
        return { close: async () => void open-- };
      },
      run: async (_, { i }) => {
        started.push(i);
        if (i === 1) throw new Error('scene 1 failed');
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
    }),
    /scene 1 failed/,
  );
  assert.deepEqual(started, [0, 1, 2]);
  assert.equal(open, 0);
});

test('a browser whose close fails (a WGSL error) fails the run', async () => {
  await assert.rejects(
    runLanes([{ backend: 'webgpu' }], {
      open: async () => ({
        close: async () => {
          throw new Error('WGSL compile errors');
        },
      }),
      run: async () => {},
    }),
    /WGSL compile errors/,
  );
  await assert.rejects(runLanes([], { lanes: 0, open: async () => ({}), run: async () => {} }), RangeError);
});
