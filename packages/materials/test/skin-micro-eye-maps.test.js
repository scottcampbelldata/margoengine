// skin()'s GPU micro-relief and sebum lobe, and the eye and skin maps baked on the CPU: scleraTexture, irisTexture and
// skinDetail. The shader checks read the generated WGSL; the bakes are checked by their numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skin, skinReliefShares, skinSurfaceReflectance } from '../dist/skin.js';
import { eye } from '../dist/eye.js';
import { irisTexture, irisTextureAsync, irisStromaColor, scleraTexture } from '../dist/iris.js';
import { skinDetailHeights } from '../dist/skin-detail.js';

globalThis.GPUBufferUsage ??= { UNIFORM: 64, COPY_DST: 8 };
const source =
  'fn direct_light(s:Surface,v:vec3f,l:vec3f)->vec3f {return vec3f(0);}\nfn fs(){\n  if(!facing&&f.settings.z<0.5){discard;}\n}';

// The WGSL specification's reserved words (WGSL, W3C Candidate Recommendation, section 15.4 "Reserved Words"): a
// `let`, `var` or `fn` named one of these fails to compile ('patch' did, in the first micro-relief shader).
const reserved = new Set(
  `NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become binding_array cast
  catch class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast
  consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit
  export extends extern external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl
  implements import inline instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut
  mutable namespace new nil noexcept noinline nointerpolation noperspective null nullptr of operator package
  packoffset partition pass patch pixelfragment precise precision premerge priv protected pub public readonly ref
  regardless register reinterpret_cast require resource restrict self set shared sizeof smooth snorm static
  static_assert static_cast std subroutine super target template this thread_local throw trait try type typedef
  typeid typename typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where with
  writeonly yield`.split(/\s+/),
);
const declared = (wgsl) => [...wgsl.matchAll(/\b(?:let|var|fn)\s+([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]);

// The highlight's F0 was d'Eon and Luebke's 0.028 (index 1.4) after the spectral model's surface became the stratum
// corneum's 0.0426, so the rendered mirror and the model's colour disagreed.
test("skin's highlight reflects the same surface as its spectral model", () => {
  assert.ok(skinSurfaceReflectance > 0.04 && skinSurfaceReflectance < 0.045, `surface ${skinSurfaceReflectance}`);
  const wgsl = skin().shader(source, 2),
    f0 = Number(/let fresnel=([0-9.]+)\+/.exec(wgsl)?.[1]);
  assert.ok(Math.abs(f0 - skinSurfaceReflectance) < 1e-4, `the highlight's F0 is ${f0}`);
});

test('skin micro is off by default and, on, adds the dermal relief after the skin statements and the sebum lobe', () => {
  const plain = skin().shader(source, 2),
    micro = skin({ micro: 0.6, sebum: 0.3 }).shader(source, 2);
  assert.ok(!plain.includes('margoSkinMicro'), 'plain skin draws no micro-relief');
  assert.ok(micro.includes('fn margoSkinMicro(i:Out,under:Surface)->Surface'));
  assert.ok(micro.includes('s=margoSkinMicro(i,s);'), 'the relief runs on the surface');
  assert.ok(micro.includes('return margoSkinSebum(n,v,l)+(1-fresnel)'), 'the sebum lobe joins the light');
  // 0.064 a unit of strength, in millimetres of slope; metres to millimetres at unitsPerMeter 1.
  // micro 1 is measured skin: the relief's slopes in millimetres per millimetre, scaled by micro (each scale has
  // already faded with the footprint).
  assert.ok(micro.includes('s.n=normalize(s.n-slope*6e-1);'));
  assert.match(micro, /let w=i\.position\*1e\+?3;/);
  assert.deepEqual(skin({ micro: 0.6, sebum: 0.3 }).serialization(), {
    unitsPerMeter: 1,
    thickness: 0.004,
    micro: 0.6,
    sebum: 0.3,
  });
  assert.throws(() => skin({ micro: 2.5 }), RangeError);
  assert.throws(() => skin({ micro: -0.1 }), RangeError);
  assert.throws(() => skin({ sebum: 1.5 }), RangeError);
});

test('no name the skin shaders declare is a WGSL reserved word', () => {
  for (const options of [{}, { oil: 0.3 }, { micro: 1 }, { micro: 1, oil: 0.2 }, { micro: 1, microSpace: 'uv1' }]) {
    const bad = declared(skin(options).shader(source, 2)).filter((name) => reserved.has(name));
    assert.deepEqual(bad, [], `skin(${JSON.stringify(options)}) declares ${bad.join(', ')}`);
  }
});

const pixels = (t) => (t.map ?? t).source.data;
const meanRed = (t, w, h, from, to, rows) => {
  const d = pixels(t);
  let sum = 0,
    n = 0;
  for (let y = rows[0]; y < rows[1]; y++)
    for (let x = Math.floor(from * w); x < Math.floor(to * w); x++) {
      const k = (y * w + x) * 4;
      sum += d[k] - (d[k + 1] + d[k + 2]) / 2;
      n++;
    }
  return sum / n;
};

test('scleraTexture is a warm white, pinker at the nasal corner, with vessels that redden it, and mirrors by side', () => {
  const w = 256,
    h = 128,
    rows = [Math.floor(h * 0.3), Math.floor(h * 0.45)],
    left = scleraTexture({ resolution: w, vessels: 0 }),
    right = scleraTexture({ resolution: w, side: 'right', vessels: 0 }),
    veined = scleraTexture({ resolution: w });
  assert.equal(left.map.source.width, w);
  assert.equal(left.map.source.height, h);
  // u 0.5 is -x (the left eye's nasal corner), u 0 is +x.
  const nasalLeft = meanRed(left, w, h, 0.47, 0.53, rows),
    templeLeft = meanRed(left, w, h, 0, 0.03, rows),
    nasalRight = meanRed(right, w, h, 0, 0.03, rows);
  assert.ok(nasalLeft > templeLeft + 2, `nasal ${nasalLeft} over temporal ${templeLeft}`);
  assert.ok(Math.abs(nasalRight - nasalLeft) < 2, 'the right eye mirrors the left');
  // Near the cornea's pole the sclera is a warm white.
  const d = pixels(left),
    k = (Math.floor(h * 0.25) * w + Math.floor(w * 0.25)) * 4;
  assert.ok(d[k] > 200 && d[k] >= d[k + 1] && d[k + 1] >= d[k + 2], `white ${d.slice(k, k + 3)}`);
  assert.ok(meanRed(veined, w, h, 0.4, 0.6, rows) > nasalLeft + 0.5, 'vessels redden the corner');
  for (const bad of [{ resolution: 100 }, { side: 'up' }, { vessels: 161 }, { seed: 0.5 }])
    assert.throws(() => scleraTexture(bad), bad.side ? TypeError : bad.seed !== undefined ? TypeError : RangeError);
  // The relief keeps its slope whatever the resolution (differences over two texels, scaled). The finest noise
  // octave is only resolved from about 1024 round, so the check compares 1024 with 2048; unscaled, the ratio was 0.55.
  const slope = (t, w2, h2) => {
    const n = pixels(t.normalMap ?? t);
    let s = 0;
    for (let y = Math.floor(h2 * 0.3); y < Math.floor(h2 * 0.6); y++)
      for (let x = 0; x < w2; x++) s += Math.abs(n[(y * w2 + x) * 4] - 127.5);
    return s / (w2 * Math.floor(h2 * 0.3));
  };
  const coarse = slope(scleraTexture({ resolution: 1024, vessels: 0 }).normalMap, 1024, 512),
    fine = slope(scleraTexture({ resolution: 2048, vessels: 0 }).normalMap, 2048, 1024);
  assert.ok(fine / coarse > 0.85 && fine / coarse < 1.2, `slope ratio ${fine / coarse}`);
});

// The vessels used to start only near the nasal and temporal corners, so a turning eye showed a bare white ball above,
// below and behind them: every way round the ball now carries vessels from the limbus back.
test('scleraTexture runs vessels all round the ball, not only in the corners the open lids show', () => {
  const w = 512,
    h = 256,
    bare = pixels(scleraTexture({ resolution: w, vessels: 0 })),
    veined = pixels(scleraTexture({ resolution: w })),
    red = (d, k) => d[k] - (d[k + 1] + d[k + 2]) / 2,
    sectors = 8;
  for (let s = 0; s < sectors; s++) {
    let hit = 0,
      n = 0;
    for (let y = Math.floor(h * 0.3); y < Math.floor(h * 0.56); y++)
      for (let x = Math.floor((s / sectors) * w); x < Math.floor(((s + 1) / sectors) * w); x++) {
        const k = (y * w + x) * 4;
        if (red(veined, k) > red(bare, k) + 6) hit++;
        n++;
      }
    assert.ok(hit / n > 0.05, `sector ${s}: ${((100 * hit) / n).toFixed(1)}% carries vessels`);
  }
});

// The nasal half's pinker tint switched to the temporal half's in one texel straight above and below the cornea, a hard
// line across the white once a turned eye showed it.
test('scleraTexture blends its corner tint round the ball with no seam above or below the cornea', () => {
  const w = 1024,
    h = 512,
    d = pixels(scleraTexture({ resolution: w, vessels: 0 }));
  for (const u of [0.25, 0.75]) {
    const c = Math.round(u * w);
    let seam = 0,
      typical = 0;
    for (let y = Math.floor(h * 0.6); y < Math.floor(h * 0.75); y++) {
      const at = (x) => d[(y * w + x) * 4 + 1];
      seam = Math.max(seam, Math.abs(at(c) - at(c - 1)));
      typical = Math.max(typical, Math.abs(at(c + 8) - at(c + 7)), Math.abs(at(c - 8) - at(c - 9)));
    }
    assert.ok(seam <= typical + 1, `u ${u}: green steps ${seam} across the meridian, ${typical} beside it`);
  }
});

// A colour change baked a new 1024 iris in one go and stopped the page for about a second (far longer on a slow
// machine): the sliced bake gives the same picture and hands the thread back between slices.
test('irisTextureAsync bakes the same iris in slices, giving the page turns, and stops on its signal', async () => {
  const options = { preset: 'hazel', seed: 3, resolution: 256 },
    whole = irisTexture(options);
  let turns = 0,
    running = true;
  const count = () => {
    if (!running) return;
    turns++;
    setTimeout(count, 0);
  };
  setTimeout(count, 0);
  const sliced = await irisTextureAsync({ ...options, slice: 0.5 });
  running = false;
  assert.deepEqual(sliced.pixels, whole.pixels);
  assert.ok(turns > 3, `the page got ${turns} turns during the bake`);
  const stop = new AbortController();
  const pending = irisTextureAsync({ ...options, slice: 0.5, signal: stop.signal });
  stop.abort(new Error('changed my mind'));
  await assert.rejects(pending, /changed my mind/);
  await assert.rejects(irisTextureAsync({ slice: 0 }), RangeError);
  await assert.rejects(irisTextureAsync({ resolution: 100 }), RangeError);
});

// Each vessel was a row of discs one walk step apart, about 2.5 texels, wider than a thin vessel's disc, so the thin
// ones were drawn as dotted lines: four trunks and their branches came out as 1927 separate pieces.
test('scleraTexture draws its vessels as continuous lines, not rows of dots', () => {
  const w = 1024,
    h = 512,
    bare = pixels(scleraTexture({ resolution: w, vessels: 0 })),
    veined = pixels(scleraTexture({ resolution: w, vessels: 4 })),
    mask = new Uint8Array(w * h),
    seen = new Uint8Array(w * h);
  for (let k = 0; k < w * h; k++) mask[k] = bare[k * 4 + 1] - veined[k * 4 + 1] > 4 ? 1 : 0;
  let pieces = 0;
  for (let k = 0; k < w * h; k++) {
    if (!mask[k] || seen[k]) continue;
    pieces++;
    const stack = [k];
    seen[k] = 1;
    while (stack.length) {
      const p = stack.pop(),
        x = p % w,
        y = Math.floor(p / w);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy,
            q = yy * w + ((x + dx + w) % w);
          if (yy >= 0 && yy < h && mask[q] && !seen[q]) {
            seen[q] = 1;
            stack.push(q);
          }
        }
    }
  }
  assert.ok(pieces <= 40, `four trunks drew ${pieces} separate pieces`);
});

// The default drew 36 trunks whose vessels ran to the limbus: they covered a fifth to a quarter of the white the open lids
// show and a tenth of the ring round the cornea, a bloodshot eye where a healthy one (Efron grade 0 to 1) has a few
// fine corner vessels and a clear white by the cornea.
test('scleraTexture defaults to a healthy eye: a clear ring round the cornea and sparse vessels on the white', () => {
  const w = 1024,
    h = 512,
    bare = pixels(scleraTexture({ resolution: w, vessels: 0 })),
    veined = pixels(scleraTexture({ resolution: w })),
    cover = (from, to) => {
      let n = 0,
        hit = 0;
      for (let y = Math.floor(from * h); y < to * h; y++)
        for (let x = 0; x < w; x++, n++) if (bare[(y * w + x) * 4 + 1] - veined[(y * w + x) * 4 + 1] > 12) hit++;
      return hit / n;
    };
  assert.ok(cover(0.17, 0.25) < 0.01, `vessels cover ${cover(0.17, 0.25)} of the ring round the cornea`);
  for (const [from, to] of [
    [0.25, 0.35],
    [0.35, 0.45],
  ])
    assert.ok(cover(from, to) < 0.12, `vessels cover ${cover(from, to)} of the white from v ${from} to ${to}`);
  assert.ok(cover(0.45, 0.6) > 0.02, 'the white toward the corners still has its vessels');
});

// Beside photographs the iris read as white hairs over a smooth blue: lone thin bright strands (the brightest 1% of
// the ciliary zone 2.25 times its median), few faint crypts (2.7% of the band round the collarette under half its
// median, none at all on a brown iris) and a root only 0.72 as bright as the mid iris, where the photographs show a
// dark limbal ring.
test('irisTexture draws a fibrous stroma with dark crypts and a dark limbal ring', () => {
  for (const [preset, crypts] of [
    ['blue', 0.05],
    ['brown', 0.02],
  ]) {
    const n = 512,
      pupil = 0.3,
      { pixels } = irisTexture({ preset, resolution: n }),
      bands = { limbus: [], mid: [], cryptBand: [], ciliary: [] };
    for (let row = 0; row < n; row++)
      for (let col = 0; col < n; col++) {
        const rho = Math.hypot(((col + 0.5) / n - 0.5) * 2, ((row + 0.5) / n - 0.5) * 2),
          r = (rho - pupil) / (1 - pupil);
        if (r < 0 || r > 1) continue;
        const k = (row * n + col) * 3,
          lum = 0.2126 * pixels[k] + 0.7152 * pixels[k + 1] + 0.0722 * pixels[k + 2];
        if (r > 0.9) bands.limbus.push(lum);
        else if (r > 0.45 && r < 0.75) bands.mid.push(lum);
        if (r > 0.15 && r < 0.6) bands.cryptBand.push(lum);
        if (r > 0.5 && r < 0.85) bands.ciliary.push(lum);
      }
    const mean = (a) => a.reduce((t, v) => t + v, 0) / a.length,
      at = (a, f) => [...a].sort((x, y) => x - y)[Math.floor(f * (a.length - 1))],
      ring = mean(bands.limbus) / mean(bands.mid),
      median = at(bands.cryptBand, 0.5),
      dark = bands.cryptBand.filter((v) => v < 0.5 * median).length / bands.cryptBand.length,
      strands = at(bands.ciliary, 0.99) / at(bands.ciliary, 0.5);
    assert.ok(ring < 0.45, `${preset}: limbal ring ${ring.toFixed(3)} of the mid iris`);
    assert.ok(dark > crypts, `${preset}: crypts ${(dark * 100).toFixed(1)}% of the collarette band`);
    assert.ok(strands < 1.7, `${preset}: brightest strands ${strands.toFixed(2)} times the median`);
  }
});

test('irisTexture: darker presets carry more melanin, the map is square, and options are checked', () => {
  const blue = irisTexture({ preset: 'blue', resolution: 128 }),
    brown = irisTexture({ preset: 'darkBrown', resolution: 128 });
  const mean = (p) => p.reduce((a, b) => a + b, 0) / p.length;
  assert.ok(mean(brown.pixels) < mean(blue.pixels), 'dark brown is darker than blue');
  assert.equal(blue.irisMap.width, 128);
  assert.equal(blue.irisMapRadius, 0.5);
  const [r, , b] = irisStromaColor(0.02, 0),
    [r2, , b2] = irisStromaColor(0.9, 0.3);
  assert.ok(b > r, 'little melanin scatters blue');
  assert.ok(r2 > b2, 'much melanin is brown');
  assert.throws(() => irisTexture({ resolution: 100 }), RangeError);
});

test('skinDetail averages the skin colour to 1, tiles without a seam, and its relief band adds height', () => {
  const options = { size: 0.004, resolution: 128, seed: 3 },
    { heights, color, resolution: n } = skinDetailHeights(options);
  for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let k = 0; k < n * n; k++) s += color[k * 3 + c];
    assert.ok(Math.abs(s / (n * n) - 1) < 1e-4, `channel ${c} mean ${s / (n * n)}`);
  }
  // The step across the tile's edge is no larger than the steps inside it.
  let inside = 0,
    edge = 0;
  for (let row = 0; row < n; row++) {
    inside = Math.max(inside, Math.abs(heights[row * n + 1] - heights[row * n]));
    edge = Math.max(edge, Math.abs(heights[row * n] - heights[row * n + n - 1]));
  }
  assert.ok(edge <= inside * 1.5 + 1e-6, `edge ${edge} against ${inside}`);
  const flat = skinDetailHeights({ ...options, relief: 0 }).heights;
  let differ = 0;
  for (let k = 0; k < n * n; k++) differ = Math.max(differ, Math.abs(flat[k] - heights[k]));
  assert.ok(differ > 0.005, `relief changes heights by ${differ} mm`);
  assert.throws(() => skinDetailHeights({ relief: -1 }), RangeError);
});

test('world micro-relief blends three planes, so no seam shows where the nearest axis changes', () => {
  const world = skin({ micro: 1 }).shader(source, 2);
  // Before, an if picked one plane by the largest normal component: a hard seam at 45 degrees.
  assert.ok(!world.includes('if (g.x>=g.y && g.x>=g.z)'), 'no plane switch');
  assert.match(world, /let g=pow\(abs\(margoSkinMesh\),vec3f\(4\.0\)\); let k=g\/max\(g\.x\+g\.y\+g\.z,1e-6\);/);
  for (const plane of ['w.zy', 'w.xz', 'w.xy']) assert.ok(world.includes(`margoMicroPlane(${plane},`), plane);
});

test('uv1 micro-relief reads the rest position from the second UV set, so a blink does not slide the pores', () => {
  const rest = skin({ micro: 0.6, microSpace: 'uv1' }),
    code = rest.shader(source, 2);
  assert.ok(
    code.includes('let mm=i.uv.zw*1e+3;') || code.includes('let mm=i.uv.zw*1e3;'),
    'millimetres of the rest face',
  );
  assert.ok(!code.includes('i.position*1e'), 'the relief does not read the moving position');
  assert.match(code, /let r1=cross\(p2,s\.n\); let r2=cross\(s\.n,p1\);/);
  assert.deepEqual(rest.serialization(), {
    unitsPerMeter: 1,
    thickness: 0.004,
    micro: 0.6,
    sebum: 0.36,
    microSpace: 'uv1',
  });
  assert.throws(() => skin({ micro: 1, microSpace: 'uv' }), TypeError);
});

const eyeSource =
  'fn direct_light(s:Surface,v:vec3f,l:vec3f)->vec3f {x}\nstruct Out {\n a:f32\n}\nlet p=f.model*vec4f(i.p,1);\nif(!facing&&f.settings.z<0.5){discard;}';
test("eye() draws scleraMap in the eye's own turning frame, so the vessels move with the gaze", () => {
  const texture = { bind: () => [{ view: 1 }, { sampler: 1 }] },
    plain = eye().shader(eyeSource, 3),
    mapped = eye({ scleraMap: texture, scleraNormalMap: texture, scleraNormalScale: 0.5 }).shader(eyeSource, 3);
  assert.ok(!plain.includes('margoEyeScleraMap'));
  assert.ok(mapped.includes('@group(3) @binding(136) var margoEyeScleraMap:texture_2d<f32>;'));
  assert.ok(mapped.includes('@group(3) @binding(138) var margoEyeScleraNormalMap:texture_2d<f32>;'));
  // u round the eye's moved axis from its right toward its up, v from the pole: read from right, up and axis, which
  // follow() turns, never from the mesh's UVs.
  assert.ok(mapped.includes('let ud=vec3f(dot(d,right),dot(d,up),height)/max(radius,1e-9);'));
  assert.ok(mapped.includes('textureSampleGrad(margoEyeScleraMap,margoEyeScleraSampler,vec2f(su,sv),sdx,sdy)'));
  assert.ok(mapped.includes('*5e-1;') || mapped.includes('*5.0e-1') || /\(tu\*tex\.x\+tv\*tex\.y\)\*5/.test(mapped));
  assert.ok(mapped.includes('s.n=normalize(mix(scleraN,cn,cornea))'));
  const bad = declared(mapped).filter((name) => reserved.has(name));
  assert.deepEqual(bad, []);
  const device = { createBuffer: () => ({ destroy() {} }), queue: { writeBuffer() {} } };
  const bound = eye({ scleraMap: texture, scleraNormalMap: texture })
    .bindings(device)
    .map((e) => e.binding);
  assert.deepEqual(bound.slice(-4), [136, 137, 138, 139]);
  assert.throws(() => eye({ scleraMap: {} }), TypeError);
  assert.throws(() => eye({ scleraNormalScale: 3 }), RangeError);
});

test('micro-relief is pores as dimples and furrows in real millimetres, each scale faded below a pixel, never grain', () => {
  const code = skin({ micro: 1 }).shader(source, 2);
  // Follicle openings 0.6 mm apart, 0.02 to 0.05 mm in radius; enlarged pores 1.7 mm apart (about 30 a square
  // centimetre), 0.06 to 0.12 mm; follicle pits 0.29 mm apart; all scaled by the region's pore density.
  assert.ok(code.includes('margoPores(mm,0.6,11.0,0.75*density,0.02,0.03,0.42*fine)'));
  assert.ok(code.includes('margoPores(mm,1.7,29.0,0.85*density,0.06,0.06,0.5*fine)'));
  assert.ok(code.includes('margoPores(mm,0.29,53.0,0.45*density,0.018,0.014,0.3*fine)'));
  assert.ok(code.includes('g+=dd*(2.0*depth*e/r);'), 'the exact slope of a Gaussian dimple');
  // Secondary lines 7 micrometres deep and primary lines 13, the ones the eye sees, in three directions. A primary line
  // is a V floor inside plateaus domed toward it: flat plateaus cut by a narrow groove read as crackle glaze, each line
  // a thin crack with a lit rim, and only the floor, not the dome, darkens the colour.
  assert.ok(code.includes('return vec3f(-line*0.007,-primary.x*0.013,max(line,primary.y*0.35));'));
  assert.ok(code.includes('fall=1.0-t; return vec2f(0.3*core+0.7*fall*fall*fall,core);'), 'domed plateaus');
  assert.ok(code.includes('let qa=margoGroove(pa,0.8)*'));
  // Grooves read redder and darker, not grey, by the share of them the light under the skin keeps.
  assert.ok(code.includes('s.base.rgb*(vec3f(1.0)-(c.y*0.8*rp+c.z*0.5*rl)*vec3f(0.04,0.09,0.08))'));
  assert.ok(code.includes('let pc=dot(mm,vec2f(-0.174,-0.985))/1.1'));
  // The grain of noise bumps that read as plaster is gone.
  assert.ok(!code.includes('mm*18.5') && !code.includes('let grain='), 'no grain');
  // Pores and secondary lines fade from 0.02 to 0.1 mm a pixel; primary lines, a millimetre apart, hold to 0.3 mm.
  assert.ok(
    code.includes('margoFadeFine=1.0-smoothstep(0.02,0.1,foot); margoFadeCoarse=1.0-smoothstep(0.08,0.3,foot);'),
  );
  assert.ok(code.includes('let primary=max(max(qa,qb),qc)*margoFadeCoarse;'));
  assert.ok(code.includes('let line=(la*0.9+lb*0.7)*runs*margoFadeFine;'));
});

test('poreMap sets the pore density on the UVs: no binding without it, 140 and 141 with it, checked', () => {
  const texture = { bind: () => [{ view: 1 }, { sampler: 1 }] },
    plain = skin({ micro: 1 }).shader(source, 2),
    mapped = skin({ micro: 1, poreMap: texture }).shader(source, 2);
  assert.ok(!plain.includes('margoPoreMap') && plain.includes('margoPoreDensity=1.0;'));
  assert.ok(mapped.includes('@group(2) @binding(140) var margoPoreMap:texture_2d<f32>;'));
  assert.ok(mapped.includes('margoPoreDensity=clamp(textureSample(margoPoreMap,margoPoreSampler,i.uv.xy).r,0.0,1.0);'));
  assert.ok(mapped.includes('let c=margoDermal(mm,margoPoreDensity);'));
  assert.deepEqual(
    declared(mapped).filter((name) => reserved.has(name)),
    [],
  );
  globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, COPY_SRC: 1 };
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    features: new Set(),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createSampler: () => ({}),
    queue: { writeTexture() {} },
  };
  assert.deepEqual(
    skin({ micro: 1, poreMap: texture })
      .bindings(device)
      .map((e) => e.binding),
    [130, 131, 132, 140, 141],
  );
  assert.deepEqual(
    skin({ micro: 1 })
      .bindings(device)
      .map((e) => e.binding),
    [130, 131, 132],
  );
  assert.throws(() => skin({ micro: 1, poreMap: {} }), TypeError);
  assert.throws(() => skin({ poreMap: texture }), TypeError, 'pores need micro');
});

test("the sebum's narrow lobe widens by the relief a pixel cannot draw, so pore rims do not flash single pixels", () => {
  const code = skin({ micro: 1 }).shader(source, 2);
  assert.ok(
    /margoSebumRough=sqrt\(sqrt\(sebumAlpha\*sebumAlpha\*sebumAlpha\*sebumAlpha\+\(1\.0-fade\)\*0\.035\*1[.e+0]*\+margoSkinSpread\)\);/.test(
      code,
    ),
    'Toksvig widening on the sebum lobe',
  );
});

test('the relief a pixel still draws widens both lobes by its normal spread, so a point light does not speckle', () => {
  // Beside the nose a point light lit single pixels white: the drawn relief turned the normal within a pixel and the
  // narrow lobes caught it. Kaplanyan et al. 2016 and Tokuyoshi and Kaplanyan 2019: the normal's screen derivatives give
  // a variance (pixel filter 0.25) added to alpha squared, capped at 0.18.
  const code = skin({ micro: 1 }).shader(source, 2),
    at = (t) => code.indexOf(t);
  assert.ok(code.includes('margoSkinSpread=min(0.5*(dot(dn1,dn1)+dot(dn2,dn2)),0.18);'), 'spread from the normal');
  assert.ok(code.includes('s.roughness=min(sqrt(sqrt(rough2*rough2+margoSkinSpread)),0.92);'), 'the skin lobe widens');
  // Both layouts share margoSkinMicro's body: a name declared twice there does not compile (r2 clashed with uv1's frame).
  for (const microSpace of ['world', 'uv1']) {
    const all = skin({ micro: 1, microSpace }).shader(source, 2),
      body = all.slice(all.indexOf('fn margoSkinMicro('), all.indexOf('fn margoSkinSebum(')),
      names = [...body.matchAll(/let (\w+)=/g)].map((m) => m[1]);
    assert.deepEqual(
      names.filter((n, k) => names.indexOf(n) !== k),
      [],
      microSpace,
    );
  }
  assert.ok(at('let dn1=dpdx(s.n)') > at('s.n=normalize(s.n-slope'), 'measured on the relief normal');
  assert.ok(at('margoSkinSpread+') < 0 && at('+margoSkinSpread)') > at('margoSkinSpread=min'), 'sebum reads it after');
  assert.ok(!skin({}).shader(source, 2).includes('margoSkinSpread'), 'plain skin is unchanged');
});

test('pores and furrows take their share of the highlight (cavity), and plain skin keeps all of it', () => {
  for (const options of [{}, { oil: 0.3 }, { micro: 1 }, { micro: 1, oil: 0.3 }]) {
    const code = skin(options).shader(source, 2);
    assert.ok(code.includes('fresnel*margoSkinCavity/max(4*nv,0.0001)'), JSON.stringify(options));
    assert.ok(code.includes('margoSkinCavity=1.0;'), 'reset before the relief sets it');
  }
  assert.ok(skin({ micro: 1 }).shader(source, 2).includes('margoSkinCavity=1.0-hidden;'));
});

// A furrow's floor lost 0.44 of its highlight and a pore's 0.28, as deep cavities: every 13 micrometre furrow drew as a
// dark crack and the face read as crackle glaze beside real photographs. Their floors see most of the sky.
test('a furrow or pore hides only the sky its measured walls block', () => {
  const code = skin({ micro: 1 }).shader(source, 2),
    [, pore, line] = /let hidden=c\.y\*([0-9.]+)\+c\.z\*([0-9.]+);/.exec(code) ?? [];
  // The relief's shares are (0, pore, line): margoDermal puts the pore share third and the line share fourth. The
  // first form of this check put the line's value on the pore share and the pore's on the line's.
  assert.ok(code.includes('vec4f(gx.y,gy.y,max(big.z,small.z*0.6)*fine,f0.z)'), 'the pore share, then the line share');
  assert.ok(code.includes('vec3f(0.0,c[1].z,c[1].w)'));
  // A secondary line's V floor, 7 micrometres deep and 14 to its edge: the floor sees cos(atan(7 / 14)) of the sky.
  assert.ok(Math.abs(Number(line) - (1 - Math.cos(Math.atan(0.5)))) < 1e-4, `line ${line}`);
  // A pore half as deep as its radius: a cylinder's floor sees r^2 / (r^2 + d^2).
  assert.ok(Math.abs(Number(pore) - 0.2) < 1e-4, `pore ${pore}`);
  assert.ok(Number(line) < 0.15 && Number(pore) < 0.25, 'no floor loses more than its geometry hides');
});

// The skin read as crackle glaze on frames beside real photographs: its relief turned the normal of the diffuse light
// as fully as the highlight's, though light that scatters under skin leaves spread over the profile and shows little of
// grooves a few hundredths of a millimetre wide.
test('the diffuse light sees the fine relief blurred by the profile; the highlight sees all of it', () => {
  const shares = skinReliefShares();
  for (const key of ['pore', 'line', 'primary']) for (const v of shares[key]) assert.ok(v > 0 && v < 1, `${key} ${v}`);
  for (const key of ['pore', 'line', 'primary'])
    assert.ok(shares[key][0] < shares[key][1] && shares[key][1] < shares[key][2], `${key}: red blurs most, blue least`);
  // Secondary lines 0.028 mm wide under d'Eon and Luebke's profile, whose narrowest term spreads 0.08 mm: a few percent.
  assert.ok(shares.line[2] < 0.1 && shares.pore[2] < 0.2, `line ${shares.line}, pore ${shares.pore}`);
  assert.ok(shares.primary[2] > shares.line[2] * 2, 'the domes between primary lines are broad and show more');
  // A lone Gaussian line of variance a blurred by a Gaussian of variance v keeps (a / (a + v))^(3/4) of its
  // root-mean-square slope (its height falls by sqrt(a / (a + v)) and it widens): check a single-term profile by it.
  const one = skinReliefShares([[0.0064, 1, 1, 1]]),
    a = 0.028 ** 2 / 2;
  assert.ok(Math.abs(one.line[0] - (a / (a + 0.0064)) ** 0.75) < 0.005, `one-term line ${one.line[0]}`);
  // A wider profile (Burley's, by radius) blurs more, and the result is cached per profile.
  const wide = skinReliefShares({ radius: [3.67, 1.37, 0.68] });
  assert.ok(wide.line[0] < shares.line[0]);
  assert.equal(skinReliefShares(), shares);
  // The shader: the highlight's normal takes the whole slope; each colour's diffuse normal the families' shares of it.
  const code = skin({ micro: 1 }).shader(source, 2);
  assert.ok(code.includes('margoSkinUnder=s.n;') && code.includes('s.n=normalize(s.n-slope*'));
  const [, rl] = /let rl=vec3f\(([^)]*)\)/.exec(code) ?? [];
  assert.deepEqual(
    rl
      .split(',')
      .map(Number)
      .map((v) => v.toFixed(4)),
    shares.line.map((v) => v.toFixed(4)),
  );
  assert.ok(code.includes('let scattered=vec3f(margoSkinRead(margoSkinDiffuseN(n,0),l).r'));
  assert.ok(code.includes('normalize(mix(m,under,array<f32,3>(0.25,0.6,1.0)[c])-margoSkinDiff[c])'));
  // Without micro the diffuse normal is the shading normal, as before.
  assert.ok(skin().shader(source, 2).includes('margoSkinUnder=vec3f(0.0);'));
});

test('fuzz adds a Charlie sheen lobe for vellus hair, off by default', () => {
  assert.ok(skin().shader(source, 2).includes('let fuzzed=vec3f(0.0);'));
  const code = skin({ fuzz: 0.5, fuzzRoughness: 0.5 }).shader(source, 2);
  // alpha = roughness^2 = 0.25: (2 + 1/alpha) sin^(1/alpha) / 2 pi, Neubelt and Pettineo's visibility.
  assert.match(code, /let charlie=\(2\.0\+1\.0\/2\.5e-1\)\*pow\(sinh2,2e\+0\)\/6\.2831853;/);
  assert.ok(code.includes('*charlie*nl/max(4.0*(nl+nv-nl*nv),0.0001)'));
  assert.deepEqual(skin({ fuzz: 0.5 }).serialization(), {
    unitsPerMeter: 1,
    thickness: 0.004,
    fuzz: 0.5,
    fuzzColor: [0.95, 0.86, 0.8],
    fuzzRoughness: 0.6,
  });
  assert.throws(() => skin({ fuzz: 2 }), RangeError);
  assert.throws(() => skin({ fuzzRoughness: 0 }), RangeError);
  assert.throws(() => skin({ fuzzColor: [1, 1] }), RangeError);
});
