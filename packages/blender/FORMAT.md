# .margo v1 and v2

All numeric binary fields are little-endian. Maximum file length is 8 GiB. A file of at most 256 MiB is version 1; a larger one is version 2, which differs only in the header length and the section table (see "Version 2" below). Readers accept both; the writers emit version 1 whenever the file fits, so older readers keep opening ordinary files. Decoded geometry and decoded images are each bounded at 2 GiB per file. Offsets below are byte offsets from the start of the file, independent of any enclosing ArrayBuffer view. Files and all sections are padded to four-byte boundaries. Padding is not included in section lengths.

## Header: 64 bytes

| Byte offset | uint32 value |
| --- | --- |
| 0 | `0x4f47524d` (ASCII `MRGO`) |
| 4 | Version `1` |
| 8 | Exact padded file length |
| 12 | Section count, 3..4096 |
| 16 | Section table offset, always `64` |
| 20 | Flags: `0`, or `1` for an animated file (see "Animated files") |
| 24 | Default vertex stride, `80`; a type-2 section's compact layout flag overrides it to `24` |
| 28..60 | Reserved, always `0` |

## Version 2 (files above 256 MiB)

Header word 1 is `2`, word 2 holds the low 32 bits of the file length and word 7 (reserved in version 1) the high 32 bits. Each section table row is 24 bytes: `type` (uint32), `flags` (uint32), `offset` (uint64), `byteLength` (uint64); every other rule (payload order, padding, offsets equal to the padded end of the previous payload) is unchanged. The Python writer streams the sections to disk one at a time, and `loadMargo` reads a download into one buffer of the declared length (`Content-Length`) with `AbortSignal` and an `onProgress(loaded, total)` callback, so a 1-2 GB file is held once. A file over 8 GiB is refused by name.

## Section table

Immediately after the header, each section has four uint32 fields: `type`, `offset`, `byteLength`, `flags`. These section headers describe the mesh buffers referenced by each primitive. Type-2 flags select the vertex layout; type-3 flags select the index format. Other section types require zero flags. Unknown values and combined index flags are rejected. Payloads follow the table in table order. Each offset must equal the padded end of the previous payload (or table for the first). Overlapping sections, unknown types, gaps and trailing data are rejected. Shared resources reference the same section ID rather than overlapping table entries. Compact/PBR vertices and uint16/uint32 indices may coexist in one file. Existing v1 files use zero flags and retain their original layouts; older readers reject the new flags explicitly.

| Type | Content |
| --- | --- |
| 1 | UTF-8 JSON manifest; only section 0; maximum 1 MiB |
| 2 | Packed vertices; nonzero multiple of 80 bytes (flags `0`) or 24 bytes (flags `1`) |
| 3 | Triangle indices; nonzero multiple of 6 bytes (UINT16) or 12 bytes (UINT32) |
| 4 | Embedded image: RGBA8 non-interlaced PNG, or a JPEG (`images[i].mimeType` says which) |
| 5 | Animation data (animated files only): skin influences, inverse bind matrices, morph deltas and keyframes |
| 8 | Embedded KTX 2.0 texture (Basis Universal), static files only; see "KTX2 textures" |

## Index format: type-3 section header flags

| Flag | Storage | Selection |
| --- | --- | --- |
| `0x00` | Little-endian uint32 | Legacy v1 files; accepted by the reader |
| `0x01` (UINT16) | Little-endian uint16 (`<H`), 2 bytes per index | Maximum index < 65,536 |
| `0x02` (UINT32) | Little-endian uint32 (`<I`), 4 bytes per index | Maximum index >= 65,536 |

The writer accepts little-endian uint32 input indices, checks the vertex count and maximum index, then chooses the smallest valid format. Every index must be less than the primitive's vertex count. Index sections contain complete triangles. The reader expands uint16 indices to uint32 for the existing renderer; uint32 indices retain views of the input.

## Manifest

The manifest uses glTF 2.0 conventions for `asset`, `nodes`, `scenes`, `scene`, `materials`, `textures`, `samplers` and optional `extras`. This is a static prepared scene, not a glTF asset: buffers, bufferViews, accessors, skins, animations and required extensions are prohibited.

`meshes[i].primitives[j]` contains `vertices` and `indices` as zero-based section IDs of types 2 and 3, plus an optional material index. `mode` may be omitted or equal 4. The exporter also records local `bounds` as `[minX,minY,minZ,maxX,maxY,maxZ]`; the renderer computes world bounds from geometry. Primitive accessors, morph targets and extensions are prohibited.

`images[i]` contains a type-4 `section` ID and `mimeType: "image/png"` or `"image/jpeg"`. The exporter carries an unedited 8-bit file image (RGBA8 PNG or JPEG, 4096 pixels or less a side, size matching Blender's) as its own bytes, without re-encoding; generated, edited, float, premultiplied or other-format images (WebP, TIFF, 16-bit PNG) are re-encoded as PNG. KTX2 sources use the type-8 section below. External image URIs are prohibited. PNG header dimensions are checked before decoding; decoded dimensions must match. Dimensions are 1..4096 and aggregate decoded RGBA storage is bounded at 2 GiB.

The Blender writer emits one image entry for each distinct PNG or JPEG byte sequence. A texture keeps its
own sampler and its index in the texture table when it shares an image source with another texture.
[glTF 2.0 texture data](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#texture-data)

Nodes use TRS (quaternion xyzw) or an affine, non-sheared column-major matrix. They may reference meshes and use children with the existing PBR hierarchy rules. The exporter flattens evaluated world transforms to root-level TRS. Object metadata is `extras.margo: {id: string, properties: {...}}`; runtime handles are allocated independently.

Materials may carry the glTF material extensions `KHR_materials_emissive_strength` (HDR emission: `emissiveFactor` in [0,1] times `emissiveStrength`, read by every loader), `KHR_materials_transmission`, `KHR_materials_ior`, `KHR_materials_clearcoat`, `KHR_materials_sheen`, `KHR_materials_diffuse_transmission`, `KHR_materials_volume` and `KHR_materials_volume_scatter` (draft), listed in the manifest's `extensionsUsed`, never `extensionsRequired`, so a reader that ignores them still draws the base PBR material. `@margoengine/blender/pbr-ext` draws them. Texture infos may carry `KHR_texture_transform` (a Mapping node's offset, rotation and scale), also listed in `extensionsUsed`; materials may carry `occlusionTexture` and a packed `metallicRoughnessTexture`.

## PBR vertices: 20 Float32 values, 80 bytes (flags `0`)

| Float offsets | Meaning |
| --- | --- |
| 0..3 | Position xyz, w = 1 |
| 4..7 | Unit normal xyz, w = 0 |
| 8..11 | Unit tangent xyz, handedness ±1; w = 0 means derivative tangent frame. The Blender add-on always writes a unit tangent orthogonal to the vertex normal and w = ±1 on a mesh with a UV map (a zero or non-finite tangent from Blender is rebuilt, any unit vector orthogonal to the normal), and w = 0 only on a mesh without one |
| 12..15 | UV0 xy, UV1 xy |
| 16..19 | Linear vertex color RGBA, each in [0,1]; the Blender add-on writes the mesh's render colour attribute here, white where there is none |

All values must be finite. Each primitive has 3..1,000,000 vertices and triangle indices within its vertex count. Unit-vector tolerance is 0.001. Positions/UVs use the existing glTF PBR shader layout. Blender Z-up coordinates become `(x,z,-y)` in meters; UV V is inverted for top-down images and tangent handedness follows Blender's glTF exporter. Color/emissive textures use sRGB; normal and metallic-roughness textures use linear channels.

## Compact vertices: 6 Float32 values, 24 bytes (flags `1`)

| Float offsets | Meaning |
| --- | --- |
| 0..2 | Position xyz |
| 3..5 | Unit normal xyz |

Meshes without UVs, tangents or vertex colors use this layout. Positions and normals have the same finite-value, unit-vector and vertex/index limits as PBR vertices. The writer accepts `stride: 24` on a primitive and encodes it as a vertex-section flag, omitting it from the manifest. Omitted stride defaults to `80`.

The reader expands each shared compact geometry once into the existing PBR renderer layout: position w = 1, normal w = 0, zero tangents/UVs and white vertex color. PBR vertices and uint32 indices remain typed-array views of the input. Aggregate decoded geometry, including expanded vertices and indices, is bounded at 2 GiB before allocation. GPU uploads copy bytes. Unknown versions, default strides and layout flags fail explicitly; this file is not a dump of the engine's Wasm memory or device-specific uniforms.

## Components (`margo:` tags)

Level-of-detail groups (`<name>_LOD0`, `_LOD1`, ...) are written as `extensions.MSFT_lod.ids` on the `_LOD0` node, with `extras.MSFT_screencoverage` from the levels' `margo:lod_coverage` properties and `MSFT_lod` in `extensionsUsed`; the coarser levels are not scene roots. See the package README.

Object custom properties whose names start with `margo:` are kept in `extras.margo.properties` (strings, booleans, finite numbers, and arrays of up to 32 finite numbers). `@margoengine/blender/components` reads the tags its README lists (`margo:collider`, `margo:body`, `margo:light`, `margo:script` and their settings) and writes them into the decoded document as KHR_implicit_shapes, KHR_physics_rigid_bodies and KHR_lights_punctual; the file itself holds only the properties, so the format does not change and older readers keep them as data. The exporter writes these tags itself for Blender lights and cameras (mesh-less nodes; a camera also has `margo:camera`, `margo:yfov` or `margo:ymag`, `margo:aspect`, `margo:znear`, `margo:zfar` and, for the scene camera, `margo:active`), which the components entry turns into KHR_lights_punctual lights and glTF cameras.

## Animated files (header flag `1`)

An exported scene with an Armature modifier or shape keys sets header flag `1` and adds one type-5 section. The static reader (`decodeMargo`, `parseMargo`, `loadMargo`) refuses such a file by name; `@margoengine/blender/anim` reads both kinds. In an animated file the manifest may also hold, with glTF 2.0 meaning:

- `bufferViews[i]`: `{section, byteOffset, byteLength}` with `section` the type-5 section ID and `byteOffset` relative to it. Views lie inside the section.
- `accessors`, `skins` and `animations`, referring to those views. Joints are UNSIGNED_SHORT VEC4, weights FLOAT VEC4 normalised to sum 1, inverse bind matrices FLOAT MAT4, keyframe times FLOAT SCALAR in seconds from the clip's first frame with min and max, morph deltas FLOAT VEC3 with min and max.
- primitive `attributes` with only `JOINTS_0`, `WEIGHTS_0`, `JOINTS_1` and `WEIGHTS_1` (up to eight influences), and `targets` with `POSITION` (and optional `NORMAL`) accessors. Vertices and indices stay in type-2 and type-3 sections.
- mesh `weights` (the shape-key values at export) and `extras.targetNames` (the shape-key names).
- nodes with `children` and `skin`: each armature becomes a node at its world transform with one child node per bone, in the bone hierarchy. A joint's TRS is the pose shown at export; the inverse bind matrices hold the rest pose. A skinned mesh's node is the identity, as glTF ignores it.

Each action becomes one clip named after it: the armature's active action and its NLA strips' actions, and the shape keys' actions, sampled at every frame of the action's range with LINEAR interpolation (rotations as continuous quaternions). A clip starts from the pose shown at export, so a bone or key the action does not key keeps that pose; channels equal to it throughout are omitted. Object-level animation, constraints' targets outside the armature and drivers are baked into the bone samples only.

`margoToGLTF(bytes)` turns either kind into a glTF 2.0 document whose single buffer is the file: type-2 sections become interleaved bufferViews (stride 80: POSITION 0, NORMAL 16, TANGENT 32 when no tangent has w = 0, TEXCOORD_0 48, TEXCOORD_1 56, COLOR_0 64; stride 24: POSITION 0, NORMAL 12), type-3 sections index accessors, type-4 sections images, and the manifest's views move by their section's file offset.

## Curves, points and volumes (header flag `2`)

With "Curves, points and volumes" on (`export_scene(..., curves=True)`), visible curves objects (legacy curves, hair curves and curves made by geometry nodes, read from the object's evaluated geometry), point clouds and volumes are written as data, header flag `2`. The static and animation readers refuse such a file by name; `@margoengine/blender/curves` reads it, and its meshes as `decodeMargo` does. A file holds either animation (flag `1`) or shapes (flag `2`), never both. Two more section types are allowed, both with zero flags:

| Type | Content |
| --- | --- |
| 6 | Shape data: little-endian Float32 values, viewed by the manifest's `curves` and `pointClouds` |
| 7 | One volume's grids as an OpenVDB file, as Blender's `VolumeGrids.save` writes it |

The manifest adds three arrays, and a node points at one entry with `curves`, `points` or `volume` (an index):

- `curves[i]`: `{section, count, splines, attributes}`. `count` is the curves object's control points; `splines[j]` is `{type, points, cyclic, resolution}` with `type` `catmullRom`, `poly`, `bezier` or `nurbs` and, for NURBS, `order` (2..64) and `knots` (`normal`, `endpoint`, `bezier` or `endpointBezier`). The splines' points follow each other, in order, and sum to `count`.
- `pointClouds[i]`: `{section, count, attributes}`.
- `attributes` maps a name to `{byteOffset, components}` in the type-6 `section`, `count` values of `components` floats each: `position` (3, required), `handleLeft`, `handleRight` (3, Bezier, required for a Bezier spline), `handleTypeLeft`, `handleTypeRight` (1, Blender's enum: 0 free, 1 auto, 2 vector, 3 aligned), `radius` (1, metres), `tilt` (1, radians), `weight` (1, NURBS) and, for a point cloud, `color` (4, linear RGBA of its first colour attribute). An attribute Blender does not hold is left out. Positions, handles and radii are in the object's space in Y-up metres, as mesh vertices are, and the node's TRS places them.
- `volumes[i]`: `{section, grids}`: the type-7 section and the grid names. OpenVDB keeps Blender's Z-up object space, so a volume's node TRS is the unit scale times the Z-up to Y-up turn times the object's world matrix.

## KTX2 textures

A static file may hold its textures as KTX 2.0 files with Basis Universal data instead of PNG: `images[i]` is then `{section, mimeType: "image/ktx2"}` with a type-8 `section`. The identifier is checked, each texture is 2D (one layer, one face) and 1..4096 pixels a side, and the decoded budget counts it as RGBA8. `compressMargo` in `@margoengine/blender/ktx2` writes such a file from an exported one (colour slots as sRGB, normal maps as normal maps, other data as linear); `decodeMargo` refuses it by name, and `parseMargoKTX2` transcodes it on the device.

## Object actions and hierarchy
With object_animation=True, the existing flag-1 animation data also holds object TRS channels. Nodes keep parent links and local transforms, including non-mesh and hidden ancestors; roots list only unparented nodes. No new binary layout. Static hierarchy without actions uses flag 0. Each active/NLA-referenced action is sampled at each integer frame; every object owner gets complete TRS tracks, sharing one-key constant timelines where possible. Signed scale is retained and continuous quaternion signs are used. Local matrices include evaluated constraints and parent inverses. The objects entry aliases the existing anim loader and converter; Animation.attach drives the resulting nodes.

## Lightmap metadata
Node extras.margo.lightmap = {texture, scale, texCoord:1, radiometry:"irradiance"} references an ordinary texture/embedded PNG. RGB is linear physical diffuse irradiance divided by scale, alpha is coverage. UV1 occupies PBR vertex floats 14 and 15, with top-left origin, separate from UV0. No container revision or root runtime bytes. Cycles colour-free diffuse E/pi is multiplied by pi at export, so the consumer applies albedo * (1-metalness) / pi once. Plain loading leaves metadata as data; the lightmap entry installs it explicitly.

## Meshopt geometry (header flag 4)
Flag 4 belongs to blender/meshopt. Manifest _margoMeshopt holds the original header flag (0,1,2) and is removed on expansion. Section type 9 has zero table flags and a 16-byte little-endian header: original type (2 vertices or 3 indices), original flags, original stride and decoded byte length, then a version-0 meshopt ATTRIBUTES stream. Vertex stream stride is the original 24 or 80; index stream stride is four, ceil(decoded byte length / 4) elements, zero padded and trimmed after decoding. Original table indices remain stable. Native sections remain in the same order. Restoring the header and section types reconstructs an ordinary validated .margo. Packed geometry and indices are exact, including triangle provoking-vertex order.

## Live node graphs
Opt-in live_nodes=True writes material.extras["margo:nodes"], version 1, without changing binary sections or header flags. nodes is a topological output list; each input is {link:index} to an earlier output or {parameter:path}. Every node records its socket type (float, vector, color); scalar/color conversion follows the socket family: a float becomes a grey colour, and a colour wired into a float socket becomes its scene-linear Rec. 709 luminance, 0.2126391 R + 0.7151691 G + 0.0721927 B as a Cycles bake in Blender 5.3 gives it (KB-P3d), not the mean of R, G and B. parameters maps stable node/input or ramp-stop paths to a finite 1/3/4-number value, optionally per-frame samples. A parameter driven by plain F-curves also has curves: one entry per component, null for a still one, else {extrapolation: CONSTANT or LINEAR, keys}, each key {t, v, l, r, i, e, b}: seconds from scene range start, value, left and right handles as [seconds, value], the interpolation of the span it starts (CONSTANT, LINEAR, BEZIER, SINE, QUAD, CUBIC, QUART, QUINT, EXPO, CIRC, BACK, BOUNCE, ELASTIC), easing (AUTO, EASE_IN, EASE_OUT, EASE_IN_OUT) and back; an ELASTIC key also has a, its amplitude (0 or more, value units), and p, its period in seconds (0 picks the default, may be negative). The reader evaluates curves as Blender does between frames: a Bezier span with each handle shortened along itself to the span's length in time, then solved for time; the easings by Penner's equations (Programming Macromedia Flash MX, 2002), AUTO easing in except Back and Bounce, which ease out, Exponential rescaled to meet both ends, in-out Back widened by 1.525; Elastic as measured from Blender (docs/clean-room.md, KB5339c): Penner's ease-in while the amplitude reaches the change, else phase p/4 and a swing scaled from amplitude over change up to 1 along a linear ramp over the last |p|/4 of the span, ease-out and the second half of in-out as point mirrors, in-out's first half as half an ease-in on doubled time, default period 0.3 of the span (0.45 for in-out), AUTO easing out; linear extrapolation as Blender 5.3 does it, decided by the end key's own interpolation (KB-P3d): a CONSTANT key holds its value, a LINEAR key continues its last span, and a Bezier key or any easing (Elastic included) continues the key's outer handle, flat when that handle sits at the key's own time. An F-curve that carries a Noise modifier (KB5339d) is carried as Blender evaluates it, not as a noise model: the add-on samples it with Blender's own fcurve.evaluate (modifiers, restricted range, blending and influence included) at a power-of-two step of an eighth of a frame, or finer when the finest noise octave (scale over lacunarity to the power depth) is shorter than 8 steps, down to 1/1024 frame, and writes LINEAR keys with both handles on the key; a greedy pass drops every sample that linear interpolation between kept neighbours, computed in double precision, gives back within one float32 step. The reader plays these keys like any other and has no noise model. Keys of all curves count toward the 262144 samples; when a file would pass that, the Noise step doubles, never past one frame, and a parameter that still does not fit keeps its frame samples alone. Drivers, other F-curve modifiers, NLA and muted curves keep the per-frame samples, interpolated linearly. times holds seconds from scene range start. surface links base, alpha, metal, roughness, emission, strength and IOR. bounds holds the object's Blender-space bounding box; unitScale is Blender units to metres. A material is distinct per source mesh when Generated coordinates need its bounds.
The nodes reader generates WGSL from validated enums and numeric references, never shader text from the file. Constants are packed as vec4 uniforms; socket seeks and overrides keep shader text and uniform identity stable. Animation sampling restores the scene frame and happens before mesh extraction or depsgraph iteration. Plain loading ignores the optional metadata and draws the fallback PBR factors; explicitly use the nodes entry to render the live graph.

### Solid structures and attachment points

A mesh hidden in the viewport and render can name its visible owner with `margo:convexPartOf`. The add-on writes
the cell as mesh geometry without a scene node and lists its mesh index in the owner's `extras.margo.convexParts`.
The components reader maps those indices into the collider's extras. The [glTF physics reader](../gltf/README.md#rigid-bodies-in-gltf-physics-draft)
then verifies the partition against the drawn boundary before giving it to the solver.

For a hollow room or passage, model the inside faces, outside faces and the returns around each opening in Blender. Give the pressure shell or other stationary structure `margo:collider = mesh` and `margo:contact = fixed`. One world reference is permitted in the scene. The static component importer registers mesh-only scenes with physics. A triangle mesh preserves an opening through an object.

On a second mesh, set `margo:collider = mesh`, `margo:contact = attached` (or `supported`), and `margo:contactTarget` to the unique object name of its receiver in the same model. Set `margo:contactPoints` to a flat numeric array. Each group of six gives a vertex position in exported mesh-local glTF coordinates (metres, Y up) and a unit direction toward the receiver in the physics world's axes. For example, a mounting foot at the local origin resting on a deck uses `[0, 0, 0, 0, -1, 0]`. Author a point at each intended bearing or mounting foot. The importer resolves these positions after export vertex splitting and serializes their primitive, vertex and receiver node indices. A missing vertex, ambiguous receiver or duplicate structural root fails conversion. The frame verifier checks the live posed surfaces through the physics package. Fixed directions in this format suit stationary structures. Positions must survive export at float32 precision.

To bear on another loaded model, set `margo:contactTargetModel` to that model's contact name (its scene custom property `margo:contactModel`) and `margo:contactTarget` to the receiving object's name there; `margo:contactTargetModel = terrain` with no `margo:contactTarget` bears on the drawn terrain. `margo:contactTargetInstance` picks an instance of an instanced receiver. Each target tag may be a list with one entry per contact point. A target named `Deck` with no such object resolves to the drawn member of `Deck_lod0`, `Deck_lod1`, and so on. `margo:surface` names the surface class a receiver offers (for example `rail`). The same tags resolve in `.glb` and `.gltf` files exported with custom properties. See [film contact coverage](../../docs/architecture/film-contact-coverage.md).

An object rooted in the ground (a boulder with its base buried, a footing) is `margo:collider = mesh`, `margo:contact = embedded`, `margo:contactTargetModel = terrain` and `margo:contactPoints` at vertices on its ground line, each with the direction `[0, -1, 0]`. Each frame the drawn terrain must stand 0 to 0.5 m (the engine's one embed band, `GROUND_EMBED_MAX`) above every such vertex as posed, each instance of an instanced object at its own; there is no per-asset depth (`margo:embed` is refused) and no receiver but the terrain. A part passing into another drawn mesh (a footing through a ballast bed) declares that mesh's medium instead (Embedding media, below).

A wheelset rolls on a surface class instead of a named receiver: `margo:collider = mesh`, `margo:contact = rolling`, `margo:contactSurface = rail` (receivers carry `margo:surface = rail`), `margo:contactTargetModel` naming the model with the rails, `margo:treads` as groups of four (a tread circle's centre in mesh-local glTF coordinates and its rolling radius in metres) and `margo:axle`, the mesh-local unit axle direction (default `[1, 0, 0]`). Each frame the point of each tread circle straight down must lie on the drawn tread at that radius and on a drawn rail.

Geometry and coordinate conventions follow [glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html). Mesh collider references follow the [KHR physics proposal](https://github.com/KhronosGroup/glTF/pull/2424). The contact declarations are Margo metadata in glTF extras.

## Contact intent (`margo:contact` without points)

An asset declares what each part does physically, never where its contact points are: the points depend on the pose,
the ground and the level of detail the asset is placed with, so they are derived by the engine at load or placement and
checked every frame. A part keeps the same intent in every video it appears in. Files that still carry
`margo:contactPoints` keep loading exactly as before (above) until they are rebuilt; the converter in the Blender add-on
turns them into intent.

### Per-node intent

| Blender custom property | glTF (`node.extras.margo.contact`) | Meaning |
| --- | --- | --- |
| `margo:contact` | `mode` | `fixed` (the scene's one world anchor), `supported` (bears down on its receiver), `attached` (held against its receiver's faces), `embedded` (rooted in the terrain), `rolling` (wheel treads on a surface class), `dynamic` (simulated, unchanged). |
| `margo:contactTarget` | `target.name` | The receiver: the unique name of a mesh object in the same model, or in the model `margo:contactTargetModel` names. |
| `margo:contactTargetModel` | `target.model` | Another loaded model's contact name (`margo:contactModel`), or `terrain` for the drawn terrain. |
| `margo:contactTargetSurface` | `target.surface` | A receiver by tag instead of by name: any drawn mesh but the part itself whose `margo:surface` is this class (`floor`, `deck`, `rail`), so a panel that offers `rail_mount` can be attached to any other `rail_mount`. With `margo:contactTargetModel`, only that model's meshes. |
| `margo:contactFaces` | the `_MARGO_CONTACT` vertex attribute | Optional. The name of a Blender vertex group (or a boolean face attribute) holding the faces allowed to bear. The exporter writes it as the application-specific vertex attribute `_MARGO_CONTACT` (1 inside, 0 outside; glTF 2.0, section 3.7.2.1: application-specific attribute names start with an underscore). Without it every vertex may bear. |
| `margo:joint` | `travel.type` | Moving parts only: `slide` or `hinge`. |
| `margo:jointAxis` | `travel.axis` | `0`, `1` or `2`: the part's local X, Y or Z (glTF axes), the axis it slides along or turns about. |
| `margo:jointRange` | `travel.min`, `travel.max` | The declared travel: metres for `slide`, radians for `hinge`, about the rest pose. |
| `margo:jointGuide` | `travel.guide` | The receiver the part must keep its contact with over the whole travel (its guide or rail); defaults to the receiver. |
| `margo:cloth` | (the tag) | A cloth part (a curtain, a flag, a tarpaulin): the name of a woven fabric of `@margoengine/physics/soft` `FABRICS` (`cottonShirting`, `woolGabardine`, `silk`, `canvas`, `sailcloth`). Its faces on its receiver (an `attached` contact, the curtain rod) are pinned there and the rest is simulated with that fabric; never a baked cache. |

Exactly one of `margo:contactTarget`, `margo:contactTargetSurface` or `margo:contactTargetModel = terrain` names a
`supported` or `attached` receiver; `embedded` always bears on the terrain; `fixed` names none; `rolling` keeps
`margo:contactSurface`, `margo:treads` and `margo:axle` as above. A node with intent still needs `margo:collider = mesh`
(an own-mesh KHR_physics_rigid_bodies collider, a fixed or animation-driven kinematic body).

A receiver tag may be a list with one entry per receiver (a body on two bogies): the part bears on each, and its
points are derived on all of them. Per instance row, `extras.margo.contact.instances[i].properties` holds that row's
`margo:contact` and receiver tags (no points); the row's points are derived at its own pose.

**Converting an existing asset** (no Blender rebuild): `node tools/shot/contact-intent.mjs in.glb out.glb [--joints
joints.json]` drops `margo:contactPoints` from every node and row, folds per-point receiver lists to their distinct
receivers, turns a `supported` part none of whose baked directions bears down (within 60 degrees of gravity at its world
pose and each instance row's) into `attached`, since a part held sideways against its receiver does not rest on it, reports receivers that lead back to the part (a glass held by its own wine: nothing holds the loop) as a problem,
writes travel from a joints file as data (`{ "<node>": { "joint": "slide", "axis": 1, "range": [-0.45, 0] } }`)
and copies the binary chunk byte for byte. It also drops the exporter's resolved copy (`extras.margo.contact` `mode`,
`targets`, `points` and each row's `contact`), which the loader rebuilds from the tags. A builder's markers
(`margo:moving`, `margo:cloth = 1`) are not asset vocabulary: the parts file says what each marked part is, by exact name
or `/pattern/` key: a joint (`{ "joint", "axis", "range" }`, a range end may be `"size"` or `"-size"`, the part's mesh
extent along the axis), cloth (`{ "cloth": "<fabric>" }`), moved by a runtime (`{ "driven": "rail" }`, a bogie or wheelset
the rail runtime poses) or held closed until the asset is fixed (`{ "hold": "<gap id>" }`); the entry's tags go on the
node with `margo:contact` (the marked node or its one child that has it). It reports a marked part with no entry, two
patterns matching one part, an unknown fabric, a joint naming no node and an animated part with no joint, and fails
(exit 2) on a file it cannot read.

### Alignment with the glTF physics extensions

- **Bodies and colliders**: KHR_physics_rigid_bodies (`motion`, `collider.geometry.mesh`, `physicsMaterials`) is
  written as before; intent never replaces it. A part's own mesh is its collider (its drawn triangles are what bears).
  KHR_implicit_shapes primitives (box, sphere, capsule, cylinder) remain valid simulation colliders but never stand in
  for drawn contact: contact is proven on the drawn surface.
- **Travel**: `travel` uses the vocabulary of the KHR_physics_rigid_bodies joint limits and OMI_physics_joint: one axis
  index 0 to 2 in the part's frame, a linear or an angular axis, and a `min`/`max` pair in metres or radians. It is not
  written as a KHR or OMI joint because those make a solver constraint between dynamic bodies (OMI_physics_joint: a joint
  needs at least one dynamic body), while a Margo moving part is animation-driven and the travel is what the engine
  verifies the contact over. An exporter that also wants a simulated joint writes the KHR joint alongside, with the same
  axis and limits.
- **Instances**: an `EXT_mesh_gpu_instancing` node's intent applies to every row; each row's points are derived at that
  row's own pose. `extras.margo.contact.instances[i].target` overrides the receiver of row `i` (a fitting row on its own
  sleeper); nothing else varies per row.
- **Levels of detail**: intent is declared once, on `<name>_lod0` (or on the group's mesh-less parent empty, which then
  keeps none of it), and every member `<name>_lodN` without its own `margo:contact` inherits it at load: the contact,
  receiver, count, joint and collider tags. Points authored on `_lod0` are vertices of its mesh only, so a member takes
  them as intent (their receivers, and their number as `margo:contactCount`). A member with its own tags keeps them (files
  authored per member before intent). The engine derives each member's points from that member's own geometry at the
  same pose, and the drawn member is the one checked (as for MSFT_lod, one node drawn at a time).
- **Receivers across levels**: an object that has a counterpart in each level of an enclosing group (a mast in
  `line_16_lod0` and a coarser one in `line_16_lod1`) is named `<name>_lod0`, `<name>_lod1`, ..., one per level
  (`line_16_ms110_lod0` in `line_16_lod0`, `line_16_ms110_lod1` in `line_16_lod1`), and a contact on it targets
  `<name>` (`line_16_ms110`): the target resolves to whichever level is drawn, and `lodSwitch` lets the enclosing group
  decide that level. A target naming one level's own object from a part outside that level (a wire of `line_15_lod0`
  on a mast of `line_16_lod0` named `line_16_ms110`) is unresolved whenever the two groups draw different levels; the
  frame check fails and `tools/shot/contact-audit.mjs`, which checks every level state, lists it.

### What the engine derives (when the frame check first meets the part, and again after `deriveSceneContacts(engine)`, which a placement calls)

- `supported`: from the candidate vertices (the contact face set, else all), the ground line: those whose cast straight
  down (gravity) meets the receiver within 1 mm (2 mm inside the 2 mm behind to 3 mm ahead witness window), on receiver
  faces no steeper than 60 degrees; a vertex the cast along gravity passes by (beside the edge it bears on: a cushion's
  edge on a frame's edge, a case on a rack tube, cargo on a hatch coaming) counts when the cast toward the receiver's
  closest point is within 60 degrees of gravity. A placed object is first seated onto its receiver along gravity (the
  same grounding scatter uses), then sampled.
- `attached`: the candidate vertices whose closest point on the receiver's drawn surface lies in the contact band (2 mm
  into it to 3 mm off it), each cast toward that point, where it must meet a face turned toward it. A vertex beside a
  convex edge or corner (a label on a faceted bottle, a collar on a chimney, a fitting on curved plating) holds as well
  as one over a face's middle.
- `embedded`: the ground-line vertices at which the drawn terrain stands 2 mm to 498 mm above (2 mm inside the 0 to 0.5 m
  band), cast straight down.
- Moving parts: the travel is swept (both ends and evenly between, no step longer than 1 cm or 1 degree), and only the
  candidates that hold at every step are kept: the edges that stay in their guide. The rest pose is the node's authored
  glTF transform under its drawn parent, so the points are the same whatever pose the part is drawn at when they are
  derived (a window already open); each step moves the part to parent x authored local x joint(value). A `supported`
  point must still meet its guide along its turned direction within the seating window on ground no steeper than 60
  degrees, an `attached` one must still lie on a guide face. An instanced moving part, a travel on any other mode, or a
  travel that no point survives fails closed (`no point holds its contact over the whole slide travel 0 to 3`).
  The sweep is discrete: a guide feature narrower than one step (1 cm, 1 degree) can fall between steps, unlike the
  continuous rigid-motion tests of Redon, Kheddar and Coquillart, "Fast Continuous Collision Detection between Rigid
  Bodies", Computer Graphics Forum 21(3), 2002 (https://doi.org/10.1111/1467-8659.t01-1-00587); a guide is a face the
  part slides on, wider than a step, so the steps meet it.
  When no one point holds over the whole travel (a coupling pin through its link, a valve rod through its gland: each
  section of the part passes through the bearing in turn), the rule is surface to surface: at every step the part's
  surface must come within 3 mm of its guide's, triangle to triangle (the least of corner-to-face and edge-to-edge
  distances, Ericson, *Real-Time Collision Detection*, 2004, sections 5.1.5 and 5.1.9), else the part fails at the first step where it leaves (`its surface leaves its guide at slide 1.11 of
  0 to 1.5`). The points checked each frame are then those that hold at the pose drawn, derived again whenever the part
  moves; where no vertex of the part lies on the guide at that pose, the guide its surface meets is the witness.
- At most `margo:contactCount` points (default 8), spread over the contact by farthest-point sampling.
- Fail closed: a part whose intent yields no point, names no drawn receiver, or loses its contact anywhere over its travel
  stops the load or placement with an error naming the part, its mode, its receiver and the reason (gap, slope, no face).
  Nothing falls back to unchecked drawing.

Sources: Khronos, [KHR_physics_rigid_bodies](https://github.com/KhronosGroup/glTF/pull/2424) and the
[glTF_Physics joint-axis discussion](https://github.com/eoineoineoin/glTF_Physics/issues/15); OMI Group,
[OMI_physics_joint](https://omigroup.github.io/gltf-extensions/OMI_physics_joint) and OMI_physics_body
(https://github.com/omigroup/gltf-extensions); Khronos, KHR_implicit_shapes (in the glTF_Physics repository);
[EXT_mesh_gpu_instancing](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing);
[MSFT_lod](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/MSFT_lod);
[glTF 2.0, 3.7.2.1 Meshes: attributes](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#meshes-overview);
Eldar et al., "The farthest point strategy for progressive image sampling", IEEE TIP 6(9), 1997,
https://doi.org/10.1109/83.623193.

## Embedding media (`margo:medium`, `margo:embedsIn`, `margo:embedDepth`)

The frame check refuses any two drawn parts whose surfaces cross or whose solids overlap (`verifyPosedOverlap`,
`packages/shared/posed-overlap.js`), and the contact audit and the library export gate list every such pair. Some real
parts do sit inside another: a mast footing in its ballast, a sleeper bedded in the crib, a post in the earth, a frame
edge pressed into a cushion, lace lying in the pile of a moquette seat. An asset declares these, and only these pass:

| Blender custom property | glTF (`node.extras.margo.embed`) | Meaning |
| --- | --- | --- |
| `margo:medium` | `medium` | This mesh is an embedding medium: `ground`, `ballast`, `gravel`, `sand`, `mud`, `snow`, `water`, `foliage`, `upholstery` or `cloth`. Without the tag, a mesh all of whose materials are named with one medium's word (`Ballast_grey`, `Moquette_red`, `lace`) is that medium. |
| `margo:embedsIn` | `into` | This part may pass into these media: one name or a list. |
| `margo:embedDepth` | `depth` | Optional, metres: how deep this part may go, above 0 and at most the bound of every medium it names. Default: the medium's bound. |

A pair passes when one mesh is a medium and the other names it in `margo:embedsIn`, or the two are declared in contact
(a cushion `supported` on its frame, a sleeper on its ballast: the contact is the declaration), and the part's deepest
point inside lies within its depth. Every other pair still fails: an undeclared embedding, one past its depth, and any
part passing into a mesh that is not a medium (rigid into rigid), whatever it declares. The tags are refused at load
with the tag named for an unknown medium, a depth past the bound or a depth without `margo:embedsIn`; `_lodN` members
take them from `_lod0` like contact intent.

| Medium | Bound | Measured as | Source |
| --- | --- | --- | --- |
| `ground` | 2.5 m | below the free surface | a set pole: 10 % of its length plus 0.61 m (US Rural Utilities Service rule of thumb); California PUC General Order 95, Rule 49.1-C, up to 8 ft (2.44 m) in soil |
| `ballast` | 0.7 m | below the free surface | the bed under a sleeper, 0.15 to 0.5 m (Selig and Waters, *Track Geotechnology and Substructure Management*, 1994; AREMA Manual, chapter 1), and the sleeper bedded in the crib to its top, about 0.2 m (Esveld, *Modern Railway Track*, 2001) |
| `gravel` | 0.5 m | below the free surface | a surfacing layer of the same aggregate, within the ballast bound under a sleeper |
| `sand`, `mud` | 0.5 m | below the free surface | a shallow buried object or footing in soft soil; Bekker's pressure-sinkage law (*Introduction to Terrain-Vehicle Systems*, 1969) bounds a vehicle's sinkage well inside this |
| `snow` | 2 m | below the free surface | the seasonal alpine snowpack below 2,000 m (WSL Institute for Snow and Avalanche Research SLF, [snow climatology](https://www.slf.ch/en/snow/snow-and-climate-change)) |
| `water` | 30 m | below the free surface | the deepest ship draughts, about 25 m |
| `foliage` | 5 m | to the nearest surface | a stem or pole through a crown, at most half a large crown's width |
| `upholstery` | 0.04 m | to the nearest surface | 40 % of a 100 mm cushion, the indentation of ISO 2439:2008 (flexible cellular polymeric materials, indentation hardness) |
| `cloth` | 0.005 m | to the nearest surface | a textile on another compresses within its pile, a few millimetres for moquette and carpet |

The depth is measured on the part's edges inside the medium: in a layered medium (ground to water) a point's depth is how
far below the free surface it lies, the distance up against gravity to the face it leaves the medium through, so a
footing through a bed measures from the bed's top, not its nearer bottom; in a soft medium (foliage, upholstery, cloth)
it is the distance to the nearest surface, inside where the point lies behind the nearest face (Baerentzen and Aanaes,
["Signed distance computation using the angle weighted pseudonormal"](https://doi.org/10.1109/TVCG.2005.49), IEEE TVCG
11(3), 2005), found by bisection with the distance's 1-Lipschitz bound. Edges are sampled every 1/32 of the bound (at
least 0.25 mm). For a layer the deepest point of a face inside it lies on the face's boundary, so edges suffice; a
face that reaches deeper only in its middle, with no edge there, is under-measured (`docs/limits.md`). A pair found too
deep is listed with its `medium`, `depth` and `allowed` (`Posed surfaces interpenetrate: Post passes 0.2000 m into
ballast Bed, deeper than its 0.15 m`).

## Library assets: what an asset may and may not hold

An asset in the library (a vehicle, a place, a prop) is reused by every film, so it holds only what is true of the
thing itself. Everything that depends on a pose, a film or a simulation run is computed by the engine from the asset's
declarations. The rule is one function, `@margoengine/gltf/asset` `assetRuleFindings`, enforced in three places that
can never disagree: `tools/asset-rule.mjs` (certification, and the gate the add-on's export runs), and
`@margoengine/scenes/library` `loadLibraryAsset`, which holds every loaded part to it.

**May hold:** geometry, materials, levels of detail, and these `margo:` tags (`ASSET_ALLOWED_TAGS`): contact intent
(`margo:contact`, the receiver tags, `margo:contactCount`, `margo:contactFaces`, `margo:contactSurface`, `margo:treads`,
`margo:axle`, `margo:surface`); embedding media (`margo:medium`, `margo:embedsIn`, `margo:embedDepth`); declared joint travel (`margo:joint`, `margo:jointAxis`, `margo:jointRange`,
`margo:jointGuide`); colliders and physical properties (`margo:collider`, `margo:body`, `margo:trigger`, `margo:mass`,
`margo:density`, `margo:friction`, `margo:restitution`, `margo:size`); lamps (`margo:light` and its colour, intensity,
range and cones); export hints (`margo:lod_coverage`, `margo:lightmapSize`, `margo:convexPartOf`); the scene's
`margo:contactModel`; a character's skeletal clips (keyframes on a skin's joints) and facial clips (morph weights on a
skinned mesh).

**May not hold**, each a coded finding naming the node and the tag or animated path:

| Code | What |
| --- | --- |
| `asset-unknown-tag` | any other `margo:` tag (a builder's working marker such as `margo:uv1`, a misspelling, a film name) |
| `asset-contact-points` | baked contact points (`margo:contactPoints`, or resolved samples): the engine derives them from intent |
| `asset-seating-nudge` | a per-asset seating offset (`margo:embed`): every part is seated along gravity with one embed band |
| `asset-solver-tuning` | solver settings (`margo:ccd`, `margo:ccdEveryStep`): they belong to the scene |
| `asset-per-film-value` | one film's values: start velocities, scripts, cameras (`margo:camera` and its lens tags, `margo:active`, a glTF node camera) |
| `asset-keyframed-motion` | an animation channel moving a node's translation, rotation or scale, other than a skin's joints: a moving part is a declared joint the engine drives from the vehicle's state, and a rigid-body bake to keyframes lands here too |
| `asset-sim-bake` | morph weights animated on a mesh without a skin (a cloth, fluid or soft-body cache exported as shape keys) |

An asset that still holds a finding loads only by a declared exception in its `asset.json`, naming the finding's code,
the node and/or the tag or path (`what`), and the gap row that tracks the fix:
`"exceptions": [{ "code": "asset-unknown-tag", "what": "margo:uv1", "gap": "KB-ASSET-BUILD-MARKERS1" }]`. An exception
that matches nothing fails, so the list shrinks as assets are fixed. A part whose document cannot be read fails closed
(`asset-rule-unchecked`); the gate exits 2 for an input it cannot check, 1 for findings, 0 only when every input passes.

Sources: Khronos, [glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html), sections 3.7.3 (skins: a
skin's `joints`), 3.7.2.2 (morph targets and `weights`) and 3.11 (animation channel targets: `translation`,
`rotation`, `scale`, `weights`); Khronos, [glTF-Validator](https://github.com/KhronosGroup/glTF-Validator) (validation
as coded issues against the asset, before use); Khronos,
[KHR_physics_rigid_bodies](https://github.com/KhronosGroup/glTF/pull/2424) (motion and colliders as declarations the
runtime simulates, not baked motion).

## Library export gate (`tools/asset-gate.mjs`)

An asset folder enters the library only through one gate, the same one the Blender add-on's library export, the batch
import cleanup and certification run: `node tools/asset-gate.mjs <asset folder>... [--certify] [--json]`. It runs the
engine's own checks on the folder, headless on the CPU, in this order:

| Check | What passes |
| --- | --- |
| `manifest` | `asset.json` reads (`@margoengine/scenes/library` `parseAssetManifest`) and has `meta` with at least its `kind`; a rail vehicle (`RAIL_KINDS`) names its `gauge`, `coupler` and `spec`; an imported asset's `source.licence` is CC0-1.0, CC-BY-4.0 or CC-BY-3.0 |
| `lod-names` | level-of-detail members are `<name>_lod0`, `<name>_lod1`, ... (lower case, no gap, no Blender `.001` suffix), the names `lodSwitch` groups by |
| `asset-rule` | no finding of the library asset rule above (`tools/asset-rule.mjs`), declared exceptions applied |
| `contacts` | the contact audit at rest over every LOD state (`tools/shot/contact-audit.mjs` `auditContacts`) misses nothing and lists no two parts passing into each other (the frame check's own rule, declared embedding media within their depth excepted: certification never passes what the render refuses); rolling contacts (a wheelset with no track) and terrain contacts need a placement and are reported as deferred to it, never as passes; so do a part's (`kind: 'part'`) contacts onto a surface class none of its own meshes draws and no model named (`margo:contactTargetSurface: rail_mount`, met by the host it is mounted on) |
| `rail-spec` | for a rail vehicle, its spec reads (`@margoengine/physics/rail` `readRailSpec`), every vehicle gives a complete car spec, and its gauge is the metadata's |

Each check is PASS, FAIL or NOT RUN. A check that cannot run (an unreadable file, a `.margo` part the contact audit
cannot read, a model the engine refuses to bind) is NOT RUN and the asset does not pass; an asset with any FAIL is FAIL
even when another check could not run. The gate exits 0 only when every
folder passes, 1 for findings and 2 when a check could not run or no folder was given. `--certify` writes
`meta.certification`, `{ result: 'pass', engine: <commit>, date }`, into each passing folder's `asset.json`; a failing
folder is never certified. The metadata itself (`meta`: kind, class, power, era, region, owner, gauge, coupler, skins,
tags, spec, source, imperfection) is documented in the `@margoengine/scenes` README.
