#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { extname, dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { composeSoundtrack, renderSound } from '@margoengine/audio/synthesis';
import { encodeWav } from '@margoengine/audio/wav';
import { normalizeLoudness } from '@margoengine/mixer/loudness';

const run = promisify(execFile);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const usage = 'node tools/margo-sound/cli.mjs program.json --out soundtrack.mp3 [--stems] [--target -16]';

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      stems: { type: 'boolean' },
      target: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.out || positionals.length !== 1) throw new Error(usage);
  const project = await readFile(resolve(positionals[0]));
  const sound = JSON.parse(project.toString('utf8'));
  const out = resolve(values.out);
  const format = extname(out).toLowerCase();
  if (!['.wav', '.mp3'].includes(format)) throw new Error('Name a .wav or .mp3 output.');
  if (!sound || typeof sound !== 'object' || Array.isArray(sound)) throw new Error('A sound project is a JSON object.');
  const sampleRate = sound.sampleRate ?? 48000;
  if (![32000, 44100, 48000].includes(sampleRate)) throw new Error('Master at 32000, 44100 or 48000 Hz.');
  const { music, duration, seed, tracks = [] } = sound;
  if (!Array.isArray(tracks)) throw new Error('Use an array of sound tracks.');
  if (music !== undefined && (!music || typeof music !== 'object' || Array.isArray(music)))
    throw new Error('Use a music options object.');
  const score = music ? composeSoundtrack({ seed, ...music, duration }) : [];
  const render = renderSound({ duration, sampleRate, seed, tracks: [...score, ...tracks] }, { stems: values.stems });
  const target = values.target === undefined ? -16 : Number(values.target);
  if (!Number.isFinite(target) || target < -32 || target > -9)
    throw new Error('Set target loudness from -32 to -9 LUFS.');
  const master = normalizeLoudness(render.channels, render.sampleRate, { target, maxTruePeak: -1.5 });
  if (!Number.isFinite(master.after.integrated)) throw new Error('The program has no material loud enough to master.');
  await mkdir(dirname(out), { recursive: true });
  const temporary = await mkdtemp(join(dirname(out), '.margo-sound-'));
  const wav = encodeWav({ sampleRate, channels: master.channels }, { format: 'pcm24' });
  try {
    const wave = join(temporary, 'mix.wav');
    await writeFile(wave, wav);
    if (format === '.mp3') {
      const encoded = join(temporary, 'mix.mp3');
      await run(
        process.env.MARGO_FFMPEG || 'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-xerror',
          '-i',
          wave,
          '-map',
          '0:a:0',
          '-c:a',
          'libmp3lame',
          '-q:a',
          '0',
          '-id3v2_version',
          '3',
          '-map_metadata',
          '-1',
          encoded,
        ],
        { timeout: 180_000, windowsHide: true },
      );
      await rename(encoded, out);
    } else {
      await rename(wave, out);
    }
    if (render.stems) {
      const stems = out.slice(0, -format.length) + '-stems';
      await mkdir(stems, { recursive: true });
      for (const [id, channels] of Object.entries(render.stems)) {
        const path = join(stems, id + '.wav');
        await writeFile(path, encodeWav({ sampleRate, channels }, { format: 'float32' }));
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  console.log(
    JSON.stringify({
      out,
      sampleRate,
      duration: master.after.duration,
      sourceSha256: hash(project),
      wavSha256: hash(wav),
      lufs: master.after.integrated,
      dbtp: 20 * Math.log10(master.after.truePeak),
      gainDb: master.gainDb,
      peakLimited: master.peakLimited,
      stems: Object.keys(render.stems ?? {}),
    }),
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
