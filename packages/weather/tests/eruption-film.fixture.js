import { EngineKernel } from '@margoengine/core';
import { Fog } from '@margoengine/environment/main';
import { createMesh, Material } from '@margoengine/materials';
import { PhysicsWorld } from '@margoengine/physics/world';
import { DepthTexture } from '@margoengine/post/depth';
import { Sky } from '@margoengine/sky';
import { heightfieldGeometry } from '@margoengine/terrain';
import { Tonemap } from '@margoengine/tonemap';
import { Clouds } from '@margoengine/vfx/clouds';

import { Eruption, EruptionSolver } from '@margoengine/weather/eruption';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const ventAltitude = 1700;
const bounds = 32000;
const clamp = (t) => Math.max(0, Math.min(1, t));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (x) => x * x * (3 - 2 * x);
const blend = (a, b, t) => a.map((value, i) => mix(value, b[i], t));

function noise(x, z) {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const tx = smooth(x - i);
  const tz = smooth(z - j);
  const corner = (a, b) => {
    let v = Math.imul(a, 0x45d9f3b) ^ Math.imul(b, 0x119de1f3);
    v = Math.imul(v ^ (v >>> 16), 0x7feb352d);
    v = Math.imul(v ^ (v >>> 15), 0x846ca68b);
    return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
  };
  return mix(mix(corner(i, j), corner(i + 1, j), tx), mix(corner(i, j + 1), corner(i + 1, j + 1), tx), tz);
}

// Appearance reference: USGS 1980 yearbook cover (Spirit Lake and the breached dome), and the noon Plinian column in
// USGS publication pp1386j, figure 12B. This is an authored Cascade-style setting and an independent scenario.
function relief(x, z) {
  const r = Math.hypot(x, z);
  const angle = Math.atan2(z, x);
  const broad = noise(x / 8900 + 11, z / 7200 - 3);
  const valleys = noise((x + z * 0.23) / 3400 + 5, (z - x * 0.18) / 4800 - 8);
  const distant = smooth(clamp((r - 3900) / 5800));
  const ridges = 575 + distant * (950 * broad + 1380 * valleys ** 2);
  const mound = clamp(1 - r / (5800 + 410 * Math.cos(angle + 0.8))) ** 1.61;
  const channels = 0.52 * Math.sin(angle * 9) + 0.31 * Math.sin(angle * 17 + 0.7);
  const crater = 505 * Math.exp(-(((r - 590) / 570) ** 2)) * (0.76 + 0.24 * Math.cos(angle - 3.1));
  const grain = (noise(x / 870 + 4, z / 630 + 16) - 0.5) * 175 + (noise(x / 210, z / 220 + 4) - 0.5) * 57;
  const broken = 1 - Math.exp(-((r / 630) ** 2));
  const cone = ridges + 1055 * mound + crater + broken * (grain + 190 * mound * channels);
  const lakeX = x - 4750;
  const lakeZ = z - 5600 + 0.2 * lakeX;
  const lake = Math.hypot(lakeX / 3800, lakeZ / 2600);
  const shore = smooth(clamp((1.19 - lake + 0.15 * noise(x / 820, z / 700)) / 0.46));
  const lakeBed = 230 + 160 * clamp(lake) ** 2;
  return mix(mix(ventAltitude, cone, smooth(clamp(r / 260))), lakeBed, shore);
}

function terrain(engine) {
  const land = heightfieldGeometry(relief, { size: [2 * bounds, 2 * bounds], resolution: 384 });
  const colors = new Float32Array(land.positions.length);
  for (let i = 0; i < colors.length; i += 3) {
    const [x, h, z] = land.positions.subarray(i, i + 3);
    const up = land.normals[i + 1];
    const r = Math.hypot(x, z);
    const grain = 0.55 * noise(x / 400 + 7, z / 390 + 2) + 0.45 * noise(x / 170 + 18, z / 180);
    const scree = smooth(clamp((h - 780 + 430 * (grain - 0.5)) / 970)) * clamp(1.8 - r / 5700);
    const forest = blend([0.048, 0.074, 0.053], [0.099, 0.126, 0.079], grain);
    const rock = blend([0.071, 0.066, 0.062], [0.256, 0.195, 0.139], grain);
    const bands = 0.5 + 0.5 * Math.cos(h / 53 + 1.6 * noise(x / 960, z / 950));
    const exposed = clamp((0.94 - up) * 2.3 + 0.45 * scree + 0.13 * bands * scree);
    const frost = smooth(clamp((h - 1850 + 380 * (grain - 0.53)) / 360)) * smooth(clamp((up - 0.44) / 0.44));
    const color = blend(blend(forest, rock, exposed), [0.5, 0.49, 0.46], 0.8 * frost);
    colors.set(color, i);
  }
  return createMesh(
    engine,
    { ...land, colors },
    new Material({ color: [1, 1, 1, 1], roughness: 0.93, diffuseRoughness: 0.65 }),
  );
}

export async function mountEruptionFilm() {
  const options = {
    vent: [0, ventAltitude, 0],
    massRate: 1e6,
    start: 30,
    rise: 40,
    duration: 3600,
    frontSpeed: 0.55,
    wind: 4,
    windDirection: 90,
    color: [0.128, 0.112, 0.096],
    umbrellaColor: [0.196, 0.185, 0.174],
    seed: 173,
  };
  const eruption = await Eruption.load(options, AbortSignal.timeout(15_000));
  const solver = new EruptionSolver();
  // Each frame of this accelerated 60 fps take advances one eruption second.
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver, { eruption, timeScale: 60 });
  const initial = world.takeSnapshot();
  let current = 0;
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    exactSize: [width, height],
    antialias: false,
    backend: 'webgpu',
    camera: { position: [-5200, 4400, 19600], target: [1700, 4680, 0], fov: 37, near: 100, far: 100000 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  const sun = [-0.68, 0.49, 0.55];
  const depth = DepthTexture.attach(engine);
  const sky = Sky.attach(engine, {
    sunDirection: sun,
    timeScale: 0,
    turbidity: 2.4,
    exposure: 0.05,
    lighting: { intensity: 2.7, ambient: { day: [0.3, 0.36, 0.45], night: [0.012, 0.018, 0.027] } },
  });
  const ground = terrain(engine);
  const haze = Fog.attach(engine, { color: '#8e9caf', near: 9500, far: 57000, heightFalloff: 0.00038, height: 700 });
  haze.add(ground);
  const lake = createMesh(
    engine,
    heightfieldGeometry(() => 470, { size: [10000, 7500], origin: [-250, 1850], resolution: 2 }),
    new Material({ color: '#31515d', roughness: 0.21 }),
  );
  haze.add(lake);
  const ash = Clouds.attach(engine, {
    limit: 3300,
    relief: 0.95,
    lightDirection: sun,
    lightColor: [1, 0.89, 0.76],
    ambient: 0.51,
    density: 0.47,
    softness: 80,
    depth: () => depth.texture,
  });
  ash.setFog(haze);
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.12, dither: false });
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
    async sample(time) {
      if (time < current) world.restoreSnapshot(initial.bytes);
      world.advance(time);
      current = time;
      solver.drawPlume(ash, 32, 76);
      await waitForPipelines(draw);
      return {
        column: solver.column(),
        umbrella: solver.umbrella(),
        reading: solver.reading(),
        snapshot: Array.from(world.takeSnapshot().bytes),
        stats: { ...ash.stats },
        image: await capture(),
      };
    },
    async dispose() {
      solver.dispose();
      eruption.dispose();
      ash.dispose();
      lake.dispose();
      haze.dispose();
      ground.dispose();
      sky.dispose();
      tone.dispose();
      depth.dispose();
      frame.destroy();
      readback.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
