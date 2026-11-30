import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const rate = 48_000;
const decibels = (value) => 10 ** (value / 20);
const sources = JSON.parse(readFileSync(new URL('./sources.json', import.meta.url), 'utf8'));

export async function recording(name, filter, channels = 2) {
  const directory = new URL('./recordings/', import.meta.url);
  const mp3 = new URL(name + '.mp3', directory);
  if (!existsSync(mp3)) {
    const response = await fetch(sources[name].url, { signal: AbortSignal.timeout(40_000) });
    if (!response.ok) throw new Error('Could not load ' + name + ' (' + response.status + ')');
    await mkdir(directory, { recursive: true });
    await writeFile(mp3, Buffer.from(await response.arrayBuffer()));
  }
  const result = spawnSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-i',
      fileURLToPath(mp3),
      '-af',
      filter,
      '-ar',
      String(rate),
      '-ac',
      String(channels),
      '-f',
      'f32le',
      '-',
    ],
    { timeout: 45_000, maxBuffer: 64_000_000 },
  );
  if (result.status !== 0) throw result.error ?? new Error(result.stderr.toString());
  const { buffer, byteOffset, byteLength } = result.stdout;
  return { samples: new Float32Array(buffer, byteOffset, byteLength / 4), channels };
}

export function peakDb(source, offset, length) {
  const start = Math.round(offset * rate) * source.channels;
  const end = Math.min(source.samples.length, start + Math.round(length * rate) * source.channels);
  let peak = 0;
  for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(source.samples[i]));
  return 20 * Math.log10(peak);
}

export function createMix(duration) {
  const frames = Math.round(rate * duration);
  const output = new Float32Array(2 * frames);
  function place(source, { at, offset = 0, length, gain, fadeIn = 0, fadeOut = 0, pan = 0 }) {
    const start = Math.round(at * rate);
    const first = Math.round(offset * rate);
    const count = Math.min(Math.round(length * rate), source.samples.length / source.channels - first, frames - start);
    if (!Number.isFinite(gain) || start < 0 || count <= 0) throw new Error('Invalid cue at ' + at);
    const left = decibels(gain) * Math.sqrt(1 - pan);
    const right = decibels(gain) * Math.sqrt(1 + pan);
    for (let i = 0; i < count; i++) {
      const time = i / rate;
      const incoming = fadeIn ? Math.min(1, time / fadeIn) : 1;
      const outgoing = fadeOut ? Math.min(1, (count - i - 1) / (fadeOut * rate)) : 1;
      const envelope = incoming * outgoing;
      const index = (first + i) * source.channels;
      output[2 * (start + i)] += envelope * left * source.samples[index];
      output[2 * (start + i) + 1] += envelope * right * source.samples[index + source.channels - 1];
    }
  }

  async function save(path) {
    const bytes = Buffer.alloc(44 + frames * 4);
    bytes.write('RIFF');
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(2, 22);
    bytes.writeUInt32LE(rate, 24);
    bytes.writeUInt32LE(rate * 4, 28);
    bytes.writeUInt16LE(4, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36);
    bytes.writeUInt32LE(frames * 4, 40);
    let peak = 0;
    for (let i = 0; i < output.length; i++) peak = Math.max(peak, Math.abs(output[i]));
    const protection = Math.min(1, decibels(-2) / Math.max(peak, 1e-12));
    for (let i = 0; i < output.length; i++) bytes.writeInt16LE(Math.round(output[i] * 32767 * protection), 44 + i * 2);
    await writeFile(path, bytes);
  }
  return { place, save };
}
