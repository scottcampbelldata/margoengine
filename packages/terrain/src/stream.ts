/// <reference lib="esnext.disposable" preserve="true" />
// Height streaming for worlds bigger than one heightmap. The terrain draws one heightmap, a window of `window` x
// `window` tiles centred on the camera; as the camera crosses into a new tile the window moves by whole tiles. Only the
// newly exposed tiles are loaded and uploaded, the incremental update of a clipmap level as the viewer moves (Tanner,
// Migdal and Jones 1998, "The Clipmap: A Virtual Mipmap", SIGGRAPH; Losasso and Hoppe 2004, "Geometry Clipmaps:
// Terrain Rendering Using Nested Regular Grids", SIGGRAPH, section 3; Asirvatham and Hoppe 2005, GPU Gems 2 ch. 2).
// Both wrap the texture toroidally so kept texels never move; that would change the root terrain shader, which clamps.
// Here the kept texels are scrolled instead, by two GPU texture copies through a scratch texture (no CPU upload), so
// the root shader and everyone who does not stream keep their code. A tile's texels sit at the same world positions in
// every window, so the drawn ground does not move when the window does. Uploads go in bands of rows within a texel
// budget per frame, the nearest tile first, so a tile never stalls a frame. `far` (`@margoengine/terrain/far`) adds a
// second, coarser window of the same kind (stream-window.ts) for the ground past this one.
import type { EngineKernel } from '@margoengine/core';
import { engineRuntime, type Engine, type EnginePlugin } from '@margoengine/core/extension';
import { MargoError } from '@margoengine/math/errors';
import { Terrain, type TerrainOptions, type TerrainSource, type TerrainTextures } from './index.js';
import { catmullRomHeight, clipmapHeightAt } from './drawn.js';
import { holeByte } from './hole-cut.js';
import {
  residentSample,
  TileWindow,
  type TerrainStreamChange,
  type TerrainStreamLoad,
  type TerrainStreamTile,
  type TerrainTiles,
} from './stream-window.js';
export { clipmapHeightAt, type TerrainClipmap } from './drawn.js';
export type {
  TerrainStreamChange,
  TerrainStreamLoad,
  TerrainStreamTile,
  TerrainTiles,
} from './stream-window.js';

/** {@link TerrainStream} options: the terrain's own options without `textures`, `origin` and `size`, plus these.
 * The clipmap window defaults to `'camera'`, on the same world lattice as its tiles. */
export interface TerrainStreamOptions extends Omit<TerrainOptions, 'textures' | 'origin' | 'size'> {
  /** World size of a tile side, above 0. */
  readonly tileSize: number;
  /** Height samples per tile side, an integer from 2 to 1,024. Adjacent tiles share no samples. */
  readonly tileTexels: number;
  /** Tiles per window side, an even integer from 2 to 16. Default 4. The window must fit the device's 2D texture limit. */
  readonly window?: number;
  /**
   * World XZ of tile (0, 0)'s minimum corner (its first sample). Default [0, 0]. With a `corridor` it is moved down onto
   * the band's source grid (the greatest lattice point at or below it on each axis), so the rings sample the grid the band
   * draws and do not smooth it between its samples; `tileOrigin` gives the origin used.
   */
  readonly origin?: readonly [number, number];
  /**
   * Loads tile (x, z) (any integers; tile (x, z) starts at `at`, `tileOrigin + [x, z] * tileSize`). Resolve undefined or null
   * for no data there (the tile keeps `fill`; with `far` the far ring's ground shows there). `signal` aborts when the
   * tile leaves the window or the stream is disposed.
   */
  readonly load: (x: number, z: number, signal: AbortSignal) => Promise<TerrainStreamTile | null | undefined>;
  /** Makes the layer colour array (`TerrainTextures.layers`), at attachment and again after device restoration. */
  readonly colors: (device: GPUDevice) => GPUTexture;
  /** Painted weight textures per tile, 0 to 4 (enough for the layers, 4 each). Default 0: the height and slope rules. */
  readonly weights?: number;
  /** Texels uploaded per frame (one tile row at least). Default 65,536 (one 256 x 256 tile). */
  readonly budget?: number;
  /** Tile loads in flight at once, 1 to 64, the far ring's included. Default 4. */
  readonly concurrency?: number;
  /** Height of texels whose tile is not loaded yet, finite. Default 0. */
  readonly fill?: number;
  /** Aborts every load; no new ones start, and `ready` rejects with its reason. */
  readonly signal?: AbortSignal;
  /**
   * Times a tile whose `load` rejects is loaded again before it counts as failed, 0 to 16. Default 2. A tile of the
   * wrong shape and an aborted load are not retried. `retry()` starts every failed tile over.
   */
  readonly retries?: number;
  /**
   * Base wait before a retry in milliseconds, 0 or more. Default 250. Retry k (from 0) waits a random time up to
   * `retryDelay * 2^k`, capped at 30 s (exponential backoff with full jitter), so tiles that failed together do not
   * all ask again at once.
   */
  readonly retryDelay?: number;
  /**
   * The longest an offline frame's `settle` waits for its tiles, in milliseconds, above 0. Default 120000. Past it,
   * `settle` rejects with MargoError `'timeout'` naming each tile it still waits on, its state and its last load error.
   */
  readonly settleTimeout?: number;
  /**
   * Stream a normal map with the heights: each tile with data gives `normals`, and the terrain shades with them in place
   * of normals from neighbouring heights (`TerrainTextures.normalmap`), so lighting keeps detail finer than the height
   * samples. Texels not loaded yet face straight up. Default false.
   */
  readonly normals?: boolean;
  /**
   * Stream a tint texture with the heights (`TerrainTextures.tint`, as `rgba8unorm-srgb`; needs `weights`): layers with
   * `tint: true` move toward each tile's `tint` colour by its A, a draped photograph or a season map. Texels not loaded
   * yet, and tiles without `tint`, are untinted. Default false.
   */
  readonly tint?: boolean;
  /**
   * Stream a hole mask with the heights (`TerrainTextures.holes`, see `@margoengine/terrain/holes`): a tile may give
   * `holes`, RGBA bytes whose R is under 128 where the ground is not drawn (a tunnel mouth, a mine shaft, a cellar), so
   * a cut follows its tile as the window moves. Texels not loaded yet, and tiles without `holes`, are ground. The near
   * window only: the far ring's coarse ground shows no holes. Default false.
   */
  readonly holes?: boolean;
  /**
   * Draw coarser ground past the window: `terrainFar({ scale, load })` from `@margoengine/terrain/far`, a second window
   * of bigger tiles the heights blend into with distance. With it, `levels` defaults to enough rings to reach the far
   * ring's edge. Default: none (nothing past the window is drawn).
   */
  readonly far?: TerrainStreamFar;
  /**
   * A band of ground kept at its survey's spacing at every distance, `corridorBand(...)` from
   * `@margoengine/terrain/corridor` (a railway's or road's formation): drawn as its own cells after the clipmap's rings in
   * every terrain pass, the rings cut where it draws, its edge on the rings' triangles; `drawnHeightAt` reads it there.
   * Its heights are world heights. Default: none.
   */
  readonly corridor?: TerrainStreamCorridor;
}

/** What a {@link TerrainStream} needs of its corridor band; `corridorBand` (`@margoengine/terrain/corridor`) makes one. */
export interface TerrainStreamCorridor {
  /** Whether the band draws world (x, z). */
  contains(x: number, z: number): boolean;
  /** The world height the band draws at world (x, z) over `coarse`, the rings' drawn world height. */
  heightAt(x: number, z: number, coarse: (x: number, z: number) => number | undefined): number | undefined;
  /** The band's source grid spacing and one of its lattice points: the stream's tiles are placed on that grid. */
  readonly spacing?: number;
  readonly origin?: readonly [number, number];
  /** Binds the band to the terrain: its shader source per device and a disposer. */
  bind(terrain: { heightOffset: number; origin: () => readonly [number, number] }): {
    source(device: GPUDevice): TerrainSource;
    dispose(): void;
  };
}

/**
 * The height drawn at world (x, z) with a corridor band over the clipmap: the band's triangle where it draws (the rings
 * are cut there), the rings' (`rings`, world heights) elsewhere; undefined where the rings draw no ground.
 * `TerrainStream.drawnHeightAt` reads it, and so can a check that models the drawn ground without a stream.
 */
export function corridorHeightAt(
  x: number,
  z: number,
  rings: (x: number, z: number) => number | undefined,
  band?: Pick<TerrainStreamCorridor, 'contains' | 'heightAt'>,
): number | undefined {
  const ground = rings(x, z);
  return ground === undefined || !band?.contains(x, z) ? ground : band.heightAt(x, z, rings);
}

/** Two terrain sources as one: `a`'s bindings first, its shader edits applied first. */
function bothSources(a: TerrainSource | undefined, b: TerrainSource | undefined): TerrainSource | undefined {
  if (!a || !b) return a ?? b;
  return {
    entries: (binding) => {
      const first = a.entries(binding);
      return [...first, ...b.entries(binding + first.length)];
    },
    resources: () => [...a.resources(), ...b.resources()],
    shader: (code, binding) => b.shader(a.shader(code, binding), binding + a.entries(binding).length),
    instances: () => (a.instances?.() ?? 0) + (b.instances?.() ?? 0),
    prepare: (clipmap) => (a.prepare?.(clipmap), b.prepare?.(clipmap)),
  };
}

/** A tile window the far ring reads: its tiles, which hold data, and its textures. */
export interface TerrainStreamWindow extends TerrainTiles {
  /** Whether tile (x, z) is resident with loaded data, not just `fill`. */
  holds(x: number, z: number): boolean;
  /** The window's textures, made for the current device. */
  readonly textures: {
    readonly height: GPUTexture;
    readonly weights: readonly GPUTexture[];
    readonly normals?: GPUTexture;
    readonly tint?: GPUTexture;
  };
}

/** What a {@link TerrainStream} needs of its far ring; `terrainFar` (`@margoengine/terrain/far`) makes one. */
export interface TerrainStreamFar {
  /** Loads far tile (x, z), which starts at `at`, the stream's `tileOrigin + [x, z] * tileSize` of the far ring. */
  readonly load: TerrainStreamLoad;
  /**
   * The far window for a stream with these tiles: its tile side in world units, texels and tiles per side, and how far
   * from the camera on each axis it draws (`reach`).
   * @throws RangeError when the two windows do not fit together.
   */
  plan(near: { tileSize: number; tileTexels: number; window: number }): {
    tileSize: number;
    tileTexels: number;
    window: number;
    reach: number;
  };
  /** Joins the two windows: returns what draws and updates the blend between them. */
  bind(
    near: TerrainStreamWindow,
    far: TerrainStreamWindow,
    terrain: Pick<TerrainOptions, 'heightScale' | 'heightOffset'>,
  ): {
    /** The shader additions on `device`, at attachment and after device restoration (after both windows' textures). */
    source(device: GPUDevice): TerrainSource;
    /** One frame: the camera's world XZ and the seconds since the last. Returns whether the drawn ground changed. */
    update(delta: number, x: number, z: number): boolean;
    dispose(): void;
  };
}

interface Waiter {
  resolve(): void;
  reject(reason: unknown): void;
}

/** The shift of a terrain without a floating origin. */
const NO_SHIFT: readonly number[] = [0, 0, 0];
let nextId = 0;
const integer = (v: unknown, lo: number, hi: number): boolean =>
  Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** How often an offline frame's `settle` follows and schedules again while a tile is missing, ms. */
const SETTLE_POLL_MS = 200;

/**
 * A {@link Terrain} whose heightmap (and painted weights) stream in tiles around the camera, so the world can be far
 * bigger than one heightmap. Attach with {@link TerrainStream.attach}; it makes and owns the terrain (`terrain`).
 * The window follows the engine camera: it moves a whole tile when the camera is more than 0.75 of a tile from its
 * centre, so ground at least `(window / 2 - 0.75) * tileSize` from the camera on each axis is always in it (the
 * terrain draws nothing past the window, as past any heightmap, unless `far` adds a coarser ring there).
 */
export class TerrainStream implements EnginePlugin {
  readonly name = 'terrain-stream:' + nextId++;
  /** The terrain drawing the window. The stream owns it: `dispose()` disposes it. */
  readonly terrain: Terrain;
  /** Texels per window side (`window * tileTexels`). */
  readonly columns: number;
  /** CPU copy of the heightmap, `columns` x `columns`, row by row from `origin` (kept in place: the same array always). */
  readonly heights: Float32Array;
  /** CPU copies of the weight textures, RGBA bytes, as `heights`. */
  readonly weights: readonly Uint8Array[];
  /** CPU copy of the normal map with `normals`, RGBA bytes as `heights`; else undefined. */
  readonly normals?: Uint8Array;
  /** CPU copy of the tint with `tint`, RGBA bytes as `heights`; else undefined. */
  readonly tint?: Uint8Array;
  /** CPU copy of the hole mask with `holes`, RGBA bytes as `heights` (R 0 a hole); else undefined. */
  readonly holes?: Uint8Array;
  /** With `far`: the far ring's own window of tiles. */
  readonly far?: TerrainTiles;
  disposed = false;
  readonly #o: TerrainStreamOptions;
  readonly #near: TileWindow;
  readonly #far?: TileWindow;
  readonly #ring?: ReturnType<TerrainStreamFar['bind']>;
  readonly #band?: ReturnType<TerrainStreamCorridor['bind']>;
  readonly #waiters = new Set<Waiter>();
  /** `settle` calls waiting for the next load to finish. */
  readonly #ticks = new Set<() => void>();
  #engine?: Engine;
  #attached = false;

  private constructor(engine: EngineKernel, options: TerrainStreamOptions) {
    const o = options;
    if (!o || typeof o.load !== 'function' || typeof o.colors !== 'function')
      throw new TypeError('Invalid terrain stream; pass load(x, z, signal) and colors(device) functions.');
    const given = o.origin ?? [0, 0],
      band = o.corridor,
      // The tiles on the band's source grid (KB-CONTACT-BANDLATTICE1): between its samples the rings smooth it.
      origin =
        band?.spacing && band.origin && Array.isArray(given)
          ? given.map(
              (v, k) => band.origin![k] + Math.floor((v - band.origin![k]) / band.spacing! + 1e-9) * band.spacing!,
            )
          : given;
    if (
      !(o.tileSize > 0 && Number.isFinite(Math.fround(o.tileSize))) ||
      !integer(o.tileTexels, 2, 1024) ||
      !integer(o.window ?? 4, 2, 16) ||
      (o.window ?? 4) % 2 ||
      !integer(o.weights ?? 0, 0, 4) ||
      (o.weights && o.weights * 4 < (o.layers?.length ?? 0)) ||
      !integer(o.budget ?? 65536, 1, 2 ** 26) ||
      !integer(o.concurrency ?? 4, 1, 64) ||
      !Number.isFinite(Math.fround(o.fill ?? 0)) ||
      !integer(o.retries ?? 2, 0, 16) ||
      !((o.retryDelay ?? 250) >= 0 && Number.isFinite(o.retryDelay ?? 250)) ||
      !((o.settleTimeout ?? 120_000) > 0) ||
      !Array.isArray(origin) ||
      !origin.every((v) => Number.isFinite(v))
    )
      throw new RangeError(
        'Invalid terrain stream options; give tileSize above 0, tileTexels 2..1024, an even window 2..16, weights 0..4 (4 layers each), budget and concurrency (1..64) whole numbers, retries 0..16, a retryDelay of 0 ms or more, a settleTimeout above 0 ms, and a finite fill and origin.',
      );
    if (o.far !== undefined && (typeof o.far?.plan !== 'function' || typeof o.far.bind !== 'function'))
      throw new TypeError('Invalid terrain stream far ring; pass terrainFar(...) from @margoengine/terrain/far.');
    const c = o.corridor;
    if (
      c !== undefined &&
      (typeof c?.bind !== 'function' || typeof c.heightAt !== 'function' || typeof c.contains !== 'function')
    )
      throw new TypeError(
        'Invalid terrain stream corridor; pass corridorBand(...) from @margoengine/terrain/corridor.',
      );
    this.#o = o;
    this.tileOrigin = [origin[0], origin[1]];
    const near = { tileSize: o.tileSize, tileTexels: o.tileTexels, window: o.window ?? 4 },
      far = o.far?.plan(near);
    // With a floating origin the camera is local: the windows are placed around its float64 world position.
    const local = engine.camera.position,
      shift = o.floatingOrigin?.origin,
      at = shift ? [local[0] + shift[0], local[1] + shift[1], local[2] + shift[2]] : local;
    const open = (size: typeof near, load: TerrainStreamLoad, weightArray: boolean, holes = false): TileWindow =>
      new TileWindow(
        {
          ...size,
          lattice: [origin[0], origin[1]],
          load,
          weights: o.weights ?? 0,
          normals: !!o.normals,
          tint: !!o.tint,
          holes,
          weightArray,
          fill: o.fill ?? 0,
          retries: o.retries ?? 2,
          retryDelay: o.retryDelay ?? 250,
          signal: o.signal,
        },
        at[0],
        at[2],
        () => this.terrain.invalidate(),
        () => this.#settle(),
      );
    this.#near = open(near, o.load, false, !!o.holes);
    this.columns = this.#near.columns;
    this.heights = this.#near.heights;
    this.weights = this.#near.weights;
    this.normals = this.#near.normals;
    this.tint = this.#near.tint;
    this.holes = this.#near.holes;
    if (far) this.far = this.#far = open(far, o.far!.load, true);
    const spacing = o.tileSize / o.tileTexels,
      side = (this.columns - 1) * spacing;
    const own = [
        'tileSize',
        'tileTexels',
        'window',
        'load',
        'colors',
        'weights',
        'budget',
        'concurrency',
        'fill',
        'signal',
        'retries',
        'retryDelay',
        'settleTimeout',
        'normals',
        'tint',
        'far',
        'corridor',
      ],
      rest = Object.fromEntries(Object.entries(o).filter(([key]) => !own.includes(key))) as unknown as Omit<
        TerrainOptions,
        'textures' | 'origin' | 'size'
      >;
    // The finest ring samples every height texel: a 0.5 m survey drawn on the terrain's default 1 m cells skipped every
    // other sample, and the clipmap's coarser rings cut convex ground lower still, so a viaduct pier on a steep gorge
    // side stood up to 1.5 m clear of the drawn ground in Last Train draft 01 (KB-TERRAIN-STREAMCELL1). Default
    // `cellSize` is the tile spacing, at most the terrain's own default of 1.
    const cellSize = o.cellSize ?? Math.min(1, spacing);
    // Rings enough to reach the far ring's edge: level L spans (resolution / 2) * cellSize * 2^(L - 1) from the eye,
    // less up to one of its cells of snapping.
    const rings = far && Math.ceil(Math.log2(far.reach / (cellSize * ((o.resolution ?? 64) / 2 - 1)))) + 1;
    // The terrain reads `origin` every frame; the near window moves this array's values.
    this.terrain = new Terrain({
      ...rest,
      cellSize,
      ...(rings && o.levels === undefined ? { levels: Math.min(12, Math.max(6, rings)) } : {}),
      clipmapAnchor: o.clipmapAnchor ?? 'camera',
      origin: this.#near.origin,
      size: [side, side],
      textures: this.#textures,
    });
    // Last: a far ring is taken only by a stream that was made.
    this.#ring = o.far?.bind(this.#near, this.#far!, o);
    this.#band = c?.bind({ heightOffset: o.heightOffset ?? 0, origin: () => this.#near.origin });
  }

  /**
   * Makes a streamed terrain on `engine` (WebGPU) around its camera and starts loading. Returns it; `dispose()`
   * removes it and its terrain.
   * @throws RangeError or TypeError for bad options (the terrain's own included); MargoError `'unsupported'` on WebGL.
   */
  static attach(engine: EngineKernel, options: TerrainStreamOptions): TerrainStream {
    const stream = new TerrainStream(engine, options),
      runtime = engineRuntime(engine);
    runtime.use(stream.terrain);
    runtime.use(stream);
    return stream;
  }

  /** World XZ of tile (0, 0)'s first sample: `options.origin`, on the corridor band's source grid when there is one. */
  readonly tileOrigin: readonly [number, number];
  /** World XZ of the window's first texel (the terrain's `origin`); moves by whole tiles. */
  get origin(): readonly [number, number] {
    return this.#near.origin;
  }
  /** Tile index of the window's minimum corner. */
  get tile(): readonly [number, number] {
    return this.#near.tile;
  }
  /** Rises on every change to the heightmap: an upload or a window move. */
  get version(): number {
    return this.#near.version;
  }
  /** Whether tile (x, z) is in the window and fully uploaded (loaded data, or no data at `fill`). */
  resident(x: number, z: number): boolean {
    return this.#near.resident(x, z);
  }
  /**
   * The world height of the stream's surface at world (x, z): with `far`, the near and far heights as the far ring
   * blends them (`TerrainFar.heightAt`); without, the window's heights, bilinear between texels. These are the heights
   * the clipmap's vertices take; `drawnHeightAt` is the triangles drawn between them. Undefined where nothing is drawn
   * and where the sample reads a tile that is not resident.
   */
  heightAt(x: number, z: number): number | undefined {
    const far = this.#o.far as { heightAt?: (x: number, z: number) => number | undefined } | undefined;
    if (far?.heightAt) return far.heightAt(x, z);
    const spacing = this.#o.tileSize / this.#o.tileTexels,
      n = this.columns,
      u = (x - this.origin[0]) / spacing,
      v = (z - this.origin[1]) / spacing;
    if (!(u >= 0 && v >= 0 && u <= n - 1 && v <= n - 1)) return undefined;
    if (!residentSample(this.#near, this.#o.tileTexels, u, v)) return undefined;
    const i = Math.min(Math.floor(u), n - 2),
      j = Math.min(Math.floor(v), n - 2),
      a = u - i,
      b = v - j,
      h = this.heights,
      k = j * n + i,
      top = h[k] + (h[k + 1] - h[k]) * a,
      bottom = h[k + n] + (h[k + n + 1] - h[k + n]) * a;
    return (top + (bottom - top) * b) * (this.#o.heightScale ?? 100) + (this.#o.heightOffset ?? 0);
  }
  /**
   * The height of the ground the terrain drew last frame at scene (x, z) (world less a floating origin's shift): the
   * plane of the clipmap triangle over the point, at its ring's level of detail and morph (`clipmapHeightAt`), from the
   * vertex heights of `heightAt`; inside a `corridor` band, the band's triangle there (`CorridorBand.heightAt` over the
   * rings). Undefined before the first frame, where no ring draws ground, and where a vertex of
   * the covering cell reads a tile that is not resident. The surface `@margoengine/terrain/contact` checks against.
   */
  drawnHeightAt(x: number, z: number): number | undefined {
    const clipmap = this.terrain.clipmap;
    if (!clipmap) return undefined;
    const s = this.terrain.shift,
      spacing = this.#o.tileSize / this.#o.tileTexels,
      n = this.columns,
      scale = this.#o.heightScale ?? 100,
      offset = (this.#o.heightOffset ?? 0) - s[1];
    const rings = (px: number, pz: number) =>
      clipmapHeightAt(
        px,
        pz,
        clipmap,
        (qx, qz) => {
          const h = this.heightAt(qx + s[0], qz + s[2]);
          return h === undefined ? undefined : h - s[1];
        },
        (qx, qz) =>
          catmullRomHeight(this.heights, n, this.origin, (n - 1) * spacing, qx + s[0], qz + s[2]) * scale + offset,
      );
    // In the band its own triangles are drawn (the rings are cut there); where no ring draws ground, nothing is.
    const h = corridorHeightAt(
      x + s[0],
      z + s[2],
      (wx, wz) => {
        const r = rings(wx - s[0], wz - s[2]);
        return r === undefined ? undefined : r + s[1];
      },
      this.#o.corridor,
    );
    return h === undefined ? undefined : h - s[1];
  }
  /**
   * Whether scene (x, z) lies in a hole the terrain cuts: the hole-mask cell the fragment test reads there (the window's
   * bounds split evenly into its texels, clamped to its edge), cut below `HOLE_CUT`. False without `holes`.
   */
  drawnHoleAt(x: number, z: number): boolean {
    if (!this.holes) return false;
    const s = this.terrain.shift,
      n = this.columns,
      side = (n - 1) * (this.#o.tileSize / this.#o.tileTexels),
      cell = (p: number, o: number) => Math.min(Math.max(Math.floor(((p - o) / side) * n), 0), n - 1),
      i = cell(x + s[0], this.origin[0]),
      j = cell(z + s[2], this.origin[1]);
    return holeByte(this.holes[(j * n + i) * 4]);
  }
  /**
   * Starts every failed tile of the window (and of the far ring) over, and every tile waiting for a retry at once, each
   * with its full `retries` again (after the network comes back, say: `addEventListener('online', () =>
   * stream.retry())`). Returns how many tiles it started over; they load as frames are drawn.
   */
  retry(): number {
    return this.#near.retry() + (this.#far?.retry() ?? 0);
  }
  /**
   * Calls `callback` for every change to the heightmap, for a `TerrainQuery` over `heights`: refresh it over a band's
   * rectangle, or build a new one (`origin` moved) when `shifted`. Returns the remover. The far ring's changes come
   * from `far.onChange`.
   */
  onChange(callback: (change: TerrainStreamChange) => void): () => void {
    return this.#near.onChange(callback);
  }
  /**
   * Resolves once every tile of the current window, and of the far ring, is loaded and uploaded (uploads go in as frames
   * are drawn). Rejects with a tile's load error once its `retries` are spent, `signal`'s or the stream's abort reason,
   * or MargoError `'disposed'`.
   */
  ready(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const abort = () => {
          this.#waiters.delete(waiter);
          reject(signal!.reason);
        },
        waiter: Waiter = {
          resolve: () => (signal?.removeEventListener('abort', abort), resolve()),
          reject: (reason) => (signal?.removeEventListener('abort', abort), reject(reason)),
        };
      signal?.addEventListener('abort', abort, { once: true });
      this.#waiters.add(waiter);
      this.#settle();
    });
  }

  setup(engine: Engine): void {
    if (this.disposed || !engine.gpu)
      throw new MargoError(
        this.disposed ? 'disposed' : 'unsupported',
        'Terrain streaming requires WebGPU and a live stream; attach a new TerrainStream to a WebGPU engine',
      );
    this.#engine = engine;
  }

  /**
   * For an offline frame (a film, a still): follows the camera where it stands now, loads and uploads every tile of
   * the window and of the far ring around it, and finishes every far-ring fade, then resolves; the frame drawn next shows
   * the ground for this camera exactly, whatever the frames before it showed. Without it a render ran ahead of the
   * loads: a tile arrived some frames after the camera reached it and its ground replaced the coarse far ring's in one
   * frame, so a slope or a whole hill appeared mid-shot and the near ground jumped (KB-TERRAIN-STREAMPOP1, Last Train
   * draft 01). While a tile is missing it follows and schedules again on every finished load and at least every
   * 200 ms, so a tile left with no load in flight is started again rather than waited on. Rejects as `ready` does, and
   * fails closed with MargoError `'timeout'` naming every tile it still waits on (its state and its last load error)
   * once `settleTimeout` ms pass without the window filling (default 120000; a settle that missed its wake-up once held a
   * film page before its first frame with nothing logged, Last Train draft 02). Call it after placing the camera,
   * before drawing the frame.
   * @example await stream.settle(); // then draw and capture the frame
   */
  async settle(signal?: AbortSignal): Promise<void> {
    const timeout = this.#o.settleTimeout ?? 120_000,
      limit = new AbortController(),
      timer = setTimeout(() => {
        const waiting = (
          this.#far
            ? ([
                ['near', this.#near],
                ['far', this.#far],
              ] as const)
            : ([['near', this.#near]] as const)
        ).flatMap(([ring, window]) =>
          window
            .pending()
            .map(
              ({ tile, state, error }) =>
                `${ring} tile ${tile.join(',')} ${state}${error ? ` (last load: ${error instanceof Error ? error.message : String(error)})` : ''}`,
            ),
        );
        limit.abort(
          new MargoError(
            'timeout',
            `TerrainStream.settle waited ${timeout} ms for its tiles; still waiting on ${waiting.length ? waiting.join('; ') : 'nothing (no tick came)'}`,
          ),
        );
      }, timeout);
    try {
      return await this.#settleUntil(signal ? AbortSignal.any([signal, limit.signal]) : limit.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  async #settleUntil(signal: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) throw signal.reason;
      if (this.disposed) throw new MargoError('disposed', 'The terrain stream was disposed; attach a new one');
      // Not drawn yet (no textures to upload into): the first frames attach it; wait as `ready` does.
      if (!this.#engine || !this.#attached) return this.ready(signal);
      this.#step(Infinity, Infinity);
      let missing = false;
      for (const window of this.#far ? [this.#near, this.#far] : [this.#near]) {
        const state = window.state();
        if (state.failed) throw state.failed.error;
        missing ||= state.missing;
      }
      if (!missing) return;
      // Wait for the next load to finish, a retry to come due or 200 ms, then follow, schedule and upload again.
      await new Promise<void>((resolve, reject) => {
        const abort = () => (clearTimeout(poll), this.#ticks.delete(tick), reject(signal!.reason)),
          tick = () => (
            clearTimeout(poll), this.#ticks.delete(tick), signal?.removeEventListener('abort', abort), resolve()
          ),
          poll = setTimeout(tick, SETTLE_POLL_MS);
        signal?.addEventListener('abort', abort, { once: true });
        this.#ticks.add(tick);
      });
    }
  }

  /** Follows the camera, loads and uploads; `delta`, the frame's seconds, drives the far ring's fades. */
  onPreUpdate(delta = 0): void {
    this.#step(delta, this.#o.budget ?? 65536);
  }

  #step(delta: number, budget: number): void {
    if (this.disposed || !this.#engine || !this.#attached) return;
    const p = this.#engine.camera.position,
      shift = this.#o.floatingOrigin ? this.terrain.shift : NO_SHIFT,
      x = p[0] + shift[0],
      z = p[2] + shift[2],
      near = this.#near,
      far = this.#far,
      at = near.follow(x, z),
      farAt = far?.follow(x, z),
      limit = this.#o.concurrency ?? 4;
    // The far ring first: its tiles cover the most ground.
    far?.schedule(farAt![0], farAt![1], limit - far.loading - near.loading);
    near.schedule(at[0], at[1], limit - near.loading - (far?.loading ?? 0));
    near.upload(at[0], at[1], budget - (far?.upload(farAt![0], farAt![1], budget) ?? 0));
    if (this.#ring?.update(delta, x, z)) this.terrain.invalidate();
  }

  /** Settles `ready` waiters: rejected by a failed window tile or an aborted stream, resolved when all are resident. */
  #settle(): void {
    const ticks = [...this.#ticks];
    this.#ticks.clear();
    for (const tick of ticks) tick();
    if (!this.#waiters.size) return;
    let reason: unknown,
      failed = false,
      missing = false;
    if (this.#o.signal?.aborted) (failed = true), (reason = this.#o.signal.reason);
    if (this.disposed)
      (failed = true), (reason = new MargoError('disposed', 'The terrain stream was disposed; attach a new one'));
    for (const window of this.#far ? [this.#near, this.#far] : [this.#near]) {
      const state = window.state();
      if (state.failed && !failed) (failed = true), (reason = state.failed.error);
      missing ||= state.missing;
    }
    if (!failed && missing) return;
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const waiter of waiters) failed ? waiter.reject(reason) : waiter.resolve();
  }

  /** The terrain's texture factory: the window from the CPU copies, at attachment and after device restoration. */
  #textures = (device: GPUDevice): TerrainTextures => {
    this.#near.create(device);
    this.#far?.destroyTextures();
    this.#far?.create(device);
    this.#attached = true;
    const t = this.#near.textures,
      w = t.weights,
      source = bothSources(this.#band?.source(device), this.#ring?.source(device));
    return {
      heightmap: t.height,
      layers: this.#o.colors(device),
      ...(w.length ? { weights: w.length === 1 ? [w[0], w[0]] : w } : {}),
      ...(t.normals ? { normalmap: t.normals } : {}),
      ...(t.tint ? { tint: t.tint } : {}),
      ...(t.holes ? { holes: t.holes } : {}),
      ...(source ? { source } : {}),
    };
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.#settle();
    this.#engine?.sceneOf(this)?.removePlugin(this.name);
    this.terrain.dispose();
    this.#ring?.dispose();
    this.#band?.dispose();
    this.#far?.destroyTextures();
    this.#near.dispose();
    this.#far?.dispose();
    this.#engine = undefined;
    this.#attached = false;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
