# Project instructions

This is the working instruction file every AI coding agent reads before each task.
Dated entries are decisions by Scott Campbell, the project lead.
It is published as is, so you can see how the engine is built.

## v1.0.0 core freeze

- Treat `@margoengine/core` and the stage facade as feature-frozen for v1.0.0. Do not add features to either, including material graphs, skinning math, or post-processing passes.
- Freeze = no new features; core bug fixes go in core (Scott, 2026-10-24). Fix a bug or unsafe API in core itself, with a test, within the size gate; never leave it because core is frozen. Details: `docs/conventions.md#core-freeze`.
- Core is the last resort (Scott, 2026-10-31): change `@margoengine/core` only when no package can hold the change AND it fixes a bug or flaw that will cause an engine failure. Looks, quality, options and features go in packages. A core change states in its commit why no package can hold it and which failure it prevents. Features and options ask Scott first; a core bug fix does not (Scott, 2026-11-15: "fix what needs fixed").
- Zero-byte additions (Scott, 2026-11-10): a feature may go into core or the stage facade, freeze or not, when it adds 0 bytes to the core + stage root gzip (`npm run measure:size` unchanged), for example a lazy `import()` swap inside an existing feature entry. The commit states the measured before and after figures.
- Exception (Scott, 2026-10-27): the stage facade was lifted from the freeze for ONE restructuring, a bug against "pay only for what you import": its optional-package methods moved out of the `Stage` class into feature entries (`@margoengine/stage/gltf` `addGLTF`, `/sky`, `/particles`, `/effects`, `/environment`, `/shadows`; the `./cad` entry was removed on Scott's go, 2026-10-29), so the stage root holds no `import()` of an optional package. Core stays untouched; the freeze applies again after this change.
- Exception (Scott, 2026-10-29, "do the core add i agree"): core gains ONE option, `EngineOptions.powerPreference` ('low-power' | 'high-performance'), passed to `requestAdapter` at creation and on device restore; unset keeps the old behaviour. The freeze applies again after this change.
- Core + stage gzip stays below **25,000 bytes** where it can; a needed core fix may raise the limit in scripts/core-budget.js in the same commit, stating the measured before and after, up to 30,000 bytes and never higher (Scott, 2026-11-15). The build fails at the limit or above; `npm run measure:size` prints the figure.
- Exception (Scott, 2026-11-10, 'Yes, allow it'): core accepts an empty Geometry with zero vertices and zero indices. It uploads nothing, draws nothing and supports normal mesh updates/disposal; malformed partial inputs still reject. The freeze applies again after this change.
- Exception (Scott, 2026-11-10, "Approve"): four core changes so large scenes work, about 100 to 250 B gzip in total: (1) `requestDevice` also asks for the adapter's `maxBufferSize` and `maxStorageBufferBindingSize`, at creation and on device restore; (2) the `Geometry` vertex cap follows a default device's 256 MiB `maxBufferSize`; (3) no instance-buffer binding passes the device's storage binding limit; (4) the backbuffer cap follows the device's `maxTextureDimension2D` instead of a fixed 4096. Each lands in its own commit with its measured size. The freeze applies again after these changes.
- Exception (Scott, 2026-11-11, "Yes fix core", accepted at +40 B): core destroys evicted clear-colour buffers (`packages/shared/clear-color.js`, once submitted work is done); core + stage went from 24,686 B to 24,726 B gzip and core from 22,083 B to 22,125 B. The freeze applies again after this change.
- Exception (Scott, 2026-11-11, bug-sweep core rows approved): core's `uploadRows` reads its dirty-row words 16 bits at a time, so no JIT tier boxes a full 32-bit word (KB0378); core + stage went from 24,726 B to 24,743 B gzip and core from 22,125 B to 22,145 B. The freeze applies again after this change.
- Exception (Scott, 2026-11-11, bug-sweep core rows approved): an out-of-memory `uncapturederror` (an allocation made outside an error scope failed) is reported once through `engine.onError` and rebuilds the device as after a loss, instead of failing every later frame (KB6434a); core + stage went from 24,743 B to 24,812 B gzip and core from 22,145 B to 22,211 B. The freeze applies again after this change.
- Exception (Scott, 2026-11-11, bug-sweep core rows approved): core's direct light uses the height-correlated Smith G2 (Heitz 2014) in place of the separable G of the 2021 glTF Appendix B, with its WebGL2 twin and gltf-pro (KB5875a); core + stage went from 24,812 B to 24,808 B gzip and core from 22,211 B to 22,207 B. The freeze applies again after this change.
- Exception (Scott, 2026-11-11, "fix C the core"): core's GGX D writes its denominator |n x h|^2 + a2 nh^2 (the same value for unit vectors) so float32 does not cancel it on smooth surfaces (KB6016c); core + stage went from 24,808 B to 24,825 B gzip and core from 22,207 B to 22,225 B. The freeze applies again after this change.
- Exception (Scott, 2026-11-11, "Do it the right way"): the stage facade gains ONE option, `createStage` `background` (`#rgb` or `#rrggbb`, or null), which sets `engine.scene.background` once at creation; core + stage went from 24,825 B to 24,848 B gzip (`npm run measure:size`, raw 61,288 to 61,345). The freeze applies again after this change.
- Exception (Scott, 2026-11-11, "Fix it"): an uncaptured GPU error that is not out of memory (a validation error from any code using `engine.gpu`) is thrown by the next frame once and then cleared, instead of by every later frame until `rebootDevice()`; core stayed at 22,225 B gzip and core + stage went from 24,843 B to 24,844 B (`npm run measure:size`; raw 53,470 to 53,484 and 61,333 to 61,347). The freeze applies again after this change.
- Exception (Scott, 2026-11-25, "I approve the add to core"): core gains ONE plugin option, `late`, so physics steps after the frame's animation and animation-driven bodies no longer trail the picture by a frame (KB-PHYS-FRAMEORDER1); core went from 22,163 B to 22,184 B gzip and core + stage from 24,811 B to 24,832 B (`npm run measure:size`, Mac builds; the workstation measures 14 B less). The freeze applies again after this change.
- Exception (Scott, 2026-11-26, GAP-FILM-MSAA approved): core gains ONE option, `EngineOptions.antialias`, so a fixed-size backbuffer can keep MSAA: `exactSize` alone still means a fixed size and 1 sample, `antialias: true` with it keeps the size and takes the quality tier's samples, and `antialias: false` makes any engine single-sampled; core + stage went from 24,820 B to 24,846 B gzip (`npm run measure:size`, raw 61,038 to 61,081). The freeze applies again after this change.
- Exception (Scott, 2026-11-27, "Yes to all", three core features in their own commits): (1) snapshot rendering: `DrawOptions.snapshot` records core's batch loop into a render bundle once and replays it while the draw's bind group (and so its pipeline) is the recorded one, the rest in `@margoengine/culling/snapshot`; core went from 22,369 B to 22,479 B gzip and core + stage from 24,989 B to 25,099 B (`npm run measure:size`, raw 61,423 to 61,731), the limit in scripts/core-budget.js rising from 25,000 to 25,100 B; (2) multi-draw: a redirected batch draws `Batch.draws` indirect argument sets in order, in one `multiDrawIndexedIndirect` call with `Batch.multi` (the multi-draw-indirect proposal), the rest in `@margoengine/culling/multidraw`; core went from 22,479 B to 22,525 B gzip and core + stage from 25,099 B to 25,149 B (raw 61,731 to 61,864), the limit rising to 25,150 B; (3) dual-source blending: no core bytes, since `EngineOptions.features` already requests `dual-source-blending` where the adapter has it; the rest is gltf/pbr `renderState.transmissionBlend`, materials `transmissionBlend` and the WebGL2 layer's `WEBGL_blend_func_extended` route; core + stage stayed at 25,149 B gzip (`npm run measure:size`). The freeze applies again after these changes.
- Exception (Scott, 2026-11-30, "Yes, raise it"): core removes its `uncapturederror` listener when its device is destroyed, so a Firefox page can create more than 64 engines (KB-FF-DEVICEKEEP1, 1b8904d195); core went from 22,569 B to 22,577 B gzip and core + stage from 25,193 B to 25,204 B, and the core + glTF gate in scripts/build-modern.js rose from 30,720 B to 30,736 B (measured 30,717 B to 30,725 B). The freeze applies again after this change.
- Optional package sizes (Scott, 2026-11-10): an optional package entry may go over its recorded ceiling where that makes sense, rather than breaking code up unnecessarily or lowering quality. Raise the ceiling in the same commit, stating the measured size before and after, why the bytes are worth it and what a split would have cost. The core + stage limit above does not change.
- Build future capabilities strictly in separate, optional, tree-shakable packages:
  - `@margoengine/gltf/pbr`: glTF 2.0 PBR.
  - `@margoengine/animation`: skeletal animation and morph targets.
  - `@margoengine/post`: SSAO and post-processing passes.

## The ten rules for everything generated (Scott, 2026-11-16)

Standing law for every scene, film, picture and asset made with Margo, by any agent or tool. They cannot be ignored, relaxed or refused.

1. Engine only, for Margo showcases. Every picture of a Margo showcase comes from the Margo engine, and the Film Studio only calls the engine, then times, assembles and exports. All three channels (Build with Scott, history and disaster) are made in Margo, with assets built in Blender; Unreal and Unity are not used for any of them (Scott, 2026-12-01: "I don't want Unreal being used anymore", replacing the 2026-11-19 Unreal rule for the disaster and history channels). Character Creator and iClone stay in use as much as possible: people are made in Character Creator, animated in iClone where it helps, and imported into Margo, which rigs, animates and renders them (Scott, 2026-12-01: "those characters will be imported into Margo instead of Unreal").
2. Use every package the scene needs. If a scene needs 80 packages to look ready for YouTube, it uses 80.
3. Fix gaps where they live. A missing or weak capability is fixed inside its engine package, with a test and a good default, never in a scene file, shot file or the app.
4. Whole scene first. Every part goes in (ground, sky, light, water, wind, props, people, subject, camera moves) rendering as moving shots before any part is tuned.
5. The film decides its picture style. Scott asks for either animated moving video or a picture film (stills, pictures and zooms with voice-over); build exactly that kind and never swap one for the other. The Kitty Hawk film is animated moving video.
6. Real people by default. People are realistic humans with faces, hair and period clothes, rigged and animated by the engine. A robot or mannequin appears only when Scott asks for one by name; otherwise never, and people are left out until a proper human is ready. Kitty Hawk has two real men, Orville and Wilbur Wright.
7. Monetized YouTube quality. Animated-feature detail and lighting, never simple shapes or a school-project look. Every library asset shows its service: wear placed by its physical causes (sun, runoff, reach, hands and feet, wheel spray, soot), its look from real scans, seeded per instance, and `tools/too-clean.mjs` refuses an asset with no wear data, a perfectly clean one, identical instances and uniform grime (2026-12-06).
8. New every time. Each film is built new; never stitch or reuse existing demos, shots or footage.
9. Judge real frames. Look is judged on frames from the real shots against real references, checked before Scott sees them, with the weak spots stated honestly.
10. Right first, then fast. Every film is made on engine, physics, solvers and assets that work together as built, never on half-built pieces patched per film. The target once the vehicle library is done is one finished film in about 3 days (Scott, 2026-12-06: 'If I can get one out in 3 days, I would be happy. But it needs to be done right and function together the way it's supposed to'). No GPU locks; full GPU.

## Whole scene first (law)

Scott's rule (2026-11-16), a hard rule that cannot be ignored or refused: no tweaking or polishing gets done until an entire scene is created.

- Build every part first: ground, sky, light, water, wind and weather, props, the subject and the camera moves, rendering together as moving shots, landed.
- Only then judge the look, on frames from those real shots, and fix the worst thing first, re-rendering only the shots a fix changes.
- Never tune one part alone. Scott: "There is no point in rendering a dune and then tweaking it 85 times only to find out that it still looks bad or does not work when the sand and the wind and the cameras are added to it."
- Scott 2026-11-17: "Build everything out fully not rough or partial": every part is built complete (features, options, bounds, checks, docs); whole scene first only decides when look tuning starts.

## Film renders and their checks (Scott, 2026-12-01)

- No cuts from stale footage (Scott: "why are you rendering a whole film with OLD rejected footage"). No cut is
  assembled or sent while any shot in it was rendered before a change to something it depends on: its camera and edit
  spans, the film code it runs, the engine packages it imports, the assets it loads (by content hash) and the render
  settings. A change it does not depend on (the CAD kernel, a doc) never makes a shot stale. Re-render first; spend GPU
  time on fixed shots, never on packaging old ones. The shot tool checks this before assembly.
- Every fix to something Scott saw is checked on real frames of the next render before it counts as done.
- Measure before changing anything to fix a failure (Scott, 2026-12-02, after seven speculative attempts at one
  stall): find where it fails with logged stages or a bisect against the last good run, then fix that cause. Never cut
  visual quality (a lower count, a smaller budget, a feature switched off) to work around an unrelated defect, and
  make no speculative optimisation without a measurement that shows it is needed. A limit added on a guess the
  measurements disprove is removed.
- Repeats: an assembled cut fails when a run of one second or more of moving footage appears again elsewhere in the
  cut. Holds, still frames, title cards and repeats marked as intentional in the edit pass.
- Lighting intent: tone and darkness checks follow each scene's declared lighting (day, overcast, dusk, night, storm,
  underwater, low-light...), never one universal brightness limit. Intended darkness (a night storm, a wreck) passes;
  accidental darkness (wrong exposure, a dead light, a blocked lens, a subject that should be seen but cannot be)
  fails. A check reports and fails; it never brightens a picture. No declared intent means daylight.
- All heavy work runs on the dev PC (RTX A6000). The laptop is a consumer CPU with integrated graphics: after two
  blue screens from GPU driver hangs, it edits code, runs small unit tests and git only. Every render, WebGPU or
  browser test, GPU check, Blender job, full build, scene or forest computation (placing a forest's trees, building
  hero trees, terrain grids), page-load timing and any long CPU run goes to the dev PC as a render-runner job (Scott,
  2026-12-02: "EVERYTHING must be done on dev"). Files go from the dev PC to the NAS through `tools/nas` (the "Margo copy to NAS" task, size and
  SHA-256 checked), never relayed through the laptop.
- Shared machines: delete only your own exact folder, after checking it for junctions and symlinks
  (`cmd /c dir /AL /S <folder>`); never run Windows PowerShell 5.1 `Remove-Item -Recurse` on a folder that holds
  links, since it follows them into other folders.
- SSH to the dev PC: everything a lane runs over SSH lives in Windows session 0, whose desktop heap is small; leftover
  processes filled it twice on 2026-12-01 and every SSH login was then reset. Use one short session per check, poll
  no more often than every 2-3 minutes, and end every headless Chrome, node, PowerShell or ffmpeg a run leaves behind
  before reporting. When logins are reset, stop retrying and have Scott run `tools/render-pc/Fix dev SSH.cmd` at the
  machine (it keeps render jobs running).
- Up to three building lanes (Scott, 2026-12-06, replacing the 2026-12-01 one-lane rule: "I need the folders deleted
  once you're done with them and don't leave 100 folders"). At most three agents build at once on the laptop, each in
  its own worktree on files the others do not touch, and each pushes every piece to `main` as soon as its tests pass;
  nothing waits on a branch. A lane's worktree and branch are deleted the day its work is on `main`. The coordinator
  clears any leftover with `node scripts/worktree-report.mjs`. Other agents only do short read-only lookups.
- Dev PC lanes (Scott, 2026-12-06, "it could run like 5 lanes and make things go faster"): the dev PC Claude session
  may run up to three building lanes of its own, so at most six build at once across both machines. They share ONE
  checkout, `C:\MargoDev\engine`, with a worktree each under `C:\MargoDev\lanes\<lane>` (worktrees, never extra
  clones: parallel clones once filled that drive), take only tracker items the laptop coordinator assigns in
  `from-laptop.md` on files no other lane touches, land on `main` by the same flow, and delete each worktree and
  branch the day its work is on `main`. Render jobs come first: a dev lane yields the GPU and stops a build that
  slows a running render.
- No other clones on the dev PC (the lanes' one checkout above is the only one): renders run only in the render runner's own checkout and its pinned snapshots under
  `C:\MargoRenders\snapshots`, submitted as jobs to the NAS job folder (`<NAS root>\Margo Engine\jobs`,
  `tools/shot/queue.mjs submit --to`), never as long processes over SSH. A job's scratch output goes only under
  `C:\MargoRenders\<Film>`, and every folder a job makes is deleted before it reports done.
- The render PC's one-click repair and setup tools live in `tools/render-pc` (SSH repair and diagnosis, drive cleanup,
  runner setup) and `tools/nas` (the NAS copy task); fix them there, never only on a NAS copy.

## Engine first: every production fix lands in the engine (Scott, 2026-12-01, mandatory for all lanes)

Every defect found while making a film is fixed at its root cause. If another film, application, simulation or
developer could benefit from the correction, it goes into the right Margo package, solver, shared kernel or reusable
production tool, never only into a film. Owners, for example:

- Terrain grounding, floating structures, terrain pop-in, texture shimmer and LOD transitions: the terrain packages.
- Tree geometry, crown density, vegetation distribution and forest-floor interaction: the vegetation and biome packages.
- Seated and standing eye heights, lens behaviour and camera obstruction: the camera and cinematography packages.
- Lighting intent, exposure checks and stale lighting-bake detection: the lighting and cinematic packages.
- Wheel contact, bogies, suspension and railway dynamics: the railway physics and cinematic packages.
- Duplicate footage, timeline checks, render dependencies and footage freshness: the production tools (`tools/shot`).
- Water interaction, wakes, spray, foam, buoyancy and environmental coupling: the physics and environment solvers.

A fix is accepted only when it: (1) names and documents the actual root cause; (2) lives in the reusable package or
solver; (3) has a regression test that fails without it; (4) works independently of the current film; (5) does not
regress existing behaviour; (6) updates the public API report, docs, research citations and known limits where they
apply; (7) is consumed by the film through the package's public API; (8) is checked on real rendered frames or footage
where it shows on screen; (9) when it moves existing code out of a film, preserves that code's behaviour: the old and
new versions give the same numbers on the film's real inputs (or differences documented with their cause) and the same
frames before and after; and (10) is usable by a completely unrelated project without importing anything from a film,
shown by a test or README example that uses none of a film's files or data (`tests/no-film-imports.test.js` fails any
package or tool that imports from `examples/`); and (11) when reusable code moves from film code into a package, every
affected consumer (each film, example and tool that used the moved code or the code around it) passes an integration
test before the move lands, not only the package's own tests: its modules load and its pages run their setup and a
first frame (in node where possible, through the render runner on a snapshot otherwise). The `clamp` and `centreA` moves
of 2026-12-01 passed their package tests and broke every film page at load. A fix is never complete just because the
current film looks right.

One source of truth: when picture and sound (or any two consumers) depend on the same simulation, such as a train's
run along its track, both read one authoritative state from the package, never two implementations kept in step by a
drift test. Two copies can each look right and still diverge. A vehicle's simulation (for a train,
`@margoengine/cinematic/rail`) is the authoritative source of its position, velocity, acceleration and orientation, for
the vehicle, each car, bogie and wheelset, for every dependent system: picture, sound (rolling, braking, squeal),
particle effects (smoke, steam, sparks, dust), passengers and first-person walkers inside it, suspension and body
motion, lamps and cameras. No system computes its own competing version of that state; it reads the shared one.

Film files hold only what is genuinely that production's: historical data, assets, narration, artistic direction,
shot selection and scene configuration. Never hardcode a film's values into a package or solver; expose a parameter
with a good default instead. Every lane reports each fix with: root cause, package or solver, implementation file,
regression test, commit, verification status (tests, frames) and what future productions gain.

## Production and development run side by side (Scott, 2026-12-02)

Rendering a film never stops engine work, and engine work never corrupts a render.

- Production renders against a frozen, versioned snapshot: each film has an approved baseline (an engine commit, asset
  checksums and the film configuration), every render job names its baseline, and the render runner renders from a
  snapshot of exactly that commit, never from whatever main is at the time.
- Development carries on on `main` while films render.
- Validation: the per-shot dependency records show which completed shots a later commit changes; only those are
  re-rendered.
- Final assembly uses one approved baseline for the whole film, re-renders the affected shots against it, and refuses
  footage from mixed baselines or stale against it. Known defective footage never enters a final film.
- A draft (for example Last Train draft 02) is a review milestone, not a release.
- Snapshot safeguards (Scott, 2026-12-02), each in `tools/shot` with a regression test: a snapshot that any running or
  queued job names is never deleted, whatever the snapshot limit; a baseline records the whole production environment
  (dependency lockfile, compiled Wasm, shader set, external tools and their versions, GPU driver, asset checksums), not
  only the commit, and a job whose environment does not match refuses to run; and promoting a newer baseline keeps
  every finished shot whose dependency fingerprint is unchanged eligible for assembly, so only changed shots re-render.
- Outstanding work stays in its owning package, never in the film: shared train state in the railway simulation
  (`@margoengine/cinematic/rail`); crown lighting and needle geometry in vegetation (`@margoengine/procedural`,
  `@margoengine/biomes`); the track-relative camera rig in cinematography (`@margoengine/cinematic`); terrain LOD
  transitions in `@margoengine/terrain`; GeoTIFF and coordinate conversion in a reusable geospatial package; wrong pier
  and fitting geometry in the historical assets, caught by reusable validation checks; lighting-bake comparison in a
  lighting regression suite.

## Clean room: no files from other repos

Scott's rule (2026-10-24): Margo never uses files from other repositories, whatever their licence (MIT included).

- Write what Margo needs clean room, from public specs, papers and descriptions. Never copy, adapt or paste code or
  files from other engines or projects (three.js, Babylon, WAMR3D, WasmGPU, Blockbench, Crocotile, MagicaVoxel and
  the like), and never read their source while writing the matching Margo code.
- Other engines are run only where they live, in their own folder outside this repository (docs/benchmarking.md,
  "Comparing engines"). Margo's own benchmark scenes, harnesses and scripts are written clean room too.
- The one exception is large standard files that every engine uses, such as standard sample models, test assets and
  prebuilt decoders. Record each one's source and licence in `THIRD-PARTY-NOTICES.md`.
- Measured data sets are welcome (Scott, 2026-11-28: "Just use them and put in the third-party notice"): real
  measurements of people, animals, materials, sky, wind, water and the like (anthropometry, joint ranges, optical
  constants, spectra, gait data) may be downloaded and copied in under any licence that allows it, share-alike
  included, each credited in `THIRD-PARTY-NOTICES.md` with source, licence and what was taken. This covers data, never
  code: Margo never wraps or ships another library (Scott, 2026-11-28: "Just don't rap anything").
- Exception (Scott, 2026-12-02, "ok use that"): the production render tool (`tools/shot`) may run Margo's renderer
  natively in Node on Dawn, Google's official WebGPU bindings for Node (the same WebGPU implementation Chrome uses), so
  film renders are not bound by a browser page's memory ceiling. Dawn is only the WebGPU layer: every shader, material,
  light, pass and scene decision stays Margo's own. It is a dependency of the render tool only, never of any
  `@margoengine/*` package, and it is credited in `THIRD-PARTY-NOTICES.md`. Films switch to it only after a frame-by-frame
  parity test against the browser render of the same shot.

## Every mandatory gate fails closed (Scott, 2026-12-02)

A check that cannot do its job fails; it never reports success. This holds for every package, solver, film and
production tool. Found when `tests/film-undeclared-names.test.js` returned no findings because its checker could not
start, so its real checks passed while checking nothing.

- A missing dependency, binary or tool fails.
- Missing test assets or fixtures fail.
- A checker that cannot initialise (spawn error, import failure, non-zero or unknown exit, killed by a signal) fails.
- Zero executed tests, or zero files or items checked, is not a pass.
- Missing GPU results (no adapter, blank or uniform frames, empty readback, a skipped GPU suite) are not a pass.
- A timeout or an interrupted check is never reported as a pass.

Gates use the shared fail-closed helpers in the production tooling rather than their own spawn and catch code, and each
failure condition has a regression test. A tool exit code that means "nothing found" (for example `git grep` exit 1) is
distinguished from every other failure.

- PASS, FAIL and NOT RUN are three separate results. NOT RUN can be legitimate (a GPU test on a CPU-only machine), but
  it never satisfies a mandatory gate: a release or GPU gate needs PASS from a run that actually happened.
- The validators are tested too: each mandatory gate has a test that feeds it a known defect (a planted undeclared
  name, a blank frame, a missing asset, a zero-test run, a timed-out check) and confirms the gate rejects it.

## Bugs: fix the cause, properly

Scott's rule (2026-10-24): as few bugs as possible at release, and every fix is a proper one.

- Find and fix the root cause in the package that owns it, core included (the freeze blocks features, not bug
  fixes). No band-aids: no try/catch that hides an error, no retry loops, no special cases for one input, no
  loosened tests or tolerances, no skipped tests, no "left as is" notes.
- Every fix ships with a regression test that fails without it. When a whole class of bug slipped through, add a
  check to `check:merge` that catches the class.
- A commit typed `fix` or `fix(scope)` must change a test file (under a `tests/`
  or `test/` folder, or `*.test.*`) or carry a body line `Regression: <repo path>` naming an existing test. No size
  or kind exemption: a commit that is not a bug fix is not typed `fix`.
- A bug you cannot fix now goes into `docs/known-bugs.md` with a repro and its cause. That list must be empty
  before release.

## Make it something people want to use

Scott's rule (2026-10-24): every API and tool should feel modern and familiar, so developers and artists want to use it.

- Modern JavaScript and TypeScript that developers expect:
  - ESM and full types;
  - `using` / `Symbol.dispose`;
  - `AbortSignal` on anything that loads or waits;
  - promises, not callbacks;
  - async iterators for streams;
  - coded errors with a help link;
  - no globals, no side effects on import.
- Familiar conventions from the tools people already know:
  - camera and mouse presets matching CAD and DCC apps (with the trademark notice);
  - glTF and real-world units by default;
  - common keyboard shortcuts;
  - names developers already search for.
- Good defaults: a working, good-looking result with zero configuration, and every option documented with its
  default.
- Every public feature ships with a short copy-paste example in its README that runs as written (the package test
  type-checks them).
- When you see a place where Margo is harder to use than the tools people come from, fix it or list it in `docs/known-bugs.md`.
- No partial packages (Scott, 2026-11-10): every package must at least match the best packages available today,
  combining the features of all of them, and be better where possible. The rivals are web 3D engines and web
  libraries (three.js and its ecosystem, Babylon.js, PlayCanvas, the best specialised web library); Godot, Unity,
  Unreal and Blender are export targets only, never the bar. A feature that only partly does what the best
  rival does is a gap to build, never a SKIPPED job; a skip needs the full match proven against the job text and the
  rivals. Physics resumed on 2026-11-24 with Margo's own kernel (`packages/physics/kernel`), which replaces Rapier in every 3D package; Rapier 3D is a root devDependency that comparison tests load as an oracle and is never shipped (`tests/no-rapier-shipped.test.js`). The bar for the kernel is Rapier 3D's capability list, matched row by row in `docs/physics-collision-parity.md`.

## CAD formats

Scott's decision (2026-11-06, replacing the 2026-10-29 no-CAD rule): CAD file import and CAD formats are fine here. Since 2026-11-13 Margo's own kernel, `@margoengine/brep`, the CAD import package built on it, `@margoengine/cad`, `@margoengine/machinery` (with its Rust kernel crate), `@margoengine/robot-planning`, `@margoengine/ifc` (its `web-ifc` peer is third-party, MPL-2.0, and not shipped) and the `@margoengine/margo-convert-cad` tool are public engine packages (Apache-2.0). Scott, 2026-11-13: "there should be no private packages at all now"; `tests/no-private-packages.test.js` fails on a private or unlicensed package manifest, on the kernel repository's npm scope in any tracked file, and on an import a returned package does not declare. `npm run check:banned-terms` (in verify) rejects an encoded list of terms that must not appear in the tree. The list is `scripts/banned-terms.json`.

## How work lands

Scott's rule (2026-11-05): no landing queue, no integrator, no hooks that block edits or commits. Do not add any of them back.

- Work in your chat's worktree, on a branch cut from current `main`. One worktree per chat, reused for every job in that chat: do not create a new worktree per job. Rebase onto `main` before each push.
- Run api:check when exports may change (once, not again after a rebase); a new or extended API needs api:update in the same commit; removing, renaming or changing an existing export of a locked package needs a line in api/breaks.json and Scott's yes before the push; never edit api/*.api.md or lock.json by hand. Day 0 locks core/stage; other reported packages warn in watch mode. See docs/conventions.md#api-lock.
- Before you push, run only the change's own tests, never the package's or the tree's (Scott, 2026-11-26: "NO long checks only what was fixed and what it touched"; "if you cant check it on this laptop just push it"; 2026-11-29: "if you run a full build and test for everything that changes that's pointless and wasteful. run just what is needed"). That is exactly: the new or changed test cases of the change, by name, with a build of only the changed package if those tests need it; `npm run check:pinned-math`, `npm run check:coupling` and `npm run check:banned-terms`; `npm run push:main` also plans the GPU suites (`node scripts/gpu-package-tests.mjs --list`, about a second) and refuses a browser test file no package chain runs (Scott, 2026-11-30, "Yes, add it"); and `node scripts/api-report.js --package=<pkg> --update` when exports changed. Every run is capped at 5 minutes (`node scripts/run-with-timeout.mjs --max=5 --`); a run that hits the cap is too broad, so narrow it or push. Not before a push: the rest of the package's tests, dependents' tests, `npm run build:packages`, whole test files or native suites, `check:readme-run`, README type checks, GPU and browser checks, size gates, and any rerun to see if a check passes the second time. During a multi-solver build those wait for one full build and test pass when the whole set is done, and everything it finds is fixed then. Nothing else runs before a push: no `npm run hygiene`, `npm run quality`, `npm run lint` over the tree, `npm run test:changed` over dependents or `check:owners` sweeps, no rerun after a rebase, and no rerun of earlier landings on a newer `main`. If a needed check cannot finish quickly on the machine (it is loaded, a browser is slow to close, a GPU run waits), push anyway; local CI runs every gate on `main` afterwards, and a red result is fixed forward by the lane whose commit caused it. Rebase with `npm run rebase:main`, then push at once (Scott, 2026-11-24). `npm run check:mass-deletion` refuses a commit that deletes more than 50 files or 20,000 lines unless its body carries Scott's approval line (Scott, 2026-11-25, after the ff88a70e7 sync). A change that alters exports commits the `npm run api:update` output. Never run `npm run verify` before a push (Scott, 2026-11-09: "no more full verifies unless they're absolutely necessary", never doubled; "If CI takes care of the full verifies, you have no business running them"). No exception: local CI runs the only full verify.
- The one full `npm run verify` runs after the push, once per newest `main`, in local CI on the workstation (scheduled task "Margo CI (CPU)", result in the local CI status record on the workstation). Nothing waits for it. A red run on `main` is fixed forward by the lane whose commit caused it within about 2 hours, with a regression test, or that commit is reverted. Nothing is released from a commit local CI has not passed.
- README examples (Scott, 2026-11-10, replacing the 2026-11-09 wait): when you change a package or its README, write or fix its examples so they run as written and run `npm run check:readme-run -- --packages=<changed>` before the push. README debt still open is listed in `work-lists/readme-owed.md` in the untracked private folder.
- Every piece lands on `main` by a fast-forward push, and `origin` holds no branch but `main` (Scott, 2026-11-27: "Everything should be on main... Nothing should ever be on its own branch"; "You can do pull request, but everything goes on main. If there's any other branches besides main, I'm gonna be pissed"). A pull request is optional: its branch lives only until its commits are on `main` and is deleted at once. Never merge on GitHub (`gh pr merge` or the merge button): a GitHub rebase or squash merge rewrites each commit with Scott's primary email as committer, which put his business email on public `main` (PR #1 and #2). Once the checks above pass: run `npm run rebase:main && npm run push:main` (Scott, 2026-11-30: "Do what's best practice"), never a bare `git push` and never piped, so a stopped rebase stops the push. `rebase:main` rebases onto current `main` and exits non-zero on a conflict; `push:main` refuses a stopped rebase, an empty push and any author or committer email but the noreply address, pushes `HEAD:main` and confirms the commits are on `origin/main`. Run `git diff --stat origin/main...HEAD` before it. "Push" elsewhere in this file means this flow. If main moved and the push is refused, rebase again, rerun only the steps the new base can affect, and push to `main` again. Never leave work on a remote branch; a remote branch found on `origin` is landed on `main` or deleted the same day. Keep your worktree for the next job (creating one takes minutes: dependencies and LFS). Remove the worktree and its local branch when the task is finished (see "Branches and folders"). Never force-push.
- Never delete or rewrite another session's branch or uncommitted work without Scott's say-so.
- Never write git config from a worktree; add worktrees with `--no-track`.

## Branches and folders

Scott's rule (2026-11-10): the drive holds one folder per agent that is working right now, plus the local CI folder, and nothing else.

- Finished work goes to `main` and comes off the drive the same day: push, confirm the commit is on `origin/main`, then `git worktree remove` the folder and `git branch -D` the branch once the agent's task is done. An agent reuses its folder for its next job in the same task instead of making a new one.
- Unfinished work worth keeping is never deleted: an agent is put on it to finish and land it, then its folder and branch are deleted. Work that is not worth landing (dead ends, duplicates, anything already on `main`) is deleted.
- Never keep work in bundles, patches, archive, backup or "parked" folders, or backup branches. Git history on `main` is the record.
- Land small: push each working piece, so a stopped job leaves little behind.
- `node scripts/worktree-report.mjs` lists every worktree, branch, remote branch and stray sibling folder with its unlanded commits and changed files. The coordinator runs it at every helper report and clears each row with no working agent (lands it through an agent, or deletes it) before starting anything new. A helper's final report states that its folder and branch are deleted, or which agent still works in them.

## Documentation is part of the change

Scott's rule (2026-11-05): nothing lands undocumented. A change is not done until its docs are in the same push.

- The package README documents the feature with a copy-paste example that runs as written.
- `docs/architecture/operational-playbook.md` (the engine architecture and quality reference) is updated whenever a change touches the kernel, GPU maths, rendering backends, hardware tiers or the quality gates, including what evidence now exists or is still missing (section 5).
- `docs/whitepaper/` is updated for anything with a public claim: `claims.md` for each claim and its proof, `perf-history.md` and the `perf-vs-threejs` files for any measured speed result, losses and accepted differences included, with how to reproduce them in `reproduce.md`.
- `docs/limits.md` records every limit, size and accepted difference; `docs/known-bugs.md` records every open defect.
- Public numbers in `README.md`, `site/index.html` and `docs/limits.md` must match `npm run measure:size`.

## Working rules

- Build phase (Scott, 2026-11-10): speed work is deferred by `scripts/speed-phase.json`. No benchmarks, paired wall-clock A/B runs or timing assertions run in correctness gates; `npm run test:speed` lists its deferral. Keep every scene and budget in `work-lists/speed-phase.md` in the untracked private folder. Deterministic work counts, clock/timeout correctness and local CI duration history (1.5x jump detection) stay enabled. Only Scott ends the build phase; the full named speed suite must pass on a quiet machine before release.
- CPU-heavy tight loops (Scott, 2026-11-09), including codecs, geometry builds such as convex decomposition and navmesh, and solvers, are built or rebuilt in Rust compiled to Wasm with SIMD where measurement shows the gain. Use one crate and one .wasm per feature, loaded lazily by its optional entry with `new URL(..., import.meta.url)`, never imported by core or stage and never in a shared Wasm bundle. Keep the public API TypeScript, the same output, a gain proven by a work count or paired A/B, and the entry size checked.
- Research first (Scott, 2026-11-07 and 2026-11-10): every improvement, fix, speed item and new feature starts with a wide search of research and scientific papers (Google Scholar, arXiv, ACM, IEEE, JCGT, SIGGRAPH, HPG, EGSR, theses, standards). Compare several and combine the best, then build from them clean room. Cite every source (title, authors, year, link) in the change's docs or clean-room record. A paper's companion code is another repository: read the paper, never the code. A review checks the citations and flags any improvement built without them.
- Quiet: no progress messages. Run long commands in the background and report only when something lands, you are blocked or you need a decision, in one short paragraph.
- Own files only: keep scripts and logs in your own worktree, never a shared scratch folder.
- Timeouts: every test, check, benchmark and wait has a hard time limit. On a hang, kill the process tree and report it.
- GPU work runs directly with a hard timeout (scripts/run-with-timeout.mjs); no GPU lock is used, ever (Scott, 2026-11-16: "I want it gone. I never wanna see it again.").
- Nothing is skipped, loosened or retried until green. A failing step is resolved by finding the root cause and fixing it in the owning package with a regression test.
- Busy machines (Scott, 2026-11-07): a test that fails only on time (a timing assertion, a speed budget or a benchmark) while the machine is loaded is not a blocker. Record it in `work-lists/busy-retests.md` in the untracked private folder (test, commit, machine, measured number against its budget, CPU load at the time) and move on; it is rerun on a quiet machine before release and the list must be empty then. The budget is never raised and the test is never skipped or edited. Any failure that is not purely about time (a wrong value, a crash, a hang past its hard limit) still stops the stream.
- Busy is never an excuse for a big or proven slowdown (Scott, 2026-11-07). A time failure is a real bug, fixed now with its root cause, when it misses its budget by more than 2 times, or when a side-by-side run against the parent commit (the same test, old and new taking turns in one session, compared by per-round minimums) shows the new commit slower beyond the round-to-round spread. Only a small miss with no regression against the parent goes on the retest list. Local CI also keeps every timed test's duration per `main` commit and flags a jump of 1.5 times or more between neighbouring commits run under similar load; a flagged jump is investigated as a bug.
- Never wait for a quiet machine, and never tune speed against wall-clock timings on a loaded one (Scott, 2026-11-07). Accuracy work, proven by its bars, comes first. A speed change is proven by a deterministic work count (contacts, rows, bytes, allocations) or a paired A/B run that interleaves old and new in one process and compares per-round minimums, with identical results either way. Spend about 30 minutes measuring one speed item; if the gain cannot be shown, land it only when it provably does less work with identical output, otherwise record it in `work-lists/busy-retests.md` in the untracked private folder and move on. Published speed numbers come from the quiet rerun before release.
- This ships publicly: any bug you find, related to your task or not, is tracked to its root cause and fixed in the owning package. If it cannot be fixed now, it goes in `docs/known-bugs.md` with a repro and cause.
- Every bug fix has a regression test. If the bug is hard (GPU or timing, concurrency, maths, unclear owner) and you are on a cheaper model, stop and say so, so a stronger model can take it.
- Never skip, weaken or shrink work to match another engine's speed. A speed fix does the same work with the same output. If a rival is faster because it does less, keep the work, publish the number as an accepted difference with its cause, what Margo does extra and the trade-off, and add a like-for-like row. Never change a benchmark scene so Margo does less.
- Being slower than three.js is acceptable only with a measured, documented reason. A row with no valid reason is a loss to fix.
- Model and effort: choose both for the job. Chores: Haiku or Sonnet, low or medium. Normal feature work: Sonnet or Opus, medium. Hard work: Opus high. Switch a stuck job to a stronger model.
- Pictures over 3,932,160 bytes are re-encoded with a reduced palette when read by an agent, which shows false bands. Run `scripts/review-png.mjs` first, or compare numbers.
- New features come from the project's missing-features list or from a request by Scott. Each is a new optional entry of a package, never core.

## Physical contact in every film (Scott, 2026-12-02)

Every physical object and instance in every frame has model-authored boundaries and collision. This applies at every object count. The engine owns the solvers, contact decisions, joint limits, support checks and their enforcement. Film code may name the intended action and the actual surfaces involved. No film-local collision shapes, coordinate thresholds, hand-written intersections, pose acceptance tests, manual pass flags or sampled-frame substitutes. The same rule applies to omitted support: furniture on floors, seated bodies on cushions, resting forearms on desks, fingers on props, and moving bodies inside walls. The build must refuse a shot, draft or final assembly when any required object, frame or contact lacks engine evidence. Assets describe physical properties in their metadata. Visual playback review remains required after the engine checks pass.

## Reusable assets (Scott, 2026-12-05)

Every asset (trains, buildings, boats, vehicles, props, sets) is built so it can be reused in any video. Every rule that makes it sit correctly lives in the engine, so every asset gets it automatically. Assets store contact intent (mode, receiver, moving-part joints); the engine derives contact points at placement and checks them; assets are exported only through the Margo Blender add-on, whose export runs the engine's own contact check as a fail-closed gate. The full guide and the rules learned on Last Train are in `docs/asset-authoring.md`; read it before building or briefing any asset.
Vehicles are built once and reused: one `load*` runtime per vehicle class, a film gives only a route and a schedule, and the work list is `docs/vehicle-library.md`.
