// A ridden ship's watertight spaces and their openings, given in the model's frame and floated by the HullSolver's own
// progressive flooding (seakeeping `Flooding`: the water's weight at its centre, the free surface level across gravity,
// flow through each opening by the head and air pressure across it), so a flooding ship lists, trims and sinks from the
// one physics state, never from a list given by hand or a bake made elsewhere. An opening tied to a damage intent opens
// when the ship's schedule fires that damage. Sources: P. Ruponen, Progressive Flooding of a Damaged Passenger Ship,
// doctoral thesis, Helsinki University of Technology, 2007, and H. Dankowski, A Fast and Explicit Method for Simulating
// Flooding and Sinkage Scenarios of Ships, doctoral thesis, TU Hamburg-Harburg, 2013 (https://doi.org/10.15480/882.1125),
// for the flooding the solver runs (seakeeping/flooding.ts); SOLAS chapter II-1, regulation 7-3 (permeability); and
// E. V. Lewis (ed.), Principles of Naval Architecture, vol. I, SNAME 1988, chapter II (stability: a wall-sided hull's
// righting arm falls away once its deck edge is under, and a flooded ship floats only while she has reserve buoyancy).
import type { CompartmentCargo, Compartment, Opening } from '../seakeeping/flooding.js';
import type { HullOffsets, Vec3 } from './offsets.js';
import type { RideGirderState } from './girder.js';
import type { HatchCoverState } from '../structure/hatch-cover.js';

/** A watertight space of a ridden ship, in the model's frame. */
export interface RideCompartment {
  /** Its name, unique in the ship: openings and the ship's state name it. */
  readonly name: string;
  /** A closed, outward-wound triangle mesh in the model's frame (3 floats a vertex), inside the hull. */
  readonly mesh: { readonly vertices: ArrayLike<number>; readonly indices: ArrayLike<number> };
  /** The share of its space water can fill (default 0.95; SOLAS II-1 reg. 7-3: machinery 0.85, cargo 0.6 to 0.7). */
  readonly permeability?: number;
  /** Water in it at the start, m^3 (default 0). */
  readonly water?: number;
  /** Cargo carried in it (its mass is part of the ship's). */
  readonly cargo?: CompartmentCargo;
}

/** An opening of a ridden ship (a breach, door, hatch or vent), a rectangle in the model's frame. */
export interface RideOpening {
  /** Its name (default `opening <index>`). */
  readonly name?: string;
  /** The compartment it opens from, by name, and the one it opens into, or 'outside' (the sea or the air). */
  readonly from: string;
  readonly to: string;
  /** Its centre and its normal from `from` toward `to`, and the direction of its width, in the model's frame. */
  readonly centre: Vec3;
  readonly normal: Vec3;
  readonly axis?: Vec3;
  /** Its width and height, m. */
  readonly width: number;
  readonly height: number;
  /** Its discharge coefficient (default 0.611, a sharp-edged hole). */
  readonly discharge?: number;
  /**
   * The damage intent that opens it (default none): it stays shut until the ship's schedule fires a `damage` of this
   * `what`, and opens then for good. Without `damage` or `opens` it is open from the start (a vent, a door left open).
   */
  readonly damage?: string;
  /** Film time it opens, s (instead of `damage`), and closes (default never). */
  readonly opens?: number;
  readonly closes?: number;
  /** The head across it, m of water, at which it gives way (a hatch cover, a door; default never). */
  readonly collapse?: number;
  /** Shut until her hull girder breaks at the station nearest it, then open (needs her `girder`; default false). */
  readonly girder?: boolean;
}

/** A damage event as a ship reads it from its schedule: what, and when (film seconds). */
export interface RideDamage {
  readonly what: string;
  readonly time: number;
}

/** A compartment's state now. */
export interface RideCompartmentState {
  readonly name: string;
  /** Its floodwater, m^3, its trapped air, kg, and its cargo left, kg. */
  readonly water: number;
  readonly air: number;
  readonly cargo: number;
  /** The water's share of the space it can fill, 0 to 1. */
  readonly fill: number;
}

/**
 * What a flooding ship is now, from the one physics state: list (starboard down) and trim (bow down), degrees; the lowest
 * deck edge's height over the sea (negative once it is under: past it a wall-sided hull's righting arm falls away); the
 * hull's highest point over the sea (negative once it is wholly under: no reserve buoyancy left, she is sinking); and each
 * compartment's water.
 */
export interface RideCondition {
  readonly list: number;
  readonly trim: number;
  readonly freeboard: number;
  readonly reserve: number;
  readonly sunk: boolean;
  readonly compartments: readonly RideCompartmentState[];
  /** Her hull girder's state (with a `girder`), or null. */
  readonly girder: RideGirderState | null;
  /**
   * Her pieces once her girder has broken (empty while she is whole), stern first. Her own fields then read all of
   * them: `list` and `trim` are her stern piece's, `freeboard` the lowest and `reserve` the highest of theirs (`sunk`
   * once every piece is under), each compartment's water, air and cargo summed over the pieces holding a part of it.
   */
  readonly pieces: readonly RidePiece[];
  /** Her steel hatch covers (`hatchCovers`): each one's state and the net pressure on it; empty without them. */
  readonly covers: readonly (HatchCoverState & { readonly name: string; readonly pressure: number })[];
}

/** One piece of a broken ship, from its own body. */
export interface RidePiece {
  /** Its x range along her, body frame, m: her model drawn cut to it at the piece's pose is the piece. */
  readonly from: number;
  readonly to: number;
  /** Its body's origin (world, m) and rotation (x, y, z, w), in her body frame: `modelPose` of it places her model. */
  readonly position: Vec3;
  readonly rotation: readonly [number, number, number, number];
  /** Its mass, kg, with its cargo aboard. */
  readonly mass: number;
  /** Its list, trim, lowest deck edge and highest point over the sea, as her own condition reads them. */
  readonly list: number;
  readonly trim: number;
  readonly freeboard: number;
  readonly reserve: number;
  readonly sunk: boolean;
  /** The compartments it holds (each a part of hers where the break cut it), by her compartment names. */
  readonly compartments: readonly RideCompartmentState[];
  /** Its own girder's most used section (her station numbering), or null when it has too few stations to check. */
  readonly girder: Omit<RideGirderState, 'broken'> | null;
}

const floodError = (message: string): RangeError => new RangeError(message);
const finite3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/** The model's frame to the body's (x bow, y up, z starboard; origin amidships on the design waterline). */
function toBody(offsets: HullOffsets): { point(p: readonly number[]): Vec3; vector(v: readonly number[]): Vec3 } {
  const { forward: f, up: u, starboard: s } = offsets.axes,
    o = offsets.origin;
  const vector = (v: readonly number[]): Vec3 => [
    v[0]! * f[0] + v[1]! * f[1] + v[2]! * f[2],
    v[0]! * u[0] + v[1]! * u[1] + v[2]! * u[2],
    v[0]! * s[0] + v[1]! * s[1] + v[2]! * s[2],
  ];
  return { vector, point: (p) => vector([p[0]! - o[0], p[1]! - o[1], p[2]! - o[2]]) };
}

/** A ship's flooding set-up in the hull solver's terms (body frame, world seconds), with names kept for its state. */
export interface RideFlood {
  readonly compartments: readonly Compartment[];
  readonly openings: readonly Opening[];
  readonly names: readonly string[];
  /** What keys a bake: the converted set-up, damage times included. */
  readonly key: string;
}

/**
 * Converts ship `index`'s compartments and openings to the hull solver's (body frame; times in world seconds from the
 * ride's `start`), opening each damage-bound opening at its schedule's damage time. Refuses, naming what and where: a
 * compartment name used twice or missing, a malformed mesh or vector, and a schedule damage that opens nothing on her.
 */
export function rideFlood(
  index: number,
  offsets: HullOffsets,
  compartments: readonly RideCompartment[] | undefined,
  openings: readonly RideOpening[] | undefined,
  damage: readonly RideDamage[],
  start: number,
  girderEdge: ((x: number) => number) | null = null,
): RideFlood | null {
  return rideFloodWith(index, offsets, compartments, openings, damage, start, girderEdge, new Map());
}

/**
 * A ride's flooding: an opening closed by a steel hatch cover carries its cover's row as its `girderJoint` (the cover
 * rows are the hull solver's girder seams); one bound to her girder is shut (`opens` Infinity) and flagged in `bound`.
 */
export interface RideBoundFlood extends RideFlood {
  /** For each opening: shut until her girder breaks at the station nearest it (`girder: true`). */
  readonly bound: readonly boolean[];
}

/**
 * {@link rideFlood} with what the ride gives: `girderEdge` 'bound' shuts a girder-bound opening (`opens` Infinity, flagged
 * in `bound`) for the ride to open at the break, and `covers` names the openings steel hatch covers close, each with its
 * cover's row as its `girderJoint`.
 */
export function rideFloodWith(
  index: number,
  offsets: HullOffsets,
  compartments: readonly RideCompartment[] | undefined,
  openings: readonly RideOpening[] | undefined,
  damage: readonly RideDamage[],
  start: number,
  girderEdge: ((x: number) => number) | null | 'bound',
  covers: ReadonlyMap<string, number>,
): RideBoundFlood | null {
  const ship = `Ship ${index}`;
  if (compartments === undefined && openings === undefined) {
    if (covers.size) throw floodError(`${ship} has hatch covers but no openings for them to close.`);
    if (damage.length)
      throw floodError(`${ship}'s schedule fires damage "${damage[0]!.what}", but she has no compartments or openings for it to open.`);
    return null;
  }
  if (!Array.isArray(compartments) || !compartments.length)
    throw floodError(`${ship} has openings but no compartments: give each watertight space as { name, mesh }.`);
  const frame = toBody(offsets),
    names: string[] = [];
  const spaces: Compartment[] = compartments.map((c, k) => {
    if (typeof c?.name !== 'string' || !c.name || names.includes(c.name))
      throw floodError(`${ship} compartment ${k}: a name, unique in the ship.`);
    names.push(c.name);
    const v = c.mesh?.vertices,
      ix = c.mesh?.indices;
    if (!v || !ix || v.length % 3 || v.length < 12 || ix.length % 3 || ix.length < 12)
      throw floodError(`${ship} compartment "${c.name}": its mesh is a closed triangle mesh, 3 floats a vertex.`);
    const vertices = new Float64Array(v.length);
    for (let i = 0; i < v.length; i += 3) {
      if (![v[i], v[i + 1], v[i + 2]].every(Number.isFinite)) throw floodError(`${ship} compartment "${c.name}": vertex ${i / 3} is not finite.`);
      vertices.set(frame.point([v[i]!, v[i + 1]!, v[i + 2]!]), i);
    }
    const indices = Uint32Array.from(ix);
    // A turn between frames of opposite handedness reverses the winding; the hull's axes are right-handed both ways.
    return {
      mesh: { vertices, indices },
      ...(c.permeability !== undefined ? { permeability: c.permeability } : {}),
      ...(c.water !== undefined ? { water: c.water } : {}),
      ...(c.cargo !== undefined ? { cargo: c.cargo } : {}),
    };
  });
  const used = new Set<string>();
  const holes: Opening[] = (openings ?? []).map((o, k) => {
    const name = o?.name ?? `opening ${k}`,
      where = `${ship} opening "${name}"`;
    const from = names.indexOf(o?.from),
      to = o?.to === 'outside' ? 'outside' : names.indexOf(o?.to);
    if (from < 0) throw floodError(`${where}: "from" names one of her compartments (${names.join(', ')}).`);
    if (to !== 'outside' && to < 0) throw floodError(`${where}: "to" names one of her compartments or 'outside'.`);
    if (!finite3(o.centre) || !finite3(o.normal) || (o.axis !== undefined && !finite3(o.axis)))
      throw floodError(`${where}: centre, normal and axis are finite [x, y, z] in the model's frame.`);
    if ([o.damage, o.opens, o.girder || undefined].filter((v) => v !== undefined).length > 1)
      throw floodError(`${where}: give one of "damage", "opens" and "girder".`);
    if (o.girder !== undefined && typeof o.girder !== 'boolean') throw floodError(`${where}: "girder" is true or false.`);
    if (o.girder && !girderEdge) throw floodError(`${where}: "girder" opens it when her girder breaks; give her a girder.`);
    const cover = covers.get(name);
    if (cover !== undefined && (o.damage !== undefined || o.opens !== undefined || o.girder || o.collapse !== undefined))
      throw floodError(`${where}: a steel hatch cover closes it, so it opens when the cover gives way; give it no "damage", "opens", "girder" or "collapse".`);
    let opens: number | undefined;
    if (o.damage !== undefined) {
      if (typeof o.damage !== 'string' || !o.damage) throw floodError(`${where}: "damage" names a damage intent.`);
      used.add(o.damage);
      const hit = damage.find((d) => d.what === o.damage);
      opens = hit ? hit.time - start : Infinity;
    } else if (o.opens !== undefined) {
      if (!Number.isFinite(o.opens)) throw floodError(`${where}: "opens" is finite film seconds.`);
      opens = o.opens - start;
    }
    if (o.closes !== undefined && !(Number.isFinite(o.closes) || o.closes === Infinity))
      throw floodError(`${where}: "closes" is film seconds.`);
    const centre = frame.point(o.centre);
    return {
      from,
      to,
      centre,
      ...(cover !== undefined
        ? { girderJoint: cover }
        : o.girder && girderEdge !== 'bound'
          ? { girderJoint: girderEdge!(centre[0]) }
          : {}),
      normal: frame.vector(o.normal),
      ...(o.axis ? { axis: frame.vector(o.axis) } : {}),
      width: o.width,
      height: o.height,
      ...(o.discharge !== undefined ? { discharge: o.discharge } : {}),
      ...(opens !== undefined ? { opens } : o.girder && girderEdge === 'bound' ? { opens: Infinity } : {}),
      ...(o.closes !== undefined ? { closes: o.closes - start } : {}),
      ...(o.collapse !== undefined ? { collapse: o.collapse } : {}),
    };
  });
  for (const [name] of covers)
    if (!holes.some((_, k) => ((openings ?? [])[k]?.name ?? `opening ${k}`) === name))
      throw floodError(`${ship} hatch cover closes "${name}", which is none of her openings.`);
  for (const d of damage)
    if (!used.has(d.what))
      throw floodError(`${ship}'s schedule fires damage "${d.what}" at ${d.time} s, but none of her openings is bound to it.`);
  const key = JSON.stringify({
    names,
    compartments: spaces.map((c) => ({ ...c, mesh: { vertices: Array.from(c.mesh.vertices), indices: Array.from(c.mesh.indices) } })),
    openings: holes.map((o) => ({ ...o, opens: o.opens === Infinity ? 'never' : o.opens })),
    bound: (openings ?? []).map((o) => !!o.girder && girderEdge === 'bound'),
  });
  return { compartments: spaces, openings: holes, bound: (openings ?? []).map((o) => !!o.girder && girderEdge === 'bound'), names, key };
}

/** The deck-edge and top vertices of a hull mesh (body frame): its highest vertices, and all of them for its top. */
export function hullTops(offsets: HullOffsets): { readonly edge: Float64Array; readonly all: Float64Array } {
  return meshTops(offsets.mesh);
}

/** The deck-edge and top vertices of a closed mesh (body frame), as {@link hullTops} takes them. */
export function meshTops(mesh: { readonly vertices: ArrayLike<number> }): { readonly edge: Float64Array; readonly all: Float64Array } {
  const v = mesh.vertices;
  let top = -Infinity;
  for (let i = 1; i < v.length; i += 3) top = Math.max(top, v[i]!);
  const edge: number[] = [];
  for (let i = 0; i < v.length; i += 3) if (v[i + 1]! >= top - 1e-9) edge.push(v[i]!, v[i + 1]!, v[i + 2]!);
  return { edge: Float64Array.from(edge), all: Float64Array.from(v) };
}
