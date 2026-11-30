import test from 'node:test';
import assert from 'node:assert/strict';
import { BiomeWorld } from '../dist/index.js';
import { presets } from '../dist/presets.js';
import { BiomeView } from '../dist/view.js';
import {
  horizonAltitudeMeans,
  horizonEdgeMean,
  horizonHeights,
  horizonTerrainMeans,
  horizonWeights,
  HORIZON_SKIRT,
} from '../dist/view.js';

test('horizonHeights: the ring meets the world at its edge, skirts under it, and rises into mountains past it', () => {
  // A 1 km world on 8 m texels: a valley floor at 100 m along z = 500 that leaves the west and east edges, walls to 300.
  const width = 129,
    heights = new Float32Array(width * width);
  for (let j = 0; j < width; j++)
    for (let i = 0; i < width; i++) heights[j * width + i] = 100 + Math.min(200, Math.abs(j * 8 - 500) * 0.8);
  const far = horizonHeights({ bounds: [0, 0, 1024, 1024], heights, width, depth: width, seed: 3 }),
    at = (x, z) => {
      const i = Math.round((x - far.origin[0]) / far.texel), // float division
        j = Math.round((z - far.origin[1]) / far.texel); // float division
      return far.heights[j * far.width + i];
    };
  assert.equal(far.texel, 16, 'a power of two of texels, up to 32 m and a 64th of the world');
  assert.equal(far.size[0], 1024 + 2 * 3 * 1024, 'three world sizes each side');
  for (let x = 0; x <= 1024; x += far.texel) {
    assert.equal(at(x, 0), heights[x / 8], `the north edge at x ${x} is the world's own height`);
    assert.equal(at(0, x), heights[(x / 8) * width], `the west edge at z ${x}`);
  }
  assert.equal(at(512, 512), heights[64 * width + 64] - HORIZON_SKIRT, 'inside, a skirt under the world');
  // The valley leaving the west edge carries on: 64 m out the floor is still near 100 m, the walls near their height.
  assert.ok(
    Math.abs(at(-64, 496) - at(0, 496)) < 10,
    `the valley floor carries on: ${at(-64, 496)} past ${at(0, 496)}`,
  );
  assert.ok(at(-64, 200) - at(-64, 496) > 150, 'and so do its walls');
  // Far out, mountains: a range of heights spanning a good share of the world's relief, none flat.
  const out = [];
  for (let z = -3000; z <= 4000; z += 160) out.push(at(-2500, z));
  const lo = Math.min(...out),
    hi = Math.max(...out);
  assert.ok(hi - lo > 50, `relief out to the horizon: ${lo} to ${hi}`);
  // Holes cover the world's own ground but not the first row of cells inside its edge.
  const cells = far.width - 1,
    first = (3 * 1024) / 16; // float division: ring cells
  assert.equal(far.inside[(first + 10) * cells + first + 10], 1);
  assert.equal(far.inside[(first + 10) * cells + first], 0, 'the skirt row is drawn');
  assert.equal(far.inside[(first + 10) * cells + first - 1], 0, 'outside is drawn');
});

test('regression KB-BIOMES-HORIZONCONE1: far mountains have relief between 128 m corners, not straight-sided cones', () => {
  // An 8 km world on 32 m texels, as Above the Treeline's. Main drew its ring on 128 m texels (a 64th of the world) of
  // ridged value noise: a crest was one corner and the GPU's linear rows between corners drew peaks as smooth cones with
  // straight flanks at 10 to 25 km (round 8, summit and credit). Now the ring's texel is 32 m and the mountains carry
  // eroded ridges down to about 20 m, so a 128 m stretch of a ring row is seldom a straight line.
  const width = 257,
    heights = new Float32Array(width * width);
  for (let j = 0; j < width; j++)
    for (let i = 0; i < width; i++) heights[j * width + i] = 3000 + 600 * Math.sin(i / 40) * Math.cos(j / 55);
  const far = horizonHeights({ bounds: [0, 0, 8192, 8192], heights, width, depth: width, seed: 294876, reach: 8000 });
  assert.ok(far.texel <= 32, `ring texel ${far.texel} m`);
  // Along ring rows in the mountains (blend 1): of the 128 m stretches between corners 128 m apart on main's grid, the
  // share whose middle stands more than 2 m off the straight line between its ends. Main's rows are exactly straight there.
  const per = 128 / far.texel, // float division: corners per 128 m
    at = (i, j) => far.heights[j * far.width + i];
  let stretches = 0,
    bent = 0,
    low = Infinity,
    high = -Infinity;
  for (let j = 0; j < far.depth; j += 7)
    for (let i = 0; i + per < far.width; i += per) {
      if (far.blend[j * far.width + i] < 1 || far.blend[j * far.width + i + per] < 1) continue;
      const mid = at(i + per / 2, j), // float division: per is a power of two
        line = (at(i, j) + at(i + per, j)) / 2; // float division
      stretches++;
      if (Math.abs(mid - line) > 2) bent++;
      low = Math.min(low, at(i, j));
      high = Math.max(high, at(i, j));
    }
  assert.ok(stretches > 2000, `stretches sampled: ${stretches}`);
  assert.ok(bent / stretches > 0.5, `share of 128 m stretches with relief between their ends: ${bent / stretches}`); // float division
  // Still mountains as high as the world's relief (1,200 m here) over the mean edge, not noise on a plain.
  assert.ok(high - low > 600, `the far relief spans ${low} to ${high}`);
});

test('regression KB-BIOMES-HORIZONALTITUDE1: far ground takes the ground the world has at its own height', () => {
  // A world of grass below 3,400 m and rock above: the far ring gave way to the whole edge's mean, so a far summit at
  // 3,900 m wore the edge's grass while the world's own summits were rock (Above the Treeline round 9, summit).
  const n = 1000,
    heights = Float32Array.from({ length: n }, (_, i) => 3000 + i),
    painted = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) painted[i * 4 + (heights[i] < 3400 ? 0 : 1)] = 255;
  const byHeight = horizonAltitudeMeans(heights, painted, 4),
    out = new Float32Array(4);
  byHeight.at(3100, out);
  assert.deepEqual(Array.from(out), [255, 0, 0, 0], 'low ground is grass');
  byHeight.at(3900, out);
  assert.deepEqual(Array.from(out), [0, 255, 0, 0], 'a high far peak is rock');
  byHeight.at(9000, out);
  assert.deepEqual(Array.from(out), [0, 255, 0, 0], 'above the world: its top band');
  // A band with no texels takes the nearest that has some.
  const gap = horizonAltitudeMeans(Float32Array.of(0, 0, 100), Uint8Array.of(10, 10, 20), 1, 4);
  gap.at(30, out);
  assert.equal(out[0], 10, 'an empty band takes the nearest band below');
  assert.throws(() => horizonAltitudeMeans(Float32Array.of(0, 1), Uint8Array.of(1), 1), RangeError);
});

test('regression KB-BIOMES-WORLDEDGE1: a land-locked view draws far ground to the horizon, a coast keeps its sea', async () => {
  const usage = globalThis.GPUTextureUsage;
  globalThis.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, STORAGE_BINDING: 8 };
  const engine = {
    backend: 'webgpu',
    gpu: {
      limits: { maxTextureDimension2D: 8192 },
      createTexture: () => ({ destroy() {} }),
      queue: { writeTexture() {} },
    },
    camera: { position: [0, 0, 0] },
    use() {},
    removePlugin() {},
    sceneOf: () => undefined,
  };
  try {
    const land = await BiomeWorld.create({
        size: [1024, 1024],
        biomes: [presets.temperate],
        height: { field: (x, z) => 200 + 0.05 * x + 0.03 * z },
        climate: { latitude: 45 },
      }),
      view = await BiomeView.attach(engine, land, { objects: false, water: false, radius: 50, textureResolution: 16 });
    // Main ended the ground at the world's bounds: past them the sea's horizon showed.
    assert.ok(view.horizon, 'far ground around a world with no sea at its edges');
    // Its material textures repeat once per ring texel (16 m here, a 64th of the world), so their macro tone spans
    // hundreds of metres where the ring is seen; at the world's 4 m repeat it mipped to one flat tone a few kilometres
    // off (the alpine shot's horizon rock read 0.29x the form of plain rock, packages/biomes/tests/browser-check.mjs).
    assert.deepEqual(new Set(view.horizon.options.layers.map((l) => l.scale)), new Set([1 / 16]));
    assert.deepEqual(new Set(view.terrain.options.layers.map((l) => l.scale)), new Set([0.25]));
    view.dispose();
    const off = await BiomeView.attach(engine, land, {
      objects: false,
      water: false,
      radius: 50,
      textureResolution: 16,
      horizon: false,
    });
    assert.equal(off.horizon, undefined);
    off.dispose();
    const coast = await BiomeWorld.create({
        size: [1024, 1024],
        biomes: [presets.temperate],
        height: { field: (x) => x * 0.2 },
        climate: { latitude: 45 },
      }),
      sea = await BiomeView.attach(engine, coast, { objects: false, water: false, radius: 50, textureResolution: 16 });
    assert.equal(sea.horizon, undefined, "'auto' keeps a coast's sea horizon");
    sea.dispose();
    await assert.rejects(BiomeView.attach(engine, land, { horizon: 'yes' }), TypeError);
  } finally {
    globalThis.GPUTextureUsage = usage;
  }
});

test('regression KB-BIOMES-HORIZONRELIEF1: the horizon ring takes relief shading of its own, and relief: false drops both', async () => {
  // Main gave TerrainReliefLighting the world's terrain only: the ring, a second terrain, kept flat-lit ridges (the
  // alpine shot of browser-check.html read the same horizon rock with relief on and off).
  const usage = globalThis.GPUTextureUsage;
  globalThis.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, STORAGE_BINDING: 8 };
  const used = [],
    engine = {
      backend: 'webgpu',
      gpu: {
        limits: { maxTextureDimension2D: 8192 },
        createTexture: () => ({ destroy() {} }),
        queue: { writeTexture() {} },
      },
      camera: { position: [0, 0, 0] },
      use(plugin) {
        used.push(plugin);
      },
      removePlugin() {},
      sceneOf: () => undefined,
    };
  try {
    const land = await BiomeWorld.create({
        size: [1024, 1024],
        biomes: [presets.temperate],
        height: { field: (x, z) => 200 + 0.05 * x + 0.03 * z },
        climate: { latitude: 45 },
      }),
      options = { objects: false, water: false, radius: 50, textureResolution: 16 },
      view = await BiomeView.attach(engine, land, { ...options, relief: { rays: 8 } });
    assert.ok(view.horizon && view.relief && view.horizonRelief, 'a relief for the world and one for the ring');
    assert.notEqual(view.horizonRelief, view.relief);
    // Each shades its own terrain.
    assert.equal(view.relief.terrain, view.terrain);
    assert.equal(view.horizonRelief.terrain, view.horizon);
    assert.ok(used.includes(view.horizonRelief), 'the ring relief runs as an engine plugin');
    view.dispose();
    const flat = await BiomeView.attach(engine, land, { ...options, relief: false });
    assert.ok(flat.horizon);
    assert.equal(flat.relief, undefined);
    assert.equal(flat.horizonRelief, undefined);
    flat.dispose();
    const none = await BiomeView.attach(engine, land, { ...options, horizon: false });
    assert.ok(none.relief);
    assert.equal(none.horizonRelief, undefined, 'no ring, no ring relief');
    none.dispose();
  } finally {
    globalThis.GPUTextureUsage = usage;
  }
});

test('regression KB-BIOMES-RIVERSTEP1: the riverbed paints the ground under the rivers, and the canopy stays the last material', async () => {
  // Main's first riverbed went after the canopy, which the cover writes at the last index: the forest drew as riverbed.
  const usage = globalThis.GPUTextureUsage;
  globalThis.GPUTextureUsage = {
    TEXTURE_BINDING: 4,
    COPY_DST: 2,
    RENDER_ATTACHMENT: 16,
    STORAGE_BINDING: 8,
    COPY_SRC: 1,
  };
  const counts = new Map(),
    device = {
      limits: { maxTextureDimension2D: 8192, maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
      createTexture: (descriptor) => ({ descriptor, destroy() {}, createView: () => ({}) }),
      createBuffer: (d) => ({ size: d.size, destroy() {}, getMappedRange: () => new ArrayBuffer(d.size), unmap() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer() {},
        submit() {},
        onSubmittedWorkDone: async () => {},
        writeTexture(dest, data) {
          if (dest.texture.descriptor.format !== 'rgba8unorm' || data.length < 4096) return;
          const c = [0, 0, 0, 0];
          for (let i = 0; i < data.length; i++) if (data[i] > 128) c[i & 3]++;
          counts.set(dest.texture, c);
        },
      },
      pushErrorScope() {},
      popErrorScope: async () => null,
      addEventListener() {},
      lost: new Promise(() => {}),
    },
    engine = {
      backend: 'webgpu',
      gpu: device,
      camera: { position: [0, 0, 0] },
      use() {},
      removePlugin() {},
      sceneOf: () => undefined,
      canvas: { width: 64, height: 64 },
    };
  try {
    const world = await BiomeWorld.create({
        height: { relief: { seed: 3, relief: 900, base: 300, rivers: 1, coast: 'south' } },
      }),
      view = await BiomeView.attach(engine, world, {
        objects: false,
        water: { rivers: 'auto' },
        canopy: 0.6,
        radius: 50,
        textureResolution: 16,
      }),
      m = view.materials;
    assert.ok(m.includes('canopy') && m.includes('riverbed'), m.join());
    assert.equal(m.at(-1), 'canopy', `the canopy is the last material: ${m}`);
    view.terrain.options.textures(device);
    const r = m.indexOf('riverbed'),
      painted = [...counts.values()][r >> 2][r & 3];
    // The river runs about 3 km: on 16 m texels some hundreds lie under its water, and nothing like the whole world.
    assert.ok(painted > 50 && painted < 5000, `riverbed texels: ${painted}`);
    view.dispose();
  } finally {
    globalThis.GPUTextureUsage = usage;
  }
});

test('regression KB-TERRAIN-SKYAMBIENT1: a view with a sky gives it its ground and far ground, and takes them back on dispose', async () => {
  const usage = globalThis.GPUTextureUsage;
  globalThis.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, STORAGE_BINDING: 8 };
  const engine = {
    backend: 'webgpu',
    gpu: {
      limits: { maxTextureDimension2D: 8192 },
      createTexture: () => ({ destroy() {} }),
      queue: { writeTexture() {} },
    },
    camera: { position: [0, 0, 0] },
    use() {},
    removePlugin() {},
    sceneOf: () => undefined,
  };
  // A stand-in for a Sky: what the view reads (reflection, lights) and `add`, recording what it lights.
  const lit = new Set(),
    sky = {
      reflectionTexture: undefined,
      lights: [],
      add(terrain) {
        lit.add(terrain);
        return () => lit.delete(terrain);
      },
    };
  try {
    const land = await BiomeWorld.create({
        size: [1024, 1024],
        biomes: [presets.temperate],
        height: { field: (x, z) => 200 + 0.05 * x + 0.03 * z },
        climate: { latitude: 45 },
      }),
      view = await BiomeView.attach(engine, land, {
        sky,
        objects: false,
        water: false,
        radius: 50,
        textureResolution: 16,
      });
    assert.ok(view.horizon, 'far ground around a world with no sea at its edges');
    // Before the fix the view never added its ground: shaded ground took a white floor, not the sky's light.
    assert.deepEqual([...lit], [view.terrain, view.horizon]);
    view.dispose();
    assert.equal(lit.size, 0, 'removed on dispose');
  } finally {
    globalThis.GPUTextureUsage = usage;
  }
});

// KB-BIOMES-HORIZONSTREAK1: every far corner copied its nearest edge texel, so one edge texel's height and material ran
// straight out to the horizon: timber-valley's far ground showed bands of material and light from its edge outward.
test('regression KB-BIOMES-HORIZONSTREAK1: one odd edge texel does not run out to the horizon as a streak', () => {
  // A flat 1 km world at 100 m, 8 m texels, with one texel of its west edge (z = 512) at 300 m.
  const width = 129,
    heights = new Float32Array(width * width).fill(100),
    spike = 64 * width;
  heights[spike] = 300;
  const far = horizonHeights({ bounds: [0, 0, 1024, 1024], heights, width, depth: width, seed: 3 }),
    at = (x, z) =>
      far.heights[
        Math.round((z - far.origin[1]) / far.texel) * far.width + Math.round((x - far.origin[0]) / far.texel)
      ]; // float division
  assert.equal(at(0, 512), 300, 'the edge itself is the world');
  // Straight out from the spike and 160 m beside it, at the same distance. Copying the nearest texel, the spike ran
  // out as a ridge the mountains only slowly took over (about 170 m at 128 m out, 100 m at 256 m); now it is one texel
  // of a stretch of edge that widens with the distance (HORIZON_SPREAD), so it fades as it goes.
  const ridge = (x) => at(x, 512) - at(x, 352);
  assert.ok(ridge(-128) < 60, `128 m out the spike stands ${ridge(-128)} m over its side`);
  assert.ok(ridge(-256) < 40, `256 m out the spike stands ${ridge(-256)} m over its side`);
  assert.ok(Math.abs(ridge(-400)) < 40, 'no ridge 400 m out');
  // The material weights: the far corner straight out from one red edge texel takes it as a share, not whole.
  const paint = new Uint8Array(width * width * 4);
  for (let t = 0; t < width * width; t++) paint[t * 4 + 1] = 255;
  paint[spike * 4] = 255;
  paint[spike * 4 + 1] = 0;
  const mean = horizonEdgeMean({ width, depth: width }, far, paint, 4),
    c = Math.round((512 - far.origin[1]) / far.texel) * far.width + Math.round((-400 - far.origin[0]) / far.texel); // float division
  assert.ok(mean[c * 4] < 255 / 4, `the red share 400 m out: ${mean[c * 4]}`);
  assert.ok(Math.abs(mean[c * 4] + mean[c * 4 + 1] - 255) < 1e-3, 'the weights still sum to 255');
  // The mountains' share: 0 at the edge, all of it past the ramp (512 m for a 1 km world), where a material map gives
  // way to the whole edge's mean, so even the edge's large patches stop fanning out.
  assert.equal(
    far.blend[Math.round((512 - far.origin[1]) / far.texel) * far.width + Math.round(-far.origin[0] / far.texel)],
    0,
  ); // float division
  assert.equal(far.blend[c], Math.min(1, far.blend[c]));
  assert.ok(far.blend[c] > 0.85, `400 m out the mountains have ${far.blend[c]}`);
  assert.equal(far.blend[0], 1, 'the ring corner, kilometres out');
});

test('horizonEdgeMean averages round the edge loop, across its corners, and the whole edge once wider than it', () => {
  // A 3 x 3 grid: its 8 edge texels hold their loop order 0..7 (north row west to east, east column, south row east to
  // west, west column); the centre holds 50.
  const data = new Float32Array([0, 1, 2, 7, 50, 3, 6, 5, 4]),
    grid = { width: 3, depth: 3 },
    nearest = Uint32Array.from([0, 2, 4, 3, 0]),
    spread = Float32Array.from([1, 1, 3, 0, 9]),
    out = horizonEdgeMean(grid, { nearest, spread }, data, 1);
  assert.equal(out[0], Math.fround((7 + 0 + 1) / 3), 'the north-west corner takes both sides of the loop seam'); // float division
  assert.equal(out[1], Math.fround((1 + 2 + 3) / 3), 'round the north-east corner'); // float division
  assert.equal(out[2], 50, 'a texel off the edge keeps its own value');
  assert.equal(out[3], 7, 'no spread: the texel itself');
  assert.equal(out[4], 28 / 8, 'wider than the loop: the whole edge'); // float division
  assert.throws(() => horizonEdgeMean(grid, { nearest, spread }, data, 2), RangeError);
});

test('regression KB-FILMS-TREELINESTILLS1: the ground past the edge carries the edge\'s roughness, not a level plain', () => {
  // A 4 km world on 16 m texels, rolling ground of about 140 m standard deviation along every edge.
  const width = 257,
    texel = 16,
    heights = new Float32Array(width * width);
  for (let j = 0; j < width; j++)
    for (let i = 0; i < width; i++) {
      const x = i * texel,
        z = j * texel;
      heights[j * width + i] = 3000 + 150 * Math.sin(x / 260) * Math.cos(z / 310) + 120 * Math.sin((x + 2 * z) / 470);
    }
  const far = horizonHeights({ bounds: [0, 0, 4096, 4096], heights, width, depth: width, seed: 11 }),
    at = (x, z) => {
      const i = Math.round((x - far.origin[0]) / far.texel), // float division
        j = Math.round((z - far.origin[1]) / far.texel); // float division
      return far.heights[j * far.width + i];
    },
    // Standard deviation about the least-squares line, so the edge profile's slow blend toward the mean is not counted.
    detrended = (ys) => {
      const n = ys.length,
        mx = (n - 1) / 2, // float division
        my = ys.reduce((s, y) => s + y, 0) / n; // float division
      let sxy = 0,
        sxx = 0;
      ys.forEach((y, i) => ((sxy += (i - mx) * (y - my)), (sxx += (i - mx) ** 2)));
      const b = sxy / sxx; // float division
      return Math.sqrt(ys.reduce((s, y, i) => s + (y - my - b * (i - mx)) ** 2, 0) / n); // float division
    };
  // Each side, every 512 m along it: the ring 256 to 1,280 m out against the edge's own spread over 1 km about it.
  const lines = [];
  for (let s = 256; s < 4096; s += 512)
    lines.push(
      [s, 0, 0, -1],
      [s, 4096, 0, 1],
      [0, s, -1, 0],
      [4096, s, 1, 0],
    );
  const ratios = [];
  for (const [x, z, dx, dz] of lines) {
    const ring = [],
      edge = [];
    for (let d = 256; d <= 1280; d += 32) ring.push(at(x + dx * d, z + dz * d));
    for (let t = -512; t <= 512; t += 16) {
      const along = (v) => Math.min(4096, Math.max(0, v + t));
      edge.push(dx ? at(x, along(z)) : at(along(x), z));
    }
    const own = detrended(ring),
      spread = detrended(edge);
    ratios.push(own / spread); // float division
  }
  // The median over the 32 lines: 0.20 with the edge's profile drawn straight out (its spread widening with distance
  // is all the relief it had), 0.63 with the edge's roughness carried out; one line's noise can be quiet by chance.
  ratios.sort((a, b) => a - b);
  const median = (ratios[15] + ratios[16]) / 2; // float division
  assert.ok(median > 0.4, `the ring 256 to 1,280 m out against the edge's spread, median ${median.toFixed(3)}`);
  // On the edge itself nothing moves (the ring meets the world), and a level world keeps level ground past its edge.
  for (let s = 0; s <= 4096; s += 256) assert.equal(at(s, 0), heights[s / texel]); // float division: exact
  const flat = new Float32Array(width * width).fill(500),
    level = horizonHeights({ bounds: [0, 0, 4096, 4096], heights: flat, width, depth: width, seed: 11 });
  assert.ok(level.heights.every((h) => h === 500 || h === 500 - HORIZON_SKIRT));
});

test("regression KB-FILMS-TREELINESTILLS1: the ring's ground weights follow its own slope, not one edge mix for kilometres", () => {
  // A rolling 4 km world on 16 m texels that wears scree (layer 1) wherever it is steeper than 0.3, grass elsewhere.
  // The ring wore the edge's mean mix until the mountains' 3 km ramp gave way to the world's mean by height, so 600 to
  // 1,500 m out its scree barely followed its slope (correlation 0.11, standard deviation 34 of 255 against the
  // world's 105): Above the Treeline's `credit` drew that as one flat pale slope.
  const width = 257,
    texel = 16,
    B = 4096,
    heights = new Float32Array(width * width);
  for (let j = 0; j < width; j++)
    for (let i = 0; i < width; i++) {
      const x = i * texel,
        z = j * texel;
      heights[j * width + i] = 3000 + 150 * Math.sin(x / 260) * Math.cos(z / 310) + 120 * Math.sin((x + 2 * z) / 470);
    }
  const slope = (h, w, i, j, k, s) => {
    const l = Math.max(0, i - k),
      r = Math.min(w - 1, i + k),
      u = Math.max(0, j - k),
      b = Math.min(w - 1, j + k);
    return Math.hypot((h[j * w + r] - h[j * w + l]) / ((r - l) * s), (h[b * w + i] - h[u * w + i]) / ((b - u) * s)); // float division
  };
  const painted = new Uint8Array(width * width * 4);
  for (let j = 0; j < width; j++)
    for (let i = 0; i < width; i++) painted[(j * width + i) * 4 + (slope(heights, width, i, j, 2, texel) > 0.3 ? 1 : 0)] = 255;
  const world = { bounds: [0, 0, B, B], heights, width, depth: width },
    far = horizonHeights({ ...world, seed: 11 }),
    [weights] = horizonWeights(world, far, [painted], -1),
    slopes = [],
    scree = [];
  for (let j = 1; j < far.depth - 1; j++)
    for (let i = 1; i < far.width - 1; i++) {
      const c = j * far.width + i,
        x = far.origin[0] + i * far.texel,
        z = far.origin[1] + j * far.texel,
        out = Math.hypot(Math.max(0, -x, x - B), Math.max(0, -z, z - B));
      // Every texel keeps its total: 255 for painted ground.
      assert.equal(weights[c * 4] + weights[c * 4 + 1] + weights[c * 4 + 2] + weights[c * 4 + 3], 255);
      if (out < 600 || out > 1500) continue;
      slopes.push(slope(far.heights, far.width, i, j, 1, far.texel));
      scree.push(weights[c * 4 + 1]);
    }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length, // float division
    sd = (a) => Math.sqrt(mean(a.map((v) => (v - mean(a)) ** 2))),
    ms = mean(slopes),
    mw = mean(scree),
    corr = mean(slopes.map((s, i) => (s - ms) * (scree[i] - mw))) / (sd(slopes) * sd(scree)); // float division
  const world0 = [];
  for (let t = 0; t < width * width; t++) world0.push(painted[t * 4 + 1]);
  assert.ok(corr > 0.4, `scree follows the ring's slope: correlation ${corr.toFixed(2)} (0.11 before)`);
  assert.ok(sd(scree) > 0.6 * sd(world0), `scree varies as the world's does: ${sd(scree).toFixed(1)} against ${sd(world0).toFixed(1)}`);
  // On the edge the ring meets the world: the corner on the edge wears its stretch of edge's mix.
  const edge = horizonEdgeMean({ width, depth: width }, far, painted, 4),
    at = (Math.round((0 - far.origin[1]) / far.texel) * far.width + Math.round((2048 - far.origin[0]) / far.texel)) * 4; // float division
  assert.ok(Math.abs(weights[at + 1] - edge[at + 1]) <= 1, 'unchanged on the edge');
  // By height and slope: the world's own mean, its height's mean where that slope is missing.
  const byBoth = horizonTerrainMeans(world, painted, 4, far.texel),
    out = new Float32Array(4);
  byBoth.at(3000, 0.05, out);
  assert.equal(out[1], 0, 'gentle ground is grass');
  byBoth.at(3000, 0.45, out);
  assert.equal(out[1], 255, 'a 0.45 slope is scree');
  assert.throws(() => horizonTerrainMeans(world, painted, 4, 0), RangeError);
});
