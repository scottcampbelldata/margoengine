// @margoengine/physics/schedule: one schedule format for every vehicle class (`margo-schedule`, version 1), read onto a
// route, and the one state every consumer reads. A schedule says where a vehicle starts, its speeds, where it stops and
// for how long, when it departs, which intent groups (doors, hatches, ramps) open and close, what crew and passengers do
// and when damage strikes. The motion compiles to the rail system's own `RailRun` and `RailTimetable` (the smoothstep
// speed change, jerk bounded), so a rail schedule read here gives the very numbers `readRailSchedule` gives.
//
// Sources. The vocabulary follows timetable practice: arrival, dwell and departure at a stop, running time between
// (I. A. Hansen and J. Pachl, eds., Railway Timetabling and Operations, 2nd ed., Eurailpress 2014, ch. 4; the GTFS
// Schedule reference, stop_times.txt arrival_time and departure_time, https://gtfs.org/documentation/schedule/reference/).
// A speed change is a cubic smoothstep: peak acceleration 1.5 |dv| / T and peak jerk 6 |dv| / T^2, so the shortest change
// within an acceleration limit a and jerk limit j is T = max(1.5 |dv| / a, sqrt(6 |dv| / j)) (the jerk-limited profiles
// of P. Lambrechts, M. Boerlage and M. Steinbuch, "Trajectory planning and feedforward design for electromechanical
// motion systems", Control Engineering Practice 13(2), 145-157, 2005; L. Biagiotti and C. Melchiorri, Trajectory
// Planning for Automatic Machines and Robots, Springer 2008, section 3.4, the cubic polynomial). The default jerk is the
// tolerable 1.5 m/s^3 of D. P. Powell and R. Palacin, "Passenger stability within moving railway vehicles: limits on
// maximum longitudinal acceleration", Urban Rail Transit 1(2), 95-103, 2015, which also gives the defaults for
// acceleration and braking for standing passengers. A stop brakes so the smoothstep's distance, v T / 2, ends exactly at
// the mark. The file's structure is published as a JSON Schema (draft 2020-12, https://json-schema.org/draft/2020-12).
import { MargoError } from '@margoengine/math/errors';
import { RailRun, RailTimetable, type RailScheduleJSON, type RailSpeedChange } from '../rail/schedule.js';
import { routeFrame, speedLimitAt, type Route, type RouteFrame } from './route.js';

/** A place on the route: metres along it, a named mark plus metres, or (rail) a chainage or a mark plus chainage metres. */
export type SchedulePosition =
  | number
  | { readonly mark: string; readonly plus?: number }
  | { readonly chainage: number | { readonly mark: string; readonly plus?: number } };

/** A time: seconds, an earlier entry's time plus seconds, or when the reference passes a place plus seconds. */
export type ScheduleWhen =
  | number
  | { readonly after: string; readonly plus?: number }
  | { readonly passes: SchedulePosition; readonly plus?: number };

/** One entry of a schedule: one verb, with an optional name (so others can be timed after it), note and film data. */
export interface ScheduleEntryJSON {
  readonly name?: string;
  readonly note?: string;
  /** The production's own data about the entry; never read here. */
  readonly film?: unknown;
  /** Begins a run: at `time` the reference is `at` with `speed` (m/s, negative backwards). A later start is a new run. */
  readonly start?: { readonly time: number; readonly at: SchedulePosition; readonly speed: number };
  /** A raw speed change: `by` m/s over `over` seconds from `at` (a `margo-rail-schedule` change). */
  readonly change?: RailSpeedChange;
  /** Eases to `to` m/s from `at`, over `over` seconds (default the shortest the limits allow). */
  readonly speed?: { readonly to: number; readonly at: ScheduleWhen; readonly over?: number };
  /** Brakes to a stand with the reference exactly `at`; `dwell` seconds there before the next depart (if untimed). */
  readonly stop?: { readonly at: SchedulePosition; readonly dwell?: number; readonly over?: number };
  /** Leaves a stand for `speed` m/s at `at` (default the stop's arrival plus its dwell). */
  readonly depart?: { readonly speed: number; readonly at?: ScheduleWhen; readonly over?: number };
  /**
   * Opens (`open` true) or closes an intent group of the vehicle's asset (doors, hatches, ramps) at `at`; `to` is how far
   * open, 0 to 1 (default 1 when opening; a partly lowered window is 0.4). How fast it travels is the asset's joint data.
   */
  readonly intent?: { readonly group: string; readonly open: boolean; readonly to?: number; readonly at: ScheduleWhen };
  /** A crew or passenger action: `who` does `do` from `at` until `until`, optionally at a place on the route. */
  readonly action?: { readonly who: string; readonly do: string; readonly at: ScheduleWhen; readonly until?: ScheduleWhen; readonly where?: SchedulePosition };
  /** A damage trigger: `what` (a damage intent of the asset) at `at`, its `cause` and place. */
  readonly damage?: { readonly what: string; readonly at: ScheduleWhen; readonly cause?: string; readonly where?: SchedulePosition };
}

/** A `margo-schedule` file, version 1. Format: docs/vehicle-library.md, schema {@link MARGO_SCHEDULE_SCHEMA}. */
export interface ScheduleJSON {
  readonly format: 'margo-schedule';
  readonly version: 1;
  /** What the schedule's position places on the vehicle, for example "the front buffer" or "midship". */
  readonly reference: string;
  /** The vehicle class or library id the schedule was written for (documentation; default none). */
  readonly vehicle?: string;
  /** Acceleration, braking (m/s^2) and jerk (m/s^3) limits for untimed changes and the check of timed ones. */
  readonly limits?: { readonly accel?: number; readonly decel?: number; readonly jerk?: number };
  /** Named places: metres along the route, the route's point nearest a world point, or (rail) a chainage. */
  readonly marks?: Readonly<Record<string, { readonly at: number } | { readonly nearest: readonly [number, number, number] } | { readonly chainage: number }>>;
  /** The one place the whole run is in, by the id a place library knows (shorthand for one leg from 0). Not with `places`. */
  readonly place?: string;
  /**
   * The places the run passes through, in route order: each leg's place id from metres along the route or a mark (and
   * metres), and optionally the era it is dressed in. They never change the motion; `placeRun` reads them.
   */
  readonly places?: readonly { readonly place: string; readonly from?: number | { readonly mark: string; readonly plus?: number }; readonly era?: string }[];
  readonly entries: readonly ScheduleEntryJSON[];
}

/** Default limits: Powell and Palacin 2015's acceleration and braking for standing passengers, and its 1.5 m/s^3 jerk. */
export const SCHEDULE_LIMITS = Object.freeze({ accel: 1.0, decel: 1.0, jerk: 1.5 });

/** One event of a schedule, in time order. */
export type ScheduleEvent =
  | { readonly kind: 'start'; readonly time: number; readonly name: string | null; readonly distance: number; readonly speed: number }
  | { readonly kind: 'speed'; readonly time: number; readonly name: string | null; readonly to: number; readonly over: number }
  | { readonly kind: 'arrive'; readonly time: number; readonly name: string | null; readonly distance: number }
  | { readonly kind: 'depart'; readonly time: number; readonly name: string | null; readonly speed: number }
  | { readonly kind: 'intent'; readonly time: number; readonly name: string | null; readonly group: string; readonly open: boolean; readonly to: number }
  | {
      readonly kind: 'action';
      readonly time: number;
      readonly name: string | null;
      readonly who: string;
      readonly do: string;
      readonly until: number;
      readonly where: number | null;
    }
  | { readonly kind: 'damage'; readonly time: number; readonly name: string | null; readonly what: string; readonly cause: string | null; readonly where: number | null };

/**
 * An intent group's state at a time: open or closed, how far open it is ordered (`to`, 0 to 1: 1 when fully open, 0 when
 * closed), since when (-Infinity if never changed) and how many changes so far. A joint runtime drives the group's joints
 * toward `to` at their own travel speed (the joints lane's `JointActuator` reads any source with this shape).
 */
export interface IntentState {
  readonly open: boolean;
  readonly to: number;
  readonly since: number;
  readonly changes: number;
}

/**
 * The one state of a vehicle at a time, which picture, sound, effects, riders and cameras all read: where its reference
 * is along the route and in the world, how fast it goes, its acceleration, its run and whether it stands.
 */
export interface VehicleState {
  time: number;
  /** Metres along the route, speed along it (m/s) and acceleration along it (m/s^2). */
  distance: number;
  speed: number;
  acceleration: number;
  /** The route's frame at the reference: position, forward, up and right. */
  readonly frame: RouteFrame;
  /** The run it is on (its start entry's name, or null). */
  run: string | null;
  /** True while it stands (speed and acceleration both zero). */
  stopped: boolean;
}

/** Anything that gives a vehicle's one state, intents and events: a {@link Schedule}, or a solver's state source. */
export interface VehicleStateSource {
  state(time: number, out?: VehicleState): VehicleState;
  intent(group: string, time: number): IntentState;
  events(from: number, to: number): ScheduleEvent[];
}

/** A fresh {@link VehicleState}. */
export const vehicleState = (): VehicleState => ({
  time: 0,
  distance: 0,
  speed: 0,
  acceleration: 0,
  frame: routeFrame(),
  run: null,
  stopped: true,
});

const VERBS = ['start', 'change', 'speed', 'stop', 'depart', 'intent', 'action', 'damage'] as const;
const PAYLOAD_KEYS: Record<(typeof VERBS)[number], readonly string[]> = {
  start: ['time', 'at', 'speed'],
  change: ['at', 'over', 'by'],
  speed: ['to', 'at', 'over'],
  stop: ['at', 'dwell', 'over'],
  depart: ['speed', 'at', 'over'],
  intent: ['group', 'open', 'to', 'at'],
  action: ['who', 'do', 'at', 'until', 'where'],
  damage: ['what', 'at', 'cause', 'where'],
};
const FILE_KEYS = new Set(['format', 'version', 'reference', 'vehicle', 'limits', 'marks', 'place', 'places', 'entries']);
const ENTRY_KEYS = new Set(['name', 'note', 'film', ...VERBS]);

const refuse = (where: string, problem: string) => new MargoError('state', `Schedule ${where}: ${problem}`);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const EPS = 1e-9;

interface Building {
  name: string | null;
  start: number;
  from: number;
  speed: number;
  changes: RailSpeedChange[];
  /** When the last change ends, the speed then, and the arrival and dwell of the last stop. */
  end: number;
  v: number;
  arrival: number | null;
  dwell: number | null;
}

/** A read schedule on its route: the timetable, the events and the one state every consumer reads. */
export class Schedule implements VehicleStateSource {
  /** The route the schedule runs on. */
  readonly route: Route;
  /** The motion, as the rail system's timetable (a `RailSolver` `schedule.timetable` takes it as is). */
  readonly timetable: RailTimetable;
  /** Each run's name (its start entry's) in timetable order, or null. */
  readonly names: readonly (string | null)[];
  /** Each mark's distance along the route, metres. */
  readonly marks: Readonly<Record<string, number>>;
  /** Every event, in time order (ties in file order). */
  readonly timeline: readonly ScheduleEvent[];
  /** The intent groups the schedule opens or closes. */
  readonly groups: readonly string[];
  /** What the file says the position places on the vehicle. */
  readonly reference: string;
  /** The place legs the file names (`place` or `places`), starts resolved to metres along the route; empty when it names none. */
  readonly places: readonly { readonly place: string; readonly from: number; readonly era: string | null }[];
  private readonly source: string;

  /** @internal Use {@link readSchedule}. */
  constructor(parts: {
    route: Route;
    timetable: RailTimetable;
    names: (string | null)[];
    marks: Record<string, number>;
    events: ScheduleEvent[];
    reference: string;
    places?: { place: string; from: number; era: string | null }[];
    source: string;
  }) {
    this.route = parts.route;
    this.timetable = parts.timetable;
    this.names = parts.names;
    this.marks = parts.marks;
    this.timeline = parts.events;
    this.reference = parts.reference;
    this.places = Object.freeze((parts.places ?? []).map((l) => Object.freeze({ ...l })));
    this.source = parts.source;
    this.groups = [...new Set(parts.events.flatMap((e) => (e.kind === 'intent' ? [e.group] : [])))];
  }
  /** Metres along the route at `time`. */
  distance(time: number): number {
    return this.timetable.distance(time);
  }
  /** Speed along the route at `time`, m/s. */
  speed(time: number): number {
    return this.timetable.speed(time);
  }
  /** Acceleration along the route at `time`, m/s^2. */
  acceleration(time: number): number {
    return this.timetable.acceleration(time);
  }
  /** The vehicle's one state at `time` (fills `out` when given). @throws RangeError for a time that is not finite. */
  state(time: number, out: VehicleState = vehicleState()): VehicleState {
    const run = this.timetable.run(time),
      index = this.timetable.runs.indexOf(run);
    out.time = time;
    out.distance = run.distance(time);
    out.speed = run.speed(time);
    out.acceleration = run.acceleration(time);
    out.run = this.names[index] ?? null;
    out.stopped = Math.abs(out.speed) < EPS && Math.abs(out.acceleration) < EPS;
    this.route.at(out.distance, out.frame);
    return out;
  }
  /** Intent group `group` at `time`: open or closed (closed before any event), since when and how many changes. */
  intent(group: string, time: number): IntentState {
    if (!finite(time)) throw new RangeError('Invalid schedule time; pass finite seconds');
    let open = false,
      to = 0,
      since = -Infinity,
      changes = 0;
    for (const e of this.timeline) {
      if (e.time > time) break;
      if (e.kind === 'intent' && e.group === group) {
        open = e.open;
        to = e.to;
        since = e.time;
        changes++;
      }
    }
    return { open, to, since, changes };
  }
  /** The events with `from <= time < to`, in time order: for one-shots such as a door's sound or a damage's burst. */
  events(from: number, to: number): ScheduleEvent[] {
    if (!finite(from) || !(finite(to) || to === Infinity)) throw new RangeError('Invalid event window; pass finite seconds');
    return this.timeline.filter((e) => e.time >= from && e.time < to);
  }
  /** The crew and passenger actions under way at `time`. */
  actions(time: number): Extract<ScheduleEvent, { kind: 'action' }>[] {
    return this.timeline.filter((e): e is Extract<ScheduleEvent, { kind: 'action' }> => e.kind === 'action' && e.time <= time && time < e.until);
  }
  /** The damage triggered by `time`, in order. */
  damage(time: number): Extract<ScheduleEvent, { kind: 'damage' }>[] {
    return this.timeline.filter((e): e is Extract<ScheduleEvent, { kind: 'damage' }> => e.kind === 'damage' && e.time <= time);
  }
  /** What makes the schedule and its route, for a bake's key. */
  key(): string {
    return `${this.route.key()}|${this.source}`;
  }
}

/**
 * Reads a `margo-schedule` file onto `route`. Fail closed: a wrong format or version, an unknown key, a missing or
 * non-finite value, an unknown mark or name, two runs at one start, a speed change that overlaps the one before, a stop
 * the limits cannot make, a depart from a non-stand or an explicit change past the limits refuse the file, the entry
 * named. @throws MargoError ('state').
 */
export function readSchedule(json: unknown, route: Route): Schedule {
  if (!route || typeof route.at !== 'function' || typeof route.nearest !== 'function' || typeof route.key !== 'function')
    throw refuse('route', 'pass a Route (railRoute, pathRoute or seaLane).');
  const file = json as ScheduleJSON;
  if (!isObject(file) || file.format !== 'margo-schedule' || file.version !== 1) throw refuse('file', 'give format "margo-schedule", version 1.');
  for (const key of Object.keys(file)) if (!FILE_KEYS.has(key)) throw refuse('file', `unknown key "${key}".`);
  if (typeof file.reference !== 'string' || !file.reference.trim()) throw refuse('file', 'say what the position places on the vehicle ("reference").');
  if (file.vehicle !== undefined && typeof file.vehicle !== 'string') throw refuse('file', 'a vehicle is a string.');
  if (!Array.isArray(file.entries) || !file.entries.length) throw refuse('file', 'give one or more entries.');
  const limits: { accel: number; decel: number; jerk: number } = { ...SCHEDULE_LIMITS };
  if (file.limits !== undefined) {
    if (!isObject(file.limits)) throw refuse('limits', 'give { accel?, decel?, jerk? }.');
    for (const [k, v] of Object.entries(file.limits)) {
      if (!(k in SCHEDULE_LIMITS)) throw refuse('limits', `unknown key "${k}".`);
      if (!(finite(v) && v > 0)) throw refuse('limits', `"${k}" is finite and above 0.`);
      limits[k as 'accel' | 'decel' | 'jerk'] = v;
    }
  }
  // Marks.
  const marks: Record<string, number> = {};
  if (file.marks !== undefined && !isObject(file.marks)) throw refuse('marks', 'give an object of named marks.');
  for (const [name, mark] of Object.entries(file.marks ?? {})) {
    const where = `mark "${name}"`;
    if (!isObject(mark) || Object.keys(mark).length !== 1) throw refuse(where, 'give exactly one of "at", "nearest" or "chainage".');
    if ('at' in mark) {
      if (!finite(mark.at)) throw refuse(where, '"at" is finite metres along the route.');
      marks[name] = mark.at;
    } else if ('nearest' in mark) {
      const p = mark.nearest;
      if (!Array.isArray(p) || p.length !== 3 || !p.every(finite)) throw refuse(where, 'give "nearest" as a finite [x, y, z].');
      marks[name] = route.nearest(p);
    } else if ('chainage' in mark) {
      if (!finite(mark.chainage)) throw refuse(where, '"chainage" is finite metres.');
      marks[name] = distanceOfChainage(route, mark.chainage, where);
    } else throw refuse(where, `unknown key "${Object.keys(mark)[0]}".`);
  }
  const position = (p: unknown, where: string): number => {
    if (finite(p)) return p;
    if (!isObject(p)) throw refuse(where, 'a place is metres, { mark, plus? } or { chainage }.');
    if ('chainage' in p) {
      if (Object.keys(p).length !== 1) throw refuse(where, 'a chainage place has only "chainage".');
      const c = p.chainage;
      if (finite(c)) return distanceOfChainage(route, c, where);
      if (!isObject(c)) throw refuse(where, '"chainage" is metres or { mark, plus? }.');
      return distanceOfChainage(route, chainageOfMark(route, c, marks, where), where);
    }
    return markPlus(p, marks, where);
  };
  // Pass 1: the motion.
  const runs: Building[] = [],
    times: Record<string, number> = {},
    events: (ScheduleEvent & { order: number })[] = [],
    deferred: { entry: ScheduleEntryJSON; verb: 'intent' | 'action' | 'damage'; run: number; where: string; order: number }[] = [];
  const named = (name: string | null, time: number, where: string) => {
    if (name === null) return;
    if (Object.hasOwn(times, name)) throw refuse(where, `another entry is also named "${name}".`);
    times[name] = time;
  };
  const distanceAt = (b: Building, t: number) => new RailRun({ start: b.start, from: b.from, speed: b.speed, changes: b.changes }).distance(t);
  const passesTime = (b: Building, target: number, where: string): number => {
    if (Math.abs(b.v) < EPS) throw refuse(where, 'the vehicle stands there; a place is passed only under way.');
    const t = b.end + (target - distanceAt(b, b.end)) / b.v;
    if (t < b.end - EPS) throw refuse(where, `the place is already passed when the speed change before ends (${b.end} s).`);
    return Math.max(t, b.end);
  };
  const motionWhen = (w: unknown, b: Building, where: string): number => {
    if (finite(w)) return w;
    if (isObject(w) && 'after' in w) return afterTime(w, times, where);
    if (isObject(w) && 'passes' in w) {
      checkKeys(w, ['passes', 'plus'], where);
      const plus = plusSeconds(w, where);
      return passesTime(b, position(w.passes, where), where) + plus;
    }
    throw refuse(where, 'a time is seconds, { after, plus? } or { passes, plus? }.');
  };
  const shortest = (dv: number, accel: number) => Math.max((1.5 * Math.abs(dv)) / accel, Math.sqrt((6 * Math.abs(dv)) / limits.jerk));
  const checkOver = (dv: number, over: number, accel: number, what: string, where: string) => {
    if (!(finite(over) && over > 0)) throw refuse(where, '"over" is finite seconds above 0.');
    const peak = (1.5 * Math.abs(dv)) / over,
      jerk = (6 * Math.abs(dv)) / (over * over);
    if (peak > accel * (1 + 1e-9)) throw refuse(where, `${what} peaks at ${peak.toFixed(3)} m/s^2, over the limit ${accel}; give a longer "over".`);
    if (jerk > limits.jerk * (1 + 1e-9)) throw refuse(where, `${what} has a jerk of ${jerk.toFixed(3)} m/s^3, over the limit ${limits.jerk}; give a longer "over".`);
  };
  const ease = (b: Building, at: number, to: number, over: number | undefined, where: string, explicitAccel?: number) => {
    if (at < b.end - EPS) throw refuse(where, `the change at ${at} s starts before the one before ends (${b.end} s).`);
    const dv = to - b.v,
      accel = explicitAccel ?? (Math.abs(to) > Math.abs(b.v) ? limits.accel : limits.decel);
    if (Math.abs(dv) < EPS) return 0;
    const span = over ?? shortest(dv, accel);
    if (over !== undefined) checkOver(dv, over, accel, 'the speed change', where);
    b.changes.push({ at, over: span, by: dv });
    b.end = at + span;
    b.v = to;
    return span;
  };
  file.entries.forEach((raw: unknown, order) => {
    const where = `entry ${order}${isObject(raw) && typeof raw.name === 'string' ? ` "${raw.name}"` : ''}`;
    if (!isObject(raw)) throw refuse(where, 'an entry is an object with one verb.');
    const entry = raw as ScheduleEntryJSON;
    for (const key of Object.keys(entry)) if (!ENTRY_KEYS.has(key)) throw refuse(where, `unknown key "${key}".`);
    if (entry.name !== undefined && (typeof entry.name !== 'string' || !entry.name)) throw refuse(where, 'a name is a non-empty string.');
    if (entry.note !== undefined && typeof entry.note !== 'string') throw refuse(where, 'a note is a string.');
    const verbs = VERBS.filter((v) => v in entry);
    if (verbs.length !== 1) throw refuse(where, `give exactly one of ${VERBS.join(', ')} (got ${verbs.length}).`);
    const verb = verbs[0]!,
      body = (entry as Record<string, unknown>)[verb];
    if (!isObject(body)) throw refuse(where, `"${verb}" is an object.`);
    checkKeys(body, PAYLOAD_KEYS[verb], where);
    const name = entry.name ?? null;
    if (verb === 'intent' || verb === 'action' || verb === 'damage') {
      deferred.push({ entry, verb, run: runs.length - 1, where, order });
      return;
    }
    if (verb === 'start') {
      const s = entry.start!;
      if (!finite(s.time) || !finite(s.speed)) throw refuse(where, 'a start has a finite time and speed.');
      if (runs.some((r) => r.start === s.time)) throw refuse(where, `another run also starts at ${s.time} s.`);
      const from = position(s.at, where);
      runs.push({ name, start: s.time, from, speed: s.speed, changes: [], end: s.time, v: s.speed, arrival: null, dwell: null });
      named(name, s.time, where);
      events.push({ kind: 'start', time: s.time, name, distance: from, speed: s.speed, order });
      return;
    }
    const b = runs.at(-1);
    if (!b) throw refuse(where, 'begin with a start entry.');
    if (verb === 'change') {
      const c = entry.change!;
      if (!(finite(c.at) && finite(c.by) && finite(c.over) && c.over > 0)) throw refuse(where, 'a change has a finite at and by and an over above 0 seconds.');
      b.changes.push({ at: c.at, over: c.over, by: c.by });
      b.end = Math.max(b.end, c.at + c.over);
      b.v += c.by;
      named(name, c.at, where);
      events.push({ kind: 'speed', time: c.at, name, to: b.v, over: c.over, order });
    } else if (verb === 'speed') {
      const s = entry.speed!;
      if (!finite(s.to)) throw refuse(where, 'a speed has a finite "to".');
      const at = motionWhen(s.at, b, where),
        over = ease(b, at, s.to, s.over, where);
      named(name, at, where);
      events.push({ kind: 'speed', time: at, name, to: s.to, over, order });
    } else if (verb === 'stop') {
      const s = entry.stop!,
        target = position(s.at, where);
      if (Math.abs(b.v) < EPS) throw refuse(where, 'the vehicle already stands; depart before the next stop.');
      if (s.dwell !== undefined && !(finite(s.dwell) && s.dwell >= 0)) throw refuse(where, 'a dwell is finite seconds of 0 or more.');
      const v = b.v,
        over = s.over ?? shortest(v, limits.decel);
      if (s.over !== undefined) checkOver(v, s.over, limits.decel, 'the braking', where);
      // The smoothstep from v to 0 covers v T / 2: begin braking that far short of the mark.
      const begin = b.end + (target - v * over * 0.5 - distanceAt(b, b.end)) / v;
      if (begin < b.end - 1e-6)
        throw refuse(
          where,
          `the stop is ${Math.abs((b.end - begin) * v).toFixed(2)} m too near to brake for within ${limits.decel} m/s^2 and ${limits.jerk} m/s^3; move it on or raise the limits.`,
        );
      b.changes.push({ at: Math.max(begin, b.end), over, by: -v });
      b.end = Math.max(begin, b.end) + over;
      b.v = 0;
      b.arrival = b.end;
      b.dwell = s.dwell ?? null;
      named(name, b.arrival, where);
      events.push({ kind: 'arrive', time: b.arrival, name, distance: target, order });
    } else {
      const d = entry.depart!;
      if (!finite(d.speed) || d.speed === 0) throw refuse(where, 'a depart has a finite speed other than 0.');
      if (Math.abs(b.v) >= EPS) throw refuse(where, 'the vehicle is under way; stop before it departs.');
      let at: number;
      if (d.at !== undefined) at = motionWhen(d.at, b, where);
      else if (b.arrival !== null && b.dwell !== null) at = b.arrival + b.dwell;
      else throw refuse(where, 'give a depart time ("at"), or a dwell on the stop before it.');
      const over = ease(b, at, d.speed, d.over, where, limits.accel);
      named(name, at, where);
      events.push({ kind: 'depart', time: at, name, speed: d.speed, order });
      b.arrival = null;
      b.dwell = null;
      void over;
    }
  });
  if (!runs.length) throw refuse('file', 'give a start entry.');
  let built: RailRun[];
  try {
    built = runs.map((b) => new RailRun({ start: b.start, from: b.from, speed: b.speed, changes: b.changes }));
  } catch (error) {
    throw refuse('file', (error as Error).message);
  }
  const timetable = new RailTimetable(built);
  checkSpeedLimits(route, built, runs);
  // Pass 2: intents, actions and damage, timed against the finished motion.
  const ends = runs.map((b, i) => {
    const next = runs.filter((r) => r.start > b.start).map((r) => r.start);
    void i;
    return next.length ? Math.min(...next) : Infinity;
  });
  const eventWhen = (w: unknown, run: number, where: string): number => {
    if (finite(w)) return w;
    if (isObject(w) && 'after' in w) return afterTime(w, times, where);
    if (isObject(w) && 'passes' in w) {
      checkKeys(w, ['passes', 'plus'], where);
      if (run < 0) throw refuse(where, 'a place is passed only after a start entry.');
      const plus = plusSeconds(w, where);
      return passTime(built[run]!, runs[run]!, ends[run]!, position(w.passes, where), where) + plus;
    }
    throw refuse(where, 'a time is seconds, { after, plus? } or { passes, plus? }.');
  };
  for (const { entry, verb, run, where, order } of deferred) {
    const name = entry.name ?? null;
    if (verb === 'intent') {
      const i = entry.intent!;
      if (typeof i.group !== 'string' || !i.group) throw refuse(where, 'an intent names its group.');
      if (typeof i.open !== 'boolean') throw refuse(where, '"open" is true or false.');
      const to = i.to ?? (i.open ? 1 : 0);
      if (!(finite(to) && to >= 0 && to <= 1)) throw refuse(where, '"to" is how far open, 0 to 1.');
      if (i.open ? to === 0 : to !== 0) throw refuse(where, i.open ? 'an opening goes "to" above 0; close the group instead.' : 'a closing goes "to" 0.');
      const time = eventWhen(i.at, run, where);
      named(name, time, where);
      events.push({ kind: 'intent', time, name, group: i.group, open: i.open, to, order });
    } else if (verb === 'action') {
      const a = entry.action!;
      if (typeof a.who !== 'string' || !a.who || typeof a.do !== 'string' || !a.do) throw refuse(where, 'an action names "who" and what they "do".');
      const time = eventWhen(a.at, run, where),
        until = a.until === undefined ? Infinity : eventWhen(a.until, run, where);
      if (!(until >= time)) throw refuse(where, `"until" (${until} s) is before the action starts (${time} s).`);
      named(name, time, where);
      events.push({ kind: 'action', time, name, who: a.who, do: a.do, until, where: a.where === undefined ? null : position(a.where, where), order });
    } else {
      const d = entry.damage!;
      if (typeof d.what !== 'string' || !d.what) throw refuse(where, 'a damage names "what" (a damage intent of the asset).');
      if (d.cause !== undefined && typeof d.cause !== 'string') throw refuse(where, 'a cause is a string.');
      const time = eventWhen(d.at, run, where);
      named(name, time, where);
      events.push({ kind: 'damage', time, name, what: d.what, cause: d.cause ?? null, where: d.where === undefined ? null : position(d.where, where), order });
    }
  }
  events.sort((a, b) => a.time - b.time || a.order - b.order);
  const places = readPlaces(file, marks, route.length);
  const names = timetable.runs.map((r) => runs[built.indexOf(r)]!.name);
  return new Schedule({
    route,
    timetable,
    names,
    marks,
    events: events.map(({ order: _order, ...e }) => e as ScheduleEvent),
    reference: file.reference,
    places,
    source: JSON.stringify(stripFilm(file)),
  });
}

/**
 * Refuses motion faster than the route's limits (`route.limits`) where the reference is. The speed is checked at each
 * run's start, every change's start and end, every time the reference crosses a limit's end, and every half second
 * between, so a stretch of any length is seen; the smoothstep speed is monotone between a change's start and end, so
 * its largest value on a stretch is at one of those times.
 */
function checkSpeedLimits(route: Route, built: RailRun[], runs: Building[]): void {
  const limits = route.limits ?? [];
  if (!limits.length) return;
  const edges = [...new Set(limits.flatMap((l) => [l.from, l.to]))];
  const order = runs.map((b, i) => i).sort((a, b) => runs[a]!.start - runs[b]!.start);
  order.forEach((i, k) => {
    const b = runs[i]!,
      run = built[i]!,
      next = k + 1 < order.length ? runs[order[k + 1]!]!.start : Infinity;
    const breaks = [b.start, ...b.changes.flatMap((c) => [c.at, c.at + c.over])].filter((t) => t >= b.start && t < next);
    const last = Math.max(...breaks),
      v = run.speed(last),
      d = run.distance(last);
    // After the last change the speed holds: follow it until it leaves the route (or the next run starts).
    let end = Math.min(next, last);
    if (Math.abs(v) > EPS) {
      const target = v > 0 ? route.length : 0,
        exit = last + (target - d) / v;
      end = Math.min(next, Math.max(last, exit));
    }
    if (!Number.isFinite(end)) end = last;
    const times = new Set<number>(breaks.filter((t) => t <= end));
    for (let t = b.start; t <= end; t += 0.5) times.add(t);
    times.add(end);
    const sorted = [...times].sort((x, y) => x - y);
    for (let j = 1; j < sorted.length; j++) {
      const lo = sorted[j - 1]!,
        hi = sorted[j]!;
      for (const e of edges) {
        const f = (t: number) => run.distance(t) - e;
        if (Math.sign(f(lo)) === Math.sign(f(hi)) || f(lo) === 0) continue;
        let a = lo,
          c = hi;
        for (let n = 0; n < 100 && c - a > 1e-9; n++) {
          const mid = (a + c) / 2;
          if (Math.sign(f(mid)) === Math.sign(f(a))) a = mid;
          else c = mid;
        }
        times.add(c);
      }
    }
    for (const t of times) {
      if (t < b.start || t > end) continue;
      const at = run.distance(t),
        speed = Math.abs(run.speed(t)),
        limit = speedLimitAt(route, at);
      if (speed > limit * (1 + 1e-9) + 1e-9) {
        const stretch = limits.find((l) => at >= l.from && at <= l.to && l.speed === limit)!;
        throw refuse(
          `run ${b.name === null ? i : `"${b.name}"`}`,
          `${speed.toFixed(2)} m/s at ${t.toFixed(2)} s, ${at.toFixed(1)} m along the route, is over the ${limit.toFixed(2)} m/s limit from ${stretch.from.toFixed(1)} to ${stretch.to.toFixed(1)} m; slow down before it.`,
        );
      }
    }
  });
}

/** The file without its `film` slots, which never change the motion (a bake's key ignores them). */
function stripFilm(file: ScheduleJSON): unknown {
  const { place: _place, places: _places, ...rest } = file;
  return { ...rest, entries: file.entries.map(({ film: _film, note: _note, ...r }) => r) };
}

/** The place legs of a file (`place` or `places`), starts in metres; refuses what cannot be a run through places. */
function readPlaces(file: ScheduleJSON, marks: Record<string, number>, length: number): { place: string; from: number; era: string | null }[] {
  if (file.place !== undefined && file.places !== undefined) throw refuse('places', 'give "place" or "places", not both.');
  const id = (v: unknown, where: string): string => {
    if (typeof v !== 'string' || !v.trim()) throw refuse(where, 'a place is the id of a place in the library (a non-empty string).');
    return v;
  };
  if (file.place !== undefined) return [{ place: id(file.place, 'place'), from: 0, era: null }];
  if (file.places === undefined) return [];
  if (!Array.isArray(file.places) || !file.places.length) throw refuse('places', 'give one or more legs { place, from?, era? }.');
  const legs = file.places.map((leg: unknown, i: number) => {
    const where = `places[${i}]`;
    if (!isObject(leg)) throw refuse(where, 'a leg is { place, from?, era? }.');
    checkKeys(leg, ['place', 'from', 'era'], where);
    const place = id(leg.place, where);
    if (leg.era !== undefined && (typeof leg.era !== 'string' || !leg.era)) throw refuse(where, 'an era is a non-empty string (the era key of the place).');
    let from: number;
    if (leg.from === undefined) from = 0;
    else if (finite(leg.from)) from = leg.from;
    else if (isObject(leg.from)) from = markPlus(leg.from, marks, `${where}.from`);
    else throw refuse(where, '"from" is metres along the route or { mark, plus? }.');
    if (!finite(from) || from < 0 || from > length) throw refuse(where, `"from" ${String(from)} m is outside the route (0 to ${length} m).`);
    return { place, from, era: (leg.era as string | undefined) ?? null };
  });
  if (legs[0]!.from !== 0) throw refuse('places', `the first leg starts at ${legs[0]!.from} m; it starts at 0 so every distance has a place.`);
  for (let i = 1; i < legs.length; i++) if (!(legs[i]!.from > legs[i - 1]!.from)) throw refuse(`places[${i}]`, `starts at ${legs[i]!.from} m, not after the leg before at ${legs[i - 1]!.from} m.`);
  return legs;
}

function checkKeys(body: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(body)) if (!allowed.includes(key)) throw refuse(where, `unknown key "${key}".`);
}

function plusSeconds(w: Record<string, unknown>, where: string): number {
  if (w.plus === undefined) return 0;
  if (!finite(w.plus)) throw refuse(where, '"plus" is finite.');
  return w.plus;
}

function afterTime(w: Record<string, unknown>, times: Record<string, number>, where: string): number {
  checkKeys(w, ['after', 'plus'], where);
  if (typeof w.after !== 'string' || !Object.hasOwn(times, w.after)) throw refuse(where, `no earlier entry named "${String(w.after)}".`);
  return times[w.after]! + plusSeconds(w, where);
}

function markPlus(p: Record<string, unknown>, marks: Record<string, number>, where: string): number {
  checkKeys(p, ['mark', 'plus'], where);
  if (typeof p.mark !== 'string' || !Object.hasOwn(marks, p.mark)) throw refuse(where, `no mark "${String(p.mark)}" in the file's marks.`);
  if (p.plus !== undefined && !finite(p.plus)) throw refuse(where, '"plus" is finite metres.');
  return marks[p.mark]! + ((p.plus as number | undefined) ?? 0);
}

function chainageOfMark(route: Route, p: Record<string, unknown>, marks: Record<string, number>, where: string): number {
  if (!route.chainageAt) throw refuse(where, `a chainage needs a rail route; this one is "${route.kind}".`);
  checkKeys(p, ['mark', 'plus'], where);
  if (typeof p.mark !== 'string' || !Object.hasOwn(marks, p.mark)) throw refuse(where, `no mark "${String(p.mark)}" in the file's marks.`);
  if (p.plus !== undefined && !finite(p.plus)) throw refuse(where, '"plus" is finite metres.');
  return route.chainageAt(marks[p.mark]!) + ((p.plus as number | undefined) ?? 0);
}

function distanceOfChainage(route: Route, chainage: number, where: string): number {
  if (!route.distanceAt) throw refuse(where, `a chainage needs a rail route; this one is "${route.kind}".`);
  return route.distanceAt(chainage);
}

/** The first time in [run start, end) its reference reaches `target`, by bracketing each piece and bisecting. */
function passTime(run: RailRun, b: Building, end: number, target: number, where: string): number {
  const marks = [b.start, ...b.changes.flatMap((c) => [c.at, c.at + c.over])].filter((t) => t >= b.start && t < end).sort((x, y) => x - y);
  const f = (t: number) => run.distance(t) - target;
  const bisect = (lo: number, hi: number) => {
    for (let i = 0; i < 200 && hi - lo > 1e-9; i++) {
      const mid = (lo + hi) / 2;
      if (Math.sign(f(mid)) === Math.sign(f(lo)) && f(mid) !== 0) lo = mid;
      else hi = mid;
    }
    return hi;
  };
  if (f(b.start) === 0) return b.start;
  for (let k = 0; k < marks.length; k++) {
    const lo = marks[k]!,
      hi = Math.min(marks[k + 1] ?? lo, end);
    if (hi <= lo) continue;
    const n = 32;
    for (let j = 0; j < n; j++) {
      const a = lo + ((hi - lo) * j) / n,
        c = lo + ((hi - lo) * (j + 1)) / n;
      if (f(c) === 0) return c;
      if (Math.sign(f(a)) !== Math.sign(f(c))) return bisect(a, c);
    }
  }
  // After the last change: a constant speed to the run's end.
  const last = Math.max(b.start, ...b.changes.map((c) => c.at + c.over)),
    v = run.speed(last),
    t = Math.abs(v) < EPS ? NaN : last + -f(last) / v;
  if (Number.isFinite(t) && t >= last - EPS && t < end) return Math.max(t, last);
  throw refuse(where, 'the reference never passes that place on its run.');
}

/**
 * A `margo-rail-schedule` file (version 1) as a `margo-schedule`: each run a start at its chainage, then its changes, its
 * marks as they were and its `film` slots kept. Read onto `railRoute(track)` it gives `readRailSchedule`'s very
 * numbers (the same `RailRun`s).
 */
export function fromRailSchedule(json: RailScheduleJSON): ScheduleJSON {
  if (!isObject(json) || json.format !== 'margo-rail-schedule' || json.version !== 1 || !Array.isArray(json.runs))
    throw refuse('file', 'fromRailSchedule takes a margo-rail-schedule file, version 1.');
  const entries: ScheduleEntryJSON[] = [];
  for (const r of json.runs) {
    const at: SchedulePosition = typeof r.chainage === 'object' && r.chainage !== null ? { chainage: { mark: r.chainage.mark, ...(r.chainage.plus !== undefined ? { plus: r.chainage.plus } : {}) } } : { chainage: r.chainage };
    entries.push({
      ...(r.name !== undefined ? { name: r.name } : {}),
      ...(r.note !== undefined ? { note: r.note } : {}),
      ...(r.film !== undefined ? { film: r.film } : {}),
      start: { time: r.start, at, speed: r.speed },
    });
    for (const c of r.changes ?? []) entries.push({ change: { at: c.at, over: c.over, by: c.by } });
  }
  return {
    format: 'margo-schedule',
    version: 1,
    reference: json.reference,
    ...(json.marks ? { marks: Object.fromEntries(Object.entries(json.marks).map(([k, m]) => [k, { nearest: m.nearest }])) } : {}),
    entries,
  };
}
