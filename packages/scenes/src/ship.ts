// A library ship loaded to ride, and a fleet of them by query (docs/vehicle-library.md, "Ships and fleets"). loadShip
// loads the asset by its manifest (held to the library asset rule), reads her `margo-ship-spec` (physics `readShipSpec`,
// failing closed), reads the hull from the parts she draws and holds it to the spec, and reads her compartments,
// openings and hatch covers from the asset (`AssetDamage.ship(materials)`): the ShipRide options of one ship, nothing
// of a film's. loadFleet resolves a fleet query against the library's manifests, loads each ship, places them on the
// stations of the first formation and rides them under the fleet's orders (physics `Fleet`), each through her own
// solver, rudder and propeller. The heavy modules load on first call, so the library entry stays small.

import type { RideModel, RideShipOptions, ShipRide, ShipRideOptions, ShipSpec } from '@margoengine/physics/ship-ride';
import type { Fleet, FleetFormation, FleetOrder } from '@margoengine/physics/ship';
import type { StructuralMaterial } from '@margoengine/physics/structure';
import type { AssetDamage } from '@margoengine/gltf/scene';
import { fetchAssetManifest, loadLibraryAsset, type AssetManifest, type AssetMetadata } from './library.js';
import { resolveFleet, SHIP_KINDS, type FleetQuery, type FleetShip } from './fleet.js';

/** What loadShip needs of a loaded part: its glTF document and nodes (`loadGLTF` and `loadMargo` return them) and its primitives. */
export interface ShipPartModel {
  readonly asset?: { readonly doc?: unknown };
  readonly nodes: readonly { name?: string; visible: boolean; parent?: unknown }[];
  readonly primitives: readonly {
    readonly vertices: ArrayLike<number>;
    readonly indices: ArrayLike<number>;
    readonly nodeIndex: number;
    readonly node: { readonly matrix: ArrayLike<number>; readonly name?: string };
  }[];
}

export interface LoadShipOptions {
  readonly signal?: AbortSignal;
  readonly fetch?: typeof fetch;
  /** The steels her hatch covers are of, by name (default `STRUCTURAL_MATERIALS` of `@margoengine/physics/structure`). */
  readonly materials?: Readonly<Record<string, StructuralMaterial>>;
  /** Her model's bow and up when they are not +X and +Y, and the hull reading's stations and waterlines. */
  readonly read?: Pick<RideShipOptions, 'forward' | 'up' | 'stations' | 'waterlines'>;
}

/** A loaded library ship. */
export interface LoadedShip<M extends ShipPartModel = ShipPartModel> {
  readonly id: string;
  readonly meta: AssetMetadata;
  readonly models: readonly M[];
  readonly spec: ShipSpec;
  /** Her damage intent (`apply(damage)` swaps the damaged parts in as a schedule's damage fires). */
  readonly damage: AssetDamage;
  /**
   * Her ShipRide options but where she starts: spread them with a `position` (and a heading, route or schedule) into
   * `ShipRide.create`'s ships. Her hull, draught, depth, GM, gyration, manoeuvring model and service speed come from her
   * spec; her compartments, openings and hatch covers from her asset.
   */
  readonly ship: Omit<RideShipOptions, 'position'>;
}

const shown = (node: { visible: boolean; parent?: unknown } | undefined): boolean => {
  for (let n = node as { visible?: boolean; parent?: unknown } | undefined; n; n = n.parent as typeof n)
    if (n.visible === false) return false;
  return true;
};

/**
 * Loads the library ship in `source` (her folder's URL, or her manifest as `parseAssetManifest` read it) through `load`
 * (`loadGLTF` or `loadMargo` of her parts) and makes her ready to ride.
 * @throws RangeError when the asset is not a ship (a kind in {@link SHIP_KINDS}) or her spec does not answer; the asset
 * fails as `loadLibraryAsset` does, her spec as `readShipSpec` does (naming the value), and her model as
 * `ShipSpec.rideOptions` does when its hull is not the spec's ship.
 * @example
 * const kestrel = await loadShip('/asset-library/ships/made-up-destroyer/', (url, o) => loadGLTF(engine, url, o));
 * const ride = await ShipRide.create({ physics, sea, ships: [{ ...kestrel.ship, position: [0, 0], heading: 90 }] });
 */
export async function loadShip<M extends ShipPartModel>(
  source: string | AssetManifest,
  load: (url: string, options: { signal?: AbortSignal }) => Promise<M>,
  options: LoadShipOptions = {},
): Promise<LoadedShip<M>> {
  const manifest = typeof source === 'string' ? await fetchAssetManifest(source, options) : source;
  const meta = manifest.meta;
  if (!meta || !SHIP_KINDS.includes(meta.kind))
    throw new RangeError(
      `Asset ${manifest.id} is ${meta ? `a ${meta.kind}` : 'without library metadata'}, not a ship (${SHIP_KINDS.join(', ')}).`,
    );
  if (meta.spec === undefined) throw new RangeError(`Ship ${manifest.id} has no margo-ship-spec (meta.spec).`);
  const get = options.fetch ?? fetch;
  const [asset, specJson, { readShipSpec }, { AssetDamage }, structure] = await Promise.all([
    loadLibraryAsset(manifest, load, options),
    get(meta.spec, { signal: options.signal }).then((r) => {
      if (!r.ok) throw new RangeError(`Ship ${manifest.id}: her spec ${meta.spec} answered ${r.status}; export it again.`);
      return r.json() as Promise<unknown>;
    }),
    import('@margoengine/physics/ship-ride'),
    import('@margoengine/gltf/scene'),
    options.materials ? undefined : import('@margoengine/physics/structure'),
  ]);
  const spec = readShipSpec(specJson);
  // Damage first: it hides the data objects (compartments, openings), so the hull is read from what she draws.
  const damage = new AssetDamage(asset.models as unknown as ConstructorParameters<typeof AssetDamage>[0]);
  const hull: RideModel = {
    primitives: asset.models.flatMap((m) => m.primitives.filter((p) => shown(m.nodes[p.nodeIndex]))),
  };
  const ship = {
    ...spec.rideOptions(hull, options.read),
    ...damage.ship(options.materials ?? structure!.STRUCTURAL_MATERIALS),
  } as Omit<RideShipOptions, 'position'>;
  return Object.freeze({ id: manifest.id, meta, models: asset.models, spec, damage, ship });
}

export interface LoadFleetOptions extends LoadShipOptions {
  /** A `Physics` made with `fixedTimestep: 1 / 60`, and the sea, as `ShipRide.create` takes them. */
  readonly physics: ShipRideOptions['physics'];
  readonly sea: ShipRideOptions['sea'];
  /** Where the guide starts, world [x, z], m, and the fleet's course, rad on the ground plane from +X toward +Z. */
  readonly position: readonly [number, number];
  readonly course: number;
  /** The fleet speed at the start, m/s (default the slowest ship's service speed). */
  readonly speed?: number;
  /** The formation the ships start in (default `column`), its spacing and screen radius, m (as a formation order's). */
  readonly formation?: FleetFormation;
  readonly spacing?: number;
  readonly radius?: number;
  /** The fleet's orders, at film times, s. */
  readonly orders?: readonly FleetOrder[];
  /** Film time of the start, s (default 0). */
  readonly start?: number;
  /** More of ShipRide's settings. */
  readonly ride?: Pick<ShipRideOptions, 'seaOffset' | 'hullSolver'>;
}

/** A fleet riding under orders. */
export interface LoadedFleet<M extends ShipPartModel = ShipPartModel> {
  /** The fleet's ships as the query resolved them, each loaded, in ShipRide's order. */
  readonly ships: readonly (LoadedShip<M> & { readonly resolved: FleetShip })[];
  readonly ride: ShipRide;
  readonly fleet: Fleet;
  /** Rides to film time `t`, s, the fleet giving its orders before each 60 Hz step. */
  advance(t: number): LoadedFleet<M>;
}

/**
 * The fleet a query names (`resolveFleet` against `manifests`), each ship loaded with {@link loadShip} (an asset that
 * serves several ships loads once), started on her station of `formation` at the fleet's course and speed, and ridden
 * under `orders` by physics `Fleet`. Each ship's top speed is her spec's, and her rudder, propeller and hull decide how
 * she answers.
 * @throws RangeError as resolveFleet and loadShip throw, and for a course or position that is not finite.
 * @example
 * const fleet = await loadFleet({ fleet: [{ kind: 'destroyer', count: 3 }] }, manifests, (url, o) => loadGLTF(engine, url, o), {
 *   physics, sea, position: [0, 0], course: 0, orders: [{ at: 60, turn: 'together', by: Math.PI / 4 }],
 * });
 * fleet.advance(120);
 */
export async function loadFleet<M extends ShipPartModel>(
  query: FleetQuery,
  manifests: readonly AssetManifest[],
  load: (url: string, options: { signal?: AbortSignal }) => Promise<M>,
  options: LoadFleetOptions,
): Promise<LoadedFleet<M>> {
  const { position, course, formation = 'column', orders = [], start = 0 } = options;
  if (!Number.isFinite(course) || !position?.every?.(Number.isFinite))
    throw new RangeError('loadFleet needs a finite course, rad, and the guide\'s start position [x, z], m.');
  const resolved = resolveFleet(query, manifests);
  const byId = new Map<string, Promise<LoadedShip<M>>>();
  const loaded = await Promise.all(
    resolved.map((r) => {
      if (!byId.has(r.manifest.id)) byId.set(r.manifest.id, loadShip(r.manifest, load, options));
      return byId.get(r.manifest.id)!;
    }),
  );
  const [{ ShipRide }, { Fleet, formationStations }] = await Promise.all([
    import('@margoengine/physics/ship-ride'),
    import('@margoengine/physics/ship'),
  ]);
  const members = loaded.map((s, index) => ({
    index,
    length: s.spec.length,
    maxSpeed: s.spec.topSpeed,
    role: resolved[index]!.role,
  }));
  const speed = options.speed ?? Math.min(...loaded.map((s) => s.spec.serviceSpeed));
  if (!(speed >= 0)) throw new RangeError('loadFleet: the fleet speed must be 0 m/s or more.');
  const stations = formationStations(members, formation, options),
    [cx, cz] = [Math.cos(course), Math.sin(course)],
    // Starboard of the course on the ground plane (+Z is starboard of +X), as Fleet's.
    [nx, nz] = [-cz, cx];
  // The ride's heading is degrees from +Z toward +X; the fleet's course is radians from +X toward +Z.
  const heading = 90 - (course * 180) / Math.PI; // float division: radians to degrees
  const ride = await ShipRide.create({
    physics: options.physics,
    sea: options.sea,
    start,
    ...options.ride,
    ships: loaded.map((s, i) => {
      const { lag, across } = stations[i]!;
      return {
        ...s.ship,
        heading,
        speed: Math.min(speed, s.spec.topSpeed),
        position: [position[0] - lag * cx + across * nx, position[1] - lag * cz + across * nz] as const,
      };
    }),
  });
  const fleet = new Fleet(ride.ships, {
    members,
    course,
    speed,
    orders: [{ at: start, formation, ...(options.spacing ? { spacing: options.spacing } : {}), ...(options.radius ? { radius: options.radius } : {}) }, ...orders],
  });
  const ships = Object.freeze(loaded.map((s, i) => Object.freeze({ ...s, resolved: resolved[i]! })));
  const out: LoadedFleet<M> = {
    ships,
    ride,
    fleet,
    advance(t: number) {
      if (!Number.isFinite(t)) throw new RangeError('A fleet advances to a finite film time.');
      // One 60 Hz step at a time, the orders given before each: the ride steps to whole steps of 1/60 s after its start.
      for (let next = ride.time * 60 + 1; start + next / 60 <= t + 1e-9; next++) {
        fleet.update(ride.filmTime);
        ride.advance(start + next / 60); // float division: the step grid
      }
      return out;
    },
  };
  return out;
}
