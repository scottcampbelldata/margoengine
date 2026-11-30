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
    assert.ok(tilted > flat * 0.7, `the tilted strips reflect the wall too, not the floor or nothing: ${tilted} of ${flat}`);
  },
);
