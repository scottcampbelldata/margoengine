// The Central Alps conifers of @margoengine/procedural/conifers, drawn by Margo for judging on real frames (AGENTS.md
// rule 9): a lineup of every species at three ages (shot 'lineup', time 0), the larch through its four seasons (time
// 1) and a hillside planted by the alps-subalpine placement graph of @margoengine/biomes/treeline (time 2): spruce
// low, larch and stone pine up to the tree line, mountain pine above it and down an avalanche gully.
import { Geometry, PbrMaterial } from '@margoengine/core';
import { evaluateGraph } from '@margoengine/biomes/graph';
import { alpsSubalpineGraph } from '@margoengine/biomes/treeline';
import { CONIFER_SPECIES, coniferLevels, coniferSeasonLeaf } from '@margoengine/procedural/conifers';
import { Scatter } from '@margoengine/scatter';
import { Sky } from '@margoengine/sky';
import { TerrainHeightmap } from '@margoengine/terrain';

const SPECIES = [
  'norway-spruce',
  'norway-spruce-high',
  'silver-fir',
  'european-larch',
  'swiss-stone-pine',
  'mountain-pine',
];
const AGES = ['pole', 'mature', 'old'];
const SEASONS = ['spring', 'summer', 'autumn', 'winter'];
const sun = [-0.42, 0.62, 0.66];
const TREELINE = 2250;

// The hillside: a south-facing slope from 1,750 to 2,650 m over 1.4 km, a spur on each side and an avalanche gully.
const HILL = { origin: [-700, 400], size: 1400 };
function hill(x, z) {
  const u = (400 - z) / 1400,
    base = 1750 + 900 * u + 60 * Math.sin(u * 7.3),
    gully = -38 * Math.exp(-(((x - 80 + 40 * u) / 45) ** 2)) * Math.min(1, u * 3),
    spurs = 55 * Math.cos((x / 700) * Math.PI) * u;
  return base + gully + spurs;
}

const geometryOf = (g) => new Geometry(g.positions, g.normals, g.indices);

function plant(engine, species, options, place) {
  const levels = coniferLevels(species, { seed: 7, ...options });
  const leaf = coniferSeasonLeaf(species, options.season);
  let reach = 0;
  for (const g of [...levels.trunk, ...levels.canopy])
    for (let i = 0; i < g.positions.length; i += 3)
      reach = Math.max(reach, Math.hypot(g.positions[i], g.positions[i + 1], g.positions[i + 2]));
  Scatter.attach(engine, levels.trunk.map(geometryOf), {
    ...place,
    reach,
    material: new PbrMaterial({ color: [...CONIFER_SPECIES[species].bark], roughness: 0.92 }),
  });
  if (levels.textures)
    Scatter.attach(engine, levels.canopy.map(geometryOf), {
      ...place,
      reach,
      material: new PbrMaterial({ color: [1, 1, 1], roughness: 0.8, doubleSided: true }),
      textures: levels.textures,
      ...(leaf.transmittance ? { leafTransmission: leaf.transmittance } : {}),
      ...(levels.crown ? { crownLight: levels.crown } : {}),
    });
  return levels.form;
}

// One tree standing at a point (a scatter of one candidate on a tiny square), its near ring out to 400 m.
const single = (x, z, y = 0) => ({
  center: [x, y, z],
  area: [0.02, 0.02],
  count: 1,
  seed: 1,
  lod: [400, 800, 2000],
  lodFade: 0,
});

function ground(engine, f, x0, z0, size, cells, color) {
  const n = cells + 1,
    p = new Float32Array(n * n * 3),
    nn = new Float32Array(n * n * 3),
    idx = new Uint32Array(cells * cells * 6),
    step = size / cells;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = x0 + i * step,
        z = z0 + j * step,
        k = (j * n + i) * 3,
        dx = (f(x + 1, z) - f(x - 1, z)) / 2,
        dz = (f(x, z + 1) - f(x, z - 1)) / 2,
        l = Math.hypot(dx, 1, dz);
      p.set([x, f(x, z), z], k);
      nn.set([-dx / l, 1 / l, -dz / l], k);
    }
  let o = 0;
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++) {
      const a = j * n + i;
      idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], o);
      o += 6;
    }
  return engine
    .createMesh()
    .setGeometry(new Geometry(p, nn, idx))
    .setMaterial(new PbrMaterial({ color, roughness: 0.95 }));
}

// The graph's fields over the hillside, as a biome tile: height (mm), slope (Q8.8 tan), curvature (1/m x 10,000) and
// the thermal tree line margin (K x 100: 0.55 K a 100 m below the tree line, 1 K warmer on a 30 degree south slope).
function hillTile(cells) {
  const res = HILL.size / cells,
    at = (name) => {
      const data = new Int32Array(cells * cells);
      for (let j = 0; j < cells; j++)
        for (let i = 0; i < cells; i++) {
          const x = HILL.origin[0] + (i + 0.5) * res,
            z = HILL.origin[1] - HILL.size + (j + 0.5) * res,
            h = hill(x, z),
            gx = (hill(x + 2, z) - hill(x - 2, z)) / 4,
            gz = (hill(x, z + 2) - hill(x, z - 2)) / 4,
            tan = Math.hypot(gx, gz),
            curv = (hill(x + 6, z) + hill(x - 6, z) + hill(x, z + 6) + hill(x, z - 6) - 4 * h) / 36,
            south = gz > 0 ? 0 : Math.min(1, -gz / Math.hypot(gx, gz) || 0),
            heat = (2 * south - 1) * Math.min(1, tan / Math.tan(Math.PI / 6));
          data[j * cells + i] =
            name === 'height'
              ? h * 1000
              : name === 'slope'
                ? Math.round(tan * 256)
                : name === 'curvature'
                  ? Math.round(curv * 10000)
                  : Math.round(((TREELINE - h) * 0.0055 + heat) * 100);
        }
      return { data };
    };
  const cache = {};
  return { x: 0, z: 0, cells, resolution: res, layer: (name) => (cache[name] ??= at(name)) };
}

export async function buildAlps(engine) {
  Sky.attach(engine, { sunDirection: sun, model: 'bruneton', turbidity: 2.2, exposure: -0.6, timeScale: 0 });
  const models = [];
  // The grounds are plain meshes, not models: film.js lights and shadows models only.
  // The lineup: a row per age, a column per species, 14 m apart, on a meadow at 1,800 m (the species' own elevations
  // set their crowns).
  models.push(ground(engine, () => 0, -90, -80, 180, 90, [0.16, 0.2, 0.09]));
  const forms = [];
  SPECIES.forEach((species, i) =>
    AGES.forEach((age, j) =>
      forms.push([species, age, plant(engine, species, { age }, single(-42 + i * 16, -j * 22))]),
    ),
  );
  // The larch's year, a mature tree in each season.
  SEASONS.forEach((season, i) => plant(engine, 'european-larch', { age: 'pole', season }, single(-30 + i * 20, 40)));
  // The hillside, planted by the alps-subalpine graph (one density map a species) over the slope's own fields.
  models.push(ground(engine, hill, HILL.origin[0], HILL.origin[1] - HILL.size, HILL.size, 280, [0.17, 0.19, 0.1]));
  const graph = alpsSubalpineGraph({ treeline: TREELINE, seed: 11, patchSize: 70 }),
    tile = hillTile(256),
    gpu = engine.gpu,
    bounds = [HILL.origin[0], HILL.origin[1] - HILL.size, HILL.origin[0] + HILL.size, HILL.origin[1]],
    terrain = TerrainHeightmap.attach(engine, hill, {
      size: [HILL.size, HILL.size],
      origin: [bounds[0], bounds[1]],
      resolution: 1024,
    });
  const STANDS = [
    ['norway-spruce', 'spruce', 'mature', 9000],
    ['norway-spruce-high', 'high-spruce', 'mature', 9000],
    ['european-larch', 'larch', 'mature', 6000],
    ['swiss-stone-pine', 'stone-pine', 'mature', 7000],
    ['mountain-pine', 'mountain-pine', 'mature', 12000],
  ];
  const counts = {};
  for (const [species, node, age, count] of STANDS) {
    const mask = evaluateGraph(graph, node, tile);
    counts[species] = mask.reduce((s, v) => s + v, 0) / 255 / mask.length;
    const texture = gpu.createTexture({
      size: [256, 256],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    gpu.queue.writeTexture({ texture }, mask, { bytesPerRow: 256 }, [256, 256]);
    plant(
      engine,
      species,
      { age },
      {
        center: [(bounds[0] + bounds[2]) / 2, 0, (bounds[1] + bounds[3]) / 2],
        area: [HILL.size, HILL.size],
        bounds,
        heightmap: () => terrain.texture,
        densityMap: () => texture,
        count,
        seed: 91 + count,
        clumps: { size: 26, cover: 0.65 },
        lod: [140, 600, 4000],
        lodFade: 4,
        scale: [0.75, 1.2],
        sink: 0.12,
        variation: { hue: 0.04, value: 0.2 },
      },
    );
  }
  const views = [
    { position: [0, 16, 58], target: [0, 9, -18], fov: 48 },
    { position: [0, 9, 82], target: [0, 6, 40], fov: 46 },
    { position: [-120, 1850, 330], target: [70, 2230, -380], fov: 50 },
  ];
  return {
    models: [],
    apply: (time) => views[Math.max(0, Math.min(views.length - 1, Math.round(time)))],
    cues: [],
    inspection: { forms, counts },
  };
}

export const alpsLook = {
  direction: [...sun, 3.0],
  exposure: 0.1,
  environment: 0.5,
  shadows: { distance: 160, resolution: 2048, normalBias: 0.05 },
};
export const alpsCamera = { position: [0, 16, 58], target: [0, 9, -18], near: 0.2, far: 30000 };
