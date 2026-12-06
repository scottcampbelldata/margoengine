# @margoengine/gltf

Import `margoengine/gltf` from the `margoengine` package, or `@margoengine/gltf` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

glTF 2.0 for Margo Engine in one package: the root is a lazy static glTF/GLB loader (named nodes, shared primitive
geometry), and [`@margoengine/gltf/pbr`](#pbr-rendering-margoenginegltfpbr) is full metallic-roughness PBR rendering with
its own entries for workers, streaming, instancing, lights, physics, behaviour graphs and more. Each entry loads only what
it imports, so a page with the light loader pays nothing for PBR.

Package name: `@margoengine/gltf`, version `1.0.0`. Build from source or install a local tarball until the renamed package is published.

```sh
npm install @margoengine/core@1.0.0 @margoengine/gltf@1.0.0
```

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/model.glb');
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

## Optional features

The root loader reads static models with float positions and constant colours. Each feature below is its own entry, so
a file that needs none of them costs none of their bytes. Pass the ones you want in `extensions`, to `loadGLTF` or
`parseGLTF`; they combine. A file needing something no entry covers still throws, with a pointer to `@margoengine/gltf/pbr`.

### Quantized meshes

`@margoengine/gltf/quantized` reads `KHR_mesh_quantization`: integer POSITION (signed or unsigned, 8 or 16 bit,
normalized or not) and normalized signed 8 or 16 bit NORMAL. Optimizers such as gltfpack write these. Values turn into
floats on load, so the file is smaller on the wire and the same size on the GPU.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf';
import { quantized } from 'margoengine/gltf/quantized';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/packed.glb', { extensions: [quantized] });
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

### Base colour maps and cut-outs

`@margoengine/gltf/textured` draws `baseColorTexture` and `alphaMode: 'MASK'`, so a prop with one texture stays on the
light path. It reads any `TEXCOORD_n` set, in float or normalized form, applies `KHR_texture_transform`, multiplies by
`baseColorFactor` and cuts at `alphaCutoff` (default 0.5). PNG and JPEG images come from the GLB, a data URI or a URL
next to the file. Other maps, `BLEND`, and compressed or WebP textures still need `@margoengine/gltf/pbr`.
A cut-out's mip levels keep the share of texels that pass its cutoff, so leaves do not thin out in the distance.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf';
import { textured } from 'margoengine/gltf/textured';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/prop.glb', { extensions: [textured] });
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

A model also has `Symbol.dispose`, so `using model = parseGLTF(engine, doc, buffers)` releases it at the end of the
block, as a `PBRModel` does. Both loaders fetch HTTP(S) only: for a dropped file or a `blob:` URL, read the bytes
(`await file.arrayBuffer()`) and pass them to `parseGLTFAsync`. A bad `translation`, `rotation` or `scale` and a sheared
node matrix are `TypeError`s that name the node; a loop in the node tree is a `TypeError` that says so, and a node more
than 62 levels deep is a `RangeError` that names it.

Images decode asynchronously, so for bytes already in memory use `parseGLTFAsync(engine, bytes, [], { extensions })` in
place of `parseGLTF`. It draws on WebGPU and on the WebGL2 compatibility layer (`install()` from
`@margoengine/webgl2-compat` before `Engine.create`, where the browser has no WebGPU), with the same pixels on the
same GPU; the small WebGL2 preview refuses the file with `MargoError` code `unsupported`, naming the layer. The meshes stay core meshes, so they move, pick and
dispose as usual, and packages that patch core's shader apply to them. A cut-out casts its outline through
`@margoengine/shadows`, and `engine.stats.drawCalls` counts these draws. GPU picks see a cut-out as solid, because core's
pick draw has no uv; for a ray that passes through the holes, `texturedAlphaMasks(model, {signal, pixels})` gives
`AlphaRaycaster` its masks. Call it before `model.dispose()`; it reads each image once through an `OffscreenCanvas`, so in
Node pass `pixels`.

```ts
import { Engine } from 'margoengine/core';
import { AlphaRaycaster } from 'margoengine/bvh/alpha';
import { loadGLTF } from 'margoengine/gltf';
import { textured, texturedAlphaMasks } from 'margoengine/gltf/textured';

const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/fence.glb', { extensions: [textured] });
const ray = new AlphaRaycaster();
ray.alphaMask = await texturedAlphaMasks(model);
ray.firstHitOnly = true; // the nearest solid hit
ray.setFromEngine(engine, 320, 240);
console.log(ray.intersectEngine(engine)[0]?.mesh);
```

### Meshopt compression

`@margoengine/gltf/meshopt` reads `EXT_meshopt_compression` and `KHR_meshopt_compression`, every mode and filter.
`@margoengine/decoders/meshopt` is imported on the first file that uses them, so install `@margoengine/decoders` beside
this package; a file with no compressed views never loads it. A fallback buffer is not downloaded. Optimizers usually
quantize as well, so pass both.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf';
import { meshopt } from 'margoengine/gltf/meshopt';
import { quantized } from 'margoengine/gltf/quantized';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/small.glb', { extensions: [meshopt, quantized] });
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

Decoded data may reach 64 MiB per file; a larger one is refused with code `unsupported` naming `@margoengine/gltf/pbr`
(512 MiB by default), which `loadAuto` moves to by itself. For bytes in memory use `parseGLTFAsync`.

What the light loader reads as the glTF 2.0 specification says: `asset.version` 2.x with no `minVersion` or
`minVersion` 2.0 (section 3.2); a primitive without POSITION is skipped and the rest loads (3.7.2.1); an OPAQUE colour
draws whatever its alpha (3.9.4); a material is checked only when a primitive uses it; the GLB BIN chunk serves buffer 0
only (3.6.1.2). A failed or aborted load closes every image it decoded. An extension that holds something from `load`
releases it in its optional `abandon(file)`, which runs when the load fails or is aborted after `load`.

### GPU instancing

`@margoengine/gltf/instancing` reads `EXT_mesh_gpu_instancing`, for forests and repeated props. Each instance becomes a
child node of the instanced node, on the shared mesh, and core draws all of them as one instanced draw per primitive.
TRANSLATION, ROTATION and SCALE are read in float or quantized form; other instance attributes are ignored.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf';
import { instancing } from 'margoengine/gltf/instancing';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/forest.glb', { extensions: [instancing], maxNodes: 500_000 });
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

An instance costs one core mesh plus one per primitive, shows up in `model.nodes` and `model.meshes`, can be moved like
any node, and counts toward `maxNodes` (default 100,000).

`expandInstances(positions, indices, instances?)` from `@margoengine/gltf/pbr-instancing` gives a mesh with every
instanced copy as one triangle list: each copy's positions through its column-major 4 x 4 (16 floats an instance, as
`@margoengine/lightmap/mesh` `modelLightmapMeshes` returns them) and its indices offset by the copies before it. For
what needs a model's triangles on the CPU: a walker's floors and walls, a light bake's occluders, a camera check.

```ts
import { expandInstances } from 'margoengine/gltf/pbr-instancing';

const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const moved = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
const { positions, indices } = expandInstances(triangle, [0, 1, 2], [...moved(5), ...moved(-2)]);
console.log(positions.length, indices); // 18 Uint32Array(6) [0, 1, 2, 3, 4, 5]
```

`hideInstances(engine, model, hide)` from `@margoengine/gltf/pbr-instancing` hides single instances of a `loadGLTF`
model's instanced nodes (read with `decoders: { instancing }`): those `hide` picks, a predicate of `{ node, index,
position }` (the node's name, the instance's row and its origin in world space) or a world box `{ min, max }`. A hidden
instance keeps its row and index and draws, shadows and bounds as a point at its origin (its matrix scaled to zero); the
other instances and the model's draws are untouched. `restore()` (or `using`) puts their matrices back. Read at the
call, so place the model first. For a line whose masts are a few instanced groups of many: hide only those under a
gallery's roof.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { hideInstances, instancing } from 'margoengine/gltf/pbr-instancing';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const line = await loadGLTF(engine, '/line.gltf', { decoders: { instancing } });
const masts = hideInstances(engine, line, ({ node, position }) => /mast/.test(node) && position[2] > 100 && position[2] < 160);
console.log(masts.count); // the masts under the roof, hidden
const box = hideInstances(engine, line, { min: [-5, -10, 300], max: [5, 50, 320] }); // or by a world box
engine.start();
// Later: masts.restore(); box.restore();
```

### A node's size from the file: `nodeBounds`

`nodeBounds(doc, name)` from `@margoengine/gltf/scene` gives the box of a glTF node's geometry in the node's own space,
read from the document alone (its mesh's and descendants' POSITION bounds, each under its transform below the node), so
code reads a size the model already holds (a curtain's drop, a door's height) instead of keeping a copy that goes stale
when the asset is exported again. A missing node, a subtree with no mesh or a POSITION without bounds throws
`RangeError`.

```ts
import { nodeBounds } from 'margoengine/gltf/scene';

const doc = {
  nodes: [{ name: 'Curtain', children: [1] }, { name: 'Curtain_geo', mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ min: [-0.15, -1.04, -0.05], max: [0.15, 0, 0.05] }],
};
const { min, max } = nodeBounds(doc, 'Curtain');
console.log(max[1] - min[1]); // 1.04, the drop
```

`nodeOrigin(engine, node)` from the same entry gives where a loaded node's origin stands in world space, its transforms
brought up to date first: the point of a marker an exporter placed as an empty (a chute's exit, a spring in a tunnel
face), which has no geometry for `getSceneBounds` to measure.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { nodeOrigin } from 'margoengine/gltf/scene';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const plough = await loadGLTF(engine, '/plough.glb');
const exit = plough.nodes.find((n) => n.name === 'Chute_Exit');
if (exit) console.log(nodeOrigin(engine, exit)); // [x, y, z], where the snow leaves the chute
```

### Moving a model's parts from their rest poses: `NodeRig`

`new NodeRig(models)` from `@margoengine/gltf/scene` moves the named nodes of loaded models (`loadGLTF`, `loadMargo`) from the
rest poses their files give: `turn(name, axis, angle, { hinge, space })` turns one about a unit axis, in its parent's
space (default; with a `hinge` point there, as a door on its frame) or its own (`space: 'local'`, a wheel on its axle);
`rotate(name, q, options)` does the same with a quaternion (a curtain on its rod, from `@margoengine/physics/straps`
`rotationAt`); `slide(name, offset)` moves one from its rest place; `rest(name)` gives the file's pose. Every call
starts from rest, so a pose is a function of the moment and seeking back is exact. A name held by several models
moves in each.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { NodeRig } from 'margoengine/gltf/scene';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const house = await loadGLTF(engine, '/house.glb');
const rig = new NodeRig([house]);
rig.turn('FrontDoor', [0, 1, 0], 1.2, { hinge: [0.45, 0, 3.1] }); // open on its hinge
rig.slide('Window_Sash', [0, 0.3, 0]); // a sash raised 30 cm
engine.start();
```

### Joints as data: `JointRig` and `JointActuator`

A part the asset declares as moving (`margo:joint`, `margo:jointAxis`, `margo:jointRange`; packages/blender FORMAT.md,
Contact intent) needs no axis, hinge point or range from code. `new JointRig(models)` from `@margoengine/gltf/scene`
binds every declared part of loaded models: `set(name, value)` poses one at a travel value (radians for a `hinge`,
metres for a `slide`), `setOpen(name, fraction)` from closed (0: the rest pose, held inside the range) to open (1: the
far end of the range), `joints()` lists them. The pose is the one the contact sweep checks, parent x authored local x
joint(value): a hinge turns about its local axis through the node's origin, a slide moves along it. A value outside the
declared range throws, because nothing checked the contact there, and a moving part posed by a matrix is refused.
`physicsJoint(name)` gives the revolute or prismatic joint options (`anchorA`, `anchorB`, `frameA`, `frameB`, `limits`)
for `@margoengine/physics` `createJoint(parentBody, partBody, options)`, the frames lined up at rest so the joint reads 0
there, when a part must swing free (a door in a crash).

`new JointActuator(rig, source, { groups, speed, initial })` drives those parts from the vehicle's intent state instead
of time ramps. The source is anything with `intent(group, t)` giving `{ open, to, since, changes }`: a vehicle
schedule (`@margoengine/physics/schedule` `readSchedule`), a solver's state source, or `jointIntents(rows)` over plain
rows `{ at, group, action: 'open' | 'close' | 'set', to? }` (a schedule's resolved `{ kind: 'intent', ... }` events go in
as they are, its other kinds skipped). The source says when; how fast comes from the joints, so no row carries a
duration. Each part moves to its group's `to` on a minimum-jerk path (Flash and Hogan 1985), re-planned from its
position, speed and acceleration at `since` when a change interrupts a move (the quintic of Biagiotti and Melchiorri
2008, section 2.1.5), and is held at its end stops; earlier changes are found by asking the source just before each
`since`, so `apply(t)` is a function of `t` alone and seeking is exact. A group is a key of `groups` (a list of part
names or one `/pattern/`), a part's own name, or a LOD base name (`Hatch` moves `Hatch_lod0` and `Hatch_lod1`); a
source that lists its `groups` has each checked against the parts at once. A move takes the time its peak speed allows
(default 2 rad/s for a hinge and 0.6 m/s for a slide, assumed from a hand-swung door and a drop window, until the asset
format carries a speed). `tests/joints-schedule.test.js` drives a made-up tram's doors and window from its schedule.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { JointActuator, JointRig, jointIntents } from 'margoengine/gltf/scene';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const coach = await loadGLTF(engine, '/coach.gltf'); // a door and a window declared with margo:joint
const rig = new JointRig([coach]);
rig.setOpen('Window_L1', 0.5); // half down, as far as its declared range allows

// A schedule from readSchedule is a source as it is; with none, plain rows stand in for it.
const halt = jointIntents([
  { at: 3, group: 'doors-left', action: 'open' },
  { at: 18, group: 'doors-left', action: 'close' },
]);
const stop = new JointActuator(rig, halt, { groups: { 'doors-left': '/^Door_L/' } });
let seconds = 0;
engine.onFrame((_, delta) => stop.apply((seconds += delta)));
engine.start();
```

### Ships: `ShipJoints`

A ship's rudder and screw are posed from her physics, never from a value of their own. `new ShipJoints(rig, ships,
{ index, rudder, propeller })` from `@margoengine/gltf/scene` takes a `JointRig` and the ship solver
(`@margoengine/physics/ship-ride` `ride.ships`, a `ShipSolver`); `apply()` reads `ships.status(index)` and sets each
`rudder` part to the solver's rudder angle (radians, positive to starboard, turned at the solver's rudder rate toward
its order: the MMG standard method, Yasukawa and Yoshimura 2015) and each `propeller` part to the shaft's angle
(`status.shaft`, the revolutions each solver step ran, summed, 0 to below 2 pi, positive ahead), so the drawn screw
keeps time with the thrust and the race. Each is a declared `hinge`: the rudder's axis turns its trailing edge to
starboard for a positive value and its range must hold the solver's rudder limit (a rudder past its declared stops
throws, naming the part); a propeller's range is a whole turn. A name may be a list, for levels of detail. Hatches,
doors and ramps are intent groups of her schedule: a `JointActuator` whose source is `shipState(ride, { schedule })`
from `@margoengine/physics/schedule`. Call `state(t)` first, which advances the ride, then both `apply` calls.
`tests/ship-joints.test.js` rides a made-up coaster along a lane and checks every part against the solver's state.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { JointActuator, JointRig, ShipJoints } from 'margoengine/gltf/scene';
import { Physics } from 'margoengine/physics';
import { readSchedule, seaLane, shipState } from 'margoengine/physics/schedule';
import { SpectralSea } from 'margoengine/physics/sea';
import { ShipRide } from 'margoengine/physics/ship-ride';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
// A made-up 40 m coaster: Rudder, Screw, Hatch_1 and Hatch_2 declared with margo:joint on its Hull.
const coaster = await loadGLTF(engine, '/made-up-ship.gltf');
await Physics.load();

const lane = seaLane({ waypoints: [[0, 0], [5000, 0]], width: 400, lookahead: 120 });
const schedule = readSchedule(
  {
    format: 'margo-schedule',
    version: 1,
    reference: 'midship',
    entries: [
      { start: { time: 0, at: 0, speed: 3 } },
      { intent: { group: 'hatches', open: true, at: 4 } },
      { intent: { group: 'hatches', open: false, at: 14 } },
    ],
  },
  lane,
);
// The hull the physics floats: the coaster's 40 x 5 x 8 m box, bow toward +x.
const vertices = [-20, -2.5, -4, 20, -2.5, -4, 20, 2.5, -4, -20, 2.5, -4, -20, -2.5, 4, 20, -2.5, 4, 20, 2.5, 4, -20, 2.5, 4];
const indices = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
const calm = { frequencies: Float64Array.of(0.1), directions: Float64Array.of(0), energy: new Float64Array(1), depth: Infinity, density: 1025 };
const ride = await ShipRide.create({
  physics: new Physics(null, { fixedTimestep: 1 / 60 }),
  sea: new SpectralSea({ waves: calm, seed: 1 }),
  ships: [{ model: [{ vertices, indices }], draft: 2, position: [0, 20], route: lane, schedule }],
});

const state = shipState(ride, { schedule }); // the one state: picture, sound and joints read it
const rig = new JointRig([coaster]);
const fittings = new ShipJoints(rig, ride.ships, { rudder: 'Rudder', propeller: 'Screw' });
const hatches = new JointActuator(rig, state, { groups: { hatches: ['Hatch_1', 'Hatch_2'] } });
let seconds = 0;
engine.onFrame((_, delta) => {
  seconds += delta;
  state.state(seconds); // advances the ride to the frame
  fittings.apply();
  hatches.apply(seconds);
});
engine.start();
```

### Families and variants: `AssetVariants`

One base asset declares what may change, and data chooses: a named historical vehicle is a selection, not a new build.
The asset's default scene carries `margo:variants` (in Blender, a custom property on the scene): `options` (slots, each
a list of choices, the first the default: `{ roof: ['flat', 'clerestory'] }`), `parameters` (metres added along an
`axis` 0, 1 or 2, from `min` to `max`, `default` 0 held in range) and `presets` (named selections, the vehicles that
were built). Its objects say how they take part: `margo:option` `"slot=choice"` or a list of them (shown when, for each
slot named, one of its choices is selected; hidden otherwise, so neither drawn nor bound as a collision surface),
`margo:stretch` `"parameter"` or `["parameter", share]` (the object's extent along the parameter's axis, its own local
axis, grows by share x value, scaling about its origin), and `margo:shift` `["parameter", fraction]` (its rest
translation moves by fraction x value along its parent's axis). A body stretched about its centre and two ends shifted
by -0.5 and 0.5 stay joined at every length; rigid details shift and plain spans stretch, as resizing that keeps
features rigid does (Kraevoy, Sheffer, Shamir and Cohen-Or 2008). The model is a configurable product (Felfernig, Hotz,
Bagley and Tiihonen 2014; the slots are a feature model's alternatives, Kang et al. 1990), selected as OpenUSD selects a
variant set, one choice a slot.

`new AssetVariants(models)` from `@margoengine/gltf/scene` reads it; `select(selection)` takes a preset's name or
`{ slot: choice, parameter: value }` (with `preset` to refine one), applies it from the file's rest pose and returns the
whole configuration; `resolve` gives it without applying, and `options()`, `parameters()`, `presets()` and
`taggedParts()` list what the asset declares. A slot, choice, parameter or preset the asset does not declare, or a value
outside its range, throws `RangeError` naming what it declares; a tag it cannot read throws `TypeError` naming the
object. Material variants stay `KHR_materials_variants` (`model.selectVariant`); a manifest's named variants come from
`@margoengine/scenes/library` `assetVariant`. A part with levels of detail is tagged on its group's parent, and a
declared joint is moved by tagging its parent group, which carries it.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { AssetVariants } from 'margoengine/gltf/scene';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
// A made-up coach family: roof flat or clerestory, end lamps off or on, a length parameter of -2 to 4 m, two presets.
const coach = await loadGLTF(engine, '/variant-coach.gltf');
const family = new AssetVariants([coach]);
console.log(family.select('Series B (1931)')); // { options: { roof: 'clerestory', lamps: 'on' }, parameters: { length: 1.5 } }
family.select({ preset: 'Series B (1931)', length: 3 }); // the same coach, 3 m longer than modelled
engine.start();
```

### Damage intent: `AssetDamage`

An asset declares where and how it can be damaged; the engine's solvers do the damage, and a schedule's `damage` names
the intent, its time and its cause. The asset never holds an event's size or time. Its objects carry the tags:

- `margo:compartment` `"name"` on a closed mesh, a watertight space, with `margo:permeability` (0 to 1, default 0.95);
- `margo:opening` `["from", "to"]` on a plane whose face points from compartment `from` into another or `"outside"`,
  with `margo:damage` (the intent that opens it; without one it is open from the start), `margo:collapse` (the head
  of water, m, at which it gives way: a stand-in for a cover whose steel is not modelled) and `margo:discharge`;
- `margo:hatchCover` on a steel cover's mesh lying over a level opening and past all its edges: an object with
  `opening` (the opening's name), `plate` (m) and `material` (its steel by name, e.g. `"shipGradeA"`), and optionally
  `stiffener` `[height, thickness, spacing]` (m), `edges` (`"resting"`, `"clamped"` or `"fixed"`), `clamps`
  `[count, bolt diameter m]`, `bearing`, `coaming`, `gasket` (m), `mass` (kg), `segments` and `strips`;
- `margo:fracture`, a cell count from 2 to 256, or `"pieces"` when its child meshes are the artist's pre-cut pieces,
  with `margo:fracturePattern`, `margo:fractureMaterial` (a measured material, the energy test) or
  `margo:bondStrength` (N s, the impulse test), `margo:density` and `margo:damage`;
- `margo:breakLine` `true` on a plane under a breakable part: its cells part along the plane;
- `margo:crumple` `[stiffness N/m, yield force N, stroke m]` (and hardening N/m) on a plane facing outward;
- `margo:detach` `"material"` on a part joined to its parent, with a `margo:detachFace` `true` plane under it facing
  from the parent into the part, and `margo:damage`;
- `margo:swap` `["damage", "intact" | "damaged"]` on a part shown only before, or only after, a damage.

`new AssetDamage(models)` from `@margoengine/gltf/scene` reads them, in the model's frame, into the inputs of each
solver: `ship(materials)` gives the `compartments`, `openings` and steel `hatchCovers` `ShipRide` floods (progressive flooding, Ruponen 2007; the
NTSB found collapsed hatch covers flooded the Edmund Fitzgerald's hold, NTSB-MAR-78-3), `fractures()` each breakable
part's position, rotation and `BreakableBody` options (a break line's sites come in pairs mirrored across it, so the
face between each pair's cells is the plane; Mueller, Chentanez and Kim 2013), `crushPatches(body)` the crush solver's
ground patches, `structure(materials)` the `StructureSolver` elements and connections of the detachable parts, and
`hatchCovers(materials)` each steel cover as `HatchCoverSolver` takes it: its options (span across its shorter side,
clear opening and bearings from the opening it lies on, its steel resolved in `materials`), its underside's middle and
the model-frame directions of the solver's x and z. The cover then gives way when its plate and stiffeners yield under
the green water and head on it (8 M_p / L^2 resting on its bearings; Neal 1977), not at a head written into the asset;
give the hull opening it closes `girderJoint: index` with the cover solver's `coversField` as the HullSolver's girder
seams. `ship(materials)` lists every opening, covered ones too, with each cover (`hatchCovers(materials)`), so the ride
keeps a covered opening shut until its cover's steel gives way; an asset with steel covers refuses `ship()` without
`materials` (`RangeError` naming the cover), since a ride without the cover would take its opening as open from the start.
`fire(schedule.damage(t))` lists what each damage fires and where (give a breakable part to `breakAt` with the event's
own impulse), and `apply(schedule.damage(t))` swaps the pre-damaged parts in, from the intact asset each call. A damage
the asset does not declare throws `RangeError` naming those it does; a tag it cannot read throws `TypeError` naming the
object. Compartments, openings, break lines and faces are data, never picture: their objects are hidden.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { AssetDamage } from 'margoengine/gltf/scene';
import { STRUCTURAL_MATERIALS, hatchCoverCapacity } from 'margoengine/physics/structure';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
// A made-up 60 m barge: a hold with a breach the torpedo opens, two vents and two hatch covers (one of steel), a mast with a break line,
// a deckhouse in two pieces, a bow crumple zone, a lifeboat on the deck and a hull plate with a dented double.
const barge = await loadGLTF(engine, '/made-up-hull.gltf');
const damage = new AssetDamage([barge]);
const { compartments, openings, hatchCovers } = damage.ship(STRUCTURAL_MATERIALS); // spread into a ShipRide ship: { model, draft, schedule, ...damage.ship(STRUCTURAL_MATERIALS) }
console.log(hatchCovers.map((c) => c.opening.name)); // ['Hatch_2'], in openings too, shut until the cover gives way
console.log(compartments.map((c) => c.name), openings.map((o) => `${o.name}: ${o.from} to ${o.to}`));
console.log(damage.fire([{ what: 'torpedo', time: 2 }]).map((f) => `${f.kind} ${f.name}`)); // opening Breach, detach Lifeboat, ...
damage.apply([{ what: 'torpedo' }]); // the dented plate in, the intact one out
// Its steel hatch cover, in HatchCoverSolver's terms: place it with the pressure of the water on it.
const [cover] = damage.hatchCovers(STRUCTURAL_MATERIALS);
console.log(cover.opening.name, hatchCoverCapacity(cover.cover).heads.resting); // Hatch_2, about 6.6 m of water
engine.start();
```

### Level-of-detail groups by distance: `lodSwitch`

`lodSwitch(engine, models, { distances })` from `@margoengine/gltf/scene` switches the nodes named `<base>_lod0`,
`<base>_lod1`, ... of each loaded model: `update(eye)` shows the member whose band holds the eye's distance to the
`_lod0` member's world box (taken at the call, for static structures) and hides the rest, so exactly one member of a
group is drawn, the contact check meets that one, and `bindGLTFCollisionSurfaces` keeps the hidden members' bodies
disabled. `distances` (no default; ascending metres, one per hand-over) must cover every group's members; a `_lod0`
with no `_lod1` is left alone. `groups` says how many groups it switches and `members` lists them (level 0 first) for
a check that visits every level state. A group whose members sit under different members of one enclosing group
(`Rail_lod0` in `Track_lod0`, `Rail_lod1` in `Track_lod1`) is that object's counterparts across the enclosing levels:
the enclosing group decides and its members stay shown, so the rail is never lost when the two would switch apart, and
a contact target `Rail` resolves to the drawn level.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { lodSwitch } from 'margoengine/gltf/scene';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const valley = await loadGLTF(engine, '/valley.glb');
const lods = lodSwitch(engine, [valley], { distances: [60] }); // _lod0 nearer than 60 m, _lod1 beyond
engine.onFrame(() => lods.update(engine.camera.position));
engine.start();
```

### Any file, without choosing a loader

`loadAuto` from `@margoengine/gltf/auto` reads the file, runs the light loader with only the entries that file calls for,
and imports `@margoengine/gltf/pbr` only if the light loader refuses it as unsupported, or the file passes a limit only
the light loader has: one million vertices in total, one million values in an accessor, 64 MiB of downloads, or
instances past `maxNodes`. Each URL is downloaded once, whichever loader runs. A malformed file is an error either way,
and so is a file over a limit both loaders share: gltf/pbr's 512 MiB, or more real nodes than `maxNodes`. Install `@margoengine/gltf/pbr` beside this package for
files that need it; without it such a file rejects with a message that says so. It also takes `signal`, `fetch`,
`maxNodes` and `allowedURLs`.

```ts
import { Engine } from 'margoengine/core';
import { loadAuto } from 'margoengine/gltf/auto';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const { model, loader } = await loadAuto(engine, '/any.glb');
console.log(`Loaded by ${loader}`);
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

`model` is a light `Model` or a `PBRModel`; `loader` tells them apart, and with `'gltf/pbr'` the result also holds the
`reason` the light loader gave.

Both shapes share `root`, `nodes`, `meshes`, `warnings`, `dispose()` and `Symbol.dispose`, so code that uses only those needs no
branch on `loader`. The light loader lists `nodes` depth first in file order (a node, then its children as the file
lists them, then the next scene root) and holds only the loaded scene's nodes; gltf/pbr's `nodes` is indexed by glTF
node. The two agree for a file that lists its nodes depth first, as most exporters write them; to find a node in any
file, look it up by name:

```ts
import { Engine } from 'margoengine/core';
import { loadAuto } from 'margoengine/gltf/auto';

const engine = await Engine.create(document.querySelector('canvas')!);
const { model } = await loadAuto(engine, '/any.glb');
const turntable = engine.createMesh();
model.root.setParent(turntable); // the root is a Mesh with either loader
const door = model.nodes.find((node) => node.name === 'Door'); // a node by name, with either loader
door?.setRotation([0, Math.PI / 2, 0]);
console.log(`${model.nodes.length} nodes, ${model.meshes.length} drawn`);
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

### Cameras and lights as data

`@margoengine/gltf/scene-data` accepts nodes with a glTF camera or a `KHR_lights_punctual` light, and hands them back as
plain data, so a scene file can set up its own view and sun. Nothing is created in the engine: the app decides what to do
with them. `loadAuto` adds the entry for you, and `sceneData` reads its result too.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf';
import { sceneData, sceneExtras } from 'margoengine/gltf/scene-data';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/shot.glb', { extensions: [sceneExtras] });
const { cameras, lights } = sceneData(model);
const view = cameras[0];
if (view) console.log(view.position, view.direction, view.type === 'perspective' ? view.yfov : view.ymag);
for (const light of lights) console.log(light.type, light.color, light.intensity);
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

Each entry holds the node's `name`, its `node` handle, and its world `position`, `direction` and `matrix` at load with the
model at its origin; the projection or light values follow glTF's names and units, with the defaults filled in. Only
nodes of the loaded scene count. A file with only cameras and lights, and no mesh, loads too, with `model.meshes` empty; so
does one in gltf/pbr, whose `model.cameras` and `model.lights` hold them (KB-GLTFA A3). A file that yields nothing to draw
and no camera or light is still refused.

This ESM package includes TypeScript declarations and requires `@margoengine/core` 1.0.0. See the supported glTF subset and lifecycle guide before importing assets.

Apache-2.0 licensed.

### Warnings: what a loader worked around

Both loaders list on `model.warnings` the problems in a file they work around instead of refusing it, each once. Each
warning has a `code` and a `message` with the fix. Today the one code is `'missing-texcoord'`: a material's map reads a
TEXCOORD set (glTF 2.0 section 5.24, `textureInfo.texCoord`) that a primitive using the material lacks. That primitive
draws without the map, with its factors only, as other web loaders draw such files; the warning names the `material`
index, the `map` (for example `'baseColorTexture'`) and the missing `texCoord` set. A set past TEXCOORD_3 is still
refused, as the engine reads four.

```ts
import { Engine } from 'margoengine/core';
import { loadAuto } from 'margoengine/gltf/auto';

const engine = await Engine.create(document.querySelector('canvas')!);
const { model } = await loadAuto(engine, '/any.glb');
for (const warning of model.warnings) console.warn(`${warning.code}: ${warning.message}`);
engine.start();
// On teardown: model.dispose(); engine.dispose();
```

### Git LFS pointer files

A repository cloned without Git LFS serves small pointer files (text starting `version https://git-lfs`) in place of
its models. `loadGLTF` and `loadAuto` check every .gltf, .glb, external .bin and image they fetch, and `parseGLTF`
the bytes or text it is given; a pointer rejects with a `MargoError` (code `failed`) that names the URL and links to
https://margoengine.com/errors#git-lfs. Run `git lfs pull` where the files are served, then reload.

### GLB padding

A GLB's BIN chunk may be up to 3 bytes longer than buffer 0's `byteLength`, to pad it to 4 bytes (glTF 2.0 section
4.4.3.3). `parseGLTF`, `parseGLTFAsync` and `loadGLTF` refuse a longer chunk, as the Khronos glTF Validator does, with a `MargoError` (code `failed`)
that gives both lengths and links to https://margoengine.com/errors#failed. Export the file again.

### Loading into a second scene

`parseGLTFAsync`, `loadGLTF` and `loadAuto` remember the scene that is active when you call them, before their first
await, and build the model there, textured draw included, even though the download finishes later. Start a load inside
a second scene's plugin `setup` (or any code running while that scene is set up) and the meshes and the draw belong to
that scene; start it anywhere else and they belong to the default scene. If the scene is disposed while the load runs,
the load rejects with a `TypeError` and nothing is left in the default scene. An abort leaves nothing in either scene.

### Loads attach in the order you call them

`loadGLTF`, `parseGLTFAsync`, `loadGLTFInWorker` and `parseGLTFInWorker` on one engine attach their models in the
order they were called, whatever order the downloads finish. Every model draws in a frame-graph pass of the same
order, and passes of equal order run in the order they joined, so attaching on arrival made the draw order follow the
network: two models with coplanar faces could swap which one wins the depth tie at their seam from one page load to the
next (KB-FILMS-WAKEREPLAY1). The downloads and decodes still run at the same time; only the attach waits for the calls
before it. A load that fails or aborts releases its turn at once, and a load whose `signal` aborts while it waits
rejects at once.

```ts
import { createStage } from 'margoengine';
import { loadGLTF } from 'margoengine/gltf/pbr';

const stage = await createStage('#viewport', { backend: 'webgpu' });
// The quay draws before the bollard on every run, even when the bollard's file arrives first.
const [quay, bollard] = await Promise.all([
  loadGLTF(stage.engine, '/quay.glb'),
  loadGLTF(stage.engine, '/bollard.glb'),
]);
console.log([...stage.engine.plugins.keys()].indexOf(quay.name) < [...stage.engine.plugins.keys()].indexOf(bollard.name)); // true
```

A load you await on its own waits for the loads called before it to attach or fail; start a load you need first first.

### A report without a GPU (`@margoengine/gltf/report`)

`reportGLTF(bytes, options)` reads a GLB (or glTF JSON with embedded buffers) in Node or a browser with no GPU and no
engine, with the loader's own accessor reader: triangles, vertices and primitives the default scene draws (each node
and `EXT_mesh_gpu_instancing` instance counted), meshes, nodes, materials, textures, images with their sizes from
their headers (PNG, JPEG, WebP, KTX2), texture pixels and RGBA bytes, world bounds of every drawn vertex, the
extensions used and required (and which of those Margo's loaders do not read), and `problems`, each with a stable
`code` and a sentence: `not-gltf`, `json`, `extension`, `external`, `image-format`, `accessor`, `index-range`,
`not-finite` (a NaN or infinity in an attribute, named with its primitive and attribute; the finite rest is still
counted), `no-normals`, `no-uvs`, `no-material`, `zero-area`, `inside-out` (a closed primitive whose signed volume is
negative in its own space: a mirroring node, whose world transform has a negative determinant, turns the front face
too, glTF 2.0 section 3.7.4, so it never turns a mesh inside out), `decode` and `empty`. `zeroAreaByNode` lists each
scene node that draws zero-area triangles with its mesh and counts, so a repair knows which meshes to open. It never
throws on a bad file. With `alpha: true` it also decodes the base colour
textures of MASK and BLEND primitives and returns `cutouts.bounds`, the bounds of what those cards draw where their
alpha passes the cutoff, so a tree of leaf cards is framed by its leaves rather than its quads' see-through margins.
Draco and meshopt geometry is decoded with the built-in decoders, imported only for a file that needs one;
`decoders` takes your own, as `loadGLTF` does. Draco geometry that cannot be decoded is counted from its accessors'
declared counts and bounds, with a `decode` problem.

```ts
import {reportGLTF} from 'margoengine/gltf/report';
import {readFile} from 'node:fs/promises';
const report = await reportGLTF(new Uint8Array(await readFile('FourUV.glb')), {alpha: true});
console.log(report.ok, report.counts.triangles, report.bounds?.size, report.extensions.required);
for (const problem of report.problems) console.log(problem.code, problem.detail);
for (const {where, mesh, zeroArea} of report.zeroAreaByNode) console.log(`${where} (mesh ${mesh}): ${zeroArea} zero-area triangles`);
```

### Refusing an untextured model (`@margoengine/gltf/require-maps`)

`requireMaps(model, maps = ['baseColor', 'normal'], label = 'model')` throws a `TypeError` unless the loaded model has
primitives and every primitive's material binds each named map, so rock, rubble or props that need their texture
detail never draw as flat-shaded slabs because a file was exported without it. Slots are the glTF 2.0 property names
without `Texture` (`'baseColor'`, `'metallicRoughness'`, `'normal'`, `'occlusion'`, `'emissive'`, then the KHR and
extended maps); `GLTF_MAP_SLOTS` lists them in `PBRMaterial.maps` order. The message names the label, the first
primitive that fails and the maps it lacks. The entry imports nothing, so it adds a few hundred bytes to a page.

```ts
import {GLTF_MAP_SLOTS, requireMaps} from '@margoengine/gltf/require-maps';

// A loaded model from loadGLTF of @margoengine/gltf/pbr has this shape; the maps are its material slots.
const map = {index: 0};
const rock = {primitives: [{material: {maps: [map, undefined, map]}}]};
requireMaps(rock, ['baseColor', 'normal'], 'rock.glb'); // passes
try {
  requireMaps({primitives: [{material: {maps: [map]}}]}, ['baseColor', 'normal'], 'slab.glb');
} catch (error) {
  console.log((error as Error).message); // slab.glb primitive 0 has no normal map; ...
}
console.log(GLTF_MAP_SLOTS.indexOf('normal')); // 2
```

### Drawing a soft body (`@margoengine/gltf/soft-mesh`)

`margoengine/gltf/soft-mesh` draws a cloth, a closed surface or a skinned solid of `margoengine/physics/soft` with one call, as a PBR model that follows the body every frame; the cloth examples of other web engines do this by hand (copy the positions, recompute the normals). It reads the body through its public API, so `margoengine/physics` stays an optional peer of this package and the entry carries no physics code.

```ts
import {Engine} from 'margoengine/core';
import {Physics} from 'margoengine/physics';
import {SoftBodies, SoftBodyDesc} from 'margoengine/physics/soft';
import {drawSoftBody} from 'margoengine/gltf/soft-mesh';

await Physics.load();
const engine = await Engine.create(document.querySelector('canvas')!);
const physics = new Physics(engine);
const soft = await SoftBodies.attach(physics);

// A flag of 20 x 12 particles hung by its two top corners.
const flag = soft.create(SoftBodyDesc.cloth([-1, 3, 0], [0.1, 0, 0], [0, -0.1, 0], 20, 12).setPinnedParticles([0, 228]));
const mesh = drawSoftBody(engine, flag, {
  material: {pbrMetallicRoughness: {baseColorFactor: [0.8, 0.1, 0.1, 1], roughnessFactor: 0.9}},
});
engine.start();
// mesh.dispose() removes it again; `using mesh = drawSoftBody(...)` does so at the end of the block.
```

- **What follows the body.** Each frame, before the engine draws and after the physics step (the mesh is a `late` plugin, as physics is, so make it after `new Physics(engine)`), the vertices are copied from the particles (from the skin, for a body with `setSkin`), and the normals (the area-weighted sum of the triangles' normals) and tangents (from the UVs, Lengyel 2001) are recomputed; the vertices upload in place, the triangles never change. A sleeping body is not copied. A removed body (or one that split on a tear) stops the mesh at its last pose: draw its pieces from `soft.onTear` with `drawSoftBody` again.
- **Soft volumes.** A body made by `SoftBodyDesc.volume(mesh)` draws the mesh it came from, not its welded particles: each source vertex follows the particle it was welded into, the copies of a welded vertex share one normal (so the light does not break at the source's UV seams), and its texture coordinates are the mesh's own (a geometry primitive's `uvs`, a glTF primitive's `TEXCOORD_0`), so `drawSoftBody(engine, ball, {material})` puts a textured ball on screen with no `uvs` option.
- **Texture coordinates.** A body built by `cloth`, `clothAnisotropic` or `clothTube` takes its grid: particle (i, j) at (i / (nu - 1), j / (nv - 1)), a tube's seam doubled so u runs from 0 to 1 around it (the two seam vertices share their normal and tangent). Any other body lays its shape at creation flat on the plane of its two largest extents, scaled to 0..1, or takes `uvs` (two numbers a particle, or a skin vertex).
- **Material.** `material` is a glTF 2.0 material (default `{doubleSided: true, pbrMetallicRoughness: {metallicFactor: 0, roughnessFactor: 0.8}}`, a matte sheet seen from both sides; `doubleSided` stays true unless it says false). Its textures name `images` by index (texture `i` is image `i`, an `ImageBitmap` or `{width, height, data}` RGBA8 pixels), so a fabric map with a normal map is `{images: [colour, normals], material: {pbrMetallicRoughness: {baseColorTexture: {index: 0}}, normalTexture: {index: 1}}}`.
- **The mesh.** `drawSoftBody(engine, body, options)` returns a `SoftBodyMesh`: `model` (the `PBRModel` it draws with, for visibility, picking and the rest of the model API), `surface`, `sync()` (move it to the body now), `dispose()` and `Symbol.dispose`. `new SoftSurface(body, {uvs})` is the CPU half alone: `vertices` (20 floats a vertex: position and 1, normal and 0, tangent and its handedness, two UV sets, colour), `indices`, `uvs`, `vertexCount` and `update()`, for an app that uploads the vertices itself. `body.particlePositions(target)` fills a `Float32Array` of three numbers a particle without allocating.
- **Errors.** A body with no triangles (a rope, a bare particle set) throws a `TypeError` naming `@margoengine/lines` for ropes; a removed body throws a `MargoError` with code `state`; `uvs` of the wrong length throws a `RangeError`.

## Preview tier contract

GPU-only attachments refuse the small WebGL2 preview during setup with `MargoError` code `unsupported` and a help link. Native WebGPU and the full WebGL2 compatibility layer expose the WebGPU-shaped device these passes need. Use [automatic escalation](../webgl2-compat/README.md#automatic-escalation) with awaited setup to load the full layer when required. Existing real preview routes remain available.

The textured pass uses the same CPU-normalized light direction as constant
materials. Direction magnitude does not change the lighting; its fourth
component still controls intensity.

## PBR rendering (`@margoengine/gltf/pbr`)

Import `margoengine/gltf/pbr` from the `margoengine` package, or `@margoengine/gltf/pbr` from this package alone; the two
are the same module. Its other entries sit beside it: `/pbr-model` (the model classes without the decoders),
`/pbr-instancing`, `/extended-materials`, `/texture-coordinates`, `/asset`, `/scene`, `/prepare`, `/progressive`,
`/worker`, `/splats`, `/lights`, `/physics`, `/interactivity`, `/metadata`, `/material-draw`, `/spec-gloss`, `/dds` and
`/audio`.

Optional WebGPU glTF 2.0 metallic-roughness rendering, separate from the frozen core and stage.

Core + stage must remain below **25,210 bytes gzip**; CI rejects 25,210 bytes and above. Optional loaders, decoder code, workers and Wasm stay outside that measurement.

```ts
import {createStage} from 'margoengine';
import {loadGLTF, type MaterialExtension} from 'margoengine/gltf/pbr';
const stage = await createStage('#viewport', {backend:'webgpu'});
const model = await loadGLTF(stage.engine, '/SciFiHelmet.glb');
const b = model.bounds;
stage.engine.camera.fitToBoundingBox([b[0],b[1],b[2]], [b[3],b[4],b[5]]);
// Call model.destroy() when unloading the model, or stage.dispose() on unmount.
```

A loaded model has `root` (the group every node hangs from), `nodes` (every glTF node, by index), `meshes` (the nodes that draw a triangle primitive, each once, in primitive order) and `primitives`. `@margoengine/gltf`'s `loadGLTF` returns `root`, `nodes` and `meshes` too, so code that loops over `model.meshes` runs on either loader. To cast shadows, `shadows.add(model)` or `shadows.add(model.root)` does the whole model.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { Shadows } from 'margoengine/shadows';

const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/model.glb');
console.log(model.meshes.length); // the drawn nodes, as from the light loader
Shadows.attach(engine).add(model.root); // the root is a group: every node below it casts

model.root.setParent(engine.createMesh()); // root and nodes are the public `Mesh`: parent to and from your meshes, no cast
```

The root and every node are also core's public `Mesh`, the type `engine.createMesh()` returns, so a model parents to a
mesh of yours, or yours to one of its nodes, without a cast:

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';

const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/model.glb');
const turntable = engine.createMesh();
model.root.setParent(turntable); // the whole model turns with it
turntable.setRotation([0, Math.PI / 4, 0]);
const marker = engine.createMesh();
marker.setParent(model.nodes[0]); // and a mesh of yours follows a node of the model
```

`Picking.attach(engine)` from `@margoengine/selection` discovers loader-owned
primitive nodes automatically. `selection.set([primitive.node])` also discovers
their model; explicit `add(model)` remains supported and is deduplicated.
Custom buffer providers still register explicitly. Both consume `model.pickingPrimitives`,
which borrows the current static or GPU-deformed buffers and alpha metadata.
Registration changes no beauty shader, vertex layout or material bindings.

`model.readPickingGeometry()` returns an asynchronous, independently owned CPU
snapshot for `Raycaster.intersectModel(model)` in `@margoengine/bvh`. Static
geometry uses CPU copies; animated geometry is copied from the actual GPU output.
The optional `prepareDeformation` hook encodes the latest pose before reading,
without advancing animation time. Snapshots include world matrices, indices,
material sides and identity (`primitiveIndex` in `model.primitives`, absent for
point and line primitives, and the glTF `nodeIndex` when it has one) captured
with the query,
before any readback. Restoration, disposal or replacement of
an in-flight deformation output invalidates the result and releases staging
buffers. Caller-provided deformation buffers need `COPY_SRC` for CPU snapshots.

Use `import {GLTFAsset} from '@margoengine/gltf/asset'` for accessor decoding
without loading PBR rendering or its shaders. The root export retains the same
constructor; `GLTFDocument` is available as a type from either entry.
`@margoengine/gltf/splats` exports `gaussianSplats` and `readGaussianSplats` ([below](#gaussian-splats-in-gltf-splats)).
A node `scale` with a zero axis, and a `matrix` with zero columns, load in both loaders (glTF 2.0 section 3.5.3): the
node is flattened on that axis, or drawn as nothing when every axis is zero. A matrix whose nonzero columns are
dependent or not orthogonal still throws (`Singular glTF matrix`, `Sheared matrices are unsupported`).

`@margoengine/gltf/texture-coordinates` exports `textureCoordinates` and the `TextureTransform` type (also on the root)
for material extensions that read texture coordinates without loading the renderer.

The native volume tint estimates a slab through `thicknessFactor` in mesh units, times the green channel of
`thicknessTexture` where the material has one (KHR_materials_volume; the map binds slot 20 of the extended shader, so a
transmissive material with a thickness map compiles that variant), and
converts the refracted path to world units before applying Beer-Lambert absorption. A texel of 0 is a thin wall that
absorbs nothing.
Node scale, rotation, shear, reflection and `EXT_mesh_gpu_instancing` affect that path;
`attenuationDistance` stays in world units. This path retains its scalar thickness
approximation per texel and display-space blend (exact only on an HDR target); the transmission pass, the default for
glass files, supplies screen-space refraction and the same chord in linear light. Default normal textures use exactly
neutral half-float texels, including when a live shading hook retains fallback bindings.
Run `npm run test:gpu:native-volume --workspace @margoengine/gltf` after the package
build for 64 analytic slab pixels on each backend, including transmission animated from zero and a thickness map.

#### Animate an opaque material into glass

`KHR_materials_transmission` may start at its default factor of `0`. The physical
parser retains the volume while zero stays on the opaque draw path. Pointer playback
activates the tint and native background capture when the factor becomes positive;
seeking back to zero restores the opaque path. This example builds its own triangle
and animation, with no asset download:

```ts
import {Engine} from 'margoengine/core';
import {parseGLTF, type GLTFDocument} from 'margoengine/gltf/pbr';
import {extendedMaterials} from 'margoengine/gltf/extended-materials';
import {Animation} from 'margoengine/animation';
import {pointerChannels} from 'margoengine/animation/pointer';

const engine = await Engine.create(document.querySelector('canvas')!, {
  camera: {position: [0, 0, 3], target: [0, 0, 0]},
});
const data = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0, 0, 1, 0, 1]);
const doc: GLTFDocument = {
  asset: {version: '2.0'},
  extensionsUsed: ['KHR_materials_transmission', 'KHR_materials_volume', 'KHR_animation_pointer'],
  buffers: [{byteLength: data.byteLength}],
  bufferViews: [{buffer: 0, byteLength: 36}, {buffer: 0, byteOffset: 36, byteLength: 8},
    {buffer: 0, byteOffset: 44, byteLength: 8}],
  accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'},
    {bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR'},
    {bufferView: 2, componentType: 5126, count: 2, type: 'SCALAR'}],
  materials: [{pbrMetallicRoughness: {metallicFactor: 0}, extensions: {
    KHR_materials_transmission: {transmissionFactor: 0},
    KHR_materials_volume: {thicknessFactor: 1, attenuationColor: [0.25, 0.5, 1], attenuationDistance: 1},
  }}],
  meshes: [{primitives: [{attributes: {POSITION: 0}, material: 0}]}],
  nodes: [{mesh: 0}], scenes: [{nodes: [0]}], scene: 0,
  animations: [{samplers: [{input: 1, output: 2}], channels: [{sampler: 0, target: {
    path: 'pointer', extensions: {KHR_animation_pointer: {
      pointer: '/materials/0/extensions/KHR_materials_transmission/transmissionFactor',
    }},
  }}]}],
};
const model = parseGLTF(engine, doc, [data], [], {materials: extendedMaterials});
const animation = Animation.attach(model, {pointers: pointerChannels, loop: false});
animation.playing = false;
animation.seek(1);
console.log(model.primitives[0].material.tint); // [0.25, 0.5, 1]
engine.start();
```

#### Edit a volume's absorption live

A parsed volume material carries `attenuation`, the transmittance through `thicknessFactor` per channel
(`attenuationColor` to the power thickness / `attenuationDistance`), and `opticalDepth`, the same absorption as
`-ln(transmittance)`. The draw reads `opticalDepth`, so a thick, dark slab keeps its colour even where its
transmittance underflows to 0 in float64. Change either while the model draws:

- Set one channel, `material.attenuation[1] = 0.125`: that channel's optical depth becomes `-ln(0.125)` on the next
  read or draw; the channels you did not touch keep their exact parsed depth.
- Replace the array, `material.attenuation = [0.5, 0.25, 1]`: every channel is derived again from the new values,
  a 0 included (an opaque channel, drawn black).
- Set `material.opticalDepth` to your own depths, or to `undefined` to derive them from `attenuation` from then on.
- A transmittance of 1 is depth 0 (that channel absorbs nothing).
- `loadGLTFProgressive` swaps in the textured material when the maps arrive and carries these edits across, so an
  edit made on the factor-only material during streaming stays.

```ts
import {Engine} from 'margoengine/core';
import {parseGLTF, type GLTFDocument} from 'margoengine/gltf/pbr';
import {extendedMaterials} from 'margoengine/gltf/extended-materials';

const engine = await Engine.create(document.querySelector('canvas')!, {
  camera: {position: [0, 0, 3], target: [0, 0, 0]},
});
const data = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
const doc: GLTFDocument = {
  asset: {version: '2.0'},
  extensionsUsed: ['KHR_materials_transmission', 'KHR_materials_volume'],
  buffers: [{byteLength: data.byteLength}],
  bufferViews: [{buffer: 0, byteLength: 36}],
  accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'}],
  materials: [{pbrMetallicRoughness: {metallicFactor: 0}, extensions: {
    KHR_materials_transmission: {transmissionFactor: 1},
    KHR_materials_volume: {thicknessFactor: 1200, attenuationColor: [0.25, 0.5, 1], attenuationDistance: 1},
  }}],
  meshes: [{primitives: [{attributes: {POSITION: 0}, material: 0}]}],
  nodes: [{mesh: 0}], scenes: [{nodes: [0]}], scene: 0,
};
const model = parseGLTF(engine, doc, [data], [], {materials: extendedMaterials});
const glass = model.primitives[0].material;
console.log(glass.attenuation, glass.opticalDepth); // [0, 0, 1] [1663.5..., 831.7..., 0]: 0.25^1200 underflows, its depth does not
glass.attenuation![1] = 0.125;
console.log(glass.opticalDepth); // [1663.5..., 2.079..., 0]: red untouched, green from the edit
glass.attenuation = [0.5, 0.25, 1];
console.log(glass.opticalDepth); // [0.693..., 1.386..., 0]
engine.start();
```

`KHR_node_visibility` sets each node's `visible` flag, also when the extension is required. A hidden ancestor hides the meshes and lights below it; transforms, animation, sockets and cameras keep working. Toggle `model.nodes[index].visible` to change it. `model.clusteredLights()` leaves out lights under hidden nodes. After changing visibility, call `applyGLTFLights(model)` again to refresh the imported sun; if the model no longer has a visible sun, the lighting from before goes back, unless the caller changed it since. `@margoengine/animation/pointer` plays animated visibility (`KHR_animation_pointer`).

Supports base color/alpha, metallic-roughness (G/B), normal maps, occlusion (R), emissive, vertex colors, UV sets 0 to 3, tangents or derivative tangent frames, alpha masking/blending, double-sided materials, GLB/external buffers/images, normalized and sparse accessors. GGX, Smith, and Schlick implement analytical direct lighting with hemispherical ambient fill. Canvas output uses Khronos PBR Neutral tone mapping and sRGB encoding; HDR captures remain linear. Color/emissive textures decode sRGB; other maps remain linear. Images have generated mip chains (an area filter at odd sizes, so no texel is skipped; colour weighted by alpha for `BLEND` base colour maps, so transparent texels give no dark fringes) and honor glTF filtering and wrapping.

The outside-reference test renders all 123 primitives of Khronos MetalRoughSpheresNoTextures with a shared
camera and sun. Against a Sample Viewer PNG, full-frame RGB byte MAE is 1.7865498860677083 on the recorded
RTX A6000; the WebGL2 compatibility layer measures 1.7865447998046875. Native WebGL2 rejects PBR with code
`unsupported`. These are measured error ceilings, not visual parity. The unresolved picture loss, full
settings, source hashes and coverage are in [reproduction steps](../../docs/whitepaper/reproduce.md#batch-160-metallic-roughness).
From a built checkout, with the outside reference PNG already captured:

```sh
node scripts/reference-rendering/fetch-assets.mjs
node scripts/run-with-timeout.mjs --max=5 -- node scripts/reference-rendering/run.mjs
node scripts/run-with-timeout.mjs --max=5 -- node scripts/reference-rendering/run.mjs --compat
```

Loaded triangle materials expose live `side: 'front' | 'back' | 'double'`, initialized from glTF's `doubleSided`.
For example, `model.primitives[0].material.side = 'back'` switches to back-only rendering next frame. Mirrored
nodes and mixed mirrored instances retain local winding. Picking and beauty/auxiliary passes agree on sides;
points and lines ignore triangle sides. Shadow casters retain their existing two-sided policy. `exportModel`
in `@margoengine/exporters` bakes back-only winding and normals into glTF-compatible geometry.

Set `primitive.material.wireframe = true` to draw triangle edges as one-pixel WebGPU lines. The flag is live,
defaults to false, and applies to beauty, auxiliary, transparency, capture and shadow passes, including groups,
instances and deformed vertices. Each edge draws once per primitive, so a shared edge blends like any other on
transparent surfaces. Points and existing lines keep their topology. Lines ignore triangle face culling and
polygon bias. Edge index buffers are allocated on first use, reused across toggles, and released on restoration
or disposal. Picking, CPU snapshots and glTF export retain the original filled triangle geometry; glTF has no
wireframe material flag. Directional sources registered with `Shadows.add(source, {static: true})` require the
existing `Shadows.invalidate()` call after a live toggle; automatically cached casters update themselves.

Cut-outs keep their density in the distance: the mip chain of a `MASK` base colour map (uncompressed, sampled with
mips) is built on the GPU so each level passes the material's cutoff for the same share of texels as the full image,
the nearest share that level's texels allow (Castano, "Computing Alpha Mipmaps", 2010). Colour is averaged in linear
light weighted by alpha, so transparent texels lend no colour to leaf edges, and every texel of an odd-sized image is
counted. The chain is fitted to the material's cutoff and base alpha at load; the same image under another cutoff gets
its own copy. Nothing to set.

`primitive.material.renderState` supplies beauty-only blend/depth overrides, polygon bias, stencil face states,
masks/reference, `colorWrite`, `alphaToCoverage` (MASK materials on a multisampled target: edges cut by sample coverage) and `blendSpace` (`'linear'`: a BLEND material on a display-encoded target mixes in linear light from the native glass snapshot, one pass break and target copy per surface; default `'display'`; KB3148b; a transparency hook with `linearLayers`, such as `@margoengine/oit`'s `OIT`, takes it order-independently, KB3148d). Bias defaults to literal WebGPU values; `depthBiasMode: 'away'` keeps positive
offsets away from the camera across main reverse-Z and forward-Z device views. `stencilReference` is live per draw
and reuses pipelines. Native front/back stencil states follow raster winding. Different face operations temporarily
use the original primitives instead of winding-normalized static batches; symmetric state restores batching.
Stencil requires a stencil attachment;
`StencilBuffer` from `@margoengine/materials` supplies one for the scene when needed. Auxiliary/capture replays,
picking and shadows retain their existing behavior. See the [material controls](../materials/README.md#polygon-offset-and-stencil)
for constructor options, target boundaries and transmission behavior. glTF export omits these render controls.

`loadGLTF` automatically decodes `KHR_draco_mesh_compression` primitives and
`EXT_meshopt_compression` and `KHR_meshopt_compression` buffer views and `KHR_texture_basisu` textures using `@margoengine/decoders`, installed as
a dependency. Draco workers and Wasm start only when compressed primitives are
encountered and are released after decoding, including on failure or cancellation.
Meshopt decoding is synchronous and cached per buffer view, including views used
by skin, morph and animation accessors. Unknown required extensions still fail.
Both meshopt names support marked fallback buffers and URI-less placeholders.
Marked fallback files are not fetched; compressed views supply their bytes instead.
An unmarked, absent fallback requires the matching compression extension to be
required. A buffer or view cannot declare both names. Normal loads need no decoder
configuration:

```ts
import {Engine} from 'margoengine/core';
import {loadGLTF} from 'margoengine/gltf/pbr';

const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/model.glb');
console.log(model.primitives.length);
engine.render();
model.dispose();
engine.dispose();
```

For in-memory JSON or GLB bytes, use `await parseGLTFAsync(engine, input)` or pass an options object as the third
argument, for example `{buffers, signal, draco, ktx2}`. Both forms decode embedded PNG/JPEG and KTX2 images;
external buffers and images resolve against the `baseURL` option (`{baseURL: 'https://cdn.example.com/models/car.gltf'}`); a file in memory has no location, so without it an external URI is refused with a coded error and nothing is fetched. Passing `undefined` as the third argument alone behaves like
omitting it. Decoded bitmaps close with the model, or before rejection on decode, size-limit, cancellation or attachment
failure.

The positional `await parseGLTFAsync(engine, input, buffers, images, {signal, draco, ktx2})` overload keeps supplied
ordinary bitmaps and decodes embedded KTX2 when needed. Passing `undefined` for buffers with a fourth or fifth argument
retains this positional behavior. Use the no-options/options-object form for automatic ordinary image decoding.
`@margoengine/gltf/pbr-model` holds `PBRModel`, `PBRDrawRun`, `GLTFAsset`, `parseGLTF`, `parsePreparedPBR`, `closeImages`,
`textureTransform`, `textureCoordinates` and every type, and reaches no decoder module. A bundler copies the Draco and
Basis Wasm when it reads a module that names them, used or not, so import from `/model` in code that loads no compressed
file. Only the package root names them; a Draco or KTX2 file reached any other way is refused with `unsupported`, unless
`decoders.decoderModule` says where they are:

```ts
import {GLTFAsset} from 'margoengine/gltf/pbr-model';
const doc = await (await fetch('/model.gltf')).json();
const bytes = new Uint8Array(await (await fetch('/model.bin')).arrayBuffer());
const asset = new GLTFAsset(doc, [bytes], undefined, {decoderModule: () => import('margoengine/decoders')});
await asset.decode();
```

The existing `parseGLTF(engine, input, buffers, images)` remains synchronous for
uncompressed assets, and for meshopt assets when you pass the decoder as
`decoders: { meshopt }`; the built-in meshopt decoder loads on demand in
`loadGLTF`, `parseGLTFAsync` and `asset.decode()`, so an app that never loads a glTF does not bundle it. Draco input directs callers to the async API.
Both async APIs accept `{signal}`, an optional reusable `draco` decoder with a
`decode` method, and an optional `ktx2` decoder with a `transcode` method. A supplied decoder stays owned by its caller. The default Draco
decoder requires browser module workers; server callers can supply a decoder.

Images passed to `parseGLTF(engine, input, buffers, images)`, `parsePreparedPBR` or the positional
`parseGLTFAsync(engine, input, buffers, images)` belong to the call from then on: the model closes each
`ImageBitmap` at `dispose()`, and a call that throws closes them before it throws, whatever failed. To keep using a
bitmap after the model, pass a model's `shareImages()` or a fresh `createImageBitmap` copy.

Draco attributes and indices populate the original accessors, preserving skin and
morph data and leaving attributes outside the compression map on the usual path.
Normalized integer UVs, colors and extra channels are converted once according to
their accessor metadata; decoding leaves the caller's glTF document unchanged.

KTX2 transcodes are lazy, preserve every mip level, and choose BC7, ASTC, ETC2 or
RGBA8 from the device's enabled features. Color/emissive roles use sRGB formats;
data maps use linear formats. Loader-owned workers terminate after decoding,
including failure and abort. Retained mip bytes support device restoration without
another transcode. `KHR_texture_basisu.source` takes precedence over a PNG fallback.
The positional `parseGLTFAsync` overload decodes embedded/data-URI KTX2; use the options-object overload or `loadGLTF`
for external images.
Synchronous `parseGLTF` also accepts already decoded `GLTFImage` blueprints.

`KHR_texture_transform` supports offset, rotation, scale, and the overriding UV set
on all five PBR maps. UV0 and UV1 already share the fixed 80-byte vertex layout. A draw fetches only the parts of that vertex its finished shader reads, so a material with no maps
reads position, normal and, while `vertexColors` is on, colour. An input the shader reads only as `.xyz`, such as
position and normal, is fetched as three floats on every draw. Instanced draws (`createInstancedMesh`) fetch less again:
no instance UV row when no map reads it, and no colour when every vertex colour is white (the shader reads the
constant 1, the same value). Nothing to set.
Nonidentity transforms append affine rows to group 3 alongside any caller material
factors. Identity transforms and ordinary UV0 materials retain the exact original
shader, 400-byte frame, and groups 0/1. Normal maps derive their tangent frame from
transformed or secondary UVs; alpha-masked directional shadows use the same mapping.
Optional material maps support the same transform through `materials.install()`.
`textureCoordinates(info)` exposes the validated UV selection and packed affine rows;
caller-owned clearcoat/transmission textures accept a glTF-style `transform` option.

`KHR_animation_pointer` is accepted when required. gltf/pbr loads the pointer channels as data; `Animation` from
`@margoengine/animation`, given `pointerChannels` from `@margoengine/animation/pointer`, plays them on the model's live
values (node transforms and weights, material factors and
texture transforms, `model.lights`, `model.cameras`, node visibility) and lists the pointers it skips in
`animation.warnings`. Lights and cameras are data: hand them on after each update.

Copy the included [pointer-show.glb](test/fixtures/pointer-show.glb) into your app's public folder to run
this example. It contains a triangle, perspective camera and directional sun, all animated by pointers.

```ts
import {createStage} from 'margoengine';
import {applyGLTFLights, loadGLTF, viewGLTFCamera} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {pointerChannels} from 'margoengine/animation/pointer';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/pointer-show.glb'); // extensionsRequired: ['KHR_animation_pointer']
const animation = Animation.attach(model, {pointers: pointerChannels});
animation.playing = false;
animation.seek(0.5); // writes material factors, light and camera values
viewGLTFCamera(model, 0); // the animated yfov
applyGLTFLights(model); // the animated sun; pass {clustered} for point and spot lights
```

`loadGLTF` and `parseGLTFAsync` shade a file that uses clearcoat, transmission, IOR, volume, dispersion, sheen, specular, iridescence, anisotropy, diffuse transmission, volume scatter or a bump map with the physical renderer by default: they import `extendedMaterials` from `@margoengine/gltf/extended-materials` on first need, so an app whose files never use those extensions ships none of its WGSL. Pass `{decoders: {materials: false}}` to keep the base shader (the extensions are then ignored, as glTF allows), or your own `extendedMaterials`. For synchronous parsing, pass `{materials: extendedMaterials}` as `parseGLTF`'s fifth argument. A file whose materials declare `KHR_materials_transmission` (factor 0 included, for pointer animation) also gets the screen-space transmission pass by default: they import `screenTransmission` from `@margoengine/gltf/transmission`, one pass per scene shared by its glass models (depth writes on, gone with the last of them), so glass refracts and blurs what is behind it. A file that also uses `KHR_materials_volume` gets the pass too: it applies Beer-Lambert to the light behind in linear terms along the refracted chord through the slab (`thicknessFactor` over the cosine of the refracted ray, in world units), where the tinted blend multiplies display-encoded values and is up to 22 levels off on a canvas (`docs/limits.md`). `{decoders: {transmission: false}}` keeps the tinted blend, exact on an HDR target only; synchronous `parseGLTF` takes `{materials: extendedMaterials, transmission: screenTransmission}`. The imported metadata also stays available for explicit `@margoengine/materials` installation, whose lobes replace the physical renderer for the materials they cover. Constructed `@margoengine/materials` meshes retain their live material and UV-transform layout automatically.

`KHR_materials_dispersion` is accepted when required. Its factor is validated and
retained as `primitive.material.dispersion` even without a materials decoder;
it defaults to 0 and accepts finite non-negative values, including values above 1.
With `extendedMaterials`, declaring the extension reserves the physical frame even
at 0. Chromatic refraction is visible through `@margoengine/materials/transmission`
when transmission and volume thickness are positive. Dispersion alone does not
reserve transmission. The factor remains live, and 0 preserves the existing
refraction output. Native transmission's volume tint reads
`KHR_materials_volume.thicknessTexture` (green channel) with `thicknessFactor`; the explicit
`@margoengine/materials` installation route samples it for refraction too.

The scene-copy refraction pass is `Transmission` from `@margoengine/gltf/transmission`, its own entry so a load without
glass never downloads it; `@margoengine/materials/transmission` re-exports the same class. `loadGLTF` and
`parseGLTFAsync` attach one for glass files on their own (above); attach your own to choose its options, and adding a
model to it replaces that model's default pass. It copies the scene into a
mip chain on frames where a hooked surface draws and refracts, blurs by roughness and attenuates through the volume
behind each transmissive primitive of the models it is given:

```ts
import { Engine } from '@margoengine/core';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { Transmission } from '@margoengine/gltf/transmission';

const engine = await Engine.create(document.querySelector('canvas')!);
const glass = Transmission.attach(engine);
glass.add(await loadGLTF(engine, '/glass.glb'));
```

It needs no post effect. It reads the view's scene capture: an HDR `PostStack` target as light, or a display-encoded
one (an LDR `PostStack`, or the native glass capture gltf/pbr keeps for glass on the canvas) through the inverse of the
display transform, Khronos PBR Neutral then sRGB, so the copy holds scene light either way and clear IOR 1 glass shows
exactly what is behind it. Display white reads as the least light that shows as white (`neutralWhite` in
`shared/display-inverse.js`, about 13.5), so rough glass over a clipped white background blurs it brighter than an HDR capture
would. A view with no capture (an environment probe face, a `createRenderer` pass) keeps the tinted blend.

The default pass, and the opt-out for one load:

```ts
import { Engine } from '@margoengine/core';
import { loadGLTF } from '@margoengine/gltf/pbr';

const engine = await Engine.create(document.querySelector('canvas')!);
await loadGLTF(engine, '/glass.glb'); // refracts and blurs: the default screen-space pass
await loadGLTF(engine, '/glass.glb', { decoders: { transmission: false } }); // the tinted blend
```

`Transmission.attach(engine, {depthWrite: true})` draws OPAQUE and MASK glass as a surface: unblended, writing depth,
so a glass surface hides the glass behind it (a solid sphere's back faces and their highlights) in any draw order, and
water, fog and OIT later see the glass depth. BLEND glass stays blended and writes none. The scene copy holds the
opaque scene only, so glass seen through glass shows what is behind both. Default `false`, `order` default 3:

```ts
import { Engine } from '@margoengine/core';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { Transmission } from '@margoengine/gltf/transmission';

const engine = await Engine.create(document.querySelector('canvas')!);
const solid = Transmission.attach(engine, { depthWrite: true });
solid.add(await loadGLTF(engine, '/glass.glb'));
```

Transmission hook (`model.setTransmission(hook)`, `PBRTransmission` in `@margoengine/gltf/pbr`): the hook's
`declarations`, `bindings`, `targets` and `begin` draw the model's transmissive primitives in its own pass, and its
optional `takes(context)` says per view whether it does; where it returns false those primitives keep the tinted blend
in the beauty pass. Its optional `depthWrite` asks for the unblended, depth-writing OPAQUE and MASK draws above, and
`begin()` must then open a writable depth attachment.

`loadGLTF(engine, url, {optimize: true})` runs the import step of `@margoengine/geometry/optimize` on each opaque primitive
as it packs: the same triangles in the order the vertex cache and early depth test read fastest, with `BLEND` primitives
left in the file's order. It needs `@margoengine/geometry`, takes load time, and keeps a load on the main thread. A
file built with `margo-convert` is already in this order, so leave it off there.

The optional `/worker` entry exposes `loadGLTFInWorker` and `parseGLTFInWorker`. Ordinary assets parse and pack in a worker. Automatic Draco/KTX2 inputs transfer their source buffers back before codec work, then decode on the GPU-owning thread; custom decoders or `fetch` keep the entire load there. The `/progressive` loader exposes `ready` and `complete`; it streams Draco and meshopt files too ("Compressed files and levels of detail" below), and its `textures` option streams KTX2 mip levels ("Texture mip streaming" below). `maxDownloadBytes`, `maxNodes`, allowed resource URLs and abort signals remain enforced; `maxDownloadBytes` counts the root JSON/GLB file together with its fetched and data-URI resources.

In a multi-view frame, a model draws only the nodes in the view's layers, and each view keeps its own camera uniforms
even when one command encoder records several views or probe faces. Buffers released mid-draw (a callback that
disposes the model) stay valid until the frame is submitted.

The loader passes declared vertex/index counts (up to 16,777,216 vertices a primitive, loaded as parts like any
other), accessor widths and the remaining decoded-data budget (4x `maxDownloadBytes`, whose default is 512 MiB) into
Draco; `@margoengine/decoders` outputs at most 256 MiB per decode. The default decoder rejects oversized
actual geometry before allocating output arrays, including topology without an
index accessor. It still needs to decode internal Wasm geometry before reading
those counts. Custom `draco.decode` hooks should honor the supplied `limits`;
the loader also validates returned data before constructing GPU resources.

`parsePreparedPBR(engine, document, geometry, images)` accepts a static glTF-style scene/material document and per-mesh arrays of `PreparedGeometry` (`vertices: Float32Array`, `indices: Uint32Array`). Vertices use the existing 80-byte layout: position4, normal4, tangent4, UV0+UV1, color4. Arrays are validated and retained without repacking; keep them immutable until destruction, or replace them with `model.writeGeometry(geometry, range?)`. This path has no accessors, skins or animations and is used by the separate `@margoengine/blender` loader. Existing glTF loading and animation APIs are unchanged.

`model.writeGeometry(geometry)` takes one `PreparedGeometry` per entry of `model.primitives` and swaps them in place: GPU buffers are rewritten while the new data fits and reallocated at twice their size otherwise. With `range` (`{start, count}` in vertices) only those vertices changed: vertex and index counts stay and only that range uploads (pass new array objects when positions moved, so BVH and selection caches keyed on them refresh). Nodes, materials and plugin registrations stay; static batches are retired and edited primitives cast dynamic shadows. Skinned, morphed and `shareBuffers` primitives are refused, and `createRenderer` replicas keep their original geometry. `@margoengine/materials` meshes wrap it as `mesh.setGeometry`.

Transmissive materials honour their maps on the default path too: a black half of a `transmissionTexture` hides the light behind it, and `metallicRoughnessTexture`, base colour, sheen, clearcoat and iridescence all change how much passes. That takes a second textured draw per glass surface; [docs/limits.md](../../docs/limits.md) has the measured cost.

### Anisotropic texture filtering

Set `maxAnisotropy` when a PBR model needs sharper texture sampling at a grazing angle, for example
on painted hull plates or a long row of deck surfaces. The option accepts integers from 1 to 16
and defaults to 1. It uses the device's anisotropic sampler for textures with multiple resident
levels and trilinear glTF filtering. Nearest sampling and samplers restricted to the base level keep
their authored behavior. The fallback that packs base maps to fit the device's texture-unit budget
uses its manual isotropic filtering. The WebGL2 compatibility layer uses anisotropy when the device
exposes the extension. The asset retains this setting on device restore.

```ts
import { createStage } from 'margoengine';
import { loadGLTF } from 'margoengine/gltf/pbr';
const stage = await createStage('#viewport', { backend: 'webgpu' });
await loadGLTF(stage.engine, '/models/ship.glb', { maxAnisotropy: 8 });
```

`model.setAnisotropy(material, level)` raises one material's level above the asset's after load (1 to 16; the
primitives that use it bind again), for the few surfaces that need it, such as hair and lash cards seen edge on, whose
strands and gaps trilinear filtering averages into one sheet. `addPerson` from `@margoengine/humans` sets 16 on hair cards.

```ts
import { createStage } from 'margoengine';
import { loadGLTF } from 'margoengine/gltf/pbr';
const stage = await createStage('#viewport', { backend: 'webgpu' });
const model = await loadGLTF(stage.engine, '/models/person.glb');
const hair = model.primitives.find((p) => p.material.name === 'Hair_Transparency')?.material;
if (hair) model.setAnisotropy(hair, 16);
```

[W3C WebGPU sampler descriptor](https://www.w3.org/TR/webgpu/#dictdef-gpusamplerdescriptor)
· [Khronos glTF 2.0 texture samplers](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#reference-sampler)

### Environment and sky light by default

A model takes its scene's image-based light by itself, as core meshes do and as three.js lights every model from
`scene.environment`: diffuse light and reflections blurred by each material's roughness. The scene's
`EnvironmentLighting` from `@margoengine/environment` (the `'environment:lighting'` plugin, the default name) comes first;
without one, a `Sky` from `@margoengine/sky` that lights the scene (`lighting.ambient`, or `environment`). The model joins
on its next draw and leaves when that light goes or the model is disposed; `lighting.add(model)` and `sky.add(model)` are
no longer needed. An ambient given to the model itself (`lighting.add(model)`, `probes.add(model)`, or `sky.add(model)`
with another sky) takes the scene's place, one ambient per shader as on core meshes; an EnvironmentLighting attached
under another `name` is not joined, so add it to the model. `model.sceneSky = false` keeps the built-in ambient (a fixed
sky and ground gradient). Default true.

```ts
import { Engine } from '@margoengine/core';
import { EnvironmentLighting } from '@margoengine/environment';
import { loadGLTF } from '@margoengine/gltf/pbr';

const engine = await Engine.create(document.querySelector('canvas')!);
await EnvironmentLighting.load(engine, '/examples/assets/skinning-ik-workshop.hdr');
const lantern = await loadGLTF(engine, '/examples/assets/khronos/Lantern/Lantern.glb');
// Lit by the workshop's light from its first frame, with no lighting.add(lantern).
```

```ts
import { Engine } from '@margoengine/core';
import { Sky } from '@margoengine/sky';
import { dayPreset } from '@margoengine/sky/day-presets';
import { loadGLTF } from '@margoengine/gltf/pbr';

const engine = await Engine.create(document.querySelector('canvas')!);
Sky.attach(engine, dayPreset('overcast'));
const lantern = await loadGLTF(engine, '/examples/assets/khronos/Lantern/Lantern.glb');
// Lit by the overcast sky from its first frame. To leave it with the built-in ambient instead:
// lantern.sceneSky = false;
```

`KHR_materials_specular` and `KHR_materials_ior` reach every light: direct, `Clustered` local lights, `EnvironmentLighting`, `LightProbes` and sky ambient. A lighting hook reads them as `s.f0` and `s.sw`; on shaders without those fields `lightPBR` writes 0.04 and 1 in their place.

Attach animation with the separate animation package. Register this model with `ssao.add(model)` to include its mapped normals and ambient lighting in SSAO. Neither extension is imported by this package. Disposal and device restoration retain CPU asset blueprints.

Optional consumers use one weak triangle-source registry across separately bundled packages. Inspector and line helpers use bind-pose positions/normals with current transforms; static spatial queries and shadow mesh registrations also retain loader-owned primitives. `mesh.geometry` remains null, so core does not receive a second drawable. Physics fits static primitive nodes or a geometry-free model root's descendants without changing the hierarchy; skinned or morphed meshes require explicit colliders. glTF export retains supported skin/morph attributes. Disposal clears registry entries, and reused mesh slots cannot inherit them.

`model.raw` borrows one live GPU record per primitive (`vertex`, `index`, `count`,
`stride: 80`, node and alpha metadata), including current deformation. `bounds`
scans bind-pose CPU positions through current node matrices. Fit these bounds
through `camera.fitToBoundingBox`; the frozen stage's `fit(meshes)` and internal
raw adapter continue to support core geometry only. Active deformation requires
the asynchronous pose snapshot for accurate CPU raycasts.

#### Drawing a model into your own render pass (`createRenderer`)

`model.createRenderer(device)` returns a `PBRDeviceRenderer` that appends the model's PBR draws to a render pass you
already opened (a stereo eye, another device, your own target). `draw(context, pass, view, options)` returns the pass
that is open afterwards; keep recording on it. Glass (`KHR_materials_transmission`) on a display-encoded target (any
format but `rgba16float`) needs the light behind each surface in linear values, and only you can end and reopen your
pass, so lend it `options.snapshot`: end the pass, write the colour drawn so far into `target` (same size and format,
single-sample; resolve a multisampled pass first) and return the pass reopened with `loadOp: 'load'`. Without it glass
multiplies and adds in the stored values, exact only on an `rgba16float` target; a bright highlight over a bright
background then comes out too bright (KB2281: 197 of 255 against 143). Default: unset.

```ts
import {Engine} from 'margoengine/core';
import {parseGLTF, type GLTFDocument} from 'margoengine/gltf/pbr';
import {extendedMaterials} from 'margoengine/gltf/extended-materials';

const engine = await Engine.create(document.querySelector('canvas')!, {
  camera: {position: [0, 0, 1], target: [0, 0, 0]},
});
const data = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
const doc: GLTFDocument = {
  asset: {version: '2.0'},
  extensionsUsed: ['KHR_materials_transmission'],
  buffers: [{byteLength: data.byteLength}],
  bufferViews: [{buffer: 0, byteLength: 36}],
  accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'}],
  materials: [{emissiveFactor: [0.1, 0.15, 0.2], extensions: {KHR_materials_transmission: {transmissionFactor: 1}}}],
  meshes: [{primitives: [{attributes: {POSITION: 0}, material: 0}]}],
  nodes: [{mesh: 0}], scenes: [{nodes: [0]}], scene: 0,
};
const model = parseGLTF(engine, doc, [new Uint8Array(data.buffer)], [], {materials: extendedMaterials});
engine.render();

const device = engine.gpu!, format: GPUTextureFormat = 'rgba8unorm', size: [number, number] = [256, 256];
const color = device.createTexture({size, format,
  usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING});
const depth = device.createTexture({size, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT});
const renderer = model.createRenderer(device);
const encoder = device.createCommandEncoder();
const context = {
  backend: 'webgpu' as const, device, encoder, format, width: size[0], height: size[1], camera: engine.camera,
  color: color.createView(), depth: depth.createView(), bindings: [], shader: '', indirect: false, delta: 0,
  descriptor: {layout: 'auto', vertex: {module: device.createShaderModule({code: ''})},
    depthStencil: {format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less-equal'},
    multisample: {count: 1}} as GPURenderPipelineDescriptor,
  draw() {},
};
const open = (first: boolean) => encoder.beginRenderPass({
  colorAttachments: [{view: context.color, loadOp: first ? 'clear' : 'load', clearValue: [0.5, 0.5, 0.5, 1],
    storeOp: 'store'}],
  depthStencilAttachment: {view: context.depth, depthLoadOp: first ? 'clear' : 'load', depthClearValue: 1,
    depthStoreOp: 'store'},
});
// The view matrix of a camera at z = 1 looking at the origin.
const view = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -1, 1];
renderer.prepare(context);
const pass = renderer.draw(context, open(true), view, {
  snapshot(current, target) {
    current.end();
    encoder.copyTextureToTexture({texture: color}, {texture: target}, size);
    return open(false);
  },
});
pass.end();
device.queue.submit([encoder.finish()]);
renderer.dispose();
```

#### Mixed core/PBR scene helpers

Import the optional `@margoengine/gltf/scene` entry for camera fitting and
raw GPU records across core geometry and loaded glTF/FBX models:

```ts
import {createStage} from 'margoengine';
import {box} from 'margoengine/core';
import {loadGLTF, type MaterialExtension} from 'margoengine/gltf/pbr';
import {getSceneBounds, fitScene, gatherSceneBuffers} from 'margoengine/gltf/scene';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/SciFiHelmet.glb');
const coreMesh = stage.engine.createMesh().setGeometry(box());
const roots = [model.root, coreMesh];
fitScene(stage.engine, roots, {duration: 0.3, padding: 1.1});
const bounds = getSceneBounds(stage.engine, roots);
const buffers = gatherSceneBuffers(stage.engine, roots);
```

Each selected root includes its descendants. Overlapping selections visit each
node once. Hidden meshes and meshes under hidden ancestors are excluded by
default; `{visibleOnly: false}` includes them. Frustum culling does not affect
selection. Bounds scan actual CPU positions under current world transforms;
skinned/morphed positions remain the bind pose. Empty bounds throw `No geometry`.
`fitScene` returns the bounds used and accepts `aspect`, `duration`, and `padding`;
aspect defaults to the displayed canvas dimensions, falling back to its size.

`gatherSceneBuffers` returns one record per core node or PBR primitive, preserving
distinct nodes/primitives even when they share GPU buffers. Records include
`kind`, `node`, a borrowed world `matrix`, `vertex`, `index`, index `count`, and
`indexFormat: 'uint32'`. Core records have `stride: 24`, `geometry`, and the shared
batch `instance` buffer. That instance buffer reflects the last render and does
not provide a stable instance offset for an individual node. PBR records have
`stride: 80`, primitive identity, and alpha/UV metadata.

These records borrow existing resources: do not destroy their buffers or modify
their matrices. Requery after animation or device restoration to obtain current
buffers; gathering does not encode animation, upload geometry, or read back the
GPU. An empty selection returns `[]`; WebGL2 returns `null`. Foreign/disposed
roots and unavailable GPU resources report errors. The frozen `Stage.fit` and
internal facade adapter retain their original contracts.

`model.lods` lists a file's `MSFT_lod` objects (`node`, `levels`, `screenCoverage`): the level nodes load though no scene names them, under the first level's parent, hidden, until `LOD.fromModel` from `margoengine/lod` drives them.

Register with `shadows.add(model)` and `clustered.add(model)` for optional directional shadows and local PBR lights, including the current skinned vertex buffer. `addLighting()` accepts an optional shader/binding hook without importing these packages. `shadowPrimitives` exposes current opaque/masked GPU geometry to depth consumers; blended materials are omitted. A material's `displacement` (materials' `displacementMap`: its feature uniform, view and sampler) is passed on with each of its primitives so depth passes displace them as the beauty pass does (`shared/displacement.js`).

`primitive.material.shading` accepts one `LightingEffect` for that material's
surface shader and group 2 bindings. Constructed materials use it so geometry
groups can share a model while retaining separate textures and shading. It
composes before `addLighting()` effects and applies to beauty, g-buffer,
ambient and capture draws; its resources must remain in the selected entry
point's static resource interface. `extension.lighting: false` suppresses
scene lighting while retaining the material's own shading. Callbacks own their
resources and must recreate them after device restoration. Cross-device
renderers reject local shading until the caller recreates it for that device;
same-device renderers can reuse it. Its optional `lit(code)` rewrites the shader
after the `addLighting()` effects are composed in (materials' Lambert and Phong
put their own BRDF in clustered's light loop there); returning `code` changes
nothing.

`model.selectVariant(index)` picks a `KHR_materials_variants` look, and `model.selectedVariant` reads it back (`undefined` for the file's default). `model.ownedMeshes` is every mesh the model built, with its root and nodes; a mesh you parented to a node is yours and is not in it.

`model.setAlphaMode(material, mode, cutoff?)` changes a material's alpha mode after load, as if the file had said it
(`'OPAQUE'`, `'MASK'` at `cutoff`, default the material's own, or `'BLEND'`), and binds its base colour map's mip chain
for that mode: a MASK chain keeps cut-out coverage per level (Castano 2010), a BLEND chain averages colour by alpha.
Writing `material.settings[0]` alone keeps the chain it loaded with, whose scaled alpha overstates a blend's coverage.

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/examples/assets/khronos/AlphaBlendModeTest/AlphaBlendModeTest.glb');
const cut = model.primitives.find((p) => p.material.settings[0] === 1)!.material;
model.setAlphaMode(cut, 'BLEND'); // its coverage blends instead of cutting at the cutoff
```

#### Ghosted parts and x-ray cutaways (`@margoengine/gltf/ghost`)

`ghost(model, targets, options)` fades parts of a loaded model, at run time, from their own opaque look to a see-through
shell, so what they enclose reads at full shading: a locomotive's body over its machine room, a housing over its gears.
`targets` is the nodes or materials whose primitives it takes, or a test `(primitive) => boolean`. Animate `fade`, 0
(the parts exactly as loaded) to 1 (the full shell); `set()` changes any option live. Each part draws a blending copy
of its material, so a part sharing that material elsewhere is untouched, and `fade = 0` or `dispose()` puts the model's
own materials and extensions back: the frame and the shadow map come back byte for byte. Every kind of material the
loader makes ghosts the same way: a copy of glass (`KHR_materials_transmission`, with its volume and dispersion) draws
as a plain blended surface, since transmission would show what is behind through its own pass whatever the shell's
opacity; clearcoat, sheen, specular, MASK cut-outs and the rest keep shading the shell.

```ts
import {Engine} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {ghost, XRAY} from 'margoengine/gltf/ghost';
import {OIT} from 'margoengine/oit';
const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/examples/assets/khronos/Lantern/Lantern.glb');
const shell = ghost(model, [model.nodes[0]], {...XRAY, fade: 0});
OIT.attach(engine).add(model); // overlapping shells blend the same in any order
const start = performance.now();
engine.onFrame(() => (shell.fade = Math.min(1, (performance.now() - start) / 2000))); // paint to x-ray in 2 s
// Later: shell.dispose(); the parts draw as loaded again.
```

| Option | Default | What it does |
| --- | --- | --- |
| `fade` | 1 | How far the ghost is applied: 0 the model's own look (no override), 1 the full shell. |
| `opacity` | 0 | The shell's opacity where it faces the camera. 0 with no `edge` is a plain fade-out. |
| `edge` | `opacity` | The opacity at the silhouette, where the surface turns edge on. |
| `power` | 3 | Opacity runs from `opacity` to `edge` along (1 - abs(n.v))^power. |
| `saturation` | 1 | 1 keeps the shell's colours, 0 greys them. |
| `color`, `tint` | `[1, 1, 1]`, 0 | Linear RGB the shell's colour moves toward, and how far. |
| `rim` | 0 | Light in `color` the silhouette gives off, weighted like `edge`: an outline that reads on black paint too. |
| `side` | the material's | `'front'` hides the shell's far wall; `'double'` shows both walls. |

`XRAY` is a technical-cutaway look to spread into the options: opacity 0.06 face on, 0.7 at the silhouette, power 2.5,
saturation 0.15, tinted 40% toward `[0.45, 0.75, 1]`, with a rim of 0.6 in that colour. The look follows the illustration literature: a ghosted surface
stays opaque near its outline and clears in its middle (Diepstraten, Weiskopf and Ertl, "Transparency in Interactive
Technical Illustrations", Computer Graphics Forum 21(3), 2002), silhouettes lie where the view and normal turn
perpendicular (Kruger, Schneider and Westermann, "ClearView", IEEE TVCG 12(5), 2006), the falloff takes the shape of
Schlick's Fresnel term (Computer Graphics Forum 13(3), 1994), and the context is kept, faded, instead of cut away
(Feiner and Seligmann, "Cutaways and ghosting", The Visual Computer 8(5-6), 1992; Viola, Kanitsar and Groller,
"Importance-Driven Feature Enhancement in Volume Visualization", IEEE TVCG 11(4), 2005; Bruckner, Grimm, Kanitsar and
Groller, "Illustrative Context-Preserving Exploration of Volume Data", IEEE TVCG 12(6), 2006). The rim draws the
outline as light of its own, as technical illustration gives edges a tone of their own whatever the surface's shade
(Gooch, Gooch, Shirley and Cohen, "A Non-Photorealistic Lighting Model for Automatic Technical Illustration", SIGGRAPH
1998): on a near-black shell the edge colour alone would stay black.

Depth and order: the shell blends after the opaque parts and writes no depth, so everything inside shows through it.
Without OIT, shells sort back to front per primitive (two overlapping shells composite in depth order whatever the file
order); the two walls of one closed shell do not sort against each other, so pass `side: 'front'` or add the model to
`@margoengine/oit`, which blends any overlap in any order. Shadows: the shell stops the share of light its face-on
opacity does, `1 - fade x (1 - opacity)`, so the light reaches what it encloses as it fades; at opacity 0 and fade 1 it
casts nothing. Under `Shadows.attach(engine, {colored: true})` that share is a smooth fraction of the light, drawn in the
coloured map's tint pass as fractional visibility (Lokovic and Veach, "Deep Shadow Maps", SIGGRAPH 2000; coverage lets
the rest through unfiltered, Enderton, Sintorn, Shirley and Luebke, "Stochastic Transparency", I3D 2010), and the shell
leaves the depth map; a plain map keeps it as hashed coverage (Wyman and McGuire, "Hashed Alpha Testing", I3D 2017),
which shows grain where the penumbra is narrow. Use `colored: true` for a clean fade. Crisp outline strokes on
the shell or the inner parts come from `@margoengine/selection` (`XRaySelection`). `npm run test:gpu:ghost` checks
all of this on a GPU.

`model.setPrimitiveMaterials` takes a `PBRMaterial` object as well as a material index: a copy of a primitive's material
with other settings draws in its place, and passing the old object back restores it.

#### Primitives of any size (scans)

A primitive with more vertices than `maxPartVertices` (default 262,144: 20 MiB of 80-byte vertices, inside every
device's storage binding, the WebGL2 layer's included) loads as several parts of its node, up to 16,777,216 vertices a
primitive. Triangles go in Morton order of their centres, so each part is a compact piece of the surface with tight
bounds, and are cut greedily: shared vertices stay shared inside a part, and only those on a cut are copied (0.37% on
a 1,001,000-vertex grid). Blended primitives keep the file's triangle order. Each part is an ordinary `PBRPrimitive`
with the same node, material and `definition`, and `part` says which it is; drawing, frustum culling, picking,
`@margoengine/exporters` (one primitive per part, same material) and `@margoengine/lod` levels (simplified as one
surface, then split again) work part by part. Skinned and morphed primitives split the same way (strand hair on a
rigged character, a dense scanned body): skinning and morphing are per vertex (glTF 2.0 sections 3.7.3 and 3.7.2.2), so
each part reads `JOINTS_n`, `WEIGHTS_n` and its morph target deltas at the file vertices `part.vertexMap` names, keeps
the node's skin, morph weights and material, and `@margoengine/animation` deforms it exactly as it deforms the same mesh
split by hand into one primitive per part, and as the whole primitive at those vertices (`npm run
test:gpu:skinned-parts`, natively and on the WebGL2 layer). Code that reads a definition's per-vertex accessors itself
reads them through `part.vertexMap`, as the example below shows.

`loadGLTFProgressive` spends `frameBudget` milliseconds a frame on uploads, so a slower machine finishes fewer steps a frame (KB-FILM-CLOCK1). For a film pass `maxJobs`, a count of upload steps a frame that replaces the budget (1 or more, `Infinity` for every waiting step), and `clock` for a simulation clock; the finished model after `await load.complete` is the same whatever the budget. `loadGLTFProgressive` takes `maxPartVertices` too and streams a split primitive part by part: the worker packs one part
at a time, the first replaces the placeholder box and each later one is drawn as it arrives, so a scan fills in while it
loads; once `complete` resolves the model equals a `loadGLTF` of the same file. Packed geometry still counts toward the
decoded budget, 4x `maxDownloadBytes`. A 9,999,392-triangle height field in one primitive (a 240 MB GLB) loads with no
options as 20 parts and draws exactly what the same field pre-split at export into the same 20 parts draws, natively
and on the WebGL2 layer; close up, `CulledModels` draws 9 parts and 4,683,190 triangles (`npm run test:gpu:parts`).
`maxPartVertices` takes 1,024 to 1,048,576: 65,536 draws 12 parts and 1,550,309 triangles in that view, 1,048,576
draws 4 parts and 8,363,067.

Every frame each primitive drawn by the standard vertex stage is tested against the camera frustum on the CPU by its
bounding sphere (one test per primitive, the sphere measured once per vertex array), so a part out of view costs no
draw with no culling package attached. Instanced, skinned, morphed or deformed primitives, and materials with their own
shader or a displacement map, are not tested, as their vertices may move past the stored ones; `CulledModels` culls
those on the GPU, with its `padding` for displaced ones. Shadow casters, picking and export still see every part.

```ts
import {parseGLTFAsync} from 'margoengine/gltf/pbr';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
// A 100 x 100 vertex grid, two triangles a cell, as one glTF primitive.
const positions = new Float32Array(100 * 100 * 3), indices = new Uint32Array(99 * 99 * 6);
for (let i = 0; i < 100 * 100; i++) positions.set([(i % 100) / 50 - 1, Math.floor(i / 100) / 50 - 1, 0], i * 3);
for (let y = 0, o = 0; y < 99; y++)
  for (let x = 0; x < 99; x++, o += 6) {
    const i = y * 100 + x;
    indices.set([i, i + 1, i + 100, i + 1, i + 101, i + 100], o);
  }
const bin = new Uint8Array(positions.byteLength + indices.byteLength);
bin.set(new Uint8Array(positions.buffer));
bin.set(new Uint8Array(indices.buffer), positions.byteLength);
const doc = {
  asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0]}], nodes: [{mesh: 0}],
  meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1}]}],
  buffers: [{byteLength: bin.byteLength}],
  bufferViews: [
    {buffer: 0, byteLength: positions.byteLength},
    {buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength},
  ],
  accessors: [
    {bufferView: 0, componentType: 5126, type: 'VEC3', count: 10000, min: [-1, -1, 0], max: [0.98, 0.98, 0]},
    {bufferView: 1, componentType: 5125, type: 'SCALAR', count: indices.length},
  ],
};
// 10,000 vertices in parts of at most 4,096 (the default 262,144 keeps this one whole).
const model = await parseGLTFAsync(engine, doc, [bin.buffer], [], {maxPartVertices: 4096});
for (const p of model.primitives) console.log(p.part?.index, p.part?.count, p.vertices.length / 20);
// A part's vertex k is the file's vertex part.vertexMap[k]: read JOINTS_n, WEIGHTS_n or morph deltas there.
const positions0 = model.asset.accessor(doc.meshes[0].primitives[0].attributes.POSITION, 'VEC3'),
  last = model.primitives.at(-1)!,
  file = last.part!.vertexMap[0];
console.log(positions0.subarray(file * 3, file * 3 + 3), last.vertices.subarray(0, 3));
```

#### Sparse accessors without densifying

`asset.accessor(id)` returns every element, so a sparse morph target of a 230,000-vertex, 395-target face would become
hundreds of megabytes of zeros per target. `asset.sparseAccessor(id, type)` returns only the rows that are not all zero
(`rows`, ascending) and their values (`width` floats each): a sparse accessor without a bufferView, the layout glTF
exporters write morph targets in, is read as stored; any other accessor is read whole and its zero rows dropped. It is
not cached, so a morph pass can keep a face's deltas sparse from file to GPU.

```ts
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Engine} from 'margoengine/core';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const model = await loadGLTF(engine, '/models/face.glb');
const target = model.asset.doc.meshes![0].primitives[0].targets![0];
const {count, rows, values} = model.asset.sparseAccessor(target.POSITION, 'VEC3');
console.log(`${rows.length} of ${count} vertices move; the first by`, values.subarray(0, 3));
```

#### More than two UV sets

A texture may read `TEXCOORD_0` to `TEXCOORD_3`, as Blender writes them for a material on its third or fourth UV map. Only a primitive whose material (or a `KHR_materials_variants` mapping) reads set 2 or 3 pays: it gets a second vertex buffer, `primitive.uvs`, four floats a vertex, and its own shader. A file that merely carries those attributes loads as before. The 80-byte vertex stays as it is.

```ts
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/models/FourUV.glb');
// TEXCOORD_2 then TEXCOORD_3 of each vertex, present only when a material reads either.
console.log(model.primitives[0].uvs);
```

`loadGLTFInWorker`, `loadGLTFProgressive`, Draco, `EXT_mesh_gpu_instancing`, `@margoengine/lod` levels and far meshes, and `@margoengine/exporters` all keep the later sets. `writeGeometry` keeps them too: a write that changes the vertex count passes its own `uvs`. Such primitives stay out of static batches. A `MASK` or `BLEND` base map on set 2 or 3 casts and picks uncut, as the depth passes read the first two sets only, and a `.margo` file holds two sets. A fifth set is refused by name.

#### Rough diffuse surfaces (`KHR_materials_diffuse_roughness`, draft)

`loadGLTF` and `parseGLTFAsync` read `KHR_materials_diffuse_roughness` by themselves through `@margoengine/gltf/extended-materials`, so sandstone, plaster, clay and cloth look flat and back-scattering. `diffuseRoughnessFactor` (default `0`, Lambert, from 0 to 1) times the red channel of `diffuseRoughnessTexture` (linear, with its UV set and `KHR_texture_transform`) roughens the diffuse lobe; specular roughness is separate. A material without the extension, or with factor 0, keeps its shader and buffers. As the extension requires, unlit and specular-glossiness materials ignore it.

```ts
import {parseGLTFAsync} from 'margoengine/gltf/pbr';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
// One clay triangle.
const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
const model = await parseGLTFAsync(engine, {
  asset: {version: '2.0'},
  extensionsUsed: ['KHR_materials_diffuse_roughness'],
  buffers: [{byteLength: 36}],
  bufferViews: [{buffer: 0, byteLength: 36}],
  accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0]}],
  materials: [{
    pbrMetallicRoughness: {baseColorFactor: [0.6, 0.3, 0.2, 1], metallicFactor: 0},
    extensions: {KHR_materials_diffuse_roughness: {diffuseRoughnessFactor: 0.9}},
  }],
  meshes: [{primitives: [{attributes: {POSITION: 0}, material: 0}]}],
  nodes: [{mesh: 0}],
}, [positions.buffer]);
console.log(model.primitives[0].material.extended?.diffuseRoughness); // true
engine.start();
```

The lobe is the energy-preserving Oren-Nayar (EON) model that OpenPBR names (Portsmouth, Kutz and Hill, "EON: A practical energy-preserving rough diffuse BRDF", JCGT 14(1), 2025, <https://arxiv.org/abs/2410.18026>): a white surface reflects all light at every roughness, and a coloured one saturates slightly as it roughens. The sun and local lights shade it through the same direct term, the back side of `KHR_materials_diffuse_transmission` included. The ambient, light-probe and image-based terms take the lobe's directional albedo at the view angle in place of the base colour (exact under uniform light), which costs two more evaluations of the ambient hook per pixel. Transmission, sheen and clearcoat layer over it as over Lambert. Real-GPU check on both backends: `npm run test:gpu:diffuse-roughness -w @margoengine/gltf`.

#### Scattering in glTF volumes (`KHR_materials_volume_scatter`, draft)

A material with `KHR_materials_diffuse_transmission` glows from behind under shadows too: its lighting hook's `direct(direct, normal)` gets the side facing the light, so the surface does not shadow its own back. Its shadow casters carry `transmits`, the factor times the colour factor, for `transmission` of `@margoengine/shadows/transmission`.

`loadGLTF` and `parseGLTFAsync` read `KHR_materials_volume_scatter` by themselves through `@margoengine/gltf/extended-materials`, so milky glass, jade and wax look solid where the light has far to go and clear where it has not. It needs `KHR_materials_volume` with a thickness and an `attenuationDistance`, and light that enters: `KHR_materials_transmission` or `KHR_materials_diffuse_transmission`. Otherwise it does nothing, as the spec has it. `multiscatterColorFactor` (default `[0, 0, 0]`) times `multiscatterColorTexture` (sRGB) is the multi-scatter colour; `scatterAnisotropy` (default `0`, from -1 to 1) moves scattering forward or back.

```ts
import {parseGLTF} from 'margoengine/gltf/pbr';
import {extendedMaterials} from 'margoengine/gltf/extended-materials';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const doc = await (await fetch('/model.gltf')).json();
const buffers = [new Uint8Array(await (await fetch('/model.bin')).arrayBuffer())];
// The default loaders need none of this; the synchronous parser takes the decoder by hand.
const model = parseGLTF(engine, doc, buffers, [], {materials: extendedMaterials});
console.log(model.primitives[0].material.extended?.scatter);
```

This is a rasterizer's reading, with no light walked through the medium. Over the depth x, which is `thicknessFactor` times the green channel of `thicknessTexture` along the surface normal, a share 1 - exp(-sigma_s (1 - g) x) of the entering light scatters and comes back as a diffuse lobe of the multi-scatter colour, with sigma_s from the spec's albedo mapping. A dense medium therefore matches a diffuse surface of that colour, the comparison the spec itself draws. Light does not spread sideways under the surface, so edges stay sharp. Specular transmission keeps its Beer-Lambert term, which already counts what scattered out of the straight path. Diffuse transmission had none, so it is scaled by what crosses the depth. For the view through the glass to refract, and for `KHR_materials_volume` thickness maps on that view, use `install(model)` from `@margoengine/materials`, which reads this extension too.

The text read is the draft of Khronos glTF pull request 2453 (Status "Draft") as of 2026-11-06: it can still change, and pull request 2579 proposes `KHR_materials_scatter` in its place. The multi-scatter colour and thickness maps count toward the eight extension textures of an extended material. Phase function detail beyond the 1 - g scale is not drawn.

#### Bump maps in glTF (`EXT_materials_bump`, draft)

`loadGLTF` and `parseGLTFAsync` read `EXT_materials_bump` by themselves through `@margoengine/gltf/extended-materials`: the red channel of `bumpTexture`, read as linear data, times `bumpFactor` is a height, and the surface normal becomes `normalize(n - grad d)`. It tilts the normal a normal map has already tilted, so a file can hold large forms in the normal map and fine detail in the bump map. `heightSpace: 'object'` scales the height with the node, along the surface normal, so uneven scale works too; `'world'` keeps it in metres. Without `heightSpace` the draft leaves the strength to the renderer: Margo reads it as `'world'`.

```ts
import {parseGLTF} from 'margoengine/gltf/pbr';
import {extendedMaterials} from 'margoengine/gltf/extended-materials';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const doc = await (await fetch('/model.gltf')).json();
const buffers = [new Uint8Array(await (await fetch('/model.bin')).arrayBuffer())];
// The default loaders need none of this; the synchronous parser takes the decoder by hand.
const model = parseGLTF(engine, doc, buffers, [], {materials: extendedMaterials});
console.log(model.primitives[0].material.extended?.bump);
```

This follows the draft of Khronos glTF pull request 2339 as it stood on 2026-11-04, Status "Draft": it can still change. The height has one row in the extended uniform and the map is one of the eight extension textures of an extended material, so a ninth loses its bump.

#### Gaussian splats in glTF (`/splats`)

A file with `KHR_gaussian_splatting` primitives loads through plain `loadGLTF` or `parseGLTFAsync`: the meshes draw as usual, and the splats go to `@margoengine/splats`, so a captured scene and modelled objects share one file, one loader and one depth buffer. Nothing to pass: `@margoengine/gltf/splats` and `@margoengine/splats` load only for a file that holds splats, and the worker loaders read such a file on the page's thread. `@margoengine/splats` is an optional peer dependency; a splat file without it stops with an error that names it.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {type MaterialExtension} from 'margoengine/gltf/pbr';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/capture.glb', {maxDownloadBytes: 2 ** 28});
const b = model.bounds; // takes in the splat centres
stage.engine.camera.fitToBoundingBox([b[0], b[1], b[2]], [b[3], b[4], b[5]]);
console.log(model.splats.map(({cloud}) => cloud.count));
// model.dispose() disposes the clouds too.
```

Read against the extension's README (Complete, Ratified by the Khronos Group, as of 2026-11-06) and the draft `KHR_gaussian_splatting_compression_spz_2` (Draft, pull request 2531, as of the same day). Every attribute type of the `ellipse` kernel reads, with spherical harmonics up to degree 3, both colour spaces (`srgb_rec709_display`, `lin_rec709_display`), and the draft's SPZ payload through `parseSpz`. A file written against the draft may leave `kernel` and `colorSpace` out; they then take `ellipse` and `srgb_rec709_display`. A file that breaks the extension's rules, such as a band of harmonics with a coefficient missing, is refused with the fault named. An unknown kernel or colour space is refused too.

- `model.splats` holds `{cloud, bounds}` per cloud. Each primitive is placed by its node's world matrix (centres, shapes and harmonics), then the file's primitives merge into one cloud, so they sort together. Splats past 3,000,000 start another cloud.
- `{decoders: {splats: false}}` keeps the extension's fallback: the primitive draws as plain points, or a file that requires the extension is refused. Synchronous `parseGLTF` does the same.
- `readGaussianSplats(asset, primitive, {signal})` from `@margoengine/gltf/splats` returns one primitive's `SplatData` in local space with no GPU, for `cropSplats` and the other `@margoengine/splats/data` tools.

Limits are in [docs/limits.md](../../docs/limits.md): the clouds do not follow later node moves or visibility changes.

#### Wide points and lines (`/strokes`)

glTF gives a point or a line no size, and most viewers draw them 1 px wide. A POINTS or LINES primitive that asks for a width is drawn that wide by plain `loadGLTF`, `loadGLTFInWorker` or `parseGLTFAsync`, with `@margoengine/lines` and `@margoengine/points` (optional peer dependencies, loaded only for such a file). Two forms are read:

- the primitive `extras` that `@margoengine/exporters` writes: `lineWidth` with `lineWidthUnits` and `pointSize` (a diameter) with `pointSizeUnits`, each `'pixels'` (CSS pixels, the default) or `'world'`, and a per-vertex `_WIDTH` multiplier; a line's style keys beside
  them (`lineJoin`, `lineCap`, `lineMiterLimit`, `lineDash` as `[dash, gap]` in world units with `lineDashOffset` and
  `lineDashCap`, `lineOnTop`, `lineAntialias`, `lineDepthWrite`, `lineDepthBias`, `lineBehind`,
  `lineAlphaToCoverage`, `lineFog`) and a cloud's (`pointShape`, `pointMinPixelSize`, `pointMaxPixelSize`, `pointEdl`,
  `pointAdaptiveSize`, `pointAlphaTest`, `pointBlending`, `pointDepthTest`, `pointDepthWrite`, `pointFog`) are drawn
  too, as are clipping planes (`lineClipPlanes` or `pointClipPlanes`, up to 6 world-space `[a, b, c, d]`, with
  `lineClipIntersection` or `pointClipIntersection`), `lineProgress` (a line drawn part way, read as a `Stroke`) and
  `pointDitherFade`; a missing or malformed one keeps the `Line` or `PointsMaterial` default;
- the Bentley vendor material extensions CesiumJS reads: `BENTLEY_materials_line_style.width` and `BENTLEY_materials_point_style.diameter`, in CSS pixels, a point drawn as a disc.

When a primitive has both, as `exportGLB` with `styleExtensions: true` writes them, the extras win: they hold the exact width, where the Bentley style is rounded to whole pixels.

```ts
import {Engine} from 'margoengine/core';
import {parseGLTFAsync} from 'margoengine/gltf/pbr';
const engine = await Engine.create(document.querySelector('canvas')!);
// A red polyline 6 CSS pixels wide, as an exporter writes it.
const positions = new Float32Array([-1, 0, 0, 0, 1, 0, 1, 0, 0]);
const doc = {
  asset: {version: '2.0'},
  buffers: [{byteLength: positions.byteLength}],
  bufferViews: [{buffer: 0, byteLength: positions.byteLength}],
  accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, 0], max: [1, 1, 0]}],
  materials: [{pbrMetallicRoughness: {baseColorFactor: [1, 0, 0, 1]}}],
  meshes: [{primitives: [{attributes: {POSITION: 0}, mode: 3, material: 0, extras: {lineWidth: 6}}]}],
  nodes: [{mesh: 0}],
  scenes: [{nodes: [0]}],
};
const model = await parseGLTFAsync(engine, doc, [positions]);
console.log(model.pointsAndLines[0].widened); // true: drawn 6 px wide by the `gltf-lines` plugin
engine.render();
// model.dispose() takes the wide lines and points with it.
```

- Lines go to a `gltf-lines` plugin and points to a `gltf-points` plugin of the model's scene, one of each shared by every model, removed with the last. Each follows its node's world matrix and visibility. A line list whose pairs join end to end (a strip or loop, decoded or written as LINES) draws as one polyline, so its joins draw and a translucent line blends once where segments meet.
- Colour is the base colour factor times `COLOR_0`; `BLEND` keeps the alpha, `OPAQUE` and `MASK` draw it opaque. A point whose material is lit (no `KHR_materials_unlit`) shades as a sphere impostor, as the exporters write a sphere-shaded cloud.
- `{decoders: {strokes: false}}` draws every point and line 1 px wide; so does synchronous `parseGLTF` unless it is passed `{strokes: wideStrokes}` from `@margoengine/gltf/strokes` (then `await model.attachStrokes()`). A file without `@margoengine/lines` or `@margoengine/points` installed stops with an error that names the package.
- `exportModel` and the scene writers write these primitives back with their extras and `_WIDTH`, and leave the `gltf-lines` and `gltf-points` plugins out, so a second export holds each line once.

Limits are in [docs/limits.md](../../docs/limits.md): skinned, morphed and instanced points and lines stay 1 px, and so does the Bentley line `pattern`.

#### IES fixtures and image-based lights in glTF (`/lights`)

`EXT_lights_ies` puts measured light fixtures on a file's nodes and `EXT_lights_image_based` gives a scene its environment. Every loader reads a file that uses them, even as required extensions, and keeps them as data; `applyGLTFLightExtensions` turns them into lights, loading `@margoengine/clustered` and `@margoengine/environment` only when the file has that light.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {applyGLTFLightExtensions} from 'margoengine/gltf/lights';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/lobby.gltf');
const lights = await applyGLTFLightExtensions(model, {exposure: 0.01, background: true});
console.log(lights.iesLights.map(({profile}) => profile.peak), lights.imageLight?.intensity);
// lights.dispose() removes all of it.
```

| Option | Default | Meaning |
| --- | --- | --- |
| `exposure` | `1` | Scales every fixture's candela: IES files are in real candela, which is far brighter than a scene's sun of 1. |
| `background` | `false` | Draws the image-based light's cube behind the scene. |
| `clustered` | one attached here | The `Clustered` to add to; the file's `KHR_lights_punctual` point and spot lights join the same list. |
| `scene` | the file's `scene`, else 0 | The scene whose image-based light to use. |
| `baseURL`, `fetch`, `signal` | where `loadGLTF` read the file, `globalThis.fetch`, none | How `.ies` and image files are read. |

Read against the two extensions' READMEs on the Khronos glTF repository as of 2026-11-06: `EXT_lights_ies` (Vendor extension, status Complete) and `EXT_lights_image_based` (Multi-Vendor extension). Neither is a draft.

- A fixture is a clustered point light with its profile resampled for its node, so it can aim anywhere, uplights included. The beam runs down the node's -Z. `multiplier` and `color` scale it as the extension says; `color` clamps to 0 to 1.
- `.ies` files read through `parseIES`: types B and C, as the extension requires. Type A, which it leaves optional, is refused.
- A cube face reads as the sRGB decode of rgb / alpha with its rows swapped, which is how the one real file reads: projected onto spherical harmonics, only that reading gives every l = 1 and l = 2 coefficient the file states its sign (the extension's "flipped about its vertical axis" would get six or more wrong). `Environment` prefilters its own mips from mip 0, so the file's lower mips are not read, and its own irradiance comes from the same cube: `irradianceCoefficients` stays in `lights.imageLight` as data.
- `gltfIESLights(model)` and `gltfImageLight(model)` return the data without a GPU; `orientIES`, `placeIESLights` (the fixtures and aimed profiles for a list of lights, given each node's world matrix) and `rotateCube` are the steps between. Fixtures share an aimed profile only when they use the same parsed profile and point the same way (two unnamed profiles of one LM-63 format once shared the first one's beam).

Limits are in [docs/limits.md](../../docs/limits.md): lights stay where their nodes were when applied, and at most 16 fixtures differ in profile or aim.

#### Rigid bodies in glTF (`/physics`, draft)

`KHR_physics_rigid_bodies` carries colliders, mass, joints and trigger volumes on a file's nodes, and `KHR_implicit_shapes` its boxes, spheres, cylinders, capsules and planes. Every loader reads a file that uses them, even as required extensions, and keeps them as data; `applyGLTFPhysics` builds them in `@margoengine/physics`, which it loads on first use, so authored physics survives export. A collider's `extras.margo` (written by `@margoengine/blender/components`) may set `density` (kg/m³ or a material name of the physics package's `densities`) and `decomposition: true`, which splits a mesh collider into convex parts with `@margoengine/physics/decomposition`, loaded only for such a file. A model made from prepared geometry (a `.margo` scene) has no buffers, so a mesh collider reads the first drawn node of that mesh.

For a close mechanical fit, a glTF or GLB can explicitly supply the partition as
`collider.extras.margo = { decomposition: true, convexParts: [4, 5, 6] }`.
Each index references a closed convex mesh in the drawn mesh's local coordinates. The meshes can be left out of the
scene's node tree. Use the drawn mesh as `collider.geometry.mesh`. Each outer triangle must match the drawn boundary
at float32 precision and each interior triangle needs an oppositely wound match in its neighbouring cell.
Use consistent triangulation across each seam. A cell can have four to 256 distinct vertices, and a collider can
have up to 1,024 cells. The meshes need positive scale. The importer rejects missing, nonconvex or mismatched cells
before adding the body, then sends the verified cells to the existing compound solver. The same continuous-collision
and posed-surface checks apply to the resulting collider. This record is a Margo glTF extra.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {applyGLTFPhysics} from 'margoengine/gltf/physics';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/door.gltf');
const world = await applyGLTFPhysics(model);
world.onTrigger(({entered, nodeIndex, motionNodeIndex}) => console.log(entered, nodeIndex, motionNodeIndex));
console.log(world.bodies.size, world.joints.size, world.notes);
// world.dispose() removes all of it.
```

| Option | Default | Meaning |
| --- | --- | --- |
| `physics` | one attached here, after `Physics.load()` | The `Physics` world to add to. |

Read against pull request 2424 (`KHR_physics_rigid_bodies`, status Draft) and pull request 2370 (`KHR_implicit_shapes`, status Release Candidate) on the Khronos glTF repository as of 2026-11-06. Both can still change.

Set `motion.extras.margo.ccd` to `true` on a simulated dynamic rigid body with a solid collider to let the solver sweep it when a fast impact could cross a surface in one step. Set the Boolean custom property `margo:ccd` in Blender to author the same option. Omission or `false` keeps the default discrete mode. An animated node whose pose drives its collider, a kinematic body or a sensor-only body cannot request this option. The importer uses the existing rigid-body conservative advancement, described by [Brian Mirtich, *Impulse-Based Dynamic Simulation of Rigid Body Systems*, 1996](https://www2.eecs.berkeley.edu/Pubs/TechRpts/1996/7978.html) and [Erin Catto, *Continuous Collision*, GDC 2013](https://box2d.org/files/ErinCatto_ContinuousCollision_GDC2013.pdf). Verification of a rendered pose, a deforming surface or an individual impact still requires the applicable production checks.

- A node with a `motion` is a body that moves it, with the colliders of its descendants on it; a descendant with its own `motion` is its own body. A collider with no `motion` above it is fixed. A `mass` or `inertiaDiagonal` of 0 is infinite, as the draft says, and values the file leaves out come from the colliders.
- A node the file animates is kinematic and follows its animation, its scale included. `KHR_animation_pointer` channels on joint drives play on the world's clock from when `applyGLTFPhysics` ran, looping.
- A joint is a `generic` joint of `@margoengine/physics` between the two attachment frames. Limits and drives are measured from the joint node to `connectedNode`, so a drive with a target of 0.7 puts the connected node at +0.7 in the joint node's frame. A body on a joint with a drive never sleeps, because a slow body would stop short of its target.
- Collision filters compare whole filters pair by pair, each side having to let the other in.
- The world it makes joins the model's scene, so a model in a second scene gets its world there whichever scene is active when the solver has loaded; pass `physics` to add to a world of your own.
- `geometry.node` reads that node's mesh and its children's, and `geometry.mesh`, which the extension's own sample files write in place of `node`, reads that mesh.
- `world.bodyOf(node)` finds the body that moves a node. `world.setPointer(pointer, value)` writes a joint drive's `maxForce`, `positionTarget`, `velocityTarget`, `stiffness` or `damping`, or a motion's `linearVelocity`, `angularVelocity` or `gravityFactor`, and returns false for anything else.
- `world.notes` lists what this file asks for that the world holds only approximately, by node. Empty means the file is represented as written.

Limits are in [docs/limits.md](../../docs/limits.md): the solver's order of combine rules differs from the draft's, soft limits are held hard, ranges on several axes are boxes, finite planes are thin boxes, and a file can have 15 distinct collision filters.

#### Behaviour graphs in glTF (`/interactivity`)

`KHR_interactivity` carries a behaviour graph in the file: on a click, play an animation, change a material, wait, count. `KHR_node_selectability` and `KHR_node_hoverability` say which nodes take a click or a hover. Every loader reads such a file, even with these as required extensions. To run the graph on a rendered model, attach it with `@margoengine/animation/interactivity`, which [its README](../animation/README.md#behaviour-graphs-margoengineanimationinteractivity) covers. This entry is the graph alone: it needs no engine, and time moves only through `tick`, so a server or a test can run a file.

```ts
import {GLTFAsset} from 'margoengine/gltf/pbr';
import {loadBehaviorGraph} from 'margoengine/gltf/interactivity';

const doc = {
  asset: {version: '2.0'},
  extensions: {
    KHR_interactivity: {
      graphs: [{
        events: [{id: 'ready'}],
        declarations: [{op: 'event/onStart'}, {op: 'event/send'}],
        nodes: [
          {declaration: 0, flows: {out: {node: 1, socket: 'in'}}},
          {declaration: 1, configuration: {event: {value: [0]}}},
        ],
      }],
    },
  },
};
const {graph, rejected} = loadBehaviorGraph(new GLTFAsset(doc, []));
if (rejected) console.warn(rejected);
graph?.on('ready', () => console.log('the file is running'));
graph?.tick(1 / 60);
```

| Option of `loadBehaviorGraph` | Default | Meaning |
| --- | --- | --- |
| `live` | none | Called with each written property's pointer and value. |
| `camera` | none | Returns the viewer's camera for `activeCamera`; without it those pointers read as NaN. |
| `sample` | none | Samples a clip's channel. `sampleChannel` of `@margoengine/animation/interactivity`. Without it `animation/start` takes its `err` flow. |
| `physics` | none | Runs `rigid_body/*` operations. |
| `log` | none | Receives `debug/log` text. |
| `maxActivations` | 1,000,000 | Node activations one step may run before the graph halts. A graph can loop forever, and a file is untrusted. |
| `maxEventsPerTick` | 10,000 | Custom events one tick delivers; the rest wait for the next tick. |
| `supported` | none | More extension names for a graph to see as enabled. |

`graph` has `tick(seconds)`, `on(id, listener)`, `send(id, values)`, `variable(idOrName)`, `select(node, info)`, `hover(node)`, `link(otherGraph)` for files that share events, and `halted`, the reason a graph stopped. A graph the specification rejects comes back as `rejected` and the model stays valid.

Read against the specification on Khronos main at commit a7963af6dc (2026-10-19), status "Complete, Ratified by the Khronos Group". On the published conformance suite this entry passes 1,155 of 1,156 sub-tests and rejects 187 of 187 invalid graphs. The one failure is a disagreement between that suite and the glTF Object Model, described with the other limits in [docs/limits.md](../../docs/limits.md).

#### Author, licence and copyright in glTF (`/metadata`)

`KHR_xmp_json_ld` carries XMP metadata in the file: who made it, under what licence, and which object each statement is about. Every loader keeps it as plain data, so it costs nothing until you import the entry, and a file that lists the extension as required still loads. `readGLTFMetadata` takes a loaded model, a `GLTFAsset` or a glTF document.

```ts
import {GLTFAsset} from 'margoengine/gltf/pbr';
import {readGLTFMetadata} from 'margoengine/gltf/metadata';

const doc = {
  asset: {version: '2.0', copyright: '2026 Ana Silva', extensions: {KHR_xmp_json_ld: {packet: 0}}},
  meshes: [{name: 'Chair', primitives: [], extensions: {KHR_xmp_json_ld: {packet: 1}}}],
  extensions: {
    KHR_xmp_json_ld: {
      packets: [
        {
          '@context': {dc: 'http://purl.org/dc/elements/1.1/'},
          'dc:creator': {'@list': ['Ana Silva']},
          'dc:rights': 'CC-BY-4.0',
        },
        {
          '@context': {dc: 'http://purl.org/dc/elements/1.1/', rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'},
          'dc:title': {
            '@type': 'rdf:Alt',
            'rdf:_1': {'@language': 'en-us', '@value': 'Chair'},
            'rdf:_2': {'@language': 'it-it', '@value': 'Sedia'},
          },
        },
      ],
    },
  },
};
const metadata = readGLTFMetadata(new GLTFAsset(doc, []), {language: 'it'});
console.log(metadata.asset.authors, metadata.asset.license, metadata.asset.copyright);
console.log(metadata.fieldsOf('mesh', 0).title, metadata.fieldsOf('mesh', 0).authors); // Sedia, and the file's author
for (const packet of metadata.packets) console.log(packet.fields.title, packet.fields.license); // every credit in the file
```

| Field | Read from |
| --- | --- |
| `title`, `description`, `date`, `source` | `dc:title`, `dc:description`, the first `dc:date`, `dc:source` |
| `authors`, `contributors`, `publishers` | `dc:creator`, `dc:contributor`, `dc:publisher`, always arrays |
| `tool` | `xmp:CreatorTool`; for the whole file, else glTF `asset.generator` |
| `rights` | `dc:rights` as written |
| `license` | `cc:license`, else `xmpRights:UsageTerms`, else `xmpRights:WebStatement`, else `rights` |
| `copyright` | For the whole file glTF `asset.copyright`, else `rights`; for an object its own `rights`, else the whole file's |

| Member of the result | Meaning |
| --- | --- |
| `asset` | The fields for the whole file. A file without the extension still gives `asset.copyright` and `asset.generator`. |
| `objects` | Each scene, node, mesh, material, image and animation with its own packet. |
| `fieldsOf(kind, index)` | The fields for one object: its packet over `asset`, property by property, as the extension gives objects precedence. |
| `packets` | Every packet, referenced or not, with `fields`, `properties`, `raw` and `get(namespace, name)` for any other XMP property. `xmpNamespaces` holds the URIs of `dc`, `xmp`, `xmpRights`, `cc` and `rdf`. |

| Option of `readGLTFMetadata` | Default | Meaning |
| --- | --- | --- |
| `language` | none | BCP 47 tag to prefer among language alternatives: the exact tag, then the same language in another region. With none, or no match, `x-default`, then the first listed. |

Properties resolve by namespace URI, so `dc11:creator` reads as an author when `dc11` names Dublin Core, and `dc:creator` does not when a packet points `dc` elsewhere. A prefix a packet leaves out of `@context` keeps its usual meaning, because a real exporter writes `xmp:CreatorTool` that way. A bad packet list or `packet` reference throws a `TypeError` here and never at load. Limits are in [docs/limits.md](../../docs/limits.md).

#### Compressed files and levels of detail (`/progressive`)

`loadGLTFProgressive` streams a Draco or meshopt file like any other. A Draco primitive's compressed bytes are asked for
in view order and decode one at a time on the decoder's workers, each drawn as it is decoded. A meshopt view decodes
where the file is read (the progressive worker), and a fallback buffer is never fetched. Your own decoders work as in
`loadGLTF`: `draco` (or `decoders.draco`) is called on the main thread, and `decoders.meshopt`, being synchronous,
moves the whole stream to the main thread.

An object with `MSFT_lod` levels streams its coarsest level first, along with everything that has no levels, then the
level the current view calls for (by `MSFT_screencoverage`), then the rest. Until all of an object's levels are here,
the finest one that has arrived is the one that shows. To let `@margoengine/lod` pick levels while the file streams,
call `LOD.fromModel` as soon as the model is ready: it takes the object over and never switches to a level that has
not arrived.

```js
import { createStage } from 'margoengine';
import { loadGLTFProgressive } from 'margoengine/gltf/progressive';
import { LOD, LODSystem } from 'margoengine/lod';

const stage = await createStage('#app');
const lods = new LODSystem();
stage.engine.use(lods);
const load = loadGLTFProgressive(stage.engine, '/model.glb', {
  onProgress: ({ primitivesLoaded, primitives }) => console.log(`${primitivesLoaded}/${primitives}`),
});
const model = await load.ready;
LOD.fromModel(lods, model);
await load.complete;
```

A file with Gaussian splats, point or line primitives or `MSFT_texture_dds` textures, a KTX2 file without `textures`,
a `ktx2` decoder or a custom `fetch` loads whole, as `loadGLTF` does: `ready` and `complete` are then one promise.

#### Texture mip streaming (`textures` of `/progressive`)

KTX 2.0 keeps the smallest mip first, so a texture can start from a small read of the head of its file. With `textures` set, `loadGLTFProgressive` opens each KTX2 image from those smallest levels and loads finer ones only as the texture's size on screen calls for them, inside a memory budget. Levels nothing needs leave when the budget runs out. It reuses `KTX2Streamer` of `@margoengine/decoders/ktx2-stream`, loaded only with this option.

```ts
import {createStage} from 'margoengine';
import {loadGLTFProgressive} from 'margoengine/gltf/progressive';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const load = loadGLTFProgressive(stage.engine, '/city.gltf', {textures: {budgetBytes: 128 * 1024 * 1024}});
const model = await load.complete;
const textures = await load.textures;
console.log(model.primitives.length, textures?.usedBytes, textures?.textures);
```

| Option of `textures` (or `true`) | Default | Meaning |
| --- | --- | --- |
| `budgetBytes` | 256 MiB | Most GPU memory the load's textures may hold. A stream always keeps its coarsest levels, whatever the budget. Change it later through `load.textures`. |
| `concurrency` | `2` | Levels loading at once. |
| `headBytes` | 64 KiB | Bytes of an image's first Range read. |
| `decoder`, `hdrDecoder` | made on first use | Level decoders, as `KTX2Streamer`. |
| `onError` | `console.error` | Called when a finer level fails; the texture keeps the levels it has. |

`load.textures` is a promise of the live stream: `usedBytes`, `budgetBytes` (settable), `textures` (each one's size, finest level held, level count and size on screen) and `update()`. It runs by itself about five times a second for as long as the model lives; disposing the model frees it.

A texture's size on screen is the square root of its primitive's surface area over its UV area, which is the length one whole texture covers, times the pixels one world unit covers at the nearest point of the primitive's bounding sphere, on the nearest camera that sees it. Tiling, atlases and `KHR_texture_transform` scale need no special case. An image inside a GLB or a `.bin` streams too, by Range reads at its offset, and those bytes stay out of the buffers; on a server without Range the file comes once and the texture streams from memory. A file `loadGLTFProgressive` takes whole (points, lines, splats, DDS textures, or a `fetch` option) still streams its KTX2 images. `complete` means every primitive is loaded and every texture is drawing from at least its coarsest levels.

PNG, JPEG, WebP and AVIF files hold no mips, so they load whole, and a KTX2 file stored with one level has nothing to stream. `model.uploadImage` refuses a streamed image, and a replica on another device refuses a streamed model. Off WebGPU the option has no effect. See `docs/limits.md`.

#### Optional material extension slot

Attach a `MaterialExtension` to `primitive.extension`, or to the shared
`primitive.material.extension`, after `parseGLTF` or `loadGLTF` returns. The
primitive slot takes precedence. No material package is imported or discovered
by the loader. `parseGLTF` stays synchronous; `loadGLTF` retains its existing
Promise-based loading API.

```ts
import {type MaterialExtension, type PBRModel} from 'margoengine/gltf/pbr';
import {Engine} from 'margoengine/core';
import {loadGLTF} from 'margoengine/gltf/pbr';
const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/model.glb');
const tint: MaterialExtension = {
  factors: new Float32Array([1, 0.5, 0.25, 1]),
  wgsl: 's.base *= materialFactors[0];'
};
model.primitives[0].extension = tint;
```

Bind groups are permanently allocated as follows: group 0 is the original
400-byte frame buffer, group 1 is the original five texture/sampler pairs,
group 2 is lighting and local material shading, and **group 3 is the optional material extension**.
Unextended primitives use exactly the original shader, pipeline descriptors,
uniform uploads and bindings. Extension GPU resources are created lazily during
`draw()`, including when an extension is attached after model setup.

`factors` is an optional, nonempty `Float32Array` of finite values whose length
is a multiple of four. It becomes `materialFactors: array<vec4f, N>` at group 3,
binding 0. Mutations upload on the next visible draw; changing its length
reallocates only the secondary buffer. `textures` optionally supplies
`{view, sampler?}` entries for filterable 2D textures; each is a `GPUTextureView` or `GPUSampler`, or
`(device) => object`, called once per device and again after a device restore (`view: (device) => makeView(device)`).
Entry N exposes `materialTextureN` at binding `1 + 2*N` and, if supplied,
`materialSamplerN` at binding `2 + 2*N`. Missing factors, textures and samplers
allocate no corresponding resources. Texture views and samplers stay owned by
the caller. A plain view or sampler belongs to the device that made it: after a device restore it is dropped and
reported once through `engine.onError` (`'state'`, help `borrowed-lost`), the surface reads a 1 x 1 white texture and a
linear sampler in its place, and giving the material a new `MaterialExtension` brings it back. The function form needs
no replacement, and is the one `createRenderer(device)` accepts for another device.

`wgsl` contains statements inserted immediately after `surface(i, front)` in
beauty, g-buffer and ambient fragment entry points. It can mutate `s: Surface`
and read `i`, `front`, the original frame `f`, and the generated extension
resources. `declarations` optionally supplies module-scope WGSL helpers. Callers
must supply valid WGSL for all three entry points and leave bind group allocation
to the slot. Generated phony assignments retain declared resources in each
entry point's interface without sampling them. A resource-bearing extension
without lighting also binds the empty group 2 required by the pipeline layout.

`direct` optionally supplies beauty-only statements after the directional
lighting calculation. It may update `direct` before the existing lighting effects
apply, so additional lobes share directional shadow visibility. It does not run
in g-buffer or ambient entry points. Unextended shader strings stay unchanged.
A second model of the same asset can hold this model's decoded images, and then shares the GPU textures made from
them instead of uploading and mipping its own. Each image and texture goes with its last holder, in any disposal order
(`cloneModel` from `@margoengine/animation/skeleton-utils` does this for you):

```ts
import {PBRModel, loadGLTF} from 'margoengine/gltf/pbr';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);

const first = await loadGLTF(engine, 'robot.glb');
const second = new PBRModel(engine, first.asset, first.shareImages());
engine.use(second);
```

`shareImages()` counts the new holder at once: pass the images to `closeImages(images)` if no model ends up holding
them.

`second.adoptStaticBatches(first)`, called before `engine.use(second)`, takes `first`'s baked static batches so
`second` skips baking and the engine-wide tick baking needs. `second` must be a fresh model of the same asset in the
same local pose, and `first` must be set up and unparented. It returns false, changing nothing, when the batches do not
fit, and `second` then bakes for itself. Either way draws are right. `cloneModel` in `@margoengine/animation` calls it.

`model.compile()` compiles the model's render pipelines without blocking, so its first frame does not wait for them.
Call it once the scene's lights and effects are set: anything that changes a shader afterwards compiles on the draw as
before, so it is never needed for correctness. Start it early and await it late, so the compile overlaps other work. The
wait moves rather than disappears: `p-morph`'s first frame fell by 83 ms and its build grew by 54 to 72.

```ts
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);

const model = await loadGLTF(engine, 'robot.glb');
const compiled = model.compile();
// ...build the rest of the scene...
await compiled;
```

It does nothing off WebGPU, leaves batched textureless meshes to their first draw, and rejects with the GPU's error if
a pipeline fails. Copies of a model share pipelines, so one call serves them all.

Optional material packages can borrow decoded images with `model.image(index)`;
the model retains ownership and closes them when disposed.

`output` optionally supplies beauty-only WGSL immediately before the final
return, after tone mapping/output encoding. `lighting: false` omits optional
lighting shaders and bindings for a caller-managed surface. The material package
uses these hooks for transmission while retaining the baseline factor-zero path.
`transmission` (a WGSL weight, kept in `s.tr`) scales diffuse and ambient light by
1 minus it, and `ior` (a WGSL index of refraction, kept as `s.f0`) sets the
dielectric F0 of direct and ambient light to ((ior - 1) / (ior + 1))^2 in place of
0.04, as the native physical path does; without `ior` the F0 stays 0.04.
The optional `coat` layer goes over all the surface's light, as
`KHR_materials_clearcoat` defines it: direct, local, ambient and emitted light keep
the share `keep`, the layer's `direct` light adds on top with the same shadow
visibility, and `(1 - keep) * margoCoatAmbient(s, v)` adds its ambient light. `normal`
and `roughness` land in `s.cn` and `s.cr`, which an environment's `coat` hook reads.
`direct` hooks of lighting effects must scale the light they wrap, since a coated
shader evaluates them once on `vec3f(1)` and multiplies every sun lobe by the result.
Native physical materials do the same for their clearcoat and sheen lobes, so a
shadow removes those highlights with the base's; fragments where nothing is lit
stay zero, so `Shadows` still skips them. An effect with only a raw `shader` edit of
`direct+ambient(s)` reaches the base's light and misses these lobes, so a shadowing
effect uses the `direct` hook. All four fields are WGSL expressions
evaluated after `wgsl`:

```ts
import {type MaterialExtension} from 'margoengine/gltf/pbr';

const varnish: MaterialExtension = {
  wgsl: 'let varnishKeep=0.9;',
  coat: {keep: 'varnishKeep', direct: 'vec3f(0)', normal: 's.n', roughness: '0.1'},
};
```

The optional `ambient` statements can mutate `materialAmbient` after hemisphere
lighting in beauty and ambient-only passes. They are applied after lighting
effects have matched the standard PBR source. Materials uses this hook for sheen,
specular color and thin-film reflection; primitives without a hook retain their
original shader and bindings.
`PBRModel.beginOpaquePass(context)` defers blended beauty draws across models;
`PBRModel.endOpaquePass(context)` flushes them after a caller-owned scene copy,
and `cancelOpaquePass(context)` releases an interrupted phase. Calls to `draw()`
with an explicit `opaque` or `blend` phase participate in the same deferral:
opaque primitives draw immediately and blended primitives flush once per model.
Calls outside that optional phase retain their existing order and bindings.
An extension with `afterOpaque: true` (materials transmission sets it) also flushes with the blended draws, after the
opaque capture, but keeps its authored alpha mode, blending and depth writes; such primitives cast no opaque shadows.

A package whose frame-graph pass draws one run and nothing else can declare `joins` on its pass: the run's render pass then takes core's clear and resolves the frame ([core README](../core/README.md#viewport-and-scissor-per-core-draw)), one render pass for the whole frame.

A package that draws many models itself passes a `PBRDrawRun` as the last argument of `draw()`. Every `draw()` of the
run continues one render pass instead of beginning its own, which saves a store and a reload of the multisampled colour
and depth per model (10,000 meshes of `@margoengine/materials` cost 168 ms of CPU a frame with a pass each). Blended
draws continue it too; a blended primitive drawn without a run ends the pass around itself. Within a run:

- draws of one material record derive its shader, pipeline and lighting bind group once per frame, not once per draw;
- the run sets a pipeline, bind group or buffer only when it changes;
- opaque draws that differ only in their node matrix (same material record, same geometry arrays, no instances,
  deformation, material extension, transmission or wireframe) draw as one instanced draw at `run.end()` or before the
  run's next other draw, with their world matrices as instance rows; a moved mesh uploads its own 96-byte row. Opaque
  draws may therefore reorder between such batches (as engines sort opaque draws by material); each batch keeps its
  meshes in draw order, and a mesh alone draws exactly as without a run.

Every draw's camera, light and target rows come from one 192-byte view block that the draws of a view share, so a
moving camera uploads 192 bytes, not every draw's uniform. Call `run.end()` after the last draw; a run can carry the
next frame's draws after that:

```ts
import {PBRDrawRun, type PBRModel} from '@margoengine/gltf/pbr';
export function drawAll(models: PBRModel[], c: Parameters<PBRModel['draw']>[0]) {
  const run = new PBRDrawRun();
  try {
    for (const model of models) model.draw(c, 'beauty', c.color, c.depth, 'all', undefined, run);
  } finally {
    run.end();
  }
}
```

Full generated WGSL, including the injection and resource layout, distinguishes
pipeline cache entries. Even an empty extension cannot share the baseline
pipeline. Removing an extension releases its secondary buffer on the next
visible draw and restores the baseline path. Model disposal and device
restoration release all owned secondary buffers. Extensions that require
blending use the existing `material.settings[0] = 2` path. This slot adds no new
material lobes, passes or attributes.

Run `node scripts/material-extension-tests.js` for the material slot's WebGPU
checks, also included in `npm run modern:test:extensions`.

Limits: triangle primitives; at most eight skin influences in the animation package; UV sets 0 to 3. Unknown required extensions still reject. Ambient fill uses fixed sky/ground colors unless the scene has an `EnvironmentLighting` or a lighting `Sky` (`sceneSky`, above) or the model is given an environment; image-based lighting is a separate optional package. Bounds describe the bind pose with current node transforms; GPU picking requires the optional selection package.

`npm run modern:test:gltf-parity` checks texture-coordinate and alpha-shadow pixel
parity, KTX2 mip upload and worker disposal in a production Vite build, complete
Khronos assets, and eight-influence character deformation against a CPU reference.
These checks are also part of `npm run modern:test:extensions`.

The demo at `/examples/flight-helmet.html` loads the [Khronos FlightHelmet](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/FlightHelmet) (CC0 1.0). Asset credits are in [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md).

#### Absent physical maps on limited devices

Native glTF physical materials bind only authored extension maps. Absent maps use their existing
constant fallback in the shader, leaving texture units available for image lighting and shadows.
The five core map bindings stay stable. Fallback views remain available if a material hook is added
or removed live; its full resource interface is retained. This fixes the viewer's
transmission lens plus IBL and shadows on a 16-unit WebGL2 compatibility device. Authored maps
are retained; a material that really exceeds hardware limits still has that limit.

Extension maps that point at one glTF texture (the same image and sampler) bind it once; each slot keeps its own UV
set and transform. Slots share only within one colour space, except that a slot reading only alpha (sheen roughness,
specular) also reads an sRGB view, where alpha stays linear. So clearcoat R + roughness G, sheen colour RGB + roughness
A and specular A + colour RGB, packed as the extensions suggest, bind 5 extension textures in place of 8. Clearcoat
(linear) and sheen colour (sRGB) in one texture keep two views. Extended materials (`extendedMaterials`) follow the
same rule over all their slots, so their eight extension textures count one binding per texture and colour space, and
specular colour packed with specular decodes as sRGB there too. Nothing to set: the same glTF file draws with fewer
texture units. `node packages/gltf/scripts/test-extended-colour-space-browser.mjs` checks it on WebGPU, and with
`--compat` on the WebGL2 compatibility layer.

If a physical or extended material still composes a shader past the device's limit (WebGPU's sampled textures or
samplers per stage, or the texture units the WebGL2 compatibility layer counts before linking), its five base maps
pack into one texture array, four texture units fewer, and the shader is composed again. The choice is made per
material and device at its first pipeline and kept; a material that fits keeps its separate base maps, and the array
is made only when a packed pipeline first binds it. A material past the limit even packed still gets the existing
`RangeError` (WebGPU) or the layer's coded `unsupported` ([errors#texture-units](https://margoengine.com/errors#texture-units)).
Nothing to set: the same `loadGLTF` call draws on a 16-unit device where it would have been refused.

The existing loadGLTF examples apply unchanged. Run scripts/stage-viewer-gpu-check.js with --compat
for the licensed FlightHelmet integration regression, including cascaded
shadows, IBL, visible product, turntable radius, failed-load rollback and disposal. No speed claim.

#### Required outside GPU samples

The extension GPU harness resolves FlightHelmet, EnvironmentTest, ScatteringSkull and the large
tower capture through the same external cache as verify. Every case validates its files and
companions by hash. Missing files fail with the existing fetch-skip-assets recovery command; an
unset MARGO_SPLAT_SAMPLES uses the normal shared cache. No case reports success without its input.

#### GLB padding

A GLB's BIN chunk may be up to 3 bytes longer than buffer 0's `byteLength`, to pad it to 4 bytes (glTF 2.0 section
4.4.3.3). `parseGLTF`, `parseGLTFAsync`, `loadGLTF`, the worker loaders and `loadGLTFProgressive` (main thread and worker) refuse a longer chunk, as the Khronos glTF Validator does, with a `MargoError` (code `failed`)
that gives both lengths and links to https://margoengine.com/errors#failed. Export the file again.

#### Git LFS pointer files

A repository cloned without Git LFS serves small pointer files (text starting
`version https://git-lfs`) in place of its models. `loadGLTF` and `parseGLTFAsync` check the first
bytes of every .gltf, .glb, external .bin and image they fetch (the streaming loader checks its .gltf
root), and refuse a pointer with a `MargoError` (code `failed`) that names the URL and links to
https://margoengine.com/errors#git-lfs. Run `git lfs pull` where the files are served, then reload.

```ts
import { loadGLTF } from '@margoengine/gltf/pbr';
import type { EngineKernel } from '@margoengine/core';

export async function load(engine: EngineKernel) {
  try {
    return await loadGLTF(engine, '/models/robot.glb');
  } catch (error) {
    // A pointer file reads: "... is a Git LFS pointer file, not the asset; run git lfs pull ..."
    if (error instanceof Error && error.message.includes('Git LFS pointer')) console.error(error.message);
    throw error;
  }
}
```

### Loading into a second scene

`loadGLTF`, `parseGLTFAsync`, `loadGLTFProgressive`, `loadGLTFInWorker` and `parseGLTFInWorker` remember the scene that is
active when you call them, before their first await, and attach the model there (and its Gaussian splat clouds, and
the progressive loader's texture stream). Start a load inside a second scene's plugin `setup` and the model belongs
to that scene; start it anywhere else and it belongs to the default scene. If that scene is disposed while the load
runs, the load rejects with a `TypeError`. An abort leaves nothing in either scene.

### Preview tier contract

The small `@margoengine/webgl2-compat/preview` renderer reports `backend: 'webgl2'` and has no GPU device. GPU-only attachments throw a linked `MargoError` with code `unsupported` before allocating resources. Native WebGPU and the full WebGL2 compatibility layer both report `backend: 'webgpu'`. Use [`autoEngine` with `loadCompat`](../webgl2-compat/README.md#automatic-escalation) during scene setup to select a complete tier automatically.

`PBRModel` already refused the preview during setup. The tier regression loads an HTTP glTF fixture, checks direct refusal and automatic escalation, then verifies model and selection pixels on both complete tiers.

### Blender contact tags in .glb and .gltf files

Blender's glTF exporter (Include > Custom Properties) writes an object's `margo:` custom properties as flat node extras. `loadGLTF` and `parseGLTFAsync` resolve them while decoding, before the model is built, with the resolver the `.margo` route uses (`resolveMargoTags` in `@margoengine/gltf/pbr-model`): `margo:collider` and `margo:body` become KHR_physics_rigid_bodies, and `margo:contact` with `margo:contactPoints` becomes `extras.margo.contact` samples on exported vertices. Each point's position and direction are in the object's mesh space (Blender local coordinates, glTF axes: no parent, model or instance transform applied, per-instance rows included); the frame check casts each direction turned by the object's current world pose, so contacts that hold at rest hold on a curve or a grade. A target can name an object in another loaded model (`margo:contactTargetModel`, the other scene's `margo:contactModel`), an instance (`margo:contactTargetInstance`), one target per point (a list), the drawn terrain (`margo:contactTargetModel = terrain`), or a level-of-detail group by its base name (`Deck` for `Deck_lod0` and `Deck_lod1`, resolved to the drawn member on each frame). `margo:contact = embedded` roots an object in the drawn terrain at its ground-line vertices (direction `[0, -1, 0]`, target `terrain`): the ground must stand 0 to 0.5 m (`GROUND_EMBED_MAX`) above each, every instance of an instanced rock at its own, and no asset sets its own depth. An instanced object merged from several objects can carry one contact row per instance in `extras.margo.contact.instances` (`{ instance, properties }`, the source object's own `margo:` contact tags, in instance order, one row per instancing row), so each instance bears on its own receiver; flat contact tags on it must agree with row 0. Conventions: [film contact coverage](../../docs/architecture/film-contact-coverage.md).

```js
import { resolveMargoTags } from '@margoengine/gltf/pbr-model';

const doc = {
  asset: { version: '2.0' },
  nodes: [{ name: 'Crate', mesh: 0, extras: { 'margo:collider': 'mesh' } }],
};
resolveMargoTags(doc, () => [{ vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], stride: 3 }]);
console.log(doc.nodes[0].extensions.KHR_physics_rigid_bodies.collider.geometry.mesh); // 0
```

### Library asset rule

`assetRuleFindings(document)` (`@margoengine/gltf/asset`) lists everything a glTF document holds that a library asset must not: a `margo:` tag outside `ASSET_ALLOWED_TAGS`, baked contact points, seating nudges, solver tuning, one film's values (cameras, start velocities, scripts), keyframes moving a part other than a skin's joints (an animation channel with no node, such as `KHR_animation_pointer`, counts: it names a pointer in `what`), morph weights animated on an unskinned mesh, and a contact receiver drawn at one level of detail only (inside `<base>_lod0`, say) named by a part outside that level (`asset-lod-receiver`: a wire of one track part on a mast of the next, rigging on another part's mast), which is not drawn whenever the two draw different levels; name the receiver's levels `<name>_lod0`, `<name>_lod1` and target `<name>`. Each finding has a `code`, the `node`, the tag or path (`what`) and a `message`. It reads a document before load or a loaded model's `asset.doc`. The rule, its codes and the declared exceptions are in FORMAT.md of `@margoengine/blender`, "Library assets"; `node tools/asset-rule.mjs` runs it as a gate and `@margoengine/scenes/library` `loadLibraryAsset` enforces it.

```js
import { assetRuleFindings } from '@margoengine/gltf/asset';

const doc = { nodes: [{ name: 'Door', extras: { 'margo:joint': 'slide', 'margo:contactPoints': [0, 0, 0, 0, -1, 0] } }] };
console.log(assetRuleFindings(doc).map((f) => f.code)); // ['asset-contact-points']
```

### Model-authored collision surfaces

`bindGLTFCollisionSurfaces(model, physics)` binds each rendered triangle primitive whose node specifies its own mesh as a KHR_physics_rigid_bodies collider. Calls to `sync()` update the physics world's query surfaces from the current visible node hierarchy and the skin or morph pose evaluated by the renderer's deformer. An untagged primitive, an unsupported collider mode, or a missing deformation source raises an error. The bound surfaces use the friction, restitution and combination rules from the authored physics material, following the same [KHR_physics_rigid_bodies proposal](https://github.com/KhronosGroup/glTF/pull/2424) reader as ordinary glTF bodies. The returned bodies correspond to `model.primitives` in order. Dispose the binding before disposing the world.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { bindGLTFCollisionSurfaces } from 'margoengine/gltf/physics';
import { Physics } from 'margoengine/physics';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
// A 4 m slab whose node names its own mesh as its collider (the Blender property margo:collider = "mesh").
const model = await loadGLTF(engine, '/floor-slab.gltf');
await Physics.load();
using physics = new Physics(null, { gravity: [0, -9.81, 0] });
const boundary = bindGLTFCollisionSurfaces(model, physics);
try {
  boundary.sync();
  const floor = physics.raycast([0, 2, 0], [0, -1, 0], { maxDistance: 4 });
  console.log(floor?.point);
} finally {
  boundary.dispose();
}
```

A scene has one contact world: the per-frame contact check refuses surfaces bound in two. `bindSceneContacts(engine, models)` binds every model in its engine's one world, made on first use (the physics kernel loads then), so each page, film or package that adds models to a scene binds them where the check meets them all; it returns each model's binding, refuses a model of another engine, and undoes its own bindings when one model is refused. The drawn terrain becomes the contact terrain with `bindTerrainContacts` of `@margoengine/terrain/contact`.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { bindSceneContacts } from 'margoengine/gltf/physics';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const slab = await loadGLTF(engine, '/floor-slab.gltf');
const crate = await loadGLTF(engine, '/crate.gltf');
// Both in the engine's one contact world; a model added later goes into the same one.
const bound = await bindSceneContacts(engine, [slab, crate]);
console.log(bound.map((b) => b.bodies.length));
```

A node with no `motion` is a fixed surface. A node with `motion.isKinematic: true` is an animation-driven kinematic surface: the proposal gives a kinematic body infinite mass and has animated bodies follow their animated transforms, so a triangle mesh is a valid collider for it (a train car, a lift deck). Every `sync()`, and so every frame the scene contact verifier runs, refits it from the node's current world matrix (times each `EXT_mesh_gpu_instancing` row), never from the pose at bind time, so a contact that held when bound fails once the node moves away. A kinematic motion with a non-zero `linearVelocity` or `angularVelocity` is refused, since it would move apart from the drawn node; so are a dynamic (non-kinematic) motion with a triangle mesh, a trigger, a joint and a collision filter. One error names every refused node with its reason, such as `CarA_Body (a dynamic motion with a triangle-mesh collider)` (the first 20 and a count), so an asset is fixed in one pass. The surface carries no surface velocity to dynamic bodies resting on it (docs/limits.md).

The posed triangle route uses fixed deformable meshes. Openings and disconnected components keep their original topology. Synchronisation refits changed surfaces to their current pose immediately for discrete contact queries and stationary support. The node transform, skin and morph conventions follow the [glTF 2.0 geometry specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#geometry).

An undeformed `EXT_mesh_gpu_instancing` node can bind its authored own-mesh collider once per drawn row. Load it with the `instancing` decoder from `@margoengine/gltf/pbr-instancing`. Bodies are returned in primitive order and then instance order. Each boundary follows the node world matrix multiplied by its authored instance matrix, and frame verification checks its contact witnesses individually. An instance of a support mesh can be named with the zero-based `target.instance` field. Use an ordinary mesh as the world anchor. Changing the instance rows or creating dynamic or deformable instance bodies requires a different binding path. [Khronos Group, EXT_mesh_gpu_instancing](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing)

A simulated node can use its live boundary. Create a physics world with `interpolate: false`, import the rigid model's physics into that world, then bind the model before the first solver step. The node needs one closed, undeformed render primitive and `motion.extras.margo.ccd: true`. Author either an own-mesh convex hull or an own-mesh collider with `collider.extras.margo.decomposition: true` (the Blender property `margo:collider = "decomposition"`). The latter uses the imported mesh's convex decomposition to preserve open slots, with contact witnesses still tested against the original triangles. Disposing the surface binding leaves the dynamics active. Use a separately bound model for stationary support surfaces in the same world. [Wei et al., 2022](https://doi.org/10.1145/3528223.3530103)

The solver can report a candidate manifold before integration while its two anchors are still separated. If the step
closes that gap, the verifier measures the distance between those same anchors at the committed poses. Both anchors
still need facing drawn surfaces. At a shared edge or vertex the verifier checks incident triangles within the
existing spatial tolerance. This handles rounded ray coordinates and tied nearest faces. [Catto, Continuous Collision, 2013](https://box2d.org/files/ErinCatto_ContinuousCollision_GDC2013.pdf)

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { applyGLTFPhysics, bindGLTFCollisionSurfaces } from 'margoengine/gltf/physics';
import { Physics } from 'margoengine/physics';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
await Physics.load();
const world = Physics.attach(engine, { interpolate: false });
// A 0.2 m box: margo:body = "dynamic", margo:collider = "hull", margo:ccd = true.
const tool = await loadGLTF(engine, '/rigid-tool.gltf');
const dynamics = await applyGLTFPhysics(tool, { physics: world });
const surfaces = bindGLTFCollisionSurfaces(tool, world);
engine.start();
```

For short movements, author `motion.extras.margo.ccdEveryStep: true` or the Blender custom property `margo:ccdEveryStep`. With CCD enabled, the solver then sweeps each awake step regardless of travel distance. If `applyGLTFPhysics` creates a physics world for a model with that opt-in, it renders committed solver poses. A caller-supplied world keeps its own interpolation settings.

Frame verification checks the actual rendered triangles at contact witnesses and compares the visible body transform to the committed solver pose. It observes every elapsed solver step. An awake step requires the solver's continuous collision activation. A body asleep for a step must have held its pose. A gap in that evidence, a detached pose or a replaced collider stops capture. This uses the existing conservative advancement, following [Mirtich, 1996](https://www2.eecs.berkeley.edu/Pubs/TechRpts/1996/7978.html), [Catto, 2013](https://box2d.org/files/ErinCatto_ContinuousCollision_GDC2013.pdf) and the motion-bound formulation in [Tang, Kim and Manocha, 2009](https://pure.ewha.ac.kr/en/publications/csup2supa-controlled-conservative-advancement-for-continuous-coll-2/). The binding covers rigid hulls and preserves the support requirements of stationary and attached objects. Articulated deformation and coupled fluid or soil loads require separate verification.
For a part that falls through air and lands, author `extras.margo.contact: { mode: 'dynamic' }` on its existing rigid node and enable every-step CCD. Keep the same fixed world anchor and bind the scenery in the same solver. Pass the elapsed seconds from the capture clock to check that the solver has completed exactly the whole steps due at that frame. The time-zero pose has no elapsed steps, and its boundary, pose and overlap checks still run. Calling without a clock requires at least one committed step. The importer gives its hull a 1 mm contact skin so numerical penetration at rest does not push drawn surfaces through one another. When the solver reports contact, the manifold points must also reach both drawn surfaces within the model contact witness distance. A body sleeping or without gravity must have a load-bearing contact path to the anchor. This mode still checks all posed boundaries for overlap. Use `supported` or `attached` when a specific authored contact must continue to hold.

When a strike separates within a fixed step, the verifier checks the solver's recorded contact points against both authored faces using the same distance and face-direction tests as a current contact. Earlier contact cannot establish support in the captured pose. This evidence is available for rigid bodies and for stationary support meshes that have not refitted since they were bound. [Catto, Continuous Collision, GDC 2013](https://box2d.org/files/ErinCatto_ContinuousCollision_GDC2013.pdf#page=9)

The same glTF mesh can have different materials on the sides and ends of a part. At a material seam the solver point can belong to an edge of one primitive while the adjoining primitive supplies the outward face. The verifier requires both primitives in the same mesh to meet that solver point within the existing 0.1 mm geometric tolerance. This uses the per-primitive material and geometry rules of the [Khronos glTF specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#meshes).

At a closed edge or vertex, a ray formed by offsetting the solver point can round past an incident triangle. The verifier also checks the nearest closed triangle and its geometric winding at the solver point, using the same 0.1 mm tolerance and facing requirement. A back face or a separate nearby surface still fails. [Ericson, *Real-Time Collision Detection*, §5.1.5](https://realtimecollisiondetection.net/books/rtcd/toc/)

After binding the scene's surfaces, a film runner can verify declared support and attachment contacts on the posed geometry before accepting each frame.

```ts
import type { Engine } from 'margoengine/core';
import { verifyGLTFSceneContacts } from 'margoengine/gltf/physics';

// Call once a frame, after the solver step, with the frame's time in seconds.
function verifyFrame(engine: Engine, elapsed: number) {
  return verifyGLTFSceneContacts(engine, elapsed);
}
```

A frame with missed contacts throws one error that names the first 20, each with its node, instance, vertex, posed point, direction and signed gap to the nearest receiver along the direction (positive: a gap; negative: the point is past the surface; none within 1 m), and counts the rest; `error.misses` holds them all. `auditGLTFSceneContacts(engine)` returns the same `{ surfaces, misses }` list without throwing, and `overlaps`, every pair of drawn surfaces that pass into each other (which the frame check stops on), so an asset can be checked before any render (`node tools/shot/contact-audit.mjs model.glb`, which checks every level state and exits 1 on a miss or an overlap).

Each visible primitive needs a live boundary in the same solver world. Use `extras.margo.contact` on its model node for the contact role and receiving mesh. See the [shot tool's production contact contract](../../tools/shot/README.md) for witness data, tolerances and limits. Meshes use the model coordinates and hierarchy defined by the [Khronos glTF specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html).

The solver ray and the modeled receiving face must both support the witness. The triangle's geometric front face is checked independently because a two-sided physics ray can return a normal facing the ray even when it exits the back of a collider. This distinguishes weight bearing on a board from a ray that starts inside an upper board and exits its underside. An attachment to that underside still works when its witness faces the attachment. The triangle test follows [Möller and Trumbore, 1997](https://doi.org/10.1080/10867651.1997.10487468).

`terrainContactRegion(engine, { radius, merge, terrain })` lists where the bound models meet the terrain before any terrain is bound: the world [x, z] of every sample that targets it (`terrain`, default `'terrain'`), one within `merge` (default 0.25 m), as discs of `radius` (default 2 m). Pass it to `corridorBand({ regions })` (`@margoengine/terrain/corridor`) and a streamed terrain keeps its source grid's ground at every distance wherever a model stands on it, so far rings never move a contact.

```ts
import type { Engine } from 'margoengine/core';
import type { PBRModel } from 'margoengine/gltf/pbr';
import { bindGLTFCollisionSurfaces, terrainContactRegion } from 'margoengine/gltf/physics';
import type { Physics } from 'margoengine/physics';
import { corridorBand } from 'margoengine/terrain/corridor';

// survey(x, z): the source grid's height at a point on its 0.5 m spacing, undefined outside it.
type Survey = (x: number, z: number) => number | undefined;

function contactBand(engine: Engine, models: PBRModel[], world: Physics, survey: Survey) {
  for (const model of models) bindGLTFCollisionSurfaces(model, world);
  return corridorBand({ heights: survey, spacing: 0.5, regions: [terrainContactRegion(engine)] });
}
```

### Contact tags for meshes built in code: `tagMeshContact`

The contact format is intent, not points: a part declares its mode, its receiver (a name, a surface tag or the terrain), an optional contact face set and, for a moving part, its travel, and the engine derives the points from the geometry, the real pose and the terrain ([packages/blender/FORMAT.md, Contact intent](../blender/FORMAT.md#contact-intent-margocontact-without-points)). `tagMeshContact` is that intent for a mesh built in code.

A mesh made in code (a `@margoengine/materials` `createMesh` mesh: a table, a diagram model, a backdrop) takes the same contact a Blender `margo:contact` tag declares, with `tagMeshContact(mesh, { name, mode, on })`, and is then bound with `bindGLTFCollisionSurfaces` and checked every frame exactly like a tagged glTF asset: no visual-only exemption exists. `name` is its contact model name (unique in the scene, never `'terrain'`), which other meshes name as their receiver; `mode` is one of `fixed` (the scene's one world anchor, and none with a contact terrain bound), `supported` or `attached` on `on` (a mesh tagged this way, `'terrain'`, or a glTF target `{ model, name }`), `embedded` in the contact terrain, or `rolling` on the surface class `rollsOn` (with `treads`, `axle` and the receivers' `surface` class, as `margo:treads` and `margo:surface` give them).

The frame check derives the contact points the first time it meets the mesh, from the drawn geometry in its current pose and its drawn receiver, for meshes built in code and glTF assets tagged with intent alike: `supported`, the vertices whose cast along gravity meets the receiver within 1 mm on a face no steeper than 60 degrees (2 mm inside the witness window); `supported` also takes a vertex the cast along gravity passes by when the cast toward the receiver's closest point bears within 60 degrees of gravity (a cushion edge on a frame's edge); `attached`, the vertices whose closest point on the receiver's drawn surface (Ericson, *Real-Time Collision Detection*, 2004, section 5.1.5) lies in the contact band, cast toward that point onto a face turned toward them, so a vertex beside a convex edge of a faceted curve holds too; `embedded`, the vertices at which the drawn terrain stands 2 to 498 mm above. At most `count` (default 8) are kept, spread over the contact by farthest-point sampling (Eldar et al., "The farthest point strategy for progressive image sampling", IEEE TIP 6(9), 1997, https://doi.org/10.1109/83.623193). The points then stay with the mesh, so a mesh that moves off its receiver fails; after placing or moving something, `deriveSceneContacts(engine)` has the next check derive them again at the new pose. A part whose intent finds no point fails closed with `No supported contact for <name>: <reason>` (no receiver drawn, no vertex within 1 mm, ground too steep). `on: { surface: 'floor' }` takes any drawn mesh tagged `surface: 'floor'` as the receiver. `points` names the points instead, as `margo:contactPoints` does: mesh-local vertex positions and unit directions, six numbers each. A point that is not a vertex, a mesh tagged after it was bound, or a mode or receiver that does not exist throws `TypeError`.

```js
import { Engine } from '@margoengine/core';
import { boxGeometry, applyMatrix4 } from '@margoengine/geometry';
import { Material, createMesh } from '@margoengine/materials';
import { Physics } from '@margoengine/physics';
import { bindGLTFCollisionSurfaces, tagMeshContact, verifyGLTFSceneContacts } from '@margoengine/gltf/physics';

const engine = await Engine.create(document.querySelector('canvas'));
const at = (geometry, x, y, z) => applyMatrix4(geometry, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const plaster = new Material({ color: '#d8d0bf' });
// A table top (its top at y = 0) as the world anchor, a model block standing on it and a label on the block's face.
const table = tagMeshContact(createMesh(engine, at(boxGeometry(4, 0.1, 4), 0, -0.05, 0), plaster), { name: 'table', mode: 'fixed' });
const block = tagMeshContact(createMesh(engine, at(boxGeometry(1, 1, 1), 0, 0.5, 0), plaster), { name: 'block', mode: 'supported', on: table });
const label = tagMeshContact(createMesh(engine, at(boxGeometry(0.02, 0.4, 0.4), 0.51, 0.5, 0), plaster), { name: 'label', mode: 'attached', on: block });
await Physics.load();
const world = new Physics(null);
for (const mesh of [table, block, label]) bindGLTFCollisionSurfaces(mesh, world);
console.log(verifyGLTFSceneContacts(engine)); // 3 surfaces, each on its receiver
```

A contact face set (`margo:contactFaces`, exported as the vertex attribute `_MARGO_CONTACT`, 1 inside the set) limits the derived points to its vertices: a seat's cushion bears and its frame does not. An audit names a part whose vertices near the receiver all lie outside its set. `seatSceneContacts(model, { maxDistance })` seats a placed model before its points are sampled: it finds the gap along gravity from each candidate vertex of its `supported` parts to their receivers outside the model (faces no steeper than 60 degrees, facing the vertex) or to the drawn terrain (by bisection), searched `maxDistance` (default 0.5 m) above and below, moves the root by the smallest so the first vertex to meet its receiver rests on it, the way scatter grounds an instance, and calls `deriveSceneContacts`. It returns the travel in metres (negative lifts a sunk model) and throws when nothing is within reach. Before any terrain is bound, `terrainContactRegion` lists an embedded or terrain-supported part with intent by its ground line, its vertices within 0.5 m of its lowest along gravity.

```js
import { Engine } from '@margoengine/core';
import { boxGeometry, applyMatrix4 } from '@margoengine/geometry';
import { Material, createMesh } from '@margoengine/materials';
import { Physics } from '@margoengine/physics';
import { bindGLTFCollisionSurfaces, seatSceneContacts, tagMeshContact, verifyGLTFSceneContacts } from '@margoengine/gltf/physics';

const engine = await Engine.create(document.querySelector('canvas'));
const at = (geometry, x, y, z) => applyMatrix4(geometry, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const oak = new Material({ color: '#8a6a48' });
const floor = tagMeshContact(createMesh(engine, at(boxGeometry(4, 0.1, 4), 0, -0.05, 0), oak), { name: 'floor', mode: 'fixed' });
const crate = createMesh(engine, boxGeometry(1, 1, 1), oak);
crate.root.setPosition([0, 0.53, 0]); // dropped 3 cm above the floor
tagMeshContact(crate, { name: 'crate', mode: 'supported', on: floor });
await Physics.load();
const world = new Physics(null);
for (const mesh of [floor, crate]) bindGLTFCollisionSurfaces(mesh, world);
console.log(seatSceneContacts(crate)); // 0.03: moved down onto the floor
console.log(verifyGLTFSceneContacts(engine)); // 2
```

The scene and support checks certify the pose they receive. Two certified poses can have an intersecting joint path between them. The [rotating-arm regression](test/support-placement.test.js) places a seated arm clear of a 5 mm wall at both ends of a frame and uses `Physics.shapeCastNonlinear` to find the earlier impact from its rigid convex proxy. That cast is a separate physics query. The glTF checks currently have no automatic sweep over arbitrary skinned bone paths.

### Authored granular media

Put `extras.margo.granular` on the glTF document to couple an imported rigid assembly to granular material. Its `position` and `volume` fields point to `VEC3` and `SCALAR` accessors of scene-space rest positions in metres and volumes in cubic metres. The optional `material` accessor supplies a material-table index per point. `materials` uses the granular solver's material records. Set `spacing` in metres, select a stable `rate` level for the material and speeds, and give `contacts` as unique node indices of the assembly's authored swept convex hulls. An optional `floor` in metres is the numerical domain's passive lower boundary.

```js
import { applyGLTFPhysics, bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';

async function coupleAssembly(model, scenery) {
  const assembly = await applyGLTFPhysics(model);
  const sceneryBoundaries = bindGLTFCollisionSurfaces(scenery, assembly.physics);
  const movingBoundaries = bindGLTFCollisionSurfaces(model, assembly.physics);
  return { assembly, sceneryBoundaries, movingBoundaries };
}
```

The importer creates one rigid world and advances it and the granular solver from the same fixed clock before drawing. The solver reads the actual imported hull's vertices and friction and transfers its reaction back to that body. Read `assembly.granular` for material-point samples and contact impulses. Bind the model and its scenery before the first draw. The normal contact and swept-pose verification remains active. A granular record takes its own world. Its material points and reaction forces alone supply no drawn soil surface, axle constraint, or load-bearing certificate for a sleeping rigid body. Rendered sediment with changing geometry requires a corresponding surface binding. [Hu et al., MLS-MPM](https://yuanming.taichi.graphics/publication/2018-mlsmpm/) · [Granular solver](../physics/README.md)

### Authored undrained clay

Set `extras.margo.clay` on a rigid assembly with a bed grid and the indices of its swept contact bodies. In this example the bed is ten by eight cells, its position is in Y-up world metres, and the engine solves the rigid assembly at 960 Hz. The bed profile is scalar accessor 7 with 99 vertex heights in row-major order. `bedrock`, when present, is a second scalar accessor on the same grid. The bed and clay step on the same framework clock as the rigid solver. Defaults for omitted material values come from `ClaySoil`. [NAVFAC, *Handbook for Marine Geotechnical Engineering*, chapter 8](https://vulcanhammer.net/wp-content/uploads/2021/06/ada556807.pdf)

```json
{
  "terrain": {"columns": 10, "rows": 8, "width": 1.2, "depth": 1, "centre": [0, 0]},
  "elevations": 7,
  "contacts": [0],
  "rate": 4,
  "material": {"strength": 3200, "gradient": 1600, "density": 1700}
}
```

Read `assembly.clay.bed` for the evolving surface and `assembly.clay.soil` for bearing, forces and the sediment ledger. A bed grid needs a corresponding surface binding when its changing geometry is visible. Import one clay record per owned rigid world. Granular and wrapped-rope records also require their own worlds.

An optional `sound: { emitters: [{ node: 2, material: 'wood' }], historySeconds: 1 }` on the clay record binds a
modal track to a rigid node in that assembly. Use the same preset names as the physics package. The solver reads the
same committed rigid contacts that drive the meshes and returns mono PCM at 48 kHz from
`assembly.claySound.copySince(firstSample, track)`. The default retained history is 0.25 seconds. Drain it before
the samples expire, starting at sample 0. The modal preset is an acoustic approximation of the material. It does
not synthesize the soil reaction as audio or include microphone position and room effects. [O’Brien, Shen and Gatchalian, *Synthesizing Sounds from Rigid-Body Simulations*](https://escholarship.org/uc/item/41k3f19n)

An offline recorder can get the same live solvers with `clayContactSounds(stage.engine)` from
`@margoengine/gltf/physics`. It can drain previously submitted audio after the render steps the world. The
list contains only registered bindings and removes them when their model-physics bindings are disposed.

### Authored wrapped ropes

Place `extras.margo.wrappedRope` on the glTF document. Give it `nodes` in rope order, with `node` (a glTF node
index with an authored solid rigid body) and `point` (the attachment in that node's local coordinates). Give it
one entry in `wraps` per span. Use `null` for a straight span. A cylindrical wrap names its solid body node and
supplies `center`, a local unit `axis`, the radius to the line's centre, a `turn` of 1 or −1 and optional
`friction`. For example, a line over body 2 from body 0 to body 1 reads:

```json
{
  "nodes": [{"node": 0, "point": [0, 0, 0]}, {"node": 1, "point": [0, 0.1, 0]}],
  "wraps": [{"node": 2, "center": [0, 0, 0], "axis": [1, 0, 0], "radius": 0.12, "turn": 1, "friction": 0.3}]
}
```

```js
import { applyGLTFPhysics } from '@margoengine/gltf/physics';

async function useHoist(model) {
  const assembly = await applyGLTFPhysics(model);
  return { assembly, loadOnRope: () => assembly.wrappedRope?.tension(0) };
}
```

The two-way solver and the imported rigid bodies share the same committed 60 Hz clock. The wrapper uses the
body's transforms and requires a solid modeled boundary, with uniform positive scale on circular wraps. The
binding requires its own world and cannot also take `extras.margo.granular`. It exports forces and the current
taut path through `wrappedRope`. The import adds no visible geometry and certifies no contact for a drawn
line. A line's independent contact/sweep checks still need to receive its actual drawn boundary.
[Sueda et al., 2011, §5.2](https://www.cs.ubc.ca/sites/default/files/research/papers/2011/05/strands2preprint.pdf)
The package checks more than a named contact vertex. Candidate component pairs come from Margo Physics' AABB query. On the current pose it queries each mesh's edges against the other collider, and projects vertices against closed oriented shells to detect enclosure. Closed topology uses Margo's welded vertices and paired half-edges. The reference surface is declared once by the model document's `extras.margo.worldAnchor` node index. Other supported and attached objects must reach that reference through verified contacts. For support across separately loaded assets, a witness can name the receiving model in `target.model`. Author that name in the receiving document's `extras.margo.contactModel`; models without an authored name use their runtime root names. An unresolved or ambiguous name fails. [Mirtich, Fast and Accurate Computation of Polyhedral Mass Properties (1996)](https://people.eecs.berkeley.edu/~jfc/mirtich/massProps.html)

The posed-overlap check uses the physics world to find candidate bodies and the Margo triangle BVH to identify intersecting faces on their current surfaces. It refits the hierarchy after deformation. This works above the physics query's 4,096-triangle feature-label limit. Candidate faces undergo a plane and interval intersection test so two parts may touch at one point. The comparison uses 0.1 mm spatial tolerance. The geometric method follows [Möller, A Fast Triangle-Triangle Intersection Test](https://web.stanford.edu/class/cs277/resources/papers/Moller1997b.pdf).

For a part entirely inside another, the same BVH measures point clearance and counts all signed ray crossings of the closed shell in one query. It keeps separate faces of thin features distinct, even when they are closer together than the contact tolerance. When the ray strikes an edge or vertex, use the exact generalized winding number so the adjacent triangles cannot double-count that crossing. [Jacobson, Kavan and Sorkine-Hornung, 2013](https://igl.ethz.ch/projects/winding-number/)

### Seat or ground a posed model

`placeGLTFOnSupport` lowers a model in the direction of the world's gravity until a designated load-bearing surface meets a selected seat, floor or other support. The caller identifies the model surfaces that can carry its weight, such as the pelvis for sitting and soles for standing. Margo sweeps the whole posed model, including the limbs, along the same travel before moving it. A blocker, a missing collision boundary on visible geometry or an overlap with another visible model fails placement. The root position is restored if the settled pose fails validation.

```js
import { placeGLTFOnSupport, verifyGLTFSupport } from '@margoengine/gltf/physics';

// Call with already-bound models. Indices refer to their glTF render primitives.
function seatPerson(person, personBoundary, pelvisIndex, chairBoundary, cushionIndex) {
  const cushion = chairBoundary.bodies[cushionIndex].colliders[0];
  const pelvis = personBoundary.bodies[pelvisIndex].colliders[0];
  const options = { loadBearing: [pelvis] };
  placeGLTFOnSupport(person, cushion, options);
  return () => verifyGLTFSupport(person, cushion, options);
}
```

After a rig pose update, use the returned function to check support and the visible pose before rendering. The contact must oppose gravity and be within 0.5 mm of the selected surface. Placement travels at most 0.5 m by default. Pass `maxDistance` to change that range or `down` to specify a direction, including in a world with zero gravity. The caller selects or solves a joint pose with the rigging package. Placement translates that pose without changing joint angles. The sweep covers the translation and the pose check covers the instant at which it is called. Continuous joint rotation, balance, cushion compression and reaction forces require the corresponding rigging and dynamics solvers. Keep the [scene-wide production check](../../tools/shot/README.md) enabled for every frame.
