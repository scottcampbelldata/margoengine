// Last Train, the full cut: all 69 narration paragraphs (the NAS's narration/cue_sheet.json, N001 to N069) with the
// picture script.md's Picture column gives each, cut every 4 to 8 s. Engine-free, so the edit's timing is tested in
// Node (tests/last-train-full.test.mjs); last-train.js plays its film spans (CUTS['full-<k>']) and cards, and
//   node examples/showcase-films/last-train-full.js --write
// writes the two files the renders use: last-train-full.edit.json (tools/shot/film.mjs edit: film, graphics and explainer
// footage in order, narration at its times) and last-train-full.film.json (tools/shot/film.mjs: one cached shot per
// chapter, assembled into last-train-full.mp4).
//
// A piece of a paragraph's picture is one of:
//   'A4' or 'A4/climb'  a film camera (last-train.js CAMERAS, or the story's own camera for the STORY names) over the
//                       next unused seconds of one of its story windows (WINDOWS; the camera's first by default), so no
//                       story moment of a camera is ever shown twice;
//   'c3-map@19'         a graphic's footage (last-train-graphics.js) from that second;
//   'C8@25~A10/tunnel'  an asset explainer's footage (last-train-explainers.js) from that second ('@+': on from where
//                       its last piece ended), with the film shot
//                       that stands in for it until its footage is rendered (the mix uses it when the explainer's file
//                       is missing: a placeholder, named as one in the edit).
// A trailing '*2' weights a piece; a paragraph's pieces share its slot by weight.

import { splitFrames, toFrames } from '../../tools/shot/cut-frames.mjs';

/**
 * Seconds of each voiced paragraph N001 to N069, as the NAS's narration/cue_sheet.json gives them. After a re-voicing,
 * `node examples/showcase-films/last-train-full.js --write --cues=<cue_sheet.json>` rewrites this list and the files.
 */
export const CUE_SECONDS = [
  6.96, 8.24, 11.58, 8.39, 5.16, 19.69, 10.42, 19.43, 17.22, 22.73, 15.23, 30.05, 7.68, 20.64, 20.09, 16.82, 11.27, 18.81,
  12.55, 14.11, 14.71, 16.07, 23.53, 14.98, 9.86, 13.81, 11.79, 18.26, 9.72, 15.7, 8.22, 5.99, 23.73, 14.75, 16.25, 12.58,
  14.98, 18.45, 9.23, 14.47, 23.84, 7.71, 11.94, 5.07, 16.95, 8.99, 11.51, 23.05, 22.62, 13.11, 12.9, 21.29, 4.8, 14.53,
  21.46, 11.67, 23.82, 26.89, 14.46, 8.9, 26.52, 13.23, 13.91, 17.11, 7.19, 21.66, 16.82, 14.35, 4.63,
];
/** The film's frame rate: the edit is compiled in whole frames of it (tools/shot/cut-frames.mjs). */
export const FPS = 24;
/** Each paragraph's slot: its voice and a breath after it (to the half second); the voice starts LEAD into the slot. */
export const BREATH = 1.2,
  LEAD = 0.4;
/** A chapter card's own moving shot before the chapter's first paragraph, seconds. */
export const CARD_LEAD = 5;

/** Story-clock windows (last-train.js: the runs and the tunnel), each inside one run and one light state. */
export const WINDOWS = {
  viaduct: [0, 16], // run 1: over the gorge viaduct
  forest: [16, 28], // run 2: past the forest edge
  climb: [28, 62], // run 3 in daylight, climbing to the tunnel
  approach: [44, 62], // run 3, the train nearing the tunnel's lower portal (chainage 1070 at 62 s)
  tunnel: [62.5, 90], // run 3 in the tunnel (chainage 1070 to 1555), the lamps on
  exit: [90.5, 100], // run 3 out of the upper portal, daylight again
  pullin: [100, 113], // the arrival: braking along the platform to the stop
  station: [116, 180], // standing at Lärchenegg, then leaving
  // Runs built for one chapter's sequence (last-train.js RUNS).
  crossing: [200, 253], // the cold open: car A rolls onto the gorge viaduct, the tail enters the tunnel
  line: [300, 361], // chapter one: the approach to the forest edge, past it and onto the viaduct
  mountain: [600, 680], // chapter four: into the lower portal, through the tunnel at 6.3 m/s, out of the upper one
  golden: [700, 840], // chapters two and seven: daylight past the upper portal, over the second and third viaducts
  // Shots with no story moment in them (the peaks, the empty viaduct): the train stands hidden (last-train.js).
  free: [1000, 1600],
};
/** The story's own camera (no named camera): its shots and their windows, which never overlap. */
export const STORY = {
  A7: [28, 38], // alongside car A, through the drop window
  A9s: [38, 46], // seated in compartment 4, the window
  A8: [48, 62], // the corridor walk
  A13: [62.5, 90], // the walk in the tunnel, the lamps on
  A14s: [90.5, 100], // the window seat in car B's saloon
  A15: [100, 116], // braking: the cup slides, the curtains sway
  A16: [119, 138], // down onto the platform, the station
  A17: [138, 150], // the fountain and the village edge
  A21: [150, 170], // the train leaves the station
  A22: [170, 190], // the valley from above the village, the train climbing away
};
const OUTSIDE = ['forest', 'climb', 'exit'],
  INSIDE = ['climb', 'tunnel', 'exit'];
/** Each named camera's windows (last-train.js CAMERAS). */
export const CAMERA_WINDOWS = {
  A1: ['crossing'], A2: ['viaduct', 'crossing'], A2b: ['viaduct', 'crossing'], B1: ['viaduct', 'crossing'], B3: ['crossing'],
  A1b: ['free', 'viaduct'], A2c: ['free', 'viaduct', 'crossing'], B1b: ['free'], B2: ['free', 'viaduct', 'crossing'], B11: ['free'],
  A3: ['line'], A4: [...OUTSIDE, 'line'], A4w: [...OUTSIDE, 'line'], A5: [...OUTSIDE, 'line', 'station'], A6: [...OUTSIDE, 'line'], B5: OUTSIDE, B7: ['climb'],
  B10: [...OUTSIDE, 'golden'],
  A8c: [...INSIDE, 'mountain', 'golden'], A9: [...INSIDE, 'line', 'mountain', 'golden'], A10: [...INSIDE, 'line', 'mountain', 'golden'],
  A10r: [...INSIDE, 'mountain', 'golden'], A11: [...INSIDE, 'mountain', 'golden'], A12: [...INSIDE, 'line', 'mountain', 'golden'],
  A14: [...INSIDE, 'line', 'mountain', 'golden'], B13: [...INSIDE, 'line', 'mountain', 'golden'],
  B4: ['approach', 'mountain'], B4x: ['exit', 'mountain'], B12: ['pullin'], A18: ['station'], A19: ['station'], A20: ['station'],
};
/** Graphic footage lengths the full cut needs (last-train-graphics-shot.mjs --seconds), seconds. */
export const GRAPHIC_SECONDS = { 'c1-gradient': 46, 'c2-gauge': 34, 'c3-map': 81, 'c6-spiral': 50, 'c11-planting': 14, 'c13-coal': 23 };
/** The asset explainers' footage ids (last-train-explainers.js EXPLAINERS), by script id. */
export const EXPLAINER_IDS = {
  C4a: 'c4a-centring', C4b: 'c4b-hat', C4c: 'c4c-curved-viaduct', C4d: 'c4d-pier', C4e: 'c4e-timber-yard', C4f: 'c4f-arch-stones',
  C5: 'c5-arch-collapse', C7: 'c7-church', C8: 'c8-tunnelling', C9: 'c9-summit-tunnel', C10: 'c10-gallery', C12: 'c12-plough',
  C14: 'c14-hydro', C15: 'c15-machine-room', C16: 'c16-articulated', C17: 'c17-clock', C20: 'c20-winter',
};

// The chapters: a card lead (chapter card over a moving shot), then each paragraph [cue, pieces, cards]; a card
// [name, piece, seconds, extra] starts 0.3 s into that piece of the paragraph and may run on over the next film pieces.
export const CHAPTERS = [
  {
    name: 'Cold open',
    rows: [
      [1, ['B3', 'A1']],
      [2, ['B2/crossing', 'C4a@32~A2c/crossing']],
      [3, ['C4b@0~A2b/crossing', 'A2/crossing']],
      [4, ['B1/crossing', 'A1']],
      [5, ['B1/crossing'], [['title', 0, 9.5, { at: 2.5 }]]],
      ['tail', 5, ['A1']],
    ],
  },
  {
    name: 'Chapter one: A line like the ones they built',
    lead: 'B11',
    rows: [
      [6, ['A5/line', 'A10/line', 'A6/line', 'A14/line'], [['lower-third', 0, 7, { text: 'A fictional train on a real landscape' }]]],
      [7, ['A9/line', 'A12/line']],
      [8, ['B13/line', 'c1-gradient@3*3']],
      [9, ['c3-map@0']],
      [10, ['c3-map@18.5*2', 'A4w/line', 'A4/line']],
      [11, ['c3-map@30.5']],
      [12, ['c2-gauge@0']],
      [13, ['c1-gradient@19.5']],
      [14, ['A14/line', 'c1-gradient@28.5*3']],
    ],
  },
  {
    name: 'Chapter two: Stone',
    lead: 'A2c',
    rows: [
      [15, ['A1b', 'A2c', 'A1b', 'A2c']],
      [16, ['C4c@0~A1b', 'C4c@+~A2c']],
      [17, ['C4d@0~B2', 'C4d@+~A2c']],
      [18, ['C5@0~B2/viaduct', 'C5@+~A2', 'C5@+~B2']],
      [19, ['C4a@0~B2', 'C4a@+~A2c']],
      [20, ['C4e@0~B7', 'C4e@+~B11']],
      [21, ['C4b@7~A2b', 'B2']],
      [22, ['C4b@15~A2c', 'C4b@+~A1b']],
      [23, ['C4f@0~B2', 'C4f@+~A2c', 'C4f@+~B2', 'C4f@+~A1b']],
      [24, ['A11/golden', 'A9/golden']],
      [25, ['A1b', 'B1b']],
    ],
  },
  {
    name: 'Chapter three: Circles',
    lead: 'A10/climb',
    rows: [
      [26, ['A14/climb', 'A9/climb', 'A14/climb']],
      [27, ['c6-spiral@0']],
      [28, ['c6-spiral@13']],
      [29, ['c6-spiral@32.5']],
      [30, ['C7@0~A18', 'C7@+~A19']],
      [31, ['B4', 'B4']],
    ],
  },
  {
    name: 'Chapter four: Under the mountain',
    lead: 'B4/mountain',
    rows: [
      [32, ['A8c/mountain']],
      [33, ['C8@0~A10/tunnel', 'C8@+~A9/tunnel', 'C8@+~A8c/tunnel']],
      [34, ['C8@+~A14/tunnel', 'C8@+~A12/tunnel']],
      [35, ['C8@+~A11/tunnel', 'C8@+~B13/tunnel', 'A12/mountain']],
      [36, ['A10r/mountain', 'A10/mountain']],
      [37, ['C8@+~A9/tunnel', 'C8@+~A14/tunnel']],
      [38, ['A9/mountain', 'A10/mountain', 'A8c/mountain']],
      [39, ['A12/mountain', 'A11/mountain']],
      [40, ['C9@0~A9/tunnel', 'C9@+~A10r/tunnel']],
      [41, ['C9@+~A14/tunnel', 'C9@+~A8c/tunnel', 'C9@+~B13/tunnel']],
      [42, ['C9@+~A12/tunnel', 'C9@+~A11/tunnel']],
      [43, ['A10r/mountain', 'B4x/mountain']],
    ],
  },
  {
    name: 'Chapter five: Snow',
    lead: 'B11',
    rows: [
      [44, ['A4/climb']],
      [45, ['B7', 'B7', 'B7']],
      [46, ['C10@0~B7', 'C10@+~B11']],
      [47, ['c11-planting@0']],
      [48, ['C20@0~B11', 'C20@+~B10/climb', 'C20@+~B11', 'C20@+~A4w/climb']],
      [49, ['C12@0~B11', 'C12@+~A5/climb', 'C12@+~B11']],
      [50, ['C20@+~B11', 'B10/golden']],
    ],
  },
  {
    name: 'Chapter six: White coal',
    lead: 'B5/climb',
    rows: [
      [51, ['B5/climb', 'B5/climb']],
      [52, ['c13-coal@0']],
      [53, ['A10/climb']],
      [54, ['B11', 'C14@0~B1b']],
      [55, ['c3-map@47*2', 'B5/climb']],
      [56, ['C14@+~B1b', 'C14@+~B11']],
      [57, ['c3-map@62.5*2', 'A20']],
      [58, ['C16@0~A4w/climb', 'C16@+~B10/climb', 'C16@+~A4w/climb', 'C16@+~A4/climb']],
      [59, ['C15@0~A4/climb', 'A5/station']],
    ],
  },
  {
    name: 'Chapter seven: The golden age',
    lead: 'A14/golden',
    rows: [
      [60, ['A10/golden', 'A12/golden']],
      [61, ['A14/golden', 'A9/golden', 'A12/golden', 'A11/golden']],
      [62, ['A9/golden', 'B13/golden']],
      [63, ['A8c/golden', 'A11/golden']],
      [64, ['B10/golden', 'B10/golden'], [['count', 0, 14, { at: 1.5 }]]],
    ],
  },
  {
    name: 'Chapter eight: Arrival',
    lead: 'A15',
    rows: [
      [65, ['B12', 'A15']],
      [66, ['A16', 'A18', 'C17@0~A19', 'C17@+~A20']],
      [67, ['A17', 'A19', 'A20']],
      [68, ['A21', 'A22']],
      [69, ['A22'], [['end', 0, 10]]],
      ['tail', 5, ['A22']],
    ],
  },
];

const half = (x) => Math.ceil(x * 2 - 1e-9) / 2;
/** A paragraph's slot, seconds: its voice and BREATH, to the half second. */
export const slotOf = (cue) => half(CUE_SECONDS[cue - 1] + BREATH);

/** Reads a piece: its kind (film, graphic, explainer), weight and what it shows. */
export function parsePiece(text) {
  const [body, w] = text.split('*');
  const weight = w === undefined ? 1 : Number(w);
  const film = (spec) => {
    const [camera, window] = spec.split('/');
    if (!(camera in STORY) && !(camera in CAMERA_WINDOWS)) throw new RangeError(`No film camera ${camera} (${text})`);
    return { camera, window: window ?? null };
  };
  if (/^c\d/.test(body)) {
    const [graphic, at] = body.split('@');
    if (!(graphic in GRAPHIC_SECONDS)) throw new RangeError(`No graphic ${graphic} (${text})`);
    return { kind: 'graphic', graphic, at: at === '+' ? null : Number(at), weight };
  }
  if (/^C\d/.test(body)) {
    const [left, stand] = body.split('~');
    const [explainer, at] = left.split('@');
    if (!(explainer in EXPLAINER_IDS)) throw new RangeError(`No explainer ${explainer} (${text})`);
    if (!stand) throw new RangeError(`Explainer ${text} needs its placeholder shot (~camera)`);
    return { kind: 'explainer', explainer, at: at === '+' ? null : Number(at), placeholder: film(stand), weight };
  }
  return { kind: 'film', ...film(body), weight };
}

/** The story window a film piece runs in: the named one, else the camera's first. */
function windowOf({ camera, window }) {
  if (camera in STORY) {
    if (window) throw new RangeError(`The story shot ${camera} has its own window`);
    return { name: camera, key: `story:${camera}`, range: STORY[camera] };
  }
  const name = window ?? CAMERA_WINDOWS[camera][0];
  const range = typeof name === 'string' ? WINDOWS[name] : name;
  if (window && !CAMERA_WINDOWS[camera].includes(window))
    throw new RangeError(`Camera ${camera} has no window ${window}`);
  return { name, key: `${camera}:${range.join('-')}`, range };
}

/**
 * The whole cut, worked out: each chapter's film spans `[from, to, camera?]` of the story clock (CUTS['full-<k>']) and
 * cards in that chapter shot's own seconds (CUT_CARDS), and the edit: every piece in order with its place in the film,
 * in the film footage (the chapter shots end to end) or in a graphic's or explainer's footage, and the narration.
 * @throws RangeError when a camera runs out of unused story time in its window, or a piece cannot be read.
 */
export function fullCut({ fps = FPS } = {}) {
  // Integer frames end to end (tools/shot/cut-frames.mjs); seconds are written as frames / fps.
  const F = (seconds) => toFrames(seconds, fps),
    S = (frames) => frames / fps;
  const cursors = new Map(),
    footageEnd = new Map();
  // Each chapter's story only moves on (tools/shot/story-clock.mjs): a piece starts where the chapter's story stands, or
  // later where its window opens, and after its camera's own last use of the window, so no moment is shown twice. A
  // shot of the free window shows no story (the train is hidden there) and is marked timeless; an explainer's
  // placeholder outside the story's window takes its camera's next unused seconds, marked a placeholder (its footage
  // replaces it).
  let story = -Infinity;
  const take = (spec, frames, placeholder) => {
    const { name, key, range } = windowOf(spec),
      own = cursors.get(key) ?? F(range[0]),
      end = F(range[1]),
      forward = Math.max(own, story),
      timeless = name === 'free',
      // A placeholder joins the story only where the story already stands in its window (no jump ahead for it).
      fits = !timeless && forward + frames <= end && !(placeholder && F(range[0]) > story),
      from = fits ? forward : own;
    if (from + frames > end || (!fits && !timeless && !placeholder))
      throw new RangeError(`${spec.camera} has no ${S(frames).toFixed(2)} s left in its window ${range.join('-')} after story ${S(story).toFixed(2)} s`);
    cursors.set(key, from + frames);
    if (fits) story = from + frames;
    const span = spec.camera in STORY ? [S(from), S(from + frames)] : [S(from), S(from + frames), spec.camera];
    if (timeless) span.push({ timeless: true });
    else if (!fits) span.push({ placeholder: true });
    return span;
  };
  const chapters = [],
    pieces = [],
    narration = [],
    filmCards = [];
  // `clock` is the slots' exact seconds; each slot ends on the frame nearest its exact end, so rounding never adds up.
  let time = 0,
    film = 0,
    clock = 0;
  CHAPTERS.forEach((chapter, k) => {
    const spans = [],
      cards = [],
      start = film,
      opened = time;
    story = -Infinity;
    const place = (piece, frames, cue) => {
      const entry = { cue, kind: piece.kind, from: S(time), to: S(time + frames), frames: [time, time + frames] };
      time += frames;
      // A graphic or explainer from its '@' second, or with '@+' on from where its last piece ended.
      const id = `last-train-${piece.kind === 'graphic' ? piece.graphic : EXPLAINER_IDS[piece.explainer]}`;
      const at = piece.kind === 'film' ? null : piece.at !== null ? F(piece.at) : (footageEnd.get(id) ?? 0);
      if (piece.kind !== 'film') footageEnd.set(id, at + frames);
      if (piece.kind === 'graphic') Object.assign(entry, { footage: id, at: S(at) });
      else {
        const spec = piece.kind === 'film' ? piece : piece.placeholder;
        spans.push(take(spec, frames, piece.kind === 'explainer'));
        const filmAt = { footage: 'last-train-full', at: S(film), atFrame: film };
        film += frames;
        if (piece.kind === 'film') Object.assign(entry, filmAt, { camera: spec.camera });
        else
          Object.assign(entry, {
            footage: id,
            at: S(at),
            explainer: piece.explainer,
            placeholder: { ...filmAt, camera: spec.camera },
          });
      }
      pieces.push(entry);
      return entry;
    };
    const fill = (list, seconds, cue) => {
      const parsed = list.map(parsePiece),
        lengths = splitFrames(F((clock += seconds)) - time, parsed.map((p) => p.weight));
      return parsed.map((p, i) => place(p, lengths[i], cue));
    };
    const card = (placed, [name, index, seconds, extra = {}]) => {
      const piece = placed[index];
      if (piece.kind !== 'film') throw new RangeError(`The ${name} card must sit on film, not ${piece.kind}`);
      const lead = F(extra.at ?? 0.3),
        from = piece.atFrame - start + lead;
      const entry = { card: name, from: S(from), to: S(from + F(seconds)) };
      if (name === 'chapter') entry.number = k;
      if (extra.text) entry.text = extra.text;
      cards.push(entry);
      filmCards.push({ ...entry, edit: [S(piece.frames[0] + lead), S(piece.frames[0] + lead + F(seconds))] });
    };
    if (chapter.lead) card(fill([chapter.lead], CARD_LEAD, null), ['chapter', 0, CARD_LEAD - 0.4]);
    for (const row of chapter.rows) {
      if (row[0] === 'tail') {
        fill(row[2], row[1], null);
        continue;
      }
      const [cue, list, rowCards = []] = row;
      narration.push([`N${String(cue).padStart(3, '0')}.wav`, S(time + F(LEAD))]);
      const placed = fill(list, slotOf(cue), cue);
      for (const c of rowCards) card(placed, c);
    }
    chapters.push({ name: chapter.name, shot: `full-${k}`, spans, cards, seconds: S(film - start), from: S(start), edit: S(time - opened) });
  });
  for (const p of pieces) {
    delete p.frames;
    delete p.atFrame;
    if (p.placeholder) delete p.placeholder.atFrame;
  }
  return { fps, seconds: S(time), filmSeconds: S(film), chapters, pieces, narration, cards: filmCards };
}

/** The edit file (tools/shot/film.mjs edit): consecutive film pieces joined into one span of the film footage. */
export function fullEdit(cut = fullCut()) {
  const picture = [];
  for (const p of cut.pieces) {
    const span = { footage: p.footage, from: p.at, to: (Math.round(p.at * cut.fps) + Math.round((p.to - p.from) * cut.fps)) / cut.fps };
    const last = picture.at(-1);
    if (p.kind === 'film' && last?.footage === span.footage && Math.abs(last.to - span.from) < 1e-6 && !last.placeholder) {
      last.to = span.to;
      continue;
    }
    if (p.kind === 'explainer') {
      span.explainer = p.explainer;
      span.placeholder = { footage: p.placeholder.footage, from: p.placeholder.at, to: (Math.round(p.placeholder.at * cut.fps) + Math.round((p.to - p.from) * cut.fps)) / cut.fps };
    }
    picture.push(span);
  }
  return { cut: 'full', seconds: cut.seconds, size: [1920, 1080], fps: cut.fps, picture, narration: cut.narration };
}

/** The film file (tools/shot/film.mjs): one shot a chapter (`?cut=full-<k>`), the cut every chapter whole, in order. */
export function fullFilm(cut = fullCut()) {
  return {
    format: 'margo-film',
    version: 1,
    id: 'last-train-full',
    folder: 'Last Train',
    master: 'examples/showcase-films/last-train-master.shot.json',
    shots: cut.chapters.map((c) => ({ name: c.shot, seconds: c.seconds, query: { cut: c.shot } })),
    cut: cut.chapters.map((c) => ({ shot: c.shot, from: 0, to: c.seconds })),
  };
}

/**
 * The camera check (last-train-cameras.mjs): every camera of the full cut once, at its first span there (at most
 * CHECK_SECONDS of it), in order of first use, so one draft render shows and measures each at its start, middle and end.
 */
export const CHECK_SECONDS = 6;
export function cameraCheck(cut = fullCut()) {
  const seen = new Set(),
    spans = [];
  for (const c of cut.chapters)
    for (const [from, to, camera] of c.spans) {
      const key = camera ?? `story@${STORY_NAME(from)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const end = from + Math.floor(Math.min(to - from, CHECK_SECONDS) * 2) / 2;
      spans.push(camera ? [from, end, camera] : [from, end]);
    }
  return spans;
}
const STORY_NAME = (t) => Object.entries(STORY).find(([, [a, b]]) => t >= a && t < b)?.[0] ?? 'story';

/** CUTS and CUT_CARDS entries for last-train.js. */
export function fullCuts(cut = fullCut()) {
  return {
    cuts: { ...Object.fromEntries(cut.chapters.map((c) => [c.shot, c.spans])), cameras: cameraCheck(cut) },
    cards: Object.fromEntries(cut.chapters.map((c) => [c.shot, c.cards])),
  };
}

/** The voiced lengths in a cue sheet (cue_sheet.json: N001.wav to N069.wav, each with its `seconds`), in order. */
export function cueSeconds(sheet) {
  const seconds = CUE_SECONDS.map((_, i) => sheet.find((c) => c.file === `N${String(i + 1).padStart(3, '0')}.wav`)?.seconds);
  const missing = seconds.findIndex((s) => !(s > 0));
  if (missing >= 0 || sheet.length !== CUE_SECONDS.length)
    throw new RangeError(`The cue sheet must hold N001 to N${CUE_SECONDS.length} with their seconds (N${String(missing + 1).padStart(3, '0')} is not)`);
  return seconds;
}

// node last-train-full.js --write [--cues=<cue_sheet.json>]: re-times the cut from a new cue sheet (CUE_SECONDS above
// is rewritten) and writes the edit and film files. --cues alone checks: exit 1 when the sheet's lengths are not the
// ones this cut is timed to (re-voiced paragraphs not yet taken in), so a render never runs on a stale edit.
const argv = globalThis.process?.argv ?? [];
// (Not when imported again with a query: that is the re-timed plan the --write below loads.)
if (/last-train-full\.js$/.test(argv[1] ?? '') && !new URL(import.meta.url).search) {
  const fs = 'node:fs';
  const { readFileSync, writeFileSync } = await import(/* @vite-ignore */ fs);
  const here = new URL('.', import.meta.url),
    self = new URL('last-train-full.js', here);
  const cuesPath = argv.find((a) => a.startsWith('--cues='))?.slice(7);
  const sheet = cuesPath ? cueSeconds(JSON.parse(readFileSync(cuesPath, 'utf8'))) : CUE_SECONDS;
  const stale = sheet.flatMap((s, i) => (s === CUE_SECONDS[i] ? [] : [`N${String(i + 1).padStart(3, '0')} ${CUE_SECONDS[i]} -> ${s} s`]));
  if (!argv.includes('--write')) {
    console.log(stale.length ? `the cut is timed to old lengths:\n${stale.join('\n')}` : 'the cut is timed to this cue sheet');
    globalThis.process.exitCode = stale.length ? 1 : 0;
  } else {
    let plan = { fullCut, fullEdit, fullFilm };
    if (stale.length) {
      const source = readFileSync(self, 'utf8').replace(/(export const CUE_SECONDS = \[)[^\]]*(\];)/, (_, a, b) => {
        const rows = [];
        for (let i = 0; i < sheet.length; i += 18) rows.push('  ' + sheet.slice(i, i + 18).join(', ') + ',');
        return `${a}\n${rows.join('\n')}\n${b}`;
      });
      writeFileSync(self, source);
      plan = await import(/* @vite-ignore */ `${self.href}?${Date.now()}`);
      console.log(`re-timed:\n${stale.join('\n')}`);
    }
    const json = (value) => JSON.stringify(value, null, 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, inner) => `[${inner.replace(/\s+/g, ' ')}]`) + '\n';
    const cut = plan.fullCut();
    writeFileSync(new URL('last-train-full.edit.json', here), json(plan.fullEdit(cut)));
    writeFileSync(new URL('last-train-full.film.json', here), json(plan.fullFilm(cut)));
    console.log(`full cut ${cut.seconds} s (${(cut.seconds / 60).toFixed(2)} min), film ${cut.filmSeconds} s`);
  }
}
