// Last Train's sound, built from the film's own timeline (last-train-sound-timeline.mjs) so a re-cut re-mixes: every
// source is Margo's original synthesis (@margoengine/audio/synthesis) driven by the train's speed, the track's joints,
// curves and structures, the walker's footsteps and the doors; the tunnel's reverb is Margo's room response
// (@margoengine/mixer/reflections) through convolvePCM; the voice is laid at the edit's times and the beds duck under it
// (duckGain); the master meets YouTube's -14 LUFS with a true peak under -1 dBTP (mixer/loudness, limitPCM).
// No recording is used, so nothing goes in audio-sources.json.
//
// Usage: node examples/showcase-films/last-train-sound.mjs --edit=<edit.json> --narration=<folder> --out=<folder>
//   [--from=0 --to=<s>] [--assets=<asset library>, default MARGO_ASSET_LIBRARY as vite.config.mjs reads it] [--seed=1]
// Writes <out>/mix.wav, <out>/stems/{narration,train,ambience,effects,music}.wav and <out>/cue-log.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resample } from '@margoengine/audio/resample';
import { composeSoundtrack, renderSound } from '@margoengine/audio/synthesis';
import { decodeWav, encodeWav } from '@margoengine/audio/wav';
import { measureLoudness } from '@margoengine/mixer/loudness';
import { compressPCM, convolvePCM, duckGain, limitPCM } from '@margoengine/mixer/pcm';
import { roomImpulseResponse } from '@margoengine/mixer/reflections';
import { assetLibraryRoot } from '../../vite.config.mjs';
import * as T from './last-train-sound-timeline.mjs';

const RATE = 48000, PAD = 0.25, CONTROL = 20;
const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const editPath = arg('edit'), narrationDir = arg('narration'), outDir = arg('out');
if (!editPath || !narrationDir || !outDir) throw new RangeError('Pass --edit, --narration and --out');
const library = arg('assets', assetLibraryRoot());
const seed = Number(arg('seed', '1'));
const edit = JSON.parse(readFileSync(editPath, 'utf8'));
const from = Number(arg('from', '0')), to = Math.min(edit.seconds, Number(arg('to', String(edit.seconds))));

const source = readFileSync(new URL('./last-train.js', import.meta.url), 'utf8');
const film = { cuts: T.filmLiteral(source, 'CUTS'), library: T.filmLiteral(source, 'SHOT_LIBRARY'), cards: T.filmLiteral(source, 'CUT_CARDS') };
const json = (path) => JSON.parse(readFileSync(join(library, path), 'utf8'));
const track = T.trackInfo(json('alpine-railway/valley/valley-film/track-centreline.json'));
const train = T.vehicles(json('showcase-films/last-tram-2/train/train-film/consist.json'));
const times = T.timetable(track);
const walks = T.walks(train);
const ctx = { track, times, train, w: walks };
const byName = (name) => train.find((v) => v.name === name);
const db = (x) => 10 ** (x / 20);
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));

// ------------------------------------------------------------------------------------------------ story events
/** Every footstep of the three walks in story seconds, with what it lands on. */
function footsteps() {
  const steps = [];
  for (const [k, walk] of [walks.one, walks.two].entries())
    for (const s of walk.footsteps()) {
      const z = s.position[2];
      const gangway = walks.gangways.some((g) => Math.abs(z - g) < 0.7);
      steps.push({ t: T.WALK_STARTS[k] + s.time, surface: gangway ? 'metal' : 'wood', strength: 0.45 });
    }
  for (const s of walks.station.footsteps()) {
    const v = s.position[2];
    const surface = v < 1.33 ? 'wood' : v < 1.7 ? 'metal' : v < 6.5 ? 'stone' : 'gravel';
    steps.push({ t: T.SHOT6_START + s.time, surface, strength: surface === 'gravel' ? 0.6 : 0.5, v });
  }
  return steps;
}
/** When `vehicle`'s centre crosses chainage `c` between `after` and `before` (story seconds), or null. */
function passes(vehicle, c, after, before) {
  let was = T.centreOf(vehicle, times.front(after)) >= c;
  for (let t = after + 0.05; t < before; t += 0.05) {
    const is = T.centreOf(vehicle, times.front(t)) >= c;
    if (is && !was) return t;
    was = is;
  }
  return null;
}
const STEPS = footsteps();
const DOORS = T.walkDoors(walks);
const story = { steps: STEPS, doors: DOORS };

// ------------------------------------------------------------------------------------------------ helpers
const stereo = (n) => [new Float32Array(n), new Float32Array(n)];
function onePole(channels, hertz, high = false) {
  const k = -Math.expm1((-2 * Math.PI * hertz) / RATE);
  for (const ch of channels) {
    let y = 0;
    for (let i = 0; i < ch.length; i++) {
      y += k * (ch[i] - y);
      ch[i] = high ? ch[i] - y : y;
    }
  }
  return channels;
}
const copy = (channels) => channels.map((c) => c.slice());
/** Multiply by a control-rate curve (values every 1/CONTROL s from the program start), linearly interpolated. */
function automate(channels, curve) {
  for (const ch of channels)
    for (let i = 0; i < ch.length; i++) {
      const f = (i / RATE) * CONTROL, j = Math.min(curve.length - 2, Math.floor(f)), s = Math.min(1, f - j);
      ch[i] *= curve[j] + (curve[j + 1] - curve[j]) * s;
    }
  return channels;
}
function addInto(target, channels, at, gain = 1, fade = PAD) {
  const start = Math.round(at * RATE), n = channels[0].length, f = Math.round(fade * RATE);
  for (let i = 0; i < n; i++) {
    const j = start + i;
    if (j < 0 || j >= target[0].length) continue;
    const env = gain * Math.min(1, f ? i / f : 1, f ? (n - 1 - i) / f : 1);
    target[0][j] += channels[0][i] * env;
    target[1][j] += channels[channels.length - 1][i] * env;
  }
}
// Level against distance from 7.5 m (the pass-by measuring distance): a line source (-3 dB a doubling) out to about
// a third of the train's length, a point source (-6 dB) beyond; softened to half, as a film keeps a far train
// audible under the narration.
const distanceGain = (d) => 0.5 * (d < 40 ? -10 * Math.log10(Math.max(d, 1) / 7.5) : -10 * Math.log10(40 / 7.5) - 20 * Math.log10(d / 40));
/** Stick-slip squeal comes and goes: a smooth 0.25-to-1 gate over story time, the same in every segment. */
const squealGate = (t) => {
  const k = Math.floor(t / 1.7), hash = (i) => ((Math.sin(i * 78.233) * 43758.5453) % 1 + 1) % 1;
  const s = t / 1.7 - k, a = hash(k), b = hash(k + 1), e = s * s * (3 - 2 * s);
  return 0.25 + 0.75 * clamp((a + (b - a) * e - 0.35) / 0.4);
};

// ------------------------------------------------------------------------------------------------ one film segment
const TUNNEL = roomImpulseResponse(RATE, { room: [5, 6, 100], source: [2.5, 1, 30], listener: [2.5, 1.6, 70], reflection: 0.92, seconds: 3, decay: 2.8, tailGain: 0.5 });
const RPM_PER_MS = (60 * 4.83) / (2 * Math.PI * 0.47); // gear 18:87 on 0.94 m wheels

function filmSegment(seg, log) {
  const t0 = seg.story - PAD, duration = seg.length + 2 * PAD, n = Math.round(duration * RATE);
  const frames = Math.ceil(duration * CONTROL) + 2;
  const at = (k) => Math.min(t0 + k / CONTROL, seg.story + seg.length - 1e-3);
  const L = Array.from({ length: frames }, (_, k) => T.listener(ctx, seg.camera, Math.max(0, at(k)), seg.u - PAD + k / CONTROL));
  const speed = Array.from({ length: frames }, (_, k) => times.speed(Math.max(0, at(k))));
  const mid = L[Math.floor(frames / 2)];
  const riding = mid.inside ? byName(mid.inside) : null;
  const focus = riding ?? (mid.focus === 'train' ? train[3] : byName(mid.focus));
  const chainOf = (k) => T.centreOf(focus, times.front(Math.max(0, at(k))));
  // Rail: the axles heard (the riding car's, the focus bogie's, or the whole train), phased to the real joints.
  const axleOffsets = riding || mid.focus === 'Loco' ? focus.axles : mid.focus === 'train' ? train.flatMap((v) => v.axles.map((a) => a + v.offset - focus.offset)) : focus.axles.slice(0, 2);
  const c0 = chainOf(0);
  const axles = axleOffsets.map((a) => (((-(c0 + a)) % T.RAIL_LENGTH) + T.RAIL_LENGTH) % T.RAIL_LENGTH).sort((a, b) => a - b).slice(0, 32);
  const motion = Array.from({ length: Math.ceil(duration * 4) + 1 }, (_, k) => ({ at: Math.min(k / 4, duration - 1e-3), speed: times.speed(Math.max(0, Math.min(t0 + k / 4, seg.story + seg.length - 1e-3))) })).filter((p, i, all) => i === 0 || p.at > all[i - 1].at);
  const braking = (t) => (t > 102 && t < 112.3 ? clamp((t - 103) / 7) * clamp((112.3 - t) / 0.3) : 0);
  const squeal = motion.map(({ at: a }) => {
    const t = t0 + a, v = times.speed(Math.max(0, t));
    return { at: a, level: clamp(0.55 * T.squealOf(track.curvature(T.centreOf(focus, times.front(Math.max(0, t))))) * clamp(v / 4) * squealGate(t) + 0.6 * braking(t)) };
  });
  const motor = motion.map(({ at: a, speed: v }) => ({ at: a, speed: Math.min(20000, v * RPM_PER_MS) }));
  const load = clamp(at(frames >> 1) > 102 && at(frames >> 1) < 158 ? 0.05 : at(frames >> 1) >= 158 ? 0.95 : 0.65);
  const windSpeed = 3 + 3.4 * Math.log10(1 + mid.height / 2);
  const ev = (kind, extra) => ({ kind, at: 0, duration, ...extra });
  const tracks = [
    { id: 'rail', events: [ev('rail', { motion, axles, jointSpacing: T.RAIL_LENGTH, wheelRadius: focus.name === 'Loco' ? 0.47 : 0.35, squeal })] },
    { id: 'motor', events: [ev('motor', { motion: motor, teeth: 18, load, supply: 16.7 })] },
    { id: 'blower', events: [ev('rotor', { blades: 9, motion: [{ at: 0, speed: 1450 }], tone: 0.3 })] },
    { id: 'panto', events: [ev('wind', { motion, edgeDiameter: 0.03, exposure: 1, gust: 0.15 })] },
    { id: 'rush', events: [ev('wind', { motion, exposure: 0.6, gust: 0.3 })] },
    { id: 'wind', events: [ev('wind', { motion: [{ at: 0, speed: windSpeed }], exposure: 0.8, gust: 0.6 })] },
    { id: 'stream', events: [ev('water', { rate: 500, radius: [0.001, 0.012], flow: 0.9 })] },
    { id: 'birds', events: [ev('bird', { pitch: 4600, rate: 9, notes: 4 }), ev('bird', { pitch: 2700, rate: 6, notes: 6, gain: 0.7, pan: 0.5 }), ev('bird', { pitch: 6200, rate: 3, notes: 2, gain: 0.5, pan: -0.6 })] },
    { id: 'fountain', events: [ev('water', { rate: 90, radius: [0.002, 0.015], flow: 0.4 })] },
  ];
  // Effects in this window of story time.
  const effects = [];
  const inWindow = (t) => t >= t0 && t < t0 + duration - 0.05;
  // An effect cut short by the segment's end keeps only the speed points inside what is left of it.
  const fx = (t, kind, extra, length = 0.6) => {
    if (!inWindow(t)) return;
    effects.push(T.effectAt({ kind, ...extra }, t - t0, Math.min(length, t0 + duration - t)));
  };
  // The walker's steps and the doors are heard only on the walker's own camera (the story's, no named camera).
  if (seg.camera === null) {
    for (const s of story.steps) fx(s.t, 'step', { surface: s.surface, strength: s.strength, gain: 0.9 }, 0.45);
    for (const d of story.doors) {
      fx(d.opens, 'rail', { motion: [{ at: 0, speed: 0.9 }], wheelRadius: 0.08, jointSpacing: 0, axles: [0], gain: 0.35 }, d.opened - d.opens);
      fx(d.opened, 'impact', { material: 'wood', strength: 0.5, gain: 0.6 }, 0.5);
      fx(d.shut, 'impact', { material: 'wood', strength: 0.8 }, 0.6);
      fx(d.shut + 0.02, 'impact', { material: 'steel', strength: 0.35, gain: 0.5 }, 0.4);
    }
    for (const t of T.COMPARTMENT_DOOR) {
      fx(t, 'rail', { motion: [{ at: 0, speed: 0.9 }], wheelRadius: 0.08, jointSpacing: 0, axles: [0], gain: 0.35 }, 1.4);
      fx(t + 1.45, 'impact', { material: 'wood', strength: 0.55, gain: 0.7 }, 0.5);
    }
    fx(T.ENTRANCE.open[0], 'impact', { material: 'steel', strength: 0.5, gain: 0.7 }, 0.4);
    fx(T.ENTRANCE.open[1], 'impact', { material: 'wood', strength: 0.6 }, 0.5);
    fx(T.ENTRANCE.shut[1], 'impact', { material: 'wood', strength: 0.9 }, 0.6);
    fx(T.ENTRANCE.shut[1] + 0.03, 'impact', { material: 'steel', strength: 0.6, gain: 0.7 }, 0.4);
  }
  // Brakes: the air application, the stop's buffers running in, the release; the departure's couplings taking up.
  fx(101.6, 'wind', { motion: [{ at: 0, speed: 46 }], exposure: 1, gust: 0, gain: 0.5 }, 1.3);
  for (let k = 0; k < 6; k++) fx(112.25 + 0.22 * k, 'impact', { material: 'steel', strength: 0.7 - 0.08 * k, contact: 0.004 }, 0.5);
  fx(112.9, 'wind', { motion: [{ at: 0, speed: 52 }, { at: 1.8, speed: 10 }], exposure: 1, gust: 0, gain: 0.55 }, 2);
  for (let k = 0; k < 6; k++) fx(158.3 + 0.3 * k, 'impact', { material: 'steel', strength: 0.75 - 0.08 * k, contact: 0.005 }, 0.5);
  // The station: the clock's minute impulse, the church's half-hour, a cowbell up the valley.
  fx(131.02, 'impact', { material: 'steel', strength: 0.25, gain: 0.5 }, 0.3);
  for (const t of [140, 142.6]) fx(t, 'impact', { material: 'bell', strength: 0.9, gain: 0.5 }, 6);
  for (const t of [124.5, 125.1, 125.5, 147.2, 147.9, 166, 166.4, 166.9]) fx(t, 'impact', { material: 'cowbell', strength: 0.35, gain: 0.25, pan: -0.4 }, 0.8);
  // Inside: joints rattle the window and the cup on the table; the body creaks on the curves.
  if (riding) {
    let c = chainOf(0);
    for (let k = 1; k < frames; k++) {
      const c1 = chainOf(k);
      for (const a of riding.axles.slice(0, 2)) {
        const j0 = Math.floor((c + a) / T.RAIL_LENGTH), j1 = Math.floor((c1 + a) / T.RAIL_LENGTH);
        if (j1 > j0) {
          const t = at(k - 1) + (((j1 * T.RAIL_LENGTH - c - a) / Math.max(1e-6, c1 - c)) / CONTROL);
          const v = speed[k];
          fx(t + 0.004, 'impact', { material: 'glass', strength: clamp(0.04 + v / 200), gain: 0.5, pan: -0.5 }, 0.25);
          const cup = riding.name === 'CarA' && seg.camera === null && ((t > 28 && t < 47) || (t > 100 && t < 116));
          if (cup) fx(t + 0.012, 'impact', { material: 'glass', strength: clamp(0.03 + v / 300), gain: 0.35, pan: 0.2 }, 0.2);
        }
      }
      c = c1;
    }
    for (let t = Math.ceil(t0 / 2.7) * 2.7; t < t0 + duration; t += 2.7) {
      const k = T.squealOf(track.curvature(T.centreOf(riding, times.front(Math.max(0, t)))));
      const r = Math.sin(t * 12.9898) * 43758.5453;
      if (r - Math.floor(r) < 0.3 + 0.6 * k && times.speed(Math.max(0, t)) > 1) fx(t, 'creak', { rate: 30 + 60 * (r - Math.floor(r)), strength: 0.5 + 0.4 * k, pan: r - Math.floor(r) - 0.5 }, 0.6 + 0.8 * (r - Math.floor(r)));
    }
  }
  // The tunnel's portals: a pressure thump as the riding car (or the train) goes in and out.
  const portal = track.structures.find((s) => s.type === 'tunnel');
  for (const c of [portal.c0, portal.c1]) {
    const t = passes(focus, c, Math.max(28, t0 - 1), t0 + duration);
    if (t !== null) fx(t, 'impact', { material: 'rubber', strength: 1, contact: 0.03, gain: 1.4 }, 0.9);
  }
  if (effects.length) tracks.push({ id: 'effects', events: effects });
  const rendered = renderSound({ duration, seed: (seed * 7919 + Math.round(seg.at * 100)) >>> 0, tracks }, { stems: true }).stems;

  // ---- levels over the segment, from the listener
  const curve = (f) => Float32Array.from(L.map((l, k) => f(l, k)));
  const inside = (l) => (l.inside ? 1 : 0);
  const tunnelOf = (k) => (track.structure(chainOf(k)) === 'tunnel' ? 1 : 0);
  const viaductOf = (k) => (track.structure(chainOf(k)) === 'viaduct' ? 1 : 0);
  const smoothCurve = (c, w = 10) => c.map((_, i) => { let s = 0, m = 0; for (let j = Math.max(0, i - w); j <= Math.min(c.length - 1, i + w); j++) (s += c[j]), m++; return s / m; });
  const tunnel = smoothCurve(Array.from({ length: frames }, (_, k) => tunnelOf(k)), 12);
  const viaduct = smoothCurve(Array.from({ length: frames }, (_, k) => viaductOf(k)), 10);
  const trainBus = stereo(n), ambience = stereo(n), fxBus = stereo(n);
  const mixIn = (target, channels, gainCurve) => {
    automate(channels, gainCurve);
    for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) target[c][i] += channels[c][i];
  };
  const dMean = mid.distance;
  // Rolling noise and joints.
  const rail = rendered.rail;
  const railOut = onePole(copy(rail), 16000 / (1 + dMean / 50));
  mixIn(trainBus, railOut, curve((l, k) => (l.inside ? db(-22 + 14 * l.window) : db(distanceGain(l.distance) - 4 * (l.under ?? 0))) * (l.inside ? 1 + 1.5 * tunnel[k] : 1 - 0.85 * tunnel[k])));
  if (L.some(inside)) mixIn(trainBus, onePole(onePole(copy(rail), 900), 700), curve((l, k) => (l.inside ? db(-6 + 5 * (l.gangway ?? 0)) * (1 + tunnel[k]) : 0)));
  // The viaduct's hollow rumble: the low end of the rolling noise carried by the arches.
  mixIn(trainBus, onePole(onePole(copy(rail), 140), 140), curve((l, k) => viaduct[k] * db((l.inside ? 2 : distanceGain(l.distance) + 10) + 8 * (l.under ?? 0))));
  // The tunnel's roar: the rolling noise through the bore's reverberation, heard from inside.
  if (tunnel.some((x) => x > 0)) {
    const wet = convolvePCM(rail, TUNNEL).map((ch) => ch.subarray(0, n).slice());
    mixIn(trainBus, onePole(wet, 2500), curve((l, k) => tunnel[k] * db(l.inside ? -4 : 0)));
  }
  const motorGain = (l, k) => (l.inside ? 1 : 1 - 0.85 * tunnel[k]) * db((l.inside ? -30 : distanceGain(l.loco) - 3) + (l.focus === 'Loco' ? 6 : 0));
  mixIn(trainBus, onePole(rendered.motor, 12000 / (1 + mid.loco / 40)), curve((l, k) => motorGain(l, k)));
  mixIn(trainBus, rendered.blower, curve((l, k) => motorGain(l, k) * db(-12)));
  mixIn(trainBus, onePole(rendered.panto, 9000 / (1 + mid.loco / 60)), curve((l, k) => motorGain(l, k) * db(-8 + 10 * (l.pantograph ?? 0))));
  mixIn(trainBus, rendered.rush, curve((l, k) => (l.inside ? db(-18 + 12 * l.window) * (1 - tunnel[k] * 0.5) : db(-30))));
  // Ambience: the wind by height, the stream in the gorge, birds, the station's fountain; the tunnel shuts them out.
  const outsideWorld = (l, k) => (l.inside ? (1 - tunnel[k]) * (0.15 + 0.5 * l.window) : 1);
  mixIn(ambience, onePole(rendered.wind, 200, true), curve((l, k) => outsideWorld(l, k) * db(-6 + 3 * Math.log10(1 + l.height))));
  mixIn(ambience, rendered.stream, curve((l, k) => outsideWorld(l, k) * db(-10) * l.stream ** 1.5));
  mixIn(ambience, rendered.birds, curve((l, k) => outsideWorld(l, k) * db(-6) * l.birds));
  mixIn(ambience, rendered.fountain, curve((l, k) => outsideWorld(l, k) * (l.fountain === undefined ? 0 : db(-6 - 20 * Math.log10(Math.max(2, l.fountain) / 3)))));
  if (rendered.effects) mixIn(fxBus, rendered.effects, curve((l, k) => (l.inside ? 1 : db(clamp(-distanceGain(1) + distanceGain(Math.min(l.distance, 60)), -30, 0)))));
  log.push({ at: +seg.at.toFixed(3), length: +seg.length.toFixed(3), camera: seg.camera, story: +seg.story.toFixed(2), inside: mid.inside, distance: +mid.distance.toFixed(1), loco: +mid.loco.toFixed(1), speed: +speed[frames >> 1].toFixed(1), viaduct: Math.max(...viaduct) > 0, tunnel: Math.max(...tunnel) > 0, squeal: +Math.max(...squeal.map((s) => s.level)).toFixed(2), effects: effects.length });
  return { train: trainBus, ambience, effects: fxBus };
}

/** Under a graphic: the air of the valley, low; the music carries it. */
function graphicSegment(seg, log) {
  const duration = seg.length + 2 * PAD;
  const r = renderSound({ duration, seed: (seed * 104729 + Math.round(seg.at * 100)) >>> 0, tracks: [
    { id: 'wind', events: [{ kind: 'wind', at: 0, duration, motion: [{ at: 0, speed: 6 }], exposure: 0.7, gust: 0.5 }] },
    { id: 'birds', gain: 0.2, events: [{ kind: 'bird', at: 0, duration, pitch: 4400, rate: 8, notes: 3 }] },
  ] }, { stems: true }).stems;
  const n = Math.round(duration * RATE), ambience = stereo(n);
  for (const s of [onePole(r.wind, 200, true), r.birds]) for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) ambience[c][i] += s[c][i] * db(-12);
  log.push({ at: +seg.at.toFixed(3), length: +seg.length.toFixed(3), graphic: seg.footage });
  return { train: stereo(n), ambience, effects: stereo(n) };
}

// ------------------------------------------------------------------------------------------------ the whole edit
const total = Math.round((to - from) * RATE);
const buses = { narration: stereo(total), train: stereo(total), ambience: stereo(total), effects: stereo(total), music: stereo(total) };
const log = [];
for (const seg of T.segments(edit, film)) {
  if (seg.at + seg.length <= from || seg.at >= to) continue;
  const out = seg.kind === 'film' ? filmSegment(seg, log) : graphicSegment(seg, log);
  for (const name of ['train', 'ambience', 'effects']) addInto(buses[name], out[name], seg.at - PAD - from, 1, PAD * 2);
}
// The narration at the edit's times.
const voices = [];
for (const [file, at] of edit.narration) {
  if (at >= to) continue;
  const wav = decodeWav(readFileSync(join(narrationDir, file)));
  const voice = resample({ sampleRate: wav.sampleRate, channels: [wav.channels[0]] }, RATE).channels[0];
  addInto(buses.narration, [voice, voice], at - from, 1, 0);
  voices.push({ file, at, seconds: +(voice.length / RATE).toFixed(2) });
}
// Music: restrained, original, only under the cards and the explainer graphics, out by the end.
const cards = T.editCards(edit, film);
const graphics = T.segments(edit, film).filter((s) => s.kind === 'graphic');
// Each run of overlapping swells is one cue, composed afresh: it comes in over 2.5 s and goes out over 3 s.
const swells = [...cards.map((c) => [c.from - 2, c.to + 3]), ...graphics.map((g) => [g.at - 1, g.at + g.length + 1])]
  .map(([a, b]) => [Math.max(from, a), Math.min(to, b)])
  .filter(([a, b]) => b - a > 1)
  .sort((x, y) => x[0] - y[0])
  .reduce((runs, [a, b]) => (runs.length && a <= runs.at(-1)[1] ? ((runs.at(-1)[1] = Math.max(runs.at(-1)[1], b)), runs) : [...runs, [a, b]]), []);
const cues = [];
for (const [k, [a, b]] of swells.entries()) {
  const length = Math.min(600, b - a);
  const accents = cards.filter((c) => c.from >= a && c.from < a + length).map((c) => ({ at: c.from - a, kind: 'accent' }));
  const score = composeSoundtrack({ duration: length, seed: 11 + seed + k, mood: 'warm', cues: accents });
  const music = renderSound({ duration: length, seed: 23 + seed + k, tracks: score }).channels;
  const level = Float32Array.from({ length: Math.ceil(length * CONTROL) + 2 }, (_, i) => clamp(i / CONTROL / 2.5) * clamp((length - i / CONTROL) / 3));
  addInto(buses.music, automate(music, level), a - from, 1, 0);
  cues.push({ at: +a.toFixed(2), seconds: +length.toFixed(2) });
}

// ---- balance: each bed at a set loudness below the voice, then ducked under it; the master to -14 LUFS
const lufs = (ch) => measureLoudness(ch, RATE).integrated;
// Beds high-passed at 45 Hz (12 dB an octave): the locomotive's 33 Hz growl and the viaduct's rumble keep their
// character without spending the headroom the voice needs.
for (const name of ['train', 'ambience', 'effects']) onePole(onePole(buses[name], 45, true), 45, true);
// The voice: to -20 LUFS, then levelled (its peaks sit about 21 dB over its loudness; YouTube's -14 LUFS under a
// -1 dBTP ceiling leaves 13), so the limiter only catches what is left.
const VOICE_COMPRESSOR = { threshold: -14, ratio: 3, knee: 6, attack: 0.003, release: 0.15, lookahead: 0.003 };
{
  const gain = db(-20 - lufs(buses.narration));
  for (const ch of buses.narration) for (let i = 0; i < ch.length; i++) ch[i] *= gain;
}
const voiceReduction = compressPCM(buses.narration, RATE, VOICE_COMPRESSOR).reduction;
const voice = lufs(buses.narration);
const below = { train: 8, ambience: 13, effects: 13, music: 14 };
const levels = {};
for (const [name, lu] of Object.entries(below)) {
  let now = lufs(buses[name]);
  if (!Number.isFinite(now)) continue;
  // The train's close pass-bys against its far shots: a gentle bus compressor narrows the range, so the far train
  // stays under the voice rather than under the floor.
  if (name === 'train') {
    compressPCM(buses.train, RATE, { threshold: Math.min(0, now + 8), ratio: 2.5, knee: 6, attack: 0.02, release: 0.3 });
    now = lufs(buses.train);
  }
  const gain = db(voice - lu - now);
  for (const ch of buses[name]) for (let i = 0; i < ch.length; i++) ch[i] *= gain;
  levels[name] = { before: +now.toFixed(2), gainDb: +(voice - lu - now).toFixed(2) };
}
const duckOptions = { amount: 6, threshold: -45, attack: 0.08, release: 0.7, hold: 0.35 };
const duck = duckGain(buses.narration, RATE, duckOptions);
const musicDuck = duckGain(buses.narration, RATE, { ...duckOptions, amount: 9 });
for (const name of ['train', 'ambience', 'effects', 'music']) {
  const g = name === 'music' ? musicDuck : duck;
  for (const ch of buses[name]) for (let i = 0; i < ch.length; i++) ch[i] *= g[i];
}
const mix = stereo(total);
for (const bus of Object.values(buses)) for (let c = 0; c < 2; c++) for (let i = 0; i < total; i++) mix[c][i] += bus[c][i];
// A 1 s fade at the end of a test window.
if (to < edit.seconds) for (const ch of [...mix, ...Object.values(buses).flat()]) for (let i = 0; i < RATE; i++) ch[total - 1 - i] *= i / RATE;
// The master gain that lands -14 LUFS after the limiter: the limiter costs a little loudness, so measure and correct once.
let masterDb = -14 - lufs(mix), limited, final;
for (let pass = 0; pass < 2; pass++) {
  final = mix.map((ch) => ch.map((v) => v * db(masterDb)));
  limited = limitPCM(final, RATE, { ceiling: -1.2 });
  if (pass === 0) masterDb += -14 - lufs(final);
}
for (const ch of Object.values(buses).flat()) for (let i = 0; i < ch.length; i++) ch[i] *= db(masterDb);
mix.splice(0, 2, ...final);
const after = measureLoudness(mix, RATE);

mkdirSync(join(outDir, 'stems'), { recursive: true });
writeFileSync(join(outDir, 'mix.wav'), encodeWav({ sampleRate: RATE, channels: mix }, { format: 'pcm24' }));
for (const [name, bus] of Object.entries(buses)) writeFileSync(join(outDir, 'stems', `${name}.wav`), encodeWav({ sampleRate: RATE, channels: bus }, { format: 'float32' }));
const report = {
  film: 'last-train',
  edit: editPath.replaceAll('\\', '/').split('/').at(-1),
  window: [from, to],
  sampleRate: RATE,
  loudness: { integrated: +after.integrated.toFixed(2), truePeakDbtp: +(20 * Math.log10(limited.truePeak)).toFixed(2), limiterReductionDb: +limited.reduction.toFixed(2), maximumShortTerm: +after.maximumShortTerm.toFixed(2) },
  voice: { lufsBeforeMaster: +voice.toFixed(2), compressor: VOICE_COMPRESSOR, deepestReductionDb: +voiceReduction.toFixed(2) },
  beds: { belowVoiceLU: below, levels, duck: duckOptions, musicDuckDb: 9 },
  sources: 'All original Margo synthesis (@margoengine/audio/synthesis rail, motor, rotor, wind, water, bird, step, creak, impact; mixer/reflections tunnel response). No recordings.',
  narration: voices,
  segments: log,
  cards,
  music: cues,
};
writeFileSync(join(outDir, 'cue-log.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report.loudness));
