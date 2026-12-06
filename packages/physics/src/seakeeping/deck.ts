// Green water (SEA-08): the sea coming over a hull's deck edge, running across the deck and off it, and its weight on the
// hull. Zhang and Reed, "Green water effect on ship motions and loads via dam breaking model", IWWWFB 39, 2024: shallow
// water on the deck, in the deck's moving frame, with gravity replaced by the frame's effective acceleration (their eqs. 1-2:
// G = Z0'' cos(theta) - X0'' sin(theta) + g cos(theta) cos(phi)), the deck's pressure hydrostatic, p = rho G (zeta - b), and
// the water coming aboard where the sea stands above the deck edge as a dam that breaks (Stoker, *Water Waves*, 1957).
// They solve one-dimensional strips along the waves and leave the inflow and outflow at the edges and oblique seas open;
// here the deck is a two-dimensional grid and every edge takes water in or lets it go:
// - the shallow-water equations by a first-order finite-volume scheme, Rusanov's flux with the hydrostatic reconstruction
//   of Audusse, Bouchut, Bristeau, Klein and Perthame ("A fast and stable well-balanced scheme with hydrostatic
//   reconstruction for shallow water flows", SIAM J. Sci. Comput. 25(6), 2004), which keeps a lake at rest on a sloped
//   deck still, keeps depths positive and lets cells dry;
// - gravity the frame's: the body's acceleration taken off, its component down the deck (G) and along it (pushing the
//   water as a slope would);
// - an edge where the sea stands above the deck is a reservoir at that height with the water's own motion relative to the
//   deck (the dam), one where it does not is dry beyond (the water runs off), and a wall (a bulwark) turns the water back;
// - substeps under the waves' speed sqrt(G h) plus the flow's (CFL 0.4).
// The deck is the hull mesh's upward-facing top, found by casting down from a grid over the body's plan.

import { exp, hypot } from '@margoengine/math/pinned';
import { solve6 } from './hull-math.js';

/** A deck: its grid over the body's plan (x along the hull, z across), each cell's deck height (NaN off the deck). */
export interface Deck {
  /** Cells along x and along z. */
  readonly nx: number;
  readonly nz: number;
  /** The grid's corner (body frame, x and z) and its cells' sizes. */
  readonly x0: number;
  readonly z0: number;
  readonly dx: number;
  readonly dz: number;
  /** The deck's height in the body frame at each cell's centre (x fastest), NaN where there is no deck. */
  readonly height: Float64Array;
  /**
   * The deck's edge structures (from {@link deckWith}), four words a cell, its faces +x, -x, +z, -z: `wall`, the bulwark's
   * height over the deck at that face (m, 0 for none), and `open`, the share of the face's length a freeing port leaves
   * open down to the deck (0 to 1). Absent, every edge is open to its full depth.
   */
  readonly edges?: { readonly wall: Float64Array; readonly open: Float64Array };
}

/** A raised rectangle on a deck (a hatch coaming with its cover): body-frame x and z ranges and its height over the deck. */
export interface DeckCoaming {
  readonly x: readonly [number, number];
  readonly z: readonly [number, number];
  /** Its height over the deck, m. */
  readonly height: number;
}

/** A freeing port: an opening in the bulwark down to the deck, over a body-frame x range on a side. */
export interface DeckFreeingPort {
  readonly x: readonly [number, number];
  /** The side, +1 (+z), -1 (-z), or 0 for both (default 0). */
  readonly side?: 1 | -1 | 0;
  /** The share of the bulwark's length over that range the ports leave open (default 1). */
  readonly open?: number;
}

/** What stands on a deck and turns its water: hatch coamings, the bulwark round its edges, the freeing ports in it. */
export interface DeckStructures {
  /** Hatch coamings (with their covers): each cell whose centre lies inside one stands its height higher. */
  readonly coamings?: readonly DeckCoaming[];
  /** The bulwark's height over the deck at every edge face (m, default 0, none); water passes over its top. */
  readonly bulwark?: number;
  /** Freeing ports in the bulwark along the sides (the faces across the hull). */
  readonly ports?: readonly DeckFreeingPort[];
}

/**
 * A deck with its structures: the coamings raise their cells (the scheme's hydrostatic reconstruction then holds water
 * shallower than the step behind it and lets deeper water over, as a weir), and the bulwark and its freeing ports become
 * the edge faces' `edges`. A deck without structures comes back as it is.
 * @throws RangeError for a negative or non-finite height, an empty range, or an open share outside 0 to 1.
 */
export function deckWith(deck: Deck, structures: DeckStructures | undefined): Deck {
  if (!structures) return deck;
  const { coamings = [], bulwark = 0, ports = [] } = structures,
    { nx, nz, x0, z0, dx, dz } = deck,
    range = (r: readonly [number, number], what: string) => {
      if (!(r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] > r[0]))
        throw new RangeError(
          `A deck ${what}'s range is two finite numbers, the lower first; pass [from, to] in metres.`,
        );
    };
  if (!(Number.isFinite(bulwark) && bulwark >= 0))
    throw new RangeError(`A deck's bulwark is a height of 0 or more in metres (got ${bulwark}).`);
  const height = deck.height.slice();
  for (const c of coamings) {
    range(c.x, 'coaming');
    range(c.z, 'coaming');
    if (!(Number.isFinite(c.height) && c.height >= 0))
      throw new RangeError(`A coaming's height is 0 or more in metres (got ${c.height}).`);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const x = x0 + (i + 0.5) * dx,
          z = z0 + (j + 0.5) * dz,
          at = j * nx + i;
        if (x >= c.x[0] && x <= c.x[1] && z >= c.z[0] && z <= c.z[1] && !Number.isNaN(height[at]!))
          height[at] = height[at]! + c.height;
      }
  }
  if (!(bulwark > 0) && ports.length === 0) return { ...deck, height };
  const wall = new Float64Array(4 * nx * nz).fill(bulwark),
    open = new Float64Array(4 * nx * nz);
  for (const port of ports) {
    range(port.x, 'freeing port');
    const share = port.open ?? 1,
      side = port.side ?? 0;
    if (!(share >= 0 && share <= 1)) throw new RangeError(`A freeing port's open share is 0 to 1 (got ${share}).`);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const x = x0 + (i + 0.5) * dx,
          at = 4 * (j * nx + i);
        if (!(x >= port.x[0] && x <= port.x[1])) continue;
        // Faces +z (word 2) and -z (word 3): the sides.
        if (side >= 0) open[at + 2] = Math.max(open[at + 2]!, share);
        if (side <= 0) open[at + 3] = Math.max(open[at + 3]!, share);
      }
  }
  return { ...deck, height, edges: { wall, open } };
}

/** What {@link heldDeckLoad} takes: the hull, its deck water as point masses along the deck's normal, and its other loads. */
export interface DeckCarry {
  /** The hull's mass (Infinity for one that does not move) and its world inertia about its centre, row-major 3 by 3. */
  readonly mass: number;
  readonly inertia: ArrayLike<number>;
  /** The deck's upward normal, world axes. */
  readonly normal: readonly [number, number, number];
  /** World gravity. */
  readonly gravity: readonly [number, number, number];
  /** Each wet cell's water mass (kg) and its place from the hull's centre (world axes, three words a cell). */
  readonly masses: ArrayLike<number>;
  readonly arms: ArrayLike<number>;
  /**
   * Each wet cell's water that rides with the deck along its normal (kg; default its whole mass): the whole sheet while
   * it is shallow, the plate's added mass under a deep sea ({@link ridingDepth}). Its weight is still the whole sheet's.
   */
  readonly riding?: ArrayLike<number>;
  /**
   * Every other load on the hull this step besides its weight and the deck water's (force, then torque about the centre,
   * world): the hull solver's own loads so far, and the rest (contacts, joints, other solvers), seen in what moved the hull
   * over its last step.
   */
  readonly others: readonly number[];
}

/**
 * The deck water's load on its hull, taken with the hull's motion in one solve so the water rides as added mass. The
 * sheet's pressure is hydrostatic in the deck's frame, rho G h with G = (g - a) . n at each cell (Zhang and Reed 2024),
 * and a is the hull's own acceleration there, a + alpha x r. Taken from the last step's acceleration, as it was, the load
 * feeds the hull's motion back a step late with the gain M_w / M (the water's mass over the hull's): above 1 it grows each
 * step, the added-mass instability of Causin, Gerbeau and Nobile ("Added-mass effect in the design of partitioned
 * algorithms for fluid-structure problems", Comput. Methods Appl. Mech. Eng. 194, 2005). A light hull diving bow first
 * with three metres of sea over its fore deck ran away to 10^5 m/s in 18 steps; a deck 50 m down to 5459 m/s in a
 * second. Here, with J_c = [n, r_c x n] and A = sum m_c J_c^T J_c, b = sum m_c (g . n) J_c^T, the hull's (M + A) x =
 * others + M g + b gives its acceleration x, and the load is b - A x: the same as before at rest, and never late.
 * The weight b is the whole sheet's; the riding masses in A (`riding`) are the water that moves with the deck, the whole
 * sheet when shallow and only the plate's added mass under a deep sea: before, a deck 50 m down carried its whole 50 m
 * column as added mass, about 66 times a 120 by 2 m deck's 0.75 m.
 * Returns six words, force then torque about the centre, world axes.
 */
export function heldDeckLoad(carry: DeckCarry): number[] {
  const { mass, inertia, normal: n, gravity: g, masses, arms, others, riding = masses } = carry,
    a = new Float64Array(36),
    b = new Float64Array(6),
    gn = g[0] * n[0] + g[1] * n[1] + g[2] * n[2];
  for (let c = 0; c < masses.length; c++) {
    const m = masses[c]!,
      ride = riding[c]!,
      rx = arms[3 * c]!,
      ry = arms[3 * c + 1]!,
      rz = arms[3 * c + 2]!,
      j = [n[0], n[1], n[2], ry * n[2] - rz * n[1], rz * n[0] - rx * n[2], rx * n[1] - ry * n[0]];
    for (let r = 0; r < 6; r++) {
      b[r]! += m * gn * j[r]!;
      for (let k = 0; k < 6; k++) a[6 * r + k]! += ride * j[r]! * j[k]!;
    }
  }
  if (!(mass < Infinity)) return Array.from(b);
  const system = a.slice(),
    rhs = new Float64Array(6);
  for (let r = 0; r < 3; r++) {
    system[6 * r + r]! += mass;
    for (let k = 0; k < 3; k++) system[6 * (r + 3) + k + 3]! += inertia[3 * r + k]!;
    rhs[r] = others[r]! + mass * g[r]! + b[r]!;
    rhs[r + 3] = others[r + 3]! + b[r + 3]!;
  }
  const x = solve6(system, rhs),
    out = Array.from(b);
  for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) out[r]! -= a[6 * r + k]! * x[k]!;
  return out;
}

/**
 * The depth of sea that rides with a deck deep under the surface, per area (m): one side of a flat plate's added mass
 * for motion along its normal, the deck taken as the elliptic plate of its own wet area and its grid's aspect. An
 * elliptic plate of semi-axes p >= q in unbounded fluid carries (4/3) pi rho p q^2 / E(e), e^2 = 1 - q^2 / p^2 (Lamb,
 * *Hydrodynamics*, 6th ed., 1932, sec. 373; the disc's (8/3) rho a^3 and the strip's rho pi a^2 a metre, Newman, *Marine
 * Hydrodynamics*, MIT Press, 1977, sec. 4.13 and table 4.2; Korotkin, *Added Masses of Ship Structures*, Springer, 2009,
 * ch. 1): (4/3) q / E(e) of depth over its area, half of it on each side. The hull below takes the other side. 0 for a
 * deck with no cells.
 */
export function deckPlateDepth(deck: Deck): number {
  let cells = 0;
  for (let c = 0; c < deck.height.length; c++) if (!Number.isNaN(deck.height[c]!)) cells++;
  const area = cells * deck.dx * deck.dz,
    long = Math.max(deck.nx * deck.dx, deck.nz * deck.dz),
    short = Math.min(deck.nx * deck.dx, deck.nz * deck.dz);
  if (!(area > 0 && short > 0)) return 0;
  const ratio = short / long,
    q = Math.sqrt((area * ratio) / Math.PI);
  return ((2 / 3) * q) / ellipticE(Math.sqrt(1 - ratio * ratio));
}

/**
 * The depth of a deck's water that rides with the deck along its normal (m), for a sheet `depth` deep over a deck whose
 * deep-water riding depth is `plate` ({@link deckPlateDepth}). A shallow sheet rides whole (the surface above it, where
 * the pressure is the air's, cannot hold it back); under a deep sea only the plate's added mass rides, not the whole
 * column over it. Between, the one-sided strip under a free surface held at the air's pressure (the impulsive,
 * infinite-frequency condition of Newman 1977, sec. 6.17): `plate` f(depth / plate) with
 * f(s) = ((1 - e^-s) + s / sqrt(1 + s^2)) / 2, which keeps within 2 percent of a finite-volume solution of that strip
 * (packages/physics/scripts/deck-riding-reference.mjs: f = 0.283, 0.497, 0.662, 0.857, 0.911, 0.957 at s = 0.318,
 * 0.637, 1, 1.91, 2.55, 3.82) and has f(s) -> s for a thin sheet and -> 1 deep.
 */
export function ridingDepth(depth: number, plate: number): number {
  if (!(depth > 0)) return 0;
  if (!(plate > 0)) return depth;
  const s = depth / plate;
  return (plate * (1 - exp(-s) + s / Math.sqrt(1 + s * s))) / 2;
}

/**
 * The complete elliptic integral of the second kind E(k), modulus k, by the arithmetic-geometric mean (Abramowitz and
 * Stegun, *Handbook of Mathematical Functions*, 1964, 17.6): K = pi / (2 AGM(1, sqrt(1 - k^2))) and
 * E = K (1 - sum 2^(n-1) c_n^2).
 */
function ellipticE(k: number): number {
  if (!(k < 1)) return 1;
  let a = 1,
    b = Math.sqrt(1 - k * k),
    c = k,
    weight = 0.5,
    sum = weight * c * c;
  for (let n = 0; n < 32 && Math.abs(c) > 1e-16; n++) {
    c = (a - b) / 2;
    const next = (a + b) / 2;
    b = Math.sqrt(a * b);
    a = next;
    weight *= 2;
    sum += weight * c * c;
  }
  return (Math.PI / (2 * a)) * (1 - sum);
}

/** The water that crossed a deck's edges over steps: aboard from the sea, overboard into the sea or the air (m^3). */
export interface DeckLedger {
  aboard: number;
  overboard: number;
}

/**
 * The deck of a closed hull mesh (body frame, y up): the highest upward-facing surface over each cell of an `nx` by `nz`
 * grid over the mesh's plan, where that surface is above the still waterline `waterline` (a cell whose top is under it is
 * no deck: the hull's bottom seen from above).
 */
export function deckOf(
  mesh: { readonly vertices: ArrayLike<number>; readonly indices: ArrayLike<number> },
  waterline: number,
  nx = 32,
  nz = 12,
): Deck {
  return castDeck(mesh, waterline, nx, nz).deck;
}

/**
 * A hull mesh's deck ({@link deckOf}) and the rest of its surface, the part the sea's pressure acts on directly (the
 * Froude-Krylov load) while the deck carries green water instead. A face that is the deck over any cell is the deck's;
 * where such a face lies under a higher one (a deck under an overhang, the hull's top under a mast in a joined mesh) or
 * under the waterline, that cell's share of it, a patch of the face's plane over the cell, stays in the rest: every part
 * of the hull's surface takes the sea's pressure once, as deck water or directly. Before, a hidden face took neither, and
 * a box 50 m down with a mast through the surface rose on the missing pressure over the mast's foot.
 */
export function deckAndWetted(
  mesh: { readonly vertices: ArrayLike<number>; readonly indices: ArrayLike<number> },
  waterline: number,
  nx = 32,
  nz = 12,
): { deck: Deck; wet: { vertices: Float64Array; indices: Uint32Array } } {
  const { deck, covers } = castDeck(mesh, waterline, nx, nz),
    { vertices: v, indices } = mesh,
    { height, x0, z0, dx, dz } = deck,
    triangles = Math.floor(indices.length / 3),
    isDeck = new Uint8Array(triangles),
    // A centre on the edge two of the deck's triangles share lies in both at one height: a patch only under a face
    // clearly higher.
    tie = 1e-6 * (1 + Math.abs(waterline)),
    top = (c: number) => covers[c + 2]! >= height[covers[c + 1]!]! - tie && covers[c + 2]! > waterline;
  for (let c = 0; c < covers.length; c += 3) if (top(c)) isDeck[covers[c]!] = 1;
  const vertices = Array.from(v),
    kept: number[] = [];
  for (let k = 0; k < triangles; k++)
    if (!isDeck[k]) kept.push(indices[3 * k]!, indices[3 * k + 1]!, indices[3 * k + 2]!);
  for (let c = 0; c < covers.length; c += 3) {
    const k = covers[c]!,
      cell = covers[c + 1]!;
    if (!isDeck[k] || top(c)) continue;
    // The face's plane over the cell's square, wound upward like the face.
    const a = 3 * indices[3 * k]!,
      b = 3 * indices[3 * k + 1]!,
      e = 3 * indices[3 * k + 2]!,
      ux = v[b]! - v[a]!,
      uy = v[b + 1]! - v[a + 1]!,
      uz = v[b + 2]! - v[a + 2]!,
      wx = v[e]! - v[a]!,
      wy = v[e + 1]! - v[a + 1]!,
      wz = v[e + 2]! - v[a + 2]!,
      det = ux * wz - uz * wx,
      i = cell % deck.nx,
      j = (cell - i) / deck.nx,
      plane = (x: number, z: number) => {
        const px = x - v[a]!,
          pz = z - v[a + 2]!;
        return v[a + 1]! + ((px * wz - pz * wx) / det) * uy + ((ux * pz - uz * px) / det) * wy;
      },
      first = vertices.length / 3;
    for (const [x, z] of [
      [x0 + i * dx, z0 + j * dz],
      [x0 + (i + 1) * dx, z0 + j * dz],
      [x0 + (i + 1) * dx, z0 + (j + 1) * dz],
      [x0 + i * dx, z0 + (j + 1) * dz],
    ] as const)
      vertices.push(x, plane(x, z), z);
    kept.push(first, first + 2, first + 1, first, first + 3, first + 2);
  }
  return { deck, wet: { vertices: Float64Array.from(vertices), indices: Uint32Array.from(kept) } };
}

/**
 * Casts down from each cell centre of the grid over the mesh's plan: the deck (the highest upward face above the
 * waterline at each centre) and every upward face's cover, three words a centre it lies over: the triangle, the cell and
 * the face's height there.
 */
function castDeck(
  mesh: { readonly vertices: ArrayLike<number>; readonly indices: ArrayLike<number> },
  waterline: number,
  nx: number,
  nz: number,
): { deck: Deck; covers: number[] } {
  const { vertices: v, indices } = mesh,
    covers: number[] = [];
  let xmin = Infinity,
    xmax = -Infinity,
    zmin = Infinity,
    zmax = -Infinity;
  for (let i = 0; i < v.length; i += 3) {
    xmin = Math.min(xmin, v[i]!);
    xmax = Math.max(xmax, v[i]!);
    zmin = Math.min(zmin, v[i + 2]!);
    zmax = Math.max(zmax, v[i + 2]!);
  }
  const dx = (xmax - xmin) / nx,
    dz = (zmax - zmin) / nz,
    height = new Float64Array(nx * nz).fill(Number.NaN);
  for (let k = 0; k + 2 < indices.length; k += 3) {
    const a = 3 * indices[k]!,
      b = 3 * indices[k + 1]!,
      c = 3 * indices[k + 2]!,
      ux = v[b]! - v[a]!,
      uy = v[b + 1]! - v[a + 1]!,
      uz = v[b + 2]! - v[a + 2]!,
      wx = v[c]! - v[a]!,
      wy = v[c + 1]! - v[a + 1]!,
      wz = v[c + 2]! - v[a + 2]!,
      // The normal's y (the cross product's) and its length: an upward face has ny > 0.
      ny = uz * wx - ux * wz,
      nx3 = uy * wz - uz * wy,
      nz3 = ux * wy - uy * wx,
      length = hypot(hypot(nx3, ny), nz3);
    if (!(length > 0) || ny <= 0.5 * length) continue;
    // Cast down from each cell centre inside the face's plan (barycentric in x, z).
    const det = ux * wz - uz * wx;
    if (det === 0) continue;
    const lo = Math.max(0, Math.floor((Math.min(v[a]!, v[b]!, v[c]!) - xmin) / dx)),
      hi = Math.min(nx - 1, Math.floor((Math.max(v[a]!, v[b]!, v[c]!) - xmin) / dx)),
      left = Math.max(0, Math.floor((Math.min(v[a + 2]!, v[b + 2]!, v[c + 2]!) - zmin) / dz)),
      right = Math.min(nz - 1, Math.floor((Math.max(v[a + 2]!, v[b + 2]!, v[c + 2]!) - zmin) / dz));
    for (let i = lo; i <= hi; i++)
      for (let j = left; j <= right; j++) {
        const px = xmin + (i + 0.5) * dx - v[a]!,
          pz = zmin + (j + 0.5) * dz - v[a + 2]!,
          s = (px * wz - pz * wx) / det,
          t = (ux * pz - uz * px) / det;
        if (s < -1e-12 || t < -1e-12 || s + t > 1 + 1e-12) continue;
        const y = v[a + 1]! + s * uy + t * wy,
          at = j * nx + i;
        covers.push(k / 3, at, y);
        if (y > waterline && !(height[at]! >= y)) height[at] = y;
      }
  }
  return { deck: { nx, nz, x0: xmin, z0: zmin, dx, dz, height }, covers };
}

/**
 * The flow on a deck over one step: `water` is the state (depth h, then h u, then h w per cell, each `nx * nz`, body frame),
 * `gravity` the effective gravity in the body frame (the world's less the deck's acceleration), and `outside(x, z)` the sea
 * beyond an edge point (body frame x, z and the deck's height there): the height of its surface over the deck there (0 or less where it stands below; NaN for a wall)
 * and the water's velocity relative to the deck (body frame, x and z). Returns the water that came aboard over the step (m^3), and fills
 * `inflow` (if given) per edge face with what came in: [x, z of the face's middle, nx, nz inward, h, u, w, q m^3/s], and
 * adds to `ledger` (if given) the volume that came aboard and the volume that went overboard. A bulwark (`deck.edges`)
 * stands its height over an edge: water passes over its top as over a weir (both sides' depths less its height, the face
 * below its top a wall the deck water presses on), and through a freeing port's open share at full depth.
 */
export function stepDeck(
  deck: Deck,
  water: Float64Array,
  gravity: readonly [number, number, number],
  outside: (x: number, z: number, deckHeight: number) => readonly [number, number, number],
  dt: number,
  inflow?: number[],
  ledger?: DeckLedger,
): number {
  const { nx, nz, dx, dz, height, x0, z0 } = deck,
    n = nx * nz,
    G = -gravity[1],
    ax = gravity[0],
    az = gravity[2];
  if (inflow) inflow.length = 0;
  if (!(G > 0)) return 0;
  const on = (i: number, j: number) => i >= 0 && i < nx && j >= 0 && j < nz && !Number.isNaN(height[j * nx + i]!),
    // The edge faces: each deck cell's faces onto no deck, with the sea's state found once a step at their middles.
    edges: {
      cell: number;
      axis: 0 | 1;
      side: 1 | -1;
      x: number;
      z: number;
      sea: readonly [number, number, number];
      wall: number;
      open: number;
    }[] = [],
    structure = deck.edges;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      if (!on(i, j)) continue;
      const cx = x0 + (i + 0.5) * dx,
        cz = z0 + (j + 0.5) * dz;
      for (const [di, dj, axis, side] of [
        [1, 0, 0, 1],
        [-1, 0, 0, -1],
        [0, 1, 1, 1],
        [0, -1, 1, -1],
      ] as const)
        if (!on(i + di, j + dj)) {
          const x = cx + (axis === 0 ? (side * dx) / 2 : 0),
            z = cz + (axis === 1 ? (side * dz) / 2 : 0);
          const word = 4 * (j * nx + i) + (axis === 0 ? (side === 1 ? 0 : 1) : side === 1 ? 2 : 3);
          edges.push({
            cell: j * nx + i,
            axis,
            side,
            x,
            z,
            sea: outside(x, z, height[j * nx + i]!),
            wall: structure ? structure.wall[word]! : 0,
            open: structure ? structure.open[word]! : 1,
          });
        }
    }
  let aboard = 0,
    elapsed = 0;
  const flux = new Float64Array(3 * n),
    record = new Float64Array(edges.length * 4);
  while (elapsed < dt) {
    // The step the waves allow (CFL 0.4), over the cells and the edges' reservoirs.
    let speed = 0;
    for (let c = 0; c < n; c++) {
      const h = water[c]!;
      if (h > 1e-9) {
        const s = Math.sqrt(G * h);
        speed = Math.max(speed, Math.abs(water[n + c]! / h) + s, Math.abs(water[2 * n + c]! / h) + s);
      }
    }
    for (const e of edges)
      if (e.sea[0]! > 0) {
        const s = Math.sqrt(G * e.sea[0]);
        speed = Math.max(speed, Math.abs(e.sea[1]) + s, Math.abs(e.sea[2]) + s);
      }
    const h = speed > 0 ? Math.min(dt - elapsed, (0.4 * Math.min(dx, dz)) / speed) : dt - elapsed;
    flux.fill(0);
    // Interior faces: the hydrostatic reconstruction (the water surface eta = b + h continuous at rest) and Rusanov's flux.
    const face = (left: number, right: number, axis: 0 | 1, length: number) => {
      const bl = height[left]!,
        br = height[right]!,
        bf = Math.max(bl, br),
        hl = Math.max(0, water[left]! + bl - bf),
        hr = Math.max(0, water[right]! + br - bf),
        ul = water[left]! > 1e-9 ? water[n + left]! / water[left]! : 0,
        wl = water[left]! > 1e-9 ? water[2 * n + left]! / water[left]! : 0,
        ur = water[right]! > 1e-9 ? water[n + right]! / water[right]! : 0,
        wr = water[right]! > 1e-9 ? water[2 * n + right]! / water[right]! : 0,
        [f] = rusanov(hl, ul, wl, hr, ur, wr, axis, G);
      for (let k = 0; k < 3; k++) {
        flux[k * n + left]! -= f[k]! * length;
        flux[k * n + right]! += f[k]! * length;
      }
      // The reconstruction's correction: the hydrostatic thrust of the step in the deck on each side.
      const m = axis === 0 ? n : 2 * n;
      flux[m + left]! -= (G / 2) * (water[left]! * water[left]! - hl * hl) * length;
      flux[m + right]! += (G / 2) * (water[right]! * water[right]! - hr * hr) * length;
    };
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        if (!on(i, j)) continue;
        if (on(i + 1, j)) face(j * nx + i, j * nx + i + 1, 0, dz);
        if (on(i, j + 1)) face(j * nx + i, (j + 1) * nx + i, 1, dx);
      }
    // Edge faces: a wall mirrors the cell; otherwise the characteristic state between the deck's water and the sea beyond
    // (or the air), with the critical-flow limit (edgeFlux).
    edges.forEach((e, index) => {
      const c = e.cell,
        hc = water[c]!,
        uc = hc > 1e-9 ? water[n + c]! / hc : 0,
        wc = hc > 1e-9 ? water[2 * n + c]! / hc : 0,
        length = e.axis === 0 ? dz : dx;
      let out: readonly number[];
      if (Number.isNaN(e.sea[0])) {
        const ue = e.axis === 0 ? -uc : uc,
          we = e.axis === 1 ? -wc : wc,
          [f] = e.side === 1 ? rusanov(hc, uc, wc, hc, ue, we, e.axis, G) : rusanov(hc, ue, we, hc, uc, wc, e.axis, G);
        out = e.side === 1 ? f : [-f[0]!, -f[1]!, -f[2]!];
      } else {
        // In the face's own axes: n outward from the deck, t along the face.
        const s = e.side,
          normal = (u: number, w: number) => s * (e.axis === 0 ? u : w),
          along = (u: number, w: number) => (e.axis === 0 ? w : u),
          he = Math.max(0, e.sea[0]),
          full = edgeFlux(
            hc,
            normal(uc, wc),
            along(uc, wc),
            he,
            normal(e.sea[1], e.sea[2]),
            along(e.sea[1], e.sea[2]),
            G,
          );
        let [fh, fn, ft] = full;
        if (e.wall > 0 && e.open < 1) {
          // Over the bulwark's top: the depths above it, and the face below its top a wall the deck water presses on.
          // Where the sea stands below the opening, the water leaves by the critical flow of its own energy head (a weir
          // or a port too small for the grid to see the water speed up through it); where it stands above, as a dam.
          const top = Math.max(0, hc - e.wall),
            nn = normal(uc, wc),
            tt = along(uc, wc),
            seaTop = he - e.wall,
            over =
              seaTop > 0
                ? edgeFlux(top, nn, tt, seaTop, normal(e.sea[1], e.sea[2]), along(e.sea[1], e.sea[2]), G)
                : overfall(top, nn, tt, G),
            port = he > 0 ? full : overfall(hc, nn, tt, G),
            blocked = 1 - e.open;
          fh = e.open * port[0] + blocked * over[0];
          fn = e.open * port[1] + blocked * (over[1] + 0.5 * G * (hc * hc - top * top));
          ft = e.open * port[2] + blocked * over[2];
        }
        // Back to the deck's axes: the flux out through the face.
        out = e.axis === 0 ? [fh, s * fn, ft] : [fh, ft, s * fn];
      }
      for (let k = 0; k < 3; k++) flux[k * n + c]! -= out[k]! * length;
      const q = -out[0]! * length;
      if (ledger && q < 0) ledger.overboard += -q * h;
      if (q > 0 && !Number.isNaN(e.sea[0])) {
        if (ledger) ledger.aboard += q * h;
        aboard += q * h;
        record[4 * index]! += q * h;
        record[4 * index + 1]! += Math.max(0, e.sea[0]) * h;
        record[4 * index + 2]! += e.sea[1] * h;
        record[4 * index + 3]! += e.sea[2] * h;
      }
    });
    // The update, with the frame's pull along the deck and the deck's slope taken by the reconstruction.
    const area = dx * dz;
    for (let c = 0; c < n; c++) {
      if (Number.isNaN(height[c]!)) continue;
      const depth = Math.max(0, water[c]! + (h * flux[c]!) / area);
      water[n + c] = water[n + c]! + (h * flux[n + c]!) / area + h * ax * water[c]!;
      water[2 * n + c] = water[2 * n + c]! + (h * flux[2 * n + c]!) / area + h * az * water[c]!;
      water[c] = depth;
      if (depth <= 1e-9) {
        water[c] = 0;
        water[n + c] = 0;
        water[2 * n + c] = 0;
      }
    }
    elapsed += h;
  }
  if (inflow)
    edges.forEach((e, index) => {
      const volume = record[4 * index]!;
      if (!(volume > 0)) return;
      inflow.push(
        e.x,
        e.z,
        e.axis === 0 ? -e.side : 0,
        e.axis === 1 ? -e.side : 0,
        record[4 * index + 1]! / dt,
        record[4 * index + 2]! / dt,
        record[4 * index + 3]! / dt,
        volume / dt,
      );
    });
  return aboard;
}

/**
 * The flux out of the deck through an edge face, the deck's water (h, its velocity outward n and along the face t) on one
 * side and the sea (or, at height 0, the air) on the other: [the flux of h, of the outward momentum, of the momentum along
 * the face], outward. The face's state is the characteristic one (Toro, *Shock-Capturing Methods for Free-Surface Shallow
 * Flows*, Wiley 2001, the boundary conditions by Riemann invariants): the deck's outgoing invariant n + 2c and the sea's
 * incoming one n - 2c meet there. Where that state would cross the edge faster than its waves, it is the critical flow fed
 * from upstream: water coming over a dry deck edge from still sea stands at 4/9 of the sea's height with speed 2/3
 * sqrt(G h) (Ritter's dam break at the dam, Stoker 1957), and water running off into the air leaves at critical depth (a
 * free overfall's control section).
 */
function edgeFlux(
  hc: number,
  nc: number,
  tc: number,
  he: number,
  ne: number,
  te: number,
  G: number,
): [number, number, number] {
  const cc = Math.sqrt(G * hc),
    ce = Math.sqrt(G * he);
  let h = 0,
    n = 0,
    t = 0;
  if (hc > 1e-9 && he > 1e-9) {
    // Both wet: the invariants' state, unless it is supercritical, then the upstream side's critical flow (or the upstream
    // state itself where that is supercritical already).
    const out = nc + 2 * cc,
      into = ne - 2 * ce;
    n = (out + into) / 2;
    const c = (out - into) / 4;
    if (c > 0) {
      h = (c * c) / G;
      if (n > c) {
        // Leaving the deck faster than its waves.
        if (nc > cc) [h, n] = [hc, nc];
        else [h, n] = [(out * out) / (9 * G), out / 3];
      } else if (n < -c) {
        if (ne < -ce) [h, n] = [he, ne];
        else [h, n] = [(into * into) / (9 * G), into / 3];
      }
    }
    t = n > 0 ? tc : te;
  } else if (hc > 1e-9) {
    // Into the air: critical depth at the brink, fed by the deck's outgoing invariant.
    const out = nc + 2 * cc;
    if (out > 0) {
      if (nc > cc) [h, n] = [hc, nc];
      else [h, n] = [(out * out) / (9 * G), out / 3];
    }
    t = tc;
  } else if (he > 1e-9) {
    // Over a dry deck: the sea's own supercritical inflow, or Ritter's critical flow from the sea's incoming invariant.
    const into = ne - 2 * ce;
    if (into < 0) {
      if (ne < -ce) [h, n] = [he, ne];
      else [h, n] = [(into * into) / (9 * G), into / 3];
    }
    t = te;
  }
  return [h * n, h * n * n + 0.5 * G * h * h, h * n * t];
}

/**
 * The flux out of a deck over a weir or through a port into the air, the deck's water (depth h, its speed n outward and t
 * along the face): critical flow from its energy head E = h + n^2 / 2G, depth 2E/3 at speed sqrt(G 2E/3), the
 * broad-crested weir's sqrt(G) (2E/3)^1.5 a metre (Henderson, *Open Channel Flow*, Macmillan, 1966, ch. 6); water already
 * faster than its waves leaves as it is. [the flux of h, of the outward momentum, of the momentum along the face].
 */
function overfall(h: number, n: number, t: number, G: number): [number, number, number] {
  if (!(h > 1e-9)) return [0, 0, 0];
  if (n > Math.sqrt(G * h)) return [h * n, h * n * n + 0.5 * G * h * h, h * n * t];
  const critical = (2 * (h + (n > 0 ? (n * n) / (2 * G) : 0))) / 3,
    u = Math.sqrt(G * critical);
  return [critical * u, critical * u * u + 0.5 * G * critical * critical, critical * u * t];
}

/**
 * Rusanov's flux across a face along `axis` (0: x, 1: z) between a left state (h, u, w) and a right one, for shallow water
 * under gravity G: [the flux of h, h u, h w], and the two sides' wave speeds.
 */
function rusanov(
  hl: number,
  ul: number,
  wl: number,
  hr: number,
  ur: number,
  wr: number,
  axis: 0 | 1,
  G: number,
): [[number, number, number], number, number] {
  const nl = axis === 0 ? ul : wl,
    nr = axis === 0 ? ur : wr,
    sl = Math.abs(nl) + Math.sqrt(G * hl),
    sr = Math.abs(nr) + Math.sqrt(G * hr),
    s = Math.max(sl, sr),
    fl = [
      hl * nl,
      hl * ul * nl + (axis === 0 ? 0.5 * G * hl * hl : 0),
      hl * wl * nl + (axis === 1 ? 0.5 * G * hl * hl : 0),
    ],
    fr = [
      hr * nr,
      hr * ur * nr + (axis === 0 ? 0.5 * G * hr * hr : 0),
      hr * wr * nr + (axis === 1 ? 0.5 * G * hr * hr : 0),
    ],
    ql = [hl, hl * ul, hl * wl],
    qr = [hr, hr * ur, hr * wr];
  return [
    [
      0.5 * (fl[0]! + fr[0]!) - 0.5 * s * (qr[0]! - ql[0]!),
      0.5 * (fl[1]! + fr[1]!) - 0.5 * s * (qr[1]! - ql[1]!),
      0.5 * (fl[2]! + fr[2]!) - 0.5 * s * (qr[2]! - ql[2]!),
    ],
    sl,
    sr,
  ];
}
