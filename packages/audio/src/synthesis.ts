import { createRandom } from '@margoengine/math/mathutils';
import { rangeError, typeError } from '../../shared/errors.js';
import { anchor, bounded, FRAME_LIMIT, integer, list, object } from './synthesis-dsp.js';
import type { RenderedSound, SoundProgram, SoundRenderOptions } from './synthesis-types.js';
import { sourceFor } from './synthesis-voices.js';

export { composeSoundtrack } from './synthesis-compose.js';
export type { SoundtrackCue, SoundtrackOptions } from './synthesis-compose.js';
export type {
  RenderedSound,
  SoundEvent,
  SoundLevel,
  SoundMaterial,
  SoundProgram,
  SoundRenderOptions,
  SoundSpeed,
  SoundSurface,
  SoundTrack,
} from './synthesis-types.js';

type Stereo = [Float32Array, Float32Array];
const emptyStereo = (length: number): Stereo => [new Float32Array(length), new Float32Array(length)];

function trackSeed(seed: number, key: string): number {
  for (let i = 0; i < key.length; i++) seed = Math.imul(seed ^ key.charCodeAt(i), 16777619);
  return seed;
}

/**
 * Render a sample-accurate sound program in Node, a browser or a Worker. External audio is never loaded.
 * Leave headroom in the track gains or master the returned stereo mix before encoding.
 * @example
 * const sound = renderSound({
 *   duration: 2,
 *   tracks: [{id: 'bench', events: [{kind: 'impact', at: 0.12, duration: 1.7, material: 'steel'}]}],
 * });
 */
export function renderSound(program: SoundProgram, options: SoundRenderOptions = {}): RenderedSound {
  object(program, 'sound program');
  object(options, 'sound render options');
  const { signal, stems = false } = options;
  if (typeof stems !== 'boolean') throw typeError('Set stems to true or false', anchor);
  signal?.throwIfAborted();
  const sampleRate = integer(program.sampleRate ?? 48000, 16000, 96000, 'sample rate');
  const duration = bounded(program.duration, 1 / sampleRate, 1800, 'program duration');
  const seed = integer(program.seed ?? 1, 0, 0xffffffff, 'seed');
  const length = Math.round(duration * sampleRate);
  if (length > FRAME_LIMIT) throw rangeError('Render at most 50 million frames in one program', anchor);
  const tracks = list(program.tracks, 1, 48, 'sound tracks');
  if (stems && length * (tracks.length + 1) > 96_000_000)
    throw rangeError('Export stems in sections to fit 96 million stereo frames', anchor);

  const channels = emptyStereo(length);
  const stemOutput: Record<string, Stereo> = Object.create(null);
  const scratch = stems ? undefined : emptyStereo(length);
  const names = new Set<string>();
  let voiceSamples = 0;
  for (const track of tracks) {
    signal?.throwIfAborted();
    object(track, 'sound track');
    const { id } = track;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || names.has(id))
      throw typeError('Give each sound track a unique ID of 1 to 64 letters, digits, dashes or underscores', anchor);
    names.add(id);
    const gain = bounded(track.gain ?? 1, 0, 2, 'track gain');
    const pan = bounded(track.pan ?? 0, -1, 1, 'track pan');
    const random = createRandom(trackSeed(seed, id));
    const target = scratch ?? emptyStereo(length);
    for (const event of list(track.events, 0, 8192, 'events per track')) {
      object(event, 'sound event');
      const at = bounded(event.at, 0, duration, 'event start');
      const seconds = bounded(event.duration, 1 / sampleRate, 1800, 'event duration');
      const start = Math.round(at * sampleRate);
      const frames = Math.min(length - start, Math.round(seconds * sampleRate));
      voiceSamples += frames;
      if (voiceSamples > 600_000_000)
        throw rangeError('Render at most 600 million active voice samples in one program', anchor);
      const balance = Math.max(-1, Math.min(1, pan + bounded(event.pan ?? 0, -1, 1, 'event pan')));
      const level = gain * bounded(event.gain ?? 1, 0, 2, 'event gain');
      const left = level * Math.sqrt((1 - balance) * 0.5);
      const right = level * Math.sqrt((1 + balance) * 0.5);
      const eventSeed = Math.floor(random() * 0x100000000);
      const source = sourceFor(event, sampleRate, createRandom(eventSeed));
      if (level === 0) continue;
      for (let i = 0; i < frames; i++) {
        if ((i & 16383) === 0) signal?.throwIfAborted();
        const sample = source(i / sampleRate);
        target[0][start + i]! += sample * left;
        target[1][start + i]! += sample * right;
      }
    }
    for (let i = 0; i < length; i++) {
      if ((i & 16383) === 0) signal?.throwIfAborted();
      channels[0][i]! += target[0][i]!;
      channels[1][i]! += target[1][i]!;
    }
    if (stems) stemOutput[id] = target;
    else {
      target[0].fill(0);
      target[1].fill(0);
    }
  }
  return stems ? { sampleRate, channels, stems: stemOutput } : { sampleRate, channels };
}
