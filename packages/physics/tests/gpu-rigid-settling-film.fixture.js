import { EngineKernel } from '@margoengine/core';
import { sphereGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { Material, createInstancedMesh, createMesh } from '@margoengine/materials';
import { RigidSphereSettlingSolver } from '@margoengine/physics/gpu-rigid';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const rate = 120;
const release = 12;
const radius = 0.006;
const pitch = 0.0132;
const gravity = 9.81;
const lower = [-0.25, 0, -0.17];
const upper = [0.25, 0.46, 0.17];
const maximumTravel = 0.028;

function suspendedGrains() {
  const rows = [];
  for (let level = 0; level < 6; level++) {
    for (let z = 0; z < 9; z++) {
      for (let x = 0; x < 12; x++) {
        rows.push(
          (x - 5.5) * pitch + ((level % 3) - 1) * 0.00062,
          0.18 + level * pitch,
          (z - 4) * pitch + ((level % 2) - 0.5) * 0.0015,
          radius,
        );
      }
    }
  }
  return Float32Array.from(rows);
}

function apparatus(engine, count, shadows) {
  const metal = new Material({ color: '#748083', metalness: 0.71, roughness: 0.39 });
  const rim = new Material({ color: '#758285', metalness: 0.62, roughness: 0.33 });
  const lining = new Material({ color: '#25393e', metalness: 0.02, roughness: 0.78 });
  const bench = new Material({ color: '#293a42', metalness: 0.02, roughness: 0.83 });
  const ticks = new Material({ color: '#b8c5c4', metalness: 0.28, roughness: 0.53 });
  const ceramic = new Material({ color: '#bc8c4f', metalness: 0, roughness: 0.48 });
  function part(dimensions, corner, position, material, castShadow = true) {
    const mesh = createMesh(engine, roundedBoxGeometry(...dimensions, 2, corner), material);
    mesh.root.setPosition(position);
    shadows.add(mesh, { castShadow });
    return mesh;
  }
  part([1.32, 0.052, 1.02], 0.018, [0.02, -0.061, 0.04], bench, false);
  part([0.538, 0.025, 0.377], 0.008, [0, -0.014, 0], metal);
  part([0.493, 0.004, 0.333], 0.0014, [0, -0.002, 0], lining, false);
  part([0.531, 0.042, 0.017], 0.004, [0, 0.016, -0.1785], rim);
  for (const sign of [-1, 1]) part([0.019, 0.038, 0.351], 0.004, [sign * 0.2595, 0.014, 0], rim);
  part([0.531, 0.019, 0.017], 0.003, [0, 0.0045, 0.1785], rim);
  for (let tenth = -10; tenth <= 10; tenth++) {
    const major = tenth % 5 === 0;
    part([0.00135, 0.00036, major ? 0.0069 : 0.00325], 0.00011, [tenth * 0.022, 0.0141, 0.1785], ticks, false);
  }
  const grains = createInstancedMesh(engine, sphereGeometry(1, 12, 8), ceramic, count);
  const tints = [
    [1.0, 0.93, 0.72, 1],
    [0.69, 0.68, 0.61, 1],
    [0.94, 0.85, 0.66, 1],
    [0.96, 0.94, 0.86, 1],
  ];
  for (let i = 0; i < count; i++) grains.instances.setColorAt(i, tints[(i * 13 + (i >> 3)) % tints.length]);
  shadows.add(grains);
  return grains;
}

function copyPose(instances, spheres, matrices) {
  for (let i = 0, j = 0; i < spheres.length; i += 4, j += 16) {
    matrices[j] = matrices[j + 5] = matrices[j + 10] = spheres[i + 3];
    matrices[j + 12] = spheres[i];
    matrices[j + 13] = spheres[i + 1];
    matrices[j + 14] = spheres[i + 2];
    matrices[j + 15] = 1;
  }
  instances.setMatrices(0, matrices);
}

function receipt(spheres, velocity) {
  const count = spheres.length / 4;
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  let heightSum = 0;
  let specificKineticEnergy = 0;
  let grounded = 0;
  let finite = true;
  for (let body = 0; body < count; body++) {
    const i = body * 4;
    const j = body * 3;
    const y = spheres[i + 1];
    const r = spheres[i + 3];
    minHeight = Math.min(minHeight, y);
    maxHeight = Math.max(maxHeight, y);
    heightSum += y;
    specificKineticEnergy += velocity[j] ** 2 + velocity[j + 1] ** 2 + velocity[j + 2] ** 2;
    if (y === r) grounded++;
    finite &&= [spheres[i], y, spheres[i + 2], r, velocity[j], velocity[j + 1], velocity[j + 2]].every(Number.isFinite);
  }
  return {
    count,
    minHeight,
    maxHeight,
    meanHeight: heightSum / count,
    specificKineticEnergy: specificKineticEnergy / (2 * count),
    grounded,
    finite,
  };
}

export async function mountGpuRigidSettlingFilm(compat) {
  const initial = suspendedGrains();
  const count = initial.length / 4;
  const solver = await RigidSphereSettlingSolver.load({ rate: 1 });
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, gravity: [0, -gravity, 0], seed: 23901 });
  const mass = (4 / 3) * Math.PI * radius ** 3 * 2500;
  world.add(solver, {
    spheres: initial,
    masses: new Float64Array(count).fill(mass),
    lower,
    upper,
    maxTravel: maximumTravel,
  });
  world.advance(0);

  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [0.59, 0.425, 0.8], target: [0, 0.119, 0], fov: 32, near: 0.028, far: 5 },
  });
  engine.scene.background = '#18282f';
  engine.lighting.direction.set([-0.51, 0.75, 0.42, 2.55]);
  engine.lighting.radiance.set([0.99, 0.92, 0.8, 1]);
  engine.lighting.ambient.set([0.54, 0.64, 0.77]);
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  const shadows = Shadows.attach(engine, {
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
    bounds: { min: [-0.72, -0.12, -0.6], max: [0.72, 0.48, 0.62] },
  });
  const grains = apparatus(engine, count, shadows);
  const matrices = new Float32Array(count * 16);
  copyPose(grains.instances, solver.spheres(), matrices);
  Tonemap.attach(engine, { curve: 'neutral', exposure: -0.1, dither: false });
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
  const buffer = document.createElement('canvas');
  buffer.width = width;
  buffer.height = height;
  const capture = buffer.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  await waitForPipelines(draw);

  let elapsed = 0;
  const snapshots = new Map([['initial', { elapsed, state: world.takeSnapshot().bytes }]]);
  return {
    release,
    rate,
    radius,
    gravity,
    count,
    async at({ frame, save, restore, compare, cpu = compat }) {
      if (restore) {
        const entry = snapshots.get(restore);
        elapsed = entry.elapsed;
        world.restoreSnapshot(entry.state);
      }
      const targetFrame = Math.max(0, frame - release);
      if (targetFrame < elapsed) throw new Error('Restore a checkpoint at or before the requested take.');
      while (elapsed < targetFrame) {
        if (!cpu) await solver.prepareGpu(gpu);
        world.advance(elapsed + 1);
        elapsed++;
      }
      const snapshot = world.takeSnapshot();
      if (save) snapshots.set(save, { elapsed, state: snapshot.bytes });
      if (compare) {
        const expected = snapshots.get(compare).state;
        if (snapshot.bytes.length !== expected.length || !snapshot.bytes.every((byte, i) => byte === expected[i]))
          throw new Error('Accepted grain snapshot differed from ' + compare + ' at tick ' + elapsed + '.');
      }

      const spheres = solver.spheres();
      copyPose(grains.instances, spheres, matrices);
      draw();
      draw();
      const encoder = gpu.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: target }, { buffer: output, bytesPerRow: width * 4 }, [width, height]);
      gpu.queue.submit([encoder.finish()]);
      await output.mapAsync(GPUMapMode.READ);
      const rgba = new Uint8ClampedArray(output.getMappedRange()).slice();
      output.unmap();
      capture.putImageData(new ImageData(rgba, width, height), 0, 0);
      return {
        elapsed,
        candidateBackend: solver.candidateBackend(),
        work: solver.work(),
        snapshot: snapshot.hash,
        snapshotBytes: snapshot.bytes.length,
        drawCalls: engine.stats.drawCalls,
        physical: receipt(spheres, solver.velocities()),
        image: buffer.toDataURL('image/png').split(',')[1],
      };
    },
    async dispose() {
      target.destroy();
      output.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      solver[Symbol.dispose]?.();
      engine.dispose();
      return { errors, validation };
    },
  };
}
