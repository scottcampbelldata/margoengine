import { EngineKernel } from '/packages/core/dist/index.js';
import { Environment } from '/packages/environment/dist/index.js';
import { cylinderGeometry } from '/packages/geometry/dist/index.js';
import { roundedBoxGeometry } from '/packages/geometry/dist/extras.js';
import { createMesh, Material } from '/packages/materials/dist/index.js';
import { BubbleSolver, PARCEL_WORDS } from '/packages/physics/dist/bubbles.js';
import { PhysicsWorld } from '/packages/physics/dist/world.js';
import { Bloom } from '/packages/post/dist/bloom.js';
import { PostStack } from '/packages/post/dist/stack.js';
import { SeaBubbleLight } from '/packages/water/dist/foam-surface.js';
import { Water } from '/packages/water/dist/index.js';
import { waitForPipelines } from '/scripts/support/gpu-ready.js';

const width = 704;
const height = 416;
const fps = 60;
const depth = 1.42;
const size = [5.8, 3.35];
const shot = [width, height];
const lights = [13.3, 13.7, 14.1, 0.03];
const stations = [
  { x: -0.94, y: -0.25, z: 0.23 },
  { x: 0.91, y: -0.79, z: 0.23 },
];

// Benchtop air-stone and optical trap, inspired by the GRIIDC diffuser archive 10.7266/2A2VPRM4. This shot uses
// its own dimensions and no recorded frames or plume measurements. The two live chambers share one exposure.
function placeBasin(engine) {
  const meshes = [];
  const materials = [];
  const mat = (color, roughness, metalness = 0) => {
    const material = new Material({ color, roughness, metalness });
    materials.push(material);
    return material;
  };
  const liner = mat('#131a20', 0.96);
  const rim = mat('#3a5461', 0.42, 0.58);
  const steel = mat('#a9b8b9', 0.36, 0.74);
  const enamel = mat('#b8843d', 0.67);
  const ceramic = mat('#728087', 0.86);
  const lab = mat('#35434c', 0.88);
  function put(name, geometry, material, at) {
    const mesh = createMesh(engine, geometry, material);
    mesh.root.name = name;
    mesh.root.setPosition(at);
    meshes.push(mesh);
    return mesh.root;
  }
  const box = (name, at, dims, material, bevel = 0.017) =>
    put(name, roundedBoxGeometry(...dims, 2, bevel), material, at);
  const round = (name, at, radius, length, material) =>
    put(name, cylinderGeometry(radius, radius, length, 20), material, at);
  box('Optics lab slab', [0, -1.64, 0], [16, 0.18, 13], lab);
  box('Matte basin floor', [0, -depth - 0.04, 0], [size[0] + 0.33, 0.08, size[1] + 0.33], liner);
  for (const side of [-1, 1]) {
    const x = (size[0] / 2 + 0.07) * side;
    const z = (size[1] / 2 + 0.07) * side;
    box('Anodized chamber sidewall', [x, -0.65, 0], [0.18, 1.55, size[1] + 0.32], rim);
    box('Welded chamber wall', [0, -0.65, z], [size[0] + 0.18, 1.55, 0.18], rim);
    box('Steel sidewall cap', [x, 0.14, 0], [0.24, 0.058, size[1] + 0.37], steel, 0.011);
    box('Front and rear steel edge', [0, 0.14, z], [size[0] + 0.17, 0.058, 0.24], steel, 0.011);
  }
  for (let i = 0; i <= 12; i++) {
    const x = -2.4 + 0.4 * i;
    box('Bridge gauge witness mark', [x, 0.17, -1.745], [0.017, 0.004, i % 3 ? 0.07 : 0.13], enamel, 0.001);
  }
  for (const { x, y, z } of stations) {
    round('Diffuser standpipe flange', [x, -depth + 0.039, z], 0.155, 0.06, rim);
    round('Diffuser gas standpipe', [x, (y - depth) / 2 - 0.1, z], 0.049, depth + y - 0.2, steel);
    round('Perforated ceramic air head', [x, y - 0.205, z], 0.22, 0.055, ceramic);
    round('Valve collar', [x, y - 0.245, z], 0.109, 0.025, enamel);
    box('Instrument bay mounting plate', [x, 0.19, -1.64], [0.44, 0.066, 0.42], rim);
    round('Control valve collar', [x, 0.243, -1.64], 0.105, 0.06, steel);
    box('Valve handle', [x, 0.28, -1.64], [0.26, 0.041, 0.049], enamel, 0.008);
  }
  const shutter = box('Submerged opaque instrument baffle', [0, -0.061, 0], [4.75, 0.036, 2.65], liner);
  shutter.visible = false;
  return {
    shutter,
    dispose() {
      for (const mesh of meshes) mesh.dispose();
      for (const material of materials) material.dispose();
    },
  };
}

// Exact slab using the same WGSL that the Water pass compiles. The two oracle paths differ only by an opaque end
// distance. Its expected phase amplitude is the normal-incidence Fresnel identity, with no measured constants fitted.
async function probeOptics(device, shader) {
  const begin = shader.indexOf('struct BubbleGrid');
  const end = shader.indexOf('struct Result', begin);
  if (begin < 0 || end < 0) throw new Error('The film must probe the installed Water bubble optics.');
  const code = shader
    .slice(begin, end)
    .replace(/@binding\(\d+\) var<uniform> bubbleGrid/, '@binding(0) var<uniform> bubbleGrid')
    .replace(/@binding\(\d+\) var bubbleExtinction/, '@binding(1) var bubbleExtinction');
  const tex = device.createTexture({
    size: [2, 2, 2],
    dimension: '3d',
    format: 'r32float',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
  });
  const grid = device.createBuffer({ size: 32, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
  const values = device.createBuffer({ size: 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: 48, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    device.queue.writeBuffer(grid, 0, new Float32Array([-0.5, -1, -0.5, 0.5, 1, 0, 0, 0]));
    device.queue.writeTexture(
      { texture: tex },
      new Float32Array(8).fill(0.6),
      { bytesPerRow: 8, rowsPerImage: 2 },
      [2, 2, 2],
    );
    const module = device.createShaderModule({
      code: `${code}
      fn waterLoops(n:u32)->u32 {return n;}
      fn waterShadow(p:vec3f)->f32 {return 1.0;}
      @group(0) @binding(2) var<storage,read_write> values:array<vec4f>;
      @compute @workgroup_size(1) fn sampleSlab() {
       let n=vec3f(0,1,0);
       values[0]=bubbleOptics(vec3f(0),n,n,0.4,vec3f(0),vec3f(1),vec3f(0),n);
       values[1]=bubbleOptics(vec3f(0),n,n,0.15,vec3f(0),vec3f(1),vec3f(0),n);
       values[2]=bubbleOptics(vec3f(0),n,n,0.4,vec3f(0),vec3f(0),vec3f(0),n);
      }`,
    });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'sampleSlab' } });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: grid } },
        { binding: 1, resource: tex.createView() },
        { binding: 2, resource: { buffer: values } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(values, 0, read, 0, 48);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const data = Array.from(new Float32Array(read.getMappedRange()));
    read.unmap();
    return data;
  } finally {
    tex.destroy();
    grid.destroy();
    values.destroy();
    read.destroy();
  }
}

export async function mountBubbleLight() {
  const bubbles = new BubbleSolver();
  const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, seed: 171 }).add(bubbles, {
    radii: [0.0002, 0.00031, 0.00045],
    sources(t) {
      if (t < 0.23 || t >= 0.53) return [];
      return stations.map(({ x, y, z }) => ({ position: [x, y, z], width: 0.7, depth: 0.19, rate: 0.00016 }));
    },
  });
  const first = world.takeSnapshot();
  const saved = new Map();
  const canvas = document.createElement('canvas');
  canvas.style.cssText = `display:block;width:${width}px;height:${height}px`;
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: shot,
    antialias: false,
    camera: { position: [0.1, 3.34, 4.8], target: [0, -0.23, 0], fov: 45, near: 0.04, far: 35 },
  });
  const device = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  engine.scene.background = '#293b45';
  engine.lighting.direction.set([0.57, 0.16, -0.806, 1]);
  engine.lighting.radiance.set(lights);
  engine.lighting.ambient.fill(0);
  const basin = placeBasin(engine);
  // A dark shroud around the bench suppresses background reflections while its side light illuminates the plume.
  const shroud = new Float32Array(16 * 8 * 4);
  for (let i = 0; i < shroud.length; i += 4) shroud.set([0.002, 0.003, 0.004, 1], i);
  const field = await Environment.attach(engine, { width: 16, height: 8, data: shroud }, { size: 8, specularSize: 8 });
  const post = PostStack.attach(engine, [new Bloom({ strength: 0, exposure: 0 })]);
  const water = Water.attach(engine, {
    size,
    segments: 36,
    color: [0, 0, 0],
    whitecaps: 0,
    contactFoam: 'surface',
    foamDistance: 0.015,
    waves: [{ direction: [1, 0], amplitude: 0, wavelength: 7 }],
    depth: () => post.depthTexture,
    sceneColor: () => post.sceneTexture,
    reflectionEnvironment: field,
  });
  let visible = true;
  const overlay = SeaBubbleLight.attach(engine, {
    surface: water,
    source: { parcelData: () => (visible ? bubbles.parcelData() : new Float64Array(0)) },
    origin: [-1.65, -1.32, -0.48],
    cells: [44, 18, 18],
    spacing: 0.075,
  });
  let shader;
  const create = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor) => {
    if (descriptor.code.includes('fn bubbleOptics') && descriptor.code.includes('fn fragment(i:Output)'))
      shader = descriptor.code;
    return create(descriptor);
  };
  device.pushErrorScope('validation');
  const target = device.createTexture({
    size: shot,
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const bytesPerRow = width * 4;
  const readback = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color: target } };
  const encoded = document.createElement('canvas');
  encoded.width = width;
  encoded.height = height;
  const encode = encoded.getContext('2d');
  const draw = async () => {
    engine.render({ delta: 0, views: [view] });
    await device.queue.onSubmittedWorkDone();
  };
  await waitForPipelines(draw);
  if (!shader) throw new Error('Compile the actual Water pass with SeaBubbleLight before capturing.');
  const slab = await probeOptics(device, shader);
  const drawAt = async () => {
    // The Water film-seek path resets its camera-space shoreline trail. All contained air comes straight from the
    // accepted world, so a still or a replay has no tank-edge foam from a previously rendered camera frame.
    water.resetTime();
    water.setTime(world.time);
    await draw();
  };

  let frame = 0;
  const receipts = new Map();
  const state = () => {
    const snapshot = world.takeSnapshot();
    const earlier = receipts.get(frame);
    if (earlier && (earlier.length !== snapshot.bytes.length || snapshot.bytes.some((word, i) => word !== earlier[i])))
      throw new Error('Replay must reproduce the complete accepted bubble state.');
    if (!earlier) receipts.set(frame, snapshot.bytes);
    const parcels = bubbles.parcelData();
    let area = 0;
    let highest = -Infinity;
    for (let i = 0; i < parcels.length; i += PARCEL_WORDS) {
      area += 2 * Math.PI * parcels[i + 3] ** 2 * parcels[i + 4];
      highest = Math.max(highest, parcels[i + 1]);
    }
    return {
      hash: snapshot.hash,
      count: bubbles.count,
      held: bubbles.ledger().held,
      area,
      highest: highest === -Infinity ? null : highest,
    };
  };

  return {
    slab,
    async at(targetFrame, action) {
      if (action === 'restore') {
        if (!saved.has(targetFrame)) throw new Error('Save the bubble frame before restoring it.');
        world.restoreSnapshot(saved.get(targetFrame));
        frame = targetFrame;
      } else if (targetFrame < frame) {
        world.restoreSnapshot(first.bytes);
        frame = 0;
      }
      if (targetFrame > frame) world.advance(targetFrame);
      frame = targetFrame;
      if (action === 'save') saved.set(frame, world.takeSnapshot().bytes);
      await drawAt();
      return state();
    },
    async control(mode) {
      visible = mode !== 'hidden' && mode !== 'occluded-hidden';
      basin.shutter.visible = mode === 'occluded' || mode === 'occluded-hidden';
      await drawAt();
      return state().hash;
    },
    async contact(mode) {
      water.setFoamDistance(1);
      if (mode === 'start') await drawAt();
      else {
        if (mode === 'rewind') water.setTime(0);
        if (mode === 'fresh') water.resetTime();
        await draw();
      }
      return state().hash;
    },
    async pixels() {
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, shot);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const pixels = new Uint8ClampedArray(readback.getMappedRange()).slice();
      readback.unmap();
      encode.putImageData(new ImageData(pixels, width, height), 0, 0);
      return encoded.toDataURL('image/png').split(',')[1];
    },
    async dispose() {
      const validation = (await device.popErrorScope())?.message ?? null;
      overlay.dispose();
      water.dispose();
      post.dispose();
      field.dispose();
      basin.dispose();
      target.destroy();
      readback.destroy();
      engine.dispose();
      return { errors, validation };
    },
  };
}
