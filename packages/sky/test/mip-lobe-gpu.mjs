// Real-GPU proof in Node that each mip of Sky's light map blurs as far as the GGX lobe it stands for (KB-SKY-MIPLOBE1):
//   node scripts/run-with-timeout.mjs --max=5 -- node packages/sky/test/mip-lobe-gpu.mjs
// The light map's prefilter (src/prefilter.ts) runs over a 64 x 32 map of one lit texel. Each level's response to that
// texel, read back, is the kernel a reflection of roughness level / 3 reads through skyRadiance; its RMS angle about the
// lit direction must match the RMS angle of the GGX split-sum lobe (n = v = r, weight D(r . h) (r . l)) of that roughness,
// integrated here on a fine grid of the sphere. Box-filtered mips gave 7.6, 15.7 and 31.7 degrees against 18.9, 39.2 and
// 49.1. MARGO_NODE_GPU=<adapter name> picks an adapter.
import assert from 'node:assert/strict';
import { create, globals } from 'webgpu';
import { prefilter } from '../src/prefilter.ts';

Object.assign(globalThis, globals);
const gpu = create(process.env.MARGO_NODE_GPU ? [`adapter=${process.env.MARGO_NODE_GPU}`] : []);
const adapter = await gpu.requestAdapter();
assert.ok(adapter, 'a GPU adapter');
const device = await adapter.requestDevice();

const dir = (u, v) => {
  const phi = (u - 0.5) * 2 * Math.PI,
    theta = v * Math.PI;
  return [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
};
const angle = (a, b) => Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
// The GGX lobe's RMS angle about r on a 2,000 x 4,000 grid of the sphere.
function lobe(rough) {
  const a2 = rough ** 4;
  let w = 0,
    m = 0;
  for (let i = 0; i < 2000; i++) {
    const t = ((i + 0.5) / 2000) * Math.PI,
      rl = Math.cos(t);
    if (rl <= 0) break;
    const d = (0.5 + 0.5 * rl) * (a2 - 1) + 1,
      ww = (a2 / (d * d)) * rl * Math.sin(t);
    w += ww;
    m += ww * t * t;
  }
  return Math.sqrt(m / w);
}

const map = device.createTexture({
  size: [64, 32],
  format: 'rgba16float',
  mipLevelCount: 4,
  usage:
    GPUTextureUsage.TEXTURE_BINDING |
    GPUTextureUsage.STORAGE_BINDING |
    GPUTextureUsage.COPY_DST |
    GPUTextureUsage.COPY_SRC,
});
// One lit texel at (32, 15), next to the equator. float16 1.0 = 0x3c00.
const top = new Uint16Array(64 * 32 * 4);
top[(15 * 64 + 32) * 4] = 0x3c00;
device.queue.writeTexture({ texture: map }, top, { bytesPerRow: 64 * 8 }, [64, 32]);
const pipeline = device.createComputePipeline({
  layout: 'auto',
  compute: { module: device.createShaderModule({ code: prefilter }), entryPoint: 'main' },
});
const encoder = device.createCommandEncoder(),
  pass = encoder.beginComputePass();
pass.setPipeline(pipeline);
const sizes = [null, [32, 16], [16, 8], [8, 4]],
  reads = [];
for (let i = 1; i <= 3; i++) {
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: map.createView({ baseMipLevel: 0, mipLevelCount: 1 }) },
        { binding: 1, resource: map.createView({ baseMipLevel: i, mipLevelCount: 1 }) },
      ],
    }),
  );
  pass.dispatchWorkgroups(Math.ceil(sizes[i][0] / 8), Math.ceil(sizes[i][1] / 4));
}
pass.end();
for (let i = 1; i <= 3; i++) {
  const buffer = device.createBuffer({
    size: 256 * sizes[i][1],
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  encoder.copyTextureToBuffer({ texture: map, mipLevel: i }, { buffer, bytesPerRow: 256 }, sizes[i]);
  reads.push(buffer);
}
device.queue.submit([encoder.finish()]);
const half = (h) => {
  const e = (h >> 10) & 31,
    f = h & 1023;
  return e === 0 ? f * 2 ** -24 : (1 + f / 1024) * 2 ** (e - 15);
};
const lit = dir(32.5 / 64, 15.5 / 32);
for (let i = 1; i <= 3; i++) {
  const [w, h] = sizes[i],
    buffer = reads[i - 1];
  await buffer.mapAsync(GPUMapMode.READ);
  const data = new Uint16Array(buffer.getMappedRange());
  // The kernel: texel x's response to the lit texel, by solid angle about each texel's own direction. The response is
  // weight(r, l) / sum of weights at r, so weighting it by the texel's solid angle gives the lobe as a distribution of r.
  let sum = 0,
    second = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const value = half(data[y * 128 + x * 4]) * Math.sin(((y + 0.5) / h) * Math.PI),
        t = angle(dir((x + 0.5) / w, (y + 0.5) / h), lit);
      sum += value;
      second += value * t * t;
    }
  buffer.unmap();
  const measured = Math.sqrt(second / sum) * (180 / Math.PI),
    expected = lobe(i / 3) * (180 / Math.PI);
  console.log(
    `level ${i} (roughness ${(i / 3).toFixed(3)}): kernel ${measured.toFixed(1)} deg RMS, GGX lobe ${expected.toFixed(1)}`,
  );
  assert.ok(
    Math.abs(measured / expected - 1) < 0.15,
    `level ${i} blurs as its lobe (${measured.toFixed(1)} vs ${expected.toFixed(1)} deg)`,
  );
}
device.destroy();
console.log('mip-lobe-gpu: every level blurs as far as its GGX lobe');
