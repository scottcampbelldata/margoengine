import { EngineKernel } from '@margoengine/core';
import { cylinderGeometry, latheGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { computeVertexNormals } from '@margoengine/geometry/utils';
import { createMesh, Material, Texture, UnlitMaterial } from '@margoengine/materials';
import { PhysicsWorld, worldMemory } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Font, Text, TextRenderer } from '@margoengine/text';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const fps = 960;
const soundSpeed = 343;
const referenceDensity = 1.2;
const cells = 64;
const spacing = 0.075;
const span = cells * spacing;
const centreY = 0.66;
const inner = 0.215;
const outer = 0.241;
const cell = [-2, 3, 7];
const probes = [15, 34, 52];
const texWidth = 768;
const texHeight = 32;
const clamp = (v) => Math.max(0, Math.min(1, v));
const mix = (a, b, t) => a + (b - a) * t;
const position = (i) => (i + 0.5) * spacing - span / 2;

function packet(x) {
  const lobe = (centre) => {
    const u = Math.abs(x - centre) / 0.29;
    return u < 1 ? 0.5 * (1 + Math.cos(Math.PI * u)) : 0;
  };
  return 1.2 * lobe(1.23) - 1.01 * lobe(0.64);
}

function tubeShell() {
  const start = 1.445;
  const end = 5.49;
  const sections = 72;
  const positions = [];
  const indices = [];
  const uvs = [];
  for (let i = 0; i <= sections; i++) {
    const u = i / sections;
    const angle = mix(start, end, u);
    for (const x of [-span / 2, span / 2])
      for (const r of [inner, outer]) {
        positions.push(x, centreY + r * Math.sin(angle), r * Math.cos(angle));
        uvs.push((x + span / 2) / span, u);
      }
    if (i === sections) continue;
    const a = 4 * i;
    indices.push(a, a + 2, a + 4, a + 4, a + 2, a + 6); // bore
    indices.push(a + 1, a + 5, a + 3, a + 5, a + 7, a + 3); // housing
    indices.push(a, a + 4, a + 1, a + 1, a + 4, a + 5);
    indices.push(a + 2, a + 3, a + 6, a + 3, a + 7, a + 6);
  }
  const tail = 4 * sections;
  indices.push(0, 1, 2, 2, 1, 3, tail, tail + 2, tail + 1, tail + 1, tail + 2, tail + 3);
  return computeVertexNormals({
    positions: Float32Array.from(positions),
    normals: new Float32Array(positions.length),
    indices: Uint32Array.from(indices),
    uvs: Float32Array.from(uvs),
  });
}

function benchMap() {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = (i / size) * 2 * Math.PI;
      const v = (j / size) * 2 * Math.PI;
      const rings = 0.95 - 0.09 * Math.sin(8 * v + Math.sin(u + v)) ** 6;
      const pores = 0.021 * Math.cos(38 * v - u) * Math.sin(17 * u + 6 * v);
      const stripe = rings + pores - 0.1 * Math.sin(3 * v) ** 12;
      data.set([131 * stripe, 107 * stripe, 75 * stripe, 255], (i + j * size) * 4);
    }
  return new Texture({ data, width: size, height: size }, { colorSpace: 'srgb', wrapS: 'repeat', wrapT: 'repeat' });
}

function pressureTexture(data, pressure) {
  const neutral = [38, 53, 61];
  const compression = [241, 145, 62];
  const rarefaction = [50, 165, 209];
  for (let i = 0; i < texWidth; i++) {
    const k = Math.max(0, Math.min(cells - 1, ((i + 0.5) * cells) / texWidth - 0.5));
    const l = Math.min(cells - 2, Math.floor(k));
    const pa = mix(pressure[l], pressure[l + 1], k - l);
    const strength = clamp(Math.abs(pa) / 1.55) ** 0.71;
    const sign = pa >= 0 ? compression : rarefaction;
    for (let j = 0; j < texHeight; j++) {
      const v = Math.abs((2 * (j + 0.5)) / texHeight - 1);
      const edge = 0.51 + 0.49 * Math.cos((v * Math.PI) / 2);
      const value = strength * edge;
      const a = 4 * (i + j * texWidth);
      for (let c = 0; c < 3; c++) data[a + c] = Math.round(mix(neutral[c] * edge, sign[c], value));
      data[a + 3] = 255;
    }
  }
}

function pressurePlane() {
  return {
    positions: Float32Array.of(
      -span / 2,
      centreY - inner + 0.006,
      0,
      span / 2,
      centreY - inner + 0.006,
      0,
      -span / 2,
      centreY + inner - 0.006,
      0,
      span / 2,
      centreY + inner - 0.006,
      0,
    ),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
    uvs: Float32Array.of(0, 0, 1, 0, 0, 1, 1, 1),
    indices: Uint32Array.of(0, 1, 2, 1, 3, 2),
  };
}

// The source housing, flush pickups and stiff backplate are visually based on HBK's impedance tube product photos.
// The cut bore is a teaching section. Its colored interior is one longitudinal plane of an axial pressure field.
function apparatus(engine, shadows) {
  const shapes = [];
  const materials = [];
  const material = (options) => {
    const m = new Material(options);
    materials.push(m);
    return m;
  };
  const box = (name, point, size, mat, radius = 0.022, cast = true) =>
    mesh(name, point, roundedBoxGeometry(...size, 2, radius), mat, cast);
  const mesh = (name, point, geom, mat, cast = true) => {
    const shape = createMesh(engine, geom, mat);
    shape.root.name = name;
    shape.root.setPosition(point);
    shadows.add(shape, { castShadow: cast });
    shapes.push(shape);
    return shape;
  };
  const axle = (name, x, radius, depth, mat) => {
    const model = mesh(name, [x, centreY, 0], cylinderGeometry(radius, radius, depth, 72), mat);
    model.root.setRotation([0, 0, Math.PI / 2]);
    return model;
  };
  const table = benchMap();
  const wood = material({ color: '#d7d0bf', map: table, roughness: 0.8 });
  const composite = material({ color: '#344c4f', roughness: 0.75 });
  const body = material({ color: '#465a60', roughness: 0.5, metalness: 0.53, doubleSided: true });
  const casting = material({ color: '#647076', roughness: 0.46, metalness: 0.79 });
  const steel = material({ color: '#a89e8d', roughness: 0.58, metalness: 0.73 });
  const rubber = material({ color: '#37393a', roughness: 0.94 });
  const brass = material({ color: '#9e8460', roughness: 0.56, metalness: 0.69 });
  box('Oak demonstration worktop', [0, -0.08, 0], [10.7, 0.16, 4.55], wood, 0.048);
  box('Workshop slate behind the exhibit', [0, 1.4, -1.67], [11, 3.0, 0.11], composite, 0.022);
  box('Back bench rail', [0, 0.092, -1.55], [9.8, 0.115, 0.138], body, 0.022);
  box('Tube support rail', [0, 0.084, 0], [5.68, 0.17, 0.64], composite, 0.04);
  for (const x of [-1.99, -0.93, 0.91, 2.06]) {
    box('Gusseted tube stand', [x, 0.328, 0], [0.3, 0.32, 0.5], casting, 0.041);
    box('Isolating saddle', [x, 0.446, 0], [0.265, 0.092, 0.5], rubber, 0.036);
  }
  mesh('Bore and sectioned metal shell', [0, 0, 0], tubeShell(), body);
  for (const angle of [1.445, 5.49]) {
    box(
      'Brushed edge of the cut section',
      [0, centreY + outer * Math.sin(angle), outer * Math.cos(angle)],
      [span, 0.022, 0.026],
      steel,
      0.006,
    );
  }
  axle('Rigid end face', span / 2 + 0.028, 0.265, 0.056, casting);
  axle('Right machined flange', span / 2 + 0.067, 0.301, 0.047, steel);
  axle('Termination collar', span / 2 + 0.125, 0.241, 0.093, body);
  for (let j = 0; j < 10; j++) {
    const angle = (2 * Math.PI * j) / 10;
    const y = centreY + 0.261 * Math.sin(angle);
    const z = 0.261 * Math.cos(angle);
    const head = mesh(
      'Termination clamp bolt',
      [span / 2 + 0.094, y, z],
      cylinderGeometry(0.017, 0.017, 0.023, 6),
      brass,
    );
    head.root.setRotation([0, 0, Math.PI / 2]);
  }
  axle('Driver baffle edge', -span / 2 - 0.041, 0.274, 0.063, steel);
  axle('Acoustic driver housing', -span / 2 - 0.17, 0.25, 0.236, body);
  axle('Driver rear end bell', -span / 2 - 0.319, 0.195, 0.075, casting);
  axle('Driver magnet cover', -span / 2 - 0.385, 0.127, 0.061, composite);
  const cone = mesh(
    'Paper speaker cone',
    [-span / 2 + 0.009, centreY, 0],
    latheGeometry(
      [
        [0.009, -0.034],
        [0.049, -0.042],
        [0.072, -0.022],
        [0.142, 0.018],
        [0.196, 0.033],
        [0.205, 0.029],
      ],
      64,
    ),
    rubber,
  );
  cone.root.setRotation([0, 0, -Math.PI / 2]);
  for (const x of [-2.2, -1.77, -1.42, -1.05, -0.69, -0.34, 0, 0.34, 0.69, 1.05, 1.42, 1.77, 2.2])
    box('Axial reading mark', [x, 0.229, 0.321], [0.015, 0.049, 0.008], brass, 0.002);

  const lamps = probes.map((i) => {
    const x = position(i);
    mesh('Flush microphone port', [x, centreY + 0.249, -0.071], cylinderGeometry(0.07, 0.058, 0.1, 24), brass);
    mesh('Threaded microphone body', [x, centreY + 0.347, -0.071], cylinderGeometry(0.047, 0.051, 0.138, 28), casting);
    const indicator = material({
      color: '#3d5059',
      roughness: 0.52,
      emissive: [0.55, 0.66, 0.72],
      emissiveIntensity: 0,
    });
    mesh('Live pressure pickup', [x, centreY + 0.424, -0.071], cylinderGeometry(0.032, 0.035, 0.023, 28), indicator);
    return indicator;
  });
  const raw = new Uint8Array(texWidth * texHeight * 4);
  const texture = new Texture(
    { data: raw, width: texWidth, height: texHeight },
    { colorSpace: 'srgb', mipmaps: false, flipY: false },
  );
  const display = new UnlitMaterial({ map: texture, color: '#ffffff' });
  materials.push(display);
  const slice = createMesh(engine, pressurePlane(), display);
  slice.root.name = 'Signed axial pressure section';
  shapes.push(slice);
  const labels = TextRenderer.attach(engine);
  const bold = new Font({ family: 'Arial, sans-serif', weight: 600 });
  const normal = new Font({ family: 'Arial, sans-serif', weight: 400 });
  const label = (text, pos, font, fontSize, color) =>
    labels.add(new Text({ text, position: pos, font, fontSize, color, billboard: true, onTop: true }));
  label('Acoustic tube', [-2.76, 1.6, 0], bold, 0.18, '#d5dfe0');
  label('Compression +', [-1.67, 1.32, 0], normal, 0.091, '#f1b081');
  label('Rarefaction −', [-0.43, 1.32, 0], normal, 0.091, '#96cbdc');
  label('Rigid termination', [1.74, 1.34, 0], normal, 0.095, '#cfdbdb');
  return {
    draw(pressure) {
      pressureTexture(raw, pressure);
      texture.update();
      for (let i = 0; i < lamps.length; i++) {
        const p = pressure[probes[i]];
        lamps[i].emissive = p >= 0 ? [1, 0.42, 0.12] : [0.14, 0.59, 0.9];
        lamps[i].emissiveIntensity = 0.9 * clamp(Math.abs(p) / 1.2);
      }
    },
    dispose() {
      labels.dispose();
      for (const shape of shapes) shape.dispose();
      for (const m of materials) m.dispose();
      texture.dispose();
      table.dispose();
    },
  };
}

function readings(pressure, velocity) {
  let flux = 0,
    energy = 0,
    positive = 0,
    negative = 0,
    pos2 = 0,
    neg2 = 0,
    posMass = 0,
    negMass = 0;
  for (let i = 0; i < cells; i++) {
    const u = 0.5 * (velocity[i] + velocity[i + 1]);
    const p = pressure[i];
    const square = p * p;
    const x = (i + 0.5) * spacing;
    flux += p * u * spacing;
    energy += 0.5 * spacing * (square / (referenceDensity * soundSpeed ** 2) + referenceDensity * u * u);
    if (p > 0) {
      positive += square * x;
      pos2 += square * x * x;
      posMass += square;
    } else {
      negative += square * x;
      neg2 += square * x * x;
      negMass += square;
    }
  }
  const centroid = posMass ? positive / posMass : 0;
  const trough = negMass ? negative / negMass : 0;
  return {
    flux,
    energy,
    centroid,
    trough,
    positiveWidth: posMass ? Math.sqrt(Math.max(0, pos2 / posMass - centroid ** 2)) : 0,
    negativeWidth: negMass ? Math.sqrt(Math.max(0, neg2 / negMass - trough ** 2)) : 0,
    peak: Math.max(...pressure),
    minimum: Math.min(...pressure),
    uWall: velocity[cells],
    endPressure: pressure[cells - 1],
    probePressures: probes.map((i) => pressure[i]),
  };
}

export async function mountAcousticTubeFilm() {
  const { AcousticTube } = await import('@margoengine/physics/acoustic-tube');
  async function make(active) {
    const solver = await AcousticTube.load({ rate: 7 });
    const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, cellSize: 16, memory: worldMemory(false) });
    world.add(
      solver,
      {
        cells,
        spacing,
        soundSpeed,
        referenceDensity,
        initialPressure: active ? Float64Array.from({ length: cells }, (_, i) => packet((i + 0.5) * spacing)) : 0,
        initialVelocity: active
          ? Float64Array.from({ length: cells + 1 }, (_, i) => packet(i * spacing) / (referenceDensity * soundSpeed))
          : undefined,
      },
      cell,
    );
    return { world, solver, frame: 0, zero: world.takeSnapshot(), remembered: new Map(), saved: undefined };
  }
  const [tube, closed] = await Promise.all([make(true), make(false)]);
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [0.42, 1.96, 5.6], target: [-0.12, 0.73, 0], fov: 33, near: 0.13, far: 25 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  engine.scene.background = '#32484e';
  engine.lighting.direction.set([-0.42, 0.71, 0.56, 1.54]);
  engine.lighting.radiance.set([1.24, 1.12, 0.93, 0.69]);
  engine.lighting.ambient.set([0.5, 0.61, 0.7]);
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-3.2, -0.16, -0.83], max: [3.18, 1.38, 0.8] },
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
  });
  const exhibit = apparatus(engine, shadows);
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.1, dither: false });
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
  const dry = new Float64Array(cells);
  exhibit.draw(dry);
  await shadows.ready;
  await waitForPipelines(draw);

  function project(axial) {
    const [x, y, z] = [axial - span / 2, centreY, 0];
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
    async sample({ tick, action, control = false, field = true }) {
      const take = control ? closed : tube;
      if (action === 'restore') {
        if (take.saved?.tick !== tick)
          throw new Error('Restore the sound-tube snapshot to its saved presentation tick.');
        take.world.restoreSnapshot(take.saved.bytes);
      } else if (tick < take.frame) take.world.restoreSnapshot(take.zero.bytes);
      take.world.advance(tick);
      take.frame = tick;
      const snapshot = take.world.takeSnapshot();
      const earlier = take.remembered.get(tick);
      if (earlier && (earlier.length !== snapshot.bytes.length || earlier.some((v, i) => v !== snapshot.bytes[i])))
        throw new Error('Held and restored sound-tube state must reproduce every accepted byte.');
      if (!earlier) take.remembered.set(tick, snapshot.bytes);
      if (action === 'save') take.saved = { tick, bytes: snapshot.bytes };
      const pressure = take.solver.readPressure();
      const velocity = take.solver.readVelocity();
      const physical = readings(pressure, velocity);
      exhibit.draw(field ? pressure : dry);
      await waitForPipelines(draw);
      return {
        tick,
        seconds: tick / fps,
        physical,
        hash: snapshot.hash,
        positions: [project(physical.centroid), project(physical.trough), project(span)],
        image: await capture(),
      };
    },
    async dispose() {
      exhibit.dispose();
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
