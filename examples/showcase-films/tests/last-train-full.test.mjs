// The Last Train full cut's timing (last-train-full.js): every paragraph voiced in its slot, the picture whole from the
// first second to the last, cuts 4 to 8 s, cards inside the house limit and over film, no story moment shown twice, and
// the edit and film files on disk the ones the plan makes. Plain data: no browser, no NAS.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseEdit, parseFilm } from '../../../tools/shot/film.mjs';
import {
  CAMERA_WINDOWS,
  CUE_SECONDS,
  GRAPHIC_SECONDS,
  cutShots,
  fullCut,
  fullCuts,
  fullEdit,
  fullFilm,
} from '../last-train-full.js';
import { storyClockFaults } from '../../../tools/shot/story-clock.mjs';
import { cueSeconds } from '../../../tools/shot/cue-sheet.mjs';

const here = (name) => new URL(`../${name}`, import.meta.url);
const cut = fullCut();
const eps = 1e-6;

test('the edit and film files on disk are the ones last-train-full.js makes (node last-train-full.js --write)', () => {
  assert.deepEqual(JSON.parse(readFileSync(here('last-train-full.edit.json'), 'utf8')), fullEdit(cut));
  assert.deepEqual(JSON.parse(readFileSync(here('last-train-full.film.json'), 'utf8')), fullFilm(cut));
  parseFilm(readFileSync(here('last-train-full.film.json'), 'utf8'));
  parseEdit(readFileSync(here('last-train-full.edit.json'), 'utf8'));
});

test('the full cut runs 19 to 20 minutes and its picture has no gap from 0 to the end', () => {
  assert.ok(cut.seconds >= 19 * 60 && cut.seconds <= 20 * 60, `${cut.seconds} s`);
  let t = 0;
  for (const p of cut.pieces) {
    assert.ok(Math.abs(p.from - t) < eps, `a gap or overlap at ${t} s`);
    t = p.to;
  }
  assert.ok(Math.abs(t - cut.seconds) < eps);
  const edit = fullEdit(cut);
  assert.ok(Math.abs(edit.picture.reduce((s, p) => s + p.to - p.from, 0) - edit.seconds) < eps);
});

test('every paragraph N001 to N069 is voiced once, in order, inside its own pictures, before the next begins', () => {
  assert.equal(cut.narration.length, CUE_SECONDS.length);
  cut.narration.forEach(([file, at], i) => {
    assert.equal(file, `N${String(i + 1).padStart(3, '0')}.wav`);
    const end = at + CUE_SECONDS[i];
    const own = cut.pieces.filter((p) => p.cue === i + 1);
    assert.ok(own.length, `${file} has pictures`);
    assert.ok(own[0].from <= at && end <= own.at(-1).to + eps, `${file} is voiced over its own pictures`);
    if (i + 1 < cut.narration.length) assert.ok(end < cut.narration[i + 1][1], `${file} ends before the next starts`);
  });
});

test('no shot is shorter than 3 s; a film cut runs 4 to 8.5 s unless a card holds it', () => {
  const carded = (p) => cut.cards.some((c) => c.edit[0] < p.to && c.edit[1] > p.from);
  for (const p of cut.pieces) {
    const length = p.to - p.from;
    assert.ok(length >= 3, `${p.kind} at ${p.from} s runs ${length} s`);
    if (p.kind === 'film' && !carded(p))
      assert.ok(length >= 4 && length <= 8.5 + eps, `film at ${p.from} s runs ${length} s`);
  }
});

test('title and chapter cards stay 10 s at most, and every card lies over film', () => {
  for (const c of cut.cards) {
    if (c.card !== 'count') assert.ok(c.to - c.from <= 10 + eps, `${c.card} at ${c.edit[0]} s`);
    for (const p of cut.pieces.filter((p) => p.from < c.edit[1] && p.to > c.edit[0]))
      assert.equal(p.kind, 'film', `the ${c.card} card at ${c.edit[0]} s lies over ${p.kind}`);
  }
  assert.deepEqual(
    cut.cards.filter((c) => c.card === 'chapter').map((c) => c.number),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
});

test('no moment of a camera, graphic or explainer is shown twice, and each lies inside its footage', () => {
  const overlap = (list, what) => {
    const sorted = list.toSorted((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i++)
      assert.ok(sorted[i][0] >= sorted[i - 1][1] - eps, `${what} repeats ${sorted[i][0]} s`);
  };
  const byCamera = new Map();
  for (const c of cut.chapters)
    for (const [a, b, camera = 'story'] of c.spans) byCamera.set(camera, [...(byCamera.get(camera) ?? []), [a, b]]);
  for (const [camera, list] of byCamera) overlap(list, camera);
  const byFootage = new Map();
  for (const p of cut.pieces.filter((p) => p.kind !== 'film')) {
    byFootage.set(p.footage, [...(byFootage.get(p.footage) ?? []), [p.at, p.at + p.to - p.from]]);
    if (p.kind === 'graphic')
      assert.ok(p.at + p.to - p.from <= GRAPHIC_SECONDS[p.footage.slice('last-train-'.length)] + eps);
  }
  for (const [footage, list] of byFootage) overlap(list, footage);
});

test("each shot of the cut is its spans end to end, the shots are the film's chapters in order, and every named camera is one last-train.js has", () => {
  const { cuts } = fullCuts(cut);
  const shots = cutShots(cut);
  for (const c of shots)
    assert.ok(Math.abs(cuts[c.name].reduce((s, [a, b]) => s + b - a, 0) - c.seconds) < eps, c.name);
  assert.ok(Math.abs(shots.reduce((s, c) => s + c.seconds, 0) - cut.filmSeconds) < eps);
  assert.deepEqual(
    shots.map((c) => c.name),
    shots.map((_, i) => `full-${i}`),
    'numbered through the film, as the sound reads them',
  );
  // The chapters' spans are the shots' spans, in order.
  assert.deepEqual(
    shots.flatMap((c) => c.spans),
    cut.chapters.flatMap((c) => c.spans),
  );
  const source = readFileSync(here('last-train.js'), 'utf8');
  for (const camera of Object.keys(CAMERA_WINDOWS)) assert.match(source, new RegExp(`\\n    ${camera}: \\(t`), camera);
});

test('every asset explainer the cut splices in is one the explainer page makes, long enough for what the cut takes', async () => {
  const { EXPLAINERS } = await import('../last-train-explainers.js');
  // Landscape explainers play in the film's valley; only the machine room and the silhouette in the studio.
  assert.deepEqual(
    Object.keys(EXPLAINERS).filter((id) => EXPLAINERS[id].where === 'studio'),
    ['c15-machine-room', 'c16-articulated'],
  );
  assert.ok(Object.values(EXPLAINERS).every((x) => x.where === 'studio' || x.where === 'valley'));
  for (const p of cut.pieces.filter((p) => p.kind === 'explainer')) {
    const id = p.footage.slice('last-train-'.length);
    assert.ok(EXPLAINERS[id], `${p.explainer} (${id}) is wired`);
    assert.ok(
      p.at + p.to - p.from <= EXPLAINERS[id].seconds + eps,
      `${id} runs ${EXPLAINERS[id].seconds} s, the cut takes to ${p.at + p.to - p.from}`,
    );
  }
});

test("C15 ghosts the locomotive's shell and hides only its bogie frames, by train-lod0.glb's own node names", async () => {
  const { C15_HIDE, C15_SHELL, EXPLAINERS, c15Shell } = await import('../last-train-explainers.js');
  // The locomotive's mesh nodes in alpine-railway/train/train-film/train-lod0.glb (2026-12-01).
  const loco = [
    'Loco_Body',
    'Loco_Bogie_F_geo',
    'Loco_Bogie_F_Wheelset1_geo',
    'Loco_Bogie_F_Wheelset2_geo',
    'Loco_Bogie_R_geo',
    'Loco_Bogie_R_Wheelset1_geo',
    'Loco_Bogie_R_Wheelset2_geo',
    'Loco_CabDoor_LF_geo',
    'Loco_CabDoor_LR_geo',
    'Loco_CabDoor_RF_geo',
    'Loco_CabDoor_RR_geo',
    'Loco_insulator_insulator',
    'Loco_louvre_black',
    'Loco_louvre_livL',
    'Loco_Pantograph_F_Arms_geo',
    'Loco_Pantograph_F_geo',
    'Loco_Pantograph_F_Head_geo',
    'Loco_Pantograph_R_Arms_geo',
    'Loco_Pantograph_R_geo',
    'Loco_Pantograph_R_Head_geo',
  ];
  assert.deepEqual(
    loco.filter((n) => C15_SHELL.test(n)),
    [
      'Loco_Body',
      'Loco_CabDoor_LF_geo',
      'Loco_CabDoor_LR_geo',
      'Loco_CabDoor_RF_geo',
      'Loco_CabDoor_RR_geo',
      'Loco_louvre_black',
      'Loco_louvre_livL',
    ],
  );
  assert.deepEqual(
    loco.filter((n) => C15_HIDE.some((p) => p.test(n))),
    ['Loco_Bogie_F_geo', 'Loco_Bogie_R_geo'],
  );
  // Its glass ghosts with it (the GLB's glass primitives sit in Loco_Body and the cab doors), and its shadows are coloured.
  const glass = [
    ['Loco_Body', 'glass'],
    ['Loco_Body', 'glass_ws'],
    ['Loco_Body', 'lens'],
    ['Loco_CabDoor_RF_geo', 'glass'],
  ];
  for (const [node, material] of glass)
    assert.ok(c15Shell({ node: { name: node }, material: { name: material } }), `${node} ${material}`);
  assert.equal(c15Shell({ node: { name: 'Loco_Pantograph_F_Head_geo' }, material: { name: 'carbon' } }), false);
  assert.equal(EXPLAINERS['c15-machine-room'].shadows?.colored, true);
});

test('a re-voiced cue sheet is read in N001 to N069 order, and one missing a paragraph is refused', () => {
  const sheet = CUE_SECONDS.map((seconds, i) => ({ file: `N${String(i + 1).padStart(3, '0')}.wav`, seconds }));
  sheet[55] = { ...sheet[55], seconds: 9.5 };
  const read = cueSeconds(sheet.toReversed(), CUE_SECONDS.length);
  assert.equal(read[55], 9.5);
  assert.deepEqual(read.toSpliced(55, 1), CUE_SECONDS.toSpliced(55, 1));
  assert.throws(() => cueSeconds(sheet.slice(1), CUE_SECONDS.length), /N001/);
  // A re-timed cut is compiled from the lengths it is given, not the stored ones.
  assert.notDeepEqual(fullCut({ cues: read }).narration, cut.narration);
});

test('every chapter runs on one forward story clock: no cut replays a moment another showed', () => {
  // Scott on preview-02 (2026-12-01): the opening minute "jumps all over and seems to be on a loop", every camera
  // restarting the viaduct's 16 s. Only shots with no story in them (timeless, the train hidden) and explainers'
  // placeholders outside the story's window are passed over.
  for (const chapter of cut.chapters) assert.deepEqual(storyClockFaults(chapter.spans), [], chapter.name);
  const marked = cut.chapters.flatMap((c) => c.spans.filter((s) => s[3]));
  for (const [a, , camera, mark] of marked) {
    if (mark.timeless) assert.ok(a >= 1000, `${camera} at ${a} s is timeless outside the free window`);
    else assert.ok(mark.placeholder, `${camera} at ${a} s`);
  }
});

test('the cut is whole frames at 24, 25, 30 and 60 fps: every shot, piece, span and card; chapters a frame from their slots', async () => {
  // On main (41ab5796ee) full-6 ran 115.167 s, 2,764.008 frames at 24 fps, and the shot tool refused it.
  const { frameFaults } = await import('../../../tools/shot/cut-frames.mjs');
  const { CARD_LEAD, CHAPTERS, slotOf } = await import('../last-train-full.js');
  for (const fps of [24, 25, 30, 60]) {
    const c = fullCut({ fps });
    const all = [
      ...c.chapters.map((ch) => ch.seconds),
      ...c.pieces.flatMap((p) => [p.from, p.to, ...(p.at === null || p.at === undefined ? [] : [p.at])]),
      ...c.chapters.flatMap((ch) => ch.spans.map(([a, b]) => b - a)),
      ...c.chapters.flatMap((ch) => ch.cards.flatMap((k) => [k.from, k.to])),
    ];
    assert.deepEqual(frameFaults(all, fps), [], `${fps} fps`);
    let exact = 0;
    for (const [k, ch] of c.chapters.entries()) {
      const chapter = CHAPTERS[k];
      exact +=
        (chapter.lead ? CARD_LEAD : 0) +
        chapter.rows.reduce((s, row) => s + (row[0] === 'tail' ? row[1] : slotOf(row[0])), 0);
      const edited = c.chapters.slice(0, k + 1).reduce((s, x) => s + x.edit, 0);
      assert.ok(
        Math.abs(edited - exact) <= 0.5 / fps + 1e-9,
        `${fps} fps: chapters to ${ch.name} end at ${edited} s, their slots at ${exact} s`,
      );
    }
    const total = CHAPTERS.reduce(
      (s, ch) =>
        s +
        (ch.lead ? CARD_LEAD : 0) +
        ch.rows.reduce((t, row) => t + (row[0] === 'tail' ? row[1] : slotOf(row[0])), 0),
      0,
    );
    assert.ok(
      Math.abs(c.seconds - total) <= 1 / fps + 1e-9,
      `${fps} fps: the cut runs ${c.seconds} s, its slots ${total} s`,
    );
  }
});
