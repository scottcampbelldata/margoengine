#!/usr/bin/env node
// The native renderer's first proof (milestone 1): a Margo test scene rendered in Node on Dawn, with no browser page,
// each frame read back and piped to ffmpeg into an MP4. A render job of the runner, never run on a laptop.
//
//   node tools/shot/native-smoke.mjs --out <dir> [--frames 48] [--size 640x360] [--adapter <name>] [--plant shader|validation]
//
// Fails closed (native.mjs): no adapter, a lost device or any uncaptured GPU error ends it with exit 1, and so does a
// blank or uniform frame (a frame that shows nothing is no frame) or an MP4 with fewer frames than were rendered.
// `--plant` puts a known defect in on purpose, for the regression jobs that prove each failure is caught: `shader` a
// WGSL module that does not compile used in a pipeline, `validation` a buffer whose usages the specification refuses
// (MAP_READ with STORAGE, WebGPU 5.1.2).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { describeNative, openNativeGPU, runNative } from './native.mjs';

/** The smallest spread of 8-bit luma a kept frame must show (a cleared or black frame shows none). */
export const MIN_LUMA_SPREAD = 16;

/** The 8-bit luma spread (largest less smallest, Rec. 709 weights) of RGBA bytes. */
export function lumaSpread(data) {
  let low = 255,
    high = 0;
  for (let i = 0; i < data.length; i += 4) {
    const y = (data[i] * 2126 + data[i + 1] * 7152 + data[i + 2] * 722) / 10000;
    if (y < low) low = y;
    if (y > high) high = y;
  }
  return high - low;
}

/** Throws `blank-frame` for a frame whose luma spread is under MIN_LUMA_SPREAD. */
export function requireShown(frame, index) {
  const spread = lumaSpread(frame.data);
  if (!(spread >= MIN_LUMA_SPREAD))
    throw Object.assign(new Error(`blank-frame: frame ${index} is uniform (luma spread ${spread.toFixed(1)} of 255)`), {
      code: 'blank-frame',
    });
}

/** Plants a known GPU defect on `device` (see the header). */
export function plant(device, kind) {
  if (kind === 'validation') device.createBuffer({ size: 256, usage: 1 | 128 });
  else if (kind === 'shader') {
    const module = device.createShaderModule({
      code: '@fragment fn fs() -> @location(0) vec4f { return undefined_name; }',
    });
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'fs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    });
  } else throw new RangeError(`--plant is shader or validation, not ${kind}`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      frames: { type: 'string', default: '48' },
      size: { type: 'string', default: '640x360' },
      adapter: { type: 'string' },
      plant: { type: 'string' },
    },
  });
  if (!values.out) throw new TypeError('--out <dir> is required');
  const frames = Number(values.frames),
    [width, height] = values.size.split('x').map(Number);
  if (!(Number.isInteger(frames) && frames > 0)) throw new RangeError('--frames must be a whole number from 1');
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const started = performance.now(),
    native = await openNativeGPU({ adapter: values.adapter });
  console.log(`native: Dawn on ${describeNative(native.info)}`);
  const [
    { Camera, Engine, PbrMaterial, box },
    { createHeadlessCanvas, installGPU },
    { createFrameReader },
    { encodeWithFFmpeg },
  ] = await Promise.all([
    import('@margoengine/core'),
    import('@margoengine/headless'),
    import('@margoengine/headless/frames'),
    import('@margoengine/headless/ffmpeg'),
  ]);
  using _installed = installGPU({ gpu: native.gpu, globals: native.globals });
  const engine = await Engine.create(createHeadlessCanvas({ width, height }), { backend: 'webgpu' });
  engine.onError = (error) => native.failures.push(error);
  try {
    native.check();
    const ground = engine
      .createMesh()
      .setGeometry(box())
      .setMaterial(new PbrMaterial({ color: '#7c8a6e', roughness: 0.9 }));
    ground.setScale([8, 0.1, 8]).setPosition([0, -0.55, 0]);
    const cube = engine
      .createMesh()
      .setGeometry(box())
      .setMaterial(new PbrMaterial({ color: '#d0663c', roughness: 0.35, metallic: 0.2 }));
    const tall = engine
      .createMesh()
      .setGeometry(box())
      .setMaterial(new PbrMaterial({ color: '#4e86c6', roughness: 0.5 }));
    tall.setScale([0.5, 1.6, 0.5]).setPosition([1.4, 0.3, -0.6]);
    if (values.plant) plant(engine.gpu, values.plant);
    const reader = createFrameReader(engine);
    let firstFrame = null,
      shown = 0;
    const rendered = async function* () {
      for (let i = 0; i < frames; i++) {
        const t = i / 24;
        cube.setRotation([0.3, t * 1.4, 0.1]);
        const angle = 0.6 + t * 0.5;
        engine.render({
          camera: new Camera({ position: [Math.sin(angle) * 4, 2.2, Math.cos(angle) * 4], target: [0, 0, 0] }),
        });
        native.check();
        const ready = await reader.push();
        firstFrame ??= ready ? performance.now() : null;
        native.check();
        if (ready) {
          requireShown(ready, shown++);
          yield ready;
        }
      }
      for await (const frame of reader.drain()) {
        native.check();
        requireShown(frame, shown++);
        yield frame;
      }
    };
    const output = join(out, 'native-smoke.mp4'),
      result = await encodeWithFFmpeg(rendered(), {
        output,
        fps: 24,
        ffmpeg: process.env.MARGO_FFMPEG || 'ffmpeg',
        chroma: 'scaler',
      });
    await engine.gpu.queue.onSubmittedWorkDone();
    native.check();
    if (result.frames !== frames) throw new Error(`the MP4 holds ${result.frames} frames, not the ${frames} rendered`);
    const record = {
      format: 'margo-native-smoke',
      version: 1,
      adapter: native.info,
      size: [width, height],
      frames: result.frames,
      output,
      firstFrameMs: firstFrame === null ? null : Math.round(firstFrame - started),
      totalMs: Math.round(performance.now() - started),
      memory: process.memoryUsage(),
    };
    writeFileSync(join(out, 'native-smoke.json'), JSON.stringify(record, null, 1) + '\n');
    console.log(`native: ${result.frames} frames of ${width} x ${height} into ${output} in ${record.totalMs} ms`);
    reader.dispose();
  } finally {
    engine.dispose();
  }
}

if (import.meta.main) runNative(main);
