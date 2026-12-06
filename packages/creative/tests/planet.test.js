import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { Planet, PLANET_MOONLIGHT_COLOR, PLANET_MOONLIGHT_INTENSITY } from '../dist/index.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
function globals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
}
function fixture(t) {
  const state = {
    allocations: 0,
    bitmaps: [],
    resources: [],
    writes: [],
    textureWrites: [],
    draws: [],
    descriptors: [],
    uploads: 0,
    mipPasses: 0,
    asyncPipelines: 0,
    textures: [],
  };
  const resource = (kind, descriptor) => {
    state.allocations++;
    const value = {
      kind,
      descriptor,
      destroyed: 0,
      destroy() {
        this.destroyed++;
      },
      createView() {
        state.allocations++;
        return {};
      },
      getBindGroupLayout() {
        return {};
      },
    };
    state.resources.push(value);
    return value;
  };
  const device = {
    features: new Set(),
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeBuffer(buffer, offset, data) {
        state.writes.push({ buffer, data });
      },
      writeTexture(target, data, layout, size) {
        state.textureWrites.push({ target, data, layout, size });
      },
      copyExternalImageToTexture() {
        state.uploads++;
      },
      submit() {},
    },
    // Mip chains are drawn on their own encoder at upload time.
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        draw() {
          state.mipPasses++;
        },
        end() {},
      }),
      finish: () => ({}),
    }),
    createBuffer: (descriptor) => resource('buffer', descriptor),
    createTexture: (descriptor) => {
      state.textures.push(descriptor);
      return resource('texture', descriptor);
    },
    createSampler: (descriptor) => resource('sampler', descriptor),
    createBindGroupLayout: (descriptor) => resource('layout', descriptor),
    createPipelineLayout: (descriptor) => resource('pipeline-layout', descriptor),
    createBindGroup: (descriptor) => resource('group', descriptor),
    createShaderModule: (descriptor) => ({
      ...resource('shader', descriptor),
      async getCompilationInfo() {
        return { messages: [] };
      },
    }),
    createRenderPipeline: (descriptor) => {
      if (state.failPipeline) throw new Error('Pipeline failed');
      return resource('pipeline', descriptor);
    },
    createRenderPipelineAsync: async (descriptor) => {
      state.asyncPipelines++;
      return device.createRenderPipeline(descriptor);
    },
    pushErrorScope() {},
    async popErrorScope() {
      return state.validationError ?? null;
    },
  };
  const graph = {
    passes: [],
    add(pass) {
      this.passes.push(pass);
      return () => {
        this.passes = this.passes.filter((value) => value !== pass);
      };
    },
    removeOwner() {
      this.passes = [];
    },
  };
  let next = 0;
  const engine = {
    gpu: device,
    backend: 'webgpu',
    disposed: false,
    plugins: new Map(),
    meshes: new Map(),
    frameGraph: graph,
    camera: { matrix: identity(), position: [0, 0, 4] },
    canvas: {},
    hasPlugin(name) {
      return this.plugins.has(name);
    },
    // As core: the scene a registered plugin belongs to (this fake has one scene, itself).
    sceneOf(plugin) {
      return this.plugins.get(plugin.name) === plugin ? this : undefined;
    },
    use(plugin) {
      if (this.disposed) throw new Error('Engine is disposed');
      if (this.plugins.has(plugin.name)) throw new TypeError('Duplicate plugin');
      try {
        plugin.setup(this);
        plugin.registerPasses?.(graph);
        this.plugins.set(plugin.name, plugin);
      } catch (error) {
        graph.removeOwner();
        plugin.dispose?.();
        throw error;
      }
      return this;
    },
    removePlugin(name) {
      const plugin = this.plugins.get(name);
      if (plugin) {
        this.plugins.delete(name);
        graph.removeOwner();
        plugin.dispose();
      }
    },
    createMesh(parent = null) {
      const vector = () => ({
        x: 0,
        y: 0,
        z: 0,
        set(x, y, z) {
          this.x = x;
          this.y = y;
          this.z = z;
          return this;
        },
      });
      const mesh = {
        id: next++,
        parent,
        matrix: identity(),
        rotation: vector(),
        scale: vector(),
        position: vector(),
        setParent(value) {
          this.parent = value;
          return this;
        },
        setRotation(value) {
          this.rotation.set(...value);
          return this;
        },
        setScale(value) {
          this.scale.set(...value);
          return this;
        },
        dispose() {
          engine.meshes.delete(this.id);
        },
      };
      this.meshes.set(mesh.id, mesh);
      return mesh;
    },
    dispose() {
      for (const name of this.plugins.keys()) this.removePlugin(name);
      this.disposed = true;
    },
  };
  globals(t, {
    GPUBufferUsage: { COPY_DST: 8, VERTEX: 32, INDEX: 16, UNIFORM: 64, STORAGE: 128 },
    GPUTextureUsage: { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 },
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2 },
    navigator: { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } },
    location: { href: 'https://planet.test/' },
    fetch: async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }),
    createImageBitmap: async () => {
      const image = {
        width: 16,
        height: 8,
        closed: 0,
        close() {
          this.closed++;
        },
      };
      state.bitmaps.push(image);
      return image;
    },
  });
  const context = () => ({
    backend: 'webgpu',
    device: engine.gpu,
    format: 'bgra8unorm',
    color: {},
    depth: {},
    width: 256,
    height: 256,
    camera: engine.camera,
    delta: 0.016,
    descriptor: { depthStencil: { format: 'depth32float' } },
    encoder: {
      beginRenderPass(descriptor) {
        state.descriptors.push(descriptor);
        return {
          setPipeline() {},
          setBindGroup() {},
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed(...args) {
            state.draws.push(args);
          },
          end() {},
        };
      },
    },
  });
  const frame = () => {
    for (const pass of graph.passes) pass.execute(context());
  };
  return { engine, state, device, frame, graph, context };
}

test('Planet owns two transform nodes, two draws, retained uploads and detachable resources', async (t) => {
  const { engine, state, frame, graph } = fixture(t);
  const planet = await Planet.create(engine, { dayMap: '/day.png', clouds: '/clouds.png', tilt: 23.4 });
  assert.equal(engine.plugins.get('planet'), planet);
  assert.equal(engine.meshes.size, 2);
  const child = [...engine.meshes.values()].find((mesh) => mesh.parent);
  assert.equal(planet.rotation, child.rotation);
  assert.ok(Math.abs(child.parent.rotation.z - (23.4 * Math.PI) / 180) < 1e-6);
  planet.clouds.offsetU = -0.25;
  assert.equal(planet.clouds.offsetU, 0.75);
  assert.throws(() => {
    planet.clouds.offsetU = NaN;
  }, /finite|Invalid|offset/i);
  assert.throws(() => planet.setSunDirection([0, 0, 0]), /nonzero|direction/i);
  planet.setSunDirection([-2, 0, 0]);
  frame();
  assert.equal(state.draws.length, 2);
  const allocations = state.allocations,
    uploads = state.uploads;
  const uniform = state.writes.find((write) => write.data instanceof Float32Array && write.data.length === 56)?.data;
  assert.ok(uniform, 'Expected retained 224-byte planet uniform data');
  for (let i = 0; i < 4; i++) frame();
  assert.equal(state.allocations, allocations, 'Steady frames allocated GPU resources or views');
  assert.equal(state.uploads, uploads, 'Steady frames re-uploaded image assets');
  assert.ok(state.writes.filter((write) => write.data.length === 56).every((write) => write.data === uniform));
  assert.equal(uniform[36], -1);
  assert.equal(uniform[39], 0.75);
  assert.equal(uniform[46], 3, 'Planet factory must preserve the night emission boost');
  assert.equal(new Set(state.descriptors).size, 2, 'Steady frames replaced pass descriptors');
  planet.dispose();
  planet.dispose();
  assert.equal(engine.hasPlugin('planet'), false);
  assert.equal(engine.meshes.size, 0);
  assert.equal(graph.passes.length, 0);
  assert.ok(state.bitmaps.every((image) => image.closed === 1));
  assert.ok(
    state.resources
      .filter((value) => ['buffer', 'texture'].includes(value.kind))
      .every((value) => value.destroyed === 1),
  );
});

test('invalid options and unsupported engines fail without attached state', async (t) => {
  const { engine } = fixture(t);
  for (const options of [
    { radius: 0 },
    { tilt: Infinity },
    { sunDirection: [0, 0, 0] },
    { atmosphere: { color: [-1, 0, 0] } },
  ]) {
    await assert.rejects(Planet.create(engine, { dayMap: '/day.png', ...options }));
    assert.equal(engine.plugins.size, 0);
    assert.equal(engine.meshes.size, 0);
  }
  engine.backend = 'webgl2';
  engine.gpu = null;
  await assert.rejects(Planet.create(engine, { dayMap: '/day.png' }), /WebGPU/);
  assert.equal(engine.plugins.size, 0);
});

test('engine teardown aborts an in-flight fetch and removes loading passes', async (t) => {
  const { engine, state, frame } = fixture(t);
  let started;
  const requested = new Promise((resolve) => {
    started = resolve;
  });
  globals(t, {
    fetch: (url, { signal }) =>
      new Promise((resolve, reject) => {
        started(signal);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  });
  const loading = Planet.create(engine, { dayMap: '/slow.png' });
  const signal = await requested;
  frame();
  assert.equal(state.draws.length, 0, 'Loading planet drew partial resources');
  engine.dispose();
  await assert.rejects(loading);
  assert.equal(signal.aborted, true);
  assert.equal(engine.meshes.size, 0);
  assert.equal(engine.plugins.size, 0);
});

test('maps download concurrently and a failed map aborts siblings before rollback', async (t) => {
  const { engine, state } = fixture(t),
    requests = [];
  let fail;
  globals(t, {
    fetch: (url, { signal }) =>
      new Promise((resolve, reject) => {
        requests.push({ url, signal });
        if (url === '/day.png') fail = () => resolve(new Response(null, { status: 503 }));
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  });
  const loading = Planet.create(engine, { dayMap: '/day.png', nightMap: '/night.png', clouds: '/clouds.png' });
  assert.deepEqual(
    requests.map((request) => request.url),
    ['/day.png', '/night.png', '/clouds.png'],
  );
  fail();
  await assert.rejects(loading, /503/);
  assert.ok(requests.every((request) => request.signal.aborted));
  assert.equal(engine.plugins.size, 0);
  assert.equal(engine.meshes.size, 0);
  assert.ok(state.bitmaps.every((image) => image.closed === 1));
});

test('a sibling image decoded after a failed map is closed before create rejects', async (t) => {
  const { engine } = fixture(t);
  let decoded, started, fail;
  const decoding = new Promise((resolve) => {
    started = resolve;
  });
  const image = {
    width: 16,
    height: 8,
    closed: 0,
    close() {
      this.closed++;
    },
  };
  globals(t, {
    fetch: (url) =>
      url === '/night.png'
        ? new Promise((resolve) => {
            fail = () => resolve(new Response(null, { status: 503 }));
          })
        : Promise.resolve(new Response(new Uint8Array([1]))),
    createImageBitmap: () =>
      new Promise((resolve) => {
        decoded = resolve;
        started();
      }),
  });
  const loading = Planet.create(engine, { dayMap: '/day.png', nightMap: '/night.png' });
  await decoding;
  fail();
  await new Promise((resolve) => setImmediate(resolve));
  decoded(image);
  await assert.rejects(loading, /503/);
  assert.equal(image.closed, 1);
  assert.equal(engine.plugins.size, 0);
  assert.equal(engine.meshes.size, 0);
});

test('concurrent decodes retain the combined image memory budget and close every bitmap', async (t) => {
  const { engine, state } = fixture(t);
  globals(t, {
    createImageBitmap: async () => {
      const image = {
        width: 8192,
        height: 8192,
        closed: 0,
        close() {
          this.closed++;
        },
      };
      state.bitmaps.push(image);
      return image;
    },
  });
  await assert.rejects(Planet.create(engine, { dayMap: '/day.png', nightMap: '/night.png' }), /256 MiB/);
  assert.equal(state.bitmaps.length, 2);
  assert.ok(state.bitmaps.every((image) => image.closed === 1));
  assert.equal(state.uploads, 0);
  assert.equal(engine.plugins.size, 0);
  assert.equal(engine.meshes.size, 0);
});

test('caller cancellation closes an image decoded after teardown', async (t) => {
  const { engine } = fixture(t);
  let decoded, started;
  const decoding = new Promise((resolve) => {
    started = resolve;
  });
  const image = {
    width: 16,
    height: 8,
    closed: 0,
    close() {
      this.closed++;
    },
  };
  globals(t, {
    createImageBitmap: () =>
      new Promise((resolve) => {
        decoded = resolve;
        started();
      }),
  });
  const controller = new AbortController();
  const loading = Planet.create(engine, { dayMap: '/day.png', signal: controller.signal });
  await decoding;
  controller.abort();
  decoded(image);
  await assert.rejects(loading);
  assert.equal(image.closed, 1);
  assert.equal(engine.plugins.size, 0);
  assert.equal(engine.meshes.size, 0);
});

test('texture and pipeline failures roll back decoded and allocated resources', async (t) => {
  const { engine, state } = fixture(t);
  globals(t, {
    fetch: async (url) => new Response(new Uint8Array([1]), { status: String(url).includes('night') ? 503 : 200 }),
  });
  await assert.rejects(Planet.create(engine, { dayMap: '/day.png', nightMap: '/night.png' }), /503/);
  assert.equal(engine.plugins.size, 0);
  assert.equal(engine.meshes.size, 0);
  assert.ok(state.bitmaps.every((image) => image.closed === 1));
  globals(t, { fetch: async () => new Response(new Uint8Array([1])) });
  state.failPipeline = true;
  await assert.rejects(Planet.create(engine, { dayMap: '/day.png' }), /Pipeline failed/);
  assert.equal(engine.plugins.size, 0);
  assert.equal(engine.meshes.size, 0);
  assert.ok(state.bitmaps.every((image) => image.closed === 1));
  assert.ok(
    state.resources
      .filter((value) => ['buffer', 'texture'].includes(value.kind))
      .every((value) => value.destroyed === 1),
  );
});

test('restoration reuses decoded images and transform refs, then full disposal closes images', async (t) => {
  const { engine, state, frame, device } = fixture(t);
  const planet = await Planet.create(engine, { dayMap: '/day.png', clouds: '/cloud.png' });
  const rotation = planet.rotation,
    nodes = [...engine.meshes.values()];
  const images = [...state.bitmaps],
    uploads = state.uploads;
  engine.gpu = { ...device };
  planet.onDeviceRestored(engine);
  frame();
  assert.equal(planet.rotation, rotation);
  assert.deepEqual([...engine.meshes.values()], nodes);
  assert.equal(state.bitmaps.length, images.length);
  assert.ok(images.every((image) => image.closed === 0));
  assert.ok(state.uploads > uploads);
  engine.dispose();
  assert.ok(images.every((image) => image.closed === 1));
});

test('GPU validation failure rolls back the candidate pass before create resolves', async (t) => {
  const { engine, state } = fixture(t);
  state.validationError = { message: 'mock invalid pipeline' };
  await assert.rejects(Planet.create(engine, { dayMap: '/day.png' }), /mock invalid pipeline/);
  assert.equal(engine.plugins.size, 0);
  assert.equal(engine.meshes.size, 0);
  assert.ok(state.bitmaps.every((image) => image.closed === 1));
  assert.ok(
    state.resources
      .filter((value) => ['buffer', 'texture'].includes(value.kind))
      .every((value) => value.destroyed === 1),
  );
});

test('device replacement during asynchronous GPU validation retires only the old candidate', async (t) => {
  const { engine, state, device, frame } = fixture(t);
  let release, started;
  const validating = new Promise((resolve) => {
    started = resolve;
  });
  device.popErrorScope = () =>
    new Promise((resolve) => {
      release = resolve;
      started();
    });
  const loading = Planet.create(engine, { dayMap: '/day.png' });
  await validating;
  const old = state.resources.filter((value) => ['buffer', 'texture'].includes(value.kind));
  engine.gpu = {
    ...device,
    async popErrorScope() {
      return null;
    },
  };
  engine.plugins.get('planet').onDeviceRestored(engine);
  release(null);
  const planet = await loading;
  frame();
  assert.ok(old.every((value) => value.destroyed === 1));
  assert.ok(state.bitmaps.every((image) => image.closed === 0));
  assert.equal(state.draws.length, 2);
  planet.dispose();
  assert.ok(
    state.resources
      .filter((value) => ['buffer', 'texture'].includes(value.kind))
      .every((value) => value.destroyed === 1),
  );
});

test('Planet remains optional in core and particle consumer bundles', async () => {
  for (const kind of ['core', 'particle']) {
    const result = await build({
      root,
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: {
        write: false,
        minify: true,
        target: 'es2022',
        lib: { entry: resolve(root, `tests/fixtures/${kind}-consumer.js`), formats: ['es'] },
        rollupOptions: { external: kind === 'particle' ? ['@margoengine/core', '@margoengine/core/extension'] : [] },
      },
    });
    const chunks = (Array.isArray(result) ? result[0] : result).output.filter((item) => item.type === 'chunk');
    const code = chunks.map((chunk) => chunk.code).join('\n');
    assert.ok(
      !code.includes('cloudOffset') && !code.includes('Planet requires WebGPU'),
      `Planet code leaked into ${kind} bundle`,
    );
    if (kind === 'core')
      assert.ok(gzipSync(code).length < 25 * 1024, 'Existing core bundle exceeds its 25 KiB gzip budget');
  }
});

test('Planet builds only initial pipelines, retains exact geometry and caches target variants', async (t) => {
  const { engine, state, device, graph, context } = fixture(t),
    sin = Math.sin,
    cos = Math.cos;
  let sins = 0,
    cosines = 0;
  Math.sin = (value) => {
    sins++;
    return sin(value);
  };
  Math.cos = (value) => {
    cosines++;
    return cos(value);
  };
  let planet;
  try {
    planet = await Planet.create(engine, { dayMap: '/day.png' });
  } finally {
    Math.sin = sin;
    Math.cos = cos;
  }
  // Planet's own surface and shell pipelines; the mip filter's (entry point 'fragment') is counted apart.
  const all = () => state.resources.filter((value) => value.kind === 'pipeline'),
    pipelines = () => all().filter((value) => value.descriptor.fragment.entryPoint === 'fs_main');
  assert.equal(pipelines().length, 2);
  assert.equal(all().length, 3, 'One mip filter pipeline for the day map format');
  // Regression: the two were compiled synchronously, one after the other, stalling attach by ~0.4 s on a cold load.
  assert.equal(state.asyncPipelines, 2, 'The initial surface and shell pipelines must compile with the async API');
  assert.equal(sins, 8450);
  assert.equal(cosines, 8450);
  const upload = state.writes.find((value) => value.buffer.descriptor.usage & GPUBufferUsage.VERTEX).data,
    expected = new Float32Array(upload.length);
  for (let ring = 0; ring <= 64; ring++)
    for (let segment = 0; segment <= 128; segment++) {
      const latitude = (ring * Math.PI) / 64,
        longitude = (segment * Math.PI * 2) / 128,
        i = (ring * 129 + segment) * 3;
      expected[i] = sin(latitude) * cos(longitude);
      expected[i + 1] = cos(latitude);
      expected[i + 2] = sin(latitude) * sin(longitude);
    }
  assert.deepEqual(Buffer.from(upload.buffer), Buffer.from(expected.buffer));
  const run = (format = 'bgra8unorm', count = 4, depth = 'depth32float') => {
    const c = context();
    c.format = format;
    c.descriptor = { multisample: { count }, depthStencil: { format: depth } };
    for (const pass of graph.passes) pass.execute(c);
  };
  run();
  assert.equal(pipelines().length, 2);
  run('rgba16float');
  assert.equal(pipelines().length, 4);
  run('rgba16float', 1);
  assert.equal(pipelines().length, 6);
  run('rgba16float', 1, 'depth24plus');
  assert.equal(pipelines().length, 8);
  const allocated = state.allocations;
  for (let i = 0; i < 120; i++) {
    run();
    run('rgba16float');
    run('rgba16float', 1);
    run('rgba16float', 1, 'depth24plus');
  }
  assert.equal(state.allocations, allocated);
  state.failPipeline = true;
  assert.throws(() => run('rgba16float', 4, 'depth24plus'), /Pipeline failed/);
  state.failPipeline = false;
  run('rgba16float', 4, 'depth24plus');
  assert.equal(pipelines().length, 10);
  assert.throws(() => run('r32float'), /Unsupported planet target/);
  assert.throws(() => run('bgra8unorm', 2), /Unsupported planet target/);
  // PostStack's HDR capture at WebGPU's compatibility level (bug sweep L3): drawn into as linear HDR, not refused.
  run('rg11b10ufloat', 1);
  const old = state.resources.filter((value) => ['buffer', 'texture'].includes(value.kind));
  engine.gpu = { ...device };
  planet.onDeviceRestored(engine);
  assert.ok(old.every((value) => value.destroyed === 1));
  planet.dispose();
});

test('night-side clouds and ground get moonlight: a full moon opposite the sun by default', async (t) => {
  // Regression: the cloud shell was lit by max(N.L, 0) + 0.025 alone, so the night hemisphere's clouds vanished.
  const { engine, state, frame } = fixture(t);
  const planet = await Planet.create(engine, { dayMap: '/day.png', clouds: '/clouds.png', sunDirection: [0, 0, 2] });
  frame();
  const uniform = state.writes.find((write) => write.data.length === 56).data;
  assert.deepEqual([...uniform.slice(48, 51)], [-0, -0, -1], 'Default moon must sit opposite the sun');
  assert.ok(Math.abs(uniform[51] - PLANET_MOONLIGHT_INTENSITY) < 1e-7 && PLANET_MOONLIGHT_INTENSITY > 0);
  assert.deepEqual([...uniform.slice(52, 55)], [...new Float32Array(PLANET_MOONLIGHT_COLOR)]);
  planet.setSunDirection([1, 0, 0]);
  frame();
  assert.deepEqual([...uniform.slice(48, 51)], [-1, -0, -0], 'Following moon must track the sun');
  planet.setMoonlight({ direction: [0, 3, 0], intensity: 0.2, color: [1, 0.5, 0.25] });
  planet.setSunDirection([0, 0, 1]);
  frame();
  assert.deepEqual([...uniform.slice(48, 55)], [0, 1, 0, ...new Float32Array([0.2]), 1, 0.5, 0.25]);
  for (const bad of [{ direction: [0, 0, 0] }, { intensity: -1 }, { intensity: NaN }, { color: [-1, 0, 0] }, null])
    assert.throws(() => planet.setMoonlight(bad), /moon|Expected/i);
  assert.equal(uniform[49], 1, 'A rejected update must change nothing');
  planet.setMoonlight({ direction: null });
  frame();
  assert.deepEqual([...uniform.slice(48, 51)], [-0, -0, -1]);
  planet.setMoonlight({ intensity: 0 });
  frame();
  assert.equal(uniform[51], 0);
  planet.dispose();
});

test('planet maps upload with full mip chains and an anisotropic trilinear sampler', async (t) => {
  // Regression: one mip level made the whole-globe view alias and shimmer as it turned.
  const { engine, state } = fixture(t);
  const planet = await Planet.create(engine, { dayMap: '/day.png', clouds: '/clouds.png' });
  const mapped = state.textures.filter((texture) => texture.size[0] === 16);
  assert.equal(mapped.length, 2);
  for (const texture of mapped) assert.equal(texture.mipLevelCount, 5, '16x8 maps need 5 levels');
  assert.equal(state.mipPasses, 2 * 4, 'Each uploaded map draws its 4 lower levels');
  const sampler = state.resources.find((value) => value.kind === 'sampler').descriptor;
  assert.equal(sampler.mipmapFilter, 'linear');
  assert.ok(sampler.maxAnisotropy > 1);
  planet.dispose();
});

test('planet shaders light night clouds by the moon and sample maps seam-free', async () => {
  const { readFile } = await import('node:fs/promises');
  const shell = await readFile(new URL('../src/shaders/planet_atmosphere.wgsl', import.meta.url), 'utf8'),
    surface = await readFile(new URL('../src/shaders/planet_surface.wgsl', import.meta.url), 'utf8');
  assert.match(shell, /cloudColor = vec3f\(max\(light, 0\.0\)\) \+ moonlight/);
  for (const code of [shell, surface]) {
    assert.ok(!/textureSample\(/.test(code), 'Implicit-derivative sampling seams at the date line');
    assert.match(code, /seam = fwidth\(wrapped\) < fwidth\(u\)/);
  }
  assert.match(surface, /\* \(1\.0 - sunCloud\)/, 'Clouds must shadow the sunlit ground');
});

test('Planet uploads decoded RGBA maps without a browser image decoder', async (t) => {
  const { engine, state } = fixture(t);
  globalThis.createImageBitmap = undefined;
  // An opaque 2×1 RGBA8 PNG, red in the first texel and blue in the second.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQv8BD/kD/YURmXYAAAAASUVORK5CYII=',
    'base64',
  );
  const planet = await Planet.attach(engine, {
    dayMap: 'https://planet.test/day.png',
    clouds: 'https://planet.test/clouds.png',
    fetch: async () => new Response(png, { headers: { 'content-type': 'image/png' } }),
  });
  const maps = state.textureWrites.filter(({ size }) => size[0] === 2);
  assert.equal(maps.length, 2);
  assert.equal(state.uploads, 0);
  assert.equal(state.mipPasses, 2);
  for (const { data, layout, size } of maps) {
    assert.deepEqual([...data], [255, 0, 0, 255, 0, 0, 255, 255]);
    assert.deepEqual(layout, { bytesPerRow: 8 });
    assert.deepEqual(size, [2, 1]);
  }
  assert.deepEqual(
    maps.map(({ target }) => target.texture.descriptor.format),
    ['rgba8unorm-srgb', 'rgba8unorm'],
  );
  planet.dispose();
});
