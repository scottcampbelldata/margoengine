// KB-WATER-FOAMDISCS1 (the Fitzgerald film, fz008): close to the camera a gale sea's whitecaps drew as flat, hard-edged
// discs. Two causes in Water, each checked here on the real GPU:
// 1. Stacking: where a whitecap lay over the wind's foam streaks, the combined layer took the whitecap's optical depth
//    alone, so the streak under it vanished and the patch drew darker than the streak foam round it. Foam layers stack:
//    with the streaks fixed, adding whitecaps may only add foam, so (top view) hardly a pixel may grow darker.
// 2. Edges: the breaking test is a smooth contour of the summed slope, so a saturated patch's rim was that contour, a
//    smooth oval near the camera. The test is now read at a point displaced by a fractional Brownian field (foamWarp),
//    so near patches fray at every scale: in a close view the whitened pixels on a patch's edge must be a larger share.
// Run from the repository root after building core and water:
//   node scripts/run-with-timeout.mjs --max=5 -- node packages/water/test/sea-foam-discs.browser.mjs
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { closeAll } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
await mkdir('test-results', { recursive: true });
const WIDTH = 640,
  HEIGHT = 360;
const browser = await openBrowser({ startPath: '/tests/modern-game.html', port: 'free' }),
  { page, hardware } = browser,
  errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
// The steep short-crested wind sea of sea-whitewater.browser.mjs, with a gale's short waves (1.5 to 9 m) on it, whose
// slopes make the small breaking patches near the camera.
const SEA = [];
for (let i = 0; i < 32; i++) {
  const length = 20 + (i % 8) * 10,
    k = (2 * Math.PI) / length,
    angle = Math.PI + ((Math.floor(i / 8) - 1.5) / 1.5) * (Math.PI / 6);
  SEA.push([k * Math.cos(angle), k * Math.sin(angle), (0.1 - 0.008 * (i % 8)) / k, (i * 2.399) % (2 * Math.PI)]);
}
for (let i = 0; i < 16; i++) {
  const length = 1.5 + (i % 8) * 1.1,
    k = (2 * Math.PI) / length,
    angle = Math.PI + ((Math.floor(i / 8) - 0.5) / 0.5) * (Math.PI / 5);
  SEA.push([k * Math.cos(angle), k * Math.sin(angle), 0.06 / k, (i * 1.731 + 0.4) % (2 * Math.PI)]);
}
const draw = async (name, { whitecaps, streaks, view, time }) => {
  await page.evaluate(
    async ({ rows, whitecaps, streaks, view, time }) => {
      const s = window.seaFd;
      s.engine.camera.position = view.position;
      s.engine.camera.target = view.target;
      if (s.streaks !== streaks) {
        s.water?.dispose();
        const { Water } = await import('/packages/water/dist/index.js');
        const sea = {
          waveComponents(t, out) {
            rows.forEach(([kx, kz, a, phase], n) =>
              out.set([kx, kz, a, phase - Math.sqrt(9.81 * Math.hypot(kx, kz)) * t], n * 4),
            );
            return rows.length;
          },
        };
        s.water = Water.attach(s.engine, {
          size: [400, 400],
          segments: 256,
          color: [0.004, 0.012, 0.016],
          lights: [{ direction: [0.1, 0.3, -1, 1], radiance: [0.6, 0.7, 0.9] }],
          waves: [{ direction: [-1, 0], amplitude: 0.01, wavelength: 60, steepness: 0.1 }],
          sea,
          whitecaps,
          streaks,
        });
        s.streaks = streaks;
      }
      s.water.setWhitecaps(whitecaps);
      s.water.setTime(time);
      const { waitForPipelines } = await import('/scripts/support/gpu-ready.js');
      await waitForPipelines(async () => {
        s.engine.render({ delta: 0 });
        await s.engine.gpu.queue.onSubmittedWorkDone();
      });
    },
    { rows: SEA, whitecaps, streaks, view, time },
  );
  const png = await decodePNG(
    await page
      .locator('canvas')
      .screenshot(name ? { path: `test-results/water-sea-foam-discs-${hardware.webgpu.vendor}-${name}.png` } : {}),
  );
  const luma = new Float64Array(WIDTH * HEIGHT);
  for (let i = 0; i < luma.length; i++)
    luma[i] = 0.2126 * png.data[i * 4] + 0.7152 * png.data[i * 4 + 1] + 0.0722 * png.data[i * 4 + 2];
  return luma;
};
// Whitened (half-foam) pixels with an unwhitened 4-neighbour, over all whitened pixels, as sea-whitewater's ragged().
const ragged = (clear, foam) => {
  const lifts = foam.map((v, i) => v - clear[i]);
  const full = [...lifts].sort((p, q) => p - q)[Math.floor(lifts.length * 0.99)];
  const on = lifts.map((l) => l >= 0.5 * full);
  let white = 0,
    edge = 0;
  for (let y = 1; y < HEIGHT - 1; y++)
    for (let x = 1; x < WIDTH - 1; x++) {
      const i = y * WIDTH + x;
      if (!on[i]) continue;
      white++;
      if (!on[i - 1] || !on[i + 1] || !on[i - WIDTH] || !on[i + WIDTH]) edge++;
    }
  return { cover: white / ((WIDTH - 2) * (HEIGHT - 2)), edge: edge / Math.max(1, white) };
};
const TOP = { position: [0, 60, 0.001], target: [0, 0, 0] },
  CLOSE = { position: [0, 4, 12], target: [0, 0, -8] };
// Measured on an RTX A6000, 2026-11-30 (KB-WATER-FOAMDISCS1): before the fix 19.08% of the changed pixels grew darker
// (0.00% after); the close view's edge share was 0.294 without foamWarp and 0.372 with it, at 9.31% and 9.50% foam
// (the warp leaves the cover as it was within 2%).
const STACK_DARKER = 0.01,
  EDGE_CLOSE = 0.33;
try {
  await page.evaluate(
    async ({ WIDTH, HEIGHT }) => {
      const { EngineKernel } = await import('/packages/core/dist/index.js');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`;
      document.body.append(canvas);
      const engine = await EngineKernel.create(canvas, {
        backend: 'webgpu',
        capacity: 16,
        camera: { position: [0, 60, 0.001], target: [0, 0, 0], near: 0.3, far: 2000 },
      });
      engine.gpu.pushErrorScope('validation');
      window.seaFd = { engine };
    },
    { WIDTH, HEIGHT },
  );
  // 1. Stacking: streaks alone, then whitecaps over them. Pixels the whitecaps change, and of those the share that grew darker.
  let darker = 0,
    changed = 0;
  for (const time of [12.5, 17.25, 23]) {
    const streak = await draw(null, { whitecaps: 0, streaks: 0.3, view: TOP, time }),
      both = await draw(time === 12.5 ? 'stack' : null, { whitecaps: 1, streaks: 0.3, view: TOP, time });
    for (let i = 0; i < streak.length; i++) {
      if (Math.abs(both[i] - streak[i]) < 3) continue;
      changed++;
      if (both[i] < streak[i] - 3) darker++;
    }
  }
  const darkShare = darker / Math.max(1, changed);
  console.log(`stacking: ${changed} pixels changed by the whitecaps, ${(darkShare * 100).toFixed(2)}% of them darker`);
  assert.ok(changed > 2000, `the whitecaps changed only ${changed} pixels`);
  assert.ok(
    darkShare < STACK_DARKER,
    `whitecaps over streaks darken ${(darkShare * 100).toFixed(2)}% of the pixels they change`,
  );
  // 2. Edges near the camera: whitecaps alone, against the clear sea.
  let edge = 0,
    cover = 0;
  for (const time of [12.5, 17.25, 23]) {
    const clear = await draw(null, { whitecaps: 0, streaks: 0, view: CLOSE, time }),
      foam = await draw(time === 12.5 ? 'close' : null, { whitecaps: 1, streaks: 0, view: CLOSE, time });
    const r = ragged(clear, foam);
    edge += r.edge / 3;
    cover += r.cover / 3;
  }
  console.log(`close view: ${(cover * 100).toFixed(2)}% half foam, edge share ${edge.toFixed(3)}`);
  assert.ok(cover > 0.005, `the close view holds only ${(cover * 100).toFixed(2)}% foam`);
  assert.ok(edge > EDGE_CLOSE, `near whitecaps are smooth discs: edge share ${edge.toFixed(3)}`);
  const error = await page.evaluate(async () => (await window.seaFd.engine.gpu.popErrorScope())?.message ?? null);
  assert.equal(error, null);
  assert.deepEqual(errors, []);
  console.log(`water sea foam discs browser check passed (${hardware.webgpu.vendor})`);
} finally {
  await page.evaluate(() => window.seaFd?.engine.dispose());
  await closeAll({ browser });
}
