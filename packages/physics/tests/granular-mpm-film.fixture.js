import { EngineKernel } from '@margoengine/core';
import { icosahedronGeometry } from '@margoengine/geometry';
import { computeVertexNormals } from '@margoengine/geometry/utils';
import { createInstancedMesh, createMesh, Material, Texture } from '@margoengine/materials';
import { TerrainBed } from '@margoengine/physics/earth';
import { PhysicsWorld, worldMemory } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Sky } from '@margoengine/sky';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 768;
const height = 432;
const pitch = 0.046;
const spacing = 0.075;
const bedShape = { columns: 176, rows: 128, width: 11, depth: 8, centre: [0, 0] };
const clamp = (t) => Math.max(0, Math.min(1, t));
const smooth = (t) => clamp(t) ** 2 * (3 - 2 * clamp(t));
const mix = (a, b, t) => a + (b - a) * t;

function seed(a, b, c = 0) {
  let n = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function noise(x, z) {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const u = smooth(x - i);
  const v = smooth(z - j);
  return mix(mix(seed(i, j), seed(i + 1, j), u), mix(seed(i, j + 1), seed(i + 1, j + 1), u), v);
}

// Scoured rock and a small wind-packed release, styled after the U.S. Avalanche Center's wind slab and
// debris photographs. Dimensions and material setup form an authored shot, independent of measured validation.
function chute(x, z) {
  const distance = Math.abs(z - 0.15 * x);
  const slope = Math.log1p(Math.exp(-7 * (x + 0.14))) * (0.8 / 7);
  const banks = smooth((distance - 0.19) / 0.86) * (0.18 + 0.49 * noise(x * 1.1 + 13, z * 1.8));
  const stratum = 0.072 * (noise(5.1 * x + 3.2 * z, z * 2.2) - 0.5);
  const rubble = 0.07 * noise(x * 7.4, z * 7.4) * (0.2 + 0.8 * smooth((distance - 0.17) / 0.5));
  const shoulder = smooth((-z - 1.15) / 1.3) * (0.54 + 0.58 * noise(0.6 * x + 5, 2.3 * z));
  return slope + banks + stratum + rubble + shoulder;
}

function release(bed) {
  const points = [];
  for (let k = 0; k < 11; k++)
    for (let i = 0; i < 13; i++) {
      const x = -1.59 + pitch * (i + (seed(i, k, 23) - 0.5) * 0.37);
      const z = -0.49 + pitch * (k + (seed(i, k, 3) - 0.5) * 0.38);
      const rim = ((i - 6) / 7.2) ** 2 + ((k - 5) / 6.1) ** 2;
      const thickness = 0.062 + 0.157 * (1 - rim) + 0.025 * seed(i, k, 2);
      for (let j = 0; (j + 0.25) * pitch < thickness; j++) {
        const px = x + pitch * (seed(i, k, j + 26) - 0.5) * 0.61;
        const pz = z + pitch * (seed(i, k, j + 31) - 0.5) * 0.61;
        const y = bed.sample(px, pz).elevation + (1.21 + j + 0.42 * seed(i, k, j)) * pitch;
        points.push({ position: [px, y, pz], volume: pitch ** 3, velocity: [0.28, -0.05, 0.02] });
      }
    }
  return points;
}

function slateTexture() {
  const size = 128;
  const data = new Uint8Array(4 * size * size);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = (i / size) * 2 * Math.PI;
      const v = (j / size) * 2 * Math.PI;
      const split = Math.cos(5 * u + 3 * v + 1.8 * Math.sin(3 * v - 2 * u));
      const crystal = seed(i, j, 75);
      const vein = smooth((split - 0.67) / 0.33) * smooth((Math.sin(5 * u - 2 * v) + 0.45) / 1.45);
      const light = Math.round(190 + 59 * crystal - 19 * vein);
      data.set([light, light, light, 255], (i + j * size) * 4);
    }
  return new Texture({ data, width: size, height: size }, { wrapS: 'repeat', wrapT: 'repeat' });
}

function valley(engine, terrain, map) {
  const { columns, rows, width: w, depth } = bedShape;
  const count = (columns + 1) * (rows + 1);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const indices = new Uint32Array(columns * rows * 6);
  const index = (i, j) => i * (rows + 1) + j;
  let face = 0;
  for (let i = 0; i <= columns; i++)
    for (let j = 0; j <= rows; j++) {
      const at = index(i, j);
      const x = (w * i) / columns - w / 2;
      const z = (depth * j) / rows - depth / 2;
      const elevation = terrain.elevations[at];
      positions.set([x, elevation, z], 3 * at);
      uvs.set([x / 0.87, -z / 0.87], 2 * at);
      const grain = noise(6.7 * x, 6.7 * z);
      const mica = noise(2.2 * x + 8, 1.6 * z + 7);
      const line = Math.abs(Math.sin(6.3 * x + 9.7 * z + 1.3 * grain));
      const sediment = 0.11 + 0.065 * grain + 0.093 * smooth((line - 0.52) / 0.48);
      const lee = smooth((-z - 0.66 + 0.13 * Math.sin(x * 2.4) + 0.38 * mica) / 0.32);
      const snow = lee * smooth((noise(x * 1.2 + 3, z * 1.8) - 0.37) / 0.33);
      colors.set(
        [
          mix(sediment * (0.8 + 0.38 * mica), 0.6, snow),
          mix(sediment * (0.84 + 0.17 * mica), 0.66, snow),
          mix(sediment * (0.96 + 0.17 * mica), 0.72, snow),
        ],
        3 * at,
      );
      if (i < columns && j < rows) {
        const b = index(i, j + 1);
        const c = index(i + 1, j);
        indices.set([at, b, c, c, b, index(i + 1, j + 1)], face);
        face += 6;
      }
    }
  const material = new Material({ color: [1, 1, 1, 1], roughness: 0.91, diffuseRoughness: 0.44, map });
  const mesh = createMesh(
    engine,
    computeVertexNormals({ positions, normals: new Float32Array(positions.length), colors, uvs, indices }),
    material,
  );
  return { mesh, material };
}

function stoneProfiles() {
  const shape = icosahedronGeometry(1, 1, false);
  const { positions } = shape;
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = positions.subarray(i, i + 3);
    const fracture = mix(0.65, 1.15, noise(8 * x + 3 * y, 6 * z + 5 * y));
    positions.set([fracture * (x + 0.16 * y), fracture * 0.56 * y, fracture * (z + 0.12 * x)], i);
  }
  return computeVertexNormals(shape);
}

function pose(matrices, i, x, y, z, r, aspect, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  matrices.set([r * c, 0, -r * s, 0, 0, r * aspect, 0, 0, r * s, 0, r * c, 0, x, y, z, 1], 16 * i);
}

function scree(engine, terrain, map) {
  const material = new Material({ color: [0.24, 0.25, 0.26, 1], roughness: 0.98, map });
  const count = 89;
  const mesh = createInstancedMesh(engine, stoneProfiles(), material, count);
  const matrices = new Float32Array(16 * count);
  for (let i = 0; i < count; i++) {
    const x = -3.8 + 7.2 * seed(i, 68);
    const z = (i % 2 ? -1 : 1) * (0.77 + 1.9 * seed(i, 51)) + 0.15 * x;
    const r = 0.045 + 0.21 * seed(i, 64) ** 3;
    const y = terrain.sample(x, z).elevation + r * 0.08;
    pose(matrices, i, x, y, z, r, 1, 2 * Math.PI * seed(i, 4));
    const base = 0.57 + 0.43 * seed(i, 68, 32);
    mesh.instances.setColorAt(i, [base, 0.91 * base, 0.83 * base, 1]);
  }
  mesh.instances.setMatrices(0, matrices);
  return { mesh, material };
}

function snowGrains(engine, count) {
  const shape = icosahedronGeometry(1, 1);
  const { positions } = shape;
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = positions.subarray(i, i + 3);
    const p = 0.88 + 0.24 * noise(4.4 * x + 3 * y, 5.2 * z + 2 * y);
    positions.set([p * x, p * y, p * z], i);
  }
  const material = new Material({ color: [0.82, 0.88, 0.94, 1], roughness: 0.96, diffuseRoughness: 0.53 });
  const mesh = createInstancedMesh(engine, computeVertexNormals(shape), material, count);
  const matrices = new Float32Array(16 * count);
  const angles = Array.from({ length: count }, (_, i) => 2 * Math.PI * seed(i, 12));
  for (let i = 0; i < count; i++) {
    const variation = 0.82 + 0.18 * seed(i, 19, 7);
    mesh.instances.setColorAt(i, [variation, variation, 0.96 * variation + 0.04, 1]);
  }
  return {
    mesh,
    material,
    update(points) {
      for (let i = 0; i < points.length; i++) {
        const {
          position: [x, y, z],
          referenceVolume,
          logPlasticVolume,
        } = points[i];
        const r = 0.69 * Math.cbrt(referenceVolume * Math.exp(logPlasticVolume));
        pose(matrices, i, x, y, z, r, 0.94, angles[i]);
      }
      mesh.instances.setMatrices(0, matrices);
    },
  };
}

function observation(state, bed) {
  let mass = 0;
  let meanX = 0;
  let meanY = 0;
  let energy = 0;
  let resting = 0;
  let settledMass = 0;
  let apronMass = 0;
  let compressedMass = 0;
  let minGap = Infinity;
  for (const {
    position: [x, y, z],
    velocity: [u, v, w],
    mass: m,
    logPlasticVolume,
  } of state) {
    const speed2 = u * u + v * v + w * w;
    const gap = y - bed.sample(x, z).elevation;
    minGap = Math.min(minGap, gap);
    meanX += m * x;
    meanY += m * y;
    energy += 0.5 * m * speed2;
    mass += m;
    if (logPlasticVolume < Math.log(0.97)) compressedMass += m;
    if (x > -0.15) apronMass += m;
    if (speed2 < 0.07 ** 2) {
      resting += m;
      if (gap < spacing) settledMass += m;
    }
  }
  return {
    mass,
    meanX: meanX / mass,
    meanY: meanY / mass,
    energy,
    deposited: apronMass / mass,
    supported: settledMass / mass,
    resting: resting / mass,
    compressed: compressedMass / mass,
    minGap,
  };
}

function equalBytes(actual, expected) {
  return actual.length === expected.length && !actual.some((byte, i) => byte !== expected[i]);
}

export async function mountGranularMpm() {
  const { GranularMpmSolver } = await import('@margoengine/physics/granular-mpm');
  async function make(shared) {
    const world = new PhysicsWorld({ memory: worldMemory(shared), rate: { num: 60, den: 1 } });
    const terrain = new TerrainBed();
    world.add(terrain, { ...bedShape, elevations: chute });
    const points = release(terrain.bed);
    const solver = await GranularMpmSolver.load();
    world.add(solver, {
      points,
      bed: terrain.bed,
      spacing,
      // The selected rate reserves wave-speed headroom for compaction hardening at the chute's toe.
      rate: 6,
      groundFriction: 0.48,
      materials: [{ kind: 'snow', density: 340, young: 85_000 }],
    });
    return { world, terrain: terrain.bed, solver, count: points.length };
  }

  const plain = await make(false);
  const shared = await make(true);
  const { world, solver, terrain, count } = plain;
  const launch = world.takeSnapshot().bytes;
  const sharedLaunch = shared.world.takeSnapshot().bytes;
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    exactSize: [width, height],
    antialias: false,
    backend: 'webgpu',
    camera: { position: [0.73, 1.88, 2.98], target: [-0.17, 0.52, -0.05], fov: 37, near: 0.09, far: 25 },
  });
  const gpu = engine.gpu;
  const faults = [];
  engine.scene.background = '#a7bbc9';
  engine.onError = (error) => faults.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => faults.push(error.message));
  gpu.pushErrorScope('validation');
  const sky = Sky.attach(engine, {
    sunDirection: [0.57, 0.68, 0.42],
    timeScale: 0,
    turbidity: 2.45,
    exposure: -0.26,
    lighting: { intensity: 2.55, ambient: { day: [0.43, 0.52, 0.65], night: [0.018, 0.023, 0.039] } },
  });
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-3.5, -0.09, -2], max: [2.8, 2.8, 2.0] },
    resolution: 1536,
    filter: 'pcf',
    jitter: false,
  });
  const map = slateTexture();
  const ground = valley(engine, terrain, map);
  const rocks = scree(engine, terrain, map);
  const snow = snowGrains(engine, count);
  for (const { mesh } of [ground, rocks, snow]) shadows.add(mesh);
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.17, dither: false });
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
  const output = document.createElement('canvas');
  output.width = width;
  output.height = height;
  const context = output.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  const readSamples = () => Array.from({ length: count }, (_, i) => solver.sample(i));
  const initial = readSamples();
  snow.update(initial);
  await waitForPipelines(draw);

  let current = 0;
  let saved;
  const observed = new Map([[0, launch]]);

  async function capture() {
    const encoder = gpu.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: color }, { buffer: readback, bytesPerRow: width * 4 }, [width, height]);
    gpu.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const pixels = new Uint8ClampedArray(readback.getMappedRange()).slice();
    readback.unmap();
    context.putImageData(new ImageData(pixels, width, height), 0, 0);
    return output.toDataURL('image/png').split(',')[1];
  }

  return {
    async sample({ tick, action, freezeAtRelease = false }) {
      if (action === 'restore') {
        if (saved?.tick !== tick) throw new Error('Restore the saved granular snapshot at its recorded tick.');
        world.restoreSnapshot(saved.bytes);
        shared.world.restoreSnapshot(saved.sharedBytes);
      } else if (tick < current) {
        world.restoreSnapshot(launch);
        shared.world.restoreSnapshot(sharedLaunch);
      }
      world.advance(tick);
      shared.world.advance(tick);
      current = tick;
      const bytes = world.takeSnapshot().bytes;
      const sharedBytes = shared.world.takeSnapshot().bytes;
      if (!equalBytes(sharedBytes, bytes)) throw new Error('Plain and shared MPM accepted snapshot bytes must match.');
      const earlier = observed.get(tick);
      if (earlier && !equalBytes(bytes, earlier)) throw new Error('Replay must restore every accepted world byte.');
      if (!earlier) observed.set(tick, bytes);
      if (action === 'save') saved = { tick, bytes, sharedBytes };
      const points = readSamples();
      snow.update(freezeAtRelease ? initial : points);
      await waitForPipelines(draw);
      return {
        tick,
        particles: count,
        nodes: solver.activeNodes,
        receipt: observation(points, terrain),
        hash: world.hash(),
        image: await capture(),
      };
    },
    async dispose() {
      shadows.dispose();
      for (const { mesh, material } of [ground, rocks, snow]) {
        mesh.dispose();
        material.dispose();
      }
      map.dispose();
      tone.dispose();
      sky.dispose();
      color.destroy();
      readback.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { faults, validation };
    },
  };
}
