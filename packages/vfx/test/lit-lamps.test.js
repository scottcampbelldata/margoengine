// KB-VFX-LAMPSPRAY1: lit particles (spray, spindrift) ignored the scene's lamps unless shaded as balls, so at night the
// spray round a ship's deck lamps stayed dark. `lit.lamps` scatters them with Weather's phase and falloff
// (shared/lamp-scatter.js). The WGSL itself runs on a real GPU in lit-check.mjs, against the closed form.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VFX } from '../dist/index.js';
import { SPRAY_PHASE, lampRadiance } from '../../shared/lamp-scatter.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const attach = (options) => {
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  h.engine.lighting = {
    direction: new Float32Array([0, 3, 4, 2]),
    radiance: new Float32Array([1, 0.5, 0.25, 0.2]),
    ambient: new Float32Array([1, 2, 3]),
  };
  const bound = [],
    begin = h.context.encoder.beginRenderPass;
  h.context.encoder.beginRenderPass = (d) => {
    const pass = begin(d);
    pass.setBindGroup = (index, group) => bound.push([index, group]);
    return pass;
  };
  const effect = new VFX(options);
  h.engine.use(effect);
  return { h, effect, bound };
};
const litBuffer = (h) =>
  h.resources.find((r) => (r.size === 128 || r.size === 144) && !r.destroyed && new Float32Array(r.data)[7] > 0);
const billboards = (h) => h.pipelines.filter((p) => p.fragment).map((p) => p.vertex.module.code);
// The shape of Clustered.lamps: declarations for a group and the entries of bindings 4 to 7.
const clusteredLamps = () => {
  const entries = [4, 5, 6, 7].map((binding) => ({ binding, resource: { buffer: {} } })),
    groups = [];
  return {
    entries,
    groups,
    lamps: (group) => (
      groups.push(group),
      { declarations: `// lamps in group ${group}\nfn lampScatter(){}\n`, bindings: () => entries }
    ),
  };
};

test('lamps scatter into the billboard with the spray phase and albedo 1 by default, read every frame', () => {
  const lamps = clusteredLamps(),
    { h, effect, bound } = attach({ capacity: 8, initialCount: 8, lit: { lamps } });
  h.frame();
  const code = billboards(h).at(-1);
  assert.ok(code.startsWith('// lamps in group 1\n'), 'the lamp declarations take the sources group');
  assert.ok(code.includes('airBack:vec4f,lamp:vec4f}'));
  assert.ok(code.includes('light+=base*lampScatter(i.clip.xy,p,normalize(litFrame.eye.xyz-p),litFrame.lamp);'));
  assert.ok(!code.includes('clusterLighting'), 'lamps are scattered, not shaded as balls');
  const buffer = litBuffer(h);
  assert.equal(buffer.size, 144);
  const lamp = () => [...new Float32Array(buffer.data).slice(32, 36)];
  assert.deepEqual(
    lamp(),
    [SPRAY_PHASE.forward, SPRAY_PHASE.back, SPRAY_PHASE.backWeight, 1].map((v) => Math.fround(v)),
  );
  const set = bound.filter(([index]) => index === 1);
  assert.deepEqual(set.at(-1)[1].entries, lamps.entries, 'bindings 4 to 7 of the lamps in group 1');
  effect.options.lit.lampAlbedo = 0.5;
  effect.options.lit.lampPhase = { forward: 0.7, backWeight: 0.2 };
  h.frame();
  assert.deepEqual(lamp(), [0.7, SPRAY_PHASE.back, 0.2, 0.5].map(Math.fround));
  effect.options.lit.lampAlbedo = 2;
  assert.throws(() => h.frame(), /lampAlbedo/);
  effect.dispose();
});

test('no lamps leave the lit particle as it was: no lamp code, no lamp slot, a 128 B uniform', () => {
  const { h, effect } = attach({ capacity: 8, initialCount: 8, lit: {} });
  h.frame();
  const code = billboards(h).at(-1);
  assert.ok(!code.includes('lampScatter') && !code.includes('lamp:vec4f'));
  assert.equal(litBuffer(h).size, 128);
  effect.dispose();
});

test('lamps are checked: a Clustered, not beside lights, a phase and albedo in range', () => {
  const lights = { pbr: () => ({ declarations: '' }), bindings: () => [] };
  assert.throws(() => new VFX({ lit: { lamps: {} } }), /lamps must be a Clustered/);
  assert.throws(() => new VFX({ lit: { lamps: clusteredLamps(), lights } }), /not both/);
  assert.throws(() => new VFX({ lit: { lamps: clusteredLamps(), lampAlbedo: -0.1 } }), /lampAlbedo/);
  assert.throws(() => new VFX({ lit: { lamps: clusteredLamps(), lampPhase: { forward: 1 } } }), /lampPhase/);
  assert.throws(() => new VFX({ lit: { lamps: clusteredLamps(), lampPhase: { backWeight: 2 } } }), /lampPhase/);
  new VFX({ lit: { lamps: clusteredLamps(), lampAlbedo: 0, lampPhase: { forward: -0.5, back: 0.99, backWeight: 1 } } });
});

test('seek: the lamp light is a function of the frame state alone, so a replay writes the same uniform', () => {
  const run = () => {
    const { h, effect } = attach({ capacity: 8, initialCount: 8, lit: { lamps: clusteredLamps(), lampAlbedo: 0.8 } });
    for (let i = 0; i < 5; i++) h.frame();
    const u = [...new Float32Array(litBuffer(h).data)];
    effect.dispose();
    return u;
  };
  assert.deepEqual(run(), run());
});

test('the light a spray drop takes falls off as the lamp falloff, the same as the snow', () => {
  // What the shader adds per pixel, base * lampScatter, is lampRadiance with the drop's colour; at twice the distance
  // inside the reach it is a quarter, scaled by the reach window, and nothing at the reach.
  const at = (distance) =>
    lampRadiance({ distance, cosTheta: 0.9, intensity: 3, range: 30, albedo: 1, phase: SPRAY_PHASE })[0];
  const win = (d) => (1 - (d / 30) ** 4) ** 2;
  for (const d of [1, 2, 4, 8]) {
    const want = (at(1) / win(1)) * (win(d) / (d * d));
    assert.ok(Math.abs(at(d) - want) <= 1e-12 * want, `${d} m: ${at(d)} vs ${want}`);
  }
  assert.equal(at(30), 0);
});
