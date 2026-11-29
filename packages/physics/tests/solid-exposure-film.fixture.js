import { EngineKernel } from '@margoengine/core';
import { cylinderGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { createMesh, Material, Texture } from '@margoengine/materials';
import { HeatConduction } from '@margoengine/physics/thermal';
import { PhysicsWorld, regionWords, worldMemory } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const fps = 60;
const ambient = 293.15;
const reference = 361.15;
const dimensions = [24, 3, 16];
const [nx, ny, nz] = dimensions;
const cellSize = [0.0095, 0.001, 0.0095];
const [span, thickness, depth] = dimensions.map((n, axis) => n * cellSize[axis]);
const count = nx * ny * nz;
const cell = [-4, 2, 7];
const stock = [-0.158, 0.153];
const y = 0.063;
const top = y + thickness / 2;
const texWidth = 256;
const texHeight = 160;
const cue = 0.4;
const cutoff = 6.0;
const clamp = (n) => Math.max(0, Math.min(1, n));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (n) => clamp(n) ** 2 * (3 - 2 * clamp(n));
const index = (x, layer, z) => x + nx * (layer + ny * z);

// Isotropic display-coupon properties in the range documented by Glass and Zelinka, Wood Handbook (2021), ch. 4.
const wood = { conductivity: 0.135, heatCapacity: 1_150_000 };
const strokes = [
  [
    [-0.07, -0.034],
    [-0.032, 0.026],
  ],
  [
    [-0.032, 0.026],
    [0.006, -0.034],
  ],
  [
    [-0.005, -0.021],
    [0.033, 0.039],
  ],
  [
    [0.033, 0.039],
    [0.071, -0.021],
  ],
];

function segmentDistance(x, z, [[a, b], [c, d]]) {
  const u = c - a;
  const v = d - b;
  const t = clamp(((x - a) * u + (z - b) * v) / (u * u + v * v));
  return Math.hypot(x - a - t * u, z - b - t * v);
}

const watts = new Float64Array(count);
for (let z = 0; z < nz; z++)
  for (let x = 0; x < nx; x++) {
    const distance = Math.min(
      ...strokes.map((stroke) =>
        segmentDistance((x + 0.5) * cellSize[0] - span / 2, (z + 0.5) * cellSize[2] - depth / 2, stroke),
      ),
    );
    watts[index(x, ny - 1, z)] = 2.08 * (1 - smooth((distance - 0.007) / 0.007));
  }

function platen(field, active) {
  let memory;
  let energy;
  return {
    describe: () => ({ id: 'coupon-platen', fields: [{ field, access: 'accumulate' }], rate: 0, stableRate: () => 0 }),
    init(host) {
      memory = host.memory;
      energy = host.allocate('contact-heat', count * Float64Array.BYTES_PER_ELEMENT, 'f64', 1);
    },
    importPorts() {},
    step({ tick }, dt) {
      const time = tick / fps;
      const dwell = active ? Math.max(0, Math.min(cutoff, time + dt) - Math.max(cue, time)) : 0;
      const words = regionWords(memory, energy);
      for (let i = 0; i < count; i++) words[i] = watts[i] * dwell;
    },
    exportPorts: (tick) => [{ field: field.name, region: energy, cell, tick }],
    stateRegions: () => [energy],
    extraState: () => [],
  };
}

async function make(active, SolidExposure) {
  const heat = await HeatConduction.load();
  const finish = await SolidExposure.load({ temperatureField: heat.temperatureField });
  const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, cellSize: 16, memory: worldMemory(false) });
  world.add(platen(heat.enthalpyField, active), {}, cell);
  world.add(
    heat,
    {
      dimensions,
      cellSize,
      materials: wood,
      initialTemperature: ambient,
      boundaries: {
        yMin: { kind: 'temperature', kelvin: ambient },
        yMax: { kind: 'convection', kelvin: ambient, coefficient: 12 },
      },
    },
    cell,
  );
  world.add(finish, { cellCount: count, initialTemperature: ambient, referenceTemperature: reference }, cell);
  return { world, heat, finish, zero: world.takeSnapshot(), current: 0, accepted: new Map(), saved: undefined };
}

function proof(take, tick, action) {
  if (action === 'restore') {
    if (tick !== take.saved?.tick) throw new Error('Restore the press snapshot at its saved frame.');
    take.world.restoreSnapshot(take.saved.bytes);
  } else if (tick < take.current) take.world.restoreSnapshot(take.zero.bytes);
  take.world.advance(tick);
  take.current = tick;
  const snapshot = take.world.takeSnapshot();
  const earlier = take.accepted.get(tick);
  if (earlier && (snapshot.bytes.length !== earlier.length || snapshot.bytes.some((v, i) => v !== earlier[i])))
    throw new Error('The contact heat and accepted coupon dose must replay bit for bit.');
  if (!earlier) take.accepted.set(tick, snapshot.bytes);
  if (action === 'save') take.saved = { tick, bytes: snapshot.bytes };
  const temperature = take.heat.readTemperature();
  const finish = take.finish.readExposure();
  return { temperature, finish, hash: snapshot.hash };
}

function grain(u, v) {
  const wave = Math.sin(6.28 * u + 1.1 * Math.sin(2.8 * u + 3.8 * v));
  const curl = 3.8 * v + 0.43 * Math.sin(u * 7.9) + 0.31 * wave;
  const annual = Math.sin(33 * curl) ** 4 + 0.22 * Math.sin(63 * curl + 9.8 * u) ** 2;
  const long = Math.sin(199 * v + 0.8 * Math.sin(31 * u + 6 * v)) ** 6;
  const pores = Math.sin(114 * u + 48 * v) * Math.sin(204 * v - 15 * u);
  return 0.9 + 0.045 * wave - 0.084 * annual - 0.029 * long + 0.023 * pores;
}

function sampleFinish(finish, u, v) {
  const x = Math.max(0, Math.min(nx - 1, u * nx - 0.5));
  const z = Math.max(0, Math.min(nz - 1, v * nz - 0.5));
  const i = Math.min(nx - 2, Math.floor(x));
  const j = Math.min(nz - 2, Math.floor(z));
  const a = mix(finish[index(i, ny - 1, j)], finish[index(i + 1, ny - 1, j)], x - i);
  const b = mix(finish[index(i, ny - 1, j + 1)], finish[index(i + 1, ny - 1, j + 1)], x - i);
  return mix(a, b, z - j);
}

function coat(data, finish) {
  for (let j = 0; j < texHeight; j++)
    for (let i = 0; i < texWidth; i++) {
      const u = (i + 0.5) / texWidth;
      const v = (j + 0.5) / texHeight;
      // Authored decorative finish palette. The field measures heat history, and the dye response is a display curve.
      const dye = finish ? 0.85 * (1 - Math.exp(-sampleFinish(finish, u, v) / 48)) : 0;
      const tone = grain(u, v);
      const a = 4 * (i + j * texWidth);
      data[a] = Math.round(tone * mix(225, 87, dye));
      data[a + 1] = Math.round(tone * mix(173, 43, dye));
      data[a + 2] = Math.round(tone * mix(108, 24, dye));
      data[a + 3] = 255;
    }
}

function tabletop() {
  const size = 256;
  const data = new Uint8Array(4 * size * size);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      const board = (j * 5) / size;
      const join = 0.61 + 0.39 * smooth((board - Math.floor(board)) / 0.024);
      const tint = grain(0.65 * u, 2.8 * v) * join;
      data.set([109 * tint, 74 * tint, 48 * tint, 255], 4 * (i + j * size));
    }
  return new Texture({ data, width: size, height: size }, { colorSpace: 'srgb' });
}

function shop(engine, shadows) {
  const models = [];
  const materials = [];
  const material = (o) => {
    const m = new Material(o);
    materials.push(m);
    return m;
  };
  const stamp = engine.createMesh();
  const makeMesh = (name, shape, mat, point, parent) => {
    const model = createMesh(engine, shape, mat);
    model.root.name = name;
    if (parent) model.root.setParent(parent);
    model.root.setPosition(point);
    models.push(model);
    shadows.add(model);
    return model;
  };
  const box = (name, point, size, mat, bevel = 0.004, parent) =>
    makeMesh(name, roundedBoxGeometry(...size, 2, bevel), mat, point, parent);
  const walnut = material({ color: '#694327', roughness: 0.73 });
  const benchMap = tabletop();
  const bench = material({ color: '#ffffff', map: benchMap, roughness: 0.78 });
  const wall = material({ color: '#4c605d', roughness: 0.9 });
  const paint = material({ color: '#31534d', roughness: 0.64, metalness: 0.38 });
  const steel = material({ color: '#546069', roughness: 0.47, metalness: 0.83 });
  const brass = material({ color: '#ae8e52', roughness: 0.5, metalness: 0.79 });
  const ceramic = material({ color: '#9d9a85', roughness: 0.83 });
  const leather = material({ color: '#78351d', roughness: 0.77 });
  const woodSide = material({ color: '#ae7c43', roughness: 0.65 });
  box('Workshop bench', [0, -0.047, 0], [1.75, 0.094, 0.92], bench, 0.015);
  box('Wall out of contact zone', [0, 0.44, -0.47], [1.9, 0.89, 0.07], wall, 0.01);
  box('Shop lower wall rail', [0, 0.088, -0.418], [1.6, 0.064, 0.035], walnut, 0.009);
  box('Press foot rail', [stock[0], 0.026, -0.01], [0.303, 0.052, 0.257], paint, 0.009);
  box('Control holder', [stock[1], 0.023, -0.003], [0.265, 0.046, 0.197], paint, 0.008);
  for (const x of stock) {
    box('Isolated cooled platen', [x, 0.049, 0], [0.251, 0.024, 0.172], steel, 0.006);
    for (const z of [-0.083, 0.084]) box('Brass specimen stop', [x, 0.063, z], [0.116, 0.01, 0.007], brass, 0.002);
  }
  box('Cast press column', [stock[0] - 0.034, 0.163, -0.139], [0.073, 0.292, 0.065], paint, 0.011);
  box('Curved head casting', [stock[0] - 0.03, 0.298, -0.065], [0.076, 0.064, 0.204], paint, 0.017);
  box('Tool-head guide', [stock[0], 0.245, 0], [0.099, 0.079, 0.102], steel, 0.008);
  const lever = box('Press lever', [stock[0] - 0.11, 0.277, -0.056], [0.229, 0.014, 0.017], steel, 0.004);
  lever.root.setRotation([0, -0.18, -0.22]);
  const grip = makeMesh('Press lever grip', cylinderGeometry(0.013, 0.012, 0.086, 24), leather, [
    stock[0] - 0.233,
    0.296,
    -0.073,
  ]);
  grip.root.setRotation([0, 0, Math.PI / 2 - 0.22]);
  makeMesh('Tool ram', cylinderGeometry(0.021, 0.028, 0.147, 24), steel, [0, 0.085, 0], stamp);
  box('Insulating pressure bridge', [0, 0.033, 0], [0.168, 0.027, 0.081], ceramic, 0.006, stamp);
  for (const [[a, b], [c, d]] of strokes) {
    const die = box(
      'Engraved brass contact relief',
      [(a + c) / 2, 0.013, (b + d) / 2],
      [Math.hypot(c - a, d - b) + 0.01, 0.018, 0.023],
      brass,
      0.004,
      stamp,
    );
    die.root.setRotation([0, -Math.atan2(d - b, c - a), 0]);
  }
  for (const [n, x] of [0.314, 0.359, 0.402].entries()) {
    const shim = box(
      'Stacked offcut shim',
      [x, 0.009 * (n + 1), -0.109],
      [0.058, 0.014, 0.106],
      n % 2 ? walnut : woodSide,
      0.003,
    );
    shim.root.setRotation([0, 0.12 * (n - 1), 0]);
  }

  const veneers = stock.map((x) => {
    const data = new Uint8Array(texWidth * texHeight * 4);
    coat(data);
    const texture = new Texture(
      { data, width: texWidth, height: texHeight },
      { colorSpace: 'srgb', flipY: false, mipmaps: false },
    );
    const shape = roundedBoxGeometry(span, thickness, depth, 2, 0.0013);
    for (let i = 0; i < shape.positions.length / 3; i++) {
      shape.uvs[i * 2] = 0.5 + shape.positions[3 * i] / span;
      shape.uvs[i * 2 + 1] = 0.5 + shape.positions[3 * i + 2] / depth;
    }
    const face = material({ color: '#ffffff', roughness: 0.72, map: texture });
    makeMesh('Decorative wood coupon', shape, [woodSide, woodSide, face, woodSide, woodSide, woodSide], [x, y, 0]);
    return { data, texture };
  });

  return {
    show(tick, finishes) {
      const time = tick / fps;
      const clearance = time < cue ? 1 - smooth(time / cue) : smooth((time - cutoff) / 0.3);
      stamp.setPosition([stock[0], top - 0.004 + 0.13 * clearance, 0]);
      veneers.forEach(({ data, texture }, i) => {
        coat(data, finishes[i]);
        texture.update();
      });
    },
    dispose() {
      for (const model of models) model.dispose();
      stamp.dispose();
      for (const m of materials) m.dispose();
      for (const { texture } of veneers) texture.dispose();
      benchMap.dispose();
    },
  };
}

export async function mountSolidExposureFilm() {
  const { SolidExposure } = await import('@margoengine/physics/solid-exposure');
  const takes = await Promise.all([make(true, SolidExposure), make(false, SolidExposure)]);
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [0.111, 0.486, 0.556], target: [-0.04, 0.124, -0.031], fov: 40, near: 0.03, far: 5 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  engine.scene.background = '#3c4d4f';
  engine.lighting.direction.set([-0.49, 0.72, 0.49, 1.45]);
  engine.lighting.radiance.set([1, 0.94, 0.8, 0.74]);
  engine.lighting.ambient.set([0.43, 0.54, 0.62]);
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-0.54, -0.08, -0.32], max: [0.5, 0.37, 0.3] },
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
  });
  const scene = shop(engine, shadows);
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.07, dither: false });
  const target = gpu.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const output = gpu.createBuffer({
    size: width * height * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color: target } };
  const encoded = document.createElement('canvas');
  encoded.width = width;
  encoded.height = height;
  const pixels = encoded.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  scene.show(0, []);
  await shadows.ready;
  await waitForPipelines(draw);

  function witness([x, h, z]) {
    const m = engine.camera.matrix;
    const w = m[3] * x + m[7] * h + m[11] * z + m[15];
    return [
      0.5 * width * (1 + (m[0] * x + m[4] * h + m[8] * z + m[12]) / w),
      0.5 * height * (1 - (m[1] * x + m[5] * h + m[9] * z + m[13]) / w),
    ];
  }

  async function capture() {
    const commands = gpu.createCommandEncoder();
    commands.copyTextureToBuffer({ texture: target }, { buffer: output, bytesPerRow: width * 4 }, [width, height]);
    gpu.queue.submit([commands.finish()]);
    await output.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8ClampedArray(output.getMappedRange()).slice();
    output.unmap();
    pixels.putImageData(new ImageData(bytes, width, height), 0, 0);
    return encoded.toDataURL('image/png').split(',')[1];
  }

  return {
    async sample({ tick, action, showFinish = true }) {
      const readings = takes.map((take) => proof(take, tick, action));
      if (readings.some(({ finish }) => finish.some((value) => value < 0 || !Number.isFinite(value))))
        throw new Error('The accepted surface heat dose must be finite and nonnegative.');
      scene.show(tick, showFinish ? readings.map((r) => r.finish) : []);
      await waitForPipelines(draw);
      const states = readings.map(({ temperature, finish, hash }) => ({
        hash,
        maxTemperature: Math.max(...temperature),
        maxDose: Math.max(...finish),
        doseTotal: finish.reduce((sum, value) => sum + value, 0),
        marked: finish.reduce((sum, value, i) => sum + Number(value > 0 && Math.floor(i / nx) % ny === ny - 1), 0),
        registered: finish.reduce((sum, value, i) => sum + Number(value > 0 && watts[i] > 0), 0),
        untouched: finish[index(0, ny - 1, 0)],
      }));
      return { tick, states, reference, witnesses: stock.map((x) => witness([x, top, 0])), image: await capture() };
    },
    async dispose() {
      shadows.dispose();
      tone.dispose();
      scene.dispose();
      for (const { heat } of takes) heat[Symbol.dispose]();
      output.destroy();
      target.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
