import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const isolation = {
  name: 'granular-mpm-shared-memory',
  config: () => ({
    server: {
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    },
  }),
};
const { page, close, hardware } = await openBrowser({
  startPath: '/packages/physics/tests/granular-mpm-render.html',
  port: 'free',
  plugins: [isolation],
});
const backend = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
const assets = new Set();
const evidence = process.env.MARGO_KEEP_GRANULAR_MPM_FRAMES === '1';
const folder = 'packages/physics/test-results/granular-mpm-film';
page.on('pageerror', (error) => errors.push(error.message));
page.on('response', (response) => {
  const path = new URL(response.url()).pathname;
  if (path.includes('/granular-mpm-kernel') && response.ok()) assets.add(path.split('/').at(-1));
});

function changed(a, b) {
  let count = 0;
  for (let i = 0; i < a.length; i += 4)
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 18) count++;
  return count;
}

try {
  await page.waitForFunction(() => typeof window.runGranularMpm === 'function', null, { timeout: 20_000 });
  assert.equal(assets.size, 0);
  await page.evaluate(async () => {
    window.granularFilm = await window.runGranularMpm();
  });
  assert.deepEqual([...assets].sort(), ['granular-mpm-kernel-shared.wasm', 'granular-mpm-kernel.wasm']);
  if (evidence) await mkdir(folder, { recursive: true });

  async function sample(tick, options = {}, label) {
    const { image, ...state } = await page.evaluate((args) => window.granularFilm.sample(args), {
      tick,
      ...options,
    });
    const png = Buffer.from(image, 'base64');
    const { data } = await decodePNG(png);
    if (evidence && label) {
      await writeFile(`${folder}/${backend}-${label}.png`, png);
      await writeFile(`${folder}/${backend}-${label}.json`, JSON.stringify(state, null, 2));
    }
    assert.equal(state.tick, tick);
    assert.ok(Object.values(state.receipt).every(Number.isFinite), JSON.stringify(state));
    assert.ok(state.receipt.minGap > -0.0375, JSON.stringify(state));
    if (tick > 0) assert.ok(state.nodes > 0 && state.nodes < 27 * state.particles, JSON.stringify(state));
    return { state, data };
  }

  function exact(actual, expected) {
    assert.deepEqual(actual.state, expected.state);
    assert.deepEqual(actual.data, expected.data);
  }

  const release = await sample(0, {}, 'release');
  assert.equal(release.state.receipt.deposited, 0);
  assert.equal(release.state.receipt.compressed, 0);
  exact(await sample(0), release);

  const travelling = await sample(54, { action: 'save' }, 'transport');
  assert.equal(travelling.state.receipt.mass, release.state.receipt.mass);
  assert.ok(travelling.state.receipt.meanX > release.state.receipt.meanX + 0.3, JSON.stringify(travelling.state));
  assert.ok(travelling.state.receipt.meanY < release.state.receipt.meanY - 0.2, JSON.stringify(travelling.state));
  const heldInPlace = await sample(54, { freezeAtRelease: true });
  assert.deepEqual(heldInPlace.state, travelling.state);
  assert.deepEqual(heldInPlace.data, release.data);
  const transportPixels = changed(release.data, travelling.data);
  assert.ok(transportPixels > 1800, String(transportPixels));
  exact(await sample(54), travelling);

  const deposit = await sample(210, {}, 'deposit');
  assert.equal(deposit.state.receipt.mass, release.state.receipt.mass);
  assert.ok(deposit.state.receipt.deposited > 0.6, JSON.stringify(deposit.state));
  // The deposit remains several points thick. Require a stationary interior and a bed-side layer.
  assert.ok(
    deposit.state.receipt.resting > 0.98 && deposit.state.receipt.supported > 0.25,
    JSON.stringify(deposit.state),
  );
  assert.ok(deposit.state.receipt.energy < 0.1 * travelling.state.receipt.energy, JSON.stringify(deposit.state));
  assert.ok(deposit.state.receipt.compressed > 0.05, JSON.stringify(deposit.state));
  const depositPixels = changed(travelling.data, deposit.data);
  assert.ok(depositPixels > 1800, String(depositPixels));
  exact(await sample(210), deposit);
  exact(await sample(54, { action: 'restore' }), travelling);
  exact(await sample(210), deposit);
  exact(await sample(0), release);
  exact(await sample(210), deposit);

  assert.deepEqual(await page.evaluate(() => window.granularFilm.dispose()), { faults: [], validation: null });
  assert.deepEqual(errors, []);
  console.log(
    `${backend} EARTH-01: ${deposit.state.particles} material points, ${deposit.state.nodes} occupied nodes. ` +
      `${(100 * deposit.state.receipt.deposited).toFixed(1)}% of the mass reached the apron. ` +
      `${transportPixels}/${depositPixels} pixels distinguish release, transport, and deposit. ` +
      `Plain/shared bytes and snapshot/pixel replay ${deposit.state.hash}.`,
  );
} finally {
  await close();
}
