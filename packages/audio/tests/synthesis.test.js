import assert from 'node:assert/strict';
import test from 'node:test';
import { composeSoundtrack, renderSound } from '@margoengine/audio/synthesis';

const rate = 16000;
function take(event, { sampleRate = rate, seed = 875 } = {}) {
  return renderSound({
    duration: 2,
    sampleRate,
    seed,
    tracks: [{ id: 'source', events: [{ at: 0, duration: 2, ...event }] }],
  }).channels[0];
}
function rms(samples, first, end) {
  let sum = 0;
  for (let i = first; i < end; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (end - first));
}
function amplitude(samples, at, frames, hertz) {
  let real = 0;
  let imaginary = 0;
  const frequency = (2 * Math.PI * hertz) / rate;
  for (let i = 0; i < frames; i++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frames - 1));
    const sample = window * samples[at + i];
    real += sample * Math.cos(frequency * i);
    imaginary += sample * Math.sin(frequency * i);
  }
  return Math.hypot(real, imaginary) / frames;
}

test('synthesis renders repeatable music and lossless event timing with or without stems', () => {
  const duration = 4;
  const tracks = composeSoundtrack({ duration, seed: 47, mood: 'warm', cues: [{ at: 1.4, kind: 'resolve' }] });
  tracks.push({
    id: 'late',
    gain: 0.75,
    pan: -1,
    events: [{ kind: 'impact', at: 1.25, duration: 1.3, material: 'steel' }],
  });
  const program = { duration, seed: 114, sampleRate: rate, tracks };
  const mixed = renderSound(program);
  const rendered = renderSound(program, { stems: true });
  assert.deepEqual(rendered.channels, mixed.channels);
  const [left, right] = rendered.stems.late;
  assert.equal(left.length, rate * duration);
  assert.equal(left.subarray(0, 1.25 * rate).some(Boolean), false);
  assert.ok(rms(left, 1.25 * rate, 1.5 * rate) > 0.025);
  assert.equal(right.some(Boolean), false);
  assert.deepEqual(renderSound(program), mixed);
  const different = renderSound({ ...program, seed: 115 });
  assert.notDeepEqual(different.channels, mixed.channels);
  assert.ok(mixed.channels.every((channel) => channel.every(Number.isFinite)));
});

test('synthesis gives steel a sustained high ring that a rubber hit lacks', () => {
  const steel = take({ kind: 'impact', material: 'steel' });
  const rubber = take({ kind: 'impact', material: 'rubber' });
  assert.ok(rms(steel, 0, 800) > 0.025);
  assert.ok(rms(rubber, 0, 800) > 0.025);
  assert.ok(amplitude(steel, 1800, 4096, 486) > 20 * amplitude(rubber, 1800, 4096, 486));
  assert.ok(rms(steel, 5600, 7200) > 4 * rms(rubber, 5600, 7200));
  assert.ok(rms(steel, 24000, 32000) < 0.012);
});

test('synthesis schedules successive rail joint strikes from physical distance', () => {
  const base = { kind: 'rail', motion: [{ at: 0, speed: 12 }], axles: [2.4, 4.8] };
  const joints = take({ ...base, jointSpacing: 15 });
  const welded = take({ ...base, jointSpacing: 0 });
  const firstDifference = joints.findIndex((value, i) => value !== welded[i]);
  assert.ok(Math.abs(firstDifference / rate - 0.2) < 2 / rate);
  assert.ok(rms(joints, 3200, 4400) > rms(welded, 3200, 4400));
  assert.ok(rms(joints, 6400, 7200) > rms(welded, 6400, 7200));
  const slower = take({ ...base, jointSpacing: 15, motion: [{ at: 0, speed: 6 }] });
  const slowerWelded = take({ ...base, jointSpacing: 0, motion: [{ at: 0, speed: 6 }] });
  const slowerDifference = slower.findIndex((value, i) => value !== slowerWelded[i]);
  assert.ok(Math.abs(slowerDifference / rate - 0.4) < 2 / rate);
});

test('synthesis responds to wind speed and places rotor energy at the blade-pass frequency', () => {
  const still = take({ kind: 'wind', motion: [{ at: 0, speed: 0 }] });
  const breeze = take({ kind: 'wind', motion: [{ at: 0, speed: 10 }] });
  const gust = take({ kind: 'wind', motion: [{ at: 0, speed: 62 }] });
  const open = take({ kind: 'wind', gust: 0, motion: [{ at: 0, speed: 36 }] });
  const edge = take({ kind: 'wind', gust: 0, motion: [{ at: 0, speed: 36 }], edgeDiameter: 0.03 });
  const tone = edge.map((sample, index) => sample - open[index]);
  assert.ok(amplitude(tone, 5000, 12000, 228) > 15 * amplitude(tone, 5000, 12000, 256));
  assert.equal(still.some(Boolean), false);
  assert.ok(rms(gust, 2000, 26000) > 8 * rms(breeze, 2000, 26000));
  const rotor = take({ kind: 'rotor', blades: 20, tone: 0.92, motion: [{ at: 0, speed: 1800 }] });
  const lower = take({ kind: 'rotor', blades: 12, tone: 0.92, motion: [{ at: 0, speed: 1800 }] });
  assert.ok(amplitude(rotor, 5000, 12000, 600) > 9 * amplitude(rotor, 5000, 12000, 660));
  assert.ok(amplitude(lower, 5000, 12000, 360) > 9 * amplitude(lower, 5000, 12000, 600));
});

test('synthesis tunes a plucked A4 and limits invalid input before filling the timeline', () => {
  const pluck = take({ kind: 'pluck', note: 69, velocity: 0.8, tone: 0.3 });
  assert.ok(amplitude(pluck, 2000, 6600, 440) > 4 * amplitude(pluck, 2000, 6600, 448));
  assert.throws(() => take({ kind: 'wind', motion: [{ at: 0.2, speed: 4 }] }), /Start the speed curve/);
  assert.throws(() => take({ kind: 'impact', material: 'constructor' }), /impact material/);
  assert.throws(() => take({ kind: 'pluck', note: Infinity }), /MIDI note/);
  assert.throws(
    () =>
      renderSound({
        duration: 2,
        tracks: [{ id: '../out', events: [] }],
      }),
    /unique ID/,
  );
  assert.throws(() => renderSound({ duration: 1, tracks: [] }, { signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
});

test('synthesis puts a traction motor whine at shaft rate times teeth and its AC hum at twice the supply', () => {
  const motion = [{ at: 0, speed: 1200 }];
  const loaded = take({ kind: 'motor', motion, teeth: 17, load: 0.9 });
  const idle = take({ kind: 'motor', motion, teeth: 17, load: 0 });
  assert.ok(amplitude(loaded, 4000, 12000, 340) > 8 * amplitude(loaded, 4000, 12000, 380));
  assert.ok(amplitude(loaded, 4000, 12000, 340) > 10 * amplitude(idle, 4000, 12000, 340));
  const ac = take({ kind: 'motor', motion, supply: 16.7, load: 0.9 });
  const dc = take({ kind: 'motor', motion, supply: 0, load: 0.9 });
  assert.ok(amplitude(ac, 4000, 16000, 33.4) > 10 * amplitude(dc, 4000, 16000, 33.4));
  assert.throws(() => take({ kind: 'motor', motion, teeth: 2 }), /gear teeth/);
});

test('synthesis follows a rail squeal level curve over the event', () => {
  const base = { kind: 'rail', motion: [{ at: 0, speed: 8 }], jointSpacing: 0 };
  const quiet = take({ ...base, squeal: 0 });
  const rising = take({
    ...base,
    squeal: [
      { at: 0, level: 0 },
      { at: 0.5, level: 0 },
      { at: 1.2, level: 1 },
    ],
  });
  const tone = rising.map((sample, i) => sample - quiet[i]);
  assert.ok(rms(tone, 0, 0.45 * rate) < 1e-9);
  assert.ok(rms(tone, 1.4 * rate, 1.8 * rate) > 0.01);
  assert.throws(() => take({ ...base, squeal: [{ at: 0, level: 2 }] }), /rail squeal/);
});

test('synthesis rings water bubbles at the Minnaert frequency of their radius', () => {
  const bubbles = take({ kind: 'water', rate: 300, radius: [0.005, 0.005], flow: 0 }, { seed: 9 });
  assert.ok(rms(bubbles, 4000, 28000) > 0.005);
  assert.ok(amplitude(bubbles, 4000, 16000, 640) > 6 * amplitude(bubbles, 4000, 16000, 2000));
  const none = take({ kind: 'water', rate: 0, flow: 0 });
  assert.equal(none.some(Boolean), false);
  assert.throws(() => take({ kind: 'water', radius: [0.01, 0.001] }), /largest bubble radius/);
});

test('synthesis sings bird phrases near their pitch with pauses between them', () => {
  const song = take({ kind: 'bird', pitch: 4000, rate: 8, notes: 5 }, { seed: 3 });
  const energy = (from, to) => {
    let sum = 0;
    for (let hertz = from; hertz <= to; hertz += 100) sum += amplitude(song, 0, 8000, hertz);
    return sum;
  };
  assert.ok(energy(3000, 5000) > 8 * energy(500, 2500));
  // One phrase of five syllables at eight a second ends by 0.7 s; the next waits at least 1.5 s more.
  assert.ok(rms(song, 0, 0.6 * rate) > 0.01);
  assert.equal(song.subarray(0.8 * rate, 2 * rate).some(Boolean), false);
});

test('synthesis crunches a gravel footstep and rings a short wooden one', () => {
  const highs = (samples) => {
    let sum = 0;
    for (let i = 1; i < 0.2 * rate; i++) sum += (samples[i] - samples[i - 1]) ** 2;
    return Math.sqrt(sum);
  };
  const gravel = take({ kind: 'step', surface: 'gravel' });
  const wood = take({ kind: 'step', surface: 'wood' });
  assert.ok(rms(gravel, 0, 0.15 * rate) > 0.01 && rms(wood, 0, 0.15 * rate) > 0.01);
  assert.ok(highs(gravel) / rms(gravel, 0, 0.2 * rate) > 3 * (highs(wood) / rms(wood, 0, 0.2 * rate)));
  assert.ok(rms(gravel, 0.6 * rate, 1.0 * rate) < 0.01 * rms(gravel, 0, 0.15 * rate));
  assert.throws(() => take({ kind: 'step', surface: 'ice' }), /step surface/);
  const creak = take({ kind: 'creak', rate: 40 });
  assert.ok(rms(creak, 0.8 * rate, 1.2 * rate) > 0.001);
});

test('synthesis lets a bronze bell ring on long after a cowbell and a pane', () => {
  const bell = take({ kind: 'impact', material: 'bell' });
  const cowbell = take({ kind: 'impact', material: 'cowbell' });
  const glass = take({ kind: 'impact', material: 'glass' });
  assert.ok(rms(bell, 1.5 * rate, 1.9 * rate) > 20 * rms(cowbell, 1.5 * rate, 1.9 * rate));
  assert.ok(amplitude(cowbell, 200, 4000, 545) > 4 * amplitude(cowbell, 200, 4000, 680));
  assert.ok(rms(glass, 0, 800) > 0.005 && rms(glass, 0.5 * rate, 0.9 * rate) < 1e-4);
});

test('an event cut short plays its speed and level curves up to its own end (points may lie past it)', () => {
  const render = (motion, squeal) =>
    renderSound({
      duration: 1,
      sampleRate: rate,
      seed: 5,
      tracks: [{ id: 'rail', events: [{ kind: 'rail', at: 0, duration: 1, motion, squeal, axles: [0, 2.4] }] }],
    }).channels[0];
  // The whole curve, made for a 3 s event, against the same curve cut at 1 s by hand: one sound.
  const whole = render(
    [
      { at: 0, speed: 4 },
      { at: 3, speed: 40 },
    ],
    [
      { at: 0, level: 0 },
      { at: 5, level: 1 },
    ],
  );
  const cut = render(
    [
      { at: 0, speed: 4 },
      { at: 1, speed: 16 },
    ],
    [
      { at: 0, level: 0 },
      { at: 1, level: 0.2 },
    ],
  );
  let most = 0;
  for (let i = 0; i < whole.length; i++) most = Math.max(most, Math.abs(whole[i] - cut[i]));
  assert.ok(rms(whole, 0, whole.length) > 1e-3 && most < 1e-5, `differs by ${most}`);
  assert.throws(
    () =>
      render(
        [
          { at: 0, speed: 4 },
          { at: Infinity, speed: 4 },
        ],
        0,
      ),
    /finite number of seconds/,
  );
});
