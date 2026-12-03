# @margoengine/creative

Import `margoengine/creative` from the `margoengine` package, or `@margoengine/creative` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

WebGPU grass, a planet renderer, a leaf/weather particle preset, toon shading, HDR targets and a grading post effect (fog, god rays, focus blur, ACES, grain) for Margo Engine.

Each capability has one implementation: `GPUParticles` is a preset over `@margoengine/vfx`, bloom is `Bloom` from `@margoengine/post/bloom`, and sky backdrops are `Sky` from `@margoengine/sky`.

For grass on terrain, use the [scatter heightmap and density-map example](../scatter/README.md#density-maps-a-grid-that-follows-the-camera-and-stored-tiles).
Scatter also provides [interaction and trampling](../scatter/README.md#interaction-and-trampling-margoenginescatterinteract)
and [streamed grass chunks with three LOD meshes](../scatter/README.md#tile-input-storage).

Package name: `@margoengine/creative`, version `1.0.0`. Build from source or install a local tarball until the renamed package is published.

```sh
npm install @margoengine/core@1.0.0 @margoengine/creative@1.0.0
```

```ts
import { Engine } from 'margoengine/core';
import { GPUParticles } from 'margoengine/creative/particles';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, { backend: 'webgpu' });
GPUParticles.attach(engine, { count: 5000, sort: true, curl: 0.2 });
engine.start();
```

Call `engine.dispose()` on teardown. Creative rendering requires supported WebGPU hardware on HTTPS or localhost.

Use a feature subpath for a static import or an on-demand `import()`:

| Subpath | Feature |
| --- | --- |
| `@margoengine/creative/particles` | `GPUParticles` (a `@margoengine/vfx` preset) and particle option types |
| `@margoengine/creative/targets` | `HDRRenderTarget`, `TextureRenderTarget` |
| `@margoengine/creative/toon` | `ToonShading` and toon option types |
| `@margoengine/creative/paint` | `Painterly`: Kuwahara, watercolour wash and sketch, in an LDR PostStack |
| `@margoengine/creative/post` | `PostProcessing` (fog, god rays, focus blur, grading, grain) and its option types |
| `@margoengine/creative/grass` | `GrassField` and grass option types |
| `@margoengine/creative/planet` | `Planet` and planet option types |

```ts
const {Planet} = await import('margoengine/creative/planet'); // loaded only when this line runs
```

`GPUParticles({count, gravity, wind, size, curl, obstacles, sort, texture})` keeps `count` particles drifting
inside a 6 m cube centred on the origin, re-entering on the opposite face. It is a `VFX` from `@margoengine/vfx/base`
(`instanceof VFX` of that entry, with the obstacles, wrap, sort and texture features only; plugin name `gpu-particles`): `wind` is added to `gravity`, `curl` is VFX `turbulence`, and
`size` is the sprite half-width. Use `VFX` directly for emitters, lifetimes, bursts or up to 1,000,000 particles.

`PostProcessing` grades the HDR scene: exponential height fog, screen-space god rays, a depth-of-field focus
blur, exposure/contrast/saturation/gain/lift (contrast is a power about 18% grey, so it deepens shadows without
clipping them to black; contrast 0 is flat 18% grey, black included), the PBR Neutral display transform and grain. It has no bloom and no sky backdrop; passing
`bloom`, `threshold` or `atmosphere.sky`/`scattering`/`anisotropy` throws with the replacement. Alone it owns
scene capture. For bloom, or to combine it with SSAO, DOF or FXAA, add it to a `PostStack` from
`@margoengine/post/stack` as the display effect: `PostStack.attach(engine, [new SSAO(), new Bloom({strength:
0.3}), new PostProcessing({atmosphere: {density: 0.02}}), new FXAA()])`. In a stack its `target` is undefined.
The grain clock (`post.time`) moves in the frame update (`post.advanceTime(delta)`), once a frame however many views
draw (before 2026-11-16 the capture pass moved it, which a seek does not run), so `seek` from `@margoengine/cutscene/seek` starts a film scene on
the grain a continuous run shows; a PostProcessing no frame update reaches moves it per draw.
For a sky behind the fog, attach `Sky` from `@margoengine/sky`.

`PostProcessing` and `Painterly` detach from their owning scene on disposal,
including stack members. Device restoration keeps their registrations. For a
secondary scene, attach the stack with `scene.use()`:

```ts
import {Engine} from 'margoengine/core';
import {PostStack} from 'margoengine/post/stack';
import {PostProcessing} from 'margoengine/creative/post';
import {Painterly} from 'margoengine/creative/paint';
const engine = await Engine.create(document.querySelector('canvas')!, {backend:'webgpu'});
const product = engine.createScene('product');
const stack = new PostStack([new PostProcessing(), new Painterly()]);
product.use(stack);
stack.dispose();
engine.dispose();
```

Each subpath loads that feature and its dependencies. Existing named imports from `@margoengine/creative` remain available and can be tree-shaken by a bundler. `await import('@margoengine/creative')` loads the complete pack namespace; use a subpath when loading one feature independently. The stage's `addParticles` and `addEffects` (`@margoengine/stage/particles`, `/effects`) load only `/particles` and `/post`.

Attach a grass field directly to an existing Stage, without extending the facade:

```ts
import {createStage} from 'margoengine';
import {GrassField} from 'margoengine/creative/grass';

const stage = await createStage('#viewport', {backend: 'webgpu'});
const meadow = GrassField.attach(stage.engine, {
  blades: 100_000, area: [50, 50], bladeHeight: 1.2, windSpeed: 1.2, spores: true,
});
meadow.windStrength = 0.6;
// Remove this field early, or let stage.dispose() release it with the scene.
meadow.dispose();
```

`GrassField.attach(engine, options)` takes any core engine (`new GrassField({engine}, options)` is the older form). It advances `windTime` by the frame delta, supports multiple fields, and rebuilds GPU resources after device restoration. Do not add a second time increment in `onTick`. All roots lie on Y=0 in a rectangle centered on the origin.

`meadow.dispose()` (and its deprecated alias `meadow.destroy()`) is an idempotent teardown: remove the field's compute, grass and optional spore passes before destroying its GPU buffers. The field registers no tick listeners. Both indirect instance counters are cleared with `encoder.clearBuffer()` before each culling dispatch; the compute pass ends before the separate render passes read the compacted lists and indirect arguments.

| Option | Default | Meaning |
| --- | --- | --- |
| `blades` | `100_000` | Positive integer, bounded by device storage and dispatch limits |
| `area` | `[50, 50]` | Positive X/Z dimensions, up to 100,000 world units |
| `bladeHeight` | `1.2` | Positive blade height, up to 100; instances vary from 0.7× to 1.25× |
| `windSpeed` | `1.2` | Noise scrolling and spore drift speed, 0-100; mutable on the field |
| `windStrength` | `0.45` | Bend strength, 0-2; mutable on the field |
| `windDirection` | `[1, 0.35]` | Nonzero X/Z direction, normalized at creation; mutable on the field (assign any nonzero pair) |
| `drawDistance` | `100` | Positive distance cutoff, up to 100,000 world units |
| `spores` | `false` | Draw 240 drifting white dandelion particles |

The compute pass culls conservative blade bounds against all six camera planes and distance, then compacts two GPU instance lists. Indirect draws use seven-vertex near blades and three-vertex far blades, with stable density thinning beyond 70% of draw distance. The three near segments preserve their lengths during wind bending. Curved normals, root-to-tip color, wrap lighting and backlight transmission use the engine's existing lighting. Grass writes Reversed-Z depth; spores blend additively without writing depth. Both canvas and HDR/post-processing targets are supported.

Instance data, uniforms, bind groups and pass descriptors are allocated at creation. The initial pipeline variant is built during setup; additional supported target variants are cached on first use. Stable frames reuse these resources. There is no production CPU visibility readback. Frame rate depends on hardware, resolution and visible density; 60 FPS is a target, not a guarantee. Grass is not a core mesh and does not participate in mesh picking, Stage fitting, section clipping or shadows.

Run `npx vite --host 127.0.0.1` from the repository root and open `/examples/windy-meadow.html` for wind, density and seed controls, the optional Sky package's daylight/moonlight and moving clouds, and Bloom's HDR/AgX presentation. The demo uses the shared 4× MSAA desktop default; mobile uses 1× MSAA, a DPR cap of 1 and 35,000 blades, with collapsible settings. Orbit, pinch, keyboard navigation and reset remain available while motion is paused; reduced motion pauses the grass, seeds and clouds. Run `node --test tests/modern-grass.test.js` and `node scripts/modern-grass-tests.js` after building the creative, sky and post packages for the unit and GPU checks.

## Planet

The source checkout also exports `Planet` and `PlanetOptions`. Planet is an opt-in WebGPU plugin; neither core nor the Stage facade imports its shaders.

```ts
import {createStage} from 'margoengine';
import {Planet} from 'margoengine/creative/planet';

const stage = await createStage('#viewport', {backend: 'webgpu'});
const earth = await Planet.attach(stage.engine, {
  dayMap: '/earth_day.jpg',
  nightMap: '/earth_night.jpg',
  specularRoughnessMap: '/earth_oceans.png',
  clouds: '/earth_clouds.jpg',
  radius: 1,
  tilt: 23.4,
  atmosphere: {color: [0.3, 0.6, 1], intensity: 1.2},
});
earth.setSunDirection([-1, 0.2, 0.5]);
// The night side's clouds and ground are moonlit: a full moon opposite the sun unless you place it.
earth.setMoonlight({direction: [1, 0.1, -0.4], intensity: 0.1});
stage.onTick(dt => {
  earth.rotation.y += 0.05 * dt;
  earth.clouds.offsetU += 0.01 * dt;
});
window.addEventListener('pagehide', () => stage.dispose(), {once: true});
```

`Planet.create` loads maps and attaches through the existing `engine.use()` API. It rejects unsupported WebGL2 engines, disposed engines, invalid options, HTTP/decode failures and oversized images. Supply `signal` to cancel creation. Loading is also aborted when the engine or Planet is disposed; failed creation removes its plugin and partial resources. Remove a ready Planet with `earth.dispose()` or `stage.engine.removePlugin(earth.name)`. One Planet is supported per engine.

Use `await earth.updateMaps({dayMap, nightMap, specularRoughnessMap, normalMap, clouds, signal})` to replace a ready Planet's complete map set after a preview is visible. The current surface, clouds and atmosphere remain drawable during downloads and decoding; the new set becomes active only after GPU validation. Omitted optional maps use their usual fallbacks. A failed or canceled update keeps the complete previous set, and a second update is rejected while one is pending. The same Planet, transform accessors, tilt, sun and cloud drift survive the swap and device restoration. Distinct committed plus pending decoded images share the 256 MiB budget. The replacement pass's pipelines compile with the async WebGPU API, off the GPU process's main thread; its uploads and mip chains can still cause a short device-dependent hitch.

In Node and other WebGPU hosts without `createImageBitmap`, the same maps decode through the engine’s image decoders and upload as RGBA8. Both routes build the same mip chains. A Node entry point can use `installGPU` from `@margoengine/headless` and pass `fetch` for local files.

Only `dayMap` is required. All maps accept a URL or string, including relative URLs. `dayMap` and optional `nightMap` are sRGB color; night lights are boosted 3× before tone mapping and fade across twilight (`NdotL` from 0.05 to −0.15). `specularRoughnessMap` is linear data with ocean specular strength in red and roughness in green (0 = smooth, 1 = rough). An omitted map gives matte terrain. Optional `normalMap` is a linear RGB tangent-space normal map (+Y convention); it affects shading, not the silhouette. `clouds` is a linear grayscale coverage map, with black transparent and white opaque. Maps must be equirectangular, north at the top. Downloads are limited to 32 MiB per map; retained decoded maps are limited to 256 MiB in total and the current device's texture dimension limit.

Radius defaults to 1, tilt to 23.4 degrees, sun direction to `[-1, 0.2, 0.5]`, and atmosphere color/intensity to `[0.3, 0.6, 1]` / 1.2. `earth.rotation` uses the existing stable transform accessors in radians. `earth.clouds.offsetU` is finite and wraps to `[0, 1)`. `setSunDirection` normalizes a nonzero world-space vector.

Moonlight lights the night hemisphere, which the sun leaves black: cloud tops and ground are lit by `max(N·M, 0)` times the moon's `color` and `intensity`, and city lights shine up through the cloud shell's opacity, so weather stays visible at night and silhouettes the lights beneath it. `moonlight` (option) and `setMoonlight({direction, color, intensity})` (omitted fields keep their values; everything is validated before anything changes) take a world `direction` toward the moon, or `null` (default) for a full moon opposite the sun that follows `setSunDirection`; a linear RGB `color`, default `PLANET_MOONLIGHT_COLOR` (`moonlightColor(0.313)` of `@margoengine/sky/moonlight`: the full moon's 4,943 K shifted toward the night's blue, Jensen et al., "Night Rendering", 2000); and an `intensity` relative to the sun, default `PLANET_MOONLIGHT_INTENSITY` = 0.15, `0` for none. The full moon really gives about 0.31 lux above the air (Krisciunas and Schaefer, PASP 103, 1991) against the sun's 127,000, 2.5e-6 of it, so a picture exposed for the day side shows the night only as a long exposure does; the city lights already carry a 3× boost for that, and 0.15 puts moonlit cloud at the level orbital night photographs record. For the real phase, scale the default by `moonlight(phase, [0, 1, 0], 0).illuminance` over the full moon's (extinction 0 is the light above the air), as `demos/earth-from-orbit` does with `moonPosition` from `@margoengine/sky/astro`.

Clouds shadow the ground: the sun (and moon) reach a surface point through the shell where the ray toward the light leaves it, so shadows fall offset from their clouds as the light lowers, and the ground under a cloud of opacity α keeps 1 − α of the light, the diffuse transmittance of a conservative two-stream layer whose albedo is α (C. F. Bohren, "Multiple scattering of light and some of its observable consequences", Am. J. Phys. 55(6), 1987). GPU restoration preserves spin, drift and decoded maps; full disposal closes those images.

Rendering adds two indexed draws: a surface with depth writes, then a front-facing cloud/rim shell at `radius * 1.01` that tests scene depth without writing it. Both share retained sphere buffers and use reversed depth. The shell produces geometric cloud parallax; UV drift animates it independently. The atmospheric rim is an analytical Fresnel approximation. Clouds and glow share one altitude, and the camera must remain outside the shell. Maps carry full mip chains (area filter, `packages/shared/mipmaps.js`) sampled trilinearly with 8× anisotropy, so a whole globe does not shimmer as it turns and the limb and poles stay sharp. The equirectangular lookup takes its derivatives from whichever of `u` and `fract(u + 0.5)` is continuous at the pixel, so the date line shows no one-pixel seam of the smallest mip (M. Tarini, "Cylindrical and Toroidal Parameterizations Without Vertex Seams", JGT 16(3), 2012). The initial pipeline variant compiles during setup with `createRenderPipelineAsync`, both pipelines in parallel; additional supported canvas and HDR target variants are cached on first use. Stable frames reuse these resources, and existing post-processing works with the same attachments.

Planet-owned arrays, GPU resources and render-pass descriptors are retained across steady frames. Browser/WebGPU command objects and the rest of the engine can still allocate, and actual FPS depends on the browser, display and GPU. Custom planet draws do not participate in the base `pick()`, `stats.drawCalls`, or `Stage.fit()` APIs; position the camera explicitly and inspect recorded commands for draw counts.

### Earth demo and module checks

From the repository root:

```sh
npm run dev --workspace @margoengine/creative
# Opens /examples/earth/ in your browser (the dev server has no page at /).
npm run test --workspace @margoengine/creative
npm run test:browser --workspace @margoengine/creative
```

The demo combines Planet's linear HDR surface/cloud/rim output with optional Bloom and AgX tone mapping. It presents a complete local 1k Earth map set first, then atomically upgrades all five maps to 2k on desktop while keeping that preview visible. Mobile keeps the complete 1k set. It includes damped OrbitControls with exterior zoom limits, a switchable procedural starfield, sun direction, independent rotation/cloud speeds, bloom and exposure controls. Desktop uses the shared 4× MSAA default; mobile uses 1× MSAA, a DPR cap of 1 and collapsible settings. Reduced-motion preferences pause rotation and cloud drift and disable navigation damping; keyboard and pinch navigation remain available. [Texture attribution and licenses](examples/earth/assets/ATTRIBUTION.md) travel with the example.

The build and prepack commands write only this package's `dist` and license copy. Checks and screenshots write to this package's `test-results`; they use existing core artifacts without rebuilding the base. The browser check uses Edge by default (or installed Playwright Chromium as a fallback); set `BROWSER_CHANNEL` to choose another installed Chromium channel. The unit checks cover loading, lifecycle, validation, resource retention and bundle isolation. The WebGPU checks cover shaders, rendered pixels, depth, HDR and device restoration, including moonlit night-side cloud and cloud shadow on the sunlit ground.

This ESM package includes TypeScript declarations, requires `@margoengine/core` 1.0.0 and depends on `@margoengine/vfx` for particles. See the effect options and limitations.

Apache-2.0 licensed.

## Texture targets

`TextureRenderTarget` adds color-only cube faces, array layers, mip levels and 3D depth slices to the optional
`/targets` entry. It works on native WebGPU. Passing a WebGL2 engine's `gpu` (null) throws a `MargoError` with
`code: 'unsupported'` and a help link. It does not capture the core scene; the caller records draws into its pass.

```ts
import {TextureRenderTarget} from 'margoengine/creative/targets';

const adapter = await navigator.gpu.requestAdapter();
if (!adapter) throw new Error('WebGPU adapter required');
const device = await adapter.requestDevice();
const cube = new TextureRenderTarget(device, {kind: 'cube', width: 32, mipLevelCount: 2});
const encoder = device.createCommandEncoder();
for (let mip = 0; mip < 2; mip++) {
  for (let layer = 0; layer < 6; layer++) {
    const pass = cube.begin(encoder, {mip, layer, clearColor: [layer / 5, mip, 0, 1]});
    // Set a single-sample rgba8unorm pipeline and draw here, if needed.
    pass.end();
  }
}
device.queue.submit([encoder.finish()]);
await device.queue.onSubmittedWorkDone();
// cube.view is a cube sampling view; cube.texture supports copyTextureToBuffer.
cube.dispose();
device.destroy();
```

| Option | Default | Range |
| --- | --- | --- |
| `kind` | required | `cube`, `array`, `3d` |
| `width` | required | Positive integer, device maxTextureDimension2D or maxTextureDimension3D |
| `height` | width | Same limits as width; cube must be square |
| `depthOrLayers` | 6 for cube, otherwise 1 | Cube fixed at 6; array bounded by maxTextureArrayLayers; 3D by maxTextureDimension3D |
| `mipLevelCount` | 1 | 1 through the complete mip chain; array layers never shrink, 3D depth does |
| `format` | `rgba8unorm` | `rgba8unorm` or `rgba16float` |

Total logical allocation including mips is capped at 256 MiB. Cube layer order is +X, -X, +Y, -Y, +Z, -Z.
`mipSize(mip = 0)` returns logical [width, height, depth/layers]. `begin(encoder, surface = {})` selects `mip = 0`
and `layer = 0` by default. `layer` means face, layer or slice at that mip. `loadOp` defaults to `clear`; `load`
preserves earlier pixels. `clearColor` defaults to [0, 0, 0, 0], with four finite components in 0..1 for rgba8unorm
or -65504..65504 for rgba16float. The pass stores its output. Views are cached per surface (per mip for 3D).
There is no depth attachment, MSAA, automatic camera setup or mip filtering/generation. Sample with the whole
resource `view` (cube, 2d-array or 3d) after ending its render pass. Texture contents are initially zero.

The target owns its texture; `dispose()` and `[Symbol.dispose]()` are idempotent and terminal. After device loss,
call `restore(newDevice)`, fetch fresh `texture`/`view` handles, rebuild dependent bind groups and redraw every
surface. Options survive; pixels do not. Restoration validates the new device limits before replacing resources.
Do not retain surface views or use handles from a lost device. Invalid options and subresources fail before any
pass is begun. GPU allocation/validation errors still follow WebGPU error scopes.

Proof: `node --test --test-timeout=30000 packages/creative/tests/targets.test.js` and
`node scripts/run-with-timeout.mjs --max=5 -- node packages/creative/scripts/test-targets.js`.
The generated color fixture checks 78 subresources with full pixel readback, HDR, partial draws with load,
WebGL2 rejection and replacement-device restoration. Other browser/GPU implementations and speed are unmeasured.

## Painterly post effects

Import only `@margoengine/creative/paint` (or `margoengine/creative/paint`). It stays out of the creative root.
Install the optional `@margoengine/post` peer alongside creative for this entry. Painterly works in display space
after tonemapping, with no texture or scene input to provide. All options are live and validated each frame.

```ts
import { Engine } from 'margoengine/core';
import { Painterly } from 'margoengine/creative/paint';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const engine = await Engine.create(canvas, { backend: 'webgpu' });
engine.scene.background = '#406080';
const paint = Painterly.attach(engine, { mode: 'watercolour', radius: 3, strength: 1 });
engine.start();
// Live changes: paint.options.mode = 'sketch'; paint.enabled = false;
// On teardown: paint.dispose(); engine.dispose();
```

For an existing stack, add `new Painterly(options)` after its display effect using
`PostStack.attach(engine, [/* HDR/display effects, then */ new Painterly()])` from `@margoengine/post/stack`. On a scene
that already has a PostStack, `Painterly.attach` and `AnisotropicPainterly.attach` add the effect to it after its last
LDR effect; disposing the effect takes it out again.
The stack owns its effects. `Painterly.attach` creates and owns a stack by itself; disposing the returned effect
releases both. Disposal is terminal, idempotent and supports `using` / `Symbol.dispose`.

| Option | Default | Meaning |
| --- | --- | --- |
| `mode` | `'kuwahara'` | `'kuwahara'`, `'watercolour'` or `'sketch'` |
| `radius` | `3` | Integer 1..8 pixels; sketch uses this for gradient spacing |
| `strength` | `1` | Finite 0..1 blend; zero is an exact input copy |
| `enabled` | `true` | False is an exact input copy |

Kuwahara chooses the mean of the lowest summed RGB-variance quadrant among four overlapping squares, with the
first quadrant winning equal computed variances. This classic filter can produce square artifacts and flicker on
noisy near-ties; it is not the anisotropic tensor filter. Watercolour adds eight-level colour quantization, a pale
wash, Sobel edge darkening and a fixed 17-value paper pattern. Sketch draws Sobel outlines and two diagonal hatch
families at six-pixel spacing, selected by source luminance. These are single-frame stylizations, not fluid,
pigment or pencil simulations. Each preserves the centre alpha, clamps neighbours to its viewport and keeps
uniforms separate per view. RGB is filtered as supplied by the LDR stack, without alpha-weighted filtering.

WebGPU only; native WebGL2 throws coded `unsupported` with a help link. Invalid options throw linked RangeError;
attachment/state/disposal errors are coded. Device restoration rebuilds GPU resources automatically through the
stack. A maximum-radius Kuwahara or watercolour pixel reads 324 neighbourhood samples plus the centre (watercolour
also reads eight Sobel neighbours); sketch reads eight neighbours plus the centre. Entry: 7504 B minified,
3073 B gzip with bare dependencies external. No speed, aesthetic quality or other-device claim. Tests use
generated images as stand-ins on a real RTX A6000, against an independent CPU pixel reference. Run
`npm run test:gpu:paint --workspace @margoengine/creative`.

### Attaching from a second scene

`createTerrainGrass` remembers the scene that is active when you call it, before its first await, and joins that scene when it finishes. Start it inside a second scene's plugin `setup` and the plugin belongs to that scene; start it anywhere else and it belongs to the default scene. An abort or a failure leaves nothing in either scene.

## Sliders: `@margoengine/creative/grass-settings`

`GrassField` keeps its blade height, reach, density, wind, blade colours and back-light in its frame uniform and rewrites it every frame, so they change while the scene runs. The setters are `bladeHeight`, `drawDistance`, `density` (0 to 1: the kept fraction of blades, the same blades each time), `windSpeed`, `windStrength`, `windDirection`, `rootColor`, `tipColor`, `tipVariantColor`, `translucencyColor` and `translucency` (0 to 4, default 0.4). `@margoengine/creative/grass-settings` lists them as a table for sliders and panels: `GRASS_SETTINGS` has 12 rows (each has `name`, `group`, `kind`, `default`, `min`, `max`, `step`, `unit`, `about` and `live`), all `live`. `applyGrassSettings(grass, values)` writes a set of values (a name left out takes its default), and `GRASS_LOOKS` names `natural`, `dry` and `windy`. An unknown name throws `TypeError`, a value outside its row `RangeError`, and a wind direction of 0 and 0 `RangeError`. The defaults are the colours and strength the shader had as constants, so a field with no settings draws as before. Not rows: blade count, area and spores (they size buffers at construction). Proof on a real GPU (`npm run test:settings:browser`, native WebGPU and the WebGL2 layer): the defaults written draw the frame exact, 60 frames of every row create no pipeline, buffer or texture, and the last frame equals writing the values once.

```ts
import {Engine} from 'margoengine/core';
import {GrassField} from 'margoengine/creative/grass';
import {GRASS_LOOKS, applyGrassSettings} from 'margoengine/creative/grass-settings';

const engine = await Engine.create(document.querySelector('canvas')!, {backend: 'webgpu'});
const meadow = GrassField.attach(engine, {blades: 60000, area: [30, 30]});
let time = 0;
engine.onFrame((_, delta) => {
  time += delta;
  // The meadow dries out over the shot.
  const dry = Math.min(time / 6, 1);
  applyGrassSettings(meadow, {...GRASS_LOOKS.dry, 'field.density': 1 - 0.3 * dry, 'translucency.strength': 0.4 + dry});
});
```

## Core compatibility at engine boundaries

Each engine-bound entry (`.`, `/paint`, `/paint-aniso`, `/particles`, `/toon`, `/post`, `/grass`, `/grass-terrain`, `/planet`, `/planet-atmosphere` and `/stars`) carries the core version its build was made for, stamped into its plugins and `engineRuntime` calls, and checks the engine's core when it attaches or its plugin is set up, before it reads or changes the engine. A mismatched core version, or a second core module in the page (two installs, or one bundled twice), throws MargoError `'version'` naming both cores and the package, with the help link https://margoengine.com/errors#version. The cure is one core: dedupe or rebuild the packages against the same core build (`npm ls @margoengine/core` lists the copies); do not catch the error and go on. The check keeps no global state, and importing an entry registers nothing and attaches nothing. Details: [One core per engine](../core/README.md#one-core-per-engine-version-checks-extension) in the core README. `/targets`, `/targets-depth` and `/grass-settings` are engine-free: they hold settings tables and render-target descriptions, carry no check and run without an engine.

## Preview tier contract

GPU-only attachments refuse the small WebGL2 preview during setup with `MargoError` code `unsupported` and a help link. Native WebGPU and the full WebGL2 compatibility layer expose the WebGPU-shaped device these passes need. Use [automatic escalation](../webgl2-compat/README.md#automatic-escalation) with awaited setup to load the full layer when required. Existing real preview routes remain available.

The native planet-map loader resolves the declared image decoder on demand. The creative build externalizes that entry so a particle-only consumer does not emit the planet's image-codec chunks. The package build previously embedded the decoder despite the declared dependency. The built-dist regression in `tests/no-inlined-packages.test.js` checks the lazy import, and the particle-consumer build checks the emitted chunks. [Rollup contributors, external module IDs](https://rollupjs.org/configuration-options/#external)
