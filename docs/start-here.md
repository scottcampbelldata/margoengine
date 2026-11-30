# Start here

You will find the page that matches what you want to do. Every guide is short, has code you can copy, and has been run
in a real browser.

New to Margo? Do the [quickstart](../README.md#quickstart) first. It takes about five minutes and ends with a textured,
lit scene with shadows, orbit controls and click-to-select.

## I want to...

| I want to... | Read |
| --- | --- |
| Put an image on a surface, or make a surface shiny, rough or bumpy | [Textures and materials](guides/textures-and-materials.md) |
| Light a scene, add a lamp, or turn on shadows | [Lights and shadows](guides/lights-and-shadows.md) |
| Let people orbit, pan and zoom, or use Blender or SolidWorks mouse controls | [Camera and controls](guides/camera-and-controls.md) |
| Click, hover, outline, drag-select or drag meshes | [Interaction](guides/interaction.md) |
| Show a `.glb` or `.gltf` model | [Loading glTF](guides/loading-gltf.md) |
| Play a character's animation clips | [Animation](guides/animation.md) |
| Walk through a building in first person | [Walkthrough](guides/walkthrough.md) |
| Show an STL or OBJ file | [Imports](guides/imports.md) and the [loaders README](../packages/loaders/README.md) |
| Make the scene look better (bloom, SSAO, tone mapping) | [post](../packages/post/README.md), [tonemap](../packages/tonemap/README.md) |
| Add physics | [physics](../packages/physics/README.md) |
| Find a physics solver by name (cloth, buoyancy, ropes, vehicles, fracture, liquid, ocean, flocking...) | [Physics catalog](physics-catalog.md) |
| Draw text or game menus | [text](../packages/text/README.md), [ui](../packages/ui/README.md) |
| Draw terrain, water or sky | [terrain](../packages/terrain/README.md), [water](../packages/water/README.md), [sky](../packages/sky/README.md) |
| Build with voxels | [voxel](../packages/voxel/README.md) |
| Plot data or volumes | [sciviz](../packages/sciviz/README.md), [compute](../packages/compute/README.md), and the [scientific visualization and GPU compute manual](https://margoengine.com/manuals/sciviz-compute.pdf) |
| Map a task you already do in another engine | [Notes for three.js](from-threejs.md), [Babylon.js](from-babylon.md) and [PlayCanvas](from-playcanvas.md) |
| Save a scene as glTF, STL or USDZ | [exporters](../packages/exporters/README.md) |
| Use React | [React package README](../packages/react/README.md), [cookbook](react-cookbook.md) and [integration](react-integration.md) |
| Move a React Three Fiber app to Margo | [Coming from React Three Fiber](from-react-three-fiber.md) |
| Build your first React scene (texture, shadows, click) | [React: your first scene](guides/react-first-scene.md) |
| Build an editor with save, load and undo in React | [React: build the scene from a document](guides/react-scene-document.md) |
| Decide what goes in React state and what in the frame loop | [React: state or the frame loop?](guides/react-state-vs-frame-loop.md) |
| Fix a first guess about frame callbacks, `marchingCubes`, ray input or `PostStack` | [Four calls people guess wrong](guides/first-guesses.md) |
| See what the engine draws; keep the inspector from covering your buttons | [Debugging with the inspector](guides/debugging.md) |
| Ship a smaller or faster app | [Quality tiers](guides/quality-tiers.md), [limits](limits.md), [deploying](deploying.md) |
| Find a package | [Package list](../README.md#packages) and the [catalog](README.md) |
| Understand how it is built | [Architecture](../MODERN-ENGINE.md), [API overview](api-overview.md) |
| Contribute | [CONTRIBUTING.md](../CONTRIBUTING.md) |

Pages for post-processing, physics, text, terrain and plots are package READMEs today. Task guides for them are still
to be written.

## Four facts to know first

- **WebGPU.** The engine draws with WebGPU. Chrome and Edge on desktop are the most tested browsers; Firefox is partly
  tested. Where WebGPU is missing, the optional `@margoengine/webgl2-compat` layer runs the same scene on WebGL2. See
  [Browser support](../README.md#browser-support).
- **Core and stage, then optional packages.** The core and the stage together are 25,193 bytes gzip (about 25 KB). That
  is what you load before any optional package: React, models and the other packages add to it (see [limits](limits.md)).
  Shadows, glTF, physics and the rest are packages you import when you need them:
  `import { Shadows } from 'margoengine/shadows'`.
- **npm.** `npm install margoengine` installs the published 0.1.0 release. `@margoengine/optics` is not on npm. The
  1.0.0 source in this repository is not published yet. Clone it to run the examples here.
- **Units are metres, Y is up.** The same as glTF.

## When not to use Margo

- Most of your users have neither WebGPU nor WebGL2, or you need an effect that the WebGL2 layer cannot run (the
  [demo comparison](webgl2-compat-demos.md) shows what it runs).
- You need a large ecosystem of third-party plug-ins, tutorials and answers. Margo is new and has few.
- You need features the [limits](limits.md) page lists as missing.

## Next

- Stuck? A `MargoError` carries a stable `code`, and its message names the fix. The codes are listed under
  [Errors](conventions.md#errors) in the conventions.
- Found a bug in a guide? Open an issue; every code block here is meant to run as written.
