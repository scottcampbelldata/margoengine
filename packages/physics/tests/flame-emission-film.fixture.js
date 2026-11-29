import { EngineKernel } from '@margoengine/core';
import { DensityVolume } from '@margoengine/environment/density-volume';
import { VolumetricFog } from '@margoengine/environment/volumetric';
import { latheGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { createInstancedMesh, createMesh, Material, Texture } from '@margoengine/materials';
import { SmokeFlowSolver } from '@margoengine/physics/smoke-flow';
import { PhysicsWorld, worldMemory } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const fps = 60;
const cells = [22, 16, 12];
const [nx, ny, nz] = cells;
const spacing = 0.125;
const cellVolume = spacing ** 3;
const count = nx * ny * nz;
const origin = [-1.3125, 0.0625, -0.6875];
const ambient = 294.15;
const gap = { faceX: 11, y: [2, 14], z: [2, 10] };
const cue = 1.6;
const cell = [-3, 2, 4];
const heightOfDoor = gap.y.map((row) => row * spacing);
const depthOfDoor = gap.z.map((row) => (row - nz / 2) * spacing);
const clamp = (n) => Math.max(0, Math.min(1, n));
const smooth = (n) => clamp(n) ** 2 * (3 - 2 * clamp(n));

function eachCell(fn) {
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) fn(x, y, z, x + nx * (y + ny * z));
}

function seed(a, b) {
  let n = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function reservoir() {
  const temperature = new Float64Array(count);
  const supply = new Float64Array(count);
  const particles = new Float64Array(count);
  eachCell((x, y, z, i) => {
    if (x >= gap.faceX) return;
    const a = origin[0] + x * spacing;
    const b = origin[1] + y * spacing;
    const c = origin[2] + z * spacing;
    // Residual warmth is in the hot bay, e.g. after switching off the hot plate. The timid supply is vapour and warmth.
    temperature[i] = 32 * smooth((b - 0.37) / 1.2) * (0.9 + 0.1 * Math.cos(c * 3.4 + a * 2.8));
    const lobe = (dx, dz) => smooth(1 - ((a + dx) / 0.31) ** 2 - ((b - 0.35) / 0.38) ** 2 - ((c + dz) / 0.25) ** 2);
    const source = 0.88 * lobe(0.59, 0.15) + 0.52 * lobe(0.49, -0.18);
    supply[i] = 15.25 * source;
    particles[i] = 0.83 * source;
  });
  return { temperature, supply, particles };
}

function fireclayMap() {
  const size = 128;
  const data = new Uint8Array(4 * size * size);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = (i / size) * 2 * Math.PI;
      const v = (j / size) * 2 * Math.PI;
      const rough = 0.19 + 0.053 * Math.sin(5 * u + 2 * v + 1.37 * Math.sin(3 * v)) + 0.064 * Math.cos(3 * v - u);
      const stone = Math.min(255, Math.round((0.62 + rough + 0.24 * seed(i, j)) * 223));
      data.set([stone, stone, stone, 255], 4 * (i + j * size));
    }
  return new Texture({ data, width: size, height: size }, { wrapS: 'repeat', wrapT: 'repeat' });
}

// Narrow dark firemouths, fired clay arch courses and protective saggars are based on the Farnham and Gladstone kiln
// interiors. This viewing cutaway has an authored square throat and a modest non-reactive demonstration source.
function chamber(engine, shadows) {
  const draws = [];
  const looks = [];
  const fireclay = fireclayMap();
  const material = (opts) => {
    const m = new Material(opts);
    looks.push(m);
    return m;
  };
  const iron = material({ color: '#56635d', roughness: 0.56, metalness: 0.61 });
  const ceramic = material({ color: '#5f5141', roughness: 0.89, map: fireclay });
  const dark = material({ color: '#313a39', roughness: 0.96, map: fireclay });
  const bronze = material({ color: '#a17c59', roughness: 0.49, metalness: 0.63 });
  const brick = material({ color: [1, 1, 1, 1], roughness: 0.93, map: fireclay });
  const near = material({ color: '#665141', roughness: 0.85, emissive: [0.88, 0.325, 0.077], emissiveIntensity: 0 });
  const make = (name, geom, look, position) => {
    const draw = createMesh(engine, geom, look);
    draw.root.name = name;
    draw.root.setPosition(position);
    draws.push(draw);
    shadows.add(draw);
    return draw;
  };
  const box = (name, point, size, look, radius = 0.015) =>
    make(name, roundedBoxGeometry(...size, 2, radius), look, point);
  box('Stonework inspection bench', [0, -0.345, 0], [13, 0.26, 12], dark, 0.04);
  box('Kiln iron shoe', [0, -0.124, -0.026], [3.148, 0.18, 1.81], iron, 0.028);
  box('Jointed hearth', [0, -0.045, 0], [2.87, 0.09, 1.57], ceramic, 0.019);
  box('Backing outside gas cells', [0, 0.98, -0.89], [2.97, 1.98, 0.2], dark, 0.021);
  const bricks = [];
  // Hairline joints remain visible at the rim, rather than recessing the bounding face into the gas grid.
  for (let row = 0; row < 14; row++) {
    for (let i = -6; i < 7; i++) {
      const a = Math.max(-1.51, (i - 0.5 * (row % 2)) * 0.244);
      const b = Math.min(1.51, (i + 1 - 0.5 * (row % 2)) * 0.244);
      if (b - a < 0.018) continue;
      bricks.push({
        point: [(a + b) / 2, 0.071 + 0.143 * row, -0.813],
        size: [b - a - 0.007, 0.135, 0.13],
        twist: 0,
        arch: false,
      });
    }
    for (const x of [-1.46, 1.46])
      for (let j = 0; j < 7; j++)
        bricks.push({
          point: [x, 0.071 + 0.143 * row, -0.74 + 0.205 * (j + 0.5)],
          size: [0.165, 0.135, 0.198],
          twist: 0,
          arch: false,
        });
  }
  for (const centre of [-0.71, 0.71])
    for (let i = 0; i < 14; i++) {
      const angle = ((i + 0.5) * Math.PI) / 14;
      bricks.push({
        point: [centre + 0.576 * Math.cos(angle), 1.4 + 0.576 * Math.sin(angle), -0.735],
        size: [0.119, 0.169, 0.126],
        twist: angle + Math.PI / 2,
        arch: true,
      });
    }
  const courses = createInstancedMesh(engine, roundedBoxGeometry(1, 1, 1, 2, 0.047), brick, bricks.length);
  courses.root.name = 'Muffle kiln brick bond and arch';
  shadows.add(courses);
  draws.push(courses);
  bricks.forEach(({ point: [x, y, z], size: [a, b, c], twist, arch }, i) => {
    const s = Math.sin(twist),
      t = Math.cos(twist);
    courses.instances.setMatrixAt(i, [a * t, a * s, 0, 0, -b * s, b * t, 0, 0, 0, 0, c, 0, x, y, z, 1]);
    const grains = 0.73 + 0.26 * seed(i, 12);
    const tint = arch ? [0.51, 0.37, 0.25] : x < 0 ? [0.28, 0.235, 0.207] : [0.235, 0.31, 0.32];
    courses.instances.setColorAt(i, [...tint.map((v) => grains * v), 1]);
  });

  const [bottom, top] = heightOfDoor;
  const [rear, front] = depthOfDoor;
  const mid = (bottom + top) / 2;
  const doorway = front - rear;
  for (const z of [rear - 0.125, front + 0.126]) {
    box('Partition shoulder', [0, 1, z], [0.145, 2, 0.25], ceramic);
    box('Seat for inspection pane', [0.074, 1, z], [0.031, 1.98, 0.079], iron, 0.013);
    for (const y of [0.19, 1.16, 1.83])
      box('Recessed aperture fastener', [0.101, y, z], [0.036, 0.025, 0.055], bronze, 0.009);
  }
  box('Throat lintel', [0, (top + 2) / 2, 0], [0.145, 2 - top, doorway], ceramic);
  box('Raised throat sill', [0, bottom / 2, 0], [0.145, bottom, doorway], dark);
  for (const z of [rear, front]) box('Lapped throat hinge', [0.084, mid, z], [0.05, top - bottom, 0.059], iron);
  box('Shutter head rail', [0.091, top, 0], [0.094, 0.092, doorway + 0.11], bronze);
  const plate = box('Closed throat shutter', [0.044, mid, 0], [0.06, top - bottom, doorway], iron, 0.011);
  const bolts = [rear + 0.109, 0, front - 0.109].map((z) =>
    box('Shutter batten', [0.08, mid, z], [0.016, 1.3, 0.031], bronze, 0.005),
  );
  const portals = [plate, ...bolts];

  for (const [x, z] of [
    [-0.59, -0.145],
    [-0.49, 0.18],
  ]) {
    box('Recessed heat deck', [x, 0.031, z], [0.41, 0.062, 0.28], iron, 0.016);
    for (let i = 0; i < 6; i++)
      box('Heated fireclay rib', [x - 0.162 + 0.065 * i, 0.067, z], [0.041, 0.03, 0.24], near, 0.009);
  }
  const ware = material({ color: '#796155', roughness: 0.62, map: fireclay });
  const crock = (radius) =>
    latheGeometry(
      [
        [0.012, 0],
        [0.76, 0],
        [0.94, 0.11],
        [1.0, 0.55],
        [1.02, 0.91],
        [0.99, 1.04],
        [0.84, 1.06],
        [0.82, 0.92],
        [0.85, 0.59],
        [0.78, 0.16],
        [0.012, 0.13],
      ].map(([r, y]) => [r * radius, y * radius]),
      40,
    );
  for (const [x, z, radius] of [
    [-1.06, -0.51, 0.2],
    [0.8, -0.55, 0.23],
    [1.24, -0.48, 0.155],
  ]) {
    box('Fireclay saggar shelf', [x, 0.037, z], [0.45, 0.074, 0.42], ceramic);
    make('Stacked saggar', crock(radius), ware, [x, 0.075, z]);
    if (radius > 0.16) make('Stacked saggar', crock(radius * 0.88), ware, [x, 0.075 + radius, z]);
  }
  box('Cutaway window sill', [0, 0.025, 0.766], [3.055, 0.065, 0.065], iron, 0.013);
  for (const x of [-1.489, 1.489]) box('Cutaway window jamb', [x, 1.005, 0.74], [0.049, 2.018, 0.081], iron, 0.016);

  return {
    show(open, emittedNearFloor) {
      for (const panel of portals) panel.root.visible = !open;
      // This is a display accent driven by the current nearby radiant source, distinct from the volumetric field.
      near.emissiveIntensity = 1.25 * (1 - Math.exp(-0.82 * emittedNearFloor));
    },
    dispose() {
      for (const draw of draws) draw.dispose();
      for (const look of looks) look.dispose();
      fireclay.dispose();
    },
  };
}

function observe(emission, smoke) {
  let total = 0;
  let right = 0;
  let xMoment = 0;
  let yMoment = 0;
  let peak = 0;
  let nearFloor = 0;
  eachCell((x, y, z, i) => {
    const e = emission[i];
    const a = origin[0] + x * spacing;
    const b = origin[1] + y * spacing;
    const c = origin[2] + z * spacing;
    const flow = e * cellVolume;
    total += flow;
    if (x >= gap.faceX) right += flow;
    xMoment += flow * a;
    yMoment += flow * b;
    peak = Math.max(peak, e);
    if (x < gap.faceX) nearFloor += flow / ((a + 0.55) ** 2 + b * b + c * c + 0.18 ** 2);
  });
  return {
    total,
    right,
    meanX: total ? xMoment / total : 0,
    meanY: total ? yMoment / total : 0,
    peak,
    nearFloor,
    anomaly: Math.max(...smoke.temperature()),
  };
}

export async function mountFlameEmissionFilm() {
  const { FlameEmission } = await import('@margoengine/physics/flame-emission');
  const { temperature, supply, particles } = reservoir();
  async function make(open) {
    const smoke = await SmokeFlowSolver.load();
    const light = await FlameEmission.load({
      densityField: smoke.densityField,
      temperatureField: smoke.temperatureField,
    });
    const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, cellSize: 16, memory: worldMemory(false) });
    world.add(
      smoke,
      {
        cells,
        spacing,
        origin,
        referenceTemperature: ambient,
        doorway: { ...gap, opensAt: open ? cue : 16 },
        initial: { temperature },
        source: { density: particles, temperature: supply, startsAt: 0.25, endsAt: 2.82 },
      },
      cell,
    );
    world.add(light, { cellCount: count, referenceTemperature: ambient, massAbsorption: 1 }, cell);
    return { world, smoke, light, zero: world.takeSnapshot(), current: 0, accepted: new Map(), saved: undefined };
  }
  const [open, closed] = await Promise.all([make(true), make(false)]);
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [2.19, 2.51, 4.65], target: [-0.02, 0.84, -0.017], fov: 35, near: 0.1, far: 22 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  engine.scene.background = '#1c2830';
  engine.lighting.direction.set([0.425, 0.655, 0.623, 0.71]);
  engine.lighting.radiance.set([1.1, 1.28, 1.45, 0.61]);
  engine.lighting.ambient.set([0.41, 0.51, 0.6]);
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-2.03, -0.29, -1.36], max: [2.03, 2.2, 1.3] },
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
  });
  const kiln = chamber(engine, shadows);
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.15, dither: false });
  // Gray source is predominantly infrared at these temperatures. A warm false-color transfer makes it legible in
  // the existing volume-scattering renderer. The raw emission does not get interpreted as a visible RGB spectrum.
  const volume = new DensityVolume({ voxelSize: spacing, origin, density: 0.23, color: [1, 0.52, 0.19] });
  const fog = VolumetricFog.attach(engine, {
    density: 0,
    volumes: volume,
    ambient: [2.32, 1.46, 0.78],
    anisotropy: 0,
    temporal: 0,
    grid: [88, 52, 96],
    range: 8.3,
  });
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
  await shadows.ready;
  await waitForPipelines(draw);

  function project([x, y, z]) {
    const m = engine.camera.matrix;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [
      0.5 * width * (1 + (m[0] * x + m[4] * y + m[8] * z + m[12]) / w),
      0.5 * height * (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w),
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
    async sample({ tick, action, control = false, visualGate, showEmission = true, showFloor = showEmission }) {
      const take = control ? closed : open;
      if (action === 'restore') {
        if (take.saved?.tick !== tick) throw new Error('Restore the kilning emission state at its saved frame.');
        take.world.restoreSnapshot(take.saved.bytes);
      } else if (tick < take.current) take.world.restoreSnapshot(take.zero.bytes);
      take.world.advance(tick);
      take.current = tick;
      const snapshot = take.world.takeSnapshot();
      const earlier = take.accepted.get(tick);
      if (earlier && (earlier.length !== snapshot.bytes.length || earlier.some((v, i) => v !== snapshot.bytes[i])))
        throw new Error('The accepted heat, flow, and emission grid must replay byte for byte.');
      if (!earlier) take.accepted.set(tick, snapshot.bytes);
      if (action === 'save') take.saved = { tick, bytes: snapshot.bytes };
      const field = take.light.readEmission();
      if (field.length !== count || field.some((n) => n < 0 || !Number.isFinite(n)))
        throw new Error('Both view passes must read the finite accepted emission grid.');
      const state = observe(field, take.smoke);
      volume.clear();
      if (showEmission)
        eachCell((x, y, z, i) => {
          if (field[i] > 0) volume.set(x, y, z, field[i]);
        });
      kiln.show(visualGate ?? (!control && tick > cue * fps), showFloor ? state.nearFloor : 0);
      fog.resetTime();
      await waitForPipelines(draw);
      return {
        tick,
        state,
        work: take.smoke.work(),
        hash: snapshot.hash,
        upper: project([0.6, 1.54, 0.14]),
        floor: project([-0.55, 0.066, 0.09]),
        image: await capture(),
      };
    },
    async dispose() {
      fog.dispose();
      volume.dispose();
      tone.dispose();
      kiln.dispose();
      shadows.dispose();
      output.destroy();
      target.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
