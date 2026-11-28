import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const backend = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

function pcm(base64) {
  const bytes = Buffer.from(base64, 'base64');
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function observedPitch(values, onset, rate) {
  const crossings = [];
  for (let i = onset + 1; i < onset + 196; i++) {
    const a = values[i - 1];
    const b = values[i];
    if (a <= 0 && b > 0) crossings.push(i - 1 - a / (b - a));
  }
  assert.ok(crossings.length >= 8, 'The recorded window must resolve several full oscillations.');
  return ((crossings.length - 1) * rate) / (crossings.at(-1) - crossings[0]);
}

function rms(values, start, count) {
  let square = 0;
  for (let i = start; i < start + count; i++) square += values[i] ** 2;
  return Math.sqrt(square / count);
}

function differentPixels(before, after) {
  let total = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] !== after[i] || before[i + 1] !== after[i + 1] || before[i + 2] !== after[i + 2]) total++;
  }
  return total;
}

try {
  const settings = await page.evaluate(async () => {
    const { mountFluidSoundFilm } = await import('/packages/physics/tests/fluid-sound-film.fixture.js');
    window.fluidSoundFilm = await mountFluidSoundFilm();
    return window.fluidSoundFilm.settings;
  });
  const sample = (frame) => page.evaluate((at) => window.fluidSoundFilm.sample(at), frame);
  const command = (name) => page.evaluate((key) => window.fluidSoundFilm[key](), name);
  const pre = await sample(1);
  await command('checkpoint');
  const endFrame = 6;
  const first = await sample(endFrame);
  const held = await sample(endFrame);
  await sample(endFrame + 2);
  await command('restore');
  const restoredPre = await sample(1);
  const replayed = await sample(endFrame);
  await command('rewind');
  const rewound = await sample(endFrame);

  const dir = 'test-results/fluid-sound-film';
  await mkdir(dir, { recursive: true });
  await writeFile(dir + '/' + backend.toLowerCase() + '.png', Buffer.from(first.image, 'base64'));
  const pixels = (shot) => decodePNG(Buffer.from(shot.image, 'base64'));
  const [before, after] = await Promise.all([pixels(pre), pixels(first)]);
  assert.deepEqual([after.width, after.height], [768, 432]);
  assert.deepEqual(restoredPre.states, pre.states);
  assert.deepEqual((await pixels(restoredPre)).data, before.data);
  for (const shot of [held, replayed, rewound]) {
    assert.deepEqual(shot.states, first.states);
    assert.deepEqual((await pixels(shot)).data, after.data);
  }
  const changedPixels = differentPixels(before.data, after.data);
  assert.ok(changedPixels > 100, 'The actual underwater-pressure signal must change visible scope pixels.');

  const {
    releaseTime,
    soundSpeed,
    sampleRate,
    frameRate,
    pressure,
    density,
    gasExponent,
    radii,
    source,
    hydrophone,
    gain,
    cell,
  } = settings;
  const distance = Math.hypot(...hydrophone.map((value, axis) => value - source[axis]));
  const arrival = Math.ceil((releaseTime + distance / soundSpeed) * sampleRate);
  const totalSamples = (endFrame * sampleRate) / frameRate;
  const pitches = [];
  const peaks = [];
  for (const [i, state] of first.states.entries()) {
    assert.deepEqual(state.cell, cell);
    assert.equal(state.sampleRate, sampleRate);
    assert.equal(state.firstSample, 0);
    assert.equal(state.latestSample, totalSamples - sampleRate / frameRate);
    const pressureSamples = pcm(state.pressure);
    const played = pcm(state.playback);
    assert.equal(pressureSamples.length, totalSamples);
    assert.equal(played.length, totalSamples);
    assert.ok(pcm(pre.states[i].playback).every((value) => value === 0));
    assert.deepEqual(
      played,
      pressureSamples.map((value) => value * gain),
    );
    if (radii[i] === null) {
      assert.ok(
        played.every((value) => value === 0),
        'The matched no-release control must stay silent.',
      );
      continue;
    }
    assert.equal(
      played.findIndex((value) => value !== 0),
      arrival,
    );
    const peak = Math.max(...played.map(Math.abs));
    assert.ok(peak > 0 && peak < 1, 'The same fixed pressure gain must preserve a finite, unclipped pulse.');
    const pitch = observedPitch(played, arrival, sampleRate);
    // Closed-form Minnaert frequency uses independently authored radius, pressure and density. The
    // fixture has millimetre-scale radii, so capillarity, first-order radiation and viscous shifts are small.
    const expected = Math.sqrt((3 * gasExponent * pressure) / density) / (2 * Math.PI * radii[i]);
    const bound = expected * 0.006;
    assert.ok(
      Math.abs(pitch - expected) <= bound,
      'Pitch ' + pitch + ' Hz outside the Minnaert bound ' + expected + ' Hz.',
    );
    assert.ok(rms(played, arrival + 1200, 96) < 0.05 * rms(played, arrival, 96), 'A free pulse must ring down.');
    pitches.push(pitch);
    peaks.push(peak);
  }
  assert.ok(pitches[0] > 1.98 * pitches[1] && pitches[0] < 2.02 * pitches[1]);
  const disposed = await command('dispose');
  assert.deepEqual([...errors, ...disposed.errors], []);
  assert.equal(disposed.validation, null);
  console.log(
    JSON.stringify({ backend, arrival, pitches, peaks, changedPixels, world: first.states.map((state) => state.hash) }),
  );
} finally {
  await close();
}
