// Renders a shot file offline, frame by frame: the page runs in a real browser on the shot's own clock (driver.js), the
// cutscene's tracks are evaluated here for each frame (@margoengine/cutscene/render's cutsceneFrames timing), and each
// kept frame is copied out of the canvas, hashed and written as a PNG. A shot renders twice; the frame hashes must
// match (the determinism check), or the tool fails naming the first frame that differs and writes both copies.
// The PNG frames and manifest.json are the hand-off to encoding (P2 accumulation and P3 masters, docs/shots.md).
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Cutscene } from '@margoengine/cutscene';
import { checkShotPage, recordFilmSources, verifyFilmSources } from './film-contact-source.mjs';
import { openBrowser } from '../../scripts/browser.js';
import { installShotDriver } from './driver.js';
import { seaWaterline } from './sea-waterline.js';
import { checkPhysicalFrame, checkPhysicalFrameOwned, packageVerifierUrls } from './physical-frame.mjs';
import { pictureFile, pictureRoute, privatePictureServer } from './production-page.mjs';
import { captureAuthority, frameEvidence, verifyFrameEvidence } from './capture-record.mjs';
import { renderSourceDigest, runOn } from './render-provenance.mjs';
import { installWorkCount } from './work-count.js';
import { pngBytes } from './png-bytes.mjs';
import { blueNoise } from './pixels.js';
import { pixelScript } from './pixel-script.mjs';
import { checkShotFileSettings, shotKeyedValuesAt, shotValuesAt } from './scene-settings.mjs';
import { writeMoving } from './motion.mjs';
import {
  DERIVED_AOVS,
  LIGHT_AOVS,
  compareRenders,
  frameName,
  probeFrames,
  poolFrames,
  renderSize,
  shotFrames,
  subframeOffsets,
  filmTime,
  shutterShare,
} from './shot-file.mjs';
import { shotBrowser } from './platform.mjs';
import { closeAndReap, withRelaunch } from './relaunch.mjs';
import { spawnSync } from 'node:child_process';

/**
 * A jittered shot's sub-pixel offsets, one [x, y] in canvas pixels (x right, y down) for each of its sub-frames: drawn
 * from `shot.jitter.filter` of `shot.jitter.width` canvas pixels by @margoengine/headless/accumulate's `subFrames`
 * (filter importance sampling: Ernst, Stamminger and Greiner, "Filter Importance Sampling", IEEE RT 2006,
 * https://doi.org/10.1109/RT.2006.280223; Owen-scrambled Sobol points shuffled against time: Burley, "Practical
 * Hash-based Owen Scrambling", JCGT 2020, https://jcgt.org/published/0009/04/01/), seeded by the shot, the same
 * pattern every frame so still edges do not shimmer. Width 0 gives no offsets (the GPU sum alone).
 */
export async function jitterOffsets(shot) {
  const { filter, width } = shot.jitter;
  if (!(width > 0)) return Array.from({ length: shot.subframes }, () => [0, 0]);
  const { subFrames } = await import('@margoengine/headless/accumulate');
  return [
    ...subFrames({
      frames: 1,
      fps: shot.fps,
      samples: shot.subframes,
      shutter: 0,
      filter,
      filterWidth: width,
      seed: shot.seed,
    }),
  ].map((sub) => [sub.offset[0], sub.offset[1]]);
}

/** The clock's first reading, ms: a frame at 0 would read as "no frame before" to engines that keep the last time. */
export const CLOCK_START = 1000;
/** What Date.now() reads at the shot's start: 2026-01-01T00:00:00Z, the same on every render. */
export const CLOCK_EPOCH = Date.UTC(2026, 0, 1);
/** A frame's thumbnail on the contact sheet is the frame scaled by this. */
const SHEET_SCALE = 1 / 4;
/** Contact sheet thumbnails when the shot names no probes. */
const SHEET_FRAMES = 8;
/** Frames of each kind of mismatch written for diffing. */
const MISMATCH_FILES = 3;
/** Side of the blue-noise dither tile (pixels.js blueNoise), and the tile, made once per process. */
export const NOISE_SIZE = 64;
let noiseTile;
const blueNoiseTile = () => (noiseTile ??= Array.from(blueNoise(NOISE_SIZE)));

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** The frames that go on the contact sheet, kept frame index to thumbnail index. */
function sheetFrames(file) {
  const probes = Object.values(probeFrames(file));
  const count = Math.round(file.shot.seconds * file.shot.fps);
  const frames = probes.length
    ? [...new Set(probes)].sort((a, b) => a - b)
    : [
        ...new Set(
          Array.from({ length: Math.min(SHEET_FRAMES, count) }, (_, i) =>
            Math.floor((i * count) / Math.min(SHEET_FRAMES, count)),
          ),
        ),
      ];
  return new Map(frames.map((frame, i) => [frame, i]));
}

/**
 * Where the page's PNG frames arrive (driver.js pngSend): a dev server middleware that takes `POST
 * /__margo-shot/frame/<id>` and `take(id)`, which resolves the frame's bytes when they are in. The page posts a frame
 * and draws the next one at once, so the encode and the copy overlap the drawing (KB-SHOT-GPUSUM1).
 */
export function frameSink() {
  const arrived = new Map(),
    waiting = new Map();
  const put = (id, bytes) => {
    const wake = waiting.get(id);
    if (wake) {
      waiting.delete(id);
      wake(bytes);
    } else arrived.set(id, bytes);
  };
  return {
    plugin: {
      name: 'margo-shot-frames',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.method !== 'POST' || !request.url?.startsWith('/__margo-shot/frame/')) return next();
          const id = decodeURIComponent(request.url.slice('/__margo-shot/frame/'.length)),
            chunks = [];
          request.on('data', (chunk) => chunks.push(chunk));
          request.on('end', () => {
            put(id, Buffer.concat(chunks));
            response.statusCode = 204;
            response.end();
          });
        });
      },
    },
    /** The bytes of frame `id`, once the page has sent them. */
    take(id, { signal } = {}) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (arrived.has(id)) {
        const bytes = arrived.get(id);
        arrived.delete(id);
        return Promise.resolve(bytes);
      }
      return new Promise((resolve, reject) => {
        const cancel = () => {
          waiting.delete(id);
          reject(signal.reason);
        };
        waiting.set(id, (bytes) => {
          signal?.removeEventListener('abort', cancel);
          resolve(bytes);
        });
        signal?.addEventListener('abort', cancel, { once: true });
      });
    },
  };
}

/**
 * Opens the shot's page in a browser with the shot driver installed. The caller closes it.
 */
export async function openShotPage(file) {
  checkShotPage(file.shot.page, { graphicsOnly: file.shot.graphicsOnly === true });
  const { size, seed, msaa, page: target } = file.shot,
    render = renderSize(file.shot),
    cells = sheetFrames(file).size,
    cell = [Math.max(1, Math.round(size[0] * SHEET_SCALE)), Math.max(1, Math.round(size[1] * SHEET_SCALE))];
  // The browser opens on a blank page: renderOnce loads the shot's page once, with its query (KB-SHOT-DOUBLELOAD1).
  const frames = frameSink();
  const browser = await openBrowser({
    startPath: pictureRoute(target.path),
    openPath: '/tools/shot/blank.html',
    port: 'free',
    channel: shotBrowser(),
    plugins: [frames.plugin, ...privatePictureServer()],
  });
  browser.frames = frames;
  try {
    // Supersampling: the window, and so the canvas that fills it, is the shot's size times its supersampling, at a
    // pixel ratio of 1; the driver takes each frame down to the shot's size.
    await browser.page.setViewportSize({ width: render[0], height: render[1] });
    await browser.page.addInitScript({ content: pixelScript() });
    // The GPU work of each kept frame (work-count.js), patched in before the page makes its device.
    await browser.page.addInitScript(installWorkCount);
    // The frame check holds its own references to the package verifiers, imported by URL in the page (never read off
    // globalThis), and the global each package fixed at load must be that same function.
    await browser.page.addInitScript({
      content: `Object.defineProperty(globalThis,'__margoCheckPhysicalFrame',{value:(e,c,t,g)=>(${checkPhysicalFrameOwned.toString()})(${JSON.stringify(packageVerifierUrls())},(${checkPhysicalFrame.toString()}),e,c,t,g)})`,
    });
    // The drawn-sea guard (sea-waterline.js), run in the page where the sea is sampled at the frame's own wave time.
    await browser.page.addInitScript({
      content: `Object.defineProperty(globalThis,'__margoSeaWaterline',{value:(${seaWaterline.toString()})})`,
    });
    await browser.page.addInitScript(installShotDriver, {
      seed,
      start: CLOCK_START,
      epoch: CLOCK_EPOCH,
      cell,
      cells,
      out: [...size],
      msaa,
      noise: blueNoiseTile(),
      noiseSize: NOISE_SIZE,
      gpu: !!file.shot.jitter,
    });
    if (target.css)
      await browser.page.addInitScript((css) => {
        const style = document.createElement('style');
        style.dataset.margoShot = '';
        style.textContent = css;
        // Init scripts run as a document is created, before it may have its root element.
        const add = () => document.documentElement.appendChild(style);
        if (document.documentElement) add();
        else
          new MutationObserver((_, observer) => {
            if (!document.documentElement) return;
            observer.disconnect();
            add();
          }).observe(document, { childList: true });
      }, target.css);
  } catch (error) {
    await browser.close();
    throw error;
  }
  return browser;
}

/** The URL of the shot's page: its query, and the tier as @margoengine/quality reads it. */
function pageUrl(origin, file) {
  const { page, tier } = file.shot,
    query = new URLSearchParams(Object.entries(page.query).map(([key, value]) => [key, String(value)]));
  query.set('quality', tier);
  // A page with an overlay hook draws its overlay only through it (docs/shots.md, shot.page.overlay).
  if (page.overlay) query.set('overlay', '1');
  return `${origin}${pictureRoute(page.path)}?${query}`;
}

/**
 * One frame of a render, run in the shot page (page.evaluate serializes it, so it reads nothing from this module): each
 * of `subs` drawn on its own clock time and camera, the shot's settings written through `settingsHook` and the cutscene
 * state through `apply` first, the GPU settled between them, and a kept frame captured from all of them. Exported for
 * the tests, which run it against a stand-in `globalThis.__margoShot`.
 */
export const shotStep = async ({
  subs,
  kept,
  capture = true,
  engine,
  apply,
  settingsHook,
  hourHook,
  hour = null,
  filmHook,
  shutterHook,
  ground,
  canvas,
  png,
  expectHash,
  thumbnail,
  warmup,
  masks,
  viewProjection,
  light,
  recordSky,
  skyCoverage,
  precise,
  overlay,
  gpu = false,
  sendPng,
  graphicsOnly = false,
  seaGuard = null,
}) => {
  const shot = globalThis.__margoShot;
  let result = null,
    drawn = null;
  for (let sub = 0; sub < subs.length; sub++) {
    const { time, state, settings, film, shutter } = subs[sub];
    let { camera } = subs[sub];
    // A probe's eye one draw before its last, read before this sub-frame moves the camera: the eye the previous
    // view-projection below was made from, so the moving evidence can take that camera part out relative to the eye
    // (KB-SHOT-SUBVEL1).
    const priorEye =
      viewProjection && kept !== null && sub === subs.length - 1 ? shot.get(engine)?.camera?.position : undefined;
    const previousEye = priorEye?.length === 3 ? Array.from(priorEye) : undefined;
    // Heights above the ground (shot.page.ground): the page's ground added under the camera and the target,
    // as onGround in shot-file.mjs does. The page may give its ground only once it has loaded it.
    if (camera && ground) {
      const at = shot.get(ground);
      if (typeof at !== 'function') {
        if (!warmup)
          throw new Error(`${ground} is not a function in the page; set shot.page.ground to the page's ground`);
        camera = null;
      } else {
        const a = at(camera.position[0], camera.position[2]),
          b = at(camera.target[0], camera.target[2]);
        if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error(`${ground} gave ${a} and ${b}, not metres`);
        camera = {
          ...camera,
          position: [camera.position[0], camera.position[1] + a, camera.position[2]],
          target: [camera.target[0], camera.target[1] + b, camera.target[2]],
        };
      }
    }
    if (camera) drawn = camera;
    if (camera) {
      const target = shot.get(engine)?.camera;
      // The engine may appear only after the page's first frames, while it still loads.
      if (!target && !warmup) throw new Error(`no engine at ${engine}; set shot.page.engine to the page's engine`);
      if (target) {
        target.position = camera.position;
        target.target = camera.target;
        target.fov = camera.fov;
        target.up = camera.up;
      }
    }
    // The shot's time of day (shot.hour) through the page's own hook, every sub-frame before the settings and
    // page.apply, so a page loop that reads its own clock control draws that hour. A page still loading in the
    // warm-up may give its hook only once it is ready.
    if (hour !== null && hourHook) {
      const set = shot.get(hourHook);
      if (typeof set === 'function') await set(hour, { time: time.seconds, kept });
      else if (!warmup)
        throw new Error(`${hourHook} is not a function in the page; set shot.page.hour to the page's time of day`);
    }
    // The shot's settings through each package's own apply function, before page.apply (docs/shots.md).
    if (settings && settingsHook) {
      const write = shot.get(settingsHook);
      if (typeof write !== 'function') throw new Error(`${settingsHook} is not a function in the page`);
      await write(settings, { time: time.seconds, kept });
    }
    // Like the hour hook, a page still loading in the warm-up may give page.apply only once it is ready (a page that
    // loads its asset before it can say where the camera goes); after the warm-up a missing hook is an error.
    if (state && apply) {
      const hook = shot.get(apply);
      if (typeof hook === 'function') await hook(state, { time: time.seconds, kept });
      else if (!warmup) throw new Error(`${apply} is not a function in the page`);
    }
    // The page's film hook, after the cutscene state and before the frame's callbacks: the page sets its FilmClock to the
    // sub-frame's exact time, moves its animation there and then its physics, so the frame draws bodies where the
    // animation put them in this frame, not the last (KB-PHYS-FRAMEORDER1), whatever order the page added its plugins in.
    if (film && filmHook) {
      const hook = shot.get(filmHook);
      if (typeof hook !== 'function') throw new Error(`${filmHook} is not a function in the page`);
      await hook(film, { time: time.seconds, kept });
    }
    // The page's shutter hook: the share of the motion since the frame before that this one blurs over (shutterShare),
    // so each sub-frame's velocity blur fills its own slice of the shutter.
    if (shutter !== undefined && shutter !== null && shutterHook) {
      const hook = shot.get(shutterHook);
      if (typeof hook !== 'function') throw new Error(`${shutterHook} is not a function in the page`);
      await hook(shutter, { time: time.seconds, kept });
    }
    // The sky's own coverage record, for skyClip of a shot with no page sky mask: on before the frame is drawn.
    if (recordSky) shot.recordSky(engine);
    // A probe's camera one draw before its last, the camera TAA's velocity of the last draw moved from: the velocity's
    // own camera part, which the moving evidence takes out (motion.mjs, velocityInPixels).
    const before =
      viewProjection && kept !== null && sub === subs.length - 1 ? shot.get(engine)?.camera?.matrix : undefined;
    const previous = before?.length === 16 ? Array.from(before) : undefined;
    // The work this sub-frame encodes, as work-count.js counts it; the last sub-frame's goes with the kept frame.
    // A jittered shot's sub-frame: the camera shifted by its sub-pixel offset (shot.jitter, jitterOffsets).
    if (subs[sub].jitter) shot.jitter(engine, subs[sub].jitter);
    const counter = globalThis.__margoWork;
    counter?.take();
    const began = performance.now(),
      ran = shot.frame(time.ms),
      work = counter?.take();
    // The warm-up's frames in the job log: a page that stalls in its first frames shows whether the frame's own code or
    // the GPU's work on it held it (draft-02's chapter 4, 2026-12-02).
    if (warmup && ran)
      console.info(`warm-up: frame encoded in ${Math.round(performance.now() - began)} ms, waiting for the GPU`);
    if (!ran) {
      if (warmup) return { idle: true };
      throw new Error('the page stopped asking for frames (its loop ended; see the page errors)');
    }
    const physicalProof = warmup
      ? null
      : globalThis.__margoCheckPhysicalFrame(shot.get(engine), canvas, time.seconds, graphicsOnly);
    if (kept !== null && capture) {
      // capture() starts its copy before its first await, so the frame is read before the browser presents it.
      const [physicalSurfaces, { size, via, render, done }] = await Promise.all([
        physicalProof,
        shot.capture(canvas, { sub, subs: subs.length, overlay, gpu, precise: !!precise }),
      ]);
      // The masks follow the shutter as the frame does: every sub-frame adds into them (KB-SHOT-SHUTTERMASK1).
      if (masks && !done) await shot.masks({ ...masks, engine, png, sub, subs: subs.length });
      if (done) {
        result = { size, via, render, samples: shot.samples, physicalSurfaces, sha256: await shot.hash() };
        if (work) result.work = work;
        if (thumbnail !== undefined) shot.thumbnail(thumbnail);
        // A written frame goes to the dev server as the next frame draws (`sendPng`, its id); a mismatch comes back here.
        if (png && sendPng) {
          shot.pngSend(sendPng);
          result.pngSent = sendPng;
        } else if (png || (expectHash && result.sha256 !== expectHash)) result.png = await shot.png();
        // The frame before its dither, for the look checks that need more than 8 bits (KB-LOOK-TV-TINTRES1).
        if (precise) result.precise = shot.precise();
        if (masks) result.aovs = await shot.masks({ ...masks, engine, png, sub, subs: subs.length });
        if (skyCoverage) {
          const covered = await shot.skyCoverage({ engine, png });
          if (covered) result.aovs = { ...result.aovs, ...covered };
        }
        // A probe's camera as core drew it, for the look checks' analytic horizon (P4): the column-major
        // view-projection core computed for this frame, at the canvas's aspect.
        if (viewProjection) {
          // A jittered frame's camera without its last sub-frame's sub-pixel shift.
          const matrix = gpu ? shot.unjittered(engine) : shot.get(engine)?.camera?.matrix;
          if (matrix?.length !== 16) throw new Error(`no engine camera at ${engine} for the probe's view-projection`);
          result.viewProjection = Array.from(matrix);
          if (previous) result.previousViewProjection = previous;
          if (previous && previousEye) result.previousEye = previousEye;
        }
        // The light the frame was shaded with, for the T6 limits that follow it (KB-LOOK-TV-PALL1).
        if (light) result.light = await shot.light(engine);
        // The drawn sea at each ship's waterline against the physics sea (sea-waterline.js), on a probe's frame.
        if (seaGuard) result.seaWaterline = await shot.seaWaterline({ ...seaGuard, engine });
        // The camera as drawn (heights above sea level, the ground added), for the stills' record.
        if (drawn) result.camera = { position: [...drawn.position], target: [...drawn.target], fov: drawn.fov };
      }
    } else await physicalProof;
    // A jittered shot's sub-frames before the last leave the GPU drawing while the next is encoded; its sum stays on
    // the GPU, and the last sub-frame's resolve reads the frame back once it is done.
    if (gpu && sub < subs.length - 1) await shot.settle(undefined, undefined, { queues: false });
    else await shot.settle();
    if (warmup) console.info(`warm-up: GPU done ${Math.round(performance.now() - began)} ms after the frame began`);
    // A lost device draws nothing true from here: stop before the frame is kept (withRelaunch starts a new browser).
    if (shot.lost?.length)
      throw new Error(
        `gpu-device-lost: the page's GPU device was lost (${shot.lost[0]}); its frames would be black or wrong`,
      );
  }
  return result;
};

/** How long the tool waits for the page to load or to ask for a frame, ms; an error on the page ends a wait at once. */
// A heavy scene over a slow link (a film read from the NAS on a laptop) may take longer: MARGO_SHOT_PAGE_TIMEOUT_MS.
export const PAGE_TIMEOUT_MS = Number(process.env.MARGO_SHOT_PAGE_TIMEOUT_MS) || 180_000;

/**
 * Watches an open page: its errors as they come (uncaught exceptions and console errors), the files it loads from its
 * own origin (`loaded`, URL paths, for the stills' record of what a still depends on), and `failed`, a promise that
 * rejects at the first error, so a wait on the page ends at once instead of at its timeout (KB-SHOT-FAILFAST1: a page
 * whose module threw, for example on a model the loader refused, never asked for a frame, and the tool waited out its
 * 180 s timeout before saying why). `stop()` removes the listeners.
 * @param {import('@playwright/test').Page} page
 */
export function consoleErrorText(message) {
  const text = message.text(),
    url = message.location?.()?.url;
  return /Failed to load resource/.test(text) && url && !text.includes(url) ? `${text}: ${url}` : text;
}

/** Writes the page's own progress (console info, log and warnings) to the job's log: a page that never draws a frame
 * then shows where its load stopped (draft-02's chapter-4 page stalled with nothing logged, 2026-12-02). */
export function watchPage(page, { log = (line) => console.log(line) } = {}) {
  const errors = [],
    loaded = new Set();
  let reject;
  const failed = new Promise((_, fail) => (reject = fail));
  failed.catch(() => {});
  const add = (text) => {
    errors.push(text);
    reject(new Error(`the page reported an error: ${text}`));
  };
  const onError = (error) => add(error.message ?? String(error));
  // A resource the page needed and did not get names its URL (Chromium's console text "Failed to load resource" does
  // not), so a missing bake or asset says which one (KB-SHOT-404URL1).
  const onConsole = (message) =>
    message.type() === 'error'
      ? add(consoleErrorText(message))
      : log(`${new Date().toISOString().slice(11, 19)} page ${message.type()}: ${message.text()}`);
  const onLoaded = (request) => {
    const url = new URL(request.url()),
      origin = page.url().startsWith('http') ? new URL(page.url()).origin : null;
    if (url.origin === origin) loaded.add(decodeURIComponent(url.pathname));
  };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  page.on('requestfinished', onLoaded);
  return {
    errors,
    loaded,
    failed,
    stop() {
      page.off('pageerror', onError);
      page.off('console', onConsole);
      page.off('requestfinished', onLoaded);
    },
  };
}

/** Waits for the page to ask for its next frame; rejects at the page's first error (watchPage) or at the timeout. */
export async function untilQueued(page, watch, engine = null) {
  const asked = page.waitForFunction(
    (enginePath) => {
      const driver = globalThis.__margoShot;
      return driver.queued > 0 && (enginePath === null || !!driver.get(enginePath)?.camera);
    },
    engine,
    {
      timeout: PAGE_TIMEOUT_MS,
      polling: 250,
    },
  );
  asked.catch(() => {});
  await Promise.race([asked, watch.failed]);
}

/** The page hooks every frame step passes on (shotStep). */
export const pageHooks = (shot, recordSky = false) => ({
  engine: shot.page.engine,
  apply: shot.page.apply,
  settingsHook: shot.page.settings,
  hourHook: shot.page.hour,
  hour: shot.hour,
  filmHook: shot.page.film,
  shutterHook: shot.page.shutter,
  ground: shot.page.ground,
  canvas: shot.page.canvas,
  overlay: shot.page.overlay,
  recordSky,
  gpu: !!shot.jitter,
  graphicsOnly: shot.graphicsOnly === true,
});

/**
 * Loads the shot's page in an open browser and draws its warm-up, as every render and measure does: the shot's first
 * instant drawn `warmup` times, so pipelines compile and the temporal passes (TAA, the cloud march) settle before
 * frame 0; the clock does not move, so the scene does not either. Resolves the shot's settings tables, checked
 * against the packages' own rows before anything draws (docs/shots.md). Rejects at the page's first error, when the
 * page is not ready after the warm-up, or when its canvas is not the render size.
 */
export async function loadShotPage(browser, file, watch, common) {
  const { page, server } = browser,
    { shot } = file,
    origin = `http://127.0.0.1:${server.config.server.port}`,
    loading = page.goto(pageUrl(origin, file), { waitUntil: 'load', timeout: PAGE_TIMEOUT_MS });
  loading.catch(() => {});
  await Promise.race([loading, watch.failed]);
  // A page's stage can start before its setup finishes (model downloads, scans, solver binding). Its exported engine
  // marks the end of setup, so those early requests cannot spend the configured warm-up (KB-SHOT-WARMUPSETUP1: public
  // pages too, not only private pictures).
  await untilQueued(page, watch, shot.page.engine ?? null);
  const tables = await checkShotFileSettings(shot),
    first = new Cutscene(file).evaluate(0),
    args = {
      ...common,
      subs: [
        {
          time: { ms: CLOCK_START, seconds: 0 },
          camera: first.camera,
          state: shot.page.apply ? first : null,
          settings: shotValuesAt(shot, tables, shot.from),
        },
      ],
      kept: null,
      warmup: true,
    };
  for (let w = 0; w < shot.warmup; w++) {
    // A page still loading between its first frames asks for the next one when it is ready: wait for that.
    while ((await page.evaluate(shotStep, args))?.idle) await untilQueued(page, watch);
  }
  if (watch.errors.length)
    throw new Error(`the page reported errors while loading:\n  ${watch.errors.slice(0, 10).join('\n  ')}`);
  if (shot.page.ready && !(await page.$(shot.page.ready)))
    throw new Error(
      `the page is not ready after ${shot.warmup} warm-up frames (${shot.page.ready} matches nothing); raise shot.warmup`,
    );
  const size = await page.evaluate((selector) => {
      const canvas = document.querySelector(selector);
      return canvas ? [canvas.width, canvas.height] : null;
    }, shot.page.canvas),
    render = renderSize(shot);
  if (!size || size[0] !== render[0] || size[1] !== render[1])
    throw new Error(
      `the canvas is ${size ? size.join(' x ') : 'missing'}, not ${render.join(' x ')} (${shot.size.join(' x ')} at ${shot.supersample}x supersampling): make it fill the window with shot.page.css`,
    );
  return tables;
}

/**
 * One render of a shot in an open page: load, warm up, then every frame of shotFrames(). `write` keeps PNG files;
 * `expect` (another render's hashes) writes the frames that differ from it into `out/mismatch`. `only` (a set of
 * kept frame indices, the probes of a production render) captures and hashes just those: every frame up to the
 * last of them is still drawn, sub-frames and all, so the page reaches each one as the full render did, and the
 * render stops there. Resumes from `progress` (a file this writes after each captured frame) when a crashed or hung
 * render is run again; nothing else stops a render.
 * @returns {Promise<{ size: number[], warmup: number, frames: { index: number, time: number, file?: string, sha256: string }[], adapter: unknown }>}
 */
const PROCESS_KEY = `${process.pid}-${Date.now()}`;

/**
 * What code draws a render's frames, for its progress key: the runner's baseline (MARGO_BASELINE) when it set one, else
 * the checkout's commit and whether its tree is clean (a dirty tree never resumes: its code is not a commit).
 */
export function codeIdentity({ env = process.env, cwd = process.cwd(), run = spawnSync } = {}) {
  if (env.MARGO_BASELINE) return `baseline ${env.MARGO_BASELINE}`;
  const head = run('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true }),
    dirty = run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd, encoding: 'utf8', windowsHide: true });
  // No git, or a dirty tree: this process's own key, so a relaunch in it resumes and a later process never does.
  if (head.status !== 0 || dirty.status !== 0) return `unknown ${PROCESS_KEY}`;
  return dirty.stdout.trim() ? `dirty ${PROCESS_KEY}` : `commit ${head.stdout.trim()}`;
}

export async function renderOnce(
  browser,
  file,
  { out, label, write, expect, only = null, progress, log = () => {}, run = {} },
) {
  const authority = captureAuthority();
  const source = write ? renderSourceDigest(recordFilmSources([pictureFile(file.shot.page.path)]), run) : null;
  const { page, hardware } = browser,
    { shot } = file,
    cutscene = new Cutscene(file),
    last = only ? Math.max(...only) : Infinity,
    frames = shotFrames(file).filter((frame) => frame.kept === null || frame.kept <= last),
    wanted = only ? only.size : Math.round(shot.seconds * shot.fps),
    probes = new Set(Object.values(probeFrames(file))),
    // With `shot.moving` the frame after each probe also gets its view-projection, for the probe's motion.
    nextProbes = new Set(shot.moving ? [...probes].map((kept) => kept + 1) : []),
    // The frames each probe's ground checks pool with it (shot.probePool) also get their precise frame.
    pooled = new Set(Object.values(poolFrames(file)).flat()),
    sheet = write ? sheetFrames(file) : new Map(),
    // The code the frames are drawn with is part of what a resume must match (KB-SHOT-STALERESUME1): a render resumed
    // from frames another commit drew mixes two versions of the film in one shot.
    shotHash = sha256(JSON.stringify({ file, code: codeIdentity(), run }));
  let done = [],
    capture,
    // Frames whose PNG is on its way (pngSend), written and recorded in order.
    flushing = Promise.resolve();
  if (progress && existsSync(progress)) {
    const saved = JSON.parse(readFileSync(progress, 'utf8'));
    if (saved.shotHash === shotHash && saved.label === label) done = saved.frames;
  }
  if (write && done.length) {
    const allowed = new Set([source]);
    for (const frame of done) verifyFrameEvidence(authority, allowed, frame);
  }
  if (done.length === wanted) {
    log(`${label}: already complete (${done.length} frames)`);
    return { size: [...shot.size], warmup: shot.warmup, frames: done, adapter: hardware.webgpu };
  }
  if (done.length) log(`${label}: resuming at kept frame ${done.length}`);
  const watch = watchPage(page),
    { errors } = watch,
    transfers = new AbortController(),
    transferTimers = new Set();
  try {
    // One frame of the render: each of `subs` (one, or a kept frame's sub-frames over the shutter) drawn on its own
    // clock time and camera, the GPU settled between them, and a kept frame captured from all of them.
    const step = (args) => page.evaluate(shotStep, args);
    // A shot with no page sky mask asks the page's sky (if it has one) where it drew, for skyClip (KB-HEARTH-CLIP1).
    const recordSky = !shot.aovs.includes('sky') && probes.size > 0,
      common = pageHooks(shot, recordSky),
      tables = await loadShotPage(browser, file, watch, common),
      masks = shot.aovs.length
        ? {
            hook: shot.page.aovs,
            names: [...shot.aovs],
            derived: shot.aovs.filter((name) => DERIVED_AOVS.includes(name)),
            horizon: shot.horizon,
          }
        : null;
    // The drawn-sea guard's page hooks (shot.page.seaDepth with ships and sea), run on each probe frame.
    const seaGuard = shot.page.seaDepth
      ? { hook: shot.page.seaDepth, ships: shot.page.ships, sea: shot.page.sea }
      : null;
    if (write) mkdirSync(join(out, 'frames'), { recursive: true });
    // Frames up to the last one a resumed render had captured are drawn again, one sub-frame each, not captured.
    const passed = done.length ? done.at(-1).index : -1;
    // The shot time of the last sub-frame drawn, for each sub-frame's shutter share (shot.page.shutter).
    let previous = null;
    const jitterPattern = shot.jitter ? await jitterOffsets(shot) : null;
    for (const frame of frames) {
      const kept = frame.kept,
        skip = kept !== null && kept <= passed,
        // A kept frame of a production render's check that is not a probe: drawn in full, not captured.
        pass = !skip && kept !== null && only !== null && !only.has(kept),
        // A kept frame's sub-frames over the shutter (P2); pre-roll and skipped frames draw at the frame's own time.
        drawnOnce = kept === null || skip,
        offsets = drawnOnce ? [0] : subframeOffsets(shot),
        // A jittered shot's sub-pixel offsets: the same pattern every kept frame, none on a frame drawn once.
        jitter = shot.jitter ? (drawnOnce ? [[0, 0]] : jitterPattern) : null,
        subs = offsets.map((offset, k) => {
          const seconds = frame.time + offset,
            state = cutscene.evaluate(seconds);
          return {
            time: { ms: CLOCK_START + (frame.render * 1000) / shot.fps + offset * 1000, seconds },
            camera: state.camera,
            state: shot.page.apply ? state : null,
            // The shot's keyed rows at this sub-frame's own time, written through the page's settings hook each
            // sub-frame, so they move (KB-SHOT-SETTINGS2: only the warm-up wrote them, so a keyed row held its first
            // value for the whole shot); a held row went in once, with the warm-up.
            settings: shotKeyedValuesAt(shot, tables, seconds),
            // The exact film time for the page's film hook (shot.page.film): its FilmClock, animation and physics.
            film: shot.page.film ? filmTime(shot, frame.render, k, drawnOnce) : null,
            shutter: shot.page.shutter ? shutterShare(shot, k ? frame.time + offsets[k - 1] : previous, seconds) : null,
            ...(jitter ? { jitter: jitter[k] } : {}),
          };
        });
      previous = frame.time + offsets.at(-1);
      const result = await step({
        ...common,
        subs,
        kept: skip ? null : kept,
        capture: !pass,
        png: write && !skip && !pass,
        sendPng: write && !skip && !pass && kept !== null ? `${label}-${kept}` : undefined,
        expectHash: !skip && !pass && kept !== null ? expect?.[kept] : undefined,
        thumbnail: skip || pass ? undefined : sheet.get(kept),
        // A moving probe's depth mask also comes as floats: 8 bits cannot hold the distances its motion needs; so does
        // the next frame's, for the motion back that finds what the next frame covers or uncovers.
        masks:
          skip || pass || kept === null || !masks
            ? null
            : {
                ...(write && shot.moving && (probes.has(kept) || nextProbes.has(kept))
                  ? {
                      ...masks,
                      exact: ['depth'],
                      // A probe and the frame after it also give the engine's own motion, TAA's velocity
                      // (shot.moving.velocity).
                      ...(shot.moving.velocity ? { vectors: ['velocity'] } : {}),
                    }
                  : masks),
                // A light image's floats on the frames T6 reads (a probe and its pool), where they are kept.
                ...(write && (probes.has(kept) || pooled.has(kept))
                  ? { linear: shot.aovs.filter((name) => LIGHT_AOVS.includes(name)) }
                  : {}),
              },
        viewProjection: write && !skip && !pass && (probes.has(kept) || nextProbes.has(kept)),
        light: write && !skip && !pass && probes.has(kept),
        skyCoverage: recordSky && !skip && !pass && probes.has(kept),
        precise: write && !skip && !pass && (probes.has(kept) || pooled.has(kept)),
        seaGuard: seaGuard && write && !skip && !pass && probes.has(kept) ? seaGuard : null,
      });
      if (!result) continue;
      if (result.size[0] !== shot.size[0] || result.size[1] !== shot.size[1])
        throw new Error(`frame ${kept} is ${result.size.join(' x ')}, not ${shot.size.join(' x ')}`);
      const record = {
        index: kept,
        time: frame.time - shot.from,
        sha256: result.sha256,
        physicalSurfaces: result.physicalSurfaces,
      };
      if (shot.graphicsOnly === true) record.graphicsOnly = true;
      if (write) record.capture = frameEvidence(authority, source, record);
      if (result.viewProjection) record.viewProjection = result.viewProjection;
      if (result.previousViewProjection) record.previousViewProjection = result.previousViewProjection;
      if (result.previousEye) record.previousEye = result.previousEye;
      if (result.light) record.light = result.light;
      if (result.seaWaterline) record.seaWaterline = result.seaWaterline;
      // The eye of the last sub-frame, the one the view-projection above is of.
      if (result.viewProjection && result.camera) record.eye = [...result.camera.position];
      if (result.camera) record.camera = result.camera;
      if (result.work) record.work = result.work;
      capture ??= { via: result.via, render: result.render, samples: result.samples };
      if (result.aovs) {
        record.aovs = {};
        for (const [name, mask] of Object.entries(result.aovs)) {
          if (mask.vector) {
            // TAA's velocity over the last sub-frame step (uv), with the jitter difference to take out and the scale to
            // one frame interval: 1 / fps over that step (1 drawn once).
            const step = offsets.length > 1 ? offsets.at(-1) - offsets.at(-2) : 1 / shot.fps;
            record.velocity = { jitter: mask.jitter, scale: 1 / shot.fps / step, format: mask.format };
            if (!write) continue;
            mkdirSync(join(out, 'aovs', name), { recursive: true });
            record.velocity.file = `aovs/${name}/${frameName(kept).replace(/png$/, 'f32')}`;
            writeFileSync(join(out, record.velocity.file), Buffer.from(mask.vector, 'base64'));
            continue;
          }
          record.aovs[name] = { sha256: mask.sha256, mean: mask.mean };
          if (!write) continue;
          mkdirSync(join(out, 'aovs', name), { recursive: true });
          record.aovs[name].file = `aovs/${name}/${frameName(kept)}`;
          writeFileSync(join(out, record.aovs[name].file), pngBytes(mask.png));
          if (!mask.exact) continue;
          record.aovs[name].exact = record.aovs[name].file.replace(/png$/, 'f32');
          writeFileSync(join(out, record.aovs[name].exact), Buffer.from(mask.exact, 'base64'));
          if (!mask.linear && !mask.format.includes('32float'))
            log(
              `warning: the page's ${name} mask is ${mask.format}; make it r32float, or near ground has no distance in the moving evidence`,
            );
        }
      }
      if (write) {
        record.file = `frames/${frameName(kept)}`;
        const file = join(out, record.file);
        if (result.pngSent) {
          // The frame's PNG arrives while the next frame draws; it is written, and the frame recorded, in order.
          const arrival = browser.frames.take(result.pngSent, { signal: transfers.signal });
          arrival.catch(() => {});
          let timer;
          const late = new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`frame ${kept}'s PNG did not arrive in ${PAGE_TIMEOUT_MS} ms`)),
              PAGE_TIMEOUT_MS,
            );
            transferTimers.add(timer);
          });
          late.catch(() => {});
          flushing = flushing.then(async () => {
            try {
              const bytes = await Promise.race([arrival, late, watch.failed]);
              transfers.signal.throwIfAborted();
              writeFileSync(file, pngBytes(bytes));
            } finally {
              clearTimeout(timer);
              transferTimers.delete(timer);
            }
          });
        } else writeFileSync(file, pngBytes(result.png));
        if (result.precise) {
          record.precise = record.file.replace(/png$/, 'rgb32f');
          writeFileSync(join(out, record.precise), Buffer.from(result.precise, 'base64'));
        }
      } else if (expect && result.sha256 !== expect[kept]) {
        const written = done.filter((d) => d.mismatch).length;
        if (written < MISMATCH_FILES && result.png) {
          mkdirSync(join(out, 'mismatch'), { recursive: true });
          record.mismatch = `mismatch/${frameName(kept).replace('.png', `.${label}.png`)}`;
          writeFileSync(join(out, record.mismatch), pngBytes(result.png));
        }
      }
      // A frame goes into the record (and the progress file a resumed render reads) once its PNG is on disk.
      flushing = flushing.then(() => {
        done.push(record);
        if (progress) writeFileSync(progress, JSON.stringify({ shotHash, label, frames: done }));
      });
      // Its failure is the render's, raised where the chain is awaited; until then it is not unhandled.
      flushing.catch(() => {});
      if (!write) await flushing;
      if (kept % shot.fps === 0 || only) log(`${label}: frame ${kept} of ${Math.round(shot.seconds * shot.fps)}`);
    }
    await flushing;
    if (write) {
      const contact = await page.evaluate(() => globalThis.__margoShot.sheet());
      if (contact) writeFileSync(join(out, 'contact.png'), pngBytes(contact));
    }
    if (errors.length) throw new Error(`the page reported errors:\n  ${errors.slice(0, 10).join('\n  ')}`);
    if (capture && shot.msaa && capture.samples !== shot.msaa)
      throw new Error(`the page draws with ${capture.samples} MSAA samples, not the shot's ${shot.msaa}`);
    return {
      size: [...shot.size],
      warmup: shot.warmup,
      frames: done,
      adapter: hardware.webgpu,
      capture,
      loaded: [...watch.loaded].sort(),
    };
  } finally {
    transfers.abort();
    for (const timer of transferTimers) clearTimeout(timer);
    watch.stop();
  }
}

/**
 * Copies a frame record's precise frame (frames/<n>.rgb32f) to `copy` in `out` and gives `copy`, or removes an earlier
 * render's copy and gives null when the record has none.
 */
function copyPrecise(out, record, copy) {
  rmSync(join(out, copy), { force: true });
  if (!record?.precise) return null;
  writeFileSync(join(out, copy), readFileSync(join(out, record.precise)));
  return copy;
}

// The relaunch logic lives in relaunch.mjs (out of this file, whose bytes are in the shot tool's stamp); kept here too.
export { RELAUNCHES, RELAUNCH_WAIT_MS, relaunchCode, withRelaunch } from './relaunch.mjs';

/**
 * Renders a shot twice and checks the two renders match frame for frame. Writes `out/frames`,
 * `out/probes`, `out/contact.png` and `out/manifest.json`. Resolves the manifest; rejects naming the first differing
 * frame.
 * `check: 'probes'` is the production render: the second render captures and compares the probe frames only, and
 * stops after the last of them (docs/shots.md, Production renders). The default, `'every'`, compares every frame.
 * @param {object} file A parsed shot file (parseShot).
 * `output` (platform.mjs shotOutput) names the day and the master and caption files the manifest hands on.
 * @param {{ out: string, output?: { day: string, master: string, caption: string }, source?: string, runs?: 1 | 2, check?: 'every' | 'probes', log?: (line: string) => void, env?: NodeJS.ProcessEnv }} options
 */
export async function shoot(file, { out, output, source, runs = 2, check = 'every', log = console.error, env } = {}) {
  if (check !== 'every' && check !== 'probes') throw new TypeError(`check is 'every' or 'probes', not ${check}`);
  const pictureSources = recordFilmSources([pictureFile(file.shot.page.path)]);
  // The film cache checks its own snapshots and can reuse verified unchanged frames across baselines.
  const run = source ? runOn() : {};
  const probeSet = new Set(Object.values(probeFrames(file)));
  if (runs === 2 && check === 'probes' && !probeSet.size)
    throw new TypeError(
      `shot ${file.shot.id} names no probes: a production render checks its probe frames, so name some in shot.probes`,
    );
  mkdirSync(out, { recursive: true });
  let browser;
  // A render whose browser got no GPU or lost it goes on in a new browser from its saved progress (withRelaunch).
  const relaunching = (run) =>
    withRelaunch({
      run: async () => run((browser ??= await openShotPage(file))),
      // The old browser's processes are torn down before the next opens (KB-SHOT-RELAUNCH2).
      close: async () => {
        const closing = browser;
        browser = undefined;
        await closeAndReap(closing, { log });
      },
      log,
    });
  try {
    await relaunching(async () => {});
    log(
      `shot ${file.shot.id}: ${file.shot.size.join(' x ')} at ${file.shot.fps} fps, ${file.shot.seconds} s, on ${describeAdapter(browser.hardware)}`,
    );
    const a = await relaunching((open) =>
      renderOnce(open, file, { out, label: 'a', write: true, progress: join(out, 'progress-a.json'), log, run }),
    );
    let verdict = { runs: 1, identical: null };
    if (runs === 2) {
      const only = check === 'probes' ? probeSet : null,
        expect = a.frames.map((frame) => frame.sha256),
        b = await relaunching((open) =>
          renderOnce(open, file, {
            out,
            label: 'b',
            write: false,
            expect,
            only,
            progress: join(out, 'progress-b.json'),
            log,
            run,
          }),
        );
      // A production render compares the probe frames of render a with render b's copies of them.
      const difference = compareRenders(
        only ? { ...a, frames: a.frames.filter((frame) => only.has(frame.index)) } : a,
        b,
      );
      verdict = {
        runs: 2,
        check,
        ...(only ? { checked: [...only].sort((x, y) => x - y) } : {}),
        identical: !difference,
        ...(difference ? { difference } : {}),
      };
      if (difference) {
        // The first differing frame of render a beside render b's copy, for a look by eye.
        for (const frame of b.frames.filter((f) => f.mismatch))
          log(`differs: ${frame.mismatch} against frames/${frameName(frame.index)}`);
      }
    }
    const probes = Object.fromEntries(
      Object.entries(probeFrames(file)).map(([name, index]) => {
        mkdirSync(join(out, 'probes'), { recursive: true });
        writeFileSync(join(out, 'probes', `${name}.png`), readFileSync(join(out, 'frames', frameName(index))));
        // The shot's masks and, on a page whose sky records its coverage, `sky-coverage`.
        const record = a.frames.find((frame) => frame.index === index),
          names = Object.keys(record?.aovs ?? {}),
          aovs = Object.fromEntries(
            names.map((aov) => {
              const copy = `probes/${name}.${aov}.png`;
              writeFileSync(join(out, copy), readFileSync(join(out, 'aovs', aov, frameName(index))));
              // The depth mask's floats, which the moving evidence reads; an earlier render's must not stay behind.
              const floats = join(out, 'probes', `${name}.${aov}.f32`),
                exact = record.aovs[aov].exact;
              rmSync(floats, { force: true });
              if (exact) writeFileSync(floats, readFileSync(join(out, exact)));
              return [aov, copy];
            }),
          ),
          viewProjection = record?.viewProjection,
          light = record?.light,
          // The probe before its dither, and the frames its ground checks pool with it (shot.probePool), each with
          // its own precise frame and masks where they are (KB-LOOK-TV-TINTRES1).
          precise = copyPrecise(out, record, `probes/${name}.rgb32f`),
          pool = (poolFrames(file)[name] ?? [])
            .map((index) => a.frames.find((frame) => frame.index === index))
            .filter((frame) => frame?.precise)
            .map((frame) => ({
              frame: frame.index,
              precise: frame.precise,
              file: frame.file,
              aovs: Object.fromEntries(Object.entries(frame.aovs ?? {}).map(([aov, mask]) => [aov, mask.file])),
              // Its light image's floats (LIGHT_AOVS), which T6 reads the ground's light from.
              ...(frame.aovs?.radiance?.exact ? { radiance: frame.aovs.radiance.exact } : {}),
            })),
          // The probe's own look bounds (shot.probeLookBounds), which replace the shot's for the checks they name.
          lookBounds = file.shot.probeLookBounds?.[name];
        return [
          name,
          {
            frame: index,
            file: `probes/${name}.png`,
            ...(names.length ? { aovs } : {}),
            ...(viewProjection ? { viewProjection } : {}),
            ...(light ? { light } : {}),
            ...(lookBounds ? { lookBounds } : {}),
            ...(precise ? { precise } : {}),
            // The light image's floats the aovs copy above wrote (LIGHT_AOVS), for T6.
            ...(record?.aovs?.radiance?.exact ? { radiance: `probes/${name}.radiance.f32` } : {}),
            ...(pool.length ? { pool } : {}),
          },
        ];
      }),
    );
    // The frame after each probe and its camera motion, for the moving look checks (shot.moving, motion.mjs).
    if (file.shot.moving)
      for (const [name, entry] of Object.entries(probes)) {
        const record = a.frames.find((frame) => frame.index === entry.frame),
          next = a.frames.find((frame) => frame.index === entry.frame + 1);
        if (!next?.viewProjection || !record?.viewProjection || !record.eye)
          throw new Error(
            `probe ${name} has no frame after it or no camera: shot.moving needs a camera track and a probe before the last frame`,
          );
        entry.moving = await writeMoving({
          out,
          name,
          velocity: record.velocity,
          nextFile: next.file,
          next: {
            eye: next.eye,
            depth: next.aovs?.depth,
            water: next.aovs?.water,
            flame: next.aovs?.flame,
            velocity: next.velocity,
            previousViewProjection: next.previousViewProjection,
            previousEye: next.previousEye,
          },
          eye: record.eye,
          viewProjection: record.viewProjection,
          previousViewProjection: record.previousViewProjection,
          previousEye: record.previousEye,
          nextViewProjection: next.viewProjection,
          shot: file.shot,
        });
      }
    const manifest = {
      format: 'margo-shot-frames',
      version: 1,
      id: file.shot.id,
      ...(source ? { source } : {}),
      ...run,
      pictureSources: verifyFilmSources(pictureSources),
      shotSha256: sha256(JSON.stringify(file)),
      size: [...file.shot.size],
      fps: file.shot.fps,
      seconds: file.shot.seconds,
      frames: a.frames.length,
      header: file.shot,
      adapter: a.adapter,
      // How the frames were read: 'gpu' from the WebGPU canvas texture, '2d' by a copy of the composited canvas.
      capture: a.capture?.via ?? null,
      // How each frame was made (P2): the canvas size (the shot's size times its supersampling), the scene's MSAA
      // samples as core read them, the sub-frames over the shutter, the filter down to the shot's size and the dither.
      render: {
        size: a.capture?.render ?? renderSize(file.shot),
        supersample: file.shot.supersample,
        samples: a.capture?.samples ?? null,
        subframes: file.shot.subframes,
        shutter: file.shot.shutter,
        filter: 'area, linear light',
        dither: `blue noise ${NOISE_SIZE} x ${NOISE_SIZE}, void and cluster`,
      },
      browser: {
        name: browser.hardware.browserName,
        version: browser.hardware.browserVersion,
        channel: browser.hardware.requestedChannel,
        platform: browser.hardware.hostPlatform,
      },
      // The encoder's targets (P3), beside this folder in the day's folder: a vertical MP4 with no audio track and the
      // same-name caption file the variation system writes.
      output: { ...(output ?? {}), audio: false },
      determinism: verdict,
      contact: existsSync(join(out, 'contact.png')) ? 'contact.png' : null,
      // Masks (AOVs) beside each frame, 8-bit grey PNGs in aovs/<name>/, for the look checks (P4).
      aovs: [...file.shot.aovs],
      // The probes' `sky-coverage` mask, the pixels the page's sky drew, when the shot has no sky mask and its page's
      // sky records its coverage (@margoengine/sky `coverage`); skyClip measures inside it.
      skyCoverage: Object.values(probes).some((probe) => probe.aovs?.['sky-coverage']),
      probes,
      // The files the page loaded from its own origin (URL paths, the repository's and the asset library's): what a
      // film's shot cache hashes to know when a shot must render again (tools/shot/film.mjs).
      loaded: a.loaded ?? [],
      files: a.frames,
      next: 'Encode the files in order at fps (P2 accumulation and P3 masters); docs/shots.md says what each field means.',
    };
    writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    if (verdict.identical === false)
      throw Object.assign(new Error(`determinism check failed: ${verdict.difference.message}`), { manifest });
    for (const name of ['progress-a.json', 'progress-b.json']) rmSync(join(out, name), { force: true });
    return manifest;
  } finally {
    // Torn down before the caller opens the next browser (the next shot of a film, KB-SHOT-RELAUNCH2).
    await closeAndReap(browser, { log });
  }
}

const describeAdapter = (hardware) =>
  hardware?.webgpu
    ? [hardware.webgpu.vendor, hardware.webgpu.architecture, hardware.webgpu.description].filter(Boolean).join(' ')
    : 'no WebGPU adapter';
