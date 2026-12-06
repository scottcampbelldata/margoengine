import type { Camera } from './camera.js';
import type { EngineOptions } from './engine.js';
import type { Geometry } from './geometry.js';
import type { Scene } from './api.js';
import { wgsl } from './shaders.js';
import type { FrameGraph, PassContext, DrawOptions } from './plugin.js';
import { sceneSamples } from './quality.js';
import { defaultClear, captureClearColor, clearDraw } from '../../shared/clear-color.js';
import { fault, rangeError, typeError } from '../../shared/errors.js';
import { partialRect, validateRectangle } from '../../shared/view-rect.js';
// WebGPU usage flags are written as their numbers, which the WebGPU specification fixes, so the minifier folds each
// combination into one constant. Buffer: MAP_READ 1, COPY_SRC 4, COPY_DST 8, INDEX 16, VERTEX 32, UNIFORM 64,
// STORAGE 128, INDIRECT 256. Texture: COPY_SRC 1, RENDER_ATTACHMENT 16. Map mode: READ 1.

const defaultDraw: DrawOptions = {},
  drawable = (batch: Batch) => (batch.count || batch.redirect) && !batch.claimed;

/** @internal How a view clears. A partial rectangle cannot use the attachment load operation: that clears the whole target. */
export function rectangleClear(
  rect: readonly number[] | undefined,
  width: number,
  height: number,
  clearColor: boolean,
  clearDepth: boolean,
  extraAttachments: number,
): 'draw' | 'attachment' | 'none' {
  if (!clearColor && !clearDepth) return 'none';
  if (!partialRect(rect, width, height)) return 'attachment';
  if (extraAttachments) throw typeError('Partial-view clear: draw extra attachments with clear: false', 'views');
  return 'draw';
}

/** `rows`/`dirty`: bit r of `rows` is set when row r of `instances` changed since the last upload, and `dirty` counts
 * those rows (-1 or absent: every row changed). A row is 24 floats: matrix, material, then the mesh id at float 23. Rows
 * 0..count are drawn; a mesh that is shown takes row `count`, one that is hidden gives its row to the last. `uploadRows`
 * writes them.
 * `mask`: nonzero when a drawn instance needs back faces (double-sided material or mirrored transform); 0 lets core's
 * own pass draw the batch with its back-culled pipeline (absent counts as 0). Core sets it to the number of its drawn
 * rows that need them, kept as rows are shown, hidden and moved.
 * `redirect`: set by a GPU-culling package for the frame (core never sets it): every core draw of the batch reads instances
 * from `instances` and its drawIndexedIndirect arguments from `args` (offset 0) instead of core's instance buffer and
 * `count`; core still uploads the batch into its own buffer, which stays the source the package reads. A batch with a
 * redirect is drawn even when core collected no instances for it, so a package can supply all of a batch's instances
 * and their visibility on the GPU (`DynamicInstances` in @margoengine/culling).
 * `draws`, with a redirect only (default 1): the number of 20-byte argument sets in its `args`, drawn in order, for
 * sub-ranges of one merged geometry (`MultiDraw` in @margoengine/culling/multidraw). `multi` draws them in one
 * `multiDrawIndexedIndirect` call (the WebGPU multi-draw-indirect proposal; set it only when the device has that
 * feature), which core uses in a render pass and not in a bundle.
 * `claimed`: set by a package that draws these instances itself (core never sets it, and it persists until the package
 * clears it): core's draws neither bind nor encode the batch and `engine.stats.drawCalls` leaves it out. Pick passes
 * still draw it. */
export interface Batch {
  geometry: Geometry;
  instances: Float32Array;
  count: number;
  rows?: Uint32Array;
  dirty?: number;
  mask?: number;
  redirect?: { instances: GPUBuffer; args: GPUBuffer };
  draws?: number;
  multi?: boolean;
  claimed?: boolean;
}
/** A dirty-row words array (`Batch.rows`) with the 16-bit view of it that `uploadRows` reads, made once. */
type Halves = Uint32Array & { h?: Uint16Array };
/** Writes rows [start, stop) of `instances` (clamped to `end` floats), when any are left. */
const send = (
  queue: GPUQueue,
  buffer: GPUBuffer,
  instances: Float32Array,
  start: number,
  stop: number,
  end: number,
) => {
  start *= 24;
  stop = stop * 24 > end ? end : stop * 24;
  if (stop > start) queue.writeBuffer(buffer, start * 4, instances as Float32Array<ArrayBuffer>, start, stop - start);
};
/**
 * Writes a batch's changed rows (`rows`/`dirty`; every row with `all`) from `instances` into its GPU `buffer`, one
 * `writeBuffer` for each run of neighbouring rows, up to `count` rows, and marks the batch uploaded. For a package that
 * draws a batch itself (it set `claimed`): core then does not upload it.
 */
export function uploadRows(queue: GPUQueue, buffer: GPUBuffer, batch: Batch, all?: boolean): void {
  const { rows, instances } = batch,
    end = batch.count * 24;
  if (all || !rows || !(batch.dirty! >= 0)) {
    send(queue, buffer, instances, 0, end, end);
    rows?.fill(0);
  } else if (batch.dirty) {
    // Runs of set bits, merged across words, in row order: no sort and nothing allocated. The marks are read 16 bits at
    // a time, through a view of the words made once (little-endian halves, as every buffer core writes): a uint32 word
    // with bit 30 or 31 set is not a small integer, so a JIT tier that keeps it tagged boxed it, 12 B a word a frame
    // (4,048 B for 10,000 moving rows); a half always is one.
    const marks = ((rows as Halves).h ??= new Uint16Array(rows.buffer, rows.byteOffset, rows.length * 2));
    for (let half = 0, start = 0, stop = 0; half <= marks.length; half++) {
      let bits = marks[half];
      if (half === marks.length) send(queue, buffer, instances, start, stop, end);
      else if (bits) {
        marks[half] = 0;
        while (bits) {
          const low = 31 - Math.clz32(bits & -bits),
            gap = ~(bits >> low),
            top = low + 31 - Math.clz32(gap & -gap),
            row = half * 16 + low;
          if (row !== stop) {
            send(queue, buffer, instances, start, stop, end);
            start = row;
          }
          stop = half * 16 + top;
          bits = (bits >> top) << top;
        }
      }
    }
  }
  batch.dirty = 0;
}
/**
 * The single directional light. `direction`: xyz toward the light (non-zero), w intensity (>= 0); default [3, 5, 4, 3].
 * `radiance`: linear rgb light color, w ambient strength, all >= 0; default [1, 1, 1, 0.15]. Invalid values throw
 * RangeError on the next frame.
 * `ambient`: three nonnegative finite linear RGB multipliers for core-mesh ambient; omitted means white.
 * Named setters with typed angles: `setSun` / `setAmbient` in `@margoengine/sky/sun`.
 */
export interface Lighting {
  direction: Float32Array;
  radiance: Float32Array;
  ambient?: Float32Array;
}
/** WebGPU buffers core keeps for one geometry: vertices (position + normal), uint32 indices, and per-instance data. */
export interface GeometryBuffers {
  readonly vertex: GPUBuffer;
  readonly index: GPUBuffer;
  readonly instance: GPUBuffer;
}
/**
 * One camera drawn into a rectangle of the canvas, or into a texture: split screen, a four-view CAD layout, a
 * minimap, a HUD overlay scene or an item preview. Pass views to `engine.render({views})` or set `engine.views`.
 */
export interface RenderView {
  camera: Camera;
  /**
   * [x, y, width, height] from the top left, in fractions of the canvas (or of `target`) by default:
   * `[0, 0, 0.5, 0.5]` is the top-left quarter. Camera aspect follows it.
   */
  viewport: readonly [number, number, number, number];
  /** `viewport` and `scissor` are drawing-buffer pixels instead of fractions. Default false. */
  pixels?: boolean;
  /** Clip rectangle inside the viewport, same units. Default the viewport. */
  scissor?: readonly [number, number, number, number];
  /**
   * `color`: a `#rgb` or `#rrggbb` clear colour, or false to keep the colour below. `depth`: false keeps the depth. Default: the
   * first canvas view clears colour (the scene's `background`, else core's clear colour) and every view clears depth.
   */
  clear?: { color?: string | false; depth?: boolean };
  /**
   * Draw into these textures instead of the canvas; the caller owns them and recreates them after device loss.
   * `color`: 1 sample, any renderable colour format, RENDER_ATTACHMENT usage; with 4x MSAA core draws into its own 4x
   * texture of that format (kept per target size and format) and resolves into it, so edges are antialiased. The
   * texture holds display colour, as the canvas does. An `-srgb` format must name its non-srgb twin in `viewFormats`
   * (`rgba8unorm` for `rgba8unorm-srgb`): core draws through a view in that format, so the colour is encoded once,
   * the texture stores the same bytes as its twin would, and sampling it returns linear light.
   * `depth` (optional): the size of `color`, in the scene's depth format and sample count (`depth32float-stencil8`
   * when the device has that feature, else `depth32float`; 4 samples with 4x MSAA, else 1); core draws into it. Without
   * it core draws into its own depth. Other shapes throw TypeError. Several views may draw into one target: they stack
   * like canvas views (later ones keep the colour outside their rectangle).
   */
  target?: { color: GPUTexture; depth?: GPUTexture };
  /**
   * Layer mask: draw only meshes whose render layers (`setRenderLayers` in @margoengine/cameras/layers) share a bit
   * with it. Default the camera's mask (`setCameraLayers`), else every layer.
   */
  layers?: number;
  /** Stable id that effects key per-view history on (TAA, motion blur, water foam). Default the view's index. */
  id?: string;
  /** Scene to draw. Default `engine.scene`. */
  scene?: Scene;
}
/** What the engine passes to {@link Renderer.render} for one view: rectangles in pixels of the target. */
export interface ViewDraw {
  rect: readonly [number, number, number, number];
  scissor?: readonly [number, number, number, number];
  /** Layer mask in use; absent when every layer is drawn. */
  layers?: number;
  /** Position among the frame's views into the same destination (the canvas, or one target texture). */
  index: number;
  /** Number of the frame's views into that destination. */
  count: number;
  id: string;
  clear?: { color?: string | false; depth?: boolean };
  target?: { color: GPUTexture; depth?: GPUTexture };
}
/** What a render pipeline must match to draw in the canvas pass (`Engine.renderTarget`). */
export interface RenderTarget {
  format: GPUTextureFormat;
  depthFormat: GPUTextureFormat;
  samples: number;
}
/**
 * Backend contract the engine draws through: core's WebGPU renderer, or an `EngineOptions.fallback` such as WebGL2.
 * `add` sizes a geometry's instance storage (`capacity` instances), `render` draws one frame (`delta` in seconds), and
 * `onLost` reports device loss. `view` draws into that rectangle and keeps earlier views' color when `index` is not 0.
 * `add` on a geometry it already holds replaces its storage: the new storage is made first and the old freed after, so
 * a throw leaves the old storage in use and nothing new allocated.
 */
export interface Renderer {
  readonly backend: 'webgpu' | 'webgl2';
  readonly gpu?: GPUDevice;
  /** The canvas pass's formats and sample count; absent off WebGPU. */
  readonly target?: RenderTarget;
  onLost?: (error: Error) => void;
  add(geometry: Geometry, capacity: number): void;
  remove(geometry: Geometry): void;
  geometryBuffers?(geometry: Geometry): GeometryBuffers;
  render(
    camera: Camera,
    lighting: Lighting,
    batches: Iterable<Batch>,
    graph: FrameGraph,
    delta: number,
    view?: ViewDraw,
  ): void;
  dispose(unconfigure?: boolean): void;
}

type StartupOptions = Pick<EngineOptions, 'signal' | 'startupWarning' | 'startupTimeout' | 'powerPreference'>;
/**
 * One WebGPU startup step that a driver may never settle (several live WebGPU pages in one browser process stalled
 * requestDevice and pipeline compiles on an Intel Arc 140V, with no error): warns once after `startupWarning` ms,
 * rejects with a `timeout` MargoError naming the step after `startupTimeout` ms or with the reason when `signal`
 * aborts, and hands a result that arrives after that to `late` (a device is destroyed there, not leaked).
 */
const settle = <T>(
  step: Promise<T>,
  name: string,
  { signal, startupWarning: wait = 8e3, startupTimeout }: StartupOptions,
  late?: (value: T) => void,
) =>
  new Promise<T>((resolve, reject) => {
    let open = 1;
    const done = () => {
        clearTimeout(warn);
        clearTimeout(limit);
        signal?.removeEventListener('abort', abort);
      },
      fail = (error: unknown) => {
        open = 0;
        done();
        reject(error);
      },
      abort = () => fail(signal!.reason),
      warn = setTimeout(
        console.warn,
        wait,
        `Margo: still waiting for ${name} after ${wait / 1e3} s; see https://margoengine.com/errors#timeout`,
      ),
      limit = setTimeout(fail, startupTimeout ?? 3e4, fault('timeout', `WebGPU ${name} never settled`));
    signal?.aborted ? abort() : signal?.addEventListener('abort', abort);
    step.then((value) => {
      done();
      open ? resolve(value) : late?.(value);
    }, fail);
  });

export class GPURenderer implements Renderer {
  /**
   * `memory`: the loss is core's own rebuild after an allocation failed out of memory, to be reported once. Called from
   * device.lost, so a device lost before the hook was set (during startup or a restore, B3) still calls it.
   */
  set onLost(hook: (error: Error, memory?: boolean) => void) {
    this.device.lost.then((info) => {
      if (!this.disposed) hook(this.memory ?? fault('failed', `GPU lost: ${info.message}`, 'gpu-lost'), !!this.memory);
    });
  }
  get target(): RenderTarget {
    return {
      format: this.format,
      depthFormat: this.descriptor.depthStencil!.format,
      samples: this.descriptor.multisample!.count!,
    };
  }
  get gpu(): GPUDevice {
    return this.device;
  }
  readonly backend = 'webgpu';
  private readonly frame = new Float32Array(32);
  /** MSAA colour (4x only) and depth attachments by size: slot 0 for the canvas, 1 for target views. */
  private attachments: {
    width: number;
    height: number;
    format: GPUTextureFormat;
    textures: GPUTexture[];
    views: GPUTextureView[];
  }[] = [];
  /** The current draw's MSAA colour, which resolves into `resolveTarget`. */
  private msaa?: GPUTextureView;
  private resolveTarget?: GPUTextureView;
  private preserveMSAA = false;
  private cleared = false;
  private depthView?: GPUTextureView;
  /** A caller's view target depth: every pass stores it, since the caller reads it after the frame. */
  private keepDepth = false;
  private passDescriptor?: GPURenderPassDescriptor;
  private resolvePass?: GPURenderPassDescriptor;
  private readonly drawBatches: Batch[] = [];
  private readonly commands: GPUCommandBuffer[] = [];
  private passContext?: Extract<PassContext, { backend: 'webgpu' }>;
  private draw?: PassContext['draw'];
  /** Keep the multisample color for a later view instead of resolving it this submit. */
  private holdColor = false;
  private readonly clears = new Map<string, GPURenderPipeline>();
  private readonly bindings: GPUBindGroupEntry[] = [];
  private frameId = 0;
  /** The last uncaptured error that is not out of memory: the next frame throws it, once. */
  private failure?: Error;
  private memory?: Error;
  private deviceLost = false;
  private readonly resources = new Map<
    Geometry,
    {
      vertex: GPUBuffer;
      index: GPUBuffer;
      instance: GPUBuffer;
      frame: number;
      indirect?: GPUBuffer;
      command?: Uint32Array;
    }
  >();
  private readonly variants: [string, string, GPURenderPipeline][] = [];
  private readonly groups = new WeakMap<GPURenderPipeline, { bindings: GPUBindGroupEntry[]; group: GPUBindGroup }>();
  private readonly uniform: GPUBuffer;
  private readonly bindGroup: GPUBindGroup;
  private readonly culledGroup: GPUBindGroup;
  private disposed = false;

  static async create(
    canvas: HTMLCanvasElement,
    features: GPUFeatureName[] = [],
    samples: number = sceneSamples(),
    startup: StartupOptions = {},
    configure = true,
  ): Promise<GPURenderer> {
    const gpu = navigator.gpu,
      power = startup.powerPreference,
      adapter =
        gpu &&
        (await settle(
          // Unset: high-performance, except on Windows, where browsers ignore it and log a console warning.
          gpu.requestAdapter(
            power
              ? { powerPreference: power }
              : /Win/.test(navigator.userAgent)
                ? {}
                : { powerPreference: 'high-performance' },
          ),
          'requestAdapter',
          startup,
        ));
    if (!adapter) throw fault('unsupported', 'WebGPU adapter unavailable', 'webgpu');
    const limits = adapter.limits,
      device = await settle(
        adapter.requestDevice({
          // The adapter's own buffer limits, not WebGPU's 256 MiB / 128 MiB defaults: large meshes and instance counts.
          // Its sampled textures too, not the default 16: a PBR material with image lighting, clustered lights, shadows
          // and a lightmap needs 18 (an Arc 140V offers 48).
          requiredLimits: {
            maxSampledTexturesPerShaderStage: limits?.maxSampledTexturesPerShaderStage,
            maxTextureArrayLayers: limits?.maxTextureArrayLayers,
            maxBufferSize: limits?.maxBufferSize,
            maxStorageBufferBindingSize: limits?.maxStorageBufferBindingSize,
          },
          requiredFeatures: ['depth32float-stencil8' as GPUFeatureName, ...features].filter((feature) =>
            adapter.features.has(feature),
          ),
        }),
        'requestDevice',
        startup,
        (late) => late.destroy(),
      );
    try {
      const format = navigator.gpu.getPreferredCanvasFormat();
      const module = device.createShaderModule({ code: wgsl });
      const descriptor: GPURenderPipelineDescriptor = {
        layout: 'auto',
        vertex: {
          module,
          entryPoint: 'vertex',
          buffers: [
            {
              arrayStride: 24,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x3' },
              ],
            },
            {
              arrayStride: 96,
              stepMode: 'instance',
              attributes: Array.from({ length: 6 }, (_, i) => ({
                shaderLocation: i + 2,
                offset: i * 16,
                format: 'float32x4' as const,
              })),
            },
          ],
        },
        fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
        depthStencil: {
          format: device.features.has('depth32float-stencil8') ? 'depth32float-stencil8' : 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'greater-equal',
        },
        multisample: { count: samples },
      };
      const compile = 'createRenderPipelineAsync',
        pipeline = await settle(device.createRenderPipelineAsync(descriptor), compile, startup),
        culled = await settle(
          device.createRenderPipelineAsync({
            ...descriptor,
            primitive: { cullMode: 'back' },
            fragment: { ...descriptor.fragment!, constants: { C: 1 } },
          }),
          compile,
          startup,
        );
      const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
      if (!context) throw fault('unsupported', 'No WebGPU canvas', 'webgpu');
      const renderer = new GPURenderer(canvas, device, context, format, pipeline, descriptor, culled);
      if (configure) renderer.configure();
      return renderer;
    } catch (error) {
      device.destroy();
      throw error;
    }
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    private readonly format: GPUTextureFormat,
    private readonly pipeline: GPURenderPipeline,
    private readonly descriptor: GPURenderPipelineDescriptor,
    private readonly culled: GPURenderPipeline,
  ) {
    this.uniform = device.createBuffer({ size: 128, usage: 72 });
    this.bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniform } }],
    });
    this.culledGroup = device.createBindGroup({
      layout: culled.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniform } }],
    });
    device.lost.then(() => (this.deviceLost = true));
    // Firefox 161 stops every requestAnimationFrame of the page for good once a canvas presents two frames from a
    // destroyed device, and device.lost resolves frames after destroy() (KB-FF-DESTROYPRESENT1): whoever destroys this
    // device, the renderer draws no more frames on it from that call on.
    // It never collects a device that has an event listener either, destroyed or not, and makes at most 64 devices a
    // page: the listener below goes when the device is destroyed, or the 65th engine of a page cannot start
    // (KB-FF-DEVICEKEEP1). The controller serves as the listener's options: aborting its signal removes it.
    const destroy = device.destroy.bind(device);
    const listening = new AbortController();
    device.destroy = () => {
      this.deviceLost = true;
      listening.abort();
      destroy();
    };
    device.addEventListener(
      'uncapturederror',
      ({ error }) => {
        // An allocation made outside an error scope failed (KB6434a): the object is unusable and every frame that uses
        // it fails, so the device is rebuilt as after a loss, and the failure is reported once.
        if (this.memory) return;
        if (error instanceof GPUOutOfMemoryError) {
          this.memory = fault('failed', `GPU out of memory: ${error.message}`, 'gpu-lost');
          this.deviceLost = true;
          device.destroy();
        } else this.failure ??= fault('failed', error.message, 'gpu-lost');
      },
      listening,
    );
  }

  /** Moves the canvas to this device. It has no way back, so a restore does it after everything that can fail. */
  configure(): void {
    this.context.configure({ device: this.device, format: this.format });
  }

  add(geometry: Geometry, capacity: number): void {
    const buffers: GPUBuffer[] = [];
    try {
      const upload = (data: Float32Array | Uint32Array, usage: number) => {
        if (data.byteLength > this.device.limits.maxBufferSize) throw rangeError('GPU buffer limit', 'limits');
        const buffer = this.device.createBuffer({ size: data.byteLength, usage: usage | 8 });
        buffers.push(buffer);
        this.device.queue.writeBuffer(buffer, 0, data as Float32Array<ArrayBuffer>);
        return buffer;
      };
      const vertex = upload(geometry.vertices, 160),
        index = upload(geometry.indices, 144);
      if (capacity * 96 > this.device.limits.maxBufferSize) throw rangeError('GPU buffer limit', 'limits');
      const instance = this.device.createBuffer({
        size: capacity * 96,
        usage: 168,
      });
      buffers.push(instance);
      this.remove(geometry);
      this.resources.set(geometry, { vertex, index, instance, frame: -1 });
    } catch (error) {
      for (const buffer of buffers) buffer.destroy();
      throw error;
    }
  }
  remove(geometry: Geometry): void {
    const resource = this.resources.get(geometry);
    if (!resource) return;
    resource.vertex.destroy();
    resource.index.destroy();
    resource.instance.destroy();
    resource.indirect?.destroy();
    this.resources.delete(geometry);
  }
  geometryBuffers(geometry: Geometry): GeometryBuffers {
    const resource = this.resources.get(geometry);
    if (this.disposed || this.deviceLost || !resource) throw fault('state', 'Geometry unavailable', 'device-restore');
    return resource;
  }
  render(
    camera: Camera,
    lighting: Lighting,
    batches: readonly Batch[],
    graph: FrameGraph,
    delta: number,
    view?: ViewDraw,
  ): void {
    if (this.deviceLost || this.disposed) return;
    try {
      this.renderFrame(camera, lighting, batches, graph, delta, view);
    } catch (error) {
      // Not a loss, whatever its name (B2): an InvalidStateError or OperationError from a pass is a failure of that
      // call, reported like any other. A lost device says so through device.lost, which restores it.
      // A frame that throws threw the pending uncaptured error first, if there was one: that frame reports it, and no
      // later one does. Uncaptured errors arrive in a task of their own, never inside a frame, so none is lost here.
      this.failure = undefined;
      throw error;
    }
  }
  private renderFrame(
    camera: Camera,
    lighting: Lighting,
    batches: readonly Batch[],
    graph: FrameGraph,
    delta: number,
    view?: ViewDraw,
  ): void {
    if (this.failure) throw this.failure;
    const target = view?.target,
      { width, height } = target?.color ?? this.canvas,
      // An -srgb target is drawn through a view in its non-srgb twin format (WebGPU "createView()"): core's shader,
      // its clear colour and every package's pipeline write display colour, as on the canvas, and the attachment
      // would encode it a second time (KB-VIEW-SRGB1: #808080 stored 188). The bytes stored are the sRGB encoding.
      format = (target?.color.format.replace('-srgb', '') ?? this.format) as GPUTextureFormat,
      views = this.attach(+!!target, width, height, format),
      samples = this.descriptor.multisample!.count!,
      caller = target?.depth;
    if (target && (target.color.sampleCount > 1 || (caller && (caller.width !== width || caller.height !== height))))
      throw typeError('Invalid view target: use 1-sample colour', 'views');
    // Core draws into a caller depth directly, so it must match the scene's depth.
    if (caller && (caller.sampleCount !== samples || caller.format !== this.descriptor.depthStencil!.format))
      throw typeError('Invalid view depth: use the scene depth format and samples, or omit depth', 'views');
    this.frame.set(camera.matrix);
    this.frame.set(camera.position, 16);
    // The light's unit direction, normalized once here: shaders read it as is. A normalize of this uniform-only value
    // is evaluated by some drivers on two paths whose results differ by an ulp (ANGLE D3D11 on NVIDIA, depending on GPU
    // load), so identical frames could shade differently.
    this.frame.set(lighting.direction, 20);
    const k = Math.hypot(this.frame[20], this.frame[21], this.frame[22]);
    for (let i = 20; i < 23; i++) this.frame[i] /= k;
    this.frame.set(lighting.radiance, 24);
    this.frame.fill(1, 28, 31);
    if (lighting.ambient) this.frame.set(lighting.ambient, 28);
    this.device.queue.writeBuffer(this.uniform, 0, this.frame);
    // A frame drawn inside a package's draw comes before the render pass that clear was left for.
    this.passContext?.settle!();
    const stacked = !!view && view.index + 1 !== view.count;
    // A canvas view before the last keeps its multisample colour for the next one instead of resolving it.
    this.holdColor = stacked;
    const encoder = this.device.createCommandEncoder();
    this.frameId++;
    const drawBatches = this.drawBatches;
    // By index: the engine passes an array, and an iterator over it would be garbage every frame.
    for (let i = 0; i < batches.length; i++) drawBatches[i] = batches[i];
    drawBatches.length = batches.length;
    // WebGPU makes the twin view only of a texture that names the twin in viewFormats, which GPUTexture does not expose:
    // its refusal is reported as a coded error, thrown by the next frame in place of the raw one (KB-VIEW-SRGB-ERROR1).
    const twin = target && target.color.format !== format;
    if (twin) this.device.pushErrorScope('validation');
    this.resolveTarget = target?.color.createView({ format }) ?? this.context.getCurrentTexture().createView();
    if (twin)
      this.device.popErrorScope().then((error) => {
        if (error) this.failure = typeError(`Invalid view target: add viewFormats ['${format}']`, 'views');
      });
    this.msaa = views.length > 1 ? views[0] : undefined;
    const color = this.msaa ?? this.resolveTarget,
      depth = caller ? caller.createView() : views.at(-1)!;
    this.preserveMSAA = (graph.revision > 0 || stacked) && !!this.msaa;
    this.keepDepth = !!caller;
    this.depthView = depth;
    const context = (this.passContext ??= {
      backend: 'webgpu',
      draw: (options: DrawOptions = defaultDraw) => {
        const context = this.passContext!,
          // Taken by this draw alone (DrawOptions.snapshot), also when it ends early.
          snapshot = options.colorAttachments ? undefined : (options.snapshot ?? context.snapshot);
        context.snapshot = undefined;
        const viewRect = context.view?.viewport,
          viewport = options.viewport === undefined ? viewRect : options.viewport,
          scissor =
            options.scissor === undefined
              ? options.viewport === undefined
                ? (context.view?.scissor ?? viewRect)
                : undefined
              : options.scissor;
        validateRectangle(viewport, context.width, context.height);
        validateRectangle(scissor, context.width, context.height);
        let pipeline = options.pipeline ?? this.pipeline;
        const bindings = options.bindings ?? context.bindings;
        if (
          !options.pipeline &&
          (context.shader !== wgsl || context.format !== this.format || context.descriptor !== this.descriptor)
        ) {
          const key = context.descriptor.multisample?.count + context.format + context.descriptor.depthStencil?.format;
          pipeline = this.variant(context.shader, key, (module) => ({
            ...context.descriptor,
            vertex: { ...this.descriptor.vertex, module },
            fragment: { ...this.descriptor.fragment!, module, targets: [{ format: context.format }] },
          }));
        }
        let group = this.bindGroup;
        if (pipeline !== this.pipeline || bindings.length) {
          let cached = this.groups.get(pipeline);
          // An index loop, not some(): a closure per draw would be garbage every frame.
          let stale = !cached || cached.bindings.length !== bindings.length;
          for (let i = 0; !stale && i < bindings.length; i++) {
            const entry = bindings[i],
              previous = cached!.bindings[i],
              resource = entry.resource as GPUBufferBinding,
              old = previous.resource as GPUBufferBinding;
            stale =
              entry.binding !== previous.binding ||
              (resource.buffer
                ? resource.buffer !== old.buffer || resource.offset !== old.offset || resource.size !== old.size
                : resource !== old);
          }
          if (stale || !cached) {
            const group = this.device.createBindGroup({
              layout: pipeline.getBindGroupLayout(0),
              entries: [{ binding: 0, resource: { buffer: this.uniform } }, ...bindings],
            });
            cached = {
              bindings: bindings.map(({ binding, resource }) => ({
                binding,
                resource: (resource as GPUBufferBinding).buffer ? { ...resource } : resource,
              })),
              group,
            };
            this.groups.set(pipeline, cached);
          }
          group = cached.group;
        }
        const named = context.view?.clear?.color;
        const clearColor =
            options.clear ?? (named === false ? false : typeof named === 'string' || !context.view?.index),
          clearDepth = options.clearDepth ?? context.view?.clear?.depth ?? options.clear ?? true,
          // A capture's target (not this frame's own) takes the colour for its format: linear light on a float one,
          // so the display transform encodes it once (KB-CLEAR-CAPTURE1), core's own colour too (KB-CLEAR-DEFAULT1).
          tint = captureClearColor(
            named,
            context.color !== this.msaa && context.color !== this.resolveTarget && context.format,
          );
        const mode = rectangleClear(
          context.view ? (viewport ?? scissor) : undefined,
          context.width,
          context.height,
          !!clearColor,
          !!clearDepth,
          options.colorAttachments?.length ?? 0,
        );
        const descriptor = (this.passDescriptor ??= {
          colorAttachments: [{ view: context.color, clearValue: defaultClear, loadOp: 'clear', storeOp: 'store' }],
          depthStencilAttachment: {
            view: context.depth,
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        const attachments = descriptor.colorAttachments as GPURenderPassColorAttachment[],
          attachment = attachments[0],
          depth = descriptor.depthStencilAttachment!;
        attachment.view = context.color;
        attachment.loadOp = mode === 'attachment' && clearColor ? 'clear' : 'load';
        if (mode === 'attachment' && clearColor) attachment.clearValue = tint as GPUColor;
        depth.view = context.depth;
        depth.depthLoadOp = mode === 'attachment' && clearDepth ? 'clear' : 'load';
        // Later scene passes load MSAA color and depth until the final resolve, the only one such a frame needs.
        attachment.resolveTarget = context.color === this.msaa && !this.preserveMSAA ? this.resolveTarget : undefined;
        attachment.storeOp = attachment.resolveTarget ? 'discard' : 'store';
        depth.depthStoreOp = this.keepDepth ? 'store' : attachment.storeOp;
        attachments.length = 1;
        if (options.colorAttachments) attachments.push(...options.colorAttachments);
        const stencil = context.descriptor.depthStencil!.format.includes('stencil');
        depth.stencilClearValue = stencil ? (options.stencilClear ?? 0) : undefined;
        depth.stencilLoadOp = stencil
          ? mode === 'draw'
            ? 'load'
            : clearColor || options.stencilClear !== undefined
              ? 'clear'
              : 'load'
          : undefined;
        depth.stencilStoreOp = stencil ? depth.depthStoreOp : undefined;
        // A plugin's wrapper around draw may draw again, so only core's own draw is the pass's last.
        if (context.only && context.draw === this.draw) {
          // Nothing of core's to draw and a pass next that opens its own: one render pass instead of two, each of
          // which would store or reload the multisampled colour and depth (1,000 boxes: 0.034 -> 0.024 ms of GPU).
          if (context.joins && mode === 'attachment' && !drawBatches.some(drawable)) {
            this.cleared = true;
            return;
          }
          context.attach!(attachment, depth, true);
        }
        const pass = context.encoder.beginRenderPass(descriptor);
        if (viewport) pass.setViewport(...viewport, 0, 1);
        if (scissor) pass.setScissorRect(...scissor);
        if (mode === 'draw')
          clearDraw(this.device, this.clears, pass, {
            formats: [context.format],
            depthFormat: context.descriptor.depthStencil!.format,
            writeDepth: !!clearDepth,
            samples: context.descriptor.multisample?.count,
            writeColor: !!clearColor,
            tint,
          });
        let current: GPURenderPipeline | undefined;
        // A snapshot replays its bundle while the draw's bind group is the recorded one (each group belongs to one
        // pipeline: core's own, or the one `groups` holds it for); the loop below then only uploads. WebGPU "Bundles":
        // executeBundles keeps viewport and scissor and resets the rest.
        const replay = snapshot?.bundle && snapshot.group === group,
          target =
            snapshot && !replay
              ? this.device.createRenderBundleEncoder({
                  colorFormats: [context.format],
                  depthStencilFormat: context.descriptor.depthStencil!.format,
                  sampleCount: context.descriptor.multisample?.count,
                })
              : pass;
        // By index: an array iterator would be garbage every draw.
        for (let i = 0; i < drawBatches.length; i++) {
          const batch = drawBatches[i];
          if (drawable(batch)) {
            const p = pipeline === this.pipeline && !bindings.length && !batch.mask ? this.culled : pipeline;
            const resource = this.resources.get(batch.geometry)!;
            if (resource.frame !== this.frameId) this.upload(batch, resource, this.frameId);
            let args = batch.redirect?.args;
            if (!args && (options.indirect ?? context.indirect)) {
              args = resource.indirect ??= this.device.createBuffer({
                size: 20,
                usage: 264,
              });
              resource.command ??= new Uint32Array([batch.geometry.indices.length, 0, 0, 0, 0]);
              if (resource.command[1] !== batch.count) {
                resource.command[1] = batch.count;
                this.device.queue.writeBuffer(args, 0, resource.command as Uint32Array<ArrayBuffer>);
              }
            }
            if (!replay) {
              if (p !== current) {
                current = p;
                target.setPipeline(p);
                target.setBindGroup(0, p === pipeline ? group : this.culledGroup);
              }
              target.setVertexBuffer(0, resource.vertex);
              target.setVertexBuffer(1, batch.redirect?.instances ?? resource.instance);
              target.setIndexBuffer(resource.index, 'uint32');
              const draws = (batch.redirect && batch.draws) || 1;
              if (!args) target.drawIndexed(batch.geometry.indices.length, batch.count);
              else if (batch.redirect && batch.multi && target === pass)
                (
                  pass as GPURenderPassEncoder & { multiDrawIndexedIndirect(b: GPUBuffer, o: number, n: number): void }
                ).multiDrawIndexedIndirect(args, 0, draws);
              else for (let d = 0; d < draws; d++) target.drawIndexedIndirect(args, d * 20);
            }
          }
        }
        if (snapshot) {
          if (!replay) {
            snapshot.bundle = (target as GPURenderBundleEncoder).finish();
            snapshot.group = group;
          }
          pass.executeBundles([snapshot.bundle!]);
        }
        pass.end();
      },
      attach: (color: GPURenderPassColorAttachment, depth: GPURenderPassDepthStencilAttachment, last: boolean) => {
        if (this.cleared) {
          const source = (this.passDescriptor!.colorAttachments as GPURenderPassColorAttachment[])[0],
            target = this.passDescriptor!.depthStencilAttachment!;
          this.cleared = false;
          color.loadOp = source.loadOp;
          color.clearValue = source.clearValue;
          depth.depthLoadOp = target.depthLoadOp;
          depth.depthClearValue = target.depthClearValue;
          if (target.stencilLoadOp) {
            depth.stencilReadOnly = undefined;
            depth.stencilLoadOp = target.stencilLoadOp;
            depth.stencilClearValue = target.stencilClearValue;
            depth.stencilStoreOp = 'store';
          }
        }
        if (
          !last ||
          !this.passContext!.last ||
          !this.preserveMSAA ||
          this.holdColor ||
          color.view !== this.msaa ||
          depth.view !== this.depthView
        )
          return;
        color.resolveTarget = this.resolveTarget;
        color.storeOp = 'discard';
        depth.depthStoreOp = this.keepDepth ? 'store' : 'discard';
        if (depth.stencilStoreOp) depth.stencilStoreOp = depth.depthStoreOp;
        this.preserveMSAA = false;
      },
      settle: () => {
        if (!this.cleared) return;
        this.cleared = false;
        this.passContext!.encoder.beginRenderPass(this.passDescriptor!).end();
      },
    } as Extract<PassContext, { backend: 'webgpu' }>);
    // Field by field: an object literal to Object.assign from would be garbage every frame.
    context.batches = drawBatches;
    context.draw = this.draw ??= context.draw;
    context.descriptor = this.descriptor;
    context.device = this.device;
    context.encoder = encoder;
    context.color = color;
    context.depth = depth;
    context.camera = camera;
    context.view = view && {
      id: view.id,
      camera,
      viewport: view.rect,
      scissor: view.scissor,
      index: view.index,
      count: view.count,
      clear: view.clear,
      layers: view.layers,
      target: view.target,
    };
    context.width = width;
    context.height = height;
    context.delta = delta;
    context.format = format;
    context.shader = wgsl;
    context.bindings = this.bindings;
    context.indirect = false;
    // Emptied by pop, which keeps the array's storage: length = 0 drops it, so the plugins' pushes reallocate it.
    while (this.bindings.length) this.bindings.pop();
    graph.execute(context);
    if (!this.deviceLost && !this.disposed) {
      if (this.preserveMSAA && !this.holdColor) {
        // One descriptor, updated: a new one every frame would be garbage.
        const resolve = (this.resolvePass ??= {
            colorAttachments: [{ view: color, loadOp: 'load', storeOp: 'store' }],
            depthStencilAttachment: { view: depth, depthLoadOp: 'load', stencilReadOnly: true },
          }),
          attachment = (resolve.colorAttachments as GPURenderPassColorAttachment[])[0];
        attachment.view = color;
        attachment.resolveTarget = this.resolveTarget;
        attachment.storeOp = stacked ? 'store' : 'discard';
        resolve.depthStencilAttachment!.view = depth;
        resolve.depthStencilAttachment!.depthStoreOp = stacked || caller ? 'store' : 'discard';
        encoder.beginRenderPass(resolve).end();
      }
      this.commands[0] = encoder.finish();
      this.device.queue.submit(this.commands);
    }
  }
  /** Colour (4x only) and depth attachments of one size and colour format: slot 0 the canvas, 1 target views. */
  private attach(slot: number, width: number, height: number, format: GPUTextureFormat): GPUTextureView[] {
    let set = this.attachments[slot];
    if (!set || set.width !== width || set.height !== height || set.format !== format) {
      for (const texture of set?.textures ?? []) texture.destroy();
      set = this.attachments[slot] = { width, height, format, textures: [], views: [] };
      for (const each of [format, this.descriptor.depthStencil!.format].slice(
        this.descriptor.multisample!.count === 4 ? 0 : 1,
      )) {
        const texture = this.device.createTexture({
          size: [width, height],
          sampleCount: this.descriptor.multisample!.count,
          format: each,
          usage: 16,
        });
        set.textures.push(texture);
        set.views.push(texture.createView());
      }
    }
    return set.views;
  }
  /** Uploads the batch's changed rows (all of them into a buffer not yet written), marked as `frame`'s. */
  private upload(batch: Batch, resource: { instance: GPUBuffer; frame: number }, frame: number): void {
    uploadRows(this.device.queue, resource.instance, batch, resource.frame < 0);
    resource.frame = frame;
  }
  /**
   * The cached pipeline for shader text and key (draw variants, and pick pipelines with key ''), made on first use.
   * Shader source stays a separate field: hashing a concatenated key would flatten the whole string on every draw.
   */
  private variant(
    code: string,
    key: string,
    descriptor: (module: GPUShaderModule) => GPURenderPipelineDescriptor,
  ): GPURenderPipeline {
    for (let i = 0; i < this.variants.length; i++)
      if (this.variants[i][0] === code && this.variants[i][1] === key) return this.variants[i][2];
    if (this.variants.length >= 64) throw rangeError('Shader limit: 64', 'limits');
    const pipeline = this.device.createRenderPipeline(descriptor(this.device.createShaderModule({ code })));
    this.variants.push([code, key, pipeline]);
    return pipeline;
  }
  async pick(
    camera: Camera,
    lighting: Lighting,
    batches: Iterable<Batch>,
    graph: FrameGraph,
    x: number,
    y: number,
    span?: readonly [number, number],
  ): Promise<number | null> {
    if (this.deviceLost || this.disposed) return null;
    let color: GPUTexture | undefined,
      depth: GPUTexture | undefined,
      read: GPUBuffer | undefined,
      uniform: GPUBuffer | undefined;
    try {
      const device = this.device;
      color = device.createTexture({
        size: [1, 1],
        format: 'r32uint',
        usage: 17,
      });
      depth = device.createTexture({ size: [1, 1], format: 'depth32float', usage: 16 });
      read = device.createBuffer({ size: 4, usage: 9 });
      const matrix = camera.matrix.slice(),
        sw = span?.[0] ?? this.canvas.width,
        sh = span?.[1] ?? this.canvas.height,
        nx = (2 * (Math.floor(x) + 0.5)) / sw - 1,
        ny = 1 - (2 * (Math.floor(y) + 0.5)) / sh;
      for (let c = 0; c < 4; c++) {
        matrix[c * 4] = (camera.matrix[c * 4] - nx * camera.matrix[c * 4 + 3]) * sw;
        matrix[c * 4 + 1] = (camera.matrix[c * 4 + 1] - ny * camera.matrix[c * 4 + 3]) * sh;
      }
      const frame = new Float32Array(32);
      frame.set(matrix);
      frame.set(camera.position, 16);
      // The pick shader drops all shading, so the light is never read here.
      frame.set(lighting.direction, 20);
      frame.set(lighting.radiance, 24);
      frame.fill(1, 28, 31);
      if (lighting.ambient) frame.set(lighting.ambient, 28);
      uniform = device.createBuffer({ size: 128, usage: 72 });
      device.queue.writeBuffer(uniform, 0, frame);
      // Reuse shader pass hooks for fragment clipping; caps and FX draws are suppressed.
      const encoder = device.createCommandEncoder(),
        context: Extract<PassContext, { backend: 'webgpu' }> = {
          backend: 'webgpu',
          device,
          encoder,
          color: color.createView(),
          depth: depth.createView(),
          camera,
          width: this.canvas.width,
          height: this.canvas.height,
          delta: 0,
          format: this.format,
          shader: wgsl,
          bindings: [],
          indirect: false,
          descriptor: this.descriptor,
          draw: () => {},
        };
      graph.prepare(context);
      const code = context.shader
        .replace('@location(3) material:vec4f', '@location(3) material:vec4f,@location(4) @interpolate(flat) id:u32')
        .replace('o.color=i.color.rgb', 'o.id=u32(i.factors.w)+1u;o.color=i.color.rgb')
        .replace('->@location(0) vec4f {', '->@location(0) u32 {')
        .replace(/let n=normalize\(i.normal\)[\s\S]*$/, 'return i.id;\n}');
      // Cached like draw variants: compiling a pick pipeline every call cost about 3 ms a pick.
      const pipeline = this.variant(code, '', (module) => ({
          ...this.descriptor,
          multisample: { count: 1 },
          vertex: { ...this.descriptor.vertex, module },
          fragment: { module, entryPoint: 'fragment', targets: [{ format: 'r32uint' }] },
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal' },
        })),
        group = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: uniform } }, ...context.bindings],
        });
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          // Ids are written one up over a clear of 0: Firefox 157 clears an r32uint target through float32, so a clear
          // of 0xffffffff came back 0 and every empty pixel picked mesh 0.
          { view: color.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
        ],
        depthStencilAttachment: {
          view: depth.createView(),
          depthClearValue: 0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      for (const batch of batches)
        if (batch.count) {
          const r = this.resources.get(batch.geometry)!;
          // Only the changed rows, as a frame does (rewriting every instance cost each pick 960 KB for 10k meshes); the
          // next frame then has nothing left to upload. Before the first frame, frameId - 1 is -1: upload all again.
          this.upload(batch, r, this.frameId - 1);
          pass.setVertexBuffer(0, r.vertex);
          pass.setVertexBuffer(1, r.instance);
          pass.setIndexBuffer(r.index, 'uint32');
          pass.drawIndexed(batch.geometry.indices.length, batch.count);
        }
      pass.end();
      if (this.deviceLost || this.disposed) return null;
      encoder.copyTextureToBuffer({ texture: color }, { buffer: read }, [1, 1]);
      device.queue.submit([encoder.finish()]);
      // A device lost during the readback rejects the map: nothing was picked.
      if (
        !(await read.mapAsync(1).then(
          () => 1,
          (error) => {
            if (this.deviceLost || this.disposed) return 0;
            throw error;
          },
        ))
      )
        return null;
      const id = new Uint32Array(read.getMappedRange())[0];
      read.unmap();
      return id === 0 ? null : id - 1;
    } finally {
      uniform?.destroy();
      color?.destroy();
      depth?.destroy();
      read?.destroy();
    }
  }
  dispose(unconfigure = true): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const geometry of this.resources.keys()) this.remove(geometry);
    for (const set of this.attachments) for (const texture of set?.textures ?? []) texture.destroy();
    this.uniform.destroy();
    if (unconfigure) this.context.unconfigure();
    this.device.destroy();
  }
}
