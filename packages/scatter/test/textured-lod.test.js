// KB-SCATTER-TEXTUREDLOD1: TexturedScatter's distance LOD on a recording device. Near copies keep stable instance
// slots and fade by their band; every copy has an imposter quad that collapses while it is whole; the near and far
// masks call one band function on the same placement rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Imposter } from '@margoengine/lod';
import { TexturedScatter } from '../dist/textured.js';
import { PBRInstances } from '@margoengine/gltf/pbr-instancing';
import { parseGLTF } from '../../gltf/dist/model-entry.js';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { animatedTriangle } from '../../../tests/support/gltf-pbr-fixture.js';
import { checkWGSL } from '../../webgl2-compat/dist/wgsl.js';
import { wgsl } from '../../core/src/shaders.ts';
import { pbrShader } from '../../gltf/src/shader.ts';
import { instancedShader } from '../../gltf/src/instanced-shader.ts';
import { lodBand, bandEnd, distanceBand, lodBandCode } from '../src/textured-cells.ts';
import { pixelFootprint } from '../src/pose.ts';

globalThis.GPUBufferUsage ??= {
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
};
globalThis.GPUTextureUsage ??= {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
};

const placement = (x, z, s = 1) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, 0, z, 1];
/** A side x side grid of copies 2 m apart, scale 1 (every third 1.5). */
const grid = (side) =>
  new Float32Array(
    Array.from({ length: side * side }, (_, k) =>
      placement((k % side) * 2, Math.floor(k / side) * 2, k % 3 ? 1 : 1.5),
    ).flat(),
  );

async function fixture() {
  const gpu = mockGPU(),
    store = await TransformStore.create(64);
  const engine = new Engine(
    { width: 256, height: 256, clientWidth: 256, clientHeight: 256 },
    store,
    { backend: 'webgpu', gpu: gpu.device, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 0, 8], target: [0, 0, 0] },
    null,
  );
  const { doc, buffers } = animatedTriangle();
  delete doc.skins;
  delete doc.animations;
  delete doc.nodes[0].skin;
  delete doc.meshes[0].primitives[0].targets;
  delete doc.meshes[0].weights;
  doc.nodes = [{ mesh: 0 }];
  doc.materials[0].alphaMode = 'MASK';
  const model = parseGLTF(engine, doc, buffers);
  const frames = 4,
    frameSize = 16,
    size = frames * frameSize;
  const imposter = Imposter.fromData(engine, {
    frames,
    frameSize,
    center: [0, 0.5, 0],
    radius: 1,
    shading: 'gltf',
    color: new Uint8Array(size * size * 4),
    normal: new Uint16Array(size * size * 4),
  });
  return { engine, model, gpu, imposter };
}

/** A pass context for the main view: a perspective camera at `eye` looking down -z, 256 rows tall. */
function context(engine, eye) {
  const f = 1 / Math.tan(0.4),
    matrix = new Float32Array([f, 0, 0, 0, 0, f, 0, 0, 0, 0, 0, -1, -eye[0] * f, -eye[1] * f, 0.1, eye[2]]);
  const draws = [];
  const pass = {
    setPipeline() {},
    setBindGroup() {},
    setViewport() {},
    setScissorRect() {},
    draw: (vertices, instances) => draws.push([vertices, instances]),
    drawIndirect: () => draws.push(['indirect']),
    end() {},
  };
  return {
    draws,
    c: {
      backend: 'webgpu',
      device: engine.gpu,
      camera: { position: eye, matrix },
      width: 256,
      height: 256,
      format: 'rgba8unorm',
      shader: wgsl,
      bindings: [],
      descriptor: { depthStencil: { format: 'depth32float' }, multisample: { count: 1 } },
      color: {},
      depth: {},
      encoder: { beginRenderPass: () => pass, copyBufferToBuffer() {} },
    },
  };
}

const passesOf = (scatter) => {
  const passes = [];
  scatter.registerPasses({ add: (p) => passes.push(p) });
  return passes;
};
const loaded = async (scatter) => {
  for (let k = 0; k < 100 && !scatter.lod; k++) await new Promise((r) => setImmediate(r));
  assert.ok(scatter.lod, 'the LOD chunk loaded');
};

test('the near fade, the far rows strip (gltf-shaded, with its shadows) and the far caster are valid WGSL on one band function', async () => {
  const { engine, model, imposter } = await fixture();
  const modules = [],
    create = engine.gpu.createShaderModule;
  engine.gpu.createShaderModule = (d) => (modules.push(d.code), create(d));
  const scatter = TexturedScatter.attach(engine, model, grid(20), { lod: { imposter, pixels: 64 } });
  // A shadow-like effect through shadows.add(scatter)'s hook: its direct wrap and binding reach the far strip.
  const shadowBuffer = engine.gpu.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM }),
    removeShadow = scatter.addLighting({
      pbr: (group) => ({
        declarations: `@group(${group}) @binding(0) var<uniform> fakeShadow:vec4f;`,
        direct: (direct) => `(${direct})*fakeShadow.x`,
      }),
      bindings: () => [{ binding: 0, resource: { buffer: shadowBuffer } }],
    });
  assert.throws(() => scatter.addLighting({}), TypeError);
  await loaded(scatter);
  const [select, far] = passesOf(scatter),
    { c } = context(engine, [0, 1.5, -2]);
  const groups = [];
  c.encoder = {
    ...c.encoder,
    beginRenderPass: () => ({
      ...context(engine, [0, 0, 0]).c.encoder.beginRenderPass(),
      draw() {},
      setBindGroup: (g) => groups.push(g),
    }),
  };
  select.execute(c);
  far.execute(c);
  assert.deepEqual(groups, [0, 1], 'the strip binds its own group and the effects at group 1');
  scatter.drawShadow({
    context: c,
    pass: context(engine, [0, 0, 0]).c.encoder.beginRenderPass(),
    matrix: new Float32Array(16),
    cascade: 0,
  });
  const strip = modules.find((code) => code.includes('fn scatterRowFade(') && code.includes('fakeShadow')),
    caster = modules.find((code) => code.includes('scatter_rows') && code.includes('lod_cast'));
  assert.ok(strip && caster, 'the far strip and caster pipelines');
  assert.doesNotThrow(() => checkWGSL(strip), 'far rows strip, gltf-shaded');
  assert.ok(!strip.includes('fn margoImposterLit('), "not core's lit shader");
  assert.ok(strip.includes('direct=(direct)*fakeShadow.x;'), 'the effect wraps the direct light');
  assert.ok(strip.includes('if(atlas.grid.z>0.5)'), "lod's gltf shading");
  assert.doesNotThrow(() => checkWGSL(caster), 'far caster');
  const rows = model.primitives[0].instances,
    near = rows.shader(scatter.lod.effect.shader(pbrShader, 2)),
    copies = rows.copies;
  assert.doesNotThrow(() => checkWGSL(near), 'near fade');
  assert.equal(
    rows.shader(pbrShader),
    instancedShader(pbrShader),
    'a pass without the effect keeps the instanced shader',
  );
  assert.ok(near.includes(`scatter_places[scatterN/${copies}u]`), 'slot = instance / copies');
  assert.equal(
    near.split('if(!lodVisible(i.clip.xy,vec2f(i.scatterFade,1.0))){discard;}let s=surface(i,front);').length,
    4,
  );
  assert.ok(near.includes('if(o.scatterFade>=1.0){o.clip=vec4f(2.0,2.0,2.0,1.0);}'), 'copies past the band collapse');
  // Complementary masks on the same row and function: near keeps t < threshold (mode 1), far t >= threshold (mode 2).
  assert.ok(near.includes('scatterBand(scatter_places['));
  assert.ok(strip.includes('scatterBand(ring[id]') && strip.includes('vec2f(scatterRowFade(i.id),2.0)'));
  assert.ok(strip.includes('if(scatterRowFade(id)<=0.0){o.clip=vec4f(2.0,2.0,2.0,1.0);}'), 'whole copies collapse');
  assert.ok(caster.includes('if(scatterBand(ring[id],scatter_rows.eye.xyz,scatter_rows.lod)<=0.0)'));
  removeShadow();
  far.execute(c);
  assert.ok(!modules.at(-1).includes('fakeShadow'), 'a removed effect leaves the strip');
  scatter.dispose();
  imposter.dispose();
  model.dispose();
  engine.dispose();
});

test('near cells keep stable slots, bands match the closed form, the far strip draws every copy, dispose restores', async () => {
  const { engine, model, imposter } = await fixture();
  const lighting = model.lighting.size;
  const matrices = grid(20),
    scatter = TexturedScatter.attach(engine, model, matrices, { lod: { imposter, pixels: 64 } });
  const primitive = model.primitives[0],
    full = primitive.instances;
  assert.equal(full.count, 400);
  assert.deepEqual(scatter.bands(), { near: 400, fade: 0, far: 0 }, 'all whole before the LOD draws');
  await loaded(scatter);
  const [select, far] = passesOf(scatter);
  let eye = [0, 1.5, -2];
  const first = context(engine, eye);
  select.execute(first.c);
  await scatter.ready;
  const lod = scatter.lod,
    rows = primitive.instances;
  assert.notEqual(rows, full, 'near rows drawn in place of every copy');
  assert.equal(model.lighting.size, lighting + 1, 'the fade effect joined the model');
  // Closed form: the band of every copy from the same eye, footprint and radius.
  const footprint = pixelFootprint(first.c.camera.matrix, 256),
    expect = { near: 0, fade: 0, far: 0 };
  for (let k = 0; k < 400; k++) {
    const x = matrices[k * 16 + 12],
      z = matrices[k * 16 + 14],
      s = matrices[k * 16];
    const t = lodBand(Math.hypot(x - eye[0], -eye[1], z - eye[2]), s, lod.radius, footprint, 64, 0.25);
    expect[t <= 0 ? 'near' : t >= 1 ? 'far' : 'fade']++;
  }
  const bands = scatter.bands();
  assert.deepEqual(bands, expect);
  assert.ok(
    bands.near > 0 && bands.far > 0,
    `a split: ${JSON.stringify(bands)} r ${lod.radius} f ${lod.footprint} ${footprint}`,
  );
  assert.ok(rows.count >= bands.near + bands.fade, 'every whole or fading copy has a row');
  assert.ok(rows.count < 400, `fewer rows than copies: ${rows.count}`);
  // Every copy within band end of the eye has a slot.
  for (let k = 0; k < 400; k++) {
    const x = matrices[k * 16 + 12],
      z = matrices[k * 16 + 14];
    const d = Math.hypot(x - eye[0], -eye[1], z - eye[2]);
    if (d < bandEnd(matrices[k * 16], lod.radius, footprint, 64, 0.25))
      assert.ok(lod.slots.slotOf[k] >= 0, `copy ${k}`);
  }
  // The far strip: one four-vertex quad per copy, lit by the scene's shader.
  far.execute(first.c);
  assert.deepEqual(first.draws, [[4, 400]]);
  // Move along the grid: the set changes, a copy that stays near keeps its slot.
  const keep = lod.slots.copyAt[0],
    slot = lod.slots.slotOf[keep];
  eye = [6, 1.5, -2];
  select.execute(context(engine, eye).c);
  assert.equal(lod.slots.slotOf[keep], slot, 'a copy that stays near keeps its slot');
  assert.notDeepEqual(scatter.bands(), bands);
  // A moved copy changes band: copy 0 sent far away is no longer near.
  scatter.setMatrixAt(keep, placement(500, 500));
  select.execute(context(engine, eye).c);
  assert.equal(lod.slots.slotOf[keep], -1);
  assert.ok(lod.bandOf(keep) >= 1);
  scatter.dispose();
  assert.equal(primitive.instances, undefined, 'the model gets its own instances back');
  assert.equal(model.lighting.size, lighting, 'the fade effect left the model');
  imposter.dispose();
  model.dispose();
  engine.dispose();
});

test('distance: [start, end] bands copies by world distance in place of their size on screen', async () => {
  const { engine, model, imposter } = await fixture();
  const matrices = grid(20),
    scatter = TexturedScatter.attach(engine, model, matrices, { lod: { imposter, distance: [4, 8] } });
  await loaded(scatter);
  const [select] = passesOf(scatter),
    eye = [0, 1.5, -2];
  select.execute(context(engine, eye).c);
  await scatter.ready;
  const lod = scatter.lod,
    expect = { near: 0, fade: 0, far: 0 };
  for (let k = 0; k < 400; k++) {
    const d = Math.hypot(matrices[k * 16 + 12] - eye[0], -eye[1], matrices[k * 16 + 14] - eye[2]),
      t = distanceBand(d, 4, 8);
    expect[t <= 0 ? 'near' : t >= 1 ? 'far' : 'fade']++;
    if (d < 8) assert.ok(lod.slots.slotOf[k] >= 0, `copy ${k} within 8 m has a row`);
  }
  assert.deepEqual(scatter.bands(), expect);
  assert.ok(expect.near > 0 && expect.fade > 0 && expect.far > 0, JSON.stringify(expect));
  assert.deepEqual([...lod.values.subarray(20, 24)], [-1, 4, 8, 0], 'the band uniform picks the distance band');
  scatter.dispose();
  // The WGSL twin reads the same band from that uniform.
  assert.ok(lodBandCode.includes('if(lod.x<0.0){return clamp((distance-lod.y)/(lod.z-lod.y),0.0,1.0);}'));
  assert.doesNotThrow(() => checkWGSL(lodBandCode));
  for (const distance of [[8, 4], [-1, 2], [1, Infinity], [3]]) {
    const bad = TexturedScatter.attach(engine, model, grid(20), { lod: { imposter, distance } });
    await assert.rejects(bad.ready, RangeError, JSON.stringify(distance));
    bad.dispose();
  }
  const both = TexturedScatter.attach(engine, model, grid(20), { lod: { imposter, distance: [4, 8], pixels: 64 } });
  await assert.rejects(both.ready, /not both/);
  both.dispose();
  imposter.dispose();
  model.dispose();
  engine.dispose();
});

test('lod: false and fewer copies than minCount draw every copy whole', async () => {
  const { engine, model, imposter } = await fixture();
  const off = TexturedScatter.attach(engine, model, grid(20), { lod: false });
  await off.ready;
  assert.equal(model.primitives[0].instances.count, 400);
  assert.deepEqual(off.bands(), { near: 400, fade: 0, far: 0 });
  off.dispose();
  const few = TexturedScatter.attach(engine, model, grid(15), { lod: { imposter } });
  await few.ready;
  assert.equal(few.lod, undefined, '225 copies, under the 256 default');
  few.dispose();
  imposter.dispose();
  model.dispose();
  engine.dispose();
});

test('LOD is the default from minCount copies; under it every copy draws whole (KB-SCATTER-TEXTUREDLOD1)', async () => {
  const { engine, model, imposter } = await fixture();
  const field = TexturedScatter.attach(engine, model, grid(20));
  await loaded(field);
  field.dispose();
  const few = TexturedScatter.attach(engine, model, grid(15));
  await few.ready;
  assert.equal(few.lod, undefined, '225 copies, under the 256 default');
  assert.equal(model.primitives[0].instances.count, 225);
  few.dispose();
  imposter.dispose();
  model.dispose();
  engine.dispose();
});

test('the imposter bakes one plant: the model own instances in its pose, never the scatter rows (KB-SCATTER-LODBAKEPOSE1)', async () => {
  const { engine, model, imposter } = await fixture();
  const primitive = model.primitives[0],
    own = new PBRInstances(2);
  own.setMatrixAt(1, placement(0.5, 0));
  primitive.instances = own;
  const bake = Imposter.bake;
  let posed;
  Imposter.bake = (e, m, options) => {
    options.pose();
    posed = primitive.instances;
    return imposter;
  };
  try {
    const scatter = TexturedScatter.attach(engine, model, grid(20), { lod: { pixels: 64 } });
    assert.equal(primitive.instances.count, 800, 'two embedded copies under each of 400 placements');
    await loaded(scatter);
    const [select] = passesOf(scatter);
    select.execute(context(engine, [0, 1.5, -2]).c);
    await scatter.ready;
    assert.equal(posed, own, 'the bake sees the plant with its own two copies');
    assert.equal(primitive.instances, scatter.lod.near[0], 'the near rows are back after the bake');
    scatter.dispose();
    assert.equal(primitive.instances, own);
  } finally {
    Imposter.bake = bake;
    imposter.dispose();
    model.dispose();
    engine.dispose();
  }
});
