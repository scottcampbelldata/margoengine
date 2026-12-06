// Places in a library, and routes through them (item 11b of docs/vehicle-library.md, ship side).
// - A place is stored like a library asset: an `asset.json` manifest (`@margoengine/scenes/library`) whose `meta.kind` is
//   the place kind (`harbour`, `coast`, `open-sea`) with `region`, `era` and `tags`, and whose `data` is the place's
//   `margo-place` file (`parsePlaceData`): where it is, its fetch and depth and what each era built. `PlaceLibrary` finds
//   places by kind, region, era and tags.
// - A run through places names them by distance: `placeRun(schedule, library, legs, options)` takes a `Schedule`
//   (`@margoengine/physics/schedule`, read through its public exports only) and says which place the route is in at each
//   distance, by metres or by the schedule's named marks. At any time it gives the vehicle's one state and the dressed
//   place there (`dressPlace`). The weather, and so the wind, is one input for the whole run: it is the same value in
//   every place, so it cannot jump at a boundary. The sea is the wind's sea over the place's fetch, and the fetch and
//   depth blend across a boundary with a smoothstep (Khronos, "smoothstep - OpenGL 4 Reference Pages", read 2026-12-06:
//   "smooth Hermite interpolation between 0 and 1 when edge0 < x < edge1", t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
//   then t * t * (3 - 2 * t), https://registry.khronos.org/OpenGL-Refpages/gl4/html/smoothstep.xhtml), so the
//   sea changes smoothly from a sheltered harbour to open water. The sun and moon move with the run's clock.
// Every refusal is a thrown RangeError or TypeError that names the choices; nothing is guessed.
import type { Schedule, VehicleState } from '@margoengine/physics/schedule';
import { dressPlace, isLandKind, PLACE_KINDS, roughnessOf, ROUGHNESS, type DressedPlace, type Place, type PlaceCertification, type PlaceDress, type PlaceEra, type PlaceKind, type PlaceRoute, type WeatherInput } from './place.js';
import { parseAssetManifest, fetchAssetManifest, type AssetManifest } from './library.js';
import { assertCertified, routeLength } from './place-certify.js';

export { assertCertified, certifyPlace, placeFingerprint, requiredChecks, routeLength, type ContactEvidence, type PlaceCertReport, type PlaceCheck, type PlaceEvidence } from './place-certify.js';
export type { PlaceCertification, PlaceRailRoute, PlaceRoute, PlaceSeaRoute } from './place.js';

/** The format name of a place's data file. */
export const PLACE_FORMAT = 'margo-place';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Reads a `margo-place` file: `{ format: 'margo-place', version: 1, id, kind, location?: { latitude, longitude }, fetch?, depth?,
 * eras: { <name>: { year, built: [..] } } }`.
 * @throws RangeError or TypeError for a wrong format or version, an unknown key, a kind outside {@link PLACE_KINDS}, a
 * non-finite number, an era with no year or a non-text `built`, or no eras.
 */
export function parsePlaceData(data: unknown): Place {
  if (!isObject(data) || data.format !== PLACE_FORMAT || data.version !== 1)
    throw new TypeError(`A place file is { format: '${PLACE_FORMAT}', version: 1, id, kind, eras }.`);
  const known = new Set(['format', 'version', 'id', 'kind', 'location', 'fetch', 'depth', 'surface', 'trackHeight', 'routes', 'lods', 'certification', 'eras']);
  for (const key of Object.keys(data)) if (!known.has(key)) throw new RangeError(`A place file has no key "${key}"; use ${[...known].join(', ')}.`);
  if (typeof data.id !== 'string' || !data.id) throw new RangeError('A place file needs an id.');
  const id = data.id;
  if (!PLACE_KINDS.includes(data.kind as PlaceKind)) throw new RangeError(`Place ${id}: unknown kind ${JSON.stringify(data.kind)}; use one of ${PLACE_KINDS.join(', ')}.`);
  let location: Place['location'];
  if (data.location !== undefined) {
    const l = data.location;
    if (!isObject(l) || !finite(l.latitude) || !finite(l.longitude) || Math.abs(l.latitude) > 90 || Math.abs(l.longitude) > 180)
      throw new RangeError(`Place ${id}: location is { latitude (-90 to 90), longitude (-180 to 180) } in degrees.`);
    location = Object.freeze({ latitude: l.latitude, longitude: l.longitude });
  }
  for (const [key, lo, hi] of [['fetch', 1, 1e7], ['depth', 0, 12000]] as const)
    if (data[key] !== undefined && !(finite(data[key]) && (data[key] as number) >= lo && (data[key] as number) <= hi))
      throw new RangeError(`Place ${id}: ${key} must be a number from ${lo} to ${hi}.`);
  const land = isLandKind(data.kind as PlaceKind);
  for (const key of land ? (['fetch', 'depth'] as const) : (['surface', 'trackHeight'] as const))
    if (data[key] !== undefined) throw new RangeError(`Place ${id}: a ${data.kind} place has no ${key}${land ? ' (it is on land)' : ' (that is for station, rail-line and town)'}.`);
  if (data.surface !== undefined && !(typeof data.surface === 'string' ? Object.hasOwn(ROUGHNESS, data.surface) : finite(data.surface) && data.surface >= 1e-4 && data.surface <= 5))
    throw new RangeError(`Place ${id}: surface is one of ${Object.keys(ROUGHNESS).join(', ')} or a roughness length from 0.0001 to 5 m.`);
  if (data.trackHeight !== undefined && !(finite(data.trackHeight) && data.trackHeight >= -30 && data.trackHeight <= 100))
    throw new RangeError(`Place ${id}: trackHeight is metres from -30 (a cutting) to 100 (a viaduct).`);
  if (data.lods !== undefined && !(Number.isInteger(data.lods) && (data.lods as number) >= 1 && (data.lods as number) <= 8))
    throw new RangeError(`Place ${id}: lods is a whole number of level-of-detail states, 1 to 8.`);
  const routes = data.routes === undefined ? undefined : parseRoutes(id, land, data.routes);
  let certification: PlaceCertification | undefined;
  if (data.certification !== undefined) {
    const c = data.certification;
    if (!isObject(c) || c.result !== 'pass' || typeof c.engine !== 'string' || !c.engine || typeof c.date !== 'string' || !Number.isFinite(Date.parse(c.date)) ||
      typeof c.fingerprint !== 'string' || !Array.isArray(c.checks) || !c.checks.every((n) => typeof n === 'string') || Object.keys(c).some((k) => !['result', 'engine', 'date', 'checks', 'fingerprint'].includes(k)))
      throw new RangeError(`Place ${id}: certification is { result: 'pass', engine, date, checks: [text], fingerprint } as certifyPlace writes it.`);
    certification = Object.freeze({ result: 'pass', engine: c.engine, date: c.date, checks: Object.freeze([...(c.checks as string[])]), fingerprint: c.fingerprint });
  }
  if (!isObject(data.eras) || !Object.keys(data.eras).length) throw new RangeError(`Place ${id}: give one or more eras { <name>: { year, built } }.`);
  const eras: Record<string, PlaceEra> = {};
  for (const [name, era] of Object.entries(data.eras)) {
    if (!isObject(era) || !finite(era.year) || era.year < 1700 || era.year > 2100 || !Array.isArray(era.built) || !era.built.every((b) => typeof b === 'string'))
      throw new RangeError(`Place ${id}: era ${JSON.stringify(name)} is { year (1700 to 2100), built: [text, ...] }.`);
    eras[name] = Object.freeze({ year: era.year, built: Object.freeze([...(era.built as string[])]) });
  }
  return Object.freeze({
    id, kind: data.kind as PlaceKind, ...(location ? { location } : {}),
    ...(data.fetch === undefined ? {} : { fetch: data.fetch as number }),
    ...(data.depth === undefined ? {} : { depth: data.depth as number }),
    ...(data.surface === undefined ? {} : { surface: data.surface as Place['surface'] }),
    ...(data.trackHeight === undefined ? {} : { trackHeight: data.trackHeight as number }),
    ...(routes ? { routes } : {}),
    ...(data.lods === undefined ? {} : { lods: data.lods as number }),
    ...(certification ? { certification } : {}),
    eras: Object.freeze(eras),
  });
}

/** A place as its `margo-place` file object (what {@link parsePlaceData} reads back, certification included). */
export function placeFile(place: Place): Record<string, unknown> {
  return { format: PLACE_FORMAT, version: 1, ...JSON.parse(JSON.stringify(place)) };
}

const point = (p: unknown, n: number): p is number[] => Array.isArray(p) && p.length === n && p.every(finite);
function parseRoutes(id: string, land: boolean, value: unknown): readonly PlaceRoute[] {
  if (!Array.isArray(value) || !value.length) throw new RangeError(`Place ${id}: routes is a list of rail lines or sea lanes, or leave it out.`);
  const seen = new Set<string>(), out: PlaceRoute[] = [];
  for (const r of value) {
    if (!isObject(r) || typeof r.id !== 'string' || !r.id) throw new RangeError(`Place ${id}: every route needs an id.`);
    if (seen.has(r.id)) throw new RangeError(`Place ${id}: route id ${JSON.stringify(r.id)} is used twice.`);
    seen.add(r.id);
    const only = (keys: string[]) => { for (const k of Object.keys(r)) if (!keys.includes(k)) throw new RangeError(`Place ${id}, route ${r.id}: no key "${k}"; use ${keys.join(', ')}.`); };
    if (r.kind === 'rail') {
      if (!land) throw new RangeError(`Place ${id}, route ${r.id}: a rail line is for a station, rail-line or town place.`);
      only(['id', 'kind', 'centreline', 'halfWidth']);
      if (!Array.isArray(r.centreline) || r.centreline.length < 2 || !r.centreline.every((p) => point(p, 3))) throw new RangeError(`Place ${id}, route ${r.id}: centreline is two or more [x, y, z] points.`);
      if (r.halfWidth !== undefined && !(finite(r.halfWidth) && r.halfWidth > 0)) throw new RangeError(`Place ${id}, route ${r.id}: halfWidth is metres above 0.`);
      out.push(Object.freeze({ id: r.id, kind: 'rail', centreline: Object.freeze((r.centreline as [number, number, number][]).map((p) => Object.freeze([...p] as [number, number, number]))), ...(r.halfWidth === undefined ? {} : { halfWidth: r.halfWidth as number }) }));
    } else if (r.kind === 'sea') {
      if (land) throw new RangeError(`Place ${id}, route ${r.id}: a sea lane is for an open-sea, coast or harbour place.`);
      only(['id', 'kind', 'waypoints', 'width', 'draught', 'underKeel']);
      if (!Array.isArray(r.waypoints) || r.waypoints.length < 2 || !r.waypoints.every((p) => point(p, 2))) throw new RangeError(`Place ${id}, route ${r.id}: waypoints is two or more [x, z] points.`);
      if (!(finite(r.width) && r.width > 0) || !(finite(r.draught) && r.draught > 0)) throw new RangeError(`Place ${id}, route ${r.id}: width and draught are metres above 0.`);
      if (r.underKeel !== undefined && !(finite(r.underKeel) && r.underKeel >= 0 && r.underKeel <= 1)) throw new RangeError(`Place ${id}, route ${r.id}: underKeel is a share of the draught, 0 to 1.`);
      out.push(Object.freeze({ id: r.id, kind: 'sea', waypoints: Object.freeze((r.waypoints as [number, number][]).map((p) => Object.freeze([...p] as [number, number]))), width: r.width as number, draught: r.draught as number, ...(r.underKeel === undefined ? {} : { underKeel: r.underKeel as number }) }));
    } else throw new RangeError(`Place ${id}, route ${r.id}: kind is 'rail' or 'sea'.`);
  }
  return Object.freeze(out);
}

/** What {@link PlaceLibrary.find} matches; every given field must match. */
export interface PlaceQuery {
  readonly kind?: PlaceKind;
  readonly region?: string;
  /** A year the place has an era covering: the manifest's `meta.era` range holds it and an era of the place is within it. */
  readonly era?: number;
  /** Every tag listed must be among the manifest's `meta.tags`. */
  readonly tags?: readonly string[];
  /** The place holds a route of this kind (`rail` or `sea`) and, when given, with this id. */
  readonly route?: { readonly kind?: 'rail' | 'sea'; readonly id?: string };
}
/** A route a place holds, as the library lists it. */
export interface PlaceRouteEntry {
  readonly place: string;
  readonly id: string;
  readonly kind: 'rail' | 'sea';
  /** Plan length, metres. */
  readonly length: number;
}
/** A place with the manifest it was stored under. */
export interface PlaceEntry {
  readonly manifest: AssetManifest;
  readonly place: Place;
}

/** Places found by kind, region, era and tags: the library of `dressPlace`'s places. */
export class PlaceLibrary {
  readonly #entries = new Map<string, PlaceEntry>();

  /**
   * Adds a place with its manifest.
   * @throws RangeError for a place that is not certified (no current record: see `certifyPlace`), an id already added, a manifest without `meta`, a manifest and place that disagree on id or kind,
   * or an `era` range that holds none of the place's era years.
   */
  add(manifest: AssetManifest, place: Place): this {
    assertCertified(place);
    if (this.#entries.has(place.id)) throw new RangeError(`The place library already has ${place.id}; ids are unique.`);
    if (manifest.id !== place.id) throw new RangeError(`Manifest ${manifest.id} and place ${place.id} must share one id.`);
    if (!manifest.meta) throw new RangeError(`Place ${place.id}: its manifest has no meta; give { kind, region?, era?, tags? }.`);
    if (manifest.meta.kind !== place.kind) throw new RangeError(`Place ${place.id}: meta.kind ${JSON.stringify(manifest.meta.kind)} is not the place's kind ${place.kind}.`);
    const era = manifest.meta.era;
    if (era !== undefined) {
      const [from, to] = typeof era === 'number' ? [era, era] : era;
      if (!Object.values(place.eras).some((e) => e.year >= from && e.year <= to))
        throw new RangeError(`Place ${place.id}: meta.era ${JSON.stringify(era)} holds none of its era years (${Object.values(place.eras).map((e) => e.year).join(', ')}).`);
    }
    this.#entries.set(place.id, Object.freeze({ manifest, place }));
    return this;
  }

  /** Reads manifests (`asset.json` objects) and place files and adds each pair. @throws as {@link add} and the two parsers. */
  static from(pairs: readonly { manifest: unknown; place: unknown; folder?: string }[]): PlaceLibrary {
    const library = new PlaceLibrary();
    if (!Array.isArray(pairs) || !pairs.length) throw new RangeError('PlaceLibrary.from needs one or more { manifest, place } pairs.');
    for (const pair of pairs) library.add(parseAssetManifest(pair.manifest, pair.folder ?? ''), parsePlaceData(pair.place));
    return library;
  }

  /**
   * Loads places from asset folders: each folder's `asset.json` (`fetchAssetManifest`) and the `data` file it names.
   * @throws RangeError when a manifest names no data or a request fails, naming the URL and status.
   */
  static async load(folders: readonly string[], options: { signal?: AbortSignal; fetch?: typeof fetch } = {}): Promise<PlaceLibrary> {
    const get = options.fetch ?? fetch, library = new PlaceLibrary();
    if (!Array.isArray(folders) || !folders.length) throw new RangeError('PlaceLibrary.load needs one or more asset folders.');
    for (const folder of folders) {
      const manifest = await fetchAssetManifest(folder, options);
      if (!manifest.data) throw new RangeError(`Place ${manifest.id}: its manifest names no data file; add "data": "place.json".`);
      const response = await get(manifest.data, { signal: options.signal });
      if (!response.ok) throw new RangeError(`Could not load the place file ${manifest.data} (status ${response.status}).`);
      library.add(manifest, parsePlaceData(await response.json()));
    }
    return library;
  }

  get ids(): string[] {
    return [...this.#entries.keys()];
  }
  /** @throws RangeError for an id not in the library, naming those it holds. */
  get(id: string): PlaceEntry {
    const entry = this.#entries.get(id);
    if (!entry) throw new RangeError(`Unknown place ${JSON.stringify(id)}; the library holds ${this.ids.join(', ') || 'none'}.`);
    return entry;
  }
  /** The entries matching `query`, in the order added. An empty query returns all. @throws TypeError for an unknown query key. */
  find(query: PlaceQuery = {}): PlaceEntry[] {
    for (const key of Object.keys(query)) if (!['kind', 'region', 'era', 'tags', 'route'].includes(key)) throw new TypeError(`Unknown place query key "${key}"; use kind, region, era, tags, route.`);
    if (query.route !== undefined && (!isObject(query.route) || (query.route.kind !== undefined && query.route.kind !== 'rail' && query.route.kind !== 'sea') || Object.keys(query.route).some((k) => k !== 'kind' && k !== 'id')))
      throw new RangeError("A place query route is { kind?: 'rail' | 'sea', id? }.");
    if (query.kind !== undefined && !PLACE_KINDS.includes(query.kind)) throw new RangeError(`Unknown place kind ${JSON.stringify(query.kind)}; use one of ${PLACE_KINDS.join(', ')}.`);
    if (query.era !== undefined && !finite(query.era)) throw new RangeError('A place query era is a year.');
    return [...this.#entries.values()].filter(({ manifest, place }) => {
      const meta = manifest.meta!;
      if (query.kind !== undefined && place.kind !== query.kind) return false;
      if (query.region !== undefined && meta.region !== query.region) return false;
      if (query.era !== undefined) {
        const era = meta.era;
        const [from, to] = era === undefined ? [-Infinity, Infinity] : typeof era === 'number' ? [era, era] : era;
        if (query.era < from || query.era > to) return false;
      }
      if (query.route !== undefined && !(place.routes ?? []).some((r) => (query.route!.kind === undefined || r.kind === query.route!.kind) && (query.route!.id === undefined || r.id === query.route!.id))) return false;
      return (query.tags ?? []).every((t) => meta.tags?.includes(t));
    });
  }
  /** The routes (rail lines and sea lanes) the places hold, in the order added, optionally those of one kind or id or in the places `find` matches. */
  routes(query: PlaceQuery = {}): PlaceRouteEntry[] {
    const out: PlaceRouteEntry[] = [];
    for (const { place } of this.find({ ...query, route: undefined })) for (const r of place.routes ?? [])
      if ((query.route?.kind === undefined || r.kind === query.route.kind) && (query.route?.id === undefined || r.id === query.route.id)) out.push(Object.freeze({ place: place.id, id: r.id, kind: r.kind, length: routeLength(r) }));
    return out;
  }
}

/** One stretch of a run: from `from` (metres along the route, or a named mark of the schedule plus metres) in `place`. */
export interface PlaceLeg {
  readonly place: string;
  readonly from: number | { readonly mark: string; readonly plus?: number };
  /** The era this stretch is dressed in (default the run's dress). */
  readonly era?: string;
}
/** What every place of a run shares. */
export interface PlaceRunOptions {
  /** Era, season, time (at the run's time 0), location and wind direction; `weather` may change over the run. */
  readonly dress: Omit<PlaceDress, 'weather'> & { readonly weather: WeatherInput | ((time: number) => WeatherInput) };
  /** Metres over which one place's fetch and depth blend into the next's, centred on the boundary. Default 200. */
  readonly blend?: number;
}
/** The vehicle and the place around it at one time. */
export interface PlaceState {
  readonly time: number;
  readonly distance: number;
  /** The index of the leg the vehicle is in, and its place. */
  readonly leg: number;
  readonly place: string;
  /** While blending across a boundary: the place left and the place entered, and how far across, 0 to 1. Otherwise null and 0. */
  readonly from: string | null;
  readonly to: string | null;
  readonly blend: number;
  readonly dressed: DressedPlace;
  readonly vehicle: VehicleState;
}

/** A schedule's route divided into places: see {@link placeRun}. */
export class PlaceRun {
  /** The legs with their start distances, metres, in route order. */
  readonly legs: readonly { readonly place: Place; readonly start: number; readonly era: string }[];
  readonly #schedule: Schedule;
  readonly #options: PlaceRunOptions;
  readonly #half: number;
  #t0: Date | undefined;

  constructor(schedule: Schedule, legs: PlaceRun['legs'], options: PlaceRunOptions) {
    this.#schedule = schedule;
    this.legs = legs;
    this.#options = options;
    this.#half = (options.blend ?? 200) / 2;
  }

  /** The index of the leg holding `distance` metres along the route (before the first, the first). */
  legAt(distance: number): number {
    if (!finite(distance)) throw new RangeError('A distance is a finite number of metres.');
    let at = 0;
    for (const [i, leg] of this.legs.entries()) if (distance >= leg.start) at = i;
    return at;
  }

  /** The vehicle's state and the dressed place at `time` seconds into the run. @throws RangeError for a time that is not finite. */
  at(time: number): PlaceState {
    if (!finite(time)) throw new RangeError('A run time is a finite number of seconds.');
    const vehicle = this.#schedule.state(time), distance = vehicle.distance, i = this.legAt(distance), leg = this.legs[i]!;
    // Across the boundary into leg i (or out of leg i toward i + 1) the fetch and depth blend by smoothstep.
    const edge = (k: number) => this.legs[k]!.start;
    let a = leg, b = leg, w = 0;
    if (i > 0 && distance < edge(i) + this.#half) a = this.legs[i - 1]!, b = leg, w = smooth(edge(i) - this.#half, edge(i) + this.#half, distance);
    else if (i + 1 < this.legs.length && distance > edge(i + 1) - this.#half) a = leg, b = this.legs[i + 1]!, w = smooth(edge(i + 1) - this.#half, edge(i + 1) + this.#half, distance);
    const landBlend = isLandKind(a.place.kind) && isLandKind(b.place.kind);
    const fetchOf = (p: Place) => p.fetch ?? (p.kind === 'open-sea' ? 500000 : 100000);
    const fetch = Math.exp((1 - w) * Math.log(fetchOf(a.place)) + w * Math.log(fetchOf(b.place)));
    const depth = a.place.depth === undefined || b.place.depth === undefined ? (w < 0.5 ? a.place.depth : b.place.depth) : (1 - w) * a.place.depth + w * b.place.depth;
    const here = w < 0.5 ? a : b;
    // Water places blend fetch and depth; land places blend the track's height (linearly) and the roughness (geometrically).
    let place: Place;
    if (isLandKind(here.place.kind)) {
      const z0 = roughnessOf;
      place = landBlend
        ? { ...here.place, surface: Math.exp((1 - w) * Math.log(z0(a.place)) + w * Math.log(z0(b.place))), trackHeight: (1 - w) * (a.place.trackHeight ?? 0) + w * (b.place.trackHeight ?? 0) }
        : here.place;
    } else place = { ...here.place, fetch, ...(depth === undefined ? {} : { depth }) };
    const dress = this.#options.dress;
    const start = (this.#t0 ??= dressPlace(this.legs[0]!.place, { ...dress, era: this.legs[0]!.era, weather: weatherAt(dress.weather, 0) }).date);
    const dressed = dressPlace(place, {
      era: here.era, season: dress.season, weather: weatherAt(dress.weather, time), time: { date: new Date(+start + time * 1000) },
      ...(dress.location ? { location: dress.location } : {}), ...(dress.windDirection === undefined ? {} : { windDirection: dress.windDirection }),
    });
    return Object.freeze({
      time, distance, leg: i, place: leg.place.id,
      from: w > 0 && w < 1 ? a.place.id : null, to: w > 0 && w < 1 ? b.place.id : null, blend: w > 0 && w < 1 ? w : 0,
      dressed, vehicle,
    });
  }
}
const weatherAt = (w: PlaceRunOptions['dress']['weather'], time: number): WeatherInput => (typeof w === 'function' ? w(time) : w);
const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Divides a schedule's route into places. `legs` lists the places in route order, each from a distance or a mark of the
 * schedule (`schedule.marks`, read through the public field); the first starts at 0. Pass `undefined` for `legs` to use
 * the places the schedule file itself names (`place` or `places`, `schedule.places`); `legs` given overrides them. Every place must have the leg's era.
 * @throws RangeError for an unknown place, a mark the schedule does not name, legs not strictly increasing or not starting
 * at 0, a leg beyond the route's length, a place without the era asked, or a negative blend; TypeError for no legs.
 * @example
 * const run = placeRun(schedule, library, [{ place: 'quay', from: 0 }, { place: 'bay', from: { mark: 'breakwater' } }], { dress });
 * const { dressed, vehicle } = run.at(120);
 */
export function placeRun(schedule: Schedule, library: PlaceLibrary, legs: readonly PlaceLeg[] | undefined, options: PlaceRunOptions): PlaceRun {
  if (!schedule || typeof schedule.state !== 'function' || !schedule.route || !isObject(schedule.marks)) throw new TypeError('placeRun needs a Schedule (readSchedule).');
  if (!(library instanceof PlaceLibrary)) throw new TypeError('placeRun needs a PlaceLibrary.');
  if (legs === undefined) {
    // The schedule's own `place` / `places` (margo-schedule v1); an explicit `legs` argument overrides them.
    if (!Array.isArray(schedule.places) || !schedule.places.length) throw new TypeError('placeRun needs legs { place, from }, or a schedule file that names its "places".');
    legs = schedule.places.map((l) => ({ place: l.place, from: l.from, ...(l.era === null ? {} : { era: l.era }) }));
  }
  if (!Array.isArray(legs) || !legs.length) throw new TypeError('placeRun needs one or more legs { place, from }.');
  if (!isObject(options) || !isObject(options.dress)) throw new TypeError('placeRun needs { dress } (era, season, weather, time).');
  if (options.blend !== undefined && !(finite(options.blend) && options.blend >= 0)) throw new RangeError('blend is a number of metres, 0 or more.');
  const length = schedule.route.length;
  const resolved = legs.map((leg, i) => {
    const entry = library.get(leg.place);
    assertCertified(entry.place);
    const era = leg.era ?? options.dress.era;
    if (!Object.hasOwn(entry.place.eras, era)) throw new RangeError(`Place ${leg.place} has no era ${JSON.stringify(era)}; use one of ${Object.keys(entry.place.eras).join(', ')}.`);
    let start: number;
    if (typeof leg.from === 'number') start = leg.from;
    else if (isObject(leg.from) && typeof leg.from.mark === 'string') {
      const mark = schedule.marks[leg.from.mark];
      if (mark === undefined) throw new RangeError(`Leg ${i} (${leg.place}): the schedule has no mark ${JSON.stringify(leg.from.mark)}; it names ${Object.keys(schedule.marks).join(', ') || 'none'}.`);
      start = mark + (leg.from.plus ?? 0);
    } else throw new RangeError(`Leg ${i} (${leg.place}): from is metres or { mark, plus? }.`);
    if (!finite(start)) throw new RangeError(`Leg ${i} (${leg.place}): from is not a finite distance.`);
    if (start > length) throw new RangeError(`Leg ${i} (${leg.place}) starts at ${start} m, beyond the route's ${length} m.`);
    return { place: entry.place, start, era };
  });
  if (resolved[0]!.start !== 0) throw new RangeError(`The first leg starts at ${resolved[0]!.start} m; it must start at 0 so every distance has a place.`);
  for (let i = 1; i < resolved.length; i++)
    if (!(resolved[i]!.start > resolved[i - 1]!.start)) throw new RangeError(`Leg ${i} (${resolved[i]!.place.id}) starts at ${resolved[i]!.start} m, not after leg ${i - 1} at ${resolved[i - 1]!.start} m.`);
  return new PlaceRun(schedule, Object.freeze(resolved.map((r) => Object.freeze(r))), options);
}
