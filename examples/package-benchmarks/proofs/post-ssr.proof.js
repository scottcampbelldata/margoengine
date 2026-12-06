// Proof for SSR (@margoengine/post/ssr): a PostStack without SSR makes exactly the GPU calls it made before SSR existed,
// over a story of resizes, option edits, depth-format, sample-count and canvas-format changes, a rejected frame, device
// restoration and disposal at 1x and 4x, for several effect lists. (The single-effect stories are post-stack.proof.js.)
// Run: node examples/package-benchmarks/proofs/post-ssr.proof.js [ref] [pin] [--current]   (ref: the commit before SSR, default 7c47a09)
// --current: 1ad99bc728 (post's WGSL comments moved into JS comments (07f8f146c1) and the other intended post changes since a53e3a9835); before it a53e3a9835.
// Pinned: 7c47a09 against 3cf1453, the commit that made this claim. --current: a53e3a9835 (a redirected 1-sample scene depth is copied back to the attachment it replaced, KB-XR-AREFFECTS1; the AO blur predicts the plane at negative orthographic depths, KB-SSAO-ORTHOBLUR1); 68163189d3 (SSAO's occlusion kernels read occluder depth bindings and its under-blade extract is made only for covered frames, KB-SCATTER-AOFRINGE1; the AO blur predicts the centre plane's depth, KB-POST-GTAOFAR1); a826259019 (SSAO's extract pass steps at constant depth along an axis where a pixel stands alone, KB-SSAO-LONEPIXEL1); a7ab55ea49 (the extract shader's comments move out of its WGSL text); 196bb7feb3 (SSAO's normal reconstruction skips background neighbours, KB-SSAO-SILHOUETTE1); e2177dc6e5 (SSAO's ambient replay keeps the lighting in a dead block and binds every pass binding, KB-POST-GTAO-TERRAINLOOK1; 26451c21fb, Bloom's temporal firefly budget; e2177dc6e5 before it) against the working tree;
// approved multilevel Bloom, PBR Neutral display and linear HDR handoff changed these calls (claims.md).
import assert from 'node:assert/strict';
import { refs, versions, ignoreAgx, current, golden, coreAt } from './compare.js';
import { mockGPU, context } from './gpu-recorder.js';

const { ref, pin } = refs('7c47a09', '3cf1453', '1ad99bc728'),
  { wgsl } = await coreAt(pin),
  post = await versions('post', ref, undefined, pin);

function story(m, make, samples) {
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
  const view = context(gpu, { samples, shader: wgsl, format: 'bgra8unorm' });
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
        if (effect instanceof m.SSAO) {
          if (i === 6) effect.options.radius = 2;
          if (i === 16) effect.options.samples = 0;
          if (i === 17) effect.options.samples = 8;
        }
        if (effect instanceof m.Bloom) {
          if (i === 6) effect.options.threshold = 2;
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
  'SSAO, Bloom, FXAA': (m) => [new m.SSAO(), new m.Bloom({ strength: 0.6 }), new m.FXAA()],
  'SSAO': (m) => [new m.SSAO()],
  'Bloom, FXAA': (m) => [new m.Bloom(), new m.FXAA()],
  'FXAA': (m) => [new m.FXAA()],
};
let calls = 0;
for (const [label, make] of Object.entries(lists))
  for (const samples of [1, 4]) {
    const expected = await golden(`${label} ${samples}x`, () => ignoreAgx(story(post.baseline, make, samples), ref)),
      actual = ignoreAgx(story(post.candidate, make, samples), ref);
    assert.ok(expected.length > 300, `${label} story must exercise the GPU`);
    assert.deepEqual(actual, expected, `PostStack [${label}] GPU calls differ at ${samples}x`);
    calls += expected.length;
  }
assert.ok(post.candidate.SSR, 'candidate has SSR');
if (!current) assert.ok(!post.baseline.SSR, 'baseline does not have SSR');
console.log(
  `PostStack without SSR: GPU call sequences identical to ${ref}: ${calls} recorded calls across ${Object.keys(lists).length * 2} stories.`,
);
