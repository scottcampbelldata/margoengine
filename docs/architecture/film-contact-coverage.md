# Film contact coverage: terrain, instances, visual meshes, rail movers

Status: design note (2026-12-05). It fixes the asset conventions that Blender assets must carry so that a whole film,
not only a glTF room, passes the frame contact verifier. The engine work that implements it lands package by package
(A to E below); each section names its owner. Nothing here is film code, and no rule here can be satisfied by a film.

## 1. What the verifier checks today

`verifyGLTFSceneContacts` (`packages/shared/scene-contacts.js`) runs on every kept picture subframe
(`tools/shot/physical-frame.mjs`, `tools/shot/render.mjs`). For every drawn mesh it requires a model-owned mesh source
(`setMeshSource`, `packages/gltf/src/model.ts`) and a live solver boundary (`bindGLTFCollisionSurfaces`,
`packages/gltf/src/collision-surfaces.ts`). Each mesh node declares `extras.margo.contact`:

- `fixed`: the one stationary world reference of the physics world, named by `doc.extras.margo.worldAnchor`;
- `supported` / `attached`: `samples` of `{primitive, vertex, target: {model?, node, instance?}, direction}`; each
  sample's posed vertex must meet the target's drawn and solver surface within the witness window (2 mm behind the
  vertex to 3 mm ahead, outward face toward the sample);
  `direction` is mesh-local, in the same glTF mesh space as the vertex and as `margo:contactPoints` positions (the
  mesh's own vertex coordinates: no parent node, model root or instance transform applied; a per-instance row in
  `extras.margo.contact.instances` too, so every row of a fitting whose instances only differ by their placement
  carries the same direction, whatever each instance's rotation): each
  frame the check casts along the mesh's current posed world direction (its node and instance world matrix applied,
  renormalised; `contactDirection`, `packages/shared/contact-witness.js`), so a model on a curve or a grade keeps the
  contacts it holds at rest. An `embedded` sample is the exception: straight down in the world whatever the pose. Until
  2026-12-05 the check cast the authored vector as a world direction, so a turned model missed every contact not along
  the turn's axis (a train's bench fittings on a curve: gap -0.91 m). A vertex on its receiver's edge or corner, or a
  witness ray running along or meeting the receiver on an edge, is judged by the facing faces the witness segment
  passes within `surfaceTolerance` of (0.1 mm, or 8 float32 steps at the coordinate), so the verdict does not change
  with where the model stands (KB-CONTACT-EDGE1, KB-CONTACT-KERNELFAR1);
- `dynamic`: a solver body with CCD on every step and complete step coverage.

A frame reports every miss at once: one error naming the first 20 with their signed gaps and a count of the rest
(`error.misses`). `auditGLTFSceneContacts` and `tools/shot/contact-audit.mjs` list the same misses on the CPU before any
render, with the nearest surface each point actually meets.

The bound collider is the node's own mesh, with no `motion` (fixed) or `motion.isKinematic: true` and no authored
velocity (an animation-driven kinematic body, such as each part of a rail-posed train). The verifier calls the
binding's `sync()` each frame, which refits every surface from the node's current world matrix and each instance row,
so samples are always met at the pose being drawn, never the bind-time pose (2026-12-05: the Last Train probe stopped
at load on `CarA_benchC_black` because the binder refused kinematic own-mesh colliders; it now binds them, and a
refused asset gets one error naming every refused node).

Every supported or attached assembly must reach the world anchor through verified contacts, and posed surfaces must not
interpenetrate (`packages/shared/posed-overlap.js`). A part the anchor path does not reach is named in the stop with its
nearest attempted path (`error.unanchored`: the longest chain of receivers it bears on, to where that chain bears on
nothing or loops back), and the CPU audit runs the same check (`unanchored`, exit 1), so it is caught before a render
(KB-CONTACT-ANCHORNAME1). Points derived from intent keep a witness on every receiver a part meets, so a sparse spread
never drops a part's one path to the anchor, and cached points are derived again when a receiver level they name is no
longer drawn (KB-CONTACT-PROXYTARGET1). Any other drawn mesh throws
`Missing model-owned collision for drawn mesh`. That is why Last Train, whose ground is `@margoengine/terrain`, whose
forests are scatter instances, whose sky is a package mesh and whose train is posed by `@margoengine/cinematic/rail`,
cannot pass: none of those are glTF primitives. A heightfield ground mesh built by `@margoengine/terrain/contact` `heightfieldTerrain` is the
one drawn mesh that needs no glTF collision: it is the contact terrain's own drawn triangles, the world anchor itself,
accepted only while it draws the geometry it was built with at an identity world matrix (KB-TERRAIN-MESHCONTACT1).

## 2. Names: contact models, targets and surfaces

Every loaded contact model has a stable name, used by other models to target it.

| Where | Blender custom property | Written to | Meaning |
|---|---|---|---|
| Scene | `margo:contactModel` (string) | `doc.extras.margo.contactModel` | The model's contact name. Default: its root node name. Must be unique in the scene. |
| Mesh object | `margo:contactTarget` (string or list) | `contact.samples[k].target.node` | The receiving object, by unique object name in its model. |
| Mesh object | `margo:contactTargetModel` (string or list) | `target.model` | The receiving model's contact name; omitted for the same model. |
| Mesh object | `margo:contactTargetInstance` (integer or list) | `target.instance` | The receiving instance of an instanced (EXT_mesh_gpu_instancing) receiver. |
| Mesh object | `margo:contactSurface` (string) | `target.surface` | A surface class instead of one object (section 6). |
| Mesh object | `margo:surface` (string) | `node.extras.margo.surface` | The surface class this receiver offers, for example `rail`, `floor`, `deck`. |

A list form gives one entry per point of `margo:contactPoints` (one entry per six numbers), so one object can bear on
two receivers (a car body on its front and rear bogies). A single string applies to every point.

Per-instance contacts: an instanced (EXT_mesh_gpu_instancing) object merged from several Blender objects, such as a
car's row of bins, keeps each source object's own contact tags as one row per instance in
`extras.margo.contact.instances`: `{ instance, source, properties }`, where `properties` holds that object's
`margo:contact`, `margo:contactPoints` and target tags. Rows are in instance order (row `k` has `instance: k`), their
count equals the instancing accessor count, and each row's `margo:contact` equals the object's. Decoding writes
`contact.instances[k]`, one sample list per row, and the verifier checks each drawn instance against its own list.
Flat contact tags left on the object must agree with row 0. An object with neither flat `margo:contactPoints` nor
valid rows fails at decode, naming the object.

Reserved model name: `terrain` is the drawn terrain of section 3. It has no nodes, so a sample on it names only
`target.model = "terrain"`.

Level-of-detail pairs: objects named `<base>_lod0`, `<base>_lod1`, ... form one LOD group. Each LOD object carries its
own contact tags and points (its own vertices). A target names the base (`margo:contactTarget = "Platform"`) and
resolves to whichever member is drawn on that frame. Hidden members keep their bodies disabled (section 7).

Who resolves the tags: Codex writes only Blender object and scene custom properties, exported as glTF extras (stock
exporter, Include > Custom Properties). Nobody hand-writes primitive or vertex indices. The resolver that turns
`margo:contactPoints` into `{primitive, vertex}` samples today runs only for `.margo` scenes (`margoComponents`,
`packages/blender/src/components.ts`); it moves into a shared resolver that `loadGLTF` also runs on `.glb`/`.gltf`
documents, with the same errors (missing vertex, ambiguous name, float32-exact positions in mesh-local glTF
coordinates: metres, Y up, so Blender `(x, y, z)` is written `(x, z, -y)`).

## 3. A. Terrain as contact surface and world anchor (`@margoengine/terrain/contact`)

`bindTerrainContacts(engine, stream, {name = 'terrain'})` takes the `TerrainStream` the film attached (its far ring and
holes included) and:

1. registers the terrain with the engine's contact check, which meets every terrain-targeted sample against the height
   the stream drew this frame (`TerrainStream.drawnHeightAt`, one source with the picture), outside its holes;
2. makes the terrain the world anchor of the check.

As built (2026-12-05, `bindTerrainContacts(engine, stream)`): the terrain draws as a plugin, not a scene mesh, so it
needs no mesh source. It is not yet a collider in the physics world (no Last Train body rests on it dynamically); that
and posed-overlap testing against the ground are open limits in `docs/limits.md`. A glTF object that also declares
`margo:contact = fixed` is an error (`Two world anchors`), so terrain-grounded assets never use `fixed`.

A glTF object standing on the ground is `margo:contact = supported`, `margo:contactTargetModel = terrain`, no
`margo:contactTarget`, and `margo:contactPoints` at its footings with direction `[0, -1, 0]`.

Drawn surface (fail-closed fix, 2026-12-05): the check meets each sample against the clipmap triangle drawn over it
last frame, at its ring's level of detail, morph and fan diagonal (`clipmapHeightAt`, the CPU twin of the terrain's
vertex shader), from vertex heights that include the far ring's blend. A height that reads a tile that is not resident
is no height, and fails. A hole is the mask cell and threshold the fragment test reads (`HOLE_CUT`, one constant for the
shader and the CPU); the segment's ends, its crossing and the normal's probes must all be outside holes. A surface
without a hole test is refused unless bound with `holes: false`. Before the first frame nothing is drawn, so every
terrain sample fails.

## 4. C. Pictures with no physical surface: drawn outside the scene, or declared graphics-only by the shot file

There is no visual-only mesh registry and no way, in film code or in a package, to mark a scene mesh as exempt from the
contact check. A drawn scene mesh is physical, whoever creates it (2026-12-05 review: a `createGraphicMesh` that any film
could call reopened the exemption Scott banned, so it was removed before any film relied on it).

- Sky, clouds, fog, light shafts, post-process, text and lines draw as engine plugins, not scene meshes, so the verifier
  never sees them.
- A shot that draws only cards and graphics (a title, a chapter card, a map overlay) is declared by the trusted shot
  configuration, `"graphicsOnly": true` in its shot file (`tools/shot/shot-file.mjs`), never by film source. For such a
  shot `tools/shot/physical-frame.mjs` returns 0 surfaces only after confirming the frame draws no visible scene mesh
  (geometry or mesh source); any world mesh fails with `A graphics-only shot draws a world mesh`. Every other shot still
  needs a package verifier (`Missing solver boundary verifier for this scene`), and the verifier has no all-graphics
  early return.
- The frame evidence seals the declaration with the frame (`tools/shot/capture-record.mjs`): a 0-surface frame without
  `graphicsOnly`, or a sealed frame with the flag added or dropped, fails; `encode.mjs` and the film manifest carry it.
- The registries and verifiers cannot be replaced or forged (2026-12-05 reviews). One module instance owns them all,
  `@margoengine/math/registry`: every package that uses a registry declares `@margoengine/math` and imports that entry
  (none bundles or copies it), and it defines each global as a non-writable, non-configurable property when the owning
  package loads: `mesh-sources`, `geometry-surfaces`, `model-collision-surfaces`, `scene-terrain-contacts`,
  `ground-claims`, `scatter-contacts`, `scatter-attachments` as WeakMaps; `verify-scene-contacts`
  (`@margoengine/gltf/physics`), `verify-scatter-contacts` (`@margoengine/scatter/contact-check`) and
  `verify-production-water` (`@margoengine/water/production`) as frozen functions. It accepts only slots it created itself, so a lookalike
  defined by code that ran first, even a locked, genuine WeakMap a film kept a handle on, throws `Forged engine
  registry` or `Forged engine verifier` at load (a page holding two copies of the module fails the same way). Records
  such as ground claims are issued through its `engineRecord` brand, and the check accepts only issued ones. The frame
  check never calls what it finds on globalThis: the render realm imports the verifier modules itself, by the page URL
  their own imports resolve to (`packageVerifierUrls`), and the installed global must be that function
  (`The installed verify-scene-contacts verifier is not its package's own` otherwise).
- The film gate (`tools/shot/package-picture.mjs`) constant-folds string concatenation, literal-only template literals,
  `Array#join` and `concat` before matching any `margoengine.<name>.v<n>` registry key as a substring, refuses every
  `Symbol.for` of a `margoengine.` key (a registry added later is covered without a list) and any import of
  `math/registry`, and rejects a
  `Symbol.for` or dynamic `import()` whose argument does not fold to a literal, symbol reflection
  (`getOwnPropertySymbols`, `Reflect.ownKeys`) and any relative import into `packages/` or `shared/`. `Symbol` may only
  be called or read for a well-known symbol; an alias, a computed member, `globalThis.Symbol`, or `Symbol.for` /
  `Symbol.keyFor` used other than as a direct call with a static string (`.call`, `.apply`, `.bind`, `Reflect.apply`)
  is refused. Every module a film runs is parsed: an import must be an `@margoengine/*` or `node:` package or a relative
  or root-relative path; `data:`, `blob:`, `http(s):`, `file:`, protocol-relative and bare third-party specifiers are
  refused (`tools/shot/film-contact-source.mjs`), as are `new Worker`, `new SharedWorker`, `importScripts` and service
  workers. Pages allow only module or classic scripts with a plain local `src` (no import maps, no remote scripts).

Consequence for explainers and graphics pages: ground planes, walls, panels, plaster maps, model tracks, trees and houses
built with `createMesh` in a film are physical-looking geometry. They become Blender assets with contact tags (a gallery
floor is that scene's `fixed` anchor) or a package-owned physical surface; a shot showing only flat cards is declared
`graphicsOnly` in its shot file. A mesh built in code takes the same tag as a Blender asset through
`tagMeshContact` (`@margoengine/gltf/physics`): its mode, receiver and contact points (derived from its posed geometry:
the ground line, or the faces touching its receiver) are written into its model document exactly as `margo:contact`
would write them, it is bound with `bindGLTFCollisionSurfaces`, and the frame check meets it like any glTF asset.

## 5. B. Scattered instances grounded on terrain (`@margoengine/scatter/contact`)

`bindScatterContacts(scatter, terrainContacts)` gives every instance of a `Scatter`, `GrassScatter` or procedural stand
an engine-owned claim on the terrain, built from the placement the scatter package computed (never re-sampled by a
film). A rooted instance uses the new `embedded` mode:

- the asset or generator declares a ground ring: points on its own ground line (local `y = 0`), its lowest level;
- the verifier casts from `GROUND_EMBED_MAX` (0.5 m, one engine constant) above each posed ring point, down as far: the
  drawn ground must stand 0 to `GROUND_EMBED_MAX` above every point. A floating instance (its ground line above the
  ground) and a buried one (ground more than `GROUND_EMBED_MAX` above it) both miss and fail. No asset or generator
  sets its own depth;
- posed-overlap testing excludes the embedded band, and only that band, from the instance-terrain pair.

The scatter package must keep `slope * ring radius` within `GROUND_EMBED_MAX` at each placement or reject the
placement; the claim is checked, not assumed. Grass blades use one ring point (their root).

The same mode serves glTF assets. As built (2026-12-05, `packages/gltf/src/margo-tags.ts`): `margo:contact = embedded`,
`margo:contactTargetModel = terrain`, `margo:contactPoints` at ground-line vertices with the direction `[0, -1, 0]`;
there is no `margo:embed` (refused): every embedded object is met within the one engine band `GROUND_EMBED_MAX`, the
claim code's cast from each posed vertex. Instanced glTF rocks get one ring per instance (each instance's own posed
vertices), and an embedded object reaches the anchor through the terrain. Only the terrain receives an embedded
object: a glTF receiver would need posed-overlap testing to leave out the embedded band, which is not built.

As built (2026-12-05): `packages/shared/ground-claim.js` (`setGroundClaim(mesh, owner, ring)`, key
`margoengine.ground-claims.v1`). A claim is a ring of mesh-local points and carries no tolerance: the verifier requires
every point on the mesh's own lowest level and inside its footprint (from its stored vertices), the mesh upright (its up
column +y within 1e-4), and the drawn ground 0 to `GROUND_EMBED_MAX` (0.5 m, one engine constant) above each point,
cast through `TerrainContacts.witness`. A floating mesh fails whatever its producer sampled; a buried, tilted or forged
claim, a ring off the mesh's bottom, a claimed mesh that also has a model mesh source, or a scene with no contact
terrain fails. A claimed mesh counts as a surface only once its ring is met.

Scatters (as built 2026-12-05, `@margoengine/scatter/contact-check`, replacing the `bindScatterContacts(scatter,
terrainContacts)` sketch above): `bindScatterContacts(engine, scatter, { on? })` records an issued binding per scatter
(`margoengine.scatter-contacts.v1`). The verifier `margoengine.verify-scatter-contacts.v1`, frozen at load, takes every
`Scatter` plugin of the engine's scene (one without a binding fails), reads back what each drew through
`@margoengine/scatter/read` (every LOD ring, every drawn instance) and meets each with the engine's contact terrain,
never a film's sampler: the ring is the ring mesh's lowest level at scale 1 (up to 8 outline points) or, for grass, one
root a blade (`grassBladeRoots`, the vertex stage's hash on the CPU); the instance is upright unless the scatter's
`alignToGround` tilts it; the ground stands 0 to `GROUND_EMBED_MAX` above every point. A scatter bound `on` a grounded
one (crowns on trunks: same seed and reach, so the same instances) passes an instance only where the stem drew a
passed instance with the same transform and the crown's lowest point lies inside the stem's bounds (above its ground
line, within its `reach`). It resolves to the instances checked; zero checked while the draw commands drew some fails.

Hero attachment (KB-LT-HERO-CONTACT1, closed): `attachToScatter(mesh, stem)` issues an attachment
(`margoengine.scatter-attachments.v1`) naming the one-instance stem scatter `ConiferStands.heroes` creates. The
scene-mesh check defers an attached mesh to the scatter verifier (and fails if that verifier is not installed or the
mesh also has a model source or ground claim); the scatter verifier passes it only when the stem's instance is drawn
and passed its ground check this frame, the mesh matrix equals that instance's read-back transform and the mesh's
lowest point lies within the stem's bounds. While the stem's instance is culled the mesh passes uncounted only if its
box lies wholly outside one of the engine camera's planes (it is not in the picture either). `plantConiferStands`
binds every stand's trunks, its crowns `on` them and each hero's twig and needle meshes.

Frame check: `checkPhysicalFrame` always requires the scatter verifier beside the scene verifier, imports
`@margoengine/scatter/contact-check` itself by its served URL (`packageVerifierUrls().scatter`), checks the installed
global is that function and adds its count to the surfaces. Still open: the scatters other packages attach (KB-SCATTER-CONTACTBIND1), and ring points kept within the band on slopes
(KB-SCATTER-EMBED1).

## 6. D. Rail-driven movers (`@margoengine/cinematic/rail` contact binding)

`RailConsist` is the one source of every wheelset, bogie and body pose. `bindRailContacts(consist, model, physics)`
records which model nodes the consist drives and, on every frame, checks that each driven node's drawn world pose equals
the consist pose for that time (the film keeps applying the pose; the verifier refuses a node posed from anywhere
else). A wheelset carries the new `rolling` mode:

| Blender custom property | Example | Meaning |
|---|---|---|
| `margo:contact` | `rolling` | The object rolls on a surface class. |
| `margo:contactSurface` | `rail` | Receivers are any drawn node with `margo:surface = rail`. |
| `margo:contactTargetModel` | `line` | The model holding the rails. |
| `margo:treads` | `[0.53, 0, 0, 0.375, -0.53, 0, 0, 0.375]` | Per wheel: tread circle centre (mesh-local glTF coordinates) and rolling radius, metres. |
| `margo:axle` | `[1, 0, 0]` | Axle direction, mesh-local unit vector. |

A surface class, not a named rail object, is targeted because a moving train crosses many rail objects.

The witness per wheel and frame: with `c` the posed tread centre, `a` the posed axle and `u` the track `up` from the
consist's `RailFrame` (cant included), the nominal contact point is `p = c - r * normalize(u - (u . a) a)`. It must lie
on the drawn wheel (a ray from `c` toward `p` meets the wheel mesh at `r` within the window, so the declared radius is
the drawn tread) and on a drawn `rail` receiver (the normal witness window, outward face toward the wheel). A wheel
off the rail, a wrong radius or a rail head not at the consist's rail-top line fails.

The tread circle is the rolling (taping-line) circle of the wheel profile, 70 mm from the wheel's inner face for EN 13715
profiles. `RailConsist` holds the wheelset centred on the track, so the nominal taping-line contact is the contact the
simulation implies; lateral wheelset dynamics would move it across the head and are out of scope (recorded in
`docs/limits.md` when D lands). The rail mesh's head tops must follow the same `RailTrack` points within the window,
so the line model is built from the survey that builds the track.

As built (2026-12-05, `packages/shared/scene-contacts.js`): `margo:contact = rolling` resolves through
`resolveMargoTags`; the check takes `u` from the physics world's gravity made square to the posed axle (on a grade
this leans the contact point along the rail by `r sin(grade)`, which lowers it by `r (1 - cos(grade))`, 0.17 mm for a
0.375 m wheel on a 3 % grade), meets the drawn tread from outside at radius `r` and a drawn `rail`-class receiver
beneath it within the witness window. The check does not yet compare the driven node poses with the `RailConsist`
pose (the film applies the consist pose; the drawn wheel on the drawn rail is what is checked), recorded in
`docs/limits.md`.

Bogie frames are `supported` on their wheelsets (points at the axlebox seats, `margo:contactTarget` the wheelset per
point) and car bodies `supported` on their bogies (points at the centre pivots, a list of two targets). The rails are
`supported` on sleepers, sleepers on ballast, ballast on terrain or on a structure deck: one path to the anchor.

## 7. E. Strap-driven parts and LOD pairs

`HangingStraps` and `LooseObject` (`@margoengine/physics/straps`) are the one source of curtain and cup motion; the film
applies their poses to glTF nodes, which the verifier checks like any posed node. Curtains are `attached` to their rod
(points on the top hem, target the rod) and the cup is `supported` on the table (points on its foot ring, target the
table top). A curtain swung through glass fails posed overlap. LOD switching moves from the film into a package call
over the LOD groups of section 2; `bindGLTFCollisionSurfaces` already keeps hidden members' bodies disabled.

As built (2026-12-05): the straps need no new path. Last Train poses its curtains and cup through `NodeRig`
(`@margoengine/gltf/scene`) from the one `HangingStraps` / `LooseObject` state, so the scene check meets them as posed
glTF nodes with their own `attached` / `supported` points. LOD switching is `lodSwitch(engine, models, { distances })`
in `@margoengine/gltf/scene`: it finds the `<base>_lodN` groups per model, measures each from its `_lod0` world box and
shows exactly one member per `update(eye)`. Last Train's valley loop moved into it unchanged (one hand-over at 60 m,
the same box distance); `packages/gltf/test/lod-switch.test.js` covers the bands, the exact hand-over and the
refusals (descending distances, a group with more members than hand-overs).

## 8. What Last Train's assets need

Wiring (2026-12-05): `last-train.js` binds its TerrainStream as the contact terrain and the train and every valley model
through `bindGLTFCollisionSurfaces`, and `mountExplainer` binds each explainer's loaded assets (and C15's train) before
its studio set is added, all through `bindSceneContacts` of `@margoengine/gltf/physics` (the engine's one contact world;
it lived in the film as `bindContacts` until 2026-12-06) and `bindTerrainContacts` of `@margoengine/terrain/contact`. A
model without authored collision stops the page at setup, naming it. No shot of `last-train-full.film.json` is
card-only (every shot films the world under its cards), so none is declared `graphicsOnly`. The stands bind their trunks,
crowns and hero meshes (`@margoengine/biomes/conifer-stands`) and the film binds its grass and stones
(`bindScatterContacts`). Still failing the frame check until their owners land: the far stands' downhill ring edge
with `sink: 0` (KB-SCATTER-EMBED1), the studio set and C9 sand (KB-LT-EXPLAINER-CONTACT1), and the graphics pages' diagram meshes.

Every drawn mesh object also needs `margo:collider = mesh` (the role tags require the object's own mesh collider).

- `train/train-lod0.glb`: scene `margo:contactModel = train`. Wheelsets (`<Vehicle>_Bogie_<F|R>_Wheelset<n>`):
  `rolling`, `margo:contactSurface = rail`, `margo:contactTargetModel = line`, `margo:treads`, `margo:axle`. Bogies:
  `supported` on their wheelsets. Bodies: `supported` on `<Vehicle>_Bogie_F` and `_R`. Interior parts (seats,
  benches, tables, lamps, racks, doors, windows): `supported` or `attached` to the body or floor. Curtains: `attached`
  to their rods. Cup: `supported` on its table. No `fixed`.
- `valley/gltf/line.gltf`: scene `margo:contactModel = line`. Rails: `margo:surface = rail`, `supported` on sleepers.
  Sleepers on ballast, ballast on terrain or on the `structures` deck or tunnel invert.
- `structures`, `station`, `village`: their scene contact names; footings `supported` (or `embedded`) on terrain;
  every part on a path to them. No `fixed`.
- `rocks`: `embedded`, target terrain (`margo:contactTargetModel = terrain`), `margo:contactPoints` at ground-line
  vertices with the direction `[0, -1, 0]`, the ground 0 to `GROUND_EMBED_MAX` above each, per instance. No
  `margo:embed`: decode refuses it.
- Instanced objects merged from several objects (bins, benches): one contact row per instance in
  `extras.margo.contact.instances` (section 2).
- Each `_lod0` / `_lod1` object: its own tags and points.
- Explainers and graphics pages: the gallery floor, panels and diagram models as a Blender scene with its own `fixed`
  floor (a separate physics world); card-only shots declared `graphicsOnly` in their shot files.

## Sources

- Khronos glTF working group, [KHR_physics_rigid_bodies and KHR_implicit_shapes](https://github.com/KhronosGroup/glTF/pull/2424)
  (draft, 2023-2025): bodies, mesh colliders,
  motion types; Margo's contact intent stays in extras because the extension has no support or contact declarations.
- Khronos, [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html) (2021): node
  hierarchy, extras, Y-up metres.
- Khronos, [EXT_mesh_gpu_instancing](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing)
  (2021): instance order, which `target.instance` indexes.
- C. Ericson, *Real-Time Collision Detection*, Morgan Kaufmann, 2004, ch. 5 and 7: ray and segment tests against
  heightfield grids.
- J. Amanatides and A. Woo, "A Fast Voxel Traversal Algorithm for Ray Tracing", Eurographics 1987: the cell walk a
  heightfield ray query uses.
- F. K. Musgrave, "Grid Tracing: Fast Ray Tracing for Height Fields", Yale YALEU/DCS/RR-639, 1988.
- P. Lindstrom, D. Koller, W. Ribarsky, L. F. Hodges, N. Faust and G. A. Turner, "Real-Time, Continuous Level of
  Detail Rendering of Height Fields", SIGGRAPH 1996: screen-space error bound used for the drawn-tile tolerance.
- F. Losasso and H. Hoppe, "Geometry Clipmaps: Terrain Rendering Using Nested Regular Grids", SIGGRAPH 2004.
- J. Pombo, J. Ambrósio and M. Silva, "A new wheel-rail contact model for railway dynamics", Vehicle System Dynamics
  45(2), 2007, 165-189: contact point search on wheel and rail profiles.
- A. A. Shabana, K. E. Zaazaa and H. Sugiyama, *Railroad Vehicle Dynamics: A Computational Approach*, CRC Press, 2008.
- S. Iwnicki (ed.), *Handbook of Railway Vehicle Dynamics*, CRC Press, 2006, ch. 3 and 4.
- EN 13715:2020, Railway applications - Wheelsets and bogies - Wheels - Tread profile (taping line).
- EN 13674-1:2011, Railway applications - Track - Rail - Vignole railway rails 46 kg/m and above.
