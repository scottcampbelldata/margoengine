# Margo Engine Materials

Import `margoengine/materials` from the `margoengine` package, or `@margoengine/materials` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

Optional glTF clearcoat, sheen, specular color, anisotropy, iridescence, transmission, IOR, volume, and TypeScript node materials through `@margoengine/gltf/pbr`'s material extension slot. This package is separate from the frozen core and stage facade, and importing `gltf/pbr` does not import materials.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import * as materials from 'margoengine/materials';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/glass.glb');
const installation = materials.install(model);

// When the effect is no longer needed:
installation.dispose();
model.destroy();
stage.dispose();
```

`install(model)` is synchronous and registers its engine plugin automatically. It reads optional `KHR_materials_clearcoat`, `KHR_materials_sheen`, `KHR_materials_specular`, `KHR_materials_anisotropy`, `KHR_materials_iridescence`, `KHR_materials_transmission`, `KHR_materials_ior`, `KHR_materials_volume`, and the draft `KHR_materials_volume_scatter` data from each primitive's material and uses the model's already loaded images. The baseline `loadGLTF` and `parseGLTF` APIs remain unchanged. Their existing validation rejects these extensions in `extensionsRequired`; use optional metadata for this explicit installation path. `install(model, {features})` also puts optional material features (`skin()`, `hair()`, `eye()`, `alphaHash()`) on materials picked by name; see [On a loaded glTF model](#on-a-loaded-gltf-model).

Normalized author configuration is also supported: `material.clearcoat` uses `factor`, `roughnessFactor`, `clearcoatTexture`, `clearcoatRoughnessTexture`, and `clearcoatNormalTexture`. Normal texture metadata honors `clearcoatNormalTexture.scale`. `material.transmission` uses `factor`, `ior`, and `transmissionTexture`; `material.volume` uses `thicknessFactor`, `thicknessTexture`, `attenuationColor`, `attenuationDistance`, `multiscatterColorFactor`, `multiscatterColorTexture`, and `scatterAnisotropy`. Volume can also be nested in `material.transmission.volume`. Installation composes clearcoat and transmission into the same extension slot.

For caller-provided resources, `clearcoat(options)` returns a `MaterialExtension` that can be assigned to `model.primitives[i].extension`:

```ts
import {clearcoat} from 'margoengine/materials';

const extension = clearcoat({factor: 1, roughnessFactor: 0.05});
```

`ClearcoatOptions` supports the two factors and three optional textures. Each `ClearcoatTexture` contains a `view`, an optional `sampler`, and an optional `texCoord` (`0` or `1`, or `2` and `3` on a [gltf/pbr primitive with `uvs`](../gltf/README.md#more-than-two-uv-sets)); the normal texture also accepts `scale`. A `transform` accepts glTF-style `offset`, `rotation`, `scale`, and overriding `texCoord`. A view without a sampler uses nearest sampling with clamped UVs at mip level `0`. Views and samplers supplied to `clearcoat()` stay caller-owned.

Clearcoat adds a second GGX specular lobe with dielectric F0 `0.04`. As KHR_materials_clearcoat defines it, everything under the coat (direct, local, ambient and emitted light) keeps `1 - clearcoat * F(n.v)`, 0.96 of itself at normal incidence and 0.73 at n.v 0.25 with clearcoat 1, and the coat adds its own directional and ambient light on top, the ambient from the same `margoCoatAmbient` as gltf/pbr's native materials, so an environment lights it. Its normal affects only the coat; the base shading and g-buffer normal are unchanged, so SSAO and shadows continue to use the base normal. Clearcoat factor `0` preserves the baseline material.

The coat takes a factor, a roughness and three optional textures (factor, roughness and normal). Missing factor and roughness default to `0`; missing textures do not allocate samplers. Lighting retains bind group 2, while clearcoat resources use the optional material bind group 3.

The [Khronos clearcoat specification](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_clearcoat) defines the metadata and texture channels: factor uses red, roughness uses green, and the coat normal uses RGB. Extension textures use linear data. Installed clearcoat, transmission and thickness textures support KTX2, `KHR_texture_transform`, and both UV sets; affine rows share group 3 with lobe factors.

The coat receives directional lighting and its shadow visibility. Clustered lights illuminate the base lobe; `@margoengine/clustered/physical-lobes` adds the coat of a `Material` or a loaded physical surface under them, while this `clearcoat()` extension keeps its coat under the directional light only.

## Diffuse roughness

`new Material({diffuseRoughness})` (0 to 1, default 0: Lambert) roughens the diffuse lobe apart from `roughness`, for sandstone, plaster, clay and cloth; `diffuseRoughnessMap` multiplies it by its linear red channel. It draws with gltf/pbr's energy-preserving Oren-Nayar lobe (glTF README, "Rough diffuse surfaces") and exports as `KHR_materials_diffuse_roughness`.

```ts
import {Engine} from 'margoengine/core';
import {Material, createMesh} from 'margoengine/materials';

const engine = await Engine.create(document.querySelector('canvas')!);
const clay = new Material({color: '#b4643c', roughness: 0.8, diffuseRoughness: 0.9});
createMesh(engine, {positions: [-1, -1, 0, 1, -1, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2]}, clay);
engine.start();
clay.diffuseRoughness = 0.5; // live
```

## Sheen, specular, anisotropy and iridescence

The four additional glTF lobes share group 3 with clearcoat and transmission.
`install(model)` reads the standard Khronos fields, or normalized
`material.sheen`, `material.specular`, `material.anisotropy`, and
`material.iridescence` objects using the factory options below. No material
metadata creates an installation plan on an ordinary PBR primitive.

```ts
import {Engine} from 'margoengine/core';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {materialLobes, clearcoat} from 'margoengine/materials';

const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/hero.glb');
const primitive = model.primitives[0];
primitive.extension = materialLobes({
  sheen: {colorFactor: [0.4, 0.1, 0.05], roughnessFactor: 0.5},
  specular: {factor: 0.8, colorFactor: [1, 0.8, 0.5]},
  anisotropy: {strength: 0.5, rotation: Math.PI / 4},
  iridescence: {factor: 0.6, ior: 1.3, thicknessMinimum: 100, thicknessMaximum: 400},
}, clearcoat({factor: 0.2}));
```

`sheen(options, base?)`, `specular(options, base?)`, `anisotropy(options, base?)`,
and `iridescence(options, base?)` are single-lobe conveniences. `base` can be an
existing extension, including a compiled node material; its factors, textures,
clearcoat and output hooks are retained. Repeated lobe factories combine their
options in one shader. The top-level `ior` configures the supplied lobes' substrate,
default 1.5; use `materialLobes({ior: 2, specular: {}})` for an IOR-only dielectric
change. Installation reads `KHR_materials_ior` for it. Iridescence's own `ior` selects the
thin film instead, default 1.3.

| Lobe | Options and defaults | Texture channels |
| --- | --- | --- |
| Sheen | `colorFactor: [0,0,0]`, `roughnessFactor: 0` | `sheenColorTexture`: sRGB RGB; `sheenRoughnessTexture`: linear A |
| Specular | `factor: 1`, `colorFactor: [1,1,1]` | `specularTexture`: linear A; `specularColorTexture`: sRGB RGB |
| Anisotropy | `strength: 0`, `rotation: 0` radians | `anisotropyTexture`: linear RG direction remapped to [-1,1], B strength |
| Iridescence | `factor: 0`, `ior: 1.3`, `thicknessMinimum: 100`, `thicknessMaximum: 400` nm | `iridescenceTexture`: linear R; `iridescenceThicknessTexture`: linear G interpolates endpoints |

All maps support UV0/UV1, texture transforms, and installed KTX2 images.
Caller-owned map views use the existing `view`, optional `sampler`, `texCoord`
and `transform` interface. Color views must decode sRGB; installation creates
the appropriate sRGB views automatically. A missing thickness map uses the
maximum thickness. Specular colors may exceed 1, with dielectric F0 clamped as
specified by glTF. Shared view/sampler pairs reuse bindings; complete materials
must fit the device's texture and sampler limits. Oversized combinations fail
before allocating their secondary uniform.

Zero sheen color, zero anisotropy and zero iridescence preserve the baseline
render bit for bit. Specular's neutral value is factor 1 with white color:
**factor 0 removes the dielectric reflection**, as required by glTF. Metals are
unaffected by specular factor/color. Uniform values can change without creating
another pipeline; changing texture/UV shapes or the substrate IOR changes the shader signature.

Sheen uses a Charlie distribution with the Estevez and Kulla shadowing the
KHR_materials_sheen spec gives, and scales the layer underneath by its directional
albedo, read from a 16 x 16 table. Anisotropy uses tangent-space GGX and a stable derivative frame
when needed. Iridescence evaluates thin-film Fresnel with two spectral harmonics
and CIE color integration. These lobes affect the directional BRDF and the
renderer’s fixed hemisphere approximation. Anisotropy does not change that
hemisphere approximation. Clustered and environment lighting retain their base
PBR response. Clearcoat remains on top of the underlying lobes; transmission
retains its existing single-sample screen-space model.

The sheen and thin-film terms are written from the KHR_materials_sheen and
KHR_materials_iridescence specifications (Estevez and Kulla 2017; Belcour and Barla
2017); the sheen albedo table is our own fit (`scripts/sheen-albedo-fit.mjs`). Run
`node scripts/materials-lobe-tests.js` for quantitative GPU and parity checks;
the complete-asset runner also checks original Khronos models.

Positive transmission opts into a shared opaque-color capture. All opaque and masked PBR primitives, including those from other models, render before the snapshot; blended primitives render afterward. The snapshot preserves the scene format and supports 1x or 4x MSAA, including an existing HDR capture. No frozen core or stage pass is changed. Transmission factor `0` leaves the opaque material and its allocation path unchanged.

Transmission defaults to factor `0` and IOR `1.5`. Its optional texture multiplies the factor using the red channel. The IOR also sets the surface's reflection, F0 = ((IOR - 1) / (IOR + 1))^2 (KHR_materials_ior: 0.04 at 1.5, none at 1), and lobes such as sheen or specular keep only the untransmitted share of their diffuse light, so a fully transmissive IOR `1` surface shows exactly what is behind it. IOR `0` is `KHR_materials_ior`'s specular-glossiness mode: an infinite index whose Fresnel is 1 at every angle, so the surface reflects F0 x specular and transmits none of what is behind it, and dispersion has no effect; `Material`, `materialLobes()`, `transmission()` and installation all take it, and a `Material` whose `ior` is `0` ignores later writes, as the extension requires. The transmitted light is layered as glTF specifies: it is scaled by 1 - specular x max(Fresnel) (`KHR_materials_specular`), by the sheen's 1 - max(colour) x E(n.v) (`KHR_materials_sheen`) and by the coat's 1 - clearcoat x Fresnel (`KHR_materials_clearcoat`), in linear light. A sheen therefore dims the view through the surface even at IOR `1`. On a display-encoded target the lit colour and the transmitted light add in linear light, so encoded 0.5 over encoded 0.5 reads 0.69, and where either is zero the other stays bit for bit. Refraction samples the opaque color already rendered this frame; IOR `1` samples the same pixel without bending. This is screen-space transmission with one background sample. It does not trace rays or produce multiple bounces.

Thin glass (no or zero volume thickness) keeps its sightline: it samples the pixel behind it, as glTF specifies. Only positive thickness bends the view along a refraction path. Off-screen coordinates clamp to the image edge, and transparent layers are absent from the opaque snapshot.

Volume requires positive transmission; otherwise installation throws `KHR_materials_volume requires transmission`. Thickness defaults to `0`, and its optional texture uses the green channel. Beer's law attenuates the transmitted color using `attenuationColor` (default `[1, 1, 1]`) and `attenuationDistance`. A missing distance or `Infinity` leaves the transmitted color unattenuated. Transmission and thickness maps accept UV0 or UV1 and use linear data.

Milky glass and jade come from `KHR_materials_volume_scatter` (draft, Khronos pull request 2453 as of 2026-11-06; it can still change). With a `multiscatterColorFactor` above zero (default `[0, 0, 0]`, times the sRGB `multiscatterColorTexture`), a thickness and an attenuation distance, the share of the transmitted light that scatters over the depth, 1 - exp(-sigma_s (1 - g) x), comes back as a diffuse lobe of that colour, lit by the sun and the hemisphere; `scatterAnisotropy` is g, from -1 to 1, default `0`. A dense medium looks like a diffuse surface of the colour and hides what is behind it. This is one lobe at the surface, with no light walked through the medium and none spreading sideways. The view through keeps its Beer-Lambert term. Node materials and `Material` do not have it.

```ts
import {transmission} from 'margoengine/materials';
import {Engine} from 'margoengine/core';
import {loadGLTF} from 'margoengine/gltf/pbr';
const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/model.glb');
// The opaque scene, drawn here by your own pass before this primitive.
const opaqueColor = engine.gpu!.createTexture({size: [1024, 1024], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING}).createView();
for (const primitive of model.primitives)
  primitive.extension = transmission({
    opaqueColor,
    factor: 1,
    volume: {
      thicknessFactor: 0.2,
      attenuationColor: [0.8, 0.9, 0.8],
      attenuationDistance: 0.05,
      multiscatterColorFactor: [0.7, 0.8, 0.7],
      scatterAnisotropy: 0.2,
    },
  });
```

Transmissive primitives draw after the opaque capture (`afterOpaque: true`) and keep their authored alpha mode: OPAQUE
and MASK surfaces keep their coverage and depth writes, BLEND surfaces blend. They do not cast shadows or receive the
cascaded shadow map in this version. A clearcoat lobe on the same transmissive material follows this shadow limitation.

The scene-copy pass itself is `Transmission` of [`@margoengine/gltf/transmission`](../gltf/README.md), imported from there. For a caller-owned screen capture, `transmission(options)` returns an extension without installing a scene pass:

```ts
import {transmission} from 'margoengine/materials';
import type {PBRPrimitive} from 'margoengine/gltf/pbr';

function applyTransmission(primitive: PBRPrimitive, opaqueTexture: GPUTexture) {
  primitive.extension = transmission({
    factor: 1,
    ior: 1.5,
    opaqueColor: opaqueTexture.createView(),
    volume: {thicknessFactor: 0.1, attenuationColor: [0.8, 1, 1], attenuationDistance: 1},
  });
}
```

The caller renders opaque and masked geometry into `opaqueColor` before this primitive. The view and optional transmission/thickness textures stay caller-owned; textures use the same `view`, optional `sampler`, and `texCoord` interface as clearcoat.

`installation.dispose()` and its `destroy()` alias release installation-owned resources and restore the extension slots
the installation still owns; alpha mode and cutoff are never changed. Destroying the model also cleans up the
installation. The opaque snapshot is shared per engine and released with its final installation. Device restoration
recreates installation-owned glTF texture uploads and capture resources. Caller-owned views and samplers require fresh
GPU resources and extension reassignment or reinstallation after device restoration.

## Atlas (`@margoengine/materials/atlas`)

`packAtlas` and `transformUVs` (also on the root) without the material classes or gltf/pbr, for bakers that only pack
images (`@margoengine/lightmap` does).

`padTileGrid(image, {tileWidth, tileHeight, padding = 2, margin = 0, spacing = 0, maxSize = 4096})` pads a texture that is already a
grid of equal tiles (a tileset): each tile is laid out again with `padding` copies of its own border pixels around it,
so linear filtering and the first mip levels sample the tile's own edge instead of its neighbour, with no seams and
no bleeding. `margin` and `spacing` are the source's gutters (as Tiled names them) and are dropped. Tile pixels are
kept exactly; `regions[row * columns + column]` maps a tile's 0-1 UVs onto it, counted from the top-left tile. The
output keeps the source's columns while both edges fit `maxSize` (an integer up to 4096, under every device's
`maxTextureDimension2D`); a longer grid, such as one row of hundreds of tiles, wraps into the most square layout that
fits, and the regions follow the tiles.
`remapTileUVs(uvs, tiles, grid, source)` moves UVs written for the source grid onto the padded one, given each
vertex's tile index. The UVs are the ones that sample the source as a `Texture`: for an image, bitmap or canvas
(`grid.flipped`, uploaded with flipY) v counts up from the image's bottom row; for raw data it counts data rows.

```ts
import {padTileGrid, remapTileUVs} from 'margoengine/materials/atlas';
const tileset = {data: new Uint8Array(64 * 64 * 4).fill(255), width: 64, height: 64}; // 4 x 4 tiles of 16 pixels
const uvs = new Float32Array([0.25, 0.25, 0.5, 0.25, 0.5, 0.5]), tileOfVertex = new Uint32Array([5, 5, 5]);
const grid = padTileGrid(tileset, {tileWidth: 16, tileHeight: 16, padding: 2});
const padded = remapTileUVs(uvs, tileOfVertex, grid, {width: tileset.width, height: tileset.height});
```

## Node materials

`nodeMaterial(graph, options?)` compiles a small TypeScript object graph into one `MaterialExtension`. Connect nodes by object reference, list at least the output in `graph.nodes`, then assign the result to a primitive or material's extension slot:

```ts
import {nodeMaterial} from 'margoengine/materials';
import type {PBRPrimitive} from 'margoengine/gltf/pbr';

function applyBlueMaterial(primitive: PBRPrimitive) {
  primitive.extension = nodeMaterial({nodes: [{
    type: 'emit',
    color: {type: 'color', value: [0.2, 0.6, 0.9, 1]},
    clearcoat: {
      type: 'clearcoat',
      factor: {type: 'scalar', value: 1},
      roughness: {type: 'scalar', value: 0.05},
    },
  }]});
}
```

`emit.color` enters the existing PBR surface and its lighting; it is not an unlit emission output. Node materials replace the base color, default to metal `0`, roughness `1`, zero emissive, and full occlusion; `metalRough` supplies either or both factors. The existing normal remains unless `emit.normal` supplies a normal map. Color and scalar constants use the extension's separate factors block, while graph textures use its group 3 bindings. Compilation allocates no GPU resources. Views and samplers remain caller-owned.

The supported nodes are a closed set:

| Node | Inputs and result |
| --- | --- |
| `color` | `value: [r, g, b, a]` produces a linear `vec4`. |
| `scalar` | `value: number` produces an `f32`. |
| `texture` | `texture: {view, sampler?}` and optional `texCoord: 0 \| 1` produce a sampled `vec4`; `channel: 0 \| 1 \| 2 \| 3` reads only R, G, B or A as an `f32`. |
| `add`, `mul` | Component-wise arithmetic over `a` and `b`. Scalar inputs broadcast to a vector input. |
| `mix` | Component-wise interpolation of `a` and `b` by `factor`; the factor is scalar or matches the result's width. |
| `normalMap` | Decodes `texture` (a vec4 node) in the existing tangent frame, with optional scalar `scale` and `texCoord`. |
| `metalRough` | Optional `roughness`, `metal`, and packed vec4 `texture` supply roughness G and metal B. |
| `clearcoat` | Optional `factor`, `roughness`, and independent `normal` use the same clearcoat lobe as glTF installation. |
| `transmission` | Optional `factor`, scalar `ior`, and `volume` use the same transmission and volume implementation as glTF installation. |
| `emit` | Required, unique output with `color` and optional `normal`, `metalRough`, `clearcoat`, and `transmission`. |

For lobe inputs, a vec4 factor uses R, roughness and thickness use G, and metal uses B. Scalar inputs use their single value. `volume` accepts `thickness`, `attenuationColor`, and `attenuationDistance`, with the same defaults and restrictions as glTF volume. A texture without a sampler uses the existing nearest, clamped sampling path. Select UV0 or UV1 explicitly for a normal map when its input graph samples that UV set.

An output can reference nested nodes absent from the root list. All listed nodes are validated, including disconnected ones. Reuse an object to share a node. Cycles, multiple or missing outputs, unknown node types, incompatible input types, arbitrary WGSL, and requests for custom vertex attributes throw. The vertex format remains position, normal, tangent, UV, and color. This graph is a TypeScript authoring API; it does not import shader graphs saved by other tools.

`installNodeMaterial(model, graph)` installs one graph on the model and automatically registers a plugin. Graph transmission acquires the same shared opaque-color capture as glTF transmission and sets the affected primitives to the existing blend path:

```ts
import {Engine} from 'margoengine/core';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {installNodeMaterial} from 'margoengine/materials';

const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/hero.glb');
const installation = installNodeMaterial(model, {nodes: [{
  type: 'emit',
  color: {type: 'color', value: [1, 1, 1, 1]},
  transmission: {
    type: 'transmission',
    factor: {type: 'scalar', value: 1},
    ior: {type: 'scalar', value: 1.5},
    volume: {
      thickness: {type: 'scalar', value: 0.1},
      attenuationColor: {type: 'color', value: [0.8, 1, 1, 1]},
      attenuationDistance: 1,
    },
  },
}]});

installation.dispose();
```

The installation restores replaced extensions and blend modes when disposed and releases its capture reference. For direct compilation of a transmissive graph, pass `nodeMaterial(graph, {opaqueColor})`, render the opaque snapshot before drawing, and set the material's `settings[0]` to `2`, as with `transmission()`. A constant zero transmission factor does not acquire a capture; compile a new graph to activate transmission after changing that constant. Screen-space refraction, volume, shadow, and device-restoration limits above apply equally to node materials. A caller needing custom WGSL can write a `MaterialExtension` directly.

## Material classes and live use

Each shading model has a class: a `Material` with its `shading` fixed and its options typed to what that model reads.
`new Material({shading})` keeps working; every class tree-shakes on its own.

| Class | `shading` | Reads |
| --- | --- | --- |
| `UnlitMaterial` | `basic` | colour, maps, emissive; no lighting |
| `LambertMaterial` | `lambert` | diffuse lighting only |
| `PhongMaterial` | `phong` | Lambert plus `specular` and `shininess` |
| `PbrMaterial` | `standard` | metallic-roughness, maps and the physical options |
| `NormalMaterial` | `normal` | view-space normals as colour |
| `MatcapMaterial` | `matcap` | the `matcap` texture |
| `DepthMaterial`, `DistanceMaterial` | `depth`, `distance` | packed depth or distance (below) |
| `ShadowCatcherMaterial` | `lambert` (its own output) | `color`, `opacity`: only the shadows it receives (below) |

`PbrMaterial` shares its name with core's colour-only `PbrMaterial` and takes every core option (`color`,
`roughness`, `metalness`, `doubleSided`) with the same meaning. Its defaults are a textured material's (white,
roughness 1, metalness 0, front side), so a `map` shows its own colours; core's placeholder defaults (indigo,
double-sided) are only core's.

Everything is live on a `createMesh` mesh, from the next frame:

```ts
import {boxGeometry} from 'margoengine/geometry';
import {PbrMaterial, PhongMaterial, createMesh, loadTexture} from 'margoengine/materials';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);

const tiles = await loadTexture('/tiles.png', {magFilter: 'nearest'});
const paint = new PhongMaterial({color: 0x84d6bd, map: tiles});
const mesh = createMesh(engine, boxGeometry(1, 1, 1), paint);
paint.color.set('#ff8800');       // or paint.color = 0xff8800; strings and numbers are sRGB, arrays linear
paint.blending = 'additive';      // render state picks the matching pipeline
paint.wireframe = true;
mesh.material = new PbrMaterial({map: tiles}); // swap
mesh.renderOrder = 2;
tiles.magFilter = 'linear';       // sampler options: next frame
const copy = paint.clone();
paint.dispose();
```

- `mesh.material = other` swaps a single-material mesh; a grouped mesh takes an array of the same length (reading it
  gives a frozen snapshot). The model, geometry, transform, render order, skin and every shadows, clustered, fog,
  IBL, SSAO, OIT and selection registration stay; transparent sorting and picking follow the new material. Each
  material's per-engine uniforms are retained while a mesh uses it and released with its last use.
- `color`, `emissive` and `specular` are the live linear arrays meshes read (element writes work); `set(input)` and
  assignment take `'#rrggbb'`, `'#rgb'`, `0xrrggbb` (sRGB) or linear `[r, g, b]` (keeps opacity) / `[r, g, b, a]`.
  Every colour option, including the physical ones, takes numbers.
- Render state is live: `blending`, `blendSpace`, `depthWrite`, `depthTest`, `colorWrite`, `polygonOffset*`, the
  stencil options and `wireframe`. Returning to the defaults reuses the original pipeline; a `stencilRef` change alone
  keeps its pipeline.
- `blendSpace` (default `'display'`) sets where a transparent material mixes with what is behind it on a
  display-encoded canvas. `'display'` blends the stored sRGB values, as most WebGL engines do: 50% red over black reads 94 of
  255. `'linear'` mixes in linear light and reads 137, the physically right value, at the cost of a pass break and a
  full-target copy before each such mesh (the native glass snapshot); its instances do not blend over one another. It
  takes effect from the frame after a mesh first draws with it. On an HDR target (Bloom, tonemapping) every blend is
  linear already. Added to an `OIT` pass (`@margoengine/oit`) such a mesh stays order-independent and its pixels
  composite in linear light there (KB3148d); `ExactOIT`, `MomentOIT`, `PeelOIT` and `PreciseOIT` take it the same way
  (KB3148e).

```ts
import {Engine} from 'margoengine/core';
import {boxGeometry} from 'margoengine/geometry';
import {UnlitMaterial, createMesh} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);

const smoke = new UnlitMaterial({color: [0.5, 0, 0], opacity: 0.5, transparent: true, blendSpace: 'linear'});
createMesh(engine, boxGeometry(1, 1, 1), smoke);
smoke.blendSpace = 'display'; // live: back to the default blend next frame
```
- `clone()` makes an independent material of the same class sharing only textures; `copy(source)` writes a
  same-shading source's values into this one in place; `dispose()` frees what no live mesh uses, after which
  `createMesh` and `mesh.material =` refuse it (MargoError `disposed`). Textures stay the caller's.
- `Texture` options are live too: `magFilter`, `minFilter`, `wrapS`, `wrapT` and `anisotropy` rebuild the sampler on
  next use; `flipY`, `colorSpace` and `mipmaps` apply on the next `update()`, which then uploads the whole source.
- Physical options and maps enable on demand (below); `mesh.renderOrder` is live.

## Meshes with two UV sets and material groups

`createMesh(engine, geometry, material)` draws CPU geometry through glTF PBR's PBR renderer. `MeshGeometry` accepts
`positions`, `normals`, optional `indices`, `uvs` (UV0), `uvs1` (UV1), `tangents` and RGB/RGBA `colors`. Colours are floats 0 to 1, or a
`Uint8Array` or `Uint16Array` normalised over its full range, as glTF's `COLOR_0`. Both UV arrays contain two finite
values per vertex. UV0 defaults to zero; omitted UV1 copies UV0. The vertex layout remains 80 bytes. `attributes`
names any further per-vertex values (`{heat: {data, type: 'f32'}}`), which a node material reads with
`attribute('heat', 'f32')` (`@margoengine/shader`, "Custom vertex attributes").

```ts
import {Material, createMesh, loadTexture} from 'margoengine/materials';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);

const surface = new Material({aoMap: await loadTexture('/occlusion.png')});
surface.setUVTransform({texCoord: 1}, 'aoMap');
const mesh = createMesh(engine, {
  positions: [-1,-1,0, 1,-1,0, 1,1,0, -1,1,0],
  normals: [0,0,1, 0,0,1, 0,0,1, 0,0,1],
  uvs: [0,0, 1,0, 1,1, 0,1],
  uvs1: [0.25,0.25, 0.75,0.25, 0.75,0.75, 0.25,0.75],
  indices: [0,1,2, 0,2,3],
  groups: [
    {start: 0, count: 3, materialIndex: 0},
    {start: 3, count: 3, materialIndex: 1},
  ],
}, [surface, new Material({color: '#4488ff'})]);
mesh.root.setPosition([0, 1, 0]);
```

`setUVTransform(transform, slot?)` selects UV0 or UV1 with `texCoord` as well as offset, scale and rotation. Without a
slot it updates every map except `matcap`, including maps assigned later; `null` restores UV0 and the identity transform. Updates take effect next frame.
Normal maps selected from UV1 or transformed UVs derive their tangent frame from those coordinates. Without `tangents`
the derived frame assumes a bottom-left UV origin: a normal map's +Y (green) points toward increasing v, up a `flipY`
image, as it does with tangents whose bitangent `cross(normal, tangent) * w` runs along increasing v. glTF assets keep
glTF's convention (decreasing v, texture origin at the image's top-left). An extension assigned to a materials mesh's
`primitives[i].extension` follows the mesh: a `clearcoat()` normal texture, a `materialLobes()` anisotropy direction
and a `nodeMaterial()` / `installNodeMaterial()` normalMap take that bottom-left orientation there (upload their views with
`flipY`, as `Texture` does) and glTF's on a loaded glTF model.

A material array requires at least one group. Each group has a nonnegative integer `materialIndex` into that array,
and triangle-aligned `start` and positive `count` in index units, or vertex units without indices. Ranges must fit and
must not overlap; gaps are omitted. A single material keeps drawing the whole geometry and ignores groups.
`mesh.material` is that single material, or a frozen snapshot of the supplied array; the materials themselves stay
live, and assigning swaps them (see above).

Groups become primitives of one `PBRModel`, share packed vertices and GPU vertex buffers, and move with one root.
`createInstancedMesh(engine, geometry, materials, capacity)` uses the same groups and shares one live `instances`
object across every primitive. Opaque groups draw before blended groups across the materials queue; transparent
ordering still uses the model's node distance, not individual triangles. Group bounds conservatively include all vertices.
Picking either group returns the shared mesh node. The existing shadows, lighting, SSAO and exporter adapters accept
the model; shadows follow `map` and `alphaMap` cut-outs under `alphaTest`. Picking, contact shadows and TAA velocity follow
`displacementMap` and `clippingPlanes` too: a click through a clipped part misses. `clipShadows: false` leaves shadows whole
and still clips picking and TAA, which follow the surface. Export preserves group materials and UV1.

Packing is cached by geometry identity: finish editing attributes before the first call to `packGeometry` or mesh
creation, and use a new geometry object for changed attributes, or edit a live mesh with `setGeometry`.

`mesh.setGeometry(geometry)` repacks the edited (or a new) geometry into the same mesh: materials, transform, render
order and shadow, clustered, SSAO and selection registrations stay. GPU buffers are rewritten while the data fits
and reallocated at twice their size when it outgrows them, so repeated edits stop allocating. Group ranges may move
and resize; their number and material slots must stay (create a new mesh to change them). For a same-sized edit,
`mesh.setGeometry(geometry, {start, count})` repacks and uploads only those vertices (indices and groups are not
read), for example a tile's four UVs each frame. Raycasts, `worldTriangles`, stage bounds and exports see the new
data at once. An edited mesh casts shadows as a dynamic caster from then on, and static same-material batches of
its groups are retired.

```ts
// Two quads side by side, in typed arrays so a part of them can change.
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0]);
const normals = new Float32Array(Array.from({length: 8}, () => [0, 0, 1]).flat());
const uvs = new Float32Array(16), indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
const geometry = {positions, normals, uvs, indices};
const tiles = new Material({map: await loadTexture('/tiles.png')});
const tiled = createMesh(engine, geometry, tiles);
geometry.uvs.set([0.5, 0, 0.75, 0, 0.75, 0.25, 0.5, 0.25], 8); // vertices 4-7
tiled.setGeometry(geometry, {start: 4, count: 4}); // uploads 320 bytes
tiled.setGeometry({positions: positions.slice(0, 12), normals: normals.slice(0, 12), uvs: uvs.slice(0, 8), indices: [0, 1, 2, 0, 2, 3]}); // resize
```

`mesh.dispose()` releases model resources; textures
remain caller-owned. Device restoration rebuilds the model and texture bindings. Constructed material shading cannot
be copied to another GPU device without rebuilding its material resources. Core and the stage facade are unchanged.

## Many meshes and instances

Meshes made with `createMesh` that share a material and a geometry object draw together: each frame the queue draws
all of them in one render pass, derives the material's shader and pipeline once, and draws the opaque ones as one
instanced draw whose rows are the meshes' world matrices (a moved mesh uploads its own 96-byte row; a camera move
uploads 192 bytes). Nothing changes in how you create, move, hide, swap or dispose them, and each mesh stays its own
object for picking, shadows and export. A mesh with a material extension, transmission, wireframe or instances of its
own draws on its own. Opaque meshes may draw in another order than they were created (as other engines sort opaque
draws by material); transparent ones keep their back-to-front order.

### Blob and planar shadows (`@margoengine/materials/fake-shadows`)

Cheap ground shadows with no shadow map. `createBlobShadow(engine, { radius, opacity })` is a soft round disc (opaque in
the middle, clear at the rim) you move under the caster. `createPlanarShadow(engine, geometry, { plane, light })` is a
`ShadowMesh`: the caster's geometry flattened onto a plane as seen from a directional or point light, drawn as a
translucent flat colour without depth writes; `update(world, light?)` re-projects it on the CPU when the caster moves.
`planarShadowMatrix` and `projectGeometry` are the maths on their own. Both are checked in drawn pixels on WebGPU and
the WebGL2 layer (`test/features-browser.mjs fakeShadows`): the blob's alpha along each spoke and the planar footprint.

```ts
import { Engine } from 'margoengine/core';
import { boxGeometry } from 'margoengine/geometry';
import { createBlobShadow, createPlanarShadow } from '@margoengine/materials/fake-shadows';

const engine = await Engine.create(document.querySelector('canvas')!);

const blob = createBlobShadow(engine, { radius: 0.6, opacity: 0.45 });
blob.root.setPosition([0, 0.01, 0]);

const shadow = createPlanarShadow(engine, boxGeometry(1, 1, 1), {
  plane: { normal: [0, 1, 0] },
  light: { direction: [2, 5, 1] },
});
// The caster's world matrix (column major), here a box lifted 0.5 m; call update each frame the caster moves.
shadow.update(new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]));
```

### UV transform centre

`uvTransform` (and `setUVTransform`) take an optional `center`, the UV point that rotation and scale turn around, the
texture centre pivot of DCC tools and web engines (default [0, 0]). It folds into the offset, so the mapping is still a plain
`KHR_texture_transform` and `exportModel` writes it unchanged.

```ts
import { Material } from '@margoengine/materials';

// Spin a map a quarter turn about the middle of the image.
const spun = new Material({ uvTransform: { rotation: Math.PI / 2, center: [0.5, 0.5] } });
spun.setUVTransform({ rotation: 0.3, scale: [2, 2], center: [0.5, 0.5] }, 'map');
```

### Texture download caps

`loadTexture(url, { maxBytes, maxPixels })` raises or lowers the two caps: 64 MiB downloaded (default
67,108,864) and 16,777,216 decoded pixels (4096 x 4096). Each takes a positive integer, else a RangeError. `maxBytes`
also works on `loadKTX2Texture`; `loadCubeTexture` takes both, with `maxBytes` one budget shared by its six faces. The
device's own texture size limit still applies at upload.

```ts
import { loadTexture } from '@margoengine/materials';

const photo = await loadTexture('/scan-8k.jpg', { maxPixels: 8192 * 4096, maxBytes: 128 * 1024 * 1024 });
photo.dispose();
```

### Sort modes

`setMaterialSortModes(engine, { opaque, transparent })` picks how an engine's material meshes are ordered.
Each phase takes `'manual'` (`mesh.renderOrder` alone), `'front-to-back'` or `'back-to-front'` (by
`renderOrder`, then squared distance from the camera to the mesh origin). Defaults: opaque `'manual'`, transparent
`'back-to-front'`. It is live, per engine and not per layer mask.

```ts
import { Engine } from 'margoengine/core';
import { setMaterialSortModes } from '@margoengine/materials';

const engine = await Engine.create(document.querySelector('canvas')!);
setMaterialSortModes(engine, { opaque: 'front-to-back' }); // less overdraw on pixel-heavy scenes
```

For many copies under one node, `createInstancedMesh` keeps them in one `instances` object; `setMatrices` writes many
rows at once:

```ts
import { Engine } from 'margoengine/core';
import { Material, createInstancedMesh } from 'margoengine/materials';
import { boxGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const boxes = createInstancedMesh(engine, boxGeometry(1, 1, 1), new Material({ color: '#4080c0' }), 1000);
const matrices = new Float32Array(1000 * 16);
for (let i = 0; i < 1000; i++) matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 40) * 2, 0, Math.floor(i / 40) * 2, 1], i * 16);
boxes.instances.setMatrices(0, matrices);
```

## Rain, puddles and snow on Material surfaces

A mesh from `createMesh` (and so `createInstancedMesh` and the batched meshes) takes the surface hooks of its scene by
itself: `Puddles`, `Snow` and `PrecipitationCover` of `margoengine/weather` darken it, pool water on it, ring the water
with rain and lay snow on it, lift included, as they do core meshes, from its next draw. Each of those plugins offers a
gltf/pbr lighting effect, `materialSurface`, that edits the surface (colour, roughness, metalness and normal, with the
world position) after every map and feature the material read and before lighting; the mesh joins the effects of the
scene's `weather-puddles`, `weather-snow` and `weather-cover` plugins (`materialSurfaceHooks`) in their order and leaves
them when they go. Only a mesh with a lit material (standard, Lambert, Phong or toon shading) joins; `sceneSurfaces`
(default `true`, live) set to `false` keeps one dry. Any plugin under those names with a `materialSurface`
(`MaterialSurfaceHook`) joins the same way. A mesh one of those effects `skips` (one given to a `GLTFWeather`, which
then weathers it alone) joins none of them until it is no longer skipped.

```ts
import { Engine } from 'margoengine/core';
import { Material, createMesh } from 'margoengine/materials';
import { boxGeometry } from 'margoengine/geometry';
import { Puddles } from 'margoengine/weather/puddles';

const engine = await Engine.create(document.querySelector('canvas')!);
const platform = createMesh(engine, boxGeometry(12, 0.3, 4), new Material({ color: '#5a5650', roughness: 0.78 }));
const kiosk = createMesh(engine, boxGeometry(1, 2, 1), new Material({ color: '#8a3a2a', roughness: 0.6 }));
kiosk.sceneSurfaces = false; // under the station roof: stays dry
Puddles.attach(engine, { wetness: 0.9, rain: 0.5, coverage: 0.3 }); // the platform darkens and holds water
console.log(platform.sceneSurfaces); // true
```

## Animated tiles

A tile animation (Crocotile 3D's per-tileset UV animation) is a looping list of frames, each with a duration in
seconds and the four corner UVs of its tile. `tileAnimationFrame(animation, time, start?)` returns the frame shown at
`time`, deterministic and looping in both directions; a time on a boundary shows the next frame. `start` is a frame
(`{frame: 2}`) or an offset in seconds (`{seconds: 0.4}`, a tile's custom start time). Durations must be finite and
greater than zero.

`tileAnimator(mesh, geometry, tiles)` plays them on a `createMesh` mesh whose tiles are four consecutive vertices:
each call writes the changed tiles' corner UVs into `geometry.uvs` and uploads only those vertices, one range per run
of neighbouring tiles. Tiles whose frame did not change upload nothing. Reading the animation file format is the
application's job.

```ts
import {UnlitMaterial, createMesh, loadTexture, tileAnimator} from 'margoengine/materials';
import {Engine} from 'margoengine/core';
import {Texture} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);

const water = {frames: [
  {duration: 0.2, uvs: [0, 0, 0.25, 0, 0.25, 0.25, 0, 0.25]},
  {duration: 0.2, uvs: [0.25, 0, 0.5, 0, 0.5, 0.25, 0.25, 0.25]},
]};
const tileset = new UnlitMaterial({map: await loadTexture('/tiles.png')});
const geometry = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0],
  normals: Array.from({length: 8}, () => [0, 0, 1]).flat(),
  uvs: new Array<number>(16).fill(0),
  indices: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
};
const mesh = createMesh(engine, geometry, tileset); // geometry.uvs is a number[] or Float32Array
const play = tileAnimator(mesh, geometry, [{vertex: 0, animation: water}, {vertex: 4, animation: water, start: {frame: 1}}]);
engine.onFrame(() => play(performance.now() / 1000));
```

## Painting textures

`texture.update()` re-uploads the whole source (canvas, ImageData, ImageBitmap, VideoFrame or raw
`{data, width, height}`) on next use. `texture.update({x, y, width, height})` uploads only that rectangle of the
current source, in its top-left pixel coordinates, to the rows the full upload would use: `flipY` (default true)
flips external sources, while raw data and ImageData rows are never flipped, exactly as in the full upload. The
colour space and texture are unchanged. Rectangles updated between two frames upload as their bounding rectangle.
A browser that refuses a video or `VideoFrame` as an upload source (Firefox) gets each frame through a canvas instead, with
the same pixels and one extra draw per upload; nothing in your code changes.
Without mipmaps nothing else runs; with mipmaps the whole chain regenerates on the GPU (one draw per level).

```ts
const canvas = new OffscreenCanvas(1024, 1024);
const atlas = new Texture(canvas, {magFilter: 'nearest', mipmaps: false});
canvas.getContext('2d')!.fillRect(32, 48, 16, 16); // a brush stroke
atlas.update({x: 32, y: 48, width: 16, height: 16}); // uploads 16x16 pixels
```

Raw RGBA8 pixels may be any size the GPU holds. `new Texture({data, width, height})` checks only that width and
height are whole numbers of 1 or more and that `data` holds `width * height * 4` bytes, and each refusal names its own
cause and numbers. The size is checked at upload against the device's own `maxTextureDimension2D` (8,192 per side on
a default WebGPU device, more where the adapter allows it), and that `RangeError` names the size and the limit.
`loadTexture(url)` still refuses images that decode to more than 4096 x 4096 pixels, a guard against small files that
expand to gigabytes.

```ts
const photo = new Texture({data: new Uint8Array(6000 * 3375 * 4), width: 6000, height: 3375}, {mipmaps: false});
console.log(photo.width, photo.height); // 6000 3375: fits an 8,192 device
```

## Front, back and double sides

`new Material({side: 'back'})` draws only the triangle's back side. `side` accepts `front` (default), `back` or
`double` and stays live, including shared materials, groups and instances. Explicit `side` wins over the legacy
`doubleSided` constructor option. Reading `doubleSided` is true only for `double`; assigning it selects `double`
or `front`. Mirrored transforms preserve the triangle's local front side. Normals on visible back faces follow
the same orientation as double-sided rendering, including normal maps and diagnostic shading.

GPU picking and CPU BVH queries follow the same side. Shadow casting retains the existing two-sided caster
policy. Export bakes back-only triangles by reversing their winding and normals because glTF has no back-side
material flag. Core materials keep their existing API.

## Wireframe

`new Material({wireframe: true})` draws triangle edges with native WebGPU lines. `wireframe` defaults to `false`
and is live. Geometry groups and instanced meshes use each group's material setting.
Edges include triangulation diagonals; an edge two triangles of a group share is drawn once. Wide-line thickness
controls are not provided.

Wireframe alone keeps the existing render-state and transparency paths. The original triangle geometry remains
available to picking and glTF export. `material.wireframe` (and, on a materials mesh, `primitive.material.wireframe`,
which writes the material) changes subsequent draws without replacing the source triangle data.
Beauty, auxiliary and shadow passes use the same edges, including deformed vertices. Lines ignore triangle
face culling and polygon offset. Directional casters explicitly registered with `{static: true}` keep their
manual update policy: call `Shadows.invalidate()` after changing the native flag.

## Stencil portals: optional /portal

`Portals` turns the stencil state of the next section into one call per window. `portals.add({mask, contents})` pairs mask meshes
(the window's shape) with content meshes that draw only inside it; each portal gets its own stencil reference, so
several windows show different contents side by side. The mask draws no colour and writes its reference where it is
visible (after the opaque meshes of render order 0, so whatever stands in front of the window keeps it covered); the
contents draw after the mask and test that reference. `inverse: true` (live as `portal.inverse`) draws the contents
only outside the window instead.

`scene` makes a window onto another scene (`engine.createScene()`): `portals.render(delta)` draws that scene with the
same camera (or the portal's `camera`) into a picture at the canvas size, and the mask's surface shows it, so the
window is depth-tested like any surface. Call `portals.render` in place of `engine.render` while such a portal exists.

| Option | Default | Meaning |
| --- | --- | --- |
| `Portals` `first`, `last` | 1, 255 | The stencil references handed out; when all are in use `add` throws a coded `state` error |
| `mask` | required | One material mesh (`createMesh`) or several |
| `contents` | none | Meshes drawn only inside (or outside) the mask; not with `scene` |
| `inverse` | false | Contents draw only outside the mask |
| `scene` | none | Another scene seen through the mask, drawn by `portals.render` |
| `camera` | the `render` camera | Camera for `scene` |

The portal edits its meshes' materials and render order and puts them back on `portal.remove()` (or `using`), so
give each portal mesh its own Material: a material shared between portal meshes, or already in another portal, is
refused with a coded `state` error. `Portals` attaches a `StencilBuffer` when the scene has none and disposes it with
itself. A second-scene picture uses one canvas-sized texture per portal and replaces the mask's material while the
portal lives.

```ts
import {Engine, box, PbrMaterial} from '@margoengine/core';
import {Material, createMesh} from '@margoengine/materials';
import {Portals} from '@margoengine/materials/portal';
import {planeGeometry} from '@margoengine/geometry';
const canvas = document.body.appendChild(document.createElement('canvas'));
canvas.width = 320; canvas.height = 240;
const engine = await Engine.create(canvas, {backend: 'webgpu', camera: {position: [0, 0, 5], target: [0, 0, 0]}});
const window1 = createMesh(engine, planeGeometry(1, 1), new Material());
window1.root.setPosition([-1, 0, 0]);
const window2 = createMesh(engine, planeGeometry(1, 1), new Material());
window2.root.setPosition([1, 0, 0]);
const red = createMesh(engine, planeGeometry(8, 6), new Material({color: '#ff0000'}));
red.root.setPosition([0, 0, -1]);
using portals = Portals.attach(engine);
const left = portals.add({mask: window1, contents: [red]});
console.log(left.ref); // 1
// A window onto another scene.
const other = engine.createScene('other');
other.background = '#3366cc';
other.createMesh().setGeometry(box()).setMaterial(new PbrMaterial({color: '#ffcc00'}));
portals.add({mask: window2, scene: other});
portals.render(1 / 60);
left.inverse = true; // red everywhere except inside the left window
portals.render(1 / 60);
```

Sources: the WebGPU specification's depth-stencil state, https://www.w3.org/TR/webgpu/#depth-stencil-state (compare
functions and stencil operations); M. J. Kilgard, "Improving Shadows and Reflections via the Stencil Buffer", NVIDIA,
1999 (masking a region with a reference value, then drawing only where it matches); D. Luebke and C. Georges,
"Portals and Mirrors: Simple, Fast Evaluation of Potentially Visible Sets", I3D 1995,
https://doi.org/10.1145/199404.199422 (a portal as a screen region through which another cell is drawn).

`npm run test:gpu:portal --workspace @margoengine/materials` checks two windows with their own contents, inverse,
the reference limit, the shared-material refusal, restoring on remove, a second-scene window against that scene drawn
alone, resize, device restore and disposal; add `-- --compat` for the WebGL2 compatibility layer.

## Solid caps on clipped meshes: optional /clip-caps

A clipping plane cuts a closed mesh open and shows its hollow inside. `ClipCaps` fills the cut: `caps.add({mesh,
geometry, plane})` adds `plane` to the mesh's material and draws a cap material (steel by default) exactly over the
cross-section, so a cut-away hull shows solid plate at the cut. It works by counting with the stencil buffer
(McReynolds and Blythe 2005): a hidden copy of the mesh, cut by the same plane, flips one stencil bit for each of its
front and back faces with the depth test off, so a pixel whose ray meets the plane inside the solid ends odd; a square
on the plane then draws the cap where the bit is set, depth-tested against the scene, and a third pass clears the bit.
Every cap shares the one bit, so any number of caps can be live. Without a `mesh`, `geometry` and `parent` cap a solid
that is not drawn itself (a flooded compartment's water, `@margoengine/water/compartment-water`).

| Option | Default | Meaning |
| --- | --- | --- |
| `ClipCaps` `bit` | 128 | The stencil bit the caps count with; keep it apart from `Portals` references |
| `ClipCaps` `order` | 2000 | First render order; each cap takes three, after the scene's opaque meshes |
| `mesh` | none | The solid (`createMesh`); its material gets `plane` and `clip` while the cap lives |
| `geometry` | required | The solid's closed, consistently wound geometry; an open one is refused with a coded `state` error |
| `parent` | `mesh.root` | The node the geometry moves with |
| `plane` | required | World plane `[a, b, c, d]`; `a x + b y + c z + d < 0` is cut away; live as `cap.plane` |
| `clip` | none | Up to 7 more planes cutting the solid and its cap; live as `cap.clip` |
| `material` | steel `#8b8e91`, metalness 1, roughness 0.42 | The cap's look; its stencil state, side and planes are restored on `remove` |
| `extent` | camera `far` | Half the side of the cap square |

`checkClosed(geometry)` throws the same coded error `add` throws for an open mesh, and `sectionArea(geometry, plane,
matrix?)` returns the cut's area in square metres (holes negative), the area the cap covers.

```ts
import {Engine} from 'margoengine/core';
import {Material, createMesh} from 'margoengine/materials';
import {ClipCaps, sectionArea} from 'margoengine/materials/clip-caps';
import {boxGeometry} from 'margoengine/geometry';
const canvas = document.body.appendChild(document.createElement('canvas'));
const engine = await Engine.create(canvas, {camera: {position: [3, 1, 2], target: [0, 0, 0]}});
const geometry = boxGeometry(2, 1.2, 0.8);
const hull = createMesh(engine, geometry, new Material({color: '#7a2a22'}));
using caps = ClipCaps.attach(engine);
const cap = caps.add({mesh: hull, geometry, plane: [-1, 0, 0, 0.4]}); // cut away x > 0.4, steel at the cut
console.log(sectionArea(geometry, cap.plane)); // 0.96 m², the cap's area
cap.plane = [-1, 0, 0, 0]; // live: move the cut
```

The count is exact while the camera stands outside the cut solid (on the side the plane cuts away, as for any
cut-away view); from inside the solid the parity flips. The cap is a square on the plane under the camera, `extent`
on a side, so a plane seen edge-on draws nothing. Beauty pass only: the stencil count does not run in G-buffer,
picking or shadow passes, so the cap casts no shadow of its own. Sources: T. McReynolds and D. Blythe, Advanced
Graphics Programming Using OpenGL, Morgan Kaufmann, 2005 (capping clipped solids with the stencil buffer); the WebGPU
specification's depth-stencil state, https://www.w3.org/TR/webgpu/#depth-stencil-state (`invert` under a write mask).

`node packages/materials/test/clip-caps.browser.mjs` checks on WebGPU that the cap of a cut box covers exactly its
cross-section (no cap pixel more than 1.5 px outside it, none missing more than 1.5 px inside, the count within the
edge pixels of the area), follows a moved plane, shares its bit with a second cap, refuses an open mesh and restores
everything on `remove`; `test/clip-caps.test.js` checks `checkClosed` and `sectionArea` in Node.

## Rooms behind windows: optional /interior-mapping

`new WgslMaterial(interiorMapping(options))` makes a window material with a room behind the glass, traced in the
fragment shader, so a facade shows depth and parallax with no geometry behind its windows (van Dongen's interior mapping). Rooms are the
cells of a grid along each upright facade: `width` apart (or `[along x, along z]`), on the storeys of `floors` (or every
`height`), `depth` deep, counted from `origin` and turned with the building's `yaw`. `facadeRooms(building)` reads that
grid from a `generateBuilding` result, one room to a bay and storey: give the material to its `glass` part and build it
with `interior: 'none'`. The surface is dark glossy glass, so the sun and environment reflect in it.

| Option | Default | Meaning |
| --- | --- | --- |
| `origin`, `yaw` | `[0, 0, 0]`, 0 | Where rooms are counted from, and the building's turn |
| `width`, `height`, `floors`, `depth` | 3, 2.8, none, 4 | The room grid, metres; `floors` holds 2 to 33 levels |
| `wallColor`, `floorColor`, `ceilingColor` | warm white, brown, white | Linear colours of plain rooms |
| `variation`, `seed` | 0.5, 0 | How far rooms differ, and which get which look |
| `daylight`, `lit`, `lamp`, `lampColor` | 0.35, 0.15, 1.4, `[1, 0.78, 0.52]` | Light in the rooms, the share with a lamp on; live |
| `furniture`, `curtains`, `blinds` | 0.7, 0.35, 0.2 | Shares of rooms furnished and windows dressed; live |
| `tint` | `[0.9, 0.95, 0.93]` | The glass's tint on what comes through |
| `map`, `tiles`, `backWall` | none, `[1, 1]`, 0.5 | Pictured rooms, below |

`map` replaces the plain rooms with pictures. A cube texture (`CubeTexture`) is one room seen from the middle of its
box, the window toward +Z. A 2D texture is an atlas of `tiles` rooms, each drawn in one-point perspective with the back
wall filling the middle `backWall` share of its tile. Either way each cell takes a room, sometimes mirrored.
`traceRoom(point, normal, direction, grid)` is the shader's trace on the CPU, for picking a room.
`interiorMapping` returns the material's options and the entry imports no material code, so `facadeRooms` and
`traceRoom` load neither the materials package nor glTF.
`@margoengine/materials/settings` has the live rows (`interior.*`, `interiorOptionsFromSettings`, `applyInteriorSettings`).

```ts
import {Engine} from '@margoengine/core';
import {Material, WgslMaterial, createMesh} from '@margoengine/materials';
import {facadeRooms, interiorMapping, traceRoom} from '@margoengine/materials/interior-mapping';
import {generateBuilding} from '@margoengine/procedural/building-rules';
const canvas = document.body.appendChild(document.createElement('canvas'));
canvas.width = 640; canvas.height = 360;
const engine = await Engine.create(canvas, {camera: {position: [16, 7, 30], target: [0, 5, 8]}});
const building = generateBuilding({style: 'western-1910-brick', interior: 'none'});
const windows = new WgslMaterial(interiorMapping({...facadeRooms(building), lit: 0.3}));
for (const [name, geometry] of Object.entries(building.parts)) {
  const look = building.palette[name as keyof typeof building.palette];
  createMesh(engine, geometry, name === 'glass' ? windows : new Material({color: [...look.color, 1], roughness: look.roughness}));
}
windows.uniforms.daylight = 0.05; // evening: the lamps carry the rooms
engine.render();
const room = traceRoom([0, 5, 12.2], [0, 0, 1], [0, -0.3, -1], facadeRooms(building));
console.log(room?.face, room?.cell);
```

Limits: walls must stand upright (level surfaces are left as they are), rooms are boxes on one grid a facade (a bay
window or a dormer looks into its wall's rooms), one furniture plane a room, and a room's light neither casts shadows
nor lights the street.

Sources: J. van Dongen, "Interior Mapping: A New Technique for Rendering Realistic Buildings", Computer Graphics
International 2008, https://joostdevblog.blogspot.com/2018/09/interior-mapping-real-rooms-without.html; T. Kay and
J. Kajiya, "Ray Tracing Complex Scenes", SIGGRAPH 1986, https://doi.org/10.1145/15886.15916; S. Lagarde and
A. Zanuttini, "Local Image-based Lighting with Parallax-corrected Cubemaps", SIGGRAPH 2012 Talks,
https://doi.org/10.1145/2343045.2343094; M. Jarzynski and M. Olano, "Hash Functions for GPU Rendering", JCGT 9(3),
2020, https://jcgt.org/published/0009/03/02/; C. Schlick, "An Inexpensive BRDF Model for Physically-based Rendering",
Computer Graphics Forum 13(3), 1994, https://doi.org/10.1111/1467-8659.1330233.

`npm run test:gpu:interior-mapping --workspace @margoengine/materials` checks, on WebGPU and the WebGL2 compatibility
layer, that each sampled pixel shows the face the CPU trace gives for plain, cube and atlas rooms from two views.

## Polygon offset and stencil

`polygonOffset`, `polygonOffsetFactor`, `polygonOffsetUnits` and `polygonOffsetClamp` are live.
Positive factors and units push polygons away from the camera; negative values pull them forward. Signs are
converted for reverse-Z. Units must be integers within ±2147483647; factor and clamp must be finite as float32.
Clamp defaults to zero (unclamped). Points and lines ignore polygon offset.

Enable `stencilWrite` to apply stencil comparison and operations. `stencilFunc` defaults to `always`;
`stencilFail`, `stencilZFail` and `stencilZPass` default to `keep`. These use WebGPU comparison/operation names.
`stencilRef` defaults to zero; `stencilReadMask` and `stencilWriteMask` default to `0xff`. Masks and references
accept unsigned 32-bit integers; the attachment's eight stencil bits determine the effective value.
Use `stencilWriteMask: 0` for comparison without changing stencil. These properties are live; a `stencilRef` change
alone keeps its pipeline (the reference is set per draw).

```ts
import {LambertMaterial, Material, StencilBuffer, createMesh} from 'margoengine/materials';
import {planeGeometry} from 'margoengine/geometry';
import {Engine} from 'margoengine/core';
import {loadTexture} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);

StencilBuffer.attach(engine);
const mask = new Material({
  colorWrite: false, depthWrite: false, depthTest: false,
  stencilWrite: true, stencilRef: 1, stencilZPass: 'replace',
});
const clipped = new Material({
  color: '#4488ff', stencilWrite: true, stencilRef: 1,
  stencilFunc: 'equal', stencilWriteMask: 0,
});
createMesh(engine, planeGeometry(1, 1), mask, {renderOrder: -1});
createMesh(engine, planeGeometry(2, 2), clipped);
```

`colorWrite: false` suppresses color while retaining depth/stencil processing. `StencilBuffer` borrows a scene
stencil attachment or provides portable `depth24plus-stencil8` at the current size and 1x/4x sampling. Resources
are reused and handle resize, device restoration and disposal. The main scene clears stencil to zero each frame.
Stencil belongs to its attachment: captures and MSAA resolves copy depth, so masks do not cross target boundaries.
Explicit XR, probe and other offscreen renderers must provide their own stencil attachment; incompatible targets throw.

These controls affect beauty draws. G-buffer, ambient, occlusion/capture replays, picking and shadows retain their
existing behavior and do not reproduce stencil masks or polygon bias. Custom state uses the sorted beauty path,
including native transmission's two-pass tint fallback, instead of OIT or screen-space transmission hooks; `OIT` with
`blending` takes a state that holds an additive or multiply blend and nothing else. The tint
tests stencil without writing; the lit draw performs each operation once. Exporters retain underlying materials and
geometry because glTF has no corresponding stencil or polygon-offset state.

On a materials mesh `primitive.material.renderState` reads the state the material's options make; a value set there wins for
that primitive and `undefined` gives the material's back, both on the next frame. Native `primitive.material.renderState`
accepts WebGPU `depthBias`, `depthBiasSlopeScale`, `depthBiasClamp`,
`stencilFront`, `stencilBack`, `stencilReadMask`, `stencilWriteMask`, `stencilReference` and `colorWrite`.
Native bias keeps WebGPU's sign by default. `depthBiasMode: 'away'` interprets positive bias as away from the camera
on both the main reverse-Z renderer and forward-Z offscreen renderers; constructed materials use this mode.
Native stencil faces follow raster winding, including mirrored transforms.
The reference stays live per draw, resets to zero for draws without one, and reuses the pipeline.

### Dual-source transmission blending

A `transmission` material drawn without a transmission pass (a linear HDR target, such as one under `Tonemap` or
`Bloom`, where native glass does not take it) tints what is behind it: the target is multiplied by the tint, then the
lit surface adds. With WebGPU's `dual-source-blending` feature that is one draw: the fragment writes the lit colour and
the tint as the two blend sources of location 0 (`@blend_src(0)` and `@blend_src(1)`), blended as colour `one` plus
`src1` times what is behind. `transmissionBlend` picks the route, live:

- `'auto'` (default): one draw where the engine was created with `features: ['dual-source-blending']` and the
  adapter has it, two draws elsewhere.
- `'two-draw'`: always the tint draw, then the lit draw.
- `'dual-source'`: one draw, or MargoError `unsupported` naming the feature where the device lacks it.

One draw halves the draw calls of each transmissive mesh and skips the rounding of the target between the two steps;
where one mesh's triangles overlap, each layer's tint also filters the lit layers already drawn behind it. On the
WebGL2 compatibility layer the feature comes from `WEBGL_blend_func_extended`, so contexts with that extension draw
once too. A value other than `'auto'` is explicit render state, so the mesh takes the sorted beauty path. On
`gltf/pbr` primitives the same choice is `renderState.transmissionBlend`.

```ts
import {Engine} from 'margoengine/core';
import {LambertMaterial, Material, createMesh, loadTexture} from 'margoengine/materials';
import {planeGeometry} from 'margoengine/geometry';
import {Tonemap} from 'margoengine/tonemap';
const engine = await Engine.create(document.querySelector('canvas')!, {features: ['dual-source-blending']});
engine.use(new Tonemap());

const pane = new Material({color: '#40c060', transmission: 0.9, roughness: 0.4});
createMesh(engine, planeGeometry(1, 1), pane);
console.log(engine.gpu?.features.has('dual-source-blending') ? 'one draw' : 'two draws');
pane.transmissionBlend = 'two-draw';
```

## Lambert and Phong materials

`shading: 'lambert'` is diffuse only: `base/pi * n.l` times each light's irradiance plus `base` times the hemisphere
ambient, with no specular and no environment specular. `shading: 'phong'` adds a Blinn-Phong highlight (Blinn 1977, half
vector): `specular * (shininess + 2) / (8 pi) * (n.h)^shininess`, the microfacet BRDF of Blinn's distribution normalised
over projected microfacet area with an implicit geometry term. `specular` (default sRGB `#111111`) and `shininess`
(default 30, finite and >= 0) stay live. Base maps, vertex colours, emissive, `alphaTest`, `transparent`, sides and
UV transforms work as for `standard`; `basic` is the unlit choice. Roughness, metalness and the metal-roughness map
are ignored.

Both use the engine's directional light and ambient, and compose with shadows, fog and SSAO through gltf/pbr's
lighting hooks. An environment (`EnvironmentLighting`, probes) adds only its diffuse part. Clustered point and spot
lights use the same Lambert and Blinn-Phong terms as the directional light. Rectangle area lights
(`@margoengine/clustered/area`) shade these surfaces as a dielectric of the matching roughness
(`(2 / (shininess + 2)) ** 0.25`, Walter et al. 2007; 1 for Lambert). `exportModel` writes both as metallic 0 with that
roughness.

```ts
const tileset = await loadTexture('/tiles.png');
const tiles = new Material({shading: 'phong', map: tileset, specular: '#222222', shininess: 12, alphaTest: 0.5});
tiles.shininess = 40; // live
```

## Depth and distance materials

`Material({shading: 'depth'})` writes projected depth, while `Material({shading: 'distance'})` writes world-space
distance from a reference point. Shading is fixed at construction; physical options require `standard` shading.

```ts
const depth = new Material({shading: 'depth'}); // basic: near white, far black
const distance = new Material({
  shading: 'distance', // rgba packing by default
  referencePosition: [0, 0, 0], nearDistance: 1, farDistance: 1000,
});
distance.referencePosition = [2, 0, 0];
distance.farDistance = 2000;
distance.depthPacking = 'basic';
```

`depthPacking` accepts `basic` or `rgba` and stays live. Basic depth uses the renderer's reverse-Z value, near 1
and far 0. RGBA depth packs forward depth (`1 - reverseZ`), near 0 and far 1; perspective depth remains nonlinear.
Distance normalizes `length(worldPosition - referencePosition)` with `(distance - nearDistance) /
(farDistance - nearDistance)`, clamped to [0, 1]. Its default RGBA packing stores that value; basic distance writes
the same value as grayscale, near black and far white. RGBA packing uses base 256 with R most significant, and
preserves exact zero and one endpoints. Its alpha channel contains packed data; basic outputs retain blend opacity.

Keep packed output opaque, or set `blending: 'none'` when `transparent` is enabled: encoded alpha must not become
blend coverage. Read all four channels from a render target that preserves alpha, before colour/post effects.
Use 1x sampling when decoding boundary pixels; an MSAA resolve averages packed bytes at geometry edges.

`referencePosition`, `nearDistance` and `farDistance` also stay live. The position defaults to `[0, 0, 0]` and is
copied on assignment and read; assign a new three-component tuple to move it. Components and distance bounds must
be finite as float32. Bounds default to 1 and 1000 and must satisfy `0 <= nearDistance < farDistance` after float32
conversion; constructor bounds are validated together, and each live edit must preserve that range.

These outputs bypass material lighting and gamma encoding. Textures affect alpha coverage through the existing
alpha test and UV transforms; texture RGB does not tint the depth or distance value. Geometry groups and instancing
use the same modes, with distance measured after world and instance transforms. Device restoration rebuilds their
bindings. One 32-byte uniform is shared by meshes using a material in an engine, reused across frames, and released
when the last mesh is disposed. Textures remain caller-owned.

## Physical maps on constructed materials

`Material` accepts these optional `Texture | null` properties alongside its physical factors:

| Properties | Channels and default colour space |
| --- | --- |
| `clearcoatMap`, `clearcoatRoughnessMap`, `clearcoatNormalMap` | R strength, G roughness, RGB tangent normal; linear |
| `sheenColorMap`, `sheenRoughnessMap` | sRGB RGB colour, linear A roughness |
| `specularIntensityMap`, `specularColorMap` | Linear A intensity, sRGB RGB colour |
| `transmissionMap`, `thicknessMap` | R transmission, G volume thickness; linear |
| `anisotropyMap` | RG direction remapped to -1…1, B strength; linear |
| `iridescenceMap`, `iridescenceThicknessMap` | R strength, G thickness within the film range; linear |

```ts
const glass = new Material({
  transmission: 1, thickness: 0.8,
  clearcoat: 1, clearcoatNormalMap: await loadTexture('/coat-normal.png'),
  thicknessMap: await loadTexture('/thickness.png'),
  attenuationColor: '#88bbff', attenuationDistance: 2,
});
glass.setUVTransform({texCoord: 1}, 'thicknessMap');
```

Maps multiply their corresponding factors; existing factor defaults remain unchanged. Clearcoat normals use
`clearcoatNormalScale` (default 1). Anisotropy uses `anisotropy` (default 0) and `anisotropyRotation` (radians,
default 0). Iridescence uses `iridescence` (default 0), `iridescenceIOR` (default 1.3) and
`iridescenceThicknessRange` (nanometres, default `[100, 400]`; the minimum may be greater than the maximum, as
KHR_materials_iridescence allows). `specularColor` takes linear components above 1 (KHR_materials_specular lets F0 pass
what the IOR gives); the shader clamps F0 to 1.

Physical and transmissive capabilities enable on demand: a physical option or non-null map set at construction or
later (standard shading only) makes that material physical, and from the next frame gltf/pbr draws it with the
matching physical variant; materials that never use them keep the plain shader, uniform layout and queue phase. A
transmission or thickness map, like `transmission`, makes it transmissive even when its factor is zero. Volume values
(`thickness`, `attenuationColor`, `attenuationDistance`) are part of transmission: set it first.
Factors, map assignments (including `null`), texture `update()` calls and per-slot UV transforms stay live.
Clearcoat normals and anisotropy derive independent tangent frames from their own transformed UV set.

Mapped materials bind only assigned textures, share views by texture identity and colour space, and share samplers.
The renderer checks the complete shader against device texture and sampler limits, including lighting and
transmission resources. Combinations exceeding those limits throw a descriptive error; reduce simultaneous maps
or share packed textures. `Texture.options.colorSpace` overrides the defaults in the table.

These maps work with geometry groups, instancing, glTF export and device restoration. Glass uses the maps in both
the tinted-background path and the optional `Transmission` refraction pass (the class of
`@margoengine/gltf/transmission`, re-exported here). The light a transmissive material passes is tinted by its whole
base colour, `color` times `map` (and any `layered()` layer), as KHR_materials_transmission specifies (Khronos,
2020-2022, <https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_transmission>), so
red stained glass tints what is behind it red whether the red is in the factor or the texture. Disposing the last mesh using a
material releases its map uniform buffers; textures remain caller-owned.

## Dispersion

`Material({transmission: 1, thickness: 0.8, dispersion: 0.3})` adds wavelength-dependent refraction through the
`Transmission` pass. `dispersion` defaults to 0, accepts finite nonnegative values (including values above 1), and
stays live. It uses `KHR_materials_dispersion`'s 20/Abbe-number convention. Red, green and blue sample the opaque
scene along separate refracted rays; red's IOR is clamped to at least 1. Zero preserves the existing refraction.
The effect needs nonzero volume thickness; IOR 1 leaves all three channels together. `Transmission` reads an HDR
capture, an LDR one or the native glass capture of the display target (gltf README, "scene-copy refraction pass");
a view with none keeps the existing tinted-background path.

glTF parsing and export preserve `KHR_materials_dispersion`. The retained glTF renderer uses the existing
`extendedMaterials` decoder opt-in; `install(model)` and caller-owned `transmission({dispersion, ...})` also support
the extension. For imported `KHR_materials_volume.thicknessTexture`, use `install(model)`; native glTF transmission
uses scalar thickness. Constructed meshes support their live `thicknessMap` through `Transmission`.
The screen-space volume approximation and existing transmission limitations still apply.

After building packages, run the complete dispersion reference checks with:

```sh
node scripts/run-with-timeout.mjs --max=1.5 -- node scripts/material-dispersion-gpu-check.js --backend=native
node scripts/run-with-timeout.mjs --max=3 -- node scripts/material-dispersion-gpu-check.js --backend=compat
```

The canonical leaf without `--backend` selects native WebGPU and full WebGL2
compatibility explicitly, with separate captures/reports. The commands above
run each complete backend grid separately. Its caller-owned reference checks the shallow
shader edit by field value and resource identity; it never serializes GPU handles.
The independent scalar-IOR images, resource counts, restoration and 1x/4x sample
checks retain their original bounds. This is correctness coverage on the tested
adapter, not certification of other browsers/devices or lower hardware tiers.

## More maps and options

Every `Material` takes these maps and options, live like the others. Each one compiles into a material's shader only
while it is in use: a material that never sets one keeps exactly its shader, bindings and uniforms.

| Option | Meaning |
| --- | --- |
| `alphaMap` | Green channel (linear) multiplies opacity, before `alphaTest` and blending (`transparent`) |
| `bumpMap`, `bumpScale` | Red channel (linear) is a height, `bumpScale` (default 1, finite, negative inverts) its full range in mesh units; its screen-space slope tilts the shading normal (Mikkelsen 2010), after `normalMap` when both are set |
| `displacementMap`, `displacementScale`, `displacementBias` | Each vertex moves along its normal by red (linear) * scale (default 1) + bias (default 0) mesh units, before the model and instance matrices: in the beauty and G-buffer passes and in the directional (`Shadows`) and clustered (integrated and `LocalShadows`) shadow maps. Normals are not recomputed; CPU picking, bounds and exports see the undisplaced mesh |
| `lightMap`, `lightMapIntensity` | Baked light (RGB, sRGB by default), read on UV1 (`geometry.uvs1`, else UV0) unless `setUVTransform(t, 'lightMap')` names another set; it keeps its own UV set when `uvTransform` moves the other maps. Lit shadings (standard, Lambert, Phong) add diffuse colour * map * intensity (default 1) as indirect light, darkened by `aoMap`; unlit materials multiply their colour by map * intensity. Normal, matcap, depth and distance output ignore it. glTF has no light maps: `exportModel` leaves it out |
| `lightMapResponse` | `'multiply'` (default) multiplies by the light map; `'lambertian'` converts physical irradiance with `1 / pi`, on standard/Lambert/Phong shading only. Use a linear texture and nonnegative raw intensity. Constructor, live setter, clone and copy preserve the selected response; raw `lightMapIntensity` remains the decode scale |
| `emissiveIntensity` | Scales `emissive` and `emissiveMap` (default 1, finite, >= 0), so emission can pass 1 (bloom). No shader change. `exportModel` writes it as `KHR_materials_emissive_strength` with `emissive` as the factor |
| `flatShading` | Each triangle shades with its own face normal (from the position's screen derivatives, facing the viewer on both sides) instead of the interpolated vertex normals; lit, normal and matcap shading. Default false |
| `vertexColors` | Geometry `colors` multiply colour and opacity while true (the default, Margo's behaviour so far); false ignores them. Instance tints (`setColorAt`) still apply |
| `fog` | Lit shadings: false leaves the material out of `@margoengine/environment`'s `Fog` (default true). Unlit, normal, matcap, depth and distance output are never fogged |
| `toneMapped` | Lit shadings: false skips the display tone map (PBR Neutral) and only clamps before sRGB encoding, as unlit output does; default true for lit shadings, false for the others (which never tone map). On an HDR target (a post stack's tone map runs later) it changes nothing |
| `dithering` | A step of per-pixel noise before 8-bit output, which removes banding in dark gradients, compiled in only while true. Black and white stay exact, and a frame repeats exactly; default false, live |

Each map has its own UV transform slot (`material.setUVTransform(t, 'alphaMap')`); `uvTransform` and
`setUVTransform(t)` without a slot set it with the other maps'.

```ts
const [leafColour, leafCutout] = await Promise.all([loadTexture('/leaf.png'), loadTexture('/leaf-cutout.png')]);
const leaves = new LambertMaterial({map: leafColour, alphaMap: leafCutout, alphaTest: 0.5, side: 'double'});
leaves.alphaMap = null; // live: the next frame draws without it
```

Directional (cascaded and virtual), spot and point shadows, contact shadows, TAA velocity and picking cut along the same `map` alpha, `alphaMap`, UV transforms and `alphaTest` as the colour pass, and `vertexColors: false` keeps vertex alpha out of all of them. Picking also passes through the holes of a blended material. `triplanar` is the exception: its projection follows world space, so the mesh keeps its whole surface in those passes.

```js
import { Picking } from '@margoengine/selection';
import { ContactShadows } from '@margoengine/studio';
import { PbrMaterial, createMesh, loadTexture } from '@margoengine/materials';
import { planeGeometry } from '@margoengine/geometry';
import {Engine} from '@margoengine/core';
const x = 0;
const y = 0;
const engine = await Engine.create(document.querySelector('canvas')!);

Picking.attach(engine);
const contact = ContactShadows.attach(engine);
const [map, alphaMap] = await Promise.all([loadTexture('/fence.png'), loadTexture('/fence-cutout.png')]);
const fence = createMesh(engine, planeGeometry(2, 1), new PbrMaterial({ map, alphaMap, alphaTest: 0.5 }));
contact.add(fence);
await engine.pick(x, y); // null through a hole, and no contact shadow under one
```

## Optional features

`Material.features` lists optional surface features, each from its own entry of this package: importing the entry is
the only cost, and a material that does not list a feature keeps its shader text, bindings and uniforms exactly. The list
is live (assign a new one), holds one feature of each kind, and `clone()` and `copy()` carry it: the clone or copy
joins each feature as a material of its own (alphaHash's raised `alphaTest`, an eye's buffers), so either one can drop
a feature without changing the other. Every class takes it,
`WgslMaterial` and `NodeMaterial` included.

### Hashed alpha (`@margoengine/materials/alpha-hash`)

`alphaHash()` is a cut-out whose threshold is noise, so opacity comes out as the share of pixels drawn: hair, foliage and
fading objects look soft with no sorting, and each pixel writes depth like any cut-out. The noise is a hash of the
object-space position at a grid about a pixel across (Wyman and McGuire 2017), so it stays on the surface as the object or
camera moves and does not swim. Opacity is the colour's alpha, `map`, `alphaMap` and vertex colours, the same value
`alphaTest` reads. Shadows follow it: `Shadows`, `VirtualShadows`, clustered's local and integrated maps and staging's
contact shadows cut the caster by the same hash, one cell per shadow-map texel, so a card at 40% opacity casts about 40%
of its shadow and a fading object's shadow fades with it (PlayCanvas calls this `opacityShadowDither`). Picking and TAA
velocity cut at the feature's `cutoff` (default 0.5).

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh, loadTexture } from 'margoengine/materials';
import { alphaHash } from 'margoengine/materials/alpha-hash';
import { planeGeometry } from 'margoengine/geometry';
import { TAA } from 'margoengine/taa';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const hair = new PbrMaterial({ map: await loadTexture('/strands.png'), side: 'double', features: [alphaHash()] });
const card = createMesh(engine, planeGeometry(1, 1), hair);
TAA.attach(engine, { stochastic: true }).add(card); // averages the grain out over frames
hair.color[3] = 0.4; // a fade: 40% of the pixels draw
hair.features = []; // live: back to the plain material
```

| Option | Meaning |
| --- | --- |
| `scale` | Noise cells per pixel, above 0 (default 1): above 1 a finer grain, below 1 coarser |
| `cutoff` | The alpha cutoff of the passes that do not run the colour shader, used while the material's `alphaTest` is 0 (default 0.5). A material with an `alphaTest` of its own keeps it |

Alone the noise shows as grain. `TAA` with `stochastic: true` averages it: on an RTX A6000, a 50% quad's per-pixel spread
falls from 0.50 to 0.16 of full white after 48 frames, keeping the mean. Without `stochastic` TAA's depth rejection keeps
the surface and what is behind it apart, and the grain stays. The option costs a pixel of ghosting along moving edges.

Shadow maps, picking, contact shadows and TAA velocity cut at `cutoff`, not by noise, so a fading object's shadow goes at
once and a surface moving under TAA with opacity below `cutoff` writes no velocity. SSAO's depth and normals see the
noise. Overlapping copies of a mesh share one pattern, and a material drawn `transparent` blends and ignores the feature.

### Stochastic tiling (`@margoengine/materials/stochastic`)

`stochasticTiling()` takes the repeat out of a tiled texture with no extra art, for large floors, walls and landscapes. The
UV plane is cut into triangles, each corner shifts the texture by a random offset, and each pixel blends its triangle's
three reads (Heitz and Neyret 2018; Mikkelsen 2022). Plain blending would wash the contrast out, so the blend is scaled
back up about the texture's mean, which is its 1 x 1 mip.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh, loadTexture } from 'margoengine/materials';
import { stochasticTiling } from 'margoengine/materials/stochastic';
import { planeGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const repeat = { wrapS: 'repeat', wrapT: 'repeat' } as const;
const floor = new PbrMaterial({
  map: await loadTexture('/concrete.jpg', repeat),
  normalMap: await loadTexture('/concrete-normal.jpg', { ...repeat, colorSpace: 'linear' }),
  uvTransform: { scale: [40, 40] },
  features: [stochasticTiling()],
});
createMesh(engine, planeGeometry(100, 100), floor);
floor.features = []; // live: back to plain tiling
```

| Option | Meaning |
| --- | --- |
| `cellSize` | Side of a grid triangle in texture repeats, above 0 (default 0.5): small mixes more, large keeps more of the texture whole |
| `blend` | Share of a triangle given to blending, above 0, at most 1 (default 0.3): 1 blends across all of it, small makes hard patches |
| `maps` | The maps read this way (default every map the material has). They must repeat, or the first draw throws; leave out a map baked on its own unwrap, such as an `aoMap` on UV1 |

Maps on one UV set share offsets and weights, so colour, normal and roughness stay in register. A `layered()` material's
tiled layer maps and detail go the same way when `stochasticTiling()` comes after it in `features`; masks stay as they
are, and each layer map must repeat. On an RTX A6000 a real floor texture tiled four times correlates with itself one
repeat over at 1.00 plain and 0.004 with the feature, and real wood keeps 0.98 of its contrast.

Offsets only, no rotation, so grain and planks keep their direction, and what is large in the texture (a plank wider than
`cellSize`) gets cut at patch edges: raise `cellSize` for those. Each map costs three reads in place of one. Passes that
do not run the colour shader (shadow maps, picking, contact shadows, TAA velocity) read `alphaMap` and `map` alpha
plainly, and `displacementMap` is read plainly in the vertex stage, so a cut-out or displaced surface should leave those
out of `maps`. A texture with no 1 x 1 mip (`mipmaps: false`, a short `mipTexture` chain) blends without the contrast gain.

### Hair, eyes and skin (`@margoengine/materials/hair`, `/eye`, `/skin`)

Three shading models for characters, each its own entry, assigned through `features` on a `PbrMaterial`. Each puts its own
response to a light in place of the standard one, for the sun and for `Clustered` point, spot and directional lights.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh } from 'margoengine/materials';
import { eye } from 'margoengine/materials/eye';
import { hair } from 'margoengine/materials/hair';
import { skin } from 'margoengine/materials/skin';
import { sphereGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const ball = sphereGeometry(0.012, 64, 48); // an eyeball 24 mm across
createMesh(engine, ball, new PbrMaterial({ color: [0.3, 0.17, 0.08, 1], features: [hair({ direction: [0, -1, 0] })] }));
createMesh(engine, ball, new PbrMaterial({ color: [0.8, 0.55, 0.45, 1], roughness: 0.45, features: [skin()] }));
const iris = eye({ irisColor: [0.1, 0.25, 0.2], pupil: 0.35 });
createMesh(engine, ball, new PbrMaterial({ color: [0.9, 0.87, 0.85, 1], features: [iris] }));
iris.pupil = 0.5; // live: the pupil opens
```

`hair()` scatters light the way a real fibre does (Marschner et al. 2003, normalised as d'Eon et al. 2011 and Chiang et
al. 2016): a white highlight off the cuticle shifted toward the root (R); light that crosses the fibre and leaves on the far
side (TT), so hair lit from behind glows in its own colour; and a tinted second highlight shifted the other way (TRT), with
every longer path summed into it. With no absorption the lobes return all the light they take (the white furnace test in
`test/hair-fibre.test.js`). The colour inside the fibre comes from `color` and `map` by Chiang et al.'s fit, or from
melanin through `absorption: melaninAbsorption(eumelanin, pheomelanin)` (d'Eon et al.'s coefficients: about 0.3 is blond,
1.3 brown, 8 black). A pure white `color` (a card that carries only opacity, as Character Creator's strand cards do without its hair shader's settings) would absorb nothing, so every light would come back whole; it reads as `WHITE_HAIR` instead, the measured colour of white Piedmont hair (CIE L* 72.32, a* 2.0, b* 23.2), a cream white. Give `absorption` for another colour. Light bounced between many fibres stays a Kajiya and Kay diffuse in `color`. A hash per strand breaks
the highlights up. They run across the strands, so they follow the way the hair runs, not the surface. `color` and `map`
stay; the fibre replaces `roughness` and `metalness`. Pair it with `alphaHash()` for soft card edges.

```ts
import { hairScattering, melaninAbsorption } from 'margoengine/materials/hair';
// A blond fibre along +Y, lit from straight behind (+Z) and seen from the front, a little below: TT, warm.
const glow = hairScattering([0, 0, 1], [0, -0.05, -Math.sqrt(1 - 0.0025)], [0, 1, 0], [1, 1, 1], { absorption: melaninAbsorption(0.3) });
console.log(glow); // red above green above blue
```

| Option | Meaning |
| --- | --- |
| `direction` | The way strands run, root to tip: `'u'`, `'v'` (the UV's, default `'v'`), or a direction in the mesh's axes, such as `[0, -1, 0]`. A UV direction needs tangents, which the feature derives |
| `shift` | Angle in radians of the white highlight (R) toward the root, -1 to 1 (default 0.09); TT goes half as far the other way, TRT 1.5 times as far |
| `width` | Longitudinal width in radians of the white highlight, above 0, at most 1 (default 0.12); TT is half as wide, TRT twice |
| `roughness` | Azimuthal roughness, above 0, at most 1 (default 0.3): how far light through the fibre spreads round it |
| `absorption` | Absorption inside the fibre per fibre radius, red, green and blue, such as `melaninAbsorption(1.3)` (default from `color` and `map`) |
| `specular` | Strength of the light the fibre scatters (R, TT, TRT and longer paths), from 0 (default 1) |
| `strands` | Strands across one unit of UV (default 200), each with its own highlight |
| `jitter` | How far a strand's shift wanders in radians, -1 to 1 (default 0.06) |
| `follow` | A function returning a column-major 4x4 matrix, read on every draw, that turns a mesh-axis `direction` within the mesh: for hair skinned to a joint, that joint's skin matrix (mesh inverse world x joint world x inverse bind), so the strands turn with the head. Only with a direction of three numbers; a `'u'` or `'v'` direction reads the skinned tangents and turns with every joint already (default none; `@margoengine/humans` `addPerson` sets it) |

A mesh-axis direction is one direction for the whole mesh, so on skinned hair it follows one joint: right for hair bound
rigidly to the head, as most rigs bind it. Hair that bends over several joints (a ponytail, long strands over the
shoulders) should run along its UVs, whose tangents the skinning turns per vertex.

A hair card is a sparse layer of fibres, and a fibre passes most of the light it meets on through it (TT), so a card of
light hair should not cast an opaque shadow. Given `absorption`, a cut-out (MASK) card's shadow cuts by hashed alpha, the
same caster noise as `alphaHash()`, at the share of light its fibres stop: `1 - A_TT`, with A_TT = (1 - f)^2 exp(-2
sigma) across the fibre's middle (Chiang et al. 2016), weighed by luminance since the shadow map has one channel (the
opacity shadow of one layer: Kim and Neumann 2001, "Opacity Shadow Maps"; hashed after Wyman and McGuire 2017). White hair
stops about 14% of the light, brown (melanin 1.3) 83%, black all of it. The feature's `castShare` holds the share.
Without `absorption` the colour comes from the map, which the shadow pass does not read, so the card casts its cut-out.

```ts
import { hair, colorAbsorption } from 'margoengine/materials/hair';
const white = hair({ absorption: colorAbsorption([0.62, 0.6, 0.55], 0.3) });
console.log(white.castShare?.toFixed(2)); // '0.14': its shadow keeps 14% of the texels its opacity keeps
```

```ts
import { hair } from 'margoengine/materials/hair';
// Strands down the mesh's -Y, on hair skinned to a head joint: `follow` hands over the joint's skin matrix each draw.
const turned = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; // the head turned 90 degrees about z
const strands = hair({ direction: [0, -1, 0], follow: () => turned });
console.log(strands.name); // 'hair'
```

`hairCards()` draws a BLEND hair card (eyelashes, card brows, card hair) as the layer of fibres it stands for. The card's
alpha is the share of light the layer stops seen straight through; a slanted ray crosses more fibres, so the alpha
becomes `1 - (1 - a) ^ (1 / |cos|)`, Beer-Lambert over the longer path (the opacity correction of volume rendering: Max
1995, "Optical models for direct volume rendering", IEEE TVCG; Engel et al. 2006, "Real-Time Volume Graphics"). A lash
card seen from the front is nearly edge on and its filtered alpha is small (strands averaged with the gaps between
them): without the feature the fringe darkens the lid line by a few percent. Opaque and MASK materials keep their
output. `@margoengine/humans` puts it on lash materials by default.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh } from 'margoengine/materials';
import { hairCards } from 'margoengine/materials/hair';
const engine = await Engine.create(document.querySelector('canvas')!);
const card = { positions: [-1, 0, 0, 1, 0, 0, 1, 0.2, -1, -1, 0.2, -1], normals: [0, 0.98, 0.2, 0, 0.98, 0.2, 0, 0.98, 0.2, 0, 0.98, 0.2], uvs: [0, 0, 1, 0, 1, 1, 0, 1], indices: [0, 1, 2, 0, 2, 3] };
createMesh(engine, card, new PbrMaterial({ color: [0.05, 0.03, 0.02], opacity: 0.2, transparent: true, side: 'double', features: [hairCards()] }));
```

| Option | Meaning |
| --- | --- |
| `grazing` | The smallest \|cosine\| between view and card normal the path is taken at, above 0, at most 1 (default 0.1): an edge-on card is a layer as deep as the card is wide, not an endless one |

`skin()` bleeds light past shadow edges, red furthest, on thin and curved parts more than on broad ones: the published
three-layer diffusion profile (d'Eon and Luebke 2007), integrated around a circle once for every angle and curvature into
a table (Penner and Borshukov 2011) and read per pixel with the curvature from screen derivatives. It takes one pass with
nothing to blur. A normal map scatters too: red reads a softer normal than green, and blue the map's. `color`, `map`,
`normalMap` and `roughness` stay; metalness is ignored; the highlight is GGX with skin's index of 1.4.

| Option | Meaning |
| --- | --- |
| `unitsPerMeter` | Scene units in a metre, above 0 (default 1, the unit of glTF). The profile is in real lengths, so a model in centimetres needs 100 |
| `thickness` | With the material's `subsurface` above 0: the depth of skin, in scene units, that `subsurfaceThickness` 1 (times the red of `subsurfaceThicknessMap`) stands for, above 0 (default 0.004, 4 mm at `unitsPerMeter` 1) |
| `melanin` | Volume fraction of melanin in the epidermis, 0 to 0.5 (measured skin: about 0.019 very light to 0.24 dark, see `skinTones`). Default none: the published profile. Set with the three below, the profile is that of skin made of them (0.025 for any left out) |
| `melaninBlend` | Share of the melanin that is eumelanin (brown-black), the rest pheomelanin (yellow-red), 0 to 1 (default 0.7 once any of the four is set; human epidermis holds about 74% at every skin colour, Del Bino et al. 2015) |
| `hemoglobin` | Volume fraction of blood in the dermis, 0.001 to 0.2 (default 0.013 once any of the four is set; median 0.011 in 3,526 forearms, Jonasson et al. 2023) |
| `oxygenation` | Share of the hemoglobin carrying oxygen, 0 to 1 (default 0.75 once any of the four is set) |
| `radius` | Mean free path of red, green and blue light under the surface, in scene units, each above 0: the profile becomes Burley's normalized diffusion with these per-colour radii, red longest in skin, the way offline renderers take a scatter radius. Replaces the physiology's profile (default none). `skinMeanFreePath` is measured skin's, in millimetres (Jensen et al. 2001, skin 1: 1.30, 0.95, 0.67) |
| `albedo` | With `radius`: the surface albedo, red, green and blue, each above 0 and at most 1, that shapes the profile; pass the material's linear colour (default `skinColor()`) |
| `oil` | Share of the highlight from a smooth film of oil or sweat over the skin, 0 to 1: a second GGX lobe mixed in by this weight, so the highlight keeps its energy (default 0: clean skin, whose measured highlight one lobe per face region fits, Weyrich et al. 2006 and Ghosh et al. 2008) |
| `oilRoughness` | Roughness of the oil lobe, above 0, at most 1 (default 0.25) |

Measured roughness by face region: `skinRoughness.nose`, `.eyes`, `.forehead` and `.cheeks` are Ghosh et al. 2008's
Torrance-Sparrow fits (Beckmann m 0.2, 0.25, 0.3, 0.325), as a material `roughness` whose square is the GGX alpha.

```ts
import {PbrMaterial} from 'margoengine/materials';
import {skin, skinColor, skinRoughness} from 'margoengine/materials/skin';
const forehead = new PbrMaterial({color: [...skinColor(), 1], roughness: skinRoughness.forehead, features: [skin({oil: 0.3})]});
```

Micro-relief for close-ups: `micro` draws the skin's dermal relief in the shader, where no texture is fine enough at a
few centimetres, in real millimetres: follicle openings as round dimples 0.6 mm apart and 0.04 to 0.1 mm across, a few
enlarged pores 0.12 to 0.24 mm across about 30 to a square centimetre (Flament et al. 2015), finer follicle pits between
them, and the epidermis' furrows at two sizes: primary lines in three directions about a millimetre apart, the ones the
eye sees, and shallow secondary lines about 0.4 mm apart between them (primary 20 to 100 micrometres deep and secondary
5 to 40 in the literature; the face's are the shallowest, 13 and 7 here). A primary line is a V floor between plateaus
that dome toward it, as on skin replicas; a narrow groove cut into flat plateaus reads as crackle glaze. They bend the
normal, darken the crevices toward red and roughen them a little and take their share of the highlight away (cavity), and a thin sebum film (`sebum`) adds a sharp
second highlight on the plateaus only, broken into patches. Each scale fades as a pixel grows past it, pores and
secondary lines from 0.02 to 0.1 mm a pixel and primary lines from 0.08 to 0.3 mm, and what faded widens both the skin's
and the sebum's highlight instead of shimmering or flashing single pixels (Toksvig 2005; Olano and Baker 2010). What is
still drawn widens them too, by how far the normal turns within a pixel, so a point light does not break the highlight
into white specks (Kaplanyan et al. 2016; Tokuyoshi and Kaplanyan 2019). There is
no noise grain: broad bumps between the pores are what make CG skin read as plaster. `poreMap` says how many pores each
part of the skin has: the lids' thin skin shows almost none and the cheek, nose and forehead most (Kim et al. 2018);
without it, pores at the same density everywhere read as pinholes punched in vinyl. The relief is laid out in
millimetres of world position blended over the three axis planes, so it needs no UVs, or on the rest positions in
`uvs1` (`microSpace: 'uv1'`). Sizes follow measured facial microgeometry (Graham et al., Eurographics 2013, and the
microrelief review PMC4337418, as `skinDetail` does); the sebum lobe is GGX with the F0 of a lipid film, 0.036
(refractive index about 1.47), the second specular lobe of Donner and Jensen 2005.

| Option | Meaning |
| --- | --- |
| `micro` | Strength of the GPU micro-relief, 0 to 2 (default 0: off). 1 is measured facial skin |
| `sebum` | With `micro`: weight of the sebum highlight on the plateaus, 0 to 1 (default 0.36) |
| `fuzz` | Vellus hair (peach fuzz), 0 to 1: a Charlie sheen lobe (Estevez and Kulla 2017) that brightens the skin at grazing light and view, the soft halo along a face's outline (default 0) |
| `fuzzColor` | Linear colour of the fuzz's sheen, three numbers 0 to 1 (default [0.95, 0.86, 0.8], pale unpigmented hair) |
| `fuzzRoughness` | Roughness of the fuzz's sheen, above 0, at most 1 (default 0.6) |
| `poreMap` | With `micro`: a texture whose red channel (linear, 0 to 1) is the pore density on the material's UVs, 1 for cheek skin (default none: pores everywhere). `eyeRegionSkinMaps` bakes one |
| `microSpace` | Where `micro` lays its relief: `'world'` (default), world position blended over the three axis planes, for any mesh; `'uv1'`, the mesh's `uvs1` holding each vertex's rest position in scene units, so the pores stay on deforming skin |

```ts
import {PbrMaterial} from 'margoengine/materials';
import {skin, skinColor} from 'margoengine/materials/skin';
const lid = new PbrMaterial({color: [...skinColor(), 1], roughness: 0.48, features: [skin({micro: 1, sebum: 0.3, fuzz: 0.5})]});
console.log(lid.features.length); // 1
```

On a mesh that deforms (a blinking lid), world-laid relief slides by the deformation; give the mesh its rest positions
as `uvs1` and pass `microSpace: 'uv1'`, and the pores ride the skin (`@margoengine/humans/eye-region` fills `uvs1`).

The highlight reflects at the surface and sees all of the relief; the diffuse light leaves after scattering under the
skin, spread over the diffusion profile, so it shows each family of the relief blurred by that profile (d'Eon and
Luebke, GPU Gems 3, 2007). `skinReliefShares(profile)` gives the share of each family's slope the diffuse light keeps,
red, green and blue: for the default profile secondary lines keep 3 to 8%, pores 5 to 13% and the domes between primary
lines 12 to 34%. Drawn at full strength in the diffuse light, the relief read as crackle glaze beside photographs.

```ts
import {skinReliefShares} from 'margoengine/materials/skin';
const shares = skinReliefShares(); // d'Eon and Luebke's profile
console.log(shares.line.map((v) => v.toFixed(2))); // ['0.03', '0.05', '0.08']: red blurs most
console.log(skinReliefShares({radius: [3.67, 1.37, 0.68]}).line[0] < shares.line[0]); // true: a wider profile blurs more
```

#### Iris, sclera and skin tiles (`@margoengine/materials/iris`, `/skin-detail`)

Baked on the CPU, once, into textures for close-ups of a face.

- `irisTexture({preset, melanin, lipochrome, ...})`: the iris as an image for `eye()` (spread the result into it): the
  stroma's colour from its melanin and lipochrome (blue from little melanin, brown from much), Fuchs' crypts, the
  collarette, contraction furrows and pigment spots. Presets: `blue`, `grey`, `green`, `hazel`, `amber`, `brown`,
  `darkBrown`. `irisStromaColor(melanin, lipochrome)` gives the colour alone.
- `irisTextureAsync({...irisOptions, slice, signal})`: the same picture to the bit, baked `slice` milliseconds at a
  time (default 8) with a turn for the page between, so a scene keeps animating while a new iris bakes (a 1024 map
  stops the page for about a second in one go); `signal` stops it. Swap the result in with `feature.irisMap`.
- `scleraTexture({side, vessels, resolution})`: the white of the eye for an eyeball whose UVs run round the eye (u) and
  from the cornea's pole back (v), as `@margoengine/humans/eye-region`'s `eyeballGeometry` makes them: a warm, uneven
  white, a greyer ring at the limbus, pinker corners (the nasal one more) and conjunctival vessels that branch, end where they grow too faint to see, and fade out
  well short of the cornea, leaving a clear white ring round it (daughter vessels about 0.7 of the parent's width, near Murray's law; bulbar redness grade 1 of
  Efron et al. 2001), all round the globe, since a turning eye shows the parts the open lids hide at rest. It returns `map` (sRGB) and `normalMap`, and its relief keeps its slope at any resolution.
  Pass them to `eye({scleraMap, scleraNormalMap, scleraNormalScale})`, which draws them in the eye's own frame, so
  the vessels turn with `follow` as a real globe's do; as the material's `map` they would stay on the mesh's UVs.
- `skinDetail({size, pores, lines, relief, ...})`: a tiling skin tile: furrows, pores, mesostructure cobbles, blood and
  melanin mottle, as colour, normal and roughness maps whose colour averages to 1, to multiply over a skin colour.
  `skinDetailHeights` gives the height field and colour alone.

```ts
import {irisTexture, irisTextureAsync, scleraTexture} from 'margoengine/materials/iris';
import {skinDetailHeights} from 'margoengine/materials/skin-detail';
const iris = irisTexture({preset: 'hazel', resolution: 256});
const sclera = scleraTexture({side: 'left', resolution: 256});
const tile = skinDetailHeights({size: 0.004, resolution: 128});
console.log(iris.irisMapRadius, sclera.map.source.width, tile.resolution); // 0.5 256 128
const next = await irisTextureAsync({preset: 'brown', resolution: 128, slice: 4}); // the page keeps running meanwhile
console.log(next.irisMapPupil); // 0.3
sclera.dispose();
```

| `scleraTexture` option | Meaning |
| --- | --- |
| `resolution` | Texels round the eye, half as many front to back, a power of two from 128 to 4096 (default 1024) |
| `side` | `'left'` or `'right'`: the nasal corner, a little pinker, is toward -x for the left eye (default `'left'`) |
| `vessels` | Conjunctival vessel trunks, an integer 0 to 160 (default 32), spread all round the globe and densest toward the corners, so a turning eye shows them above, below and behind as well |
| `seed` | Seed of the vessels, an integer (default 1) |

Per-colour scatter radii: with `radius`, the profile is Burley's normalized diffusion,
R(r) = (e^(-r/d) + e^(-r/3d)) / (8 pi d r) with d = l / s and s = 1.85 - A + 7 |A - 0.8|^3, the scale Christensen and
Burley 2015 fitted to Monte Carlo for a surface albedo A and a volume mean free path l. It integrates to 1 over the plane;
the table integrates its 1-D marginal, (K0(x/d) + K0(x/3d)) / (4 pi d), around the ring, and light through a slab of
depth t leaves 0.25 e^(-t/d) + 0.75 e^(-t/3d). `skinProfile`, `skinTransmittance` and `skinTable` take `{radius, albedo}`
in millimetres as well as Gaussians; `burleyScale(A)` is s and `besselK0` the Bessel function they use.

```ts
import {PbrMaterial} from 'margoengine/materials';
import {skin, skinColor, skinMeanFreePath} from 'margoengine/materials/skin';
const albedo = skinColor();
const radius = skinMeanFreePath.map((mm) => mm / 1000) as [number, number, number]; // metres, red longest
const face = new PbrMaterial({color: [...albedo, 1], roughness: 0.5, features: [skin({radius, albedo})]});
```

Skin from what is in it: with any of `melanin`, `melaninBlend`, `hemoglobin` or `oxygenation`, the profile is the
spectral model of Donner and Jensen 2006 with the melanin where it is measured: in the top 0.075 mm (Sandby-Moller et
al. 2003), over 0.175 mm of bloodless papillary dermis and a dermis with blood (hemoglobin from Prahl's measured
spectra), fitted with d'Eon and Luebke's Gaussians and two narrower ones (`skinProfileOf`). `skinColor(sameOptions)`
gives the matching diffuse colour in linear sRGB and `skinReflectance` the spectrum, 380 to 780 nm every 4
(`skinWavelengths`), both from exact transport through the layers (adding and doubling) and the CIE 1931 observer under
D65. Fair skin keeps the red and yellow of measured skin and dark skin is mostly eumelanin, as chemistry finds it: with
a physiology in the published ranges the model comes within 0.017 to 0.025 of the five fairest NIST forearm spectra
and 0.3 to 0.8 CIELAB units of their colour, and the default is CIELAB 66.2, 10.3, 13.7 (lightness, redness,
yellowness, mirror reflection included). The surface is the stratum corneum, index 1.51 over the tissue's 1.4 (Tearney
et al. 1995), so it reflects 4.3% of a normal beam as a mirror (`skinSurfaceReflectance`; 4 to 7% is measured on skin
of every colour, Anderson and Parrish 1981); add it to `skinReflectance` to compare with a spectrophotometer that
includes the specular reflection. Call `skinColor` once per skin tone (about 40 ms). Measured against that
model, the published profile holds fair skin (median reach within a factor of 2 per colour) but spreads light about
4.6 times too far at melanin 0.3, whose epidermis absorbs the light the dermis would spread; the model's own fit holds
its profile within 0.025 of the light at every radius. `diffusionReflectance(scatter, absorb, ior)` is the total
reflectance of any half-space of translucent material (Jensen et al. 2001); it gives the Rd of their measured skin
within 0.012.

`skinReflectance(physiology, { aperture, illuminated })` gives what a spectrophotometer reads: the radii in mm of the
spot it reads and the spot it lights (a Konica Minolta CM-2600d with its 8 mm aperture reads 4 of 5.5). Red light
spreads furthest under skin, so a port loses red that the total keeps (about 6% at 650 nm for fair skin through the
8 mm port). Compare a measurement with the model read the way it was measured.

```ts
import { skinReflectance, skinSurfaceReflectance, skinTones } from 'margoengine/materials/skin';
const total = skinReflectance(skinTones.light);
const read = skinReflectance(skinTones.light, { aperture: 4, illuminated: 5.5 });
console.log(read[67] / total[67]); // the share at 648 nm the 8 mm port collects
const specularIncluded = Array.from(read, (v) => v + skinSurfaceReflectance); // what a d/8 SCI reading shows
```

`skinTones` holds a physiology for each of the six skin colour groups of the individual typology angle (ITA, from
CIELAB lightness and yellowness; Chardon et al. 1991, Del Bino and Bernerd 2013): `veryLight`, `light`, `intermediate`,
`tan`, `brown` and `dark`. Each is fitted (not measured): this model's least-squares fit to the mean cheek spectrum of
its group in the International Skin Spectra Archive (Lu, Xiao, Pointer et al. 2025, 2,511 cheeks of Caucasian,
Chinese, Japanese, Thai, Iraqi, Arabian, South Asian and African adults) and that group's mean colour together, read
through the 8 mm port with the mirror reflection, the blend held at Del Bino's 74% eumelanin and blood and oxygen
inside their published ranges. Each comes within 0.1 to 0.5 CIELAB units of its group's measured colour, its spectrum
within 0.010, at 1.5% to 2.6% dermal blood (the `dark` fit 2.6% at 58% oxygen). Any melanin at the default blend, blood
and oxygen lands within 0.1 to 2.5 units of the measured cheeks of its typology angle, the darkest (ITA below -45)
included at 0.7; the lighter tones are a little less red than measured (docs/limits.md). The same fit reaches every
ethnic group's mean in that archive within 0.1 to 2.8 units, on the inner arm and the cheek. No open spectra of Hispanic or Latino skin were found, so that skin is placed only by the Mexican
median ITA of 15.4 (PRODER 2019), inside `tan`. Each group of the table holds people of many origins (the cheeks it
holds most of are named):

| Preset | ITA group | Measured cheek CIELAB | melanin | melaninBlend | hemoglobin | oxygenation | Most of its cheeks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `veryLight` | above 55 | 67.9, 10.4, 11.3 | 0.0186 | 0.74 | 0.0152 | 0.903 | Caucasian, Japanese, Chinese |
| `light` | 41 to 55 | 64.8, 11.0, 13.9 | 0.0281 | 0.74 | 0.0155 | 0.964 | Caucasian, Chinese |
| `intermediate` | 28 to 41 | 61.1, 11.8, 16.2 | 0.0404 | 0.74 | 0.0169 | 0.993 | Thai, Caucasian, Chinese |
| `tan` | 10 to 28 | 56.9, 11.6, 18.3 | 0.0588 | 0.74 | 0.015 | 0.993 | Thai, Chinese, South Asian; the median Mexican adult (ITA 15.4, PRODER 2019) |
| `brown` | -30 to 10 | 48.2, 11.4, 18.7 | 0.1082 | 0.74 | 0.0156 | 0.93 | African, Thai, South Asian |
| `dark` | below -30 | 35.8, 9.3, 11.8 | 0.2352 | 0.74 | 0.0257 | 0.577 | African (the African mean cheek, ITA -34) |

```ts
import { skinColor, skinTones } from 'margoengine/materials/skin';
const tones = Object.entries(skinTones).map(([name, physiology]) => [name, skinColor(physiology)]);
console.log(tones); // linear sRGB, very light to dark
```

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh } from 'margoengine/materials';
import { skin, skinColor, skinTones } from 'margoengine/materials/skin';
import { sphereGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const dark = skinTones.dark;
const cheek = new PbrMaterial({ color: [...skinColor(dark), 1], roughness: 0.45, features: [skin(dark)] });
createMesh(engine, sphereGeometry(0.05, 64, 48), cheek);
```


Thin parts lit from behind (ears, nostrils, fingers against a lamp) glow red when the material also has `subsurface`:
light from behind passes through the part's depth by the same profile integrated over the back of a slab, red furthest
(Jimenez et al. 2010), and the back's light is read on the mesh normal reversed, widened by 0.3 so the glow does not stop
at the terminator. `subsurface` weighs it, `subsurfaceColor` tints it and `subsurfaceThicknessMap` (red, linear) paints
the depth; `subsurfaceMode` and the wrap options are not used, since the profile already carries light past the
terminator. Paint thin parts dark in the map: at 2 mm about a fifth of the red gets through, at 5 mm a fiftieth.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, Texture, createMesh } from 'margoengine/materials';
import { skin } from 'margoengine/materials/skin';
import { sphereGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const depth = new Texture({ data: new Uint8Array([40, 0, 0, 255]), width: 1, height: 1 });
const ear = new PbrMaterial({
  color: [0.8, 0.55, 0.45, 1],
  roughness: 0.45,
  subsurface: 1,
  subsurfaceThicknessMap: depth, // red 40 of 255 is 0.16 of `thickness`
  subsurfaceThickness: 1,
  features: [skin({ thickness: 0.01 })], // 1 cm at full red: this ear is 1.6 mm deep
});
engine.lighting.direction.set([0, 0, -1, Math.PI]); // the sun behind the ear, seen from the front
createMesh(engine, sphereGeometry(0.01, 32, 24), ear);
```

`eye()` is for a sphere mesh. The view ray refracts at a clear cornea by Snell's law and meets a flat iris set back inside,
so the iris shifts with the view instead of being painted on the ball, and the light refracts the same way. Outside the
cornea the material is the white of the eye: `color`, `map` and `roughness` stay there, and a normal map shows there only.
The rays bend on the cornea's own sphere, 7.8 mm on a 12 mm globe with its apex on the mesh's, and the iris sits 3.6 mm
behind the apex: Le Grand's full theoretical eye (Atchison and Smith, Optics of the Human Eye, 2000), whose entrance pupil
appears 1.133 times the real one; the defaults trace to that within 0.015, and the frame matches the trace within
2.5 pixels on WebGPU and the WebGL2 layer. A tear film (index 1.337, Craig et al. 1995) covers cornea and white: an
optically smooth coat with the cornea's roughness over the white's own lobe, so a light shows as a point-like catchlight
on the white as on a living eye; `wetness` 0 is a dry eye.

The upper lid shades the ball under it by default. Its margin is a ledge about 2 mm thick standing out from the globe
(Snell and Lemp, Clinical Anatomy of the Eye, 1998), so a point under it sees only the sky below the ledge. Its
cosine-weighted visibility over a sky brighter overhead (the CIE standard overcast sky, Moon and Spencer 1942, over
ground of albedo 0.2) is the ambient occlusion it gets (Zhukov et al. 1998; the horizon form of Jimenez et al.,
"Practical Realtime Strategies for Accurate Indirect Occlusion", 2016): 0.20 at the margin, a closed fit
0.2015 + 0.7985 (1 - 1 / (1 + 0.44 q + 1.15 q^2)) at q = depth under the margin / lid depth, within 0.005 of the
integral. A light the ledge blocks casts the lid's shadow. In a CC0 frontal eye photograph the sclera reads 0.15, 0.25,
0.42, 0.55, 0.69, 0.80 of its middle in the twentieths under the margin; the term alone gives 0.28, 0.41, 0.54, 0.66,
0.75, 0.83 for an 8 mm opening, above the photograph in every band, the rest being lashes and the ball's own curve. The
margin turns with `follow`, as the upper lid follows the eye up and down (Becker and Fuchs 1988). When the lid heights
are set live from the gaze (`@margoengine/humans` `eyeRegion`'s `lidHeight`), pass the head's frame as `lidFollow` (the
identity for a ball mesh that does not move) so the shading stays with the lids instead of counting the gaze twice: a
turned eye drew a dark band over the upper sclera looking down, and a grey band across the lower one looking up.
`@margoengine/humans`
`personEye` measures the margin on a Character Creator head; the default is an adult's, 4.5 mm above the axis
(Putterman 2012).

The lower lid (`lowerLid`) is the same ledge turned over: a point above its margin loses the rays going down that see
only the ground. The ground is even, so the share of the lower half still seen is q / sqrt(1 + q^2) exactly, and the
ground carries 0.2015 of the light under the overcast sky: V = 1 - 0.2015 (1 - q / sqrt(1 + q^2)), 0.80 at the margin.
The two ledges block rays either side of the horizon, so the eye's ambient visibility is their sum less 1. A light from
below casts the lower lid's shadow. The default margin is an adult's, 5.4 mm under the axis (margin reflex distance 2,
Putterman 2012), rising toward the corners. In the CC0 photograph the lower white reads 0.58 and 0.49 of the middle in
its bottom fifths, well under this term: there the ball turns away from a light above.

```ts
import {eye} from 'margoengine/materials/eye';
const hooded = eye({lid: {height: 0.2, curve: -0.42}}); // the margin 0.2 radii above the axis, falling to the corners
const low = eye({lowerLid: {height: -0.42, curve: 0.25}}); // the lower margin 0.42 radii under the axis
const bare = eye({lid: false, lowerLid: false}); // an eyeball on its own
const lashed = eye({lashes: {reach: 0.45, lift: 0}}); // a lash fringe 0.45 radii out, level with the margin
```

The upper lashes (`lashes`) are a fringe past the lid's ledge that lets part of the light through: a ray from the white
that clears the ledge but passes over the lash tips keeps `transmittance` of its light (default 0.66, exp(-0.42) for 90
to 160 lashes 0.1 mm thick along a 30 mm margin, Thibaut et al. 2010), and one under the tips is free. The tips spread
from 2/3 of `reach` to `reach` (lashes of 8 to 12 mm), so a light's lash shadow fades in instead of ending on a line.
`@margoengine/humans` `addPerson` measures `reach` and `lift` on a person's own lash meshes. The lower lashes are not
modelled.

| Option | Meaning |
| --- | --- |
| `irisMap` | Iris picture, its centre at the middle of the map. Live on an eye made with one: `feature.irisMap = next.irisMap` swaps the picture with no shader rebuilt (default none: fibres drawn in `irisColor`) |
| `irisMapPupil` | Pupil radius in `irisMap`, as a share of the iris's radius (default 0.3) |
| `irisMapRadius` | Iris radius in `irisMap`, in UV units from the map's middle, above 0, at most 0.5 (default 0.5, the iris fills the map; Character Creator's eye maps: 0.123) |
| `scleraMap` | The white of the eye as a picture, drawn in the eye's own frame (u round the axis from its right toward its up, v from the cornea's pole back, as `scleraTexture` bakes it), so it turns with `follow` (default none) |
| `scleraNormalMap` | Tangent-space normals in the same layout, turning with the eye too (default none) |
| `scleraNormalScale` | Strength of `scleraNormalMap`, 0 to 2 (default 1) |
| `irisColor` | Linear colour of the iris; it multiplies `irisMap`. Live on the feature (default a grey blue, or white with an `irisMap`: the picture holds its own colour) |
| `pupil` | Pupil radius as a share of the iris's radius, above 0, below 1. Live on the feature (default 0.3) |
| `irisRadius` | Iris radius as a share of the eyeball's radius (default 0.49) |
| `depth` | How far the iris sits behind the front of the eyeball, as a share of its radius (default 0.3, 3.6 mm of 12; 0.25 before 2026-11-18) |
| `corneaRadius` | Radius of the cornea's front as a share of the eyeball's, above 0, at most 1 (default 0.65, 7.8 mm of 12; 1 is the eyeball's own sphere, as before 2026-11-18) |
| `wetness` | How much of the tear film's reflection shows, 0 to 1; the smooth film covers the material's normal map on the white by the same share. Live on the feature (default 1, a healthy wet eye) |
| `ior` | Index of refraction of the cornea, which sets its reflection (F0), above 1, at most 3 (default 1.376) |
| `chamberIor` | Index of the aqueous humour behind the thin cornea, which sets how far the view and light rays bend toward the iris, above 1, at most 3 (default 1.336, Gullstrand) |
| `axis` | The way the eye looks, in the mesh's axes (default `[0, 0, 1]`) |
| `up` | The eye's up, in the mesh's axes: where the upper lid is, and the iris picture's up (default `[0, 1, 0]`) |
| `lid` | The upper lid, or `false` for a bare eyeball: `height` of its margin above the axis in radii, -1 to 1 (default 0.375, 4.5 mm of 12); `tilt`, its rise per radius toward the eye's right (`up` cross `axis`), -2 to 2 (default 0); `curve`, its fall toward the corners, the margin being height + tilt s + curve s^2 at s radii across, -2 to 2 (default -0.4); `depth`, how far it stands out from the ball in radii, above 0, at most 1 (default 1/6, 2 mm of 12) |
| `lowerLid` | The lower lid: `{height, tilt, curve, depth}` in radii (height negative, under the axis), or `false` (default height -0.45, tilt 0, curve 0.3, depth 1/6) |
| `lidFollow` | A function returning the lids' frame on every draw, a column-major 4x4 matrix in the mesh's axes as `follow` takes: the head's (the identity for a ball mesh that stays put) when the lid heights follow the gaze live (default none: the lids turn with `follow`) |
| `lashes` | The upper lash fringe, or `false` (default false; `addPerson` measures it): `reach`, how far the tips stand out along the axis from the margin's point on the ball, above 0, at most 2 radii; `lift`, the tips' height above the margin, -1 to 1 radii; `transmittance`, the share of light a ray crossing the fringe keeps, 0 to 1 (default 0.66). Needs a lid |
| `limbus` | How dark the limbal ring is where the cornea meets the white, 0 to 1. Live on the feature (default 0.6: in a close-up photograph of a living eye, Wikimedia Commons Human_eye_close_up.jpg, CC BY-SA 4.0, the ring keeps 0.44 of the white's light beside it, linear) |
| `limbusWidth` | Width of the ring at half its darkness, as a share of the iris's radius, above 0, at most 1 (default 0.12, 0.7 mm of a 5.85 mm iris radius, the same photograph's dark band) |
| `veins` | How strongly the conjunctival veins show on the white, 0 to 1, densest toward the corners and fading at the limbus. Live on the feature (default 0.35) |
| `meniscus` | Height of the tear meniscus, the wet strip on the lower lid's margin that catches a bright line, in eyeball radii, above 0, at most 0.2, or `false`. Only with a lower lid (default 0.25 / 12: 0.25 mm on a 12 mm eye, Savini et al. 2006) |
| `stroma` | Depth of the iris's deeper layer behind its front stroma, in eyeball radii, 0 to 0.2: crypts open onto it, refracted on its own, so the layers move apart with the view (default 0.45 / 12, the iris's thickness, Wang et al. 2011) |
| `crypts` | Share of the stroma open in crypts, 0 to 1, in three rows about the collarette (default 0.4 without `irisMap`, 0 with one: a photograph holds its own) |
| `center` | The centre of the eyeball, in the mesh's axes (default `[0, 0, 0]`) |
| `follow` | A function returning a column-major 4x4 matrix, read on every draw, that moves `center` and `axis` within the mesh: for an eyeball skinned to a joint, that joint's skin matrix (mesh inverse world x joint world x inverse bind), so the iris turns with the head (default none; `@margoengine/humans` `addPerson` and `personEye` set it) |

`feature.limbus`, `feature.veins`, `feature.pupil`, `feature.irisColor`, `feature.wetness` and, on an eye made with a
picture, `feature.irisMap` are live, and so are
`feature.lidHeight` and `feature.lowerLidHeight`, the margins' heights in radii: drive them with a blink or a squint and
the lid's shading moves with the lid (an eye made with `lid: false` throws on `lidHeight`).

```ts
import {eye} from 'margoengine/materials/eye';
const iris = eye({irisColor: [0.17, 0.27, 0.36], limbus: 0.7, veins: 0.5});
iris.lidHeight = 0.1; // half closed: the lid's ambient occlusion and shadow follow the margin
```

On an RTX A6000 the highlights land within a row of the formula on a flat stand-in and reach 0.117 of the 0.121 possible
on the real hair mesh of the Seed-san avatar, where turning the strands 90 degrees moves them completely (correlation
0.005). Skin matches the table within one percent and an 8-bit step on stand-in spheres of 5 mm and 2 m, and shows red past
the terminator on the avatar's head, where plain shading is black. The pupil's edges match a Snell trace within 1.5 pixels
on a stand-in sphere. The avatar has no eyeball, only a shallow iris plate on a sphere of about 65 mm and 6 percent off it;
with `center` and `axis` fitted to that plate the pupil sits on the axis and opens as it should.

Skin takes `EnvironmentLighting`'s diffuse light (`lighting.add(model)`) through its profile too: the scene's
spherical-harmonic irradiance blurred over a sphere of the pixel's curvature, which scales each band by the profile's
Legendre coefficient (`skinAmbientBands`, 1 on a flat surface; band 0 is kept, so a uniform room gives the albedo back),
with each colour read at its own normal as the sun's light is. Hair and eyes keep the plain model for ambient light.

```js
import { skinAmbientBands } from '@margoengine/materials/skin';

const bands = skinAmbientBands(); // 64 x 2 RGBA: band 1 and band 2 scales by curvature
console.log(bands[63 * 4], bands[(64 + 63) * 4]); // red at a 1 mm radius: both well below 1
```

Area lights, light probes, hemisphere and SH ambient lights and environment reflections keep the plain model. A shadow map cuts skin's bleed past the
terminator, because it multiplies the whole response. Light through thin skin comes from the sun only, outside its
shadow, and its depth is the painted one, not measured from a shadow map; `Clustered` lights do not pass through. `anisotropy` and a thin film are refused at the first draw. The skin
table's 64 columns blur the terminator by 0.016 of n.l in all three colours. Each is one more shader variant; cost not
timed. `eye()` on a mesh far from a sphere refracts by its own normals, so the iris bends with them.

#### Slider rows (`@margoengine/materials/settings`)

`MATERIAL_SETTINGS` lists skin's and the eye's controls in the shared row shape: `skin.melanin`, `skin.melaninBlend`,
`skin.hemoglobin`, `skin.oxygenation` (null keeps the published profile), `skin.thickness`, and `eye.pupil`,
`eye.irisColor`, `eye.wetness` (live), `eye.corneaRadius`, `eye.depth`, `eye.irisRadius`, and the live
[interior mapping](#rooms-behind-windows-optional-interior-mapping) rows `interior.*`. `skinFromSettings` and
`eyeFromSettings` build features from them, and `applyEyeSettings` writes the live eye rows on a feature, so the next frame
draws them.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh } from 'margoengine/materials';
import { applyEyeSettings, eyeFromSettings, skinFromSettings } from 'margoengine/materials/settings';
import { skinColor } from 'margoengine/materials/skin';
import { sphereGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const values = { 'skin.melanin': 0.05, 'eye.pupil': 0.35 };
const face = new PbrMaterial({ color: [...skinColor({ melanin: 0.05 }), 1], features: [skinFromSettings(values)] });
createMesh(engine, sphereGeometry(0.08, 64, 48), face);
const iris = eyeFromSettings(values);
createMesh(engine, sphereGeometry(0.012, 64, 48), new PbrMaterial({ color: [0.9, 0.88, 0.85, 1], roughness: 0.4, features: [iris] }));
applyEyeSettings(iris, { 'eye.pupil': 0.5, 'eye.wetness': 0.8 }); // in the dark, and a little dry
```

#### On a loaded glTF model

A model from `loadGLTF` takes the same features through `install(model, {features})`, by glTF material name. Each
named material keeps its maps, factors and alpha mode, live, and skinned, morphed and instanced primitives keep their
deformation, so a rigged character exported from Blender gets skin on its face, hair on its strands and eyes on its
eyeballs with no change to the file: a person exported with materials named Skin, Hair and Eye takes
`{ Skin: [skin()], Hair: [hair({ direction: 'v' }), alphaHash()], Eye: [eye()] }`. `dispose()` gives the materials
back as they were. The Khronos Fox sample has one skinned material, `fox_material`:

```ts
import { Engine } from 'margoengine/core';
import { Animation } from 'margoengine/animation';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { install } from 'margoengine/materials';
import { hair } from 'margoengine/materials/hair';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const fox = await loadGLTF(engine, '/Fox.glb');
const fur = install(fox, { features: { fox_material: [hair({ direction: 'v' })] } });
const animation = Animation.attach(fox);
animation.play(0); // the fur keeps its sheen as the joints move it
fur.dispose(); // the file's own material again
```

A name the model does not have throws and lists the names it has; a material holds one feature of each kind, and a
second installation with features on the same material throws until the first is disposed. A feature runs after any
shading hook the material already has. `alphaHash()` on an OPAQUE material makes it MASK at the feature's `cutoff`
(and OPAQUE with its own cutoff again on dispose), keeps a MASK material's own cutoff, and leaves a BLEND material
blending; shadow casters cut by the same hash. The features need a lit material: a `KHR_materials_unlit` one (a VRM's
MToon, for instance) is refused at the first draw. A materials mesh lists its features in `Material.features` instead.
On a skinned primitive `eye()` and a mesh-axis `hair()` direction move with a joint through their `follow` option (the
joint's skin matrix, read on every draw); without it they stay where the bind pose put them while the joint turns.
`@margoengine/humans` `addPerson` passes the joint that carries most of the primitive's weight.

`installModelFeatures(model, [[record, features], ...])` does the same for chosen material records instead of names,
and installs none of the model's glTF material extensions: for unnamed materials, or a copy of a record that one
primitive draws alone (so per-instance attributes are that primitive's own, as `@margoengine/lightmap/apply` does for
instanced glTF nodes). Each record must be one a primitive of the model draws, once; everything is checked before any
record changes, and `dispose()` gives the records their own hooks back.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { installModelFeatures } from 'margoengine/materials';
import { materialPlugin } from 'margoengine/materials/plugins';

const engine = await Engine.create(document.querySelector('canvas')!);
const sign = await loadGLTF(engine, '/sign.glb');
const glow = materialPlugin({ name: 'glow', uniforms: { gain: 0.2 }, surface: 's.emissive += s.base.rgb * glow.gain;' });
// The first primitive alone: a copy of its record takes the plugin; others drawing the same material do not.
const primitive = sign.primitives[0];
primitive.material = { ...primitive.material };
const lit = installModelFeatures(sign, [[primitive.material, [glow]]]);
lit.dispose();
```

On an RTX A6000, on WebGPU and the WebGL2 layer, a sphere skinned to one joint with a morph target and deformed by
`Animation` draws the same picture, to the 8-bit level, with each of `skin()`, `hair()` and `eye()` installed by name as
the same sphere and values drawn as a `PbrMaterial` with the feature, with the joint moved for `skin()` and `eye()` and
turned 90 degrees for a mesh-axis `hair()` with `follow` (143 levels off without it); without the
features and after `dispose()` it draws plain glTF exactly.

### Object-space normal maps (`@margoengine/materials/object-normal`)

`objectNormal()` reads `normalMap` as an object-space map: RGB is the normal in the mesh's own axes (0.5 at zero), the
format many bakers and photogrammetry tools emit for rigid props. The map replaces the vertex normal and needs no
tangents. The mesh's rotation, non-uniform scale, mirroring and instance matrices all carry it to world space.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh, loadTexture } from 'margoengine/materials';
import { objectNormal } from 'margoengine/materials/object-normal';
import { sphereGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const normalMap = await loadTexture('/scan-normals.png', { colorSpace: 'linear' });
const scan = new PbrMaterial({ normalMap, features: [objectNormal({ up: 'z' })] });
const statue = createMesh(engine, sphereGeometry(1), scan);
statue.root.setQuaternion([0, 0.38, 0, 0.92]); // the lighting turns with the statue
```

`up: 'z'` reads a map baked in Z-up axes (Blender, 3ds Max, most photogrammetry tools) on a mesh exported Y-up, as glTF
is: x, y, z become x, z, -y. The default `'y'` reads the map in the mesh's own axes. `normalScale` runs from the vertex
normal (0) to the map's (1). Without a `normalMap` the feature does nothing.

The map follows rigid transforms only: a skinned or morphed mesh, or a `BatchedMesh` item with a matrix of its own,
keeps the bind pose's normals, and `triplanar` has no meaningful projection of it. Clearcoat keeps its own tangent-space
`clearcoatNormalMap`.

### Shell fur (`@margoengine/materials/fur`)

`createFur(engine, geometry, options)` draws `shells` copies of a mesh (default 24, 2 to 128), each pushed out along its
normal and cut into strands, parented to `fur.root`. The shells share the geometry and textures and keep every PBR
option of `PbrMaterial`. Controls, all live on each shell's `material.fur`: `length` 0.1 mesh units, `density` 64 strand
cells per UV unit, `coverage` 0.65 of a cell at the root, `gravity` [0, -0.3, 0] and `wind` [0, 0, 0] (bends relative
to `length`), `windFrequency` 1 cycle a second, `time` 0, `seed` 1, `rootShade` 0.35. `setTime(seconds)` moves the wind
(identical time and transforms give identical pictures) and `setOptions` checks every value before changing any shell.

```ts
import { Engine } from 'margoengine/core';
import { createMesh, Material } from 'margoengine/materials';
import { createFur } from 'margoengine/materials/fur';
import { sphereGeometry } from 'margoengine/geometry';
import { Shadows } from 'margoengine/shadows';
import { TAA } from 'margoengine/taa';

const engine = await Engine.create(document.querySelector('canvas')!, {
  camera: { position: [2, 1.2, 4], target: [0, 0, 0] },
});
const fur = createFur(engine, sphereGeometry(1, 24, 16), {
  shells: 16, color: [0.7, 0.4, 0.1], roughness: 0.8,
  fur: { length: 0.3, wind: [0.5, 0, 0], windFrequency: 0.5 },
});
const wall = createMesh(engine, {
  positions: [-4, -4, -2, 4, -4, -2, 4, 4, -2, -4, 4, -2], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
  uvs: [0, 0, 1, 0, 1, 1, 0, 1], indices: [0, 1, 2, 0, 2, 3],
}, new Material({ roughness: 1 }));
const shadows = Shadows.attach(engine, { bounds: { min: [-4, -4, -3], max: [4, 4, 3] } });
shadows.add(wall);
for (const shell of fur.shells) shadows.add(shell);
TAA.attach(engine);
let seconds = 0;
engine.onFrame((_, delta) => fur.setTime((seconds += delta)));
```

Shadows, contact shadows, selection and depth passes cut the same strands, and TAA draws their motion, wind included
(last frame's fur block runs the move again). A `displacementMap` on the shells moves them first and the fur on top of
it, in the colour pass and in the casters alike. `fur.dispose()` releases every shell and material.

### Layered materials and detail maps

`@margoengine/materials/layered` blends full material layers over a material, for rock under moss under snow or paint
over metal, and adds tiled detail for close-ups. The material is the bottom layer; each layer's colour, roughness,
metalness and normal mix over what is under it, in order, in every pass.

```ts
import { PbrMaterial, Texture } from '@margoengine/materials';
import { layered } from '@margoengine/materials/layered';

const pixel = (r: number, g: number, b: number) =>
  new Texture({ data: new Uint8Array([r, g, b, 255]), width: 1, height: 1 }, { wrapS: 'repeat', wrapT: 'repeat' });
const snow = layered({
  layers: [
    { color: [0.2, 0.4, 0.1], roughness: 0.9, mask: pixel(128, 0, 0) },
    { color: [1, 1, 1], roughness: 0.6, mask: pixel(0, 200, 0), maskChannel: 'g', heightMap: pixel(180, 0, 0) },
  ],
  detail: { map: pixel(120, 120, 120), tiling: [16, 16], strength: 0.5 },
});
export const rock = new PbrMaterial({ color: [0.4, 0.38, 0.36, 1], features: [snow] });
snow.layers[1].opacity = 0.5; // numbers stay live, with no new shader
```

A layer's weight is `opacity` (default 1) times its `mask` channel (default red, read without tiling) times its
`vertexChannel` colour, in any mix. With a `heightMap` that weight becomes a height blend: high points show first and
`heightContrast` (default 0.1) sets the edge width. A vertexChannel stops the vertex colours tinting the surface; their
alpha still counts. Maps are `map` (sRGB), `normalMap` with `normalScale` (default 1), `metalRoughnessMap` (green
roughness, blue metalness, times `roughness` default 1 and `metalness` default 0); `tiling` default [1, 1], `offset`
default [0, 0], `texCoord` default 0. A map may be `{texture, layer}` of a `'2d-array'` Texture, so one array holds many
layers. `detail` takes `map` (linear, 0.5 grey changes nothing), `normalMap`, `tiling` (default [8, 8]), `texCoord`
and `strength` (default 1). A tiled map must be a Texture made with `wrapS: 'repeat'` and `wrapT: 'repeat'`; a clamped
one is refused, because it would smear past its first tile. `blend` (default `'mix'`, fixed at creation) set to
`'multiply'` multiplies the colour under the layer by `color` times `map`, and its opacity by the map's alpha, by the
weight: the 3MF `multiproperties` multiply blend, which `create3MFMesh` from `@margoengine/loaders/threemf-mesh` uses.
Every blend runs in linear light.

`under` (fixed at creation, default none) lays the whole stack on a surface, as a 3MF `multiproperties` lies on its base
or composite material (3MF Materials and Properties Extension 1.2.1, chapter 5). The layers then gather an alpha of
their own: a layer's alpha is its weight times its map's alpha, a mix layer gives `rgb = new * alpha + rgb * (1 - alpha)`
and `alpha = new alpha + alpha * (1 - new alpha)`, and a multiply layer multiplies both. The result goes over the
surface by that alpha, and the surface's opacity is the result's. Four numbers (linear colour and opacity) make that
colour the surface, and the stack starts from the vertex colour and its alpha; `'vertex'` makes the vertex colour the
surface, and the stack starts from the first layer's colour and alpha, whatever its blend.

```ts
import { PbrMaterial, Texture } from '@margoengine/materials';
import { layered } from '@margoengine/materials/layered';

const decal = new Texture({ data: new Uint8Array([200, 30, 30, 128]), width: 1, height: 1 });
// A half see-through red decal over a grey surface: half red, half grey.
export const plate = new PbrMaterial({ features: [layered({ layers: [{ map: decal }], under: [0.5, 0.5, 0.5, 1] })] });
// The same decal over the mesh's vertex colours.
export const painted = layered({ layers: [{ map: decal }], under: 'vertex' });
```

Limits: 8 layers and 9 distinct textures per feature (a Texture used twice in the same colour space counts once). Maps
are fixed at creation; numbers stay live. Layer normals use the surface's own tangent frame, which comes from the UVs
when the geometry has no tangents.

### Retroreflection (`@margoengine/materials/retroreflection`)

`retroreflection()` sends part of a surface's light back toward its source, as road signs, safety vests, number plates
and reflective paint do: brightest where the light sits at the eye (a headlight, a camera flash), dim from the side.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh } from 'margoengine/materials';
import { retroreflection } from 'margoengine/materials/retroreflection';
import { planeGeometry } from 'margoengine/geometry';

const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const sheeting = retroreflection({ strength: 0.8, roughness: 0.15 });
createMesh(engine, planeGeometry(2, 2), new PbrMaterial({ color: [0.8, 0.05, 0.03, 1], features: [sheeting] }));
sheeting.strength = 0.4; // live
sheeting.color = [1, 0.9, 0.7]; // live: assign a new array
```

| Option | Meaning |
| --- | --- |
| `strength` | Share of the surface that retroreflects, 0 to 1: the material is `(1 - strength) x base + strength x retro lobe` (default 0.5). Live |
| `roughness` | Perceptual roughness of the retro lobe, 0 to 1, drawn no lower than 0.045: how widely the return spreads (default 0.2). Live |
| `color` | Linear reflectance of the retro lobe, three numbers 0 to 1; the material's `color` and `map` multiply it (default `[1, 1, 1]`). Live |

The lobe is the Minimal Retroreflective Microfacet model (Portsmouth, Raab, Belcour and Liu, JCGT 15(1), 2026,
https://arxiv.org/abs/2606.08739): GGX evaluated with the view direction mirrored about the normal, which gives the
back-vector lobe Belcour et al. fitted to measured retroreflectors (JOSA A 31(12), 2014,
https://doi.org/10.1364/JOSAA.31.002561). It is reciprocal and, like the forward lobe, never returns more light than it
takes, so the mix is bounded too. It follows the surface's normal map, answers the sun, `Clustered` point, spot and
directional lights and image-based lighting, works on a loaded glTF model through `install(model, {features})`, and is
saved by `/serialization`. Like `hair()` and `eye()` it needs a `PbrMaterial` without anisotropy or a thin film.

### Material plugins (`@margoengine/materials/plugins`)

`materialPlugin()` adds your WGSL to the stock PBR shader at named points, with your own uniforms and textures, as a shader hook
or material plugin extends a built-in material in other web engines. Put plugins in a material's
`features` (`PbrMaterial` or any class of this package); several run in list order, and the material keeps all of its
own maps, options, lighting, shadows and instancing.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh } from 'margoengine/materials';
import { materialPlugin } from 'margoengine/materials/plugins';
import { planeGeometry } from 'margoengine/geometry';

const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const ripple = materialPlugin({
  name: 'ripple',
  uniforms: { time: 0, height: 0.05, tint: [0.2, 0.5, 1] },
  vertex: 'position += normal * ripple.height * sin(position.x * 8.0 + ripple.time);',
  surface: 's.base = vec4f(s.base.rgb * ripple.tint, s.base.a); s.roughness = 0.2;',
});
const rim = materialPlugin({
  name: 'rim',
  uniforms: { strength: 0.5 },
  light: 'color += vec3f(rim.strength) * pow(1.0 - max(dot(s.n, v), 0.0), 3.0);',
});
createMesh(engine, planeGeometry(2, 2, 32, 32), new PbrMaterial({ features: [ripple, rim] }));
engine.onFrame((_, delta) => {
  ripple.uniforms.time += delta; // live from the next frame
});
```

| Point | Runs | Your WGSL edits | It may read |
| --- | --- | --- | --- |
| `vertex` | in mesh space, before the model and instance matrices, in the colour pass and in every depth pass (shadows, picking, TAA velocity) | `var position: vec3f`, `var normal: vec3f` | the plugin's uniforms and textures (`textureSampleLevel`) |
| `surface` | after the material's maps, before lighting and before the face and alpha tests, in every pass | `var s: Surface`: `base` (linear RGBA), `n` (world normal), `roughness`, `metal`, `occlusion`, `emissive` | `i: Out` (`position` and `normal` in world space, `color`, `uv` on textured meshes) |
| `light` | after all light is summed (sun, `Clustered` lights, image light, emission), before an `envMap` combine, fog and tone mapping | `var color: vec3f` (linear radiance) | `i`, `s`, `v` (unit vector to the eye) |
| `output` | last, before the pass writes | `var color: vec3f` (display-encoded when the engine tone-maps in the shader, linear when a post chain does) | `i`, `s`, `v` |

| Option | Meaning |
| --- | --- |
| `name` | Required. Letters and digits, starting with a letter, not a WGSL keyword or a name the PBR shader uses. Uniforms read as `<name>.<uniform>`, textures as `<name>_<texture>` with `<name>_<texture>Sampler`. A material holds one plugin of each name |
| `uniforms` | Live values by name: a number is an `f32`, 2 to 4 numbers a `vec2f` to `vec4f` (default none). Assign `plugin.uniforms.k = v` (same size) or write an array uniform's elements in place. TypeScript keeps the declared kind: a number uniform reads as `number`, an array as `Float32Array`, and an undeclared name is an error |
| `textures` | Up to 4 filterable Textures by name (default none); a Texture's own colour space wins, sRGB otherwise. Live: assign another Texture of the same dimension |
| `declarations` | Module-scope WGSL helpers; prefix their names with the plugin's name (default none). They may not declare bindings |
| `instanceAttributes` | Per-instance values from `instanceAttributes()` (default none), read at every point as `<name>_<attribute>`: see [Per-instance attributes](#per-instance-attributes-margoenginematerialsinstance-attributes) |
| `vertex`, `surface`, `light`, `output` | The WGSL of each point, the body of a function (at least one) |

The WGSL and names are fixed at creation and checked then: `TypeError` for an unknown option, an unusable name, a point
that is not text or a texture that is not a Texture, `RangeError` for a non-finite uniform or more than 4 textures. Each
message links to https://margoengine.com/errors#material-plugins. A material takes up to 8 plugins (`RangeError` on
its first draw past that), and a shader that lacks a point (a mismatched gltf/pbr version, or `light` on a material
whose shader has no lighting sum) throws a `MargoError` `'unsupported'`. Errors inside your WGSL are WebGPU's own: a
validation error when the shader first draws. A material without plugins keeps its shader text, bindings and uniforms
exactly. The composed shader is cached by the plugins in the list and their order; changing a uniform or texture never
recompiles. Plugins also work on a loaded glTF model through `install(model, {features})`, and on `WgslMaterial`
(after its `shade`). Saving: pass `materialPluginCodec` in `codecs` to `captureMaterialLibrary` and
`restoreMaterialLibrary`; it stores the WGSL, the current uniforms and the textures. Without it a capture refuses the
plugin rather than drop it. A plugin's GPU buffers go when the last material using it drops it, and a restored device
gets new ones with the current values. On `UnlitMaterial`, `NormalMaterial` and `MatcapMaterial` the `vertex`,
`surface` and `output` points run; `light` has no light to edit.

### Per-instance attributes (`@margoengine/materials/instance-attributes`)

Besides its matrix, tint and UV transform, each instance can carry your own values. `instanceAttributes(capacity,
attributes)` declares them, a material plugin reads them in its WGSL, and you set them per instance or as a whole
buffer, in place, while the scene runs.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createInstancedMesh } from 'margoengine/materials';
import { materialPlugin } from 'margoengine/materials/plugins';
import { instanceAttributes } from 'margoengine/materials/instance-attributes';
import { boxGeometry } from 'margoengine/geometry';

const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas, { camera: { position: [0, 30, 70], target: [0, 0, 0] } });
const count = 400;
const data = instanceAttributes(count, {
  lift: 'f32',
  glow: { type: 'color', default: '#000000' },
});
const swarm = materialPlugin({
  name: 'swarm',
  instanceAttributes: data,
  vertex: 'position.y += swarm_lift;', // before the instance matrix, in the colour pass and every depth pass
  surface: 's.emissive += swarm_glow;',
});
const boxes = createInstancedMesh(engine, boxGeometry(1, 1, 1), new PbrMaterial({ features: [swarm] }), count);
const matrices = new Float32Array(count * 16);
for (let i = 0; i < count; i++)
  matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 20) * 2 - 19, 0, Math.floor(i / 20) * 2 - 19, 1], i * 16);
boxes.instances.setMatrices(0, matrices);
data.set('glow', 21, '#ff8030'); // one instance
let time = 0;
const lift = data.array('lift'); // the whole attribute, live: write it in place, then say what changed
engine.onFrame((_, delta) => {
  time += delta;
  for (let i = 0; i < count; i++) lift[i] = Math.sin(time * 2 + i * 0.3);
  data.update('lift');
});
engine.start();
```

| Type | WGSL | Floats | Default |
| --- | --- | --- | --- |
| `'f32'` | `f32` | 1 | 0 |
| `'vec2f'`, `'vec3f'`, `'vec4f'` | the same | 2, 3, 4 | zeros |
| `'color'` | `vec3f`, linear | 3 | white `[1, 1, 1]`; `set` takes any colour (sRGB hex, CSS, linear `[r, g, b]`) |
| `'mat3x3f'`, `'mat4x4f'` | the same, column-major | 9, 16 | identity |

An attribute is written as its type or as `{type, default}`. Whole numbers up to 2^24 are exact in an `f32`, so ids
and flags fit.

| Call | Does |
| --- | --- |
| `instanceAttributes(capacity, attributes)` | `capacity` rows (1 to 1,000,000) of 1 to 16 attributes named with letters and digits; both fixed |
| `set(name, i, value)` / `get(name, i, out?)` | One instance. A refused value writes nothing |
| `setBuffer(name, values, start = 0)` | Bulk: flat values for the rows from `start`, checked once and uploaded as one range (colours as linear RGB) |
| `array(name)` then `update(name?, start = 0, count?)` | The live `Float32Array` of one attribute (`capacity` rows): write it directly (unchecked), then mark the rows; `update()` marks everything |
| `reset(name?, i?)` | Back to the default, one attribute or all, one instance or all |
| `capacity`, `types` | What was declared |
| `dispose()` | Frees the GPU buffers; drop the plugins that read it first |

Only the edited rows of each attribute are uploaded, at the next draw; an unchanged set uploads nothing. Row `i` is
instance `i` (`mesh.instances`, `PBRInstances`, a glTF loaded with `EXT_mesh_gpu_instancing`): the data belongs to the
material, so meshes that share the material share the values, and meshes that need their own take their own plugin and
set. A mesh without instances reads row 0. An instance at or past `capacity` reads the defaults. Several plugins may
read one set, and one material may take several sets (one storage buffer each, of WebGPU's 8 per shader stage).

The values are read in the colour pass and, for a `vertex` point, in shadows (cascaded, virtual, local and
clustered), contact shadows and GPU picking of plain meshes, so what they move casts and picks where it draws. A
device restore uploads them again. `@margoengine/culling` `CulledModels` and `FrontToBack` leave such instances in
their own rows (drawn unculled and unsorted), since reordered rows would swap their values. TAA gives each instance
its own motion from its rows (`@margoengine/taa`, "Instances that move"). Not covered: GPU picking of instanced meshes tests the unmoved instances, mesh `bounds`, CPU
raycasts, occluder depth, path tracing and exporters do not see what a shader moves or the values, and core meshes
(`createStage` boxes, core `PbrMaterial`) do not take material plugins. Errors are `TypeError`, `RangeError` or
`MargoError` `'disposed'` / `'unsupported'` with https://margoengine.com/errors#instance-attributes. Saving: pass
`instanceAttributesCodec` with `materialPluginCodec` in `codecs`.

The vertex shader fetches the values by instance index (B. Dudash, [Animated Crowd
Rendering](https://developer.nvidia.com/gpugems/gpugems3/part-i-geometry/chapter-2-animated-crowd-rendering), GPU Gems
3, 2007; F. Carucci, [Inside Geometry
Instancing](https://developer.nvidia.com/gpugems/gpugems2/part-i-geometric-complexity/chapter-3-inside-geometry-instancing),
GPU Gems 2, 2005).

### Bending along a curve on the GPU (`@margoengine/materials/curve-flow`)

`curveFlow(flow)` bends a mesh along a curve in the vertex shader: a train on its track, a snake, text along a path, a
pipe. `flow` is a `CurveFlow` from `@margoengine/geometry/flow`; its frames go to a small float texture once, and the
plugin maps each vertex exactly as `flow.deform()` does on the CPU, normals included. Sliding the mesh along the curve
is one uniform write per frame, with no geometry rebuilt or uploaded, and the bend shows in the colour pass and every
depth pass (shadows, picking, TAA velocity).

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createMesh } from 'margoengine/materials';
import { curveFlow } from 'margoengine/materials/curve-flow';
import { boxGeometry, CatmullRomCurve3 } from 'margoengine/geometry';
import { CurveFlow } from 'margoengine/geometry/flow';

const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas, { camera: { position: [0, 12, 18], target: [0, 0, 0] } });
const track = new CatmullRomCurve3([[-8, 0, 0], [-3, 2, -5], [3, 0, 4], [8, 1, 0]], true);
const flow = new CurveFlow(track, { closed: true, lockUp: true });
// A long box with plenty of segments along x, so it can follow the bends.
const train = boxGeometry(6, 1, 1.2, 96, 2, 2);
const bend = curveFlow(flow, { offset: 0 });
createMesh(engine, train, new PbrMaterial({ color: '#c0402a', features: [bend] }));
engine.onFrame((_, delta) => {
  bend.uniforms.offset += delta * 4; // 4 units a second along the loop
});
engine.start();
```

| Option | Meaning |
| --- | --- |
| `axis` | Local axis that runs along the curve: `'x'` (default), `'y'` or `'z'`. Local +y stays up (+z when `axis` is `'y'`), as in `CurveFlow.deform`. Fixed at creation |
| `offset` | Distance along the curve of local 0 (default 0). Live: `plugin.uniforms.offset` |
| `scale` | Stretch along the curve (default 1, not 0). Live: `plugin.uniforms.scale` |
| `fit` | `[low, high]`, the mesh's extent along `axis`: maps it onto the whole curve, `CurveFlow.deform`'s `fit`, with `offset` and `scale` on top (default none) |
| `name` | Plugin name (default `'curveflow'`); give two flows on one material different names |

`plugin.setFlow(otherFlow)` bends along another curve from the next frame (the same texture is rewritten when the
frame count matches), and `plugin.dispose()` frees the frame texture once no material uses the plugin. The curve's
frames, closed loops and `lockUp` come from `CurveFlow` itself. A `CurveFlow` of 1 to 8,191 segments fits (one texel
column per frame); more throws `RangeError`. Errors are `TypeError` or `RangeError` with
https://margoengine.com/errors#curve-flow.

Limits: only vertices move, so a mesh needs enough segments along `axis` to follow the bends; the vertex tangent (for
normal maps) is not bent, so use `flow.deform()` on the CPU for a normal-mapped mesh; mesh `bounds`, CPU raycasts and
exporters see the unbent mesh, so give a culled mesh bounds that cover the curve or turn culling off for it.

The deformation and its normals follow A. H. Barr, [Global and Local Deformations of Solid
Primitives](https://doi.org/10.1145/800031.808573) (SIGGRAPH 1984): points go through the deformation and normals
through the inverse transpose of its Jacobian. The frames are rotation minimizing, after W. Wang, B. Juttler, D. Zheng
and Y. Liu, [Computation of Rotation Minimizing Frames](https://doi.org/10.1145/1330511.1330513) (ACM TOG 27(1), 2008),
tabulated by arc length and interpolated between samples as in J. Bloomenthal, "Calculation of Reference Frames along
a Space Curve" (Graphics Gems, 1990). The GPU check `npm run test:gpu:curve-flow --workspace packages/materials`
compares the GPU bend with `flow.deform()` pixel for pixel on WebGPU and the WebGL2 layer.

### Many instances along curves (`@margoengine/materials/instanced-curve-flow`)

`instancedCurveFlow(flows, capacity)` is the same bend for an instanced mesh: each instance picks one of the curves and
its own place on it, in one draw call. Traffic on several roads, a shoal on its paths, packets along the wires of a
diagram. Moving instances uploads only their rows, and each instance's matrix still applies after the bend, so
instances can also be placed, turned, scaled and tinted.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createInstancedMesh } from 'margoengine/materials';
import { instancedCurveFlow } from 'margoengine/materials/instanced-curve-flow';
import { boxGeometry, CatmullRomCurve3 } from 'margoengine/geometry';
import { CurveFlow } from 'margoengine/geometry/flow';

const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas, { camera: { position: [0, 16, 20], target: [0, 0, 0] } });
const ring = (radius: number, height: number) =>
  new CurveFlow(
    new CatmullRomCurve3([[radius, height, 0], [0, height + 1, radius], [-radius, height, 0], [0, height, -radius]], true),
    { closed: true, lockUp: true },
  );
const roads = [ring(6, 0), ring(10, -1)];
const cars = instancedCurveFlow(roads, 40);
createInstancedMesh(engine, boxGeometry(1.2, 0.5, 0.6, 24, 1, 1), new PbrMaterial({ features: [cars] }), 40);
for (let i = 0; i < 40; i++) {
  cars.setCurve(i, i % 2);
  cars.setProgress(i, Math.floor(i / 2) / 20); // spread evenly, whatever the road's length
}
const offsets = cars.instanceAttributes.array('offset'); // distance along each car's road
engine.onFrame((_, delta) => {
  for (let i = 0; i < 40; i++) offsets[i] += delta * (2 + (i % 5)); // each car at its own speed
  cars.instanceAttributes.update('offset');
});
engine.start();
```

| Option | Meaning |
| --- | --- |
| `axis`, `fit`, `name` | As in `curveFlow()`; `fit` maps the mesh onto each instance's whole curve |
| `offset` | Distance added to every instance (default 0). Live: `plugin.uniforms.offset` |
| `progress` | Fraction of its own curve added to every instance (default 0; 1 is once along it). Live: `plugin.uniforms.progress` |
| `scale` | Stretch along the curves (default 1, not 0). Live: `plugin.uniforms.scale` |
| `wrap` | Distances wrap on every curve, open ones too (default false: a curve wraps when its `CurveFlow` is closed; past the ends of an open curve the mesh carries on straight) |

| Member | What it does |
| --- | --- |
| `setCurve(i, curve)` | Puts instance `i` on another curve; its offset and progress stay |
| `setOffset(i, distance)`, `setProgress(i, fraction)` | The instance's place: the two add up |
| `instanceAttributes` | The `curve`, `offset` and `progress` rows of every instance (`/instance-attributes`): `setBuffer`, or `array()` with `update()` |
| `curveCount`, `curveLength(curve)` | Curves held and their lengths |
| `setFlow(curve, flow)` | Replaces one curve from the next frame |
| `dispose()` | Frees the frame texture and instance rows once no material uses the plugin |

The comparison with the flow API of other libraries is in [docs/physics-migration.md](../../docs/physics-migration.md).

Limits: 1 to 2,048 curves (four rows of one float texture each, as wide as the longest curve's frames: 64 bytes per
frame per curve) and the instance count of `instanceAttributes()`. The other limits of `curveFlow()` apply. The frames
and instance choices are read in the vertex shader from a texture and per-instance rows, the layout of B. Dudash,
[Animated Crowd
Rendering](https://developer.nvidia.com/gpugems/gpugems3/part-i-geometry/chapter-2-animated-crowd-rendering) (GPU Gems
3, 2007), with curve frames in place of bone frames. The GPU check `npm run test:gpu:curve-flow --workspace
packages/materials` compares every instance with `flow.deform()` on WebGPU and the WebGL2 layer.

### Macro variation (`@margoengine/materials/macro`)

`macroVariation()` changes a surface's colour and roughness slowly over tens of metres, so a paint or plate texture
that repeats every few metres does not read as one stamp across a long hull, wall or deck. It is a material plugin
(feature name `plugin:macroVariation`), so it goes in `features` on any lit material, or onto a loaded glTF model by
material name with `install`.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { install } from 'margoengine/materials';
import { macroVariation } from 'margoengine/materials/macro';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const ship = await loadGLTF(engine, '/Fox.glb');
const paint = macroVariation({ size: 40, colour: 0.15, roughness: 0.1 });
const installed = install(ship, { features: { fox_material: [paint] } });
paint.uniforms.colour = 0.2; // live from the next frame
installed.dispose();
```

`size` (default 40 m, above 0) is the largest variation; octaves at a quarter and a sixteenth of it are summed with
weights 4 : 2 : 1. The base colour is multiplied by `1 + colour x n` (`colour` default 0.15, 0 to 1) and `roughness`
(default 0.1, 0 to 1) adds `roughness x n'` with a second, independent noise, clamped to 0.02 to 1, where n and n' run
from -1 to 1. The noise is in world space until `follow(worldMatrix)` (16 numbers, column major) puts it in a node's
own space: call it when the node moves, each frame for a ship at sea, so the pattern stays on the steel. The noise is
Perlin's quintic-faded lattice noise (Perlin 2002, "Improving Noise", https://doi.org/10.1145/566654.566636) over the
pcg3d hash (Jarzynski and Olano 2020, "Hash Functions for GPU Rendering", JCGT 9(3),
https://jcgt.org/published/0009/03/02/), summed in octaves as in Musgrave's fBm (Ebert et al. 2003, "Texturing and
Modeling: A Procedural Approach") and Lagae et al. 2010 ("A Survey of Procedural Noise Functions",
https://doi.org/10.1111/j.1467-8659.2010.01827.x). A scene record lists it under the material's `features`.

### Soot and presets (`@margoengine/materials/soot`, `/presets`)

`soot()` darkens a surface where a fire's smoke reaches it and returns a `layered()` layer, so firelight, shadows and
every other light reach the soot as they reach the stone under it. One call per face: a back or side wall, the
mantel's underside, the floor around the hearth. `/presets` holds plain `PbrMaterial` options for the same scene.

```ts
import { PbrMaterial } from '@margoengine/materials';
import { layered } from '@margoengine/materials/layered';
import { hearthstone, tarnishedCopper } from '@margoengine/materials/presets';
import { soot, sootDecal } from '@margoengine/materials/soot';

const fire = { fire: [0, 0.05, 0] as const, width: 0.6 };
// Each face in world space: the point at uv (0, 0) and the world vectors to uv (1, 0) and uv (0, 1).
const backWall = soot(fire, { origin: [-0.7, 0, -0.35], u: [1.4, 0, 0], v: [0, 1.8, 0] });
const mantelUnderside = soot(fire, { origin: [-0.9, 0.95, 0.25], u: [1.8, 0, 0], v: [0, 0, -0.35] });
const floor = soot(fire, { origin: [-1, 0, 1], u: [2, 0, 0], v: [0, 0, -1.4] });
export const wall = new PbrMaterial({ ...hearthstone, features: [layered({ layers: [backWall] })] });
export const mantel = new PbrMaterial({ ...hearthstone, features: [layered({ layers: [mantelUnderside] })] });
export const hearth = new PbrMaterial({ ...hearthstone, features: [layered({ layers: [floor] })] });
export const kettle = new PbrMaterial({ ...tarnishedCopper });
// Or a multiply decal for @margoengine/post/decals (give Decals a soot atlas from procedural/textures-pbr).
const decal = sootDecal(fire, [0, 0, -1]);
console.log(decal.width.toFixed(2), decal.mode);
```

The plume is a buoyant plume's (Morton, Taylor and Turner 1956, https://doi.org/10.1098/rspa.1956.0011): its
half-width starts at `width / 2` (default width 0.6 m) and grows by `spread` per metre of height (default 0.12, which
is 6 x 0.1 / 5 for the paper's entrainment of about 0.1); the darkness on its axis falls as (b0 / b)^(5/3) from
`strength` (default 0.85) at the fire, and sideways as exp(-(r / b)^2), where r is the horizontal distance from the
axis. Below the fire's base a floor patch fades out over `floorDepth` (default 0.1 m). `sootDensity(source, point)`
gives the same number at any point. The face's `origin`, `u` and `v` must match how the mesh's UVs lie on it (the mask
is read with the layer's UV set, without tiling); `size` (default 64) sets the mask's texels per side. The layer's
`color` defaults to [0.03, 0.028, 0.026] linear and `roughness` to 0.95.

`sootDecal(source, direction, {height = 1.5, depth = 1})` returns a `'multiply'` decal into a wall behind or beside the
fire, from its base to `height` above it, 1.5 plume widths wide; its `rect` reads an atlas with the procedural `soot`
pattern's fire end at the bottom. Use it where a mesh's UVs do not suit a mask. Decals of `post/material-decals`
re-light with the sun and ambient only, so under firelight use `soot()` or these multiply decals.

| Preset | Colour (linear) | Roughness | Metalness | Provenance |
| --- | --- | --- | --- | --- |
| copper | `metal('copper')`: 0.922, 0.625, 0.521 | 0.3 | 1 | Measured, Johnson and Christy 1972 |
| tarnishedCopper | copper x 0.6 | 0.55 | 1 | Art default: an oxide film and smoke |
| iron | `metal('iron')`: 0.529, 0.514, 0.494 | 0.6 | 1 | Measured, Johnson and Christy 1974 |
| castIron | iron x 0.35 | 0.75 | 1 | Art default: blackened stove iron |
| soot | 0.03, 0.028, 0.026 | 0.95 | 0 | Art default: near-black, matte |
| hearthstone | 0.042, 0.036, 0.03 | 0.85 | 0 | Art default: smoke-dark stone |
| weatheredWood | 0.258, 0.205, 0.147 | 0.82 | 0 | Art default: grey, bleached wood (luminance 0.21; at 0.13 a moonlit log wall read black) |
| brick | `surface('brick')`: 0.210, 0.090, 0.057 | 0.85 | 0 | Measured, ECOSTRESS red clay bricks |

Presets are frozen objects; spread one into `new PbrMaterial({...preset, map})` and override what you need. Until
2026-11-28 copper and iron were the F0 figures of Hoffman's SIGGRAPH 2013 course notes and brick an art default; they
are now the library rows below.

### Measured materials library (`@margoengine/materials/presets`)

Eighty-one materials with their sources: metals as F0 from measured complex indices, clear dielectrics as measured
refractive indices and dispersion, everyday surfaces as albedo from measured reflectance spectra. Every row says
whether it is `measured` (converted here from a primary measurement), `derived` (computed from measured data through
a stated assumption, a fit, or a compiled database) or `art` (chosen by eye). Today: 58 measured, 22 derived, 1 art.

```ts
import { DIELECTRICS, METALS, dielectric, materialInfo, materials, metal, surface } from '@margoengine/materials/presets';

const gold = metal('gold', { roughness: 0.15 }); // PbrMaterial options: color is the linear F0, metalness 1
const wall = surface('limestone'); // measured albedo, metalness 0, ior of calcite
const pane = dielectric('windowGlass'); // white, metalness 0, ior 1.5234 (Rubin 1985)
const sea = materials.water; // every row at its default roughness, by name
console.log(gold.color, wall.color, pane.ior, sea.ior);
console.log(METALS.copper.n, METALS.copper.k); // complex index at 650, 550 and 450 nm
console.log(20 / (DIELECTRICS.diamond.abbe ?? Infinity)); // the transmission `dispersion` option for diamond
console.log(materialInfo('gold').provenance, materialInfo('gold').citation);
```

Spread any of them into `new PbrMaterial({...metal('brass'), map})` or `new Material({...})`. For glass and water add
transmission, for example `new Material({...dielectric('diamond'), transmission: {factor: 1, dispersion: 20 / 55.3}})`. `materialInfo(name)` returns the
row, its kind (`metal`, `dielectric` or `surface`), its provenance and its citation; `SOURCES` holds every citation.
Unknown names and roughness outside 0 to 1 throw `RangeError`.

How the values are made. Metals: F0 at normal incidence, ((n - 1)^2 + k^2) / ((n + 1)^2 + k^2), from each paper's
tabulated n and k (linear between table points), integrated to linear sRGB by `@margoengine/optics` SpectralIntegrator
(CIE 1931 fit of Wyman, Sloan and Shirley, JCGT 2(2), 2013, under a 6504 K black body, 380 to 780 nm in 5 nm steps).
Gold's red integrates to 1.025, outside sRGB, and is clamped to 1. Dielectrics: `ior` is n at the helium d line
(587.56 nm) from the paper's dispersion formula, and `abbe` is (nd - 1) / (nF - nC). Surfaces: the mean albedo of the
named ECOSTRESS samples through the same integrator. Roughness defaults and ranges are art: no source here measures
roughness. The source data sit in `test/fixtures` (one file per database, each with its source and licence in its
header), and `test/measured-library.test.js` recomputes every value from them: F0 and albedo within 0.002, n and k
within 0.1 percent, IOR within 1e-4, Abbe within 0.1. The GPU check
`npm run test:gpu:measured-library --workspace packages/materials` renders every row on a sphere under the studio
environment on WebGPU and on the WebGL2 layer and writes labelled sheets to `test-results/measured-library`.

Data sets and licences (see THIRD-PARTY-NOTICES.md): metal and dielectric constants are each paper's tables as
transcribed in the refractiveindex.info database (Polyanskiy, Scientific Data 11, 94, 2024; CC0 1.0); surface spectra
are the ECOSTRESS Spectral Library 1.0 (Meerdink et al. 2019; NASA JPL, free with citation); paper, tyre, porcelain,
egg shell, bone, the six skin types and the PET, polypropylene and PVC indices are rows of physicallybased.info
(Palmqvist; CC0 1.0), marked `derived` because that database compiles secondary sources. For skin under any light use
`@margoengine/materials/skin`, which is spectral and measured.

| Metal | F0 (linear) | n at 650, 550, 450 nm | k | Roughness | Provenance | Source |
| --- | --- | --- | --- | --- | --- | --- |
| gold | 1.000, 0.733, 0.366 | 0.156, 0.424, 1.383 | 3.602, 2.472, 1.915 | 0.2 | measured | Johnson and Christy 1972 |
| silver | 0.989, 0.984, 0.978 | 0.052, 0.060, 0.040 | 4.409, 3.597, 2.648 | 0.15 | measured | Johnson and Christy 1972 |
| copper | 0.922, 0.625, 0.521 | 0.238, 1.007, 1.240 | 3.626, 2.582, 2.393 | 0.3 | measured | Johnson and Christy 1972 |
| iron | 0.529, 0.514, 0.494 | 2.911, 2.950, 2.584 | 3.089, 2.932, 2.767 | 0.6 | measured | Johnson and Christy 1974 |
| nickel | 0.694, 0.642, 0.562 | 1.990, 1.921, 1.729 | 4.209, 3.616, 2.944 | 0.25 | measured | Johnson and Christy 1974 |
| chromium | 0.550, 0.556, 0.554 | 3.107, 3.181, 2.323 | 3.331, 3.329, 3.135 | 0.1 | measured | Johnson and Christy 1974 |
| titanium | 0.617, 0.580, 0.542 | 2.741, 2.542, 2.267 | 3.814, 3.435, 3.038 | 0.35 | measured | Johnson and Christy 1974 |
| palladium | 0.731, 0.698, 0.651 | 1.789, 1.641, 1.408 | 4.375, 3.845, 3.254 | 0.25 | measured | Johnson and Christy 1974 |
| cobalt | 0.682, 0.656, 0.615 | 2.237, 2.052, 1.736 | 4.236, 3.824, 3.274 | 0.3 | measured | Johnson and Christy 1974 |
| aluminium | 0.908, 0.916, 0.922 | 1.558, 1.015, 0.633 | 7.712, 6.627, 5.454 | 0.3 | measured | Rakic 1995 |
| platinum | 0.953, 0.936, 0.831 | 0.475, 0.465, 0.633 | 6.333, 5.107, 3.748 | 0.2 | measured | Werner et al. 2009 |
| tungsten | 0.947, 0.816, 0.753 | 0.921, 1.344, 2.232 | 6.860, 5.229, 5.146 | 0.35 | measured | Werner et al. 2009 |
| zinc | 0.744, 0.768, 0.768 | 12.800, 13.800, 11.940 | 2.204, 4.252, 6.182 | 0.4 | measured | Querry 1987 |
| lead | 0.657, 0.660, 0.694 | 2.575, 2.544, 2.104 | 4.161, 4.182, 4.189 | 0.5 | measured | Mathewson and Myers 1971 |
| mercury | 0.781, 0.779, 0.778 | 2.073, 1.552, 1.061 | 5.338, 4.651, 3.863 | 0.02 | measured | Inagaki et al. 1981 |
| brass | 0.901, 0.783, 0.419 | 0.444, 0.527, 1.094 | 3.695, 2.765, 1.829 | 0.3 | measured | Querry 1985 |
| magnesium | 0.892, 0.881, 0.894 | 1.014, 0.806, 0.501 | 5.795, 4.933, 4.090 | 0.35 | measured | Palm et al. 2018 |
| steel | 0.574, 0.567, 0.562 | 2.427, 2.189, 1.736 | 3.361, 3.171, 2.906 | 0.4 | derived | Querry 1985 |
| stainlessSteel | 0.668, 0.639, 0.598 | 2.440, 2.044, 1.678 | 4.182, 3.673, 3.117 | 0.3 | derived | Karlsson and Ribbing 1982 |
| bronze | 0.953, 0.717, 0.462 | 0.320, 0.519, 0.980 | 3.396, 2.415, 1.945 | 0.35 | art | Querry 1985 |

| Dielectric | IOR (587.6 nm) | Abbe | Provenance | Source |
| --- | --- | --- | --- | --- |
| fusedSilica | 1.4585 | 67.8 | measured | Malitson 1965 |
| sapphire | 1.7682 | 72.3 | measured | Malitson 1962 |
| diamond | 2.4175 | 55.3 | measured | Peter 1923 |
| quartz | 1.5443 | 69.7 | measured | Ghosh 1999 |
| calcite | 1.6585 | 49.9 | measured | Ghosh 1999 |
| water | 1.3334 | 55.8 | measured | Daimon and Masumura 2007 |
| ice | 1.31 | 47.8 | measured | Warren and Brandt 2008 |
| windowGlass | 1.5234 | 64 | measured | Rubin 1985 |
| acrylic | 1.4906 | 53.2 | derived | Sultanova et al. 2009 |
| polycarbonate | 1.5848 | 27.9 | derived | Sultanova et al. 2009 |
| polystyrene | 1.5916 | 29.5 | derived | Sultanova et al. 2009 |
| ethanol | 1.3608 | 54.7 | measured | Sani and Oro 2016 |
| cubicZirconia | 2.1477 | 33.4 | measured | Synowicki and Tiwald 2004 |
| pet | 1.575 | - | derived | physicallybased.info |
| polypropylene | 1.492 | - | derived | physicallybased.info |
| pvc | 1.542 | - | derived | physicallybased.info |

| Surface | Albedo (linear) | Roughness (range) | IOR | Provenance | Samples |
| --- | --- | --- | --- | --- | --- |
| concrete | 0.337, 0.288, 0.233 | 0.85 (0.7 to 0.95) | 1.5 | measured | Meerdink et al. 2019: 4 |
| asphalt | 0.083, 0.073, 0.060 | 0.9 (0.75 to 0.98) | 1.5 | measured | Meerdink et al. 2019: 2 |
| brick | 0.210, 0.090, 0.057 | 0.85 (0.7 to 0.95) | 1.5 | measured | Meerdink et al. 2019: 3 |
| limestone | 0.389, 0.337, 0.263 | 0.8 (0.6 to 0.95) | 1.5724 | measured | Meerdink et al. 2019: 4 |
| granite | 0.271, 0.224, 0.187 | 0.7 (0.3 to 0.9) | 1.5443 | measured | Meerdink et al. 2019: 3 |
| sandstone | 0.360, 0.274, 0.215 | 0.9 (0.75 to 0.98) | 1.5443 | measured | Meerdink et al. 2019: 3 |
| marble | 0.664, 0.630, 0.551 | 0.5 (0.1 to 0.8) | 1.5724 | measured | Meerdink et al. 2019: 3 |
| slate | 0.172, 0.129, 0.124 | 0.7 (0.4 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 2 |
| basalt | 0.126, 0.120, 0.103 | 0.85 (0.6 to 0.95) | 1.5 | measured | Meerdink et al. 2019: 3 |
| gabbro | 0.105, 0.105, 0.095 | 0.6 (0.2 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 1 |
| gypsum | 0.954, 0.947, 0.930 | 0.9 (0.8 to 1) | 1.5 | measured | Meerdink et al. 2019: 1 |
| roofTile | 0.146, 0.110, 0.085 | 0.8 (0.6 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 1 |
| pineWood | 0.712, 0.467, 0.212 | 0.75 (0.5 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 2 |
| bark | 0.272, 0.238, 0.195 | 0.95 (0.85 to 1) | 1.5 | measured | Meerdink et al. 2019: 4 |
| drySoil | 0.386, 0.255, 0.109 | 0.95 (0.85 to 1) | 1.5 | measured | Meerdink et al. 2019: 3 |
| darkSoil | 0.102, 0.063, 0.020 | 0.95 (0.85 to 1) | 1.5 | measured | Meerdink et al. 2019: 3 |
| sand | 0.205, 0.135, 0.047 | 0.9 (0.8 to 1) | 1.5443 | measured | Meerdink et al. 2019: 1 |
| redSand | 0.271, 0.169, 0.111 | 0.9 (0.8 to 1) | 1.5443 | measured | Meerdink et al. 2019: 2 |
| snow | 0.983, 0.991, 0.992 | 0.6 (0.3 to 0.8) | 1.31 | derived | Meerdink et al. 2019: 1 |
| oldSnow | 0.961, 0.978, 0.981 | 0.5 (0.2 to 0.8) | 1.31 | derived | Meerdink et al. 2019: 2 |
| frost | 0.990, 0.994, 0.995 | 0.7 (0.5 to 0.9) | 1.31 | derived | Meerdink et al. 2019: 1 |
| grass | 0.132, 0.166, 0.073 | 0.6 (0.4 to 0.8) | 1.5 | measured | Meerdink et al. 2019: 3 |
| leaves | 0.093, 0.118, 0.074 | 0.5 (0.3 to 0.7) | 1.5 | measured | Meerdink et al. 2019: 5 |
| dryGrass | 0.357, 0.253, 0.135 | 0.7 (0.5 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 3 |
| leafLitter | 0.274, 0.197, 0.119 | 0.85 (0.6 to 0.95) | 1.5 | measured | Meerdink et al. 2019: 3 |
| conifer | 0.152, 0.134, 0.068 | 0.6 (0.4 to 0.8) | 1.5 | measured | Meerdink et al. 2019: 3 |
| rubber | 0.063, 0.062, 0.060 | 0.8 (0.5 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 1 |
| blackPaint | 0.036, 0.038, 0.035 | 0.5 (0.1 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 2 |
| olivePaint | 0.101, 0.196, 0.103 | 0.5 (0.1 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 2 |
| whiteCoating | 0.628, 0.583, 0.485 | 0.6 (0.3 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 2 |
| cinders | 0.044, 0.041, 0.037 | 0.95 (0.85 to 1) | 1.5 | measured | Meerdink et al. 2019: 1 |
| graphite | 0.040, 0.041, 0.044 | 0.6 (0.4 to 0.9) | 1.5 | measured | Meerdink et al. 2019: 1 |
| rust | 0.233, 0.077, 0.024 | 0.9 (0.7 to 1) | 1.5 | measured | Meerdink et al. 2019: 3 |
| patina | 0.327, 0.682, 0.551 | 0.8 (0.6 to 0.95) | 1.5 | measured | Meerdink et al. 2019: 1 |
| roofShingle | 0.208, 0.172, 0.154 | 0.9 (0.8 to 1) | 1.5 | measured | Meerdink et al. 2019: 5 |
| paper | 0.794, 0.834, 0.884 | 0.8 (0.6 to 0.9) | 1.5 | derived | physicallybased.info: 1 |
| tire | 0.023, 0.023, 0.023 | 0.7 (0.5 to 0.9) | 1.5 | derived | physicallybased.info: 1 |
| porcelain | 0.745, 0.745, 0.723 | 0.1 (0.02 to 0.4) | 1.5 | derived | physicallybased.info: 1 |
| eggShell | 0.610, 0.624, 0.631 | 0.9 (0.7 to 1) | 1.5 | derived | physicallybased.info: 1 |
| bone | 0.793, 0.793, 0.664 | 0.9 (0.6 to 1) | 1.5 | derived | physicallybased.info: 1 |
| skinI | 0.847, 0.638, 0.552 | 0.5 (0.35 to 0.7) | 1.4 | derived | physicallybased.info: 1 |
| skinII | 0.799, 0.485, 0.347 | 0.5 (0.35 to 0.7) | 1.4 | derived | physicallybased.info: 1 |
| skinIII | 0.623, 0.433, 0.343 | 0.5 (0.35 to 0.7) | 1.4 | derived | physicallybased.info: 1 |
| skinIV | 0.436, 0.227, 0.131 | 0.5 (0.35 to 0.7) | 1.4 | derived | physicallybased.info: 1 |
| skinV | 0.283, 0.148, 0.079 | 0.5 (0.35 to 0.7) | 1.4 | derived | physicallybased.info: 1 |
| skinVI | 0.090, 0.050, 0.020 | 0.5 (0.35 to 0.7) | 1.4 | derived | physicallybased.info: 1 |

Not in the library yet, for want of a measured source in these data sets: bronze (the `bronze` row is Cu90Zn10 brass,
marked art), carbon steel (`steel` is iron, marked derived), weathered grey wood, oak wood, wet soil, cotton and
other fabric, leather, white or coloured plastics as opaque surfaces, white or red paint, and lime mortar. Snow and
frost spectra in the library are modelled from grain size, so they are marked derived. Glass of a maker's catalogue
(N-BK7, flint) is left out: only datasheets give it.

### Your own mip levels

`@margoengine/materials/mips` makes a Texture from a chain you supply, for hand-painted far levels or a tool's baked ones
that a generated box filter would lose: detail that fades with distance, thin lines that stay.

```ts
import { PbrMaterial } from '@margoengine/materials';
import { mipTexture } from '@margoengine/materials/mips';

const level = (size: number, grey: number) => ({
  data: new Uint8Array(Array.from({ length: size * size }, () => [grey, grey, grey, 255]).flat()),
  width: size,
  height: size,
});
const fence = mipTexture([level(64, 200), level(32, 160), level(16, 120), level(8, 90)], { wrapS: 'repeat', wrapT: 'repeat' });
export const material = new PbrMaterial({ map: fence });
```

Levels go largest first, each half the one before, rounded down, at least 1. A level is raw texels (row 0 at v = 0), or an
image, canvas or bitmap, read as 8-bit RGBA with its alpha as the browser keeps it. A chain may stop early: nothing is
generated past it, so a far surface keeps the last level. `format: 'rgba16float'` takes a `Float32Array` or half-float
bits for values past 1, always linear. `loadMipTexture(urls, options)` does the same for image URLs, with `signal` and
`fetch`. Other options are the Texture's own; `mipmaps`, `dimension` and `flipY` are fixed by the chain.

The GPU test loads the unmodified KTX-Software conformance file `arraytex_7_mipmap_reference_u.ktx2`,
passes its seven 2D chains through `mipTexture`, and checks all 35 uploaded images against independent
`ktx extract` hashes. These are outside tool-written solid-colour patterns; they establish exact supplied
texels at every level, not production-texture quality or a nonuniform authored-image proof.

### Alpha to coverage

`alphaToCoverage: true` smooths the edges of an `alphaTest` cut-out on a multisampled target: the alpha sets how many of
a pixel's samples the surface covers, instead of one yes or no per pixel, and needs no sorting. It is live. A target
without multisampling (or a blended, `transparent` material) keeps the plain test, so it is safe to leave on.

```ts
import { LambertMaterial, Texture } from '@margoengine/materials';

const leafCutout = new Texture({ data: new Uint8Array([255, 255, 255, 255]), width: 1, height: 1 });
export const leaves = new LambertMaterial({ alphaMap: leafCutout, alphaTest: 0.5, alphaToCoverage: true, side: 'double' });
```

The alpha is sharpened to about one pixel around `alphaTest`, so the edge stays where the plain test puts it and a far
map's mips do not thin it out by the test alone. Shadows, picking, contact shadows and TAA velocity still cut at
`alphaTest`. A hashed alpha keeps its own test. Covered samples write the sharpened alpha, so a canvas with
`alphaMode: 'premultiplied'` shows those edge pixels part transparent.

### Prefiltered cube maps

`@margoengine/materials/prefilter` filters a plain `CubeTexture` by roughness on the GPU, for rough metal that looks right
with a sky you already have as six images, one equirectangular image or a KTX2 cube. It returns an `Environment`
(`@margoengine/environment`, an optional peer, loaded only when this runs) to pass as `envMap`.

```ts
import { Engine } from '@margoengine/core';
import { CubeTexture, PbrMaterial } from '@margoengine/materials';
import { prefilterCube } from '@margoengine/materials/prefilter';

const face = (r: number, g: number, b: number) => ({
  data: new Uint8Array(Array.from({ length: 16 * 16 }, () => [r, g, b, 255]).flat()),
  width: 16,
  height: 16,
});
const engine = await Engine.create(document.querySelector('canvas')!, { backend: 'webgpu' });
const sky = new CubeTexture([face(200, 210, 255), face(200, 210, 255), face(255, 255, 255), face(60, 50, 40), face(200, 210, 255), face(200, 210, 255)]);
const envMap = await prefilterCube(engine, sky, { samples: 128 });
export const brushed = new PbrMaterial({ metalness: 1, roughness: 0.4, envMap });
```

Options: `size` (edge of the float copy that is filtered, a power of two from 16 to 2048; default the cube's edge rounded
up, at most 1024), `signal`, and `Environment.create`'s `specularSize`, `specularMips`, `samples`, `rotation`,
`intensity` and `keepSource`. The cube's pixels are read in linear light and kept as float faces (`size * size * 96`
bytes on the CPU) so the Environment survives a lost device; `keepSource: false` frees them. The result does not follow
later changes to the cube: prefilter again. Dispose the Environment when done. A 32-bit float cube, which an `envMap`
refuses on a device without `float32-filterable`, goes through here as it is and keeps values over 1.

## Parallax, triplanar and subsurface

Three more surface options, live like the others. Each compiles into a material's shader only while it is in use:
a material that never sets one keeps exactly its shader, bindings and uniforms, and steady frames upload nothing for
them.

```ts
import { Engine } from 'margoengine/core';
import { Clustered } from 'margoengine/clustered';
import { LambertMaterial, PbrMaterial, ShadowCatcherMaterial, createMesh, loadTexture } from 'margoengine/materials';
import { boxGeometry, planeGeometry, sphereGeometry } from 'margoengine/geometry';
import { Shadows } from 'margoengine/shadows';
import {WgslMaterial} from 'margoengine/materials';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const [bricks, bricksHeight, rock] = await Promise.all(
  ['/bricks.png', '/bricks-height.png', '/rock.png'].map((url) => loadTexture(url)),
);
// Parallax occlusion mapping: mortar 2 cm deep on a flat wall, no extra triangles.
const wall = new PbrMaterial({ map: bricks, parallaxMap: bricksHeight, parallaxScale: 0.02 });
createMesh(engine, planeGeometry(4, 4), wall);
wall.parallaxMode = 'relief'; // sharper steps, live
// Triplanar: rock projected from world space, two repeats per metre, no UV unwrap needed.
createMesh(engine, boxGeometry(3, 1, 2), new PbrMaterial({ map: rock, triplanar: true, triplanarScale: 2 }));
// Subsurface scattering: wax glowing where the sun shines through it, and a leaf lit from behind.
createMesh(engine, sphereGeometry(0.5), new PbrMaterial({ color: '#f4e4c8', subsurface: 0.8, subsurfaceColor: '#ff9a50' }));
createMesh(engine, planeGeometry(0.3, 0.5), new LambertMaterial({ color: '#4a8a2a', side: 'double', subsurface: 1, subsurfaceMode: 'thin' }));
```

| Option | Meaning |
| --- | --- |
| `parallaxMap`, `parallaxScale` | Height map (red, linear: 1 the surface, 0 the deepest) and the depth of its full range in world units (default 0.05, finite, >= 0). The view ray is marched through it and every map on the same UV set (UV0, unless `setUVTransform(t, 'parallaxMap')` names UV1) is read where the ray meets the relief. Any shading |
| `parallaxMode` | `'occlusion'` (default): parallax occlusion mapping, stepped along the ray and interpolated between the last two steps (Tatarchuk 2006). `'relief'`: the step refined by six bisections (Policarpo et al. 2005), sharper edges. `'offset'`: one step without dividing by n.v (Welsh 2004), cheapest, flattens at grazing angles |
| `parallaxSteps` | Steps of the occlusion and relief march, an integer 1 through 64 (default 16). Every step is one texture read per pixel |
| `triplanar`, `triplanarScale`, `triplanarSharpness` | `true` projects the maps on UV0 (colour, metal-roughness, normal, occlusion, emissive, alpha, bump, parallax and physical maps) from world space along X, Y and Z, `triplanarScale` repeats per world unit (default 1, > 0), blended by the normal's components to the power `triplanarSharpness` (default 4, >= 1). Maps on UV1 (a `lightMap`) keep their UVs. Each projection runs U to the viewer's right and V up, so no face shows its texture mirrored; normal maps tilt in each projection's own plane. A projected map repeats on each axis whose `wrapS` or `wrapT` its `Texture` leaves unset (the default `clamp` would smear its edge texels across every face past the first tile); a wrap the texture sets is kept, and so is a map on UV1. Default false; any shading |
| `subsurface` | Subsurface scattering weight, 0 through 1 (default 0: off). Standard, Lambert and Phong shading (others throw a `TypeError`). The engine's directional light scatters, tinted by the base colour times `subsurfaceColor` (default white); metals do not |
| `subsurfaceMode` | `'thick'` (default): light seen through the object around the light's direction (Barre-Brisebois and Bouchard 2011), plus a diffuse that wraps past the terminator and keeps Lambert's total energy (Green 2004). `'thin'`: a sheet lit from behind shows the light through it as a front-lit Lambert surface would (leaves, paper, lampshades) |
| `subsurfaceThickness`, `subsurfaceThicknessMap` | Local thickness 0 through 1 (default 0.5) times the map's red channel (linear); light passes through 1 - thickness |
| `subsurfaceDistortion`, `subsurfacePower`, `subsurfaceWrap` | Thick only: how far the normal bends the light seen through (default 0.2, >= 0), how tightly it gathers around the light (default 4, > 0), and how far diffuse light wraps (default 0.5, 0 through 1) |

These are shading effects: the silhouette, depth, shadow maps, picking, bounds and exports keep the flat mesh, and
`exportModel` leaves the options out (glTF has none of them). Triplanar mapping reads every map three times and the
march reads the height map once per step, so use them where they show. World-space triplanar textures stay where they
are when a mesh moves; a `WgslMaterial`'s `shade()` runs once per projection and sees that projection's
coordinates in `i.uv.xy`. The subsurface translucency is not shadowed (light reaching the back of an object is assumed to
arrive) and clustered point and spot lights do not scatter. Each map has its UV transform slot
(`setUVTransform(t, 'parallaxMap')`, `'subsurfaceThicknessMap'`).

## Shadow catcher

`ShadowCatcherMaterial` is invisible except for the shadows it receives, for ground planes under product shots.
Where a shadow falls it draws `color` (default black) at alpha `opacity` (default 1) times the share of the light that
the shadow takes: received / unshadowed luminance of a white Lambert surface, over the sun (`@margoengine/shadows`) and
clustered point, spot, directional and area lights (integrated maps or `LocalShadows`, `castShadow` directional and
area lights included). An unshadowed light lightens the shadows of the others; ambient and environment light do not count. Register the plane with those
effects like any receiver. It is transparent (drawn after opaque meshes, no depth write) and so casts no shadow.
`color` and `opacity` are live, and `clone()` keeps it a catcher.

```ts
const shadows = Shadows.attach(engine), lights = Clustered.attach(engine);
const ground = createMesh(engine, planeGeometry(20, 20), new ShadowCatcherMaterial({opacity: 0.5}));
ground.root.setRotation([-Math.PI / 2, 0, 0]);
shadows.add(ground);
lights.add(ground); // clustered local shadows too
```

## WGSL materials

`WgslMaterial` runs your WGSL inside gltf/pbr's PBR shader, at the sites `@margoengine/shader`'s `NodeMaterial` uses;
every other Material option (shading, maps, render state, the options above) still applies, and the chosen shading
lights the surface your code returns.

- `fn shade(i: Out, s: Surface) -> Surface` (required) runs at the end of the material's surface, before the face and
  alpha tests, in every pass (beauty, G-buffer, SSAO ambient). `i` holds the interpolated vertex outputs:
  `position` (world, vec3f), `normal` (world, vec3f), `tangent` (vec4f), `uv` (vec4f: UV0 in `xy`, UV1 in `zw`),
  `color` (vec4f) and `clip`. `s` is what the material computed: `base` (linear RGBA, opacity in `a`), `n` (world
  shading normal), `roughness`, `metal`, `occlusion`, `emissive` (linear RGB). Return the surface to light.
- `fn displace(i: Input) -> vec3f` (optional) returns the mesh-space vertex position, before the model and instance
  matrices. `i` is the vertex input: `position`, `normal`, `tangent`, `uv` (as above) and `color`, all vec4f.
- `uniforms: {name: value}`: a number is an `f32`, 2 to 4 numbers a `vec2f` to `vec4f`; read them as
  `uniforms.name`. `material.uniforms.name = value` (same component count) or writing an array uniform's elements in
  place changes them from the next frame.
- `textures: {name: texture}`: read `name` with its sampler `nameSampler`; sRGB unless the Texture says otherwise.
  Each is declared by its `dimension`: `texture_2d<f32>`, `texture_2d_array<f32>`, `texture_3d<f32>` or
  `texture_cube<f32>`. Assign another Texture of the same dimension to the same name to swap it live.

The WGSL, uniform names and texture names are fixed at construction. The constructor throws `TypeError` for a
missing or misdeclared entry point, a name that is not a WGSL identifier or that the PBR shader already uses (`f`,
`uv`, `surface`, `margo...`, `mat_...`), a uniform that is not 1 to 4 numbers or a texture that is not a Texture, and
`RangeError` for a non-finite uniform. Errors inside your WGSL are WebGPU's own: they show as a validation error
(console, `device` `uncapturederror`) when the shader first draws. `clone()` copies the uniforms and shares the
textures.

```ts
const ripples = await loadTexture('/ripples.png');
const water = new WgslMaterial({
  shading: 'phong',
  wgsl: `fn shade(i: Out, s: Surface) -> Surface {
  var o = s;
  o.base = vec4f(o.base.rgb * textureSample(ripples, ripplesSampler, i.uv.xy + uniforms.flow * uniforms.time).rgb, 1.0);
  return o;
}`,
  uniforms: {flow: [0.05, 0.02], time: 0},
  textures: {ripples},
});
createMesh(engine, planeGeometry(10, 10), water);
let time = 0;
engine.onFrame((_, delta) => {
  water.uniforms.time = time += delta; // live from the next frame
});
```

## Toon materials

`ToonMaterial` (or `shading: 'toon'`) is Lambert's diffuse light read through a ramp instead of `n.l`: the
`gradientMap` texture, sampled across at `u = n.l * 0.5 + 0.5` (its left texel is the side away from the light, its
right texel the side facing it; RGB, so a ramp may be coloured), or without one `steps` flat bands (an integer 2
through 256, default 3; band `k` of `n` is `k / (n - 1)`, the same as a nearest-filtered gradient of `n` texels). Both
are live. The engine's light, clustered point, spot and extra directional lights and their shadows go through the ramp;
the hemisphere ambient, an environment's diffuse light and light maps light it as Lambert; area lights shade it as a
rough dielectric. There is no highlight. Use `magFilter: 'nearest'` on a gradient for hard steps.

```ts
import {ToonMaterial, Texture, createMesh, toonModel} from 'margoengine/materials';
import {Engine} from 'margoengine/core';
import {sphereGeometry} from 'margoengine/geometry';
import {loadGLTF} from 'margoengine/gltf/pbr';
const engine = await Engine.create(document.querySelector('canvas')!);
const geometry = sphereGeometry(1, 32, 16), model = await loadGLTF(engine, '/hero.glb');
const bands = new Texture({data: new Uint8Array([40, 40, 40, 255, 140, 140, 140, 255, 255, 255, 255, 255]), width: 3, height: 1},
  {colorSpace: 'linear', magFilter: 'nearest', minFilter: 'nearest', mipmaps: false});
createMesh(engine, geometry, new ToonMaterial({color: '#e07040', gradientMap: bands}));
createMesh(engine, geometry, new ToonMaterial({color: '#4080e0', steps: 4}));
// A loaded glTF model, or some of its primitives (skinned, morphed and instanced ones keep their deformation):
const toon = toonModel(model, {steps: 3}); // or {gradientMap, primitives: [0, 2]}
toon.steps = 5; // live
toon.dispose(); // the model's own materials again
```

`toonModel` gives each chosen primitive a copy of its glTF material with the toon lighting; colours, factors and maps
stay shared and live. Physical layers (clearcoat, sheen, transmission, iridescence) and material extensions are left
out of the toon primitives. `selectVariant` replaces the toon copies (call `toonModel` again after it), and a
`createMesh` mesh takes a `ToonMaterial` instead. Outlines stay `@margoengine/toon`'s whole-scene `Toon` pass.

## Environment maps

`envMap` gives one material its own cube of surroundings: a `CubeTexture`, an `@margoengine/environment`
`Environment`, a cube render target `{texture, view}` (the shape of environment's `CubeCamera`) or a six-layer
GPUTexture. Live, with `envMapIntensity` (default 1), `envMapRotation` (radians about +Y, added to an Environment's own
rotation) and `envMapMode: 'refraction'` with `refractionRatio` (default 1/1.5, air into crown glass) to sample along the bent view ray
instead of the mirrored one.

- **Standard shading** lights itself with the map in place of its ambient light: specular radiance from the mip level
  of its roughness (`x = roughness * (levels - 1)`, lower level `k`, lod `k + (x^2 - k^2) / (2k + 1)`: the two levels
  around it mixed by GGX alpha, as an Environment's levels are prefiltered) weighted by an analytic split-sum environment BRDF (Karis 2014), plus
  diffuse irradiance from the Environment's spherical harmonics or, for other cubes, a level about four texels across.
  It overrides the built-in hemisphere and an attached scene IBL for this material (their bindings stay). Physical
  clearcoat, sheen, thin film and anisotropy read it too.
- **Basic, Lambert and Phong** combine the sharp reflection with their colour by `combine` (`'multiply'`, default:
  colour x reflection; `'mix'`: toward the reflection; `'add'`) and `reflectivity` (0-1, default 1).

Other shadings refuse an envMap. A `CubeTexture`'s mips are box filtered per face, so rough surfaces blur toward the
face averages and never across a cube edge; an `Environment` is GGX prefiltered, and `prefilterCube` below turns a
`CubeTexture` into one. Bindings 188-190 of the material's group.

```ts
import {Engine} from 'margoengine/core';
import {Environment, loadEnvironmentImage} from 'margoengine/environment';
import {CubeTexture, PbrMaterial, UnlitMaterial, loadCubeTexture} from 'margoengine/materials';
import {Texture, WgslMaterial} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);
const sky = await loadCubeTexture(['px.jpg', 'nx.jpg', 'py.jpg', 'ny.jpg', 'pz.jpg', 'nz.jpg']);
const chrome = new PbrMaterial({metalness: 1, roughness: 0.1, envMap: sky});
const glass = new UnlitMaterial({envMap: sky, envMapMode: 'refraction', refractionRatio: 0.66, combine: 'mix'});
const environment = await Environment.attach(engine, await loadEnvironmentImage('/studio.hdr'));
chrome.envMap = environment; // an @margoengine/environment Environment, or a CubeCamera target
```

## Cube textures

`new CubeTexture(faces)` takes six images (or raw RGBA8, or float `DataImage`s) in WebGPU layer order +X, -X, +Y, -Y,
+Z, -Z: square, one size, row 0 at the top (`flipY` defaults to false), the orientation of environment's `CubeFaces`.
`new CubeTexture(texture, {size})` resamples an equirectangular 2D Texture (centre facing -Z, +X to its right, top row
straight up, environment's convention) into rgba16float faces on the GPU, again whenever that texture updates.
`loadCubeTexture(urls)` loads six image URLs, or one equirect URL. Faces get per-face mip chains (`mipmaps`, default
true). A CubeTexture is a `Texture` with `dimension: 'cube'`: use it as an `envMap` or a WgslMaterial
`texture_cube<f32>`, sampled with world directions.

## Data, 3D and array textures

A `DataImage` source `{data, width, height, depth?, format?}` uploads raw texels, row 0 first, then each layer or
slice: `rgba8unorm`, `rg8unorm` and `r8unorm` take bytes; `rgba16float`, `rg16float` and `r16float` take a
Uint16Array of half-float bits or a Float32Array (converted on upload); `rgba32float`, `rg32float` and `r32float` take
a Float32Array. The `dimension` option makes `depth > 1` a `'2d-array'` (layers) or `'3d'` (slices) texture.
`texture.update({x, y, z, width, height, depth})` re-uploads just that box on the next frame; `update()` all of it.
Data defaults to no mip chain (2D and array data may set `mipmaps: true`, not 3D or 32-bit floats) and is linear
(`colorSpace: 'srgb'` only for `rgba8unorm`).

```ts
const field = new Float32Array(32 * 32 * 32);
const volume = new Texture({data: field, width: 32, height: 32, depth: 32, format: 'r32float'}, {dimension: '3d'});
const material = new WgslMaterial({
  wgsl: `fn shade(i: Out, s: Surface) -> Surface {
  var o = s; o.emissive = vec3f(textureLoad(volume, vec3i(i.position * 8.0 + 16.0), 0).r); return o;
}`,
  textures: {volume},
});
field[0] = 1;
volume.update({x: 0, y: 0, z: 0, width: 1, height: 1, depth: 1}); // live
```

Material map slots take 2D textures (a 3D, array or cube one throws a `TypeError`), floats included; 32-bit floats
filter only on a device with `float32-filterable` (request it in `Engine.create({features})`), so map slots refuse them
elsewhere with a `MargoError('unsupported')` and a WgslMaterial reads them with `textureLoad`. A borrowed GPUTexture
source (`new Texture(gpuTexture, {dimension})`) binds as it is and stays its owner's.

### Textures without materials (`@margoengine/materials/texture`)

Code that fills or samples textures but builds no `Material` (a video frame source, a custom pass, a tool) imports
`Texture`, `CubeTexture`, `loadTexture`, `loadKTX2Texture` and `loadCubeTexture` from `@margoengine/materials/texture`.
It is about 12 KB gzip and loads none of the Material pipeline or the glTF material entries; the classes are the same
ones the package root exports, so a texture made there goes straight into any material.

```ts
import { Texture } from '@margoengine/materials/texture';

const pixels = new Uint8Array(4 * 4 * 4).fill(255);
const frame = new Texture({ data: pixels, width: 4, height: 4 }, { mipmaps: true, anisotropy: 8 });
pixels.fill(128);
frame.update(); // uploads on the next frame
```

## Saving materials (`@margoengine/materials/serialization`)

`captureMaterialLibrary(materials, options)` turns named materials into a `MaterialLibrary`, a plain JSON value
(`{ version: 1, materials, objects }`) holding each material's class, factors, maps with their samplers and UV sets,
render state, features and shader parameters. A texture or buffer used by several materials is stored once and shared
again on restore. `restoreMaterialLibrary(library, options)` builds new materials and textures from it and never
changes the originals. `@margoengine/save/materials` wraps these two as `captureMaterials` and `restoreMaterials`.

```ts
import { PbrMaterial, Texture } from 'margoengine/materials';
import { captureMaterialLibrary, restoreMaterialLibrary } from 'margoengine/materials/serialization';

const pixels = new Texture({ width: 2, height: 2, data: new Uint8Array(16).fill(200) });
const red = new PbrMaterial({ color: [1, 0, 0, 1], roughness: 0.4, map: pixels });
const blue = new PbrMaterial({ color: [0, 0, 1, 1], map: pixels });

const text = JSON.stringify(await captureMaterialLibrary({ red, blue }));

const restored = await restoreMaterialLibrary(JSON.parse(text), {
  expect: { red: PbrMaterial, blue: PbrMaterial },
});
console.log(restored.red instanceof PbrMaterial, restored.red.roughness); // true 0.4
console.log(restored.red.map === restored.blue.map, restored.red.map !== pixels); // true true: one new texture
```

- `expect` (default none) names the class each material must be, such as `{ red: PbrMaterial }`. The result is typed
  by it, so `restored.red` is a `PbrMaterial` with no cast, and the restore checks it at run time: a name that is
  missing or of another class throws a `MargoError` with code `'state'` and disposes everything the restore made.
  Without `expect` the result is `Record<string, object>`, one entry per saved name.
- Texture pixels are embedded by default. `textureURL(texture)` on capture returns a URL (or six for a cube) to store
  instead; restore downloads it with `fetch` (default the global one) within `limits` (`maxBytes`, `maxPixels`),
  caps that only the restore's caller sets, never the file.
- A value no codec knows, such as a callback or an app resource, throws a `MargoError` `'state'` on capture.
  `externalKey(value)` names it instead, and `resolveExternal(key, { signal })` on restore hands your object back.
- `codecs` adds `MaterialValueCodec`s (`type`, `test`, `capture`, `restore`) for your own types; `loadCodecs` loads
  a type owner's codecs only when the library reaches a type it does not know (shader materials use this, so a
  library without them never downloads `@margoengine/shader`).
- `signal` stops a capture or restore. A restore that fails or is aborted disposes every material and texture it made.
- Non-finite numbers, `-0`, typed arrays sharing one buffer and float texels keep their exact bits.
- `materialParameters(material)` and `restoreMaterialParameters(material, parameters)` read and apply one base
  material's full parameter set (feature states included) for codec authors; `materialValueCodecs` lists the built-in
  codecs.

## After a device restore

A plain GPU object belongs to the device that made it. `envMap` (a six-layer GPUTexture, a `{texture, view}` target or an
Environment-shaped literal), a `Texture` made from a GPUTexture or a `CubeTarget`, and the `opaqueColor` view of
`transmission()` and node materials therefore also take `(device) => object`, called once per device and again after
`engine.rebootDevice()`: with it nothing is lost and nothing is reported. A plain object held at a restore is dropped
and reported once through `engine.onError` (`'state'`, [borrowed-lost](https://margoengine.com/errors#borrowed-lost))
while the frame keeps drawing: a lost `envMap` reflects black, a lost map reads as no map, a lost `opaqueColor` reads
white. Give a new one with `material.envMap = ...` or `texture.setSource(...)`. A `Texture`, an Environment and a
`CubeCamera` are live objects that remake their own GPU objects, so they need no function. A function-made Texture
reads size 0 until its first device has made it, and needs `dimension` unless it is 2D.

```ts
import {Texture as BorrowedTexture, UnlitMaterial as MirrorMaterial} from 'margoengine/materials';
const borrowedCube = (device: GPUDevice) => {
  const texture = device.createTexture({size: [4, 4, 6], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING});
  return {texture, view: texture.createView({dimension: 'cube'})};
};
const mirror = new MirrorMaterial({envMap: borrowedCube, combine: 'mix'});
const flatTexture = new BorrowedTexture((device: GPUDevice) =>
  device.createTexture({size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING}),
);
flatTexture.setSource(flatTexture.source as () => GPUTexture); // a new object (or function) after a restore dropped a plain one
```

## Batched meshes (`@margoengine/materials/batched`)

`BatchedMesh` draws many different geometries as one materials mesh: one draw call in the main pass and one per
shadow cascade, however many items it holds. Each item has its own matrix, colour (multiplied into its vertex colours)
and visibility. Items are copied into shared vertex and index ranges once; moving, tinting or hiding one uploads 20
floats and reruns a compute pass over the used vertices on the next frame (an unchanged batch costs nothing). Removed
items' space is reused by later items that fit. `batch.mesh` takes `shadows.add`, `clustered.add`, `ssao.add` and
picking like any `createMesh` mesh, synchronous `Raycaster` queries and `AssemblyBVH` included (the batch gives them its
items' pose on the CPU, the compute pass's arithmetic); `batch.itemOf(vertex)` maps a hit vertex back to its item and `batch.bounds(id)`
gives an item's world box (`batch.boundsInto(out, id)` writes it into your array).

A geometry many items share is stored once: `batch.addGeometry(geometry)` returns a geometry id and
`batch.addInstance(geometryId, {matrix, color, visible})` adds an item that draws it (`add` is both in one call, with
the geometry freed with its item). Every item still draws its own range of posed vertices, so for thousands of copies
of one geometry `createInstancedMesh` is lighter. `batch.removeGeometry(geometryId)` removes it and its items;
`hasGeometry`, `getGeometryId(id)` and `geometryUsage` report what is stored, within `maxGeometryVertices` (default
`maxVertices`).

Items sort inside the one draw by squared camera distance to their box centre, on the GPU (a bitonic sort of item keys,
then the index buffer rewritten in that order), whenever the camera, an item or the order changes. `sort` (option and
live property) is `'auto'` by default: the engine's material sort mode for the material (`setMaterialSortModes`), so a
transparent batch draws back to front and an opaque one in item order unless `opaque: 'front-to-back'` is set. `'manual'`,
`'front-to-back'` and `'back-to-front'` choose one; `batch.order` is the one in effect. The sort follows the main camera
(the frame graph's), so other views of one frame see its order. On the RTX A6000, 10,000 distinct boxes cost 36.8 ms of CPU per frame as one mesh each and
0.13 ms as one batch (`npm run bench -- scaling --cases=shapes`). WebGPU only.

```ts
import { Engine } from 'margoengine/core';
import { Material } from 'margoengine/materials';
import { BatchedMesh } from 'margoengine/materials/batched';
import { boxGeometry, sphereGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const batch = BatchedMesh.attach(engine, new Material({ roughness: 0.5 }), { maxItems: 1000, maxVertices: 200_000 });
const crate = batch.add(boxGeometry(1, 1, 1), { color: '#c08040' });
const ball = batch.add(sphereGeometry(0.5), { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0.5, 0, 1] });
batch.setColor(ball, [0.2, 0.6, 1]).setVisible(crate, false);
batch.remove(crate); // its space is reused by a later item that fits

// One stored geometry for many items, drawn back to front in a transparent batch.
const glass = BatchedMesh.attach(engine, new Material({ color: [1, 1, 1, 0.4], transparent: true }), {
  maxItems: 100,
  maxVertices: 10_000,
});
const pane = glass.addGeometry(boxGeometry(1, 1, 0.05));
for (let i = 0; i < 10; i++) glass.addInstance(pane, { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, i - 5, 1] });
console.log(glass.order); // 'back-to-front'
```

## Batched item culling and levels of detail (`@margoengine/materials/batched-lod`)

`BatchedLOD` gives the items of a `BatchedMesh` per-item frustum culling and levels of detail, still as one draw call
per pass. `lod.add(geometry, {matrix})` adds an item that is culled; `lod.add([{geometry}, {geometry, distance}, ...])`
adds one with up to 8 levels, finest first. Before each view is drawn, every item's world box is tested against that
view's camera frustum and an item in view shows the level its distance picks; the batch's compute pass then collapses
everything else, so shadows, picking and every other pass see only what is drawn. Items are added, moved, tinted,
hidden and removed through the `BatchedLOD`, by the id its `add` returned; items added to the batch directly are left
alone, and several `BatchedLOD`s can share a batch. `lod.dispose()` takes its items out of the batch; disposing the
batch disposes it.

| Option | Default | Meaning |
| --- | --- | --- |
| `culling` | `true` | Hide items whose world box is outside the drawing camera's frustum. Settable later. |
| `margin` | `0` | World units added on every side of each box for the frustum test. A culled item casts no shadow, so set it to the longest shadow that should still reach into view. Fixed. |
| `hysteresis` | `0.1` | Dead band of a level that gives none, 0 to below 1. Fixed. |
| `bias` | `1` | Multiplies every camera distance before the level is picked: above 1 drops detail sooner. Settable later. |
| `bvhItems` | `64` | Item count from which culling walks a bounding volume hierarchy of the items instead of testing each one. Fixed. |

A level's `distance` is measured in world units from the camera to the centre of the item's box. The first level shows
from 0; each later level shows from its `distance` on (the distance itself counts), and a coarser level is taken at
once. Coming back to a finer level waits until the distance is below `distance * (1 - hysteresis)` of the level on show,
so an item at a switch distance does not flicker; a level's own `hysteresis` overrides the default. It is the same rule
as `LODSystem` in `@margoengine/lod`.

Every level is a copy of its geometry and one item of the batch, so size `maxItems`, `maxVertices` and `maxIndices`
for all levels together. The hierarchy is built when items are added or removed, refitted when they move, and rebuilt
once movement has doubled its nodes' surface area; a node outside the frustum drops its items untested and a node
wholly inside keeps them untested. A frame in which neither the camera nor an item changed does no work at all.
`lod.stats` holds the last update's counts (`items`, `drawn`, `culled`, `triangles`, `tests`), `lod.levelOf(id)` the
level an item draws (-1 when hidden or out of view) and `lod.itemOf(vertex)` the item of a picking hit. Works wherever
`BatchedMesh` does.

```ts
import { Engine } from 'margoengine/core';
import { Material } from 'margoengine/materials';
import { BatchedMesh } from 'margoengine/materials/batched';
import { BatchedLOD } from 'margoengine/materials/batched-lod';
import { boxGeometry, sphereGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const batch = BatchedMesh.attach(engine, new Material({ roughness: 0.5 }), {
  maxItems: 1300,
  maxVertices: 300_000,
  maxIndices: 1_500_000,
});
const lod = BatchedLOD.attach(engine, batch, { margin: 2 });
const levels = [
  { geometry: sphereGeometry(0.5, 32, 16) },
  { geometry: sphereGeometry(0.5, 12, 6), distance: 20 },
  { geometry: sphereGeometry(0.5, 6, 3), distance: 60, hysteresis: 0.2 },
];
for (let i = 0; i < 400; i++)
  lod.add(levels, { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 20) * 2 - 20, 0, -Math.floor(i / 20) * 2, 1] });
const crate = lod.add(boxGeometry(1, 1, 1), { color: '#c08040' }); // one level: culled only
lod.setMatrix(crate, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1]).setColor(crate, [0.2, 0.6, 1]);
engine.render();
console.log(lod.stats.drawn, 'of', lod.stats.items, 'items,', lod.stats.triangles, 'triangles');
```

## Explainer graphics (`@margoengine/materials/graphic`)

`createGraphicMesh(engine, geometry, material, { renderOrder })` makes the same mesh as `createMesh`, drawn, lit and
shadowed the same way, and registers it as a visual-only mesh with role `graphic`: a diagram, chart, map model, card or
label that is not part of the physical world. The per-frame contact check (`@margoengine/gltf/physics`,
`tools/shot/physical-frame.mjs`) skips it; it can neither receive a contact nor anchor one, so a physical object set on a
graphic still fails the check for want of a physical receiver. A frame that draws only graphics is verified by counting
them. Conventions: [film contact coverage](../../docs/architecture/film-contact-coverage.md), section 4.

```js
import { Engine } from '@margoengine/core';
import { Material } from '@margoengine/materials';
import { createGraphicMesh } from '@margoengine/materials/graphic';

const engine = await Engine.create(document.querySelector('canvas'));
const bar = createGraphicMesh(engine, { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }, new Material({ color: '#c33' }));
bar.setPosition([0, 0, -2]);
```

## Clipping planes

`clippingPlanes` takes up to 16 world-space planes `[a, b, c, d]` (a section box is 6, a BCF viewpoint or a CAD
section view may carry more); points with `a x + b y + c z + d < 0` are cut away
(the same convention as the scene's section binding), on every material class: standard, physical, unlit, Lambert, Phong,
toon, normal, matcap, depth, distance, `WgslMaterial` and `@margoengine/shader` node materials. The cut applies in the
beauty, G-buffer and SSAO passes and, with `clipShadows` (default true), in `@margoengine/shadows` directional shadow
maps. Planes are normalised on assignment and reading returns copies; assign a new list to change them (live). A
clipped caster redraws its shadow every frame. `@margoengine/lines` and `@margoengine/points` materials take the same
option, with up to 6 planes. `clipIntersection: true` cuts away only what is behind every plane (their intersection: a wedge or a corner out of a solid) instead of what is behind any of them; it is a uniform value, so switching it compiles nothing, and shadows follow it. A scene's section planes (the `section` binding) still clip everything; with both, the scene's planes clip the shadows. With
`clipShadows` the planes also cut `VirtualShadows` pages and `@margoengine/clustered` point and spot light shadows
(`LocalShadows` and a `Clustered` with `shadows`), and GPU picking (`@margoengine/selection`) misses what they cut away
(`packages/shadows/test/cutout-casters-browser.mjs`, `packages/materials/test/cutout-passes-browser.mjs`).

On a device with the optional `clip-distances` feature the planes cut in the rasterizer, before the fragment stage: there
is no `discard`, so a clipped surface keeps early depth, and multisampling smooths the cut. Ask for it at creation with
`Engine.create(canvas, { features: ['clip-distances'] })`; an adapter without it leaves the option out and the planes
discard as before, with the same picture but for pixels on the cut. Directional, virtual and local (point, spot, and
Clustered's integrated) shadow casters take the same path. `packages/shadows/test/cutout-casters-browser.mjs` runs its
clipped casters again on an engine that asks for the feature, where an adapter offers it: every frame matches the
discard path's but for the pixels on the cut edge (42 of 230,400 on an NVIDIA adapter). Four
things stay on `discard` on such a device: `clipIntersection`, because a wedge is not a union of half spaces; more than
8 planes, because WGSL's `clip_distances` holds at most 8 (going past 8, or back, compiles the other variant once); a
material whose vertex outputs reach location 13 (`eye()`, `hair()` with a mesh-axis `direction`), because eight
distances take two inter-stage slots and instancing one more; and the passes that do not run the colour shader (picking, TAA velocity,
contact shadows).

`npm run test:gpu:features --workspace @margoengine/materials` checks native WebGPU and the full WebGL2 compatibility
device explicitly. Native coverage includes rasterizer cuts; compatibility coverage requires the discard fallback,
including instancing, shadows and live plane changes, with the same pixel and depth bounds.

```ts
import { Engine } from 'margoengine/core';
import { Material, createMesh } from 'margoengine/materials';
import { torusKnotGeometry } from 'margoengine/geometry';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas, { features: ['clip-distances'] }); // where the adapter has it
const material = new Material({ color: '#e0a040', doubleSided: true, clippingPlanes: [[0, -1, 0, 0.5]] });
createMesh(engine, torusKnotGeometry(), material); // everything above y = 0.5 is cut away
material.clippingPlanes = [[0, -1, 0, 0.5], [1, 0, 0, 0]]; // live: also cut x < 0
material.clipShadows = false; // the shadow stays whole
material.clipIntersection = true; // only what is behind both planes is cut: a wedge
```

## KTX2 textures

A `.ktx2` file goes on any map through `@margoengine/decoders`' `KTX2Decoder`: `loadKTX2Texture(url, {decoder})`
fetches and transcodes it, and `new Texture(await decoder.transcode(bytes))` takes a transcode result. Each device gets
its own upload of every mip level, in the compressed format the decoder chose (BC7, ASTC 4x4, ETC2 or RGBA8); a device
without that format's feature throws `MargoError('unsupported')`, so create the decoder with the engine's device. Colour
slots decode sRGB unless `colorSpace` says otherwise. `new Texture(await decoder.createTexture(bytes))` borrows the
decoder's GPUTexture instead (one device, its own format). The decoder rejects KTX2 cube maps, arrays and UASTC HDR; `KTX2HDRDecoder` from `@margoengine/decoders/ktx2-hdr` reads UASTC HDR.

Pass a `KTX2LayerDecoder` from `@margoengine/decoders/ktx2-layers` and the file may be a cube map or an array as well:
`loadKTX2Texture` returns a `CubeTexture` for a cube file, for `envMap`, `prefilterCube` or a WgslMaterial, and a
`'2d-array'` Texture for an array, for a layered material or a WgslMaterial `texture_2d_array<f32>`. It also takes files
that store a GPU format, float ones included. The file's format sets the colour space, so `colorSpace` is refused, and a
cube array is refused because no material slot samples one. The decoded file stays on the CPU, so a restored device
gets its upload too.

```ts
import {KTX2LayerDecoder} from 'margoengine/decoders/ktx2-layers';
import {Engine} from 'margoengine/core';
import {PbrMaterial, loadKTX2Texture} from 'margoengine/materials';

// Without these features the decoder falls back to RGBA8, four or more times the GPU memory.
const features: GPUFeatureName[] = ['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2'];
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu', features});
const decoder = new KTX2LayerDecoder({device: engine.gpu!});
const sky = await loadKTX2Texture('/textures/sky-cube.ktx2', {decoder}); // a CubeTexture, BC7 on a desktop GPU
export const chrome = new PbrMaterial({metalness: 1, roughness: 0.1, envMap: sky});
```

```ts
import {KTX2Decoder} from 'margoengine/decoders';
import {Engine} from 'margoengine/core';
import {sphereGeometry} from 'margoengine/geometry';
import {bakeLightmap} from 'margoengine/lightmap';
import {loadKTX2Texture, createMesh, PbrMaterial, Texture} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);
const decoder = new KTX2Decoder({device: engine.gpu!});
const albedo = await loadKTX2Texture('/textures/albedo.ktx2', {decoder});
createMesh(engine, sphereGeometry(1, 32, 16), new PbrMaterial({map: albedo}));
```

`loadTexture`, `loadKTX2Texture` and `loadCubeTexture` take a `fetch` option (default `globalThis.fetch`): pass a
`LoadingManager`'s (`@margoengine/cache/manager`) or an `AssetCache`'s `fetch` to count the download or serve it from
the cache.

## Display P3 textures

`colorSpace: 'display-p3'` on an 8-bit RGBA image or raw RGBA8 data reads its pixels as Display P3 (sRGB transfer
curve, P3 primaries) and converts them once on the GPU, after each upload, into an rgba16float copy in the linear sRGB
working space, with `@margoengine/math`'s `P3_TO_SRGB`: colours outside sRGB keep negative channels, as
`color(display-p3 ...)` colours do, so an environment `ColorOutput` P3 canvas shows them. Load images with `loadTexture`
(no browser colour conversion). Float data takes linear sRGB values instead (`linearP3ToLinearSRGB`).

### Physical irradiance atlases

For `bakeLightmap(..., { radiometry: 'physical' })` or `bakeRefractedLightmap`, use the existing linear atlas with an
explicit Lambertian diffuse response. Emission remains separate and is added once.

```ts
const atlas = await bakeLightmap(
  {positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4]), albedo: new Float32Array([0.8, 0.8, 0.8, 1])},
  {texelsPerUnit: 4, lights: [{type: 'directional', direction: [0.3, 1, 0.2], intensity: 2}]},
);
const texture = new Texture(
  { width: atlas.width, height: atlas.height, data: atlas.textures.lightmap },
  { colorSpace: 'linear', mipmaps: false },
);
const material = new PbrMaterial({
  lightMap: texture,
  lightMapIntensity: atlas.lightmapScale,
  lightMapResponse: 'lambertian',
});
```

Set the mesh's UV1 to `atlas.uv`. Constructed materials add baked lighting to live lighting; disable duplicate live
terms when the atlas already includes them. An `aoMap` still applies artist attenuation. This slot approximates
Lambertian diffuse with metal suppression, not the complete layered BRDF. `'multiply'` keeps the plain multiplication,
including unlit shading and its existing intensity range. Neither this selector nor linear RGB defines a universal
RGB-watts-to-lumens conversion.

GPU scalars (`normalScale`, `clearcoatNormalScale`, `ior`, `iridescenceIOR`, `thickness`, `shininess` and
`iridescenceThicknessRange`) must stay finite as float32; a value such as `1e39` throws `RangeError` and leaves the
material unchanged. A white attenuation channel stays white at any attenuation distance.

## Preview tier contract

The vertex-input regression runs on native WebGPU and the full WebGL2 layer. After building
the repository packages, run it from the repository root:

```sh
npm run test:gpu:vertex-inputs --workspace packages/materials
```

It observes the engine's actual device and requires the original 2-, 3- and 5-input plans,
all five inputs with trimming disabled, a populated frame and exact pixel equality.

The small `@margoengine/webgl2-compat/preview` renderer reports `backend: 'webgl2'` and has no GPU device. GPU-only attachments throw a linked `MargoError` with code `unsupported` before allocating resources. Native WebGPU and the full WebGL2 compatibility layer both report `backend: 'webgpu'`. Use [`autoEngine` with `loadCompat`](../webgl2-compat/README.md#automatic-escalation) during scene setup to select a complete tier automatically.

The renderer now refuses the preview during setup, allowing automatic escalation instead of accepting an attachment that cannot draw.

`TransmissionLayers` and the internal native glass capture that gltf/pbr installs for tinted or attenuating glass refuse the small preview in their own setup through the shared `requireWebGPU` (`<Name> needs WebGPU`, code `unsupported`, help link). Before 2026-11-10 `TransmissionLayers` refused only through its inner `Transmission` (whose message named that class), and the native glass capture had no refusal at all: on the preview it registered two passes that skipped every frame. gltf/pbr already refuses the preview before it can install the capture, so no working scene changes. Regression: `tests/preview.test.js`.
