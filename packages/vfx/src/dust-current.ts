// A dusty current on the ground drawn as cloud puffs: a base surge, a pyroclastic current or a powder cloud from a
// depth-averaged solver (such as @margoengine/physics/gravity-current's) put into a `Clouds` of @margoengine/vfx/clouds,
// one puff for each patch of cells its dust makes visible. A patch's visibility is the share of light its dust stops,
// 1 - exp(-tau) for optical depth tau (Beer and Lambert), averaged over its cells; the puff stands on the ground as tall as the
// current is deep and as wide as its patch. Drawn again after the solver moves (or is seeked), it shows the same current
// at the same film time from any order.

/** The current to draw: its grid and, at a point, its depth (m) and its dust's optical depth; and the ground's height. */
export interface DustCurrentSource {
  /** The grid: cells across X and Z, its size, m, and its centre [x, z]. */
  readonly shape: {
    readonly columns: number;
    readonly rows: number;
    readonly width: number;
    readonly depth: number;
    readonly centre: readonly [number, number];
  };
  /** The current at (x, z), m: its depth, m, and its dust's optical depth (1.5 a h / r for grains of radius r). */
  sample(x: number, z: number, out: { depth: number; opacity: number }): { depth: number; opacity: number };
  /** The ground's height at (x, z), m. */
  ground(x: number, z: number): number;
}

/** What `DustCurrent.draw` draws into: a `Clouds` of `@margoengine/vfx/clouds` fits. */
export interface DustCurrentTarget {
  add(options: object): { readonly options: object; readonly matrix: Float32Array };
  remove(cloud: object): boolean;
}

/** Options of {@link DustCurrent}. Every field has a documented default; the constructor checks the ranges. */
export interface DustCurrentOptions {
  /** Cells a puff covers along each axis (default 2): fewer puffs for a fine grid. A whole number from 1 to 64. */
  readonly stride?: number;
  /** The least optical depth a patch needs to be drawn, as the share of light it stops (default 0.1: about a tenth). From 0 to 10. */
  readonly least?: number;
  /** At most this many puffs (default 1024); a patch past it widens the stride. A whole number from 1 to 65,536. */
  readonly most?: number;
  /** The dust's colour, linear RGB (default [0.36, 0.3, 0.23], dry earth, as `Debris`'s dust). */
  readonly color?: readonly [number, number, number];
  /** The puffs' layout seed (default 1). */
  readonly seed?: number;
}

/** One puff as `DustCurrent` lays it: its centre, m, its width, m, and the share of light its patch stops. */
export interface DustCurrentPuff {
  readonly centre: readonly [number, number, number];
  readonly size: number;
  readonly visibility: number;
}

function range(value: number, name: string, low: number, high: number, whole = false): number {
  if (!(value >= low && value <= high) || (whole && !Number.isInteger(value)))
    throw new RangeError(
      `DustCurrent ${name} is ${value}; pass ${whole ? 'a whole number' : 'a number'} from ${low} to ${high}.`,
    );
  return value;
}

/** Draws a dusty current on the ground into a `Clouds` as puffs, one a visible patch, with its visibility as its size. */
export class DustCurrent {
  private readonly stride: number;
  private readonly least: number;
  private readonly most: number;
  private readonly color: readonly [number, number, number];
  private readonly seed: number;
  private cloud: { readonly options: object; readonly matrix: Float32Array } | null = null;
  private target: DustCurrentTarget | null = null;

  constructor(
    readonly source: DustCurrentSource,
    options: DustCurrentOptions = {},
  ) {
    if (!source?.shape || typeof source.sample !== 'function' || typeof source.ground !== 'function')
      throw new TypeError('DustCurrent needs a source with its grid `shape`, `sample(x, z, out)` and `ground(x, z)`.');
    this.stride = range(options.stride ?? 2, 'stride', 1, 64, true);
    this.least = range(options.least ?? 0.1, 'least optical depth', 0, 10);
    this.most = range(options.most ?? 1024, 'most puffs', 1, 65536, true);
    const color = options.color ?? [0.36, 0.3, 0.23];
    if (!(color.length === 3 && color.every((c) => c >= 0 && Number.isFinite(c))))
      throw new RangeError('DustCurrent color is three linear values of 0 or more; pass [r, g, b].');
    this.color = [color[0], color[1], color[2]];
    this.seed = range(options.seed ?? 1, 'seed', 0, 2 ** 31, true);
  }

  /** The puffs the current makes now: one for each visible patch of `stride` by `stride` cells, at most `most`. */
  puffs(): DustCurrentPuff[] {
    const { columns, rows, width, depth, centre } = this.source.shape,
      dx = width / columns,
      dz = depth / rows,
      sample = { depth: 0, opacity: 0 };
    for (let stride = this.stride; ; stride *= 2) {
      const out: DustCurrentPuff[] = [];
      for (let c = 0; c < columns; c += stride)
        for (let r = 0; r < rows; r += stride) {
          // The patch: its deepest cell's depth and the share of light its cells pass, averaged (light through a mix of
          // thick and thin dust is the mean of exp(-tau), not exp of the mean tau).
          let deepest = 0,
            passed = 0,
            n = 0;
          for (let i = c; i < Math.min(columns, c + stride); i++)
            for (let j = r; j < Math.min(rows, r + stride); j++) {
              const x = centre[0] - width / 2 + (i + 0.5) * dx,
                z = centre[1] - depth / 2 + (j + 0.5) * dz;
              this.source.sample(x, z, sample);
              deepest = Math.max(deepest, sample.depth);
              passed += Math.exp(-Math.max(sample.opacity, 0));
              n++;
            }
          const visibility = 1 - passed / n;
          if (!(visibility >= 1 - Math.exp(-this.least)) || !(deepest > 0)) continue;
          const span = Math.min(stride, columns - c) * dx,
            x = centre[0] - width / 2 + (c + Math.min(stride, columns - c) / 2) * dx,
            z = centre[1] - depth / 2 + (r + Math.min(stride, rows - r) / 2) * dz;
          out.push({
            centre: [x, this.source.ground(x, z) + deepest / 2, z],
            size: Math.max(span, deepest),
            visibility,
          });
        }
      if (out.length <= this.most || stride >= Math.max(columns, rows)) return out.slice(0, this.most);
    }
  }

  /** Puts the current's puffs into `clouds` (one cloud, replaced each draw); none when nothing is visible. */
  draw(clouds: DustCurrentTarget): void {
    if (this.target && this.target !== clouds) this.clear();
    this.target = clouds;
    const list = this.puffs();
    if (!list.length) {
      this.clear();
      return;
    }
    let x0 = Number.POSITIVE_INFINITY,
      y0 = Number.POSITIVE_INFINITY,
      z0 = Number.POSITIVE_INFINITY,
      x1 = Number.NEGATIVE_INFINITY,
      y1 = Number.NEGATIVE_INFINITY,
      z1 = Number.NEGATIVE_INFINITY,
      big = 0,
      seen = 0;
    for (const p of list) {
      x0 = Math.min(x0, p.centre[0]);
      x1 = Math.max(x1, p.centre[0]);
      y0 = Math.min(y0, p.centre[1]);
      y1 = Math.max(y1, p.centre[1]);
      z0 = Math.min(z0, p.centre[2]);
      z1 = Math.max(z1, p.centre[2]);
      big = Math.max(big, p.size);
      seen += p.visibility;
    }
    const cx = 0.5 * (x0 + x1),
      cy = 0.5 * (y0 + y1),
      cz = 0.5 * (z0 + z1),
      bounds: [number, number, number] = [Math.max(x1 - x0, 1e-3), Math.max(y1 - y0, 1e-3), Math.max(z1 - z0, 1e-3)];
    const options: Record<string, unknown> = {
      seed: this.seed,
      segments: list.length,
      bounds,
      volume: big,
      color: [...this.color],
      // One opacity for the cloud, the puffs' mean; each puff's own visibility shows as its share of the size.
      opacity: Math.min(1, seen / list.length),
      distribute: (i: number) => {
        const p = list[i]!;
        return {
          point: [
            ((p.centre[0] - cx) * 2) / bounds[0],
            ((p.centre[1] - cy) * 2) / bounds[1],
            ((p.centre[2] - cz) * 2) / bounds[2],
          ],
          volume: (p.size / big) * (0.4 + 0.6 * p.visibility),
        };
      },
    };
    if (!this.cloud) this.cloud = clouds.add(options);
    else Object.assign(this.cloud.options, options);
    const m = this.cloud.matrix;
    m.fill(0);
    m[0] = m[5] = m[10] = m[15] = 1;
    m[12] = cx;
    m[13] = cy;
    m[14] = cz;
  }

  /** Takes the cloud {@link draw} added out of its `Clouds`. */
  clear(): void {
    if (this.cloud) this.target?.remove(this.cloud);
    this.cloud = null;
  }
}
