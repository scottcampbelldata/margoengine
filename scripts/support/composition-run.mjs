// Running C2 composition scenes (scripts/composition-browser-tests.mjs): a hard limit per scene, so a scene that never
// returns fails at once naming itself instead of running on until the suite's own time limit ends the whole run.
// Every row's compatibility pass runs on the browser's default ANGLE backend (Direct3D 11 on Windows), the voxel path
// tracer's included since its staged route compiles there (packages/voxel-pathtracer, test:gpu:d3d11).

/**
 * The most one scene run (both of its pipeline waits and its readbacks) may take: well under the suite's own run limit
 * (runLimitMs in scripts/gpu-package-tests.mjs, at most 10 minutes), so the scene is named before that limit ends the
 * whole run.
 */
export const SCENE_LIMIT_MS = 150_000;

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

/**
 * Resolves what `run()` resolves. When it has not settled after `limitMs`, rejects with an Error coded
 * ERR_COMPOSITION_STALL naming `label` and the page state `probe()` reports (itself bounded by `probeMs`, since a page
 * blocked in a native call answers nothing). The caller then closes the browser.
 * @template T
 * @param {() => Promise<T>} run
 * @param {{ label: string, limitMs?: number, probe?: () => Promise<string> | string, probeMs?: number }} options
 * @returns {Promise<T>}
 */
export async function runScene(run, { label, limitMs = SCENE_LIMIT_MS, probe = () => '', probeMs = 5_000 }) {
  const pending = Promise.resolve().then(run);
  // Settles after the browser is closed for a stall; that late rejection is not a second failure.
  pending.catch(() => {});
  const stalled = Symbol('stalled');
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(stalled), limitMs);
  });
  try {
    const result = await Promise.race([pending, deadline]);
    if (result !== stalled) return result;
  } finally {
    clearTimeout(timer);
  }
  const state = await Promise.race([
    Promise.resolve()
      .then(probe)
      .then(
        (s) => String(s),
        (error) => `the probe failed: ${error?.message ?? error}`,
      ),
    sleep(probeMs).then(() => `the page did not answer within ${probeMs / 1000} s`),
  ]);
  throw Object.assign(
    new Error(
      `ERR_COMPOSITION_STALL: ${label} did not finish within ${limitMs / 1000} s; page state: ${state}. ` +
        'See docs/integration-composition.md',
    ),
    { code: 'ERR_COMPOSITION_STALL' },
  );
}

/**
 * The most browsers a composition run has open at once. The WebGL2 layer compiles every program of a scene on the
 * browser's one GPU thread, and Firefox keeps no compiled program from one device to the next and has no
 * KHR_parallel_shader_compile, so one Firefox compiled the voxel path tracer's programs fourteen times in a row: the
 * layer's runs took 1,070 s against native WebGPU's 152 s and the step passed its 600 s limit (KB-FF-COMPOSETIME1).
 * Each browser has a GPU process of its own, so their compiles run side by side.
 */
export const COMPOSITION_LANES = 3;

/**
 * Every scene once on each backend, longest first: the WebGL2 layer's before native WebGPU's, and among them those with
 * the voxel path tracer, whose staged programs are the slowest compile by far.
 * @template {{ id: string, members: string[] }} Row
 * @param {Row[]} rows
 * @returns {{ backend: 'webgpu' | 'webgl2-compat', row: Row }[]}
 */
export function compositionJobs(rows) {
  const traced = (row) => Number(row.members.includes('voxel-pathtracer'));
  const slowest = [...rows].sort((a, b) => traced(b) - traced(a));
  return /** @type {const} */ (['webgl2-compat', 'webgpu']).flatMap((backend) =>
    slowest.map((row) => ({ backend, row })),
  );
}

/**
 * Runs every job on up to `lanes` browsers at once. A lane takes the next job as soon as it is free and keeps its
 * browser while the jobs are on one backend. After a failure no lane takes another job; the jobs under way finish,
 * every browser is closed, and the first failure is thrown (a browser's `close()` can fail the run by itself).
 * @template {{ backend: string }} Job
 * @template {{ close: () => Promise<void> }} Browser
 * @param {Job[]} jobs
 * @param {{ lanes?: number, open: (job: Job) => Promise<Browser>,
 *   run: (browser: Browser, job: Job) => Promise<void> }} options
 */
export async function runLanes(jobs, { lanes = COMPOSITION_LANES, open, run }) {
  if (!Number.isInteger(lanes) || lanes < 1) throw new RangeError(`lanes must be a whole number from 1, got ${lanes}`);
  const queue = [...jobs],
    browsers = new Set();
  let failure;
  const close = async (browser) => {
    browsers.delete(browser);
    await browser.close();
  };
  const lane = async () => {
    let browser, backend;
    try {
      while (queue.length && !failure) {
        const job = queue.shift();
        if (job.backend !== backend) {
          if (browser) await close(browser);
          browser = await open(job);
          browsers.add(browser);
          backend = job.backend;
        }
        await run(browser, job);
      }
    } catch (error) {
      failure ??= { error };
    }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, jobs.length) }, lane));
  for (const browser of [...browsers])
    try {
      await close(browser);
    } catch (error) {
      failure ??= { error };
    }
  if (failure) throw failure.error;
}
