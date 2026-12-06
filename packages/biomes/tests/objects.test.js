import { speedBudget } from '../../../scripts/speed/budgets.mjs';
// The objects entry without a GPU: argument checks (its drawing is proved on a real GPU by objects-check.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../../../scripts/support/cpu-budget.mjs';
import { BiomeObjects, felledTurn } from '../dist/objects.js';

test('BiomeObjects.attach checks its engine, placement, heightmap, bounds and distances', async () => {
  const engine = { camera: { position: [0, 0, 0] } },
    placement = { tile() {}, species: [], details: [], tileSize: 256 };
  await assert.rejects(BiomeObjects.attach(engine, {}, {}), TypeError);
  await assert.rejects(BiomeObjects.attach(engine, placement, { bounds: [0, 0, 1, 1] }), TypeError);
  await assert.rejects(
    BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: [0, 0, 1, 1], radius: 0 }),
    RangeError,
  );
});

test('detail maps have a byte budget and the device texture limit, checked before anything is allocated (bug 64)', async () => {
  const { detailFits, DETAIL_BUDGET } = await import('../dist/objects.js'),
    engine = { camera: { position: [0, 0, 0] }, gpu: { limits: { maxTextureDimension2D: 8192 } } },
    details = [{ id: 'grass' }, { id: 'fern' }, { id: 'reeds' }],
    placement = { tile() {}, species: [], details, tileSize: 256 },
    heightmap = () => undefined;
  assert.equal(DETAIL_BUDGET, 128 * 1024 * 1024);
  // The zero-config world (4 km, 2 m texels, five detail species) fits.
  assert.ok(detailFits([-2049, -2049, 2049, 2049], 2, 5, 8192));
  // A 1,000 km world at 1 cm would ask for 10^16 bytes per species: refused with the coded error, at once.
  const cpu = cpuTimer();
  await assert.rejects(
    BiomeObjects.attach(engine, placement, { heightmap, bounds: [0, 0, 1e6, 1e6], detailResolution: 0.01 }),
    (error) => error.code === 'unsupported' && /detailBudget/.test(error.message),
  );
  speedBudget('biomes-object-allocation', { cpu });
  // Within the texture limit but over the default budget; a raised budget lets it through the check.
  const bounds = [0, 0, 8000, 8000];
  assert.ok(!detailFits(bounds, 1, 3, 8192));
  assert.ok(detailFits(bounds, 1, 3, 8192, 3 * 8000 * 8000));
  // Past the device's largest texture no budget helps.
  assert.ok(!detailFits([0, 0, 20000, 20000], 2, 1, 8192, 1e12));
  await assert.rejects(
    BiomeObjects.attach(engine, placement, { heightmap, bounds: [0, 0, 20000, 20000], detailBudget: 1e12 }),
    { code: 'unsupported' },
  );
  await assert.rejects(BiomeObjects.attach(engine, placement, { heightmap, bounds, detailBudget: 0 }), RangeError);
  await assert.rejects(BiomeObjects.attach(engine, placement, { heightmap, bounds: [10, 0, 0, 10] }), RangeError);
});

// Biome look round 2 (landing D). Before it every species part drew its full mesh in all three LOD rings (a broadleaf
// canopy is 6,240 triangles at 1,000 m), in one colour per part, so a forest read as one smooth green blob and shot 01
// of the zero-configuration world took 53 ms a frame with shadows on the RTX A6000 (9.0 ms with this chain). The engine
// below only collects the scatters BiomeObjects attaches (Scatter.attach calls engine.use), so the wiring is read
// without a GPU; objects-check.mjs and objects-frame-check.mjs prove the look and the frame time on one.
test('each tree, shrub and rock part gets its LOD mesh chain, per-instance tint and leaf clusters', async () => {
  const procedural = await import('@margoengine/procedural'),
    attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    species = ['broadleaf', 'birch', 'conifer', 'palm', 'acacia', 'shrub', 'tundra-shrub', 'rock'].map((mesh, i) => ({
      key: mesh,
      mesh: `procedural:${mesh}`,
      // Layer 1 is the canopy: drawn within the full radius, the rest within 300 m.
      layer: i < 5 ? 1 : 0,
    })),
    placement = { tile() {}, species, details: [], tileSize: 256 },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [-2048, -2048, 2048, 2048],
    }),
    triangles = (scatter) => scatter.geometries.map((g) => g.indices.length / 3),
    // Parts in attach order: each species' trunk (a shrub's stems) then canopy (one part for rocks), then the snags.
    parts = objects.casters;
  assert.equal(parts.length, attached.length);
  const byMesh = new Map();
  let k = 0;
  for (const s of species) {
    const n = s.key === 'rock' ? 1 : 2;
    byMesh.set(s.key, parts.slice(k, k + n));
    k += n;
  }
  const levels = (make) => [2, 1, 0].map(make);
  const tree = (kind, make) => {
    const [trunk, canopy] = byMesh.get(kind),
      meshes = levels(make);
    assert.deepEqual(
      triangles(trunk),
      meshes.map((m) => m.trunk.indices.length / 3),
      `${kind} trunk: detail 2, 1, 0 in the near, middle and far rings`,
    );
    assert.deepEqual(
      triangles(canopy),
      meshes.map((m) => m.canopy.indices.length / 3),
      `${kind} canopy: detail 2, 1, 0 in the near, middle and far rings`,
    );
    return { trunk, canopy };
  };
  // procedural:broadleaf is the grown English oak (KB-PROCEDURAL-OAKBLOB1) at pole age, the reference size the
  // reverse-J sizes scale (KB-BIOMES-BROADLEAFSIZE1): its levels, near and middle meshes and the imposter boards, the
  // canopy white over its leaf atlas with an alpha cut-out.
  const { broadleafLevels } = await import('@margoengine/procedural/broadleaves'),
    oak = broadleafLevels('english-oak', { age: 'pole' }),
    broadleaf = { trunk: byMesh.get('broadleaf')[0], canopy: byMesh.get('broadleaf')[1] };
  assert.deepEqual(
    triangles(broadleaf.trunk),
    oak.trunk.map((m) => m.indices.length / 3),
    'broadleaf trunk: the oak levels',
  );
  assert.deepEqual(
    triangles(broadleaf.canopy),
    oak.canopy.map((m) => m.indices.length / 3),
    'broadleaf canopy: the oak levels',
  );
  assert.ok(broadleaf.canopy.options.textures?.baseColor, 'the oak canopy draws its leaf atlas');
  assert.equal(
    triangles(broadleaf.canopy)[2],
    96,
    'the far ring: 16 clusters of three imposter boards, one winding each',
  );
  const birch = tree('birch', (detail) => procedural.generateBirchMesh({ detail })),
    conifer = tree('conifer', (detail) => procedural.generateTreeMesh('conifer', { detail }));
  tree('palm', (detail) => procedural.generatePalmMesh({ detail }));
  tree('acacia', (detail) => procedural.generateAcaciaMesh({ detail }));
  for (const [key, wood, leaves] of [
    ['shrub', 'generateShrubStemsMesh', 'generateShrubMesh'],
    ['tundra-shrub', 'generateTundraShrubStemsMesh', 'generateTundraShrubMesh'],
  ])
    for (const [part, make] of [wood, leaves].entries())
      assert.deepEqual(
        triangles(byMesh.get(key)[part]),
        levels((detail) => procedural[make]({ detail }).indices.length / 3),
        `${key} part ${part}`,
      );
  // The rock is subdivided finer near (film look 2026-11-28: a 180-triangle stone a metre or two from the lens showed
  // its facets along the outline): 2,880, 720 and 180 triangles in the near, middle and far rings.
  const rock = byMesh.get('rock')[0];
  assert.deepEqual(triangles(rock), [2880, 720, 180]);
  // Rings at 150, 400 and 1,000 m for canopy trees (45, 120 and 300 m for the rest), cross-faded over scatter's default
  // band (KB-BIOMES-RINGPOP1: a hard switch, lodFade 0, changed a near tree's mesh in one frame). The fade once cost
  // 1.2 to 5.6 ms a frame because every instance drew with the dither's discard; scatter now draws only the band's.
  assert.deepEqual(broadleaf.trunk.options.lod, [150, 400, 1000]);
  assert.deepEqual(rock.options.lod, [45, 120, 300]);
  for (const part of parts) assert.equal(part.options.lodFade, undefined);
  // Foliage tints and shades as leaf clusters; bark and stone vary a little and stay smooth.
  for (const part of [broadleaf.canopy, birch.canopy, conifer.canopy, byMesh.get('shrub')[1]]) {
    assert.deepEqual(part.options.variation, { hue: 0.06, value: 0.15 });
    assert.equal(part.options.clusters, 0.6);
  }
  for (const part of [broadleaf.trunk, birch.trunk, conifer.trunk, rock]) {
    assert.deepEqual(part.options.variation, { hue: 0.02, value: 0.1 });
    assert.equal(part.options.clusters, undefined);
  }
  // Thin leaves without a cut-out map ask for the light through them (2026-11-29); closed lobes, skirts, wood and stone
  // do not, and the oak's cards are left to scatter's default, on for its cut-out atlas.
  for (const key of ['shrub', 'tundra-shrub', 'palm'])
    assert.equal(byMesh.get(key)[1].options.leafTransmission, true, `${key} leaves pass sunlight`);
  for (const part of [broadleaf.canopy, birch.canopy, conifer.canopy, byMesh.get('shrub')[0], rock])
    assert.equal(part.options.leafTransmission, undefined);
  assert.ok(broadleaf.canopy.options.textures.alphaCutoff > 0);
  // The oak's far boards bake soft alpha, drawn as coverage (KB-PROCEDURAL-OAKIMPOSTER1); its cards keep the cut.
  assert.deepEqual(broadleaf.canopy.options.textures.alphaCoverage, [false, false, true]);
  // Faded as they turn edge-on, so they draw no light streaks.
  assert.equal(broadleaf.canopy.options.textures.edgeFade, true);
  // Each canopy tree its own green (the palette of the biomes look round 1, kept under the variation), each brighter
  // than its colour before that round: one leaf green (0.08, 0.2, 0.05; luma 0.162) and the needles (0.05, 0.14, 0.06;
  // luma 0.115).
  const color = (part) => [...part.options.material.data.slice(0, 3)].map((c) => +c.toFixed(4)),
    luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b,
    greens = [birch, conifer].map((t) => color(t.canopy));
  assert.deepEqual(greens, [
    [0.26, 0.36, 0.07],
    [0.04, 0.17, 0.07],
  ]);
  assert.ok(luma(greens[0]) > 0.162 && luma(greens[1]) > 0.115, `brighter: ${greens}`);
  // The oak's colour is in its atlas: the canopy material is white.
  assert.deepEqual(color(broadleaf.canopy), [1, 1, 1]);
  // The oak's leaves take their measured surface (KB-SCATTER-LEAFSKYSPEC1): the square root of the species' fitted
  // RMS slope (Bousquet 2007, 0.29), not the rough 0.85 every leaf drew before; the bark and the other trees keep it.
  const { BROADLEAF_SPECIES } = await import('@margoengine/procedural/broadleaf-species'),
    rough = (part) => +part.options.material.data[4].toFixed(4);
  assert.equal(rough(broadleaf.canopy), +Math.sqrt(BROADLEAF_SPECIES['english-oak'].surface[1]).toFixed(4));
  assert.ok(rough(broadleaf.canopy) < 0.6, `glossy cuticle: ${rough(broadleaf.canopy)}`);
  for (const part of [broadleaf.trunk, birch.canopy, conifer.canopy]) assert.equal(rough(part), 0.85);
  objects.dispose();
});

// KB-BIOMES-BROADLEAFREBAKE1: every attach baked each broadleaf again, once per placement species that used it, and a
// mature oak's far ring solve takes seconds (KB-PROCEDURAL-OAKBLOB1), so view-attach-abort's eight attaches of the
// default world passed the root-tests watchdog. One bake serves every species and attach: each bake makes a new
// textures object, so nine canopies over three attaches sharing one is the work count, and the draw data is the same as
// a fresh bake's.
test('a broadleaf is baked once for every species and attach that uses it, and draws what a fresh bake draws', async () => {
  const engine = { camera: { position: [0, 0, 0] }, use() {} },
    species = ['a', 'b', 'c'].map((key) => ({ key, mesh: 'procedural:broadleaf', layer: 1 })),
    placement = { tile() {}, species, details: [], tileSize: 256 },
    attach = () =>
      BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: [-512, -512, 512, 512] }),
    // Each species' trunk then canopy, then the snags.
    canopies = (objects) => [1, 3, 5].map((i) => objects.casters[i]);
  const first = await attach(),
    second = await attach();
  first.dispose();
  const third = await attach(),
    all = [first, second, third].flatMap(canopies);
  assert.equal(new Set(all.map((c) => c.options.textures)).size, 1, 'one bake for nine canopies over three attaches');
  const { broadleafLevels } = await import('@margoengine/procedural/broadleaves'),
    { Geometry } = await import('@margoengine/core'),
    fresh = broadleafLevels('english-oak', { age: 'pole' }),
    expected = (list) => list.map((d) => new Geometry(d.positions, d.normals, d.indices)),
    draw = (geometries) => geometries.map((g) => [[...g.vertices], [...g.indices]]);
  for (const [i, objects] of [second, third].entries()) {
    assert.deepEqual(draw(objects.casters[0].geometries), draw(expected(fresh.trunk)), `attach ${i + 2}: the trunk`);
    for (const canopy of canopies(objects))
      assert.deepEqual(draw(canopy.geometries), draw(expected(fresh.canopy)), `attach ${i + 2}: the canopy`);
  }
  assert.deepEqual(all[0].options.textures, fresh.textures, 'the same atlas, uvs, cut-out and coverage');
  assert.deepEqual(all[0].options.crownLight, fresh.crown, 'the same crown light');
  second.dispose();
  third.dispose();
  // Another key bakes its own levels: a bare (mature, leafless) oak has no canopy.
  const bare = await BiomeObjects.attach(
    engine,
    { ...placement, species: [{ key: 'bare', mesh: 'procedural:english-oak/bare', layer: 1 }] },
    {
      heightmap: () => undefined,
      bounds: [-512, -512, 512, 512],
    },
  );
  assert.equal(bare.casters[1]?.options.textures, undefined, 'the bare oak draws no leaf atlas');
  bare.dispose();
});

test('seasons tint the foliage of seasonal species only, follow seasons.set, and leave the rest as it was', async () => {
  const { BiomeWorld } = await import('../dist/index.js'),
    { presets } = await import('../dist/presets.js'),
    { BiomeSeasons } = await import('../dist/seasons.js'),
    [first, ...rest] = presets.temperate.plants,
    forest = { ...presets.temperate, plants: [{ ...first, color: { seasonal: true } }, ...rest] },
    world = await BiomeWorld.create({ size: [256, 256], biomes: [forest], height: { field: () => 1000 } }),
    seasons = BiomeSeasons.attach(world, { dayOfYear: 20 }),
    engine = { camera: { position: [0, 0, 0] }, use() {} },
    species = [
      { key: 'temperate/a', id: first.id, biome: 'temperate', mesh: 'procedural:broadleaf', layer: 1 },
      { key: 'temperate/b', id: 'not-seasonal', biome: 'temperate', mesh: 'procedural:broadleaf', layer: 1 },
    ],
    changes = new Set(),
    placement = {
      tile() {},
      species,
      details: [],
      tileSize: 256,
      world,
      onChange(listener) {
        const off = world.onChange(listener);
        changes.add(off);
        return () => {
          changes.delete(off);
          off();
        };
      },
    },
    bounds = [-128, -128, 128, 128],
    color = (part) => [...part.options.material.data.slice(0, 3)],
    near = (a, b) => a.every((c, i) => Math.abs(c - b[i]) < 1e-6),
    // The oak canopy is white over its leaf atlas (KB-PROCEDURAL-OAKBLOB1): the seasons scale it by the tinted mean leaf
    // colour over the mean, so it turns as a leaf of that colour does.
    mean = (await import('@margoengine/procedural/broadleaf-species')).BROADLEAF_SPECIES['english-oak'].leaves,
    white = [1, 1, 1],
    tint = () => {
      const r = seasons.colorAt(mean, 0, 0).map((c, k) => c / mean[k]),
        fit = Math.max(1, ...r);
      return r.map((c) => c / fit);
    },
    other = await BiomeWorld.create({ size: [256, 256], biomes: [forest], height: { field: () => 1000 } });
  await assert.rejects(
    BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds, seasons: {} }),
    TypeError,
  );
  await assert.rejects(
    BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds,
      seasons: BiomeSeasons.attach(other, { dayOfYear: 20 }),
    }),
    { name: 'TypeError', message: /placement's world/ },
  );
  other.dispose();
  const plain = await BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds }),
    tinted = await BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds, seasons });
  // [a trunk, a canopy, b trunk, b canopy, snag trunk, ...]: only the seasonal canopy moves.
  const [pa, pc, pb, pd] = plain.casters,
    [ta, tc, tb, td] = tinted.casters;
  assert.equal(plain.seasonalMaterials.length, 0);
  assert.equal(tinted.seasonalMaterials.length, 1);
  assert.ok(near(color(pc), white));
  assert.ok(near(color(tc), tint()) && !near(color(tc), white), `winter ${color(tc)}`);
  for (const [p, t] of [
    [pa, ta],
    [pb, tb],
    [pd, td],
  ])
    assert.deepEqual(color(t), color(p));
  const winter = color(tc);
  seasons.set({ dayOfYear: 200 });
  assert.ok(near(color(tc), tint()) && !near(color(tc), winter), `summer ${color(tc)}`);
  // A colder world re-tints the foliage without seasons.set.
  const summer = color(tc);
  world.update({ climate: { equatorTemperature: -5, poleTemperature: -40 } });
  assert.ok(near(color(tc), tint()) && !near(color(tc), summer), `colder ${color(tc)}`);
  const colder = color(tc);
  tinted.dispose();
  assert.equal(changes.size, 0, 'dispose removes the world listener');
  world.update({ climate: {} });
  seasons.set({ dayOfYear: 200 });
  assert.ok(!near(tint(), colder), 'the world and seasons moved on');
  assert.ok(near(color(tc), colder), 'a disposed BiomeObjects no longer follows the seasons');
  plain.dispose();
});

// KB-OWN-BIOMES3: a device restore gives the engine a new GPUDevice, and WebGPU objects are valid only with the device
// that made them (W3C WebGPU, section 3.2.1). The detail and far-forest density maps were made once and kept, so after
// a restore scatter bound the lost device's texture at binding 7 of its cull pass. Each fake object names its device.
const fakeDevice = () => {
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createTexture: (d) => ({
      device,
      format: d.format,
      usage: d.usage,
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    }),
    queue: {
      writes: 0,
      writeTexture() {
        this.writes++;
      },
    },
  };
  return device;
};

test('detail and far-forest density maps are made on the device drawing them, also after a device restore', async () => {
  const { BiomeWorld } = await import('../dist/index.js');
  const first = fakeDevice(),
    second = fakeDevice(),
    attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (plugin) => attached.push(plugin), gpu: first },
    world = await BiomeWorld.create({ size: [512, 512], workers: 0 }),
    placement = {
      tile() {},
      species: [],
      details: [{ id: 'grass', mesh: 'procedural:grass', density: 40 }],
      tileSize: 256,
    },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: world.bounds,
      far: { radius: 2500, world },
    }),
    maps = attached.filter((p) => p.options?.densityMap).map((p) => p.options.densityMap);
  assert.ok(maps.length >= 2, `a detail map and at least one far-forest kind: ${maps.length}`);
  const before = maps.map((read) => read());
  for (const t of before) assert.equal(t.device, first);
  assert.deepEqual(
    maps.map((read) => read()),
    before,
    'the same texture while the device stays',
  );
  // The restore: the engine draws with a new device.
  engine.gpu = second;
  const after = maps.map((read) => read());
  for (const t of after) assert.equal(t.device, second, 'made again on the restored device');
  for (const t of before) assert.ok(t.destroyed, "the lost device's copy is destroyed");
  // The grass detail's near layer reads its field's map (KB-BIOMES-SPARSEGRASS1): one copy, one write.
  assert.ok(second.queue.writes >= new Set(after).size, 'each new copy is filled from the CPU data');
  objects.dispose();
  for (const t of after) assert.ok(t.destroyed);
  world.dispose();
});

// The mesh registry (M8 seam, scenes plan push 13): a key in `meshes` draws its own parts in place of the procedural
// mesh of that key, so a library model (a scanned rock, a fir made by an artist) drops in by name. Before it every key
// drew a procedural mesh and an unknown key drew a shrub, so a library plant could not be drawn by a biome at all.
test('meshes draws a registry mesh by key in place of the procedural one, snags included', async () => {
  const quad = (y) => ({
      positions: [0, 0, 0, 1, 0, 0, 0, y, 0, 1, y, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2, 2, 1, 3],
    }),
    attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    species = [
      { key: 'fir', mesh: 'library:fir', layer: 1 },
      { key: 'rock', mesh: 'procedural:rock', layer: 0 },
    ],
    placement = { tile() {}, species, details: [{ id: 'grass', mesh: 'library:grass', density: 10 }], tileSize: 256 },
    meshes = {
      'library:fir': [
        { geometry: [quad(3), quad(2), quad(1)], color: [0.2, 0.15, 0.1], kind: 'bark' },
        { geometry: quad(4), color: [0.05, 0.12, 0.05], kind: 'foliage' },
      ],
      'procedural:rock': [{ geometry: quad(0.5), color: [0.3, 0.3, 0.3], kind: 'stone' }],
      'procedural:snag': [{ geometry: quad(6), color: [0.25, 0.2, 0.18], kind: 'bark' }],
      'library:grass': [{ geometry: quad(0.3), color: [0.3, 0.3, 0.1], kind: 'foliage' }],
    },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [0, 0, 512, 512],
      meshes,
    }),
    tops = (scatter) => scatter.geometries.map((g) => +(g.bounds[1] * 2).toFixed(3));
  // fir bark (three rings), fir foliage, rock and snag (the grass detail is not a caster).
  assert.equal(objects.casters.length, 4);
  const [bark, foliage, rock, snag] = objects.casters;
  assert.deepEqual(tops(bark), [3, 2, 1], 'the fir bark draws its three rings, finest first');
  assert.deepEqual(tops(foliage), [4, 4, 4], 'one mesh serves every ring');
  assert.deepEqual(tops(rock), [0.5, 0.5, 0.5], 'procedural:rock is replaced by the library rock');
  assert.deepEqual(tops(snag), [6, 6, 6], 'the snag is replaced too');
  assert.deepEqual(
    Array.from(bark.options.material.data.slice(0, 3), (v) => +v.toFixed(3)),
    [0.2, 0.15, 0.1],
    'the part colour',
  );
  assert.equal(foliage.options.clusters, 0.6, 'foliage takes the foliage look');
  assert.equal(rock.options.wind, undefined, 'stone does not sway');
  // swaying: the scatters with a wind, for TAA's velocity passes (KB-SCENES-TVTAA1).
  const swaying = objects.swaying;
  assert.ok(swaying.includes(bark) && swaying.includes(foliage), 'the fir sways');
  assert.ok(!swaying.includes(rock), 'stone does not');
  assert.ok(swaying.length > 0 && swaying.every((s) => !!s.options.wind), 'each one has a wind');
  objects.dispose();
  assert.deepEqual(objects.swaying, [], 'none after dispose');
});

test('meshes is checked before anything is built', async () => {
  const engine = { camera: { position: [0, 0, 0] }, use() {} },
    placement = { tile() {}, species: [], details: [], tileSize: 256 },
    at = (meshes) =>
      BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: [0, 0, 1, 1], meshes }),
    tri = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], indices: [0, 1, 2] };
  await assert.rejects(at([]), TypeError);
  await assert.rejects(at({ a: [] }), TypeError);
  await assert.rejects(at({ a: [{ geometry: tri, color: [0, 0, 0], kind: 'leaf' }] }), TypeError);
  await assert.rejects(at({ a: [{ geometry: tri, color: [0, 2, 0], kind: 'stone' }] }), RangeError);
  await assert.rejects(at({ a: [{ geometry: [tri, tri], color: [0, 0, 0], kind: 'stone' }] }), TypeError);
  await assert.rejects(
    at({ a: [{ geometry: { ...tri, indices: [0, 1, 3] }, color: [0, 0, 0], kind: 'stone' }] }),
    RangeError,
  );
  await assert.rejects(
    at({ a: [{ geometry: { ...tri, normals: [0, 1, 0] }, color: [0, 0, 0], kind: 'stone' }] }),
    RangeError,
  );
});

// KB-SCATTER-TEX1: a registry part with texture maps (a scanned fir's needle cards) draws them: its uvs and maps reach
// the part's ScatterTiles, and a malformed one is refused. Before, a part was one flat colour and its maps were dropped.
test('meshes parts carry their texture maps to the scatter', async () => {
  const quad = {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2, 2, 1, 3],
    },
    attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    placement = { tile() {}, species: [{ key: 'fir', mesh: 'library:fir', layer: 1 }], details: [], tileSize: 256 },
    baseColor = { width: 1, height: 1, data: new Uint8Array([40, 90, 40, 255]) },
    textures = { uvs: [0, 1, 1, 1, 0, 0, 1, 0], baseColor, alphaCutoff: 0.4 },
    meshes = { 'library:fir': [{ geometry: quad, color: [1, 1, 1], kind: 'foliage', textures }] },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [0, 0, 512, 512],
      meshes,
    });
  const [needles] = objects.casters;
  assert.equal(needles.options.textures, textures, 'the maps reach the scatter');
  objects.dispose();
  const at = (t) =>
    BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [0, 0, 512, 512],
      meshes: { 'library:fir': [{ geometry: quad, color: [1, 1, 1], kind: 'foliage', textures: t }] },
    });
  await assert.rejects(at('needles.png'), TypeError);
  await assert.rejects(at({ uvs: [0, 1], baseColor }), RangeError);
});

// Burnt and flooded plants: `states` gives each part its plant state response by key and kind, details included.
test('states hands each part its plant state response, by mesh key and kind, and is checked', async () => {
  const { PlantStates } = await import('@margoengine/scatter/states'),
    attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    map = PlantStates.create({}, { bounds: [0, 0, 512, 512], resolution: 8 }),
    trunks = map.plant({ crownBase: 100, trunkRadius: 1000 }),
    crowns = map.plant({ crownBase: 4 }),
    grass = map.plant({ stiffness: 0.02 }),
    asked = [],
    species = [
      { key: 'conifer', mesh: 'procedural:conifer', layer: 1 },
      { key: 'rock', mesh: 'procedural:rock', layer: 0 },
    ],
    placement = {
      tile() {},
      species,
      details: [{ id: 'grass', mesh: 'procedural:grass', density: 10 }],
      tileSize: 256,
    },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [0, 0, 512, 512],
      states: (key, kind) => {
        asked.push(`${key}:${kind}`);
        return key === 'procedural:grass' ? grass : kind === 'stone' ? undefined : kind === 'bark' ? trunks : crowns;
      },
    });
  const [bark, foliage, rock] = objects.casters;
  assert.equal(bark.options.states, trunks, 'the conifer trunk takes the bark response');
  assert.equal(foliage.options.states, crowns, 'its canopy the foliage response');
  assert.equal(rock.options.states, undefined, 'stone is left as it is');
  assert.ok(
    attached.some((e) => e.options?.states === grass),
    'the grass detail takes its own',
  );
  assert.ok(asked.includes('procedural:conifer:bark') && asked.includes('procedural:rock:stone'), asked.join());
  objects.dispose();
  await assert.rejects(
    BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: [0, 0, 1, 1], states: {} }),
    TypeError,
  );
  map.dispose();
});

// Scenes plan M8: the northern Rockies conifer keys draw their species meshes (@margoengine/procedural/conifers): the
// near and middle meshes and, for a live tree, the imposter cards in the far ring with the baked cut-out image; dead
// trees draw a bare stem. Before, every rockies tree was the one generic procedural:conifer.
test('conifer species keys draw their species meshes, imposters in the far ring, swaying and with their bark', async () => {
  const conifers = await import('@margoengine/procedural/conifers'),
    attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    species = [
      { key: 'fir', mesh: 'procedural:douglas-fir/pole', layer: 1 },
      { key: 'larch', mesh: 'procedural:western-larch', layer: 1 },
      { key: 'dead', mesh: 'procedural:grand-fir/burnt', layer: 1 },
    ],
    placement = { tile() {}, species, details: [], tileSize: 256 },
    objects = await BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: [0, 0, 512, 512] }),
    tris = (s) => s.geometries.map((g) => g.indices.length / 3),
    [firBark, firNeedles, larchBark, larchNeedles, deadBark, snag] = objects.casters;
  assert.equal(objects.casters.length, 6, 'two parts per live tree, one for the burnt tree, then the snags');
  const fir = conifers.coniferLevels('douglas-fir', { age: 'pole' });
  assert.deepEqual(
    tris(firNeedles),
    fir.canopy.map((g) => g.indices.length / 3),
    'near, middle and imposter cards',
  );
  assert.deepEqual(
    tris(firBark).slice(0, 2),
    fir.trunk.slice(0, 2).map((g) => g.indices.length / 3),
  );
  assert.equal(tris(firBark)[2], 1, 'the far stem is in the imposter');
  assert.equal(firNeedles.options.textures.baseColor.width, 256, 'the needles draw the baked image');
  assert.equal(firNeedles.options.textures.uvs.length, 3);
  assert.deepEqual(
    Array.from(firNeedles.options.material.data.slice(0, 3)),
    [1, 1, 1],
    'needle colour comes from the image',
  );
  assert.deepEqual(
    Array.from(firBark.options.material.data.slice(0, 3), (v) => +v.toFixed(3)),
    conifers.CONIFER_SPECIES['douglas-fir'].bark.map((v) => +v.toFixed(3)),
  );
  assert.ok(firNeedles.options.wind && firBark.options.wind, 'needles and stems take the wind');
  assert.ok(larchNeedles.options.textures && larchBark.options.wind);
  // Needles pass their genus's measured sunlight (Hovi and Rautiainen 2022), not a broad leaf's.
  assert.deepEqual(firNeedles.options.leafTransmission, conifers.CONIFER_SPECIES['douglas-fir'].transmittance);
  assert.deepEqual(larchNeedles.options.leafTransmission, conifers.CONIFER_SPECIES['western-larch'].transmittance);
  assert.equal(firBark.options.leafTransmission, undefined, 'bark passes none');
  // KB-SCATTER-CONIFERBACKLIT1: the crown's own shoots dim the beam through its sprays, from the tree's cone.
  assert.deepEqual(firNeedles.options.crownLight, fir.crown);
  assert.equal(firNeedles.options.crownLight.shape, 'cone');
  assert.equal(larchNeedles.options.crownLight.shape, 'cone');
  assert.equal(firBark.options.crownLight, undefined, 'bark takes none');
  assert.equal(deadBark.options.textures, undefined, 'a burnt tree is a bare stem');
  assert.ok(
    Array.from(deadBark.options.material.data.slice(0, 3)).every((v) => v < 0.05),
    'charred bark',
  );
  assert.ok(snag);
  objects.dispose();
});

// KB-BIOMES-SCREENLOD1: tree rings were picked by distance alone ([0.15 r, 0.4 r, r]), so a distant tree's middle
// sprays could fall under a pixel before the imposter took over. With lodPixels a tree whose foliage has detail levels
// hands each ring over by its sprays' projected width as well (scatter lodSize, its GPU test in
// packages/scatter/test/lod.browser.mjs); rocks, bare stems and snags keep distance rings.
test('with lodPixels, trees with foliage rings switch ring by their sprays projected width (lodSize); without, by distance', async () => {
  const { foliageWidth } = await import('../dist/objects.js'),
    { Geometry } = await import('@margoengine/core'),
    conifers = await import('@margoengine/procedural/conifers');
  // A strip 0.2 wide and 4 long, in 8 square-ish quads: nine tenths of its area is at least 0.2 / sqrt(1.25) wide.
  const p = [],
    n = [],
    ix = [];
  for (let i = 0; i <= 8; i++) for (const x of [0, 0.2]) p.push(x, 0, i * 0.5), n.push(0, 1, 0);
  for (let i = 0; i < 8; i++) ix.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  const strip = foliageWidth(new Geometry(new Float32Array(p), new Float32Array(n), new Uint32Array(ix)));
  assert.ok(Math.abs(strip - (0.2 * 0.5) / Math.hypot(0.2, 0.5)) < 1e-6, `strip ${strip}`);
  const make = async (options = {}) => {
    const engine = { camera: { position: [0, 0, 0] }, use() {} },
      species = [
        { key: 'fir', mesh: 'procedural:douglas-fir', layer: 1 },
        { key: 'dead', mesh: 'procedural:grand-fir/burnt', layer: 1 },
        { key: 'rock', mesh: 'procedural:rock', layer: 2 },
      ];
    return BiomeObjects.attach(
      engine,
      { tile() {}, species, details: [], tileSize: 256 },
      { heightmap: () => undefined, bounds: [0, 0, 512, 512], ...options },
    );
  };
  // KB-PROCEDURAL-CROWNGAP1: a live conifer ends its near ring where the sky between its shoots falls under a pixel,
  // lodPixels or not (past that its cut-out veils the crown); its middle ring keeps its distance (1,000 m never binds).
  const fir = conifers.coniferLevels('douglas-fir'),
    plain = await make();
  // KB-PROCEDURAL-SHOOTSCALE1: the near fronds are a size in metres, so the gap is a few millimetres (4.9 a mature
  // Douglas-fir), where it was a centimetre or more on sprays laid out in branch lengths.
  assert.ok(fir.shoot > 0.003 && fir.shoot < 0.05, `shoot ${fir.shoot}`);
  assert.deepEqual(plain.casters[0].options.lodSize, [fir.shoot, 1000], 'a conifer rings by its shoots');
  assert.deepEqual(plain.casters[1].options.lodSize, [fir.shoot, 1000]);
  assert.equal(plain.casters[0].options.lodPixels, 1);
  assert.ok(
    plain.casters.slice(2).every((c) => c.options.lodSize === undefined),
    'distance rings without lodPixels',
  );
  plain.dispose();
  const objects = await make({ lodPixels: 1 }),
    [firBark, firNeedles, deadBark, rock] = objects.casters,
    widths = fir.canopy.slice(0, 2).map((d) => foliageWidth(new Geometry(d.positions, d.normals, d.indices))),
    // The smaller of the shoots and the sprays binds each ring.
    rings = [Math.min(fir.shoot, widths[0]), Math.min(1000, widths[1])];
  assert.deepEqual(firBark.options.lodSize, rings, 'the head of the shared rings carries the ring sizes');
  assert.deepEqual(firNeedles.options.lodSize, rings);
  // KB-PROCEDURAL-SHOOTSCALE1: the near ring's fronds are a size in metres (a mature Douglas-fir's 0.62 m long, 0.43 m
  // across their base), about as wide as the middle ring's merged sprays, and its shoots bind its ring well before them.
  assert.ok(widths[0] > 0.1 && widths[1] > 0.1 && widths[1] < 1 && rings[0] < rings[1] / 10, widths.join());
  assert.equal(firBark.options.lodPixels, 1);
  assert.equal(deadBark.options.lodSize, undefined, 'a bare stem keeps distance rings');
  assert.equal(rock.options.lodSize, undefined, 'a rock keeps distance rings');
  objects.dispose();
  const two = await make({ lodPixels: 2 });
  assert.equal(two.casters[0].options.lodPixels, 2);
  two.dispose();
  await assert.rejects(make({ lodPixels: 0 }), /lodPixels/);
});

// Fauld handoff 5, root cause 1: hedges thinned to bare hedge trees past 300 m, because every species off the canopy
// layer (hedge shrubs among them) was drawn within a fixed 300 m. A countryside seen from a hill or a drone draws its
// hedge shrubs out to `nearRadius`; the default stays 300 m.
test('nearRadius draws shrubs past 300 m when asked, and the default keeps them within 300 m', async () => {
  const species = [{ key: 'hawthorn', mesh: 'procedural:shrub', layer: 2 }],
    placement = { tile() {}, species, details: [], tileSize: 256 },
    instances = new Uint8Array(8),
    // One live hawthorn record (species 0, age 0) in a tile 1,000 m from the camera.
    tile = { x: 4, z: 0, origin: [1024, 0], size: 256, count: 1, instances, species: ['hawthorn'], density: [] },
    drawn = async (options) => {
      const engine = { camera: { position: [0, 0, 0] }, use() {} },
        objects = await BiomeObjects.attach(engine, placement, {
          heightmap: () => undefined,
          bounds: [-2048, -2048, 2048, 2048],
          radius: 2500,
          ...options,
        });
      objects.add(tile, 1000);
      const [shrub] = objects.casters,
        out = { held: shrub.size, lod: shrub.options.lod };
      objects.dispose();
      return out;
    };
  assert.deepEqual(await drawn({}), { held: 0, lod: [45, 120, 300] });
  assert.deepEqual(await drawn({ nearRadius: 1500 }), { held: 1, lod: [225, 600, 1500] });
  // Never past the view's radius.
  assert.deepEqual((await drawn({ radius: 800, nearRadius: 1500 })).lod, [120, 320, 800]);
  const engine = { camera: { position: [0, 0, 0] } };
  await assert.rejects(
    BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: [0, 0, 1, 1], nearRadius: 0 }),
    RangeError,
  );
});

// KB-LOOK-MASKOCCLUDE1: SceneTargets, SSR and LightBounce take BiomeObjects as one capture model. Before it the masks
// drew the ground through the grass and the trees (they could not add the objects at all), so a shaded patch under a
// fern counted as shaded ground. Here every lit child scatter shares the hook at its first capture and draws into it;
// the GPU side (a captured plant hides the ground and is not ground) is proved by post scene-targets-scatter-browser.
test('setCapture shares the hook with every lit part and detail scatter, releases it and runs onDispose once', async () => {
  const attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (p) => attached.push(p) },
    placement = {
      tile() {},
      species: [{ key: 'shrub', mesh: 'procedural:shrub', layer: 0 }],
      details: [{ id: 'grass', mesh: 'procedural:grass', density: 40 }],
      tileSize: 256,
    },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [-512, -512, 512, 512],
    });
  const key = Symbol.for('margoengine.capture'),
    hook = { targets: [{ format: 'r8unorm' }], declarations: (code) => `// mine ${code}`, begin() {} },
    drawn = [];
  for (const bad of [undefined, {}, { declarations() {}, begin() {} }, { targets: [], begin() {} }])
    assert.throws(() => objects.setCapture(bad), TypeError);
  assert.throws(() => objects.onDispose(1), TypeError);
  // Every lit scatter the objects attached: the shrub's part and the grass.
  const lit = attached.filter((s) => s.options?.material);
  assert.ok(lit.length >= 2 && lit.some((s) => !objects.casters.includes(s)), 'a species part and a detail scatter');
  objects.draw({}, 'capture');
  for (const s of lit) assert.equal(s[key], undefined, 'no hook: no part takes one');
  const stop = objects.setCapture(hook);
  objects.draw({}, 'capture');
  for (const s of lit) {
    assert.ok(s[key], 'each part shares the hook after its first capture');
    assert.equal(s.capture.declarations('x'), '// mine x', 'and its hook forwards to the objects hook');
  }
  // A part's own draw is reached through drawCapture with the hook current.
  for (const s of lit) s.draw = (c, mode) => drawn.push(mode);
  objects.draw({}, 'capture');
  assert.equal(drawn.length, lit.length, 'every species part and the grass draw once');
  assert.ok(drawn.every((mode) => mode === 'capture'));
  stop();
  for (const s of lit) assert.equal(s[key], undefined, 'the remover gives every part its hook back');
  drawn.length = 0;
  objects.draw({}, 'capture');
  assert.equal(drawn.length, 0, 'no hook: nothing drawn');
  objects.setCapture(hook);
  objects.draw({}, 'capture');
  // A part disposed under the objects (a tile streamed out) gives its share back at the next capture.
  const grass = lit.find((s) => !objects.casters.includes(s));
  assert.ok(grass[key]);
  grass.dispose();
  objects.draw({}, 'capture');
  assert.equal(grass[key], undefined, 'a disposed part is not kept');
  let calls = 0;
  objects.onDispose(() => calls++);
  objects.onDispose(() => calls++)();
  objects.dispose();
  objects.dispose();
  assert.equal(calls, 1);
  for (const s of lit) assert.equal(s[key], undefined);
  assert.throws(() => objects.setCapture(hook), TypeError);
});

// Film look 2026-11-28 ("Above the Treeline"): a meadow's `procedural:grass` detail drew in a saturated (0.2, 0.4,
// 0.06), twice the measured green and half the blue, which read as bright cut-out cards from 5 m to 50 m. It now takes
// measured leaf green (ECOSTRESS VH350 and VH352).
test('grass details take measured leaf green', async () => {
  const attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    placement = {
      tile() {},
      species: [],
      details: [{ id: 'bunchgrass', mesh: 'procedural:grass', density: 18 }],
      tileSize: 256,
    };
  await BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: [-512, -512, 512, 512] });
  const grass = attached.at(-1);
  assert.deepEqual(
    [...grass.options.material.data.slice(0, 3)].map((v) => +v.toFixed(4)),
    [0.1617, 0.2024, 0.0917],
  );
});

// KB-BIOMES-ROCKSEED1: every procedural:rock of a biome was one stone (seed 1 for every species and record), so a talus
// field read as turned copies of a single block from 2 to 30 m. A rock species now draws eight seeded forms, each record
// the form its variant nibble picks, and the records of a tile are only split among them (none dropped or doubled).
test('a procedural:rock species draws eight seeded stones and splits its records among them', async () => {
  const procedural = await import('@margoengine/procedural'),
    { Geometry } = await import('@margoengine/core'),
    engine = { camera: { position: [0, 0, 0] }, use() {} },
    species = [{ key: 'talus', mesh: 'procedural:rock', layer: 0 }],
    placement = { tile() {}, species, details: [], tileSize: 256 },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [-2048, -2048, 2048, 2048],
    }),
    stones = objects.casters.slice(0, 8),
    outline = (scatter) => Array.from(scatter.geometries[0].vertices.slice(0, 60), (v) => v.toFixed(4)).join();
  assert.equal(objects.casters.length, 9, 'eight stone forms, then the snags');
  assert.equal(new Set(stones.map(outline)).size, 8, 'eight distinct stone meshes');
  for (const [i, stone] of stones.entries())
    for (const [ring, detail] of [2, 1, 0].entries()) {
      const d = procedural.generateRockMesh(i + 1, undefined, { detail });
      assert.deepEqual(
        stone.geometries[ring].vertices,
        new Geometry(d.positions, d.normals, d.indices).vertices,
        `form ${i} is seed ${i + 1}`,
      );
    }
  // 64 live stones in one tile with every variant 0 to 15 four times: each form holds eight, no record lost.
  const instances = new Uint8Array(64 * 8);
  for (let k = 0; k < 64; k++) {
    instances[k * 8] = k;
    instances[k * 8 + 7] = k & 15;
  }
  const tile = { x: 0, z: 0, origin: [0, 0], size: 256, count: 64, instances, species: ['talus'], density: [] },
    held = new Map(),
    sizes = () => stones.map((s) => held.get(s) ?? 0);
  for (const stone of stones) {
    const setTile = stone.setTile.bind(stone),
      removeTile = stone.removeTile.bind(stone);
    // After the call: setTile removes the tile it replaces first.
    stone.setTile = (key, origin, side, records) => (
      setTile(key, origin, side, records), held.set(stone, records.length / 8)
    );
    stone.removeTile = (key) => (held.delete(stone), removeTile(key));
  }
  objects.add(tile, 10);
  assert.deepEqual(sizes(), [8, 8, 8, 8, 8, 8, 8, 8]);
  // The stepped path (records grouped by species, as the worker sends them) splits the same way.
  for (const step of objects.steps({ ...tile, groups: [{ species: 0, dead: false, records: instances }] }, 10)) step();
  assert.deepEqual(sizes(), [8, 8, 8, 8, 8, 8, 8, 8]);
  objects.remove('0,0');
  assert.deepEqual(sizes(), [0, 0, 0, 0, 0, 0, 0, 0]);
  objects.dispose();
});

// Living grass and reed blades take the wheat leaf's measured surface (Comar et al. 2014: slope 0.46 across the veins and
// 0.18 along them), not the rough 0.85 every blade drew before; cured sedge keeps it.
test('living grass and reed blades draw at their measured surface roughness; cured sedge keeps 0.85', async () => {
  const { BiomeWorld } = await import('../dist/index.js');
  const roughness = {};
  for (const id of ['grass', 'reeds', 'sedge']) {
    const attached = [],
      engine = { camera: { position: [0, 0, 0] }, use: (plugin) => attached.push(plugin), gpu: fakeDevice() },
      world = await BiomeWorld.create({ size: [512, 512], workers: 0 }),
      placement = { tile() {}, species: [], details: [{ id, mesh: `procedural:${id}`, density: 10 }], tileSize: 256 },
      objects = await BiomeObjects.attach(engine, placement, { heightmap: () => undefined, bounds: world.bounds }),
      drawn = attached.filter((p) => p.options?.densityMap && p.options.material?.data);
    assert.ok(drawn.length >= 1, `${id}: a drawn detail`);
    roughness[id] = [...new Set(drawn.map((p) => +p.options.material.data[4].toFixed(4)))];
    objects.dispose();
  }
  const blade = +Math.sqrt(Math.sqrt((0.46 ** 2 + 0.18 ** 2) / 2)).toFixed(4);
  assert.deepEqual(roughness, { grass: [blade], reeds: [blade], sedge: [0.85] });
});

// The 1910 fires' valley drew its late-August grass as a living sward: every GrassScatter kept its 0.2 share of cured
// blades, so under fire light the grass read khaki, not straw (KB-BIOMES-GRASSCURED1). `grass.cured` reaches the field
// and its near layer, and is checked.
test('grass.cured sets the share of cured blades of the blade grass, field and near layer (KB-BIOMES-GRASSCURED1)', async () => {
  const attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    placement = {
      tile() {},
      species: [],
      details: [{ id: 'grass', mesh: 'procedural:grass', density: 10 }],
      tileSize: 256,
    },
    grassOf = () => attached.filter((e) => e.grass),
    options = { heightmap: () => undefined, bounds: [0, 0, 512, 512] };
  const living = await BiomeObjects.attach(engine, placement, options);
  assert.equal(grassOf().length, 2, 'the field and its near layer');
  for (const g of grassOf()) assert.equal(g.grass.dry, 0.2, 'without it, GrassScatter keeps its own share');
  living.dispose();
  attached.length = 0;
  const cured = await BiomeObjects.attach(engine, placement, { ...options, grass: { cured: 1 } });
  assert.equal(grassOf().length, 2);
  for (const g of grassOf()) assert.equal(g.grass.dry, 1, 'every blade cured');
  cured.dispose();
  for (const bad of [-0.1, 1.5, Number.NaN, '1'])
    await assert.rejects(BiomeObjects.attach(engine, placement, { ...options, grass: { cured: bad } }), RangeError);
});

// A field's stubble (lowlandFarmWorld's stubble biome) is a blade detail with its own clump shape: short, stiff, cured
// straw. Before, every blade detail drew GrassScatter's 0.6 m green meadow tussock, so a stubble field had no detail
// and drew as its flat ground scan (fr066). The detail's own cured share stands over the view's season-wide one.
test('a blade detail draws its own clump shape (a stubble field), its cured share over grass.cured', async () => {
  const attached = [],
    engine = { camera: { position: [0, 0, 0] }, use: (effect) => attached.push(effect) },
    stubble = { height: 0.12, width: 0.004, blades: 6, lean: 0.12, dry: 0.92 },
    placement = {
      tile() {},
      species: [],
      details: [{ id: 'stubble', mesh: 'procedural:grass', density: 40, grass: stubble }],
      tileSize: 256,
    },
    options = { heightmap: () => undefined, bounds: [0, 0, 512, 512] };
  const objects = await BiomeObjects.attach(engine, placement, { ...options, grass: { cured: 0.5 } }),
    grass = attached.filter((e) => e.grass);
  assert.equal(grass.length, 2, 'the field and its near layer');
  for (const g of grass) for (const [k, v] of Object.entries(stubble)) assert.equal(g.grass[k], v, k);
  objects.dispose();
});

// A blast's fate per object (fate, set by the view's setBlastFate): a standing tree draws as itself; a snapped one
// leaves its stump and lays its stem down the way it fell; an uprooted one lies with its root plate lifted; dead trees
// stay snags. No felled tree vanishes, on the direct path and the worker's grouped one.
test('every felled tree lies where it stood, turned the way it fell: stump and stem, or stem and root plate', async () => {
  const species = [{ key: 'oak', mesh: 'procedural:broadleaf', layer: 1 }],
    placement = { tile() {}, species, details: [], tileSize: 256 },
    instances = new Uint8Array(5 * 8),
    seen = [];
  // Oaks at x 0, 64, 128 and 192 m, scale byte 128 (scale 1), and a dead one at 224 m.
  for (let k = 0; k < 5; k++) {
    instances[k * 8 + 1] = k === 4 ? 224 : k * 64;
    instances[k * 8 + 5] = 128;
    instances[k * 8 + 6] = 7; // its own turn
  }
  instances[4 * 8 + 7] = 2 << 4; // age 2: dead
  // Standing at 0 m; snapped toward +X at 64 m; uprooted toward +Z at 128 m; snapped with no way given at 192 m.
  const fate = (x, z, key, scale) => (
      seen.push([x, z, key, scale]),
      x < 32
        ? 'standing'
        : x < 96
          ? { fate: 'broken', toward: 0 }
          : x < 160
            ? { fate: 'uprooted', toward: Math.PI / 2 }
            : 'broken'
    ),
    engine = { camera: { position: [0, 0, 0] }, use() {} },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [0, 0, 512, 512],
      fate,
    }),
    tile = { x: 0, z: 0, origin: [0, 0], size: 256, count: 5, instances, species: ['oak'], density: [] };
  // The stump is made with the fate; the oak's lying trees the first time one falls.
  assert.equal(objects.casters.length, 4);
  objects.add(tile, 10);
  // oak trunk and crown, snag, stump; the oak laid down snapped (trunk, crown) and uprooted (trunk, crown, root plate).
  assert.equal(objects.casters.length, 9);
  const [trunk, , snag, stump, stem, stemCrown, thrown, thrownCrown, plate] = objects.casters,
    held = new Map(),
    x = (r, i) => r[i * 8] | (r[i * 8 + 1] << 8);
  assert.equal(stemCrown.options.share, stem, 'the lying crown draws with its stem');
  assert.equal(thrownCrown.options.share, thrown);
  assert.equal(plate.options.share, thrown, 'the root plate draws with its stem');
  // Laid down: the stem's mesh runs along +X, low on the ground; the standing trunk stands up +Y.
  const extent = (part, a) => {
    const v = part.geometries[0].vertices;
    let lo = Infinity,
      hi = -Infinity;
    for (let i = a; i < v.length; i += 6) (lo = Math.min(lo, v[i])), (hi = Math.max(hi, v[i]));
    return hi - lo;
  };
  // Laid down: the tree's height runs along +X, and it lies low, far under its standing height.
  assert.ok(Math.abs(extent(stem, 0) - extent(trunk, 1)) < 0.05 * extent(trunk, 1), 'its height lies along +X');
  assert.ok(extent(stem, 1) < 0.6 * extent(trunk, 1), 'it lies low');
  for (const part of [trunk, snag, stump, stem, thrown]) {
    const setTile = part.setTile.bind(part),
      removeTile = part.removeTile.bind(part);
    part.setTile = (key, origin, side, records) => (
      setTile(key, origin, side, records), held.set(part, Uint8Array.from(records))
    );
    part.removeTile = (key) => (held.delete(part), removeTile(key));
  }
  const check = () => {
    const n = (part) => (held.get(part)?.length ?? 0) / 8;
    assert.deepEqual(
      [trunk, snag, stump, stem, thrown].map(n),
      [1, 1, 2, 2, 1],
      'standing, dead, stumps, stems, uprooted',
    );
    // Every felled tree has its fallen instance where it stood: none vanished.
    const stems = held.get(stem),
      lying = held.get(thrown);
    assert.deepEqual(
      [x(stems, 0), x(stems, 1)].sort((a, b) => a - b),
      [64 << 8, 192 << 8],
    );
    assert.equal(x(lying, 0), 128 << 8);
    assert.deepEqual(
      [x(held.get(stump), 0), x(held.get(stump), 1)].sort((a, b) => a - b),
      [64 << 8, 192 << 8],
    );
    // Turned the way it fell: scatter turns +X to (cos a, -sin a) by the yaw byte's angle a, so +X (toward 0) is byte 0
    // and +Z (toward pi/2) is byte 192; with no way given a stem keeps its own turn.
    const yaw = (r, at) => r[[0, 1].find((i) => x(r, i) === at << 8) * 8 + 6];
    assert.equal(yaw(stems, 64), 0);
    assert.equal(yaw(stems, 192), 7);
    assert.equal(lying[6], 192);
    const a = (lying[6] * 2 * Math.PI) / 256;
    assert.ok(Math.abs(Math.cos(a)) < 1e-9 && Math.abs(-Math.sin(a) - 1) < 1e-9, 'its +X points to +Z');
  };
  seen.length = 0;
  objects.add(tile, 10);
  check();
  assert.deepEqual(
    seen.map(([x, z, key, scale]) => [x, z, key, scale]),
    [
      [0, 0, 'oak', 1],
      [64, 0, 'oak', 1],
      [128, 0, 'oak', 1],
      [192, 0, 'oak', 1],
    ],
  );
  for (const step of objects.steps(
    { ...tile, groups: [{ species: 0, dead: false, records: instances.slice(0, 32) }] },
    10,
  ))
    step();
  check();
  objects.setFate();
  objects.add(tile, 10);
  assert.equal((held.get(trunk)?.length ?? 0) / 8, 4, 'without a fate every live tree stands');
  assert.equal(held.get(stem)?.length ?? 0, 0);
  objects.dispose();
});

// Felled trees settled by the physics (setFelled, as BiomeView.setBlastFate's settle gives them): each is its species'
// own form drawn by posed scatter tiles (its maps and cut-out leaf cards as the standing tree's), at its foot and up, and
// the tiles draw only a snapped one's stump, not its laid copy. Shadows (addCasters) take the posed trees as they come.
test('posed felled trees draw their species form with its cut-outs where they came to rest; shadows take them', async () => {
  const species = [{ key: 'oak', mesh: 'procedural:broadleaf', layer: 1 }],
    placement = { tile() {}, species, details: [], tileSize: 256 },
    instances = new Uint8Array(2 * 8);
  instances[1] = 64; // an oak at 64 m: snapped
  instances[9] = 128; // and at 128 m: uprooted
  instances[5] = instances[13] = 128;
  const fate = (x) => (x < 96 ? { fate: 'broken', toward: 0 } : { fate: 'uprooted', toward: 0 }),
    engine = { camera: { position: [0, 0, 0] }, use() {} },
    objects = await BiomeObjects.attach(engine, placement, {
      heightmap: () => undefined,
      bounds: [0, 0, 512, 512],
      fate,
    }),
    tile = { x: 0, z: 0, origin: [0, 0], size: 256, count: 2, instances, species: ['oak'], density: [] },
    // Turned a quarter about -Z: its +Y (up the stem) points along +X.
    lying = { rotation: [0, 0, -Math.SQRT1_2, Math.SQRT1_2], scale: 1, species: 'oak' },
    shadowed = new Set(),
    off = objects.addCasters((caster) => (shadowed.add(caster), () => shadowed.delete(caster))),
    { ScatterTiles } = await import('@margoengine/scatter/tiles'),
    setTile = ScatterTiles.prototype.setTile,
    set = [];
  const [trunk, crown] = objects.casters;
  assert.equal(shadowed.size, 4, 'the oak, the snag and the stump');
  ScatterTiles.prototype.setTile = function (key, origin, side, records, poses) {
    set.push({ tiles: this, key, origin, side, records: Uint8Array.from(records), poses: [...(poses ?? [])] });
    return setTile.call(this, key, origin, side, records, poses);
  };
  try {
    objects.setFelled([
      { key: '64.00,0.00', fate: 'broken', position: [64, 0.8, 0], ...lying },
      { key: '128.00,0.00', fate: 'uprooted', position: [128, 2, 0], ...lying },
    ]);
  } finally {
    ScatterTiles.prototype.setTile = setTile;
  }
  // A snapped oak (trunk, crown) and an uprooted one (trunk, crown, root plate), after the standing four.
  const [, , , stump, stem, stemCrown, thrown, thrownCrown, plate, ...more] = objects.casters;
  assert.equal(more.length, 0);
  assert.equal(shadowed.size, 9, 'the posed trees cast shadows as they come');
  for (const head of [stem, thrown]) assert.equal(head.options.posed, true);
  for (const [part, head] of [
    [stemCrown, stem],
    [thrownCrown, thrown],
    [plate, thrown],
  ]) {
    assert.equal(part.options.share, head, 'each part draws with its stem');
    assert.equal(part.options.alignToGround, 1, 'and swings to the poses as it does');
  }
  // No contact-foot tint or canopy shade: both follow the mesh's own height, not the ground's, once it is turned (the
  // root plate, flat in its standing frame, took the moss tint all over).
  for (const part of [stem, stemCrown, thrown, thrownCrown, plate])
    assert.equal(part.options.base ?? part.options.skyOcclusion, undefined);
  // The crown keeps the standing crown's maps: its base colour, its cut-out and the alpha it takes as coverage.
  assert.ok(crown.options.textures, 'the standing crown is textured');
  for (const c of [stemCrown, thrownCrown]) assert.deepStrictEqual(c.options.textures, crown.options.textures);
  // A snapped stem lacks what stands under the break (the stump): its lowest vertex drawn is at the break or above.
  const low = (part) => {
    const v = part.geometries[0].vertices,
      i = part.geometries[0].indices;
    let lo = Infinity;
    for (const k of i) lo = Math.min(lo, v[k * 6 + 1]);
    return lo;
  };
  assert.ok(low(trunk) < 0.1 && low(stem) > 0.5, `the stem starts at its break (${low(stem)} m)`);
  // Each laid at its foot (a snapped stem's 0.8 m back along its up, so its break meets the pose), +Y along +X, its
  // turn about its own stem none: the yaw byte 0.
  assert.deepEqual(
    set.map(({ tiles, key, origin, side, records, poses }) => [
      tiles,
      key,
      origin,
      side,
      records[0] | (records[1] << 8),
      records[5],
      records[6],
      poses.map((v) => Math.round(v * 1e9) / 1e9 + 0),
    ]),
    [
      [stem, 'felled:0,0', [0, 0], 256, Math.round((63.2 / 256) * 65536), 128, 0, [0.8, 1, 0, 0]],
      [thrown, 'felled:0,0', [0, 0], 256, 32768, 128, 0, [2, 1, 0, 0]],
    ],
  );
  objects.add(tile, 10);
  // The laid copies were never made (no tree fell unposed); the stump was, and holds the snapped oak.
  assert.equal(objects.casters.length, 9, 'no laid tree entries');
  assert.ok(stump);
  objects.setFelled();
  assert.equal(objects.casters.length, 4);
  assert.equal(shadowed.size, 4, 'the cleared trees leave the shadows');
  off();
  assert.equal(shadowed.size, 0);
  objects.dispose();
});

// felledTurn: scatter's yaw then swing gives back any turn, to the yaw byte's 1.4 degrees.
test('felledTurn splits a turn into the up scatter swings to and the yaw before it', () => {
  const mat = ([x, y, z, w]) => [
      [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
      [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
      [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ],
    apply = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
  // Scatter's turn: by the yaw a about +Y (+X to (cos a, -sin a)), then Rodrigues from +Y to up about (up.z, 0, -up.x).
  const scatter = (up, a, v) => {
    const t = [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)],
      s = Math.hypot(up[2], up[0]);
    if (s < 1e-9) return up[1] > 0 ? t : [t[0], -t[1], -t[2]];
    const k = [up[2] / s, 0, -up[0] / s],
      c = up[1],
      dot = k[0] * t[0] + k[2] * t[2],
      cross = [k[1] * t[2] - k[2] * t[1], k[2] * t[0] - k[0] * t[2], k[0] * t[1] - k[1] * t[0]];
    return [0, 1, 2].map((i) => t[i] * c + cross[i] * s + k[i] * dot * (1 - c));
  };
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let n = 0; n < 200; n++) {
    const q = [rnd(), rnd(), rnd(), rnd()],
      len = Math.hypot(...q),
      unit = q.map((v) => v / len),
      { up, yaw } = felledTurn(unit),
      m = mat(unit);
    assert.ok(Number.isInteger(yaw) && yaw >= 0 && yaw < 256);
    for (const v of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]) {
      const want = apply(m, v),
        got = scatter(up, (yaw * 2 * Math.PI) / 256, v);
      assert.ok(Math.hypot(...want.map((w, i) => w - got[i])) < 0.013, `turn ${n}: ${want} against ${got}`);
    }
  }
});
