// Light through leaves (2026-11-29, KB-SCATTER-LEAFLIGHT1): a tree's foliage lit from behind drew black, since nothing
// but grass blades passed any sunlight. Leaf cards now take a diffuse transmission lobe in core's direct light, so the
// sun's shadows apply to it, and the shadow lookup of a leaf lit from behind steps toward the sun.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry, PbrMaterial } from '@margoengine/core';
import { Scatter } from '../dist/index.js';
import { GrassScatter } from '../dist/grass.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { wgsl } from '../../core/src/shaders.ts';

const card = new Geometry([-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 1, 2]);
const textures = (alphaCutoff) => ({
  uvs: new Float32Array([0, 0, 1, 0, 0.5, 1]),
  baseColor: { width: 2, height: 2, data: new Uint8Array(16).fill(255) },
  ...(alphaCutoff ? { alphaCutoff } : {}),
});
// Core's shader as an attached Shadows leaves it.
const lookup = 'shadowLit(direct,i.position,i.normal*select(-1.0,1.0,facing))';
const shadowed = wgsl.replace('let linear=direct*', `let linear=${lookup}*`);

/** The lit module's text for a scatter of `options`, under a shader a Shadows patched unless another is given. */
function lit(options, Kind = Scatter, shader = shadowed) {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = shader;
  h.context.bindings = [];
  const effect = Kind === Scatter ? new Scatter(card, { count: 4, ...options }) : new Kind({ count: 4, ...options });
  h.engine.use(effect);
  h.engine.frameGraph.execute(h.context);
  const code = h.pipelines.find((p) => p.fragment).vertex.module.code;
  effect.dispose();
  return code;
}
const leaves = { material: new PbrMaterial(), textures: textures(0.5) };
const lightSide = 'shadowLit(direct,i.position,i.normal*select(-1.0,1.0,dot(i.normal,l)>=0.0))';

test('leaf cards pass sunlight by default, inside the shadowed direct light', () => {
  const code = lit(leaves);
  assert.match(code, /let direct=scatterLeaf\(i\.position,v,l,surfColor,surfMetal\)\+/);
  assert.match(code, /vec3f\(1\.090900,1\.172600,0\.000000\)/, 'the measured green leaf');
  // The card's own face decides which side the sun is on: its shading normals lean out of the crown.
  assert.match(code, /let c=cross\(dpdx\(p\),dpdy\(p\)\);let face=c\*\(select\(-1\.0,1\.0,dot\(c,v\)>=0\.0\)/);
  assert.match(code, /let lobe=max\(-dot\(face,l\),0\.0\);/, 'only from the side away from the viewer');
  assert.match(code, /\*lobe\/3\.14159265\);\}/);
  assert.ok(code.includes(lightSide), 'the shadow lookup steps toward the sun');
  assert.equal(code.match(/let linear=([^;]+);/)[1].includes('scatterLeaf'), false, 'not added past the shadows');
});

test('solid, one-sided and uncut surfaces pass none unless asked; false turns it off', () => {
  for (const options of [
    { material: new PbrMaterial() },
    // A map without a stated cut-off (a bark): masked by the default, yet not taken for leaves.
    { material: new PbrMaterial(), textures: textures(0) },
    { material: new PbrMaterial({ doubleSided: false }), textures: textures(0.5) },
    { ...leaves, leafTransmission: false },
  ]) {
    const code = lit(options);
    assert.doesNotMatch(code, /scatterLeaf/);
    assert.ok(code.includes(lookup), 'the lookup as before');
  }
  assert.match(
    lit({ material: new PbrMaterial(), leafTransmission: true }),
    /scatterLeaf\(i\.position,v,l,i\.color,i\.material\.y\)/,
  );
  assert.match(lit({ ...leaves, leafTransmission: [0.5, 0.25, 0] }), /vec3f\(0\.500000,0\.250000,0\.000000\)/);
});

test('a receiver that looks up along the vertex normal turns to the light side too', () => {
  const plain = wgsl.replace('let linear=direct*', 'let linear=shadowLit(direct,i.position,i.normal)*');
  assert.ok(lit(leaves, Scatter, plain).includes(lightSide));
});

test('without shadows nothing says whether the sun reaches a leaf, and none passes', () => {
  for (const options of [leaves, { ...leaves, leafTransmission: true }])
    assert.doesNotMatch(lit(options, Scatter, wgsl), /scatterLeaf/);
});

test('leafTransmission is checked', () => {
  const material = new PbrMaterial();
  for (const leafTransmission of [[1, 1], [1, 1, 5], [-1, 0, 0], [NaN, 0, 0], 1])
    assert.throws(() => new Scatter(card, { material, leafTransmission }), {
      name: 'RangeError',
      message: /true, false or three numbers/,
    });
  for (const options of [{ leafTransmission: true }, { material, blades: {}, leafTransmission: true }])
    assert.throws(() => new Scatter(card, options), { name: 'RangeError', message: /needs a material; blades take/ });
});

// KB-SCATTER-LEAFBACKLIT1: with the sun behind a forest, the shadow map's texels were wider than a crown, so every
// leaf on a crown's near side glowed and the crowns flattened. crownLight takes the crown's own leaves into account.
const crown = { height: 6, radius: [5, 4], extinction: 0.2, mass: 1.7 };
test("a crown's own leaves between the sun and a leaf dim its leaf light, from the crown's material vectors", () => {
  const code = lit({ ...leaves, crownLight: crown });
  assert.match(code, /let direct=scatterLeaf\(i\.position,v,l,surfColor,surfMetal,i\.crownOut,i\.crownCard\)\+/);
  // The envelope's path, then the card's own mass: the way out of it is the face mirrored about the blended normal.
  // Their product is the chance the card's line to the sun is open; the card is in a sunfleck or not.
  assert.match(code, /let out=2\.0\*dot\(n,side\)\*n-side;/);
  assert.match(code, /select\(0\.0,1\.0,card\.y<crown\.w\*exp\(-card\.x\*max\(-dot\(out,l\),0\.0\)\)\)/);
  assert.match(code, /o\.crownOut=vec4f\(scatterTurn\(n,crownC,crownS,crownUp\),scatterCrownSun\(scatterUnturn\(frame\.light\.xyz,/);
  // The card's number comes from its own normal and its instance's root, so it holds still frame to frame.
  assert.match(
    code,
    /,p,material\[7\]\)\);o\.crownCard=vec2f\(material\[8\]\.x,scatterCrownHash\(bitcast<vec3u>\(n\),bitcast<vec4u>\(data\.position\)\)\);return o;/,
  );
  assert.match(code, /material:array<vec4f,9>/);
  assert.match(code, /crownOut:vec4f,@location\(\d+\) @interpolate\(flat\) crownCard:vec2f/);
  // After the contact vectors: 9 of them with a skyOcclusion crown, so the crown light is 10 and 11.
  const contact = lit({ ...leaves, crownLight: crown, skyOcclusion: { depth: 1, height: 3, crown: { depth: 1, radius: 2, top: 6 } } });
  assert.match(contact, /,p,material\[10\]\)\);o\.crownCard=vec2f\(material\[11\]\.x,/);
  assert.match(contact, /material:array<vec4f,12>/);
  // A single leaf (no crownLight) keeps the lobe as it was.
  assert.doesNotMatch(lit(leaves), /crown/);
});

test('crownLight is checked and needs the leaf light', () => {
  const material = new PbrMaterial();
  for (const crownLight of [
    { ...crown, height: -1 },
    { ...crown, radius: [5] },
    { ...crown, radius: [0, 4] },
    { ...crown, extinction: 101 },
    { ...crown, mass: 21 },
    { ...crown, extinction: NaN },
  ])
    assert.throws(() => new Scatter(card, { ...leaves, crownLight }), { name: 'RangeError', message: /crownLight needs/ });
  assert.throws(() => new Scatter(card, { ...leaves, crownLight: 1 }), { name: 'TypeError' });
  for (const options of [{ material }, { ...leaves, leafTransmission: false }])
    assert.throws(() => new Scatter(card, { ...options, crownLight: crown }), {
      name: 'RangeError',
      message: /needs leafTransmission on/,
    });
});

test('light through grass blades is in the shadowed direct light too', () => {
  const code = lit({ material: new PbrMaterial(), blades: { translucency: 0.6 } }, GrassScatter);
  assert.match(code, /let direct=foliageTranslucency\([^;]+i\.transl\)\*vec3f\(1\.0909,1\.1726,0\.0\)\*i\.color\+/);
  assert.ok(code.includes(lightSide));
  assert.equal(code.match(/let linear=([^;]+);/)[1].includes('foliageTranslucency'), false);
});
