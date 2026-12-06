// @margoengine/physics/rail schedule: how a train's reference point moves along its track over time. Each speed change
// blends by a smoothstep (a cubic Hermite ease), so acceleration is continuous and jerk bounded: the jerk-limited
// profile of ride-comfort practice (EN 12299:2009 ride comfort; Powell and Palacin, "Passenger stability within moving
// railway vehicles", Urban Rail Transit 1, 2015, give 1.0 to 1.5 m/s^3 as tolerable jerk).
import { MargoError } from '@margoengine/math/errors';
import type { RailTrack } from './track.js';

const smoothstep = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** A change of speed in a {@link RailRun}: `by` m/s over `over` seconds from time `at`. */
export interface RailSpeedChange {
  readonly at: number;
  readonly over: number;
  readonly by: number;
}

/** Settings of a {@link RailRun}. */
export interface RailRunOptions {
  /** The time the run starts, seconds. */
  start: number;
  /** The train's distance along the track at `start`, metres. */
  from: number;
  /** Its speed at `start`, m/s (negative runs backwards). */
  speed: number;
  /** Speed changes, any order; each eases in and out so the acceleration has no step. Default none. */
  changes?: readonly RailSpeedChange[];
}

/**
 * One run of a train along its track: a start, a speed and speed changes. Each change blends the speed by a
 * smoothstep over its seconds, so the acceleration rises and falls smoothly (peak 1.5 |by| / over, jerk at most
 * 6 |by| / over^2) and a riding body (VehicleRide) feels a real brake, not a jolt. Distance is its exact integral.
 */
export class RailRun {
  readonly start: number;
  readonly from: number;
  readonly initialSpeed: number;
  readonly changes: readonly RailSpeedChange[];
  /** @throws RangeError for a value that is not finite or a change over 0 seconds or less. */
  constructor(options: RailRunOptions) {
    const { start, from, speed, changes = [] } = options ?? ({} as RailRunOptions);
    if (![start, from, speed].every(Number.isFinite) || !Array.isArray(changes))
      throw new RangeError('Invalid rail run; pass a finite start, from and speed');
    for (const c of changes)
      if (!(Number.isFinite(c?.at) && c.over > 0 && c.over < Infinity && Number.isFinite(c.by)))
        throw new RangeError('Invalid speed change; pass a finite at and by and an over above 0 seconds');
    this.start = start;
    this.from = from;
    this.initialSpeed = speed;
    this.changes = changes.map(({ at, over, by }) => ({ at, over, by }));
  }
  /** The train's distance along the track at `time` seconds (before `start`, at its starting speed). */
  distance(time: number): number {
    if (!Number.isFinite(time)) throw new RangeError('Invalid run time; pass finite seconds');
    let s = this.from + this.initialSpeed * (time - this.start);
    // Integral of the smoothstep 3x^2 - 2x^3: x^3 - x^4 / 2, then x - 1/2 once it is done.
    for (const { at, over, by } of this.changes) {
      const x = (time - at) / over;
      s += by * over * (x <= 0 ? 0 : x >= 1 ? x - 0.5 : x * x * x - (x * x * x * x) / 2);
    }
    return s;
  }
  /** The train's speed at `time` seconds, m/s. */
  speed(time: number): number {
    if (!Number.isFinite(time)) throw new RangeError('Invalid run time; pass finite seconds');
    let v = this.initialSpeed;
    for (const { at, over, by } of this.changes) v += by * smoothstep((time - at) / over);
    return v;
  }
  /** The train's acceleration along the track at `time` seconds, m/s^2 (negative when it slows going forward). */
  acceleration(time: number): number {
    if (!Number.isFinite(time)) throw new RangeError('Invalid run time; pass finite seconds');
    let a = 0;
    // The smoothstep's slope, 6x(1 - x), over the change's seconds.
    for (const { at, over, by } of this.changes) {
      const x = (time - at) / over;
      if (x > 0 && x < 1) a += (by * 6 * x * (1 - x)) / over;
    }
    return a;
  }
  /** Where the train stands still: `{from, to}` in seconds from the run's start on (`to` Infinity if it stays). */
  stands(): { from: number; to: number }[] {
    const out: { from: number; to: number }[] = [],
      changes = [...this.changes].sort((a, b) => a.at - b.at);
    let v = this.initialSpeed,
      since = this.start;
    for (const { at, over, by } of changes) {
      if (Math.abs(v) < 1e-9 && at > since) out.push({ from: since, to: at });
      v += by;
      since = Math.max(since, at + over);
    }
    if (Math.abs(v) < 1e-9) out.push({ from: since, to: Infinity });
    return out;
  }
}

/** A timetable of runs: at any time the train is on the last run started (the first before any). */
export class RailTimetable {
  /** The runs, by start time. */
  readonly runs: readonly RailRun[];
  /** @throws RangeError for no runs or something that is not a RailRun. */
  constructor(runs: readonly RailRun[]) {
    if (!Array.isArray(runs) || !runs.length || !runs.every((r) => r instanceof RailRun))
      throw new RangeError('Invalid timetable; pass one or more RailRuns');
    this.runs = [...runs].sort((a, b) => a.start - b.start);
  }
  /** The run the train is on at `time`. */
  run(time: number): RailRun {
    if (!Number.isFinite(time)) throw new RangeError('Invalid timetable time; pass finite seconds');
    let on = this.runs[0];
    for (const r of this.runs) if (time >= r.start) on = r;
    return on;
  }
  /** The train's distance along the track at `time`. */
  distance(time: number): number {
    return this.run(time).distance(time);
  }
  /** The train's speed at `time`, m/s. */
  speed(time: number): number {
    return this.run(time).speed(time);
  }
  /** The train's acceleration along the track at `time`, m/s^2. */
  acceleration(time: number): number {
    return this.run(time).acceleration(time);
  }
  /** The first run's start, seconds. */
  get start(): number {
    return this.runs[0].start;
  }
  /** Where the train stands still: each run's stands within its own span of the timetable. */
  stands(): { from: number; to: number }[] {
    return this.runs.flatMap((r, i) => {
      const end = this.runs[i + 1]?.start ?? Infinity;
      return r
        .stands()
        .filter((w) => w.from < end)
        .map((w) => ({ from: w.from, to: Math.min(w.to, end) }));
    });
  }
}

/** A run in a `margo-rail-schedule` file: its start chainage is a number or a named mark plus metres. */
export interface RailScheduleRunJSON {
  readonly name?: string;
  readonly note?: string;
  readonly start: number;
  readonly chainage: number | { readonly mark: string; readonly plus?: number };
  readonly speed: number;
  readonly changes?: readonly RailSpeedChange[];
  /** The production's own data about the run (for example how long a film shows it); never read here. */
  readonly film?: unknown;
}

/** A `margo-rail-schedule` file, version 1. Format: docs/vehicle-library.md. */
export interface RailScheduleJSON {
  readonly format: 'margo-rail-schedule';
  readonly version: 1;
  /** What a run's chainage places on the track, for example "the leading vehicle's front buffer". */
  readonly reference: string;
  /** Named chainages: the track's point nearest a world point `[x, y, z]` (in plan). */
  readonly marks?: Readonly<Record<string, { readonly nearest: readonly [number, number, number] }>>;
  readonly runs: readonly RailScheduleRunJSON[];
}

/** A read schedule: its timetable, each run's name (or null) in timetable order, and each mark's chainage. */
export interface RailScheduleFile {
  readonly timetable: RailTimetable;
  readonly names: readonly (string | null)[];
  readonly marks: Readonly<Record<string, number>>;
}

const RUN_KEYS = new Set(['name', 'note', 'start', 'chainage', 'speed', 'changes', 'film']);
const refuseSchedule = (where: string, problem: string) =>
  new MargoError('state', `Rail schedule ${where}: ${problem}`);

/**
 * Reads a `margo-rail-schedule` file onto `track`: each run starts with the reference at its chainage (read once as a
 * distance, so the train then moves by the curve's own length). Fail closed: a wrong format or version, an unknown
 * key, a missing or non-finite value, an unknown mark or two runs at one start refuse the file with the run named.
 * @throws MargoError ('state').
 */
export function readRailSchedule(json: unknown, track: RailTrack): RailScheduleFile {
  const file = json as RailScheduleJSON;
  if (file?.format !== 'margo-rail-schedule' || file.version !== 1)
    throw refuseSchedule('file', 'give format "margo-rail-schedule", version 1.');
  if (typeof file.reference !== 'string' || !file.reference.trim())
    throw refuseSchedule('file', 'say what a run\'s chainage places ("reference").');
  if (!Array.isArray(file.runs) || !file.runs.length) throw refuseSchedule('file', 'give one or more runs.');
  const marks: Record<string, number> = {};
  for (const [name, mark] of Object.entries(file.marks ?? {})) {
    const p = mark?.nearest;
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite))
      throw refuseSchedule(`mark "${name}"`, 'give "nearest" as a finite [x, y, z].');
    marks[name] = track.chainageAt(track.nearest(p));
  }
  const starts = new Set<number>();
  const runs = file.runs.map((r, i) => {
    const where = `run ${i}${typeof r?.name === 'string' ? ` "${r.name}"` : ''}`;
    for (const key of Object.keys(r ?? {}))
      if (!RUN_KEYS.has(key)) throw refuseSchedule(where, `unknown key "${key}".`);
    if (r.name !== undefined && typeof r.name !== 'string') throw refuseSchedule(where, 'a name is a string.');
    let chainage = r.chainage;
    if (typeof chainage === 'object' && chainage !== null) {
      if (!Object.hasOwn(marks, chainage.mark))
        throw refuseSchedule(where, `no mark "${String(chainage.mark)}" in the file's marks.`);
      if (chainage.plus !== undefined && !Number.isFinite(chainage.plus))
        throw refuseSchedule(where, '"plus" is finite metres.');
      chainage = marks[chainage.mark]! + (chainage.plus ?? 0);
    }
    if (![r.start, chainage, r.speed].every(Number.isFinite))
      throw refuseSchedule(where, 'give a finite start, chainage and speed.');
    if (starts.has(r.start)) throw refuseSchedule(where, `another run also starts at ${r.start} s.`);
    starts.add(r.start);
    try {
      return {
        name: r.name ?? null,
        run: new RailRun({
          start: r.start,
          from: track.distanceAt(chainage as number),
          speed: r.speed,
          changes: r.changes ?? [],
        }),
      };
    } catch (error) {
      throw refuseSchedule(where, (error as Error).message);
    }
  });
  const timetable = new RailTimetable(runs.map((r) => r.run));
  return { timetable, names: timetable.runs.map((run) => runs.find((r) => r.run === run)!.name), marks };
}
