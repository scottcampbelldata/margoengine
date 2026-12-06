// KB-SCATTER-TEXTUREDLOD1: an imposter of a glTF source with KHR_materials_diffuse_transmission keeps the light
// through it. gltf/pbr splits such a surface's diffuse into reflection, base x (1 - factor), and transmission, the
// transmission colour x factor lit from behind; a bake that kept the base colour alone drew the far copies of
// Khronos's DiffuseTransmissionPlant without their red backlit leaves (strip error 11.64 against a 3 x 3 supersampled
// whole field, where whole copies at 1x score 10.08). The look is proved on a GPU in
// packages/scatter/test/textured.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Imposter, bakeShader, imposterShader, imposterLighting } from '../dist/index.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { checkWGSL } from '../../webgl2-compat/dist/wgsl.js';

const fragment =
  '@fragment fn fragment(i:Out,@builtin(front_facing) front:bool)->@location(0) vec4f {\n  let s=surface(i,front); return x;}';

test('the bake splits a transmissive surface: albedo base x (1 - factor), a fifth pass its transmission colour x factor', () => {
  const extended = bakeShader(
    `struct Surface {base:vec4f, n:vec3f, roughness:f32, metal:f32, occlusion:f32, emissive:vec3f, sh:vec4f, ir:vec4f, at:vec4f, dt:vec4f}\n${fragment}`,
    2,
  );
  assert.ok(extended.includes('fn lod_dt(s:Surface)->vec4f {return s.dt;}'), 'an extended surface reads its dt');
  assert.ok(extended.includes('if(lod_bake.x>3.5){return vec4f(dt.rgb*dt.w,1.0);}'), 'mode 4: the light through it');
  assert.ok(
    extended.includes('if(lod_bake.x<0.5){return vec4f(s.base.rgb*(1.0-dt.w),1.0);}'),
    'mode 0: the reflected share',
  );
  assert.ok(extended.includes('if(lod_bake.x<5.0){return lod_bake_out('), 'every pass returns early');
  const plain = bakeShader(
    `struct Surface {base:vec4f, n:vec3f, roughness:f32, metal:f32, occlusion:f32, emissive:vec3f}\n${fragment}`,
    2,
  );
  assert.ok(plain.includes('fn lod_dt(s:Surface)->vec4f {return vec4f(0.0);}'), 'a plain surface passes no light');
});

test('the draw lights the transmission colour from behind, in the direct light and the sky fill', () => {
  assert.ok(imposterShader.includes('@group(0) @binding(11) var transmitMap:texture_2d<f32>;'));
  assert.ok(
    imposterShader.includes('(albedo*lobe+through*back)/3.14159265'),
    'direct: max(-n.l, 0) on the transmission colour',
  );
  assert.ok(
    imposterShader.includes('through*(1.0-metal)*mix(vec3f(0.35,0.3,0.25),vec3f(1.0),clamp(-spread*nn.y*0.5+0.5'),
  );
  assert.doesNotThrow(() => checkWGSL(imposterShader));
  // An effect's direct hook still wraps the whole direct term, the light through included.
  const lit = imposterLighting([
    {
      pbr: (group) => ({
        declarations: `@group(${group}) @binding(0) var<uniform> fakeShadow:vec4f;`,
        direct: (direct) => `${direct}*fakeShadow.x`,
      }),
      bindings: () => [],
    },
  ]);
  assert.ok(lit.includes('direct=direct*fakeShadow.x;'));
  assert.doesNotThrow(() => checkWGSL(lit));
});

test('fromData keeps a transmission atlas of the right size; without one the draw reads a black texel', () => {
  const h = optionalGPU(),
    size = 4 * 16,
    data = {
      frames: 4,
      frameSize: 16,
      center: [0, 0.5, 0],
      radius: 1,
      shading: 'gltf',
      color: new Uint8Array(size * size * 4),
      normal: new Uint16Array(size * size * 4),
      transmit: new Uint8Array(size * size * 4).fill(128),
    };
  const kept = Imposter.fromData(h.engine, data);
  assert.equal(kept.transmit.width, size);
  assert.equal(kept.transmit.format, 'rgba8unorm-srgb');
  const none = Imposter.fromData(h.engine, { ...data, transmit: undefined });
  assert.equal(none.transmit.width, 1);
  assert.throws(() => Imposter.fromData(h.engine, { ...data, transmit: new Uint8Array(4) }), TypeError);
  kept.dispose();
  assert.equal(kept.transmit, undefined, 'dispose releases it');
});
