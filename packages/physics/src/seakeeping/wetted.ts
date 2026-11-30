// The water's load on a hull (SEA-08): the pressure of the water integrated over the wetted part of the hull's surface, the
// hull a closed triangle mesh wound outward. Each triangle is cut where the sea's surface crosses it: a vertex is wet when it
// lies under the surface above it, an edge from a wet vertex to a dry one is cut where the surface meets it (the linear guess
// s = h_A / (h_A - h_B) from the two heights over the surface, then two secant steps that ask the surface again, a fixed
// count so the cut is the same everywhere), and a triangle with one wet corner leaves a triangle, with two a quadrilateral,
// split in two (Kerner, "Water interaction model for boats in video games", 2015). The force is -integral of p n dA and the
// moment about a point c -integral of p (r - c) x n dA, summed in f64 in the mesh's order.
//
// The pressure is the sea's: hydrostatic below the mean level plus the waves' dynamic pressure, stretched so it is 0 at the
// surface itself (Wheeler stretching; Giorgi, Sirigu, Bonfanti, Bracco and Mattiazzo, "Fast nonlinear Froude-Krylov force
// calculation for prismatic floating platforms", J. Ocean Eng. Mar. Energy 2021, compare it with the other cheap choices and
// keep it), which is the nonlinear Froude-Krylov load over the instantaneous wetted surface. A sea that gives no pressure is
// taken as still water to its local surface, rho g (eta - y). Each piece is integrated by Dunavant's six-point rule of degree
// four (Dunavant, "High degree efficient symmetrical Gaussian quadrature rules for the triangle", IJNME 21(6), 1985): the
// hydrostatic force (degree one) and moment (degree two) are exact, and the waves' pressure, smooth over a piece much
// smaller than a wavelength, is close.

/** A point or a direction, x, y (up), z. */
export type Vec3 = readonly [number, number, number];
/** A rotation as a unit quaternion x, y, z, w. */
export type Quat = readonly [number, number, number, number];

/** The water a hull floats in: its surface and, optionally, its pressure. Distances in metres, y up, times in seconds. */
export interface SeaQuery {
  /** The height of the water's surface over (x, z) at time t. */
  elevation(x: number, z: number, t: number): number;
  /**
   * The surface's height at `count` places at time t, each the bits {@link SeaQuery.elevation} gives it: `places` holds
   * x, z pairs, `out` takes one height a place. Optional, for a sea that answers many places faster in one call (a native
   * sea's batch); {@link wettedLoads} asks it for all of a call's corners at once, then for each secant step of its cuts.
   */
  elevations?(places: Float64Array, count: number, t: number, out: Float64Array): void;
  /**
   * The gauge pressure of the water (Pa) at (x, y, z) under the surface at time t: hydrostatic plus the waves' dynamic
   * pressure, 0 at the surface. Left out, the water is still to its local surface: rho g (eta - y).
   */
  pressure?(x: number, y: number, z: number, t: number): number;
  /**
   * The pressure at `count` points at time t, each the bits {@link SeaQuery.pressure} gives it: `points` holds x, y, z
   * triples, `out` takes one pressure a point. Optional, for a sea that answers many points faster in one call (a native
   * sea's batch); {@link wettedLoads} asks it for all of a call's quadrature points at once.
   */
  pressures?(points: Float64Array, count: number, t: number, out: Float64Array): void;
  /** The water's density, kg/m^3 (default sea water, 1025). */
  readonly density?: number;
}

/** A closed hull: vertices (x, y, z each, in the body's frame) and triangles of three vertex indices, wound outward. */
export interface HullMesh {
  readonly vertices: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

/** Where a hull is: the body's position and rotation (its frame's origin, as the mesh's vertices are given). */
export interface HullPose {
  readonly position: Vec3;
  readonly rotation: Quat;
}

/** The water's load on a hull at an instant. */
export interface WettedLoads {
  /** Force, N, world axes. */
  force: [number, number, number];
  /** Moment about the point asked for, N m, world axes. */
  torque: [number, number, number];
  /** Wetted area, m^2. */
  area: number;
}

/** Gravity's pull, m/s^2. */
export const GRAVITY = 9.81;
/** Sea water's density, kg/m^3. */
export const SEA_WATER = 1025;

// Dunavant's degree-four rule on the triangle: barycentric coordinates and weights (the weights add to 1).
const A1 = 0.445948490915965,
  B1 = 0.10810301816807,
  W1 = 0.223381589678011,
  A2 = 0.091576213509771,
  B2 = 0.816847572980459,
  W2 = 0.109951743655322;
const RULE: readonly (readonly [number, number, number, number])[] = [
  [B1, A1, A1, W1],
  [A1, B1, A1, W1],
  [A1, A1, B1, W1],
  [B2, A2, A2, W2],
  [A2, B2, A2, W2],
  [A2, A2, B2, W2],
];
/** Secant steps after the linear guess, where an edge is cut by the surface. */
const SECANT_STEPS = 2;

function rotate(q: Quat, v: Vec3): [number, number, number] {
  const [x, y, z, w] = q,
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/**
 * The form drag of a hull moving through the water: on each wet piece facing the way it moves, the stagnation pressure
 * 1/2 rho C (v . n)^2 (Newton's impact model of drag; with C = 1.05, Hoerner's cube, a box face-on takes the cube's drag).
 * `velocity(x, y, z, out)` writes the surface's velocity relative to the water at a point (world, m/s).
 */
export interface WettedDrag {
  readonly coefficient: number;
  velocity(x: number, y: number, z: number, out: [number, number, number]): void;
}

/** Hoerner's drag coefficient of a cube face-on (*Fluid-Dynamic Drag*, 1965). */
export const FORM_DRAG = 1.05;

/**
 * The water's load on `hull` at `pose` in `sea` at time `t`: the force, the moment about `about` and the wetted area.
 * Writes into `out` when given. With `drag`, each wet piece also takes its form drag.
 * An open cavity excludes the half-space behind `cavityNormal` through `about` from the water load.
 */
export function wettedLoads(
  hull: HullMesh,
  pose: HullPose,
  sea: SeaQuery,
  t: number,
  about: Vec3,
  out?: WettedLoads,
  drag?: WettedDrag,
  cavityNormal?: Vec3,
): WettedLoads {
  const loads = out ?? { force: [0, 0, 0], torque: [0, 0, 0], area: 0 };
  wettedLoadsMany([hull], pose, sea, t, about, [loads], drag, cavityNormal);
  return loads;
}

// The pieces and quadrature points of a wettedLoadsMany call, grown as needed and reused (a call made from inside another,
// from a sea's or a drag's callback, takes its own): each piece's three corners, each kept point (six a piece of positive
// area) and its pressure.
interface WettedScratch {
  pieces: Float64Array;
  points: Float64Array;
  pressures: Float64Array;
}
const freshScratch = (): WettedScratch => ({
  pieces: new Float64Array(9 * 256),
  points: new Float64Array(3 * 6 * 256),
  pressures: new Float64Array(6 * 256),
});
const sharedScratch = freshScratch();
let scratchBusy = false;

/**
 * {@link wettedLoads} of several meshes at one pose, `outs[m]` taking mesh `m`'s: the same bits as one call a mesh. The
 * pieces of every mesh are cut first and the pressure at all their quadrature points asked in one go, through the sea's
 * `pressures` where it has one (a native sea evaluates them in one batch, split among its helpers), then each mesh's
 * pieces are summed in their own order, each point's pressure the same bits a call a point gives.
 */
export function wettedLoadsMany(
  hulls: readonly HullMesh[],
  pose: HullPose,
  sea: SeaQuery,
  t: number,
  about: Vec3,
  outs: readonly WettedLoads[],
  drag?: WettedDrag,
  cavityNormal?: Vec3,
): void {
  const nested = scratchBusy;
  scratchBusy = true;
  try {
    wettedLoadsInto(nested ? freshScratch() : sharedScratch, hulls, pose, sea, t, about, outs, drag, cavityNormal);
  } finally {
    scratchBusy = nested;
  }
}

function wettedLoadsInto(
  scratch: WettedScratch,
  hulls: readonly HullMesh[],
  pose: HullPose,
  sea: SeaQuery,
  t: number,
  about: Vec3,
  outs: readonly WettedLoads[],
  drag?: WettedDrag,
  cavityNormal?: Vec3,
): void {
  const rho = sea.density ?? SEA_WATER,
    ends = new Int32Array(hulls.length);
  let pieces = 0,
    points = 0,
    pieceRows = scratch.pieces,
    pointRows = scratch.points,
    pressureRows = scratch.pressures;
  // The sea's height at `count` places (x, z pairs), through its batch where it has one.
  const heights = (places: Float64Array, count: number, into: Float64Array): void => {
    if (count === 0) return;
    if (sea.elevations) sea.elevations(places, count, t, into);
    else for (let i = 0; i < count; i++) into[i] = sea.elevation(places[2 * i]!, places[2 * i + 1]!, t);
  };
  // A piece kept: its corners, and its six quadrature points when its area is above 0 (the sum skips the others).
  const keep = (p0: Vec3, p1: Vec3, p2: Vec3): void => {
    if (9 * (pieces + 1) > pieceRows.length) pieceRows = scratch.pieces = grown(pieceRows, 9 * (pieces + 1));
    const at = 9 * pieces++;
    pieceRows[at] = p0[0];
    pieceRows[at + 1] = p0[1];
    pieceRows[at + 2] = p0[2];
    pieceRows[at + 3] = p1[0];
    pieceRows[at + 4] = p1[1];
    pieceRows[at + 5] = p1[2];
    pieceRows[at + 6] = p2[0];
    pieceRows[at + 7] = p2[1];
    pieceRows[at + 8] = p2[2];
    if (!(normal(pieceRows, at)[3] > 0)) return;
    if (3 * (points + 6) > pointRows.length) pointRows = scratch.points = grown(pointRows, 3 * (points + 6));
    for (const [u, v, w] of RULE) {
      const p = 3 * points++;
      pointRows[p] = u * p0[0] + v * p1[0] + w * p2[0];
      pointRows[p + 1] = u * p0[1] + v * p1[1] + w * p2[1];
      pointRows[p + 2] = u * p0[2] + v * p1[2] + w * p2[2];
    }
  };
  const piece = cavityNormal
    ? (a: Vec3, b: Vec3, c: Vec3) => {
        const triangle = [a, b, c] as const,
          polygon: Vec3[] = [];
        let previous: Vec3 = c,
          before = planeDistance(c, about, cavityNormal);
        for (const vertex of triangle) {
          const after = planeDistance(vertex, about, cavityNormal);
          if (before < 0 !== after < 0) {
            const f = before / (before - after);
            polygon.push([
              previous[0] + f * (vertex[0] - previous[0]),
              previous[1] + f * (vertex[1] - previous[1]),
              previous[2] + f * (vertex[2] - previous[2]),
            ]);
          }
          if (after >= 0) polygon.push(vertex);
          previous = vertex;
          before = after;
        }
        for (let i = 2; i < polygon.length; i++) keep(polygon[0]!, polygon[i - 1]!, polygon[i]!);
      }
    : keep;
  // Every mesh's corners in the world and their heights over the surface, all asked in one batch.
  let corners = 0;
  for (const hull of hulls) corners += hull.vertices.length / 3;
  const world = new Float64Array(3 * corners),
    places = new Float64Array(2 * corners),
    height = new Float64Array(corners),
    firsts = new Int32Array(hulls.length);
  for (let m = 0, at = 0; m < hulls.length; m++) {
    const vertices = hulls[m]!.vertices;
    firsts[m] = at;
    for (let i = 0; i < vertices.length / 3; i++, at++) {
      const p = rotate(pose.rotation, [vertices[3 * i]!, vertices[3 * i + 1]!, vertices[3 * i + 2]!]);
      world[3 * at] = p[0] + pose.position[0];
      world[3 * at + 1] = p[1] + pose.position[1];
      world[3 * at + 2] = p[2] + pose.position[2];
      places[2 * at] = world[3 * at]!;
      places[2 * at + 1] = world[3 * at + 2]!;
    }
  }
  heights(places, corners, height);
  for (let i = 0; i < corners; i++) height[i] = world[3 * i + 1]! - height[i]!;
  const at = (i: number): [number, number, number] => [world[3 * i]!, world[3 * i + 1]!, world[3 * i + 2]!];
  // Each wet triangle's plan in mesh order, and the edges the surface cuts: from wet `a` (height ha < 0) to dry `b`
  // (hb >= 0), the linear guess and then SECANT_STEPS secant steps that ask the surface again, each step of every edge
  // asked in one batch (an edge's steps depend on its own heights alone).
  const plans: { mesh: number; wet: number; a: Vec3; b: Vec3; c: Vec3; cuts: [number, number] }[] = [],
    edges: { a: Vec3; b: Vec3; lo: number; flo: number; hi: number; fhi: number; s: number; open: boolean }[] = [];
  const cutOf = (a: Vec3, ha: number, b: Vec3, hb: number): number =>
    edges.push({ a, b, lo: 0, flo: ha, hi: 1, fhi: hb, s: ha / (ha - hb), open: true }) - 1;
  for (let m = 0; m < hulls.length; m++) {
    const loads = outs[m]!;
    loads.force[0] = loads.force[1] = loads.force[2] = 0;
    loads.torque[0] = loads.torque[1] = loads.torque[2] = 0;
    loads.area = 0;
    const { indices } = hulls[m]!,
      first = firsts[m]!,
      own = height.subarray(first, first + hulls[m]!.vertices.length / 3);
    if ('surfacePiercing' in loads) loads.surfacePiercing = own.some((h) => h < 0) && own.some((h) => h >= 0);
    for (let k = 0; k + 2 < indices.length; k += 3) {
      const i = [first + indices[k]!, first + indices[k + 1]!, first + indices[k + 2]!],
        h = [height[i[0]!]!, height[i[1]!]!, height[i[2]!]!],
        wet = (h[0]! < 0 ? 1 : 0) + (h[1]! < 0 ? 1 : 0) + (h[2]! < 0 ? 1 : 0);
      if (wet === 0) continue;
      const p = [at(i[0]!), at(i[1]!), at(i[2]!)];
      if (wet === 3) {
        plans.push({ mesh: m, wet, a: p[0]!, b: p[1]!, c: p[2]!, cuts: [-1, -1] });
        continue;
      }
      // Turn the corners so the odd one out comes first, keeping their order round the triangle (and so the winding).
      let odd = 0;
      for (let c = 0; c < 3; c++) if (h[c]! < 0 === (wet === 1)) odd = c;
      const a = p[odd]!,
        b = p[(odd + 1) % 3]!,
        c = p[(odd + 2) % 3]!,
        ha = h[odd]!,
        hb = h[(odd + 1) % 3]!,
        hc = h[(odd + 2) % 3]!;
      // Only `a` wet: the cuts a to b and a to c; only `a` dry: b to a and c to a.
      const cuts: [number, number] =
        wet === 1 ? [cutOf(a, ha, b, hb), cutOf(a, ha, c, hc)] : [cutOf(b, hb, a, ha), cutOf(c, hc, a, ha)];
      plans.push({ mesh: m, wet, a, b, c, cuts });
    }
  }
  const asked = new Float64Array(2 * edges.length),
    answers = new Float64Array(edges.length),
    open: number[] = [];
  for (let step = 0; step < SECANT_STEPS; step++) {
    open.length = 0;
    edges.forEach((e, j) => {
      if (!e.open) return;
      asked[2 * open.length] = e.a[0] + e.s * (e.b[0] - e.a[0]);
      asked[2 * open.length + 1] = e.a[2] + e.s * (e.b[2] - e.a[2]);
      open.push(j);
    });
    heights(asked, open.length, answers);
    open.forEach((j, q) => {
      const e = edges[j]!,
        f = e.a[1] + e.s * (e.b[1] - e.a[1]) - answers[q]!;
      if (f < 0) {
        e.lo = e.s;
        e.flo = f;
      } else {
        e.hi = e.s;
        e.fhi = f;
      }
      if (!(e.fhi - e.flo > 0)) e.open = false;
      else e.s = e.lo - (e.flo * (e.hi - e.lo)) / (e.fhi - e.flo);
    });
  }
  const cutAt = (j: number): [number, number, number] => {
    const { a, b, s } = edges[j]!;
    return [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1]), a[2] + s * (b[2] - a[2])];
  };
  // The pieces, in mesh and triangle order.
  for (let k = 0, m = 0; m < hulls.length; m++) {
    for (; k < plans.length && plans[k]!.mesh === m; k++) {
      const { wet, a, b, c, cuts } = plans[k]!;
      if (wet === 3) piece(a, b, c);
      else if (wet === 1) piece(a, cutAt(cuts[0]), cutAt(cuts[1]));
      else {
        // The quadrilateral ab, b, c, ca, in two triangles.
        const ab = cutAt(cuts[0]),
          ca = cutAt(cuts[1]);
        piece(ab, b, c);
        piece(ab, c, ca);
      }
    }
    ends[m] = pieces;
  }
  // The pressure at every kept point, in their order.
  if (points > pressureRows.length) pressureRows = scratch.pressures = grown(pressureRows, points);
  if (sea.pressures && points > 0) sea.pressures(pointRows, points, t, pressureRows);
  else
    for (let q = 0; q < points; q++) {
      const x = pointRows[3 * q]!,
        y = pointRows[3 * q + 1]!,
        z = pointRows[3 * q + 2]!;
      if (sea.pressure) pressureRows[q] = sea.pressure(x, y, z, t);
      else {
        const below = sea.elevation(x, z, t) - y;
        pressureRows[q] = below > 0 ? rho * GRAVITY * below : 0;
      }
    }
  // Each mesh's pieces summed in their order: -p n dA over each, its moment about `about`.
  const moving: [number, number, number] = [0, 0, 0];
  let q = 0;
  for (let m = 0, from = 0; m < hulls.length; from = ends[m++]!) {
    const loads = outs[m]!;
    for (let k = from; k < ends[m]!; k++) {
      // Twice the area times the outward normal.
      const [nx, ny, nz, length] = normal(pieceRows, 9 * k);
      if (!(length > 0)) continue;
      loads.area += length / 2;
      for (const [, , , weight] of RULE) {
        const x = pointRows[3 * q]!,
          y = pointRows[3 * q + 1]!,
          z = pointRows[3 * q + 2]!;
        let p = pressureRows[q++]!;
        if (drag) {
          drag.velocity(x, y, z, moving);
          const vn = (moving[0] * nx + moving[1] * ny + moving[2] * nz) / length;
          if (vn > 0) p += 0.5 * rho * drag.coefficient * vn * vn;
        }
        // -p n dA: the push of the water into the hull, half the cross product being n dA over the piece.
        const f = (-weight * p) / 2,
          fx = f * nx,
          fy = f * ny,
          fz = f * nz,
          rx = x - about[0],
          ry = y - about[1],
          rz = z - about[2];
        loads.force[0] += fx;
        loads.force[1] += fy;
        loads.force[2] += fz;
        loads.torque[0] += ry * fz - rz * fy;
        loads.torque[1] += rz * fx - rx * fz;
        loads.torque[2] += rx * fy - ry * fx;
      }
    }
  }
}

// The scratch of `normal`.
const pieceNormal: [number, number, number, number] = [0, 0, 0, 0];

/** The piece whose corners start at `at`: e1 x e2 (twice the area times the outward normal) and its length. */
function normal(rows: Float64Array, at: number): [number, number, number, number] {
  const p0x = rows[at]!,
    p0y = rows[at + 1]!,
    p0z = rows[at + 2]!,
    e1x = rows[at + 3]! - p0x,
    e1y = rows[at + 4]! - p0y,
    e1z = rows[at + 5]! - p0z,
    e2x = rows[at + 6]! - p0x,
    e2y = rows[at + 7]! - p0y,
    e2z = rows[at + 8]! - p0z,
    nx = e1y * e2z - e1z * e2y,
    ny = e1z * e2x - e1x * e2z,
    nz = e1x * e2y - e1y * e2x;
  pieceNormal[0] = nx;
  pieceNormal[1] = ny;
  pieceNormal[2] = nz;
  pieceNormal[3] = Math.sqrt(nx * nx + ny * ny + nz * nz);
  return pieceNormal;
}

function grown(rows: Float64Array, need: number): Float64Array {
  let size = rows.length;
  while (size < need) size *= 2;
  const next = new Float64Array(size);
  next.set(rows);
  return next;
}

function planeDistance(point: Vec3, origin: Vec3, normal: Vec3): number {
  return (point[0] - origin[0]) * normal[0] + (point[1] - origin[1]) * normal[1] + (point[2] - origin[2]) * normal[2];
}
