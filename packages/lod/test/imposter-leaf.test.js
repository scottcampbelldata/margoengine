// KB-SCATTER-IMPOSTERLEAF1: a foliage bake of `leafTransmission` parts keeps a leaf atlas (the mean face toward each
// view, its resultant length and the texel's share on leaves) so scatter's far ring can light leaves from behind as
// their meshes are lit. The bake itself is in lod.test.js; the faces are proved on a GPU in
// imposter-leaf-check.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Imposter, bakeShader } from '../dist/index.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

test('the bake has a leaf pass: the card face toward the view and the part flag from its second uvs', () => {
  const head = 'struct Out {@builtin(position) clip:vec4f,@location(0) position:vec3f,@location(3) uv:vec4f}\n';
  const out = bakeShader(
    `${head}@fragment fn fragment(i:Out,@builtin(front_facing) front:bool)->@location(0) vec4f {\n  let s=surface(i,front); return x;}`,
    2,
  );
  assert.ok(out.includes('let lod_face=-cross(dpdx(i.position),dpdy(i.position));'));
  assert.ok(out.includes('if(lod_bake.x<5.0){return lod_bake_out(s,i.clip.z,lod_face,i.uv.z);}'));
  assert.match(out, /if\(lod_bake\.x>2\.5\)\{return vec4f\(lod_encode\(/);
});

test('fromData keeps a leaf atlas only with a foliage bake of the right size', () => {
  const h = optionalGPU(),
    size = 4 * 16,
    data = {
      frames: 4,
      frameSize: 16,
      center: [0, 0.5, 0],
      radius: 1,
      shading: 'core',
      foliage: true,
      color: new Uint8Array(size * size * 4),
      normal: new Uint16Array(size * size * 4),
      emissive: new Uint8Array(size * size * 4),
      leaf: new Uint8Array(size * size * 4),
    };
  assert.equal(Imposter.fromData(h.engine, data).leafy, true);
  assert.equal(Imposter.fromData(h.engine, { ...data, leaf: undefined }).leafy, false);
  assert.throws(() => Imposter.fromData(h.engine, { ...data, leaf: new Uint8Array(4) }), TypeError);
  assert.throws(() => Imposter.fromData(h.engine, { ...data, foliage: false, emissive: undefined }), TypeError);
});
