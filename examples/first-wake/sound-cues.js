// First Wake's sound cues: which recording (../demo-audio/sources.json) plays where in the film, read by ./sound.mjs.
import { duration, retime, underwaterPass } from './timeline.js';

/** Each recording's length, s, as ../demo-audio caches it (Freesound's high-quality previews, measured by ffprobe). */
export const recordingSeconds = Object.freeze({
  'cargo-hull': 36,
  harbor: 60.145958,
  boardwalk: 110.270667,
  engine: 19.24,
  'bow-close': 78.712875,
  'bow-distant': 47.484708,
  submerged: 44.549125,
});

const { start, end } = underwaterPass;
const bed = retime(4.05);

// Authored on the scripted departure's film and re-timed to the physics ship's (`retime`); spot cues keep their lengths.
// Keep each recording moving forwards. Changing position on the boat changes the recording and distance.
export const cues = [
  // The cold open's hull water runs into the dock shot as authored, the open now 6.4 s long; it starts 1.05 s earlier in
  // the recording so it stays clear of this recording's next cue at 8.15 s.
  ['cargo-hull', { at: 0, offset: 1.25, length: retime(4.39), gain: -8.5, fadeIn: 0.18, fadeOut: 0.45, pan: 0.14 }],
  // The harbour bed runs from the dock to the underwater pass. The re-timed film needs 92 s of it, and the harbour
  // recording has 60 s, so the boardwalk recording's unused tail (from 26.5 s) takes over at the same loudness. Its
  // filtered mean is -42.4 dB against the harbour's -44.9 dB, so it plays 2.5 dB under the harbour's 5.5 dB.
  ['harbor', { at: bed, offset: 0, length: 60, gain: 5.5, fadeIn: 0.38, fadeOut: 2 }],
  ['boardwalk', { at: retime(4.05), offset: 11.3, length: 15.16, gain: 7.5, fadeIn: 0.52, fadeOut: 1.1, pan: -0.16 }],
  ['boardwalk', { at: bed + 58, offset: 26.5, length: start + 0.12 - (bed + 58), gain: 3, fadeIn: 2, fadeOut: 0.26 }],
  ['engine', { at: retime(5.5), offset: 2.8, length: 12.8, gain: -16, fadeIn: 1.4, fadeOut: 3.75, pan: 0.12 }],
  ['bow-close', { at: retime(18.57), offset: 46.75, length: 16.69, gain: 2.3, fadeIn: 0.9, fadeOut: 1.2 }],
  ['cargo-hull', { at: retime(27.32), offset: 8.15, length: 7.95, gain: -12, fadeIn: 0.62, fadeOut: 1.35, pan: 0.2 }],
  ['bow-distant', { at: retime(34.9), offset: 1.25, length: 8.94, gain: 9, fadeIn: 0.7, fadeOut: 0.85 }],
  [
    'cargo-hull',
    { at: retime(43.2), offset: 17.82, length: 7.92, gain: -11.5, fadeIn: 0.65, fadeOut: 0.7, pan: -0.23 },
  ],
  ['submerged', { at: start - 0.12, offset: 25.3, length: end - start + 0.32, gain: 14, fadeIn: 0.55, fadeOut: 0.24 }],
  [
    'bow-distant',
    { at: end - 0.14, offset: 12.4, length: duration - end + 0.14, gain: 10.8, fadeIn: 0.35, fadeOut: 5.4 },
  ],
  ['bow-close', { at: retime(75.2), offset: 69.1, length: 7.62, gain: 3.3, fadeIn: 0.8, fadeOut: 1.1, pan: 0.16 }],
];
