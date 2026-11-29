import { EngineKernel } from '@margoengine/core';
import { Fog } from '@margoengine/environment/main';
import { icosahedronGeometry } from '@margoengine/geometry';
import { computeVertexNormals } from '@margoengine/geometry/utils';
import { createInstancedMesh, createMesh, Material, Texture } from '@margoengine/materials';
import { RockfallSolver } from '@margoengine/physics/rockfall';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Sky } from '@margoengine/sky';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const fields = 15;
const density = 2640;
const rate = { num: 60, den: 1 };
const clamp = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => x * x * (3 - 2 * x);
const mix = (a, b, x) => a + (b - a) * x;

function noiseKey(i, j, k = 0) {
  let seed = Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x85ebca6b) ^ Math.imul(k, 0xc2b2ae35);
  seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
  return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296;
}

function noise(x, z) {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const u = smooth(x - i);
  const v = smooth(z - j);
  return mix(mix(noiseKey(i, j), noiseKey(i + 1, j), u), mix(noiseKey(i, j + 1), noiseKey(i + 1, j + 1), u), v);
}

const surfaces = [
  [0.53, 1, 0, 0],
  [0, 1, 0, 0],
  [0.91, 1, 0, -5.32],
  [-0.84, 1, 0, -12.6],
  [0, 1, 0.72, -4.32],
  [0, 1, -0.72, -4.32],
];

const planes = surfaces.map(([a, b, c, d]) => {
  const norm = Math.hypot(a, b, c);
  return { normal: [a / norm, b / norm, c / norm], offset: d / norm };
});

function bed(x, z) {
  return Math.max(...surfaces.map(([a, b, c, d]) => (d - a * x - c * z) / b));
}

// The granitic release scar and shadowed talus apron are styled from Yosemite's Glacier Point photographs
// (USGS OFR 99-0385, figures 1A–2). This is an authored small rockfall, with no reconstruction of a specific event.
function terrain(x, z) {
  const outskirts = smooth(clamp((Math.abs(z) - 7) / 8));
  const texture = 1.9 * noise(x / 4 + 21, z / 3 + 11) + 0.6 * noise(x / 1.4, z / 1.6);
  const strata = 1.2 * (Math.cos(x * 0.21 + z * 0.36) + 1);
  const bank = Math.max(-19, Math.min(19, z));
  const foreground = 0.48 * Math.max(0, z - 19);
  const rearRidge = Math.min(12, Math.max(0, -19 - z)) * (0.22 + 0.66 * noise(x / 8, 51));
  return bed(x, bank) + outskirts * (texture + strata) - foreground + rearRidge;
}

function quaternion(angle, direction) {
  const n = Math.hypot(...direction);
  const w = Math.cos(angle / 2);
  return [...direction.map((v) => (v * Math.sin(angle / 2)) / n), w];
}

function release() {
  const rocks = [];
  const create = (x, z, clearance, radius, variant) => {
    const angle = 2 * Math.PI * noiseKey(variant, 73);
    return {
      position: [x, bed(x, z) + radius * 1.36 + clearance, z],
      radius,
      mass: (density * 4 * Math.PI * radius ** 3) / 3,
      velocity: [0.38 + 0.65 * noiseKey(variant, 18), -0.15, 0.34 * (noiseKey(variant, 41) - 0.5)],
      rotation: quaternion(angle, [1, 2 + noiseKey(variant, 9), -1 + noiseKey(variant, 34)]),
    };
  };
  for (let level = 0; level < 2; level++)
    for (let row = 0; row < 9; row++)
      for (let col = 0; col < 8; col++) {
        const i = rocks.length;
        const x = -13.35 + 0.79 * col + 0.095 * noiseKey(i, 5) + 0.32 * Math.sin(0.96 * row);
        const z = -3.05 + 0.75 * row + 0.1 * noiseKey(i, 51);
        const radius = 0.15 + 0.19 * noiseKey(i, 2) ** 1.6;
        const clear = 0.24 + 0.93 * level + 0.14 * noiseKey(i, 87);
        rocks.push(create(x, z, clear, radius, i));
      }
  rocks.push(create(-12.2, -0.72, 2.8, 0.47, 240), create(-13.3, 1.1, 3.7, 0.51, 241));
  return rocks;
}

function stoneTexture() {
  const size = 128;
  const data = new Uint8Array(4 * size * size);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = (i / size) * 2 * Math.PI;
      const v = (j / size) * 2 * Math.PI;
      const seams = 0.52 * Math.sin(7 * u + 9 * v + 1.5 * Math.sin(4 * v)) + 0.48 * Math.cos(12 * u - 3 * v);
      const fracture = Math.max(0, seams - 0.49);
      const feldspar = noiseKey(i, j, 14);
      const light = Math.round(192 + 61 * feldspar - 88 * fracture);
      data.set([light, light, light, 255], 4 * (i + j * size));
    }
  return new Texture({ data, width: size, height: size }, { wrapS: 'repeat', wrapT: 'repeat' });
}

function land(engine, rockMap) {
  const xs = Array.from(new Set([...Array.from({ length: 241 }, (_, i) => -30 + i / 4), -14, 0, 15])).sort(
    (a, b) => a - b,
  );
  const zs = Array.from({ length: 285 }, (_, i) => -31 + i / 4);
  const positions = new Float32Array(xs.length * zs.length * 3);
  const uvs = new Float32Array(xs.length * zs.length * 2);
  const colors = new Float32Array(positions.length);
  const indices = [];
  const at = (i, j) => i + j * xs.length;
  for (let j = 0; j < zs.length; j++)
    for (let i = 0; i < xs.length; i++) {
      const word = at(i, j);
      const x = xs[i];
      const z = zs[j];
      const y = terrain(x, z);
      positions.set([x, y, z], 3 * word);
      uvs.set([x / 2.5, -z / 2.5], 2 * word);
      const ripple = noise(x / 2.1 + 10, z / 1.7) * 0.69 + noise(x / 0.72, z / 0.84) * 0.31;
      const bone = 0.28 + 0.18 * ripple;
      const grass = smooth(clamp((Math.abs(z) - 4.45 + 1.3 * ripple) / 2.4));
      const granitic = 0.35 + 0.4 * smooth(clamp((y - 7.5) / 7.5));
      const bare = Math.max(0.8 * (1 - grass), granitic);
      colors.set(
        [
          mix(0.073 + 0.071 * ripple, bone, bare),
          mix(0.093 + 0.107 * ripple, bone * 0.91, bare),
          mix(0.041 + 0.048 * ripple, bone * 0.78, bare),
        ],
        3 * word,
      );
      if (i + 1 < xs.length && j + 1 < zs.length) {
        indices.push(word, at(i, j + 1), word + 1, word + 1, at(i, j + 1), at(i + 1, j + 1));
      }
    }
  const material = new Material({
    color: [1, 1, 1, 1],
    map: rockMap,
    roughness: 0.92,
    diffuseRoughness: 0.57,
  });
  const mesh = createMesh(
    engine,
    computeVertexNormals({
      positions,
      normals: new Float32Array(positions.length),
      colors,
      uvs,
      indices: Uint32Array.from(indices),
    }),
    material,
  );
  return { mesh, material };
}

function specimen(variant) {
  const source = icosahedronGeometry(1, 1);
  const { indices, uvs } = source;
  const positions = new Float32Array(indices.length * 3);
  const colors = new Float32Array(indices.length * 3);
  const chart = new Float32Array(indices.length * 2);
  const faces = Uint32Array.from(indices, (_, i) => i);
  for (let i = 0; i < indices.length; i++) {
    const k = indices[i];
    const p = source.positions.subarray(3 * k, 3 * k + 3);
    const mineral = noiseKey(Math.round(12 * p[0]), Math.round(12 * p[1]), Math.round(12 * p[2]) + variant);
    const layer = 0.84 + 0.16 * mineral;
    const shear = variant & 1 ? 0.075 : -0.075;
    const bound = Math.max(1, Math.hypot(p[0] + shear * p[1], p[1], p[2]));
    positions.set([(layer * (p[0] + shear * p[1])) / bound, (layer * p[1]) / bound, (layer * p[2]) / bound], 3 * i);
    const facet = 0.27 + 0.15 * noiseKey(Math.floor(i / 3), 11, variant);
    colors.set([facet, facet * (0.87 + 0.09 * mineral), facet * (0.71 + 0.12 * mineral)], 3 * i);
    chart.set(uvs.subarray(2 * k, 2 * k + 2), 2 * i);
  }
  return computeVertexNormals({
    positions,
    normals: new Float32Array(positions.length),
    colors,
    uvs: chart,
    indices: faces,
  });
}

// The irregular display meshes are contained in their native collision spheres. Sphere rows supply every centre,
// radius and quaternion. Fully supported on WebGPU and the compatibility renderer via instanced Margo glTF PBR.
function place(out, i, x, y, z, r, a, b, c, d) {
  const index = 16 * i;
  out.set(
    [
      r * (1 - 2 * (b * b + c * c)),
      r * 2 * (a * b + c * d),
      r * 2 * (a * c - b * d),
      0,
      r * 2 * (a * b - c * d),
      r * (1 - 2 * (a * a + c * c)),
      r * 2 * (b * c + a * d),
      0,
      r * 2 * (a * c + b * d),
      r * 2 * (b * c - a * d),
      r * (1 - 2 * (a * a + b * b)),
      0,
      x,
      y,
      z,
      1,
    ],
    index,
  );
}

function stones(engine, materials, rows, rockMap) {
  const placeCount = rows.length / fields;
  const variants = Array.from({ length: 4 }, (_, variant) => {
    const inventory = Array.from({ length: placeCount }, (_, i) => i).filter((i) => i % 4 === variant);
    const mesh = createInstancedMesh(engine, specimen(variant), materials, inventory.length);
    for (let i = 0; i < inventory.length; i++) {
      const k = noiseKey(inventory[i], 86, variant);
      mesh.instances.setColorAt(i, [0.74 + 0.26 * k, 0.72 + 0.27 * k, 0.67 + 0.31 * k, 1]);
    }
    return { mesh, inventory, matrix: new Float32Array(16 * inventory.length) };
  });
  const backgroundMaterial = new Material({
    color: [0.56, 0.56, 0.52, 1],
    map: rockMap,
    roughness: 0.97,
  });
  const scenery = [];
  for (let i = 0; i < 295; i++) {
    const x = -21 + 45 * noiseKey(i, 40);
    const z = i < 212 ? (i % 2 ? 1 : -1) * (7.2 + 8.1 * noiseKey(i, 60)) : 16.2 + 13 * noiseKey(i, 60);
    const r = 0.12 + 0.65 * noiseKey(i, 91) ** 3;
    scenery.push([x, terrain(x, z) + 0.49 * r, z, r, ...quaternion(5 * noiseKey(i, 26), [1, 0.5, 0.3])]);
  }
  const stock = createInstancedMesh(engine, specimen(7), backgroundMaterial, scenery.length);
  const stockPoses = new Float32Array(16 * scenery.length);
  for (let i = 0; i < scenery.length; i++) place(stockPoses, i, ...scenery[i]);
  stock.instances.setMatrices(0, stockPoses);
  return {
    meshes: [...variants.map((variant) => variant.mesh), stock],
    refresh(accepted, frozen) {
      for (const { mesh, inventory, matrix } of variants) {
        for (let i = 0; i < inventory.length; i++) {
          const at = fields * inventory[i];
          const orientation = frozen ? rows : accepted;
          place(
            matrix,
            i,
            accepted[at],
            accepted[at + 1],
            accepted[at + 2],
            accepted[at + 3],
            ...orientation.subarray(at + 11, at + 15),
          );
        }
        mesh.instances.setMatrices(0, matrix);
      }
    },
    dispose() {
      for (const { mesh } of variants) mesh.dispose();
      stock.dispose();
      backgroundMaterial.dispose();
    },
  };
}

function report(rows, initial) {
  let energy = 0;
  let spin = 0;
  let rotation = 0;
  let error = 0;
  let mass = 0;
  let centre = 0;
  let support = 0;
  let apron = 0;
  let count = 0;
  for (let start = 0; start < rows.length; start += fields) {
    const [x, y, z, r, m, vx, vy, vz, wx, wy, wz, qx, qy, qz, qw] = rows.subarray(start, start + fields);
    const linear2 = vx * vx + vy * vy + vz * vz;
    const spin2 = wx * wx + wy * wy + wz * wz;
    energy += 0.5 * m * linear2 + 0.2 * m * r * r * spin2;
    spin = Math.max(spin, Math.sqrt(spin2));
    const dot =
      qx * initial[start + 11] + qy * initial[start + 12] + qz * initial[start + 13] + qw * initial[start + 14];
    rotation = Math.max(rotation, 2 * Math.acos(clamp(Math.abs(dot))));
    error = Math.max(error, Math.abs(1 - Math.hypot(qx, qy, qz, qw)));
    const gap = Math.min(...planes.map(({ normal: [a, b, c], offset }) => a * x + b * y + c * z - offset - r));
    if (gap < 0.045 && linear2 < 0.25 ** 2) support++;
    if (x > 0) apron++;
    mass += m;
    centre += m * x;
    count += 1;
  }
  return { energy, spin, rotation, error, mass, centre: centre / mass, support, apron, count };
}

export async function mountRockfallFilm() {
  // The denser half-metre blocks need stiffer contact on impact. Use 1,920 Hz so that same stiffness resolves the fines.
  const solver = await RockfallSolver.load({ rate: 5 });
  const world = new PhysicsWorld({ rate }).add(solver, {
    grains: release(),
    planes,
    normalStiffness: 1_500_000,
    dampingRatio: 0.3,
    slidingFriction: 0.64,
    rollingFriction: 0.14,
  });
  const launch = world.takeSnapshot();
  const initial = solver.grains();
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    exactSize: [width, height],
    antialias: false,
    backend: 'webgpu',
    camera: { position: [8, 24.5, 36], target: [-1, 3.7, 0], fov: 37, near: 0.4, far: 170 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  const sky = Sky.attach(engine, {
    sunDirection: [0.78, 0.7, -0.35],
    timeScale: 0,
    turbidity: 2.25,
    exposure: -0.15,
    lighting: { intensity: 3.25, ambient: { day: [0.45, 0.52, 0.63], night: [0.012, 0.018, 0.027] } },
  });
  const haze = Fog.attach(engine, { color: '#aab7c4', near: 40, far: 128, heightFalloff: 0.03, height: 4 });
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-22, -1, -11], max: [20, 15, 11] },
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
  });
  const rockMap = stoneTexture();
  const hillside = land(engine, rockMap);
  const material = new Material({ color: [1, 1, 1, 1], map: rockMap, roughness: 0.92 });
  const rocks = stones(engine, material, initial, rockMap);
  for (const mesh of [hillside.mesh, ...rocks.meshes]) {
    haze.add(mesh);
    shadows.add(mesh);
  }
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.06, dither: false });
  const frame = gpu.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const readback = gpu.createBuffer({
    size: width * height * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color: frame } };
  const output = document.createElement('canvas');
  output.width = width;
  output.height = height;
  const context = output.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  rocks.refresh(initial, false);
  await waitForPipelines(draw);
  let current = 0;
  let saved;
  const accepted = new Map([[0, launch.bytes]]);

  async function capture() {
    const encoder = gpu.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: frame }, { buffer: readback, bytesPerRow: width * 4 }, [width, height]);
    gpu.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const pixels = new Uint8ClampedArray(readback.getMappedRange()).slice();
    readback.unmap();
    context.putImageData(new ImageData(pixels, width, height), 0, 0);
    return output.toDataURL('image/png').split(',')[1];
  }

  return {
    async sample({ tick, action, frozen = false }) {
      if (action === 'restore') {
        if (saved?.tick !== tick) throw new Error('Restore the named rockfall snapshot at its saved tick.');
        world.restoreSnapshot(saved.bytes);
        current = tick;
      } else if (tick < current) {
        world.restoreSnapshot(launch.bytes);
        current = 0;
      }
      world.advance(tick);
      current = tick;
      const rows = solver.grains();
      if (!rows.every(Number.isFinite)) throw new Error('The rockfall should publish finite accepted rows.');
      rocks.refresh(rows, frozen);
      await waitForPipelines(draw);
      const snapshot = world.takeSnapshot();
      const earlier = accepted.get(tick);
      if (
        earlier &&
        (snapshot.bytes.length !== earlier.length || snapshot.bytes.some((byte, i) => byte !== earlier[i]))
      )
        throw new Error('Restore all accepted rockfall snapshot bytes before drawing the same frame.');
      if (!earlier) accepted.set(tick, snapshot.bytes);
      if (action === 'save') saved = { tick, bytes: snapshot.bytes };
      return {
        tick,
        state: report(rows, initial),
        work: solver.work(),
        hash: world.hash(),
        image: await capture(),
      };
    },
    async dispose() {
      shadows.dispose();
      haze.dispose();
      rocks.dispose();
      hillside.mesh.dispose();
      hillside.material.dispose();
      material.dispose();
      rockMap.dispose();
      sky.dispose();
      tone.dispose();
      frame.destroy();
      readback.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
