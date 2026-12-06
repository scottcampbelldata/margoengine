// A jittered shot (shot.jitter, docs/shots.md "Jittered sub-frames"): the header field, the sub-pixel offsets each
// sub-frame draws at (@margoengine/headless/accumulate subFrames), and the frame step that shifts the camera before each
// sub-frame, sums it on the GPU and records the probe's camera without the shift. The GPU side (the GPU sum against the
// CPU maths, jittered renders identical twice) is tools/shot/test/jitter-check.mjs (npm run test:shot).
import test from 'node:test';
import assert from 'node:assert/strict';
import { subFrames } from '@margoengine/headless/accumulate';
import { validateShot, parseShot } from '../tools/shot/shot-file.mjs';
import { frameSink, jitterOffsets, shotStep } from '../tools/shot/render.mjs';
import { pngBytes } from '../tools/shot/png-bytes.mjs';

const shot = (header = {}) => ({
  format: 'margo-cutscene',
  version: 1,
  duration: 4,
  tracks: [],
  shot: {
    format: 'margo-shot',
    version: 1,
    id: 'jitter',
    seconds: 2,
    page: { path: 'examples/orrery/index.html', engine: 'orrery.engine' },
    ...header,
  },
});
const paths = (input) => validateShot(input).map((issue) => issue.path);

test('shot.jitter is null or a filter and a width in canvas pixels, and stays out of a shot that leaves it out', () => {
  assert.deepEqual(paths(shot({ jitter: null })), []);
  assert.deepEqual(paths(shot({ jitter: { filter: 'blackman-harris', width: 2 } })), []);
  assert.deepEqual(paths(shot({ jitter: { filter: 'box', width: 0 } })), []);
  for (const jitter of [
    { filter: 'tent', width: 1 },
    { filter: 'box', width: -1 },
    { filter: 'box', width: 5 },
    { filter: 'box' },
    'box',
    [1, 2],
  ])
    assert.deepEqual(paths(shot({ jitter })), ['shot.jitter'], JSON.stringify(jitter));
  // Its look checks read one unjittered sub-frame's velocity and depth.
  assert.deepEqual(
    paths(shot({ jitter: { filter: 'box', width: 1 }, moving: { depthScale: 40 } })).includes('shot.jitter'),
    true,
  );
  // A shot without the field parses as before, so its hash (resume files, caches) does not change.
  assert.equal('jitter' in parseShot(shot()).shot, false);
});

test("jitterOffsets: the subFrames pattern of the shot's filter, seed and sub-frames, the same every call; width 0 none", async () => {
  const header = parseShot(
    shot({ subframes: 8, seed: 71180, fps: 24, jitter: { filter: 'blackman-harris', width: 2 } }),
  ).shot;
  const offsets = await jitterOffsets(header);
  assert.equal(offsets.length, 8);
  const expected = [
    ...subFrames({
      frames: 1,
      fps: 24,
      samples: 8,
      shutter: 0,
      filter: 'blackman-harris',
      filterWidth: 2,
      seed: 71180,
    }),
  ].map((sub) => [...sub.offset]);
  assert.deepEqual(offsets, expected);
  assert.deepEqual(await jitterOffsets(header), offsets);
  assert.equal(new Set(offsets.map(String)).size, 8, 'every sub-frame has its own offset');
  for (const [x, y] of offsets) assert.ok(Math.abs(x) < 1 && Math.abs(y) < 1, `${x}, ${y} inside the filter's width`);
  const none = await jitterOffsets({ ...header, jitter: { filter: 'box', width: 0 } });
  assert.deepEqual(
    none,
    Array.from({ length: 8 }, () => [0, 0]),
  );
});

test("shotStep jitters each sub-frame before it is drawn, sums it on the GPU and records the probe's camera unshifted", async () => {
  const calls = [];
  const page = { engine: { camera: { matrix: new Float32Array(16).fill(1), position: [0, 1, 2] } } };
  globalThis.__margoCheckPhysicalFrame = (engine, canvas) => {
    assert.equal(engine, page.engine);
    assert.equal(canvas, 'canvas');
    calls.push(['contacts']);
    return 2;
  };
  globalThis.__margoShot = {
    queued: 1,
    samples: 4,
    get: (name) =>
      name
        .split('.')
        .slice(1)
        .reduce((o, k) => o?.[k], page),
    jitter: (engine, offset) => calls.push(['jitter', engine, offset]),
    unjittered: () => Array.from({ length: 16 }, (_, i) => i),
    frame: () => (calls.push(['frame']), true),
    capture: async (canvas, options) => {
      calls.push(['capture', options]);
      return { size: [4, 4], via: 'gpu', render: [4, 4], done: options.sub === options.subs - 1 };
    },
    hash: async () => 'hash',
    precise: () => 'floats',
    settle: async () => {},
  };
  try {
    const subs = [
      { time: { ms: 10, seconds: 0 }, camera: null, state: null, jitter: [0.25, -0.5] },
      { time: { ms: 20, seconds: 0.01 }, camera: null, state: null, jitter: [-0.125, 0.375] },
    ];
    const result = await shotStep({
      subs,
      kept: 3,
      engine: 'page.engine',
      canvas: 'canvas',
      gpu: true,
      precise: true,
      viewProjection: true,
    });
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['jitter', 'frame', 'contacts', 'capture', 'jitter', 'frame', 'contacts', 'capture'],
    );
    assert.deepEqual(calls[0][2], [0.25, -0.5]);
    assert.deepEqual(calls[4][2], [-0.125, 0.375]);
    assert.deepEqual(calls[3][1], { sub: 0, subs: 2, overlay: undefined, gpu: true, precise: true });
    assert.equal(result.physicalSurfaces, 2);
    assert.equal(result.precise, 'floats');
    assert.deepEqual(
      result.viewProjection,
      Array.from({ length: 16 }, (_, i) => i),
      'the unjittered matrix',
    );
  } finally {
    delete globalThis.__margoShot;
    delete globalThis.__margoCheckPhysicalFrame;
  }
});

test('frameSink: a frame the page posts reaches take(id), before or after it is asked for; pngBytes takes bytes too', async () => {
  const sink = frameSink();
  let middleware;
  sink.plugin.configureServer({ middlewares: { use: (fn) => (middleware = fn) } });
  const post = (id, bytes) => {
    const handlers = {},
      response = { end: () => {} };
    middleware(
      { method: 'POST', url: `/__margo-shot/frame/${encodeURIComponent(id)}`, on: (name, fn) => (handlers[name] = fn) },
      response,
      () => assert.fail('a frame post went on to the next middleware'),
    );
    handlers.data(Buffer.from(bytes.slice(0, 2)));
    handlers.data(Buffer.from(bytes.slice(2)));
    handlers.end();
    return response;
  };
  const early = sink.take('a-1');
  assert.equal(post('a-1', [1, 2, 3]).statusCode, 204);
  assert.deepEqual([...(await early)], [1, 2, 3]);
  post('a-2', [4, 5, 6]);
  assert.deepEqual([...(await sink.take('a-2'))], [4, 5, 6]);
  let passed = false;
  middleware({ method: 'GET', url: '/x' }, {}, () => (passed = true));
  assert.ok(passed, 'other requests go on');
  assert.deepEqual([...pngBytes(Buffer.from([7, 8]))], [7, 8]);
});
