import { typeError } from '../../shared/errors.js';
import {
  anchor,
  band,
  bounded,
  clampUnit,
  envelope,
  integer,
  levelCurve,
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
type Motor = Extract<SoundEvent, { kind: 'motor' }>;
type Water = Extract<SoundEvent, { kind: 'water' }>;
type Bird = Extract<SoundEvent, { kind: 'bird' }>;
type Step = Extract<SoundEvent, { kind: 'step' }>;
type Creak = Extract<SoundEvent, { kind: 'creak' }>;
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
  // A window pane or a cup: stiff, light, high and short.
  glass: {
    contact: 0.0006,
    cutoffs: [1500, 9000],
    grit: 0.22,
    modes: [
      [1180, 0.06, 0.3],
      [2650, 0.05, 0.25],
      [3910, 0.035, 0.2],
      [5630, 0.021, 0.12],
    ],
  },
  // A cast bronze bell's named partials (hum, prime, tierce, quint, nominal and two above) at the ratios
  // 0.5 : 1 : 1.2 : 1.5 : 2 : 2.61 : 3.36 of a 440 Hz prime, the lower ones ringing longest.
  bell: {
    contact: 0.002,
    cutoffs: [400, 5200],
    grit: 0.05,
    modes: [
      [220, 4.5, 0.3],
      [440, 3, 0.25],
      [528, 2.2, 0.22],
      [660, 1.8, 0.1],
      [880, 1.6, 0.25],
      [1148, 0.9, 0.1],
      [1478, 0.6, 0.06],
    ],
  },
  // A riveted sheet-iron cowbell: a few strong inharmonic plate modes, damped by the seam and the strap.
  cowbell: {
    contact: 0.0012,
    cutoffs: [500, 6000],
    grit: 0.15,
    modes: [
      [545, 0.28, 0.45],
      [810, 0.2, 0.32],
      [1330, 0.15, 0.2],
      [1720, 0.11, 0.12],
      [2610, 0.07, 0.06],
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
    throw typeError('Choose steel, rubber, wood, stone, glass, bell or cowbell for the impact material', anchor);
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
  const squeal = levelCurve(event.squeal ?? 0, event.duration, 'rail squeal');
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
    const flange = squeal(time) * (0.105 * Math.sin(TAU * squealPhase) + 0.027 * Math.sin(2 * TAU * squealPhase));
    return ((rolling + flange) * Math.sqrt(load) + rattle(hit)) * envelope(time, event.duration, 0.035, 0.19);
  };
}

// Traction motor and its gear: the mesh whine at shaft rate x teeth with two harmonics, amplitude-modulated once a
// revolution by the gear's run-out (sidebands at the shaft rate), the cooling fan's broadband air rising with speed and,
// on an AC commutator motor, the magnetic hum at twice the supply frequency. After J. D. Smith, "Gear Noise and
// Vibration" (2nd ed., 2003), on transmission error and mesh-frequency sidebands, and D. J. Thompson, "Railway Noise
// and Vibration" (2009), chapter 10, on traction motor and fan noise.
function motor(event: Motor, rate: number, random: Random): Source {
  const teeth = integer(event.teeth ?? 17, 6, 120, 'gear teeth');
  const load = bounded(event.load ?? 0.6, 0, 1, 'motor load');
  const supply = bounded(event.supply ?? 0, 0, 400, 'motor supply frequency');
  const speed = speedCurve(event.motion, event.duration, 20_000);
  const fan = band(rate, 260, 2800);
  const drift = lowpass(rate, 6);
  let shaft = 0;
  let mesh = 0;
  let mains = 0;
  return (time) => {
    const turns = speed(time) / 60;
    shaft = (shaft + turns / rate) % 1;
    mesh = (mesh + (turns * teeth) / rate) % 1;
    mains = (mains + (2 * supply) / rate) % 1;
    const white = 2 * random() - 1;
    const wobble = drift(white) * 4;
    const meshHz = turns * teeth;
    let whine = 0;
    for (let h = 1; h <= 3; h++) {
      const fade = clampUnit((rate * 0.45 - h * meshHz) / (rate * 0.05));
      whine += (fade * Math.sin(TAU * h * mesh + wobble * h)) / (h * h);
    }
    whine *= 1 + 0.3 * Math.sin(TAU * shaft);
    const spin = Math.min(1, turns / 25);
    const hum = supply > 0 ? (Math.sin(TAU * mains) + 0.35 * Math.sin(2 * TAU * mains)) * load * 0.45 : 0;
    const air = fan(white) * 0.9 * spin * Math.sqrt(spin);
    return (
      (0.34 * whine * Math.sqrt(load * spin) + air + hum * Math.min(1, spin * 4)) *
      envelope(time, event.duration, 0.04, 0.15)
    );
  };
}

// Running water as a population of entrained bubbles, each a damped sinusoid at the Minnaert frequency (about 3 / r Hz
// for radius r in metres), with the damping d = 0.043 f + 0.0014 f^1.5 and the rising pitch f (1 + 0.1 d t) of
// K. van den Doel, "Physically Based Models for Liquid Sounds", ACM Transactions on Applied Perception 2(4), 2005.
// Radii are drawn log-uniformly, louder for larger bubbles; the moving surface adds a broadband wash.
function water(event: Water, rate: number, random: Random): Source {
  const perSecond = bounded(event.rate ?? 80, 0, 4000, 'bubble rate');
  const [small, large] = list(event.radius ?? [0.0015, 0.008], 2, 2, 'bubble radius bounds') as [number, number];
  bounded(small, 0.0002, 0.05, 'smallest bubble radius');
  bounded(large, small, 0.05, 'largest bubble radius');
  const flow = bounded(event.flow ?? 0.5, 0, 1, 'water flow');
  const wash = band(rate, 280, 5200);
  const swell = band(rate, 0.15, 1.6);
  const live: { phase: number; hertz: number; damping: number; gain: number; age: number }[] = [];
  const chance = perSecond / rate;
  return (time) => {
    if (live.length < 400 && random() < chance) {
      const radius = small * (large / small) ** random();
      const hertz = 3 / radius;
      if (hertz < rate * 0.4)
        live.push({
          phase: 0,
          hertz,
          damping: 0.043 * hertz + 0.0014 * hertz ** 1.5,
          gain: 0.35 * (radius / large) ** 1.2 * (0.5 + random()),
          age: 0,
        });
    }
    let sample = 0;
    for (let i = live.length - 1; i >= 0; i--) {
      const b = live[i]!;
      const decay = Math.exp(-b.damping * b.age);
      if (decay < 0.001) {
        live[i] = live[live.length - 1]!;
        live.pop();
        continue;
      }
      b.phase += (TAU * b.hertz * (1 + 0.1 * b.damping * b.age)) / rate;
      b.age += 1 / rate;
      sample += b.gain * decay * Math.sin(b.phase);
    }
    const white = 2 * random() - 1;
    return (sample + flow * 0.5 * wash(white) * (1 + 6 * swell(white))) * envelope(time, event.duration, 0.2, 0.4);
  };
}

// A songbird's phrases: tonal syllables from the syrinx, each a frequency sweep (a down-slur, an up-slur or a short
// trill, chosen per phrase) with a smooth amplitude envelope and a weak second harmonic, after N. H. Fletcher,
// "Bird song - a quantitative acoustic model", Journal of Theoretical Biology 135, 1988, and T. Smyth and J. O. Smith,
// "The sounds of the avian syrinx - are they really flute-like?", DAFx 2002. Phrases repeat after 1.5 to 5 s pauses.
function bird(event: Bird, rate: number, random: Random): Source {
  const pitch = bounded(event.pitch ?? 4200, 800, 9000, 'bird pitch');
  const pace = bounded(event.rate ?? 7, 1, 30, 'bird syllable rate');
  const notes = integer(event.notes ?? 6, 1, 40, 'bird syllables per phrase');
  const syllables: { at: number; length: number; from: number; to: number; gain: number }[] = [];
  for (let at = 0.05; at < event.duration; ) {
    const shape = random();
    const centre = pitch * (0.85 + 0.3 * random());
    for (let k = 0; k < notes && at < event.duration; k++) {
      const length = (0.62 + 0.2 * random()) / pace;
      const [from, to] =
        shape < 0.45 ? [1.25, 0.8] : shape < 0.8 ? [0.85, 1.2] : k % 2 ? [1.08, 0.95] : [0.95, 1.08];
      syllables.push({ at, length, from: centre * from, to: centre * to, gain: 0.7 + 0.3 * random() });
      at += 1 / pace;
    }
    at += 1.5 + 3.5 * random();
  }
  let index = 0;
  let phase = 0;
  return (time) => {
    while (index < syllables.length && syllables[index]!.at + syllables[index]!.length < time) index++;
    const s = syllables[index];
    if (!s || time < s.at) return 0;
    const u = (time - s.at) / s.length;
    const hertz = Math.min(rate * 0.4, mix(s.from, s.to, u));
    phase = (phase + hertz / rate) % 1;
    const shape = Math.sin(Math.PI * u) ** 2;
    return (
      (Math.sin(TAU * phase) + 0.15 * Math.sin(2 * TAU * phase)) *
      shape *
      s.gain *
      0.3 *
      envelope(time, event.duration, 0.002, 0.02)
    );
  };
}

// A footfall: heel, then toe 45 to 70 ms later. Hard surfaces ring a short modal body; gravel and snow crunch with many
// grain contacts, after the stochastic particle model of P. R. Cook, "Physically Informed Sonic Modeling (PhISM)",
// Computer Music Journal 21(3), 1997, and its walking model in P. R. Cook, "Modeling Bill's Gait", AES 22nd
// International Conference, 2002: grain collisions at a rate set by the system's decaying energy, through resonances
// tuned afresh each step.
const stepBodies: Record<'wood' | 'stone' | 'metal', readonly Mode[]> = {
  wood: [
    [118, 0.035, 0.6],
    [262, 0.028, 0.3],
    [540, 0.016, 0.15],
  ],
  stone: [
    [180, 0.012, 0.4],
    [455, 0.01, 0.3],
    [1210, 0.006, 0.2],
  ],
  metal: [
    [310, 0.09, 0.3],
    [745, 0.07, 0.25],
    [1630, 0.05, 0.16],
    [2890, 0.03, 0.08],
  ],
};

function step(event: Step, rate: number, random: Random): Source {
  const { surface } = event;
  const strength = bounded(event.strength ?? 0.7, 0, 1, 'step strength');
  const toe = 0.045 + 0.025 * random();
  const thud = lowpass(rate, 140);
  if (surface === 'gravel' || surface === 'snow') {
    const snow = surface === 'snow';
    const grains = [0, 1, 2].map(() =>
      resonator(rate, Math.min(rate * 0.4, (snow ? 700 : 1500) + (snow ? 1600 : 4200) * random()), snow ? 0.002 : 0.004),
    );
    const hiss = band(rate, snow ? 500 : 1200, Math.min(rate * 0.45, snow ? 3500 : 7500));
    const tau = snow ? 0.06 : 0.035;
    const density = snow ? 4000 : 2500;
    return (time) => {
      const white = 2 * random() - 1;
      const energy = Math.exp(-time / tau) + (time >= toe ? 0.7 * Math.exp(-(time - toe) / tau) : 0);
      const hit = random() < (energy * density) / rate ? 2 * random() - 1 : 0;
      let crunch = 0;
      for (const ring of grains) crunch += ring(hit);
      const body = thud(white) * Math.exp(-time / 0.02) * 2.4;
      return (
        (crunch * 0.5 + hiss(white) * energy * 0.35 + body) * strength * envelope(time, event.duration, 0.0005, 0.03)
      );
    };
  }
  if (!Object.hasOwn(stepBodies, surface))
    throw typeError('Choose gravel, snow, wood, stone or metal for the step surface', anchor);
  const body = modalBank(rate, stepBodies[surface]);
  const scuff = band(rate, 600, 4200);
  return (time) => {
    const white = 2 * random() - 1;
    const force =
      (time < 0.006 ? Math.sin((Math.PI * time) / 0.006) : 0) +
      (time >= toe && time < toe + 0.004 ? 0.6 * Math.sin((Math.PI * (time - toe)) / 0.004) : 0);
    const noise = scuff(white) * (Math.exp(-time / 0.012) + (time > toe ? 0.6 * Math.exp(-(time - toe) / 0.01) : 0));
    return (
      (body((force * 9600) / rate) + 0.25 * noise + thud(white) * Math.exp(-time / 0.015) * 1.6) *
      strength *
      envelope(time, event.duration, 0.0005, 0.03)
    );
  };
}

// A creak: stick-slip friction (A. Akay, "Acoustics of friction", JASA 111(4), 2002) as a pulse train whose rate
// wanders as the load shifts, ringing a timber body; it swells and fades over the event.
function creak(event: Creak, rate: number, random: Random): Source {
  const pulses = bounded(event.rate ?? 45, 5, 400, 'creak rate');
  const strength = bounded(event.strength ?? 0.6, 0, 1, 'creak strength');
  const timber = modalBank(rate, [
    [285, 0.03, 0.4],
    [612, 0.025, 0.3],
    [1150, 0.018, 0.2],
    [1930, 0.012, 0.12],
  ]);
  const wander = lowpass(rate, 3);
  let phase = 0;
  return (time) => {
    const white = 2 * random() - 1;
    const hertz = Math.max(1, pulses * (1 + 18 * wander(white)));
    const before = phase;
    phase = (phase + hertz / rate) % 1;
    const slip = phase < before ? 1 + 0.3 * white : 0;
    const swell = Math.sin(Math.PI * clampUnit(time / event.duration));
    return timber(slip) * 0.5 * swell * strength;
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
    case 'motor':
      return motor(event, rate, random);
    case 'water':
      return water(event, rate, random);
    case 'bird':
      return bird(event, rate, random);
    case 'step':
      return step(event, rate, random);
    case 'creak':
      return creak(event, rate, random);
    default:
      throw typeError('Choose a supported synthesis event kind', anchor);
  }
}
