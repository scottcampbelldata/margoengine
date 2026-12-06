// Proof for tier presets: every package that reads `globalThis.margoPreset` (set by @margoengine/quality)
// --current: 1ad99bc728 (a lit back face looks its shadows up along the viewer's face (eff74a2028)); before it 48e76a057a.
// 1. records exactly the GPU calls it made at `ref` when no preset is set (apps without the quality package: unchanged),
// 2. with the light preset set, records exactly the calls of the same story given the preset's values as options
//    (the preset only fills options), and those differ from the defaults (the preset is visible on the GPU),
// 3. with the light preset set and every preset key passed explicitly, records exactly the calls without the preset
//    (explicit options always win).
// Story per package: setup on a core Engine over the recording mock GPU, 8 frames at 1x and 4x MSAA with a resize and a
// device restore, then dispose.
// Run (after npm run build:packages): node examples/package-benchmarks/proofs/quality-presets.proof.js [ref] [pin] [--current]
// --current advanced to 5feaab3d71 (Shadows' soft filter turns its noise a golden-ratio step each frame, KB-LOOK-TV-PENUMBRA1; 374aa47b9e before it; f7aa52189c (VFX particles take the wind: the simulation kernel's wind step; 2ebc51e744 before it,
// VolumetricFog's far air and clear-air default; 4e89a51c0e before it: VFX births seeded by step and birth number, GAP-FILM-VFXSEED; 72df70379c before it,
// directional hard shadows on the receiver plane, KB-SUNSHADOW-OFFSET1; 67e90fef9d before
// it, 6007055dbf before Shadows' soft filter read its tap counts and focus from the frame uniform).
// Pinned: 96daac7 against 01e5e35, the commit that recorded results/quality-presets.json. --current: 48e76a057a (SSR's Hi-Z march stops re-testing cells it was sent down from, takes only front-facing hits and marches 128 steps by default, KB-POST-SSRSTREET1); a53e3a9835 (a redirected 1-sample scene depth is copied back to the attachment it replaced, KB-XR-AREFFECTS1; the AO blur predicts the plane at negative orthographic depths, KB-SSAO-ORTHOBLUR1); 68163189d3 (SSAO's occlusion kernels read occluder depth bindings and its under-blade extract is made only for covered frames, KB-SCATTER-AOFRINGE1; the AO blur predicts the centre plane's depth, KB-POST-GTAOFAR1); a826259019 (SSAO's extract pass steps at constant depth along an axis where a pixel stands alone, KB-SSAO-LONEPIXEL1); 374aa47b9e (SSR's blur level from the roughness cone at the hit distance, 519453f01e, and SSR taking only the cone level WGSL); a7ab55ea49 (the extract shader's comments move out of its WGSL text); 196bb7feb3 (SSAO's normal reconstruction skips background neighbours, KB-SSAO-SILHOUETTE1); e2177dc6e5
// (SSAO's ambient replay keeps the lighting in a dead block and binds every pass binding, KB-POST-GTAO-TERRAINLOOK1; f7aa52189c before it; 6007055dbf, LocalShadows' receiver-plane hard filter, KB-LOCALSHADOW-OFFSET1; e2177dc6e5 before it, b97633a025 before that,
// 74ebb5dab, Tonemap's contrast 0 as flat grey, before that; 149501ed0, its power contrast, before it; 1fdb559080 before
// it, 33c403984 before that, 667d1a26 before the VFX slot order; 57250a49 before the PCSS search spanned to the nearest
// caster) against the
// working tree, including the approved phone shadows, deterministic/minimum-size VFX and PBR Neutral output (claims.md).
import assert from 'node:assert/strict';
import { refs, versions, entryAt, save, golden, coreAt } from './compare.js';
import { mockGPU, context } from './gpu-recorder.js';

const { ref, pin } = refs('96daac7', '01e5e35', '1ad99bc728'),
  { Engine, TransformStore, wgsl } = await coreAt(pin);
const [{ Clustered }, { Tonemap }, { QUALITY_PRESETS }] = await Promise.all(
    ['clustered', 'tonemap', 'quality'].map((name) => entryAt(name, 'src/index.ts', pin)),
  ),
  light = QUALITY_PRESETS.light;
const point = { position: [0, 2, 1], range: 6, intensity: 9, castShadow: true },
  spot = { position: [1, 3, 0], range: 8, direction: [0, -1, 0.2], outerAngle: 0.6, intensity: 20, castShadow: true };
// key: [package, entry, make(module, options) -> effects (the measured one last), base options, explicit values for every preset key]
const cases = {
  shadows: [
    'shadows',
    'src/index.ts',
    (m, o) => [new m.Shadows(o)],
    { distance: 80 },
    { resolution: 2048, filter: 'soft' },
  ],
  ssao: ['post', 'src/index.ts', (m, o) => [new m.SSAO(o)], { radius: 0.4 }, { samples: 32 }],
  ssr: [
    'post',
    'src/index.ts',
    (m, o) => [new m.PostStack([new m.SSR(o)])],
    { maxDistance: 50 },
    { enabled: true, steps: 64 },
  ],
  volumetric: [
    'environment',
    'src/volumetric.ts',
    (m, o) => [new Tonemap(), new m.VolumetricFog(o)],
    { density: 0.03 },
    { grid: [160, 90, 64] },
  ],
  localShadows: [
    'clustered',
    'src/shadows.ts',
    (m, o) => {
      const lights = new Clustered({ grid: [4, 3, 2] });
      return [lights, new m.LocalShadows({ ...o, lights })];
    },
    { bias: 1 },
    { maxLights: 4, resolution: 512 },
  ],
  vfx: ['vfx', 'src/index.ts', (m, o) => [new m.VFX(o)], { rate: 1000, initialCount: 50_000 }, { capacity: 1_000_000 }],
};

async function story(make, samples, preset) {
  const gpu = mockGPU(),
    store = await TransformStore.create(32),
    canvas = { width: 128, height: 96, clientWidth: 128, clientHeight: 96 };
  const renderer = { backend: 'webgpu', gpu: gpu.device, add() {}, remove() {}, render() {}, dispose() {} };
  const engine = new Engine(canvas, store, renderer, { position: [0, 0, 4], target: [0, 0, 0] }, null);
  if (preset) globalThis.margoPreset = preset;
  else delete globalThis.margoPreset;
  try {
    const log = gpu.record(() => {
      engine.camera.update(4 / 3, true);
      store.tick(false);
      const view = context(gpu, { samples, shader: wgsl, format: 'bgra8unorm' }),
        list = [{ order: 0, execute: (c) => c.draw() }],
        effects = make();
      for (const effect of effects) {
        engine.use(effect);
        effect.registerPasses?.({ add: (pass) => list.push(pass) });
      }
      effects[0].setLights?.([point, spot]);
      list.sort((a, b) => a.order - b.order);
      for (let i = 0; i < 8; i++) {
        if (i === 3) {
          view.state.width = 96;
          view.state.height = 64;
        }
        if (i === 5) for (const effect of effects) effect.onDeviceRestored?.(engine);
        view.begin(i);
        try {
          // As the engine runs a frame: the update of every effect whose clock moved out of its passes
          // (advanceTime, GAP-FILM-TIME), then the passes. Effects without one ran their counters in the pass already.
          for (const effect of effects) if (effect.advanceTime) effect.onPreUpdate(view.c.delta);
          for (const pass of list) pass.execute(view.c);
        } catch {
          gpu.note('throw');
        }
        view.end();
      }
      for (const effect of effects.reverse()) effect.dispose();
    });
    return log;
  } finally {
    delete globalThis.margoPreset;
    engine.dispose();
  }
}

const report = {
  baseline: ref,
  candidate: pin ?? 'working tree',
  recordedAt: new Date().toISOString(),
  preset: light,
  packages: {},
};
for (const [key, [name, entry, make, base, explicit]] of Object.entries(cases)) {
  const { baseline, candidate } = await versions(name, ref, entry, pin),
    row = (report.packages[key] = { package: name, entry, calls: 0 });
  for (const samples of [1, 4]) {
    const run = (module, options, preset) => story(() => make(module, options), samples, preset);
    const defaults = await golden(`${key} ${samples}x`, () => run(baseline, base));
    assert.ok(
      defaults.length > 30 && !defaults.some((e) => e[0] === 'throw'),
      `${key} story must exercise the GPU without errors`,
    );
    assert.deepEqual(
      await run(candidate, base),
      defaults,
      `${key}: GPU calls without a preset differ from ${ref} at ${samples}x`,
    );
    const filled = await run(candidate, base, light);
    assert.deepEqual(
      filled,
      await run(candidate, { ...base, ...light[key] }),
      `${key}: the preset must act exactly like passing its values`,
    );
    assert.notDeepEqual(filled, defaults, `${key}: the light preset changes nothing on the GPU`);
    assert.deepEqual(
      await run(candidate, { ...base, ...explicit }, light),
      await run(candidate, { ...base, ...explicit }),
      `${key}: explicit options must win over the preset`,
    );
    row.calls += defaults.length;
    row[`presetCalls${samples}x`] = filled.length;
  }
}
// VFX: an explicit initialCount above the preset capacity keeps the default capacity instead of throwing.
{
  const { candidate } = await versions('vfx', ref, undefined, pin),
    options = { initialCount: 500_000 };
  assert.deepEqual(
    await story(() => [new candidate.VFX(options)], 1, light),
    await story(() => [new candidate.VFX(options)], 1),
    'vfx: explicit initialCount over the preset capacity',
  );
  report.packages.vfx.initialCountOverPreset = 'identical to no preset';
}
await save('quality-presets', report);
console.log(
  JSON.stringify(Object.fromEntries(Object.entries(report.packages).map(([k, v]) => [k, v.calls]))),
  'recorded calls identical to',
  ref,
  'without a preset, candidate',
  report.candidate,
);
