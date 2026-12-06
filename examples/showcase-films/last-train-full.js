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

import { retime } from '../../tools/shot/cue-sheet.mjs';
import { compileCut, editFile } from '../../tools/shot/edit-compiler.mjs';
import cueLengths from './last-train-full.cues.json' with { type: 'json' };

/**
 * Seconds of each voiced paragraph N001 to N069, as the NAS's narration/cue_sheet.json gives them (plain data in
 * last-train-full.cues.json). After a re-voicing, `node examples/showcase-films/last-train-full.js --write
 * --cues=<cue_sheet.json>` (tools/shot/cue-sheet.mjs retime) stores the new lengths and rewrites the edit files.
 */
export const CUE_SECONDS = Object.freeze(cueLengths);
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
  // The documentary re-cut's windows (last-train-line.js STORY_RUNS, each its own stretch of the line in daylight):
  grade: [2000, 2100], // the 34 per mille climb above the station (3570 to 4150 m), the grade the narration names
  climb36: [2100, 2200], // the 36.5 per mille climb through the forest edge (100 to 730 m): steeper than the Gotthard
  air: [2320, 2337], // the train on the first viaduct (849 to 1036 m)
  portal: [2337, 2346.25], // the same run running on to the tunnel's lower portal (1070 m)
  upper: [2400, 2500], // the open slope above the tunnel (1600 to 2400 m), 20 per mille
  v2: [2500, 2600], // the second viaduct (2415 to 2730 m) and the line past it, 5 m/s
  v2g: [2515, 2553], // the train over the second gorge's middle, its viaduct cameras
  v3: [2600, 2700], // the third viaduct (2806 to 3018 m) and on
  v3g: [2607, 2645], // the train over the third gorge's middle
  plain: [2700, 2780], // the level run to the station (3040 to 3470 m)
  span: [2780, 2803.75], // the approach to the lower portal, 8 m/s
  bore: [2850, 2922], // through the tunnel at 6.3 m/s, lamps on (1090 to 1543 m)
  bore2: [2950, 3022], // the same bore on a second pass (1090 to 1543 m)
  boreout2: [3024, 3032], // the front out of the upper portal (1555 m), daylight again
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
/** The added windows in daylight outside the tunnel, and the two tunnel passes. */
const NEW_OUT = ['grade', 'climb36', 'upper', 'v2', 'v3', 'plain', 'span'],
  NEW_IN = [...NEW_OUT, 'bore', 'bore2'];
/** The windows a follow or pass-by camera can use: any stretch of line in daylight outside the tunnel. */
const EXTERIOR = [...OUTSIDE, 'line', 'golden', 'crossing', ...NEW_OUT];
/** Each named camera's windows (last-train.js CAMERAS). */
export const CAMERA_WINDOWS = {
  A1: ['crossing'],
  A2: ['viaduct', 'crossing', 'air'],
  A2b: ['viaduct', 'crossing', 'air'],
  B1: ['viaduct', 'crossing'],
  B3: ['crossing'],
  A1b: ['free', 'viaduct', 'crossing', 'air'],
  A2c: ['free', 'viaduct', 'crossing', 'air'],
  B1b: ['free', 'air'],
  B2: ['free', 'viaduct', 'crossing', 'air'],
  B11: ['free'],
  A3: ['line'],
  A4: EXTERIOR,
  A4w: EXTERIOR,
  A5: [...EXTERIOR, 'station'],
  A6: EXTERIOR,
  B5: EXTERIOR,
  B7: EXTERIOR,
  B10: EXTERIOR,
  A8c: [...INSIDE, 'mountain', 'golden', ...NEW_IN],
  A9: [...INSIDE, 'line', 'mountain', 'golden', ...NEW_IN],
  A10: [...INSIDE, 'line', 'mountain', 'golden', ...NEW_IN],
  A10r: [...INSIDE, 'mountain', 'golden', ...NEW_IN],
  A11: [...INSIDE, 'mountain', 'golden', ...NEW_IN],
  A12: [...INSIDE, 'line', 'mountain', 'golden', ...NEW_IN],
  A14: [...INSIDE, 'line', 'mountain', 'golden', ...NEW_IN],
  B13: [...INSIDE, 'line', 'mountain', 'golden', ...NEW_IN],
  B4: ['approach', 'mountain', 'span'],
  B4x: ['exit', 'mountain', 'boreout2'],
  B12: ['pullin'],
  A18: ['station'],
  A19: ['station'],
  A20: ['station'],
  // The documentary re-cut's cameras: follow and pass-by cameras that work on any stretch of line outside the tunnel.
  S1: EXTERIOR,
  S2: EXTERIOR,
  W1: EXTERIOR,
  P1: EXTERIOR,
  H1: EXTERIOR,
  L1: EXTERIOR,
  W2: EXTERIOR,
  M1: ['portal'],
  V2w: ['v2g'],
  V2u: ['v2g'],
  V2c: ['v2g'],
  V3w: ['v3g'],
  V3c: ['v3g'],
};
/** Graphic footage lengths the full cut needs (last-train-graphics-shot.mjs --seconds), seconds. */
export const GRAPHIC_SECONDS = {
  'c1-gradient': 46,
  'c2-gauge': 34,
  'c3-map': 81,
  'c6-spiral': 50,
  'c11-planting': 14,
  'c13-coal': 23,
};
/** The asset explainers' footage ids (last-train-explainers.js EXPLAINERS), by script id. */
export const EXPLAINER_IDS = {
  C4a: 'c4a-centring',
  C4b: 'c4b-hat',
  C4c: 'c4c-curved-viaduct',
  C4d: 'c4d-pier',
  C4e: 'c4e-timber-yard',
  C4f: 'c4f-arch-stones',
  C5: 'c5-arch-collapse',
  C7: 'c7-church',
  C8: 'c8-tunnelling',
  C9: 'c9-summit-tunnel',
  C10: 'c10-gallery',
  C12: 'c12-plough',
  C14: 'c14-hydro',
  C15: 'c15-machine-room',
  C16: 'c16-articulated',
  C17: 'c17-clock',
  C20: 'c20-winter',
};

// The chapters: a card lead (chapter card over a moving shot), then each paragraph [cue, pieces, cards]; a card
// [name, piece, seconds, extra] starts 0.3 s into that piece of the paragraph and may run on over the next film pieces.
export const CHAPTERS = [
  {
    name: 'Cold open',
    rows: [
      [1, ['B3', 'A1']],
      [2, ['B2/crossing', 'C4a@32~A2c/crossing']],
      [3, ['A2b/crossing', 'B1/crossing']],
      [4, ['A2/crossing', 'A1b/crossing']],
      [5, ['S2/crossing'], [['title', 0, 9.5, { at: 2.5 }]]],
      ['tail', 5, ['A4w/crossing']],
    ],
  },
  {
    name: 'Chapter one: A line like the ones they built',
    lead: 'B10/line',
    rows: [
      [
        6,
        ['A3', 'A5/line', 'A10/line', 'A14/line'],
        [['lower-third', 1, 7, { text: 'A fictional train on a real landscape' }]],
      ],
      [7, ['A12/line', 'B7/line']],
      [8, ['S1/grade', 'S2/grade', 'A4w/grade']],
      [9, ['A6/grade', 'A5/grade', 'W1/grade']],
      [10, ['H1/grade', 'L1/grade', 'W2/grade']],
      [11, ['B10/grade', 'A4/climb36']],
      [12, ['c2-gauge@0']],
      [13, ['A4w/climb36', 'S1/climb36']],
      [14, ['A1b/air', 'A2c/air', 'B1b/air', 'M1/portal']],
    ],
  },
  {
    name: 'Chapter two: Stone',
    lead: 'V2c/v2g',
    rows: [
      [15, ['V2w/v2g', 'V2u/v2g', 'A4w/v2']],
      [16, ['S1/v2', 'A4/v2', 'W1/v2']],
      [17, ['B10/v2', 'P1/v2']],
      [18, ['C5@0~B2/viaduct', 'C5@+~A2', 'C5@+~B2']],
      [19, ['C4a@0~B2', 'C4a@+~A2c']],
      [20, ['L1/v2', 'H1/v2']],
      [21, ['V3w/v3g', 'V3c/v3g']],
      [22, ['A4w/v3', 'S1/v3', 'L1/v3']],
      [23, ['C4f@0~B2', 'C4f@+~A2c', 'C4f@+~B2', 'C4f@+~A1b']],
      [24, ['S2/v3', 'A6/v3']],
      [25, ['W1/v3', 'A4/v3']],
    ],
  },
  {
    name: 'Chapter three: Circles',
    lead: 'A5/climb',
    rows: [
      [26, ['A4w/climb', 'B7/climb', 'L1/climb']],
      [27, ['c6-spiral@0']],
      [28, ['c6-spiral@13']],
      [29, ['c6-spiral@32.5']],
      [30, ['B10/upper', 'W1/upper']],
      [31, ['A6/span', 'B4/span']],
    ],
  },
  {
    name: 'Chapter four: Under the mountain',
    lead: 'A9/mountain',
    rows: [
      [32, ['A8c/mountain']],
      [33, ['C8@0~A10/tunnel', 'C8@+~A9/tunnel', 'C8@+~A8c/tunnel']],
      [34, ['C8@+~A14/tunnel', 'C8@+~A12/tunnel']],
      [35, ['C8@+~A11/tunnel', 'C8@+~B13/tunnel', 'A12/mountain']],
      [36, ['A10r/mountain', 'A10/mountain']],
      [37, ['C8@+~A9/tunnel', 'C8@+~A14/tunnel']],
      [38, ['B13/mountain', 'A14/mountain', 'A11/mountain']],
      [39, ['A12/bore', 'A11/bore']],
      [40, ['A9/bore', 'A8c/bore']],
      [41, ['A10r/bore', 'B13/bore', 'A14/bore']],
      [42, ['A11/bore2', 'A10/bore2']],
      [43, ['A9/bore2', 'B4x/boreout2']],
    ],
  },
  {
    name: 'Chapter five: Snow',
    lead: 'S1/climb',
    rows: [
      [44, ['A4/climb']],
      [45, ['H1/climb36', 'B7/climb36', 'A6/climb36']],
      [46, ['B10/climb36', 'A4/climb36']],
      [47, ['S2/climb36', 'L1/climb36']],
      [48, ['S1/upper', 'L1/upper', 'B7/upper', 'A5/upper']],
      [49, ['C12@0~B11', 'C12@+~A5/climb', 'C12@+~B11']],
      [50, ['A4w/upper', 'W1/upper']],
    ],
  },
  {
    name: 'Chapter six: White coal',
    lead: 'A6/climb',
    rows: [
      [51, ['B5/climb', 'P1/climb']],
      [52, ['c13-coal@0']],
      [53, ['A4/upper']],
      [54, ['S2/upper', 'C14@0~B1b']],
      [55, ['H1/upper', 'B5/upper', 'P1/upper']],
      [56, ['C14@+~B1b', 'C14@+~B11']],
      [57, ['P1/plain', 'B5/plain', 'H1/plain']],
      [58, ['A5/plain', 'W1/plain', 'A6/plain', 'S2/plain']],
      [59, ['S1/plain', 'B10/plain']],
    ],
  },
  {
    name: 'Chapter seven: The golden age',
    lead: 'A5/golden',
    rows: [
      [60, ['A4w/golden', 'S1/golden']],
      [61, ['A8c/golden', 'A10r/golden', 'B13/golden', 'S2/golden']],
      [62, ['L1/golden', 'H1/golden']],
      [63, ['A4/golden', 'B5/golden']],
      [64, ['W1/golden', 'A6/golden', 'S2/golden'], [['count', 0, 14, { at: 1.5 }]]],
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
/** A paragraph's slot, seconds: its voice and BREATH, to the half second (`cues`: the voiced lengths, N001 first). */
export const slotOf = (cue, cues = CUE_SECONDS) => half(cues[cue - 1] + BREATH);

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
/** The cut, compiled by tools/shot/edit-compiler.mjs from this film's chapters, windows and footage names. */
export function fullCut({ fps = FPS, cues = CUE_SECONDS } = {}) {
  return compileCut({
    chapters: CHAPTERS,
    fps,
    slotOf: (cue) => slotOf(cue, cues),
    lead: LEAD,
    cardLead: CARD_LEAD,
    parse: parsePiece,
    windowOf,
    timeless: (name) => name === 'free',
    isStory: (camera) => camera in STORY,
    footageId: (piece) => `last-train-${piece.kind === 'graphic' ? piece.graphic : EXPLAINER_IDS[piece.explainer]}`,
    footage: 'last-train-full',
    shot: (k) => `full-${k}`,
  });
}

/** The edit file (tools/shot/film.mjs edit). */
export const fullEdit = (cut = fullCut()) => editFile(cut, { name: 'full', size: [1920, 1080] });

/** The review block the film's shots are laid out for: film.mjs plan's blocks are this many seconds of the cut. */
export const BLOCK_SECONDS = 60;

/**
 * The cut's shots, laid out for `film.mjs plan` (tools/shot/film.mjs reviewBlocks: one-minute blocks of the cut's film
 * footage): the film's spans, chapter after chapter, are split between two pieces at the piece boundary nearest each
 * minute of the film clock, never inside a card, so a block renders about one shot (BLOCK_SECONDS and part of a piece)
 * and not a whole chapter. A shot is `{ name: 'full-<n>' (n counts on through the film, so the sound's numbered cuts
 * follow), from, seconds, spans, cards }`; `from` is the film clock, `spans` and `cards` in the shot's own seconds. A
 * shot may run on from one chapter into the next (a chapter's story clock restarts; the player just plays the spans).
 */
export function cutShots(cut = fullCut(), block = BLOCK_SECONDS) {
  const spans = [],
    ends = [],
    cards = [];
  let t = 0;
  for (const chapter of cut.chapters) {
    for (const c of chapter.cards) cards.push({ ...c, from: c.from + t, to: c.to + t });
    for (const span of chapter.spans) {
      spans.push(span);
      ends.push((t += span[1] - span[0]));
    }
  }
  const eps = 1e-6,
    free = (r) => !cards.some((c) => c.from < r - eps && r + eps < c.to),
    shots = [];
  let start = 0,
    first = 0,
    mark = block;
  const emit = (end, last) => {
    shots.push({
      name: `full-${shots.length}`,
      from: start,
      seconds: end - start,
      spans: spans.slice(first, last).map((s) => s.slice()),
      cards: cards
        .filter((c) => c.from >= start - eps && c.to <= end + eps)
        .map((c) => ({ ...c, from: c.from - start, to: c.to - start })),
    });
    start = end;
    first = last;
  };
  for (let i = 0; i < ends.length - 1; i++) {
    if (ends[i] < mark - eps) continue;
    // The boundary nearest the mark: this piece's end, or the one before it.
    const before = i > first ? ends[i - 1] : null,
      useBefore = before !== null && free(before) && (!free(ends[i]) || mark - before <= ends[i] - mark);
    if (useBefore) emit(before, i);
    else if (free(ends[i])) emit(ends[i], i + 1);
    else continue;
    while (start >= mark - eps) mark += block;
  }
  emit(ends.at(-1), ends.length);
  return shots;
}

/**
 * The probes: for each added run and camera a six-second shot around its hardest moment, `[name, camera, window, at]`
 * (`at` the story second it starts), declared in the film file as `probe-<name>` shots (proof at their middle) so they
 * can be queued on the dev PC and checked at full and phone size before any full take (tools/shot/README.md, step 2).
 * They are not in the cut.
 */
export const PROBE_SECONDS = 6;
export const PROBES = [
  ['s1-grade', 'S1', 'grade', 2040], // the long lens on the 34 per mille climb
  ['s2-grade', 'S2', 'grade', 2050], // the crane rising beside the climbing train
  ['l1-grade', 'L1', 'grade', 2070], // the rails one metre apart at rail level, the train passing
  ['w1-climb36', 'W1', 'climb36', 2150], // the driving wheels on the rail on the 36.5 per mille climb
  ['w2-grade', 'W2', 'grade', 2060], // the bogie's wheel and the metre gauge from the uphill side
  ['a1b-air', 'A1b', 'air', 2322], // the train onto the first viaduct
  ['m1-portal', 'M1', 'portal', 2338], // the train running into the tunnel's lower portal
  ['p1-upper', 'P1', 'upper', 2450], // the pantograph and the wire as the locomotive passes
  ['h1-upper', 'H1', 'upper', 2430], // head-on, the locomotive passing close by
  ['v2w-v2g', 'V2w', 'v2g', 2517], // the second viaduct, wide from the gorge
  ['v2u-v2g', 'V2u', 'v2g', 2527], // low under its arch, the deck above
  ['v2c-v2g', 'V2c', 'v2g', 2536], // the crane out of the gorge
  ['v3w-v3g', 'V3w', 'v3g', 2610], // the third viaduct, wide
  ['v3c-v3g', 'V3c', 'v3g', 2625], // the crane out of its gorge
  ['a5-plain', 'A5', 'plain', 2740], // the locomotive close on the level run
  ['b4-span', 'B4', 'span', 2790], // the line below the portal
  ['a10-bore', 'A10', 'bore', 2880], // inside the carriage in the tunnel, lamps on (first pass)
  ['a10r-bore2', 'A10r', 'bore2', 2980], // the same bore, second pass
  ['b4x-boreout2', 'B4x', 'boreout2', 3025], // the front out of the upper portal into daylight
];
/** The probes' cuts for last-train.js: `probe-<name>` one span each. */
export const probeCuts = () =>
  Object.fromEntries(PROBES.map(([name, camera, , at]) => [`probe-${name}`, [[at, at + PROBE_SECONDS, camera]]]));

/** The film file (tools/shot/film.mjs): one shot a block of the cut (`?cut=full-<n>`), then the probes, the cut every shot whole. */
export function fullFilm(cut = fullCut()) {
  const shots = cutShots(cut);
  return {
    format: 'margo-film',
    version: 1,
    id: 'last-train-full',
    folder: 'Last Train',
    master: 'examples/showcase-films/last-train-master.shot.json',
    // The library files the film loads (tools/shot/film.mjs refuses a render that misses one, docs/shots.md).
    library: [
      'alpine-railway/train/train-film/train-lod0.glb',
      'alpine-railway/train/train-film/consist.json',
      'alpine-railway/train/train-film/rail-spec.json',
      'alpine-railway/valley/valley-film/',
      'alpine-railway/valley/textures/',
    ],
    shots: [
      ...shots.map((c) => ({ name: c.name, seconds: c.seconds, query: { cut: c.name } })),
      ...PROBES.map(([name]) => ({
        name: `probe-${name}`,
        seconds: PROBE_SECONDS,
        query: { cut: `probe-${name}` },
        proofAt: PROBE_SECONDS / 2,
      })),
    ],
    cut: shots.map((c) => ({ shot: c.name, from: 0, to: c.seconds })),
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
  const shots = cutShots(cut);
  return {
    cuts: { ...Object.fromEntries(shots.map((c) => [c.name, c.spans])), ...probeCuts(), cameras: cameraCheck(cut) },
    cards: Object.fromEntries(shots.map((c) => [c.name, c.cards])),
  };
}

// node last-train-full.js --write [--cues=<cue_sheet.json>]: re-times the cut from a new cue sheet and writes the edit
// and film files (tools/shot/cue-sheet.mjs retime). --cues alone checks: exit 1 when the sheet's lengths are not the
// ones this cut is timed to (re-voiced paragraphs not yet taken in), so a render never runs on a stale edit.
if (import.meta.main)
  await retime({
    argv: process.argv,
    cues: CUE_SECONDS,
    cuesFile: new URL('last-train-full.cues.json', import.meta.url),
    write: (cues) => {
      const cut = fullCut({ cues });
      return {
        files: [
          [new URL('last-train-full.edit.json', import.meta.url), fullEdit(cut)],
          [new URL('last-train-full.film.json', import.meta.url), fullFilm(cut)],
        ],
        summary: `full cut ${cut.seconds} s (${(cut.seconds / 60).toFixed(2)} min), film ${cut.filmSeconds} s`,
      };
    },
  });
