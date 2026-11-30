import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
import { openBrowser } from '../../../scripts/browser.js';

// LampWater on the GPU: the production WGSL against closed forms and double-precision integrals, then the whole pass:
// true darkness, Beer-Lambert of the direct image, the plume's optical depth, backscatter growing with turbidity, and a
// frame reached by seeking equal to the frame reached by playing. `--frames <dir>` also writes a before and after still.
const framesAt = process.argv.includes('--frames') ? process.argv[process.argv.indexOf('--frames') + 1] : undefined;
const browser = await openBrowser({ port: 'free', startPath: '/tests/modern-game.html' });
const errors = [];
browser.page.on('pageerror', (error) => errors.push(error.message));
browser.page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});

// E1 by its series (x < 1) or continued fraction (Abramowitz and Stegun 5.1.11 and 5.1.22), double precision.
const e1 = (x) => {
  if (x < 1) {
    let sum = -0.5772156649015329 - Math.log(x),
      term = 1;
    for (let k = 1; k < 60; k++) {
      term *= -x / k;
      sum -= term / k;
    }
    return sum;
  }
  let f = 0;
  for (let k = 80; k >= 1; k--) f = k / (1 + k / (x + f));
  return Math.exp(-x) / (x + f);
};

try {
  const result = await browser.page.evaluate(
    async ({ frames }) => {
      const { EngineKernel, box, PbrMaterial } = await import('/packages/core/dist/index.js');
      const water = await import('/packages/water/dist/lamp-water.js');
      const { TurbidVolume, turbidSampling } = await import('/packages/water/dist/turbid-volume.js');
      const { MarineSnow } = await import('/packages/water/dist/marine-snow.js');
      const { PostStack } = await import('/packages/post/dist/stack.js');
      const { LampWater, lampRig, lampLights, lakeSuperior, attenuation, forandFor, lampOptics } = water;
      const size = frames ? [640, 360] : [160, 96];
      const canvas = document.createElement('canvas');
      canvas.style.cssText = `width:${size[0]}px;height:${size[1]}px`;
      document.body.replaceChildren(canvas);
      const engine = await EngineKernel.create(canvas, {
        backend: 'webgpu',
        exactSize: size,
        camera: { position: [0, -158, 0], target: [0, -158, -10], near: 0.05, far: 300 },
      });
      const d = engine.gpu;
      d.pushErrorScope('validation');
      const out = {};

      // 1. Oracle: lampScatter, the pass's own WGSL, in a compute shader.
      const oracle = d.createComputePipeline({
        layout: 'auto',
        compute: {
          entryPoint: 'main',
          module: d.createShaderModule({
            code: `${lampOptics}
struct Case {origin:vec4f,ray:vec4f,span:vec4f,c:vec4f,bw:vec4f,bp:vec4f,f:vec4f,lamp:Lamp}
@group(0) @binding(0) var<storage,read> cases:array<Case>;
@group(0) @binding(1) var<storage,read_write> result:array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){
 if(id.x>=arrayLength(&cases)){return;}let k=cases[id.x];
 result[id.x]=vec4f(lampScatter(k.origin.xyz,k.ray.xyz,k.span.x,k.span.y,k.lamp,k.c.xyz,k.bw.xyz,k.bp.xyz,k.f.xyz,k.span.z,0.5),0);
}`,
          }),
        },
      });
      const runCases = async (cases) => {
        const data = new Float32Array(cases.length * 40);
        cases.forEach((k, i) => data.set(k, i * 40));
        const input = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
        d.queue.writeBuffer(input, 0, data);
        const output = d.createBuffer({ size: cases.length * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const staging = d.createBuffer({ size: cases.length * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const e = d.createCommandEncoder(),
          pass = e.beginComputePass();
        pass.setPipeline(oracle);
        pass.setBindGroup(
          0,
          d.createBindGroup({
            layout: oracle.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: input } },
              { binding: 1, resource: { buffer: output } },
            ],
          }),
        );
        pass.dispatchWorkgroups(Math.ceil(cases.length / 64));
        pass.end();
        e.copyBufferToBuffer(output, 0, staging, 0, output.size);
        d.queue.submit([e.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const r = new Float32Array(staging.getMappedRange().slice(0));
        [input, output, staging].forEach((b) => b.destroy());
        return r;
      };
      const optics = lakeSuperior,
        c = attenuation(optics),
        ff = forandFor(optics.backscatterFraction),
        fvec = [ff.nu, ff.k, ff.tail, 0];
      const caseOf = (origin, ray, ta, tb, n, lamp, scale = 1) => [
        ...origin, 0, ...ray, 0, ta, tb, n, 0,
        ...c.map((v, i) => v + (scale - 1) * optics.particleScattering[i]), 0,
        ...optics.waterScattering, 0, ...optics.particleScattering.map((v) => v * scale), 0, ...fvec,
        ...lamp.position, 0, ...(lamp.direction ?? [0, -1, 0]), lamp.outer ?? -2, ...lamp.intensity, lamp.inner ?? -2,
      ];
      const beta = (cosine, scale = 1) => {
        const psi = Math.acos(Math.max(-1, Math.min(1, cosine)));
        return [0, 1, 2].map(
          (i) => optics.waterScattering[i] * water.waterPhase(psi) + optics.particleScattering[i] * scale * water.forandPhase(ff, Math.max(psi, 5e-4)),
        );
      };
      const smooth = (lo, hi, x) => {
        const t = Math.min(Math.max((x - lo) / (hi - lo), 0), 1);
        return t * t * (3 - 2 * t);
      };
      // Double-precision reference: midpoint rule in t, 400,000 steps.
      const reference = (origin, ray, ta, tb, lamp, scale = 1) => {
        const n = 400000,
          dt = (tb - ta) / n,
          sum = [0, 0, 0],
          cc = c.map((v, i) => v + (scale - 1) * optics.particleScattering[i]);
        for (let i = 0; i < n; i++) {
          const t = ta + (i + 0.5) * dt,
            p = origin.map((o, k) => o + ray[k] * t),
            l = p.map((v, k) => v - lamp.position[k]),
            dl = Math.hypot(...l),
            w = l.map((v) => v / dl),
            cosine = -(w[0] * ray[0] + w[1] * ray[1] + w[2] * ray[2]),
            along = lamp.direction ? w[0] * lamp.direction[0] + w[1] * lamp.direction[1] + w[2] * lamp.direction[2] : 1,
            cone = lamp.direction ? smooth(lamp.outer, lamp.inner, along) : 1,
            b = beta(cosine, scale);
          for (let k = 0; k < 3; k++) sum[k] += (b[k] * lamp.intensity[k] * cone * Math.exp(-cc[k] * (dl + t)) * dt) / (dl * dl);
        }
        return sum;
      };
      // a. Collinear backscatter: lamp 0.5 m behind the camera (1 mm off the axis), looking away along -z, 0..12 m.
      //    L = beta(180) I e^{cs} [F(u)] from s to s + T, F(u) = -e^{-2cu} / u + 2c E1(2cu).
      const s = 0.5,
        T = 12,
        collinear = { position: [0.001, 0, s], intensity: [1000, 1000, 1000] };
      // b. Off-axis lamps, a spot beam crossing the view, and a lamp beside a far wall.
      const cos = (deg) => Math.cos((deg * Math.PI) / 180);
      const general = [
        [[0, 0, 0], [0, 0, -1], 0, 15, { position: [0.6, 0.2, 0], intensity: [900, 800, 700] }],
        [[0, 0, 0], [0.6, 0, -0.8], 0.2, 20, { position: [-0.8, 0.3, -0.5], intensity: [500, 500, 500], direction: [0.3, -0.2, -0.93], outer: cos(40), inner: cos(25) }],
        [[1, -2, 3], [0, -0.6, -0.8], 0, 8, { position: [1.5, -2, 1], intensity: [2000, 1500, 1000] }],
      ].map(([o, r, ta, tb, lamp]) => {
        const l = Math.hypot(...r);
        return [o, r.map((v) => v / l), ta, tb, lamp];
      });
      const cases = [caseOf([0, 0, 0], [0, 0, -1], 0, T, 64, collinear), ...general.map((g) => caseOf(g[0], g[1], g[2], g[3], 64, g[4])),
        ...general.map((g) => caseOf(g[0], g[1], g[2], g[3], 24, g[4]))];
      // c. Turbidity: particle scattering times 0.25, 1, 4 and 16, a lamp 0.6 m beside the camera.
      const side = { position: [0.6, 0.1, 0], intensity: [1000, 1000, 1000] };
      for (const scale of [0.25, 1, 4, 16]) cases.push(caseOf([0, 0, 0], [0, 0, -1], 0, 30, 64, side, scale));
      const got = await runCases(cases);
      const v = (i) => [got[4 * i], got[4 * i + 1], got[4 * i + 2]];
      const b180 = beta(-1);
      out.collinear = [0, 1, 2].map((k) => {
        const kk = 2 * c[k],
          F = (u) => -Math.exp(-kk * u) / u + kk * e1Ref(kk * u);
        const exact = b180[k] * collinear.intensity[k] * Math.exp(c[k] * s) * (F(s + T) - F(s));
        return { exact, gpu: v(0)[k], error: Math.abs(v(0)[k] - exact) / exact };
      });
      out.general = general.map((g, i) => {
        const ref = reference(g[0], g[1], g[2], g[3], g[4]);
        return {
          ref,
          error64: Math.max(...[0, 1, 2].map((k) => Math.abs(v(1 + i)[k] - ref[k]) / ref[k])),
          error24: Math.max(...[0, 1, 2].map((k) => Math.abs(v(1 + general.length + i)[k] - ref[k]) / ref[k])),
        };
      });
      out.turbidity = [0, 1, 2, 3].map((j) => v(1 + 2 * general.length + j)[1]);

      // 2. The whole pass. Recorders read the stage's input and output in linear light.
      const recordCode = `@group(0) @binding(0) var t:texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> out:array<vec4f>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
 let size=textureDimensions(t);if(any(id.xy>=size)){return;}out[id.y*size.x+id.x]=textureLoad(t,vec2i(id.xy),0);
}`;
      let recordPipeline;
      const recorders = [];
      const recorder = (name) => {
        const r = { name, buffer: undefined, size: [0, 0] };
        recorders.push(r);
        return {
          name,
          setup() {},
          joinStack() {
            return {
              kind: 'hdr',
              render(c, input) {
                recordPipeline ??= d.createComputePipeline({
                  layout: 'auto',
                  compute: { module: d.createShaderModule({ code: recordCode }), entryPoint: 'main' },
                });
                if (!r.buffer || r.size[0] !== c.width || r.size[1] !== c.height) {
                  r.buffer?.destroy();
                  r.size = [c.width, c.height];
                  r.buffer = d.createBuffer({ size: c.width * c.height * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
                }
                const pass = c.encoder.beginComputePass();
                pass.setPipeline(recordPipeline);
                pass.setBindGroup(0, d.createBindGroup({
                  layout: recordPipeline.getBindGroupLayout(0),
                  entries: [{ binding: 0, resource: input }, { binding: 1, resource: { buffer: r.buffer } }],
                }));
                pass.dispatchWorkgroups(Math.ceil(c.width / 8), Math.ceil(c.height / 8));
                pass.end();
                return input;
              },
            };
          },
        };
      };
      const read = async (r) => {
        const staging = d.createBuffer({ size: r.buffer.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const e = d.createCommandEncoder();
        e.copyBufferToBuffer(r.buffer, 0, staging, 0, r.buffer.size);
        d.queue.submit([e.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const data = new Float32Array(staging.getMappedRange().slice(0));
        staging.destroy();
        return { data, width: r.size[0], height: r.size[1] };
      };
      engine.scene.background = '#000000';
      const marker = engine
        .createMesh()
        .setGeometry(box(4, 4, 1))
        .setMaterial(new PbrMaterial({ color: '#d0d0d0', roughness: 1 }))
        .setPosition([0, -158, -10.5]);
      const options = { jitter: false };
      const lampWater = new LampWater(options);
      PostStack.attach(engine, [recorder('in'), lampWater, recorder('out')]);
      const frame = async () => {
        engine.render({ delta: 0 });
        return [await read(recorders[0]), await read(recorders[1])];
      };
      const at = (f, x, y) => Array.from(f.data.subarray((y * f.width + x) * 4, (y * f.width + x) * 4 + 3));
      const cx = Math.floor(size[0] / 2),
        cy = Math.floor(size[1] / 2);
      // a. No lamps, a daylit box 10 m away (the face at z = -10): the direct image is the box times exp(-c R).
      engine.lighting.direction.set([0.2, 1, 0.6, 3]);
      let [input, output] = await frame();
      const R = 10 / Math.cos(0);
      out.direct = [0, 1, 2].map((k) => {
        const expected = at(input, cx, cy)[k] * Math.exp(-c[k] * R);
        return { expected, got: at(output, cx, cy)[k], error: Math.abs(at(output, cx, cy)[k] - expected) / Math.max(expected, 1e-9) };
      });
      // b. True darkness: no sunlight and no lamps at 161 m gives a black frame.
      engine.lighting.radiance.fill(0);
      engine.lighting.ambient.fill(0);
      [input, output] = await frame();
      out.darkness = 0;
      for (let i = 0; i < output.data.length; i++) if (i % 4 !== 3) out.darkness = Math.max(out.darkness, output.data[i]);
      // c. The plume's optical depth: a uniform 0.004 kg/m^3 box 2 m deep in front of the camera, sunlit box behind.
      // Bright enough that the result stays a normal half float (the HDR chain is rgba16float).
      engine.lighting.radiance.fill(300);
      const plume = new TurbidVolume({ min: [-5, -163, -3], max: [5, -153, -1], cells: [10, 10, 4] });
      plume.set(new Float32Array(400).fill(0.004));
      options.volume = plume;
      options.volumeSteps = 8;
      options.shadowSteps = 0;
      [input, output] = await frame();
      out.plume = [0, 1, 2].map((k) => {
        const kv = plume.options.absorption[k] + plume.options.scattering[k];
        const expected = at(input, cx, cy)[k] * Math.exp(-c[k] * R - kv * 0.004 * 2);
        return { expected, got: at(output, cx, cy)[k], error: Math.abs(at(output, cx, cy)[k] - expected) / Math.max(expected, 1e-12) };
      });
      // d. Backscatter grows with turbidity: no surface, a lamp rig, the plume at 0, 0.0005, 0.002 and 0.008 kg/m^3 (optical depth 0 to about 10 across it).
      engine.lighting.radiance.fill(0);
      marker.setPosition([0, -400, 0]);
      options.lamps = lampRig([0, -158, 0], [0, 0, -1]);
      options.shadowSteps = 6;
      options.volumeSteps = 48;
      out.backscatter = [];
      for (const m of [0, 0.0005, 0.002, 0.008]) {
        plume.set(new Float32Array(400).fill(m));
        [, output] = await frame();
        let sum = 0;
        for (let i = 0; i < output.data.length; i += 4) sum += output.data[i + 1];
        out.backscatter.push(sum / (output.data.length / 4));
      }
      // e. Seek and replay with marine snow: time 10 s reached directly and by playing 0 to 10 s at 24 fps.
      options.volume = undefined;
      options.snow = new MarineSnow({ layers: [{ diameter: 3, density: 3000, sinking: 300 }, { diameter: 1, density: 20000, sinking: 60 }] });
      options.time = 10;
      const seek = (await frame())[1].data.slice();
      for (let f = 0; f <= 240; f++) {
        options.time = f / 24;
        engine.render({ delta: 0 });
      }
      options.time = 10;
      const played = (await frame())[1].data;
      let differ = 0;
      for (let i = 0; i < seek.length; i++) if (seek[i] !== played[i]) differ++;
      out.seekDiffer = differ;
      options.time = 11;
      const later = (await frame())[1].data;
      let moved = 0;
      for (let i = 0; i < seek.length; i++) if (seek[i] !== later[i]) moved++;
      out.snowMoved = moved;
      out.validation = (await d.popErrorScope())?.message ?? null;

      // 3. Before and after stills: a bed, a wreck plate and a lamp rig at 161 m.
      if (frames) {
        const { BedMesh } = await import('/packages/terrain/dist/bed-mesh.js');
        const { bedSurface } = await import('/packages/physics/dist/earth.js');
        const { Clustered } = await import('/packages/clustered/dist/index.js');
        const shape = { columns: 96, rows: 96, width: 48, depth: 48, centre: [0, -12] };
        const elevations = new Float64Array(97 * 97);
        for (let col = 0; col <= 96; col++)
          for (let r = 0; r <= 96; r++) {
            const x = -24 + col / 2,
              z = -36 + r / 2;
            elevations[r + 97 * col] = -161 + 0.25 * Math.sin(0.9 * x + 0.3 * z) * Math.cos(0.7 * z) + 0.6 * Math.exp(-((x - 1.5) ** 2 + (z + 9) ** 2) / 6);
          }
        const bed = new BedMesh(bedSurface(shape, elevations));
        engine.createMesh().setGeometry(bed.geometry()).setMaterial(new PbrMaterial({ color: '#5a4a3a', roughness: 0.95 }));
        engine.createMesh().setGeometry(box(6, 3, 0.4)).setMaterial(new PbrMaterial({ color: '#7a2a1c', roughness: 0.7, metalness: 0.3 }))
          .setPosition([1.5, -159.4, -10]).setRotation([0.05, 0.38, 0.12]);
        engine.camera.position = [0, -158.6, 0];
        engine.camera.target = [0.5, -160.2, -10];
        const lamps = lampRig([0, -158.6, 0], [0.05, -0.16, -1], [0, 1, 0], { intensity: 600, separation: 1.6 });
        const lights = Clustered.attach(engine);
        lights.setLights(lampLights(lamps));
        options.lamps = lamps;
        const silt = new TurbidVolume({ min: [-6, -161.5, -14], max: [8, -158, -6], cells: [28, 7, 16] });
        const cloud = new Float32Array(28 * 7 * 16);
        for (let z = 0; z < 16; z++)
          for (let y = 0; y < 7; y++)
            for (let x = 0; x < 28; x++)
              cloud[x + 28 * (y + 7 * z)] = 0.02 * Math.exp(-((x - 18) ** 2 / 40 + (y - 1) ** 2 / 6 + (z - 8) ** 2 / 20));
        silt.set(cloud);
        options.volume = silt;
        options.snow = new MarineSnow();
        options.time = 4;
        options.enabled = false;
        const before = (await frame())[1];
        options.enabled = true;
        const after = (await frame())[1];
        out.frames = { width: size[0], height: size[1], before: Array.from(before.data), after: Array.from(after.data) };
      }
      return out;

      function e1Ref(x) {
        if (x < 1) {
          let sum = -0.5772156649015329 - Math.log(x),
            term = 1;
          for (let k = 1; k < 60; k++) {
            term *= -x / k;
            sum -= term / k;
          }
          return sum;
        }
        let f = 0;
        for (let k = 80; k >= 1; k--) f = k / (1 + k / (x + f));
        return Math.exp(-x) / (x + f);
      }
    },
    { frames: !!framesAt },
  );
  assert.ok(Math.abs(e1(0.5) - 0.5597735947761608) < 1e-12 && Math.abs(e1(2) - 0.04890051070806112) < 1e-12);
  const { frames: stills, ...report } = result;
  console.log(JSON.stringify(report, null, 1));
  assert.deepEqual(errors, []);
  assert.equal(result.validation, null);
  for (const k of result.collinear) assert.ok(k.error < 0.01, `collinear backscatter off its closed form by ${k.error}`);
  for (const g of result.general) {
    assert.ok(g.error64 < 0.01, `64-sample lamp scatter off the double integral by ${g.error64}`);
    assert.ok(g.error24 < 0.03, `24-sample lamp scatter off the double integral by ${g.error24}`);
  }
  // Backscatter grows with turbidity while the lamp light still reaches the view axis 0.6 m away; at 16 times the
  // particles (c about 8.6 per metre) the side lamps can no longer reach it, which is why survey lamps sit apart from
  // the camera (Jaffe 1990).
  for (let i = 1; i < 3; i++) assert.ok(result.turbidity[i] > result.turbidity[i - 1], 'backscatter grows with particle scattering');
  assert.ok(result.turbidity[3] < result.turbidity[2], 'very turbid water no longer carries the side lamps to the view axis');
  assert.ok(result.backscatter[3] > 1.1 * result.backscatter[0], 'the plume adds a visible veil');
  for (const k of result.direct) assert.ok(k.error < 2e-3, `direct image off exp(-cR) by ${k.error}`);
  assert.equal(result.darkness, 0, 'no light at 161 m is a black frame');
  for (const k of result.plume) assert.ok(k.error < 2e-3, `plume transmittance off its column by ${k.error}`);
  for (let i = 1; i < result.backscatter.length; i++)
    assert.ok(result.backscatter[i] > result.backscatter[i - 1], `plume backscatter does not grow: ${result.backscatter}`);
  assert.equal(result.seekDiffer, 0, 'a seek and a replay to the same time differ');
  assert.ok(result.snowMoved > 0, 'the snow did not move in a second');
  if (framesAt && stills) {
    await mkdir(framesAt, { recursive: true });
    for (const name of ['before', 'after']) await writeFile(`${framesAt}/lamps-${name}.png`, png(stills[name], stills.width, stills.height));
  }
} finally {
  await browser.close();
}

// Linear HDR to an 8-bit sRGB PNG at exposure 1 (Reinhard on luminance would hide the measured falloff, so none).
function png(data, width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const encode = (v) => {
    const x = Math.min(Math.max(v, 0), 1);
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let k = 0; k < 3; k++) raw[y * (width * 3 + 1) + 1 + x * 3 + k] = encode(data[(y * width + x) * 4 + k]);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type, body) => {
    const b = Buffer.concat([Buffer.from(type), body]);
    let c = 0xffffffff;
    for (const byte of b) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
    const len = Buffer.alloc(4),
      crc = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, b, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
