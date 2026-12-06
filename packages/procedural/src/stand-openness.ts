// How open each tree of a forest grew, from the forest's cover map (KB-LOOK-FLAGPOLE1): the `open` of
// `ConiferFormOptions` a tree takes from where it stands, so a stand's edge, a clearing's rim, the trees along a line
// cut through the forest and an open subalpine clump keep their crowns far down the stem, and a closed stand's interior
// sheds them, with no scene having to say which tree is which.
//
// Two measures, the larger counts:
// - The cover round a tree: one minus the mean cover in a disc of `radius` (default 12 m, about two crown widths of
//   a mature spruce), from a summed-area table (F. C. Crow, "Summed-area tables for texture mapping", SIGGRAPH 1984).
// - Its distance to the nearest gap (a cell under `gap` cover), by a two-pass 3-4 chamfer distance transform
//   (G. Borgefors, "Distance transformations in digital images", Computer Vision, Graphics, and Image Processing 34(3),
//   344-371, 1986): 1 at the gap's rim, falling to 0 at `edge` metres (default 15). Edge influence on a forest's
//   structure reaches tens of metres in from a boundary (K. A. Harper et al., "Edge influence on forest structure and
//   composition in fragmented landscapes", Conservation Biology 19(3), 768-782, 2005); a crown's own edge response
//   lies within one or two tree heights. Ours, inside that.

/** Options of {@link standOpenness}. */
export interface StandOpennessOptions {
  /** Metres a cell of the map spans. Required. */
  readonly cell: number;
  /** Radius of the disc whose mean cover a tree sees, metres. Default 12. */
  readonly radius?: number;
  /** Distance from a gap at which a tree counts as interior, metres. Default 15. */
  readonly edge?: number;
  /** Cover under which a cell is a gap, 0 to 1. Default 0.2. */
  readonly gap?: number;
}

/**
 * Each cell's openness, 0 (a closed stand's interior) to 1 (alone in the open), from a cover map of `width` x
 * `height` cells, row-major, 0 to 255. Pass it to a tree standing there as `ConiferFormOptions.open`, or split the
 * map with {@link opennessBands}.
 * @throws RangeError for a map whose size does not match or an option out of range.
 * @example
 * const open = standOpenness(cover, 256, 256, { cell: 4 });
 * coniferForm('norway-spruce', { age: 'old', open: open[128 * 256 + 128] });
 */
export function standOpenness(
  cover: ArrayLike<number>,
  width: number,
  height: number,
  options: StandOpennessOptions,
): Float32Array {
  const { cell } = options ?? ({} as StandOpennessOptions),
    radius = options?.radius ?? 12,
    edge = options?.edge ?? 15,
    gap = options?.gap ?? 0.2;
  if (
    !(
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      cover?.length === width * height
    )
  )
    throw new RangeError('standOpenness: cover must hold width x height cells.');
  for (const [name, v] of [
    ['cell', cell],
    ['radius', radius],
    ['edge', edge],
  ] as const)
    if (!(typeof v === 'number' && v > 0 && Number.isFinite(v)))
      throw new RangeError(`standOpenness: ${name} must be a positive number of metres.`);
  if (!(typeof gap === 'number' && gap >= 0 && gap <= 1)) throw new RangeError('standOpenness: gap must be 0 to 1.');
  const W = width + 1,
    sum = new Float64Array(W * (height + 1));
  for (let z = 0; z < height; z++)
    for (let x = 0, row = 0; x < width; x++) {
      row += cover[z * width + x] / 255;
      sum[(z + 1) * W + x + 1] = sum[z * W + x + 1] + row;
    }
  // Chamfer distance to the nearest gap, in thirds of a cell (3 straight, 4 diagonal).
  const far = 1e9,
    d = new Float64Array(width * height);
  for (let k = 0; k < d.length; k++) d[k] = cover[k] / 255 < gap ? 0 : far;
  const pass = (z: number, x: number, dz: number, dx: number, w: number) => {
    const zz = z + dz,
      xx = x + dx;
    if (zz >= 0 && zz < height && xx >= 0 && xx < width)
      d[z * width + x] = Math.min(d[z * width + x], d[zz * width + xx] + w);
  };
  for (let z = 0; z < height; z++)
    for (let x = 0; x < width; x++) {
      pass(z, x, 0, -1, 3);
      pass(z, x, -1, -1, 4);
      pass(z, x, -1, 0, 3);
      pass(z, x, -1, 1, 4);
    }
  for (let z = height - 1; z >= 0; z--)
    for (let x = width - 1; x >= 0; x--) {
      pass(z, x, 0, 1, 3);
      pass(z, x, 1, 1, 4);
      pass(z, x, 1, 0, 3);
      pass(z, x, 1, -1, 4);
    }
  const r = Math.max(1, Math.round(radius / cell)),
    out = new Float32Array(width * height);
  for (let z = 0; z < height; z++)
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r),
        x1 = Math.min(width, x + r + 1),
        z0 = Math.max(0, z - r),
        z1 = Math.min(height, z + r + 1),
        mean = (sum[z1 * W + x1] - sum[z0 * W + x1] - sum[z1 * W + x0] + sum[z0 * W + x0]) / ((x1 - x0) * (z1 - z0)),
        k = z * width + x,
        // Metres in from the first cell beside the gap: a tree in that cell stands on the gap's rim, open to it.
        metres = d[k] >= far ? Infinity : Math.max(0, (d[k] / 3 - 1) * cell);
      out[k] = Math.min(1, Math.max(1 - mean, 1 - metres / edge, 0));
    }
  return out;
}

/** What {@link opennessBands} gives: a cover map per openness and the openness each stands for. */
export interface OpennessBands {
  /** The openness of each band, ascending, as given. */
  readonly levels: readonly number[];
  /** Each band's share of the cover map, 0 to 255; summed over the bands, each cell's cover as it was (to rounding). */
  readonly maps: readonly Uint8Array[];
}

/**
 * Splits a cover (or density) map by openness, so a scatter plants each band with the tree mesh built at its
 * `open`: a cell between two levels gives its cover to both, in proportion (a hat function on each level), so the
 * trees of all bands together stand as the map does.
 * @throws RangeError for levels not ascending from 0 to 1 or sizes that do not match.
 * @example
 * const { maps } = opennessBands(cover, standOpenness(cover, 256, 256, { cell: 4 }), [0, 0.5, 1]);
 */
export function opennessBands(
  cover: ArrayLike<number>,
  openness: ArrayLike<number>,
  levels: readonly number[] = [0, 0.5, 1],
): OpennessBands {
  if (!(cover?.length === openness?.length))
    throw new RangeError('opennessBands: cover and openness must be the same size.');
  if (
    !(
      Array.isArray(levels) &&
      levels.length >= 1 &&
      levels.every((v, i) => v >= 0 && v <= 1 && (i === 0 || v > levels[i - 1]))
    )
  )
    throw new RangeError('opennessBands: levels must ascend within 0 to 1.');
  const maps = levels.map(() => new Uint8Array(cover.length)),
    n = levels.length;
  for (let k = 0; k < cover.length; k++) {
    const o = Math.min(levels[n - 1], Math.max(levels[0], openness[k]));
    let b = 0;
    while (b + 1 < n && levels[b + 1] < o) b++;
    const t = b + 1 < n ? (o - levels[b]) / (levels[b + 1] - levels[b]) : 0;
    maps[b][k] = Math.round(cover[k] * (1 - t));
    if (b + 1 < n) maps[b + 1][k] = Math.round(cover[k] * t);
  }
  return { levels: Object.freeze([...levels]), maps: Object.freeze(maps) };
}
