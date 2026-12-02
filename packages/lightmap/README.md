# @margoengine/lightmap

Import `margoengine/lightmap` from the `margoengine` package, or `@margoengine/lightmap` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

Bakes lightmaps on the CPU: one padded UV atlas for a quad mesh with shadowed direct light and ambient occlusion,
plus matching albedo, emission, normal and ORM textures. Built for exporting lit voxel and block models (each
`meshGrid` quad of `@margoengine/voxel-edit` is a parallelogram) to glTF or any engine. No GPU or DOM; optional and
tree-shakable, core and the stage never import it.

```ts
import { bakeLightmap } from 'margoengine/lightmap';

const positions = new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4]);
const albedo = new Float32Array([0.8, 0.8, 0.8, 1]);
const abort = new AbortController();
const atlas = await bakeLightmap(
  { positions, albedo }, // 12 floats per quad (p0, p1, p2, p3), RGBA per quad
  {
    texelsPerUnit: 4,
    lights: [{ type: 'directional', direction: [0.3, 1, 0.2], intensity: 2 }],
    onProgress: (done, total) => console.log(done / total),
    signal: abort.signal,
  },
);
atlas.uv; // 8 floats per quad, top-left origin as in glTF
atlas.textures.lightmap; // RGBA8, irradiance / atlas.lightmapScale
```

- **Charts.** Each quad (a parallelogram, corners counterclockwise) gets its own chart, `ceil(edge * texelsPerUnit)`
  texels a side, packed by `@margoengine/materials`' `packAtlas` with `padding` gutter texels copied from the chart's
  edge so filtering never bleeds between charts. Mip levels need gutters to match.
- **Lighting.** Ambient, directional, point and spot lights with shadows, and cosine-weighted ambient occlusion, traced
  through `@margoengine/bvh`. Point and spot shadows test the segment to the light, so blockers beyond the light or
  right at the surface are handled without a bias. The lightmap is irradiance times occlusion, independent of albedo.
  `radiometry: 'physical'` stores irradiance without occlusion instead (the AO texture holds it), for a consumer that
  applies `albedo * (1 - metalness) / pi`; albedo must then be 0 to 1.
- **Textures.** Albedo is sRGB; emission, normal (tangent space, the quad's frame), ORM and AO are linear. Lightmap and
  emission store values divided by `lightmapScale` and `emissionScale` (each at least 1), so HDR light survives RGBA8.
- **Materials.** Per-quad `albedo`, `emission` and `roughnessMetalness`, or a `surface` callback that returns them per
  texel centre (procedural surfaces; a returned world-space normal goes into the normal texture).
- **Budgets.** Quads (32,768), texels (262,144 by default, up to 1,048,576), rays (16,777,216, up to 67,108,864), an
  estimate of bytes (192 MiB, up to 256 MiB) and the atlas side (2,048) are checked before any texture is allocated.
  Inputs are copied before the first await; `signal` and `onProgress` run every 256 texels.
- **Quads only.** `bakeLightmap` accepts quads and nothing else: `positions` is a `Float32Array` of 12 floats per quad,
  each a parallelogram with its corners counterclockwise (anything else throws a `RangeError` naming the fix), and the
  atlas UVs are its own, one chart per quad. Triangle meshes with their own lightmap UVs bake through
  `@margoengine/lightmap/mesh` below.
- **Asset record.** `lightingAsset(lightmap, terms)` returns a small record (scales, size, radiometry, baked terms) to
  store next to the textures, for example in glTF extras.

## Any triangle mesh: `@margoengine/lightmap/mesh`

`bakeMeshLightmap(mesh, options)` bakes a triangle mesh at its own second UV set (`uv1`, glTF `TEXCOORD_1`), such as
the lightmap UVs of a glTF file or of `@margoengine/mesh-edit/modeling`'s `meshLightmapUVs`.

```ts
import { bakeMeshLightmap } from 'margoengine/lightmap/mesh';

// A 4 x 4 floor as two triangles, its lightmap UVs covering the whole map.
const baked = await bakeMeshLightmap(
  {
    positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
    uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  },
  {
    width: 64, // height defaults to width
    lights: [{ type: 'point', position: [2, 2, -2], intensity: 8 }],
    occluders: [{ positions: new Float32Array([1, 1, -1, 3, 1, -1, 2, 1, -3]) }], // casts shadows, not baked
  },
);
baked.lightmap; // RGBA8, light / baked.lightmapScale; alpha 0 where no chart reaches
baked.irradiance; // Float32 RGB per texel, HDR
```

- **Coverage.** Each triangle is rasterized in texel space conservatively: every texel whose cell it overlaps by more
  than 1e-3 texels (Hasselgren, Akenine-Moller and Ohlsson 2005). A texel whose centre is inside samples that surface
  point; a border texel samples the triangle's point nearest its centre, the nearest triangle winning, so chart
  edges are lit to their outer texels and thin slivers still get texels. `triangle` names each texel's source.
- **Lighting.** The same lights, shadows, AO and `radiometry` as `bakeLightmap`, traced through `@margoengine/bvh`
  against the mesh and `occluders`. Normals are interpolated from `normals` when given, else each triangle's own.
  Point and spot shadows skip the receiving triangle; other rays start `bias` (default 0.001) off the surface.
- **Bounces.** With `radiometry: 'physical'`, `bounces` (0 to 8) adds path-traced diffuse indirect light:
  `bounceRays` (1 to 1,024, default 16) cosine-weighted paths per texel, each hit adding its reflectance (the
  product along the path) times its direct light by next-event estimation, the estimator `./gpu` uses. The mesh
  reflects with `albedo` (default 0.8 grey) and each occluder with its own `albedo` (default the mesh's). A closed
  box under ambient light gives the exact geometric series, and one bounce off a lit wall matches the exact form
  factor on every texel.

```ts
import { bakeMeshLightmap } from 'margoengine/lightmap/mesh';

const quad = new Uint32Array([0, 1, 2, 0, 2, 3]);
const withBounce = await bakeMeshLightmap(
  { positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]), uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), indices: quad },
  {
    width: 32,
    radiometry: 'physical',
    lights: [{ type: 'directional', direction: [0, 0, 1], intensity: 2 }],
    bounces: 2,
    bounceRays: 64,
    albedo: [0.7, 0.7, 0.7],
    // A lit wall behind the floor: it blocks light and reflects it onto the floor.
    occluders: [{ positions: new Float32Array([0, 0, -4, 4, 0, -4, 4, 4, -4, 0, 4, -4]), indices: quad, albedo: [0.9, 0.4, 0.3] }],
  },
);
console.log(withBounce.irradiance[0], withBounce.rays);
```
- **Dilation.** `dilate` passes (default 2) give each empty texel next to a chart the mean of its filled neighbours,
  so bilinear filtering at chart borders reads light, not black. Leave at least that many texels between charts.
- **Checks.** UVs must be 0 to 1; `overlaps` counts texels inside two triangles (overlapping charts) and `degenerate`
  the triangles with no UV area (they still cast shadows). Size (`width`, `height` up to 2,048), texels, rays and
  bytes are checked before tracing; inputs are copied before the first await; `signal` and `onProgress` run every
  256 texels.

### Area, tube and emissive lights

`bakeMeshLightmap`, `bakeDirectionalLightmap`, `GPULightmapBaker` and `bakeLightProbes` take three more kinds of light,
all traced with shadows against the mesh and `occluders`, with the same estimator on the CPU and the GPU:

- **`areaLights`**: rectangles, the engine's `RectAreaLight` (`position`, `direction` it faces, `width`, `height`,
  `up`, `color`, `intensity` as radiance, `twoSided`), or `power` (radiant flux) in place of `intensity`. Panels,
  diffusers, windows. Sampled uniformly in solid angle (Urena, Fajardo and King 2013), so a panel close to a wall stays
  smooth; under 1e-3 sr, by area. `recess`, `sill` and `castShadow` are for live lights and are ignored here: the bake
  traces real shadows.
- **`tubeLights`**: `{ start, end, radius, color, intensity | power }`, a glowing Lambertian cylinder (a fluorescent or
  LED tube, a lamp in an opal diffuser). Each texel samples the rectangle covering the tube's outline as it sees it
  and keeps the samples whose rays meet the glowing side, so the light is the cylinder's, exactly in expectation (a
  test holds it to a fine quadrature of the cylinder). Its ends do not glow. `power` = radiance x pi x 2 pi r length.
- **`emissive`**: the mesh's front faces glow with this linear RGB radiance (3 values for all triangles, e.g. a glTF
  material's `emissiveFactor` times its emissive strength, or 3 per triangle); each occluder takes its own `emissive`.
  Glowing triangles light the rest by next-event estimation, chosen in proportion to their power; with `bounces`,
  paths that hit them count their emission too, both weighted by the power heuristic (Veach and Guibas 1995), so
  nothing is counted twice. A texel stores the light arriving at it, never its own glow (the material draws that).

Rectangles and tubes are not geometry: rays pass through them, and geometry that encloses one (a diffuser mesh around
a tube) shadows it, so leave such a fitting out of `occluders` or make its surface `emissive` instead. Shadow rays
stop `bias` short of the light, so a panel flush with a ceiling is not shadowed by the ceiling. On the CPU,
`areaSamples` (1 to 256, default 16, rounded up to a square of jittered strata) sets the shadow rays per texel for
each rectangle and tube and for the glowing triangles; path vertices take one each. The GPU takes one of each per pass.

```ts
import { bakeMeshLightmap } from 'margoengine/lightmap/mesh';

const quad = new Uint32Array([0, 1, 2, 0, 2, 3]);
const floor = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: quad,
};
const lit = await bakeMeshLightmap(floor, {
  width: 32,
  radiometry: 'physical',
  // A ceiling panel 1.2 m up, facing down, and a 1.2 m tube lamp beside it.
  areaLights: [{ position: [2, 1.2, -2], direction: [0, -1, 0], width: 1.2, height: 0.6, intensity: 3 }],
  tubeLights: [{ start: [0.5, 1.1, -3.5], end: [1.7, 1.1, -3.5], radius: 0.013, power: 30, color: [1, 0.95, 0.85] }],
  // A glowing shop sign: its front faces (wound to face the floor) emit radiance 4.
  occluders: [
    {
      positions: new Float32Array([2.5, 1, -1, 3.5, 1, -1, 3.5, 1, -0.5, 2.5, 1, -0.5]),
      indices: quad,
      emissive: [4, 2.5, 1],
    },
  ],
  bounces: 1,
  areaSamples: 64,
});
console.log(lit.irradiance[16 * 32 * 3 + 16 * 3], lit.rays);
```

Sources: C. Urena, M. Fajardo and A. King, "An Area-Preserving Parametrization for Spherical Rectangles", Computer
Graphics Forum 32(4), EGSR 2013, https://doi.org/10.1111/cgf.12151; P. Shirley, C. Wang and K. Zimmerman, "Monte Carlo
Techniques for Direct Lighting Calculations", ACM TOG 15(1), 1996, https://doi.org/10.1145/226150.226151; E. Veach and
L. Guibas, "Optimally Combining Sampling Techniques for Monte Carlo Rendering", SIGGRAPH 1995,
https://doi.org/10.1145/218380.218498, and E. Veach, "Robust Monte Carlo Methods for Light Transport Simulation", PhD
thesis, Stanford, 1997; G. Turk, "Generating Random Points in Triangles", Graphics Gems, 1990; E. Heitz and S. Hill,
"Real-Time Line- and Disk-Light Shading with Linearly Transformed Cosines", SIGGRAPH 2017 course (a line light as a
receiver-facing rectangle); J. Arvo, "Stratified Sampling of Spherical Triangles", SIGGRAPH 1995,
https://doi.org/10.1145/218380.218500 (weighed, not used: MIS with the paths covers the near field). The tests use
Lambert's polygon formula (D. Baum, H. Rushmeier and J. Winget, "Improving Radiosity Solutions Through the Use of
Analytically Determined Form-Factors", SIGGRAPH 1989, https://doi.org/10.1145/74334.74361).

## Directional lightmaps: `@margoengine/lightmap/directional`

`bakeDirectionalLightmap(mesh, options)` takes the `bakeMeshLightmap` mesh and options and returns the same lightmap
plus, per texel, the main light direction (world space; `directionMap` stores it 0.5-biased with the directionality in
alpha) and a directional colour (`directionalMap`, divided by `directionalScale`). Normal maps then still answer baked
light: `directionalIrradiance(baked, texel, mappedNormal, vertexNormal)` gives `irradiance + directional *
(max(0, n . d) - max(0, n0 . d))`, exact at the vertex normal and exact for any normal when one light plus ambient
reaches the texel. The direction is the luminance-weighted mean of the light directions (Sloan 2008's optimal linear
direction); ambient light and AO stay non-directional. The flat `lightmap` is the one `bakeMeshLightmap` bakes, with
no extra rays. `applyLightmap` draws the bake with this formula per pixel on a glTF PBR model (see below).

```ts
import { bakeDirectionalLightmap, directionalIrradiance } from 'margoengine/lightmap/directional';

const floor = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
  normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};
const baked = await bakeDirectionalLightmap(floor, {
  width: 32,
  radiometry: 'physical',
  lights: [{ type: 'directional', direction: [1, 1, 0], intensity: 2 }],
});
const texel = 16 * baked.width + 16; // a texel near the middle
// A bump that tilts the normal toward the light gets more light than the flat floor.
const flat = directionalIrradiance(baked, texel, [0, 1, 0], [0, 1, 0]);
const tilted = directionalIrradiance(baked, texel, [0.4, 1, 0], [0, 1, 0]);
console.log(flat[0], tilted[0], baked.directionMap.length); // tilted[0] > flat[0]
```

## Progressive GPU baking: `@margoengine/lightmap/gpu`

`GPULightmapBaker` bakes the same meshes as `./mesh` in WebGPU compute. Each `step()` adds passes and `texture` (an
`rgba16float` texture at the lightmap size) holds the running mean, so a viewer can draw it while it improves.

```ts
import { bakeMeshLightmapGPU, GPULightmapBaker, type GPULightmapOptions } from 'margoengine/lightmap/gpu';

const adapter = await navigator.gpu.requestAdapter();
const device = await adapter!.requestDevice(); // or pass an engine: its `gpu` is used
const mesh = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};
const options: GPULightmapOptions = {
  width: 64,
  radiometry: 'physical',
  bounces: 2,
  lights: [{ type: 'directional', direction: [0.3, 1, 0.2], intensity: 2 }],
};
{
  using baker = await GPULightmapBaker.create(device, mesh, options);
  for (let i = 0; i < 8; i++) await baker.step(8); // sample baker.texture between steps to watch it converge
  const baked = await baker.read(); // the same record as bakeMeshLightmap
  console.log(baker.passes, baked.lightmapScale);
}
const done = await bakeMeshLightmapGPU(device, mesh, { ...options, passes: 128 });
console.log(done.samples);
```

Annotating the shared options object with `GPULightmapOptions` keeps light directions typed as three-element tuples
through TypeScript's [contextual typing](https://www.typescriptlang.org/docs/handbook/type-inference.html#contextual-typing)
(TypeScript Team, TypeScript Handbook), so the same options work with both GPU baking APIs.

- **Per pass, per texel.** A shadow ray to each light (the same falloff, cone and shadow rules as the CPU bake) and
  one cosine-weighted path: its first ray is the AO sample, and with `bounces` (0 to 8, physical radiometry) each hit
  adds `albedo` times the light arriving there (next-event estimation). One pass equals the CPU direct light; more
  passes make AO and indirect light converge (Monte Carlo, error falling as one over the square root of passes).
- **Materials.** `albedo` (default 0.8 grey) for the mesh, and per occluder. Diffuse only.
- **Area and emissive lights.** `areaLights`, `tubeLights` and `emissive` (see the mesh section) take one sample of
  each rectangle, each tube and the glowing triangles per path vertex per pass, the CPU's estimator in WGSL; a CPU
  and a GPU bake of the same scene agree within their Monte Carlo error.
- **Sky with its visibility.** `sky: { zenith, horizon, ground? }` (linear RGB radiance) lights the bake from the
  dome: every path segment that leaves the scene adds pi times the sky's radiance in its direction, so a room, a
  railway carriage or an overhang gets only the sky it sees through its openings (an `ambient` light gives the whole
  dome to every texel). Zenith blends to horizon with the sine of the elevation; `ground` (default black) lies below.
- **Baked indirect.** `direct: false` leaves the texel's own direct light out of the bake and keeps what bounces (and
  the sky): draw the same sun live with its shadows and bake its bounce light, with nothing counted twice. Both need
  `radiometry: 'physical'`.

```ts
import { bakeMeshLightmapGPU } from 'margoengine/lightmap/gpu';

const adapter = await navigator.gpu.requestAdapter();
const device = await adapter!.requestDevice();
const quad = new Uint32Array([0, 1, 2, 0, 2, 3]);
const floor = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: quad,
};
// A roof 1.2 m over part of the floor: the floor under it sees less sky; the sun is drawn live, only its bounce is baked.
const roof = { positions: new Float32Array([1, 1.2, -1, 3, 1.2, -1, 3, 1.2, -3, 1, 1.2, -3]), indices: quad, albedo: [0.6, 0.6, 0.6] };
const baked = await bakeMeshLightmapGPU(device, floor, {
  width: 16,
  radiometry: 'physical',
  bounces: 2,
  direct: false,
  lights: [{ type: 'directional', direction: [-0.37, 0.47, 0.8], intensity: 3 }],
  sky: { zenith: [0.12, 0.2, 0.36], horizon: [0.3, 0.32, 0.35], ground: [0.05, 0.05, 0.05] },
  occluders: [roof],
  passes: 256,
});
console.log(baked.irradiance[0], baked.lightmapScale);
```
- **Results.** `read()` averages, dilates and encodes like `bakeMeshLightmap`. `passes` counts the passes run.
  Dispose the baker (`using`, or `[Symbol.dispose]()`) to free its buffers, texture and tree.

## Probes for moving objects: `@margoengine/lightmap/probes`

`bakeLightProbes({ volume, room, lights })` bakes a box of irradiance probes (one at each cell centre of
`volume.counts`) from the same lights and geometry as a mesh bake, so characters match the baked room. Each probe is
order-3 spherical harmonics (27 floats, `SH3` layout) of the shadowed direct lights plus gather rays that read the
room's baked lightmap where they hit it (`albedo * irradiance / pi`) and the ambient lights where they escape.
`probeIrradiance(grid, position, normal)` reads the irradiance trilinearly, in the same units as a physical lightmap.
`areaLights` and `tubeLights` are projected from `areaSamples` (default 64) shadowed samples of the radiance they
send each probe; the room's and the occluders' `emissive` faces glow for the gather rays.

```ts
import { bakeMeshLightmap } from 'margoengine/lightmap/mesh';
import { bakeLightProbes, probeIrradiance } from 'margoengine/lightmap/probes';

const lights = [{ type: 'directional' as const, direction: [0.3, 1, 0.2] as [number, number, number], intensity: 2 }];
const room = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};
const lightmap = await bakeMeshLightmap(room, { width: 32, radiometry: 'physical', lights });
const grid = await bakeLightProbes({
  volume: { min: [0, 0.1, -4], max: [4, 2, 0], counts: [4, 2, 4] },
  room: { mesh: room, lightmap, albedo: [0.8, 0.8, 0.8] },
  lights,
  rays: 128,
});
// A character at (2, 1, -2): light on its top and the floor's bounce light on its underside.
const up = probeIrradiance(grid, [2, 1, -2], [0, 1, 0]);
const down = probeIrradiance(grid, [2, 1, -2], [0, -1, 0]);
console.log(grid.count, up[0], down[0]); // 32, then up[0] > down[0] > 0
```

## Drawing a bake: `@margoengine/lightmap/apply`

`applyLightmap(target, baked, options)` draws a bake at draw time on a materials `Material` or `createMesh` mesh, a loaded glTF PBR model or a
core mesh, read on UV1 (glTF `TEXCOORD_1`). The bake can be `bakeLightmap`, `bakeGlobalLightmap`, `bakeMeshLightmap`
or a live `GPULightmapBaker`, whose texture is drawn as it improves.

- **The light added.** Diffuse reflectance (base colour times 1 minus metalness) times occlusion times the baked
  value times its scale, added to the live lighting as `Material.lightMap` adds it. A `radiometry: 'physical'` bake
  uses the Lambertian response (divided by pi); a legacy one multiplies. `intensity` (default 1) scales either;
  `response` overrides the choice. Turn off live lights the bake already holds.
- **Materials and `createMesh` meshes.** Sets `lightMap`, `lightMapIntensity` and `lightMapResponse` on each material.
  `dispose()` puts back the values it found, unless something has set another `lightMap` since.
- **glTF PBR models.** Each primitive (or those in `primitives`) draws a copy of its material record with a material
  extension that adds the light (read with `textureLoad` and filtered bilinearly in the shader, clamped at the atlas
  edge, so it binds no sampler: a PBR material under image lighting, clustered lights and shadows already uses the 16
  samplers a stage most devices allow); colours, factors and maps stay shared, so live edits show. A record that already has a
  material extension (clearcoat from `@margoengine/materials` `install`, or your own) is refused. The extension binds
  the lightmap on the device that draws it, so after a device restore a CPU bake draws the same light again from its
  own pixels. A live `GPULightmapBaker` lives on the device it was made on and goes with it: after a restore the model
  draws no baked light until you apply a new baker made on `engine.gpu`.
- **Live sky and a bake's ambient.** `ambient: 'occlude'` (glTF PBR models) multiplies the live ambient light (image
  lighting or the hemisphere ambient) by the bake's sky visibility (its `ao`, kept by `encodeLightmap`) instead of
  adding the bake's sky on top: bake the bounce light only (`GPULightmapBaker`'s `direct: false`, with an `aoDistance`
  long enough to mean the open sky) and the sky reaches each texel once, through what it sees, its reflections kept.
  The application's `intensity` and (glTF PBR models) `ambient` are live: a railway carriage's bake and its ambient go
  to 0 in a tunnel.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { applyLightmap } from 'margoengine/lightmap/apply';
import { bakeMeshLightmap, modelLightmapMeshes } from 'margoengine/lightmap/mesh';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const car = await loadGLTF(engine, '/model.glb');
const lit = [];
for (const { mesh, primitives, instances } of modelLightmapMeshes(car)) {
  if (instances) continue;
  // The sun's bounce only (its direct light is drawn live) and the sky visibility over 50 m.
  const bake = await bakeMeshLightmap(mesh, {
    width: 64,
    radiometry: 'physical',
    lights: [{ type: 'directional', direction: [-0.37, 0.47, 0.8], intensity: 3 }],
    bounces: 1,
    aoDistance: 50,
  });
  lit.push(applyLightmap(car, bake, { primitives, ambient: 'occlude' }));
}
// In the tunnel: no sky through the windows, no bounce of it.
for (const app of lit) {
  app.intensity = 0;
  app.ambient = 0;
}
engine.start();
```

- **Core meshes.** Core's shader has no UV1 or lightmap, so pass the lightmap UVs as `uv1`: a materials mesh with the
  core mesh's geometry and colour, roughness, metalness and sidedness draws in its place, parented to it (it follows
  the core mesh's transform). The core mesh draws nothing until `dispose()` gives its geometry back.
- **Directional bakes.** A `bakeDirectionalLightmap` result on a glTF PBR model is drawn directionally by default:
  the shader reads the lightmap, the main direction and the directional colour on UV1 and adds
  `irradiance + directional * (max(0, n . d) - max(0, n0 . d))` (at least 0), with `n` the normal-mapped normal and
  `n0` the vertex normal, so normal maps answer baked light. Without a normal map it is the flat lightmap.
  `directional: false` draws it flat; materials, `createMesh` and core mesh targets draw it flat (the light at the
  vertex normal), and `directional: true` on them throws. `app.directional` says which was drawn.
- **Textures.** `lightmapTexture(baked)` returns the linear `Texture` (RGBA8 for a CPU bake, the live `rgba16float`
  texture of a GPU baker) and the `lightMapIntensity` that decodes it, without mipmaps, for your own materials.

A materials mesh with a UV1 set, a live GPU baker and your own material, in one scene:

```ts
import { Engine } from 'margoengine/core';
import { Material, createMesh } from 'margoengine/materials';
import { applyLightmap, lightmapTexture } from 'margoengine/lightmap/apply';
import { GPULightmapBaker } from 'margoengine/lightmap/gpu';
import { bakeMeshLightmap } from 'margoengine/lightmap/mesh';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const floor = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};
const lights = [{ type: 'point' as const, position: [2, 2, -2] as [number, number, number], intensity: 8 }];
const geometry = {
  positions: Array.from(floor.positions),
  normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  uvs1: Array.from(floor.uv1),
  indices: Array.from(floor.indices),
};

// A CPU bake on a createMesh mesh: dispose() puts back the material's own lightMap.
const mesh = createMesh(engine, geometry, new Material({ color: '#c8b89a', roughness: 0.9 }));
const baked = await bakeMeshLightmap(floor, { width: 64, radiometry: 'physical', lights });
const app = applyLightmap(mesh, baked);
console.log(app.scale, app.directional); // the decode scale over pi, false

// A live GPU bake, drawn while it improves.
const baker = await GPULightmapBaker.create(engine, floor, { width: 64, radiometry: 'physical', lights });
const live = applyLightmap(createMesh(engine, geometry, new Material()), baker);
await baker.step(16);

// Your own material: the texture and the lightMapIntensity that decodes it.
const { texture, intensity } = lightmapTexture(baked);
createMesh(engine, geometry, new Material({ lightMap: texture, lightMapIntensity: intensity }));
engine.start();
// On teardown: live.dispose(); baker[Symbol.dispose](); app.dispose(); engine.dispose();
```

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { applyLightmap } from 'margoengine/lightmap/apply';
import { bakeDirectionalLightmap } from 'margoengine/lightmap/directional';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas);
const model = await loadGLTF(engine, '/model.glb');
// Bake the floor (its positions, normals and UV1 unwrap) with the scene's lights.
const baked = await bakeDirectionalLightmap(
  {
    positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
    uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  },
  { width: 64, radiometry: 'physical', lights: [{ type: 'directional', direction: [0.3, 1, 0.2], intensity: 2 }] },
);
// Normal maps on the model now answer the baked light.
const app = applyLightmap(model, baked);
console.log(app.directional); // true
engine.start();
// On teardown: app.dispose(); model.dispose(); engine.dispose();
```

### Baking a glTF model once: `modelLightmapMeshes`, `encodeLightmap` and `decodeLightmap`

A model loaded with `@margoengine/gltf/pbr`'s `loadGLTF` bakes node by node at its own lightmap UVs (glTF
`TEXCOORD_1`): `modelLightmapMeshes(model, filter?)` (`./mesh`) gives one record per mesh node, its primitives'
triangles together with normals and UV1 in the model's space (the file's node transforms, the rest pose), the indices
of those primitives in `model.primitives`, and for an `EXT_mesh_gpu_instancing` node its instances' matrices (bake
those through `instanceAtlas`). Primitives without `TEXCOORD_1`, points and lines, and see-through ones (alpha
`BLEND` or `KHR_materials_transmission`: window glass lets the bake's light through) are left out; `filter(name, node)`
picks nodes. Bake once, keep it: `encodeLightmap(bake)` (`./apply`) writes the bytes a player needs (size, RGBA8
lightmap, its scale, the radiometry, a directional bake's maps and the sky visibility; a 40-byte header,
little-endian), and `decodeLightmap(bytes)` reads them back into a bake that `applyLightmap(model, bake, { primitives })`
draws, with no baker, ray tracer or GPU bake at load. The HDR irradiance and texel records stay out of the file.

A kept bake must know the geometry it was laid on: set `bake.fingerprint = lightmapFingerprint(model, primitives)`
before `encodeLightmap` (which refuses a bake without one). The fingerprint hashes each primitive's positions, lightmap
UVs (UV1) and indices in their own space; `applyLightmap` hashes the model's chosen primitives again and refuses a bake
made from other geometry with a `MargoError` (`code: 'state'`) naming the mesh, so a re-exported model never draws a
stale bake wrongly lit. Files written before fingerprints (version 1) are refused by `decodeLightmap`: bake them
again. `lightmapFingerprint(mesh)` fingerprints a plain `LightmapMesh` too.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { applyLightmap, decodeLightmap, encodeLightmap, lightmapFingerprint } from 'margoengine/lightmap/apply';
import { bakeMeshLightmap, modelLightmapMeshes } from 'margoengine/lightmap/mesh';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const model = await loadGLTF(engine, '/station.glb');
const lights = [{ type: 'directional' as const, direction: [-0.37, 0.47, 0.8] as [number, number, number], intensity: 3 }];
const files: Record<string, Uint8Array> = {};
for (const { name, mesh, instances, primitives } of modelLightmapMeshes(model)) {
  if (instances) continue; // an instanced node bakes through instanceAtlas and applyInstancedLightmap
  const bake = await bakeMeshLightmap(mesh, { width: 128, radiometry: 'physical', lights });
  // The geometry it was laid on, so the player refuses it once the model changes.
  files[name] = encodeLightmap({ ...bake, fingerprint: lightmapFingerprint(model, primitives) });
}
// Later, in the player: no bake, the file's light on the same primitives.
for (const { name, primitives } of modelLightmapMeshes(model))
  if (files[name]) applyLightmap(model, decodeLightmap(files[name]), { primitives }); // throws if the mesh changed
engine.start();
```

### Sizing a model's bake and gathering its scene: `lightmapSize` and `bakeOccluders`

`lightmapSize(model, record, { texelsPerMetre = 2, scale = 1, min = 128, max = 2048 })` (`./mesh`) gives the texels a
side of one record's square lightmap. The asset's own size comes first: a node's `extras["margo:lightmapSize"]`, the
width its modeller unwrapped the UV1 charts for (padding made for that size bleeds at a smaller one), times `scale`,
at most `max`. Without it, the texel density sets the size: the square root of the record's surface area times
`texelsPerMetre` times `scale`, rounded up to a power of two and held to [`min`, `max`], so a station and a shed show the
same light detail a metre. `scale: 2` bakes a higher tier at twice the texels a side.

`bakeOccluders(records, target, { near = 300, margin = 60, albedo, instancedAlbedo })` gives a baker the scene round
one target: every other record with a vertex or an instance within `near` metres of the target's footprint (its x and z
extent plus `margin`), an instanced record's copies expanded each where it stands, with their reflectance, and the
footprint (`centre`, `half`) for a ground the caller lays under it. `near: Infinity` keeps everything (a vehicle's own
fittings, say). Pass the occluders to `GPULightmapBaker.create(engine, target.mesh, { occluders })`.

```js
import { bakeOccluders, lightmapSize } from 'margoengine/lightmap/mesh';

// Two records as modelLightmapMeshes gives them: a 40 m x 20 m platform the modeller sized, and a shed beside it.
const quad = (node, x, w, d) => ({
  node,
  name: `node${node}`,
  primitives: [node],
  mesh: {
    positions: new Float32Array([x, 0, 0, x + w, 0, 0, x + w, 0, d, x, 0, d]),
    uv1: new Float32Array(8),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  },
});
const model = { asset: { doc: { nodes: [{ name: 'platform', extras: { 'margo:lightmapSize': 256 } }, { name: 'shed' }] } }, primitives: [] };
const platform = quad(0, 0, 40, 20), shed = quad(1, 45, 6, 4);

console.log(lightmapSize(model, platform, { scale: 2 })); // 512: the modeller's 256, twice for the film tier
console.log(lightmapSize(model, shed)); // 128: 24 m^2 at 2 texels a metre, held to the floor
const { occluders, centre, half } = bakeOccluders([platform, shed], platform);
console.log(occluders.length, centre, half); // 1 [ 20, 10 ] 80
```

### Per-instance lightmaps: `instanceAtlas` and `applyInstancedLightmap`

Eighty copies of one seat drawn as one instanced mesh each need their own light: the one by the window is lit, the one
under the luggage rack is not. `instanceAtlas(mesh, matrices, { tileWidth, tileHeight, padding })` (`./mesh`) gives
every instance its own tile of one atlas (a grid, `tileWidth` x `tileHeight` texels plus `padding`, default 64 and 2)
and its own copy of the mesh under its own matrix (column-major, mesh to world, as `createInstancedMesh` and
`PBRInstances` take them), with its UV1 moved into its tile. Bake `atlas.mesh` once at `atlas.width` x
`atlas.height` with `bakeMeshLightmap` or a `GPULightmapBaker`: each instance is lit, shadowed and bounced where it
stands, the others included. `atlas.rects` holds 4 floats per instance in the layout of Unity's
`Renderer.lightmapScaleOffset` (scale u, scale v, offset u, offset v; the atlas is read at `uv1 * scale + offset`), the
per-instance lightmap placement engines use for instanced meshes (Unreal's per-instance `LightmapUVBias` likewise).

`applyInstancedLightmap(mesh, baked, atlas.rects, { intensity, response })` (`./apply`) draws it on a
`createInstancedMesh` mesh (or a materials `Material`): a material plugin reads each instance's rect from per-instance
attributes (`@margoengine/materials/instance-attributes`, fetched by instance index), so the mesh still draws every
instance in one instanced draw. The light added is `applyLightmap`'s. `app.rects` stays live (`setBuffer('rect', ...)`
re-points instances) and `dispose()` takes it off.

```ts
import { Engine } from 'margoengine/core';
import { PbrMaterial, createInstancedMesh } from 'margoengine/materials';
import { applyInstancedLightmap } from 'margoengine/lightmap/apply';
import { bakeMeshLightmap, instanceAtlas } from 'margoengine/lightmap/mesh';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
// A 0.5 m seat pan, its lightmap UVs over the whole tile, and 8 seats in a row.
const seat = {
  positions: new Float32Array([-0.25, 0.45, 0.25, 0.25, 0.45, 0.25, 0.25, 0.45, -0.25, -0.25, 0.45, -0.25]),
  normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};
const count = 8,
  matrices = new Float32Array(count * 16);
for (let i = 0; i < count; i++) matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 0.8, 0, 0, 1], i * 16);
const atlas = instanceAtlas(seat, matrices, { tileWidth: 16 });
const baked = await bakeMeshLightmap(atlas.mesh, {
  width: atlas.width,
  height: atlas.height,
  radiometry: 'physical',
  // A ceiling panel over the first seats only.
  areaLights: [{ position: [0.8, 2.2, 0], direction: [0, -1, 0], width: 1.2, height: 0.6, intensity: 4 }],
});
const seats = createInstancedMesh(
  engine,
  { positions: seat.positions, normals: seat.normals, uvs1: seat.uv1, indices: seat.indices },
  new PbrMaterial({ color: [0.6, 0.2, 0.15], roughness: 0.8 }),
  count,
);
seats.instances.setMatrices(0, matrices);
const lit = applyInstancedLightmap(seats, baked, atlas.rects);
console.log(atlas.width, atlas.height, lit.scale);
```

A per-triangle option such as `emissive` lists `atlas.count` x `atlas.triangles` triangles, instance by instance.

A loaded glTF model's instanced nodes (`EXT_mesh_gpu_instancing`, read with gltf/pbr's `instancing`) take the same
path with no wiring: `modelInstanceAtlas(model, { tileWidth })` (`./apply`) lays out every instance of every instanced
primitive (node world matrix times instance matrix, the primitive's TEXCOORD_1), and `applyInstancedLightmap(model,
baked, atlas)` gives each of those primitives its own copy of its material record (colours, factors and maps shared)
with the per-instance plugin installed on it (materials' `installModelFeatures`), so primitives that shared a material
keep their own tiles and each still draws in one instanced draw. Node matrices are the engine's after its latest
frame: draw the model once after loading, and lay out again after moving it. `app.parts` lists each primitive's plugin
and rects; disposing the model disposes the application.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { instancing } from 'margoengine/gltf/pbr-instancing';
import { applyInstancedLightmap, modelInstanceAtlas } from 'margoengine/lightmap/apply';
import { bakeMeshLightmap } from 'margoengine/lightmap/mesh';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const car = await loadGLTF(engine, '/tram-car.glb', { decoders: { instancing } });
engine.render({ delta: 1 / 60 }); // node world matrices
const atlas = modelInstanceAtlas(car, { tileWidth: 32 });
const baked = await bakeMeshLightmap(atlas.mesh, {
  width: atlas.width,
  height: atlas.height,
  radiometry: 'physical',
  tubeLights: [{ start: [-6, 2.3, 0], end: [6, 2.3, 0], radius: 0.025, power: 400 }],
});
const lit = applyInstancedLightmap(car, baked, atlas);
console.log(atlas.count, lit.parts.length);
```

Sources: Unity Technologies, "Renderer.lightmapScaleOffset", Unity Scripting API,
https://docs.unity3d.com/ScriptReference/Renderer-lightmapScaleOffset.html ; Epic Games, "FPerInstanceLightmapData"
(LightmapUVBias, ShadowmapUVBias), Unreal Engine API,
https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/FPerInstanceLightmapData ; per-instance
data fetched by instance index: F. Carucci, "Inside Geometry Instancing", GPU Gems 2, ch. 3, 2005.

## More light: `@margoengine/lightmap/global`

`bakeGlobalLightmap(quads, options)` takes every `bakeLightmap` option and adds:

- `areaLights`: rectangle lights, the same `RectAreaLight` objects as `@margoengine/clustered/area`, with
  `areaSamples` shadow rays per texel.
- `emissiveLights`: emissive quads light the others; with a `surface` callback, each emitting texel is its own light.
- `bounces` (0 to 2) and `bounceRays`: diffuse indirect light, as per-quad averages (coarse radiosity).
- `bounceMode: 'path'`: per-texel path-traced bounces instead, up to 8. Each of `bounceRays` paths per texel continues
  through up to `bounces` diffuse hits, and every hit reads the direct, area and emissive light of the exact texel it
  reaches, so bounce light follows where the light falls on a quad. A closed furnace gives the exact geometric series.
- `transmission`: quads with albedo alpha below 1 cast no shadows.
- `glassVolumes`: closed convex volumes made of bake quads cast coloured shadows (Fresnel at each boundary, Beer
  absorption inside). Light goes straight through: no refraction or caustics.

A closed furnace, a cube of six walls facing in, each emitting 1 and reflecting half: every texel reads the exact
series `pi * (1 + 0.5 + ... + 0.5^7)` with eight path bounces.

```ts
import { bakeGlobalLightmap } from 'margoengine/lightmap/global';

// One wall of the cube from -1 to 1 on `axis` at `side`, its corners counterclockwise seen from inside.
const wall = (axis: number, side: number) => {
  const corner = (s: number, t: number) => {
    const p = [0, 0, 0];
    p[axis] = side;
    p[(axis + 1) % 3] = s;
    p[(axis + 2) % 3] = t * -side;
    return p;
  };
  return [...corner(-1, -1), ...corner(1, -1), ...corner(1, 1), ...corner(-1, 1)];
};
const positions = new Float32Array([0, 1, 2].flatMap((axis) => [-1, 1].flatMap((side) => wall(axis, side))));
const furnace = await bakeGlobalLightmap(
  {
    positions,
    albedo: new Float32Array(24).map((_, i) => (i % 4 === 3 ? 1 : 0.5)),
    emission: new Float32Array(18).fill(1),
  },
  { texelsPerUnit: 2, aoRays: 1, radiometry: 'physical', bounceMode: 'path', bounces: 8, bounceRays: 4 },
);
const c = furnace.charts[0];
const texel = (c.y * furnace.width + c.x) * 4;
console.log((furnace.textures.lightmap[texel] / 255) * furnace.lightmapScale, Math.PI * ((1 - 0.5 ** 8) / 0.5));
```

## Caustics: `@margoengine/lightmap/refracted`

Baked. For live caustics from any surface mesh onto every receiver, use `SurfaceCaustics` of `@margoengine/post/caustics`.

`bakeRefractedLightmap(quads, {glassVolumes, emitters})` traces photons from point lights, finite directional beams and
rectangle lights through ideal smooth convex glass (Snell refraction, Fresnel reflection, total internal reflection,
Beer absorption, nested volumes) and deposits them at the first receiver they reach after touching glass. It returns
the native atlas with physical irradiance in its lightmap, the irradiance and hit counts per pixel, and `diagnostics`
that account for every emitted watt (deposited, escaped, absorbed, truncated, unrefracted, blocked, masked). Receivers
are opaque.

Rough glass, dispersion and bounce light after glass are options of the same call:

- a volume's `roughness` (0 to 1, or `[u, v]` for anisotropic glass along `roughnessDirection`, default +X) runs each
  photon through a Smith microsurface random walk (Heitz et al. 2016): it reflects and refracts on sampled GGX visible
  normals until it leaves the surface, so no light is lost to masking (`diagnostics.masked` stays zero) and the
  microsurface events count toward `maxEvents`;
- a volume's `dispersion` (20 / Abbe number, as on the transmission material) gives each photon a stratified wavelength
  from 380 to 780 nm, a Cauchy index fitted to `ior` and the Abbe number, and the linear sRGB of that wavelength, so a
  prism splits white light into a rainbow while a flat spectrum still adds up to the light's colour;
- `bounces` (0 to 4) lets a receiver send light that came through glass on, diffusely and times its quad albedo
  (`diagnostics.reflected` and `bounced`).

`smithG1`, `sampleVisibleNormal`, `smithLambda`, `smithNormal`, `scatterRough`, `cauchy` and `wavelengthRgb` are
exported for checks and custom tracers.

```js
import { bakeRefractedLightmap } from '@margoengine/lightmap/refracted';

const floor = { positions: Float32Array.from([-5, 0, -5, -5, 0, 5, 5, 0, 5, 5, 0, -5]) };
const result = await bakeRefractedLightmap(floor, {
  glassVolumes: [
    {
      positions: Float32Array.from([-2, 1, -2, 2, 1, -2, 2, 1, 2, -2, 1, 2, -2, 2, -2, -2, 2, 2, 2, 2, 2, 2, 2, -2]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 3, 5, 0, 5, 4, 1, 7, 6, 1, 6, 2, 0, 4, 7, 0, 7, 1, 3, 2, 6, 3, 6, 5]),
      ior: 1.5,
      roughness: [0.7, 0.1], // brushed glass: rough along X, nearly smooth along Z
      roughnessDirection: [1, 0, 0],
    },
  ],
  emitters: [{ type: 'directional', direction: [0, 1, 0], aperture: { corner: [-0.5, 3, -0.5], edgeU: [1, 0, 0], edgeV: [0, 0, 1] } }],
  photons: 4096,
});
console.log(result.diagnostics.masked); // [0, 0, 0]
```

## Denoising: `@margoengine/lightmap/denoise`

`denoiseLightmap(atlas, quads)` (for `bakeLightmap` and `bakeGlobalLightmap`), `denoiseMeshLightmap(baked, mesh)` (for
`bakeMeshLightmap`) and `denoiseTexels({ width, height, color, chart, normals, positions, variance })` (any Float32 RGB
texels) filter Monte Carlo noise out of a bake, so fewer AO and bounce rays give clean light. Each returns new arrays.

```ts
import { bakeMeshLightmap } from 'margoengine/lightmap/mesh';
import { denoiseMeshLightmap, denoiseTexels } from 'margoengine/lightmap/denoise';

const floor = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
  uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};
// A noisy bake: four AO rays per texel.
const noisy = await bakeMeshLightmap(floor, {
  width: 32,
  aoRays: 4,
  lights: [{ type: 'ambient', intensity: 1 }],
  occluders: [{ positions: new Float32Array([1, 0.5, -1, 3, 0.5, -1, 2, 0.5, -3]) }],
});
const clean = await denoiseMeshLightmap(noisy, floor, { iterations: 5, sigmaLuminance: 4 });
console.log(clean.lightmap.length === noisy.lightmap.length); // true: same size, new arrays

// Any RGB texels: a 16 x 16 grey with noise, one chart.
const color = new Float32Array(16 * 16 * 3).map(() => 0.5 + (Math.random() - 0.5) * 0.2);
const { color: smooth, variance } = await denoiseTexels({ width: 16, height: 16, color });
console.log(smooth[0], variance[0]);
```

- **Filter.** The edge-avoiding a-trous wavelet transform (Dammertz et al. 2010): `iterations` (default 5) passes of a
  5 x 5 B3 spline kernel whose taps spread 2^i texels apart. Each tap is weighted by luminance difference against the
  texel's noise (Schied et al. 2017, `sigmaLuminance` default 4), normal agreement max(0, n.n)^`normalPower` (default
  128) and distance off the receiver's tangent plane (`sigmaPlane`, default 1). The noise variance shrinks with each
  pass (filtered with the squared weights).
- **Noise.** Without a `variance`, each texel's noise is a median absolute deviation of its 5 x 5 neighbours'
  differences, so a shadow edge with less than half the window across it is not mistaken for noise. Noise-free
  texels stay as they are.
- **Charts.** Texels mix only inside their chart: each quad of an atlas, each UV island of a mesh (triangles joined at
  corners with the same UV1 and position). Atlas gutters and mesh dilation are refilled from the filtered light.
- **Limits.** CPU only; no firefly clamp; charts are filtered on their own, so a small quad's chart (a voxel face of
  4 x 4 texels) gets little smoothing; the atlas path filters the RGBA8 lightmap decoded with `lightmapScale`.

## Cycles reference measurement

After building, run `node packages/lightmap/scripts/rival-bench.mjs` from the repository root.
Requires Blender at `C:\blender\blender.exe` (override `MARGO_BLENDER`); generated data stays outside
the repository in engine-bench/batch-168/data/cornell. The complete 15-face Cornell scene is baked
on the CPU with 128 samples. Physical irradiance MAE is 0.069543 over 881 texels, relative 0.211475.
This is an open accuracy loss; see [the comparison](../../docs/whitepaper/perf-vs-rivals.md).
