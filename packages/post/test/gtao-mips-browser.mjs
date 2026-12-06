// Real-GPU check of GTAO's depthMips (KB-GTAO-DEPTHMIPS1), built packages: a room corner close to the camera, where a
// 1 m radius spans most of the frame, drawn with the horizons searched in the full depth and in its mip chain
// (Scalable Ambient Obscurance's levels). The chain must compile and run with no GPU error, still find the corner's
// occlusion, and give the same visibility within a small difference: far samples read a texel of a smaller level of
// the same surfaces.
import assert from 'node:assert/strict';
import { launchBrowser } from '../../../scripts/lib/browser.mjs';
import { postBrowser } from './post-browser.mjs';

await postBrowser(
  'post-gtao-mips',
  5378,
  () => launchBrowser({ headless: true }),
  async (page) => {
    const result = await page.evaluate(async () => {
      const { Engine, PbrMaterial, box } = await import('/packages/core/dist/index.js'),
        { GTAO } = await import('/packages/post/dist/gtao.js');
      const canvas = document.querySelector('canvas');
      const visibility = async (depthMips) => {
        const errors = [],
          engine = await Engine.create(canvas, {
            backend: 'webgpu',
            camera: { position: [0.6, 1.2, 1.6], target: [-1, 0.6, -1], fov: 60, far: 100 },
          });
        engine.stop();
        engine.gpu.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
        const grey = new PbrMaterial({ color: '#c0c0c0', roughness: 1 });
        const add = (size, position) =>
          engine
            .createMesh()
            .setGeometry(box(...size))
            .setPosition(position)
            .setMaterial(grey);
        add([6, 0.1, 6], [0, -0.05, 0]);
        add([6, 3, 0.1], [0, 1.5, -1.5]);
        add([0.1, 3, 6], [-1.5, 1.5, 0]);
        add([0.6, 0.8, 0.6], [-0.9, 0.4, -0.9]);
        add([0.3, 1.4, 0.3], [0.2, 0.7, -0.8]);
        const gtao = GTAO.attach(engine, { radius: 1, slices: 4, steps: 10, depthMips });
        for (let i = 0; i < 3; i++) engine.render({ delta: 1 / 60 });
        await engine.gpu.queue.onSubmittedWorkDone();
        const gpu = engine.gpu,
          width = canvas.width,
          height = canvas.height,
          layout = gpu.createBindGroupLayout({
            entries: [
              { binding: 0, visibility: 4, texture: { sampleType: 'unfilterable-float' } },
              { binding: 1, visibility: 4, buffer: { type: 'storage' } },
            ],
          }),
          pipeline = gpu.createComputePipeline({
            layout: gpu.createPipelineLayout({ bindGroupLayouts: [layout] }),
            compute: {
              module: gpu.createShaderModule({
                code: `@group(0) @binding(0) var ao:texture_2d<f32>;@group(0) @binding(1) var<storage,read_write> out:array<f32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){let s=textureDimensions(ao);if(any(id.xy>=s)){return;}out[id.y*s.x+id.x]=textureLoad(ao,vec2i(id.xy),0).r;}`,
              }),
              entryPoint: 'main',
            },
          }),
          bytes = width * height * 4,
          storage = gpu.createBuffer({ size: bytes, usage: 128 | 4 }),
          readback = gpu.createBuffer({ size: bytes, usage: 1 | 8 }),
          encoder = gpu.createCommandEncoder(),
          pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(
          0,
          gpu.createBindGroup({
            layout,
            entries: [
              { binding: 0, resource: gtao.occlusionView },
              { binding: 1, resource: { buffer: storage } },
            ],
          }),
        );
        pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
        pass.end();
        encoder.copyBufferToBuffer(storage, 0, readback, 0, bytes);
        gpu.queue.submit([encoder.finish()]);
        await readback.mapAsync(1);
        const ao = Array.from(new Float32Array(readback.getMappedRange().slice(0)));
        readback.unmap();
        engine.dispose();
        if (errors.length) throw new Error(errors.join('\n'));
        return ao;
      };
      return { full: await visibility(false), mips: await visibility(true) };
    });
    const { full, mips } = result,
      differences = full.map((v, i) => Math.abs(v - mips[i])).sort((a, b) => a - b),
      mean = differences.reduce((s, d) => s + d, 0) / differences.length,
      p99 = differences[Math.floor(differences.length * 0.99)],
      occlusion = full.reduce((s, v) => s + (1 - v), 0) / full.length,
      occlusionMips = mips.reduce((s, v) => s + (1 - v), 0) / mips.length;
    const measured = { occlusion, occlusionMips, mean, p99 };
    console.log(JSON.stringify(measured));
    assert.ok(occlusion > 0.05, `the corner occludes (${occlusion})`);
    assert.ok(
      Math.abs(occlusionMips - occlusion) < 0.01,
      `the mip chain finds the same occlusion (${occlusionMips} against ${occlusion})`,
    );
    assert.ok(
      mean < 0.01 && p99 < 0.06,
      `visibility within a small difference of the full depth (mean ${mean}, 99th percentile ${p99})`,
    );
  },
);
