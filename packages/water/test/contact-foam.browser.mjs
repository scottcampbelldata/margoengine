import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { closeAll } from '../../../scripts/support/shutdown.mjs';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const browser = await openBrowser({ startPath: '/tests/modern-game.html' });
const { page, hardware } = browser;
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.evaluate(async (compat) => {
    const { EngineKernel, box, PbrMaterial } = await import('/packages/core/dist/index.js');
    const { PostStack } = await import('/packages/post/dist/stack.js');
    const { Bloom } = await import('/packages/post/dist/bloom.js');
    const { Water } = await import('/packages/water/dist/index.js');
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:512px;height:320px';
    document.body.append(canvas);
    const engine = await EngineKernel.create(canvas, {
      backend: 'webgpu',
      capacity: 8,
      exactSize: [512, 320],
      camera: { position: [0, 3.5, 10], target: [0, -0.9, 0], near: 0.1, far: 140 },
    });
    if ((globalThis.__margoCompat === true) !== compat)
      throw new Error('Use the requested real renderer for the contact test.');
    const stack = PostStack.attach(engine, [new Bloom({ strength: 0, exposure: 0 })]);
    const waterOptions = {
      size: [105, 105],
      segments: 32,
      depth: () => stack.depthTexture,
      color: [0.004, 0.013, 0.019],
      foamDistance: 0.12,
      waves: [{ direction: [1, 0], amplitude: 0, wavelength: 8 }],
    };
    const water = Water.attach(engine, waterOptions);
    const block = engine
      .createMesh()
      .setGeometry(box(4, 0.1, 4))
      .setMaterial(new PbrMaterial({ color: '#051216', roughness: 1 }));
    engine.gpu.pushErrorScope('validation');
    const device = engine.gpu;
    const maskCopy = device.createTexture({
      size: [canvas.width, canvas.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const rowBytes = Math.ceil((maskCopy.width * 4) / 256) * 256;
    const readback = device.createBuffer({
      size: rowBytes * maskCopy.height,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const shader = device.createShaderModule({
      code: `
        @group(0) @binding(0) var foam: texture_2d<f32>;
        @vertex fn vertex(@builtin(vertex_index) id:u32)->@builtin(position) vec4f {
          let points=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
          return vec4f(points[id],0,1);
        }
        @fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f {
          return vec4f(textureLoad(foam,vec2i(p.xy),0).r,0,0,1);
        }
      `,
    });
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shader, entryPoint: 'vertex' },
      fragment: { module: shader, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] },
    });
    window.contactTest = { engine, block, water, waterOptions, maskCopy, rowBytes, readback, pipeline, box, Water };
  }, hardware.compat === true);
  const foamPixels = (height) =>
    page.evaluate(async (height) => {
      const { engine, block, water, maskCopy, rowBytes, readback, pipeline } = window.contactTest;
      block.visible = height !== null;
      if (height !== null) block.setPosition([0.07, height, 0.12]);
      const { waitForPipelines } = await import('/scripts/support/gpu-ready.js');
      await waitForPipelines(async () => {
        engine.render({ delta: 0 });
        await engine.gpu.queue.onSubmittedWorkDone();
      });
      const device = engine.gpu;
      // Read the actual foam target. Beauty pixels also change due to reduced water absorption over the block.
      const { foam, current } = water.view;
      const mask = foam[current];
      const bind = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: mask.createView() }],
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: maskCopy.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.draw(3);
      pass.end();
      encoder.copyTextureToBuffer({ texture: maskCopy }, { buffer: readback, bytesPerRow: rowBytes }, [
        maskCopy.width,
        maskCopy.height,
      ]);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const values = new Uint8Array(readback.getMappedRange());
      let pixels = 0;
      for (let y = 0; y < maskCopy.height; y++)
        for (let x = 0; x < maskCopy.width; x++) pixels += Number(values[y * rowBytes + x * 4] > 2);
      readback.unmap();
      return pixels;
    }, height);
  assert.equal(await foamPixels(null), 0, 'flat water has no contact foam without geometry');
  const deep = await foamPixels(-2.1);
  const shallow = await foamPixels(-0.075);
  console.log(`contact foam: ${deep} deep silhouette pixels and ${shallow} contact pixels`);
  assert.equal(deep, 0, `false foam traces a submerged silhouette in ${deep} pixels`);
  assert.ok(shallow > 200, `the near-surface band has only ${shallow} foam pixels`);

  // The same grazing camera sees a horizontal submerged shelf and an intersecting flared wall. In the former
  // case no opaque face meets the water plane. In the latter the contact line belongs to the angled front face.
  await page.evaluate(() => {
    const { engine } = window.contactTest;
    engine.camera.position = [0, 0.32, 3.5];
    engine.camera.target = [0, 0, 0];
  });
  const legacyShelf = await foamPixels(-0.075);
  await page.evaluate(() => {
    const scene = window.contactTest;
    scene.water.dispose();
    scene.water = scene.Water.attach(scene.engine, { ...scene.waterOptions, contactFoam: 'surface' });
  });
  const surfaceShelf = await foamPixels(-0.075);
  await page.evaluate(() => {
    const { block, box } = window.contactTest;
    block.setGeometry(box(4, 4, 0.25)).setRotation([Math.PI / 8, 0, 0]);
  });
  const surfaceWall = await foamPixels(0);
  if (!hardware.compat) {
    const height = await page.evaluate(async () => {
      const { WaveQuery } = await import('/packages/water/dist/query.js');
      return (await WaveQuery.capture(window.contactTest.water)).sample(0, 1)?.height;
    });
    assert.equal(height, 0, 'Surface foam preserves the vertex-only water query.');
  }
  console.log(
    `grazing contact foam: shelf ${legacyShelf} depth, ${surfaceShelf} surface and flared wall ${surfaceWall}`,
  );
  assert.ok(legacyShelf > 200, 'The submerged-shelf control must reproduce the false depth-contact band.');
  assert.equal(surfaceShelf, 0, 'A submerged planar shelf has no actual water contact.');
  assert.ok(surfaceWall >= 20, 'A flared surface that crosses the water must retain real contact foam.');
  const validation = await page.evaluate(async () => (await window.contactTest.engine.gpu.popErrorScope())?.message);
  assert.equal(validation, undefined);
  assert.deepEqual(errors, []);
} finally {
  await page.evaluate(() => {
    if (!window.contactTest) return;
    const { maskCopy, readback, engine } = window.contactTest;
    maskCopy.destroy();
    readback.destroy();
    engine.dispose();
  });
  await closeAll({ browser });
}
