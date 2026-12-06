// Real-GPU check, built packages, on WebGPU and the WebGL2 compatibility layer (KB-TONEMAP-NIGHTHALO1): NightVision's
// loss of detail blurs a pixel by a sigma that falls to 0 where the local gradient is strong, so an edge's own pixels
// stay sharp. Its taps were plain Gaussian ones, so the pixels a few steps from an edge, whose own gradient is 0, blurred
// across it while the edge pixels did not: every strong edge drew a one-pixel rim (the Fitzgerald's whitecaps outlined
// in bright lines, fz008). The taps now carry a bilateral range weight in log luminance (Tomasi and Manduchi 1998;
// Durand and Dorsey 2002), so a sharp step stays a step. The source is a 320 x 240 field at scotopic light with a
// vertical step of 0.6 decades in luminance at x = 160 (scene 0.1 to 0.4 at 0.04 cd/m2 a unit, fov 10 degrees: a blur
// of about 2 pixels); every row of the picture must rise monotonically across it, within one code value.
import assert from 'node:assert/strict';
import { launchBrowser } from '../../../scripts/lib/browser.mjs';
import { postBrowser } from '../../post/test/post-browser.mjs';

const W = 320,
  H = 240;
for (const compat of [false, true])
  await postBrowser(
    'tonemap-night-halo',
    5361,
    () => launchBrowser({ headless: true }),
    async (page, shot) => {
      await page.evaluate(
        async ([W, H, compat]) => {
          if (compat) await (await import('/packages/webgl2-compat/dist/index.js')).install({ force: true });
          const { Engine } = await import('/packages/core/dist/index.js'),
            { Tonemap } = await import('/packages/tonemap/dist/index.js'),
            { NightVision } = await import('/packages/tonemap/dist/night.js');
          const engine = await Engine.create(document.querySelector('canvas'), { backend: 'webgpu' }),
            device = engine.gpu;
          engine.stop();
          const data = new Float32Array(W * H * 4);
          for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
              const v = x < W / 2 ? 0.1 : 0.4;
              data.set([v, v, v, 1], 4 * (y * W + x));
            }
          const source = device.createTexture({
            size: [W, H],
            format: 'rgba32float',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          });
          device.queue.writeTexture({ texture: source }, data, { bytesPerRow: W * 16 }, [W, H]);
          const tonemap = Tonemap.attach(engine, {
            source: () => source,
            extensions: [new NightVision({ luminance: 0.04, fov: 10 })],
          });
          engine.render({ delta: 1 / 60 });
          await device.queue.onSubmittedWorkDone();
          window.t = { engine, tonemap, source };
        },
        [W, H, compat],
      );
      const image = await shot();
      await page.evaluate(() => (window.t.source.destroy(), window.t.engine.dispose()));
      // The largest drop met walking right along a row through the step (x 140 to 180), in code values of green.
      let drop = 0,
        low = 255,
        high = 0;
      for (let y = 20; y < H - 20; y++)
        for (let x = 141; x <= 180; x++) {
          const g = (xx) => image.data[4 * (y * W + xx) + 1];
          drop = Math.max(drop, g(x - 1) - g(x));
          low = Math.min(low, g(140));
          high = Math.max(high, g(180));
        }
      console.log(JSON.stringify({ backend: compat ? 'webgl2-compat' : 'webgpu', drop, low, high }));
      assert.ok(high - low > 20, `${compat ? 'compat' : 'webgpu'}: the step is not seen (${low} to ${high})`);
      assert.ok(
        drop <= 1,
        `${compat ? 'compat' : 'webgpu'}: the step draws a rim, a fall of ${drop} code values beside it`,
      );
    },
  );
