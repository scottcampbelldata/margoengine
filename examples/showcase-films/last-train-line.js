// Last Train's line and timetable: the one copy the picture (last-train.js) and the sound (last-train-sound-timeline.mjs)
// both use. The film's own values live here (where the train stops, how fast each run goes, the consist's wheels);
// the track, its structures, the runs and the timetable are @margoengine/cinematic/rail's. Engine-only, no GPU, so the
// sound and its tests run it in Node.
import { RailConsist, RailRun, RailTimetable, RailTrack } from '@margoengine/cinematic/rail';

/** The locomotive's front buffer stops at this chainage, by the station platform. */
export const STOP = 3462;
/** The runs' reference: the locomotive's front buffer, 6.53 m ahead of its centre. */
export const FRONT_BUFFER = 6.53;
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
