import test from 'node:test';
import assert from 'node:assert/strict';
import { Water } from '../dist/index.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { SceneTarget } from '../../shared/msaa.js';

// The frame uniform's size, read from Water's own layout so the lookups follow new rows: the streak row (7bbeb608a3)
// and the far grid (7709deb299) took it from 15,216 B to 15,280 B. Its bound is asserted below.
const UNIFORM_BYTES = new Water()['values'].byteLength;
// The surface pass draws colour, foam, reactive and the water-surface mask (Water.surfaceTexture, 26c7bc309d).
const SURFACE_TARGETS = 4;

test('the frame uniform fits the 16 KiB a WebGL2 uniform block may hold (GL_MAX_UNIFORM_BLOCK_SIZE)', () => {
  assert.ok(UNIFORM_BYTES <= 16384, `${UNIFORM_BYTES} B`);
  assert.equal(UNIFORM_BYTES % 16, 0, 'whole vec4 rows');
});
const refused = { name: 'MargoError', code: 'unsupported', message: /errors#ocean/ };
test('water validates nonfolding waves, samples shared scene depth, accumulates foam and restores', async () => {
  const h = optionalGPU(),
    effect = new Water({ segments: 4 });
  h.engine.use(effect);
  assert.equal(effect.depthTexture, undefined);
  h.frame();
  h.frame();
  assert.equal(h.counts.indexed, 2);
  assert.equal(h.engine.hasPlugin('optional:scene-depth'), true);
  const depth = effect.depthTexture;
  assert.ok(depth);
  h.context.width = 64;
  h.frame();
  assert.notEqual(effect.depthTexture, depth);
  assert.equal(effect.depthTexture.width, 64);
  assert.equal(depth.destroyed, true);
  const resized = effect.depthTexture;
  effect.onDeviceRestored(h.engine);
  h.frame();
  assert.notEqual(effect.depthTexture, resized);
  assert.equal(resized.destroyed, true);
  effect.dispose();
  assert.equal(effect.depthTexture, undefined);
  assert.equal(h.engine.hasPlugin('optional:scene-depth'), false);
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
  assert.throws(() => new Water({ waves: [{ direction: [1, 0], amplitude: 10, wavelength: 1 }] }), /fold/);
  assert.throws(() => new Water({ size: [0, 1] }), /options/);
});

test('moon radiance drives wave glints, foam and the water ambient floor', async () => {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([0.2, 0.95, -0.3, 0.6]),
    radiance: new Float32Array([0.25, 0.45, 0.75, 0.09]),
  };
  const water = new Water({ segments: 4 });
  h.engine.use(water);
  h.frame();
  const uniform = h.resources.find((r) => r.size === UNIFORM_BYTES),
    values = new Float32Array(uniform.data);
  const d = h.engine.lighting.direction,
    k = Math.hypot(d[0], d[1], d[2]);
  assert.deepEqual(Array.from(values.subarray(104, 108)), [
    ...Array.from(d.subarray(0, 3), (x) => Math.fround(x / k)),
    d[3],
  ]);
  assert.deepEqual(Array.from(values.subarray(108, 111)), Array.from(h.engine.lighting.radiance.subarray(0, 3)));
  assert.equal(values[19], Math.fround(0.09));
  assert.deepEqual(values.subarray(112, 116), values.subarray(104, 108));
  assert.deepEqual(values.subarray(116, 119), values.subarray(108, 111));
  assert.equal(values[123], 0);
  h.engine.lighting.direction[3] = 0;
  h.engine.lighting.radiance[3] = 0;
  h.frame();
  assert.equal(values[107], 0);
  assert.equal(values[19], 0);
  assert.equal(values[115], 0);
  water.onDeviceRestored(h.engine);
  h.frame();
  water.dispose();
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
});

test('explicit reflection lights stay separate, update in place and survive restoration', async () => {
  const h = optionalGPU(),
    lights = [
      { direction: new Float32Array([3, 4, 0, 2]), radiance: new Float32Array([1, 0.8, 0.5]) },
      { direction: new Float32Array([0, 1, -1, 0.6]), radiance: new Float32Array([0.25, 0.45, 0.75]) },
    ];
  const water = new Water({ segments: 4, lights });
  h.engine.use(water);
  h.frame();
  const read = () => new Float32Array(h.resources.find((r) => !r.destroyed && r.size === UNIFORM_BYTES).data),
    // The two light rows, 112 to 128: what follows them is the sea's waves, whose phases move with the clock
    // (f5f01a6f6d draws a default Water's own wind sea).
    first = read().slice(112, 128),
    allocated = { ...h.counts };
  assert.deepEqual(Array.from(first.slice(0, 3)), [Math.fround(0.6), Math.fround(0.8), 0]);
  assert.equal(first[3], 2);
  assert.equal(first[11], Math.fround(0.6));
  for (let i = 0; i < 60; i++) h.frame();
  assert.deepEqual(read().slice(112, 128), first);
  for (const key of ['buffers', 'textures', 'groups', 'views']) assert.equal(h.counts[key], allocated[key]);
  lights[0].direction[3] = 0;
  lights[1].direction[3] = 0.7;
  h.frame();
  assert.equal(read()[115], 0);
  assert.equal(read()[123], Math.fround(0.7));
  water.onDeviceRestored(h.engine);
  h.frame();
  assert.equal(read()[123], Math.fround(0.7));
  lights.pop();
  h.frame();
  assert.equal(read()[123], 0);
  lights.length = 0;
  h.frame();
  assert.ok(
    read()
      .slice(112, 128)
      .every((v) => v === 0),
  );
  water.dispose();
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
  for (const lights of [
    null,
    42,
    [{}, {}, {}],
    [{}],
    [{ direction: [0, 0, 0, 1], radiance: [1, 1, 1] }],
    [{ direction: [1, 0, 0, -1], radiance: [1, 1, 1] }],
    [{ direction: [1, 0, 0, 1], radiance: [1, NaN, 1] }],
  ])
    assert.throws(() => new Water({ lights }), /light/);
  const invalid = new Water({ segments: 4, lights: [{ direction: [1, 0, 0, 1], radiance: [1, 1, 1] }] });
  h.engine.use(invalid);
  invalid.options.lights[0].radiance[0] = -1;
  assert.throws(h.frame, /light/);
  invalid.dispose();
});
test('wave height adjusts the existing spectrum atomically and rejects folded surfaces', () => {
  const h = optionalGPU(),
    effect = new Water({
      segments: 4,
      waves: [
        { direction: [1, 0], amplitude: 0.3, wavelength: 12 },
        { direction: [0, 1], amplitude: 0.15, wavelength: 7 },
      ],
    });
  h.engine.use(effect);
  effect.setWaveHeight(0.6);
  h.frame();
  const uniform = h.resources.find((r) => r.size === UNIFORM_BYTES),
    values = new Float32Array(uniform.data);
  assert.ok(Math.abs(values[34] - 0.6) < 1e-6);
  assert.ok(Math.abs(values[42] - 0.3) < 1e-6);
  assert.throws(() => effect.setWaveHeight(100), /fold/);
  h.frame();
  assert.ok(Math.abs(values[34] - 0.6) < 1e-6);
  effect.setWaveHeight(0);
  h.frame();
  assert.equal(values[34], 0);
  assert.equal(values[42], 0);
  assert.throws(() => effect.setWaveHeight(NaN), /Invalid/);
  effect.dispose();
  assert.throws(() => effect.setWaveHeight(0), { name: 'MargoError', code: 'disposed' });
});
test('steady water frames reuse bind groups, views and their render descriptor', () => {
  const h = optionalGPU(),
    effect = new Water({ segments: 4 });
  h.engine.use(effect);
  h.frame();
  const descriptors = [];
  const begin = h.context.encoder.beginRenderPass;
  h.context.encoder.beginRenderPass = (d) => {
    descriptors.push(d);
    return begin(d);
  };
  const groups = h.counts.groups,
    views = h.counts.views;
  for (let i = 0; i < 100; i++) h.frame();
  assert.equal(h.counts.groups, groups);
  assert.equal(h.counts.views, views);
  const perFrame = descriptors.length / 100;
  assert.ok(perFrame > 2);
  for (let i = perFrame; i < descriptors.length; i++) assert.equal(descriptors[i], descriptors[i % perFrame]);
  effect.dispose();
});
test('default reflection lights copy exact uniform bits without creating temporary typed-array views', async () => {
  const h = optionalGPU(),
    water = new Water({ segments: 4 });
  h.engine.use(water);
  h.frame();
  const original = Float32Array.prototype.subarray;
  let views = 0;
  try {
    Float32Array.prototype.subarray = function (...args) {
      views++;
      return original.apply(this, args);
    };
    for (let i = 0; i < 120; i++) h.frame();
  } finally {
    Float32Array.prototype.subarray = original;
  }
  assert.equal(views, 0);
  const values = new Uint32Array(h.resources.find((r) => r.size === UNIFORM_BYTES).data);
  assert.deepEqual(values.slice(112, 116), values.slice(104, 108));
  assert.deepEqual(values.slice(116, 119), values.slice(108, 111));
  water.dispose();
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
});
test('ripple normals use gradient noise on five separately turned lattices (the fifth is the wind chop)', () => {
  const h = optionalGPU(),
    water = new Water({ segments: 4 });
  h.engine.use(water);
  h.frame();
  const code = h.pipelines.find((p) => p.fragment?.targets.length === SURFACE_TARGETS).fragment.module.code;
  // Perlin's quintic fade over corner gradients, not value noise's cubic fade whose slope vanishes on every cell edge.
  assert.match(code, /fn rippleGradient\(cell:vec2i\)->vec2f/);
  assert.match(code, /f\*f\*f\*\(10\.0\+f\*\(6\.0\*f-15\.0\)\)/);
  assert.doesNotMatch(code, /6\.0\*f\*\(1\.0-f\)/);
  const turns = [...code.matchAll(/rippleLayerAt\(p,vec2f\(([-\d.]+),([-\d.]+)\)/g)].map((m) => [+m[1], +m[2]]);
  assert.equal(turns.length, 5);
  const angles = turns.map(([c, s]) => {
    assert.ok(Math.abs(Math.hypot(c, s) - 1) < 1e-4, 'Turns rotate without scaling');
    return Math.atan2(s, c);
  });
  // Square lattices repeat every 90 degrees; every pair of layers stays more than 10 degrees apart.
  const quarter = Math.PI / 2;
  for (let i = 0; i < angles.length; i++)
    for (let j = 0; j < i; j++) {
      const d = (((angles[i] - angles[j]) % quarter) + quarter) % quarter;
      assert.ok(Math.min(d, quarter - d) > (10 * Math.PI) / 180, `layers ${j} and ${i} align`);
    }
  water.dispose();
});
test('water filters short slopes in their own footprint and keeps the distant wind layer through six metres', () => {
  const h = optionalGPU(),
    water = new Water({ segments: 4, chop: 0.5 });
  h.engine.use(water);
  h.frame();
  const code = h.pipelines.find((p) => p.fragment?.targets.length === SURFACE_TARGETS).fragment.module.code;
  assert.doesNotMatch(code, /footprint\s*<\s*6\.0/);
  assert.match(code, /length\(\(local\*pixelX\)\*scale\),length\(\(local\*pixelY\)\*scale\)/);
  assert.match(code, /let gradient=k\+warp\.yz/);
  assert.match(code, /abs\(dot\(gradient,pixelX\)\),abs\(dot\(gradient,pixelY\)\)/);
  assert.match(code, /sqrt\(9\.81\*length\(k\)\)\*frame\.settings\.x/);
  assert.match(code, /fresnel\(nv\)\*mix\(1\.0,skyVisible,open\)/);
  water.dispose();
});
test('foam is lit by the sky and the shadowed sun, and a shadow source shades glints and foam from bind group 1', async () => {
  const h = optionalGPU(),
    entries = [
      { binding: 1, resource: { buffer: {} } },
      { binding: 2, resource: {} },
      { binding: 3, resource: {} },
    ];
  let current = entries;
  const shadows = {
    pbr: (group) => ({
      declarations: `@group(${group}) @binding(1) var<uniform> shadowFrame:vec4f;
fn shadowVisibility(position:vec3f,normal:vec3f)->f32 {return shadowFrame.x;}`,
    }),
    bindings: () => current,
  };
  const water = new Water({ segments: 4, shadows });
  h.engine.use(water);
  h.frame();
  const code = h.pipelines.findLast((p) => p.fragment?.targets.length === SURFACE_TARGETS).fragment.module.code;
  assert.match(code, /@group\(1\) @binding\(1\) var<uniform> shadowFrame/);
  assert.match(code, /fn waterShadow\(p:vec3f\)->f32 \{return shadowVisibility\(p,vec3f\(0,1,0\)\);\}/);
  assert.ok(code.indexOf('@group(1)') > code.indexOf('struct Output'), 'Shadow sampling stays out of surface probes');
  assert.match(code, /\+glint\*shade;/);
  assert.match(
    code,
    /foamColor=foamLight\(foamAlbedo,n,i\.world\.xz,shown,foamDepth,footprint,grainDetail,skyLight,frame\.radiance\.rgb\*frame\.sun\.w\*shade,frame\.sun\.xyz\)/,
    'Foam: the sky light (whitecaps or not) and the shadowed sun, through foamLight',
  );
  const shadowGroups = () => h.groups.filter((g) => g.entries === current).length;
  assert.equal(shadowGroups(), 1);
  for (let i = 0; i < 20; i++) h.frame();
  assert.equal(shadowGroups(), 1, 'Steady frames reuse the shadow group');
  current = entries.slice();
  h.frame();
  h.frame();
  assert.equal(shadowGroups(), 1, 'New shadow entries rebuild the group once');
  water.dispose();
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
  const plain = optionalGPU(),
    unshadowed = new Water({ segments: 4 });
  plain.engine.use(unshadowed);
  plain.frame();
  const source = plain.pipelines.findLast((p) => p.fragment?.targets.length === SURFACE_TARGETS).fragment.module.code;
  assert.match(source, /fn waterShadow\(p:vec3f\)->f32 \{return 1\.0;\}/);
  assert.doesNotMatch(source, /@group\(1\)/);
  unshadowed.dispose();
  for (const invalid of [null, {}, { pbr() {} }, { pbr() {}, bindings: [] }])
    assert.throws(() => new Water({ shadows: invalid }), /Water shadows need pbr\(\) and bindings\(\)/);
});
test('default swells are the 6 m/s sea: the peak train along the wind, the others turned up to 75 degrees, distinct wavelengths', () => {
  const h = optionalGPU(),
    effect = new Water({ segments: 4 });
  h.engine.use(effect);
  h.frame();
  const v = new Float32Array(h.resources.find((r) => r.size === UNIFORM_BYTES).data);
  const along = [1, 0.3].map((x) => x / Math.hypot(1, 0.3));
  const cosines = Array.from({ length: 8 }, (_, i) => v[32 + i * 8] * along[0] + v[33 + i * 8] * along[1]);
  assert.ok(cosines.every((c) => c >= Math.cos((75 * Math.PI) / 180) - 1e-6));
  assert.ok(Math.max(...cosines) > 0.9999);
  assert.equal(new Set(Array.from({ length: 8 }, (_, i) => v[35 + i * 8])).size, 8);
  effect.dispose();
});
test('a Water with no options is the sea of a 6 m/s wind, and `waves` keeps its own trains', () => {
  const read = (options) => {
    const h = optionalGPU(),
      effect = new Water({ segments: 4, ...options });
    h.engine.use(effect);
    h.frame();
    const v = new Float32Array(h.resources.find((r) => r.size === UNIFORM_BYTES).data);
    effect.dispose();
    return { v, effect };
  };
  const plain = read({}),
    wind = read({ wind: 6 }),
    waves = read({ waves: [{ direction: [1, 0.3], amplitude: 0.3, wavelength: 12.73, phase: 0.43 }] });
  assert.deepEqual([...plain.v], [...wind.v]);
  assert.equal(plain.v[23], 8);
  assert.equal(waves.v[23], 1);
  assert.equal(waves.v[34], Math.fround(0.3));
  assert.doesNotThrow(() => new Water({ segments: 4 }).setWind(12));
  assert.throws(
    () => new Water({ segments: 4, waves: [{ direction: [1, 0], amplitude: 0.1, wavelength: 5 }] }).setWind(12),
    /setWind needs a Water without options.waves/,
  );
});
test('borrowed HDR optics retain resources and copy descriptors between frames', async () => {
  const h = optionalGPU(),
    device = h.engine.gpu;
  const sky = device.createTexture({ size: [64, 32], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING });
  const scene = device.createTexture({ size: [128, 96], format: 'rgba16float', usage: GPUTextureUsage.COPY_SRC });
  const effect = new Water({ segments: 4, reflection: () => sky, sceneColor: () => scene });
  h.engine.use(effect);
  h.context.format = 'rgba16float';
  const copies = [];
  h.context.encoder.copyTextureToTexture = (source, target, size) => copies.push([source, target, size]);
  const frame = () => h.engine.frameGraph.execute(h.context);
  frame();
  const allocated = { ...h.counts };
  for (let i = 0; i < 100; i++) frame();
  for (const name of ['textures', 'buffers', 'groups', 'views']) assert.equal(h.counts[name], allocated[name]);
  for (let i = 1; i < copies.length; i++) for (let j = 0; j < 3; j++) assert.equal(copies[i][j], copies[0][j]);
  scene.sampleCount = 4;
  assert.throws(frame, /copyable HDR/);
  scene.sampleCount = 1;
  sky.depthOrArrayLayers = 2;
  assert.throws(frame, /sky texture/);
  sky.depthOrArrayLayers = 1;
  effect.dispose();
  assert.equal(sky.destroyed, false);
  assert.equal(scene.destroyed, false);
  sky.destroy();
  scene.destroy();
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
  assert.throws(() => new Water({ spray: true }), /spray/);
  assert.throws(() => new Water({ reflection: 42 }), /optics/);
});

for (const [samples, kind] of [
  [4, 'resolved'],
  [1, 'resolved'],
  [4, 'external'],
  [4, 'copy-only'],
])
  test(`refraction ${samples}x ${kind} uses a distinct sampled texture without steady allocations`, () => {
    const h = optionalGPU(),
      c = h.context,
      device = h.engine.gpu;
    const texture = (format, usage) => device.createTexture({ size: [128, 96], format, usage });
    const color = texture(
      'rgba16float',
      GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC |
        (kind === 'copy-only' ? 0 : GPUTextureUsage.TEXTURE_BINDING),
    );
    const depth = texture('depth32float', GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING),
      target = new SceneTarget(device, color, depth, samples);
    const scene =
      kind === 'external' ? texture('rgba16float', GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING) : color;
    const water = new Water({ segments: 4, depth: () => depth, sceneColor: () => scene });
    h.engine.use(water);
    const frame = () => {
      c.color = h.originalColor;
      c.depth = h.originalDepth;
      c.format = 'rgba16float';
      c.descriptor.multisample.count = samples;
      target.begin(c);
      h.engine.frameGraph.execute(c);
      target.resolve(c.encoder, true);
      target.restore(c);
    };
    try {
      frame();
      const borrow = samples === 4 && kind === 'resolved',
        sampled = water.view.groups[0].entries.find((e) => e.binding === 6).resource.texture;
      const surface = h.pipelines.find((pipeline) => pipeline.fragment?.targets?.length === 4);
      assert.ok(surface, 'Water must build its color and mask pipeline');
      assert.ok(
        surface.fragment.targets.every((target) => !!target.blend === (samples === 1)),
        'multisampled HDR refraction already resolves transmission and must write without blending',
      );
      assert.equal(sampled, borrow ? scene : water.captured);
      assert.notEqual(
        sampled,
        water.presentation.colorAttachments[0].view.texture,
        'Refraction must not sample the active color attachment',
      );
      assert.equal(water.captured === undefined, borrow);
      assert.equal(h.counts.copies ?? 0, borrow ? 0 : 1);
      const warm = { ...h.counts };
      for (let i = 0; i < 120; i++) frame();
      for (const name of ['textures', 'buffers', 'groups', 'views']) assert.equal(h.counts[name], warm[name]);
      assert.equal(h.counts.copies ?? 0, borrow ? 0 : 121);
      water.dispose();
      assert.equal(scene.destroyed, false);
      assert.equal(color.destroyed, false);
    } finally {
      water.dispose();
      target.dispose();
      h.cleanup();
    }
  });

test('refraction edge fade validates the fraction of the viewport', () => {
  for (const value of [NaN, Infinity, -0.01, 0.51, '0.04'])
    assert.throws(() => new Water({ refractionEdgeFade: value }), /refractionEdgeFade/);
  for (const value of [0, 0.04, 0.5]) assert.doesNotThrow(() => new Water({ refractionEdgeFade: value }));
});

test('4x refraction switches borrowed sources and survives restoration without destroying caller textures', () => {
  const h = optionalGPU(),
    c = h.context,
    device = h.engine.gpu,
    make = (format) =>
      device.createTexture({
        size: [128, 96],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
      });
  const color = make('rgba16float'),
    external = make('rgba16float'),
    depth = make('depth32float'),
    target = new SceneTarget(device, color, depth, 4);
  let scene = color;
  const water = new Water({ segments: 4, depth: () => depth, sceneColor: () => scene });
  h.engine.use(water);
  const frame = () => {
    c.color = h.originalColor;
    c.depth = h.originalDepth;
    c.format = 'rgba16float';
    target.begin(c);
    h.engine.frameGraph.execute(c);
    target.resolve(c.encoder, true);
    target.restore(c);
  };
  const sampled = () => water.view.groups[0].entries.find((e) => e.binding === 6).resource.texture;
  try {
    frame();
    assert.equal(sampled(), color);
    assert.equal(h.counts.copies ?? 0, 0);
    scene = external;
    frame();
    const copy = water.captured;
    assert.equal(sampled(), copy);
    assert.equal(h.counts.copies, 1);
    scene = color;
    frame();
    assert.equal(sampled(), color);
    assert.equal(copy.destroyed, true);
    assert.equal(h.counts.copies, 1);
    water.onDeviceRestored(h.engine);
    frame();
    assert.equal(sampled(), color);
    assert.equal(h.counts.copies, 1);
    water.dispose();
    assert.equal(color.destroyed, false);
    assert.equal(external.destroyed, false);
  } finally {
    water.dispose();
    target.dispose();
    h.cleanup();
  }
});
// C2 row c2-007 (TAA + Water at 4x): TAA captures in the canvas's depth32float-stencil8 while the water's source depth
// is depth32float. The surface copy from the capture used the capture's format, so its pipeline did not match the
// surface depth attachment and the device rejected the frame's whole command buffer (every depth read back 0).
test('4x surface depth copies in its own format from a capture whose depth format differs', () => {
  const h = optionalGPU(),
    c = h.context,
    device = h.engine.gpu,
    usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    make = (format) => device.createTexture({ size: [128, 96], format, usage: usage | GPUTextureUsage.COPY_SRC });
  const color = make('rgba16float'),
    captured = make('depth32float-stencil8'),
    source = make('depth32float'),
    target = new SceneTarget(device, color, captured, 4);
  const water = new Water({ segments: 4, depth: () => source });
  h.engine.use(water);
  // WebGPU's attachment-state rule: a pipeline's depth format and sample count match the pass's depth attachment.
  const mismatches = [],
    begin = c.encoder.beginRenderPass;
  c.encoder.beginRenderPass = (descriptor) => {
    const pass = begin(descriptor),
      depth = descriptor.depthStencilAttachment?.view?.texture;
    pass.setPipeline = (pipeline) => {
      if (!depth) return;
      const format = pipeline.depthStencil?.format,
        count = pipeline.multisample?.count ?? 1;
      if (format !== depth.format || count !== depth.sampleCount)
        mismatches.push(`${format} ${count}x pipeline in a ${depth.format} ${depth.sampleCount}x pass`);
    };
    return pass;
  };
  try {
    c.color = h.originalColor;
    c.depth = h.originalDepth;
    c.format = 'rgba16float';
    c.descriptor.depthStencil.format = 'depth32float-stencil8';
    target.begin(c);
    h.engine.frameGraph.execute(c);
    target.resolve(c.encoder, true);
    target.restore(c);
    assert.equal(h.counts.indexed, 1);
    assert.equal(water.surfaceDepth.format, 'depth32float');
    assert.equal(water.surfaceDepth.sampleCount, 4);
    assert.deepEqual(mismatches, []);
  } finally {
    water.dispose();
    target.dispose();
    h.cleanup();
  }
});
test('mesh sampling fades short waves without changing their wavelength or height controls', () => {
  const h = optionalGPU(),
    edge = Math.hypot(2, 2),
    ratios = [1.5, 2, 3, 4, 8],
    weights = [0, 0, 0.5, 1, 1];
  const effect = new Water({
    size: [8, 8],
    segments: 4,
    waves: ratios.map((r) => ({ direction: [1, 0], amplitude: 0.1, wavelength: r * edge })),
  });
  h.engine.use(effect);
  h.frame();
  const values = new Float32Array(h.resources.find((r) => r.size === UNIFORM_BYTES).data);
  for (let i = 0; i < ratios.length; i++) {
    assert.ok(Math.abs(values[39 + i * 8] - weights[i]) < 1e-6);
    assert.ok(Math.abs(values[35 + i * 8] - (2 * Math.PI) / (ratios[i] * edge)) < 1e-6);
  }
  effect.setWaveHeight(0.2);
  h.frame();
  for (let i = 0; i < ratios.length; i++) {
    assert.ok(Math.abs(values[34 + i * 8] - 0.2) < 1e-6);
    assert.ok(Math.abs(values[39 + i * 8] - weights[i]) < 1e-6);
  }
  effect.dispose();
});
test('coastal flow reuses its resources and borrows terrain across resize and restoration', async () => {
  const h = optionalGPU(),
    terrain = h.engine.gpu.createTexture({
      size: [16, 16],
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
  const effect = new Water({
    segments: 4,
    spray: true,
    terrain: { heightmap: () => terrain, origin: [-8, -8], size: [16, 16] },
  });
  h.engine.use(effect);
  h.frame();
  const state = effect.coastalDepthTexture;
  assert.equal(state, effect.coastal.states[effect.coastal.current]);
  assert.ok(state.usage & GPUTextureUsage.COPY_SRC);
  const topology = h.pipelines.find((p) => p.compute?.entryPoint === 'connect').compute.module.code;
  assert.doesNotMatch(
    topology,
    /atomicCompareExchangeWeak/,
    'WebKit emits an invalid Metal result struct for compare-exchange',
  );
  const allocated = { ...h.counts },
    uniform = h.resources.find((r) => r.size === UNIFORM_BYTES),
    values = new Float32Array(uniform.data);
  assert.deepEqual(Array.from(values.subarray(96, 100)), [-8, -8, 16, 16]);
  assert.equal(values[103], 1);
  for (let i = 0; i < 100; i++) h.frame();
  for (const name of ['textures', 'buffers', 'groups', 'views']) assert.equal(h.counts[name], allocated[name]);
  h.context.width = 64;
  h.frame();
  effect.onDeviceRestored(h.engine);
  assert.equal(effect.coastalDepthTexture, undefined);
  assert.ok(state.destroyed);
  h.frame();
  assert.notEqual(effect.coastalDepthTexture, state);
  effect.dispose();
  assert.equal(effect.coastalDepthTexture, undefined);
  assert.equal(terrain.destroyed, false);
  terrain.destroy();
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
  assert.throws(() => new Water({ terrain: { heightmap: () => terrain, origin: [0, 0], size: [0, 1] } }), /terrain/);
  const bad = new Water({ terrain: { heightmap: () => undefined, origin: [0, 0], size: [16, 16] } });
  h.engine.use(bad);
  assert.throws(() => h.frame(), /heightmap/);
  bad.dispose();
});

test('ocean horizon retains the central grid, grows offshore footprints and appends a flat far quad', async () => {
  const bounded = new Water({ size: [160, 160], segments: 32 }),
    ocean = new Water({ size: [160, 160], segments: 32, horizon: true });
  const far = bounded.positions.length / 3;
  assert.deepEqual(ocean.triangles.subarray(0, bounded.triangles.length), bounded.triangles);
  // The flat far quad comes first; the camera-aware far grid (7709deb299; far-grid.test.js) follows it, its vertices
  // numbered from the quad's end. Compared by slices: a whole-tail diff of 3 M indices exhausts the heap.
  const quadTriangles = bounded.triangles.length + 6,
    quadPositions = bounded.positions.length + 12;
  assert.deepEqual(Array.from(ocean.triangles.subarray(bounded.triangles.length, quadTriangles)), [
    far,
    far + 2,
    far + 1,
    far + 1,
    far + 2,
    far + 3,
  ]);
  assert.deepEqual(
    Array.from(ocean.positions.subarray(bounded.positions.length, quadPositions)),
    [-1e7, -1e7, -1, 1e7, -1e7, -1, -1e7, 1e7, -1, 1e7, 1e7, -1],
  );
  const { columns, rings } = ocean['far'];
  assert.equal(ocean.positions.length - quadPositions, (columns + 1) * (rings + 1) * 3, 'the far grid follows the quad');
  assert.equal(ocean.triangles.length - quadTriangles, columns * rings * 6);
  let lowest = Infinity;
  for (let i = quadTriangles; i < ocean.triangles.length; i++) lowest = Math.min(lowest, ocean.triangles[i]);
  assert.equal(lowest, far + 4, 'far grid indices start after the quad');
  for (let i = 0; i < bounded.positions.length; i += 3) {
    const x = bounded.positions[i],
      z = bounded.positions[i + 1];
    if (Math.abs(x) < 55 && Math.abs(z) < 55)
      assert.deepEqual(ocean.positions.subarray(i, i + 3), bounded.positions.subarray(i, i + 3));
    assert.ok(ocean.positions[i + 2] >= bounded.positions[i + 2]);
  }
  assert.equal(bounded.positions[0], -80);
  assert.ok(ocean.positions[0] < -10000);
  assert.ok(ocean.positions[2] > 1000);
  // Outer rows grow by one ratio from the regular 5 m cell to 10 km past the grid's edge, the same on both sides, and
  // the last row lies 10,000 km out so the sea meets the horizon.
  const row = Array.from({ length: 33 }, (_, x) => ocean.positions[x * 3]),
    widths = [0, 1, 2].map((k) => row[29 + k] - row[28 + k]),
    ratio = widths[1] / widths[0];
  assert.ok(Math.abs(row[28] - 60) < 1e-4 && Math.abs(row[31] - 10080) < 0.01, `horizon reach ${row[28]}..${row[31]}`);
  assert.equal(row[32], 1e7);
  assert.ok(ratio > 1 && widths[0] > 5, `outer rows ${widths}`);
  assert.ok(Math.abs(widths[2] / widths[1] / ratio - 1) < 1e-3, `outer rows ${widths}`);
  for (let x = 0; x <= 32; x++) assert.ok(Math.abs(row[x] + row[32 - x]) < 1e-3, 'horizon rows are not symmetric');
  const h = optionalGPU();
  h.engine.use(ocean);
  h.frame();
  // The horizon grid follows the camera in whole 5 m cells; a bounded grid stays put.
  h.engine.camera.position = [107, 1, -43];
  h.frame();
  assert.deepEqual(
    Array.from(new Float32Array(h.resources.find((r) => !r.destroyed && r.size === UNIFORM_BYTES).data).subarray(128, 130)),
    [105, -45],
  );
  const pipeline = h.pipelines.find((p) => p.fragment?.targets.length === SURFACE_TARGETS);
  assert.equal(pipeline.vertex.buffers[0].arrayStride, 12);
  assert.match(pipeline.vertex.module.code, /const HORIZON=true;/);
  ocean.dispose();
  bounded.dispose();
  await null;
  assert.ok(h.resources.every((r) => r.destroyed));
  assert.throws(() => new Water({ horizon: 'yes' }), /options/);
});

test('whitecaps and chop upload 0-1 from the options and their setters and reject other values', () => {
  const h = optionalGPU(),
    effect = new Water({ segments: 4, whitecaps: 0.4, chop: 0.7 });
  h.engine.use(effect);
  h.frame();
  const uniform = h.resources.find((r) => r.size === UNIFORM_BYTES),
    values = new Float32Array(uniform.data);
  assert.ok(Math.abs(values[130] - 0.4) < 1e-6 && Math.abs(values[131] - 0.7) < 1e-6);
  effect.setWhitecaps(1).setChop(0);
  h.frame();
  assert.deepEqual([values[130], values[131]], [1, 0]);
  for (const bad of [-0.01, 1.01, NaN, '0.5']) {
    assert.throws(() => effect.setWhitecaps(bad), refused);
    assert.throws(() => effect.setChop(bad), refused);
    assert.throws(() => new Water({ whitecaps: bad }), refused);
  }
  assert.equal(new Water().options.whitecaps, undefined);
  effect.dispose();
});

// Regression (2026-11-13, Storm Light): spray clumps drew as round white bubbles, each a disc fading from its centre
// (1 - smoothstep(0.25, 1, r^2) for droplets, (1 - r^2)^2 for clumps) on a square quad facing the camera.
test('spray draws as broken mist and fine drops streaked along their motion, not round discs', () => {
  const h = optionalGPU(),
    terrain = h.engine.gpu.createTexture({
      size: [16, 16],
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    }),
    effect = new Water({
      segments: 4,
      spray: true,
      terrain: { heightmap: () => terrain, origin: [-8, -8], size: [16, 16] },
    });
  h.engine.use(effect);
  h.frame();
  const render = h.pipelines.find((p) => p.vertex?.module.code?.includes('fn spraySky'));
  assert.ok(render, 'the spray render pipeline');
  const code = render.vertex.module.code;
  const has = (text, message) => assert.ok(code.includes(text), message);
  assert.ok(!code.includes('select(1.0-smoothstep(0.25,1.0,radius)'), 'no droplet disc');
  has('fn sprayNoise(', 'value noise breaks every sprite');
  has('smoothstep(0.3,0.7,n)', 'a droplet is a broken speck, not a disc');
  has('0.3*smoothstep(0.35,0.8,n)+0.7*specks', 'a clump is thin mist holding fine drops');
  has('let stretch=min(4.0,1.0+speed*0.033/size)', 'quads streak along on-screen motion');
  has('/sqrt(i.uv.w)', 'a streak spreads the same spray over its length');
  has('size=(0.08+0.14*(p.velocity.w-2.0))', 'clumps 0.08 to 0.35 m, not 0.15 to 0.4');
  effect.dispose();
});

// Regression (2026-11-28): bfb7d64cd8 named the surface's ripple-layer half `rippleAt`, the name the Ripples chunk
// gives its field read, so a Water with Ripples attached failed to compile ("redeclaration of 'rippleAt'", the
// interactive ripples README example). Every function of the composed surface program is declared once.
test('a Water with Ripples attached declares each WGSL function once', async () => {
  const { Ripples } = await import('../dist/ripples.js');
  const h = optionalGPU(),
    water = new Water({ segments: 4 });
  h.engine.use(water);
  Ripples.attach(h.engine, { surface: water, size: 32, followCamera: false, cpu: true });
  h.frame();
  const codes = h.pipelines.map((p) => p.fragment?.module.code).filter((c) => c?.includes('rippleSample('));
  assert.ok(codes.length > 0, 'the surface draws the ripple field');
  for (const code of codes) {
    const names = [...code.matchAll(/\bfn\s+(\w+)\s*\(/g)].map((m) => m[1]),
      twice = names.filter((n, i) => names.indexOf(n) !== i);
    assert.deepEqual(twice, []);
  }
});

// KB-WATER-QUERYLOOPS1: WaveQuery probes the surface with the surface code up to `struct Output` (the query state's
// shader). seaDetail, above that cut, called waterLoops, defined below it, so every WaveQuery shader failed to compile
// ("unresolved call target 'waterLoops'", storm-light). Every function the cut calls must be defined inside it.
test('the surface code WaveQuery cuts at struct Output defines every function it calls (KB-WATER-QUERYLOOPS1)', () => {
  const h = optionalGPU(),
    water = new Water({ segments: 4, chop: 0.5 });
  h.engine.use(water);
  h.frame();
  const code = h.pipelines.find((p) => p.fragment?.module.code.includes('fn seaDetail(')).fragment.module.code,
    // Comments name functions too ("24 copies of noise()"): only code counts.
    cut = code.slice(0, code.indexOf('struct Output')).replace(/\/\/.*$/gm, ''),
    defined = (text) => new Set([...text.matchAll(/\bfn\s+(\w+)\s*\(/g)].map((m) => m[1])),
    all = defined(code),
    own = defined(cut),
    called = new Set([...cut.matchAll(/\b(\w+)\s*\(/g)].map((m) => m[1]).filter((name) => all.has(name)));
  assert.ok(code.indexOf('struct Output') > 0);
  assert.ok(called.has('waterLoops'), 'the cut loops over the sea waves');
  assert.deepEqual(
    [...called].filter((name) => !own.has(name)),
    [],
    'functions called above struct Output and defined only below it',
  );
  water.dispose();
});

test('horizon refraction edge fade can fall back to a depth-checked real bed', () => {
  const h = optionalGPU(),
    water = new Water({ segments: 4, horizon: true, refractionEdgeFade: 0.04 });
  try {
    h.engine.use(water);
    h.frame();
    const code = h.pipelines.find((p) => p.fragment?.module.code.includes('fn refractionCrossing('))?.fragment.module
      .code;
    assert.ok(code, 'the Water fragment shader was submitted');
    assert.match(code, /const HORIZON=true;/);
    assert.match(code, /if\(HORIZON&&REFRACTION_EDGE_FADE>0\.0\)\{openRefractionWeight=0\.0;\}/);
    assert.match(code, /if\(HORIZON&&sceneDepth>0\.0&&linear\(sceneDepth\)>waterDistance\)/);
    assert.match(code, /fallbackPath=unbentPath;fallbackGap=gap;fallbackBottom=textureLoad\(opaque,pixel,0\).rgb/);
    assert.match(code, /fallbackTransmission=exp\(-extinction\*fallbackPath\)/);
    assert.match(code, /volume=mix\(fallback,body,openRefractionWeight\)/);
  } finally {
    water.dispose();
    h.cleanup();
  }
});

test('water captures material data with and without offscreen refraction fade', () => {
  const declaration =
    'struct MargoSSR { @location(0) specular:vec4f, @location(1) weight:vec4f, @location(2) normal:vec4f }';
  for (const refractionEdgeFade of [0, 0.04]) {
    const h = optionalGPU();
    const water = new Water({ segments: 4, refractionEdgeFade });
    try {
      h.engine.use(water);
      h.frame();
      const before = h.counts.indexed;
      water.setCapture({
        declarations: () => declaration,
        targets: [{ format: 'rgba16float' }, { format: 'rgb10a2unorm' }, { format: 'rgb10a2unorm' }],
        begin: () => h.context.encoder.beginRenderPass({ colorAttachments: [] }),
      });
      water.draw(h.context, 'capture');
      assert.equal(h.counts.indexed, before + 1, 'the capture submits the surface to the material pass');
    } finally {
      water.dispose();
      h.cleanup();
    }
  }
});
