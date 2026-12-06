// Last Train's line and timetable: the one copy the picture (last-train.js) and the sound (last-train-sound-timeline.mjs)
// both use. The film's own values live here (where the train stops, how fast each run goes, the consist's wheels);
// the track, its structures, the runs and the timetable are @margoengine/physics/rail's. Engine-only, no GPU, so the
// sound and its tests run it in Node.
import { RailConsist } from '@margoengine/cinematic/rail';
import { RailRun, RailTimetable, RailTrack } from '@margoengine/physics/rail';

/** The locomotive's front buffer stops at this chainage, by the station platform. */
export const STOP = 3462;
/** The runs' reference: the locomotive's front buffer, 6.53 m ahead of its centre. */
export const FRONT_BUFFER = 6.53;
/**
 * The line's design profile, from the survey's own `profile` (track-centreline.json): top-of-rail height by chainage,
 * straight between knots. Its grades are 36.5 per mille from 0 to 850 m (the forest edge to the first viaduct), 15, 26,
 * 20 and 22 per mille on to the station (3330 m), 5 at the platform, and 34.3 per mille from 3530 m to the line's end
 * at 4180 m. The narration's "never more than 35 m per kilometre" is true of 3530 to 4180 and not of the first 850 m.
 */
export const PROFILE = [[0, 1286], [850, 1317], [1050, 1320], [1550, 1333], [2350, 1349], [3330, 1371], [3530, 1372], [4200, 1395]];
/** The grade of `PROFILE` at a chainage, per mille (rise over run between its knots). */
export const gradeAt = (chainage) => {
  const i = Math.max(0, Math.min(PROFILE.length - 2, PROFILE.findLastIndex(([c]) => c <= chainage)));
  const [c0, h0] = PROFILE[i], [c1, h1] = PROFILE[i + 1];
  return (1000 * (h1 - h0)) / (c1 - c0);
};

/**
 * Runs the full cut's added windows play (last-train-full.js WINDOWS), each a train in daylight outside the tunnel at a
 * steady speed from a front-buffer chainage at the run's start, for a stretch of the line no other window shows:
 * `grade` the 34 per mille climb above the station, `climb36` the 36.5 per mille climb through the forest edge, `air`
 * onto the first viaduct and `span` its approach to the tunnel's lower portal, `upper` the open slope above the tunnel,
 * `v2` the second viaduct and the start of the third, `v3` the third, `plain` the level run into the station. They run
 * after the free window's end (the train stands hidden from 1000 to 1999 s; last-train.js shows it again from 2000 s).
 */
export const STORY_RUNS = [
  { name: 'grade', start: 2000, chainage: 3570, speed: 5.8, seconds: 100 },
  { name: 'climb36', start: 2100, chainage: 100, speed: 6.3, seconds: 100 },
  { name: 'air', start: 2300, chainage: 700, speed: 8, seconds: 46.25 },
  { name: 'upper', start: 2400, chainage: 1600, speed: 8, seconds: 100 },
  { name: 'v2', start: 2500, chainage: 2400, speed: 5, seconds: 100 },
  { name: 'v3', start: 2600, chainage: 2780, speed: 5, seconds: 100 },
  { name: 'plain', start: 2700, chainage: 3040, speed: 5.4, seconds: 80 },
  { name: 'span', start: 2780, chainage: 880, speed: 8, seconds: 23.75 },
  { name: 'bore', start: 2850, chainage: 1090, speed: 6.3, seconds: 82 },
  { name: 'bore2', start: 2950, chainage: 1090, speed: 6.3, seconds: 82 },
];
/** The chainage of the forest edge (the forest camera's nearest point on the line, measured on the survey's centreline). */
export const FOREST_CHAINAGE = 710;
/**
 * Where the locomotive's front stands over the story clock, as steady runs `{ start, chainage, speed }` (a run holds from
 * its start until the next begins), for the checks that need a window's stretch of line without the track data: the
 * original runs as the timetable sets them (the braking and the leaving at the station held at the stop), then STORY_RUNS.
 */
export const CHAINAGE_RUNS = [
  { start: 0, chainage: 830, speed: 12 },
  { start: 16, chainage: FOREST_CHAINAGE - 12 * 4.6, speed: 12 },
  { start: 28, chainage: 1070 - 17 * 34, speed: 17 },
  { start: 100, chainage: STOP - 84, speed: 12, stopAt: STOP },
  { start: 200, chainage: 884, speed: 5.4 },
  { start: 300, chainage: FOREST_CHAINAGE - 7.2, speed: 6 },
  { start: 600, chainage: 1098, speed: 6.3 },
  { start: 700, chainage: 1600, speed: 12 },
  { start: 1000, chainage: 4000, speed: 0 },
  ...STORY_RUNS,
];
/** The locomotive's front chainage at story time `t`, by CHAINAGE_RUNS. */
export function frontChainage(t) {
  const run = CHAINAGE_RUNS.findLast((r) => r.start <= t);
  if (!run) throw new RangeError(`No run at story time ${t}`);
  const c = run.chainage + run.speed * (t - run.start);
  return run.stopAt === undefined ? c : Math.min(run.stopAt, c);
}
/** The story clock from which the hidden train of the free window shows again (the added runs begin here). */
export const SHOWN_AGAIN = 2000;

/** Car A's centre stands 15.41 m behind the locomotive's: the film's runs, cameras and stop are keyed to car A. */
export const CAR_A_OFFSET = -15.41;
/** Shot 2's camera, low at the forest edge; the runs past it are timed to it. */
export const FOREST_CAMERA = [-1087.39, 1311.83, 2091.69];
/** Wheelbase of a bogie in metres (not in consist.json): the metre-gauge Bo'Bo' locomotive's and a carriage bogie's. */
export const WHEELBASE = { Loco: 2.4, other: 1.8 };
/** Wheel radius on the tread, metres, as the train model's wheelset nodes stand. */
export const WHEEL_RADIUS = { Loco: 0.47, other: 0.35 };
/**
 * The line's cant, designed from its curves (the survey gives none): balanced for 12 m/s (43 km/h, the line speed of the
 * film's runs), at most 0.095 rad, 100 mm over the metre gauge's 1055 mm rail-centre base (the metre-gauge limit
 * found, 90 to 100 mm; no Rhaetian Railway figure was found).
 */
export const CANT = { speed: 12, max: 0.095 };

/**
 * The valley lane's track-centreline.json as a RailTrack: top of rail every `spacing` m of chainage, its tunnel and
 * viaducts, and the station's platform, all by chainage; its cant from the data, or designed from the curves (CANT).
 */
export function line(data) {
  const structures = data.structures.map((s) => ({ type: s.type, from: s.c0, to: s.c1 }));
  const platform = data.station?.platform_chainage;
  if (platform) structures.push({ type: 'station', from: platform[0], to: platform[1] });
  return new RailTrack({
    points: data.centreline,
    chainage: data.centreline.map((_, i) => i * data.spacing),
    structures,
    ...(data.cant ? { cant: data.cant } : { designCant: CANT }),
  });
}

/** Car A's centre along the model (consist.json centre_z), the reference every vehicle and the walk stand from. */
export function carACentre(consist) {
  const centreA = consist.vehicles?.find((v) => v.node === 'CarA')?.centre_z;
  if (centreA === undefined) throw new Error('The train consist names no CarA');
  return centreA;
}

/**
 * The Train lane's consist.json as the film's vehicles: each centre's chainage offset from the runs' reference
 * (`timetable(track).centre` places it by distance), half its bogie spacing, its length, its axles from its centre (front first), and its RailVehicle for
 * RailConsist (positions from the front buffer).
 */
export function vehicles(consist) {
  const centreA = carACentre(consist);
  return consist.vehicles.map((v) => {
    const offset = v.centre_z - centreA + CAR_A_OFFSET,
      half = v.bogie_centres_z[0] - v.centre_z,
      base = WHEELBASE[v.node] ?? WHEELBASE.other,
      centre = offset - FRONT_BUFFER;
    return {
      name: v.node,
      offset,
      half,
      length: v.length_over_buffers,
      axles: v.bogie_centres_z.flatMap((b) => [b - v.centre_z + base / 2, b - v.centre_z - base / 2]),
      rail: {
        bogies: v.bogie_centres_z.map((b) => centre + b - v.centre_z),
        axles: [base / 2, -base / 2],
        wheelRadius: WHEEL_RADIUS[v.node] ?? WHEEL_RADIUS.other,
        origin: centre,
      },
    };
  });
}

/**
 * The film's timetable on `track`: each run starts with the front buffer at a chainage (read as a distance once,
 * so the train moves by the curve's own length), at a speed, with its speed changes. `front(t)`, `centre(vehicle, t)`
 * (a vehicle's centre, placed by distance along the train) and `forest` are chainages, `distance(t)` metres along the
 * track.
 */
export function timetable(track) {
  const forest = track.chainageAt(track.nearest(FOREST_CAMERA));
  const run = (start, chainage, speed, changes = []) =>
    new RailRun({ start, from: track.distanceAt(chainage), speed, changes: changes.map(([at, over, by]) => ({ at, over, by })) });
  const table = new RailTimetable([
    // Shot 1 over the gorge viaduct, shot 2 past the forest edge, shots 3 and 4 into the train and through the tunnel.
    run(0, 830, 12),
    run(16, forest - 12 * 4.6, 12),
    run(28, 1070 - 17 * 34, 17),
    // Shots 5 to 7: 12 m/s, braking from 102 s over 10 s (60 m) to the stop at 112 s, standing, away from 158 s.
    run(100, STOP - 84, 12, [
      [102, 10, -12],
      [158, 22, 11],
    ]),
    // The full cut's continuous sequences. The cold open: car A's centre rolls onto the gorge viaduct (chainage 849)
    // at 200 s and the last carriage's tail reaches the tunnel's lower portal (1070) at 253 s, 5.4 m/s. Chapter one:
    // from the forest edge as shot 2 sees the train pass it (its 20 s at 300 s), at 6 m/s out onto the gorge viaduct.
    run(200, 884, 5.4),
    run(300, forest - 7.2, 6),
    // Chapter four through the tunnel at 6.3 m/s (600 to 680 s); chapters two and seven past the upper portal over the
    // second and third viaducts (700 to 840 s); from 1000 s (the free window) the train stands hidden at the far end.
    run(600, 1098, 6.3),
    run(700, 1600, 12),
    run(1000, 4000, 0),
    // The added windows (STORY_RUNS): a steady climb or run each, in daylight.
    ...STORY_RUNS.map((r) => run(r.start, r.chainage, r.speed)),
  ]);
  return {
    table,
    runs: table.runs,
    forest,
    distance: (t) => table.distance(t),
    front: (t) => track.chainageAt(table.distance(t)),
    speed: (t) => table.speed(t),
    acceleration: (t) => table.acceleration(t),
    run: (t) => table.run(t),
    centre: (vehicle, t) => track.chainageAt(table.distance(t) + vehicle.rail.origin),
  };
}

/**
 * The train's state, the one source for the picture and the sound: a RailConsist per run (each run's bodies ride
 * from its start; vehicle k of run i rides with seed 31 i + k), and `at(t)` the consist of the run at story time t,
 * placed: speed, acceleration, braking and deceleration, and every car's, bogie's and wheelset's pose and motion.
 * `ride` null for the sound, which needs no body sway.
 */
export function trainState(track, train, times, ride = { rider: 'seated', ratedSpeed: 15 }) {
  const consists = times.runs.map(
    (run, i) => new RailConsist({ track, vehicles: train.map((v) => v.rail), run, ride: ride && { ...ride, seed: (ride.seed ?? 0) + 31 * i } }),
  );
  return {
    consists,
    at(t) {
      const run = times.run(t);
      return consists[times.runs.indexOf(run)].at(Math.max(t, run.start));
    },
  };
}
