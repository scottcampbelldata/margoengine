// Collision volumes taken from the model that is drawn, so no application authors them by hand: each volume is the
// convex hull of a mesh's own vertices. The `plan` entry re-exports this.
import { rangeError, typeError } from '../../shared/errors.js';
import { ConvexHullVolume } from '@margoengine/kinematics-constraints';
import { planPathSync, type PlanOptions } from './plan.js';
import type { Robot, RobotHullShape } from './robot.js';

/**
 * Mesh vertices: the flat `positions` of an `@margoengine/geometry` mesh, or the `vertices` of a core `Geometry` (six
 * numbers each, the position first).
 */
export type ModelGeometry = { positions: ArrayLike<number> } | { vertices: ArrayLike<number> };

/** A geometry, or a placed one such as a core `Mesh` (its `matrix` is its world matrix). */
export type ModelPart =
  | ModelGeometry
  | {
      geometry: ModelGeometry | null;
      /** Column-major affine matrix of 16 values placing the geometry. Defaults to the identity. */
      matrix?: ArrayLike<number>;
    };

/** One part, or several that make one body. */
export type ModelParts = ModelPart | readonly ModelPart[];

/** Options of {@link planRouteSync}. */
export interface RouteOptions extends Omit<PlanOptions, 'colliders' | 'signal'> {
  /** Obstacles from the model, one convex hull per entry; give a concave body as several entries. Default none. */
  avoid?: readonly ModelParts[];
}

/** What {@link planRouteSync} returns. */
export interface Route {
  /** Configurations from the first waypoint to the last. */
  path: Float64Array[];
  /** Gap from a configuration to the nearest obstacle, as {@link Robot.clearance} measures it. */
  clearance(q: ArrayLike<number>): number;
}

function modelPoints(parts: ModelParts): number[] {
  const list = (Array.isArray(parts) ? parts : [parts]) as readonly ModelPart[],
    points: number[] = [];
  for (const part of list) {
    const placed = part && 'geometry' in part,
      geometry = (placed ? part.geometry : part) as {
        positions?: ArrayLike<number>;
        vertices?: ArrayLike<number>;
      } | null,
      vertices = geometry?.positions ?? geometry?.vertices,
      stride = geometry?.positions ? 3 : 6,
      m = (placed && part.matrix) || null;
    if (!vertices?.length || vertices.length % stride !== 0)
      throw typeError('A model part needs a geometry with positions (or core vertices)', 'kinematics');
    if (m && (m.length !== 16 || m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1))
      throw rangeError('A model part matrix must be a column-major affine matrix of 16 values', 'kinematics');
    for (let i = 0; i < vertices.length; i += stride) {
      const x = vertices[i],
        y = vertices[i + 1],
        z = vertices[i + 2];
      if (!m) points.push(x, y, z);
      else for (let r = 0; r < 3; r++) points.push(m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
    }
  }
  if (!points.length) throw rangeError('A model body needs at least one part', 'kinematics');
  return points;
}

/** The convex hull of a body's mesh vertices as an obstacle. It holds the mesh, so a hollow is filled. */
export function modelVolume(parts: ModelParts): ConvexHullVolume {
  const points = modelPoints(parts);
  return new ConvexHullVolume({ points, maxPoints: points.length / 3 });
}

/** The convex hull of a link's mesh vertices as a `Robot` shape; the parts are placed in that joint's frame. */
export function modelShape(joint: number | string | null, parts: ModelParts): RobotHullShape {
  return { joint, points: modelPoints(parts) };
}

/**
 * Plans through waypoints, one {@link planPathSync} per leg, keeping the robot clear of the `avoid` bodies.
 * @throws RangeError with fewer than two waypoints, or naming the first leg that has no clear path.
 */
export function planRouteSync(robot: Robot, waypoints: readonly ArrayLike<number>[], options?: RouteOptions): Route {
  if (!(waypoints?.length >= 2)) throw rangeError('A route needs at least two waypoints', 'kinematics');
  const { avoid = [], ...plan } = options ?? {},
    volumes = avoid.map(modelVolume),
    path: Float64Array[] = [Float64Array.from(waypoints[0])];
  for (let i = 1; i < waypoints.length; i++) {
    const leg = planPathSync(robot, waypoints[i - 1], waypoints[i], { ...plan, colliders: volumes });
    if (leg.status !== 'found') throw rangeError(`No clear path to waypoint ${i} (${leg.status})`, 'kinematics');
    path.push(...leg.path.slice(1));
  }
  return { path, clearance: (q) => robot.clearance(q, volumes, plan.selfCollision) };
}
