import { EngineKernel } from '@margoengine/core';
import { roundedBoxGeometry } from '@margoengine/geometry/extras';
import { computeVertexNormals } from '@margoengine/geometry/utils';
import { createMesh, Material, Texture } from '@margoengine/materials';
import { PhysicsWorld, worldMemory } from '@margoengine/physics/world';
import { Shadows } from '@margoengine/shadows';
import { Font, Text, TextRenderer } from '@margoengine/text';
import { Tonemap } from '@margoengine/tonemap';
import { waitForPipelines } from '../../../scripts/support/gpu-ready.js';

const width = 896;
const height = 504;
const fps = 60;
const secondsPerSecond = 86400;
const texSize = 512;
const signedCell = [-5, 2, 8];
const fov = 37;
const eye = [4.8, 30.2, 24.4];
const target = [0.15, 0.92, 0.12];
const clamp = (v) => Math.max(0, Math.min(1, v));
const smooth = (v) => clamp(v) ** 2 * (3 - 2 * clamp(v));
const mix = (a, b, t) => a + (b - a) * t;

function seed(x, y) {
  let n = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function noise(x, y) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = smooth(x - i);
  const v = smooth(y - j);
  return mix(mix(seed(i, j), seed(i + 1, j), u), mix(seed(i, j + 1), seed(i + 1, j + 1), u), v);
}

// Original schematic relief, based on the NPS description and photographs of the Kaweah drainages and the western
// Sierra Nevada foothills. It is a display surface, and aerial perimeter observations are the archival data here.
function canyon(u, v) {
  const a = 0.72 - 0.31 * u + 0.036 * Math.sin(3.1 * u + 0.6) + 0.028 * Math.sin(15.0 * u + 0.4);
  const b = 0.72 - 0.69 * u + 0.05 * Math.cos(9.0 * u + 0.23);
  const c = 0.78 + 0.09 * u - 0.059 * Math.cos(12.7 * u + 2.0);
  return Math.min(Math.abs(v - a), Math.abs(v - b), Math.abs(v - c));
}

function terrainY(u, v) {
  const ridge = noise(9.6 * u + 13.5, 11.2 * v + 23.5);
  const rough = noise(29 * u + 4.6, 32 * v + 9.2) + 0.35 * noise(69 * u, 73 * v);
  const back = smooth((u - 0.11) / 0.85);
  const ravine = smooth(canyon(u, v) / (0.037 + 0.03 * (1 - u)));
  const shoulders = 0.47 * noise(u * 4.3, v * 4.8 + 2.1);
  return 0.18 + 1.03 * back + 0.37 * shoulders + (0.26 + back) * (0.88 * ridge + 0.27 * rough) * ravine;
}

function groundTexture() {
  const base = new Uint8Array(texSize * texSize * 4);
  for (let j = 0; j < texSize; j++)
    for (let i = 0; i < texSize; i++) {
      const u = (i + 0.5) / texSize;
      const v = (j + 0.5) / texSize;
      const ridge = terrainY(u, v);
      const slope = Math.hypot(terrainY(u + 0.003, v) - ridge, terrainY(u, v + 0.003) - ridge);
      const forest = smooth((ridge - 0.42) / 0.75) * (1 - 0.54 * smooth((ridge - 1.62) / 0.62));
      const scrub = noise(u * 17 + 6.4, v * 22.4) * 0.77 + noise(u * 62.8, v * 77.8) * 0.23;
      const stone = Math.max(0.8 * smooth((slope - 0.019) / 0.053), 0.63 * smooth((ridge - 1.72) / 0.68));
      const water = 0.78 * (1 - smooth(canyon(u, v) / 0.009)) * smooth((0.96 - u) / 0.8);
      const a = (i + j * texSize) * 4;
      const ochre = [140 + 26 * scrub, 135 + 16 * scrub, 95 + 25 * scrub];
      const spruce = [68 + 40 * scrub, 92 + 40 * scrub, 77 + 30 * scrub];
      const granite = [158 + 30 * scrub, 155 + 31 * scrub, 142 + 33 * scrub];
      const kaweah = [68, 113, 115];
      for (let k = 0; k < 3; k++) {
        const fine = 7.5 * (seed(i, j) - 0.5);
        base[a + k] = Math.round(
          mix(mix(mix(ochre[k], spruce[k], forest), granite[k], stone), kaweah[k], water) + fine,
        );
      }
      base[a + 3] = 255;
    }
  return base;
}

function reliefMesh(sx, sz) {
  const samples = 157;
  const positions = new Float32Array(samples * samples * 3);
  const normals = new Float32Array(positions.length);
  const uvs = new Float32Array(samples * samples * 2);
  const indices = new Uint32Array((samples - 1) ** 2 * 6);
  let n = 0;
  for (let j = 0; j < samples; j++)
    for (let i = 0; i < samples; i++) {
      const u = i / (samples - 1);
      const v = j / (samples - 1);
      const a = i + j * samples;
      positions.set([(u - 0.5) * sx, terrainY(u, v), (v - 0.5) * sz], a * 3);
      uvs.set([u, v], a * 2);
      if (i + 1 < samples && j + 1 < samples) {
        indices.set([a, a + samples, a + 1, a + 1, a + samples, a + samples + 1], n);
        n += 6;
      }
    }
  return computeVertexNormals({ positions, normals, uvs, indices });
}

function sectionMesh(sx, sz) {
  const corners = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
  ];
  const points = [];
  const uvs = [];
  const colors = [];
  const indices = [];
  const bands = [0, 0.09, 0.28, 0.45, 0.66, 0.84, 1];
  const profile = [
    [0.08, 0.113, 0.104],
    [0.093, 0.131, 0.118],
    [0.132, 0.17, 0.136],
    [0.108, 0.13, 0.124],
    [0.154, 0.174, 0.133],
    [0.14, 0.175, 0.142],
    [0.149, 0.184, 0.141],
  ];
  for (let side = 0; side < 4; side++) {
    const [a, b] = corners[side];
    const [c, d] = corners[side + 1];
    for (let i = 0; i <= 156; i++) {
      const t = i / 156;
      const u = mix(a, c, t);
      const v = mix(b, d, t);
      const at = points.length / 3;
      const h = terrainY(u, v);
      for (let j = 0; j < bands.length; j++) {
        const uneven = Math.sin(16.4 * t + 6.3 * side + 1.6 * j) * 0.06 * Math.sin(Math.PI * bands[j]);
        const shade = 0.85 + 0.14 * noise(t * 12, side + j * 3);
        points.push((u - 0.5) * sx, mix(-0.28, h, bands[j]) + uneven, (v - 0.5) * sz);
        uvs.push(u, v);
        colors.push(...profile[j].map((x) => x * shade));
        const x = at + j;
        if (i < 156 && j + 1 < bands.length) indices.push(x, x + 1, x + 7, x + 1, x + 8, x + 7);
      }
    }
  }
  return computeVertexNormals({
    positions: new Float32Array(points),
    normals: new Float32Array(points.length),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  });
}

function coordinates(x, y, distance, angle = fov) {
  const norm = (v) => v.map((n) => n / Math.hypot(...v));
  const cross = ([a, b, c], [d, e, f]) => [b * f - c * e, c * d - a * f, a * e - b * d];
  const forward = norm(target.map((value, i) => value - eye[i]));
  const right = norm(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const spread = distance * Math.tan((angle / 360) * Math.PI);
  return eye.map(
    (value, i) =>
      value +
      distance * forward[i] +
      ((right[i] * spread * width) / height) * (2 * x - 1) +
      up[i] * spread * (1 - 2 * y),
  );
}

function drawMap(engine, shadows, grid, surveyDate) {
  const models = [];
  const materials = [];
  const base = groundTexture();
  const data = base.slice();
  const texture = new Texture(
    { data, width: texSize, height: texSize },
    { colorSpace: 'srgb', mipmaps: false, flipY: false },
  );
  const longest = Math.max(grid.columns, grid.rows);
  const sx = (21.3 * grid.columns) / longest;
  const sz = (21.3 * grid.rows) / longest;
  const material = (options) => {
    const m = new Material(options);
    materials.push(m);
    return m;
  };
  const mesh = (name, geometry, look, point = [0, 0, 0]) => {
    const model = createMesh(engine, geometry, look);
    model.root.name = name;
    model.root.setPosition(point);
    shadows.add(model);
    models.push(model);
    return model;
  };
  const box = (name, point, size, look, radius) => mesh(name, roundedBoxGeometry(...size, 2, radius), look, point);
  const top = material({ color: '#ffffff', map: texture, roughness: 0.91, diffuseRoughness: 0.51 });
  const sides = material({ roughness: 0.91 });
  const edge = material({ color: '#35504d', roughness: 0.68, metalness: 0.28 });
  const rail = material({ color: '#747064', roughness: 0.58, metalness: 0.59 });
  const table = material({ color: '#242e32', roughness: 0.94 });
  mesh('Schematic Sierra Nevada relief', reliefMesh(sx, sz), top);
  mesh('Sierra relief cartographic section', sectionMesh(sx, sz), sides);
  box('Beveled display plinth', [0, -0.49, 0], [sx + 0.82, 0.43, sz + 0.82], edge, 0.15);
  box('Fine frame marking the grid boundary', [0, -0.287, 0], [sx + 0.28, 0.07, sz + 0.28], rail, 0.025);
  box('Museum platform', [0, -0.83, 0], [140, 0.24, 120], table, 0.05);
  const legend = TextRenderer.attach(engine);
  const regular = new Font({ family: 'Arial, sans-serif', weight: 400 });
  const strong = new Font({ family: 'Arial, sans-serif', weight: 600 });
  const label = (text, x, y, fontSize, color, font = regular) =>
    legend.add(
      new Text({
        text,
        position: coordinates(x, y, 25),
        font,
        fontSize,
        color,
        billboard: true,
        onTop: true,
      }),
    );
  label('KNP Complex · 2021', 0.065, 0.095, 0.85, '#e8edf0', strong);
  label('Observed perimeters', 0.065, 0.145, 0.42, '#bacacc');
  const dateLabel = label(surveyDate, 0.704, 0.098, 0.55, '#f4c48a', strong);
  label('Latest archived survey', 0.704, 0.14, 0.36, '#b4c2c1');
  label('First seen this survey', 0.065, 0.922, 0.35, '#f5b766');
  label('First seen earlier', 0.255, 0.922, 0.35, '#e1916a');
  label('GOFER · schematic relief', 0.722, 0.922, 0.36, '#b4c2c1');

  const [columns, rows] = [grid.columns, grid.rows];
  const classification = new Uint8Array(columns * rows);
  return {
    update(ages, time, latest, date, visible) {
      dateLabel.text = date;
      data.set(base);
      for (let i = 0; i < ages.length; i++)
        classification[i] = ages[i] < 0 ? 0 : Math.abs(time - ages[i] - latest) < 1e-6 ? 2 : 1;
      if (visible) {
        for (let j = 0; j < texSize; j++)
          for (let i = 0; i < texSize; i++) {
            const u = ((i + 0.5) * columns) / texSize;
            const v = ((j + 0.5) * rows) / texSize;
            const x = Math.floor(u),
              z = Math.floor(v),
              word = x + columns * z;
            const category = classification[word];
            if (!category) continue;
            const edge =
              (u - x < 0.13 && (x === 0 || !classification[word - 1])) ||
              (u - x > 0.87 && (x + 1 === columns || !classification[word + 1])) ||
              (v - z < 0.13 && (z === 0 || !classification[word - columns])) ||
              (v - z > 0.87 && (z + 1 === rows || !classification[word + columns]));
            const color = edge ? [247, 199, 136] : category === 2 ? [230, 154, 83] : [191, 105, 80];
            const a = (i + j * texSize) * 4;
            const alpha = edge ? 0.94 : category === 2 ? 0.79 : 0.83;
            for (let k = 0; k < 3; k++) data[a + k] = Math.round(mix(base[a + k], color[k], alpha));
          }
      }
      texture.update();
    },
    dispose() {
      legend.dispose();
      for (const model of models) model.dispose();
      for (const m of materials) m.dispose();
      texture.dispose();
    },
  };
}

export async function mountWildfireHistoryFilm(archive) {
  const { WildfireHistory } = await import('@margoengine/physics/wildfire-history');
  const { columns, rows, spacing, surveyIndex, surveys } = archive;
  const times = Float64Array.from(surveyIndex, (sequence) =>
    sequence === -1 ? Infinity : surveys[sequence].sourceTime,
  );
  const model = await WildfireHistory.load();
  const world = new PhysicsWorld({ rate: { num: fps, den: 1 }, cellSize: 65_536, memory: worldMemory(false) });
  world.add(model, { columns, rows, spacing, firstSeen: times, secondsPerSecond }, signedCell);
  const zero = world.takeSnapshot();
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    exactSize: [width, height],
    antialias: false,
    camera: { position: eye, target, fov, near: 0.55, far: 145 },
  });
  const gpu = engine.gpu;
  const errors = [];
  engine.onError = (error) => errors.push(String(error));
  gpu.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  gpu.pushErrorScope('validation');
  engine.scene.background = '#283337';
  engine.lighting.direction.set([-0.62, 0.62, -0.48, 1.7]);
  engine.lighting.radiance.set([1.22, 1.08, 0.88, 0.72]);
  engine.lighting.ambient.set([0.45, 0.59, 0.62]);
  const shadows = Shadows.attach(engine, {
    bounds: { min: [-12.5, -0.8, -12.5], max: [12.5, 5, 12.5] },
    resolution: 1536,
    filter: 'pcf',
    jitter: false,
  });
  const relief = drawMap(engine, shadows, model.grid(), 'Before first survey');
  const tone = Tonemap.attach(engine, { curve: 'neutral', exposure: -0.09, dither: false });
  const color = gpu.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const output = gpu.createBuffer({
    size: width * height * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const view = { camera: engine.camera, viewport: [0, 0, 1, 1], target: { color } };
  const encoded = document.createElement('canvas');
  encoded.width = width;
  encoded.height = height;
  const pixels = encoded.getContext('2d');
  const draw = () => engine.render({ delta: 0, views: [view] });
  await shadows.ready;
  await waitForPipelines(draw);
  let current = 0;
  let saved;
  const held = new Map([[0, zero.bytes]]);

  async function capture() {
    const commands = gpu.createCommandEncoder();
    commands.copyTextureToBuffer({ texture: color }, { buffer: output, bytesPerRow: width * 4 }, [width, height]);
    gpu.queue.submit([commands.finish()]);
    await output.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8ClampedArray(output.getMappedRange()).slice();
    output.unmap();
    pixels.putImageData(new ImageData(bytes, width, height), 0, 0);
    return encoded.toDataURL('image/png').split(',')[1];
  }

  return {
    fps,
    secondsPerSecond,
    async sample({ tick, action, showArchive = true }) {
      if (action === 'restore') {
        if (saved?.tick !== tick) throw new Error('Restore the archive at its saved presentation frame.');
        world.restoreSnapshot(saved.bytes);
      } else if (tick < current) world.restoreSnapshot(zero.bytes);
      world.advance(tick);
      current = tick;
      const snapshot = world.takeSnapshot();
      const before = held.get(tick);
      if (before && (snapshot.bytes.length !== before.length || snapshot.bytes.some((value, i) => value !== before[i])))
        throw new Error('The entire observed-history state must match held and restored presentation frames.');
      if (!before) held.set(tick, snapshot.bytes);
      if (action === 'save') saved = { tick, bytes: snapshot.bytes };
      const coverage = model.coverage();
      const ages = model.readAge();
      const survey = surveys.findLast(
        ({ sourceTime }) => coverage.archiveTime >= sourceTime && coverage.observedCells > 0,
      );
      const date = survey ? survey.utc.slice(0, 10) : 'Before first survey';
      const timestamp = survey ? `${date} · ${survey.utc.slice(11, 16)} UTC` : date;
      let recounted = 0;
      for (let i = 0; i < ages.length; i++) {
        if (ages[i] >= 0) {
          if (Math.abs(coverage.archiveTime - ages[i] - times[i]) >= 1e-6)
            throw new Error('Every mapped cell must retain its actual archived first survey time.');
          recounted++;
        } else if (ages[i] !== -1) throw new Error('Mark unknown archive cells as unobserved.');
      }
      if (recounted !== coverage.observedCells) throw new Error('Draw precisely the accepted observed cell count.');
      relief.update(ages, coverage.archiveTime, survey?.sourceTime, timestamp, showArchive);
      await waitForPipelines(draw);
      return { tick, coverage, date, hash: snapshot.hash, image: await capture() };
    },
    async dispose() {
      relief.dispose();
      shadows.dispose();
      tone.dispose();
      output.destroy();
      color.destroy();
      const validation = (await gpu.popErrorScope())?.message ?? null;
      engine.dispose();
      return { errors, validation };
    },
  };
}
