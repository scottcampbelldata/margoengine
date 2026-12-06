# @margoengine/water

Gerstner water surfaces, terrain-coupled shallow-water flow, foam and spray.

Import `margoengine/water` from the `margoengine` package, or `@margoengine/water` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

A separate WebGPU water grid evaluates up to eight swell trains with analytical normals. Each train spreads into three Gerstner components with varied directions, wavelengths and gently bending crests. Advected gradient noise (random unit gradients, Perlin's 2002 quintic fade, analytic derivatives) adds wind agitation and micro-ripples, filtered separately by their screen footprint. Fresnel reflection, sun glints and wavelength-dependent absorption shade the surface. Optional terrain coupling adds conservative GPU shallow-water flow (the momentum-conservative staggered scheme of Stelling and Duinmeijer 2003 with Manning bed friction, its speed capped at half a cell per step, so falls of any height stay bounded and a swash runs up a beach), moving breaker foam and a fixed GPU spray pool.

```ts
import {Water} from 'margoengine/water';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const water = Water.attach(engine, {size: [100,100], segments: 128, height: 0, chop: 0.35});
```

For an open ocean, set `horizon: true`. The central 75% of each grid axis keeps
its original spacing and follows the camera in whole cells, so the swell
surrounds the camera wherever it goes and the waves stay put in the world. Each
outer row is a fixed ratio wider than the one inside it, out to 10 km past the
grid's edge, and the last row lies 10,000 km out, so the sea meets the true
horizon even from a camera kilometres up. Below the far clip the displaced mesh
writes its ordinary scene depth. Beyond the far clip a flat quad fills the ocean
at sky depth, where it cannot cover opaque terrain inside the camera's range.
Wave displacement and normals fade
together over those rows as the cells grow too large to resolve the wavelength.
The default grid remains bounded and centred on the origin for ponds and finite
surfaces. Use a size that keeps the shoreline and terrain map within 37.5% of
`size` of the camera, where the cells are regular.

Since 2026-11-30 a horizon sea also draws a far grid (`far`, default `true`): a polar
grid round the camera laid only over the view's wedge of azimuths (512 columns,
moved in whole column steps so it does not swim as the view turns) with 1024
rings from the regular grid's central square out to twice the horizon of a calm
sea from the eye. Its rings stay fine enough that a storm sea's long waves keep
their height out there, so far crests stand against the sky instead of fading
into a flat sheet, and the sea bends away with the earth's curve (radius
6,371 km, refraction 0.13), so the horizon dips below eye level as a real one
does. A camera whose far plane ends short of that reach keeps the outer rows for
that frame. Pass `far: false` for the old rows only, or
`{columns, rings, earthRadius, refraction}` (`earthRadius: 0` for a flat sea).
`horizonDistance(height, radius)` gives the reach of an eye's horizon.

```ts
import {Water, horizonDistance} from 'margoengine/water';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
engine.camera.far = 30000; // past twice the 8.6 km horizon of a 5 m eye
const sea = Water.attach(engine, {size: [1400, 1400], segments: 512, horizon: true, far: {columns: 512, rings: 1024}, wind: {speed: 23.5, direction: [1, 0]}});
console.log(Math.round(horizonDistance(5, 6_371_000 / 0.87))); // 8557 m
```

The five ripple layers fade according to their projected screen footprint in
the direction of each layer. A nonzero `chop` adds two short crossing wave
bands whose crests and strength vary across travelling wind patches. This is
shading detail, with the swell trains still controlling the mesh, depth and buoyancy.

```ts
import {Bloom} from 'margoengine/post/bloom';
import {Sky} from 'margoengine/sky';
import {Water} from 'margoengine/water';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
// A 4 km sea on 8 m cells: the swell follows the camera to the horizon.
const sea = Water.attach(engine, {
  size: [4096, 4096],
  segments: 512,
  horizon: true,
  waves: [{direction: [1, 0.3], amplitude: 0.9, wavelength: 48}],
});
```

Directions are XZ, dimensions/amplitudes are world units, wavelengths are positive, and phase is radians. A configured wave supplies the dominant direction and wavelength of its train; its three component amplitudes sum to the configured amplitude. Steepness defaults to 0.5 and must be 0..1. For N configured trains, each must satisfy `steepness * amplitude * (2 * Math.PI / wavelength) <= 1 / N`. Folding input and `setWaveHeight` changes reject atomically with code `failed` and a geometry help link; authored values are never silently clamped. The crest bend includes analytical derivatives and a displacement margin to preserve that bound. Agitation and micro-ripples follow the first wave's direction; each of their four layers is turned by its own angle (11° to 41°) and scaled by non-integer ratios, so no two noise lattices line up into visible streaks. Open-water sky reflections clamp below-horizon rays to the horizon and soften with roughness. Fresnel inputs are saturated before exponentiation so floating-point roundoff cannot feed a negative base into `pow`. Default water owns a shared sampleable scene-depth target with HTML; beside an effect that already captures the scene (Bloom, SSAO, DOF, a PostStack, an upscaler or anti-aliasing) it reads that capture's depth, so nothing needs passing. `depth: () => texture` still takes a depth of your own; dimensions must match the viewport. Water is opaque and Y-up. It seeds its own depth target from opaque scene depth and writes that target to resolve overlapping wave triangles; the original scene depth stays available for shoreline comparisons. Default foam history is screen-space and resets on resize/restoration. Each engine view keeps its own foam history; a view not drawn for a frame releases it.

For the sandbox optics, connect the optional packages:

```ts
const bloom = Bloom.attach(engine), sky = Sky.attach(engine);
Water.attach(engine, {
  depth: () => bloom.depthTexture,
  sceneColor: () => bloom.sceneTexture,
  refractionEdgeFade: 0.04,
  reflection: () => sky.reflectionTexture,
  lights: sky.lights,
});
```

The waves move the water's look every frame with no motion vector that follows it, so TAA's history smears them.
`water.reactiveTexture` is TAA's reactive mask for the sea: 1 where the crests move a pixel or more a frame, 0 where
nothing moves or no water is drawn. Water publishes it for each frame it draws and TAA reads it by itself, combined with
any other mask by their maximum (a sea and a river, or TAA's own `reactive`), so there is nothing to wire:

```ts
import {EngineKernel} from 'margoengine/core';
import {TAA} from 'margoengine/taa';
import {Water} from 'margoengine/water';
const kernel = await EngineKernel.create(document.querySelector<HTMLCanvasElement>('canvas')!, {backend: 'webgpu'});
Water.attach(kernel, {size: [400, 400], segments: 256, chop: 0.75});
TAA.attach(kernel); // keeps the moving waves sharp with the sea's reactive mask
```

`water.surfaceTexture` marks where the water itself is the surface drawn: an `r8unorm` texture the frame's size, 1 where
the water drew a pixel (its share at a 4x MSAA edge) and 0 elsewhere, written in the same pass as the colour, so fire or
smoke drawn over the water later is never in it. A shot or a look check reads it to treat the water as water;
`@margoengine/headless/look` `shimmerMoving` (`MovingFrames.waterSurface`) lets the water's reflection brighten or dim
smoothly with the view angle under it (KB-LOOK-TV-CREEKWATER1). Borrowed, like `reactiveTexture`: the last drawn view's,
replaced on resize, undefined before the first frame:

```ts
import {EngineKernel} from 'margoengine/core';
import {Water} from 'margoengine/water';
const kernel = await EngineKernel.create(document.querySelector<HTMLCanvasElement>('canvas')!, {backend: 'webgpu'});
const water = Water.attach(kernel, {size: [400, 400], segments: 256});
kernel.render({delta: 1 / 60});
console.log(water.surfaceTexture?.format); // 'r8unorm' after the first frame
```

`water.foamTexture` is the foam mask the last draw wrote: an `r8unorm` texture the frame's size, red the foam cover of
each water pixel (shoreline, whitecap, surf and ship foam together). Water keeps two foam masks a view and swaps them as
its clock moves, reading one as history while it writes the other, so a check that reads the foam reads it here, never
by index (KB-WATER-FOAMREAD1). Borrowed, like `surfaceTexture`: the last drawn view's, replaced on resize, undefined
before the first frame:

```ts
import {EngineKernel} from 'margoengine/core';
import {Water} from 'margoengine/water';
const kernel = await EngineKernel.create(document.querySelector<HTMLCanvasElement>('canvas')!, {backend: 'webgpu'});
const water = Water.attach(kernel, {size: [400, 400], segments: 256, whitecaps: 0.4});
kernel.render({delta: 1 / 60});
console.log(water.foamTexture?.format); // 'r8unorm' after the first frame
```

With `sceneColor`, Water traces the Snell-bent ray against opaque depth in the
current view. The sampled color and attenuation use the same intersection.
By default, a ray that leaves the viewport can continue the last scene texel,
which keeps a shallow, visually uniform bed continuous. Use a positive
`refractionEdgeFade` for patterned or high-contrast scenes to avoid stretching
the edge texel into the image. It sets the fade width as a fraction of each
viewport dimension (0 to 0.5, default 0). In fade mode, rays exiting without a
depth hit use a fallback. In open horizon water, a visible bed behind the
surface at the undistorted pixel supplies both the fallback colour and the
depth for its attenuation. If no bed is visible, Water uses the approximate
deep-water fallback. Confirmed hits near the edge blend into that same
fallback. The viewport-bounded search follows
[McGuire and Mara, 2014, §3](https://jcgt.org/published/0003/04/04/).
When Water is registered with SSR, the screen-space march can reflect solid objects across finite and open surfaces.
Water-to-water hits are omitted because the analytic sky term already includes the return from unresolved wave facets.
At a low viewing angle the rippled normal can otherwise turn neighbouring pixels into false opaque hits, replacing
sky with already shaded water and leaving thin bands. Reflections of a water surface in a solid mirror still work.
See [Heitz, 2014](https://jcgt.org/published/0003/02/03/) for microfacet masking.

See [screen-space water refraction](../../docs/limits.md#above-water-screen-space-refraction)
for the capture limits.


Without `sceneColor`, open water over a surface drawn under it (a hull, a pier
leg, the seabed mesh) shows that surface straight through, unbent, dimmed by
the water's Beer-Lambert transmittance (luminance-weighted) past the reflection
and the foam, by blending over the frame. Coastal water and water over nothing
drawn keep the approximate seabed. Pass `sceneColor` for the bent ray and the
per-channel tint.

The borrowed sky texture must be a sampleable single-layer `rgba16float` 2D texture. The borrowed scene color must be a viewport-sized single-layer `rgba16float` texture with `COPY_SRC` usage. Water retains one GPU snapshot for depth-rejected screen refraction and seabed attenuation. Without these providers, it uses a sky gradient and an approximate seabed color. Reflections represent the atmosphere, not nearby objects.

Pass an `Environment` as `reflectionEnvironment` to use the same longitude, live rotation, and HDR radiance scale as `EnvironmentBackground`. Use `() => sky.reflectionTexture` for the procedural `Sky` package. Both forms filter reflections across azimuth and elevation with a lobe widened by the wave normals' screen footprint. On open water, a down-going reflection samples horizon radiance with a softer weight to approximate occlusion by nearby waves. The HDR sky also lights the water body and refracted seabed through a cosine-weighted irradiance estimate.

The same HDR environment lights the surface and appears in Snell's window below it through `@margoengine/water/underwater`.

```ts
import {Engine} from 'margoengine/core';
import {Environment, EnvironmentBackground} from 'margoengine/environment';
import {Water} from 'margoengine/water';
import {Underwater} from 'margoengine/water/underwater';
const engine = await Engine.create(document.querySelector('canvas')!);
const sky = await Environment.attach(engine, {
  width: 2, height: 1,
  data: new Float32Array([0.3, 0.4, 0.6, 1, 0.8, 0.7, 0.6, 1]),
}, {float32: false});
EnvironmentBackground.attach(engine, sky);
const surface = Water.attach(engine, {size: [200, 200], horizon: true, reflectionEnvironment: sky});
Underwater.attach(engine, {surface, skyEnvironment: sky});
engine.render({delta: 0});
```

For clear tropical water in daylight, spread `clearTropicalUnderwater` into the underwater options.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {Underwater, clearTropicalUnderwater} from 'margoengine/water/underwater';
const engine = await Engine.create(document.querySelector('canvas')!);
const surface = Water.attach(engine, {size: [200, 200]});
Underwater.attach(engine, {surface, ...clearTropicalUnderwater});
```

For lamp-lit shots, pass `clearTropicalWater` from `@margoengine/water/lamps` as the `LampWater` option `water`. Both presets use a three-channel model anchored to the 5 m sample at BIOSOPE station STB-7. The total beam attenuation is about 0.286, 0.082 and 0.044 m⁻¹ at 610, 550 and 465 nm. The daylight pass combines molecular and particulate scattering into its existing phase model. The lamp pass keeps the two terms separate. These coefficients represent clear offshore water and may need local calibration for coastal water. [Morel et al., Optical properties of the “clearest” natural waters (2007)](https://doi.org/10.4319/lo.2007.52.1.0217) · [Morel and Maritorena, Bio-optical properties of oceanic waters (2001)](https://doi.org/10.1029/2000JC000319)

For reflections of nearby geometry, attach the optional planar adapter with a
horizontal capture aligned to the water surface. The adapter fades across the
capture edge and toward the horizon into the base reflection using the filter footprint
and projected wave offset, so an open surface does not show a hard rectangular edge.

```ts
import {Engine} from '@margoengine/core';
import {Reflector} from '@margoengine/environment/reflector';
import {Water} from '@margoengine/water';
import {WaterReflection} from '@margoengine/water/reflector';

const engine = await Engine.create(document.querySelector('canvas')!);
const surface = Water.attach(engine, {size: [80, 80], height: 0});
const reflector = Reflector.attach(engine, {width: 80, height: 80, captureOnly: true});
reflector.node.setRotation([-Math.PI / 2, 0, 0]);
WaterReflection.attach(engine, {surface, reflector});
engine.start();
```

`contactHardening: true` blurs the planar reflection by a roughness cone instead of the cross filter: a pier or hull
reflects sharp where it meets the water and softer with height above it, and the far shore softest. The cone's
roughness is the waves' slope variance inside each pixel (alpha² = 2 variance, after Toksvig 2005; the waves a pixel
resolves already bend the lookup), and at least `roughness`. It reads the Reflector's `blurTexture` (its mip chain, so
give the Reflector a `roughness` above 0) and `depthTexture`; it is fixed at construction. The cone and distance maths
are environment's (`@margoengine/environment/reflector`, "Rough reflections with contact hardening": Karis 2013,
Walter et al. 2007, Uludag 2014).

```ts
import {Engine, PbrMaterial, box} from '@margoengine/core';
import {Reflector} from '@margoengine/environment/reflector';
import {Water} from '@margoengine/water';
import {WaterReflection} from '@margoengine/water/reflector';

const engine = await Engine.create(document.querySelector('canvas')!);
const surface = Water.attach(engine, {size: [80, 80], height: 0});
engine.createMesh().setGeometry(box(0.4, 3, 0.4)).setMaterial(new PbrMaterial({color: '#6b4a2b'})).setPosition([0, 1.5, 0]);
const reflector = Reflector.attach(engine, {width: 80, height: 80, captureOnly: true, roughness: 1});
reflector.node.setRotation([-Math.PI / 2, 0, 0]);
WaterReflection.attach(engine, {surface, reflector, contactHardening: true, roughness: 0.1});
engine.start();
```

`water.depthTexture` exposes borrowed viewport depth including opaque geometry and
the water surface for subsequent effects, such as `Sky` distance fog. It is
undefined before the first draw and after disposal/restoration until drawing
resumes. Its 1x/4x sample count follows scene quality, and the texture changes on
resize or device restoration. Consumers must re-read it and must not destroy it.

`lights: sky.lights` keeps sun and moon glints aligned with their separate visible
directions through dusk, instead of reflecting the engine's blended shadow light.
Waves still break the paths into moving highlights. Custom callers can supply up
to two retained lights with `direction` (four numbers: XYZ and nonnegative intensity)
and `radiance` (three nonnegative RGB numbers), updated before each render. An empty
array disables direct glints. Omitting `lights` retains engine lighting behavior;
the application must synchronize that direction with its sun clock.

Foam is lit like the scene's diffuse surfaces: the engine light's N·L over π plus
the ambient level, so it dims with the light angle instead of glowing at full light
strength. Pass `shadows: shadows` (a `Shadows` from `@margoengine/shadows` attached
to the same engine) to darken glints and foam where the engine light is blocked.
Water binds the cascades at group 1 and samples them with the same PCSS filter as
the scene, only where a glint or foam shows. All glint lights take that one shadow
map, as the scene's single blended light does. The depth-based contact band uses
`foamDistance` in metres. Screen-space edge filtering is restricted to that
local band, so a deeply submerged object's silhouette produces no contact foam.

For close ship or quay shots, choose `contactFoam: 'surface'` when attaching Water.
It reprojects opaque depth into local positions and measures the width along
the water tangent to its intersection with the opaque surface tangent. A
grazing view can otherwise make a distant point on the hull or bed look
vertically shallow and paint an artificial rail. Missing or discontinuous
opaque depth, unresolved grazing hits and nearly parallel surfaces skip
that contact contribution. Terrain-coupled shorelines still use local bathymetry.
The default `contactFoam: 'depth'` uses vertical depth. Both modes use the same
refraction and absorption, and layer separately with moving foam from waves and wakes.
See [McGuire and Mara, *Efficient GPU Screen-Space Ray Tracing* (2014)](https://jcgt.org/published/0003/04/04/)
for perspective depth and [Matsuo and Aoki, *Depth Image Enhancement Using Local Tangent Plane Approximations* (2015)](https://www.cv-foundation.org/openaccess/content_cvpr_2015/app/2B_026_ext.pdf)
for local tangent reconstruction from depth.

```ts
import {EngineKernel} from 'margoengine/core';
import {Water} from 'margoengine/water';
const engine = await EngineKernel.create(document.querySelector<HTMLCanvasElement>('canvas')!, {backend: 'webgpu'});
Water.attach(engine, {size: [200, 200], horizon: true, foamDistance: 0.16, contactFoam: 'surface'});
```

`whitecaps` (0 to 1, default 0) breaks steep crests into white foam: where the summed slope of a crest's
components passes a threshold that falls as the amount rises, read a little ahead of the crest where spilling foam
runs down the face. The breaking crest is drawn as whitewater in two stages (Monahan 1971, "Oceanic whitecaps",
J. Phys. Oceanogr. 1(2), 139-144): the active roller, where the crest passes the threshold now, torn at its edges
and holed with dark water by a threshold on a random field whose cover is the crest's excess (Dupuy and Bruneton
2012, "Real-time animation and rendering of ocean whitecaps", SIGGRAPH Asia Technical Briefs,
https://doi.org/10.1145/2407746.2407761), and the residual foam the crest leaves, which decays and streaks down the
wind (see "Breaking crests as whitewater" under "The physics sea, drawn"). Aged foam is dimmer than fresh (Koepke
1984, "Effective reflectance of oceanic whitecaps", Applied Optics 23(11), 1816-1824); at Beaufort 8 to 10 foam is
blown in dense streaks along the wind (WMO Beaufort scale, WMO-No. 8). The breaking test is read at a point moved by a
small fractional Brownian field (Hurst 0.77, about 0.35 m at its coarsest, 2 m octave), so a patch near the camera
frays at every scale, as foam edges seen from the air do (Raizer, Novikov and Bocharova 1994, fractal dimension about
1.23), instead of drawing as a smooth oval; the field ignores the sea, so the cover is unchanged. Where whitecaps lie
over the wind's streaks the two layers stack, their optical depths adding. With
`terrain`, foam lines ring the land (ground near the sea in a few taps round each point) and drift with the
backwash, breaker foam grows, and with `spray` more and larger droplets fly from the breakers. `chop` (0 to 1,
default 0) roughens the normals: the ripple layers grow, a short wind-sea layer joins them, and five octaves of
gravity-capillary waves (25 cm to 1.8 cm) carry the slope of Elfouhaily et al.'s short-wave spectrum for a wind of
16 x `chop` m/s, so a camera a few metres off sees the fine ripples a real sea has; they fade where a pixel covers
them, and the slope they no longer show widens the glint instead.
`water.setWhitecaps(amount)` and
`water.setChop(amount)` change either from the next frame (a storm slider), and both reject values outside 0 to 1.
At 0 both draw exactly as before. Every value `Water` refuses, at construction or in a setter, throws a MargoError with
code `unsupported` and a link to [errors#ocean](https://margoengine.com/errors#ocean) (`disposed` after `dispose()`).

All foam (whitecaps, surf, shoreline and contact foam) is a bright layer of bubbles lit from above by the sky and the
sun, so it reads at night and under an overcast sky as well as in sun. Dense surf, shoreline and contact foam returns up
to about 0.85 of the light on it, as a deep bubble layer does (Kokhanovsky 2004); a whitecap is a thinner layer over the
dark water, about 0.4 to 0.55 when fresh as measured whitecaps are (Whitlock et al. 1982, Dierssen 2019), greyer as it
ages, and thin foam of any kind is greyer, the dark water showing through. Its surface
has the lumps and hollows of a broken bore, about 0.5 and 0.2 m across: lumps facing the sky and the sun are brighter
and hollows see less of the sky. The relief averages out with distance.

For beaches and inland dips, supply `terrain: {heightmap: () => texture,
origin: [-80,-80], size: [160,160]}`. The borrowed heightmap must contain world-space
Y heights in a sampleable `r32float` texture, from 2 cells per side up to the device's
`maxTextureDimension2D` (8,192 on every WebGPU device; 512 until 2026-11-24, FG-02), within its storage binding limit
(one 4-byte word a cell for a flood or river, nine for the open-sea surf, else a coded error naming the bytes). Each cell holds
water depth and exchanges conservative flux with its neighbors; higher ground
blocks flow and outlet sills retain puddles as the sea recedes. A GPU connectivity
pass identifies below-sea-level cells connected to the map boundary. Those open-sea
cells get breaking surf by default (next section); enclosed basins receive no offshore forcing. Initially, depressions below the mean sea level are filled;
higher depressions start dry. Resize preserves simulation state, while replacing
the height texture or restoring the device resets it. All simulation textures,
bind groups and pass descriptors are retained between frames.

### Surf on a beach

A swell running onto a sloping beach shoals, turns toward the shore and breaks in lines, with no surf options: give the
water `waves` and a `terrain` map whose open sea reaches the map edge. When the flow starts, a GPU pass solves each
open-sea cell's travel time from deep water (an eikonal, relaxed over the eight neighbours), so every swell component
arrives with its phase delayed and its crest turned by the depth (Snell's law). Its wavenumber follows the depth
(Fenton and McKee 1990), its height grows by linear shoaling and is capped at 0.78 of the depth (McCowan), and the
breaking wave takes a skewed, forward-leaning shape fitted to measured surf (Abreu et al. 2010, Ruessink et al. 2012).
Breaking crests carry a roller of white foam with a lacy trail behind it. Breaking is short-crested: it starts and
stops along each crest in sections about 0.45 surf wavelengths over the swell's directional spread long (Baker et al.
2023), the white water thins where a section breaks less, its toe is ragged and its body has holes. The broken water
turns grey-green with
stirred sand, and short wind waves fade where the swell breaks. Seaward of 0.9 m of depth the surface is this analytic
surf; between 0.9 and 0.35 m it hands over to the conservative shallow flow, which it drives (height and flux, as a
numerical wave maker), and the flow carries the bores up the sand: it carries their momentum (Stelling and Duinmeijer
2003) and drags on the sand (Manning n 0.02), so a 1 m, 60 m swell on a 1:50 beach runs 0.126 m up it on 0.78 m cells,
near Hunt's 0.155 m for regular waves (more on finer cells), and a solitary wave runs up within 1.5% of Synolakis 1987.
The flow spins up over the surf's last 40 s before its first frame, so the swash and the wet sand are there from the
first frame (about 0.4 s more on the first frame on WebGPU for a 512 x 82 map, 3 s on the WebGL2 layer; about 4.5 s of
GPU time for a 512 x 512 map on a laptop GPU). That set-up goes to the GPU ahead of the frame in pieces of at most
2^18 workgroups, each its own submission, so no single submission runs past the 2 s after which Windows resets the GPU
(KB-SCENES-DUNE-ARCHANG1). It reads the heightmap as uploaded; a heightmap you write on the GPU in the same frame's
command encoder is not ready for it, so write it in an earlier frame or submission. Still water
(`still`) and `water/rivers` get no surf field. The surf follows the train with the most height (the peak of the sea), so a wind sea (`wind`, no `waves`) breaks
too; until 2026-11-17 its near-empty long trains set the field and its waves never broke (KB-WATER-SURFFIELD1).

**The breaker line on the CPU.** Give `terrain.heights` (the heightmap's values, row by row along z) and
`water.breakerLine()` returns where the swell starts breaking: the seabed contour at `breakerDepth`, the deepest water
where the shoaled root-mean-square height of the sea reaches 0.78 of the depth, as [x, z] segments. It follows `setWind`
and `setWaveHeight` and is kept until they change it. A `WeatherDrive` reads it from every `water:N` in the scene to
thicken the sea spray near the breakers; `breakerDepth(waves)` and `contourSegments(heights, origin, size, level)` are
exported for other uses.

```ts
import { Engine } from '@margoengine/core';
import { Water } from '@margoengine/water';
const engine = await Engine.create(document.querySelector('canvas')!, { backend: 'webgpu' });
// A beach along z: dry sand at x < 0, the seabed falling 1 m per 50 m to 7 m deep at the map edge.
const side = 256;
const ground = new Float32Array(side * side);
for (let j = 0; j < side; j++)
  for (let i = 0; i < side; i++) {
    const x = ((i + 0.5) / side) * 400 - 50;
    ground[j * side + i] = x > 0 ? -x / 50 : -x / 28;
  }
const heightmap = engine.gpu!.createTexture({
  size: [side, side],
  format: 'r32float',
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
});
engine.gpu!.queue.writeTexture({ texture: heightmap }, ground, { bytesPerRow: side * 4 }, [side, side]);
const water = Water.attach(engine, {
  size: [1200, 1200],
  segments: 128,
  horizon: true,
  // `heights` is the same ground on the CPU, for the breaker line.
  terrain: { heightmap: () => heightmap, origin: [-50, -200], size: [400, 400], heights: { data: ground, width: side, height: side } },
  // A 60 m swell of 1 m height heading for the beach.
  waves: [{ direction: [-1, 0], amplitude: 0.5, wavelength: 60, steepness: 0.35 }],
});
// The swell starts breaking about 1 m deep, 50 m out on this 1:50 beach.
console.log(water.breakerLine()[0]);
```

The surf adds 32 bytes per heightmap cell of GPU memory (two travel-time fields), built once when the flow starts and
again when the heightmap is replaced or the device restored. Limits are in `docs/limits.md` (Water surf).

Standing water above the sea takes `fill` and `still`. `fill(x, z)` gives the surface height per heightmap texel (undefined
for none), read once when the flow starts: cells below it fill up to it, cells whose ground stands above it stay dry and
hold that height for the mesh around them. `still: true` stops the flow there: the surface stands, a sloped one included,
and no flow pass runs after the first frame, so a river costs only its draw. Without `still`, a fill starts the flow.

```ts
import { Engine } from '@margoengine/core';
import { Water } from '@margoengine/water';
const engine = await Engine.create(document.querySelector('canvas')!, { backend: 'webgpu' });
// A channel 12 m wide along z, its bed rising 2 m per 100 m, on banks 30 m higher.
const side = 128;
const ground = new Float32Array(side * side);
for (let j = 0; j < side; j++)
  for (let i = 0; i < side; i++) {
    const x = (i + 0.5) * 4 - 256;
    const z = (j + 0.5) * 4 - 256;
    ground[j * side + i] = 15 + z * 0.02 + (Math.abs(x) <= 6 ? 0 : 30);
  }
const heightmap = engine.gpu!.createTexture({
  size: [side, side],
  format: 'r32float',
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
});
engine.gpu!.queue.writeTexture({ texture: heightmap }, ground, { bytesPerRow: side * 4 }, [side, side]);
Water.attach(engine, {
  size: [512, 512],
  segments: 128,
  terrain: { heightmap: () => heightmap, origin: [-256, -256], size: [512, 512] },
  fill: (x, z) => (Math.abs(x) <= 14 ? 16.5 + z * 0.02 : undefined),
  still: true,
});
```

### A creek under a clipmap terrain: `WaterBanks` (`@margoengine/water/banks`)

A clipmap terrain (`@margoengine/terrain`) samples its heights only at its ring vertices, whose spacing doubles ring by
ring. Far off, a channel narrower than a ring cell is bridged by triangles between its banks, which stand above the
water, so the water shows only where a vertex happens to fall in the channel. `WaterBanks` gives the water the terrain's
own heightmap and ring layout: each surface vertex moves toward the eye along its view ray until it stands as high as
the rings' error there (the same pixel, a nearer depth), and fragments over ground at or above the surface are dropped,
so the waterline follows the heights, not the rings. Near the camera, where the rings sample every texel, the water is
drawn as before. The error allowed is `slope` (default 0.25) times twice the ring spacing, less one texel, at most
`limit` metres (default 2). `BiomeView` attaches one to its river and lake water. The Water must be bounded
(`horizon` false).

```ts
import { Engine } from '@margoengine/core';
import { Terrain } from '@margoengine/terrain';
import { Water } from '@margoengine/water';
import { WaterBanks } from '@margoengine/water/banks';
const engine = await Engine.create(document.querySelector('canvas')!, { backend: 'webgpu' });
// 1 m heights over 512 m: a 6 m channel along z, its banks 2 m up, still water 1 m deep.
const side = 513;
const ground = new Float32Array(side * side);
for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) ground[j * side + i] = Math.abs(i - 263) < 3 ? 0 : 2;
const heightmap = engine.gpu!.createTexture({
  size: [side, side],
  format: 'r32float',
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
});
engine.gpu!.queue.writeTexture({ texture: heightmap }, ground, { bytesPerRow: side * 4 }, [side, side]);
Terrain.attach(engine, {
  origin: [-256, -256],
  size: [512, 512],
  heightScale: 1,
  clipmapAnchor: 'camera',
  layers: Array.from({ length: 4 }, () => ({ height: [-10, 10] as const, slope: [0, 1] as const, scale: 0.25 })),
  textures(device) {
    const layers = device.createTexture({
      size: [1, 1, 4],
      format: 'rgba8unorm-srgb',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: layers }, new Uint8Array(16).fill(120), { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1, 4]);
    return { heightmap, layers };
  },
});
const water = Water.attach(engine, {
  size: [512, 512],
  terrain: { heightmap: () => heightmap, origin: [-256, -256], size: [512, 512] },
  fill: (x) => (Math.abs(x - 7) < 12 ? 1 : undefined),
  still: true,
});
WaterBanks.attach(engine, { surface: water, heightmap: () => heightmap, origin: [-256, -256], size: [512, 512] });
```

Rendering blends offshore swells into the shallow simulation according to ocean
connectivity and seabed depth, including blend derivatives in the surface normals.
Deep ocean keeps the same wave field on both sides of the map boundary. The outer
four cells (at least 4 m, capped at a quarter of the map) fade sampled seabed color
into its approximation. Outside the map, the nearest open seabed sample deepens
at 0.35 m/m; extend the heightmap to represent distant shoals. Optical depth stays
continuous across the map edge. Refraction samples submerged geometry only, where the
ray bent by Snell's law meets it: at a grazing view, ground far along the unbent eye ray stays hidden, since its light
could leave the water only outside Snell's window;
clear-depth sky pixels never become seabed color. Shoreline fragments retain
helper lanes until their screen derivatives are complete, then discard dry cells.

The solver runs three GPU substeps per frame and caps elapsed simulation time at
1/15 second after a stall. Fast shallow flow generates breaker foam, which advects
and decays with the water. Set `spray: true` with terrain coupling to enable a fixed
GPU droplet pool of `sprayCount` droplets (a multiple of 64 from 64 to 65,536, 32 B each; default 4,096), with gravity,
water/terrain collision and soft depth fading. Droplets fly from the breakers, and clumps of spray burst up cliffs and
sea stacks in open water where a swell crest drives its water into them (the swell's orbital velocity into the wall),
and up any wall the flow itself runs at (flood or surge water: the speed into the wall of the water one cell out). It approximates breaking surf and wall impact; it
does not solve overturning wave volumes or erosion. Use heightmap cells of roughly 0.5 metres or larger for this preset;
very small cells require more substeps.

`water.setSeaLevel(y)` moves the mean sea level (world Y, -100,000 to 100,000; `water.seaLevel` reads it) every frame
without rebuilding anything. With terrain coupling the flow's map edge and open-sea cells follow it, so a level raised
slowly floods the land below it from the sea and a fall drains it again: a storm surge or a tide. The open sea, the surf
and the wave queries ride on the new level. `test/surge.browser.mjs` raises a beach's sea by 1 m over 10 s: a cell at
0.45 m floods to 0.55 m within 0.1 m, ground at 1.45 m stays dry, the sea holds its still-water volume at rest (within
1%) and at the raised level (within 2%), and after the fall the beach drains to under 0.02 m and the sea returns to its
volume within 2%, on WebGPU and the WebGL2 layer.

`water.setFarField({sides, profile, range, spread})` (null by default, read every frame) makes the open sea past the
terrain's sea sides a long wave instead of one level: `profile` is the rise over the sea level at 2 to 64 evenly spaced
distances from 0 to `range` metres past the sides (the last holds beyond), and near a side the sea starts from the flow's
own edge level where water stands there, its difference spread as 1 / sqrt(1 + r / `spread`) (default the terrain's
longer side). The surface, its normals and the wave queries all carry it. `water/flood` sets it from its surge and
tsunamis (see "The sea, tsunamis, wind and rain").

```ts
import {Water} from 'margoengine/water';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const N = 64, ground = new Float32Array(N * N).map((_, k) => -2.95 + 0.1 * (k % N)); // a beach rising along x
const device = engine.gpu!; // WebGPU, or the WebGL2 compatibility layer's device
const heightmap = device.createTexture({size: [N, N], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
device.queue.writeTexture({texture: heightmap}, ground, {bytesPerRow: N * 4}, [N, N]);
const sea = Water.attach(engine, {size: [64, 64], segments: 64, spray: true, sprayCount: 16384,
  terrain: {heightmap: () => heightmap, origin: [-32, -32], size: [64, 64]}});
let t = 0;
const frame = () => {
  t += 1 / 60;
  sea.setSeaLevel(Math.min(1, t / 10)); // a 1 m surge over ten seconds
  engine.render({delta: 1 / 60});
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
```

`water.setWaveHeight(meters)` scales the existing spectrum to that largest configured train
amplitude without recreating geometry. It validates the complete spectrum before
changing any amplitude, rejecting heights that would fold the surface.

`water.coastalDepthTexture` exposes the borrowed current coastal state for optional
terrain wetness and diagnostics. Its `rgba32float` channels hold water depth (R),
ground height (G), foam (B) and breaker intensity (A), with `COPY_SRC` usage. It is
undefined before the first simulation frame, after disposal and during device
restoration. It alternates between the flow's retained textures; sample the getter
each frame and never destroy its result. `TerrainColors` can use it to animate wet
sand while keeping the grass/dirt blend anchored to ground height.

Waves fade smoothly between two and four grid-diagonal lengths and are omitted
below two, preventing short waves from exposing the triangle pattern. Increase
`segments` to retain smaller ripples. Both displacement and analytical normals use
the filtered amplitude, accounting for each component's wavelength and crest bend.

Apache-2.0. Optional, tree-shakable package; core peer: ^0.1.0 || ^1.0.0.

Build and unit tests: npm test --workspace @margoengine/water

Wave glints, foam and spray use the engine's directional radiance and intensity,
so optional sky moonlight produces cool reflections without daytime-white surf.
The water body uses the scene's ambient floor; a borrowed sky environment carries
the matching night sky into Fresnel reflections.

Physical WebGPU all-shore run-up/recession, beach surf (shoaling, depth-limited breaking, foam), deep isolated-basin retention, curved-crest/normal, zero-amplitude, channel, spray, whitecaps and chop, triangle-order, coastal-seam,
refraction (depth-checked bent rays), HDR sky radiance, contact foam and device-restoration checks. Run every Water browser suite from the repository root with
`npm run check:gpu-packages -- --only=water`. Set `MARGO_COMPAT=1` for the WebGL2 compatibility layer.
(build core, post and terrain packages first). Each suite runs with its own time limit.

## A sea from the wind

A Water with no options already has this sea: with neither `waves` nor `wind`, `wind` is 6 m/s (a gentle breeze: 0.8 m significant height, 0.17% of the sea under foam, a glitter lobe to match). Passing `waves` keeps exactly your trains and the old calm default, two trains along [1, 0.3] and [1, 0.6] with amplitudes 0.3 and 0.15 and wavelengths 12.73 and 7.19 m, is
`waves: [{direction: [1, 0.3], amplitude: 0.3, wavelength: 12.73, phase: 0.43}, {direction: [1, 0.6], amplitude: 0.15, wavelength: 7.19, phase: 2.17}]` (with `whitecaps` 0 for the old unbroken crests). `setWind` throws on a Water made with `waves`.

Give `wind` (m/s at 10 m, or `{ speed, fetch, direction }`) and the swell trains become the fetch-limited JONSWAP sea of
that wind: `Hs = 0.0016 sqrt(g F / U^2) U^2 / g`, never above the fully developed `0.22 U^2 / g` (10 m/s over 100 km is
1.6 m, a 6 s peak and 57 m crests). The eight trains sit on fixed wavelengths from 2 m to 1,500 m, so `setWind` changes
only their amplitudes, directions and steepness, every frame if you like (a `fetch` or `direction` you leave out, or pass as `undefined`, keeps the one the Water holds), and no wind from 0 to 100 m/s folds the surface
(each train's steepness keeps `steepness * amplitude * k` under `1 / trains`). Wind 0 is a flat sea. `wind` is ignored when
`waves` is given. `@margoengine/water/sea-state` is the same sea as plain numbers, with no GPU:

```ts
import {Water} from 'margoengine/water';
import {seaState, whitecapCoverage} from 'margoengine/water/sea-state';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const sea = Water.attach(engine, {size: [4096, 4096], segments: 512, horizon: true, wind: {speed: 8, direction: [1, 0.3]}});
// A front arrives: the sea builds over the next seconds, the trains keep their wavelengths.
let speed = 8;
const frame = () => {
  sea.setWind({speed: (speed = Math.min(25, speed + 2 / 60)), direction: [1, 0.3]});
  engine.render({delta: 1 / 60});
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
const state = seaState(25);
console.log(state.significantHeight, state.peakPeriod, state.peakWavelength, whitecapCoverage(25));
```

With `wind` set and `whitecaps` omitted, the foam coverage follows Callaghan et al. (2008). It targets 0.25% at
8 m/s and 2.36% at 15 m/s independently of `chop`. Coverage begins at 3.7 m/s and holds at 7.59% after the
model's upper wind speed of 23.09 m/s. `setWind` updates the coverage along with the sea. Pass `whitecaps` from 0 to 1
to set foam by hand. A value of 0 turns it off. The sun's glitter widens with the wind too. With `wind` set, the glint lobe gets the
rest of Cox and Munk's mean square slope `0.003 + 0.00512 U` after the swell and ripples (its half width at 2 and 12 m/s
is within a factor 1.5 of Cox and Munk's crosswind slope, `test/glitter.browser.mjs`). The sea's body is lit by the sky it
mirrors: a Water with no options under a night's low ambient is not brighter than the sky above the horizon
(`test/night-sea.browser.mjs`); a clear day's sky lights it as before.

`seaState(U, {fetch, direction, trains, seed})` returns the significant height, peak period and wavelength, whether the sea
is fully developed, its estimated whitecap and streak coverage and the `waves` for `WaterOptions.waves`.

### Storm foam: wind-blown streaks

Past about 24 m/s the breaking crests cover no more of the sea (Callaghan et al.'s 7.6%), yet a storm sea keeps turning
whiter: the wind blows the foam and spume off the crests into long, dense streaks along the wind until the whole surface
is white (WMO Beaufort force 9 to 12). Holthuijsen, Powell and Pietrzak measured that white cover from aircraft in
hurricanes ("Wind and waves in extreme hurricanes", J. Geophys. Res. 117, C09003, 2012,
https://doi.org/10.1029/2012JC007983): `foamCoverage(U) = 0.98 tanh(0.00255 exp(0.166 U))`. The streaks are what lies
past the whitecaps, `streakCoverage(U)`: none below about 20.6 m/s, about 6% at 24 m/s, 18% at 28 (force 10), 27% at 30
(force 11), 94% less the caps at 40. `streaks` (0 to 1, the share of the sea they cover) follows the wind by default, so a
storm Water needs no option; `water.setStreaks(cover)` sets it by hand and `setStreaks(null)` hands it back to the wind.
They are drawn by the same threshold on a random field as the residual foam, three metres across and six times as long,
wandering a little across the wind, and drift down-wind at 3% of the wind speed (Wu 1983); each streak is fresh foam,
white at its core however sparse the streaks are. `test/whitecap-coverage.browser.mjs` counts them in the drawn frames:
35.9% of the sea white at 30 m/s against 32.7% for caps and streaks together, 70.8% against 69.7% at 36 m/s.

```ts
import {Water} from 'margoengine/water';
import {streakCoverage} from 'margoengine/water/sea-state';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
// A force 10 to 11 storm: the logged 55 knots is 28.3 m/s; whitecaps and streaks both follow the wind.
const sea = Water.attach(engine, {size: [4096, 4096], segments: 512, horizon: true, wind: {speed: 28.3, direction: [1, 0.3]}});
console.log(streakCoverage(28.3)); // about 0.19 of the sea under streaks
sea.setStreaks(0); // the caps alone
sea.setStreaks(null); // back to the wind's
```

### The open sea of the wind: `windSea`

Eight trains on fixed wavelengths repeat along the sea, so a sum of them drew the far sea in even parallel rows of
crests (KB-WATER-FARROWS1). A Water with no `waves` and no `sea` therefore draws the open sea from `windSea` of its
wind: the same JONSWAP spectrum (the same `Hs` and peak) as 896 linear waves on 32 log-spaced frequency bins from 0.6 to
6 times the peak frequency, each bin's energy in 28 waves of equal energy whose directions follow the sech^2 spread of
Donelan, Hamilton and Hui (1985) with Banner's (1990) width above 1.6 times the peak (Horvath 2015), each wave with its own
frequency inside its bin (single summation, Jefferys 1987), so no two waves share a wavenumber and the sum never repeats.
The eight trains stay for the coast (`terrain`): its surf, run-up, spray and flow, and the ripples' direction.
`setWind` rebuilds the sea, `setWaveHeight` scales it with the trains, `sample` and `WaveQuery` read it, and the
whitecaps break on its crests (its first 64 waves, two of each bin, stand for all of it). `windSea(U, {fetch,
direction, seed})` is also a `WaterSea` of its own: pass it as `sea` (with `waves` for a coast's trains) to draw another
seed. `test/far-rows.test.js` measures the rows on the drawn surface: 64 lines along the sea, the strongest
autocorrelation of the height at lags of 100 m to 1 km scores 0.08 for this sea, 0.39 for the eight trains and 0.30 for
the dune coast's four, under a bound of 0.28 from `SpectralSea` of the same spectrum at four seeds.

```ts
import {Water} from 'margoengine/water';
import {seaState, windSea} from 'margoengine/water/sea-state';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
// The default: the open sea is windSea(12), 896 waves; the trains of seaState(12) drive only a coast.
const water = Water.attach(engine, {size: [1200, 1200], segments: 512, horizon: true, wind: 12});
// Another seed of the same sea, with the trains kept for a coast.
const other = new Water({sea: windSea(12, {seed: 7}), waves: seaState(12).waves});
console.log(windSea(12).significantHeight, water.sample(0, 0).height, other.sample(0, 0).height);
engine.render({delta: 1 / 60});
```
[Wind-only whitecap fit](https://doi.org/10.1029/2008GL036165)

`@margoengine/water/gyre-current` models a rotating, converging surface current. Pass it to `TracerSolver` as `water`, alongside wind and Stokes drift when those belong in the scene. Tangential and inward speeds reach their peaks at `radius / √5` and fade toward the centre and rim. The current fades below the surface and reaches zero at `mixedLayerDepth`.

```js
import { TracerSolver } from '@margoengine/physics/tracers';
import { PhysicsWorld } from '@margoengine/physics/world';
import { gyreCurrent } from '@margoengine/water/gyre-current';

const current = gyreCurrent({ center: [0, 0], radius: 100, swirl: 0.5, convergence: 0.1 });
const tracers = new TracerSolver();
const world = new PhysicsWorld().add(tracers, {
  water: current,
  sources: [{ material: 'oil', position: [40, 0, 0], rate: 1 }],
});
world.advance(60);
```

The preset is a steady, axisymmetric approximation for horizontal advection. Basin boundaries, seasonal variability, vertical return flow and actual leakage rates require a site-specific current field. [Maximenko, Hafner and Niiler, Pathways of marine debris (2012)](https://doi.org/10.1016/j.marpolbul.2011.04.016) · [van Sebille, England and Froyland, Origin, dynamics and evolution of ocean garbage patches (2012)](https://doi.org/10.1088/1748-9326/7/4/044040)

The contact trail reads the same per-view foam history throughout a held water time. A backward water seek starts
with an empty trail. Forward draws age the trail by elapsed time on the Water clock.

In depth-limited surf, the residual trail has finite sections along each breaking crest. Section length follows
the swell's directional spread. The trail fades toward each end, and the shader filters along the crest's
projected pixel width so the gaps remain visible in grazing views. The active roller keeps its own crest profile.
[Directional wave-basin observations](https://doi.org/10.1016/j.coastaleng.2023.104327)

### The physics sea, drawn: `sea`

Pass a physics sea (`SpectralSea` of `@margoengine/physics/sea`, or anything with `waveComponents(t, out)`) as `sea` and
Water draws its waves in place of the swell trains (with `waves` as well, those trains are not drawn on the open sea but
still drive a coast's surf, run-up, spray and flow, and the whitecaps break on the sea's first 64 waves): the same linear waves, the same spectrum, phases and seed, at
Water's time (`setTime`, or the frame clock), so a hull floating on `sea.sample` rides the waves the camera sees. Each
frame the sea works out every wave's phase at that time in doubles and Water uploads them once as f32 (at most
`WATER_SEA_WAVES`, 896, which holds every bin of the wave solver's default spectrum); the shader sums them as the
physics does, height `a cos(theta)`. `choppiness` (0 to 1, default the sea's own `choppiness`) moves each surface particle
along its orbit as well, -lambda A coth(k D) k/|k| sin(theta) (Tessendorf, "Simulating Ocean Water", SIGGRAPH course
notes 2001; Fournier and Reeves, "A simple model of ocean waves", SIGGRAPH 1986), so crests stand sharp and troughs
broad, and `sample` answers for the particle over (x, z) by Newton's method, as the sea's own query does
(`test/sea-choppiness.test.js`: within 2 mm of `sea.sample` on a 6.7 m sea; the Eulerian mean sits
lambda sum k A^2 / 2 under the still level). Waves shorter than two of the mesh's samples fade out of the drawn surface,
as the swell's do; their slope is not lost: the fragment draws the height gradient of every wave the mesh dropped,
filtered again by the pixel's footprint along the wave, so a low camera keeps the short waves' relief and the far
sea's light and dark wave faces reach the horizon (KB-WATER-SEALOD1, `test/sea-lod.browser.mjs`: the far band of a
6.7 m sea at 2 km and beyond has 4.4 times a flat sea's luma spread; before, the same). The far silhouette is still the
mesh's (`docs/limits.md`, "Drawn sea"). The wind still drives what is only seen: the shading ripples, the glints and the
foam patterns, which are not part of the surface a query reads. `test/sea-agreement.browser.mjs` captures the drawn surface
at 2,000 vertices over three times (to an hour) and checks height and normal against `sea.sample` inside the bound in
`docs/limits.md` ("Drawn sea"), on WebGPU and the WebGL2 layer: on an Apple M6 the largest height difference is 0.002 mm.

```ts
import {Water} from 'margoengine/water';
import {Engine} from 'margoengine/core';
import {SpectralSea} from 'margoengine/physics/sea';
import {jonswap} from 'margoengine/physics/waves';

const engine = await Engine.create(document.querySelector('canvas')!);
const spectrum = {
  frequencies: Float64Array.from({length: 34}, (_, i) => 0.04 * 25 ** (i / 33)),
  directions: Float64Array.from({length: 24}, (_, j) => (2 * Math.PI * j) / 24),
  energy: new Float64Array(34 * 24),
  depth: 40,
  density: 1025,
};
jonswap({height: 2, period: 8, direction: 0}, spectrum);
const sea = new SpectralSea({waves: spectrum, seed: 1});
const water = Water.attach(engine, {size: [400, 400], segments: 512, sea, choppiness: 1});
water.setTime(12);
engine.render({delta: 0});
console.log(sea.sample(0, 0, 12).height.toFixed(2)); // the height the camera sees at the origin
```

A sea breaks white as the swell does: `whitecaps` (or the wind's automatic foam) reads the sea's waves in the breaking
test, their summed slope a little ahead of each crest against the threshold, filtered by the pixel footprint as the
surface filters them (`test/sea-whitecaps.browser.mjs`; before KB-WATER-SEACAPS1 a sea drew no caps at any amount).

#### Breaking crests as whitewater

On a `sea`, every part of the whitewater is a function of the wave clock, so a still at any time is exact, at 24 fps,
30 fps or after a seek, and nothing is kept from frame to frame (`test/sea-whitewater.browser.mjs` draws a frame at
31 s directly, after 32 frames from 30 s, and after a jump to 55 s and back: the same pixels).

- The roller (stage A): the first `SEA_ROLLER_TIME` (0.31 s, a tenth of the residual's decay time) of a breaking
  crest's foam, so it is a band on the forward face from the breaking read to the crest top (Duncan 1981's breaking
  region) and covers about a tenth of what the residual foam covers, as Monahan and Lu (1990) measured at sea. Its
  strength is the cover of a five-octave random field thresholded as Dupuy and Bruneton do, so its leading edge breaks
  into tongues (1.6 times as long down the wind as across), lace and holes. Before KB-SEA13-CRESTBAND1 the crest was
  a solid white band with a clean leading edge; before KB-SEA13-SLABS1 the roller was every point whose slope sum
  passed the threshold, a window that widened with the crest's excess until whole wave faces were white.
- The foam layer has a thickness: how far a point lies inside its patch of the random field (0 at the edge, most at the
  core) times an optical depth of 0.21 per unit, so a full roller reflects about 0.55 over dark water (fresh whitecaps measure 0.4 to 0.55:
  Whitlock et al. 1982, Koepke 1984) and its edges are thin and see-through. The water shows through the layer by its
  Kubelka-Munk transmittance, so lace and old streaks are grey-green over the sea, not flat white paint.
- The residual foam: the crest sum C = sum a k e^{-i(theta - 0.4)} gives, by its argument and its rate of turn, the
  time since the last crest passed each point. The sea is summed again at that instant, and only a crest that passed
  the threshold then leaves foam, which decays as e^{-age/tau} with tau = `SEA_FOAM_DECAY`, 3.1 s: the middle of the
  1.4 to 4.8 s effective decay times measured on 552 breakers (Callaghan, Deane, Stokes and Ward 2012, "Observed
  variation in the decay time of oceanic whitecap foam", JGR Oceans 117, C09015, https://doi.org/10.1029/2012JC008147).
  It breaks up by the same threshold on a field stretched eight times down the wind (a gale's dense streaks), and its
  layer thins as it ages (its patches shrink into the field's deepest hollows, so their depth falls with their cover,
  to a reflectance near Koepke's 0.22), so it reads as greying lace and streaks. A hand `whitecaps` amount a covers a of `WHITECAP_MOST_COVER`, 7.6% of the sea (Callaghan et al. 2008
  at 23 m/s, the most measured), rollers and residual foam together: 0.3 is about a near gale, 1 a storm. Before
  KB-SEA13-SLABS1 an amount a covered a / 4, so `whitecaps: 0.9` whitened 22.5% of the sea, three times any storm.
- The foam is carried by the waves' surface Stokes drift, sum omega a^2 k, so patches move down-sea as material and
  do not slide with the crests.
- Coverage, the rollers and the residual foam together, follows the wind as Callaghan et al. 2008 measured it
  (`test/whitecap-coverage.browser.mjs`; the thresholds come from `test/whitecap-calibrate.browser.mjs`).
- Spray torn off the crests is `Spindrift` below, which breaks on the same calibrated threshold
  (`whitecapThreshold(rows, count, whitecaps)`).

`seaFoamState(rows, count, x, z)` is the float64 twin of the physics part (age, local frequency, the crest then,
residual decay and drift) for a sea's rows as `waveComponents` writes them:

```ts
import {seaFoamState, SEA_FOAM_DECAY} from 'margoengine/water';

const k = (2 * Math.PI) / 150; // one 150 m wave, a k = 0.3, running along -X
const rows = Float64Array.of(-k, 0, 0.3 / k, 0.7 - Math.sqrt(9.81 * k) * 40); // its phase at t = 40 s
const state = seaFoamState(rows, 1, 0, 0);
console.log(state.since.toFixed(2), state.residual.toFixed(3), SEA_FOAM_DECAY); // age (s), foam left, 3.1
```

### Spume and spindrift over open water: `Spindrift` (`@margoengine/water/spindrift`)

In a gale the wind tears spume off the breaking crests and carries fine spray over the sea. `Spindrift` draws it over
open water (Water's `spray` needs `terrain`): drops leave the crests that break by Water's own test, fly down-wind in
linear drag toward the wind's speed and fall back within a second or two (Andreas 1998; Veron 2015), drawn as streaks
as long as a 1/48 s shutter sweeps them, and a share of the last slot rises as soft veils of spindrift, each stretched
along the wind by the surface layer's shear as it ages (`spindriftVeilStretch`: Csanady 1973; Smith 1965) and faded to
zero at its rim (`spindriftProfile`), so a veil never shows as a round disc (KB-SPINDRIFT-VEILDISC1). None flies
under 7 m/s; the share of breaking crests that throws spume grows as ((U - 7) / 18)^2 to all of them at 25 m/s. Every
drop is a function of the wave clock and its seed, so a still at time t is the same at 24 fps, 30 fps or after a seek
(the clock is read on a 2^-20 s grid, so summed frame deltas land on the seek's instant): `drop(i, eye)` is the vertex
shader's drop in float64, and `test/spindrift.browser.mjs` checks every drop after either history against the seek. One
instanced draw at frame-graph order 6, WebGPU only; it reads `engine.lighting` for its light.

Options: `sea` and `wind` ({speed, direction: [x, z]}) are required; `level` (0), `whitecaps` (0.9, pass Water's),
`radius` (160 m), `cell` (2.5 m), `slots` (3 drops a cell), `opacity` (1), `visibility` (Infinity: the distance at which
the spray fades to 5%), `shutter` (1/48 s), `seed` (1) and `reflection` (none): the sky as Water takes it
(`() => sky.reflectionTexture` or an HDR Environment). With a sky, the drops scatter half the mean radiance of the
upper sky (eight directions, as foam is lit) in place of the engine's flat ambient, so spray under a dusk overcast
shows as the foam beside it does. Set its clock with Water's (`setTime`).

Spray breaks where Water does: `whitecapThreshold`, Water's calibrated threshold for the same `whitecaps` on a Water given
the same `sea` and no swell `waves` (before KB-SEA13-SPRAYCREST1 it broke at its own `mix(0.42, 0.16, whitecaps)` and
threw spray off crests Water drew unbroken). `lamps` takes the scene's point and spot lamps, the `Clustered`
(`@margoengine/clustered`) the scene is lit by: each drop adds `albedo * colour * intensity * falloff * cone * phase`
from its own position (the lamps' falloff and cones, a forward-peaked two-lobe Henyey-Greenstein phase), so spray glows
round a ship's deck and masthead lights at night, brightest looking toward them, and still seeks and replays;
`lampAlbedo` (0.9) and `lampPhase` ({forward: 0.9, back: -0.3, backWeight: 0.1}) set the drop's response. Lamp
shadows are not read.

```ts
import {Engine} from 'margoengine/core';
import {Clustered} from 'margoengine/clustered';
import {Spindrift} from 'margoengine/water/spindrift';

const engine = await Engine.create(document.querySelector('canvas')!);
const lights = new Clustered();
engine.use(lights);
lights.setLights([{position: [0, 12, 0], color: [1, 0.85, 0.6], intensity: 600, range: 80}]); // a masthead light
const sea = {
  waveComponents(t: number, out: Float32Array | Float64Array) {
    const k = (2 * Math.PI) / 60;
    out.set([-k, 0, 0.14 / k, 0.4 - Math.sqrt(9.81 * k) * t, -0.9 * k, 0.3 * k, 0.12 / k, 2 - Math.sqrt(9.81 * k) * t]);
    return 2;
  },
};
const spray = Spindrift.attach(engine, {sea, wind: {speed: 26, direction: [-1, 0]}, whitecaps: 1, lamps: lights});
spray.setTime(30);
engine.render({delta: 0});
```

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {Spindrift} from 'margoengine/water/spindrift';
import {SpectralSea} from 'margoengine/physics/sea';
import {jonswap} from 'margoengine/physics/waves';

const engine = await Engine.create(document.querySelector('canvas')!);
const spectrum = {
  frequencies: Float64Array.from({length: 34}, (_, i) => 0.04 * 25 ** (i / 33)),
  directions: Float64Array.from({length: 24}, (_, j) => (2 * Math.PI * j) / 24),
  energy: new Float64Array(34 * 24),
  depth: 200,
  density: 1000,
};
jonswap({height: 6.7, period: 10, direction: 0, spread: 'donelan'}, spectrum);
const sea = new SpectralSea({waves: spectrum, seed: 1975});
const water = Water.attach(engine, {size: [1400, 1400], segments: 512, sea, whitecaps: 0.9});
const spindrift = Spindrift.attach(engine, {sea, wind: {speed: 24, direction: [1, 0]}, whitecaps: 0.9});
water.setTime(40);
spindrift.setTime(40);
engine.render({delta: 0});
console.log(Spindrift.share(24).toFixed(2)); // 0.89 of the breaking crests throw spume at 24 m/s
```

### Accepted sea foam

The built-in optical whitecaps sample the wave crests at the pixel footprint and use streak texture inside
breaking patches. The vertex mesh resolution controls geometric displacement. For a simulation-driven foam
grid, set `whitecaps: 0` and attach `SeaFoamSurface` as below.

`SeaFoamSurface` lights an existing Water surface with the latest cell-centred coverage from a solver such as
`FoamSolver`. A positive, unit-area cubic B-spline reconstructs coverage from X-fast rows with zero beyond the grid
(Michael Unser, [Splines: A Perfect Fit for Signal and Image Processing](https://doi.org/10.1109/79.799930), 1999, eq. 6).
Pass `copyActiveCoverage(out)` alongside `copyCoverage(out)` to distinguish the solid leading rollers from the more
open pattern of residual foam. Both callbacks must read the same accepted tick. The active fraction in each cell must
be between zero and that cell's total. The active fraction defaults to zero for sources that only publish total coverage.

Water resolves optical detail in metres and fades it to the reconstructed average when it gets smaller than a
pixel. The same breakup applies to Water's coastal foam, with the surf model supplying the roller and trail. The
detail models the difference between the advancing foam and trailing patches seen in whitecap imagery. Subcell
pattern scales and contrast are rendering choices. [Callaghan and White (2009)](https://doi.org/10.1175/2008JTECHO634.1),
[Callaghan et al. (2024)](https://doi.org/10.1029/2023JC020193), and [Dupuy and Bruneton (2012)](https://doi.org/10.1145/2407746.2407761).

Residual foam (the cell's total less its active part) breaks into patches and streaks that keep its coverage, after Dupuy and Bruneton's threshold on a random field (2012, eq. 6): foam lies where a unit-variance field of five octaves (9, 3.1, 1.07, 0.369 and 0.127 m) falls below probit(coverage), and each pixel's share is Phi((probit(c) - resolved mean) / unresolved spread) over its footprint, so a close view shows crisp patches with open water between them and a distant one the cell's coverage, the same area either way (to 0.015 in `test/foam-surface.test.js`). The octaves stretch into streaks up to four times as long as wide: along `copyFlow(out)`'s surface flow, [x, z] m/s per cell, when the source gives one, and else along the coverage's own contours, as a ship's wake streaks along its track. The two fine octaves give a close view's foam edge the roughness measured on foam streaks from the air (box-counting dimension 1.18 against the 1.05 to 1.25 of Raizer, Novikov and Bocharova 1994), where three octaves drew it as a smooth contour. A cell's coverage still decides how much is white: a cell at 0.95 can open only 5 percent of its water.

At a beach, the roller and its trailing foam also break into separate patches along the moving crest. The optical
patch size follows the surf model's directional crest length. Water filters the breakup in crest coordinates, so a
grazing view can still resolve gaps along the crest when the pixel spans several metres across it. The patch
contrast controls the rendered coverage. Each residual patch tapers toward its along-crest ends. Its maximum
trailing distance comes from the existing wave profile. [Baker et al. (2023)](https://doi.org/10.1016/j.coastaleng.2023.104327),
[Haller and Catalán (2009)](https://doi.org/10.1029/2008JC005185), and
[Turner and Turner (2011)](https://elischolar.library.yale.edu/journal_of_marine_research/330/).

Pass the lower X/Z corner and spacing in metres in the same coordinate frame as the Water mesh. With a floating
origin, translate the grid corner by the solver cell minus the render cell, times the world cell size.

Keep the grid dimensions and coverage callback in agreement. The adapter recreates its texture when dimensions or
device change. Advance or restore the producer before drawing. The adapter keeps no frame history of its own, so a
snapshot restore redraws the accepted footprint immediately. Dispose the adapter to remove its contribution and
release its resources. Disposing Water also releases it.

```ts
import { Engine } from '@margoengine/core';
import { FoamSolver, SEA_FOAM_FIELD, SEA_FOAM_LAYOUT } from '@margoengine/physics/foam';
import { SpectralSea } from '@margoengine/physics/sea';
import { WaveSolver } from '@margoengine/physics/waves';
import { PhysicsWorld, regionWords } from '@margoengine/physics/world';
import { Water } from '@margoengine/water';
import { SeaFoamSurface } from '@margoengine/water/foam-surface';

const canvas = document.createElement('canvas');
const engine = await Engine.create(canvas);
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
const waves = new WaveSolver();
world.add(waves, { start: { height: 4, period: 6, direction: 0 } });
const foam = await FoamSolver.load();
const cells = [64, 64] as const;
const origin = [-32, -32] as const;
const sea = new SpectralSea({ waves: waves.field });
world.add(foam, { waves, crestSurface: sea, cells, cellSize: 1 });
const surface = Water.attach(engine, { sea, whitecaps: 0 });
const copyFraction = (out: Float32Array, channel: 0 | 1) => {
  const port = world.fields.port(SEA_FOAM_FIELD.name);
  if (!port || port.region.type !== 'f32' || port.region.layout !== SEA_FOAM_LAYOUT) {
    out.fill(0);
    return;
  }
  const rows = regionWords(world.memory, port.region);
  for (let i = 0; i < out.length; i++) out[i] = Number(rows[2 * i + channel]);
};
SeaFoamSurface.attach(engine, {
  surface,
  source: {
    cells, origin, spacing: 1,
    copyCoverage(out) { copyFraction(out, 0); },
    copyActiveCoverage(out) { copyFraction(out, 1); },
  },
});
world.advance(60);
surface.setTime(world.time);
engine.render({ delta: 0 });
```

### Subsurface bubble scattering (`@margoengine/water/foam-surface`)

`SeaBubbleLight` reads the accepted submerged parcels of `BubbleSolver`. It distributes the optical area of each
parcel across a bounded 3D grid. The profile follows the source positions, represented counts and radii. Lights
scatter through that field along the refracted view and the opaque endpoint clips the path. The water path absorbs
red, green and blue independently. Air in the volume scatters the existing light and contributes no emission.

The geometric extinction efficiency is 2, valid for bubbles large compared with a visible wavelength. The
large-angle term is Fresnel reflection from clean spherical interfaces, in the single-scattering regime. It uses
Water's diffuse sky with a representative incident direction. Organic coatings, the near-critical and glory peaks,
dense plume self-shadowing, multiple scattering, and direct views from below the surface are outside the model.
[Zhang et al. (2002)](https://doi.org/10.4319/lo.2002.47.5.1273) and
[Terrill et al. (2001)](https://doi.org/10.1029/2000JC000496).

Give the grid's lower X, Y and Z corner and its voxel edge length in metres. The grid can hold up to 1,048,576 voxels.
Parcels outside it are excluded. Keep a margin around the part of the plume you want to render. The integration
takes up to 48 samples per ray. With a floating origin, provide `offset()` to translate solver positions into the
Water coordinates. Advance or restore the source before drawing. Disposing the light releases the volume.

```ts
import { Engine, PbrMaterial, box } from '@margoengine/core';
import { BubbleSolver } from '@margoengine/physics/bubbles';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Bloom } from '@margoengine/post/bloom';
import { PostStack } from '@margoengine/post/stack';
import { Water } from '@margoengine/water';
import { SeaBubbleLight } from '@margoengine/water/foam-surface';

const engine = await Engine.create(document.createElement('canvas'), {
  camera: { position: [0, 1.8, 2.7], target: [0, -0.35, 0] },
});
engine.createMesh().setGeometry(box(5, 0.1, 4))
  .setMaterial(new PbrMaterial({ color: '#19262f', roughness: 0.92 })).setPosition([0, -1.2, 0]);
const stack = PostStack.attach(engine, [new Bloom({ strength: 0 })]);
const water = Water.attach(engine, {
  size: [5, 4], whitecaps: 0, contactFoam: 'surface', color: [0.002, 0.004, 0.008],
  waves: [{ direction: [1, 0], amplitude: 0, wavelength: 6 }],
  depth: () => stack.depthTexture, sceneColor: () => stack.sceneTexture,
});
const bubbles = new BubbleSolver();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
world.add(bubbles, {
  sources: (t) => t < 0.4 ? [{ position: [0, -0.4, 0], width: 0.6, depth: 0.16, rate: 0.00012 }] : [],
  radii: [0.0002, 0.0004],
});
SeaBubbleLight.attach(engine, {
  surface: water, source: bubbles, origin: [-1, -1.1, -1], cells: [24, 16, 24], spacing: 0.085,
});
world.advance(36);
water.setTime(world.time);
engine.render({ delta: 0 });
```

### A physics wake, drawn: `WaterWake` (`@margoengine/water/wake`)

`WaterWake.attach(engine, {surface: water, wake})` draws a physics wake (`WakeSolver` of `@margoengine/physics/sea`, or
anything with a `grid` and `heights()`) on a Water: each frame the wake's height grid, as the solver holds it after its
last step, goes to the GPU once (its doubles rounded once to f32), and the surface adds it to the waves it draws, read by
the same bilinear rule and slope as `WakeSolver.sample` (0 within a cell and a half of the grid's edge; the slope a
central difference one cell either side). So with the wake also among the sea's `patches`, the hull floating on
`sea.sample` rides the wake the camera sees, and WaveQuery reads it too. `test/wake-agreement.browser.mjs` captures the
drawn surface at 1,362 vertices, 494 of them on the wake, and checks height and normal against `sea.sample` inside the
bound in `docs/limits.md` ("Drawn wake"), on WebGPU and the WebGL2 layer: on an Apple M6 the largest difference is 0.04
percent of the bound. `dispose()` (or the Water's) stops drawing it and frees its buffers.

```ts
import {Water} from 'margoengine/water';
import {WaterWake} from 'margoengine/water/wake';
import {Engine} from 'margoengine/core';
import {SpectralSea, WakeSolver} from 'margoengine/physics/sea';
import {PhysicsWorld} from 'margoengine/physics/world';

const engine = await Engine.create(document.querySelector('canvas')!);
const wake = new WakeSolver();
const world = new PhysicsWorld({rate: {num: 30, den: 1}}).add(wake, {
  cells: [256, 128],
  cellSize: 0.5,
  // A hull 12 m long at 4 m/s: 0.3 m of water's weight on its waterplane.
  sources: (t) => [{x: -50 + 4 * t, z: 0, radius: 6, pressure: 1025 * 9.81 * 0.3, volume: 0}],
});
const spectrum = {frequencies: Float64Array.from([0.1, 0.2]), directions: Float64Array.from([0, Math.PI]), energy: new Float64Array(4), depth: Infinity, density: 1025};
const sea = new SpectralSea({waves: spectrum, patches: [wake]});
const water = Water.attach(engine, {size: [120, 60], segments: 512, sea});
WaterWake.attach(engine, {surface: water, wake});
world.advance(10 * 30); // ten seconds of the hull's run
water.setTime(10);
engine.render({delta: 0}); // the wake drawn where the physics has it
```

For a straight quay with water on its +Z side, give `WaterWake` its physical `minWetZ`. Its full mirrored grid still
supplies the height and slopes at the wall, while the rendered surface stops at the wet face. The CPU physics and
WaveQuery still see the full grid. Sample the physical half when using that grid for a wall effect.


A finite quay wake from `@margoengine/physics/loads` provides `surfaceMask()`, so the attachment uses the same wet cells
and open faces as the physics sampler. Heights blend only through reachable wet neighbours. Normals use centred
differences in open water and one-sided differences at blocked faces. Dry cells inside the finite grid are clipped
from the water draw. Beyond the grid, Water draws its ordinary surface. WaveQuery reads the same mesh displacements
and normals. Its triangle queries use mesh geometry, while the dry-cell clip is applied to rendered pixels.

```ts
import { Engine } from '@margoengine/core';
import { FiniteQuayWake } from '@margoengine/physics/loads';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Water } from '@margoengine/water';
import { WaterWake } from '@margoengine/water/wake';

const engine = await Engine.create(document.querySelector('canvas')!);
const wake = new FiniteQuayWake();
const wet = new Uint8Array(64).fill(1);
wet[3 + 8 * 3] = 0;
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(wake, {
  cells: [8, 8], cellSize: 1, origin: [-4, -4], depths: [0, 3], wet,
  initial: (x) => [0.02 * Math.cos(x), 0],
});
const water = Water.attach(engine, { size: [10, 10], sea: { waveComponents: () => 0 } });
WaterWake.attach(engine, { surface: water, wake });
world.advance(1);
engine.render({ delta: 0 });
```

`wallOvertoppingSpawn(previous, current, crest)` takes consecutive accepted wall samples and interpolates the
world-space launch velocity at a rising crest crossing. The returned position and velocity can feed a VFX burst.
The low-sill renderer proof separates incident-only waves, reflected elevation, and the visual droplets. The spray
population is a rendering choice. Breaking, flip-through jets and overland transport require other models. The
wave-tank experiments describe those jets and their spray breakup. [Watanabe and Ingram (2016), Size distributions of sprays produced by violent wave impacts on vertical sea walls](https://doi.org/10.1098/rspa.2016.0423).

```ts
import {wallOvertoppingSpawn, type WaterWallSample} from '@margoengine/water/wake';

function acceptedRise(before: WaterWallSample, after: WaterWallSample, crest: readonly [number, number, number]) {
  return wallOvertoppingSpawn(before, after, crest);
}
```

### Sliders for every control: settings

`@margoengine/water/settings` lists every live Water control as one table for panels and tools, and names eleven looks made
only of its values. `WATER_SETTINGS` has thirteen rows: `windSpeed` (m/s), `windDirection` (compass degrees, 0 is +Z, 90 is
+X), `fetch`, `whitecaps`, `chop`, `waveHeight`, `seaLevel` (m, world Y), `color`, `foamDistance`, `glitterRoughness` (0.02 to 0.6, the floor of the sun glitter's roughness; 0.12 is the real sea's), `foamSoftness` (0 to 1: 0 is the physical foam, 1 fades its fine pattern and widens its edge into large soft shapes), `shallowColor` and `shallowDepth` (m: water over a bed less than that deep takes the shallow colour, fading into the deep one; 0 turns the band off). Each gives `name`, `group`, `kind`, `default`,
`min`, `max`, `step`, `unit`, `about` and `live`; the row shape is shared by every package's settings
(`packages/shared/settings.js`). All thirteen are `live`: a row writes numbers into the frame's uniform and never makes a
pipeline, buffer or texture, so a film can key any of them over a shot (`test/settings.test.js` counts 60 frames of every
row, and the last frame equals writing those values once). What a Water is built from (`size`, `segments`, `waves`,
`terrain`, `spray`, `sprayCount`, `horizon`, the capture hooks) is chosen when it is made; `height` is the starting
`seaLevel`.

`windSpeed`, `windDirection`, `whitecaps` and `chop` are what the weather drives, so their default is null, which
follows the weather: a `WeatherDrive` sets the wind (and with it the foam), and a null row leaves what it set. A null
`whitecaps` lets the wind decide the foam, a null `waveHeight` gives the trains the wind's own amplitudes, a null `chop`
leaves the chop alone (a chop these rows set goes back to the options' `chop`, and when `windSpeed` and `windDirection`
are both null a wind these rows set goes back to the one the Water had before they set it, so `WATER_LOOKS.natural`
after another look draws the Water as it was made), a null `seaLevel` (its default) keeps the level the Water was made with or last given. The other rows' defaults are what a Water does without the option, so applying them changes no byte
of the frame (`test/settings.test.js`; `test/settings.browser.mjs` on WebGPU and the WebGL2 layer). The wind rows need a
Water made without `waves`; on one made with `waves`, `applyWaterSettings` throws a TypeError for them. A `waveHeight` the
wind's steepness cannot carry folds the surface and throws, as `setWaveHeight` does. Values are checked before anything is
written: an unknown name is a TypeError, an out-of-range value a RangeError.

```ts
import {Water} from 'margoengine/water';
import {WATER_LOOKS, WATER_SETTINGS, applyWaterSettings, waterSettingDefaults} from 'margoengine/water/settings';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const sea = Water.attach(engine, {size: [4096, 4096], segments: 512, horizon: true});
applyWaterSettings(sea, WATER_LOOKS.gale);                          // a named look
applyWaterSettings(sea, {...WATER_LOOKS.gale, whitecaps: 0.2});     // a look with one slider moved
const panel = waterSettingDefaults();                               // a slider panel's state
for (const row of WATER_SETTINGS) console.log(row.group, row.name, row.default, row.min, row.max, row.unit, row.live);
let t = 0;
const frame = () => {
  applyWaterSettings(sea, {windSpeed: 4 + 20 * Math.min(1, (t += 1 / 600)), chop: 0.5}); // a front builds over ten seconds
  engine.render({delta: 1 / 60});
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
void panel;
```

The looks are `glassy`, `calm`, `breeze`, `tropical`, `arctic`, `harbour`, `gale`, `storm`, `hurricane`, `flood` and `nightSea`;
the sea's own height, period and foam for a wind are in `seaState` above.

## Fog

With `@margoengine/environment/volumetric`'s `VolumetricFog` in the scene the water needs no fog of its own: the
froxel fog composites over the water's depth (with a post capture it finds the depth the water drew this frame by
itself, so the surface, not the sea bed or the sky, ends each ray; pass `depth: () => water.depthTexture` only with no
capture), and past its `range` it fogs the far sea and the sky with the same air in closed form, so the horizon
meets the sea with no step. `setFog` below stays for a scene without VolumetricFog, or to override it.

```ts
import {Engine} from 'margoengine/core';
import {Sky} from 'margoengine/sky';
import {Water} from 'margoengine/water';
import {VolumetricFog} from 'margoengine/environment/volumetric';
import {Tonemap} from 'margoengine/tonemap';
const engine = await Engine.create(document.querySelector('canvas')!);
Sky.attach(engine, {hours: 17});
Tonemap.attach(engine); // the post capture gives the fog the scene depth, the water's surface included
Water.attach(engine, {horizon: true});
VolumetricFog.attach(engine, {visibility: 3000});
```

`water.setFog(fog)` fogs the surface and its spray with `@margoengine/environment`'s `Fog` or any object with its fields
(`color`, `near`, `far`, `density`, `heightFalloff`, `height`, `enabled`), read every frame with Fog's maths. The surface
mixes where Fog mixes on meshes: after the display tone mapping on the canvas and in linear radiance on an HDR target,
so fogged water matches fogged terrain and a fully fogged surface shows exactly the fog colour. Spray fades toward the
same colour. Water does not import environment. `fog.enabled = false` clears it without recompiling;
`water.setFog(null)` (the default) draws exactly as before. The SSR capture keeps the unfogged reflection term.

```ts
import {Fog} from 'margoengine/environment';
import {Water} from 'margoengine/water';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const water = Water.attach(engine, {size: [512, 512]});
const fog = Fog.attach(engine, {color: '#8090a0', density: 0.02});
water.setFog(fog);
```

Checked on a real GPU (NVIDIA RTX A6000, Edge 155; `node scripts/run-with-timeout.mjs -- node
scripts/fog-all-gpu-check.js`): fogged pixels equal unfogged + a x (fully fogged - unfogged), with a the analytic fog
amount, within 0.00022 in HDR and 1/255 on the canvas, for linear-with-height and exp2 fog at 4x and 1x MSAA; without fog
and with `enabled: false` the pixels equal the pre-fog build bit for bit.

## Screen-space reflections

The water material pass shares surface shading with the main draw, while it writes its own capture outputs. It works
with both the default optics and `refractionEdgeFade`. Changing how the main draw composites its refraction does not
change the capture's shader interface.

`Water` takes SSR's capture hook (`@margoengine/post/ssr`): `ssr.add(water)` draws the surface again into SSR's
material targets with the sky reflection it added (sky colour times Fresnel, less the foam's share) as the specular to
replace, that Fresnel weight, its rippled normal and roughness. The capture writes the water's depth into what SSR
traces, so rays start at the surface (not the seabed) and other rays stop at it. Where an SSR ray hits, the water's
sky reflection is replaced by the screen, not added to; where it misses the water keeps its own sky. Without the hook
the GPU calls are exactly as before (`examples/package-benchmarks/proofs/water-ssr.proof.js`, against `6c20076d`).
Checked on a real GPU (NVIDIA RTX A6000, Edge 155; `examples/package-benchmarks/post-effects-gpu.mjs --only=ssr-surfaces`, [ssr-surfaces-gpu.json](../../examples/package-benchmarks/results/ssr-surfaces-gpu.json)): a red box above calm water (a uniform grey sky texture as `reflection`) appears in it within the
box's planar mirror through the water plane (14,825 pixels at 4x, 12 outside the mirror bounds by more than 16 px,
the ripples bending its edges) and at the mirrored centre its green falls (143 to 136/255: the box's light replaced
the sky's, it could not have added green), at 4x and 1x MSAA. Limits: only the water's own reflection term is
replaced (refraction, foam and glints stay); SSR's `maxRoughness` fades reflections on rough, rippled water.

Other capture effects take the water too: `SceneTargets.add(water, {ground: false})` (`@margoengine/post/mrt`),
`meshBlend.tag(water, radius)` and LightBounce get their own `margoSSR` with the water's surface (its normal, its body
colour with the foam it shows, its roughness, not metal) instead of SSR's reflection fields, and its depth. One water
can be in several effects at once; each keeps its own capture pipeline.

A capture draws from the frame's unjittered camera with frame values of its own, so under TAA its targets line up
with the resolved frame. A capture that runs before this frame's surface draw (`SceneTargets`, ahead of the main pass)
draws the surface last drawn, at this frame's time and camera; on the very first frame there is none yet, so the water
is missing from that frame's targets (KB-WATER-CAPTURECAM1).

## Preview tier contract

GPU-only attachments refuse the small WebGL2 preview during setup with `MargoError` code `unsupported` and a help link. Native WebGPU and the full WebGL2 compatibility layer expose the WebGPU-shaped device these passes need. Use [automatic escalation](../webgl2-compat/README.md#automatic-escalation) with awaited setup to load the full layer when required. Existing real preview routes remain available.

## FFT ocean

`@margoengine/water/fft` is a separate entry. `FFTOcean` creates a deterministic
Gaussian ocean spectrum on the GPU, evolves Tessendorf's conjugate wave pairs,
and runs a two-dimensional radix-two inverse FFT for height, choppy XZ displacement
and their time derivatives. Select `spectrum: 'jonswap'` (default) for fetch-limited
seas or `'phillips'` for a fully developed wind sea. The default three disjoint
cascades cover 512..64, 64..8 and 8..0.125 metre wavelengths at resolution 128.
Overlapping bands reject instead of counting the same wave energy twice.

```ts
import { Engine } from '@margoengine/core';
import { FFTOcean } from '@margoengine/water/fft';
const engine = await Engine.create(document.querySelector('canvas')!);
const ocean = FFTOcean.attach(engine, {
  spectrum: 'jonswap', windSpeed: 10, fetch: 100000,
  windDirection: [1, 0.3], resolution: 128,
});
engine.render({ delta: 1 / 60 });
```

Foam forms from the horizontal displacement Jacobian determinant and persists
with exponential decay. The default compression threshold is 0.7, choppiness is
1 and foam lifetime is 4 seconds. Normals include horizontal displacement. The
surface has Fresnel sky reflection, sun glints, diffuse foam, a water body colour,
and an underside with the water-air critical angle. It writes scene depth, supports
1x/4x MSAA and offset viewports, and rebuilds on device restoration.

The 1024 m draw grid has 256 cells per axis and follows the camera in whole cells
by default; `followCamera: false` anchors it at the world origin. The spectral
patches remain world anchored and wrap periodically. `size`, `segments`, `height`
and `color` configure the draw independently of the spectrum. Increase segments
or reduce size to resolve shorter waves in geometry. There is no shoreline flow
in this entry; `Water` remains the terrain-coupled surface.

Every spectrum setting is copied on construction. `amplitude` is energy scale
(default 1 for JONSWAP or 0.0005 for Phillips); displacement scales with its square
root. Wind speed defaults to 10 m/s at 10 m, fetch to 100 km, peak enhancement to
3.3, wind direction to [1, 0.3], seed to 234, mean height to 0 and body RGB to
[0.01, 0.18, 0.25]. Resolution is a power of two from 16 to 512; one to four
cascades can be supplied with `length`, `minWavelength` and `maxWavelength` in
metres (defaults: twice cell width and patch length). The DC and Nyquist row/column
are zero so choppy derivatives remain real. Spectra use deep-water gravity
dispersion; they do not solve overturning volumes or finite-depth dispersion.

`ocean.time` advances once per engine update unless a shared `clock` supplies it.
Foam advances at 60 whole ticks per second from the initial compression field.
Each tick transforms the actual wave spectrum and takes the greater of new
compression and decayed foam. A fractional shutter reads that history, decays
it to the requested time and shows the current compression. Only whole ticks
write history, so extra shutters and views leave the next frame unchanged.

`setTime(seconds)` selects an absolute time when there is no shared clock.
Rewind rebuilds the same history from tick zero. Wind, choppiness and compression
threshold edits take effect immediately in the view and at the next whole tick
for history. An edit at time zero sets the initial sea. Cues remain available
through scene rewind and device restoration. Editing after rewind replaces later
cues. On a fresh ocean, supply the same cues if the shot includes retuning.

Rendering processes up to 128 owed ticks at a time. For a cold or backward cut,
settle the requested time before its first camera frame. A pending cut cannot
be read as a rendered frame. The wait accepts an `AbortSignal` and checks it
between submissions. Replay cost grows with the number of whole ticks and the
resolution of each cascade.

```ts
import { Engine } from '@margoengine/core';
import { FilmClock } from '@margoengine/math/clock';
import { FFTOcean } from '@margoengine/water/fft';
const engine = await Engine.create(document.querySelector('canvas')!);
const clock = new FilmClock({ fps: 24 });
const ocean = FFTOcean.attach(engine, { clock });
clock.at(36, { num: 1, den: 2 });
await ocean.settle();
engine.render({ delta: 0 });
console.log((await ocean.readFrame()).time);
```

Rendering has no GPU readback. `await ocean.readFrame({signal})` explicitly copies the last rendered
frame into an independent CPU snapshot: time, height, patch lengths and twelve
float32 values per point (displacement XYZ/foam, velocity XYZ/Jacobian, normal
XYZ/unused), in cascade-major order. Render before reading; await each read before
the next. Cancellation, disposal and restoration invalidate a pending copy.
Snapshot time, height and patch lengths are the actual binary32 GPU values,
including their rounding from authored JavaScript numbers.
`dispose()` or `using` detaches the pass and frees owned buffers.

The compression source follows the choppy displacement Jacobian. The history
keeps the existing exponential lifetime; it is a rendering approximation of
residual foam. [Tessendorf, *Simulating Ocean Water* (2001), §4](https://jtessen.people.clemson.edu/reports/papers_files/coursenotes2002.pdf),
[Dupuy and Bruneton, *Real-time Animation and Rendering of Ocean Whitecaps* (2012), §3](https://liris.cnrs.fr/Documents/Liris-5812.pdf).

The correctness demonstration uses a retained public-domain NOAA NDBC wind
observation, with provenance in [test/data/README.md](test/data/README.md).
Run `node packages/water/test/fft.browser.mjs`, then the same command with
`--compat`. The independent Fourier-sum oracle,
Jacobian/normal checks and lifecycle evidence are described in
[the batch record](../../docs/water-fft.md). These are correctness checks,
with no timing or speed claim. The same test compares FFT foam and camera pixels
between live 24, 30 and 60 fps playback, a cold cut, a held frame and a rewind.

## CPU wave queries

### Production capture

Load the glTF bed and bind its solid boundaries as shown in the [production picture guide](../../tools/shot/README.md). Tag submerged, upward-facing triangles in the glTF document's `extras.margo.waterBed`. With an engine and that loaded bed, attach the registered Water package. The example builds a one-node bed in memory, a 40 m square floor 3 m under still water whose first triangle is the witness; a production bed is a loaded model with its colliders bound.

Pass the attached Sky as the fourth argument. For `horizon: true`, the
production attachment supplies the Water draw's depth to the Sky's configured
fog, so the air fades to the visible surface rather than the seabed behind it.
An explicitly configured fog depth source takes precedence.

```ts
import { Engine } from '@margoengine/core';
import { parseGLTFAsync } from '@margoengine/gltf/pbr';
import { addProductionWater } from '@margoengine/water/production';

const canvas = document.body.appendChild(document.createElement('canvas'));
const engine = await Engine.create(canvas, { camera: { position: [0, 6, 30], target: [0, 0, 0] } });
// The floor's corners, then its two triangles wound counter-clockwise seen from above, so they face up.
const positions = new Float32Array([-20, -3, -20, 20, -3, -20, 20, -3, 20, -20, -3, 20]);
const indices = new Uint16Array([0, 3, 2, 0, 2, 1]);
const bed = await parseGLTFAsync(
  engine,
  {
    asset: { version: '2.0' },
    extras: { margo: { waterBed: [{ node: 0, primitive: 0, triangle: 0 }] } },
    buffers: [{ byteLength: 48 }, { byteLength: 12 }],
    bufferViews: [{ buffer: 0, byteLength: 48 }, { buffer: 1, byteLength: 12 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-20, -3, -20], max: [20, -3, 20] },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
  },
  [positions.buffer, indices.buffer],
);
addProductionWater(engine, bed, {
  height: 0, size: [80, 120], screenSpaceReflection: {}, refractionEdgeFade: 0.04,
});
engine.start();
```

The shot tool checks the current wave draw and the solver's bed contact in every subframe. `screenSpaceReflection` installs the built-in SSR and HDR refraction stack. For a horizon view, the regular grid covers the authored contact witnesses and the curved far grid continues the view beyond it.

For calm, finite water with static reflecting geometry and a moving camera,
put `"waterReflection": "planar"` in the glTF bed's `extras.margo`. The attachment keeps HDR
refraction and replaces the screen-space trace with an owning
`@margoengine/environment/reflector` capture of the same scene and sky.
Offscreen structures can appear, and the live wave normals distort the
capture. The projected cone uses capture depth to keep nearby contacts
sharper. The capture covers 1.2 times the view in both directions at the same
pixel density, so the wave offset can sample neighboring scene rays at the
frame edges. The capture updates before each paired scene render. It has the
normal planar capture limits, including a previous-pose reflection if a
reflecting object changes during the render's physics step. Rendering
directly with a custom loop still needs a frame callback or an explicit
[Reflector capture](../environment/README.md). The mode uses render-to-texture
projection. [Segal et al., 1992](https://doi.org/10.1145/142920.134071)

The same bed metadata can supply `"waterSedimentKgM3": 0.007` for a
uniform background suspension. Supply a measured or scenario concentration
in kilograms per cubic metre. The default is zero. This uses the same
particle absorption and backscatter as the Flood sediment effect, on the
actual refracted path. The bed contribution also accounts for attenuation of
incident light on its way down, using the mean-plane refraction of the scene's
sun. The water-column scattering stays separate from that bed contribution.
[Babin et al., 2003](https://doi.org/10.1029/2001JC000882) ·
[Lee et al., 1998](https://opg.optica.org/ao/abstract.cfm?uri=ao-37-27-6329)

### Wave queries

Import `WaveQuery` from `@margoengine/water/query`. Capture a rendered `Water`
or `FFTOcean` once, then query any number of world XZ positions synchronously
on the CPU. The snapshot uses the actual displaced draw triangles, including
camera-following grids, coastline blending and overlapping FFT folds.

```ts
import { Engine } from '@margoengine/core';
import { Water } from '@margoengine/water';
import { WaveQuery } from '@margoengine/water/query';
const engine = await Engine.create(document.querySelector('canvas')!);
const water = Water.attach(engine, { size: [128, 128] });
engine.render({ delta: 1 / 60 });
const frame = await WaveQuery.capture(water);
const surface = frame.sample(0, 0);
if (surface) console.log(surface.height, surface.normal, surface.velocity, surface.time);
```

`sample(x, z)` returns height in metres, unit macro normal, upward geometric
triangle normal, surface-particle XYZ velocity in m/s and rendered time in
seconds. `heightAt`, `normalAt` and `velocityAt` return individual fields.
All return `undefined` on dry ground or outside the finite draw mesh. Folded
surfaces return the highest hit. The macro normal is the surface's authored
orientation before a view-dependent underside flip; Water's shading-only
micro ripples do not change geometry or floating-object orientation.

Wave velocities differentiate the same bent Gerstner phases or transformed
FFT fields as the renderer. Coastal motion uses the current conservative
face flux, height gradient and sea relaxation; `still` suppresses that flow.
This is surface-particle motion, including currents, rather than height change
at a fixed world coordinate. It is not a boat dynamics solver.

`capture(source, { signal })` defaults to no cancellation. It performs an
explicit GPU geometry/bounds evaluation and readback; ordinary rendering and
CPU queries perform no readback. A snapshot stays valid after the water is
disposed and retains its original time. Capture another rendered frame to
refresh it. Keep the previous snapshot while the next capture is pending.
Concurrent captures are independent. Aborting, disposing or restoring the
source during capture rejects; capture before the first draw rejects with
linked `state`. Unrendered `setWaveHeight`/`setTime` edits do not leak into the
last rendered snapshot. A capture from a plugin's `onPreUpdate`, where a scene
steps a floating object each frame, reads the frame on screen. No GPU resources
remain owned after capture resolves.

Snapshot memory is 48 bytes per draw vertex plus 16 bytes per node of a
GPU-built bounding hierarchy, an FFT field copy (48 bytes per spectral sample)
or a coastal field copy (16 bytes per texel). Capturing temporarily also owns
GPU output and staging buffers. Capture frequency and grid resolution control
this cost. Native WebGPU and the full WebGL2 compatibility layer are supported;
the small preview tier cannot render these water sources.

`node packages/water/test/query.browser.mjs` and the same with `--compat`
compare CPU answers to actual GPU raster samples, analytic wave motion to
GPU finite differences, and coastal velocities to an independent flux oracle.
Sources and evidence: [wave-query record](../../docs/water-query.md).

## Water bodies

`@margoengine/water/bodies` puts lakes, pools and rivers on one `Water`. Each body is a closed XZ `outline` at its own
`level`, or a river `path` of `[x, level, z]` points with a `width`, smoothed by a uniform Catmull-Rom spline so the
level falls along it. Each has its own share of the Water's waves (`waves`, 0 for a still pool) and colour. Water is
drawn only inside the bodies; the body map (signed distance, level, wave share, index per texel) is rasterized on the
CPU and read with the same bilinear sample by the surface shader, `WaveQuery` heights and `bodies.sample(x, z)`.
Where bodies overlap the later one covers the earlier. The Water grid stays centred on the world origin: size it to
cover `bodies.bounds`. Islands (holes), per-body foam and flow, and a grid that follows the bodies are not done yet.

## Caustics

`@margoengine/water/caustics` lights opaque submerged geometry (a seabed, rocks, hulls, any receiver the camera sees below
the surface) with the light that the live waves refract. Every wave triangle is refracted by Snell's law along the
directional light, projected onto horizontal depth slices and added as conserved flux, so crests focus into bright
filaments and troughs spread out, and the pattern moves with the surface. Light is absorbed per metre in red, green
and blue, the surface entry and the receiver can be shadowed with a `Shadows`, and dry pixels get nothing. It runs before
the water draw, on `Water` and `FFTOcean`, on WebGPU and the WebGL2 layer. The beams and the projection are the shared
ones of `@margoengine/post/caustics`, whose `SurfaceCaustics` casts the same light from any surface mesh.

```ts
import { Engine } from '@margoengine/core';
import { Water } from '@margoengine/water';
import { Caustics } from '@margoengine/water/caustics';
const engine = await Engine.create(document.querySelector('canvas')!);
const water = Water.attach(engine, { size: [64, 64], segments: 128, height: 0 });
// A 64 m square of seabed down to 8 m below the surface, a 256 x 256 map in 12 depth slices.
const caustics = Caustics.attach(engine, { surface: water, size: 64, heightRange: [-8, 0] });
engine.render({ delta: 1 / 60 });
```

Defaults: `size` 100 m, `heightRange` [-20, 0], `resolution` 256 (a power of two, 32..2048), `layers` 12 (2..32),
`intensity` 1, `absorption` [0.38, 0.1, 0.045] per metre, `color` [1, 1, 1], `refractiveIndex` 1.333.
Set `enabled: false` for the unlit scene. The flux maps cost `3 * resolution^2 * layers * 8` bytes (18 MiB at the
defaults, 3 GiB at 2048 and 32 layers), and every depth slice draws two triangles per surface cell, so raise
`resolution` and `layers` together with the surface `segments` only as far as the frame budget allows
(measured numbers in [limits](../../docs/limits.md)). There is no per-channel dispersion: every colour refracts at the
same index. Method and sources: [caustics record](../../docs/water-caustics.md).

`Caustics.attach`, `Underwater.attach` and `ParticleLiquid.attach` add the effect to the scene's `PostStack` after its
last HDR effect when the scene has one (for example SSAO's), or make a stack for it when it has none; disposing the
effect takes it out, and a stack made for it goes with it (`PostStack.join` in `@margoengine/post`).

On a transparent canvas (`TransparentCanvas` of `@margoengine/environment`) the underwater fog and the particle liquid
cover the page by what they reflect and absorb. A canvas has one alpha channel, so water's coloured transmittance lets
the page through by its brightness, without tinting it.

## Particle liquid

`@margoengine/water/liquid` draws any set of particles as a liquid surface: your own solver's output, a recorded
cache, a compute array. Each particle is a sphere sprite; their nearest depth is smoothed by a narrow-range filter
(sharp silhouettes, no bleeding across depth gaps), and one composite pass refracts the scene behind by the summed
thickness, absorbs it by Beer-Lambert, and adds the Fresnel reflection of the sky and the sun's highlight. It is an HDR
`PostStack` stage on WebGPU and the WebGL2 layer, and renders only: it moves no particle.

```ts
import { Engine } from '@margoengine/core';
import { ParticleLiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!);
// 32,768 particles 2.5 cm apart in a block; after each step of your own solver call liquid.update().
const positions = new Float32Array(32768 * 3);
for (let i = 0; i < 32768; i++)
  positions.set([(i % 32) * 0.025 - 0.4, Math.floor(i / 1024) * 0.025, (Math.floor(i / 32) % 32) * 0.025 - 0.4], i * 3);
const liquid = ParticleLiquid.attach(engine, { particles: { positions }, radius: 0.025 });
engine.render({ delta: 1 / 60 });
```

`particles.positions` is a `Float32Array` (uploaded at creation and on each `update()`), a `GPUBuffer` with STORAGE
usage, anything with such a `buffer` such as a `@margoengine/compute` `GpuArray` (read in place, no copy), or
`(device) => buffer` (also `velocities`), called once per device and again after a device restore, so a restore costs
nothing: `positions: (device) => device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })`.
A plain `GPUBuffer` belongs to the device that made it: after a restore it is dropped and reported once through
`engine.onError` (`'state'`, help `borrowed-lost`), the lost positions draw no particles and the lost velocities no
whitewater, until `liquid.update({ positions, count })` hands in a new one;
`stride` (default 3 floats), `offset` (0) and `count` (required for a GPU source) say where the centres are. Up to
4,194,304 particles. Defaults: `radius` 0.05, `ior` 1.333, `absorption` [0.38, 0.1, 0.045] per world unit (Water's own),
`color` [1, 1, 1], `smoothing` 0.7 * radius (the filter's world-space sigma), `filterRange` 10 * radius and
`filterClamp` radius (the paper's delta and mu), `maxFilterRadius` 32 pixels, `thicknessScale` 1 (the thickness is the
sum of the sphere chords; set it to your packing fraction), `resolutionScale` 1 (0.5 draws the thickness at half
resolution), `shininess` 2000, the sky gradient of Water (`skyHorizon`, `skyZenith`) or an `environment` texture, and
`enabled` true. A frame is six render passes and six draws (two instanced sprite draws, four full-screen ones), one
320-byte uniform write and no new bind group; `frameStats` reports them. The liquid writes no scene depth. Method,
sources and measured numbers: [liquid record](../../docs/water-liquid.md).

### Whitewater

Give the particles their velocities and set `whitewater`, and the liquid makes spray, foam and air bubbles where it
traps air or breaks at a crest, scaled by kinetic energy (Ihmsen et al. 2012). Each `update()` advances the whitewater
one `timeStep`, so call it once per solver step; frames without one only draw it.

```ts
import { Engine } from '@margoengine/core';
import { ParticleLiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!);
// Two blocks of 4,096 particles 5 cm apart meeting at 4 m/s; your solver rewrites both arrays each step.
const positions = new Float32Array(8192 * 3);
const velocities = new Float32Array(8192 * 3);
for (let i = 0; i < 8192; i++) {
  const side = i < 4096 ? -1 : 1,
    j = i % 4096;
  positions.set([side * 0.45 + (j % 16) * 0.05 - 0.375, Math.floor(j / 256) * 0.05, (Math.floor(j / 16) % 16) * 0.05], i * 3);
  velocities.set([-side * 4, 0, 0], i * 3);
}
const liquid = ParticleLiquid.attach(engine, {
  particles: { positions, velocities },
  radius: 0.025,
  whitewater: { kineticEnergy: [0.5, 5], sprayProbe: { height: 0.6, x: [-1, 1], z: [-0.5, 0.5] } },
});
liquid.update(); // after each solver step
engine.render({ delta: 1 / 60 });
console.log(await liquid.readWhitewater()); // { spray, foam, bubbles, sprayCrossings }
```

`particles.colorOffset` reads a linear RGB colour per particle from the positions' own records (same `stride`): the
surface then tints the light through the liquid by the thickness-weighted mean colour of the particles along each ray,
on top of `color`, so coloured liquids, dyes and mixed particle systems draw in their colours.
`particles.velocities` follows the positions' layout (same `stride`; `velocityOffset` for an interleaved array). The
defaults are the paper's: trapped-air range `trappedAir` [5, 20] m/s, `waveCrest` [2, 8], `kineticEnergy` [5, 50] J with
`particleMass` 1000 * (2 * radius)^3 kg (a water cube one spacing wide; small scenes need a lower energy range, as
above), fewer than `sprayNeighbours` 6 fluid neighbours makes spray, more than `bubbleNeighbours` 20 a bubble, and
`support` (the fluid's influence radius h) is 4 * radius. Also: `trappedAirRate` and `waveCrestRate` 100 particles per
second at full potential, `maxParticles` 65,536 (the oldest are replaced first), `timeStep` 1 / 60 s, foam `lifetime`
[2, 6] s, bubble `buoyancy` 2 and `drag` 0.8, `gravity` [0, -9.81, 0], sprite `radius` 0.25 * radius, `color` [1, 1, 1],
`opacity` 0.7, `seed` 0 and `surfaceThreshold` 0.25. `radius` sets the reference size of a diffuse particle's optical
footprint. Surface foam spreads along the surface plane. Submerged bubbles use a scattering rim and the water-path
absorption. Airborne spray streaks along its projected velocity during `sprayExposure` seconds (0 to 1, default
1/48 s). Set `sprayExposure: 0` for instantaneous drops. The area normalization preserves each drop's optical weight
through shutter extension and subpixel filtering. The footprint scales describe subgrid appearance. Everything runs
as render passes on the GPU, on WebGPU and the WebGL2 layer alike, and the same seed gives the same whitewater on both.
The code loads on first use.

`sprayProbe` is an optional fixed horizontal aperture in world metres. Omit `x` or `z` for an open axis.
The lower aperture edge is inclusive and the upper edge is exclusive. `sprayCrossings` is the cumulative number of
numerical carriers whose persistent spray trajectories cross it upwards on an accepted `update()`.
A new diffuse pool starts a fresh count, including after device restore or pool reallocation. The probe reads the
simulated carrier path independently of sprite size, opacity and shutter. Carrier size and represented droplet
number are undefined. [Probe method and flume comparison limits](../../docs/water-liquid.md#spray-crossing-probe)

### Narrow band

Set `narrowBand` and only the particles near the surface go into the depth pass; the thickness comes from one ball per
voxel instead of one per particle (Oliveira and Paiva 2022). The surface looks the same, and a steady frame draws fewer
sprites. The band is rebuilt on each `update()`.

```ts
import { Engine } from '@margoengine/core';
import { ParticleLiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!);
// A 32 x 32 x 32 block of particles 5 cm apart; the core of the block is left out of the depth pass.
const positions = new Float32Array(32768 * 3);
for (let i = 0; i < 32768; i++) positions.set([(i % 32) * 0.05, (Math.floor(i / 32) % 32) * 0.05, Math.floor(i / 1024) * 0.05], i * 3);
const liquid = ParticleLiquid.attach(engine, { particles: { positions }, radius: 0.025, narrowBand: true });
engine.render({ delta: 1 / 60 }); // starts loading the band code
await liquid.ready();
engine.render({ delta: 1 / 60 }); // builds the band and draws with it
console.log(await liquid.readNarrowBand()); // { voxels, layer1, layer2, particles, band, ... }
```

`bandVoxel` sets the voxel size, the paper's 2h (default 4 * radius, two particle spacings); it grows by 1.25 until the
grid fits the band's atlas. Default `narrowBand` false. The code loads on first use; `ready()` resolves when it has.

## GPU liquid

`GPULiquid` in `@margoengine/water/liquid` is a real-time particle liquid that moves its own particles: tens of thousands
to a million of them on WebGPU, held by a container's walls, stirred by the pointer, pushed by rigid bodies (which it
pushes back), and drawn as a liquid surface by the `ParticleLiquid` above straight from its particle buffer. It steps
by MLS-MPM, the moving least squares material point method (Hu et al. 2018) with APIC transfers (Jiang et al. 2015),
in two profiles behind one option: `'fast'` (the default) with a Tait equation of state, five compute passes a substep,
and `'accurate'`, incompressible, with its velocity on a staggered grid and a pressure projection each substep solved by
conjugate gradients on the GPU. Neither reads anything back.

```ts
import { Engine } from '@margoengine/core';
import { GPULiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!, { camera: { position: [0, 0.8, 2.2], target: [0, 0.3, 0] } });
const liquid = GPULiquid.attach(engine); // 65,536 particles: a dam break in a 1 m tank, drawn as a liquid surface
engine.render({ delta: 1 / 60 });
```

Which liquid to use: `GPULiquid` is the one for interactive scenes, games and demos (WebGPU, real time), with
`profile: 'accurate'` where the liquid must keep its volume (still water stays still at rest density, a column's pressure
is rho g d). The CPU solvers in `@margoengine/physics` are for coupling into a physics `World`:
`physics/pbf` (position based fluids), `physics/dfsph` (divergence-free SPH) and `physics/flip` (FLIP and APIC on a
pressure-projected grid, held to the sea). Any of them, and any particle system of your own, draws as liquid with
`ParticleLiquid`.

The same tank, incompressible:

```ts
import { Engine } from '@margoengine/core';
import { GPULiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!, { camera: { position: [0, 0.8, 2.2], target: [0, 0.3, 0] } });
const liquid = GPULiquid.attach(engine, { profile: 'accurate' }); // a pressure projection on the GPU grid each substep
engine.render({ delta: 1 / 60 });
await liquid.snapshot(); // reads the particles back, and with them the last solve's work count
console.log(liquid.stats.pressureIterations); // conjugate gradient iterations of the last substep
```

Stir it, drop things in and read what the liquid does to them:

```ts
import { Engine } from '@margoengine/core';
import { projectPoint, screenToWorld } from '@margoengine/math/project';
import { GPULiquid } from '@margoengine/water/liquid';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas, { camera: { position: [0, 0.8, 2.2], target: [0, 0.3, 0] } });
const liquid = GPULiquid.attach(engine, {
  count: 32768,
  fill: { min: [-0.5, 0, -0.5], max: [0.5, 0.35, 0.5] }, // a resting layer over the whole floor
  colliders: [{ shape: 'box', position: [0, 0.6, 0], halfExtents: [0.08, 0.08, 0.08], velocity: [0, -2, 0] }],
});
canvas.addEventListener('pointermove', (e) => {
  // The pointer on the plane through the tank's middle, at its depth on screen.
  const depth = projectPoint({ x: 0, y: 0.3, z: 0 }, engine.camera, { x: 0, y: 0, z: 0 })?.z ?? 0.5;
  const at = screenToWorld(e.offsetX, e.offsetY, depth, engine.camera, canvas.clientWidth, canvas.clientHeight, { x: 0, y: 0, z: 0 });
  liquid.setPointer(at ? { position: [at.x, at.y, at.z], radius: 0.12 } : null); // velocity from its motion
});
engine.render({ delta: 1 / 60 });
console.log(liquid.forces[0]); // { force: [x, y, z] N, torque: [x, y, z] N m } on the box, one frame behind
```

Options (all but `count`, `box`, `fill`, `resolution`, `seed` and `surface` can change live, `profile` included; the pointer, colliders and
debug view through `setPointer`, `setColliders` and `setDebug`):

- `count` 65,536 particles (1 to 1,048,576). `box` the container, default 1 m wide, deep and tall from
  [-0.5, 0, -0.5]; its six walls hold the liquid (see `walls`). `fill` where the particles start, a box inside the
  container filled on a jittered lattice from the floor up (`seed`, default 0, jitters it); default the left 40% of the
  container, 60% of its height, its full depth. The packing there is the rest density.
- `resolution` grid cells along the container's longest side (8 to 256), default two particle spacings a cell (about
  eight particles a cell). Each side gets a whole number of cells, so every wall lies on a grid node; a side needs at
  least four cells.
- `gravity` [0, -9.81, 0] m/s², `density` 1000 kg/m³ (it sets the particle mass and so `forces`), `viscosity`
  0.0005 m²/s (kinematic; up to cell² / (8 * substep)).
- `walls` `'smooth'`: the container's walls are smooth solid walls, no-slip under the liquid's own `viscosity`. A grid
  cell is far thicker than the boundary layer, so the shear the wall takes is Launder and Spalding's (1974) wall
  function (the viscous sublayer below y+ = 11.2, the log law above it) read from the speed of the grid's node on the
  wall, and the wall pushes it back on the liquid as the MPM traction condition: liquid running along the floor slows as
  on glass or acrylic, and a dam break's thinning front slows with it (`gpu-liquid-dambreak.test.js`). `'slip'` holds
  only the liquid's motion into a wall (free slip, a symmetry plane: a slice of a wider channel). One value, or one per
  axis `[x, y, z]` for both walls across it, as `['smooth', 'smooth', 'slip']` for a two-dimensional channel four cells
  deep.
- `surfaceTension` 0 N/m (water is 0.072; up to density * cell³ / (2 pi substep²)): pulls the free surface tight, so
  drops round up, jets bead and a drop of radius R holds 2 sigma / R more pressure inside. At a tank's grid scale water's
  own value is below what a cell resolves; raise it (10 N/m rounds a 0.2 m cube into a ball in under a second). It adds
  one compute pass a substep. `adhesion` 0 m/s²: the pull of the walls and colliders on liquid within one cell of them
  (fading to nothing at two); above gravity a film hangs from the ceiling and the liquid wets the walls, and a collider
  takes the opposite pull.
- `profile` `'fast'`: the liquid is weakly compressible (the Tait equation, about g d / c² of compression at depth d),
  explicit, with substeps 0.4 * cell / speedOfSound long. `'accurate'`: incompressible. The velocity lives on a
  staggered grid (each component on the faces across its axis), and each substep the faces' flow is projected to zero
  divergence (Chorin's projection, one pressure a cell) by conjugate gradients on the GPU, preconditioned by a
  multigrid V-cycle (`pressureSolver: 'multigrid'`: about 8 iterations whatever the grid) or by the
  diagonal (`'jacobi'`: iterations grow with the cells across the liquid); the default is the one that does less work,
  the multigrid on a grid of 4,096 cells or more (16 a side) and Jacobi on a smaller one, with the same liquid either
  way to the tolerance; `pressureIterations` at most (default 32 and 128) until the residual falls to `pressureTolerance` of its start (default 1e-4); a cell packed above rest density is pushed apart, and the free surface is placed by each face's own share of
  liquid (the ghost fluid method), so the pressure moves every face at the surface and the liquid keeps its momentum
  there. Its substeps are 0.5 * cell / sqrt(2 |g| H) long (H the container's height along gravity), so it takes fewer
  substeps than the fast profile and more work in each: `stats.pressureIterations` counts the last solve's iterations
  (7 to 9 a substep with the multigrid in the tests' dam breaks and falling columns, 30 to 109 with Jacobi),
  `stats.pressureWork` its work in applications of the operator on the grid's cells (about 4.2 a multigrid iteration,
  1 a Jacobi one) and `stats.pressureResidual` the residual it left over its first. It reads its pressure
  from the solve, so `speedOfSound` is the fast profile's only; everything else (colliders and their forces, links,
  surface tension, adhesion, several liquids, emitters and drains, the debug view) works the same in both.
- `speedOfSound` default 2 * sqrt(|g| * box height) m/s (fast profile): higher is stiffer (less compression) and takes
  more substeps. `maxSubsteps` 32 a frame; a frame that needs more runs in slow motion (`stats.realTime` false). A frame
  advances at most 1/30 s.
- `pointer` (or `setPointer`): `{ position, velocity?, radius?, strength? }`, a stirring stick. Grid nodes within
  `radius` (default 0.1 times the longest side) take on its `velocity` at `strength` per second (default 40); without a
  velocity it is the pointer's own motion between frames. `null` for none.
- `colliders` (or `setColliders`), up to 8 with the linked bodies: `{ shape, position, rotation? (quaternion
  [x, y, z, w]), velocity?, angularVelocity?, friction? (0.2) }` with the shape's size: `'sphere'` `radius` (0.1);
  `'box'` `halfExtents` ([0.1, 0.1, 0.1]); `'capsule'` `radius` (0.1) and `halfHeight` (0.1, half its axis along
  local y); `'plane'` `normal` ([0, 1, 0], pointing to the liquid's side of the point `position`); `'mesh'` `mesh`, a
  distance field from `bakeLiquidMesh(positions, indices?, { resolution? (32, 2 to 64), margin? })`, which takes any
  closed triangle mesh (either winding, or a soup) in its own frame. The liquid flows round them and is pushed by their
  motion; `forces[i]` is the force and torque the liquid put on collider i, the mean over the frames since the last read
  (it reads by itself every frame, so one frame behind on WebGPU), and `readForces()` reads it now.
- `link(body, collider)` couples a rigid body both ways in one call: a `PhysicsBody` of `@margoengine/physics`, or any
  object with `position`, `rotation`, `linearVelocity`, `angularVelocity`, `applyImpulse(impulse, point)` and
  `applyTorqueImpulse(torque)`. Each frame the collider (placed in the body's frame by its `position` and `rotation`)
  follows the body and pushes the liquid, and each read of the force sums hands the body the liquid's impulse on it, so
  every impulse reaches it exactly once. `unlink()` ends it; a linked body comes after `options.colliders` in `forces`.
- `paused` false; `step(dt)` advances now in equal substeps (0 to 1 s), also while paused.
- `surface` (attach only): `ParticleLiquid` options for the surface, or `false` for none; default radius the particle
  spacing. `liquid.surface` is that `ParticleLiquid`, its options live. The particle buffer is also yours:
  `liquid.particleBuffer(engine.gpu)` holds 20 floats a particle (position and density over rest density, velocity and
  liquid index, the APIC matrix row by row, then the linear RGB colour at `LIQUID_COLOR_OFFSET`), to draw or read with
  your own shaders.
- `capacity` (default `count`, up to 1,048,576) particle slots, the most alive at once; `emitters` (or
  `options.emitters`, live), up to 4: `{ position, velocity? ([0, -1, 0] m/s), radius? (two spacings), rate?, liquid?
  (0), enabled? }`, a nozzle facing along its velocity that adds particles over its disc on a Vogel spiral, by default
  at the jet's flow at rest density (|velocity| pi radius² over a particle's volume); it adds exactly the whole part of
  rate * time and stops at `capacity`. `drains`, up to 4: `{ shape: 'box' | 'sphere', position, halfExtents? | radius?,
  enabled? }`, regions that remove every particle that enters them; the rest keep their order (a prefix-sum compaction
  on the GPU each frame), and the freed slots are reused. `stats.live` counts the live particles (as of the last read-back
  on WebGPU, `snapshot()` has it exactly).
- `liquids`, up to 4: `{ fill, density?, viscosity?, color? }` each, sharing the container, the grid and the speed of
  sound; `count` is split between them by the volume of their `fill` boxes (which must not overlap; the first defaults
  to `fill`), and `density`, `viscosity` default to the options' own. A heavier liquid sinks through a lighter one:
  each liquid's Tait pressure acts on the shared number density (Solenthaler and Pajarola 2008). `color` (linear RGB,
  default white) tints the light through the surface. `mixing` 0 per second: each particle's colour relaxes towards
  the mean colour of the liquid round it at this rate, so a dye spreads where the liquid stirs; the particles keep
  their own liquid's density and viscosity. With `liquids` or `mixing` the surface draws each particle's colour.
- `originCell` [0, 0, 0] and `originCellSize` 4096 m (a power of two, as `PhysicsWorld`'s `cellSize`): the world cell the
  liquid lives in, for large worlds (a floating origin, `docs/physics-framework.md`). Every position in the options, the
  particle buffer and the debug view is in that cell's frame, whose origin is `liquid.origin` (`originCell *
  originCellSize`) in the world, so the particles keep f32 precision however far out the tank is; a linked body stays in
  the world frame. `shiftOrigin(delta)` moves the world's origin by whole cells, as `PhysicsWorld.shiftOrigin` does: the
  cell becomes `originCell - delta`, the surface's `origin` follows, and no bit of the liquid changes, so it draws where
  it did in the moved world. `ParticleLiquid`'s own `origin` option ([0, 0, 0]) draws any particles kept in a frame of
  their own the same way.
- `debug` (or `setDebug`): `{ enabled, particles: 'speed' | 'density' | 'color' | 'off', speedScale?, grid, container,
  colliders }`; `'color'` shows each particle's own colour. On, it colours every particle by its speed (blue still to red at `speedScale`, default the speed of a
  fall through the container) or by its density over rest density (0.8 blue to 1.2 red), and hides the surface while it
  does; it draws the container's edges, the grid on its floor and back wall, and the colliders and pointer as lines.

`snapshot()` reads the particles back and `restore(snapshot)` puts them back (checked whole first); the same options and
steps give the same state bit for bit on one GPU and driver, because every sum is a fixed-point integer `atomicAdd`.
`reset(seed?)` starts again. `stats` holds the grid, rest density, substeps and dispatches of the last frame. On the
WebGL2 compatibility layer the same passes run on the CPU (`stats.backend` is `'webgl2-compat'`) and the same surface
draws them; keep `count` to a few thousand there. `stepLiquidCPU`, `createLiquidState` and `resolveLiquidParams` are
that CPU twin, for tests and offline use. Measured compression, the force accuracy on bodies and the limits:
[limits](../../docs/limits.md#gpu-particle-liquid-gpuliquid). Example page: `examples/gpu-liquid.html`.

A tap pouring into a tank that drains through its floor:

```ts
import { Engine } from '@margoengine/core';
import { GPULiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!, { camera: { position: [0, 0.8, 2.2], target: [0, 0.3, 0] } });
const liquid = GPULiquid.attach(engine, {
  count: 16384,
  capacity: 65536,
  fill: { min: [-0.5, 0, -0.5], max: [0.5, 0.1, 0.5] },
  emitters: [{ position: [-0.3, 0.8, 0], velocity: [0, -1.5, 0], radius: 0.05 }],
  drains: [{ shape: 'sphere', position: [0.35, 0, 0.35], radius: 0.08 }],
});
engine.render({ delta: 1 / 60 });
```

Oil on water, with a dye that spreads as you stir:

```ts
import { Engine } from '@margoengine/core';
import { GPULiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!, { camera: { position: [0, 0.8, 2.2], target: [0, 0.3, 0] } });
const liquid = GPULiquid.attach(engine, {
  liquids: [
    { fill: { min: [-0.5, 0, -0.5], max: [0.5, 0.25, 0.5] }, color: [0.6, 0.85, 1] }, // water
    { fill: { min: [-0.5, 0.25, -0.5], max: [0.5, 0.35, 0.5] }, density: 900, viscosity: 0.002, color: [1, 0.8, 0.2] }, // oil
  ],
  mixing: 0.5,
});
engine.render({ delta: 1 / 60 });
```

Float a physics body in it, and hold a mesh in the flow:

```ts
import { Engine } from '@margoengine/core';
import { Physics } from '@margoengine/physics';
import { GPULiquid, bakeLiquidMesh } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!, { camera: { position: [0, 0.8, 2.2], target: [0, 0.3, 0] } });
await Physics.load();
const physics = new Physics(engine);
const crate = physics.addBody(null, { position: [0, 0.6, 0], colliders: { shape: 'box', halfExtents: [0.1, 0.1, 0.1], density: 500 } });
// A tetrahedron as positions and triangles; any closed glTF mesh works the same way.
const rock = bakeLiquidMesh([0, 0.1, 0, -0.1, -0.05, -0.08, 0.1, -0.05, -0.08, 0, -0.05, 0.12], [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
const liquid = GPULiquid.attach(engine, {
  fill: { min: [-0.5, 0, -0.5], max: [0.5, 0.35, 0.5] },
  colliders: [{ shape: 'mesh', mesh: rock, position: [0.3, 0.1, 0] }],
});
liquid.link(crate, { shape: 'box', halfExtents: [0.1, 0.1, 0.1] }); // it floats at half its height
engine.render({ delta: 1 / 60 }); // the liquid steps and the physics plugin steps the crate
```

### One attach

The solver is part of the engine, with the pointer and the drawing already wired:

```ts
import { Engine } from '@margoengine/core';
import { GPULiquid } from '@margoengine/water/liquid';
const engine = await Engine.create(document.querySelector('canvas')!, { camera: { position: [0, 0.8, 2.2], target: [0, 0.3, 0] } });
// One attach: the engine holds the solver, its buffers and its passes, and steps them each frame.
const liquid = GPULiquid.attach(engine, { count: 131072, debug: { enabled: true, particles: 'speed' } });
engine.render({ delta: 1 / 60 });
```

The container is the `box` you pass, in metres; the pointer is `setPointer`; rigid bodies are
`colliders` that report their `forces`, or bodies coupled both ways by `link`; `debug.particles: 'speed'` shows the particles as coloured spheres, and with the
debug view off they draw as a refracting liquid surface (`ParticleLiquid`); `snapshot()` and `restore()` repeat a run
exactly; on a browser without WebGPU the WebGL2 layer runs it on the CPU instead of failing.

## Floods, dam breaks and walls

`@margoengine/water/flood` floods a `Water`'s terrain: dam breaks, bores, hydraulic jumps, run-up and water spreading
over dry ground, round buildings and over walls. `Flood.attach(engine, {surface})` runs in place of the Water's own
shore flow, so the surface, `spray` and `WaveQuery` draw the flood unchanged; `dispose()` hands the Water back its own
flow. It solves the shallow-water equations with a finite-volume scheme (hydrostatic reconstruction after Audusse et
al. 2004 and Chen and Noelle 2017, the HLL flux with Kurganov and Petrova's one-sided speeds, fifth-order WENO-Z face
values after Borges et al. 2008 where five cells are wet and minmod slopes at shores and fronts, two-stage SSP
Runge-Kutta, semi-implicit Manning friction after Chertock et al. 2015), on WebGPU and the full WebGL2 compatibility
layer. Over open water a wave keeps its height: a 0.1 m crest 18 m wide keeps it within 0.2% over 500 m of flat bed. The water starts at the higher of the Water's `height` and its `fill` surface, at rest.

- `walls` (or `wall(...)`, at most 16): a segment `from`-`to` raising the bed to `top` (world y) in every cell it
  touches, `width` m thick (default one line of cells), so water below the crest stays behind it exactly, straight or
  diagonal. `breach(index, {at, over})` lowers the crest to the ground from flood time `at` over `over` seconds.
- `obstacles(x, z)`: buildings and blocks, the height a block stands above the ground, read once per cell. Water goes
  round them and never into them.
- `sources` (at most 16, `setSources` live): inflows in m^3/s over a footprint, as `water/rivers` takes them.
- `mud` (null): a mud or debris flow in place of water, `{sediment, concentration, resistance, grainDensity}`, read
  every frame. Its friction is the quadratic rheology of O'Brien, Julien and Fullerton (1993): the yield stress over
  rho_m h, the viscous K eta V / (8 rho_m h^2) and a turbulent-dispersive Manning term n_td = n 0.0538 exp(6.0896 Cv),
  with tau_y and eta of the named sediment measured by O'Brien and Julien (1988) (`MUD_SEDIMENTS`: 'aspen-natural-soil'
  default, 'aspen-pit-1', 'glenwood-4' and seven more; `concentration` Cv 0.4, `resistance` K 2,285, `grainDensity`
  2,650 kg/m^3). Mud stops where its yield stress holds its slope: released on flat ground it comes to rest in the
  yield profile h^2 = 2 tau_y (x_f - x) / (rho_m g) (test/flood-mud.browser.mjs). `mudRheology(mud)` gives the SI
  yield stress, viscosity, mixture density and n_td factor. Colour the surface brown with the Water's own colour
  options; carried timber and stones read the flow through `@margoengine/water/query`.

  ```ts
  import { mudRheology } from 'margoengine/water/flood';

  const r = mudRheology({ sediment: 'aspen-natural-soil', concentration: 0.45 });
  console.log(Math.round(r.yieldStress)); // 69 Pa: a mud that stands in heaps
  ```
- `sediment` (null, FG-13): suspended soil, `{erosion, criticalShear, settling, soil, tint}`, read when the flow
  starts. Each 1/120 s tick the load c (kg/m^3) is carried with the current (a semi-Lagrangian step, Stam 1999), the bed
  gives up E = M (tau / tau_c - 1) where the Manning bed shear tau = rho g n^2 U^2 / h^(1/3) passes `criticalShear`
  (Partheniades 1965; `erosion` M 5e-5 kg m^-2 s^-1, `criticalShear` 0.2 Pa), and it settles at `settling` x c / h
  (Krone 1962; 0.001 m/s, medium silt), so steady flow tends to E / w_s; a cell that dries drops its load, and c stays
  under 100 kg/m^3 (`FLOOD_SEDIMENT_MAX`; heavier loads are `mud`). `soil(x, z)` gives the ground's erodibility 0..1
  (0 paving, default 1), read once per cell. The load is the fourth channel of `wetTexture`, `read()` returns it per
  cell as `sediment` with the total `sedimentMass` in kg, and `flood-bake` writes it as the 'sediment' field. With
  `tint` (default true) the Water surface turns brown-grey with it: the non-algal particle absorption of Babin et al.
  (2003) and a brown back-scatter, the same terms as `BreakingWaveMaterial`'s `look.sediment`, with beige foam.

  ```ts
  import {Engine} from 'margoengine/core';
  import {Water} from 'margoengine/water';
  import {Flood} from 'margoengine/water/flood';
  const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
  // A dam break down a 100 x 20 m valley of soil, with a paved town east of x = 60 m.
  const width = 100, height = 20, ground = new Float32Array(width * height).fill(0);
  const terrain = engine.gpu!.createTexture({size: [width, height], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
  engine.gpu!.queue.writeTexture({texture: terrain}, ground, {bytesPerRow: width * 4}, [width, height]);
  const water = Water.attach(engine, {
    height: -50,
    terrain: {heightmap: () => terrain, origin: [0, 0], size: [width, height]},
    fill: (x) => (x < 20 ? 2 : undefined),
  });
  const flood = Flood.attach(engine, {
    surface: water,
    maxDepth: 3,
    maxSpeed: 8,
    sediment: {criticalShear: 0.3, soil: (x) => (x > 60 ? 0 : 1)},
  });
  for (let i = 0; i < 240; i++) engine.render({delta: 1 / 60});
  await flood.settle();
  const {sediment = new Float32Array(), sedimentMass = 0} = await flood.read(); // read() always sets both
  console.log(Math.max(...sediment), Math.round(sedimentMass)); // kg/m^3 at the muddiest cell, kg in the water
  ```
- `roughness`: Manning n, default 0.03 (earth channel), read every frame. `boundary`: per map side 'wall' (default),
  'open' (zero gradient) or 'sea' (an open boundary held at the sea level, see below).
- `maxDepth` (20 m) and `maxSpeed` (15 m/s) set the fixed step, `1 / (120 m)` s with `m` the least whole number that
  keeps the Courant number at or under 0.25, so frames at 24, 30 and 60 fps are whole steps; a map that needs more than
  16 steps per 1/120 s (cells too small for the depth and speed) is refused. The clock moves with the frame delta and
  `advanceTime`; at most 240 ticks (2 s) run in one frame and the rest carry over (see "The film clock").
- `read()` resolves to the volume, wet area, deepest water, fastest flow, the Courant number, `capped` (cells past
  `maxDepth` or `maxSpeed`) and every cell's depth, bed and velocity, summed in doubles.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {Flood} from 'margoengine/water/flood';
const engine = await Engine.create(document.querySelector('canvas')!, {
  backend: 'webgpu',
  camera: {position: [60, 70, 140], target: [60, 0, 40], near: 0.5, far: 1000},
});
// A valley 120 x 80 m on 120 x 80 cells, falling to the east, and a reservoir of 8 m behind a dam at x = 30.
const width = 120, height = 80, ground = new Float32Array(width * height);
for (let z = 0; z < height; z++)
  for (let x = 0; x < width; x++) ground[z * width + x] = 10 - x * 0.08 + Math.abs(z - 40) * 0.15;
const terrain = engine.gpu!.createTexture({size: [width, height], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: terrain}, ground, {bytesPerRow: width * 4}, [width, height]);
const water = Water.attach(engine, {
  height: -50,
  size: [400, 400],
  terrain: {heightmap: () => terrain, origin: [0, 0], size: [width, height]},
  fill: (x) => (x < 30 ? 16 : undefined),
});
const flood = Flood.attach(engine, {
  surface: water,
  walls: [{from: [30.5, 0], to: [30.5, 80], top: 18, width: 2}],
  // A row of houses downstream: 4 m blocks standing 5 m tall.
  obstacles: (x, z) => (x > 70 && x < 74 && z % 10 < 4 ? 5 : 0),
});
flood.breach(0, {at: 2, over: 3});
for (let i = 0; i < 300; i++) engine.render({delta: 1 / 60});
const reading = await flood.read();
console.log(reading.time, reading.volume, reading.maxSpeed, reading.courant);
```

Measured (`test/flood.browser.mjs`, WebGPU and the WebGL2 layer): 200 steps of a dam break over a bump with a wall, a
building, an inflow and friction stay within 2e-6 m of depth and 1e-5 m^2/s of momentum of the plain JavaScript
reference (`test/flood-reference.js`, bound 1e-4); Ritter's dam break at 400 cells has the dam depth and speed within 3%
and an L1 depth error of 0.22% of h0; walls hold to exactly 0, a lake at rest over steps and an island moves under
1e-5 m/s after 10,000 steps, a closed town keeps its volume within 2e-6 over 20,000 steps with no water inside a block,
and an inflow adds its volume within 1e-5. The reference meets every bound of the disaster-water plan in node
(`test/flood-bounds.test.js`): Ritter, Stoker, bores, hydraulic jumps, Synolakis run-up, Thacker's bowl and more.
The film clock, the sea and the weather are below.

### The film clock

The flood runs in ticks of 1 / 120 s (`m` steps each). Every input is a function of the tick, so frame rate does not
matter: a setter called at flood time `t` (`setSources`, `setWind`, `setRainRate`, `wall`, `breach`, `tsunami`, or a
live option such as `roughness`) takes effect from tick `ceil(120 t)`, and a breach, a surge or a tsunami is a function of
the tick's own time. Each tick writes its own uniform (only when it differs from the last) and runs its steps, so 24, 30
and 60 fps runs, a seek and a device restore all reach the same state bit for bit.

- A seek is what `@margoengine/cutscene/seek` already does for every clock: a fresh flood is given the same `advanceTime`
  calls (and the same director calls at the same film times) as a continuous run, then one frame starts it, then
  `await flood.settle()` runs every owed tick in chunks of 240 and waits for the GPU. `flood.ticks` and `flood.steps` say
  how far it has run.
- A device restore starts a new solver at tick 0 and replays the history at 240 ticks a frame (`settle()` finishes it).
- Seeking a flood backwards is not supported: make a fresh one and replay, as `seek` does.
- Change notes (push 4; water is in watch mode, so the API check warned and did not block): `Flood.revision` is gone (a restore replays the log instead), `Flood.owed(dt, steps)` became `Flood.owedTicks(done, limit)`, `Flood.writeUniform(data, k)` takes the tick it writes for (it took a time and wrote one uniform per frame), and `FloodBoundary` gains `'sea'`.

A flood's `wall` and `open` edges retain the solved surface elevation up to the map boundary. Only `sea` edges
blend into the offshore surface. The renderer and WaveQuery use the same boundary rule.

### The sea, tsunamis, wind and rain

Mark a map side `'sea'` (`boundary: {west: 'sea'}`) and it becomes an open boundary after Flather (1976), in its nonlinear
form from the Riemann invariants (Blayo and Debreu 2005): the outer surface is the Water's own level plus a surge plus the
tsunamis plus the Water's swell, a wave leaving passes out without reflection (0.01% of it measured, see "Waves"), a lake
at rest stays at rest, and the sea comes back over an edge the trough bared, or over land at the edge, as a flood front
no faster than a dam break. The Water's own `seaLevel` follows (`flood.seaLevelAt()`), so the
open sea beyond the map rides on the surge and the waves; a level you set with `water.setSeaLevel` becomes the new base,
and `dispose()` gives the Water its level back.

Past the sea sides the drawn sea is not one flat level (FG-05, FG-06): the flood sets `water.setFarField` every frame, so
the surge and the tsunamis travel on to the map at the long-wave speed c = sqrt(g `farField.depth`) (default the shelf's
depth) over `farField.range` metres (default 20 km), a crest standing out at sea r / c seconds before it reaches the
side, and near the side the open sea starts from the sim's own edge level, its difference from the sea level spreading
out as 1 / sqrt(1 + r / L) (a long wave leaving an edge of length L, the map's longer side; Lamb 1932 sec. 191). The
incoming and outgoing parts are the characteristic split of Blayo and Debreu (2005). `flood.farFieldAt(t)` gives the
profile the Water draws; `farField: null` keeps one flat level. Measured on the Doggerland film's 42 m trough over 40 m of
sea (`test/flood-far.browser.mjs`, WebGPU and the WebGL2 layer): the drawn sea 2 km out matches the travelling wave within
2e-5 m, and the open sea meets the sim's edge cell within 0.2 m all through the trough, where the flat sea stood 19.5 m
below it. Between samples the profile is linear (64 samples over `range`); the outgoing part keeps the edge's current
difference rather than its history, so a fast change at the side shows at once along the open sea.

```ts
// A wider Water than the map, so the open sea in the west shows the tsunami coming in.
const deep = engine.gpu!.createTexture({size: [64, 8], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: deep}, new Float32Array(64 * 8).fill(-40), {bytesPerRow: 64 * 4}, [64, 8]);
const ocean = Water.attach(engine, {height: 0, size: [6000, 600], terrain: {heightmap: () => deep, origin: [0, 0], size: [512, 64]}});
const offshore = Flood.attach(engine, {surface: ocean, boundary: {west: 'sea'}, maxDepth: 90, maxSpeed: 40, farField: {depth: 40, range: 20000}});
offshore.tsunami({height: 20, period: 260, at: 60});
engine.render({delta: 1 / 30});
console.log(offshore.farFieldAt()?.profile[63]); // the crest 20 km out, about 16 minutes before it reaches the side
```

- `tsunami({height = 3, period = 300, leading = 'trough', at = now, shape = 'n-wave'})` (at most 8): the N-wave of
  Tadepalli and Synolakis (1994), `height` is both the crest and the trough, the sea draws back first by default and the
  crest follows; `shape: 'solitary'` is one crest H sech^2 of time (Synolakis 1987). `tsunamiElevation(t, wave)` is the
  same shape as a plain function. A trough deeper than 5/9 of the still depth at the side cannot come in: drawn down to
  4/9 of its depth, the water leaving through the side is critical (u = -sqrt(g h) for a simple wave, the Ritter 1892
  dam-break section) and no wave from outside reaches the map past it, so the edge stops at 5/9 of its depth (a 42 m
  trough over 60 m of sea stands at -33.3 m, within 1%, packages/water/test/flood-sea.browser.mjs case 10). Put the sea
  side where the still depth is at least 1.8 times the trough (FG-01).
- `surge` (m, default null) is the storm surge at the sea sides; null means the wind's set-up, `stress x shelf length /
  (rho g shelf depth)` on `shelf` (default 50 km x 20 m): 0.2 m at 18 m/s and 1.2 m at 40 m/s. A change eases in over
  `surgeRise` seconds (default 600).
- `setWind({speed, direction})` drags the water with the stress rho_air Cd U^2, Cd = (0.75 + 0.067 U) 1e-3 from Garratt
  (1977), whose fit spans measurements from about 4 to 21 m/s; the line is carried on to 26 m/s (2.49e-3) and held there
  above it, as the drag measured under hurricanes stops growing (Powell et al. 2003), and sets the sea up while `surge`
  is null; it is the call the weather drive makes on a `water:*`
  plugin, so the flood follows the one wind. `setRainRate(mm/h)` or the `rain` option (mm/h, default null: the driven
  rate) rains on the whole map as depth. The drive calls `setRainRate` with the state's rain rate on every `water:*`
  plugin that has it, once per change, unless the rain was set by hand (`holdFromWeather(flood, 'rain')`, which
  `applyFloodSettings` does for a number): the weather is the master, a set value is never written by the drive.
- `inflow` (default 1, 0..100) multiplies every source's discharge, live: 0 shuts the sources and 2 doubles them, from the
  next tick.

```ts
// A beach 160 m long falling to the sea in the west, a surge and a tsunami arriving through the western side.
const beach = new Float32Array(160 * 8);
for (let z = 0; z < 8; z++) for (let x = 0; x < 160; x++) beach[z * 160 + x] = -8 + x * 0.1;
const shore = engine.gpu!.createTexture({size: [160, 8], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: shore}, beach, {bytesPerRow: 160 * 4}, [160, 8]);
const sea = Water.attach(engine, {height: 0, size: [400, 400], terrain: {heightmap: () => shore, origin: [0, 0], size: [160, 8]}});
const coast = Flood.attach(engine, {surface: sea, boundary: {west: 'sea'}, maxDepth: 12, maxSpeed: 10});
coast.setWind({speed: 24, direction: [-1, 0]});
coast.tsunami({height: 2, period: 120, at: 10});
for (let i = 0; i < 600; i++) engine.render({delta: 1 / 30});
await coast.settle();
console.log(coast.seaLevelAt(), (await coast.read()).wetArea);
```

Measured on the GPU (`test/flood-film.browser.mjs` and `test/flood-sea.browser.mjs`, WebGPU and the WebGL2 layer): two
runs of 600 frames at 30 fps, 1,200 frames at 60 fps, a seek then `settle()` and a device restore give the same depths,
beds and velocities bit for bit, with a tsunami, wind, rain, an inflow and a breach in the film; the Courant number stays
under 0.1 and no cell is capped. A sea side holds a lake at rest (0 m/s, 0 m); a 0.3 m hump leaves with 0.00015 m left
(0.05%; 0.007 m before the sea side's ghost was fixed, KB-FLATHER-GHOST1); an N-wave of 0.2 m arrives at the shallow-water speed with its height within 8%; a 1 m trough-first wave bares
23 m of a 1 : 20 beach before the crest floods 51 m past the shore; a solitary wave of H / d = 0.0185 runs up a 1 : 19.85
beach to 0.0860 d (Synolakis: 0.0860 d, bound 5%); a 30 m/s wind tilts a 400 m basin of 2 m by 0.0563 m (0.0560 m); rain
of 100 mm/h for 60 s is 1.6666 mm (1.6667 mm); a surge of 0.5 m fills a basin to 0.4996 .. 0.4997 m; a 7 m tsunami at a sea side that is half land floods the land edge
at 15.7 m/s at most with no cell capped.

### Waves: the swell and wave makers

Through a `'sea'` side the Water's own swell trains come in: each component's linear elevation at the face, on the
Water's wave clock and filtered to the cell size as Water filters it to its mesh, is added to the outer surface and to
the incoming wave of the Flather boundary, so the swell that rolls on the open sea beyond the map rolls on into it.
Components running along the side or out of the map are left to the inside. `swell` (default 1, 0..10, live) scales
them: 0 keeps the swell out. Inside the map the swell runs at the shallow-water speed sqrt(g h), and it does not
refract round islands or diffract (a shallow-water model).

`waveMaker({position, direction, amplitude = 0.5, period = 10})` (at most 4; `setWaveMakers` replaces them) is a line
across `direction` through `position` (`length` m, default the whole map) that sends a train of that amplitude and
period one way. It is the source function of Wei, Kirby and Sinha (1999, https://doi.org/10.1016/S0378-3839(99)00009-5):
a Gaussian band adds depth D s(t) exp(-beta r^2) with D = a c / I, I = sqrt(pi / beta) exp(-k^2 / (4 beta)), plus c
times that on the momentum along `direction`, which leaves the backward Riemann invariant untouched, so nothing runs
out of the back. The band only adds, so a wave crossing it (a reflection off a sea wall) passes through, unlike a paddle
at the map edge (Larsen and Dancy 1983, https://doi.org/10.1016/0378-3839(83)90022-4). `width` (default 0: Wei's
beta = 80 / (0.25 L^2), at least 1.5 cells), `phase`, `at` (default now), `duration` (default null: runs on) and
`ramp` (default two periods, eased in and out) shape it; `waveMaker` in the options (default 1, live) scales every
maker. `waveMakerSignal(t, maker)` is the signal as a plain function. It needs water at the line.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {Flood} from 'margoengine/water/flood';
const engine = await Engine.create(document.querySelector('canvas')!, {
  backend: 'webgpu',
  camera: {position: [150, 60, 120], target: [150, 0, 8], near: 0.5, far: 1000},
});
// 300 m of 10 m deep water ending on a 1 : 10 beach; the open sea in the west.
const width = 150, height = 8, ground = new Float32Array(width * height);
for (let z = 0; z < height; z++) for (let x = 0; x < width; x++) ground[z * width + x] = Math.min(-10 + Math.max(0, x * 2 - 180) * 0.1, 3);
const terrain = engine.gpu!.createTexture({size: [width, height], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: terrain}, ground, {bytesPerRow: width * 4}, [width, height]);
const sea = Water.attach(engine, {
  height: 0,
  size: [600, 600],
  waves: [{direction: [1, 0], amplitude: 0.3, wavelength: 120}],
  terrain: {heightmap: () => terrain, origin: [0, 0], size: [width * 2, height * 2]},
});
const flood = Flood.attach(engine, {surface: sea, boundary: {west: 'sea'}, maxDepth: 12, maxSpeed: 6});
// Waves of 0.4 m every 9 s from a line at x = 60 m, on top of the swell coming in from the sea.
flood.waveMaker({position: [60, 8], direction: [1, 0], amplitude: 0.4, period: 9});
for (let i = 0; i < 900; i++) engine.render({delta: 1 / 30});
await flood.settle();
const reading = await flood.read();
console.log(reading.maxDepth, reading.foamArea);
```

Measured (`test/flood-waves.browser.mjs`, quasi-1D strips over 10 m of water, WebGPU and the WebGL2 layer): a maker
of 0.1 m and 8 s gives 0.0997 m and 8.000 s 19 m ahead (bounds 3% and 1%) and under 1e-4 m behind it (bound
3%); a wall's reflection has 0.991 of its height 11 m behind the band to 11 m in front (bound 3%, the scheme's own
damping over 22 m included); the sea side sends back 0.02% of the train leaving through it (bound 3%); the Water's
swell (0.2 m, 150 m) has 1.003 of its rms height in the first cell, correlation 0.997 with the train at
the face, and `swell: 0` keeps every cell at 0. A wave of 40 cells to the wavelength loses 0.26% of its height per
50 m (0.0997 m at 219 m, 0.0984 m at 469 m; minmod slopes everywhere lost about 3% per 50 m until 2026-11-18,
KB-FLOOD-DAMP1), and a 0.1 m solitary tsunami's crest keeps 0.998 of its height from 60 m to 568 m (bound 1%; a simple
wave keeps its crest exactly until it breaks, Stoker 1957).

### White water, the current and wet ground

The flood makes its own foam and spray. Each step finds the water breaking in every cell, after Ihmsen et al. 2012's
potentials (https://doi.org/10.1007/s00371-012-0697-9), each through a clamped ramp: water pushed together (neighbours
closing on each other at 0.25 to 1 m/s across a cell: a hydraulic jump, a jet into slower water), a steep surface the
water runs at (fronts after Chentanez and Muller 2010, https://doi.org/10.2312/SCA/SCA10/197-206) and a surge running
into water 20 to 60 percent shallower than itself (the aerated roller of a surge or bore front, Chanson 2009,
https://doi.org/10.1016/j.euromechflu.2008.06.004), all scaled by the flow's speed (0.5 to 2 m/s), which alone makes no
white water. Fast flow that is neither compressed nor steepened, such as the long current behind a tsunami bore or a
uniform chute, stays clear, so the foam marks the breaking front and what it sheds (until 2026-11-24 every cell above
Froude 0.7 or 3 m/s was breaking, so foam sat at 1 for kilometres behind a bore, FG-07). That is the state's breaker channel, which Water's spray takes off from at any
depth, and the foam is never less than it. Foam is carried with the water on each face's mass flux, taken upwind, and
fades with an e-folding time of 3 s (oceanic whitecap foam: 1.4 to 4.8 s on the area-weighted mean, Callaghan, Deane,
Stokes and Ward 2012, https://doi.org/10.1029/2012JC008147); inflow, rain and the sea bring clean water. `read()` adds
`foam`, `breaker` and `foamArea`.

- `flood.velocityTexture`: rgba32float, one texel a cell, (u, v, speed, depth) in m/s and m after the last tick, for
  `WaterFlow` (`map: () => flood.velocityTexture, signed: true`, the terrain's origin and size) so ripples run with the
  current. Read it each frame: it changes texture between ticks.
- `flood.wetTexture`: rgba32float, (deepest depth so far in m, seconds since the cell was last wet above 1 cm, 1 once it
  has been wet, 0), updated every tick, so the deepest water between frames counts and a seek or a device restore
  reaches the same record. For wet sand, debris lines and the drying ground after the water goes back:
  `WetGround.attach(engine, terrain, {record: () => flood.wetTexture, origin, size})` of
  `margoengine/terrain/wet-ground` draws a clipmap terrain darker and glossier where the flood has been, drying back
  over time (see the terrain README).
- Spray: until 2026-11-17 breaker spray took off only under 1.8 m of water (4 m more under whitecaps); the coast flow's
  breaker is 0 past 1.8 m anyway, so only floods see the change.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {WaterFlow} from 'margoengine/water/flow';
import {Flood} from 'margoengine/water/flood';
const engine = await Engine.create(document.querySelector('canvas')!, {
  backend: 'webgpu',
  camera: {position: [50, 40, 60], target: [50, 0, 10], near: 0.5, far: 1000},
});
// A street 100 x 20 m falling gently east, and 2 m of water held behind x = 15 m that breaks loose.
const width = 100, height = 20, ground = new Float32Array(width * height);
for (let z = 0; z < height; z++) for (let x = 0; x < width; x++) ground[z * width + x] = 5 - x * 0.02;
const terrain = engine.gpu!.createTexture({size: [width, height], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: terrain}, ground, {bytesPerRow: width * 4}, [width, height]);
const water = Water.attach(engine, {
  height: -50,
  size: [400, 400],
  spray: true,
  terrain: {heightmap: () => terrain, origin: [0, 0], size: [width, height]},
  fill: (x) => (x < 15 ? 7 : undefined),
});
const flood = Flood.attach(engine, {surface: water, maxDepth: 3, maxSpeed: 8});
WaterFlow.attach(engine, {surface: water, map: () => flood.velocityTexture, signed: true, origin: [0, 0], size: [width, height]});
for (let i = 0; i < 120; i++) engine.render({delta: 1 / 30});
const reading = await flood.read();
console.log(reading.foamArea, Math.max(...reading.breaker), flood.wetTexture?.width);
```

Measured (`test/flood-foam.browser.mjs`, WebGPU and the WebGL2 layer): a lake at rest over a step and an island has
foam and breaker exactly 0 and a current under 1e-5 m/s; a dam break of 1 m runs at Froude 1.6 at its front, breaks
white (0.97) and leaves 18 m^2 of foam on a strip 2 m wide, which falls under 0.002 once the water calms; a uniform
chute 400 m long at Froude 1.9 and 4.3 m/s has breaker 0 and foam under 0.01 once its front has run out; `velocityTexture`
matches the reading within 2.4e-7; a dam-break bore of 0.5 m (Ritter's front speed U0 = 2 sqrt(g h0), 4.43 m/s) runs up a
frictionless 1 : 10 beach to 0.89 m, under Shen and Meyer's U0^2 / 2g = 1.02 m (1963,
https://doi.org/10.1017/S0022112063000628), and the wetting record is never below the depth and dries only the cells the
run-up left.

Bared ground takes as long as the water needs to run off it. A plane of 1 m of water on a 1 in 1,000 slope (Manning n
0.045) drains at 8 m cells to within 3 mm of the same plane at 2 m cells in the JavaScript reference (0.40 m left 200 m
from its top after 800 s; 4 m and 2 m cells agree within 3 mm), so the cell size leaves no film behind. A drawback bares
flats only when its trough lasts longer than the flats take to drain: roughly their width over the Manning speed
h^(2/3) S^(1/2) / n (Chow 1959), about 1.8 m/s for 1.5 m of water on a 1 in 250 surface slope at n 0.045. A tsunami trough
of 100 s over flats 500 m wide leaves most of their water (Doggerland's 260 s N-wave over 8 m cells kept 1.3 m of its 2
m there; none of it sat in a closed basin), so give the wave the period the scene needs (Storegga's run-in periods were
tens of minutes) or a smoother bed (lower `roughness`) rather than finer cells (FG-09).

### Couple standalone Flood to a rigid body

A standalone GPU Flood can exchange reciprocal horizontal drag with one dynamic rigid body free to
translate along X and Z. Configure Flood and add its body to a new 120 Hz PhysicsWorld before the first step. Render once at zero
delta to initialise the water, then let the returned session own both clocks. Await each step before
rendering. Await seek to restore the original water and rigid state and replay both to a tick.
Terrain, Flood inputs and external rigid inputs stay fixed during a session.

The backward-Euler quadratic drag uses the body's supplied projected area, the immersed fraction of
its vertical profile and the water mass in its centre-of-mass cell. Flood reads back the enacted
change of the GPU cell's signed momentum and applies the exact opposite horizontal impulse through
the rigid body's ordinary next-step API. Dry profiles produce zero impulse. The split pass preserves
depth. It uses the Flood speed bound and leaves a cell unchanged when the proposed drag would exceed
that bound. The model covers horizontal drag only. For pressure blockage, use the PhysicsWorld
shallow-water solver and the ShallowWaterSurface mirror.

An aborted or failed submitted operation invalidates the pair until a successful seek. The last
committed tick stays visible. A device or terrain replacement needs a fresh Flood and rigid world.
The readback is asynchronous on both WebGPU and the full WebGL2 compatibility layer, and real-time
120 Hz throughput is outside this feature's contract.

The split update solves the relative two-mass drag equation with a held geometry and uses the
same quadratic drag strength for both impulses. [Morison, O'Brien, Johnson and Schaaf, The Force
Exerted by Surface Waves on Piles (1950)](https://doi.org/10.2118/950149-G)

```ts
import { EngineKernel } from '@margoengine/core';
import { Physics } from '@margoengine/physics';
import { PhysicsWorld, RigidSolver } from '@margoengine/physics/world';
import { Water } from '@margoengine/water';
import { Flood } from '@margoengine/water/flood';

const engine = await EngineKernel.create(document.querySelector('canvas')!, { backend: 'webgpu' });
const texture = engine.gpu!.createTexture({
  size: [8, 8],
  format: 'r32float',
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
});
engine.gpu!.queue.writeTexture({ texture }, new Float32Array(64), { bytesPerRow: 32 }, [8, 8]);
const water = Water.attach(engine, {
  height: -1,
  size: [8, 8],
  terrain: { heightmap: () => texture, origin: [-4, -4], size: [8, 8] },
  fill: () => 0.8,
});
const flood = Flood.attach(engine, { surface: water, maxDepth: 1, roughness: 0 });
await Physics.load();
const gravity = [0, 0, 0] as const;
const world = new PhysicsWorld({ rate: { num: 120, den: 1 }, gravity });
const physics = new Physics(null, { fixedTimestep: 1 / 120, arena: world.arena, gravity });
const body = physics.addBody(null, {
  position: [0, 0.5, 0],
  linearVelocity: [1.2, 0, 0],
  colliders: { shape: 'sphere', radius: 0.2, mass: 48 },
});
world.add(new RigidSolver(), { physics });
engine.render({ delta: 0 });
const coupled = flood.coupleRigidDrag({ world, physics, body, area: 0.15, halfHeight: 0.2 });
const exchange = await coupled.step();
console.log(exchange.bodyImpulse, exchange.waterImpulse);
engine.render({ delta: 0 });
await coupled.seek(0);
flood.dispose();
water.dispose();
texture.destroy();
physics[Symbol.dispose]();
engine.dispose();
```


### Draw a PhysicsWorld flood with Water

Attach the optional ShallowWaterSurface mirror to a flowing Water surface. Advance the PhysicsWorld first and
render it after each desired tick. The shallow-water solver owns the water state and clock. The mirror samples
each cell centre and uploads a drawing copy for Water's coastal surface and depth effects. The Water terrain
texture must match the solver's number of cells, extent and centre in the same coordinate frame. The texture
remains caller-owned. Use this path for the framework's rigid-body pressure or drag coupling, with the same
ShallowWaterSolver supplied to the mirror.

The mirror supports WebGPU and the full WebGL2 compatibility layer. It uses the live depth and bed height.
Its inland grid edges retain the accepted flood depth, including where they meet a dry bed.
Water's existing coastal interpolation, shoreline threshold and velocity reconstruction also apply. The
mirror does not publish simulated foam, breakers or GPU flood diagnostics.

Pass `sediment` when the same world also advances SedimentTransport. The source supplies the
cell-centred concentration in kg/m³ on the same extent and cell grid. Water uses the existing
sediment absorption and backscatter effect with the live Hydro depths. The default is clear water.

```ts
import { EngineKernel } from '@margoengine/core';
import { TerrainBed } from '@margoengine/physics/earth';
import { ShallowWaterSolver } from '@margoengine/physics/hydro';
import { SedimentTransport } from '@margoengine/physics/sediment';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Water } from '@margoengine/water';
import { ShallowWaterSurface } from '@margoengine/water/shallow-surface';

const engine = await EngineKernel.create(document.querySelector('canvas')!, { backend: 'webgpu' });
const grid = { columns: 8, rows: 4, width: 12, depth: 8, centre: [0, 0] as const };
const source = new ShallowWaterSolver();
const ground = new TerrainBed();
const sediment = await SedimentTransport.load();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
  .add(ground, { ...grid, elevations: () => 0 })
  .add(source, { bed: ground.bed, depth: (x) => (x < -2 ? 0.8 : 0.15) })
  .add(sediment, { grid, mobileDepth: 0.1 });
const texture = engine.gpu!.createTexture({
  size: [grid.columns, grid.rows],
  format: 'r32float',
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
});
engine.gpu!.queue.writeTexture(
  { texture },
  new Float32Array(grid.columns * grid.rows),
  { bytesPerRow: grid.columns * 4 },
  [grid.columns, grid.rows],
);
const water = Water.attach(engine, {
  height: -1,
  size: [grid.width, grid.depth],
  terrain: { heightmap: () => texture, origin: [-6, -4], size: [grid.width, grid.depth] },
});
const mirror = ShallowWaterSurface.attach(engine, { surface: water, source, sediment });
world.advance(1);
engine.render({ delta: 0 });
mirror.dispose();
water.dispose();
texture.destroy();
engine.dispose();
```


### Display the framework's suspended sediment

Pass a `SedimentTransport` solver as `sediment.source` to sample its concentration for the existing flood
surface tint. The grid must cover the terrain rectangle in the same X/Z order. The solver owns the concentration.
The flood surface samples its current values each render and runs its own hydrodynamic updates.

```ts
import { EngineKernel } from '@margoengine/core';
import { TerrainBed } from '@margoengine/physics/earth';
import { ShallowWaterSolver } from '@margoengine/physics/hydro';
import { SedimentTransport } from '@margoengine/physics/sediment';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Water } from '@margoengine/water';
import { Flood } from '@margoengine/water/flood';

const engine = await EngineKernel.create(document.querySelector('canvas')!, { backend: 'webgpu' });
const grid = { columns: 4, rows: 4, width: 40, depth: 40, centre: [20, 20] as const };
const terrain = new TerrainBed();
const sediment = await SedimentTransport.load();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
world.add(terrain, { ...grid, elevations: () => 0 });
world.add(new ShallowWaterSolver(), { bed: terrain.bed, depth: 1 });
world.add(sediment, { grid, suspendedMass: 20, settlingVelocity: 0 });
world.advance(1);
const map = engine.gpu!.createTexture({
  size: [16, 16],
  format: 'r32float',
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
});
engine.gpu!.queue.writeTexture({ texture: map }, new Float32Array(256), { bytesPerRow: 64 }, [16, 16]);
const water = Water.attach(engine, {
  height: -50,
  size: [60, 60],
  terrain: { heightmap: () => map, origin: [0, 0], size: [40, 40] },
  fill: () => 1,
});
const flood = Flood.attach(engine, { surface: water, sediment: { source: sediment } });
engine.render({ delta: 1 / 60 });
await flood.settle();
flood.dispose();
water.dispose();
map.destroy();
engine.dispose();
```

### Sliders for the flood: `FLOOD_SETTINGS`

`@margoengine/water/settings` also lists the flood's live controls on the same row shape as `WATER_SETTINGS`:
`FLOOD_SETTINGS` has nine rows, all `live`: `surge` (m, null is the wind set-up), `surgeRise` (s), `shelfLength` (m),
`shelfDepth` (m), `swell` (the Water's swell let in at the sea sides), `waveMaker` (every wave maker's amplitude), `rain` (mm/h, null follows the weather drive; a number holds it against the drive), `roughness`
(Manning n) and `inflow`. `FLOOD_LOOKS` names three looks made only of those values (`stormSurge`, `flashFlood`, `muddy`),
`floodSettingDefaults()` is a panel's state and `applyFloodSettings(flood, values)` writes a set onto a Flood (a name left
out takes its default, and the values are checked before anything is written). Every write is a number the next tick
reads: nothing is created, so a film can key any row over a shot (`test/flood-settings.test.js`;
`test/flood-settings.browser.mjs` on WebGPU and the WebGL2 layer: the defaults applied for 60 frames change nothing, rows
moving every frame make no buffer, texture or pipeline, and once the uniform ring has turned no bind group either). A
brown of a flood is a Water look: `WATER_LOOKS.flood`.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {Flood} from 'margoengine/water/flood';
import {FLOOD_LOOKS, applyFloodSettings, floodSettingDefaults} from 'margoengine/water/settings';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const beach = new Float32Array(160 * 8);
for (let z = 0; z < 8; z++) for (let x = 0; x < 160; x++) beach[z * 160 + x] = -8 + x * 0.1;
const shore = engine.gpu!.createTexture({size: [160, 8], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: shore}, beach, {bytesPerRow: 160 * 4}, [160, 8]);
const sea = Water.attach(engine, {height: 0, size: [400, 400], terrain: {heightmap: () => shore, origin: [0, 0], size: [160, 8]}});
const coast = Flood.attach(engine, {surface: sea, boundary: {west: 'sea'}, maxDepth: 12, maxSpeed: 10});
const panel = floodSettingDefaults();                      // {surge: null, surgeRise: 600, ..., rain: null, inflow: 1}
applyFloodSettings(coast, FLOOD_LOOKS.stormSurge);         // the wind sets the sea up, 30 mm/h of rain
applyFloodSettings(coast, {...FLOOD_LOOKS.flashFlood, inflow: 3}); // a look with one slider moved
for (let i = 0; i < 60; i++) {
  applyFloodSettings(coast, {surge: 0.5 + 0.01 * i, surgeRise: 5}); // a surge building over a shot
  engine.render({delta: 1 / 30});
}
console.log(panel.roughness, coast.surgeAt());
```

### Baking a flood to files: `@margoengine/water/flood-bake`

For a renderer or compositor outside the engine, `bakeFlood(flood, {from, to, fps = 24, signal})` is an async iterator
that moves the flood's own clock (`advanceTime`, then `settle`) and yields `{index, time, reading}` at each frame time
from `from` (default now) to `to` inclusive; no render loop is needed and each frame equals a live run read at the same
time bit for bit (`test/flood-bake.browser.mjs`, WebGPU and the WebGL2 layer). The readings turn into files with no
resampling, one pixel a cell:

- `floodImage(reading, {fields, type = 'FLOAT', northUp = true})`: named float channels, from `FLOOD_BAKE_FIELDS`
  (`depth`, `surface`, `velocity`, `foam`, `breaker`) by default; also `bed`, `speed` and `wet` (1 above 1 mm).
  `velocity` is two channels, `velocity.x` and `velocity.z`; `surface` is depth + bed (world y). With `northUp` the
  image's top row is the map's largest z. `type: 'HALF'` halves the file.
- `encodeFloodEXR(reading, options)`: that image as an uncompressed scanline OpenEXR (through
  `@margoengine/environment/exr-write`, loaded on first use), which Blender, Houdini, Nuke and Unreal read by channel name.
- `floodAtlas(frames, {columns, ...})`: frames tiled row-major from the top left into one flipbook image (columns default
  about square, at most 16,384 pixels a side), with `columns`, `rows`, `frameWidth`, `frameHeight` and each tile's `time`.
- `encodeFloodPNG(image, {channel, range})`: one channel of an image or atlas as a 16-bit greyscale PNG, `range` (default
  the channel's own least and greatest value) mapped to 0..65,535, so p reads back as lo + (hi - lo) p / 65535.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {Flood} from 'margoengine/water/flood';
import {bakeFlood, encodeFloodEXR, encodeFloodPNG, floodAtlas} from 'margoengine/water/flood-bake';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const bed = engine.gpu!.createTexture({size: [64, 4], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: bed}, new Float32Array(256).fill(-1), {bytesPerRow: 256}, [64, 4]);
const lake = Water.attach(engine, {height: -1, size: [200, 200], fill: (x) => (x < 16 ? 1 : 0), terrain: {heightmap: () => bed, origin: [0, 0], size: [64, 4]}});
const flood = Flood.attach(engine, {surface: lake, maxDepth: 3, maxSpeed: 8});
engine.render({delta: 0}); // the flood starts with the Water's first frame
const frames = [];
const files: Uint8Array[] = [];
for await (const frame of bakeFlood(flood, {to: 2, fps: 12})) {
  frames.push(frame);
  files.push(await encodeFloodEXR(frame.reading)); // one EXR a frame: depth, surface, velocity.x/z, foam, breaker
}
const sheet = floodAtlas(frames, {fields: ['depth']}); // 25 frames, 5 x 5 tiles of 64 x 4
const png = await encodeFloodPNG(sheet, {range: [0, 1]});
console.log(files.length, sheet.columns, sheet.rows, png.byteLength);
```

#### Spray and debris emitters (FG-08)

`floodEmitters(reading, {place})` turns a frame into emitter sites a particle system, Blender or Houdini can spawn from:
`spray` where the water breaks and `debris` where the current lifts the bed, each `count` sites with a world `position`,
a launch `velocity` (m/s) and a `rate` (particles a second), highest rate first, deterministic. Spray uses the solver's
breaker channel (Ihmsen et al. 2012's potentials): `sprayRate` (default 20) particles a second per square metre of fully
breaking water above `sprayThreshold` (0.2), leaving with the current and an upward `sprayLift` (0.5) x breaker x
sqrt(g h). Debris starts where the Manning bed shear passes the Shields threshold of pieces of `debrisSize` (0.05 m) and
`debrisDensity` (2.65), at the bedload rate of Meyer-Peter and Mueller (1948), q = 8 (theta - 0.047)^1.5 sqrt((s - 1) g
d^3), counted in pieces of d^3 across the cell (`debrisRate` scales it, `roughness` is Manning n, default 0.03).
`floodBirths(sites, seconds, {cell, seed, frame})` draws one frame's births: rate x seconds on average per site, spread
over the cell, the same call giving the same births. `test/flood-emit.test.js` checks the rates against the formulas.

```ts
import {floodBirths, floodEmitters} from 'margoengine/water/flood-bake';
import type {FloodReading} from 'margoengine/water/flood';

// A frame as flood.read() gives it: here two 4 m cells, a bore breaking over 3 m of water and a 5 m/s sheet over sand.
const frame = {
  time: 0, steps: 0, ticks: 0, volume: 0, wetArea: 32, maxDepth: 3, maxSpeed: 5, courant: 0, capped: 0, foamArea: 0,
  width: 2, height: 1,
  depth: Float32Array.from([3, 0.4]), bed: Float32Array.from([-3, 0]),
  velocity: Float32Array.from([2, 0, 5, 0]), foam: new Float32Array(2), breaker: Float32Array.from([0.9, 0]),
} satisfies FloodReading;
const place = {origin: [0, 0] as const, size: [8, 4] as const};
const {spray, debris} = floodEmitters(frame, {place, sprayRate: 40, debrisSize: 0.01});
const births = floodBirths(spray, 1 / 24, {cell: [place.size[0] / frame.width, place.size[1] / frame.height], frame: 12});
console.log(spray.count, debris.count, births.count);
```

#### Spray mist (FG-10)

`floodMist(spray, options)` turns the spray sites into the mist the breaking water leaves hanging in the air: Gaussian
puffs (a Lagrangian puff model, Turner 1970 and Csanady 1973) whose sum is the mist's extinction per metre. Each site is
a steady source; a puff of age t holds the drops released t seconds ago that are still in the air, exp(-t / `lifetime`)
(default 3 s), drifts with `wind` ([x, z] m/s, default [0, 0]), spreads with variance `sourceRadius`^2 (0.5 m) + 2 K t
(`diffusivity` K, default 0.3 m^2/s, Taylor 1921) and rises to the ballistic apex of the site's launch speed before
settling at `fallSpeed` (0.3 m/s), never below the water. Each spray particle stands for `dropsPerParticle` (1e4) drops of
`dropRadius` (0.1 mm), each blocking twice its cross-section (van de Hulst 1957), so the puffs carry a real extinction.
`puffs` (6) per site cover three lifetimes; at most `maxPuffs` (16,384) are kept, the strongest first. Splat them into a
`DensityVolume` (`@margoengine/environment/density-volume`) with density 1 and give it to `VolumetricFog` as its
`volumes`: the mist takes the sun, its shafts and shadows like any fog. `test/flood-mist.test.js` checks the puffs
against the formulas and that the splatted grid holds every airborne drop's cross-section.

```ts
import {floodEmitters, floodMist} from 'margoengine/water/flood-bake';
import {DensityVolume} from 'margoengine/environment/density-volume';
import type {FloodReading} from 'margoengine/water/flood';

const frame = {
  time: 0, steps: 0, ticks: 0, volume: 0, wetArea: 32, maxDepth: 3, maxSpeed: 2, courant: 0, capped: 0, foamArea: 0,
  width: 2, height: 1,
  depth: Float32Array.from([3, 2]), bed: Float32Array.from([-3, -2]),
  velocity: Float32Array.from([2, 0, 2, 0]), foam: new Float32Array(2), breaker: Float32Array.from([0.9, 0.5]),
} satisfies FloodReading;
const {spray} = floodEmitters(frame, {place: {origin: [0, 0], size: [8, 4]}});
const mist = floodMist(spray, {wind: [3, 0.5], lifetime: 4});
const grid = new DensityVolume({voxelSize: 0.5});
grid.splat(mist.position, {radius: mist.radius, weight: mist.weight});
console.log(mist.count, grid.brickCount, grid.sample([1, 1, 2]).toFixed(4));
// new VolumetricFog({volumes: grid}) draws it; clear() and splat() again each frame.
```

### Breaking and plunging fronts: `@margoengine/water/breaking` (FG-04, FG-12)

The flood keeps one height per cell, so its fronts draw as a steep hump and never overturn. `breakingFronts(reading,
{place})` finds the breaking fronts of a frame (Thuerey et al. 2007's approach for shallow water): cells whose surface
stands `minHeight` (0.5 m) or more above the water or ground one cell ahead along the flow, where the breaker is at least
`threshold` (0.3), linked across the flow into lines of crest points. Each point carries its drop `height`, the `depth`
ahead, the breaking `phase` (the breaker's share above the threshold) and a `curl` from the Iribarren number xi = tan(beta)
/ sqrt(H / L0) (Battjes 1974; `period` T sets L0 = g T^2 / 2 pi, default 10 s): 0 spilling under xi 0.4, 1 plunging from
0.7 to 3.3, 0 again surging from 4. `plunge: 0..1` sets the curl by hand (a film's tsunami over flat land spills by the
numbers; ask for 1 to plunge it).

`breakingWaveGeometry(fronts)` builds the overturning crest as one mesh: a 26-point section (`breakingSection`) at every
crest point, from the back over the crest along the jet to its tip, back under the jet and down the face to the toe,
joined along the front, with a tapered section past each end. The jet follows a free fall from the crest (Longuet-Higgins
1982, Peregrine 1983): out to p R at the phase p, R = sqrt(2 H (h + H)) capped at 2.5 H, dropping H p^2, so at full phase
it lands on the water ahead and closes a tube. `uvs1` holds the water's thickness there (m) and the white water (0..1).

`BreakingWaveMaterial` draws it (double-sided): a dark grey-green face, light through the thin lip attenuated over its
thickness by pure water's absorption (Pope and Fry 1997) and spread forward by a Henyey-Greenstein phase about the sun,
white only on the crest, the tip and the toe (FG-12). `look.sediment` (kg/m^3) adds the absorption of suspended mud
(Babin et al. 2003) and its brown back-scatter, for flood water churning over soil (FG-13). Draw it with
`createMesh(engine, breakingWaveGeometry(fronts), material)` from `@margoengine/materials` and call `mesh.setGeometry`
with each new frame's fronts. `test/breaking.test.js` holds the fronts and sections; `test/breaking.browser.mjs` draws
the tube on both backends.

```ts
import {BreakingWaveMaterial, breakingFronts, breakingWaveGeometry} from 'margoengine/water/breaking';
import type {FloodReading} from 'margoengine/water/flood';

// A bore 3 m high into 1 m of water across a 4 x 2 map of 2 m cells, running +x at 5 m/s.
const frame = {
  time: 0, steps: 0, ticks: 0, volume: 0, wetArea: 32, maxDepth: 4, maxSpeed: 5, courant: 0, capped: 0, foamArea: 0,
  width: 4, height: 2,
  depth: Float32Array.from([4, 4, 1, 1, 4, 4, 1, 1]), bed: new Float32Array(8),
  velocity: Float32Array.from([5, 0, 5, 0, 0, 0, 0, 0, 5, 0, 5, 0, 0, 0, 0, 0]), foam: new Float32Array(8),
  breaker: Float32Array.from([0, 1, 0, 0, 0, 1, 0, 0]),
} satisfies FloodReading;
const fronts = breakingFronts(frame, {place: {origin: [0, 0], size: [8, 4]}, plunge: 1});
const geometry = breakingWaveGeometry(fronts);
const material = new BreakingWaveMaterial({look: {sediment: 2}});
console.log(fronts.length, fronts[0].count, geometry.positions.length / 3, material.look.sediment);
```

## Ships riding the sea

`@margoengine/water/ships` puts ships on any Water: the open sea, or the Water a `Flood` runs on.

- `Floater` rides a water height query (a `WaveQuery`, or `floodSurface(flood reading, extent)` over a Flood's water).
  Each `update(source, dt)` samples a 7 x 3 grid of points over the waterplane and fits a plane through them by least
  squares. Heave, pitch and roll then follow that plane through a damped response with the ship's own periods. The heave
  period is 2 pi sqrt(1.5 draft / g). The roll period comes from the IMO Intact Stability Code, 2 C B / sqrt(GM). The
  damping ratios are Lloyd's (1989). No forces are computed, so a wave much shorter than the hull averages out of its pitch.
  `matrix()` is the hull's world transform (+X port, +Y up, +Z forward, as glTF models face). `drift` lets a derelict
  move with the current. `aground` is true when fewer than three points find water. Sinking stays a Blender bake.
  `advanceTime(delta)` rides on the water last given to `update`, so a film seek (`@margoengine/cutscene` `seek`, the
  floater in its `extra`) lands the drift and the ride where a played film has them; `ShipWakes.advanceTime` moves the
  wake clock the same way. Each ship's `path` is read on the wake clock. With `clock: 'surface'` (default `'own'`) the
  wake clock is the surface Water's wave clock (`Water.time`), so `water.setTime(t)` seeks the wakes too and a path
  written on the wave clock cannot be read at another time; `ShipWakes.setTime` then throws MargoError `'state'`. A page
  that set its sea to film time plus an offset and stepped its own-clock wakes from 0 drew every wake an hour behind its
  ship (KB-FITZ-WAKECLOCK1).
- `ShipWakes` adds each ship's wake to the surface the Water draws and that `WaveQuery` reads, so other floaters ride it.
  It draws up to 8 ships and 16 lamps:
  - The Kelvin wake has bow and stern wave systems. Its brightest ray sits at 19.47 degrees up to a hull Froude number of
    0.49. Above that it narrows as `wakeAngle(Fr)` (Rabaud and Moisy 2013), about 1 / (2 sqrt(2 pi) Fr).
    The crest phase uses the aft travel distance and opposing lateral wavevector projection. The outer waves spread away
    from the hull while the waterline rise and the propeller trail remain attached to their own sources.
  - The bow wave follows `bowWave(speed, hull)` (Noblesse et al. 2008) and never passes the stagnation head U^2 / 2g.
    Its crest sweeps aft away from the hull as it loses height. Breaking foam follows that crest, including when the ship turns.
    The moving hull lifts a lower band of water along both shoulders, with a shallow trough just outside it. This motion
    follows the current hull, fades toward the stern, and uses the same `bowWave` multiplier as the crest.
    At harbor speeds the bow and side profiles have broader support so the narrow pressure rise remains visible on the
    Water mesh. Its height falls with speed and is zero at rest.
  - Foam runs along the waterline, in the turbulent wake and where the bow wave breaks. The turbulent trail follows
    where the stern has passed. Fresh foam spreads and decays downstream with `foamLife`, even on long hulls at low speed.
    The surface shader concentrates faint foam into sparse patches as it disperses. `ShipWakes.sample` reports the
    underlying foam density before this shading step.
  - `ShipOptions.wakeTint` is optional linear RGB in the range 0 to 1, with `null` as the default. It colours water
    and foam along this ship's turbulent stern trail. The tint spreads and fades with the turbulence. Change
    `WakeShip.wakeTint` to recolour the current trail, including on a paused frame. Where tinted trails overlap,
    the strongest local contribution supplies the colour. The tint leaves the height and foam-density queries intact.
    It is an art override of the trail's look and is deprecated as the source of discoloured water: water coloured by
    what a ship leaks (iron ore from a breached hold, coal, fuel) is a tracer of `TracerSolver`
    (`@margoengine/physics/tracers`), which carries, settles and spreads it.
  - Ships' and shore lamps leave glints on a night sea.
  - A ship with a `path` (time to [x, z]) draws the same wake after a seek as after playing to that time. A ship placed
    with `setPose` leaves the trail it has passed through. Either way a turning ship's wake bends with its track.
- `ShipSplash` drives a particle emitter (a `VFX` fits). It sends bow spray where the bow wave breaks, and a burst when the
  bow re-enters the water faster than Ochi's slam threshold, 0.093 sqrt(g L).
  Given `hullAt(time)` instead of a `floater` (a `RideBake`'s `hullAt` from `@margoengine/physics/ship-ride`, or any
  function of film time that returns the hull) and an emitter on a film clock (a `VFX` with `clock`), it sets the
  emitter's `tick` hook and places the spray at every 1/120 s tick from the hull at that tick, and throws a slam when the
  bow went under between one tick and the next. So the same shot at 24 or 60 fps, or after a seek, throws the same
  spray, and nothing is called per frame (`speed` is a number or a function of the time). `update(speed)` with a
  `floater` keeps its per-frame behaviour.
- With `hullAt` and a `sea(x, z, time)` (the incident sea's height on the same clock), `ShipSplash` also throws spray
  where a wave face strikes her side: at `sideStations` (12) waterline points a side it reads the sea's rise against the
  side (the relative motion of Faltinsen 1990) and bursts `sideBurst` (300) particles a station on the tick the rise first
  passes `sideImpactThreshold` (0.093 sqrt(g B), Ochi's slamming form on the beam, a Margo choice) times
  `sideThreshold` (1), growing with the square of the excess. The sheet goes up the side at `sideJetSpeed`: the rise
  times Wagner's flat-impact factor (pi / 2) tan(alpha) for a face at alpha meeting the upright side, never less than the
  rise, alpha held at 60 degrees (Wagner 1932; Zhao and Faltinsen 1993; Peregrine 2003). It uses the hull's `rotation`
  when given (a ride hull's), else its heading and pitch. `last.side` counts the particles thrown at the sides.

```js
import { ShipSplash, sideJetSpeed } from '@margoengine/water/ships';
sideJetSpeed(3, 1); // about 4.7 m/s: a 45 degree face rising at 3 m/s against her side
const particles = { options: {}, burst() {} };
const hull = { hull: { length: 222, beam: 22.9, draft: 8.2, entrance: 30 }, position: [0, 0, 0], heading: 90, pitch: 0, bow: { clearance: 1, relativeVelocity: 0 } };
const splash = new ShipSplash({ hullAt: () => hull, particles, sea: (x, z, t) => (z > 0 && t > 1 ? 3 * (t - 1) : 0) });
splash.tick(1 + 1 / 120).side; // particles thrown up her starboard side as the face rises
```
- `SHIP_SETTINGS` in `@margoengine/water/settings` holds the slider rows on the shared shape, all live. They are
  `wakeHeight`, `sternWaves`, `wakeLife`, `bowWave`, `waterlineFoam`, `foamLife`, `turbulentWake`, `lampRoughness`,
  `lampIntensity`, `sprayRate`, `slamBurst` and `slamThreshold`. `lampRoughness` defaults to null, which follows the
  Water's glitter and so the weather's wind. A lamp reflects through the Water's own glint lobe, so a set
  `lampRoughness` is a perceptual roughness like the Water's (GGX alpha is its square, widened by the waves' slope
  variance), and a lamp and the sun glitter alike at one roughness. `SHIP_LOOKS` names `calmNight` and `heavyWeather`. `applyShipSettings(wakes,
  values, splash?)` writes a set of values.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {WaveQuery} from 'margoengine/water/query';
import {Floater, ShipSplash, ShipWakes, wakeAngle, hullFroude} from 'margoengine/water/ships';
import {SHIP_LOOKS, applyShipSettings} from 'margoengine/water/settings';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const sea = Water.attach(engine, {size: [400, 400], segments: 256, wind: {speed: 6}});
const hull = {length: 40, beam: 8, draft: 3, entrance: 20};
const wakes = ShipWakes.attach(engine, {
  surface: sea,
  ships: [{hull, path: (t) => [0, -150 + 6 * t], lamps: [{position: [0, 12, 0], intensity: 80}]}],
  lamps: [{position: [60, 8, 100], color: [1, 0.9, 0.7], intensity: 400}], // a harbour light
});
applyShipSettings(wakes, SHIP_LOOKS.calmNight);
wakes.ships[0].wakeTint = [0.56, 0.15, 0.065]; // illustrative suspended sediment, linear RGB
// A small boat rides the ship's wake and the sea; the bow spray goes to any emitter with options and burst().
const boat = new Floater({hull: {length: 6, beam: 2, draft: 0.5}, position: [20, 0, 0], heading: 45});
const spray = {options: {}, burst: (count: number) => count};
const splash = new ShipSplash({floater: boat, particles: spray});
for (let i = 0; i < 30; i++) {
  engine.render({delta: 1 / 30});
  boat.update(await WaveQuery.capture(sea), 1 / 30);
  splash.update(3);
}
console.log(boat.matrix(), wakes.sample(10, -60), (wakeAngle(hullFroude(6, 40)) * 180) / Math.PI); // 19.47 degrees
```

A film that seeks its sea seeks the wakes with it when they read the sea's clock:

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {ShipWakes} from 'margoengine/water/ships';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const sea = Water.attach(engine, {size: [400, 400], segments: 256, wind: {speed: 6}});
const wakes = ShipWakes.attach(engine, {
  surface: sea,
  clock: 'surface', // the wake clock is sea.time
  ships: [{hull: {length: 40, beam: 8, draft: 3}, path: (t) => [0, -150 + 6 * t]}],
});
sea.setTime(3600); // an hour into the film: her wake is drawn where she is then
console.log(wakes.time); // 3600
```

A ship that crabs (wind or sea set her a few degrees off her course over the ground) gives her heading as well, so the
wake's hull outline, waterline foam, side wash and bow wave lie along her hull and not along her track. Without it the
heading is the direction the path moves in, which put a 222 m laker's waterline foam 7 m to one side of her drawn stern
at a 3.8 degree drift (KB-WATER-WAKECRAB1). A physics ride gives both: `path: bake.path(0)`, `heading: (t) =>
bake.hullAt(0, t).heading`.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {ShipWakes} from 'margoengine/water/ships';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const sea = Water.attach(engine, {size: [400, 400], segments: 256, wind: {speed: 18}});
const wakes = ShipWakes.attach(engine, {
  surface: sea,
  // She makes good due north (+Z) at 6 m/s with her bow 4 degrees to starboard of it.
  ships: [{hull: {length: 120, beam: 16, draft: 6}, path: (t) => [0, -150 + 6 * t], heading: () => 4}],
});
wakes.setTime(10);
wakes.build();
console.log(wakes.ships[0].pose.heading); // 4
```

On a Flood, ride `floodSurface(await flood.read(), {origin, size})` (the Water's terrain extent), or `WaveQuery.capture`
of its Water, which already holds the flood. The GPU check (`test/ships.browser.mjs`, WebGPU and MARGO_COMPAT=1) holds
the drawn wake to `wakes.sample` within 4e-6 m on the open sea and on a flood, and a Floater's ride to the CPU law within
1e-7. It also checks the stern tint in a fixed frame, the untouched water outside the trail, and the lamp glint
at the mirror line and across a rougher sea. `test/ships.test.js`
measures the bounds: the brightest ray of the drawn wake at 19.47 degrees below Fr 0.49 and at Rabaud and Moisy's angle
at Fr 0.8 to 2, the bow wave law, the Floater's least-squares pitch and its damped overshoot exp(-zeta pi / sqrt(1 -
zeta^2)), and the slam threshold. `examples/test-pages/ships.html` runs all of it in one scene.

The wake is the deep-water pattern; see docs/limits.md for shallow water and the grid it needs.

### Keep an open boat or submerged cavity dry

`@margoengine/water/exclusions` cuts moving interior volumes out of a `Water` draw.

With `addProductionWater`, a glTF bed can declare fixed dry volumes in top-level `extras.margo.waterExclusions`. Use the same records as `WaterExclusions`, in the loaded bed’s world metres and Y-up axes. For example, `[{ "position": [0, 0, 3], "halfSize": [1, 1, 1] }]` clears a two-metre cube beside a sectioned bed. Omit the property to draw the uncut surface. Put the bed’s immersed witnesses outside any excluded volume, since the production check still samples actual visible water above them. The ordinary exclusion render and query paths agree about which points are dry.

`WaveQuery.capture(water)` retains the dry-volume poses uploaded for the last draw. A hit whose displaced world point lies inside one of those volumes is omitted from `sample`, `heightAt`, `normalAt` and `velocityAt`, matching the fragment coverage. `WaterExclusions.contains(point)` reads the current authored pose. Call `engine.render()` after moving or disposing an exclusion to include the change in new captures. Earlier captures keep their original poses. [WGSL fragment discard](https://www.w3.org/TR/WGSL/#discard-statement)
Place each volume within the hull. Start with XYZ half-extents in metres and trim the
box with local planes where the hull narrows. Each plane keeps
`nx*x + ny*y + nz*z <= offset` with a positive offset, so the local origin stays
inside. Include the wetline and the height range the hull may pass through.
The world position and XYZW quaternion can follow the same pose as your hull.

```ts
import { EngineKernel } from '@margoengine/core';
import { Water } from '@margoengine/water';
import { WaterExclusions } from '@margoengine/water/exclusions';
const engine = await EngineKernel.create(document.querySelector<HTMLCanvasElement>('canvas')!, { backend: 'webgpu' });
const water = Water.attach(engine, { size: [120, 120] });
const hull = WaterExclusions.attach(engine, {
  surface: water,
  volumes: [{ halfSize: [2.1, 1.2, 4], planes: [[1, 0, 0.45, 2.1], [-1, 0, 0.45, 2.1]] }],
});
hull.setPose(0, [0, -0.25, 4], [0, 0, 0.07, 1]);
engine.render({ delta: 0 });
```

One effect supports up to eight overlapping convex volumes with up to twelve
trim planes each. The enclosing box is always finite. Pose changes are explicit
and can be replayed at the exact same time as the hull transform. A single mask
clips the displaced water colour, foam, depth, reflection and optical captures
on native WebGPU and the full WebGL2 compatibility renderer. Caustics skip dry
receivers inside the volume. The underwater effect passes through the view from
a camera inside a dry volume. An exterior seen through a window would need its
own water path, which this camera-level bypass does not calculate.

The underlying waves and height queries are still available to buoyancy and
wake calculations. `contains([x, y, z])` queries the authored dry region
directly. Use this entry with `Water`. The separate `FFTOcean` entry has its own draw.
The volume intersection follows [Boyd and Vandenberghe, *Convex Optimization* (2004), §2.2.4](https://web.stanford.edu/~boyd/cvxbook/).
The production visual reference is [Unity HDRP's Island scene and water excluder](https://unity.com/blog/engine-platform/new-hdrp-water-system-in-2022-lts-and-2023-1).

## Green water on deck (`@margoengine/water/deck-water`)

`DeckWater` draws the sea that has come aboard a ship, from the physics: the accepted deck grid of
`HullSolver.deckSurface(row)` (`@margoengine/physics/seakeeping`, shallow water on the deck with hatch coamings, a
bulwark and freeing ports, `hull.deck`). It runs no solver of its own. Each frame is a pure function of that grid, so a
still at any time is exact once the world is seeked there (`world.restoreSnapshot` and `world.advance`).

- The sheet is the free surface, bed plus depth at the cell centres, clipped where the depth crosses `wet` (default 1 mm),
  drawn with `BreakingWaveMaterial`'s thin-sheet shading (UV1.x the thickness, UV1.y the whitewater).
- Whitewater stands at a front running over a drier deck (the depth's fall over a cell against the depth, squared, times
  `front`, default 1) and where the water falls off a step such as a coaming's edge (the step's height over the step and
  the depth, times `step`, default 1); a level lake is clear.
- `deckRunoff(surface)` gives the water leaving over the deck's edges as spray sources, seven words each (body x, y, z,
  velocity, m^3/s), at the broad-crested weir's critical flow sqrt(g) (2h/3)^1.5 a metre (Henderson, *Open Channel Flow*,
  1966).

```js
import { EngineKernel } from '@margoengine/core';
import { Physics } from '@margoengine/physics';
import { HullSolver } from '@margoengine/physics/seakeeping';
import { PhysicsWorld, RigidSolver } from '@margoengine/physics/world';
import { DeckWater, deckRunoff } from '@margoengine/water/deck-water';

const engine = await EngineKernel.create(document.querySelector('canvas'), {
  backend: 'webgpu',
  camera: { position: [0, 6, 9], target: [0, 0, 0] },
});
// A 4 by 1 by 2 m box hull, six tenths as dense as the sea, bow (+x) dipped so the sea comes over its deck.
await Physics.load();
const physics = new Physics(null, { fixedTimestep: 1 / 60 });
const body = physics.addBody(null, {
  position: [0, -0.2, 0],
  rotation: [0, 0, -0.149, 0.989],
  colliders: { shape: 'box', halfExtents: [2, 0.5, 1], mass: 0.6 * 1025 * 8 },
});
const mesh = {
  vertices: [-2, -0.5, -1, 2, -0.5, -1, 2, 0.5, -1, -2, 0.5, -1, -2, -0.5, 1, 2, -0.5, 1, 2, 0.5, 1, -2, 0.5, 1],
  indices: [4, 5, 6, 4, 6, 7, 0, 3, 2, 0, 2, 1, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3, 3, 7, 6, 3, 6, 2, 0, 1, 5, 0, 5, 4],
};
const hull = new HullSolver();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
  .add(new RigidSolver(), { physics })
  .add(hull, {
    hulls: [{ row: body.row, mesh, deck: { bulwark: 0.1, ports: [{ x: [-1.5, 1.5], open: 0.3 }] } }],
    sea: { density: 1025, elevation: () => 0 },
  })
  .couple(['hull', 'rigid'], 'staggered');

// Each frame: advance the world to the frame's tick (or seek it with its snapshots), then draw the accepted deck.
const deck = DeckWater.attach(engine, { look: { transmission: 0.7 } });
for (let tick = 1; tick <= 30; tick++) {
  world.advance(tick);
  const surface = hull.deckSurface(body.row);
  deck.update(surface, { position: body.position, rotation: body.rotation });
  engine.render({ delta: 1 / 60 });
  if (surface) console.log(tick, deckRunoff(surface).length / 7, 'runoff sources');
}
```

Sources: Zhang and Reed, "Green water effect on ship motions and loads via dam breaking model", IWWWFB 39, 2024 (the
physics' sheet); Buchner, *Green Water on Ship-type Offshore Structures*, PhD thesis, TU Delft, 2002; Greco, Faltinsen and
Landrini, "Shipping of water on a two-dimensional structure", J. Fluid Mech. 525, 2005,
[doi 10.1017/S0022112004002691](https://doi.org/10.1017/S0022112004002691) (the bore-like fronts on deck). Not yet: the
spray is not wired to `ShipSplash` here (the ship builder takes `deckRunoff`), and the sheet's velocity is not in the
grid the physics gives, so the whitewater reads the depth only.

## Icebergs and sea ice

`@margoengine/water/ice` floats ice on any Water: a berg at its own waterline, a field of sea ice, and the white water
round them. Bring the meshes (a CC0 berg model, a pancake or floe model); nothing here builds a model.

- `IceMaterial` is a `WgslMaterial` (from `@margoengine/materials`) for glacier ice that holds up close:
  - White bubbly ice with bands of blue clear ice (`blueIce`, `bandScale`). Both colours come from the absorption of
    ice (Warren and Brandt 2008, `iceAbsorption`) and the scattering of its bubbles (Mullen and Warren 1988, `iceAlbedo`).
  - Light seen through it (`subsurface`), tinted by `scatterDepth` metres of clear ice (`iceTransmittance`).
  - Wet and glossy as high as the waves reach (`wetHeight`, `wetDarkening`, `wetRoughness`; Lekner and Dorf 1988).
  - A wave-cut notch along the waterline (`notchDepth`, `notchHeight`), cut into the mesh by its vertex stage, and melt
    scallops on its walls (`scallopSize`, `scallopDepth`) that fade out where they would be under a few pixels.
  - `notch: false` drops the vertex cut (instanced sea ice). `waveErosion(wind, sea temperature, ice cover)` gives
    metres a day of notch (Bigg et al. 1997).
- `iceBuoyancy(mesh, {iceDensity, waterDensity})` measures how a closed mesh floats, exactly over its triangles:
  - the waterline where it displaces its own mass (about 88% under water for glacier ice at 900 kg/m^3 in 1027 kg/m^3
    sea water), the draft and freeboard, and the centres of mass and buoyancy;
  - its resting heel and trim, found until the centre of buoyancy is under the centre of mass;
  - the metacentric heights for roll and pitch (a berg with one below zero rolls over: `stable`), and the heave, roll
    and pitch periods. A box berg rolls over below `capsizeRatio()`, sqrt(6 a (1 - a)) (Weeks and Mellor 1978).
- `Iceberg` floats a mesh on the sea through the `Floater` of `water/ships`, with the periods of its own shape and
  mass. `update(source, dt)` rides a `WaveQuery`, and keeps its `material`'s wet band and notch on the water.
  `matrix()`, `position` and `quaternion()` place the mesh. An unstable shape is drawn upright; capsizing and calving
  stay a Blender bake.
- `SeaIce` lays out pancakes, brash or floes at a concentration with no overlaps, in the WMO's sizes. The field drifts
  in free drift at 2% of the wind turned 25 degrees right (`windFactor`, `turning`; negative for the south), plus a
  current, and wraps round so it stays full. Each piece rides the swell at its freeboard. The swell weakens into the
  field at Doble et al.'s (2015) rate (`attenuation`). The drift is a function of time, so `setTime` draws the field
  that playing there draws. `writeInstances(mesh.instances)` places a unit model (1 m across, 1 m thick, centred) per
  piece.
  `SeaIce` and `Iceberg` have `advanceTime(delta)`, which rides on the water their last `update` gave them, so a film
  seek (`@margoengine/cutscene` `seek`, with the field and the berg in its `extra`) lands them where a played film has
  them.
- `BergFoam` (a Water surface effect, up to 8 bergs) draws a foam ring round each berg's waterline. The ring is wider
  and whiter on the weather side, where the swell breaks. Streaks of foam run past the lee. `sample(x, z)` is its CPU
  twin. `BergSpray` throws spray off the weather face into a particle emitter (a `VFX` fits) while the water climbs it,
  and a burst at each surge.
- `ICE_SETTINGS` in `@margoengine/water/settings` holds 25 live slider rows on the shared shape: the material's look,
  the drift, the foam and the spray. Two rows are null by default and follow the weather. A null `waveHeight` takes the
  Water's wind (0.21 U^2 / g). A null `driftWind` takes the wind of the Water you pass. `ICE_LOOKS` names `calmNight`
  and `gale`. `applyIceSettings({material, seaIce, foam, spray, water}, values)` writes a set of values.

```ts
import {Engine} from 'margoengine/core';
import {createInstancedMesh, createMesh} from 'margoengine/materials';
import {cylinderGeometry, icosahedronGeometry} from 'margoengine/geometry';
import {Water} from 'margoengine/water';
import {WaveQuery} from 'margoengine/water/query';
import {BergFoam, IceMaterial, Iceberg, SeaIce} from 'margoengine/water/ice';
import {ICE_LOOKS, applyIceSettings} from 'margoengine/water/settings';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const sea = Water.attach(engine, {size: [800, 800], segments: 256, wind: {speed: 8}});
// Stand-in shapes; load a real berg and pancake model for a film.
const bergShape = icosahedronGeometry(40, 4);
const ice = new IceMaterial();
const berg = new Iceberg({mesh: bergShape, material: ice});
const bergMesh = createMesh(engine, bergShape, ice);
const foam = BergFoam.attach(engine, {surface: sea, bergs: [berg]});
const field = new SeaIce({kind: 'pancake', centre: [120, 0], size: [100, 100], wind: {speed: 8, direction: [1, 0]}});
const pancakes = createInstancedMesh(engine, cylinderGeometry(0.5, 0.5, 1, 16), new IceMaterial({notch: false}), field.pieces.length);
applyIceSettings({material: ice, foam, seaIce: field, water: sea}, ICE_LOOKS.calmNight);
for (let i = 0; i < 30; i++) {
  engine.render({delta: 1 / 30});
  const water = await WaveQuery.capture(sea);
  berg.update(water, 1 / 30);
  bergMesh.root.setPosition(berg.position);
  bergMesh.root.setQuaternion(berg.quaternion());
  field.update(water, 1 / 30).writeInstances(pancakes.instances);
}
console.log(berg.buoyancy.submergedFraction, berg.buoyancy.draft, berg.buoyancy.stable, foam.sample(-45, 0));
```

`test/ice.test.js` measures the bounds: the absorption is Warren and Brandt's table, and clear ice is blue. A berg
floats with ice / water density of its volume under water, and a box's waterline, draft, freeboard, waterplane,
metacentric heights and periods are the closed forms. A box rolls over just below Weeks and Mellor's ratio and floats
just above it. A lopsided berg rests with its centre of buoyancy under its centre of mass. Sea ice never overlaps, sits
at its freeboard, drifts at 2% turned 25 degrees, seeks to the field it steps to, and rides Doble et al.'s share of the
swell. The GPU check (`test/ice.browser.mjs`, WebGPU and MARGO_COMPAT=1) draws the material bluer with `blueIce`, darker
where wet and narrower at the notch, and the foam whiter on the weather side than abeam.
`examples/test-pages/ice.html` runs a whole night scene: a berg, pancakes, brash and floes, foam and spray.

## Shot splashes

`@margoengine/water/splash` throws up the water where round shot hits the sea. A shot at a grazing angle skips off the
water, throwing a fan of spray at each graze; one that goes in throws a crown of spray, then a column of water when the
air cavity behind it closes, and leaves a drifting mist and a ring of foam on the Water. The spray is drawn by particle
emitters you make (a `VFX` of `@margoengine/vfx` fits); the foam is a Water surface effect.

```ts
import {Engine} from 'margoengine/core';
import {VFX} from 'margoengine/vfx';
import {Water} from 'margoengine/water';
import {SPLASH_EMITTERS, ShotSplash, planSplashes} from 'margoengine/water/splash';
import {SPLASH_LOOKS, applySplashSettings} from 'margoengine/water/settings';

const engine = await Engine.create(document.querySelector('canvas')!, {
  backend: 'webgpu',
  camera: {position: [0, 8, 90], target: [0, 4, 0]},
});
const sea = Water.attach(engine, {size: [400, 400], segments: 256, wind: {speed: 6}});
// A 32-pounder ball coming in at 3 degrees, 1 s in: it skips, then goes in.
const shot = {time: 1, position: [-80, 0, 0] as [number, number, number], velocity: [300, -15.7, 0] as [number, number, number], radius: 0.0783, density: 7200};
const splash = ShotSplash.attach(engine, {
  surface: sea,
  source: [shot],
  particles: (kind) => VFX.attach(engine, {...SPLASH_EMITTERS[kind]}),
});
applySplashSettings(splash, SPLASH_LOOKS.calm);
for (let i = 0; i < 90; i++) engine.render({delta: 1 / 30});
console.log(planSplashes(shot).map((e) => e.kind), splash.active().length, splash.sample(0, 0));
```

- `ShotSplash` options: `particles(kind, slot)` makes each slot's three emitters (`'crown'`, `'column'`, `'mist'`;
  `SPLASH_EMITTERS[kind]` holds settings for a `VFX`); `source` (a `Battery` of `@margoengine/vfx/gunfire`, whose
  `impacts()` it reads every frame, or a list of `{time, position, velocity, radius, density}`); `slots` (6, at most
  32; the oldest is reused); `surface` (the Water that takes the foam; attach it first); `water` (a height source,
  such as a `WaveQuery`: the water between skips, and the wave each splash rises from); `wind` (the air the skips fly
  through; default the wind the weather wrote on the spray); `maxSkips` (8); `look`. `add(impact)` adds one by hand.
- The skip. The water presses on the part of the ball below the surface that moves into it at 1/2 rho (U . n)^2
  (Birkhoff et al. 1944). `birkhoffContact(velocity, radius, density)` integrates that over the wetted cap through the
  contact and says whether the ball comes out, how fast and at what angle; its critical angle is within 4% of Johnson
  and Reid's (1975) 18 degrees / sqrt(sigma) for a ball sigma times as dense as the water (`ricochetAngle`).
  `planSplashes(impact)` lists the skips, each slower than the last, then the entry. Between grazes the ball flies
  through the air (`skipFlight`): gravity and Hoerner's sphere drag (`sphereDragCoefficient`) on its velocity
  relative to the wind, so a skip falls short of its vacuum range and a crosswind moves it by McCoy's lag-time rule.
- The entry. The crown sheet leaves at U sqrt(Cd / 2) (Logvinovich, with May's 1975 cavity drag 0.3), less at a slant;
  its drops rise to the drag-limited height of 2 mm drops (`dragLimitedHeight`, Gunn and Kinzer 1949). The cavity seals
  2.3 sqrt(R / g) after entry (`cavitySeal`, Glasheen and McMahon 1996; Duclaux et al. 2007), halfway down the path the
  ball has run (`entryDepth`; Aristoff and Bush 2009), and the column rises from there as a jet of 5 mm drops.
- On waves. With `water`, each splash rises from the surface height under it at its own time and its crown, column and
  mist carry the surface's velocity (the sheet speed is relative to the water it leaves); the column follows the wave
  frame by frame. `look.waveLift` (1) scales both, 0 for the impact at rest; `surface(position)` gives them.
- The foam is a ring per splash (up to 16), sized by the crown and spreading and fading over `foamLife` seconds.
  `sample(x, z)` is its CPU twin and `rings()` lists them. `active()` lists the splashes being drawn.
- From the physics. For bodies the physics carries (a cannonball, a diver, a launched hull, a breaching whale), pass an
  `EntrySolver` of `@margoengine/physics/entry` as `splashes`: ShotSplash draws its splashes as they fall due, each
  worked out against the local surface and relative to the waves' motion, the cavity as the body actually ran it:
  an `entry`'s crown, a `seal`'s Worthington jet and an `exit`'s lifted water as columns, a `skip`'s fan. The
  splash clock then runs on the world's time (advance both on one film clock). `splashOf(e)` is the conversion.

  ```ts
  import {Engine} from 'margoengine/core';
  import {VFX} from 'margoengine/vfx';
  import {Water} from 'margoengine/water';
  import {SPLASH_EMITTERS, ShotSplash} from 'margoengine/water/splash';

  const engine = await Engine.create(document.querySelector('canvas')!);
  const sea = Water.attach(engine, {size: [200, 200], segments: 256});
  // An EntrySolver's splashes, as its splashes() lists them (here one entry at 0.5 s and its seal at 0.6 s).
  const entry = {kind: 'entry' as const, row: 0, time: 0.5, position: [0, 0, 0] as [number, number, number], velocity: [0, -9, 0] as [number, number, number], speed: 9, sine: 1, radius: 0.0125, crownSpeed: 3.3, crownHeight: 0.4, columnSpeed: 0, columnHeight: 0};
  const solver = {splashes: () => [entry, {...entry, kind: 'seal' as const, time: 0.6, crownSpeed: 0, crownHeight: 0, columnSpeed: 89, columnHeight: 21}]};
  const splash = ShotSplash.attach(engine, {
    surface: sea,
    splashes: solver,
    particles: (kind) => VFX.attach(engine, {...SPLASH_EMITTERS[kind]}),
  });
  for (let i = 0; i < 30; i++) engine.render({delta: 1 / 30});
  console.log(splash.events.map((e) => e.columnSpeed > 0 ? 'column' : 'crown')); // ['crown', 'column']
  ```
- `advanceTime(delta)` moves its clock; each splash is a function of film time, so a cutscene `seek` (with it in
  `extra`) lands where playing lands.
- Sliders: `SPLASH_SETTINGS` in `@margoengine/water/settings` holds the live rows on the shared shape: `crown`,
  `column` and `mist` (particle counts), `height`, `waveLift`, `foamWidth` and `foamLife`, and `wind.x` and `wind.z`, null by
  default to follow the weather. `SPLASH_LOOKS` names `calm`, `gale` and `animatedFeature`; `applySplashSettings(splash,
  values)` writes a set.
- `test/splash.test.js` holds the laws: Johnson and Reid's angle, the drop height, the seal, the cavity path, skips
  then an entry, the column after the seal, the rings, a seek, the quadratic-drag range of a skip, the lag-time rule
  and spray that rides a wave. The GPU check (`test/splash.browser.mjs`, WebGPU and MARGO_COMPAT=1) draws the foam
  white at the entry and nowhere else, spray above the water from real `VFX` emitters, and the same spray higher by
  the height of a raised surface.
- Limits: the foam rings stay where the shot fell (they do not drift on the waves); ricochets off ships are
  `@margoengine/vfx/gunfire`'s (a `Battery`'s `targets`). Sources are in `docs/clean-room.md`.

## Wave subsurface scattering

`@margoengine/water/scatter` makes thin crests glow when the viewer looks toward one of the Water's directional
lights, as sunlight does through a breaking wave. `WaterScatter.attach(engine, { surface })` takes optional `color`
(linear RGB), `strength`, `power` (how tightly the glow gathers around the light) and `distortion` (how much the wave
normal bends it); `set` changes them later. Attach it after `WaterBodies` so each body's level is used. It changes
shading only.

## Film time: seeking waves to a cut

A film rendered scene by scene starts each scene in a fresh process, and the wave clocks add up frame deltas: `Water`'s
Gerstner waves, `FFTOcean`, `WaterFlow` and the `WaterRain` rings. Each has `advanceTime(delta)`, the CPU part of its
frame update (a delta of 0 or less moves nothing), and a `time` getter; its `onPreUpdate` runs the same
`advanceTime`. So `seek` from `@margoengine/cutscene/seek` replays a run's steps and the next frame draws the waves a
run started at 0 draws there, bit for bit (`test/seek.test.js` to 54,000 steps; `test/seek-check.browser.mjs` pixel for
pixel on WebGPU and the WebGL2 compatibility layer). `setTime(seconds)` on `Water`, `FFTOcean`, `WaterFlow` and
`WaterRain` still sets one clock outright.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {WaterRain} from 'margoengine/water/rain';
import {seek} from 'margoengine/cutscene/seek';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const water = Water.attach(engine, {size: [40, 40], segments: 128, waves: [{direction: [1, 0.3], amplitude: 0.25, wavelength: 7}]});
const rain = WaterRain.attach(engine, {surface: water, rain: 0.8});
// This scene starts 95 s into the film: the swell and the rings are where a run from 0 had them.
await seek(engine, 95, {fps: 30});
engine.render({delta: 1 / 30});
console.log(water.time, rain.time);
```

- Changed 2026-11-16: `Water`'s wave clock moves in its frame update, not in its draw pass. Hidden water (not drawn
  for a while) now keeps time instead of standing still, and two views drawing it in one frame move it once instead of
  twice.
- FFT foam replays its own ticks from the wave spectrum. After a long cut, run `await ocean.settle()` before drawing.
  `Ripples`, rain splashes into a `Ripples` field and coastal flow still keep their separate history.
- Several cuts in one process: `resetTime()` puts each water clock back as a fresh one with the same options has it
  (`resetClocks` from `@margoengine/cutscene/seek` calls it on every clock), so a later `seek` gives what a fresh world
  seeked there gives. `Water` drops each view's foam history, its coastal flow and spray (the next frame builds them
  again), `FFTOcean` starts its foam again, `WaterRain` owes no splash, `ShipWakes` forget each ship's trail and pose,
  `ShotSplash` plans the source's impacts again (ones added by hand are dropped), and `Floater`, `Iceberg` and `SeaIce`
  go back where they were built, at rest, until the next `update` gives them water. `Flood` goes back to tick 0 with
  the inputs it had there (walls, breaches, sources, tsunamis, wave makers, wind and rain set later are dropped), puts
  the Water's sea level back and starts a fresh solver at the next frame. Evidence: `test/reset-time.test.js` (state of
  a reset clock equals a fresh one's, before and after a seek, for all of them).

### On a film clock: `clock`

Give `Water` a film clock (`FilmClock` of `@margoengine/math/clock`) as `clock` and its time is the clock's: the wave
clock reads `clock.time`, and the coastal or river flow and its spray step in fixed ticks of 60 * 2^k Hz (240 for the
coast's three substeps a frame, 480 for a river's eight), as many as the clock owes since the last frame. Each tick's
wave time and step are worked out on the CPU in doubles and reach the GPU once, in a ring of frame-uniform slices copied
in before the tick's flow and spray passes. So the same beach drawn at 24, 30, 60 or 5 fps holds the same flow and spray,
every byte, at the times those rates share; a slow frame loses no time; and a seek is setting the clock. A frame runs at
most `WATER_FLOW_TICKS_PER_FRAME` (480) ticks; `await water.settle()` runs the rest at once (after a jump ahead). Setting
the clock back starts the flow again and replays it to the earlier time. The flow's first set-up (the surf's spin-up)
runs at its first tick's time, whatever frame builds it. `test/film-clock.browser.mjs` checks all of it on WebGPU and
the WebGL2 layer, and that without a clock 24 and 60 fps flow differently. A flood on the bridge (`@margoengine/water/flood`)
keeps its own film clock. A `Ripples` field on a Water with a clock steps on the same clock, at the dyadic rate its stability limit needs
(60 * 2^k Hz up to 7,680, then whole substeps a tick), and a drop or wake queued with `disturb` or `wake` falls due at the
clock's tick when it is queued, so it is born at the same instant at any frame rate; setting the clock back clears the
field and replays it.

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {FilmClock} from 'margoengine/math/clock';
const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const heightmap = engine.gpu!.createTexture({size: [64, 64], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
const heights = new Float32Array(64 * 64).map((_, i) => -3 + ((i % 64) / 63) * 4.5); // a beach rising to +x
engine.gpu!.queue.writeTexture({texture: heightmap}, heights, {bytesPerRow: 256}, [64, 64]);
const clock = new FilmClock({fps: 24});
const water = Water.attach(engine, {size: [64, 64], segments: 64, spray: true, terrain: {heightmap: () => heightmap, origin: [-32, -32], size: [64, 64]}, clock});
clock.frame = 72; // the shot's first frame is 3 s in
engine.render({delta: 1 / 24});
await water.settle(); // the 720 ticks of 3 s, all of them
console.log(water.time); // 3
```

## Rain ripples

`@margoengine/water/rain` puts rain drop rings on a `Water`. `WaterRain.attach(engine, { surface, weather })` follows a
`WeatherMachine`'s `state.rain` (or any object with a numeric `rain`); without a weather, `rain` sets the intensity.
`cell`, `lifetime` and `strength` shape the rings, which fade out with distance. With `splashes: { field }` heavier
drops also fall into a `Ripples` field around the camera, so the simulated surface moves too. It composes with
`WaterFlow` in either attach order.

### Display a simulated pack

Pass a live `floeSource` to `SeaIce` to display the simulated floes. Call `update` after advancing or
restoring the physics world. The surface still supplies heave and tilt, while each floe supplies its
world XZ position, yaw, diameter and volume-equivalent thickness. Use the same origin cell for both.

```ts
import { PackIceSolver } from '@margoengine/physics/pack-ice';
import { PhysicsWorld } from '@margoengine/physics/world';
import { SeaIce } from '@margoengine/water/ice';

const pack = await PackIceSolver.load();
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(pack, {
  floes: [{ position: [0, 0], velocity: [0.25, 0], radius: 1, thickness: 0.1 }],
});
const view = new SeaIce({ kind: 'floe', size: [40, 40], floeSource: pack });
world.advance(1);
view.update({ sample: () => ({ height: 0 }) }, 1 / 60);
console.log(view.matrices[12]);
```

## Interactive ripples (`@margoengine/water/ripples`)

`Ripples` is a GPU height field over a `Water` (the linear wave equation on a five-point stencil): drops (`disturb`),
swept wakes (`wake`), the pointer (`disturbRay`), moving bodies (`trackBody`), reflecting obstacles (`setObstacles`)
and an absorbing strip at its edge. Ripples spread at `speed`, reflect off walls and fade by `damping`. With
`cpu: true` a CPU copy steps beside the GPU's, so a body floats on the ripples in the frame they are made
(`sample`, `seaSurface`), and `snapshot` / `restore` replay the field. It runs on WebGPU and the WebGL2 compatibility
layer.

Quick start (7 lines): a pond with a post, a drop, and a body riding the ripples.

```ts
import { Engine } from '@margoengine/core';
import { Water } from '@margoengine/water';
import { Ripples } from '@margoengine/water/ripples';
const engine = await Engine.create(document.querySelector('canvas')!);
const water = Water.attach(engine, { size: [32, 32], segments: 128, waves: [{ direction: [1, 0], amplitude: 0, wavelength: 10 }] });
const ripples = Ripples.attach(engine, { surface: water, size: 32, followCamera: false, cpu: true, obstacles: [{ kind: 'cylinder', center: [4, 0], radius: 1.5 }] });
ripples.disturb(0, 0, 1.5, -0.2); engine.render({ delta: 1 / 60 }); console.log(ripples.sampleHeight(0, 0));
```

- **Two tiers, and which to use:** `Ripples` is the fast tier and the default: one wave speed for every wavelength, on
  the GPU, for ponds, puddles, pools and anything a pointer or a body pokes. The fine tier is `WakeSolver`
  (`@margoengine/physics/sea`) drawn by `WaterWake` (`@margoengine/water/wake`, above): every wavelength at its own
  speed (omega^2 = g k tanh(k D), with capillary waves, a current, a sloping bed and finite walls), for hull wakes,
  harbours and anything measured. They are one model at one end: with `speed: Math.sqrt(9.81 * depth)` the fast tier
  is the fine tier's shallow-water limit, running sqrt(k D / tanh(k D)) of its frequency, so 1.6 % fast at a
  wavelength of 20 depths and 78 % fast at 2 depths (`test/ripple-field.test.js` times both). Use the fast tier while
  the waves that matter are longer than about 20 depths or the look is all that matters; use the fine tier for deep
  water, a Kelvin wake or a number someone will check. The default `speed` of 3 m/s is 0.92 m of water.
- **Options and defaults:** `surface` (the `Water`, required), `size` (square width, 1 to 10,000 m, default 64),
  `resolution` (grid side, a whole number 16 to 512, default 128), `speed` (0.01 to 100 m/s, default 3), `damping`
  (velocity decay, 0 to 100 /s, default 0.6), `followCamera` (scroll with the camera in whole cells, default true),
  `obstacles` (up to `MAX_RIPPLE_OBSTACLES` = 32, default none), `cpu` (the CPU copy, default false).
- **Obstacles (`setObstacles`):** `{kind: 'sphere', center, radius}`, `{kind: 'cylinder', center, radius, minY?, maxY?}`,
  `{kind: 'box', center, halfExtents, rotation?}` and `{kind: 'wall', from, to, thickness?}`, cut at the Water's
  `seaLevel`. A solid cell stays at rest and its fluid neighbours read their own height in its place (dh/dn = 0), so
  waves reflect and nothing crosses a wall. `isObstacle(x, z)` answers the same test on the CPU.
- **Bodies and the pointer:** `trackBody(body, {radius, strength, halfHeight, splashStrength, minSpeed, obstacle})` takes
  anything with a `position` (`[x, y, z]` or `{x, y, z}`: a physics body, a mesh): it splashes as it crosses the surface
  and leaves a swept wake as it moves; `obstacle: true` also reflects waves off it. `disturbRay(origin, direction,
  radius?, strength?)` drops a ripple where a ray (a click) meets the water and returns the point, or `null`.
- **Bodies that push water aside (`volume`):** `trackBody(body, {radius, volume: () => loads.bodyLoad(i).submerged})`
  makes ripples by the water the body displaces instead of by its speed: each update a ring from `radius` (its
  waterline half width) out to twice that takes back the volume it held where the body was and gives the volume it
  holds now where it is, so the field gains exactly the change in the body's submerged volume (sinking in raises a ring,
  moving along pushes a bow wave and leaves a trough). The body is then a wall (`obstacle`) to the ripples by default,
  so its own ring reflects off it instead of focusing back under it, and the ripples under its footprint read still.
  `displace(x, z, radius, volume)` (also on `RippleField`) lays one such ring; `RippleField.volume()` is the water the
  field holds. The field is a height field: it carries no horizontal momentum, so water volume is what the coupling
  conserves (`packages/water/test/ripple-displace.test.js`).
- **Queries (`cpu: true`):** `sample(x, z)` is the surface drawn there this frame, `{height, normal, velocity}` (the
  Water's `sample` plus the ripples); `sampleRipples(x, z)` the ripples alone; `snapshot()`, `restore(snapshot)` and
  `stateHash()` save, put back (on the CPU and the GPU) and compare the field. Without `cpu` they throw a MargoError
  `state`. `readFrame({signal})` still reads the GPU's field back, asynchronously.
- **Floating bodies:** `seaSurface(ripples)` from `@margoengine/water/sea-state` is the surface as the physics
  framework's sea, for `LoadSolver` (`@margoengine/physics/loads`, SEA-12): see "Float a body on the drawn water" below.
- **Without a GPU:** `RippleField` is the same field on the CPU alone (a server, a test, a replay): `advance(seconds)`,
  `disturb`, `wake`, `setObstacles`, `sample`, `snapshot`, `restore` and `stateHash`, with the same arithmetic.
- **Debug view (`setDebug`):** `setDebug({mode: 'height' | 'velocity' | 'obstacles', bounds: true})` shades the water by
  the ripple height or vertical velocity, hatches the obstacles, and outlines the grid and its 8-cell absorbing strip;
  `setDebug(false)` turns it off.
- Bad input is a MargoError `unsupported` linking to [errors#ripples](https://margoengine.com/errors#ripples). Live demo:
  [examples/water-ripples.html](../../examples/water-ripples.html).

```ts
import { RippleField } from '@margoengine/water/ripples';
const field = new RippleField({ size: 32, resolution: 64, speed: 2, obstacles: [{ kind: 'wall', from: [0, -16], to: [0, 16] }] });
field.disturb(-4, 0, 1.5, 0.2).advance(1);
const saved = field.snapshot();
field.advance(1);
console.log(field.stateHash() === new RippleField({ size: 32, resolution: 64, speed: 2, obstacles: field.obstacles }).restore(saved).advance(1).stateHash()); // true
```

## Height queries and live wind (`Water.sample`, `FFTOcean.sample`, `FFTOcean.setWind`)

Both surfaces answer a height query on the CPU, at once, with no GPU readback, so things can float on what is drawn:

- **`water.sample(x, z, time?)`** (and `sampleHeight`) gives `{height, normal, velocity, time}` of a `Water` at world
  `(x, z)` and wave-clock `time` (default `water.time`): the swell trains (also after `setWind`), `options.sea` and the
  `setFarField` profile, the same sums as the vertex shader. The horizontal Gerstner shift is inverted, so the answer is
  the surface above `(x, z)`, as `WaveQuery` reads it from the GPU.
- **`ocean.sample(x, z, time?)`** (and `sampleHeight`) gives `{height, displacement, normal, velocity, jacobian, foam,
  time}` of an `FFTOcean`: the CPU rebuilds the GPU's spectrum (same seed, same hash) and runs the inverse FFTs once per
  new time, so many queries at one time share one grid. `foam` is the instant Jacobian mask, not the GPU's history.
- **`ocean.setWind(speed | {speed, fetch?, direction?})`** re-tunes the spectrum live (wind 0.1 to 100 m/s, fetch 1 m to
  10,000 km); omitted fields keep their values, no buffer is made and the foam history stays. `wind` reads it back.
  `setChoppiness(0..5)`, `setFoamThreshold(0..1)` and `setColor([r, g, b])` change the look live.
- **Debug view:** `ocean.setDebug({mode: 'normals' | 'foam' | 'jacobian' | 'wireframe', wireframe, lodRings,
  samplePoints})` shades the surface by its normals, foam or folding Jacobian (magenta folded, red to amber compressed),
  draws the draw grid's triangles, a ring per cascade patch, and markers at up to 16 query points; `setDebug(false)`
  turns it off.

Bad input is a MargoError `unsupported` linking to [errors#ocean](https://margoengine.com/errors#ocean). Live demo:
[examples/ocean.html](../../examples/ocean.html).

Quick start (6 lines): an FFT ocean, a wind change and a height query.

```ts
import { Engine } from '@margoengine/core';
import { FFTOcean } from '@margoengine/water/fft';
const engine = await Engine.create(document.querySelector('canvas')!);
const ocean = FFTOcean.attach(engine, { windSpeed: 10, choppiness: 1 });
ocean.setWind({ speed: 18, direction: [0, 1] }).setDebug({ mode: 'jacobian', samplePoints: [[0, 0]] });
engine.render({ delta: 1 / 60 }); console.log(ocean.sample(0, 0).height);
```

### Float a body on the drawn water

`seaSurface(source, {density = 1025, temperature = 288.15})` (`@margoengine/water/sea-state`) turns a `Water`, an
`FFTOcean` or a `Ripples` with `cpu: true` into the physics framework's `SeaSurface`, so `LoadSolver` (SEA-12) floats
rigid bodies on what the camera sees. Heights are world Y; the surface is the source's as it stands (its own clock),
and the water's velocity under it is the surface's own. It runs in Node too, as the CPU query needs no GPU:

```ts
import { Physics } from '@margoengine/physics';
import { LoadSolver } from '@margoengine/physics/loads';
import { PhysicsWorld, RigidSolver } from '@margoengine/physics/world';
import { FFTOcean } from '@margoengine/water/fft';
import { seaSurface } from '@margoengine/water/sea-state';
await Physics.load(); const physics = new Physics(null, { fixedTimestep: 1 / 60 });
const ball = physics.addBody(null, { position: [0, -0.5, 0], colliders: { shape: 'sphere', radius: 0.3, mass: 50 } });
const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics });
world.add(new LoadSolver(), { sea: seaSurface(new FFTOcean({ resolution: 32 })), bodies: [{ row: ball.row, shape: { sphere: 0.3 } }] });
world.advance(30); console.log(ball.linearVelocity[1] > 0); physics[Symbol.dispose](); // true: the sea lifts it
```

## Lamps in deep water: `@margoengine/water/lamps`, `/turbid-volume`, `/marine-snow`

Below about 100 m no daylight reaches a lake bed: the only light is lamps in the water, the way a survey camera sees a
wreck. `LampWater` is an HDR PostStack stage for that. Each pixel's surface is carried back through the water
(exp(-c R) per channel, and the lamp-to-surface path too), the lamps' light single-scattered along the view ray is
added (the backscatter veil, McGlamery 1980 and Jaffe 1990), a `TurbidVolume` adds a sediment plume's absorption and
lamp-lit scattering, and `MarineSnow` flakes catch the beams. With no lamps the frame is black. The water is measured
data with Pope and Fry 1997 pure water absorption, Morel 1974 water scattering and a Fournier-Forand particle phase
function solved for the measured backscatter fraction (Mobley, Sundman and Boss 2002). `lakeSuperiorOffshore`, the
default, is offshore deep water: Hawley 2000 measured about 0.45 per metre at 660 nm through 75 m of water 91 m deep, so
its particles and CDOM attenuate about 0.11 per metre at 441 nm, the clear end of Mouw et al. 2017 (total 0.31, 0.11
and 0.11 per metre at 610, 550 and 465 nm). `lakeSuperior` is the lake-wide mid-depth mean of Mouw et al. 2017, river
plumes included (0.65, 0.51 and 0.62 per metre): through it the lit water beside a hull 8 m away is five times brighter than the hull.
Light the surfaces with the same lamps through `@margoengine/clustered` (`lampLights`).

Lamp intensity is in the scene's own units and scales the surfaces and the veil alike, so it does not decide what the
camera sees: the water and where the lamps sit do. `meterExposure` sets a stated exposure keyed to the subject (a grey
card `distance` metres ahead, lit by the lamps through the water, brought to mid grey), the same for every frame of a
shot. `lampRig` spreads two lamps 2 m apart by default, the width of the CURV-III frame that filmed the Edmund
Fitzgerald in 1976; wider lamps light less of the water in front of the lens (Jaffe 1990): over open water the mean veil
falls from 0.91 to 0.71, 0.36 and 0.21 (lamps 0.5, 1, 2 and 3 m apart, `lamps.browser.mjs`).

```ts
import { EngineKernel } from '@margoengine/core';
import { Clustered } from '@margoengine/clustered';
import { PostStack } from '@margoengine/post/stack';
import { LampWater, lampLights, lampRig, meterExposure } from '@margoengine/water/lamps';
import { TurbidVolume } from '@margoengine/water/turbid-volume';
import { MarineSnow } from '@margoengine/water/marine-snow';

const canvas = document.querySelector('canvas')!;
const engine = await EngineKernel.create(canvas, { camera: { position: [0, -158, 0], target: [0, -160, -10] } });
engine.lighting.radiance.fill(0); // no daylight at 161 m
engine.lighting.ambient.fill(0);
const lamps = lampRig([0, -158, 0], [0, -0.2, -1]);
Clustered.attach(engine).setLights(lampLights(lamps));
const plume = new TurbidVolume({ min: [-8, -162, -16], max: [8, -156, -4], cells: [32, 12, 24] });
const exposure = meterExposure(lamps, [0, -158, 0], [0, -0.2, -1], { distance: 8 });
const water = new LampWater({ lamps, exposure, volume: plume, snow: new MarineSnow() });
PostStack.attach(engine, [water]);
// Each frame: plume.set(tracers.concentration(min, max, cells).mass); water.options.time = filmTime;
engine.render({ delta: 0 });
```

| Option | Default | Meaning |
| --- | --- | --- |
| `lamps` | none | Up to 16 `{ position, direction, intensity, color, cone: [inner, outer] degrees }`; intensity is W/sr in the scene's units. |
| `water` | `lakeSuperiorOffshore` | `{ absorption, waterScattering, particleScattering, backscatterFraction }` per metre, linear RGB (610, 550, 465 nm). |
| `exposure` | 1 | Linear gain on the whole in-water image; set it from `meterExposure(lamps, position, forward, { distance, albedo, key, water, veil })` (defaults 8 m, 0.18, 0.18, offshore, false). |
| `steps` | 24 | Equiangular samples per lamp per pixel (Kulla and Fajardo 2012); 64 is within 0.1% of the integral, 24 within 0.6%. |
| `maxDistance` | 200 | Path for pixels with no surface, m. |
| `ambient` | `[0, 0, 0]` | Ambient radiance in the water; 0 is true darkness. |
| `lampPath` | true | Attenuate over the lamp-to-surface path as well (exact for one lamp, irradiance-weighted for several). |
| `volume`, `volumeSteps`, `shadowSteps` | none, 48, 6 | A TurbidVolume, its march samples and the plume's own shadow samples toward each lamp. |
| `snow`, `time` | none, 0 | MarineSnow and the film time it is a pure function of (a seek equals a replay). |
| `jitter` | true | Interleaved gradient noise on the plume march start. |

`TurbidVolume` holds concentration in kg/m^3 over a box (x fastest), mass-specific absorption and scattering (Babin et
al. 2003 defaults: about 0.04 m^2/g absorption at 443 nm and 0.5 m^2/g scattering at 555 nm), and samples it
trilinearly; a full column's optical depth equals the coefficient times the tracer column exactly. `MarineSnow` takes
size classes (diameter, number per m^3, sinking m/day; Alldredge and Silver 1988), a current, albedo and sway.

Not modelled: forward-scatter blur of the direct image (Jaffe's third term), multiple scattering (it matters past a few
attenuation lengths), the plume's shadow on clear water behind it and on surfaces, and lamp-lit snow inside the plume.

## Flooded compartments: `@margoengine/water/compartment-water`

`CompartmentWater` draws the water standing in a hull's flooded compartments. Each compartment's free surface is level
at the height the flooding solver accepts (`Flooding.levelOf(i, volume)` of `@margoengine/physics/seakeeping`), cut to
the compartment's own outline by a stencil cap (`@margoengine/materials/clip-caps`): the compartment's closed mesh,
cut by the plane y = level, is capped with water, so any hold shape shows its true outline with no triangulation and
the surface follows the hull's heel. With `sections` (the cut-away planes the hull's steel caps use) the surface is
clipped to the kept side and the water's face on each section plane is drawn too, so a flooded hold seen through a
cutaway reads as a body of water. `compartmentLevel(mesh, pose, volume, permeability)` gives the level from a volume
alone (`HullSolver.floodedCompartments(row)[i].waterVolume`) by bisection on the mesh's exact volume below a height;
it agrees with the solver's table level to a millimetre under heel.

| Option | Default | Meaning |
| --- | --- | --- |
| `hull` | required | The hull's node; the compartment meshes are in its frame |
| `compartments` | required | Each compartment's closed mesh `{vertices, indices}`, wound outward (the physics `Compartment.mesh`) |
| `sections` | none | Up to 6 world cut-away planes `[a, b, c, d]`, keeping `a x + b y + c z + d >= 0` |
| `look` | `#1f4e50`, roughness 0.06, metalness 0 | The water's `MaterialOptions` |
| `caps` | its own `ClipCaps` | Share the hull's steel `ClipCaps` |

```ts
import {Engine} from 'margoengine/core';
import {Material, createMesh} from 'margoengine/materials';
import {boxGeometry} from 'margoengine/geometry';
import {CompartmentWater, compartmentLevel} from 'margoengine/water/compartment-water';
const canvas = document.body.appendChild(document.createElement('canvas'));
const engine = await Engine.create(canvas, {camera: {position: [4, 3, 5], target: [0, 0, 0]}});
const hull = createMesh(engine, boxGeometry(4, 2, 2), new Material({color: '#6d2a20', clippingPlanes: [[0, 0, -1, 0]]}));
const hold = {
  vertices: [-2, -1, -1, 2, -1, -1, 2, 1, -1, -2, 1, -1, -2, -1, 1, 2, -1, 1, 2, 1, 1, -2, 1, 1],
  indices: [0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5],
};
using water = CompartmentWater.attach(engine, {hull: hull.root, compartments: [hold], sections: [[0, 0, -1, 0]]});
const pose = {position: [0, 0, 0], rotation: [Math.sin(0.15), 0, 0, Math.cos(0.15)]}; // heeled 17 degrees
water.setLevels([compartmentLevel(hold, pose, 4.5)]); // or the solver's levelOf(i, volume) each frame
hull.root.setQuaternion(pose.rotation);
```

The stencil count is exact while the camera is above the free surface and on the cut-away side, the usual cutaway
view; a camera inside the flooded volume sees the parity flip. The surface is flat (no sloshing waves: the solver's
level is a hydrostatic one) and drawn with the scene's material shading, not Water's surface shader. Checked in
`test/compartment-water.test.js`: the upright level is volume over floor area; under 20 degrees of heel and 5 of trim
the drawn level equals `Flooding.levelOf` within 1 mm and a level handed from the solver is the plane drawn. Sources:
T. McReynolds and D. Blythe, Advanced Graphics Programming Using OpenGL, 2005 (stencil capping); the divergence
theorem with the field (0, y - h, 0), zero on the cap, for the volume below a height.

## Rogue seas on Water: `@margoengine/water/rogue-sea`

Water's `sea` option draws linear waves; a `NonlinearSea` (`@margoengine/physics/rogue`) is second order with placed
rogue crests, higher and sharper than any sum of linear rows. `RogueSea.attach(engine, {surface, sea, cells})` draws it
on Water's terrain grid: every frame each cell centre takes the sea's own `elevation(x, z, t)` at Water's wave clock
(or `time`), through `ShallowWaterSurface`, over a flat bed `depth` below still water with no current. A drawn texel
is the sea's height to float32 precision, so the crest on screen is the crest the hull solver meets.

| Option | Default | Meaning |
| --- | --- | --- |
| `surface` | required | Flowing Water with `terrain`; the grid is its origin and size |
| `sea` | required | A `NonlinearSea`, or anything with `elevation(x, z, t)` |
| `cells` | required | `[columns, rows]`, the terrain heightmap's dimensions |
| `depth` | the sea's finite depth, else 50 m | Still-water depth under the drawn surface |
| `time` | `water.time` | The sea's time for a frame, seconds |
| `offset` | [0, 0] | Added to each cell's XZ before sampling the sea |

```ts
import {Engine} from 'margoengine/core';
import {Water} from 'margoengine/water';
import {RogueSea} from 'margoengine/water/rogue-sea';
import {NonlinearSea} from 'margoengine/physics/rogue';
import {jonswap} from 'margoengine/physics/waves';
const canvas = document.body.appendChild(document.createElement('canvas'));
const engine = await Engine.create(canvas, {backend: 'webgpu', camera: {position: [30, 12, 40], target: [0, 0, 0]}});
const cells: [number, number] = [129, 129];
const heights = engine.gpu!.createTexture({size: cells, format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
engine.gpu!.queue.writeTexture({texture: heights}, new Float32Array(cells[0] * cells[1]).fill(-40), {bytesPerRow: cells[0] * 4}, cells);
const water = Water.attach(engine, {size: [200, 200], terrain: {heightmap: () => heights, origin: [-100, -100], size: [200, 200]}});
const frequencies = Float64Array.from({length: 21}, (_, i) => 0.06 + 0.01 * i);
const directions = Float64Array.from({length: 24}, (_, i) => -Math.PI + (i * Math.PI) / 12);
const spectrum = jonswap({height: 7, period: 11, direction: 0.4, peakedness: 3.3},
  {frequencies, directions, energy: new Float64Array(21 * 24), depth: 40, density: 1000}, 9.81);
// A 12 m crest at the origin 20 s in: the large seas the Anderson reported.
const sea = new NonlinearSea({spectrum, components: 24, seed: 11, rogues: [{position: [0, 0], time: 20, crest: 12}]});
using rogue = RogueSea.attach(engine, {surface: water, sea, cells, depth: 40});
```

Its cost is the sea's: each frame samples every cell (a `NonlinearSea` point costs the square of its components), so
keep the grid to the region the camera sees near and leave the far sea to Water's own `sea`, which does not join the
grid's edge seamlessly. Checked in `test/rogue-sea.test.js` (the crest cell at four times, the rogue above 1.25 Hs, the
float32 texel within 4e-6 m of the sea) and on the GPU by `test/rogue-film.browser.mjs`, whose film draws its focused
sea through `RogueSea`. Sources: J. F. Dalzell 1999 (Applied Ocean Research 21) and P. S. Tromans, A. R. Anaturk and P.
Hagemeijer 1991 (ISOPE) as `NonlinearSea` cites them; F. Fedele et al., Sci. Rep. 6, 27715, 2016,
https://doi.org/10.1038/srep27715; S. Haver, Rogue Waves 2004 (Draupner); USCG Marine Board report 1977 and NTSB
MAR-78/03 (the Anderson's reported seas).
