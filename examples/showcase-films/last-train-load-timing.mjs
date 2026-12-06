// Last Train's chapter page load, its CPU steps timed in Node on the render machine (draft-02's chapter pages stalled
// before their first frame, 2026-12-02): the terrain grids, one near and one far ground tile's heights and layer
// weights, the forest masks, the species shares (BiomeWorld), the stand plans and openness bands, each stand's tree
// meshes, the hero search over the stands' CPU placement and the hero builds. Each step prints its time and memory.
//   node examples/showcase-films/last-train-load-timing.mjs [--library=<asset library>] [--lens=784]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { alpineGroundWeights, gridHeightField, nestedHeightField } from '@margoengine/terrain/height-grid';
import { decodePNG } from '@margoengine/decoders/png';
import { GROUND } from './last-train-ground.js';
import { FOREST_CAMERA } from './last-train-line.js';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const library = arg('library', null) ?? (await import('../../vite.config.mjs')).assetLibraryRoot();
const folder = join(library, 'alpine-railway/valley/valley-film/terrain');
const info = JSON.parse(readFileSync(join(folder, 'terrain.json'), 'utf8'));
const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
const step = async (name, fn) => {
  const t = performance.now();
  const out = await fn();
  const m = process.memoryUsage();
  console.log(
    `${new Date().toISOString().slice(11, 19)} ${name}: ${((performance.now() - t) / 1000).toFixed(2)} s (heap ${mb(m.heapUsed)}, rss ${mb(m.rss)})`,
  );
  return out;
};

const grid = (name) => {
  const g = info.grids[name],
    raw = new Uint16Array(readFileSync(join(folder, g.file)).buffer.slice(0));
  return gridHeightField({
    width: g.width,
    height: g.height,
    heights: raw,
    exaggeration: 1 / 16,
    base: 500,
    size: [(g.width - 1) * g.spacing, (g.height - 1) * g.spacing],
    origin: g.origin,
  });
};
const height = await step('terrain grids (corridor, near, mid, far)', () =>
  nestedHeightField(['corridor', 'near', 'mid', 'far'].filter((n) => info.grids[n]).map(grid)),
);
const tile = (size, texels, x0, z0) => {
  const spacing = size / texels,
    heights = new Float32Array(texels * texels);
  for (let j = 0; j < texels; j++)
    for (let i = 0; i < texels; i++) heights[j * texels + i] = height(x0 + i * spacing, z0 + j * spacing);
  return alpineGroundWeights({
    width: texels,
    height: texels,
    heights,
    spacing,
    forest: new Float32Array(texels * texels),
    ...GROUND,
  });
};
const origin = info.grids.near.origin;
await step('one near ground tile (512 m at 1024 texels: heights and layer weights)', () =>
  tile(512, 1024, origin[0] + 1536, origin[1] + 1536),
);
await step('one far ground tile (4096 m at 256 texels)', () => tile(4096, 256, origin[0], origin[1]));

const mask = (f) => {
  const png = decodePNG(new Uint8Array(readFileSync(join(folder, f.file)))),
    channels = png.data.length / (png.width * png.height);
  const density = new Uint8Array(png.width * png.height);
  for (let i = 0; i < density.length; i++) density[i] = png.data[i * channels];
  return {
    density,
    width: png.width,
    height: png.height,
    bounds: [f.origin[0], f.origin[1], f.origin[0] + f.size[0], f.origin[1] + f.size[1]],
  };
};
const near = await step('forest masks (decode)', () => (mask(info.forest.mid), mask(info.forest.near)));

const [{ BiomeWorld }, { alpsWorld }, { alpsSubalpineGraph }, stands, scatterPlace, conifers, hero] = await Promise.all(
  [
    import('@margoengine/biomes'),
    import('@margoengine/biomes/presets'),
    import('@margoengine/biomes/treeline'),
    import('@margoengine/biomes/conifer-stands'),
    import('@margoengine/scatter/place'),
    import('@margoengine/procedural/conifers'),
    import('@margoengine/procedural/conifer-hero'),
  ],
);
const shares = await step('species shares (BiomeWorld cpu, alpsStandShares)', async () => {
  const world = await BiomeWorld.create({
    height: { field: (x, z) => height(x, z) },
    origin: near.bounds.slice(0, 2),
    size: [4096, 4096],
    climate: alpsWorld.climate,
    biomes: alpsWorld.biomes,
    tileSize: 512,
    resolution: 4,
    regionResolution: 64,
    backend: 'cpu',
    workers: false,
  });
  const s = await stands.alpsStandShares(world, alpsSubalpineGraph({ seed: 46 }), near);
  world[Symbol.dispose]?.();
  return s;
});
const age = (age, share, clumps, scale) => ({ age, share, clumps, scale });
const STANDS = [
  {
    species: 'norway-spruce',
    ages: [
      age('mature', 0.55, { size: 38, cover: 0.72 }, [0.85, 1.2]),
      age('old', 0.15, { size: 70, cover: 0.45 }, [0.9, 1.15]),
      age('pole', 0.3, { size: 22, cover: 0.55 }, [0.8, 1.25]),
    ],
  },
  {
    species: 'silver-fir',
    ages: [
      age('mature', 0.7, { size: 30, cover: 0.5 }, [0.85, 1.2]),
      age('pole', 0.3, { size: 18, cover: 0.45 }, [0.7, 1.3]),
    ],
  },
  { species: 'norway-spruce-high', ages: [age('mature', 1, { size: 30, cover: 0.6 }, [0.85, 1.2])] },
  {
    species: 'european-larch',
    ages: [
      age('mature', 0.7, { size: 40, cover: 0.55 }, [0.85, 1.2]),
      age('sapling', 0.3, { size: 14, cover: 0.4 }, [0.6, 1.4]),
    ],
  },
  { species: 'swiss-stone-pine', ages: [age('mature', 1, { size: 26, cover: 0.5 }, [0.8, 1.2])] },
  { species: 'mountain-pine', ages: [age('mature', 1, { size: 12, cover: 0.6 }, [0.7, 1.3])] },
];
const cover = { data: near.density, width: near.width, height: near.height, bounds: near.bounds };
const plans = await step('stand plans and openness bands (coniferStandPlans)', () =>
  stands.coniferStandPlans(cover, shares, STANDS, { candidates: 900000 }),
);
console.log(`  ${plans.length} plans, ${plans.reduce((s, p) => s + p.count, 0)} candidates`);
const levels = [];
await step(`tree meshes of every plan (coniferLevels x ${plans.length})`, () => {
  for (const p of plans) {
    const t = performance.now(),
      l = conifers.coniferLevels(p.species, { age: p.age, seed: p.meshSeed, season: 'winter', open: p.open });
    const tris = [...l.trunk, ...l.canopy].reduce((s, g) => s + g.indices.length / 3, 0);
    console.log(
      `  ${p.species} ${p.age} open ${p.open}: ${((performance.now() - t) / 1000).toFixed(2)} s, ${tris} triangles in its rings`,
    );
    levels.push(l);
  }
});
// The lens: a path of `--lens` points (the page samples a 196 s cut every quarter second) through the forest camera.
const lensCount = Number(arg('lens', 784));
const lens = Array.from({ length: lensCount }, (_, i) => {
  const x = FOREST_CAMERA[0] + (i / lensCount) * 300,
    z = FOREST_CAMERA[2] - (i / lensCount) * 200;
  return [x, height(x, z) + 1.6, z];
});
const options = (p, l) => {
  let reach = 0;
  for (const g of [...l.trunk, ...l.canopy])
    for (let i = 0; i < g.positions.length; i += 3)
      reach = Math.max(reach, Math.hypot(g.positions[i], g.positions[i + 1], g.positions[i + 2]));
  const b = near.bounds;
  return {
    maxSlope: 44,
    sink: 0.12,
    lodFade: 4,
    wind: [0.6, 0.2, 0.2, 6.5],
    center: [(b[0] + b[2]) / 2, 0, (b[1] + b[3]) / 2],
    area: [b[2] - b[0], b[3] - b[1]],
    bounds: b,
    count: p.count,
    seed: p.scatterSeed,
    ...(p.clumps ? { clumps: p.clumps } : {}),
    scale: p.scale,
    reach,
    clearings: [
      { center: [-1302, 2116], radius: 14, falloff: 10 },
      { center: [FOREST_CAMERA[0], FOREST_CAMERA[2]], radius: 4, falloff: 6 },
    ],
    paths: [
      {
        points: [
          [-1306.68, 2118.65],
          [-1146.07, 1889.28],
        ],
        width: 20,
      },
    ],
  };
};
const found = [];
await step(`hero search (scatterPlacements within the lens's cells, heroStand) over ${plans.length} stands`, () => {
  const CELL = 16,
    cells = new Set(lens.map((q) => `${Math.floor(q[0] / CELL)},${Math.floor(q[2] / CELL)}`));
  plans.forEach((p, k) => {
    const l = levels[k],
      form = l.form,
      o = options(p, l),
      span = Math.ceil(((form.crownWidth / 2) * p.scale[1] + 2.5) / CELL);
    const within = (x, z) => {
      const gx = Math.floor(x / CELL),
        gz = Math.floor(z / CELL);
      for (let i = -span; i <= span; i++)
        for (let j = -span; j <= span; j++) if (cells.has(`${gx + i},${gz + j}`)) return true;
      return false;
    };
    const t = performance.now(),
      { transforms } = scatterPlace.scatterPlacements(o, {
        height,
        densityMap: { data: p.density, width: near.width, height: near.height },
        within,
      });
    const { heroes } = hero.heroStand(transforms, lens, {
      reach: form.crownWidth / 2,
      height: form.height,
      radius: 2.5,
      max: 12,
    });
    console.log(
      `  ${p.species} ${p.age} open ${p.open}: ${p.count} candidates, ${transforms.length / 16} placed near the lens, ${heroes.length} heroes, ${((performance.now() - t) / 1000).toFixed(2)} s`,
    );
    for (const h of heroes) if (found.length < 12) found.push({ l, h, near: lens });
  });
});
await step(`hero builds (coniferHero x ${found.length})`, () => {
  for (const { l, h, near: path } of found) {
    const t = performance.now(),
      built = hero.coniferHero(l, { focus: h.focus, radius: 2.5 });
    const tris = (built.twigs.indices.length + built.needles.reduce((s, g) => s + g.indices.length, 0)) / 3;
    console.log(
      `  ${l.form.species}: ${((performance.now() - t) / 1000).toFixed(2)} s, ${tris} triangles, ${path.length} lens points`,
    );
  }
});
console.log('load timing done');
