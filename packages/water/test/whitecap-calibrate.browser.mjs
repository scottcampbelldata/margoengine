// Measures the FOAM_Y / FOAM_Z pairs of src/index.ts on the real GPU: for each wind U, the threshold score z (frame.foam.x)
// whose drawn foam, active rollers and residual foam together, covers Callaghan et al. 2008's whitecap fraction W(U) in
// the top-down 200 m view of whitecap-coverage.browser.mjs (foam counted where a pixel is at least half foam), found by
// bisection; y is the standard score of W(U). Rerun whenever whitecap() changes what it draws, and paste the printed
// tables into src/index.ts. Run from the repository root after building core and water:
//   node scripts/run-with-timeout.mjs --max=30 -- node packages/water/test/whitecap-calibrate.browser.mjs
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { closeAll } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const SIZE = 640,
  FOV = 60,
  VIEW = 200,
  HEIGHT = VIEW / (2 * Math.tan((FOV * Math.PI) / 360)),
  FRAMES = Number(process.env.MARGO_WHITECAP_FRAMES ?? 40),
  WHITE = 200;
const W = (u) => (u < 10.18 ? 3.18e-5 * Math.max(0, u - 3.7) ** 3 : 4.82e-6 * (Math.min(u, 23.09) + 1.98) ** 3);
// Abramowitz and Stegun 26.2.23, as upperScore() in src/index.ts.
const upperScore = (p) => {
  if (p > 0.5) return -upperScore(1 - p);
  const t = Math.sqrt(-2 * Math.log(p));
  return t - (2.515517 + t * (0.802853 + t * 0.010328)) / (1 + t * (1.432788 + t * (0.189269 + t * 0.001308)));
};
const browser = await openBrowser({ startPath: '/tests/modern-game.html' }),
  { page } = browser;
async function share(speed, z) {
  await page.evaluate(
    async ({ speed, z }) => {
      const s = window.capsTest;
      if (s.speed !== speed) {
        s.water?.dispose();
        const { Water } = await import('/packages/water/dist/index.js');
        s.water = Water.attach(s.engine, {
          size: [420, 420],
          segments: 512,
          color: [0, 0, 0],
          lights: [{ direction: [0, 1, 0, 0], radiance: [0, 0, 0] }],
          wind: speed,
        });
        s.speed = speed;
      }
      // The threshold score in place of the one followWind() set from the tables (values[132] is frame.foam.x).
      s.water.values[132] = z;
    },
    { speed, z },
  );
  let foam = 0,
    total = 0;
  for (let f = 0; f < FRAMES; f++) {
    await page.evaluate(
      async ({ f }) => {
        const { engine, water } = window.capsTest;
        water.setTime(13.7 * f + 5);
        engine.render({ delta: 0 });
        await engine.gpu.queue.onSubmittedWorkDone();
      },
      { f },
    );
    const png = await decodePNG(await page.locator('canvas').screenshot());
    for (let i = 0; i < SIZE * SIZE; i++) {
      total++;
      if (0.2126 * png.data[i * 4] + 0.7152 * png.data[i * 4 + 1] + 0.0722 * png.data[i * 4 + 2] >= WHITE * 0.5) foam++;
    }
  }
  return foam / total;
}
try {
  await page.evaluate(
    async ({ SIZE, HEIGHT }) => {
      const { EngineKernel } = await import('/packages/core/dist/index.js');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = `width:${SIZE}px;height:${SIZE}px`;
      document.body.append(canvas);
      const engine = await EngineKernel.create(canvas, {
        backend: 'webgpu',
        capacity: 16,
        camera: { position: [0, HEIGHT, 0.5], target: [0, 0, 0], near: 1, far: 1000 },
      });
      engine.lighting.direction.set([0.3, 0.9, 0.2, 1]);
      engine.lighting.radiance.set([2, 2, 2, 1]);
      window.capsTest = { engine };
    },
    { SIZE, HEIGHT },
  );
  const pairs = [];
  for (const speed of (process.env.MARGO_CALIBRATE_SPEEDS ?? '4.5,5.5,7,8,10,12,15,18,21,25').split(',').map(Number)) {
    const target = W(speed);
    let lo = 0.05,
      hi = 8;
    for (let i = 0; i < 9; i++) {
      const mid = Math.sqrt(lo * hi);
      if ((await share(speed, mid)) > target) lo = mid;
      else hi = mid;
    }
    const z = Math.sqrt(lo * hi);
    pairs.push([upperScore(target), z]);
    console.log(`U ${speed}: W ${(target * 100).toFixed(4)}%, y ${upperScore(target).toFixed(3)}, z ${z.toFixed(3)}`);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  console.log(`const FOAM_Y = [${pairs.map((p) => p[0].toFixed(3)).join(', ')}] as const;`);
  console.log(`const FOAM_Z = [${pairs.map((p) => p[1].toFixed(3)).join(', ')}] as const;`);
} finally {
  await page.evaluate(() => window.capsTest?.engine.dispose());
  await closeAll({ browser });
}
