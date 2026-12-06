# Shots: offline frames for the shorts

`tools/shot` renders a scene offline, frame by frame, for the vertical shorts: 1080 x 1920 at 60 frames per second
by default, on the shot's own clock, so a slow machine gives the same frames as a fast one. Every shot renders twice
and the two renders must be identical, frame for frame. It writes PNG frames and a manifest; encoding them to an MP4
master is the next step (P2 accumulation and P3 masters in the shorts plan). How to run it: `tools/shot/README.md`.

It works on any page of the repository that draws with an engine, with no change to the page: the shot names the
page, its URL options, CSS for a clean frame and where the page keeps its engine. Nothing in it is specific to one
demo.

## The shot file

One JSON file per short. It is a cutscene document of `@margoengine/cutscene` (`format`, `version`, `duration`,
`tracks`, `markers`, `timelines`) with a `shot` header beside them, so the cutscene editor and player open it as they
are. The tracks drive the shot: the first camera track moves the page's engine camera each frame, and the whole
evaluated state goes to the page's `apply` hook when it has one.

| Header field | Default | Meaning |
| --- | --- | --- |
| `format`, `version` | required | `"margo-shot"`, `1` |
| `id` | required | Lower-case letters, digits and dashes; names the output folder and the master file |
| `kind` | `"short"` | What the shot is for: `"short"`, a vertical short, or `"long"`, footage for a long video. It sets the defaults of `size` and `fps` and the length limit |
| `seconds` | required | Length of the shot, a whole number of frames: under 60 for a short (a short is under a minute), under 1,200 for a long shot |
| `seed` | 1 | Seeds `Math.random` in the page (a 32-bit whole number) |
| `size` | `[1080, 1920]`; long `[1920, 1080]` | Width and height in pixels; the canvas must come out exactly this size |
| `fps` | 60; long 30 | Frames per second, a whole number. Long footage at 30 fps renders half the frames of 60 fps |
| `from` | 0 | Seconds of pre-roll: drawn on the shot clock and not kept, so the page's clock and the cutscene's agree |
| `tier` | `"high"` | The quality tier forced on the page (`?quality=` of `@margoengine/quality`): `high` or `low` |
| `msaa` | `null` | MSAA samples of the page's scene passes, 1 or 4, whatever the tier chooses; `null` keeps the tier's own (4 on `high`, 1 on `low`). See Capture |
| `supersample` | 1.5 | The canvas renders at `size` times this (1 to 2; 1620 x 2880 for a vertical short) and each frame is taken down to `size` in linear light. See Capture |
| `subframes`, `shutter` | 1, 0 | Sub-frames averaged into each kept frame, spread over a shutter of `shutter` degrees of the frame interval (P2). See Capture |
| `jitter` | none | `{filter, width}`: each sub-frame drawn at its own sub-pixel offset, drawn from `filter` (`blackman-harris`, `gaussian` or `box`) `width` canvas pixels wide, and the kept frame summed and resolved on the GPU; width 0 keeps the GPU sum with no offsets. Not with `moving`. See Jittered sub-frames |
| `graphicsOnly` | `false` | `true` declares a shot that draws only cards and graphics (no scene mesh). Its frames pass the per-frame contact check with 0 physical surfaces only if no visible scene mesh is drawn, and the declaration is sealed into each frame's evidence. Film code cannot declare it (`docs/architecture/film-contact-coverage.md` section 4) |
| `warmup` | 60 | Frames drawn at the first instant before frame 0, the clock held still: pipelines compile, TAA and other temporal passes settle |
| `probes` | `{}` | Named still frames, name: seconds; each is written to `probes/<name>.png`, goes on the contact sheet and gets the look checks (see Look checks) |
| `lookBounds` | `{}` | Bounds of the look checks, check name: a number (the highest) or `[low, high]`; a check left out keeps its default (see Look checks) |
| `lookFamily` | `null` | A look family of `@margoengine/headless/look` (`natural`, `animatedFeature`): its bounds apply to every check the probes can run, under `lookBounds`, which still win by name (see Look checks) |
| `probeLookBounds` | `{}` | A probe's own bounds, probe name: {check name: bound}; on that probe they replace `lookBounds` for the checks they name (see Bounds) |
| `aovs` | `[]` | Masks written beside every frame (see Masks): names the page gives through `page.aovs`, and `sky` and `water`, which the tool works out |
| `horizon` | `null` | `{y}`: the world height of the water plane that splits `sky` from `water`; needed for either |
| `moving` | `null` | `{depthScale, velocity?}`: each probe also writes the frame after it and the camera's motion to it (see Moving evidence); `depthScale` is the metres of the page's `depth` mask, which holds exp(-distance / depthScale) in an `r32float` texture; needs `depth` in `aovs`, a camera track and probes before the last frame |
| `probePool` | `null` | `{frames, step}`: the ground checks (T6 `bounce`, `shadowTint`) of each probe pool `frames` frames (2 to 400, the probe one of them) `step` kept frames apart and centred on it, for shadow interiors too small in one frame; each pooled frame also gets its precise frame (see Precise frames); frames outside a `--seconds` cut are left out |
| `subject` | `null` | `{target: [x, y, z], size}` in world metres: the point the shot is about and how big it is across, for a film pipeline's camera checks (framing, focus, the subject at a cut); `cameraFrames` and `--cameras` hand it on |
| `hour` | `null` | The page's time of day in clock hours, 0 up to 24 (18.6 is 18:36), set through `page.hour` before every sub-frame; null keeps the page's own. `--hour <h>` renders any shot at `h` into `<id>-at-<hhmm>` (`atHour` in `shot-file.mjs`), so one shot gives day, dusk and night stills (`tests/shot-file.test.js`, `tests/shot-step.test.js`) |
| `kit`, `grade`, `endCard` | `null` | Carried in the manifest for the steps that use them: scene kits (P5), the grade (P3) and the end card (P6) |
| `page.path` | required | The page to render, from the top of the repository (served by the repository's Vite dev server) |
| `page.query` | `{}` | URL options for the page (`quality` comes from `tier`) |
| `page.css` | `""` | CSS added before the page's own code runs: hide the page's text and controls, make the canvas fill the window |
| `page.engine` | required | Where the page keeps its engine, as a dotted path from `globalThis` (for example `stormLight.engine`); names only, never code |
| `page.apply` | none | A function in the page, dotted path, called with the evaluated cutscene state and `{ time, kept }` before each frame. A page still loading in the warm-up may give it later (once its asset has loaded); after the warm-up a missing hook is an error |
| `page.hour` | none | A function in the page, dotted path, called with `shot.hour` and `{ time, kept }` each sub-frame before the settings and `page.apply`: the page sets its own clock control there (its sky's hours, and whatever it drives from them, such as lamps that come on at dusk), so its frame loop draws that hour. A page still loading in the warm-up may give it later; after the warm-up a missing hook is an error |
| `page.film` | none | A function in the page, dotted path, called each sub-frame after `page.apply` and before the frame's callbacks with the exact film time `{frame, offset: {num, den}, fps: {num, den}}` (`filmTime` in `shot-file.mjs`: a sub-frame's offset is `(2k + 1) shutter / (720 subframes)` of a frame, so `shot.shutter` must be whole degrees when there are sub-frames) and `{ time, kept }`. The page sets its `FilmClock` there (`clock.at(frame, offset)`), moves its animation to `clock.time` and then its physics (`physics.advance`, `Water` and `VFX` with `clock`), so the frame draws every animation-driven body where the animation put it in this frame (KB-PHYS-FRAMEORDER1), whatever order the page added its plugins in, and a re-render or a resumed one lands on the same solver ticks (`tests/shot-film-hook.test.js`) |
| `page.shutter` | none | A function in the page, dotted path, called each sub-frame before the frame is drawn with the share of the motion since the frame drawn before that this frame blurs over (`shutterShare` in `shot-file.mjs`: its slice of the open shutter, `shutter / 360 / fps / subframes` seconds, over the time since that frame, at most 1) and `{ time, kept }`. The page sets its velocity motion blur's shutter to it (`@margoengine/post/motion-blur`, `options.shutter`), so each sub-frame blurs over exactly its own slice and the sub-frames of a kept frame join with no stepped copies of what moves more than a pixel a slice (KB-LOOK-TV-SUBSTEP1); a frame drawn alone gets the shutter, `shutter / 360` |
| `page.aovs` | none | A function in the page, dotted path, that returns `{device, textures: {name: GPUTexture}}` for the masks it draws; needed when `aovs` is set |
| `page.ground` | none | A function in the page, dotted path, `(x, z) => metres`: the camera track's heights are then above the ground, and each frame the tool adds the ground under the camera to its height and the ground under the target to the target's (`onGround` in `shot-file.mjs`); `stills.json` records each probe's camera as drawn, and `--cameras` prints `heights: 'ground'` (otherwise `'world'`). A Fauld shot uses `fauldStill.height` |
| `page.sea` | none | Open water, a page with no ground: a function in the page, dotted path, `(x, z) => metres`, the sea surface's height. The camera track keeps its world heights; the measure samples the sea where it would sample a ground (under each kept frame's camera and target, under `shot.subject`, under every piece in the scene record) and says `surface: 'sea'`. Never beside `page.ground`. The Fitzgerald storm uses `fitz.sea` (Scott, 2026-11-30: "Sea counts as ground") |
| `page.ships` | none | A page value, dotted path, `[{ name, floater }]` or a function returning it, `floater` a `@margoengine/water/ships` Floater: the measure records each ship (`ships-record.mjs`: hull length, beam and draft, waterline amidships, heading, pitch, roll, aground, and the keel at the bow, amidships and the stern with the sea over each from `page.sea`), so a rules gate can judge that she sits in the water at her draft |
| `page.seaDepth` | none; required with `page.ships` and `page.sea` | A page function, dotted path, `() => ({ device, opaque, surface, spacing, wake? })`: the scene's depth before the water, the depth with the water surface drawn in, the drawn sea's vertex spacing in metres, and optionally `wake(x, z)`, the height the Water's ship wakes add (`ShipWakes.sample`), which the guard adds to `page.sea`. The drawn-sea guard (`tools/shot/sea-waterline.js`) reads them on every still and probe frame and fails a frame whose drawn sea stands below `page.sea` at a ship's waterline; a hull lifted clear by her ride passes. The Fitzgerald storm uses `fitz.seaDepth` (tools/shot/README.md, "Drawn sea at a ship's waterline") |
| `page.overlay` | none | A function in the page, dotted path, `({ width, height }) => { width, height, rgba }`: the page's overlay (captions, title and end cards) at the frame's own size, premultiplied sRGB-coded RGBA bytes, row 0 at the top (`UiRenderer.renderLayer` of `@margoengine/ui` gives exactly this). The page is opened with `overlay=1` in its query and then draws its overlay only through this function (`UiRenderer` `layer: true`); the tool calls it after a kept frame's last sub-frame and lays it over the resolved frame before the dither (see Capture) |
| `page.ready` | none | A CSS selector that must match after the warm-up, or the shot fails asking for more warm-up |
| `page.canvas` | `"canvas"` | The canvas to copy |

`tests/shot-file.test.js` and `tests/shot-capture.test.js` check every rule; `node tools/shot/cli.mjs <file> --check`
checks one file without a browser: the page gates a render runs before it opens the page, and for a world shot (not
`graphicsOnly`) that the page's modules install the scene and scatter frame verifiers every kept frame runs
(`checkFrameVerifiers`, importing the page's engine modules in node; an unbuilt module leaves it unknown and refused).
The same Node page gate (`checkShotPage`) cannot be skipped: `queue.mjs submit` and `writeJob` run it on every shot job, film render job and `film.mjs render` script job (`checkJobPages`) and refuse the job before it reaches the queue, `render.mjs` runs it again before it opens the page, and `film.mjs render`/`assemble` before any GPU time. Besides the picture checks it imports every engine module the page uses in node and refuses a module that does not load, an imported name its package does not export, and a `page.*` hook (`engine`, `apply`, `settings`, `aovs`, `hour`, `film`, `shutter`, `overlay`, `ground`, `sea`, `ships`) the page never defines; a missing shot or film file fails closed. A `--production` take then runs a setup pass (`tools/shot/setup-pass.mjs`): the same page, warm-up and checks at 384 px for one frame, so a page that cannot set up fails in seconds before the full render; its folder is deleted either way. `tools/shot/shots/storm-light-tour.json` is the Storm Light tour as a camera track, and
`orrery-dolly.json` an 8 second dolly in to the Orrery's dome at one MSAA sample.

## The shot clock

The tool installs a driver (`tools/shot/driver.js`) in the page before any of the page's own code runs:

- `requestAnimationFrame` callbacks wait in a queue that the tool runs once per frame, each told the frame's time.
  `performance.now()`, `Date.now()` and `new Date()` read the same time. Frame `i` is at `1000 + i * 1000 / fps` ms
  (2026-01-01 for `Date`); the warm-up frames all read the first instant, so the engine's frame step is 0 there.
- `Math.random` is a seeded generator (mulberry32) from the shot's `seed`.
- Work the page starts on the GPU or the network (buffer maps, background pipeline compiles, queue fences, fetches,
  image decodes) is tracked, and after every frame the tool waits until it has all settled, together with what it
  started in turn. A readback started in frame N is always delivered before frame N + 1, and a pipeline asked for in
  frame N is always ready by then, however fast the machine is.
- The canvas is copied in the same task it was drawn in, over black, before the browser presents it. A WebGPU canvas
  is read from its own texture on the GPU (the driver adds `COPY_SRC` to the page's canvas configuration; formats
  `bgra8unorm`, `rgba8unorm` and `rgba16float`, the last clamped to 0 to 1), so a frame never depends on the
  browser compositing the canvas; other canvases (WebGL2) are copied with `drawImage`. `manifest.capture` says
  which (`gpu` or `2d`).

So the frames depend only on the page, the shot file and the machine's GPU and browser. What the driver cannot
control, a page or package must not use for anything it draws: `crypto.getRandomValues`, `setTimeout` or
`setInterval` timing, worker timing, the order atomics finish in on the GPU. The determinism check finds them.

## Capture: MSAA, supersampling, sub-frames and the dither (P2)

The default capture is one render per kept frame at 1.5x supersampling, with whatever motion blur and TAA the page
draws itself; sub-frame accumulation is for the shots that need it (fast sparks, spinning detail).

- **MSAA.** `msaa` forces the scene's samples. Core draws one sample when `globalThis.margoLow` (the light tier's
  pixel-ratio cap) is set and four when it is not, and `@margoengine/quality` sets or deletes it for the tier before
  the engine is made. The driver puts an accessor for it on the window's prototype, which answers every read whatever
  the page sets or deletes, so the count holds from the engine's creation on; the browser's pixel ratio is 1, so a cap
  of 1 changes no size. The render fails if the page draws another count than the shot's (`manifest.render.samples`
  is what core read). Use one sample for a scene with BLEND glass on NVIDIA: 4x MSAA there is not byte-repeatable
  between renders (KB5700f, KB1824, docs/limits.md), and the Orrery's dome is such glass.
- **Supersampling.** The window, so the canvas that fills it, is `size` times `supersample`, each side rounded, at a
  pixel ratio of 1. Each frame is taken down to `size` by Mitchell and Netravali's cubic at B = 5/24, C = 19/48 (each
  output pixel takes the canvas pixels within two output pixels of its centre, weighted by the cubic at their distance)
  in linear light, so a black and white pair makes sRGB 188, not 128, and the frame is as sharp at 1.5x as at 2x
  (KB-SHOT-RESOLVE1, KB-SHOT-RESOLVE2, docs/limits.md). At `supersample` 1 the canvas is kept as it is. A step that is not a whole number buys less than its sample count: 2x is the setting that takes
  one-sample speckle down. Masks are made at the canvas size, `sky` and `water` included, and taken down by the area
  filter (each output pixel takes every canvas pixel by the share of it inside its footprint; Wolberg 1990), so an edge
  pixel of a mask holds the share it covers, with an exact half rounding down to 127: 128 and above (inside, to the
  look checks) means more than half covered, so two masks that never share a sample (plants and lit ground) never both
  read inside (KB-LOOK-MASKTIE1). Effects sized in pixels (bloom and depth of field radii) see the larger
  canvas.
- **Sub-frames.** With `subframes` N above 1, each kept frame at time t draws N sub-frames at
  t + (k + 0.5) / N x `shutter` / 360 / `fps` for k = 0 to N - 1, the GPU settled between them, and averages them in
  linear light: one mechanism gives motion blur over the open shutter and averages sub-pixel detail (the
  accumulation buffer of Haeberli and Akeley, SIGGRAPH 1990). With `shutter` 0 the sub-frames share the frame's time
  and average only what changes between draws, such as TAA's jitter. Pre-roll frames draw once.
- **One 8-bit encode with a blue-noise dither.** The mean is encoded to sRGB (IEC 61966-2-1) once, adding a dither
  of under half a level from a 64 x 64 blue-noise array made by the void-and-cluster method (Ulichney 1993; blue noise
  for dithering, Ulichney 1988), each colour channel at its own offset in the tile, so slow gradients such as night
  skies keep their mean without bands. An exact 8-bit level never moves. One sub-frame of an 8-bit canvas at the
  shot's own size (`supersample` 1) is kept as its bytes are; `rgba16float` canvases always go through the encode.
- **Overlays after the resolve.** With `page.overlay` the page's captions and cards are drawn at the shot's own size
  after the last sub-frame and laid over the resolved frame by Porter and Duff's over (SIGGRAPH 1984) in sRGB-coded
  values, as the UI pass blends over an 8-bit canvas, before the dither; a pixel the overlay covers whole is its exact
  level. The upscalers draw their UI the same way, at the output size over the finished frame (AMD FSR 3's UI
  composition; DLSS Frame Generation's UI inputs at the back buffer's size). Drawn into the supersampled canvas
  instead, text went through the cubic, whose negative lobes took the dark box beside a white letter below 0 and the
  encode clipped it to black (KB-SHOT-RESOLVE3). The overlay is drawn once a kept frame, at its last sub-frame's time.

- **Jittered sub-frames (`jitter`).** Each sub-frame of a kept frame draws with the engine camera shifted by its own
  sub-pixel offset (core's `Camera.project` hook, a clip-space shift of the view-projection; the culling planes follow
  it), so the sub-frames that average the motion over the shutter also average every pixel over the filter's
  footprint: anti-aliasing of geometry, textures and shading together, from the same draws as the motion blur (the
  accumulation buffer, Haeberli and Akeley 1990; filter importance sampling, Ernst, Stamminger and Greiner, IEEE RT
  2006, https://doi.org/10.1109/RT.2006.280223). The offsets are `@margoengine/headless/accumulate`'s `subFrames`:
  Owen-scrambled Sobol points (Burley, "Practical Hash-based Owen Scrambling", JCGT 2020,
  https://jcgt.org/published/0009/04/01/) through the filter's inverse CDF, shuffled against the shutter times, seeded
  by `seed`, the same pattern every kept frame, so still edges do not shimmer from frame to frame (`jitterOffsets` in
  `render.mjs`). Pre-roll frames draw unshifted. A probe records the camera without the last sub-frame's shift.
  A jittered shot also sums and resolves on the GPU: every sub-frame's canvas adds in linear light into a float32 sum
  on the GPU (two `rgba32float` targets in turn, as float32 blending is an optional feature), and the last one runs
  `resolveFrame`'s maths there (the cubic, the mean, the encode, the overlay and the dither) in float32, so only the
  8-bit frame (and a probe's precise frame) comes back. The CPU path reads every sub-frame's canvas back and sums it
  in script, which at 7680 x 4320 was about 80 percent of a frame's time (docs/limits.md, KB-SHOT-GPUSUM1). Against
  the CPU maths the GPU's frames differ by one 8-bit code in about 5 channels in a million, where float32 and
  float64 round a value to opposite sides of a dither step (`tools/shot/test/jitter-check.mjs`; the Last Train master
  frames measured 124 of 24,883,200). `jitter: {"filter": "box", "width": 0}` is the GPU sum alone, with no offsets.

`manifest.render` records the canvas size, the supersampling, the samples core read, the sub-frames, the shutter, the
filter and the dither. The maths is `tools/shot/pixels.js`, the same functions in Node (`tests/shot-capture.test.js`)
and in the page (installed by `pixel-script.mjs`). `npm run test:shot` checks a shot that forces one sample over the
high tier, supersamples 2x and averages four sub-frames over a 180 degree shutter: the page's own `sceneSamples()`
reads 1, the canvas is twice the size, every sub-frame lands on its clock time and two renders are identical.

## Moving evidence (shot.moving)

`shimmerMoving` (T4) and `motionBlur` (T8) need the frame after the probe and each pixel's motion to it. With
`"moving": {"depthScale": 200}` each probe writes `probes/<name>.next.png` (the next kept frame, already rendered, so
nothing is drawn twice) and `probes/<name>.motion.f32` (little-endian float32, x then y per pixel, the frame's size), and
the manifest probe gets `moving: {next, motion}`, which `checkShot` reads. The motion is the camera's alone, the world
held still: the page's `depth` mask (exp(-distance / depthScale), 0 where nothing is drawn) gives each pixel's
distance, `depthFromDistance` walks it along the pixel's ray from the probe's eye (the last sub-frame's camera) to a
world point and projects it, and `reprojectionMotion` takes that point through the next frame's view-projection. A pixel
with no geometry that the `water` mask marks takes the distance to the sea plane (`horizon.y`); any other is a sky
5,000 m away. Rain, sea and cloud change between two frames on their own, so the check keeps a residue there:
`tools/shot/test/moving-check.mjs` (in `npm run test:shot`) renders the Storm Light tour at 270 x 480 with a fast camera
(12.7 px mean motion) and finds 11.4 % of pixels off by over 6 codes warped against 36.9 % unwarped.

The frame after each probe keeps its depth floats too, and the tool writes `probes/<name>.back.f32`, each pixel of the
next frame moved back to the probe the same way (manifest `moving.back`). `shimmerMoving` then leaves out the pixels
the next frame covers or uncovers by the forward-backward test of optical flow, |f + b|^2 > 0.01 (|f|^2 + |b|^2) + 0.5
pixels (Sundaram, Brox and Keutzer, ECCV 2010, doi:10.1007/978-3-642-15549-9_32; the occlusion masks of MPI-Sintel,
Butler et al., ECCV 2012, doi:10.1007/978-3-642-33783-3_44), and its detail counts them as `occluded`
(KB-LOOK-TV-SHIMMER2).

With `"moving": {"depthScale": 2000, "velocity": true}` each probe and the frame after it also read the page's TAA velocity
(the page's aovs hook gets `{vectors: ['velocity']}` and gives `textures.velocity`, an `rg16float` of uv motion, and
`jitter.velocity`, [x, y] the jitter difference in uv). The tool reads its two channels exactly at the last sub-frame,
area-means them to the frame's size (`aovs/velocity/frame_NNNN.f32`) and writes `probes/<name>.velocity.f32` (the
probe's) and `probes/<name>.next-velocity.f32` (the next frame's): (velocity - jitter) x the frame's size x 1 / fps over
the last sub-frame step, pixels over one frame (manifest `moving.velocity`, `moving.nextVelocity`). `shimmerMoving` then
leaves out a pixel whose surface, or the one it lands on, the engine moved more than half a pixel other than the camera
did (a swaying branch and the sky it leaves), counted as `animated`. A shot with sub-frames needs a shutter above 0.
Scaling the last step to a frame holds only for a camera at an even speed, so the tool also records each probe's camera
one draw before its last (`previousViewProjection` in the frame record, the camera the velocity's step began at) and
swaps the velocity's own camera part over that step for the camera's motion over the frame interval: what is left beside
the motion is the surface's own sway alone. Without it an eased camera put still surfaces 0.35 px or more off their
motion (KB-LOOK-TV-POOLFAILS1); a render made before the record has none and keeps the plain scale.

With the next frame's depth the tool also writes `probes/<name>.distance.f32` and `probes/<name>.next-distance.f32`
(manifest `moving.distance`, `moving.nextDistance`): each pixel's distance from the eye in metres, little-endian
float32 one a pixel, 5,000 m where nothing is drawn. With them `shimmerMoving` leaves out the motion blur trail of a
surface the camera alone moves over a surface at least 1.25 times as far (`PARALLAX_STEP`), a near trunk's trail over
the forest behind it as the camera runs past (KB-LOOK-TV-POOLFAILS1). With both velocities, a pixel the engine moves under half a pixel of its own (grass
swaying a quarter of a pixel a frame) is warped to where its velocity takes it, when that velocity is steady from the
frame before, like its neighbours' and on the same surface; elsewhere by the camera's motion (`checkShot` `reproject:
'camera'` keeps the camera's warp everywhere; KB-LOOK-TV-POOLFAILS1 round 5).

The page draws the mask as `r32float` (a `SceneTargets` output `{wgsl, format: 'r32float'}`). On each probe the tool
also keeps the floats, `aovs/depth/frame_NNNN.f32` and `probes/<name>.depth.f32` (little-endian float32, one per
pixel), and the motion reads those. At the frame's size each pixel takes the nearest surface its footprint covers (the
largest nearness), so a silhouette pixel never mixes its distance with the background's. The 8-bit PNG mask cannot
carry the distances: at a 2,000 m scale one code is 8 m near the eye, and ground within 4 m rounds to 255, which is no
distance, so the motion took it for sky (KB-SHOT-DEPTH8BIT1). A page that still draws the mask coarser than 32-bit
float renders, and the tool warns.

## Precise frames

Every probe also keeps its frame before the dither and the 8 bits, `probes/<name>.rgb32f` (and `frames/frame_NNNN.rgb32f`
for each frame a `probePool` pools): little-endian float32 RGB rows, sRGB coded 0 to 1, the frame's size, row 0 at the
top; the manifest names it as the probe's `precise`, and a pooled frame as `pool: [{frame, precise, aovs}]`. T6 reads
it in place of the PNG: at the dark ground of the timber-valley blowup one blue code is 0.4 b*, nine times its 0.0448
b* floor (KB-LOOK-TV-TINTRES1). Its detail gives `se`, the standard error of the value (the pixels', or with pooled
frames the larger of that and the batch-means error over the frames, Schmeiser 1982, doi:10.1287/opre.30.3.556), and
`frames`. A 1920 x 1080 precise frame is 24.9 MB.

## Look masks (penumbra, subject, lit, shadow)

The other masks the clean-frame checks read are page masks by name: list `penumbra`, `subject`, `lit` and `shadow` in
`aovs` and give their textures through `page.aovs`. `SceneTargets` (`@margoengine/post/mrt`) draws them from the sun's
shadow visibility: outputs `{penumbra: 'penumbra', lit: 'litGround', shadow: 'shadedGround', subject: 'subject'}`,
with the subject model added as `targets.add(model, {subject: true})` (its README, "Sun light and the look masks",
has the limits). `penumbra` feeds `penumbra` (T1 grain in soft shadow edges), `subject` feeds `silhouette` and
`silhouetteShape` (T5), and `lit` with `shadow` feed `bounce` and `shadowTint` (T6); `albedo-r`, `albedo-g` and `albedo-b`
(one sRGB coded channel of the surface colour each) make T6 compare like surfaces only (KB-LOOK-TV-TINTMATCH1). `over`, what is drawn over the surfaces after them (TAA's `reactiveMask`: flames, smoke, weather, water), makes T6 leave that ground out (KB-LOOK-TV-TINTRES1). `tools/shot/test/look-masks-check.mjs`
(in `npm run test:shot`) renders the test scene with `?aov=look` (Shadows on every mesh, a gltf box as the subject) at
480 x 270 with the moving evidence, and every one of those checks and `shimmerMoving` and `motionBlur` runs on the
shot's own masks: 70,136 lit, 3,476 shaded, 1,773 penumbra and 1,826 subject pixels, the frame darker inside the
shadow mask. Measured there (RTX A6000, supersample 1, default soft shadows and core lighting, no family look applied):
penumbra grain 1.78 codes (animatedFeature bound 0.7), silhouette 37.2 % (80), silhouetteShape 76.6 % (70), bounce
8.85 % (10 to 35) and shadowTint 0.20 b* (at least 3). They are the default look of a test scene, judged on a whole
film's frames, not tuned here. The Storm Light page gives none of these masks yet. A mask that marks no pixel names nothing to
measure (a landscape with no subject in frame, no shadow edge or no shaded ground), so its checks do not run: a shot
that names one of them fails it as missing (`subject pixels (the subject mask is empty)`), and no family bound fails it
(KB-LOOK-EMPTYMASK1; before, an empty subject mask read silhouette 0 % and an empty penumbra mask 0 codes of grain).

`packages/scenes/test/timber-valley-shot.html` is the shot page of the catalogue scene `timber-valley`: its URL takes the
scene's catalogue settings, it gives `geometry`, `depth` (nearness exp(-distance / 2000 m)) and the four look masks
(the terrain added to `SceneTargets`), its `apply` drives the scene's own clock (fire, sky, weather) and its `settings`
writes per-shot rows. `tools/shot/shots/timber-valley-*.json` are the scene's eight shots from `shotFilesFromScene` with
that page. The scene has no subject yet, so its subject mask is empty and the T5 checks do not run on it.

## The determinism check (P8)

Every shot renders twice in one browser, the page loaded fresh each time, and the SHA-256 of each frame's RGBA bytes
must match. A difference fails the shot naming the first frame that differs and how many do, and writes up to three
of the second render's copies to `mismatch/frame_NNNN.b.png` beside `frames/frame_NNNN.png`. A package that reads
the wall clock or orders by an atomic is a bug for its owner, fixed there with a regression test, never by loosening
the check. `npm run test:shot` proves the check catches a page that reads `crypto.getRandomValues`.

Identical frames are expected across two renders on one machine, browser and driver, not across different GPUs.

## Production renders

`--production` (`cli.mjs`, or `queue.mjs submit --production`) is the mode for footage that goes into a video: the
shot renders once in full, frames, masks, probes and look checks as always, and a second render checks the probe
frames only. That second render still draws every frame up to the last probe, each with its sub-frames, because the
page's history (TAA, anything stepped each frame) decides how a probe looks; it reads back, filters and hashes only
the probes and stops after the last one. `manifest.determinism` is then `{runs: 2, check: "probes", checked: [the
probe frames], identical}`, and a probe that differs fails the render as before, naming its frame. A production
render needs probes; one near the end makes the check cover the whole shot. The full double render stays the default
and is what tests and new shots use: a page that goes wrong only between probes is caught there.

`npm run test:shot` (case 6) checks a production render of the test scene: probes 0 and 24 identical, the second
render drawing the warm-up and frames 0 to 24 only, and a page reading `crypto.getRandomValues` still failing on a
probe frame.

### The per-frame contact check (`tools/shot/physical-frame.mjs`)

Every kept frame of a shot that is not `graphicsOnly` runs the package verifiers the render realm imported itself, by
the URLs the render server serves them at (`packageVerifierUrls`): the scene contacts (`@margoengine/gltf/physics`),
every drawn scatter instance on the ground (`@margoengine/scatter/contact-check`, always) and production water when
the page drew it. Each global must be its package's own function. A floating or unbound scatter, a hero mesh off its
stem or zero instances checked while some were drawn stops the render (docs/architecture/film-contact-coverage.md).

### The picture page check (`tools/shot/film-contact-source.mjs`)

Before any pixel is produced the page and every module it loads are checked. The page markup is inert; film scripts are ordinary code, but film-local contact work (colliders, joints, geometric queries, contact decisions, pass flags) is refused with no exemption, as AGENTS.md "Physical contact in every film" requires (the rule list is in `tools/shot/package-picture.mjs`). `<a>` is accepted only as a plain relative back link. The page may
use a fixed set of elements (layout, `script`, `style`, and inert player controls: `p`, `span`, `button`, `input`,
`output`, `label`, `a`) with a fixed set of attributes (`role`, `aria-*`, `min`, `max`, `value`, `step`, `for`, `hidden` among them); event
attributes and everything else are refused. `<link>` is accepted only as `rel="stylesheet"` with a local `.css` `href` (no scheme, no
`//`) and no other attributes. The stylesheet is read, hashed into the same source record as every other checked file
(a changed stylesheet makes cached footage stale), and refused if it holds `url(`, `@import`, `image-set` or a backslash escape,
the same rule as an inline `<style>`. A missing stylesheet fails. Any other link (preload, icon, module, external) throws.
## Film production workflow

Start each film with the [four-step production workflow](../tools/shot/README.md#film-production-workflow).
The film planner prints the steps and shows the exact one-minute review blocks.
`film.mjs render` checks the opening, middle, closing and a short moving proof before rendering an uncached shot.
Set `proofAt` on a film shot to check a critical action at that many seconds into the shot. The default is the
midpoint. The checks run before draft renders too. Review the stills and moving proof at full and phone size.
The render and assembly
commands accept `--block <n>` to work on one block at a time. Each block uses the matching interval of the
full mix and the same source verification as the complete assembly.

## Films: the shot cache

A long film is many shots. `tools/shot/film.mjs` renders each shot of a film once into a cache folder and builds the
master from the cache, so a change renders only the shots, and inside a shot only the frames, it changed.

**The film file** (`margo-film`, version 1): `id`; `folder`, the film's folder under Renders (default `id`); `library` (optional), the asset-library files the page loads, a folder ending in `/` covering what is inside it: `film.mjs render` refuses before any GPU time when one is missing from the library the machine serves, and fails a shot that loaded a library file the list leaves out; `master`, the shot file whose header every shot renders with (size,
`supersample`, `msaa`, `subframes`, `shutter`, `jitter`, tier, seed, page); `draft`, header fields the draft overrides
(default `{"size": [1920, 1080], "supersample": 1, "subframes": 1}`, one sub-frame, no jitter); `shots`, each
`{name, seconds, query}`, the page with `query` added (a film page's `?shot=<name>`) from its own 0 to `seconds`; and
`cut`, the edit, each `{shot, from, to}` in that shot's own seconds.

**What a revision costs**, in plain words:

1. Change anything: the film's code, a model, a texture, an engine package, the shot tool, the master's settings.
2. `node tools/shot/film.mjs plan <film.json>` says, before anything renders, which shots the change touches, which
   files of each changed, and the most it can take on this machine (each shot's measured seconds a frame).
3. `node tools/shot/film.mjs render <film.json>` renders the touched shots. Each first renders a fast draft (1080p,
   one sub-frame, about a seventh of a master frame) and hashes every frame. A frame whose draft hash is the one in the
   cache did not change, so its master frame stays; only the frames from the first to the last that changed render
   again at master quality, with the frames before them drawn as pre-roll so the shot's history is the same. A change
   that moves no pixel of a shot (a comment, a package the shot does not use, a model it never shows) costs that
   shot's draft and nothing more. A change to the master's settings or to the shot tool's pixel code renders the
   whole shot again, as a draft cannot show it.
4. `node tools/shot/film.mjs assemble <film.json>` lays the cut's frames end to end (hard links, no copies) and
   encodes the master once, with every check of the master encode. `--draft` assembles the drafts: the whole cut at
   1080p for review. `render --draft` renders the drafts alone, no master frame (a first review of a whole cut); a
   shot's draft is kept while its draft shot file, the shot tool and its files are unchanged, and the master's state
   is left as it was.
5. **Only current shots go out** (Scott, 2026-12-02: never assemble or send a cut whose shots were rendered before a
   fix that touches them). `assemble` refuses, naming each shot and its changed files, when a shot of the cut is not
   current: its key (the bytes of every file its page loaded, engine package modules and assets alike, its shot file
   and the shot tool) differs from the files now (`staleShots`). A change to a package or asset the shot never loaded
   does not touch it. Every encoded footage file gets `<file>.inputs.json` beside it (what it was rendered from: an
   assembly's shots' recorded inputs, or the files a shot render's page loaded, hashed by its `--encode`), and
   `film.mjs edit` refuses footage whose record is missing or no longer matches (`staleFootage`), so a graphic or
   asset explainer rendered before a fix renders again before the cut is joined.

**Trims, reorders, a new edit, narration, music and sound** change only `cut` (or the sound, which is mixed after the
picture): no shot's key changes, nothing renders, and `assemble` makes the new master. A shot is rendered whole, so
every cut inside it has handles: moving a cut point within the shot needs no render. A cut cannot reach before a
shot's 0 or past its end; a shot that needs more room is made longer in the film's page.

**The key** of a shot is a SHA-256 of its shot file, the bytes of every file its page loaded on its last render (the
film's code, the engine packages, every model and texture of the asset library, as `manifest.loaded` lists them), the
shot tool's pixel code (`PIXEL_TOOL_FILES`) and the browser's version. `plan` hashes those files again and names the
ones that changed.

**The grade cannot move to assembly.** Margo's tone map and grade (`@margoengine/tonemap` AgX and `Grade`) run inside
each sub-frame, before SMAA and before the sub-frames are averaged: a sub-frame's edges are smoothed and its motion
averaged in display values. Keeping scene-linear frames and grading at assembly would grade the average instead of
averaging graded sub-frames, and SMAA would run on another picture; the master would change (a tone curve of a mean is
not the mean of the tone curve), so the cache keeps the finished 8-bit frames and a grade change renders its shots
again. What does not change pixels (the cut, the sound, captions laid over the encode) never renders.

**Where the cache lives.** With the film's renders on the NAS: `<MARGO_RENDERS>/<folder>/cache`, `MARGO_RENDERS` the
films' Renders folder (on Windows a UNC path, which an SSH session reaches as well as the desktop) and `folder` the
film file's folder name (default its `id`, for example `"Last Train"`); `--cache` names another. Without either the
tool stops rather than fill a machine's own drive. A 3840 x 2160 master frame is a 10 to 14 MB PNG: about 300 GB for
a 20-minute film at 24 fps, beside 4 GB for its 1080p drafts. The render machine reads and writes the cache over the
network; a frame a second is about 14 MB/s.

**Several renders, several machines.** `--shots a,b` renders only those shots, so two or three renders on the A6000
(48 GB holds several) or several machines take a share of the shots each, every one into its own copy of the cache;
copy the finished shot folders into one cache and `assemble` there. A shot folder is whole on its own (its frames,
manifest and `state.json`), and shots never share frames, so nothing needs merging.

**A rented Linux GPU (the fallback for one final master, never for revisions).** Untested here: no Linux NVIDIA machine
was at hand. What it needs, from Chrome's own guide to headless WebGPU on Linux
(https://developer.chrome.com/blog/supercharge-web-ai-testing, https://developer.chrome.com/docs/web-platform/webgpu/colab-headless)
and Chromium's server-side guide
(https://chromium.googlesource.com/chromium/src/+/main/docs/gpu/server-side-headless-linux-chrome-with-gpus.md): an
NVIDIA driver whose Vulkan ICD is installed (`vulkaninfo --summary` lists the GPU; Google's Colab note had to install
the matching driver packages before Chrome saw a T4); Chrome or Chromium with `--headless=new --use-angle=vulkan
--enable-features=Vulkan --enable-unsafe-webgpu --disable-vulkan-surface` (passed through `BROWSER_ARGS`, JSON, to
`scripts/browser.js`); in Docker, the NVIDIA container runtime with `NVIDIA_DRIVER_CAPABILITIES` including `graphics`
(compute alone exposes no Vulkan; one report on the ANGLE list still saw Vulkan off this way, so check `chrome://gpu`
first); Node, `npm ci`, `npm run build:packages`, the asset library at `MARGO_ASSET_LIBRARY` and ffmpeg. Before
paying for hours, render one shot's first second there and compare its frame hashes with the A6000's: another GPU,
driver or Chrome version can change pixels, which every frame's key (the browser) would then show. How many GPUs a
12-hour master needs is frames x seconds a frame / 43,200 s, the seconds a frame measured on that GPU (on the A6000,
docs/limits.md).

`tests/shot-film-cache.test.js` checks the film file, each shot's master and draft shot files, the key, which frames a
draft says changed and the cut's frames.

## Stills and cameras

`node tools/shot/cli.mjs <shot> --stills [--out <dir>]` renders a shot's stills: its probe frames only, as
`<out>/<probe>.png` with `<out>/stills.json` (format `margo-shot-stills`: the shot's sha256, each probe's kept frame,
file and frame sha256, the adapter, and `work`: the GPU work its last sub-frame encoded, counted by
`tools/shot/work-count.js` as `{draws, instances, vertices, indirect, texels, bundles, dispatches, workgroups}`, with
vertices as vertex or index counts times instances, texels as every texture bound to each draw, and indirect draws
counted without their GPU-held sizes). It is one render with the probes as its only captured frames (`shootStills` in
`tools/shot/stills.mjs`), so every frame up to the last probe is still drawn with its sub-frames and each still is
the frame a full render keeps there; nothing else is written, so a stills run is never footage. A film's storyboard
is these stills, judged and approved before any motion render (the channel-films stills gate fingerprints the shot
file and holds the motion capture until every still is approved). It needs probes.

`node tools/shot/cli.mjs <shot> --stills-look --out <dir>` runs the production image checks on those same
captured probes and their masks, using the shot's normal look bounds. It also writes `look.json`, `look.md`
and `look.png`. A failed picture returns exit 3, so a team can stop before full capture, exact replay and
encoding. Use the full render when a shot requests moving or pooled checks. A passing still report covers
only the captured probes. Full frame contact verification, replay and encode checks still run in production.
The reported grain metric uses the same Immerkaer estimator as the production render.
[Immerkaer, 1996](https://doi.org/10.1006/cviu.1996.0060)

`--cameras` prints, as one JSON line and with no browser, the camera of every kept frame (`cameraFrames` in
`tools/shot/shot-file.mjs`): `{id, fps, frames, size, subject, cameras: [{frame, time, position, target, fov,
roll}]}`, the camera track read at each frame's clock time as a render reads it, pre-roll skipped, `time` from the
first kept frame, `fov` in degrees and `roll` in radians. A film pipeline's camera checks read it instead of a
render. `--stills`, `--stills-look`, `--cameras` and `--measure` each stand alone. Combining modes returns exit 2.

Each still in `stills.json` carries its `luma`, the mean display luma of the PNG (Rec. 709 luma of the coded sRGB
values, 0 to 1; ITU-R BT.709-6). A shot that names `shot.stillLuma: [low, high]` (default null) is the range its time
of day's stills must land in: a still outside it is a broken exposure, so the run writes every still and `stills.json`
(with `faults`, one line a still) and then fails, exit 1, before anyone judges a picture (`stillLumaFaults` in
`tools/shot/stills.mjs`). The Fitzgerald shots set dusk 0.06 to 0.40 and night 0.03 to 0.30
(`examples/fitzgerald/shots.mjs`); its round 14 dusk stood white at 0.86 to 0.92 (KB-FITZ-DUSKWHITE1).

`stills.json` also names, as `loaded`, every file the page loaded from its own origin while it rendered (URL paths:
repository files and `/asset-library/` models and maps), so a film pipeline can tell when a model, map or module a
still depends on changed after the still was made.

## Measure

`node tools/shot/cli.mjs <shot> --measure` loads the shot's page and draws its warm-up exactly as a render does,
captures nothing, and prints one JSON line (`measureShot` in `tools/shot/measure.mjs`, format `margo-shot-measure`):
`{id, heights, near, far, errors, adapter, cameras: [{frame, ground}], subjectGround}`. `near` and `far` are the page engine's
camera clip planes in metres; with `shot.page.ground` each kept frame's `ground` is `[under the camera, under the
target]` from the page's ground function, `subjectGround` the ground under `shot.subject`, and `heights` is `'ground'` (the track's heights are above it), otherwise
`ground` is null and `heights` is `'world'`. With `shot.page.sea` in its place the same samples are the sea's and `surface` is `'sea'` (`'ground'` with a ground, else null); `ships` is the `shot.page.ships` record, else null. A film pipeline's rules gate reads it before any still is made: camera
height over the ground, the near clip and the page loading with no error on the current build. It exits 1 naming
the page's error. It writes no picture.

The measure (`version` 2) also carries `loaded`, every file the page loaded from its own origin (URL paths, as a
stills render records them), and `scene`, the scene record a film pipeline's scene audit judges
(`tools/shot/scene-record.mjs`). The record is read from the page engine's own scene graph after the warm-up, never
from a report the page writes, so every page gets it with no page code (the record's own `version` is 2):

- `lights`: the scene's sun (`direction`, `intensity`, linear `colour`) and ambient (`intensity` and the colour of
  the ambient term, the sun colour times `scene.lighting.ambient`), each with its correlated colour `temperature` in
  Kelvin by McCamy's cubic (null for a neutral grey or black colour). Then the local lights of every plugin that
  lists them in `list` (`Clustered` keeps the lights last given to `setLights` there): `kind` (`point` or `spot`),
  `plugin`, `position`, `direction` and `outerAngle` of a spot, `range`, `intensity` in candela (`units`, the
  `@margoengine/clustered/units` convention of glTF `KHR_lights_punctual`), `decay` (2 is inverse square),
  `radius` (the source size), `castShadow` (true with `castShadow` or an integrated `shadow`), `colour` and
  `temperature`.
- `plugins`: every plugin attached to the scene, in attach order: `name`, `enabled` when the plugin has one, the
  plain values of its `options` (or `settings`) object two levels deep, lists of plain objects such as a terrain's
  `layers` included (a function option reads `'function'`), the GPU textures it keeps in a `textures` field (an
  array, a map or a plain object such as a terrain's heightmap and weights) with their size, format, `usage`,
  `attachment` (true when the usage holds `GPUTextureUsage.RENDER_ATTACHMENT`, 0x10: a pass's render target, not a
  texture asset; null when the GPU object gives no usage) and `key` (the plain object field that holds it), and the
  `effects` of a post stack, each recorded the same way. Post strengths (bloom, tonemap exposure, vignette, grain
  and fringing, lens flare), the depth of field lens (`dof`: `aperture`, `focalDistance`, `focalLength`), fog, sky and terrain extents are read from here.
- `meshes`: every mesh of the scene with geometry or a glTF model behind it (a group node with neither is not a
  mesh): `name`, `visible`, `kind` (`core` or `model`), `file` (the URL path its glTF was loaded from on the page's
  origin, decoded; null for a core mesh or a model parsed from memory), `uvSpan` (how many times texture
  coordinate 0 repeats over the mesh, per axis; null without one), `vertexColours` (a primitive has `COLOR_0`),
  `openEdges` (edges of exactly one triangle with vertices welded by position, so a UV seam is not open; null over
  2,000,000 triangles), `triangles` (instances counted), `vertices`, `lods` (the levels of its `MSFT_lod`, 1 without),
  `tangents` (true when every primitive that draws a normal map has a `TANGENT` attribute; null for core meshes),
  `materials` (indices into `materials`), `bounds` (world box, metres) and `ground`, the page ground under the box's
  base at its centre and at four points `GROUND_STEP` (0.5 m) out toward its corners (null without
  `shot.page.ground`).
- `materials`: core and glTF materials by identity: base `colour`, `roughness`, `metalness`, `doubleSided`,
  `alphaMode`, `ior` and `specular` (`KHR_materials_ior` and `KHR_materials_specular`, glTF defaults 1.5 and 1), the
  glTF `extensions` it uses and its `maps` (slot, `scale` from `KHR_texture_transform`, texture size, GPU format and
  label). The values are the ones the
  model draws with, so a change made in code after loading is what is measured.
- `drawCalls` and `visible`: the scene's counts of its last drawn frame.

Sources: C. S. McCamy, "Correlated color temperature as an explicit function of chromaticity coordinates", Color
Research and Application 17(2), 1992, https://doi.org/10.1002/col.5080170211; The Khronos Group, glTF 2.0
specification (metallic-roughness material, alpha modes, TANGENT and MSFT_lod), https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html;
KHR_materials_ior and KHR_materials_specular, https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos;
W3C, WebGPU, GPUTextureUsage (section 6.1.2), https://www.w3.org/TR/webgpu/#typedefdef-gputextureusageflags.

## Masks (AOVs)

A shot that lists `aovs` writes one 8-bit grey PNG per mask beside every kept frame, `aovs/<name>/frame_NNNN.png`,
for the look checks (P4): sky clipping is measured inside the sky mask, foam edges inside the foam mask, seams along
the water line. Masks are part of the determinism check: each mask's grey bytes are hashed, and a mask that differs
between the two renders fails the shot (`difference.reason` `"aovs"`, naming the mask) even when the frames match.

- **Page masks.** After each kept frame the tool calls the page's `page.aovs` function, which returns the GPU device
  and a texture per mask, for example `SceneTargets` outputs of `@margoengine/post/mrt`. The tool reads each
  texture's first channel (or its depth, for a depth format) with a blit of its own into an r32float texture, so any
  single-sample 2D float, normalised or depth texture with `TEXTURE_BINDING` usage works, and maps 0 to 1 onto 0 to
  255 (NaN and below 0 are 0). Row 0 is the top of the frame, as in the frame PNGs.
- **`geometry`** is the page's mask of drawn surfaces (1 where a surface is drawn). The sky and water masks need it.
- **`sky` and `water`** are worked out by the tool: a pixel with no geometry (below 128) is `water` when the view
  ray through its centre, from the engine's camera (a perspective camera, vertical `fov` in degrees), meets the plane
  y = `horizon.y` in front of the camera, and `sky` when it does not. Sky, water and geometry split every pixel
  exactly once. The plane is flat: a wave crest above the mean level that hides the sky near the horizon counts as
  sky, which shows in the look checks as a few rows at the horizon at most in a heavy sea.
- **`depth`** and other masks are whatever the page writes; Storm Light's is nearness, exp(-distance / 200) over its
  geometry (1 at the eye, 0 where none is drawn).

Storm Light (`?aovs=1`) gives `geometry` (headland, lighthouse and boat above the sea; rock under the sea counts as
water, since the sea covers it) and `depth` from one `SceneTargets` pass, so its tour shot writes `geometry`,
`depth`, `sky` and `water`. A `foam` mask needs `@margoengine/water` to hand out the foam it draws (its per-view
foam history is private today), recorded in `docs/limits.md`.

Each probe also gets its masks, `probes/<name>.<mask>.png`, and each frame record in the manifest gets `aovs`:
name to `{file, sha256, mean}`, where `mean` is the share of the frame the mask covers (0 to 1).

A kept frame of more than one sub-frame (`subframes`, the shutter's motion blur) is their mean, so its masks are too:
every sub-frame's masks add into a half-float target with weight 1 / `subframes`, and each pixel of the mask is the
share of its area and of the open shutter that mask covered. A pixel the camera swept from shade into sun reads between
0 and 255 in both `lit` and `shadow`, as its frame mixes both. `sky` and `water` are worked out from the mean `geometry`
with the last sub-frame's camera, and a mask read exactly (`depth` of a moving probe) keeps the last sub-frame's
floats, the frame the probe's `viewProjection` is of (KB-SHOT-SHUTTERMASK1).

- **`sky-coverage`** is the sky's own record of where it drew (KB-HEARTH-CLIP1). A shot with probes and no `sky` mask
  switches on `coverage` on the page engine's sky (`@margoengine/sky`, the scene plugin with a `coverageTexture`)
  before its frames are drawn, and reads that texture after each probe frame like a page mask: 1 where the sky shows,
  0 where geometry is in front of it. It is the sky's full-screen draw repeated against the frame's depth with the
  same test, so it holds under a PostStack, which draws the scene into a depth of its own (a view target's depth read
  100 % sky on cabin-window-snow, so that approach was dropped). The frames do not change. Only the probes carry it
  (`probes/<name>.sky-coverage.png` and the probe frame's `aovs`), it is part of the determinism check, and the
  manifest's `skyCoverage` says whether the probes have it. A page with no such sky gets none, and a shot file may not
  list `sky-coverage` itself. Measured on the RTX A6000 (1080 x 1920, 1.5x): cabin-window-snow's sky is 18.1, 15.0
  and 11.6 % of the frame at open, mid and close; the cabin-hearth-kettle probes have no sky in view (0 sky pixels).
  It covers what the sky draws, not what is drawn over it afterwards without depth (snow flakes, glass), and pixel
  gaps in a mesh show as sky because the sky does show through them (the cabin's log seams, seen through its window). `npm run test:shot` checks it on the test scene
  (case 7: the exact complement of the page's geometry mask, the same on both renders) and on the three real shots at
  270 x 480 (tools/shot/test/sky-coverage-check.mjs); `node packages/sky/test/features-check.mjs coverage` checks the
  record itself under a PostStack, WebGPU and the compat layer.

## Scene settings per shot

A shot header may name a catalogue scene and its own settings, so each shot has per-shot control of every package look (Scott, 2026-11-17: "I want to keep per shot control"). `shot.scene` is a name from `@margoengine/scenes`; `shot.settings` is `{target: {row: value | {keys: [{time, value, ease}]}}}`. A target is a name from the scene's `info.targets`, bound to one package settings entry (`weather` to `@margoengine/weather/settings`; an entry that exports more than one `*_SETTINGS` table gives the one named after its package, `WEATHER_SETTINGS` here; write `entry#NAME` for another), and the rows are that package's own, so nothing is copied. A plain value holds for the whole shot; keys are at shot seconds (the shot's own clock starts at `shot.from`) and move a number through the key's ease (`linear`, `in`, `out`, `inOut`), a colour per channel in linear RGB, a gradient stop by stop when both keys have the same stops; a choice, a null and a gradient with other stops step at each key; before the first key and after the last the nearest key holds. Only `live` rows can be keyed; a row that is not live may only be held (its value goes in with the first frame, in the warm-up). `shot.page.settings` names the page function (`margoShot.settings(values, {time, kept})`) that writes `values` through each package's own apply function before `page.apply` each sub-frame, so a row left out is the scene's look and a cut starts the next shot from it again.

`node tools/shot/cli.mjs <shot> --check` and every render check the block first, with the packages' own rules (`checkShotSettings` of `@margoengine/scenes/shot-settings`) against the shot's own length, and refuse with the target and row named: an unknown scene, target or row, a value out of range, a null on a row that is not nullable, a keyed row that is not live, key times that do not rise or leave the shot, an unknown ease. `--seconds` renders the first seconds of a shot and keeps its authored length as `shot.fullSeconds` (`firstSeconds` in `tools/shot/shot-file.mjs`), so the keys are checked against the whole shot and a key past the cut still shapes the rows before it (KB-SHOT-SECONDS-KEYS1; before, a shot keyed past the cut refused). `shotFilesFromScene(info, {page, tracks})` in `tools/shot/scene-settings.mjs` writes one shot file per entry of `info.shots` (length, settings, id), around the camera tracks the caller gives, so a shot is authored once. The per-frame writes on the GPU (cuts, seeks, frame rates, a set row surviving a weather drive) are the scenes plan's push 15.

## Look checks (P4)

After a render whose shot names probes, the tool runs the look checks of `@margoengine/headless/look`
(`tools/shot/look.mjs`, `checkShot`) on each probe: its frame, its masks and the camera core drew it with, against the
shot's `lookBounds`, under the bounds of its `lookFamily` when it names one (`animatedFeature` holds the T1 to T8 clean-frame bounds; a probe can also carry `moving: {next, motion}` for the moving-camera checks, which `shot.moving` makes the tool write, see Moving evidence: packages/headless/README.md, Look checks, lists every check, its unit and default bound). It
writes beside `manifest.json`:

- `look.md`: the table, failures first, one row per probe and check (value, bound, pass).
- `look.json`: the same as data (`format: "margo-look-report"`, `pass`, `probes[].results`).
- `look.png`: a contact sheet of the probes, each framed green or red and labelled with what failed.

Each failing check also prints one line, `look check failed: <probe> <check>: <value> <unit>, bound <low> to <high>`.
A failed look check exits 3 (the frames and the master are kept, for a look by eye); a failed render or master still
exits 1. A check named in `lookBounds` that does not exist, or whose input the tool does not write, fails naming
what it needs. The shot file check refuses both before a render starts: an unknown name, and `nan`, whose float frame
the tool does not write (the Cabin Hearth shots asked for it and failed every probe of all five renders).

- **Camera.** Each probe frame records `viewProjection`, the column-major view-projection core computed for that
  frame at the canvas's aspect (WebGPU depth), in `manifest.probes.<name>`, so `horizonSeam` measures the step at the
  analytic horizon where the `sky` mask meets it (with no sky mask the check is left out: an interior's line runs
  across walls, and Cabin Hearth's mantel read as a 15.8-code seam until 2026-11-14). A shot that averages sub-frames records the last sub-frame's. `npm run test:shot` checks it equals
  the matrix a core `Camera` makes from the cutscene's camera at the probe's time.
- **Masks.** `sky` limits `skyClip`, `grain` and `lights` to the sky and gives `horizonSeam` its columns, and `water` gives `waterSeam` its line. A
  sky mask with no sky in view passes those checks and says so: `pass (measured 0 sky pixels)` in look.md and
  `empty` in look.json. Without a page sky mask `skyClip` measures inside `sky-coverage` when the probe has it, and
  the whole frame when it does not. `lights` uses actual sky coverage to separate celestial discs from bright surfaces.
  The geometry region still counts clipped light cores. `grain` and `horizonSeam` use only the authored `sky` mask.
  look.md lists under
  its table which mask each probe's `skyClip` measured inside (`sky`, `sky-coverage` or the whole frame), and each
  look.json row has it as `mask`. cabin-hearth-kettle failed `skyClip` 0.5 at every probe over the whole frame (1.29,
  2.16 and 4.78 %: the flames and the kettle's glint) and passes inside its coverage, which holds 0 sky pixels; the
  orrery has no sky, so its rows are unchanged (`skyClip` 0.651, 1.59 and 1.94 %, `lights` 2, 5 and 9). No
  `dark`, `foam`, still, float, compat or reference input is written yet, so `crush` counts the whole frame and those
  other checks are left out (docs/limits.md, Look checks).
- **Bounds.** A shot sets its bounds from its own measured probes, never by guesswork. `orrery-dolly.json` has no
  masks, so its checks read the whole frame: measured on the RTX A6000 (a182e4465), the sun lamp clips 0.65, 1.60 and
  1.94 % of the frame at open, mid and close (`skyClip` 2), the lamp and the lit planets count 2, 5 and 9 discs
  (`lights` [2, 9]) and the unlit ceiling corner at open is 4.07 % black (`crush` 4.1); the other checks pass at
  their defaults (`horizonSeam` measured 0 to 0.51 codes before it needed the sky mask; with no mask it is now left
  out). The Cabin Hearth shots that look into the room (`cabin-push-in`,
  `cabin-hearth-kettle`, `cabin-long-hearth`, `-kettle` and `-through`) count three intended lights, the window
  lantern, the fire and the kettle's glint (3 discs on the push-in's window, through and hearth probes on the A6000),
  so their `lights` bound is [0, 3]. A bound that holds for some probes only goes in `probeLookBounds`, under the
  probe's name; it replaces the shot's bound for that check on that probe, and the other probes keep the shot's.
  Storm Light's tour counts its real lit windows, lamps and lantern: `lights` [2, 4] on climb and west, [1, 4] on
  gallery (one lantern through a lattice), which face them, and [0, 0] on open and strike, which look away from them (0 discs each); one shot-wide [0, 4] would
  let a lost lamp pass. Its other checks keep their defaults. Measured on the RTX A6000 (2026-11-16, with the far-air
  fog): climb 4, west 3 and gallery 1 disc. The gallery's one is the lantern seen through the lantern room's lattice;
  the render before the far-air fog counted 2 there because a lattice bar cut the same glow into two parts (the crops
  are the same to the eye), so the gallery's bound is [1, 4] (coordinator ruling, 2026-11-16 03:15); the shot file
  carries the reason in `probeLookBoundsReason`.

`tests/shot-look.test.js` runs `look.mjs` on made-up probes with no browser: the three files, a crushed flat probe
failing by default and passing once `lookBounds` widens it, the horizon check from a view-projection and an unknown
check name failing, and a probe's own `lookBounds` replacing the shot's for the checks it names on that probe only.

## Limits

A shot renders from its first frame to its last in one run: nothing pauses it and no option limits its time. The queue runner ends a job only as hung, after 12 hours, with its child processes. It also ends a job whose log gains nothing for 30 minutes (`QUIET_MINUTES`), so every long step prints its progress: each ffmpeg encode (a shot's master, a whole-film assembly, an edit) runs through `tools/shot/ffmpeg-run.mjs`, which reads ffmpeg's `-progress` output and logs `encode <file>: frame N of M` at least once a minute while frames advance, and nothing when they stop, so a stalled encode still trips the watchdog (draft 02's two-hour assembly was ended at 23 % before this, 2026-12-02). Each captured frame writes `progress-a.json` and `progress-b.json`, so a render that crashed or hung can be run again with the same command and goes on from its last captured frame. Waiting for a free page has its own limit, and every wait that ends one says what it waited for. Loading the page and waiting for it to ask for a frame stop at 180 s, or at once when the page reports an error (an uncaught exception or a console error): the tool then fails naming it (KB-SHOT-FAILFAST1), instead of waiting out the limit for a page whose module threw.

## Output and the hand-off to encoding

Output goes to one folder per day: `<MARGO_SHOT_OUT, else test-results/shots>/<YYYY-MM-DD>/` (`--day` picks the day).
In it:

- `<id>/frames/frame_0000.png` and on: the kept frames at `size`, numbered from 0, 8-bit sRGB, as
  `@margoengine/headless/video`'s `imageSequence` names them.
- `<id>/manifest.json`: `format: "margo-shot-frames"`, the shot header, `size`, `fps`, `seconds`, `frames`, and
  `files` (each frame's `index`, `time`, `file` and `sha256`), the adapter and browser, `determinism`
  (`runs`, `identical`, and `difference` when they were not), `render` (see Capture), `probes` (each `frame`, `file`,
  `aovs` and `viewProjection`), `contact`, `aovs` and `output`.
- `<id>/look.md`, `look.json` and `look.png`: the look checks of the probes (see Look checks).
- `<id>/aovs/<name>/frame_0000.png` and on: the masks of each frame (see Masks), when the shot lists `aovs`.
- `<id>/probes/<name>.png` and `<id>/contact.png`: the probe frames, and a sheet of them at a quarter size (eight
  frames spread over the shot when it names no probes).

The encoder (P3, below) reads `manifest.json`, encodes `files` in order at `fps`, and writes `output.master`
(`<id>.mp4`) in the day's folder: vertical, under 60 s, with no audio track (`output.audio` is false). The variation
system writes `output.caption` (`<id>.txt`: title, caption, hashtags) beside it.

## Master encode, colour and checks (P3)

`node tools/shot/review.mjs phone <master.mp4> --out <phone.mp4> --max-mb 30` verifies the master before
transcoding it. The review copy must preserve the master's duration, stay under the requested size, and place the
MP4 index before its media for fast start. Its signed `.inputs.json` records the master digest alongside the
review copy's digest, so the NAS copier checks the derived video with the same delivery verifier.

A standalone shot rendered by a pinned job records its engine baseline and environment in the frame manifest.
Those values are part of the authenticated frame evidence and pass into the signed encode record. An edit of
those takes rejects mixed snapshots and differing recorded environments before encoding.
Every footage ID named by the edit must identify at most one MP4 under `--footage`. If two folders contain
the same take name, the edit reports both paths so the intended version can be selected explicitly.

To play high-speed footage in slow motion, add `sourceFps` to its span. In a 24 fps edit,
`{ "footage": "impact", "from": 0, "to": 1, "sourceFps": 120 }` plays for five seconds, with one captured frame
per output frame. Choose `from` and `to` on whole source frames. The edit's `seconds`, its `--to` preview boundaries,
and a fallback span's required length all follow the playback clock. The encoder verifies the declared source frame rate
against the decoded stream before re-clocking it through [FFmpeg's timestamp filters](https://ffmpeg.org/ffmpeg-filters.html#setpts_002c-asetpts).

`node tools/shot/encode.mjs <frames folder>` (or `cli.mjs ... --encode` right after the render) makes the master with
the ffmpeg the machine has, kept outside the repository (`MARGO_FFMPEG`, else `ffmpeg` on the PATH; ffprobe is the
one beside it), and writes its report to `<frames folder>/encode.json`. It refuses a render whose determinism check
failed. The grade is not the encoder's: AgX and the kit's `Grade` run in the page (`@margoengine/tonemap`).

- **The master.** H.264 High in MP4, 1080 x 1920 at the shot's fps, `-crf 12` (near visually lossless; a busy
  short comes out at tens of Mbps), the rest of YouTube's recommended upload settings (YouTube Help, "Recommended upload encoding settings":
  support.google.com/youtube/answer/1722171): progressive, CABAC, a closed GOP of half the frame rate (30 frames for the
  60 fps shorts, 15 for 30 fps long footage; `gopFrames(fps)`) with no extra keyframes at scene cuts, 2 consecutive
  B-frames (`-bf 2`), 4:2:0, moov before mdat (`+faststart`). A master is silent unless it is given the film's mix
  (`--audio`, `output.audio`): one AAC-LC track at 48 kHz stereo, 384 kbps, cut or padded to the picture and read back by the `audio` check; `film.mjs edit` joins an edit file's footage with the mix the same way. The RGB frames go to Y'CbCr by the BT.709 matrix at limited range, and the frames
  themselves are tagged BT.709 primaries, transfer and matrix (`setparams`): ffmpeg 9 writes the frames' own tags over
  `-color_primaries` and `-color_trc`, which left both unspecified (2) before.
- **All or nothing.** The master (and `film.mjs edit`'s) is written to `.<name>.partial.mp4` beside `--out` and renamed
  over it only once ffmpeg succeeded and the file has its moov (`writeAtomically`, `requireComplete` in
  `tools/shot/mp4.mjs`); an older file at `--out` is removed first, so a failed, killed or timed-out encode leaves nothing
  there for a later step to read as current, and `film.mjs edit` refuses footage with no moov by name. An encode may run
  2 s a frame, at least an hour (`encodeTimeout`), so a whole film's master is not stopped at a fixed hour.
- **Checks** (each `pass` in `encode.json`; any failure exits 1): `stream` (codec, profile, size, 4:2:0, one stream);
  `tags` (ffprobe: tv range, BT.709 matrix, transfer and primaries); `colr` (the MP4's own `colr` nclx box read by
  `tools/shot/mp4.mjs`: 1, 1, 1, limited range); `faststart` (moov before mdat); `gop` (read back with ffprobe: a keyframe exactly every fps / 2 frames, no more than 2
  B-frames in a row and some present, and the x264 settings string in the stream saying `bframes=2`, `keyint` of fps / 2
  and `open_gop=0`, so closed); `frames` (the decoded frame count, the
  rate `fps/1` and the duration exactly frames / fps); `chart` (a colour chart of 43 flat patches over the RGB cube,
  greys and primaries, encoded with the same settings and decoded back by the BT.709 matrix: mean CIEDE2000 inside the
  patches under 1, so a washed-out or range-shifted encode fails). Sampled frames (the probes and eight spread over the
  shot) are decoded back and compared with their PNGs too (`frameDeltaE`, mean and largest CIEDE2000).
- **Platform proxy check.** The master is re-encoded at 8 and 3 Mbps, what the platforms deliver, and each sampled
  frame's fine detail (the Laplacian of its luma) is projected on the master's: `proxy[].detailKept`, 1 for all of
  it. A frame keeping under half at either rate is listed in `proxyFlags` (rain thinner than 2 pixels, single-pixel
  sparks, fine foam) for a look before upload; it does not fail the master. A shot that names a `lookFamily` is held to
  the family's floor (`detailKeptFloor` of `@margoengine/headless/look`: 0.6 for `animatedFeature`) and fails the master
  with a `detailKept` check when a frame keeps less at either rate (T7). Projection, not energy: blocking and
  ringing a re-encode adds would otherwise count as detail.

`npm run test:shot-encode` encodes 70 made-up frames (a night gradient with moving single-pixel sparks) and needs every
check to pass and the sparks to be flagged at 3 Mbps; it fails, never skips, without ffmpeg.
`tests/shot-encode.test.js` checks CIEDE2000 against the published test pairs, the MP4 reader, the arguments and that the
GOP read-back fails the old settings (a GOP of 30 at 30 fps, x264's 3 B-frames, none at all).
The edit starts FFmpeg only after its inputs pass the capture and baseline checks. If FFmpeg cannot start, it reports
the launch error and leaves no partial master or delivery record. [FFmpeg transcoding and filtergraphs](https://ffmpeg.org/ffmpeg.html#Detailed-description)

## The guest cap (explainers and graphics)

`film.mjs edit` refuses an edit whose explainer and graphic spans (`explainer` or `graphic` marked by
`editFile`) run longer than 300 s in total, so a cut stays mostly the film's own footage (Scott, 2026-12-05). The check
is `checkGuestSeconds(edit, max = 300)` in `tools/shot/guest-cap.mjs`; it fails closed (a cap that is not a positive
number, or an over-cap edit, throws with the total). Change the cap only on purpose:
`node tools/shot/film.mjs edit <edit.json> --footage <dir> --out <mp4> --max-guest-seconds 360`. An edit written before
graphic spans were marked has to be written again (`editFile`) to be measured fully. Tested in
tests/shot-guest-cap.test.js.

## Codex jobs (Blender asset work on the dev PC)

`tools/shot/codex-job.mjs` runs the Codex CLI on a brief as a runner script job (Scott: Codex builds all Blender assets,
on the dev PC only): `--brief <brief.md>` (on the NAS), `--cwd <folder>` (under `C:\MargoRenders` or the asset library,
`MARGO_ASSET_LIBRARY`; anything else is refused), optional `--model <id>` and `--effort low|medium|high` (default
low; the script always passes `model_reasoning_effort`, never the config's xhigh). It finds the newest `codex.exe`
under `C:\Program Files\WindowsApps\OpenAI.Codex_<version>_x64__2p2nqsd0c76g0\app\resources` (or `MARGO_CODEX`), runs
`codex login status`, then `codex exec --skip-git-repo-check -C <cwd> [-m model] -c model_reasoning_effort=<effort>
--full-auto -o <brief>.result.md -` with the brief on stdin, streaming Codex's output to the job log. Codex's sign-in
lives in the desktop user's `.codex` folder: set `MARGO_CODEX_HOME=<desktop user home>/.codex` when the job runs as
another user (an SSH session as `scott`); the runner, which runs in the desktop session, needs nothing. It fails closed
with its own exit code and message: 2 bad arguments or folder, 3 no codex.exe, 4 no or empty brief, 5 not logged in,
6 Codex exited non-zero, 7 empty final message. Submit with `writeJob` (queue.mjs):

```js
import { writeJob } from './tools/shot/queue.mjs';
writeJob('<NAS root>/Margo Engine/jobs', {
  format: 'margo-shot-job', version: 1,
  script: 'tools/shot/codex-job.mjs',
  args: ['--brief', 'Y:/Assets/briefs/c4a-centring.md', '--cwd', 'C:/MargoRenders/Assets/c4a', '--effort', 'low'],
});
// Over SSH as another user: MARGO_CODEX_HOME=<desktop user home>/.codex node tools/shot/codex-job.mjs --brief ... --cwd ...
```

The result is `<brief>.result.md` beside the brief. Tested with a fake codex in tests/shot-codex-job.test.js.

## Render queue (the dev PC)

Over SSH on Windows the browser starts in session 0, the Services session with no desktop, where Edge now and then gets
no WebGPU adapter (docs/known-bugs.md). Such a launch fails with code `no-webgpu-adapter` and reason
`windows-session-0`, which names the session. A render (`shoot`: the CLI and `film.mjs`) that gets no adapter, or
whose page loses its GPU device mid-render (`gpu-device-lost`: the frame step stops before a black or half-drawn
frame is kept), closes the browser, waits 30 s and goes on in a new one from its progress file, at most 3 times
(`withRelaunch`, KB-SHOT-RELAUNCH1). The queue runs renders in the signed-in desktop session instead:

- `node tools/shot/queue.mjs submit tools/shot/shots/orrery-dolly.json --encode` (on the Beelink) writes a job and
  copies it into the dev PC's queue, the render checkout's `.lane/queue` there, over `scp` to the SSH host `dev`
  (`--host` picks another). `--remote` names the queue folder on that machine, default the
  `MARGO_SHOT_REMOTE_QUEUE` environment variable, so no machine's folders are written into the repository; with
  neither, submit stops before copying. Options: `--seconds` (under 1,200), `--day`, `--once` or `--production`
  (see Production renders), `--encode`.
- The runner, `node tools/shot/queue.mjs run --watch --queue <dir>`, takes jobs one at a
  time in name order: it moves a job to `running/`, runs the shot tool under a 12 hour hang limit, and
  writes `logs/<job>.log` and the outcome to `done/<job>.json` or `failed/<job>.json` (exit code, minutes; a failed
  look check, code 3, lands in `failed/` with its frames, `look.md` and master kept). Frames and
  masters go where the shot tool writes them. One runner per queue (`runner.pid`). After each job finishes, the runner
  reads the queue again so a newly submitted repair with an earlier queue name can run before later work.
- The runner never runs a job on stale code. At its start it takes a stamp of its own code: a SHA-256 over every
  `.mjs` and `.js` file of `tools/shot` and the checkout's commit (`git rev-parse HEAD`). Before it claims each job,
  and at every poll, it takes the stamp again; once it differs (the checkout moved, or a file was edited) it claims
  nothing more, logs "the runner's code changed", removes its `runner.pid` and exits, and the scheduled task starts a
  runner on the new code within 5 minutes. A job that is running when the checkout moves finishes on the code it
  started with; the next job waits in the queue for the new runner. The bug this closes: on 2026-11-14 the dev PC's
  runner, started before the production mode landed, failed every `--production` job with "production is not a job
  field" after its checkout had moved on.
  Why exit and restart rather than a fresh child process per job: each job's shot tool is already a new process, but
  the runner itself (the queue walk, the claim, the job check, the hard limit and the outcome records) would still be
  the code it loaded at its start, so any change there would stay stale. An exit leaves no runner code behind; the
  cost is a wait of up to 5 minutes after a move, while the queue keeps its jobs.
  What starts the next runner: the task's second trigger, a time trigger that repeats every 5 minutes with no end
  (`runner-task.ps1`, the `$again` trigger, `-RepetitionInterval 5 minutes`; in the task's XML a `TimeTrigger` with
  `<Repetition><Interval>PT5M</Interval>` and no `<Duration>`). `schtasks /Query /V` lists the logon trigger first
  ("Repeat: Every: N/A") and this one second ("Repeat: Every: 0 Hour(s), 5 Minute(s)"). While a runner runs, a start
  is ignored (`MultipleInstances IgnoreNew`); once it has exited, the next 5-minute start runs a new one.
- The runner exits when the task is ended. `schtasks /End` (or Task Scheduler's End) ends only the process the task
  started, the PowerShell wrapper, and Windows leaves the node runner under it running on its own: on 2026-11-14 the
  dev PC's runner (pid 47156) outlived its ended task, and its `runner.pid` turned away the runner the next start
  made. The runner therefore checks every 5 seconds that the process that started it still runs; once it is gone it
  ends a running job's shot and browser (the job lands in `failed/` with `stopped: true`), claims nothing more,
  removes its `runner.pid` and exits. A runner started by hand from a shell ends with that shell the same way.
- `tools/shot/runner-task.ps1 -User <domain\name> [-FFmpeg <ffmpeg.exe>]` registers the scheduled task "Margo Shot
  Runner": at that user's logon, and every 5 minutes while they stay signed in, it starts the runner in their session
  (a second start while one runs is ignored). Logon type Interactive: it runs only while the user is signed in and
  stores no password. Naming another account than your own needs an administrator. `-Remove` removes it.
- **The render runner** (`tools/shot/runner.mjs`, started by `tools/shot/runner-start.cmd`) is the queue runner for a
  machine where someone stays signed in, without a scheduled task. In the signed-in session its browsers get the
  desktop's GPU every time and it writes to the NAS through the drive mapped at sign-in. `runner-start.cmd` sets
  `MARGO_RENDERS` to `Y:\Channel-Films\Renders` and `MARGO_SHOT_OUT` to its `shots` folder unless already set (in the
  environment or `%USERPROFILE%\margo-runner-env.cmd`, a file of `set` lines such as `MARGO_FFMPEG`), makes the job
  folder `C:\MargoJobs` (`MARGO_JOBS`) and gives the SSH account (`MARGO_JOBS_SUBMITTER`, default `scott`) modify
  rights on it, so jobs written over SSH by that account reach a runner that runs as the desktop user. It renders from
  a checkout of its own, `margoengine-runner` beside the one it starts from (`MARGO_RUNNER_CHECKOUT`), cloned the first
  time; before every start it brings that checkout to main (`git pull --ff-only`), runs `npm ci` and builds the
  packages, and the runner (`--follow-origin`) exits between jobs once main has moved, so every job renders on main
  as it stands and no lane's checkout is touched.
  **The one step on the dev PC, once, signed in to the desktop account:**
  1. Press Win+R, type `shell:startup` and press Enter: the Startup folder opens.
  2. In it, right-click an empty spot, New, Shortcut. For the location type
     `<checkout>\tools\shot\runner-start.cmd`, `<checkout>` being the desktop account's own checkout, Next, name
     it `Margo render runner`, Finish.
  3. Double-click the new shortcut once (from now on it starts at every sign-in).
  (The same with Task Scheduler instead: Create Task; General: "Run only when user is logged on"; Triggers: New, "At
  log on", Specific user, the desktop account; Actions: New, Start a program, `cmd.exe`, arguments
  `/c "<checkout>\tools\shot\runner-start.cmd"`; Settings: untick "Stop the task if it runs
  longer than".)
  - **Is it running?** A window titled "Margo render runner" is open, its first line "the render runner watches
    C:\MargoJobs"; `C:\MargoJobs\runner.status` shows `state` (idle or running) and a `heartbeat` under a minute old;
    over SSH, `type C:\MargoJobs\runner.status`.
  - **To stop it:** close that window. A job it was running is ended and filed in `failed\` as stopped.
  When the checkout moves to new code the runner exits and the window starts it on the new code. A second runner on the
  same folder (the old "Margo Shot Runner" task, say) stops at once with code 3 and the window waits for a key.
- Lanes submit over SSH and never start a browser there, with `--remote C:/MargoJobs` (or `MARGO_SHOT_REMOTE_QUEUE`):
  `queue.mjs submit <shot.json>` for a shot, or
  `queue.mjs submit <film.json> --film [--command plan|render|assemble] [--shots a,b] [--draft]` for a film job
  (`film.mjs` on that film, docs/shots.md, Films). The runner keeps `runner.status` in the queue folder (JSON: its pid,
  `state` idle, running or stopped, the job it runs, the last job's outcome, a heartbeat and, once stopped, its `reason`: `code changed` is the normal restart, runner-start.cmd bringing its checkout to main and starting it again within minutes), so `ssh dev "type
  <queue>\runner.status"` says what it does; outcomes and logs are in `done/`, `failed/` and `logs/` as before. A job that fails ends its log with a `[runner]` line saying how it ended (its exit code, and for a Windows status such as 0xC000013A, a Ctrl+C or a closed console, what it means), so a job killed from outside still says why.
  The relaunch guard above stays as a safety net for a render started anywhere else.

`tests/shot-queue.test.js` runs the queue with a stand-in shot tool: done, failed, malformed and timed-out
jobs, name order, the single runner, and a runner whose code changed under it (while a job ran, or while idle in
`--watch`) claiming nothing more and exiting, and a runner whose wrapper was ended alone (as `schtasks /End` does)
stopping its job and exiting.

### Baselines and snapshots: production renders on a frozen engine

Production renders against a frozen, versioned engine (AGENTS.md, Production and development run side by side): main
moves on while a film renders, and no chapter of a film renders on other code than the rest.

- **Baselines.** A film's approved baseline is `<jobs>/baselines/<film>.json`: `{ commit, environment? }`, the engine
  commit and, once approved, its environment (below). Every job names a `baseline` commit: `queue.mjs submit ... --to
  <jobs> --baseline <sha>`, or `--film-name <film>` for that film's current baseline (`writeJob`).
- **Snapshots.** The runner (`runner.mjs`) runs each job from a snapshot of exactly its baseline, never from its own
  checkout: a git worktree under `C:\MargoRenders\snapshots\<commit>` (`MARGO_SNAPSHOTS`), installed and built once
  (`npm ci`, `build-modern.js --precompiled`) and reused (`snapshot.mjs ensureSnapshot`). The runner's own code still
  follows main between jobs, so runner fixes deploy themselves; job code always comes from the snapshot. A job without
  a baseline is refused. At most three snapshots stay; the least recently used is removed first with `git worktree
  remove` (a link inside is removed, never followed), and a snapshot any waiting or running job names is never removed,
  whatever the limit: past it one more is kept and the runner says so (`pruneSnapshots`, `activeBaselines`).
- **Environment.** A snapshot records the environment it was made in (`snapshotEnvironment`): the lockfile's hash, the
  compiled `.wasm` binaries' hashes, the external tools and their versions (`machineTools`: node, ffmpeg, the browser
  build with `MARGO_BROWSER_EXE`, Blender with `MARGO_BLENDER`, the GPU and its driver) and the approved assets'
  checksums. The shader set the page compiles follows from the code, the browser build and the driver, all recorded.
  Before each job the runner measures it again; a job whose environment differs from its snapshot's or its baseline's
  approved one refuses to run and names each difference (`snapshotDrift`). The job gets `MARGO_BASELINE` and
  `MARGO_ENVIRONMENT`, and film.mjs keeps both in each shot's record (`runOn`).
- **One baseline a cut.** `film.mjs assemble` refuses a cut whose shots were rendered on different baselines
  (`mixedBaselines`), as it refuses stale ones.
- **Promoting a baseline.** `film.mjs affected <film.json> --snapshot <new snapshot folder> [--draft]` lists which
  finished shots the newer baseline changes: each shot's recorded inputs hashed again in the new snapshot, and its
  recorded environment against the snapshot's (`reusableShots`). A shot whose fingerprint is the same stays eligible
  for assembly as it is; only the others re-render.

- **Unattended recovery.** A runner that starts finds any job a dead runner left in `running/` (the runner or the PC
  went down mid-job) and queues it to run again, once per interruption, at most three times (`recoverInterrupted`); its
  partial output was never written (all-or-nothing encodes). A job that failed by its own error is never retried. A job
  names the jobs it needs (`after`); while one waits it waits, and when one failed or did not run it is NOT RUN, filed in
  `notrun/` with what blocked it, never run on missing inputs and never counted as passed (`dependencyState`). A job
  submitted again under a done job's name is dropped, the done record kept; a job naming its `output` whose file is
  there and current under its baseline (`<output>.inputs.json`, `currentOutput`) is done by verified reuse, never
  overwritten. Progress lives in the job folder: `runner.status` (what runs now), `done/`, `failed/`, `notrun/`, `logs/`.

Tests: tests/shot-snapshot.test.js (a pinned job runs its snapshot's code; three snapshots, least recently used first,
none a job names; a changed lockfile, wasm, tool version or asset refuses; a promotion reuses the shots a changed
package never reached; a mixed-baseline cut is refused); tests/shot-queue-recovery.test.js (a runner killed mid-job is restarted and the job runs
again once; a failed job is not retried and its dependents are NOT RUN; verified reuse never overwrites).

## Native renders (Node on Dawn)

Scott's exception of 2026-12-02 (AGENTS.md, Clean room): the render tool may run Margo natively in Node on Dawn, the
`webgpu` binding (0.6.2, a root devDependency of the render tool, never of an `@margoengine` package), so a film is not
bound by a browser page's memory ceiling. Dawn is only the WebGPU layer; every shader, pass and scene decision stays
Margo's. Native renders run as render-runner jobs on the dev PC, never on a laptop.

- `tools/shot/native.mjs` opens the GPU (`openNativeGPU`: the binding, `create` with `MARGO_NATIVE_ADAPTER` or
  `--adapter` naming the adapter, and a probe of `requestAdapter`) and watches every device made through it. It fails
  closed with a coded `NativeFailure`: `native-no-binding` (the binding did not load), `native-no-adapter` (no adapter,
  or none named like the one asked for), `gpu-device-lost` (a loss that is not the device's own destruction) and
  `gpu-error` (any uncaptured error: validation, out of memory, internal, a shader that does not compile). A render's
  entry (`runNative`) exits 1 on any failure.
- `tools/shot/native-smoke.mjs --out <dir> [--frames 48] [--size 640x360]` renders a test scene, reads each frame back
  (`createFrameReader` of `@margoengine/headless/frames`), refuses a blank or uniform frame (`blank-frame`: an 8-bit
  luma spread under 16) and pipes the frames to ffmpeg (`encodeWithFFmpeg`) into `native-smoke.mp4`, with
  `native-smoke.json` (adapter, frames, time to the first frame, memory). `--plant shader|validation` plants a known
  defect for the jobs that prove each failure is caught.

- `MARGO_BROWSER=native` (or `--browser=native`) renders any shot natively through the same shot tool: `openBrowser`
  (scripts/browser.js) gives `tools/shot/native-browser.mjs`, which forks the page into a Node process of its own
  (`tools/shot/native-page.mjs`, V8 heap limit `MARGO_NATIVE_HEAP_MB`, default 65,536) and drives it through the part
  of Playwright's Page the shot tool uses. The shot tool's init scripts (driver.js, pixels.js, work-count.js, the page
  CSS) run in it as their source, as Playwright runs them, so the shot clock, capture, overlay, dither, hashes and
  determinism check are the browser render's own code. The page's files load from disk as the dev server serves them
  (the checkout, `/asset-library/`, `/film-cache/`, `/@fs/`), each recorded as a loaded input for the film cache.
- `tools/shot/native-memory.mjs --out <dir> [--target-gib 24]` measures how large hero-tree geometry grows in the
  native renderer (KB-LOOK-HEROBUDGET1): Last Train's costliest hero, drawn again and again as core meshes as
  `ConiferStands.heroes` makes them, with the hero bytes as the budget counts them, the V8 heap, the ArrayBuffer total,
  resident memory and GPU memory after each, up to the target or the first limit met (an ArrayBuffer, GPU memory,
  another GPU error, a lost device), into `native-memory.json`. The page process also logs its heap, ArrayBuffer and
  resident memory every minute (`native memory:` lines in the job log).
- `tools/shot/native-parity.mjs --browser <frames> --native <frames> --out <dir>` is the parity test a film passes
  before it renders natively: the same shot on the same baseline rendered by both, compared frame by frame over every
  pixel's RGB. It reports the 8-bit mean absolute difference (MAD, levels), PSNR (peak 255) and largest difference, and
  the same in linear light after the sRGB decoding (IEC 61966-2-1:1999), writes `parity.json` and the three worst
  frames' differences amplified 8 times, and fails (exit 1) on any failing frame, differing frame lists or no frame.
  A frame passes at an 8-bit PSNR of at least 40 dB and a MAD of at most 1 level. Why these, set before any native
  frame was seen: the two renders run the same Margo shaders through the same Dawn and driver, so what may differ is
  what the host does instead of the browser, chiefly image decoding. Two decoders that both conform to the JPEG
  standard may differ by a level per sample (ITU-T T.83 | ISO/IEC 10918-2 compliance; the 8x8 inverse DCT accuracy of
  IEEE Std 1180-1990), so a mean of one level is the scale of a conformant decoder's difference, and 40 dB (an RMS
  difference of 2.55 levels) keeps every frame within it with room for its few largest pixels. PSNR suits this
  comparison because both frames hold the same content (Q. Huynh-Thu and M. Ghanbari, "Scope of validity of PSNR in
  image/video quality assessment", Electronics Letters 44(13), 2008, https://doi.org/10.1049/el:20080522); as a mean it
  can hide a small region (Z. Wang, A. C. Bovik, H. R. Sheikh and E. P. Simoncelli, "Image quality assessment: from
  error visibility to structural similarity", IEEE TIP 13(4), 2004, https://doi.org/10.1109/TIP.2003.819861), so the
  largest difference and the difference images are kept for a look by eye.
- `tools/shot/native-profile.mjs <film.json> --shot <name> --from <s> --seconds <s> --out <dir>` renders a span of a
  film's shot natively at draft quality with V8's CPU profiler on in the page process (`MARGO_NATIVE_CPU_PROFILE`, the
  folder the `.cpuprofile` files go to), to read where a native render's time goes function by function.
- `film.mjs render|assemble|plan --native` renders a film's shots this way, with the same cache, records and checks.
  Every shot's state records its `renderer` (`browser`, the default for a record without one, or `native`); a shot or
  draft from the other renderer is not current (`shotStatus`, `draftStatus`, the assembly's stale check), so a cut is
  never assembled from a mix of the two.
- `tools/shot/native-dom.mjs` is the browser a film page expects, and only that: elements and simple selectors, the
  window's size (every element reports the window's size; page CSS does not lay anything out), a 2D canvas
  (fillRect, clearRect, get/putImageData, drawImage, text), `createImageBitmap` decoded by `@margoengine/decoders`,
  `copyExternalImageToTexture` through `writeTexture` (WebGPU 22.4: flipY, premultipliedAlpha, the 8-bit, half and
  float formats it allows), fetch and FileReader. The 2D context's text is Margo's own rasteriser over the system UI
  face's outlines (`@margoengine/text/outline`; Segoe UI from the Windows fonts folder, or `MARGO_NATIVE_FONTS`):
  16 sub-scanlines a row, exact spans across. Anything else a page asks for throws `native-unsupported`, naming it.

Tests: tests/shot-native.test.js (no binding, no adapter, a lost device, an uncaptured error and an unwatchable device
each fail with their code; a uniform frame is refused; a failed render exits 1); tests/shot-native-page.test.js (with a
stand-in binding, no GPU: the page process loads a film-style page with the driver's init scripts, answers evaluate,
waitForFunction and $ as a page does, records its loaded files, posts frames to the frame sink, reports a page error
and its own end, and fails no-webgpu-adapter without an adapter; the DOM, 2D canvas, coverage, PNG and
copyExternalImageToTexture pieces against their standards).

## Platforms

The tool runs on Windows and macOS with the repository's Playwright: Edge on Windows (Chrome with
`MARGO_BROWSER=chrome`), Chrome on macOS, Playwright's Chromium elsewhere; `MARGO_BROWSER` or `--browser=` picks
another (`tools/shot/platform.mjs`). Paths and cleanup use Node only, no shell.

Over SSH on Windows (the dev PC's render runs) the browser starts in a session with no desktop. There Edge gets no
WebGPU adapter unless its GPU process runs outside the sandbox: set `BROWSER_ARGS=["--disable-gpu-sandbox"]` for the
run (`scripts/browser.js` reads it). The GPU then draws normally, but the composited canvas reads back black, which
is why WebGPU frames are read from the canvas texture.

For a private film, the job sets `MARGO_PRODUCTION_ROOT` to the absolute directory containing its persistent picture pages and assets. A shot still names a relative HTML path. Source preflight, the browser or native render host, and the capture receipt use the same canonical page. Private modules import public Margo packages from the pinned engine snapshot. Keep that production directory at its recorded path through assembly so the source and asset fingerprints can be checked again. The snapshot stays read-only with respect to production content.

Node production scripts can preload `tools/shot/engine-loader.mjs` from the same engine checkout as the job. This resolves Margo packages and the native host dependencies from that checkout. A missing build, a film-local substitute or a package link leading outside the checkout cannot supply an engine package. The loader uses Node's [synchronous module hooks](https://nodejs.org/api/module.html#moduleregisterhooksoptions).

For models exported from Blender, `node tools/shot/bake-model-boundaries.mjs <source> <output> <inventory.json>` reads a mapping of relative GLB paths to SHA-256 digests. It writes GLBs with mesh boundaries and preserves the authored support and attachment points. Skinned meshes also carry joint hull metadata. The output inventory records each new model digest. The accessors, skin weights and inverse bind matrices follow the [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html). A mesh boundary alone establishes no support relationship.

For a structural test, run `node tools/shot/inspect-model-contacts.mjs <scratch> <probes.json>` as a native GPU job, with a working copy of each GLB in scratch. The plan lists model basenames and cases in the format accepted by `probePassage`. An optional third directory supplies read-only source GLBs when the outputs should go elsewhere. The tool bakes authored components, binds the solver, checks scene contacts, captures the model camera and records which surfaces the moving probes hit.

### Rejected picture

Place a `picture-hold.json` in the production directory with `{"version":1,"reason":"Look rejected by the director"}` to stop picture preflight, render, assembly from source receipts, and checked delivery in that directory. It applies to scenes nested below it. Custom picture entry points can call `checkPictureHold(entry)` from `tools/shot/picture-hold.mjs` before loading a GPU host. The hold is a production decision and has no automatic expiry. The render tool does not judge photorealism from scene source.

A `rejected-picture-sources.json` beside the hold can retain rejected entry or scene configuration hashes after a production resumes. Use `{"version":1,"sha256":["<lowercase SHA-256>"]}`. The built-in page preflight checks the entry source and its model assets and external resources. A custom entry can check the actual scene configuration with `checkPictureHold(configuration, { source: true })`. Renaming a rejected source leaves its hash unchanged. A different hash only establishes that the file differs.

`measureSupportLoad` in `tools/shot/measure-support-load.mjs` places a known rigid test mass in a dedicated Margo gravity world. It steps the actual solver and measures the specified collider's normal impulse after the load comes to rest. A load that falls or comes to rest on a different collider fails. The method verifies vertical support under the test mass. It does not verify the shape, balance or pose of a seated person. Newtons are impulse divided by the sampling interval. See [NASA Glenn on the impulse integral](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/specific-impulse/).
