// KB-SCATTER-WEATHERFADE1: weather's surface entries (snow, puddles) rename core's fragment input to `weatherIn` and copy
// it to a mutable `var i`. A fading scatter then put its dither line (and blades their colour clamp) straight after the
// fragment's opening brace, ahead of that copy, naming an `i` that did not exist yet: on a snow-covered valley every
// fading scatter failed to compile ("unresolved value 'i'", Last Train C10 and C20). Scatter now adds its lines after
// the copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { box, PbrMaterial } from '@margoengine/core';
import { Scatter } from '../dist/index.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { wgsl } from '../../core/src/shaders.ts';

// Core's mesh shader as weather's snow leaves it: the input renamed and copied first (weather/src/scene-patch.ts).
const snowy = wgsl.replace(
  /@fragment fn fragment\(i:Output,([^)]*)\)([^{]*)\{/,
  (_, rest, tail) =>
    `@fragment fn fragment(weatherIn:Output,${rest})${tail}{var i=weatherIn;{let n0=normalize(i.normal);i.color=mix(i.color,vec3f(1.0),0.5*n0.y);}`,
);

const fragments = (shader, options) => {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = shader;
  h.context.bindings = [];
  const effect = new Scatter([box(), box(0.5), box(0.25)], { count: 64, ...options });
  h.engine.use(effect);
  h.engine.frameGraph.execute(h.context);
  const code = h.pipelines.filter((p) => p.fragment).map((p) => p.vertex.module.code);
  effect.dispose();
  return code.map((c) => c.slice(c.indexOf('@fragment fn fragment')));
};

test('on a weather-patched shader a fading scatter adds its lines after the input copy, so `i` exists', () => {
  assert.notEqual(snowy, wgsl, 'the stand-in for weather patched core');
  const lit = fragments(snowy, { lodFade: 2, blades: {}, material: new PbrMaterial({ doubleSided: true }) });
  assert.ok(lit.length > 0);
  let dithered = 0;
  for (const code of lit) {
    const copy = code.indexOf('var i=weatherIn;');
    assert.ok(copy > 0, 'weather copy kept');
    const head = code.slice(0, copy);
    assert.doesNotMatch(head.slice(head.indexOf('{')), /\bi\./, 'nothing reads i before the copy');
    if (code.includes('lodVisible(i.clip.xy,i.lodFade)')) {
      dithered++;
      assert.ok(code.indexOf('lodVisible(i.clip.xy') > copy);
    }
    assert.ok(code.indexOf('i.color=max(i.color') > copy, 'the blades clamp their colour after the copy too');
  }
  assert.ok(dithered > 0, 'the band share dithers');
});

test('on core shader as it is, the dither line still opens the fragment function', () => {
  const [code] = fragments(wgsl, { lodFade: 2, material: new PbrMaterial() }).filter((c) => c.includes('lodVisible'));
  assert.match(
    code,
    /^@fragment fn fragment\(i:Output,[^{]*\{\n if\(!lodVisible\(i\.clip\.xy,i\.lodFade\)\)\{discard;\}/,
  );
});
