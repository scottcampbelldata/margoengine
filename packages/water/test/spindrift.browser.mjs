// Spindrift (@margoengine/water/spindrift): spume off the breaking crests of a sea in a gale, over open water with no
// terrain. A gale must throw spray over a share of the frame, a breeze under spume onset none, and the spray at time t
// must be the same whether it was reached by 72 frames of 1/24 s, by 30 fps frames or by one seek: every drop of the
// CPU twin `drop()` (the vertex shader's drop(), from the same clock and rows) is compared.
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
const shot = async (name) =>
  decodePNG(
    await page
      .locator('canvas')
      .screenshot({ path: `test-results/water-spindrift-${hardware.webgpu.vendor}-${name}.png` }),
  );
const lit = (png) => {
  let n = 0;
  for (let i = 0; i < WIDTH * HEIGHT; i++) if (png.data[i * 4] + png.data[i * 4 + 1] + png.data[i * 4 + 2] > 30) n++;
  return n / (WIDTH * HEIGHT);
};
try {
  const cpu = await page.evaluate(
    async ({ WIDTH, HEIGHT }) => {
      const { EngineKernel } = await import('/packages/core/dist/index.js');
      const { Spindrift } = await import('/packages/water/dist/spindrift.js');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`;
      document.body.append(canvas);
      const engine = await EngineKernel.create(canvas, {
        backend: 'webgpu',
        capacity: 16,
        background: '#000000',
        camera: { position: [0, 6, 30], target: [0, 2, -10], near: 0.3, far: 2000 },
      });
      engine.stop?.();
      engine.gpu.pushErrorScope('validation');
      // The steep wind sea of sea-whitecaps.browser.mjs: 32 components about -X.
      const rows = [];
      for (let i = 0; i < 32; i++) {
        const length = 20 + (i % 8) * 10,
          k = (2 * Math.PI) / length,
          angle = Math.PI + ((Math.floor(i / 8) - 1.5) / 1.5) * (Math.PI / 6);
        rows.push([k * Math.cos(angle), k * Math.sin(angle), (0.1 - 0.008 * (i % 8)) / k, (i * 2.399) % (2 * Math.PI)]);
      }
      const sea = {
        waveComponents(t, out) {
          rows.forEach(([kx, kz, a, phase], n) =>
            out.set([kx, kz, a, phase - Math.sqrt(9.81 * Math.hypot(kx, kz)) * t], n * 4),
          );
          return rows.length;
        },
      };
      // whitecaps 1: what Water's own wind foam sets at 24 m/s (the most cover measured, Callaghan et al. 2008 above
      // 23 m/s), so the spray breaks on the crests a Water following this wind draws (KB-SEA13-SPRAYCREST1).
      const make = (speed, reflection, lamps) =>
        new Spindrift({ sea, wind: { speed, direction: [-1, 0] }, radius: 80, reflection, lamps, whitecaps: 1 });
      const flying = (s) => {
        let n = 0;
        for (let i = 0; i < s.instances; i++) n += s.drop(i, [0, 6, 30]) ? 1 : 0;
        return n;
      };
      const gale = make(24).setTime(40),
        breeze = make(5).setTime(40);
      const galeDrops = flying(gale),
        breezeDrops = flying(breeze);
      // Every drop at t is the same from any clock history: a seek to 40 s, 72 frames of 1/24 s from 37 s (whose float
      // sum is 39.99999999999983) and 60 frames of 1/30 s from 38 s.
      const all = (s) => JSON.stringify(Array.from({ length: s.instances }, (_, i) => s.drop(i, [0, 6, 30]) ?? 0));
      const at24 = make(24).setTime(37),
        at30 = make(24).setTime(38);
      for (let i = 0; i < 72; i++) at24.advanceTime(1 / 24);
      for (let i = 0; i < 60; i++) at30.advanceTime(1 / 30);
      const seek = all(gale);
      window.spin = { engine, Spindrift, sea, make };
      return { galeDrops, breezeDrops, same24: all(at24) === seek, same30: all(at30) === seek };
    },
    { WIDTH, HEIGHT },
  );
  console.log('spindrift CPU drops', JSON.stringify(cpu));
  assert.equal(cpu.breezeDrops, 0, 'A breeze under spume onset throws no spume.');
  // Spume leaves only the crests Water draws breaking (whitecapThreshold): 124 drops in flight here at 24 m/s (RTX A6000,
  // 2026-11-30). Before KB-SEA13-SPRAYCREST1 its own lower threshold threw more than 200, most off crests Water drew
  // unbroken; the bound moved with that fix, not with a measurement.
  assert.ok(cpu.galeDrops > 100, `A gale throws too little spume: ${cpu.galeDrops} drops`);
  assert.ok(cpu.same24 && cpu.same30, 'The drops at time t must not depend on the clock history.');

  const draw = async (speed, steps, sky = null, lamps = false) =>
    page.evaluate(
      async ({ speed, steps, sky, lamps }) => {
        const { engine, make } = window.spin;
        window.spin.current?.dispose();
        let reflection;
        if (sky !== null) {
          // Dusk: the sun behind the overcast at 0.02 of its strength, so the sky's light is what shows.
          engine.lighting.direction[3] = 0.02;
          // A uniform sky of the given value (0 to 1), as a Sky's reflection texture.
          const texture = engine.gpu.createTexture({ size: [4, 2], format: 'rgba8unorm', usage: 4 | 2 });
          const v = Math.round(sky * 255);
          engine.gpu.queue.writeTexture({ texture }, new Uint8Array(4 * 2 * 4).fill(v), { bytesPerRow: 16 }, [4, 2]);
          reflection = () => texture;
        }
        const s = (window.spin.current = make(speed, reflection, lamps ? window.spin.lamps : undefined));
        engine.use(s);
        for (const [time, delta] of steps) {
          if (time !== null) s.setTime(time);
          engine.render({ delta });
        }
        // The canvas shows the last presented frame: let the compositor take it before the screenshot.
        await engine.gpu.queue.onSubmittedWorkDone();
        for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done));
        return s.time;
      },
      { speed, steps, sky, lamps },
    );
  await draw(5, [[40, 0]]);
  const breeze = await shot('breeze');
  await draw(24, [[37, 0], ...Array.from({ length: 72 }, () => [null, 1 / 24])]);
  const gale = await shot('gale');
  const g = lit(gale);
  console.log(`spindrift: ${(lit(breeze) * 100).toFixed(2)}% lit at 5 m/s, ${(g * 100).toFixed(2)}% at 24 m/s`);
  assert.equal(lit(breeze), 0, 'A breeze draws spray.');
  assert.ok(g > 0.01, `A gale draws too little spray: ${(g * 100).toFixed(2)}% of the frame`);
  // The spray takes the light of the sky it is given (SpindriftOptions.reflection): under a bright sky it is brighter
  // than under a black one. Before, only the engine's flat ambient lit it, so at dusk it hardly showed.
  const galeSteps = [[37, 0], ...Array.from({ length: 72 }, () => [null, 1 / 24])];
  await draw(24, galeSteps, 0);
  const dark = await shot('gale-black-sky');
  await draw(24, galeSteps, 1);
  const bright = await shot('gale-white-sky');
  const sum = (png) => {
    let total = 0;
    for (let i = 0; i < WIDTH * HEIGHT; i++) total += png.data[i * 4] + png.data[i * 4 + 1] + png.data[i * 4 + 2];
    return total;
  };
  // The spray's own light: each frame less the same frame with no spray (a breeze), so the check reads the drops alone and
  // holds however many crests break (before KB-SEA13-SPRAYCREST1 it compared whole frames, which passed only while
  // the spray, then thrown off crests Water drew unbroken, outweighed the rest of the frame).
  await draw(5, galeSteps, 0);
  const none = sum(await shot('gale-black-sky-none'));
  console.log(`spindrift: ${sum(dark)} under a black sky, ${sum(bright)} under a white one, ${none} with no spray`);
  assert.ok(
    sum(bright) - none > (sum(dark) - none) * 1.3,
    'Spray under a bright sky is no brighter than under a black one.',
  );
  // Lamps (SpindriftOptions.lamps): a masthead lamp 4 m up between the camera and the spray, under the black dusk sky,
  // lights the drops round it (the shader's lamp loop compiles and runs on the GPU; the terms are spindrift-lamps.test.js).
  await page.evaluate(async () => {
    const { Clustered } = await import('/packages/clustered/dist/index.js');
    const lamps = new Clustered();
    window.spin.engine.use(lamps);
    lamps.setLights([{ position: [0, 4, 8], color: [1, 0.85, 0.6], intensity: 400, range: 60 }]);
    window.spin.lamps = lamps;
  });
  await draw(24, galeSteps, 0, true);
  const lamp = await shot('gale-black-sky-lamp');
  console.log(`spindrift: ${sum(lamp)} with a lamp under the black sky`);
  assert.ok(sum(lamp) - none > (sum(dark) - none) * 1.3, 'A lamp beside the spray does not light it.');
  const error = await page.evaluate(async () => (await window.spin.engine.gpu.popErrorScope())?.message ?? null);
  assert.equal(error, null);
  assert.deepEqual(errors, []);
  console.log(`water spindrift browser check passed (${hardware.webgpu.vendor})`);
} finally {
  await page.evaluate(() => window.spin?.engine.dispose());
  await closeAll({ browser });
}
