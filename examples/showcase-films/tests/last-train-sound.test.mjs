import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as T from '../last-train-sound-timeline.mjs';

const source = readFileSync(new URL('../last-train.js', import.meta.url), 'utf8');
const film = { cuts: T.filmLiteral(source, 'CUTS'), library: T.filmLiteral(source, 'SHOT_LIBRARY'), cards: T.filmLiteral(source, 'CUT_CARDS') };

test('the sound timeline repeats the timetable, walks and doors of last-train.js exactly', () => {
  // buildTrain keeps these inside itself; if the film changes one, the sound must change with it.
  for (const text of [
    'const STOP = 3462;',
    'run(0, 830, 12),',
    'run(16, forestChainage - 12 * 4.6',
    'run(28, 1070 - 17 * 34, 17),',
    '[102, 10, -12],',
    '[158, 22, 11],',
    'const FRONT_BUFFER = 6.53;',
    'const CAR_A_OFFSET = -15.41;',
    'const forestCamera = [-1087.39, 1311.83, 2091.69];',
    'const WALK_STARTS = [48, 63];',
    'const SHOT6_START = 119;',
    'ramp(time, 113.5, 115.5) * (1 - ramp(time, 155, 157))',
    'speed: 1.05, seed: 3,',
    'speed: 1.15, seed: 5,',
    'speed: 1.15, seed: 11,',
    "const SHOT1 = { position: [-1306.68, 1309.88, 2118.65], target: [-1146.07, 1304.39, 1889.28] };",
  ])
    assert.ok(source.includes(text), `last-train.js no longer has: ${text}`);
  assert.deepEqual(T.STOP, 3462);
  assert.deepEqual(T.WALK_STARTS, [48, 63]);
});

test('the sound follows the edit: film pieces become story spans with their cameras, the rest graphics', () => {
  const edit = JSON.parse(readFileSync(new URL('../last-train-preview-02.edit.json', import.meta.url), 'utf8'));
  const segments = T.segments(edit, film);
  const total = segments.reduce((sum, s) => sum + s.length, 0);
  assert.ok(Math.abs(total - edit.seconds) < 1e-6);
  // The first piece (0 to 88.5 s of the film's preview-02 cut) opens on B3 at story 3 s, then A1 at 6 s.
  assert.deepEqual(
    segments.slice(0, 2).map(({ at, story, camera }) => [at, story, camera]),
    [
      [0, 3, 'B3'],
      [5.5, 6, 'A1'],
    ],
  );
  const graphics = segments.filter((s) => s.kind === 'graphic');
  assert.ok(graphics.every((s) => /^last-train-c\d/.test(s.footage)));
  assert.equal(graphics[0].at, 88.5);
  // A re-cut: the same edit cut short re-times every segment from the film's own cut.
  const short = { ...edit, seconds: 20, picture: [{ footage: 'last-train-preview-02', from: 10, to: 30 }] };
  assert.deepEqual(
    T.segments(short, film).map(({ at, story, camera }) => [at, story, camera]),
    [
      [0, 10.5, 'A1'],
      [0.5, 8, 'B2'],
      [6.5, 1, 'A2'],
      [11.5, 6, 'A2b'],
      [16.5, 11, 'A2'],
    ],
  );
  assert.deepEqual(
    T.editCards(edit, film).map((c) => [c.card, c.from]),
    [
      ['title', 42.5],
      ['chapter', 48],
      ['lower-third', 54],
    ],
  );
});

test('curve squeal follows the radius, and a trackside ear meets the passing train at its offset', () => {
  // A straight line along x past the forest camera, 2.7 m to its side, then a 100 m radius curve.
  const centreline = [];
  for (let i = 0; i < 600; i++) centreline.push([T.FOREST_CAMERA[0] - 700 + 2 * i, 1300, T.FOREST_CAMERA[2] + 2.7]);
  for (let i = 1; i < 100; i++) {
    const a = (2 * i) / 100;
    centreline.push([centreline[599][0] + 100 * Math.sin(a), 1300, centreline[599][2] + 100 * (1 - Math.cos(a))]);
  }
  const track = T.trackInfo({ centreline, spacing: 2, length: 2 * centreline.length, structures: [{ type: 'viaduct', c0: 100, c1: 200 }, { type: 'tunnel', c0: 1070, c1: 1150 }] });
  assert.ok(Math.abs(track.curvature(1300) - 0.01) < 0.0005);
  assert.equal(track.curvature(400), 0);
  assert.equal(T.squealOf(1 / 300), 0);
  assert.equal(T.squealOf(1 / 100), 1);
  assert.equal(track.structure(150), 'viaduct');
  const consist = {
    vehicles: [
      { node: 'Loco', centre_z: 0, length_over_buffers: 13.06, bogie_centres_z: [3.6, -3.6] },
      { node: 'CarA', centre_z: -15.41, length_over_buffers: 17.76, bogie_centres_z: [-9.41, -21.41] },
      { node: 'CarB', centre_z: -33.17, length_over_buffers: 17.76, bogie_centres_z: [-27.17, -39.17] },
    ],
  };
  const train = T.vehicles(consist);
  // The Bo'Bo's two bogies at +-3.6 m, 2.4 m wheelbase each.
  [4.8, 2.4, -2.4, -4.8].forEach((x, i) => assert.ok(Math.abs(train[0].axles[i] - x) < 1e-9));
  const times = T.timetable(track);
  assert.equal(times.forest, 700);
  const ctx = { track, times, train, w: T.walks(train) };
  let closest = Infinity;
  for (let t = 16; t < 28; t += 0.1) closest = Math.min(closest, T.listener(ctx, null, t, 0).distance);
  assert.ok(Math.abs(closest - Math.hypot(2.7, 0.5)) < 1e-6);
  assert.equal(T.listener(ctx, 'A10', 40, 0).inside, 'CarB');
  assert.throws(() => T.listener(ctx, 'Z9', 40, 0), /No listener for the camera Z9/);
  // The full cut: its film is the chapters full-0 to full-8 end to end, and every camera it uses has an ear.
  const full = JSON.parse(readFileSync(new URL('../last-train-full.edit.json', import.meta.url), 'utf8'));
  const segments = T.segments(full, film);
  assert.ok(Math.abs(segments.reduce((sum, s) => sum + s.length, 0) - full.seconds) < 1e-6);
  assert.ok(segments.filter((s) => s.kind === 'film').length > 80);
  for (const s of segments.filter((s) => s.kind === 'film')) assert.ok(T.listener(ctx, s.camera, s.story, s.u).distance > 0, s.camera);
  assert.equal(T.editCards(full, film)[0].card, 'title');
});

test('an effect cut short by its segment keeps only the speed points it still covers, so it renders', async () => {
  const { renderSound } = await import('@margoengine/audio/synthesis');
  // The brake release hiss (2 s, a point at 1.8 s) starting 0.85 s before a segment ends.
  const hiss = T.effectAt({ kind: 'wind', motion: [{ at: 0, speed: 52 }, { at: 1.8, speed: 10 }], exposure: 1, gust: 0 }, 0.15, 0.85);
  assert.deepEqual(hiss.motion, [{ at: 0, speed: 52 }]);
  const sound = renderSound({ duration: 1, sampleRate: 16000, tracks: [{ id: 'fx', events: [hiss] }] });
  assert.ok(sound.channels[0].some(Boolean));
});
