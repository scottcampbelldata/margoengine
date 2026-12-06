// A camera check for any film page: every camera of a cut drawn once in a small draft at its start, middle and end,
// with what @margoengine/cameras' sightClearance measured of each view on the page (its `?qa=` mode) and each still's
// tone against its shot's intended lighting (frameTone): a labelled check sheet, a report and a record a test reads.
// The page measures; this renders, judges and writes. Used by examples/showcase-films/last-train-cameras.mjs.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { frameTone } from '@margoengine/cameras/clearance';
import { decodePNG } from '@margoengine/headless/compare';
import { join } from 'node:path';
import { openShotPage, renderOnce } from './render.mjs';
import { probeFrames } from './shot-file.mjs';

const FPS = 2;
/** Each span's samples, seconds into it: just after its start, its middle, just before its end. */
const samples = (length) => [0.5, length / 2, Math.max(0.5, length - 0.5)].map((u) => Math.round(u * FPS) / FPS);

/** The shot file of the check: the camera cut at 640 x 360, two frames a second, a probe at every sample. */
export function checkShot(spans, { id, path, cut, query = {} }) {
  const probes = {};
  let at = 0;
  spans.forEach(([from, to, camera = 'story'], i) => {
    for (const [k, u] of samples(to - from).entries())
      probes[`${String(i).padStart(2, '0')}-${camera.toLowerCase()}-${'sme'[k]}`] = at + u;
    at += to - from;
  });
  // One frame more: a frame's measures are taken as the next one is applied.
  probes['zz-end'] = at + 0.5;
  return {
    format: 'margo-cutscene',
    version: 1,
    duration: at + 1,
    tracks: [],
    shot: {
      format: 'margo-shot',
      version: 1,
      id,
      kind: 'long',
      seed: 71180,
      size: [640, 360],
      fps: FPS,
      seconds: at + 1,
      msaa: 1,
      supersample: 1,
      tier: 'high',
      kit: null,
      subframes: 1,
      shutter: 180,
      grade: null,
      endCard: null,
      warmup: 240,
      probes,
      page: {
        path,
        query: {
          capture: 1,
          ...query,
          cut,
          qa: Object.entries(probes)
            .filter(([n]) => n !== 'zz-end')
            .map(([, t]) => Math.ceil(t * FPS - 1e-9) / FPS)
            .join(','),
        },
        css: '#controls,#status{display:none!important}',
        engine: 'showcase.engine',
        apply: 'showcase.apply',
        overlay: 'showcase.overlay',
        ready: '#viewport[data-ready="true"]',
      },
    },
  };
}

/** The report's lines and the failing outside views, from the page's measures at the probes. */
export function judge(file, measures, tones = {}) {
  const probes = file.shot.probes,
    rows = [],
    failures = [];
  for (const [name, at] of Object.entries(probes)) {
    if (name === 'zz-end') continue;
    const m = measures.find((x) => Math.abs(x.local - Math.ceil(at * FPS - 1e-9) / FPS) < 1e-6);
    if (!m) throw new Error(`no measure for ${name} at ${at} s`);
    // Outside, the rendered still's tone too (frameTone): no frame mostly dark, no dark mass across its lower third.
    const tone = tones[name] ?? null;
    const row = {
      probe: name,
      ...m,
      ...(tone
        ? {
            dark: tone.dark,
            lowerDark: tone.lowerDark,
            toneFaults: tone.faults,
            clear: (m.inside || m.clear) && tone.clear,
          }
        : {}),
    };
    rows.push(row);
    if (!row.clear && (!row.inside || tone)) failures.push(row);
  }
  return { rows, failures };
}

/**
 * Renders a camera check's shot file (`checkShot`) and judges it: the page's measures (`window.showcase.qaReport()`, a
 * page that sets `?qa=` measures each probe frame with sightClearance), each still's tone against its intent
 * (frameTone), a labelled contact sheet (`check-sheet.png`) and `cameras.json` in `out`. With `record` (a file URL) it
 * also writes the rows a test can read. Returns the rows and the failing views.
 */
export async function runCameraCheck(file, { out, record = null }) {
  mkdirSync(out, { recursive: true });
  const probes = probeFrames(file),
    only = new Set(Object.values(probes));
  const browser = await openShotPage(file);
  let measures, frames;
  try {
    ({ frames } = await renderOnce(browser, file, {
      out: join(out, 'frames'),
      label: 'cameras',
      write: true,
      only,
      log: console.error,
    }));
    measures = await browser.page.evaluate(() => window.showcase.qaReport());
  } finally {
    await browser.close();
  }
  // Each still's tone against its shot's intended lighting (frameTone): outside the afternoon ('day'), in the tunnel
  // the lamp-lit carriage ('interior-lit'); the daylit interiors are judged by their framing only.
  const tones = {};
  for (const [name, index] of Object.entries(probes)) {
    const kept = frames.find((f) => f.index === index),
      m = measures.find((x) => Math.abs(x.local - index / FPS) < 1e-6);
    if (!kept?.file || !m?.intent) continue;
    const t = frameTone(await decodePNG(readFileSync(join(out, 'frames', kept.file))), { intent: m.intent });
    tones[name] = { dark: +t.dark.toFixed(3), lowerDark: +t.lowerDark.toFixed(3), clear: t.clear, faults: t.faults };
  }
  const { rows, failures } = judge(file, measures, tones);
  writeFileSync(
    join(out, 'cameras.json'),
    `${JSON.stringify({ rows, failures: failures.map((f) => f.probe) }, null, 1)}\n`,
  );
  // The contact sheet: each still labelled with its probe and its measures (red when it fails), three a row (start,
  // middle, end of one camera), one ffmpeg run a still and one to tile them (a single command line would be too long).
  // ffmpeg's filter syntax takes the drive's colon escaped.
  const font = 'C\\:/Windows/Fonts/arial.ttf',
    labelled = join(out, 'labelled');
  mkdirSync(labelled, { recursive: true });
  rows.forEach((row, i) => {
    const kept = frames.find((f) => f.index === probes[row.probe]);
    const text =
      `${row.probe}  seen ${row.subject} on ${row.onScreen} fg ${row.foreground} lens ${row.lens ?? '-'} dark ${row.lowerDark ?? '-'}${row.clear || row.inside ? '' : '  FAIL'}`.replace(
        /[:']/g,
        ' ',
      );
    const colour = row.clear || row.inside ? 'white' : 'red';
    execFileSync(
      'ffmpeg',
      [
        '-loglevel',
        'error',
        '-y',
        '-i',
        join(out, 'frames', kept.file),
        '-vf',
        `scale=640:360,drawbox=y=0:w=640:h=22:color=black@0.6:t=fill,drawtext=fontfile='${font}':text='${text}':x=6:y=4:fontsize=13:fontcolor=${colour}`,
        join(labelled, `${String(i).padStart(3, '0')}.png`),
      ],
      { timeout: 60000 },
    );
  });
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-i',
      join(labelled, '%03d.png'),
      '-vf',
      `tile=3x${Math.ceil(rows.length / 3)}`,
      '-frames:v',
      '1',
      join(out, 'check-sheet.png'),
    ],
    { timeout: 300000 },
  );
  if (record)
    writeFileSync(
      record,
      `${JSON.stringify({ rows: rows.map(({ probe, camera, aim, subject, inside, clear, onScreen, foreground, centre, lens, height, tilt, intent, dark, lowerDark, toneFaults }) => ({ probe, camera, aim, subject, inside, clear, onScreen, foreground, centre, lens, height, tilt, intent, dark, lowerDark, toneFaults })) }, null, 1)}\n`,
    );
  console.log(
    `${rows.length} views, ${failures.length} failing:\n${failures.map((f) => `  ${f.probe}: seen ${f.subject} on ${f.onScreen} fg ${f.foreground} centre ${f.centre} lens ${f.lens} height ${f.height}`).join('\n')}`,
  );
  return { rows, failures };
}
