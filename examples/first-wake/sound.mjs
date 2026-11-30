import { createMix, recording } from '../demo-audio/mix.mjs';
import { cues } from './sound-cues.js';
import { duration } from './timeline.js';

const output = process.argv[2];
if (!output) throw new Error('Pass the output WAV path.');

const filters = {
  'cargo-hull': 'highpass=f=185,lowpass=f=6400',
  harbor: 'highpass=f=145,lowpass=f=6700',
  boardwalk: 'highpass=f=160,lowpass=f=6500',
  engine: 'highpass=f=140,lowpass=f=1200',
  'bow-close': 'highpass=f=175,lowpass=f=6700',
  'bow-distant': 'highpass=f=155,lowpass=f=5900',
  submerged: 'highpass=f=115,lowpass=f=1850',
};
const recordings = new Map(
  await Promise.all(Object.entries(filters).map(async ([name, filter]) => [name, await recording(name, filter)])),
);
const mix = createMix(duration);
const usedThrough = new Map();
for (const [name, cue] of cues) {
  if (cue.offset < (usedThrough.get(name) ?? 0)) throw new Error('Repeated recording section in ' + name);
  usedThrough.set(name, cue.offset + cue.length);
  mix.place(recordings.get(name), cue);
}

await mix.save(output);
