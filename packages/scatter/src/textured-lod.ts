// TexturedScatter's distance LOD (KB-SCATTER-TEXTUREDLOD1), loaded lazily by @margoengine/scatter/textured: copies
// near the main camera draw whole through gltf/pbr, cross-fading over a screen-size band into an octahedral imposter of
// the whole plant (Praun and Hoppe 2003; Cigolle et al. 2014, JCGT 3(2)) that every copy past the band draws instead.
// Selection is by grid cells on the CPU (textured-cells.ts); only cells near enough to draw whole keep instance rows, in
// stable slots. The near copies and their imposters test one band function on the same placement rows with
// complementary Bayer masks (Giegl and Wimmer 2007), so a copy in its band covers each pixel once. Far copies cast
// shadows with lod's imposter caster.
import type { Engine, PassContext } from '@margoengine/core/extension';
import type { PBRModel, PBRPrimitive } from '@margoengine/gltf/pbr-model';
import { PBRInstances } from '@margoengine/gltf/pbr-instancing';
import {
  Imposter,
  imposterShader,
  imposterShadowShader,
  type ImposterLighting,
  type ImposterOptions,
} from '@margoengine/lod';
import { invertMatrix, multiplyMatrices } from '@margoengine/math/mat4';
import { MargoError } from '@margoengine/math/errors';
import { unitLight } from '../../shared/unit-light.js';
import { ImposterRing, fragmentHead, lodInstances } from './imposter-ring.js';
import { typeError } from '../../shared/errors.js';
import { fadeCode, pixelFootprint } from './pose.js';
import {
  CellSlots,
  PlacementCells,
  bandEnd,
  distanceBand,
  lodBand,
  lodBandCode,
  placementOf,
  rowBandCode,
} from './textured-cells.js';

declare const GPUBufferUsage: { UNIFORM: number; STORAGE: number; COPY_DST: number };
type Context = Extract<PassContext, { backend: 'webgpu' }>;

/** Distance LOD options of a TexturedScatter (`options.lod`). */
export interface TexturedLodOptions {
  /** Projected height in pixel rows below which a copy starts fading to its imposter. Default the imposter's frame size. */
  pixels?: number;
  /** The fade's width, as a fraction of that size ratio. Default 0.25. */
  band?: number;
  /**
   * World distances from the camera, in the scatter's own (model root) space: copies nearer than the first draw whole,
   * fade to the imposter by the second and draw as imposters past it, whatever their size on screen. In place of the
   * screen-size band (`pixels`, `band`), so not with them. Default none.
   */
  distance?: readonly [number, number];
  /** Fewer copies than this draw whole with no LOD. Default 256. */
  minCount?: number;
  /** The plant's imposter, or options to bake one from the model on first need. Default foliage for a MASK plant. */
  imposter?: Imposter | ImposterOptions;
}

/** A plant part as TexturedScatter holds it. */
export interface LodPart {
  readonly primitive: PBRPrimitive;
  /** The model's own instances of the part, if any. */
  readonly original?: PBRInstances;
  readonly rows: PBRInstances;
  readonly copies: number;
}

/** What the LOD reads from its TexturedScatter. */
export interface LodHost {
  readonly engine: Engine;
  readonly model: PBRModel;
  readonly matrices: Float32Array;
  readonly parts: readonly LodPart[];
  /** Lighting effects of the far imposters (`shadows.add(scatter)`), as LODSystem takes them. */
  readonly effects: readonly ImposterLighting[];
  /** Writes copy `index` of `part` into `rows` from row `at` (all of the part's embedded copies). */
  writeCopy(index: number, part: LodPart, rows: PBRInstances, at: number): void;
}

const PLACES = 88,
  NEAR = 89;
const nearDeclaration = '@binding(88) var<storage,read> scatter_places:array<mat4x4f>;';
const nearHead = '@vertex fn vertex(i:Input,k:Instance)->Out {';
const nearCode = new Map<string, string>();

/**
 * An instanced gltf/pbr shader (`code`, PBRInstances' output) faded by its copy's band: the vertex stage reads the copy's
 * placement row (slot = instance / `copies`), passes its band flat and collapses a copy past it; every fragment entry
 * that shades a surface discards the near Bayer mask first. Unchanged when the LOD's lighting effect is not in `code`
 * (passes that do not bind it).
 */
export function nearFadeShader(code: string, copies: number): string {
  if (!code.includes(nearDeclaration) || !code.includes(nearHead)) return code;
  const key = copies + ':' + code;
  let out = nearCode.get(key);
  if (out !== undefined) return out;
  // A node graph that reads instanceIndex holds the built-in already, which an entry point may name once.
  const index = code.includes('ndInstance:u32') ? 'i.ndInstance' : 'scatterN';
  out = code
    .replace(/(struct Out \{[^}]*?)\n\}/, (_, body: string) => {
      let next = 0;
      for (const [, n] of body.matchAll(/@location\((\d+)\)/g)) next = Math.max(next, +n + 1);
      return `${body}, @location(${next}) @interpolate(flat) scatterFade:f32\n}`;
    })
    .replace(
      nearHead,
      index === 'scatterN'
        ? '@vertex fn vertex(i:Input,k:Instance,@builtin(instance_index) scatterN:u32)->Out {'
        : nearHead,
    )
    .replace(
      'o.mirror=margoS;',
      `o.mirror=margoS; o.scatterFade=scatterBand(scatter_places[${index}/${copies}u],scatter_near.eye.xyz,scatter_near.lod); if(o.scatterFade>=1.0){o.clip=vec4f(2.0,2.0,2.0,1.0);}`,
    )
    .replaceAll(
      'let s=surface(i,front);',
      'if(!lodVisible(i.clip.xy,vec2f(i.scatterFade,1.0))){discard;}let s=surface(i,front);',
    );
  if (nearCode.size >= 64) nearCode.clear();
  nearCode.set(key, out);
  return out;
}

/** A part's near rows: PBRInstances whose shader takes the near fade. */
export class FadeRows extends PBRInstances {
  readonly copies: number;
  constructor(capacity: number, copies: number) {
    super(capacity);
    this.copies = copies;
  }
  override shader(code: string): string {
    return nearFadeShader(super.shader(code), this.copies);
  }
}

/**
 * The far imposters' shadow caster (lod's `code`, its imposterShadowShader) over the same placement rows, collapsed
 * while a copy draws whole.
 * @throws MargoError `'failed'` when `code` is not lod's caster.
 */
export function rowsShadowCode(code: string): string {
  const edit = (from: string | RegExp, to: string) => {
    const next = code.replace(from, to);
    if (next === code)
      throw new MargoError('failed', 'The imposter caster changed; update the scatter rows patch: ' + from);
    code = next;
  };
  edit(
    '@group(0) @binding(1) var<storage,read> instances:array<Instance>;',
    `struct ScatterRows {root:mat4x4f,eye:vec4f,lod:vec4f}
@group(0) @binding(1) var<storage,read> ring:array<mat4x4f>;
@group(0) @binding(10) var<uniform> scatter_rows:ScatterRows;
${lodBandCode}${rowBandCode}`,
  );
  edit(/instances\[(id|i\.id)\]\.m/g, '(scatter_rows.root*ring[$1])');
  edit(
    'o.tile=round(',
    'if(scatterBand(ring[id],scatter_rows.eye.xyz,scatter_rows.lod)<=0.0){o.clip=vec4f(2.0,2.0,2.0,1.0);}o.tile=round(',
  );
  return code;
}

/**
 * lod's imposter shader `code` reading 64-byte placement rows: binding 1 of group 0 holds one column-major matrix a copy
 * in model-root space and binding 10 the root matrix, the eye in root space and the band (`texturedBand`'s `lod`). A copy
 * draws root x row with a white tint; its quad collapses while it is drawn whole (band 0), and in its band the fragment
 * keeps the far Bayer mask, the complement of the near copy's.
 * @throws TypeError when `code` is not lod's imposter shader.
 */
export function imposterRowsCode(code: string): string {
  const tail = ' return o;\n}\n' + fragmentHead;
  if (code.split(lodInstances).length !== 2 || code.split(tail).length !== 2)
    throw typeError("imposterRowsCode takes @margoengine/lod's imposterShader; pass that shader unchanged", 'scatter');
  return code
    .replace(
      lodInstances,
      `struct Instance {m:mat4x4f,color:vec4f,emissive:vec4f}
struct ScatterRows {root:mat4x4f,eye:vec4f,lod:vec4f}
@group(0) @binding(1) var<storage,read> ring:array<mat4x4f>;
@group(0) @binding(10) var<uniform> scatter_rows:ScatterRows;
${fadeCode}${lodBandCode}${rowBandCode}
fn scatterInstance(id:u32)->Instance {return Instance(scatter_rows.root*ring[id],vec4f(1),vec4f(0));}
fn scatterRowFade(id:u32)->f32 {return scatterBand(ring[id],scatter_rows.eye.xyz,scatter_rows.lod);}`,
    )
    .replace(/instances\[(id|i\.id)\]/g, 'scatterInstance($1)')
    .replace(tail, ' if(scatterRowFade(id)<=0.0){o.clip=vec4f(2.0,2.0,2.0,1.0);}\n' + tail)
    .replace(fragmentHead, fragmentHead + '\n if(!lodVisible(i.clip.xy,vec2f(scatterRowFade(i.id),2.0))){discard;}');
}

/**
 * The bounding radius of the plant about its root origin, in root space: every part under its node, each of the model's
 * own instances of it included (not the scatter's rows).
 */
function plantRadius(parts: readonly LodPart[], root: ArrayLike<number>): number {
  let radius = 0;
  for (const { primitive: p, original } of parts) {
    const v = p.vertices,
      placed = multiplyMatrices(root, p.node.matrix);
    for (let j = 0; j < (original?.count ?? 1); j++) {
      const m = original ? multiplyMatrices(placed, original.getMatrixAt(j)) : placed;
      for (let i = 0; i < v.length; i += 20) {
        const x = m[0] * v[i] + m[4] * v[i + 1] + m[8] * v[i + 2] + m[12],
          y = m[1] * v[i] + m[5] * v[i + 1] + m[9] * v[i + 2] + m[13],
          z = m[2] * v[i] + m[6] * v[i + 1] + m[10] * v[i + 2] + m[14];
        radius = Math.max(radius, Math.hypot(x, y, z));
      }
    }
  }
  return radius || 1e-3;
}

/** The LOD of one TexturedScatter. Internal: TexturedScatter creates and drives it. */
export class TexturedLod {
  readonly host: LodHost;
  readonly radius: number;
  readonly band: number;
  readonly pixels: number;
  /** The distance band, when given in place of the screen-size one. */
  readonly distance?: readonly [number, number];
  imposter?: Imposter;
  /** Rows of each part drawn near, while active. */
  near: FadeRows[] = [];
  active = false;
  /** Last main-view eye in root space and pixel footprint, for bands(). */
  readonly eye = new Float64Array(3);
  footprint = 0;
  private readonly options: TexturedLodOptions;
  private cells: PlacementCells;
  private slots: CellSlots;
  private stale = false;
  private device?: GPUDevice;
  private places?: GPUBuffer;
  private nearUniform?: GPUBuffer;
  private rows?: GPUBuffer;
  private rowsUniform?: GPUBuffer;
  private readonly values = new Float32Array(24);
  private farRing?: ImposterRing;
  private removeEffect?: () => void;
  private castPipeline?: GPURenderPipeline;
  private castUniform?: GPUBuffer;
  private castGroups: GPUBindGroup[] = [];
  private castTexture?: GPUTexture;
  private sampler?: GPUSampler;
  private readonly cast = new Float32Array(20);
  private resolve!: () => void;
  readonly ready: Promise<void>;
  private readonly effect: {
    owner: Engine;
    shader(code: string, group: number): string;
    bindings(): GPUBindGroupEntry[];
  };

  constructor(host: LodHost, options: TexturedLodOptions = {}) {
    this.host = host;
    this.options = options;
    const given = options.imposter instanceof Imposter ? options.imposter : undefined;
    this.pixels = options.pixels ?? given?.frameSize ?? (this.foliage() ? 64 : 128);
    this.band = options.band ?? 0.25;
    if (!(this.pixels > 0 && this.pixels < Infinity) || !(this.band > 0 && this.band < Infinity))
      throw new RangeError('TexturedScatter lod needs pixels and band above 0; pass finite numbers');
    const d = options.distance;
    if (d !== undefined) {
      if (!Array.isArray(d) || d.length !== 2 || !(d[0] >= 0 && d[1] > d[0] && d[1] < Infinity))
        throw new RangeError(
          'TexturedScatter lod distance is [start, end] with 0 <= start < end; pass two finite metres',
        );
      if (options.pixels !== undefined || options.band !== undefined)
        throw new RangeError('TexturedScatter lod takes distance or pixels and band, not both; pass one of them');
      this.distance = [d[0], d[1]];
    }
    const root =
      invertMatrix(host.model.root.matrix) ?? new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    this.radius = plantRadius(host.parts, root);
    this.cells = new PlacementCells(host.matrices);
    this.slots = new CellSlots(this.cells);
    this.imposter = given;
    this.ready = new Promise((resolve) => (this.resolve = resolve));
    const self = this;
    this.effect = {
      owner: host.engine,
      shader(code: string, group: number): string {
        return `@group(${group}) ${nearDeclaration}
struct ScatterNear {eye:vec4f,lod:vec4f}
@group(${group}) @binding(${NEAR}) var<uniform> scatter_near:ScatterNear;
${fadeCode}${lodBandCode}${rowBandCode}${code}`;
      },
      bindings(): GPUBindGroupEntry[] {
        return [
          { binding: PLACES, resource: { buffer: self.places! } },
          { binding: NEAR, resource: { buffer: self.nearUniform! } },
        ];
      },
    };
  }

  private foliage(): boolean {
    return this.host.model.primitives.some((p) => p.material.settings[0] === 1);
  }

  /** The band `lodBand` gives copy `index` for the last main view. */
  bandOf(index: number): number {
    const p = placementOf(this.host.matrices, index * 16),
      e = this.eye;
    const distance = Math.hypot(p[0] - e[0], p[1] - e[1], p[2] - e[2]);
    return this.distance
      ? distanceBand(distance, this.distance[0], this.distance[1])
      : lodBand(distance, p[3], this.radius, this.footprint, this.pixels, this.band);
  }

  /** A placement moved: its far row now, its cell at the next frame. */
  moved(index: number): void {
    this.stale = true;
    if (this.rows) this.device!.queue.writeBuffer(this.rows, index * 64, this.host.matrices, index * 16, 16);
  }

  /**
   * Bakes the imposter and puts the scatter back. The bake's pose is one plant: the model's own instances of each part
   * (none: the part once), no fade; never the scatter's rows, which would put the whole field in every view
   * (KB-SCATTER-LODBAKEPOSE1). True once it can draw.
   */
  private bake(): boolean {
    const host = this.host,
      pose = () => {
        this.detach();
        for (const part of host.parts) part.primitive.instances = part.original;
      };
    if (!this.imposter) {
      const given = this.options.imposter as ImposterOptions | undefined;
      this.imposter = Imposter.bake(host.engine, host.model, { foliage: this.foliage(), ...given, pose });
    }
    const ok = this.imposter.ready();
    if (this.active) this.attach();
    else this.detach();
    return ok;
  }

  /** Hands the model its full rows and drops the fade, as before the LOD. */
  private detach(): void {
    for (const part of this.host.parts) part.primitive.instances = part.rows;
    this.removeEffect?.();
    this.removeEffect = undefined;
  }

  private attach(): void {
    this.host.parts.forEach((part, k) => (part.primitive.instances = this.near[k]));
    this.removeEffect ??= this.host.model.addLighting(this.effect);
  }

  private buffers(device: GPUDevice): void {
    if (this.device === device && this.places) return;
    this.release();
    this.device = device;
    const n = this.host.matrices.length / 16;
    this.rows = device.createBuffer({
      size: Math.max(64, n * 64),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.rows, 0, this.host.matrices as Float32Array<ArrayBuffer>);
    this.rowsUniform = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.nearUniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.places = device.createBuffer({
      size: this.slots.capacity * 64,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.writeSlots(Array.from({ length: this.slots.used }, (_, s) => s));
  }

  /** Writes the near rows and placement rows of `slots` (a freed slot collapses to a zero-scale row). */
  private writeSlots(changed: readonly number[]): void {
    if (!this.near.length) return;
    const { copyAt } = this.slots,
      host = this.host,
      zero = new Float32Array(16);
    zero[15] = 1;
    for (const slot of changed) {
      const copy = copyAt[slot];
      host.parts.forEach((part, k) => {
        const rows = this.near[k];
        if (copy >= 0) host.writeCopy(copy, part, rows, slot * part.copies);
        else for (let j = 0; j < part.copies; j++) rows.setMatrixAt(slot * part.copies + j, zero);
      });
      if (this.places)
        this.device!.queue.writeBuffer(
          this.places,
          slot * 64,
          copy >= 0 ? this.host.matrices : zero,
          copy >= 0 ? copy * 16 : 0,
          16,
        );
    }
    host.parts.forEach((part, k) => (this.near[k].count = this.slots.used * part.copies));
  }

  /** Near rows sized to the slots' capacity, every used slot written. */
  private grow(): void {
    const old = this.near;
    this.near = this.host.parts.map((part) => new FadeRows(this.slots.capacity * part.copies, part.copies));
    for (const rows of old) rows.dispose();
    if (this.places) {
      this.places.destroy();
      this.places = this.device!.createBuffer({
        size: this.slots.capacity * 64,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    this.writeSlots(Array.from({ length: this.slots.used }, (_, s) => s));
    if (this.active) this.attach();
  }

  /** Before the frame's draws, once per main view: the cells near the camera, their rows, the band uniforms. */
  prepare(c: Context): void {
    if (c.view && c.view.index !== 0) return;
    this.buffers(c.device);
    if (!this.bake()) return;
    const host = this.host,
      root = host.model.root.matrix,
      inverse = invertMatrix(root);
    if (!inverse) return;
    const p = c.camera.position,
      e = this.eye;
    for (let r = 0; r < 3; r++)
      e[r] = inverse[r] * p[0] + inverse[4 + r] * p[1] + inverse[8 + r] * p[2] + inverse[12 + r];
    this.footprint = pixelFootprint(c.camera.matrix, c.view?.viewport[3] ?? c.height);
    if (this.stale) {
      this.stale = false;
      this.cells = new PlacementCells(host.matrices);
      this.slots = new CellSlots(this.cells, this.slots.capacity);
      this.grow();
    }
    const { radius, footprint, pixels, band, distance } = this,
      { changed, grown } = this.slots.update(
        this.cells.near(e, distance ? () => distance[1] : (s) => bandEnd(s, radius, footprint, pixels, band)),
      );
    if (grown || !this.near.length) this.grow();
    else this.writeSlots(changed);
    if (!this.active) {
      this.active = true;
      this.attach();
      // The full rows stay on the CPU for a fallback; their GPU copy is not drawn while the LOD is on.
      for (const part of host.parts) part.rows.dispose();
      this.resolve();
    }
    const v = this.values;
    v.set(root as ArrayLike<number>);
    v[16] = e[0];
    v[17] = e[1];
    v[18] = e[2];
    v[19] = 1;
    // texturedBand's lod: a negative radius picks the distance band.
    v.set(distance ? [-1, distance[0], distance[1], 0] : [radius, footprint, pixels, band], 20);
    c.device.queue.writeBuffer(this.rowsUniform!, 0, v as Float32Array<ArrayBuffer>);
    c.device.queue.writeBuffer(this.nearUniform!, 0, v as Float32Array<ArrayBuffer>, 16, 8);
  }

  /** After the colour pass: every copy's imposter quad, collapsed while it draws whole. */
  draw(c: Context): void {
    if (!this.active || !this.imposter?.ready()) return;
    this.farRing ??= new ImposterRing(this.imposter, () => imposterRowsCode(imposterShader));
    // Shaded as the glTF plant is (lod's gltf shading, with the host's effects' direct hooks), as LODSystem draws a
    // gltf/pbr source's imposters, not by core's lit shader (KB-SCATTER-TEXTUREDLOD1).
    this.farRing.draw(
      c,
      this.host.engine,
      this.rows!,
      this.host.matrices.length / 16,
      0,
      false,
      undefined,
      this.rowsUniform,
      this.host.effects,
    );
  }

  /** The far copies' imposters into one shadow cascade. */
  drawShadow({
    context: c,
    pass,
    matrix,
    cascade,
  }: {
    context: Context;
    pass: GPURenderPassEncoder;
    matrix: Float32Array;
    cascade: number;
  }): void {
    const imp = this.imposter;
    if (!this.active || !imp?.ready() || !this.rows) return;
    const device = c.device;
    if (!this.castPipeline) {
      const module = device.createShaderModule({ code: rowsShadowCode(imposterShadowShader) });
      this.castPipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less-equal' },
      });
      this.castUniform = device.createBuffer({ size: 1024, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.castGroups = [];
    }
    this.sampler ??= device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
    const v = this.cast;
    v.set(matrix);
    unitLight(v, 16, this.host.engine.lighting.direction);
    device.queue.writeBuffer(this.castUniform!, cascade * 256, v as Float32Array<ArrayBuffer>);
    if (this.castTexture !== imp.color) {
      this.castTexture = imp.color;
      this.castGroups = [];
    }
    const group = (this.castGroups[cascade] ??= device.createBindGroup({
      layout: this.castPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.castUniform!, offset: cascade * 256, size: 80 } },
        { binding: 1, resource: { buffer: this.rows } },
        { binding: 2, resource: imp.color!.createView() },
        { binding: 3, resource: imp.normal!.createView() },
        { binding: 4, resource: this.sampler },
        { binding: 5, resource: { buffer: imp.uniform! } },
        { binding: 10, resource: { buffer: this.rowsUniform! } },
      ],
    }));
    pass.setPipeline(this.castPipeline);
    pass.setBindGroup(0, group);
    pass.draw(4, this.host.matrices.length / 16);
  }

  /** GPU objects of this device (a restored device makes new ones). */
  private release(): void {
    for (const b of [this.places, this.nearUniform, this.rows, this.rowsUniform, this.castUniform]) b?.destroy();
    this.places = this.nearUniform = this.rows = this.rowsUniform = this.castUniform = undefined;
    this.castPipeline = undefined;
    this.castGroups = [];
    this.castTexture = undefined;
    this.sampler = undefined;
    this.farRing?.release();
    this.farRing = undefined;
  }

  /** Gives the model back its full rows; an imposter the LOD baked itself is disposed. */
  dispose(): void {
    this.detach();
    this.active = false;
    for (const rows of this.near) rows.dispose();
    this.near = [];
    this.release();
    if (this.imposter && !(this.options.imposter instanceof Imposter)) this.imposter.dispose();
  }
}
