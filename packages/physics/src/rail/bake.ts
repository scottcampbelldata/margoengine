// A deterministic bake of a scheduled train, run by run: each run is simulated from its own start (cars on the
// timetable, suspension at rest) on a fresh PhysicsWorld at the film rate, and cached, so picture, sound and cameras
// read any time in any order and always get the same numbers. Stored in the physics pose-bake format (ship-ride's
// bake-format: position and rotation, then the car's state words), read back with its interpolation.
import { MargoError } from '@margoengine/math/errors';
import { rotationToQuaternion } from '@margoengine/math/quat';
import { bakedPose, bakeKey, poseBake, POSE_WORDS, type BakeRate, type PoseBakeData } from '../ship-ride/bake-format.js';
import { regionWords } from '../world/memory.js';
import { PhysicsWorld } from '../world/world.js';
import { carOf, DISTANCE, readCar, SPEED, type Car, type RailCarSpec, type RailCarState } from './car.js';
import { RailRun, RailTimetable } from './schedule.js';
import type { RailFinding } from './scheduled.js';
import { RailSolver, type RailCoupler } from './index.js';

/** What a {@link RailBake} simulates. */
export interface RailBakeOptions {
  /** The cars, each at its distance at the timetable's start (its `speed` left out). */
  readonly cars: readonly RailCarSpec[];
  readonly couplers?: readonly RailCoupler[];
  readonly timetable: RailRun | RailTimetable;
  /** The last timetable second the bake must cover. */
  readonly end: number;
  /** Frames a second the bake keeps. Default 60 / 1. */
  readonly rate?: BakeRate;
  /** World gravity, m/s^2. Default [0, -9.80665, 0]. */
  readonly gravity?: readonly [number, number, number];
}


/**
 * A scheduled train baked run by run on first read; made by `loadRailBake` (this module and the physics world it steps
 * on load only when a bake is made). `read(car, time)` is the car's full state at any timetable time
 * (between frames, the state words linearly; distance and speed exactly the timetable's). A run whose schedule the
 * train cannot deliver throws a `failed` MargoError carrying `findings` (see RailSolver.findings): a schedule that
 * cannot be run is never baked.
 */
export class RailBake {
  readonly timetable: RailTimetable;
  readonly end: number;
  readonly rate: BakeRate;
  /** The cars' specs as given, the one source of their geometry for posing (`@margoengine/cinematic/rail` RailConsist). */
  readonly cars: readonly RailCarSpec[];
  private readonly options: RailBakeOptions;
  private readonly built: readonly Car[];
  /** Each car's first word in a solver's car table. */
  private readonly records: readonly number[];
  private readonly offsets: readonly number[];
  private readonly runs = new Map<number, PoseBakeData>();

  /** @throws MargoError for a missing timetable, cars or end. */
  constructor(options: RailBakeOptions) {
    const { timetable, end, rate = { num: 60, den: 1 }, gravity = [0, -9.80665, 0] } = options ?? ({} as RailBakeOptions);
    if (!(timetable instanceof RailRun || timetable instanceof RailTimetable))
      throw new MargoError('state', 'Give a rail bake a RailRun or RailTimetable.');
    this.timetable = timetable instanceof RailRun ? new RailTimetable([timetable]) : timetable;
    if (!(Number.isFinite(end) && end >= this.timetable.start))
      throw new MargoError('state', "Give a rail bake a finite end at or after its timetable's start.");
    if (!Array.isArray(options.cars) || !options.cars.length) throw new MargoError('state', 'Give a rail bake its cars.');
    this.end = end;
    this.rate = rate;
    this.options = { ...options, rate, gravity };
    this.cars = options.cars;
    this.built = options.cars.map((c) => carOf(c, gravity as [number, number, number]));
    let words = 0;
    this.records = this.built.map((c) => (words += c.words) - c.words);
    const lead = this.timetable.distance(this.timetable.start);
    this.offsets = this.built.map((c) => c.distance - lead);
    poseBake({ key: '0'.repeat(16), rate, first: 0, frames: 1, bodies: 1, words: POSE_WORDS, names: [], data: new Float64Array(POSE_WORDS) });
  }

  /** Car `car`'s state at timetable time `time`, from the bake of the run the train is on then. */
  read(car: number, time: number): RailCarState {
    const spec = this.built[car];
    if (!Number.isSafeInteger(car) || !spec) throw new MargoError('state', 'Choose a configured rail car index.');
    if (!(time >= this.timetable.start && time <= this.end))
      throw new MargoError('state', `Read a rail bake between ${this.timetable.start} and ${this.end} seconds.`);
    const run = this.timetable.runs.indexOf(this.timetable.run(time));
    const pose = bakedPose(this.bake(run), car, time - this.timetable.runs[run]!.start);
    const words = Float64Array.from(pose.extra);
    words[DISTANCE] = this.timetable.distance(time) + this.offsets[car]!;
    words[SPEED] = this.timetable.speed(time);
    return readCar(words, spec);
  }

  /** The bake of run `index` (simulated on first call, then cached). */
  bake(index: number): PoseBakeData {
    const cached = this.runs.get(index);
    if (cached) return cached;
    const runs = this.timetable.runs,
      run = runs[index];
    if (!run) throw new MargoError('state', 'Choose a run of the bake timetable.');
    const { gravity, couplers } = this.options,
      rate = this.rate;
    const span = Math.min(runs[index + 1]?.start ?? this.end, this.end) - run.start;
    const frames = Math.ceil((span * rate.num) / rate.den - 1e-9) + 1; // float division: seconds to frames
    const world = new PhysicsWorld({ rate, gravity: gravity as [number, number, number] });
    const rail = new RailSolver({ id: `rail-bake-${index}` });
    const lead = this.timetable.distance(run.start);
    world.add(rail, {
      cars: this.options.cars.map((c, i) => ({ ...c, distance: lead + this.offsets[i]!, speed: undefined })),
      couplers,
      schedule: { timetable: this.timetable, at: run.start },
    });
    const n = this.built.length,
      most = Math.max(...this.built.map((c) => c.words)),
      W = POSE_WORDS + most,
      data = new Float64Array(frames * n * W),
      basis = new Array<number>(9);
    for (let f = 0; f < frames; f++) {
      if (f) world.advance(f);
      const table = regionWords(world.memory, world.fields.port(rail.carField.name)!.region) as Float64Array;
      for (let i = 0; i < n; i++) {
        const state = rail.read(i),
          at = (f * n + i) * W,
          { forward: z, up: y } = state;
        const x = [y[1] * z[2] - y[2] * z[1], y[2] * z[0] - y[0] * z[2], y[0] * z[1] - y[1] * z[0]];
        basis.splice(0, 9, ...x, ...y, ...z);
        const q = rotationToQuaternion(basis),
          length = Math.hypot(q[0], q[1], q[2], q[3]);
        data.set(state.position, at);
        for (let k = 0; k < 4; k++) data[at + 3 + k] = q[k]! / length; // float division: normalise
        data.set(table.subarray(this.records[i]!, this.records[i]! + this.built[i]!.words), at + POSE_WORDS);
      }
    }
    const findings: readonly RailFinding[] = rail.findings();
    rail.dispose();
    if (findings.length) {
      const first = findings[0]!;
      throw Object.assign(
        new MargoError(
          'failed',
          `Rail run ${first.run} cannot be run: ${first.code} on car ${first.car} at ${first.time.toFixed(3)} s, short by ${first.shortfall.toFixed(0)} N (${findings.length} findings). Ease the schedule or change the train.`,
        ),
        { findings },
      );
    }
    const key = bakeKey([
      index,
      run.start,
      run.from,
      run.initialSpeed,
      ...run.changes.flatMap((c) => [c.at, c.over, c.by]),
      span,
      rate.num,
      rate.den,
      JSON.stringify(this.options.cars.map(({ track, ...rest }) => ({ ...rest, track: track.length }))),
      JSON.stringify(couplers ?? []),
    ]); // ponytail: the track is keyed by its length only; key its points too before bakes are cached on disk
    const names = Array.from({ length: most }, (_, i) => `rail${i}`);
    const bake = poseBake({ key, rate, first: 0, frames, bodies: n, words: W, names, data });
    this.runs.set(index, bake);
    return bake;
  }
}
