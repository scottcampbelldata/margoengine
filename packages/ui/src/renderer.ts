/// <reference lib="esnext.disposable" preserve="true" />
import type { EngineKernel } from '@margoengine/core';
import type { Engine, EnginePlugin, FrameGraph, PassContext } from '@margoengine/core/extension';
import { fault, rangeError, typeError } from '../../shared/errors.js';
import { overlayPass } from '../../shared/pass.js';
import { UiPainter } from './painter.js';
import { attachInput, type AttachOptions, type Detach } from './dom.js';
import { attachMirror, type MirrorOptions } from './mirror.js';
import type { Ui } from './ui.js';
import type { DrawList } from './draw.js';
import type { GlUiPainter } from './gl.js';

type GpuContext = Extract<PassContext, { backend: 'webgpu' }>;
type GlContext = Extract<PassContext, { backend: 'webgl2' }>;
type GlModule = typeof import('./gl-load.js');

/** Options for {@link UiRenderer}. */
export interface UiRendererOptions {
  /** Plugin name, unique per engine. Default `'ui'`. */
  name?: string;
  /** Frame graph order. Default 1000: after the scene and post-processing, so the UI is never tone mapped or blurred. */
  order?: number;
  /** SDF atlas page size in texels. Default 1024. */
  atlasSize?: number;
  /** Colour (emoji) atlas page size in texels. Default 512. */
  colorAtlasSize?: number;
  /** Page limit per atlas. Default 16. */
  maxPages?: number;
  /**
   * Connect the engine's canvas to the UI (pointer, touch, wheel and keyboard; see {@link attachInput}). Pass false to
   * do it yourself, or options for `attachInput`. Default true.
   */
  input?: boolean | AttachOptions;
  /**
   * Mirror the UI into the DOM for screen readers (see {@link attachMirror}). Pass false to leave it out, or options. Default
   * true: the interface is accessible with no setup.
   */
  mirror?: boolean | MirrorOptions;
  /**
   * Draw nothing over the frame and give the UI only through {@link UiRenderer.renderLayer}, for a tool that lays the UI
   * over the finished picture itself, such as a supersampled render that takes its frame down to the output size first
   * (text and panels drawn into the big frame would pass through that filter). Settable later as `renderer.layer`.
   * Default false.
   */
  layer?: boolean;
}

/**
 * The UI as its own picture ({@link UiRenderer.renderLayer}): `width` x `height` RGBA bytes, row 0 at the top, colour
 * premultiplied by alpha and sRGB coded as an 8-bit canvas holds it. Over a frame `f` of the same size, also sRGB coded,
 * the UI's picture is `rgb + (1 - a) * f` (Porter and Duff's over), which is what the renderer's own pass blends over an
 * 8-bit canvas.
 */
export interface UiLayer {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/**
 * Engine plugin that draws a {@link Ui} over the finished frame, in the engine's own render pass: rounded rectangles
 * and signed distance field text from the text package, in device pixels, so it works in fullscreen and in exported
 * games with no DOM involved. It also steps the UI each frame (`ui.update`) and keeps its size in step with the canvas.
 * On core's WebGL2 preview backend it draws the same rectangles and text with WebGL2 (its code loads on first use, so
 * the UI shows from the first frame after that load).
 *
 * @example
 * const ui = new Ui();
 * UiRenderer.attach(engine, ui);
 */
export class UiRenderer implements EnginePlugin {
  readonly name: string;
  readonly order: number;
  /** Counts for the latest frame. */
  readonly stats = { rects: 0, glyphs: 0, drawCalls: 0, uploads: 0 };
  private engine?: Engine;
  private device?: GPUDevice;
  private readonly painter: UiPainter;
  private readonly descriptor = overlayPass();
  private readonly options: Required<Omit<UiRendererOptions, 'name' | 'order' | 'input' | 'mirror' | 'layer'>>;
  private readonly inputOptions: AttachOptions | false;
  private readonly mirrorOptions: MirrorOptions | false;
  private gl?: GlModule;
  private glPainter?: GlUiPainter;
  private detach?: Detach;
  private detachMirror?: Detach;
  private disposed = false;
  /** Draw nothing over the frame: the UI is read with {@link UiRenderer.renderLayer} (`UiRendererOptions.layer`). */
  layer: boolean;
  /** The size in CSS pixels the last frame laid the UI out at, which {@link UiRenderer.renderLayer} keeps. */
  private laidOut?: [number, number, number];

  /** Same as `engine.use(new UiRenderer(ui, options))`; returns the renderer. */
  static attach(engine: EngineKernel, ui: Ui, options?: UiRendererOptions): UiRenderer {
    const value = new UiRenderer(ui, options);
    engine.use(value);
    return value;
  }

  /**
   * @throws TypeError for a missing `ui`, an empty name or a non-finite order.
   * @throws RangeError for an atlas size under 64 texels or a page limit that is not a positive integer.
   */
  constructor(
    readonly ui: Ui,
    options: UiRendererOptions = {},
  ) {
    if (!ui || typeof ui.draw !== 'function') throw typeError('UiRenderer needs a Ui: new UiRenderer(new Ui())', 'ui');
    this.name = options.name ?? 'ui';
    this.order = options.order ?? 1000;
    if (!this.name || typeof this.name !== 'string' || !Number.isFinite(this.order))
      throw typeError('Invalid UiRenderer options', 'ui');
    this.inputOptions = options.input === false ? false : options.input === true || !options.input ? {} : options.input;
    this.mirrorOptions =
      options.mirror === false ? false : options.mirror === true || !options.mirror ? {} : options.mirror;
    this.options = {
      atlasSize: options.atlasSize ?? 1024,
      colorAtlasSize: options.colorAtlasSize ?? 512,
      maxPages: options.maxPages ?? 16,
    };
    for (const value of Object.values(this.options))
      if (!Number.isInteger(value) || value < 1)
        throw rangeError('Atlas sizes and page limits must be positive integers', 'ui');
    if (this.options.atlasSize < 64 || this.options.colorAtlasSize < 64)
      throw rangeError('Atlas pages must be at least 64 texels', 'ui');
    this.layer = options.layer === true;
    this.painter = new UiPainter(this.options, this.stats);
  }

  setup(engine: Engine): void {
    this.engine = engine;
    const canvas = (engine as unknown as { canvas?: HTMLElement }).canvas;
    // A headless canvas (Node, `@margoengine/headless`) has no pointer events and no document to hold the mirror: the
    // UI draws without them, as with `input: false, mirror: false`.
    if (this.inputOptions && canvas && !this.detach && typeof canvas.addEventListener === 'function')
      this.detach = attachInput(this.ui, canvas, this.inputOptions);
    if (this.mirrorOptions && canvas && !this.detachMirror && canvas.ownerDocument)
      this.detachMirror = attachMirror(this.ui, canvas, this.mirrorOptions);
    if (engine.backend !== 'webgpu' || !engine.gpu) {
      if (!this.gl)
        void import('./gl-load.js').then((module) => {
          if (!this.disposed) this.gl = module;
        });
      return;
    }
    this.painter.setup((this.device = engine.gpu));
  }

  registerPasses(graph: FrameGraph): void {
    graph.add({ name: `${this.name}:draw`, order: this.order, execute: this.execute });
  }

  /** Seconds of frame updates the renderer has run. */
  get time(): number {
    return this.elapsed;
  }
  /**
   * Runs `ui.update(delta)` (transitions, toasts, tooltips, the caret blink), all CPU, without drawing. Each frame
   * update runs it, so `seek` from `@margoengine/cutscene/seek` replays it exactly.
   */
  advanceTime(delta: number): void {
    if (this.disposed) return;
    this.ui.update(delta);
    this.elapsed += delta;
  }
  onPreUpdate(delta: number): void {
    this.advanceTime(delta);
  }
  private elapsed = 0;

  private readonly execute = (context: PassContext): void => {
    this.stats.rects = this.stats.glyphs = this.stats.drawCalls = this.stats.uploads = 0;
    const view = context.view;
    if (view && view.index !== view.count - 1) return;
    if (context.backend === 'webgl2') return this.drawGl(context);
    if (!this.device || !this.engine || context.device !== this.device) return;
    this.draw(context);
  };

  /** Lays the UI out for a frame of `width` x `height` device pixels: the canvas's CSS size times the pixel ratio. */
  private layOut(width: number, height: number): void {
    const ratio = this.pixelRatio(width);
    this.laidOut = [width / ratio, height / ratio, ratio];
    this.ui.resize(width / ratio, height / ratio, ratio);
  }

  private draw(context: GpuContext): void {
    // The drawing buffer is the canvas in device pixels; the UI works in CSS pixels times the pixel ratio.
    this.layOut(context.width, context.height);
    if (this.layer || !this.painter.prepare(this.ui.draw())) return;
    this.descriptor.colorAttachments[0].view = context.color;
    this.descriptor.depthStencilAttachment.view = context.depth;
    const pass = context.encoder.beginRenderPass(this.descriptor);
    this.painter.encode(pass, {
      width: context.width,
      height: context.height,
      format: context.format,
      depthFormat: context.descriptor.depthStencil!.format,
      samples: context.descriptor.multisample?.count ?? 1,
    });
    pass.end();
  }

  /** The WebGL2 path: the same draw list over the finished frame in the default framebuffer. */
  private drawGl(context: GlContext): void {
    if (!this.gl || !this.engine || context.gl.isContextLost()) return;
    if (this.glPainter?.gl !== context.gl) {
      this.glPainter?.dispose();
      this.glPainter = this.gl.glPainter(context.gl, this.options, this.stats);
    }
    this.layOut(context.width, context.height);
    if (!this.layer) this.glPainter.draw(this.ui.draw(), context.width, context.height);
  }

  /**
   * The UI as its own picture of `width` x `height` device pixels ({@link UiLayer}), cleared to transparent: laid out at
   * the CSS size of the last frame (the canvas's CSS size before the first), so a layer at the canvas's size is the
   * canvas's UI and one at half its size is the same UI at half the pixels, not a UI laid out again for a smaller
   * screen. Text is drawn from its signed distance fields at the layer's own size. With
   * {@link UiRendererOptions.layer} the frame holds no UI and a tool lays this over it.
   *
   * @example
   * const renderer = UiRenderer.attach(engine, ui, { layer: true });
   * engine.render(1 / 60);
   * const { rgba } = await renderer.renderLayer(1920, 1080);
   * @throws RangeError for a size that is not a whole number of pixels from 1 to the GPU's texture limit.
   * @throws Error before the first frame (no GPU device or WebGL2 painter yet) or after dispose.
   * @throws DOMException `AbortError` when `signal` aborts.
   */
  async renderLayer(width: number, height: number, options: { signal?: AbortSignal } = {}): Promise<UiLayer> {
    const { signal } = options;
    signal?.throwIfAborted();
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
      throw rangeError(`A UI layer is a whole number of pixels a side, not ${width} x ${height}`, 'ui');
    if (this.disposed) throw fault('disposed', 'renderLayer on a disposed UiRenderer', 'ui');
    const frame = this.laidOut,
      [cssWidth, cssHeight] = frame ?? this.cssSize(width, height);
    this.ui.resize(cssWidth, cssHeight, width / cssWidth);
    const list = this.ui.draw();
    let layer: Promise<UiLayer> | UiLayer;
    try {
      // Both paths upload the draw list before they return or first wait.
      if (this.device) layer = this.layerGpu(this.device, list, width, height);
      else if (this.glPainter && !this.glPainter.gl.isContextLost())
        layer = this.layerGl(this.glPainter, list, width, height);
      else
        throw fault(
          'state',
          'renderLayer needs a drawn frame first: the renderer has no GPU device or WebGL2 painter yet',
          'ui',
        );
    } finally {
      // The frame's own layout again, so pointer input and the next frame see the canvas's pixels.
      if (frame) this.ui.resize(frame[0], frame[1], frame[2]);
    }
    const result = await layer;
    signal?.throwIfAborted();
    return result;
  }

  private async layerGpu(device: GPUDevice, list: DrawList, width: number, height: number): Promise<UiLayer> {
    const max = device.limits.maxTextureDimension2D;
    if (width > max || height > max)
      throw rangeError(
        `A UI layer of ${width} x ${height} pixels does not fit this GPU, whose limit is ${max} a side`,
        'ui',
      );
    // rgba8unorm holds what the frame pass writes on an 8-bit canvas: sRGB coded values, blended as they are.
    const texture = device.createTexture({ size: [width, height], format: 'rgba8unorm', usage: 0x10 | 0x01 }),
      bytesPerRow = Math.ceil((width * 4) / 256) * 256,
      buffer = device.createBuffer({ size: bytesPerRow * height, usage: 0x01 | 0x08 }),
      encoder = device.createCommandEncoder(),
      pass = encoder.beginRenderPass({
        colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
      });
    if (this.painter.prepare(list)) this.painter.encode(pass, { width, height, format: 'rgba8unorm', samples: 1 });
    pass.end();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    try {
      await buffer.mapAsync(1);
      const bytes = new Uint8Array(buffer.getMappedRange()),
        rgba = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++)
        rgba.set(bytes.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
      buffer.unmap();
      return { width, height, rgba };
    } finally {
      buffer.destroy();
      texture.destroy();
    }
  }

  private layerGl(painter: GlUiPainter, list: DrawList, width: number, height: number): UiLayer {
    const gl = painter.gl,
      max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (width > max || height > max)
      throw rangeError(
        `A UI layer of ${width} x ${height} pixels does not fit this GPU, whose limit is ${max} a side`,
        'ui',
      );
    const texture = gl.createTexture(),
      framebuffer = gl.createFramebuffer();
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      painter.draw(list, width, height, framebuffer);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      const pixels = new Uint8Array(width * height * 4),
        rgba = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      // readPixels gives rows bottom up.
      for (let y = 0; y < height; y++)
        rgba.set(pixels.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
      return { width, height, rgba };
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
    }
  }

  /** The canvas's CSS size, or a frame of `width` x `height` at the browser's pixel ratio when it has none. */
  private cssSize(width: number, height: number): [number, number] {
    const canvas = (this.engine as unknown as { canvas?: HTMLCanvasElement }).canvas;
    if (canvas?.clientWidth && canvas.clientHeight) return [canvas.clientWidth, canvas.clientHeight];
    const ratio = globalThis.devicePixelRatio ?? 1;
    return [width / ratio, height / ratio];
  }

  /** Device pixels per CSS pixel: the drawing buffer's width over the canvas's CSS width. */
  private pixelRatio(width: number): number {
    const canvas = (this.engine as unknown as { canvas?: HTMLCanvasElement }).canvas,
      cssWidth = canvas?.clientWidth || 0;
    return cssWidth > 0 ? width / cssWidth : (globalThis.devicePixelRatio ?? 1);
  }

  onDeviceRestored(engine: Engine): void {
    // A restored WebGL2 context is a new set of objects: the painter is made again on the next frame.
    this.glPainter = undefined;
    this.painter.release(false);
    this.device = undefined;
    this.setup(engine);
  }

  /** Release every GPU resource, atlases included. The `Ui` is not disposed. */
  dispose(): void {
    const engine = this.engine;
    this.disposed = true;
    this.detach?.();
    this.detach = undefined;
    this.detachMirror?.();
    this.detachMirror = undefined;
    this.painter.release(true);
    if (this.glPainter && !this.glPainter.gl.isContextLost()) this.glPainter.dispose();
    this.glPainter = this.gl = undefined;
    this.device = undefined;
    this.engine = undefined;
    // Disposing directly also leaves the engine: a registered renderer without a device would run on the next frame.
    engine?.sceneOf(this)?.removePlugin(this.name);
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol.for('Symbol.dispose')) as symbol](): void {
    this.dispose();
  }
}
