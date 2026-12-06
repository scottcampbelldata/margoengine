import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const isolated = {
  name: 'dfsph-isolation',
  config: () => ({
    server: {
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    },
  }),
};
const { page, hardware, close } = await openBrowser({
  startPath: '/packages/physics/tests/dfsph.html',
  port: 'free',
  plugins: [isolated],
});
const errors = [];
const fetched = new Set();
page.on('pageerror', (error) => errors.push(error.message));
page.on('response', (response) => {
  const { pathname } = new URL(response.url());
  if (pathname.includes('/dfsph-kernel') && response.ok()) fetched.add(pathname.split('/').at(-1));
});

function changedPixels(a, b) {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (delta > 25) changed++;
  }
  return changed;
}

try {
  await page.waitForFunction(() => typeof window.dfsphFrame === 'function', null, { timeout: 20000 });
  const releaseFrame = 12;
  const sample = async (frame, options = {}) => {
    const { image: png, ...state } = await page.evaluate((take) => window.dfsphFrame(take), {
      frame,
      releaseFrame,
      ...options,
    });
    const image = Buffer.from(png, 'base64');
    const pixels = await decodePNG(image);
    assert.deepEqual([pixels.width, pixels.height], [720, 405]);
    assert.deepEqual(state.gatePosition, state.drawnGate);
    assert.deepEqual(state.cell, [-8, 2, 5]);
    assert.deepEqual(state.errors, []);
    return { state, image, pixels: pixels.data };
  };
  const first = await sample(1, { save: 'first' });
  const checkpoint = await sample(releaseFrame, { save: 'cue' });
  const originalWindow = await sample(32);
  const released = await sample(44, { save: 'released' });
  const held = await sample(44, { compare: 'released' });
  assert.deepEqual(held.pixels, released.pixels);
  const restored = await sample(releaseFrame, { restore: 'cue', compare: 'cue' });
  assert.deepEqual(restored.pixels, checkpoint.pixels);
  const replayed = await sample(44, { compare: 'released' });
  assert.deepEqual(replayed.pixels, released.pixels);
  const rewound = await sample(1, { restore: 'initial', compare: 'first' });
  assert.deepEqual(rewound.pixels, first.pixels);
  const closed = await sample(44, { restore: 'cue', releaseFrame: 45 });

  assert.deepEqual([...fetched], ['dfsph-kernel-shared.wasm']);
  for (const take of [first, checkpoint, originalWindow, released, held, restored, replayed, rewound, closed]) {
    assert.ok(take.state.shared);
    assert.equal(take.state.points, 1800);
    assert.equal(take.state.stats.particles, take.state.points);
    assert.equal(take.state.mass, first.state.mass);
  }
  const expectedMass = 1800 * 1000 * 0.035 ** 3;
  assert.ok(Math.abs(released.state.mass - expectedMass) <= 2 * Number.EPSILON * expectedMass);
  assert.ok(
    originalWindow.state.front - first.state.front > 0.32,
    'Expected more than one column width of travel at frame 32.',
  );
  assert.ok(checkpoint.state.front <= checkpoint.state.gateUpstreamFace, 'The water stays upstream before the cue.');
  assert.ok(closed.state.front <= closed.state.gateUpstreamFace, 'The same tank stays closed in the control.');
  assert.equal(closed.state.beyondGauge, 0);
  assert.ok(released.state.beyondGauge > 0, 'The released water must cross the downstream gauge at x = 0.8 m.');
  assert.deepEqual(closed.state.gatePosition, checkpoint.state.gatePosition);
  assert.ok(released.state.gatePosition[1] > closed.state.gatePosition[1] + 0.84);
  const changed = changedPixels(first.pixels, originalWindow.pixels);
  assert.ok(changed > 750, 'The original frame 1 to frame 32 bound still requires changing water pixels.');
  const controlDifference = changedPixels(released.pixels, closed.pixels);
  assert.ok(controlDifference > 750, 'The release must change the fixed-camera take.');

  const backend = hardware?.compat ? 'webgl2' : 'webgpu';
  const out = 'test-results/fluid01-browser';
  await mkdir(out, { recursive: true });
  await Promise.all([
    writeFile(out + '/' + backend + '.png', released.image),
    writeFile(out + '/' + backend + '-closed.png', closed.image),
  ]);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      backend,
      changed,
      controlDifference,
      releaseFrame,
      front32: originalWindow.state.front,
      front44: released.state.front,
      closedFront: closed.state.front,
      beyondGauge: released.state.beyondGauge,
      closedBeyondGauge: closed.state.beyondGauge,
      mass: released.state.mass,
      snapshot: released.state.snapshot,
      snapshotBytes: released.state.snapshotBytes,
    }),
  );
  await page.evaluate(() => window.closeDfsph());
} finally {
  await close();
}
