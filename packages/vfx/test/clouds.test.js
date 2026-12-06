// Puff clouds (@margoengine/vfx/clouds): layout, light through the cloud, animation determinism, culling, sorting and
// the one instanced draw, on the fake GPU. The real-GPU checks are test/clouds-check.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Clouds, layoutPuffs, defaultPuffTexture, scattered, puffDetail } from '../dist/clouds.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

// Reversed-Z perspective times look-at, column-major, as core's Camera builds it.
function viewProjection(eye, target, fov = 60, aspect = 1, near = 0.1) {
  const sub = (a, b) => a.map((x, i) => x - b[i]),
    norm = (a) => a.map((x) => x / Math.hypot(...a)),
    cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = norm(sub(eye, target)),
    x = norm(cross([0, 1, 0], z)),
    y = cross(z, x),
    f = 1 / Math.tan((fov * Math.PI) / 360);
  const view = [
    x[0],
    y[0],
    z[0],
    0,
    x[1],
    y[1],
    z[1],
    0,
    x[2],
    y[2],
    z[2],
    0,
    -dot(x, eye),
    -dot(y, eye),
    -dot(z, eye),
    1,
  ];
  // Infinite reversed Z: z_clip = near, w_clip = -z_view.
  const proj = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, 0, -1, 0, 0, near, 0];
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += proj[k * 4 + r] * view[c * 4 + k];
      out[c * 4 + r] = s;
    }
  return out;
}
const camera = (position, target = [0, 0, 0]) => ({
  position,
  target,
  up: [0, 1, 0],
  matrix: viewProjection(position, target),
});
const context = (cam) => ({ backend: 'webgpu', camera: cam, width: 64, height: 64 });

test('a seed gives the same layout every time, and another seed another layout', () => {
  const a = layoutPuffs(20, [5, 1, 1], 'inside', 6, 0.25, 3),
    b = layoutPuffs(20, [5, 1, 1], 'inside', 6, 0.25, 3),
    c = layoutPuffs(20, [5, 1, 1], 'inside', 6, 0.25, 4);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  for (let i = 0; i < 20; i++) {
    assert.ok(
      Math.abs(a[i * 6]) <= 2.5 && Math.abs(a[i * 6 + 1]) <= 0.5 && Math.abs(a[i * 6 + 2]) <= 0.5,
      'in the box',
    );
    assert.ok(a[i * 6 + 3] >= 6 * 0.25 - 1e-6 && a[i * 6 + 3] <= 6 + 1e-6, 'size within smallestVolume..volume');
  }
});

test("concentrate 'inside' shrinks puffs toward the box edge, 'outside' grows them, both floored by smallestVolume", () => {
  const edge = (layout, i) =>
    Math.max(Math.abs(layout[i * 6] / 2.5), Math.abs(layout[i * 6 + 1] / 0.5), Math.abs(layout[i * 6 + 2] / 0.5));
  for (const [mode, expected] of [
    ['inside', (e) => Math.max(0.1, 1 - e)],
    ['outside', (e) => Math.max(0.1, e)],
  ]) {
    const layout = layoutPuffs(64, [5, 1, 1], mode, 2, 0.1, 9);
    for (let i = 0; i < 64; i++) assert.ok(Math.abs(layout[i * 6 + 3] - 2 * expected(edge(layout, i))) < 1e-5, mode);
  }
});

test('distribute places each puff itself, in box units, with its size fraction', () => {
  const clouds = new Clouds(),
    cloud = clouds.add({
      segments: 3,
      bounds: [2, 4, 6],
      volume: 10,
      distribute: (i) => ({ point: [i - 1, 0, 1], volume: i / 2 }),
    });
  cloud.matrix.set([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 2, 3, 1]);
  const puffs = clouds.puffs();
  assert.deepEqual(
    puffs.map((p) => p.centre),
    [
      [-1, 2, 9],
      [1, 2, 9],
      [3, 2, 9],
    ],
  );
  assert.deepEqual(
    puffs.map((p) => p.size),
    [0, 10, 20],
    'size follows the fraction and the matrix scale',
  );
});

test('a puff in the shadow of another gets exp(-density) of the light; one beside it all of it', () => {
  const clouds = new Clouds({ lightDirection: [0, 1, 0], density: 0.7 }),
    cloud = clouds.add({
      segments: 3,
      volume: 1,
      distribute: (i) => ({
        point: [
          [0, 0, 0],
          [0, 0.6, 0],
          [0.9, 0, 0],
        ][i],
        volume: 1,
      }),
      bounds: [10, 10, 10],
    });
  const [low, high, side] = clouds.puffs();
  assert.equal(cloud.layout.length, 18);
  assert.equal(high.light, 1, 'nothing above the top puff');
  assert.ok(Math.abs(low.light - Math.exp(-0.7)) < 1e-6, `under: ${low.light}`);
  assert.ok(side.light > 0.999, `beside: ${side.light}`);
});

test('a half-size puff shades with half the optical depth of a full-size one: density is per full-size puff', () => {
  const shade = (size) => {
    const clouds = new Clouds({ lightDirection: [0, 1, 0], density: 0.7 });
    clouds.add({
      segments: 2,
      volume: 1,
      distribute: (i) => ({
        point: [
          [0, 0, 0],
          [0, 0.6, 0],
        ][i],
        volume: [1, size][i],
      }),
      bounds: [10, 10, 10],
    });
    return clouds.puffs()[0].light;
  };
  assert.ok(Math.abs(shade(1) - Math.exp(-0.7)) < 1e-6);
  // Regression: every puff used to count the whole density, so a heap of small puffs went black.
  assert.ok(Math.abs(shade(0.5) - Math.exp(-0.35)) < 1e-6, `half size: ${shade(0.5)}`);
});

test('distribute gives each puff its own colour and glow; puffs without one keep the cloud colour', () => {
  const clouds = new Clouds();
  clouds.add({
    segments: 2,
    color: [0.2, 0.3, 0.4],
    distribute: (i) => (i ? { point: [0, 0, 0] } : { point: [0, 0, 0], color: [1, 0.5, 0], emission: [4, 1, 0] }),
  });
  const [a, b] = clouds.puffs();
  assert.deepEqual(a.color.slice(0, 3), [1, 0.5, 0]);
  assert.deepEqual(a.emission, [4, 1, 0]);
  assert.deepEqual(
    b.color.slice(0, 3).map((x) => Math.round(x * 100) / 100),
    [0.2, 0.3, 0.4],
  );
  assert.deepEqual(b.emission, [0, 0, 0]);
  assert.throws(() => {
    const bad = new Clouds();
    bad.add({ segments: 1, distribute: () => ({ point: [0, 0, 0], emission: [-1, 0, 0] }) });
  }, /pass \[r, g, b\]/);
});

test('relief: the sky light under a puff and the multiple-scattering octaves (Wrenninge et al. 2013)', () => {
  assert.equal(scattered(0), 1);
  assert.ok(scattered(20) > 0.03 && scattered(20) < 0.1, 'deep inside stays grey, not black');
  for (const d of [0.5, 2, 8]) assert.ok(scattered(d) > Math.exp(-d), 'more light than single scattering');
  const make = (relief) => {
    const clouds = new Clouds({ lightDirection: [1, 0, 0], relief, density: 1 });
    clouds.add({
      segments: 2,
      volume: 1,
      bounds: [10, 10, 10],
      distribute: (i) => ({
        point: [
          [0, 0, 0],
          [0, 0.6, 0],
        ][i],
      }),
    });
    return clouds.puffs()[0];
  };
  assert.equal(make(0).sky, 1, 'flat puffs keep the full sky');
  assert.ok(Math.abs(make(1).sky - scattered(1)) < 1e-6, 'the puff above takes its share of the sky');
  assert.throws(() => new Clouds({ relief: 2 }), /relief/);
});

// KB-SCENES-FAULDSTILLS1 (fr001, fr002, fr060): with relief every puff shaded as a sphere of its own, so a column of
// thousands of puffs read as a stack of soft balls. Each puff now takes the heap's density-gradient normal (Levoy 1988).
test("relief: a puff takes its heap's outward normal, the gradient of the other puffs' density; a puff alone none", () => {
  const heap = (relief, points) => {
    const clouds = new Clouds({ lightDirection: [0, 1, 0], relief, density: 1 });
    clouds.add({ segments: points.length, volume: 2, bounds: [10, 10, 10], distribute: (i) => ({ point: points[i] }) });
    return clouds.puffs();
  };
  // A row along x: the end puffs face out along it, the middle one's neighbours cancel.
  const row = heap(1, [
    [-0.2, 0, 0],
    [0, 0, 0],
    [0.2, 0, 0],
  ]);
  assert.ok(row[0].normal[0] < -0.1 && row[2].normal[0] > 0.1, `ends ${row[0].normal} ${row[2].normal}`);
  assert.ok(Math.abs(row[1].normal[0]) < 1e-9, `middle ${row[1].normal}`);
  for (const p of row) assert.ok(Math.abs(p.normal[1]) < 1e-12 && Math.abs(p.normal[2]) < 1e-12);
  // The top of a stack faces up, its foot down: by hand, one neighbour 1 radius off gives 2 tau e^-1 = 0.736.
  const [foot, top] = heap(1, [
    [0, 0, 0],
    [0, 0.2, 0],
  ]);
  assert.ok(Math.abs(top.normal[1] - 2 * Math.exp(-1)) < 1e-9, `top ${top.normal}`);
  assert.ok(Math.abs(foot.normal[1] + 2 * Math.exp(-1)) < 1e-9, `foot ${foot.normal}`);
  assert.deepEqual(heap(1, [[0, 0, 0]])[0].normal, [0, 0, 0], 'a puff alone is its own sphere');
  assert.deepEqual(
    heap(0, [
      [0, 0, 0],
      [0, 0.2, 0],
    ])[1].normal,
    [0, 0, 0],
    'flat puffs take no normal',
  );
});

test('animation is a function of the clock: the same deltas give the same puffs; speed 0 never moves', () => {
  const make = () => {
    const clouds = new Clouds();
    clouds.add({ seed: 5, speed: 0.8, growth: 4 });
    clouds.add({ seed: 6 });
    return clouds;
  };
  const a = make(),
    b = make();
  const still = a.puffs().filter((p) => p.cloud === a.clouds[1]);
  for (const delta of [1 / 60, 1 / 30, 0, 0.1]) a.onPreUpdate(delta);
  b.advanceTime(1 / 60 + 1 / 30 + 0.1);
  const strip = (p) => ({ ...p, cloud: undefined });
  assert.equal(a.time, b.time);
  assert.deepEqual(a.puffs().map(strip), b.puffs().map(strip));
  assert.deepEqual(
    a
      .puffs()
      .filter((p) => p.cloud === a.clouds[1])
      .map(strip),
    still.map(strip),
    'a cloud with speed 0 is still',
  );
  const start = make().puffs()[0],
    moved = a.puffs()[0];
  assert.notEqual(moved.angle, start.angle);
  assert.ok(Math.abs(moved.size / start.size - 1) <= 1 / 4 + 1e-6, 'breathes within 1 / growth');
});

test('puffs are culled outside the view, sorted far to near, and cut at range and limit', () => {
  const clouds = new Clouds({ limit: 5 }),
    cloud = clouds.add({
      segments: 7,
      volume: 0.5,
      bounds: [2, 2, 200],
      distribute: (i) => ({ point: [0, 0, [-0.01, 0.02, -0.03, 0.12, -0.05, 0, 0][i]], volume: 1 }),
    });
  cloud.matrix[12] = 0;
  const cam = camera([0, 0, 10]);
  const count = clouds['collect'](context(cam));
  assert.deepEqual(
    clouds.stats,
    { puffs: 7, dropped: 2, culled: 1, drawn: 4 },
    'limit 5, the puff at z 12 is behind the camera',
  );
  // The data holds room for `limit` records; take the stride from it, so a record that grows (as the heap normal did)
  // does not leave this reading across records.
  const data = clouds['data'],
    stride = data.length / 5;
  assert.ok(Number.isInteger(stride) && stride >= 16, `whole records of at least 16 floats, got ${stride}`);
  const depths = Array.from({ length: count }, (_, i) => data[i * stride + 2]);
  assert.ok(
    Array.from({ length: count }, (_, i) => data[i * stride + 3]).every((size) => size > 0),
    'each record starts at a puff centre, its size after it',
  );
  assert.deepEqual(depths, [-5, -3, -1, 2], 'far to near');
  clouds.options.range = 2;
  clouds.options.frustumCulled = false;
  clouds['collect'](context(cam));
  assert.deepEqual(clouds.stats, { puffs: 7, dropped: 5, culled: 0, drawn: 2 });
});

test('every cloud draws in one instanced draw of 4 vertices per puff, depth tested and not written', () => {
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  const clouds = new Clouds({ frustumCulled: false });
  h.engine.use(clouds);
  clouds.add({ segments: 5 });
  clouds.add({ segments: 7 });
  const draws = [];
  const begin = h.context.encoder.beginRenderPass;
  h.context.encoder.beginRenderPass = (d) => {
    const pass = begin(d);
    pass.draw = (vertices, instances) => draws.push([vertices, instances]);
    return pass;
  };
  h.frame();
  assert.deepEqual(draws, [[4, 12]]);
  assert.equal(h.engine.stats.drawCalls, 1);
  const pipeline = h.pipelines.at(-1);
  assert.equal(pipeline.primitive.topology, 'triangle-strip');
  assert.equal(pipeline.vertex.buffers[0].stepMode, 'instance');
  assert.deepEqual(pipeline.depthStencil, {
    format: 'depth32float',
    depthWriteEnabled: false,
    depthCompare: 'greater-equal',
  });
  assert.deepEqual(pipeline.fragment.targets[0].blend.color, { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' });
  assert.match(pipeline.vertex.module.code, /smoothstep\(0\.0,extra\.z,distance\)/, 'the near fade');
  assert.doesNotMatch(pipeline.vertex.module.code, /sceneDepth/, 'no depth sampling without softness');
  clouds.dispose();
  assert.equal(clouds.clouds.length, 0);
  h.cleanup();
});

test('softness samples the scene depth with the contrast curve; it needs a depth function', () => {
  assert.throws(() => new Clouds({ softness: 1 }), /needs the scene depth/);
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  h.context.width = h.context.height = 64;
  h.context.descriptor.multisample = { count: 1 };
  const depth = {
      format: 'depth32float',
      dimension: '2d',
      width: 64,
      height: 64,
      usage: 4,
      sampleCount: 1,
      createView: (d) => ({ view: d }),
    },
    clouds = new Clouds({ frustumCulled: false, softness: 0.5, depth: () => depth });
  h.engine.use(clouds);
  clouds.add({ segments: 2 });
  h.frame();
  const code = h.pipelines.at(-1).vertex.module.code;
  assert.match(code, /texture_depth_2d/);
  assert.match(code, /a\*=contrast\(clamp\(softGap\(i\.clip,i\.viewDepth\),0\.0,1\.0\)\)/);
  assert.ok(h.groups.at(-1).entries.some((e) => e.binding === 12));
  h.cleanup();
});

// KB-SCENES-FAULDSTILLS1 (fr060): the column's puffs read as a pile of soft balls. At 200 mm from 2 km a puff is drawn
// about 300 pixels across from a 128-texel texture whose finest lumps are 32 cycles across, so its wide radial edge
// drew smooth; `detail` moves each puff's soft edge by band-limited octaves (Perlin 1985; Ebert et al. 2003, ch. 2).
test("detail: octaves from 8 cycles a quad, each faded out by the pixel's Nyquist limit, so a small puff takes only what it can show", () => {
  // A puff under 2 pixels across takes none; one 24 pixels across only the first octave (8 cycles: a third of a cycle a
  // pixel, two thirds kept) and none of the 16-cycle one (two thirds of a cycle a pixel, past Nyquist).
  for (const [u, v] of [
    [0.13, 0.71],
    [0.5, 0.5],
    [0.92, 0.04],
  ])
    assert.equal(puffDetail(u, v, 0.5, 7), 0);
  const sample = (footprint, seed = 3) => {
    const out = [];
    for (let j = 0; j < 64; j++)
      for (let i = 0; i < 64; i++) out.push(puffDetail((i + 0.5) / 64, (j + 0.5) / 64, footprint, seed));
    return out;
  };
  const rough = (xs) => {
      // Mean square step between neighbouring samples: the high-frequency share.
      let sum = 0;
      for (let j = 0; j < 64; j++) for (let i = 0; i < 63; i++) sum += (xs[j * 64 + i + 1] - xs[j * 64 + i]) ** 2;
      return sum / (64 * 63);
    },
    small = sample(1 / 24),
    big = sample(1 / 1024);
  assert.ok(
    small.every((x) => Math.abs(x) <= 0.5 * (2 / 3) + 1e-12),
    'one octave, two thirds kept, at 24 pixels',
  );
  assert.ok(
    big.some((x) => Math.abs(x) > 0.3),
    'every octave at 1024 pixels',
  );
  assert.ok(
    rough(big) > 4 * rough(small),
    `finer octaves drawn large: ${rough(big).toExponential(2)} against ${rough(small).toExponential(2)}`,
  );
  const mean = big.reduce((a, b) => a + b, 0) / big.length;
  assert.ok(Math.abs(mean) < 0.1, `about zero on average (${mean.toFixed(3)}), so a puff keeps its size`);
  assert.deepEqual(sample(1 / 1024), big, 'the same every time');
  assert.notDeepEqual(sample(1 / 1024, 4), big, 'another seed, another pattern');
});

test('detail: the shader erodes only the soft edge by the same noise, seeded per puff, and checks the option', () => {
  assert.throws(() => new Clouds({ detail: 2 }), /Clouds detail/);
  const h = optionalGPU();
  const clouds = new Clouds({ frustumCulled: false, detail: 0.4 });
  h.engine.use(clouds);
  clouds.add({ segments: 3, seed: 5 });
  h.frame();
  const code = h.pipelines.at(-1).vertex.module.code;
  assert.match(code, /fn puffDetail\(uv:vec2f,footprint:f32,s:u32\)/);
  assert.match(code, /var f=8\.0;var amp=0\.5;/);
  assert.match(code, /k<6u/);
  assert.match(code, /keep=clamp\(2\.0-4\.0\*f\*footprint,0\.0,1\.0\)/);
  assert.match(
    code,
    /cover=clamp\(t\.a\+frame\.up\.w\*puffDetail\(i\.uv,footprint,i\.seed\)\*4\.0\*t\.a\*\(1\.0-t\.a\),0\.0,1\.0\)/,
  );
  // Each puff's seed rides in its instance (float 15) and is fixed by its layout, not its draw order.
  const seeds = clouds.puffs().map((p) => p.seed);
  assert.equal(new Set(seeds).size, 3);
  assert.ok(seeds.every((x) => Number.isInteger(x) && x >= 0 && x < 65536));
  h.frame();
  assert.deepEqual(
    clouds.puffs().map((p) => p.seed),
    seeds,
  );
  clouds.dispose();
  h.cleanup();
});

test('the default puff texture is the same every time, clear at the corners and dense in the middle', () => {
  const a = defaultPuffTexture(64),
    b = defaultPuffTexture(64);
  assert.deepEqual(a.data, b.data);
  assert.equal(a.data[3], 0);
  assert.ok(a.data[(32 * 64 + 32) * 4 + 3] > 128);
});

test('invalid options throw with the fix in the message', () => {
  assert.throws(() => new Clouds({ limit: 0 }), /Clouds limit is 0; pass/);
  assert.throws(() => new Clouds({ shading: 'lambert' }), /pass 'scatter' or 'unlit'/);
  assert.throws(() => new Clouds({ lightDirection: [0, 0, 0] }), /pass a direction/);
  const clouds = new Clouds();
  assert.throws(() => clouds.add({ concentrate: 'middle' }), /pass 'inside', 'outside' or 'random'/);
  assert.throws(() => clouds.add({ segments: 2.5 }), /pass a whole number/);
  const cloud = clouds.add();
  cloud.options.growth = 0;
  assert.throws(() => clouds.puffs(), /Cloud growth is 0/);
  clouds.dispose();
  assert.throws(() => clouds.add(), /disposed/);
});

// The draw is WebGPU only, with no WebGL2 route: the small preview is refused in setup, before the plugin is attached,
// so it cannot attach and then silently draw no clouds (scripts/check-preview-contract.mjs).
test('Clouds refuses the small WebGL2 preview in setup and stays off the engine', async () => {
  const { Engine, TransformStore } = await import('../../core/dist/extension.js');
  const engine = new Engine(
    { width: 64, height: 64 },
    await TransformStore.create(16),
    { backend: 'webgl2', add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 0, 4], target: [0, 0, 0] },
  );
  try {
    assert.throws(
      () => Clouds.attach(engine),
      (error) => error.code === 'unsupported' && error.message.includes('https://margoengine.com/errors#webgpu'),
    );
    assert.equal([...engine.plugins.values()].filter((p) => p.name.startsWith('clouds:')).length, 0);
  } finally {
    engine.dispose();
  }
});
