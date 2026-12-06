#!/usr/bin/env node
// Where a native render's time goes: a span of one of a film's shots rendered natively at draft quality with V8's CPU
// profiler on in the page process (`--cpu-prof`), so the page's own work per frame can be read function by function
// (docs/limits.md, Native renders). A render-runner job:
//   node tools/shot/native-profile.mjs <film.json> --shot <name> --from <s> --seconds <s> --out <dir>
// Writes the frames and manifest as a shot render does, and the page process's .cpuprofile files, into <dir>.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      shot: { type: 'string' },
      from: { type: 'string', default: '0' },
      seconds: { type: 'string', default: '10' },
      out: { type: 'string' },
    },
  });
  if (positionals.length !== 1 || !values.shot || !values.out)
    throw new TypeError('usage: native-profile.mjs <film.json> --shot <name> [--from s] [--seconds s] --out <dir>');
  const repo = resolve(import.meta.dirname, '../..'),
    out = resolve(values.out),
    { filmShotFile, parseFilm } = await import('./film.mjs'),
    { parseShot } = await import('./shot-file.mjs'),
    film = parseFilm(readFileSync(resolve(positionals[0]), 'utf8')),
    master = JSON.parse(readFileSync(resolve(repo, film.master), 'utf8')),
    shot = film.shots.find((s) => s.name === values.shot);
  if (!shot) throw new RangeError(`${film.id} has no shot ${values.shot}`);
  mkdirSync(out, { recursive: true });
  process.chdir(repo);
  process.env.MARGO_BROWSER = 'native';
  process.env.MARGO_NATIVE_CPU_PROFILE = join(out, 'profiles');
  const { shoot } = await import('./render.mjs'),
    file = parseShot(
      filmShotFile(film, master, shot, 'draft', { from: Number(values.from), seconds: Number(values.seconds) }),
    ),
    manifest = await shoot(file, { out: join(out, 'frames'), runs: 1 });
  console.log(
    `native profile: ${manifest.frames} frames of ${shot.name} from ${values.from} s; profiles in ${process.env.MARGO_NATIVE_CPU_PROFILE}`,
  );
}

const { runNative } = await import('./native.mjs');
if (import.meta.main) runNative(main);
