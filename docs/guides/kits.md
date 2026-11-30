# Kits

Choose one of three ways in: install core or stage alone, install a domain kit, or install everything.
All packages in a release share one version. npm publication is pending; the checks below use packed private
repository builds and never the unrelated registry placeholder.

| Install | What it gives you |
| --- | --- |
| `npm install @margoengine/core` | Rendering and transforms, no other engine package |
| `npm install @margoengine/stage` | The stage facade plus core, nothing else required |
| `npm install @margoengine/game` | Game systems, rendering, input, animation, worlds, audio and navigation |
| `npm install @margoengine/kit-web` | Product viewers and interactive web scenes |
| `npm install @margoengine/kit-viz` | Scientific figures, compute, spatial data, terrain, points and lines |
| `npm install @margoengine/kit-react react react-dom` | The web profile with React bindings and sky, also used by Next.js |
| `npm install margoengine` | Every engine package |

A kit is a small package of typed re-exports, with a dependency on each member it exposes. It contains no copied
engine implementation. Its root provides common names; its subpaths expose every entry of its members. Existing
`margoengine/game`, `margoengine/web` and `margoengine/viz` imports remain supported by the full install.
Installing a kit never installs `margoengine`. Physics development remains on hold; the game kit exposes the
already-built physics package without changing it.

With a `<canvas id="viewport"></canvas>` in the page, a web profile starts a scene directly:

```ts
import {createStage} from '@margoengine/kit-web';

const stage = await createStage('#viewport');
stage.box({color: '#84d6bd'});
```

## A game in one import

With a `<div id="viewport" style="height:400px"></div>` in the page, a crate falls onto a floor and casts a shadow:

```ts
import {createStage, Shadows} from '@margoengine/game';
import {Physics} from '@margoengine/game/physics';

await Physics.load(); // compiles the physics solver, once per page
const stage = await createStage('#viewport', {camera: {position: [6, 4, 8], target: [0, 1, 0]}});
const physics = new Physics(stage.engine); // steps itself every frame
const shadows = Shadows.attach(stage.engine, {resolution: 2048});
stage.engine.scene.lighting.direction.set([-4, 4, 2, 3]); // sun from the left and above, so the shadow is in view
const floor = stage.box({size: [10, 1, 10], position: [0, -0.5, 0], color: '#d4d4cc'});
const crate = stage.box({position: [0, 4, 0], color: '#c08040'});
physics.addBody(floor, {type: 'fixed'});
physics.addBody(crate, {colliders: {shape: 'box', restitution: 0.3}});
shadows.add(floor);
shadows.add(crate);
window.addEventListener('pagehide', () => stage.dispose(), {once: true});
```

For a complete app, `npm create margo@latest my-app -- --template web`, then `cd my-app`, `npm install` and
`npm run dev`. Choose `game`, `viz`, `react` or `next` for the other starters. Each template declares one domain
profile; React and Next use `@margoengine/kit-react`. The full engine is never a template dependency.
`scripts/template-install-check.mjs` runs this actual create command through the private packed registry, installs
and builds all five templates, and checks their exact engine dependency closures. Its separate
`scripts/template-browser-check.mjs` proves a first frame from each production build, including Next's server.

To add a capability outside a profile, install its package at the same release version, for example
`npm install @margoengine/xr@1.0.0`. Import it directly from `@margoengine/xr`.
Optional third-party peers, including React, remain app choices and are never silently installed by a kit. The
3D solver, Margo's own kernel, comes with `@margoengine/physics`; it has no peer.

Model loading is a separate one-line import: `import {loadGLTF} from '@margoengine/kit-web/gltf/pbr'` (or
`@margoengine/game/gltf/pbr`). The loader is installed with the profile, but a page importing only the root emits
no Draco or Basis files. Bundlers discover decoder assets before tree-shaking, so the root deliberately keeps the
loader entry separate. A model app keeps the full glTF/compression support of the existing loader. No loader,
core or stage implementation changed.

Physics works the same way: `import {Physics, PhysicsBody, CharacterController} from '@margoengine/game/physics'`
(or `margoengine/physics` in the full install). `@margoengine/physics` carries its kernel as a lazy chunk of its JavaScript. The game kit root does not re-export the
physics names, so a game that imports only the root does not load it, and neither root nor physics entry emits a Wasm
file (`packages/game/tests/physics-entry.test.js`). Before
2026-11-10 the root re-exported `Physics`, `PhysicsBody` and `CharacterController`; change those imports to the
physics subpath.

## Browsers without WebGPU

A kit starts on WebGPU. For a browser that has none, or blocks it (some school and office PCs, headless Firefox), install
the WebGL2 layer next to the kit, `npm install @margoengine/webgl2-compat`, and run these two lines before
`createStage`. The same scene then runs on WebGL2; a browser with WebGPU never downloads the layer, because it is a
dynamic `import()`. The kits leave the layer out so that a page which never needs it carries nothing of it.

```ts
const webgpu = 'gpu' in navigator && (await navigator.gpu.requestAdapter()) !== null;
if (!webgpu) await (await import('@margoengine/webgl2-compat')).install();
```

## Research and format choice

Reviewed 2026-11-10, public documentation and published package metadata only. Registry versions, dependency
maps and unpacked bytes are frozen in [kits-registry.json](kits-registry.json); no rival implementation was read.

| Project | Public packaging behaviour | Decision for Margo |
| --- | --- | --- |
| [three.js installation](https://threejs.org/manual/pages/installation.html) | One install contains the engine and separately imported addons; matching versions/CDNs are recommended | Keep the full umbrella and familiar subpath imports, add actual install profiles |
| [Babylon npm packages](https://doc.babylonjs.com/setup/frameworkPackages/npmSupport/) | Scoped core, loaders, GUI and other ES modules install independently | Retain independent scoped packages beneath profiles |
| [PlayCanvas standalone](https://developer.playcanvas.com/user-manual/engine/standalone/) | Engine install and create CLI; React is separate | Keep one-line scaffolding and a separate React profile |
| [Bevy profiles](https://docs.rs/bevy/latest/bevy/#profiles) | Disable defaults and choose 2d, 3d, ui; individual crates remain available | Use domain dependency sets, without a JS runtime feature switch |
| [Pixi v8 migration](https://pixijs.com/8.x/guides/migrations/v8) | Returned from separate packages to one package because mixed versions conflicted with shared caches | One release version and cross-kit singleton checks. `@pixi/core` stops at 7.4.3 because v8 consolidated into `pixi.js`, currently 8.22.0 in the snapshot |
| [Godot build profiles](https://docs.godotengine.org/en/latest/engine_details/development/compiling/optimizing_for_size.html) | Custom export builds disable unused domains | Domain selection is useful; no custom engine build should be needed to install a Margo kit. Godot is an export target, not the web parity bar |
| [Phaser installation](https://www.phaser.io/oss/docs/phaser/getting-started/installation) | One package or a create CLI template | Preserve the short starting path |
| [Vite guide](https://vite.dev/guide/) | Separate tool and template scaffolder, third-party plugins | Keep create-margo separate from runtime profiles |
| [Angular releases](https://angular.dev/reference/releases) | Related framework packages follow coordinated releases | Keep the existing single release version |
| [Nx release policy](https://nx.dev/docs/reference/releases) | nx and scoped plugins release together in lockstep | Check every published package and template range together |
| [Lodash per-method packages](https://lodash.com/per-method-packages) | Per-method installs duplicate shared internals, unlike the main package | Re-export the original modules; never bundle copies into each kit |

The design combines information hiding from David L. Parnas, *On the Criteria To Be Used in Decomposing Systems
into Modules* (1972), [paper record](https://doi.org/10.1184/r1/6607958), with declarative product membership from
Don Batory, *Feature Models, Grammars, and Propositional Formulas* (2005),
[paper](https://www.cs.utexas.edu/ftp/techreports/tr05-14.pdf), and the npm contributors'
[package exports, dependencies and optional peers specification](https://docs.npmjs.com/cli/v11/configuring-npm/package-json)
(2026). Domain profiles choose dependencies; subpaths choose loaded code. React merits a fourth profile because
its peer/runtime and server-boundary requirements differ from plain web applications. A separate 2D-only kit is
not claimed: the game profile already exposes the built sprites, tilemaps, pixel and 2D lighting entries.

## Measured installs and correctness

The unchanged legacy bundle profiles below are min+gzip startup JavaScript when every root name is used.
They describe browser bundles, separately from npm install bytes. Lazy parts and decoder assets are extra.
`tests/umbrella.test.js` checks these existing budgets within 3 percent.
The game row fell from 377,168 B on 2026-11-10, when the physics names moved to `margoengine/physics`.
The game row rose from 359,499 B on 2026-11-16, measured again after it drifted past the 3 percent check: the
gltf/pbr, materials, clustered, controls, post, navmesh and audio roots it bundles grew from 2026-11-10 on, each under
a raised size ceiling; the sky clocks of GAP-FILM-TIME 2 (28 B) took it over the line, the measured flame and moon
lights of clustered, math and sky took it to 371,584 B, and the vfx and tonemap clocks of GAP-FILM-TIME 5 add 452 B.
The game row rose from 372,036 B on 2026-11-17, when the kit gained the iceberg and sea ice names of `@margoengine/water/ice`.
The web row rose from 96,802 B on 2026-11-15, when tonemap gained its Bradford white balance, output dithering and
vignette colour, centre, roundness and blend.
The viz row rose from 266,957 B on 2026-11-16, measured again after it had drifted past the 3 percent check while the
sciviz, post/stack and tonemap roots it bundles grew (their size ceilings rose by 2,097, 798 and 901 B that day).
The web row rose from 103,021 B on 2026-11-27 (2,818 B over a build of the kit's packages as they were on 2026-11-20),
measured again after it passed the 3 percent check. By package, each root under its size ceiling: tonemap 946 B (the
auto exposure mask following the device restore rule, d0cc35ea50; no light rim on a transparent canvas, e323a96e86),
environment 950 B (borrowed GPU textures surviving a device restore, 4e1f611ed8; one imported copy of the math helpers
in place of a copy per decoder, 3054ddb5f6, which made the web starter smaller and this everything-at-startup bundle
larger), shadows 692 B (moving casters leaving the cached map, ada4ac4803; cascades fitted to instances, b6781020ba; the
soft filter's noise, 5feaab3d71) and core 381 B (its approved changes and bug fixes through multi-draw, c04ed9040d).
Controls, stage and the other roots together fell by 151 B.

The game row rose from 383,226 B on 2026-11-27, measured again after it passed the 3 percent check: it is 14,256 B
over a build of the kit's packages as they were on 2026-11-20 (384,854 B with the same bundler). Taking one package at a
time back to that build gives, with every package root under its size ceiling: gltf 3,808 B (the Transmission pass moved
in from materials, d6db85fbd9, and made the default for glass without a volume, 809b25a10c; point and line widths,
a5342703e3; dual-source transmission, 829b78dab4; the rough diffuse lobe, f9d753a542; the missing TEXCOORD warning,
4a21e0e5ac), sky 3,118 B (fire-lit and night smoke palls, c178289823 and 2e2a10a637; the overcast deck's light,
0a0240f251; ambient light for ground and shots, cd69a365b6 and bc03de0498), vfx 2,876 B (particle and ribbon reactive
masks for TAA, 3717a119f6 and f8f8a1a10e; particles veiling ambient light, 775ae7883e; the film clock, f78783c762),
clustered 2,680 B (soft integrated shadow maps, d603e0c8d1; RawMesh and terrain casters, 0382682375; clipping planes,
ca83af7847), materials 915 B (borrowed GPU textures surviving a device restore, f6f22a4977 and 4e1f611ed8; sort modes
and texture caps, 8aaf6a2903, less what moved to gltf), animation 868 B (raycasts against the posed skin, 4c574fef53,
99d42804c9 and b7277ae421), tonemap 727 B (as in the web row, and the display-target transmission read, 6ef3c82192),
shadows 593 B (as in the web row), post 386 B (no light rim on a transparent canvas, 0b961a9441), core 359 B (its
approved changes and bug fixes through multi-draw, c04ed9040d) and bvh 345 B (the posed raycasts above). The other
packages together fell by 2,657 B, most of it text, environment and controls.

The game row rose again from 399,110 B on 2026-11-30, after it passed the 3 percent check (416,023 B, 4.2 percent).
Taking one package at a time back to its build at f1ed195fc2 (2026-11-27) gives 16,961 B against the 16,913 B
measured: sky 5,856 B (the measured night and twilight sky on a lit dome, ff56af6064, b519b1645b, 6d93d33e21,
d642d7f53a and b367ac4ab5; 'auto' intensity following twilight, ba6ef71608; one sky light at every turbidity,
b9d0a8689b; the fog haze's own aerosol light, fafdf64385), animator 4,864 B (IK that obeys a fitted body's anatomy,
c17577b174 and 68f7e4f1b5; root motion from the bone the walk moves, ecfb38746c; biped stepping, a20b94c768), vfx 3,033 B
(flame feet at the measured wavelength and per-pixel shutter time, 8285e40f13, 8b0dea0184 and 66d0c3f23c; smoke puffs
over the billow sizes, df711e872b and f986ac9402; spoil clods and rubble, 581af5e2e7 and 5be96f29d6), animation 1,456 B
(skinning about optimized centres of rotation, 03ce94e31b; sparse morph deltas on the GPU, fad1bba287), gltf 976 B
(scene environment lighting without `lighting.add`, 91c62a7966; loads attaching in call order, eb7aadfd42; glTF
extras for clipping and strokes, ee25097126), materials 906 B (skin and eye, 0053ff4a16 and 49619c741d; macroVariation,
f73018431a), clustered 654 B (`intensityScale`, aad87a31dc; snow under lamps, 6269da79db; the sphere light's cap,
71a26fc87a), tonemap 217 B, shadows 116 B and core 42 B. Environment fell by 1,044 B (lighting no longer ships
ImageBackground's shader, 993b014c8a) and post by 115 B.

| Kit | For | Everything in it, at startup |
| --- | --- | --- |
| `margoengine/game` | Games | 416,023 B |
| `margoengine/viz` | Visualization | 284,907 B |
| `margoengine/web` | Web scenes | 106,118 B |

`node scripts/kit-install-check.mjs` packs the checkout, serves a read-only local registry, installs in new folders
inside this lane's ignored test-results directory with an isolated cache, and compares every installed engine
package to the exact required transitive closure. It rejects version drift and any engine download outside our
tarballs. Tooling is excluded from the measurement; React/React DOM are included for the React profile only.
Bytes are actual file bytes in node_modules, including its generated lock metadata, not disk allocation or browser
transfer. Packed bytes sum engine tarballs only. These numbers are a snapshot, not a speed claim or a size ceiling.

<!-- install-sizes:start -->
| Profile | Engine packages | Installed B | Packed engine B |
| --- | --- | --- | --- |
| core | 1 | 152,779 | 54,848 |
| stage | 2 | 273,999 | 94,057 |
| game | 70 | 24,506,552 | 7,764,823 |
| web | 40 | 19,773,382 | 6,321,003 |
| viz | 42 | 22,561,981 | 7,181,870 |
| react-kit | 42 | 29,121,993 | 6,611,210 |
| together | 83 | 32,273,316 | 10,251,352 |
| all | 98 | 55,744,429 | 16,206,128 |
<!-- install-sizes:end -->

CPU tests check every kit subpath's binding identity, declared imports, current generation, optional boundaries,
and root tree-shaking. The GPU check draws an actual packed application on native WebGPU, with core alone and
stage plus core; each kit also draws with the separately installed WebGL2 compatibility package. The compatibility
package is added only after recording the base install. No symlink to workspace engine code participates.

Reproduce: build packages; run `node scripts/kit-install-check.mjs`; then run
`node scripts/run-with-timeout.mjs --max=4 -- node scripts/kit-browser-check.mjs`.
The packed-install CPU check is part of local CI's verify. Each kit README holds one example that
`npm run check:readme-run -- --packages=game,web,viz,react-kit` runs as written.

## Contents

Generated from `scripts/umbrella.mjs` (`node scripts/umbrella.mjs` rewrites this section).

<!-- kits:start -->
### Install profile `@margoengine/game`

`stage`, `core`, `animation`, `animator`, `materials`, `geometry`, `shadows`, `clustered`, `environment`, `sky`, `controls`, `input`, `physics`, `navmesh`, `audio`, `vfx`, `text`, `tween`, `post`, `tonemap`, `ecs`, `fsm`, `netcode`, `behavior`, `save`, `cutscene`, `cinematic`, `cameras`, `terrain`, `water`, `weather`, `biomes`, `creative`, `procedural`, `wfc`, `road`, `splines`, `tilemap`, `sprites`, `pixel`, `lighting2d`, `ui`, `rigging`, `ragdoll`, `mixer`, `transitions`, `toon`, `lod`, `culling`, `oit`, `cache`, `scene`, `worker`, `gltf`, `decoders`, `loaders`, `bvh`, `selection`, `quality`, `stats`, `studio`, `lightmap`, `shader`, `compute`. Every exported subpath of each member is available as `@margoengine/game/<member>[/<entry>]`.

### Install profile `@margoengine/kit-web`

`stage`, `core`, `environment`, `controls`, `shadows`, `html`, `labels`, `tween`, `post`, `tonemap`, `geometry`, `materials`, `gltf`, `decoders`, `animation`, `loaders`, `exporters`, `selection`, `studio`, `cameras`, `quality`, `stats`, `text`, `video`, `transitions`, `shader`, `lod`, `culling`, `oit`, `cache`, `scene`, `worker`, `bvh`, `lightmap`. Every exported subpath of each member is available as `@margoengine/kit-web/<member>[/<entry>]`.

### Install profile `@margoengine/kit-viz`

`stage`, `core`, `points`, `sciviz`, `compute`, `lines`, `splats`, `terrain`, `text`, `labels`, `html`, `controls`, `cameras`, `environment`, `tween`, `stats`, `post`, `tonemap`, `geometry`, `materials`, `loaders`, `exporters`, `gltf`, `decoders`, `selection`, `viewcube`, `bvh`, `lod`, `culling`, `oit`, `cache`, `scene`, `worker`, `tiles`, `splines`. Every exported subpath of each member is available as `@margoengine/kit-viz/<member>[/<entry>]`.

### Install profile `@margoengine/kit-react`

`stage`, `core`, `environment`, `controls`, `shadows`, `html`, `labels`, `tween`, `post`, `tonemap`, `geometry`, `materials`, `gltf`, `decoders`, `animation`, `loaders`, `exporters`, `selection`, `studio`, `cameras`, `quality`, `stats`, `text`, `video`, `transitions`, `shader`, `lod`, `culling`, `oit`, `cache`, `scene`, `worker`, `bvh`, `lightmap`, `react`, `sky`. Every exported subpath of each member is available as `@margoengine/kit-react/<member>[/<entry>]`.

### `margoengine/game`

Games: models, animation, light and shadow, sky, physics, audio, input, effects.

| From | Names |
| --- | --- |
| `margoengine` | `createStage`, `Stage` |
| `margoengine/animation` | `Animation`, `AnimationGroup` |
| `margoengine/animator` | `Animator` |
| `margoengine/materials` | `Material`, `Texture`, `loadTexture`, `createMesh`, `createInstancedMesh` |
| `margoengine/geometry/primitives` | `boxGeometry`, `sphereGeometry`, `planeGeometry`, `cylinderGeometry`, `capsuleGeometry` |
| `margoengine/shadows` | `Shadows` |
| `margoengine/clustered` | `Clustered` |
| `margoengine/environment` | `Environment`, `EnvironmentLighting`, `Fog`, `HemisphereLight`, `AmbientLight` |
| `margoengine/sky` | `Sky` |
| `margoengine/controls/orbit` | `OrbitControls` |
| `margoengine/controls/walk` | `WalkControls` |
| `margoengine/input` | `Input` |
| `margoengine/navmesh` | `NavMesh` |
| `margoengine/audio` | `Audio`, `AudioListener`, `PositionalAudio` |
| `margoengine/vfx` | `VFX` |
| `margoengine/text` | `Text`, `TextRenderer` |
| `margoengine/tween` | `Tween` |
| `margoengine/post/stack` | `PostStack` |
| `margoengine/post/bloom` | `Bloom` |
| `margoengine/post/fxaa` | `FXAA` |
| `margoengine/tonemap` | `Tonemap` |

### `margoengine/viz`

Data and scientific visualization: figures and GPU compute, points, lines, splats, terrain, labels and text.

| From | Names |
| --- | --- |
| `margoengine` | `createStage`, `Stage` |
| `margoengine/points` | `PointsPlugin`, `PointCloud`, `PointsMaterial` |
| `margoengine/sciviz` | `Figure`, `createFigure`, `colormap` |
| `margoengine/compute` | `createCompute` |
| `margoengine/lines` | `Lines`, `Line`, `LineMaterial`, `GridHelper`, `AxesHelper` |
| `margoengine/splats` | `Splats`, `parseSplat` |
| `margoengine/terrain` | `Terrain` |
| `margoengine/text` | `Text`, `TextRenderer` |
| `margoengine/labels` | `Label`, `LabelRenderer` |
| `margoengine/html` | `HTML` |
| `margoengine/controls/orbit` | `OrbitControls`, `MapControls` |
| `margoengine/cameras` | `CameraProjection` |
| `margoengine/environment` | `EnvironmentLighting`, `ColorBackground` |
| `margoengine/tween` | `Tween` |
| `margoengine/stats` | `Stats` |
| `margoengine/post/stack` | `PostStack` |
| `margoengine/post/fxaa` | `FXAA` |
| `margoengine/tonemap` | `Tonemap` |

### `margoengine/web`

Product viewers and 3D on web pages: a glTF model, studio light, orbit, HTML on top.

| From | Names |
| --- | --- |
| `margoengine` | `createStage`, `Stage` |
| `margoengine/environment` | `Environment`, `EnvironmentLighting`, `ColorBackground` |
| `margoengine/controls/orbit` | `OrbitControls` |
| `margoengine/shadows` | `Shadows` |
| `margoengine/html` | `HTML` |
| `margoengine/labels` | `Label`, `LabelRenderer` |
| `margoengine/tween` | `Tween` |
| `margoengine/post/stack` | `PostStack` |
| `margoengine/post/fxaa` | `FXAA` |
| `margoengine/tonemap` | `Tonemap` |
<!-- kits:end -->
