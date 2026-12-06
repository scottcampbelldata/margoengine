// Last Train's documentary re-cut, checked as data (engine-free, Node): the claim-to-picture table (a narration cue that
// names a fact sits over pictures that show it), near-repeats (the same camera over the same stretch of line twice, even
// from another run), the shot grammar (wide, medium and detail; lens, height and side varied between neighbours) and
// the probe shots (every added run and camera has a short shot to render first). Scott, 2026-12-05.
import { CAMERA_WINDOWS, STORY, WINDOWS } from './last-train-full.js';
import { PROFILE, frontChainage, gradeAt } from './last-train-line.js';

/** Cameras that show the inside of the train: they carry no landscape, so they are limited by use, not by chainage. */
export const INTERIOR = new Set(['A8c', 'A9', 'A10', 'A10r', 'A11', 'A12', 'A14', 'B13', 'B3']);
/** The cameras of the station walk (chapter eight): one continuous scene on foot. */
const STATION = new Set(['A18', 'A19', 'A20', 'B12']);
/** How often an interior camera may serve the film, and how often in one window (a repeat is the same seat twice). */
export const INTERIOR_USES = 3;
/** Metres either side of a piece's stretch of line inside which the same camera may not come again. */
export const REPEAT_MARGIN = 25;

/**
 * Each camera's look as [lens, height, side]: lens `long` under 35 degrees, `normal` to 48, `wide` over; height `low`
 * under 1.5 m, `eye` to 6 m, `high` above; side `valley`, `uphill`, `ahead` (head-on), `under`, `on` (on the train) or the
 * seat inside (`corridor`, `seated`, `saloon`, `rear`, `curtain`, `macro`, `window`, `table`). A cut between two neighbours
 * changes at least two of the three (one, the side, between two inside shots).
 */
export const STYLE = {
  A1: ['normal', 'eye', 'deck'],
  A1b: ['long', 'high', 'gorge'],
  A2: ['normal', 'low', 'arches'],
  A2b: ['normal', 'low', 'uphill'],
  A2c: ['normal', 'low', 'valley'],
  B1: ['normal', 'high', 'drone'],
  B1b: ['normal', 'high', 'rise'],
  B2: ['wide', 'low', 'under'],
  B3: ['wide', 'eye', 'on'],
  A3: ['normal', 'low', 'edge'],
  A4: ['normal', 'eye', 'broadside'],
  A4w: ['long', 'high', 'far'],
  A5: ['long', 'eye', 'close'],
  A6: ['normal', 'low', 'rail'],
  B5: ['normal', 'high', 'roof'],
  B7: ['normal', 'eye', 'uphill'],
  B10: ['normal', 'high', 'aerial'],
  B4: ['normal', 'eye', 'portal'],
  B4x: ['normal', 'eye', 'exit'],
  B12: ['normal', 'eye', 'ahead'],
  S1: ['long', 'eye', 'distant'],
  S2: ['normal', 'high', 'crane'],
  W1: ['wide', 'low', 'wheels'],
  W2: ['normal', 'low', 'bogie'],
  P1: ['normal', 'low', 'wire'],
  H1: ['normal', 'low', 'ahead'],
  L1: ['wide', 'low', 'rails'],
  M1: ['long', 'high', 'bank'],
  V2w: ['long', 'high', 'gorge'],
  V2u: ['wide', 'low', 'under'],
  V2c: ['normal', 'high', 'rise'],
  V3w: ['normal', 'eye', 'gorge'],
  V3c: ['normal', 'high', 'rise'],
  A18: ['normal', 'eye', 'chapel'],
  A19: ['normal', 'eye', 'chalet'],
  A20: ['normal', 'eye', 'platform'],
  A8c: ['normal', 'eye', 'corridor'],
  A9: ['normal', 'eye', 'seated'],
  A10: ['normal', 'eye', 'saloon'],
  A10r: ['normal', 'eye', 'rear'],
  A11: ['normal', 'eye', 'curtain'],
  A12: ['normal', 'low', 'macro'],
  A14: ['normal', 'eye', 'window'],
  B13: ['normal', 'eye', 'table'],
};

/**
 * What a narration cue says and what must be on screen over it: every film piece of the cue is from one of `windows`
 * through one of `cameras`; `grade` bounds the line's grade (per mille, the design profile) under the train there;
 * `forest` that the train is where the survey's forest mask stands (0 to 900 m); `graphic` that the cue is a graphic.
 * The gradient rows are the line's own: the survey's profile climbs 36.5 per mille from 0 to 850 m and 34.3 from 3530 m.
 */
export const CLAIMS = [
  // Cue 8: "never more than thirty-five metres for every kilometre": the 34 per mille climb above the station.
  {
    id: 'never-more-than-35',
    cues: [8],
    windows: ['grade'],
    cameras: ['S1', 'S2', 'A4w'],
    grade: { min: 30, max: 35 },
  },
  // Cue 9: "wheels, rails and gravity": the driving wheels on the rail, on that climb.
  { id: 'adhesion', cues: [9], windows: ['grade'], cameras: ['A5', 'W1', 'A6'], grade: { min: 30, max: 35 } },
  // Cue 10: "rails one metre apart": the rails seen close, at rail level, head-on, or under the wheel.
  { id: 'metre-gauge', cues: [10], windows: ['grade'], cameras: ['L1', 'H1', 'W2'] },
  // Cue 12: the gauge graphic stays.
  { id: 'gauge-graphic', cues: [12], graphic: 'last-train-c2-gauge' },
  // Cue 13: "steeper than the Gotthard" (about 26 per mille at most): the 36.5 per mille climb.
  { id: 'steeper-than-gotthard', cues: [13], windows: ['climb36'], cameras: ['A4w', 'S1'], grade: { min: 26.5 } },
  // Cue 14: "in the air, and inside the mountain": the viaduct, and the mouth of the tunnel.
  { id: 'air-and-mountain', cues: [14], windows: ['air', 'portal'], cameras: ['A1b', 'A2c', 'B1b', 'M1'] },
  // Cue 47: the 149,000 seedlings along the line: the train on the stretch the forest mask covers.
  { id: 'planting', cues: [47], windows: ['climb36'], cameras: ['S2', 'L1', 'A4w'], forest: true },
  // Cues 51, 55, 57: the wire and the pantograph, in view.
  { id: 'electrification', cues: [51, 55, 57], cameras: ['B5', 'P1', 'H1'] },
];
/** Where the survey's forest mask stands along the line (density 0.25 or more within 60 m of the track), chainage metres. */
export const FOREST_BAND = [100, 900];

/**
 * The cut's picture pieces joined to their story spans: `{ cue, kind, camera, span: [from, to], windows, real }` for
 * every film and explainer piece (a graphic has no story). `real` is a film piece that shows the story (no placeholder,
 * no timeless shot of the free window); `windows` the windows that hold the span.
 */
export function storyPieces(cut) {
  const spans = cut.chapters.flatMap((c) => c.spans.map((s, i) => ({ s, chapter: c.name, first: i === 0 })));
  const pieces = cut.pieces.filter((p) => p.kind !== 'graphic');
  if (pieces.length !== spans.length) throw new RangeError(`${pieces.length} pieces but ${spans.length} story spans`);
  return pieces.map((p, i) => {
    const [from, to, camera, mark] = spans[i].s,
      windows = camera
        ? CAMERA_WINDOWS[camera].filter((w) => WINDOWS[w][0] <= from + 1e-6 && to <= WINDOWS[w][1] + 1e-6)
        : [],
      story =
        camera === undefined ? Object.entries(STORY).find(([, r]) => r[0] <= from && to <= r[1] + 1e-6)?.[0] : null;
    return {
      cue: p.cue,
      kind: p.kind,
      camera: camera ?? story,
      span: [from, to],
      windows,
      real: p.kind === 'film' && !mark,
      chapter: spans[i].chapter,
      edit: [p.from, p.to],
    };
  });
}

/** The line's chainage stretch a story span shows: the front at its start and end. */
const stretch = ([a, b]) => [frontChainage(a), frontChainage(b)].sort((x, y) => x - y);

/** Every claim a cut breaks: one line each. */
export function claimFaults(cut, claims = CLAIMS) {
  const pieces = storyPieces(cut),
    faults = [];
  for (const claim of claims)
    for (const cue of claim.cues) {
      const own = pieces.filter((p) => p.cue === cue);
      const graphics = cut.pieces.filter((p) => p.cue === cue && p.kind === 'graphic');
      if (claim.graphic) {
        if (!graphics.length || graphics.some((g) => g.footage !== claim.graphic))
          faults.push(`${claim.id}: cue ${cue} is not ${claim.graphic}`);
        continue;
      }
      if (!own.length) faults.push(`${claim.id}: cue ${cue} has no picture of the claim`);
      for (const p of own) {
        const at = `${claim.id}: cue ${cue} ${p.camera} at story ${p.span[0].toFixed(1)}`;
        if (!p.real) faults.push(`${at} is not a shot of the story`);
        if (claim.cameras && !claim.cameras.includes(p.camera))
          faults.push(`${at} is not one of ${claim.cameras.join(', ')}`);
        if (claim.windows && !p.windows.some((w) => claim.windows.includes(w)))
          faults.push(`${at} is in ${p.windows.join('/') || 'no window'}, not ${claim.windows.join('/')}`);
        const [c0, c1] = stretch(p.span);
        if (claim.grade)
          for (const c of [c0, (c0 + c1) / 2, c1]) {
            const g = gradeAt(c);
            if (g < (claim.grade.min ?? -Infinity) || g > (claim.grade.max ?? Infinity))
              faults.push(
                `${at} stands on ${g.toFixed(1)} per mille at ${c.toFixed(0)} m, outside ${claim.grade.min ?? '-'} to ${claim.grade.max ?? '-'}`,
              );
          }
        if (claim.forest && (c0 < FOREST_BAND[0] || c1 > FOREST_BAND[1]))
          faults.push(
            `${at} runs ${c0.toFixed(0)} to ${c1.toFixed(0)} m, outside the forest (${FOREST_BAND.join(' to ')} m)`,
          );
      }
    }
  return faults;
}

/**
 * Near-repeats: an outside camera twice over line within REPEAT_MARGIN metres of the same stretch (from any run, since the
 * chainage is the line's), and an inside camera twice in one window or more than INTERIOR_USES times in the film.
 */
export function repeatFaults(cut) {
  const faults = [],
    byCamera = new Map();
  for (const p of storyPieces(cut))
    if (p.real && p.camera in STYLE) byCamera.set(p.camera, [...(byCamera.get(p.camera) ?? []), p]);
  for (const [camera, list] of byCamera) {
    if (INTERIOR.has(camera)) {
      if (list.length > INTERIOR_USES) faults.push(`${camera} serves ${list.length} pieces, at most ${INTERIOR_USES}`);
      const seen = new Set();
      for (const p of list)
        for (const w of p.windows.slice(0, 1)) {
          if (seen.has(w)) faults.push(`${camera} shows window ${w} twice (story ${p.span[0].toFixed(1)})`);
          seen.add(w);
        }
      continue;
    }
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const [a0, a1] = stretch(list[i].span),
          [b0, b1] = stretch(list[j].span);
        if (a0 - REPEAT_MARGIN < b1 + REPEAT_MARGIN && b0 - REPEAT_MARGIN < a1 + REPEAT_MARGIN)
          faults.push(
            `${camera} at story ${list[i].span[0].toFixed(1)} and ${list[j].span[0].toFixed(1)} shows ${a0.toFixed(0)}-${a1.toFixed(0)} m and ${b0.toFixed(0)}-${b1.toFixed(0)} m of line`,
          );
      }
  }
  return faults;
}

/** Shot grammar: neighbouring film pieces differ in lens, height or side (two of three; the side between inside shots). */
export function grammarFaults(cut) {
  const faults = [],
    film = storyPieces(cut).filter((p) => p.kind === 'film');
  for (const p of film)
    if (p.camera && !(p.camera in STYLE) && !(p.camera in STORY)) faults.push(`no style for camera ${p.camera}`);
  for (let i = 1; i < film.length; i++) {
    const a = film[i - 1],
      b = film[i];
    if (a.edit[1] !== b.edit[0] || !STYLE[a.camera] || !STYLE[b.camera]) continue;
    // Between the train's inside and its outside the change is the biggest there is (counted as two); the station walk
    // (one continuous scene on foot) and two inside shots need only a different side.
    const ia = INTERIOR.has(a.camera),
      ib = INTERIOR.has(b.camera),
      walk = STATION.has(a.camera) && STATION.has(b.camera),
      differ = ia !== ib ? 2 : STYLE[a.camera].filter((v, k) => v !== STYLE[b.camera][k]).length;
    if (a.camera === b.camera || (ia && ib) || walk ? STYLE[a.camera][2] === STYLE[b.camera][2] : differ < 2)
      faults.push(
        `${a.camera} then ${b.camera} at edit ${b.edit[0].toFixed(1)} s differ in ${differ} of lens, height and side`,
      );
  }
  return faults;
}

export { PROFILE };
