/// <reference lib="esnext.disposable" preserve="true" />
// Imposter ring for scatter: the far LOD ring drawn as octahedral imposters (Praun and Hoppe 2003; Cigolle et al. 2014,
// JCGT 3(2)) baked by @margoengine/lod's Imposter, in place of its mesh. The distribute pass is the plain Scatter's: the
// far ring keeps its instances, its order and its draw count. After the colour pass, one indirect draw puts a
// camera-facing quad on each far instance, with lod's own imposter shader reading the scatter instance (root, scale,
// yaw and ground tilt) in place of a matrix. The instance count comes from the far ring's draw command, copied on the
// GPU, so nothing is read back. The middle-to-far fade band keeps its complementary Bayer masks.
// `ImposterTiles` does the same for stored instances (`@margoengine/scatter/tiles`): the imposter is the whole object,
// so one mesh of a sharing group draws it and no mesh of the group draws its far ring in colour.
import type { EngineKernel, Geometry } from '@margoengine/core';
import { engineRuntime, type PassContext } from '@margoengine/core/extension';
import { Imposter } from '@margoengine/lod';
import { Scatter, type ScatterOptions } from '@margoengine/scatter';
import { ScatterTiles, type ScatterTilesOptions } from '@margoengine/scatter/tiles';
import { typeError } from '../../shared/errors.js';
import { ImposterRing } from './imposter-ring.js';
export { imposterLitCode, imposterRingCode, type ImposterLitOptions } from './imposter-ring.js';

type Context = Extract<PassContext, { backend: 'webgpu' }>;

function checked(imposter: unknown, name: string): Imposter {
  if (!(imposter instanceof Imposter))
    throw typeError(`${name} takes an Imposter; bake one with Imposter.bake(engine, farMesh)`, 'scatter');
  return imposter;
}

/** {@link ScatterOptions} plus the imposter that draws the far ring. */
export interface ImposterScatterOptions extends ScatterOptions {
  /** The far mesh baked once with `Imposter.bake(engine, farMesh)` from `@margoengine/lod`. */
  imposter: Imposter;
}

/**
 * A {@link Scatter} whose far LOD ring draws as octahedral imposters instead of its mesh: bake the far mesh once with
 * `Imposter.bake(engine, mesh)` from `@margoengine/lod` and pass it as `imposter`. The near and middle rings, the distribute pass,
 * the fade band and the shadow passes (the far ring casts with its mesh) are the plain Scatter's.
 * `ImposterScatter.attach(engine, geometry, { ...options, imposter })`.
 * @throws TypeError when `imposter` is not a lod Imposter.
 */
export class ImposterScatter extends Scatter {
  readonly imposter: Imposter;
  readonly #ring: ImposterRing;

  constructor(geometry: Geometry | readonly [Geometry, Geometry, Geometry], options: ImposterScatterOptions) {
    super(geometry, options);
    this.imposter = checked(options?.imposter, 'ImposterScatter');
    this.#ring = new ImposterRing(this.imposter);
  }

  static override attach(
    engine: EngineKernel,
    geometry: Geometry | readonly [Geometry, Geometry, Geometry],
    options: ImposterScatterOptions,
  ): ImposterScatter {
    const effect = new ImposterScatter(geometry, options);
    engineRuntime(engine).use(effect);
    return effect;
  }

  /** The far ring draws its mesh again while the imposter cannot draw (disposed, or no device yet). */
  protected override drawsRing(ring: number): boolean {
    return ring !== 2 || !this.imposter.ready();
  }

  protected override drawn(c: Context): void {
    super.drawn(c);
    this.#ring.draw(
      c,
      this.engine!,
      this.instances[2],
      this.commands!,
      this.values[72],
      !!this.options.material,
      this.imposterLeaf,
    );
  }

  protected override release(): void {
    super.release();
    this.#ring.release();
  }
}

/** {@link ScatterTilesOptions} plus the imposter that draws the objects' far ring. */
export interface ImposterTilesOptions extends ScatterTilesOptions {
  /**
   * The whole object (every mesh of its sharing group, such as a tree's trunk and canopy) baked once with
   * `Imposter.bake` from `@margoengine/lod`.
   */
  imposter: Imposter;
}

/**
 * A {@link ScatterTiles} whose objects' far LOD ring draws as octahedral imposters. The imposter is the whole object, so
 * give it to one mesh of a sharing group (usually the first, which the others `share`): while it can draw, no mesh of
 * the group draws its far ring in the colour pass, and the shadow passes keep every mesh's far ring. Once the imposter
 * is disposed the far ring meshes draw again.
 * `ImposterTiles.attach(engine, trunk, { ...options, imposter })`, then `ScatterTiles.attach(engine, canopy, { ...options, share })`.
 * @throws TypeError when `imposter` is not a lod Imposter.
 */
export class ImposterTiles extends ScatterTiles {
  readonly imposter: Imposter;
  readonly #ring: ImposterRing;

  constructor(geometry: Geometry | readonly [Geometry, Geometry, Geometry], options: ImposterTilesOptions) {
    super(geometry, options);
    this.imposter = checked(options?.imposter, 'ImposterTiles');
    this.#ring = new ImposterRing(this.imposter);
  }

  static override attach(
    engine: EngineKernel,
    geometry: Geometry | readonly [Geometry, Geometry, Geometry],
    options: ImposterTilesOptions,
  ): ImposterTiles {
    const effect = new ImposterTiles(geometry, options);
    engineRuntime(engine).use(effect);
    return effect;
  }

  /** While the imposter can draw, it is this group's far ring. */
  protected override drawsFar(): boolean {
    return this.imposter.ready();
  }

  protected override drawn(c: Context): void {
    super.drawn(c);
    this.#ring.draw(
      c,
      this.engine!,
      this.instances[2],
      this.commands!,
      this.values[72],
      !!this.options.material,
      // A tree's leaves are usually a sharing mesh, not the one that draws its imposter.
      this.groupLeafLight(),
    );
  }

  protected override release(): void {
    super.release();
    this.#ring.release();
  }
}
