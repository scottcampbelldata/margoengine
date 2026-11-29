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
//
// A spinning shot (`Shot.spin`) flies by the modified point mass instead (Lieske and Reiter 1966, BRL Report 1314; the
// model of STANAG 4355; McCoy ch. 9): its nose stands off its path by the yaw of repose
//
//   alpha_R = -2 I_x p (v x a) / (rho S d v^4 C_Ma),    S = pi d^2 / 4,
//
// with a the acceleration of gravity and the Earth's turning (the drag is along v and adds nothing to v x a), and that
// yaw adds a lift, a Magnus force and a yaw drag, while the air damps the spin p:
//
//   dv/dt += (rho S / 2m) [C_La v^2 alpha_R - d p C_Npa (alpha_R x v) - C_Dd2 |alpha_R|^2 v v]
//   dp/dt  = rho S d^2 v C_lp p / (2 I_x)
//
// so a right-hand twist drifts right. The spin is the flight state's eighth word; a shot with no spin there (p = 0)
// flies as a point mass.
import { DRY_AIR_GAS_CONSTANT, STANDARD_GRAVITY, airDensity, standardAtmosphere } from '@margoengine/math/atmosphere';
import { cos, sin } from '@margoengine/math/pinned';
import { VAPOUR_LIGHTNESS, moistAirDensity, vapourFraction } from './air.js';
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
  /**
   * Ballistic coefficient against its drag law, lb/in^2 as published (a metric one in kg/m^2 is 703.07 times it), 0.01
   * to 3, in place of `formFactor`: the form factor is then the mass in pounds over the coefficient times the diameter
   * in inches squared. A maker that publishes it by speed band passes the bands, fastest first: each holds from its
   * `above` speed up to the band before it, and the last holds down to a stop.
   */
  readonly ballisticCoefficient?: number | readonly BallisticBand[];
  /** A rifled shot's spin and its aerodynamic slopes, for the modified point mass and its spin drift (default none). */
  readonly spin?: Spin;
  /**
   * Which flight law: `'point'`, a point mass (fast, no spin drift), or `'modified'`, the modified point mass with the
   * yaw of repose (needs `spin`). Default `'modified'` when `spin` is given, else `'point'`.
   */
  readonly model?: 'point' | 'modified';
  /**
   * Its nose's calibre-radius-head where it strikes, the ogive's radius over the calibre: 0.5 (a round nose, the
   * default) to 20. A pointed shot meets a medium's speed term times N = (8 psi - 1) / (24 psi^2) over a round nose's
   * 1/2 (Forrestal et al. 1994): 0.41 of it at 1.5, 0.21 at 3.
   */
  readonly crh?: number;
}

/** One speed band of a banded ballistic coefficient. */
export interface BallisticBand {
  /** The coefficient in this band, lb/in^2, 0.01 to 3. */
  readonly coefficient: number;
  /** The slowest air speed the band holds at, m/s, 0 to 5,000 (a published 2,200 ft/s is 670.56). */
  readonly above: number;
}

/**
 * A rifled shot's spin and the slopes the modified point mass reads, each against Mach number (`machTable`), per
 * radian, as a free-flight range measures them.
 */
export interface Spin {
  /** The rifling's twist, m per turn: positive right-hand, negative left-hand; 5 to 200 calibres either way. */
  readonly twist: number;
  /** Axial moment of inertia, kg m^2: above 0, at most m d^2 / 4. */
  readonly axialInertia: number;
  /** Lift force slope C_La. */
  readonly lift: DragLaw;
  /** Overturning moment slope C_Ma, above 0 for a spin-stabilized shot. */
  readonly overturning: DragLaw;
  /** Spin damping moment C_lp, 0 or below (default none: the spin is held). */
  readonly spinDamping?: DragLaw;
  /** Magnus force slope C_Npa (default none). */
  readonly magnus?: DragLaw;
  /** Quadratic yaw drag C_Dd2 (default none). */
  readonly yawDrag?: DragLaw;
}

/** A spinning shot as its flight reads it (`FlightModel.spin`). */
export interface SpinModel {
  /** rho-free lift scale S / (2 m), m^2/kg. */
  readonly q: number;
  readonly diameter: number;
  readonly axialInertia: number;
  /** Radians of spin a metre of muzzle speed gives, 2 pi / twist. */
  readonly perMetre: number;
  readonly lift: DragLaw;
  readonly overturning: DragLaw;
  readonly spinDamping: DragLaw | null;
  readonly magnus: DragLaw | null;
  readonly yawDrag: DragLaw | null;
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
  /**
   * The weather measured at the firing point, the world's y = 0, as a ballistic calculator takes it (default the
   * standard atmosphere at `altitude`): station pressure, Pa, 30,000 to 110,000 (default the standard one at
   * `altitude`); temperature, K, 223.15 to 333.15 (default the standard one there); relative humidity, 0 to 1 (default
   * 0). Moist air is weighed by the CIPM-2007 formula; above and below the firing point the air keeps the standard
   * atmosphere's lapse from these values and the same share of water vapour.
   */
  readonly station?: { readonly pressure?: number; readonly temperature?: number; readonly humidity?: number };
}

/** The weather at the firing point as the flight reads it: offsets from the standard atmosphere and the vapour's share. */
export interface Station {
  /** Added to the standard temperature, K. */
  readonly warmer: number;
  /** The standard pressure is multiplied by it. */
  readonly pressure: number;
  /** The mole fraction of water vapour. */
  readonly vapour: number;
  /** The moist air's gas constant, J/(kg K), for its speed of sound. */
  readonly gas: number;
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
  /** The modified point mass's spin terms, or null for a point mass. */
  readonly spin: SpinModel | null;
  /** A banded coefficient's bands as pairs [slowest air speed m/s, k], fastest first, or null for one coefficient. */
  readonly bands: Float64Array | null;
  /** The weather measured at the firing point, or null for the standard atmosphere. */
  readonly station: Station | null;
}

/**
 * Words of a flight state: position x, y, z (m), velocity x, y, z (m/s), time (s), spin (rad/s about the shot's axis,
 * positive right-handed; 0, or absent, for a point mass).
 */
export const FLIGHT_WORDS = 8;

const finite3 = (v: ArrayLike<number> | undefined, n = 3): boolean =>
  !!v && v.length === n && Number.isFinite(v[0]) && Number.isFinite(v[1]) && (n < 3 || Number.isFinite(v[2]));

/** Checks a shot and its air and returns the model its flight integrates. */
export function flightModel(shot: Shot, air: Air = {}): FlightModel {
  const { mass, diameter } = shot;
  const given = shot.ballisticCoefficient;
  if (given !== undefined && shot.formFactor !== undefined)
    throw ballisticsError(
      'A shot has both a formFactor and a ballisticCoefficient; pass one, they say the same thing.',
    );
  if (!(Number.isFinite(mass) && mass > 0)) throw ballisticsError(`A shot's mass is ${mass}; pass kilograms above 0.`);
  if (!(Number.isFinite(diameter) && diameter > 0))
    throw ballisticsError(`A shot's diameter is ${diameter}; pass metres above 0.`);
  const list: readonly BallisticBand[] | null =
    given === undefined ? null : typeof given === 'number' ? [{ coefficient: given, above: 0 }] : given;
  if (list && !(Array.isArray(list) && list.length >= 1 && list.length <= 16))
    throw ballisticsError("A shot's ballisticCoefficient bands are not a list of 1 to 16 { coefficient, above }.");
  const ks: number[] = [];
  for (let i = 0; i < (list ? list.length : 1); i++) {
    const bc = list?.[i]?.coefficient;
    const above = list ? list[i]?.above : 0;
    if (list && !(bc! >= 0.01 && bc! <= 3))
      throw ballisticsError(`A shot's ballisticCoefficient is ${bc}; pass lb/in^2 from 0.01 to 3.`);
    if (!(above! >= 0 && above! <= 5000 && (i === 0 || above! < list![i - 1]!.above)))
      throw ballisticsError(
        `A ballisticCoefficient band holds above ${above} m/s; pass 0 to 5,000 m/s, the fastest band first and each slower than the one before.`,
      );
    // Pounds over inches squared: 1 lb is 0.45359237 kg, 1 in. is 0.0254 m.
    const form = list ? mass / 0.45359237 / (bc! * (diameter / 0.0254) ** 2) : (shot.formFactor ?? 1);
    if (!(form >= 0.1 && form <= 10))
      throw ballisticsError(
        list
          ? `A shot's ballisticCoefficient ${bc} gives a form factor of ${form} for its mass and diameter; check all three against the published figures (0.1 to 10).`
          : `A shot's formFactor is ${form}; pass 0.1 to 10.`,
      );
    if (!(mass / (form * diameter * diameter) >= 1))
      throw ballisticsError(
        `A shot of ${mass} kg and ${diameter} m has under 1 kg per square metre of form factor times diameter squared, lighter than anything that flies as a projectile; pass a heavier or smaller shot.`,
      );
    ks.push((form * Math.PI * diameter * diameter) / (8 * mass));
  }
  let bands: Float64Array | null = null;
  if (list && list.length > 1) {
    bands = new Float64Array(2 * list.length);
    for (let i = 0; i < list.length; i++) {
      bands[2 * i] = list[i]!.above;
      bands[2 * i + 1] = ks[i]!;
    }
  }
  const altitude = air.altitude ?? 0;
  if (!(altitude >= -2000 && altitude <= 80000))
    throw ballisticsError(`The air's altitude is ${altitude}; pass metres from -2,000 to 80,000.`);
  const seaLevelTemperature = air.seaLevelTemperature ?? 288.15;
  if (!(seaLevelTemperature >= 200 && seaLevelTemperature <= 350))
    throw ballisticsError(`The air's seaLevelTemperature is ${seaLevelTemperature}; pass kelvin from 200 to 350.`);
  let station: Station | null = null;
  if (air.station) {
    const [T0, P0] = standardAtmosphere(altitude, seaLevelTemperature);
    const { pressure = P0, temperature = T0, humidity = 0 } = air.station;
    if (!(pressure >= 30000 && pressure <= 110000))
      throw ballisticsError(
        `The station pressure is ${pressure}; pass pascals from 30,000 to 110,000 (1,013.25 hPa is 101,325).`,
      );
    if (!(temperature >= 223.15 && temperature <= 333.15))
      throw ballisticsError(
        `The station temperature is ${temperature}; pass kelvin from 223.15 to 333.15 (-50 to 60 degC).`,
      );
    if (!(humidity >= 0 && humidity <= 1))
      throw ballisticsError(
        `The station humidity is ${humidity}; pass a relative humidity from 0 to 1 (53 % is 0.53).`,
      );
    const vapour = vapourFraction(pressure, temperature, humidity);
    station = {
      warmer: temperature - T0,
      pressure: pressure / P0,
      vapour,
      gas: DRY_AIR_GAS_CONSTANT / (1 - vapour * VAPOUR_LIGHTNESS),
    };
  }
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
  const model = shot.model ?? (shot.spin ? 'modified' : 'point');
  if (model !== 'point' && model !== 'modified')
    throw ballisticsError(`A shot's model is ${model}; pass 'point' or 'modified'.`);
  if (model === 'modified' && !shot.spin)
    throw ballisticsError("A shot flown by the 'modified' point mass needs its spin; pass shot.spin or model 'point'.");
  return {
    k: ks[0]!,
    law: shot.drag ?? SPHERE_DRAG,
    altitude,
    seaLevelTemperature,
    gravity: [gravity[0], gravity[1], gravity[2]],
    omega,
    wind: typeof wind === 'function' ? wind : null,
    steady: wind && typeof wind !== 'function' ? [wind[0], wind[1], wind[2]] : [0, 0, 0],
    spin: model === 'modified' ? spinModel(shot.spin!, mass, diameter) : null,
    bands,
    station,
  };
}

// Every row of a table inside [lo, hi], or the table is refused naming what it is; undefined is no table, null (a
// missing table that is needed) is refused.
function within(t: DragLaw | undefined, what: string, lo: number, hi: number): DragLaw | null {
  if (t === undefined) return null;
  if (!(t?.cd instanceof Float64Array && t.mach instanceof Float64Array))
    throw ballisticsError(`A shot's spin ${what} is not a Mach table; make it with machTable().`);
  for (const c of t.cd)
    if (!(c >= lo && c <= hi))
      throw ballisticsError(`A shot's spin ${what} has ${c}; pass values from ${lo} to ${hi}.`);
  return t;
}

function spinModel(spin: Spin, mass: number, diameter: number): SpinModel {
  const { twist, axialInertia } = spin;
  if (!(Math.abs(twist) >= 5 * diameter && Math.abs(twist) <= 200 * diameter))
    throw ballisticsError(
      `A shot's twist is ${twist} m a turn; pass 5 to 200 calibres (${5 * diameter} to ${200 * diameter} m), negative for a left-hand twist.`,
    );
  if (!(axialInertia > 0 && axialInertia <= (mass * diameter * diameter) / 4))
    throw ballisticsError(
      `A shot's axialInertia is ${axialInertia} kg m^2; pass above 0 and at most m d^2 / 4 (${(mass * diameter * diameter) / 4}).`,
    );
  return {
    q: (Math.PI * diameter * diameter) / (8 * mass),
    diameter,
    axialInertia,
    perMetre: (2 * Math.PI) / twist,
    lift: within(spin.lift ?? null!, 'lift', -100, 100)!,
    overturning: within(spin.overturning ?? null!, 'overturning', 1e-3, 100)!,
    spinDamping: within(spin.spinDamping, 'spinDamping', -100, 0),
    magnus: within(spin.magnus, 'magnus', -100, 100),
    yawDrag: within(spin.yawDrag, 'yawDrag', 0, 100),
  };
}

const w = new Float64Array(3);
const k1 = new Float64Array(7),
  k2 = new Float64Array(7),
  k3 = new Float64Array(7),
  k4 = new Float64Array(7);
const from = new Float64Array(FLIGHT_WORDS);
/** The size of the yaw of repose at the last rate taken, rad. */
let yawNow = 0;

// d(position, velocity, spin)/dt at a state, into `out`; returns the drag's rate, 1/s (the share of its air speed lost
// a second).
function rate(
  f: FlightModel,
  x: number,
  y: number,
  z: number,
  vx: number,
  vy: number,
  vz: number,
  t: number,
  p: number,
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
  let [T, P] = standardAtmosphere(f.altitude + y, f.seaLevelTemperature);
  const st = f.station;
  let mach: number, rho: number;
  if (st) {
    T += st.warmer;
    P *= st.pressure;
    mach = speed / Math.sqrt(GAMMA * st.gas * T);
    rho = moistAirDensity(P, T, st.vapour);
  } else {
    mach = speed / Math.sqrt(GAMMA * DRY_AIR_GAS_CONSTANT * T);
    rho = airDensity(T, P);
  }
  // A banded coefficient takes the first band, fastest first, that the shot's air speed is at or above.
  let k = f.k;
  const b = f.bands;
  if (b) {
    let i = 0;
    while (i + 2 < b.length && speed < b[i]!) i += 2;
    k = b[i + 1]!;
  }
  let drag = k * rho * dragCoefficient(f.law, mach) * speed;
  const o = f.omega,
    g = f.gravity;
  // Gravity and the Earth's turning: the acceleration the yaw of repose answers.
  const ax = g[0] - 2 * (o[1] * vz - o[2] * vy),
    ay = g[1] - 2 * (o[2] * vx - o[0] * vz),
    az = g[2] - 2 * (o[0] * vy - o[1] * vx);
  let lx = 0,
    ly = 0,
    lz = 0,
    dp = 0;
  yawNow = 0;
  const sp = f.spin;
  if (sp && p !== 0 && speed > 0) {
    const d = sp.diameter,
      v2 = speed * speed,
      q = sp.q * rho,
      area = (Math.PI / 4) * d * d;
    // alpha_R = -2 I_x p (v x a) / (rho S d v^4 C_Ma).
    const c = (-2 * sp.axialInertia * p) / (rho * area * d * v2 * v2 * dragCoefficient(sp.overturning, mach));
    const yx = c * (ry * az - rz * ay),
      yy = c * (rz * ax - rx * az),
      yz = c * (rx * ay - ry * ax);
    const yaw2 = yx * yx + yy * yy + yz * yz;
    yawNow = Math.sqrt(yaw2);
    // The lift, (rho S / 2m) C_La v^2 alpha_R.
    const lift = q * dragCoefficient(sp.lift, mach) * v2;
    lx = lift * yx;
    ly = lift * yy;
    lz = lift * yz;
    if (sp.magnus) {
      // The Magnus force, -(rho S d p C_Npa / 2m) (alpha_R x v).
      const m = -q * d * p * dragCoefficient(sp.magnus, mach);
      lx += m * (yy * rz - yz * ry);
      ly += m * (yz * rx - yx * rz);
      lz += m * (yx * ry - yy * rx);
    }
    // The yaw drag, (rho S / 2m) C_Dd2 |alpha_R|^2 v v, on the same air velocity as the drag.
    if (sp.yawDrag) drag += q * dragCoefficient(sp.yawDrag, mach) * yaw2 * speed;
    // The spin's damping, rho S d^2 v C_lp p / (2 I_x).
    if (sp.spinDamping)
      dp = (rho * area * d * d * speed * dragCoefficient(sp.spinDamping, mach) * p) / (2 * sp.axialInertia);
  }
  out[0] = vx;
  out[1] = vy;
  out[2] = vz;
  out[3] = g[0] - drag * rx - 2 * (o[1] * vz - o[2] * vy) + lx;
  out[4] = g[1] - drag * ry - 2 * (o[2] * vx - o[0] * vz) + ly;
  out[5] = g[2] - drag * rz - 2 * (o[0] * vy - o[1] * vx) + lz;
  out[6] = dp;
  return drag;
}

/** The most parts one step is cut into where the drag is stiff. */
const MOST_PARTS = 1024;

// One Runge-Kutta step of `dt` from a state whose rate is already in k1. The spin is word 7 of the state and word 6 of
// a rate.
function advance(f: FlightModel, s: Float64Array, dt: number): void {
  const x = s[0]!,
    y = s[1]!,
    z = s[2]!,
    vx = s[3]!,
    vy = s[4]!,
    vz = s[5]!,
    t = s[6]!,
    p = s[7]!;
  const h = dt / 2;
  rate(
    f,
    x + h * k1[0]!,
    y + h * k1[1]!,
    z + h * k1[2]!,
    vx + h * k1[3]!,
    vy + h * k1[4]!,
    vz + h * k1[5]!,
    t + h,
    p + h * k1[6]!,
    k2,
  );
  rate(
    f,
    x + h * k2[0]!,
    y + h * k2[1]!,
    z + h * k2[2]!,
    vx + h * k2[3]!,
    vy + h * k2[4]!,
    vz + h * k2[5]!,
    t + h,
    p + h * k2[6]!,
    k3,
  );
  rate(
    f,
    x + dt * k3[0]!,
    y + dt * k3[1]!,
    z + dt * k3[2]!,
    vx + dt * k3[3]!,
    vy + dt * k3[4]!,
    vz + dt * k3[5]!,
    t + dt,
    p + dt * k3[6]!,
    k4,
  );
  for (let i = 0; i < 6; i++) s[i] = s[i]! + (dt / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!);
  s[6] = t + dt;
  if (f.spin) s[7] = p + (dt / 6) * (k1[6]! + 2 * k2[6]! + 2 * k3[6]! + k4[6]!);
}

/**
 * Advances a flight state (`FLIGHT_WORDS` words: position, velocity, time, spin) by `dt` seconds, in place. Where the
 * drag would take more than the shot's whole air speed in the step (a light shot far supersonic), the step is cut into
 * equal parts so that it cannot, up to 1,024 of them; returns the Runge-Kutta steps taken. A point mass may pass the
 * first 7 words alone.
 */
export function stepFlight(f: FlightModel, s: Float64Array, dt: number): number {
  const end = s[6]! + dt;
  const parts = Math.max(1, Math.ceil(rate(f, s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!, s[6]!, spinOf(f, s), k1) * dt));
  if (!(parts <= MOST_PARTS))
    throw ballisticsError(
      'A flight step cannot follow this drag (or the wind is not finite): pass a smaller dt, and check the wind function writes finite numbers.',
      'state',
    );
  const h = dt / parts;
  for (let i = 0; i < parts; i++) {
    if (i > 0) rate(f, s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!, s[6]!, s[7]!, k1);
    advance(f, s, h);
  }
  s[6] = end;
  return parts;
}

// The state's spin; a spinning shot's state must carry it as a finite word 7.
function spinOf(f: FlightModel, s: ArrayLike<number>): number {
  if (!f.spin) return 0;
  const p = s[7];
  if (!(s.length >= FLIGHT_WORDS && Number.isFinite(p)))
    throw ballisticsError(
      `A spinning shot's flight state needs ${FLIGHT_WORDS} words, its spin (rad/s) finite in word 7; pass a FLIGHT_WORDS state.`,
      'state',
    );
  return p!;
}

/**
 * What the air and the turning Earth do to a shot at a flight state (`FLIGHT_WORDS` words), without gravity, into
 * `out` (6 words): its velocity through the air, m/s (its own less the wind's there), then the Coriolis acceleration
 * (with a spinning shot's lift and Magnus force), m/s^2. Returns the drag's rate c, 1/s: the drag's acceleration is -c
 * times the velocity through the air.
 */
export function airDrag(f: FlightModel, s: ArrayLike<number>, out: Float64Array): number {
  const drag = rate(f, s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!, s[6]!, spinOf(f, s), k1);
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
  /** Its spin at the end, rad/s (0 for a point mass). */
  readonly spin: number;
  /** The greatest yaw of repose on the way, rad (0 for a point mass): the modified point mass holds to about 0.15. */
  readonly yaw: number;
}

/**
 * Flies a shot from `position` with `velocity` until it meets the ground, and reports where it came down. A spinning
 * shot leaves with the spin its twist gives that speed, 2 pi |velocity| / twist.
 */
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
  if (f.spin)
    s[7] =
      f.spin.perMetre * Math.sqrt(velocity[0] * velocity[0] + velocity[1] * velocity[1] + velocity[2] * velocity[2]);
  let yaw = 0,
    apex = position[1],
    steps = 0,
    landed = false;
  const limit = Math.ceil(maxTime / dt);
  for (let n = 0; n < limit; n++) {
    from.set(s);
    steps += stepFlight(f, s, dt);
    if (s[1]! > apex) apex = s[1]!;
    if (yawNow > yaw) yaw = yawNow;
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
    spin: f.spin ? s[7]! : 0,
    yaw,
  };
}
