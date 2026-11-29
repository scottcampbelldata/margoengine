// LIFE-04 point 3: GPUFlock shaded by the scene's lights (the engine's sun and ambient, Clustered point and spot lights,
// Shadows sun shadows) on a recording GPU; the WGSL itself is compiled on a GPU in flocking-check.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GPUFlock, resolveFlockParams } from '../dist/flocking.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const attach = (options) => {
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  h.engine.lighting = {
    direction: new Float32Array([0, 3, 4, 2]),
    radiance: new Float32Array([1, 0.5, 0.25, 0.2]),
    ambient: new Float32Array([1, 2, 3]),
  };
  const bound = [];
  const begin = h.context.encoder.beginRenderPass;
  h.context.encoder.beginRenderPass = (d) => {
    const pass = begin(d);
    const set = pass.setBindGroup;
    pass.setBindGroup = (index, group) => {
      bound.push([index, group]);
      return set?.call(pass, index, group);
    };
    return pass;
  };
  const flock = new GPUFlock(options);
  h.engine.use(flock);
  return { h, flock, bound };
};
// The draw's uniform: 40 floats, the camera's matrix first.
const renderUniform = (h) => h.resources.find((r) => r.size === 160 && !r.destroyed);
const drawCode = (h) => h.pipelines.filter((p) => p.fragment).map((p) => p.fragment.module.code);
const source = (name, fn) => {
  const entries = [{ binding: name === 'lights' ? 4 : 1, resource: { buffer: {} } }];
  return {
    entries,
    pbr: (group) => ({ declarations: `// ${name} in group ${group}\n${fn}\n` }),
    bindings: () => entries,
  };
};

test('GPUFlock lit: the scene sun, its colour times intensity and the ambient are written every frame', () => {
  const { h, flock } = attach({ count: 64, lit: {} });
  h.frame();
  const f = () => [...new Float32Array(renderUniform(h).data)].map((v) => +v.toFixed(5));
  // Toward [0, 0.6, 0.8]; colour = radiance x intensity 2; ambient = radiance.w x ambient; ground albedo 0.2.
  assert.deepEqual(f().slice(20, 23), [0, 0.6, 0.8]);
  assert.deepEqual(f().slice(32, 35), [2, 1, 0.5]);
  assert.deepEqual(f().slice(36, 40), [0.2, 0.4, 0.6, 0.2]);
  h.engine.lighting.direction.set([1, 0, 0, 0]);
  h.frame();
  assert.deepEqual(f().slice(32, 35), [0, 0, 0], 'no sun at intensity 0');
  const code = drawCode(h).at(-1);
  assert.ok(code.includes('r.ambientLit.rgb * ((1.0 + n.y) + g * (1.0 - n.y)) / (1.0 + g)'), 'the hemisphere split');
  assert.ok(!code.includes('shadowLit') && !code.includes('clusterLighting'), 'no sources: the sun and ambient only');
  // Back to the flock's own light: its direction and colour, the pipeline without the scene terms.
  flock.options.lit = null;
  flock.options.lightColor = [0.5, 0.5, 0.5];
  h.frame();
  assert.deepEqual(f().slice(32, 35), [0.5, 0.5, 0.5]);
  assert.ok(drawCode(h).some((c) => c.includes('rim')));
});

test('GPUFlock lit: Clustered lights and Shadows add their terms and bind group 1', () => {
  const lights = source('lights', 'fn clusterLighting(){}');
  const shadows = source('shadows', 'fn shadowLit(){}');
  const { h, bound } = attach({ count: 64, lit: { lights, shadows } });
  h.frame();
  const code = drawCode(h).at(-1);
  assert.ok(code.startsWith('// lights in group 1'), 'declarations at group 1');
  assert.ok(code.includes('shadowLit(i.color * r.lightColorEncode.rgb'), 'the sun goes through the shadow');
  assert.ok(
    code.includes('clusterLighting(i.clip.xy, i.world, n, r.eyeScale.xyz, i.color, 1.0, 0.0, vec3f(0.04), 1.0)'),
  );
  const group1 = bound.filter(([i]) => i === 1);
  assert.equal(group1.length, 1);
  assert.deepEqual(group1[0][1].descriptor?.entries ?? group1[0][1].entries, [...lights.entries, ...shadows.entries]);
  // The same sources next frame reuse the bind group.
  h.frame();
  const again = bound.filter(([i]) => i === 1);
  assert.equal(again[1][1], again[0][1]);
});

test('GPUFlock lit: a source that is not a light source is refused with a coded error', () => {
  for (const lit of [3, { lights: {} }, { shadows: { pbr: () => ({}) } }])
    assert.throws(() => resolveFlockParams({ count: 1, lit }), { code: 'unsupported' });
  assert.equal(resolveFlockParams({ count: 1 }).lit, null);
});
