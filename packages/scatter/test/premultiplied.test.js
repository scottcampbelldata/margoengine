// A coverage ring's colour is filtered premultiplied by its alpha (KB-PROCEDURAL-OAKIMPOSTER1). The sampler's
// trilinear colour mixed the empty board texels' fill into the leaves' edges, read once a pixel, so a far crown drew
// 1.1 to 1.7 percent darker than its near tree. Scatter now premultiplies the coverage rings' texels in linear light
// before the mips and the fragment divides by the filtered alpha, so a partly covered texel's colour is its covered
// texels' mean.
import test from 'node:test';
import assert from 'node:assert/strict';

const { chainsOf, premultiplied, texturedFragment } = await import('../src/maps.ts');

const lin = (b) => {
  const v = b / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

test('premultiplied scales a plain texel colour by its alpha in linear light and leaves the rest', () => {
  const data = new Uint8Array([200, 100, 50, 128, 200, 100, 50, 128]),
    out = premultiplied(data, new Uint8Array([1, 0]));
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(lin(out[c]) - lin(data[c]) * (128 / 255)) < 0.006, `channel ${c}`);
  assert.equal(out[3], 128);
  assert.deepEqual([...out.subarray(4)], [200, 100, 50, 128]);
  // The input is not touched.
  assert.deepEqual([...data.subarray(0, 4)], [200, 100, 50, 128]);
});

test("a coverage ring's mip colour divided by its alpha is the covered texels' colour, not the fill's", () => {
  // Two opaque red texels beside two empty texels filled green (the fill a board bake leaves in an empty texel).
  const red = [255, 0, 0, 255],
    fill = [0, 255, 0, 0],
    baseColor = { width: 2, height: 2, data: new Uint8Array([...red, ...fill, ...fill, ...red]) },
    uvs = [new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])],
    soft = chainsOf({ uvs: [0, 0], baseColor, alphaCoverage: true }, uvs).base.levels[1],
    cut = chainsOf({ uvs: [0, 0], baseColor }, uvs).base.levels[1],
    a = soft[3] / 255;
  assert.ok(Math.abs(a - 0.5) < 0.01, `alpha ${a}`);
  assert.ok(Math.abs(lin(soft[0]) / a - 1) < 0.02, `red ${lin(soft[0]) / a}`);
  assert.ok(lin(soft[1]) / a < 0.01, `green ${lin(soft[1]) / a}`);
  // Without coverage (the 0.5 cut) the colour is not premultiplied: its mip is the plain mean, half green.
  assert.ok(Math.abs(lin(cut[1]) - 0.5) < 0.02, `cut green ${lin(cut[1])}`);
});

const lit = `struct Output {@builtin(position) clip:vec4f,@location(0) uv:vec2f,@location(1) position:vec3f,@location(2) color:vec3f,@location(3) material:vec4f}
@fragment fn fragment(i:Output,@builtin(front_facing) front:bool)->@location(0) vec4f {
let facing=front;let n=normalize(i.normal)*select(-1.0,1.0,facing);return vec4f(i.color,1);
}`;
const normal = 'let n=normalize(i.normal)*select(-1.0,1.0,facing);';

test('a coverage ring divides its filtered colour by its filtered alpha; a cut ring does not', () => {
  const divide = 'var surfColor=min(surfBase.rgb/max(surfBase.a,0.0039216),vec3f(1.0))*i.color;';
  assert.ok(texturedFragment(lit, 0.5, normal, 'samples').includes(divide));
  assert.ok(texturedFragment(lit, 0.5, normal, 'hashed').includes(divide));
  const plain = texturedFragment(lit, 0.5, normal);
  assert.ok(!plain.includes(divide));
  assert.ok(plain.includes('var surfColor=surfBase.rgb*i.color;'));
});
