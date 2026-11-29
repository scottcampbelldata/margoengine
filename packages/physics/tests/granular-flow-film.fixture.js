import { EngineKernel } from '@margoengine/core';
import { Fog } from '@margoengine/environment/main';
import { computeVertexNormals } from '@margoengine/geometry/utils';
import { createInstancedMesh, createMesh, Material, Texture } from '@margoengine/materials';
import { TerrainBed, bedVertexAreas } from '@margoengine/physics/earth';
import { GranularFlowSolver } from '@margoengine/physics/granular-flow';
import { PhysicsWorld } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Sky } from '@margoengine/sky';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const grid = { columns: 112, rows: 72, width: 672, depth: 432, centre: [0, 0] };
const dx = grid.width / grid.columns;
const dz = grid.depth / grid.rows;
const xmin = -grid.width / 2;
const zmin = -grid.depth / 2;
const massDensity = 1750;
const solidDensity = 2050;
const bedAreas = bedVertexAreas(grid);

const unit = (x) => Math.max(0, Math.min(1, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const bump = (x) => Math.exp(-(x * x));

function random(i, j) {
  let key = Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x45d9f3b);
  key = Math.imul(key ^ (key >>> 16), 0x7feb352d);
  key = Math.imul(key ^ (key >>> 15), 0x846ca68b);
  return ((key ^ (key >>> 16)) >>> 0) / 4294967296;
}

function noise(x, z) {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const u = smooth(x - i);
  const v = smooth(z - j);
  return mix(mix(random(i, j), random(i + 1, j), u), mix(random(i, j + 1), random(i + 1, j + 1), u), v);
}

function corridor(x, z) {
  return z + 31 - 0.077 * (x + 211) - 13 * Math.sin((x + 180) / 115);
}

// USGS Professional Papers 435–K (Hadley, 1964), figure 58, and 590, photographs Mont. 15A–D:
// exposed pale head scar, broken rock and forest flanks. This authored scenario is not a historical infill.
function terrainHeight(x, z) {
  const gully = corridor(x, z);
  const upstream = Math.max(0, -x - 49);
  const slope = 0.64 * upstream * smooth(unit(upstream / 36));
  const shelves = 55 * smooth(unit((Math.abs(gully) - 42) / 118));
  const farSlope = 0.34 * Math.max(0, x - 213);
  const toe = 22 * bump((x - 31) / 33) * bump((z + 22) / 32);
  const highland = smooth(unit((Math.hypot((x + 20) * 0.68, z) - 214) / 460));
  const relief = highland * (88 * noise(x / 275 + 10, z / 300) + 106 * noise(x / 150 + 4, z / 155 + 17));
  const grains = (noise(x / 75, z / 65) - 0.5) * 2.6 + (noise(x / 23 + 7, z / 23 + 3) - 0.5) * 0.72;
  return 69 + slope + shelves + farSlope + toe + 0.006 * (260 - x) + relief + grains;
}

function initialLayer(column, row) {
  const x = xmin + (column + 0.5) * dx;
  const z = zmin + (row + 0.5) * dz;
  const footprint = 1 - ((x + 223) / 61) ** 2 - (corridor(x, z) / 48) ** 2;
  return 17 * Math.max(0, footprint) ** 1.4 * mix(0.8, 1.2, noise(x / 27, z / 23));
}

export async function acceptedRunout() {
  const terrain = new TerrainBed();
  const slide = await GranularFlowSolver.load({
    liveTerrain: true,
    depositToTerrain: true,
    signal: AbortSignal.timeout(15_000),
  });
  const depth = Float64Array.from({ length: grid.columns * grid.rows }, (_, i) =>
    initialLayer(i % grid.columns, Math.floor(i / grid.columns)),
  );
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(terrain, { ...grid, elevations: terrainHeight })
    .add(slide, {
      grid,
      depth,
      density: massDensity,
      friction: 0.28,
      turbulence: 950,
      deposition: { density: solidDensity, stopSpeed: 0.9 },
    })
    .couple(['granularFlow', 'bed'], 'staggered');
  const initialBed = terrain.elevations().slice();
  const initialMass = slide.mass;
  // One completed tick allocates the shared terrain accumulator; the cut holds this launch state before the cue.
  world.advance(1);
  const initial = world.takeSnapshot();
  return { terrain, slide, world, initialBed, initialMass, initial };
}

function measure(run, data) {
  const bed = run.terrain.elevations();
  const surface = data ?? new Float64Array(grid.columns * grid.rows);
  let maxDepth = 0;
  let maxSpeed = 0;
  let front = xmin;
  let valleyVolume = 0;
  let xMoment = 0;
  let zMoment = 0;
  let movingVolume = 0;
  let depositVolume = 0;
  let valleyDeposit = 0;
  let southOfSpur = 0;
  let northOfSpur = 0;
  for (let j = 0; j < grid.rows; j++)
    for (let i = 0; i < grid.columns; i++) {
      const { depth, discharge } = run.slide.sample(i, j);
      surface[i + j * grid.columns] = depth;
      if (depth < 0 || !Number.isFinite(depth))
        throw new Error('The native flow must publish finite nonnegative depths.');
      const volume = depth * dx * dz;
      const x = xmin + (i + 0.5) * dx;
      const z = zmin + (j + 0.5) * dz;
      maxDepth = Math.max(maxDepth, depth);
      if (depth > 0.15) {
        maxSpeed = Math.max(maxSpeed, Math.hypot(...discharge) / depth);
        front = Math.max(front, x);
      }
      movingVolume += volume;
      xMoment += x * volume;
      zMoment += z * volume;
      if (x > 0) valleyVolume += volume;
    }
  for (let i = 0; i <= grid.columns; i++)
    for (let j = 0; j <= grid.rows; j++) {
      const p = i * (grid.rows + 1) + j;
      const addition = (bed[p] - run.initialBed[p]) * bedAreas[p];
      const x = xmin + i * dx;
      const z = zmin + j * dz;
      depositVolume += addition;
      if (x > 0) {
        valleyDeposit += addition;
        if (z < -40) southOfSpur += addition;
        if (z > 0) northOfSpur += addition;
      }
    }
  return {
    cellCount: grid.columns * grid.rows,
    maxDepth,
    maxSpeed,
    front,
    centre: movingVolume > 0 ? [xMoment / movingVolume, zMoment / movingVolume] : null,
    movingVolume,
    valleyVolume,
    depositVolume,
    valleyDeposit,
    southOfSpur,
    northOfSpur,
    crest: run.slide.sample(Math.floor((31 - xmin) / dx), Math.floor((-22 - zmin) / dz)),
    depositMass: run.slide.depositBudget.mass,
    requestedVolume: run.terrain.requestedVolume(),
    refusedVolume: run.terrain.refusedVolume(),
    initialMass: run.initialMass,
    mass: run.slide.mass,
    solidDensity,
  };
}

function axis(cells, spacing) {
  const radius = (cells * spacing) / 2;
  const exterior = 33;
  return [
    ...Array.from({ length: exterior }, (_, i) => -radius - (exterior - i) * 30),
    ...Array.from({ length: cells + 1 }, (_, i) => -radius + i * spacing),
    ...Array.from({ length: exterior }, (_, i) => radius + (i + 1) * 30),
  ];
}

function stoneTexture() {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = z / size;
      const vein = Math.sin(2 * Math.PI * (7 * u + 4 * v + 0.74 * Math.sin(2 * Math.PI * (3 * u - 2 * v))));
      const seam = Math.max(0, vein - 0.73) ** 1.3;
      const grain = random(x + 41, z + 73);
      const tint = Math.round(215 + 39 * grain - 89 * seam);
      data.set([tint, tint, tint, 255], 4 * (x + z * size));
    }
  }
  return new Texture({ data, width: size, height: size }, { wrapS: 'repeat', wrapT: 'repeat' });
}

function landscape(engine, run) {
  const xs = axis(grid.columns, dx);
  const zs = axis(grid.rows, dz);
  const count = xs.length * zs.length;
  const firstX = xs.indexOf(xmin);
  const firstZ = zs.indexOf(zmin);
  const coordinate = (i, j) => i + j * xs.length;
  const positions = new Float32Array(3 * count);
  const normals = new Float32Array(3 * count);
  const colors = new Float32Array(3 * count);
  const uvs = new Float32Array(2 * count);
  const bedIndices = new Int32Array(count).fill(-1);
  const hills = new Float64Array(count);
  const pattern = new Float64Array(count);
  const indices = new Uint32Array(6 * (xs.length - 1) * (zs.length - 1));
  let face = 0;
  for (let j = 0; j < zs.length; j++) {
    for (let i = 0; i < xs.length; i++) {
      const at = coordinate(i, j);
      const x = xs[i];
      const z = zs[j];
      hills[at] = terrainHeight(x, z);
      pattern[at] = 0.64 * noise(x / 38 + 12, z / 45) + 0.36 * noise(x / 18, z / 21 + 9);
      positions.set([x, hills[at], z], 3 * at);
      uvs.set([x / 18, -z / 18], 2 * at);
      const c = i - firstX;
      const r = j - firstZ;
      if (c >= 0 && c <= grid.columns && r >= 0 && r <= grid.rows) bedIndices[at] = r + (grid.rows + 1) * c;
      if (i === xs.length - 1 || j === zs.length - 1) continue;
      // Same diagonal as TerrainBed, with X varying fastest on the render side.
      indices.set([at, at + xs.length, at + 1, at + xs.length + 1, at + 1, at + xs.length], face);
      face += 6;
    }
  }
  const rubble = stoneTexture();
  const material = new Material({ color: [1, 1, 1, 1], map: rubble, roughness: 0.94, diffuseRoughness: 0.52 });
  const data = { positions, normals, colors, uvs, indices };
  const wet = new Float64Array(grid.columns * grid.rows);

  function paint() {
    const report = measure(run, wet);
    const raised = run.terrain.elevations();
    let meshDepositVolume = 0;
    let maximumRaised = 0;
    let meshRoundingBound = 0;
    for (let i = 0; i < xs.length; i++) {
      for (let j = 0; j < zs.length; j++) {
        const at = coordinate(i, j);
        const b = bedIndices[at];
        const x = xs[i];
        const z = zs[j];
        let mobile = 0;
        let deposit = 0;
        if (b >= 0) {
          const c = i - firstX;
          const r = j - firstZ;
          let adjacent = 0;
          for (let k = Math.max(0, r - 1); k < Math.min(grid.rows, r + 1); k++)
            for (let l = Math.max(0, c - 1); l < Math.min(grid.columns, c + 1); l++) {
              mobile += wet[l + grid.columns * k];
              adjacent++;
            }
          mobile /= adjacent;
          deposit = raised[b] - run.initialBed[b];
          // The bed is uploaded at accepted elevations. The mobile layer is interpolated from cell centres.
          positions[3 * at + 1] = raised[b] + mobile;
          const drawDeposit = positions[3 * at + 1] - mobile - Math.fround(run.initialBed[b]);
          meshDepositVolume += drawDeposit * bedAreas[b];
          meshRoundingBound += 2 ** -24 * (Math.abs(raised[b] + mobile) + Math.abs(run.initialBed[b])) * bedAreas[b];
          maximumRaised = Math.max(maximumRaised, drawDeposit);
        }
        const tint = pattern[at];
        const scar = bump((x + 226) / 61) * bump(corridor(x, z) / 62);
        const running = smooth(unit(mobile / 0.24));
        const settled = smooth(unit(deposit / 0.36));
        const heather = [0.062 + 0.067 * tint, 0.085 + 0.072 * tint, 0.06 + 0.052 * tint];
        const stripped = [0.29 + 0.09 * tint, 0.235 + 0.08 * tint, 0.16 + 0.07 * tint];
        const scree = smooth(unit((hills[at] - 270) / 350)) * smooth(unit(tint * 1.42));
        const bare = Math.max(0.86 * scar, 0.77 * scree);
        for (let channel = 0; channel < 3; channel++) {
          const old = mix(heather[channel], stripped[channel], bare);
          const coarse = [0.33, 0.256, 0.174][channel] + 0.093 * tint;
          const dust = [0.44, 0.345, 0.249][channel] + 0.099 * tint;
          colors[3 * at + channel] = mix(mix(old, dust, settled), coarse, running);
        }
      }
    }
    return { report, meshDepositVolume, maximumRaised, meshRoundingBound };
  }
  paint();
  const mesh = createMesh(engine, computeVertexNormals(data), material);
  return {
    mesh,
    refresh() {
      const values = paint();
      mesh.setGeometry(computeVertexNormals(data));
      return values;
    },
    dispose() {
      mesh.dispose();
      rubble.dispose();
      material.dispose();
    },
  };
}

function firSilhouette() {
  const positions = [];
  const colors = [];
  const indices = [];
  const heights = [0.08, 0.27, 0.4, 0.47, 0.58, 0.64, 0.73, 0.82, 0.89, 1];
  const radii = [0.026, 0.16, 0.054, 0.126, 0.04, 0.094, 0.024, 0.052, 0.021, 0.0001];
  const ring = 11;
  for (let j = 0; j < heights.length; j++) {
    for (let i = 0; i < ring; i++) {
      const angle = (2 * Math.PI * (i + 0.18 * (j & 1))) / ring;
      const spread = radii[j] * (0.75 + 0.46 * random(i + 15, j + 80));
      positions.push(
        spread * Math.cos(angle),
        heights[j] + 0.022 * (random(i + 98, j) - 0.5),
        spread * Math.sin(angle),
      );
      const k = random(i, j * 3 + 2);
      colors.push(0.039 + 0.033 * k, 0.081 + 0.05 * k, 0.038 + 0.03 * k);
      if (j < heights.length - 1) {
        const a = i + j * ring;
        const b = ((i + 1) % ring) + j * ring;
        indices.push(a, a + ring, b, b, a + ring, b + ring);
      }
    }
  }
  for (let i = 1; i < ring - 1; i++) {
    indices.push(0, i, i + 1);
    const tip = (heights.length - 1) * ring;
    indices.push(tip, tip + i + 1, tip + i);
  }
  const vertex = Float32Array.from(positions);
  return computeVertexNormals({
    positions: vertex,
    colors: Float32Array.from(colors),
    normals: new Float32Array(vertex.length),
    indices: Uint32Array.from(indices),
    uvs: new Float32Array((2 * vertex.length) / 3),
  });
}

function forest(engine) {
  const matrices = [];
  for (let j = -47; j <= 44; j++)
    for (let i = -44; i <= 51; i++) {
      const x = (i + random(i * 9, j * 3)) * 15;
      const z = (j + random(i * 2, j * 5 - 1)) * 15;
      const lower = z > 100 + 16 * Math.sin(x / 59);
      const upper = z < -105 + 13 * Math.sin(x / 91);
      const steep = terrainHeight(x + 4, z) - terrainHeight(x - 4, z);
      const altitude = terrainHeight(x, z);
      const patch = noise(x / 70 + 11, z / 63);
      if (
        (!lower && !upper) ||
        Math.abs(steep) > 5.4 ||
        altitude > 400 ||
        random(i + 25, j + 18) > 0.08 + 0.66 * patch ||
        z > 545
      )
        continue;
      const tall = 8 + 10 * random(i * 3, j * 17 + 13);
      const theta = 2 * Math.PI * random(i + 48, j - 52);
      const base = tall * (0.75 + 0.33 * random(i, j * 3));
      const c = base * Math.cos(theta);
      const s = base * Math.sin(theta);
      matrices.push(c, 0, -s, 0, 0, tall, 0, 0, s, 0, c, 0, x, altitude - 0.48, z, 1);
    }
  const material = new Material({ color: [0.69, 0.79, 0.67, 1], roughness: 0.95 });
  const mesh = createInstancedMesh(engine, firSilhouette(), material, matrices.length / 16);
  mesh.instances.setMatrices(0, new Float32Array(matrices));
  return {
    mesh,
    dispose() {
      mesh.dispose();
      material.dispose();
    },
  };
}

export async function mountGranularFlowFilm() {
  const run = await acceptedRunout();
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    exactSize: [width, height],
    antialias: false,
    backend: 'webgpu',
    camera: { position: [152, 379, 677], target: [-58, 110, -17], fov: 40, near: 10, far: 6500 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  const sky = Sky.attach(engine, {
    sunDirection: [0.56, 0.74, 0.32],
    timeScale: 0,
    turbidity: 2.35,
    exposure: -0.2,
    lighting: { intensity: 3, ambient: { day: [0.32, 0.38, 0.48], night: [0.012, 0.016, 0.024] } },
  });
  const haze = Fog.attach(engine, { color: '#a6b1bb', near: 760, far: 2890, heightFalloff: 0.00082, height: 110 });
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-510, 42, -280], max: [325, 390, 420] },
    resolution: 1024,
    filter: 'pcf',
    jitter: false,
  });
  const ground = landscape(engine, run);
  const timber = forest(engine);
  for (const item of [ground, timber]) {
    haze.add(item.mesh);
    shadows.add(item.mesh);
  }
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.07, dither: false });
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
  await waitForPipelines(draw);
  let current = 1;
  let saved;
  let savedAt;
  const accepted = new Map([[current, run.initial.bytes]]);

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
    async sample({ tick, action }) {
      if (action === 'restore') {
        if (savedAt !== tick) throw new Error('Restore the named granular film checkpoint at its saved tick.');
        run.world.restoreSnapshot(saved.bytes);
        current = savedAt;
      } else if (tick < current) {
        run.world.restoreSnapshot(run.initial.bytes);
        current = 1;
      }
      run.world.advance(tick);
      current = tick;
      const { report, meshDepositVolume, maximumRaised, meshRoundingBound } = ground.refresh();
      await waitForPipelines(draw);
      const snapshot = run.world.takeSnapshot();
      const previous = accepted.get(tick);
      if (
        previous &&
        (previous.length !== snapshot.bytes.length || snapshot.bytes.some((value, i) => value !== previous[i]))
      )
        throw new Error('Restore every accepted granular snapshot byte before replaying the same frame.');
      if (!previous) accepted.set(tick, snapshot.bytes);
      if (action === 'save') {
        saved = snapshot;
        savedAt = tick;
      }
      return {
        tick,
        ...report,
        meshDepositVolume,
        maximumRaised,
        meshRoundingBound,
        hash: run.world.hash(),
        image: await capture(),
      };
    },
    async dispose() {
      shadows.dispose();
      haze.dispose();
      ground.dispose();
      timber.dispose();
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
