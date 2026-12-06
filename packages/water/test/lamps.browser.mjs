import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
import { openBrowser } from '../../../scripts/browser.js';

// LampWater on the GPU: the production WGSL against closed forms and double-precision integrals, then the whole pass:
// true darkness, Beer-Lambert of the direct image, the plume's optical depth, backscatter growing with turbidity, and a
// frame reached by seeking equal to the frame reached by playing. `--frames <dir>` also writes the J3 wreck stills (old and new water, metered exposure, lamp spacing).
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
      const {
        LampWater,
        lampRig,
        lampLights,
        lakeSuperior,
        lakeSuperiorOffshore,
        meterExposure,
        attenuation,
        forandFor,
        lampOptics,
      } = water;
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
        const input = d.createBuffer({
          size: data.byteLength,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        d.queue.writeBuffer(input, 0, data);
        const output = d.createBuffer({
          size: cases.length * 16,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        });
        const staging = d.createBuffer({
          size: cases.length * 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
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
        ...origin,
        0,
        ...ray,
        0,
        ta,
        tb,
        n,
        0,
        ...c.map((v, i) => v + (scale - 1) * optics.particleScattering[i]),
        0,
        ...optics.waterScattering,
        0,
        ...optics.particleScattering.map((v) => v * scale),
        0,
        ...fvec,
        ...lamp.position,
        0,
        ...(lamp.direction ?? [0, -1, 0]),
        lamp.outer ?? -2,
        ...lamp.intensity,
        lamp.inner ?? -2,
      ];
      const beta = (cosine, scale = 1) => {
        const psi = Math.acos(Math.max(-1, Math.min(1, cosine)));
        return [0, 1, 2].map(
          (i) =>
            optics.waterScattering[i] * water.waterPhase(psi) +
            optics.particleScattering[i] * scale * water.forandPhase(ff, Math.max(psi, 5e-4)),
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
          for (let k = 0; k < 3; k++)
            sum[k] += (b[k] * lamp.intensity[k] * cone * Math.exp(-cc[k] * (dl + t)) * dt) / (dl * dl);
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
        [
          [0, 0, 0],
          [0.6, 0, -0.8],
          0.2,
          20,
          {
            position: [-0.8, 0.3, -0.5],
            intensity: [500, 500, 500],
            direction: [0.3, -0.2, -0.93],
            outer: cos(40),
            inner: cos(25),
          },
        ],
        [[1, -2, 3], [0, -0.6, -0.8], 0, 8, { position: [1.5, -2, 1], intensity: [2000, 1500, 1000] }],
      ].map(([o, r, ta, tb, lamp]) => {
        const l = Math.hypot(...r);
        return [o, r.map((v) => v / l), ta, tb, lamp];
      });
      const cases = [
        caseOf([0, 0, 0], [0, 0, -1], 0, T, 64, collinear),
        ...general.map((g) => caseOf(g[0], g[1], g[2], g[3], 64, g[4])),
        ...general.map((g) => caseOf(g[0], g[1], g[2], g[3], 24, g[4])),
      ];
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
                  r.buffer = d.createBuffer({
                    size: c.width * c.height * 16,
                    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
                  });
                }
                const pass = c.encoder.beginComputePass();
                pass.setPipeline(recordPipeline);
                pass.setBindGroup(
                  0,
                  d.createBindGroup({
                    layout: recordPipeline.getBindGroupLayout(0),
                    entries: [
                      { binding: 0, resource: input },
                      { binding: 1, resource: { buffer: r.buffer } },
                    ],
                  }),
                );
                pass.dispatchWorkgroups(Math.ceil(c.width / 8), Math.ceil(c.height / 8));
                pass.end();
                return input;
              },
            };
          },
        };
      };
      const read = async (r) => {
        const staging = d.createBuffer({
          size: r.buffer.size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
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
      const options = { jitter: false, water: lakeSuperior };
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
        return {
          expected,
          got: at(output, cx, cy)[k],
          error: Math.abs(at(output, cx, cy)[k] - expected) / Math.max(expected, 1e-9),
        };
      });
      // b. True darkness: no sunlight and no lamps at 161 m gives a black frame.
      engine.lighting.radiance.fill(0);
      engine.lighting.ambient.fill(0);
      [input, output] = await frame();
      out.darkness = 0;
      for (let i = 0; i < output.data.length; i++)
        if (i % 4 !== 3) out.darkness = Math.max(out.darkness, output.data[i]);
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
        return {
          expected,
          got: at(output, cx, cy)[k],
          error: Math.abs(at(output, cx, cy)[k] - expected) / Math.max(expected, 1e-12),
        };
      });
      // d. Backscatter grows with turbidity: no surface, a lamp rig, the plume at 0, 0.0005, 0.002 and 0.008 kg/m^3 (optical depth 0 to about 10 across it).
      engine.lighting.radiance.fill(0);
      marker.setPosition([0, -400, 0]);
      options.lamps = lampRig([0, -158, 0], [0, 0, -1], [0, 1, 0], { separation: 1.2 });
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
      options.snow = new MarineSnow({
        layers: [
          { diameter: 3, density: 3000, sinking: 300 },
          { diameter: 1, density: 20000, sinking: 60 },
        ],
      });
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
      // f. Wider lamps, less veil (Jaffe 1990): offshore water, no surface, the mean veil over the frame and on the axis.
      options.snow = undefined;
      options.water = lakeSuperiorOffshore;
      out.separation = [];
      for (const separation of [0.5, 1, 2, 3]) {
        options.lamps = lampRig([0, -158, 0], [0, 0, -1], [0, 1, 0], { separation });
        [, output] = await frame();
        let sum = 0;
        for (let i = 0; i < output.data.length; i += 4) sum += output.data[i + 1];
        out.separation.push({ separation, mean: sum / (output.data.length / 4), axis: at(output, cx, cy)[1] });
      }
      // g. Exposure is a gain on the whole in-water image: 2 doubles every channel exactly (a power of two).
      const unit = (await frame())[1].data.slice();
      options.exposure = 2;
      const doubled = (await frame())[1].data;
      options.exposure = undefined;
      out.exposureOff = 0;
      for (let i = 0; i < unit.length; i++) if (i % 4 !== 3 && doubled[i] !== 2 * unit[i]) out.exposureOff++;
      out.validation = (await d.popErrorScope())?.message ?? null;

      // 3. Stills: a wreck-sized bed, a hull-sized side 7 to 15 m away and a lamp rig at 161 m.
      if (frames) {
        const { BedMesh } = await import('/packages/terrain/dist/bed-mesh.js');
        const { bedSurface } = await import('/packages/physics/dist/earth.js');
        const { Clustered } = await import('/packages/clustered/dist/index.js');
        // A 120 m square of bed at 1 m spacing, gentle relief, a scour trough along the hull.
        const shape = { columns: 120, rows: 120, width: 120, depth: 120, centre: [0, -20] };
        const elevations = new Float64Array(121 * 121);
        const hullAt = (x, z) => Math.abs(-0.444 * (x - 4) - 0.896 * (z + 10)); // distance from the hull's plane
        for (let col = 0; col <= 120; col++)
          for (let r = 0; r <= 120; r++) {
            const x = -60 + col,
              z = -80 + r;
            elevations[r + 121 * col] =
              -161 +
              0.3 * Math.sin(0.37 * x + 0.21 * z) * Math.cos(0.29 * z - 0.1 * x) +
              0.12 * Math.sin(1.7 * x) * Math.sin(1.3 * z) -
              0.8 * Math.exp(-((hullAt(x, z) - 1.5) ** 2) / 3);
          }
        const bed = new BedMesh(bedSurface(shape, elevations));
        engine
          .createMesh()
          .setGeometry(bed.geometry())
          .setMaterial(new PbrMaterial({ color: '#6e604c', roughness: 0.95 }));
        // The hull side: 40 m of a 222 m hull, 11 m deep, sunk 2 m into the clay, its plane 7.2 m from the camera.
        engine
          .createMesh()
          .setGeometry(box(40, 11, 0.6))
          .setMaterial(new PbrMaterial({ color: '#8c6a58', roughness: 0.8, metalness: 0.2 }))
          .setPosition([4, -157.5, -10])
          .setRotation([0, 0.46, 0]);
        // Debris on the bed at 4 to 6 m: a plate and a frame.
        engine
          .createMesh()
          .setGeometry(box(1.6, 0.15, 1.1))
          .setMaterial(new PbrMaterial({ color: '#7a5040', roughness: 0.9 }))
          .setPosition([-1.2, -160.95, -4.5])
          .setRotation([0.08, 0.6, 0.05]);
        engine
          .createMesh()
          .setGeometry(box(0.2, 1.4, 0.2))
          .setMaterial(new PbrMaterial({ color: '#6a5a50', roughness: 0.9 }))
          .setPosition([1.4, -160.4, -6])
          .setRotation([0.3, 0, 0.4]);
        const eye = [0, -158.6, 0],
          ahead = [0.2, -0.17, -1];
        engine.camera.position = eye;
        engine.camera.target = [eye[0] + ahead[0] * 8, eye[1] + ahead[1] * 8, eye[2] + ahead[2] * 8];
        const lights = Clustered.attach(engine);
        options.volume = undefined;
        options.snow = new MarineSnow();
        options.time = 4;
        out.frames = { width: size[0], height: size[1], stills: {} };
        out.stills = {};
        const shoot = async (name, water, rig, metered, enabled = true) => {
          const lamps = lampRig(eye, ahead, [0, 1, 0], rig);
          lights.setLights(lampLights(lamps));
          options.lamps = lamps;
          options.water = water;
          options.exposure = metered ? meterExposure(lamps, eye, ahead, { distance: 8, water }) : 1;
          options.enabled = enabled;
          const image = (await frame())[1];
          out.frames.stills[name] = Array.from(image.data);
          // The hull at the frame's centre against the open water at the top left corner, green channel.
          const hull = at(image, cx, cy)[1],
            open = at(image, 8, 8)[1];
          out.stills[name] = {
            exposure: options.exposure,
            hull,
            water: open,
            contrast: (hull - open) / Math.max(hull + open, 1e-9),
          };
        };
        // The J3 frame as first landed: the lake-wide mean water, 600 per sr lamps 1.6 m apart, exposure 1.
        await shoot('j3-1-mean-water-unmetered', lakeSuperior, { intensity: 600, separation: 1.6 }, false);
        await shoot('j3-2-mean-water-metered', lakeSuperior, {}, true);
        await shoot('j3-3-offshore-metered', lakeSuperiorOffshore, {}, true);
        await shoot('j3-4-offshore-lamps-0.5m-metered', lakeSuperiorOffshore, { separation: 0.5 }, true);
        await shoot(
          'j3-5-offshore-lamps-3m-narrow-metered',
          lakeSuperiorOffshore,
          { separation: 3, toe: 0, cone: [15, 30] },
          true,
        );
        await shoot('j3-0-no-water', lakeSuperiorOffshore, {}, true, false);
        options.enabled = true;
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
  for (const k of result.collinear)
    assert.ok(k.error < 0.01, `collinear backscatter off its closed form by ${k.error}`);
  for (const g of result.general) {
    assert.ok(g.error64 < 0.01, `64-sample lamp scatter off the double integral by ${g.error64}`);
    assert.ok(g.error24 < 0.03, `24-sample lamp scatter off the double integral by ${g.error24}`);
  }
  // Backscatter grows with turbidity while the lamp light still reaches the view axis 0.6 m away; at 16 times the
  // particles (c about 8.6 per metre) the side lamps can no longer reach it, which is why survey lamps sit apart from
  // the camera (Jaffe 1990).
  for (let i = 1; i < 3; i++)
    assert.ok(result.turbidity[i] > result.turbidity[i - 1], 'backscatter grows with particle scattering');
  assert.ok(
    result.turbidity[3] < result.turbidity[2],
    'very turbid water no longer carries the side lamps to the view axis',
  );
  assert.ok(result.backscatter[3] > 1.1 * result.backscatter[0], 'the plume adds a visible veil');
  for (const k of result.direct) assert.ok(k.error < 2e-3, `direct image off exp(-cR) by ${k.error}`);
  assert.equal(result.darkness, 0, 'no light at 161 m is a black frame');
  for (const k of result.plume) assert.ok(k.error < 2e-3, `plume transmittance off its column by ${k.error}`);
  for (let i = 1; i < result.backscatter.length; i++)
    assert.ok(
      result.backscatter[i] > result.backscatter[i - 1],
      `plume backscatter does not grow: ${result.backscatter}`,
    );
  assert.equal(result.seekDiffer, 0, 'a seek and a replay to the same time differ');
  for (let i = 1; i < result.separation.length; i++) {
    assert.ok(
      result.separation[i].mean < result.separation[i - 1].mean,
      `the veil does not fall as the lamps spread: ${JSON.stringify(result.separation)}`,
    );
    assert.ok(
      result.separation[i].axis < result.separation[i - 1].axis,
      `the axis veil does not fall as the lamps spread: ${JSON.stringify(result.separation)}`,
    );
  }
  assert.equal(result.exposureOff, 0, 'exposure 2 is not exactly twice exposure 1');
  assert.ok(result.snowMoved > 0, 'the snow did not move in a second');
  if (framesAt && stills) {
    await mkdir(framesAt, { recursive: true });
    for (const [name, data] of Object.entries(stills.stills))
      await writeFile(`${framesAt}/${name}.png`, png(data, stills.width, stills.height));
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
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
