import { Clustered } from '@margoengine/clustered';
import { EngineKernel } from '@margoengine/core';
import { DensityVolume } from '@margoengine/environment/density-volume';
import { VolumetricFog } from '@margoengine/environment/volumetric';
import { latheGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { createInstancedMesh, createMesh, Material, Texture } from '@margoengine/materials';
import { PhysicsWorld, worldMemory } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const cells = [24, 16, 12];
const [nx, ny, nz] = cells;
const spacing = 0.15;
const origin = [-1.725, 0.075, -0.825];
const faceX = 12;
const doorY = [1, 12];
const doorZ = [2, 10];
const fps = 60;
const opensAt = 1.8;
const ambient = 294.15;
const lower = doorY[0] * spacing;
const upper = doorY[1] * spacing;
const edges = doorZ.map((index) => (index - nz / 2) * spacing);
const clamp = (n) => Math.min(1, Math.max(0, n));
const smooth = (n) => clamp(n) ** 2 * (3 - 2 * clamp(n));

function hash(a, b, c = 0) {
  let n = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function grid(put) {
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) put(x, y, z, x + nx * (y + ny * z));
}

function supply() {
  const temperature = new Float64Array(nx * ny * nz);
  const warm = new Float64Array(temperature.length);
  const mist = new Float64Array(temperature.length);
  grid((x, y, z, index) => {
    if (x >= faceX) return;
    const [a, b, c] = [x, y, z].map((v, axis) => origin[axis] + v * spacing);
    // Stored warmth remains in the left chamber before the water-vapour cue. The right chamber starts at ambient.
    temperature[index] = 35 * smooth((b - 0.59) / 1.2) * (0.84 + 0.16 * Math.cos(2.7 * c + 1.2 * a));
    const d = ((a + 0.78) / 0.41) ** 2 + ((b - 0.3) / 0.33) ** 2 + ((c - 0.06) / 0.37) ** 2;
    const source = smooth(1 - d);
    warm[index] = 14 * source;
    mist[index] = 0.82 * source;
  });
  return { temperature, warm, mist };
}

function refractoryMap() {
  const size = 128;
  const rgba = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = (i / size) * 2 * Math.PI;
      const v = (j / size) * 2 * Math.PI;
      const mineral = 0.54 + 0.09 * Math.cos(2 * v + 3 * u + Math.sin(4 * v - u)) + 0.08 * Math.sin(5 * u - 3 * v);
      const grit = hash(i, j, 51);
      const floor = 0.17 * smooth((grit - 0.81) / 0.19);
      const reflectance = Math.round(255 * (mineral + 0.33 * grit - floor));
      rgba.set([reflectance, reflectance, reflectance, 255], 4 * (i + j * size));
    }
  return new Texture({ data: rgba, width: size, height: size }, { wrapS: 'repeat', wrapT: 'repeat' });
}

// The firebrick pattern and separate ware are authored from NPS kiln interiors (Washington Birthplace)
// and the University of Kansas wood-fired kiln photographs. The side exposed by the camera is a cutaway.
function kiln(engine, shadows, lights) {
  const tile = refractoryMap();
  const all = [];
  const looks = [];
  const material = (options) => {
    const m = new Material(options);
    looks.push(m);
    return m;
  };
  const clay = material({ color: [1, 1, 1, 1], roughness: 0.96, map: tile });
  const grout = material({ color: '#3b312b', roughness: 0.99, map: tile });
  const iron = material({ color: '#676468', roughness: 0.63, metalness: 0.7, map: tile });
  const peg = material({ color: '#a3917f', metalness: 0.56, roughness: 0.58 });
  const heat = material({ color: '#965333', roughness: 0.89, emissive: [0.5, 0.12, 0.025], emissiveIntensity: 0.65 });
  const workshop = material({ color: '#343a41', roughness: 0.92, map: tile });
  const register = (mesh) => {
    shadows.add(mesh);
    lights.add(mesh);
    all.push(mesh);
    return mesh;
  };
  const solid = (name, at, size, m, bevel = 0.02) => {
    const mesh = register(createMesh(engine, roundedBoxGeometry(...size, 2, bevel), m));
    mesh.root.name = name;
    mesh.root.setPosition(at);
    return mesh;
  };
  const bricks = [];
  function bond(axis, lo, hi, fixed, y0, y1, depth = 0.185) {
    const courseCount = Math.ceil((y1 - y0) / 0.145);
    const height = (y1 - y0) / courseCount;
    for (let row = 0; row < courseCount; row++) {
      const cy = y0 + (row + 0.5) * height;
      for (let p = lo - 0.15 * (row % 2); p < hi - 0.012; p += 0.3) {
        const a = Math.max(lo, p);
        const b = Math.min(hi, p + 0.3);
        const long = b - a - 0.009;
        const centre = (a + b) * 0.5;
        const axes = axis === 'x';
        const position = axes ? [centre, cy, fixed] : [fixed, cy, centre];
        const size = axes ? [long, height - 0.008, depth] : [depth, height - 0.008, long];
        bricks.push({ position, size, soot: smooth((cy - 0.65) / 1.3), salt: 1 });
      }
    }
  }
  solid('Workshop flagstone', [0, -0.34, 0], [24, 0.32, 19], workshop);
  solid('Kiln section and mortar', [0, -0.133, -0.018], [4.08, 0.23, 2.15], grout);
  solid('Back bed mortar', [0, 1.2, -1.04], [3.97, 2.4, 0.12], grout);
  bond('x', -1.99, 1.99, -0.999, 0, 2.4);
  bond('z', -0.91, 0.92, -1.9, 0, 2.4);
  bond('z', -0.91, 0.92, 1.9, 0, 2.4);
  bond('z', -0.902, edges[0], 0, 0, 2.4, 0.19);
  bond('z', edges[1], 0.902, 0, 0, 2.4, 0.19);
  bond('z', edges[0], edges[1], 0, upper, 2.4, 0.19);
  bond('z', edges[0], edges[1], 0, 0, lower, 0.19);
  for (let j = 0; j < 8; j++)
    for (let i = 0; i < 16; i++) {
      const x = -1.8 + (i + 0.5) * 0.225;
      const z = -0.9 + (j + 0.5) * 0.225;
      bricks.push({ position: [x, -0.047, z], size: [0.215, 0.094, 0.215], soot: 0.21, salt: 0.78 });
    }
  const masonry = register(createInstancedMesh(engine, roundedBoxGeometry(1, 1, 1, 2, 0.055), clay, bricks.length));
  masonry.root.name = 'Refractory brick courses';
  for (let i = 0; i < bricks.length; i++) {
    const {
      position: [x, y, z],
      size: [a, b, c],
      soot,
      salt,
    } = bricks[i];
    masonry.instances.setMatrixAt(i, [a, 0, 0, 0, 0, b, 0, 0, 0, 0, c, 0, x, y, z, 1]);
    const mottled = (0.73 + 0.27 * hash(i, 31)) * (1 - 0.42 * soot) * salt;
    const body = x < 0 ? [0.58, 0.31, 0.18] : [0.43, 0.32, 0.24];
    masonry.instances.setColorAt(i, [...body.map((v) => v * mottled), 1]);
  }

  const gate = [];
  const middle = (lower + upper) / 2;
  const clear = edges[1] - edges[0];
  gate.push(solid('Insulated slide plate', [0.025, middle, 0], [0.064, upper - lower, clear], iron, 0.013));
  for (const z of [-0.46, 0, 0.46])
    gate.push(solid('Plate stiffener', [0.064, middle, z], [0.023, upper - lower - 0.11, 0.04], peg, 0.007));
  for (const z of edges) solid('Recessed plate guide', [0.106, middle, z], [0.048, upper - lower, 0.045], peg, 0.008);
  solid('Head casting over damper', [0.108, 1.88, 0], [0.096, 0.115, 1.4], iron, 0.016);
  solid('Latch handle', [0.15, 1.9, 0.61], [0.23, 0.069, 0.052], peg, 0.016);
  solid('Heat deck', [-0.78, 0.041, 0.06], [0.59, 0.082, 0.5], iron, 0.024);
  solid('Warm refractory under the grate', [-0.78, 0.087, 0.06], [0.51, 0.012, 0.43], heat, 0.008);
  for (let i = 0; i < 7; i++)
    solid('Heat deck grate', [-1.008 + i * 0.076, 0.102, 0.06], [0.035, 0.035, 0.44], iron, 0.008);

  const pots = [
    [-1.43, 0.15, -0.61, 0.21, '#8d5637'],
    [-1.04, 0.15, -0.67, 0.15, '#b87852'],
    [-1.37, 0.49, -0.73, 0.12, '#756246'],
    [0.91, 0.17, -0.67, 0.18, '#8d6a49'],
    [1.3, 0.17, -0.61, 0.14, '#9f623f'],
    [1.53, 0.17, -0.48, 0.108, '#847d69'],
  ];
  solid('Fireclay ware bench', [-1.25, 0.075, -0.645], [0.74, 0.15, 0.46], grout);
  solid('Upper ware bat', [-1.33, 0.469, -0.68], [0.54, 0.042, 0.39], grout);
  solid('Cooling bay ware bench', [1.25, 0.085, -0.65], [0.84, 0.17, 0.46], grout);
  for (const [x, y, z, radius, glaze] of pots) {
    const profile = [
      [0.01, 0],
      [0.72, 0],
      [0.76, 0.13],
      [0.81, 0.16],
      [0.98, 0.46],
      [1, 0.78],
      [0.92, 1.12],
      [0.71, 1.34],
      [0.61, 1.39],
      [0.68, 1.52],
      [0.62, 1.56],
      [0.48, 1.54],
      [0.48, 1.42],
      [0.55, 1.33],
      [0.77, 1.06],
      [0.85, 0.72],
      [0.79, 0.42],
      [0.59, 0.15],
      [0.01, 0.12],
    ].map(([r, h]) => [r * radius, h * radius]);
    const shape = latheGeometry(profile, 40);
    const colors = new Float32Array(shape.positions.length);
    for (let i = 0; i < shape.positions.length / 3; i++) {
      const h = shape.positions[3 * i + 1] / radius;
      const wash = (0.82 + 0.09 * hash(i % 41, Math.floor(i / 41), 34)) * (0.88 + 0.12 * smooth((h - 0.7) / 0.55));
      colors.set([wash, wash, wash * (0.85 + 0.15 * smooth(h))], 3 * i);
    }
    const vessel = register(
      createMesh(engine, { ...shape, colors }, material({ color: glaze, roughness: 0.59, map: tile })),
    );
    vessel.root.name = 'Wheel-thrown stoneware';
    vessel.root.setPosition([x, y, z]);
  }
  return {
    open(value) {
      for (const item of gate) item.root.visible = !value;
    },
    dispose() {
      for (const mesh of all) mesh.dispose();
      for (const look of looks) look.dispose();
      tile.dispose();
    },
  };
}

function observe(values) {
  let left = 0;
  let right = 0;
  let yMoment = 0;
  let maximum = 0;
  grid((x, y, _z, i) => {
    const q = values[i];
    const m = q * spacing ** 3;
    maximum = Math.max(maximum, q);
    if (x < faceX) left += m;
    else right += m;
    yMoment += (origin[1] + spacing * y) * m;
  });
  const total = left + right;
  return { left, right, total, meanY: total > 0 ? yMoment / total : 0, maximum };
}

export async function mountSmokeFlowFilm() {
  const { SmokeFlowSolver } = await import('@margoengine/physics/smoke-flow');
  const { temperature, warm, mist } = supply();
  async function make(door) {
    const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, memory: worldMemory(false) });
    const solver = await SmokeFlowSolver.load();
    world.add(solver, {
      cells,
      spacing,
      origin,
      doorway: { faceX, y: doorY, z: doorZ, opensAt: door ? opensAt : 15 },
      initial: { temperature },
      source: { density: mist, temperature: warm, startsAt: 0.25, endsAt: 2.15 },
      referenceTemperature: ambient,
    });
    return { world, solver, origin: world.takeSnapshot(), tick: 0, saved: undefined, checks: new Map() };
  }
  const open = await make(true);
  const closed = await make(false);
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [3.3, 3.15, 5.95], target: [0, 1.01, -0.04], fov: 34, near: 0.14, far: 25 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  engine.scene.background = '#303a44';
  engine.lighting.direction.set([0.29, 0.58, 0.761, 0.75]);
  engine.lighting.radiance.set([1.5, 1.61, 1.8, 0.46]);
  engine.lighting.ambient.set([0.66, 0.72, 0.82]);
  const lights = Clustered.attach(engine);
  lights.setLights([
    { position: [-0.78, 0.14, 0.06], color: [1, 0.35, 0.115], range: 1.75, intensity: 2.5 },
    { position: [0.18, 2.51, 1.34], color: [0.68, 0.83, 1], range: 4.4, intensity: 7.1 },
  ]);
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-2.9, -0.45, -1.32], max: [2.9, 2.47, 1.85] },
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
  });
  const scene = kiln(engine, shadows, lights);
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.18, dither: false });
  const volume = new DensityVolume({ voxelSize: spacing, origin, density: 6.2, color: [0.89, 0.94, 0.97] });
  const fog = VolumetricFog.attach(engine, {
    volumes: volume,
    density: 0,
    ambient: [0.77, 0.87, 0.99],
    temporal: 0,
    anisotropy: 0.1,
    grid: [88, 52, 96],
    range: 10.2,
    lights,
  });
  const color = gpu.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const readback = gpu.createBuffer({
    size: width * height * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color } };
  const image = document.createElement('canvas');
  image.width = width;
  image.height = height;
  const context = image.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  await waitForPipelines(draw);

  async function capture() {
    const commands = gpu.createCommandEncoder();
    commands.copyTextureToBuffer({ texture: color }, { buffer: readback, bytesPerRow: width * 4 }, [width, height]);
    gpu.queue.submit([commands.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8ClampedArray(readback.getMappedRange()).slice();
    readback.unmap();
    context.putImageData(new ImageData(bytes, width, height), 0, 0);
    return image.toDataURL('image/png').split(',')[1];
  }

  function project([x, y, z]) {
    const m = engine.camera.matrix;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [
      0.5 * width * (1 + (m[0] * x + m[4] * y + m[8] * z + m[12]) / w),
      0.5 * height * (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w),
    ];
  }

  return {
    async sample({ tick, action, control = false, viewGate = undefined, showVapor = true }) {
      const take = control ? closed : open;
      if (action === 'restore') {
        if (tick !== take.saved?.tick) throw new Error('Restore the kiln snapshot at its saved frame.');
        take.world.restoreSnapshot(take.saved.bytes);
      } else if (tick < take.tick) take.world.restoreSnapshot(take.origin.bytes);
      take.world.advance(tick);
      take.tick = tick;
      const snapshot = take.world.takeSnapshot();
      const earlier = take.checks.get(tick);
      if (earlier && (earlier.length !== snapshot.bytes.length || earlier.some((v, i) => v !== snapshot.bytes[i])))
        throw new Error('Holding or replaying a kiln frame must reproduce every accepted state byte.');
      if (!earlier) take.checks.set(tick, snapshot.bytes);
      if (action === 'save') take.saved = { tick, bytes: snapshot.bytes };
      const density = take.solver.density();
      if (density.some((value) => !Number.isFinite(value) || value < 0))
        throw new Error('The accepted kiln density must be finite and nonnegative before rendering.');
      volume.clear();
      if (showVapor)
        grid((x, y, z, i) => {
          if (density[i] > 0) volume.set(x, y, z, density[i]);
        });
      scene.open(viewGate ?? (!control && tick > fps * opensAt));
      fog.resetTime();
      await waitForPipelines(draw);
      return {
        tick,
        mass: observe(density),
        work: take.solver.work(),
        witness: project([0.65, 1.65, 0.05]),
        hash: snapshot.hash,
        image: await capture(),
      };
    },
    async dispose() {
      fog.dispose();
      volume.dispose();
      tone.dispose();
      scene.dispose();
      shadows.dispose();
      lights.dispose();
      color.destroy();
      readback.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
