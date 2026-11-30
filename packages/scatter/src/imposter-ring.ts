/// <reference lib="esnext.disposable" preserve="true" />
// The far imposter ring's shaders and draw (Praun and Hoppe 2003; Cigolle et al. 2014, JCGT 3(2)), shared by
// scatter/imposter (ImposterScatter, ImposterTiles) and TexturedScatter's distance LOD chunk. Internal: the public names
// are re-exported by @margoengine/scatter/imposter.
import type { EngineKernel } from '@margoengine/core';
import type { PassContext } from '@margoengine/core/extension';
import { type Imposter, type ImposterLighting, imposterLighting, imposterShader } from '@margoengine/lod';
import { MargoError } from '@margoengine/math/errors';
import { typeError } from '../../shared/errors.js';
import { sameBindings, snapshotBindings } from './bindings.js';
import { overlayDepthPass } from '../../shared/pass.js';
import { applyView } from '../../shared/view-rect.js';
import { fadeCode, poseShader } from './pose.js';
import { crownLightShader } from './translucency.js';
import { unitLight } from '../../shared/unit-light.js';
import { linearHdr } from '../../shared/hdr-format.js';

declare const GPUBufferUsage: { UNIFORM: number; STORAGE: number; COPY_DST: number; INDIRECT: number };
type Context = Extract<PassContext, { backend: 'webgpu' }>;

export const lodInstances =
  'struct Instance {m:mat4x4f,color:vec4f,emissive:vec4f}\n@group(0) @binding(1) var<storage,read> instances:array<Instance>;';
export const fragmentHead = '@fragment fn fragment(i:Out)->Pixel {';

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

// Core's lit fragment as it starts (packages/core/src/shaders.ts) and its BRDF line, which the imposter's own takes the
// place of: the same terms, with a foliage texel's lobe widened by its normals' spread (lod's imposterShader).
const litHead = '@fragment fn fragment(i:Output,@builtin(front_facing) front:bool)->@location(0) vec4f {';
const coreDirect = 'let direct=(0.96*w*(1.0-i.material.y)*i.color/3.14159265+d*g*f/max(4.0*nl*nv,0.0001))*nl;';
const lodDirect = /var direct=\((.*)\)\*frame\.radiance\.rgb\*frame\.light\.w;\n \/\*lod:direct\*\/[\s\S]*$/;
// lod's names that a lit shader's own may hold; the imposter's copies take a prefix of their own.
const lodNames =
  /\b(Frame|frame|Out|Pixel|Instance|Atlas|atlas|colorMap|normalMap|colorSampler|glowMap|leafMap|upMap|transmitMap|ring|srgb|pbrNeutral)\b/g;

/**
 * Sunlight through a far crown's leaves, as scatter's leaf cards take it (`leafStage` and `crownLitShader` in
 * translucency.ts: Habel, Kusternig and Wimmer 2007; Norman and Welles 1983): min(albedo T, 1 - albedo) (1 - F0)
 * (1 - metal) lobe crown / pi. A texel holds many cards, so the lobe is the mean of max(-f.l, 0) over its leaf faces
 * toward the view, from their mean and its resultant length as lod's `lod_leaf` takes a texel's normals (Banerjee et al.
 * 2005), the spread taken as even about the mean, times the texel's share on leaves. The crown's sun is the envelope's
 * Beer-Lambert transmittance at the texel's point toward the sun, in the object's own frame, and the mass term along the
 * mean card's way out of its mass; a far crown takes the mean of its sunflecks (scatter's own fade to the mean).
 */
const leafLightCode = (crown: boolean): string => `
 let leafL=normalize(transpose(mat3x3f(m[0].xyz,m[1].xyz,m[2].xyz))*l);let leafR=length(leafMean);
 var leafLobe=lod_leaf(leafMean,leafMean.y*leafMean.y+(1.0-leafR*leafR)/3.0,-leafL)*leafShare;${
   crown
     ? `
 let leafAt=i.eye+ray*(along/max(alpha,0.000001));let leafN=normalize(select(vec3f(0.0,1.0,0.0),mean,dot(mean,mean)>0.0));let leafF=leafMean/max(leafR,0.000001);
 let leafSide=leafF*select(-1.0,1.0,dot(leafF,leafN)>=0.0);let leafOut=2.0*dot(leafN,leafSide)*leafN-leafSide;
 leafLobe*=scatterCrownSun(leafL,leafAt,imposter_leaf.crown,imposter_leaf.mass.y)*exp(-imposter_leaf.mass.x*max(-dot(leafOut,leafL),0.0));`
     : ''
 }
 margoImposterDirect+=min(albedo*imposter_leaf.over.rgb,max(vec3f(1.0)-albedo,vec3f(0.0)))*(0.96*(1.0-metal)*leafLobe/3.14159265);`;

/** What {@link imposterLitCode} adds besides the lit shader's own light. */
export interface ImposterLitOptions {
  /**
   * Sunlight through the leaves, as the scatter's leaf cards take it: needs an atlas baked with `leafTransmission`
   * parts, and a lit shader whose direct light the sun's shadows wrap (as scatter's own leaf light does). Its values are
   * binding 8 of group 1: transmittance over reflectance, then `crownLight`'s two vectors. Default false.
   */
  leaf?: boolean;
  /** With `leaf`: the crown's own leaves between the sun and a leaf (`crownLight`). Default false. */
  crown?: boolean;
}

/**
 * The imposter strip `code` (see {@link imposterRingCode}) shaded by `lit`, a scene's lit mesh shader as the pass context
 * holds it for this frame (core's, with every lighting effect's patch in it: received shadows, cloud shadows, sky
 * light, local lights). The imposter's fragment works out its surface from the atlas as before (colour, normal,
 * roughness, metalness, the point on the ray and its depth) and hands it to `lit`'s fragment, run as a function, so the
 * far ring takes the light a mesh takes. Group 0 is `lit`'s (its frame and the effects' bindings), group 1 the
 * imposter's (its frame, ring and atlas). Only the direct BRDF is the imposter's, where `lit` still holds core's: the
 * same terms, with a foliage lobe's spread. A baked glow joins the linear light.
 * @throws MargoError `'unsupported'` when `lit` has no core lit fragment, or `code` is not the imposter strip.
 */
export function imposterLitCode(
  lit: string,
  code = imposterRingCode(imposterShader),
  options: ImposterLitOptions = {},
): string {
  if (lit.split(litHead).length !== 2 || !/let linear=[^;]+;/.test(lit) || !lit.includes('@vertex fn vertex('))
    throw new MargoError(
      'unsupported',
      "The imposter ring is lit by core's lit fragment; remove the plugin that replaced it, or draw the far ring as meshes",
    );
  const vertexAt = code.indexOf('@vertex fn vertex('),
    fragmentAt = code.indexOf(fragmentHead);
  if (vertexAt < 0 || fragmentAt < vertexAt || !lodDirect.test(code) || !code.includes('fn scatterInstance('))
    throw typeError("imposterLitCode takes imposterRingCode's strip; pass imposterRingCode(imposterShader)", 'scatter');
  const taa = lit.includes('var<uniform> taaCamera:'),
    leaf = !!options.leaf && lit.includes('shadowLit(direct,'),
    crown = leaf && !!options.crown;
  const own = (text: string) =>
    text
      .replace(lodNames, (name) => (name[0] < 'a' ? 'Imposter' : 'imposter_') + name)
      .replaceAll('@group(0)', '@group(1)');
  const prelude = own(
      code
        .slice(0, vertexAt)
        .replace(/^fn pbrNeutral\(.*\n/m, '')
        .replace(/^fn srgb\(.*\n/m, ''),
    ),
    vertex = own(code.slice(vertexAt, fragmentAt)).replace(
      'o.clip=imposter_frame.camera*',
      // TAA's jittered camera, as scatter's mesh rings draw with (its binding is in group 0 only through this).
      taa ? 'o.clip=taaCamera*' : 'o.clip=imposter_frame.camera*',
    ),
    fragment = own(
      code.slice(fragmentAt).replace(
        lodDirect,
        (_, direct) =>
          `margoImposterDirect=${direct};${leaf ? leafLightCode(crown) : ''}
 var o:Output;o.clip=i.clip;o.position=world;o.normal=nn;o.color=albedo;o.material=vec4f(rough,metal,1.0,1.0);margoImposterGlow=glow;
 return Pixel(vec4f(margoImposterLit(o,true).rgb,coverage),clamp(clip.z/clip.w,0.0,1.0));
}`,
      ),
    );
  const shaded = lit
    .replace(/struct Input \{[^}]+\}/, '')
    .replace(/@vertex fn vertex\([\s\S]*?(?=@fragment)/, '')
    .replace(litHead, 'fn margoImposterLit(i:Output,front:bool)->vec4f {')
    .replace(coreDirect, 'let direct=margoImposterDirect;')
    .replace(/let linear=([^;]+);/, (_, terms) => `let linear=${terms}+margoImposterGlow;`);
  return `${shaded}
var<private> margoImposterDirect:vec3f;
var<private> margoImposterGlow:vec3f;
${leaf ? `struct ImposterLeaf {over:vec4f,crown:vec4f,mass:vec4f}\n@group(1) @binding(8) var<uniform> imposter_leaf:ImposterLeaf;\n${crown ? crownLightShader : ''}` : ''}${prelude}${vertex}${fragment}`;
}

/**
 * The far ring's imposter draw, shared by ImposterScatter, ImposterTiles and TexturedScatter's distance LOD: after the
 * colour pass, one four-vertex strip a far instance, its count copied on the GPU from the ring's indexed draw command
 * or given. `code` is the strip it draws: imposterRingCode over scatter instances by default.
 */
export class ImposterRing {
  readonly imposter: Imposter;
  readonly #code: () => string;
  #extra?: GPUBuffer;
  readonly #frame = new Float32Array(32);
  readonly #lit = new Float32Array(32);
  readonly #pass = overlayDepthPass();
  #uniform?: GPUBuffer;
  #litUniform?: GPUBuffer;
  #leafUniform?: GPUBuffer;
  readonly #leaf = new Float32Array(12);
  #indirect?: GPUBuffer;
  #pipeline?: GPURenderPipeline;
  #key = '';
  #shader?: string;
  #group?: GPUBindGroup;
  #lighting?: GPUBindGroup;
  #bindings: GPUBindGroupEntry[] = [];
  #texture?: GPUTexture;
  #ring?: GPUBuffer;
  #sampler?: GPUSampler;

  constructor(imposter: Imposter, code = () => imposterRingCode(imposterShader)) {
    this.imposter = imposter;
    this.#code = code;
  }

  /**
   * Draws `ring` (the far ring's instance buffer) as imposters; `count` is their number, or a buffer holding it at byte
   * 44 (word 1 of the third indexed command) and `align` is the scatter's alignToGround. A `lit` scatter's imposters are shaded by the
   * pass context's lit shader, as its mesh rings are ({@link imposterLitCode}); an unlit one's by lod's imposter shader.
   * `leaf` is the light through the leaves of the scatter (or its sharing group), which a lit imposter baked with leaf
   * parts takes under the sun's shadows, as the meshes do. An unlit strip takes `effects`' direct hooks (received
   * shadows) through lod's `imposterLighting`, their bindings at group 1, as LODSystem lights a gltf/pbr source's.
   */
  draw(
    c: Context,
    engine: EngineKernel,
    ring: GPUBuffer,
    count: GPUBuffer | number,
    align: number,
    lit: boolean,
    leaf?: { readonly over: readonly number[]; readonly crown?: Float32Array },
    rows?: GPUBuffer,
    effects: readonly ImposterLighting[] = [],
  ): void {
    const imp = this.imposter;
    if (!imp.ready()) return;
    const d = c.device,
      samples = c.descriptor.multisample?.count ?? 1,
      depth = c.descriptor.depthStencil!.format,
      leafy = lit && !!leaf && imp.leafy && c.shader.includes('shadowLit(direct,'),
      key = `${c.format}:${samples}:${depth}:${+lit}:${+leafy}:${+!!leaf?.crown}`;
    if (!this.#uniform) {
      this.#uniform = d.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.#litUniform = d.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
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
    if (lit) {
      // Core's frame, as the scatter's mesh rings read it: camera, eye, light, radiance and ambient (white unless set).
      const l = this.#lit;
      l.set(f.subarray(0, 28));
      l.fill(1, 28, 31);
      if (lighting.ambient) l.set(lighting.ambient, 28);
      d.queue.writeBuffer(this.#litUniform!, 0, l as Float32Array<ArrayBuffer>);
    }
    if (leafy) {
      // Transmittance over reflectance, then the crown's two material vectors (see crownLightValues).
      const v = this.#leaf,
        { over, crown } = leaf!;
      for (let k = 0; k < 3; k++) v[k] = over[k];
      for (let k = 0; k < 8; k++) v[4 + k] = crown?.[k] ?? 0;
      this.#leafUniform ??= d.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(this.#leafUniform, 0, v as Float32Array<ArrayBuffer>);
    }
    // The lit shader changes with the effects attached (and their settings): a new one is a new pipeline. So does an
    // unlit strip's code with its own effects' hooks.
    const base = !lit && effects.length ? this.#code() : undefined,
      own = base === undefined ? undefined : imposterLighting(effects, base),
      hooked = own !== undefined && own !== base,
      shader = lit ? c.shader : hooked ? own : undefined;
    if (this.#key !== key || this.#shader !== shader) {
      const module = d.createShaderModule({
        code: lit
          ? imposterLitCode(c.shader, this.#code(), { leaf: leafy, crown: !!leaf?.crown })
          : (shader ?? base ?? this.#code()),
      });
      this.#pipeline = d.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: c.format }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: depth, depthWriteEnabled: true, depthCompare: 'greater-equal' },
        multisample: { count: samples, alphaToCoverageEnabled: samples > 1 },
      });
      this.#key = key;
      this.#shader = shader;
      this.#group = this.#lighting = undefined;
    }
    const pipeline = this.#pipeline!;
    // A regrown ring (tiles size their rings from what is held) is a new buffer: the bind group reads the current one.
    if (!this.#group || this.#texture !== imp.color || this.#ring !== ring || this.#extra !== rows) {
      this.#texture = imp.color;
      this.#ring = ring;
      this.#extra = rows;
      this.#group = d.createBindGroup({
        layout: pipeline.getBindGroupLayout(lit ? 1 : 0),
        entries: [
          { binding: 0, resource: { buffer: this.#uniform } },
          { binding: 1, resource: { buffer: ring } },
          { binding: 2, resource: imp.color!.createView() },
          { binding: 3, resource: imp.normal!.createView() },
          { binding: 4, resource: this.#sampler! },
          { binding: 5, resource: { buffer: imp.uniform! } },
          { binding: 6, resource: imp.glow!.createView() },
          { binding: 7, resource: imp.leaf!.createView() },
          { binding: 9, resource: imp.up!.createView() },
          { binding: 11, resource: imp.transmit!.createView() },
          ...(leafy ? [{ binding: 8, resource: { buffer: this.#leafUniform! } }] : []),
          ...(rows ? [{ binding: 10, resource: { buffer: rows } }] : []),
        ],
      });
    }
    if (lit && (!this.#lighting || !sameBindings(this.#bindings, c.bindings))) {
      this.#bindings = snapshotBindings(c.bindings);
      this.#lighting = d.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.#litUniform! } }, ...c.bindings],
      });
    }
    if (hooked) {
      const entries = effects.flatMap((effect) => effect.bindings());
      if (!this.#lighting || !sameBindings(this.#bindings, entries)) {
        this.#bindings = snapshotBindings(entries);
        this.#lighting = d.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries });
      }
    }
    // The far ring's instance count (word 1 of its indexed command) into a four-vertex strip's draw.
    if (typeof count !== 'number') c.encoder.copyBufferToBuffer(count, 44, this.#indirect!, 4, 4);
    this.#pass.colorAttachments[0].view = c.color;
    this.#pass.depthStencilAttachment.view = c.depth;
    const pass = c.encoder.beginRenderPass(this.#pass);
    applyView(pass, c);
    pass.setPipeline(pipeline);
    if (lit) {
      pass.setBindGroup(0, this.#lighting!);
      pass.setBindGroup(1, this.#group);
    } else {
      pass.setBindGroup(0, this.#group);
      if (hooked) pass.setBindGroup(1, this.#lighting!);
    }
    if (typeof count === 'number') pass.draw(4, count);
    else pass.drawIndirect(this.#indirect!, 0);
    pass.end();
  }

  release(): void {
    this.#uniform?.destroy();
    this.#litUniform?.destroy();
    this.#leafUniform?.destroy();
    this.#indirect?.destroy();
    this.#uniform =
      this.#litUniform =
      this.#leafUniform =
      this.#indirect =
      this.#pipeline =
      this.#group =
      this.#lighting =
      this.#texture =
      this.#ring =
      this.#extra =
      this.#sampler =
      this.#shader =
        undefined;
    this.#bindings = [];
    this.#key = '';
  }
}
