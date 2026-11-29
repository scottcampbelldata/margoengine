import { EngineKernel } from '/packages/core/dist/index.js';
import { cylinderGeometry } from '/packages/geometry/dist/index.js';
import { roundedBoxGeometry } from '/packages/geometry/dist/extras.js';
import { createMesh, Material } from '/packages/materials/dist/index.js';
import { FlipSolver } from '/packages/physics/dist/flip.js';
import { PhysicsWorld } from '/packages/physics/dist/world.js';
import { PostStack } from '/packages/post/dist/stack.js';
import { ParticleLiquid } from '/packages/water/dist/liquid.js';
import { waitForPipelines } from '/scripts/support/gpu-ready.js';

const picture = [576, 324];
const fps = 60;
const step = 0.085;
const cells = [26, 10, 8];
const bed = 0.14;
const origin = [(-cells[0] * step) / 2, bed, (-cells[2] * step) / 2];
const obstacle = { min: [13 * step, 0, 2 * step], max: [16 * step, 3 * step, 6 * step] };
const diffuseOpacity = 0.7;

// An authored bench flume in metres, informed by Kleefsman et al. (2005), not a reconstruction of its data.
function placeFlume(engine) {
  const surfaces = [];
  const meshes = [];
  const material = (color, roughness, metalness = 0) => {
    const surface = new Material({ color, roughness, metalness });
    surfaces.push(surface);
    return surface;
  };
  const put = (shape, surface, name, point) => {
    const mesh = createMesh(engine, shape, surface);
    mesh.root.name = name;
    mesh.root.setPosition(point);
    meshes.push(mesh);
    return mesh;
  };
  const box = (name, point, size, surface, bevel = 0.008) =>
    put(roundedBoxGeometry(...size, 2, bevel), surface, name, point);
  const tiles = ['#aab4a9', '#a5b0a4', '#9faa9f', '#a7b1a2'].map((c) => material(c, 0.8));
  const edge = material('#273c45', 0.5, 0.32);
  const metal = material('#758991', 0.44, 0.53);
  const ruler = material('#303938', 0.65, 0.24);
  const marks = material('#dacaa0', 0.64);
  const yellow = material('#bb8235', 0.53, 0.28);
  const block = material('#627178', 0.74, 0.17);
  const stage = material('#37474c', 0.91);
  box('Laboratory floor', [0, -0.17, 0], [10, 0.1, 9], stage);
  box('Flume base casting', [0, 0.066, 0], [2.35, 0.133, 0.81], edge, 0.025);
  for (let i = 0; i < 13; i++)
    for (let j = 0; j < 4; j++)
      box(
        'Unglazed ceramic flume lining',
        [origin[0] + (2 * i + 1) * step, bed - 0.016, origin[2] + (2 * j + 1) * step],
        [2 * step - 0.002, 0.032, 2 * step - 0.002],
        tiles[(3 * i + j * j) % tiles.length],
        0.001,
      );
  box('Rear flume wall', [0, 0.363, -0.365], [2.29, 0.45, 0.05], edge);
  box('Rear wall guard strip', [0, 0.585, -0.36], [2.3, 0.023, 0.068], metal);
  box('Front cutaway threshold', [0, 0.113, 0.365], [2.29, 0.05, 0.052], metal, 0.004);
  for (const side of [-1, 1]) {
    const x = side * 1.133;
    box('Flume end wall', [x, 0.38, 0], [0.056, 0.48, 0.71], edge);
    box('Wall cap', [x, 0.628, 0], [0.083, 0.028, 0.72], metal);
    box('Flume support', [side * 0.82, -0.029, 0], [0.062, 0.186, 0.74], edge);
  }
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 0.48;
    box('Stiffened flume apron', [x, 0.05, 0.418], [0.35, 0.085, 0.025], edge, 0.004);
    for (const d of [-0.14, 0.14]) {
      const cap = put(cylinderGeometry(0.01, 0.01, 0.008, 12), metal, 'Hex fastener', [x + d, 0.054, 0.434]);
      cap.root.setRotation([Math.PI / 2, 0, 0]);
    }
  }
  const blockSize = obstacle.max.map((value, axis) => value - obstacle.min[axis]);
  const blockCentre = blockSize.map((length, axis) => origin[axis] + obstacle.min[axis] + length / 2);
  box('Fixed instrumented sill', blockCentre, blockSize, block, 0.003);
  const face = blockCentre[1] + blockSize[1] / 2;
  for (const z of [-0.09, 0, 0.09])
    put(cylinderGeometry(0.013, 0.013, 0.005, 16), metal, 'Flush pressure gauge', [blockCentre[0], face, z]);
  for (const x of [-0.595, -0.05, 0.61]) {
    box('Surveyed gauge scale', [x, 0.36, -0.335], [0.059, 0.39, 0.009], ruler, 0.002);
    for (let j = 1; j <= 9; j++) {
      const length = j % 2 === 0 ? 0.036 : 0.019;
      box('Flume depth index', [x + length / 4, 0.166 + 0.04 * j, -0.329], [length, 0.0024, 0.002], marks, 0.0005);
    }
    box('Gauge warning enamel', [x, 0.568, -0.331], [0.056, 0.009, 0.012], yellow, 0.002);
  }
  return () => {
    for (const mesh of meshes) mesh.dispose();
    for (const surface of surfaces) surface.dispose();
  };
}

export async function mountFlipWhitewater() {
  const solver = new FlipSolver();
  const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, seed: 27 }).add(solver, {
    cells,
    cellSize: step,
    origin,
    solids: [obstacle],
    initial: (x, y) => x < 6 * step && y < 6 * step,
  });
  const zero = world.takeSnapshot();
  const snapshots = new Map();
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:576px;height:324px';
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: picture,
    antialias: false,
    camera: { position: [0.9, 1.57, 2.65], target: [0, 0.34, 0], fov: 39, near: 0.035, far: 20 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  gpu.pushErrorScope('validation');
  engine.scene.background = '#41545c';
  engine.lighting.direction.set([-0.65, 0.7, 0.46, 1.4]);
  engine.lighting.radiance.set([0.96, 0.98, 1, 0.85]);
  engine.lighting.ambient.set([0.39, 0.46, 0.51]);
  const removeFlume = placeFlume(engine);
  const stack = PostStack.attach(engine);
  const [width, height] = picture;
  const renderTarget = gpu.createTexture({
    size: picture,
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const pixelBuffer = gpu.createBuffer({
    size: width * height * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color: renderTarget } };
  const draw = async () => {
    engine.render({ delta: 0, views: [view] });
    await gpu.queue.onSubmittedWorkDone();
  };
  const spacing = step / 2;
  const velocities = new Float32Array(solver.count * 3);
  const positions = new Float32Array(solver.count * 3);
  const source = { positions, velocities };
  // The capture uses FLIP's interpolated flow at every accepted world-space position. The diffuse settings are
  // presentation scales for this centimetre-resolution tank. They are not fitted to the MARIN dataset.
  const whitewater = {
    maxParticles: 8192,
    support: step,
    timeStep: 1 / fps,
    kineticEnergy: [0.015, 0.19],
    trappedAir: [0.35, 2.5],
    trappedAirRate: 950,
    waveCrestRate: 950,
    radius: 0.009,
    opacity: diffuseOpacity,
    particleMass: 1000 * spacing ** 3,
    seed: 186,
    sprayProbe: { height: bed + obstacle.max[1] },
  };
  let liquid;
  let tick = 0;
  let saved;
  const update = () => {
    solver.positions(positions);
    const velocity = [0, 0, 0];
    for (let i = 0; i < positions.length; i += 3) {
      solver.velocityAt(positions[i], positions[i + 1], positions[i + 2], velocity);
      velocities.set(velocity, i);
    }
    liquid.update();
  };
  const reinitialize = async () => {
    world.restoreSnapshot(zero.bytes);
    tick = 0;
    if (liquid) stack.removeEffect(liquid);
    whitewater.opacity = diffuseOpacity;
    solver.positions(positions);
    velocities.fill(0);
    liquid = new ParticleLiquid({
      particles: source,
      radius: 0.026,
      color: [0.89, 0.98, 1],
      absorption: [1.4, 0.32, 0.22],
      whitewater,
    });
    stack.addEffect(liquid, 0);
    await draw();
    await liquid.ready();
    await waitForPipelines(draw);
  };
  await reinitialize();

  async function show(target, action = 'advance') {
    if (target < tick || action === 'restore') await reinitialize();
    whitewater.opacity = diffuseOpacity;
    while (tick < target) {
      world.advance(++tick);
      update();
      await draw();
    }
    if (action === 'restore') {
      if (saved?.tick !== target) throw new Error('Restore the flume at its saved tick.');
      // Rebuild the renderer-owned diffuse history from tick zero and restore the signed liquid state.
      // The GPU diffuse pool is visual state and is not part of the world's snapshot.
      world.restoreSnapshot(saved.bytes);
    }
    const snapshot = world.takeSnapshot();
    const earlier = snapshots.get(target);
    if (earlier && (earlier.length !== snapshot.bytes.length || snapshot.bytes.some((v, i) => v !== earlier[i])))
      throw new Error('The flume must replay all accepted FLIP world bytes exactly.');
    if (!earlier) snapshots.set(target, snapshot.bytes);
    if (action === 'save') saved = { tick: target, bytes: snapshot.bytes };
    const counts = await liquid.readWhitewater();
    await draw();
    let front = origin[0];
    let overtopping = 0;
    for (let i = 0; i < positions.length; i += 3) {
      front = Math.max(front, positions[i]);
      if (positions[i] > blockNear && positions[i] < blockFar && positions[i + 1] > bed + obstacle.max[1])
        overtopping++;
    }
    return { hash: snapshot.hash, tick, counts, front, overtopping, fluid: solver.count };
  }

  const blockNear = origin[0] + obstacle.min[0] - step;
  const blockFar = origin[0] + obstacle.max[0] + step;
  async function checkSprayProbe(z, replace = false) {
    // The flume replay is complete. Reuse its stack with one liquid effect at a time.
    if (liquid) {
      stack.removeEffect(liquid);
      liquid = undefined;
    }
    const centres = new Float32Array([-0.03125, -0.625, 0, 0.03125, -0.625, 0]);
    const water = {
      maxParticles: 17,
      support: 0.125,
      timeStep: 1 / 16,
      kineticEnergy: [0, 1],
      trappedAir: [0, 1],
      trappedAirRate: 100000,
      waveCrestRate: 0,
      particleMass: 1,
      sprayNeighbours: 3,
      gravity: [0, -8, 0],
      sprayProbe: { height: 0, x: [-1, 1], z },
    };
    const probe = new ParticleLiquid({
      particles: { positions: centres, velocities: new Float32Array([2, 8, 0, -2, 8, 0]) },
      radius: 0.04,
      whitewater: water,
    });
    stack.addEffect(probe, 0);
    try {
      await draw();
      await probe.ready();
      await waitForPipelines(draw);
      const birth = await probe.readWhitewater();
      if (replace) {
        // The ring fills again, with every newborn above the plane this time.
        centres[1] = centres[4] = 2;
      } else water.trappedAirRate = 0;
      probe.update();
      await draw();
      const next = await probe.readWhitewater();
      if (replace) return { birth, next };
      probe.update();
      await draw();
      const through = await probe.readWhitewater();
      await draw();
      const held = await probe.readWhitewater();
      // These carriers fall back through the aperture after completing their ballistic arcs.
      for (let i = 0; i < 36; i++) {
        probe.update();
        await draw();
      }
      const landed = await probe.readWhitewater();
      return { birth, next, through, held, landed };
    } finally {
      stack.removeEffect(probe);
    }
  }

  return {
    show,
    checkSprayProbe,
    async pixels() {
      const encoder = gpu.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: renderTarget }, { buffer: pixelBuffer, bytesPerRow: width * 4 }, picture);
      gpu.queue.submit([encoder.finish()]);
      await pixelBuffer.mapAsync(GPUMapMode.READ);
      const bytes = new Uint8ClampedArray(pixelBuffer.getMappedRange()).slice();
      pixelBuffer.unmap();
      const still = document.createElement('canvas');
      still.width = width;
      still.height = height;
      still.getContext('2d').putImageData(new ImageData(bytes, width, height), 0, 0);
      return still.toDataURL('image/png').split(',')[1];
    },
    async drawClear() {
      whitewater.opacity = 0;
      await draw();
      return world.takeSnapshot().hash;
    },
    async drawShutter(exposure) {
      whitewater.sprayExposure = exposure;
      await draw();
      return world.takeSnapshot().hash;
    },
    async dispose() {
      if (liquid) stack.removeEffect(liquid);
      stack.dispose();
      removeFlume();
      pixelBuffer.destroy();
      renderTarget.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
