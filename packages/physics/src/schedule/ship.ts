// A ship's one state from her ride: where she is and how fast she goes come from the physics (`ShipRide`, ShipSolver's
// MMG model on the sea), never from the schedule, which only orders her speeds and opens her intent groups. Picture,
// sound, spray, riders and cameras read this one source, as AGENTS.md's "One source of truth" asks.
import { vehicleState, type IntentState, type Schedule, type ScheduleEvent, type VehicleState, type VehicleStateSource } from './schedule.js';
import type { Route } from './route.js';

/** What {@link shipState} reads of a ride: a `ShipRide` from `@margoengine/physics/ship-ride` is one. */
export interface ShipRideSource {
  advance(time: number): unknown;
  pose(index: number): { readonly position: ArrayLike<number>; readonly rotation: readonly [number, number, number, number] };
  readonly ships: { status(index: number): { readonly u: number } };
  readonly filmTime: number;
  /** Throws for a ship the ride does not hold. */
  body(index: number): unknown;
  /** Her flooding and stability now (a `ShipRide` gives it): read into the state's `ship`. */
  condition?(index: number): ShipCondition;
}

/** A compartment of a ship's {@link ShipCondition}. */
export interface ShipCompartmentState {
  readonly name: string;
  /** Floodwater, m^3; trapped air, kg; cargo left, kg; and the water's share of the space it can fill, 0 to 1. */
  readonly water: number;
  readonly air: number;
  readonly cargo: number;
  readonly fill: number;
}

/**
 * A ship's flooding and stability from the physics: list (starboard down) and trim (bow down), degrees; `freeboard`, her
 * lowest deck edge over the sea, m (under 0 once it is under); `reserve`, her hull's highest point over the sea, m
 * (under 0 once she is wholly under, `sunk`); and each compartment's water.
 */
export interface ShipCondition {
  readonly list: number;
  readonly trim: number;
  readonly freeboard: number;
  readonly reserve: number;
  readonly sunk: boolean;
  readonly compartments: readonly ShipCompartmentState[];
  /**
   * Her hull girder, when her ride runs one: its most used section (utilisation, 1 breaks it, its edge and x, m, its
   * vertical moment, N m, hogging positive, and shear, N) and every break so far (edge, x, film time, mode).
   */
  readonly girder?: {
    readonly utilisation: number;
    readonly edge: number;
    readonly x: number;
    readonly moment: number;
    readonly shear: number;
    readonly broken: readonly { readonly edge: number; readonly x: number; readonly time: number; readonly mode: string }[];
  } | null;
  /**
   * Her pieces once her girder has broken (empty while she is whole), stern first: each piece's x range along her, its
   * body's pose (her body frame, so her model drawn cut to that range at it is the piece), mass, list, trim, freeboard,
   * reserve, sunk, compartments and own girder. Picture, sound and effects of a broken ship read them.
   */
  readonly pieces?: readonly {
    readonly from: number;
    readonly to: number;
    readonly position: readonly [number, number, number];
    readonly rotation: readonly [number, number, number, number];
    readonly mass: number;
    readonly list: number;
    readonly trim: number;
    readonly freeboard: number;
    readonly reserve: number;
    readonly sunk: boolean;
    readonly compartments: readonly ShipCompartmentState[];
    readonly girder: { readonly utilisation: number; readonly edge: number; readonly x: number; readonly moment: number; readonly shear: number } | null;
  }[];
}

/** A ship's {@link VehicleState} with her condition (`ship`; null when her ride gives none). */
export interface ShipVehicleState extends VehicleState {
  ship: ShipCondition | null;
}

/** {@link shipState}'s source: its `state` also fills the ship's condition. */
export interface ShipStateSource extends VehicleStateSource {
  state(time: number, out?: VehicleState): ShipVehicleState;
}

/** Settings of {@link shipState}. */
export interface ShipStateOptions {
  /** The ship's index in the ride (default 0). */
  readonly index?: number;
  /** Her schedule: its intents, actions, damage and events (default none: no events, every group closed). */
  readonly schedule?: Schedule;
  /** The route her distance is measured along (default the schedule's route; without either, distance is 0). */
  readonly route?: Route;
}

/**
 * Ship `index` of `ride` as a {@link VehicleStateSource}: `state(t)` advances the ride to film time t and reads her pose,
 * her distance along the route (its point nearest her midship), her surge speed and its rate of change over the last
 * step; her list, trim, freeboard and flooding (`ship`) are her ride's condition; intents, events and damage are her
 * schedule's. Times only go forward, as the ride's.
 */
export function shipState(ride: ShipRideSource, options: ShipStateOptions = {}): ShipStateSource {
  const index = options.index ?? 0,
    schedule = options.schedule,
    route = options.route ?? schedule?.route ?? null;
  ride.body(index);
  let lastTime = NaN,
    lastSpeed = 0;
  return {
    state(time: number, given: VehicleState = vehicleState()): ShipVehicleState {
      const out = given as ShipVehicleState;
      if (!Number.isFinite(time)) throw new RangeError('Invalid ship state time; pass finite seconds');
      ride.advance(time);
      const pose = ride.pose(index),
        status = ride.ships.status(index),
        q = pose.rotation,
        t = ride.filmTime;
      // The body frame's axes (x bow, y up, z starboard) from its rotation.
      const axis = (v: readonly number[], target: Float64Array) => {
        const [x, y, z, w] = q,
          tx = 2 * (y * v[2]! - z * v[1]!),
          ty = 2 * (z * v[0]! - x * v[2]!),
          tz = 2 * (x * v[1]! - y * v[0]!);
        target[0] = v[0]! + w * tx + (y * tz - z * ty);
        target[1] = v[1]! + w * ty + (z * tx - x * tz);
        target[2] = v[2]! + w * tz + (x * ty - y * tx);
      };
      out.frame.position.set(Array.from(pose.position).slice(0, 3));
      axis([1, 0, 0], out.frame.forward);
      axis([0, 1, 0], out.frame.up);
      axis([0, 0, 1], out.frame.right);
      out.time = t;
      out.speed = status.u;
      out.acceleration = t > lastTime ? (status.u - lastSpeed) / (t - lastTime) : Number.isNaN(lastTime) ? 0 : out.acceleration;
      if (t > lastTime || Number.isNaN(lastTime)) {
        lastTime = t;
        lastSpeed = status.u;
      }
      out.distance = route ? route.nearest(pose.position) : 0;
      out.run = schedule ? (schedule.names[schedule.timetable.runs.indexOf(schedule.timetable.run(t))] ?? null) : null;
      out.stopped = Math.abs(out.speed) < 1e-3;
      out.ship = typeof ride.condition === 'function' ? ride.condition(index) : null;
      return out;
    },
    intent(group: string, time: number): IntentState {
      return schedule ? schedule.intent(group, time) : { open: false, to: 0, since: -Infinity, changes: 0 };
    },
    events(from: number, to: number): ScheduleEvent[] {
      return schedule ? schedule.events(from, to) : [];
    },
  };
}
