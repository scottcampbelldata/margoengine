import { EngineKernel } from '@margoengine/core';
import { cylinderGeometry, torusGeometry } from '@margoengine/geometry';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { geometryData } from '@margoengine/geometry/utils';
import { Material, createMesh } from '@margoengine/materials';
import { ProjectorTransportSolver } from '@margoengine/physics/projector';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const rate = 60;
const stock = { width: 0.035, thickness: 0.00014, pitch: 0.0047498, linearDensity: 0.00686 };
const hubRadius = 0.024;
const initialRadius = 0.05;
const filmLength = (Math.PI * (initialRadius ** 2 - hubRadius ** 2)) / stock.thickness;
const cue = 0.2;
const ramp = 0.5;
const lineSpeed = stock.pitch * 4 * 24;
const driveTorque = 0.032;
const filmPlane = 0.036;
const feedCentre = [-0.066, 0.293];
const takeCentre = [-0.066, 0.105];
const upperGuide = [0.071, 0.247];
const lowerGuide = [0.071, 0.155];
const upperGate = [0.078, 0.218];
const lowerGate = [0.078, 0.184];
const guideRoller = 0.01;
const webGuideRadius = guideRoller + stock.thickness / 2;
const tau = 2 * Math.PI;

function circumference(centre, radius, angle) {
  return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];
}

function tangentAngle(centre, radius, other, otherRadius, side) {
  const dx = other[0] - centre[0];
  const dy = other[1] - centre[1];
  return Math.atan2(dy, dx) + side * Math.acos((radius - otherRadius) / Math.hypot(dx, dy));
}

function guideArc(centre, first, last) {
  const steps = Math.ceil(Math.abs(last - first) / (Math.PI / 32));
  return Array.from({ length: steps + 1 }, (_, i) =>
    circumference(centre, webGuideRadius, first + ((last - first) * i) / steps),
  );
}

function route(feedRadius, takeRadius) {
  const fromFeed = tangentAngle(feedCentre, feedRadius, upperGuide, webGuideRadius, 1);
  const toTake = tangentAngle(takeCentre, takeRadius, lowerGuide, webGuideRadius, 1);
  const toGate = tangentAngle(upperGuide, webGuideRadius, upperGate, 0, 1);
  const fromGate = tangentAngle(lowerGuide, webGuideRadius, lowerGate, 0, -1);
  const upper = [circumference(feedCentre, feedRadius, fromFeed), ...guideArc(upperGuide, fromFeed, toGate), upperGate];
  const lower = [lowerGate, ...guideArc(lowerGuide, fromGate, toTake), circumference(takeCentre, takeRadius, toTake)];
  const length = (from, to) => Math.hypot(to[0] - from[0], to[1] - from[1]);
  // Use the true guide arc lengths for the nominal free spans.
  const feedSpan =
    length(upper[0], upper[1]) +
    webGuideRadius * Math.abs(fromFeed - toGate) +
    length(upper[upper.length - 2], upperGate);
  const takeSpan =
    length(lowerGate, lower[1]) +
    webGuideRadius * Math.abs(fromGate - toTake) +
    length(lower[lower.length - 2], lower[lower.length - 1]);
  return { segments: [...upper, ...lower], feedSpan, takeSpan, gateIndex: upper.length - 1 };
}

function tape({ segments, gateIndex }, travel) {
  const positions = [];
  const normals = [];
  const uv = [];
  const indices = [];
  const phase = travel % stock.pitch;
  const half = stock.width / 2;
  const rail = 0.00075;
  const perforationWidth = 0.0028;
  const halfHole = 0.00099;
  // Anchor aperture phase to the fixed gate. The span endpoints move out with the accepted roll radii.
  let distance = 0;
  for (let i = 0; i < gateIndex; i++)
    distance -= Math.hypot(segments[i + 1][0] - segments[i][0], segments[i + 1][1] - segments[i][1]);
  for (let i = 0; i + 1 < segments.length; i++) {
    const [x, y] = segments[i];
    const dx = segments[i + 1][0] - x;
    const dy = segments[i + 1][1] - y;
    const length = Math.hypot(dx, dy);
    const addBand = (start, end, near, far) => {
      if (end <= start) return;
      const a = positions.length / 3;
      for (const [s, z] of [
        [start, near],
        [end, near],
        [end, far],
        [start, far],
      ]) {
        positions.push(x + (s / length) * dx, y + (s / length) * dy, filmPlane + z);
        normals.push(dy / length, -dx / length, 0);
        uv.push(distance + s, z / stock.width + 0.5);
      }
      indices.push(a, a + 1, a + 2, a, a + 2, a + 3);
    };
    const edge = half - rail;
    const interior = edge - perforationWidth;
    addBand(0, length, -half, -edge);
    addBand(0, length, -interior, interior);
    addBand(0, length, edge, half);

    let begin = 0;
    for (let index = Math.floor((distance - phase) / stock.pitch); ; index++) {
      const holeCentre = index * stock.pitch + phase - distance;
      if (holeCentre - halfHole >= length) break;
      if (holeCentre + halfHole <= 0) continue;
      const end = Math.max(0, holeCentre - halfHole);
      addBand(begin, end, -edge, -interior);
      addBand(begin, end, interior, edge);
      begin = Math.min(length, holeCentre + halfHole);
    }
    addBand(begin, length, -edge, -interior);
    addBand(begin, length, interior, edge);
    distance += length;
  }
  return geometryData(positions, normals, uv, indices);
}

function apparatus(engine, shadows, initial) {
  const enamel = new Material({ color: '#263840', metalness: 0.48, roughness: 0.47 });
  const bench = new Material({ color: '#35464a', metalness: 0.02, roughness: 0.82 });
  const housing = new Material({ color: '#354c54', metalness: 0.49, roughness: 0.52 });
  const zinc = new Material({ color: '#aabcc2', metalness: 0.48, roughness: 0.32 });
  const dark = new Material({ color: '#202a28', metalness: 0.2, roughness: 0.55 });
  const brass = new Material({ color: '#bd9151', metalness: 0.46, roughness: 0.38 });
  const marker = new Material({ color: '#f2db9e', metalness: 0.06, roughness: 0.55 });
  const wound = new Material({ color: '#6f462a', metalness: 0.12, roughness: 0.54 });
  const web = new Material({ color: '#bd773b', metalness: 0.09, roughness: 0.46, doubleSided: true });
  function place(geometry, material, position, parent, castShadow = true) {
    const item = createMesh(engine, geometry, material);
    item.root.setPosition(position);
    if (parent) item.root.setParent(parent);
    shadows.add(item, { castShadow });
    return item.root;
  }
  function block(size, radius, material, position, parent, castShadow = true) {
    return place(roundedBoxGeometry(...size, 2, radius), material, position, parent, castShadow);
  }
  function turned(radius, length, material, position, parent) {
    return place(cylinderGeometry(radius, radius, length, 48), material, position, parent).setRotation([
      Math.PI / 2,
      0,
      0,
    ]);
  }
  block([0.86, 0.042, 0.59], 0.013, bench, [0, -0.032, 0.001], null, false);
  block([0.265, 0.025, 0.148], 0.009, enamel, [-0.007, 0.003, 0.006]);
  block([0.232, 0.339, 0.027], 0.011, housing, [-0.018, 0.184, -0.021]);
  block([0.032, 0.305, 0.006], 0.0025, enamel, [0.076, 0.183, -0.004]);
  block([0.143, 0.119, 0.036], 0.011, enamel, [0.09, 0.198, -0.029]);
  block([0.106, 0.05, 0.05], 0.01, enamel, [0.098, 0.044, 0.01]);
  block([0.078, 0.045, 0.009], 0.003, zinc, [0.067, 0.201, 0.004]);
  block([0.038, 0.049, 0.038], 0.006, housing, [0.051, 0.201, 0.037]);
  // The gate stays open toward the camera; the web passes between the polished guide shoes.
  for (const z of [filmPlane - stock.width / 2 - 0.002, filmPlane + stock.width / 2 + 0.002]) {
    block([0.009, 0.036, 0.004], 0.0014, zinc, [0.078, 0.201, z]);
  }
  for (const [x, y] of [upperGuide, lowerGuide]) {
    turned(0.0135, 0.015, enamel, [x, y, 0.006]);
    turned(guideRoller, 0.038, dark, [x, y, filmPlane]);
    for (const z of [0.014, 0.058]) turned(0.0105, 0.0033, zinc, [x, y, z]);
  }
  for (const y of [0.027, 0.341]) for (const x of [-0.115, 0.072]) turned(0.0036, 0.004, zinc, [x, y, -0.004]);
  for (let i = 0; i < 6; i++) {
    block([0.014, 0.0019, 0.002], 0.00052, dark, [0.128, 0.163 + i * 0.0068, -0.0098]);
  }

  const rim = torusGeometry(0.058, 0.0023, 12, 72);
  const spoke = roundedBoxGeometry(0.045, 0.0065, 0.0036, 2, 0.0015);
  function reel(centre, initialReel) {
    const [x, y] = centre;
    const axle = engine.createMesh().setPosition([x, y, filmPlane]);
    turned(0.019, 0.024, enamel, [x, y, 0.003]);
    turned(0.007, 0.074, zinc, [x, y, 0.032]);
    turned(hubRadius, stock.width, brass, [0, 0, 0], axle);
    const roll = turned(1, stock.width + 0.0001, wound, [0, 0, 0], axle);
    roll.setScale([initialReel.radius, 1, initialReel.radius]);
    for (const z of [-0.021, 0.021]) {
      place(rim, zinc, [0, 0, z], axle);
      turned(0.0195, 0.0035, zinc, [0, 0, z], axle);
      for (let i = 0; i < 5; i++) {
        const angle = (i * tau) / 5;
        place(spoke, zinc, [0.035 * Math.cos(angle), 0.035 * Math.sin(angle), z], axle).setRotation([0, 0, angle]);
      }
      block([0.009, 0.0038, 0.0014], 0.0006, marker, [0.043, 0, z + 0.0022], axle);
    }
    turned(0.0093, 0.007, brass, [0, 0, 0.026], axle);
    turned(0.004, 0.008, dark, [0.0012, 0, 0.03], axle);
    return { axle, roll };
  }
  const feed = reel(feedCentre, initial.feed);
  const take = reel(takeCentre, initial.takeUp);
  const strip = createMesh(engine, tape(route(initial.feed.radius, initial.takeUp.radius), 0), web);

  return (state) => {
    // Both spans run on their external tangents, so feed and take-up rotate in opposite directions.
    feed.axle.setRotation([0, 0, -(state.feed.angle % tau)]);
    take.axle.setRotation([0, 0, state.takeUp.angle % tau]);
    feed.roll.setScale([state.feed.radius, 1, state.feed.radius]);
    take.roll.setScale([state.takeUp.radius, 1, state.takeUp.radius]);
    strip.setGeometry(tape(route(state.feed.radius, state.takeUp.radius), state.filmAdvanced));
    return {
      feedAngle: feed.axle.rotation.z,
      takeAngle: take.axle.rotation.z,
      feedRadius: feed.roll.scale.x,
      takeRadius: take.roll.scale.x,
      perforationPhase: state.filmAdvanced % stock.pitch,
    };
  };
}

async function loadTake(extraDrag) {
  const solver = await ProjectorTransportSolver.load();
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, seed: 13407 });
  const { feedSpan: feedSpanLength, takeSpan: takeUpSpanLength } = route(initialRadius, hubRadius);
  world.add(
    solver,
    {
      feed: { hubRadius, dryInertia: 0.00017, initialLength: filmLength, viscousDrag: 0.00085 },
      takeUp: { hubRadius, dryInertia: 0.00015, initialLength: 0, viscousDrag: 0.00085 + extraDrag },
      feedBrake: 0.003,
      takeUpTorque: driveTorque,
      startTime: cue,
      rampTime: ramp,
      filmThickness: stock.thickness,
      filmLinearDensity: stock.linearDensity,
      feedSpanLength,
      takeUpSpanLength,
      lineSpeed,
    },
    [-4, 0, 9],
  );
  world.advance(0);
  return { solver, world, frame: 0, snaps: new Map() };
}

function equalBytes(expected, actual, subject) {
  if (!expected || expected.length !== actual.length || !actual.every((value, i) => value === expected[i]))
    throw new Error('The accepted projector take differs from its saved ' + subject + '.');
}

export async function mountProjectorFilm() {
  const driven = await loadTake(0);
  const dragControl = await loadTake(0.005);
  const takes = { driven, dragControl };
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: [0.235, 0.271, 0.62], target: [0.001, 0.174, 0.016], fov: 37, near: 0.03, far: 3 },
  });
  engine.scene.background = '#243338';
  engine.lighting.direction.set([-0.62, 0.71, 0.76, 2.4]);
  engine.lighting.radiance.set([0.99, 0.88, 0.69, 1]);
  engine.lighting.ambient.set([0.49, 0.65, 0.77]);
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  const shadows = Shadows.attach(engine, {
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
    bounds: { min: [-0.42, -0.055, -0.3], max: [0.42, 0.37, 0.3] },
  });
  const pose = apparatus(engine, shadows, driven.solver.state());
  Tonemap.attach(engine, { curve: 'neutral', exposure: -0.09, dither: false });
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
  const image = document.createElement('canvas');
  image.width = width;
  image.height = height;
  const pixels = image.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  await waitForPipelines(draw);

  return {
    settings: { rate, cue, ramp, lineSpeed, driveTorque, hubRadius, initialRadius, filmLength, stock },
    async at({ frame, select = 'driven', save, restore, compare }) {
      const take = takes[select];
      if (restore) {
        const reference = take.snaps.get(restore);
        take.world.restoreSnapshot(reference.snapshot);
        take.frame = reference.frame;
      }
      if (frame < take.frame) throw new Error('Restore a checkpoint at or before the requested projector frame.');
      if (frame > take.frame) take.world.advance(frame);
      take.frame = frame;
      const state = take.solver.state();
      const snapshot = take.world.takeSnapshot();
      const meshes = pose(state);
      draw();
      draw();
      const encoder = gpu.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: target }, { buffer: output, bytesPerRow: width * 4 }, [width, height]);
      gpu.queue.submit([encoder.finish()]);
      await output.mapAsync(GPUMapMode.READ);
      const rgba = new Uint8ClampedArray(output.getMappedRange()).slice();
      output.unmap();
      if (compare) {
        const reference = take.snaps.get(compare);
        equalBytes(reference.snapshot, snapshot.bytes, 'world snapshot');
        equalBytes(reference.rgba, rgba, 'raw RGBA frame');
      }
      if (save) take.snaps.set(save, { frame, snapshot: snapshot.bytes, rgba });
      pixels.putImageData(new ImageData(rgba, width, height), 0, 0);
      return {
        state,
        meshes,
        snapshot: snapshot.hash,
        snapshotBytes: snapshot.bytes.length,
        drawCalls: engine.stats.drawCalls,
        image: image.toDataURL('image/png').split(',')[1],
      };
    },
    async dispose() {
      target.destroy();
      output.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
