// CPU checks (mock GPU) of LightProbes `follow`: probes given in a moving node's frame are captured where the node
// stands (capture eye and face axes turned into world space), the shaders get the world-to-frame matrix after the probe
// boxes (and a fresh one when the node moves), and irradianceAt reads in the node's frame. Without it a carriage's
// baked interior light stayed where the carriage was baked while the carriage moved on (the Last Train saloon).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mockGPU, passes, context } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { LightProbes } from '../dist/probes.js';

const coreShader = readFileSync(new URL('../../core/src/shaders.ts', import.meta.url), 'utf8').split('`')[1];
const FRAME_OFFSET = 64 + 16 * 64;
// Turned 90 degrees about +y (local +x to world -z, local +z to world +x), moved to (10, 0, 5); column-major.
const turned = (x = 10) => new Float32Array([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, x, 0, 5, 1]);

function harness(options) {
  const gpu = mockGPU(),
    d = gpu.device;
  gpu.encoder.finish ??= () => ({});
  Object.assign(d, { createCommandEncoder: () => gpu.encoder, pushErrorScope() {}, popErrorScope: async () => null });
  const engine = {
    backend: 'webgpu',
    gpu: d,
    lighting: { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0.3]) },
    onError(error) {
      throw error;
    },
    sceneOf() {
      return this;
    },
    removePlugin() {},
  };
  const probes = new LightProbes({
      reflections: [{ position: [1, 1, 0], min: [-2, 0, -2], max: [2, 3, 2] }],
      resolution: 16,
      live: { facesPerFrame: 6 },
      ...options,
    }),
    frame = context(gpu, { shader: coreShader }),
    run = passes(probes);
  let frames = 0;
  const render = () =>
    gpu.record(() => {
      frame.begin(frames++);
      run(frame.c);
    });
  engine.render = render;
  probes.setup(engine);
  const faces = [];
  probes.addCapture({
    name: 'eye',
    registerPasses: (graph) =>
      graph.add({
        name: 'eye:draw',
        order: 4,
        execute: (c) => faces.push([[...c.camera.position], [...c.camera.target], [...c.camera.up]]),
      }),
  });
  return { probes, render, faces };
}
const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-5);
const frameWrites = (log) =>
  log
    .filter((e) => e[0] === 'writeBuffer' && e[2] === FRAME_OFFSET)
    .map((e) => new Float32Array(Uint8Array.from(Buffer.from(e[3], 'hex')).buffer));

test('a followed node carries the capture: eye and face axes in world space', () => {
  const node = { matrix: turned() },
    h = harness({ follow: node });
  h.render();
  assert.equal(h.faces.length, 6);
  // Local (1, 1, 0) is world (10, 1, 4); face 0 looks down local +x, world -z, with local +y up.
  assert.ok(near(h.faces[0][0], [10, 1, 4]), `eye ${h.faces[0][0]}`);
  assert.ok(near(h.faces[0][1], [10, 1, 3]), `aim ${h.faces[0][1]}`);
  assert.ok(near(h.faces[0][2], [0, 1, 0]));
  // Face 4 looks down local +z: world +x.
  assert.ok(near(h.faces[4][1], [11, 1, 4]), `aim ${h.faces[4][1]}`);
});

test('without follow the probes stay in world space', () => {
  const h = harness({});
  h.render();
  assert.ok(near(h.faces[0][0], [1, 1, 0]));
  assert.ok(near(h.faces[0][1], [2, 1, 0]));
});

test('the shaders get the world-to-frame matrix, again when the node moves, and read every lookup through it', () => {
  const node = { matrix: turned() },
    h = harness({ follow: node });
  let writes = frameWrites(h.render());
  assert.equal(writes.length, 1);
  // World (10, 1, 4) back to local (1, 1, 0).
  const m = writes[0],
    at = (p) => [0, 1, 2].map((a) => m[a] * p[0] + m[4 + a] * p[1] + m[8 + a] * p[2] + m[12 + a]);
  assert.ok(near(at([10, 1, 4]), [1, 1, 0]), `${at([10, 1, 4])}`);
  assert.equal(frameWrites(h.render()).length, 0, 'a still node uploads nothing');
  node.matrix = turned(30);
  writes = frameWrites(h.render());
  assert.equal(writes.length, 1, 'a moved node uploads its frame');
  const m2 = writes[0];
  assert.ok(
    near(
      [0, 1, 2].map((a) => m2[a] * 30 + m2[4 + a] * 1 + m2[8 + a] * 4 + m2[12 + a]),
      [1, 1, 0],
    ),
  );
});

test('irradianceAt reads the volume in the followed frame', async () => {
  const node = { matrix: turned() },
    h = harness({
      follow: node,
      reflections: [],
      live: undefined,
      volume: { min: [-2, 0, -2], max: [2, 3, 2], counts: [1, 1, 1], sh: 1, resolution: 8 },
    });
  h.render();
  // A baked probe of flat irradiance 1 (L1, DC term only: 1 / 0.282094792 in float16).
  const half = (x) => {
    const f = new Float32Array([x]),
      b = new Uint32Array(f.buffer)[0];
    return ((b >> 16) & 0x8000) | ((((b >> 23) & 0xff) - 112) << 10) | ((b >> 13) & 0x3ff);
  };
  const dc = half(1 / 0.282094792);
  Object.defineProperty(h.probes, 'snapshot', { value: new Uint32Array([dc | (dc << 16), dc, 0, 0, 0, 0, 0, 0]) });
  assert.ok(h.probes.irradianceAt([10, 1, 4], [0, 1, 0]), 'inside: world (10, 1, 4) is local (1, 1, 0)');
  assert.equal(h.probes.irradianceAt([1, 1, 0], [0, 1, 0]), null, 'the world-space box is not the volume');
});

test('follow is checked', () => {
  assert.throws(
    () => new LightProbes({ reflections: [{ position: [0, 1, 0], min: [-1, 0, -1], max: [1, 2, 1] }], follow: {} }),
    TypeError,
  );
  assert.throws(
    () =>
      new LightProbes({
        reflections: [{ position: [0, 1, 0], min: [-1, 0, -1], max: [1, 2, 1] }],
        follow: { matrix: [1, 0, 0] },
      }),
    TypeError,
  );
});

test('add(model, {capture: false}) lights a model without drawing it into the captures', () => {
  const h = harness({});
  const model = (log) => ({ addLighting: () => () => {}, draw: () => log.push(1) });
  const drawn = [],
    skipped = [];
  h.probes.add(model(drawn));
  h.probes.add(model(skipped), { capture: false });
  h.render();
  assert.equal(drawn.length, 6, 'a captured model draws into every face');
  assert.equal(skipped.length, 0);
  assert.throws(() => h.probes.add(model([]), { capture: 'no' }), TypeError);
});
