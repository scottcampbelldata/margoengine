# @margoengine/vehicles

Import `margoengine/vehicles/kit` and `margoengine/vehicles/wear` from the `margoengine` package, or the same entries from
this package alone. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work
today.

Library vehicles built from a spec, with the wear of a working life. A class generator (rail, ship, road, air) builds a
vehicle's body; this package does the rest every class shares, then weathers the result from physical causes.

| Entry | What it holds |
| --- | --- |
| `@margoengine/vehicles` | Both entries below |
| `@margoengine/vehicles/kit` | `parseVehicleSpec`, `parsePart`, `libraryPart`, `placeParts`, `buildVehicle`, `WEAR_PRESETS`, `wearSeed` |
| `@margoengine/vehicles/wear` | `solveWear`, `refineForWear`, `deformForWear`, `measureWear`, `wearLayers`, `wearFindings`, `WEAR_PRESETS`, `WEAR_SCANS`, `wearSeed`, `wearRandom` |

`buildVehicle(spec, { body, parts, font?, detail?, signal? })` takes the class body (pieces, sockets, lettering panels,
wear causes and its physical spec) and:

- parses the spec and fails closed: every dimension says where it came from (`measured` or `typical` with a source,
  `geometry` with what it was derived from, or `assumed` with the reason);
- places parts by library id on their sockets, along paths (spacing checked against the part's footprint) or over a
  grid, mirrored across the centreline when asked, with a small seeded misalignment of fitted detail;
- applies the livery's role colours, lettering and numbers (`@margoengine/text/lettering`) and a few seeded patched
  panels in mismatched paint;
- builds LOD0 to LOD2 for every piece (`<name>_lod<n>`, so contact intent on `_lod0` reaches every level) and an LOD3
  proxy, and shares one mesh between all instances of a fine part (rivets, bolts);
- weathers the vehicle (below) and writes the library asset: `<id>.glb`, `asset.json` with its `imperfections` record,
  `<id>.vehicle.json` and the class's `<id>.spec.json` when the body carries one.

The same spec builds the same bytes. A different number or livery seeds different wear.

```ts
import { buildVehicle, parsePart } from '@margoengine/vehicles/kit';

/** An axis-aligned box: 24 vertices with face normals. */
function box([x0, y0, z0]: number[], [x1, y1, z1]: number[]) {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const faces: [number[], number[][]][] = [
    [[1, 0, 0], [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]]],
    [[-1, 0, 0], [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]]],
    [[0, 1, 0], [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]]],
    [[0, -1, 0], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]],
    [[0, 0, 1], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]],
    [[0, 0, -1], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]],
  ];
  for (const [n, quad] of faces) {
    const b = positions.length / 3;
    for (const p of quad) positions.push(...p), normals.push(...n);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { positions, normals, indices };
}

const step = parsePart(
  {
    format: 'margo-part', version: 1, id: 'step', footprint: [0.45, 0.35, 0.3], detail: 'detail', substrate: 'bare-iron',
    material: { color: 'ironwork', roughness: 0.7, metalness: 0.3 },
    sockets: { mount: { at: [0, 0, 0] } },
    wear: { touch: [{ at: [0, -0.33, 0.12], radius: 0.25 }] },
  },
  [box([-0.22, -0.35, 0], [0.22, -0.32, 0.28])],
);
const body = {
  pieces: [
    { name: 'body', geometry: box([-3, 0.6, -1.2], [3, 3, 1.2]), material: { color: 'base', roughness: 0.55 }, substrate: 'painted-wood' },
    { name: 'roof', geometry: box([-3.2, 3, -1.4], [3.2, 3.1, 1.4]), material: { color: 'roof', roughness: 0.9 }, substrate: 'painted-steel' },
  ],
  sockets: { door: { at: [2.4, 0.6, 1.2] } },
  panels: {},
  causes: { forward: [1, 0, 0], up: [0, 1, 0] },
};
const spec = {
  format: 'margo-vehicle-spec', version: 1, class: 'rail', id: 'demo-van-1', name: 'Demo van',
  modelledOn: 'a generic four-wheel van', era: [1900, 1920], region: 'Europe',
  sources: { note: { title: 'Made up for this example' } },
  dims: { length: { value: 6, unit: 'm', kind: 'assumed', assumed: 'an example body' } },
  parts: [{ part: 'step', at: 'door', mirror: true, name: 'step' }],
  livery: { name: 'Demo', number: '1', colors: { base: '#6b3a2a', roof: '#2b2a28', ironwork: '#1a1918' } },
  wear: { class: 'rail-steam', maintenance: 'worn' },
};
const van = buildVehicle(spec, { body, parts: (id) => (id === 'step' ? step : undefined) });
console.log(Object.keys(van.files), van.report.triangles, van.wear.stats.mean);
```

## Parts from the asset library

`libraryPart(partJson, glbBytes, options?)` reads a part as the library's generators write it: `footprint: { min, max }`
in metres, `sockets: { name: { position, orientation } }` (orientation a unit quaternion `[x, y, z, w]`), the socket it
mounts by in `placement.source`, and a `.glb` whose root nodes `<name>_lod0` to `_lod3` hold its levels. Primitives are
merged per level with node transforms applied, and the `margo:` tags on `_lod0` (contact, collider) become its intent.
What part.json leaves out has a default you can override:

- `substrate`: read from the glTF material names (iron, forge, steel, brass, glass, wood, paint...), the one with most
  triangles; when no name says, it throws and asks for `options.substrate`;
- `material`: a livery role by substrate (`ironwork` for metal, `base` for painted wood);
- `detail`: `fine` under 5 cm, `detail` otherwise;
- `wear`: a 15 cm touch zone at each socket named grip, handle, step or tread.

The part's own textures are not taken: the kit paints the livery and weathers it, so a fleet built from one part never
shows the same paint twice.

```ts
import { readFile } from 'node:fs/promises';
import { libraryPart } from '@margoengine/vehicles/kit';

const folder = 'Parts/rail/car-furniture/rail.car-furniture.grab_iron.1870s-1890s';
const load = async () => {
  try {
    return libraryPart(JSON.parse(await readFile(`${folder}/part.json`, 'utf8')), await readFile(`${folder}/grab_iron.glb`));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; // no library on this machine
    throw error;
  }
};
const grab = await load();
console.log(grab ? [grab.substrate, grab.footprint, Object.keys(grab.sockets)] : 'library not found');
```

## Imperfections

`solveWear(meshes, { preset, causes, seed, climate?, signal? })` writes four masks per vertex, stored as COLOR_0 RGBA:
r grime, g paint wear (chips, touch and rust), b soot, a fade. Where wear goes comes from its cause:

- **Grime** collects where the surface is hard to reach: accessibility from an occlusion grid probed in 48 directions
  (Miller 1994), so it sits in corners, under eaves and behind fittings.
- **Streaks** run down from ledges and overhangs in seeded drip columns that widen as they fall (Dorsey, Pedersen and
  Hanrahan 1996).
- **Spray** from the wheels lands low and spreads along the direction of travel.
- **Chips and touch** follow convex edges (the fraction of grazing rays that escape) and the hands-and-feet zones the
  parts declare (steps, grab irons, door handles).
- **Soot** from each stack follows a buoyant plume (Morton, Taylor and Turner 1956, through `@margoengine/materials`
  `sootDensity`), leaned back by the travel speed and widened by the wake.
- **Fade** follows how much sky a surface sees and how far it faces up.
- **Rust** only on metal, scaled by the ISO 9223 first-year corrosion of the climate (`@margoengine/physics/ageing`)
  and the ISO 9224 power law over the years of service.

`WEAR_PRESETS[class][maintenance]` holds the amounts for each class (`rail-steam`, `rail-modern`, `ship`, `road`, `air`,
`site`) at three levels of upkeep (`well-kept`, `average`, `worn`). Each instance varies every amount by up to a quarter,
seeded by `wearSeed(id, livery)`, so two cars of one class never weather alike.

The look comes from real CC0 scans, never noise. `wearLayers(substrate, maps)` returns the `@margoengine/materials`
`layered()` layers (fade, grime, wear, soot) with each layer weighted by its mask channel and blended by height.
`WEAR_SCANS` names the Poly Haven scans each layer expects.

```ts
import { refineForWear, solveWear, WEAR_PRESETS, wearSeed } from '@margoengine/vehicles/wear';

const quad = { positions: [-2, 0, 0, 2, 0, 0, 2, 2, 0, -2, 2, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2, 0, 2, 3] };
const wall = refineForWear(quad, 0.1);
const { masks, stats } = solveWear([{ name: 'wall', ...wall, substrate: 'painted-wood' }], {
  preset: WEAR_PRESETS.road.average,
  causes: { wheels: [{ at: [1, 0.35, 0.3], radius: 0.35 }], touch: [{ at: [-1.5, 1, 0.05], radius: 0.2 }] },
  seed: wearSeed('demo-wall', 'grey'),
});
console.log(masks[0].length / 4, stats.mean, stats.fingerprint);
```

## The too-clean gate

`wearFindings(assets)` refuses, with a coded finding each:

- `wear-missing`: an asset with no imperfection record or no masks;
- `wear-clean`: every channel's mean below its floor (a factory-fresh asset);
- `wear-uniform`: grime over 85 % of the surface with little variation (an over-grimed asset);
- `wear-identical`: two assets whose masks match (copies of one instance in a fleet);
- `wear-stale`: masks that are not the ones the record describes.

`node tools/too-clean.mjs <asset folder | folder of asset folders>...` runs it over library folders, reading the
COLOR_0 of every LOD0 mesh from the `.glb` files. It exits 0 when every asset passes, 1 on findings and 2 when an input
could not be checked; a gate that cannot check never passes.

```ts
import { measureWear, wearFindings } from '@margoengine/vehicles/wear';

const clean = [new Float32Array(400)];
const findings = wearFindings([{ id: 'fresh', record: { format: 'margo-wear', version: 1, masks: 'COLOR_0', stats: measureWear(clean) }, masks: clean }]);
console.log(findings.map((f) => f.code)); // ['wear-clean']
```

## Limits

- Wear is per vertex: the kit refines LOD0 to 8 cm edges (LOD1 30 cm, LOD2 90 cm), so a mask feature smaller than
  that is blurred. The scans carry the detail inside a triangle.
- A fine part's instances share one mesh, so they share one set of masks: the vehicle's wear averaged where they sit.
- The occlusion grid holds up to 2 million cells (5 cm by default); a larger vehicle coarsens it.
- `refineForWear` grids planar quads (box faces, panels, strips) and halves other triangles across their longest edge
  (Rivara 1984), sharing each midpoint, so it leaves no T-junction; the test caboose's LOD0 is about 236,000 triangles.
- `libraryPart` gives a part one substrate (the one with most triangles), so a part of wood and iron wears as its main
  material; split such a part in the library to wear each material on its own.
- COLOR_0 holds masks, not colour. Nothing applies the scan layers at load yet: until a material carries
  `layered({ layers: wearLayers(substrate, maps) })` (the substrate is in each material's `extras`), Margo, like any
  glTF viewer, multiplies the base colour by COLOR_0 and shows the masks as a tint. With the layers installed,
  `layered()` stops the tint. Pass each scan's `map`, `normalMap` and `heightMap` only: grime and soot share one scan,
  so the four layers use 8 textures, within `layered()`'s 9.

## Sources

- Maria-Cecilia Rivara, "Algorithms for refining triangular grids suitable for adaptive and multigrid techniques",
  International Journal for Numerical Methods in Engineering 20(4), 1984. https://doi.org/10.1002/nme.1620200412
- Gavin Miller, "Efficient algorithms for local and global accessibility shading", SIGGRAPH 1994.
  https://doi.org/10.1145/192161.192244
- Julie Dorsey, Hans Køhling Pedersen, Pat Hanrahan, "Flow and changes in appearance", SIGGRAPH 1996.
  https://doi.org/10.1145/237170.237280
- Tien-Tsin Wong, Wai-Yin Ng, Pheng-Ann Heng, "A geometry dependent texture generation framework for simulating surface
  imperfections", Eurographics Rendering Workshop 1997. https://doi.org/10.1007/978-3-7091-6858-5_13
- Yanyun Chen, Lin Xia, Tien-Tsin Wong, Xin Tong, Hujun Bao, Baining Guo, Heung-Yeung Shum, "Visual simulation of
  weathering by gamma-ton tracing", SIGGRAPH 2005. https://doi.org/10.1145/1073204.1073321
- Jianye Lu, Athinodoros Georghiades, Andreas Glaser, Hongzhi Wu, Li-Yi Wei, Baining Guo, Julie Dorsey, Holly Rushmeier,
  "Context-aware textures", ACM Transactions on Graphics 26(1), 2007. https://doi.org/10.1145/1189762.1189765
- B. R. Morton, G. I. Taylor, J. S. Turner, "Turbulent gravitational convection from maintained and instantaneous
  sources", Proceedings of the Royal Society A 234, 1956. https://doi.org/10.1098/rspa.1956.0011
- ISO 9223:2012, Corrosion of metals and alloys: corrosivity of atmospheres; ISO 9224:2012, guiding values for the
  corrosivity categories.
- Scans: Poly Haven (CC0), credited in THIRD-PARTY-NOTICES.md.
