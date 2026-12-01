import { createRandom } from '@margoengine/math/mathutils';
import { rangeError, typeError } from '../../shared/errors.js';
import { anchor, bounded, integer, list, object } from './synthesis-dsp.js';
import type { SoundEvent, SoundTrack } from './synthesis-types.js';

export interface SoundtrackCue {
  /** Seconds from the start of the soundtrack. */
  readonly at: number;
  /** Add a soft accent, leave room for an effect, or resolve the theme. */
  readonly kind: 'accent' | 'space' | 'resolve';
}

export interface SoundtrackOptions {
  readonly duration: number;
  /** Fixed tempo from 52 to 184 beats per minute. Default depends on mood. */
  readonly bpm?: number;
  /** MIDI note number from 36 to 56 for the tonic bass. Default 45 (A2). */
  readonly tonic?: number;
  /** Unsigned 32-bit random seed. Default 1. */
  readonly seed?: number;
  /** Minor, major or suspended arrangements with different pulse and harmony. Default 'tension'. */
  readonly mood?: 'tension' | 'warm' | 'motion';
  readonly cues?: readonly SoundtrackCue[];
}

type Cue = SoundtrackCue & { at: number };

function addNote(
  events: SoundEvent[],
  duration: number,
  kind: 'pluck' | 'pad',
  note: number,
  at: number,
  length: number,
  velocity: number,
  tone: number,
  pan = 0,
): void {
  const available = Math.min(length, duration - at);
  if (at >= 0 && available >= 0.018) events.push({ kind, note, at, duration: available, velocity, tone, pan });
}

/** Write a seeded, four-beat original accompaniment. All note events can be edited before rendering. */
export function composeSoundtrack(options: SoundtrackOptions): SoundTrack[] {
  object(options, 'soundtrack options');
  const duration = bounded(options.duration, 0.2, 1800, 'soundtrack duration');
  const tonic = integer(options.tonic ?? 45, 36, 56, 'soundtrack tonic');
  const mood = options.mood ?? 'tension';
  const looks = {
    tension: { bpm: 94, steps: [0, 3, 7, 10], stride: [0, 8, 5, 7], rhythm: [0, 1.5, 2.75, 3.5], tone: 0.38 },
    warm: { bpm: 87, steps: [0, 4, 7, 11], stride: [0, 5, 9, 7], rhythm: [0, 1.75, 3], tone: 0.32 },
    motion: { bpm: 123, steps: [0, 5, 7, 12], stride: [0, 0, 5, 7], rhythm: [0, 0.75, 1.5, 2.5, 3.25], tone: 0.62 },
  };
  if (!Object.hasOwn(looks, mood)) throw typeError('Choose tension, warm or motion for the soundtrack mood', anchor);
  const style = looks[mood];
  const beat = 60 / bounded(options.bpm ?? style.bpm, 52, 184, 'tempo');
  const random = createRandom(integer(options.seed ?? 1, 0, 0xffffffff, 'soundtrack seed'));
  const marks = list(options.cues ?? [], 0, 512, 'soundtrack cues').map((cue): Cue => {
    object(cue, 'soundtrack cue');
    if (!['accent', 'space', 'resolve'].includes(cue.kind))
      throw typeError('Choose accent, space or resolve for the soundtrack cue', anchor);
    return { at: bounded(cue.at, 0, duration, 'cue time'), kind: cue.kind };
  });
  const lead: SoundEvent[] = [];
  const bass: SoundEvent[] = [];
  const bed: SoundEvent[] = [];
  const percussion: SoundEvent[] = [];
  const shape = style.rhythm.map((_, i) => (i === 0 ? 0 : 1 + Math.floor(random() * 3)));

  function space(time: number): boolean {
    return marks.some((cue) => cue.kind === 'space' && Math.abs(cue.at - time) < 0.38);
  }
  for (let bar = 0; bar * beat * 4 < duration; bar++) {
    const at = bar * beat * 4;
    const variation = bar % 4;
    const root = tonic + style.stride[variation]!;
    const chord = style.steps.map((pitch, i) => (i === 1 && variation === 3 ? 2 : pitch));
    for (const [i, voicing] of [chord[0]!, chord[2]!, chord[3]!].entries())
      addNote(bed, duration, 'pad', root + 12 + voicing, at + 0.04 * i, beat * 4.13, 0.38, style.tone, (i - 1) * 0.36);
    addNote(bass, duration, 'pluck', root - (root > 50 ? 12 : 0), at + 0.018, beat * 2.21, 0.67, 0.28);
    if (variation !== 0 && !space(at + beat * 2.5))
      addNote(bass, duration, 'pluck', root - 5, at + beat * 2.5, beat * 1.32, 0.43, 0.24);
    for (const [i, step] of style.rhythm.entries()) {
      const time = at + step * beat + (0.004 + 0.012 * random()) * (i > 0 ? 1 : 0);
      if (space(time)) continue;
      const degree = (shape[i]! + (variation === 2 && i > 1 ? 1 : 0)) % 4;
      const note = root + 12 + chord[degree]! + (variation === 2 && i === 0 ? 12 : 0);
      const velocity = (i === 0 ? 0.68 : 0.42) + 0.11 * random();
      addNote(
        lead,
        duration,
        'pluck',
        note,
        time,
        Math.min(1.4, beat * (i ? 1.7 : 2.3)),
        velocity,
        style.tone,
        (i % 2 ? 0.45 : -0.34) * (variation === 2 ? 1 : 0.7),
      );
    }
    for (const step of mood === 'motion' ? [0, 1.5, 2, 3.5] : [0.5, 2.5]) {
      const time = at + step * beat + 0.012;
      if (time > duration - 0.1 || space(time)) continue;
      percussion.push({
        kind: 'impact',
        material: step === 0 ? 'rubber' : 'wood',
        at: time,
        duration: Math.min(0.24, duration - time),
        strength: 0.18 + 0.16 * random(),
        pan: step < 2 ? 0.03 : -0.15,
      });
    }
  }
  for (const cue of marks) {
    if (cue.kind === 'accent') {
      addNote(lead, duration, 'pluck', tonic + 24 + style.steps[2]!, cue.at, 0.88, 0.68, style.tone, 0.17);
    } else if (cue.kind === 'resolve') {
      for (const [i, step] of style.steps.slice(0, 3).entries())
        addNote(
          lead,
          duration,
          'pluck',
          tonic + 24 + step,
          cue.at + i * 0.037,
          1.9,
          0.58 - i * 0.085,
          0.35,
          (i - 1) * 0.32,
        );
    }
  }
  if (lead.length > 8192 || percussion.length > 8192)
    throw rangeError('Compose a shorter soundtrack at this tempo', anchor);
  return [
    { id: 'music-lead', gain: 0.56, events: lead },
    { id: 'music-bass', gain: 0.58, events: bass },
    { id: 'music-bed', gain: 0.58, events: bed },
    { id: 'music-percussion', gain: 0.48, events: percussion },
  ];
}
