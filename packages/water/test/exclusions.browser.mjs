import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { closeAll } from '../../../scripts/support/shutdown.mjs';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const browser = await openBrowser({ startPath: '/tests/modern-game.html', port: 'free' });
const { page, hardware } = browser;
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

try {
  const result = await page.evaluate(async (compat) => {
    const { EngineKernel, box, PbrMaterial } = await import('/packages/core/dist/index.js');
    const { projectPoint } = await import('/packages/math/dist/mat4.js');
    const { PostStack } = await import('/packages/post/dist/stack.js');
    const { SSR } = await import('/packages/post/dist/ssr.js');
    const { Water } = await import('/packages/water/dist/index.js');
    const { WaterExclusions } = await import('/packages/water/dist/exclusions.js');
    const { Underwater } = await import('/packages/water/dist/underwater.js');
    const { waitForPipelines } = await import('/scripts/support/gpu-ready.js');
    if ((globalThis.__margoCompat === true) !== compat) throw new Error('Run the requested real renderer.');
    const size = [256, 144];
    const [width, height] = size;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:256px;height:144px';
    document.body.replaceChildren(canvas);
    const engine = await EngineKernel.create(canvas, {
      backend: 'webgpu',
      exactSize: size,
      camera: { position: [0, 4, 6], target: [0, 0, 0], near: 0.1, far: 50 },
    });
    engine.scene.background = '#3a424e';
    const device = engine.gpu;
    device.pushErrorScope('validation');
    const water = Water.attach(engine, {
      size: [40, 40],
      segments: 48,
      waves: [{ direction: [1, 0], amplitude: 0, wavelength: 6 }],
      foamDistance: 0.5,
      color: [0.02, 0.19, 0.26],
    });
    const ssr = new SSR({ steps: 12 });
    const underwater = new Underwater({
      surface: water,
      resolution: 32,
      enabled: false,
      scattering: [0, 0, 0],
      shafts: 0,
    });
    PostStack.attach(engine, [ssr, underwater]);
    ssr.add(water);
    const addBox = (dimensions, position, color) =>
      engine
        .createMesh()
        .setGeometry(box(...dimensions))
        .setMaterial(new PbrMaterial({ color, roughness: 1 }))
        .setPosition(position);
    // Two identical shallow floor panels show what should be visible through a dry cavity and at a neighbouring
    // wet footprint. A lower opaque marker checks that the post effect leaves a camera inside a dry volume alone.
    addBox([9, 0.08, 4], [0, -0.11, 0], '#bd6253');
    addBox([1.2, 1.2, 1.2], [0, -1.1, -4], '#d3c6be');
    const output = device.createTexture({
      size,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const channels = device.createTexture({
      size,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const bytesPerRow = width * 4;
    const readback = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const code = device.createShaderModule({
      code: `
@group(0) @binding(0) var waterDepth:texture_depth_2d;
@group(0) @binding(1) var sceneDepth:texture_depth_2d;
@group(0) @binding(2) var foam:texture_2d<f32>;
@group(0) @binding(3) var ssrWeight:texture_2d<f32>;
@group(0) @binding(4) var ssrSpecular:texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) id:u32)->@builtin(position) vec4f {
 let tri=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(tri[id],0,1);
}
@fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f {
 let q=vec2i(p.xy);
 let covered=textureLoad(waterDepth,q,0)>textureLoad(sceneDepth,q,0)+1e-6;
 let reflection=textureLoad(ssrWeight,q,0).a>0.0&&textureLoad(ssrSpecular,q,0).a<0.8;
 return vec4f(select(0.0,1.0,covered),textureLoad(foam,q,0).r,select(0.0,1.0,reflection),1);
}
`,
    });
    const meter = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: code, entryPoint: 'vertex' },
      fragment: { module: code, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] },
    });
    const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color: output } };
    const render = async () => {
      engine.render({ delta: 0, views: [view] });
      await device.queue.onSubmittedWorkDone();
    };
    const read = async (texture) => {
      const commands = device.createCommandEncoder();
      commands.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow }, size);
      device.queue.submit([commands.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const bytes = new Uint8Array(readback.getMappedRange().slice(0));
      readback.unmap();
      return bytes;
    };
    const pixel = (bytes, worldX, worldY, worldZ) => {
      const p = projectPoint(engine.camera.matrix, worldX, worldY, worldZ, width, height);
      const offset = 4 * (Math.floor(p.y) * width + Math.floor(p.x));
      return Array.from(bytes.subarray(offset, offset + 3));
    };
    const picture = async () => {
      await waitForPipelines(render);
      return read(output);
    };
    const sample = async () => {
      const image = await picture();
      const { foam, current } = water.view;
      const bind = device.createBindGroup({
        layout: meter.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: water.depthTexture.createView({ aspect: 'depth-only' }) },
          { binding: 1, resource: water.source().createView({ aspect: 'depth-only' }) },
          { binding: 2, resource: foam[current].createView() },
          { binding: 3, resource: ssr.material[1] },
          { binding: 4, resource: ssr.material[0] },
        ],
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: channels.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
        ],
      });
      pass.setPipeline(meter);
      pass.setBindGroup(0, bind);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      const data = await read(channels);
      return [0, 2.5].map((x) => ({
        rgb: pixel(image, x, 0, 0),
        channels: pixel(data, x, 0, 0),
      }));
    };

    try {
      const wet = await sample();
      const hole = WaterExclusions.attach(engine, {
        surface: water,
        volumes: [{ halfSize: [1.3, 0.9, 1], planes: [[0.35, 0, 1, 0.75]] }],
      });
      const here = await sample();
      hole.setPose(0, [2.5, 0, 0], [0, 0, 0.2, 1]);
      const moved = await sample();
      hole.setPose(0, [0, 0, 0]);
      const replay = await sample();
      ssr.enabled = false;
      engine.camera.position = [0, -1.1, 1];
      engine.camera.target = [0, -1.1, -4];
      const clear = pixel(await picture(), 0, -1.1, -4);
      underwater.options.enabled = true;
      const submerged = pixel(await picture(), 0, -1.1, -4);
      hole.setPose(0, [0, -1.1, 1]);
      const dryCamera = pixel(await picture(), 0, -1.1, -4);
      const validation = (await device.popErrorScope())?.message;
      hole.dispose();
      return { wet, here, moved, replay, clear, submerged, dryCamera, validation };
    } finally {
      output.destroy();
      channels.destroy();
      readback.destroy();
      engine.dispose();
    }
  }, hardware.compat === true);

  const wet = ({ channels }) => channels[0] === 255 && channels[1] > 0 && channels[2] === 255;
  assert(result.wet.every(wet), 'Both reference footprints have visible water depth, foam and SSR coverage.');
  assert.deepEqual(result.here[0].channels, [0, 0, 0], 'All water surfaces leave the actual dry cavity.');
  assert.notDeepEqual(result.here[0].rgb, result.wet[0].rgb, 'The beauty pass reveals the deck beneath the water.');
  assert.deepEqual(
    result.here[1].channels,
    result.wet[1].channels,
    'Exterior depth, foam and SSR coverage are identical.',
  );
  assert.deepEqual(result.moved[1].channels, [0, 0, 0], 'The cavity follows the translated and rolled pose.');
  assert(wet(result.moved[0]), 'Moving the volume restores water in its old location.');
  assert.deepEqual(result.replay, result.here, 'Rewinding the pose restores the same colour, depth, foam and SSR.');
  assert(Math.abs(result.submerged[0] - result.clear[0]) > 12, 'Underwater absorption affects the unmasked camera.');
  assert.deepEqual(
    result.dryCamera,
    result.clear,
    'A camera inside the dry volume sees the opaque interior without tint.',
  );
  assert.equal(result.validation, undefined);
  assert.deepEqual(errors, []);
  console.log(`Moving dry interior: ${hardware.compat ? 'WebGL2' : 'WebGPU'} ${JSON.stringify(result)}`);
} finally {
  await closeAll({ browser });
}
