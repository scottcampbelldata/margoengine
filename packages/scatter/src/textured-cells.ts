// Distance LOD bookkeeping for TexturedScatter (KB-SCATTER-TEXTUREDLOD1), CPU side: placements binned into an XZ grid,
// the screen-size band each copy is in, and stable instance slots for the copies near enough to draw whole.
//
// A copy's band comes from its projected size, as screen-size LOD selection does (Funkhouser and Sequin, "Adaptive
// display algorithm for interactive frame rates during visualization of complex virtual environments", SIGGRAPH 1993,
// doi:10.1145/166117.166149; Luebke, Reddy, Cohen, Varshney, Watson and Huebner, "Level of Detail for 3D Graphics",
// 2002): a bounding sphere of radius r s at distance d covers 2 r s / (d f) pixel rows, f the camera's pixel footprint
// per metre (`pixelFootprint`). Below `pixels` rows the copy fades to its imposter over `band` of that ratio (Giegl and
// Wimmer, "Unpopping: solving the image-space blend problem for smooth discrete LOD transitions", Computer Graphics
// Forum 26(1), 2007, doi:10.1111/j.1467-8659.2007.00943.x), with complementary Bayer masks (`fadeCode`). Copies are
// selected by cells of a uniform grid, a flat take on Clark's hierarchy ("Hierarchical geometric models for visible
// surface algorithms", CACM 19(10), 1976, doi:10.1145/360349.360354), so a frame visits cells, not copies.

/**
 * How far a copy is into its LOD band: 0 drawn whole, 1 imposter only, between the two cross-fading. `distance` from the
 * eye to the copy's origin, `scale` its largest axis scale, `radius` the model's bounding radius, `footprint` the
 * camera's pixel footprint per metre of distance, `pixels` the projected height in pixel rows below which the fade
 * starts, `band` the fade's width as a fraction of that ratio.
 */
export function lodBand(
  distance: number,
  scale: number,
  radius: number,
  footprint: number,
  pixels: number,
  band: number,
): number {
  const q = (distance * footprint * pixels) / (2 * radius * scale);
  return Math.min(1, Math.max(0, (q - 1) / band));
}

/**
 * How far a copy is into a distance band (`distance: [start, end]`): 0 nearer than `start`, 1 past `end`, linear
 * between, whatever its size on screen.
 */
export function distanceBand(distance: number, start: number, end: number): number {
  return Math.min(1, Math.max(0, (distance - start) / (end - start)));
}

/**
 * WGSL twin of {@link lodBand}: `fn texturedBand(distance, scale, lod)` with `lod = (radius, footprint, pixels, band)`,
 * or of {@link distanceBand} with `lod = (-1, start, end, 0)` (a radius is never negative).
 */
export const lodBandCode = /* wgsl */ `
fn texturedBand(distance:f32,scale:f32,lod:vec4f)->f32 {
 if(lod.x<0.0){return clamp((distance-lod.y)/(lod.z-lod.y),0.0,1.0);}
 return clamp((distance*lod.y*lod.z/(2.0*lod.x*scale)-1.0)/lod.w,0.0,1.0);
}
`;

/**
 * WGSL `fn scatterBand(m, eye, lod)`: {@link lodBand} of the copy placed by column-major row `m` (origin and largest axis
 * scale, as {@link placementOf}), for an eye in the same space. The near copy and its imposter both call it on the same
 * row, so their Bayer masks stay exact complements. Needs {@link lodBandCode}.
 */
export const rowBandCode = /* wgsl */ `
fn scatterBand(m:mat4x4f,eye:vec3f,lod:vec4f)->f32 {
 return texturedBand(distance(m[3].xyz,eye),max(length(m[0].xyz),max(length(m[1].xyz),length(m[2].xyz))),lod);
}
`;

/** The distance at which a copy of `scale` leaves its band ({@link lodBand} reaches 1). */
export function bandEnd(scale: number, radius: number, footprint: number, pixels: number, band: number): number {
  return footprint > 0 ? ((1 + band) * 2 * radius * scale) / (footprint * pixels) : Infinity;
}

/** A placement's origin (its translation) and largest axis scale, from a column-major affine matrix. */
export function placementOf(matrix: ArrayLike<number>, at = 0): [number, number, number, number] {
  const m = (k: number) => matrix[at + k];
  return [
    m(12),
    m(13),
    m(14),
    Math.max(Math.hypot(m(0), m(1), m(2)), Math.hypot(m(4), m(5), m(6)), Math.hypot(m(8), m(9), m(10))),
  ];
}

/**
 * Placements binned into a uniform XZ grid of about `perCell` copies a cell, at most 256 cells a side, as compressed
 * lists (`start`, `copies`), with each cell's height range and largest copy scale.
 */
export class PlacementCells {
  readonly nx: number;
  readonly nz: number;
  readonly minX: number;
  readonly minZ: number;
  readonly side: number;
  /** Copies of cell c are `copies[start[c]]` to `copies[start[c + 1] - 1]`, in placement order. */
  readonly start: Uint32Array;
  readonly copies: Uint32Array;
  /** Per cell: lowest and highest origin y, and largest scale. */
  readonly low: Float32Array;
  readonly high: Float32Array;
  readonly scale: Float32Array;
  /** Per copy: x, y, z and largest scale. */
  readonly places: Float32Array;

  constructor(matrices: Float32Array, perCell = 8) {
    const count = matrices.length / 16,
      places = (this.places = new Float32Array(count * 4));
    let minX = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const p = placementOf(matrices, i * 16);
      places.set(p, i * 4);
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[2]);
      maxZ = Math.max(maxZ, p[2]);
    }
    if (!count) minX = minZ = maxX = maxZ = 0;
    const width = Math.max(maxX - minX, 1e-6),
      depth = Math.max(maxZ - minZ, 1e-6),
      cells = Math.max(1, Math.min(65536, Math.ceil(count / perCell)));
    // Square cells: side^2 * cells = width * depth, each axis between 1 and 256 cells.
    let side = Math.sqrt((width * depth) / cells);
    side = Math.max(side, width / 256, depth / 256);
    const nx = (this.nx = Math.min(256, Math.max(1, Math.ceil(width / side)))),
      nz = (this.nz = Math.min(256, Math.max(1, Math.ceil(depth / side))));
    // A hair wider than the extent, so the far edge's copies fall in the last cell.
    this.side = side * (1 + 2 ** -20);
    this.minX = minX;
    this.minZ = minZ;
    const cellOf = new Uint32Array(count),
      start = (this.start = new Uint32Array(nx * nz + 1));
    for (let i = 0; i < count; i++) {
      const cx = Math.min(nx - 1, Math.floor((places[i * 4] - minX) / this.side)),
        cz = Math.min(nz - 1, Math.floor((places[i * 4 + 2] - minZ) / this.side));
      cellOf[i] = cz * nx + cx;
      start[cellOf[i] + 1]++;
    }
    for (let c = 0; c < nx * nz; c++) start[c + 1] += start[c];
    const fill = start.slice(0, nx * nz),
      copies = (this.copies = new Uint32Array(count));
    this.low = new Float32Array(nx * nz).fill(Infinity);
    this.high = new Float32Array(nx * nz).fill(-Infinity);
    this.scale = new Float32Array(nx * nz);
    for (let i = 0; i < count; i++) {
      const c = cellOf[i];
      copies[fill[c]++] = i;
      this.low[c] = Math.min(this.low[c], places[i * 4 + 1]);
      this.high[c] = Math.max(this.high[c], places[i * 4 + 1]);
      this.scale[c] = Math.max(this.scale[c], places[i * 4 + 3]);
    }
  }

  /** The distance from `eye` to the box of cell `c`'s origins (0 inside). */
  distance(c: number, eye: ArrayLike<number>): number {
    const cx = c % this.nx,
      cz = (c - cx) / this.nx,
      x0 = this.minX + cx * this.side,
      z0 = this.minZ + cz * this.side,
      dx = Math.max(0, x0 - eye[0], eye[0] - x0 - this.side),
      dy = Math.max(0, this.low[c] - eye[1], eye[1] - this.high[c]),
      dz = Math.max(0, z0 - eye[2], eye[2] - z0 - this.side);
    return Math.hypot(dx, dy, dz);
  }

  /**
   * The cells that hold a copy, at their largest scale, within `reach(scale)` of `eye`: the cells whose copies may
   * still draw whole or fade. Ascending.
   */
  near(eye: ArrayLike<number>, reach: (scale: number) => number): number[] {
    const out: number[] = [];
    for (let c = 0; c < this.nx * this.nz; c++)
      if (this.start[c + 1] > this.start[c] && this.distance(c, eye) <= reach(this.scale[c])) out.push(c);
    return out;
  }
}

/**
 * Stable instance slots for the copies of the cells drawn whole: a copy keeps its slot while its cell stays in, so the
 * previous frame's rows (TAA's motion) stay valid. A cell that leaves frees its copies' slots for the next to enter;
 * `capacity` doubles when they run out.
 */
export class CellSlots {
  /** Slot of each copy, -1 when its cell is out. */
  readonly slotOf: Int32Array;
  /** Copy in each slot, -1 when free. */
  copyAt: Int32Array;
  #free: number[] = [];
  #cells = new Set<number>();
  #used = 0;

  readonly cells: PlacementCells;

  constructor(cells: PlacementCells, capacity = 64) {
    this.cells = cells;
    this.slotOf = new Int32Array(cells.copies.length).fill(-1);
    this.copyAt = new Int32Array(Math.max(1, capacity)).fill(-1);
  }

  /** Slots in use, free ones included below the highest. Rows past it need not draw. */
  get used(): number {
    return this.#used;
  }

  get capacity(): number {
    return this.copyAt.length;
  }

  /**
   * Makes `cells` (from {@link PlacementCells.near}) the set drawn whole. Returns the slots whose copy changed (freed
   * ones hold -1 in `copyAt`) and whether the capacity grew, in which case every slot is to be written again.
   */
  update(cells: readonly number[]): { changed: number[]; grown: boolean } {
    const next = new Set(cells),
      changed: number[] = [],
      { start, copies } = this.cells;
    for (const c of this.#cells)
      if (!next.has(c))
        for (let k = start[c]; k < start[c + 1]; k++) {
          const copy = copies[k],
            slot = this.slotOf[copy];
          this.slotOf[copy] = -1;
          this.copyAt[slot] = -1;
          this.#free.push(slot);
          changed.push(slot);
        }
    let grown = false;
    for (const c of next)
      if (!this.#cells.has(c))
        for (let k = start[c]; k < start[c + 1]; k++) {
          const copy = copies[k];
          let slot = this.#free.pop();
          if (slot === undefined) {
            if (this.#used === this.copyAt.length) {
              const wider = new Int32Array(this.copyAt.length * 2).fill(-1);
              wider.set(this.copyAt);
              this.copyAt = wider;
              grown = true;
            }
            slot = this.#used++;
          }
          this.slotOf[copy] = slot;
          this.copyAt[slot] = copy;
          changed.push(slot);
        }
    this.#cells = next;
    return { changed: [...new Set(changed)].sort((a, b) => a - b), grown };
  }
}
