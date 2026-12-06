// Proof for SSR's model capture (`ssr.add(model)`): with no model added, SSR makes exactly the GPU calls it
// --current: 1ad99bc728 (SSR mirrors rays found below the surface (329e0c46c4), sheet self-reflection exclusion (b2aa4ef895) and the opaque-occlusion replay (b5ae1e3231)); before it 48e76a057a.
// made at 3cf1453 (before the capture), and stacks without SSR are unchanged too, over a story of resizes, option edits,
// SSR toggles, depth-format, sample-count and canvas-format changes, a rejected frame, device restoration and disposal at
// 1x and 4x, with core's plain shader and with an IBL-patched one (margoAmbient + environment's BRDF helper).
// gltf/pbr's side (no capture hook set: identical calls) is oit-detached.proof.js and gltf-pbr-lighting-hooks.proof.js
// run with the commit before the capture as ref.
// Run (after npm run build:packages): node examples/package-benchmarks/proofs/post-ssr-models.proof.js [ref] [pin] [--current]
// Pinned: 3cf1453 against 838ae6e, the commit that made this claim. --current: 48e76a057a (SSR's Hi-Z march stops re-testing cells it was sent down from, takes only front-facing hits and marches 128 steps by default, KB-POST-SSRSTREET1); a53e3a9835 (a redirected 1-sample scene depth is copied back to the attachment it replaced, KB-XR-AREFFECTS1; the AO blur predicts the plane at negative orthographic depths, KB-SSAO-ORTHOBLUR1); 68163189d3 (SSAO's occlusion kernels read occluder depth bindings and its under-blade extract is made only for covered frames, KB-SCATTER-AOFRINGE1; the AO blur predicts the centre plane's depth, KB-POST-GTAOFAR1); a826259019 (SSAO's extract pass steps at constant depth along an axis where a pixel stands alone, KB-SSAO-LONEPIXEL1); 374aa47b9e (SSR's blur level from the roughness cone at the hit distance, 519453f01e, and SSR taking only the cone level WGSL); a7ab55ea49 (the extract shader's comments move out of its WGSL text); 196bb7feb3 (SSAO's normal reconstruction skips background neighbours, KB-SSAO-SILHOUETTE1); e2177dc6e5 (SSAO's ambient replay keeps the lighting in a dead block and binds every pass binding, KB-POST-GTAO-TERRAINLOOK1; 26451c21fb, Bloom's temporal firefly budget; e2177dc6e5 before it) against the working tree;
// approved multilevel Bloom, PBR Neutral display and linear HDR handoff changed these calls (claims.md).
import assert from 'node:assert/strict';
import { refs, versions, ignoreAgx, current, golden, coreAt } from './compare.js';
import { mockGPU, context } from './gpu-recorder.js';

const { ref, pin } = refs('3cf1453', '838ae6e', '1ad99bc728'),
  { wgsl } = await coreAt(pin),
  post = await versions('post', ref, undefined, pin);
const ibl =
  wgsl.replace(/let linear=([^;]+);/, 'let margoAmbient=vec3f(0.5);let linear=$1+margoAmbient;') +
  '\nfn iblBrdfTerms(nv:f32,r:f32)->vec2f {return vec2f(1,0);}';

function story(m, make, samples, shader) {
  const gpu = mockGPU(),
    passes = [{ order: 0, execute: (c) => c.draw() }],
    plugins = new Map(),
    owned = new Set();
  const engine = {
    gpu: gpu.device,
    hasPlugin: (name) => plugins.has(name),
    sceneOf: (plugin) => (owned.has(plugin) ? engine : undefined),
    use(plugin) {
      owned.add(plugin);
      plugin.setup(engine);
      plugin.registerPasses?.({ add: (pass) => passes.push(pass) });
      plugins.set(plugin.name, plugin);
      passes.sort((a, b) => a.order - b.order);
    },
    removePlugin(name) {
      const plugin = plugins.get(name);
      plugins.delete(name);
      owned.delete(plugin);
      plugin?.dispose?.();
    },
  };
  const view = context(gpu, { samples, shader, format: 'bgra8unorm' });
  return gpu.record(() => {
    const effects = make(m),
      stack = new m.PostStack(effects);
    engine.use(stack);
    for (let i = 0; i < 24; i++) {
      if (i === 4) {
        view.state.width = 640;
        view.state.height = 360;
      }
      if (i === 9) view.state.depthFormat = 'depth32float';
      if (i === 12) view.state.samples = samples === 4 ? 1 : 4;
      if (i === 14) view.state.format = 'rgba8unorm';
      if (i === 18) for (const plugin of plugins.values()) plugin.onDeviceRestored?.(engine);
      for (const effect of effects) {
        if (effect instanceof m.SSR) {
          if (i === 5) effect.options.steps = 16;
          if (i === 7) effect.enabled = false;
          if (i === 8) effect.enabled = true;
          if (i === 16) effect.options.maxRoughness = 0;
          if (i === 17) effect.options.maxRoughness = 0.4;
        }
        if (effect instanceof m.SSAO) {
          if (i === 6) effect.options.radius = 2;
        }
        if (effect instanceof m.Bloom) {
          if (i === 8) effect.options.strength = 3;
        }
      }
      view.begin(i);
      try {
        for (const pass of passes) pass.execute(view.c);
      } catch {
        gpu.note('throw');
      }
      view.end();
    }
    stack.dispose();
  });
}
const lists = {
  'SSR': (m) => [new m.SSR()],
  'SSAO, SSR, Bloom, FXAA': (m) => [
    new m.SSAO(),
    new m.SSR({ maxRoughness: 0.8 }),
    new m.Bloom({ strength: 0.6 }),
    new m.FXAA(),
  ],
  'SSAO, Bloom, FXAA': (m) => [new m.SSAO(), new m.Bloom({ strength: 0.6 }), new m.FXAA()],
  'FXAA': (m) => [new m.FXAA()],
};
let calls = 0,
  stories = 0;
for (const [label, make] of Object.entries(lists))
  for (const samples of [1, 4])
    for (const [name, shader] of [
      ['core', wgsl],
      ['IBL', ibl],
    ]) {
      const expected = await golden(`${label} ${samples}x ${name}`, () =>
          ignoreAgx(story(post.baseline, make, samples, shader), ref),
        ),
        actual = ignoreAgx(story(post.candidate, make, samples, shader), ref);
      assert.ok(expected.length > 300, `${label} story must exercise the GPU`);
      assert.deepEqual(actual, expected, `PostStack [${label}] GPU calls differ at ${samples}x (${name} shader)`);
      calls += expected.length;
      stories++;
    }
assert.ok(typeof post.candidate.SSR.prototype.add === 'function', 'candidate has ssr.add');
if (!current) assert.ok(!post.baseline.SSR.prototype.add, 'baseline does not have ssr.add');
console.log(
  `SSR without added models and stacks without SSR: GPU call sequences identical to ${ref}: ${calls} recorded calls across ${stories} stories.`,
);
