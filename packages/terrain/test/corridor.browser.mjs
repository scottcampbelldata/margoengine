// Real-GPU check (run from the repository root after building packages):
//   node packages/terrain/test/corridor.browser.mjs
// A corridor band (`TerrainStreamOptions.corridor`, @margoengine/terrain/corridor) drawn by a streamed terrain, with and
// without a far ring (KB-CONTACT-FARRING1). Near tiles of 64 m (2 m samples) hold rolling ground; the band, on the same
// 2 m lattice, holds that ground plus a 3 m embankment the rings do not have. The rings are coarse over it (0.5 m ring 0
// on 32-cell rings: 4 to 8 m cells under the band), so its blend cells mix in the WGSL twin of `clipmapHeightAt`.
// The terrain's own surface capture (`captureSurfaceHeight`, a texel at every sample, drawn with the vertex stage every
// pass uses and the rings' cut) is read back and compared with `stream.drawnHeightAt`, the CPU model the contact check
// reads, at every sample: inside the band (core and blend) and outside it. Then the terrain draws a picture with shadows
// and screen-space reflections, whose passes compile the same band, with no WGSL or validation error.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const context = await openBrowser({ startPath: '/tests/modern-game.html', port: 'free' }),
  { page } = context;
await runSuite(
  async () => {
    const result = await page.evaluate(async () => {
      const { Engine } = await import('/packages/core/dist/index.js'),
        { TerrainStream } = await import('/packages/terrain/dist/stream.js'),
        { terrainFar } = await import('/packages/terrain/dist/far.js'),
        { corridorBand } = await import('/packages/terrain/dist/corridor.js'),
        { Shadows } = await import('/packages/shadows/dist/index.js'),
        { SSR } = await import('/packages/post/dist/ssr.js');
      const tileSize = 64,
        T = 32,
        spacing = tileSize / T,
        N = 4 * T;
      const ground = (x, z) => 6 * Math.sin(x / 37) * Math.cos(z / 29) + 3 * Math.sin((x + z) / 17);
      const line = [
        [-120, -40],
        [120, 60],
      ];
      const lineDistance = (x, z) => {
        const [[ax, az], [bx, bz]] = line,
          dx = bx - ax,
          dz = bz - az,
          t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
        return Math.hypot(x - ax - t * dx, z - az - t * dz);
      };
      const survey = (x, z) => ground(x, z) + Math.max(0, 3 - Math.max(0, lineDistance(x, z) - 4) / 1.5);
      const tile = (fn, x0, z0, step) => {
        const a = new Float32Array(T * T);
        for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) a[j * T + i] = fn(x0 + i * step, z0 + j * step);
        return a;
      };
      const colors = (device) => {
        const texture = device.createTexture({
          size: [1, 1, 4],
          format: 'rgba8unorm-srgb',
          usage: 6,
          textureBindingViewDimension: '2d-array',
        });
        device.queue.writeTexture(
          { texture },
          new Uint8Array(16).fill(150),
          { bytesPerRow: 4, rowsPerImage: 1 },
          [1, 1, 4],
        );
        return texture;
      };
      const errors = [];
      const frame = (engine, delta = 1 / 60) => engine.render({ delta });
      const run = async (withFar, effects) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 128;
        document.body.append(canvas);
        const engine = await Engine.create(canvas, {
          backend: 'webgpu',
          camera: { position: [0, 120, 0], target: [60, 0, 40], near: 1, far: 3000 },
        });
        engine.gpu.pushErrorScope('validation');
        const band = corridorBand({ heights: survey, spacing, centreline: line, halfWidth: 12, blend: 4 });
        const stream = TerrainStream.attach(engine, {
          layers: [0, 1, 2, 3].map(() => ({ height: [-1e5, 1e5], slope: [0, 1], scale: 0.05 })),
          colors,
          tileSize,
          tileTexels: T,
          heightScale: 1,
          cellSize: 0.5,
          resolution: 32,
          levels: 8,
          captureSurfaceHeight: true,
          budget: 1 << 20,
          concurrency: 32,
          corridor: band,
          load: async (x, z) => ({ heights: tile(ground, x * tileSize, z * tileSize, spacing) }),
          ...(withFar
            ? {
                far: terrainFar({
                  scale: 4,
                  load: async (x, z) => ({ heights: tile(ground, x * tileSize * 4, z * tileSize * 4, spacing * 4) }),
                }),
              }
            : {}),
        });
        const shadows = effects ? Shadows.attach(engine, { distance: 1500, cascades: 2 }) : undefined,
          reflections = effects ? SSR.attach(engine, {}) : undefined;
        frame(engine);
        await stream.settle();
        for (let i = 0; i < 4; i++) frame(engine);
        // The surface capture at every near sample against drawnHeightAt, split by where the band weighs.
        const device = engine.gpu,
          texture = stream.terrain.surfaceHeightTexture,
          row = Math.ceil((N * 4) / 256) * 256,
          buffer = device.createBuffer({ size: row * N, usage: 9 }),
          encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: row }, [N, N]);
        device.queue.submit([encoder.finish()]);
        await buffer.mapAsync(1);
        const data = new Float32Array(buffer.getMappedRange().slice(0));
        buffer.destroy();
        const worst = { core: 0, blend: 0, outside: 0 },
          count = { core: 0, blend: 0, outside: 0 };
        for (let v = 1; v < N - 1; v++)
          for (let u = 1; u < N - 1; u++) {
            const x = stream.origin[0] + u * spacing,
              z = stream.origin[1] + v * spacing,
              want = stream.drawnHeightAt(x, z);
            if (want === undefined) continue;
            // A lattice point on the band's outer edge is drawn by both; the cell inside it decides.
            const kind = !band.contains(x + 0.01, z + 0.01) ? 'outside' : band.weightAt(x, z) >= 1 ? 'core' : 'blend';
            count[kind]++;
            worst[kind] = Math.max(worst[kind], Math.abs(data[(v * row) / 4 + u] - want));
          }
        // Seen from the band's coarse ground: the drawn crest is the survey's, 3 m over the rings' ground.
        const crest = stream.drawnHeightAt(0, 10) - ground(0, 10);
        shadows?.dispose?.();
        reflections?.dispose?.();
        stream.dispose();
        await device.queue.onSubmittedWorkDone();
        const error = await device.popErrorScope();
        if (error) errors.push(error.message);
        engine.dispose();
        canvas.remove();
        return { worst, count, crest };
      };
      return { plain: await run(false, false), far: await run(true, false), effects: await run(true, true), errors };
    });
    assert.deepEqual(result.errors, []);
    for (const [name, r] of Object.entries(result).filter(([k]) => k !== 'errors')) {
      for (const kind of ['core', 'blend', 'outside']) {
        assert.ok(r.count[kind] > 50, `${name}: ${r.count[kind]} ${kind} samples compared`);
        assert.ok(r.worst[kind] < 2e-3, `${name}: drawn ${kind} differs from drawnHeightAt by ${r.worst[kind]} m`);
      }
      assert.ok(Math.abs(r.crest - 3) < 0.01, `${name}: the band draws the embankment: ${r.crest}`);
    }
    console.log(
      `ok terrain corridor: drawn = drawnHeightAt within ${Object.entries(result)
        .filter(([k]) => k !== 'errors')
        .map(([n, r]) => `${n} ${Math.max(r.worst.core, r.worst.blend, r.worst.outside).toExponential(1)} m`)
        .join(', ')}`,
    );
  },
  () => context.close(),
);
watchExit();
