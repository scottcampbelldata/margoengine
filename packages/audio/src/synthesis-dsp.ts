import { rangeError, typeError } from '../../shared/errors.js';
import type { SoundLevel, SoundSpeed } from './synthesis-types.js';

export const TAU = 2 * Math.PI;
export const FRAME_LIMIT = 50_000_000;
export const anchor = 'audio-synthesis';
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const clampUnit = (x: number) => Math.min(1, Math.max(0, x));

export function bounded(value: number, min: number, max: number, name: string): number {
  if (!(typeof value === 'number' && value >= min && value <= max))
    throw rangeError(`Set ${name} between ${min} and ${max}`, anchor);
  return value;
}

export function integer(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value)) throw rangeError(`Set ${name} to an integer`, anchor);
  return bounded(value, min, max, name);
}

export function list<T>(items: readonly T[], min: number, max: number, name: string): readonly T[] {
  if (!Array.isArray(items) || items.length < min || items.length > max)
    throw typeError(`Provide between ${min} and ${max} ${name}`, anchor);
  return items;
}

export function object(value: unknown, name: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw typeError(`Provide a ${name} object`, anchor);
}

export function lowpass(rate: number, frequency: number): (sample: number) => number {
  const ratio = -Math.expm1((-TAU * frequency) / rate);
  let previous = 0;
  return (sample) => (previous += ratio * (sample - previous));
}

/** Difference of two one-pole responses, with identical excitation and no independent phase reset. */
export function band(rate: number, low: number, high: number): (sample: number) => number {
  const below = lowpass(rate, low);
  const above = lowpass(rate, high);
  return (sample) => above(sample) - below(sample);
}

export function envelope(time: number, end: number, attack: number, release: number): number {
  const value = Math.min(clampUnit(time / attack), clampUnit((end - time) / release));
  return value * value * (3 - 2 * value);
}

/**
 * A curve over an event, linear between points and held after the last. Points may lie past the event's end (a curve
 * made for a longer event that a cut shortened): the event plays the curve up to its own end, following the segment
 * that crosses it, and never reads further.
 */
export function speedCurve(points: readonly SoundSpeed[], max: number): (time: number) => number {
  let previous = -1;
  const curve = list(points, 1, 4096, 'speed points').map((point, index) => {
    object(point, 'speed point');
    const at = point.at;
    if (!(typeof at === 'number' && at >= 0 && at < Infinity))
      throw rangeError('Set each speed point time to a finite number of seconds, 0 or more', anchor);
    if (at <= previous || (index === 0 && at !== 0))
      throw rangeError('Start the speed curve at zero and place each next point later', anchor);
    previous = at;
    return { at, speed: bounded(point.speed, 0, max, 'source speed') };
  });
  let index = 0;
  return (time) => {
    while (index + 1 < curve.length && curve[index + 1]!.at <= time) index++;
    const start = curve[index]!;
    const end = curve[index + 1];
    return end ? mix(start.speed, end.speed, (time - start.at) / (end.at - start.at)) : start.speed;
  };
}

/** A constant in [0, 1], or a level curve over the event (linear between points, held after the last). */
export function levelCurve(value: number | readonly SoundLevel[], name: string): (time: number) => number {
  if (typeof value === 'number') {
    const level = bounded(value, 0, 1, name);
    return () => level;
  }
  const curve = speedCurve(
    list(value, 1, 4096, `${name} points`).map((point) => {
      object(point, `${name} point`);
      return { at: point.at, speed: bounded(point.level, 0, 1, name) };
    }),
    1,
  );
  return curve;
}

/** Efficient decaying sinusoid with instantaneous excitation. */
export function resonator(rate: number, frequency: number, decay: number): (input: number) => number {
  const radius = Math.exp(-1 / (decay * rate));
  const angle = (TAU * frequency) / rate;
  const stepReal = Math.cos(angle) * radius;
  const stepImag = Math.sin(angle) * radius;
  let real = 0;
  let imag = 0;
  return (input) => {
    real += input;
    const nextReal = real * stepReal - imag * stepImag;
    imag = imag * stepReal + real * stepImag;
    real = nextReal;
    return imag;
  };
}

export function pitchHz(note: number): number {
  return 440 * 2 ** ((integer(note, 24, 96, 'MIDI note') - 69) / 12);
}
