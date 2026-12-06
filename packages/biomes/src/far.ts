/// <reference lib="esnext.disposable" preserve="true" />
// The far forest (biome look plan 3, B3): beyond the stored objects' radius a tree is a few pixels, so one
// camera-following Scatter per tree kind draws a 14-triangle stand-in over the world's canopy cover. Stand-ins are hashed,
// not placed, and hand over to the stored trees in a band of one tile, where a tree is about 5 pixels. Loaded only
// when `far` is on. They cast no shadow: shadow maps do not reach them.
import type { EngineKernel } from '@margoengine/core';
import type * as CoreModule from '@margoengine/core';
import type * as ScatterModule from '@margoengine/scatter';
import type * as ContactCheckModule from '@margoengine/scatter/contact-check';
import type { Scatter } from '@margoengine/scatter';
import { rangeError } from '../../shared/errors.js';
import { CANOPY_KINDS, type CanopyCover, canopyCover, COVER_STEP } from './cover.js';
import type { BiomeWorld } from './world.js';
import type { PlacementGraph } from './graph.js';
import { captureScene } from '../../shared/scene-scope.js';

/** Default stand-ins a far forest draws: `BiomeObjects` `far.count`. */
export const FAR_COUNT = 300000;

/** Crown colours in linear RGB, averaged over the lit needles and the dark interior of the crown. */
const COLORS = [
  [0.055, 0.115, 0.035],
  [0.035, 0.082, 0.038],
  [0.053, 0.123, 0.041],
] as const;

/** Cover cells a side at most: a 65 km world's raster stays 16 MB, a 4 km world's is one cell every 16 m. */
const MOST_CELLS = 1024;

/** Metres between cover corners for a world: 16, or the multiple of it that keeps the raster within reason. */
export function farStep(world: BiomeWorld): number {
  const side = Math.max(world.bounds[2] - world.bounds[0], world.bounds[3] - world.bounds[1]);
  let step = COVER_STEP;
  while (side > step * MOST_CELLS) step *= 2;
  return step;
}

type Far = { scatter?: Scatter; texture?: GPUTexture; device?: GPUDevice; kind: number };
type Modules = {
  readonly scatter: typeof ScatterModule;
  readonly core: typeof CoreModule;
  /** Given, every stand-in scatter is bound for the per-frame contact check (`BiomeObjectsOptions.bindContacts`). */
  readonly contacts?: typeof ContactCheckModule;
};

/** The stand-ins of one view: one `Scatter` per tree kind the world has. */
export class FarForest implements Disposable {
  readonly #engine: EngineKernel;
  readonly #world: BiomeWorld;
  readonly #graph?: PlacementGraph;
  readonly #off: () => void;
  readonly #parts: Far[] = [];
  // The newest cover raster: a restored device's textures are made from it.
  #latest?: CanopyCover;
  #stale = false;
  #running = false;
  #disposed = false;

  private constructor(engine: EngineKernel, world: BiomeWorld, graph?: PlacementGraph) {
    this.#engine = engine;
    this.#world = world;
    this.#graph = graph;
    // A paint or edit changes the forest: the raster is made again, one at a time, off this thread with workers.
    this.#off = world.onChange(() => {
      this.#stale = true;
      void this.#refresh();
    });
  }

  /**
   * Starts a far forest over `bounds`, drawn from `inner` metres of the camera out to `radius`.
   * @throws RangeError when `radius` does not reach past `inner`, or for a `count` that is not 1 to 1,000,000.
   */
  static async attach(
    engine: EngineKernel,
    modules: Modules,
    options: {
      readonly world: BiomeWorld;
      readonly heightmap: () => GPUTexture | undefined;
      readonly bounds: readonly [number, number, number, number];
      readonly inner: number;
      readonly fade: number;
      readonly radius: number;
      readonly count?: number;
      /** Applies the same species density rules as the placed trees. */
      readonly graph?: PlacementGraph;
    },
  ): Promise<FarForest> {
    const { world, heightmap, bounds, inner, fade, radius, count = FAR_COUNT } = options;
    if (!(radius > inner))
      throw rangeError("BiomeObjects far radius must reach past the stored objects' radius", 'biomes');
    if (!(count >= 1 && count <= 1000000))
      throw rangeError('BiomeObjects far count must be from 1 to 1,000,000', 'biomes');
    // The scene attached from: the stand-ins register there, whichever scene is active once the cover is made.
    const held = captureScene(engine);
    const standin = await import('@margoengine/procedural/standin'),
      far = new FarForest(engine, world, options.graph),
      cover = await far.#cover();
    if (far.#disposed) return far;
    far.#latest = cover;
    // Instances are shared out by how much of the world each kind holds; each kind's map is scaled to its own fullest.
    let all = 0;
    const totals = cover.kinds.map((map) => {
      let sum = 0;
      for (const v of map) sum += v;
      all += sum;
      return sum;
    });
    held.run(() =>
      cover.kinds.forEach((_, kind) => {
        if (!totals[kind]) return;
        const shape = standin.generateTreeStandIn(CANOPY_KINDS[kind]),
          part: Far = { kind };
        part.scatter = modules.scatter.Scatter.attach(
          engine,
          new modules.core.Geometry(shape.positions, shape.normals, shape.indices),
          {
            count: Math.max(1, Math.round((count * totals[kind]) / all)), // float division: all is above 0 here
            area: [2 * radius, 2 * radius],
            follow: true,
            bounds,
            heightmap,
            densityMap: () => far.#texture(part),
            lod: [radius * 0.5, radius * 0.75, radius],
            lodFade: 0,
            edgeShrink: radius * 0.1,
            inner,
            innerFade: fade,
            scale: [0.8, 1.8],
            maxSlope: 55,
            sink: 0.18,
            material: new modules.core.PbrMaterial({ color: COLORS[kind], roughness: 0.98 }),
            variation: { hue: 0.025, value: 0.09 },
          },
        );
        modules.contacts?.bindScatterContacts(engine, part.scatter);
        far.#parts.push(part);
      }),
    );
    return far;
  }

  /** The cover raster, on a worker when the world has them. */
  #cover(): Promise<CanopyCover> | CanopyCover {
    const step = farStep(this.#world),
      workers = this.#world.workers;
    return workers
      ? workers.run<CanopyCover>({ op: 'cover', step, graph: this.#graph })
      : canopyCover(this.#world, step, this.#graph);
  }

  /**
   * A kind's cover texture on the device drawing now, made from the newest raster on first use and again on a restored
   * device: WebGPU objects are valid only with the device that made them, and a lost device's are unusable (W3C WebGPU,
   * sections 3.2.1 and 3.5.2), so the scatter must never bind the old one (KB-OWN-BIOMES3).
   */
  #texture(part: Far): GPUTexture | undefined {
    const device = (this.#engine as unknown as { gpu?: GPUDevice }).gpu,
      cover = this.#latest;
    if (!device || !cover) return undefined;
    if (part.texture && part.device === device) return part.texture;
    part.texture?.destroy();
    part.texture = device.createTexture({ size: [cover.width, cover.depth], format: 'r8unorm', usage: 4 | 2 }); // TEXTURE_BINDING | COPY_DST
    part.device = device;
    this.#upload(part, cover);
    return part.texture;
  }

  #upload(part: Far, cover: CanopyCover): void {
    const { texture, device } = part;
    if (!texture || !device) return;
    device.queue.writeTexture(
      { texture },
      cover.kinds[part.kind] as Uint8Array<ArrayBuffer>,
      { bytesPerRow: cover.width },
      [cover.width, cover.depth],
    );
  }

  async #refresh(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    while (this.#stale && !this.#disposed) {
      this.#stale = false;
      const cover = await this.#cover();
      if (this.#disposed) break;
      this.#latest = cover;
      // A texture of a device no longer drawing is made again from this raster when next read.
      const device = (this.#engine as unknown as { gpu?: GPUDevice }).gpu;
      for (const p of this.#parts) if (p.device === device) this.#upload(p, cover);
    }
    this.#running = false;
  }

  /** The stand-ins' scatters, one per kind (a capture effect draws them: `BiomeObjects.setCapture`). */
  get scatters(): readonly Scatter[] {
    return this.#parts.flatMap((p) => (p.scatter ? [p.scatter] : []));
  }

  /** Stand-ins drawn at most (the sum of the kinds' counts). */
  get count(): number {
    return this.#parts.reduce((n, p) => n + p.scatter!.count, 0);
  }

  /** Frees every scatter and texture. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#off();
    for (const p of this.#parts) {
      p.scatter?.dispose();
      p.texture?.destroy();
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
