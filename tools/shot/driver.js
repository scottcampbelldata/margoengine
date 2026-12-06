// The page side of the shot tool: an init script installed before any of the page's own code runs. It puts the page
// on the shot's clock, so a frame is drawn only when the tool asks for it and every frame is the same on every render:
// - requestAnimationFrame callbacks wait in a queue the tool runs, each told the shot's time; performance.now(),
//   Date.now() and new Date() read that time too, never the wall clock.
// - Math.random is a seeded generator (mulberry32), seeded by the shot.
// - Work the page starts on the GPU or the network (buffer maps, pipelines compiled in the background, queue fences,
//   fetches, image decodes) is tracked, and the tool lets all of it settle after each frame, so a readback started in
//   frame N is always delivered before frame N + 1, however fast the machine is.
// - The shot's MSAA (`msaa` 1 or 4) is forced through what core reads to choose its scene samples, whatever the
//   page's quality tier sets.
// - capture() copies the canvas in the same task the frame was drawn in, before the browser presents it. A WebGPU
//   canvas is read from its own texture on the GPU (the driver adds COPY_SRC to the canvas configuration), so frames do
//   not depend on the browser compositing the canvas: in a session with no desktop, such as a Windows SSH session, the
//   compositor's copy is black while the GPU draws normally. Other canvases (WebGL2) are copied with drawImage.
//   The canvas renders at the shot's size times its supersampling; sub-frames add up in linear light, and the kept
//   frame is their mean taken down to the shot's size by a cubic (KB-SHOT-RESOLVE2), encoded once to 8 bits with
//   a blue-noise dither (pixels.js, installed beside this as globalThis.__margoShotPixels). One sub-frame of an 8-bit canvas at the shot's own size
//   is kept as its bytes are.
// - masks() reads the shot's masks (AOVs) from textures the page gives, through a blit of their first channel into a
//   texture of its own, and works out the sky and water masks from the geometry mask and the camera; recordSky() and
//   skyCoverage() read the pixels the engine's sky drew (@margoengine/sky's coverage record) the same way.
// One self-contained function: Playwright serialises it into the page (page.addInitScript).

/**
 * @param {{ seed: number, start: number, epoch: number, cell: [number, number], cells: number, out: [number, number], msaa: 1 | 4 | null, noise: number[], noiseSize: number, gpu?: boolean }} options
 * `start` is the clock's first reading in milliseconds, `epoch` what Date.now() adds to it; `cell` is one contact
 * sheet thumbnail's size and `cells` how many the sheet holds; `out` is the kept frame's size, `msaa` the forced
 * scene samples (null: the tier's own) and `noise` the blue-noise dither ranks of a `noiseSize` square. `gpu` (a
 * jittered shot, shot.jitter) sums and resolves kept frames on the GPU (capture's `gpu`).
 */
export function installShotDriver({ seed, start, epoch, cell, cells, out, msaa, noise, noiseSize, gpu = false }) {
  if (globalThis.__margoShot) return;
  // Core draws its scene passes with one sample when globalThis.margoLow (the light tier's pixel-ratio cap) is set and
  // four when it is not, and @margoengine/quality sets or deletes it for the tier before the engine is made. An
  // accessor on the window's prototype answers every read whatever the page sets or deletes on the window itself (a
  // delete finds no own property, a write calls the setter), so the shot's count holds from the engine's creation on.
  // The browser's pixel ratio is 1, so a cap of 1 changes no size.
  if (msaa) {
    let asked;
    Object.defineProperty(Object.getPrototypeOf(globalThis), 'margoLow', {
      configurable: true,
      get: () => (msaa === 1 ? 1 : undefined),
      set: (value) => {
        asked = value;
      },
    });
    Object.defineProperty(globalThis, '__margoShotAskedLow', { get: () => asked });
  }
  // mulberry32: a 32-bit state, a full period of 2^32, and the same stream from the same seed on every machine.
  let state = seed >>> 0;
  Math.random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  let now = start;
  Object.defineProperty(performance, 'now', { value: () => now, configurable: true, writable: true });
  const RealDate = Date;
  class ShotDate extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(epoch + now);
    }
    static now() {
      return epoch + now;
    }
  }
  globalThis.Date = ShotDate;

  let queue = new Map(),
    next = 1;
  globalThis.requestAnimationFrame = (callback) => {
    const id = next++;
    queue.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => void queue.delete(id);

  const pending = new Set();
  const track = (promise) => {
    if (promise && typeof promise.then === 'function') {
      pending.add(promise);
      const done = () => pending.delete(promise);
      promise.then(done, done);
    }
    return promise;
  };
  const wrap = (owner, name) => {
    const original = owner?.[name];
    if (typeof original !== 'function') return;
    owner[name] = function (...args) {
      return track(original.apply(this, args));
    };
  };
  const devices = new Set(),
    lostDevices = [];
  // The GPU interfaces are patched where the page's devices live. In a forced-compatibility run
  // (scripts/support/compat-shim.js, MARGO_COMPAT=1) the WebGL2 layer's classes replace the browser's own on the first
  // requestAdapter(), so a patch of the browser's classes now would track nothing the page does: no device, no map, no
  // canvas texture, and a readback could land after the next frame on one render and before it on the other
  // (KB-SHOT-COMPAT-DET1). The patch then waits on the shim's `__margoOnLayer` queue and runs on the layer's classes.
  const patchDevices = () => {
    if (typeof GPUAdapter === 'undefined') return;
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = function (...args) {
      return track(
        request.apply(this, args).then((device) => {
          devices.add(device);
          // A device lost for any reason but its own destruction leaves the page drawing nothing true: shotStep stops
          // the render (gpu-device-lost) and the tool goes on in a new browser.
          device.lost.then((info) => {
            devices.delete(device);
            if (info?.reason !== 'destroyed') lostDevices.push(info?.message || 'no message');
          });
          return device;
        }),
      );
    };
    wrap(GPUBuffer.prototype, 'mapAsync');
    wrap(GPUDevice.prototype, 'createRenderPipelineAsync');
    wrap(GPUDevice.prototype, 'createComputePipelineAsync');
    wrap(GPUDevice.prototype, 'popErrorScope');
    wrap(GPUQueue.prototype, 'onSubmittedWorkDone');
    wrap(GPUShaderModule.prototype, 'getCompilationInfo');
  };
  // The page's own fetch, kept before it is tracked: pngSend posts a frame to the shot tool without settle waiting on it.
  const sendFetch = globalThis.fetch?.bind(globalThis);
  wrap(globalThis, 'fetch');
  wrap(globalThis, 'createImageBitmap');
  for (const name of ['arrayBuffer', 'blob', 'json', 'text']) wrap(globalThis.Response?.prototype, name);
  wrap(globalThis.HTMLImageElement?.prototype, 'decode');

  // Real timers, kept before any page code can replace them: settle() waits a task between checks.
  const realTimeout = setTimeout.bind(globalThis),
    realClear = clearTimeout.bind(globalThis),
    task = () => new Promise((resolve) => realTimeout(resolve, 0));
  const sheet = document.createElement('canvas'),
    frame = document.createElement('canvas'),
    scratch = document.createElement('canvas');
  let sheetContext, frameContext, scratchContext;
  // The running sum of a kept frame's sub-frames in linear light (pixels.js addSubframe), and how many it holds.
  let sum = null,
    summed = 0,
    // The last kept frame before the dither (pixels.js resolveFrame `precise`): RGB floats, sRGB coded 0 to 1.
    precise = null;

  const get = (path) => path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), globalThis);

  // WebGPU canvases: each context's device and format from configure(), and the texture the page drew this frame.
  const canvases = new WeakMap();
  let frameSerial = 0;
  const patchCanvases = () => {
    if (typeof GPUCanvasContext === 'undefined') return;
    const configure = GPUCanvasContext.prototype.configure,
      current = GPUCanvasContext.prototype.getCurrentTexture;
    GPUCanvasContext.prototype.configure = function (config) {
      canvases.set(this.canvas, { device: config.device, format: config.format, texture: null, serial: -1 });
      // COPY_SRC for the CPU read, and TEXTURE_BINDING for a jittered shot's GPU sum.
      return configure.call(this, { ...config, usage: (config.usage ?? 0x10) | 0x01 | (gpu ? 0x04 : 0) });
    };
    GPUCanvasContext.prototype.getCurrentTexture = function () {
      const texture = current.call(this),
        record = canvases.get(this.canvas);
      if (record) {
        record.texture = texture;
        record.serial = frameSerial;
      }
      return texture;
    };
  };
  const patchGPU = () => {
    patchDevices();
    patchCanvases();
  };
  if (globalThis.__margoCompat) (globalThis.__margoOnLayer ??= []).push(patchGPU);
  else patchGPU();
  /**
   * Starts the copy of the texture a WebGPU canvas drew this frame, in this task; resolves its RGBA bytes over black
   * (`rgba`), or for `rgba16float` its half floats (`half`, `stride` 16-bit words a row), row 0 at the top. Null when
   * the canvas is not a WebGPU canvas drawn this frame.
   */
  const readCanvas = (source) => {
    const record = canvases.get(source);
    if (!record?.texture || record.serial !== frameSerial) return null;
    const { device, format, texture } = record,
      { width, height } = texture,
      texel = { bgra8unorm: 4, rgba8unorm: 4, rgba16float: 8 }[format];
    if (!texel)
      throw new Error(
        `the canvas format ${format} is not one the shot tool reads; use bgra8unorm, rgba8unorm or rgba16float`,
      );
    const bytesPerRow = Math.ceil((width * texel) / 256) * 256,
      buffer = device.createBuffer({ size: bytesPerRow * height, usage: 0x01 | 0x08 }),
      encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    return buffer.mapAsync(1).then(() => {
      const data = buffer.getMappedRange();
      if (format === 'rgba16float') {
        const half = new Uint16Array(data).slice();
        buffer.unmap();
        buffer.destroy();
        return { width, height, half, stride: bytesPerRow / 2 };
      }
      const rgba = new Uint8ClampedArray(width * height * 4);
      {
        const bytes = new Uint8Array(data),
          [r, b] = format === 'bgra8unorm' ? [2, 0] : [0, 2];
        for (let y = 0; y < height; y++)
          for (let x = 0, at = y * bytesPerRow, to = y * width * 4; x < width; x++, at += 4, to += 4) {
            rgba[to] = bytes[at + r];
            rgba[to + 1] = bytes[at + 1];
            rgba[to + 2] = bytes[at + b];
            rgba[to + 3] = 255;
          }
      }
      buffer.unmap();
      buffer.destroy();
      return { width, height, rgba };
    });
  };

  // Mask readback: one full-screen triangle per mask copies the texture's first channel (or its depth) into an
  // r32float target with textureLoad, so any single-sample float, normalised or depth texture with TEXTURE_BINDING
  // reads back, whatever its own copy usage and format.
  const readers = new WeakMap();
  const reader = (device) => {
    let found = readers.get(device);
    if (found) return found;
    // `sum` makes the shutter's pipeline: the value as grey reads it (NaN and below 0 as 0, above 1 as 1) added into
    // an r16float target with the blend constant 1 / sub-frames, so the target ends as the shutter's mean.
    // `clamp` false (a light image's luminance) keeps a sum's values above 1.
    const make = (sampleType, type, load, sum = false, vector = false, clamp = true, multisampled = false) => {
      const layout = device.createBindGroupLayout({
          entries: [{ binding: 0, visibility: 2, texture: { sampleType, multisampled } }],
        }),
        value = sum ? (clamp ? `min(select(0.0,v,v>0.0),1.0)` : 'select(0.0,v,v>0.0)') : 'v',
        module = device.createShaderModule({
          code: `@group(0) @binding(0) var source:${type};
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{let p=vec2f(f32((i<<1u)&2u),f32(i&2u));return vec4f(p*2.0-1.0,0.0,1.0);}
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f{let v=${load};return ${vector ? 'vec4f(v,0.0,1.0)' : `vec4f(${value},0.0,0.0,1.0)`};}`,
        });
      const add = { operation: 'add', srcFactor: 'constant', dstFactor: 'one' },
        pipeline = device.createRenderPipeline({
          layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            targets: [
              sum
                ? { format: 'r16float', blend: { color: add, alpha: add } }
                : { format: vector ? 'rg32float' : 'r32float' },
            ],
          },
          primitive: { topology: 'triangle-list' },
        });
      return { layout, pipeline };
    };
    const colour = ['unfilterable-float', 'texture_2d<f32>', 'textureLoad(source,vec2i(p.xy),0).r'],
      depth = ['depth', 'texture_depth_2d', 'textureLoad(source,vec2i(p.xy),0)'],
      // A light image (`linear`): the Rec. 709 luminance of a linear colour texture, NaN and below 0 as 0.
      luma = [
        'unfilterable-float',
        'texture_2d<f32>',
        'max(dot(textureLoad(source,vec2i(p.xy),0).rgb,vec3f(0.2126729,0.7151522,0.072175)),0.0)',
      ];
    found = {
      luma: make(...luma),
      sumLuma: make(...luma, true, false, false),
      color: make(...colour),
      depth: make(...depth),
      sumColor: make(...colour, true),
      sumDepth: make(...depth, true),
      // Two signed channels as they are (a velocity texture): nothing clamped.
      vector: make('unfilterable-float', 'texture_2d<f32>', 'textureLoad(source,vec2i(p.xy),0).rg', false, true),
      // A depth texture's NDC depth as it is (the drawn-sea guard): single-sample, or a multisampled one's sample 0.
      depthValue: make(...depth),
      depthSample: make(
        'depth',
        'texture_depth_multisampled_2d',
        'textureLoad(source,vec2i(p.xy),0)',
        false,
        false,
        true,
        true,
      ),
    };
    readers.set(device, found);
    return found;
  };
  /**
   * A texture's first channel as 8-bit grey, row 0 at the top: 0 to 1 maps to 0 to 255, NaN and below 0 to 0. With
   * `exact` also the values themselves as floats (`value`, NaN and below 0 as 0) and the texture's `format`.
   */
  const checkMask = (name, texture) => {
    if (!texture || typeof texture.createView !== 'function')
      throw new Error(`the page gave no texture for the ${name} mask`);
    if (texture.sampleCount > 1 || texture.dimension !== '2d')
      throw new Error(
        `the ${name} mask must be a single-sample 2D texture (it is ${texture.sampleCount}x ${texture.dimension})`,
      );
    if (!(texture.usage & 4)) throw new Error(`the ${name} mask texture needs TEXTURE_BINDING usage to be read`);
  };
  // The shutter's masks: name to its r16float sum, kept between a kept frame's sub-frames (KB-SHOT-SHUTTERMASK1).
  const shutter = new Map();
  /**
   * Adds sub-frame `sub` of `subs` of a mask into its shutter target, which ends as the mean of the `subs` sub-frames
   * (sub-frame 0 clears it). Resolves the target.
   */
  const sumMask = async (device, name, texture, sub, subs, linear = false) => {
    checkMask(name, texture);
    const { width, height } = texture,
      depth = texture.format.startsWith('depth'),
      { layout, pipeline } = reader(device)[linear ? 'sumLuma' : depth ? 'sumDepth' : 'sumColor'];
    let target = shutter.get(name);
    if (sub === 0 || !target || target.width !== width || target.height !== height || target.device !== device) {
      target?.texture.destroy();
      target = {
        device,
        width,
        height,
        texture: device.createTexture({ size: [width, height], format: 'r16float', usage: 0x10 | 0x04 }),
        count: 0,
      };
      shutter.set(name, target);
    }
    if (target.count !== sub)
      throw new Error(`the ${name} mask summed ${target.count} sub-frames before sub-frame ${sub}`);
    device.pushErrorScope('validation');
    const encoder = device.createCommandEncoder(),
      pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: target.texture.createView(),
            loadOp: sub === 0 ? 'clear' : 'load',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
      }),
      view = texture.createView({
        dimension: '2d',
        mipLevelCount: 1,
        arrayLayerCount: 1,
        ...(depth ? { aspect: 'depth-only' } : {}),
      });
    pass.setPipeline(pipeline);
    pass.setBlendConstant([1 / subs, 1 / subs, 1 / subs, 1 / subs]);
    pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: view }] }));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    const error = await device.popErrorScope();
    if (error)
      throw new Error(`the ${name} mask (${texture.format}) cannot be summed over the shutter: ${error.message}`);
    target.count++;
    return target.texture;
  };
  // `linear`: the texture is a light image's colour, read as its luminance (a shutter's sum is that already).
  const readMask = async (device, name, texture, exact, linear = false) => {
    checkMask(name, texture);
    const depth = texture.format.startsWith('depth'),
      { layout, pipeline } = reader(device)[linear ? 'luma' : depth ? 'depth' : 'color'],
      { width, height } = texture,
      bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    device.pushErrorScope('validation');
    const target = device.createTexture({ size: [width, height], format: 'r32float', usage: 0x10 | 0x01 }),
      buffer = device.createBuffer({ size: bytesPerRow * height, usage: 0x01 | 0x08 }),
      view = texture.createView({
        dimension: '2d',
        mipLevelCount: 1,
        arrayLayerCount: 1,
        ...(depth ? { aspect: 'depth-only' } : {}),
      }),
      encoder = device.createCommandEncoder(),
      pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
      });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: view }] }));
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    const error = await device.popErrorScope();
    if (error) {
      target.destroy();
      buffer.destroy();
      throw new Error(`the ${name} mask (${texture.format}) cannot be read: ${error.message}`);
    }
    await buffer.mapAsync(1);
    const data = new Float32Array(buffer.getMappedRange()),
      grey = new Uint8Array(width * height),
      value = exact ? new Float32Array(width * height) : null,
      stride = bytesPerRow / 4;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const v = data[y * stride + x];
        grey[y * width + x] = v > 0 ? (v >= 1 ? 255 : Math.round(v * 255)) : 0;
        if (value) value[y * width + x] = v > 0 ? v : 0;
      }
    buffer.unmap();
    buffer.destroy();
    target.destroy();
    return value ? { width, height, grey, value, format: texture.format } : { width, height, grey };
  };
  // A depth texture's NDC depth at each pixel, row 0 at the top, as floats (a multisampled one's sample 0, which
  // stands within its pixel): the drawn-sea guard's opaque and surface depth. Resolves a Float32Array of width x height.
  const readDepth = async (device, name, texture) => {
    if (!texture || typeof texture.createView !== 'function' || !texture.format?.startsWith('depth'))
      throw new Error(`the page gave no depth texture for the ${name} depth`);
    if (!(texture.usage & 4)) throw new Error(`the ${name} depth texture needs TEXTURE_BINDING usage to be read`);
    const { layout, pipeline } = reader(device)[texture.sampleCount > 1 ? 'depthSample' : 'depthValue'],
      { width, height } = texture,
      bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    device.pushErrorScope('validation');
    const target = device.createTexture({ size: [width, height], format: 'r32float', usage: 0x10 | 0x01 }),
      buffer = device.createBuffer({ size: bytesPerRow * height, usage: 0x01 | 0x08 }),
      view = texture.createView({ dimension: '2d', mipLevelCount: 1, arrayLayerCount: 1, aspect: 'depth-only' }),
      encoder = device.createCommandEncoder(),
      pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
      });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: view }] }));
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    const error = await device.popErrorScope();
    if (error) {
      target.destroy();
      buffer.destroy();
      throw new Error(`the ${name} depth (${texture.format}) cannot be read: ${error.message}`);
    }
    await buffer.mapAsync(1);
    const data = new Float32Array(buffer.getMappedRange()),
      value = new Float32Array(width * height),
      stride = bytesPerRow / 4;
    for (let y = 0; y < height; y++) value.set(data.subarray(y * stride, y * stride + width), y * width);
    buffer.unmap();
    buffer.destroy();
    target.destroy();
    return value;
  };
  // A two-channel float texture (TAA's rg16float velocity) read exactly: x then y of each pixel as floats, signed and
  // unclamped, row 0 at the top. Resolves {width, height, vector, format}.
  const readVector = async (device, name, texture) => {
    checkMask(name, texture);
    const { layout, pipeline } = reader(device).vector,
      { width, height } = texture,
      bytesPerRow = Math.ceil((width * 8) / 256) * 256;
    device.pushErrorScope('validation');
    const target = device.createTexture({ size: [width, height], format: 'rg32float', usage: 0x10 | 0x01 }),
      buffer = device.createBuffer({ size: bytesPerRow * height, usage: 0x01 | 0x08 }),
      encoder = device.createCommandEncoder(),
      pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
      });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: texture.createView() }] }));
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    const error = await device.popErrorScope();
    if (error) {
      target.destroy();
      buffer.destroy();
      throw new Error(`the ${name} vectors (${texture.format}) cannot be read: ${error.message}`);
    }
    await buffer.mapAsync(1);
    const data = new Float32Array(buffer.getMappedRange()),
      vector = new Float32Array(width * height * 2),
      stride = bytesPerRow / 4;
    for (let y = 0; y < height; y++) vector.set(data.subarray(y * stride, y * stride + width * 2), y * width * 2);
    buffer.unmap();
    buffer.destroy();
    target.destroy();
    return { width, height, vector, format: texture.format };
  };
  // A jittered shot (shot.jitter) keeps its kept frame on the GPU: every sub-frame's canvas adds in linear light into a
  // float sum on the GPU (ping-pong rgba32float targets: float32 blending is an optional feature), and the last one is
  // resolved there by the same maths as pixels.js resolveFrame (the cubic down to the frame's size, the mean, the sRGB
  // encode, the overlay and the triangular blue-noise dither), in float32 where resolveFrame uses float64. One 8-bit
  // frame comes back a kept frame, where the CPU path read every sub-frame's canvas back and summed it in script: at
  // 7680 x 4320 that read and sum was 80 percent of a frame's time (docs/limits.md, KB-SHOT-GPUSUM1).
  const gpuSums = new WeakMap();
  const gpuSum = (device) => {
    let found = gpuSums.get(device);
    if (found) return found;
    const triangle = `@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{let p=vec2f(f32((i<<1u)&2u),f32(i&2u));return vec4f(p*2.0-1.0,0.0,1.0);}`;
    const pipeline = (code, targets) => {
      const module = device.createShaderModule({ code: `${triangle}\n${code}` });
      return device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: targets.map((format) => ({ format })) },
        primitive: { topology: 'triangle-list' },
      });
    };
    // The sum: the canvas's sRGB codes through the same 256-entry table as addSubframe (8-bit canvases), or a half-float
    // canvas clamped to 0 to 1 (NaN and below 0 as 0) and decoded, added to the sum before it.
    const add = pipeline(
      `@group(0) @binding(0) var frame:texture_2d<f32>;
@group(0) @binding(1) var before:texture_2d<f32>;
@group(0) @binding(2) var<storage,read> table:array<f32,256>;
@group(0) @binding(3) var<uniform> mode:vec4u;
fn decode(c:f32)->f32{
  if(mode.y==0u){return table[u32(c*255.0+0.5)];}
  let v=min(select(0.0,c,c>0.0),1.0);
  return select(pow((v+0.055)/1.055,2.4),v/12.92,v<=0.04045);
}
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f{
  let c=textureLoad(frame,vec2i(p.xy),0);
  var v=vec3f(decode(c.r),decode(c.g),decode(c.b));
  if(mode.x==1u){v+=textureLoad(before,vec2i(p.xy),0).rgb;}
  return vec4f(v,1.0);
}`,
      ['rgba32float'],
    );
    // The cubic across: output column j of row y takes taps[j] = (first, count, offset) of weights.
    const across = pipeline(
      `@group(0) @binding(0) var sum:texture_2d<f32>;
@group(0) @binding(1) var<storage,read> taps:array<u32>;
@group(0) @binding(2) var<storage,read> weights:array<f32>;
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f{
  let j=u32(p.x);let y=i32(p.y);
  var v=vec3f(0.0);
  for(var k=0u;k<taps[j*3u+1u];k++){v+=textureLoad(sum,vec2i(i32(taps[j*3u]+k),y),0).rgb*weights[taps[j*3u+2u]+k];}
  return vec4f(v,1.0);
}`,
      ['rgba32float'],
    );
    // The cubic down, the mean, the encode, the overlay and the dither (resolveFrame), into the 8-bit frame and the
    // precise frame (the encoded value before the dither).
    const finish = pipeline(
      `@group(0) @binding(0) var rows:texture_2d<f32>;
@group(0) @binding(1) var<storage,read> taps:array<u32>;
@group(0) @binding(2) var<storage,read> weights:array<f32>;
@group(0) @binding(3) var<storage,read> noise:array<f32>;
@group(0) @binding(4) var overlay:texture_2d<f32>;
@group(0) @binding(5) var<uniform> o:vec4u;
struct Out{@location(0) frame:vec4f,@location(1) exact:vec4f};
fn srgb(v:f32)->f32{return select(1.055*pow(v,1.0/2.4)-0.055,v*12.92,v<=0.0031308);}
@fragment fn fs(@builtin(position) p:vec4f)->Out{
  let x=u32(p.x);let i=u32(p.y);let n=o.y;let count=f32(o.x);
  var line=vec3f(0.0);
  for(var k=0u;k<taps[i*3u+1u];k++){line+=textureLoad(rows,vec2i(i32(x),i32(taps[i*3u]+k)),0).rgb*(weights[taps[i*3u+2u]+k]/count);}
  let shift=array<vec2u,3>(vec2u(0u,0u),vec2u(n/2u+3u,n/3u),vec2u(n/3u,n/2u+5u));
  let cov=select(vec4f(0.0),textureLoad(overlay,vec2i(i32(x),i32(i)),0),o.z==1u);
  let cover=floor(cov.a*255.0+0.5);
  var frame=vec4f(0.0,0.0,0.0,1.0);var exact=vec4f(0.0,0.0,0.0,1.0);
  for(var c=0u;c<3u;c++){
    let v=line[c];
    let scene=select(select(srgb(v),1.0,v>=1.0),0.0,v<=0.0);
    let encoded=select(scene,floor(cov[c]*255.0+0.5)/255.0+(1.0-cover/255.0)*scene,cover>0.0);
    let rank=noise[((i+shift[c].y)%n)*n+((x+shift[c].x)%n)];
    let u=(rank+0.5)/f32(n*n);
    var t=select(1.0-sqrt(2.0-2.0*u),sqrt(2.0*u)-1.0,u<0.5);
    if(encoded<=0.0||encoded>=1.0||cover==255.0){t=0.0;}
    frame[c]=clamp(floor(encoded*255.0+t+0.5),0.0,255.0)/255.0;
    exact[c]=encoded;
  }
  return Out(frame,exact);
}`,
      ['rgba8unorm', 'rgba32float'],
    );
    const table = device.createBuffer({ size: 256 * 4, usage: 0x80 | 0x08 }),
      values = new Float32Array(256);
    for (let k = 0; k < 256; k++) values[k] = globalThis.__margoShotPixels.srgbToLinear(k / 255);
    device.queue.writeBuffer(table, 0, values);
    found = { add, across, finish, table, sized: null };
    gpuSums.set(device, found);
    return found;
  };
  // The targets of one canvas and frame size: the two sums, the rows of the cubic across, the frame and the precise
  // frame, and the taps of both cubics; made again when a size changes.
  const gpuTargets = (device, sums, width, height) => {
    const key = `${width}x${height}>${out[0]}x${out[1]}`;
    if (sums.sized?.key === key) return sums.sized;
    for (const resource of sums.sized?.owned ?? []) resource.destroy();
    const texture = (w, h, format, usage) => device.createTexture({ size: [w, h], format, usage }),
      P = globalThis.__margoShotPixels,
      tapBuffers = (from, to) => {
        const w = P.cubicWeights(from, to),
          taps = new Uint32Array(to * 3);
        for (let j = 0; j < to; j++) taps.set([w.first[j], w.count[j], w.offset[j]], j * 3);
        const tapBuffer = device.createBuffer({ size: taps.byteLength, usage: 0x80 | 0x08 }),
          weightBuffer = device.createBuffer({ size: Math.max(4, w.weights.length * 4), usage: 0x80 | 0x08 });
        device.queue.writeBuffer(tapBuffer, 0, taps);
        device.queue.writeBuffer(weightBuffer, 0, Float32Array.from(w.weights));
        return [tapBuffer, weightBuffer];
      },
      noiseBuffer = device.createBuffer({ size: noise.length * 4, usage: 0x80 | 0x08 }),
      sized = {
        key,
        sums: [texture(width, height, 'rgba32float', 0x10 | 0x04), texture(width, height, 'rgba32float', 0x10 | 0x04)],
        rows: texture(out[0], height, 'rgba32float', 0x10 | 0x04),
        frame: texture(out[0], out[1], 'rgba8unorm', 0x10 | 0x01),
        precise: texture(out[0], out[1], 'rgba32float', 0x10 | 0x01),
        overlay: texture(out[0], out[1], 'rgba8unorm', 0x04 | 0x02),
        across: tapBuffers(width, out[0]),
        down: tapBuffers(height, out[1]),
        noise: noiseBuffer,
        mode: [0, 1].map(() => device.createBuffer({ size: 16, usage: 0x40 | 0x08 })),
        options: device.createBuffer({ size: 16, usage: 0x40 | 0x08 }),
        count: 0,
      };
    device.queue.writeBuffer(noiseBuffer, 0, Float32Array.from(noise));
    sized.owned = [
      ...sized.sums,
      sized.rows,
      sized.frame,
      sized.precise,
      sized.overlay,
      ...sized.across,
      ...sized.down,
      noiseBuffer,
      ...sized.mode,
      sized.options,
    ];
    sums.sized = sized;
    return sized;
  };
  // One full-screen triangle of `pipeline` into `targets`, its group 0 bound to `entries` in binding order.
  const fullScreen = (device, encoder, pipeline, targets, entries) => {
    const pass = encoder.beginRenderPass({
      colorAttachments: targets.map((target) => ({
        view: target.createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
      })),
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: entries.map((resource, binding) => ({
          binding,
          resource: resource instanceof GPUBuffer ? { buffer: resource } : resource.createView(),
        })),
      }),
    );
    pass.draw(3);
    pass.end();
  };
  /**
   * Adds sub-frame `sub` of `subs` of a WebGPU canvas into its GPU sum, submitted in this task (before the browser
   * presents the canvas). Resolves nothing: the frame stays on the GPU until the last sub-frame.
   */
  const gpuAdd = (record, sub) => {
    const { device, format, texture } = record,
      half = format === 'rgba16float';
    if (!half && format !== 'bgra8unorm' && format !== 'rgba8unorm')
      throw new Error(
        `the canvas format ${format} is not one the shot tool reads; use bgra8unorm, rgba8unorm or rgba16float`,
      );
    const sums = gpuSum(device),
      sized = gpuTargets(device, sums, texture.width, texture.height);
    if (sub === 0) sized.count = 0;
    if (sized.count !== sub) throw new Error(`the frame summed ${sized.count} sub-frames before sub-frame ${sub}`);
    const into = sized.sums[sub % 2],
      before = sized.sums[(sub + 1) % 2],
      mode = sized.mode[sub % 2];
    device.queue.writeBuffer(mode, 0, new Uint32Array([sub === 0 ? 0 : 1, half ? 1 : 0, 0, 0]));
    const encoder = device.createCommandEncoder();
    fullScreen(device, encoder, sums.add, [into], [texture, before, sums.table, mode]);
    device.queue.submit([encoder.finish()]);
    sized.count++;
  };
  /**
   * The kept frame from the GPU sum of `subs` sub-frames: resolved on the GPU and read back as RGBA bytes (and, with
   * `precise`, the precise frame as RGB floats).
   */
  const gpuResolve = async (device, subs, overlayBytes, wantPrecise) => {
    const sums = gpuSum(device),
      sized = sums.sized;
    if (!sized || sized.count !== subs)
      throw new Error(`the frame summed ${sized?.count ?? 0} sub-frames, not ${subs}`);
    const [w, h] = out;
    if (overlayBytes)
      device.queue.writeTexture({ texture: sized.overlay }, overlayBytes, { bytesPerRow: w * 4 }, [w, h]);
    device.queue.writeBuffer(sized.options, 0, new Uint32Array([subs, noiseSize, overlayBytes ? 1 : 0, 0]));
    device.pushErrorScope('validation');
    const encoder = device.createCommandEncoder();
    fullScreen(device, encoder, sums.across, [sized.rows], [sized.sums[(subs - 1) % 2], ...sized.across]);
    fullScreen(
      device,
      encoder,
      sums.finish,
      [sized.frame, sized.precise],
      [sized.rows, ...sized.down, sized.noise, sized.overlay, sized.options],
    );
    const rowBytes = Math.ceil((w * 4) / 256) * 256,
      frameBuffer = device.createBuffer({ size: rowBytes * h, usage: 0x01 | 0x08 }),
      preciseRow = Math.ceil((w * 16) / 256) * 256,
      preciseBuffer = wantPrecise ? device.createBuffer({ size: preciseRow * h, usage: 0x01 | 0x08 }) : null;
    encoder.copyTextureToBuffer({ texture: sized.frame }, { buffer: frameBuffer, bytesPerRow: rowBytes }, [w, h]);
    if (preciseBuffer)
      encoder.copyTextureToBuffer({ texture: sized.precise }, { buffer: preciseBuffer, bytesPerRow: preciseRow }, [
        w,
        h,
      ]);
    device.queue.submit([encoder.finish()]);
    const error = await device.popErrorScope();
    if (error) throw new Error(`the GPU resolve of the frame failed: ${error.message}`);
    await frameBuffer.mapAsync(1);
    const bytes = new Uint8Array(frameBuffer.getMappedRange()),
      rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) rgba.set(bytes.subarray(y * rowBytes, y * rowBytes + w * 4), y * w * 4);
    frameBuffer.unmap();
    frameBuffer.destroy();
    let floats = null;
    if (preciseBuffer) {
      await preciseBuffer.mapAsync(1);
      const data = new Float32Array(preciseBuffer.getMappedRange()),
        stride = preciseRow / 4;
      floats = new Float32Array(w * h * 3);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          for (let c = 0; c < 3; c++) floats[(y * w + x) * 3 + c] = data[y * stride + x * 4 + c];
      preciseBuffer.unmap();
      preciseBuffer.destroy();
    }
    return { rgba, precise: floats };
  };
  // Sub-pixel jitter of a jittered shot's sub-frames: the engine camera's projection shifted by `offset` canvas pixels
  // (x right, y down) through core's `Camera.project` hook, a clip-space shift of the view-projection as
  // @margoengine/headless/accumulate's renderAccumulated makes (Haeberli and Akeley 1990). The culling planes follow
  // the shifted matrix.
  const jitters = new WeakMap();
  const jitterOf = (enginePath) => {
    const engineValue = get(enginePath),
      camera = engineValue?.camera;
    if (!camera || !engineValue.canvas) throw new Error(`no engine camera at ${enginePath} to jitter`);
    let state = jitters.get(camera);
    if (!state) {
      state = { offset: [0, 0], canvas: engineValue.canvas };
      const prior = camera.project;
      camera.project = function (outMatrix, aspect, webgpu) {
        if (prior) prior.call(this, outMatrix, aspect, webgpu);
        else {
          const f = 1 / Math.tan((this.fov * Math.PI) / 360),
            d = this.near - this.far;
          outMatrix[0] = f / aspect;
          outMatrix[5] = f;
          outMatrix[10] = webgpu ? -this.near / d : (this.far + this.near) / d;
          outMatrix[11] = -1;
          outMatrix[14] = webgpu ? (-this.far * this.near) / d : (2 * this.far * this.near) / d;
        }
        outMatrix[8] -= (2 * state.offset[0]) / state.canvas.width;
        outMatrix[9] += (2 * state.offset[1]) / state.canvas.height;
      };
      jitters.set(camera, state);
    }
    return { camera, state };
  };
  /**
   * Sky and water from the geometry mask: a pixel with no geometry (below 128) is water when its view ray through the
   * pixel centre meets the plane y = `level` in front of the camera, and sky when it does not. Perspective cameras.
   */
  const splitHorizon = ({ width, height, grey }, camera, level) => {
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
      cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
      unit = (a) => {
        const l = Math.hypot(a[0], a[1], a[2]);
        return [a[0] / l, a[1] / l, a[2] / l];
      };
    const eye = [...camera.position],
      f = unit(sub([...camera.target], eye)),
      r = unit(cross(f, [...(camera.up ?? [0, 1, 0])])),
      u = cross(r, f),
      t = Math.tan((camera.fov * Math.PI) / 360),
      aspect = width / height,
      rise = level - eye[1],
      sky = new Uint8Array(width * height),
      water = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const ny = (1 - (2 * (y + 0.5)) / height) * t;
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (grey[i] >= 128) continue;
        const dy = f[1] + r[1] * ((2 * (x + 0.5)) / width - 1) * t * aspect + u[1] * ny;
        (dy !== 0 && rise / dy > 0 ? water : sky)[i] = 255;
      }
    }
    return { sky: { width, height, grey: sky }, water: { width, height, grey: water } };
  };
  const maskCanvas = document.createElement('canvas');
  const hex = async (bytes) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  // In pieces: one call with millions of arguments overflows the stack.
  const base64 = (bytes) => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  // The masks after a frame, name to {width, height, grey} at the canvas size, taken to the frame's size: a
  // supersampled render's masks are area filtered, so an edge pixel holds the share of it each mask covers. Resolves
  // name: {sha256 of the grey bytes, mean 0 to 1, png in base64 when `png`}. A mask read exactly (a depth mask) also
  // gives `exact`, its floats at the frame's size in base64 (the largest value of each pixel's footprint), and its
  // texture's `format`.
  const pack = async (read, png) => {
    const result = {};
    for (const name of Object.keys(read)) {
      const width = out[0],
        height = out[1],
        grey = globalThis.__margoShotPixels.resampleMask({ ...read[name], outWidth: width, outHeight: height });
      let sum = 0;
      for (let i = 0; i < grey.length; i++) sum += grey[i];
      result[name] = { sha256: await hex(grey), mean: sum / (255 * grey.length) };
      if (read[name].value) {
        // A light image is the mean light of each pixel's footprint; a nearness mask its nearest surface.
        const value = globalThis.__margoShotPixels[read[name].linear ? 'resampleLight' : 'resampleNearness']({
          ...read[name],
          outWidth: width,
          outHeight: height,
        });
        result[name].exact = base64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        result[name].format = read[name].format;
        if (read[name].linear) result[name].linear = true;
      }
      if (png) {
        if (maskCanvas.width !== width || maskCanvas.height !== height) {
          maskCanvas.width = width;
          maskCanvas.height = height;
        }
        const context = maskCanvas.getContext('2d', { alpha: false }),
          image = context.createImageData(width, height);
        for (let i = 0; i < grey.length; i++) {
          image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = grey[i];
          image.data[i * 4 + 3] = 255;
        }
        context.putImageData(image, 0, 0);
        result[name].png = await encode(maskCanvas);
      }
    }
    return result;
  };
  // The engine's sky that records its coverage (`@margoengine/sky`): the plugin of its scene with a coverageTexture.
  const skyOf = (engine) => {
    const plugins = get(engine)?.scene?.plugins;
    if (plugins)
      for (const plugin of plugins.values()) if (plugin && 'coverageTexture' in plugin && plugin.options) return plugin;
  };
  globalThis.__margoShot = {
    get time() {
      return now;
    },
    get pending() {
      return pending.size;
    },
    get queued() {
      return queue.size;
    },
    /** The messages of the page's GPU devices lost since it loaded (not those it destroyed itself). */
    get lost() {
      return [...lostDevices];
    },
    get,
    /** Runs the queued frame callbacks at `time` milliseconds; returns how many ran. */
    frame(time) {
      now = time;
      frameSerial++;
      const run = queue;
      queue = new Map();
      for (const callback of run.values()) callback(time);
      return run.size;
    },
    /** Shifts the engine camera's next frames by `offset` canvas pixels, [x right, y down] (a jittered shot's sub-frame). */
    jitter(enginePath, offset) {
      const { state } = jitterOf(enginePath);
      state.offset = [offset[0], offset[1]];
    },
    /** The engine camera's view-projection with the jitter of its last frame taken out, column-major, as an array. */
    unjittered(enginePath) {
      const { camera, state } = jitterOf(enginePath),
        m = Array.from(camera.matrix),
        x = (2 * state.offset[0]) / state.canvas.width,
        y = (-2 * state.offset[1]) / state.canvas.height;
      for (let c = 0; c < 16; c += 4) {
        m[c] -= x * m[c + 3];
        m[c + 1] -= y * m[c + 3];
      }
      return m;
    },
    /**
     * Waits until no tracked work is in flight across two checks a task apart: the GPU queues done, every map,
     * pipeline and fetch settled, and what their handlers started settled too. Throws past `rounds` checks.
     * `queues: false` leaves the GPU queues running: every promise the page holds on the GPU (maps, queue fences,
     * pipelines, error scopes) is still settled, so nothing the page can see waits on timing, while the GPU draws one
     * sub-frame as the next is encoded (a jittered shot between its sub-frames, KB-SHOT-GPUSUM1).
     */
    async settle(rounds = 400, limitMs = 120_000, { queues = true } = {}) {
      let timer;
      // wall-clock: a bound on a wait that normally ends in milliseconds; it fails the shot naming what hung.
      const stuck = new Promise((_, reject) => {
          timer = realTimeout(
            () =>
              reject(new Error(`${pending.size} GPU or network operations were still in flight after ${limitMs} ms`)),
            limitMs,
          );
        }),
        waits = (work) => Promise.race([work, stuck]);
      stuck.catch(() => {});
      try {
        for (let round = 0, calm = 0; round < rounds; round++) {
          if (queues) await waits(Promise.allSettled([...devices].map((device) => device.queue.onSubmittedWorkDone())));
          while (pending.size) await waits(Promise.allSettled([...pending]));
          await task();
          calm = pending.size ? 0 : calm + 1;
          if (calm >= 2) return round;
        }
      } finally {
        realClear(timer);
      }
      throw new Error(`the page kept starting GPU or network work for ${rounds} checks after a frame`);
    },
    /**
     * Copies `canvas` as the viewer sees it (over black) as sub-frame `sub` of `subs` of the kept frame. Call in the
     * same task as frame(): after it, the browser presents the canvas and the drawing is gone. The copy starts in this
     * task. The last sub-frame makes the kept frame (hash(), png()); `overlay` (shot.page.overlay) names the page's function
     * that draws its overlay at the frame's size after it, laid over the resolved frame (pixels.js resolveFrame). Resolves the frame's size, the canvas's (`render`),
     * how it was read (`gpu` for a WebGPU canvas read from its texture, `2d` otherwise) and whether the frame is done.
     */
    async capture(selector, { sub = 0, subs = 1, overlay = null, gpu: onGpu = false, precise: keep = false } = {}) {
      const source = document.querySelector(selector);
      if (!source) throw new Error(`no canvas matches ${selector}`);
      if (frame.width !== out[0] || frame.height !== out[1]) {
        frame.width = out[0];
        frame.height = out[1];
        frameContext = frame.getContext('2d', { alpha: false, willReadFrequently: true });
      }
      if (onGpu) {
        // A jittered shot: the sub-frame adds into the GPU sum in this task; the last one is resolved on the GPU.
        const record = canvases.get(source);
        if (!gpu || !record?.texture || record.serial !== frameSerial)
          throw new Error('a jittered shot needs a WebGPU canvas drawn this frame, configured after the shot driver');
        gpuAdd(record, sub);
        const render = [source.width, source.height];
        if (sub < subs - 1) return { size: [...out], render, via: 'gpu', done: false };
        let over = null;
        if (overlay) {
          const hook = get(overlay);
          if (typeof hook !== 'function') throw new Error(`${overlay} is not a function in the page`);
          const drawn = await hook({ width: out[0], height: out[1] });
          if (drawn?.width !== out[0] || drawn?.height !== out[1] || drawn.rgba?.length !== out[0] * out[1] * 4)
            throw new Error(
              `${overlay} gave a layer of ${drawn?.width} x ${drawn?.height}, not the frame's ${out[0]} x ${out[1]} RGBA bytes`,
            );
          over = drawn.rgba;
        }
        const resolved = await gpuResolve(record.device, subs, over, keep);
        frameContext.putImageData(new ImageData(resolved.rgba, out[0], out[1]), 0, 0);
        precise = resolved.precise;
        return { size: [...out], render, via: 'gpu', done: true };
      }
      const reading = readCanvas(source),
        width = source.width,
        height = source.height,
        via = reading ? 'gpu' : '2d';
      let pixels;
      if (reading) {
        pixels = await reading;
        if (pixels.width !== width || pixels.height !== height)
          throw new Error(`the canvas texture is ${pixels.width} x ${pixels.height}, the canvas ${width} x ${height}`);
      } else {
        if (scratch.width !== width || scratch.height !== height) {
          scratch.width = width;
          scratch.height = height;
          scratchContext = scratch.getContext('2d', { alpha: false, willReadFrequently: true });
        }
        scratchContext.fillStyle = '#000';
        scratchContext.fillRect(0, 0, width, height);
        scratchContext.drawImage(source, 0, 0);
        pixels = { width, height, rgba: scratchContext.getImageData(0, 0, width, height).data };
      }
      const result = (done) => ({ size: [...out], render: [width, height], via, done });
      const P = globalThis.__margoShotPixels;
      // The page's overlay (shot.page.overlay: captions, cards), drawn at the frame's own size after the last sub-frame,
      // and laid over the frame once it is resolved, so it never passes through the cubic (KB-SHOT-RESOLVE3).
      const layer = async () => {
        if (!overlay || sub < subs - 1) return null;
        const hook = get(overlay);
        if (typeof hook !== 'function') throw new Error(`${overlay} is not a function in the page`);
        const drawn = await hook({ width: out[0], height: out[1] });
        if (drawn?.width !== out[0] || drawn?.height !== out[1] || drawn.rgba?.length !== out[0] * out[1] * 4)
          throw new Error(
            `${overlay} gave a layer of ${drawn?.width} x ${drawn?.height}, not the frame's ${out[0]} x ${out[1]} RGBA bytes`,
          );
        return drawn.rgba;
      };
      // One sub-frame of 8-bit pixels at the frame's own size: the bytes as they are.
      if (subs === 1 && pixels.rgba && width === out[0] && height === out[1]) {
        const over = await layer();
        if (over) P.overlayBytes(pixels.rgba, over);
        frameContext.putImageData(new ImageData(pixels.rgba, width, height), 0, 0);
        // Nothing was resolved: the precise frame is the 8-bit one, made from these bytes when it is asked for.
        precise = pixels.rgba;
        return result(true);
      }
      if (sub === 0) {
        sum = new Float32Array(width * height * 3);
        summed = 0;
      }
      if (!sum || sum.length !== width * height * 3)
        throw new Error(`sub-frame ${sub} of ${subs} changed the canvas size to ${width} x ${height}`);
      P.addSubframe(sum, pixels);
      summed++;
      if (sub < subs - 1) return result(false);
      if (summed !== subs) throw new Error(`the frame summed ${summed} sub-frames, not ${subs}`);
      const over = await layer();
      const rgba = P.resolveFrame({
        sum,
        width,
        height,
        count: subs,
        outWidth: out[0],
        outHeight: out[1],
        noise,
        noiseSize,
        precise: (precise =
          precise instanceof Float32Array && precise.length === out[0] * out[1] * 3
            ? precise
            : new Float32Array(out[0] * out[1] * 3)),
        overlay: over,
      });
      frameContext.putImageData(new ImageData(rgba, out[0], out[1]), 0, 0);
      sum = null;
      return result(true);
    },
    /** What core reads to pick its scene samples now: 1 or 4 (sceneSamples of an engine without exactSize). */
    get samples() {
      return globalThis.margoLow || /Mobi|Android/.test(navigator.userAgent) ? 1 : 4;
    },
    /** SHA-256 of the RGBA bytes of the last capture, as hex. */
    async hash() {
      const pixels = frameContext.getImageData(0, 0, frame.width, frame.height).data,
        digest = new Uint8Array(await crypto.subtle.digest('SHA-256', pixels));
      return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    },
    /** The last capture as PNG bytes, in base64. */
    png: () => encode(frame),
    /**
     * Encodes the last capture as PNG and posts it to the shot tool's dev server as frame `id` (render.mjs frameSink),
     * without waiting: toBlob copies the canvas now, the browser encodes it off the page's thread while the next frame
     * is drawn, and the bytes go over HTTP, not as base64 through the page (KB-SHOT-GPUSUM1). A failure is a console
     * error, which fails the render.
     */
    pngSend(id) {
      frame.toBlob((blob) => {
        if (!blob) return console.error(`the browser could not encode frame ${id} as PNG`);
        sendFetch(`/__margo-shot/frame/${encodeURIComponent(id)}`, { method: 'POST', body: blob }).then(
          (response) => response.ok || console.error(`frame ${id} did not reach the shot tool: ${response.status}`),
          (error) => console.error(`frame ${id} did not reach the shot tool: ${error.message}`),
        );
      }, 'image/png');
    },
    /**
     * The last capture before its dither and 8 bits (KB-LOOK-TV-TINTRES1), in base64: little-endian float32 RGB rows,
     * sRGB coded 0 to 1, the frame's size, row 0 at the top.
     */
    precise() {
      if (!precise) throw new Error('no frame has been captured, so there is no precise frame');
      if (!(precise instanceof Float32Array)) {
        const bytes = precise;
        precise = new Float32Array((bytes.length / 4) * 3);
        for (let i = 0; i < bytes.length / 4; i++)
          for (let c = 0; c < 3; c++) precise[i * 3 + c] = bytes[i * 4 + c] / 255;
      }
      return base64(new Uint8Array(precise.buffer, precise.byteOffset, precise.byteLength));
    },
    /**
     * The shot's masks after a frame: `hook` (a page function) gives {device, textures: {name: GPUTexture}} for the
     * masks the page draws; `derived` names sky and water, worked out from `geometry` and the engine's camera with
     * the plane y = `horizon.y`. Resolves name: {sha256 of the grey bytes, mean 0 to 1, png in base64 when `png`};
     * a page mask named in `exact` also has `exact` (its floats in base64) and `format`. A page texture named in
     * `linear` is a light image (a linear colour, such as the sky's pre-haze scene colour): read as its luminance,
     * unclamped, the shutter's mean, area filtered to the frame's size, in `exact` with `linear` true.
     */
    async masks({
      hook,
      names,
      derived,
      horizon,
      engine,
      png,
      exact = [],
      vectors = [],
      linear = [],
      sub = 0,
      subs = 1,
    }) {
      const give = get(hook);
      if (typeof give !== 'function') throw new Error(`${hook} is not a function in the page`);
      const given = await give({ names: names.filter((name) => !derived.includes(name)), vectors });
      if (!given?.device || !given.textures)
        throw new Error(`${hook} must return {device, textures: {name: GPUTexture}}`);
      const read = {};
      if (subs > 1) {
        // A kept frame of sub-frames over the shutter is their mean, so its masks are too: each pixel the share of the
        // open shutter it showed that mask (KB-SHOT-SHUTTERMASK1: the last sub-frame's masks alone put ground the frame
        // blurred with its neighbours inside the lit and shadow interiors). A mask's exact values stay the last
        // sub-frame's, the one the probe's view-projection is of.
        const sums = {};
        for (const name of names)
          if (!derived.includes(name))
            sums[name] = await sumMask(given.device, name, given.textures[name], sub, subs, linear.includes(name));
        if (sub < subs - 1) return null;
        for (const name of names) {
          if (derived.includes(name)) continue;
          if (linear.includes(name)) {
            // A light image's floats are the shutter's mean, as the frame is.
            const mean = await readMask(given.device, name, sums[name], true);
            read[name] = { ...mean, format: given.textures[name].format, linear: true };
            continue;
          }
          read[name] = await readMask(given.device, name, sums[name], false);
          if (exact.includes(name)) {
            const last = await readMask(given.device, name, given.textures[name], true);
            read[name] = { ...read[name], value: last.value, format: last.format };
          }
        }
      } else
        for (const name of names)
          if (!derived.includes(name)) {
            const light = linear.includes(name);
            read[name] = await readMask(given.device, name, given.textures[name], light || exact.includes(name), light);
            if (light) read[name].linear = true;
          }
      if (derived.length) {
        const camera = get(engine)?.camera;
        if (!camera) throw new Error(`no engine camera at ${engine} for the sky and water masks`);
        const split = splitHorizon(read.geometry, camera, horizon.y);
        for (const name of derived) read[name] = split[name];
      }
      const packed = await pack(Object.fromEntries(names.map((name) => [name, read[name]])), png);
      // Vectors (TAA's velocity): the last sub-frame's, the one the probe's view-projection is of, in uv at the frame's
      // size, with the page's jitter difference for them (`jitter`, name: [x, y] in uv) to take out.
      for (const name of vectors) {
        const texture = given.textures[name];
        if (!texture) throw new Error(`${hook} gave no ${name} texture`);
        const read = await readVector(given.device, name, texture),
          vector = globalThis.__margoShotPixels.resampleVector({ ...read, outWidth: out[0], outHeight: out[1] }),
          jitter = given.jitter?.[name];
        if (!(Array.isArray(jitter) && jitter.length === 2 && jitter.every(Number.isFinite)))
          throw new Error(`${hook} must give jitter.${name}, [x, y] in uv, with its ${name} texture`);
        packed[name] = {
          vector: base64(new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength)),
          format: read.format,
          jitter: [...jitter],
        };
      }
      return packed;
    },
    /**
     * The drawn-sea guard of a kept frame (tools/shot/sea-waterline.js, installed as globalThis.__margoSeaWaterline):
     * `hook` (shot.page.seaDepth) gives {device, opaque, surface, spacing}, the scene's depth before the water, the
     * depth with the water surface drawn in, and the drawn sea's vertex spacing in metres; `ships` and `sea` name the
     * page's floating ships and sea height (shot.page.ships and shot.page.sea), read now, at the frame's own wave time.
     * Resolves the guard's report: PASS, FAIL or NOT RUN with its reason. A page that gives no depth is NOT RUN.
     */
    async seaWaterline({ hook, engine, ships, sea }) {
      const give = get(hook);
      if (typeof give !== 'function') throw new Error(`${hook} is not a function in the page`);
      const given = (await give()) ?? {},
        camera = get(engine)?.camera;
      if (camera?.matrix?.length !== 16) throw new Error(`no engine camera at ${engine} for the drawn-sea guard`);
      const present = given.device && given.opaque && given.surface,
        opaque = present ? await readDepth(given.device, 'opaque', given.opaque) : null,
        surface = present ? await readDepth(given.device, 'surface', given.surface) : null;
      if (present && (given.opaque.width !== given.surface.width || given.opaque.height !== given.surface.height))
        throw new Error(`${hook} gave opaque and surface depths of different sizes`);
      let list = get(ships);
      if (typeof list === 'function') list = list();
      if (!Array.isArray(list)) throw new Error(`${ships} is not an array of { name, floater } in the page`);
      const level = get(sea);
      if (typeof level !== 'function') throw new Error(`${sea} is not a function (x, z) => metres in the page`);
      // What the water draws on that sea on purpose (a ship's wake and the drawdown along her side, ShipWakes.sample):
      // the drawn water is checked against the sea with it, so a wake is never failed and a wake drawn wrong is.
      const { wake } = given;
      if (wake !== undefined && typeof wake !== 'function')
        throw new Error(`${hook} gave a wake that is not a function (x, z) => metres`);
      return globalThis.__margoSeaWaterline({
        width: present ? given.opaque.width : 2,
        height: present ? given.opaque.height : 2,
        opaque,
        surface,
        matrix: Array.from(camera.matrix),
        ships: list.map((entry, i) => {
          const f = entry?.floater;
          if (!f?.hull || !f.position) throw new Error(`${ships}[${i}] has no Floater (floater)`);
          return {
            name: typeof entry.name === 'string' && entry.name ? entry.name : `ship ${i}`,
            length: f.hull.length,
            beam: f.hull.beam,
            draft: f.hull.draft,
            position: Array.from(f.position),
            heading: f.heading,
            pitch: f.pitch,
            roll: f.roll,
          };
        }),
        sea: wake ? (x, z) => level(x, z) + wake(x, z) : level,
        spacing: given.spacing,
      });
    },
    /**
     * The light the engine shaded a kept frame with, for the look checks' T6 limits (@margoengine/headless/look
     * `lightBounds`): the sun as core holds it (direction toward the light, intensity, linear colour) and the diffuse
     * light on level ground, irradiance over pi in the same units: the sky's own (`irradiance()` of a scene plugin that
     * has one, @margoengine/sky) where it lights the scene, else core's `lighting.ambient` x `radiance[3]`.
     */
    async light(engine) {
      const e = get(engine),
        l = e?.scene?.lighting;
      if (!l) return null;
      let ambient = null;
      for (const plugin of e.scene.plugins?.values?.() ?? [])
        if (plugin && typeof plugin.irradiance === 'function') {
          ambient = (await plugin.irradiance([0, 1, 0])) ?? null;
          if (ambient) break;
        }
      return {
        sun: {
          direction: Array.from(l.direction.subarray(0, 3)),
          intensity: l.direction[3],
          colour: Array.from(l.radiance.subarray(0, 3)),
        },
        ambient: ambient ? Array.from(ambient) : Array.from(l.ambient, (c) => c * l.radiance[3]),
        ambientSource: ambient ? 'sky' : 'lighting.ambient',
      };
    },
    /**
     * Switches on the coverage record of the engine's sky (`@margoengine/sky`'s `coverage` option), a plugin with a
     * `coverageTexture`, before a frame; true when the engine has such a sky. The record changes no pixel of the frame.
     */
    recordSky(engine) {
      const sky = skyOf(engine);
      if (sky && !sky.options.coverage) sky.options.coverage = true;
      return !!sky;
    },
    /**
     * The `sky-coverage` mask after a kept frame: the pixels the engine's sky drew, read and resampled as `masks` reads
     * a page mask. Resolves {'sky-coverage': {sha256, mean, png}} or null when the engine has no sky or no record yet.
     */
    async skyCoverage({ engine, png }) {
      const sky = skyOf(engine),
        texture = sky?.coverageTexture,
        device = get(engine)?.gpu;
      if (!texture || !device) return null;
      return pack({ 'sky-coverage': await readMask(device, 'sky-coverage', texture) }, png);
    },
    /** Puts the last capture into contact sheet thumbnail `index`. */
    thumbnail(index) {
      const columns = Math.min(cells, 4);
      if (!sheetContext) {
        sheet.width = cell[0] * columns;
        sheet.height = cell[1] * Math.ceil(cells / columns);
        sheetContext = sheet.getContext('2d', { alpha: false });
        sheetContext.fillStyle = '#000';
        sheetContext.fillRect(0, 0, sheet.width, sheet.height);
        sheetContext.imageSmoothingQuality = 'high';
      }
      sheetContext.drawImage(
        frame,
        (index % columns) * cell[0],
        Math.floor(index / columns) * cell[1],
        cell[0],
        cell[1],
      );
    },
    /** The contact sheet as PNG bytes in base64, or null when no thumbnail was drawn. */
    sheet: () => (sheetContext ? encode(sheet) : null),
  };
  const encode = (canvas) =>
    new Promise((resolve, reject) =>
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('the browser could not encode the frame as PNG'));
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      }, 'image/png'),
    );
}
