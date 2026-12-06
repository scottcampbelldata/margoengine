// The CPU twin of the clipmap's vertex stage (shader.ts `terrainVertex`): the height of the triangle the terrain draws
// over a point this frame, for checks that must meet the picture rather than the heightmap (the contact check,
// @margoengine/terrain/contact). It repeats the shader's steps: the rings of `planRings` (ring 0 every cell, the others
// the cells outside their middle half), the CDLOD morph toward the even lattice at a ring's outer edge (Strugar 2009,
// "Continuous Distance-Dependent Level of Detail", JGT 14(4)), the inner edge's shift by the finer ring's offset, and each
// cell's fan around a centre on the diagonal whose mean height is nearer the Catmull-Rom height (Keys 1981, a = -0.5;
// Dyn, Levin and Rippa 1990). Heights between vertices are linear on the triangle, as the rasterizer interpolates them.

/** The clipmap as the terrain prepared it for the last frame. */
export interface TerrainClipmap {
  /** Ring corners `[x0, z0, x1, z1, ...]` in scene XZ, finest first (`planRings`). */
  readonly plan: ArrayLike<number>;
  /** Ring 0's cell size; ring i's is `cell * 2^i`. */
  readonly cell: number;
  /** Cells per ring side. */
  readonly resolution: number;
}

/** WGSL `round`: halves go to the even integer. */
const roundEven = (v: number): number => {
  const f = Math.floor(v),
    d = v - f;
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
};

type Morphed = [number, number, number];
/** `terrainMorph`: a grid vertex moved toward the even lattice near the outer edge, and whether it is on the inner edge. */
function morph(gx: number, gz: number, resolution: number): Morphed {
  const edge = Math.max(Math.abs(gx), Math.abs(gz)),
    m = Math.min(1, Math.max(0, (edge - resolution * 0.5 + 2) / 2));
  return [
    gx + (roundEven(gx * 0.5) * 2 - gx) * m,
    gz + (roundEven(gz * 0.5) * 2 - gz) * m,
    edge <= resolution * 0.25 ? 1 : 0,
  ];
}

/** Barycentric weights of (x, z) in triangle p, q, r (XZ pairs), or undefined outside it (or for a degenerate one). */
function barycentric(
  x: number,
  z: number,
  p: number[],
  q: number[],
  r: number[],
): [number, number, number] | undefined {
  const area = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1]);
  const scale = Math.max(Math.abs(q[0] - p[0]), Math.abs(r[0] - p[0]), Math.abs(q[1] - p[1]), Math.abs(r[1] - p[1]));
  if (!(Math.abs(area) > 1e-12 * scale * scale)) return undefined;
  const u = ((q[0] - x) * (r[1] - z) - (r[0] - x) * (q[1] - z)) / area,
    v = ((r[0] - x) * (p[1] - z) - (p[0] - x) * (r[1] - z)) / area,
    w = 1 - u - v,
    e = -1e-9;
  return u >= e && v >= e && w >= e ? [u, v, w] : undefined;
}

/**
 * The height the clipmap draws at scene (x, z): the plane of the triangle over it, in the finest ring that draws one.
 * `height` is the shader's `height()` (the vertex heights) and `cubic` its `terrainCubic` (the diagonal choice), both in
 * scene coordinates. Undefined where no ring draws ground or a vertex of the covering cell has no height.
 */
export function clipmapHeightAt(
  x: number,
  z: number,
  clipmap: TerrainClipmap,
  height: (x: number, z: number) => number | undefined,
  cubic: (x: number, z: number) => number | undefined,
): number | undefined {
  const { plan, cell, resolution: R } = clipmap,
    half = R / 2,
    quarter = R / 4;
  for (let i = 0; i < plan.length / 2; i++) {
    const s = cell * 2 ** i,
      gx = plan[2 * i],
      gz = plan[2 * i + 1],
      ox = i ? plan[2 * i - 2] - gx : 0,
      oz = i ? plan[2 * i - 1] - gz : 0,
      u = Math.floor((x - gx) / s),
      v = Math.floor((z - gz) / s);
    if (!(u >= -half - 1 && u <= half && v >= -half - 1 && v <= half)) continue;
    const at = (m: Morphed) => [gx + m[0] * s + ox * m[2], gz + m[1] * s + oz * m[2]];
    // The morph moves a vertex by at most a cell and the inner shift by half of one: the cell over (x, z) is within one.
    for (let cz = v - 1; cz <= v + 1; cz++)
      for (let cx = u - 1; cx <= u + 1; cx++) {
        if (cx < -half || cx >= half || cz < -half || cz >= half) continue;
        if (i && cx >= -quarter && cx < quarter && cz >= -quarter && cz < quarter) continue;
        const a = morph(cx, cz, R),
          b = morph(cx + 1, cz, R),
          c = morph(cx, cz + 1, R),
          d = morph(cx + 1, cz + 1, R),
          pa = at(a),
          pb = at(b),
          pc = at(c),
          pd = at(d);
        if (
          !(
            barycentric(x, z, pa, pb, pd) ||
            barycentric(x, z, pa, pd, pc) ||
            barycentric(x, z, pa, pb, pc) ||
            barycentric(x, z, pb, pd, pc)
          )
        )
          continue;
        // This cell is drawn over (x, z): from here on a missing height is no answer, not a reason to look elsewhere.
        const ha = height(pa[0], pa[1]),
          hb = height(pb[0], pb[1]),
          hc = height(pc[0], pc[1]),
          hd = height(pd[0], pd[1]);
        if (ha === undefined || hb === undefined || hc === undefined || hd === undefined) return undefined;
        const mid = at([
            (a[0] + b[0] + c[0] + d[0]) / 4,
            (a[1] + b[1] + c[1] + d[1]) / 4,
            (a[2] + b[2] + c[2] + d[2]) / 4,
          ]),
          r = cubic(mid[0], mid[1]);
        if (r === undefined) return undefined;
        const ad = (ha + hd) * 0.5,
          bc = (hb + hc) * 0.5,
          along = Math.abs(r - ad) < Math.abs(r - bc),
          [p, q] = along ? [a, d] : [b, c],
          pe = at([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]),
          he = along ? ad : bc;
        // The fan of `clipmapGrid`: a c e, c d e, d b e, b a e.
        for (const [p0, h0, p1, h1] of [
          [pa, ha, pc, hc],
          [pc, hc, pd, hd],
          [pd, hd, pb, hb],
          [pb, hb, pa, ha],
        ] as [number[], number, number[], number][]) {
          const w = barycentric(x, z, p0, p1, pe);
          if (w) return w[0] * h0 + w[1] * h1 + w[2] * he;
        }
        return undefined;
      }
  }
  return undefined;
}

/** `terrainCubic`: the Catmull-Rom height of `heights` (`columns` square over `origin` + `size`), indices clamped. */
export function catmullRomHeight(
  heights: ArrayLike<number>,
  columns: number,
  origin: readonly [number, number],
  size: number,
  x: number,
  z: number,
): number {
  return cubic(heights, columns, columns, origin, size, size, x, z);
}

/** `terrainCubic` over a `columns` by `rows` grid spanning `width` by `depth` from `origin`, indices clamped. */
function cubic(
  heights: ArrayLike<number>,
  columns: number,
  rows: number,
  origin: readonly [number, number],
  width: number,
  depth: number,
  x: number,
  z: number,
): number {
  const weights = (t: number) => {
    const t2 = t * t,
      t3 = t2 * t;
    return [-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1, -1.5 * t3 + 2 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2];
  };
  const px = Math.min(Math.max((x - origin[0]) / width, 0), 1) * (columns - 1),
    pz = Math.min(Math.max((z - origin[1]) / depth, 0), 1) * (rows - 1),
    i = Math.floor(px),
    j = Math.floor(pz),
    wx = weights(px - i),
    wz = weights(pz - j),
    lastX = columns - 1,
    lastZ = rows - 1;
  let h = 0;
  for (let b = 0; b < 4; b++)
    for (let a = 0; a < 4; a++)
      h +=
        wx[a] *
        wz[b] *
        heights[Math.min(Math.max(j + b - 1, 0), lastZ) * columns + Math.min(Math.max(i + a - 1, 0), lastX)];
  return h;
}

/**
 * A terrain's heightmap as the CPU holds it: `columns` by `rows` heights (row-major, x fastest) spanning `size` from
 * `origin` in world XZ, drawn as `height * scale + offset` (the terrain's `heightScale`, default 1, and offset, default 0).
 * The array is read live, so a caller that edits it in place (and uploads the same texels) is followed.
 */
export interface DrawnHeightmap {
  readonly heights: ArrayLike<number>;
  readonly columns: number;
  readonly rows: number;
  readonly origin: readonly [number, number];
  readonly size: readonly [number, number];
  readonly scale?: number;
  readonly offset?: number;
}

/**
 * The height a `Terrain` drew last frame at scene (x, z) over a heightmap the caller holds (`DrawnHeightmap`): the plane
 * of the clipmap triangle there (`clipmapHeightAt`), its vertices at the shader's `height()` (bilinear, clamped into the
 * map) and its diagonals chosen by `terrainCubic`, all shifted by the terrain's floating origin. Undefined before the
 * first frame, outside the heightmap (the terrain drops those fragments) and where no ring draws ground. The surface a
 * view that uploads its own heightmap gives `bindTerrainContacts` (as `TerrainStream.drawnHeightAt` is for a stream).
 */
export function heightmapDrawnHeightAt(
  x: number,
  z: number,
  terrain: { readonly clipmap?: TerrainClipmap; readonly shift: ArrayLike<number> },
  map: DrawnHeightmap,
): number | undefined {
  const clipmap = terrain.clipmap;
  if (!clipmap) return undefined;
  const { heights, columns: n, rows: m, origin, size, scale = 1, offset = 0 } = map,
    s = terrain.shift,
    wx = x + s[0],
    wz = z + s[2];
  if (!(wx >= origin[0] && wx <= origin[0] + size[0] && wz >= origin[1] && wz <= origin[1] + size[1])) return undefined;
  const bilinear = (qx: number, qz: number) => {
    const u = Math.min(Math.max((qx + s[0] - origin[0]) / size[0], 0), 1) * (n - 1),
      v = Math.min(Math.max((qz + s[2] - origin[1]) / size[1], 0), 1) * (m - 1),
      i = Math.floor(u),
      j = Math.floor(v),
      i1 = Math.min(i + 1, n - 1),
      j1 = Math.min(j + 1, m - 1),
      a = u - i,
      b = v - j,
      top = heights[j * n + i] + (heights[j * n + i1] - heights[j * n + i]) * a,
      bottom = heights[j1 * n + i] + (heights[j1 * n + i1] - heights[j1 * n + i]) * a;
    return (top + (bottom - top) * b) * scale + offset - s[1];
  };
  return clipmapHeightAt(
    x,
    z,
    clipmap,
    bilinear,
    (qx, qz) => cubic(heights, n, m, origin, size[0], size[1], qx + s[0], qz + s[2]) * scale + offset - s[1],
  );
}
