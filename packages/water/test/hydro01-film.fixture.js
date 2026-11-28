import { EngineKernel, PbrMaterial } from '@margoengine/core';
import { boxGeometry, computeVertexNormals, cylinderGeometry, geometryData, toGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { PbrMaterial as SurfaceMaterial, createMesh } from '@margoengine/materials';
import { BED_FIELD, TerrainBed, bedFromPort } from '@margoengine/physics/earth';
import { SURFACE_WATER_FIELD, SURFACE_WATER_LAYOUT, ShallowWaterSolver } from '@margoengine/physics/hydro';
import { PhysicsWorld, regionWords, worldMemory } from '@margoengine/physics/world';
import { PostStack } from '@margoengine/post/stack';
import { Font, Text, TextRenderer } from '@margoengine/text';
import { Tonemap } from '@margoengine/tonemap';
import { Water } from '@margoengine/water';
import { WaveQuery } from '@margoengine/water/query';
import { ShallowWaterSurface } from '@margoengine/water/shallow-surface';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 768,
  height = 448,
  fps = 60;
const cue = 13,
  approach = 150,
  backed = 252,
  passage = 330,
  end = 570;
const nx = 48,
  nz = 24,
  dx = 0.15;
const length = nx * dx,
  breadth = nz * dx,
  origin = [-length / 2, -breadth / 2];
const shape = { columns: nx, rows: nz, width: length, depth: breadth, centre: [0, 0] };
const cell = [-8, 1, 4],
  first = 0.4,
  last = 5,
  ramp = 0.8,
  peak = 0.22;
const barrier = 0.64,
  halfGap = 0.45,
  halfWall = 0.15;
const floor = (x, z) => 0.062 - 0.016 * x + 0.022 * (z / (breadth / 2)) ** 2;
const unit = (number) => Math.min(1, Math.max(0, number));
const flow = (t) => peak * unit((t - first) / ramp) * unit((last - t) / ramp);
const gauges = [
  [-1.425, 0.075],
  [-0.225, 0.675],
  [0.075, 0.075],
  [0.375, 0.075],
  [0.375, 0.825],
  [1.875, 0.075],
  [2.925, 0.075],
  [0.075, 0.675],
];

async function makeTake(controlsFlow) {
  const world = new PhysicsWorld({
    rate: { num: fps, den: 1 },
    gravity: [0, -9.81, 0],
    cellSize: 64,
    seed: 2752,
    memory: worldMemory(false),
  }).add(new TerrainBed(), { ...shape, elevations: floor }, cell);
  const bed = bedFromPort(world.memory, world.fields.port(BED_FIELD.name), shape);
  const water = await ShallowWaterSolver.load({ threads: 1 });
  const inflows = Array.from({ length: 8 }, (_, i) => ({
    position: [-2.925, dx * (i - 3.5)],
    discharge: (t) => flow(t) / 8,
  }));
  // Two concrete abutments leave a real 0.90 m opening, with exactly 6 cells across it.
  const buildings = [
    { min: [-halfWall, -breadth / 2], max: [halfWall, -halfGap], height: barrier },
    { min: [-halfWall, halfGap], max: [halfWall, breadth / 2], height: barrier },
  ];
  world.add(
    water,
    { bed, inflows, roughness: 0.022, sides: { maxX: 'open' }, buildings: controlsFlow ? buildings : [] },
    cell,
  );
  return { world, water, bed, controlsFlow, frame: 0, saved: new Map([[0, world.takeSnapshot()]]), visited: new Map() };
}

function exact(actual, expected) {
  if (actual.length !== expected.length || actual.some((value, i) => value !== expected[i]))
    throw new Error('Restore every accepted soil, height, momentum and water-ledger byte for the requested frame.');
}

function seek(take, frame, action) {
  const { world, saved, visited } = take;
  if (action === 'restore') {
    const checkpoint = saved.get(frame);
    world.restoreSnapshot(checkpoint.bytes);
    exact(world.takeSnapshot().bytes, checkpoint.bytes);
  } else {
    if (frame < take.frame) world.restoreSnapshot(saved.get(0).bytes);
    if (frame !== take.frame) world.advance(frame);
  }
  take.frame = frame;
  const snapshot = world.takeSnapshot();
  if (visited.has(frame)) exact(snapshot.bytes, visited.get(frame));
  visited.set(frame, snapshot.bytes);
  if (action === 'save') saved.set(frame, snapshot);
  return snapshot.hash;
}

function accepted(take) {
  const { world, water } = take;
  const port = world.fields.port(SURFACE_WATER_FIELD.name);
  const words = regionWords(world.memory, port.region);
  if (port.region.layout !== SURFACE_WATER_LAYOUT || port.region.type !== 'f32' || words.length !== nx * nz * 3)
    throw new Error('Read the renderer witness from the signed, accepted shallow-water grid.');
  let bankedVolume = 0,
    wet = 0;
  for (let i = 0; i < words.length; i += 3) {
    const depth = words[i];
    if (!(Number.isFinite(depth) && depth >= 0))
      throw new Error('Keep registered accepted water depth finite and nonnegative.');
    bankedVolume += depth * dx * dx;
    if (depth > 0.003) wet++;
  }
  const samples = gauges.map(([x, z]) => {
    const state = water.sample(x, z);
    const i = Math.floor((x - origin[0]) / dx),
      j = Math.floor((z - origin[1]) / dx);
    if (Math.fround(state.depth) !== words[3 * (j * nx + i)])
      throw new Error('Use the same accepted gauge depth as the registered surface field.');
    return state;
  });
  return {
    cell: port.cell,
    volume: water.volume(),
    bankedVolume,
    wet,
    samples,
    budget: water.budget,
    substeps: water.work.substeps,
  };
}

function buildBed(engine, bed) {
  const pos = [],
    uv = [],
    index = [],
    color = [];
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      const x = origin[0] + i * dx,
        z = origin[1] + j * dx,
        y = bed.sample(x, z).elevation;
      pos.push(x, y, z);
      uv.push(i / nx, j / nz);
      const grain = Math.sin(x * 8.1 + z * 12.2) * Math.cos(x * 4.6 - z * 9.3) * 0.013;
      const lane = Math.abs(z) < 0.61 ? 1 : 0;
      color.push(0.3 - 0.05 * lane + grain, 0.28 - 0.045 * lane + grain, 0.235 - 0.02 * lane + grain, 1);
      if (i < nx && j < nz) {
        const a = i + j * (nx + 1),
          b = a + nx + 1;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  const data = computeVertexNormals(geometryData(pos, new Float32Array(pos.length), uv, index));
  data.colors = Float32Array.from(color);
  createMesh(engine, data, new SurfaceMaterial({ vertexColors: true, roughness: 0.91 }));
}

function raceway(engine, bed) {
  const slate = new PbrMaterial({ color: '#49575e', roughness: 0.79 });
  const lime = new PbrMaterial({ color: '#aeaa98', roughness: 0.9 });
  const ochre = new PbrMaterial({ color: '#baa57e', roughness: 0.79 });
  const charcoal = new PbrMaterial({ color: '#485a54', roughness: 0.75 });
  const gauge = new PbrMaterial({ color: '#d8ceb1', roughness: 0.73 });
  const steel = new PbrMaterial({ color: '#517785', roughness: 0.66 });
  const slab = (dimensions, material, centre, root, r = 0.023) =>
    engine
      .createMesh(root)
      .setGeometry(toGeometry(roundedBoxGeometry(...dimensions, 2, r)))
      .setMaterial(material)
      .setPosition(centre);
  const block = (dimensions, material, centre, root) =>
    engine
      .createMesh(root)
      .setGeometry(toGeometry(boxGeometry(...dimensions)))
      .setMaterial(material)
      .setPosition(centre);
  slab([length + 0.6, 0.27, breadth + 0.59], slate, [0, -0.16, 0], undefined, 0.047);
  buildBed(engine, bed);
  for (const side of [-1, 1]) {
    const z = side * (breadth / 2 + 0.16);
    const wall = slab([length + 0.23, 0.61, 0.33], lime, [0, 0.26, z], undefined, 0.039);
    wall.setRotation([0, 0, -0.013]);
    const cap = slab([length + 0.27, 0.054, 0.37], ochre, [0, 0.575, z], undefined, 0.02);
    cap.setRotation([0, 0, -0.013]);
    for (const x of [-2.8, -1.4, 0, 1.4, 2.8]) {
      block([0.016, 0.004, 0.27], charcoal, [x, 0.607 - 0.013 * x, z]);
    }
  }
  slab([0.33, 0.64, breadth + 0.22], lime, [-length / 2 - 0.16, 0.3, 0], undefined, 0.038);
  slab([0.35, 0.048, breadth + 0.24], ochre, [-length / 2 - 0.16, 0.635, 0], undefined, 0.018);
  slab([0.42, 0.54, 1.41], steel, [-3.65, 0.58, 0], undefined, 0.038);
  const pipe = toGeometry(cylinderGeometry(0.09, 0.09, 0.54, 16));
  for (const z of [-0.47, -0.16, 0.16, 0.47])
    engine
      .createMesh()
      .setGeometry(pipe)
      .setMaterial(steel)
      .setPosition([-3.33, 0.4, z])
      .setRotation([0, 0, Math.PI / 2]);
  for (const x of [-2.1, -0.56, 1.1, 2.04]) {
    slab([0.1, 0.36, 0.058], gauge, [x, 0.3, -breadth / 2 + 0.004], undefined, 0.016);
    for (let i = 0; i < 5; i++)
      block([i % 2 === 0 ? 0.075 : 0.044, 0.009, 0.008], charcoal, [x, 0.16 + i * 0.063, -breadth / 2 + 0.038]);
  }
  // Stained tile rules under the water make the real refracting front readable in the camera.
  for (const x of [-1.35, -1.05, -0.75, -0.45, 0.45, 0.75, 1.05, 1.35, 1.65, 1.95, 2.25])
    block([0.014, 0.003, 1.4], gauge, [x, bed.sample(x, 0).elevation + 0.005, 0]);
  const walls = engine.createMesh();
  walls.name = 'Demountable civil sluice';
  for (const side of [-1, 1]) {
    const z = side * (halfGap + (breadth / 2 - halfGap) / 2);
    const y = bed.sample(0, z).elevation;
    slab([2 * halfWall, barrier, breadth / 2 - halfGap], lime, [0, y + barrier / 2, z], walls, 0.035);
    slab(
      [2 * halfWall + 0.045, 0.043, breadth / 2 - halfGap + 0.036],
      ochre,
      [0, y + barrier + 0.016, z],
      walls,
      0.017,
    );
    slab([0.034, 0.5, 0.08], steel, [halfWall + 0.015, y + 0.34, side * (halfGap + 0.061)], walls, 0.012);
  }
  return walls;
}

export async function mountHydroFilm() {
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [3.8, 6.42, 8.2], target: [-0.14, 0.16, 0.18], fov: 39, near: 0.11, far: 83 },
  });
  engine.scene.background = '#273d47';
  engine.lighting.direction.set([-0.48, 0.76, 0.55, 1.78]);
  engine.lighting.radiance.set([1, 0.93, 0.8, 1]);
  engine.lighting.ambient.set([0.45, 0.56, 0.66]);
  const takes = await Promise.all([makeTake(true), makeTake(false)]);
  const wall = raceway(engine, takes[0].bed);
  const stack = PostStack.attach(engine, [new Tonemap({ curve: 'neutral', exposure: -0.15 })]);
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  const terrain = gpu.createTexture({
    size: [nx, nz],
    format: 'r32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const heights = Float32Array.from(
    { length: nx * nz },
    (_, i) =>
      takes[0].bed.sample(origin[0] + ((i % nx) + 0.5) * dx, origin[1] + (Math.floor(i / nx) + 0.5) * dx).elevation,
  );
  gpu.queue.writeTexture({ texture: terrain }, heights, { bytesPerRow: nx * 4 }, [nx, nz]);
  const surface = Water.attach(engine, {
    height: -1,
    size: [length, breadth],
    terrain: { heightmap: () => terrain, origin, size: [length, breadth] },
    segments: 96,
    foamDistance: 0.018,
    color: [0.032, 0.16, 0.155],
    whitecaps: 0,
    chop: 0,
    waves: [{ direction: [1, 0], amplitude: 0, wavelength: 4 }],
    depth: () => stack.depthTexture,
    sceneColor: () => stack.sceneTexture,
    lights: [{ direction: [-0.35, 0.62, -0.69, 1], radiance: [0.97, 1.18, 1.3] }],
  });
  let active = takes[0];
  const source = {
    shape,
    sample: (x, z, out) => active.water.sample(x, z, out),
  };
  const surfaceMirror = ShallowWaterSurface.attach(engine, { surface, source });
  const labels = TextRenderer.attach(engine);
  const title = new Font({ family: 'Arial, sans-serif', weight: 700 });
  const meta = new Font({ family: 'Arial, sans-serif', weight: 500 });
  labels.add(
    new Text({
      text: 'A metered surge through the sluice',
      position: [-3.55, 1.21, -1.85],
      font: title,
      fontSize: 0.28,
      color: '#e6eeea',
      billboard: true,
      onTop: true,
    }),
  );
  const subtitle = labels.add(
    new Text({
      text: '0.90 m opening',
      position: [-3.55, 0.88, -1.85],
      font: meta,
      fontSize: 0.135,
      color: '#c3d4d2',
      billboard: true,
      onTop: true,
    }),
  );
  const receipt = labels.add(
    new Text({
      text: 'Release',
      position: [0.64, -0.12, breadth / 2 + 0.43],
      font: meta,
      fontSize: 0.134,
      color: '#d1ded9',
      billboard: true,
      onTop: true,
    }),
  );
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
  await waitForPipelines(draw);
  return {
    cue,
    approach,
    backed,
    passage,
    end,
    fps,
    first,
    last,
    ramp,
    peak,
    gauges,
    nx,
    nz,
    dx,
    cell,
    async sample({ editFrame, action, measure = false, showWall = true }) {
      const frame = Math.max(0, Math.min(end, editFrame - cue));
      const states = [];
      for (const take of takes) {
        const hash = seek(take, frame, action),
          state = accepted(take);
        active = take;
        wall.visible = take.controlsFlow && showWall;
        subtitle.text = take.controlsFlow ? '0.90 m opening · same inflow pulse' : 'Full width · matching inflow pulse';
        receipt.text = `+${(frame / fps).toFixed(2)} s · ${(1000 * state.budget.inflow).toFixed(0)} L metered`;
        surface.resetTime();
        surface.setTime(frame / fps);
        await waitForPipelines(draw);
        const query = measure ? await WaveQuery.capture(surface) : undefined;
        const drawn = query ? gauges.map(([x, z]) => query.heightAt(x, z) ?? null) : undefined;
        const encoder = gpu.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture: target }, { buffer: output, bytesPerRow: width * 4 }, [width, height]);
        gpu.queue.submit([encoder.finish()]);
        await output.mapAsync(GPUMapMode.READ);
        const rgba = new Uint8ClampedArray(output.getMappedRange()).slice();
        output.unmap();
        pixels.putImageData(new ImageData(rgba, width, height), 0, 0);
        states.push({ hash, ...state, drawn, image: encoded.toDataURL('image/png').split(',')[1] });
      }
      return { frame, matrix: Array.from(engine.camera.matrix), states };
    },
    async dispose() {
      surfaceMirror.dispose();
      surface.dispose();
      labels.dispose();
      terrain.destroy();
      target.destroy();
      output.destroy();
      for (const { water } of takes) water[Symbol.dispose]?.();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
