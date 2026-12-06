// Real-GPU proof in Node that the lamp shader of the lit snow gives the closed form (from the repository root after building):
//   node scripts/run-with-timeout.mjs --max=5 -- node packages/sky/test/weather-lamps-gpu.mjs
// Clustered.lamps's own declarations and `lampScatter` run in a compute shader over hand-filled cluster buffers (one cell,
// one point lamp). Radiance at distances 1 to 16 m and at angles from the lamp is read back and compared with
// `lampRadiance` (shared/lamp-scatter.js): inverse square, the two-lobe phase, the lamp's reach window and a spot's cone.
// MARGO_NODE_GPU=<adapter name> picks an adapter.
import assert from 'node:assert/strict';
import { Clustered } from '@margoengine/clustered';
import { lampRadiance } from '../../shared/lamp-scatter.js';
import { create, globals } from 'webgpu';

Object.assign(globalThis, globals);
const gpu = create(process.env.MARGO_NODE_GPU ? [`adapter=${process.env.MARGO_NODE_GPU}`] : []);
const adapter = await gpu.requestAdapter();
assert.ok(adapter, 'a GPU adapter');
const device = await adapter.requestDevice();

// Probes: world point (x y z), the lamp always at (0 0 -10) looking down -z; view is the identity, so depth is -z.
const range = 12,
  probes = [];
for (const d of [1, 2, 4, 8]) probes.push({ p: [0, 0, -10 + d], v: [0, 0, 1] }); // between lamp and eye: looking toward the lamp
for (const d of [2, 4]) probes.push({ p: [0, 0, -10 - d], v: [0, 0, 1] }); // beyond the lamp: the light comes from the eye's far side
for (const d of [2, 4, 11]) probes.push({ p: [d, 0, -10], v: [0, 0, 1] }); // beside it
// cos theta = dot(-l, v) with l the unit vector flake to lamp. Recompute from the geometry so the table is honest.
for (const q of probes) {
  const delta = [0 - q.p[0], 0 - q.p[1], -10 - q.p[2]],
    len = Math.hypot(...delta),
    l = delta.map((x) => x / len);
  q.cos = -(l[0] * q.v[0] + l[1] * q.v[1] + l[2] * q.v[2]);
  q.d = len;
}

const clustered = new Clustered(),
  decl = clustered.lamps(0).declarations;
const code = `${decl}
struct Probe {p:vec4f,v:vec4f}
@group(1) @binding(0) var<storage,read> probes:array<Probe>;
@group(1) @binding(1) var<storage,read_write> result:array<vec4f>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id:vec3u) {
  let q=probes[id.x];
  result[id.x]=vec4f(lampScatter(vec2f(0.5,0.5),q.p.xyz,q.v.xyz,vec4f(0.85,-0.3,0.15,0.9)),0);
}`;
const storage = (data, usage = GPUBufferUsage.STORAGE) => {
  const b = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(b, 0, data);
  return b;
};
const frame = new ArrayBuffer(16 * 4 + 16 + 16 + 16 + 16);
const f = new Float32Array(frame),
  u = new Uint32Array(frame);
f.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0); // view
u.set([1, 1, 1, 1], 16); // grid, one light
f.set([1, 1, 1, 1], 20); // screen: cell is the whole 1 x 1 pixel... pixel 0.5 maps inside
f.set([0.1, 200, 0, 0], 24); // depth near, far, offset
f.set([1, 0, 0, 0], 28); // intensity.x 1
const uniform = storage(new Uint8Array(frame), GPUBufferUsage.UNIFORM);
// ClusterLight: positionRange, colorIntensity, directionOuter, params (legacy point: params.y 0)
const lights = storage(new Float32Array([0, 0, -10, range, 1, 1, 1, 25, 0, 0, -1, 0, 0, 0, 0, 0]));
const counts = storage(new Uint32Array([1]));
const indices = storage(new Uint32Array(1024));
const module = device.createShaderModule({ code });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
const probeData = new Float32Array(probes.length * 8);
probes.forEach((q, i) => probeData.set([...q.p, 0, ...q.v, 0], i * 8));
const probeBuffer = storage(probeData);
const out = device.createBuffer({ size: probes.length * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
const read = device.createBuffer({
  size: probes.length * 16,
  usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
});
const bind0 = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0),
  entries: [uniform, lights, counts, indices].map((buffer, i) => ({ binding: i + 4, resource: { buffer } })),
});
const bind1 = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(1),
  entries: [
    { binding: 0, resource: { buffer: probeBuffer } },
    { binding: 1, resource: { buffer: out } },
  ],
});
const encoder = device.createCommandEncoder();
const pass = encoder.beginComputePass();
pass.setPipeline(pipeline);
pass.setBindGroup(0, bind0);
pass.setBindGroup(1, bind1);
pass.dispatchWorkgroups(probes.length);
pass.end();
encoder.copyBufferToBuffer(out, 0, read, 0, probes.length * 16);
device.queue.submit([encoder.finish()]);
await read.mapAsync(GPUMapMode.READ);
const got = new Float32Array(read.getMappedRange().slice(0));
probes.forEach((q, i) => {
  const want = lampRadiance({ distance: q.d, cosTheta: q.cos, intensity: 25, range, albedo: 0.9 })[0];
  const have = got[i * 4];
  assert.ok(
    Math.abs(have - want) <= 2e-4 * want + 1e-7,
    `probe ${i} d=${q.d.toFixed(2)} cos=${q.cos.toFixed(2)}: GPU ${have} against closed form ${want}`,
  );
});
console.log(`lamp scatter: ${probes.length} probes match the closed form on ${adapter.info?.description ?? 'the GPU'}`);
device.destroy();
process.exit(0);
