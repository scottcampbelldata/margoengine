/// <reference lib="esnext.disposable" preserve="true" />
// Furrowed fields on a clipmap `Terrain` (entry `@margoengine/terrain/furrows`): each field's ploughed furrows or drilled
// rows as stripes of its own direction and spacing, laid over the terrain's colour by a lighting effect, so a field seen
// from a drone reads as worked ground and not as one flat patch of colour (the terrain's own fine detail fades out by
// 60 m). The fields are rasterised once into a small texture over their extent: per texel the furrows' direction, their
// contrast and their spacing. A furrow's profile is a raised cosine across it: the turned slice lit on its crest and the
// trench dark (a model choice); the lands the field was ploughed in show as broader bands at half that contrast (LANDS).
// Stripes narrower than about four screen pixels fade out (fully below one and a half), measured across them on the
// ground a pixel covers: a pixel's footprint on the ground stretches along the view by one over the sine of the angle
// it meets the ground at, so a field seen low or far off is its mean colour and never aliases into moiré.
import type { EngineKernel } from '@margoengine/core';
import { engineRuntime, type Engine, type EnginePlugin } from '@margoengine/core/extension';
import { MargoError } from '@margoengine/math/errors';
import { requireWebGPU } from '../../shared/require-webgpu.js';
import type { Terrain, TerrainLighting } from './index.js';
declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number };
declare const GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number };

type Pair = readonly [number, number];
const fragmentHead = '@fragment fn fragment(i:Output)->@location(0) vec4f {',
  colorHead = 'fn terrainColor(position:vec3f,normal:vec3f)->vec3f {';
/** Largest spacing a texel holds, m (its alpha is the spacing over this). */
const MAX_SPACING = 4;
/**
 * Furrows a land holds: a field is ploughed in lands (strips ploughed in turn, an open furrow between them, about 10 to 20
 * m wide in British practice), so from the air it shows bands of this many furrows at half the furrows' contrast, where
 * the furrows themselves are too fine to see (a model choice: 40 furrows of 0.35 m, a 14 m land).
 */
const LANDS = 40;

/** One field's furrows. */
export interface FurrowField {
  /** The field's outline, 3 or more [x, z] world points. */
  readonly outline: readonly Pair[];
  /** The furrows' direction, radians from +x toward +z (farmland's `Field.furrow`). */
  readonly furrow: number;
  /** Metres from one furrow to the next, 0.05 to 4. Default 0.35 (a plough's turned slice). */
  readonly spacing?: number;
  /** Contrast of the stripes, 0 (none) to 1: the colour swings by this share either way. Default 0.25. */
  readonly depth?: number;
}

/** Options of {@link FieldFurrows.attach}. */
export interface FieldFurrowsOptions {
  readonly fields: readonly FurrowField[];
  /** World [x, z] of the texture's minimum corner. Default the fields' extent's. */
  readonly origin?: Pair;
  /** World [width, depth] it covers. Default the fields' extent. */
  readonly size?: Pair;
  /** Metres a texel, 0.5 to 64. Default 4. */
  readonly texel?: number;
  /** The first of the two lighting-group bindings the effect declares. Default 118. */
  readonly binding?: number;
}

let nextId = 0;

/**
 * Furrowed fields on a `Terrain`: stripes of each field's direction, spacing and contrast over the terrain's colour.
 * @example
 * const furrows = FieldFurrows.attach(engine, terrain, {
 *   fields: farm.fields.filter((f) => f.use === 'plough').map((f) => ({ outline: f.outline, furrow: f.furrow })),
 * });
 */
export class FieldFurrows implements EnginePlugin, TerrainLighting, Disposable {
  readonly name = `field-furrows:${nextId++}`;
  readonly origin: Pair;
  readonly size: Pair;
  /** Texels a side of the furrow texture. */
  readonly texels: Pair;
  readonly binding: number;
  disposed = false;
  #terrain?: Terrain;
  #engine?: Engine;
  #remove?: () => void;
  #buffer?: GPUBuffer;
  #texture?: GPUTexture;
  #view?: GPUTextureView;
  #pixels: Uint8Array;
  /** The furrows as rasterised, before any cover hid them (`setCover`). */
  readonly #plain: Uint8Array;
  #data = new Float32Array(8);
  #shaders = new Map<string, string>();

  constructor(terrain: Terrain, options: FieldFurrowsOptions) {
    if (!terrain || typeof terrain.addLighting !== 'function')
      throw new TypeError('FieldFurrows needs a clipmap Terrain (@margoengine/terrain); pass the terrain to attach');
    const fields = options?.fields;
    if (!Array.isArray(fields)) throw new TypeError('FieldFurrows needs fields: an array of {outline, furrow}');
    let x0 = Infinity,
      z0 = Infinity,
      x1 = -Infinity,
      z1 = -Infinity;
    for (const [i, f] of fields.entries()) {
      if (!f || !Array.isArray(f.outline) || f.outline.length < 3)
        throw new RangeError(`FieldFurrows fields[${i}] needs an outline of 3 or more [x, z] points`);
      for (const p of f.outline) {
        if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
          throw new RangeError(`FieldFurrows fields[${i}].outline holds a point that is not a finite [x, z]`);
        x0 = Math.min(x0, p[0]);
        z0 = Math.min(z0, p[1]);
        x1 = Math.max(x1, p[0]);
        z1 = Math.max(z1, p[1]);
      }
      if (!Number.isFinite(f.furrow)) throw new RangeError(`FieldFurrows fields[${i}].furrow must be a finite angle`);
      const spacing = f.spacing ?? 0.35,
        depth = f.depth ?? 0.25;
      if (!(spacing >= 0.05 && spacing <= MAX_SPACING))
        throw new RangeError(`FieldFurrows fields[${i}].spacing must be 0.05 to ${MAX_SPACING} m`);
      if (!(depth >= 0 && depth <= 1)) throw new RangeError(`FieldFurrows fields[${i}].depth must be 0 to 1`);
    }
    const texel = options.texel ?? 4;
    if (!(texel >= 0.5 && texel <= 64)) throw new RangeError('FieldFurrows texel must be 0.5 to 64 m');
    const binding = options.binding ?? 118;
    if (!Number.isInteger(binding) || binding < 0 || binding > 998)
      throw new RangeError('FieldFurrows binding must be an integer 0 to 998');
    this.origin = options.origin ?? (fields.length ? [x0, z0] : [0, 0]);
    this.size = options.size ?? (fields.length ? [Math.max(x1 - x0, texel), Math.max(z1 - z0, texel)] : [texel, texel]);
    if (![...this.origin, ...this.size].every(Number.isFinite) || !(this.size[0] > 0 && this.size[1] > 0))
      throw new RangeError('FieldFurrows needs a finite origin and a positive size');
    this.texels = [Math.max(1, Math.ceil(this.size[0] / texel)), Math.max(1, Math.ceil(this.size[1] / texel))];
    if (this.texels[0] > 8192 || this.texels[1] > 8192)
      throw new RangeError('FieldFurrows covers more than 8,192 texels a side; raise texel');
    this.binding = binding;
    this.#terrain = terrain;
    this.#pixels = rasterise(fields, this.origin, this.size, this.texels);
    this.#plain = this.#pixels.slice();
  }

  /**
   * Hides the furrows under ground laid over them: `cover(x, z)`, 0 to 1, the share of the ground a cover hides there,
   * such as the fresh soil, mud or ash a `GroundChange` lays (its `sample(x, z).soil`, a share that itself rises with
   * the deposit's depth, 2 to 40 cm for rough ground): each texel's stripes keep 1 - cover of their contrast, so a
   * crater's blanket shows its spoil, not the field it buried, and a thin dusting lets the furrows through. `null`
   * shows them all again.
   * @throws RangeError for a cover that is not a function or null.
   */
  setCover(cover: ((x: number, z: number) => number) | null): void {
    if (cover !== null && typeof cover !== 'function')
      throw new RangeError('FieldFurrows setCover takes a function (x, z) giving the cover share 0 to 1, or null');
    const [w, h] = this.texels,
      plain = this.#plain,
      out = this.#pixels;
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const o = (j * w + i) * 4;
        if (!plain[o + 2]) continue;
        const x = this.origin[0] + ((i + 0.5) / w) * this.size[0],
          z = this.origin[1] + ((j + 0.5) / h) * this.size[1],
          value = cover ? cover(x, z) : 0;
        if (!Number.isFinite(value))
          throw new RangeError(`FieldFurrows cover gave ${value} at (${x}, ${z}); it must be a share 0 to 1`);
        const share = Math.min(1, Math.max(0, value));
        out[o + 2] = Math.round(plain[o + 2]! * (1 - share));
      }
    const device = this.#engine?.gpu;
    if (device && this.#texture)
      device.queue.writeTexture({ texture: this.#texture }, out as Uint8Array<ArrayBuffer>, { bytesPerRow: w * 4 }, [
        w,
        h,
      ]);
  }

  /** Attaches the furrows to `terrain` on `engine`. */
  static attach(engine: EngineKernel, terrain: Terrain, options: FieldFurrowsOptions): FieldFurrows {
    const furrows = new FieldFurrows(terrain, options);
    engineRuntime(engine).use(furrows);
    return furrows;
  }

  /**
   * The furrows' texel at world (x, z): its direction [cos, sin] (from +x toward +z), contrast and spacing, m; null where
   * no field lies.
   */
  at(x: number, z: number): { direction: Pair; depth: number; spacing: number } | null {
    const [w, h] = this.texels,
      i = Math.floor(((x - this.origin[0]) / this.size[0]) * w),
      j = Math.floor(((z - this.origin[1]) / this.size[1]) * h);
    if (i < 0 || j < 0 || i >= w || j >= h) return null;
    const o = (j * w + i) * 4,
      p = this.#pixels;
    if (!p[o + 2]) return null;
    return {
      direction: [(p[o]! / 255) * 2 - 1, (p[o + 1]! / 255) * 2 - 1],
      depth: p[o + 2]! / 255,
      spacing: (p[o + 3]! / 255) * MAX_SPACING,
    };
  }

  get owner(): Engine | undefined {
    return this.#engine;
  }

  setup(engine: Engine): void {
    requireWebGPU(engine, 'FieldFurrows');
    if (this.disposed) throw new MargoError('disposed', 'These FieldFurrows were disposed; attach new ones');
    this.#engine = engine;
    this.#create(engine.gpu!);
    this.#remove ??= this.#terrain!.addLighting(this);
  }

  onDeviceRestored(engine: Engine): void {
    this.#create(engine.gpu!);
  }

  #create(device: GPUDevice): void {
    const [w, h] = this.texels;
    this.#buffer = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#texture = device.createTexture({
      size: [w, h],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.#texture },
      this.#pixels as Uint8Array<ArrayBuffer>,
      { bytesPerRow: w * 4 },
      [w, h],
    );
    this.#view = this.#texture.createView();
  }

  /** The lighting group entries: the furrow texture and the look (extent and the screen's pixel angle). */
  bindings(): GPUBindGroupEntry[] {
    const engine = this.#engine,
      device = engine?.gpu;
    if (!device || !this.#buffer || !this.#view) return [];
    // The angle one screen pixel spans: the camera's vertical field over the drawing height.
    const e = engine as unknown as { camera?: { fov?: number }; canvas?: { height?: number } },
      fov = ((e.camera?.fov ?? 45) * Math.PI) / 180,
      height = e.canvas?.height || 1080;
    // Measured from the terrain's map (`frame.map`, its minimum corner in the shader's own space, which a floating
    // origin moves): the furrows' corner from the terrain's, and the terrain's corner in the world for the stripes' phase.
    const map = (this.#terrain as unknown as { options?: { origin?: Pair } } | undefined)?.options?.origin ?? [0, 0];
    this.#data.set([
      this.origin[0] - map[0],
      this.origin[1] - map[1],
      this.size[0],
      this.size[1],
      (2 * Math.tan(fov / 2)) / height,
      map[0],
      map[1],
      0,
    ]);
    device.queue.writeBuffer(this.#buffer, 0, this.#data);
    return [
      { binding: this.binding, resource: this.#view },
      { binding: this.binding + 1, resource: { buffer: this.#buffer } },
    ];
  }

  /** The terrain's lit shader with `terrainColor` striped by the furrows under each point. */
  shader(source: string, group: number): string {
    const key = group + source,
      cached = this.#shaders.get(key);
    if (cached) return cached;
    if (source.split(fragmentHead).length !== 2 || source.split(colorHead).length !== 2)
      throw new MargoError(
        'unsupported',
        "FieldFurrows needs the terrain's lit fragment shader and its terrainColor; attach it before effects that replace them",
      );
    const s = '_f' + this.name.slice(this.name.indexOf(':') + 1),
      b = this.binding;
    const own = /* wgsl */ `
@group(${group}) @binding(${b}) var furrowField${s}:texture_2d<f32>;
@group(${group}) @binding(${b + 1}) var<uniform> furrowLook${s}:array<vec4f,2>;
fn furrowAt${s}(p:vec3f)->f32 {
 let L=furrowLook${s};let local=p.xz-frame.map.xy;let uv=(local-L[0].xy)/L[0].zw;
 if(any(uv<vec2f(0))||any(uv>=vec2f(1))){return 1.0;}
 let n=vec2i(textureDimensions(furrowField${s}));let t=textureLoad(furrowField${s},min(vec2i(uv*vec2f(n)),n-1),0);
 if(t.b<=0.0){return 1.0;}
 let dir=t.rg*2.0-1.0;let across=vec2f(-dir.y,dir.x);let spacing=max(t.a*${MAX_SPACING.toFixed(1)},0.05);
 // The pixel's footprint across the stripes: its width (distance times the pixel's angle) across the view, stretched by
 // one over the grazing sine along it (furrowFade).
 let view=p-frame.eye.xyz;let range=max(length(view),1e-6);let flat=view.xz/max(length(view.xz),1e-6);
 let along=dot(across,flat)/max(abs(view.y)/range,0.01);let side=dot(across,vec2f(-flat.y,flat.x));
 let foot=range*L[1].x*sqrt(along*along+side*side);let seen=smoothstep(1.5,4.0,spacing/max(foot,1e-6));
 let w=dot(local+L[1].yz,across);let land=spacing*${LANDS.toFixed(1)};
 let wide=smoothstep(1.5,4.0,land/max(foot,1e-6));
 return 1.0+t.b*(seen*cos(6.2831853*w/spacing)+0.5*wide*cos(6.2831853*w/land));
}
`;
    const code =
      own +
      source.replace(colorHead, `fn terrainColorPlain${s}(position:vec3f,normal:vec3f)->vec3f {`) +
      `\n${colorHead}return terrainColorPlain${s}(position,normal)*furrowAt${s}(position);}`;
    if (this.#shaders.size >= 16) this.#shaders.clear();
    this.#shaders.set(key, code);
    return code;
  }

  /** Detaches from the terrain (its shader returns to what it was) and frees the texture and uniform. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.#remove?.();
    this.#remove = undefined;
    this.#buffer?.destroy();
    this.#texture?.destroy();
    this.#buffer = this.#texture = undefined;
    this.#view = undefined;
    this.#shaders.clear();
    const engine = this.#engine;
    this.#engine = undefined;
    this.#terrain = undefined;
    engine?.sceneOf(this)?.removePlugin(this.name);
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}

/**
 * The fields into `texels` RGBA8 texels over `origin` and `size`: each texel whose centre lies in a field (even-odd,
 * scanline) holds the field's direction as cos, sin in [0, 1], its contrast and its spacing over MAX_SPACING; a later
 * field wins where outlines overlap.
 */
/**
 * How much of a field's stripes `spacing` m apart still draw, seen `distance` m off where a screen pixel spans
 * `pixelAngle` radians, looking down at the ground at `elevation` radians (0 grazing, pi/2 straight down) with the
 * stripes running `angle` radians from the view's direction on the ground: 1 from 4 pixels a stripe, 0 under 1.5,
 * smooth between, as the shader takes it. The pixel's footprint across the stripes is its width across the view and
 * its width over sin(elevation) along it (at least 1/100), so stripes across a low view fade where a fade by distance
 * alone drew them into moiré.
 * @example furrowFade(0.35, 30, (2 * Math.tan((32.5 * Math.PI) / 360)) / 720, 0.1, Math.PI / 2); // 0: across a low view
 */
export function furrowFade(
  spacing: number,
  distance: number,
  pixelAngle: number,
  elevation: number,
  angle: number,
): number {
  // The stripes' across direction against the view's direction on the ground.
  const along = Math.sin(angle) / Math.max(Math.abs(Math.sin(elevation)), 0.01),
    side = Math.cos(angle),
    foot = distance * pixelAngle * Math.hypot(along, side),
    t = Math.min(1, Math.max(0, (spacing / Math.max(foot, 1e-6) - 1.5) / 2.5));
  return t * t * (3 - 2 * t);
}

export function rasterise(fields: readonly FurrowField[], origin: Pair, size: Pair, texels: Pair): Uint8Array {
  const [w, h] = texels,
    out = new Uint8Array(w * h * 4),
    dx = size[0] / w,
    dz = size[1] / h,
    byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (const f of fields) {
    const pts = f.outline,
      c = byte(Math.cos(f.furrow) * 0.5 + 0.5),
      sn = byte(Math.sin(f.furrow) * 0.5 + 0.5),
      depth = byte(f.depth ?? 0.25),
      spacing = byte((f.spacing ?? 0.35) / MAX_SPACING);
    if (!depth) continue;
    let zmin = Infinity,
      zmax = -Infinity;
    for (const p of pts) {
      zmin = Math.min(zmin, p[1]);
      zmax = Math.max(zmax, p[1]);
    }
    const j0 = Math.max(0, Math.floor((zmin - origin[1]) / dz)),
      j1 = Math.min(h - 1, Math.ceil((zmax - origin[1]) / dz));
    const xs: number[] = [];
    for (let j = j0; j <= j1; j++) {
      const z = origin[1] + (j + 0.5) * dz;
      xs.length = 0;
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k]!,
          b = pts[(k + 1) % pts.length]!;
        if (a[1] <= z === b[1] <= z) continue;
        xs.push(a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k]! - origin[0]) / dx - 0.5)),
          i1 = Math.min(w - 1, Math.floor((xs[k + 1]! - origin[0]) / dx - 0.5));
        for (let i = i0; i <= i1; i++) {
          const o = (j * w + i) * 4;
          out[o] = c;
          out[o + 1] = sn;
          out[o + 2] = depth;
          out[o + 3] = spacing;
        }
      }
    }
  }
  return out;
}
