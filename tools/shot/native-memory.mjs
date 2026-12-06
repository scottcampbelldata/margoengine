#!/usr/bin/env node
// How large hero-tree geometry can grow in the native renderer (KB-LOOK-HEROBUDGET1, docs/limits.md "Native render
// memory"): Last Train's costliest hero, a mature mountain pine whose crown the lens walks through at eye height
// (`coniferHero` of @margoengine/procedural, 2.1 million triangles), built again and again and drawn as core meshes
// exactly as `ConiferStands.heroes` makes them (one Geometry and PbrMaterial a part), on Dawn with no browser page.
// After each hero it records the hero geometry bytes as the budget counts them (`heroGeometryBytes` of
// @margoengine/biomes/conifer-stands: 24 bytes a vertex, 4 an index), the V8 heap, the ArrayBuffer total, the process's
// resident memory and the GPU memory core made (@margoengine/inspector/frame), until `--target-gib` of hero geometry
// or the first limit it meets: an ArrayBuffer that cannot be allocated, a GPU error (out of memory included) or a lost
// device, each recorded as the ceiling with the figures at the last hero that fitted. A render-runner job:
//   node tools/shot/native-memory.mjs --out <dir> [--target-gib 24]
import { mkdirSync, writeFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { totalmem, freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { describeNative, openNativeGPU, runNative } from './native.mjs';

const GIB = 1024 ** 3,
  MB = 1024 ** 2;

/** One step's memory figures, in bytes. */
export function memoryFigures(gpuBytes) {
  const m = process.memoryUsage();
  return { heap: m.heapUsed, arrayBuffers: m.arrayBuffers, external: m.external, rss: m.rss, gpu: gpuBytes };
}

/** The ceiling a thrown or recorded failure names: `array-buffer`, `gpu-out-of-memory`, `gpu-error` or `gpu-device-lost`. */
export function ceilingOf(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? error}`;
  if (error instanceof RangeError || /Array buffer allocation failed|Invalid typed array length/i.test(text))
    return 'array-buffer';
  if (/out of memory|OutOfMemory|GPUOutOfMemoryError/i.test(text)) return 'gpu-out-of-memory';
  if (/gpu-device-lost/.test(text)) return 'gpu-device-lost';
  return 'gpu-error';
}

async function main() {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, 'target-gib': { type: 'string', default: '24' } },
  });
  if (!values.out) throw new TypeError('--out <dir> is required');
  const target = Number(values['target-gib']) * GIB,
    out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const native = await openNativeGPU();
  console.log(`native: Dawn on ${describeNative(native.info)}`);
  const [
    { Camera, Engine, Geometry, PbrMaterial },
    { createHeadlessCanvas, installGPU },
    { FrameDebugger },
    { coniferLevels },
    { coniferHero },
    { heroGeometryBytes },
  ] = await Promise.all([
    import('@margoengine/core'),
    import('@margoengine/headless'),
    import('@margoengine/inspector/frame'),
    import('@margoengine/procedural/conifers'),
    import('@margoengine/procedural/conifer-hero'),
    import('@margoengine/biomes/conifer-stands'),
  ]);
  using _installed = installGPU({ gpu: native.gpu, globals: native.globals });
  const engine = await Engine.create(createHeadlessCanvas({ width: 1280, height: 720 }), { backend: 'webgpu' }),
    gpuMemory = FrameDebugger.attach(engine, { parent: null });
  engine.onError = (error) => native.failures.push(error);
  const levels = coniferLevels('mountain-pine', { age: 'mature', seed: 300, season: 'winter', open: 0 }),
    focus = Array.from({ length: 40 }, (_, i) => [0, 1.6, -10 + i * 0.5]),
    camera = new Camera({ position: [0, 40, 120], target: [0, 0, 0], far: 5000 }),
    steps = [],
    record = {
      format: 'margo-native-memory',
      version: 1,
      adapter: native.info,
      machine: {
        totalMemory: totalmem(),
        freeMemoryAtStart: freemem(),
        heapLimit: getHeapStatistics().heap_size_limit,
      },
      hero: 'mountain-pine mature, lens through the crown at eye height (radius 2.5 m)',
      start: memoryFigures(0),
      steps,
      ceiling: null,
    };
  let bytes = 0,
    heroes = 0;
  try {
    while (bytes < target) {
      const hero = coniferHero(levels, { focus, radius: 2.5 }),
        parts = [hero.twigs, ...hero.needles],
        x = (heroes % 20) * 12 - 114,
        z = Math.floor(heroes / 20) * 12 - 60;
      for (const [i, g] of parts.entries())
        engine
          .createMesh()
          .setGeometry(new Geometry(g.positions, g.normals, g.indices))
          .setMaterial(new PbrMaterial({ color: i ? '#2d4a2a' : '#4a3a2c', roughness: 0.7, doubleSided: i > 0 }))
          .setPosition([x, 0, z]);
      bytes += parts.reduce((sum, g) => sum + heroGeometryBytes(g), 0);
      heroes++;
      engine.render({ camera });
      await engine.gpu.queue.onSubmittedWorkDone();
      native.check();
      const step = { heroes, heroBytes: bytes, ...memoryFigures(gpuMemory.memory().bytes) };
      steps.push(step);
      // Written each step: a process the limit ends outright (a V8 heap out of memory) still leaves its figures.
      writeFileSync(join(out, 'native-memory.json'), JSON.stringify(record, null, 1) + '\n');
      console.log(
        `heroes ${heroes}: hero geometry ${(bytes / GIB).toFixed(2)} GiB; heap ${Math.round(step.heap / MB)} MB, array buffers ${Math.round(step.arrayBuffers / MB)} MB, resident ${Math.round(step.rss / MB)} MB, GPU ${Math.round(step.gpu / MB)} MB`,
      );
    }
    record.ceiling = { reached: 'target', heroBytes: bytes };
  } catch (error) {
    record.ceiling = {
      reached: ceilingOf(error),
      message: String(error?.message ?? error).slice(0, 400),
      atHero: heroes + 1,
      last: steps.at(-1) ?? null,
    };
    console.log(`ceiling: ${record.ceiling.reached} building hero ${heroes + 1}: ${record.ceiling.message}`);
  }
  if (!steps.length) throw new Error(`no hero fitted: ${record.ceiling?.message}`);
  writeFileSync(join(out, 'native-memory.json'), JSON.stringify(record, null, 1) + '\n');
  console.log(
    `native memory: ${heroes} heroes, ${(bytes / GIB).toFixed(2)} GiB of hero geometry; ceiling ${record.ceiling.reached}`,
  );
  engine.dispose();
}

if (import.meta.main) runNative(main);
