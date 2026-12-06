// OpenStreetMap `maxspeed` values read as metres a second. The syntax and the implicit country codes follow the
// OpenStreetMap wiki, "Key:maxspeed" (revision 3108313, edited 24 October 2026,
// https://wiki.openstreetmap.org/wiki/Key:maxspeed): a bare number is km/h; "mph" and "knots" follow the number after a
// space; "none" means no fixed limit; "walk" means walking pace with no number; a code "CC:type" (also given in
// `maxspeed:type` or `source:maxspeed`) names the country's statutory limit for that type of road, the general (car)
// values of the wiki's table being taken here. "signals" and "variable" are listed there as tagging mistakes (the
// variable limit belongs in `maxspeed:variable`); they and "walk" are read as unknown, with a warning, never guessed.
// `maxspeed:forward` and `maxspeed:backward` give the limit along and against the way's direction. The national figures
// are the wiki's; the British ones are also the Highway Code's rule 124 table (Department for Transport, The Highway
// Code, "Speed limits", https://www.gov.uk/guidance/the-highway-code/general-rules-techniques-and-advice-for-all-drivers-and-riders-103-to-158).

/** 1 mile an hour and 1 knot in metres a second (exact by definition: 1609.344 m and 1852 m an hour). */
export const MPH = 1609.344 / 3600;
export const KNOT = 1852 / 3600;
const KMH = 1 / 3.6;
const mph = (value: number) => [value, 'mph'] as const;

/**
 * Statutory limits by implicit code (OSM wiki Key:maxspeed, its table of implicit values; general car values), km/h
 * unless the entry is `[value, 'mph']`. A code missing here reads as unknown.
 */
export const IMPLICIT_MAXSPEEDS: Readonly<Record<string, number | readonly [number, 'mph']>> = Object.freeze({
  'AT:urban': 50,
  'AT:rural': 100,
  'AT:trunk': 100,
  'AT:motorway': 130,
  'AT:bicycle_road': 30,
  'BE-VLG:urban': 50,
  'BE-VLG:rural': 70,
  'BE-WAL:urban': 50,
  'BE-WAL:rural': 90,
  'BE-BRU:urban': 30,
  'BE-BRU:rural': 70,
  'BE:living_street': 20,
  'BE:cyclestreet': 30,
  'BE:trunk': 120,
  'BE:motorway': 120,
  'CH:urban': 50,
  'CH:rural': 80,
  'CH:trunk': 100,
  'CH:motorway': 120,
  'CZ:urban': 50,
  'CZ:rural': 90,
  'CZ:pedestrian_zone': 20,
  'CZ:living_street': 20,
  'CZ:urban_motorway': 80,
  'CZ:urban_trunk': 80,
  'CZ:trunk': 110,
  'CZ:motorway': 130,
  // The wiki gives DE:urban and DE:rural as no general limit with 50 and 100 for motor vehicles: the vehicles here.
  'DE:urban': 50,
  'DE:rural': 100,
  'DE:bicycle_road': 30,
  'DE:motorway': Infinity,
  'DK:urban': 50,
  'DK:rural': 80,
  'DK:motorway': 130,
  'ES:urban': 50,
  'ES:rural': 90,
  'ES:living_street': 20,
  'ES:trunk': 90,
  'ES:motorway': 120,
  'FI:urban': 50,
  'FI:rural': 80,
  'FR:urban': 50,
  'FR:rural': 80,
  // 130 in the dry, 110 in rain: the dry figure; a wet run is the schedule's own choice.
  'FR:motorway': 130,
  'GB:nsl_restricted': mph(30),
  'GB:nsl_single': mph(60),
  'GB:nsl_dual': mph(70),
  'GB:motorway': mph(70),
  'UK:nsl_restricted': mph(30),
  'UK:nsl_single': mph(60),
  'UK:nsl_dual': mph(70),
  'UK:motorway': mph(70),
  'IT:urban': 50,
  'IT:rural': 90,
  'IT:trunk': 110,
  'IT:motorway': 130,
  'NO:urban': 50,
  'NO:rural': 80,
  'PT:urban': 50,
  'PT:rural': 90,
  'PT:trunk': 100,
  'PT:motorway': 120,
  'RU:urban': 60,
  'RU:rural': 90,
  'RU:living_street': 20,
  'RU:motorway': 110,
  'SE:urban': 50,
  'SE:rural': 70,
  'CA-BC:urban': 50,
  'CA-BC:rural': 80,
  'CA-MB:urban': 50,
  'CA-MB:rural': 90,
  'CA-ON:urban': 50,
  'CA-ON:rural': 80,
  'CA-QC:urban': 50,
  'CA-QC:rural': 80,
  'CA-QC:motorway': 100,
  'CA-SK:nsl': 80,
});

/** A read `maxspeed`: metres a second (Infinity for "none"), or null when unknown, with why. */
export interface MaxspeedReading {
  readonly speed: number | null;
  readonly problem?: string;
}

const NUMBER = /^\s*(\d+(?:\.\d+)?)\s*(km\/h|kmh|kph|mph|knots)?\s*$/;
const ZONE = /^[A-Z]{2}(?:-[A-Z]+)?:zone[:_]?(\d+)$/;

/** Reads one `maxspeed` value (OSM wiki Key:maxspeed): a number and unit, "none", or an implicit code. */
export function readMaxspeed(value: string): MaxspeedReading {
  const v = value.trim();
  const n = NUMBER.exec(v);
  if (n) {
    const x = Number(n[1]);
    if (!(x > 0)) return { speed: null, problem: `maxspeed ${value} is not a limit above 0` };
    return { speed: x * (n[2] === 'mph' ? MPH : n[2] === 'knots' ? KNOT : KMH) };
  }
  if (v === 'none') return { speed: Infinity };
  if (v === 'walk' || v === 'signals' || v === 'variable')
    return { speed: null, problem: `maxspeed ${v} gives no number; set a number or a schedule speed` };
  const zone = ZONE.exec(v);
  if (zone) return { speed: Number(zone[1]) * KMH };
  if (Object.hasOwn(IMPLICIT_MAXSPEEDS, v)) {
    const entry = IMPLICIT_MAXSPEEDS[v]!;
    return { speed: typeof entry === 'number' ? entry * KMH : entry[0] * MPH };
  }
  return { speed: null, problem: `maxspeed ${value} is not a number, "none" or a known implicit code` };
}

/**
 * A way's limits along and against its direction, m/s (Infinity for none, null for unknown or untagged), from its
 * tags: `maxspeed:forward` / `maxspeed:backward`, else `maxspeed`, else an implicit code in `maxspeed:type` or
 * `source:maxspeed`. Each value that cannot be read adds a warning naming `id`.
 */
export function wayMaxspeeds(
  tags: Readonly<Record<string, string>>,
  id: string,
  warnings: string[],
): { forward: number | null; backward: number | null } {
  const read = (key: string): number | null | undefined => {
    const v = tags[key];
    if (v === undefined) return undefined;
    const r = readMaxspeed(v);
    if (r.problem) warnings.push(`${id}: ${key}: ${r.problem}`);
    return r.speed;
  };
  let both = read('maxspeed');
  if (both === undefined)
    for (const key of ['maxspeed:type', 'source:maxspeed']) {
      const v = tags[key];
      if (v === undefined || !/^[A-Z]{2}(?:-[A-Z]+)?:/.test(v)) continue;
      both = read(key);
      break;
    }
  const forward = read('maxspeed:forward'),
    backward = read('maxspeed:backward');
  return { forward: forward !== undefined ? forward : (both ?? null), backward: backward !== undefined ? backward : (both ?? null) };
}
