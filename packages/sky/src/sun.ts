// Named, checked setters over core's packed light arrays, typed angles, and a sky that lights the scene.
// Lives in @margoengine/sky (not core or stage, which are frozen): the sun's angles and the sky's own sunlight are here.
import type { Vec3 } from '@margoengine/math';
import { MargoError } from '@margoengine/math/errors';
import type { SkyLightingOptions, SkyOptions } from './base.js';

const toRadians = Math.PI / 180;

/**
 * An angle that knows its unit. Make one with {@link degrees} or {@link radians}; read it back with `.degrees` or
 * `.radians`. It is not a number: arithmetic or `Number(angle)` throws a TypeError, so a radians value can never be
 * read as degrees by accident. In a template string it prints as `35deg`.
 */
export class Angle {
  /** The angle in degrees. */
  readonly degrees: number;
  /** The angle in radians. */
  readonly radians: number;
  /** Use {@link degrees} or {@link radians} instead. */
  private constructor(degrees: number, radians: number) {
    this.degrees = degrees;
    this.radians = radians;
    Object.freeze(this);
  }
  /** @internal */
  static from(value: number, unit: 'degrees' | 'radians'): Angle {
    if (!Number.isFinite(value)) throw new RangeError(`Invalid angle ${value}; pass a finite number of ${unit}.`);
    return unit === 'degrees' ? new Angle(value, value * toRadians) : new Angle(value / toRadians, value);
  }
  /** Throws a TypeError for numeric use; a string hint gives `<degrees>deg`. */
  [Symbol.toPrimitive](hint: string): string {
    if (hint === 'string') return `${this.degrees}deg`;
    throw new TypeError('An Angle is not a number; read angle.degrees or angle.radians.');
  }
}

/**
 * An angle in degrees.
 * @throws RangeError when `value` is not finite.
 * @example const elevation = degrees(35);
 */
export function degrees(value: number): Angle {
  return Angle.from(value, 'degrees');
}

/**
 * An angle in radians, for values that come from `Math.atan2` and friends.
 * @throws RangeError when `value` is not finite.
 * @example const elevation = radians(Math.atan2(y, x));
 */
export function radians(value: number): Angle {
  return Angle.from(value, 'radians');
}

/** True for an {@link Angle} made by {@link degrees} or {@link radians}. */
export function isAngle(value: unknown): value is Angle {
  return value instanceof Angle;
}

/** What {@link setSun} and {@link setAmbient} write: an `Engine` (its active scene) or a `Scene`. */
export interface LightingTarget {
  readonly lighting: { direction: Float32Array; radiance: Float32Array; ambient?: Float32Array };
  /** Checked for a sky that drives this light every frame, so a setter never writes a value the sky overwrites. */
  readonly plugins?: ReadonlyMap<string, unknown>;
}

/**
 * Sun options for {@link setSun}. Give the direction either as `direction` or as `azimuth` with `elevation`, not both.
 * An option left out keeps the light's current value; core's defaults are direction [3, 5, 4], white, intensity 3.
 */
export interface SunOptions {
  /** World-space vector toward the sun, any non-zero length. Default (core's): [3, 5, 4]. */
  direction?: Vec3;
  /** Compass angle around +Y, from +Z toward +X: `degrees(0)` is +Z, `degrees(90)` is +X. Needs `elevation`. */
  azimuth?: Angle;
  /** Height above the horizon, `degrees(-90)` to `degrees(90)`; `degrees(90)` is straight up. Needs `azimuth`. */
  elevation?: Angle;
  /** Linear RGB sun colour, each component >= 0. Default (core's): [1, 1, 1]. */
  color?: Vec3;
  /** Sun strength, >= 0; scales the colour. Default (core's): 3. */
  intensity?: number;
}

/** The sun as {@link getSun} reads it: a unit direction toward the sun, its colour and its strength. */
export interface SunLight {
  direction: Vec3;
  color: Vec3;
  intensity: number;
}

/**
 * Ambient options for {@link setAmbient}. The light every surface gets from all sides is `color * intensity` times its
 * base colour. An option left out keeps the current value; core's defaults are white and 0.15.
 */
export interface AmbientOptions {
  /** Linear RGB tint, each component >= 0. Default (core's): [1, 1, 1]. */
  color?: Vec3;
  /** Ambient strength, >= 0. Default (core's): 0.15. */
  intensity?: number;
}

/** The ambient light as {@link getAmbient} reads it. */
export interface AmbientLight {
  color: Vec3;
  intensity: number;
}

const strength = (value: unknown, name: string): number => {
  if (typeof value !== 'number') throw new TypeError(`${name} must be a number.`);
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`Invalid ${name} ${value}; use a finite number >= 0.`);
  return value;
};

const vector = (value: unknown, name: string, positive: boolean): Vec3 => {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value))
    throw new TypeError(`${name} must be an array of 3 numbers.`);
  const v = value as ArrayLike<unknown>;
  if (v.length !== 3 || ![0, 1, 2].every((i) => typeof v[i] === 'number'))
    throw new TypeError(`${name} must be an array of 3 numbers.`);
  const out = [v[0], v[1], v[2]] as Vec3;
  if (out.some((c) => !Number.isFinite(c)) || (positive && out.some((c) => c < 0)))
    throw new RangeError(`Invalid ${name}; use finite components${positive ? ' of 0 or more' : ''}.`);
  return out;
};

const angle = (value: unknown, name: string): Angle => {
  if (!isAngle(value))
    throw new TypeError(`${name} must be an Angle; wrap the number as degrees(${String(value)}) or radians(...).`);
  return value;
};

/** The sky on this target whose options drive the given part of its light, if any. */
const drivingSky = (target: LightingTarget, ambient: boolean): string | undefined => {
  for (const [name, plugin] of target.plugins ?? []) {
    const options = (plugin as { options?: { lighting?: SkyLightingOptions; environment?: boolean } }).options;
    if (typeof options !== 'object' || options === null) continue;
    if (ambient ? options.lighting?.ambient || options.environment : options.lighting) return name;
  }
  return undefined;
};

const lightingOf = (target: LightingTarget) => {
  const lighting = (target as Partial<LightingTarget> | null)?.lighting;
  if (
    !lighting ||
    !(lighting.direction instanceof Float32Array) ||
    lighting.direction.length !== 4 ||
    !(lighting.radiance instanceof Float32Array) ||
    lighting.radiance.length !== 4
  )
    throw new TypeError('Pass an Engine or a Scene: an object with lighting.direction and lighting.radiance.');
  return lighting;
};

/**
 * The unit direction toward the sun for typed angles, with the same convention as `sunDirectionFromAngles`.
 * @throws TypeError when either angle is not an {@link Angle}; RangeError when the elevation is outside -90..90 degrees.
 * @example const toSun = sunDirectionFrom(degrees(135), degrees(35));
 */
export function sunDirectionFrom(azimuth: Angle, elevation: Angle): Vec3 {
  const az = angle(azimuth, 'azimuth').radians,
    el = angle(elevation, 'elevation');
  if (Math.abs(el.degrees) > 90) throw new RangeError(`Invalid elevation ${el}; use -90 to 90 degrees.`);
  const c = Math.cos(el.radians);
  return [Math.sin(az) * c, Math.sin(el.radians), Math.cos(az) * c];
}

/** Options for {@link sunPath}. Every field is required. */
export interface SunPathOptions {
  /** Latitude, `degrees(-90)` (south pole) to `degrees(90)` (north pole). */
  latitude: Angle;
  /** Day of the year, an integer 1..366 (1 is 1 January). */
  dayOfYear: number;
  /** Local apparent solar time in hours, 0..24: 12 is solar noon, when the sun crosses the meridian. */
  hour: number;
}

/** Where the sun is, from {@link sunPath}. */
export interface SunPath {
  /** Compass angle in this module's convention ({@link SunOptions.azimuth}): 0 is +Z (south), 90 is +X (east). */
  azimuth: Angle;
  /** Height above the horizon, -90 to 90 degrees; below 0 the sun is down. */
  elevation: Angle;
  /** Unit vector toward the sun, as {@link sunDirectionFrom} gives for `azimuth` and `elevation`. */
  direction: Vec3;
  /** Solar declination (Spencer 1971). */
  declination: Angle;
  /** Equation of time in minutes (Spencer 1971): apparent minus mean solar time. */
  equationOfTime: number;
}

/**
 * The sun's place for a latitude, day and solar hour, from Spencer's Fourier series (J. W. Spencer, "Fourier series
 * representation of the position of the sun", Search 2(5), 1971) and the standard spherical formulas. World axes match
 * `@margoengine/biomes`: north is -Z, east is +X, up is +Y, so `azimuth` 0 (+Z) points south and the noon sun of a
 * northern latitude is there. Pass `azimuth` and `elevation` to {@link setSun} or {@link sunlitSky}. Polar day and night
 * work: the elevation simply stays above or below 0.
 * @throws TypeError when `latitude` is not an {@link Angle} or a value is not a number.
 * @throws RangeError for a latitude outside -90..90 degrees, a day that is not an integer 1..366, or an hour outside 0..24.
 * @example const { azimuth, elevation } = sunPath({ latitude: degrees(52), dayOfYear: 172, hour: 15 });
 */
export function sunPath(options: SunPathOptions): SunPath {
  if (typeof options !== 'object' || options === null)
    throw new TypeError('Pass sun path options as { latitude, dayOfYear, hour }.');
  const lat = angle(options.latitude, 'latitude'),
    { dayOfYear: day, hour } = options;
  if (Math.abs(lat.degrees) > 90) throw new RangeError(`Invalid latitude ${lat}; use -90 to 90 degrees.`);
  if (typeof day !== 'number' || typeof hour !== 'number') throw new TypeError('dayOfYear and hour must be numbers.');
  if (!Number.isInteger(day) || day < 1 || day > 366)
    throw new RangeError(`Invalid dayOfYear ${day}; use an integer from 1 to 366.`);
  if (!(hour >= 0 && hour <= 24)) throw new RangeError(`Invalid hour ${hour}; use solar time from 0 to 24.`);
  const g = (2 * Math.PI * (day - 1)) / 365,
    c = (k: number) => Math.cos(k * g),
    s = (k: number) => Math.sin(k * g),
    decl =
      0.006918 -
      0.399912 * c(1) +
      0.070257 * s(1) -
      0.006758 * c(2) +
      0.000907 * s(2) -
      0.002697 * c(3) +
      0.00148 * s(3),
    eot = 229.18 * (0.000075 + 0.001868 * c(1) - 0.032077 * s(1) - 0.014615 * c(2) - 0.040849 * s(2)),
    h = (hour - 12) * 15 * toRadians,
    phi = lat.radians,
    // Local east, north and up components of the unit vector toward the sun.
    east = -Math.cos(decl) * Math.sin(h),
    north = Math.sin(decl) * Math.cos(phi) - Math.cos(decl) * Math.sin(phi) * Math.cos(h),
    up = Math.sin(decl) * Math.sin(phi) + Math.cos(decl) * Math.cos(phi) * Math.cos(h),
    elevation = radians(Math.asin(Math.max(-1, Math.min(1, up)))),
    // Bearing clockwise from north to this module's azimuth (0 at +Z, south): 180 degrees minus the bearing.
    bearing = Math.atan2(east, north) / toRadians,
    azimuth = degrees((((180 - bearing) % 360) + 360) % 360);
  return {
    azimuth,
    elevation,
    direction: sunDirectionFrom(azimuth, elevation),
    declination: radians(decl),
    equationOfTime: eot,
  };
}

/**
 * Sets the scene's sun (core's directional light) with named options; see {@link SunOptions} for the defaults.
 * Writes `lighting.direction` (xyz, w = intensity) and `lighting.radiance` (rgb = colour); every value is checked
 * before anything is written, so a bad call changes nothing.
 * @returns The sun after the change, as {@link getSun} reads it.
 * @throws TypeError for a wrong shape, a plain number as an angle, or `direction` together with angles.
 * @throws RangeError for a zero or non-finite direction, a negative colour or intensity, or an elevation past 90.
 * @throws MargoError `state` when a sky with `lighting` drives this sun every frame; set the sky's options instead.
 * @example setSun(engine, { azimuth: degrees(135), elevation: degrees(35), intensity: 3 });
 */
export function setSun(target: LightingTarget, options: SunOptions): SunLight {
  const lighting = lightingOf(target);
  if (typeof options !== 'object' || options === null) throw new TypeError('Pass sun options as an object.');
  const angled = options.azimuth !== undefined || options.elevation !== undefined;
  if (angled && options.direction !== undefined)
    throw new TypeError('Give the sun either direction or azimuth and elevation, not both.');
  if (angled && (options.azimuth === undefined || options.elevation === undefined))
    throw new TypeError('Give the sun both azimuth and elevation.');
  let direction: Vec3 | undefined;
  if (angled) direction = sunDirectionFrom(options.azimuth!, options.elevation!);
  else if (options.direction !== undefined) {
    direction = vector(options.direction, 'sun direction', false);
    if (!Math.hypot(...direction)) throw new RangeError('Invalid sun direction; use a non-zero vector toward the sun.');
  }
  const color = options.color === undefined ? undefined : vector(options.color, 'sun color', true),
    intensity = options.intensity === undefined ? undefined : strength(options.intensity, 'sun intensity');
  const sky = drivingSky(target, false);
  if (sky !== undefined && (direction || color || intensity !== undefined))
    throw new MargoError(
      'state',
      `Sky '${sky}' sets the sun every frame from its lighting option; set sky.options.sunDirection and sky.options.lighting instead`,
    );
  if (direction) lighting.direction.set(direction);
  if (intensity !== undefined) lighting.direction[3] = intensity;
  if (color) lighting.radiance.set(color);
  return getSun(target);
}

/**
 * Reads the scene's sun from core's packed arrays: a unit direction, the colour and the intensity.
 * @throws TypeError when `target` has no lighting.
 */
export function getSun(target: LightingTarget): SunLight {
  const { direction: d, radiance: r } = lightingOf(target),
    length = Math.hypot(d[0], d[1], d[2]) || 1;
  return { direction: [d[0] / length, d[1] / length, d[2] / length], color: [r[0], r[1], r[2]], intensity: d[3] };
}

/**
 * Sets the scene's ambient light with named options; see {@link AmbientOptions} for the defaults. Writes
 * `lighting.radiance[3]` (intensity) and `lighting.ambient` (colour), checking every value first.
 * @returns The ambient light after the change, as {@link getAmbient} reads it.
 * @throws TypeError for a wrong shape; RangeError for a negative or non-finite value.
 * @throws MargoError `state` when a sky with `lighting.ambient` or `environment` lights this scene instead.
 * @example setAmbient(engine, { color: [0.6, 0.7, 1], intensity: 0.3 });
 */
export function setAmbient(target: LightingTarget, options: AmbientOptions): AmbientLight {
  const lighting = lightingOf(target);
  if (typeof options !== 'object' || options === null) throw new TypeError('Pass ambient options as an object.');
  const color = options.color === undefined ? undefined : vector(options.color, 'ambient color', true),
    intensity = options.intensity === undefined ? undefined : strength(options.intensity, 'ambient intensity');
  if (color && !(lighting.ambient instanceof Float32Array && lighting.ambient.length >= 3))
    throw new TypeError('This lighting has no ambient colour array; pass an Engine or a Scene, or leave out color.');
  const sky = drivingSky(target, true);
  if (sky !== undefined && (color || intensity !== undefined))
    throw new MargoError(
      'state',
      `Sky '${sky}' lights this scene's ambient from the sky; set sky.options.lighting.ambient instead`,
    );
  if (color) lighting.ambient!.set(color);
  if (intensity !== undefined) lighting.radiance[3] = intensity;
  return getAmbient(target);
}

/**
 * Reads the scene's ambient light: the colour (`lighting.ambient`, white when absent) and intensity (`radiance[3]`).
 * @throws TypeError when `target` has no lighting.
 */
export function getAmbient(target: LightingTarget): AmbientLight {
  const { radiance, ambient: a } = lightingOf(target);
  return { color: a ? [a[0], a[1], a[2]] : [1, 1, 1], intensity: radiance[3] };
}

/** Options for {@link sunlitSky}. Every field is optional. */
export interface SunlitSkyOptions {
  /** Compass angle of the sun, as in {@link SunOptions.azimuth}. Default `degrees(135)`. */
  azimuth?: Angle;
  /** Sun height above the horizon, as in {@link SunOptions.elevation}. Default `degrees(35)`. */
  elevation?: Angle;
  /**
   * Sun strength with the sun overhead; the atmosphere dims and warms a lower sun. Default 3, core's own sun strength,
   * so a scene keeps its brightness when the sky takes over the light.
   */
  intensity?: number;
  /**
   * Light the scene's surfaces from the sky's colours as well as from the sun (the sky's `lighting.ambient`). Default
   * true, with the floor of `skyEnvironmentFloor`. false keeps core's constant ambient term.
   */
  skyAmbient?: boolean;
}

/**
 * Sky options in which the sky lights the scene: the sun disc and the engine's sun share one direction from typed
 * angles, and surfaces get the sky's own colours as ambient light. Pass the result to `Sky.attach` (the root `Sky`,
 * or `Sky` from `@margoengine/sky/base` with the `lighting` feature). Spread it to add other sky options.
 * A `Sky` without `lighting` (its default, kept for existing scenes) draws a backdrop and lights nothing.
 * @throws TypeError when an angle is a plain number; RangeError for an elevation past 90 or a negative intensity.
 * @example const sky = Sky.attach(engine, sunlitSky({ elevation: degrees(35) }));
 */
export function sunlitSky(options: SunlitSkyOptions = {}): SkyOptions & { lighting: SkyLightingOptions } {
  if (typeof options !== 'object' || options === null) throw new TypeError('Pass sunlit sky options as an object.');
  const [x, y, z] = sunDirectionFrom(options.azimuth ?? degrees(135), options.elevation ?? degrees(35));
  const lighting: SkyLightingOptions = { intensity: strength(options.intensity ?? 3, 'sun intensity') };
  // Same values as skyEnvironmentFloor in ./base.js (checked by test/sun.test.js), copied so this entry stays small.
  if (options.skyAmbient ?? true) lighting.ambient = { day: [0.04, 0.04, 0.04], night: [0.01, 0.015, 0.03] };
  return { sunDirection: [x, y, z], lighting };
}

// Compass bearings in the engine's world: east +X, up +Y, north -Z (right-handed, as `sunPath`, `@margoengine/sky/astro`
// and `@margoengine/biomes` have it). A bearing is degrees clockwise from north seen from above, as a chart and a
// ship's compass give it; this module's azimuth, and the `heading` of ShipRide (`@margoengine/physics/ship-ride`),
// Floater and ShipWakes (`@margoengine/water`) and Water's `windDirection`, is degrees from +Z (south) toward +X
// (east). A bearing given where an azimuth is asked for mirrors the world east to west: a ship's starboard side lands
// where her port side should be (KB-FITZ-HANDED1).
const bearingRadians = (bearing: number): number => {
  if (typeof bearing !== 'number' || !Number.isFinite(bearing))
    throw new RangeError('Invalid compass bearing; give finite degrees clockwise from north.');
  return (bearing * Math.PI) / 180;
};
/**
 * The engine azimuth (degrees from +Z toward +X, 0 to 360: this module's `azimuth` and the ships' `heading`) of a
 * compass bearing (degrees clockwise from north): 180 minus the bearing, turned into 0 to 360.
 * @throws RangeError for a bearing that is not a finite number.
 * @example
 * new Floater({ hull, heading: compassToAzimuth(141) }); // steaming SE by S: heading 39
 */
export function compassToAzimuth(bearing: number): number {
  bearingRadians(bearing);
  return (((180 - bearing) % 360) + 360) % 360;
}
/**
 * The horizontal unit world vector along a compass bearing: [sin b, 0, -cos b], so 0 (north) is -Z and 90 (east) +X.
 * @throws RangeError for a bearing that is not a finite number.
 * @example
 * compassDirection(90); // [1, 0, -6e-17]: east
 */
export function compassDirection(bearing: number): Vec3 {
  const b = bearingRadians(bearing);
  return [Math.sin(b), 0, -Math.cos(b)];
}
/**
 * The right hand of someone facing along a compass bearing (a ship's starboard): the bearing a quarter turn clockwise,
 * {@link compassDirection} of `bearing + 90`, which is forward x up in the right-handed world.
 * @throws RangeError for a bearing that is not a finite number.
 * @example
 * compassRight(0); // [1, 0, 0]: facing north, east is to the right
 */
export function compassRight(bearing: number): Vec3 {
  bearingRadians(bearing);
  return compassDirection(bearing + 90);
}
