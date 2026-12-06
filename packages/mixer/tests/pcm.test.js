// GAP-FILM-MIX: an offline mix in plain code (levels, ducking, limiter) that runs in Node without Web Audio. Every
// expected number is worked out from the test's own signals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mixPCM, duckGain, limitPCM, convolvePCM, compressPCM } from '@margoengine/mixer/pcm';
import { measureTruePeak } from '@margoengine/mixer/worklet';
import { measureLoudness } from '@margoengine/mixer/loudness';

const rate = 48000;
const flat = (value, seconds) => new Float32Array(Math.round(seconds * rate)).fill(value);
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not ${expected} +- ${tolerance}`);
const db = (value) => 10 ** (value / 20);
const sine = (frequency, amplitude, seconds, phase = 0) =>
  Float32Array.from(flat(0, seconds), (_, n) => amplitude * Math.sin((2 * Math.PI * frequency * n) / rate + phase));

test('it runs without Web Audio: clips land at their time with their level, bus level and master level', () => {
  assert.equal(typeof OfflineAudioContext, 'undefined');
  const mix = mixPCM({
    channels: 1,
    gain: -6,
    limiter: false,
    buses: { music: { gain: -6 } },
    clips: [
      { channels: [flat(0.5, 1)], bus: 'music', gain: -6 },
      { channels: [flat(0.25, 1)], at: 0.5, offset: 0.25, duration: 0.5 },
    ],
  });
  assert.equal(mix.channels.length, 1);
  assert.equal(mix.channels[0].length, rate);
  near(mix.channels[0][100], 0.5 * db(-18), 1e-7, 'the bus clip alone');
  near(mix.channels[0][rate / 2], 0.5 * db(-18) + 0.25 * db(-6), 1e-7, 'both');
});

test('seconds sets the length; fades are linear; a mono source keeps its level at the centre and pans at constant power', () => {
  const clip = { channels: [flat(0.5, 1)], fadeIn: 0.25, fadeOut: 0.25 };
  const centre = mixPCM({ clips: [clip], seconds: 2, limiter: false });
  assert.equal(centre.channels[0].length, 2 * rate);
  assert.equal(centre.channels[0][0], 0);
  near(centre.channels[0][rate / 8], 0.25, 1e-4, 'half way up');
  near(centre.channels[1][rate / 2], 0.5, 1e-7, 'centre');
  assert.equal(centre.channels[0][rate - 1], 0);
  assert.equal(centre.channels[0][rate + 10], 0);
  const left = mixPCM({ clips: [{ channels: [flat(0.5, 1)], pan: -1 }], limiter: false });
  near(left.channels[0][10], 0.5 * Math.SQRT2, 1e-6, 'hard left');
  near(left.channels[1][10], 0, 1e-7, 'right is silent');
  const balance = mixPCM({ clips: [{ channels: [flat(0.5, 1), flat(0.25, 1)], pan: 0.5 }], limiter: false });
  near(balance.channels[0][10], 0.25, 1e-7, 'stereo balance lowers the far side');
  near(balance.channels[1][10], 0.25, 1e-7, 'and keeps the near one');
});

test('ducking lowers the music while the voice speaks, starts ahead of it, holds through gaps and comes back', () => {
  const voice = flat(0, 4);
  // Two words with a 0.1 s gap, shorter than the hold.
  voice.fill(0.5, rate, 1.5 * rate);
  voice.fill(0.5, 1.6 * rate, 2 * rate);
  const mix = mixPCM({
    channels: 1,
    limiter: false,
    buses: { music: { duck: { key: 'voice', amount: 12, attack: 0.02, release: 0.1 } }, voice: { gain: -120 } },
    clips: [
      { channels: [flat(0.5, 4)], bus: 'music' },
      { channels: [voice], bus: 'voice' },
    ],
  });
  const level = (seconds) => mix.channels[0][Math.round(seconds * rate)];
  near(level(0.5), 0.5, 1e-4, 'before');
  // The key is read after its bus gain: at -120 dB it is under the threshold, so nothing ducks.
  near(level(1.55), 0.5, 1e-4, 'a silenced key does not duck');
  const heard = mixPCM({
    channels: 1,
    limiter: false,
    buses: { music: { duck: { key: 'voice', amount: 12, attack: 0.02, release: 0.1 } }, voice: {} },
    clips: [
      { channels: [flat(0.5, 4)], bus: 'music' },
      { channels: [voice], bus: 'voice' },
    ],
  });
  const music = (seconds) => heard.channels[0][Math.round(seconds * rate)] - voice[Math.round(seconds * rate)];
  near(music(0.5), 0.5, 1e-4, 'before');
  // Three attack time constants ahead: -12 dB * (1 - e^-3) at the first voiced sample.
  near(20 * Math.log10(music(1) / 0.5), -12 * (1 - Math.exp(-3)), 0.02, 'at the first word');
  near(music(1.55), 0.5 * db(-12), 1e-4, 'held through the gap');
  near(music(2.2), 0.5 * db(-12), 1e-4, 'held after the last word');
  // The hold ends 0.25 s after the voice; one release time constant later 1/e of the dip is left.
  near(20 * Math.log10(music(2.35) / 0.5), -12 * Math.exp(-1), 0.05, 'coming back');
  near(music(3.9), 0.5, 1e-3, 'back');
});

test('duckGain is 1 on a silent key and the deepest of two rules wins', () => {
  assert.ok(duckGain([flat(0, 0.1)], rate).every((g) => g === 1));
  const loud = flat(0.5, 1);
  const mix = mixPCM({
    channels: 1,
    limiter: false,
    buses: {
      music: {
        duck: [
          { key: 'a', amount: 6, attack: 0 },
          { key: 'b', amount: 12, attack: 0 },
        ],
      },
      a: {},
      b: {},
    },
    clips: [
      { channels: [flat(0.25, 1)], bus: 'music' },
      { channels: [loud], bus: 'a' },
      { channels: [loud], bus: 'b' },
    ],
  });
  near(mix.channels[0][rate / 2], 1 + 0.25 * db(-12), 1e-5, 'two keys');
});

test('the limiter holds the true peak at the ceiling, moves before the peak and leaves quiet audio untouched', () => {
  // A quarter-rate sine at 45 degrees: samples at 0.707 of the amplitude, the true peak between them.
  const signal = sine(rate / 4, 0.2, 1, Math.PI / 4);
  const burst = sine(rate / 4, 1.5, 0.1, Math.PI / 4);
  signal.set(burst, rate / 2);
  const original = signal.slice();
  assert.ok(measureTruePeak([signal]) > 1.4);
  const result = limitPCM([signal], rate, { ceiling: -1, lookahead: 0.005, release: 0.01 });
  assert.ok(result.truePeak <= db(-1), `${result.truePeak} is over ${db(-1)}`);
  assert.equal(result.truePeak, measureTruePeak([signal]));
  near(result.truePeak, db(-1), 0.02, 'and it is not turned down further than needed');
  near(result.reduction, 20 * Math.log10(measureTruePeak([burst]) / db(-1)), 0.5, 'reduction');
  for (let n = 0; n < rate / 2 - 300; n++) assert.equal(signal[n], original[n], `sample ${n} untouched`);
  // The gain is already moving 2.5 ms ahead of the burst.
  const n = rate / 2 - 120;
  assert.ok(Math.abs(signal[n]) < Math.abs(original[n]) * 0.8);
  near(signal[rate - 10], original[rate - 10], 1e-3, 'released');
});

test('the limiter is on by default, keeps one gain for all channels, and noise stays under the ceiling', () => {
  let seed = 1;
  const noise = (amplitude) =>
    Float32Array.from({ length: rate }, () => {
      seed = (Math.imul(seed, 48271) >>> 0) % 2147483647;
      return amplitude * (seed / 1073741823.5 - 1);
    });
  const mix = mixPCM({ clips: [{ channels: [noise(2), noise(0.1)] }] });
  assert.ok(mix.truePeak <= db(-1), `${mix.truePeak}`);
  assert.ok(mix.reduction > 6);
  const quiet = flat(0.1, 0.1);
  const both = [flat(2, 0.1), quiet.slice()];
  limitPCM(both, rate);
  near(both[1][2400] / quiet[2400], both[0][2400] / 2, 1e-6, 'linked');
});

test('the same input gives the same samples, and the sources are not changed', () => {
  const source = sine(440, 1.2, 0.5);
  const before = source.slice();
  const options = { clips: [{ channels: [source] }] };
  assert.deepEqual(mixPCM(options).channels, mixPCM(options).channels);
  assert.deepEqual(source, before);
  assert.deepEqual(mixPCM({ clips: [] }).channels, [new Float32Array(0), new Float32Array(0)]);
});

test('bad input is refused with what to change, and an abort is observed', () => {
  const clips = [{ channels: [flat(0, 0.01)] }];
  assert.throws(() => mixPCM({ clips: [{ channels: [flat(0, 0.01)], bus: 'x' }] }), /bus "x"/);
  assert.throws(() => mixPCM({ clips, buses: { a: { duck: { key: 'b' } } } }), /ducks under "b"/);
  assert.throws(() => mixPCM({ clips: [{ channels: [new Float32Array([Number.NaN])] }] }), TypeError);
  assert.throws(() => mixPCM({ clips, channels: 1.5 }), RangeError);
  assert.throws(() => mixPCM({ clips, channels: 1, buses: {}, limiter: { ceiling: 3 } }), /ceiling/);
  assert.throws(() => mixPCM({ clips: [{ channels: [flat(0, 0.01)], pan: 1 }], channels: 1 }), /pan/);
  assert.throws(() => mixPCM({ clips, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('compressPCM holds a loud tone at the curve level and leaves a quiet one alone', () => {
  const tone = (level) =>
    Float32Array.from({ length: rate }, (_, n) => level * Math.sin((2 * Math.PI * 1000 * n) / rate));
  const loud = [tone(0.5)],
    quiet = [tone(0.05)];
  const { reduction } = compressPCM(loud, rate, { threshold: -20, ratio: 4, knee: 0, attack: 0.001, release: 0.2 });
  // -6 dBFS peaks, 14 dB over: out at -20 + 14 / 4 = -16.5 dBFS once the attack has settled.
  let peak = 0;
  for (let n = rate / 2; n < rate; n++) peak = Math.max(peak, Math.abs(loud[0][n]));
  assert.ok(Math.abs(20 * Math.log10(peak) + 16.5) < 0.5, `settled peak ${20 * Math.log10(peak)} dBFS`);
  assert.ok(Math.abs(reduction - 10.5) < 0.3, `reduction ${reduction}`);
  const before = quiet[0].slice();
  compressPCM(quiet, rate, { threshold: -20, ratio: 4, knee: 0 });
  assert.deepEqual(quiet[0], before);
  assert.throws(() => compressPCM(loud, rate, { ratio: 0.5 }), /ratio/);
});

test('convolvePCM matches direct convolution across many FFT blocks and spreads mono through a stereo response', () => {
  let seed = 7;
  const noise = (n) =>
    Float32Array.from({ length: n }, () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1);
  const input = noise(5000),
    left = noise(700),
    right = new Float32Array(700);
  right[2] = 0.5;
  const [wetLeft, wetRight] = convolvePCM([input], [left, right]);
  assert.equal(wetLeft.length, 5000 + 700 - 1);
  assert.equal(wetRight.length, wetLeft.length);
  for (const n of [0, 1, 699, 1500, 3001, 5698]) {
    let sum = 0;
    for (let k = 0; k < left.length; k++) if (n - k >= 0 && n - k < input.length) sum += left[k] * input[n - k];
    assert.ok(Math.abs(wetLeft[n] - sum) < 1e-4, `sample ${n}: ${wetLeft[n]} against ${sum}`);
  }
  // A delayed half-level tap is the input two samples late at half level.
  for (const n of [2, 100, 4999]) assert.ok(Math.abs(wetRight[n] - 0.5 * input[n - 2]) < 1e-5);
  assert.ok(Math.abs(wetRight[0]) < 1e-6 && Math.abs(wetRight[1]) < 1e-6);
  assert.throws(() => convolvePCM([input, input, input], [left, right]), /match the counts/);
});

test('a film mix in one call: bus high-pass, compressor and loudness, ducking, stems and a master at -14 LUFS', () => {
  let seed = 11;
  const noise = (seconds, level) =>
    Float32Array.from(
      flat(0, seconds),
      () => level * (((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1),
    );
  // A bed of low rumble (20 Hz) and noise, a voice of loud noise from 2 to 6 s.
  const bed = Float32Array.from(noise(8, 0.05), (v, n) => v + 0.3 * Math.sin((2 * Math.PI * 20 * n) / rate)),
    voice = new Float32Array(8 * rate);
  voice.set(noise(4, 0.6), 2 * rate);
  const options = {
    buses: {
      voice: { loudness: -20, compressor: { threshold: -14, ratio: 3 } },
      bed: { highpass: 45, loudness: -28, duck: { key: 'voice', amount: 6 } },
    },
    clips: [
      { channels: [bed], bus: 'bed' },
      { channels: [voice], bus: 'voice' },
    ],
    loudness: -14,
    limiter: { ceiling: -1.2 },
    stems: true,
  };
  const mix = mixPCM(options);
  const report = measureLoudness(mix.channels, rate);
  near(report.integrated, -14, 0.1, 'master loudness after the limiter');
  assert.ok(mix.truePeak <= db(-1.2) + 1e-6);
  // Each stem is its bus at the master's gain: the voice at -20 LUFS, the bed 8 LU under it before its duck.
  near(measureLoudness(mix.stems.voice, rate).integrated, -20 + mix.gain, 0.01, 'voice stem');
  const undocked = mixPCM({
    ...options,
    buses: { ...options.buses, bed: { highpass: 45, loudness: -28 } },
    loudness: undefined,
    limiter: false,
  });
  near(measureLoudness(undocked.stems.bed, rate).integrated, -28, 0.01, 'bed loudness');
  // The high-pass is a 45 Hz Butterworth: 20 Hz comes out at (f/fc)^2 / sqrt(1 + (f/fc)^4), 1 kHz untouched.
  const level = (channel, hertz) => {
    let re = 0,
      im = 0;
    for (let n = rate; n < 2 * rate; n++) {
      re += channel[n] * Math.cos((2 * Math.PI * hertz * n) / rate);
      im += channel[n] * Math.sin((2 * Math.PI * hertz * n) / rate);
    }
    return (2 * Math.hypot(re, im)) / rate;
  };
  const tones = Float32Array.from(
    flat(0, 2),
    (_, n) => 0.3 * Math.sin((2 * Math.PI * 20 * n) / rate) + 0.1 * Math.sin((2 * Math.PI * 1000 * n) / rate),
  );
  const filtered = mixPCM({
    buses: { bed: { highpass: 45 } },
    clips: [{ channels: [tones], bus: 'bed' }],
    limiter: false,
    stems: true,
  });
  const r = (20 / 45) ** 2;
  near(level(filtered.stems.bed[0], 20) / 0.3, r / Math.sqrt(1 + r * r), 0.002, '20 Hz through the high-pass');
  near(level(filtered.stems.bed[0], 1000) / 0.1, 1, 0.002, '1 kHz through the high-pass');
  // The stems add up to the master before its limiter, and the voice ducks the bed while it speaks.
  const open = mixPCM({ ...options, limiter: false });
  for (const n of [rate, 3 * rate, 7 * rate - 5])
    near(open.channels[0][n], open.stems.voice[0][n] + open.stems.bed[0][n], 1e-6, `sum at ${n}`);
  const bedAt = (from, to) => measureLoudness([open.stems.bed[0].subarray(from * rate, to * rate)], rate).integrated;
  near(bedAt(3, 5), bedAt(0, 1.5) - 6, 0.3, 'the bed under the voice');
  assert.equal(Math.abs(mixPCM({ ...options, fadeOut: 0.5 }).channels[0].at(-1)), 0);
  assert.throws(() => mixPCM({ ...options, gain: -3 }), /gain or loudness/);
});
