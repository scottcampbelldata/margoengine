import { typeError } from '../../shared/errors.js';
import {
  anchor,
  band,
  bounded,
  clampUnit,
  envelope,
  integer,
  list,
  lowpass,
  mix,
  pitchHz,
  resonator,
  speedCurve,
  TAU,
} from './synthesis-dsp.js';
import type { SoundEvent, SoundMaterial } from './synthesis-types.js';

type Source = (time: number) => number;
type Random = () => number;
type Impact = Extract<SoundEvent, { kind: 'impact' }>;
type Rotor = Extract<SoundEvent, { kind: 'rotor' }>;
type Wind = Extract<SoundEvent, { kind: 'wind' }>;
type Rail = Extract<SoundEvent, { kind: 'rail' }>;
type Note = Extract<SoundEvent, { kind: 'pluck' | 'pad' }>;
type Mode = readonly [hertz: number, decaySeconds: number, gain: number];

const impactMaterials: Record<
  SoundMaterial,
  {
    contact: number;
    cutoffs: readonly [number, number];
    grit: number;
    modes: readonly Mode[];
  }
> = {
  steel: {
    contact: 0.0014,
    cutoffs: [620, 5600],
    grit: 0.33,
    modes: [
      [116, 0.047, 0.35],
      [283, 0.092, 0.23],
      [486, 0.206, 0.24],
      [817, 0.146, 0.14],
      [1361, 0.089, 0.105],
      [2357, 0.054, 0.057],
      [3661, 0.033, 0.031],
    ],
  },
  rubber: {
    contact: 0.012,
    cutoffs: [75, 1150],
    grit: 0.42,
    modes: [
      [82, 0.043, 0.62],
      [153, 0.031, 0.32],
      [302, 0.015, 0.1],
    ],
  },
  wood: {
    contact: 0.0039,
    cutoffs: [230, 3600],
    grit: 0.44,
    modes: [
      [141, 0.052, 0.53],
      [363, 0.066, 0.29],
      [581, 0.028, 0.15],
      [1147, 0.018, 0.1],
    ],
  },
  stone: {
    contact: 0.0031,
    cutoffs: [350, 5000],
    grit: 0.64,
    modes: [
      [95, 0.04, 0.35],
      [244, 0.06, 0.31],
      [620, 0.043, 0.24],
      [1551, 0.029, 0.14],
    ],
  },
};

function modalBank(rate: number, modes: readonly Mode[]): (force: number) => number {
  const bank = modes.map(([hertz, decay, gain]) => ({ ring: resonator(rate, hertz, decay), gain }));
  return (force) => {
    let sample = 0;
    for (const { ring, gain } of bank) sample += gain * ring(force);
    return sample;
  };
}

function impact(event: Impact, rate: number, random: Random): Source {
  if (!Object.hasOwn(impactMaterials, event.material))
    throw typeError('Choose steel, rubber, wood or stone for the impact material', anchor);
  const model = impactMaterials[event.material];
  const strength = bounded(event.strength ?? 0.8, 0, 1, 'impact strength');
  const contact = bounded(event.contact ?? model.contact, 0.0004, 0.05, 'contact pulse seconds');
  const grit = band(rate, ...model.cutoffs);
  const strike = modalBank(rate, model.modes);
  const impulse = Math.PI / 2 / (contact * rate);
  return (time) => {
    const shape = time < contact ? Math.sin((Math.PI * time) / contact) : 0;
    const noise = grit(2 * random() - 1);
    const body = strike(shape * impulse);
    const transient = noise * Math.exp(-time / (contact + 0.007)) * Math.min(1, time * 4000);
    return (body + transient * model.grit) * strength * envelope(time, event.duration, 0.001, 0.05);
  };
}

function rotor(event: Rotor, rate: number, random: Random): Source {
  const blades = integer(event.blades, 2, 128, 'rotor blade count');
  const tone = bounded(event.tone ?? 0.35, 0, 1, 'rotor tone mix');
  const speed = speedCurve(event.motion, event.duration, 120_000);
  const bass = band(rate, 28, 195);
  const duct = band(rate, 105, 1290);
  const hiss = band(rate, 530, 4300);
  const roughness = lowpass(rate, 16);
  let phase = 0;
  return (time) => {
    const rpm = speed(time);
    const shaft = rpm / 60;
    phase = (phase + shaft / rate) % 1;
    const bladeRate = shaft * blades;
    const blade = phase * blades * TAU;
    const white = 2 * random() - 1;
    const drift = roughness(white);
    const air = 0.67 * bass(white) + 0.63 * duct(white) + 0.21 * hiss(white);
    let whistle = 0;
    for (let h = 1; h <= 4; h++) {
      const ratio = clampUnit((rate * 0.46 - h * bladeRate) / (rate * 0.09));
      whistle += (ratio * Math.sin(blade * h + drift * 0.54 * h)) / (h * h);
    }
    const load = Math.min(1, rpm / 2400);
    const shaftSound = Math.sin(2 * TAU * phase) * 0.06 * clampUnit((rate * 0.46 - shaft * 2) / 1000);
    return (
      (air * (1 - 0.42 * tone) + whistle * 0.26 * tone + shaftSound) *
      Math.sqrt(load) *
      envelope(time, event.duration, 0.045, 0.13)
    );
  };
}

function wind(event: Wind, rate: number, random: Random): Source {
  const exposure = bounded(event.exposure ?? 0.7, 0, 1, 'wind exposure');
  const gust = bounded(event.gust ?? 0.44, 0, 1, 'wind gust');
  const speed = speedCurve(event.motion, event.duration, 125);
  const shedding =
    event.edgeDiameter === undefined ? 0 : 0.19 / bounded(event.edgeDiameter, 0.004, 2, 'wind obstacle diameter');
  const rumble = band(rate, 32, 210);
  const gustBody = band(rate, 175, 910);
  const rush = band(rate, 640, mix(2150, 6800, exposure));
  const eddy = band(rate, 0.32, 3.1);
  let from = 0;
  let toward = 0;
  let nextGust = -1;
  let phase = 0;
  let interval = 1;
  return (time) => {
    if (time >= nextGust) {
      from = toward;
      toward = random() * 2 - 1;
      interval = 0.47 + 1.36 * random();
      nextGust = time + interval;
    }
    const blend = clampUnit(1 - (nextGust - time) / interval);
    const variation = mix(from, toward, blend * blend * (3 - 2 * blend));
    const white = random() * 2 - 1;
    const flutter = 1 + gust * (variation * 0.58 + eddy(white) * 3.5);
    const source = 1.52 * rumble(white) + 0.72 * gustBody(white) + (0.08 + 0.22 * exposure) * rush(white);
    const flow = speed(time);
    const velocity = flow / 72;
    const hertz = flow * shedding * (1 + 0.035 * gust * variation);
    phase = (phase + hertz / rate) % 1;
    const tone = Math.sin(TAU * phase) * clampUnit((rate * 0.46 - hertz) / (rate * 0.1));
    const whistle = tone * Math.min(1, velocity * velocity) * (0.043 + 0.083 * exposure);
    return (source * velocity * Math.sqrt(velocity) + whistle) * flutter * envelope(time, event.duration, 0.08, 0.27);
  };
}

function rail(event: Rail, rate: number, random: Random): Source {
  const radius = bounded(event.wheelRadius ?? 0.46, 0.08, 1.4, 'rail wheel radius');
  const spacing = bounded(event.jointSpacing ?? 12.5, 0, 200, 'rail joint separation');
  if (spacing > 0) bounded(spacing, 0.4, 200, 'positive rail joint separation');
  const axles = list(event.axles ?? [0, 2.5, 12.6, 15.1], 1, 32, 'rail axle offsets').map((offset, i, all) =>
    bounded(offset, i === 0 ? 0 : all[i - 1]!, 500, 'ordered axle offset'),
  );
  const squeal = bounded(event.squeal ?? 0, 0, 1, 'rail squeal');
  const speed = speedCurve(event.motion, event.duration, 130);
  const sleeper = band(rate, 44, 248);
  const track = band(rate, 245, 1150);
  const wheels = band(rate, 860, 4100);
  const rattle = modalBank(rate, [
    [91, 0.075, 0.4],
    [176, 0.071, 0.28],
    [434, 0.049, 0.22],
    [942, 0.042, 0.14],
    [1727, 0.031, 0.11],
    [2644, 0.013, 0.042],
  ]);
  const sideMotion = lowpass(rate, 12);
  let distance = 0;
  let squealPhase = 0;
  return (time) => {
    const velocity = speed(time);
    const previous = distance;
    distance += velocity / rate;
    const load = Math.min(1, velocity / 37);
    const white = random() * 2 - 1;
    const wheelPhase = distance / radius;
    const rolling =
      (1 + 0.13 * Math.sin(wheelPhase)) * (1.03 * sleeper(white) + 0.8 * track(white) + 0.27 * wheels(white));
    let hit = 0;
    if (spacing > 0) {
      for (const axle of axles) {
        if (Math.floor((distance - axle) / spacing) > Math.floor((previous - axle) / spacing))
          hit += (0.2 + 0.24 * load) * (0.9 + 0.1 * white);
      }
    }
    squealPhase = (squealPhase + (940 + 8.5 * velocity + sideMotion(white) * 240) / rate) % 1;
    const flange = squeal * (0.105 * Math.sin(TAU * squealPhase) + 0.027 * Math.sin(2 * TAU * squealPhase));
    return ((rolling + flange) * Math.sqrt(load) + rattle(hit)) * envelope(time, event.duration, 0.035, 0.19);
  };
}

function pluck(event: Note, rate: number, hertz: number, velocity: number, tone: number, random: Random): Source {
  // The two-tap loop filter adds half a sample. An all-pass delay tunes the remaining fractional part.
  const period = rate / hertz - 0.5;
  const size = Math.floor(period);
  const fraction = period - size;
  const allpass = (1 - fraction) / (1 + fraction);
  const line = new Float64Array(size);
  const pickup = lowpass(rate, mix(660, 6500, tone));
  const body = band(rate, 185, 2200);
  const pluckPoint = Math.max(1, Math.round(size * 0.21));
  const decay = Math.exp(Math.log(0.001) / (hertz * mix(1.2, 4.4, tone)));
  let cursor = 0;
  let old = 0;
  let oldInput = 0;
  let oldOutput = 0;
  for (let i = 0; i < size; i++) line[i] = pickup(2 * random() - 1);
  const excitation = line.slice();
  for (let i = 0; i < size; i++) line[i] -= 0.64 * excitation[(i + pluckPoint) % size]!;
  return (time) => {
    const sample = line[cursor]!;
    const filtered = (sample + old) * 0.5;
    const delayed = allpass * (filtered - oldOutput) + oldInput;
    old = sample;
    oldInput = filtered;
    oldOutput = delayed;
    line[cursor] = delayed * decay;
    cursor = (cursor + 1) % size;
    return (0.8 * sample + 0.21 * body(sample)) * velocity * envelope(time, event.duration, 0.003, 0.14);
  };
}

function pad(event: Note, rate: number, hertz: number, velocity: number, tone: number, random: Random): Source {
  const harmonics = Array.from({ length: 8 }, (_, i) => ({
    hertz: hertz * (i + 1),
    phase: random() * TAU,
    gain: 1 / (i + 1) ** mix(1.75, 2.8, 1 - tone),
  })).filter((voice) => voice.hertz * 1.005 < rate * 0.44);
  const lfo = 0.42 + 0.23 * random();
  return (time) => {
    let sample = 0;
    for (const voice of harmonics) {
      const phase = TAU * time * voice.hertz;
      sample +=
        voice.gain *
        (0.57 * Math.sin(phase + voice.phase) +
          0.22 * Math.sin(phase * 1.0036 - voice.phase) +
          0.21 * Math.sin(phase * 0.9962 + 0.4));
    }
    return sample * (0.22 + 0.027 * Math.sin(TAU * lfo * time)) * velocity * envelope(time, event.duration, 0.33, 0.43);
  };
}

function note(event: Note, rate: number, random: Random): Source {
  const hertz = pitchHz(event.note);
  const velocity = bounded(event.velocity ?? 0.7, 0, 1, 'note velocity');
  const tone = bounded(event.tone ?? 0.45, 0, 1, 'note brightness');
  return event.kind === 'pad'
    ? pad(event, rate, hertz, velocity, tone, random)
    : pluck(event, rate, hertz, velocity, tone, random);
}

export function sourceFor(event: SoundEvent, rate: number, random: Random): Source {
  switch (event.kind) {
    case 'impact':
      return impact(event, rate, random);
    case 'rotor':
      return rotor(event, rate, random);
    case 'rail':
      return rail(event, rate, random);
    case 'wind':
      return wind(event, rate, random);
    case 'pluck':
    case 'pad':
      return note(event, rate, random);
    default:
      throw typeError('Choose a supported synthesis event kind', anchor);
  }
}
