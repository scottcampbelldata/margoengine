// A ridden ship's hull girder: her weight, the sea's pressure on each strip and her floodwater summed along her length
// into the shear and bending each section carries, checked against the section's ultimate strength by the engine's
// `HullGirderSolver` (Smith's progressive collapse, IACS UR S11A Annex 3; O. F. Hughes and J. K. Paik, Ship Structural
// Analysis and Design, SNAME 2010, ch. 13), from the same physics state that moves her. Her default weight is her mass
// spread as her displacement is (the sectional-area curve at her design waterline, at her centre of gravity's height),
// so in still water her buoyancy and weight balance station by station and she carries no still-water moment; a loading
// manual's items (`weight`) replace it. The motion of her body (d'Alembert loads) comes from her last two states, and
// the loads are put in balance by her stations' mass (`balance: 'mass'`, KB-PHYS-GIRDERBALANCE1).
import { MargoError } from '@margoengine/math/errors';
import {
  addFloodWater,
  addSea,
  addWeight,
  bodyGravity,
  hullStrips,
  stationEdges,
  type BodyMotion,
  type FloodSpace,
  type WeightItem,
} from '../hull-girder/loads.js';
import type { HullSection } from '../hull-girder/section.js';
import type { HullMesh } from '../seakeeping/wetted.js';
import {
  HullGirderSolver,
  hullGirderCapacity,
  type HullGirderBreak,
  type HullGirderCapacity,
  type HullGirderParams,
} from '../hull-girder/solver.js';
import type { HullOffsets } from './offsets.js';

/** A ridden ship's girder: its midship section and how her weight lies along her. */
export interface RideGirder {
  /** Her midship section (`HullSection`): `y` up from her keel, `z` to port from her centreline, m. */
  readonly section?: HullSection;
  /**
   * Its capacity made beforehand (`hullGirderCapacity(section, { keel: -draught })`, which an asset can cache), instead
   * of `section`: making it takes seconds (KB-GIRDER-CAPACITYTIME1).
   */
  readonly capacity?: HullGirderCapacity;
  /** For a capacity made from `section`: envelope directions (default 24) and curvature steps (default 100). */
  readonly directions?: number;
  readonly steps?: number;
  /** Stations along her length (default 40). */
  readonly stations?: number;
  /**
   * Her weight along her, body frame (x forward from amidships, y up from the design waterline), summing to her mass
   * (default her mass spread as her displacement, at her centre of gravity's height).
   */
  readonly weight?: readonly WeightItem[];
  /** How the loads are balanced (default 'mass', a free hull's inertia relief; 'none' leaves them as given). */
  readonly balance?: 'mass' | 'none';
}

/** Her girder's state now: the most used section, and the breaks so far. */
export interface RideGirderState {
  /**
   * The highest utilisation of any checked section (1 breaks it), the edge and the x (body frame, m) it is at; once she
   * has broken, 1 at the first break. Its moment and shear are the last the girder carried there.
   */
  readonly utilisation: number;
  readonly edge: number;
  readonly x: number;
  /** Its vertical bending moment (hogging positive) and vertical shear there, N m and N. */
  readonly moment: number;
  readonly shear: number;
  /** Every break so far: edge, x, film time and mode. */
  readonly broken: readonly { readonly edge: number; readonly x: number; readonly time: number; readonly mode: 'bending' | 'shear' }[];
}

const girderError = (message: string) => new MargoError('state', `Ship ride girder: ${message}`);

/** Her mass spread as her displacement is: one item a station, at height `y`. */
export function displacementWeight(offsets: HullOffsets, edges: ArrayLike<number>, mass: number, y: number): WeightItem[] {
  const { x, y: wl, b } = offsets,
    nw = wl.length;
  // The immersed sectional area at each station: 2 x half-breadth integrated over the waterlines up to 0.
  const area = Array.from(x, (_, i) => {
    let a = 0;
    for (let j = 1; j < nw; j++) {
      const y0 = wl[j - 1]!,
        y1 = Math.min(wl[j]!, 0);
      if (y1 <= y0) continue;
      const b0 = b[i * nw + j - 1]!,
        b1 = b[i * nw + j]! + ((b[i * nw + j]! - b0) * (y1 - wl[j]!)) / (wl[j]! - y0 || 1);
      a += (b0 + b1) * (y1 - y0);
    }
    return a;
  });
  const at = (s: number) => {
    if (s <= x[0]! || s >= x[x.length - 1]!) return 0;
    let i = 1;
    while (x[i]! < s) i++;
    const f = (s - x[i - 1]!) / (x[i]! - x[i - 1]!);
    return area[i - 1]! + f * (area[i]! - area[i - 1]!);
  };
  const shares: number[] = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const a = edges[k]!,
      c = edges[k + 1]!;
    let v = 0;
    for (let s = 0; s < 16; s++) v += at(a + ((c - a) * (s + 0.5)) / 16);
    shares.push((v * (c - a)) / 16);
  }
  const total = shares.reduce((p, q) => p + q, 0);
  if (!(total > 0)) throw girderError('her hull has no displacement to spread her weight by; give `weight`.');
  return shares.map((v, k) => ({ mass: (mass * v) / total, from: edges[k]!, to: edges[k + 1]!, y }));
}

/** One ship's girder (or one piece's, once she has broken) as the ride runs it. */
export interface RideGirderRun {
  readonly solver: HullGirderSolver;
  readonly edges: Float64Array;
  /** The whole ship's index of this girder's first edge (0 for the whole; a piece's girder runs on her own stations). */
  readonly offset: number;
  /** Her capacity, weight items and balance, which her pieces' girders take their shares of. */
  readonly capacity: HullGirderCapacity;
  readonly weight: readonly WeightItem[];
  readonly balance: 'mass' | 'none';
  params(ship: GirderShip): HullGirderParams;
  /** After each world step: her motion for the next step's d'Alembert loads. */
  track(rotation: readonly number[], velocity: readonly number[], spin: readonly number[], h: number): void;
  state(start: number): RideGirderState;
  readonly key: string;
}

/** What the girder's loads read of the ride each step. */
export interface GirderShip {
  readonly body: { readonly position: readonly number[]; readonly rotation: readonly [number, number, number, number] };
  readonly sea: Parameters<typeof addSea>[3];
  /** The sea's density, kg/m^3, for the floodwater. */
  readonly density: number;
  /** The compartments (body frame) and their accepted water, m^3, or null. */
  flood(): { readonly spaces: readonly FloodSpace[]; readonly water: readonly number[] } | null;
}

const unrotate = (q: readonly number[], v: readonly number[]): [number, number, number] => {
  const [x, y, z, w] = q as [number, number, number, number],
    a = -x,
    bq = -y,
    c = -z;
  const tx = 2 * (bq * v[2]! - c * v[1]!),
    ty = 2 * (c * v[0]! - a * v[2]!),
    tz = 2 * (a * v[1]! - bq * v[0]!);
  return [v[0]! + w * tx + (bq * tz - c * ty), v[1]! + w * ty + (c * tx - a * tz), v[2]! + w * tz + (a * ty - bq * tx)];
};

/** Sets up ship `index`'s girder from her hull, mass and centre of gravity. */
export function rideGirder(index: number, girder: RideGirder, offsets: HullOffsets, mass: number, centreY: number): RideGirderRun {
  if (!girder || (girder.section === undefined) === (girder.capacity === undefined))
    throw girderError(`ship ${index}: a girder needs her midship section or its capacity, one of them.`);
  if (girder.section && !Array.isArray(girder.section.panels))
    throw girderError(`ship ${index}: a section is { panels, frameSpacing }.`);
  const stations = girder.stations ?? 40;
  if (!Number.isInteger(stations) || stations < 4 || stations > 400) throw girderError(`ship ${index}: stations are a whole 4 to 400.`);
  const v = offsets.mesh.vertices;
  let lo = Infinity,
    hi = -Infinity;
  for (let k = 0; k < v.length; k += 3) (lo = Math.min(lo, v[k]!)), (hi = Math.max(hi, v[k]!));
  const pad = (hi - lo) * 1e-6,
    edges = stationEdges(lo - pad, hi + pad, stations),
    strips = hullStrips(offsets.mesh, edges),
    capacity =
      girder.capacity ??
      hullGirderCapacity(girder.section!, {
        keel: -offsets.draft,
        ...(girder.directions !== undefined ? { count: girder.directions } : {}),
        ...(girder.steps !== undefined ? { steps: girder.steps } : {}),
      }),
    weight = girder.weight ?? displacementWeight(offsets, edges, mass, centreY);
  const sum = weight.reduce((p, w) => p + w.mass, 0);
  if (!(Math.abs(sum - mass) <= 1e-6 * mass))
    throw girderError(`ship ${index}: her weight items sum to ${sum} kg, not her mass of ${mass} kg.`);
  const balance = girder.balance ?? 'mass';
  if (balance !== 'mass' && balance !== 'none') throw girderError(`ship ${index}: balance is 'mass' or 'none'.`);
  return girderRun(
    `ride-girder-${index}`,
    capacity,
    edges,
    strips,
    weight,
    balance,
    0,
    JSON.stringify({
      // Revision 2: with a girder her centre of gravity and inertia are her weight items' (so her pieces make her up).
      revision: 2,
      capacity: girder.capacity ?? { section: girder.section, directions: girder.directions ?? 24, steps: girder.steps ?? 100 },
      stations,
      weight: girder.weight ?? 'displacement',
      balance,
    }),
  );
}

/**
 * A piece's girder once she has broken: her capacity on the piece's own stations (`edges`, a run of hers from `offset`),
 * loaded by the piece's weight items, the sea on its hull and its floodwater, from the piece's own motion.
 */
export function pieceGirder(
  id: string,
  capacity: HullGirderCapacity,
  edges: Float64Array,
  mesh: HullMesh,
  weight: readonly WeightItem[],
  balance: 'mass' | 'none',
  offset: number,
): RideGirderRun {
  return girderRun(id, capacity, edges, hullStrips(mesh, edges), weight, balance, offset, '');
}

function girderRun(
  id: string,
  capacity: HullGirderCapacity,
  edges: Float64Array,
  strips: ReturnType<typeof hullStrips>,
  weight: readonly WeightItem[],
  balance: 'mass' | 'none',
  offset: number,
  key: string,
): RideGirderRun {
  const solver = new HullGirderSolver({ id });
  let motion: BodyMotion = { acceleration: [0, 0, 0], angularVelocity: [0, 0, 0], angularAcceleration: [0, 0, 0] },
    last: { v: number[]; w: number[] } | null = null;
  return {
    solver,
    edges,
    offset,
    capacity,
    weight,
    balance,
    params: (ship) => ({
      edges,
      capacities: [capacity],
      balance,
      loads: ({ loads, time }) => {
        // Once broken she is two girders whose loads come from each part's own motion; until the ride splits her
        // (splitHull), the whole's loads are not read past the first break, so no false break follows it.
        if (solver.breaks().length) return;
        const q = ship.body.rotation,
          frame = { gravity: bodyGravity(q), motion };
        addWeight(loads, weight, frame);
        addSea(loads, strips, { position: ship.body.position as [number, number, number], rotation: q }, ship.sea, time);
        const flood = ship.flood();
        if (flood) addFloodWater(loads, flood.spaces, flood.water, ship.density, frame);
      },
    }),
    track(rotation, velocity, spin, h) {
      if (last)
        motion = {
          acceleration: unrotate(rotation, velocity.map((c, i) => (c - last!.v[i]!) / h)),
          angularVelocity: unrotate(rotation, spin),
          angularAcceleration: unrotate(rotation, spin.map((c, i) => (c - last!.w[i]!) / h)),
        };
      last = { v: [...velocity], w: [...spin] };
    },
    state(start) {
      const breaks = solver.breaks();
      let utilisation = -Infinity,
        edge = -1;
      if (breaks.length) (edge = breaks[0]!.edge), (utilisation = 1);
      else
        for (let k = 0; k < edges.length; k++) {
          const u = solver.read(k).utilisation;
          if (u > utilisation) (utilisation = u), (edge = k);
        }
      const at = solver.read(edge);
      return {
        utilisation,
        edge: edge + offset,
        x: edges[edge]!,
        moment: at.vertical,
        shear: at.shearVertical,
        broken: breaks.map((b: HullGirderBreak) => ({ edge: b.edge + offset, x: b.x, time: start + b.time, mode: b.mode })),
      };
    },
    key,
  };
}
