// VoxelRenderer and BlockTextures against a recording WebGPU device: what lands in the GPU buffers (quad pages, page
// table, chunk origins, indirect arguments, material table, texture mips) and what the passes draw. Meshes come from
// the real worker mesher on worker_threads. The real-GPU pixel checks are tests/render-browser-check.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera, FrameGraph } from '@margoengine/core/extension';
import { BlockTypes, VoxelChunk, VoxelWorld, blockState, chunkKey } from '../dist/index.js';
import { blockMaterials, decodeQuad, meshChunk, meshInput, quadCenters, sortQuads } from '../dist/mesher.js';
import { voxelBevel } from '../dist/bevel.js';
import { voxelLightmap } from '../dist/lightmap.js';
import { BlockTextures, VoxelRenderer } from '../dist/render.js';
import { wgslConstLetReads } from '../../../scripts/support/wgsl-guard.js';
import { NodeWebWorker } from './worker-support.js';

globalThis.Worker = NodeWebWorker;
Object.assign(globalThis, {
  GPUBufferUsage: {
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
  },
  GPUTextureUsage: { COPY_DST: 2, TEXTURE_BINDING: 4 },
});

// Records every call: buffers keep their bytes (writeBuffer and copies apply at once), encoders keep their commands.
const recorder = (commands) =>
  new Proxy(
    {},
    { get: (_, name) => (name === 'finish' ? () => ({ commands }) : (...args) => void commands.push([name, ...args])) },
  );
function fakeDevice() {
  const device = {
    limits: { maxStorageBufferBindingSize: 128 << 20, maxTextureArrayLayers: 2048 },
    buffers: [],
    textures: [],
    textureWrites: [],
    bundles: [],
    groups: [],
    modules: [],
    createBuffer({ size, usage }) {
      const data = new ArrayBuffer(size),
        b = {
          size,
          usage,
          data,
          destroyed: false,
          getMappedRange: () => data,
          unmap() {},
          destroy: () => (b.destroyed = true),
        };
      device.buffers.push(b);
      return b;
    },
    createTexture(descriptor) {
      const t = {
        ...descriptor,
        destroyed: false,
        createView: (d) => ({ texture: t, ...d }),
        destroy: () => (t.destroyed = true),
      };
      device.textures.push(t);
      return t;
    },
    createSampler: (d) => ({ ...d }),
    createShaderModule: (d) => (device.modules.push(d), d),
    createRenderPipeline: (d) => ({ ...d, getBindGroupLayout: () => ({}) }),
    createRenderPipelineAsync: async (d) => ({ ...d, getBindGroupLayout: () => ({}) }),
    createBindGroup: (d) => (device.groups.push(d), d),
    createRenderBundleEncoder: (d) => {
      const commands = [];
      device.bundles.push({ descriptor: d, commands });
      return recorder(commands);
    },
    createCommandEncoder: () => ({
      copyBufferToBuffer: (from, at, to, offset, size) =>
        new Uint8Array(to.data, offset, size).set(new Uint8Array(from.data, at, size)),
      finish: () => ({}),
    }),
    queue: {
      writeBuffer(b, offset, data, start = 0, length = data.length - start) {
        assert.ok(!b.destroyed, 'write to a destroyed buffer');
        const n = data.BYTES_PER_ELEMENT;
        new Uint8Array(b.data, offset, length * n).set(
          new Uint8Array(data.buffer, data.byteOffset + start * n, length * n),
        );
      },
      writeTexture: (target, data, layout, size) =>
        device.textureWrites.push({ ...target, data: data.slice(), layout, size }),
      submit() {},
    },
  };
  return device;
}

// A minimal engine (plugin graph, lighting, stats) and a pass context that records its render passes.
function setup(options = {}, { textures = new BlockTextures(), blocks = defaultBlocks(), limits } = {}) {
  const device = fakeDevice();
  Object.assign(device.limits, limits);
  const graph = new FrameGraph(),
    plugins = new Map(),
    errors = [],
    engine = {
      gpu: device,
      frameGraph: graph,
      lighting: { direction: new Float32Array([3, 5, 4, 3]), radiance: new Float32Array([1, 1, 1, 0.15]) },
      stats: { drawCalls: 0, visible: 0 },
      onError: (error) => errors.push(error),
      use(plugin) {
        graph.withOwner(plugin.name, () => {
          plugin.setup(engine);
          plugin.registerPasses(graph);
        });
        plugins.set(plugin.name, plugin);
        return engine;
      },
      // One scene: the engine stands for it. A plugin leaves through the scene it joined.
      sceneOf: (plugin) => (plugins.get(plugin.name) === plugin ? engine : undefined),
      removePlugin(name) {
        const plugin = plugins.get(name);
        if (!plugin) return;
        graph.removeOwner(name);
        plugins.delete(name);
        plugin.dispose();
      },
    },
    world = new VoxelWorld({ blocks: blocks.types }),
    camera = new Camera({ position: [16, 16, -40], target: [16, 16, 0], near: 0.1, far: 200 }),
    passes = [],
    context = {
      backend: 'webgpu',
      device,
      encoder: {
        beginRenderPass: (descriptor) => {
          const commands = [];
          passes.push({ descriptor, commands });
          return recorder(commands);
        },
      },
      color: {},
      depth: {},
      format: 'bgra8unorm',
      descriptor: { multisample: { count: 4 }, depthStencil: { format: 'depth32float-stencil8' } },
      camera,
      width: 320,
      height: 240,
      delta: 0,
      draw() {},
    };
  const renderer = VoxelRenderer.attach(engine, { world, textures, workers: 2, ...options });
  const frame = () => {
    camera.update(context.width / context.height, true);
    passes.length = 0;
    graph.execute(context);
    assert.deepEqual(errors, []);
  };
  return { device, engine, world, renderer, camera, context, passes, frame, ...blocks };
}
function defaultBlocks() {
  const types = new BlockTypes();
  return {
    types,
    STONE: types.define('stone', { textures: 1 }),
    GLASS: types.define('glass', { layer: 'translucent', textures: 2 }),
    LEAVES: types.define('leaves', { layer: 'cutout', textures: 3 }),
  };
}

// Runs frames until `done()` (meshes arrive from the workers between them).
async function settle(frame, done, label = 'renderer') {
  const end = Date.now() + 20000;
  for (;;) {
    frame();
    if (done()) return;
    if (Date.now() > end) throw new Error(`${label} did not settle`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
// The buffers the renderer binds now: from its newest beauty bind group (the 288-byte frame uniform at binding 0; not
// a lighting group 1 or a shadow group), and the newest live indirect buffer.
function bound(device) {
  const entries = device.groups.findLast(
      (g) => g.entries.length >= 7 && g.entries[0]?.resource.buffer?.size === 288,
    ).entries,
    buffer = (i) => entries[i].resource.buffer;
  return {
    frame: new Float32Array(buffer(0).data),
    pool: buffer(1),
    pageTable: new Uint32Array(buffer(2).data),
    origins: new Float32Array(buffer(3).data),
    materials: buffer(4),
    args: new Uint32Array(device.buffers.findLast((b) => b.usage & 256 && !b.destroyed).data),
  };
}
// Per chunk key with opaque quads: its slot and the opaque and cutout arguments, as the GPU reads them.
function residents(device) {
  if (!device.groups.length) return new Map(); // pipelines still compiling
  const { origins, args, pageTable } = bound(device),
    out = new Map();
  for (let slot = 0; slot * 10 < args.length; slot++) {
    if (!args[slot * 10] && !args[slot * 10 + 5]) continue;
    const key = chunkKey(origins[slot * 4] / 32, origins[slot * 4 + 1] / 32, origins[slot * 4 + 2] / 32),
      start = args[slot * 10 + 3] / 256;
    out.set(key, { slot, start, quads: args[slot * 10] / 6, opaque: [...args.subarray(slot * 10, slot * 10 + 5)] });
    if (args[slot * 10]) assert.equal(pageTable[start], slot, `${key} page table`);
  }
  return out;
}
// A chunk of `n` stone cubes on even cells (no two touch, so each shows six unmerged faces: 6n quads).
function cubes(state, n) {
  const chunk = new VoxelChunk();
  for (let i = 0; i < n; i++) chunk.set((i % 16) * 2, ((i >> 4) % 16) * 2, (i >> 8) * 2, state);
  return chunk;
}
const replace = (world, cx, cy, cz, chunk) => {
  world.removeChunk(cx, cy, cz);
  world.addChunk(cx, cy, cz, chunk);
};

// KB-FF-CONSTLET1: Firefox 161 fails a pipeline whose module declares an override (voxel's MODE and EDGE) when a
// `let` holds a constant composite read by component. direct_light wrote `let dielectricF0=vec3f(0.04)` and the shared
// BRDF reads `dielectricF0.r`, so every voxel beauty pipeline failed there (shadows light-function, vsm, virtual-custom).
test('no voxel shader holds a constant composite in a let read by component (Firefox fails the pipeline)', async () => {
  for (const options of [{}, { bevel: voxelBevel(0.15) }]) {
    const { world, renderer, frame, device, STONE, GLASS, LEAVES } = setup(options);
    try {
      world.setBlocks([1, 1, 1, STONE, 3, 1, 1, GLASS, 5, 1, 1, LEAVES]);
      await settle(frame, () => device.bundles.length > 0, 'voxel pipelines');
      const codes = [...new Set(device.modules.map((m) => m.code))];
      assert.ok(
        codes.some((c) => c.includes('fn direct_light')),
        'the beauty shader was created',
      );
      for (const code of codes) assert.deepEqual(wgslConstLetReads(code), [], code.slice(0, 80));
    } finally {
      renderer.dispose();
    }
  }
});

test('pages: first fit, freed holes reused, in-place remesh, data and page table as meshed', async () => {
  const { world, renderer, frame, device, STONE } = setup();
  try {
    const place = async (cx, n) => {
      replace(world, cx, 0, 0, cubes(STONE, n));
      await settle(frame, () => residents(device).get(chunkKey(cx, 0, 0))?.quads === n * 6, `chunk ${cx}`);
    };
    const start = (cx) => residents(device).get(chunkKey(cx, 0, 0)).start;
    // Chunks two apart: no shared shells, so adding one never remeshes another.
    await place(0, 10); // 60 quads: 1 page
    await place(2, 20); // 120 quads: 2 pages
    await place(4, 10);
    assert.deepEqual([start(0), start(2), start(4)], [0, 1, 3]);
    world.removeChunk(2, 0, 0);
    await settle(frame, () => !residents(device).has('2,0,0'));
    await place(6, 5); // the first hole that fits: page 1
    await place(8, 20); // 2 pages: the hole left at page 2 is too short
    assert.deepEqual([start(6), start(8)], [1, 4]);
    await place(0, 3); // still one page: stays in place
    assert.equal(start(0), 0);
    await place(4, 20); // grows to 2 pages: its old page 3 merges with the hole at 2
    assert.equal(start(4), 2);
    await place(8, 5); // shrinks in place, freeing page 5
    await place(10, 5);
    assert.deepEqual([start(8), start(10)], [4, 5]);
    // The pool holds exactly the meshes, and the stats count them.
    const { pool } = bound(device),
      resident = residents(device);
    let quads = 0;
    for (const [key, r] of resident) {
      const mesh = meshChunk(meshInput(world, key));
      assert.deepEqual([...new Uint32Array(pool.data, r.start * 768, mesh.opaque.length)], [...mesh.opaque], key);
      quads += r.quads;
    }
    const pages = [...resident.values()].reduce((sum, r) => sum + Math.ceil(r.quads / 64), 0);
    assert.deepEqual(
      { chunks: renderer.stats.chunks, quads: renderer.stats.quads, bytes: renderer.stats.bytes },
      { chunks: 5, quads, bytes: pages * 768 },
    );
  } finally {
    renderer.dispose();
  }
});

for (const [name, options, limits] of [
  ['maxQuadBytes', { maxQuadBytes: 8000 * 768 }, {}],
  // No maxQuadBytes: the pool may grow to the device's storage binding (here 8,000 pages and a byte; maxBufferSize larger).
  [
    'the default, the device binding limit',
    {},
    { maxStorageBufferBindingSize: 8000 * 768 + 1, maxBufferSize: 1 << 30 },
  ],
])
  test(`pool grows to ${name} keeping its pages, then a mesh that does not fit waits for freed pages, poolFull says so`, async () => {
    const pages = 8000,
      { world, renderer, frame, device, STONE } = setup(options, { limits });
    try {
      const checkerboard = () => {
        const chunk = new VoxelChunk();
        for (let i = 0; i < 32768; i++)
          if (((i & 31) + ((i >> 5) & 31) + (i >> 10)) % 2 === 0) chunk.set(i & 31, i >> 10, (i >> 5) & 31, STONE);
        return chunk;
      };
      for (let i = 0; i < 5; i++) world.addChunk(i * 2, 0, 0, checkerboard()); // 98,304 quads (1,536 pages) each
      await settle(frame, () => renderer.stats.chunks === 5);
      const { pool } = bound(device),
        pools = device.buffers.filter((b) => b.size % 768 === 0 && b.usage & 128 && b.size >= 5461 * 768);
      assert.equal(pool.size, pages * 768, 'grown to the limit');
      assert.deepEqual(
        pools.map((b) => [b.size, b.destroyed]),
        [
          [5461 * 768, true],
          [pages * 768, false],
        ],
      );
      for (const [key, r] of residents(device)) {
        const mesh = meshChunk(meshInput(world, key));
        assert.deepEqual(
          new Uint32Array(pool.data, r.start * 768, mesh.opaque.length),
          mesh.opaque,
          `${key} after the copy`,
        );
      }
      world.addChunk(20, 0, 0, checkerboard()); // 7,680 of 8,000 pages are used
      for (let i = 0; i < 50; i++) {
        frame();
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      assert.equal(renderer.stats.chunks, 5, 'the sixth mesh waits');
      assert.equal(renderer.stats.poolFull, true, 'and the stats say why');
      assert.ok(renderer.stats.pending > 0);
      world.removeChunk(2, 0, 0);
      await settle(frame, () => residents(device).has('20,0,0'));
      assert.equal(renderer.stats.chunks, 5);
      assert.equal(renderer.stats.poolFull, false);
    } finally {
      renderer.dispose();
    }
  });

test('frustum cull per chunk sets instance counts; the bundle draws each chunk layer and re-records only on residency changes', async () => {
  const { world, renderer, frame, device, camera, passes, engine, STONE, LEAVES, GLASS } = setup();
  try {
    // The camera at (16, 16, -40) looks along +z (60 degrees, far 200).
    const keys = { front: [0, 0, 0], behind: [0, 0, -4], side: [10, 0, 0], far: [0, 0, 8], cutout: [0, 0, 2] };
    for (const [name, [cx, cy, cz]] of Object.entries(keys))
      world.addChunk(cx, cy, cz, cubes(name === 'cutout' ? LEAVES : STONE, 3));
    world.setBlock(5, 5, 5, GLASS);
    await settle(frame, () => renderer.stats.chunks === 5);
    const r = residents(device),
      visible = (name) => {
        const [cx, cy, cz] = keys[name],
          { slot } = r.get(chunkKey(cx, cy, cz)),
          { args } = bound(device);
        return [args[slot * 10 + 1], args[slot * 10 + 6]];
      };
    assert.deepEqual(visible('front'), [1, 0]);
    assert.deepEqual(visible('cutout'), [0, 1]);
    for (const name of ['behind', 'side', 'far']) assert.deepEqual(visible(name), [0, 0], name);
    const front = r.get('0,0,0');
    assert.deepEqual(front.opaque.slice(0, 1).concat(front.opaque.slice(2)), [
      front.quads * 6,
      0,
      front.start * 256,
      0,
    ]);
    // The newest bundle: opaque pipeline, its indirect draws, cutout pipeline, its draws (translucent is drawn directly).
    const bundle = device.bundles.at(-1),
      draws = bundle.commands.filter(([name]) => name === 'drawIndexedIndirect').map(([, , offset]) => offset);
    assert.deepEqual(bundle.descriptor, {
      colorFormats: ['bgra8unorm'],
      depthStencilFormat: 'depth32float-stencil8',
      sampleCount: 4,
      stencilReadOnly: true,
    });
    const expected = [...r].map(([key, { slot }]) => slot * 40 + (key === '0,0,2' ? 20 : 0));
    assert.deepEqual(
      draws.sort((a, b) => a - b),
      expected.sort((a, b) => a - b),
    );
    assert.equal(renderer.stats.visible, 2);
    assert.equal(renderer.stats.draws, 3, 'front opaque, cutout, front glass');
    frame();
    const [opaque, translucent] = passes;
    assert.deepEqual(
      opaque.commands.map(([name]) => name),
      ['executeBundles', 'end'],
    );
    assert.deepEqual(translucent.commands.filter(([name]) => name === 'drawIndexed').length, 1);
    assert.ok(engine.stats.drawCalls >= 3);
    // Turning the camera changes only the arguments.
    const bundles = device.bundles.length;
    camera.target = [16, 16, -80];
    frame();
    frame();
    assert.equal(device.bundles.length, bundles, 'no re-record on cull changes');
    assert.deepEqual(visible('behind'), [1, 0]);
    assert.deepEqual(visible('front'), [0, 0]);
    world.addChunk(0, 0, -6, cubes(STONE, 2));
    await settle(frame, () => renderer.stats.chunks === 6);
    assert.equal(device.bundles.length, bundles + 1, 'one re-record for the new chunk');
  } finally {
    renderer.dispose();
  }
});

// KB-FF-BUNDLEFLAGS1: Firefox 161 ignores a render bundle encoder's stencilReadOnly, so a pass that holds a stencil
// aspect read-only rejects the bundle and with it every frame (the voxel sandbox on depth32float-stencil8 never loaded).
test("the pass that runs the bundle holds no stencil aspect read-only (Firefox refuses the bundle's frame)", async () => {
  for (const format of ['depth32float-stencil8', 'depth32float']) {
    const { world, renderer, frame, passes, context, STONE } = setup();
    context.descriptor.depthStencil.format = format;
    try {
      world.addChunk(0, 0, 0, cubes(STONE, 3));
      await settle(frame, () => renderer.stats.chunks === 1);
      frame();
      const pass = passes.find((p) => p.commands.some(([name]) => name === 'executeBundles'));
      assert.deepEqual(
        pass.descriptor.depthStencilAttachment,
        {
          view: context.depth,
          depthLoadOp: 'load',
          depthStoreOp: 'store',
          ...(format.includes('stencil') ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
        },
        format,
      );
    } finally {
      renderer.dispose();
    }
  }
});

// Regression: chunks were drawn in the order the workers' meshes arrived, so the equal-depth samples where two chunks'
// quads overlap (the crack fix) went to whichever came last and one world drew different pixels run to run (the GPU
// check's greedy vs naive and device restore comparisons failed at random).
test('chunks draw in position order, whatever order their meshes arrive in', async () => {
  const keys = [
      [1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
      [0, 0, 0],
      [-1, 0, 1],
    ],
    drawn = async (order) => {
      const { world, renderer, frame, device, STONE, LEAVES } = setup();
      try {
        // One chunk at a time, each meshed and uploaded before the next is added: the arrival order is `order`.
        for (const [i, [cx, cy, cz]] of order.entries()) {
          world.addChunk(cx, cy, cz, cubes(cz === 1 ? LEAVES : STONE, 3));
          await settle(frame, () => renderer.stats.chunks === i + 1);
        }
        frame();
        const { origins } = bound(device),
          key = (offset) => {
            const slot = Math.floor(offset / 40);
            return chunkKey(origins[slot * 4] / 32, origins[slot * 4 + 1] / 32, origins[slot * 4 + 2] / 32);
          };
        return device.bundles
          .at(-1)
          .commands.filter(([name]) => name === 'drawIndexedIndirect')
          .map(([, , offset]) => key(offset));
      } finally {
        renderer.dispose();
      }
    };
  const forward = await drawn(keys),
    backward = await drawn([...keys].reverse());
  // Opaque chunks, then cutout ones, each by y, z, x.
  assert.deepEqual(forward, ['0,0,0', '1,0,0', '0,1,0', '-1,0,1', '0,0,1']);
  assert.deepEqual(backward, forward);
});

test('translucent chunks draw back to front by grid distance; a chunk re-sorts when the eye cell changes against it', async () => {
  const { world, renderer, frame, device, camera, passes, GLASS } = setup();
  try {
    for (const [cx, cz] of [
      [0, 0],
      [0, 3],
      [1, 1],
      [-1, 2],
    ])
      world.setBlocks([cx * 32 + 3, 3, cz * 32 + 3, GLASS, cx * 32 + 9, 3, cz * 32 + 3, GLASS]);
    await settle(frame, () => renderer.stats.chunks === 4);
    frame();
    const order = () => {
      const { pageTable, origins } = bound(device),
        pass = passes.find((p) => p.commands.some(([name]) => name === 'drawIndexed'));
      return pass.commands
        .filter(([name]) => name === 'drawIndexed')
        .map(([, , , , base]) => {
          const slot = pageTable[base / 256];
          return chunkKey(origins[slot * 4] / 32, origins[slot * 4 + 1] / 32, origins[slot * 4 + 2] / 32);
        });
    };
    // Chunks by descending grid distance from the eye's chunk (along any ray it rises), then centre distance.
    const eye = camera.position,
      grid = (key) => key.split(',').reduce((sum, c, axis) => sum + Math.abs(+c - Math.floor(eye[axis] / 32)), 0),
      d = (key) => {
        const [cx, cy, cz] = key.split(',').map(Number);
        return Math.hypot(cx * 32 + 16 - eye[0], cy * 32 + 16 - eye[1], cz * 32 + 16 - eye[2]);
      };
    const drawn = order();
    assert.equal(drawn.length, 4);
    assert.deepEqual(
      drawn,
      [...drawn].sort((a, b) => grid(b) - grid(a) || d(b) - d(a)),
      'farthest first',
    );
    // Quads inside chunk 0,0,0 as the mesher sorted them for the old eye, then re-sorted on the CPU for the new one.
    const words = () => {
      const { pool, pageTable, origins } = bound(device),
        pass = passes.find((p) => p.commands.some(([name]) => name === 'drawIndexed')),
        call = pass.commands.find(([name, , , , base]) => {
          if (name !== 'drawIndexed') return false;
          const slot = pageTable[base / 256];
          return origins[slot * 4] === 0 && origins[slot * 4 + 2] === 0;
        });
      return [...new Uint32Array(pool.data, (call[4] / 256) * 768, call[1] / 2)];
    };
    const mesh = meshChunk(meshInput(world, '0,0,0')).translucent;
    assert.deepEqual(words(), [...sortQuads(mesh.slice(), [16, 16, -40])]);
    camera.position = [6, 3, -3]; // between the two glass blocks of chunk 0,0,0 (and 37 blocks from where it was sorted)
    camera.target = [6, 3, 40];
    frame();
    frame();
    // The eye's cell changed against the chunk: the renderer sorts its copy again (stable: equal keys keep the order).
    const resorted = [...sortQuads(sortQuads(mesh.slice(), [16, 16, -40]), [6, 3, -3])];
    assert.deepEqual(words(), resorted);
    assert.notDeepEqual(resorted, [...sortQuads(mesh.slice(), [16, 16, -40])], 'the order depends on the eye');
    camera.position = [6.9, 3.9, -3.9]; // the same cell: no re-sort
    frame();
    assert.deepEqual(words(), resorted);
    camera.position = [7.5, 3, -3]; // one cell along x, inside the chunk's span: sorted again
    frame();
    assert.deepEqual(words(), [...sortQuads(Uint32Array.from(resorted), [7.5, 3, -3])]);
  } finally {
    renderer.dispose();
  }
});

test('material table: 32 bytes per blockMaterials id (layer, frames, solid, tint, roughness, metal, emission, maps, transmission)', async () => {
  const types = new BlockTypes(),
    blocks = {
      types,
      GRASS: types.define('grass', {
        textures: [4, 4, 5, 6, 4, 4],
        color: [0.2, 0.5, 0.1],
        roughness: 0.25,
        metalness: 1,
      }),
      LAVA: types.define('lava', { textures: 10, emissive: 2.5, animation: { frames: 4, fps: 7.5 } }),
      LEAVES: types.define('leaves', { layer: 'cutout', textures: 7 }),
      FLOWER: types.define('flower', { layer: 'cutout', shape: 'cross', textures: 8 }),
      ICE: types.define('ice', {
        layer: 'translucent',
        textures: 2047,
        maps: { normal: 2047, roughness: 256, emissive: 255 },
        transmission: 0.5,
        scatter: 0.25,
      }),
    };
  for (const fancyLeaves of [true, false]) {
    const { renderer, frame, device } = setup({ fancyLeaves }, { blocks });
    try {
      await settle(frame, () => device.groups.length);
      const ids = blockMaterials(types.table),
        { materials } = bound(device),
        words = new Uint32Array(materials.data),
        floats = new Float32Array(materials.data),
        at = (id, face) => ids[id * 6 + face] * 8,
        srgb = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)),
        tint = (r, g, b) => (srgb(r) | (srgb(g) << 8) | (srgb(b) << 16) | (255 << 24)) >>> 0;
      assert.equal(materials.size, (Math.max(...ids.filter((m) => m !== 0xffff)) + 1) * 32);
      const grass = at(blocks.GRASS, 0);
      assert.equal(words[grass] & 2047, 4, 'base layer');
      assert.equal((words[grass] >> 11) & 2047, 0, 'frames - 1');
      assert.equal((words[grass] >> 22) & 1, 1, 'opaque cube is solid');
      assert.equal(words[grass + 1], tint(0.2, 0.5, 0.1));
      assert.equal(words[grass + 2], 64 | (255 << 8), 'roughness 0.25, metal 1, fps 0');
      assert.equal(floats[grass + 3], 0);
      assert.equal(words[grass + 4], 0, 'no normal or roughness map');
      assert.equal(words[grass + 6], 0, 'no emissive map or transmission');
      assert.equal(words[at(blocks.GRASS, 2)] & 2047, 5, 'top');
      assert.equal(words[at(blocks.GRASS, 3)] & 2047, 6, 'bottom');
      const lava = at(blocks.LAVA, 1);
      assert.equal(words[lava] & 2047, 10);
      assert.equal((words[lava] >> 11) & 2047, 3);
      assert.equal(words[lava + 1], 0xffffffff);
      assert.equal(words[lava + 2], 255 | ((7.5 * 256) << 16));
      assert.equal(floats[lava + 3], 2.5);
      assert.equal((words[at(blocks.LEAVES, 0)] >> 22) & 1, +!fancyLeaves, 'solid leaves without fancyLeaves');
      const flower = words[at(blocks.FLOWER, 0)];
      assert.equal(flower & 2047, 8);
      assert.equal((flower >> 22) & 1, 0, 'cross blocks stay cut out');
      const ice = at(blocks.ICE, 0);
      assert.equal(words[ice] & 2047, 2047, 'layer 2047 does not alias');
      assert.equal(words[ice + 4], 2047 | (256 << 11), 'normal and roughness map layers');
      assert.equal(floats[ice + 5], 0.25, 'scatter');
      assert.equal(words[ice + 6], 255 | (128 << 11), 'emissive map layer and transmission');
      const late = types.define(`late ${fancyLeaves}`, { textures: 12 });
      frame();
      const after = blockMaterials(types.table);
      assert.equal(new Uint32Array(bound(device).materials.data)[after[late * 6] * 8] & 2047, 12);
    } finally {
      renderer.dispose();
    }
  }
});

// Linear light of an sRGB byte and back, as the GPU's rgba8unorm-srgb conversion.
const linear = (b) => (b / 255 <= 0.04045 ? b / 255 / 12.92 : ((b / 255 + 0.055) / 1.055) ** 2.4),
  srgbByte = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));

test('BlockTextures: rgba8unorm-srgb array with every mip, linear box filter, alpha-weighted colour, alpha coverage kept', async () => {
  const size = 16,
    rgba = (f) => {
      const data = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) data.set(f(x, y), (y * size + x) * 4);
      return { width: size, height: size, data };
    };
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) / 16777216;
  // Layer 0: opaque stripes of two colours. Layer 1: leaves, red texels on transparent black, about a third covered.
  // Layer 2: water, partly transparent everywhere.
  const stripes = rgba((x) => (x % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255])),
    leaves = rgba(() => (random() < 0.35 ? [255, 0, 0, 255] : [0, 0, 0, 0])),
    water = rgba(() => [40, 90, 200, 170]),
    textures = new BlockTextures({ images: [stripes, leaves, water] });
  assert.equal(textures.size, 16);
  assert.equal(textures.layers, 3);
  const { device, frame, renderer } = setup({}, { textures });
  try {
    frame();
    const texture = device.textures.at(-1);
    assert.deepEqual([texture.size, texture.format, texture.mipLevelCount], [[16, 16, 3], 'rgba8unorm-srgb', 5]);
    const level = (layer, mip) => device.textureWrites.findLast((w) => w.origin[2] === layer && w.mipLevel === mip);
    assert.equal(device.textureWrites.length, 15, 'three layers, five levels each');
    // Blended alpha (not only 0 and 255) is averaged, not rescaled for an alpha test.
    for (let mip = 1; mip < 5; mip++)
      assert.deepEqual([...level(2, mip).data.slice(0, 4)], [40, 90, 200, 170], `water mip ${mip}`);
    // Stripes: each level-1 texel averages a red and a blue texel in linear light.
    const mixed = srgbByte((linear(255) + linear(0)) / 2);
    for (let mip = 1; mip < 5; mip++)
      assert.deepEqual([...level(0, mip).data.slice(0, 4)], [mixed, 0, mixed, 255], `stripes mip ${mip}`);
    // Leaves: colour stays red wherever anything is covered (the black transparent texels do not darken it), and the
    // share of texels passing an alpha test at 0.5 is the share nearest level 0's that scaling the level's box-filtered
    // alpha can give (within one texel; brute force over every threshold). A plain box filter is far off.
    const coverage = (alpha) => alpha.filter((a) => a >= 128).length / alpha.length,
      alphas = (data) => data.filter((_, i) => i % 4 === 3),
      target = coverage(alphas(level(1, 0).data));
    let box = Float32Array.from(alphas(level(1, 0).data), (a) => a / 255),
      plainOff = 0;
    for (let mip = 1, n = 8; mip < 4; mip++, n >>= 1) {
      const data = level(1, mip).data,
        got = coverage(alphas(data)),
        next = new Float32Array(n * n);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const p = 4 * y * n + 2 * x;
          next[y * n + x] = (box[p] + box[p + 1] + box[p + 2 * n] + box[p + 2 * n + 1]) / 4;
        }
      box = next;
      const values = [...new Set(box)].filter((a) => a > 0),
        best = Math.min(
          ...[0, ...values.map((v) => box.filter((a) => a >= v).length / box.length)].map((c) => Math.abs(c - target)),
        );
      assert.ok(Math.abs(got - target) <= best + 1 / (n * n), `leaves mip ${mip}: coverage ${got}, level 0 ${target}`);
      for (let i = 0; i < data.length; i += 4)
        if (data[i + 3]) assert.deepEqual([...data.slice(i, i + 3)], [255, 0, 0]);
      plainOff = Math.max(
        plainOff,
        Math.abs(box.filter((a) => Math.round(255 * a) >= 128).length / box.length - target) * n * n,
      );
    }
    assert.ok(plainOff > 1, `a plain box filter would be ${plainOff} texels off`);
    // set() is live: one layer re-uploaded, nothing else.
    const writes = device.textureWrites.length;
    textures.set(0, leaves);
    frame();
    assert.equal(device.textureWrites.length, writes + 5);
    assert.equal(device.textures.length, 1, 'same texture');
    textures.set(4, stripes); // past the end: layers 3 (white) and 4, a new texture
    frame();
    assert.deepEqual(device.textures.at(-1).size, [16, 16, 5]);
    assert.ok(device.textures[0].destroyed);
    assert.deepEqual([...level(3, 0).data.slice(0, 8)], [255, 255, 255, 255, 255, 255, 255, 255]);
  } finally {
    renderer.dispose();
  }
  const atlas = {
      width: 32,
      height: 16,
      data: new Uint8Array(32 * 16 * 4).map((_, i) => ((i >> 2) % 32 < 16 ? 10 : 200)),
    },
    tiles = BlockTextures.fromAtlas(atlas, { size: 16 });
  assert.equal(tiles.layers, 2);
  // An atlas past the array's 2,048 layers names that limit (it once said 256).
  assert.throws(
    () => BlockTextures.fromAtlas({ width: 4096, height: 1, data: new Uint8Array(4096 * 4) }, { size: 1 }),
    {
      name: 'RangeError',
      message: /holds 4096 tiles of 1 texels; it needs 1 to 2,048 tiles/,
    },
  );
  assert.throws(() => new BlockTextures({ size: 12 }), RangeError);
  assert.throws(
    () => new BlockTextures({ images: [{ width: 8, height: 8, data: new Uint8Array(256) }], size: 16 }),
    RangeError,
  );
  assert.throws(() => textures.set(2048, stripes), RangeError);
  const pixel = { width: 1, height: 1, data: new Uint8Array([9, 8, 7, 255]) },
    bounds = new BlockTextures({ size: 1, images: [pixel] });
  bounds.set(255, pixel);
  bounds.set(256, pixel);
  bounds.set(2047, pixel);
  assert.equal(bounds.layers, 2048, 'layers 255, 256 and 2047 are valid');
  assert.throws(() => bounds.set(2048, pixel), RangeError);
  bounds.dispose();
  assert.throws(() => textures.set(0, 5), TypeError);
  assert.throws(
    () => new BlockTextures({ images: [{ width: 16, height: 16 }] }),
    (e) => e.name === 'MargoError' && e.code === 'unsupported',
  );
  await assert.rejects(BlockTextures.load([]), TypeError);
  textures.dispose();
  assert.throws(
    () => textures.set(0, stripes),
    (e) => e.name === 'MargoError' && e.code === 'disposed',
  );
});

test('BlockTextures: the last renderer drawing with them frees the GPU texture; the next one makes it again', async () => {
  const textures = new BlockTextures(),
    { device, engine, world, renderer, frame } = setup({}, { textures });
  const second = VoxelRenderer.attach(engine, { world, textures, workers: 1 });
  try {
    frame();
    assert.equal(device.textures.length, 1, 'one GPU texture for both renderers');
    renderer.dispose();
    assert.ok(!device.textures[0].destroyed, 'kept while the other renderer draws with it');
    second.dispose();
    assert.ok(device.textures[0].destroyed, 'freed with the last renderer: nothing left on the device');
    const third = VoxelRenderer.attach(engine, { world, textures, workers: 1 });
    try {
      frame();
      assert.equal(device.textures.length, 2, 'made again from the kept pixels');
      assert.ok(!device.textures[1].destroyed);
    } finally {
      third.dispose();
    }
    assert.ok(device.textures[1].destroyed);
  } finally {
    renderer.dispose();
    second.dispose();
    textures.dispose();
  }
});

test('BlockTextures rejects layers above the device limit before allocating or uploading an invalid texture', () => {
  const pixel = { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) },
    textures = new BlockTextures({ images: [pixel] });
  textures.set(256, pixel);
  const { device, engine, context, renderer } = setup({}, { textures });
  try {
    device.limits.maxTextureArrayLayers = 256;
    assert.throws(
      () => engine.frameGraph.execute(context),
      (error) => error.code === 'unsupported' && /257.*256.*reduce|257.*256.*request/i.test(error.message),
    );
    assert.equal(device.textures.length, 0);
    assert.equal(device.textureWrites.length, 0);
  } finally {
    renderer.dispose();
    textures.dispose();
  }
});

test('device restore: every chunk meshed again into the new device', async () => {
  const { world, renderer, frame, device, engine, context, STONE } = setup();
  try {
    world.addChunk(0, 0, 0, cubes(STONE, 30));
    world.addChunk(1, 0, 0, cubes(STONE, 7));
    await settle(frame, () => renderer.stats.chunks === 2);
    const before = residents(device),
      fresh = fakeDevice();
    engine.gpu = context.device = fresh;
    renderer.onDeviceRestored(engine);
    await settle(frame, () => renderer.stats.chunks === 2 && residents(fresh).size === 2);
    const { pool } = bound(fresh);
    for (const [key, r] of residents(fresh)) {
      assert.equal(r.quads, before.get(key).quads, key);
      const mesh = meshChunk(meshInput(world, key));
      assert.deepEqual(new Uint32Array(pool.data, r.start * 768, mesh.opaque.length), mesh.opaque);
    }
  } finally {
    renderer.dispose();
  }
});

test('VoxelRenderer: argument errors, WebGPU required, dispose', () => {
  const { engine, world, renderer, frame } = setup();
  renderer.dispose();
  frame(); // passes removed with the plugin
  const textures = new BlockTextures(),
    attach =
      (options, e = engine) =>
      () =>
        VoxelRenderer.attach(e, { world, textures, ...options });
  assert.throws(attach({ world: {} }), TypeError);
  assert.throws(attach({ textures: {} }), TypeError);
  assert.throws(attach({ maxQuadBytes: 100 }), RangeError);
  assert.throws(attach({ maxQuadBytes: 256 << 20 }), RangeError);
  // The pool is one buffer: maxBufferSize bounds it too, not only the binding size.
  engine.gpu.limits.maxBufferSize = 64 << 20;
  assert.throws(attach({ maxQuadBytes: 96 << 20 }), /storage binding limit/);
  delete engine.gpu.limits.maxBufferSize;
  assert.throws(attach({ daylight: -1 }), RangeError);
  assert.throws(attach({ fancyLeaves: 1 }), TypeError);
  assert.throws(attach({ workers: 0 }), RangeError);
  const headless = { ...engine, gpu: null, use: (plugin) => plugin.setup(headless) };
  assert.throws(attach({}, headless), (e) => e.name === 'MargoError' && e.code === 'unsupported');
  const r = attach({ daylight: 0.25 })();
  assert.equal(r.daylight, 0.25);
  assert.throws(() => (r.daylight = Number.NaN), RangeError);
  r.dispose();
  r.dispose();
});

test('addLighting: hooks composed into every pipeline, group 1 bound in the bundle and translucent pass; removed again', async () => {
  const { world, renderer, frame, device, passes, engine, STONE, GLASS } = setup();
  try {
    world.setBlocks([3, 3, 3, STONE, 9, 3, 3, GLASS]);
    await settle(frame, () => renderer.stats.chunks === 1 && device.bundles.length > 0);
    const light = device.createBuffer({ size: 16, usage: 64 }),
      effect = {
        pbr: (group) => ({
          declarations: `@group(${group}) @binding(9) var<uniform> testLight:vec4f;\n`,
          light: 'testLight.rgb',
          output: (color) => `(${color})*testLight.w`,
        }),
        bindings: () => [{ binding: 9, resource: { buffer: light } }],
      };
    const remove = renderer.addLighting(effect),
      lit = (bundle) => bundle.commands.some(([name, index]) => name === 'setBindGroup' && index === 1);
    await settle(frame, () => lit(device.bundles.at(-1)), 'lit bundle');
    const pipelines = device.bundles
      .at(-1)
      .commands.filter(([name]) => name === 'setPipeline')
      .map(([, p]) => p);
    for (const p of pipelines) {
      assert.match(p.fragment.module.code, /var color=testLight\.rgb\+direct\+/);
      assert.match(p.fragment.module.code, /color=\(select\(color,pbrNeutral/);
    }
    const group = device.bundles.at(-1).commands.find(([name, index]) => name === 'setBindGroup' && index === 1)[2];
    assert.deepEqual(group.entries, effect.bindings());
    frame();
    const translucent = passes.find((p) => p.commands.some(([name]) => name === 'drawIndexed'));
    assert.ok(translucent.commands.some(([name, index]) => name === 'setBindGroup' && index === 1));
    // A shadow map's uniform in the declarations: inside its range the map decides the sun, not sky visibility.
    const shadowed = {
      pbr: (group) => ({
        declarations: `struct S {view:mat4x4f,splits:vec4f}\n@group(${group}) @binding(1) var<uniform> shadowFrame:S;\n`,
        direct: (d) => `(${d})`,
      }),
      bindings: () => [{ binding: 1, resource: { buffer: light } }],
    };
    const unshadow = renderer.addLighting(shadowed);
    await settle(
      frame,
      () =>
        device.bundles
          .at(-1)
          .commands.find(([n]) => n === 'setPipeline')[1]
          .fragment.module.code.includes('shadowFrame.splits.w'),
      'shadowed sun',
    );
    unshadow();
    remove();
    // The composition from before the effects is still compiled: the very next frame draws it, unlit (bug 29: it was
    // dropped once the lit one was ready, so the world went undrawn while it compiled again).
    frame();
    const executed = () => passes[0].commands.find(([name]) => name === 'executeBundles')?.[1][0];
    assert.equal(renderer.stats.compiling, false);
    assert.ok(executed() && !lit(executed()), 'the first frame after removal draws the unlit bundle');
    // An effect with the same hooks but other resources composes the same shader: its own bindings are bound.
    const light2 = device.createBuffer({ size: 16, usage: 64 }),
      other = { ...effect, bindings: () => [{ binding: 9, resource: { buffer: light2 } }] };
    const removeOther = renderer.addLighting(other);
    await settle(frame, () => executed() && lit(executed()), 'second lit bundle');
    const group2 = executed().commands.find(([name, index]) => name === 'setBindGroup' && index === 1)[2];
    assert.deepEqual(group2.entries, other.bindings());
    removeOther();
    await settle(frame, () => executed() && !lit(executed()), 'unlit bundle');
    assert.throws(() => renderer.addLighting({}), TypeError);
    assert.throws(
      () => renderer.addLighting({ ...effect, owner: {} }),
      (e) => e.name === 'MargoError' && e.code === 'attached',
    );
    assert.equal(engine.stats.drawCalls > 0, true);
  } finally {
    renderer.dispose();
  }
  assert.throws(
    () => renderer.addLighting({ pbr: () => undefined, bindings: () => [] }),
    (e) => e.name === 'MargoError' && e.code === 'disposed',
  );
});

test('addLighting: the frame right after taking an effect out of the middle is drawn, without its resources', async () => {
  const { world, renderer, frame, device, passes, STONE, GLASS } = setup(),
    made = [],
    create = device.createRenderPipelineAsync;
  device.createRenderPipelineAsync = (d) => (made.push(d), create(d));
  try {
    world.setBlocks([3, 3, 3, STONE, 9, 3, 3, GLASS]);
    await settle(frame, () => renderer.stats.chunks === 1 && device.bundles.length > 0);
    const effect = (name, binding) => {
        const buffer = device.createBuffer({ size: 16, usage: 64 }),
          e = {
            disposed: false,
            buffer,
            pbr: (group) => ({
              declarations: `@group(${group}) @binding(${binding}) var<uniform> ${name}:vec4f;\n`,
              light: `${name}.rgb`,
            }),
            // As Shadows and Clustered do: the owner of a disposed effect throws rather than hand out dead resources.
            bindings: () => {
              if (e.disposed) throw new Error(`${name} is disposed`);
              return [{ binding, resource: { buffer } }];
            },
          };
        return e;
      },
      effects = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, i) => effect(name, 10 + i)),
      removers = effects.map((e) => renderer.addLighting(e)),
      group1 = (bundle) => bundle.commands.find(([n, i]) => n === 'setBindGroup' && i === 1)?.[2],
      executed = () => passes[0].commands.find(([name]) => name === 'executeBundles')?.[1][0],
      code = (bundle) => bundle.commands.find(([n]) => n === 'setPipeline')[1].fragment.module.code,
      shows = (...names) =>
        ['a', 'b', 'c', 'd', 'e', 'f'].every(
          (n) => code(executed()).includes(`var<uniform> ${n}:`) === names.includes(n),
        );
    await settle(frame, () => executed() && group1(executed()) && shows('a', 'b', 'c', 'd', 'e', 'f'), 'all lit');
    // The composition without each effect compiles once that one is ready: six more, of three pipelines each. A frame
    // later nothing more starts, so a still scene pays once.
    for (let i = 0; i < 40; i++) {
      frame();
      await new Promise((resolve) => setTimeout(resolve));
    }
    const compiled = made.length;
    frame();
    await new Promise((resolve) => setTimeout(resolve));
    assert.equal(made.length, compiled, 'a still scene compiles nothing more');
    assert.equal(
      made.filter((d) => d.fragment && !/var<uniform> a:/.test(d.fragment.module.code)).length >= 3,
      true,
      'the composition without the first effect was compiled ahead',
    );
    // Out of the middle, disposed right away: the very next frame draws, every remaining effect bound, this one not.
    for (const [index, ...left] of [
      [2, 'a', 'b', 'd', 'e', 'f'],
      [0, 'b', 'd', 'e', 'f'],
      [4, 'b', 'd', 'f'],
    ]) {
      const out = effects[index];
      removers[index]();
      out.disposed = true;
      frame();
      assert.equal(renderer.stats.compiling, false, `taking out ${index}: nothing to wait for`);
      assert.ok(renderer.stats.draws > 0, `taking out ${index}: drawn at once`);
      assert.ok(executed(), `taking out ${index}: the bundle is executed`);
      assert.ok(shows(...left), `taking out ${index}: the remaining effects' shader`);
      const bound = group1(executed()).entries.map((e) => e.resource.buffer);
      assert.deepEqual(
        bound,
        effects.filter((e) => !e.disposed).map((e) => e.buffer),
      );
      // The remaining compositions without one effect each compile before the next removal.
      for (let i = 0; i < 40; i++) {
        frame();
        await new Promise((resolve) => setTimeout(resolve));
      }
    }
  } finally {
    renderer.dispose();
  }
});

// A renderer whose pipelines compile only when `open` is called, and effects whose disposal shows if they are bound.
function gated() {
  const context = setup(),
    { device } = context,
    made = [],
    // The depth-only pipelines of the translucent surfaces, one per composition, compile beside the three layers.
    surfaces = [],
    gates = [],
    create = device.createRenderPipelineAsync;
  device.createRenderPipelineAsync = (d) => {
    (d.fragment ? made : surfaces).push(d);
    return new Promise((resolve) => gates.push(resolve)).then(() => create(d));
  };
  const open = async () => {
      for (const resolve of gates.splice(0)) resolve();
      await new Promise((resolve) => setTimeout(resolve));
    },
    effect = (name, binding) => {
      const buffer = device.createBuffer({ size: 16, usage: 64 }),
        e = {
          disposed: false,
          name,
          buffer,
          pbr: (group) => ({
            declarations: `@group(${group}) @binding(${binding}) var<uniform> ${name}:vec4f;\n`,
            light: `${name}.rgb`,
          }),
          bindings: () => {
            if (e.disposed) throw new Error(`${name} is disposed`);
            return [{ binding, resource: { buffer } }];
          },
        };
      return e;
    },
    // Frames with the gates open until nothing more starts.
    drain = async () => {
      for (let i = 0, still = 0; still < 3 && i < 200; i++) {
        const before = made.length + surfaces.length;
        context.frame();
        await open();
        still = made.length + surfaces.length === before ? still + 1 : 0;
      }
    },
    // What the last frame's bundle drew: the effects in its shader, and the buffers its group 1 binds.
    drawn = () => {
      const bundle = context.passes[0].commands.find(([name]) => name === 'executeBundles')?.[1][0];
      if (!bundle) return undefined;
      const code = bundle.commands.find(([n]) => n === 'setPipeline')[1].fragment.module.code,
        group = bundle.commands.find(([n, i]) => n === 'setBindGroup' && i === 1)?.[2];
      return {
        names: ['a', 'b', 'c', 'd'].filter((n) => code.includes(`var<uniform> ${n}:`)),
        buffers: group?.entries.map((x) => x.resource.buffer) ?? [],
      };
    };
  return { ...context, made, surfaces, open, effect, drain, drawn };
}

test('addLighting: compiling ahead starts one GPU call a frame, after the composition is ready, the same frames drawn', async () => {
  const { world, renderer, frame, device, made, surfaces, open, effect, drain, STONE } = gated(),
    modules = [],
    module = device.createShaderModule;
  device.createShaderModule = (d) => (modules.push(d), module.call(device, d));
  try {
    world.setBlocks([3, 3, 3, STONE]);
    frame();
    assert.equal(made.length, 3, 'one composition, three layers');
    frame();
    assert.equal(made.length, 3, 'still that one');
    await drain();
    assert.equal(made.length, 3, 'no effects: nothing to take out, nothing ahead');
    renderer.addLighting(effect('a', 10));
    renderer.addLighting(effect('b', 11));
    frame();
    assert.equal(made.length, 6, 'the two-effect composition only, while it compiles');
    frame();
    assert.equal(made.length, 6);
    await open();
    const calls = () => made.length + surfaces.length + modules.length;
    let last = calls();
    frame();
    assert.equal(renderer.stats.compiling, false);
    assert.equal(calls(), last, 'the frame that queues them starts none');
    for (let i = 0, quiet = 0; quiet < 3 && i < 100; i++) {
      await open();
      frame();
      assert.equal(renderer.stats.compiling, false, 'nothing waits on them');
      assert.ok(calls() - last <= 1, `frame ${i}: ${calls() - last} GPU calls`);
      quiet = calls() === last ? quiet + 1 : 0;
      last = calls();
    }
    assert.equal(made.length, 12, 'then the two without one effect each');
    assert.equal(surfaces.length, 4, 'and a surface pipeline with each of the four compositions, paced as they are');
    await drain();
    assert.equal(made.length, 12, 'only once');
    assert.equal(surfaces.length, 4, 'only once');
  } finally {
    renderer.dispose();
  }
});

test('addLighting: effects added before the first frame compile the composition without any at once', async () => {
  const { world, renderer, frame, made, effect, STONE } = gated();
  try {
    world.setBlocks([3, 3, 3, STONE]);
    renderer.addLighting(effect('a', 10));
    frame();
    assert.equal(made.length, 6, 'the composition, and the one without effects');
    assert.equal(made.filter((d) => d.fragment.module.code.includes('var<uniform> a:')).length, 3);
  } finally {
    renderer.dispose();
  }
});

test('addLighting: several effects leaving in one frame draw the composition without any until theirs compiles', async () => {
  const { world, renderer, frame, drain, open, effect, drawn, STONE } = gated();
  try {
    world.setBlocks([3, 3, 3, STONE]);
    const [a, b, c] = [effect('a', 10), effect('b', 11), effect('c', 12)],
      removeA = renderer.addLighting(a),
      removeB = renderer.addLighting(b);
    renderer.addLighting(c);
    await drain();
    while (!renderer.stats.chunks || renderer.stats.pending) {
      await new Promise((resolve) => setTimeout(resolve));
      frame();
      await open();
    }
    frame();
    assert.deepEqual(drawn().names, ['a', 'b', 'c']);
    removeA();
    removeB();
    a.disposed = b.disposed = true;
    frame();
    assert.equal(renderer.stats.compiling, true, 'the composition with c alone compiles');
    assert.ok(renderer.stats.draws > 0, 'drawn at once');
    assert.deepEqual(drawn(), { names: [], buffers: [] }, 'nothing of a and b; c returns next');
    await drain();
    frame();
    assert.equal(renderer.stats.compiling, false);
    assert.deepEqual(drawn(), { names: ['c'], buffers: [c.buffer] });
  } finally {
    renderer.dispose();
  }
});

test('addLighting: an effect leaving before the ahead compile is done draws the largest composition left', async () => {
  const { world, renderer, frame, drain, open, effect, drawn, STONE } = gated();
  try {
    world.setBlocks([3, 3, 3, STONE]);
    const [a, c, d] = [effect('a', 10), effect('c', 12), effect('d', 13)];
    renderer.addLighting(c);
    await drain();
    while (!renderer.stats.chunks || renderer.stats.pending) {
      await new Promise((resolve) => setTimeout(resolve));
      frame();
      await open();
    }
    frame();
    assert.deepEqual(drawn().names, ['c']);
    // Three effects ready, nothing ahead started yet: c alone is compiled, and the one without any.
    const removeA = renderer.addLighting(a);
    renderer.addLighting(d);
    frame();
    await open();
    frame();
    assert.deepEqual(drawn().names, ['a', 'c', 'd']);
    assert.equal(renderer.stats.compiling, false);
    removeA();
    a.disposed = true;
    frame();
    assert.equal(renderer.stats.compiling, true, 'the composition with c and d is still on its way');
    assert.deepEqual(drawn(), { names: ['c'], buffers: [c.buffer] }, 'c alone beats none, and a is not bound');
    await drain();
    frame();
    assert.deepEqual(drawn().names, ['c', 'd']);
    assert.deepEqual(drawn().buffers, [c.buffer, d.buffer]);
  } finally {
    renderer.dispose();
  }
});

test('drawShadow: opaque and cutout chunks inside the cascade only; shadowVersion moves for changes inside it', async () => {
  const { world, renderer, frame, device, STONE, LEAVES } = setup();
  try {
    world.addChunk(0, 0, 0, cubes(STONE, 4));
    world.addChunk(1, 0, 0, cubes(LEAVES, 4));
    world.addChunk(10, 0, 0, cubes(STONE, 4));
    await settle(frame, () => renderer.stats.chunks === 3);
    // An orthographic light matrix covering x 0-64, y 0-32 (depth along z): chunks 0 and 1, not 10.
    const matrix = new Float32Array(16);
    matrix[0] = 1 / 32;
    matrix[12] = -1;
    matrix[5] = 1 / 16;
    matrix[13] = -1;
    matrix[10] = 1 / 200;
    matrix[14] = 0.5;
    matrix[15] = 1;
    const draw = (cascade = 1) => {
      const commands = [];
      renderer.drawShadow({ context: { device }, pass: recorder(commands), matrix, cascade });
      return commands;
    };
    assert.deepEqual(draw(), [], 'pipelines still compiling');
    const compiling = renderer.shadowVersion;
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(renderer.shadowVersion > compiling, 'ready pipelines redraw the map');
    const commands = draw(),
      calls = commands.filter(([name]) => name === 'drawIndexed'),
      pipelines = commands.filter(([name]) => name === 'setPipeline').map(([, p]) => p);
    assert.equal(calls.length, 2, 'chunk 0 opaque and chunk 1 cutout; chunk 10 culled');
    assert.deepEqual(
      calls.map(([, count]) => count),
      [24 * 6, 24 * 6],
    );
    assert.equal(pipelines[0].fragment, undefined, 'opaque casts depth only');
    assert.equal(pipelines[1].fragment.entryPoint, 'shadowCutout');
    assert.equal(pipelines[0].depthStencil.depthCompare, 'less-equal');
    const uniform = device.buffers.find((b) => b.size === 1024 && b.usage & 64);
    assert.deepEqual(new Float32Array(uniform.data, 256, 16), matrix, 'cascade 1 slot');
    // Changes outside the cascade leave the map; inside, it is drawn again.
    let version = renderer.shadowVersion;
    world.setBlock(10 * 32 + 1, 1, 1, STONE);
    await settle(frame, () => !world.dirty.size && renderer.stats.quads === 3 * 24 + 6);
    frame();
    assert.equal(renderer.shadowVersion, version, 'edit in a culled chunk');
    world.setBlock(1, 1, 1, STONE);
    await settle(frame, () => renderer.stats.quads === 3 * 24 + 12);
    assert.ok(renderer.shadowVersion > version, 'edit inside the cascade');
    version = renderer.shadowVersion;
    world.removeChunk(1, 0, 0);
    await settle(frame, () => renderer.stats.chunks === 2);
    assert.ok(renderer.shadowVersion > version, 'a cutout chunk left the cascade');
  } finally {
    renderer.dispose();
  }
});

test('blockLightColor: live in the frame uniform, validated', async () => {
  const { world, renderer, frame, device, STONE } = setup();
  try {
    world.setBlock(3, 3, 3, STONE);
    await settle(frame, () => renderer.stats.chunks === 1 && device.groups.length > 0);
    assert.deepEqual(
      [...bound(device).frame.subarray(48, 51)].map((v) => +v.toFixed(5)),
      [1, 0.82, 0.6],
    );
    renderer.blockLightColor = [0.2, 0.4, 0.8];
    frame();
    assert.deepEqual(
      [...bound(device).frame.subarray(48, 51)].map((v) => +v.toFixed(5)),
      [0.2, 0.4, 0.8],
    );
    assert.deepEqual(renderer.blockLightColor, [0.2, 0.4, 0.8]);
    assert.throws(() => (renderer.blockLightColor = [1, 2]), TypeError);
    assert.throws(() => (renderer.blockLightColor = [1, -1, 0]), RangeError);
    assert.throws(() => (renderer.blockLightColor = [1, Number.POSITIVE_INFINITY, 0]), RangeError);
  } finally {
    renderer.dispose();
  }
});

test('clock: after a day of play the frame uniform holds the time within 256 s, whole periods and float64 phases', async () => {
  const { world, renderer, frame, device, context, STONE } = setup();
  try {
    world.setBlock(3, 3, 3, STONE);
    await settle(frame, () => renderer.stats.chunks === 1 && device.groups.length > 0);
    const before = bound(device).frame[60] + 256 * new Uint32Array(bound(device).frame.buffer)[61];
    context.delta = 1e6 + 300.25;
    // The engine's frame update moves the clock (advanceTime) before the passes draw.
    renderer.onPreUpdate(context.delta);
    frame();
    context.delta = 0;
    const f = bound(device).frame,
      t = before + 1e6 + 300.25,
      tau = 2 * Math.PI,
      wrap = (v) => Math.fround(v - Math.floor(v / tau) * tau);
    // A float32 time of 1e6 s steps by 0.0625 s; the fields keep it to the float32 step of a value below 256.
    assert.equal(new Uint32Array(f.buffer)[61], Math.floor(t / 256));
    assert.equal(f[60], Math.fround(t - Math.floor(t / 256) * 256));
    assert.equal(f[62], wrap(t * 1.6));
    assert.deepEqual([...f.subarray(64, 67)], [wrap(t * 1.7), wrap(t * 1.3), wrap(t * 2.9)]);
    // The shader's animation frame ((periods % n) * (rate % n) % n + floor(t.x * rate / 256)) % n, in float32 and
    // u32 as the GPU does it, equals floor(t * rate / 256) % n of the float64 time.
    for (let k = 0; k < 400; k++) {
      const time = 1e6 + k * 37.3 + 0.11,
        periods = Math.floor(time / 256),
        lo = Math.fround(time - periods * 256),
        rate = [1, 7, 256, 1000, 65535][k % 5],
        n = [1, 2, 5, 16, 2048][k % 5 === 0 ? 4 : (k >> 2) % 5],
        gpu = ((((periods % n) * (rate % n)) % n) + Math.floor(Math.fround(Math.fround(lo * rate) / 256))) % n;
      assert.equal(gpu, Math.floor(((periods * 256 + lo) * rate) / 256) % n, `time ${time} rate ${rate} frames ${n}`);
    }
  } finally {
    renderer.dispose();
  }
});

// Resident chunk origins as the GPU reads them, sorted (slot order follows the workers).
function chunkOrigins(device) {
  const o = bound(device).origins;
  return [...residents(device).values()].map(({ slot }) => [...o.subarray(slot * 4, slot * 4 + 3)]).sort();
}

test('origin: a world 2^24 blocks out, drawn with its origin there, writes the same GPU data as near zero', async () => {
  const S = 2 ** 24,
    place = (world, at, { STONE, GLASS }) => {
      for (const [x, y, z, block] of [
        [3, 3, 3, STONE],
        [5, 3, 3, GLASS],
        [6, 3, 4, GLASS],
        [7, 4, 3, GLASS],
      ])
        world.setBlock(x + at[0], y + at[1], z + at[2], block);
    },
    near = setup(),
    far = setup({ origin: { origin: [S, 2048, -S] } });
  try {
    place(near.world, [0, 0, 0], near);
    place(far.world, [S, 2048, -S], far);
    for (const h of [near, far])
      await settle(h.frame, () => h.renderer.stats.chunks === 1 && h.device.groups.length > 0);
    near.frame();
    far.frame();
    const a = bound(near.device),
      b = bound(far.device),
      tau = 2 * Math.PI,
      wrap = (v) => Math.fround(v - Math.floor(v / tau) * tau);
    assert.deepEqual(chunkOrigins(far.device), chunkOrigins(near.device), 'chunk origins in the integer frame');
    assert.deepEqual([...b.frame.subarray(0, 64)], [...a.frame.subarray(0, 64)], 'camera, inverse, eye, lights, clock');
    assert.deepEqual([...b.frame.subarray(68, 72)], [0, 0, 0, 0], 'an origin on the 1,024-cell grid leaves no shift');
    // The ripple phases carry the base's place in each wave (dot(base.xz, k), float64).
    assert.deepEqual(
      [...b.frame.subarray(64, 67)],
      [wrap(S * 1.3 - S * 0.4), wrap(-S * 0.5 - S * 1.6), wrap(S * 2.9 - S * 2.3)],
    );
    // The translucent quads sort from the eye in world cells: the same order, so the same pool bytes.
    assert.deepEqual(new Uint8Array(b.pool.data), new Uint8Array(a.pool.data));
    assert.equal(far.renderer.stats.draws, near.renderer.stats.draws);
  } finally {
    near.renderer.dispose();
    far.renderer.dispose();
  }
});

test('origin: a fractional origin far out keeps chunk origins small integers and maps world cells to engine space', async () => {
  const S = 2 ** 24,
    origin = [S + 700.37, 0.5, -S - 300.9],
    h = setup({ origin: { origin } });
  try {
    // Blocks beside the camera's engine position (16, 16, -40) are at world cell floor(local + origin).
    const cells = [
      [16, 10, -20],
      [40, 10, -20],
      [16, 10, 20],
    ].map((l) => l.map((v, a) => Math.floor(v + origin[a])));
    for (const [x, y, z] of cells) h.world.setBlock(x, y, z, h.STONE);
    await settle(h.frame, () => h.renderer.stats.chunks === 3 && h.device.groups.length > 0);
    h.frame();
    const f = bound(h.device).frame,
      base = origin.map((v) => Math.round(v / 1024) * 1024);
    for (const o of chunkOrigins(h.device))
      for (const v of o) assert.ok(Number.isInteger(v) && Math.abs(v) < 1600, `chunk origin ${o} in the integer frame`);
    assert.deepEqual(
      [...f.subarray(68, 71)],
      origin.map((v, a) => Math.fround(v - base[a])),
    );
    // The frame's camera takes a world cell minus the base to the clip position the engine camera gives the world
    // cell minus the origin; its inverse takes it back.
    const m = h.camera.matrix,
      mul = (e, p) => [0, 1, 2, 3].map((r) => e[r] * p[0] + e[4 + r] * p[1] + e[8 + r] * p[2] + e[12 + r]);
    for (const cell of cells) {
      const want = mul(
          m,
          cell.map((v, a) => v - origin[a]),
        ),
        got = mul(
          f.subarray(0, 16),
          cell.map((v, a) => v - base[a]),
        ),
        back = mul(
          f.subarray(16, 32),
          got.map((v) => v / got[3]),
        );
      for (let r = 0; r < 4; r++)
        assert.ok(Math.abs(got[r] - want[r]) <= 2e-4 * Math.abs(want[3]), `clip ${got} ${want}`);
      for (let a = 0; a < 3; a++)
        assert.ok(Math.abs(back[a] / back[3] - (cell[a] - base[a])) < 2e-3, `inverse ${back} ${cell} ${base}`);
    }
    // The eye stays in engine cells; the origin moving by a whole 1,024 cells rewrites the table, not the frame.
    assert.deepEqual([...f.subarray(32, 35)], [16, 16, -40]);
    const before = chunkOrigins(h.device);
    origin[0] += 1024;
    h.frame();
    assert.deepEqual(
      chunkOrigins(h.device),
      before.map(([x, y, z]) => [x - 1024, y, z]),
    );
  } finally {
    h.renderer.dispose();
  }
});

test('origin: invalid values are refused', () => {
  assert.throws(() => setup({ origin: 5 }), /origin must be null or an object with origin/);
  const h = setup({ origin: { origin: [Number.NaN, 0, 0] } });
  try {
    assert.throws(() => h.frame(), /origin\[0\] NaN is not a finite number/);
  } finally {
    h.renderer.dispose();
  }
});

test('post replay: shared capture lifecycle and opaque/cutout native quad material outputs', async () => {
  const h = setup();
  const { renderer, world, STONE, LEAVES, GLASS, frame, context, passes } = h;
  try {
    assert.equal(typeof renderer.setCapture, 'function');
    assert.equal(typeof renderer.onDispose, 'function');
    assert.equal(typeof renderer.draw, 'function');
    world.setBlock(4, 4, 4, STONE);
    world.setBlock(5, 4, 4, LEAVES);
    world.setBlock(6, 4, 4, GLASS);
    await settle(frame, () => renderer.stats.draws === 3);
    const captured = [],
      hook = {
        declarations: () =>
          'struct MargoCapture {@location(0) color:vec4f}\nfn margoCapture(s:Surface,v:vec3f,k:vec3f)->MargoCapture {return MargoCapture(vec4f(s.base.rgb,1));}',
        targets: [{ format: 'rgba16float' }],
        begin: () => recorder(captured),
      };
    const detach = renderer.setCapture(hook);
    renderer.draw(context, 'capture', {}, {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    renderer.draw(context, 'capture', {}, {});
    assert.equal(
      captured.filter((c) => c[0] === 'drawIndexedIndirect').length,
      2,
      'translucent surfaces do not become solid reflectors',
    );
    const pipelines = captured.filter((c) => c[0] === 'setPipeline').map((c) => c[1]);
    assert.ok(pipelines.every((p) => p.fragment.module.code.includes('margoCapture(s,v,vec3f(1))')));
    assert.equal(pipelines[1].fragment.constants.MODE, 1, 'single sample capture repeats cutout alpha testing');
    assert.equal(
      captured.some((c) => c[0] === 'end'),
      false,
      'capture owner ends the shared pass',
    );
    detach();
    captured.length = 0;
    renderer.draw(context, 'capture', {}, {});
    assert.equal(captured.length, 0);

    const replay = [],
      external = {
        pass: recorder(replay),
        view: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
        depthCompare: 'equal',
      };
    renderer.draw(context, 'occlusion', {}, {}, 'all', external);
    await new Promise((resolve) => setTimeout(resolve, 0));
    renderer.draw(context, 'occlusion', {}, {}, 'all', external);
    const rp = replay.find((c) => c[0] === 'setPipeline')[1];
    assert.equal(rp.fragment.targets.length, 2);
    assert.equal(rp.depthStencil.depthWriteEnabled, false);
    assert.equal(rp.depthStencil.depthCompare, 'equal');
    assert.ok(rp.fragment.module.code.includes('voxelPostView*vec4f(s.n,0)'));
    assert.ok(rp.fragment.module.code.includes('MargoVoxelOcclusion'));
    assert.equal(
      replay.some((c) => c[0] === 'end'),
      false,
    );
    assert.equal(passes.length, 3, 'beauty, translucent and its depth: external replay does not open another pass');

    let disposed = 0;
    const off = renderer.onDispose(() => disposed++);
    off();
    renderer.onDispose(() => disposed++);
    renderer.dispose();
    renderer.dispose();
    assert.equal(disposed, 1);
    assert.equal(renderer.disposed, true);
    assert.throws(() => renderer.setCapture(hook), /disposed/i);
  } finally {
    renderer.dispose();
  }
});

// Bevel: a stone cube is 6 panels of 2 triangles, 12 edge strips of 2 halves of 2 triangles, and 8 corners of 3 panel
// corners and 3 strip middles fanned from their centre (6 triangles each).
const CUBE_TRIANGLES = 108;
const isBevel = (pipeline) => pipeline.vertex.buffers?.length > 0;
// Every primitive the passes drew, in order, with its chunk and its centre's squared distance from `eye`: bevel
// triangles from the bound vertex and index buffers, quads from the bound pool and page table.
function drawOrder(passes, device, eye) {
  const { pool, pageTable, origins } = bound(device),
    words = new Uint32Array(pool.data),
    out = [];
  let pipeline, vertices, indices, at;
  for (const p of passes)
    for (const command of p.commands) {
      const [name] = command;
      if (name === 'setPipeline') pipeline = command[1];
      else if (name === 'setVertexBuffer' && command[1] === 0) vertices = new Float32Array(command[2].data);
      // The second vertex buffer is the chunk's origin in the origins table.
      else if (name === 'setVertexBuffer')
        at = [...new Float32Array(command[2].data).subarray(command[3] / 4, command[3] / 4 + 3)];
      else if (name === 'setIndexBuffer') indices = new Uint32Array(command[1].data);
      else if (name === 'drawIndexed') {
        const [, count, , first = 0, base = 0] = command;
        if (isBevel(pipeline))
          for (let i = first; i < first + count; i += 3) {
            const c = [0, 1, 2].map(
              (a) => [0, 1, 2].reduce((sum, k) => sum + vertices[indices[i + k] * 12 + a], 0) / 3 + at[a],
            );
            out.push({ kind: 'triangle', chunk: c.map((x) => Math.floor(x / 32)).join(), c });
          }
        else
          for (let i = first; i < first + count; i += 6) {
            const q = base / 4 + i / 6,
              slot = pageTable[q >> 6],
              origin = [...origins.subarray(slot * 4, slot * 4 + 3)],
              local = quadCenters(words.subarray(q * 3, q * 3 + 3));
            out.push({
              kind: 'quad',
              chunk: origin.map((x) => x / 32).join(),
              c: [...local].map((x, a) => x + origin[a]),
            });
          }
      }
    }
  for (const d of out) d.distance = d.c.reduce((sum, x, a) => sum + (x - eye[a]) ** 2, 0);
  return out;
}
// Primitives drawn nearer than the one before them in the same chunk (none when sorted back to front).
const misordered = (draws) =>
  draws.filter((d, i) => i && d.chunk === draws[i - 1].chunk && d.distance > draws[i - 1].distance + 1e-3);

test('bevel: cube faces become chamfer triangles; lowered liquids and crosses stay quads', async () => {
  const types = new BlockTypes(),
    STONE = types.define('stone', { textures: 1 }),
    FLOWER = types.define('flower', { layer: 'cutout', shape: 'cross' }),
    WATER = types.define('water', { layer: 'translucent', shape: 'liquid', liquid: true, solid: false, textures: 4 }),
    { world, frame, device, renderer } = setup({ bevel: voxelBevel(0.2) }, { blocks: { types, STONE, WATER, FLOWER } });
  try {
    const chunk = new VoxelChunk();
    chunk.set(8, 8, 8, blockState(WATER, 3));
    chunk.set(2, 2, 2, STONE);
    chunk.set(20, 2, 2, FLOWER);
    replace(world, 0, 0, 0, chunk);
    await settle(frame, () => renderer.stats.triangles === CUBE_TRIANGLES && device.groups.length > 0);
    assert.equal(renderer.stats.quads, 6 + 2, 'six water faces and two cross quads');
    const words = new Uint32Array(bound(device).pool.data),
      kept = [];
    for (let i = 0; i < words.length / 3; i++) if (words[i * 3] || words[i * 3 + 1]) kept.push(decodeQuad(words, i));
    assert.equal(kept.length, 8);
    assert.ok(kept.some((q) => q.face >= 6));
    assert.ok(kept.filter((q) => q.face < 6).every((q) => q.x === 8 && (q.face === 3 || q.liquidDrop === 3)));
    // Vertex buffers that are not the origins table (a storage buffer read per instance by the bevel).
    const vertices = device.buffers.filter((b) => b.usage & 32 && !(b.usage & 128) && !b.destroyed);
    assert.equal(vertices.length, 1, 'one interleaved vertex buffer');
    const data = new Float32Array(vertices[0].data);
    for (let v = 0; v < data.length; v += 12) {
      for (let a = 0; a < 3; a++) assert.ok(data[v + a] >= 2 && data[v + a] <= 3, 'only the stone is chamfered');
      assert.equal(new Uint32Array(vertices[0].data)[v + 11] >>> 12 < 6, true, 'face in the material word');
    }
    renderer.dispose();
    assert.ok(vertices[0].destroyed, 'freed on dispose');
  } finally {
    renderer.dispose();
  }
});

test('bevel: glass triangles and liquid quads blend back to front together, re-sorted within the budget', async () => {
  const types = new BlockTypes(),
    GLASS = types.define('glass', { layer: 'translucent', textures: 2 }),
    WATER = types.define('water', { layer: 'translucent', shape: 'liquid', liquid: true, solid: false });
  const { world, frame, renderer, camera, device, passes } = setup(
    { bevel: voxelBevel(0.15) },
    { blocks: { types, GLASS, WATER } },
  );
  const writes = new Map(),
    write = device.queue.writeBuffer;
  device.queue.writeBuffer = (b, ...rest) => {
    writes.set(b, (writes.get(b) ?? 0) + 1);
    write(b, ...rest);
  };
  try {
    world.setBlocks([1, 1, 1, blockState(WATER, 3), 1, 1, 5, GLASS]);
    camera.position = [1.5, 1.5, 10];
    camera.target = [1.5, 1.5, 0];
    await settle(frame, () => renderer.stats.triangles === CUBE_TRIANGLES && device.groups.length > 0);
    frame();
    const translucent = () =>
      passes.filter(
        (p) => p.descriptor.colorAttachments.length && p.commands.some(([n, x]) => n === 'setPipeline' && isBevel(x)),
      );
    let draws = drawOrder(translucent(), device, camera.position);
    assert.deepEqual(misordered(draws), []);
    assert.equal(draws[0].kind, 'quad', 'the far water first from +z');
    assert.ok(draws.some((d) => d.kind === 'triangle'));
    const index = device.buffers.find((b) => b.usage & 16 && b.size === CUBE_TRIANGLES * 12),
      sorts = writes.get(index);
    camera.position = [1.2, 1.8, 10.7]; // the same eye cell: no new sort
    frame();
    assert.equal(writes.get(index), sorts);
    camera.position = [1.5, 1.5, -4];
    camera.target = [1.5, 1.5, 5];
    frame();
    assert.equal(writes.get(index), sorts + 1);
    draws = drawOrder(translucent(), device, camera.position);
    assert.deepEqual(misordered(draws), []);
    assert.equal(draws.at(-1).kind, 'quad', 'the near water last from -z');
    const words = new Uint32Array(bound(device).pool.data);
    assert.equal(decodeQuad(words, 0).liquidDrop, 3, 'the lowered surface survives sorting');
  } finally {
    renderer.dispose();
  }
});

test('translucent surfaces write their depth after their colour: a depth-only pass, nothing shaded', async () => {
  for (const options of [{}, { bevel: voxelBevel(0.15) }]) {
    const { world, frame, renderer, camera, passes, device, GLASS } = setup(options);
    try {
      world.setBlocks([1, 1, 1, GLASS]);
      camera.position = [1.5, 1.5, 10];
      camera.target = [1.5, 1.5, 0];
      await settle(frame, () => device.groups.length > 0 && (renderer.stats.quads > 0 || renderer.stats.triangles > 0));
      frame();
      const last = passes.at(-1),
        colour = passes.at(-2),
        pipeline = last.commands.findLast(([name]) => name === 'setPipeline')[1];
      assert.equal(last.descriptor.colorAttachments.length, 0);
      assert.equal(last.descriptor.depthStencilAttachment.depthStoreOp, 'store');
      assert.equal(pipeline.fragment, undefined);
      assert.equal(pipeline.depthStencil.depthWriteEnabled, true);
      assert.equal(pipeline.depthStencil.depthCompare, 'greater-equal');
      assert.equal(pipeline.multisample.count, 4);
      assert.ok(last.commands.some(([name]) => name === 'drawIndexed'));
      const blending = colour.commands.findLast(([name]) => name === 'setPipeline')[1];
      assert.equal(blending.depthStencil.depthWriteEnabled, false, 'no depth write while the layers blend');
      assert.equal(blending.fragment.constants.MODE, 3);
    } finally {
      renderer.dispose();
    }
  }
});

test('alpha to coverage takes the cutout edge at 0.5, so stacked leaves close', async () => {
  const { world, frame, renderer, device, STONE } = setup();
  try {
    world.setBlock(1, 1, 1, blockState(STONE));
    await settle(frame, () => device.bundles.length > 0);
    const beauty = device.bundles.at(-1).commands.findLast(([name]) => name === 'setPipeline')[1];
    assert.match(
      beauty.fragment.module.code,
      /\(s\.base\.a-0\.5\)\/max\(fwidth\(s\.base\.a\),0\.0001\)\+0\.5,MODE==2u/,
    );
    assert.equal(beauty.multisample.alphaToCoverageEnabled, true);
  } finally {
    renderer.dispose();
  }
});

test('bevel: translucent chunks draw back to front for each view', async () => {
  const { world, frame, renderer, camera, passes, device, GLASS } = setup({ bevel: voxelBevel(0.15) });
  try {
    world.setBlocks([1, 1, 1, GLASS, 1, 1, 37, GLASS]);
    camera.position = [1.5, 1.5, 42];
    camera.target = [1.5, 1.5, 0];
    await settle(frame, () => renderer.stats.triangles === 2 * CUBE_TRIANGLES && device.groups.length > 0);
    const chunks = () =>
      passes
        .filter((p) => p.descriptor.colorAttachments.length)
        .flatMap((p) =>
          p.commands
            .filter(([name, slot]) => name === 'setVertexBuffer' && slot === 1)
            .map(([, , buffer, offset]) => new Float32Array(buffer.data)[offset / 4 + 2] / 32),
        );
    assert.deepEqual(chunks(), [0, 1], 'far chunk before near chunk from +z');
    camera.position = [1.5, 1.5, -4];
    camera.target = [1.5, 1.5, 40];
    frame();
    assert.deepEqual(chunks(), [1, 0], 'chunk order reverses with the camera');
  } finally {
    renderer.dispose();
  }
});

test('bevel: post replay and shadows draw the chamfer triangles; cutout replay alpha-tests', async () => {
  const { world, frame, renderer, context, STONE, LEAVES } = setup({ bevel: voxelBevel(0.2) });
  try {
    world.addChunk(0, 0, 0);
    world.setBlocks([16, 16, 0, STONE, 20, 16, 0, LEAVES]);
    await settle(frame, () => renderer.stats.triangles === 2 * CUBE_TRIANGLES);
    assert.equal(renderer.stats.quads, 0);
    const matrix = new Float32Array([1 / 32, 0, 0, 0, 0, 1 / 32, 0, 0, 0, 0, 1 / 200, 0, -0.5, -0.5, 0.5, 1]);
    let post = [],
      shadow = [];
    for (let i = 0; i < 3; i++) {
      post = [];
      shadow = [];
      renderer.draw(context, 'gbuffer', {}, {}, 'all', {
        pass: recorder(post),
        view: new Float32Array(16),
        depthCompare: 'equal',
      });
      renderer.drawShadow({ context, pass: recorder(shadow), matrix, cascade: 0 });
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    for (const [name, commands] of [
      ['post', post],
      ['shadow', shadow],
    ])
      assert.equal(
        commands.filter((c) => c[0] === 'drawIndexed' && c[1] === CUBE_TRIANGLES * 3).length,
        2,
        `${name} draws both chamfered blocks`,
      );
    const cutout = post.findLast((c) => c[0] === 'setPipeline' && isBevel(c[1]) && c[1].fragment.constants.MODE)[1];
    assert.equal(cutout.fragment.constants.MODE, 2, 'cutout replay at 4x with an equal depth test');
    assert.ok(!cutout.multisample.alphaToCoverageEnabled, 'replay alpha holds depth, not coverage');
    const caster = shadow.findLast((c) => c[0] === 'setPipeline' && isBevel(c[1]))[1];
    assert.equal(caster.fragment.entryPoint, 'bevelCutout');
  } finally {
    renderer.dispose();
  }
});

test('bevel: quads and triangles share one lit shader end; shaders and pipelines are built once, not per frame', async () => {
  const { world, frame, device, renderer, context, camera, STONE, GLASS } = setup({ bevel: voxelBevel(0.2) });
  const modules = [],
    create = device.createShaderModule;
  device.createShaderModule = (d) => (modules.push(d.code), create(d));
  device.createRenderPipeline = () => assert.fail('no synchronous pipeline compile');
  try {
    renderer.addLighting({
      pbr: () => ({ declarations: '', direct: (d) => `(${d})*0.5`, output: (c) => `(${c})*0.75` }),
      bindings: () => [],
    });
    renderer.lightmap = voxelLightmap({
      texture: device.createTexture({ format: 'rgba8unorm' }),
      positions: [16, 16, 1, 17, 16, 1, 17, 17, 1, 16, 17, 1],
      uv: [0, 0, 1, 0, 1, 1, 0, 1],
    });
    world.addChunk(0, 0, 0);
    world.setBlocks([16, 16, 0, STONE, 18, 16, 0, GLASS]);
    await settle(frame, () => renderer.stats.triangles === 2 * CUBE_TRIANGLES && device.groups.length > 0);
    const replay = () =>
      renderer.draw(context, 'ambient', {}, {}, 'all', {
        pass: recorder([]),
        view: new Float32Array(16),
        depthCompare: 'always',
      });
    for (let i = 0; i < 2; i++) {
      replay();
      await new Promise((resolve) => setTimeout(resolve, 2));
      frame();
    }
    replay();
    const built = modules.length,
      groups = device.groups.length;
    for (let i = 0; i < 20; i++) {
      camera.position = [16 + i, 16, -40];
      frame();
      replay();
    }
    assert.equal(modules.length, built, 'no shader module after the first frames');
    assert.equal(device.groups.length, groups, 'bind groups reused');
    const beauty = modules.filter(
      (code) => code.includes('@fragment fn fragment(o:Out') && !code.includes('if(false){'),
    );
    const quads = beauty.find((code) => code.includes('voxelHit')),
      bevel = beauty.find((code) => code.includes('fn vertex(v:In)')),
      end = (code) => code.slice(code.indexOf(' let tc=unpack4x8unorm'));
    assert.ok(quads && bevel);
    assert.equal(end(bevel), end(quads), 'the same surface, sky light, sun and lightmap code');
    assert.ok(end(quads).includes('voxelBaked') && end(quads).includes('*0.5'), 'effects and lightmap in both');
    assert.ok(
      end(quads).includes(
        '*0.75;if(f.settings.w<0.5) {color=select(color*12.92,1.055*pow(color,vec3f(1.0/2.4))-0.055,color>=vec3f(0.0031308));}',
      ),
      'output hook on toDisplay',
    );
  } finally {
    renderer.dispose();
  }
});

// KB-RESTORE-BORROWED1: a plain atlas belongs to the device that made it. After a restore the renderer binds nothing
// of it, draws with live lighting, reports it once, and a new lightmap brings the baked light back; a function atlas
// is made again for the new device with no report.
test('lightmap atlas across a device restore: a plain one is dropped and reported once, a function one is remade', async () => {
  const { renderer, device, frame, world, engine, context, STONE } = setup(),
    errors = [];
  engine.onError = (error) => errors.push(error);
  const positions = [16, 16, 1, 17, 16, 1, 17, 17, 1, 16, 17, 1],
    uv = [0, 0, 1, 0, 1, 1, 0, 1],
    baked = (d) => d.groups.findLast((g) => g.entries.some((e) => e.binding === 8)),
    restore = () => {
      const fresh = fakeDevice();
      engine.gpu = context.device = fresh;
      renderer.onDeviceRestored(engine);
      return fresh;
    };
  try {
    const plain = device.createTexture({ format: 'rgba8unorm', width: 4, height: 4 });
    renderer.lightmap = voxelLightmap({ texture: plain, positions, uv });
    world.addChunk(0, 0, 0);
    world.setBlock(16, 16, 0, blockState(STONE));
    await settle(frame, () => baked(device));
    assert.equal(baked(device).entries.find((e) => e.binding === 8).resource.texture, plain);
    const fresh = restore();
    await settle(frame, () => renderer.stats.chunks === 1 && fresh.groups.length > 0);
    for (let i = 0; i < 3; i++) frame();
    assert.equal(baked(fresh), undefined, 'nothing of the lost atlas is bound on the new device');
    assert.ok(
      fresh.groups.every((g) => g.entries.every((e) => e.resource?.texture !== plain)),
      'the lost texture is never bound',
    );
    const lost = errors.filter((e) => /borrowed-lost/.test(e.message));
    assert.equal(lost.length, 1, 'reported once');
    assert.equal(lost[0].code, 'state');
    assert.match(lost[0].message, /VoxelRenderer lightmap texture lost with the device/);
    assert.equal(plain.destroyed, false, 'borrowed, never destroyed');
    // A new lightmap on the new device brings the baked light back.
    const again = fresh.createTexture({ format: 'rgba8unorm', width: 4, height: 4 });
    renderer.lightmap = voxelLightmap({ texture: again, positions, uv });
    await settle(frame, () => baked(fresh));
    assert.equal(baked(fresh).entries.find((e) => e.binding === 8).resource.texture, again);
    // The function form: called once per device, no report.
    const made = [];
    renderer.lightmap = voxelLightmap({
      texture: (d) => {
        const t = d.createTexture({ format: 'rgba8unorm', width: 4, height: 4 });
        made.push(t);
        return t;
      },
      positions,
      uv,
    });
    await settle(
      frame,
      () => made.length === 1 && baked(fresh)?.entries.find((e) => e.binding === 8).resource.texture === made[0],
    );
    for (let i = 0; i < 3; i++) frame();
    assert.equal(made.length, 1, 'made once per device');
    const third = restore();
    await settle(frame, () => made.length === 2 && baked(third));
    assert.equal(baked(third).entries.find((e) => e.binding === 8).resource.texture, made[1]);
    assert.equal(made[1].destroyed, false);
    assert.equal(errors.filter((e) => /borrowed-lost/.test(e.message)).length, 1, 'no report for the function form');
  } finally {
    renderer.dispose();
  }
});

test('live lightmap binds a copied atlas mapping and can be cleared without owning its texture', async () => {
  const { renderer, device, frame, world, STONE } = setup();
  const texture = device.createTexture({ format: 'rgba8unorm', width: 4, height: 4 });
  try {
    const positions = new Float32Array([16, 16, 1, 17, 16, 1, 17, 17, 1, 16, 17, 1]);
    renderer.lightmap = voxelLightmap({ texture, positions, uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), scale: 2 });
    positions.fill(999);
    world.addChunk(0, 0, 0);
    world.setBlock(16, 16, 0, blockState(STONE));
    await settle(frame, () => device.groups.some((g) => g.entries.some((e) => e.binding === 8)));
    const group = device.groups.findLast((g) => g.entries.some((e) => e.binding === 8));
    assert.equal(group.entries.find((e) => e.binding === 8).resource.texture, texture);
    const charts = new Float32Array(group.entries.find((e) => e.binding === 9).resource.buffer.data);
    assert.equal(charts[1], 2);
    assert.equal(charts[4], 16, 'mapping copied before caller mutation');
    renderer.lightmap = undefined;
    await settle(
      frame,
      () => device.groups.findLast((g) => g.entries[0]?.resource.buffer?.size === 288)?.entries.length === 7,
    );
    assert.equal(texture.destroyed, false);
    const quad = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      uv = [0, 0, 1, 0, 1, 1, 0, 1];
    for (const [atlas, error] of [
      [{ positions: [0, 0, 0], uv: [] }, /quads/],
      [{ positions: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], uv }, /axis-aligned/],
      [{ positions: [...quad, ...quad], uv: [...uv, ...uv] }, /overlap/],
      [{ positions: quad.map((x) => x + 0.5), uv }, /integer/],
      [{ positions: quad, uv: [0, 0, 2, 0, 1, 1, 0, 1] }, /uv/],
      [{ positions: quad, uv, scale: Infinity }, /scale/],
      [{ positions: quad, uv, scale: 1 / Math.PI }, /scale/],
      [{ positions: quad, uv, radiometry: 'lambertian' }, /radiometry/],
    ])
      assert.throws(() => voxelLightmap({ texture, ...atlas }), error);
    assert.throws(() => {
      renderer.lightmap = { texture, positions: quad, uv };
    }, /voxelLightmap/);
  } finally {
    renderer.dispose();
  }
});

test('lightmap: physical irradiance is divided by pi once; every chart is found within 16 probes', async () => {
  const { renderer, device, frame, world, STONE } = setup();
  try {
    const count = 32768,
      positions = new Float32Array(count * 12),
      uv = new Float32Array(count * 8),
      texture = device.createTexture({ format: 'rgba8unorm' });
    for (let q = 0; q < count; q++) {
      const x = q % 256,
        y = q >> 8;
      positions.set([x, y, 1, x + 1, y, 1, x + 1, y + 1, 1, x, y + 1, 1], q * 12);
      uv.set([0, 0, 1, 0, 1, 1, 0, 1], q * 8);
    }
    renderer.lightmap = voxelLightmap({ texture, positions, uv, scale: 12, radiometry: 'physical' });
    world.addChunk(0, 0, 0);
    world.setBlock(16, 16, 0, blockState(STONE));
    await settle(frame, () => device.groups.some((g) => g.entries.some((e) => e.binding === 10)));
    const group = device.groups.findLast((g) => g.entries.some((e) => e.binding === 10)),
      table = new Int32Array(group.entries.find((e) => e.binding === 10).resource.buffer.data),
      charts = new Float32Array(group.entries.find((e) => e.binding === 9).resource.buffer.data),
      mask = charts[2],
      seed = charts[3];
    assert.equal(charts[1], Math.fround(12 / Math.PI));
    const hash = (x, y, z, face) => {
      let h =
        (Math.imul(x, 73856093) ^
          Math.imul(y, 19349663) ^
          Math.imul(z, 83492791) ^
          Math.imul(face, 2654435761) ^
          seed) >>>
        0;
      h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
      h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
      return (h ^ (h >>> 16)) & mask;
    };
    for (let q = 0; q < count; q++) {
      const x = q % 256,
        y = q >> 8,
        start = hash(x, y, 1, 4);
      let found = false;
      for (let probe = 0; probe < 16 && !found; probe++) {
        const i = ((start + probe) & mask) * 4;
        found = table[i] === x && table[i + 1] === y && table[i + 2] === 1 && table[i + 3] === (((q + 1) << 3) | 4);
      }
      assert.ok(found, `chart ${q} found within 16 probes`);
    }
    assert.ok(table.byteLength <= 64 * 1024 * 1024);
  } finally {
    renderer.dispose();
  }
});

// 8b461567e: alpha to coverage with filtered alpha gave every leaf layer the same sample mask, so what stood behind a
// canopy showed at about 50 percent. The cutout edge is sharpened at 0.5.
test('alpha to coverage takes a sharpened cutout edge', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/render.ts', import.meta.url), 'utf8');
  assert.ok(source.includes('(s.base.a-0.5)/max(fwidth(s.base.a),0.0001)+0.5,MODE==2u'));
});

test('VoxelRenderer.dispose leaves the scene the renderer joined, never the active one', () => {
  // Before the fix dispose called engine.removePlugin(name), which acts on the active scene: a renderer attached to a
  // second scene stayed there and a same-name plugin of the active scene was removed instead.
  const { engine, renderer } = setup();
  const own = [],
    active = [];
  engine.sceneOf = (plugin) => (plugin.name === renderer.name ? { removePlugin: (name) => own.push(name) } : undefined);
  engine.removePlugin = (name) => active.push(name);
  renderer.dispose();
  assert.deepEqual({ own, active }, { own: [renderer.name], active: [] });
});

test('BlockTextures.load closes the images it made when another URL fails', async () => {
  let made = 0,
    closed = 0;
  const saved = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => {
    made++;
    return { width: 1, height: 1, close: () => closed++ };
  };
  try {
    const fetch = async (url) =>
      url === 'bad.png'
        ? { ok: false, status: 404 }
        : { ok: true, blob: async () => new Promise((done) => setTimeout(() => done(new Blob()), 5)) };
    await assert.rejects(BlockTextures.load(['a.png', 'bad.png'], { fetch }), { code: 'failed' });
    assert.equal(made, 1);
    assert.equal(closed, 1, 'the bitmap of a.png is closed, not leaked');
  } finally {
    globalThis.createImageBitmap = saved;
  }
});

// GAP-FILM-TIME: the renderer's clock (water waves, voxel motion) moves in the frame update, not in the prepare pass, so
// a seek from @margoengine/cutscene/seek, which runs no pass, replays it: run A takes n + 1 updates, run B replays n
// steps with advanceTime, then takes one update; the clocks are equal, and drawing does not move it.
test('the voxel renderer clock replayed equals a continuous run, and a draw does not move it', () => {
  for (const n of [1, 600, 54000]) {
    const a = setup(),
      b = setup();
    try {
      assert.equal(b.renderer.time, 0, 'a fresh VoxelRenderer starts at 0');
      for (let step = 0; step <= n; step++) a.renderer.onPreUpdate(1 / 60);
      for (let step = 0; step < n; step++) b.renderer.advanceTime(1 / 60);
      b.renderer.onPreUpdate(1 / 60);
      assert.ok(Object.is(b.renderer.time, a.renderer.time));
      if (n === 1) {
        const before = a.renderer.time;
        a.context.delta = 0.5;
        a.frame();
        assert.equal(a.renderer.time, before, 'the prepare pass reads the clock and leaves it');
      }
    } finally {
      a.renderer.dispose();
      b.renderer.dispose();
    }
  }
});
