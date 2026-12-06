import type { PassContext, Vec3 } from '@margoengine/core/extension';
import { finiteVector } from '@margoengine/math/validate';
import { MargoError } from '@margoengine/math/errors';
import { sceneSamples } from '../../shared/quality.js';
import surfaceSource from './shaders/planet_surface.wgsl?raw';
import atmosphereSource from './shaders/planet_atmosphere.wgsl?raw';
import { displayShader } from '../../shared/display.js';
import { linearHdr } from '../../shared/hdr-format.js';
import { applyView } from '../../shared/view-rect.js';
import { generateMipmaps } from '../../shared/mipmaps.js';

declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number; VERTEX: number; INDEX: number };
declare const GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number; RENDER_ATTACHMENT: number };

export type PlanetImage = ImageBitmap | { width: number; height: number; data: Uint8Array };

export interface PlanetImages {
  day: PlanetImage;
  night?: PlanetImage;
  specular?: PlanetImage;
  normal?: PlanetImage;
  clouds?: PlanetImage;
}
export interface PlanetPassConfig {
  radius: number;
  atmosphereColor: Vec3;
  atmosphereIntensity: number;
  nightIntensity: number;
}
/** Moonlight words of `updateFrame`: direction (unit), intensity, linear colour. None by default. */
const NO_MOON = [0, 1, 0, 0, 0, 0, 0] as const;
type Context = Extract<PassContext, { backend: 'webgpu' }>;
type Variant = {
  surface: GPURenderPipeline;
  shell: GPURenderPipeline;
  surfaceGroup: GPUBindGroup;
  shellGroup: GPUBindGroup;
};

export class PlanetPass {
  private readonly uniformData = new Float32Array(56);
  private readonly buffers: GPUBuffer[] = [];
  private readonly textures: GPUTexture[] = [];
  private readonly variants = new Map<string, Variant>();
  private readonly uniform: GPUBuffer;
  private readonly vertex: GPUBuffer;
  private readonly index: GPUBuffer;
  private readonly indexCount: number;
  private readonly color: GPURenderPassColorAttachment = { view: undefined!, loadOp: 'load', storeOp: 'store' };
  private readonly surfaceDepth: GPURenderPassDepthStencilAttachment;
  private readonly shellDepth: GPURenderPassDepthStencilAttachment;
  private readonly surfaceDescriptor: GPURenderPassDescriptor;
  private readonly shellDescriptor: GPURenderPassDescriptor;
  private disposed = false;
  private views: GPUTextureView[] = [];
  private sampler?: GPUSampler;
  private surfaceModule?: GPUShaderModule;
  private shellModule?: GPUShaderModule;

  constructor(
    private readonly device: GPUDevice,
    images: PlanetImages,
    private readonly format: GPUTextureFormat,
    private readonly depthFormat: GPUTextureFormat,
    config: PlanetPassConfig,
    private readonly samples: number = sceneSamples(),
  ) {
    finiteVector(config.atmosphereColor, 3, 'Planet atmosphere color');
    if (
      !Number.isFinite(Math.fround(config.radius)) ||
      Math.fround(config.radius) <= 0 ||
      !Number.isFinite(Math.fround(config.radius * 1.01))
    )
      throw new RangeError('Planet radius must be positive and finite');
    if (
      !Number.isFinite(Math.fround(config.atmosphereIntensity)) ||
      config.atmosphereIntensity < 0 ||
      config.atmosphereColor.some((value) => value < 0)
    )
      throw new RangeError('Planet atmosphere must be non-negative and finite');
    if (!images.day) throw new TypeError('Planet needs a day image');
    for (const image of [images.day, images.night, images.specular, images.normal, images.clouds]) {
      if (
        image &&
        (!Number.isSafeInteger(image.width) ||
          !Number.isSafeInteger(image.height) ||
          image.width < 1 ||
          image.height < 1 ||
          Math.max(image.width, image.height) > device.limits.maxTextureDimension2D)
      )
        throw new RangeError(
          'Planet image dimensions exceed GPU limits; downscale the maps to the device maxTextureDimension2D',
        );
    }
    this.uniformData[35] = config.radius;
    this.uniformData.set(config.atmosphereColor, 40);
    this.uniformData[43] = config.atmosphereIntensity;
    this.uniformData[44] = +!!images.normal;
    this.uniformData[45] = +!!images.clouds;
    this.uniformData[46] = config.nightIntensity;
    this.surfaceDepth = { view: undefined!, depthLoadOp: 'load', depthStoreOp: 'store' };
    this.shellDepth = { view: undefined!, depthReadOnly: true };
    if (depthFormat.includes('stencil')) {
      this.surfaceDepth.stencilReadOnly = true;
      this.shellDepth.stencilReadOnly = true;
    }
    this.surfaceDescriptor = { colorAttachments: [this.color], depthStencilAttachment: this.surfaceDepth };
    this.shellDescriptor = { colorAttachments: [this.color], depthStencilAttachment: this.shellDepth };
    try {
      const buffer = (data: Float32Array | Uint32Array, usage: number): GPUBuffer => {
        if (data.byteLength > device.limits.maxBufferSize)
          throw new RangeError('Planet buffers exceed GPU limits; lower the mesh detail');
        const resource = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
        this.buffers.push(resource);
        device.queue.writeBuffer(resource, 0, data as Float32Array<ArrayBuffer>);
        return resource;
      };
      this.uniform = buffer(this.uniformData, GPUBufferUsage.UNIFORM);
      const segments = 128,
        rings = 64;
      const positions = new Float32Array((segments + 1) * (rings + 1) * 3);
      const indices = new Uint32Array(segments * (rings - 1) * 6);
      let offset = 0;
      for (let ring = 0; ring <= rings; ring++) {
        const latitude = (ring * Math.PI) / rings,
          extent = Math.sin(latitude),
          height = Math.cos(latitude);
        for (let segment = 0; segment <= segments; segment++) {
          const longitude = (segment * Math.PI * 2) / segments,
            vertex = (ring * (segments + 1) + segment) * 3;
          positions[vertex] = extent * Math.cos(longitude);
          positions[vertex + 1] = height;
          positions[vertex + 2] = extent * Math.sin(longitude);
          if (ring < rings && segment < segments) {
            const a = ring * (segments + 1) + segment,
              b = a + segments + 1;
            if (ring > 0) {
              indices[offset++] = a;
              indices[offset++] = a + 1;
              indices[offset++] = b;
            }
            if (ring < rings - 1) {
              indices[offset++] = a + 1;
              indices[offset++] = b + 1;
              indices[offset++] = b;
            }
          }
        }
      }
      this.vertex = buffer(positions, GPUBufferUsage.VERTEX);
      this.index = buffer(indices, GPUBufferUsage.INDEX);
      this.indexCount = indices.length;
      // Full mip chains: a whole globe on screen minifies a 2k map several times, and one level shimmers as it turns.
      const mipPipelines = new Map<unknown, unknown>();
      const texture = (image: PlanetImage | undefined, srgb: boolean, fallback: readonly number[]): GPUTextureView => {
        const width = image?.width ?? 1,
          height = image?.height ?? 1,
          levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
        const resource = device.createTexture({
          size: [width, height],
          format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
          mipLevelCount: levels,
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        this.textures.push(resource);
        if (image) {
          if ('data' in image) {
            device.queue.writeTexture(
              { texture: resource },
              image.data as Uint8Array<ArrayBuffer>,
              { bytesPerRow: width * 4 },
              [width, height],
            );
          } else {
            device.queue.copyExternalImageToTexture({ source: image }, { texture: resource }, [width, height]);
          }
          generateMipmaps(device, resource, levels, mipPipelines);
        } else device.queue.writeTexture({ texture: resource }, new Uint8Array(fallback), { bytesPerRow: 4 }, [1, 1]);
        return resource.createView();
      };
      this.views = [
        texture(images.day, true, [255, 255, 255, 255]),
        texture(images.night, true, [0, 0, 0, 255]),
        texture(images.specular, false, [0, 255, 0, 255]),
        texture(images.normal, false, [128, 128, 255, 255]),
        texture(images.clouds, false, [0, 0, 0, 255]),
      ];
      this.sampler = device.createSampler({
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
        minFilter: 'linear',
        magFilter: 'linear',
        mipmapFilter: 'linear',
        // The limb and the poles are seen edge-on; isotropic mips would blur them to a smear.
        maxAnisotropy: 8,
      });
      this.surfaceModule = device.createShaderModule({ code: displayShader + surfaceSource });
      this.shellModule = device.createShaderModule({ code: displayShader + atmosphereSource });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /**
   * Compiles the default target's pipelines with the async API, so both compile in parallel off the GPU process's main
   * thread instead of stalling it one after the other. Rejects with MargoError 'failed' when either is invalid.
   */
  async prepare(): Promise<void> {
    const key = this.format + ':' + this.samples + ':' + this.depthFormat;
    if (this.variants.has(key)) return;
    const [surface, shell] = await Promise.all(
      this.descriptors(this.format, this.samples, this.depthFormat).map((descriptor) =>
        this.device.createRenderPipelineAsync(descriptor),
      ),
    ).catch((error: unknown) => {
      throw new MargoError(
        'failed',
        `Planet GPU initialization failed: ${error instanceof Error ? error.message : String(error)}; check the maps against the device limits and attach again`,
      );
    });
    if (!this.disposed && !this.variants.has(key)) this.finish(key, surface, shell);
  }

  private variant(target: GPUTextureFormat, count: number, depthFormat: GPUTextureFormat): Variant {
    const key = target + ':' + count + ':' + depthFormat,
      cached = this.variants.get(key);
    if (cached) return cached;
    const [surface, shell] = this.descriptors(target, count, depthFormat).map((descriptor) =>
      this.device.createRenderPipeline(descriptor),
    );
    return this.finish(key, surface, shell);
  }

  private descriptors(
    target: GPUTextureFormat,
    count: number,
    depthFormat: GPUTextureFormat,
  ): GPURenderPipelineDescriptor[] {
    if (
      (target !== this.format &&
        target !== 'rgba8unorm' &&
        target !== 'bgra8unorm' &&
        target !== 'rgba16float' &&
        target !== 'rg11b10ufloat') ||
      (count !== 1 && count !== this.samples)
    )
      throw new MargoError(
        'unsupported',
        'Unsupported planet target or device; draw into rgba8unorm, bgra8unorm or rgba16float on the attached device',
      );
    const pipeline = (module: GPUShaderModule, shell: boolean): GPURenderPipelineDescriptor => ({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vs_main',
        buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      fragment: {
        module,
        entryPoint: 'fs_main',
        constants: { outputHdr: +linearHdr(target) },
        targets: [
          {
            format: target,
            blend: shell
              ? {
                  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                }
              : undefined,
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      multisample: { count },
      depthStencil: { format: depthFormat, depthWriteEnabled: !shell, depthCompare: 'greater-equal' },
    });
    return [pipeline(this.surfaceModule!, false), pipeline(this.shellModule!, true)];
  }

  private finish(key: string, surface: GPURenderPipeline, shell: GPURenderPipeline): Variant {
    const surfaceGroup = this.device.createBindGroup({
      layout: surface.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: this.sampler! },
        ...this.views.map((resource, index) => ({ binding: index + 2, resource })),
      ],
    });
    const shellGroup = this.device.createBindGroup({
      layout: shell.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: this.sampler! },
        { binding: 2, resource: this.views[4] },
      ],
    });
    const variant = { surface, shell, surfaceGroup, shellGroup };
    this.variants.set(key, variant);
    return variant;
  }

  updateFrame(
    cameraMatrix: Float32Array,
    modelMatrix: Float32Array,
    cameraPosition: Vec3,
    sunDirection: ArrayLike<number>,
    cloudOffsetU: number,
    moon: ArrayLike<number> = NO_MOON,
  ): void {
    if (this.disposed) throw new MargoError('disposed', 'Planet pass is disposed; create a new Planet');
    finiteVector(cameraMatrix, 16, 'Planet camera matrix');
    finiteVector(modelMatrix, 16, 'Planet model matrix');
    finiteVector(cameraPosition, 3, 'Planet camera position');
    finiteVector(sunDirection, 3, 'Planet sun direction');
    finiteVector(moon, 7, 'Planet moonlight');
    const length = Math.hypot(sunDirection[0], sunDirection[1], sunDirection[2]);
    if (!length || !Number.isFinite(cloudOffsetU))
      throw new RangeError('Planet sun must be nonzero and cloud offset finite');
    const data = this.uniformData;
    data.set(cameraMatrix, 0);
    data.set(modelMatrix, 16);
    data.set(cameraPosition, 32);
    data[36] = sunDirection[0] / length;
    data[37] = sunDirection[1] / length;
    data[38] = sunDirection[2] / length;
    data[39] = ((cloudOffsetU % 1) + 1) % 1;
    // moon: unit direction and intensity relative to the sun; moonColor: linear RGB.
    for (let i = 0; i < 7; i++) data[48 + i] = moon[i];
    this.device.queue.writeBuffer(this.uniform, 0, data);
  }

  record(context: Context, shell: boolean): void {
    if (this.disposed) throw new MargoError('disposed', 'Planet pass is disposed; create a new Planet');
    if (context.device !== this.device)
      throw new MargoError(
        'unsupported',
        'Unsupported planet target or device; draw into rgba8unorm, bgra8unorm or rgba16float on the attached device',
      );
    const depthFormat = context.descriptor.depthStencil?.format ?? this.depthFormat,
      variant = this.variant(context.format, context.descriptor.multisample?.count ?? 1, depthFormat);
    this.surfaceDepth.stencilReadOnly = this.shellDepth.stencilReadOnly = depthFormat.includes('stencil') || undefined;
    this.color.view = context.color;
    this.surfaceDepth.view = this.shellDepth.view = context.depth;
    const pass = context.encoder.beginRenderPass(shell ? this.shellDescriptor : this.surfaceDescriptor);
    pass.setPipeline(shell ? variant.shell : variant.surface);
    pass.setBindGroup(0, shell ? variant.shellGroup : variant.surfaceGroup);
    pass.setVertexBuffer(0, this.vertex);
    pass.setIndexBuffer(this.index, 'uint32');
    // Inside the view's rectangle only: a plain full-canvas frame has no view and keeps the whole target.
    applyView(pass, context);
    pass.drawIndexed(this.indexCount);
    pass.end();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const buffer of this.buffers) buffer.destroy();
    for (const texture of this.textures) texture.destroy();
    this.buffers.length = this.textures.length = this.views.length = 0;
    this.variants.clear();
    this.sampler = undefined;
    this.surfaceModule = this.shellModule = undefined;
  }
}
