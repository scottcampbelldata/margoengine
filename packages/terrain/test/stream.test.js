import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainStream } from '../dist/stream.js';

// An engine stand-in: the options are checked before the stream touches anything but the camera.
const engine = { camera: { position: [0, 0, 0] } },
  layers = Array.from({ length: 4 }, () => ({ height: [-1, 1], slope: [0, 1], scale: 1 })),
  base = { layers, tileSize: 64, tileTexels: 64, load: async () => null, colors: () => ({}) };

test('terrain streams check their options before attaching', () => {
  for (const options of [
    { tileSize: 0 },
    { tileSize: Infinity },
    { tileTexels: 1 },
    { tileTexels: 1025 },
    { tileTexels: 64.5 },
    { window: 3 },
    { window: 18 },
    { window: 0 },
    { weights: 5 },
    { weights: 1, layers: [...layers, layers[0]] },
    { budget: 0 },
    { concurrency: 65 },
    { fill: NaN },
    { origin: [0, Infinity] },
    { retries: -1 },
    { retries: 17 },
    { retries: 1.5 },
    { retryDelay: -1 },
    { retryDelay: NaN },
  ])
    assert.throws(() => TerrainStream.attach(engine, { ...base, ...options }), RangeError, JSON.stringify(options));
  assert.throws(() => TerrainStream.attach(engine, { ...base, load: undefined }), TypeError);
  assert.throws(() => TerrainStream.attach(engine, { ...base, colors: 1 }), TypeError);
  // The terrain's own options are checked by the terrain it makes.
  assert.throws(() => TerrainStream.attach(engine, { ...base, layers: layers.slice(0, 3) }), RangeError);
});

test('a stream answers the height it draws, bilinear between texels, and its holes', () => {
  // Built without attaching: the constructor makes the window's CPU copies, which the contact check reads.
  const stream = new TerrainStream(engine, { ...base, tileSize: 8, tileTexels: 8, window: 2, holes: true, heightScale: 2, heightOffset: 1 });
  try {
    const n = stream.columns, [ox, oz] = stream.origin;
    stream.heights[n + 1] = 1; // texel (1, 1), at origin + 1 m each way
    assert.equal(stream.heightAt(ox + 1, oz + 1), 3);
    assert.equal(stream.heightAt(ox + 1.5, oz + 1), 2);
    assert.equal(stream.heightAt(ox + 1.5, oz + 1.5), 1.5);
    assert.equal(stream.heightAt(ox - 0.1, oz), undefined, 'nothing is drawn outside the window');
    assert.equal(stream.holeAt(ox + 1, oz + 1), false);
    stream.holes[(n + 1) * 4] = 0;
    assert.equal(stream.holeAt(ox + 1.2, oz + 0.9), true);
  } finally {
    stream.dispose();
  }
});
