# Shot tool

Renders a shot file to PNG frames offline, twice, and checks the two renders are identical: the capture step of the
shorts. The format, the shot clock, the determinism check and the hand-off to encoding are in
[docs/shots.md](../../docs/shots.md).

```sh
npm ci
npm run build:packages
node tools/shot/cli.mjs tools/shot/shots/storm-light-tour.json --seconds 2
# frames, masks (aovs/geometry, depth, sky, water), manifest, probes, contact sheet and the probes' look checks
# (look.md, look.json, look.png) in test-results/shots/<today>/storm-light-tour/
```

Render and encode a short on the dev PC, from the Beelink: one job into the dev PC's render queue, run by the "Margo
Shot Runner" task in the signed-in session (docs/shots.md, Render queue):

```sh
# MARGO_SHOT_REMOTE_QUEUE (or --remote) names the queue folder on the dev PC: its render checkout's .lane/queue
node tools/shot/queue.mjs submit tools/shot/shots/orrery-dolly.json --encode
# outcome in that folder's done/ (or failed/), log in logs/,
# the master beside the frames: .lane/shots/<today>/orrery-dolly.mp4
```

Footage for a long video: a shot with `"kind": "long"` is 1920 x 1080 at 30 fps unless it says otherwise, up to 20
minutes. Render it in production mode, once with its probes checked:

```sh
node tools/shot/cli.mjs tools/shot/shots/orrery-orbit.json --production --encode
```

A whole film through its shot cache (docs/shots.md, Films: the shot cache): what a change re-renders and how long it
takes, then only those shots (and in them only the frames a fast draft shows changed), then the master encoded once:

```sh
# MARGO_RENDERS is the films' Renders folder on the NAS; the cache goes to <Renders>/<film folder>/cache
node tools/shot/film.mjs plan my-film.film.json
node tools/shot/film.mjs render my-film.film.json
node tools/shot/film.mjs assemble my-film.film.json --audio mix.wav
# --draft assembles the 1080p drafts instead: the whole cut for review; --audio lays the film's mix under the picture
```

## Film production workflow

Follow these steps on each production. The film planner prints them with the exact review ranges.

1. **Certify assets at intake.** Export the Blender source through the Margo add-on and reopen the GLB. Keep the mesh,
   collision boundaries, dimensions and material properties together. Confirm `extras.margo.contact`,
   `worldAnchor` and Khronos physics colliders as applicable. Run the production contact and continuous-motion
   checks where the assets meet in the assembled scene, with the actual surfaces the viewer will see.
   For scanned materials that minify on screen, check for mipmapped samplers
   such as glTF `LINEAR_MIPMAP_LINEAR` (9987). Save the checked export and its evidence on the NAS.
2. **Check the picture and prove the action before the full render.** Review the opening, middle and closing
   frames and a short production shot around the hardest contact or visual transition at full and phone size.
   `film.mjs render` runs these checks before each new or changed shot, including drafts. Set `proofAt` in the
   film's shot entry to select a critical action, in seconds from the start of the shot. The default is the midpoint.
   Reports and images are in `preflight/` and `preflight-motion/` inside that shot's cache. Use
   `productionPreflight(shotFile, { at, seconds })` in custom production tools to get the same picture and motion
   plans. They preserve the source clock and physics pre-roll and use the moving proof's probes for review frames it
   already covers. Keep failed evidence and fix the owning asset or package before rendering the full shot.
   The full take still needs its own continuous-motion and picture verification.
3. **Freeze the production's inputs.** Use one snapshot from verified public main, with pinned dependencies,
   asset hashes and capture settings. Fix reusable defects in their owning package with a regression case. Use
   `film.mjs affected --snapshot` with a newer built snapshot to identify shots affected by the change before revising
   a production; carry forward only verified footage whose dependencies qualify.
   The runner hashes a baseline's assets in the library the page server serves (`assetLibraryRoot` in
   `vite.config.mjs`: `MARGO_ASSET_LIBRARY`, or `../../Assets/blender-library` beside the main checkout), the same
   files the page loads, and so does verified reuse. A baseline that lists assets while that folder is missing fails
   the job. On the render PC, `MARGO_ASSET_LIBRARY` names the NAS library (`<NAS root>\YouTube Assets\Blender\blender-library`,
   set by `tools/render-pc/Set up Margo render runner.cmd`), so the NAS is the one asset folder.
4. **Deliver finished minutes as work proceeds.** Time the narration to the frame clock early. In story order,
   render a block, assemble it from current picture with the matching part of the mix, and check playback with
   sound. Deliver the complete checked block privately as the next builds. Use `produceTakes` to overlap
   checked take encoding with the next capture. Track capture, retake and delivery time to plan weekly throughput.

```sh
node tools/shot/film.mjs plan my-film.film.json
node tools/shot/film.mjs render my-film.film.json --native --block 1
node tools/shot/film.mjs assemble my-film.film.json --native --block 1 --audio mix.wav
```

`--block` numbers start at 1. A block is 60 seconds on the edit frame clock, except for the shorter final block.
The assembly can split a shot across blocks. It seeks the full narration mix to the matching frame boundary and
keeps review exports apart from the complete master. The same block and mix options are available when submitting
film jobs through `tools/shot/queue.mjs`. To assemble the full cut, omit `--block`.

The finished cut of a film with graphics: an edit file (`{ seconds, size, fps, picture: [{ footage, from, to,
placeholder? }] }`) names spans of encoded footage (`<id>.mp4` anywhere under `--footage`: the film's master, its
explainers), joined in order at the edit's size, with the film's mix under it; a span whose footage is not rendered
yet plays its `placeholder`. The master's settings and checks apply (encode.mjs `encodeEdit`), the sound track's
included:

```sh
node tools/shot/film.mjs edit my-film.edit.json --footage <folder> --audio mix.wav --out my-film.mp4 [--draft]
```

`--to <seconds>` joins only the edit's opening up to a span boundary (a preview of the first chapters, the mix cut to
the picture). Only footage rendered from the files as they are now is joined: see "Review copies" and docs/shots.md.

When assembling from Node, `encodeEdit` accepts an optional `sourceFps` on a span. It interprets `from` and `to`
as exact source-frame boundaries at that rate and displays every selected frame once at the edit rate. For example,
`{ file, from: 0, to: 1, sourceFps: 120 }` plays five seconds at 24 fps. The source still needs current, verified
picture and the encoded source stream must match its declared rate. The output receipts list the selected frame
ranges and both clocks. The master mix follows the edit clock. Frame timing uses FFmpeg's
[trim](https://ffmpeg.org/ffmpeg-filters.html#trim) and [settb/setpts](https://ffmpeg.org/ffmpeg-filters.html#setpts_002c-asetpts).

Encode frames already rendered (ffmpeg from `MARGO_FFMPEG` or the PATH; checks in `<frames>/encode.json`):

```sh
node tools/shot/encode.mjs test-results/shots/2026-11-14/orrery-dolly
```

`produceTakes` in `tools/shot/produce-takes.mjs` keeps a single picture lane and overlaps a completed take's
encode with the next take's render. Supply the regular production render and encoder as the two callbacks,
and report each outcome. A rejected render never enters the encoder. Final assembly still requires a signed
encode and checks source freshness.

The master follows YouTube's recommended upload encoding settings (YouTube Help, "Recommended upload encoding settings"):
H.264 High, progressive, CABAC, a closed GOP of half the frame rate (30 at 60 fps, 15 at 30 fps), 2 consecutive
B-frames, BT.709, `+faststart`. The `gop` check reads the keyframe spacing, the B-frames and the x264 settings back with
ffprobe. The checks never load the file: the x264 string is found by a chunked scan and the MP4 boxes by header seeks, so a master of many GB (over Node's 512 MiB string limit) checks the same as a short one. A master is silent unless it is given the film's mix (`--audio <mix.wav>` on `encode.mjs`, `film.mjs assemble` or
`film.mjs edit`): then it carries one AAC-LC track at 48 kHz stereo and 384 kbps (YouTube's recommended upload
audio), padded with silence or cut to the picture's length, and the `audio` check reads its codec, rate, channels and
length back.

The master sets the MP4 movie timescale to the least common multiple of the video frame rate and the 48 kHz audio
sample rate. The [FFmpeg MOV/MP4 muxer](https://ffmpeg.org/ffmpeg-formats.html) otherwise uses a 1,000 Hz
movie clock, whose edit lists can shorten a clip that ends between milliseconds, such as 121 frames at 120 fps.
The encoder reads the exact duration back from the movie as before.

The engine makes the master's 4:2:0 picture itself (`@margoengine/headless/yuv420`, sharp chroma, left-sited, the
conversion the `chromaSmear` look check judges): each PNG is decoded, converted on every core but one, and piped to
ffmpeg as I420, so ffmpeg's scaler never averages a dark needle's block into the fire glow (KB-LOOK-RAIL-CHROMA1).
`masterArguments({ chroma: 'scaler', pattern })` keeps the old PNG-through-the-scaler route for comparison.

| Option | Meaning |
| --- | --- |
| `--check` | Only check the shot file, its page gates and the frame verifiers its page loads (docs/shots.md) |
| `--seconds <s>` | Render the first `s` seconds of the shot; its settings keys are still checked against the whole shot (`shot.fullSeconds`) |
| `--day YYYY-MM-DD` | The day's output folder (default today) |
| `--out <dir>` | Write to this folder instead |
| `--once` | One render, no determinism verdict (a look while editing a shot) |
| `--production` | One full render, its probe frames checked on a second render that stops after the last probe (footage for a video; docs/shots.md, Production renders) |
| `--hour <h>` | Render at `h` clock hours (`shot.hour`, set through the page's `shot.page.hour` hook) into `<id>-at-<hhmm>`: one shot gives day, dusk and night stills |
| `--browser=<name>` | `edge`, `chrome` or `chromium` (default Edge on Windows, Chrome on macOS) |
| `--encode` | Then make and check the MP4 master (`encode.mjs`) |

Exit codes: 0 rendered and identical (and every look check passed and, with `--encode`, a master that passed its
checks), 1 failed (the determinism check names the first differing frame; a master check names itself), 2 a bad
option or shot file, 3 rendered but a look check failed (`look.md` says which; frames and master are kept).

When a frame fails physical verification, the capture cancels its pending image transfers and clears their deadlines. The runner keeps the failure and can move to the next job as soon as the page has closed.

Environment: `MARGO_SHOT_OUT` (the folder that holds the day folders), `MARGO_BROWSER`, `MARGO_SHOT_PAGE_TIMEOUT_MS` (how long a page may take to load or ask for a frame, default 180000; a heavy film read over the network takes longer).

## Files

- `cli.mjs`: the command.
- `shot-file.mjs`: the shot file format, its checks, the frame list and the comparison of two renders.
- `driver.js`: the page side, installed before the page's own code: the shot clock, the seeded `Math.random`, the
  GPU and network settling and the canvas copy.
- `render.mjs`: one render (`renderOnce`) and the double render with its manifest (`shoot`). The browser opens on
  `blank.html` and loads the shot's page once, with its query (`openBrowser` `openPath`), so no load is cut short.
- `pixels.js`: the capture maths (sub-frames summed in linear light, the area filter down from the supersampled
  canvas, the blue-noise dither of the one 8-bit encode, remapped to a triangular law two levels wide so its noise is
  the same, 1/4 of a level squared, wherever a colour falls between two codes; black and white stay exact,
  KB-SHOT-DITHERMOD1); `pixel-script.mjs` installs it in the page. Each probe's precise frame (before the dither) goes
  to the look checks, where `flat` and `banding` judge both it and the delivered frame.
- `work-count.js`: the GPU work of each kept frame, counted as the page encodes it (draws, instances, vertices,
  bound texels, indirect draws, bundles, dispatches), on each frame's record and each still in stills.json: a
  deterministic before-and-after for a speed change.
- `look.mjs`: the look checks of the probes (P4, `@margoengine/headless/look`): `look.md`, `look.json`, `look.png`.
  Each probe in manifest.json carries `light`, the light its frame was shaded with (driver.js `light()`: core's sun and
  the sky's `irradiance()` on level ground, else `lighting.ambient` x `radiance[3]`), so T6 takes its limits from it.
- `encode.mjs`: the master MP4 and its checks (P3); `colour.mjs` (sRGB to CIELAB, CIEDE2000, fine detail) and
  `mp4.mjs` (box order and the `colr` box) for them.
- `queue.mjs`: the render queue (`submit`, `run`; a runner whose code changed under it exits for a fresh one,
  and one whose task was ended exits too);
  `runner-task.ps1` registers its "Margo Shot Runner" task.
- `platform.mjs`: the browser per platform and the output folders.
- `interior-heights.mjs`: how high a model's door leaves and overhead fittings (racks, shelves) stand over the floor
  of the part they are in (a train's cars, a house's storeys, a ship's decks; in each part's own frame), failing a door
  under 1.85 m or a fitting under 1.80 m by default, so a walker's eye never looks over a door (KB-TRAIN-DOORHEIGHT1).
  `node tools/shot/interior-heights.mjs <model.glb> <floors.json> [--doorway=1.85] [--rack=1.8] [--doors=<regexp>]
  [--racks=<regexp>]`: the floors file is `{ "floors": { "<node>": <height> } }` or a railway consist
  (`vehicles: [{ node, floor_y }]`). It reads the GLB's JSON and only the instance accessors it needs, so a model of
  hundreds of megabytes is not loaded whole. Run it on every model an asset sync copies into a production;
  `tests/film-interior-heights.test.js` checks it with no GPU. The same run checks fittings: a print, map, mirror or
  sign that covers glazing (`glazingCovered`: a fitting triangle within 6 cm of a glass triangle and inside it along
  its normal; lamp globes and glassware are not glazing) and a hook that runs into a bracket (`fittingClashes`: placed
  copies' boxes, instances included); `tests/model-check-overlaps.test.js` checks them.
- `shots/`: shot files. `storm-light-tour.json` is the Storm Light tour as a camera track; `orrery-dolly.json` an 8 s
  dolly in to the Orrery at one MSAA sample (its glass dome is not byte-repeatable at 4x on NVIDIA);
  `orrery-orbit.json` a 60 s orbit round it as long-video footage (`kind: "long"`, 1920 x 1080 at 30 fps);
  `windy-meadow-hours.json`, `storm-light-hours.json`, `gameplay-sandbox-hours.json` and `voxel-sandbox-hours.json` a
  still of each day-and-night page from its own camera, at any time of day with `--stills --hour <h>` (each page gives
  `engine` and `hour` on its window object).
- `test/`: `npm run test:shot` (WebGPU) renders `test/scene.html` twice and checks the clock, the seed, that a
  page reading `crypto.getRandomValues` fails the check, and the masks (geometry and depth from the page, sky and
  water worked out by the tool), a mask that differs between renders failing it too, and each probe's view-projection.
  `tests/shot-file.test.js` checks the format and `tests/shot-look.test.js` the look checks, with no GPU.

## Making a page shootable

Any page of the repository that draws with an engine works as it is. The shot names the page and its URL options,
CSS that hides the page's text and controls and lets the canvas fill the window, and a dotted path to the engine
(`stormLight.engine`). For scene changes beyond the camera, the page may expose a function, named by `page.apply`,
that takes the evaluated cutscene state. A `shot.aovs` name in `LIGHT_AOVS` (`radiance`) is a light image, not a mask:
the page gives a linear colour texture (the `texture` of a `@margoengine/sky/aov` `fogInputCapture` given as a sky's `fog.keepInput`), read as its luminance, unclamped, the
shutter's mean, area filtered to the frame's size, and written as floats on probe and pooled frames
(`probes/<name>.radiance.f32`, the manifest probe's `radiance`), where T6 bounce reads the ground's light from it
(KB-LOOK-TV-HAZEBOUNCE1). For masks (`shot.aovs`), it exposes a function named by `page.aovs` that
returns `{device, textures: {name: GPUTexture}}`, for example `SceneTargets` outputs; the tool works out `sky` and
`water` itself from `geometry` and `shot.horizon`. A page must draw from its frame loop and the clock it is given: anything
timed by `setTimeout`, workers or other sources the tool does not control fails the determinism check.

## Baking a scene's light

`tools/shot/bake.mjs` keeps a scene's lightmaps beside it so its player draws them and bakes nothing at load. The scene's
page owns the bake (its lights, sky, ground and which meshes, through `@margoengine/lightmap`: `GPULightmapBaker`, sized by
`lightmapSize`, its scene from `bakeOccluders`) and exposes it as `showcase.bake({ passes, only })` resolving to
`{ files: { name: bytes }, manifest: { entries: [{ file, ... }] } }` when opened with `?capture=1&bake=1`. The tool opens
the page headless, calls it, checks the result (`checkBake`: every manifest entry's file given, plain file names) and
writes the files and `manifest.json` into `--out`. A browser that got no GPU is relaunched as a shot's is.

```sh
node tools/shot/bake.mjs examples/showcase-films/last-train.html --out <cache>/bakes/film --passes 512
```

Tests: tests/shot-bake.test.js.

## Page shots, check frames, stills' brightness and asset sync

For any page that follows the shot contract (`showcase.engine`, `showcase.apply({ time }, hold)`, a ready selector):

- `page-shot.mjs`: `pageShotFile({ id, path, query, seconds, draft, warmup, seed })` writes the shot file of that page
  at the master's settings (4K, 24 fps, 8 sub-frames, supersampled twice) or a preview's (`draft`: 1080p, one sub-frame),
  probes in the middle and at the end; `renderPageShot(shot, { folder, args })` writes it and runs `cli.mjs`.
- `page-frames.mjs`: `openPageFrames({ path, size })` opens the page headless and gives `load(query)`,
  `capture(name, time, { out, preRoll, settle, work })` (the moment played up to at 24 fps, held, settled, screenshot,
  with its draws, triangles, indirect draws, dispatches, texture memory and camera), `numbers(path)`, `frameMs(time)`
  (measured, never asserted), `sheet(cells, file)` (a labelled contact sheet) and `close()`.
- `luma.mjs <folder>`: each PNG's mean and 5th, 50th and 95th percentile luma and its crushed and clipped shares, decoded
  in Node, into `<folder>/luma.json`.
- `sync-assets.mjs`: `syncAssets({ host, remote, local, files })` copies the named files and folders a scene loads from
  another machine's asset library over SSH, leaving out what the host lacks and stopping on a failed connection.

Tests: tests/shot-page-frames.test.js, tests/shot-luma.test.js, tests/shot-sync-assets.test.js.

## Drawn sea at a ship's waterline

A ship on open water has her waterline checked on every still and probe frame (`sea-waterline.js`). A shot whose page
names `shot.page.ships` and `shot.page.sea` must also name `shot.page.seaDepth`, a page function giving
`{ device, opaque, surface, spacing, wake? }`: the scene's depth before the water (`PostStack.depthTexture`), the depth
with the water surface drawn in (`Water.depthTexture`), the drawn sea's vertex spacing in metres (Water `size` over
`segments`) and, where the Water draws ship wakes, `wake(x, z)`, the height they add (`ShipWakes.sample(x, z).height`).
The drawn water is checked against `page.sea` plus `wake`, so a wake's drawdown along her side is never failed and a
wake drawn away from where ShipWakes puts it is. The Fitzgerald page gives `fitz.seaDepth`.

The guard never fails a hull for standing out of the sea: her ride may lift her stern clear on a following sea, and
that is real. It fails when the water drawn at her waterline stands below the physics sea there. Each pixel of both
depths is unprojected through the frame's view-projection; a pixel whose surface point is nearer than its opaque point
shows water, and one whose opaque point lies in a ship's hull box (`shot.page.ships`) shows her hull. Every hull pixel
next to a water pixel is a waterline pair. The hull point fails when it stands below the physics sea at its own place
(the drawn water there must be lower, or it would hide it), and the water point fails when it stands below the physics
sea at its place. The tolerance at a point is measured from the frame and stated in each failed point:
`f (1 + |grad eta|) + (h^2 / 4) M`, one pixel's world size `f` on the sea's slope, plus the largest gap a triangle grid
of spacing `h` can leave over a sea whose largest second difference there is `M` (Igehy 1999, ray footprints; Waldron
1998, linear interpolation on a simplex). Sources and the method are at the head of `sea-waterline.js`.

`stills.json` holds each still's report (`seaWaterline`: `result`, `hull` pixels, waterline `pairs`, points
`checked`, `failed`, the `worst` and up to 20 failed `points`) and the shot's `guards.seaWaterline`. A FAIL is a
fault and the stills command exits 1. NOT RUN is legitimate only with no ship or no waterline in view; a page that
gives no depth, or a still with no report, is a fault. `guards.seaWaterline` is PASS only when a still passed and none
failed, and NOT RUN (no still could be checked) never satisfies it.

```js
import { seaWaterline } from './tools/shot/sea-waterline.js';

// A 2 x 2 frame looking at nothing: no hull pixel, so the guard did not run.
const report = seaWaterline({
  width: 2,
  height: 2,
  opaque: new Float32Array(4),
  surface: new Float32Array(4),
  matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0, 0, 0.3, 0],
  ships: [{ name: 'laker', length: 60, beam: 10, draft: 4, position: [0, 0, 50], heading: 0, pitch: 0, roll: 0 }],
  sea: () => 0,
  spacing: 2.7,
});
console.log(report.result, report.reason); // NOT RUN no ship in the frame
```

Tests: tests/shot-sea-waterline.test.js (frames ray cast in Node: a lifted stern passes, a sea drawn 1 m low fails, no
depth, no ship and no ship in view are NOT RUN), tests/shot-ships-record.test.js (`seaDepth` is required beside ships
and sea). Real frames: `node tools/shot/test/sea-waterline-check.mjs [fz001] [0]` on the Fitzgerald page.

## Review copies

`tools/shot/review.mjs` makes what a reviewer looks at, from a finished cut or render (ffmpeg on the CPU, no GPU):

```sh
node tools/shot/review.mjs sheet my-film.edit.json my-film.mp4 --out sheet.png   # every span of the cut once, 10 a row
node tools/shot/review.mjs darkest <frames folder> --out dark.png                # the 5 darkest frames, 2 s apart, + dark.txt
node tools/shot/review.mjs phone my-film.mp4 --out my-film_phone.mp4             # two-pass copy under 30 MB (--max-mb)
```

The phone copy takes the bitrate the size allows (less 5 % for the container): 1280 x 720 while the picture keeps
800 kb/s, else 854 x 480 (a 20-minute film), and fails if the file still comes out over the limit. Tests:
tests/shot-review.test.js.

## Repeats in an assembled cut

`node tools/shot/repeats.mjs <film.mp4> [--fps=5] [--min=1] [--bits=6] [--allow=at:seconds,...]` hashes the cut's
frames (a 64-bit difference hash of each frame grey at 9 x 8, ffmpeg on the CPU) and lists every run of `min` seconds
or more that shows again later, after the cut has been elsewhere: `11:05.6 repeats 10:10.8 for 8.2 s`. A run must move
(a held frame, a static locked-off shot or two still shots of the same empty platform are not repeats); a deliberate
callback is excused only by its `--allow` window. Exit 1 on any repeat. Tests: tests/shot-repeats.test.js.

## Compiling an edit, checking its cameras

`tools/shot/edit-compiler.mjs` `compileCut(plan)` compiles a narrated cut from a production's chapters (paragraph slots
and the pieces that share each by weight: film spans of a story clock, graphics, explainers), in whole frames end to
end (`cut-frames.mjs`), each chapter's story clock only moving on (`story-clock.mjs`: a piece starts where the
chapter's story stands and after its camera's own last use of its window), shots with no story in them marked
`timeless` and explainer placeholders outside the story marked `placeholder`. `editFile(cut, {name, size})` writes the
edit `film.mjs edit` assembles. A production keeps only its chapters, windows and footage names.

Playing a cut (`story-clock.mjs`): a cut is plain data, spans `[from, to, camera?, mark?]` of a story clock played back
to back. `spanAt(spans, local)` gives the story time, camera and seconds into the span at a second of playback (with
no cut, the story itself), `cutSeconds(spans)` its length. `footageSpans(name, { prefix, cuts, cards, library })`
names a footage file's spans and cards: a cut, numbered cuts (`<name>-0`, `<name>-1`, ...) played as one film, a
library shot or the whole story. `editSegments(edit, film)` splits an edit's footage at those spans (the story time and
camera under every edit second, what a sound mix follows) and `editCards(edit, film)` moves the cards into the edit,
so picture and sound read one copy of the cuts.

```js
import { editSegments, spanAt } from './tools/shot/story-clock.mjs';

const film = { prefix: 'show', cuts: { teaser: [[0, 4, 'wide'], [10, 12]] }, cards: {}, library: [] };
spanAt(film.cuts.teaser, 5); // { time: 11, camera: null, u: 1 }
editSegments({ seconds: 6, picture: [{ footage: 'show-teaser', from: 0, to: 6 }] }, film).length; // 2
```

Re-timing to a new voice (`cue-sheet.mjs`): a production keeps its paragraphs' voiced lengths as a JSON array and
compiles its edit from them. `cueSeconds(sheet, count)` reads a cue sheet (`[{ file: 'N001.wav', seconds }]`, any
order), `cueChanges(old, new)` lists the re-voiced paragraphs, and `retime({ argv, cues, cuesFile, write })` is the
command: `--cues=<sheet>` alone checks (exit 1 when the edit is timed to old lengths), `--write` stores the new lengths
and writes the files `write(lengths)` compiles from them (`compactJson`).
Tests: tests/shot-edit-compiler.test.js, tests/shot-story-clock.test.js, tests/shot-cue-sheet.test.js,
tests/shot-cut-frames.test.js.

`tools/shot/camera-check.mjs` checks every camera of a cut on real frames: `checkShot(spans, {id, path, cut})` makes a
640 x 360 draft shot file with a probe at each span's start, middle and end; `runCameraCheck(file, {out, record})`
renders it, reads the page's `sightClearance` measures (`window.showcase.qaReport()`), judges each still's tone
against its intended lighting (`frameTone`), and writes a labelled `check-sheet.png`, `cameras.json` and, with
`record`, the rows a test reads. Tests: tests/shot-camera-check.test.js.

### Private production entries

A production owner can keep the film outside the public checkout. Place a record named `sample.json` in the runner user's `.margo/productions` folder. Set `entry` to the absolute path of a trusted, self-contained ES module and `sha256` to its 64-character lowercase SHA-256 digest. A job names only the record and digest. Changing either the job digest or the approved bytes makes the job fail. The entry runs with the runner's normal permissions. Its owner must pin any additional scripts or assets it uses and pass the selected snapshot to its engine loader.

For example, a private module can export `async function run({ directory, snapshot }) { console.log(directory, snapshot); }`. Submit it through the public job writer from the repository root, with `MARGO_JOBS`, `ENGINE_COMMIT` and `PRODUCTION_SHA256` set for the production:

```js
import { writeJob } from './tools/shot/queue.mjs';
writeJob(process.env.MARGO_JOBS, {
  format: 'margo-shot-job', version: 1, script: 'tools/shot/private-production.mjs',
  args: ['sample', process.env.PRODUCTION_SHA256],
}, { baseline: process.env.ENGINE_COMMIT });
```

The runner imports the bytes it verified. This uses Node.js contributors' [ECMAScript modules documentation (2026)](https://nodejs.org/api/esm.html#data-imports) and the SLSA working group's distinction between submitted parameters and builder-controlled inputs in [Build Provenance (v1.1, 2025)](https://slsa.dev/spec/v1.1/provenance).

Physical decisions belong to packages. At the shot entry and before cached film assembly, the build follows local static imports and literal dynamic imports from the actual picture source. It rejects inline collider definitions, local body construction, recognized contact-decision callbacks and manual approval flags. An unreadable module or computed local import fails the check. This source check catches an identifiable class of film errors. It cannot prove that all touching surfaces meet. That requires solver evidence for each object and frame.

Capture records the recursively checked picture sources by SHA-256. Standalone encoding and cached assembly recheck that record. Each decoded frame must match its captured RGBA hash, and each edit input must match the completed MP4 hash recorded for it. Missing records or mismatches stop export, including for draft frames and old caches.

Film code is ordinary code: it may import public Margo entries and local film modules and hold its own logic, data and artistic direction. What it may not hold is contact work (Scott, 2026-12-05: collision never goes in a film, so the next film does not rewrite it). The source check refuses, in every reachable module: collider and joint construction and geometric queries on a physics world or kernel (`addCollider`, `addBody`, `addJoint`, `raycast`, `shapeCast`, `intersectShape`, `contacts()` and the rest of the list in `tools/shot/package-picture.mjs`); imports of the physics kernel entries and of `shapeCollider` or `jointOptions`, which bypass `applyGLTFPhysics` and `bindGLTFCollisionSurfaces`; collider descriptions (`shape` with collider parameters, `colliders`, `halfExtents`); film-written contact decisions (`clearance`, `acceptPose`, `supportCheck` and the like); manual pass flags; and dynamic code (`eval`, `Function`, `constructor` access). There is no exemption flag. A film that needs its own contact code moves it into its owning package. A shot's `page` may carry only the keys `shot-file.mjs` defines (its page hooks `apply`, `overlay`, `ground` and the rest name functions of the checked page); an unknown key fails. The engine's own compression calibration source is checked against its Git blob.

A package-only shot page can load its authored GLB and its physics as follows.

```html
<div id="viewport"></div>
<script type="module">
  import {createStage} from '@margoengine/stage';
  import {loadGLTF} from '@margoengine/gltf/pbr';
  import {bindGLTFCollisionSurfaces} from '@margoengine/gltf/physics';
  import {Physics} from '@margoengine/physics';
  const stage = await createStage('#viewport', {controls:false});
  const model = await loadGLTF(stage.engine, './room.glb');
  await Physics.load();
  const world = Physics.attach(stage.engine);
  bindGLTFCollisionSurfaces(model, world);
  globalThis.showcase = stage;
</script>
```

The render driver checks every drawn, registered glTF primitive at each picture subframe and requires its live posed collision surface. Each mesh node supplies `extras.margo.contact`. The model document names a single stationary world reference node in `extras.margo.worldAnchor` and that node declares `{"mode":"fixed"}`. Every other structure or prop needs a verified path of attachments or supports to this reference. A supported or attached component lists contacts on its mesh, for example `{"mode":"supported","samples":[{"primitive":0,"vertex":12,"target":{"node":2},"direction":[0,-1,0]}]}`. A target in another loaded model also names its unique model root in `target.model`. A sample uses a world-space direction and the current world position of its authored vertex. The solver queries the receiving mesh from 2 mm behind the sample to 3 mm ahead and checks that the surface faces the sample. A missing target, a moving fixed surface, an unsupported mode or an unbound primitive stops the take.

The same page can configure the sky, lighting and image passes through public package calls. Add these calls after the stage and model setup. A camera move uses a `camera` track in the shot JSON.

```js
import { Sky } from '@margoengine/sky';
import { addLights } from '@margoengine/stage/lights';
import { Tonemap } from '@margoengine/tonemap';
import { FXAA } from '@margoengine/post/fxaa';
Sky.attach(stage.engine, { hours: 16, timeScale: 0 });
await addLights(stage, [{ type: 'point', position: [0, 3, 2], intensity: 30 }]);
Tonemap.attach(stage.engine, { curve: 'neutral', exposure: -0.5 });
FXAA.attach(stage.engine);
```

The gate also accepts `addSky(stage, options)` from `@margoengine/stage/sky`, `Bloom.attach(engine, options)` from `@margoengine/post/bloom`, and inline settings for the built-in Tonemap controls. The scene still requires verified solid surfaces and an authored world anchor on each frame. [Khronos Group, PBR Neutral Tone Mapper (2024)](https://www.khronos.org/news/press/khronos-pbr-neutral-tone-mapper-released-for-true-to-life-color-rendering-of-3d-products) · [Timothy Lottes, FXAA (2011)](https://developer.download.nvidia.com/assets/gamedev/files/sdk/11/FXAA_WhitePaper.pdf) · [Jorge Jimenez, Next Generation Post Processing (2014)](https://www.iryoku.com/next-generation-post-processing-in-call-of-duty-advanced-warfare/)

For open water, use `addProductionWater(engine, bedModel, options, sky)` from `@margoengine/water/production`. Import and bind the same bed model using `bindGLTFCollisionSurfaces`. Author `extras.margo.waterBed` on the glTF document as an array of `{node, primitive, triangle}` triples naming upward-facing submerged triangles. Each accepted subframe samples the submitted wave surface over each triangle centre and requires the first solid ray hit to be the bound bed face. A missing draw, dry witness or obstructed bed fails capture. With a curved horizon, witnesses belong on the near grid. Set `screenSpaceReflection: {}` for the built-in SSR and HDR refraction stack, and `refractionEdgeFade` to control the edge fade. [Khronos Group, glTF 2.0 Application Specific Data](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#application-specific-data)

For an `EXT_mesh_gpu_instancing` model, import `instancing` from `@margoengine/gltf/pbr-instancing` and load the model with `loadGLTF(stage.engine, './set.glb', {decoders: {instancing}})` before binding its surfaces. The source gate requires this decoder on every load of that model. The binder uses the mesh node’s authored collider and checks each drawn copy independently. A contact targeting an instanced support names its zero-based row in `target.instance`. [Khronos Group, EXT_mesh_gpu_instancing](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing)

The dev render runner can execute `tools/shot/test/physical-capture.mjs --runner` on a pinned commit. It captures a floor and two instances with a moving camera and the registered sky, lights, tone mapping and FXAA. The check covers solver evidence, pixel hashes, encoding and editing. Runner mode uses a temporary directory under the renders root and clears it on exit.

In addition to validating each witness, the package uses the Margo Physics broad phase and the posed model's triangle hierarchy to reject intersecting components, including crossings away from a valid support and fully enclosed parts. Closed shells use exact winding and closest-point queries. Pose changes invalidate the pair result. The narrow phase keeps the 0.1 mm spatial tolerance that distinguishes contact from penetration. Geometry self-intersection within one primitive, sweeps between sampled poses, load stability, and the historical accuracy of a model need their own evidence. Flexible and fluid surfaces need corresponding package evidence before this production format can admit them. The compression test's deterministic calibration is ineligible for film editing. [Generalized winding numbers](https://igl.ethz.ch/projects/winding-number/)

For a rigid part with an authored own-mesh convex hull, use the same world for `applyGLTFPhysics` and `bindGLTFCollisionSurfaces`. The binder borrows the imported solver collider and checks the rendered transform against the committed pose. Bind before the world steps, set `interpolate: false` and author CCD on the body. For a falling and landing rigid part, the `dynamic` model contact role uses committed steps and contact manifolds from the same solver, with every-step CCD enabled. Its contacts must agree with the drawn surfaces. Fixed, supported and attached parts retain their authored contact obligations. Capture refuses an awake solver step without continuous-collision evidence. See [the glTF binding](../../packages/gltf/README.md#model-authored-collision-surfaces) for its current limits.

The render tool supplies elapsed shot time to the package verifier for each sub-frame. The verifier requires the exact number of fixed steps that the capture clock calls for. The initial pose has zero elapsed steps. This lets the camera see the release from its authored start, and an unchanged or prematurely advanced solver clock fails at the first mismatched frame.
Capture authenticates each frame's source digest, source frame number, solver count and pixels with the render account's HMAC-SHA-256 key. The encoder checks the frames before launching ffmpeg. Editing checks an authenticated output record. The account creates its key once under its own `.margo/capture` directory, outside the production files. Verification uses that account. A different account needs independently trusted access to this key. An unsigned cache or a film-written approval cannot be promoted. This protects against modified production records. An administrator or an unrestricted program running as the render account is inside the trust boundary. [HMAC specification](https://www.rfc-editor.org/rfc/rfc2104.html)
Render receipts also bind the model file, the external buffers and textures it names, and the implementation used to check the current pose. Changing an authored boundary or the solver invalidates a prior receipt before encoding. A certified load names a local glTF or GLB with a literal URL; an unresolved model path fails before capture.

When exporting a GLB with Blender’s stock exporter, enable **Custom Properties** to carry the `margo:contact`, `margo:contactTarget` and `margo:contactPoints` tags through `bake-model-boundaries.mjs`. The baker converts the tags into the same vertex references and world anchor it produces from a Margo add-on export. [Blender 5.2 Manual, glTF 2.0 Custom Properties](https://docs.blender.org/manual/en/5.2/addons/scene_gltf2.html)

For a static set of indexed GLB meshes already resting on their supports, use Margo Physics to author the contact witnesses directly.

```sh
node tools/shot/contact-tag.mjs room.glb room-with-contacts.glb
```

The tool defaults to casting down along world −Y and writes each witness direction in its mesh's local frame, the frame the frame check turns with the posed mesh. It chooses the only mesh without a support as the world anchor. Set `--anchor Floor` to identify the intended base, or `--direction=0,-1,0` to supply a different world direction. The tool uses the same contact distances and surface-facing check as capture. It preserves existing verified local contacts, writes at most four witnesses per newly tagged mesh, and requires each mesh in the active scene to connect to the anchor. A gap, overlap or unresolved support path fails. The output is a new GLB with the same geometry bytes and added boundary metadata. Animated, skinned, morphed, instanced and LOD meshes are outside this authoring path. Capture still verifies the current pose and contacts on each subframe. [Khronos Group, glTF 2.0 node transforms](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#transformations) · [Tomas Möller and Ben Trumbore, Fast, Minimum Storage Ray-Triangle Intersection (1997)](https://doi.org/10.1080/10867651.1997.10487468)

To check an asset's authored contacts before any render, audit it on the CPU:

```sh
node tools/shot/contact-audit.mjs train-lod0.glb line.gltf
```

The tool decodes each model with its `margo:` tags, builds it as a film page does (no GPU work), binds its collision
surfaces in one physics world at rest and lists every missed contact: node, instance, vertex, posed point, direction,
signed gap to the declared receiver (along the posed world direction) and the nearest other surface the point does meet along its direction, which names
the receiver a wrong target should be. It also lists every pair of parts that pass into each other, in every level
state `lodSwitch` can show (`overlaps`), which the frame check would stop the render on. It prints counts by node
family first; `--json` writes the list. It exits 1 when anything misses or overlaps and 2 when the audit cannot run. Load every model the contacts name; a target in a model not given is
listed as unresolved.

A model with level-of-detail groups (`<name>_lod0`, `<name>_lod1`, ...) is audited in every level state
`lodSwitch` can show, never with every level drawn at once (no runtime state): each pair of switched groups meets in
every pair of their levels (`lodStates`: each uniform level, then, for each bit of the group index and each ordered pair
of levels, the groups with that bit at one level and the rest at the other), so a contact from one group into another
is checked whichever two levels are drawn. Each miss carries `levels`, the group members drawn when it missed. A
receiver named by one level's own object (`line_16_ms110`, drawn only at level 0 of `line_16`) from a part of another
group is unresolved at mixed levels; name the receiver's levels `<name>_lod0`, `<name>_lod1` so the target `<name>`
follows the drawn one ([FORMAT.md](../../packages/blender/FORMAT.md), Levels of detail).

Two kinds of contact cannot be met with the models at rest. They are listed and counted apart, never as misses, and
never pass silently:

- Rolling treads of a model that is not placed: a train stands at its own origin, not on its rails. Place it on its
  track with `--place <model-file>=<x,y,z,yawDeg>` (yaw in degrees about +Y) or `=<16 numbers>` (a rigid column-major
  4x4); the treads of a placed model are then checked like any other contact. When nothing else is left the tool exits 3.
- Contacts on the film's terrain (`embedded`, or `supported` on `terrain`) when no terrain is given. Give the film's
  terrain manifest with `--terrain <terrain.json>`: `encoding` (little-endian u16, row-major, metres = 500 + sample /
  16), `grids.{corridor?, near, mid, far}` each `{ file, width, height, spacing, origin }` (row 0 at minimum z, files
  beside the manifest) and optional `holes.polygons`. The tool reads it as the film does, through
  `@margoengine/terrain/height-grid` (`gridHeightField` per grid, `nestedHeightField` with the finest covering grid
  first) and `@margoengine/terrain/holes` (each polygon cut even-odd by 0.5 m cell centres on the near grid's lattice),
  and binds it as the contact terrain, so the contacts are judged as the film's frame check judges them at close
  range. An unknown encoding fails. When nothing else is left the tool exits 4.

```sh
node tools/shot/contact-audit.mjs train-lod0.glb line.gltf --place train-lod0.glb=120.5,3.2,-40,90 --terrain valley/terrain/terrain.json
```

`auditContacts(files, { place, terrain })` returns `{ surfaces, misses, notAtRest, needsTerrain }`; `placement`,
`manifestTerrain` and `missFamilies` are exported for scripts. `terrain` is a manifest path or a terrain contact surface
(`{ drawnHeightAt, drawnHoleAt }`), so a script can audit against the coarser ground a distant clipmap ring draws. The
frame check's own error (`N contacts missed on this frame`) lists the first 20 misses and then every miss counted by node
family and kind (`By node: 912 line_#_ballast_#_lod1 supported on terrain, ...`), so a render log carries the whole set.

Independently tagged static sets can rest on one shared foundation. Export both in their installed positions and use
`tagFoundationSeat(setBytes, {foundation: foundationBytes, model: 'foundation'})` from `contact-tag.mjs`. The tool
proves the source's bearing on the foundation's fixed mesh by casting against both assets' posed boundaries. It
writes cross-model witnesses on the source's former world anchor and preserves its internal contact paths. Author
`extras.margo.contactModel: 'foundation'` on the receiving GLB and bind all assets in the same physics world. They then
share one fixed world reference. Capture still refuses gaps, penetration, a renamed receiver and missing original support.

An asset with baked `margo:contactPoints` becomes contact intent (packages/blender/FORMAT.md, Contact intent) without a
Blender rebuild: `node tools/shot/contact-intent.mjs train-lod0.glb train-intent.glb [--joints joints.json]`. Only the
JSON changes (the binary chunk is copied byte for byte); then audit the converted file with `contact-audit.mjs` as above. It refuses a
receiver loop (a part that rests only through itself, followed through per-point receiver lists and per instance
row, so one bottle resting on another of the same object is named as `Bottle instance 0 -> Shelf -> Bottle instance 0`)
and an instanced object whose rows mix bearing and sideways points (`rows i are held sideways while the others bear
down`: one instanced object has one mode, so move those rows to an object of their own).

Once it passes, install it on the render machine as a job: `node tools/shot/install-asset.mjs train-intent.glb
alpine-railway/train/train-film --nas "YouTube Assets/Blender/blender-library/alpine-railway/train/train-film"` copies it
into the local library (default the served one, `MARGO_ASSET_LIBRARY`), checks the copy's SHA-256 and queues the NAS
copy (tools/nas, size and SHA-256 checked there); it prints the SHA-256 to check the NAS file against. Name several
files before the folder to install an asset folder in one job (`asset.json part.json part.glb track/kit/sleeper/<id>`):
all must exist or none is copied.

### Compile a shot list from CSV

Save the shot list as UTF-8. Put dialogue with commas, quotes or line breaks in double quotes and double any quote inside the field. An empty narration line leaves that shot silent. [Yakov Shafranovich, RFC 4180 (2005)](https://www.rfc-editor.org/rfc/rfc4180) · [W3C, Model for Tabular Data and Metadata on the Web (2015)](https://www.w3.org/TR/tabular-data-model/)

```csv
shot,seconds,camera preset,subject,narration line
room-wide,4,dolly,crate,"The crate, still in place."
room-detail,2,dolly,crate,
```

Save the production’s camera presets and subjects in `cameras.json`. Camera keys use times from 0 to 1 across each shot, positions in metres relative to the subject, and vertical field of view in degrees. A key’s optional `target` is also relative to the subject and defaults to its centre.

```json
{
  "page": "tools/shot/test/physical-stage.html",
  "fps": 24,
  "subjects": {
    "crate": { "target": [0, 0.3, 0], "size": 0.6 }
  },
  "cameras": {
    "dolly": {
      "keys": [
        { "time": 0, "position": [2, 1.2, 3], "fov": 42 },
        { "time": 1, "position": [1, 0.8, 2], "fov": 42 }
      ]
    }
  }
}
```

```sh
node tools/shot/shot-list.mjs shots.csv --config cameras.json --out shot-list --draft
```

The tool rounds each cut boundary to the nearest frame and rejects shots shorter than one resulting frame. It writes standard `shot-<id>.json` files and an `edit.json` accepted by `film.mjs edit`. The edit expects verified footage named `<id>.mp4` and records the planned narration in `narration` (WAV names and starting times) and `narrationLines` (text). Render and encode each shot before assembly. The optional `--draft` switch uses the draft picture settings. The output directory must be new.
