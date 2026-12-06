// A fleet by query, as data (docs/vehicle-library.md, "Ships and fleets"): which library ships make it up, resolved from
// their manifests' metadata, never from a film's list of files.
// `{ "fleet": [{ "find": { "kind": "battleship", "navy": "US", "era": [1939, 1945] }, "count": 2 }, { "kind": "carrier", "count": 1 }, { "kind": "destroyer", "count": 6, "role": "screen" }] }`

import type { AssetManifest, AssetMetadata } from './library.js';

/** The kinds of ship a fleet may hold (lower case, as a manifest's `meta.kind`). */
export const SHIP_KINDS: readonly string[] = Object.freeze([
  'battleship',
  'carrier',
  'cruiser',
  'destroyer',
  'submarine',
  'freighter',
  'ore carrier',
  'liner',
  'tug',
]);

/** What a fleet entry matches: every field given must hold. `navy` is the manifest's `owner`. */
export interface ShipQuery {
  readonly kind?: string;
  readonly navy?: string;
  readonly class?: string;
  /** Her hull number or pennant (the manifest's `hull`). */
  readonly hull?: string;
  readonly region?: string;
  /** A year or [from, to]: the ship's era must overlap it. */
  readonly era?: number | readonly [number, number];
  /** Every tag must be among the ship's. */
  readonly tags?: readonly string[];
}

/** One fleet entry: a query (`find`, or its fields given inline) and how many, with an optional role and skin. */
export type FleetEntry =
  | string
  | (ShipQuery & {
      readonly find?: ShipQuery;
      readonly count?: number;
      readonly role?: 'guide' | 'main' | 'screen';
      readonly skin?: string;
    });

/** A fleet query: `{ fleet: [entries] }` or the entries alone. */
export type FleetQuery = { readonly fleet: readonly FleetEntry[] } | readonly FleetEntry[];

/** One ship of a resolved fleet, in the query's order. */
export interface FleetShip {
  readonly manifest: AssetManifest;
  readonly meta: AssetMetadata;
  /** Which query entry gave her, from 0, and which of its `count`. */
  readonly entry: number;
  readonly copy: number;
  readonly role: 'guide' | 'main' | 'screen';
  readonly skin?: string;
}

const KEYS = new Set(['find', 'count', 'role', 'skin', 'kind', 'navy', 'class', 'hull', 'region', 'era', 'tags']);
const yearsOf = (era: number | readonly [number, number]): [number, number] =>
  typeof era === 'number' ? [era, era] : [era[0], era[1]];

function matches(meta: AssetMetadata, q: ShipQuery): boolean {
  if (q.kind !== undefined && meta.kind !== q.kind) return false;
  if (q.navy !== undefined && meta.owner !== q.navy) return false;
  if (q.class !== undefined && meta.class !== q.class) return false;
  if (q.hull !== undefined && meta.hull !== q.hull) return false;
  if (q.region !== undefined && meta.region !== q.region) return false;
  if (q.tags !== undefined && !q.tags.every((t) => meta.tags?.includes(t))) return false;
  if (q.era !== undefined) {
    if (meta.era === undefined) return false;
    const [a, b] = yearsOf(q.era),
      [c, d] = yearsOf(meta.era);
    if (d < a || c > b) return false;
  }
  return true;
}

/**
 * The library ships a fleet query names, from `manifests` (each with `meta`), in the query's order: each entry's
 * matching ships in the manifests' order, taken in turn so `count` ships of a kind use as many different assets as match
 * (one asset serves several ships when it is the only match). The first ship is the guide unless an entry has the
 * `guide` role. Fails closed: an entry that matches no ship, or a match that is not a ship kind, names the entry.
 * @throws RangeError naming the entry and what it asked for.
 */
export function resolveFleet(query: FleetQuery, manifests: readonly AssetManifest[]): FleetShip[] {
  const entries = Array.isArray(query) ? query : (query as { fleet?: unknown })?.fleet;
  if (!Array.isArray(entries) || !entries.length)
    throw new RangeError('A fleet query is { fleet: [entries] } with at least one entry.');
  const ships: FleetShip[] = [];
  entries.forEach((raw: FleetEntry, entry) => {
    const e = typeof raw === 'string' ? { kind: raw } : raw;
    if (!e || typeof e !== 'object') throw new RangeError(`Fleet entry ${entry} must be a kind or an object.`);
    for (const k of Object.keys(e))
      if (!KEYS.has(k)) throw new RangeError(`Fleet entry ${entry}: unknown key ${JSON.stringify(k)}.`);
    const { find, count = 1, role, skin, ...inline } = e as Exclude<FleetEntry, string>;
    if (find !== undefined && Object.keys(inline).length)
      throw new RangeError(`Fleet entry ${entry}: give the query in find or inline, not both.`);
    const q: ShipQuery = find ?? inline;
    if (!Object.keys(q).length) throw new RangeError(`Fleet entry ${entry} asks for nothing; name at least a kind.`);
    if (!Number.isInteger(count) || count < 1) throw new RangeError(`Fleet entry ${entry}: count must be 1 or more.`);
    if (role !== undefined && !['guide', 'main', 'screen'].includes(role))
      throw new RangeError(`Fleet entry ${entry}: role must be guide, main or screen.`);
    if (q.era !== undefined && !(typeof q.era === 'number' || (Array.isArray(q.era) && q.era.length === 2 && q.era[0] <= q.era[1])))
      throw new RangeError(`Fleet entry ${entry}: era is a year or [from, to].`);
    const found = manifests.filter((m) => m.meta && matches(m.meta, q));
    if (!found.length)
      throw new RangeError(`Fleet entry ${entry} (${JSON.stringify(q)}) matches no ship in the library.`);
    const notShip = found.find((m) => !SHIP_KINDS.includes(m.meta!.kind));
    if (notShip)
      throw new RangeError(
        `Fleet entry ${entry} matches ${notShip.id}, a ${notShip.meta!.kind}, not a ship (${SHIP_KINDS.join(', ')}).`,
      );
    if (skin !== undefined)
      for (const m of found)
        if (!m.meta!.skins?.includes(skin))
          throw new RangeError(`Fleet entry ${entry}: ${m.id} has no skin ${JSON.stringify(skin)}.`);
    for (let copy = 0; copy < count; copy++) {
      const manifest = found[copy % found.length]!;
      ships.push(
        Object.freeze({
          manifest,
          meta: manifest.meta!,
          entry,
          copy,
          role: role ?? 'main',
          ...(skin === undefined ? {} : { skin }),
        }),
      );
    }
  });
  const guides = ships.filter((s) => s.role === 'guide');
  if (new Set(guides.map((s) => s.entry)).size > 1 || guides.length > 1)
    throw new RangeError('A fleet has one guide; give the guide role to one ship (count 1).');
  if (!guides.length) ships[0] = Object.freeze({ ...ships[0]!, role: ships[0]!.role === 'screen' ? 'screen' : 'guide' });
  if (!ships.some((s) => s.role === 'guide'))
    throw new RangeError('A fleet needs a guide that is not a screen ship; put a main ship first or name one guide.');
  return ships;
}
