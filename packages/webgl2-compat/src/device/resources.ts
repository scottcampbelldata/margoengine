/// <reference lib="esnext.disposable" preserve="true" />
// Buffers, textures, views, samplers, bind groups and shader modules of the compatibility device (W3C WebGPU
// specification sections 5 to 8), on WebGL2 objects. Buffers keep a CPU shadow copy where WebGPU reads them on the CPU
// (mapping, indirect arguments) or where WebGL forbids a binding (an index buffer is never also a vertex buffer in
// WebGL, so a buffer with both usages has two GL buffers kept equal).
import { checkWGSL, WGSLError } from '../wgsl.js';
import { SourceMap } from '../wgsl/errors.js';
import type { IRModule } from '../wgsl/ir.js';
import { type FormatInfo, FORMATS, hasDepth } from './formats.js';
import type { CompatDevice } from './device.js';
import { nextGPUTask } from './tasks.js';

/** WebGPU buffer usage bits. */
const BufferUsage = {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
} as const;
/** WebGPU texture usage bits. */
export const TextureUsage = {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
} as const;

let nextId = 1;
/** A small unique id for cache keys. */
const id = (): number => nextId++;

/**
 * A buffer, texture or query set that commands and queue writes use. WebGPU refuses work on one from the moment its
 * destroy() is called (`released`), though the layer frees its GL objects only after the work queued before it.
 */
export interface Usable {
  readonly released: boolean;
  readonly label: string;
}
/** What a command buffer uses: resources, and the lists its bind groups and render bundles share (one push each). */
export type Uses = (Usable | readonly Usable[])[];
/** The first destroyed resource in `uses`, else null. */
export function destroyedUse(uses: Uses, length = uses.length): Usable | null {
  for (let i = 0; i < length; i++) {
    const u = uses[i];
    if (Array.isArray(u)) {
      for (let k = 0; k < u.length; k++) if ((u as readonly Usable[])[k].released) return (u as readonly Usable[])[k];
    } else if ((u as Usable).released) return u as Usable;
  }
  return null;
}

/**
 * A write to a buffer that waits for the GPU: a texture readback (a pixel buffer behind a fence, which may be forced
 * at the cost of a stall), occlusion query results (never forced: WebGL2 makes them available only in a later task),
 * or a write queued behind one of those so that writes land in submission order.
 */
type Readback = {
  ready(): boolean;
  /** True when apply() may run before ready() (a stall, counted). */
  readonly forcible: boolean;
  apply(): void;
  /**
   * Frees what the write holds without applying it (its pixel pack buffer and fence, or its held queries): the buffer
   * was destroyed first. Before 2026-11-12 a buffer destroyed with a copy from a texture still waiting kept that copy's
   * pixel pack buffer and fence for the life of the context.
   */
  discard?(): void;
};

/** The largest ArrayBuffer a buffer keeps its last write window of (the staging arrays of a frame loop are far smaller). */
const MAX_KEPT_WINDOW = 8 << 20;

/** A GPUBuffer on WebGL2. */
export class CompatBuffer {
  readonly id = id();
  label: string;
  readonly size: number;
  readonly usage: number;
  /**
   * GL buffer for every binding but the index binding (vertex, uniform, copies, pixel transfers), as it is: it may be
   * behind the data texture after a compute write (see `gl`).
   */
  readonly raw: WebGLBuffer | null;
  /**
   * The GL buffer, brought up to date first. A compute write lands in the data texture only (storage reads use that), and
   * the GL buffer is copied from it when something reads the GL buffer itself: before 2026-11-12 every compute write was
   * read back into it at once, and each draw's bind group copied it into its own texture again (AMD GPU hunt row 34).
   */
  get gl(): WebGLBuffer | null {
    this.drain();
    if (this.packPending) this.pack();
    return this.raw;
  }
  /** The data texture holds a compute write the GL buffer does not have yet (`gl` copies it over). */
  private packPending = false;
  /** GL element buffer, for the index usage, as it is: a write may still wait in `readbacks` (see `drain`). */
  readonly element: WebGLBuffer | null;
  /** CPU copy; current when `shadowValid`. */
  readonly shadow: Uint8Array | null;
  shadowValid = true;
  mapState: 'unmapped' | 'pending' | 'mapped' = 'unmapped';
  private mapMode = 0;
  private ranges: { offset: number; data: ArrayBuffer }[] = [];
  /** The mapped byte range [start, end) of mapAsync or mappedAtCreation; getMappedRange reads only inside it. */
  private mapped = [0, 0];
  readonly readbacks: Readback[] = [];
  /** Bumped by every change of the contents, so the data texture knows when to refresh. */
  version = 0;
  /**
   * The RGBA32UI texture shaders read the buffer through as a storage buffer (WebGL2 has none): one 16-byte row per
   * texel, `1 << shift` texels wide; refreshed from the GL buffer on the GPU when the contents changed.
   */
  private data: { texture: WebGLTexture; shift: number; version: number; fbo: WebGLFramebuffer | null } | null = null;
  /** @internal GPU objects the compute runtime keeps for this buffer (its word texture), freed with it. */
  computeState: { destroy(): void } | null = null;
  /** destroy() was called (see Usable); `destroyed` follows once its GL objects are freed. */
  released = false;
  destroyed = false;

  constructor(
    readonly device: CompatDevice,
    descriptor: GPUBufferDescriptor,
  ) {
    const { size, usage } = descriptor;
    if (!Number.isSafeInteger(size) || size < 0) throw new TypeError('GPUBuffer size must be a whole number of bytes');
    this.size = size;
    this.usage = usage;
    this.label = descriptor.label ?? '';
    const most = device.limits.maxBufferSize;
    if (size > most) {
      // WebGPU: a validation error and an invalid buffer that holds nothing; mapped at creation, a RangeError.
      if (descriptor.mappedAtCreation)
        throw new RangeError(`A buffer mapped at creation is limited to ${most} bytes; pass a smaller size`);
      device.validationError(
        `createBuffer${this.label ? ` '${this.label}'` : ''}: ${size} bytes is over this device's maxBufferSize of ${most}`,
      );
      this.raw = this.element = this.shadow = null;
      this.destroyed = true;
      return;
    }
    const gl = device.gl;
    // Uniform blocks are bound in 16-byte rows, so GL buffers are rounded up to whole rows.
    const glSize = Math.max(16, Math.ceil(size / 16) * 16);
    const gpuUses =
      BufferUsage.VERTEX |
      BufferUsage.UNIFORM |
      BufferUsage.STORAGE |
      BufferUsage.COPY_SRC |
      BufferUsage.COPY_DST |
      BufferUsage.MAP_READ |
      BufferUsage.INDIRECT;
    const staging = (usage & ~(BufferUsage.MAP_WRITE | BufferUsage.COPY_SRC)) === 0;
    const own = <T>(o: T) => device.objects.own(this, o);
    this.raw =
      !staging && usage & gpuUses && usage & ~(BufferUsage.INDEX | BufferUsage.COPY_DST)
        ? own(gl.createBuffer())
        : null;
    if (this.raw) {
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.raw);
      gl.bufferData(gl.COPY_WRITE_BUFFER, glSize, gl.DYNAMIC_DRAW);
      device.allocated(`buffer '${this.label}' (${glSize} bytes)`);
    }
    this.element = usage & BufferUsage.INDEX ? own(gl.createBuffer()) : null;
    if (this.element) {
      device.state.bindVertexArray(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.element);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, glSize, gl.DYNAMIC_DRAW);
      device.allocated(`index buffer '${this.label}' (${glSize} bytes)`);
    }
    const needsShadow =
      usage &
        (BufferUsage.MAP_READ |
          BufferUsage.MAP_WRITE |
          BufferUsage.INDIRECT |
          BufferUsage.STORAGE |
          BufferUsage.UNIFORM |
          BufferUsage.QUERY_RESOLVE) ||
      (this.gl && this.element) ||
      descriptor.mappedAtCreation ||
      (!this.gl && !this.element);
    this.shadow = needsShadow ? new Uint8Array(size) : null;
    if (descriptor.mappedAtCreation) {
      if (size % 4) throw new RangeError('A buffer mapped at creation needs a size that is a multiple of 4');
      this.mapState = 'mapped';
      this.mapMode = 2;
      this.mapped = [0, size];
    }
  }

  /** Writes bytes at `offset` into every copy (after the writes still waiting for the GPU, in order). */
  write(offset: number, bytes: Uint8Array): void {
    this.writeRange(offset, bytes, 0, bytes.byteLength);
  }

  /**
   * write() of `length` bytes of `source` from byte `from`: queue.writeBuffer passes a view of the caller's whole
   * ArrayBuffer and a range, so a steady write makes no view of its own (bufferSubData takes the range).
   */
  writeRange(offset: number, source: Uint8Array, from: number, length: number): void {
    if (this.readbacks.length && !this.settle()) {
      this.writeLater(offset, source.slice(from, from + length));
      return;
    }
    const gl = this.device.gl;
    this.version++;
    // A length of 0 would mean "to the end of source" to bufferSubData: an empty write writes nothing.
    if (this.gl && length) {
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.gl);
      gl.bufferSubData(gl.COPY_WRITE_BUFFER, offset, source, from, length);
    }
    const whole = offset === 0 && length === this.size,
      shadow = this.shadow;
    if (this.element) writeElements(this.device, this.element, offset, this.window(source, from, length));
    if (shadow && (this.shadowValid || whole)) {
      // A small write is copied byte by byte, so it makes no view; a large one through a view (set is faster).
      if (length > 256) shadow.set(this.window(source, from, length), offset);
      else for (let i = 0; i < length; i++) shadow[offset + i] = source[from + i];
      if (whole) this.shadowValid = true;
    }
  }

  /** The last view window() made, when its array is small enough to keep (see MAX_KEPT_WINDOW). */
  private lastWindow: Uint8Array | null = null;

  /**
   * `source` from byte `from` for `length` bytes as a view. A scene writes the same range of the same staging array
   * every frame, so the view made for the last write is returned again (a typed array is an object and a call).
   */
  private window(source: Uint8Array, from: number, length: number): Uint8Array {
    const start = source.byteOffset + from,
      last = this.lastWindow;
    if (last && last.buffer === source.buffer && last.byteOffset === start && last.byteLength === length) return last;
    const view = source.subarray(from, from + length);
    // A weak reference would do without keeping the array, but its deref() adds the target to V8's kept-alive list, an
    // allocation a call (60 B a frame, measured); a large array is not kept, so a one-off upload is not held.
    this.lastWindow = source.buffer.byteLength <= MAX_KEPT_WINDOW ? view : null;
    return view;
  }

  /** A write that waits behind readbacks still landing (a method: its closure would cost writeRange a context a call). */
  private writeLater(offset: number, copy: Uint8Array): void {
    this.readbacks.push({ ready: () => true, forcible: true, apply: () => this.land(offset, copy) });
  }

  /**
   * Applies the waiting writes in order, forcing readbacks that may be forced, and brings the shadow copy up to date
   * with the GPU. False when a write cannot land yet (query results not available): it and the writes after it wait.
   */
  settle(force = true): boolean {
    const gl = this.device.gl;
    if (!applyWaiting(this, force)) return false;
    if (!this.shadowValid && this.shadow && this.gl) {
      gl.bindBuffer(gl.COPY_READ_BUFFER, this.gl);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, this.shadow);
      this.shadowValid = true;
    }
    return true;
  }

  /**
   * @internal Applies the writes still waiting (a copy from a texture is forced, a stall; query results not available
   * yet keep it and the writes after it waiting), without reading the GL buffer back into the CPU copy as `settle`
   * does. Every reader of the GPU copies calls it first (`gl`, `index`, the data texture, the compute word textures): a
   * copyTextureToBuffer lands on the CPU a task later, and before 2026-11-12 a draw after one read the buffer's old
   * contents as vertices, indices, uniforms or storage until something else settled it.
   */
  drain(): void {
    if (this.readbacks.length) applyWaiting(this, true);
  }

  /** Writes bytes into the GL buffers and the shadow copy at once (a waiting write's last step). */
  land(offset: number, bytes: Uint8Array): void {
    const gl = this.device.gl;
    this.version++;
    if (this.shadow) this.shadow.set(bytes.subarray(0, Math.max(0, this.size - offset)), offset);
    const inside = bytes.subarray(0, Math.max(0, this.size - offset));
    if (this.gl) {
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.gl);
      gl.bufferSubData(gl.COPY_WRITE_BUFFER, offset, inside);
    }
    if (this.element) writeElements(this.device, this.element, offset, inside);
  }

  /** The current bytes (settling first): for indirect arguments and copies the GPU cannot do. */
  bytes(): Uint8Array {
    if (!this.shadow) {
      // No CPU copy is kept for this usage: read the GL buffer (a stall, counted).
      const gl = this.device.gl,
        out = new Uint8Array(this.size);
      this.device.stalls++;
      gl.bindBuffer(gl.COPY_READ_BUFFER, this.gl ?? this.element);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, out);
      return out;
    }
    if (!this.shadowValid || this.readbacks.length) {
      this.device.stalls++;
      if (!this.settle())
        this.device.validationError('A buffer was read on the CPU before its occlusion query results were available');
    }
    return this.shadow;
  }

  /**
   * The data texture shaders read this buffer through as a storage buffer, brought up to date first (a GPU-side copy
   * from the GL buffer through PIXEL_UNPACK_BUFFER, once per version of the contents however many bind groups read
   * it); null for a buffer without a GL buffer.
   */
  dataTexture(): { texture: WebGLTexture; shift: number; version: number } | null {
    const d = this.mirror();
    if (!d) return null;
    // Writes still waiting change the version when they land: apply them before comparing.
    this.drain();
    if (d.version !== this.version) {
      const gl = this.device.gl;
      this.device.state.scratch(gl.TEXTURE_2D, d.texture);
      uploadRows(gl, this.gl as WebGLBuffer, 1 << d.shift, 0, Math.max(1, Math.ceil(this.size / 16)), 0);
      d.version = this.version;
    }
    return d;
  }

  /** @internal The data texture as it is (made, zeroed, when first needed), without bringing it up to date. */
  mirror(): { texture: WebGLTexture; shift: number; version: number } | null {
    if (!this.raw || this.destroyed) return null;
    if (!this.data) {
      const gl = this.device.gl,
        texels = Math.max(1, Math.ceil(this.size / 16)),
        shift = rowShift(texels, this.device.limits.maxTextureDimension2D),
        w = 1 << shift,
        h = Math.ceil(texels / w);
      const texture = this.device.objects.own(this, gl.createTexture() as WebGLTexture);
      this.device.state.scratch(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, w, h);
      this.device.allocated(`the data texture of buffer '${this.label}' (${w} x ${h})`);
      this.device.replayer.zero(texture, gl.TEXTURE_2D, WORDS, 1, w, h, 1);
      this.data = { texture, shift, version: -1, fbo: null };
    }
    return this.data;
  }

  /**
   * @internal A framebuffer with the data texture as its one colour attachment: compute writes draw into it, bind groups
   * copy their rows out of it and `gl` reads the GL buffer back from it. Made on the read binding: bind groups ask for it
   * while a pass draws, and the pass's draw framebuffer must stay bound (its draw buffer is COLOR_ATTACHMENT0 already).
   */
  mirrorFramebuffer(): WebGLFramebuffer | null {
    if (!this.mirror()) return null;
    const d = this.data as NonNullable<typeof this.data>;
    const gl = this.device.gl;
    if (!d.fbo) {
      d.fbo = this.device.objects.own(this, gl.createFramebuffer() as WebGLFramebuffer);
      this.device.state.bindReadFramebuffer(d.fbo);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, d.texture, 0);
      this.device.state.bindReadFramebuffer(null);
    }
    return d.fbo;
  }

  /**
   * @internal The compute runtime drew new contents into the data texture: it is the newest copy, the CPU copy is
   * stale and the GL buffer follows when read (`gl`).
   */
  mirrored(): void {
    this.version++;
    (this.data as NonNullable<typeof this.data>).version = this.version;
    this.packPending = true;
    if (this.shadow) this.shadowValid = false;
  }

  /** Copies the data texture into the GL buffer (on the GPU, readPixels into it as a pixel pack buffer). */
  private pack(): void {
    this.packPending = false;
    const d = this.data;
    if (!d?.fbo || !this.raw || this.destroyed) return;
    const gl = this.device.gl,
      state = this.device.state,
      w = 1 << d.shift,
      texels = Math.max(1, Math.ceil(this.size / 16)),
      full = Math.floor(texels / w),
      rest = texels - full * w;
    state.bindReadFramebuffer(d.fbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.raw);
    if (full) gl.readPixels(0, 0, w, full, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
    if (rest) gl.readPixels(0, full, rest, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, full * w * 16);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    state.bindReadFramebuffer(null);
  }

  mapAsync(mode: number, offset = 0, size?: number): Promise<undefined> {
    if (this.destroyed) return Promise.reject(new DOMException('The buffer is destroyed', 'OperationError'));
    if (this.mapState !== 'unmapped')
      return Promise.reject(new DOMException('The buffer is already mapped or mapping', 'OperationError'));
    if (!this.shadow)
      return Promise.reject(new DOMException('The buffer has no MAP_READ or MAP_WRITE usage', 'OperationError'));
    // WebGPU's mapAsync rules: an 8-byte aligned offset, a size of whole words, the range inside the buffer, and one
    // mode the buffer was made for. Before 2026-11-11 offset and size were ignored and every range mapped the whole buffer.
    const n = size ?? Math.max(0, this.size - offset);
    // GPUMapMode READ and WRITE have the bit values of the MAP_READ and MAP_WRITE usages.
    if (!((mode === 1 || mode === 2) && this.usage & mode) || offset % 8 || n % 4 || offset + n > this.size) {
      const bad = `mapAsync: mode ${mode} or bytes ${offset} to ${offset + n} break WebGPU's map rules`;
      this.device.validationError(bad);
      return Promise.reject(new DOMException(bad, 'OperationError'));
    }
    this.mapState = 'pending';
    this.mapMode = mode;
    this.mapped = [offset, offset + n];
    return Promise.resolve(this.device.queue.waiting).then(async () => {
      // Mapping waits for this buffer's writes, not a new fence after the entire device queue. Texture/query
      // readbacks carry their own readiness; a GPU-only buffer copy without one still needs the queue fence.
      // A compute write waiting in the data texture goes to the GL buffer before that fence.
      if (this.packPending) this.pack();
      if (!this.readbacks.length && !this.shadowValid) await this.device.idle();
      else this.device.gl.flush();
      // Occlusion results arrive a task after the GPU finishes: wait for every write this buffer still expects.
      while (!this.destroyed && !this.device.destroyed && this.mapState === 'pending' && !this.settle(false))
        await nextGPUTask();
      // A lost device and a buffer destroyed during its map are two causes: name the one that happened, so a page that
      // destroyed its own buffer is not sent looking for a device loss (KB-SHOT-COMPATLOST1).
      if (this.device.destroyed) {
        this.mapState = 'unmapped';
        // With the loss's own message: an intermittent loss must say what caused it (KB-COMPAT-LOSTWHY1).
        throw new DOMException(
          `The device was lost before the buffer mapped (${this.device.lostMessage || 'no reason given'}); map it again on the restored device`,
          'AbortError',
        );
      }
      if (this.destroyed) {
        this.mapState = 'unmapped';
        throw new DOMException('The buffer was destroyed before it mapped', 'AbortError');
      }
      if (this.mapState !== 'pending')
        throw new DOMException(
          'Unmapped before the mapping finished; call unmap() after mapAsync() resolves',
          'AbortError',
        );
      this.mapState = 'mapped';
      return undefined;
    });
  }

  getMappedRange(offset = 0, size?: number): ArrayBuffer {
    if (this.mapState !== 'mapped' || !this.shadow)
      throw new DOMException('The buffer is not mapped; await mapAsync() first', 'OperationError');
    // WebGPU's getMappedRange rules: aligned, inside the mapped range and overlapping no range already handed out.
    const n = size ?? Math.max(0, this.size - offset),
      end = offset + n;
    if (
      offset % 8 ||
      n % 4 ||
      offset < this.mapped[0] ||
      end > this.mapped[1] ||
      this.ranges.some((r) => offset < r.offset + r.data.byteLength && r.offset < end)
    )
      throw new DOMException(`getMappedRange: bytes ${offset} to ${end} break WebGPU's map rules`, 'OperationError');
    const data = this.shadow.slice(offset, end).buffer;
    this.ranges.push({ offset, data });
    return data;
  }

  unmap(): void {
    if (this.mapState === 'pending') {
      this.mapState = 'unmapped';
      return;
    }
    if (this.mapState !== 'mapped') return;
    if (this.mapMode & 2) for (const r of this.ranges) this.write(r.offset, new Uint8Array(r.data));
    this.ranges = [];
    this.mapState = 'unmapped';
  }

  /** Same as destroy(): frees the buffer and its GL objects (the repository convention; WebGPU code calls destroy()). */
  dispose(): void {
    this.destroy();
  }

  /** Same as dispose(), for `using` (where the browser has Symbol.dispose). */
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }

  destroy(): void {
    this.released = true;
    if (this.destroyed || this.device.queue.afterWaiting(() => this.destroy())) return;
    this.destroyed = true;
    this.lastWindow = null;
    const gl = this.device.gl;
    this.packPending = false;
    for (const r of this.readbacks.splice(0)) r.discard?.();
    if (this.raw) gl.deleteBuffer(this.raw);
    if (this.element) gl.deleteBuffer(this.element);
    if (this.data) {
      this.device.state.forgetTexture(this.data.texture);
      gl.deleteTexture(this.data.texture);
      if (this.data.fbo) gl.deleteFramebuffer(this.data.fbo);
    }
    this.computeState?.destroy();
    this.mapState = 'unmapped';
  }
}

/**
 * One GL texture holding a texture's subresources. WebGL2 has no texture views, so a view of another format (an sRGB
 * view of a unorm texture), of one layer as 2D, of six layers as a cube, or of a cube or 2D texture as an array reads
 * a copy of its own, made when first needed and brought up to date before each use (see {@link CompatTexture.read}).
 */
export interface TextureStorage {
  readonly id: number;
  readonly texture: CompatTexture;
  readonly gl: WebGLTexture;
  /** TEXTURE_2D, TEXTURE_2D_ARRAY, TEXTURE_3D or TEXTURE_CUBE_MAP. */
  readonly target: number;
  readonly format: GPUTextureFormat;
  readonly info: FormatInfo;
  /** The first texture layer it holds and how many (all of them, except for 2D and cube copies). */
  readonly layer: number;
  readonly layers: number;
  /** 0, or 1 and up for a further copy of the same kind (see {@link CompatTexture.sampled}). */
  readonly alias: number;
  /** The data version it holds per subresource (level * layers of the texture + layer); null until copies exist. */
  have: Uint32Array | null;
  /** Base and max level last set on the GL texture, as levelRange(base, max); -1 before the first. */
  levels: number;
}

/** A storage's base and max level as one number (TextureStorage.levels), so the replay compares them without a string. */
export const levelRange = (base: number, max: number): number => base * 1024 + max;

/**
 * log2 of the width of a data texture holding `rows` 16-byte rows: 2,048 texels, narrower for fewer rows, and wider
 * only when 2,048 would make it taller than `most` (the device's maxTextureDimension2D). Shaders read row r at
 * (r & (width - 1), r >> shift), so any width works (`rows` is 1 or more, at most `most` squared); before 2026-11-11 the width stopped at 2,048 and a bind group
 * whose storage bindings passed 2,048 x 8,192 rows (256 MiB, a 3,000,000-splat cloud's 360 MB) was refused.
 */
const rowShift = (rows: number, most: number) =>
  Math.max(Math.min(11, Math.ceil(Math.log2(rows))), Math.ceil(Math.log2(rows / most)));

/**
 * Writes bytes into an element buffer. ELEMENT_ARRAY_BUFFER is vertex array state, so the write binds no vertex array
 * first, and binds the one that was bound again after: a waiting write lands while a draw is being set up (`gl` and
 * drain from applyVertex, after the pipeline bound its vertex array), and before 2026-11-12 that draw ran with none.
 */
function writeElements(device: CompatDevice, element: WebGLBuffer, offset: number, bytes: Uint8Array): void {
  const gl = device.gl,
    vao = device.state.vertexArray;
  device.state.bindVertexArray(null);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, element);
  gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, offset, bytes);
  device.state.bindVertexArray(vao);
}

/** Buffers whose waiting writes are being applied: `gl` inside one of those writes must not apply the next ones. */
const applying = new WeakSet<object>();

/**
 * Applies a buffer's waiting writes in order (CompatBuffer.settle and drain); false when one cannot land yet: it is not
 * ready and may not be forced (`force` false, or query results). Inside a write being applied (its `land` reads `gl`)
 * it applies nothing, so the writes keep their order.
 */
function applyWaiting(
  buffer: { readonly readbacks: Readback[]; readonly device: { stalls: number } },
  force: boolean,
): boolean {
  if (applying.has(buffer)) return true;
  applying.add(buffer);
  try {
    while (buffer.readbacks.length) {
      const r = buffer.readbacks[0];
      if (!r.ready()) {
        if (!force || !r.forcible) return false;
        buffer.device.stalls++;
      }
      buffer.readbacks.shift();
      r.apply();
    }
    return true;
  } finally {
    applying.delete(buffer);
  }
}

/**
 * Copies `count` 16-byte rows of a GL buffer, from byte `from`, into the RGBA32UI texture bound at TEXTURE_2D on the
 * active unit, from texel `start` on (row-major, `w` texels wide): on the GPU, through PIXEL_UNPACK_BUFFER.
 */
function uploadRows(
  gl: WebGL2RenderingContext,
  buffer: WebGLBuffer,
  w: number,
  start: number,
  count: number,
  from: number,
): void {
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buffer);
  for (let t = start, left = count, src = from; left > 0; ) {
    const x = t % w,
      y = Math.floor(t / w);
    const rows = x === 0 ? Math.floor(left / w) : 0;
    const n = rows ? rows * w : Math.min(left, w - x);
    if (rows) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, src);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, n, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, src);
    t += n;
    left -= n;
    src += n * 16;
  }
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
}

/**
 * Where each storage binding of a bind group starts in its shared texture (texels): in order, each placed so that its
 * rows copy out of its buffer's data texture in few rectangles. A binding whose data texture is as wide as the shared
 * one starts at the same column as in it (whole rows then copy at once); a shorter one does not cross a row. Falls
 * back to packing them tight when the padding would change the width or not fit.
 */
function storageLayout(
  list: readonly { binding: number; texels: number; from: number; width: number }[],
  most: number,
): { rows: Map<number, number>; total: number } {
  const tight = () => {
    const rows = new Map<number, number>();
    let total = 0;
    for (const b of list) {
      rows.set(b.binding, total);
      total += b.texels;
    }
    return { rows, total };
  };
  let shift = rowShift(tight().total, most);
  for (let tries = 0; tries < 4; tries++) {
    const w = 1 << shift,
      rows = new Map<number, number>();
    let at = 0;
    for (const b of list) {
      let start = at;
      if (b.width === w) start += (((b.from - at) % w) + w) % w;
      else if (b.texels <= w && (start % w) + b.texels > w) start = Math.ceil(start / w) * w;
      rows.set(b.binding, start);
      at = start + b.texels;
    }
    if (at > most * most) break;
    const next = rowShift(at, most);
    if (next === shift) return { rows, total: at };
    shift = next;
  }
  return tight();
}

/**
 * The runs `copyTexels` copies `n` texels in, from texel `s` of a texture `ws` wide to texel `d` of one `wd` wide:
 * whole rows at once where both line up, else one run per stretch that stays inside a row of both.
 */
function texelRuns(ws: number, s: number, wd: number, d: number, n: number, gl?: WebGL2RenderingContext): number {
  let runs = 0;
  while (n > 0) {
    const sx = s % ws,
      dx = d % wd;
    let k: number;
    if (sx === 0 && dx === 0 && ws === wd && n >= ws) {
      const rows = Math.floor(n / ws);
      k = rows * ws;
      gl?.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, d / wd, 0, s / ws, ws, rows);
    } else {
      k = Math.min(n, ws - sx, wd - dx);
      gl?.copyTexSubImage2D(gl.TEXTURE_2D, 0, dx, Math.floor(d / wd), sx, Math.floor(s / ws), k, 1);
    }
    runs++;
    s += k;
    d += k;
    n -= k;
  }
  return runs;
}

/** Copies `n` texels from a source `ws` wide, starting at texel `s`, to a destination `wd` wide, starting at `d`. */
function copyTexels(gl: WebGL2RenderingContext, ws: number, s: number, wd: number, d: number, n: number): void {
  texelRuns(ws, s, wd, d, n, gl);
}

/** One writeTexture into a block-compressed texture: whole blocks of a region of one level (tight rows). */
export interface BlockWrite {
  readonly level: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
  readonly h: number;
  readonly depth: number;
  readonly bytes: Uint8Array;
}

/** The RGBA32UI format of data and storage textures (four 32-bit words a texel). */
const WORDS = FORMATS.get('rgba32uint') as FormatInfo;

/** A GPUTexture on WebGL2: a texture, or a multisample renderbuffer (plus a resolved texture when it is sampled). */
export class CompatTexture {
  readonly id = id();
  label: string;
  /** The range every view made without one reads, made with the first such view (see {@link ViewRange}). */
  defaultRange: ViewRange | null = null;
  readonly width: number;
  readonly height: number;
  readonly depthOrArrayLayers: number;
  readonly mipLevelCount: number;
  readonly sampleCount: number;
  readonly dimension: GPUTextureDimension;
  readonly format: GPUTextureFormat;
  readonly usage: number;
  readonly info: FormatInfo;
  /** Physical storage format; the public info and upload/copy layouts retain the logical format. */
  readonly storageInfo: FormatInfo;
  /** GL texture target of the primary storage; 0 for a renderbuffer. */
  readonly target: number;
  /** The primary storage's GL texture (uploads, copies and render attachments of the texture's own format). */
  readonly texture: WebGLTexture | null;
  readonly primary: TextureStorage | null;
  readonly renderbuffer: WebGLRenderbuffer | null;
  /** Single-sample copy of a multisampled texture that shaders read; `stale` until the next resolve. */
  readonly resolved: WebGLTexture | null;
  stale = false;
  /**
   * The stencil aspect's own resolved copy of a multisampled depth-stencil texture, made when a draw first samples its
   * stencil: GL keeps one sampling aspect (DEPTH_STENCIL_TEXTURE_MODE) per texture object, so with one copy a draw that
   * samples both aspects read the last-set aspect through both bindings (KB4990c). `staleStencil` as `stale`.
   */
  private stencilCopy: WebGLTexture | null = null;
  staleStencil = false;
  /** False until written: a load of an unwritten texture reads zeros, as WebGPU requires. */
  initialized = false;
  /** destroy() was called (see Usable); `destroyed` follows once its GL objects are freed. */
  released = false;
  destroyed = false;
  /** Framebuffer keys that attach this texture, deleted with it. */
  readonly framebuffers = new Set<string>();
  /** Layers as subresources count them (a 3D texture is one layer per level). */
  readonly layers: number;
  /** Copies for views GL cannot make, by format, target and first layer; null while there are none. */
  /**
   * The copies made so far, found by format, target, first layer and alias (a few at most, so a scan: a key string
   * built per lookup was garbage on every sampled view of every frame, KB-COMPAT-FRAMEALLOC1).
   */
  private copies: TextureStorage[] | null = null;
  /** Current data version per subresource and the storage holding it; null while the primary is the only storage. */
  private ver: Uint32Array | null = null;
  /** 2D stand-ins for slices of a 3D storage drawn beside depth or stencil, by storage id (Replayer.standIn). */
  private standIns: Map<number, WebGLTexture> | null = null;
  private owner: TextureStorage[] | null = null;
  /**
   * The sRGB twin view of a block-compressed texture (KB1042d): GL can neither reinterpret a compressed texture nor
   * render into one to copy it, so a texture whose viewFormats name its twin keeps the blocks it was written with
   * (`blockWrites`, a later write that covers an earlier one replaces it), and the first twin view gets a storage of
   * the twin's format filled with them (`blockTwin`); from then on each write goes to both and nothing is kept.
   */
  blockWrites: BlockWrite[] | null = null;
  blockTwin: TextureStorage | null = null;
  /**
   * The blocks of each level of a block-compressed texture made with COPY_SRC (every layer, tight block rows), zero
   * until written. WebGPU copies compressed texels between textures and into buffers block for block (WebGPU
   * "copyTextureToTexture()" and "copyTextureToBuffer()", from a source with COPY_SRC usage), but WebGL2 can neither
   * read compressed texels back nor copy them between texture objects (it has no glCopyImageSubData), so every block
   * write lands here too and both copies read it.
   */
  blocks: Uint8Array[] | null = null;

  constructor(
    readonly device: CompatDevice,
    descriptor: GPUTextureDescriptor,
  ) {
    const logical = FORMATS.get(descriptor.format);
    if (!logical) throw device.unsupported(`texture format '${descriptor.format}'`);
    const info = device.adapter.tierFormats?.target(logical, descriptor.usage) ?? logical;
    if (info.block && !device.features.has(info.block.feature))
      throw new TypeError(
        `A ${descriptor.format} texture needs the '${info.block.feature}' feature; request it in requestDevice({ requiredFeatures })`,
      );
    this.info = logical;
    this.storageInfo = info;
    const size = descriptor.size as number[] | GPUExtent3DDict;
    const [w, h, d] = Array.isArray(size)
      ? [size[0], size[1] ?? 1, size[2] ?? 1]
      : [
          (size as GPUExtent3DDict).width,
          (size as GPUExtent3DDict).height ?? 1,
          (size as GPUExtent3DDict).depthOrArrayLayers ?? 1,
        ];
    this.width = w;
    this.height = h;
    this.depthOrArrayLayers = d;
    this.mipLevelCount = descriptor.mipLevelCount ?? 1;
    this.sampleCount = descriptor.sampleCount ?? 1;
    this.dimension = descriptor.dimension ?? '2d';
    this.format = descriptor.format;
    this.usage = descriptor.usage;
    this.label = descriptor.label ?? '';
    this.layers = this.dimension === '3d' ? 1 : d;
    const gl = device.gl;
    if (!w || !h || !d) throw new RangeError('GPUTexture sizes must be at least 1');
    if (info.block && (w % info.block.w || h % info.block.h || this.dimension !== '2d'))
      throw new TypeError(
        `A ${this.format} texture is 2D with a size in whole ${info.block.w} x ${info.block.h} blocks; pass such a size`,
      );
    for (const f of descriptor.viewFormats ?? [])
      if (f !== this.format && !twins(info, FORMATS.get(f)))
        throw new TypeError(`'${f}' is not a view format of a '${this.format}' texture; WebGPU allows its sRGB twin`);
    if (this.sampleCount > 1) {
      if (this.sampleCount !== 4)
        throw new RangeError('Multisampled textures on WebGL2 take 4 samples; pass sampleCount: 4');
      const counts = gl.getInternalformatParameter(
        gl.RENDERBUFFER,
        device.enum(info.internal),
        gl.SAMPLES,
      ) as Int32Array | null;
      // A lost context answers null, during a GPU reset before isContextLost() turns true (KB-COMPAT-LOSSREPORT1): the
      // device's event reports that loss, and a lost device makes textures without errors (WebGPU). Only a format with
      // no renderbuffer answers null on a live context.
      if (counts ? !counts.includes(4) : !info.renderable)
        throw device.unsupported(
          `4x multisampled ${this.format} textures (this WebGL2 has no multisample ${info.internal} renderbuffers)`,
        );
      this.target = 0;
      this.texture = null;
      this.primary = null;
      this.renderbuffer = device.objects.own(this, gl.createRenderbuffer());
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.renderbuffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, device.enum(info.internal), w, h);
      device.allocated(`multisampled texture '${this.label}' (${w} x ${h})`);
      this.resolved =
        descriptor.usage & TextureUsage.TEXTURE_BINDING ? this.allocate(gl.TEXTURE_2D, info, 1, w, h, 1) : null;
      return;
    }
    this.renderbuffer = null;
    this.resolved = null;
    // A square 6-layer 2D texture is a cube map unless told otherwise (WebGPU's compatibility-mode default): sampling
    // it as a cube is the common case, and a 2D-array or 2D view of it reads a copy.
    const hint = (descriptor as { textureBindingViewDimension?: string }).textureBindingViewDimension;
    const target =
      this.dimension === '3d'
        ? gl.TEXTURE_3D
        : hint === 'cube' || (hint === undefined && d === 6 && w === h)
          ? gl.TEXTURE_CUBE_MAP
          : d > 1 || hint === '2d-array'
            ? gl.TEXTURE_2D_ARRAY
            : gl.TEXTURE_2D;
    this.target = target;
    this.primary = this.storageOf(target, this.format, info, 0, this.layers);
    this.texture = this.primary.gl;
    if (info.block && descriptor.viewFormats?.some((f) => f !== this.format)) this.blockWrites = [];
    if (info.block && descriptor.usage & TextureUsage.COPY_SRC)
      this.blocks = Array.from({ length: this.mipLevelCount }, (_, level) => {
        const [pitch, image] = this.blockPitch(level);
        return new Uint8Array(pitch * image * this.layers);
      });
  }

  /** Bytes per block row of a level of a block-compressed texture, and block rows per layer. */
  private blockPitch(level: number): [number, number] {
    const block = this.info.block as NonNullable<FormatInfo['block']>,
      [w, h] = this.levelSize(level);
    return [Math.ceil(w / block.w) * block.bytes, Math.ceil(h / block.h)];
  }

  /**
   * Copies whole blocks between `blocks` and `tight` (tight block rows, layer after layer): the region at texel `x`, `y`
   * (whole blocks) of layers `z` to `z + depth` of `level`, `w` by `h` texels (rounded up to whole blocks). `keep` writes
   * the region from `tight`; otherwise it is read into `tight`.
   */
  blockRegion(
    level: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    depth: number,
    tight: Uint8Array,
    keep: boolean,
  ): void {
    const block = this.info.block as NonNullable<FormatInfo['block']>,
      mirror = (this.blocks as Uint8Array[])[level],
      [pitch, image] = this.blockPitch(level),
      across = Math.ceil(w / block.w) * block.bytes,
      down = Math.ceil(h / block.h),
      start = (y / block.h) * pitch + (x / block.w) * block.bytes;
    for (let layer = 0; layer < depth; layer++)
      for (let row = 0; row < down; row++) {
        const at = (z + layer) * image * pitch + start + row * pitch,
          from = (layer * down + row) * across;
        if (keep) mirror.set(tight.subarray(from, from + across), at);
        else tight.set(mirror.subarray(at, at + across), from);
      }
  }

  private allocate(target: number, info: FormatInfo, levels: number, w: number, h: number, d: number): WebGLTexture {
    const gl = this.device.gl,
      t = this.device.objects.own(this, gl.createTexture() as WebGLTexture);
    this.device.state.scratch(target, t);
    const internal = this.device.enum(info.internal);
    if (target === gl.TEXTURE_3D || target === gl.TEXTURE_2D_ARRAY) gl.texStorage3D(target, levels, internal, w, h, d);
    else gl.texStorage2D(target, levels, internal, w, h);
    this.device.allocated(`texture '${this.label}' (${w} x ${h} x ${d}, ${levels} levels)`);
    this.device.replayer.zero(t, target, info, levels, w, h, d);
    return t;
  }

  private storageOf(
    target: number,
    format: GPUTextureFormat,
    info: FormatInfo,
    layer: number,
    layers: number,
    alias = 0,
  ): TextureStorage {
    const gl = this.device.gl;
    const depth = target === gl.TEXTURE_3D ? this.depthOrArrayLayers : target === gl.TEXTURE_2D_ARRAY ? layers : 1;
    return {
      id: id(),
      texture: this,
      gl: this.allocate(target, info, this.mipLevelCount, this.width, this.height, depth),
      target,
      format,
      info,
      layer,
      layers,
      alias,
      have: null,
      levels: -1,
    };
  }

  /**
   * The storage a view reads when sampled: the primary, or a copy when GL cannot sample the primary as the view asks
   * (another format, a 2D view of a layer, a cube view of an array, an array view of a cube or 2D texture). `alias` 1
   * and up name further copies of the same kind: GL keeps one base and max level per texture object, so a draw that
   * samples two mip ranges of one texture reads the second through a copy of its own.
   */
  sampled(v: CompatTextureView, alias = 0): TextureStorage {
    const gl = this.device.gl,
      p = this.primary as TextureStorage;
    let target = p.target,
      layer = 0,
      layers = this.layers;
    if (v.dimension === '2d' && target !== gl.TEXTURE_2D) {
      target = gl.TEXTURE_2D;
      layer = v.baseArrayLayer;
      layers = 1;
    } else if (v.dimension === 'cube' && target !== gl.TEXTURE_CUBE_MAP) {
      target = gl.TEXTURE_CUBE_MAP;
      layer = v.baseArrayLayer;
      layers = 6;
    } else if (v.dimension === '2d-array' && target !== gl.TEXTURE_2D_ARRAY) target = gl.TEXTURE_2D_ARRAY;
    return this.copy(v.format, target, layer, layers, alias);
  }

  /** The storage a render pass writes through a view: the primary, or the copy of the view's format. */
  attached(v: CompatTextureView): TextureStorage {
    const p = this.primary as TextureStorage;
    return v.format === this.format ? p : this.copy(v.format, p.target, 0, this.layers);
  }

  /**
   * The storage holding this block-compressed texture's blocks as `format` reads them: the primary, or the storage of
   * its sRGB twin (see blockTwin). A decoded copy of a view in `format` is drawn from it.
   */
  blocksIn(format: GPUTextureFormat): TextureStorage {
    const p = this.primary as TextureStorage;
    if (format === this.format) return p;
    if (!this.blockTwin && !this.blockWrites)
      throw this.device.unsupported(`a ${format} view of a ${this.format} texture whose viewFormats do not name it`);
    return this.copy(format, p.target, 0, this.layers);
  }

  private copy(format: GPUTextureFormat, target: number, layer: number, layers: number, alias = 0): TextureStorage {
    const p = this.primary as TextureStorage;
    if (!alias && format === this.format && target === p.target) return p;
    if (
      this.info.block &&
      !alias &&
      format !== this.format &&
      target === p.target &&
      (this.blockTwin || this.blockWrites)
    ) {
      if (!this.blockTwin) {
        this.blockTwin = this.storageOf(target, format, FORMATS.get(format) as FormatInfo, 0, this.layers);
        for (const write of this.blockWrites as BlockWrite[]) this.device.replayer.putBlocks(this.blockTwin, write);
        this.blockWrites = null;
      }
      return this.blockTwin;
    }
    const copies = this.copies;
    if (copies)
      for (let i = 0; i < copies.length; i++) {
        const c = copies[i];
        if (c.format === format && c.target === target && c.layer === layer && c.alias === alias) return c;
      }
    let info: FormatInfo;
    if (this.info.block) {
      // WebGPU gives a 2D texture views of every dimension its layers allow (WebGPU "createView()" and "GPUTextureView
      // creation": a '2d-array' view of any 2D texture, a 'cube' view of 6 square layers, a '2d' view of one layer),
      // compressed formats included. GL fixes a texture object's target, cannot copy blocks between texture objects,
      // and cannot render into a compressed format, so such a view reads a copy of the decoded texels: drawn from the
      // blocks by the GPU's own decoder (Replayer.decodeBlocks) into a float format that holds them exactly
      // (rgba32float, where it can be filtered; rgba16float otherwise). Compressed textures are only ever sampled, so
      // the copy is never written through, and it follows every later block write as any copy does.
      const exact = this.device.ext.colorBufferFloat && this.device.ext.floatLinear;
      const decoded = FORMATS.get(exact ? 'rgba32float' : 'rgba16float') as FormatInfo;
      info = this.device.adapter.tierFormats?.target(decoded, this.usage) ?? decoded;
      if (!this.device.replayer.attachable(info))
        throw this.device.unsupported(
          `a ${format} ${target === p.target ? '' : 'layer or cube '}view of a ${this.format} texture, which WebGL2 would decode into a copy (this WebGL2 renders no float formats)`,
        );
    } else {
      const logical = FORMATS.get(format) as FormatInfo;
      info = this.device.adapter.tierFormats?.target(logical, this.usage) ?? logical;
      if (!info.renderable || !this.info.renderable || this.info.kind === 'stencil')
        throw this.device.unsupported(
          `a ${format} ${target === p.target ? '' : 'layer or cube '}view of a ${this.format} texture, which WebGL2 would copy (${this.format} is not renderable there)`,
        );
    }
    const s = this.storageOf(target, format, info, layer, layers, alias);
    if (!this.copies) {
      // Tracking starts with the first copy: every subresource is current in the primary.
      const n = this.mipLevelCount * this.layers;
      this.copies = [];
      this.ver = new Uint32Array(n).fill(1);
      this.owner = new Array<TextureStorage>(n).fill(p);
      p.have = new Uint32Array(n).fill(1);
    }
    s.have = new Uint32Array(this.mipLevelCount * this.layers);
    this.copies.push(s);
    return s;
  }

  /**
   * Brings a storage's levels and layers up to date before a read (or a partial write): each subresource another
   * storage changed since is copied over with `sync`. Free while the texture has no copies.
   */
  read(
    s: TextureStorage,
    level: number,
    levels: number,
    layer: number,
    layers: number,
    sync: (from: TextureStorage, to: TextureStorage, level: number, layer: number) => void,
  ): void {
    const ver = this.ver,
      owner = this.owner,
      have = s.have;
    if (!ver || !owner || !have) return;
    for (let l = level; l < level + levels; l++)
      for (let a = layer; a < layer + layers; a++) {
        const i = l * this.layers + a;
        if (have[i] === ver[i]) continue;
        sync(owner[i], s, l, a);
        have[i] = ver[i];
      }
  }

  /** Records that `s` now holds the newest data of these levels and layers (after a write through it). */
  wrote(s: TextureStorage, level: number, levels: number, layer: number, layers: number): void {
    const ver = this.ver,
      owner = this.owner,
      have = s.have;
    if (!ver || !owner || !have) return;
    for (let l = level; l < level + levels; l++)
      for (let a = layer; a < layer + layers; a++) {
        const i = l * this.layers + a;
        have[i] = ++ver[i];
        owner[i] = s;
      }
  }

  /** The 2D texture a pass draws in place of a slice of 3D storage `s` when it also attaches depth or stencil. */
  sliceStandIn(s: TextureStorage): WebGLTexture {
    let t = this.standIns?.get(s.id);
    if (!t) {
      t = this.allocate(this.device.gl.TEXTURE_2D, s.info, this.mipLevelCount, this.width, this.height, 1);
      (this.standIns ??= new Map()).set(s.id, t);
    }
    return t;
  }

  /** The resolved copy a binding of this multisampled texture reads: the stencil aspect's own, or `resolved`. */
  resolvedFor(stencil: boolean): WebGLTexture | null {
    if (!this.resolved || !stencil || !hasDepth(this.info)) return this.resolved;
    return (this.stencilCopy ??= this.allocate(
      this.device.gl.TEXTURE_2D,
      this.storageInfo,
      1,
      this.width,
      this.height,
      1,
    ));
  }

  /** Width of a mip level. */
  levelWidth(level: number): number {
    return Math.max(1, this.width >> level);
  }
  /** Height of a mip level. */
  levelHeight(level: number): number {
    return Math.max(1, this.height >> level);
  }
  /** Depth of a mip level of a 3D texture (the layer count of any other). */
  levelDepth(level: number): number {
    return this.dimension === '3d' ? Math.max(1, this.depthOrArrayLayers >> level) : this.depthOrArrayLayers;
  }

  /** Size of a mip level. */
  levelSize(level: number): [number, number, number] {
    const d = this.dimension === '3d' ? Math.max(1, this.depthOrArrayLayers >> level) : this.depthOrArrayLayers;
    return [Math.max(1, this.width >> level), Math.max(1, this.height >> level), d];
  }

  createView(descriptor?: GPUTextureViewDescriptor): CompatTextureView {
    return new CompatTextureView(this, descriptor);
  }

  /** Same as destroy(): frees the texture and its GL objects (the repository convention; WebGPU code calls destroy()). */
  dispose(): void {
    this.destroy();
  }

  /** Same as dispose(), for `using` (where the browser has Symbol.dispose). */
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }

  destroy(): void {
    this.released = true;
    if (this.destroyed || this.device.queue.afterWaiting(() => this.destroy())) return;
    this.destroyed = true;
    const gl = this.device.gl;
    this.device.dropFramebuffers(this);
    for (const t of [
      this.texture,
      this.resolved,
      this.stencilCopy,
      this.blockTwin?.gl,
      ...(this.copies ?? []).map((c) => c.gl),
      ...(this.standIns?.values() ?? []),
    ])
      if (t) {
        this.device.state.forgetTexture(t);
        gl.deleteTexture(t);
      }
    if (this.renderbuffer) gl.deleteRenderbuffer(this.renderbuffer);
  }
}

/**
 * True when `b` is the sRGB twin of `a` (or `a` of `b`): the one format reinterpretation WebGPU views allow, and the
 * formats a texture copies between besides its own (WebGPU "copy-compatible").
 */
export const twins = (a: FormatInfo, b: FormatInfo | undefined): boolean =>
  !!b && a.name !== b.name && a.name.replace('-srgb', '') === b.name.replace('-srgb', '');

/** A view made without a descriptor (a default `{}` would be a new object each call). */
const NO_VIEW_DESCRIPTOR: GPUTextureViewDescriptor = Object.freeze({});

/**
 * What a view reads of its texture (format, dimension, mip and layer range, aspect), resolved from its descriptor. Every
 * view a texture makes with no range given shares one (CompatTexture.defaultRange), so such a view, which a renderer
 * makes of its canvas texture every frame, is one field (KB-COMPAT-FRAMEALLOC1: 80 B a view before, against a
 * browser's 16 B GPUTextureView).
 */
export class ViewRange {
  readonly format: GPUTextureFormat;
  readonly dimension: GPUTextureViewDimension;
  readonly baseMipLevel: number;
  readonly mipLevelCount: number;
  readonly baseArrayLayer: number;
  readonly arrayLayerCount: number;
  readonly aspect: GPUTextureAspect;

  constructor(
    readonly texture: CompatTexture,
    d: GPUTextureViewDescriptor,
  ) {
    this.format = d.format ?? texture.format;
    if (this.format !== texture.format && !twins(texture.info, FORMATS.get(this.format)))
      throw new TypeError(`A '${texture.format}' texture has no '${this.format}' view; WebGPU allows its sRGB twin`);
    const gl = texture.device.gl,
      layers = texture.layers;
    this.dimension =
      d.dimension ??
      (texture.dimension === '3d'
        ? '3d'
        : texture.dimension === '1d'
          ? '1d'
          : layers > 1 || texture.target === gl.TEXTURE_2D_ARRAY
            ? '2d-array'
            : '2d');
    this.baseMipLevel = d.baseMipLevel ?? 0;
    this.mipLevelCount = d.mipLevelCount ?? texture.mipLevelCount - this.baseMipLevel;
    this.baseArrayLayer = d.baseArrayLayer ?? 0;
    this.arrayLayerCount =
      d.arrayLayerCount ??
      (this.dimension === '2d' || this.dimension === '3d' || this.dimension === '1d'
        ? 1
        : this.dimension === 'cube'
          ? 6
          : layers - this.baseArrayLayer);
    this.aspect = d.aspect ?? 'all';
    if (
      this.mipLevelCount < 1 ||
      this.arrayLayerCount < 1 ||
      this.baseMipLevel + this.mipLevelCount > texture.mipLevelCount ||
      this.baseArrayLayer + this.arrayLayerCount > layers
    )
      throw new RangeError(
        `The view's levels or layers lie outside the texture (${texture.mipLevelCount} levels, ${layers} layers); pass a range inside it`,
      );
  }
}

/** A GPUTextureView: a format, a mip range, a layer range and a dimension of one texture. */
export class CompatTextureView {
  /** The texture and the range this view reads: the texture's shared default range for a view made without one. */
  private readonly range: ViewRange;
  /** The label: '' (the prototype's) unless the descriptor gives one. */
  declare label: string;
  /** The view's number, given when first asked for (a field set each view would be 4 bytes of every frame's view). */
  declare private serial: number | undefined;

  constructor(texture: CompatTexture, d: GPUTextureViewDescriptor = NO_VIEW_DESCRIPTOR) {
    this.range =
      d.format === undefined &&
      d.dimension === undefined &&
      d.baseMipLevel === undefined &&
      d.mipLevelCount === undefined &&
      d.baseArrayLayer === undefined &&
      d.arrayLayerCount === undefined &&
      d.aspect === undefined
        ? (texture.defaultRange ??= new ViewRange(texture, NO_VIEW_DESCRIPTOR))
        : new ViewRange(texture, d);
    if (d.label) this.label = d.label;
  }
  /** A number unique to this view among the device's objects. */
  get id(): number {
    return (this.serial ??= id());
  }
  get texture(): CompatTexture {
    return this.range.texture;
  }
  get format(): GPUTextureFormat {
    return this.range.format;
  }
  get dimension(): GPUTextureViewDimension {
    return this.range.dimension;
  }
  get baseMipLevel(): number {
    return this.range.baseMipLevel;
  }
  get mipLevelCount(): number {
    return this.range.mipLevelCount;
  }
  get baseArrayLayer(): number {
    return this.range.baseArrayLayer;
  }
  get arrayLayerCount(): number {
    return this.range.arrayLayerCount;
  }
  get aspect(): GPUTextureAspect {
    return this.range.aspect;
  }
}
CompatTextureView.prototype.label = '';

/** WebGPU compare functions in the order {@link CompatSampler.modes} numbers them (from 1). */
const COMPARE_FUNCTIONS: readonly GPUCompareFunction[] = [
  'never',
  'less',
  'equal',
  'less-equal',
  'greater',
  'not-equal',
  'greater-equal',
  'always',
];

/** A GPUSampler: a WebGL2 sampler object (and a nearest-filtered twin for depth textures read without comparison). */
export class CompatSampler {
  readonly id = id();
  label: string;
  readonly sampler: WebGLSampler;
  readonly comparison: boolean;
  /**
   * What textureGather reads by hand: address modes u, v, w (0 clamp-to-edge, 1 repeat, 2 mirror-repeat) and the
   * comparison (0 none, then never, less, equal, less-equal, greater, not-equal, greater-equal, always).
   */
  readonly modes: Int32Array;
  private nearestTwin: WebGLSampler | null = null;

  constructor(
    readonly device: CompatDevice,
    /** The descriptor it was made with (the compute runtime's CPU sampling reads its filters). */
    readonly d: GPUSamplerDescriptor = {},
  ) {
    this.label = d.label ?? '';
    this.comparison = d.compare !== undefined;
    const mode = (m?: GPUAddressMode) => (m === 'repeat' ? 1 : m === 'mirror-repeat' ? 2 : 0);
    this.modes = Int32Array.of(
      mode(d.addressModeU),
      mode(d.addressModeV),
      mode(d.addressModeW),
      d.compare ? COMPARE_FUNCTIONS.indexOf(d.compare) + 1 : 0,
    );
    this.sampler = this.make(false);
  }

  private make(nearest: boolean): WebGLSampler {
    const gl = this.device.gl,
      d = this.d,
      s = this.device.objects.own(this, gl.createSampler() as WebGLSampler);
    const wrap = (m?: GPUAddressMode) =>
      m === 'repeat' ? gl.REPEAT : m === 'mirror-repeat' ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, wrap(d.addressModeU));
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, wrap(d.addressModeV));
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_R, wrap(d.addressModeW));
    const linear = (f?: GPUFilterMode) => !nearest && f === 'linear';
    gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, linear(d.magFilter) ? gl.LINEAR : gl.NEAREST);
    const min = linear(d.minFilter),
      mip = !nearest && d.mipmapFilter === 'linear';
    gl.samplerParameteri(
      s,
      gl.TEXTURE_MIN_FILTER,
      min
        ? mip
          ? gl.LINEAR_MIPMAP_LINEAR
          : gl.LINEAR_MIPMAP_NEAREST
        : mip
          ? gl.NEAREST_MIPMAP_LINEAR
          : gl.NEAREST_MIPMAP_NEAREST,
    );
    gl.samplerParameterf(s, gl.TEXTURE_MIN_LOD, d.lodMinClamp ?? 0);
    gl.samplerParameterf(s, gl.TEXTURE_MAX_LOD, d.lodMaxClamp ?? 32);
    if (d.compare) {
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_FUNC, this.device.compare(d.compare));
    }
    const aniso = this.device.ext.anisotropic;
    if (aniso && (d.maxAnisotropy ?? 1) > 1 && !nearest)
      gl.samplerParameterf(s, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(d.maxAnisotropy as number, 16));
    return s;
  }

  /** The nearest-filtered twin: WebGL2 depth textures are incomplete under linear filtering without comparison. */
  nearest(): WebGLSampler {
    return (this.nearestTwin ??= this.make(true));
  }
}

/** A GPUShaderModule: the checked WGSL (or the error that stopped it). */
export class CompatShaderModule {
  label: string;
  readonly ir: IRModule | null;
  readonly error: WGSLError | Error | null;

  constructor(device: CompatDevice, descriptor: GPUShaderModuleDescriptor) {
    this.label = descriptor.label ?? '';
    let ir: IRModule | null = null,
      error: Error | null = null;
    try {
      ir = checkWGSL(descriptor.code);
      // WGSL 4.1.1: an enable names a feature the device was created with.
      if (ir.enables.includes('dual_source_blending') && !device.features.has('dual-source-blending'))
        throw new SourceMap(descriptor.code).error(
          'type',
          "'enable dual_source_blending;' needs the device feature 'dual-source-blending'; request it in requestDevice",
          descriptor.code.indexOf('dual_source_blending'),
        );
    } catch (e) {
      if (!(e instanceof WGSLError)) throw e;
      error = e;
      device.validationError(`createShaderModule${this.label ? ` '${this.label}'` : ''}: ${e.message}`);
    }
    this.ir = ir;
    this.error = error;
  }

  getCompilationInfo(): Promise<GPUCompilationInfo> {
    const e = this.error;
    const messages =
      e instanceof WGSLError
        ? [{ message: e.detail, type: 'error', lineNum: e.line, linePos: e.column, offset: e.offset, length: 0 }]
        : [];
    return Promise.resolve({ messages } as unknown as GPUCompilationInfo);
  }
}

/** A bind group layout entry, as the device needs it. */
export interface LayoutEntry {
  readonly binding: number;
  readonly visibility: number;
  readonly buffer?: { type: string; hasDynamicOffset: boolean; minBindingSize: number };
  readonly sampler?: { type: string };
  readonly texture?: { sampleType: string; viewDimension: string; multisampled: boolean };
  readonly storageTexture?: { format: string; access: string; viewDimension: string };
  readonly externalTexture?: object;
}

/** A GPUBindGroupLayout. */
export class CompatBindGroupLayout {
  readonly id = id();
  label: string;
  readonly entries: readonly LayoutEntry[];
  /** Bindings with dynamic offsets, in binding order: the order setBindGroup's offsets come in. */
  readonly dynamic: readonly number[];

  constructor(descriptor: { entries: Iterable<GPUBindGroupLayoutEntry>; label?: string }) {
    this.label = descriptor.label ?? '';
    this.entries = [...descriptor.entries].map((e) => ({
      binding: e.binding,
      visibility: e.visibility,
      buffer: e.buffer
        ? {
            type: e.buffer.type ?? 'uniform',
            hasDynamicOffset: !!e.buffer.hasDynamicOffset,
            minBindingSize: e.buffer.minBindingSize ?? 0,
          }
        : undefined,
      sampler: e.sampler ? { type: e.sampler.type ?? 'filtering' } : undefined,
      texture: e.texture
        ? {
            sampleType: e.texture.sampleType ?? 'float',
            viewDimension: e.texture.viewDimension ?? '2d',
            multisampled: !!e.texture.multisampled,
          }
        : undefined,
      storageTexture: e.storageTexture
        ? {
            format: e.storageTexture.format,
            access: e.storageTexture.access ?? 'write-only',
            viewDimension: e.storageTexture.viewDimension ?? '2d',
          }
        : undefined,
      externalTexture: e.externalTexture,
    }));
    this.dynamic = this.entries
      .filter((e) => e.buffer?.hasDynamicOffset)
      .map((e) => e.binding)
      .sort((a, b) => a - b);
  }
}

/** A GPUPipelineLayout. */
export class CompatPipelineLayout {
  label: string;
  readonly bindGroupLayouts: readonly (CompatBindGroupLayout | null)[];
  constructor(descriptor: GPUPipelineLayoutDescriptor) {
    this.label = descriptor.label ?? '';
    this.bindGroupLayouts = [...descriptor.bindGroupLayouts] as unknown as (CompatBindGroupLayout | null)[];
  }
}

/** One bound resource of a bind group. */
export type Bound =
  | { readonly kind: 'buffer'; readonly buffer: CompatBuffer; readonly offset: number; readonly size: number }
  | { readonly kind: 'sampler'; readonly sampler: CompatSampler }
  | { readonly kind: 'view'; readonly view: CompatTextureView };

/**
 * A GPUExternalTexture: the video frame, copied into an rgba8unorm texture of the device when it is imported (WebGL2
 * has no zero-copy video; the roadmap accepts the copy). Sampled values are the frame's sRGB-encoded values, as for
 * WebGPU's `colorSpace: 'srgb'`.
 */
export class CompatExternalTexture {
  label: string;
  /** Always false: the copy stays valid, though WebGPU code imports a new one each frame. */
  readonly expired = false;
  constructor(
    readonly view: CompatTextureView,
    label = '',
  ) {
    this.label = label;
  }
}

/** A GPUBindGroup. */
export class CompatBindGroup {
  readonly id = id();
  label: string;
  readonly layout: CompatBindGroupLayout;
  readonly entries = new Map<number, Bound>();
  /** Why the group is invalid (reported when it was created), else null; a pass treats an invalid group as unset. */
  readonly invalid: string | null = null;
  /** The buffers and textures it binds (an external texture's copy belongs to the device, so it is not listed). */
  readonly uses: Usable[] = [];
  /** Whether it is valid and binds a storage buffer, which a draw reads through a data texture (prepareStorage). */
  readonly storage: boolean = false;
  /** The shared data texture of the group's storage bindings without a dynamic offset (see storageTexture()). */
  private shared: {
    texture: WebGLTexture;
    shift: number;
    rows: Map<number, number>;
    versions: Map<number, number>;
    /** The bindings of `rows` and their rows, in order (read each frame without an iterator). */
    bindings: number[];
    rowOf: number[];
  } | null = null;

  constructor(
    private readonly device: CompatDevice,
    descriptor: GPUBindGroupDescriptor,
  ) {
    this.label = descriptor.label ?? '';
    this.layout = descriptor.layout as unknown as CompatBindGroupLayout;
    const external = new Set<number>();
    let repeated: number | null = null;
    for (const e of descriptor.entries) {
      const r = e.resource as unknown;
      if (repeated === null && this.entries.has(e.binding)) repeated = e.binding;
      if (r instanceof CompatSampler) this.entries.set(e.binding, { kind: 'sampler', sampler: r });
      else if (r instanceof CompatTextureView) this.entries.set(e.binding, { kind: 'view', view: r });
      else if (r instanceof CompatTexture) this.entries.set(e.binding, { kind: 'view', view: r.createView() });
      else if (r instanceof CompatExternalTexture) this.entries.set(e.binding, { kind: 'view', view: r.view });
      else if (r instanceof CompatBuffer)
        this.entries.set(e.binding, { kind: 'buffer', buffer: r, offset: 0, size: r.size });
      else if (r && typeof r === 'object' && (r as GPUBufferBinding).buffer instanceof CompatBuffer) {
        const b = r as GPUBufferBinding & { buffer: CompatBuffer };
        const offset = b.offset ?? 0;
        this.entries.set(e.binding, {
          kind: 'buffer',
          buffer: b.buffer,
          offset,
          size: b.size ?? b.buffer.size - offset,
        });
      } else
        throw new TypeError(
          `Bind group entry ${e.binding} is not a resource of this device; pass a buffer binding, sampler, texture view or external texture made by it`,
        );
      const bound = this.entries.get(e.binding) as Bound;
      if (bound.kind === 'buffer') this.uses.push(bound.buffer);
      else if (bound.kind === 'view' && !(r instanceof CompatExternalTexture)) this.uses.push(bound.view.texture);
      if (r instanceof CompatExternalTexture) external.add(e.binding);
    }
    this.invalid = this.layoutMismatch([...descriptor.entries].length, repeated, external);
    // WebGPU's createBindGroup rules for buffers: the range lies inside the buffer and covers the layout's minimum
    // binding size. Without them a too-small buffer reached the CPU tier, which read past its end (a RangeError).
    if (!this.invalid)
      for (const l of this.layout.entries) {
        const bound = this.entries.get(l.binding);
        if (!l.buffer || bound?.kind !== 'buffer') continue;
        const where = `createBindGroup${this.label ? ` '${this.label}'` : ''} @binding(${l.binding})`;
        if (bound.offset < 0 || bound.offset + bound.size > bound.buffer.size)
          this.invalid = `${where}: bytes ${bound.offset} to ${bound.offset + bound.size} are outside the ${bound.buffer.size}-byte buffer`;
        else if (bound.size < l.buffer.minBindingSize)
          this.invalid = `${where}: the binding is ${bound.size} bytes, below the layout's minimum binding size of ${l.buffer.minBindingSize}`;
        else if ((l.buffer.type ?? 'uniform') !== 'uniform' && bound.size > device.limits.maxStorageBufferBindingSize)
          // A storage binding is read through an RGBA32UI texture 2,048 texels wide: past the limit it would not fit.
          this.invalid = `${where}: the storage binding is ${bound.size} bytes, over this device's maxStorageBufferBindingSize of ${device.limits.maxStorageBufferBindingSize}`;
        if (this.invalid) break;
      }
    // The group's storage bindings share one texture at most maxTextureDimension2D wide and high (storageTexture).
    if (!this.invalid) {
      let rows = 0;
      for (const l of this.layout.entries) {
        const bound = this.entries.get(l.binding);
        if (
          l.buffer &&
          (l.buffer.type ?? 'uniform') !== 'uniform' &&
          !l.buffer.hasDynamicOffset &&
          bound?.kind === 'buffer'
        )
          rows += Math.max(1, Math.ceil(bound.size / 16));
      }
      const most = device.limits.maxTextureDimension2D * device.limits.maxTextureDimension2D;
      if (rows > most)
        this.invalid = `createBindGroup${this.label ? ` '${this.label}'` : ''}: its storage bindings total ${rows * 16} bytes, over the ${most * 16} bytes one WebGL2 data texture holds on this context; split them across bind groups`;
    }
    if (this.invalid) device.validationError(this.invalid);
    else this.storage = this.layout.entries.some((l) => l.buffer && (l.buffer.type ?? 'uniform') !== 'uniform');
  }

  /**
   * Brings up to date every data texture a draw reads this group's storage buffers through: the shared one, and each
   * buffer's own for a binding with a dynamic offset.
   */
  prepareStorage(): void {
    this.storageTexture();
    for (let i = 0; i < this.layout.dynamic.length; i++) {
      const binding = this.layout.dynamic[i],
        type = this.layout.entries.find((l) => l.binding === binding)?.buffer?.type,
        bound = this.entries.get(binding);
      if ((type ?? 'uniform') !== 'uniform' && bound?.kind === 'buffer') bound.buffer.dataTexture();
    }
  }

  /**
   * WebGPU's createBindGroup rules for the entries against the layout (W3C WebGPU, "createBindGroup(descriptor)"
   * validation): as many entries as the layout has, each binding given once and present in the layout, and each resource
   * of the kind its layout entry declares (a buffer binding, a sampler, a texture view, or an external texture or view).
   * Without them a group with an entry the layout lacks bound on the layer and failed on a device (KB-COMPAT-PHONY1).
   */
  private layoutMismatch(given: number, repeated: number | null, external: ReadonlySet<number>): string | null {
    const where = `createBindGroup${this.label ? ` '${this.label}'` : ''}`,
      declared = this.layout.entries;
    if (repeated !== null) return `${where}: binding ${repeated} is given more than once; give each binding one entry`;
    for (const binding of this.entries.keys())
      if (!declared.some((l) => l.binding === binding))
        return `${where}: binding index ${binding} not present in the bind group layout; remove the entry or declare it`;
    if (given !== declared.length)
      return `${where}: number of entries (${given}) did not match the number of entries (${declared.length}) specified in the bind group layout`;
    for (const l of declared) {
      const bound = this.entries.get(l.binding) as Bound,
        want = l.buffer ? 'buffer' : l.sampler ? 'sampler' : 'view';
      if (bound.kind !== want || (external.has(l.binding) && !l.externalTexture))
        return `${where}: binding ${l.binding} needs ${want === 'buffer' ? 'a buffer binding' : want === 'sampler' ? 'a sampler' : l.externalTexture ? 'an external texture or texture view' : 'a texture view'}, as its layout entry declares`;
    }
    return null;
  }

  /**
   * One RGBA32UI texture holding the rows of every storage binding of the group without a dynamic offset, one after
   * another (`rows` gives each binding's first texel), so a pipeline spends one texture unit on them. A binding is
   * copied in again, on the GPU, whenever its buffer changed: texture to texture from the buffer's own data texture,
   * which is brought up to date once per version of the buffer however many groups read it. Null when the group has no
   * such binding. Before 2026-11-12 each group copied each changed buffer whole out of its GL buffer through
   * PIXEL_UNPACK_BUFFER, so a buffer read by six groups went up six times a frame, after a read-back of every compute
   * write into the GL buffer (AMD GPU hunt row 34: 1,140 texSubImage2D and 360 readPixels a frame in the biomes flight).
   */
  storageTexture(): { texture: WebGLTexture; shift: number; rows: ReadonlyMap<number, number> } | null {
    const gl = this.device.gl;
    if (!this.shared) {
      const list: { binding: number; texels: number; from: number; width: number }[] = [];
      const most = this.device.limits.maxTextureDimension2D;
      for (const e of this.layout.entries) {
        const bound = this.entries.get(e.binding);
        if (!e.buffer || e.buffer.type === 'uniform' || e.buffer.hasDynamicOffset || bound?.kind !== 'buffer') continue;
        list.push({
          binding: e.binding,
          texels: Math.max(1, Math.ceil(bound.size / 16)),
          from: bound.offset >> 4,
          width: 1 << rowShift(Math.max(1, Math.ceil(bound.buffer.size / 16)), most),
        });
      }
      if (!list.length) return null;
      const { rows, total } = storageLayout(list, most);
      // Bind groups have no destroy(): the texture goes once the group is collected (GLObjects.own).
      const shift = rowShift(total, most),
        texture = this.device.objects.own(this, gl.createTexture() as WebGLTexture);
      this.device.state.scratch(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, 1 << shift, Math.ceil(total / (1 << shift)));
      this.device.allocated(`the storage texture of bind group '${this.label}'`);
      this.device.replayer.zero(texture, gl.TEXTURE_2D, WORDS, 1, 1 << shift, Math.ceil(total / (1 << shift)), 1);
      this.shared = {
        texture,
        shift,
        rows,
        versions: new Map(),
        bindings: [...rows.keys()],
        rowOf: [...rows.values()],
      };
    }
    const d = this.shared;
    let read = false;
    for (let k = 0; k < d.bindings.length; k++) {
      const binding = d.bindings[k],
        row = d.rowOf[k],
        bound = this.entries.get(binding) as Extract<Bound, { kind: 'buffer' }>,
        buffer = bound.buffer;
      if (buffer.destroyed || !buffer.raw) continue;
      // Writes still waiting change the version when they land: apply them before comparing.
      buffer.drain();
      if (d.versions.get(binding) === buffer.version) continue;
      const texels = Math.max(1, Math.ceil(bound.size / 16)),
        from = bound.offset >> 4,
        width = 1 << rowShift(Math.max(1, Math.ceil(buffer.size / 16)), this.device.limits.maxTextureDimension2D),
        // Few rectangles (the layout lines rows up): copy from the data texture; else rows from the GL buffer.
        source = texelRuns(width, from, 1 << d.shift, row, texels) <= 4 ? buffer.dataTexture() : null,
        fbo = source && buffer.mirrorFramebuffer();
      this.device.state.scratch(gl.TEXTURE_2D, d.texture);
      if (source && fbo) {
        this.device.state.bindReadFramebuffer(fbo);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        read = true;
        copyTexels(gl, 1 << source.shift, from, 1 << d.shift, row, texels);
      } else uploadRows(gl, buffer.gl as WebGLBuffer, 1 << d.shift, row, texels, bound.offset);
      d.versions.set(binding, buffer.version);
    }
    if (read) this.device.state.bindReadFramebuffer(null);
    return d;
  }
}
