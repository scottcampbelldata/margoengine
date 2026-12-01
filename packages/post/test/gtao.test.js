import test from 'node:test';
import assert from 'node:assert/strict';
import { GTAO, PostStack, SSAO } from '../dist/index.js';
import { harness, modules, written } from './support.js';

const kernel = (log) => modules(log).find((code) => code.includes('fn arc('));

for (const samples of [4, 1])
  test(`GTAO runs SSAO's G-buffer, blur and ambient replay with its own horizon kernel (${samples}x)`, async () => {
    const h = harness({ samples }),
      gtao = new GTAO({ radius: 1.5, slices: 3, steps: 5 }),
      ssao = harness({ samples });
    const log = h.gpu.record(() => {
        h.engine.use(new PostStack([gtao]));
        h.frame();
      }),
      reference = ssao.gpu.record(() => {
        ssao.engine.use(new PostStack([new SSAO()]));
        ssao.frame();
      });
    const code = kernel(log);
    assert.ok(code, 'GTAO kernel compiled');
    assert.match(code, /0\.25\*\(cos\(g\)-cos\(2\.0\*h-g\)\+2\.0\*h\*sin\(g\)\)/, 'the closed-form slice visibility');
    // Every other shader is SSAO's own (extract, blur, ambient replay, composite).
    const others = modules(log).filter((c) => c !== code),
      expected = modules(reference).filter((c) => !c.includes('kernel[i]'));
    assert.deepEqual(others, expected);
    // Frame uniform: radius, steps, slices, enabled, then the viewport.
    const v = written(log, 224);
    assert.deepEqual([...v.subarray(48, 56)], [1.5, 5, 3, 1, 1280, 720, 0, 0]);
    // The 4x4 tile: each slice rotation and each step offset once.
    const tile = written(log, 512),
      rotations = [],
      offsets = [];
    for (let i = 0; i < 16; i++) {
      rotations.push(tile[i * 4] * 16 - 0.5);
      offsets.push(tile[i * 4 + 1] * 16 - 0.5);
    }
    assert.deepEqual(
      rotations.slice().sort((a, b) => a - b),
      [...Array(16).keys()],
    );
    assert.deepEqual(
      offsets.slice().sort((a, b) => a - b),
      [...Array(16).keys()],
    );
    assert.equal(h.draws.filter((d) => d.pipeline).length, 1, 'one ambient replay per frame');
    gtao.options.slices = 1;
    gtao.enabled = false;
    const next = written(
      h.gpu.record(() => h.frame()),
      224,
    );
    assert.deepEqual([next[50], next[51]], [1, 0], 'options and enabled are read per frame');
    h.engine.removePlugin('post:stack');
    await null; // released resources are destroyed at the end of the task
    assert.deepEqual(h.live(), [], 'disposal releases every GPU resource');
  });

test('GTAO runs only in a PostStack; GTAO.attach gives it one of its own', async () => {
  const h = harness();
  assert.throws(() => h.engine.use(new GTAO()), {
    name: 'MargoError',
    code: 'state',
    message: /GTAO.attach\(engine\)/,
  });
  const gtao = GTAO.attach(h.engine, { radius: 2 });
  assert.ok(h.engine.hasPlugin('post:stack') && h.engine.hasPlugin('gtao'));
  assert.ok(gtao instanceof GTAO && gtao.name === 'gtao');
  h.frame();
  gtao.dispose();
  assert.ok(!h.engine.hasPlugin('post:stack') && !h.engine.hasPlugin('gtao'), 'disposal removes its stack');
  await null; // released resources are destroyed at the end of the task
  assert.deepEqual(h.live(), []);
});

// KB-GTAO-DEPTHMIPS1: a near surface of a supersampled film frame spans thousands of pixels of GTAO's radius, so each of
// its 80 depth samples missed the cache (3.9 s of a 6.8 s Last Train frame). depthMips searches a mip chain instead.
test('GTAO depthMips builds a depth mip chain before the occlusion pass and searches it by sample distance', async () => {
  const run = (depthMips) => {
    const h = harness({ samples: 4 }),
      gtao = new GTAO({ radius: 1, slices: 2, steps: 6, depthMips });
    const log = h.gpu.record(() => {
      h.engine.use(new PostStack([gtao]));
      h.frame();
    });
    return { log, code: kernel(log) };
  };
  const off = run(false),
    on = run(true);
  assert.ok(!off.code.includes('occluderMips'), 'off: the full depth, as before');
  assert.match(on.code, /var occluderMips:texture_2d<f32>/);
  assert.match(on.code, /fn occluderAt\(q:vec2i,h:f32\)->f32/);
  assert.ok(!on.code.includes('textureLoad(occluderDepth,q,0)'), 'every horizon sample reads the chain');
  const chains = on.log.filter((e) => e[0] === 'texture' && e[2]?.format === 'r32float' && e[2]?.mipLevelCount > 1);
  assert.equal(chains.length, 1, 'one r32float mip chain');
  const levels = chains[0][2].mipLevelCount,
    dispatches = (log) => log.filter((e) => e[0] === 'pass.dispatchWorkgroups').length;
  assert.equal(levels, 6, 'the full size and 5 smaller levels');
  assert.equal(dispatches(on.log) - dispatches(off.log), levels, 'one dispatch a level, each frame');
  assert.throws(() => new GTAO({ depthMips: 1 }), RangeError);
});

test('GTAO rejects invalid options and ignores the SSAO tier preset', () => {
  for (const options of [{ radius: 0 }, { radius: 101 }, { slices: 0 }, { slices: 5 }, { steps: 2.5 }, { steps: 17 }])
    assert.throws(() => new GTAO(options), RangeError);
  assert.throws(() => new GTAO({ enabled: 1 }), RangeError);
  globalThis.margoPreset = { ssao: { enabled: false, samples: 4 } };
  try {
    assert.deepEqual(new GTAO().options, {});
    assert.equal(new SSAO().options.samples, 4, 'SSAO still reads its own');
  } finally {
    delete globalThis.margoPreset;
  }
});

test("GTAO's slice visibility integrates to 1 over the open hemisphere for any normal", () => {
  // The shader's own closed form (eq. 10 of Jimenez et al. 2016), evaluated here over the slices the kernel takes.
  const h = harness();
  const code = kernel(h.gpu.record(() => h.engine.use(new PostStack([new GTAO()])))),
    body = code.match(/fn arc\(h:f32,g:f32\)->f32 \{return ([^;]+);\}/)[1],
    arc = new Function('h', 'g', `const {cos,sin}=Math;return ${body};`);
  for (const tilt of [0, 0.3, 0.9, 1.4]) {
    const n = [Math.sin(tilt), 0, Math.cos(tilt)];
    let sum = 0;
    const slices = 720;
    for (let k = 0; k < slices; k++) {
      const phi = ((k + 0.5) * Math.PI) / slices,
        side = [Math.cos(phi), Math.sin(phi), 0],
        axis = [-side[1], side[0], 0],
        along = n[0] * axis[0] + n[1] * axis[1],
        p = [n[0] - axis[0] * along, n[1] - axis[1] * along, n[2]],
        weight = Math.hypot(...p),
        g = Math.sign(p[0] * side[0] + p[1] * side[1] || 1) * Math.acos(Math.min(1, p[2] / weight));
      sum += weight * (arc(g - Math.PI / 2, g) + arc(g + Math.PI / 2, g));
    }
    assert.ok(Math.abs(sum / slices - 1) < 1e-4, `tilt ${tilt}: ${sum / slices}`);
  }
});

// Sky occlusion (KB-LOOK-POST-SKYOCC1): a second, longer horizon search clamped to the sky half of each slice.
test('GTAO sky occlusion is off by default with the plain uniform, and on writes its reach and steps', async () => {
  const off = harness(),
    gtao = new GTAO({ radius: 1.5, slices: 3, steps: 5 }),
    log = off.gpu.record(() => {
      off.engine.use(new PostStack([gtao]));
      off.frame();
    });
  assert.match(
    kernel(log),
    /fn sky\(p:vec2i,position:vec3f,n:vec3f,v:vec3f,cell:vec4f,slices:u32,size:vec2u\)->f32 \{\n  if\(f\.size\.z<=0\.0\)\{return 1\.0;\}/,
  );
  assert.deepEqual([...written(log, 224).subarray(48, 56)], [1.5, 5, 3, 1, 1280, 720, 0, 0], 'size.zw stay 0 when off');
  gtao.options.skyRadius = 8;
  await null;
  assert.deepEqual(
    [
      ...written(
        off.gpu.record(() => off.frame()),
        224,
      ).subarray(54, 56),
    ],
    [8, 16],
  );
  gtao.options.skySteps = 24;
  await null;
  assert.deepEqual(
    [
      ...written(
        off.gpu.record(() => off.frame()),
        224,
      ).subarray(54, 56),
    ],
    [8, 24],
  );
  for (const bad of [
    { skyRadius: -1 },
    { skyRadius: 1001 },
    { skyRadius: Number.NaN },
    { skySteps: 0 },
    { skySteps: 33 },
    { skySteps: 1.5 },
  ])
    assert.throws(() => new GTAO(bad), {
      name: 'RangeError',
      message: /skyRadius 0 to 1000, skySteps an integer 1-32/,
    });
});

test("GTAO's sky term gives an infinite slot's floor its view factor to the opening", () => {
  // The shader's own arc and sky clamp, over many slices, with each slice's horizon from the slot's rims: the floor at
  // the middle of a slot of width w and depth h, seen from straight above, sees sin(atan(w / 2h)) of the sky.
  const h = harness();
  const code = kernel(h.gpu.record(() => h.engine.use(new PostStack([new GTAO()])))),
    body = code.match(/fn arc\(h:f32,g:f32\)->f32 \{return ([^;]+);\}/)[1],
    arc = new Function('h', 'g', `const {cos,sin}=Math;return ${body};`),
    skyArc = (x, g) => Math.sign(x) * arc(x, g);
  assert.match(code, /let a0=max\(g,u\)-0\.5\*PI;let b0=min\(g,u\)\+0\.5\*PI;/);
  for (const [w, depth] of [
    [2, 2],
    [2, 4],
    [6, 1],
  ]) {
    let seen = 0,
      open = 0;
    const slices = 3600;
    for (let k = 0; k < slices; k++) {
      const phi = ((k + 0.5) * Math.PI) / slices,
        across = Math.abs(Math.cos(phi)),
        cosine = across < 1e-9 ? 0 : depth / Math.hypot(depth, w / 2 / across),
        // Normal and world up both along v: g = u = 0.
        a0 = -Math.PI / 2,
        b0 = Math.PI / 2,
        lo = Math.max(-Math.acos(cosine), a0),
        hi = Math.min(Math.acos(cosine), b0);
      open += skyArc(b0, 0) - skyArc(a0, 0);
      seen += Math.max(skyArc(hi, 0) - skyArc(lo, 0), 0);
    }
    const exact = Math.sin(Math.atan(w / 2 / depth));
    assert.ok(Math.abs(seen / open - exact) < 1e-4, `w ${w}, h ${depth}: ${seen / open} against ${exact}`);
  }
});
