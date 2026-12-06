import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainStream } from '../dist/stream.js';
import { terrainFar } from '../dist/far.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';

// A tile whose load fails once and is retried: an offline frame's settle() waited for "the next load to finish (or a
// retry to come due)", but a retry coming due woke nothing, so with no other load in flight settle() never returned and
// the film page stalled before its first frame with nothing logged (Last Train draft 02, 2026-12-02).
function rig(load, options = {}) {
  const gpu = mockGPU(),
    engine = { camera: { position: [0, 0, 0] }, gpu: gpu.device, sceneOf: () => null },
    layers = Array.from({ length: 4 }, () => ({ height: [-1, 1], slope: [0, 1], scale: 1 })),
    stream = new TerrainStream(engine, {
      layers,
      tileSize: 64,
      tileTexels: 16,
      window: 2,
      retryDelay: 5,
      load,
      colors: (device) => device.createTexture({ size: [4, 4, 4], format: 'rgba8unorm', usage: 6 }),
      ...options,
    });
  stream.setup(engine);
  stream.terrain.options.textures(gpu.device);
  return stream;
}
const within = (promise, ms) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))),
  ]).finally(() => clearTimeout(timer));
};

test('settle returns once a tile that failed once loads on its retry', async () => {
  let failures = 0;
  const stream = rig(async (x, z) => {
    if (x === 0 && z === 0 && failures++ === 0) throw new Error('transient');
    return { heights: new Float32Array(256).fill(1) };
  });
  await within(stream.settle(), 2000);
  assert.equal(failures, 2);
  stream.dispose();
});

test('settle fails closed after its time limit, naming the tiles it still waits on', async () => {
  let never;
  const stream = rig(
    async (x, z) =>
      x === never[0] && z === never[1] ? new Promise(() => {}) : { heights: new Float32Array(256).fill(1) },
    { settleTimeout: 200 },
  );
  never = [...stream.tile];
  await assert.rejects(within(stream.settle(), 2000), (error) => {
    assert.equal(error.code, 'timeout');
    assert.match(error.message, new RegExp(`still waiting on near tile ${never[0]},${never[1]} loading$`));
    return true;
  });
  assert.throws(() => rig(async () => null, { settleTimeout: 0 }), /settleTimeout above 0 ms/);
  stream.dispose();
});

// The shot tool stands the page's clock still (performance.now and Date stay put between frames): settle's time limit
// and its re-checks run on real timers, so they still fire.
test('the time limit fires while the page clock stands still', async () => {
  const now = performance.now,
    date = Date.now;
  performance.now = () => 1000;
  Date.now = () => 1_000_000;
  try {
    let never;
    const stream = rig(
      async (x, z) =>
        x === never[0] && z === never[1] ? new Promise(() => {}) : { heights: new Float32Array(256).fill(1) },
      { settleTimeout: 150 },
    );
    never = [...stream.tile];
    await assert.rejects(within(stream.settle(), 2000), (error) => error.code === 'timeout');
    stream.dispose();
  } finally {
    performance.now = now;
    Date.now = date;
  }
});

// A stream with a far ring: settle uploads with an unlimited budget, and the far ring's upload returned that budget less
// what was left, Infinity - Infinity, NaN, so the near window got a NaN budget and uploaded nothing. Every near tile stayed
// loaded and queued, and Last Train's chapter pages waited before their first frame (draft 02, 2026-12-02: "near tile
// 1,3 queued; ... 4,6 queued" once settle failed closed).
test('settle uploads the near window of a stream with a far ring', async () => {
  const heights = (n) => ({ heights: new Float32Array(n).fill(1) }),
    stream = rig(async () => heights(256), {
      far: terrainFar({ load: async () => heights(256), scale: 4, tileTexels: 16, window: 4 }),
      settleTimeout: 1000,
    });
  await within(stream.settle(), 2000);
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) assert.ok(stream.resident(stream.tile[0] + i, stream.tile[1] + j));
  stream.dispose();
});
