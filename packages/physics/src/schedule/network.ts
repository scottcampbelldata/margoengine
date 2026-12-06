// A route through a road network: the shortest way between two places over its edges, one-way streets kept, as a
// `pathRoute`. Takes the network `@margoengine/road` `importGeoJSON` and `importOSM` give (nodes and split edges), or
// any graph of that shape, so a road from OpenStreetMap or a GeoJSON file becomes a route a schedule runs on.
// Shortest paths by Dijkstra's algorithm with a binary heap (E. W. Dijkstra, "A note on two problems in connexion with
// graphs", Numerische Mathematik 1, 269-271, 1959; the heap as in Cormen, Leiserson, Rivest and Stein, Introduction to
// Algorithms, 3rd ed., MIT Press 2009, sections 6.5 and 24.3), edge costs their lengths in metres.
import { MargoError } from '@margoengine/math/errors';
import { pathRoute, type Route, type RouteLimit } from './route.js';

/** One edge of a {@link RouteNetwork}: its end nodes, the way it may be driven and, optionally, its points end to end. */
export interface RouteNetworkEdge {
  readonly from: number;
  readonly to: number;
  /** Relative to from-to: 'both' (default), 'forward' (from to to only) or 'reverse' (to to from only). */
  readonly direction?: 'both' | 'forward' | 'reverse';
  /** The edge's points `[x, y, z]` from `from` to `to` (default the two nodes). */
  readonly points?: readonly (readonly number[])[];
  /**
   * Its speed limit from `from` to `to` and back, m/s (Infinity, null or absent for none): `@margoengine/road`'s imports
   * read them from OSM `maxspeed` tags and GeoJSON properties.
   */
  readonly speedLimit?: number | null;
  readonly speedLimitReverse?: number | null;
}

/** A graph of places and the ways between them: `@margoengine/road`'s `RoadNetwork` is one (its `roads` are edges). */
export interface RouteNetwork {
  readonly nodes: readonly (readonly number[])[];
  readonly roads: readonly RouteNetworkEdge[];
}

/** A place in a network: a node index, or a world point `[x, y, z]` (its nearest node in plan). */
export type NetworkPlace = number | readonly [number, number, number];

/** Settings of {@link networkPath} and {@link networkRoute}. */
export interface NetworkRouteOptions {
  /** Places to pass on the way, in order (default none). */
  readonly via?: readonly NetworkPlace[];
  /** Ignore one-way directions, as a walker or a train on a two-way line would (default false). */
  readonly anyDirection?: boolean;
  /** The route's kind (default 'road') and turning radius at each corner, metres (default 0). */
  readonly kind?: string;
  readonly radius?: number;
}

/** A path found through a network: the nodes passed, the points end to end, its length, metres, and its limits. */
export interface NetworkPath {
  readonly nodes: readonly number[];
  readonly points: readonly (readonly [number, number, number])[];
  readonly length: number;
  /** Each edge's limit, m/s, over the points it spans (`from` and `to` index `points`); edges with none left out. */
  readonly limits: readonly { readonly from: number; readonly to: number; readonly speed: number }[];
}

const refuse = (problem: string) => new MargoError('state', `Network route: ${problem}`);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

interface Arc {
  readonly to: number;
  readonly cost: number;
  readonly points: readonly (readonly number[])[];
  /** Its limit this way, m/s (Infinity for none). */
  readonly limit: number;
}

function checkNetwork(network: RouteNetwork): Arc[][] {
  if (!network || !Array.isArray(network.nodes) || !Array.isArray(network.roads))
    throw refuse('pass a network { nodes, roads }, such as @margoengine/road importGeoJSON or importOSM gives.');
  const n = network.nodes.length;
  network.nodes.forEach((p, i) => {
    if (!Array.isArray(p) || p.length < 3 || ![p[0], p[1], p[2]].every(finite)) throw refuse(`node ${i} is not a finite [x, y, z].`);
  });
  const arcs: Arc[][] = Array.from({ length: n }, () => []);
  network.roads.forEach((e, i) => {
    if (!(Number.isInteger(e?.from) && Number.isInteger(e.to) && e.from >= 0 && e.to >= 0 && e.from < n && e.to < n))
      throw refuse(`road ${i} joins nodes that are not in the network.`);
    const direction = e.direction ?? 'both';
    if (!['both', 'forward', 'reverse'].includes(direction)) throw refuse(`road ${i}: direction is both, forward or reverse.`);
    const points = e.points ?? [network.nodes[e.from]!, network.nodes[e.to]!];
    if (!Array.isArray(points) || points.length < 2 || !points.every((p) => Array.isArray(p) && p.length >= 3 && [p[0], p[1], p[2]].every(finite)))
      throw refuse(`road ${i}: points are two or more finite [x, y, z].`);
    let cost = 0;
    for (let k = 1; k < points.length; k++)
      cost += Math.hypot(points[k]![0]! - points[k - 1]![0]!, points[k]![1]! - points[k - 1]![1]!, points[k]![2]! - points[k - 1]![2]!);
    const limit = (v: unknown, which: string) => {
      if (v === undefined || v === null) return Infinity;
      if (!(typeof v === 'number' && v > 0)) throw refuse(`road ${i}: ${which} is m/s above 0, Infinity or null.`);
      return v;
    };
    const ahead = limit(e.speedLimit, 'speedLimit'),
      back = limit(e.speedLimitReverse, 'speedLimitReverse');
    if (direction !== 'reverse') arcs[e.from]!.push({ to: e.to, cost, points, limit: ahead });
    if (direction !== 'forward') arcs[e.to]!.push({ to: e.from, cost, points: [...points].reverse(), limit: back });
  });
  return arcs;
}

function placeNode(network: RouteNetwork, place: NetworkPlace, what: string): number {
  if (typeof place === 'number') {
    if (!(Number.isInteger(place) && place >= 0 && place < network.nodes.length)) throw refuse(`${what} is node ${place}, not in the network.`);
    return place;
  }
  if (!Array.isArray(place) || place.length !== 3 || !place.every(finite)) throw refuse(`${what} is a node index or a finite [x, y, z].`);
  let best = -1,
    gap = Infinity;
  network.nodes.forEach((p, i) => {
    const d = Math.hypot(p[0]! - place[0], p[2]! - place[2]);
    if (d < gap) {
      gap = d;
      best = i;
    }
  });
  if (best < 0) throw refuse('the network has no nodes.');
  return best;
}

/** Dijkstra from `source` to `target` over `arcs`: the arcs taken, in order, or null when unreachable. */
function shortest(arcs: Arc[][], source: number, target: number): Arc[] | null {
  const n = arcs.length,
    dist = new Float64Array(n).fill(Infinity),
    prev: (Arc & { from: number })[] = new Array(n),
    heap: [number, number][] = [];
  const push = (d: number, v: number) => {
    heap.push([d, v]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]![0] <= heap[i]![0]) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0]!,
      last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  dist[source] = 0;
  push(0, source);
  while (heap.length) {
    const [d, v] = pop();
    if (d > dist[v]!) continue;
    if (v === target) break;
    for (const a of arcs[v]!) {
      const nd = d + a.cost;
      if (nd < dist[a.to]!) {
        dist[a.to] = nd;
        prev[a.to] = { ...a, from: v };
        push(nd, a.to);
      }
    }
  }
  if (!Number.isFinite(dist[target]!)) return null;
  const out: Arc[] = [];
  for (let v = target; v !== source; v = prev[v]!.from) out.push(prev[v]!);
  return out.reverse();
}

/**
 * The shortest path through `network` from `from` to `to`, by way of `via`, keeping one-way roads (unless
 * `anyDirection`). @throws MargoError ('state') for a malformed network, an unknown node or no way through.
 */
export function networkPath(network: RouteNetwork, from: NetworkPlace, to: NetworkPlace, options: NetworkRouteOptions = {}): NetworkPath {
  const arcs = checkNetwork(
    options.anyDirection ? { nodes: network?.nodes, roads: network?.roads?.map((r) => ({ ...r, direction: 'both' as const })) } : network,
  );
  const stops = [placeNode(network, from, 'from'), ...(options.via ?? []).map((v, i) => placeNode(network, v, `via ${i}`)), placeNode(network, to, 'to')];
  const nodes = [stops[0]!],
    points: [number, number, number][] = [[...network.nodes[stops[0]!]!].slice(0, 3) as [number, number, number]];
  let length = 0;
  const limits: { from: number; to: number; speed: number }[] = [];
  for (let k = 1; k < stops.length; k++) {
    if (stops[k] === stops[k - 1]) continue;
    const legs = shortest(arcs, stops[k - 1]!, stops[k]!);
    if (!legs) throw refuse(`no way from node ${stops[k - 1]} to node ${stops[k]}${options.anyDirection ? '' : ' keeping one-way roads'}.`);
    for (const a of legs) {
      nodes.push(a.to);
      length += a.cost;
      const first = points.length - 1;
      for (const p of a.points.slice(1)) {
        const last = points.at(-1)!;
        if (Math.hypot(p[0]! - last[0], p[1]! - last[1], p[2]! - last[2]) > 1e-9) points.push([p[0]!, p[1]!, p[2]!]);
      }
      if (a.limit !== Infinity && points.length - 1 > first) limits.push({ from: first, to: points.length - 1, speed: a.limit });
    }
  }
  if (points.length < 2) throw refuse('from and to are one place; give two places apart.');
  return { nodes, points, length, limits };
}

/**
 * The shortest way through `network` from `from` to `to` as a route (`pathRoute`, its corners rounded by `radius`),
 * with the nodes it passes. A GeoJSON or OpenStreetMap road comes in through `@margoengine/road` `importGeoJSON` or
 * `importOSM`; a schedule then runs on it as on any route.
 */
export function networkRoute(
  network: RouteNetwork,
  from: NetworkPlace,
  to: NetworkPlace,
  options: NetworkRouteOptions = {},
): Route & { readonly nodes: readonly number[] } {
  const path = networkPath(network, from, to, options);
  // Each edge's limit over its stretch of the route: a rounded corner between two edges splits at its middle.
  const knots = pathRoute(path.points, { kind: options.kind ?? 'road', ...(options.radius !== undefined ? { radius: options.radius } : {}) }).knots,
    limits: RouteLimit[] = path.limits.map((l) => ({ from: knots[l.from]!, to: knots[l.to]!, speed: l.speed }));
  const route = pathRoute(path.points, {
    kind: options.kind ?? 'road',
    ...(options.radius !== undefined ? { radius: options.radius } : {}),
    ...(limits.length ? { limits } : {}),
  });
  return { ...route, nodes: path.nodes };
}
