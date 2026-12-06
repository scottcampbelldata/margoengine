import test from 'node:test';
import assert from 'node:assert/strict';
import { PbrMaterial } from '@margoengine/core';
import { ScatterInstances, swayTip } from '../dist/index.js';
import { runComputeOnCPU } from '../../webgl2-compat/dist/compute.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { wgsl } from '../../core/src/shaders.ts';

function batch() {
  const vertices = new Float32Array(60);
  vertices[3] = vertices[23] = vertices[43] = 1;
  vertices[20] = vertices[41] = 1;
  for (let i = 0; i < 3; i++) {
    vertices[i * 20 + 6] = 1;
    vertices[i * 20 + 8] = 1;
    vertices[i * 20 + 11] = 1;
    vertices.fill(1, i * 20 + 16, i * 20 + 20);
  }
  return {
    name: 'cedar',
    vertices,
    indices: new Uint32Array([0, 1, 2]),
    transforms: new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 3, 4, 5, 1]),
    material: new PbrMaterial({ color: [0.38, 0.28, 0.2], roughness: 0.85 }),
  };
}

test('fixed PBR scatter uploads once, uses flat transforms and indirect draws in all four shadow cascades', () => {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.1, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  let generated = 0;
  const scatter = new ScatterInstances(() => {
    generated++;
    return [batch()];
  });
  h.engine.use(scatter);
  h.frame();
  const created = { ...h.counts },
    array = scatter.batches;
  for (let i = 0; i < 600; i++) h.frame();
  assert.equal(generated, 1);
  assert.equal(h.counts.buffers, created.buffers);
  assert.equal(h.counts.groups, created.groups);
  assert.equal(scatter.batches, array);
  const frame = new Float32Array(h.resources.find((r) => r.size === 144 && r.usage === 72).data);
  assert.deepEqual([...frame.subarray(28, 32)], [1, 1, 1, 0]);
  h.engine.lighting.ambient = new Float32Array([2, 0.5, 0]);
  h.engine.frameGraph.execute(h.context);
  assert.deepEqual([...frame.subarray(28, 32)], [2, 0.5, 0, 0]);
  delete h.engine.lighting.ambient;
  h.engine.frameGraph.execute(h.context);
  assert.deepEqual([...frame.subarray(28, 32)], [1, 1, 1, 0]);
  assert.deepEqual(scatter.batches, [{ name: 'cedar', vertices: 3, indices: 3, instances: 1 }]);
  const instance = h.resources.find((r) => r.size === 144 && r.usage === 40),
    values = new Float32Array(instance.data);
  assert.deepEqual(Array.from(values.subarray(12, 16)), [3, 4, 5, 1]);
  assert.equal(values[20], Math.fround(0.85));
  assert.equal(values[23], -1, 'Fixed instances must not inherit a core mesh ID');
  const pass = h.context.encoder.beginRenderPass({}),
    indirect = h.counts.indirect;
  for (let cascade = 0; cascade < 4; cascade++)
    scatter.drawShadow({ context: h.context, pass, matrix: h.context.camera.matrix, cascade });
  assert.equal(h.counts.indirect - indirect, 4);
  scatter.onDeviceRestored(h.engine);
  assert.equal(generated, 2);
  h.frame();
  scatter.dispose();
  assert.ok(h.resources.every((r) => r.destroyed));
});

test('fixed PBR scatter applies alpha occlusion only to ambient lighting and preserves albedo and direct shadows', () => {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = wgsl.replace('let linear=direct*', 'let linear=direct*0.75*');
  h.context.bindings = [{ binding: 1, resource: { buffer: {} } }];
  const b = batch();
  b.vertices[19] = 0.25;
  const scatter = new ScatterInstances(() => [b]);
  h.engine.use(scatter);
  h.engine.frameGraph.execute(h.context);
  const render = h.pipelines.find((p) => p.fragment),
    code = render.vertex.module.code;
  assert.match(code, /@location\(8\) vertexColor:vec4f/);
  assert.match(code, /o.color=i.color.rgb\*i.vertexColor.rgb;/);
  assert.match(code, /let linear=direct\*0\.75\*/);
  assert.match(code, /i.color\*\(1.0-i.material.y\)\*i.occlusion\*frame.radiance.w/);
  assert.deepEqual(render.vertex.buffers[0].attributes[2], { shaderLocation: 8, offset: 64, format: 'float32x4' });
  const vertex = h.resources.find((r) => r.size === 240);
  assert.deepEqual(Array.from(new Float32Array(vertex.data).subarray(16, 20)), [1, 1, 1, 0.25]);
  assert.ok(h.groups.some((g) => g.entries.some((e) => e.resource === h.context.bindings[0].resource)));
  const created = { ...h.counts };
  for (let i = 0; i < 600; i++) h.engine.frameGraph.execute(h.context);
  assert.equal(h.counts.buffers, created.buffers);
  assert.equal(h.counts.groups, created.groups);
  scatter.dispose();
});

test('foliage translucency adds wrapped back-light only when a batch asks for it', () => {
  const build = (batches) => {
    const h = optionalGPU();
    h.engine.lighting = {
      direction: new Float32Array([-1, 0.13, 0, 1]),
      radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
    };
    h.context.shader = wgsl.replace('let linear=direct*', 'let linear=direct*0.5*');
    const scatter = new ScatterInstances(() => batches);
    h.engine.use(scatter);
    h.engine.frameGraph.execute(h.context);
    const render = h.pipelines.find((p) => p.fragment),
      uploads = h.resources.filter((r) => !r.destroyed && r.size === 144 && r.usage === 40);
    return { h, scatter, render, code: render.vertex.module.code, uploads };
  };
  const plain = build([batch()]);
  assert.match(plain.code, /@location\(9\) emissive:vec3f/);
  assert.doesNotMatch(plain.code, /foliageTranslucency|translucency/, 'no translucent batch: shader as before');
  assert.equal(plain.render.vertex.buffers[1].attributes.find((a) => a.shaderLocation === 9).format, 'float32x3');
  assert.equal(new Float32Array(plain.uploads[0].data)[27], 0);
  plain.scatter.dispose();
  const leaves = batch();
  leaves.translucency = 0.8;
  const lit = build([batch(), leaves]);
  assert.match(lit.code, /@location\(9\) emissive:vec4f/);
  assert.match(lit.code, /@location\(6\) @interpolate\(flat\) translucency:f32/);
  assert.match(lit.code, /o\.emissive=i\.emissive\.rgb\*frame\.windTime\.y;o\.translucency=i\.emissive\.w;/);
  assert.match(
    lit.code,
    /let direct=foliageTranslucency\(n,v,l,i\.occlusion,i\.translucency\)\*i\.color\+/,
    'part of the direct light, so what scales it (the sun shadows) scales the light through the leaf',
  );
  assert.match(lit.code, /let linear=direct\*0\.5\*[^;]+\+i\.emissive;/);
  assert.equal(lit.render.vertex.buffers[1].attributes.find((a) => a.shaderLocation === 9).format, 'float32x4');
  assert.equal(lit.render.vertex.buffers[1].arrayStride, 144, 'packed into the unused emissive.w slot');
  assert.deepEqual(
    lit.uploads.map((u) => new Float32Array(u.data)[27]),
    [0, Math.fround(0.8)],
  );
  lit.scatter.onDeviceRestored(lit.h.engine);
  lit.h.engine.frameGraph.execute(lit.h.context);
  assert.match(lit.h.pipelines.at(-1).vertex.module.code, /foliageTranslucency/, 'restored with the same shader');
  lit.scatter.dispose();
  for (const translucency of [-0.1, 1.5, NaN]) {
    const h = optionalGPU(),
      bad = batch();
    bad.translucency = translucency;
    assert.throws(() => h.engine.use(new ScatterInstances(() => [bad])), {
      name: 'RangeError',
      message: /translucency must be from 0 to 1/,
    });
    assert.ok(h.resources.every((r) => r.destroyed));
  }
});

test('fixed scatter rejects malformed geometry/transforms and rolls back partial GPU uploads', () => {
  for (const mutate of [
    (b) => (b.vertices[0] = NaN),
    (b) => (b.indices[2] = 3),
    (b) => (b.transforms[15] = 0),
    (b) => (b.transforms[0] = 0),
    (b) => (b.transforms = new Float32Array(17)),
    (b) => (b.emissive = [-1, 0, 0]),
    (b) => (b.emissive = [NaN, 0, 0]),
    (b) => (b.emissive = [1, , 0]),
    (b) => (b.emissive = [1, 2]),
    (b) => (b.emissive = [1e40, 0, 0]),
  ]) {
    const h = optionalGPU(),
      bad = batch();
    mutate(bad);
    assert.throws(() => h.engine.use(new ScatterInstances(() => [batch(), bad])), /batch|transforms|emission/);
    assert.ok(h.resources.every((r) => r.destroyed));
  }
});

test('HDR batch emission survives occlusion, direct shadows and device restoration', () => {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([0, 1, 0, 0.6]),
    radiance: new Float32Array([0.25, 0.45, 0.75, 0.09]),
  };
  h.context.shader = wgsl.replace('let linear=direct*', 'let linear=direct*0.25*');
  const b = batch();
  b.emissive = [3, 2.16, 0.9];
  b.vertices.fill(0.2, 16, 19);
  const scatter = new ScatterInstances(() => [b, batch()]);
  h.engine.use(scatter);
  h.engine.frameGraph.execute(h.context);
  const uploads = () => h.resources.filter((r) => !r.destroyed && r.size === 144 && r.usage === 40);
  assert.deepEqual(Array.from(new Float32Array(uploads()[0].data).subarray(24, 27)), b.emissive.map(Math.fround));
  assert.deepEqual(Array.from(new Float32Array(uploads()[1].data).subarray(24, 27)), [0, 0, 0]);
  const render = h.pipelines.find((p) => p.fragment),
    code = render.vertex.module.code;
  assert.match(code, /let linear=direct\*0\.25\*[^;]+\+i.emissive;/);
  assert.match(code, /o.emissive=i.emissive/);
  assert.match(code, /@location\(4\) emissive:vec3f/);
  assert.equal(render.vertex.buffers[1].arrayStride, 144);
  scatter.onDeviceRestored(h.engine);
  assert.deepEqual(Array.from(new Float32Array(uploads()[0].data).subarray(24, 27)), b.emissive.map(Math.fround));
  scatter.dispose();
  assert.ok(h.resources.every((r) => r.destroyed));
});

test('emission fades each render without replacing batch data and survives restoration', () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0.1]) };
  let generated = 0,
    scale = 0,
    sampled = 0;
  const b = batch();
  b.emissive = [3, 2.16, 0.9];
  const scatter = new ScatterInstances(() => {
    generated++;
    return [b];
  });
  h.engine.use(scatter);
  const render = () => {
    h.context.shader = wgsl;
    h.context.bindings = [];
    h.engine.frameGraph.execute(h.context);
  };
  const uniform = () => h.resources.find((r) => !r.destroyed && r.size === 144 && r.usage === 72);
  render();
  assert.equal(new Float32Array(uniform().data)[33], 1);
  scatter.emissiveIntensity = () => {
    sampled++;
    return scale;
  };
  const created = { ...h.counts };
  for (scale of [0, 0.5, 1]) {
    render();
    assert.equal(new Float32Array(uniform().data)[33], scale);
  }
  assert.equal(sampled, 3);
  assert.equal(generated, 1);
  assert.equal(h.counts.buffers, created.buffers);
  assert.equal(h.counts.groups, created.groups);
  assert.deepEqual(
    Array.from(new Float32Array(h.resources.find((r) => r.size === 144 && r.usage === 40).data).subarray(24, 27)),
    b.emissive.map(Math.fround),
  );
  assert.match(h.pipelines.find((p) => p.fragment).vertex.module.code, /o.emissive=i.emissive\*frame.windTime.y/);
  scale = 0.25;
  scatter.onDeviceRestored(h.engine);
  render();
  assert.equal(generated, 2);
  assert.equal(new Float32Array(uniform().data)[33], scale);
  for (const invalid of [-1, NaN, Infinity, 1e40, '1'])
    for (const value of [invalid, () => invalid]) {
      scatter.emissiveIntensity = value;
      assert.throws(render, /emissive intensity/);
    }
  scatter.dispose();
  assert.ok(h.resources.every((r) => r.destroyed));
});

// Evaluate the fixed-instance render shader on the compatibility layer's CPU tier, without a browser or graphics device.
function windSamples({ top, stiffness, time, detail, position, axis }) {
  const harness = optionalGPU();
  harness.engine.lighting = {
    direction: new Float32Array([0, 1, 0, 1]),
    radiance: new Float32Array([1, 1, 1, 0.1]),
  };
  const instance = batch();
  instance.wind = [1, 0, 1];
  instance.windDetail = detail;
  instance.sway = { height: top, stiffness };
  const scatter = new ScatterInstances(() => [instance]);
  harness.context.shader = wgsl;
  harness.engine.use(scatter);
  harness.frame();
  const shader = harness.pipelines
    .filter((pipeline) => pipeline.fragment)
    .map((pipeline) => pipeline.vertex.module.code)
    .find((code) => code.includes('fn windDetailNormal('));
  scatter.dispose();
  const functions = /fn windSway\([\s\S]+?fn windDetailNormal\([\s\S]+?\n}/.exec(shader)?.[0];
  assert.ok(functions, 'the lit vertex shader supplies its actual wind functions');
  const delta = 0.001;
  const step = [0, 0, 0];
  step[axis] = delta;
  const out = new Float32Array(24);
  runComputeOnCPU({
    source:
      functions +
      `
      @group(0) @binding(0) var<storage, read_write> out: array<vec4f, 6>;
      fn probe(i: u32, point: vec3f) {
        let wind = vec4f(1, 0, 1, ${time});
        let sway = vec4f(${top}, ${1.2 / stiffness}, ${time}, 1);
        let deformation = windDeformation(point, vec3f(0), wind, ${detail}, sway);
        let moved = point + vec3f(deformation.offset.x, -deformation.drop.x, deformation.offset.y);
        let normal = windDetailNormal(vec3f(1, 0, 0), deformation, wind);
        out[2u * i] = vec4f(moved, windTip(sway.x, sway.y));
        out[2u * i + 1u] = vec4f(normal, 0);
      }
      @compute @workgroup_size(1) fn main() {
        let point = vec3f(${position.join(', ')});
        let step = vec3f(${step.join(', ')});
        probe(0u, point);
        probe(1u, point - step);
        probe(2u, point + step);
      }`,
    workgroups: [1],
    buffers: new Map([['0:0', out]]),
    workBudget: 32,
  });
  return {
    position: out.slice(0, 3),
    maximumTip: out[3],
    normal: out.slice(4, 7),
    tangent: out.slice(16, 19).map((higher, i) => (higher - out[8 + i]) / (2 * delta)),
  };
}

test('rooted wind keeps a flexible plant upright in its own deformed coordinate order', () => {
  const top = Math.sqrt(12);
  const result = windSamples({ top, stiffness: 0.1, time: 6.47, detail: 0, position: [0, 0.99 * top, 0], axis: 1 });
  assert.ok(result.tangent[1] >= 0.49, `height derivative ${result.tangent[1]}`);
  assert.ok(result.tangent[0] < -0.9, 'the upper plant still bends with the gust');
  assert.ok(Math.abs(result.normal[0] * result.tangent[0] + result.normal[1] * result.tangent[1]) < 0.002);
  assert.ok(Math.abs(result.maximumTip - swayTip(top, 0.1)) < 1e-6, 'CPU and shader use the same tip envelope');
  assert.equal(swayTip(Number.MAX_VALUE), 1.2, 'the height formula remains finite at large inputs');
});

test('branch flutter keeps its horizontal coordinate order and legacy default motion', () => {
  const options = { top: 10, time: 0, detail: 1, position: [4.1, 9, 0], axis: 0 };
  const flexible = windSamples({ ...options, stiffness: 0.1 });
  assert.ok(flexible.tangent[0] >= 0.24, `along-wind derivative ${flexible.tangent[0]}`);
  assert.ok(flexible.normal[0] > 0, 'the inverse-transpose normal stays on the visible side');
  assert.ok(Math.abs(flexible.normal[0] * flexible.tangent[0] - 1) < 0.002);
  assert.ok(Math.abs(flexible.position[0] - options.position[0]) > 0.01, 'the branch still flutters');

  const standard = windSamples({ ...options, stiffness: 1 });
  const radius = options.position[0];
  const phase = 0.7 * radius;
  const wave = 0.7 * Math.sin(phase) + 0.3 * Math.sin(1.37 * phase);
  const originalTip = 100 / (11 + 100 / 1.2);
  const originalOffset = originalTip * 0.5 * 0.9 * ((radius * radius) / (1 + radius * radius)) * wave;
  assert.ok(Math.abs(standard.position[0] - (radius + originalOffset)) < 1e-6, 'default stiffness has the same pose');
});

test('wind uploads a single clock to the color pass and every shadow cascade, with bounded validation', () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0.1]) };
  const b = batch();
  b.wind = [1, 0.35, 0.1];
  b.windDetail = 1;
  const scatter = new ScatterInstances(() => [b]);
  h.engine.use(scatter);
  h.frame();
  const instance = h.resources.find((r) => r.size === 144 && r.usage === 40);
  assert.deepEqual(
    Array.from(new Float32Array(instance.data).subarray(28, 31)),
    [1 / Math.hypot(1, 0.35), 0.35 / Math.hypot(1, 0.35), 0.1].map(Math.fround),
  );
  assert.equal(new Float32Array(instance.data)[31], 1);
  h.context.shader = wgsl;
  h.engine.frameGraph.execute(h.context);
  for (const pipeline of [h.pipelines[0], h.pipelines.at(-1)])
    assert.match(pipeline.vertex.module.code, /windDeformation\(p.xyz,i.(?:d|m3).xyz/);
  const uniform = h.resources.find((r) => r.size === 144 && r.usage === 72),
    time = new Float32Array(uniform.data)[32];
  assert.ok(time > 0);
  const pass = h.context.encoder.beginRenderPass({});
  for (let cascade = 0; cascade < 4; cascade++)
    scatter.drawShadow({ context: h.context, pass, matrix: h.context.camera.matrix, cascade });
  for (const shadow of h.resources.filter((r) => r.size === 80)) assert.equal(new Float32Array(shadow.data)[16], time);
  for (const delta of [-1, NaN, Infinity]) assert.throws(() => scatter.onPreUpdate(delta), /delta/);
  scatter.dispose();
  for (const wind of [
    [0, 0, 0.1],
    [1, 0, -1],
    [1, 0, 1.1],
    [1, 0, NaN],
    [1e40, 0, 0.1],
    [1e-50, 0, 0.1],
  ]) {
    const bad = batch();
    bad.wind = wind;
    assert.throws(() => new ScatterInstances(() => [bad]).setup(h.engine), /wind/);
  }
  for (const detail of [-1, 1.1, NaN, Infinity]) {
    const bad = batch();
    bad.wind = [1, 0, 0.1];
    bad.windDetail = detail;
    assert.throws(() => new ScatterInstances(() => [bad]).setup(h.engine), /wind detail/);
  }
  const bad = batch();
  bad.windDetail = 1;
  assert.throws(() => new ScatterInstances(() => [bad]).setup(h.engine), /wind detail/);
});

// 968c88bec, 91344b918: a varying at a fixed location collided with the one a patch had already added to core's Output
// (terrain's mesh id): invalid WGSL, then 'World unavailable' on the island.
test('lit instances take the first free varying locations after what a patch added to Output', () => {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = wgsl
    .replace('let linear=direct*', 'let linear=direct*0.5*')
    .replace(/struct Output \{[^}]+\}/, (s) => s.replace('}', ',@location(4) @interpolate(flat) terrainId:f32 }'));
  const leaves = batch();
  leaves.translucency = 0.8;
  const scatter = new ScatterInstances(() => [batch(), leaves]);
  h.engine.use(scatter);
  h.engine.frameGraph.execute(h.context);
  const code = h.pipelines.find((p) => p.fragment).vertex.module.code,
    output = /struct Output \{[^}]+\}/.exec(code)[0],
    locations = [...output.matchAll(/@location\((\d+)\)/g)].map((m) => Number(m[1]));
  assert.match(output, /terrainId/);
  assert.match(output, /@location\(5\) emissive:vec3f/);
  assert.equal(new Set(locations).size, locations.length, `each varying once: ${locations}`);
  scatter.dispose();
});
