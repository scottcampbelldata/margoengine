# @margoengine/blender

Import `margoengine/blender` from the `margoengine` package, or `@margoengine/blender` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

Optional offline Blender `.margo` assets for Margo WebGPU PBR. Core and the stage facade remain unchanged. Geometry is validated and uploaded from views of the original binary buffer without glTF accessor decoding or vertex repacking. Repeated meshes share CPU views and GPU geometry buffers; each object keeps its own transform/material uniforms.

File size: a mesh with a UV set or colours is stored at 80 bytes per vertex, the layout the GPU draws from, so a `.margo` file is larger than Blender's glTF of the same scene (11,227,568 B against 4,959,600 B for a 256 x 128 sphere, [measured](../../docs/whitepaper/batch-170-blender.md)). `compressMargoMeshopt` from `@margoengine/blender/meshopt` shrinks it (3,386,244 B there); a compact export layout is planned.

Nothing is on npm yet. Once the runtime packages are published, install the peer packages too:

```sh
npm install @margoengine/core @margoengine/gltf/pbr @margoengine/blender
```

Workspace runtime packages remain at `0.1.0`; this change packages the Blender add-on as `1.0.0` and does not publish npm packages.

```ts
import {Engine} from 'margoengine/core';
import {loadMargo,parseMargo,decodeMargo} from 'margoengine/blender';
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, {backend:'webgpu',capacity:4096});
const model = await loadMargo(engine, '/triangle.margo'); // a test scene in tests/fixtures
const b = model.bounds;
engine.camera.fitToBoundingBox([b[0],b[1],b[2]], [b[3],b[4],b[5]], {duration:0});
engine.start();
// Local file: await parseMargo(engine, await file.arrayBuffer()).
// Inspection without GPU: decodeMargo(bytes).
// model.dispose() unloads the scene; engine.dispose() releases all plugins.
void parseMargo; void decodeMargo;
```

`decodeMargo(bytes)` is synchronous and returns the scene/material document, validated geometry, and embedded PNG bytes. Compact meshes (no UVs, tangents or vertex colors) use 24 bytes per vertex on disk and expand once to the renderer's 80-byte PBR layout; PBR vertices and uint32 indices retain input buffer views; uint16 indices expand once to uint32. `parseMargo(engine, bytes, {signal})` decodes images and attaches the existing glTF PBR `PBRModel`; `loadMargo(engine, url, {signal})` also downloads with the shared bounded reader. Rendering requires WebGPU. Inputs must have a four-byte-aligned byte offset in an ordinary `ArrayBuffer`; SharedArrayBuffer is rejected. Retain and do not mutate/transfer the input while the asset/model is alive. Device restoration reuses the retained CPU geometry and images. Loading creates scene handles and GPU resources, and GPU uploads copy bytes.

The returned model supports the existing shadows/SSAO/clustered-light hooks. Imported custom properties are available at `model.asset.doc.nodes[i].extras.margo.properties`; the `components` entry (below) turns the component tags among them into colliders, bodies, lights and scripts, and the plain loaders leave them as data. Blender asset IDs are metadata, separate from engine slot IDs. Core GPU picking does not include custom PBR models.

## Blender installation and export

Run `npm run package:blender` from the repository root (Python 3.11+). This creates `dist/margo-blender-addon-v1.0.0.zip` with the extension manifest, legacy `bl_info`, exporter, binary writer and Apache-2.0 license. Packaging uses an explicit file list, excluding caches, tests and scratch files.

1. Download or build `margo-blender-addon-v1.0.0.zip`.
2. Open Blender → **Edit → Preferences → Get Extensions** (or **Add-ons**).
3. Open the top-right chevron menu → **Install from Disk…** and select the ZIP.
4. Enable **Margo Engine Exporter** if it is not enabled automatically.
5. Use **File → Export → Margo (.margo)**.

The declared minimum is Blender 4.2; installation/export were developed against Blender 5.3 Beta and are exercised only when `MARGO_BLENDER` points at a Blender executable (run on Blender 5.3 Beta, 2026-11-06, claim LIM-287; not in the checks). Blender 4.0/4.1 are outside this range. The single folder inside the ZIP follows Blender's [extension archive layout](https://docs.blender.org/manual/en/4.2/advanced/extensions/getting_started.html) and also preserves legacy add-on discovery. Open exported assets with `/examples/blender-loader/index.html` using `npm run modern:dev:extensions`.

With the existing stage facade (available locally as `margoengine`), load into its engine and let its render loop draw the attached model:

```ts
import {createStage} from 'margoengine';
import {loadMargo} from 'margoengine/blender';
const stage = await createStage('#scene', {backend:'webgpu',capacity:4096});
const model = await loadMargo(stage.engine, '/mixed-triangle.margo'); // a test scene in tests/fixtures
const b = model.bounds;
stage.engine.camera.fitToBoundingBox([b[0],b[1],b[2]], [b[3],b[4],b[5]], {duration:0});
window.addEventListener('pagehide', () => stage.dispose(), {once:true});
```

`loadMargo` attaches the existing glTF PBR model plugin directly. `stage.dispose()` releases every imported GPU buffer/texture and decoded image; call it on application unmount. Use `model.dispose()` to unload an asset earlier. Loading/uploading and the existing PBR render loop allocate memory; zero steady-state heap churn has not been established.

The exporter uses Blender native bulk reads and bundled NumPy, with Python 3.11+ compatible code, to handle visible evaluated meshes, modifiers and mesh instances in Y-up meters. Parent transforms are flattened into world TRS. Negative scale is preserved; shear and singular transforms fail with an instruction to apply transforms. UV seams, corner normals and tangents are split correctly. Faces of more than four corners (n-gons) are triangulated on a copy of the evaluated mesh, never on yours, and keep their UV maps, normals, colours and material slots. Identical geometry/material combinations share a mesh record. Object names/library identity and instance paths determine repeatable asset IDs; renaming objects changes IDs. `margo:` scalar properties and numeric arrays up to 32 values are retained.

Vertex colours: the render colour attribute (the camera icon in the Color Attributes list; byte or float, point or corner domain) is written as `COLOR_0` in scene-linear RGBA, and the material multiplies it into the base colour and alpha (glTF 2.0). A material the add-on bakes that reads a colour attribute (a Color Attribute node) holds the colour in its images already, so its faces export white `COLOR_0`.

Supported materials: direct Principled BSDF; constant metallic/roughness; constant or direct sRGB image base color and emission; HDR emission of any strength (Emission Color times Emission Strength becomes `emissiveFactor` in [0,1] plus `KHR_materials_emissive_strength`, so a lamp's glass is as bright as Blender renders it); a packed ORM image (a Non-Color image into a Separate Color, Green to Roughness and Blue to Metallic, both from the same image) as `metallicRoughnessTexture`; ambient occlusion from the Red channel of an image into the `Occlusion` input of a glTF Material Output group (Blender's glTF convention) as `occlusionTexture`; a Mapping node (Point type, constant values, Z rotation only) between the UV and an image as `KHR_texture_transform`; tangent-space Non-Color normal maps; constant alpha or the base image's alpha; the render UV map (the camera icon in the UV Maps list, which Blender renders with; the map selected for editing may differ) as `TEXCOORD_0` and the first other UV map as `TEXCOORD_1`; repeat/clamp wrapping and linear/nearest filtering. Embedded images are the source file's own bytes when it is an unedited RGBA8 PNG or a JPEG (no re-encoding, so a JPEG texture stays a JPEG), and RGBA8 PNG otherwise. Each image is limited to 4096 × 4096, all decoded images to 2 GiB, the file to 8 GiB (files above 256 MiB are written as version 2 with 64-bit offsets and streamed to disk; see FORMAT.md), and the manifest to 1 MiB. `loadMargo(engine, url, {signal, onProgress})` reports `(loaded, total)` while a large file downloads. Export writes atomically, so a failed export preserves an existing asset.

Any other surface material is baked at export (next section). Transmission, IOR, coat, sheen and subsurface export as glTF material extensions (see Extended Principled inputs). Unsupported inputs fail by material/object name: linked (textured) transmission, IOR, coat, sheen or subsurface, a coat with an IOR other than 1.5, a tint or a normal map, specular and anisotropy other than the defaults, volume and displacement outputs, HDR image textures, and any material that needs baking when baking is off. Geometry Nodes mesh outputs/mesh instances are evaluated; curves, points and volumes must be converted to meshes first. Visible lights and cameras export too (Lights and cameras, below). Edits reach a running page through the live link (Live link, below). Emission stays separate from optional tone mapping.

When only one packed channel is connected and the other Principled input is
zero, the exporter also keeps the original map and its UV wrapping. For
example, a dielectric may connect only Green to Roughness. The zero
`metallicFactor` multiplies out any values in Blue, following the
[glTF metallic-roughness material equations](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#metallic-roughness-material).

The direct exporter can also pack separate grayscale Non-Color images wired to the Principled Roughness
and Metallic sockets. They must have identical dimensions, UV transforms, wrapping and interpolation.
The exporter copies the original texels into Green and Blue and keeps the authored UVs. If one socket
is constant, the corresponding texture channel contains `1` and the authored constant stays as the factor.
Incompatible sources need a bake or a material whose sampled images share a mapping.

A legacy Mix Color node in Multiply mode can feed Principled Base Color directly. Connect the image to Color 1
and use a constant factor and a constant opaque Color 2, with output clamping off. The exporter keeps the
sampled image, texture transform and alpha. It folds the multiplication into the linear RGB coefficients in
`baseColorFactor`. A spatially varying multiplier uses the material baking path. [Khronos glTF materials](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#metallic-roughness-material)

Direct and baked textures request mipmaps for minification. Linear image
textures interpolate within and between mip levels. Closest textures use
nearest texels and the nearest mip level. Magnification and UV wrapping keep
the source settings. [glTF sampler filters](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#_sampler_minfilter)

A lamp with HDR emission and a packed ORM map, exported directly (`bake_size=0` proves nothing is baked; `tools/blender-addon/tests/blender_orm.py` runs this in Blender):

```python
# In Blender: shader is the Principled BSDF, orm a Non-Color image of occlusion (R), roughness (G), metallic (B).
shader.inputs["Emission Color"].default_value = (1, 0.8, 0.2, 1)
shader.inputs["Emission Strength"].default_value = 40  # emissiveFactor [1, 0.8, 0.2] x emissiveStrength 40
split = tree.nodes.new("ShaderNodeSeparateColor")  # fed by the image node's Color output
tree.links.new(split.outputs["Green"], shader.inputs["Roughness"])
tree.links.new(split.outputs["Blue"], shader.inputs["Metallic"])
bpy.ops.export_scene.margo(filepath="//lamp.margo", bake_size=0)
```

## Node materials: baked at export

A material outside the direct subset above (a procedural node graph, scalar textures outside the supported packed or grayscale paths, an image through a Mapping node that is not Point type with constant values, or another surface shader such as Diffuse BSDF or a Mix Shader) is baked with Cycles on the CPU when it is exported: each Principled input that is linked (base colour, alpha, metallic, roughness, normal, emission) bakes to an image on the object's render UV map (the one `TEXCOORD_0` carries), packed as glTF expects (roughness in green, metallic in blue), and the constants stay factors. Another surface shader bakes Cycles' diffuse colour and roughness passes (and its normal and emission when it has them) and exports as a dielectric. The images are ordinary embedded PNG textures, so the engine needs no extra code or bytes. A baked emission brighter than 1 (a procedural lamp glass of strength 8) is a radiance image normalised by its peak: the texture holds the emission divided by the peak, `emissiveFactor` is 1 and `KHR_materials_emissive_strength` carries the peak, so the decoded emissive times strength is the radiance Blender renders, within 8-bit quantisation. An `Occlusion` input of the glTF Material Output group fed by anything but the Red channel of an image (a procedural ambient-occlusion node graph, another channel) bakes into the red channel of the `occlusionTexture` (`tools/blender-addon/tests/blender_bake_emission.py`). Baking leaves the scene as it was: render engine, selection, nodes and images. Muted nodes and muted links export as Blender evaluates them, here and in the direct and live exports: a muted link feeds nothing, so the socket keeps its own value, and a muted node passes on only the input that Blender's internal link names for each output (a muted surface shader with none leaves the surface unconnected, which fails by name).

```python
import bpy

# In Blender's Python console or a script: the File > Export > Margo dialog has the same Bake size option.
bpy.ops.export_scene.margo(filepath="//scene.margo", bake_size=1024)
```

`bake_size` is the side of each baked image in pixels: 16 to 4096, default 1024; `0` turns baking off, so such a material fails by name as before. Each baked material is baked once per mesh that uses it (its UV layout); the mesh needs a UV map and must be a real object in the view layer. A real Blender 5.2.3 LTS export of a procedural Principled material matches its node maths at every texel within the sampling and rounding bound (LIM-401; `tests/bake.test.js`).

Lightmap baking (`lightmap_size`, off by default) has one limit to know: Cycles bakes the original mesh objects of the view layer, so a collection instance is not baked on its own. Each instance reuses its source object's lightmap and two instances under different shadows share one irradiance. Make the instances real (Object > Apply > Make Instances Real) before export when each needs its own lightmap.

## Extended Principled inputs: transmission, IOR, coat, sheen and subsurface

The exporter writes the Principled BSDF's constant transmission, IOR, coat, sheen and subsurface as glTF material extensions: `KHR_materials_transmission` (Transmission Weight), `KHR_materials_ior` (IOR, when not 1.5), `KHR_materials_clearcoat` (Coat Weight and Coat Roughness), `KHR_materials_sheen` (Sheen Tint times Sheen Weight, Sheen Roughness), and for subsurface `KHR_materials_diffuse_transmission` (Subsurface Weight, the base colour) into a scattering volume, `KHR_materials_volume` plus the draft `KHR_materials_volume_scatter`: the base colour is the multiple-scattering albedo and Subsurface Radius times Subsurface Scale each channel's mean free path. `loadMargo` draws such a file with the plain PBR shader, which ignores them; `@margoengine/blender/pbr-ext` loads it with glTF PBR's physical material shader, which draws them:

```ts
import {createStage} from 'margoengine';
import {loadMargoPBR} from 'margoengine/blender/pbr-ext';
const stage = await createStage('#scene', {backend:'webgpu',capacity:4096});
const model = await loadMargoPBR(stage.engine, '/pbr-ext.margo'); // the test scene in tests/fixtures
window.addEventListener('pagehide', () => { model.dispose(); stage.dispose(); }, {once:true});
```

`parseMargoPBR(engine, bytes)` does the same from bytes; `margoMaterialExtensions` lists what the add-on writes. The physical shader's WGSL loads only with this entry. A real Blender 5.2.3 LTS export carries Blender's values (LIM-408; `tests/pbr-ext.test.js`), and on the GPU its glass plane shows the backdrop behind it.

## Live node graphs, and Cycles' own noise

With **Live node graphs** on (`live_nodes=True`, off by default) the exporter keeps Mix, Color Ramp, Noise and Math graphs on a Principled BSDF as animatable shaders, which `margoengine/blender/nodes` plays; a graph it cannot keep fails by node name. The live Noise has Blender's controls but its own pattern. **Bake noise materials** (`bake_noise=True`, off by default) bakes each material a Noise Texture feeds with Cycles at `bake_size`, as in the section above, so those texels are Cycles' own; every other material stays live. A baked material is one frame on the mesh's render UV map: an animated one fails by name, and `bake_size` must not be `0`.

```python
import bpy

# The File > Export > Margo dialog has the same options.
bpy.ops.export_scene.margo(filepath="//nodes.margo", live_nodes=True, bake_noise=True, bake_size=1024)
```

```ts
import {createStage} from 'margoengine';
import {loadMargoNodes} from 'margoengine/blender/nodes';
const stage = await createStage('#scene', {backend:'webgpu'});
const scene = await loadMargoNodes(stage.engine, '/nodes.margo'); // the test scene in tests/fixtures
scene.seek(0.5); // seconds from the start of the Blender scene range
window.addEventListener('pagehide', () => { scene.dispose(); stage.dispose(); }, {once:true});
```

## Live link: edits in Blender reach a running page

Open the **Margo** tab of the 3D Viewport's sidebar (N) and press **Start live link**. The add-on serves the scene on this machine only (`http://127.0.0.1:8765/` by default; the operator `margo.live_link` takes `port`, and `bake_size`, 256 while live) and exports it again after each edit Blender reports (geometry, transforms, materials or properties), at most four times a second. The `live` entry follows it: each version is fetched, attached, and the one before disposed.

```ts
import {Engine} from 'margoengine/core';
import {margoLive} from 'margoengine/blender/live';
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, {backend:'webgpu'});
engine.start();
const stop = new AbortController();
window.addEventListener('pagehide', () => stop.abort(), {once:true});
for await (const model of margoLive(engine, 'http://127.0.0.1:8765/', {signal: stop.signal})) {
  const b = model.bounds; // the version Blender holds now; the previous one is already disposed
  engine.camera.fitToBoundingBox([b[0],b[1],b[2]], [b[3],b[4],b[5]], {duration:0});
}
```

Edits that arrive while a version loads are coalesced, so only the newest is fetched. Ending the loop (break, `signal`, an error) disposes the last model. Pass `parse: parseMargoPBR` from `margoengine/blender/pbr-ext` for transmission, coat, sheen and subsurface. While Blender is closed the page keeps the last model and the browser reconnects; after each reconnection the page loads the version the link announces first, so a live link started again in a reopened Blender (its versions count from 1 again) is followed too. a version that fails to export leaves the page on the last good one and the panel shows why. The server binds 127.0.0.1 and answers only pages served from this machine (`localhost`, `127.0.0.1`, `[::1]` or a `.localhost` name), so a web site in another tab cannot read the scene. With a real Blender 5.2.3 LTS session the page draws the red plane Blender serves, and the same loop draws it blue after Blender's material edit, with the first version disposed (LIM-410; `tests/live.test.js`, `tools/blender-addon/tests/test_live.py`).

## Lights and cameras

The exporter writes each visible point, spot and sun light and each camera as a node (the dialog's **Lights and cameras** option, `lights_cameras=True` by default; `False` leaves them out). The node carries the `margo:` tags of the Components table, which the add-on writes itself: a light's colour, its intensity (a point or spot light's power in W times 683 lm/W over 4 pi steradians, in candela; a sun's strength in W/m2 times 683, in lux), Custom Distance as its range, and for a spot half its Spot Size as the outer cone and that times one minus Spot Blend as the inner cone, at most 0.999 of the outer cone, since glTF needs the inner cone smaller (a Spot Blend of 0, a hard edge, keeps that narrowest blend). A Custom Distance of 0 fails by the light's name: glTF's range must be above 0. A camera gets `margo:camera` (`perspective` or `orthographic`), its vertical field of view (`margo:yfov`, radians) or half height (`margo:ymag`), the render's aspect ratio (`margo:aspect`), its clip distances (`margo:znear`, above 0 for a perspective camera and at least 0 for an orthographic one as glTF 2.0 allows, and `margo:zfar`) and, for the scene's camera, `margo:active`. The `components` entry builds the lights and cameras and opens the scene through the active camera:

```ts
import {Engine} from 'margoengine/core';
import {loadMargoComponents} from 'margoengine/blender/components';
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, {backend:'webgpu'});
// The test scene in tests/fixtures: a sun, a spot, a point light and two cameras.
// exposure 1/683 undoes the lumens per watt, so the sun lights the engine at Blender's strength.
const scene = await loadMargoComponents(engine, '/scene.margo', {exposure: 1 / 683});
console.log(scene.model.cameras.length, scene.model.lights.map((l) => l.type));
engine.start();
```

`view: false` keeps the engine's camera; `viewGLTFCamera(scene.model, scene.model.cameras[i])` from `margoengine/gltf/pbr` switches to another. Point and spot lights light the scene through `@margoengine/clustered` (pass `clustered`); without it only the first sun lights it. A real Blender 5.2.3 LTS export points every light and camera where Blender does (to 1e-6) and projects as Blender's `calc_matrix_camera` does, and on the GPU the page opens on Blender's framing with the sun at Blender's strength (LIM-417; `tests/scene.test.js`). Area lights, panoramic cameras and lens shift fail by object name, as does a custom property the exporter writes itself.

## Levels of detail (`_LOD0`, `_LOD1`, ...)

Name a mesh's levels `<name>_LOD0` (finest), `<name>_LOD1`, `<name>_LOD2` and so on, all at the same place, and the exporter writes one object with `MSFT_lod` on the `_LOD0` node (`ids` the coarser levels, in order) and the coverage hints as `extras.MSFT_screencoverage`, per the Microsoft `MSFT_lod` extension (KhronosGroup glTF, `extensions/2.0/Vendor/MSFT_lod`). The coarser levels are kept out of the scene roots; the loader puts them under the finest level's parent, hidden, as `model.lods`, which `LOD.fromModel` from `margoengine/lod` drives. The numbers must run 0, 1, 2 with no gap (a gap is refused with the names it found); an object whose only level is `_LOD0` is a plain object.

Give every level the custom property `margo:lod_coverage` (a number above 0, at most 1, decreasing from `_LOD0` down), the screen coverage below which that level hands over to the next coarser one; the last level's value is where the object stops drawing. Set it on all levels or none: with none, the loader's default thresholds (0.25, 0.125, ...) apply. The `.margo` file is the only output the add-on writes; LOD groups export with the object hierarchy (`object_animation=True`): the finest level sits in the tree (under its parent, which may be animated) and the coarser levels hang off `MSFT_lod` only. A level that is itself skinned, has shape keys or carries an action is refused by name, since a level's own animation cannot be carried yet.

```python
# In Blender: three levels of one pine, then File > Export > Margo (or export_scene).
import bpy
for name, coverage in (("Pine_LOD0", 0.5), ("Pine_LOD1", 0.2), ("Pine_LOD2", 0.01)):
    bpy.data.objects[name]["margo:lod_coverage"] = coverage
```

```ts
import {createStage} from 'margoengine';
import {loadMargo} from 'margoengine/blender';
import {LOD, LODSystem} from 'margoengine/lod';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadMargo(stage.engine, '/pine.margo');
LOD.fromModel(LODSystem.attach(stage.engine), model); // model.lods[0].levels: Pine_LOD0, Pine_LOD1, Pine_LOD2
```

## Curves, points and volumes (`margoengine/blender/curves`)

With the dialog's **Curves, points and volumes** option on (`export_scene(..., curves=True)`, off by default), the exporter writes each visible curves object as splines (legacy Bezier, poly and NURBS curves, hair curves and curves made by geometry nodes, read from the evaluated geometry with their radius, tilt, handles and weights), each point cloud as points with its radii and first colour attribute, and each volume as the OpenVDB file of its grids, with no conversion to meshes. Such a file needs this entry; `loadMargo` refuses it by name. The meshes in it draw as `loadMargo` draws them, and the shapes come back as data for the line, point and volume packages. `evaluateSpline` gives the polyline Blender draws at the spline's resolution:

```ts
import {Engine} from 'margoengine/core';
import {loadMargoCurves, evaluateSpline} from 'margoengine/blender/curves';
import {Lines, Line} from 'margoengine/lines';
import {parseVDB} from 'margoengine/loaders/vdb';
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, {backend: 'webgpu'});
// The test scene in tests/fixtures: Bezier, poly, NURBS and hair curves, a point cloud and a smoke volume.
const scene = await loadMargoCurves(engine, '/curves.margo');
const lines = new Lines();
engine.use(lines);
const place = (m: Float32Array, xyz: Float32Array) =>
  Array.from(xyz, (_, i) => m[i % 3] * xyz[i - (i % 3)] + m[4 + (i % 3)] * xyz[i - (i % 3) + 1] + m[8 + (i % 3)] * xyz[i - (i % 3) + 2] + m[12 + (i % 3)]);
for (const curve of scene.curves)
  for (const spline of curve.splines) {
    if (spline.type === 'nurbs' && spline.cyclic && spline.knots === 'endpoint') continue; // not evaluated yet
    const positions = place(curve.matrix, evaluateSpline(spline));
    if (spline.cyclic) positions.push(...positions.slice(0, 3));
    lines.add(new Line({positions, width: 2}));
  }
const [cloud] = scene.points; // positions, radius and colors for PointCloud from margoengine/points
console.log(cloud.name, cloud.positions.length / 3);
const {grids} = await parseVDB(scene.volumes[0].vdb); // grids[0].dense() for fig.volume in margoengine/sciviz
console.log(grids[0].name, grids[0].activeVoxels);
engine.start();
```

A real Blender 5.2.3 LTS export evaluates to Blender's own Convert to Mesh polylines to 2e-5 m (Bezier with free, aligned, auto and vector handles; poly; Uniform and Endpoint NURBS with weights, open and cyclic; open and cyclic Catmull-Rom hair), keeps the cloud's points, radii and colour, and its volume reads with `parseVDB` voxel for voxel as Blender's bundled openvdb module reads it (LIM-420; `tests/curves.test.js`). `evaluateSpline` refuses NURBS with Bezier knot modes and cyclic NURBS with Endpoint knots by name (their control data is still in the file), a scene with both animation and shapes fails to export by name, and a beveled or extruded curve exports as its spline, not its surface. Volume grids keep Blender's Z-up object space; `matrix` places them.

## Compressed textures: KTX2 in `.margo` (`margoengine/blender/ktx2`)

`compressMargo` re-encodes an exported file's PNG textures as KTX2 with Basis Universal (`@margoengine/exporters/ktx2`, Binomial's encoder in Wasm, in Node or a browser worker), so the file downloads smaller and, on an engine created with the texture-compression features, its textures stay compressed on the GPU; colour slots stay sRGB, normal maps are encoded as normal maps, metallic-roughness and other data as linear. `loadMargoKTX2` transcodes each one on the engine's device with `KTX2Decoder` of `@margoengine/decoders` (pass `ktx2` to reuse one) and draws the scene as `loadMargo` does. The add-on still writes PNG; compress the file after export, here in Node:

```ts
import {readFile, writeFile} from 'node:fs/promises';
import {compressMargo, decodeMargoKTX2} from 'margoengine/blender/ktx2';
const source = await readFile(new URL('./tests/fixtures/bake.margo', import.meta.url));
const compressed = await compressMargo(source); // {mode: 'uastc'} for closer to the PNG, at more bytes
console.log(source.length, '->', compressed.length, decodeMargoKTX2(compressed).document.images?.[0]?.mimeType);
await writeFile('bake-ktx2.margo', compressed);
// In the page, ask for the compressed formats, or the textures upload as RGBA8:
// const engine = await Engine.create(canvas, {features: ['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2']});
// const model = await loadMargoKTX2(engine, '/bake-ktx2.margo');
```

On the baked fixture (four 32 x 32 textures from Blender 5.2.3) the file goes from 6,660 to 5,464 bytes with ETC1S and 5,712 with UASTC; UASTC images transcode back within a mean of 0.5 of 255 of the PNG (ETC1S within 5.0). On a Radeon 680M with those features the textures upload as BC7 with their 6 mips, and the gradient plane's frame differs from the PNG file's by a mean of 0.25 of 255 with UASTC and 2.3 with ETC1S (the uniform plane: 0 and 0.43); a file whose two colour images trade places draws them swapped, so the pixels come from the KTX2 data (LIM-428; `tests/ktx2.test.js`, `scripts/modern-blender-tests.js`). Bigger textures gain more; tiny ones can grow. Animated files and files with curves, points or volumes are refused by name; `decodeMargo` refuses a KTX2 file by name.

## Characters: armatures, skins, shape keys and actions

A mesh with an Armature modifier or shape keys exports as an animated `.margo`: the armature's bones become joint nodes, vertex groups of deform bones become up to eight normalised influences per vertex, shape keys become morph targets, and each action (the active one, NLA strips' and the shape keys') becomes a clip sampled at every frame. Load it with the `anim` entry and play it with `@margoengine/animation`:

```ts
import {Engine} from 'margoengine/core';
import {loadAnimatedMargo} from 'margoengine/blender/anim';
import {Animation} from 'margoengine/animation';
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, {backend:'webgpu'});
const hero = await loadAnimatedMargo(engine, '/anim.margo'); // the test rig in tests/fixtures
const animation = Animation.attach(hero);
animation.play('Bend'); // the Blender action's name
animation.setMorph(hero.asset.doc.nodes!.findIndex((n) => n.name === 'Tube'), 0, 0.5); // first shape key at half
engine.start();
```

`parseAnimatedMargo(engine, bytes, {signal})` reads local bytes, and `margoToGLTF(bytes)` gives the glTF 2.0 document over the file's own bytes without a GPU. The static `loadMargo` refuses an animated file and names this entry. Real Blender 5.2.3 output played this way stays within 1.1e-6 m of Blender's own deformed vertices at every frame of three clips (CPU, by glTF rules) and within 1e-4 m on the GPU (claim LIM-389).

The exporter refuses, by object name: other modifiers on an animated mesh (apply them first), envelopes, Preserve Volume or a mask group on the Armature modifier, a vertex without deform-bone weight, more than eight influences, absolute, muted or vertex-group-masked shape keys, and instanced animated meshes. Object-level animation is not exported here (bones only); the export is at the scene's current frame for everything else. The export option Object actions and hierarchy (`object_animation=True`, read by `@margoengine/blender/objects`) exports object actions too, and a collection instance there hangs under its instancer, so animating the instancer or its parents moves it (docs/limits.md).

## Components: colliders, bodies, lights and scripts from custom properties

Tag an object in Blender (Object Properties, Custom Properties) and the `components` entry builds the component when the scene loads, as Godot's and Unity's import pipelines read tagged objects. The tags become glTF extensions (KHR_implicit_shapes, KHR_physics_rigid_bodies, KHR_lights_punctual) in the decoded document, and glTF PBR's `applyGLTFPhysics` and `applyGLTFLights` build them:

The stock Blender glTF exporter writes custom properties directly in `node.extras` when **Custom Properties** is enabled. When its GLB goes through Margo’s model-boundary baker, the component reader moves its `margo:` tags into the same `extras.margo.properties` object used by the Margo add-on. Other extras are preserved. If a tag is present in both shapes, the values must agree. [Blender 5.2 Manual, glTF 2.0 Custom Properties](https://docs.blender.org/manual/en/5.2/addons/scene_gltf2.html) · [Khronos Group, glTF 2.0 §5.16](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#reference-extras)

| Tag | Values | Meaning |
| --- | --- | --- |
| `margo:collider` | `box`, `sphere`, `capsule`, `cylinder`, `hull`, `mesh`, `decomposition` | `box` to `cylinder`: a collider sized from the mesh's own box (the object's scale applies); an off-centre mesh gets a child node at its box's centre for the shape. Capsules and cylinders stand along Blender's Z (the engine's Y). `hull`: the convex hull of the mesh itself. `mesh`: the mesh's triangles, for a static or kinematic body (a dynamic body takes `hull` or `decomposition`). `decomposition`: the mesh split into convex parts at load (`convexDecomposition` of `@margoengine/physics/decomposition`, loaded only then), so a cup or a chair has its hollows. Each takes its volume, centre of mass and inertia from the closed mesh. |
| `margo:size` | 3 numbers (box), 1 (sphere radius), 2 (radius, height) | Overrides the size from the mesh, in the mesh's units before scale. |
| `margo:body` | `static`, `dynamic`, `kinematic` | A static collider is the default for a collider without a body; a body without a collider gets a box. |
| `margo:mass` | kg | A dynamic body's mass; without it the mass follows the shape's volume at `margo:density`. |
| `margo:ccd` | Boolean, default false | Enable continuous collision on a simulated dynamic body with a solid collider. A fast or rotating body uses Margo's existing swept collision solver. Exported as `motion.extras.margo.ccd` in the glTF physics extension. |
| `margo:convexPartOf` | visible collider object's name | Optional on each closed, convex cell of an authored decomposition. Hide the cells in the viewport and render, give each the owner's local axes and transform, and apply any modifiers. Cells use no materials or shape keys. Triangulate their outer and shared faces to match the owner's exterior and their neighbours. The solver receives the cells after the importer verifies the partition. |
| `margo:ccdEveryStep` | Boolean, default false | With `margo:ccd` enabled, also run the sweep on awake steps below the usual travel threshold. |
| `margo:linearVelocity`, `margo:angularVelocity` | Three numbers each, optional | Initial velocity in m/s or rad/s on a solid dynamic or kinematic body. Author them in Blender world axes (+Z up). Export rotates both vectors into glTF world axes (+Y up), where the [rigid-body extension](https://github.com/KhronosGroup/glTF/pull/2424) defines the motion fields. |
| `margo:contact` | `fixed`, `supported`, `attached`, `dynamic` | `dynamic` describes a solver-controlled rigid body whose collider comes from the rendered mesh. It requires `margo:body=dynamic`, a `hull` or `decomposition` collider, CCD on every step and no fixed contact witnesses. Use decomposition for concave parts whose modeled openings must stay clear. |
| `margo:density` | kg/m³ above 0, or a material name | A dynamic body's density: a number, or a name of the physics package's `densities` (`steel`, `oak`, `pine`, `glass`, `concrete`, `water`, `rubber` ...). The mass is the density times the shape's volume, with the inertia of that shape. Not with `margo:mass`. Without either, density 1 (the physics package's default). Written to the collider's glTF `extras.margo`, which `@margoengine/gltf/physics` reads. |
| `margo:friction`, `margo:restitution` | numbers of at least 0 | The collider's physics material (friction 0.6, restitution 0 by default). |
| `margo:trigger` | `true` | A sensor volume in place of a solid collider: `scene.physics.onTrigger` reports what enters and leaves. |
| `margo:light` | `point`, `spot`, `directional` | A punctual light on the object, pointing down its local -Z (Blender's -Z) with `margo:color` (3 linear numbers), `margo:intensity` (candela, or lux for `directional`; default 1), `margo:range`, and for a spot `margo:inner_cone` and `margo:outer_cone` (radians, default 0 and pi/4). |
| `margo:script` | a name, or names separated by commas | Runs that registered script once for the object, after physics and lights. |

For a fast-moving convex mesh, set these properties with the mesh selected in Blender. The exporter uses the mesh for the hull.

```python
import bpy

body = bpy.context.object
body["margo:body"] = "dynamic"
body["margo:collider"] = "hull"
body["margo:density"] = "steel"
body["margo:ccd"] = True
body["margo:ccdEveryStep"] = True
```

```ts
import {Engine} from 'margoengine/core';
import {loadMargoComponents} from 'margoengine/blender/components';
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, {backend:'webgpu'});
const level = await loadMargoComponents(engine, '/components.margo', { // the test level in tests/fixtures
  scripts: {
    door: ({node, properties}) => { console.log('door', node.name, properties); return () => console.log('closed'); },
    glow: ({node}) => void console.log('glow', node.name),
  },
});
level.physics?.onTrigger(({entered, nodeIndex}) => console.log(entered ? 'in' : 'out', nodeIndex));
engine.start();
// level.dispose() runs the scripts' cleanups, removes the lights and bodies, then the model.
```

`parseMargoComponents(engine, bytes, options)` reads local bytes. `margoComponents(decodeMargo(bytes))` gives the document with the extensions and the scripts it names, without a GPU. Physics loads `@margoengine/physics` only when an object has a collider, body or trigger (pass `physics` to add to an existing world, else one is made on the engine); point and spot lights need `clustered` (a `@margoengine/clustered` instance), and the first directional light becomes the engine's light. A tag that cannot be read (a wrong value, a tag on the wrong kind of object, a misspelt tag such as `margo:colider`) fails by object name, and so does a script name missing from `scripts`, before any GPU work. Other `margo:` properties stay plain data. Static files only: an animated file's tags are not read. On a real Blender 5.2.3 export, the real solver drops a tagged 1 m crate and a 0.5 m ball onto a tagged floor and they rest within 1 cm of where the mechanics put them (claim LIM-396).

## Grading scanned colour maps to a measured albedo (`grade.py`)

A photogrammetry scan's colour map holds its capture light, and its atlas leaves black gutters between the UV
islands (a third of the image on the Poly Haven rock sets). `grade.py` in the add-on grades the map to a measured
albedo, such as a `@margoengine/materials` measured value, over the texels the object's own triangles cover only:
a whole-image mean counts the gutters and leaves the rock brighter than the target by their share
(KB-TREELINE-ROCKGRADE1, 1.29 to 1.50 times). `grade_object` gives each base colour image a copy graded on this
object's islands (an atlas shared by several scans is graded per object) and points the material at it. Options,
with their defaults: `desaturate` 0 (blend toward each texel's luminance first), `flatten` 0 (divide out that share
of the slow luminance changes within 1/32 of the image, so uneven capture light and blotches even out while grain
and cracks keep their contrast), `suffix` `"graded"` (the copy is `<image>_<suffix>`). The covered mean meets the
target to within the clip at 1. Run in Blender (background is fine) with the add-on folder on the path:

```python
import sys
sys.path.insert(0, "tools/blender-addon")
import bpy
import grade

for obj in bpy.context.scene.objects:
    if obj.type == "MESH" and obj.data.uv_layers:
        # Front Range granite (ECOSTRESS, the `granite` of @margoengine/materials), weathered to 0.75 of it.
        print(obj.name, grade.grade_object(obj, (0.2032, 0.168, 0.1402), desaturate=0.5, flatten=0.5))
```

`uv_coverage(triangles, width, height)` and `grade_albedo(pixels, width, height, target, mask, ...)` are the same
steps on numpy arrays in Blender's pixel order (rows from v = 0 up), with no Blender needed.

## Library assets: authoring, the export gate and the batch import cleanup

A library asset (a vehicle, a place, a prop) is exported as its own folder: `<id>.glb`, `asset.json` (the manifest and
its `meta`, `@margoengine/scenes/library` `parseAssetManifest`) and, for a rail vehicle, `rail-spec.json`
(`@margoengine/physics/rail` `readRailSpec`). The add-on's **Margo** sidebar has two panels for it:

- **Margo Library Asset** (the scene): id, kind, class, power, era, region, railway or owner, gauge, coupler, skins and
  tags; the rail spec as a text block (`library.rail_spec_template(gauge, vehicles)` gives the skeleton: every value
  carries its value, unit, kind, measured, geometry, typical or assumed, and its source or reasoning); the
  imperfection seed (default a hash of the id, so no two assets share one), maintenance preset and service years; the
  library folder and the Margo checkout (default `MARGO_REPO`).
- **Margo Contact and Joint** (each mesh): the contact mode and its receiver (an object, a surface class or the
  terrain), the contact faces' vertex group, a slide or hinge joint with its axis, range and guide, and a cloth
  fabric. They are written as the `margo:` tags of FORMAT.md, "Contact intent"; the engine derives the points.

**Export library asset** exports the glb with no animation or cameras (a library asset holds no keyframed motion or
per-film values), writes `asset.json` and the spec into a staging folder, and runs the export gate,
`node tools/asset-gate.mjs <folder> --certify` (FORMAT.md, "Library export gate"). Only a folder that passes moves to
`<library folder>/<id>`; a refused one leaves nothing there but `<id>.gate-report.txt`, naming each failing check. A
gate that cannot run (no checkout, no node, a timeout) refuses the export. Name levels of detail `<name>_lod0`,
`<name>_lod1`, ... (the gate refuses other spellings). The pure Python of all this, `library.py`, runs without
Blender (`tests/test_library.py`):

```python
import sys
sys.path.insert(0, "tools/blender-addon")
import library

print(library.contact_tags({"mode": "attached", "target": "door_frame", "joint": "hinge", "axis": 1, "range": (0, 1.6)}))
print(library.manifest("old-west-caboose", ["old-west-caboose.glb"], "caboose", era=(1870, 1900), gauge="standard",
                       coupler="link-pin", spec="rail-spec.json", tags="old west, wooden")["meta"]["imperfection"])
```

**Batch import cleanup** turns a folder of downloads (Poly Haven, ambientCG, Smithsonian Open Access, Kenney,
Quaternius; Tripo for props) into library assets as a dev-PC render-runner job, never by hand:
`node tools/asset-import.mjs --in <downloads> --out <folder> [--notices <file>] [--triangles <n>]`. Each model needs a
licence record (`<name>.licence.json` beside it, or one `licence.json` for its folder: `title`, `author`, `url`,
`licence` CC0-1.0, CC-BY-4.0 or CC-BY-3.0, and optional `kind`, `tags`, `height` in metres, `forward` as `+z`, `-z`, `+x`
or `-x` in the file's glTF axes, `bakedLight`, `generated`, `maintenance`); a model without one, under another
licence, or generated with no real height is rejected before Blender. `cleanup.py` then runs in headless Blender
(`tools/blender-run.mjs`, `MARGO_BLENDER`): one mesh, duplicate vertices merged, real scale, facing glTF +Z, origin at
the bottom centre, a triangle budget (default 100,000), UVs where there are none, baked light divided out of the colour
maps where the record says the source bakes it (`grade.remove_baked_light`: the light a normal explains, fitted as nine
spherical harmonics; cast shadows, bake noise, emission and one part lighting another, which no normal explains, stay in the map, and `cleanup.json` says how much of the light the normals explain and flags a map where it is under half), Principled materials with plausible metal and roughness and no stray emission, `<id>_lod1` and
`<id>_lod2`, and contact intent (supported on the terrain). Every result goes through the export gate: passes land in
`<out>/accepted/<id>` with a `NOTICE.md`, failures in `<out>/rejected/<id>` with their gate report, `<out>/report.md`
gives every input's verdict and `<out>/notices.md` the THIRD-PARTY-NOTICES rows of what was accepted (`--notices`
appends new rows to the library's own notices file). It fails closed: no input, Blender failing or an input left with
no verdict exits 2. Limits: the facing and the size come from the record when a file's own are wrong (a script cannot
tell a model's front); baked shadows, which no normal explains, stay in the map.

## Verification

After `npm run build:packages`:

```sh
npm test --workspace @margoengine/blender
python tools/blender-addon/tests/test_format.py
python tools/blender-addon/tests/test_grade.py
python tools/blender-addon/tests/test_package.py
npm run package:blender
npm run modern:test:blender
npm run modern:test:interop:packages
npm run measure:size
```

Set `MARGO_BLENDER` to a Blender executable when running `modern:test:blender` to install/enable/export/disable the packaged ZIP in a disposable background profile, then generate and check real exporter fixtures (including the animated rig of `tools/blender-addon/tests/blender_anim.py`, whose committed output and Blender truth `tests/anim.test.js` checks on every run, and a fresh bake of `tools/blender-addon/tests/blender_bake.py` checked against its node maths). Without it (as in the CI workflow), the run checks the Python-written fixture, rendered textured pixels, shared GPU geometry, shadow/SSAO compatibility, device restoration and rollback. The Python tests also verify the checked-in fixture matches the writer. The package is optional and decode-only imports discard the PBR renderer.

The package checks compile packed consumers and the first README example under strict NodeNext and Bundler resolution. Isolation tests build both core-only and core + stage entries without Blender/PBR modules. Browser tests track every buffer created by `loadMargo` and require exactly one `destroy()` per buffer when the stage unmounts.

Validate the archive with an installed Blender executable: `blender --factory-startup --command extension validate dist/margo-blender-addon-v1.0.0.zip`.

The binary contract is documented in [FORMAT.md](FORMAT.md). Apache-2.0 licensed.

### Loading into a second scene

`parseMargoNodes`, `loadMargoNodes`, `parseMargoPBR` and `loadMargoPBR` remember the scene that is active when you call them, before their first await, and build the model there. Start it inside a second scene's plugin `setup` (or any code running while that scene is set up) and what it makes belongs to that scene; start it anywhere else and it belongs to the default scene. An abort leaves nothing in either scene.
