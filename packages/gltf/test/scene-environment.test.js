// KB-ENV-GLTFJOIN1: a glTF model in a scene with an attached EnvironmentLighting takes its image-based light without
// `lighting.add(model)`, as core meshes do and as three.js lights every model from `scene.environment`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { parseGLTF } from '../dist/pbr.js';
import { EnvironmentLighting } from '../../environment/dist/index.js';
import { strictGPU } from '../../../tests/support/owned-command-recorder.js';

const positions = new Float32Array([-0.4, -0.4, 0, 0.4, -0.4, 0, 0, 0.4, 0]);
const doc = {
  asset: { version: '2.0' },
  buffers: [{ byteLength: positions.byteLength }],
  bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
  materials: [{}],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
  nodes: [{ mesh: 0 }],
};

async function scene(t) {
  const gpu = strictGPU(),
    shaders = [],
    createShaderModule = gpu.device.createShaderModule;
  gpu.device.createShaderModule = (d) => (shaders.push(d.code), createShaderModule(d));
  const engine = new Engine(
    { width: 64, height: 64, clientWidth: 64, clientHeight: 64 },
    await TransformStore.create(64),
    { backend: 'webgpu', gpu: gpu.device, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 0, 4], target: [0, 0, 0] },
    null,
  );
  t.after(() => engine.dispose());
  const view = (format) => gpu.device.createTexture({ size: [64, 64], format }).createView(),
    environment = {
      device: gpu.device,
      disposed: false,
      version: 0,
      specularView: view('rgba16float'),
      sampler: gpu.device.createSampler(),
      brdfLut: gpu.device.createBuffer({ size: 64, usage: 128 }),
      shBuffer: gpu.device.createBuffer({ size: 144, usage: 64 }),
      paramsBuffer: gpu.device.createBuffer({ size: 16, usage: 64 }),
      restore: () => Promise.resolve(),
    },
    c = {
      backend: 'webgpu',
      device: gpu.device,
      encoder: gpu.device.createCommandEncoder(),
      color: view('rgba16float'),
      depth: view('depth32float'),
      format: 'rgba16float',
      width: 64,
      height: 64,
      camera: {
        matrix: Float32Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0)),
        position: [0, 0, 4],
        target: [0, 0, 0],
      },
      descriptor: { depthStencil: { format: 'depth32float' }, multisample: { count: 1 } },
    };
  const model = parseGLTF(engine, doc, [positions]);
  engine.store.tick(false);
  // Draws once; returns the shaders this draw compiled (a shader seen before comes from the cache).
  const draw = () => {
    shaders.length = 0;
    model.draw(c, 'beauty', c.color, c.depth);
    gpu.settle();
    return shaders.join('\n');
  };
  // The ambient effects the model's shader composes this draw.
  const lit = () => [...model['lighting']];
  return { engine, environment, model, draw, lit };
}

test('a glTF model takes the scene EnvironmentLighting without lighting.add(model), and sceneSky false opts out', async (t) => {
  const { engine, environment, model, draw, lit } = await scene(t);
  assert.doesNotMatch(draw(), /iblShade\(/, 'no environment: the built-in ambient');
  const lighting = EnvironmentLighting.attach(engine, environment);
  assert.match(draw(), /iblShade\(/, 'the attached environment lights the model by itself');
  assert.deepEqual(lit(), [lighting]);
  // Opting out keeps the built-in ambient and leaves the environment.
  model.sceneSky = false;
  draw();
  assert.deepEqual(lit(), [], 'sceneSky false keeps the built-in ambient');
  model.sceneSky = true;
  draw();
  assert.deepEqual(lit(), [lighting]);
  // An environment the scene no longer has leaves the model on the next draw.
  engine.removePlugin(lighting.name);
  draw();
  assert.deepEqual(lit(), []);
});

test('the scene EnvironmentLighting owns the ambient over the sky, and a model ambient owns it over both', async (t) => {
  const { engine, environment, model, draw, lit } = await scene(t);
  const sky = {
    name: 'sky',
    setup() {},
    pbr: () => ({ declarations: '', ambient: 's.base.rgb*0.123' }),
    bindings: () => [],
    add: (target) => target.addLighting(sky),
  };
  engine.use(sky);
  assert.match(draw(), /0\.123/, 'a sky alone lights the model');
  const lighting = EnvironmentLighting.attach(engine, environment);
  const code = draw();
  assert.match(code, /iblShade\(/, 'the environment takes the sky place');
  assert.doesNotMatch(code, /0\.123/, 'one ambient per shader');
  assert.deepEqual(lit(), [lighting]);
  // An ambient given to the model itself owns it: neither scene light joins.
  const own = { pbr: () => ({ declarations: '', ambient: 's.base.rgb*0.456' }), bindings: () => [] };
  model.addLighting(own);
  draw();
  assert.deepEqual(lit(), [own]);
});
