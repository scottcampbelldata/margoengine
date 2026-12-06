# @margoengine/vehicles

Import `margoengine/vehicles/kit`, `margoengine/vehicles/wear`, `margoengine/vehicles/wear-install` and `margoengine/vehicles/track` from the
`margoengine` package, or the same entries from this package alone. None is on npm yet: the [Install](../../README.md#install) section lists the two routes that work
today.

Library vehicles built from a spec, with the wear of a working life. A class generator (rail, ship, road, air) builds a
vehicle's body; this package does the rest every class shares, then weathers the result from physical causes.

| Entry | What it holds |
| --- | --- |
| `@margoengine/vehicles` | The kit and wear entries below |
| `@margoengine/vehicles/kit` | `parseVehicleSpec`, `parsePart`, `libraryPart`, `placeParts`, `buildVehicle`, `bindRailPose`, `WEAR_PRESETS`, `wearSeed` |
| `@margoengine/vehicles/rail` | `railBody`, `railSpecOf`, `parseRailSpec`, `solveRhythm`, `RAIL_RIDE` (the rail class generator) |
| `@margoengine/vehicles/wear` | `solveWear`, `refineForWear`, `deformForWear`, `measureWear`, `wearLayers`, `wearFindings`, `WEAR_PRESETS`, `WEAR_SCANS`, `wearSeed`, `wearRandom` |
| `@margoengine/vehicles/track-kit` | `placeTrackKit` (draws a track's library parts as instances) |
| `@margoengine/vehicles/wear-install` | `installWear`, `polyHavenScans`, `wearScanIds` (the load step that shows the wear) |
| `@margoengine/vehicles/track` | `buildTrack`, `trackFindings`, `trackGround`, `trackCorridor`, `trackSection`, `TRACK_ERAS`, `TRACK_SCANS` (railway track from the route the rail physics runs) |

`buildVehicle(spec, { body, parts, font?, detail?, signal? })` takes the class body (pieces, sockets, lettering panels,
wear causes and its physical spec) and:

- parses the spec and fails closed: every dimension says where it came from (`measured` or `typical` with a source,
  `geometry` with what it was derived from, or `assumed` with the reason);
- places parts by library id on their sockets, along paths (spacing checked against the part's footprint) or over a
  grid, mirrored across the centreline when asked, with a small seeded misalignment of fitted detail, and seats each
  fitted part on the body face it mounts to, touching it and never passing into it (an exact triangle test over a
  bounding volume hierarchy, the boundary found by bisection): along its socket's `face` (the body face's outward
  normal, up to `FACE_REACH`, 0.3 m), else along the axis its mount lies on the edge of (a foot plate over it, a draft
  plate behind it), up to `SEAT_REACH` (5 cm). A part that meets nothing within its reach is left, so the contact check
  refuses a wrong socket; one that passes into the body wherever it slides throws (move the socket). Separate rigid
  parts may touch but never cross;
- applies the livery's role colours, lettering and numbers (`@margoengine/text/lettering`) and a few seeded patched
  panels in mismatched paint;
- builds LOD0 to LOD2 for every piece (`<name>_lod<n>`, so contact intent on `_lod0` reaches every level) and an LOD3
  proxy, each level under the vehicle's own group `<id>_lod0` to `<id>_lod3`, so `@margoengine/gltf/scene` `lodSwitch`
  (with three distances) hands the whole car over to its proxy, and shares one mesh between all instances of a fine part
  (rivets, bolts);
- comes out physics-ready: every node is a kinematic triangle-mesh collider (`margo:collider: mesh`,
  `margo:body: kinematic`) with contact intent the frame check derives its points from (`packages/blender/FORMAT.md`,
  Contact intent). A part's wheelsets (`margo:contact: rolling` nodes of a library part, welded into it) make the whole
  part roll on their treads (moved into the vehicle's frame) and offer the surface `bogie`; the piece marked `bears`
  (default: the body's lowest) is supported on a `bogie`; every other body piece offers `rail_mount`, and every part,
  lettering panel and patch is attached to a `rail_mount`. A part's other materials are more primitives of its node, so
  a part is one collider with one contact. The LOD3 proxy stands on the rails its wheels roll on, its bottom at the
  treads' contact height (a flange reaches below the rail head). Intent a piece or part
  declares itself is kept. Set on a track whose rails carry `margo:surface: rail` (in the model its trucks name), every
  contact holds at every level (`tests/vehicle-kit-contacts.test.js`);
- weathers the vehicle (below) and writes the library asset: `<id>.glb`, `asset.json` with its `imperfections` record,
  `<id>.vehicle.json` and the class's `<id>.spec.json` when the body carries one. Fitted detail is misaligned by a turn
  on its mounting face (never lifted off it), and the sag of a body on trucks spans the trucks, none over them, with the
  parts on the body riding down with it at every level of detail. The sag is linear between knots on the trucks (about
  the far level's edge apart) and every level of the body is split at them, so all levels bend by one piecewise-affine
  map: pieces that touch still touch, and none passes into another, at any level (`deformForWear` `knots`).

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

## Rail cars from a spec

`railBody(spec)` (`@margoengine/vehicles/rail`) is the rail class generator: it builds a wooden car body from the spec's
sourced `dims` and its `body` description and hands `buildVehicle` the pieces, sockets, lettering panels and a
`margo-rail-spec` v2. A coach, a baggage car, a caboose and a boxcar are four specs, not four code paths
(`specs/rail/oldwest-*.vehicle.json`).

- **Shell**: roofs `arch`, `monitor` (clerestory with deck lights over each window) and `gable` (with a running board);
  wood-sheathed sides of vertical V-beaded boards (`board`, default 3 in) at LOD0, flat at the lower levels; ends
  `open-platform` (deck, end beam, railings, the roof hood over it) or `closed`; end doors; a cupola.
- **Underframe**: side and centre sills, end sills, body bolsters, needle beams, queen posts and truss rods with
  turnbuckles (`trussRods`, default 4).
- **Rhythm**: `body.rhythm` is a split rule, `pier 15x{window pier}`: windows (`windowWidth`) and side doors
  (`doorWidth`) are fixed, piers share the rest of the length. A rule that does not fit is refused with the numbers.
- **Sockets** for library parts: `truck_front`/`truck_rear` (at `truckHeight`, the truck part's rail-to-bolster
  height), `coupler_*`, `step_*`, `grab_*`, `brake_*`, `lamp_*` (left side, mirror them), `brake_rigging`,
  `roof_walk` (the middle of an 8 ft end walk section, `WALK_SECTION`, ending flush with the running board, which is
  `RUNNING_BOARD` 0.64 m wide so a 24 in library section bears on it), `smokejack`; each names its body face (`face`)
  so the kit seats the part against it.
- **Lettering panels** lie on bare wall: a passenger car's letterboard between the window heads and the plate, a freight
  car's band and the number panels in the longest stretch of wall no side door (shut or slid along its track) or
  window trim covers. Window heads that leave no letterboard, a side door whose track would run into the plate, and a
  wall with no bare stretch for lettering are refused with the numbers.
- **Fit**: pieces meet face to face and never pass into each other at any level (glass on its trim, doors on the side
  sill, the running board on the ridge with saddles down to the slopes, the cupola 0.5 mm over the roof, the belt rail
  stopping at side doors).
- **Rail spec**: masses, truck centres, wheelbase and wheel radius keep their dims' kind and source; `sprungMass` is the
  tare less the trucks and wheelsets. Suspension, damping, brake torque, conicity and centre height the spec does not
  give are `assumed` with their reasoning: the body bounces at `RAIL_RIDE` (passenger 1.2 Hz, freight 2.5 Hz) with the
  Manchester Benchmarks coach's primary to secondary ratio. The generator reads its own spec back through
  `readRailSpec` and the car's mass and bounce checks, so a body and its physics never disagree.

```ts
import { railBody } from '@margoengine/vehicles/rail';
import { readRailSpec } from '@margoengine/physics/rail';

const m = (value: number, assumed: string, unit = 'm') => ({ value, unit, kind: 'assumed', assumed });
const spec = {
  format: 'margo-vehicle-spec', version: 1, class: 'rail', id: 'demo-boxcar', name: 'Demo boxcar',
  modelledOn: 'a generic 1880s wooden boxcar', era: [1880, 1895], region: 'North America',
  sources: { gauge: { title: 'Standard-gauge railway', url: 'https://en.wikipedia.org/wiki/Standard-gauge_railway' } },
  dims: {
    gauge: { value: 1.435, unit: 'm', kind: 'typical', source: 'gauge' },
    bodyLength: m(10.4, 'a 34 ft car'), bodyWidth: m(2.74, '9 ft'), floorHeight: m(1.27, '4 ft 2 in'),
    eavesHeight: m(3.66, 'eaves'), roofHeight: m(4.13, 'ridge'), truckHeight: m(1.04, 'the truck part'),
    truckCentres: m(7.0, 'trucks 1.7 m in'), truckWheelbase: m(1.57, 'the truck part'), wheelRadius: m(0.446, 'the truck part'),
    tareMass: m(9500, 'about 21,000 lb', 'kg'), bogieMass: m(1600, 'a truck frame', 'kg'), axleMass: m(650, 'a wheelset', 'kg'),
    doorWidth: m(1.52, 'a 5 ft door'), doorHeight: m(1.98, 'a 6 ft 6 in door'),
  },
  body: { roof: 'gable', roofing: 'painted-wood', ends: 'closed', rhythm: 'pier door pier', ride: 'freight' },
  parts: [],
  livery: { name: 'Demo', number: '1013', colors: { base: '#7b3a21' } },
  wear: { class: 'rail-steam', maintenance: 'worn' },
};
const body = railBody(spec);
const car = readRailSpec(body.spec).car('demo-boxcar');
console.log(body.pieces.map((p) => p.name), Object.keys(body.sockets), car.mass, body.report.openings);
```

Pass `body` to `buildVehicle(spec, { body, parts })` with the library parts the spec names for the finished asset.

## Parts from the asset library

`libraryPart(partJson, glbBytes, options?)` reads a part as the library's generators write it: `footprint: { min, max }`
in metres, `sockets: { name: { position, orientation } }` (orientation a unit quaternion `[x, y, z, w]`), the socket it
mounts by in `placement.source`, and a `.glb` whose root nodes `<name>_lod0` to `_lod3` hold its levels. Primitives are
merged per level with node transforms applied, and the `margo:` tags on `_lod0` (contact, collider) become its intent.
What part.json leaves out has a default you can override:

- `substrate`: read from the glTF material names, first match wins: wood names (oak, pine, mahogany, `paint_red_wood`)
  are painted wood, glass names glass, other paint (`paint_cast`, `paint_black`) painted steel, iron, forge, cast,
  spring and tyre bare iron, steel painted steel, brass and copper brass, canvas, rubber. When no name says, it throws
  and asks for `options.substrate`;
- `materials`: when the names give several substrates and none is given, the part is split by material, each worn as
  its own (a wooden tread on iron hangers shows peeling paint on the wood and rust on the iron). The one with most
  triangles is the part's own `substrate`, `material` and intent; names that name none (`void`) go with it. The kit
  draws each material as its own node, `<part>_lod<n>` for the main one and `<part>-<substrate>_lod<n>` for the rest;
- `material`: a livery role by substrate (`ironwork` for metal, `base` for painted wood, `brass`, `glass`; brass and
  glass fall back to their natural colour when the livery names no such role);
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

### Trucks that swivel and wheelsets that spin

A part whose `.glb` has wheelsets beside its frame (a truck's `<name>_front_axle_lod<n>` and `_rear_axle_lod<n>`, each
tagged `margo:contact = rolling` with `margo:treads` and `margo:axle`) keeps them as `wheelsets`: each about its axle
centre, worn as its own substrate. `buildVehicle` writes the truck node at the part's origin (its pivot) and each
wheelset as a child node at its axle centre, `<truck>-front_axle_lod<n>`. The wheelsets roll on the rails and offer the
surface `journal`; the truck frame bears on them (`supported` on `journal`) and still offers the body its `bogie`. A
part that is only wheelsets stays one piece. The build's `rig` names the nodes a pose moves.

`bindRailPose(rig, pose)` poses the vehicle from its rail simulation, the one source of its motion
(`@margoengine/cinematic/rail` `RailConsist.at(t).vehicles[k]`): the root from the body, each truck swivelled on its
pivot and each wheelset spun on its axle, turned from the rail model's axes (+x left, +z forward) into the kit's (+x
forward, +z right). Its trucks and wheelsets must match the rail vehicle's bogies and axles, front first.

```ts
import { bindRailPose, type VehicleRig } from '@margoengine/vehicles/kit';

const rig: VehicleRig = {
  trucks: [
    { node: 'truck-front', pivot: [3, 0, 0], wheelsets: [{ node: 'truck-front-front_axle', at: [3.76, 0.42, 0], axle: [0, 0, 1], radius: 0.42 }] },
    { node: 'truck-rear', pivot: [-3, 0, 0], wheelsets: [{ node: 'truck-rear-front_axle', at: [-2.24, 0.42, 0], axle: [0, 0, 1], radius: 0.42 }] },
  ],
  origin: [0, 0, 0],
};
const still = { local: { quaternion: [0, 0, 0, 1] } };
const { root, nodes } = bindRailPose(rig, {
  body: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] },
  bogies: [still, still],
  wheelsets: [[still], [still]],
});
console.log(root.rotation, nodes['truck-front'].translation); // set nodes[name] on `<name>_lod0` to `_lod2`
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

## Showing the wear when a vehicle loads

A kit `.glb` keeps its masks in COLOR_0 and each material's substrate in its `extras`. A glTF viewer multiplies the base
colour by COLOR_0, so without the load step the masks show as a tint. `installWear(model, { scans, tiling?, signal? })`
gives every material of a loaded model (`@margoengine/gltf/pbr`) the `layered()` stack of its own substrate:
`wearLayers(substrate, maps)` over the scans `WEAR_SCANS` names, each loaded once however many materials show it. With
the layers installed the masks pick where each scan shows and stop tinting the paint. It checks every material and
loads every scan before it changes anything: a material with neither a substrate nor a base scan, or a scan that does
not load, throws. A material with a base scan in its `extras.scan` and no substrate (the track's ballast, sleepers,
fastenings and rails, `TRACK_SCANS`) shows that scan's colour and normal everywhere, with its masks over it as plain
layers (fade, grime, a lightened polish of the scan, soot): two textures; `materials.scanned` counts them. Its
`extras.tint` (linear RGB) multiplies the scan, and `extras.masks` sets any channel's layer (`a`, `r`, `g`, `b`, each
`{ color?, opacity?, roughness?, metalness?, textured? }`, the rest of that channel kept at its default): the track
writes darker stone with brown fines (a) and rust stain (g) for its ballast, bare polished steel (g) for its rails'
running band, and a dielectric wear for timber and concrete. A bad look throws before anything changes.
`dispose()` gives the materials back their own shading.

`polyHavenScans(folder, { size?, fetch? })` loads the scans as the asset library stores them,
`<folder>/<id>_{diff,nor_gl,disp}_2k.jpg`, repeating, the colour map sRGB and the others linear; `folder(id)` gives each
scan's folder. `wearScanIds(substrate)` names the scans a substrate shows, for staging them on a render machine.

```ts
import { Engine } from 'margoengine/core';
import { parseGLTFAsync } from 'margoengine/gltf/pbr';
import { exportGLB } from 'margoengine/exporters/gltf';
import { Texture } from 'margoengine/materials/texture';
import { installWear } from 'margoengine/vehicles/wear-install';

const engine = await Engine.create(document.querySelector('canvas')!);
// A one-panel kit vehicle: COLOR_0 holds the masks (r grime, g wear, b soot, a fade), the material its substrate.
const glb = exportGLB({
  nodes: [{
    name: 'panel_lod0',
    geometry: {
      positions: [-1, 0, 0, 1, 0, 0, 1, 2, 0, -1, 2, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      uvs: [-1, 0, 1, 0, 1, -2, -1, -2],
      colors: [0.6, 0.2, 0, 0.3, 0.1, 0.8, 0, 0.3, 0, 0.1, 0.5, 0.6, 0.2, 0, 0, 0.9],
      indices: [0, 1, 2, 0, 2, 3],
    },
    material: { name: 'painted-wood-0', color: [0.48, 0.1, 0.06, 1], roughness: 0.55, metalness: 0, extras: { substrate: 'painted-wood' } },
  }],
});
const panel = await parseGLTFAsync(engine, glb); // a .glb in memory: its bytes, never a blob: URL
// From the library this is polyHavenScans((id) => `/library/textures/${id}`); here one grey texel stands in for each map.
const grey = () => new Texture({ data: new Uint8Array([128, 128, 128, 255]), width: 1, height: 1 }, { wrapS: 'repeat', wrapT: 'repeat' });
const wear = await installWear(panel, { scans: async () => ({ map: grey(), normalMap: grey(), heightMap: grey() }) });
console.log(wear.materials); // { 'painted-wood': 1 }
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

## Track from a route

`buildTrack(route, { era, id?, seed?, from?, to?, ground?, chunk?, maintenance?, steam?, traffic?, kit? })` builds the visible railway
along a `RailTrack` of `@margoengine/physics/rail`, the same object the rail solver, the posing, the sound and the
cameras read, so the picture and the physics never keep two copies of the alignment. It writes a library asset the way
`buildVehicle` does (`glb`, `asset.json` with `meta` and its `imperfections` record, `files`) and returns what it
placed (`sleepers`, `joints`, `chunks`, `section`):

- rails: the era's rail section (flat-bottom or bullhead, inclined toward the centre) swept along the route's banked
  frames, so curves, grades and cant come from the track itself; the rail-head centres stand at `(gauge +
  RAIL_HEAD_OFFSET) / 2` either side, the wheel contact base the solver uses; chunks share their end vertices, so there
  is no seam; joints at the era's rail length, square or staggered, with joint bars and bolts, or weld collars on
  continuous welded rail; the middle of each head is the running band the wheels polish (`traffic` `'heavy'`, default
  `'regular'`, `'light'` or `'disused'`: 0.55, 0.4, 0.25 or none of the head's half width each side, `TRACK_RUNNING_BAND`),
  bare steel, and the crown beside it and the head's sides rust;
- sleepers at the era's spacing, each seeded (yaw, offsets, a hewn top, rotted ends, a crack along the top, wear in the
  masks), and the fastenings on them: cut spikes, tie plates, cast chairs with keys or clips on pads, now and then one
  missing;
- the ballast bed, shoulder and side slope down to `ground`, a skirt buried 0.2 m in it, and the crib as cells between
  the sleepers, 5 mm clear of each sleeper face and on the ballast's stations, with seeded irregularity off the bed;
  the stone is fouled with fines that thicken down the slope until the toe meets the cess as soil, oil and brake dust
  darken it between the rails and rust stains it under them (Selig and Waters 1994); bed and crib are the
  `margo:medium` `ballast` and the sleepers declare `margo:embedsIn` it to their depth, so a library sleeper bedded
  in the crib is not an overlap;
- per chunk (default 60 m) three levels `c<i>_lod0` (everything), `c<i>_lod1` (plain sleepers, a simple rail on them,
  no fastenings) and `c<i>_lod2` (coarse ballast, boxes and bars), for `lodSwitch` of `@margoengine/gltf/scene`;
- contact intent on every part: the ballast `embedded` in the terrain, crib and sleepers `supported` on the ballast,
  fastenings on the sleepers, rails on their seats with `margo:surface = rail` at every level (each level's crown at
  the top of rail), each `margo:collider = mesh`, and the scene's `margo:contactModel` set to `id`, the model name a
  rolling truck targets with `margo:contactTargetModel`, so the
  frame check, the wheels' rolling contacts and the collision-ownership check accept it like any library asset. Parts
  that bear on one another touch on flat seats 0.5 mm apart and never pass into each other, so the frame check's
  interpenetration test passes in every era and level.

`trackGround(route, era, natural, { cess = 0.5, sideSlope = 1.5 })` grades the terrain to the era's formation under
the track and cuts or fills back to `natural` at the side slope; draw the terrain from it and pass it as `ground`, so
the ballast toe meets the ground that is drawn. `trackCorridor(route, era)` gives the band for
`@margoengine/terrain/corridor` `corridorBand`. `TRACK_ERAS` holds the presets as data, every number with its kind
(`measured`, `typical` with a source, `assumed` with the reason): `us-1880-narrow-gauge`, `us-1880-standard-light`,
`eu-1920-bullhead` and `modern-concrete-cwr`; pass a `TrackEra` of your own for another railway.

`trackFindings(build, route, { window = 50, tolerance = 0.002 })` is the fail-closed gate: `track-route` (built from
another route, or nothing to check), `track-gauge` (a rail crown off the contact base or the route's banked frame),
`track-spacing`, `track-repeat` (a sleeper repeating another within `window`), `track-clean` (no seeded variation),
`track-seam` (chunks whose rails do not meet) and `track-joints` (joints off the rail length). The masks also pass
`wearFindings`.

```ts
import { railTrack } from '@margoengine/physics/rail';
import { buildTrack, trackFindings, trackGround } from '@margoengine/vehicles/track';

const route = railTrack([
  { centre: [0, 100, 0] },
  { centre: [60, 100.6, 10], cant: 0.04 },
  { centre: [110, 101.2, 45], cant: 0.04 },
  { centre: [140, 101.8, 100] },
]);
const natural = (x: number, z: number) => 98 + 0.02 * x + Math.sin(z / 20);
const ground = trackGround(route, 'us-1880-standard-light', natural); // draw the terrain from this too
const track = buildTrack(route, { era: 'us-1880-standard-light', ground });
console.log(trackFindings(track, route)); // []
console.log(track.sleepers.length, track.joints.length, track.report.triangles);
// In a page: parseGLTFAsync(engine, track.glb) (gltf/pbr), then lodSwitch and installWear.
```

### Library sleepers

`kit` takes the track kit's part.json files (the asset library's `track/kit/<family>/<id>/part.json`, `TrackKitPart`):
each sleeper takes a sleeper part of the track's era whose `state` matches its seeded condition (cracked, rotted or for
concrete chipped, worn, new; any of the era's when none matches), one of those by its seed, its footprint scaled to
the era's sleeper with its bearing face on the bed and its `rail-seat-left` height at the sleeper top. The placements
come back as `kit` (part, chunk, 4 x 4 matrices in the chunk's space) and as `kit.json` in `files` (`readTrackKit`
reads it back); with no part for the era, `kit` is empty and the generated sleepers are all there is. The generated
sleepers stay in the glb as the collision and contact geometry, and `placeTrackKit(engine, model, kit, parts)` of
`@margoengine/vehicles/track-kit` draws each loaded part's level 0 once per placement (one `PBRInstances` per node, at
the chunk's world place), hides the part's lower levels and the track's generated sleepers in those chunks; call it
after `lodSwitch`. `dispose()` puts both back.

```ts
import { buildTrack, readTrackKit, type TrackKitPart } from '@margoengine/vehicles/track';
import { railTrack } from '@margoengine/physics/rail';

const route = railTrack([
  { centre: [0, 0, 0], cant: 0 },
  { centre: [0, 0, 40], cant: 0 },
]);
const sleeper = (state: string, v: number): TrackKitPart => ({
  id: `track.sleeper.hewn-timber-${state}-v0${v}.us-1880-standard-light`,
  family: 'sleeper',
  era: 'us-1880-standard-light',
  state,
  footprint: { min: [-1.2, 0, -0.1], max: [1.2, 0.18, 0.1] },
});
const track = buildTrack(route, { era: 'us-1880-standard-light', kit: [sleeper('new', 1), sleeper('worn', 1)] });
console.log(track.kit.length > 0, readTrackKit(JSON.parse(track.files['kit.json'] as string)).length === track.kit.length); // true true
// In a page: after lodSwitch, placeTrackKit(engine, model, track.kit, { [id]: await parseGLTFAsync(engine, bytes) }).
```

In a page, `installWear(model, { scans: polyHavenScans((id) => root + id + '/', { size: '1k' }) })` shows the scans;
`examples/track-check` is the whole scene (route, graded terrain, scans, LODs, collision, route-driven cameras) and its
`assets.mjs` stages the scans in the asset library.

## Limits

- Wear is per vertex: the kit refines LOD0 to 8 cm edges (LOD1 30 cm, LOD2 90 cm), so a mask feature smaller than
  that is blurred. The scans carry the detail inside a triangle.
- A fine part's instances share one mesh, so they share one set of masks: the vehicle's wear averaged where they sit.
- The occlusion grid holds up to 2 million cells (5 cm by default); a larger vehicle coarsens it.
- `refineForWear` grids planar quads (box faces, panels, strips) and halves other triangles across their longest edge
  (Rivara 1984), sharing each midpoint, so it leaves no T-junction; the test caboose's LOD0 is about 236,000 triangles.
- Track: sleepers, fastenings and crib are merged per chunk with their variation baked into the vertices (no GPU
  instancing), so contact points are derived on real triangles; a chunk is a few draws. Rail joints are drawn with
  bars, bolts and a dark seam in the masks, with no gap or dip in the running surface (the physics route has none
  either). Turnouts, crossings and buffer stops are library parts placed separately, not generated. Gauge widening on
  tight curves is not modelled.
- `bindRailPose` keeps each truck and wheelset at its built position: a bogie's millimetre heave and sway on its
  springs are not drawn, only its swivel, and each wheelset's spin.
- COLOR_0 holds masks, not colour: a viewer without `installWear` shows them as a tint. The four layers read the
  scans' `map`, `normalMap` and `heightMap` only (grime and soot share one scan, fade has no height), 8 textures,
  within `layered()`'s 9, so the scans' roughness maps are not used: each layer's roughness is one number.

## Sources

- E. T. Selig and J. M. Waters, "Track Geotechnology and Substructure Management", Thomas Telford, 1994 (ballast
  fouling). https://doi.org/10.1680/tgasm.20139
- E. E. Magel, "Rolling Contact Fatigue: A Comprehensive Review", US DOT FRA DOT/FRA/ORD-11/24, 2011 (the running band).
  https://railroads.dot.gov/elibrary/rolling-contact-fatigue-comprehensive-review
- E. Magel and J. Kalousek, "The application of contact mechanics to rail profile design and rail grinding", Wear 253,
  2002, 308-316. https://doi.org/10.1016/S0043-1648(02)00123-4
- N. Hoffman, "Background: Physics and Math of Shading", SIGGRAPH 2013 Physically Based Shading course (iron F0).
  https://blog.selfshadow.com/publications/s2013-shading-course/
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
- W. M. Camp, "Notes on Track: Construction and Maintenance", Chicago, 1903. https://catalog.hathitrust.org/Record/012296058
- ASCE, "Final report of the committee on standard rail sections", Transactions of the ASCE, 1893; sections tabulated at
  https://kimessteel.com/blog/engineering-6/asce-rail-section-dimensions-data-2
- British Standards Institution, BS 9, "Bull-headed railway rails", 1905 and revisions.
- C. Esveld, "Modern Railway Track", 2nd ed., MRT-Productions, 2001, ISBN 90-800324-3-3.
- EN 13674-1:2011+A1:2017, Railway applications, Track, Rail, Part 1: Vignole railway rails of 46 kg/m and above.
- EN 13230-2:2016, Railway applications, Track, Concrete sleepers and bearers, Part 2: Prestressed monoblock sleepers.
- Scans: Poly Haven (CC0), credited in THIRD-PARTY-NOTICES.md.
