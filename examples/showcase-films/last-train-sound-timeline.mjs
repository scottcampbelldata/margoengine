// Last Train sound: the film's own timeline turned into sound cues, free of GPU imports so it is tested in Node
// (tests/last-train-sound.test.mjs). last-train-sound.mjs renders what this describes.
//
// The line, the timetable and the consist are last-train-line.js's, the same copy the picture uses. Where the film keeps
// a value inside buildTrain (the walks, the doors), it is repeated here and the test reads last-train.js to fail on any
// drift. The cuts are read from last-train.js itself, so a re-cut re-mixes.
import { GaitCamera } from '@margoengine/cinematic/gait';
import { fullCuts } from './last-train-full.js';
import { CAR_A_OFFSET, FRONT_BUFFER, STOP } from './last-train-line.js';

export { CAR_A_OFFSET, FOREST_CAMERA, FRONT_BUFFER, STOP, WHEELBASE, line, timetable, vehicles } from './last-train-line.js';

// ------------------------------------------------------------------------------------------------ the film's values
export const SHOT1 = { position: [-1306.68, 1309.88, 2118.65], target: [-1146.07, 1304.39, 1889.28] };
export const WALK_STARTS = [48, 63];
export const SHOT6_START = 119;
/** Platform-side entrance door of car A: opens 113.5 to 115.5 s, shuts 155 to 157 s. */
export const ENTRANCE = { open: [113.5, 115.5], shut: [155, 157] };
/** Compartment 4's door slides open as the rider leaves: 47 to 48.5 s and again at 117. */
export const COMPARTMENT_DOOR = [47, 117];
const CORRIDOR = 0.9;
/** Rail length between joints, metres: jointed rail of the line's period. */
export const RAIL_LENGTH = 12;

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));

// ------------------------------------------------------------------------------------------------ the walks
// Walk 1 (car A's corridor to its rear gangway) and walk 2 (through car AB to car B's saloon), in car A's model space
// (x to the left, z forward), and the station walk in the station frame (u along the track from chainage 3450, v to
// its left). Run without the carriage walls: the walls only hold the body off them, the cadence is the gait's own.
export function walks(train) {
  const A = train.findIndex((v) => v.name === 'CarA'), B = train.findIndex((v) => v.name === 'CarB');
  const cars = train.slice(A, B + 1).map((v) => ({ name: v.name, z: v.offset - CAR_A_OFFSET, length: v.length }));
  const BZ = cars.at(-1).z;
  const two = [[0.0, -9.2]];
  for (const { z } of cars.slice(1, -1)) two.push([0.0, z + 7.86], [CORRIDOR, z + 6.96], [CORRIDOR, z - 6.8], [0.3, z - 8.0], [0.0, z - 9.2]);
  two.push([0.0, BZ + 2.76], [0.0, BZ - 2.74], [0.4, BZ - 3.84]);
  const walker = { stature: 1.72, radius: 0.22 };
  const one = new GaitCamera({ path: [[-0.62, 0.62], [0.2, 0.5], [CORRIDOR, 0.45], [CORRIDOR, -6.8], [0.3, -8.0], [0.0, -9.2]], speed: 1.05, seed: 3, ...walker });
  const second = new GaitCamera({ path: two, speed: 1.15, seed: 5, ...walker });
  // The station walk: compartment 4 to the front vestibule and down onto the platform (car A's centre stands at the
  // stop's chainage less 21.94 m), then the film's outside points.
  const carU = STOP - FRONT_BUFFER + CAR_A_OFFSET - 3450;
  const inCar = [[-0.62, 0.62], [0.2, 0.5], [CORRIDOR, 0.45], [CORRIDOR, 7.2], [1.05, 7.9], [1.9, 7.9]].map(([x, z]) => [carU + z, x]);
  const outside = [[-2.6, 2.8], [-7.5, 3.2], [-11.5, 3.6], [-15.5, 6.5], [-17.2, 10.5], [-17.6, 13.2], [-23, 19.5], [-31, 23.5], [-37, 24.5]];
  const station = new GaitCamera({ path: [...inCar, ...outside], speed: 1.15, seed: 11, ...walker });
  // Car boundaries in car A's model space: a gangway where two carriages meet.
  const gangways = cars.slice(0, -1).map((c, i) => (c.z - c.length / 2 + cars[i + 1].z + cars[i + 1].length / 2) / 2);
  const carAt = (z) => cars.reduce((best, c) => (Math.abs(z - c.z) < Math.abs(z - best.z) ? c : best), cars[0]).name;
  return { one, two: second, station, cars, gangways, carAt, BZ };
}

/** Each walk's body z every 0.05 s: when it first comes within `before` metres of z (walking -z). */
function reachesZ(walk, start, z, before) {
  for (let u = 0; u <= walk.duration; u += 0.05) {
    const s = walk.at(u);
    if (s.position[2] - s.bob[2] <= z + before) return start + u;
  }
  return start + walk.duration;
}

/** The doors on the walks, as buildTrain's: open 2 s to 0.5 s before the body is 1.2 m away, shut 3 s after it is through. */
export function walkDoors(w) {
  const BZ = w.BZ, list = [['CarA_VestibuleDoor_R', 0, -7.36], ['CarA_EndDoor_R', 0, -8.4]];
  for (const { name, z } of w.cars.slice(1, -1))
    list.push([`${name}_EndDoor_F`, 1, z + 8.4], [`${name}_VestibuleDoor_F`, 1, z + 7.36], [`${name}_VestibuleDoor_R`, 1, z - 7.36], [`${name}_EndDoor_R`, 1, z - 8.4]);
  list.push(['CarB_EndDoor_F', 1, BZ + 8.4], ['CarB_VestibuleDoor_F', 1, BZ + 7.36], ['CarB_SaloonDoor', 1, BZ + 0.06]);
  return list.map(([name, k, z]) => {
    const walk = k ? w.two : w.one, start = WALK_STARTS[k];
    const open = reachesZ(walk, start, z, 1.2), through = reachesZ(walk, start, z, -0.6);
    return { name, opens: open - 2, opened: open - 0.5, shuts: through + 3, shut: through + 4.5 };
  });
}

// ------------------------------------------------------------------------------------------------ the edit
/** A literal (`export const NAME = ...;`) of last-train.js, evaluated: the cuts, the shot library and the cut cards. */
export function filmLiteral(source, name) {
  const start = source.indexOf(`export const ${name} = `);
  if (start < 0) throw new Error(`last-train.js has no ${name}`);
  const open = start + `export const ${name} = `.length;
  let depth = 0, i = open, line = false;
  for (; i < source.length; i++) {
    const c = source[i];
    if (line) {
      if (c === '\n') line = false;
      continue;
    }
    if (c === '/' && source[i + 1] === '/') line = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') if (--depth === 0) break;
  }
  // The text is a plain data literal (numbers, strings, arrays, objects) from the film's own tracked source file; the
  // full cut's chapters come in as `...FULL.cuts` and `...FULL.cards` from last-train-full.js, which is engine-free.
  return new Function('FULL', `return ${source.slice(open, i + 1)};`)(fullCuts());
}

/**
 * The edit as sound segments: each piece of film footage split into its cut's spans of the story clock (with the named
 * camera), each graphic piece a `graphic` segment. `at` and `length` are edit seconds.
 */
/**
 * A footage file of the film: its story spans and its cards in footage seconds, or null for a graphic. A cut by name;
 * a film made of a cut's numbered chapters played in order (`last-train-full` is `full-0` to `full-8`, as
 * last-train-full.film.json assembles them); a shot of the library; or the whole story (`last-train`).
 */
export function footage(name, film) {
  const id = name.replace(/^last-train-?/, '');
  if (film.cuts[id]) return { spans: film.cuts[id], cards: film.cards[id] ?? [] };
  const chapters = Object.keys(film.cuts)
    .filter((key) => key.startsWith(`${id}-`) && /^\d+$/.test(key.slice(id.length + 1)))
    .sort((a, b) => a.slice(id.length + 1) - b.slice(id.length + 1));
  if (chapters.length) {
    let offset = 0;
    const cards = [];
    for (const key of chapters) {
      for (const card of film.cards[key] ?? []) cards.push({ ...card, from: card.from + offset, to: card.to + offset });
      offset += film.cuts[key].reduce((sum, [a, b]) => sum + b - a, 0);
    }
    return { spans: chapters.flatMap((key) => film.cuts[key]), cards };
  }
  const shot = film.library.find((s) => s.name === id);
  if (shot) return { spans: [[shot.from, shot.to]], cards: [] };
  return id === '' ? { spans: [[0, film.library.at(-1).to]], cards: [] } : null;
}

export function segments(edit, film) {
  const out = [];
  let at = 0;
  for (const piece of edit.picture) {
    const spans = footage(piece.footage, film)?.spans;
    if (!spans) {
      out.push({ at, length: piece.to - piece.from, kind: 'graphic', footage: piece.footage, from: piece.from });
      at += piece.to - piece.from;
      continue;
    }
    // Walk the cut's spans in footage time, keeping the parts inside [from, to].
    let local = 0;
    for (const [a, b, camera = null] of spans) {
      const from = Math.max(piece.from, local), to = Math.min(piece.to, local + b - a);
      if (to > from) {
        out.push({ at: at + from - piece.from, length: to - from, kind: 'film', footage: piece.footage, story: a + from - local, camera, u: from - local });
      }
      local += b - a;
    }
    at += piece.to - piece.from;
  }
  if (Math.abs(at - edit.seconds) > 1e-6) throw new RangeError(`The edit's pieces run ${at} s, it says ${edit.seconds} s`);
  return out;
}

/** The house cards in edit seconds: the edit's own `cards`, else each film piece's cut cards moved to the edit. */
export function editCards(edit, film) {
  if (edit.cards) return edit.cards;
  const cards = [];
  let at = 0;
  for (const piece of edit.picture) {
    for (const card of footage(piece.footage, film)?.cards ?? [])
      if (card.to > piece.from && card.from < piece.to)
        cards.push({ ...card, from: at + Math.max(card.from, piece.from) - piece.from, to: at + Math.min(card.to, piece.to) - piece.from });
    at += piece.to - piece.from;
  }
  return cards;
}

// ------------------------------------------------------------------------------------------------ the listener
/**
 * Where the ear is for a camera at story time `t`, `u` seconds into its span: `inside` the vehicle it rides in (or
 * null outside), `window` how open the nearest window is, `distance` metres to the nearest vehicle and to the
 * locomotive, `height` metres over the ground (for the wind), `stream` and `birds` 0 to 1, `focus` the axles it hears
 * best ('train', 'loco' or a vehicle's front bogie).
 */
export function listener({ track, times, train, w }, camera, t, u) {
  // The run's reference is car A's place (buildTrain): the train's head and tail and the locomotive follow from it.
  const loco = times.centre(train[0], t);
  const head = loco + train[0].length / 2, tail = times.centre(train.at(-1), t) - train.at(-1).length / 2;
  const fromTrack = (c, lateral, up = 0) => Math.hypot(lateral, up, Math.max(0, c - head, tail - c));
  const fromLoco = (c, lateral, up = 0) => Math.hypot(lateral, up, c - loco);
  const out = (distance, loco, height, extra = {}) => ({ inside: null, window: 1, distance, loco, height, stream: 0, birds: 0.3, focus: 'train', ...extra });
  const ride = (car, window, extra = {}) => ({ inside: car, window, distance: 2, loco: 40, height: 3, stream: 0, birds: 0, focus: car, ...extra });
  const viaductC = 940;
  switch (camera) {
    case 'A1':
    case null:
      break;
    case 'A2':
    case 'A2b':
      return out(fromTrack(viaductC, 30, 10), fromLoco(viaductC, 30, 10), 45, { stream: 0.55, birds: 0.1 });
    case 'B1': {
      const k = clamp(t >= 200 ? (t - 200) / 53 : t / 16);
      return out(fromTrack(viaductC - 90 + 60 * k, 170 - 40 * k, -35 + 110 * k), fromLoco(viaductC, 150, 40), 30 + 80 * k, { stream: 0.7 - 0.6 * k, birds: 0.05 });
    }
    case 'B2':
      return out(fromTrack(viaductC, 16, 60), fromLoco(viaductC, 16, 60), 1.6, { stream: 1, birds: 0.15, under: 1 });
    case 'B3':
      return ride('CarA', 1, { stream: 0.18, height: 70 });
    case 'A3':
      break;
    case 'A4':
      return out(32, 32 + 15, 4, { birds: 0.35 });
    case 'A4w':
      return out(80, 85, 18, { birds: 0.3 });
    case 'A5':
      return out(3.4, 3.4, 2.6, { focus: 'Loco', birds: 0.2 });
    case 'A6':
      return out(1.9, 30, 0.6, { focus: 'CarA', birds: 0.2 });
    case 'A10':
      return ride('CarB', 0);
    case 'A14':
      return ride('CarB', 0.1);
    case 'A22':
      return out(260, 300, 24, { birds: 0.4, village: 0.5 });
    case 'B10':
      return out(450, 450, 380, { birds: 0 });
    // The full cut's cameras (last-train.js, last-train-full.js CAMERA_WINDOWS).
    case 'A1b':
      return out(fromTrack(viaductC - 40 + 1.5 * u, 200 - 2 * u, 30), fromLoco(viaductC, 200, 30), 40, { stream: 0.5, birds: 0.15 });
    case 'A2c':
      return out(fromTrack(viaductC - 55 + 3 * u, 30, 10), fromLoco(viaductC - 55 + 3 * u, 30, 10), 45, { stream: 0.55, birds: 0.1 });
    case 'B1b': {
      const k = clamp(u / 12);
      return out(fromTrack(viaductC - 70 + 40 * k, 150 - 30 * k, -40 + 90 * k), fromLoco(viaductC, 150, 40), 25 + 80 * k, { stream: 0.7 - 0.6 * k, birds: 0.05 });
    }
    case 'A8c':
      return ride('CarA', 0.15);
    case 'A9':
    case 'A11':
    case 'A12':
    case 'B13':
      // Compartment 4, its drop window lowered.
      return ride('CarA', 1);
    case 'A10r':
      return ride('CarB', 0);
    case 'B4':
    case 'B4x': {
      // Beside the line at a portal: only the part of the train out in the open is heard directly; the rest rumbles
      // in the bore behind the portal.
      const tunnel = track.structures.find((s) => s.type === 'tunnel');
      const lower = camera === 'B4', c = lower ? tunnel.from - 45 + 0.5 * u : tunnel.to + 50 + 0.5 * u;
      const openHead = lower ? Math.min(head, tunnel.from) : head, openTail = lower ? tail : Math.max(tail, tunnel.to);
      const buried = openHead <= openTail;
      const portal = Math.hypot(lower ? 9 : 8, 2, (lower ? tunnel.from : tunnel.to) - c);
      const d = buried ? Math.max(60, portal * 1.5) : Math.hypot(lower ? 9 : 8, 2, Math.max(0, c - openHead, openTail - c));
      return out(d, buried ? Math.max(60, portal * 1.5) : fromLoco(c, 9, 2), 2.5, { birds: 0.3 });
    }
    case 'B5':
      return out(2.6, 2.6, 5.4, { focus: 'Loco', birds: 0.1, pantograph: 1 });
    case 'B7':
      return out(5.5, fromLoco(times.centre(train[2], t) + 14, 5.5, 1.4), 1.4, { birds: 0.4 });
    case 'B11':
      return out(400, 420, 25, { stream: 0.3, birds: 0.1 });
    case 'B12':
      return out(fromTrack(3450 + 30 - 0.3 * u, 3.6, 1.6), fromLoco(3450 + 30 - 0.3 * u, 3.6, 1.6), 1.9, { birds: 0.5, village: 1 });
    case 'A18':
    case 'A19':
      return out(Math.max(120, fromTrack(3450 - 60, 120)), 150, 2, { birds: 0.6, village: 1 });
    case 'A20':
      return out(fromTrack(3450 - 15 + 0.4 * u, 3.2, 1.6), fromLoco(3450 - 15, 3.2, 1.6), 1.9, { birds: 0.5, village: 1 });
    default:
      throw new RangeError(`No listener for the camera ${camera}; add it to last-train-sound-timeline.mjs`);
  }
  // The story's own camera (and A1, A3, which are shots 1 and 2, also in the crossing and the line runs).
  if (camera === 'A3' && t >= 300) return out(fromTrack(times.forest, 2.7, 0.5), fromLoco(times.forest, 2.7, 0.5), 0.5, { birds: 0.7, forest: 1 });
  if (t < 16 || (camera === 'A1' && t >= 200)) {
    const k = Math.min(t >= 200 ? ((t - 200) * 16) / 53 : t, 15.99), dir = SHOT1.target.map((v, i) => v - SHOT1.position[i]), len = Math.hypot(...dir);
    const ear = SHOT1.position.map((v, i) => v + (dir[i] / len) * 3.2 * k + (i === 1 ? 0.4 * k : 0));
    const far = (c) => {
      const p = track.at(track.distanceAt(c)).position;
      return Math.hypot(p[0] - ear[0], p[1] - ear[1], p[2] - ear[2]);
    };
    let near = Infinity;
    for (let c = tail; c <= head; c += 4) near = Math.min(near, far(c));
    return out(near, far(loco), 25, { stream: 0.35, birds: 0.2 });
  }
  if (t < 28) return out(fromTrack(times.forest, 2.7, 0.5), fromLoco(times.forest, 2.7, 0.5), 0.5, { birds: 0.7, forest: 1 });
  if (t < 33.5) return out(Math.max(1.5, 9.5 - (t - 28) * 1.4), 25, 3, { birds: 0.3 });
  if (t < 48) return ride('CarA', t < 46 ? 1 : 0.6);
  if (t < 100) {
    const k = t < WALK_STARTS[1] ? 0 : 1, walk = k ? w.two : w.one, s = walk.at(Math.max(0, t - WALK_STARTS[k]));
    const z = s.position[2] - s.bob[2];
    const gangway = Math.max(0, ...w.gangways.map((g) => 1 - Math.abs(z - g) / 1.2));
    return ride(w.carAt(z), 0.15, { gangway });
  }
  if (t < SHOT6_START) return ride('CarA', 1);
  if (t < 170) {
    const s = w.station.at(t - SHOT6_START), [eu, ev] = [s.position[0], s.position[2]];
    if (ev < 1.5) return ride('CarA', 0.5, { birds: 0.3 });
    const c = 3450 + eu;
    return out(fromTrack(c, ev), fromLoco(c, ev), 1.6, { birds: 0.5, village: 1, fountain: Math.hypot(eu + 19, ev - 12) });
  }
  return out(260, 300, 24, { birds: 0.4, village: 0.5 });
}

/** Squeal level 0 to 1 for a curve of curvature `k` (1/m): none above 300 m radius, full at 110 m and tighter. */
export const squealOf = (k) => clamp((Math.abs(k) - 1 / 300) / (1 / 110 - 1 / 300));
