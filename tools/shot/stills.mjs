// The stills of a shot (docs/shots.md, Stills): one render that captures only its probe frames, for a film's
// storyboard. Every frame before the last probe is still drawn, sub-frames and all, so each still is exactly the frame
// a full render keeps at that probe. Nothing else is kept, so this is never a motion render.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '@margoengine/headless/compare';
import { lookShot } from './look.mjs';
import { openShotPage, renderOnce } from './render.mjs';
import { probeFrames } from './shot-file.mjs';

/** A stills render whose stills fail a guard: `faults` names each. */
export class StillsFault extends Error {
  constructor(id, faults) {
    super(`stills of ${id} fail their guards:\n  ${faults.join('\n  ')}`);
    this.name = 'StillsFault';
    this.faults = faults;
  }
}

/**
 * The mean display luma of an 8-bit sRGB still (decodePNG's RGBA), 0 to 1: Rec. 709 luma, 0.2126 R' + 0.7152 G' +
 * 0.0722 B' of the coded values (ITU-R BT.709-6, item 3.2), the display luma a colourist's waveform reads and the
 * channel-films frame audit measures.
 */
export function meanLuma({ width, height, data }) {
  const n = width * height;
  if (!(n > 0) || !(data?.length >= n * 4)) throw new TypeError('meanLuma needs {width, height, data} RGBA pixels');
  let sum = 0;
  for (let i = 0; i < n * 4; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  return sum / (n * 255);
}

/**
 * The stills outside the shot's `stillLuma` range, one line each (`probe: mean luma x outside [low, high]`), from a
 * stills manifest's `stills` (each with its `luma`). None for a shot with no range. A still far too bright or too dark
 * for its time of day is a broken picture (the Fitzgerald dusk stood white at 0.9, KB-FITZ-DUSKWHITE1), and it fails
 * before anyone judges it.
 */
export function stillLumaFaults(stills, range) {
  if (range == null) return [];
  const [low, high] = range;
  return Object.entries(stills)
    .filter(([, still]) => !(still.luma >= low && still.luma <= high))
    .map(([name, still]) => `${name}: mean luma ${Number(still.luma).toFixed(3)} outside [${low}, ${high}]`);
}

/**
 * The drawn-sea guard over a shot's stills (sea-waterline.js, shot.page.seaDepth): the faults, one line each, and the
 * gate's result. A still whose drawn sea stands under the physics sea at a ship's waterline fails; so does one with no
 * evidence (no report, or the page gave no depth): a missing check is never a pass. A still with no ship or no
 * waterline in view is NOT RUN, legitimately, and counts for nothing. The gate is PASS only when some still passed
 * and none failed, FAIL when any failed, and NOT RUN when no still could be checked: NOT RUN never satisfies it.
 * @param {Record<string, { seaWaterline?: object }>} stills The manifest's stills.
 * @returns {{ result: 'PASS' | 'FAIL' | 'NOT RUN', faults: string[] }}
 */
export function seaWaterlineGate(stills) {
  const faults = [];
  let passed = 0;
  for (const [name, still] of Object.entries(stills)) {
    const report = still.seaWaterline;
    if (!report) faults.push(`${name}: no drawn-sea evidence for this still (the guard did not run)`);
    else if (report.result === 'FAIL') {
      const w = report.worst;
      faults.push(
        `${name}: the drawn sea stands ${w.below} m under the physics sea at ${w.ship}'s waterline (${w.what} pixel ` +
          `${w.pixel.join(', ')}, tolerance ${w.tolerance} m; ${report.failed} of ${report.checked} points)`,
      );
    } else if (report.result === 'NOT RUN' && /^no scene depth/.test(report.reason))
      faults.push(`${name}: drawn-sea guard NOT RUN, ${report.reason}`);
    else if (report.result === 'PASS') passed++;
  }
  return { result: faults.length ? 'FAIL' : passed ? 'PASS' : 'NOT RUN', faults };
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const describeAdapter = (hardware) =>
  hardware?.webgpu
    ? [hardware.webgpu.vendor, hardware.webgpu.architecture, hardware.webgpu.description].filter(Boolean).join(' ')
    : 'no WebGPU adapter';

function requireStillLook(shot) {
  if (shot.moving || Object.keys(shot.probePool ?? {}).length)
    throw new TypeError(
      'Look stills require a shot without moving or pooled look checks. Render the full shot for those checks.',
    );
}

/** Run the production image checks on probe stills and their captured masks. Motion needs a full render. */
export async function lookStills(out, input, file, frames) {
  const shot = file.shot;
  requireStillLook(shot);
  const probes = Object.fromEntries(
    Object.entries(probeFrames(file)).map(([name, index]) => {
      const frame = frames.find((record) => record.index === index);
      if (!frame?.file) throw new Error(`Look stills have no captured frame ${index} for ${name}`);
      const aovs = Object.fromEntries(Object.entries(frame.aovs ?? {}).map(([key, value]) => [key, value.file]));
      return [
        name,
        {
          frame: index,
          file: frame.file,
          aovs,
          ...(frame.precise ? { precise: frame.precise } : {}),
          ...(frame.aovs?.radiance?.exact ? { radiance: frame.aovs.radiance.exact } : {}),
          ...(shot.probeLookBounds?.[name] ? { lookBounds: shot.probeLookBounds[name] } : {}),
        },
      ];
    }),
  );
  const { subframes, shutter } = shot;
  return lookShot(out, { id: shot.id, header: shot, render: { subframes, shutter }, probes }, { input });
}

/**
 * Renders the probe frames of a parsed shot as `out/<probe>.png`, with `out/stills.json`: the shot's hash, each probe's
 * kept frame, file and sha256, and the adapter.
 * @param {object} file A parsed shot file (parseShot) that names probes.
 * @param {{ out: string, source?: string, look?: boolean, log?: (line: string) => void }} options
 * @returns {Promise<object>} The stills.json manifest.
 * @throws TypeError when the shot names no probes.
 */
export async function shootStills(file, { out, source, look = false, log = console.error } = {}) {
  if (look) requireStillLook(file.shot);
  const probes = probeFrames(file),
    only = new Set(Object.values(probes));
  if (!only.size)
    throw new TypeError(
      `shot ${file.shot.id} names no probes: its stills are its probe frames, so name some in shot.probes`,
    );
  mkdirSync(out, { recursive: true });
  const work = join(out, '.stills-work');
  let browser;
  try {
    browser = await openShotPage(file);
    log(`stills of ${file.shot.id}: ${only.size} probe frames on ${describeAdapter(browser.hardware)}`);
    const a = await renderOnce(browser, file, {
      out: work,
      label: 'stills',
      write: true,
      only,
      progress: join(work, 'progress.json'),
      log,
    });
    const stills = {};
    for (const [name, index] of Object.entries(probes)) {
      const record = a.frames.find((frame) => frame.index === index);
      if (!record?.file) throw new Error(`the stills render kept no frame ${index} for probe ${name}`);
      const png = readFileSync(join(work, record.file));
      writeFileSync(join(out, `${name}.png`), png);
      stills[name] = {
        frame: index,
        file: `${name}.png`,
        sha256: record.sha256,
        luma: +meanLuma(await decodePNG(png)).toFixed(4),
        // The camera as drawn: with shot.page.ground its heights are the ground's plus the shot's.
        ...(record.camera ? { camera: record.camera } : {}),
        // The GPU work of drawing it (tools/shot/work-count.js): draws, instances, vertices, bound texels.
        ...(record.work ? { work: record.work } : {}),
        // The drawn sea at each ship's waterline against the physics sea (sea-waterline.js), when the page floats ships.
        ...(record.seaWaterline ? { seaWaterline: record.seaWaterline } : {}),
      };
    }
    const manifest = {
      format: 'margo-shot-stills',
      version: 1,
      id: file.shot.id,
      ...(source ? { source } : {}),
      shotSha256: sha256(JSON.stringify(file)),
      size: [...file.shot.size],
      fps: file.shot.fps,
      adapter: a.adapter,
      stills,
      // Every file the page loaded from its own origin (URL paths: the repository and /asset-library/), so a film
      // pipeline can tell when a still's models, maps or modules changed after it was rendered.
      ...(a.loaded ? { loaded: a.loaded } : {}),
    };
    // The guards a still must pass before anyone judges it; the stills stay on disk to look at when one fails.
    const faults = stillLumaFaults(stills, file.shot.stillLuma);
    if (file.shot.page.seaDepth) {
      const sea = seaWaterlineGate(stills);
      manifest.guards = { seaWaterline: sea.result };
      faults.push(...sea.faults);
    }
    if (faults.length) manifest.faults = faults;
    if (look) {
      const report = await lookStills(out, work, file, a.frames);
      manifest.look = { file: 'look.json', pass: report.pass };
    }
    writeFileSync(join(out, 'stills.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    if (faults.length) throw new StillsFault(file.shot.id, faults);
    return manifest;
  } finally {
    try {
      await browser?.close();
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}
