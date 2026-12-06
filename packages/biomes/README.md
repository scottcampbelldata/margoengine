# @margoengine/biomes

## Runoff into rivers

Flowing rivers can consume the current catchment discharge. Give `BiomeView.attach` the option
`water: { rivers: 'hydrology', flow: { runoff } }` after adding a `RainfallRunoff` solver to the world,
or use `riverSources` to query that source independently. With `flow: true`, the view estimates annual
mean flow from contributing area and the local precipitation and moisture index.

```ts
import { riverSources } from '@margoengine/biomes/rivers';
import { RainfallRunoff } from '@margoengine/physics/runoff';
import { PhysicsWorld } from '@margoengine/physics/world';

const runoff = await RainfallRunoff.load();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
world.add(runoff, { nx: 2, nz: 1, dx: 10, downstream: [1, -1], rainRate: 0.0001 });
world.advance(120);
const line = Int32Array.of(5000, 5000, 15000, 5000);
const inflows = riverSources([line], x => 20 - x, (x, z) => runoff.dischargeAt(x, z), 5);
console.log(inflows);
```

For disturbance history, `flood.water.sample(period, x, z)` can read depth and velocity from the
hydraulically resolved run for that return period. Use the grid origin and metre coordinates of the flood bed.

A biome map turns a heightmap and a few climate settings into tiled layers: climate fields, biome weights and masks
that terrain, scatter and a terrain editor read. Forests, meadows, snow and sand land where the climate puts them, and
the same seed gives the same bytes on every machine. This package is optional and tree-shakable and adds 0 bytes to
core and the stage. This release has the integer foundation, climate fields, biome classification with presets, a
terrain view, editor hooks and the placement of trees, shrubs, rocks and props, drawn through scatter by the view.

## Install

Import `margoengine/biomes` from the `margoengine` package, or `@margoengine/biomes` from this package alone; the two
are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that
work today (run in a clone, or install local tarballs).

## Hello world

```ts
import { Engine } from '@margoengine/core';
import { BiomeWorld } from '@margoengine/biomes';
import { BiomeView } from '@margoengine/biomes/view';

const camera = { position: [-1700, 1500, 1300], target: [0, 300, 0], far: 20000 } as const;
const engine = await Engine.create(document.querySelector('canvas')!, { backend: 'webgpu', camera });
const world = await BiomeWorld.create(); // seed 1, a 4 km landscape centred on the origin, latitude 45
const view = await BiomeView.attach(engine, world); // terrain, ground materials, trees, grass and the sea
await view.ready; // the tiles around the camera are in at full detail
engine.start();
console.log(world.sample(0, 0).biomes, world.heightAt(0, 0)); // the biomes and the ground height at the origin
```

The [Biomes demo](../../examples/biomes/index.html) (`npm run dev:examples`, then open `/examples/biomes/`) shows the
same world with every control below: climate sliders, presets, a map of each layer, painting and the file exports. Classification is exact integer maths, so `sample`, `sampleRegion` and tiles answer within about 137,000 km of the
origin and throw a `RangeError` past it.

## The layer gallery

Every tile holds these layers, 256 x 256 cells at 1 m by default; `tile.layer(name)` returns one and `LAYERS` lists
their formats and units. What each one looks like as a map:

| Layer | As a map |
| --- | --- |
| `height`, `slope`, `aspect`, `curvature`, `tpi` | the land itself: ridges, valley floors, sunny and shaded sides, crests and hollows |
| `temperature`, `coldest`, `warmest` | cold on the peaks and in night-time cold-air pools, warm on low sunny slopes |
| `gdd5`, `season`, `treeline` | where the growing season is long enough for trees; the treeline margin crosses 0 at the tree limit |
| `rainfall` | wet on the windward side of mountains, a rain shadow behind them |
| `alpha`, `moisture`, `exposure` | dry ridges, damp hollows and stream sides, wind-blasted crests |
| `waterDistance`, `soil` | distance to the sea or a river; soil deep in hollows, thin on convex crests and steep slopes |
| `biome`, `biomeWeight` | the four strongest biomes of every cell and their shares, blended across wandering borders |

`koppen(tile)` (entry `/koppen`) adds Koppen-Geiger climate labels, and painted `paint/<biome>` and `mask/<name>`
layers sit on top of the climate. The demo draws the biome, Koppen, temperature, rainfall and soil maps side by side
with the terrain.

## Guides

| Guide | What it covers |
| --- | --- |
| [Worlds, tiles and climate](docs/worlds-and-climate.md) | `BiomeWorld.create` options, tiles and tile parts, every layer, how the climate is made, the G1 speed numbers, region fields, the reference world R16 |
| [Biomes, presets, painting and editing](docs/biomes-and-painting.md) | `defineBiome`, envelopes, Whittaker and Holdridge, multi-noise maps, the presets, painting, clearings, Koppen labels, `BiomeEditor` with undo |
| [Drawing a world as terrain](docs/terrain-view.md) | `BiomeView` options, materials, the sea and river water, trees and grass, shadows, the forest floor and far trees |
| [Trees, shrubs, rocks and props](docs/placement.md) | `BiomePlacement`: clusters, stands, the hard core, shade, sizes, exclusions, the record layout, `/stats`; `/graph`: rule graphs that shape where each species grows |
| [Workers](docs/workers.md) | tiles and objects on Web Workers, caching, what a placement reads from its neighbours |
| [Same seed, same bytes, everywhere](docs/determinism.md) | the integer toolkit (`/toolkit`) behind byte-identical output |
| [Files in and out](docs/files.md) | `/io`: heightmaps, weight maps, biome masks, layer dumps, `saveWorld` and `loadWorld` |
| [Procedural relief, hydrology and erosion](docs/relief-and-hydrology.md) | `createRelief` (coasts, islands, ria bays, river valleys, northern Rockies mountain valleys cut by stream power), `/hydrology` (flow, wetness, lakes, channels, on the CPU or a GPU world's device) and `/erosion` (integer thermal and hydraulic erosion) |
| [Seasons](docs/seasons.md) | `/seasons`: green-up, autumn, snow and wet ground for any day of the year |
| [Disturbance and ecosystem growth](docs/disturbance.md) | `/disturbance`: fire history, flood return periods and succession stages, and `BiomeView`'s `disturbance` option that shows them as burnt and flooded plants; `/ecosystem`: plants that grow, compete for light, seed and age over years |
| [Farmland](docs/farmland.md) | `/farmland`: an English lowland farm quilt of hedged fields (pasture, plough, stubble, meadow), hedge trees, lanes that end at a junction, the edge or a gate, a gate into every field, and its world, biomes and ground looks |
| [Roads and paths](docs/roads-and-paths.md) | `/splines`: polylines and smooth curves that keep objects off, paint a road surface and flatten or cut the ground; `/settlements`: villages, roads that follow the terrain, lanes or a street grid with a main street to the quay, house lots, pads and driveways |
| [Fuel, the northern Rockies conifers and southern California chaparral](docs/fuel.md) | `/fuel`: `fuelMap(world)`, a fuel model name for every corner (species and open ground name their fuel, roads clear it, slash sets it) that `FireFront` takes as its `fuel`; the `rockies` conifer presets, `rockiesWorld` and the mountain valley `rockiesValleyWorld`; the Sanriku ria bay `riaWorld` is in the relief page |

## Entries

Each is loaded only when used: the root (`BiomeWorld`, fields, classification), `/presets` (eight biomes, their worlds,
the northern Rockies conifer presets and the reference world `R16`), `/relief` (the procedural landscape; `BiomeWorld.create` loads it only for a relief
height, the default), `/digest` (canonical bytes and SHA-256, loaded by `world.digest`), `/zones` (Whittaker and
Holdridge classifiers), `/multinoise` (nearest-point classifier over axes you choose), `/koppen` (Koppen-Geiger labels), `/toolkit` (the integer helpers), `/placement` (stored
objects), `/stats` (point-pattern statistics), `/erosion` (thermal and hydraulic erosion; `BiomeWorld.create` loads it only for a relief
with `erosion`), `/valley` (northern Rockies mountain valleys cut by stream power; `BiomeWorld.create` loads it only for a relief with `mountainValley`), `/disturbance` (fire, flood and succession), `/farmland` (hedged fields, hedge trees, lanes and gates of English lowland farmland), `/settlements` (village sites, a road network that follows the terrain, lanes or a street grid, house lots, pads and driveways), `/fuel` (surface fuel models by place, for fire fronts), `/graph` (placement rule graphs), `/ecosystem` (forest growth over years), `/splines` (roads and paths; `BiomeWorld.create` loads it only for a carved
height), `/gpu` (the device kernels; loaded only for a world that
may compute on a device), `/io` (heightmap, weight and mask files, layer dumps), `/view`,
`/objects` (stored objects and detail drawn through scatter) and `/editor`. The lazily loaded ones come through the
package name, so an app holds one copy of each module.

## Sources

Repository checks separate correctness and speed. During the build phase,
`test:gpu:flythrough` and `test:gpu:objects-frame` run for
correctness; their `:speed` counterparts retain the original measured scenes
and budgets and report deferral. CPU timing tests follow the same phase. From
the repository root, inspect the named release suite without running measurements:

```sh
npm run test:speed -- --list
```

After the build phase ends, run the full suite with `MARGO_SPEED_PHASE=active`
on a quiet machine. The retained scenes and budgets stay unchanged until then.

Written clean room from public papers: Volder 1959 (CORDIC), Jarzynski and Olano 2020 (PCG hashes for GPUs), Perlin
2002 (quintic fade), Wendland 1995 (compactly supported kernels). Details in `docs/clean-room.md`.
## Sliders for erosion: `@margoengine/biomes/settings`

The entry also exports the ground-material look families of `@margoengine/biomes/view` (`BIOME_LOOKS`, `MATERIALS`,
`biomeMaterials`), so a page or `@margoengine/scenes/look-family` picks one without loading the view.

`erode` is a one-shot over a height grid, so its options are a table of rows that all rebuild: `EROSION_SETTINGS` lists `erosion.iterations`, `erosion.talus`, `erosion.thermal`, `erosion.capacity`, `erosion.incision`, `erosion.deposition`, `erosion.sea` (metres, null is no sea) and `relief.step` (a relief's grid spacing in metres) with `name`, `group`, `kind`, `default`, `min`, `max`, `step`, `unit`, `about` and `live` (false for every row: a change runs erosion again over the first heights). `erodeWithSettings(grid, values)` runs `erode` with a set of values (a name left out takes its default), `erodeReliefWithSettings(relief, values)` runs `erodeRelief`, and `erosionOptions(values)` gives the checked options. `DISTURBANCE_SETTINGS` is the same kind of table for the burnt and flooded plants of `BiomeView`'s `disturbance` option (eight rows, all `live: false`; see [disturbance](docs/disturbance.md#burnt-and-flooded-plants-in-the-view)). `EROSION_LOOKS` names five looks made only of row values: `youngHills`, `oldWornHills`, `badlands`, `riverValley` and `desertWadi`. The defaults give the bytes of a plain `erode`. An unknown name throws `TypeError`, a value outside its range (or iterations that are not a whole number) `RangeError`. The model has no rainfall or evaporation rows: every cell sheds the same water and the drainage carries it out, so `capacity`, `incision` and `deposition` are its dials.

```ts
import {erode} from '@margoengine/biomes/erosion';
import {EROSION_LOOKS, erodeWithSettings} from '@margoengine/biomes/settings';

const nx = 65, nz = 65, step = 16000;
const height = new Int32Array(nx * nz).map((_, i) => 20000 + 1800 * Math.floor(i / nx) + ((i * 2654435761) >>> 24) * 40);
const grid = {height, nx, nz, step};
const young = erodeWithSettings(grid, EROSION_LOOKS.youngHills);
const worn = erodeWithSettings(grid, {...EROSION_LOOKS.oldWornHills, 'erosion.iterations': 128});
const plain = erode(grid);
console.log(young.outflow, worn.outflow, plain.outflow);
```

## Evolve a relief through physical time

`@margoengine/biomes/landscape` samples an existing relief into the physics TerrainBed. It returns the world
timeline, the landscape solver and a snapshot function. The snapshot is an ordinary `Relief` in millimetres that
can supply the height function of a biome map or terrain build. Outside the simulated rectangle it samples the
original relief.

```js
import { evolveRelief } from '@margoengine/biomes/landscape';
import { createRelief } from '@margoengine/biomes/relief';

const relief = createRelief({ seed: 7, size: [512, 512] });
const mountain = await evolveRelief(relief, {
  step: 32,
  secondsPerSecond: 31_557_600 * 300,
  uplift: 0.0004 / 31_557_600,
  outlets: { maxX: true },
});
mountain.world.advance(60);
const evolved = mountain.snapshotRelief();
console.log(evolved.height(256_000, 256_000), mountain.landscape.budget.exported);
```

`step` defaults to 128 m and `frameRate` to 60/1. All other physical defaults come from
[`LandscapeEvolution`](../physics/README.md#landscape-evolution). The optional `forcing` options supply
registry fields and an abort signal. Take a fresh snapshot when preparing a new geological time slice.
Set `forcing: { threads: 4 }` to opt into native workers and shared world memory in Node or a
cross-origin-isolated browser worker. The default uses one thread. When the relief world is no
longer needed, remove the solver and call `mountain.landscape[Symbol.dispose]()`.
Snapshots use the existing bed triangles and preserve the relief's authored river lines and settings.

## Anchored terrain and horizon

`BiomeView` anchors both terrain and horizon rings at the starting camera's world XZ. The surface keeps its
triangulation as the camera pulls back, while plant and material streaming still follow the camera. Give
`clipmap.anchor` an explicit `[x, z]` when the shot needs another centre. Use `clipmap.anchor: 'camera'` when
the camera must travel beyond the fixed outer ring and `clipmap.levels` limits its size.

Past the world's edge, `horizon` draws far ground out to the horizon (`horizonHeights`). Each far corner continues the
mean of a stretch of the world's edge round its nearest edge texel, an eighth of its distance wide each way
(`HORIZON_SPREAD`): a valley leaving the world keeps going near the edge, and further out the edge's heights and
materials blur together instead of running outward as streaks. Over its first 500 m out the far ground takes relief
of its own, as rough as its stretch of edge (the edge heights' standard deviation 500 m either side, in octaves from
1 km to 64 m at the k^-2 spectrum of measured topography, Turcotte 1987), fading as the mountains come in, so the
ground just past the edge is never a level plain. Over that same 500 m (or the mountains' ramp, `far.blend`, where it
is further) the far ground's materials give way from the edge's mix to what the world's own ground wears at the far
corner's height and slope (`horizonWeights`, from `horizonTerrainMeans`: the world's mean weights in 64 height bands,
each split into slope bands 0.1 wide and read at the ring's texel; a band the world lacks takes its height's mean over
every slope, `horizonAltitudeMeans`), so far summits are rock where the world's summits are rock, far valleys keep the
valley floor's ground and far slopes wear the world's scree where they steepen, not one mix for kilometres.
The mountains are massifs carrying eroded ridges (a hybrid multifractal of gradient noise whose fine octaves are damped
by the slope under them), on texels of up to 32 m and a 64th of the world. `horizonEdgeMean` takes the edge's
mean of any per-texel values, such as a material map of your own:

```ts
import { horizonEdgeMean, horizonHeights } from '@margoengine/biomes/view';

const width = 65, depth = 65;
const heights = new Float32Array(width * depth).fill(100);
const far = horizonHeights({ bounds: [0, 0, 512, 512], heights, width, depth, seed: 1 });
const tone = horizonEdgeMean({ width, depth }, far, new Float32Array(width * depth).fill(0.5), 1);
console.log(far.width * far.depth === tone.length); // true
```

```ts
import { horizonAltitudeMeans } from '@margoengine/biomes/view';

const heights = Float32Array.from({ length: 100 }, (_, i) => 3000 + 10 * i);
const rockAbove3500 = Float32Array.from(heights, (h) => (h > 3500 ? 1 : 0));
const out = new Float32Array(1);
horizonAltitudeMeans(heights, rockAbove3500, 1).at(4200, out);
console.log(out[0]); // 1: a far peak higher than the world takes the world's summit ground
```

```ts
import { horizonHeights, horizonWeights } from '@margoengine/biomes/view';

// A 1 km world rising 0.4 to the east, painted all grass (layer 0 of one RGBA weight map).
const width = 65, depth = 65, bounds = [0, 0, 1024, 1024] as const;
const heights = Float32Array.from({ length: width * depth }, (_, t) => 0.4 * 16 * (t % width));
const painted = new Uint8Array(width * depth * 4);
for (let t = 0; t < width * depth; t++) painted[t * 4] = 255;
const far = horizonHeights({ bounds, heights, width, depth, seed: 1 });
const [weights] = horizonWeights({ bounds, heights, width, depth }, far, [painted], -1);
console.log(weights.length === far.width * far.depth * 4); // true: RGBA weights for every ring corner
```

## Alpine treelines

The optional `@margoengine/biomes/treeline` entry builds a placement graph with mature, young and wind-stunted
cohorts. Trees thin on exposed ground and extend higher in some sheltered hollows. The seeded patches stay in
world coordinates across tile boundaries. Set the elevation for the local mountain and give each cohort a biome and
species range wide enough to include the transition. Supply the graph as `BiomeView`'s `graph` or directly to
`BiomePlacement`.

```ts
import { alpineTreelineGraph } from '@margoengine/biomes/treeline';

const graph = alpineTreelineGraph({
  elevation: 3450,
  mature: ['fir'],
  young: ['young-fir'],
  stunted: ['krummholz'],
});
console.log(graph.outputs.krummholz); // stunted
```

The vertical transition defaults to 140 m, the shelter patch size to 160 m, and the seed to 0. The graph uses terrain
curvature and exposure as artistic proxies for shelter. The pattern draws on George P. Malanson and colleagues,
[Alpine Treeline of Western North America](https://www.fs.usda.gov/pnw/pubs/journals/pnw_2007_malanson001.pdf) (2007),
and the National Park Service's observations of krummholz at [Rocky Mountain National Park](https://www.nps.gov/romo/learn/nature/subalpine_ecosystem2.htm).

Distant trees use the same placement graph, sampled over the regional canopy cover. Set a custom tree's `canopyKind`
to `conifer`, `broadleaf`, or `palm` to select its distant silhouette. `BiomeView` gives the distant forest its drawn
terrain heights, so its roots follow the coarse triangles visible on screen. The distant materials use the average
colour of the lit foliage and shaded crown. The terrain height image uses the format and precision supported by the
device. Placement on drawn terrain triangles follows Dimitris Papavasiliou,
[Real-Time Grass (and Other Procedural Objects) on Terrain](https://jcgt.org/published/0004/01/02/) (2015).

## Central Alps subalpine forest: `alps-subalpine`

`alpsPresets['alps-subalpine']` (from `@margoengine/biomes/presets`) is the inner Alps' conifer forest up to the tree
line, drawn with the Alps conifers of `@margoengine/procedural/conifers` at their mature age: Norway spruce, its narrow
high form, European larch, Swiss stone pine and mountain pine krummholz, with alpenrose, scree and rock. `alpsWorld`
holds it under the `alpine` preset in an inner-Alpine valley (latitude 46.5, 900 mm of rain, 2,000 m of relief over a
1,000 m floor). `alpsSubalpineGraph({treeline, biome, patchSize, seed})` from `@margoengine/biomes/treeline` places its
species; pass it as the placement graph:

- by elevation, for a tree line T (default 2,250 m): spruce up to T - 300 m, the high spruce T - 700 to T - 50, larch
  T - 900 to T + 30, stone pine T - 500 to T + 80, mountain pine T - 500 to T + 350, each with a 100 m feather;
- by aspect, through the thermal tree line (Körner's margin, which the climate raises on sunny slopes by their heat
  load): no upright tree past it, larch up to 1.8 times as dense on warm ground (3 K or more of margin) and stone pine
  on cool;
- in clumps with glades between (world-anchored noise, `patchSize` default 90 m);
- avalanche tracks (28 to 55 degree concave gullies, curvature under -0.004 per metre) carry mountain pine and no
  upright tree, as does the ground from T - 50 up.

```js
import { alpsPresets, alpsWorld } from '@margoengine/biomes/presets';
import { alpsSubalpineGraph } from '@margoengine/biomes/treeline';

const graph = alpsSubalpineGraph({ treeline: 2300, seed: 7 });
console.log(Object.keys(graph.outputs).length); // 5
console.log(alpsPresets['alps-subalpine'].plants.map((p) => p.id).join(' '));
// norway-spruce norway-spruce-high european-larch swiss-stone-pine mountain-pine alpenrose
console.log(alpsWorld.biomes.length); // 2
```

The bands follow E. Ott, M. Frehner, H.-U. Frey and P. Lüscher, *Gebirgsnadelwälder* (Haupt, 1997); M. Frehner, B.
Wasser and R. Schwitter, *Nachhaltigkeit und Erfolgskontrolle im Schutzwald (NaiS)*, BAFU, 2005; F.-K. Holtmeier,
*Mountain Timberlines* (Springer, 2009); C. Körner, *Alpine Treelines* (Springer, 2012); and the European Atlas of
Forest Tree Species (2016) chapters for larch, Swiss stone pine and mountain pine (krummholz over the tree limit and in
avalanche tracks). The weights inside the bands, the densities and radii are ours.

## Conifer stands from a forest cover map: `@margoengine/biomes/conifer-stands`

`plantConiferStands(engine, { cover, height, heightmap, shares, stands, candidates, lod, season, open, seed, scatter })`
plants a forest's conifers from a measured cover map (0 to 255 a cell over `cover.bounds`): per species its density map
is the cover times its `shares` map (0 to 255 a cell), scaled so its densest cell is full; it is split by openness
(`standOpenness` and `opennessBands` of `@margoengine/procedural/conifers`) so the trees at the forest edge and round
its clearings keep their crowns down the stem; and each band is planted per age (`stands`: `{ species, ages: [{ age,
share, clumps, scale }] }`) as a pair of GPU Scatters, stems and needles, with the meshes of `coniferLevels`. It gives
`stands` (each one's `stems`, `canopy` and the `shape` a camera check reads) and `heroes(path, { radius })`: the trees a
camera path passes within `radius` metres (default 2.5) leave their stand and stand again with twigs and needles near
the lens (`coniferHero`), found from the stands' own CPU placement (`scatterPlacements` of `@margoengine/scatter/place`),
with no frame drawn. `alpsStandShares(world, graph, grid)` gives the Central Alps species' shares from
`alpsSubalpineGraph` over a `BiomeWorld`, silver fir taking up to 45 percent of the montane spruce's place on cool
slopes. `coniferStandPlans(cover, shares, stands, { candidates })` is the CPU half on its own: each scatter's species,
age, openness, density band, candidates and seeds. Last Train's forest is this, its stands moved here unchanged: on the
film's real 4 m mask the plans and all 158,621 trees' transforms are the same as before the move. Every stand is
under the per-frame contact check (`@margoengine/scatter/contact-check`): its stems stand in the drawn ground, its
canopy hangs on them (`bindScatterContacts(engine, canopy, { on: stems })`) and each hero's twig and needle meshes on
its one-instance stem (`attachToScatter`), so a frame fails where a trunk floats or a hero part leaves its stem.

```js
import { coniferStandPlans } from '@margoengine/biomes/conifer-stands';
import { scatterPlacements } from '@margoengine/scatter/place';

// A made-up forest: open ground on the west, a closed stand to the east.
const W = 64, data = new Uint8Array(W * W).map((_, k) => (k % W < 16 ? 0 : 230));
const cover = { data, width: W, height: W, bounds: [0, 0, 256, 256] };
const plans = await coniferStandPlans(cover, { 'norway-spruce': new Float64Array(W * W).fill(255) },
  [{ species: 'norway-spruce', ages: [{ age: 'mature', share: 1 }] }], { candidates: 20000 });
const edge = plans.find((p) => p.open === 1);
const trees = scatterPlacements({ count: edge.count, area: [256, 256], center: [128, 0, 128], bounds: cover.bounds,
  seed: edge.scatterSeed, scale: edge.scale }, { densityMap: { data: edge.density, width: W, height: W } });
console.log(plans.map((p) => p.open).join(' '), trees.transforms.length > 0); // 0 0.5 1 true
```

## Older or younger rockies forests: `coniferAge`

The northern Rockies presets grow pole stands, about 40 years old, the regrowth after the 1910 fires.
`coniferAge(biomes, age)` from `@margoengine/biomes/presets` returns the same biomes with every aged conifer key
(`procedural:<species>/<age>`) drawn at `'sapling'` (15 years), `'pole'` (40), `'mature'` (100) or `'old'` (250), the
ages of `coniferForm` in `@margoengine/procedural/conifers`. Placement is unchanged, so older trees close their crowns
into a full canopy. Snag, burnt and unaged keys are kept, and an unknown age throws a `RangeError`.

```js
import { coniferAge, rockiesValleyWorld } from '@margoengine/biomes/presets';

const { climate, relief } = rockiesValleyWorld;
const biomes = coniferAge(rockiesValleyWorld.biomes, 'mature'); // a valley that has not burned for a century
console.log(biomes[0].plants?.[0].mesh, climate.latitude, relief.base); // procedural:western-white-pine/mature 47.3 870
```

The ages and their sizes follow the Forest Vegetation Simulator's Inland Empire variant (Wykoff height-diameter and
Crookston crown width equations), as `@margoengine/procedural/conifers` documents.

## Octahedral imposters in the far ring: `farRing`

A grown broadleaf's far ring is crossed boards by default. With `farRing: 'imposter'` each tree form is baked once, from
its near meshes and leaf atlas, into octahedral imposters (`@margoengine/lod`, an optional peer: install it for this
option) and drawn by scatter's `ImposterTiles`, on WebGPU and the WebGL2 layer. On a grove of English oaks the imposter
sits closer to the near meshes than the boards do (RTX A6000, same camera: coverage overlap 0.885 against 0.851, mean
leaf and bark colour within 1.4 of 255 against 7.9). It takes the light the meshes take: received shadows, haze, cloud
shadows and, under `Shadows`, the sunlight through its leaves. Boards stay the default: under `Shadows` they read closer
to the meshes on a grove's sunlit half (mean luma: meshes 34.5, boards 34.9, imposters 33.6), and the imposter needs
`@margoengine/lod` installed and about 45 MB of atlas for each tree form, baked while `attach` builds the scatters. Up
close its 64 texel views are soft, so keep it to the far ring. Seasonal trees, trees with a `states` response and meshes
of your own keep their boards.

```js
import { Engine } from '@margoengine/core';
import { BiomeObjects } from '@margoengine/biomes/objects';

const engine = await Engine.create(document.querySelector('canvas'), { backend: 'webgpu' });
const heights = engine.gpu.createTexture({ size: [4, 4], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING });
const species = [{ key: 'oak', mesh: 'procedural:broadleaf', layer: 1, lod: [60, 150, 800] }];
const objects = await BiomeObjects.attach(engine, { tile() {}, species, details: [], tileSize: 256 }, {
  heightmap: () => heights,
  bounds: [-512, -512, 512, 512],
  farRing: 'imposter',
});
objects.dispose();
```

## Distant trees hand over by their sprays' size on screen: `lodPixels`

`BiomeObjects` draws each tree with detail levels (the conifer and broadleaf species keys, the generic trees, shrubs) in
three rings: near mesh, middle mesh, imposter, by distance (`[0.15, 0.4, 1] * radius`). With `lodPixels`, a ring also
ends where the tree's sprays would project under that many viewport pixels through the camera's field of view,
whichever is nearer, so no spray draws thinner than that before the next level takes over (KB-BIOMES-SCREENLOD1). The
spray width is `foliageWidth` of the near and middle foliage meshes: the area-weighted tenth percentile of each
triangle's narrowest width. Rocks and bare stems keep distance rings. Default none (distance rings). It stays opt-in
because real frames got worse with it on: the Timber Valley blowup shot, rings off then on at `lodPixels: 1`, measured
speckle 19.8 to 25.1 ppm early and 47.4 to 48.4 ppm mid (2026-11-28). A full-size fir's middle spray (0.39 m) reaches
one rendered pixel only at about 970 m on a 2160-row, 45 degree frame, past the 800 m ring, so few rings move, and the
ones that do hand over sooner to a coarser mesh.

A conifer of `@margoengine/procedural/conifers` ends its near ring by its shoots whatever `lodPixels` says: where the
sky between neighbouring shoots, `ConiferLevels.shoot` (about 1 to 1.4 cm on a pole tree, times the tree's scale),
projects under one pixel (or `lodPixels`), from the camera's pixel footprint each frame. Past that its needle cut-out
is finer than a pixel and draws the crown's gap as an even veil of partial coverage, pale and see-through, where the
middle ring's whole sprays draw it as branches with sky between (KB-PROCEDURAL-CROWNGAP1). On a 2160-row, 45 degree
frame that is 25 to 35 m for a pole tree and up to about 100 m for an old grand fir; the distance rings still apply
when nearer.

A species mesh is the reference size its plant's reverse-J `size` scales, from about a third of it to `size.max` (2.4
in a forest preset), so presets name a species at pole age (`procedural:douglas-fir/pole`), and the generic
`procedural:broadleaf` is the pole English oak, 9.9 m tall (KB-BIOMES-BROADLEAFSIZE1: a mature oak there grew a
forest's largest oaks to 45 m and ran their crowns together). `tests/tree-reference-size.test.js` checks every preset.

A broadleaf's levels are baked once per species, age and condition and shared by every placement species and every
`attach` in the page (the last 8 kept, about 5 MiB each). The geometry, textures and imposters each view draws are its
own copies, so the shared bake is never written. Before this an attach baked the oak again for each species using it, and
eight attaches of the default world took over 6 minutes (KB-BIOMES-BROADLEAFREBAKE1).

```js
import { foliageWidth } from '@margoengine/biomes/objects';
import { coniferLevels } from '@margoengine/procedural/conifers';
import { Geometry } from '@margoengine/core';

const [near, middle] = coniferLevels('douglas-fir').canopy.map((d) => new Geometry(d.positions, d.normals, d.indices));
console.log(foliageWidth(near).toFixed(2), foliageWidth(middle).toFixed(2)); // 0.27 0.39 (metres)
// BiomeObjects.attach(engine, placement, { heightmap, bounds, lodPixels: 2 }) keeps sprays at 2 px or more.
```

## Meadow grass and stones

A detail drawing `procedural:grass` (every preset's grass) takes measured leaf green, linear (0.1617, 0.2024,
0.0917): ripgut brome and wild oat leaves, ECOSTRESS Spectral Library 1.0 samples VH350 and VH352 (Meerdink, Hook,
Roberts and Abbott, Remote Sensing of Environment 230, 2019, https://doi.org/10.1016/j.rse.2019.05.015), integrated
under a 6504 K black body. For bunchgrass up close, draw a `GrassScatter` from `@margoengine/scatter/grass` over the
view's heightmap (tussocks with cured blades).

`procedural:rock` draws `generateRockMesh` at 2,880, 720 and 180 triangles in the near, middle and far rings, in
measured granite, linear (0.2709, 0.224, 0.1869) (ECOSTRESS samples Granite_H2, H3 and H5, the `granite` of
`@margoengine/materials`). Each rock species draws eight seeded stones (seeds 1 to 8: blocks, slabs, wedges, shards
and pebbles of their own proportions), every placed stone the one its record's variant picks, so a talus field holds
no turned copies of one stone; the density is the species' own.

```js
import { defineBiome } from '@margoengine/biomes';
const meadow = defineBiome({
  id: 'upper-meadow',
  climate: { height: [2900, 3500], slope: [null, 32] },
  ground: [{ material: 'grass' }],
  rocks: [{ id: 'talus', mesh: 'procedural:rock', density: 80, radius: 0.3 }],
  details: [{ id: 'bunchgrass', mesh: 'procedural:grass', density: 18, blades: true }],
});
console.log(meadow.details?.[0].mesh, meadow.rocks?.[0].mesh);
```

A blade detail's `grass` shapes its clumps with any of GrassScatter's `GrassShape` numbers (`height`, `width`,
`blades`, `lean`, `tussock`, `dry`, `dryColor` and the rest; default GrassScatter's own meadow tussock), so one biome
grows a short cured stubble and another a tall green sward. Its cured share `dry` stands over the view's
`grass.cured`. The farmland's stubble fields draw cut straw this way:

```js
import { defineBiome } from '@margoengine/biomes';
const stubble = defineBiome({
  id: 'barley-stubble',
  climate: {},
  ground: [{ material: 'soil' }],
  details: [{ id: 'straw', mesh: 'procedural:grass', density: 40, blades: true, grass: { height: 0.12, width: 0.004, lean: 0.12, dry: 0.92 } }],
});
console.log(stubble.details?.[0].grass?.height); // 0.12
```

## Objects meet the ground, and the relief shades itself

`view.setObjectGround(heightmap)` stands the view's objects and detail plants on other heights than the terrain's own
(metres, the terrain heightmap's texels; `view.setObjectGround()` puts them back): given `GroundChange.rootGround()`'s
`heightmap` (`@margoengine/terrain/ground-change`), the plants keep their roots where they grew while a crater's blanket,
a flood's mud or ash rises round them, so the ground laid over them buries them by its depth. `view.objectGround()` is
the height texture they stand on this frame.

On by default in `BiomeView`:

- A species' `sink` (metres at scale 1, more on slopes) and `alignToGround` (0-1) bed its objects into the hill.
- `contact` (default true): stones darken at the foot and, on grass, meadow, moss, needle, leaf, tundra and mud
  grounds, turn mossy there; tree and shrub bark takes soil at the foot; canopy and understory trees keep
  `exp(-0.5 x stand cover)` of the sky's light at the ground line (cover 0.5 without a `stands` rule) and all of it
  from half their height up, and their foliage keeps `exp(-1.2)` of it at the crown's axis and all of it at the outer
  tips. The procedural broadleaves (oak, beech, alder) and conifers also pass their crown to Scatter's `crownLight`, so
  with the sun behind them a leaf glows only where its line to the sun through its own crown is open
  (KB-SCATTER-LEAFBACKLIT1; a conifer's cone and measured shoots, KB-SCATTER-CONIFERBACKLIT1);
  a mesh part of your own takes one through `BiomeMeshPart.crownLight`. A tree's soil apron spreads with its crown. The terrain draws soil and contact shade around every stored trunk and stone (`view.groundContact`, a
  `TerrainGroundContact` of `@margoengine/terrain/ground-contact`). Your own meshes get an apron only when you add
  their footprints: `view.groundContact?.set('hut', [x, z, radius, 1])`.
- `groundCover` (default on with `contact`, or `{ thin, shorten, reach }`, or false): grass and ferns thin out and
  stand shorter in those soil rings, so the rings show. Live: `view.objects?.groundCover?.set({ thin: 2 })`. Grass you
  scatter yourself joins with `thinning: clearingMap(() => view.groundContact?.mask())`
  (`@margoengine/scatter/clearing-map`).
- `grass: { cured }` (0 to 1, default GrassScatter's own 0.2): the share of cured, straw-coloured blades in the blade
  grass (`procedural:grass` details). Grass cures as it dries; `herbaceousCuring(moisture)` of `/fuel` gives the share
  for a live herbaceous fuel moisture (the load transfer of Scott and Burgan 2005, RMRS-GTR-153: all living at 1.2 and
  above, half cured at 0.75, all cured at 0.3 and below), so a late-summer valley is a straw sward:
  `BiomeView.attach(engine, world, { grass: { cured: herbaceousCuring(0.3) } })`. A value outside 0 to 1 throws
  `RangeError`.
- `bindContacts` (default true): the view is under the per-frame contact check with no page code. Its drawn ground
  is the engine's contact terrain (`bindTerrainContacts` of `@margoengine/terrain/contact`, no holes) through
  `view.drawnHeightAt(x, z)`, the clipmap triangle drawn over the point (`heightmapDrawnHeightAt`). Every scatter it
  draws is bound (`bindScatterContacts` of `@margoengine/scatter/contact-check`): trunks, stones, detail plants, grass
  and far stand-ins on the ground, and each tree's other parts hung on its trunk. `false` leaves both to you, for an
  engine that already has a contact terrain (a second one throws). A view whose fate lays trees down (posed, fallen
  trees) fails the check (KB-SCATTER-POSEDCHECK1).
- A species' `color: { hue, value }` sets the jitter of its leaf and stone parts.
- A species' `lod: [near, mid, far]` (metres, ascending) sets where its objects change detail level and stop drawing,
  each capped at their draw radius; default `[0.15, 0.4, 1] * radius`.
- `relief` (default true, or `TerrainReliefLighting` settings): ridges cast on the ground behind them and gullies keep
  less sky at every distance on the world's own terrain (`view.relief`), rebaked when the engine's sun turns or the
  world's heights change. The horizon ring gets its own with the same settings (`view.horizonRelief`,
  KB-BIOMES-HORIZONRELIEF1). `false` leaves both out.

```ts
import { Engine } from '@margoengine/core';
import { BiomeWorld, defineBiome } from '@margoengine/biomes';
import { BiomeView } from '@margoengine/biomes/view';
const fell = defineBiome({
  id: 'fell',
  climate: {},
  ground: [{ material: 'grass' }],
  rocks: [{ id: 'talus', mesh: 'procedural:rock', density: 80, radius: 0.4, sink: 0.12, alignToGround: 0.65 }],
});
const engine = await Engine.create(document.querySelector('canvas')!, { backend: 'webgpu' });
const world = await BiomeWorld.create({ size: [512, 512], biomes: [fell] });
const view = await BiomeView.attach(engine, world, { contact: true, relief: { softness: 1 } });
view.groundContact?.set('cairn', [12, -4, 0.7, 1]);
console.log(view.drawnHeightAt(0, 0)); // undefined until the first frame is drawn, then the ground drawn there
engine.start();
```

## Look families for the ground: `@margoengine/biomes/view`

`BIOME_LOOKS` holds the ground-material look families: `natural` keeps every material, `animatedFeature` draws the ground as broad
soft colour fields. The roadmap gives no biome values, so they come from its aims for the animated look (larger colour masses, lower
fine-detail contrast, more macro variation, saturation up 10 to 15 percent): saturation 1.12 about each colour's Rec. 709 luma, the
generated fine detail at 0.6 and its relief at 0.8 of each material's, and the large-scale light and dark at 1.4 times (each kept in 0 to
1). `biomeMaterials(look)` returns the whole `MATERIALS` table with the family applied, for `BiomeView.attach(engine, world, {materials})`;
pass your own table as the second argument, or your own multipliers as the first.

The snow material's relief (`bump` 0.09) stands 8 to 9 mm root mean square at its 4 m repeat, inside the 0.5 to 9.2 mm
measured on snow surfaces with a laser profiler at wavelengths of 4 to 50 cm (P. Lacroix, B. Legrésy, K. Langley,
S. E. Hamran, J. Kohler, S. Roques, F. Rémy and M. Dechambre, "In situ measurements of snow surface roughness using a
laser profiler", Journal of Glaciology 54(187), 753-762, 2008, https://doi.org/10.3189/002214308786570863). A larger
`bump` in your own table draws rougher snow.

`firn` is a summer snowfield's old, wet, dusty snow: visible reflectance 0.7 against fresh snow's 0.95 (aged wet snow
and firn reflect about 0.5 over the whole solar spectrum, Brock, Willis and Sharp 2000; grain growth darkens mainly the
near infrared, Wiscombe and Warren 1980; dust lowers and warms the visible, Warren and Wiscombe 1980, Painter et al.
2007). It counts as mineral ground, so seasonal tints leave it alone. Lay it where snow lasts into summer: high, on
gentler slopes and in hollows.

```js
import { defineBiome } from '@margoengine/biomes';

const tundra = defineBiome({
  id: 'summit-tundra',
  climate: { height: [3600, null] },
  ground: [
    { material: 'tundra' },
    { material: 'firn', height: [3750, null], slope: [null, 34], curvature: [null, -0.002], weight: 2 },
  ],
});
console.log(tundra.ground[1].material); // firn
```

Two ground rules place it the way real July snow lies. `exposure` (0..1, Winstral's Sx wind exposure, 0.5 on flat
ground) is low in the lee of ridges, where drifts build. `shelter` (0..1) is the mean of three terms that are each 0.5
on flat open ground: facing away from the sun (1 on slopes of 30 degrees or more turned from the warmest aspect, SW in
the northern hemisphere; McCune and Keon 2002's heat load), the lee (1 - exposure; Winstral, Elder and Davis 2002) and
hollows (1 at a curvature of -0.02 per m). Late snow depth follows northness, Sx and curvature most closely after
elevation (Grunewald et al. 2013, https://doi.org/10.5194/hess-17-3005-2013; Revuelto et al. 2014,
https://doi.org/10.5194/tc-8-1989-2014). A north face of 30 degrees or more on open ground scores 0.62, a south face
0.38. The view reads both rules on the 1 m tiles and on the far overview (which has no curvature: 0.5 there).

```js
import { defineBiome } from '@margoengine/biomes';

const summit = defineBiome({
  id: 'summit-scree',
  climate: { height: [3600, null] },
  ground: [
    { material: 'scree' },
    { material: 'firn', height: [3700, null], shelter: [0.56, null] },
  ],
});
console.log(summit.ground[1].shelter); // [ 0.56, null ]
```

```js
import { biomeMaterials } from '@margoengine/biomes/view';

const materials = biomeMaterials('animatedFeature');
console.log(materials.grass.detail < 0.4, materials.rock.macro > 0.5); // true true
```

A material can draw a photographed ground texture (a CC0 scan such as Poly Haven's `leafy_grass`, decoded to RGBA8)
in place of the generated detail: `image` (square, a power of two from 64 to 4,096 texels) and `repeat` (metres one
repeat covers, default 4). Its pattern is kept and its mean brought to `color`, so one scan gives a summer or a winter
field; the view's layers are drawn at 1,024 texels a side when any material has an image. `materialPixels(key, look, size)`
gives the texture and its mips.

```js
import { materialPixels } from '@margoengine/biomes/view';

const side = 64,
  data = new Uint8Array(side * side * 4).fill(128); // decode a real scan here (createImageBitmap, getImageData)
const levels = materialPixels('winter-pasture', { color: [0.31, 0.37, 0.2], image: { width: side, height: side, data }, repeat: 3 }, 1024);
console.log(levels.length, levels[0][1]); // 11 94
```

`patches` draws ground materials that share a texel as patches with crisp edges rather than their average (the
terrain's `patches`; see `@margoengine/terrain`): with a ground of rock, gravel and turf by slope, a mountainside reads
as outcrops, scree and turf islands from a kilometre off instead of one grey-brown felt. `size` is the patch cell in
metres (default 14), `contrast` 0 to 1 (default 0.6). Left out, the ground blends as painted.

```js
import { BiomeWorld } from '@margoengine/biomes';
import { BiomeView } from '@margoengine/biomes/view';
import { Engine } from '@margoengine/core';

const engine = await Engine.create(document.querySelector('canvas')!);
const world = await BiomeWorld.create({ seed: 7, size: [1024, 1024], workers: false });
const view = await BiomeView.attach(engine, world, { patches: { size: 18, contrast: 0.7 } });
await view.ready;
```

`rock` draws bare rock with structure at 10 to 100 m (the terrain's `rock`, on the world and the horizon ring): ledges,
jointed blocks and buttresses, and over the world gullies carved along the drainage with talus fans and streams below
the walls. At attach the view routes the world's region grid with multiple flow (`hydrologyOf(world, { multiple: true
})`, about 0.2 s for a 513 x 513 grid) and `drainageStructure` turns it into the terrain's structure texture: R the log
of each cell's catchment between 800 and 60,000 square metres, G the rock that walls steeper than 40 degrees shed down
their D8 paths and that settles under 34 degrees, half of it every 90 m (Statham 1976, "A scree slope rockfall model").
`debris` names the material that benches, gully floors and fans take; `drainage: false` leaves gullies and fans out, or
`drainage` sets `drainageStructure`'s `area`, `wall`, `repose` and `travel`. `patches` takes `warp` and `terraces` too.

```js
import { BiomeWorld } from '@margoengine/biomes';
import { BiomeView } from '@margoengine/biomes/view';
import { Engine } from '@margoengine/core';

const engine = await Engine.create(document.querySelector('canvas')!);
const world = await BiomeWorld.create({ seed: 7, size: [1024, 1024], workers: false });
const view = await BiomeView.attach(engine, world, {
  patches: { size: 18, contrast: 0.6, warp: 0.6 },
  rock: { strata: 10, facets: 18, gullies: 6 },
});
await view.ready;
```

`drainageStructure(hydrology, options)` (entry `@margoengine/biomes/hydrology`) returns those `rgba8unorm` texels for
any height grid, the same bytes for the same grid:

```js
import { BiomeWorld } from '@margoengine/biomes';
import { drainageStructure, hydrologyOf } from '@margoengine/biomes/hydrology';

const world = await BiomeWorld.create({ seed: 7, size: [1024, 1024], workers: false });
const { width, depth, texels } = drainageStructure(hydrologyOf(world, { multiple: true }), { repose: 33 });
console.log(width, depth, texels.length === width * depth * 4); // 65 65 true
```

The view's water is the sea of `SEA` where an edge of the world stands at or below sea level: two ocean swell trains,
out to the horizon. On a landlocked world, or when `water` gives a `wind`, it raises the waves of a wind instead (a
light air of 2 m/s over 100 m by default) and stops at the world's edge, so `applyWaterSettings(view.water, ...)` and a
water look apply to it.

## Wet ground and plants after a flood: `BiomeView`'s `wetness`

`BiomeView.attach(engine, world, { wetness: { record, velocity, origin, size } })` draws the biome wet where a flood has
been, from its wetting record (`Flood.wetTexture` of `@margoengine/water/flood`: red the deepest depth, green the seconds
since the cell was last wet, blue 1 once it has been wet). The ground takes `WetGround` of
`@margoengine/terrain/wet-ground` (darker and glossier, `view.wetGround`, its `setLook` live) and the plants a
`PlantStates` map of `@margoengine/scatter/states` over the record (`view.plantStates`, a cell every 2 m, at most 1,024 a
side): below the high-water mark they are mud coated with a stain line above it, and with `velocity`
(`Flood.velocityTexture`) they lie flattened downstream where the current was strong. Ground and plants dry over the same
`dryTime` (default 10,800 s); `darkening` and `gloss` are WetGround's. With `disturbance` too, the history's map over the
world takes the flood. Both entries load with import() only when `wetness` is given.

```ts
import { Engine } from '@margoengine/core';
import { BiomeWorld } from '@margoengine/biomes';
import { BiomeView } from '@margoengine/biomes/view';
import { TerrainHeightmap } from '@margoengine/terrain';
import { Water } from '@margoengine/water';
import { Flood } from '@margoengine/water/flood';

const engine = await Engine.create(document.querySelector('canvas')!);
const world = await BiomeWorld.create();
// The flood runs over a 512 m square of the world's ground, the sea coming in from its east side.
const origin: [number, number] = [-256, -256],
  size: [number, number] = [512, 512];
const heightmap = TerrainHeightmap.attach(engine, (x, z) => world.heightAt(x, z), { size, origin, resolution: 256 });
const water = Water.attach(engine, { height: 0, terrain: { heightmap: () => heightmap.texture, origin, size } });
const flood = Flood.attach(engine, { surface: water, boundary: { east: 'sea' } });
flood.tsunami({ height: 5, period: 300 });
const view = await BiomeView.attach(engine, world, {
  water: false,
  wetness: { record: () => flood.wetTexture, velocity: () => flood.velocityTexture, origin, size, dryTime: 3600 },
});
await view.ready;
console.log(view.wetGround !== undefined, view.plantStates !== undefined); // true true
engine.start();
```

Measured on WebGPU and the WebGL2 layer (`tests/wetness-check.mjs`): with the west half of the default world 2 m under
water just now, the west half draws at 0.62 of its dry luma with the ground wet and the plants clean, and 2.6% darker
again with the plants mud coated; the never-wet east half is within 0.3% of the view without a record.

## Trees a blast fells: `setBlastFate`

`view.setBlastFate((x, z, species, scale) => fate)` sorts each placed tree by what a blast left of it. A tree marked
`'broken'` leaves its stump and lays its stem down. One marked `'uprooted'` lies whole with its root plate lifted at
its foot. `'standing'` draws as before. No felled tree vanishes. Return `{ fate, toward }` to say which way it fell
(radians from +X toward +Z, such as the ground load's wind direction, words 5 and 6); without it a felled tree falls at
its own turn. The pieces are procedural (`generateStumpMesh`, `generateFallenStemMesh`, `generateWindthrowMesh` of
`@margoengine/procedural`) and are made the first time a fate is set. An uprooted tree's plate is `rootPlateSize(dbh, soil)`
from the stem's diameter at breast height. That is Štofko 2010's fits for 133 windthrown Norway spruce: a plate
208.291 + 5.016 dbh cm across, 31 cm deep in waterlogged soil and 122 cm in well drained at their mean stems. The soil
is `setBlastFate(fate, { soil })`, default well drained. No broadleaf fit was found. Its colour is wet soil:

```ts
import { rootPlateSize } from '@margoengine/biomes/view';

const oak = rootPlateSize(0.54, 'waterlogged');
console.log(oak.radius.toFixed(2), oak.thickness.toFixed(2)); // 2.40 0.36
```

 Calling it again or with no argument redraws
every tile. `blastFate(strength, q, scale)` gives that answer from a blast's peak dynamic
pressure `q` in Pa, such as word 1 of a cell from `groundLoad` in `@margoengine/physics/explosive`.

The model is the forest wind-risk turning-moment method (Hale et al. 2015). The wind moment is 1.136 × 111.7 dbh² h u²,
with u² = 2q / 1.2226. It is set against the stem's breaking moment, (π/32) MOR f_knot dbh³ with f_knot 0.9 by default,
and, where measured, the root plate's anchorage. The tree falls by whichever comes first; `criticalBlast(strength, scale)`
gives that pressure and how it falls. `BLAST_TREES` holds the two species with open data:

- `oak` (Quercus robur): green MOR 61.6 MPa (Nop et al. 2024). No anchorage was found, so oak only breaks.
- `ash` (Fraxinus excelsior): green MOR 64.5 MPa, derived from 103.6 MPa at 12 % moisture by the Wood Handbook's white
  ash green-to-dry ratio. Its anchorage is from Detter et al. 2023's 48 winched ash.

A species passed as `undefined` stands.

```ts
import { BLAST_TREES, blastFate, criticalBlast } from '@margoengine/biomes/view';

const oak = criticalBlast(BLAST_TREES.oak),
  ash = criticalBlast(BLAST_TREES.ash);
console.log(Math.round(oak.pressure), oak.fate, Math.round(ash.pressure), ash.fate); // 745 broken 145 uprooted
console.log(blastFate(BLAST_TREES.oak, 800), blastFate(BLAST_TREES.oak, 700), blastFate(undefined, 1e5)); // broken standing standing
```

The peak pressure is taken as steady, so the fate is an upper bound for a pulse shorter than the tree's sway. The full
sources and limits are in `src/blast-damage.ts` and docs/limits.md.

## Felled trees fall by physics: `@margoengine/biomes/felled`

`settleFelled(trees, height, options)` drops felled trees through the 3D physics (`@margoengine/physics`) to where they
come to rest, and returns each one's pose. Each tree is a rigid stem with its main limbs (four leaning out, the leader
up). A snapped stem starts a degree over on its 0.8 m stump. An uprooted tree turns on its root plate's hinge at the
plate's leeward edge, from just past its balance.

- **The push:** the blast's drag beyond what the tree resisted, `excessImpulse(impulse, peak, critical)`. That is
  impulse (1 - critical / peak)^2 for a pulse falling from its peak. It is applied as the drag's impulse on the crown
  at its centre of pressure (0.6 of its height), giving the wind risk model's turning moment per pascal about the
  foot.
- **The landing:** a height field of the ground under it, out as far as the blast can throw it (its ballistic
  range, the cells coarser as the patch grows), and the trees beside it. A thrown tree falls for its whole flight.
- **Limbs:** a limb snaps where what it strikes bends it past (pi / 32) MOR d^3, the green wood's breaking moment, the
  same law the stem broke by (`limbBreakingMoment`). Limbs that strike nothing hold.
- **Rest:** trees whose reach overlaps settle together; others settle apart, so the result does not depend on the
  order the trees come in. Deterministic.

Each pose gives the stem's foot and turn, each limb's, whether it came to rest, the deepest it pressed into anything,
and what it rests on. `BiomeView.setBlastFate(fate, { settle: { bounds, height } })` settles every tree the fate fells
in the bounds, the fate giving each one's `settle` (height, dbh, MOR, impulse). The view draws them where they came to
rest (`BiomeObjects.setFelled`), baked once. Give `settle.baked` (`view.felled` from an earlier settle) and only
the trees it lacks are dropped at load (`view.felledUnbaked` counts them). A posed tree draws its species' own form
as a standing one does (scatter's `posed` tiles): its maps, cut-out leaf and twig cards, rings and shadows, at its foot
and turned as it lies, a snapped stem from its break, an uprooted one with its root plate. It does not sway.
`objects.addCasters((caster) => shadows.add(caster))` gives a `Shadows` every caster, the ones a fate or a settle
makes later too (the view's `shadows` option does this):

```ts
import { excessImpulse, settleFelled } from '@margoengine/biomes/felled';

const [oak] = await settleFelled(
  [{ id: 'oak', base: [0, 0], fate: 'broken', toward: 0, height: 19, dbh: 0.54, mor: 61.6e6, impulse: excessImpulse(300, 1200, 745) }],
  () => 0,
);
console.log(oak.resting, oak.restsOn.includes('ground'), oak.penetration < 1e-3); // true true true
```

## Larger erosion grids in Rust/Wasm

The optional `@margoengine/biomes/erosion-wasm` entry supports up to 4,194,304
cells (2048 x 2048). It preserves the ordered integer thermal, hydraulic, lake
and drainage passes of `biomes/erosion`, with a zero-byte output difference.
It runs on the CPU without a graphics device, including WebGL2 applications.
The existing synchronous JS entry keeps its 2,097,152-cell cap. This is a Wasm
route, not a WebGPU erosion compute pass.

```js
import { createErosionKernel } from '@margoengine/biomes/erosion-wasm';

using kernel = await createErosionKernel();
const height = Int32Array.from({ length: 64 * 64 }, (_, i) => (i % 64) * 1000);
const result = kernel.erode({ height, nx: 64, nz: 64, step: 16000 });
console.log(result.height[0], result.outflow, result.memoryBytes);
```

`createErosionKernel({signal})` loads only `erosion.wasm`, beside the installed
entry. Serve that asset and allow Wasm SIMD in the browser's CSP. The loader
rejects with a coded error and help link if it cannot load. `erode` accepts all
the existing erosion options and defaults (32 rounds), plus `signal`, checked
before synchronous work. Run in your own worker to interrupt a call in flight.
Dispose the kernel to release its memory; every returned array is a fresh owned
copy and stays valid after another call or disposal. Input heights are unchanged.

The full real-DEM correctness command is
`node packages/biomes/tests/erosion-dem.mjs`, after the package build, under a
20-minute process limit. Add `--download` the first time: without it nothing is
fetched, and a missing tile fails the check, which names it. It recreates 64 pinned Mapzen Terrarium tiles from
USGS data without resampling and checks the default 32-round output against
the independent ordered JS reference hashes. Fixture URLs, attribution, hashes
and the small real-data unit-test crop are in `tests/fixtures/erosion-dem*.json`.
Kernel array reuse removes 10 bytes per cell, but Wasm input and output copies
cost 21 extra bytes per cell. `memoryBytes` reports actual linear-memory high
water; it excludes the caller's 4-byte-per-cell input and 17-byte-per-cell output.
`vectorBlocks` counts four-cell SIMD difference blocks. These are work and memory
figures; elapsed speed proof is deferred to the quiet speed phase. Build the
committed module with `npm run build:erosion --workspace @margoengine/biomes`.

Production-browser proof (from the repository root): build the package, then run
`node --test --test-timeout=120000 packages/biomes/tests/erosion-bundle.test.js`
to prepare and validate a real Vite consumer. Run
`node packages/biomes/tests/erosion-browser.mjs` afterward.
The same preparation runs with the package CPU tests. The browser proof checks
lazy asset loading, exact served Wasm bytes and every real-crop field on WebGPU
and WebGL2 pages; it makes no GPU erosion or elapsed-speed claim.

## A live forest on the physics clock

Use `@margoengine/biomes/forest` for competition, recruitment, canopy turnover and permanent wind-shaped growth.
The world keeps each tree's birth identity and replayable annual exposure. The older `/ecosystem` entry runs the same
crown model offline.

```ts
import { ForestEcosystemSolver, forestOrientation } from '@margoengine/biomes/forest';
import { PhysicsWorld } from '@margoengine/physics/world';

const forest = await ForestEcosystemSolver.load();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(forest, {
  bounds: [0, 0, 20, 20],
  cells: [2, 2],
  species: [{ id: 'fir', radius: 3, canopyFuel: 0.8, rootCohesion: 1200 }],
  plants: [{ species: 'fir', x: 5, z: 5, radius: 1.5 }],
  wind: {
    medium: 'air',
    cell: [0, 0, 0],
    sample: () => ({ velocity: [12, 0, 0], density: 1.2, temperature: 278 }),
  },
});
world.advance(60);
const tree = forest.trees()[0];
if (tree) {
  const rotation = forestOrientation(tree);
  console.log(tree.id, tree.radius, rotation);
}
```

Pass the X/Y/Z/W rotation to `mesh.setQuaternion()` for a mesh rooted at local zero with its trunk along +Y.
Use any pure `Wind` source, including a terrain-dependent boundary-layer field. The retained growth axis
adds permanent lean, while `@margoengine/physics/vegetation` handles elastic sway.

Enable `flooding` in `ForestEcosystemSolver.load()` to consume the matching shallow-water grid. Supply
`erosionField: landscape.incisionField` to consume gross soil loss. Give `LandscapeEvolution.load()` the
forest's `rootCohesionField` for feedback. These grids must share dimensions, extent and origin cell. Enable
`exposure` and publish one `[burn severity, fuel moisture]` pair per cell when you have a weather/fire producer.
The forest publishes cell-centred crown cover, root cohesion in Pa, live canopy fuel in kg/m², and moisture in
kg/kg dry fuel. Fuel and root strength require site/species measurements and default to zero.
Published fields follow the signed world origin. Borrowed grids are checked in their owning memory.
A failed sample or annual transition preserves the earlier exposure, stand and published fields.

Set `threads` to 2 or 4 in `ForestEcosystemSolver.load()` for a shared world and Node or an isolated browser worker.
The default is one participant. `forest.readNativeWork()` returns tree queries, candidate visits and overlap
counts for the most recent successful annual transition. Dispose the solver after the last use of its world.

## Live plant growth and morphogenesis

`@margoengine/biomes/growth` grows woody plants as a sequence of bud productions on the physics clock. Each developmental season distributes available resources among terminal and lateral buds, changes shoot direction toward light and away from shadow, and updates branch radius from the distal stem area. Nearby plants share a shadow grid. Solid voxels block new shoots, and an optional HYDRO-02 soil port averages usable root-zone water over the season.

```ts
import { PlantGrowth } from '@margoengine/biomes/growth';
import { PhysicsWorld } from '@margoengine/physics/world';
import { tubes } from '@margoengine/procedural/lsystem';

const growth = await PlantGrowth.load();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(growth, {
  ticksPerSeason: 60,
  plants: [{ position: [0.25, 0.25, 0.25], species: {
    productiveSeasons: 3, seasonalExtension: 2, minimumExtension: 0.05,
    internodeLength: 0.4, tipRadius: 0.02,
  } }],
  voxels: { origin: [0, 0, 0], dimensions: [4, 4, 4], size: 1 },
});
world.advance(120);
const branchMesh = tubes(growth.toBranches());
if (!branchMesh.indices.length) throw new Error('Expected the two seasons to produce branches');
```

Use `growth.toBranches()` once shoots exist for a copy of the current Procedural graph, or `growth.internodes()` for stable parent IDs and the original f64 coordinates. The `branchesField` publishes layout-1 f64 data with header `[rowCount, season]`. Each row holds end xyz, unit growth direction xyz, radius in metres, parent and successor indices, plant index, branch order, and birth season. The first rows are the seed positions. A successor index of `-1` is dormant and `-2` is absent. The first `rowCount` rows are in use. Bind `RainfallRunoff.soilWaterField` through `PlantGrowth.load({ soil })` with the same x-fast geometry as its HYDRO-02 source and wilting and full-growth thresholds in water-equivalent metres. The branch port carries its signed world cell. If the planting and root-zone grid use different cells, supply the world's cell width as `soil.cellSize`. A rejected soil sample or developmental step preserves the last accepted soil history and branch graph.

The optional crown-shadow computation uses SIMD. Set `threads` to 2 or 4 in `PlantGrowth.load()` for a shared world
in Node or an isolated browser worker. The default is one native participant. Use `growth.readNativeWork()` after a
season to inspect source, row and voxel-addition counts. Dispose the solver after using its world to release its native helpers.
The option descriptions give all defaults and units.
