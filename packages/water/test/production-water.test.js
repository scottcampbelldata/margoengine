import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, TransformStore } from '@margoengine/core/extension';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { addProductionWater } from '../dist/production.js';
import { Reflector } from '../../environment/dist/reflector.js';
import { surfaceEffects } from '../dist/surface-effects.js';
import { siltShader } from '../dist/flood-silt.js';

const bed = (waterExclusions, waterReflection, waterSedimentKgM3) => ({
  asset: {
    doc: {
      extras: {
        margo: {
          waterBed: [{ node: 0, primitive: 0, triangle: 0 }],
          waterExclusions,
          waterReflection,
          waterSedimentKgM3,
        },
      },
    },
  },
  primitives: [{ nodeIndex: 0 }],
});

test('production water uses the bed model’s authored dry volume', async () => {
  const { device } = mockGPU();
  const engine = new Engine(
    { width: 64, height: 36, clientWidth: 64, clientHeight: 36 },
    await TransformStore.create(8),
    { backend: 'webgpu', gpu: device, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 1, 4], target: [0, 0, 0] },
    null,
  );
  try {
    const water = addProductionWater(engine, bed([{ position: [0, 0, 3], halfSize: [1, 1, 1] }]));
    const dry = engine.plugins.get(water.name + ':exclusions');
    assert.equal(dry.contains([0, 0, 3]), true);
    assert.equal(dry.contains([0, 0, 0]), false);
    water.dispose();
    assert.equal(engine.plugins.has(dry.name), false);
    const before = [...engine.plugins.keys()];
    assert.throws(() => addProductionWater(engine, bed([{ halfSize: [0, 1, 1] }])), /water exclusion size/i);
    assert.deepEqual([...engine.plugins.keys()], before);
    assert.throws(() => addProductionWater(engine, bed({})), /nonempty array/);
  } finally {
    engine.dispose();
  }
});

test('horizon production water hands Sky fog its own depth and restores the original source', async () => {
  const { device } = mockGPU();
  const engine = new Engine(
    { width: 64, height: 36, clientWidth: 64, clientHeight: 36 },
    await TransformStore.create(8),
    { backend: 'webgpu', gpu: device, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 1, 4], target: [0, 0, 0] },
    null,
  );
  try {
    const fog = { density: 0.017 };
    const sky = { reflectionTexture: undefined, options: { fog } };
    const water = addProductionWater(engine, bed(), { horizon: true, segments: 4 }, sky);
    assert.equal(sky.options.fog.density, fog.density);
    assert.equal(typeof sky.options.fog.depth, 'function');
    assert.equal(sky.options.fog.depth(), water.depthTexture);
    water.dispose();
    assert.equal(sky.options.fog, fog);
    const explicit = { ...fog, depth: () => undefined };
    sky.options.fog = explicit;
    const configured = addProductionWater(engine, bed(), { horizon: true, segments: 4 }, sky);
    assert.equal(sky.options.fog, explicit);
    configured.dispose();
    sky.options.fog = fog;
    const finite = addProductionWater(engine, bed(), { segments: 4 }, sky);
    assert.equal(sky.options.fog, fog);
    finite.dispose();
  } finally {
    engine.dispose();
  }
});

test('production planar water owns one capture aligned with its wave datum', async () => {
  const { device } = mockGPU();
  const engine = new Engine(
    { width: 64, height: 36, clientWidth: 64, clientHeight: 36 },
    await TransformStore.create(8),
    { backend: 'webgpu', gpu: device, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 3, 4], target: [0, 0, 0] },
    null,
  );
  try {
    const water = addProductionWater(engine, bed(undefined, 'planar'), { height: 1.25, size: [4, 7], segments: 4 });
    const capture = [...engine.plugins.values()].find((plugin) => plugin instanceof Reflector);
    assert.ok(capture?.captureOnly);
    assert.deepEqual([capture.width, capture.height], [4, 7]);
    assert.equal(capture.overscan, 1.2);
    assert.equal(capture.resolution, capture.overscan);
    assert.equal(capture.node.position.y, 1.25);
    assert.ok(Math.abs(capture.node.rotation.x + Math.PI / 2) < 1e-7);
    assert.equal(capture.passes({ name: water.name + ':draw', order: 4 }), false);
    assert.ok(capture.passes({ name: 'scene:background', order: 1 }));
    water.dispose();
    assert.equal(engine.plugins.has(capture.name), false);
    assert.throws(() => addProductionWater(engine, bed(undefined, 1)), /waterReflection must be 'planar'/);
    assert.throws(() => addProductionWater(engine, bed(undefined, 'planar'), { horizon: true }), /finite surface/);
  } finally {
    engine.dispose();
  }
});

test('production background sediment reuses flood coefficients and attenuates both paths to the bed', async () => {
  const { device } = mockGPU();
  const engine = new Engine(
    { width: 64, height: 36, clientWidth: 64, clientHeight: 36 },
    await TransformStore.create(8),
    { backend: 'webgpu', gpu: device, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 3, 4], target: [0, 0, 0] },
    null,
  );
  try {
    const water = addProductionWater(engine, bed(undefined, undefined, 0.007), { horizon: true, segments: 4 });
    const [effect] = surfaceEffects.get(water);
    assert.equal(effect.count, 0);
    const fragment = `struct Result
let extinction=vec3f(0.38,0.10,0.045)+vec3f(1.4,1.3,1.5)*murk;
let body=bottom*transmission+frame.color.rgb*(vec3f(1)-transmission);
let fallback=fallbackBottom*fallbackTransmission+color;
let blended=dot(transmission,vec3f(0.2126,0.7152,0.0722));
let foamAlbedo=FOAM_ALBEDO;`;
    const line = (code, prefix) => code.split('\n').find((row) => row.includes(prefix));
    const background = effect.shader(fragment, 0),
      flood = siltShader(fragment, 0);
    assert.match(background, /let silt=7\.\d+e-3;/);
    const coefficient = (code) => line(code, 'let extinction=').split('let extinction=')[1];
    assert.equal(coefficient(background), coefficient(flood));
    assert.match(line(background, 'bedSunAngle='), /refract\(-frame\.sun\.xyz/);
    assert.match(line(background, 'bedIllumination='), /exp\(-extinction\*opticalGap\/bedSunAngle\)/);
    assert.match(line(background, 'let body='), /bottom\*transmission\*bedIllumination\+.*\(vec3f\(1\)-transmission\)/);
    assert.match(
      line(background, 'let fallback='),
      /fallbackBottom\*fallbackTransmission\*exp\(-extinction\*fallbackGap\/bedSunAngle\)/,
    );
    assert.match(line(background, 'let blended='), /dot\(transmission\*bedIllumination,/);
    assert.doesNotMatch(flood, /bedIllumination/);
    water.dispose();
    assert.equal(surfaceEffects.has(water), false);
    for (const invalid of [-0.1, Infinity, NaN, null]) {
      assert.throws(
        () => addProductionWater(engine, bed(undefined, undefined, invalid)),
        /nonnegative suspended concentration/,
      );
    }
  } finally {
    engine.dispose();
  }
});
