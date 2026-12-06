// The terrain bed drawn as a mesh: the vertices and triangles of a `Bed` (the physics framework's terrain bed,
// `@margoengine/physics/earth` TerrainBed), exactly as the kernel triangulates it, so what is drawn is what bodies,
// soil solvers and water stand on. A heap a slide or a ship pushes up shows at its true height (terrain/deform's print
// map cannot hold one). Normals are area-weighted vertex normals of the bed's own triangles (the "mean weighted by
// area of triangles" of Max 1999, "Weights for Computing Vertex Normals from Facet Normals", Journal of Graphics Tools
// 4(2), 1-6). Updates are by patch: only the vertices whose elevation changed and their one-ring neighbours are
// rewritten, so a crater touching 1% of the bed costs 1% of a rebuild.
import { Geometry } from '@margoengine/core';
import type { Bed, BedGrid } from '@margoengine/math/fields';

type Shape = Omit<BedGrid, 'cell'>;

/** What a {@link BedMesh} update rewrote. */
export interface BedPatch {
  /** Vertices whose elevation changed. */
  readonly changed: number;
  /** Vertices whose position or normal was rewritten (the changed ones and their neighbours). */
  readonly rewritten: number;
}

const check = (shape: Shape): number => {
  const { columns, rows, width, depth, centre } = shape;
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1)
    throw new RangeError('A bed mesh needs whole numbers of columns and rows from 1 up');
  if (!(width > 0 && depth > 0 && Number.isFinite(width) && Number.isFinite(depth)))
    throw new RangeError('A bed mesh needs a finite width and depth above zero, m');
  if (!centre || centre.length !== 2 || !centre.every(Number.isFinite))
    throw new RangeError('A bed mesh centre is [x, z], two finite metres');
  const count = (columns + 1) * (rows + 1);
  if (count > 11_184_810) throw new RangeError('A bed mesh has at most 11,184,810 vertices; use fewer cells or tiles');
  return count;
};

/**
 * A mesh of a terrain bed. Build it once from the bed, then call {@link BedMesh.update} after the world steps and set
 * the returned geometry on the mesh when it changed.
 * ```ts
 * const bedMesh = new BedMesh(terrain.bed);
 * const mesh = engine.createMesh().setGeometry(bedMesh.geometry()).setMaterial(mud);
 * // each frame, after world.step():
 * if (bedMesh.update(terrain.bed).changed) mesh.setGeometry(bedMesh.geometry());
 * ```
 */
export class BedMesh {
  /** Vertex positions, xyz m, in the bed's layout (element r + (rows + 1) c). */
  readonly positions: Float32Array;
  /** Unit vertex normals. */
  readonly normals: Float32Array;
  /** Triangles, the kernel's split along (r + 1, c) to (r, c + 1), counter-clockwise seen from above. */
  readonly indices: Uint32Array;
  /** The elevations the mesh holds, f64. */
  readonly elevations: Float64Array;
  private readonly shape: Shape;
  private cached?: Geometry;

  constructor(bed: Bed) {
    const count = check(bed);
    if (bed.elevations.length !== count)
      throw new RangeError(
        `A bed of ${bed.columns} by ${bed.rows} cells has ${count} elevations, got ${bed.elevations.length}`,
      );
    this.shape = { columns: bed.columns, rows: bed.rows, width: bed.width, depth: bed.depth, centre: [...bed.centre] };
    const { columns, rows, width, depth, centre } = this.shape;
    this.positions = new Float32Array(count * 3);
    this.normals = new Float32Array(count * 3);
    this.elevations = new Float64Array(count);
    for (let c = 0; c <= columns; c++)
      for (let r = 0; r <= rows; r++) {
        const i = r + (rows + 1) * c,
          e = bed.elevations[i]!;
        if (!Number.isFinite(e)) throw new RangeError('A bed mesh needs finite elevations');
        this.elevations[i] = e;
        this.positions[3 * i] = centre[0] - width / 2 + (width * c) / columns;
        this.positions[3 * i + 1] = e;
        this.positions[3 * i + 2] = centre[1] - depth / 2 + (depth * r) / rows;
      }
    this.indices = new Uint32Array(columns * rows * 6);
    let k = 0;
    for (let c = 0; c < columns; c++)
      for (let r = 0; r < rows; r++) {
        const at = (row: number, column: number) => row + (rows + 1) * column;
        // (r, c), (r + 1, c), (r, c + 1) and (r + 1, c + 1), (r, c + 1), (r + 1, c), wound so the normal points up.
        this.indices.set([at(r, c), at(r + 1, c), at(r, c + 1), at(r + 1, c + 1), at(r, c + 1), at(r + 1, c)], k);
        k += 6;
      }
    for (let i = 0; i < count; i++) this.normalAt(i);
  }

  /** The current geometry (a new Geometry after an update that changed something). */
  geometry(): Geometry {
    return (this.cached ??= new Geometry(this.positions, this.normals, this.indices));
  }

  /**
   * Takes the bed's current elevations and rewrites the vertices that changed and the normals around them.
   * @throws RangeError when the bed's grid is not the one this mesh was built from.
   */
  update(bed: Bed): BedPatch {
    const s = this.shape;
    if (
      bed.columns !== s.columns ||
      bed.rows !== s.rows ||
      bed.width !== s.width ||
      bed.depth !== s.depth ||
      bed.centre[0] !== s.centre[0] ||
      bed.centre[1] !== s.centre[1]
    )
      throw new RangeError('BedMesh.update needs the bed it was built from; build a new BedMesh for another grid');
    const rows = s.rows + 1,
      e = bed.elevations,
      dirty = new Set<number>();
    let changed = 0;
    for (let i = 0; i < this.elevations.length; i++) {
      const v = e[i]!;
      if (v === this.elevations[i]) continue;
      if (!Number.isFinite(v)) throw new RangeError('A bed mesh needs finite elevations');
      this.elevations[i] = v;
      this.positions[3 * i + 1] = v;
      changed++;
      const r = i % rows,
        c = (i - r) / rows;
      for (let dc = -1; dc <= 1; dc++)
        for (let dr = -1; dr <= 1; dr++) {
          const rr = r + dr,
            cc = c + dc;
          if (rr >= 0 && rr < rows && cc >= 0 && cc <= s.columns) dirty.add(rr + rows * cc);
        }
    }
    for (const i of dirty) this.normalAt(i);
    if (changed) this.cached = undefined;
    return { changed, rewritten: dirty.size };
  }

  // Sum of the cross products (twice the area times the unit normal) of the up to six triangles around vertex i.
  private normalAt(i: number): void {
    const { columns, rows } = this.shape,
      n = rows + 1,
      r = i % n,
      c = (i - r) / n,
      p = this.positions,
      at = (row: number, column: number) => row + n * column,
      sum = [0, 0, 0];
    const add = (a: number, b: number, d: number) => {
      const ux = p[3 * b]! - p[3 * a]!,
        uy = p[3 * b + 1]! - p[3 * a + 1]!,
        uz = p[3 * b + 2]! - p[3 * a + 2]!,
        vx = p[3 * d]! - p[3 * a]!,
        vy = p[3 * d + 1]! - p[3 * a + 1]!,
        vz = p[3 * d + 2]! - p[3 * a + 2]!;
      sum[0] += uy * vz - uz * vy;
      sum[1] += uz * vx - ux * vz;
      sum[2] += ux * vy - uy * vx;
    };
    // The cells around the vertex: (r - 1 .. r, c - 1 .. c); each adds its triangles that hold the vertex.
    for (let cc = c - 1; cc <= c; cc++)
      for (let rr = r - 1; rr <= r; rr++) {
        if (cc < 0 || rr < 0 || cc >= columns || rr >= rows) continue;
        const t0 = [at(rr, cc), at(rr + 1, cc), at(rr, cc + 1)],
          t1 = [at(rr + 1, cc + 1), at(rr, cc + 1), at(rr + 1, cc)];
        if (t0.includes(i)) add(t0[0]!, t0[1]!, t0[2]!);
        if (t1.includes(i)) add(t1[0]!, t1[1]!, t1[2]!);
      }
    const l = Math.hypot(sum[0]!, sum[1]!, sum[2]!) || 1,
      flip = sum[1]! < 0 ? -1 : 1;
    this.normals[3 * i] = (flip * sum[0]!) / l;
    this.normals[3 * i + 1] = (flip * sum[1]!) / l;
    this.normals[3 * i + 2] = (flip * sum[2]!) / l;
  }
}
