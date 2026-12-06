// GPU progressive baking (./gpu) on a real WebGPU device, checked against the CPU baker (./mesh) and an exact
// form factor; then ./apply drawing a bake on materials, glTF PBR and core meshes. Run with `npm run test:gpu` (after the package build) slot through gpu-package-tests.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { noFileWatcher } from '../../../scripts/support/no-file-watcher.js';
import { launchBrowser } from '../../../scripts/lib/browser.mjs';
import { closeAll } from '../../../scripts/support/shutdown.mjs';
import { compatRun, compatShim } from '../../../scripts/support/compat-shim.js';

const root = fileURLToPath(new URL('../../..', import.meta.url)),
  results = join(root, 'test-results');
await mkdir(results, { recursive: true });
const server = await createServer({
  root,
  cacheDir: await mkdtemp(join(results, 'lightmap-gpu-')),
  configFile: false,
  logLevel: 'error',
  optimizeDeps: { entries: [], noDiscovery: true },
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
  plugins: [
    noFileWatcher(),
    {
      name: 'lightmap-gpu-page',
      configureServer(s) {
        s.middlewares.use('/lightmap-gpu', (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end('<!doctype html><title>lightmap gpu</title>');
        });
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  browser = await launchBrowser();
  const page = await browser.newPage(),
    errors = [];
  // MARGO_COMPAT=1: the page runs on the WebGL2 compatibility layer (scripts/support/compat-shim.js).
  if (compatRun()) await page.addInitScript(compatShim);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(server.resolvedUrls.local[0] + 'lightmap-gpu');
  const r = await page.evaluate(async () => {
    const { GPULightmapBaker, bakeMeshLightmapGPU } = await import('/packages/lightmap/dist/gpu.js');
    const { bakeMeshLightmap } = await import('/packages/lightmap/dist/mesh.js');
    const adapter = await navigator.gpu.requestAdapter(),
      device = await adapter.requestDevice();
    device.addEventListener('uncapturederror', (e) => console.error(e.error.message));
    const quad = new Uint32Array([0, 1, 2, 0, 2, 3]),
      floor = {
        positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
        uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        indices: quad,
      },
      blocker = { positions: new Float32Array([1.5, 1, -1.5, 3, 1, -1.5, 3, 1, -3, 1.5, 1, -3]), indices: quad },
      wall = { positions: new Float32Array([0, 0, -4, 4, 0, -4, 4, 4, -4, 0, 4, -4]), indices: quad },
      lights = [
        { type: 'point', position: [1, 2, -1], intensity: 6 },
        { type: 'directional', direction: [0.3, 1, 0.2], intensity: 2 },
        { type: 'spot', position: [3, 3, -2], direction: [0, -1, 0], angle: 0.6, penumbra: 0.3, intensity: 5 },
      ],
      out = {};

    // 1. Direct light: one pass equals the CPU bake (deterministic shadows, physical radiometry has no AO factor).
    const options = { width: 32, radiometry: 'physical', lights, occluders: [blocker], dilate: 0 },
      cpu = await bakeMeshLightmap(floor, options),
      gpu = await bakeMeshLightmapGPU(device, floor, { ...options, passes: 1 });
    let close = 0,
      worst = 0;
    for (let i = 0; i < 32 * 32; i++) {
      const d = Math.abs(gpu.irradiance[i * 3] - cpu.irradiance[i * 3]);
      if (d <= 1e-3 * cpu.lightmapScale) close++;
      else worst = Math.max(worst, d);
    }
    out.direct = { samples: gpu.samples, close, worst, scale: [cpu.lightmapScale, gpu.lightmapScale] };

    // 2. AO: the mean over passes converges to the CPU estimate; 3. the live texture improves with passes.
    const aoOptions = { width: 16, lights: [{ type: 'ambient', intensity: 1 }], occluders: [wall], aoDistance: 2 },
      cpuAO = await bakeMeshLightmap(floor, { ...aoOptions, aoRays: 128, seed: 7 });
    {
      using baker = await GPULightmapBaker.create(device, floor, aoOptions);
      const rms = async () => {
        const read = await baker.read();
        let sum = 0,
          mean = 0;
        for (let i = 0; i < 256; i++) {
          const d = read.ao[i * 4] / 255 - cpuAO.ao[i * 4] / 255;
          sum += d * d;
          mean += d;
        }
        return { rms: Math.sqrt(sum / 256), mean: mean / 256, read };
      };
      await baker.step(4);
      const early = await rms();
      for (let n = 0; n < 16; n++) await baker.step(32);
      const late = await rms();
      // The live texture holds the same mean light (rgba16float) as read() before encoding.
      const bytesPerRow = 256,
        copy = device.createBuffer({
          size: bytesPerRow * 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        }),
        encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: baker.texture }, { buffer: copy, bytesPerRow }, [16, 16]);
      device.queue.submit([encoder.finish()]);
      await copy.mapAsync(GPUMapMode.READ);
      const half = new Uint16Array(copy.getMappedRange()),
        f16 = (h) => {
          const e = (h >> 10) & 31,
            m = h & 1023;
          return (e ? (1 + m / 1024) * 2 ** (e - 15) : (m / 1024) * 2 ** -14) * (h >> 15 ? -1 : 1);
        };
      let texture = 0;
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++)
          texture = Math.max(texture, Math.abs(f16(half[y * 128 + x * 4]) - late.read.irradiance[(y * 16 + x) * 3]));
      copy.destroy();
      out.ao = { early: early.rms, late: late.rms, mean: late.mean, passes: baker.passes, texture };
    }

    // 4. One bounce: a lit wall (albedo 0.5) lights the floor, which gets no direct light. Each floor texel receives
    // albedo * E_wall * F, F the exact point-to-polygon form factor (Lambert's contour formula).
    const bounce = await bakeMeshLightmapGPU(device, floor, {
        width: 8,
        radiometry: 'physical',
        bounces: 1,
        lights: [{ type: 'directional', direction: [0, 0, 1], intensity: 2 }],
        occluders: [{ ...wall, albedo: [0.5, 0.5, 0.5] }],
        passes: 2048,
        passesPerStep: 64,
        dilate: 0,
      }),
      sub = (a, b) => a.map((v, i) => v - b[i]),
      crossed = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
      norm = (a) => Math.hypot(...a),
      corners = [
        [0, 0, -4],
        [4, 0, -4],
        [4, 4, -4],
        [0, 4, -4],
      ];
    let worstBounce = 0,
      meanBounce = 0;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const p = [(x + 0.5) / 2, 0, -(y + 0.5) / 2];
        let f = 0;
        for (let k = 0; k < 4; k++) {
          const a = sub(corners[k], p),
            b = sub(corners[(k + 1) % 4], p),
            c = crossed(a, b),
            angle = Math.acos(
              Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (norm(a) * norm(b)))),
            );
          f += (angle * c[1]) / norm(c);
        }
        const expected = 0.5 * 2 * Math.abs(f / (2 * Math.PI)),
          d = bounce.irradiance[(y * 8 + x) * 3] - expected;
        worstBounce = Math.max(worstBounce, Math.abs(d));
        meanBounce += d / 64;
      }
    out.bounce = { worst: worstBounce, mean: meanBounce };

    // 4b. Area and emissive lights (area.ts): a rectangle light and an emissive quad of radiance 3 over a black floor,
    // with a bounce (paths that hit the quad count its emission by MIS), against Lambert's polygon formula; a tube
    // against the CPU bake of the same scene. The GPU takes one sample of each per pass.
    const polygon = (p, poly, L) => {
        let sum = 0;
        for (let k = 0; k < poly.length; k++) {
          const a = sub(poly[k], p),
            b = sub(poly[(k + 1) % poly.length], p),
            c = crossed(a, b),
            cos = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (norm(a) * norm(b));
          sum += (Math.acos(Math.max(-1, Math.min(1, cos))) * c[1]) / norm(c);
        }
        return (L / 2) * Math.abs(sum);
      },
      rectCorners = [
        [1.4, 1.2, -2.3],
        [2.6, 1.2, -2.3],
        [2.6, 1.2, -1.7],
        [1.4, 1.2, -1.7],
      ],
      glowCorners = rectCorners.map(([x, y, z]) => [x, y, z - 1.2]),
      areaScene = {
        width: 8,
        radiometry: 'physical',
        bounces: 1,
        albedo: [0, 0, 0],
        areaLights: [{ position: [2, 1.2, -2], direction: [0, -1, 0], width: 1.2, height: 0.6, intensity: 3 }],
        occluders: [
          { positions: new Float32Array(glowCorners.flat()), indices: quad, albedo: [0, 0, 0], emissive: [3, 3, 3] },
        ],
        dilate: 0,
      },
      areaGPU = await bakeMeshLightmapGPU(device, floor, { ...areaScene, passes: 2048, passesPerStep: 64 });
    let areaWorst = 0,
      areaMean = 0;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const p = [(x + 0.5) / 2, 0, -(y + 0.5) / 2],
          want = polygon(p, rectCorners, 3) + polygon(p, glowCorners, 3),
          rel = areaGPU.irradiance[(y * 8 + x) * 3] / want - 1;
        areaWorst = Math.max(areaWorst, Math.abs(rel));
        areaMean += rel / 64;
      }
    const tubeScene = {
        width: 8,
        radiometry: 'physical',
        tubeLights: [{ start: [1, 1, -2], end: [3, 1, -2], radius: 0.04, intensity: 4 }],
        dilate: 0,
      },
      tubeCPU = await bakeMeshLightmap(floor, { ...tubeScene, areaSamples: 256 }),
      tubeGPU = await bakeMeshLightmapGPU(device, floor, { ...tubeScene, passes: 1024, passesPerStep: 64 });
    let tubeMean = 0,
      tubeWorst = 0;
    for (let i = 0; i < 64; i++) {
      const rel = tubeGPU.irradiance[i * 3] / tubeCPU.irradiance[i * 3] - 1;
      tubeMean += rel / 64;
      tubeWorst = Math.max(tubeWorst, Math.abs(rel));
    }
    out.area = { worst: areaWorst, mean: areaMean, tubeMean, tubeWorst };

    // 4c. The sky with its visibility: a uniform dome of radiance 0.5 over the floor, a black plate overhead. Each
    // texel gets pi L less the sky the plate hides (Lambert's polygon formula for the plate at the same radiance); an
    // `ambient` light gave the whole dome everywhere. Then direct: false keeps the bounce light and drops the texel's
    // own direct light: the wall scene of case 4 with the light tilted onto the floor too gives case 4's floor.
    const skyScene = {
        width: 8,
        radiometry: 'physical',
        sky: { zenith: [0.5, 0.5, 0.5], horizon: [0.5, 0.5, 0.5] },
        occluders: [{ positions: new Float32Array(rectCorners.flat()), indices: quad, albedo: [0, 0, 0] }],
        dilate: 0,
      },
      skyGPU = await bakeMeshLightmapGPU(device, floor, { ...skyScene, passes: 2048, passesPerStep: 64 });
    let skyWorst = 0,
      skyMean = 0,
      skyLow = Infinity;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const p = [(x + 0.5) / 2, 0, -(y + 0.5) / 2],
          want = Math.PI * 0.5 - polygon(p, rectCorners, 0.5),
          rel = skyGPU.irradiance[(y * 8 + x) * 3] / want - 1;
        skyWorst = Math.max(skyWorst, Math.abs(rel));
        skyMean += rel / 64;
        skyLow = Math.min(skyLow, skyGPU.irradiance[(y * 8 + x) * 3]);
      }
    const indirect = await bakeMeshLightmapGPU(device, floor, {
        width: 8,
        radiometry: 'physical',
        bounces: 1,
        direct: false,
        lights: [{ type: 'directional', direction: [0, 1, 1], intensity: 2 * Math.SQRT2 }],
        occluders: [{ ...wall, albedo: [0.5, 0.5, 0.5] }],
        passes: 2048,
        passesPerStep: 64,
        dilate: 0,
      }),
      litOnly = await bakeMeshLightmapGPU(device, floor, {
        width: 8,
        radiometry: 'physical',
        direct: false,
        lights: [{ type: 'directional', direction: [0, 1, 0], intensity: 2 }],
        passes: 4,
        dilate: 0,
      });
    // direct: false drops the sky at the texel too: an open floor with nothing to bounce from bakes no light.
    const skyIndirect = await bakeMeshLightmapGPU(device, floor, {
      ...skyScene,
      occluders: [],
      direct: false,
      passes: 8,
    });
    let indirectMean = 0;
    for (let i = 0; i < 64; i++) indirectMean += (indirect.irradiance[i * 3] - bounce.irradiance[i * 3]) / 64;
    out.sky = {
      worst: skyWorst,
      mean: skyMean,
      shaded: skyLow / (Math.PI * 0.5),
      indirectMean,
      litOnly: Math.max(...litOnly.irradiance),
      skyIndirect: Math.max(...skyIndirect.irradiance),
      refused: await GPULightmapBaker.create(device, floor, { sky: { zenith: [1, 1, 1], horizon: [1, 1, 1] } }).then(
        () => 'created',
        (e) => e.name,
      ),
    };

    // 5. Bounces need physical radiometry; a disposed baker refuses work.
    out.refused = await GPULightmapBaker.create(device, floor, { bounces: 1 }).then(
      () => 'created',
      (e) => e.name,
    );
    const baker = await GPULightmapBaker.create(device, floor, { width: 8 });
    baker[Symbol.dispose]();
    out.disposed = await baker.step().then(
      () => 'ran',
      (e) => e.message,
    );
    // 6. A mesh whose UV1 covers no texel (as bakeMeshLightmap: a blank 4 x 4 map) finishes instead of looping.
    const sliver = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), uv1: new Float32Array(6).fill(0.5) };
    let progress = 0;
    out.uncovered = await bakeMeshLightmapGPU(device, sliver, {
      width: 4,
      passes: 8,
      passesPerStep: 2,
      signal: AbortSignal.timeout(5000),
      onProgress: () => progress++,
    }).then(
      (m) => ({ width: m.width, height: m.height, samples: m.samples, peak: Math.max(...m.lightmap), progress }),
      (e) => ({ error: e.name, progress }),
    );
    return out;
  });
  assert.deepEqual(errors, []);
  // Float32 against float64 shading: within 1e-3 of the scale everywhere but shadow-edge texels, where the watertight
  // GPU ray test and the CPU test may disagree on a ray grazing the blocker's edge: at most 2% of texels.
  assert.equal(r.direct.samples, 1024);
  assert.ok(r.direct.close >= 1004, JSON.stringify(r.direct));
  // AO: CPU 128 rays and GPU 516 paths per texel, each a Bernoulli mean (standard deviation at most 0.5 / sqrt(n)):
  // the mean signed difference over 256 texels is within 0.01, and the RMS falls as passes are added.
  assert.equal(r.ao.passes, 516);
  assert.ok(Math.abs(r.ao.mean) < 0.01 && r.ao.late < 0.06 && r.ao.late < r.ao.early * 0.6, JSON.stringify(r.ao));
  assert.ok(r.ao.texture < 2e-3, `live texture differs from read() by ${r.ao.texture}`);
  // Bounce: each sample is 0 or 1 (albedo * E_wall), 2,048 per texel: 5 standard deviations are under 0.06.
  assert.ok(r.bounce.worst < 0.06 && Math.abs(r.bounce.mean) < 0.01, JSON.stringify(r.bounce));
  // Area and emissive: unbiased estimators on both sides, 2,048 GPU passes (1,024 for the tube): the means agree within
  // 1.5% and no texel is off by 6% (about three standard deviations of one-sample-per-pass emitter sampling).
  assert.ok(Math.abs(r.area.mean) < 0.015 && r.area.worst < 0.06, JSON.stringify(r.area));
  assert.ok(Math.abs(r.area.tubeMean) < 0.015 && r.area.tubeWorst < 0.06, JSON.stringify(r.area));
  // The sky the plate hides is missing under it (a dome-wide ambient left every texel at pi L), within Monte Carlo error.
  assert.ok(Math.abs(r.sky.mean) < 0.01 && r.sky.worst < 0.04 && r.sky.shaded < 0.9, JSON.stringify(r.sky));
  // direct: false keeps the wall's bounce on the floor (case 4's) and leaves out the light falling on it directly.
  assert.ok(
    Math.abs(r.sky.indirectMean) < 0.01 && r.sky.litOnly === 0 && r.sky.skyIndirect === 0,
    JSON.stringify(r.sky),
  );
  assert.equal(r.sky.refused, 'TypeError');
  assert.equal(r.refused, 'TypeError');
  assert.match(r.disposed, /disposed/);
  assert.deepEqual(r.uncovered, { width: 4, height: 4, samples: 0, peak: 0, progress: 4 }, 'uncovered mesh bake ends');
  console.log('lightmap GPU bake: ok', JSON.stringify(r));

  // ./apply: one lightmap drawn on a materials mesh, a loaded glTF PBR model, a core mesh and from the live GPU baker,
  // with every live light off, so all the light on screen is the lightmap's.
  const drawn = await page.evaluate(async () => {
    const { Engine, Geometry, PbrMaterial: CoreMaterial } = await import('/packages/core/dist/index.js');
    const { PbrMaterial, createMesh } = await import('/packages/materials/dist/index.js');
    const { parseGLTF } = await import('/packages/gltf/dist/pbr.js');
    const { applyLightmap } = await import('/packages/lightmap/dist/apply.js');
    const { GPULightmapBaker } = await import('/packages/lightmap/dist/gpu.js');
    const size = 64,
      canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    document.body.append(canvas);
    const engine = await Engine.create(canvas, {
        backend: 'webgpu',
        camera: { position: [0, 0, 3], target: [0, 0, 0], fov: 60 },
      }),
      errors = [];
    engine.stop();
    engine.gpu.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
    engine.lighting.direction[3] = 0;
    engine.lighting.radiance.set([0, 0, 0, 0]);
    // The red channel's mean over the left and the right quarter of the middle rows, 0 to 255.
    const halves = async () => {
      for (let i = 0; i < 2; i++) {
        engine.render({ delta: 1 / 60 });
        await engine.gpu.queue.onSubmittedWorkDone();
      }
      // Copy the canvas in the task that rendered it: once the frame is presented a WebGPU canvas may read back blank
      // (it did, at random, on Metal when read after an await).
      const c = new OffscreenCanvas(size, size),
        x = c.getContext('2d', { willReadFrequently: true });
      engine.render({ delta: 1 / 60 });
      x.drawImage(canvas, 0, 0);
      const data = x.getImageData(0, 0, size, size).data,
        mean = (from, to) => {
          let sum = 0,
            n = 0;
          for (let y = 24; y < 40; y++)
            for (let px = from; px < to; px++) {
              sum += data[(y * size + px) * 4];
              n++;
            }
          return sum / n;
        };
      return [mean(14, 24), mean(40, 50)];
    };
    // A 2 x 2 quad facing the camera (it fills the middle 37 of 64 pixels), lightmap U along +x.
    const positions = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
      normals = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      uv1 = [0, 1, 1, 1, 1, 0, 0, 0],
      indices = [0, 1, 2, 0, 2, 3];
    // Left half lit (255 decodes to the scale, 0.75), right half dark.
    const baked = { width: 4, height: 1, lightmap: new Uint8Array(16), lightmapScale: 0.75 };
    for (const i of [0, 1]) baked.lightmap.set([255, 255, 255, 255], i * 4);
    for (const i of [2, 3]) baked.lightmap[i * 4 + 3] = 255;
    const out = {};
    // A materials mesh.
    const material = new PbrMaterial({ color: [0.5, 0.5, 0.5], roughness: 1, metalness: 0 }),
      mesh = createMesh(engine, { positions, normals, uvs1: uv1, indices }, material);
    out.meshOff = await halves();
    let app = applyLightmap(mesh, baked);
    out.meshOn = await halves();
    app.dispose();
    out.meshBack = await halves();
    mesh.destroy();
    // The same quad as a glTF file with TEXCOORD_1, loaded by glTF PBR.
    const bytes = new Float32Array([...positions, ...normals, ...uv1]),
      index = new Uint16Array(indices),
      buffer = new Uint8Array(bytes.byteLength + index.byteLength);
    buffer.set(new Uint8Array(bytes.buffer), 0);
    buffer.set(new Uint8Array(index.buffer), bytes.byteLength);
    const model = parseGLTF(
      engine,
      {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_1: 2 }, indices: 3, material: 0 }] }],
        materials: [
          { pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0, roughnessFactor: 1 } },
        ],
        buffers: [{ byteLength: buffer.byteLength }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 48 },
          { buffer: 0, byteOffset: 48, byteLength: 48 },
          { buffer: 0, byteOffset: 96, byteLength: 32 },
          { buffer: 0, byteOffset: 128, byteLength: 12 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
          { bufferView: 2, componentType: 5126, count: 4, type: 'VEC2' },
          { bufferView: 3, componentType: 5123, count: 6, type: 'SCALAR' },
        ],
      },
      [buffer.buffer],
    );
    out.modelOff = await halves();
    const own = model.primitives[0].material;
    app = applyLightmap(model, baked);
    out.modelCopied = model.primitives[0].material !== own && model.primitives[0].material.extension !== undefined;
    out.modelOn = await halves();
    app.dispose();
    out.modelRestored = model.primitives[0].material === own;
    out.modelBack = await halves();
    // ambient 'occlude': the live ambient (here the hemisphere ambient, the only light) times the bake's sky
    // visibility, which is 0 on the left half and 1 on the right; the bake adds no light. ambient = 0 darkens both.
    engine.lighting.radiance[3] = 1;
    engine.lighting.ambient.set([1, 1, 1]);
    const shaded = { width: 4, height: 1, lightmap: new Uint8Array(16), lightmapScale: 1, ao: new Uint8Array(16) };
    for (const i of [0, 1, 2, 3]) shaded.lightmap[i * 4 + 3] = shaded.ao[i * 4 + 3] = 255;
    for (const i of [2, 3]) shaded.ao.set([255, 255, 255, 255], i * 4);
    out.ambientOff = await halves();
    app = applyLightmap(model, shaded, { ambient: 'occlude' });
    out.ambientOccluded = await halves();
    app.ambient = 0;
    out.ambientDark = await halves();
    app.dispose();
    engine.lighting.radiance[3] = 0;
    // KB-OWN-LIGHTMAP1: a device restore (engine.rebootDevice) gives the engine a new GPUDevice. The lit model draws the
    // same pixels on it with no validation error; a live bake's texture went with the old device, so the model draws
    // no baked light there.
    const watch = () => engine.gpu.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
    app = applyLightmap(model, baked);
    out.restoreBefore = await halves();
    await engine.rebootDevice();
    watch();
    out.restoreAfter = await halves();
    app.dispose();
    const restoredBaker = await GPULightmapBaker.create(
      engine.gpu,
      { positions: new Float32Array(positions), uv1: new Float32Array(uv1), indices: new Uint32Array(indices) },
      { width: 16, lights: [{ type: 'directional', direction: [-1, 0, 1], intensity: 1 }] },
    );
    await restoredBaker.step(8);
    app = applyLightmap(model, restoredBaker);
    out.liveModel = await halves();
    await engine.rebootDevice();
    watch();
    out.liveModelLost = await halves();
    app.dispose();
    restoredBaker[Symbol.dispose]();
    out.restoreBack = await halves();
    model.destroy();
    // A directional bake (bakeDirectionalLightmap) on a normal-mapped glTF PBR quad: the same light everywhere (0.75),
    // its main direction (1, 0, 1) / sqrt 2 and directional colour 0.75. The normal map tilts the left half's normal to
    // (-0.6, 0, 0.8) and the right half's to (0.6, 0, 0.8) (tangent +x along U), so directionalIrradiance gives
    // 0.75 + 0.75 * (n . d - n0 . d): 0.326 on the left, 0.962 on the right; drawn flat both halves get 0.75.
    const tilted = {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [
          {
            primitives: [
              { attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, TEXCOORD_1: 2 }, indices: 3, material: 0 },
            ],
          },
        ],
        materials: [
          {
            pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0, roughnessFactor: 1 },
            normalTexture: { index: 0 },
          },
        ],
        images: [{ uri: 'tilt.png' }],
        samplers: [{ magFilter: 9728, minFilter: 9728 }],
        textures: [{ source: 0, sampler: 0 }],
        buffers: [{ byteLength: buffer.byteLength }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 48 },
          { buffer: 0, byteOffset: 48, byteLength: 48 },
          { buffer: 0, byteOffset: 96, byteLength: 32 },
          { buffer: 0, byteOffset: 128, byteLength: 12 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
          { bufferView: 2, componentType: 5126, count: 4, type: 'VEC2' },
          { bufferView: 3, componentType: 5123, count: 6, type: 'SCALAR' },
        ],
      },
      tilt = { width: 2, height: 1, data: new Uint8Array([51, 128, 230, 255, 204, 128, 230, 255]) },
      lit = { width: 4, height: 1, lightmapScale: 0.75, lightmap: new Uint8Array(16).fill(255) },
      along = Math.round((Math.SQRT1_2 * 0.5 + 0.5) * 255),
      directionalBaked = {
        ...lit,
        directionMap: new Uint8Array(16),
        directionalMap: new Uint8Array(16).fill(255),
        directionalScale: 0.75,
      };
    for (let t = 0; t < 4; t++) directionalBaked.directionMap.set([along, 128, along, 255], t * 4);
    const mapped = parseGLTF(engine, tilted, [buffer.buffer], [tilt]);
    app = applyLightmap(mapped, lit);
    out.tiltFlat = await halves();
    app.dispose();
    app = applyLightmap(mapped, directionalBaked);
    out.tiltDirectional = app.directional;
    out.tiltOn = await halves();
    app.dispose();
    app = applyLightmap(mapped, directionalBaked, { directional: false });
    out.tiltForcedFlat = await halves();
    app.dispose();
    out.tiltBack = await halves();
    mapped.destroy();
    // A core mesh: core geometry has no UV1, so a materials stand-in draws it.
    const core = engine.createMesh(),
      geometry = new Geometry(positions, normals, indices);
    core.setGeometry(geometry);
    core.material = new CoreMaterial({ color: [0.5, 0.5, 0.5], roughness: 1, metalness: 0 });
    out.coreOff = await halves();
    app = applyLightmap(core, baked, { uv1 });
    out.coreHidden = core.geometry === null && app.mesh.root.engine === engine;
    out.coreOn = await halves();
    // The stand-in follows the core mesh: moved right by a quarter of the quad, the lit left half moves right.
    core.position.x = 0.5;
    out.coreMoved = await halves();
    core.position.x = 0;
    app.dispose();
    out.coreRestored = core.geometry === geometry;
    out.coreBack = await halves();
    // The live GPU bake of a lit floor drawn straight from the baker's texture, before and after more passes.
    const quad = {
        positions: new Float32Array(positions),
        uv1: new Float32Array(uv1),
        indices: new Uint32Array(indices),
      },
      baker = await GPULightmapBaker.create(engine.gpu, quad, {
        width: 16,
        lights: [{ type: 'directional', direction: [-1, 0, 1], intensity: 1 }],
      });
    await baker.step(8);
    const liveMaterial = new PbrMaterial({ color: [0.5, 0.5, 0.5], roughness: 1, metalness: 0 }),
      liveMesh = createMesh(engine, { positions, normals, uvs1: uv1, indices }, liveMaterial);
    app = applyLightmap(liveMesh, baker);
    out.live = await halves();
    app.dispose();
    liveMesh.destroy();
    baker[Symbol.dispose]();
    core.dispose();
    await engine.gpu.queue.onSubmittedWorkDone();
    out.errors = errors;
    engine.dispose();
    return out;
  });
  console.log('apply', JSON.stringify(drawn));
  assert.deepEqual(drawn.errors, []);
  // With no live light every target is black but where the lightmap lights it.
  // Batch 54 gap: a directional bake drawn on the GPU answers the normal map (directionalIrradiance per pixel); drawn
  // flat it does not. The mapped normal turned away from the main direction (left) is darker than flat, the one turned
  // toward it (right) brighter.
  assert.equal(drawn.tiltDirectional, true);
  assert.ok(
    Math.abs(drawn.tiltFlat[0] - drawn.tiltFlat[1]) < 2,
    `flat lightmap ignores the normal map: ${drawn.tiltFlat}`,
  );
  assert.deepEqual(drawn.tiltForcedFlat, drawn.tiltFlat, 'directional: false draws the flat lightmap');
  // Expected 8-bit red: base 0.5 times the light (0.326, 0.75, 0.962), less the Khronos PBR Neutral offset 0.04, sRGB
  // encoded: 98.6, 156.5 and 176.5. A pixel of 8-bit rounding and the 1/255 direction quantisation are allowed.
  const display = (linear) => {
    const x = linear - 0.04;
    return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  };
  const lit = (change) => 0.5 * (0.75 + 0.75 * change),
    d = Math.SQRT1_2,
    expected = [lit(-0.6 * d + 0.8 * d - d), lit(0), lit(0.6 * d + 0.8 * d - d)].map(display);
  assert.ok(Math.abs(drawn.tiltFlat[0] - expected[1]) < 2, `flat: ${drawn.tiltFlat} vs ${expected[1]}`);
  assert.ok(Math.abs(drawn.tiltOn[0] - expected[0]) < 2, `turned away is darker: ${drawn.tiltOn} vs ${expected}`);
  assert.ok(Math.abs(drawn.tiltOn[1] - expected[2]) < 2, `turned toward is brighter: ${drawn.tiltOn} vs ${expected}`);
  for (const k of [
    'meshOff',
    'meshBack',
    'modelOff',
    'modelBack',
    'coreOff',
    'coreBack',
    'restoreBack',
    'liveModelLost',
    'tiltBack',
  ])
    assert.ok(drawn[k][0] < 1 && drawn[k][1] < 1, `${k} is dark: ${drawn[k]}`);
  // The lit left half shows, the dark right half adds nothing.
  // The sky visibility occludes the live ambient where the bake saw none, and the live ambient scale takes it all.
  assert.ok(
    drawn.ambientOff[0] > 20 && Math.abs(drawn.ambientOff[0] - drawn.ambientOff[1]) <= 1,
    `${drawn.ambientOff}`,
  );
  assert.ok(
    drawn.ambientOccluded[0] < 2 && Math.abs(drawn.ambientOccluded[1] - drawn.ambientOff[1]) <= 2,
    `${drawn.ambientOccluded}`,
  );
  assert.ok(drawn.ambientDark[0] < 2 && drawn.ambientDark[1] < 2, `${drawn.ambientDark}`);
  for (const k of ['meshOn', 'modelOn', 'coreOn']) {
    assert.ok(drawn[k][0] > 40, `${k} shows the lightmap: ${drawn[k]}`);
    assert.ok(drawn[k][1] < 1, `${k} adds nothing where the lightmap is dark: ${drawn[k]}`);
  }
  // The glTF PBR hook adds the light Material.lightMap adds: same pixels within one 8-bit step.
  assert.ok(
    Math.abs(drawn.modelOn[0] - drawn.meshOn[0]) <= 1,
    `glTF PBR ${drawn.modelOn} vs materials ${drawn.meshOn}`,
  );
  assert.ok(Math.abs(drawn.coreOn[0] - drawn.meshOn[0]) <= 1, `core ${drawn.coreOn} vs materials ${drawn.meshOn}`);
  assert.ok(drawn.modelCopied && drawn.modelRestored, 'the model draws a copy and gets its own record back');
  // After a device restore the lit model draws the same pixels (within one 8-bit step), from the new device.
  assert.ok(drawn.restoreBefore[0] > 40, `the model is lit before the restore: ${drawn.restoreBefore}`);
  for (const h of [0, 1])
    assert.ok(
      Math.abs(drawn.restoreAfter[h] - drawn.restoreBefore[h]) <= 1,
      `restored ${drawn.restoreAfter} vs before ${drawn.restoreBefore}`,
    );
  assert.ok(drawn.liveModel[0] > 5 && drawn.liveModel[1] > 5, `the live bake lights the model: ${drawn.liveModel}`);
  assert.ok(drawn.coreHidden && drawn.coreRestored, 'the core mesh draws nothing while lit and gets its geometry back');
  assert.ok(
    drawn.coreMoved[1] > 40 && drawn.coreMoved[0] < drawn.coreOn[0] - 40,
    `the stand-in follows the core mesh: ${drawn.coreMoved}`,
  );
  // A light from the left (direction toward it is -x, +z) lights the floor facing +z evenly.
  assert.ok(drawn.live[0] > 5 && drawn.live[1] > 5, `the live baker's texture is drawn: ${drawn.live}`);
  // Per-instance lightmaps (applyInstancedLightmap): two instances of one quad in one instanced draw, each reading its
  // own tile of a 2-tile atlas (instanceAtlas rects). The draw count stays the plain instanced mesh's.
  const instanced = await page.evaluate(async () => {
    const { Engine } = await import('/packages/core/dist/index.js');
    const { PbrMaterial, createInstancedMesh } = await import('/packages/materials/dist/index.js');
    const { applyInstancedLightmap } = await import('/packages/lightmap/dist/apply.js');
    const size = 64,
      canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    document.body.append(canvas);
    const engine = await Engine.create(canvas, {
        backend: 'webgpu',
        camera: { position: [0, 0, 3], target: [0, 0, 0], fov: 60 },
      }),
      errors = [];
    engine.stop();
    engine.gpu.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
    engine.lighting.direction[3] = 0;
    engine.lighting.radiance.set([0, 0, 0, 0]);
    // The red channel's mean over the left instance and the right one, 0 to 255, and the frame's draw calls.
    const halves = async () => {
      for (let i = 0; i < 2; i++) {
        engine.render({ delta: 1 / 60 });
        await engine.gpu.queue.onSubmittedWorkDone();
      }
      const c = new OffscreenCanvas(size, size),
        x = c.getContext('2d', { willReadFrequently: true });
      engine.render({ delta: 1 / 60 });
      const draws = engine.stats.drawCalls;
      x.drawImage(canvas, 0, 0);
      const data = x.getImageData(0, 0, size, size).data,
        mean = (from, to) => {
          let sum = 0,
            n = 0;
          for (let y = 24; y < 40; y++)
            for (let px = from; px < to; px++) {
              sum += data[(y * size + px) * 4];
              n++;
            }
          return sum / n;
        };
      return [mean(18, 28), mean(36, 46), draws];
    };
    const material = new PbrMaterial({ color: [0.5, 0.5, 0.5], roughness: 1, metalness: 0 }),
      mesh = createInstancedMesh(
        engine,
        {
          positions: [-0.45, -1, 0, 0.45, -1, 0, 0.45, 1, 0, -0.45, 1, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          uvs1: [0, 1, 1, 1, 1, 0, 0, 0],
          indices: [0, 1, 2, 0, 2, 3],
        },
        material,
        2,
      );
    mesh.instances.setMatrixAt(0, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -0.5, 0, 0, 1]);
    mesh.instances.setMatrixAt(1, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0, 0, 1]);
    // An 8 x 2 atlas as instanceAtlas lays it out (2 x 2 tiles, 1 texel of padding, dilated into it): the left tile
    // lit (255 decodes to 0.75), the right tile dark.
    const baked = { width: 8, height: 2, lightmap: new Uint8Array(64), lightmapScale: 0.75 };
    for (let t = 0; t < 16; t++) baked.lightmap.set(t % 8 < 4 ? [255, 255, 255, 255] : [0, 0, 0, 255], t * 4);
    const out = { off: await halves() },
      app = applyInstancedLightmap(mesh, baked, [0.25, 1, 0.125, 0, 0.25, 1, 0.625, 0]);
    out.on = await halves();
    // Live: swap the tiles.
    app.rects.setBuffer('rect', [0.25, 1, 0.625, 0, 0.25, 1, 0.125, 0]);
    out.swapped = await halves();
    app.dispose();
    out.back = await halves();
    out.errors = errors;
    mesh.destroy();
    engine.dispose?.();
    return out;
  });
  console.log('instanced', JSON.stringify(instanced));
  assert.deepEqual(instanced.errors, []);
  // Instance 0 is lit by its tile and instance 1 is not; swapping the rects swaps them; one draw count throughout.
  assert.ok(instanced.on[0] > 40 && instanced.on[1] < 1, `per-instance light: ${instanced.on}`);
  assert.ok(instanced.swapped[0] < 1 && instanced.swapped[1] > 40, `swapped rects: ${instanced.swapped}`);
  assert.ok(instanced.off[0] < 1 && instanced.back[0] < 1, `off and disposed: ${instanced.off} ${instanced.back}`);
  assert.equal(instanced.on[2], instanced.off[2], `draw calls ${instanced.on[2]} vs ${instanced.off[2]}`);
  // A GLB whose node draws one quad twice through EXT_mesh_gpu_instancing: modelInstanceAtlas lays both instances out,
  // a bake with a plate over the right one gives them different light, and applyInstancedLightmap draws each instance
  // its own tile with no wiring, still one instanced draw.
  const glb = await page.evaluate(async () => {
    const { Engine } = await import('/packages/core/dist/index.js');
    const { parseGLTF } = await import('/packages/gltf/dist/pbr.js');
    const { instancing } = await import('/packages/gltf/dist/pbr-instancing.js');
    const { applyInstancedLightmap, modelInstanceAtlas } = await import('/packages/lightmap/dist/apply.js');
    const { bakeMeshLightmap } = await import('/packages/lightmap/dist/mesh.js');
    const size = 64,
      canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    document.body.append(canvas);
    const engine = await Engine.create(canvas, {
        backend: 'webgpu',
        camera: { position: [0, 0, 3], target: [0, 0, 0], fov: 60 },
      }),
      errors = [];
    engine.stop();
    engine.gpu.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
    engine.lighting.direction[3] = 0;
    engine.lighting.radiance.set([0, 0, 0, 0]);
    const halves = async () => {
      for (let i = 0; i < 2; i++) {
        engine.render({ delta: 1 / 60 });
        await engine.gpu.queue.onSubmittedWorkDone();
      }
      const c = new OffscreenCanvas(size, size),
        x = c.getContext('2d', { willReadFrequently: true });
      engine.render({ delta: 1 / 60 });
      const draws = engine.stats.drawCalls;
      x.drawImage(canvas, 0, 0);
      const data = x.getImageData(0, 0, size, size).data,
        mean = (from, to) => {
          let sum = 0,
            n = 0;
          for (let y = 24; y < 40; y++)
            for (let px = from; px < to; px++) {
              sum += data[(y * size + px) * 4];
              n++;
            }
          return sum / n;
        };
      return [mean(18, 28), mean(36, 46), draws];
    };
    // The GLB: a 0.9 x 2 quad facing +z with TEXCOORD_1 over it, instanced at x = -0.5 and x = 0.5.
    const floats = new Float32Array([
        ...[-0.45, -1, 0, 0.45, -1, 0, 0.45, 1, 0, -0.45, 1, 0],
        ...[0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        ...[0, 1, 1, 1, 1, 0, 0, 0],
        ...[-0.5, 0, 0, 0.5, 0, 0],
      ]),
      index = new Uint16Array([0, 1, 2, 0, 2, 3]),
      bin = new Uint8Array(floats.byteLength + 12);
    bin.set(new Uint8Array(floats.buffer), 0);
    bin.set(new Uint8Array(index.buffer), floats.byteLength);
    const json = new TextEncoder().encode(
        JSON.stringify({
          asset: { version: '2.0' },
          extensionsUsed: ['EXT_mesh_gpu_instancing'],
          scene: 0,
          scenes: [{ nodes: [0] }],
          nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 4 } } } }],
          meshes: [
            { primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_1: 2 }, indices: 3, material: 0 }] },
          ],
          materials: [
            { pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0, roughnessFactor: 1 } },
          ],
          buffers: [{ byteLength: bin.byteLength }],
          bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: 48 },
            { buffer: 0, byteOffset: 48, byteLength: 48 },
            { buffer: 0, byteOffset: 96, byteLength: 32 },
            { buffer: 0, byteOffset: 152, byteLength: 12 },
            { buffer: 0, byteOffset: 128, byteLength: 24 },
          ],
          accessors: [
            { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-0.45, -1, 0], max: [0.45, 1, 0] },
            { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
            { bufferView: 2, componentType: 5126, count: 4, type: 'VEC2' },
            { bufferView: 3, componentType: 5123, count: 6, type: 'SCALAR' },
            { bufferView: 4, componentType: 5126, count: 2, type: 'VEC3' },
          ],
        }),
      ),
      jsonLength = Math.ceil(json.length / 4) * 4,
      file = new Uint8Array(12 + 8 + jsonLength + 8 + bin.byteLength),
      view = new DataView(file.buffer);
    // GLB container (glTF 2.0 section 4.4): header, then a JSON chunk padded with spaces and a BIN chunk.
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, file.length, true);
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e4f534a, true);
    file.fill(0x20, 20, 20 + jsonLength);
    file.set(json, 20);
    view.setUint32(20 + jsonLength, bin.byteLength, true);
    view.setUint32(24 + jsonLength, 0x004e4942, true);
    file.set(bin, 28 + jsonLength);
    const model = parseGLTF(engine, file.buffer, [], [], { instancing }),
      out = { instanced: model.primitives.filter((p) => p.instances).length };
    out.off = await halves();
    // The bake: light from above and in front; a plate above the right instance shades it.
    const atlas = modelInstanceAtlas(model, { tileWidth: 8 }),
      baked = await bakeMeshLightmap(atlas.mesh, {
        width: atlas.width,
        height: atlas.height,
        radiometry: 'physical',
        lights: [{ type: 'directional', direction: [0, 1, 1], intensity: 2 }],
        occluders: [
          {
            positions: new Float32Array([0.02, 2.5, -1, 1.2, 2.5, -1, 1.2, 2.5, 4, 0.02, 2.5, 4]),
            indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
          },
        ],
      }),
      tile = (k) => {
        const x0 = Math.round(atlas.rects[k * 4 + 2] * atlas.width),
          y0 = Math.round(atlas.rects[k * 4 + 3] * atlas.height);
        let sum = 0;
        for (let y = 0; y < 8; y++)
          for (let x = 0; x < 8; x++) sum += baked.irradiance[((y0 + y) * atlas.width + x0 + x) * 3];
        return sum / 64;
      };
    out.count = atlas.count;
    out.tiles = [tile(0), tile(1)];
    const app = applyInstancedLightmap(model, baked, atlas);
    out.parts = app.parts.length;
    out.on = await halves();
    app.dispose();
    out.back = await halves();
    out.restored = model.primitives.every((p) => !p.material.shading);
    out.errors = errors;
    model.dispose();
    return out;
  });
  console.log('glb instanced', JSON.stringify(glb));
  assert.deepEqual(glb.errors, []);
  assert.equal(glb.instanced, 1, 'the GLB loads as one instanced primitive');
  assert.equal(glb.count, 2);
  // Lit: 2 * cos 45 = 1.414 W/m^2; shaded by the plate: 0.
  assert.ok(Math.abs(glb.tiles[0] - 2 * Math.SQRT1_2) < 1e-3 && glb.tiles[1] === 0, `tiles ${glb.tiles}`);
  assert.ok(glb.on[0] > 20 && glb.on[1] < 1, `each instance draws its own tile: ${glb.on}`);
  assert.equal(glb.on[2], glb.off[2], `draw calls ${glb.on[2]} vs ${glb.off[2]}`);
  assert.equal(glb.off[2], 1, 'the two instances are one draw');
  assert.ok(glb.back[0] < 1 && glb.restored, `disposed: ${glb.back}`);
} finally {
  await closeAll({ browser, servers: [server] });
}
