// KB-SHOT-FAILFAST1: a shot page whose module threw (for example on a model the loader refused) never asks for a frame,
// and tools/shot waited out its 180 s timeout before naming the error. A wait on the page now ends at the page's first
// error (watchPage, untilQueued), for renders and for the measure (tools/shot/measure.mjs), which also hands the film
// pipeline the camera's clip planes and the ground under every kept frame's camera. Playwright is a stand-in here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { frameSink, PAGE_TIMEOUT_MS, renderOnce, shotStep, untilQueued, watchPage } from '../tools/shot/render.mjs';
import { measureOpen } from '../tools/shot/measure.mjs';
import { parseShot } from '../tools/shot/shot-file.mjs';

const shotFile = (page, extra = {}) =>
  parseShot({
    format: 'margo-cutscene',
    version: 1,
    duration: 1,
    tracks: [
      {
        type: 'camera',
        id: 'camera',
        path: 'linear',
        keys: [
          { time: 0, position: [10, 2, 0], target: [0, 0, 0], fov: 40 },
          { time: 1, position: [20, 2, 0], target: [0, 0, 0], fov: 40 },
        ],
      },
    ],
    shot: {
      format: 'margo-shot',
      version: 1,
      id: 'page-error',
      seconds: 1,
      fps: 4,
      size: [64, 36],
      warmup: 2,
      probes: { mid: 0.5 },
      page: { path: 'tools/shot/test/scene.html', engine: 'shotScene.engine', ...page },
      ...extra,
    },
  });

// A stand-in page: `asks` says whether the page ever asks for a frame, `throws` is the error its module throws on load,
// and page functions run here against a stand-in driver, as the browser would run them.
function standIn({ throws = null, asks = true, driver = {} } = {}) {
  const handlers = {},
    fire = (name, value) => (handlers[name] ?? []).forEach((fn) => fn(value));
  const page = {
    on: (name, fn) => (handlers[name] ??= []).push(fn),
    off: (name, fn) => (handlers[name] = (handlers[name] ?? []).filter((f) => f !== fn)),
    url: () => 'http://127.0.0.1:5193/tools/shot/blank.html',
    async goto(url) {
      fire('requestfinished', { url: () => url });
      fire('requestfinished', { url: () => 'http://127.0.0.1:5193/asset-library/fauld/a%20b.glb' });
      fire('requestfinished', { url: () => 'https://elsewhere.test/x.js' });
      if (throws) fire('pageerror', new Error(throws));
    },
    waitForFunction: () => (asks ? Promise.resolve(true) : new Promise(() => {})),
    async evaluate(fn, arg) {
      if (fn === shotStep) return {};
      if (typeof arg === 'string') return [96, 54];
      globalThis.__margoShot = { get: (name) => name.split('.').reduce((o, k) => o?.[k], driver) };
      try {
        return fn(arg);
      } finally {
        delete globalThis.__margoShot;
      }
    },
    async $() {
      return {};
    },
  };
  return { page, server: { config: { server: { port: 5193 } } }, hardware: { webgpu: { vendor: 'test' } } };
}

// An engine with an empty scene graph: the measure reads it for the scene record (scene-record.mjs).
const emptyScene = () => ({
  meshes: new Map(),
  plugins: new Map(),
  stats: { drawCalls: 0, visible: 0 },
  lighting: {
    direction: new Float32Array([3, 5, 4, 3]),
    radiance: new Float32Array([1, 1, 1, 0.15]),
    ambient: new Float32Array([1, 1, 1]),
  },
});

const within = async (ms, promise) => {
  const started = Date.now();
  await promise;
  // wall-clock: the bound tells a failure at once from the shot's 180 s page timeout.
  assert.ok(Date.now() - started < ms, `took ${Date.now() - started} ms, not under ${ms} ms`);
};

test('a render fails at once with the page error when the page throws and never asks for a frame', {
  timeout: 5000,
}, async () => {
  const browser = standIn({ throws: 'GLTFLoader refused tp_baulk.glb: no POSITION', asks: false });
  await within(
    1000,
    assert.rejects(
      renderOnce(browser, shotFile(), { out: 'unused', label: 'a', write: false }),
      /the page reported an error: GLTFLoader refused tp_baulk\.glb: no POSITION/,
    ),
  );
});

test('a failed physical frame aborts pending PNG work and clears its deadline', async (t) => {
  const browser = standIn();
  browser.frames = frameSink();
  let signal;
  const take = browser.frames.take.bind(browser.frames);
  browser.frames.take = (id, options) => {
    signal = options?.signal;
    return take(id, options);
  };
  const evaluate = browser.page.evaluate;
  browser.page.evaluate = async (fn, args) => {
    if (typeof args === 'string') return [64, 36];
    if (fn !== shotStep) return evaluate(fn, args);
    if (args.warmup) return {};
    if (args.kept > 0) throw Error('Missing swept solver contact');
    return { size: [64, 36], pngSent: args.sendPng, sha256: 'a'.repeat(64), physicalSurfaces: 1, samples: 1 };
  };
  const file = shotFile({ path: 'tools/shot/test/physical-stage.html' }, { supersample: 1 });
  const realTimer = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const deadline = {};
  const set = t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) =>
    ms === PAGE_TIMEOUT_MS ? deadline : realTimer(fn, ms, ...args),
  );
  const clear = t.mock.method(globalThis, 'clearTimeout', (id) => {
    if (id !== deadline) realClear(id);
  });
  const out = mkdtempSync(join(tmpdir(), 'margo-aborted-frame-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  await assert.rejects(renderOnce(browser, file, { out, label: 'a', write: true }), /Missing swept solver contact/);
  assert.ok(set.mock.calls.some((call) => call.result === deadline));
  assert.ok(signal?.aborted);
  assert.ok(clear.mock.calls.some((call) => call.arguments[0] === deadline));
});

test('a measure fails at once with the page error, the same way', { timeout: 5000 }, async () => {
  const browser = standIn({ throws: 'fauld-crater: no DEM', asks: false });
  await within(
    1000,
    assert.rejects(measureOpen(browser, shotFile()), /the page reported an error: fauld-crater: no DEM/),
  );
});

test('a queued stage does not signal readiness for a private picture until its engine is exported', async () => {
  let engine;
  const page = {
    async waitForFunction(ready, enginePath) {
      globalThis.__margoShot = { queued: 1, get: () => engine };
      try {
        assert.equal(ready(enginePath), false, 'the stage requested a frame before its model was ready');
        engine = { camera: {} };
        assert.equal(ready(enginePath), true);
      } finally {
        delete globalThis.__margoShot;
      }
    },
  };
  await untilQueued(page, { failed: new Promise(() => {}) }, 'showcase.engine');
});

test("a measure gives the camera's clip planes and the ground under every kept frame's camera and target", async () => {
  const driver = {
    shotScene: { engine: { camera: { near: 0.5, far: 40000 }, scene: emptyScene() } },
    page: { height: (x, z) => x * 0.5 + z },
  };
  const m = await measureOpen(standIn({ driver }), shotFile({ ground: 'page.height' }));
  assert.equal(m.format, 'margo-shot-measure');
  assert.equal(m.heights, 'ground');
  assert.equal(m.near, 0.5);
  assert.equal(m.far, 40000);
  assert.equal(m.cameras.length, 4);
  assert.deepEqual(m.cameras[0], { frame: 0, ground: [5, 0] }, 'camera at x 10 over ground 5, target at x 0 over 0');
  assert.ok(m.cameras.every((c) => c.ground[0] >= 5 && c.ground[0] <= 10 && c.ground[1] === 0));
  assert.deepEqual(m.errors, []);
  assert.equal(m.subjectGround, null, 'the shot names no subject');
  assert.equal(m.version, 2);
  assert.equal(m.scene.version, 2, 'the measure carries the scene record');
  assert.deepEqual(
    m.loaded,
    ['/asset-library/fauld/a b.glb', '/tools/shot/test/scene.html'],
    'and what the page loaded',
  );
  const s = await measureOpen(
    standIn({ driver }),
    shotFile({ ground: 'page.height' }, { subject: { target: [4, 1, 2], size: 2 } }),
  );
  assert.equal(s.subjectGround, 4, 'the ground under the subject at x 4, z 2');
});

test('a shot without page.ground measures world heights, and a page ground that is not a function fails', async () => {
  const driver = { shotScene: { engine: { camera: { near: 0.1, far: 1000 }, scene: emptyScene() } } };
  const m = await measureOpen(standIn({ driver }), shotFile());
  assert.equal(m.heights, 'world');
  assert.ok(m.cameras.every((c) => c.ground === null));
  await assert.rejects(
    measureOpen(standIn({ driver }), shotFile({ ground: 'page.height' })),
    /page\.height is not a function/,
  );
});

test('a render names every file the page loaded from its own origin, and nothing from elsewhere', async () => {
  const driver = { shotScene: { engine: { camera: {} } } };
  // A render with no frame wanted past the warm-up: `only` names no kept frame, so the loop draws nothing.
  const got = await renderOnce(standIn({ driver }), shotFile(), {
    out: 'unused',
    label: 'a',
    write: false,
    only: new Set([-1]),
  });
  assert.deepEqual(got.loaded, ['/asset-library/fauld/a b.glb', '/tools/shot/test/scene.html']);
});

// KB-SHOT-WARMUPSETUP1: a public page whose setup awaits loads after its stage starts (examples/track-check, 24 library
// sleepers, a soil scan and grass) spent the shot's warm-up frames before its setup ended, and failed as "not ready
// after 8 warm-up frames". The warm-up now starts once the page exports its engine, for every page, not only private ones.
test('the warm-up waits for the page to export its engine on a public page too', async () => {
  const driver = { shotScene: { engine: { camera: {} } } };
  const browser = standIn({ driver });
  const asked = [];
  browser.page.waitForFunction = (_fn, enginePath) => (asked.push(enginePath), Promise.resolve(true));
  const saved = process.env.MARGO_PRODUCTION_ROOT;
  delete process.env.MARGO_PRODUCTION_ROOT;
  try {
    await renderOnce(browser, shotFile(), { out: 'unused', label: 'a', write: false, only: new Set([-1]) });
  } finally {
    if (saved !== undefined) process.env.MARGO_PRODUCTION_ROOT = saved;
  }
  assert.equal(asked[0], 'shotScene.engine', 'the first wait names the engine the page exports at the end of setup');
});

// KB-SHOT-404URL1: a page that did not get a resource it needed failed as "Failed to load resource: the server
// responded with a status of 404 (Not Found)", with no URL; Last Train's draft-02 chapter 4 failed so on 2026-12-02 and
// nothing said which file was missing. The URL Chromium gives with the message now goes into the error.
import { consoleErrorText } from '../tools/shot/render.mjs';

test('a missing resource fails with its URL', () => {
  const message = (text, url) => ({ text: () => text, location: () => ({ url }) });
  assert.equal(
    consoleErrorText(
      message(
        'Failed to load resource: the server responded with a status of 404 (Not Found)',
        'http://127.0.0.1:5173/film-cache/bakes/film/manifest.json',
      ),
    ),
    'Failed to load resource: the server responded with a status of 404 (Not Found): http://127.0.0.1:5173/film-cache/bakes/film/manifest.json',
  );
  assert.equal(
    consoleErrorText(message('TypeError: x is undefined', 'http://127.0.0.1/a.js')),
    'TypeError: x is undefined',
  );
  assert.equal(consoleErrorText({ text: () => 'Failed to load resource' }), 'Failed to load resource');
});

// A page that stalled while loading left only its first line in the job log (2026-12-02): its own progress lines
// reach the log, and its errors still fail the shot.
test("watchPage writes the page's progress lines to the log and still fails on its errors", async () => {
  const on = {},
    page = { on: (e, f) => (on[e] = f), off: () => {}, url: () => 'http://127.0.0.1:1/x.html' },
    lines = [],
    watch = watchPage(page, { log: (line) => lines.push(line) }),
    message = (type, text) => ({ type: () => type, text: () => text, location: () => ({}) });
  on.console(message('info', 'hero trees: 12 near 300 lens positions'));
  on.console(message('warning', 'slow tile'));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /page info: hero trees: 12 near 300 lens positions$/);
  assert.match(lines[1], /page warning: slow tile$/);
  on.console(message('error', 'boom'));
  await assert.rejects(watch.failed, /the page reported an error: boom/);
  watch.stop();
});
