import { EngineKernel } from '@margoengine/core';
import { torusGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { computeVertexNormals } from '@margoengine/geometry/utils';
import { addHorse } from '@margoengine/horses';
import { stride } from '@margoengine/horses/gaits';
import { fitHorseHooves, horseJointTranslation, horsePose, poseHooves } from '@margoengine/horses/model';
import { createMesh, Material, Texture } from '@margoengine/materials';
import { PhysicsWorld, worldMemory } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const fps = 60;
const gravity = 9.81;
const deck = 0.142;
const support = { height: 1.65, amplitude: 0.022, frequency: 2.5, phase: Math.PI / 2 };
const supportStiffness = 40_000;
const seatStiffness = 20_000;
const seatGap = 0.15;
const horseMass = 500;
const riderMass = 70;
const emptyEquilibrium = support.height - (horseMass * gravity) / supportStiffness;
const ballastGap = seatGap - (riderMass * gravity) / seatStiffness;
const beltSpeed = 2.6;
const clamp = (v) => Math.min(1, Math.max(0, v));

function grain(a, b) {
  let n = Math.imul(a, 0x85ebca6b) ^ Math.imul(b, 0xc2b2ae35);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}

function surfaceMap(wood) {
  const size = 128;
  const pixels = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = (2 * Math.PI * i) / size;
      const v = (2 * Math.PI * j) / size;
      const fleck = grain(i, j);
      const texture = wood
        ? 0.55 + 0.055 * Math.sin(15 * u + 2 * Math.sin(2 * v) + 0.65 * Math.sin(v)) + 0.062 * Math.cos(3 * u + v)
        : 0.66 + 0.1 * Math.cos(32 * u) * Math.sin(32 * v) + 0.031 * Math.sin(7 * u - 9 * v);
      const value = Math.round(255 * (texture + 0.29 * fleck));
      pixels.set([value, value, value, 255], 4 * (i + j * size));
    }
  return new Texture({ data: pixels, width: size, height: size }, { wrapS: 'repeat', wrapT: 'repeat' });
}

function sheet(columns, rows, profile, thickness) {
  const top = (columns + 1) * (rows + 1);
  const positions = new Float32Array(top * 6);
  const uvs = new Float32Array(top * 4);
  const index = (i, j) => i + (columns + 1) * j;
  const faces = [];
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= columns; i++) {
      const u = i / columns;
      const v = j / rows;
      const a = index(i, j);
      const [x, y, z] = profile(2 * u - 1, 2 * v - 1);
      positions.set([x, y, z], 3 * a);
      positions.set([x, y - thickness, z], 3 * (a + top));
      uvs.set([u, v], 2 * a);
      uvs.set([u, v], 2 * (a + top));
      if (i === columns || j === rows) continue;
      const b = index(i + 1, j),
        c = index(i, j + 1),
        d = index(i + 1, j + 1);
      faces.push(a, c, b, b, c, d, a + top, b + top, c + top, b + top, d + top, c + top);
    }
  const rim = [];
  for (let i = 0; i < columns; i++) rim.push(index(i, 0));
  for (let j = 0; j < rows; j++) rim.push(index(columns, j));
  for (let i = columns; i > 0; i--) rim.push(index(i, rows));
  for (let j = rows; j > 0; j--) rim.push(index(0, j));
  rim.forEach((a, i) => {
    const b = rim[(i + 1) % rim.length];
    faces.push(a, b, b + top, a, b + top, a + top);
  });
  return computeVertexNormals({
    positions,
    normals: new Float32Array(positions.length),
    uvs,
    indices: Uint32Array.from(faces),
  });
}

// The sealed canvas test mass is a technical proxy for the rider COM in collected-trot experiments (Byström et al.
// 2009). The leather seat, quilted white pad, stirrup leathers and irons follow the British Horse Society tack plate.
function buildHall(engine, shadows) {
  const materials = [];
  const meshes = [];
  const woodMap = surfaceMap(true);
  const clothMap = surfaceMap(false);
  const tack = engine.createMesh();
  const ballast = engine.createMesh();
  const ruler = engine.createMesh();
  const weightIndex = engine.createMesh();
  const saddleIndex = engine.createMesh();
  const makeMaterial = (options) => {
    const material = new Material(options);
    materials.push(material);
    return material;
  };
  const build = (name, shape, look, point = [0, 0, 0], group) => {
    const mesh = createMesh(engine, shape, look);
    mesh.root.name = name;
    mesh.root.setPosition(point);
    if (group) mesh.root.setParent(group);
    shadows.add(mesh);
    meshes.push(mesh);
    return mesh;
  };
  const box = (name, point, size, look, radius = 0.012, group) =>
    build(name, roundedBoxGeometry(...size, 2, radius), look, point, group);
  const tiled = (name, point, size, look, axis, repeat) => {
    const shape = roundedBoxGeometry(...size, 2, 0.022);
    for (let i = 0; i < shape.positions.length / 3; i++) {
      shape.uvs[2 * i] = repeat * shape.positions[3 * i + axis];
      shape.uvs[2 * i + 1] = repeat * shape.positions[3 * i + 2];
    }
    return build(name, shape, look, point);
  };
  const wood = makeMaterial({ color: '#7c6144', map: woodMap, roughness: 0.84 });
  const post = makeMaterial({ color: '#554536', map: woodMap, roughness: 0.84 });
  const lime = makeMaterial({ color: '#9e9c87', map: clothMap, roughness: 0.96 });
  const footing = makeMaterial({ color: '#776552', map: clothMap, roughness: 0.98 });
  const pane = makeMaterial({
    color: '#adbac2',
    roughness: 0.53,
    emissive: [0.35, 0.53, 0.66],
    emissiveIntensity: 0.42,
  });
  const casing = makeMaterial({ color: '#49544d', roughness: 0.76, metalness: 0.48 });
  const rubber = makeMaterial({ color: '#313439', roughness: 0.96, map: clothMap });
  const guard = makeMaterial({ color: '#aa926b', roughness: 0.49, metalness: 0.56 });

  tiled('Indoor sand footing', [0, -0.075, 0], [17, 0.15, 25], footing, 0, 1.63);
  tiled('Far lime-plaster panel', [-2.83, 2.28, 0], [0.18, 4.56, 18], lime, 1, 1.91);
  for (let row = 0; row < 6; row++)
    box('Oak kickboard course', [-2.7, 0.092 + 0.163 * row, 0], [0.075, 0.158, 18.0], row % 2 ? wood : post, 0.013);
  box('Broad shoe rail', [-2.64, 1.043, 0], [0.17, 0.095, 18], wood, 0.019);
  for (const z of [-5.64, -2.8, 0.03, 2.93, 5.75])
    box('Riding hall timber post', [-2.62, 2.37, z], [0.19, 4.7, 0.16], post, 0.024);
  box('Window header', [-2.63, 3.45, 0], [0.16, 0.24, 18.0], post);
  for (const z of [-4.21, -1.39, 1.49, 4.36]) {
    box('Window surround', [-2.696, 2.58, z], [0.088, 1.52, 1.83], post, 0.026);
    box('Cool daylight from riding hall window', [-2.642, 2.58, z], [0.022, 1.33, 1.61], pane, 0.009);
    box('Window mullion', [-2.605, 2.58, z], [0.047, 1.41, 0.075], post);
    box('Window transom', [-2.605, 2.69, z], [0.047, 0.062, 1.7], post);
    box('Window ledge', [-2.59, 1.837, z], [0.17, 0.077, 1.88], wood, 0.015);
  }
  box('Belt chassis', [0, 0.054, 0.1], [1.46, 0.113, 3.62], casing, 0.044);
  box('Treadmill running belt', [0, deck - 0.018, 0.1], [1.11, 0.036, 3.54], rubber, 0.017);
  for (const x of [-0.62, 0.62]) {
    box('Low treadmill rail', [x, 0.121, 0.1], [0.1, 0.071, 3.6], casing, 0.021);
    for (const z of [-1.52, 1.72]) box('Rail end ferrule', [x, 0.115, z], [0.108, 0.072, 0.15], guard, 0.014);
  }

  const pad = makeMaterial({ color: '#c9c0a8', map: clothMap, roughness: 0.95 });
  const edge = makeMaterial({ color: '#b09d78', map: clothMap, roughness: 0.91 });
  const leather = makeMaterial({ color: '#372b26', roughness: 0.57, map: clothMap });
  const tackMetal = makeMaterial({ color: '#b7ac91', metalness: 0.8, roughness: 0.47 });
  const padContour = (u, v) => {
    const corner = 1 - 0.22 * Math.abs(v) ** 9;
    return [0.365 * u * corner, -0.032 - 0.277 * Math.abs(u) ** 1.57 + 0.021 * v, 0.324 * v];
  };
  build('Bound edge of the quilted pad', sheet(28, 30, padContour, 0.029), edge, [0, -0.013, 0], tack);
  build(
    'Quilted saddle pad',
    sheet(26, 28, (u, v) => padContour(u * 0.957, v * 0.97), 0.025),
    pad,
    [0, 0, 0],
    tack,
  );
  build(
    'English saddle skirts',
    sheet(
      24,
      26,
      (u, v) => [
        u * (0.275 - 0.044 * Math.abs(v)),
        0.007 - 0.183 * Math.abs(u) ** 1.5 + 0.037 * v * v,
        v * (0.275 - 0.028 * u * u),
      ],
      0.037,
    ),
    leather,
    [0, 0, 0],
    tack,
  );
  build(
    'Concave leather seat and cantle',
    sheet(
      22,
      26,
      (u, v) => [
        u * (0.142 + (0.041 * (1 - v)) / 2 - 0.051 * clamp((v + 0.25) / 1.25)),
        0.037 + 0.051 * Math.abs(v) ** 2.4 + 0.024 * clamp(-v) - 0.024 * u * u,
        v * 0.269,
      ],
      0.035,
    ),
    leather,
    [0, 0, 0],
    tack,
  );
  for (const side of [-1, 1]) {
    box('Stirrup leather', [0.324 * side, -0.33, 0.04], [0.018, 0.45, 0.047], leather, 0.008, tack);
    const iron = build(
      'Stirrup iron',
      torusGeometry(0.065, 0.011, 12, 32),
      tackMetal,
      [0.327 * side, -0.587, 0.041],
      tack,
    );
    iron.root.setRotation([0, Math.PI / 2, 0]).setScale([1.03, 1.22, 1]);
    box('Stirrup tread', [0.327 * side, -0.633, 0.041], [0.029, 0.016, 0.119], tackMetal, 0.008, tack);
  }

  const canvas = makeMaterial({ color: '#7e7350', roughness: 0.97, map: clothMap });
  const webbing = makeMaterial({ color: '#4b5240', roughness: 0.95, map: clothMap });
  const mouth = makeMaterial({ color: '#a99067', roughness: 0.88 });
  // Dense test ballast in a stitched canvas pad. The outer display pack follows the 1D model's mass centre.
  build(
    'Canvas test ballast',
    sheet(
      24,
      36,
      (u, v) => {
        const corner = 1 - 0.31 * Math.abs(v) ** 8;
        const dome = 0.055 * (1 - Math.abs(u) ** 3) * (1 - 0.52 * Math.abs(v) ** 6);
        return [0.133 * corner * u, 0.034 + dome - 0.017 * Math.abs(v) ** 7, 0.181 * v];
      },
      0.124,
    ),
    canvas,
    [0, 0, 0],
    ballast,
  );
  for (const z of [-0.113, 0.111]) {
    build(
      'Ballast retaining webbing',
      sheet(16, 4, (u, v) => [0.142 * u, 0.04 + 0.058 * (1 - Math.abs(u) ** 3), z + 0.014 * v], 0.013),
      webbing,
      [0, 0, 0],
      ballast,
    );
    box('Ballast strap buckle', [0.137, 0.038, z], [0.022, 0.019, 0.04], tackMetal, 0.004, ballast);
  }
  box('Ballast load patch', [0.001, 0.099, -0.01], [0.081, 0.004, 0.104], mouth, 0.002, ballast);

  const ruleMaterial = makeMaterial({ color: '#766f59', metalness: 0.63, roughness: 0.47 });
  const tickMark = makeMaterial({ color: '#d3c29c', roughness: 0.59 });
  const saddleMark = makeMaterial({ color: '#ba7643', roughness: 0.6 });
  const weightMark = makeMaterial({ color: '#9bab8a', roughness: 0.6 });
  const gaugeX = 0.682;
  const gaugeZ = -0.48;
  box('Displacement gauge bracket', [gaugeX, 0.815, gaugeZ], [0.034, 1.4, 0.044], casing, 0.009, ruler);
  box('Displacement gauge scale', [gaugeX, 1.759, gaugeZ], [0.039, 0.43, 0.045], ruleMaterial, 0.006, ruler);
  for (let i = 0; i < 21; i++) {
    const main = i % 5 === 0;
    box(
      'Etched displacement tick',
      [gaugeX + 0.021, 1.56 + 0.02 * i, gaugeZ - 0.004],
      [0.002, main ? 0.003 : 0.0018, main ? 0.034 : 0.023],
      tickMark,
      0.0005,
      ruler,
    );
  }
  box('Saddle travel flag', [gaugeX + 0.023, 0, gaugeZ + 0.034], [0.023, 0.011, 0.056], saddleMark, 0.004, saddleIndex);
  box(
    'Ballast travel flag',
    [gaugeX + 0.026, 0, gaugeZ - 0.044],
    [0.022, 0.012, 0.048],
    weightMark,
    0.004,
    weightIndex,
  );
  return {
    set({ saddle, rotation, rider, showBallast }) {
      tack.setQuaternion(rotation).setPosition(saddle);
      ballast.setPosition([saddle[0], rider, saddle[2]]);
      ballast.visible = showBallast;
      saddleIndex.setPosition([0, saddle[1], 0]);
      weightIndex.setPosition([0, rider, 0]);
      weightIndex.visible = showBallast;
    },
    dispose() {
      for (const mesh of meshes) mesh.dispose();
      for (const group of [tack, ballast, ruler, weightIndex, saddleIndex]) group.dispose();
      for (const material of materials) material.dispose();
      woodMap.dispose();
      clothMap.dispose();
    },
  };
}

function rotate(q, [x, y, z]) {
  const [a, b, c, d] = q;
  const u = 2 * (b * z - c * y),
    v = 2 * (c * x - a * z),
    w = 2 * (a * y - b * x);
  return [x + d * u + b * w - c * v, y + d * v + c * u - a * w, z + d * w + a * v - b * u];
}

function projection(horse, gait, state, tick) {
  const skeleton = horse.skeleton;
  const body = skeleton.index('body');
  const rest = skeleton.joints[body].rest;
  const phase = (tick * gait.frequency) / fps;
  const base = horsePose(skeleton, gait, phase, tick / fps, 0.78);
  const hoofTargets = poseHooves(skeleton, base).map((point) => ({ point, pitch: 0, roll: 0 }));
  const rotation = base.rotations[body];
  const offset = rotate(
    rotation,
    skeleton.saddle.map((value, i) => value - rest[i]),
  );
  const calibrated = deck + skeleton.saddle[1] - emptyEquilibrium;
  const saddleY = calibrated + state.horseHeight;
  const pose = fitHorseHooves(
    skeleton,
    { ...base, bodyOffset: [0, saddleY - deck - rest[1] - offset[1], 0] },
    hoofTargets,
  );
  pose.rotations.forEach((q, i) => {
    if (i === 0) return;
    horse.model.nodes[i].setPosition(horseJointTranslation(skeleton, pose, i)).setQuaternion(q);
  });
  const minHoofY = Math.min(...poseHooves(skeleton, pose).map((point) => point[1]));
  return {
    saddle: [rest[0] + offset[0], saddleY, rest[2] + offset[2]],
    rotation,
    rider: calibrated + state.riderHeight,
    minHoofY,
  };
}

export async function mountRiderSeatFilm() {
  const { RiderSeatSolver } = await import('@margoengine/physics/rider-seat');
  const solver = await RiderSeatSolver.load();
  const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, memory: worldMemory(false) });
  world.add(solver, {
    seats: [riderMass, 0].map((mass) => ({
      horseMass,
      riderMass: mass,
      support,
      supportStiffness,
      supportDamping: 2600,
      seatStiffness,
      seatDamping: 1000,
      seatGap,
    })),
  });
  const launch = world.takeSnapshot();
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [4.7, 1.93, 1.34], target: [0, 1.047, 0.08], fov: 34, near: 0.1, far: 30 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  engine.scene.background = '#43505b';
  engine.lighting.direction.set([0.66, 0.68, 0.31, 1.85]);
  engine.lighting.radiance.set([1, 0.88, 0.68, 0.78]);
  engine.lighting.ambient.set([0.53, 0.61, 0.71]);
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-3.1, -0.1, -3.7], max: [3.15, 4, 3.7] },
    resolution: 1536,
    filter: 'pcf',
    jitter: false,
  });
  const hall = buildHall(engine, shadows);
  const horse = await addHorse(engine, {
    type: 'riding',
    coat: 'bay',
    detail: 2,
    markings: { blaze: true, socks: [0.06, 0, 0.11, 0] },
    shadows,
  });
  horse.model.root.setPosition([0, deck, 0]);
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.07, dither: false });
  const gait = {
    ...stride(horse.body, beltSpeed, 'trot'),
    frequency: support.frequency / 2,
    length: (2 * beltSpeed) / support.frequency,
  };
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
  const observed = new Map([[0, launch.bytes]]);
  let current = 0;
  let saved;

  function witness([x, y, z]) {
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
    async sample({ tick, action, control = false, hideBallast = control, fixedGap = false }) {
      if (action === 'restore') {
        if (tick !== saved?.tick) throw new Error('Restore the riding-hall snapshot at its saved frame.');
        world.restoreSnapshot(saved.bytes);
      } else if (tick < current) world.restoreSnapshot(launch.bytes);
      world.advance(tick);
      current = tick;
      const snapshot = world.takeSnapshot();
      const earlier = observed.get(tick);
      if (earlier && (earlier.length !== snapshot.bytes.length || earlier.some((v, i) => v !== snapshot.bytes[i])))
        throw new Error('Hold, restore, and rewind must reproduce all accepted horse and rider bytes.');
      if (!earlier) observed.set(tick, snapshot.bytes);
      if (action === 'save') saved = { tick, bytes: snapshot.bytes };
      const loaded = solver.sample(0);
      const unladen = solver.sample(1);
      const motion = projection(horse, gait, control ? unladen : loaded, tick);
      hall.set({
        ...motion,
        rider: fixedGap ? motion.saddle[1] + ballastGap : motion.rider,
        showBallast: !hideBallast,
      });
      await waitForPipelines(draw);
      return {
        tick,
        hash: snapshot.hash,
        loaded,
        unladen,
        motion,
        seatWitness: witness([0.18, motion.saddle[1] + 0.038, motion.saddle[2]]),
        riderWitness: witness([0.12, motion.rider, motion.saddle[2]]),
        image: await capture(),
      };
    },
    async dispose() {
      horse.dispose();
      hall.dispose();
      shadows.dispose();
      tone.dispose();
      output.destroy();
      target.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
