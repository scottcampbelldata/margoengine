// Reusable places re-dressed by data (item 11 of docs/vehicle-library.md, ship side): one call, `dressPlace`, turns a
// place (open sea, coast, harbour) and a dress (era, season, weather, time, location) into ONE frozen environment that
// the sky, the water, the weather machine, the ground and every vehicle read. Nothing here draws or simulates: it picks
// numbers from the engine's own models, so two vehicles in one scene cannot disagree about wind, sea or light.
//
// Sources, each read on the page named (checked 2026-12-06; a figure with no source says so where it is used):
// - Beaufort force names, wind limits in knots and the sea state per force: Met Office, "Beaufort wind force scale",
//   https://weather.metoffice.gov.uk/guides/coast-and-sea/beaufort-scale (knots to m/s: multiply by 0.514, as printed
//   there); the same knots limits are on the NWS Alaska page "Beaufort Scale", https://www.weather.gov/ajk/beaufort.
//   The m/s limits to one decimal (0.2, 1.5, 3.3 ... 32.7) are the m/s column of Wikipedia, "Beaufort scale",
//   https://en.wikipedia.org/wiki/Beaufort_scale; its WMO source document could not be read, so no WMO number is
//   claimed. A test pins that the two agree to within the knots rounding (0.35 m/s).
// - Sea state codes 0 to 9 and their wave height bands (0, 0.1, 0.5, 1.25, 2.5, 4, 6, 9, 14 m): the WMO sea state code
//   (code table 3700) as tabulated in Wikipedia, "Douglas sea scale", https://en.wikipedia.org/wiki/Douglas_sea_scale and
//   NOAA NCEI, World Ocean Database code 18 "sea state", https://www.nodc.noaa.gov/OC5/WOD/CODES/s_18_sea_state.html
//   (its code 9 is "phenomenal, over 14 m"). WMO's FAQ (https://community.wmo.int/node/36226) puts a value on a boundary
//   in the lower class (4 m is "rough"), which `seaStateCode` follows.
// - Waves: the sea itself is `@margoengine/water/sea-state` `seaState`, from Hasselmann, K. et al. 1973, "Measurements of
//   wind-wave growth and swell decay during the Joint North Sea Wave Project (JONSWAP)", Deutsche Hydrographische
//   Zeitschrift, Reihe A (8), Nr. 12, 95 pp. (https://epic.awi.de/id/eprint/10163) and Pierson, W. J. and Moskowitz, L.
//   1964, "A proposed spectral form for fully developed wind seas based on the similarity theory of S. A. Kitaigorodskii",
//   J. Geophys. Res. 69(24), 5181-5190, https://doi.org/10.1029/JZ069i024p05181.
// - Sun and moon: `@margoengine/sky/astro`, from Meeus, J. 1998, Astronomical Algorithms, 2nd ed., Willmann-Bell,
//   Richmond VA, ISBN 0-943396-61-1 (some catalogues date this edition 1999).
// - Twilight: civil twilight begins or ends with the sun's centre 6 degrees below the horizon (US National Weather
//   Service, "Twilight Types", https://www.weather.gov/lmk/twilight-types; the US Naval Observatory page "RST defs",
//   https://aa.usno.navy.mil/faq/RST_defs, gives 96 degrees of zenith distance and 90.8333 for sunrise and sunset in
//   its search summary, but its server refused a direct read, so the NWS page is the one read). Sunrise and sunset sit
//   at -0.833 degrees, the sun's semidiameter of about 16 arcminutes plus refraction (Wikipedia, "Sunrise equation",
//   https://en.wikipedia.org/wiki/Sunrise_equation). `dusk` and `dawn` here are the sun at -3 degrees, a choice: after
//   sunset, while the sky still holds colour.
// - Era lamps: see `eraLighting`; each row says which figures are cited and which are typical without a source.
// - Rain or snow: the share of precipitation that falls as snow follows Dai, A. 2008, "Temperature and pressure
//   dependence of the rain-snow phase transition over land and ocean", Geophys. Res. Lett. 35, L12802,
//   https://doi.org/10.1029/2008GL033295: half of it snow at about 1.2 C over land and 1.9 C over ocean, the change
//   spread over about -2 to +4 C (land). The tanh shape and its 1.5 K width are fitted here to that range, not taken
//   from the paper's coefficients, which were not read.
// - Rail places (station, rail-line, town): the wind at the vehicle follows the logarithmic wind profile, u(z) = (u*/k)
//   ln(z/z0) for neutral air, as printed in Wikipedia, "Roughness length", https://en.wikipedia.org/wiki/Roughness_length,
//   with its z0 table (open flat terrain 0.03 m, parkland and bushes 0.5 m, suburb or forest 1 m, city centre 2 m or more,
//   from WMO-No. 8, page I.5-13, read there, 2026-12-06). The Beaufort wind is the 10 m wind over z0 0.03 m; the winds over
//   every surface are taken as equal at 100 m (an authored choice) so a rougher place is slower near the track. The
//   speed-up over an embankment's own slope and the lee of a cutting are NOT modelled: a number for them was searched for
//   (Baker's embankment wind tunnel work is reported to match ESDU speed-up at a 27 degree slope) but no page giving one
//   could be read, so a track's height only changes its height in the log law, with an authored 1 m floor in a cutting.
// - Season: the astronomical season of the latitude's hemisphere, on its solstice or equinox day, unless a day is given.
import { WEATHER_PRESETS, resolveState, type WeatherPresetName, type WeatherState } from '@margoengine/weather';
import { seaState, type SeaState } from '@margoengine/water/sea-state';
import { moonPosition, sunPosition, type MoonPosition } from '@margoengine/sky/astro';
import { degrees } from '@margoengine/sky/sun';

/** The kinds of place this layer dresses (the ship side of the location library). */
export const PLACE_KINDS = ['open-sea', 'coast', 'harbour', 'station', 'rail-line', 'town'] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
/** The kinds on land (the rail side): they have no sea and read the shared wind, ground and light. */
export const LAND_KINDS = ['station', 'rail-line', 'town'] as const;
export const isLandKind = (kind: PlaceKind): boolean => (LAND_KINDS as readonly string[]).includes(kind);
/**
 * Roughness length z0 in metres by terrain, the rows of the WMO terrain table (WMO-No. 8, Guide to Meteorological
 * Instruments and Methods of Observation, p. I.5-13, as printed in Wikipedia "Roughness length",
 * https://en.wikipedia.org/wiki/Roughness_length, read 2026-12-06). The keys are short names of those rows.
 */
export const ROUGHNESS = Object.freeze({
  'open-sea': 0.0002, 'mud-flats': 0.005, 'open-flat': 0.03, 'low-crops': 0.1, 'high-crops': 0.25, parkland: 0.5, suburb: 1, 'city-centre': 2,
} as const);
export type Surface = keyof typeof ROUGHNESS;
/** The reference of every Beaufort wind: 10 m over open flat terrain (z0 0.03 m), the WMO standard exposure. */
const REFERENCE_Z0 = ROUGHNESS['open-flat'];
/** Height at which the winds over every surface are taken as equal, 100 m. An authored choice, not a cited figure. */
const BLENDING_HEIGHT = 100;
/** Authored defaults per land kind, each a WMO row: a rail line crosses open flat country, a station sits among parkland and bushes, a town is regular large obstacles. */
const KIND_SURFACE: Record<string, Surface> = { 'rail-line': 'open-flat', station: 'parkland', town: 'suburb' };
export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
export type Season = (typeof SEASONS)[number];
export const NAMED_TIMES = ['dawn', 'noon', 'dusk', 'midnight'] as const;
export type NamedTime = (typeof NAMED_TIMES)[number];

/** What is built in one era of a place. */
export interface PlaceEra {
  /** The calendar year the era is dressed at: its date for the sun, the moon and the lamps. */
  readonly year: number;
  /** The model slots, buildings or props that exist in this era (names the scene's loader resolves). */
  readonly built: readonly string[];
}
/** A rail line a place holds: top-of-rail `[x, y, z]` points in the place's frame, and the half width of the terrain corridor band under it. */
export interface PlaceRailRoute {
  readonly id: string;
  readonly kind: 'rail';
  readonly centreline: readonly (readonly [number, number, number])[];
  /** Metres either side of the centreline the terrain corridor band keeps flat. Default 6 (4 m formation half width and a 2 m shoulder). */
  readonly halfWidth?: number;
}
/** A sea lane a place holds: `[x, z]` waypoints, the lane's width and the draught of the deepest vessel it is for. */
export interface PlaceSeaRoute {
  readonly id: string;
  readonly kind: 'sea';
  readonly waypoints: readonly (readonly [number, number])[];
  readonly width: number;
  readonly draught: number;
  /** Under-keel clearance as a share of the draught. Default 0.1. */
  readonly underKeel?: number;
}
export type PlaceRoute = PlaceRailRoute | PlaceSeaRoute;
/** The record a passing `certifyPlace` writes: the engine commit and date, the checks that ran and the fingerprint of the place it ran on. */
export interface PlaceCertification {
  readonly result: 'pass';
  readonly engine: string;
  readonly date: string;
  readonly checks: readonly string[];
  readonly fingerprint: string;
}

/** A reusable place: where it is and what each era built. */
export interface Place {
  readonly id: string;
  readonly kind: PlaceKind;
  /** Degrees; the dress's `location` overrides it. */
  readonly location?: { readonly latitude: number; readonly longitude: number };
  /** Metres of open water the wind blows over before it reaches the place, 1 to 1e7. Default 100,000 (open sea 500,000). */
  readonly fetch?: number;
  /** Water depth in metres at the place, for the vehicles that need it (a harbour's depth). */
  readonly depth?: number;
  /** Land kinds: the terrain around the track, a {@link ROUGHNESS} row or a roughness length in metres (0.0001 to 5). Default by kind. */
  readonly surface?: Surface | number;
  /** Land kinds: the track's height above the ground around it, metres: positive on an embankment or viaduct, negative in a cutting (-30 to 100). Default 0. */
  readonly trackHeight?: number;
  /** The rail lines (land kinds) and sea lanes (water kinds) the place holds; searchable, and each is checked at certification. */
  readonly routes?: readonly PlaceRoute[];
  /** How many level-of-detail states the place's models have (1 to 8, default 1); the contact audit covers each at every era. */
  readonly lods?: number;
  /** Written by `certifyPlace`; a library refuses a place without a current one. */
  readonly certification?: PlaceCertification;
  readonly eras: Readonly<Record<string, PlaceEra>>;
}

/** How windy: a Beaufort force 0 to 12, a weather preset, or both (the force sets the wind, the preset the sky). */
export type WeatherInput = number | WeatherPresetName | { readonly beaufort?: number; readonly preset?: WeatherPresetName };
/** A time of day: a name, or the local mean solar hour (0 to 24) with an optional day of the year, year or whole date. */
export type TimeInput =
  | NamedTime
  | { readonly hour: number; readonly dayOfYear?: number; readonly year?: number }
  | { readonly date: Date };

/** The data that re-dresses a place. */
export interface PlaceDress {
  readonly era: string;
  readonly season: Season;
  readonly weather: WeatherInput;
  readonly time: TimeInput;
  readonly location?: { readonly latitude: number; readonly longitude: number };
  /** Direction the wind blows toward, radians (0 is +Z, pi/2 is +X, as `WeatherState.windDirection`). Default pi/2. */
  readonly windDirection?: number;
  /** Land kinds: metres above the track at which the wind is read (the vehicle's side, roof or pantograph). Default 4, 0 to 40. */
  readonly windHeight?: number;
}

/**
 * Beaufort rows. `knots` (Met Office), `min` and `max` (m/s, Wikipedia's table), the sea state codes the Met Office gives
 * for the force (`seaState`: one code, or the range it spans) and its sea term. Force 9 is the official "strong gale"
 * (the Met Office itself says "severe gale"); force 12 has no upper limit (`max` 40 is this module's cap).
 */
export const BEAUFORT = Object.freeze(
  [
    [0, 'calm', [0, 1], 0, 0.2, [0, 0], 'calm (glassy)'],
    [1, 'light air', [1, 3], 0.3, 1.5, [1, 1], 'calm (rippled)'],
    [2, 'light breeze', [4, 6], 1.6, 3.3, [2, 2], 'smooth (wavelets)'],
    [3, 'gentle breeze', [7, 10], 3.4, 5.4, [3, 3], 'slight'],
    [4, 'moderate breeze', [11, 16], 5.5, 7.9, [3, 4], 'slight to moderate'],
    [5, 'fresh breeze', [17, 21], 8.0, 10.7, [4, 4], 'moderate'],
    [6, 'strong breeze', [22, 27], 10.8, 13.8, [5, 5], 'rough'],
    [7, 'near gale', [28, 33], 13.9, 17.1, [5, 6], 'rough to very rough'],
    [8, 'gale', [34, 40], 17.2, 20.7, [6, 7], 'very rough to high'],
    [9, 'strong gale', [41, 47], 20.8, 24.4, [7, 7], 'high'],
    [10, 'storm', [48, 55], 24.5, 28.4, [8, 8], 'very high'],
    [11, 'violent storm', [56, 63], 28.5, 32.6, [8, 8], 'very high'],
    [12, 'hurricane', [64, Infinity], 32.7, 40, [9, 9], 'phenomenal'],
  ].map(([force, name, knots, min, max, seaState, sea]) =>
    Object.freeze({
      force: force as number, name: name as string, knots: Object.freeze(knots as [number, number]),
      min: min as number, max: max as number, seaState: Object.freeze(seaState as [number, number]), sea: sea as string,
    }),
  ),
);

/** WMO sea state code (table 3700) by upper bound of the significant wave height in metres; a boundary value falls in the lower class. */
const SEA_CODES = Object.freeze([
  [0, 0, 'calm (glassy)'], [0.1, 1, 'calm (rippled)'], [0.5, 2, 'smooth (wavelets)'], [1.25, 3, 'slight'], [2.5, 4, 'moderate'],
  [4, 5, 'rough'], [6, 6, 'very rough'], [9, 7, 'high'], [14, 8, 'very high'], [Infinity, 9, 'phenomenal'],
] as const);
/** The WMO sea state code (0 to 9) and its name for a significant wave height in metres. */
export function seaStateCode(significantHeight: number): { code: number; name: string } {
  if (!Number.isFinite(significantHeight) || significantHeight < 0)
    throw new RangeError(`significantHeight must be a finite number of metres, 0 or more; got ${String(significantHeight)}`);
  const row = significantHeight === 0 ? SEA_CODES[0] : SEA_CODES.find(([limit], i) => i > 0 && significantHeight <= limit)!;
  return { code: row[1], name: row[2] };
}

/** Which lamps lit a harbour in `year`. `cited` lists the facts a source backs; everything else is typical, with no source read. */
export interface EraLighting {
  readonly kind: 'oil' | 'gas' | 'incandescent' | 'low-pressure-sodium' | 'high-pressure-sodium' | 'led';
  /** Kelvin; for the sodium lamps a perceived warmth, since a near-monochromatic lamp has no colour temperature. */
  readonly colourTemperature: number;
  readonly cited: readonly string[];
  readonly typical: readonly string[];
}
/**
 * The lamp kind and a colour temperature for a year (1700 to 2100). The year bands are:
 * - oil before 1830: a typical date, no source read. 1900 K is cited: a paraffin or kerosene flame is about 1900 K
 *   (Korzhneva, "Color temperature and correlated color temperature", Tomsk Polytechnic University,
 *   https://portal.tpu.ru/SHARED/k/KORZHNEVA/educational%20work/Tab4/Lesson%205/Color%20temperature%20and%20correlated%20color%20temperature.pdf;
 *   Wikipedia, "Color temperature", lists a candle flame at about 1850 K);
 * - gas 1830 to 1879: a typical date. The mantle (Welsbach's first patent 1887, thorium mix 1889 to 1892, Wikipedia,
 *   "Gas mantle") has no colour temperature in any source read, and is not a black body, so 2500 K is typical;
 * - incandescent from 1880: Edison's lamp of 1880 (a timeline of lighting technology; patents 1879). 2700 K is the low
 *   end of the 2700 to 3300 K range given for incandescent lamps (Wikipedia, "Color temperature");
 * - low-pressure sodium from 1930: sodium lamps were in use in the 1930s on tunnels, bridges and express highways
 *   (Wikipedia, "History of street lighting in the United States"; the lamp was made practical about 1920, "Sodium-vapor
 *   lamp"). 1800 K is typical: a near-monochromatic 589 nm lamp has no colour temperature;
 * - high-pressure sodium from 1965: the first commercial lamps (Wikipedia, "Sodium-vapor lamp"). The page gives about
 *   2500 K only for the white variant of 1986; 2100 K is typical for the standard lamp;
 * - LED from 2010: a typical date and 4000 K, no source read.
 */
export function eraLighting(year: number): EraLighting {
  if (!Number.isFinite(year) || year < 1700 || year > 2100) throw new RangeError(`year must be 1700 to 2100; got ${String(year)}`);
  const row = (kind: EraLighting['kind'], colourTemperature: number, cited: string[], typical: string[]): EraLighting =>
    Object.freeze({ kind, colourTemperature, cited: Object.freeze(cited), typical: Object.freeze(typical) });
  return year < 1830 ? row('oil', 1900, ['colourTemperature'], ['years'])
    : year < 1880 ? row('gas', 2500, ['mantle patents 1887 to 1892'], ['years', 'colourTemperature'])
    : year < 1930 ? row('incandescent', 2700, ['years (Edison 1880)', 'colourTemperature (2700 to 3300 K range)'], [])
    : year < 1965 ? row('low-pressure-sodium', 1800, ['years (1930s street use)'], ['colourTemperature'])
    : year < 2010 ? row('high-pressure-sodium', 2100, ['years (first commercial lamps 1965)'], ['colourTemperature'])
    : row('led', 4000, [], ['years', 'colourTemperature']);
}

/** Everything one dressed place says, frozen. Every vehicle, the sky, the water and the ground read this one value. */
export interface DressedPlace {
  readonly place: string;
  readonly kind: PlaceKind;
  readonly era: { readonly name: string; readonly year: number; readonly built: readonly string[]; readonly lighting: EraLighting };
  readonly season: Season;
  readonly location: { readonly latitude: number; readonly longitude: number };
  /** The instant: the era's year, the day and the hour, as UTC. */
  readonly date: Date;
  readonly sun: { readonly azimuth: number; readonly elevation: number; readonly direction: readonly [number, number, number] };
  readonly moon: { readonly azimuth: number; readonly elevation: number; readonly direction: readonly [number, number, number]; readonly illumination: number };
  /** `day`, `twilight` (sun between -6 and 0 degrees) or `night` (below -6). */
  readonly dayPart: 'day' | 'twilight' | 'night';
  /** The Beaufort row the wind is in and the wind at 10 m the whole scene reads. */
  readonly beaufort: (typeof BEAUFORT)[number];
  readonly wind: { readonly speed: number; readonly gust: number; readonly direction: number };
  /** For `new WeatherMachine(dressed.weather)`. */
  readonly weather: Readonly<WeatherState>;
  readonly weatherPreset: WeatherPresetName;
  /** The wave field for `Water`'s `waves` (`sea.waves`) and the heights vehicles' seakeeping reads. */
  readonly sea: SeaState | null;
  readonly seaStateCode: { readonly code: number; readonly name: string } | null;
  readonly depth: number | null;
  /**
   * Land kinds (`null` for water places): the wind where the vehicle runs. The Beaufort wind is the 10 m wind over open
   * flat terrain; over this place's roughness z0, with the winds equal at 100 m, the wind at `height` m above the
   * surrounding ground (the track's height plus `windHeight`, default 4 m) is the log-law ratio of the two profiles.
   * A first-order model: no speed-up over the embankment's own slope, no lee recirculation in a cutting.
   */
  readonly land: {
    readonly roughness: number;
    readonly trackHeight: number;
    readonly height: number;
    readonly wind: { readonly speed: number; readonly gust: number };
  } | null;
  /**
   * The ground, as the values `BiomeSeasons.set` and `WetGround.setLook` take (see {@link applyGround}): wetness and snow
   * 0 to 1, the air temperature, and the share of the precipitation that falls as snow.
   */
  readonly ground: {
    readonly wetness: number;
    readonly snow: number;
    readonly temperature: number;
    readonly snowfall: number;
    /** `{ dayOfYear, weather: { snowfall, rain } }` for `BiomeSeasons.set`. */
    readonly seasons: { readonly dayOfYear: number; readonly weather: { readonly snowfall: number; readonly rain: number } };
    /** `{ darkening, gloss, dryTime }` for `WetGround.setLook`. */
    readonly wetLook: { readonly darkening: number; readonly gloss: number; readonly dryTime: number };
  };
  /** Metres of visibility the weather leaves (Koschmieder 1924 with the weather's extinction, see `visibilityFor`). */
  readonly visibility: number;
}

const SEASON_DAY: Record<Season, number> = { spring: 80, summer: 172, autumn: 266, winter: 355 };
const OPPOSITE: Record<Season, Season> = { spring: 'autumn', summer: 'winter', autumn: 'spring', winter: 'summer' };
const MS_DAY = 86400000;

const finite = (value: unknown, name: string, min: number, max: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new RangeError(`${name} must be a finite number from ${min} to ${max}; got ${String(value)}`);
  return value;
};
const member = <T extends string>(list: readonly T[], value: unknown, name: string): T => {
  if (!list.includes(value as T)) throw new RangeError(`unknown ${name} ${JSON.stringify(value)}; use one of ${list.join(', ')}`);
  return value as T;
};

/** The Beaufort row for a force, and the wind in the middle of its band (force 12: 35 m/s). */
export function beaufortWind(force: number): { row: (typeof BEAUFORT)[number]; speed: number } {
  if (!Number.isInteger(force) || force < 0 || force > 12) throw new RangeError(`Beaufort force must be an integer 0 to 12; got ${String(force)}`);
  const row = BEAUFORT[force]!;
  return { row, speed: force === 12 ? 35 : Math.round(((row.min + row.max) / 2) * 10) / 10 };
}
/** The Beaufort force a wind speed at 10 m falls in. */
export function beaufortOf(speed: number): number {
  finite(speed, 'speed', 0, 100);
  const row = [...BEAUFORT].reverse().find((r) => speed >= r.min);
  return row ? row.force : 0;
}

/** The sky and the air the force implies when the dress names no preset: calm and clear up to a gale and a storm sky beyond. */
function presetFor(force: number, season: Season): WeatherPresetName {
  if (force >= 10) return 'thunderstorm';
  if (force >= 8) return 'storm';
  if (force >= 6) return 'overcast';
  if (force >= 4) return 'partlyCloudy';
  return season === 'winter' && force >= 2 ? 'partlyCloudy' : 'clear';
}

/** Koschmieder's visibility 3.912 / extinction, with an extinction from the weather's fog, rain, snow and spray. */
export function visibilityFor(w: Readonly<WeatherState>): number {
  const extinction = 0.0002 + 0.02 * w.fog + 0.004 * w.rain + 0.006 * w.snow + 0.003 * w.spray + 0.01 * w.hail;
  return Math.min(50000, Math.round(3.912 / extinction));
}

const solarSun = (date: Date, lat: number, lon: number) => sunPosition(date, { latitude: degrees(lat), longitude: degrees(lon) });

function instant(time: TimeInput, era: PlaceEra, season: Season, lat: number, lon: number): Date {
  if (typeof time === 'object' && time !== null && 'date' in time) {
    if (!(time.date instanceof Date) || Number.isNaN(+time.date)) throw new TypeError('time.date must be a valid Date');
    return time.date;
  }
  const doyOf = (t: { dayOfYear?: number }) =>
    t.dayOfYear === undefined ? SEASON_DAY[lat < 0 ? OPPOSITE[season] : season] : finite(t.dayOfYear, 'time.dayOfYear', 1, 366);
  const year = typeof time === 'object' && time !== null && 'year' in time && time.year !== undefined ? finite(time.year, 'time.year', 1700, 2100) : era.year;
  const dayStart = (doy: number) => Date.UTC(year, 0, 1) + (Math.round(doy) - 1) * MS_DAY;
  // Local mean solar hour to UTC: the longitude's 15 degrees an hour.
  const at = (doy: number, hour: number) => new Date(dayStart(doy) + (hour - lon / 15) * 3600000);
  if (typeof time === 'string') {
    const name = member(NAMED_TIMES, time, 'time');
    const doy = doyOf({});
    if (name === 'noon') return at(doy, 12);
    if (name === 'midnight') return at(doy, 24);
    // Scan the solar day by the minute for the sun crossing -3 degrees going down (dusk, after noon) or up (dawn).
    const down = name === 'dusk';
    let previous = solarSun(at(doy, down ? 12 : 0), lat, lon).elevation.degrees;
    for (let m = 1; m <= 720; m++) {
      const hour = (down ? 12 : 0) + m / 60, e = solarSun(at(doy, hour), lat, lon).elevation.degrees;
      if (down ? previous > -3 && e <= -3 : previous < -3 && e >= -3) return at(doy, hour);
      previous = e;
    }
    throw new RangeError(`the sun does not cross -3 degrees at ${name} for latitude ${lat} on day ${doy} (polar day or night); give an hour`);
  }
  if (typeof time !== 'object' || time === null || !('hour' in time)) throw new TypeError(`time must be ${NAMED_TIMES.join(', ')}, { hour }, or { date }`);
  return at(doyOf(time), finite(time.hour, 'time.hour', 0, 24));
}

/**
 * Re-dresses `place` for `dress`: era (what is built, the lamps), season, weather (a Beaufort force and/or a preset), time
 * of day and location, as one frozen {@link DressedPlace}. The wind of the force sets the weather state's wind, the sea
 * the same wind raises over the place's fetch, the ground's wetness and snow, the visibility, and the sun and moon at the
 * era's date. Pass the result to every consumer (`new WeatherMachine(dressed.weather)`, `Water` with `dressed.sea.waves`,
 * `setSun` with `dressed.sun`, a vehicle's seakeeping with `dressed.sea` and `dressed.wind`) so they read one state.
 * @throws RangeError for an era the place does not have, an unknown season, time name, force or preset, a value out of range, a
 * place with no location, or a dusk or dawn the latitude does not have.
 * @example
 * const harbour = { id: 'quay', kind: 'harbour', location: { latitude: 47.3, longitude: -4.5 }, fetch: 30000, eras: { 1910: { year: 1910, built: ['quay', 'gaslamps'] } } };
 * const dressed = dressPlace(harbour, { era: '1910', season: 'autumn', weather: 8, time: 'dusk' });
 * console.log(dressed.beaufort.name, dressed.seaStateCode.code, dressed.dayPart); // gale 4 twilight (a 30 km fetch caps the sea)
 */
export function dressPlace(place: Place, dress: PlaceDress): DressedPlace {
  if (typeof place !== 'object' || place === null || typeof place.id !== 'string' || !place.id) throw new TypeError('place needs an id');
  member(PLACE_KINDS, place.kind, 'place kind');
  if (!place.eras || !Object.keys(place.eras).length) throw new RangeError(`place ${place.id} has no eras`);
  const era = place.eras[dress.era];
  if (!era || !Object.hasOwn(place.eras, dress.era))
    throw new RangeError(`place ${place.id} has no era ${JSON.stringify(dress.era)}; use one of ${Object.keys(place.eras).join(', ')}`);
  finite(era.year, `era ${dress.era} year`, 1700, 2100);
  const season = member(SEASONS, dress.season, 'season');
  const where = dress.location ?? place.location;
  if (!where) throw new RangeError(`place ${place.id} has no location; give dress.location { latitude, longitude }`);
  const lat = finite(where.latitude, 'latitude', -90, 90), lon = finite(where.longitude, 'longitude', -180, 180);
  const land = isLandKind(place.kind);
  if (land && (place.fetch !== undefined || place.depth !== undefined)) throw new RangeError(`place ${place.id} is on land (${place.kind}); it has no fetch or depth`);
  if (!land && (place.surface !== undefined || place.trackHeight !== undefined)) throw new RangeError(`place ${place.id} is on water (${place.kind}); surface and trackHeight are for land kinds`);
  const fetch = land ? 0 : finite(place.fetch ?? (place.kind === 'open-sea' ? 500000 : 100000), 'place.fetch', 1, 1e7);
  const depth = place.depth === undefined ? null : finite(place.depth, 'place.depth', 0, 12000);
  const windDirection = finite(dress.windDirection ?? Math.PI / 2, 'windDirection', -Math.PI * 4, Math.PI * 4);

  const w = dress.weather;
  const force = typeof w === 'number' ? w : typeof w === 'object' && w !== null ? w.beaufort : undefined;
  const named = typeof w === 'string' ? w : typeof w === 'object' && w !== null ? w.preset : undefined;
  if (w === undefined || w === null || (force === undefined && named === undefined)) throw new TypeError('weather needs a Beaufort force, a preset or both');
  if (named !== undefined && !Object.hasOwn(WEATHER_PRESETS, named))
    throw new RangeError(`unknown weather preset ${JSON.stringify(named)}; use one of ${Object.keys(WEATHER_PRESETS).join(', ')}`);
  const baseState = resolveState(named ?? presetFor(force!, season));
  const beaufort = force === undefined ? beaufortWind(beaufortOf(baseState.wind)) : beaufortWind(force);
  const speed = force === undefined ? baseState.wind : beaufort.speed;
  const gust = Math.min(1, Math.max(baseState.gust, 0.15 + beaufort.row.force / 16));
  const spray = Math.min(1, Math.max(baseState.spray, (beaufort.row.force - 5) / 6));
  const weather: WeatherState = { ...baseState, wind: speed, gust, windDirection, spray: Math.max(0, spray) };
  const preset = named ?? presetFor(force!, season);

  const date = instant(dress.time, era, season, lat, lon);
  const observer = { latitude: degrees(lat), longitude: degrees(lon) };
  const sun = sunPosition(date, observer), moon: MoonPosition = moonPosition(date, observer);
  const elevation = sun.elevation.degrees;
  const sea = land ? null : seaState(speed, { fetch, direction: [Math.sin(windDirection), Math.cos(windDirection)] });
  const landWind = land ? landWindAt(place, speed, gust, dress.windHeight) : null;
  const wetness = Math.min(1, Math.max(0, weather.rain * 1.1, weather.hail * 0.8, weather.snow * 0.3));
  const snowfall = snowShare(weather.temperature, place.kind === 'open-sea' ? 'ocean' : 'land');
  const dayOfYear = Math.min(365, Math.max(1, Math.floor((+date - Date.UTC(date.getUTCFullYear(), 0, 1)) / MS_DAY) + 1));
  const ground = {
    wetness,
    snow: Math.min(1, weather.snow + (weather.temperature <= 0 && season === 'winter' ? 0.15 : 0)),
    temperature: weather.temperature,
    snowfall,
    seasons: Object.freeze({ dayOfYear, weather: Object.freeze({ snowfall, rain: wetness }) }),
    // Authored defaults, not meteorology: wet ground darkens and glosses with the wetness (WetGround's own defaults are
    // 0.55 and 0.5 at full wet), and dries over about half an hour in warm dry air to most of a day in cold saturated air.
    wetLook: Object.freeze({
      darkening: Math.min(1, 0.55 * wetness + 0.05),
      gloss: Math.min(1, 0.5 * wetness + 0.1),
      dryTime: Math.round(Math.min(604800, 1800 + 84600 * weather.humidity ** 2 * (1 - Math.min(1, Math.max(0, weather.temperature / 30))))),
    }),
  };
  const body = (b: { azimuth: { degrees: number }; elevation: { degrees: number }; direction: readonly [number, number, number] }) => ({
    azimuth: b.azimuth.degrees, elevation: b.elevation.degrees, direction: Object.freeze([...b.direction]) as readonly [number, number, number],
  });
  return Object.freeze({
    place: place.id, kind: place.kind,
    era: Object.freeze({ name: dress.era, year: era.year, built: Object.freeze([...era.built]), lighting: eraLighting(era.year) }),
    season, location: Object.freeze({ latitude: lat, longitude: lon }), date,
    sun: Object.freeze(body(sun)),
    moon: Object.freeze({ ...body(moon), illumination: moon.illumination }),
    dayPart: elevation > 0 ? 'day' : elevation > -6 ? 'twilight' : 'night',
    beaufort: beaufort.row, wind: Object.freeze({ speed, gust, direction: windDirection }),
    weather: Object.freeze(weather), weatherPreset: preset,
    sea: sea && Object.freeze(sea), seaStateCode: sea && Object.freeze(seaStateCode(sea.significantHeight)), land: landWind,
    depth, ground: Object.freeze(ground), visibility: visibilityFor(weather),
  });
}

/** The roughness length in metres of a land place: its `surface` (a row name or a length), else its kind's default. @throws RangeError for an unknown row or an out-of-range length. */
export function roughnessOf(place: Pick<Place, 'kind' | 'surface'>): number {
  const surface = place.surface ?? KIND_SURFACE[place.kind];
  if (surface === undefined) throw new RangeError(`a ${place.kind} place has no roughness; roughness is for station, rail-line and town`);
  if (typeof surface === 'string') {
    if (!Object.hasOwn(ROUGHNESS, surface)) throw new RangeError(`unknown surface ${JSON.stringify(surface)}; use one of ${Object.keys(ROUGHNESS).join(', ')} or a roughness length in metres`);
    return ROUGHNESS[surface];
  }
  return finite(surface, 'place.surface', 1e-4, 5);
}

/** The wind a vehicle on a land place feels; see {@link DressedPlace.land}. */
function landWindAt(place: Place, speed: number, gust: number, windHeight: number | undefined): NonNullable<DressedPlace['land']> {
  const z0 = roughnessOf(place);
  const trackHeight = finite(place.trackHeight ?? 0, 'place.trackHeight', -30, 100);
  const above = finite(windHeight ?? 4, 'windHeight', 0, 40);
  // Never below 1 m or 1.5 z0 (an authored floor): the log law is not defined at or under the roughness length, and a deep
  // cutting is not modelled as dead calm, which nothing here proves.
  const height = Math.max(trackHeight + above, 1.5 * z0, 1);
  const ratio = (Math.log(BLENDING_HEIGHT / REFERENCE_Z0) / Math.log(10 / REFERENCE_Z0)) * (Math.log(height / z0) / Math.log(BLENDING_HEIGHT / z0));
  return Object.freeze({ roughness: z0, trackHeight, height, wind: Object.freeze({ speed: speed * ratio, gust: gust }) });
}

/**
 * The share of precipitation that falls as snow at `temperature` (Celsius): `0.5 (1 - tanh((T - T50) / 1.5))`, with the
 * half-way temperature `T50` 1.2 C over land and 1.9 C over ocean (Dai 2008, see the header). The 1.5 K width is fitted
 * to the paper's transition range, not its coefficients.
 */
export function snowShare(temperature: number, over: 'land' | 'ocean' = 'land'): number {
  finite(temperature, 'temperature', -80, 60);
  member(['land', 'ocean'] as const, over, 'surface');
  return 0.5 * (1 - Math.tanh((temperature - (over === 'ocean' ? 1.9 : 1.2)) / 1.5));
}

/** What {@link applyGround} drives: a `BiomeSeasons` (`@margoengine/biomes/seasons`) and a `WetGround` (`@margoengine/terrain/wet-ground`). */
export interface GroundTargets {
  readonly seasons?: { set(options: { dayOfYear?: number; weather?: { snowfall?: number; rain?: number } }): void };
  readonly wetGround?: { setLook(look: { darkening?: number; gloss?: number; dryTime?: number }): void };
}

/**
 * Drives the ground with a dressed place: `seasons.set({ dayOfYear, weather: { snowfall, rain } })` so the biomes' green-up,
 * senescence, snow and wetness follow the place's date and weather, and `wetGround.setLook({ darkening, gloss, dryTime })`
 * so wet terrain darkens and dries as the weather says. Call it again after dressing the place differently.
 * @throws TypeError when neither target is given or a target lacks its method.
 * @example
 * applyGround(dressed, { seasons: BiomeSeasons.attach(world, { dayOfYear: 1 }), wetGround });
 */
export function applyGround(dressed: DressedPlace, targets: GroundTargets): void {
  if (typeof targets !== 'object' || targets === null || (!targets.seasons && !targets.wetGround))
    throw new TypeError('applyGround needs { seasons } (a BiomeSeasons), { wetGround } (a WetGround) or both');
  if (targets.seasons && typeof targets.seasons.set !== 'function') throw new TypeError('applyGround seasons needs a set method (a BiomeSeasons)');
  if (targets.wetGround && typeof targets.wetGround.setLook !== 'function') throw new TypeError('applyGround wetGround needs a setLook method (a WetGround)');
  targets.seasons?.set({ dayOfYear: dressed.ground.seasons.dayOfYear, weather: { ...dressed.ground.seasons.weather } });
  targets.wetGround?.setLook({ ...dressed.ground.wetLook });
}
