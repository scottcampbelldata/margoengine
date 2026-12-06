// Scatter rings that draw their alpha as coverage (`textures.alphaCoverage`, KB-PROCEDURAL-OAKIMPOSTER1): a broadleaf's
// far boards bake soft alpha, the share of a texel the leaves cover, and a cut at 0.5 turned it binary again, so gaps
// smaller than a texel closed into dark cores. Such a ring draws alpha to coverage on a multisampled target and a hashed
// alpha test (Wyman and McGuire 2017) on one sample and in the shadow casters, and its texels take plain box-filtered
// alpha in the mips, the mean coverage, while the cut rings' texels keep the per-block rescale of KB-SCATTER-MIPCOVER1.
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  mipChain,
  plainTexels,
  checkTextures,
  coverageRings,
  texturedFragment,
  texturedShadow,
  hashedAlphaShader,
  sampleAlpha,
  writesOneColour,
  edgeFadeShader,
  maskShader,
} = await import('../src/maps.ts');

const hash = (x, y) => {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
// 128 x 128: top half small cut-out blobs (alpha 0 or 255), bottom half soft alpha (any value, a texel's coverage).
function atlas() {
  const W = 128,
    H = 128,
    d = new Uint8Array(W * H * 4).fill(255);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      d[(y * W + x) * 4 + 3] =
        y < H / 2 ? (hash(x >> 1, y >> 1) < 0.35 ? 255 : 0) : Math.round(255 * hash(x >> 2, y >> 2) ** 2);
  return { W, H, d };
}
// The 2 x 2 box filter of alpha alone, level by level, as rounded in mipChain.
function boxAlpha(d, W, H) {
  const levels = [Uint8Array.from({ length: W * H }, (_, i) => d[i * 4 + 3])];
  for (let w = W, h = H; w > 1 || h > 1; w >>= 1, h >>= 1) {
    const src = levels[levels.length - 1],
      nw = w >> 1,
      nh = h >> 1,
      out = new Uint8Array(nw * nh);
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++)
        out[y * nw + x] = Math.round(
          (src[y * 2 * w + x * 2] +
            src[y * 2 * w + x * 2 + 1] +
            src[(y * 2 + 1) * w + x * 2] +
            src[(y * 2 + 1) * w + x * 2 + 1]) /
            4,
        );
    levels.push(out);
  }
  return levels;
}

test("a coverage ring's texels take box-filtered alpha in every mip, and the cut ring's texels keep their rescale", () => {
  const { W, H, d } = atlas(),
    // Ring 0 (cut) draws the top half, ring 2 (coverage) the bottom half.
    uvs = [Float32Array.of(0, 0, 1, 0.5), Float32Array.of(0, 0, 1, 0.5), Float32Array.of(0, 0.5, 1, 1)],
    plain = plainTexels(uvs, [false, false, true], W, H),
    chain = mipChain(d, W, H, 'color', 0.5, plain),
    old = mipChain(d, W, H, 'color', 0.5),
    box = boxAlpha(d, W, H);
  assert.equal(
    plain.reduce((s, v) => s + v, 0),
    (W * H) / 2,
  );
  assert.equal(plain[0], 0);
  assert.equal(plain[(H - 1) * W], 1);
  let differs = 0;
  for (let k = 1; H >> k >= 2; k++) {
    const w = W >> k,
      h = H >> k;
    for (let y = h / 2; y < h; y++)
      for (let x = 0; x < w; x++) {
        assert.equal(chain.levels[k][(y * w + x) * 4 + 3], box[k][y * w + x], `mip ${k} texel ${x} ${y}`);
        if (old.levels[k][(y * w + x) * 4 + 3] !== box[k][y * w + x]) differs++;
      }
    // The top half, one block or more tall, is what the old chain made of it: its blocks never reach the bottom half.
    if (h / 2 >= 8)
      for (let i = 0; i < (w * h) / 2; i++)
        assert.equal(chain.levels[k][i * 4 + 3], old.levels[k][i * 4 + 3], `mip ${k} top texel ${i}`);
  }
  // Guard: the cut's rescale moves the soft half's alpha, so without the mask it is not the mean coverage.
  assert.ok(differs > 100, `${differs} soft texels rescaled`);
});

test('plainTexels leaves out a texel any cut ring reaches, and is undefined without a coverage ring', () => {
  const all = [Float32Array.of(0, 0, 1, 1)];
  assert.equal(plainTexels([all[0], all[0], all[0]], [false, false, false], 4, 4), undefined);
  assert.equal(plainTexels([all[0], all[0], all[0]], [false, false, true], 4, 4), undefined);
  const m = plainTexels(
    [Float32Array.of(0, 0, 0.5, 1), all[0], Float32Array.of(0, 0, 1, 1)],
    [false, true, true],
    4,
    4,
  );
  assert.deepEqual([...m], [0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]);
});

test('textures.alphaCoverage is a boolean or three, and needs a baseColor', () => {
  const image = { width: 1, height: 1, data: new Uint8Array(4) },
    t = (alphaCoverage, baseColor = image) => ({ uvs: [0, 0], baseColor, alphaCoverage });
  assert.deepEqual(coverageRings(t([false, false, true])), [false, false, true]);
  assert.deepEqual(coverageRings(t(true)), [true, true, true]);
  assert.deepEqual(coverageRings({ uvs: [0, 0] }), [false, false, false]);
  checkTextures(t([false, false, true]), [1, 1, 1]);
  assert.throws(() => checkTextures(t([true, false]), [1, 1, 1]), TypeError);
  assert.throws(() => checkTextures(t('yes'), [1, 1, 1]), TypeError);
  assert.throws(() => checkTextures({ uvs: [0, 0], alphaCoverage: true }, [1, 1, 1]), TypeError);
});

const lit = `struct Output {@builtin(position) clip:vec4f,@location(0) uv:vec2f,@location(1) position:vec3f,@location(2) color:vec3f,@location(3) material:vec4f}
@fragment fn fragment(i:Output,@builtin(front_facing) front:bool)->@location(0) vec4f {
let facing=front;let n=normalize(i.normal)*select(-1.0,1.0,facing);return vec4f(i.color,1);
}`;
const normal = 'let n=normalize(i.normal)*select(-1.0,1.0,facing);';

test('a coverage ring writes its base alpha as the output alpha with alpha to coverage, and tests it hashed on one sample', () => {
  // The wrap comes last, after every other edit of the stage (the contact stages look for core's fragment by name).
  const samples = sampleAlpha(texturedFragment(lit, 0.5, normal, 'samples'));
  assert.ok(writesOneColour(lit));
  assert.match(samples, /^var<private> scatterAlpha:f32=1\.0;/);
  assert.doesNotMatch(samples, /discard/);
  // Magnified soft texels are drawn binary a pixel in their edge-crossing share (`scatterSharp`).
  assert.match(samples, /let surfAlpha=scatterSharp\(i\.uv,suv1,suv2,surfBase\.a\);.*scatterAlpha=surfAlpha;/);
  assert.ok(samples.includes('fn scatterSharp(uv:vec2f,d1:vec2f,d2:vec2f,a:f32)->f32'));
  assert.ok(samples.includes('fn scatterPcg(c:vec2u)->f32'));
  // Minified, the trilinear tent's two-pixel edges are read instead as a box a pixel wide on average a axis
  // (`scatterSpan`, KB-PROCEDURAL-OAKIMPOSTER1): one texel or its level L + 1 pair a axis, on level floor(log2 rate).
  assert.ok(samples.includes('fn scatterSpan(uv:vec2f,dims:vec2f,rate:f32,ru:f32,rv:f32)->f32'));
  assert.match(samples, /let lv=min\(floor\(log2\(rate\)\),/);
  assert.match(samples, /if\(rate>1\.0\)\{return scatterSpan\(uv,dims,rate,ru,rv\);\}\n if\(!\(rate<1\.0\)/);
  assert.equal(samples.match(/textureLoad\(scatterBase,/g)?.length, 4);
  assert.match(samples, /fn scatterSampled\(i:Output,front:bool\)->vec4f \{/);
  assert.match(
    samples,
    /->@location\(0\) vec4f \{let c=scatterSampled\(i,front\);return vec4f\(c\.rgb,scatterAlpha\);\}/,
  );
  assert.equal(samples.split('@fragment').length, 2);
  const hashed = texturedFragment(lit, 0.5, normal, 'hashed');
  assert.match(hashed, /let surfAlpha=surfBase\.a;if\(surfAlpha<scatterHashed\(i\.uv\)\)\{discard;\}/);
  assert.match(hashed, /fn scatterHashed\(uv:vec2f\)->f32/);
  // A stage of another output (a capture's) cannot carry alpha to coverage: Scatter tests it hashed.
  const captured = lit.replace('->@location(0) vec4f', '->MargoSSR');
  assert.ok(!writesOneColour(captured));
  assert.throws(() => sampleAlpha(captured), TypeError);
  // The cut ring is unchanged.
  assert.match(texturedFragment(lit, 0.5, normal), /if\(surfBase\.a<0\.500000\)\{discard;\}/);
});

test('textures.edgeFade fades a coverage ring by its face against the eye, on 4 samples and on 1, and needs a coverage ring', () => {
  // Edge-on far boards drew their texels stretched into light streaks (KB-PROCEDURAL-OAKIMPOSTER1, 2026-11-29).
  const samples = texturedFragment(lit, 0.5, normal, 'samples', true),
    hashed = texturedFragment(lit, 0.5, normal, 'hashed', true),
    keep = `*scatterEdgeKeep(i.uv,suv1,suv2,${edgeFadeShader});`;
  assert.equal(
    edgeFadeShader,
    'min(1.0,1.7320508*abs(dot(normalize(cross(sdp1,sdp2)),normalize(frame.eye.xyz-i.position))))',
  );
  for (const [code, alpha] of [
    [samples, 'scatterSharp(i.uv,suv1,suv2,surfBase.a)'],
    [hashed, 'surfBase.a'],
  ]) {
    const fade = `let surfAlpha=${alpha}${keep}`;
    assert.ok(code.includes(fade), code);
    assert.ok(code.includes('fn scatterEdgeKeep(uv:vec2f,d1:vec2f,d2:vec2f,fade:f32)->f32'));
    // The keep threshold is the normal map's alpha, loaded unfiltered from the level of texels a pixel or more.
    assert.match(code, /textureLoad\(scatterNormal,at,i32\(lod\)\)\.a\*255\.0\)\+0\.5\)\/256\.0<fade/);
    // The face normal comes from the position derivatives the stage takes first.
    assert.ok(code.indexOf('let sdp2=dpdy(i.position);') < code.indexOf(fade));
  }
  assert.match(samples, /scatterAlpha=surfAlpha;/);
  assert.match(hashed, /if\(surfAlpha<scatterHashed\(i\.uv\)\)\{discard;\}/);
  // Off, and on a cut ring, nothing fades.
  assert.ok(!texturedFragment(lit, 0.5, normal, 'samples').includes(edgeFadeShader));
  assert.ok(!texturedFragment(lit, 0.5, normal, undefined, true).includes('surfAlpha'));
  const image = { width: 1, height: 1, data: new Uint8Array(4) },
    t = { uvs: [0, 0], baseColor: image, normal: image };
  checkTextures({ ...t, alphaCoverage: [false, false, true], edgeFade: true }, [1, 1, 1]);
  assert.throws(() => checkTextures({ ...t, edgeFade: true }, [1, 1, 1]), TypeError);
  assert.throws(() => checkTextures({ ...t, alphaCoverage: true, edgeFade: 1 }, [1, 1, 1]), TypeError);
  // The thresholds live in the normal map's alpha: no normal map, no fade.
  assert.throws(
    () => checkTextures({ uvs: [0, 0], baseColor: image, alphaCoverage: true, edgeFade: true }, [1, 1, 1]),
    TypeError,
  );
});

test("with edgeFade the normal map's mips pick their alpha, so the keep thresholds stay evenly spread on every level", () => {
  // Averaged, the thresholds of a level crowd round the middle (a mean of four even draws), so faded boards kept nearly
  // every card where the fade was over a half and almost none under it, once minified (KB-PROCEDURAL-OAKIMPOSTER1).
  const W = 64,
    d = new Uint8Array(W * W * 4);
  for (let k = 0; k < W * W; k++)
    (d[k * 4] = 128), (d[k * 4 + 1] = 128), (d[k * 4 + 2] = 255), (d[k * 4 + 3] = (k * 151 + (k >> 6) * 37) & 255);
  const share = (level, lo, hi) => {
    let n = 0;
    for (let q = 3; q < level.length; q += 4) if (level[q] >= lo && level[q] < hi) n++;
    return n / (level.length / 4);
  };
  const picked = mipChain(d, W, W, 'normal', 0, undefined, true),
    averaged = mipChain(d, W, W, 'normal');
  for (const level of [1, 2, 3]) {
    // The first texel of each block, and the normals still averaged and renormalised.
    const n = W >> level;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++)
        assert.equal(
          picked.levels[level][(y * n + x) * 4 + 3],
          picked.levels[level - 1][(y * 2 * (n * 2) + x * 2) * 4 + 3],
        );
    assert.ok(Math.abs(share(picked.levels[level], 0, 64) - 0.25) < 0.08, `level ${level}`);
    assert.ok(share(averaged.levels[level], 0, 64) < 0.1, `level ${level} averaged`);
    assert.deepEqual([...picked.levels[level].subarray(0, 3)], [...averaged.levels[level].subarray(0, 3)]);
  }
});

test('a coverage ring casts hashed shadows', () => {
  const code = `@vertex fn vertex(@location(0) p:vec3f,@location(1) n:vec3f,)->@builtin(position) @invariant vec4f {
 return frame.light*vec4f(p,1);
}`;
  assert.match(texturedShadow(code, 0.5, true), /\.a<scatterHashed\(i\.uv\)\)\{discard;\}/);
  assert.match(texturedShadow(code, 0.5), /\.a<0\.500000\)\{discard;\}/);
});

test('the hashed threshold blended between two scales is uniform again (Wyman and McGuire 2017, section 4)', () => {
  // The WGSL lines that flatten the blend, run as they are written.
  const body = /let a=max[\s\S]*?return/.exec(hashedAlphaShader)[0].replace(/return$/, 'return c;'),
    correct = new Function('x', 'f', 'select', 'max', 'min', body),
    select = (no, yes, c) => (c ? yes : no);
  for (const f of [0.1, 0.3, 0.5, 0.8]) {
    const bins = new Array(10).fill(0),
      n = 100000;
    for (let k = 0; k < n; k++) {
      const x = hash(k, 1) * (1 - f) + hash(k, 2) * f,
        c = correct(x, f, select, Math.max, Math.min);
      bins[Math.min(9, Math.floor(c * 10))]++;
    }
    for (const b of bins) assert.ok(Math.abs(b / n - 0.1) < 0.006, `f ${f}: ${bins.map((v) => v / n).join(' ')}`);
  }
});

test('KB-SCATTER-A2CLAYERS1: on WebGPU a coverage ring writes its own sample mask, so layers pass light independently', () => {
  // Hardware alpha to coverage gave every layer at a pixel the same samples: two layers of 0.5 covered 0.5.
  const masked = sampleAlpha(texturedFragment(lit, 0.5, normal, 'samples'), 4);
  assert.match(masked, /^var<private> scatterAlpha:f32=1\.0;var<private> scatterSalt:u32=0u;/);
  assert.match(masked, /scatterAlpha=surfAlpha;scatterSalt=scatterCell\(i\.uv,suv1,suv2\);/);
  assert.ok(masked.includes('struct ScatterSamples {@location(0) color:vec4f,@builtin(sample_mask) mask:u32}'));
  assert.ok(
    masked.includes(
      '->ScatterSamples {let c=scatterSampled(i,front);return ScatterSamples(vec4f(c.rgb,scatterAlpha),scatterMask(scatterAlpha,scatterSalt,4u));}',
    ),
  );
  assert.ok(masked.includes('fn scatterMask(a:f32,salt:u32,n:u32)->u32'));
  // Without a sample count (the WebGL2 layer, which has no written mask) the hardware's alpha to coverage stays.
  assert.doesNotMatch(sampleAlpha(texturedFragment(lit, 0.5, normal, 'samples')), /sample_mask/);
  // The mask's rule as written, run on the CPU over every salt: k = floor(a n + u) samples, rotated by r.
  assert.ok(maskShader.includes('let u=f32(salt&0xfffu)*(1.0/4096.0);let r=(salt>>12u)%n;'));
  assert.ok(maskShader.includes('let k=min(n,u32(max(0.0,floor(clamp(a,0.0,1.0)*f32(n)+u))));'));
  assert.ok(maskShader.includes('return ((m<<r)|(m>>(n-r)))&full;'));
  const mask = (a, salt, n) => {
      const u = (salt & 0xfff) / 4096,
        r = (salt >>> 12) % n,
        k = Math.min(n, Math.max(0, Math.floor(Math.min(1, Math.max(0, a)) * n + u))),
        full = (1 << n) - 1,
        m = (1 << k) - 1;
      return ((m << r) | (m >>> (n - r))) & full;
    },
    bits = (m) => m.toString(2).replaceAll('0', '').length;
  for (const n of [4, 8])
    for (const a of [0.1, 0.25, 0.5, 0.63, 0.75, 0.9]) {
      // Each sample's chance over the salts is a; two layers of independent salts cover 1 - (1 - a)^2 of the samples.
      const salts = [];
      // 24-bit salts, as `scatterCell` returns, spread over the range.
      for (let i = 0; i < 4096; i++) salts.push(Math.imul(i, 0x9e3779b1) >>> 8);
      const each = new Array(n).fill(0);
      let one = 0;
      for (const s of salts) {
        const m = mask(a, s, n);
        one += bits(m);
        for (let b = 0; b < n; b++) if (m & (1 << b)) each[b]++;
      }
      assert.ok(
        Math.abs(one / (salts.length * n) - a) < 0.003,
        `n ${n}, a ${a}: one layer ${one / (salts.length * n)}`,
      );
      for (const c of each)
        assert.ok(Math.abs(c / salts.length - a) < 0.02, `n ${n}, a ${a}: a sample ${c / salts.length}`);
      let two = 0,
        pairs = 0;
      for (let i = 0; i < salts.length; i += 3)
        for (let j = 1; j < salts.length; j += 41) {
          two += bits(mask(a, salts[i], n) | mask(a, salts[j], n));
          pairs++;
        }
      const want = 1 - (1 - a) ** 2;
      assert.ok(
        Math.abs(two / (pairs * n) - want) < 0.01,
        `n ${n}, a ${a}: two layers ${two / (pairs * n)}, want ${want}`,
      );
    }
});
