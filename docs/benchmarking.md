# Benchmarking

Margo has one benchmark tool: `npm run bench`. It measures bytes, startup, rendering, objects, kernel maths, glTF,
loaders, assemblies, voxels, physics, memory and React. Every run passes the same quiet-machine gate and repeats each case. It
records the machine it ran on and writes a versioned JSON result with a readable report. It can compare that run with
an earlier run or commit and fails when something got slower. The same scenes run in a browser page,
[the browser runner](#the-browser-runner), so anyone can measure their own machine with the code we use. Its public
address, margoengine.com/bench/, is not live yet: the site build that holds it is not deployed.

- [Running it](#running-it)
- [Suites](#suites)
- [Reading results](#reading-results)
- [Comparing runs and catching regressions](#comparing-runs-and-catching-regressions)
- [Quiet-machine rules](#quiet-machine-rules)
- [The browser runner](#the-browser-runner)
- [Comparing engines](#comparing-engines)
- [Task scenes](#task-scenes)
- [GPU compute](#gpu-compute)
- [The three.js parity matrix](#the-threejs-parity-matrix)
- [Adding a suite](#adding-a-suite)
- [Adding a scene](#adding-a-scene)
- [What the tool replaced](#what-the-tool-replaced)

## Running it

Build the packages first, once per change to them:

```sh
npm run build:packages
```

Then:

```sh
npm run bench                          # every suite
npm run bench -- render objects        # some suites
npm run bench:render                   # one suite (bench:size, bench:startup, ... bench:react)
npm run bench -- --list                # suites, their cases and the engines found
npm run bench -- scaling --cases=instanced   # only cases whose id contains "instanced"
npm run bench -- --smoke               # quick check: 3 runs, 120 frames, labelled "smoke"
```

Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--runs=N` | 5 (smoke 3) | Measured runs per case. |
| `--warmup=N` | 1 | Runs per case that are measured and thrown away first. |
| `--frames=N` | 300 (smoke 120) | Frames per browser run, after 60 warm-up frames. |
| `--noise=F` | 0.1 | Relative spread over which a metric is noisy. A noisy primary metric makes the run invalid. |
| `--threshold=F` | 0.05 | Relative change that counts as a regression or an improvement. |
| `--label=dev\|smoke\|official` | dev | What the run is for. Official runs must use the defaults and pass the gate. |
| `--compare=TARGET` | this machine's baseline | Compare with a run id, a commit, a result file, `baseline` or `last`. |
| `--no-compare` | | Do not compare. |
| `--baseline` | | Save this run as this machine's baseline (merged per suite). `--baseline-name=x` picks another name. |
| `--record` | | Keep a committed copy in `benchmarks/records/` and update the browser runner's reference. |
| `--engines=a,b` | margo | Engines for the browser scenes; `all` is Margo plus every engine engine-bench provides. |
| `--engine-bench=DIR` | `../engine-bench` next to the main checkout | Where other engines live. |
| `--no-gate` | | Skip the quiet-machine gate. The run is marked invalid. |
| `--quiet-max`, `--quiet-hold`, `--gpu-max`, `--timeout` | 20 %, 20 s, 20 %, 1800 s | Gate limits (see below). |
| `--browser=edge\|chrome\|chromium\|firefox\|webkit` | edge on Windows, chromium elsewhere | The browser for browser suites (`MARGO_BROWSER` works too; see "Choosing the browser"). |
| `--no-fail` | | Report regressions without failing. |
| `--require-valid` | | Exit with code 2 when the run is invalid. |

Exit codes: 0 when every case ran and nothing regressed, 1 for a failed case or a regression, 2 for an invalid run with
`--require-valid`.

Agents on the shared PC run GPU suites straight from the bench tool:

```sh
node scripts/run-with-timeout.mjs --max=30 -- npm run bench -- render
```

## Suites

| Suite | Runs in | What it measures |
| --- | --- | --- |
| `size` | Node, exact | Core + stage gzip (the startup path; fails over the 25,000 B budget), every package entry and worker, every lazily loaded file, each site demo's eager and lazy JS, and other engines' smallest apps when engine-bench provides them. |
| `startup` | browser | Time to the first finished frame of a one-box scene in a fresh browser per run. Then every site demo loaded cold under a phone profile (`LOAD_PROFILE`, default `phone-layout-cold`) when `site/dist` is built. |
| `render` | browser | 10,000 boxes, 256 materials, 64 moving point lights, a 2048 shadow map, and SSAO + bloom + tone mapping + FXAA. |
| `objects` | browser | 10,000 objects as static meshes, moving meshes, instances and moving instances. |
| `instanced` | browser | Instanced boxes, static at 1,000, 10,000 and 50,000 and moving at 10,000, through each instancing path (Margo: `createInstancedMesh` and `CulledInstances`, `mode=culled`). The instanced comparison of `docs/whitepaper/boxes-vs-threejs.md`. |
| `scaling` | browser | 1, 100, 1,000, 10,000 and 100,000 meshes, then 100,000 and 250,000 instances, then 400, 5,000 and 10,000 shadow casters. |
| `math` | Node | Kernel world matrices and frustum culling for 100,000 meshes, 100,000 matrix compositions, BVH build and rays on 500,000 triangles. |
| `gltf` | browser | Load and draw SciFiHelmet, FlightHelmet and RobotExpressive, then the helmet with image-based lighting and shadows. |
| `loaders` | Node | PLY, 3MF, OFF, VTK and PCD files from the loaders tests, and a generated 500,000-triangle OBJ. |
| `cad` | Node and browser | Kernel tick for assemblies of 10,017, 50,004 and 89,883 parts, then 10,000 and 50,000-part assemblies drawn. |
| `voxel` | Node and browser | Fill a 256 x 64 x 256 terrain, mesh its 128 chunks, 10,000 voxel raycasts, then the voxel sandbox at render distance 8. |
| `physics` | Node | Rapier steps for 1,000 and 5,000 boxes. |
| `memory` | Node and browser | Heap and kernel memory per 100,000 meshes, then JS heap and live GPU memory after the boxes, instances and helmet scenes. |
| `compute` | browser | `@margoengine/compute`: sort (2^16 to 2^22 keys), prefix sum, sum, histogram and random normals (2^20 and 2^24 values), matrix products (256 to 2048) and FFTs (2^16 to 2^22 points), as task scenes. GPU time, wall time and throughput (see [GPU compute](#gpu-compute)). |
| `viz` | browser | `@margoengine/sciviz` figures with axes: scatter plots of 100,000 to 4,000,000 points, surfaces of 256^2 and 1024^2, volumes of 64^3 and 128^3. |
| `react` | browser | Mount 1,000 boxes declared with `@margoengine/react`, then re-render all of them every frame. |
| `claims` | engine-bench | Opt-in: each other engine's own harness, recorded beside the shared scenes (see [Comparing engines](#comparing-engines)). |
| `parity` | browser | Opt-in: one scene per row of `docs/threejs-parity.md` that three.js also has (`bench/scenes/parity.js`), run in Margo and in the three.js adapters in engine-bench (`three-webgpu-parity`, `three-webgl-parity`). `npm run bench:parity` runs it and `bench/parity-report.mjs` adds the results to [the speed matrix](whitepaper/perf-vs-threejs.md). |
| `features` | Node and browser | Opt-in, about an hour: the per-feature scripts in `examples/package-benchmarks` (assembly scale, culling, post stack, loader memory, shadow shimmer, instancing, atlas + VAT, workers, every real-browser test). Each runs once under the run's gate. Its logs and result files go to `benchmarks/runs/<id>/features/`, and the committed results are restored. |
| `biomes` | Node | Opt-in: biome-map goal G1 on the reference world R16, CPU ms per km2 for each stage on one thread, and the wall time per km2 of fields and stored objects for an 8 x 8 block of tiles on 1 and on 8 worker threads running the built worker script (`bench/biomes/placement.mjs`, `--workers=<n>`). The validated form, with the quiet gate, 20 samples per case, the 10 % spread limit, a cold band-path placement case, other-process load per sample, identical-output checks and the pre-J2 baseline, is `node packages/biomes/bench/placement-valid.mjs --runs=20` (packages/biomes/README.md). |
| `tracer` | browser | Opt-in: the voxel path tracer's camera, panorama and fisheye frames on its precise ray functions and, as the like-for-like row (`fast=1`), on the WGSL builtins. |

`npm run bench` runs every suite except `features`, `claims`, `parity`, `biomes` and `tracer`, which run only when named.
`npm run bench -- --list` prints every case id.

## Reading results

Each run writes three files to `benchmarks/runs/` (git-ignored):

- `<id>.json`: the result, schema `margo-bench/1`.
- `<id>.md` and `<id>.html`: the same as tables.

`<id>.png` screenshots of each browser case's first run go into `benchmarks/runs/<id>/`. The id is
`<date>-<time>-<commit>-<label>`.

Every result records:

- the engine version and commit, and whether `packages/` or `bench/` had uncommitted changes;
- the machine: CPU, threads, memory, OS and version, Node;
- the GPU name and driver (nvidia-smi, or the OS);
- the browser name and version, the WebGPU adapter and the user agent;
- the gate: AC power, CPU and GPU load before the run, and the CPU load before each case;
- the options, and per suite its status and how long it took.

For each case and metric the result keeps the raw samples (one per run) and their summary:

- `median`: the number to quote.
- `p95`: the 95th percentile over runs (nearest rank; with 5 runs it is the slowest run).
- `spread`: (max - min) / median. Below 10% is steady.
- `noisy`: true when the spread is over `--noise`.

Primary metrics are bold in the report. If any primary metric is noisy, the run is invalid. Byte and count metrics
(`exact`) never are.

### Statistics

Every median and percentile in `bench/`, the benchmark and performance scripts in `scripts/` and
`examples/package-benchmarks/` comes from one helper, `scripts/lib/percentile.mjs`:

- **Nearest rank.** The p-th percentile of n samples is the sample at rank ceil(p / 100 x n) in ascending order, so it
  is always a measured sample. The median is the 50th percentile: for an even count it is the lower middle sample, not
  the average of the two. p99 of the samples 1 to 1000 is 990.
- **Short sets.** With fewer than 100 samples, p99 is the largest sample; with fewer than 20, p95 is. Read a p99 from a
  run of 5 or 30 as a maximum. The quiet speed phase takes 1000 samples for this reason.
- **Broken sets fail.** An empty set, a NaN, an infinity or a missing value throws, and so does a set whose length
  differs from the count the run declared. A bench case whose metric some runs measured and others did not (or
  measured as NaN) is an error in the result, never a summary of the runs that worked; before 2026-11-10 such samples
  were dropped silently.
- **One rule.** Before 2026-11-10 the scripts used five rules: floor, ceil, ceil of (n - 1), the upper middle and the
  averaged middle. Results recorded before then may differ from a rerun by one rank. `tests/percentile.test.js` fails
  on a new hand-written percentile index. The files it leaves out are listed there with their reasons: pixel and value
  error statistics of correctness checks, two fixed budget gates (`scripts/frame-alloc-browser.mjs`,
  `scripts/support/visual-compat-pages.js`) whose current rule picks the same or a higher sample, so moving them would
  loosen the budget by one rank, and medians still computed inside a browser page. The budget search in
  `examples/package-benchmarks/transforms-budget.mjs` keeps its upper median and floor p90 for the same reason.
  `scripts/collect-performance.js` is pasted into a console and cannot import, so it carries a copy of the helper's
  `nearestRank` that the same test keeps identical.

```js
import { distribution, percentile } from './scripts/lib/percentile.mjs';
percentile([12.1, 11.8, 12.4, 30.2], 50); // 12.1
distribution(frameTimes, { count: 1000, label: 'frame times' }); // { count, mean, min, median, p95, p99, max }
```

Results recorded before October 24, 2026 (in `results/`, `benchmarks/records/` and some package READMEs) used the
Khronos DamagedHelmet model. Its earlier version is CC BY-NC 4.0, so the repository now uses SciFiHelmet (CC0 1.0,
`examples/assets/scifi-helmet.glb`) in the same places. Rerun a benchmark before comparing against those numbers.

Browser metrics, per case (each run's value is that run's median over its frames):

| Metric | Meaning |
| --- | --- |
| `cpuMs` | Main-thread time of one frame: scene update + submit. |
| `gpuMs` | GPU time of one frame: the sum of every render and compute pass, from WebGPU timestamp queries the harness adds to every pass. Neither engine's own profiler is used. |
| `fps` | Frames finished by the GPU per second with vsync and the frame cap off. |
| `serialFrameMs` | Submit, then wait until the GPU is idle: latency with no pipelining. |
| `loadMs`, `firstFrameMs`, `createMs`, `buildMs` | Navigation to first finished frame; first frame alone; device and engine creation; scene build or model load. |
| `jsHeapMB`, `gpuMB`, `gpuPeakMB` | JS heap after two forced collections; live and peak GPU buffer and texture memory. |
| `jsBytes`, `drawCalls` | Script bytes the page fetched; draw calls the engine reports. |

## Comparing runs and catching regressions

```sh
npm run bench -- render --baseline            # this run becomes this machine's baseline
npm run bench -- render                        # later: compared with that baseline automatically
npm run bench -- render --compare=last         # with the previous run
npm run bench -- size --compare=ebff9bc4       # with the newest run of a commit
npm run bench -- --compare=benchmarks/records/<id>.json
```

A metric regresses when both of these hold:

- It is worse by more than the threshold: `--threshold`, default 5%, or the metric's own threshold (1% for bytes).
- It is worse by more than either run's spread, so noise alone never fails a run.

Which regressions fail the run:

- Byte and count metrics fail on any machine.
- Timings fail only for a valid run against a baseline from the same machine. The machine id hashes the CPU, threads,
  memory, GPU and OS. Timings from another machine are shown as "not judged".

The report lists each change, and the exit code is 1 when anything regressed. CI can run the deterministic suite
without a GPU:

```sh
npm run bench -- size --compare=benchmarks/baselines/<machine>.json
```

`benchmarks/baselines/<machine>.json` and `benchmarks/records/` are committed. Every other run stays local.

## Quiet-machine rules

The tool runs the gate before every run, so numbers from a busy or throttled machine are never mistaken for real ones:

1. **AC power.** On battery the run refuses to start. `BENCH_ALLOW_BATTERY=1` runs anyway and marks it invalid.
2. **Idle baseline.** Whole-machine CPU must stay at or under `--quiet-max` (20%) for `--quiet-hold` (20 s), from
   `scripts/quiet-gate.mjs`. On NVIDIA GPUs, utilisation must also be at or under `--gpu-max` (20%) in three
   samples. A GPU that stays busy marks the run invalid.
3. **Between cases.** The CPU load is checked again before each case. If it rose over the limit, the run waits for quiet
   (10 s hold).
4. **Repetition.** Each case gets 1 warm-up run and 5 measured runs. Browser runs also warm up for 60 frames before
   measuring 300.
5. **Noise.** If a primary metric's spread over runs is over 10%, the run is invalid.
6. **Fixed conditions.** Browser runs use headless Edge, a 1280 x 720 canvas at DPR 1, vsync and the frame cap off,
   and cross-origin isolation (fine timers). Builds are minified production bundles served without compression or
   caching. Startup and demo loads use a fresh browser per run.

`--no-gate` skips steps 1 and 2 for a quick look and marks the run invalid.

A number is official only if all of these hold:

- the run used `--label=official` with the defaults;
- the run is valid;
- it was recorded with `--record`.

Everything else is smoke or dev and must say so wherever it is quoted.

### Quiet speed-phase protocol

The speed phase before release (all timed runs wait for it) adds these steps on top of the gate above. They come
from the native Rust engine's benchmark work, where each one caught a wrong result. A timed comparison that skips one
is diagnostic only.

1. **Build both revisions before timing either.** Check out the baseline and the candidate in two worktrees, run
   `npm run build:packages` (and any example build the case needs) in both, then start timing. Never build one revision
   between the other's runs: a build heats the CPU and, on a shared power budget, slows the GPU, so whichever side ran
   after the build looked slower.
2. **A/A first.** Run the same build in both roles, with the same harness, order and sample count as the A/B. The
   A/A difference is the floor: an A/B difference inside it is no difference, and an A/A difference outside the
   spread means the machine is not quiet, so stop and find what is running.
3. **1000 samples for any p99.** With nearest rank (see [Statistics](#statistics)) p99 is the 990th of 1000 samples;
   with fewer than 100 it is simply the largest one. Report a p99 only from 1000 or more samples, and call it the
   maximum otherwise. Medians and per-round minimums need fewer, but say how many.
4. **Record the GPU clock and power state** before and after each side, and keep it with the result. On NVIDIA:

   ```sh
   nvidia-smi --query-gpu=name,driver_version,pstate,clocks.sm,clocks.max.sm,clocks.mem,power.draw,power.limit,enforced.power.limit,clocks_throttle_reasons.active --format=csv
   ```

   In the Rust engine's runs a power limit held the GPU at about 800 MHz in one run against about 1950 MHz in
   another. A run whose two sides differ in power limit or performance state, or that shows an
   active throttle reason other than GPU idle (`0x1`, normal between frames), is invalid. The bench tool
   records the GPU name and driver but not the clocks yet, so this is a manual step.
5. **Interleave and compare minimums.** Old and new take turns in one session, compared by per-round minimums
   (AGENTS.md, paired A/B rule), with identical output checked on both sides.
6. **Instrumented runs are diagnostic.** A run with a profiler attached, extra timestamp passes, debug counters, a
   debug build or `--no-gate` explains a number; it is never the number. Label it diagnostic wherever it is kept.
   `bench/parity-report.mjs` enforces this for the whitepaper: a run the bench did not mark valid (`--no-gate`, a
   noisy case, options other than the defaults, which only `--partial` lets through) exits 1 and writes neither the ledger nor the document; `--print`
   still reads it ([bench-parity-diagnostic.test.js](../tests/bench-parity-diagnostic.test.js)).

## Choosing the browser

Every browser check in `scripts/` and `examples/` launches through `scripts/lib/browser.mjs`, so one set of variables
works for all of them, on Windows, macOS and Linux:

| Variable | Default | What it does |
| --- | --- | --- |
| `MARGO_BROWSER=edge\|chrome\|chromium\|firefox\|webkit` | `edge` on Windows, `chromium` elsewhere | The browser to drive. `chromium` is Playwright's own build (`npx playwright install chromium`); `edge` and `chrome` need that browser installed. `webkit` is Playwright's own WebKit build (`npx playwright install webkit`), which has WebGPU on macOS; it is not Safari. `firefox` is Playwright's own Firefox build (`npx playwright install firefox`). `--browser=<name>` on a suite's command line does the same. |
| `BROWSER_CHANNEL=msedge\|chrome\|bundled` | unset | Older spelling of the same choice; `MARGO_BROWSER` wins when both are set. |
| `BROWSER_EXECUTABLE=<path>` | unset | Launch this binary instead of the browser's normal install (Chromium-family browsers and Firefox). |
| `MARGO_GPU=default\|nvidia\|amd\|intel` | unset (the hardware GPU with the most video memory) | Windows PC with two GPUs only. Headless Chromium uses the first DXGI adapter, and Windows lists first the one that carries the session's display output, so the adapter changes with whether a Remote Desktop session is connected (nvidia while connected, amd after disconnecting on the Scott PC). The shared launcher (`scripts/lib/gpu-adapter.mjs`) looks the adapters up through PowerShell (about 2 s, cached per process and in a temp file for 30 minutes per boot), skips software adapters, and passes `--use-adapter-luid=<high>,<low>` (decimal; LUIDs change every boot, so never write one down) for the largest hardware GPU. `nvidia`, `amd` or `intel` prefers that vendor; `default` adds no flag, so the browser takes whatever Windows lists first. One hardware GPU: no flag. If the lookup fails, one warning line is printed and no flag is added. |
| `MARGO_GPU_LUID=high,low` | unset | Use exactly this adapter (decimal, as Chromium reads it); wins over `MARGO_GPU`. |
| `MARGO_SOFTWARE_GPU=1` | off | Use SwiftShader as the WebGPU adapter on a machine without a real GPU (a server, a CI runner). Slow, and its pixels differ from a real GPU's, so it proves "runs", never a timing or a pixel baseline. |

Chromium-family browsers get `--enable-unsafe-webgpu` (and `--enable-features=Vulkan --use-angle=vulkan` on Linux, for a real Intel or AMD GPU; `BROWSER_ARGS` adds more) where WebGPU is not
already on. Chromium-family browsers on a Windows PC with two GPUs also get `--use-adapter-luid` (see `MARGO_GPU`). Firefox runs every suite, on WebGPU and with `MARGO_COMPAT=1` on the WebGL2 layer. Playwright's Firefox has WebGPU off
and blocklisted on many GPUs, so it is launched with the prefs `dom.webgpu.enabled` and `gfx.webgpu.ignore-blocklist`,
and headed (a window opens) for any step that needs WebGPU: headless Firefox answers `requestAdapter()` with null
("WebGPU is disabled by blocklist") whatever the prefs say. A step that needs no WebGPU keeps its headless setting. A
Chromium-only step (`page.pdf`) prints `skipped: needs a Chromium browser, not firefox` and exits 0; a skip line is never
a pass, so read the log. WebKit on Windows has no WebGPU, so a WebGPU suite there fails with "WebGPU unavailable".

**Edge starts from its version folder on Windows, so an auto-update cannot swap it mid-launch.** Edge keeps a top-level
`Application\msedge.exe` and one folder per installed version (`Application\157.0.4341.46\msedge.exe`). An update
installs the new version beside the running one with a pending `new_msedge.exe`, then renames that over the top-level
file. A suite that started Edge from the top-level file during that rename lost the browser during launch or its GPU
process, and the page got no WebGPU adapter (docs/known-bugs.md, KB-C34i). `scripts/lib/browser.mjs` therefore starts
`edge` (and `chrome`, by the same rule) from the folder of the version the top-level file is, read from its version
resource, never the pending update's; the channel name stays `msedge` in records. With no version folder that holds the
executable it starts the top-level file as before: Chrome's version folders hold no `chrome.exe`, so Chrome starts as
before. `BROWSER_EXECUTABLE` still wins. A GPU check that does start without a WebGPU adapter fails at once with code
`no-webgpu-adapter` (`openBrowser` in `scripts/browser.js`); in Windows session 0 (an SSH logon or a service) the error
also carries `reason: 'windows-session-0'` and names the session as the cause. A wait on `window.ready` ends at once with code
`page-startup-error` when the page throws before it is ready (`scripts/support/page-startup.js`), instead of waiting
out its timeout.

**Firefox and headed Chromium will not start from a packaged app on Windows (`spawn UNKNOWN`).** A process of an MSIX-packaged app (the
Claude desktop app, for one) sees `%LOCALAPPDATA%` through the package's file-system redirection: Playwright's browsers
land in the package's private `LocalCache` folder, and `%LOCALAPPDATA%\ms-playwright` opens there for that process only.
`firefox.exe` names `mozglue` as a private side-by-side assembly, and Windows looks for it beside the path the process
was started with, outside the redirection, so the start fails with `spawn UNKNOWN` and the Application event log
says "Dependent Assembly mozglue ... could not be found". `scripts/lib/browser.mjs` starts Playwright's Firefox and headed Chromium by their
real path, which works everywhere. Your own Playwright script needs the same: pass
`executablePath: realpathSync.native(firefox.executablePath())`, or set `PLAYWRIGHT_BROWSERS_PATH` to a folder outside
`%LOCALAPPDATA%` and install the browsers there. Playwright's full Chromium (`chrome.exe`, used headed) failed the same way and is started by its real path too; its headless shell, Edge and Chrome never needed it. Your own script needs `executablePath: realpathSync.native(chromium.executablePath())` for a headed Chromium.

## The browser runner

[margoengine.com/bench/](https://margoengine.com/bench/) (source: `bench/index.html`, `bench/web/app.js`) runs these
browser suites on the visitor's machine: startup, render, objects, scaling, glTF, memory and React. It uses the
same scene page and harness as the CLI (`bench/scenes/`), loaded in a fresh same-origin frame per run. It shows the
median over runs next to our reference run in `bench/web/reference.json`, which `--record` writes. A smoke reference
never replaces an official one. Visitors can download their results as JSON. Startup numbers there reuse the page's
HTTP cache, so they read lower than the CLI's cold start.

Locally: `npm run build:site`, then open `site/dist/bench/` through any static server.

## Comparing engines

Every browser scene is described once, in `bench/scenes/catalog.js`. The description is plain data: positions,
rotations, colours, lights and the camera path for each frame. It also says what the scene draws and measures. Each
engine implements the scenes as an ES module:

```js
export const scenes = ['boxes', 'materials']; // scene ids this engine implements; others are skipped
// Optional: false skips a case the engine has no variant for (such as boxes mode=culled), reported as unsupported.
export const supports = (scene, params) => true;
export async function create(canvas, { scene, params, data }, marks) {
  // Build `scene` from `data` (the catalog's description) on `canvas`. Fill marks.createMs and marks.buildMs.
  return {
    render(t) {}, // apply frame time t (seconds, fixed 1/60 steps) and submit one frame
    idle: () => device.queue.onSubmittedWorkDone(), // resolves when the GPU has finished
    info: () => ({ drawCalls }), // optional
    gl: undefined, // set to the WebGL2 context for a WebGL engine (GPU time then uses timer queries)
  };
}
```

Margo's implementation is `bench/scenes/margo.js`. **Other engines' implementations never live in this repository.**
The clean-room rule forbids it. They live in a separate `engine-bench/margo-bench/` folder next to this checkout, written there and
built there:

"Next to this checkout" means next to the **main** checkout, from every git worktree, including one nested under it
(`.claude/worktrees/<name>`). The standard samples tests and README examples read live in the same folder.
`MARGO_ENGINE_BENCH` names another folder. Scripts take the path from `scripts/support/engine-bench.mjs`.

```text
engine-bench/
  node_modules/three, ...          the engines, installed there
  margo-bench/
    engines.json                   {"engines": {"three-webgpu": {"entry": "three-webgpu.js", "package": "three",
                                    "alias": {}, "sizeEntry": "three-webgpu-size.js"}}}
    three-webgpu.js                that engine's create() for the catalog's scenes
    three-webgpu-size.js           optional: its smallest lit-box app, for the size suite
    dist/<engine>/engine.js        built by the tool, served at /ext/<engine>/engine.js
```

`npm run bench -- render --engines=margo,three-webgpu` builds each engine's module with Vite in engine-bench, serves
it beside Margo's page and runs the same scenes with the same harness.

Comparisons are apples to apples by construction:

- **Interleaved runs.** The same scene in every engine forms one group. Each repetition runs every engine once, in
  one fixed order with a random first engine (A B A B ... or B A B A ...), so thermal and clock drift hits all of them
  alike. Each case records the order in `interleaved`.
- **Identical settings, recorded once.** `settings` in the result holds what all engines shared:
  - the browser binary and version, the 1280 x 720 canvas at DPR 1, and the flags that turn vsync and the frame cap
    off;
  - how the page is served, and the same model files;
  - warm-up and measured frames, and runs and warm-up runs;
  - each engine's version.

  Each case's `info.samples` records its MSAA.
- **One result file.** Every engine's cases sit in the same JSON, under the same `env` (machine, GPU, driver, gate),
  so engines can never be measured on different days by accident.
- **Published-claim mode.** `npm run bench -- claims --engines=all` (`bench:claims`) runs each engine's own benchmark
  harness where it lives, under the same gate. An engine opts in with
  `"harness": {"command": "npm run bench:render", "cwd": "wasmgpu-repo", "results": ["wasmgpu-repo/bench/out.json"]}` in
  `engines.json` (`command` is one shell command line; paths are relative to engine-bench). Its result files are copied to
  `benchmarks/runs/<id>/claims/<engine>/` and kept in the case as "<engine>'s own harness, not the shared scenes".
  Run it in the same session as the shared scenes, so both sets of numbers carry the same machine record. Case ids get an `@<engine>` suffix, such as
`boxes-10000@three-webgpu`. The tool reads engine-bench and writes only to `engine-bench/margo-bench/dist/`. It never
copies an engine's files into this repository. Each result records the version of every engine it ran.

## Task scenes

A scene with `kind: 'task'` in the catalog times one job per call instead of frames: a parse, an export, a geometry
build, a raycast batch. The engine's `create()` returns `{task(i), output()}`. The harness (`runTask` in
`bench/scenes/harness.js`) times the first call alone (`coldMs`), throws away `taskWarmup` calls (default 3), then
measures up to `taskIterations` calls (default 30) within `maxPhaseMs`. `taskMs` is their median. `output()` returns
counts such as vertices or hits, so engines can be checked for doing the same job. Inputs are fetched in `create()`,
outside the timing. An engine that can time its own GPU work may also return `gpuTimes(calls)`, resolving the GPU
milliseconds of that many further calls; the harness records their median as `taskGpuMs`, after the timed calls.

## GPU compute

The `compute` suite runs `@margoengine/compute` jobs as task scenes (`bench/scenes/catalog.js` `computeScenes`,
Margo's code in `bench/scenes/margo-data.js`). Inputs are uploaded before timing. Each call queues one job and waits
for the GPU to finish it, without reading the result back. Every case records:

- `taskMs`: the wall-clock time of one call;
- `taskGpuMs`: the sum of the job's GPU pass times, from timestamp queries (`gpu.profile`);
- `rate`: the job's size over `taskGpuMs`, in GB/s (bytes the job must read and write), GFLOP/s (2n^3 for a matrix
  product, the conventional 5 n log2 n for an FFT) or Mkeys/s (sorts);
- `wallRate`: the same size over `taskMs`.

Only `taskGpuMs` decides whether a run is valid. Chromium reports finished GPU work in one of two ways, which makes
`taskMs` bimodal:

- About 0.3 ms after the work ends, when the work finished before the error-scope round trip that Margo's waits make
  first. Short jobs land here.
- About 3 ms later otherwise. A plain page waiting with `onSubmittedWorkDone` or `mapAsync` always sees this delay.

We found this with the first version of this suite and fixed what Margo controls: compute waits now ask for
completion only after an error-scope round trip. Before the fix, every wait cost about 3 ms. A 256^3 matrix product
took 3.0 ms of wall time for 0.04 ms on the GPU; it now takes 0.37 ms. Jobs that run longer than the round trip still
see Chromium's later report, so their `wallRate` sits well below their `rate`. Both are published.

Results on an NVIDIA RTX A6000 (headless Edge 156, Windows 11), run `20261025-220210-ce4d6f8f-official` (in
`benchmarks/records/`), `--label=official`, 5 runs each, medians:

| Case | GPU ms | Rate | Wall ms | Wall rate |
| --- | --- | --- | --- | --- |
| sort-65536 | 0.172 | 381 Mkeys/s | 4.03 | 16.3 Mkeys/s |
| sort-1048576 | 0.912 | 1,150 Mkeys/s | 4.07 | 258 Mkeys/s |
| sort-4194304 | 3.123 | 1,343 Mkeys/s | 7.47 | 561 Mkeys/s |
| scan-1048576 | 0.043 | 195 GB/s | 0.54 | 15.7 GB/s |
| reduce-1048576 | 0.011 | 381 GB/s | 0.39 | 10.9 GB/s |
| histogram-1048576 | 0.036 | 117 GB/s | 0.46 | 9.1 GB/s |
| random-1048576 | 0.042 | 99.9 GB/s | 0.41 | 10.4 GB/s |
| scan-16777216 | 0.573 | 234 GB/s | 5.89 | 22.8 GB/s |
| reduce-16777216 | 0.102 | 658 GB/s | 3.02 | 22.2 GB/s |
| histogram-16777216 | 0.329 | 204 GB/s | 3.07 | 21.9 GB/s |
| random-16777216 | 0.599 | 112 GB/s | 5.50 | 12.2 GB/s |
| matmul-256 | 0.043 | 780 GFLOP/s | 0.45 | 74.6 GFLOP/s |
| matmul-1024 | 0.328 | 6,547 GFLOP/s | 3.00 | 715 GFLOP/s |
| matmul-2048 | 2.151 | 7,987 GFLOP/s | 4.06 | 4,231 GFLOP/s |
| fft-65536 | 0.058 | 90.4 GFLOP/s | 0.69 | 7.5 GFLOP/s |
| fft-1048576 | 0.642 | 163 GFLOP/s | 3.73 | 28.1 GFLOP/s |
| fft-4194304 | 2.696 | 171 GFLOP/s | 10.20 | 45.2 GFLOP/s |

What these numbers show, losses included:

- Wall time is far above GPU time for every job here: from 0.4 ms for the smallest to 3 to 7 ms for anything that
  outlasts the round trip. An application that waits for each result pays that; one that queues work and reads
  results later does not.
- The sum of 2^24 values reads at 658 GB/s, close to the A6000's 768 GB/s. The prefix sum of 2^24 values reaches
  234 GB/s, a third of that: its three passes over the data each read and write it. The random generator writes at
  112 GB/s, limited by the Philox arithmetic rather than memory.
- The matrix product reaches 8.0 TFLOP/s at 2048^3, about a fifth of the card's 38.7 TFLOP/s f32 peak.
- The FFT of 2^22 points runs at 171 GFLOP/s; each of its 22 radix-2 passes goes through memory.

The CPU fallback (`createCompute({ backend: 'cpu' })`, cases `-backendcpu`) on the same machine, in the same
browser, run `20261025-222755-6d0bc1cd-dev` (not official: the sort and sum cases varied by 25 and 18 percent between
runs, from garbage collection). `taskMs` is the whole job here, with the GPU's wall time beside it:

| Case | CPU ms | CPU rate | GPU wall ms | GPU is faster by |
| --- | --- | --- | --- | --- |
| sort-1048576 | 51.9 | 20.2 Mkeys/s | 4.07 | 13x |
| scan-1048576 | 3.43 | 2.4 GB/s | 0.54 | 6x |
| reduce-1048576 | 1.83 | 2.3 GB/s | 0.39 | 5x |
| histogram-1048576 | 3.75 | 1.1 GB/s | 0.46 | 8x |
| random-1048576 | 35.2 | 0.12 GB/s | 0.41 | 86x |
| fft-1048576 | 72.4 | 1.4 GFLOP/s | 3.73 | 19x |
| matmul-256 | 10.6 | 3.2 GFLOP/s | 0.45 | 24x |
| matmul-512 | 81.8 | 3.3 GFLOP/s | - | - |

The CPU backend is single-threaded JavaScript, there so code runs everywhere, not to compete. Its normal random
numbers spend their time in Math.log, Math.sin and Math.cos, and its matrix product is a plain triple loop.

Sparse matrices (`@margoengine/compute/sparse`, run `20261025-232209-abad599b-dev`, not official: the conjugate
gradient cases varied by 14 to 16 percent between runs), on the 2-D Laplacian of an n x n grid:

| Case | GPU ms | Rate | Wall ms | Wall rate |
| --- | --- | --- | --- | --- |
| spmv-256 (65,536 rows) | 0.007 | 486 GB/s | 0.32 | 10.8 GB/s |
| spmv-1024 (1,048,576 rows) | 0.092 | 592 GB/s | 3.02 | 18.0 GB/s |
| cg-256, 100 iterations | 8.14 | 12,282 iter/s | 61.5 | 1,627 iter/s |
| spmv-256 on the CPU backend | - | 4.9 GB/s | 0.69 | 4.9 GB/s |
| cg-128, 100 iterations, CPU backend | - | 630 iter/s | 159 | 630 iter/s |

The sparse product runs near the card's memory bandwidth. The solver does not: an iteration takes 0.08 ms on the
GPU but 0.6 ms of wall time, spent in JavaScript making a new array, bind group and submit for each of its ten or so
fused expressions. Reusing buffers across iterations is the next speed-up there.

The `viz` suite on the same run (`@margoengine/sciviz` figures with axes, camera orbiting):

| Case | Build ms | CPU ms per frame | GPU ms per frame | fps |
| --- | --- | --- | --- | --- |
| scatter-100000 | 31 | 0.120 | 0.079 | 1,869 |
| scatter-1000000 | 118 | 0.115 | 0.743 | 1,116 |
| scatter-4000000 | 482 | 0.155 | 3.389 | 291 |
| surface-256 | 11 | 0.105 | 0.045 | 1,953 |
| surface-1024 | 14 | 0.100 | 0.577 | 1,485 |
| volume-64 | 75 | 0.105 | 0.388 | 1,845 |
| volume-128 | 525 | 0.105 | 0.776 | 1,119 |

Other compute libraries join through engine-bench as other engines do ([Comparing engines](#comparing-engines)).
TensorFlow.js WebGPU is compared on matmul-256, fft-65536 and a sum of 1,048,576 values (perf history entry 100).
That clock includes reading the result back, so it is not a row of the table above. VTK.js is compared on volume-64
at 256 x 256 (perf history entry 102). That clock is a frame plus the pixel read, so it is not the volume-64 row above.

## The three.js parity matrix

`npm run bench:parity` runs the `parity` suite for Margo and both three.js adapters, then
`node bench/parity-report.mjs`. The report:

- compares Margo with the faster three.js backend per scene;
- diffs the two screenshots (SSIM of the luminance and mean delta E);
- counts each engine's own scripts in gzip bytes;
- adds the run to the ledger `docs/whitepaper/perf-vs-threejs.json`, then renders `perf-vs-threejs.md` from it.

The ledger keeps each scene's first result and never overwrites it. Later runs are added next to it, so a fixed row
shows its before and after numbers. Only a run with 3 or more runs per case and no `--cases` filter enters the
ledger; `--partial` allows a chunk of cases. `node bench/parity-report.mjs --print` prints the newest run's verdicts
without touching the ledger. Fixes and causes go in `bench/parity-causes.json`. Its keys are row ids; each value is a
cause, or `{cause, knownBug, fixes: [{commit, tradeoff, rerun}]}`. The Margo side of every scene is in
`bench/scenes/parity/`, and the three.js side in `engine-bench/margo-bench/parity/`.

## Water, atmosphere and terrain references

Use public feature descriptions and frames to choose visual comparisons. Hold world scale, camera
path, exposure, resolution and the physical inputs fixed within each comparison. Score solver
validation against independent measurements or a derived analytic bound. Margo's timed engine
comparisons run when the speed phase opens.

### Water and the shoreline

The Water Pro captures give eight distinct checks. An original Margo coast scene should keep these
controls observable when the camera travels from a shallow bay down to the bed and back out to sea.

| Reference view | What to check in Margo |
| --- | --- |
| Shallow-water optics | The seabed remains visible from above in shallow water. An oblique viewing angle shifts the balance toward reflection, and an increasing water path darkens the bed. |
| Open-ocean spectrum | Long swells and short crests remain distinguishable at water level. Fine glints subside with distance and the horizon joins the atmosphere. |
| Layered foam | Distinguish breaking crest foam, residual foam and contact foam. The same shore alternates between wave groups without filling the shallows uniformly with foam. |
| Floating hull | A boat's pitch and roll follow the same surface the camera sees. A single-point buoy and a multi-point hull respond at their own scale. |
| Waterline crossing | One moving camera passes through the drawn surface. At the split frame, only wet rays receive underwater attenuation. Check dry interior and outside water in the same image. |
| Seabed caustics | Refraction concentrates light on the bed. The pattern moves with the surface, fades with depth and leaves a dry deck free of projected caustics. |
| Moving wake | Water displacement and persistent foam follow the stern and stay outside an open deck. Crossing wakes remain separately identifiable before overlap. |
| Sea level to aerial | Camera travel preserves the near crests and the world-anchored phases. Check the LOD boundary and horizon at several elevations. |

[Water Pro product captures](https://threejsroadmap.com/assets/threejs-water-pro) ·
[Dan Greenheck's walkthrough](https://www.youtube.com/watch?v=L7K_bfI9iZc)

Water Free documents two JONSWAP bands, authored Gerstner swells, crest and shoreline foam, and
hull samples from its CPU-evaluated wave field. Spiri0 documents a storage-buffer IFFT and a distance
LOD ocean, with a three-band 512-sample configuration. Margo's `water/fft` provides one to four GPU
bands, folding foam and a snapshot query. The `Water` renderer supplies the horizon grid,
Gerstner swells, shoreline optics and wake effects. A combined proof for FFT, swells and full water
optics needs one displaced surface for sampling, shading and foam. Compare stern displacement and
the visible waterline against that same surface at sea level and altitude.
[Water Free feature overview](https://baditaflorin.github.io/threejs-water-free/) ·
[Spiri0 ocean project overview](https://github.com/Spiri0/Threejs-WebGPU-IFFT-Ocean#readme) ·
[Margo FFT evidence](../packages/water/test/fft.browser.mjs) ·
[Margo horizon evidence](../packages/water/test/horizon.browser.mjs)

Keep wake generation and dry interior visibility independently measurable. The Margo wake test
compares the drawn displacement with the physics surface. The dry-boat case calls for a pitched
open hull, an unmasked exterior wave and an above-to-below camera path. The hull cavity should
remain dry through the depth, reflection and caustics passes. A harbour case can also exercise
crossed wakes while preserving a steady view of the original wake sources.
[Unity HDRP dry-boat example](https://unity.com/blog/engine-platform/new-hdrp-water-system-in-2022-lts-and-2023-1) ·
[Kass and Miller's shallow-water formulation](https://ohiostate.pressbooks.pub/app/uploads/sites/45/2017/09/kass-miller.pdf) ·
[Margo wake agreement](../packages/water/test/wake-agreement.browser.mjs)

### Atmosphere and clouds

Compare equal sun angles, world altitude, atmospheric composition, terrain depth and exposure.
Sky colour, scene aerial perspective and sky-driven reflections should agree. Include a descending
camera with a nonzero fog start and an orbital path that crosses the aerial LUT's distance limit.
Margo has Hillaire sky and aerial-perspective entries, plus a depth-clipped volumetric cloud pass
and an analytic exponential height haze. Its aerial perspective currently ends at the configured
LUT distance. The compact fog tier composites attenuated surface radiance and directional
in-scatter. Keep the near-ray integral and the long-range LUT boundary as separate correctness cases.
[PMNDRS Sky and haze](https://sky.docs.pmnd.rs/guides/haze) ·
[Hillaire's atmosphere model](https://doi.org/10.1111/cgf.14050) ·
[WebGPU sky example](https://threejs.org/examples/webgpu_sky.html) ·
[WebGPU raymarched cloud example](https://threejs.org/examples/webgpu_volume_cloud.html) ·
[Margo height-fog proof](../packages/sky/test/fog-height-falloff.test.js)

### Land and ground cover

Use one seeded ridge, one valley and a coastline across several clipmap levels. The biome
reference describes ridged and warped noise, slope and altitude materials, and GPU height
generation. Ensure adjacent chunks agree at shared world coordinates, slope textures stay
continuous across LOD seams, and water and vegetation sample the same elevation. Margo has
seeded ridge and warp functions, material triplanar sampling and deterministic terrain erosion
on CPU and Rust/Wasm. A GPU erosion tier should prove slope relaxation, outlet flow and
sediment mass balance before it is compared for throughput.
[Procedural landscape project description](https://github.com/CK42BB/procedural-landscapes-threejs#what-this-skill-does) ·
[GPU geometry clipmaps](https://hhoppe.com/proj/gpugcm/) ·
[Mei, Decaudin and Hu's hydraulic erosion](https://www-evasion.imag.fr/Publications/2007/MDH07/FastErosion_PG07.pdf) ·
[Margo clipmap seam evidence](../packages/terrain/test/clipmap-anchor.browser.mjs)

For foliage, use a seeded population, three visible LOD bands, a camera that crosses a culling
boundary, and a gust with fixed timing and direction. Check visible counts, rooted stems,
normal orientation and stable shadows through the gust. Margo packs visible instances on the
GPU and applies the deformation in WGSL. Use the same instance transforms for the
geometry and its shadow and include flexible plants at the limits of their authoring range.
[Instanced geometry reference](https://threejs.org/docs/pages/InstancedMesh.html) ·
[Habel, Kusternig and Wimmer's vegetation model](https://www.cg.tuwien.ac.at/research/publications/2009/Habel_09_PGT/) ·
[Margo wind and shadow evidence](../packages/scatter/test/plant-gust.browser.mjs)

## Adding a suite

1. Create `bench/suites/<name>.mjs` with a default export:

   ```js
   export default {
     name: 'mysuite',
     title: 'What it measures',
     uses: 'cpu', // 'none' (exact, no gate), 'cpu' (timed, gate) or 'gpu' (gate with the GPU load check + browser)
     deterministic: false, // true: one run, no warm-up (sizes, counts)
     async cases(ctx) {
       return [
         {
           id: 'case-id',
           title: 'One line',
           metrics: { ms: { unit: 'ms', better: 'lower', primary: true } },
           async setup() {}, // optional, once before the runs
           async run({ first, warmup, index }) {
             return { values: { ms: 1.23 }, info: {} }; // one sample per metric
           },
           async teardown() {}, // optional
         },
       ];
     },
   };
   ```

2. Add the name to `SUITES` in `bench/suites/index.mjs` and a `bench:<name>` script in `package.json`.
3. Add it to the table above.

Helpers:

- `bench/lib/node.mjs`: `timed()`, `headlessEngine()` (core with a renderer that draws nothing), `memoryMB()`,
  `nodeCase()`.
- `bench/lib/browser.mjs`: `sceneCases(suite, {primary, keep})`, which turns `STANDARD[suite]` into browser cases.

A metric definition takes these fields:

- `unit` and `better` (`lower` or `higher`);
- `primary`: it decides validity;
- `exact`: bytes and counts, never noisy, judged on any machine;
- `threshold`: its own regression threshold.

A case may set `runs` or `warmup` when one sample is already a whole script run (the voxel sandbox does this).

## Adding a scene

1. Describe it in `SCENES` in `bench/scenes/catalog.js`: `title`, `draws`, `measures`, `params` with defaults and
   `data(params, {assets})`, which returns plain data. Every engine must be able to build the scene from that data.
2. Implement it in `bench/scenes/margo.js` (a `builders` entry) and add its id to `scenes`.
3. Add it to `STANDARD` for the suites that should run it. The browser runner picks it up from there.
4. Check it: `npm run bench -- <suite> --cases=<id> --runs=1`, then look at the screenshot in `benchmarks/runs/<id>/`.

## What the tool replaced

| Before | Now |
| --- | --- |
| `npm run bench:all` (`scripts/bench-all.mjs`) | `npm run bench`; its real-GPU steps are `npm run bench -- features`. Proofs stay `npm run proofs -- --current`. |
| `npm run bench:threejs` (`examples/package-benchmarks/vs-threejs/`) | `--engines=` with implementations in engine-bench. Margo's side and the harness moved to `bench/scenes/`. The three.js and Babylon.js files were deleted (clean room); the old harness is in git history before this change. |
| `npm run benchmark:three-vs-margo` (conveyor pages) | Deleted for the same reason. `examples/benchmark/conveyor-scene.js`, its test and the conveyor simulator (a port of a three.js app) followed on 24 October 2026. |
| `npm run measure:threejs` (`scripts/compare-threejs-size.js`) | `npm run bench -- size --engines=all`, with each engine's `sizeEntry` in engine-bench. `examples/package-benchmarks/results/threejs-size.json` stays as the record of the last measurement. |
| `npm run measure:demos` (`scripts/measure-demo-bytes.js`) | `npm run bench -- size --cases=demo-`. |
| `npm run benchmark:demo-loads` | `npm run bench -- startup --cases=demo-` (`LOAD_PROFILE` as before). |
| `npm run bench:voxel` | Now the `voxel` suite. `examples/voxel-sandbox/bench.mjs` still writes its own detailed record. |

Unchanged:

- `npm run measure:size` (the size gate in `verify`).
- `examples/package-benchmarks/entry-sizes.mjs` (the `sizes.html` record). The size suite calls its
  `measureEntries()`.
- `npm run proofs`.
- `scripts/quiet-gate.mjs`, which the gate uses.
- The per-feature GPU scripts in `examples/package-benchmarks/` and their committed results.

### Portable evidence records (2026-11-09)

The decoder evidence records' excluded-directory pointers were corrected separately on main in 988ba0005; `tests/no-private-paths.test.js` checks every tracked file. The existing real Win32 pending-deletion test remains required.
