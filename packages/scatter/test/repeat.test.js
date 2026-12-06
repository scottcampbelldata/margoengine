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
  assert.match(
    tiled,
    /let sraw1=dpdx\(i\.uv\)\*vec2f\(0\.5000000,0\.8125000\);let sraw2=dpdy\(i\.uv\)\*vec2f\(0\.5000000,0\.8125000\);/,
  );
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
  assert.equal(
    plainTexels([corner, tile, corner], [false, true, false], 8, 8)[7 * 8],
    1,
    'plain uvs spill past the region',
  );
  const outline = regionOutline(tile, [0, 1, 2, 0, 2, 3], 8, 8, region);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) assert.equal(outline[y * 8 + x], x >= 4 && y < 7 ? 1 : 0, `outline ${x},${y}`);
  // The far share of the repeated ring lands on its region's texels.
  const t = {
    uvs: [corner, tile, corner],
    alphaCoverage: [false, true, false],
    coverageFar: [undefined, 0.8, undefined],
  };
  const within = farShares(
    { ...t, repeat: [undefined, region, undefined] },
    [corner, tile, corner],
    [undefined, [0, 1, 2, 0, 2, 3], undefined],
    soft,
    8,
    8,
  );
  assert.deepEqual(within.groups[0].mask, outline);
});

// Scatter `textures.outline` (KB-PROCEDURAL-SHOOTSCALE3, second half): a repeat alone carries the shoots life size but
// fills a bough to its triangle's straight edges (the frames showed near-solid plates); an outline region read once
// over whole copies carries the bough's ragged outline at the bough's size, its alpha times the repeat's.
const outline = { region: [0, 0, 0.5, 0.5], copies: [3, 2] };

test('textures.outline is three { region, copies } on rings that repeat, copies whole numbers', () => {
  const r =
    (o, repeat = [undefined, region, undefined]) =>
    () =>
      new Scatter(card(), options({ uvs, repeat, outline: o }));
  assert.doesNotThrow(r([undefined, outline, undefined]));
  assert.doesNotThrow(r(undefined));
  assert.throws(r([outline, undefined, undefined]), /outline/, 'a ring without a repeat region');
  assert.throws(() => new Scatter(card(), options({ uvs, outline: [undefined, outline, undefined] })), /outline/);
  assert.throws(r([undefined, { ...outline, copies: [2.5, 2] }, undefined]), /outline/);
  assert.throws(r([undefined, { ...outline, copies: [0, 2] }, undefined]), /outline/);
  assert.throws(r([undefined, { ...outline, copies: [2] }, undefined]), /outline/);
  assert.throws(r([undefined, { ...outline, region: [0.5, 0, 0.5, 1] }, undefined]), /outline/);
  assert.throws(r([undefined, outline]), /outline/);
});

test("an outlined ring's every alpha read is the repeat's times the outline's, read once over the copies", () => {
  const cut = texturedFragment(lit, 0.5, normal, undefined, false, region, outline);
  // The outline's uv is the unbroken uv over the copies, its rate that uv's, clamped inside its region like the fold.
  assert.match(cut, /let souv=clamp\(i\.uv\*vec2f\(0\.3333333,0\.5000000\),vec2f\(0\.0\),vec2f\(1\.0\)\);/);
  assert.match(cut, /let sor1=dpdx\(i\.uv\)\*vec2f\(0\.3333333,0\.5000000\)\*vec2f\(0\.5000000,0\.5000000\);/);
  assert.match(cut, /let socap=min\(1\.0,0\.25\*min\(vec2f\(0\.5000000,0\.5000000\)\.x\*sdim\.x,/);
  assert.match(
    cut,
    /let sout=textureSampleGrad\(scatterBase,scatterSampler,clamp\(vec2f\(0\.0000000,0\.0000000\)\+souv\*vec2f\(0\.5000000,0\.5000000\),/,
  );
  assert.match(cut, /if\(surfBase\.a\*sout<0\.500000\)\{discard;\}/);
  const samples = texturedFragment(lit, 0, normal, 'samples', false, region, outline);
  // The colour divides by the repeat's own alpha (its premultiplied texels), not the product.
  assert.match(samples, /surfBase\.rgb\/max\(surfBase\.a,/);
  assert.match(samples, /scatterSharp\(suv,suv1,suv2,surfBase\.a\*sout\)/);
  const hashed = texturedFragment(lit, 0, normal, 'hashed', true, region, outline);
  assert.match(hashed, /let surfAlpha=surfBase\.a\*sout\*scatterEdgeKeep/);
  // Without an outline the repeat's stage is unchanged.
  assert.equal(
    texturedFragment(lit, 0.5, normal, undefined, false, region, undefined),
    texturedFragment(lit, 0.5, normal, undefined, false, region),
  );
  assert.doesNotMatch(texturedFragment(lit, 0.5, normal, undefined, false, region), /sout/);
  const stage =
    '@vertex fn vertex(@location(0) p:vec3f,@location(1) n:vec3f,)->@builtin(position) @invariant vec4f {\n return frame.light*vec4f(p,1.0);\n}';
  assert.match(texturedShadow(stage, 0.5, false, region, outline), /suv1,suv2\)\.a\*sout<0\.500000\)/);
  assert.match(texturedShadow(stage, 0, true, region, outline), /\.a\*sout<scatterHashed\(/);
});

test("an outlined ring's coverage texels and drawn outline take the outline region too", () => {
  // The repeat is the right half's top 6.5 rows; the outline the top-left quarter, read once over the 3 x 2 copies.
  const tile = Float32Array.from([0, 2, 3, 2, 3, 0, 0, 0]),
    none = Float32Array.from([0.9, 0.9, 0.95, 0.9, 0.95, 0.95, 0.9, 0.95]),
    soft = plainTexels(
      [none, tile, none],
      [false, true, false],
      8,
      8,
      [undefined, region, undefined],
      [undefined, outline, undefined],
    );
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      const tiled = x >= 4 && y < 7,
        out = x < 4 && y < 4,
        cut = x === 7 && y === 7;
      assert.equal(soft[y * 8 + x], tiled || out ? 1 : cut ? 0 : 2, `texel ${x},${y}`);
    }
  const t = {
    uvs: [none, tile, none],
    alphaCoverage: [false, true, false],
    coverageFar: [undefined, 0.8, undefined],
    repeat: [undefined, region, undefined],
    outline: [undefined, outline, undefined],
  };
  const far = farShares(t, [none, tile, none], [undefined, [0, 1, 2, 0, 2, 3], undefined], soft, 8, 8);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++)
      assert.equal(far.groups[0].mask[y * 8 + x], (x >= 4 && y < 7) || (x < 4 && y < 4) ? 1 : 0, `far ${x},${y}`);
});

// KB-SCATTER-REPEATMIP1: a repeated region read at a level coarser than the region itself takes texels that straddle
// its edge (the region is not on that level's grid), so grazing faces of repeated conifer boughs drew pale slivers
// of the atlas round the tile. Every read's footprint is held to a quarter of its region's smaller side.
test('a repeated or outlined read never filters past a quarter of its region', () => {
  const stage = texturedFragment(lit, 0.5, normal, undefined, false, region, outline);
  assert.match(
    stage,
    /let scap=min\(1\.0,0\.25\*min\(vec2f\(0\.5000000,0\.8125000\)\.x\*sdim\.x,vec2f\(0\.5000000,0\.8125000\)\.y\*sdim\.y\)\/max\(max\(length\(sraw1\*sdim\),length\(sraw2\*sdim\)\),1e-20\)\);let suv1=sraw1\*scap;let suv2=sraw2\*scap;/,
  );
  assert.match(stage, /let sou1=sor1\*socap;let sou2=sor2\*socap;/);
  // The edge clamp and every read take the held rates, so no level past the cap is read.
  assert.ok(stage.indexOf('let scap=') < stage.indexOf('let sedge='));
  assert.doesNotMatch(stage, /textureSampleGrad\([^)]*sraw/);
  // The cap as the stage computes it: a face whose uv moves a whole region a pixel reads a quarter region.
  const dim = [256, 512],
    s = [0.5, 0.8125],
    raw = [1, 0].map((v, j) => v * s[j] * dim[j]),
    k = Math.min(1, (0.25 * Math.min(s[0] * dim[0], s[1] * dim[1])) / Math.hypot(...raw));
  assert.equal(k * Math.hypot(...raw), 0.25 * 128);
  const vertex =
    '@vertex fn vertex(@location(0) p:vec3f,@location(1) n:vec3f,)->@builtin(position) @invariant vec4f {' +
    String.fromCharCode(10) +
    ' return frame.light*vec4f(p,1.0);' +
    String.fromCharCode(10) +
    '}';
  const shadow = texturedShadow(vertex, 0.5, false, region, outline);
  assert.match(shadow, /let scap=/);
  assert.match(shadow, /let socap=/);
});
