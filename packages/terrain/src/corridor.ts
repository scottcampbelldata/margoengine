// @margoengine/terrain/corridor: a band of ground kept at its source grid's spacing at every distance, so what stands
// in it (a railway's ballast, drains, masts, walls and platforms; a road's kerbs) meets the ground it was built on
// however far the camera is. A clipmap draws the ground past its finest ring in cells of 2^i times the finest
// (Losasso and Hoppe 2004, "Geometry Clipmaps", SIGGRAPH; Strugar 2009, "Continuous Distance-Dependent Level of
// Detail", JGT 14(4)), so a corridor graded on 0.5 m cells is drawn on 2 m cells at 200 m and 32 m cells at 3 km, and
// its objects hang or sink tens of centimetres off the drawn ground. Feature-preserving terrain LOD keeps such features
// out of the simplification: breaklines are constraints the triangulation must keep (Chew 1989, "Constrained Delaunay
// triangulations", Algorithmica 4; Garland and Heckbert 1995, "Fast Polygonal Approximation of Terrains and Height
// Fields", CMU-CS-95-181, with feature constraints), and vector features such as roads are drawn into the terrain at
// their own resolution over the coarser levels (Bruneton and Neyret 2008, "Real-time Rendering and Editing of
// Vector-based Terrains", Computer Graphics Forum 27(2); Galin, Peytavie, Marechal and Guerin 2010, "Procedural
// Generation of Roads", Computer Graphics Forum 29(2), which embeds the road's cross-section in the ground).
// Here the band is the set of source-grid cells within `halfWidth` of a centreline polyline (or where a mask says so),
// drawn as the grid's own cells, each a fan of four triangles about its centre at the mean of its corners (the
// clipmap's cell shape: a c e, c d e, d b e, b a e), and the coarse ground is cut where the band draws. Its border is stitched without a crack or
// a step: a vertex's height mixes the coarse drawn height into the grid's over `blend` cells inward from the edge, so
// the outermost vertices lie on the coarse ground (a transition region, Losasso and Hoppe 2004 section 2.3, across the
// band's edge instead of a ring's), which is the zero-area seam of chunked LOD without its skirts (Ulrich 2002,
// "Rendering Massive Terrains using Chunked Level of Detail Control", SIGGRAPH course; Livny, Kogan and El-Sana 2009,
// "Seamless Patches for GPU-based Terrain Rendering", The Visual Computer 25).
// Accuracy: inside the core (weight 1) the drawn height differs from the grid's bilinear surface by at most
// |h00 - h10 - h01 + h11| / 16 of the cell under the point (the fan's error on a bilinear patch's twist term), which
// `maxError` reports; nothing in the band is simplified with distance.

/** {@link corridorBand} options. */
export interface CorridorBandOptions {
  /** The source grid's height at a lattice point (world x, z), undefined where it has none. */
  readonly heights: (x: number, z: number) => number | undefined;
  /** The source grid's sample spacing in world units, above 0 (a 0.5 m survey: 0.5). */
  readonly spacing: number;
  /** World XZ of one lattice point of the source grid. Default [0, 0]. */
  readonly origin?: readonly [number, number];
  /** The band's centreline, world [x, z] points, two or more. Give this or `mask`. */
  readonly centreline?: readonly (readonly [number, number])[];
  /** World distance from the centreline that the band keeps exact, above 0. Required with `centreline`. */
  readonly halfWidth?: number;
  /** Instead of a centreline: whether world (x, z) is in the band's core, within `bounds`. */
  readonly mask?: (x: number, z: number) => boolean;
  /** With `mask`: the world rectangle `[x0, z0, x1, z1]` the mask covers. */
  readonly bounds?: readonly [number, number, number, number];
  /** Cells outside the core over which the band blends into the coarse ground, an integer 1 to 64. Default 4. */
  readonly blend?: number;
}

/** A corridor band: its cells, mesh and heights. */
export interface CorridorBand {
  readonly spacing: number;
  readonly origin: readonly [number, number];
  /** Drawn cells as lattice indices `[i0, j0, i1, j1, ...]` (cell (i, j) spans origin + [i, j] * spacing to + spacing). */
  readonly cells: Int32Array;
  /** The grid's heights at each drawn cell's corners, `[h00, h10, h01, h11]` per cell (its centre takes their mean). */
  readonly corners: Float32Array;
  /** The core weight at each cell's corners and centre, five per cell: 1 in the core, 0 at the band's outer edge. */
  readonly weights: Float32Array;
  /** Largest gap between the drawn core and the grid's bilinear surface, from the cells' twists (see the header). */
  readonly maxError: number;
  /**
   * Bytes of the band as a GPU draws it, 28 a cell: the cell's lattice index (4), its four corner heights (16) and
   * five weights of a byte each, padded to 8. The positions and triangles follow from the cell index.
   */
  readonly bytes: number;
  /** Whether the band draws world (x, z) (the coarse ground is cut there). */
  contains(x: number, z: number): boolean;
  /** The core weight at world (x, z): 1 in the core, 0 at the outer edge and outside. */
  weightAt(x: number, z: number): number;
  /**
   * The height the band draws at world (x, z), with `coarse` the coarse ground's drawn height; undefined outside the
   * band or where `coarse` has none at a vertex that needs it.
   */
  heightAt(x: number, z: number, coarse: (x: number, z: number) => number | undefined): number | undefined;
}

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Distance from (x, z) to the polyline `line`. */
function distance(line: readonly (readonly [number, number])[], x: number, z: number): number {
  let best = Infinity;
  for (let k = 0; k + 1 < line.length; k++) {
    const [ax, az] = line[k],
      [bx, bz] = line[k + 1],
      dx = bx - ax,
      dz = bz - az,
      l = dx * dx + dz * dz,
      t = l > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}

/**
 * Builds a corridor band over a source grid: its cells, a mesh at the grid's spacing and the stitch to the coarse
 * ground. Pure CPU; 28 bytes a cell as drawn (`bytes`).
 * @throws RangeError for a spacing, half-width or blend out of range, or neither a centreline nor a mask.
 */
export function corridorBand(options: CorridorBandOptions): CorridorBand {
  const { heights, spacing: s, origin = [0, 0], centreline, halfWidth, mask, bounds, blend = 4 } = options ?? ({} as CorridorBandOptions);
  const line = centreline && centreline.length >= 2 && centreline.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (
    typeof heights !== 'function' ||
    !(s > 0 && Number.isFinite(s)) ||
    !Number.isInteger(blend) || blend < 1 || blend > 64 ||
    !(line ? halfWidth! > 0 && Number.isFinite(halfWidth) : typeof mask === 'function' && bounds?.length === 4 && bounds.every(Number.isFinite))
  )
    throw new RangeError(
      'Invalid corridor band; pass heights(x, z), a spacing above 0, a blend of 1 to 64 cells, and a centreline of two or more [x, z] points with a halfWidth above 0, or a mask with bounds [x0, z0, x1, z1]',
    );
  const [ox, oz] = origin,
    margin = blend * s;
  // The core test and the distance outside it, in world units (the mask's outside distance is counted in cells).
  const inCore = line ? (x: number, z: number) => distance(centreline!, x, z) <= halfWidth! : mask!;
  const outside = (x: number, z: number): number => {
    if (line) return Math.max(0, distance(centreline!, x, z) - halfWidth!);
    if (inCore(x, z)) return 0;
    for (let r = 1; r <= blend; r++)
      for (let k = -r; k <= r; k++)
        for (const [a, b] of [[k, -r], [k, r], [-r, k], [r, k]])
          if (inCore(x + a * s, z + b * s)) return Math.hypot(a, b) * s;
    return Infinity;
  };
  const weight = (x: number, z: number) => smooth(1 - outside(x, z) / margin);
  // Candidate cells: the band's bounds widened by the blend.
  let [x0, z0, x1, z1] = line ? [Infinity, Infinity, -Infinity, -Infinity] : bounds!;
  if (line)
    for (const [x, z] of centreline!) {
      x0 = Math.min(x0, x - halfWidth!);
      z0 = Math.min(z0, z - halfWidth!);
      x1 = Math.max(x1, x + halfWidth!);
      z1 = Math.max(z1, z + halfWidth!);
    }
  const i0 = Math.floor((x0 - margin - ox) / s),
    j0 = Math.floor((z0 - margin - oz) / s),
    i1 = Math.ceil((x1 + margin - ox) / s),
    j1 = Math.ceil((z1 + margin - oz) / s);
  const cells: number[] = [],
    drawn = new Set<number>(),
    columns = i1 - i0 + 1;
  // A cell is drawn when its centre is within the blend of the core and the grid has all four corners.
  for (let j = j0; j < j1; j++)
    for (let i = i0; i < i1; i++) {
      const cx = ox + (i + 0.5) * s,
        cz = oz + (j + 0.5) * s;
      if (!(outside(cx, cz) < margin)) continue;
      if ([0, 1].some((a) => [0, 1].some((b) => heights(ox + (i + a) * s, oz + (j + b) * s) === undefined))) continue;
      cells.push(i, j);
      drawn.add((j - j0) * columns + (i - i0));
    }
  const n = cells.length / 2,
    corners = new Float32Array(n * 4),
    weights = new Float32Array(n * 5);
  let maxError = 0;
  for (let c = 0; c < n; c++) {
    const i = cells[2 * c],
      j = cells[2 * c + 1],
      points = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]];
    const h = points.slice(0, 4).map(([a, b]) => heights(ox + (i + a) * s, oz + (j + b) * s)!);
    corners.set(h, 4 * c);
    points.forEach(([a, b], k) => (weights[5 * c + k] = weight(ox + (i + a) * s, oz + (j + b) * s)));
    if (weights[5 * c + 4] >= 1) maxError = Math.max(maxError, Math.abs(h[0] - h[1] - h[2] + h[3]) / 16);
  }
  const cellOf = (x: number, z: number) => {
    const i = Math.floor((x - ox) / s),
      j = Math.floor((z - oz) / s);
    return i >= i0 && i < i1 && j >= j0 && j < j1 && drawn.has((j - j0) * columns + (i - i0)) ? [i, j] : undefined;
  };
  return {
    spacing: s,
    origin: [ox, oz],
    cells: Int32Array.from(cells),
    corners,
    weights,
    maxError,
    bytes: n * 28,
    contains: (x, z) => cellOf(x, z) !== undefined,
    weightAt: (x, z) => (cellOf(x, z) ? weight(x, z) : 0),
    heightAt(x, z, coarse) {
      const cell = cellOf(x, z);
      if (!cell) return undefined;
      const [i, j] = cell,
        u = (x - ox) / s - i,
        v = (z - oz) / s - j;
      // Each vertex: the grid's height in the core, the coarse ground's at the edge, mixed between.
      const at = (a: number, b: number): number | undefined => {
        const px = ox + (i + a) * s,
          pz = oz + (j + b) * s,
          w = weight(px, pz);
        const grid = a === 0.5 ? undefined : heights(px, pz)!;
        const g = grid ?? (heights(ox + i * s, oz + j * s)! + heights(ox + (i + 1) * s, oz + j * s)! + heights(ox + i * s, oz + (j + 1) * s)! + heights(ox + (i + 1) * s, oz + (j + 1) * s)!) / 4;
        if (w >= 1) return g;
        const c = coarse(px, pz);
        return c === undefined ? undefined : c + (g - c) * w;
      };
      // The triangle of the fan over (u, v): bottom (v below both diagonals), right, top or left.
      const [p, q] = v <= u && v <= 1 - u ? [[0, 0], [1, 0]] : v <= u ? [[1, 0], [1, 1]] : v >= 1 - u ? [[1, 1], [0, 1]] : [[0, 1], [0, 0]];
      const hp = at(p[0], p[1]),
        hq = at(q[0], q[1]),
        he = at(0.5, 0.5);
      if (hp === undefined || hq === undefined || he === undefined) return undefined;
      // Barycentric weights in the triangle p, q, e (e at the centre).
      const det = (q[0] - p[0]) * (0.5 - p[1]) - (0.5 - p[0]) * (q[1] - p[1]),
        wq = ((u - p[0]) * (0.5 - p[1]) - (0.5 - p[0]) * (v - p[1])) / det,
        we = ((q[0] - p[0]) * (v - p[1]) - (u - p[0]) * (q[1] - p[1])) / det;
      return hp + (hq - hp) * wq + (he - hp) * we;
    },
  };
}
