import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { editCards, editSegments } from '../../../tools/shot/story-clock.mjs';
import * as T from '../last-train-sound-timeline.mjs';
import * as LINE from '../last-train-line.js';

const source = readFileSync(new URL('../last-train.js', import.meta.url), 'utf8');
const film = T.FILM;

test('the sound timeline repeats the walks and doors of last-train.js exactly, and shares its line and timetable', () => {
  // The line, timetable and consist are last-train-line.js's, imported by both; buildTrain keeps the walks and doors
  // inside itself, so if the film changes one, the sound must change with it.
  assert.ok(
    source.includes("from './last-train-line.js';"),
    'last-train.js no longer takes its line and timetable from last-train-line.js',
  );
  for (const text of [
    'const WALK_STARTS = [48, 63];',
    'const SHOT6_START = 119;',
    'ramp(time, 113.5, 115.5) * (1 - ramp(time, 155, 157))',
    'speed: 1.05, seed: 3,',
    'speed: 1.15, seed: 5,',
    'speed: 1.15, seed: 11,',
    'const SHOT1 = { position: [-1306.68, 1309.88, 2118.65], target: [-1146.07, 1304.39, 1889.28] };',
  ])
    assert.ok(source.includes(text), `last-train.js no longer has: ${text}`);
  assert.deepEqual(T.STOP, 3462);
  assert.deepEqual(T.WALK_STARTS, [48, 63]);
});

test('the sound follows the edit: film pieces become story spans with their cameras, the rest graphics', () => {
  const edit = JSON.parse(readFileSync(new URL('../last-train-preview-02.edit.json', import.meta.url), 'utf8'));
  const segments = editSegments(edit, film);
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
    editSegments(short, film).map(({ at, story, camera }) => [at, story, camera]),
    [
      [0, 10.5, 'A1'],
      [0.5, 8, 'B2'],
      [6.5, 1, 'A2'],
      [11.5, 6, 'A2b'],
      [16.5, 11, 'A2'],
    ],
  );
  assert.deepEqual(
    editCards(edit, film).map((c) => [c.card, c.from]),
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
  const track = T.line({
    centreline,
    spacing: 2,
    length: 2 * centreline.length,
    structures: [
      { type: 'viaduct', c0: 100, c1: 200 },
      { type: 'tunnel', c0: 1070, c1: 1150 },
    ],
  });
  // Turning from +x towards +z is to the right (+x forward, +y up): negative curvature.
  assert.ok(Math.abs(track.curvature(track.distanceAt(1300)) + 0.01) < 0.0005);
  assert.ok(Math.abs(track.curvature(track.distanceAt(400))) < 1e-12);
  assert.equal(T.squealOf(1 / 300), 0);
  assert.equal(T.squealOf(1 / 100), 1);
  assert.equal(track.structureAt(track.distanceAt(150)).type, 'viaduct');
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
  assert.ok(Math.abs(times.forest - 700) < 1e-6);
  const ctx = { track, times, train, w: T.walks(train) };
  let closest = Infinity;
  for (let t = 16; t < 28; t += 0.1) closest = Math.min(closest, T.listener(ctx, null, t, 0).distance);
  assert.ok(Math.abs(closest - Math.hypot(2.7, 0.5)) < 1e-6);
  assert.equal(T.listener(ctx, 'A10', 40, 0).inside, 'CarB');
  assert.throws(() => T.listener(ctx, 'Z9', 40, 0), /No listener for the camera Z9/);
  // The full cut: its film is the chapters full-0 to full-8 end to end, and every camera it uses has an ear.
  const full = JSON.parse(readFileSync(new URL('../last-train-full.edit.json', import.meta.url), 'utf8'));
  const segments = editSegments(full, film);
  assert.ok(Math.abs(segments.reduce((sum, s) => sum + s.length, 0) - full.seconds) < 1e-6);
  assert.ok(segments.filter((s) => s.kind === 'film').length > 80);
  for (const s of segments.filter((s) => s.kind === 'film'))
    assert.ok(T.listener(ctx, s.camera, s.story, s.u).distance > 0, s.camera);
  assert.equal(editCards(full, film)[0].card, 'title');
});

test('the sound reads the cuts the picture plays (last-train-cuts.js), with the numbers it had before the move', () => {
  // The full edit's pair was re-recorded for the documentary re-cut (2026-12-05); the preview-02 pair is as recorded at 80dad254ba, when the sound evaluated last-train.js's source text (filmLiteral) and split the edits
  // itself; tools/shot/story-clock.mjs editSegments and editCards must give the same segments and cards.
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const recorded = {
    'last-train-full.edit.json': [
      'd2970aea0203960e5d824c709232f5f8918160f39a3c9a687ae3096decc8f4da',
      '5182da7c95ac3347bf026c7eea17d9e513eca2e48cdbee96f69f842249b9eb62',
    ],
    'last-train-preview-02.edit.json': [
      '078cffd28e84f7e6c683d0c79f9bcb02f9eb598c8be14cecac3862d2fc0ebc54',
      '1d7300dfe697052f73e6c69d7d4985dba59eb266b7f68bb0cb1bccd131f6eab8',
    ],
  };
  for (const [name, [segments, cards]] of Object.entries(recorded)) {
    const edit = JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
    assert.equal(digest(editSegments(edit, film)), segments, name);
    assert.equal(digest(editCards(edit, film)), cards, name);
  }
  assert.ok(!source.includes('export const CUTS = {'), 'the cuts live in last-train-cuts.js, not in the page');
});

test('picture and sound read one run state: the same line and timetable, the same answers every frame', () => {
  // One source of truth: both take the track, the runs and the consist from last-train-line.js (@margoengine/cinematic/
  // rail), and neither keeps its own copy of the run profile, the track sampling or the structure lookup.
  const timeline = readFileSync(new URL('../last-train-sound-timeline.mjs', import.meta.url), 'utf8');
  for (const [name, text] of [
    ['last-train.js', source],
    ['last-train-sound-timeline.mjs', timeline],
  ])
    for (const copy of [
      'function run(',
      'function railway(',
      'function trackInfo(',
      'const smooth =',
      'structure: (c)',
    ])
      assert.ok(!text.includes(copy), `${name} keeps its own ${copy}`);
  assert.ok(
    /import \{[^}]*\bline\b[^}]*\btimetable\b[^}]*\} from '\.\/last-train-line\.js'/.test(source),
    'last-train.js takes line and timetable from last-train-line.js',
  );
  assert.equal(T.line, LINE.line);
  assert.equal(T.timetable, LINE.timetable);
  assert.equal(T.vehicles, LINE.vehicles);
  // A made-up line with survey gaps, a curve and a tunnel: what the picture asks (last-train.js buildTrain) and what the
  // sound asks (last-train-sound.mjs) at every frame of every run agree exactly.
  const centreline = [];
  for (let i = 0, x = LINE.FOREST_CAMERA[0] - 900, z = LINE.FOREST_CAMERA[2] + 2.7; i < 2200; i++) {
    centreline.push([x, 1300 + 0.01 * i, z]);
    const step = i % 400 === 7 ? 2.9 : 2,
      turn = i > 1500 && i < 1700 ? 0.012 : 0;
    x += step * Math.cos(turn * (i - 1500));
    z += step * Math.sin(turn * (i - 1500));
  }
  const data = {
    centreline,
    spacing: 2,
    length: 4400,
    structures: [
      { type: 'tunnel', c0: 1070, c1: 1555 },
      { type: 'viaduct', c0: 849, c1: 1036 },
    ],
    station: { platform_chainage: [3380, 3520] },
  };
  const consist = {
    vehicles: [
      { node: 'Loco', centre_z: 0, length_over_buffers: 13.06, bogie_centres_z: [3.6, -3.6] },
      { node: 'CarA', centre_z: -15.41, length_over_buffers: 17.76, bogie_centres_z: [-9.41, -21.41] },
      { node: 'CarB', centre_z: -33.17, length_over_buffers: 17.76, bogie_centres_z: [-27.17, -39.17] },
    ],
  };
  const picture = { track: LINE.line(data), train: LINE.vehicles(consist) },
    sound = { track: T.line(data), train: T.vehicles(consist) };
  picture.times = LINE.timetable(picture.track);
  sound.times = T.timetable(sound.track);
  const A = picture.train.findIndex((v) => v.name === 'CarA');
  let frames = 0;
  for (let t = 0; t < 1010; t += 1 / 24, frames++) {
    // The picture places car A by distance; the sound by its centre's chainage.
    const p = picture.times.distance(t) + picture.train[A].rail.origin;
    const d = sound.track.distanceAt(sound.times.centre(sound.train[A], t));
    assert.equal(sound.times.front(t), picture.times.front(t));
    assert.equal(sound.times.speed(t), picture.times.speed(t));
    assert.ok(Math.abs(d - p) < 1e-9, `car A at ${t} s: ${d} against ${p}`);
    assert.equal(
      sound.track.curvature(sound.times.distance(t) + sound.train[A].rail.origin),
      picture.track.curvature(p),
    );
    assert.equal(sound.track.structureAt(d)?.type, picture.track.structureAt(p)?.type);
  }
  assert.ok(frames > 24000);
});
