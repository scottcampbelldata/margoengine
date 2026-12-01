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
