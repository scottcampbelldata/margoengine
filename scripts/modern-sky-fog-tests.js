import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { openBrowser } from './browser.js';
import { Sky } from '../packages/sky/dist/index.js';
import { optionalGPU } from '../tests/support/optional-gpu.js';

// Retain the actual 1x shader as the reference, without copying fog/sky math. Since d33be0d67 the sky compiles only the
// day model in use (KB2224a), so each model has its own reference shader: the Preetham text has no Bruneton lookup and
// reads no tables (binding 1).
const singleShaders = {};
for (const model of ['preetham', 'bruneton']) {
  const fixture = optionalGPU(),
    sourceDepth = Object.assign(
      fixture.engine.gpu.createTexture({
        size: [128, 96],
        format: 'depth32float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      }),
      { depthOrArrayLayers: 1 },
    );
  const sourceSky = new Sky({ model, fog: { depth: () => sourceDepth } });
  try {
    fixture.engine.use(sourceSky);
    fixture.frame();
    singleShaders[model] = fixture.pipelines.find((p) => p.fragment?.entryPoint === 'fogFragment').fragment.module.code;
  } finally {
    sourceSky.dispose();
    sourceDepth.destroy();
    fixture.cleanup();
  }
  assert.doesNotMatch(singleShaders[model], /@builtin\(sample_index\)/);
}
const dayCalls = {
  bruneton: 'color=brunetonSky(scattering,',
  preetham: 'color=preetham(w,s);',
};
for (const [model, other] of [
  ['bruneton', 'preetham'],
  ['preetham', 'bruneton'],
]) {
  assert.ok(singleShaders[model].includes(dayCalls[model]), `${model} reference shader lacks its day model`);
  assert.ok(!singleShaders[model].includes(dayCalls[other]), `${model} reference shader also calls ${other}`);
}
// The engine's fog pass is compared with a float64 reference of its maths carrying a derived error bound
// (tests/support/sky-fog-reference.js, which writes out the derivation: the WGSL accuracy of each operation, carried
// through the expression, then rgba16float blending). A bit-for-bit match with a second GPU render held only on
// Chromium; Firefox's rounding differs by one or two f16 steps, which the spec allows (manager ruling, 2026-11-29).
// The reference shaders above give the probes the sky's own radiance and the fragment's interpolated uv.
const browser = await openBrowser({
    startPath: '/tests/modern-game.html',
    port: 5198,
    compat: false,
  }),
  errors = [];
browser.page.on('pageerror', (error) => errors.push(error.message));
browser.page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
try {
  const result = await browser.page.evaluate(
    async ({ singleShaders }) => {
      const { Sky, FOG_RAYLEIGH } = await import('/packages/sky/dist/index.js'),
        { Camera } = await import('/packages/core/dist/index.js'),
        reference = await import('/tests/support/sky-fog-reference.js');
      const assert = (condition, message) => {
        if (!condition) throw new Error(message);
      };
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: 'high-performance',
      });
      assert(adapter, 'WebGPU adapter unavailable');
      const d = await adapter.requestDevice(),
        resources = [],
        modules = [],
        uncaptured = [];
      d.addEventListener('uncapturederror', (event) => uncaptured.push(event.error.message));
      const texture = (descriptor) => {
        const value = d.createTexture(descriptor);
        resources.push(value);
        return value;
      };
      const buffer = (descriptor) => {
        const value = d.createBuffer(descriptor);
        resources.push(value);
        return value;
      };
      const shader = (code) => {
        const value = d.createShaderModule({ code });
        modules.push(value);
        return value;
      };
      const readBack = async (source, encoder) => {
        const read = buffer({
          size: source.size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        encoder.copyBufferToBuffer(source, 0, read, 0, source.size);
        d.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        try {
          return new Float32Array(read.getMappedRange()).slice();
        } finally {
          read.unmap();
        }
      };
      const background = [0.125, 0.25, 0.5],
        depths = [
          [0, 0, 0, 0],
          [0.01, 0, 0, 0],
          [0, 0.01, 0, 0],
          [0, 0, 0.01, 0],
          [0, 0, 0, 0.01],
          [0.01, 0.01, 0.01, 0.01],
          [0.002, 0, 0.01, 0],
          [0.25, 0.002, 0, 0],
          [0.25, 0.25, 0.25, 0.25],
          [0.002, 0.01, 0.004, 0.008],
        ],
        width = depths.length;
      const level = new Camera({
          position: [0, 1, 0],
          target: [0, 1, -1],
          near: 1,
          far: 1000,
        }),
        // Looking 10 degrees up, so the rays climb through the height falloff's scale heights.
        raised = new Camera({
          position: [0, 1, 0],
          target: [0, 1 + Math.tan(Math.PI / 18), -1],
          near: 1,
          far: 1000,
        });
      level.update(1, true);
      raised.update(1, true);
      let borrowedDepth,
        validationPending = true;
      d.pushErrorScope('validation');
      const host = {
        gpu: d,
        camera: level,
        removePlugin() {},
        sceneOf() {
          return this;
        },
      };
      const sky = new Sky({
          model: 'bruneton',
          hours: 12,
          timeScale: 0,
          fog: { depth: () => borrowedDepth, density: 0.008, start: 45 },
        }),
        passes = {};
      try {
        sky.setup(host);
        sky.registerPasses({
          add(pass) {
            passes[pass.name] = pass;
          },
        });
        const vertex =
          '@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);}';
        // Probes compiled with each model's own 1x fog shader, so they share its vertex stage, interpolation and sky:
        // uvProbe reads each sample's interpolated uv and stored depth; skyProbe evaluates skyRadiance at given rays.
        const probeText = `
@group(0) @binding(8) var<storage,read_write> probeOut:array<vec4f>;
@group(0) @binding(9) var<storage,read> probeRays:array<vec4f>;
@group(0) @binding(10) var probeDepth:texture_depth_multisampled_2d;
@fragment fn uvProbe(i:Vertex,@builtin(sample_index) s:u32)->@location(0) vec4f{let x=vec2i(i.position.xy);probeOut[u32(x.x)*4u+s]=vec4f(i.uv,textureLoad(probeDepth,x,i32(s)),0);return vec4f(0);}
@fragment fn skyProbe(i:Vertex)->@location(0) vec4f{let r=probeRays[u32(i.position.x)].xyz;probeOut[u32(i.position.x)]=vec4f(skyRadiance(normalize(vec3f(r.x,max(0.0001,r.y),r.z)),0.0),1);return vec4f(0);}`;
        const probeModules = {};
        const probePipeline = (model, entryPoint, samples) => {
          probeModules[model] ??= shader(singleShaders[model] + probeText);
          return d.createRenderPipeline({
            layout: 'auto',
            vertex: { module: probeModules[model], entryPoint: 'vertex' },
            fragment: {
              module: probeModules[model],
              entryPoint,
              targets: [{ format: 'rgba16float', writeMask: 0 }],
            },
            multisample: { count: samples },
          });
        };
        const renderOnce = async (samples, { singleDepth, probe }) => {
          const depthSamples = singleDepth ? 1 : samples,
            color = texture({
              size: [width, 1],
              format: 'rgba16float',
              sampleCount: samples,
              usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            });
          borrowedDepth = texture({
            size: [width, 1],
            format: 'depth32float',
            sampleCount: depthSamples,
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
          });
          const surfaceDepth =
            depthSamples === samples
              ? borrowedDepth
              : texture({
                  size: [width, 1],
                  format: 'depth32float',
                  sampleCount: samples,
                  usage: GPUTextureUsage.RENDER_ATTACHMENT,
                });
          const seeded = depths.map((values) => (depthSamples === 1 ? [Math.max(...values)] : values));
          const seedModule = shader(
            vertex +
              `struct Seed { @location(0) color:vec4f,@builtin(frag_depth) depth:f32 }
@fragment fn fragment(@builtin(position) p:vec4f${depthSamples === 4 ? ',@builtin(sample_index) sample:u32' : ''})->Seed {
 let depths=array<${depthSamples === 4 ? 'vec4f' : 'f32'},${width}>(${seeded.map((values) => (depthSamples === 4 ? 'vec4f(' + values.join(',') + ')' : String(values[0]))).join(',')});
 return Seed(vec4f(${background.join(',')},1),depths[u32(p.x)]${depthSamples === 4 ? '[sample]' : ''});
}`,
          );
          const seedPipeline = d.createRenderPipeline({
            layout: 'auto',
            vertex: { module: seedModule, entryPoint: 'vertex' },
            fragment: {
              module: seedModule,
              entryPoint: 'fragment',
              targets: [{ format: 'rgba16float' }],
            },
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: true,
              depthCompare: 'always',
            },
            multisample: { count: depthSamples },
          });
          const out = buffer({
            size: width * samples * 16,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
          });
          const readoutModule =
            shader(`@group(0) @binding(0) var image:${samples === 4 ? 'texture_multisampled_2d' : 'texture_2d'}<f32>;
@group(0) @binding(1) var<storage,read_write> result:array<vec4f>;
@compute @workgroup_size(1) fn probe(@builtin(global_invocation_id) id:vec3u){result[id.x*${samples}u+id.y]=textureLoad(image,vec2i(i32(id.x),0),${samples === 4 ? 'i32(id.y)' : '0'});}`);
          const readout = d.createComputePipeline({
              layout: 'auto',
              compute: { module: readoutModule, entryPoint: 'probe' },
            }),
            readoutGroup = d.createBindGroup({
              layout: readout.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: color.createView() },
                { binding: 1, resource: { buffer: out } },
              ],
            });
          const encoder = d.createCommandEncoder(),
            clear = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: color.createView(),
                  loadOp: 'clear',
                  storeOp: 'store',
                  clearValue: [...background, 1],
                },
              ],
              depthStencilAttachment: {
                view: surfaceDepth.createView(),
                depthLoadOp: 'clear',
                depthClearValue: 0,
                depthStoreOp: 'store',
              },
            });
          clear.end();
          const context = {
            backend: 'webgpu',
            device: d,
            encoder,
            width,
            height: 1,
            format: 'rgba16float',
            color: color.createView(),
            depth: surfaceDepth.createView(),
            camera: host.camera,
            descriptor: {
              multisample: { count: samples },
              depthStencil: { format: 'depth32float' },
            },
          };
          sky.onPreUpdate(0);
          passes['sky:atmosphere'].execute(context);
          const seedColor =
            depthSamples === samples
              ? color
              : texture({
                  size: [width, 1],
                  format: 'rgba16float',
                  usage: GPUTextureUsage.RENDER_ATTACHMENT,
                });
          const seedPass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view: seedColor.createView(),
                loadOp: 'clear',
                storeOp: 'store',
              },
            ],
            depthStencilAttachment: {
              view: borrowedDepth.createView(),
              depthLoadOp: 'clear',
              depthClearValue: 0,
              depthStoreOp: 'store',
            },
          });
          seedPass.setPipeline(seedPipeline);
          seedPass.draw(3);
          seedPass.end();
          if (singleDepth) {
            const pass = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: color.createView(),
                  loadOp: 'clear',
                  storeOp: 'store',
                  clearValue: [...background, 1],
                },
              ],
            });
            pass.end();
          }
          passes['sky:fog'].execute(context);
          let probed;
          if (probe) {
            // Each sample's interpolated uv and stored depth, read by a probe on the same 4x layout as the fog.
            const uv = probePipeline(sky.options.model, 'uvProbe', 4),
              target = texture({
                size: [width, 1],
                format: 'rgba16float',
                sampleCount: 4,
                usage: GPUTextureUsage.RENDER_ATTACHMENT,
              });
            probed = buffer({
              size: width * 4 * 16,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
            });
            const group = d.createBindGroup({
              layout: uv.getBindGroupLayout(0),
              entries: [
                { binding: 8, resource: { buffer: probed } },
                {
                  binding: 10,
                  resource: borrowedDepth.createView({ aspect: 'depth-only' }),
                },
              ],
            });
            const pass = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: target.createView(),
                  loadOp: 'clear',
                  storeOp: 'discard',
                },
              ],
            });
            pass.setPipeline(uv);
            pass.setBindGroup(0, group);
            pass.draw(3);
            pass.end();
          }
          const compute = encoder.beginComputePass();
          compute.setPipeline(readout);
          compute.setBindGroup(0, readoutGroup);
          compute.dispatchWorkgroups(width, samples);
          compute.end();
          if (probed) {
            const both = buffer({
              size: out.size + probed.size,
              usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
            });
            encoder.copyBufferToBuffer(out, 0, both, 0, out.size);
            encoder.copyBufferToBuffer(probed, 0, both, out.size, probed.size);
            const values = await readBack(both, encoder);
            return {
              pixels: values.subarray(0, out.size / 4),
              probe: values.subarray(out.size / 4),
            };
          }
          return { pixels: await readBack(out, encoder) };
        };
        const render = async (samples, options = {}) => {
          // A render the device rejects reads back zero-initialized memory, which must fail here by name, never pass or
          // fail as a pixel difference.
          d.pushErrorScope('validation');
          const values = await renderOnce(samples, options),
            rejected = await d.popErrorScope();
          assert(
            !rejected,
            `${sky.options.model}/${sky.options.hours} render ${JSON.stringify({ samples, ...options })} was rejected: ${rejected?.message}`,
          );
          return values;
        };
        // skyRadiance at each ray, on the GPU, through the model's own shader.
        const skyAt = async (model, rays) => {
          const pipeline = probePipeline(model, 'skyProbe', 1),
            target = texture({
              size: [rays.length, 1],
              format: 'rgba16float',
              usage: GPUTextureUsage.RENDER_ATTACHMENT,
            }),
            input = buffer({
              size: rays.length * 16,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
            }),
            output = buffer({
              size: rays.length * 16,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
            });
          d.queue.writeBuffer(input, 0, new Float32Array(rays.flatMap((r) => [...r, 0])));
          d.pushErrorScope('validation');
          const group = d.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: sky.uniform } },
              // Only the Bruneton shader reads the tables; an auto layout has no binding 1 for Preetham.
              ...(model === 'bruneton' ? [{ binding: 1, resource: sky.tables.view }] : []),
              { binding: 8, resource: { buffer: output } },
              { binding: 9, resource: { buffer: input } },
            ],
          });
          const encoder = d.createCommandEncoder(),
            pass = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: target.createView(),
                  loadOp: 'clear',
                  storeOp: 'discard',
                },
              ],
            });
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, group);
          pass.draw(3);
          pass.end();
          const values = await readBack(output, encoder),
            rejected = await d.popErrorScope();
          assert(!rejected, `${model} sky probe was rejected: ${rejected?.message}`);
          return rays.map((_, i) => Array.from(values.subarray(i * 4, i * 4 + 3)));
        };
        // Every listed sample of a render against the expected values: |gpu - v| <= e per channel. Returns the worst
        // ratio of difference to bound and how many channels fall outside it.
        const compare = (label, pixels, samples, expected) => {
          let worst = 0,
            outside = 0,
            first;
          for (const [index, value] of expected) {
            for (let channel = 0; channel < 3; channel++) {
              const gpu = pixels[index * 4 + channel],
                { v, e } = value[channel],
                difference = Math.abs(gpu - v),
                ratio = difference === 0 ? 0 : difference / e;
              worst = Math.max(worst, ratio);
              if (!(ratio <= 1)) {
                outside++;
                first ??= `${label} sample ${Math.floor(index / samples)}/${index % samples}/${channel}: ${gpu} versus ${v} +- ${e}`;
              }
            }
            assert(pixels[index * 4 + 3] === 1, 'Fog changed opaque alpha');
          }
          return { worst, outside, first };
        };
        const configurations = [
          { model: 'bruneton', hours: 12, camera: level, fog: {} },
          { model: 'bruneton', hours: 0, camera: level, fog: {} },
          { model: 'preetham', hours: 12, camera: level, fog: {} },
          // The height falloff: exponential fog thinning over 30 m scale heights, seen along climbing rays.
          {
            model: 'bruneton',
            hours: 12,
            camera: raised,
            fog: { falloff: 'exp', scaleHeight: 30, base: 0 },
          },
        ];
        const checks = [];
        for (const { model, hours, camera, fog } of configurations) {
          sky.options.model = model;
          sky.options.hours = hours;
          host.camera = camera;
          Object.assign(sky.options.fog, { falloff: 'exp2', scaleHeight: 0, base: 0 }, fog);
          const label = `${model}/${hours}${fog.scaleHeight ? '/height' : ''}`;
          const single = await render(1),
            covered = await render(4, { probe: true }),
            singleDepth = await render(4, { singleDepth: true });
          const frame = sky.values.slice(),
            options = { ...sky.options.fog },
            uniform = reference.fogUniform(options, FOG_RAYLEIGH, sky.zenithSun, frame[21]);
          // The samples: per-sample depth for the 4x render, each pixel's deepest sample for the 1x depth renders.
          const uvAt = (x, s) => [covered.probe[(x * 4 + s) * 4], covered.probe[(x * 4 + s) * 4 + 1]],
            depthAt = (x, s) => covered.probe[(x * 4 + s) * 4 + 2],
            deepest = (x) => Math.max(...[0, 1, 2, 3].map((s) => depthAt(x, s)));
          const places = [];
          for (let x = 0; x < width; x++) {
            for (let s = 0; s < 4; s++) places.push({ x, s, depth: depthAt(x, s), render: 'covered' });
            places.push({ x, s: 0, depth: deepest(x), render: 'single' });
          }
          const hazed = places.filter(
            (place) =>
              place.depth > 0 &&
              (place.geometry = reference.fogGeometry(frame, uniform, uvAt(place.x, place.s), place.depth)),
          );
          const rays = hazed.flatMap((place) => reference.probeRays(place.geometry)),
            radiance = await skyAt(model, rays);
          hazed.forEach((place, i) => (place.sky = reference.probeSky(radiance.slice(i * 5, i * 5 + 5))));
          // The expected pixels of every render for a fog model (the engine's, or a guard's wrong one). A sample the
          // fog discards (nearer than fog.start) keeps the background exactly.
          const expect = (fogModel, mutate) => {
            const byRender = { covered: [], single: [], singleDepth: [] };
            for (const place of places) {
              if (!(place.depth > 0)) continue;
              const geometry = reference.fogGeometry(frame, fogModel, uvAt(place.x, place.s), place.depth, { mutate });
              const value = geometry
                ? reference
                    .fogColour(frame, fogModel, geometry, place.sky)
                    .map((c, channel) => reference.blend16(c, geometry.opacity, background[channel]))
                : background.map((v) => ({ v, e: 0 }));
              if (place.render === 'covered') byRender.covered.push([place.x * 4 + place.s, value]);
              else {
                byRender.single.push([place.x, value]);
                for (let s = 0; s < 4; s++) byRender.singleDepth.push([place.x * 4 + s, value]);
              }
            }
            return byRender;
          };
          const run = (byRender, name) => ({
            covered: compare(`${label} ${name} 4x`, covered.pixels, 4, byRender.covered),
            single: compare(`${label} ${name} 1x`, single.pixels, 1, byRender.single),
            singleDepth: compare(`${label} ${name} 1x depth on 4x`, singleDepth.pixels, 4, byRender.singleDepth),
          });
          const engineExpected = expect(uniform),
            engine = run(engineExpected, 'engine');
          for (const result of Object.values(engine))
            assert(result.outside === 0, `Fog differs from its float64 reference: ${result.first}`);
          // Uncovered samples keep the scene exactly: the shader discards them (no depth, ray above the horizon).
          for (let x = 0; x < width; x++)
            for (let s = 0; s < 4; s++) {
              const rows = [];
              if (depthAt(x, s) === 0) rows.push(covered.pixels.subarray((x * 4 + s) * 4, (x * 4 + s) * 4 + 4));
              if (deepest(x) === 0) {
                rows.push(singleDepth.pixels.subarray((x * 4 + s) * 4, (x * 4 + s) * 4 + 4));
                if (s === 0) rows.push(single.pixels.subarray(x * 4, x * 4 + 4));
              }
              for (const row of rows)
                assert(
                  row[0] === background[0] && row[1] === background[1] && row[2] === background[2] && row[3] === 1,
                  `${label}: incorrect background sample ${x}/${s}: ${Array.from(row)}`,
                );
            }
          // The fixture's far subpixel layer behind fog.start (pixel 7 sample 1) must be hazed measurably.
          const crossing = engineExpected.covered.find(([index]) => index === 7 * 4 + 1)[1];
          assert(
            crossing.some(({ v, e }, channel) => Math.abs(v - background[channel]) > 2 * e),
            'Fog-start fixture did not exercise distinct near/far layers',
          );
          // Guards: each wrong model must put some sample outside its bound, or the bound could not see it.
          const wrong = (change) =>
            reference.fogUniform({ ...options, ...change }, FOG_RAYLEIGH, sky.zenithSun, frame[21]);
          const guards = {
            density: run(expect(wrong({ density: options.density * 1.01 })), 'density +1%'),
            ...(fog.scaleHeight
              ? {
                  meanless: run(expect(uniform, 'meanless'), 'no segment mean'),
                  scaleHeight: run(expect(wrong({ scaleHeight: options.scaleHeight * 1.1 })), 'scale height +10%'),
                  // The aerosol's own light (KB-FILMS-TREELINESTILLS1): over 30 m scale heights D is 0.79, so the
                  // horizon's light for every distance is far outside the bound.
                  airlight: run(expect(wrong({ airlight: 'horizon' })), 'horizon airlight'),
                }
              : {
                  falloff: run(expect(wrong({ falloff: 'exp' })), 'exp for exp2'),
                }),
          };
          for (const [name, result] of Object.entries(guards))
            assert(
              result.covered.outside > 0,
              `${label}: the reference cannot tell a wrong model (${name}) from the engine`,
            );
          checks.push({
            model,
            hours,
            height: !!fog.scaleHeight,
            hazed: hazed.length,
            worstRatio: Math.max(...Object.values(engine).map((r) => r.worst)),
            guardsOutside: Object.fromEntries(Object.entries(guards).map(([name, r]) => [name, r.covered.outside])),
          });
        }
        host.camera = level;
        Object.assign(sky.options.fog, {
          falloff: 'exp2',
          scaleHeight: 0,
          base: 0,
          density: 0,
        });
        const disabled = (await render(4)).pixels;
        assert(
          Array.from(disabled).every((value, index) => value === (index % 4 === 3 ? 1 : background[index % 4])),
          'Zero density still changed the scene',
        );
        const compilation = (await Promise.all(modules.map((module) => module.getCompilationInfo()))).flatMap((info) =>
          info.messages.filter((message) => message.type === 'error').map((message) => message.message),
        );
        assert(compilation.length === 0, JSON.stringify(compilation));
        validationPending = false;
        const validation = await d.popErrorScope();
        assert(!validation, validation?.message);
        assert(uncaptured.length === 0, JSON.stringify(uncaptured));
        return {
          checks,
          disabled: true,
          shaderModules: modules.length,
          ownedResources: resources.length,
        };
      } finally {
        try {
          if (validationPending) await d.popErrorScope();
        } finally {
          sky.dispose();
          for (const resource of resources) resource.destroy();
          d.destroy();
        }
      }
    },
    { singleShaders },
  );
  assert.deepEqual(errors, []);
  await writeFile('test-results/sky-fog.json', JSON.stringify({ hardware: browser.hardware, ...result }, null, 2));
  console.log(JSON.stringify({ hardware: browser.hardware, ...result }, null, 2));
} finally {
  await browser.close();
}
