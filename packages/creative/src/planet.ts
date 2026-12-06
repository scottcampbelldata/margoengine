/// <reference lib="esnext.disposable" preserve="true" />
import type { EngineKernel, Vec3, VectorRef } from '@margoengine/core';
import type { Engine, EnginePlugin, FrameGraph, Mesh, PassContext } from '@margoengine/core/extension';
import { readResponse } from '../../shared/loading.js';
import { sceneSamples } from '../../shared/quality.js';
import { finiteVector } from '@margoengine/math/validate';
import { PlanetPass, type PlanetImage, type PlanetImages, type PlanetPassConfig } from './planet-pass.js';
import { MargoError } from '@margoengine/math/errors';

async function decodePlanetMap(bytes: Uint8Array, signal: AbortSignal, maxPixels: number): Promise<PlanetImage> {
  const { decodeImage } = await import('@margoengine/decoders/image');
  return decodeImage(bytes, { signal, maxPixels });
}

/**
 * `Planet.attach` / `Planet.create` settings. Maps are equirectangular URLs (north at the top), at most 32 MiB each
 * and 256 MiB decoded in total. Invalid values reject with TypeError or RangeError.
 */
export interface PlanetOptions {
  /** sRGB surface colour map (required). */
  dayMap: string | URL;
  /** sRGB city lights, boosted 3x and faded in across twilight. Omitted: none. */
  nightMap?: string | URL;
  /** Linear map: red = ocean specular strength, green = roughness. */
  specularRoughnessMap?: string | URL;
  /** Linear tangent-space RGB normal map; changes shading, not geometry. */
  normalMap?: string | URL;
  /** Linear grayscale cloud coverage. */
  clouds?: string | URL;
  /** Sphere radius in world units, > 0; clouds and glow sit at 1.01x. Default 1. */
  radius?: number;
  /** Axial tilt in degrees. Default: 23.4. Rotation accessors use radians. */
  tilt?: number;
  /** World direction towards the sun (nonzero, normalised); also `setSunDirection`. Default [-1, 0.2, 0.5]. */
  sunDirection?: Vec3;
  /** Moonlight on the night side's clouds and ground; also `setMoonlight`. Defaults in {@link PlanetMoonlight}. */
  moonlight?: PlanetMoonlight;
  /** Rim glow: linear RGB `color` (default [0.3, 0.6, 1]) and `intensity` >= 0 (default 1.2). */
  atmosphere?: { color?: Vec3; intensity?: number };
  /** Cancels loading and attachment. */
  signal?: AbortSignal;
  /** Fetch for the maps, for example an AssetCache's or a LoadingManager's `fetch`. Default `globalThis.fetch`. */
  fetch?: typeof fetch;
}

/**
 * Moonlight: a second directional light for the night hemisphere's cloud tops and ground, which the sun leaves black.
 * The full Moon gives about 0.31 lux above the air (Krisciunas and Schaefer 1991) against the Sun's 127,000, 2.5e-6 of
 * it, so a picture that keeps the day side exposed shows the night side only as a long exposure does: the city lights
 * already carry a 3x boost for that, and the moon's default `intensity` puts the moonlit clouds at the level orbital
 * night photographs record them, dim and blue beside the lights.
 */
export interface PlanetMoonlight {
  /** World direction towards the moon (nonzero), or null to follow the sun as a full moon opposite it. Default null. */
  direction?: Vec3 | null;
  /** Linear RGB, each >= 0. Default {@link PLANET_MOONLIGHT_COLOR}. */
  color?: Vec3;
  /** Irradiance relative to the sun's, >= 0; 0 turns the moon off. Default {@link PLANET_MOONLIGHT_INTENSITY}. */
  intensity?: number;
}
/**
 * Default moonlight colour: `moonlightColor(0.313)` of `@margoengine/sky/moonlight`, the full Moon's 4,943 K shifted
 * toward the night's blue as the eye sees it at that level (Jensen et al., "Night Rendering", 2000), largest channel 1.
 */
export const PLANET_MOONLIGHT_COLOR: Vec3 = [0.6207, 0.7672, 1];
/** Default moonlight intensity relative to the sun (see {@link PlanetMoonlight}). */
export const PLANET_MOONLIGHT_INTENSITY = 0.15;

type MapOptions = Pick<
  PlanetOptions,
  'dayMap' | 'nightMap' | 'specularRoughnessMap' | 'normalMap' | 'clouds' | 'signal' | 'fetch'
>;
function mapSources(options: MapOptions): Array<[keyof PlanetImages, string]> {
  if (!options || typeof options !== 'object') throw new TypeError('Expected planet map options');
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    throw new TypeError('Expected AbortSignal');
  if (options.fetch !== undefined && typeof options.fetch !== 'function')
    throw new TypeError('Planet fetch is not a function; pass a fetch-compatible function or leave it out');
  const sources: Array<[keyof PlanetImages, string]> = [];
  for (const [name, source] of [
    ['day', options.dayMap],
    ['night', options.nightMap],
    ['specular', options.specularRoughnessMap],
    ['normal', options.normalMap],
    ['clouds', options.clouds],
  ] as const) {
    if (source === undefined && name !== 'day') continue;
    if (!((typeof source === 'string' && source.trim()) || source instanceof URL))
      throw new TypeError(`Expected ${name} map URL`);
    sources.push([name, String(source)]);
  }
  return sources;
}

/** One WebGPU planet plugin per engine; created and attached asynchronously. */
export class Planet implements EnginePlugin {
  readonly name = 'planet';
  readonly clouds: { offsetU: number };
  private readonly controller = new AbortController();
  private readonly images: PlanetImages = { day: undefined! };
  private readonly sources: Array<[keyof PlanetImages, string]> = [];
  private readonly sun = new Float32Array(3);
  // Moon direction (unit), intensity and colour as the shaders read them; `followSun` keeps it opposite the sun.
  private readonly moon = new Float32Array(7);
  private followSun = true;
  private readonly config: PlanetPassConfig;
  private readonly tilt: number;
  private engine?: Engine;
  private parent?: Mesh;
  private spin?: Mesh;
  private pass?: PlanetPass;
  private disposed = false;
  private offset = 0;
  private upgrading?: AbortController;
  private readonly fetcher: typeof fetch;

  private constructor(options: PlanetOptions) {
    if (!options || typeof options !== 'object') throw new TypeError('Expected planet options');
    const radius = options.radius ?? 1,
      tilt = options.tilt ?? 23.4;
    const intensity = options.atmosphere?.intensity ?? 1.2;
    const color = options.atmosphere?.color ?? [0.3, 0.6, 1];
    for (const value of [radius * 1.01, tilt, intensity]) {
      if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)))
        throw new RangeError('Planet parameters must be finite Float32 numbers');
    }
    if (typeof radius !== 'number' || Math.fround(radius) <= 0 || intensity < 0)
      throw new RangeError('Planet radius must be positive and atmosphere intensity non-negative');
    if (options.atmosphere !== undefined && (!options.atmosphere || typeof options.atmosphere !== 'object'))
      throw new TypeError('Expected atmosphere options');
    finiteVector(color, 3, 'Atmosphere color');
    if (color.some((value) => value < 0)) throw new RangeError('Atmosphere color must be non-negative');
    this.config = {
      radius,
      atmosphereColor: [color[0], color[1], color[2]],
      atmosphereIntensity: intensity,
      nightIntensity: 3,
    };
    this.tilt = (tilt * Math.PI) / 180;
    this.moon.set([0, 1, 0, PLANET_MOONLIGHT_INTENSITY, ...PLANET_MOONLIGHT_COLOR]);
    this.setSunDirection(options.sunDirection ?? [-1, 0.2, 0.5]);
    if (options.moonlight !== undefined) this.setMoonlight(options.moonlight);
    this.sources.push(...mapSources(options));
    this.fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    const planet = this;
    this.clouds = {
      get offsetU() {
        planet.check();
        return planet.offset;
      },
      set offsetU(value: number) {
        planet.check();
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError('Cloud offset must be finite');
        planet.offset = ((value % 1) + 1) % 1;
      },
    };
  }

  /** Adds a planet to `engine` and resolves once its maps are loaded (same as `create`). */
  static attach(engine: EngineKernel, options: PlanetOptions): Promise<Planet> {
    return Planet.create(engine, options);
  }
  static async create(engine: EngineKernel, options: PlanetOptions): Promise<Planet> {
    const planet = new Planet(options);
    const signal = options.signal
      ? AbortSignal.any([options.signal, planet.controller.signal])
      : planet.controller.signal;
    try {
      signal.throwIfAborted();
      engine.use(planet);
      await planet.load(signal);
      return planet;
    } catch (error) {
      planet.dispose();
      throw error;
    }
  }

  get rotation(): VectorRef {
    this.check();
    if (!this.spin) throw new MargoError('state', 'Planet is not attached; await Planet.attach(engine) first');
    return this.spin.rotation;
  }

  /** Replace the complete map set after loading/validation; the current planet stays visible on failure. `fetch` defaults to the planet's. */
  async updateMaps(options: MapOptions): Promise<void> {
    this.check();
    if (!this.pass || !this.engine)
      throw new MargoError('state', 'Planet is not ready; await Planet.attach(engine) first');
    if (this.upgrading)
      throw new MargoError('state', 'Planet map update is already pending; await the running update first');
    const sources = mapSources(options),
      controller = new AbortController();
    this.upgrading = controller;
    const signal = AbortSignal.any([
      this.controller.signal,
      controller.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const next: PlanetImages = { day: undefined! },
      previousImages = new Set<PlanetImage>(Object.values(this.images));
    let pass: PlanetPass | undefined,
      committed = false;
    try {
      await this.readMaps(sources, next, signal, controller, this.images, options.fetch);
      for (;;) {
        signal.throwIfAborted();
        this.check();
        const device: GPUDevice = this.engine.gpu!;
        device.pushErrorScope('validation');
        try {
          pass = this.createPass(next, device);
        } catch (error) {
          await device.popErrorScope().catch(() => null);
          signal.throwIfAborted();
          this.check();
          if (this.engine?.gpu !== device) continue;
          throw error;
        }
        const compiled = pass.prepare().then(
          () => null,
          (failure: unknown) => failure,
        );
        let error: GPUError | null = null,
          compileError: unknown = null;
        try {
          error = await device.popErrorScope();
          compileError = await compiled;
        } catch (failure) {
          signal.throwIfAborted();
          this.check();
          if (this.engine?.gpu === device) throw failure;
        }
        signal.throwIfAborted();
        this.check();
        if (this.engine.gpu !== device) {
          pass.dispose();
          pass = undefined;
          continue;
        }
        if (error)
          throw new MargoError(
            'failed',
            `Planet GPU initialization failed: ${error.message}; check the maps against the device limits and attach again`,
          );
        if (compileError) throw compileError;
        const previousPass = this.pass;
        for (const name of Object.keys(this.images) as Array<keyof PlanetImages>) delete this.images[name];
        Object.assign(this.images, next);
        this.sources.length = 0;
        this.sources.push(...sources);
        this.pass = pass;
        committed = true;
        previousPass?.dispose();
        const retained = new Set(Object.values(next));
        for (const image of previousImages) if (!retained.has(image) && 'close' in image) image.close();
        return;
      }
    } finally {
      if (!committed) {
        pass?.dispose();
        for (const image of new Set(Object.values(next)))
          if (image && !previousImages.has(image) && 'close' in image) image.close();
      }
      this.upgrading = undefined;
    }
  }

  setSunDirection(direction: Vec3): void {
    this.check();
    finiteVector(direction, 3, 'Sun direction');
    const length = Math.hypot(direction[0], direction[1], direction[2]);
    if (!length) throw new RangeError('Sun direction must be nonzero');
    for (let axis = 0; axis < 3; axis++) this.sun[axis] = direction[axis] / length;
    if (this.followSun) for (let axis = 0; axis < 3; axis++) this.moon[axis] = -this.sun[axis];
  }

  /** Changes the moonlight; omitted fields keep their values. Validates everything before changing anything. */
  setMoonlight(moonlight: PlanetMoonlight): void {
    this.check();
    if (!moonlight || typeof moonlight !== 'object') throw new TypeError('Expected moonlight options');
    const { direction, color, intensity } = moonlight;
    let length = 0;
    if (direction !== undefined && direction !== null) {
      finiteVector(direction, 3, 'Moon direction');
      length = Math.hypot(direction[0], direction[1], direction[2]);
      if (!length) throw new RangeError('Moon direction must be nonzero');
    }
    if (color !== undefined) {
      finiteVector(color, 3, 'Moonlight color');
      if (color.some((value) => value < 0)) throw new RangeError('Moonlight color must be non-negative');
    }
    if (
      intensity !== undefined &&
      !(typeof intensity === 'number' && intensity >= 0 && Number.isFinite(Math.fround(intensity)))
    )
      throw new RangeError('Moonlight intensity must be a finite number >= 0');
    if (direction === null) this.followSun = true;
    else if (direction !== undefined) this.followSun = false;
    for (let axis = 0; axis < 3; axis++)
      if (direction) this.moon[axis] = direction[axis] / length;
      else if (this.followSun) this.moon[axis] = -this.sun[axis];
    if (intensity !== undefined) this.moon[3] = intensity;
    if (color !== undefined) this.moon.set(color, 4);
  }

  private check(): void {
    if (this.disposed) throw new MargoError('disposed', 'Planet is disposed; create a new Planet');
  }

  setup(engine: Engine): void {
    this.check();
    if (this.engine) throw new MargoError('attached', 'Planet is already attached; create a new Planet');
    if (!engine.gpu)
      throw new MargoError(
        'unsupported',
        'Planet requires WebGPU; use a WebGPU engine; see https://margoengine.com/errors#webgpu',
      );
    this.engine = engine;
    this.parent = engine.createMesh();
    this.parent.rotation.z = this.tilt;
    this.spin = engine.createMesh(this.parent);
  }

  registerPasses(graph: FrameGraph): void {
    graph.add({ name: 'planet:surface', order: 3, execute: this.surface });
    graph.add({ name: 'planet:shell', order: 4, execute: this.shell });
  }

  private async load(signal: AbortSignal): Promise<void> {
    await this.readMaps(this.sources, this.images, signal, this.controller);
    signal.throwIfAborted();
    this.check();
    const device = this.engine!.gpu!;
    device.pushErrorScope('validation');
    let pass: PlanetPass;
    try {
      pass = this.createPass();
    } catch (error) {
      await device.popErrorScope().catch(() => null);
      throw error;
    }
    // Both pipelines compile in parallel with the async API while the scope's other work is checked.
    const compiled = pass.prepare().then(
      () => null,
      (failure: unknown) => failure,
    );
    try {
      const error = await device.popErrorScope(),
        compileError = await compiled;
      signal.throwIfAborted();
      this.check();
      if (error)
        throw new MargoError(
          'failed',
          `Planet GPU initialization failed: ${error.message}; check the maps against the device limits and attach again`,
        );
      if (compileError && this.engine!.gpu === device) throw compileError;
      if (this.engine!.gpu === device) this.pass = pass;
      else if (!this.pass) this.pass = this.createPass();
    } finally {
      if (this.pass !== pass) pass.dispose();
    }
  }

  private async readMaps(
    sources: Array<[keyof PlanetImages, string]>,
    images: PlanetImages,
    signal: AbortSignal,
    controller: AbortController,
    retained?: PlanetImages,
    get: typeof fetch = this.fetcher,
  ): Promise<void> {
    const decoded = new Set<PlanetImage>(Object.values(retained ?? {}).filter(Boolean));
    let decodedBytes = [...decoded].reduce((bytes, image) => bytes + image.width * image.height * 4, 0);
    const loading = sources.map(async ([name, url]) => {
      signal.throwIfAborted();
      const response = await get(url, { signal });
      const bytes = await readResponse(response, { maxBytes: 32 * 1024 * 1024, signal, label: `Planet ${name} map` });
      signal.throwIfAborted();
      this.check();
      const limit = this.engine!.gpu!.limits.maxTextureDimension2D;
      const image =
        typeof createImageBitmap === 'function'
          ? await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
          : await decodePlanetMap(bytes, signal, Math.min(limit ** 2, (256 * 1024 * 1024) / 4));
      try {
        signal.throwIfAborted();
        this.check();
        if (!decoded.has(image)) decodedBytes += image.width * image.height * 4;
        if (
          !Number.isSafeInteger(image.width) ||
          !Number.isSafeInteger(image.height) ||
          image.width < 1 ||
          image.height < 1 ||
          image.width > limit ||
          image.height > limit ||
          decodedBytes > 256 * 1024 * 1024
        )
          throw new RangeError('Planet maps exceed GPU dimensions or the 256 MiB decoded budget; use smaller maps');
        decoded.add(image);
        images[name] = image;
      } catch (error) {
        if (!decoded.has(image) && 'close' in image) image.close();
        throw error;
      }
    });
    try {
      await Promise.all(loading);
    } catch (error) {
      controller.abort(error);
      await Promise.allSettled(loading);
      throw error;
    }
    signal.throwIfAborted();
    this.check();
  }

  private createPass(images = this.images, device = this.engine!.gpu!): PlanetPass {
    return new PlanetPass(
      device,
      images,
      navigator.gpu.getPreferredCanvasFormat(),
      device.features.has('depth32float-stencil8') ? 'depth32float-stencil8' : 'depth32float',
      this.config,
      sceneSamples(this.engine),
    );
  }

  private readonly surface = (context: PassContext): void => {
    if (!this.pass || context.backend !== 'webgpu') return;
    this.pass.updateFrame(
      context.camera.matrix,
      this.spin!.matrix,
      context.camera.position,
      this.sun,
      this.offset,
      this.moon,
    );
    this.pass.record(context, false);
  };

  private readonly shell = (context: PassContext): void => {
    if (this.pass && context.backend === 'webgpu') this.pass.record(context, true);
  };

  onDeviceRestored(engine: Engine): void {
    this.check();
    if (engine !== this.engine)
      throw new MargoError('attached', 'Planet belongs to another engine; use objects created by the same engine');
    this.pass?.dispose();
    this.pass = undefined;
    if (this.sources.every(([name]) => !!this.images[name])) this.pass = this.createPass();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort(new DOMException('Planet disposed', 'AbortError'));
    const engine = this.engine;
    // The scene this planet was attached to, not whichever scene is active now.
    engine?.sceneOf(this)?.removePlugin(this.name);
    this.pass?.dispose();
    this.pass = undefined;
    for (const image of new Set(Object.values(this.images))) if (image && 'close' in image) image.close();
    for (const name of Object.keys(this.images) as Array<keyof PlanetImages>) delete this.images[name];
    this.spin?.dispose();
    this.parent?.dispose();
    this.spin = this.parent = undefined;
    this.engine = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
