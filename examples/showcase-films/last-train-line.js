// Last Train's line and timetable: the one copy the picture (last-train.js) and the sound (last-train-sound-timeline.mjs)
// both use. The film's own values live here (where the train stops, how fast each run goes, the consist's wheels);
// the track, its structures, the runs and the timetable are @margoengine/physics/rail's. Engine-only, no GPU, so the
// sound and its tests run it in Node.
import { RailConsist } from '@margoengine/cinematic/rail';
import { RailTrack, readRailSchedule, readRailSpec } from '@margoengine/physics/rail';
import { rotateByQuaternion } from '@margoengine/math/quat';
import { railBakeKey } from '../../tools/shot/rail-bake-key.mjs';
import SCHEDULE from './last-train-timetable.json' with { type: 'json' };

export { SCHEDULE };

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
export const PROFILE = [
  [0, 1286],
  [850, 1317],
  [1050, 1320],
  [1550, 1333],
  [2350, 1349],
  [3330, 1371],
  [3530, 1372],
  [4200, 1395],
];
/** The grade of `PROFILE` at a chainage, per mille (rise over run between its knots). */
export const gradeAt = (chainage) => {
  const i = Math.max(
    0,
    Math.min(
      PROFILE.length - 2,
      PROFILE.findLastIndex(([c]) => c <= chainage),
    ),
  );
  const [c0, h0] = PROFILE[i],
    [c1, h1] = PROFILE[i + 1];
  return (1000 * (h1 - h0)) / (c1 - c0);
};

/**
 * Runs the full cut's added windows play (last-train-full.js WINDOWS): the timetable's runs (last-train-timetable.json)
 * whose `film.seconds` says how long a window shows them, each a train in daylight outside the tunnel at a steady speed
 * from a front-buffer chainage for a stretch of the line no other window shows. They run after the free window's end
 * (the train stands hidden from 1000 to 1999 s; last-train.js shows it again from 2000 s).
 */
export const STORY_RUNS = SCHEDULE.runs
  .filter((r) => r.film?.seconds)
  .map(({ name, start, chainage, speed, film }) => ({ name, start, chainage, speed, seconds: film.seconds }));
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
  { start: 100, chainage: STOP - 64, speed: 8, stopAt: STOP },
  { start: 200, chainage: 884, speed: 5.4 },
  { start: 300, chainage: FOREST_CHAINAGE - 7.2, speed: 6 },
  { start: 600, chainage: 1098, speed: 6.3 },
  { start: 700, chainage: 1600, speed: 12, changes: [{ at: 850, over: 24, by: -12 }] },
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
 * The film's timetable (last-train-timetable.json, read onto `track` by readRailSchedule): each run starts with the
 * front buffer at a chainage, at a speed, with its speed changes. `front(t)`, `centre(vehicle, t)` (a vehicle's centre,
 * placed by distance along the train) and `forest` are chainages, `distance(t)` metres along the track.
 */
export function timetable(track) {
  const { timetable: table, marks } = readRailSchedule(SCHEDULE, track),
    forest = marks.forest;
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

/** Frames a second the rail bake keeps: the film's 24. */
export const RAIL_BAKE_RATE = { num: 24, den: 1 };

/**
 * The rail bake (@margoengine/physics/rail loadRailBake) of the film's train: its options and its cache key
 * (tools/shot/rail-bake-key.mjs), the same in the bake job (last-train-rail-bake.mjs) and the page that reads it. Each
 * car is its library spec (`specFile`, rail-spec.json, readRailSpec) placed by `consist` (consist.json) on `track`
 * (`line` of track-centreline.json); the bake covers the timetable to the end of its last shown run. `commit` is the
 * engine commit the bake runs on (a page's __MARGO_ENGINE_COMMIT__). Resolves `{ options, key }`.
 */
export async function railBake({ specFile, consist, track, commit }) {
  const spec = readRailSpec(specFile),
    times = timetable(track),
    lead = times.table.distance(times.table.start);
  const train = vehicles(consist);
  const cars = consist.vehicles.map((v, i) => ({ ...spec.car(v.node), track, distance: lead + train[i].rail.origin }));
  // consist.json's coupling, a screw coupling and buffers: the European buffers-and-chain type, coupled at rest.
  if (!/screw coupling/.test(consist.coupling?.type ?? ''))
    throw new Error(`No coupler type for consist coupling ${JSON.stringify(consist.coupling)}`);
  const couplers = cars
    .slice(1)
    .map((c, i) => ({ front: i, rear: i + 1, restDistance: cars[i].distance - c.distance, type: 'buffers-and-chain' }));
  const last = SCHEDULE.runs.at(-1),
    end = last.start + (last.film?.seconds ?? 0);
  const options = { cars, couplers, timetable: times.table, end, rate: RAIL_BAKE_RATE };
  return { options, key: await railBakeKey({ track, spec: { spec: specFile, consist }, schedule: SCHEDULE, commit }) };
}

/**
 * The train's state from its rail bake, the one source for the picture and the sound: `at(t)` the consist placed at
 * story time t (the bake's start at the earliest), and `frame(placed)` a placed vehicle's body frame as the picture
 * reads it: `origin` (rail level under the body), `right`, `gravity` (felt, on the body's left, up and forward) and
 * `toWorld(local)` (body axes +x left, +y up, +z forward to the world).
 */
export function bakedTrainState(bake) {
  const consist = new RailConsist({ bake }),
    start = bake.timetable.start;
  return {
    consist,
    at: (t) => consist.at(Math.max(t, start)),
    frame(placed) {
      const { position, quaternion } = placed.body;
      const toWorld = (local) => {
        const r = rotateByQuaternion(local, quaternion, new Float64Array(3));
        return Float64Array.of(position[0] + r[0], position[1] + r[1], position[2] + r[2]);
      };
      const left = rotateByQuaternion([1, 0, 0], quaternion, new Float64Array(3));
      return { origin: position, right: Float64Array.of(-left[0], -left[1], -left[2]), gravity: placed.felt, toWorld };
    },
  };
}
