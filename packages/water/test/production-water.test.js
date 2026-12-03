import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, TransformStore } from '@margoengine/core/extension';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { addProductionWater } from '../dist/production.js';

const bed = waterExclusions => ({
  asset:{ doc:{ extras:{ margo:{ waterBed:[{ node:0, primitive:0, triangle:0 }], waterExclusions } } } },
  primitives:[{nodeIndex:0}],
});

test('production water uses the bed model’s authored dry volume', async () => {
  const { device } = mockGPU();
  const engine = new Engine(
    {width:64,height:36,clientWidth:64,clientHeight:36}, await TransformStore.create(8),
    {backend:'webgpu',gpu:device,add() {},remove() {},render() {},dispose() {}},
    {position:[0,1,4],target:[0,0,0]}, null,
  );
  try {
    const water = addProductionWater(engine, bed([{ position:[0,0,3],halfSize:[1,1,1] }]));
    const dry = engine.plugins.get(water.name + ':exclusions');
    assert.equal(dry.contains([0,0,3]), true);
    assert.equal(dry.contains([0,0,0]), false);
    water.dispose();
    assert.equal(engine.plugins.has(dry.name), false);
    const before = [...engine.plugins.keys()];
    assert.throws(() => addProductionWater(engine, bed([{halfSize:[0,1,1]}])), /water exclusion size/i);
    assert.deepEqual([...engine.plugins.keys()], before);
    assert.throws(() => addProductionWater(engine, bed({})), /nonempty array/);
  } finally {
    engine.dispose();
  }
});

test('horizon production water hands Sky fog its own depth and restores the original source', async () => {
  const { device } = mockGPU();
  const engine = new Engine(
    { width:64,height:36,clientWidth:64,clientHeight:36 }, await TransformStore.create(8),
    { backend:'webgpu',gpu:device,add() {},remove() {},render() {},dispose() {} },
    { position:[0,1,4],target:[0,0,0] }, null,
  );
  try {
    const fog = { density:0.017 };
    const sky = { reflectionTexture:undefined, options:{ fog } };
    const water = addProductionWater(engine, bed(), { horizon:true, segments:4 }, sky);
    assert.equal(sky.options.fog.density, fog.density);
    assert.equal(typeof sky.options.fog.depth, 'function');
    assert.equal(sky.options.fog.depth(), water.depthTexture);
    water.dispose();
    assert.equal(sky.options.fog, fog);
    const explicit = { ...fog, depth:()=>undefined };
    sky.options.fog = explicit;
    const configured = addProductionWater(engine, bed(), { horizon:true, segments:4 }, sky);
    assert.equal(sky.options.fog, explicit);
    configured.dispose();
    sky.options.fog = fog;
    const finite = addProductionWater(engine, bed(), { segments:4 }, sky);
    assert.equal(sky.options.fog, fog);
    finite.dispose();
  } finally {
    engine.dispose();
  }
});
