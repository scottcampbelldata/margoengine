import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainStream } from '../dist/stream.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';

// A stream on a mock device whose tiles take a few milliseconds to load, as a film's tiles (built on the CPU) do.
function rig() {
  const gpu = mockGPU(),
    engine = { camera: { position: [0, 0, 0] }, gpu: gpu.device },
    layers = Array.from({ length: 4 }, () => ({ height: [-1, 1], slope: [0, 1], scale: 1 })),
    stream = new TerrainStream(engine, {
      layers,
      tileSize: 64,
      tileTexels: 16,
      window: 4,
      load: async (x, z) => {
        await new Promise((resolve) => setTimeout(resolve, 3));
        return { heights: new Float32Array(256).fill(100 + x + z) };
      },
      colors: (device) => device.createTexture({ size: [4, 4, 4], format: 'rgba8unorm', usage: 6 }),
    });
  stream.setup(engine);
  stream.terrain.options.textures(gpu.device);
  return { engine, stream };
}
/** The share of the window's tiles drawn from loaded data this frame. */
const coverage = (stream) => {
  let held = 0;
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) held += +stream.resident(stream.tile[0] + i, stream.tile[1] + j);
  return held / 16;
};

// A camera running side-on along a slope, 40 m a frame (a train shot at a long lens): each frame places the camera,
// then draws. Every frame must show the whole window loaded, so no ground appears between neighbouring frames.
test('an offline frame after settle shows every tile around its camera (KB-TERRAIN-STREAMPOP1)', async () => {
  const { engine, stream } = rig(),
    shown = [];
  for (let frame = 0; frame < 12; frame++) {
    engine.camera.position = [frame * 40, 0, 0];
    await stream.settle();
    stream.onPreUpdate(1 / 24); // the frame itself
    shown.push(coverage(stream));
  }
  assert.deepEqual(shown, Array(12).fill(1));
});

test('without settle the same run draws frames with ground missing (what draft 01 rendered)', async () => {
  const { engine, stream } = rig(),
    shown = [];
  for (let frame = 0; frame < 12; frame++) {
    engine.camera.position = [frame * 40, 0, 0];
    stream.onPreUpdate(1 / 24);
    shown.push(coverage(stream));
    await new Promise((resolve) => setTimeout(resolve, 1)); // a frame's time, shorter than a load
  }
  assert.ok(Math.min(...shown) < 1, `coverage ${shown}`);
});

test('settle rejects on an aborted signal', async () => {
  const { stream } = rig();
  await assert.rejects(stream.settle(AbortSignal.abort(new Error('stop'))), /stop/);
});
