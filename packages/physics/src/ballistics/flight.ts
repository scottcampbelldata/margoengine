// A projectile's flight through the air (BREAK-04), as a point mass: gravity, drag by its drag law at its Mach number
// in the standard atmosphere at its height, the wind, and the Earth's turning.
//
//   dv/dt = g - (rho(y) Cd(M) i A / (2 m)) |v - w| (v - w) - 2 Omega x v,    M = |v - w| / a(y)
//
// with w the wind where the projectile is, A = pi d^2 / 4, i the form factor, a the speed of sound and Omega the
// Earth's angular velocity in the world's axes, omega (cos(latitude) north + sin(latitude) up). It is integrated by the
// classical fourth-order Runge-Kutta step, and the landing is found inside the last step by halving it.
//
// Sources (docs/clean-room.md, "Ballistics"): R. L. McCoy, "Modern Exterior Ballistics", Schiffer, 1999, ch. 5 (the
// point-mass trajectory, wind as the air's own velocity) and ch. 8 (the Coriolis acceleration); ISO 2533:1975 for the
// air (math/atmosphere); the drag laws in drag.ts.
import { DRY_AIR_GAS_CONSTANT, STANDARD_GRAVITY, airDensity, standardAtmosphere } from '@margoengine/math/atmosphere';
import { cos, sin } from '@margoengine/math/pinned';
import { type DragLaw, SPHERE_DRAG, dragCoefficient } from './drag.js';
import { ballisticsError } from './errors.js';

type Vec3 = readonly [number, number, number];

/** The Earth's rotation rate, rad/s (IERS: 7.292115e-5). */
export const EARTH_ROTATION = 7.292115e-5;
/** The ratio of specific heats of air, for the speed of sound sqrt(gamma R T). */
const GAMMA = 1.4;

/** A projectile as its flight sees it. */
export interface Shot {
  /** Mass, kg, above 0. */
  readonly mass: number;
  /** Diameter (calibre), m, above 0: the drag acts on pi d^2 / 4. */
  readonly diameter: number;
  /** Its drag law (default `SPHERE_DRAG`, a ball). */
  readonly drag?: DragLaw;
  /** Form factor: its drag coefficient over the law's, 0.1 to 10 (default 1). */
  readonly formFactor?: number;
}

/** The wind at a place and time, written into `out` as [x, y, z] m/s. */
export type Wind = (x: number, y: number, z: number, time: number, out: Float64Array) => void;

/** The air and the Earth a projectile flies in. */
export interface Air {
  /** Height of the world's y = 0 above sea level, m, -2,000 to 80,000 (default 0). */
  readonly altitude?: number;
  /** Sea-level temperature of the standard atmosphere, K, 200 to 350 (default 288.15). */
  readonly seaLevelTemperature?: number;
  /** The wind, m/s: one vector everywhere, or a function of place and time (default still air). */
  readonly wind?: Vec3 | Wind;
  /** Gravity, m/s^2 (default [0, -9.80665, 0]). */
  readonly gravity?: Vec3;
  /**
   * The Earth's turning, for the Coriolis drift of long shots (default none): the latitude in radians (north positive)
   * and north as a unit [x, z] in the world's horizontal plane (default [0, -1], so +x is east).
   */
  readonly earth?: { readonly latitude: number; readonly north?: readonly [number, number] };
}

/** A shot in its air, checked once: what `stepFlight` and `fly` integrate. */
export interface FlightModel {
  /** rho-free drag constant i A / (2 m), m^2/kg. */
  readonly k: number;
  readonly law: DragLaw;
  readonly altitude: number;
  readonly seaLevelTemperature: number;
  readonly gravity: Vec3;
  /** The Earth's angular velocity in the world's axes, rad/s. */
  readonly omega: Vec3;
  readonly wind: Wind | null;
  readonly steady: Vec3;
}

/** Words of a flight state: position x, y, z (m), velocity x, y, z (m/s), time (s). */
export const FLIGHT_WORDS = 7;

const finite3 = (v: ArrayLike<number> | undefined, n = 3): boolean =>
  !!v && v.length === n && Number.isFinite(v[0]) && Number.isFinite(v[1]) && (n < 3 || Number.isFinite(v[2]));

/** Checks a shot and its air and returns the model its flight integrates. */
export function flightModel(shot: Shot, air: Air = {}): FlightModel {
  const { mass, diameter } = shot;
  const form = shot.formFactor ?? 1;
  if (!(Number.isFinite(mass) && mass > 0)) throw ballisticsError(`A shot's mass is ${mass}; pass kilograms above 0.`);
  if (!(Number.isFinite(diameter) && diameter > 0))
    throw ballisticsError(`A shot's diameter is ${diameter}; pass metres above 0.`);
  if (!(form >= 0.1 && form <= 10)) throw ballisticsError(`A shot's formFactor is ${form}; pass 0.1 to 10.`);
  if (!(mass / (form * diameter * diameter) >= 1))
    throw ballisticsError(
      `A shot of ${mass} kg and ${diameter} m has under 1 kg per square metre of form factor times diameter squared, lighter than anything that flies as a projectile; pass a heavier or smaller shot.`,
    );
  const altitude = air.altitude ?? 0;
  if (!(altitude >= -2000 && altitude <= 80000))
    throw ballisticsError(`The air's altitude is ${altitude}; pass metres from -2,000 to 80,000.`);
  const seaLevelTemperature = air.seaLevelTemperature ?? 288.15;
  if (!(seaLevelTemperature >= 200 && seaLevelTemperature <= 350))
    throw ballisticsError(`The air's seaLevelTemperature is ${seaLevelTemperature}; pass kelvin from 200 to 350.`);
  const gravity = air.gravity ?? [0, -STANDARD_GRAVITY, 0];
  if (!finite3(gravity))
    throw ballisticsError("The air's gravity is not three finite numbers; pass [x, y, z] in m/s^2.");
  let omega: Vec3 = [0, 0, 0];
  if (air.earth) {
    const { latitude } = air.earth;
    const north = air.earth.north ?? [0, -1];
    if (!(Math.abs(latitude) <= Math.PI / 2))
      throw ballisticsError(`The Earth's latitude is ${latitude}; pass radians from -pi/2 to pi/2.`);
    const length = finite3(north, 2) ? Math.hypot(north[0], north[1]) : 0;
    if (!(Math.abs(length - 1) < 1e-6))
      throw ballisticsError(
        "The Earth's north is not a unit [x, z]; pass the horizontal direction of north, length 1.",
      );
    const c = EARTH_ROTATION * cos(latitude);
    omega = [c * north[0], EARTH_ROTATION * sin(latitude), c * north[1]];
  }
  const wind = air.wind;
  if (wind && typeof wind !== 'function' && !finite3(wind))
    throw ballisticsError('The wind is not three finite numbers; pass [x, y, z] in m/s or a function.');
  return {
    k: (form * Math.PI * diameter * diameter) / (8 * mass),
    law: shot.drag ?? SPHERE_DRAG,
    altitude,
    seaLevelTemperature,
    gravity: [gravity[0], gravity[1], gravity[2]],
    omega,
    wind: typeof wind === 'function' ? wind : null,
    steady: wind && typeof wind !== 'function' ? [wind[0], wind[1], wind[2]] : [0, 0, 0],
  };
}

const w = new Float64Array(3);
const k1 = new Float64Array(6),
  k2 = new Float64Array(6),
  k3 = new Float64Array(6),
  k4 = new Float64Array(6);
const from = new Float64Array(FLIGHT_WORDS);

// d(position, velocity)/dt at a state, into `out`; returns the drag's rate, 1/s (the share of its air speed lost a second).
function rate(
  f: FlightModel,
  x: number,
  y: number,
  z: number,
  vx: number,
  vy: number,
  vz: number,
  t: number,
  out: Float64Array,
): number {
  if (f.wind) f.wind(x, y, z, t, w);
  else {
    w[0] = f.steady[0];
    w[1] = f.steady[1];
    w[2] = f.steady[2];
  }
  const rx = vx - w[0]!,
    ry = vy - w[1]!,
    rz = vz - w[2]!;
  const speed = Math.sqrt(rx * rx + ry * ry + rz * rz);
  const [T, P] = standardAtmosphere(f.altitude + y, f.seaLevelTemperature);
  const mach = speed / Math.sqrt(GAMMA * DRY_AIR_GAS_CONSTANT * T);
  const drag = f.k * airDensity(T, P) * dragCoefficient(f.law, mach) * speed;
  const o = f.omega,
    g = f.gravity;
  out[0] = vx;
  out[1] = vy;
  out[2] = vz;
  out[3] = g[0] - drag * rx - 2 * (o[1] * vz - o[2] * vy);
  out[4] = g[1] - drag * ry - 2 * (o[2] * vx - o[0] * vz);
  out[5] = g[2] - drag * rz - 2 * (o[0] * vy - o[1] * vx);
  return drag;
}

/** The most parts one step is cut into where the drag is stiff. */
const MOST_PARTS = 1024;

// One Runge-Kutta step of `dt` from a state whose rate is already in k1.
function advance(f: FlightModel, s: Float64Array, dt: number): void {
  const x = s[0]!,
    y = s[1]!,
    z = s[2]!,
    vx = s[3]!,
    vy = s[4]!,
    vz = s[5]!,
    t = s[6]!;
  const h = dt / 2;
  rate(f, x + h * k1[0]!, y + h * k1[1]!, z + h * k1[2]!, vx + h * k1[3]!, vy + h * k1[4]!, vz + h * k1[5]!, t + h, k2);
  rate(f, x + h * k2[0]!, y + h * k2[1]!, z + h * k2[2]!, vx + h * k2[3]!, vy + h * k2[4]!, vz + h * k2[5]!, t + h, k3);
  rate(
    f,
    x + dt * k3[0]!,
    y + dt * k3[1]!,
    z + dt * k3[2]!,
    vx + dt * k3[3]!,
    vy + dt * k3[4]!,
    vz + dt * k3[5]!,
    t + dt,
    k4,
  );
  for (let i = 0; i < 6; i++) s[i] = s[i]! + (dt / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!);
  s[6] = t + dt;
}

/**
 * Advances a flight state (`FLIGHT_WORDS` words: position, velocity, time) by `dt` seconds, in place. Where the drag
 * would take more than the shot's whole air speed in the step (a light shot far supersonic), the step is cut into equal
 * parts so that it cannot, up to 1,024 of them; returns the Runge-Kutta steps taken.
 */
export function stepFlight(f: FlightModel, s: Float64Array, dt: number): number {
  const end = s[6]! + dt;
  const parts = Math.max(1, Math.ceil(rate(f, s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!, s[6]!, k1) * dt));
  if (!(parts <= MOST_PARTS))
    throw ballisticsError(
      'A flight step cannot follow this drag (or the wind is not finite): pass a smaller dt, and check the wind function writes finite numbers.',
      'state',
    );
  const h = dt / parts;
  for (let i = 0; i < parts; i++) {
    if (i > 0) rate(f, s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!, s[6]!, k1);
    advance(f, s, h);
  }
  s[6] = end;
  return parts;
}

/**
 * What the air and the turning Earth do to a shot at a flight state (`FLIGHT_WORDS` words), without gravity, into
 * `out` (6 words): its velocity through the air, m/s (its own less the wind's there), then the Coriolis acceleration,
 * m/s^2. Returns the drag's rate c, 1/s: the drag's acceleration is -c times the velocity through the air.
 */
export function airDrag(f: FlightModel, s: ArrayLike<number>, out: Float64Array): number {
  const drag = rate(f, s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!, s[6]!, k1);
  for (let i = 0; i < 3; i++) {
    out[i] = s[3 + i]! - w[i]!;
    out[3 + i] = k1[3 + i]! - f.gravity[i]! + drag * out[i]!;
  }
  return drag;
}

/** How `fly` runs a shot to the ground. */
export interface FlyOptions {
  /** The step, s, 1e-5 to 0.1 (default 1/240). */
  readonly dt?: number;
  /** The ground: a height y in metres, or the ground's height at (x, z) (default 0). */
  readonly ground?: number | ((x: number, z: number) => number);
  /** The longest flight followed, s, above 0 and up to 600 (default 300). */
  readonly maxTime?: number;
}

/** Where and how a shot came down. */
export interface Trajectory {
  /** Where it landed (or was at `maxTime`), m. */
  readonly position: [number, number, number];
  /** Its velocity there, m/s. */
  readonly velocity: [number, number, number];
  /** Time of flight, s. */
  readonly time: number;
  /** Horizontal distance from the launch point, m. */
  readonly range: number;
  /** Distance to the right of the vertical plane of fire, seen from above, m (0 for a vertical shot). */
  readonly drift: number;
  /** The greatest height reached, m. */
  readonly apex: number;
  /** False when `maxTime` ran out in the air. */
  readonly landed: boolean;
  /** Runge-Kutta steps taken, the landing's halvings included: the work count. */
  readonly steps: number;
}

/** Flies a shot from `position` with `velocity` until it meets the ground, and reports where it came down. */
export function fly(f: FlightModel, position: Vec3, velocity: Vec3, options: FlyOptions = {}): Trajectory {
  const dt = options.dt ?? 1 / 240;
  const maxTime = options.maxTime ?? 300;
  const ground = options.ground ?? 0;
  if (!finite3(position) || !finite3(velocity))
    throw ballisticsError('A launch position or velocity is not three finite numbers; pass [x, y, z].');
  if (!(dt >= 1e-5 && dt <= 0.1)) throw ballisticsError(`fly's dt is ${dt}; pass seconds from 1e-5 to 0.1.`);
  if (!(maxTime > 0 && maxTime <= 600))
    throw ballisticsError(`fly's maxTime is ${maxTime}; pass seconds above 0, up to 600.`);
  const height = typeof ground === 'function' ? ground : (): number => ground;
  if (!(position[1] >= height(position[0], position[2])))
    throw ballisticsError(
      'The launch position is under the ground (or the ground is not finite); launch from on or above it.',
    );
  const s = new Float64Array(FLIGHT_WORDS);
  s.set(position, 0);
  s.set(velocity, 3);
  let apex = position[1],
    steps = 0,
    landed = false;
  const limit = Math.ceil(maxTime / dt);
  for (let n = 0; n < limit; n++) {
    from.set(s);
    steps += stepFlight(f, s, dt);
    if (s[1]! > apex) apex = s[1]!;
    if (s[1]! < height(s[0]!, s[2]!)) {
      // The landing is inside this step: halve the part of the step taken until it is found to a double's grain.
      let lo = 0,
        hi = dt;
      for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2;
        s.set(from);
        steps += stepFlight(f, s, mid);
        if (s[1]! < height(s[0]!, s[2]!)) hi = mid;
        else lo = mid;
      }
      s.set(from);
      steps += stepFlight(f, s, lo);
      landed = true;
      break;
    }
  }
  const dx = s[0]! - position[0],
    dz = s[2]! - position[2];
  const aim = Math.hypot(velocity[0], velocity[2]);
  return {
    position: [s[0]!, s[1]!, s[2]!],
    velocity: [s[3]!, s[4]!, s[5]!],
    time: s[6]!,
    range: Math.hypot(dx, dz),
    drift: aim > 0 ? (dz * velocity[0] - dx * velocity[2]) / aim : 0,
    apex,
    landed,
    steps,
  };
}
