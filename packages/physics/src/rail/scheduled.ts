// The scheduled rail solver: each car's distance and speed along the track follow a RailRun or RailTimetable exactly,
// and the solver works out the effort that motion needs (inverse dynamics of the train's longitudinal chain, as in
// Iwnicki ed., Handbook of Railway Vehicle Dynamics, CRC Press 2006, ch. 8 (Cole, "Longitudinal train dynamics"):
// each car's m a = traction or brake force + coupler forces + grade force). Powered cars share a traction demand and
// braked cars a brake demand by their capacity (each axle's torque limit at its wheel, or at its pinion on a rack); every
// axle of a car takes the same fraction of its limit, its share goes to the wheels as torque, and the Polach contact
// then slips or slides the wheels as it would in the free solver. Whatever the cars cannot deliver (more than the
// wheels' peak adhesion on that rail, more than the motors or brakes give, more than a coupler holds) is a coded
// finding naming the run, time, car and shortfall. Nothing is clamped: the motion stays on the schedule and the
// finding says it cannot be run.
import { MargoError } from '@margoengine/math/errors';
import { dot } from '@margoengine/math/pinned';
import { adhesionAt, BRAKE, COUPLER, DISTANCE, DRIVE, inRack, SPEED, type Car } from './car.js';
import { railPeakAdhesion } from './contact.js';
import { RailRun, RailTimetable } from './schedule.js';
import type { RailPoint } from './track.js';

/** A schedule the solver's cars follow: the timetable and its time at world time 0 (default its first run's start). */
export interface RailSchedule {
  readonly timetable: RailRun | RailTimetable;
  /** Timetable seconds at world time 0. Default the timetable's start. */
  readonly at?: number;
}

/** What a {@link RailFinding} found the train could not deliver. */
export type RailFindingCode =
  | 'rail-adhesion'
  | 'rail-traction'
  | 'rail-brake'
  | 'rail-coupler-tension'
  | 'rail-coupler-compression'
  /** The schedule puts the car off its track (`required` its distance, `available` the track's length). */
  | 'rail-track-end';

/**
 * A stretch of a schedule the train cannot run: from `time` to `until` (timetable seconds), car `car` (and `axle` or
 * `coupler` where it applies) needed `required` newtons where `available` is all it has; `shortfall` is the largest gap
 * in the stretch, and `required` and `available` are its values there.
 */
export interface RailFinding {
  readonly code: RailFindingCode;
  /** Index of the timetable's run, and that run's start. */
  readonly run: number;
  readonly runStart: number;
  readonly time: number;
  readonly until: number;
  readonly car: number;
  readonly axle?: number;
  readonly coupler?: number;
  readonly required: number;
  readonly available: number;
  readonly shortfall: number;
}

type Open = { -readonly [K in keyof RailFinding]: RailFinding[K] };

export interface Plan {
  readonly timetable: RailTimetable;
  readonly at: number;
  readonly offsets: Float64Array;
  /** Each coupled train, its cars front first, and the coupler behind each car but the last. */
  readonly trains: readonly { cars: readonly number[]; couplers: readonly number[] }[];
  readonly findings: Open[];
  readonly open: Map<string, Open>;
  readonly share: Float64Array;
}

interface PlanCoupler {
  readonly front: number;
  readonly rear: number;
  readonly tensionLimit: number;
  readonly compressionLimit: number;
}

/** Checks a schedule and lays out the coupled trains; `distances` are the cars' distances at the schedule's `at`. */
export function makePlan(schedule: RailSchedule, distances: readonly number[], couplers: readonly PlanCoupler[]): Plan {
  const source = schedule?.timetable;
  if (!(source instanceof RailRun || source instanceof RailTimetable))
    throw new MargoError('state', 'Give a rail schedule a RailRun or RailTimetable as its timetable.');
  const timetable = source instanceof RailRun ? new RailTimetable([source]) : source;
  const at = schedule.at ?? timetable.start;
  if (!Number.isFinite(at)) throw new MargoError('state', 'Give a rail schedule a finite at, in timetable seconds.');
  const lead = timetable.distance(at);
  const offsets = Float64Array.from(distances, (d) => d - lead);
  // Union the coupled cars, then each group must be a chain: every coupler joins two cars next to each other along it.
  const group = distances.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i]!)));
  for (const c of couplers) group[root(c.rear)] = root(c.front);
  const byRoot = new Map<number, number[]>();
  distances.forEach((_, i) => byRoot.set(root(i), [...(byRoot.get(root(i)) ?? []), i]));
  const trains = [...byRoot.values()].map((members) => {
    const cars = members.sort((a, b) => distances[b]! - distances[a]!);
    const links = cars.slice(1).map((rear, k) => couplers.findIndex((c) => c.front === cars[k] && c.rear === rear));
    if (links.includes(-1) || links.length !== couplers.filter((c) => members.includes(c.front)).length)
      throw new MargoError(
        'state',
        'In a scheduled train, couple each car only to the cars next to it along the train.',
      );
    return { cars, couplers: links };
  });
  return { timetable, at, offsets, trains, findings: [], open: new Map(), share: new Float64Array(distances.length) };
}

function report(
  plan: Plan,
  key: string,
  bad: boolean,
  f: Omit<Open, 'run' | 'runStart' | 'until' | 'shortfall'>,
): void {
  const open = plan.open.get(key);
  if (!bad) {
    if (open) plan.open.delete(key);
    return;
  }
  const shortfall = Math.abs(f.required) - f.available;
  if (open) {
    open.until = f.time;
    if (shortfall > open.shortfall) Object.assign(open, { shortfall, required: f.required, available: f.available });
    return;
  }
  const run = plan.timetable.run(f.time);
  const finding: Open = { ...f, run: plan.timetable.runs.indexOf(run), runStart: run.start, until: f.time, shortfall };
  plan.open.set(key, finding);
  plan.findings.push(finding);
}

/** The most force a car's axles give along the track at car distance `distance`, braking or driving, N. */
function railCapacity(car: Car, braking: boolean, distance: number): number {
  let force = 0;
  for (const a of car.axles) {
    const torque = braking ? a.brakeTorque : a.driveTorque;
    if (a.pinionRadius === 0)
      force += torque / a.wheelRadius; // float division: torque to rim force
    else if (inRack(car, a, distance)) force += torque / a.pinionRadius; // float division: torque to tooth force
  }
  return force;
}

const over = (need: number, have: number) => need > have * (1 + 1e-9) + 1e-9;

/**
 * Sets each car's wheel torques and planned coupler force for the step ending at timetable time `time`, and checks the
 * couplers and the motors' and brakes' capacity. Call {@link followSchedule} after the cars have stepped.
 */
export function planSchedule(
  plan: Plan,
  cars: readonly Car[],
  couplers: readonly PlanCoupler[],
  rows: (i: number) => Float64Array,
  gravity: RailPoint,
  time: number,
): void {
  const { timetable, offsets, share } = plan;
  const a = timetable.acceleration(time),
    v = timetable.speed(time),
    s = timetable.distance(time);
  for (const train of plan.trains) {
    // A car the schedule puts past either end of its track stands on a clamped end sample with no wheel load: name
    // that, not the adhesion and traction misses it causes.
    for (const i of train.cars) {
      const car = cars[i]!,
        d = s + offsets[i]!;
      report(plan, `end:${i}`, d < 0 || d > car.track.length, {
        code: 'rail-track-end',
        time,
        car: i,
        required: d,
        available: car.track.length,
      });
    }
    // The force each car needs along the track (m a less gravity's pull down the grade), and the train's total.
    const need = train.cars.map((i) => {
      const car = cars[i]!;
      return car.totalMass * (a - dot(gravity, car.track.sample(s + offsets[i]!).tangent));
    });
    const total = need.reduce((x, y) => x + y, 0);
    const direction = v !== 0 ? Math.sign(v) : Math.sign(total);
    const braking = total * direction < 0;
    const capacity = train.cars.map((i) => railCapacity(cars[i]!, braking, s + offsets[i]!));
    const all = capacity.reduce((x, y) => x + y, 0);
    let tension = 0;
    train.cars.forEach((i, k) => {
      const _car = cars[i]!,
        w = rows(i);
      share[i] = all > 0 ? (total * capacity[k]!) / all : 0; // float division: share by capacity
      const required = all > 0 ? share[i]! : k === 0 ? total : 0;
      report(plan, `${braking ? 'brake' : 'traction'}:${i}`, over(Math.abs(required), capacity[k]!), {
        code: braking ? 'rail-brake' : 'rail-traction',
        time,
        car: i,
        required,
        available: capacity[k]!,
      });
      // Every axle takes the same fraction of its torque limit; the wheels' contact decides what reaches the rail.
      const fraction = capacity[k]! > 0 ? share[i]! / capacity[k]! : 0; // float division: normalised command
      w[DRIVE] = braking ? 0 : fraction;
      w[BRAKE] = braking ? Math.abs(fraction) : 0;
      w[COUPLER] = need[k]! - share[i]!;
      // Tension in the coupler behind this car: what the cars ahead of it deliver beyond their own need.
      tension += share[i]! - need[k]!;
      const index = train.couplers[k];
      if (index === undefined) return;
      const c = couplers[index]!;
      report(plan, `tension:${index}`, over(tension, c.tensionLimit), {
        code: 'rail-coupler-tension',
        time,
        car: i,
        coupler: index,
        required: tension,
        available: c.tensionLimit,
      });
      report(plan, `compression:${index}`, over(-tension, c.compressionLimit), {
        code: 'rail-coupler-compression',
        time,
        car: i,
        coupler: index,
        required: tension,
        available: c.compressionLimit,
      });
    });
  }
}

/**
 * After the cars' step: checks each axle's share against the peak adhesion of its wheels at the loads and wetness of
 * the step, then puts every car back on the schedule (distance and speed exactly the timetable's).
 */
export function followSchedule(
  plan: Plan,
  cars: readonly Car[],
  rows: (i: number) => Float64Array,
  wetness: (car: Car) => number,
  time: number,
): void {
  const { timetable, offsets, share } = plan;
  const s = timetable.distance(time),
    v = timetable.speed(time);
  cars.forEach((car, i) => {
    const w = rows(i),
      adhesion = adhesionAt(car, wetness(car)),
      rolling = Math.max(0.35, Math.abs(v)),
      sign = Math.sign(share[i]!);
    car.axles.forEach((a, axle) => {
      // A rack pinion's wheels only carry; its force is the rack's, with no adhesion limit.
      if (a.pinionRadius > 0) return;
      const at = a.base - car.offset;
      const need = (w[BRAKE]! > 0 ? w[BRAKE]! * a.brakeTorque : Math.abs(w[DRIVE]!) * a.driveTorque) / a.wheelRadius; // float division: torque to rim force
      let available = 0;
      for (const wheel of [4, 5]) available += railPeakAdhesion(w[at + wheel]!, rolling, car.creepStiffness, adhesion);
      report(plan, `adhesion:${i}:${axle}`, over(need, available), {
        code: 'rail-adhesion',
        time,
        car: i,
        axle,
        required: sign * need,
        available,
      });
    });
    w[DISTANCE] = s + offsets[i]!;
    w[SPEED] = v;
  });
}
