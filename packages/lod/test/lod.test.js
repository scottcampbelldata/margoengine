import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  Engine,
  TransformStore,
  box,
  PbrMaterial,
} from "../../core/dist/extension.js";
import { GLTFAsset, PBRModel } from "../../gltf/dist/pbr.js";
import { PBRInstances } from "../../gltf/dist/pbr-instancing.js";
import {
  LODSystem,
  Imposter,
  octEncode,
  octDecode,
  frameDirection,
  frameBasis,
  frameMatrix,
  bakeShader,
  leafShade,
  cubicWeights,
  imposterShader,
  imposterLighting,
} from "../dist/index.js";
import { optionalGPU } from "../../../tests/support/optional-gpu.js";
import { checkWGSL } from "../../webgl2-compat/dist/wgsl.js";

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
const clip = (m, p) =>
  [0, 1, 2, 3].map(
    (r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r],
  );
async function plain(capacity = 64) {
  const store = await TransformStore.create(capacity),
    renderer = {
      backend: "webgpu",
      gpu: null,
      live: new Set(),
      add(g) {
        this.live.add(g);
      },
      remove(g) {
        this.live.delete(g);
      },
      render() {},
      dispose() {},
    };
  return new Engine(
    { width: 400, height: 200, clientWidth: 400, clientHeight: 200 },
    store,
    renderer,
    { position: [0, 0, 0.001], target: [0, 0, -1], far: 5000 },
    null,
  );
}
async function gpu(capacity = 64) {
  const h = optionalGPU(),
    device = h.engine.gpu,
    store = await TransformStore.create(capacity),
    counts = { submits: 0, copies: 0, draws: [], passes: 0 },
    uploads = [],
    destroyed = [];
  device.limits.maxTextureDimension2D = 8192;
  const create = device.createTexture;
  device.createTexture = (d) => {
    const t = create(d);
    t.createView = (v = {}) => ({ texture: t, ...v });
    const destroy = t.destroy;
    t.destroy = () => {
      destroyed.push(t);
      destroy.call(t);
    };
    return t;
  };
  const pass = {
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    setBlendConstant() {},
    drawIndexed() {},
    draw(vertices, instances) {
      counts.draws.push([vertices, instances]);
    },
    end() {},
  };
  device.createCommandEncoder = () => ({
    beginRenderPass() {
      counts.passes++;
      return pass;
    },
    // A cut-out base colour map builds its coverage-kept mips in a compute pass (gltf/pbr).
    beginComputePass() {
      return {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      };
    },
    copyBufferToTexture() {},
    copyTextureToTexture() {
      counts.copies++;
    },
    copyTextureToBuffer(source, target) {
      new Uint8Array(target.buffer.data).fill(
        source.texture.format === "rgba16float" ? 2 : 1,
      );
    },
    finish() {
      return {};
    },
  });
  device.queue.submit = () => {
    counts.submits++;
  };
  device.queue.writeTexture = (destination, data) =>
    uploads.push({ destination, data });
  const renderer = {
    backend: "webgpu",
    gpu: device,
    add() {},
    remove() {},
    render() {},
    dispose() {},
  };
  const engine = new Engine(
    { width: 128, height: 96, clientWidth: 128, clientHeight: 96 },
    store,
    renderer,
    { position: [0, 0, 10], target: [0, 0, 0], far: 5000 },
    null,
  );
  const context = {
      ...h.context,
      camera: engine.camera,
      encoder: device.createCommandEncoder(),
    },
    frame = () => {
      counts.draws.length = 0;
      engine.render();
      engine.frameGraph.execute(context);
      return counts.draws.filter((d) => d[0] === 4);
    };
  return {
    h,
    device,
    engine,
    renderer,
    counts,
    uploads,
    destroyed,
    frame,
    close() {
      engine.dispose();
      h.cleanup();
    },
  };
}

test("octahedral atlas maths: round trip, grid poles and folded edges, right-handed bases, view matrices", () => {
  for (let k = 0; k < 500; k++) {
    const d = octDecode(Math.random() * 2 - 1, Math.random() * 2 - 1),
      e = octEncode(d),
      back = octDecode(...e);
    assert.ok(Math.hypot(...d.map((v, i) => v - back[i])) < 1e-9);
  }
  assert.deepEqual(
    frameDirection(2, 2, 5).map((v) => Math.round(v * 1e9) / 1e9),
    [0, 1, 0],
    "grid centre looks down from +y",
  );
  for (const [i, j] of [
    [0, 0],
    [4, 0],
    [0, 4],
    [4, 4],
  ])
    assert.ok(
      Math.abs(frameDirection(i, j, 5)[1] + 1) < 1e-12,
      "corners look up from -y",
    );
  assert.ok(
    Math.hypot(
      ...frameDirection(4, 1, 5).map((v, i) => v - frameDirection(4, 3, 5)[i]),
    ) < 1e-12,
    "the outer edge folds onto itself",
  );
  for (let j = 0; j < 12; j++)
    for (let i = 0; i < 12; i++) {
      const d = frameDirection(i, j, 12),
        [r, u] = frameBasis(d);
      assert.ok(
        Math.abs(dot(r, r) - 1) < 1e-9 &&
          Math.abs(dot(u, u) - 1) < 1e-9 &&
          Math.abs(dot(r, u)) < 1e-9 &&
          Math.abs(dot(r, d)) < 1e-9,
        `orthonormal ${i},${j}`,
      );
      assert.ok(
        Math.hypot(...cross(r, u).map((v, k) => v - d[k])) < 1e-9,
        "right x up = view: no mirrored frames",
      );
      const c = [1, -2, 3],
        m = frameMatrix(d, c, 2);
      assert.ok(
        Math.hypot(...clip(m, c).map((v, k) => v - [0, 0, 0.5, 1][k])) < 1e-6,
      );
      const front = clip(
          m,
          c.map((v, k) => v + 2 * d[k]),
        ),
        side = clip(
          m,
          c.map((v, k) => v + 2 * r[k]),
        );
      assert.ok(
        Math.abs(front[2] - 1) < 1e-6 &&
          Math.abs(side[0] - 1) < 1e-6 &&
          Math.abs(
            clip(
              m,
              c.map((v, k) => v + 2 * u[k]),
            )[1] - 1,
          ) < 1e-6,
      );
    }
  assert.ok(
    Math.abs(frameDirection(0, 6, 13)[0] + 1) < 1e-12,
    "left edge centre looks from -x",
  );
});

test("selection: distance levels with hysteresis toggle Mesh and model-root visibility only on change", async () => {
  const e = await plain(),
    lods = new LODSystem({ hysteresis: 0.2 });
  e.use(lods);
  const anchor = e.createMesh(),
    high = e.createMesh(anchor).setGeometry(box()),
    low = e.createMesh(anchor).setGeometry(box()),
    model = { root: e.createMesh(anchor) };
  anchor.setPosition([0, 0, -10]);
  const lod = lods.add(anchor, [
    { object: high },
    { object: low, distance: 20 },
    { object: model, distance: 50 },
    { object: null, distance: 100 },
  ]);
  assert.equal(lod.level, -1);
  assert.ok(
    !high.visible && !low.visible && !model.root.visible,
    "levels start hidden",
  );
  const at = (z) => {
    e.camera.position = [0, 0, z];
    lods.update();
    return lod.level;
  };
  assert.equal(at(0), 0);
  assert.ok(high.visible && !low.visible);
  assert.equal(at(10.5), 1, "20.5 away: past 20");
  assert.ok(!high.visible && low.visible);
  assert.equal(at(8), 1, "18 away stays coarse: 20 * (1 - 0.2) = 16");
  assert.equal(at(5), 0, "15 away returns");
  assert.equal(at(50), 2);
  assert.ok(model.root.visible && !low.visible);
  assert.equal(at(95), 3);
  assert.ok(!model.root.visible, "null level hides everything");
  let writes = 0;
  const show = lods.show;
  lods.show = function (...args) {
    writes++;
    return show.apply(this, args);
  };
  at(0);
  for (let k = 0; k < 20; k++) at(k % 2 ? 1 : 2);
  assert.equal(writes, 1, "no writes while the level holds");
  lods.bias = 2;
  assert.equal(at(1), 1, "bias 2 doubles distances");
  lods.bias = 1;
  assert.throws(
    () =>
      lods.add(anchor, [
        { object: high },
        { object: low, distance: 5 },
        { object: null, distance: 4 },
      ]),
    /increasing/,
  );
  assert.throws(() => lods.add(anchor, [{ object: {} }]), /Invalid LOD level/);
  assert.throws(
    () => new LODSystem().add(anchor, [{ object: null }]),
    /engine first/,
  );
  lod.remove();
  assert.equal(lod.level, -1);
  assert.equal(lods.size, 0);
  e.dispose();
});

test("geometry levels swap the anchor geometry; hidden keeper meshes keep every batch alive", async () => {
  const e = await plain(),
    lods = new LODSystem();
  e.use(lods);
  const a = box(1, 1, 1),
    b = box(0.5, 0.5, 0.5),
    anchors = [];
  for (let i = 0; i < 4; i++) {
    const m = e.createMesh().setPosition([i * 30, 0, -5]);
    anchors.push(m);
    lods.add(m, [
      { object: a },
      { object: b, distance: 30 },
      { object: null, distance: 80 },
    ]);
  }
  const keepers = [...e.meshes.values()].filter((m) => !anchors.includes(m));
  assert.equal(keepers.length, 2);
  assert.ok(keepers.every((m) => !m.visible && m.geometry));
  lods.update();
  assert.deepEqual(
    anchors.map((m) => m.geometry),
    [a, b, b, null],
  );
  e.camera.position = [90, 0, 0.001];
  e.camera.target = [90, 0, -1];
  lods.update();
  assert.deepEqual(
    anchors.map((m) => m.geometry),
    [null, b, b, a],
  );
  assert.ok(
    e.renderer.live.has(a) && e.renderer.live.has(b),
    "GPU batches survive with no visible user",
  );
  e.render({ culling: false });
  assert.equal(e.stats.visible, 3);
  lods.dispose();
  assert.equal(e.meshes.size, 4, "dispose removes keepers");
  e.dispose();
});

test("screen-size levels follow the bounding radius and world scale", async () => {
  const e = await plain(),
    lods = new LODSystem({ hysteresis: 0 });
  e.use(lods);
  const m = e.createMesh().setPosition([0, 0, -10]),
    g = box(2, 2, 2);
  const lod = lods.add(m, [{ object: g }, { object: null, screen: 0.25 }]),
    r = g.bounds[3],
    t = Math.tan(Math.PI / 6);
  // screen = r / (d tan(fov/2)): the switch is at d = r / (0.25 t).
  const d = r / (0.25 * t);
  m.setPosition([0, 0, -(d * 0.99)]);
  e.store.tick(false);
  lods.update();
  assert.equal(lod.level, 0);
  m.setPosition([0, 0, -(d * 1.01)]);
  e.store.tick(false);
  lods.update();
  assert.equal(lod.level, 1);
  m.setScale([2, 2, 2]);
  e.store.tick(false);
  lods.update();
  assert.equal(lod.level, 0, "twice the size shows detail again");
  assert.throws(
    () =>
      lods.add(m, [{ object: g }, { object: null, screen: 0.5, distance: 3 }]),
    /screen/,
  );
  e.dispose();
});

// Heap growth is measured in a fresh process with --expose-gc: inside the test runner other tests' timers, promises and
// JIT work share the heap and once added 5.9 MB to a window in which selection itself allocates nothing.
const heapProbe = (...args) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--expose-gc",
        fileURLToPath(
          new URL("./support/selection-heap-probe.mjs", import.meta.url),
        ),
        ...args,
      ],
      {
        encoding: "utf8",
        timeout: 120000,
      },
    ),
  );

test("per-frame selection allocates nothing, including level switches, for 3,000 objects", () => {
  const { growth, levels } = heapProbe();
  for (const grown of growth)
    assert.ok(
      grown < 64 * 1024,
      `selection allocated ${grown} bytes over 1000 frames with switches`,
    );
  assert.deepEqual(levels, [0, 1, 2], "all levels in use");
});

test("the allocation probe fails when selection allocates", () => {
  const { growth } = heapProbe("--allocate");
  assert.ok(
    Math.min(...growth) >= 64 * 1024,
    `probe saw only ${growth} bytes from a deliberately allocating loop`,
  );
});

test("bakeShader adds an early return to the gltf/pbr beauty fragment only", () => {
  const code =
    "@fragment fn fragment(i:Out,@builtin(front_facing) front:bool)->@location(0) vec4f {\n  let s=surface(i,front); return x;}\n@fragment fn gbuffer(i:Out,@builtin(front_facing) front:bool)->@location(0) vec4f {\n  let s=surface(i,front);}";
  const out = bakeShader(code, 2);
  assert.match(out, /@group\(2\) @binding\(96\) var<uniform> lod_bake/);
  assert.equal(out.match(/return lod_bake_out/g).length, 1);
  assert.throws(() => bakeShader("fn x(){}", 2), /gltf\/pbr shader/);
});

test('mock GPU: a foliage bake of leafTransmission parts draws the leaf pass and resolves a leaf atlas; it needs foliage', async () => {
  const s = await gpu(),
    { engine, h } = s;
  try {
    const card = box(1, 1, 0.01),
      parts = [
        { geometry: card, material: new PbrMaterial({ doubleSided: true }), leafTransmission: true },
        { geometry: box(0.1, 0.5, 0.1) },
      ],
      imposter = Imposter.bake(engine, parts, { foliage: true, frames: 4, frameSize: 16 });
    assert.equal(imposter.leafy, true);
    const resolve = h.pipelines.find((p) => p.fragment?.module.code.includes('var leafView:texture_2d<f32>;'));
    assert.ok(resolve, 'the resolve reads the leaf pass');
    assert.deepEqual(
      resolve.fragment.targets.map((t) => t.format),
      ['rgba8unorm-srgb', 'rgba16float', 'rgba8unorm-srgb', 'rgba8unorm'],
    );
    assert.doesNotThrow(() => checkWGSL(resolve.fragment.module.code));
    // The leaf part's second texture coordinates hold 1 (float 14 of each 80-byte vertex), the other part's 0.
    const vertices = h.resources.filter((b) => b.data && b.size % 80 === 0).map((b) => new Float32Array(b.data));
    assert.ok(
      vertices.some((v) => v[14] === 1) && vertices.some((v) => v.length >= 20 && v[14] === 0 && v[19] === 1),
      'marked',
    );
    imposter.dispose();
    assert.equal(Imposter.bake(engine, [parts[1]], { foliage: true, frames: 4, frameSize: 16 }).leafy, false);
    assert.throws(() => Imposter.bake(engine, parts, { frames: 4, frameSize: 16 }), RangeError);
    assert.throws(() => Imposter.bake(engine, [{ ...parts[0], leafTransmission: 1 }], { foliage: true }), TypeError);
  } finally {
    s.dispose?.();
  }
});

test("mock GPU: parts with a base colour map bake through a MASK material that samples the map (handoff 87 gap A)", async () => {
  const s = await gpu(),
    { engine, counts, uploads } = s;
  try {
    const before = engine.meshes.size,
      card = box(2, 2, 2),
      count = card.vertices.length / 6,
      uvs = Array.from({ length: count * 2 }, (_, i) => (i % 3) / 2),
      // A 2 x 1 map: the left texel cut, the right kept.
      baseColor = {
        width: 2,
        height: 1,
        data: new Uint8Array([60, 140, 50, 0, 60, 140, 50, 255]),
      },
      imposter = Imposter.bake(
        engine,
        [
          { geometry: box(1, 1, 1), material: new PbrMaterial({ color: "#804020" }) },
          { geometry: card, uvs, baseColor, alphaCutoff: 0.5 },
        ],
        { frames: 4, frameSize: 32 },
      );
    // 16 views, the atlas mipmaps and the cut map's coverage-kept mips (gltf/pbr MASK).
    assert.equal(counts.submits, 16 + 1 + 1, "one submit per view, the atlas mips and the map's coverage mips");
    assert.equal(engine.meshes.size, before, "temporary core model disposed");
    assert.equal(imposter.shading, "core");
    const map = uploads.filter(
      (u) =>
        u.destination.texture.width === 2 &&
        u.destination.texture.height === 1 &&
        u.destination.texture.format === "rgba8unorm-srgb",
    );
    assert.ok(map.length >= 1, "the base colour map uploads as an sRGB texture");
    assert.equal(new Uint8Array(map[0].data.buffer ?? map[0].data)[3], 0, "its cut texel keeps alpha 0");
    assert.throws(
      () => Imposter.bake(engine, [{ geometry: card, baseColor }], { frames: 4, frameSize: 32 }),
      /needs uvs/,
    );
    imposter.dispose();
  } finally {
    s.close();
  }
});

test("mock GPU: bake renders every view through gltf/pbr, restores the source, draws imposters in one instanced call per atlas", async () => {
  const s = await gpu(),
    { engine, device, counts } = s;
  try {
    const before = engine.meshes.size,
      imposter = Imposter.bake(engine, box(2, 2, 2), {
        frames: 4,
        frameSize: 32,
        material: new PbrMaterial({ color: "#ff0000" }),
      });
    assert.equal(counts.submits, 16 + 1, "one submit per view plus mipmaps");
    assert.equal(counts.copies, 32, "albedo and normal per view");
    // KB-LOD-BINARYHOLES1: the views rendered straight into the atlas, so a texel no surface covered kept the clear
    // depth, the centre plane; a one-sample resolve now keeps every drawn texel and fills a hole's depth.
    const binary = s.h.pipelines.find((p) =>
      p.vertex?.module?.code?.includes(
        "if(out.albedo.a>0.0){out.normal=textureLoad(normal,o,0);return out;}",
      ),
    );
    assert.ok(binary, "a binary bake resolves its views");
    assert.equal(binary.fragment.targets.length, 2, "albedo and normal");
    assert.match(
      binary.vertex.module.code,
      /zs\+=textureLoad\(normal,t,0\)\.z;ks\+=1\.0;[\s\S]*?out\.normal=vec4f\(0\.0,0\.0,zs\/max\(ks,1\.0\),0\.0\)/,
      "a hole takes its covered neighbours' mean depth",
    );
    assert.equal(engine.meshes.size, before, "temporary core model disposed");
    assert.equal(imposter.shading, "core");
    assert.ok(
      Math.abs(imposter.radius - Math.sqrt(3) * 1.01) < 1e-6 &&
        imposter.center.every((v) => Math.abs(v) < 1e-9),
    );
    const baked = s.h.pipelines.filter((p) =>
      p.vertex?.module?.code?.includes("lod_bake_out"),
    );
    assert.deepEqual(
      [...new Set(baked.map((p) => p.fragment.targets[0].format))].sort(),
      ["rgba16float", "rgba8unorm-srgb"],
    );
    assert.equal(imposter.color.width, 128);
    assert.equal(imposter.color.mipLevelCount, 3);
    assert.equal(imposter.normal.format, "rgba16float");

    // A gltf/pbr source is baked in its root's space and left exactly as it was.
    const doc = {
      asset: { version: "2.0" },
      nodes: [{ mesh: 0, translation: [1, 0, 0] }],
      meshes: [{ primitives: [{ material: 0 }] }],
      materials: [{}],
    };
    const v = new Float32Array(60);
    for (const [k, p] of [
      [0, [0, 0, 0]],
      [1, [1, 0, 0]],
      [2, [0, 1, 0]],
    ]) {
      v.set(p, k * 20);
      v[k * 20 + 3] = 1;
      v[k * 20 + 6] = 1;
      v.fill(1, k * 20 + 16, k * 20 + 20);
    }
    const model = new PBRModel(
      engine,
      new GLTFAsset(doc, []),
      [],
      [[{ vertices: v, indices: new Uint32Array([0, 1, 2]) }]],
    );
    engine.use(model);
    const parent = engine.createMesh();
    model.root.setParent(parent).setPosition([5, 6, 7]);
    model.root.visible = false;
    const fromModel = Imposter.bake(engine, model, {
      frames: 4,
      frameSize: 16,
    });
    assert.equal(fromModel.shading, "gltf");
    assert.ok(
      Math.abs(fromModel.center[0] - 1.5) < 1e-6,
      "root-space bounds include the node translation, not the root position",
    );
    assert.deepEqual(
      [model.root.position.x, model.root.position.y, model.root.position.z],
      [5, 6, 7],
    );
    assert.equal(model.root.visible, false);
    assert.equal(engine.store.parents[model.root.id], parent.id);

    const lods = new LODSystem();
    engine.use(lods);
    const anchors = [
      [0, 0, -100],
      [3, 0, -100],
      [0, 0, 500],
    ].map((p) => engine.createMesh().setPosition(p));
    for (const a of anchors)
      lods.add(a, [{ object: box() }, { object: imposter, distance: 50 }]);
    s.frame();
    assert.deepEqual(
      counts.draws,
      [[4, 2]],
      "one strip draw, behind-camera instance culled",
    );
    anchors[0].visible = false;
    assert.deepEqual(s.frame(), [[4, 1]], "a hidden anchor hides its imposter");
    anchors[0].visible = true;
    engine.camera.position = [0, 0, -95];
    s.frame();
    assert.deepEqual(counts.draws, [[4, 1]]);
    lods.add(engine.createMesh().setPosition([0, 0, 300]), [
      { object: null },
      { object: fromModel, distance: 1 },
    ]);
    s.frame();
    assert.equal(counts.draws.length, 2, "one draw per atlas");

    const data = await imposter.export();
    assert.equal(data.color.length, 128 * 128 * 4);
    assert.equal(data.normal.length, 128 * 128 * 4);
    assert.equal(data.color[0], 1);
    assert.equal(data.normal[0], 0x0202);
    const restored = Imposter.fromData(engine, data);
    assert.ok(
      s.uploads.some((u) => u.data === data.color) &&
        s.uploads.some((u) => u.data === data.normal),
    );
    assert.equal(restored.radius, imposter.radius);
    assert.throws(
      () => Imposter.fromData(engine, { ...data, color: new Uint8Array(4) }),
      /Invalid imposter data/,
    );
    assert.throws(
      () => Imposter.bake(engine, box(), { frames: 3 }),
      RangeError,
    );

    // Device restore: the atlas rebuilds on the next frame on the new device.
    const old = imposter.color,
      next = optionalGPU().engine.gpu;
    Object.assign(next, {
      limits: device.limits,
      createTexture: device.createTexture,
      createCommandEncoder: device.createCommandEncoder,
      queue: device.queue,
    });
    s.renderer.gpu = next;
    lods.onDeviceRestored(engine);
    const drawn = s.frame();
    assert.ok(
      s.destroyed.includes(old) &&
        imposter.color !== old &&
        imposter.device === next,
      "re-baked on the restored device",
    );
    assert.deepEqual(drawn, [
      [4, 1],
      [4, 1],
    ]);
    model.destroy();
    s.renderer.gpu = device;
    lods.onDeviceRestored(engine);
    assert.equal(
      s.frame().length,
      1,
      "source gone: that atlas skips, others draw",
    );

    lods.dispose();
    imposter.dispose();
    assert.ok(
      s.destroyed.includes(imposter.color ?? old) ||
        imposter.color === undefined,
    );
    assert.equal(imposter.ready(), false);
  } finally {
    s.close();
  }
});

test("screen-size levels follow orthographic zoom, not camera distance", async () => {
  const { CameraProjection } = await import("../../cameras/dist/index.js");
  const e = await plain(),
    projection = new CameraProjection(),
    lods = new LODSystem({ hysteresis: 0 });
  e.use(projection);
  e.use(lods);
  const m = e.createMesh().setPosition([0, 0, -10]),
    g = box(2, 2, 2),
    lod = lods.add(m, [{ object: g }, { object: null, screen: 0.25 }]),
    r = g.bounds[3];
  // Orthographic: screen = r / (height / 2), independent of distance. The switch is at height = 2r / 0.25.
  const switchHeight = (2 * r) / 0.25;
  projection.height = switchHeight * 0.99;
  e.render();
  lods.update();
  assert.equal(lod.level, 0, "zoomed in shows detail");
  projection.height = switchHeight * 1.01;
  e.render();
  lods.update();
  assert.equal(lod.level, 1, "zoomed out switches");
  m.setPosition([0, 0, -1000]);
  projection.height = switchHeight * 0.99;
  e.render();
  lods.update();
  assert.equal(lod.level, 0, "distance does not matter in orthographic");
  e.dispose();
});

test("pick proxies: imposter levels expose their bounding sphere; the bvh Raycaster hits them approximately", async () => {
  const { Raycaster } = await import("../../bvh/dist/index.js");
  const s = await gpu();
  try {
    const { engine } = s,
      imposter = Imposter.bake(engine, box(2, 2, 2), {
        frames: 4,
        frameSize: 16,
      }),
      lods = new LODSystem();
    engine.use(lods);
    const doc = {
        asset: { version: "2.0" },
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ material: 0 }] }],
        materials: [{}],
      },
      v = new Float32Array(60);
    for (const [k, p] of [
      [0, [-1, -1, 0]],
      [1, [1, -1, 0]],
      [2, [0, 1, 0]],
    ]) {
      v.set(p, k * 20);
      v[k * 20 + 3] = 1;
      v[k * 20 + 6] = 1;
      v.fill(1, k * 20 + 16, k * 20 + 20);
    }
    const anchor = engine
        .createMesh()
        .setPosition([0, 0, -30])
        .setScale([3, 3, 3]),
      model = new PBRModel(
        engine,
        new GLTFAsset(doc, []),
        [],
        [[{ vertices: v, indices: new Uint32Array([0, 1, 2]) }]],
      );
    engine.use(model);
    model.root.setParent(anchor);
    const lod = lods.add(anchor, [
        { object: model },
        { object: imposter, distance: 20 },
      ]),
      other = engine.createMesh().setPosition([10, 0, -30]),
      second = lods.add(other, [
        { object: box() },
        { object: imposter, distance: 20 },
      ]);
    const raycaster = new Raycaster();
    engine.camera.position = [0, 0, 10];
    lods.update();
    assert.equal(lod.level, 1);
    assert.equal(second.level, 1);
    const proxies = lods.pickProxies();
    const same = (a, b) =>
      a.length === b.length && a.every((x, i) => x === b[i]);
    assert.ok(same(proxies, [lod, second]));
    assert.ok(lods.pickProxies() === proxies, "one reused array");
    assert.ok(lod.model === model && second.model === null);
    assert.deepEqual([...lod.sphere], [...imposter.center, imposter.radius]);
    assert.deepEqual([...second.sphere], [...lod.sphere]);
    // Imposter level: no triangles anywhere, so the hit comes from the sphere (radius ~1.75 scaled by 3) and names the anchor and model.
    let [hit] = raycaster.set([0, 0, 10], [0, 0, -1]).intersectEngine(engine);
    assert.ok(
      hit.approximate && hit.mesh === anchor && hit.model === model,
      "approximate imposter hit",
    );
    assert.ok(
      Math.abs(hit.distance - (40 - 3 * imposter.radius)) < 1e-4,
      `${hit.distance}`,
    );
    assert.ok(
      raycaster.set([10, 0, 10], [0, 0, -1]).intersectEngine(engine)[0]
        ?.mesh === other,
      "second anchor, unscaled",
    );
    assert.ok(
      raycaster.set([0, 0, 10], [0, 0, -1]).intersectObjects(engine, [model])[0]
        ?.mesh === anchor,
      "model selects its LOD proxy",
    );
    // Full detail: the model's own triangle, exact, and no proxy.
    engine.camera.position = [0, 0, -15];
    lods.update();
    assert.equal(lod.level, 0);
    assert.ok(
      same(lods.pickProxies(), [second]),
      "only the far object stays an imposter",
    );
    [hit] = raycaster.set([0, 0, -15], [0, 0, -1]).intersectEngine(engine);
    assert.ok(
      hit &&
        !hit.approximate &&
        hit.model === model &&
        hit.primitive === model.primitives[0] &&
        Math.abs(hit.distance - 15) < 1e-4,
    );
    lod.remove();
    engine.camera.position = [0, 0, 10];
    lods.update();
    assert.ok(same(lods.pickProxies(), [second]));
    lods.dispose();
    assert.equal(lods.pickProxies().length, 0);
    imposter.dispose();
  } finally {
    s.close();
  }
});

test("mock GPU: a Mesh with children bakes its visible subtree in its own space (CAD subassembly) and is left as it was", async () => {
  const s = await gpu(),
    { engine, counts } = s;
  try {
    const red = new PbrMaterial({ color: "#ff0000" }),
      blue = new PbrMaterial({ color: "#0000ff" }),
      root = engine.createMesh().setPosition([5, 6, 7]).setRotation([0, 1, 0]);
    engine
      .createMesh(root)
      .setGeometry(box(2, 2, 2))
      .setMaterial(red)
      .setPosition([3, 0, 0]);
    const b = engine
      .createMesh(root)
      .setGeometry(box(2, 2, 2))
      .setMaterial(blue)
      .setPosition([-3, 0, 0]);
    b.visible = false;
    engine.render();
    const before = engine.meshes.size,
      submits = counts.submits;
    const one = Imposter.bake(engine, root, { frames: 4, frameSize: 16 });
    assert.ok(
      Math.abs(one.center[0] - 3) < 1e-6 &&
        Math.abs(one.center[1]) < 1e-6 &&
        Math.abs(one.radius - Math.sqrt(3) * 1.01) < 1e-5,
      "hidden part skipped, centre in the root frame",
    );
    assert.equal(counts.submits - submits, 16 + 1);
    assert.equal(engine.meshes.size, before, "temporary model disposed");
    assert.equal(one.shading, "core");
    assert.deepEqual(
      [root.position.x, root.position.y, root.position.z],
      [5, 6, 7],
    );
    assert.equal(engine.store.parents[root.id], -1);
    assert.equal(b.visible, false);
    b.visible = true;
    engine.render();
    const both = Imposter.bake(engine, root, { frames: 4, frameSize: 16 });
    assert.ok(
      both.center.every((v) => Math.abs(v) < 1e-6) &&
        Math.abs(both.radius - Math.sqrt(18) * 1.01) < 1e-5,
      "both parts, the root rotation not baked in",
    );
    assert.throws(
      () => Imposter.bake(engine, engine.createMesh()),
      /needs a geometry/,
    );
    one.dispose();
    both.dispose();
  } finally {
    s.close();
  }
});

test("mock GPU: a foliage bake renders each view 4 times larger, resolves it with the mean n_y^2, lays the views hemi-octahedrally and keeps it all through export", async () => {
  const s = await gpu(),
    { engine, counts } = s;
  try {
    const textures = [];
    const create = s.device.createTexture;
    s.device.createTexture = (d) => {
      const t = create(d);
      textures.push(t);
      return t;
    };
    const imposter = Imposter.bake(engine, box(2, 2, 2), {
      frames: 4,
      frameSize: 32,
      foliage: true,
    });
    assert.deepEqual(
      [imposter.samples, imposter.hemisphere, imposter.parallaxSteps],
      [4, true, 4],
      "foliage defaults",
    );
    assert.equal(
      counts.copies,
      64,
      "albedo, normal, the n_y^2 and the max(0, n_y) targets per view",
    );
    assert.equal(
      counts.submits,
      16 + 2,
      "one submit per view plus the colour and n_y^2 mipmaps",
    );
    assert.ok(
      textures.some((t) => t.width === 128 && t.format === "depth32float"),
      "each view renders at frameSize times samples",
    );
    assert.equal(
      imposter.glow.width,
      128,
      "the n_y^2 atlas is full size without emissive",
    );
    const resolver = s.h.pipelines.find((p) =>
      p.vertex?.module?.code?.includes("yy/max(k,1.0)"),
    );
    assert.ok(resolver, "the resolve writes the mean n_y^2");
    assert.equal(resolver.fragment.targets.length, 3);
    // KB-LOD-OCTFOLIAGE1, high sun: the third moment, the mean max(0, n_y), resolved into an R8 atlas the draw reads,
    // in a pass of its own (with a leaf atlas the soft resolve's targets take WebGPU's 32 bytes a sample).
    const up = s.h.pipelines.find((p) =>
      p.vertex?.module?.code?.includes(
        "up+=max(lod_decode(textureLoad(normal,t,0).xy).y,0.0);k+=1.0;",
      ),
    );
    assert.ok(up, "the third moment's resolve");
    assert.deepEqual(
      up.fragment.targets.map((target) => target.format),
      ["r8unorm"],
    );
    assert.doesNotThrow(() => checkWGSL(up.vertex.module.code));
    assert.equal(imposter.up.width, 128, "the max(0, n_y) atlas is full size");
    assert.match(
      resolver.vertex.module.code,
      /z\/k/,
      "the resolve keeps the mean depth",
    );
    // KB-LOD-OCTFOLIAGE1: an empty texel's depth was the centre plane's (0), so a parallax step beside a lone leaf
    // jumped back to the centre; it now takes its 8 neighbours' covered subsamples' mean depth.
    assert.match(
      resolver.vertex.module.code,
      /if\(k<0\.5\)\{[\s\S]*?zs\+=textureLoad\(normal,t,0\)\.z;ks\+=1\.0;[\s\S]*?out\.normal=vec4f\(0\.0,0\.0,zs\/max\(ks,1\.0\),0\.0\)/,
      "an empty texel takes its neighbours' mean depth",
    );
    const look = new Float32Array(imposter.uniform.data, 32, 4);
    assert.deepEqual(
      [...look],
      [1, 1, 1, 4],
      "soft, foliage, hemisphere, four parallax steps",
    );
    for (let j = 0; j < 5; j++)
      for (let i = 0; i < 5; i++)
        assert.ok(
          frameDirection(i, j, 5, true)[1] >= 0,
          "hemi views never look from below",
        );
    assert.deepEqual(
      frameDirection(2, 2, 5, true).map((v) => Math.round(v * 1e9) / 1e9),
      [0, 1, 0],
    );
    assert.deepEqual(
      frameDirection(0, 0, 5, true).map((v) => Math.round(v * 1e9) / 1e9),
      [-1, 0, 0],
    );
    const data = await imposter.export();
    assert.deepEqual(
      [data.foliage, data.hemisphere, data.parallaxSteps, data.samples],
      [true, true, 4, 4],
    );
    assert.equal(
      data.emissive.length,
      128 * 128 * 4,
      "the n_y^2 atlas is exported",
    );
    const back = Imposter.fromData(engine, data);
    assert.deepEqual(
      [back.foliage, back.hemisphere, back.parallaxSteps, back.samples],
      [true, true, 4, 4],
    );
    assert.deepEqual(
      [...new Float32Array(back.uniform.data, 32, 4)],
      [1, 1, 1, 4],
    );
    assert.throws(
      () => Imposter.fromData(engine, { ...data, emissive: undefined }),
      /Invalid imposter data/,
    );
    assert.throws(
      () => Imposter.fromData(engine, { ...data, parallaxSteps: 9 }),
      /Invalid imposter data/,
    );
    for (const parallaxSteps of [0, 9, 1.5])
      assert.throws(
        () =>
          Imposter.bake(engine, box(), {
            frames: 4,
            frameSize: 16,
            parallaxSteps,
          }),
        /parallaxSteps/,
      );
    const plainBake = Imposter.bake(engine, box(), {
      frames: 4,
      frameSize: 16,
    });
    assert.deepEqual(
      [...new Float32Array(plainBake.uniform.data, 32, 4)],
      [0, 0, 0, 1],
      "defaults unchanged",
    );
    assert.equal(plainBake.glow.width, 1);
  } finally {
    s.close();
  }
});

test("leafShade: the clamped cosine for one normal, the two moments for a spread lobe", () => {
  for (const c of [-0.5, 0, 0.3, 0.8, 1]) {
    const l = [Math.sqrt(1 - c * c), c, 0];
    assert.ok(
      Math.abs(leafShade([0, 1, 0], 1, l) - Math.max(0, c)) < 2e-3,
      `r 1 at cosine ${c}`,
    );
  }
  assert.ok(
    Math.abs(leafShade([0, 0, 0], 1 / 3, [0, 1, 0]) - 0.23) < 0.005,
    "normals spread evenly",
  );
  // Normals split evenly between straight up and level along x: under an overhead sun the mean of max(0, n_y) is 1/2,
  // where a Lambert of the mean direction reads 0.71.
  const half = leafShade([0.5, 0.5, 0], 0.5, [0, 1, 0]);
  assert.ok(Math.abs(half - 0.5) < 0.05, `two-direction lobe ${half}`);
  // KB-LOD-OCTFOLIAGE1, high sun: with the third moment, the mean max(0, n_y), an overhead sun reads it exactly and a
  // level sun reads the two moments alone. Normals half straight up, half straight down: the Gaussian's 0.40 against
  // the true 1/2.
  const split = [0, 0, 0],
    up = 0.5;
  assert.ok(Math.abs(leafShade(split, 1, [0, 1, 0]) - 0.399) < 0.005, "the Gaussian alone");
  assert.ok(Math.abs(leafShade(split, 1, [0, 1, 0], up) - up) < 1e-9, "exact overhead");
  assert.equal(leafShade(split, 1, [1, 0, 0], up), leafShade(split, 1, [1, 0, 0]), "the two moments at the horizon");
  const raised = [Math.SQRT1_2, Math.SQRT1_2, 0];
  assert.ok(
    Math.abs(leafShade(split, 1, raised, up) - (leafShade(split, 1, raised) + (up - leafShade(split, 1, [0, 1, 0])) / 2)) <
      1e-9,
    "the error under an overhead sun weighted by l_y^2 between",
  );
});

test("cubicWeights: Catmull-Rom interpolates and adds no blur; a soft imposter's coverage reads it", () => {
  for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9]) {
    const w = cubicWeights(t),
      sum = w.reduce((a, b) => a + b, 0),
      first = w.reduce((a, b, i) => a + b * (i - 1 - t), 0),
      second = w.reduce((a, b, i) => a + b * (i - 1 - t) ** 2, 0);
    assert.ok(Math.abs(sum - 1) < 1e-12, `weights sum to 1 at ${t}`);
    assert.ok(Math.abs(first) < 1e-12, `a line is reproduced at ${t}`);
    assert.ok(Math.abs(second) < 1e-12, `no second moment (no blur) at ${t}`);
  }
  assert.deepEqual(cubicWeights(0).map((w) => w + 0), [0, 1, 0, 0], "interpolating");
  // KB-LOD-OCTFOLIAGE1: the bilinear tent over texels that are box means already spread a soft bake's crown a texel
  // past its outline; its coverage is the Catmull-Rom alpha, colour and depth keep the bilinear sample.
  assert.match(
    imposterShader,
    /let coverage=select\([^;]*,cover,soft\);/,
    "a soft bake's coverage is the cubic one",
  );
  assert.match(
    imposterShader,
    /cover\+=weights\[k\]\*cv;/,
    "each view adds its weighted cubic coverage",
  );
});

test("mock GPU: a gltf/pbr bake bounds every one of a primitive's own instances, not only its node (KB-LOD-BAKEINSTANCES1)", async () => {
  const s = await gpu(),
    { engine } = s;
  try {
    const doc = {
      asset: { version: "2.0" },
      nodes: [{ mesh: 0, translation: [1, 0, 0] }],
      meshes: [{ primitives: [{ material: 0 }] }],
      materials: [{}],
    };
    const v = new Float32Array(60);
    for (const [k, p] of [
      [0, [0, 0, 0]],
      [1, [1, 0, 0]],
      [2, [0, 1, 0]],
    ]) {
      v.set(p, k * 20);
      v[k * 20 + 3] = 1;
      v[k * 20 + 6] = 1;
      v.fill(1, k * 20 + 16, k * 20 + 20);
    }
    const model = new PBRModel(engine, new GLTFAsset(doc, []), [], [[{ vertices: v, indices: new Uint32Array([0, 1, 2]) }]]);
    engine.use(model);
    // Two copies in the node's space: at its origin and 10 along x (scaled by 2).
    const copies = new PBRInstances(2);
    copies.setMatrixAt(1, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 0, 0, 1]);
    model.primitives[0].instances = copies;
    const imposter = Imposter.bake(engine, model, { frames: 4, frameSize: 16 });
    // x spans node 1 + [0, 1] and node 1 + 10 + [0, 2]: 1 to 13, so the centre is 7; y spans 0 to 2.
    assert.ok(Math.abs(imposter.center[0] - 7) < 1e-6, `centre x ${imposter.center[0]}`);
    assert.ok(Math.abs(imposter.center[1] - 1) < 1e-6, `centre y ${imposter.center[1]}`);
    // The farthest point from (7, 1, 0) is the first copy's (1, 0, 0) or the second's (13, 0, 0) corner: hypot(6, 1).
    assert.ok(Math.abs(imposter.radius - Math.hypot(6, 1) * 1.01) < 1e-5, `radius ${imposter.radius}`);
    assert.equal(model.primitives[0].instances, copies, "the model keeps its instances");
    imposter.dispose();
  } finally {
    s.close();
  }
});

test("imposterLighting puts the effects' direct hooks into lod's imposter shader or a strip built on it", () => {
  const effect = {
    pbr: (group) => ({
      declarations: `@group(${group}) @binding(0) var<uniform> fakeShadow:vec4f;`,
      direct: (direct) => `${direct}*fakeShadow.x*select(0.0,1.0,dot(s.n,i.position)>0.0)`,
    }),
    bindings: () => [],
  };
  assert.equal(imposterLighting([]), imposterShader, "no effect: the shader as it is");
  assert.equal(imposterLighting([{ pbr: () => undefined, bindings: () => [] }]), imposterShader);
  const lit = imposterLighting([effect]);
  assert.ok(lit.startsWith("@group(1) @binding(0) var<uniform> fakeShadow:vec4f;"), "declarations at group 1");
  assert.ok(lit.includes("direct=direct*fakeShadow.x*select(0.0,1.0,dot(nn,world)>0.0);"), "names of the imposter's fragment");
  assert.doesNotThrow(() => checkWGSL(lit));
  const strip = "// a strip\n" + imposterShader;
  assert.ok(imposterLighting([effect], strip).includes("// a strip\n"));
  assert.throws(() => imposterLighting([effect], "fn f(){}"), TypeError);
});
