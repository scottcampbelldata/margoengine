// vfx/detail (KB-VFX-SMOKEROD1, part 3): a smoke column of plain soft discs had no fine structure at an 8 px blur. The
// clouds' band-limited noise (Perlin 1985; Ebert et al. 2003, ch. 2) now moves each billboard's soft edge too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VFX } from '../dist/index.js';
import { VFX as Base } from '../dist/base.js';
import { detail, puffDetail } from '../dist/detail.js';
import { puffDetail as cloudsDetail } from '../dist/clouds.js';
import { Smoke } from '../dist/smoke.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const billboards = (h) => h.pipelines.filter((p) => p.fragment).map((p) => p.vertex.module.code);
const draw = (options) => {
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  h.engine.lighting = {
    direction: new Float32Array([0, 1, 0, 1]),
    radiance: new Float32Array([1, 1, 1, 0]),
    ambient: new Float32Array([0.1, 0.1, 0.1]),
  };
  const effect = new VFX({ capacity: 8, initialCount: 8, ...options });
  h.engine.use(effect);
  h.frame();
  return { h, effect, code: billboards(h).at(-1) };
};

test('detail: no detail (or 0) compiles the billboard byte for byte as before', () => {
  const plain = draw({}),
    zero = draw({ detail: 0 });
  assert.doesNotMatch(plain.code, /puffDetail|detailSeed/);
  assert.equal(zero.code, plain.code);
  for (const { h, effect } of [plain, zero]) effect.dispose(), h.cleanup();
});

test("detail: each particle's soft edge moves by the clouds' noise, seeded by its birth angle, through every billboard patch", () => {
  assert.equal(puffDetail, cloudsDetail, 'one noise for puffs and particles');
  const sprite = { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) };
  for (const options of [{}, { texture: sprite }, { lit: {} }, { texture: sprite, lit: {} }]) {
    const { h, effect, code } = draw({ ...options, detail: 0.6 });
    assert.match(code, /@location\(14\) @interpolate\(flat\) detailSeed:u32,/);
    assert.match(code, /o\.detailSeed=bitcast<u32>\(p\.rotation\.x\);/, 'the birth angle: fixed over the life');
    // The harness draws 4x MSAA, so the sample-mask entry shades through the detailed colour.
    assert.match(
      code,
      /fn shade\(i:Out\)->vec4f \{let q=i\.uv\*0\.5\+0\.5;let footprint=max\(length\(dpdx\(q\)\),length\(dpdy\(q\)\)\);return detailed\(i,undetailed\(i\),footprint\);\}/,
    );
    assert.match(code, /fn undetailed\(i:Out\)->vec4f \{/);
    assert.match(code, /fn puffDetail\(uv:vec2f,footprint:f32,s:u32\)/);
    // The shape's own coverage (the disc's, or the sprite's alpha) moves by 0.6 x noise x 4 a (1 - a): an opaque centre
    // and a clear rim stay; the particle's fade and its far-size alpha scale the result as before.
    assert.match(code, /let a=clamp\(c\.a\/max\(i\.color\.a,1e-6\),0\.0,1\.0\);/);
    assert.match(
      code,
      /moved=clamp\(a\+0\.6\*puffDetail\(i\.uv\*0\.5\+0\.5,footprint,i\.detailSeed\)\*4\.0\*a\*\(1\.0-a\),0\.0,1\.0\)/,
    );
    assert.match(code, /return vec4f\(c\.rgb,select\(c\.a\*moved\/a,0\.0,a<=0\.0\)\);/);
    if (options.texture) assert.match(code, /textureSample\(sprite/);
    if (options.lit) assert.match(code, /fn undetailed\(i:Out\)->vec4f \{return lit\(i,unlit\(i\)\);\}/, 'lit inside');
    // Fog wraps the detailed colour.
    effect.setFog({ color: [0.5, 0.5, 0.5], near: 1, far: 50 });
    h.frame();
    const fogged = billboards(h).at(-1);
    assert.match(fogged, /fn shade\(i:Out\)->vec4f \{return fogged\(i,unfogged\(i\)\);\}/);
    assert.match(fogged, /fn unfogged\(i:Out\)->vec4f \{let q=i\.uv\*0\.5\+0\.5;/);
    effect.dispose();
    h.cleanup();
  }
  const { h, effect, code } = draw({ detail: 1 });
  assert.match(code, /a\+1\.0\*puffDetail/, 'a whole number is written as a WGSL float');
  effect.dispose();
  h.cleanup();
});

test('detail: checks its value, refuses mesh, names its entry and is fixed at attach', () => {
  for (const bad of [-0.1, 1.5, NaN, '0.5']) assert.throws(() => new VFX({ detail: bad }), /VFX detail must be 0\.\.1/);
  assert.throws(
    () => new VFX({ detail: 0.5, mesh: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) } }),
    /drop mesh or detail/,
  );
  assert.throws(() => new Base({ detail: 0.5 }, {}), /needs detail from @margoengine\/vfx\/detail: pass \{detail\}/);
  assert.doesNotThrow(() => new Base({ detail: 0.5 }, { detail }));
  const { h, effect } = draw({ detail: 0.6 });
  effect.options.detail = 0.3;
  assert.throws(() => h.frame(), /VFX detail is fixed at attach/);
  effect.options.detail = 0.6;
  h.frame();
  effect.dispose();
  h.cleanup();
});

test('Smoke: its puffs take detail 0.6 by default; detail 0 draws plain discs; the option is checked', () => {
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  const smoke = (o) => Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, ...o });
  for (const [o, want] of [
    [{}, 0.6],
    [{ detail: 0 }, 0],
    [{ detail: 1 }, 1],
  ]) {
    const s = smoke(o);
    assert.equal(s.effect.options.detail, want);
    s.dispose();
  }
  assert.throws(() => smoke({ detail: 2 }), /detail/);
  h.cleanup();
});
