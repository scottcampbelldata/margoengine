// Last Train's edit as plain data: the shot library, the cuts (spans of the story clock, played back to back) and the
// house cards over them. Engine-free, so the picture (last-train.js) and the sound (last-train-sound-timeline.mjs) read
// the same cuts from one place; tools/shot/story-clock.mjs plays them (spanAt, footageSpans, editSegments).
import { fullCuts } from './last-train-full.js';

/**
 * The shot library: named, independently renderable shots, each a span of the film's story clock (the train's runs and
 * the walk), its own camera inside `shot()`. `?shot=<name>` renders that shot alone, from 0 to its length; without it
 * the page plays them in this order. The History-channel cut (its shot list from the script lane) picks and orders
 * these and adds its own.
 */
export const SHOT_LIBRARY = [
  { name: 'viaduct-wide', from: 0, to: 16 },
  { name: 'forest-edge-pass', from: 16, to: 28 },
  { name: 'into-the-window', from: 28, to: 38 },
  { name: 'compartment-to-saloon', from: 38, to: 100 },
  { name: 'braking-cup', from: 100, to: 116 },
  { name: 'platform-walk', from: 116, to: 170 },
  { name: 'valley-departure', from: 170, to: 180 },
];
/**
 * Cuts: an edit as spans of the story clock, played back to back (`?cut=<name>`), each `[from, to]` seen through the
 * story's own camera or `[from, to, camera]` through a named camera of the History cut (shots.md ids, `CAMERAS` in
 * buildTrain). preview-01 is the first rough look Scott asked for (2026-12-01): the cold open's pictures as far as the
 * scene goes, cuts every 6 to 12 s. preview-02 is the cold open and chapter one timed to narration N001 to N014
 * (last-train-preview-02.edit.json lays the voice and the cards): a cut every 4 to 8 s, every shot moving. The full
 * cut's chapters are `full-0` (the cold open) to `full-8` (last-train-full.js: all 69 paragraphs, about 19.5 minutes).
 */
const FULL = fullCuts();
export const CUTS = {
  ...FULL.cuts,
  // The physics test clip (vehicle library milestone, 2026-12-06): the train on its rail bake, through engine camera
  // rigs only: a wide tracking shot of the whole consist, then a bogie close up round the 90 m curve.
  'physics-test': [
    [2300, 2314, 'PT_WIDE'],
    [602, 614, 'PT_BOGIE'],
  ],
  'preview-01': [
    [0, 12], // A1: the train crossing the gorge viaduct, wide
    [18, 26], // A3: low at the forest edge, the locomotive, then the wheels and bogies passing
    [49, 57], // A8: the corridor walk
    [64, 71], // A13: the tunnel, the lamps on
    [92, 100], // A14 / B3: the window seat over the valley
    [131, 139], // A16: the platform, the train standing
  ],
  // The film's own pictures of preview-02 (121 s): last-train-preview-02.edit.json splices the explainer graphics
  // (C1, C2, C3) between them and lays narration N001 to N014 over the whole (225 s).
  'preview-02': [
    // Cold open: onto the viaduct, the arches, the drone rising; the title over it.
    [3, 8.5, 'B3'],
    [6, 11, 'A1'],
    [8, 14, 'B2'],
    [1, 6, 'A2'],
    [6, 11, 'A2b'],
    [11, 15, 'A2'],
    [0, 9, 'B1'],
    [9, 16, 'B1'],
    // Chapter one, its card over the first broadside, the lower third over the next.
    [17, 22.5, 'A4'],
    [22.5, 28, 'A4'],
    [40, 46, 'A5'],
    [46, 52, 'A4w'],
    [52, 56, 'A5'],
    [19, 24, 'A3'],
    [24, 28, 'A3'],
    [30, 36, 'A6'],
    // (C1) the wheel again, (C3) the saloon, (C3, C2, C1) the window over the valley, (C1).
    [36, 39, 'A6'],
    [40, 47, 'A10'],
    [47, 53, 'A10'],
    [40, 46, 'A14'],
    [46, 52, 'A14'],
    [52, 56.5, 'A14'],
  ],
};
/** The house cards over a cut's own pictures (last-train-graphics.js houseCards), at the cut's seconds. */
export const CUT_CARDS = {
  ...FULL.cards,
  'preview-02': [
    { card: 'title', from: 42.5, to: 47.5 },
    { card: 'chapter', number: 1, from: 48, to: 52 },
    { card: 'lower-third', text: 'A fictional train on a real landscape', from: 54, to: 60 },
  ],
};
