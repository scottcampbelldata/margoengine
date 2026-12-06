// Scatter `textures.blendCards` (KB-PROCEDURAL-CONIFERDENSE1): a ring of vertical cards, each carrying a whole crown,
// weights each card's alpha by how squarely the eye (or the light) sees it, a' = 1 - (1 - a)^w, the two cards nearest
// the view sharing w linearly in angle (Jakulin 2000). Three wedge cards drew a far conifer's edge-on card as a line and
// held 0.71 of the near crown's cover. The real-GPU proof is the tele3 meadow frames (far against near conifers).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry, PbrMaterial } from '../../core/dist/index.js';
import { Scatter } from '../dist/index.js';
import { cardShader, cardVertex, maskShader, sampleAlpha, texturedFragment, texturedShadow } from '../src/maps.ts';

const card = () =>
  new Geometry([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 1, 2, 0, 2, 3]);
const uvs = [0, 1, 1, 1, 1, 0, 0, 0];
const image = { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 128]) };
const options = (textures) => ({ count: 4, material: new PbrMaterial({ color: [1, 1, 1] }), textures });
const normal = 'let n=normalize(i.normal)*select(-1.0,1.0,facing);';
const lit =
  '@fragment fn fragment(i:Input,@builtin(front_facing) facing:bool)->@location(0) vec4f {\n' +
  ` ${normal}return vec4f(i.color*i.material.x,1.0);}\n`;

test('textures.blendCards is three card counts, each 0 or 2 to 6, over a baseColor map', () => {
  const r =
    (blendCards, baseColor = image) =>
    () =>
      new Scatter(card(), options({ uvs, ...(baseColor ? { baseColor } : {}), blendCards }));
  assert.throws(r([0, 4]), /blendCards/);
  assert.throws(r([0, 0, 1]), /blendCards/);
  assert.throws(r([0, 0, 7]), /blendCards/);
  assert.throws(r([0, 0, 2.5]), /blendCards/);
  assert.throws(r(4), /blendCards/);
  assert.throws(r([0, 0, 4], null), /baseColor/);
  assert.doesNotThrow(r([0, 0, 4]));
  assert.doesNotThrow(r([2, 6, 0]));
  assert.doesNotThrow(r(undefined));
});

test("a blended ring's vertex stage writes each card's turn from the view, from the posed normal and up axis", () => {
  const stage =
    'struct Output {@builtin(position) clip:vec4f,@location(0) position:vec3f,@location(3) material:vec4f,@location(4) uv:vec2f}\n' +
    '@vertex fn vertex(@location(0) p:vec3f,@location(1) n:vec3f,@builtin(instance_index) index:u32)->Output {\n' +
    ' let data=instances[index];let pose=scatterPose(p,n,data.position,data.rotation,material[3],material[4],frame.eye.xyz,material[2],material[5].y,material[6]);\n' +
    ' var o:Output;o.position=pose.world;o.clip=frame.camera*vec4f(o.position,1);o.normal=pose.normal;return o;\n}\n';
  const code = cardVertex(stage, 5, 4);
  assert.ok(code.startsWith(cardShader));
  assert.match(code, /@location\(3\) material:vec4f,@location\(5\) cardTurn:f32/);
  // Toward the eye from the instance's root: the same at every vertex of a card, so nothing wraps across it.
  assert.ok(
    code.includes(
      'o.cardTurn=scatterCardTurn(pose.normal,scatterPose(p,vec3f(0,1,0),data.position,data.rotation,material[3],material[4],frame.eye.xyz,material[2],material[5].y,material[6]).normal,normalize(frame.eye.xyz-data.position.xyz),4.0);',
    ),
  );
  assert.throws(() => cardVertex('@vertex fn vertex()->Output {return o;}', 5, 4), /blendCards/);
});

test('a blended card draws its own alpha on its share of the pixels, in every stage', () => {
  const keep = 'if(!scatterCardKeep(i.clip.xy,i.cardTurn)){discard;}';
  assert.doesNotMatch(texturedFragment(lit, 0.5, normal), /scatterCardKeep/);
  for (const coverage of [undefined, 'hashed']) {
    const code = texturedFragment(lit, coverage ? 0 : 0.5, normal, coverage, false, undefined, undefined, false, true),
      plain = texturedFragment(lit, coverage ? 0 : 0.5, normal, coverage);
    assert.ok(code.includes(keep), `${coverage}: the share is kept first`);
    assert.ok(code.indexOf(keep) < code.indexOf('let surfBase='));
    // Apart from the share the stage is the plain one: the alpha, its tests and their hashes unchanged.
    assert.equal(code.replace(keep, ''), plain);
  }
  // A ring writing its own sample mask shares the samples, so both cards reach every pixel (no screen door); the
  // WebGL2 layer's hardware alpha to coverage cannot take a mask and shares the pixels.
  const samples = texturedFragment(lit, 0, normal, 'samples', false, undefined, undefined, false, true);
  assert.doesNotMatch(samples, /discard/);
  assert.ok(
    samples.startsWith(
      'var<private> scatterAlpha:f32=1.0;var<private> scatterSalt:u32=0u;\nvar<private> scatterCardPixel:vec2f;',
    ),
  );
  assert.ok(samples.indexOf('scatterCardPixel=i.clip.xy;scatterCardT=i.cardTurn;') < samples.indexOf('let surfBase='));
  // The card's own run of samples is drawn inside its share (`scatterMaskOf`), so it covers alpha times its share.
  assert.ok(
    sampleAlpha(samples, 4).includes(
      'scatterMaskOf(scatterAlpha,scatterSalt,scatterCardSamples(scatterPcg(bitcast<vec2u>(vec2i(floor(scatterCardPixel)))),scatterCardT,4u),4u));}',
    ),
  );
  assert.doesNotMatch(sampleAlpha(samples, 4), /scatterCardKeep\(scatterCardPixel/);
  assert.ok(
    sampleAlpha(samples).includes(
      'if(!scatterCardKeep(scatterCardPixel,scatterCardT)){discard;}return vec4f(c.rgb,scatterAlpha);}',
    ),
  );
  const plain = texturedFragment(lit, 0, normal, 'samples');
  assert.doesNotMatch(plain, /scatterCard/);
  assert.doesNotMatch(sampleAlpha(plain, 4), /scatterCard/);
  // The shadow casters share toward the light: the orthographic light matrix's depth row.
  const shadow =
    '@vertex fn vertex(@location(0) p:vec3f,@location(1) n:vec3f,@builtin(instance_index) index:u32)->@builtin(position) @invariant vec4f {\n let data=instances[index];\n return frame.light*vec4f(scatterPose(p,n,data.position,data.rotation,frame.ground,frame.blade,frame.eye.xyz,frame.wind,frame.eye.w,frame.sway).world,1);\n}';
  const cast = texturedShadow(shadow, 0, true, undefined, undefined, 4);
  assert.ok(cast.startsWith(cardShader));
  assert.match(cast, /@location\(1\) cardTurn:f32\}/);
  assert.match(
    cast,
    /normalize\(vec3f\(frame\.light\[0\]\.z,frame\.light\[1\]\.z,frame\.light\[2\]\.z\)\),4\.0\);return o;/,
  );
  assert.ok(
    cast.includes(`{${keep}if(textureSample(scatterBase,scatterSampler,i.uv).a<scatterHashed(i.uv)){discard;}}`),
  );
  assert.doesNotMatch(texturedShadow(shadow, 0, true), /cardTurn/);
});

test('the two cards nearest the view take complementary pixels, the face-on card all of them, edge-on none', () => {
  // scatterCardTurn and scatterCardKeep in float64: count cards about +y, viewers all round.
  assert.ok(cardShader.includes('return atan2(dot(cross(m,h),u),dot(m,h))*count/3.14159265;'));
  assert.ok(cardShader.includes('let w=max(0.0,1.0-abs(t));let lo=select(1.0-w,0.0,t>=0.0);'));
  assert.ok(
    cardShader.includes(
      'let x=fract(52.9829189*fract(dot(floor(pixel),vec2f(0.06711056,0.00583715))));return x>=lo&&x<lo+w;',
    ),
  );
  const fract = (v) => v - Math.floor(v);
  const turn = (n, d, count) => {
    const f = n[0] * d[0] + n[2] * d[2] < 0 ? -1 : 1,
      m = [n[0] * f, 0, n[2] * f],
      cross = m[2] * d[0] - m[0] * d[2];
    return (Math.atan2(cross, m[0] * d[0] + m[2] * d[2]) * count) / Math.PI;
  };
  const keep = (x, y, t) => {
    const w = Math.max(0, 1 - Math.abs(t)),
      lo = t >= 0 ? 0 : 1 - w,
      v = fract(52.9829189 * fract(x * 0.06711056 + y * 0.00583715));
    return v >= lo && v < lo + w;
  };
  for (const count of [2, 3, 4, 6])
    for (let k = 0; k < 24; k++) {
      const a = (k / 24 + 0.013) * 2 * Math.PI,
        d = [Math.sin(a), 0, Math.cos(a)],
        turns = [...Array(count).keys()].map((c) => {
          const t = (c / count) * Math.PI;
          return turn([-Math.sin(t), 0, Math.cos(t)], d, count);
        });
      // Shares sum to 1, and each pixel of a 64 x 64 block goes to exactly one card.
      assert.ok(
        Math.abs(turns.reduce((s, t) => s + Math.max(0, 1 - Math.abs(t)), 0) - 1) < 1e-9,
        `count ${count}, view ${k}`,
      );
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++)
          assert.equal(turns.filter((t) => keep(x, y, t)).length, 1, `count ${count}, view ${k}, pixel ${x} ${y}`);
    }
  // Per sample (`scatterCardSamples`): each of a pixel's n samples goes to exactly one card, and over a block each card
  // holds its share of the samples to within one sample in n per pixel.
  assert.ok(cardShader.includes('fn scatterCardSamples(r:f32,t:f32,n:u32)->u32 {'));
  assert.ok(cardShader.includes('for(var k=0u;k<n;k++){let x=(f32(k)+r)/f32(n);if(x>=lo&&x<lo+w){m|=1u<<k;}}'));
  // r is the pixel's hash (scatterPcg, white noise in [0, 1)); stood in for here by a fixed-seed generator.
  let seed = 7;
  const next = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) >>> 8) / 16777216;
  const sampled = (x, y, t, n, r) => {
    const w = Math.max(0, 1 - Math.abs(t)),
      lo = t >= 0 ? 0 : 1 - w;
    let m = 0;
    for (let k = 0; k < n; k++) {
      const v = (k + r) / n;
      if (v >= lo && v < lo + w) m |= 1 << k;
    }
    return m;
  };
  const bits = (m) => [...Array(8).keys()].filter((k) => m & (1 << k)).length;
  for (const n of [2, 4, 8])
    for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9, -0.3, -0.6]) {
      const u = t >= 0 ? t - 1 : t + 1;
      let held = 0;
      for (let y = 0; y < 32; y++)
        for (let x = 0; x < 32; x++) {
          const r = next(),
            a = sampled(x, y, t, n, r),
            b = sampled(x, y, u, n, r);
          assert.equal(a & b, 0, `n ${n}, turn ${t}, pixel ${x} ${y}: disjoint`);
          assert.equal(a | b, (1 << n) - 1, `n ${n}, turn ${t}, pixel ${x} ${y}: every sample`);
          assert.ok(Math.abs(bits(a) - (1 - Math.abs(t)) * n) <= 1, `n ${n}, turn ${t}: within a sample`);
          held += bits(a);
        }
      assert.ok(
        Math.abs(held / (1024 * n) - (1 - Math.abs(t))) < 0.02,
        `n ${n}, turn ${t}: share ${held / (1024 * n)}`,
      );
    }
  // scatterMaskOf in integers: k = floor(a m + u) of the m allowed samples, a run of them rotated by r, never one outside.
  assert.ok(maskShader.includes('let k=min(m,u32(max(0.0,floor(clamp(a,0.0,1.0)*f32(m)+u))));'));
  assert.ok(maskShader.includes('for(var b=0u;b<n;b++){if(((allowed>>b)&1u)==1u){if((j+m-r)%m<k){out|=1u<<b;}j++;}}'));
  const maskOf = (a, salt, allowed, n) => {
    const bitsIn = [...Array(n).keys()].filter((b) => allowed & (1 << b)),
      m = bitsIn.length;
    if (!m) return 0;
    const u = (salt & 0xfff) / 4096,
      r = (salt >>> 12) % m,
      k = Math.min(m, Math.max(0, Math.floor(Math.min(1, Math.max(0, a)) * m + u)));
    return bitsIn.reduce((out, b, j) => ((j + m - r) % m < k ? out | (1 << b) : out), 0);
  };
  for (const n of [4, 8])
    for (const allowed of [0, 1, 3, 6, (1 << n) - 1, 0b1010])
      for (const a of [0, 0.3, 0.5, 1]) {
        let sum = 0;
        for (let salt = 0; salt < 4096 * 8; salt += 7) {
          const out = maskOf(a, salt, allowed, n);
          assert.equal(out & ~allowed, 0, 'only allowed samples');
          sum += bits(out);
        }
        const m = bits(allowed);
        assert.ok(
          Math.abs(sum / Math.ceil((4096 * 8) / 7) - a * m) < 0.01 * Math.max(m, 1),
          `n ${n} allowed ${allowed} a ${a}`,
        );
      }
  // Face on: turn 0, every pixel; edge on: turn count / 2, none.
  assert.equal(turn([0, 0, 1], [0, 0, 1], 4), 0);
  assert.ok(Math.abs(Math.abs(turn([1, 0, 0], [0, 0, 1], 4)) - 2) < 1e-12);
});
