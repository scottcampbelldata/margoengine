// Real-GPU check that SSR sends a reflected ray found below the geometric surface back above it, built packages
// (KB-FILMS-WAKESTERN1). A flat metal floor is drawn as strips whose shading normals alternate: flat, and tilted 12
// degrees away from the camera, which at this grazing view reflects the ray below the floor. A white wall stands
// behind. The flat strips reflect the wall; the tilted strips must reflect it too (the ray meets the floor again and
// leaves after a second reflection about it), not the floor itself or nothing. Until 2026-11-30 the tilted strips
// stayed dark, which on rippled water broke a hull's reflection into dashes of hull and sky.
import assert from 'node:assert/strict';
import { launchBrowser } from '../../../scripts/lib/browser.mjs';
import { postBrowser } from './post-browser.mjs';

await postBrowser(
  'post-ssr-bounce',
  5492,
  () => launchBrowser({ headless: true }),
  async (page, shot) => {
    const rows = await page.evaluate(async () => {
      const { Engine, Geometry, PbrMaterial, box } = await import('/packages/core/dist/index.js'),
        { PostStack } = await import('/packages/post/dist/stack.js'),
        { SSR } = await import('/packages/post/dist/ssr.js');
      const canvas = document.querySelector('canvas'),
        engine = await Engine.create(canvas, {
          backend: 'webgpu',
          camera: { position: [0, 1.6, 7], target: [0, 0, 1], near: 0.1, far: 100 },
        });
      engine.stop();
      // Strips 1 m deep from z = -0.5 to 3.5, flat geometry; even strips flat normals, odd strips tilted away.
      const tilt = (12 * Math.PI) / 180,
        positions = [],
        normals = [],
        indices = [],
        strips = [];
      for (let i = 0; i < 4; i++) {
        const z0 = -0.5 + i,
          z1 = z0 + 1,
          n = i % 2 ? [0, Math.cos(tilt), -Math.sin(tilt)] : [0, 1, 0],
          base = positions.length / 3;
        positions.push(-8, 0, z1, 8, 0, z1, 8, 0, z0, -8, 0, z0);
        for (let k = 0; k < 4; k++) normals.push(...n);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        strips.push({ z: (z0 + z1) / 2, tilted: i % 2 === 1 });
      }
      engine
        .createMesh()
        .setGeometry(new Geometry(positions, normals, indices))
        .setMaterial(new PbrMaterial({ color: '#c0c0c0', roughness: 0.02, metalness: 1 }));
      engine
        .createMesh()
        .setGeometry(box(40, 16, 0.4))
        .setPosition([0, 8, -6])
        .setMaterial(new PbrMaterial({ color: '#ffffff', roughness: 1 }));
      PostStack.attach(engine, [new SSR()]);
      for (let i = 0; i < 2; i++) engine.render({ delta: 1 / 60 });
      await engine.gpu.queue.onSubmittedWorkDone();
      const m = engine.camera.matrix,
        project = (p) => {
          const c = [0, 1, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
          return [((c[0] / c[2]) * 0.5 + 0.5) * canvas.width, (0.5 - (c[1] / c[2]) * 0.5) * canvas.height];
        };
      return strips.map((s) => ({ ...s, at: project([0, 0, s.z]) }));
    });
    const image = await shot(),
      luminance = ([cx, cy]) => {
        const y = Math.round(cy);
        let sum = 0,
          count = 0;
        for (let x = Math.round(cx) - 60; x <= Math.round(cx) + 60; x++) {
          const i = (y * image.width + x) * 4;
          sum += 0.2126 * image.data[i] + 0.7152 * image.data[i + 1] + 0.0722 * image.data[i + 2];
          count++;
        }
        return sum / count;
      },
      measured = rows.map((r) => ({ ...r, luminance: luminance(r.at) })),
      mean = (tilted) => {
        const of = measured.filter((r) => r.tilted === tilted);
        return of.reduce((sum, r) => sum + r.luminance, 0) / of.length;
      },
      flat = mean(false),
      tilted = mean(true);
    console.log(JSON.stringify({ measured, flat, tilted }));
    assert.ok(flat > 60, `the flat strips reflect the white wall: ${flat}`);
    assert.ok(
      tilted > flat * 0.7,
      `the tilted strips reflect the wall too, not the floor or nothing: ${tilted} of ${flat}`,
    );
  },
);

await postBrowser(
  'post-ssr-occlusion',
  5493,
  () => launchBrowser({ headless: true }),
  async (page, shot) => {
    const regions = await page.evaluate(async () => {
      const { Engine, PbrMaterial, box } = await import('/packages/core/dist/index.js'),
        { createMesh, Material } = await import('/packages/materials/dist/index.js'),
        { PostStack } = await import('/packages/post/dist/stack.js'),
        { SSR } = await import('/packages/post/dist/ssr.js');
      const canvas = document.querySelector('canvas'),
        engine = await Engine.create(canvas, {
          backend: 'webgpu',
          exactSize: [320, 240],
          antialias: true,
          camera: { position: [0, 2.7, 6], target: [0, 0.3, -3], near: 0.1, far: 80 },
        });
      engine.stop();
      engine.scene.background = '#19233b';
      const wall = new PbrMaterial({ color: '#f32a1c', roughness: 0.7 });
      engine
        .createMesh()
        .setGeometry(box(24, 4, 0.4))
        .setPosition([0, 2, -5])
        .setMaterial(wall);
      // The opaque panel draws in the main pass. Register it later as a control.
      const fence = createMesh(
        engine,
        {
          positions: [-1.12, 0.1, 2.8, 0.04, 0.1, 2.8, 0.04, 1.4, 2.8, -1.12, 1.4, 2.8],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
        },
        new Material({ color: '#179c36', roughness: 0.95 }),
      );
      const ssr = new SSR({ maxDistance: 42, thickness: 0.25 });
      PostStack.attach(engine, [ssr]);
      const floor = createMesh(
        engine,
        {
          positions: [-15, 0, 10, 15, 0, 10, 15, 0, -13, -15, 0, -13],
          normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
          indices: [0, 1, 2, 0, 2, 3],
        },
        new Material({ color: '#d5d5d5', roughness: 0.025, metalness: 1 }),
      );
      ssr.add(floor);
      globalThis.renderReflection = async (mode) => {
        const enabled = mode !== 'off';
        if (mode === 'registered' && !globalThis.registeredFence) {
          ssr.add(fence);
          globalThis.registeredFence = true;
        }
        fence.root.visible = !mode.startsWith('open');
        ssr.enabled = enabled && mode !== 'openOff';
        for (let i = 0; i < 3; i++) engine.render({ delta: 1 / 60 });
        await engine.gpu.queue.onSubmittedWorkDone();
      };
      await globalThis.renderReflection('off');
      const m = engine.camera.matrix;
      const project = ([x, y, z]) => {
        const c = [0, 1, 3].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
        return [
          Math.round(((c[0] / c[2]) * 0.5 + 0.5) * canvas.width),
          Math.round((0.5 - (c[1] / c[2]) * 0.5) * canvas.height),
        ];
      };
      return {
        occluder: [project([-0.85, 0.98, 2.8]), project([-0.21, 0.15, 2.8])],
      };
    });
    const clean = await shot();
    await page.evaluate(() => globalThis.renderReflection('on'));
    const reflected = await shot();
    await page.evaluate(() => globalThis.renderReflection('registered'));
    const registered = await shot();
    await page.evaluate(() => globalThis.renderReflection('openOff'));
    const open = await shot();
    await page.evaluate(() => globalThis.renderReflection('openOn'));
    const openReflected = await shot();
    const differences = (a, b, [[x0, y0], [x1, y1]]) => {
      let changed = 0;
      let max = 0;
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const at = (y * a.width + x) * 4;
          const delta = Math.max(...[0, 1, 2].map((k) => Math.abs(a.data[at + k] - b.data[at + k])));
          if (delta > 2) changed++;
          max = Math.max(max, delta);
        }
      return { changed, max };
    };
    const behind = differences(clean, reflected, regions.occluder);
    const named = differences(clean, registered, regions.occluder);
    const openBehind = differences(open, openReflected, regions.occluder);
    console.log(JSON.stringify({ regions, behind, named, openBehind }));
    assert.ok(openBehind.changed > 30, 'control proves visible reflections behind the covering panel');
    assert.equal(named.changed, 0, 'the registered cover has no visible reflection');
    assert.equal(behind.changed, 0, 'opaque cover keeps its colour even without a material capture');
  },
);
