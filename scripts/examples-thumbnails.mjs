#!/usr/bin/env node
// node scripts/examples-thumbnails.mjs [film id ...] [--keep-frames <dir>]
// Renders the picture of each film on /examples/ from the film's own shot file (examples/live/films.mjs `still`): one
// probe frame through tools/shot (--stills, without the shot's supersampling and shutter sub-frames), scaled to site/examples/thumbs/<id>.webp, 640 x 360 (the page's first
// film also gets <id>-large.webp, 1280 x 720). The frames come from this checkout's packages, so run
// `npm run build:packages` first; films that read the asset library need MARGO_ASSET_LIBRARY (examples/live/README.md).
// Needs ffmpeg with libwebp (MARGO_FFMPEG or the PATH). With no ids it renders every film; a film that fails is
// reported and the others still render, and the run exits 1.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { films } from '../examples/live/films.mjs';

const root = resolve(import.meta.dirname, '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'keep-frames': { type: 'string' } },
});
const unknown = positionals.filter((id) => !films.some((film) => film.id === id));
if (unknown.length) throw new RangeError(`no film on the examples page is called ${unknown.join(', ')}`);
const wanted = positionals.length ? films.filter((film) => positionals.includes(film.id)) : films;
const thumbs = join(root, 'site/examples/thumbs');
mkdirSync(thumbs, { recursive: true });
if (values['keep-frames']) mkdirSync(values['keep-frames'], { recursive: true });

function webp(source, target, width, height) {
  const result = spawnSync(
    process.env.MARGO_FFMPEG || 'ffmpeg',
    [
      ['-nostdin', '-y', '-v', 'error', '-i', source],
      ['-vf', `scale=${width}:${height}:flags=lanczos`, '-frames:v', '1'],
      ['-c:v', 'libwebp', '-quality', '78', '-compression_level', '6', target],
    ].flat(),
    { encoding: 'utf8', timeout: 60_000, windowsHide: true },
  );
  if (result.status !== 0) throw result.error ?? new Error(result.stderr.trim());
}

const failed = [];
for (const film of wanted) {
  const work = mkdtempSync(join(tmpdir(), 'margo-thumb-'));
  try {
    const file = JSON.parse(readFileSync(join(root, film.still.shot), 'utf8'));
    const time = file.shot.probes?.[film.still.probe];
    if (time === undefined) throw new RangeError(`${film.still.shot} has no probe ${film.still.probe}`);
    file.shot.probes = { [film.still.probe]: time };
    delete file.shot.looks;
    // One sample of the frame a pixel and one moment: the picture is scaled to a third of the frame's width anyway.
    file.shot.supersample = 1;
    file.shot.subframes = 1;
    if (film.still.query) file.shot.page.query = { ...file.shot.page.query, ...film.still.query };
    const spec = join(work, 'shot.json');
    writeFileSync(spec, JSON.stringify(file));
    const out = join(work, 'out');
    const run = spawnSync(process.execPath, ['tools/shot/cli.mjs', spec, '--stills', '--out', out], {
      cwd: root,
      encoding: 'utf8',
      timeout: 600_000,
      windowsHide: true,
    });
    if (run.status !== 0) throw run.error ?? new Error(`${run.stdout}\n${run.stderr}`.trim().slice(-2000));
    const frame = join(out, `${film.still.probe}.png`);
    webp(frame, join(thumbs, `${film.id}.webp`), 640, 360);
    if (film === films[0]) webp(frame, join(thumbs, `${film.id}-large.webp`), 1280, 720);
    if (values['keep-frames']) copyFileSync(frame, join(values['keep-frames'], `${film.id}.png`));
    console.log(`${film.id}: ${film.still.probe} at ${time} s`);
  } catch (error) {
    failed.push(film.id);
    console.error(`${film.id}: ${error.message}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (failed.length) {
  console.error(`no picture for ${failed.join(', ')}`);
  process.exitCode = 1;
}
