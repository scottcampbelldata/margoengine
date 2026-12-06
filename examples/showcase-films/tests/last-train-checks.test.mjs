// Last Train's documentary re-cut (last-train-checks.js, last-train-full.js): explainers and graphics within 300 s, every
// narration cue that names a fact over pictures that show it, no near-repeat, TV-documentary shot grammar, a probe shot
// for each added run and camera, and a film file whose one-minute review blocks are clean. Plain data except one test,
// which reads the survey's track (the asset library) and so fails when the library is missing, never skips.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkGuestSeconds, guestSeconds } from '../../../tools/shot/guest-cap.mjs';
import { parseFilm, reviewBlocks } from '../../../tools/shot/film.mjs';
import { assetLibraryRoot } from '../../../vite.config.mjs';
import {
  BLOCK_SECONDS,
  CAMERA_WINDOWS,
  PROBES,
  PROBE_SECONDS,
  WINDOWS,
  cutShots,
  fullCut,
  fullEdit,
  fullFilm,
} from '../last-train-full.js';
import { CLAIMS, STYLE, claimFaults, grammarFaults, repeatFaults, storyPieces } from '../last-train-checks.js';
import * as LINE from '../last-train-line.js';

const cut = fullCut();
const here = (name) => new URL(`../${name}`, import.meta.url);

test('explainers and graphics run at most 300 s, in the edit and in the file on disk (film.mjs edit refuses more)', () => {
  const edit = fullEdit(cut);
  assert.ok(guestSeconds(edit) > 0, 'the cut still has its kept explainers and graphics');
  assert.ok(checkGuestSeconds(edit) <= 300);
  assert.ok(checkGuestSeconds(JSON.parse(readFileSync(here('last-train-full.edit.json'), 'utf8'))) <= 300);
  // The ten that stay: c4a, c4f, c5, c6, c8, c12, c14, c13, c2, c17 (Scott, 2026-12-05); every other one is film now.
  const footage = new Set(
    edit.picture.filter((p) => p.explainer !== undefined || p.graphic).map((p) => p.footage.replace('last-train-', '')),
  );
  assert.deepEqual([...footage].sort(), [
    'c12-plough',
    'c13-coal',
    'c14-hydro',
    'c17-clock',
    'c2-gauge',
    'c4a-centring',
    'c4f-arch-stones',
    'c5-arch-collapse',
    'c6-spiral',
    'c8-tunnelling',
  ]);
});

test('every narration cue that names a gradient, a gauge, planting or electrification sits over pictures that show it', () => {
  assert.deepEqual(claimFaults(cut), []);
  // Every claim names cues the cut really has, and the table covers each fact the brief names.
  assert.deepEqual(
    [...new Set(CLAIMS.flatMap((c) => c.cues))].sort((a, b) => a - b),
    [8, 9, 10, 12, 13, 14, 47, 51, 55, 57],
  );
});

test('the claim table fails a cut that puts the gradient over a still-free shot, an interior or the wrong grade (planted defects)', () => {
  const planted = (mutate) => {
    const copy = structuredClone(cut);
    const flat = copy.chapters.flatMap((c) => c.spans);
    const pieces = copy.pieces.filter((p) => p.kind !== 'graphic');
    mutate(flat, pieces);
    return claimFaults(copy);
  };
  const first = (pieces, cue) => pieces.findIndex((p) => p.cue === cue);
  assert.ok(
    planted((s, p) => {
      s[first(p, 8)][2] = 'A10';
    }).some((f) => /never-more-than-35: cue 8 A10/.test(f)),
    'an interior over cue 8',
  );
  assert.ok(
    planted((s, p) => {
      const k = first(p, 8);
      s[k][0] += 8000;
      s[k][1] += 8000;
    }).length > 0,
    'cue 8 off its window',
  );
  assert.ok(
    planted((s, p) => {
      const k = first(p, 13);
      s[k][0] = 2000;
      s[k][1] = 2006;
      s[k][2] = 'A4w';
    }).some((f) => /steeper-than-gotthard/.test(f)),
    'the Gotthard line over the 34 per mille climb',
  );
  assert.ok(
    planted((s, p) => {
      const k = first(p, 47);
      s[k][0] = 2000;
      s[k][1] = 2006;
    }).some((f) => /planting/.test(f)),
    'planting off the forest',
  );
  assert.ok(
    planted((s, p) => {
      const k = first(p, 55);
      s[k][2] = 'A4';
    }).some((f) => /electrification/.test(f)),
    'a camera that shows no wire over cue 55',
  );
  assert.ok(
    planted((s, p) => {
      const k = first(p, 8);
      s[k][3] = { placeholder: true };
    }).some((f) => /not a shot of the story/.test(f)),
    'a placeholder over cue 8',
  );
  assert.ok(claimFaults(cut, [{ id: 'x', cues: [999], cameras: ['A4'] }]).length > 0, 'a cue the cut does not have');
});

test('the line is as steep where the narration says it is: the profile, the chainage model and the claimed grades match the survey', () => {
  const library = assetLibraryRoot();
  const file = join(library, 'alpine-railway/valley/valley-film/track-centreline.json');
  assert.ok(existsSync(file), `the survey's track is missing at ${file}; point MARGO_ASSETS at the asset library`);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(data.profile, LINE.PROFILE, 'the survey profile is the one last-train-line.js carries');
  // The narration's 35 per mille is true of 3530 to 4180 m (34.3) and not of the first 850 m (36.5).
  assert.ok(LINE.gradeAt(3800) > 33 && LINE.gradeAt(3800) < 35 && LINE.gradeAt(300) > 36 && LINE.gradeAt(300) < 37);
  const track = LINE.line(data);
  // RailTrack.grade (the engine's grade query) reads the same grades from the real curve.
  const per = (c) => 1000 * track.grade(track.distanceAt(c), 100);
  for (const c of [200, 500, 3600, 3800, 4000])
    assert.ok(Math.abs(per(c) - LINE.gradeAt(c)) < 3, `grade at ${c} m: ${per(c)} against ${LINE.gradeAt(c)}`);
  // The film's steady-run chainage model is the timetable's own, window by window, to 5 m (the repeat check works to 25 m).
  const times = LINE.timetable(track);
  assert.equal(Math.round(times.forest), LINE.FOREST_CHAINAGE);
  for (const [name, [from, to]] of Object.entries(WINDOWS))
    if ((!['free', 'pullin', 'station'].includes(name) && from < 1000) || LINE.STORY_RUNS.some((r) => r.name === name))
      for (const t of [from, (from + to) / 2, to])
        assert.ok(
          Math.abs(times.front(t) - LINE.frontChainage(t)) < 5,
          `${name} at ${t} s: ${times.front(t)} against ${LINE.frontChainage(t)}`,
        );
  // The forest band the planting claim uses stands where the survey's mask does: nothing above 900 m.
  assert.ok(
    data.structures.some((s) => s.type === 'tunnel' && s.c0 > 1000),
    'the tunnel starts above the forest',
  );
});

test('no near-repeat: the same camera never comes back over the same stretch of line, from any run', () => {
  assert.deepEqual(repeatFaults(cut), []);
  // A planted repeat from another run: A2c over the viaduct from the cold open's run, where the 'air' run's A2c already was.
  const copy = structuredClone(cut);
  const last = copy.chapters.at(-1);
  last.spans.push([212, 217.5, 'A2c']);
  copy.pieces.push({ cue: 99, kind: 'film', from: 9999, to: 10004.5 });
  assert.ok(
    repeatFaults(copy).some((f) => /^A2c /.test(f)),
    'the same camera over the same chainage in another run',
  );
  // Inside the train an interior camera serves a window once.
  const twice = structuredClone(cut);
  twice.chapters.at(-1).spans.push([2850, 2856, 'A10'], [2860, 2866, 'A10']);
  twice.pieces.push(
    { cue: 99, kind: 'film', from: 9999, to: 10005 },
    { cue: 99, kind: 'film', from: 10005, to: 10011 },
  );
  assert.ok(repeatFaults(twice).some((f) => /A10 /.test(f)));
});

test('documentary grammar: every film shot runs 4 to 8.5 s and neighbours change lens, height or side; no shot stands still', () => {
  assert.deepEqual(grammarFaults(cut), []);
  // Every named camera of a film piece has a style, and its windows are real.
  for (const camera of Object.keys(CAMERA_WINDOWS))
    for (const w of CAMERA_WINDOWS[camera]) assert.ok(WINDOWS[w], `${camera} names window ${w}`);
  const planted = structuredClone(cut);
  const flat = planted.chapters.flatMap((c) => c.spans);
  const k = storyPieces(planted).findIndex((p) => p.camera === 'S1' && p.real);
  flat[k + 1][2] = 'S1';
  assert.ok(
    grammarFaults(planted).some((f) => /S1 then S1/.test(f)),
    'the same camera twice in a row',
  );
  // The new cameras are all in the style table.
  for (const camera of ['S1', 'S2', 'W1', 'W2', 'P1', 'H1', 'L1', 'M1', 'V2w', 'V2u', 'V2c', 'V3w', 'V3c'])
    assert.ok(STYLE[camera], camera);
  // A moving camera: every added camera in last-train.js reads its seconds into the span (u) or the train's moving front.
  // Its body may start on the next line, where the formatter wraps a long arrow (697010e31b).
  const source = readFileSync(here('last-train.js'), 'utf8');
  for (const camera of ['S1', 'S2', 'W1', 'W2', 'P1', 'H1', 'L1', 'M1', 'V2w', 'V2u', 'V2c', 'V3w', 'V3c']) {
    const line = source.match(new RegExp(`\\n    ${camera}: \\(t, frames, u\\) =>\\s+[^\\n]+`))?.[0];
    assert.ok(line, `${camera} takes (t, frames, u)`);
  }
});

test('every added run and camera has a six-second probe shot in the film file, inside its window, outside the cut', () => {
  const film = parseFilm(readFileSync(here('last-train-full.film.json'), 'utf8'));
  assert.deepEqual(film, parseFilm(JSON.stringify(fullFilm(cut))));
  const names = new Set(film.shots.map((s) => s.name)),
    inCut = new Set(film.cut.map((c) => c.shot));
  for (const [name, camera, window, at] of PROBES) {
    const shot = film.shots.find((s) => s.name === `probe-${name}`);
    assert.ok(
      shot && shot.seconds === PROBE_SECONDS && shot.proofAt === PROBE_SECONDS / 2,
      `probe-${name} is declared`,
    );
    assert.ok(!inCut.has(shot.name), `${shot.name} is not in the cut`);
    assert.ok(
      CAMERA_WINDOWS[camera].includes(window) && WINDOWS[window][0] <= at && at + PROBE_SECONDS <= WINDOWS[window][1],
      `${name} lies in ${camera}'s window ${window}`,
    );
  }
  assert.ok(names.size === film.shots.length);
  const cameras = new Set(PROBES.map((p) => p[1]));
  for (const camera of ['S1', 'S2', 'W1', 'W2', 'P1', 'H1', 'L1', 'M1', 'V2w', 'V2u', 'V2c', 'V3w', 'V3c'])
    assert.ok(cameras.has(camera), `${camera} has a probe`);
  // Each added run has a probe inside its seconds.
  for (const run of LINE.STORY_RUNS)
    assert.ok(
      PROBES.some(([, , , at]) => at >= run.start && at + PROBE_SECONDS <= run.start + run.seconds),
      `run ${run.name} has a probe`,
    );
  // The last-train.js page plays them: CUTS has every probe cut.
  const source = readFileSync(here('last-train-cuts.js'), 'utf8');
  assert.match(source, /fullCuts\(\)/);
});

test("film.mjs plan's one-minute blocks are clean: a block renders about one shot, never a whole chapter", () => {
  const film = fullFilm(cut);
  const blocks = reviewBlocks(film, 24);
  assert.equal(blocks.length, Math.ceil(cut.filmSeconds / BLOCK_SECONDS));
  for (const b of blocks) assert.ok(b.cut.length <= 3, `block ${b.number} has ${b.cut.length} shots`);
  for (const s of cutShots(cut)) assert.ok(s.seconds <= BLOCK_SECONDS + 9, `${s.name} runs ${s.seconds} s`);
  // A card never straddles two shots.
  for (const s of cutShots(cut))
    for (const c of s.cards) assert.ok(c.from >= -1e-6 && c.to <= s.seconds + 1e-6, `${c.card} stays inside ${s.name}`);
});
