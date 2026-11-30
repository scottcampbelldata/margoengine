// Scatter `textures.repeat` (KB-PROCEDURAL-SHOOTSCALE3): a ring repeats an atlas region across its faces, its uvs in
// copies of the region. Grown conifer boughs mapped the spray cut-out once, so at the hand-over their texels and shoots
// were 6.8 pixels where the near ring's were one; repeated, each copy stays life size. The real-GPU proof is
// maps.browser.mjs (three runs of the region's texels, colour and shadow, both backends).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry, PbrMaterial } from '../../core/dist/index.js';
import { Scatter } from '../dist/index.js';
import { plainTexels, regionOutline, texturedFragment, texturedShadow, farShares } from '../src/maps.ts';

const card = () =>
  new Geometry([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 1, 2, 0, 2, 3]);
const uvs = [0, 1, 3, 1, 3, 0, 0, 0];
const options = (textures) => ({ count: 4, material: new PbrMaterial({ color: [1, 1, 1] }), textures });
const normal = 'let n=normalize(i.normal)*select(-1.0,1.0,facing);';
const lit =
  '@fragment fn fragment(i:Input,@builtin(front_facing) facing:bool)->@location(0) vec4f {\n' +
  ` ${normal}return vec4f(i.color*i.material.x,1.0);}\n`;
const region = [0.5, 0, 1, 0.8125];

test('textures.repeat is three regions inside the map, each u0 < u1 and v0 < v1', () => {
  const r = (repeat) => () => new Scatter(card(), options({ uvs, repeat }));
  assert.throws(r([region, region]), /repeat/);
  assert.throws(r([undefined, [0.5, 0, 0.5, 1], undefined]), /repeat/);
  assert.throws(r([undefined, [0, 0, 1.5, 1], undefined]), /repeat/);
  assert.throws(r([undefined, [0, 0.5, 1, 0.25], undefined]), /repeat/);
  assert.throws(r(region), /repeat/);
  assert.doesNotThrow(r([undefined, region, undefined]));
  assert.doesNotThrow(r(undefined));
});

test('a repeated ring reads the folded uv at the unbroken rate, clamped inside the region', () => {
  const plain = texturedFragment(lit, 0.5, normal),
    tiled = texturedFragment(lit, 0.5, normal, undefined, false, region);
  // Without a region the stage is the one every textured scatter had.
  assert.match(plain, /let surfBase=textureSample\(scatterBase,scatterSampler,i\.uv\);/);
  assert.doesNotMatch(plain, /fract\(i\.uv\)|textureSampleGrad/);
  // The rates are the unbroken uv's, in the region's units, so the level holds across a seam.
  assert.match(tiled, /let suv1=dpdx\(i\.uv\)\*vec2f\(0\.5000000,0\.8125000\);let suv2=dpdy\(i\.uv\)\*vec2f\(0\.5000000,0\.8125000\);/);
  assert.match(
    tiled,
    /let suv=clamp\(vec2f\(0\.5000000,0\.0000000\)\+fract\(i\.uv\)\*vec2f\(0\.5000000,0\.8125000\),vec2f\(0\.5000000,0\.0000000\)\+sedge,/,
  );
  for (const m of ['scatterBase', 'scatterOrm', 'scatterNormal'])
    assert.ok(tiled.includes(`textureSampleGrad(${m},scatterSampler,suv,suv1,suv2)`), `${m} read at the folded uv`);
  assert.doesNotMatch(tiled, /textureSample\(/);
  // Coverage and its mask read the folded uv's texels; the hashed test hashes the unbroken uv.
  const samples = texturedFragment(lit, 0, normal, 'samples', false, region);
  assert.match(samples, /scatterSharp\(suv,suv1,suv2,surfBase\.a\)/);
  assert.match(samples, /scatterCell\(suv,suv1,suv2\)/);
  const hashed = texturedFragment(lit, 0, normal, 'hashed', true, region);
  assert.match(hashed, /scatterEdgeKeep\(suv,suv1,suv2,/);
  assert.match(hashed, /scatterHashed\(\(vec2f\(0\.5000000,0\.0000000\)\+i\.uv\*vec2f\(0\.5000000,0\.8125000\)\)\)/);
});

test('a repeated ring casts through the folded uv', () => {
  const stage =
    '@vertex fn vertex(@location(0) p:vec3f,@location(1) n:vec3f,)->@builtin(position) @invariant vec4f {\n return frame.light*vec4f(p,1.0);\n}';
  const cut = texturedShadow(stage, 0.5, false, region),
    hashed = texturedShadow(stage, 0, true, region);
  assert.match(cut, /fract\(i\.uv\)/);
  assert.match(cut, /if\(textureSampleGrad\(scatterBase,scatterSampler,suv,suv1,suv2\)\.a<0\.500000\)/);
  assert.match(hashed, /scatterHashed\(\(vec2f\(0\.5000000,0\.0000000\)\+i\.uv\*/);
  assert.doesNotMatch(texturedShadow(stage, 0.5), /fract|textureSampleGrad/);
});

test("a repeated ring's coverage texels and drawn outline are its region's", () => {
  // An 8 x 8 map, the region its right half's top 6.5 rows: a ring over three copies covers the region, once.
  // The cut rings take the map's top-left quarter; as plain uvs the three copies took the whole map, cut texels too.
  const tile = Float32Array.from(uvs),
    corner = Float32Array.from([0, 0, 0.25, 0, 0.25, 0.25, 0, 0.25]),
    soft = plainTexels([corner, tile, corner], [false, true, false], 8, 8, [undefined, region, undefined]);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      const inside = x >= 4 && y < 7;
      assert.equal(soft[y * 8 + x], inside ? 1 : x < 2 && y < 2 ? 0 : 2, `texel ${x},${y}`);
    }
  assert.equal(plainTexels([corner, tile, corner], [false, true, false], 8, 8)[7 * 8], 1, "plain uvs spill past the region");
  const outline = regionOutline(tile, [0, 1, 2, 0, 2, 3], 8, 8, region);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) assert.equal(outline[y * 8 + x], x >= 4 && y < 7 ? 1 : 0, `outline ${x},${y}`);
  // The far share of the repeated ring lands on its region's texels.
  const t = { uvs: [corner, tile, corner], alphaCoverage: [false, true, false], coverageFar: [undefined, 0.8, undefined] };
  const within = farShares({ ...t, repeat: [undefined, region, undefined] }, [corner, tile, corner], [undefined, [0, 1, 2, 0, 2, 3], undefined], soft, 8, 8);
  assert.deepEqual(within.groups[0].mask, outline);
});
