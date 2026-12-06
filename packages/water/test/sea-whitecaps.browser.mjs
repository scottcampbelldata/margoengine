// Whitecaps on a physics sea (KB-WATER-SEACAPS1): a Water given `sea` (the SpectralSea's waveComponents) draws its
// surface from the sea's rows and has no swell trains, and whitecap() once looped only over the trains, so a gale sea
// drew no foam at any `whitecaps`. A steep wind sea from `sea` must whiten a share of the frame that grows with the
// amount, and stay unchanged at 0. Without the fix the frames at 0 and 1 are identical and this fails.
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
const shoot = async (name, whitecaps, view = null) => {
  await page.evaluate(
    async ({ whitecaps, view }) => {
      const { engine } = window.seaCaps;
      engine.camera.position = view ? view.position : [0, 14, 40];
      engine.camera.target = view ? view.target : [0, 0, -10];
      window.seaCaps.water?.dispose();
      const { Water } = await import('/packages/water/dist/index.js');
      // A steep short-crested wind sea: 32 components spread 60 degrees about -X, 20 to 90 m long, each a k up to 0.1
      // (a gale's significant steepness), phases fixed by the index so every frame is the same sea.
      const rows = [];
      for (let i = 0; i < 32; i++) {
        const length = 20 + (i % 8) * 10,
          k = (2 * Math.PI) / length,
          angle = Math.PI + ((Math.floor(i / 8) - 1.5) / 1.5) * (Math.PI / 6);
        rows.push([k * Math.cos(angle), k * Math.sin(angle), (0.1 - 0.008 * (i % 8)) / k, (i * 2.399) % (2 * Math.PI)]);
      }
      const sea = {
        waveComponents(t, out) {
          rows.forEach(([kx, kz, a, phase], n) => {
            out.set([kx, kz, a, phase - Math.sqrt(9.81 * Math.hypot(kx, kz)) * t], n * 4);
          });
          return rows.length;
        },
      };
      window.seaCaps.water = Water.attach(engine, {
        size: [400, 400],
        segments: 256,
        color: [0.004, 0.012, 0.016],
        lights: [{ direction: [0.1, 0.3, -1, 1], radiance: [0.6, 0.7, 0.9] }],
        waves: [{ direction: [-1, 0], amplitude: 0.01, wavelength: 60, steepness: 0.1 }],
        sea,
        whitecaps,
      });
      window.seaCaps.water.setTime(12.5);
      const { waitForPipelines } = await import('/scripts/support/gpu-ready.js');
      await waitForPipelines(async () => {
        engine.render({ delta: 0 });
        await engine.gpu.queue.onSubmittedWorkDone();
      });
    },
    { whitecaps, view },
  );
  const png = await decodePNG(
    await page
      .locator('canvas')
      .screenshot({ path: `test-results/water-sea-whitecaps-${hardware.webgpu.vendor}-${name}.png` }),
  );
  const luma = new Float64Array(WIDTH * HEIGHT);
  for (let i = 0; i < luma.length; i++)
    luma[i] = 0.2126 * png.data[i * 4] + 0.7152 * png.data[i * 4 + 1] + 0.0722 * png.data[i * 4 + 2];
  return luma;
};
const SEA = Math.round(HEIGHT / 3);
// Measured 2026-11-30 (RTX A6000): before the fix 11.4% fading and alignment 1.24; after it 18.6% and 2.26.
const FADE_MIN = 0.16,
  ALIGN_MIN = 1.8;
// Straight down from 90 m, so a metre is the same number of pixels both ways and the wind (-X) runs along the rows.
const TOP = { position: [0, 90, 0.001], target: [0, 0, 0] };
// The whitened pixels of a top-down pair: their lifts (foam over the clear sea) and the 95th percentile of those lifts.
const lifted = (a, b) => {
  const lift = new Float64Array(WIDTH * HEIGHT);
  const all = [];
  for (let i = 0; i < lift.length; i++) {
    lift[i] = Math.max(0, b[i] - a[i]);
    if (lift[i] > 25) all.push(lift[i]);
  }
  all.sort((p, q) => p - q);
  return { lift, all, top: all[Math.floor(all.length * 0.95)] ?? 1 };
};
// Ice floes jump from water to white: few whitened pixels sit between a fifth and three fifths of the brightest foam.
// Real whitecaps fade into the sea through thinning bubbles and streaks (Monahan's stage B foam).
const fading = ({ all, top }) => all.filter((l) => l >= top * 0.2 && l < top * 0.6).length / Math.max(1, all.length);
// Foam that follows the wind is long down-wind and thin across it: the mean absolute change of the lift from one pixel
// to the next across the wind (between rows) over the same down the wind (between columns). Round patches score 1.
const alignment = ({ lift }) => {
  let along = 0,
    across = 0;
  for (let y = 1; y < HEIGHT; y++)
    for (let x = 1; x < WIDTH; x++) {
      const i = y * WIDTH + x;
      along += Math.abs(lift[i] - lift[i - 1]);
      across += Math.abs(lift[i] - lift[i - WIDTH]);
    }
  return across / Math.max(1e-9, along);
};
const whiter = (a, b) => {
  let n = 0,
    total = 0;
  for (let y = SEA; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++, total++) if (b[y * WIDTH + x] - a[y * WIDTH + x] > 25) n++;
  return n / total;
};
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
        camera: { position: [0, 14, 40], target: [0, 0, -10], near: 0.3, far: 2000 },
      });
      engine.gpu.pushErrorScope('validation');
      window.seaCaps = { engine };
    },
    { WIDTH, HEIGHT },
  );
  const clear = await shoot('zero', 0),
    half = await shoot('half', 0.5),
    full = await shoot('full', 1);
  const h = whiter(clear, half),
    f = whiter(clear, full);
  console.log(`sea whitecaps: ${(h * 100).toFixed(1)}% of the sea whiter at 0.5, ${(f * 100).toFixed(1)}% at 1`);
  // The look (KB-WATER-FLOECAPS1): seen from above, a gale's whitecaps fade into the sea and streak down the wind.
  // Before the fix they were flat white patches with hard edges, round as ice floes.
  const top = lifted(await shoot('top-zero', 0, TOP), await shoot('top-full', 1, TOP));
  const fade = fading(top),
    align = alignment(top);
  console.log(
    `sea whitecaps from above: ${(fade * 100).toFixed(1)}% of the foam fading, alignment ${align.toFixed(2)}`,
  );
  assert.ok(top.all.length > WIDTH * HEIGHT * 0.02, `from above only ${top.all.length} pixels whiten`);
  assert.ok(
    fade > FADE_MIN,
    `whitecaps have hard edges: only ${(fade * 100).toFixed(1)}% of the foam fades into the sea`,
  );
  assert.ok(align > ALIGN_MIN, `whitecaps do not follow the wind: alignment ${align.toFixed(2)}`);
  assert.ok(f > 0.03, `whitecaps 1 on a sea whitens only ${(f * 100).toFixed(2)}% of it`);
  assert.ok(h > 0.002 && h < f, `sea whitecaps do not grow with the amount: ${h} at 0.5, ${f} at 1`);
  const error = await page.evaluate(async () => (await window.seaCaps.engine.gpu.popErrorScope())?.message ?? null);
  assert.equal(error, null);
  assert.deepEqual(errors, []);
  console.log(`water sea whitecaps browser check passed (${hardware.webgpu.vendor})`);
} finally {
  await page.evaluate(() => window.seaCaps?.engine.dispose());
  await closeAll({ browser });
}
