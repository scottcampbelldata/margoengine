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
import { Imposter, imposterShader } from '@margoengine/lod';
import { Scatter, type ScatterOptions } from '@margoengine/scatter';
import { ScatterTiles, type ScatterTilesOptions } from '@margoengine/scatter/tiles';
import { typeError } from '../../shared/errors.js';
import { overlayDepthPass } from '../../shared/pass.js';
import { applyView } from '../../shared/view-rect.js';
import { fadeCode, poseShader } from './pose.js';
import { unitLight } from '../../shared/unit-light.js';
import { linearHdr } from '../../shared/hdr-format.js';

declare const GPUBufferUsage: { UNIFORM: number; STORAGE: number; COPY_DST: number; INDIRECT: number };
type Context = Extract<PassContext, { backend: 'webgpu' }>;

const lodInstances =
  'struct Instance {m:mat4x4f,color:vec4f,emissive:vec4f}\n@group(0) @binding(1) var<storage,read> instances:array<Instance>;';
const fragmentHead = '@fragment fn fragment(i:Out)->Pixel {';

/**
 * lod's imposter shader `code` reading scatter instances: binding 1 of group 0 is a scatter LOD ring
 * (`position = (x, y, z, scale)`, `rotation = (yaw, packed ground normal, fade, fade mode)`), each turned into the
 * matrix its mesh would draw with (yaw, then the ground tilt by `frame.options.z`, then the scale), white tint and no
 * emissive; the fragment stage keeps the ring's LOD fade mask.
 * @throws TypeError when `code` is not lod's imposter shader.
 */
export function imposterRingCode(code: string): string {
  if (code.split(lodInstances).length !== 2 || code.split(fragmentHead).length !== 2)
    throw typeError("imposterRingCode takes @margoengine/lod's imposterShader; pass that shader unchanged", 'scatter');
  const turn = poseShader.slice(poseShader.indexOf('fn scatterGround('), poseShader.indexOf('// ground.xyz is'));
  return code
    .replace(
      lodInstances,
      `struct Instance {m:mat4x4f,color:vec4f,emissive:vec4f}
struct ScatterInstance {position:vec4f,rotation:vec4f}
@group(0) @binding(1) var<storage,read> ring:array<ScatterInstance>;
${turn}${fadeCode}
fn scatterInstance(id:u32)->Instance {
 let d=ring[id];let c=cos(d.rotation.x);let s=sin(d.rotation.x);let k=d.position.w;
 let up=normalize(mix(vec3f(0,1,0),scatterGround(d.rotation.y),frame.options.z));
 let m=mat4x4f(vec4f(scatterTurn(vec3f(1,0,0),c,s,up)*k,0),vec4f(scatterTurn(vec3f(0,1,0),c,s,up)*k,0),vec4f(scatterTurn(vec3f(0,0,1),c,s,up)*k,0),vec4f(d.position.xyz,1));
 return Instance(m,vec4f(1),vec4f(0));
}`,
    )
    .replace(/instances\[(id|i\.id)\]/g, 'scatterInstance($1)')
    .replace(fragmentHead, fragmentHead + '\n if(!lodVisible(i.clip.xy,ring[i.id].rotation.zw)){discard;}');
}

/**
 * The far ring's imposter draw, shared by {@link ImposterScatter} and {@link ImposterTiles}: after the colour pass, one
 * indirect four-vertex strip a far instance, its count copied on the GPU from the ring's indexed draw command.
 */
class ImposterRing {
  readonly imposter: Imposter;
  readonly #frame = new Float32Array(32);
  readonly #pass = overlayDepthPass();
  #uniform?: GPUBuffer;
  #indirect?: GPUBuffer;
  #pipeline?: GPURenderPipeline;
  #key = '';
  #group?: GPUBindGroup;
  #texture?: GPUTexture;
  #ring?: GPUBuffer;
  #sampler?: GPUSampler;

  constructor(imposter: Imposter) {
    this.imposter = imposter;
  }

  /**
   * Draws `ring` (the far ring's instance buffer) as imposters; `commands` holds its count at byte 44 (word 1 of the
   * third indexed command) and `align` is the scatter's alignToGround.
   */
  draw(c: Context, engine: EngineKernel, ring: GPUBuffer, commands: GPUBuffer, align: number): void {
    const imp = this.imposter;
    if (!imp.ready()) return;
    const d = c.device,
      samples = c.descriptor.multisample?.count ?? 1,
      depth = c.descriptor.depthStencil!.format,
      key = `${c.format}:${samples}:${depth}`;
    if (!this.#uniform) {
      this.#uniform = d.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.#indirect = d.createBuffer({ size: 16, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(this.#indirect, 0, new Uint32Array([4, 0, 0, 0]));
      this.#sampler = d.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
    }
    const f = this.#frame,
      lighting = engine.lighting;
    f.set(c.camera.matrix);
    f.set(c.camera.position, 16);
    unitLight(f, 20, lighting.direction);
    f.set(lighting.radiance, 24);
    f[28] = +linearHdr(c.format);
    f[29] = +(samples > 1);
    f[30] = align;
    d.queue.writeBuffer(this.#uniform, 0, f as Float32Array<ArrayBuffer>);
    if (this.#key !== key) {
      const module = d.createShaderModule({ code: imposterRingCode(imposterShader) });
      this.#pipeline = d.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: c.format }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: depth, depthWriteEnabled: true, depthCompare: 'greater-equal' },
        multisample: { count: samples, alphaToCoverageEnabled: samples > 1 },
      });
      this.#key = key;
      this.#group = undefined;
    }
    // A regrown ring (tiles size their rings from what is held) is a new buffer: the bind group reads the current one.
    if (!this.#group || this.#texture !== imp.color || this.#ring !== ring) {
      this.#texture = imp.color;
      this.#ring = ring;
      this.#group = d.createBindGroup({
        layout: this.#pipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.#uniform } },
          { binding: 1, resource: { buffer: ring } },
          { binding: 2, resource: imp.color!.createView() },
          { binding: 3, resource: imp.normal!.createView() },
          { binding: 4, resource: this.#sampler! },
          { binding: 5, resource: { buffer: imp.uniform! } },
          { binding: 6, resource: imp.glow!.createView() },
        ],
      });
    }
    // The far ring's instance count (word 1 of its indexed command) into a four-vertex strip's draw.
    c.encoder.copyBufferToBuffer(commands, 44, this.#indirect!, 4, 4);
    this.#pass.colorAttachments[0].view = c.color;
    this.#pass.depthStencilAttachment.view = c.depth;
    const pass = c.encoder.beginRenderPass(this.#pass);
    applyView(pass, c);
    pass.setPipeline(this.#pipeline!);
    pass.setBindGroup(0, this.#group);
    pass.drawIndirect(this.#indirect!, 0);
    pass.end();
  }

  release(): void {
    this.#uniform?.destroy();
    this.#indirect?.destroy();
    this.#uniform =
      this.#indirect =
      this.#pipeline =
      this.#group =
      this.#texture =
      this.#ring =
      this.#sampler =
        undefined;
    this.#key = '';
  }
}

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
    this.#ring.draw(c, this.engine!, this.instances[2], this.commands!, this.values[72]);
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
    this.#ring.draw(c, this.engine!, this.instances[2], this.commands!, this.values[72]);
  }

  protected override release(): void {
    super.release();
    this.#ring.release();
  }
}
