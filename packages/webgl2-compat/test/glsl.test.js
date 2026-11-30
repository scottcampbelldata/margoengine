// The GLSL ES 3.00 back end, in Node: names, literals, the shape of what it emits for each WGSL rule GLSL handles
// differently, and its refusals. The browser checks (glsl-corpus-browser, corpus-draw-browser, compat-browser-check)
// compile, draw and compare the output on a real GPU; these pin the translation choices those checks rely on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GLSL_HELPERS, glslFloat, glslName, stageUnits, translateStage, translateWGSL } from '../dist/glsl.js';

const V =
  '@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i), 0.0, 0.0, 1.0); }';

for (const [dimension, coords, offset] of [
  ['1d', 'p.x*0.123', '1'],
  ['2d', 'p.xy*0.123', 'vec2i(1)'],
  ['2d_array', 'p.xy*0.123, 0', 'vec2i(1)'],
  ['3d', 'p.xyz*0.123', 'vec3i(1)'],
  ['cube', 'p.xyz', undefined],
])
  for (const bias of [undefined, '0.0', '-1.25', '1.25'])
    for (const shifted of offset ? [false, true] : [false]) {
      test(`implicit ${dimension} sampling bias=${bias} offset=${shifted} keeps hardware footprint selection`, () => {
        const call = bias === undefined ? 'textureSample' : 'textureSampleBias';
        const source = `${V}\n@group(0) @binding(0) var t:texture_${dimension}<f32>; @group(0) @binding(1) var s:sampler;
    @fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f {return ${call}(t,s,${coords}${bias === undefined ? '' : `,${bias}`}${shifted ? `,${offset}` : ''});}`;
        const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
        assert.equal(f.textures.length, 1);
        assert.equal(f.textures[0].mipFilter, undefined);
        assert.match(f.source, shifted ? /textureOffset\(/ : /texture\(/);
        assert.doesNotMatch(f.source, /log2\(|textureLod\(/);
      });
    }

for (const [dimension, coords, offset] of [
  ['2d', 'p.xy*0.123', 'vec2i(1)'],
  ['2d_array', 'p.xy*0.123, 0', 'vec2i(1)'],
  ['3d', 'p.xyz*0.123', 'vec3i(1)'],
])
  for (const shifted of [false, true])
    test(`explicit-gradient ${dimension} sampling offset=${shifted} keeps hardware footprint selection`, () => {
      // A float LOD estimate disagreed with the sampler's snapped LOD next to an integer level, so materials
      // stochasticTiling (gradients from dpdx and dpdy) differed from a plain textureSample read on compat only.
      const d = dimension === '3d' ? 'vec3f' : 'vec2f',
        uv = coords.split(',')[0];
      const source = `${V}\n@group(0) @binding(0) var t:texture_${dimension}<f32>; @group(0) @binding(1) var s:sampler;
    @fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f {let d:${d}=${uv};return textureSampleGrad(t,s,${coords},dpdx(d),dpdy(d)${shifted ? `,${offset}` : ''});}`;
      const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
      assert.equal(f.textures.length, 1);
      assert.equal(f.textures[0].mipFilter, undefined);
      assert.match(f.source, shifted ? /textureGradOffset\(/ : /textureGrad\(/);
      assert.doesNotMatch(f.source, /log2\(|textureLod\(/);
    });

for (const [dimension, coords, offset] of [
  ['2d', 'uv', 'vec2i(1,-1)'],
  ['2d_array', 'uv, 1', 'vec2i(1,-1)'],
])
  for (const [dx, dy] of [
    ['dpdx', 'dpdy'],
    ['dpdxFine', 'dpdyCoarse'],
  ])
    for (const shifted of [false, true])
      test(`textureSampleGrad ${dimension} with ${dx}/${dy} of its own coordinate offset=${shifted} samples implicitly`, () => {
        // Regression (Apple silicon Mac, 2026-11-10): ANGLE Metal's textureGrad(c, dFdx(c), dFdy(c)) chose LOD 1.77 where
        // native Metal's textureSampleGrad(c, dpdx(c), dpdy(c)) equals textureSample (LOD 1.86); bias-browser.mjs.
        const source = `${V}\n@group(0) @binding(0) var t:texture_${dimension}<f32>; @group(0) @binding(1) var s:sampler;
    @fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f {let uv=vec2f(0.173,0.124)*p.x+vec2f(-0.063,0.186)*p.y;
      return textureSampleGrad(t,s,${coords},${dx}(uv),${dy}(uv)${shifted ? `,${offset}` : ''});}`;
        const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment.source;
        assert.match(f, shifted ? /textureOffset\(/ : /texture\(/);
        assert.doesNotMatch(f, /textureGrad|dFdx|dFdy/);
      });

test('textureSampleGrad keeps explicit gradients that are not the derivatives of its own coordinate', () => {
  for (const [grad, why] of [
    ['vec2f(0.173,0.124),vec2f(-0.063,0.186)', 'constant gradients'],
    ['dpdx(uv),dpdy(uv*2.0)', 'derivatives of another expression'],
    ['dpdy(uv),dpdx(uv)', 'swapped derivatives'],
    ['dpdx(w),dpdy(w)', 'a var read twice'],
    ['dpdx(uv)*2.0,dpdy(uv)', 'scaled derivatives'],
  ]) {
    const source = `${V}\n@group(0) @binding(0) var t:texture_2d<f32>; @group(0) @binding(1) var s:sampler;
    @fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f {let uv=p.xy*0.123;var w=uv;
      return textureSampleGrad(t,s,${grad.startsWith('dpdx(w)') ? 'w' : 'uv'},${grad});}`;
    const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment.source;
    assert.match(f, /textureGrad\(/, why);
  }
});

test('isotropic sampling carries the live sampler mip state and blends integer-level samples', () => {
  const source = `${V}\n@group(0) @binding(0) var t:texture_2d<f32>; @group(0) @binding(1) var s:sampler;
    @fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f {return textureSampleLevel(t,s,p.xy,2.125);}`;
  const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
  assert.equal(f.textures.length, 1, 'no extra texture unit');
  assert.ok(f.textures[0].mipFilter);
  assert.ok(f.textures[0].levels);
  assert.match(f.source, /float a = floor\(z\)/);
  assert.match(f.source, /mix\(textureLod\(t, p, a\), textureLod\(t, p, min\(a \+ 1\.0/);
  assert.match(f.source, /clamp\(clamp\(l, f\.y, f\.z\)/);
});

test('mip LOD calculation consumes each argument once and keeps sampling lazy', () => {
  // WGSL 9.3: argument values are evaluated once before control enters the called function.
  // https://www.w3.org/TR/WGSL/#function-call-expression
  for (const mode of ['implicit', 'bias', 'level', 'grad', 'lazy', 'discard']) {
    const call =
      mode === 'implicit'
        ? 'textureSample(t,s,coords())'
        : mode === 'bias'
          ? 'textureSampleBias(t,s,coords(),level())'
          : mode === 'grad'
            ? 'textureSampleGrad(t,s,coords(),dx(),dy())'
            : 'textureSampleLevel(t,s,coords(),level())';
    const source = `${V}
      @group(0) @binding(0) var t:texture_2d<f32>; @group(0) @binding(1) var s:sampler;
      var<private> count:u32;
      fn coords()->vec2f {${mode === 'discard' ? 'if(count==100u){discard;}' : ''}count++;return vec2f(0.5);}
      fn level()->f32 {count+=10u;return 2.125;}
      fn dx()->vec2f {count+=100u;return vec2f(0.25,0);}
      fn dy()->vec2f {count+=1000u;return vec2f(0,0.25);}
      @fragment fn f()->@location(0) vec4f {${mode === 'lazy' ? `let color=false && ${call}.r>0.0;return vec4f(f32(count));` : `let color=${call};return vec4f(color.r,f32(count),0,1);`}}`;
    const glsl = translateWGSL({ vertex: { source }, fragment: { source } }).fragment.source;
    const body = glsl.match(/vec4 qf\([^)]*\) \{([\s\S]*?)\n\}/)[1];
    for (const fn of ['coords', ...(mode === 'implicit' ? [] : mode === 'grad' ? ['dx', 'dy'] : ['level'])])
      assert.equal(body.match(new RegExp(`q${fn}\\(`, 'g'))?.length, 1, `${mode}: ${fn} evaluated once`);
    if (mode === 'lazy') assert.match(body, /false && [^;]*qcoords\(/, 'argument stays in the lazy operand');
  }
});
/** The fragment shader GLSL of `body` inside `@fragment fn f(...) -> @location(0) vec4u`. */
function frag(prelude, body, params = '@builtin(position) p: vec4f') {
  const source = `${prelude}\n${V}\n@fragment fn f(${params}) -> @location(0) vec4u { ${body} }`;
  return translateWGSL({ vertex: { source }, fragment: { source } }).fragment.source;
}

test('names: an injective ASCII encoding with no double underscore and no GLSL keyword', () => {
  const names = ['a_b', 'a__b', 'a_ub', 'a___b', '_x', 'while', 'texture', 'main', 'gl_Position', 'café', 'x2'];
  const encoded = names.map((n) => glslName(n));
  assert.equal(new Set(encoded).size, names.length);
  for (const e of encoded) {
    assert.match(e, /^[A-Za-z0-9_]+$/);
    assert.ok(!e.includes('__'), e);
  }
  const glsl = frag('fn texture(x: u32) -> u32 { return x; }', 'let while_ = texture(1u); return vec4u(while_);');
  assert.match(glsl, /uint qtexture\(uint lx_\d+\)/);
});

test('float literals parse back to the same f32', () => {
  for (const v of [
    0, 1, -1, 0.1, 1e-7, 3.4028234663852886e38, 1.401298464324817e-45, 16777217, 0.30000001192092896, -2.5e-12,
  ]) {
    const text = glslFloat(v);
    assert.match(text, /[.e]/, text);
    assert.equal(Math.fround(Number(text)), Math.fround(v), text);
  }
  assert.equal(glslFloat(-0), '-0.0');
});

test('the largest f32 prints as a decimal at or below it, so a strict GLSL parser does not overflow it (R5)', () => {
  // '3.4028235e+38' (the shortest round trip) is above FLT_MAX as a decimal: ANGLE on Metal read it as infinity, and
  // scatter/interact's overflow guard (vec3f(3.4028234663852886e38) - abs(m)) then skipped every cell whose sign
  // differed from the interactor's (scatter test:browser:interact under --compat: stamp off by 0.976).
  const max = 3.4028234663852886e38;
  for (const v of [max, -max]) {
    const text = glslFloat(v);
    assert.ok(Math.abs(Number(text)) <= max, text);
    assert.equal(Math.fround(Number(text)), v, text);
  }
});

test('integer division and remainder go through helpers that follow WGSL; constant unsigned divisors stay direct', () => {
  const glsl = frag(
    '@group(0) @binding(0) var<uniform> u: vec4i;',
    'let a = u.x / u.y; let b = u.x % u.y; let c = u32(u.z) / u32(u.w); let d = u32(u.z) % 7u; let e = f32(u.x) % 2.5; return vec4u(u32(a), u32(b), c, d + u32(e));',
  );
  assert.match(glsl, /int _divi\(int a, int b\) \{ if \(b == 0\) return a;/);
  assert.match(glsl, /_modi\(/);
  assert.match(glsl, /_divu\(/);
  assert.match(glsl, / % 7u\)/);
  assert.match(glsl, /a - b \* trunc\(a \/ b\)/);
});

test('shifts by a runtime amount are masked to the bit width; conversions from float saturate', () => {
  const glsl = frag(
    '@group(0) @binding(0) var<uniform> u: vec4u;',
    'return vec4u(u.x << u.y, u.x >> 3u, u32(i32(bitcast<f32>(u.z))), u32(bitcast<f32>(u.w)));',
  );
  assert.match(glsl, /<< \(.* & 31u\)\)/);
  assert.match(glsl, />> 3u\)/);
  assert.match(glsl, /clamp\(.*-2147483648\.0, 2147483520\.0\)/);
  assert.match(glsl, /clamp\(.*0\.0, 4294967040\.0\)/);
});

test('uniform buffers are uvec4 rows read with static components (no dynamic vector index), in WGSL layout', () => {
  // Regression (2026-10-28): reads addressed by word let ANGLE's Direct3D back end emulate a dynamic vector index per
  // read; a large shader then failed to compile at its first draw and the context was lost.
  const glsl = frag(
    'struct L { color: vec3f, power: f32, m: mat2x2f } struct U { a: vec3f, b: f32, lights: array<L, 4>, n: mat3x2f }\n@group(0) @binding(0) var<uniform> u: U;',
    'let i = u32(p.x) % 4u; let l = u.lights[i]; return vec4u(bitcast<u32>(u.b), bitcast<u32>(l.power), bitcast<u32>(l.m[1].y), bitcast<u32>(u.n[2][1] + u.lights[2].color.z));',
  );
  assert.match(glsl, /layout\(std140\) uniform _Bf0_0 \{ highp uvec4 _uf0_0\[\d+\]; \};/);
  assert.doesNotMatch(glsl, /\[[^\]]*& 3\]/, 'a dynamic component index in a uniform read');
  assert.match(glsl, /uintBitsToFloat\(_uf0_0\[0\]\.w\)/, 'u.b: row 0, component w');
  // lights (L is 32 bytes: color, power, then a mat2x2f at 16) end at byte 144, where n starts; matCx2 columns are 8
  // bytes apart, so n[2] is at byte 160 (row 10, x and y).
  assert.match(glsl, /_uf0_0\[10\]\.y/);
  assert.match(glsl, /mat2\(uintBitsToFloat\(_uf0_0\[r\]\.xy\), uintBitsToFloat\(_uf0_0\[r\]\.zw\)\)/);
});

test('dynamic indexes are clamped into range; constant ones are kept', () => {
  const glsl = frag(
    '',
    'var a = array<u32, 5>(1u, 2u, 3u, 4u, 5u); let i = u32(p.x); a[i] = 7u; return vec4u(a[i], a[2], 0u, 0u);',
  );
  assert.match(glsl, /\[int\(min\(.*, uint\(5\) - 1u\)\)\]/);
  assert.match(glsl, /\[2\]/);
});

// KB-COMPAT-LOSTWHY1 (third cut): a GLSL `v[c]` on a vector with a runtime `c` makes ANGLE's Direct3D back end write a
// dyn_index helper per use, which fxc compiles slowly (the voxel tracer's hit program: 3.03 s). Reads pick the
// component by selects instead; constant indexes, arrays and matrices keep `[ ]`.
test('runtime vector component reads pick by selects; constant ones and arrays keep [ ]', () => {
  const glsl = frag(
    '',
    'let i = u32(p.x) % 4u; let a = vec2f(p.x, 2.0); let b = vec3f(p.y, 3.0, 4.0); let c = vec4f(p); ' +
      'let d = vec3i(1, 2, 3); let e = vec3u(4u, 5u, 6u); let g = vec3<bool>(p.x > 1.0, true, false); ' +
      'var w = vec3f(0.0); w[i] = 1.0; var arr = array<f32, 3>(1.0, 2.0, 3.0); ' +
      'let s = a[i] + b[i] + c[i] + (b * 2.0)[i] + w[i] + arr[i] + b[1] + f32(d[i]) + f32(e[i]) + select(0.0, 1.0, g[i]); ' +
      'return vec4u(u32(s));',
  );
  for (const name of ['_vif2', '_vif3', '_vif4', '_vii3', '_viu3', '_vib3'])
    assert.ok(glsl.includes(`${name}(`), `${name} is used`);
  assert.match(glsl, /float _vif3\(vec3 v, int c\) \{ return \(c < 1 \? v\.x : \(c < 2 \? v\.y : v\.z\)\); \}/);
  assert.match(
    glsl,
    /float _vif4\(vec4 v, int c\) \{ return \(c < 1 \? v\.x : \(c < 2 \? v\.y : \(c < 3 \? v\.z : v\.w\)\)\); \}/,
  );
  assert.match(glsl, /bool _vib3\(bvec3 v, int c\)/);
  assert.match(glsl, /_vif3\(\(\w+ \* 2\.0\), int\(min\(/, 'an expression object is an argument, evaluated once');
  assert.match(glsl, /_vif3\(lw_\d+, int\(min\(/, 'a vector variable read picks too');
  // The only runtime bracket index left is the array read (the vector write picks too); the constant b[1] stays.
  assert.match(glsl, /lb_\d+\[1\]/, 'a constant index stays');
  assert.match(glsl, /larr_\d+\[int\(min\(/, 'an array keeps [ ]');
  assert.match(glsl, /_vwf3\(lw_\d+, int\(min\([^\n]*\), 1\.0\);/, 'a write picks by selects');
  assert.equal(glsl.match(/l\w+\[int\(min\(/g)?.length, 1, 'no other runtime [ ] on a local');
});

test('runtime vector component writes go through branch helpers; the vector and index of a compound write are read once', () => {
  const glsl = frag(
    '',
    'let i = u32(p.x) % 4u; var a = vec2f(0.0); var b = vec3i(0); var c = vec4u(0u); var g = vec3<bool>(false); ' +
      'var m = array<vec3f, 2>(vec3f(0.0), vec3f(1.0)); a[i] = 1.0; b[i] += 2; c[i]++; c[i] >>= 1u; g[i] = true; ' +
      'm[i % 2u][i] *= 3.0; b[1] = 5; for (var k = vec2u(0u); k.x < 2u; k[i] = k.x + 1u) {} ' +
      'return vec4u(u32(a.x), u32(b.y), c.z + u32(g.x), u32(m[0].y));',
  );
  for (const name of ['_vwf2', '_vwi3', '_vwu4', '_vwb3', '_vwf3', '_vwu2'])
    assert.ok(glsl.includes(`${name}(`), `${name} is used`);
  assert.match(
    glsl,
    /void _vwf3\(inout vec3 v, int c, float x\) \{ if \(c < 1\) v\.x = x; else if \(c < 2\) v\.y = x; else v\.z = x; \}/,
  );
  // A compound write: the clamped index goes to a temporary that both the read and the write use.
  assert.match(glsl, /int (_t\d+) = int\(min\([^\n]*;\s*_vwi3\(lb_\d+, \1, \(_vii3\(lb_\d+, \1\) \+ 2\)\);/);
  assert.match(glsl, /int (_t\d+) = int\(min\([^\n]*;\s*_vwu4\(lc_\d+, \1, \(_viu4\(lc_\d+, \1\) \+ 1u\)\);/);
  // The array element of a nested compound write is evaluated once too (its index in a temporary).
  assert.match(glsl, /_vwf3\(lm_\d+\[_t\d+\], _t\d+, /);
  assert.match(glsl, /_vwu2\(lk_\d+, int\(min\(/, 'a for-loop update writes by selects');
  assert.match(glsl, /lb_\d+\[1\] = 5;/, 'a constant index stays');
  assert.doesNotMatch(glsl, /l[abcgkm]_\d+(\[_t\d+\])?\[(int\(min|clamp|_t)[^\n]*\] (=|\+=|\*=|>>=)/, 'no [ ] write');
});

test('every vector write helper sets exactly component c and keeps the others bit for bit (no arithmetic)', () => {
  const values = [1.5, Number.NaN, -0, 7],
    x = -2.25;
  // The helper's GLSL body, run as JavaScript (if/else, < and = mean the same; v.x is v[0]) on a copy of the values.
  for (const [name, helper] of Object.entries(GLSL_HELPERS).filter(([k]) => /^_vw[fiub][234]$/.test(k))) {
    const n = Number(name[4]),
      body = /\) \{ (.*) \}$/.exec(helper.source)[1].replace(/v\.([xyzw])/g, (_, k) => `v[${'xyzw'.indexOf(k)}]`);
    const write = new Function('v', 'c', 'x', `${body} return v;`);
    for (let c = 0; c < n; c++) {
      const out = write(values.slice(0, n), c, x);
      assert.equal(out.length, n, name);
      for (let k = 0; k < n; k++)
        assert.ok(Object.is(out[k], k === c ? x : values[k]), `${name} at ${c}, component ${k}`);
    }
  }
  assert.equal(Object.keys(GLSL_HELPERS).filter((k) => /^_vw/.test(k)).length, 12);
});

test('every vector pick helper returns exactly v[c] for each in-range component (no arithmetic)', () => {
  // The helper's GLSL body, run as JavaScript (?: and < mean the same; v.x is v[0]), on components that are not equal
  // to each other, a NaN and a negative zero among them, so a wrong pick or any arithmetic shows.
  const values = [1.5, Number.NaN, -0, 7];
  for (const [name, helper] of Object.entries(GLSL_HELPERS).filter(([k]) => /^_vi[fiub][234]$/.test(k))) {
    const n = Number(name[4]),
      body = /return (.*); \}$/.exec(helper.source)[1].replace(/v\.([xyzw])/g, (_, k) => `v[${'xyzw'.indexOf(k)}]`);
    const pick = new Function('v', 'c', `return ${body};`);
    for (let c = 0; c < n; c++) assert.ok(Object.is(pick(values, c), values[c]), `${name} at ${c}`);
  }
  assert.equal(Object.keys(GLSL_HELPERS).filter((k) => /^_vi/.test(k)).length, 12);
});

test('loops: for keeps its header; a continuing block runs on continue and break if leaves the loop', () => {
  const glsl = frag(
    '',
    'var n = 0u; for (var i = 0u; i < 8u; i++) { if (i == 2u) { continue; } n += i; } loop { n++; if (n > 40u) { continue; } continuing { n += 2u; break if n > 50u; } } return vec4u(n);',
  );
  assert.match(glsl, /for \(uint li_\d+ = 0u; \(li_\d+ < 8u\); li_\d+\+\+\)/);
  // The `continue` that ends the loop's only branch is the end of the body, so none is written (KB-FF-COMPOSETIME1).
  assert.match(glsl, /do \{[\s\S]*\} while \(false\);/);
  assert.equal(glsl.match(/continue;/g), null);
  assert.match(glsl, /if \(\(ln_\d+ > 50u\)\) break;/);
});

test('a continuing block reads what the body declares: the declarations come before the do (KB-COMPAT-CONTINUINGSCOPE1)', () => {
  // The body runs inside `do { } while (false)`, a scope the continuing statements are outside of: WebGL2 refused the
  // program with "undeclared identifier".
  const glsl = frag(
    '',
    'var n = 0u; var f = 0u; loop { let two = f * 2u; var more: u32; const five = array<u32, 2>(5u, 6u); more = two + 1u; if (two > 4u) { continue; } n += two; continuing { f++; n += two + more + five[1]; break if two > 8u; } } return vec4u(n);',
  );
  const body = glsl.indexOf('do {');
  for (const declaration of [
    /uint ltwo_\d+;/,
    /uint lmore_\d+;/,
    /const uint lfive_\d+\[2\]|const uint\[2\] lfive_\d+/,
  ])
    assert.ok(
      glsl.search(declaration) >= 0 && glsl.search(declaration) < body,
      `${declaration}
${glsl}`,
    );
  assert.match(glsl, /do \{\s*ltwo_\d+ = \(lf_\d+ \* 2u\);\s*lmore_\d+ = 0u;/);
});

test('a continue that ends a branch is written as if/else, so a loop holds none (KB-FF-COMPOSETIME1)', () => {
  // Direct3D 11's compiler took 9.2 to 11.3 s to link one denoiser loop with its guard clause's `continue` and 0.83 s
  // without it (native Firefox 161.0, ANGLE Direct3D 11). The count of `continue` statements is the work count: each
  // loop below runs the same statements with none (test/d3d11-control-flow-browser.mjs runs these shapes on a GPU).
  const shapes = {
    thenBranch: 'if (i == 2u) { n += 1u; continue; } n += i;',
    elseBranch: 'if (i != 2u) { n += 1u; } else { continue; } n += i;',
    bothBranches: 'if (i == 2u) { continue; } else { n += 1u; continue; }',
    chain: 'if (i == 1u) { continue; } let a = i + 1u; if (a == 4u) { continue; } n += a;',
    nested: 'if (i > 1u) { if (i == 2u) { n += 1u; continue; } n += 2u; continue; } n += i;',
    tail: 'n += i; if (i > 3u) { n += 1u; } else { n += 2u; continue; }',
    block: 'n += 1u; { n += i; if (i == 3u) { continue; } n += 2u; }',
    last: 'n += i; continue;',
  };
  for (const [name, body] of Object.entries(shapes))
    for (const loop of [
      `for (var i = 0u; i < 8u; i++) { ${body} }`,
      `var i = 0u; while (i < 8u) { i++; ${body} }`,
      `var i = 0u; loop { i++; if (i > 8u) { break; } ${body} }`,
    ]) {
      const glsl = frag('', `var n = 0u; ${loop} return vec4u(n);`);
      assert.equal(
        glsl.match(/continue;/g),
        null,
        `${name}: ${loop}
${glsl}`,
      );
    }
  // What follows the guard moves under its other branch, once.
  const glsl = frag(
    '',
    'var n = 0u; for (var i = 0u; i < 8u; i++) { if (i == 2u) { continue; } n += 77u; } return vec4u(n);',
  );
  assert.match(glsl, /if \(\(li_\d+ == 2u\)\) \{\s*\} else \{\s*ln_\d+ \+= 77u;\s*\}/);
  assert.equal(glsl.match(/77u/g).length, 1);
  // A `continue` that does not end a branch of the body stays: moving what follows it would mean writing it twice.
  const kept = frag(
    '',
    'var n = 0u; for (var i = 0u; i < 8u; i++) { if (i > 1u) { if (i == 2u) { continue; } n += 2u; } n += i; } return vec4u(n);',
  );
  assert.equal(kept.match(/continue;/g).length, 1);
});

test('switch clauses are scoped blocks that end in break; uint selectors take uint labels', () => {
  const glsl = frag(
    '',
    'var r = 0u; switch (u32(p.x)) { case 1u, 2u: { r = 3u; } default: { r = 4u; } } return vec4u(r);',
  );
  assert.match(glsl, /case 1u: case 2u: \{/);
  assert.match(glsl, /default: \{/);
  assert.match(glsl, /\} break;/);
});

test('a continue inside a switch leaves the switch by a flag; the loop continues after it (KB-SW1)', () => {
  // ANGLE's Direct3D 11 back end fails to compile `continue` inside a GLSL switch and loses the context, so the GLSL
  // has none there: the continue sets a flag and breaks, and the loop continues after the switch. A nested switch
  // passes the flag outwards.
  const glsl = frag(
    '',
    'var r = 0u; for (var i = 0u; i < 6u; i++) { switch (i) { case 1u: { continue; } case 2u: { switch (i + 1u) { case 3u: { if (r > 9u) { continue; } r += 2u; } default: {} } } default: { r += 1u; } } r += 10u; } loop { r += 1u; switch (r % 4u) { case 0u: { continue; } default: { break; } } continuing { break if r > 40u; } } return vec4u(r);',
  );
  const bodies = [...glsl.matchAll(/switch \(/g)].map((m) => {
    let depth = 0,
      i = glsl.indexOf('{', m.index);
    const start = i;
    for (; i < glsl.length; i++) {
      if (glsl[i] === '{') depth++;
      else if (glsl[i] === '}' && --depth === 0) break;
    }
    return glsl.slice(start, i);
  });
  assert.equal(bodies.length, 3);
  for (const body of bodies) assert.doesNotMatch(body, /continue;/, body);
  assert.match(glsl, /bool (_t\d+) = false;\s*switch[\s\S]*\{ \1 = true; break; \}[\s\S]*if \(\1\) continue;/);
  assert.match(
    glsl,
    /if \((_t\d+)\) \{ (_t\d+) = true; break; \}/,
    'the inner switch hands its continue to the outer one',
  );
  // Without a continue the switch is emitted as before.
  assert.doesNotMatch(
    frag('', 'var r = 0u; switch (u32(p.x)) { case 1u: { r = 3u; } default: { r = 4u; } } return vec4u(r);'),
    /bool _t/,
  );
});

test('a loop whose header ANGLE splits has no header when a nested loop continues (KB-LOOP-D3D11)', () => {
  // ANGLE's Direct3D 11 back end splits a loop header holding ?:, && or || into statements and then put the outer
  // update before a nested loop's continue too. Such a loop is written as while (true) with its condition first and
  // its update after a do { } while (false) body; test/d3d11-control-flow-browser.mjs checks the sums on the GPU.
  const inner = 'for (var f = 0u; f < 6u; f++) { if (((u32(p.x) >> f) & 1u) != 0u) { continue; } r += f; }';
  const split = frag(
    '',
    `var r = 0u; for (var j = select(0u, 1u, p.y > 2.0); j < 3u; j++) { ${inner} } return vec4u(r);`,
  );
  assert.doesNotMatch(split, /for \([^)]*\?/, 'no for header holds the select');
  assert.match(
    split,
    /while \(true\) \{\s*if \(!\(\(lj_\d+ < 3u\)\)\) break;\s*bool (_t\d+) = false;\s*do \{[\s\S]*\} while \(false\);\s*if \(\1\) break;\s*lj_\d+\+\+;/,
  );
  const both = frag('', `var r = 0u; var j = 0u; while (j < 3u && r < 99u) { ${inner} j++; } return vec4u(r);`);
  assert.match(both, /while \(true\) \{\s*if \(!\(\(\(lj_\d+ < 3u\) && \(lr_\d+ < 99u\)\)\)\) break;/);
  assert.doesNotMatch(both, /while \(\(/, 'no while header holds the &&');
  // A plain header, or a split one with no nested continue, keeps its for.
  const plain = frag('', `var r = 0u; for (var j = 0u; j < 3u; j++) { ${inner} } return vec4u(r);`);
  assert.match(plain, /for \(uint lj_\d+ = 0u; \(lj_\d+ < 3u\); lj_\d+\+\+\) \{/);
  const alone = frag(
    '',
    'var r = 0u; for (var j = select(0u, 1u, p.y > 2.0); j < 3u; j++) { r += j; } return vec4u(r);',
  );
  assert.match(alone, /for \(uint lj_\d+ = \(.*\? 1u : 0u\); \(lj_\d+ < 3u\); lj_\d+\+\+\) \{/);
});

test('an empty default clause goes first in its switch (KB-SW2)', () => {
  // ANGLE drops no-op clauses from the end of a switch, and Direct3D 11 then ran a lone remaining case whatever the
  // selector; first, the empty default stays.
  const glsl = frag('', 'var r = 7u; switch (u32(p.x)) { case 1u: { r = 0u; } default: {} } return vec4u(r);');
  assert.match(glsl, /switch \(.*\) \{\s*default: \{\s*\} break;\s*case 1u: \{\s*lr_\d+ = 0u;\s*\} break;\s*\}/);
  const full = frag('', 'var r = 7u; switch (u32(p.x)) { case 1u: { r = 0u; } default: { r = 2u; } } return vec4u(r);');
  assert.match(full, /case 1u: \{[^}]*\} break;\s*default: \{/, 'a default that does something keeps its place');
});

test('pointer lets alias their variable; pointer parameters are inout', () => {
  // Regression (2026-10-28): a `let p = &a[1]` failed to translate ("a memory reference of kind 'address-of'").
  const glsl = frag(
    'fn bump(p: ptr<function, u32>) { *p = *p + 1u; }',
    'var a = array<u32, 3>(); let i = u32(p.x) % 3u; let q = &a[i]; *q = 5u; bump(&a[0]); bump(q); return vec4u(a[0], a[1], a[2], 0u);',
  );
  assert.match(glsl, /void qbump\(inout uint lp_\d+\)/);
  assert.match(glsl, /int _t\d+ = int\(min\(/, 'the alias index is evaluated once, at the let');
  assert.match(glsl, /la_\d+\[_t\d+\] = 5u;/);
});

test('a call of a function that may discard is evaluated into a temporary when nothing mutable comes first', () => {
  // Regression (2026-10-28): ANGLE's Direct3D back end could not build `return PickPixel(shade(i, front), id)` with
  // shade() discarding (selection's pick shader); the hoisted form builds.
  const source = `struct O { @location(0) c: vec4f, @location(1) id: u32 }
fn shade(x: f32) -> vec4f { if (x < 0.5) { discard; } return vec4f(x); }
${V}
@fragment fn f(@builtin(position) p: vec4f) -> O { return O(shade(p.x), 7u); }
@fragment fn g(@builtin(position) p: vec4f) -> O { var k = 1u; return O(vec4f(f32(k)) + shade(p.x), k); }`;
  const f = translateStage({ source, entryPoint: 'f' }, 'fragment').source;
  assert.match(f, /vec4 _t\d+ = qshade\(lp_\d+\.x\);\n\s+return qO\(_t\d+, 7u\);/);
  // A variable read before the call: the call stays in place, so a write by the call cannot change what was read.
  const g = translateStage({ source, entryPoint: 'g' }, 'fragment').source;
  assert.match(g, /return qO\(\(vec4\(float\(lk_\d+\)\) \+ qshade\(/);
});

test('packing rounds as WGSL specifies, with floor(0.5 + v), not GLSL round()', () => {
  const glsl = frag(
    '@group(0) @binding(0) var<uniform> u: vec4f;',
    'return vec4u(pack4x8snorm(u), pack4x8unorm(u), pack2x16snorm(u.xy), pack2x16unorm(u.zw));',
  );
  assert.match(glsl, /floor\(0\.5 \+ clamp\(v, -1\.0, 1\.0\) \* 127\.0\)/);
  assert.match(glsl, /floor\(0\.5 \+ clamp\(v, 0\.0, 1\.0\) \* 255\.0\)/);
});

test('entry points: vertex inputs by location, varyings by location, y flipped, base vertex as a uniform', () => {
  const source = `struct VO { @builtin(position) p: vec4f, @location(2) uv: vec2f, @location(5) @interpolate(flat) id: u32, @location(6) @interpolate(linear) s: f32 }
@vertex fn v(@location(0) pos: vec3f, @location(3) id: u32, @builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { return VO(vec4f(pos, 1.0), pos.xy, id + vi + ii, 1.0); }
@fragment fn f(i: VO) -> @location(1) vec4f { return vec4f(i.uv, f32(i.id), i.s); }`;
  const { vertex, fragment } = translateWGSL({ vertex: { source }, fragment: { source } });
  assert.match(vertex.source, /layout\(location = 0\) in vec3 _a0;/);
  assert.match(vertex.source, /layout\(location = 3\) in uint _a3;/);
  assert.match(vertex.source, /flat out uint _v5;/);
  assert.match(vertex.source, /gl_Position = vec4\(_pos\.x, -_pos\.y, _pos\.z, _pos\.w\);/);
  assert.match(vertex.source, /_v6 = _r\.qs \* _pos\.w;/, 'linear interpolation through w');
  assert.match(fragment.source, /\(_v6 \* gl_FragCoord\.w\)/);
  assert.match(fragment.source, /layout\(location = 1\) out vec4 _o1;/);
  assert.equal(vertex.baseVertex, '_bv');
  assert.equal(vertex.baseInstance, '_bi');
  assert.deepEqual(
    vertex.inputs.map((x) => [x.location, x.kind]),
    [
      [0, 'float'],
      [3, 'uint'],
    ],
  );
  const noClip = translateWGSL({ vertex: { source }, fragment: { source }, clipControl: false }).vertex.source;
  assert.match(noClip, /gl_Position\.z = 2\.0 \* _pos\.z - _pos\.w;/);
});

test('textures: one combined sampler per texture and sampler pair; loads clamp; comparison samplers are shadow samplers', () => {
  const source = `@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var d: texture_depth_2d_array;
@group(0) @binding(3) var c: sampler_comparison;
fn sample(tt: texture_2d<f32>, ss: sampler, uv: vec2f) -> vec4f { return textureSample(tt, ss, uv); }
${V}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return sample(t, s, p.xy) + textureLoad(t, vec2i(p.xy), 0) + textureSampleCompareLevel(d, c, p.xy, 1, 0.5) + f32(textureNumLevels(t));
}`;
  const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
  const types = f.textures.map((t) => `${t.glslType} ${t.binding}${t.sampler ? `/${t.sampler.binding}` : ''}`).sort();
  assert.deepEqual(types, ['sampler2D 0', 'sampler2D 0/1', 'sampler2DArrayShadow 2/3']);
  assert.match(
    f.source,
    /textureGrad\(_sf\d+, vec4\(.*float\(clamp\(int\(1\), 0, 65535\)\), 0\.5\), vec2\(0\.0\), vec2\(0\.0\)\)/,
  );
  assert.match(f.source, /texelFetch\(t, clamp\(p, ivec2\(0\), s\), m\)/);
  assert.match(f.source, /precision highp sampler2DArrayShadow;/);
});

test('array layers clamp as integers: a u32 near 2^32 picks the last layer, not layer 0 (WGSL clamps array_index)', () => {
  const source = `@group(0) @binding(0) var t: texture_2d_array<f32>;
@group(0) @binding(1) var s: sampler;
${V}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return textureSampleLevel(t, s, p.xy, 4294967295u, 0.0) + textureSampleLevel(t, s, p.xy, -1, 0.0) + textureGather(0, t, s, p.xy, 4294967295u);
}`;
  const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment.source;
  // float(4294967295u) is 2^32, which the driver's own float-to-int clamp overflows (layer 0 on Metal through ANGLE).
  assert.match(f, /vec3\([^;]*, float\(int\(min\(4294967295u, 65535u\)\)\)\)/);
  assert.match(f, /float\(clamp\(int\(\(-1\)\), 0, 65535\)\)/);
  assert.match(f, /, int\(min\(4294967295u, 65535u\)\), ivec2\(0\)/);
  assert.doesNotMatch(f, /float\(4294967295u\)|int\(4294967295u\)/);
});

test('refusals are coded: storage buffers, compute stages and cube gathers name what is missing', () => {
  const coded = (fn, re) =>
    assert.throws(fn, (e) => {
      assert.equal(e.name, 'MargoError');
      assert.equal(e.code, 'unsupported');
      assert.match(e.message, re);
      assert.match(e.message, /see https:\/\/margoengine\.com\/errors#compatibility-layer$/);
      return true;
    });
  coded(
    () => frag('@group(0) @binding(0) var<storage, read_write> b: array<u32>;', 'b[0] = 1u; return vec4u(b[1]);'),
    /a write to storage buffer 'b' in a render stage \(WebGL2 render shaders cannot write buffers\)/,
  );
  coded(
    () =>
      frag(
        '@group(0) @binding(0) var t: texture_cube<f32>; @group(0) @binding(1) var s: sampler;',
        'return vec4u(textureGather(0, t, s, p.xyz));',
      ),
    /textureGather on a cube texture \(GLSL ES 3\.00 cannot fetch texels of cube maps\)/,
  );
  assert.throws(() => translateWGSL({}), TypeError);
  assert.throws(
    () => translateWGSL({ vertex: { source: V }, fragment: { source: V } }),
    /no fragment entry point|0 fragment entry points/,
  );
});

test('gather fetches the four footprint texels in WGSL order with the sampler address modes from a uniform', () => {
  const source = `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var d: texture_depth_2d_array; @group(0) @binding(3) var c: sampler_comparison;
${V}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return textureGather(2, t, s, p.xy, vec2i(1, -1)) + textureGatherCompare(d, c, p.xy, 3, 0.5);
}`;
  const g = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
  const [plain, cmp] = g.textures;
  assert.deepEqual(plain.gather, { name: `${plain.name}m`, group: 0, binding: 1 });
  assert.equal(plain.sampler, undefined, 'the texture is fetched, not sampled');
  assert.equal(cmp.glslType, 'sampler2DArray', 'the comparison is made by hand on a plain sampler');
  assert.deepEqual(cmp.gather, { name: `${cmp.name}m`, group: 0, binding: 3 });
  assert.match(g.source, new RegExp(`uniform highp ivec4 ${plain.name}m;`));
  // x: (u0, v1), y: (u1, v1), z: (u1, v0), w: (u0, v0), component z of each.
  assert.match(
    g.source,
    /vec4\(texelFetch\(t, ivec2\(x0, y1\), 0\)\.z, texelFetch\(t, ivec2\(x1, y1\), 0\)\.z, texelFetch\(t, ivec2\(x1, y0\), 0\)\.z, texelFetch\(t, ivec2\(x0, y0\), 0\)\.z\)/,
  );
  assert.match(g.source, /ivec3\(x0, y1, a\), 0\)\.x, m\.w\)/);
  assert.match(g.source, /return k < n \? k : p - 1 - k;/, 'mirror-repeat');
});

test('a uniform buffer larger than a uniform block of the context reads from its own data texture', () => {
  // ANGLE's Metal back end holds 16 KiB per block; WebGPU promises 64 KiB (voxel-pathtracer's 32 KiB material table).
  const source = `@group(0) @binding(1) var<uniform> big: array<vec4f, 2048>;
@group(0) @binding(2) var<uniform> small: vec4f;
${V}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f { return big[u32(p.x)] + small; }`;
  const fits = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
  assert.deepEqual(
    fits.uniforms.map((u) => u.binding),
    [1, 2],
  );
  assert.equal(fits.storage.length, 0);
  const g = translateWGSL({
    vertex: { source },
    fragment: { source },
    uniformBlockSize: 16384,
    sharedStorage: () => true,
  }).fragment;
  assert.deepEqual(
    g.uniforms.map((u) => u.binding),
    [2],
  );
  assert.deepEqual(
    g.storage.map(({ group, binding, minSize, uniform, shared }) => ({ group, binding, minSize, uniform, shared })),
    [{ group: 0, binding: 1, minSize: 32768, uniform: true, shared: false }],
  );
  assert.doesNotMatch(g.source, /uniform _Bf0_1/);
  assert.match(g.source, /uniform highp usampler2D _df0_1;/);
});

test('storage buffers are read through a data texture: rows clamped into the binding, arrayLength from its size', () => {
  const source = `struct P { a: vec4f, b: vec2f, n: u32 }
struct S { count: u32, items: array<P> }
@group(1) @binding(2) var<storage, read> s: S;
@group(0) @binding(0) var<storage> w: array<f32>;
${V}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let i = u32(p.x);
  return s.items[i].a + vec4f(s.items[i].b, f32(arrayLength(&s.items)), w[i]) + f32(s.count + s.items[2].n);
}`;
  const g = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
  assert.deepEqual(
    g.storage.map(({ group, binding, minSize, access }) => ({ group, binding, minSize, access })),
    [
      { group: 1, binding: 2, minSize: 48, access: 'read' },
      { group: 0, binding: 0, minSize: 4, access: 'read' },
    ],
  );
  const [b] = g.storage;
  assert.match(g.source, new RegExp(`uniform highp usampler2D ${b.texture};`));
  // The row fetch clamps into the binding (info.y bytes) and adds its first row (info.x), width 1 << info.z.
  assert.match(
    g.source,
    /uvec4 _rf1_2\(int r\) \{ r = clamp\(r, 0, max\(\(\(_if1_2\.y \+ 15\) >> 4\) - 1, 0\)\) \+ _if1_2\.x; return texelFetch\(_df1_2, ivec2\(r & \(\(1 << _if1_2\.z\) - 1\), r >> _if1_2\.z\), 0\); \}/,
  );
  // arrayLength: (binding size - offset of items) / stride 32; the index into items is clamped to it.
  assert.match(g.source, /uint\(max\(\(_if1_2\.y - 16\) \/ 32, 0\)\)/);
  assert.match(g.source, /min\(.*uint\(max\(\(_if1_2\.y - 16\) \/ 32, 0\)\) - 1u\)/);
  assert.equal(g.uniforms.length, 0, 'no uniform blocks');
  // w[i] is a word with a dynamic component: selected with static swizzles, never v[o & 3] (ANGLE's Direct3D back end
  // emulates a dynamic vector index per use, and a shader with many failed at its first draw).
  assert.doesNotMatch(g.source, /\[o & 3\]/);
  assert.match(
    g.source,
    /int c = o & 3; return uintBitsToFloat\(\(c < 2 \? \(c == 0 \? v\.x : v\.y\) : \(c == 2 \? v\.z : v\.w\)\)\);/,
  );
});

test('varyings must match: a fragment input the vertex stage does not write is an error', () => {
  const vs = '@vertex fn v() -> @builtin(position) vec4f { return vec4f(0.0); }';
  const fs = '@fragment fn f(@location(4) x: vec2f) -> @location(0) vec4f { return vec4f(x, 0.0, 1.0); }';
  assert.throws(
    () => translateWGSL({ vertex: { source: vs }, fragment: { source: fs } }),
    /reads @location\(4\), which the vertex stage does not write/,
  );
});

test('overrides take pipeline constants by name or id, else their default', () => {
  const source = `override scale: f32 = 2.0; @id(7) override on: bool = false; override count: u32;
${V}
@fragment fn f() -> @location(0) vec4u { var a: array<u32, 4>; a[0] = u32(scale); return vec4u(a[0], u32(on), count, 0u); }`;
  const f = translateWGSL({ vertex: { source }, fragment: { source, constants: { 7: 1, count: 3 } } }).fragment.source;
  assert.match(f, /const float qscale = 2\.0;/);
  assert.match(f, /const bool qon = true;/);
  assert.match(f, /const uint qcount = 3u;/);
});

/** Helper calls (`_gN(`) whose own arguments reach the same helper, directly or through the functions they call. */
function selfNestedHelpers(source) {
  const span = (from) => {
    let depth = 0;
    for (let i = from; i < source.length; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')' && --depth === 0) return source.slice(from + 1, i);
    }
    return '';
  };
  const bodies = new Map();
  for (const m of source.matchAll(/^\S[^\n(]* (\w+)\([^)]*\) \{/gm)) {
    let depth = 0,
      i = m.index + m[0].length - 1;
    const start = i;
    for (; i < source.length; i++) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}' && --depth === 0) break;
    }
    bodies.set(m[1], (bodies.get(m[1]) ?? '') + source.slice(start, i));
  }
  const reach = (text, seen = new Set()) => {
    for (const [, name] of text.matchAll(/\b(_g\d+|q\w+)\(/g))
      if (!seen.has(name)) {
        seen.add(name);
        reach(bodies.get(name) ?? '', seen);
      }
    return seen;
  };
  const nested = [];
  for (const m of source.matchAll(/\b(_g\d+)\(/g)) {
    const args = span(m.index + m[1].length);
    if (reach(args).has(m[1])) nested.push(`${m[1]}(${args.slice(0, 60)}`);
  }
  return nested;
}

test('a sampling helper is never called inside its own arguments (ANGLE D3D11 reads the inner texture, KB5289b)', () => {
  const head = `${V}\n@group(0) @binding(0) var a:texture_2d<f32>; @group(0) @binding(1) var b:texture_2d<f32>; @group(0) @binding(2) var s:sampler;
    fn moved(p:vec2f)->vec2f {return p+0.0*textureSampleLevel(b,s,p,0.0).zw;}`;
  for (const body of [
    'textureSampleLevel(a,s,moved(vec2f(0.5)),0.0)',
    'textureSampleLevel(a,s,vec2f(0.5)+0.0*textureSampleLevel(b,s,vec2f(0.5),0.0).zw,0.0)',
    'textureSampleLevel(a,s,vec2f(0.5)+0.0*textureSampleLevel(b,s,moved(vec2f(0.5)),0.0).zw,0.0)',
    'textureLoad(a,vec2i(textureLoad(b,vec2i(0),0).xy*0.0),0)+textureSampleBaseClampToEdge(a,s,moved(vec2f(0.5)))',
    'textureGather(0,a,s,moved(vec2f(0.5)))',
  ]) {
    const source = `${head}\n@fragment fn f()->@location(0) vec4f {return ${body};}`;
    const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
    assert.match(f.source, /_g\d+\(/, body);
    assert.deepEqual(selfNestedHelpers(f.source), [], `${body}\n${f.source}`);
  }
  // Without nesting, one helper serves every call.
  const flat = `${head}\n@fragment fn f()->@location(0) vec4f {return textureSampleLevel(a,s,vec2f(0.5),0.0)+textureSampleLevel(b,s,vec2f(0.25),0.0);}`;
  const helpers = new Set(
    translateWGSL({ vertex: { source: flat }, fragment: { source: flat } }).fragment.source.match(
      /\b_g\d+(?=\(highp)/g,
    ),
  );
  assert.equal(helpers.size, 1);
});

// A derivative taken in uniform control flow but used only inside a later per-pixel branch read 0 on ANGLE Direct3D 11
// (RTX A6000): the compile moved it into the branch (docs/known-bugs.md, "a derivative used only inside a per-pixel
// branch"; features.html derivativeBranch draws it). Every derivative-made value is added into the pin `_dk`, which
// each output selects on a run-time value that is never true, so it is live on every path to the outputs.
const PIN_HEAD = `@group(0) @binding(0) var t:texture_2d<f32>; @group(0) @binding(1) var s:sampler;
  @group(0) @binding(2) var tc:texture_depth_2d; @group(0) @binding(3) var sc:sampler_comparison;`;
const fragmentOf = (body, ret = '@location(0) vec4f') =>
  translateWGSL({
    vertex: { source: V },
    fragment: { source: `${V}\n${PIN_HEAD}\n@fragment fn f(@builtin(position) p:vec4f)->${ret} {${body}}` },
  }).fragment.source;

test('every derivative and implicit-derivative sample of a fragment is pinned into an output', () => {
  for (const call of [
    'dpdx(p.x)',
    'dpdy(p.xy)',
    'fwidth(p.xyz)',
    'dpdxFine(p)',
    'dpdyFine(p.x)',
    'fwidthFine(p.xy)',
    'dpdxCoarse(p.xy)',
    'dpdyCoarse(p.xyz)',
    'fwidthCoarse(p)',
    'textureSample(t,s,p.xy)',
    'textureSampleBias(t,s,p.xy,1.0)',
    'textureSampleGrad(t,s,p.xy,dpdx(p.xy),dpdy(p.xy))',
    'textureSampleCompare(tc,sc,p.xy,0.5)',
  ]) {
    const f = fragmentOf(`let d = ${call}; var e = false; if (p.x > 2.0) { e = true; }
      if (e) { var a = 0.0; for (var k = 0; k < i32(p.y); k++) { a += 1.0; } return vec4f(a * length(d)); }
      return vec4f(0.0);`);
    assert.match(f, /^vec4 _dk = vec4\(0\.0\);$/m, call);
    const helpers = [...f.matchAll(/^(\w+) (_g\d+)\(\1 v\) \{ _dk(\.[xyz]+)? \+= v; return v; \}$/gm)].map((m) => m[2]);
    assert.ok(helpers.length, `${call}: a pin helper`);
    // Each derivative and implicit sample in main code is the argument of a pin helper.
    const pinned = new RegExp(`(?:${helpers.join('|')})[(](?:dFdx|dFdy|fwidth|texture)[(]`, 'g');
    const raw = /(?<![\w.])(?:dFdx|dFdy|fwidth|texture)\(/g;
    const code = f
      .split('\n')
      .filter((l) => !/^\w+ _g\d+\(/.test(l))
      .join('\n');
    assert.equal((code.match(raw) ?? []).length, (code.match(pinned) ?? []).length, `${call}: every derivative pinned`);
    assert.match(f, /_o0 = gl_FragCoord\.w > 0\.0 \? _r : vec4\(_dk\);/, call);
  }
});

test('a fragment without derivatives keeps its outputs unchanged and declares no pin', () => {
  const f = fragmentOf('return textureSampleLevel(t,s,p.xy,0.0) + vec4f(p.x);');
  assert.doesNotMatch(f, /_dk/);
  assert.match(f, /_o0 = gl_FragCoord\.w > 0\.0 \? _r : vec4\(0\.0\);/);
  const v = translateWGSL({
    vertex: { source: V },
    fragment: { source: `${V}\n@fragment fn f()->@location(0) vec4f {return vec4f(1.0);}` },
  });
  assert.doesNotMatch(v.vertex.source, /_dk/);
});

test('the pin reaches integer, depth and narrower outputs, and a discard when there is no output', () => {
  const st = translateWGSL({
    vertex: { source: V },
    fragment: {
      source: `${V}\nstruct O { @location(0) a: vec2u, @location(1) b: f32, @builtin(frag_depth) z: f32 }
      @fragment fn f(@builtin(position) p:vec4f)->O { let d = dpdx(p.x); if (p.y > d) { return O(vec2u(1u), d, 0.5); } return O(vec2u(0u), 0.0, 0.25); }`,
    },
  }).fragment.source;
  assert.match(st, /_o0 = gl_FragCoord\.w > 0\.0 \? _r\.\w+ : uvec2\(_dk\.xy\);/);
  assert.match(st, /_o1 = gl_FragCoord\.w > 0\.0 \? _r\.\w+ : float\(_dk\.x\);/);
  assert.match(st, /gl_FragDepth = gl_FragCoord\.w > 0\.0 \? _r\.\w+ : _dk\.x;/);
  const none = translateWGSL({
    vertex: { source: V },
    fragment: {
      source: `${V}\n@fragment fn f(@builtin(position) p:vec4f) { let d = fwidth(p.x); if (p.y > 1.0) { if (d > 0.5) { discard; } } }`,
    },
  }).fragment.source;
  assert.match(none, /if \(gl_FragCoord\.w <= 0\.0 && _dk != vec4\(0\.0\)\) discard;/);
});

test('a derivative inside select() is evaluated eagerly, never in a per-pixel ternary', () => {
  const f = fragmentOf('let d = select(-2.0, dpdx(p.x), p.y > 1.5); return vec4f(d);');
  assert.doesNotMatch(f, /\?[^;:]*dFdx/);
  assert.match(f, /_g\d+\(-2\.0, _g\d+\(dFdx\(/);
});

// KB-BOUNCE-COMPATUNITS1: ANGLE's Direct3D 11 back end turns a uniform block of one 50-row-or-longer array into a shader
// resource after the stage's textures, and past 16 the GPU process crashes at the first draw. A stage whose texture
// units and uniform blocks together pass its limit declares the rows inside a struct (the same std140 layout); a stage
// that fits keeps the plain array, byte for byte.
function unitsSource(textures, blocks, stage = 'fragment') {
  const decl = [],
    reads = [];
  for (let i = 0; i < textures; i++) {
    decl.push(`@group(0) @binding(${i}) var t${i}: texture_2d<f32>;`);
    reads.push(`textureSampleLevel(t${i}, s, vec2f(0.5), 0.0)`);
  }
  for (let i = 0; i < blocks; i++) {
    decl.push(`@group(1) @binding(${i}) var<uniform> u${i}: array<vec4f, 64>;`);
    reads.push(`u${i}[k]`);
  }
  const sum = reads.length ? reads.join(' + ') : 'vec4f(0.0)';
  return stage === 'fragment'
    ? `${V}\n@group(2) @binding(0) var s: sampler;\n${decl.join('\n')}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f { let k = u32(p.x) % 64u; return ${sum}; }`
    : `@group(2) @binding(0) var s: sampler;\n${decl.join('\n')}
@vertex fn v(@builtin(vertex_index) k: u32) -> @builtin(position) vec4f { return ${sum}; }
@fragment fn f() -> @location(0) vec4f { return vec4f(1.0); }`;
}

test('a stage within its texture units keeps each uniform block a plain uvec4 array', () => {
  const source = unitsSource(14, 2);
  const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
  assert.equal(f.textures.length + f.uniforms.length, 16);
  assert.match(f.source, /uniform _Bf1_0 \{ highp uvec4 _uf1_0\[64\]; \};/);
  assert.doesNotMatch(f.source, /struct _W|#define/);
  // The default limit is 16, so passing it explicitly changes nothing.
  const same = translateWGSL({ vertex: { source }, fragment: { source }, textureUnits: { fragment: 16 } }).fragment;
  assert.equal(same.source, f.source);
});

test('a stage past its texture units holds every uniform block array in a struct of the same layout', () => {
  const source = unitsSource(15, 2);
  const f = translateWGSL({ vertex: { source }, fragment: { source } }).fragment;
  for (const tag of ['f1_0', 'f1_1']) {
    assert.match(f.source, new RegExp(String.raw`struct _W${tag} \{ highp uvec4 r\[64\]; \};`));
    assert.match(f.source, new RegExp(String.raw`layout\(std140\) uniform _B${tag} \{ _W${tag} _w${tag}; \};`));
    assert.match(f.source, new RegExp(String.raw`#define _u${tag} _w${tag}\.r\n`));
    assert.doesNotMatch(f.source, new RegExp(String.raw`highp uvec4 _u${tag}\[`));
  }
  // The device binds the same blocks with the same sizes either way.
  assert.deepEqual(
    f.uniforms.map((u) => [u.block, u.size]),
    [
      ['_Bf1_0', 1024],
      ['_Bf1_1', 1024],
    ],
  );
  // Every row is still read through the block's name, which the #define maps into the struct.
  assert.match(f.source, /_uf1_0\[/);
  // A context with more units keeps the plain arrays.
  const wide = translateWGSL({ vertex: { source }, fragment: { source }, textureUnits: { fragment: 32 } }).fragment;
  assert.doesNotMatch(wide.source, /struct _W|#define/);
});

test('the vertex stage counts against its own texture unit limit', () => {
  const source = unitsSource(15, 2, 'vertex');
  const plain = translateWGSL({ vertex: { source }, fragment: { source }, textureUnits: { vertex: 17 } }).vertex;
  assert.doesNotMatch(plain.source, /struct _W/);
  const over = translateWGSL({ vertex: { source }, fragment: { source }, textureUnits: { vertex: 16 } }).vertex;
  assert.match(over.source, /struct _Wv1_0 \{ highp uvec4 r\[64\]; \};/);
  assert.match(over.source, /#define _uv1_0 _wv1_0\.r/);
});

test('stageUnits counts the units a stage reads before linking: pairs, compare plus load as two, none for a size', () => {
  const source = `${V}
@group(0) @binding(0) var colour: texture_2d<f32>;
@group(0) @binding(1) var sizeOnly: texture_2d<f32>;
@group(0) @binding(2) var shadow: texture_depth_2d;
@group(0) @binding(3) var linear: sampler;
@group(0) @binding(4) var compare: sampler_comparison;
@group(1) @binding(0) var<storage, read> a: array<vec4f>;
@group(1) @binding(1) var<storage, read> b: array<vec4f>;
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(sizeOnly));
  let lit = textureSampleCompareLevel(shadow, compare, p.xy / size, 0.5) + textureLoad(shadow, vec2i(p.xy), 0);
  return textureSampleLevel(colour, linear, p.xy, 0.0) * lit + a[0] + b[0];
}`;
  const shared = translateWGSL({ vertex: { source }, fragment: { source }, sharedStorage: () => true }).fragment;
  const counted = stageUnits(shared);
  assert.deepEqual(
    [counted.units, counted.pairs, counted.storage],
    [4, 3, 1],
    'colour, shadow twice, one data texture',
  );
  assert.deepEqual(
    counted.bindings,
    [
      [0, 2],
      [0, 2],
      [0, 0],
      [1, -1],
    ],
    'in the order the stage reads them',
  );
  assert.ok(
    shared.textures.some((t) => !t.sampled && t.binding === 1),
    'the size-only texture keeps its entry',
  );
  const own = stageUnits(translateWGSL({ vertex: { source }, fragment: { source } }).fragment);
  assert.equal(own.storage, 2, 'storage with its own data textures: one unit each');
});
