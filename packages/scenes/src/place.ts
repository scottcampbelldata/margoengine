// Reusable places re-dressed by data (item 11 of docs/vehicle-library.md, ship side): one call, `dressPlace`, turns a
// place (open sea, coast, harbour) and a dress (era, season, weather, time, location) into ONE frozen environment that
// the sky, the water, the weather machine, the ground and every vehicle read. Nothing here draws or simulates: it picks
// numbers from the engine's own models, so two vehicles in one scene cannot disagree about wind, sea or light.
//
// Sources (the numbers are quoted where they are used):
// - Wind and sea: the Beaufort scale as the WMO tabulates it (WMO-No. 306, Manual on Codes, code 1100; Met Office
//   "Beaufort scale"): force 0 to 12 with the wind band at 10 m; the sea state of WMO code 3700 (the Douglas scale) from
//   the significant wave height. The sea itself is `@margoengine/water/sea-state` `seaState`, whose Hs and peak period
//   follow the fetch-limited growth of Hasselmann et al. 1973 (JONSWAP) and the fully developed limit of Pierson and
//   Moskowitz 1964.
// - Sun and moon: `@margoengine/sky/astro` (Meeus 1998, Astronomical Algorithms, 2nd ed.), for the era's own date.
// - Twilight: civil twilight ends with the sun 6 degrees below the horizon (US Naval Observatory, Definitions of
//   Twilight; the sunset itself at -0.833 degrees, refraction and the disc's radius). `dusk` and `dawn` here are the sun
//   at -3 degrees: after sunset, while the sky still holds colour.
// - Era lighting: what lit a harbour at night changed with the year (oil lamps; gas, with the Welsbach mantle of 1885;
//   incandescent electric light, Edison 1879 and harbour installations from the 1890s; low-pressure sodium from the 1930s;
//   high-pressure sodium from the 1960s; LED from the 2010s). The colour temperatures are typical values from the IES
//   Lighting Handbook's lamp tables and are marked `typical`, not measured for a given harbour.
// - Season: the astronomical season of the latitude's hemisphere, on its solstice or equinox day, unless a day is given.
import { WEATHER_PRESETS, resolveState, type WeatherPresetName, type WeatherState } from '@margoengine/weather';
import { seaState, type SeaState } from '@margoengine/water/sea-state';
import { moonPosition, sunPosition, type MoonPosition } from '@margoengine/sky/astro';
import { degrees } from '@margoengine/sky/sun';

/** The kinds of place this layer dresses (the ship side of the location library). */
export const PLACE_KINDS = ['open-sea', 'coast', 'harbour'] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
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
}

/** WMO Beaufort rows: force, wind band at 10 m in m/s, the name and the sea the WMO describes. */
export const BEAUFORT = Object.freeze(
  [
    [0, 0, 0.2, 'calm', 'sea like a mirror'],
    [1, 0.3, 1.5, 'light air', 'ripples without crests'],
    [2, 1.6, 3.3, 'light breeze', 'small wavelets, crests do not break'],
    [3, 3.4, 5.4, 'gentle breeze', 'large wavelets, crests begin to break, a few white horses'],
    [4, 5.5, 7.9, 'moderate breeze', 'small waves, fairly frequent white horses'],
    [5, 8.0, 10.7, 'fresh breeze', 'moderate waves, many white horses, some spray'],
    [6, 10.8, 13.8, 'strong breeze', 'large waves, extensive white foam crests, some spray'],
    [7, 13.9, 17.1, 'near gale', 'sea heaps up, white foam blown in streaks'],
    [8, 17.2, 20.7, 'gale', 'moderately high waves, well-marked streaks of foam, spindrift'],
    [9, 20.8, 24.4, 'strong gale', 'high waves, dense foam streaks, rolling sea, visibility affected by spray'],
    [10, 24.5, 28.4, 'storm', 'very high waves with long overhanging crests, the sea white, visibility reduced'],
    [11, 28.5, 32.6, 'violent storm', 'exceptionally high waves, the sea covered in foam, visibility much reduced'],
    [12, 32.7, 40, 'hurricane force', 'air filled with foam and spray, sea completely white, visibility very seriously affected'],
  ].map(([force, min, max, name, sea]) =>
    Object.freeze({ force: force as number, min: min as number, max: max as number, name: name as string, sea: sea as string }),
  ),
);

/** WMO sea state code 3700 (the Douglas scale) by upper bound of the significant wave height in metres. */
const SEA_CODES = Object.freeze([
  [0, 0, 'calm (glassy)'], [0.1, 1, 'calm (rippled)'], [0.5, 2, 'smooth'], [1.25, 3, 'slight'], [2.5, 4, 'moderate'],
  [4, 5, 'rough'], [6, 6, 'very rough'], [9, 7, 'high'], [14, 8, 'very high'], [Infinity, 9, 'phenomenal'],
] as const);
/** The WMO sea state code (0 to 9) and its name for a significant wave height in metres. */
export function seaStateCode(significantHeight: number): { code: number; name: string } {
  if (!Number.isFinite(significantHeight) || significantHeight < 0)
    throw new RangeError(`significantHeight must be a finite number of metres, 0 or more; got ${String(significantHeight)}`);
  const row = significantHeight === 0 ? SEA_CODES[0] : SEA_CODES.find(([limit], i) => i > 0 && significantHeight <= limit)!;
  return { code: row[1], name: row[2] };
}

/** Which lamps lit the place in `year`, with a typical colour temperature in kelvin (see the header's sources). */
export function eraLighting(year: number): { kind: 'oil' | 'gas' | 'incandescent' | 'low-pressure-sodium' | 'high-pressure-sodium' | 'led'; colourTemperature: number; typical: true } {
  if (!Number.isFinite(year) || year < 1700 || year > 2100) throw new RangeError(`year must be 1700 to 2100; got ${String(year)}`);
  const [kind, colourTemperature] =
    year < 1830 ? (['oil', 1900] as const)
    : year < 1890 ? (['gas', 2500] as const)
    : year < 1932 ? (['incandescent', 2700] as const)
    : year < 1965 ? (['low-pressure-sodium', 1800] as const)
    : year < 2010 ? (['high-pressure-sodium', 2100] as const)
    : (['led', 4000] as const);
  return { kind, colourTemperature, typical: true };
}

/** Everything one dressed place says, frozen. Every vehicle, the sky, the water and the ground read this one value. */
export interface DressedPlace {
  readonly place: string;
  readonly kind: PlaceKind;
  readonly era: { readonly name: string; readonly year: number; readonly built: readonly string[]; readonly lighting: ReturnType<typeof eraLighting> };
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
  readonly sea: SeaState;
  readonly seaStateCode: { readonly code: number; readonly name: string };
  readonly depth: number | null;
  /** Targets for `WetGround` and snow cover: wetness and snow, 0 to 1, and the air temperature. */
  readonly ground: { readonly wetness: number; readonly snow: number; readonly temperature: number };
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
  const fetch = finite(place.fetch ?? (place.kind === 'open-sea' ? 500000 : 100000), 'place.fetch', 1, 1e7);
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
  const sea = seaState(speed, { fetch, direction: [Math.sin(windDirection), Math.cos(windDirection)] });
  const ground = {
    wetness: Math.min(1, Math.max(0, weather.rain * 1.1, weather.hail * 0.8, weather.snow * 0.3)),
    snow: Math.min(1, weather.snow + (weather.temperature <= 0 && season === 'winter' ? 0.15 : 0)),
    temperature: weather.temperature,
  };
  const body = (b: { azimuth: { degrees: number }; elevation: { degrees: number }; direction: readonly [number, number, number] }) => ({
    azimuth: b.azimuth.degrees, elevation: b.elevation.degrees, direction: Object.freeze([...b.direction]) as readonly [number, number, number],
  });
  return Object.freeze({
    place: place.id, kind: place.kind,
    era: Object.freeze({ name: dress.era, year: era.year, built: Object.freeze([...era.built]), lighting: Object.freeze(eraLighting(era.year)) }),
    season, location: Object.freeze({ latitude: lat, longitude: lon }), date,
    sun: Object.freeze(body(sun)),
    moon: Object.freeze({ ...body(moon), illumination: moon.illumination }),
    dayPart: elevation > 0 ? 'day' : elevation > -6 ? 'twilight' : 'night',
    beaufort: beaufort.row, wind: Object.freeze({ speed, gust, direction: windDirection }),
    weather: Object.freeze(weather), weatherPreset: preset,
    sea: Object.freeze(sea), seaStateCode: Object.freeze(seaStateCode(sea.significantHeight)),
    depth, ground: Object.freeze(ground), visibility: visibilityFor(weather),
  });
}
