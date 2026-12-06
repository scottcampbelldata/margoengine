import { presets } from '@margoengine/biomes/presets';
import { applyMatrix4, boxGeometry, mergeGeometries } from '@margoengine/geometry';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { Material, createInstancedMesh } from '@margoengine/materials';
import { Decals } from '@margoengine/post/decals';
import { TexturedScatter } from '@margoengine/scatter/textured';
import { Sky } from '@margoengine/sky';
import { sunPosition } from '@margoengine/sky/astro';
import { degrees } from '@margoengine/sky/sun';
import { VolumetricClouds } from '@margoengine/sky/volumetric-clouds';
import { ease, finishTexture, mix, ramp, rng, shotAt } from './film.js';
import { at, brushTexture } from './environment-films.js';
import { loadSolarLandscape } from './solar-landscape.js';
import { asset as libraryAsset } from './assets.js';

const site = { latitude: degrees(34.7805), longitude: degrees(-118.423) };
const day = Date.parse('2026-10-04T16:05:00Z');

function cells() {
  return brushTexture(512, 1024, (ctx, w, h) => {
    ctx.fillStyle = '#b9bac0';
    ctx.fillRect(0, 0, w, h);
    const random = rng(82341);
    for (let j = 0; j < 12; j++) {
      for (let i = 0; i < 6; i++) {
        const x = 12 + i * 82,
          y = 11 + j * 84;
        ctx.fillStyle = '#142034';
        ctx.fillRect(x - 1, y - 1, 78, 78);
        const g = ctx.createLinearGradient(x, y, x + 57, y + 100);
        const v = Math.round(29 + random() * 6);
        g.addColorStop(0, 'rgb(' + v + ',45,75)');
        g.addColorStop(0.5, 'rgb(' + (v + 3) + ',53,93)');
        g.addColorStop(1, '#192943');
        ctx.fillStyle = g;
        ctx.fillRect(x + 2, y + 2, 73, 73);
        ctx.strokeStyle = '#6d85a34d';
        ctx.lineWidth = 1;
        for (let k = 4; k < 75; k += 4) {
          ctx.beginPath();
          ctx.moveTo(x + 2, y + k);
          ctx.lineTo(x + 75, y + k);
          ctx.stroke();
        }
        ctx.fillStyle = '#b1bbcf8a';
        for (let k = 21; k < 73; k += 19) ctx.fillRect(x + k, y + 2, 1, 73);
      }
    }
  });
}

export async function buildSolarField(engine, shop, _cluster, shadows) {
  const landscape = await loadSolarLandscape();
  const ground = landscape.sample;
  const terrain = landscape.attach(engine);
  shadows.add(terrain, { static: true });
  const sky = Sky.attach(engine, {
    model: 'bruneton',
    timeScale: 0,
    // The haze takes the sky's own colour, so the fill below the horizon meets the sky (KB-FILMS-SOLARFOG1).
    fog: { density: 0.000118, start: 145 },
  });
  const clouds = VolumetricClouds.attach(engine, {
    sky,
    type: 'cumulus',
    bottom: 1580,
    top: 2690,
    coverage: 0.28,
    steps: 38,
    lightSteps: 4,
    temporal: false,
    wind: [7, 2],
    dimLight: false,
  });
  const textured = cells();
  const finish = finishTexture(187402, { r: 159, grain: 18, mottling: 24, streak: true });
  const pane = new Material({
    color: '#e9f3ff',
    map: textured,
    metalness: 0.08,
    roughness: 0.225,
    clearcoat: 0.74,
    clearcoatRoughness: 0.13,
  });
  const metal = new Material({ color: '#bec4c3', roughness: 0.62, metalness: 0.51, roughnessMap: finish });
  const motor = new Material({ color: '#668085', roughness: 0.56, metalness: 0.37, roughnessMap: finish });
  const base = new Material({ color: '#b2a18f', roughness: 0.86 });
  const wiring = new Material({ color: '#24272a', roughness: 0.53 });
  const backsheet = new Material({ color: '#aeb6b7', roughness: 0.78, roughnessMap: finish });
  const orange = new Material({ color: '#ac6444', roughness: 0.56 });
  const { group, part, box, ring, beam, sign } = shop;

  const rows = [];
  const fixed = [];
  const tubes = [];
  const moduleCount = 12;
  const segment = 14.3;
  const half = segment * 0.48;
  const width = 2.24;
  // The field rows carry the hero rows' module, layer for layer and material for material (glass with its cells, the
  // frame, the backsheet), so every row reads alike from the air (KB-FILMS-SOLARSTILLS1: the field drew one flat dark
  // box per module and the hero rows stood out as a lighter island).
  const modules = (size, y) =>
    mergeGeometries(
      Array.from({ length: moduleCount }, (_, p) =>
        applyMatrix4(boxGeometry(...size), at(0, y, (p - (moduleCount - 1) / 2) * 1.153)),
      ),
    );
  const railGeometry = mergeGeometries([
    applyMatrix4(boxGeometry(0.14, 0.14, segment - 0.43), at(0, 0, 0)),
    applyMatrix4(boxGeometry(0.03, 0.065, segment - 0.43), at(-width / 2, 0.088, 0)),
    applyMatrix4(boxGeometry(0.03, 0.065, segment - 0.43), at(width / 2, 0.088, 0)),
  ]);

  // The hero rows' drive heads, one placement each (solar-field/tracker-drive.glb, origin on the torque tube axis).
  const drives = [];
  for (let row = -33; row <= 37; row++) {
    const x = row * 6.92 + 1.13;
    for (let col = -15; col <= 15; col++) {
      const z = col * segment + (row % 3) * 0.22;
      if ((col > 8 && row > 21) || (col < -5 && row < -24) || col === 3 || col === -8 || row === -17 || row === 18)
        continue;
      const y = ground(x, z) + 1.98;
      if (row >= -1 && row <= 1 && col >= -2 && col <= 1) {
        const pivot = group('Tracker torque tube', null, [x, y, z]);
        const support = group('Driven support', null, [x, y, z]);
        rows.push(pivot);
        part(railGeometry, metal, undefined, undefined, pivot);
        for (let p = 0; p < moduleCount; p++) {
          const a = (p - (moduleCount - 1) / 2) * 1.153;
          box([2.224, 0.05, 1.124], metal, [0, 0.086, a], undefined, pivot, 0.009);
          box([2.17, 0.018, 1.077], pane, [0, 0.115, a], undefined, pivot);
          box([2.176, 0.008, 1.081], backsheet, [0, 0.057, a], undefined, pivot);
          box([2.07, 0.055, 0.08], metal, [0, -0.02, a - 0.34], undefined, pivot, 0.009);
          box([0.23, 0.053, 0.24], wiring, [0.38, 0.043, a + 0.22], undefined, pivot, 0.01);
          beam([0.43, 0.041, a + 0.25], [0.21, -0.08, a + 0.41], 0.013, wiring, pivot, true);
        }
        for (const v of [-4.78, 0, 4.78]) {
          const localGround = ground(x, z + v) - y;
          // The drive post stops under the drive head's mounting plate (solar-field/tracker-drive.glb, 0.31 m below
          // the tube); the bearing posts run up to their bearing ring.
          const top = v === 0 ? -0.31 : -0.12;
          box([0.33, top - localGround, 0.23], metal, [0, (localGround + top) / 2, v], undefined, support, 0.025);
          box([0.58, 0.18, 0.53], base, [0, localGround + 0.04, v], undefined, support, 0.05);
          // Turned half a turn about the vertical, so the controller box (the model's +x face) faces the aisle the
          // `drive` camera looks from; the slew ring stays on the tube's axis either way.
          if (v === 0) drives.push(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, x, y, z, 1);
          else ring([0.185, 0.185, 0.24], motor, [0, 0, v], [Math.PI / 2, 0, 0], support, 24);
        }
        continue;
      }
      tubes.push([x, y, z, row]);
      for (const v of [-half * 0.72, 0, half * 0.72]) fixed.push(...at(x, ground(x, z + v) + 0.9, z + v));
    }
  }
  const banks = [
    [modules([2.17, 0.018, 1.077], 0.115), pane],
    [modules([2.224, 0.05, 1.124], 0.086), metal],
    [modules([2.176, 0.008, 1.081], 0.057), backsheet],
    [railGeometry, metal],
  ].map(([geometry, material]) => {
    const mesh = createInstancedMesh(engine, geometry, material, tubes.length);
    mesh.instances.count = tubes.length;
    return mesh;
  });
  const posts = createInstancedMesh(engine, boxGeometry(0.33, 1.94, 0.23), metal, fixed.length / 16);
  posts.instances.count = fixed.length / 16;
  for (let i = 0; i < fixed.length / 16; i++) posts.instances.setMatrixAt(i, fixed.slice(i * 16, i * 16 + 16));

  // Ground cover from the asset library (solar-field/build_ground_cover.py: Poly Haven Shrub 02, Sand Rocks Small 01 and
  // Stone 01 scans, CC0): grey-green desert scrub thinned inside the fence and kept off the post lines, low rock
  // clusters and loose stones, all on the surveyed ground (KB-FILMS-SOLARSTILLS1: the floor drew one sand layer).
  const random = rng(77162);
  // sink is how far the model's own base goes under the surface, in the model's metres (the scans' heights: scrub
  // 1.1 to 2.3 m, rock cluster 0.54 m, stone 0.072 m), so a small stone is seated, never buried.
  const place = (x, z, size, yaw, sink = 0) => {
    const c = Math.cos(yaw) * size,
      s = Math.sin(yaw) * size;
    return [c, 0, -s, 0, 0, size, 0, 0, s, 0, c, 0, x, ground(x, z) - sink * size, z, 1];
  };
  // Inside the array: the aisles between rows only (posts every 6.92 m in x from 1.13), a bush at least 1.6 m off a post line.
  const inArray = (x, z) => x > -232 && x < 262 && Math.abs(z) < 222;
  const offPosts = (x) => {
    const u = (((x - 1.13) % 6.92) + 6.92) % 6.92;
    return u > 1.6 && u < 6.92 - 1.6;
  };
  const scrubSets = [[], [], [], []];
  const bush = (x, z, size) =>
    scrubSets[Math.floor(random() * 4) % 4].push(...place(x, z, size, random() * Math.PI * 2, 0.05));
  // Outside the fence: the open desert at the desert preset's measured creosote stand, 959 a hectare (Rock Valley,
  // Nevada; @margoengine/biomes/presets), over the ground less the array: 144,777 bushes. Far ones draw as imposters
  // (TexturedScatter's distance LOD, KB-SCATTER-TEXTUREDLOD1).
  const openDesert = 1300 * 1330 - 494 * 444,
    creosote = presets.desert.plants.find((p) => p.id === 'creosote').density;
  for (let n = 0, count = Math.round((openDesert / 1e4) * creosote); n < count; ) {
    const x = mix(-620, 680, random()),
      z = mix(-640, 690, random());
    if (inArray(x, z)) continue;
    bush(x, z, mix(0.5, 1.15, random()));
    n++;
  }
  // Inside the fence: graded ground that grows back low between the rows, about one small bush every 60 m2 of aisle
  // within 160 m of the hero rows, where the low shots look down the aisles.
  for (let n = 0; n < 900; ) {
    const r = 160 * Math.sqrt(random()),
      a = random() * Math.PI * 2,
      x = r * Math.cos(a),
      z = r * Math.sin(a);
    if (!inArray(x, z) || !offPosts(x)) continue;
    bush(x, z, mix(0.3, 0.6, random()));
    n++;
  }
  const rockPlaces = [],
    pebblePlaces = [];
  for (let i = 0; i < 520; i++) {
    const x = mix(-620, 680, random()),
      z = mix(-640, 690, random());
    if (inArray(x, z) && !offPosts(x)) continue;
    rockPlaces.push(...place(x, z, mix(0.35, 0.9, random()), random() * Math.PI * 2, 0.12));
  }
  // Loose stones where the camera is near the ground: the hero aisles around the origin, about one every 3 m2.
  for (let n = 0; n < 6000; ) {
    const r = 70 * Math.sqrt(random()),
      a = random() * Math.PI * 2,
      x = r * Math.cos(a),
      z = r * Math.sin(a);
    if (!offPosts(x + 1.0)) continue;
    pebblePlaces.push(...place(x, z, mix(0.6, 2.4, random()), random() * Math.PI * 2, 0.025));
    n++;
  }
  const cover = await Promise.all(
    ['scrub-a', 'scrub-b', 'scrub-c', 'scrub-d', 'rocks', 'pebble', 'tracker-drive'].map((name) =>
      loadGLTF(engine, libraryAsset('solar-field/' + name + '.glb'), { signal: AbortSignal.timeout(30_000) }),
    ),
  );
  const coverPlaces = [...scrubSets, rockPlaces, pebblePlaces, drives];
  const scatters = cover.map((model, i) => {
    const scatter = TexturedScatter.attach(engine, model, new Float32Array(coverPlaces[i]));
    shadows.add(scatter.model); // the copies drawn whole
    shadows.add(scatter); // the imposters
    return scatter;
  });

  // Service-truck tracks pressed into the sand (solar-field/tyre-track.png, made by the same script), multiply decals
  // 2.6 x 10.4 m laid end to end down the access lanes to the inverter stations and along the hero aisle, each pass
  // wandering a little.
  const trackImage = await fetch(libraryAsset('solar-field/tyre-track.png'), { signal: AbortSignal.timeout(30_000) })
    .then((response) => {
      if (!response.ok) throw new Error('The tyre-track decal is unavailable.');
      return response.blob();
    })
    .then((blob) => createImageBitmap(blob));
  const decals = Decals.attach(engine, { minPixels: 1 });
  decals.setAtlas((device) => {
    const texture = device.createTexture({
      size: [trackImage.width, trackImage.height],
      format: 'rgba8unorm-srgb',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture({ source: trackImage }, { texture }, [trackImage.width, trackImage.height]);
    return texture;
  });
  const tracks = [];
  const lane = (from, to, fixed, alongX, passes) => {
    for (let pass = 0; pass < passes; pass++) {
      const offset = (pass - (passes - 1) / 2) * 1.1 + mix(-0.3, 0.3, random()),
        phase = random() * 6.28;
      for (let t = from; t < to; t += 9.6) {
        const side = fixed + offset + 0.45 * Math.sin(t / 37 + phase);
        const [x, z] = alongX ? [t, side] : [side, t];
        tracks.push({
          position: [x, ground(x, z), z],
          direction: [0, -1, 0],
          up: alongX ? [1, 0, 0] : [0, 0, 1],
          width: 2.6,
          height: 10.4,
          depth: 3,
          color: [1, 1, 1],
        });
      }
    }
  };
  lane(-236, 266, 3 * segment, true, 2);
  lane(-236, 266, -8 * segment, true, 2);
  lane(-224, 224, -17 * 6.92 + 1.13, false, 1);
  lane(-224, 224, 18 * 6.92 + 1.13, false, 2);
  lane(-200, 210, 4.59, false, 1);
  decals.setDecals(tracks);

  const stationPaint = new Material({ color: '#bbbcad', roughness: 0.58, roughnessMap: finish, metalness: 0.26 });
  const vent = new Material({ color: '#434846', roughness: 0.65, metalness: 0.23 });
  for (const [x, z] of [
    [36, 44],
    [-55, -114],
    [132, 44],
    [-145, 44],
  ]) {
    const pad = group('Field inverter station', null, [x, ground(x, z) + 0.06, z]);
    box([4.82, 0.15, 2.07], base, [0, 0.03, 0], undefined, pad, 0.028);
    box([2.87, 1.41, 0.89], stationPaint, [0, 0.87, -0.19], undefined, pad, 0.06);
    box([2.92, 0.055, 0.92], metal, [0, 1.58, -0.2], undefined, pad, 0.02);
    for (const door of [-0.95, 0, 0.95]) {
      box([0.9, 1.25, 0.04], stationPaint, [door, 0.89, 0.279], undefined, pad, 0.022);
      box([0.43, 0.47, 0.017], vent, [door - 0.062, 0.94, 0.305], undefined, pad, 0.013);
      for (let rung = 0; rung < 10; rung++)
        box([0.43, 0.02, 0.02], metal, [door - 0.062, 0.73 + 0.045 * rung, 0.325], undefined, pad, 0.006);
      box([0.029, 0.176, 0.034], vent, [door + 0.354, 0.92, 0.326], undefined, pad, 0.006);
    }
    sign(['PV INVERTER', 'HIGH VOLTAGE'], [0.263, 0.116], [0, 1.33, 0.308], undefined, pad, {
      foreground: '#2e281d',
      background: '#dfb76c',
    });
    for (const post of [-1.53, 1.55]) ring([0.048, 0.049, 0.78], orange, [post, 0.46, 0.82], undefined, pad, 18);
  }

  for (const x of [17.6, 18.5]) {
    box([0.07, 1.21, 0.07], metal, [x, ground(x, 2.9) + 0.61, 2.9], undefined, null, 0.01);
  }
  sign(['SOLAR TRACKER FIELD', 'ARRAY 04'], [1.29, 0.43], [18.05, ground(18.05, 2.9) + 1.09, 2.96], [0, -0.1, 0]);
  for (const x of [-0.58, 0.61]) {
    box([0.13, 1.41, 0.12], metal, [x, ground(x, 9.22) + 0.74, 9.22]);
  }
  const rowCamera = [4.55, 3.38 + ground(4.55, -30.3), -30.3];
  const rowTarget = [1.85, 1.9 + ground(1.85, -11), -11];
  const shots = [
    [5.8, [3.81, 2.97, 10.46], [2.82, 2.34, 5.46], [1.08, 1.9, 4.6], [0.9, 1.9, 0.2], 44],
    [19, [-1.62, 1.18, 1.44], [-0.92, 1.27, -0.94], [0.81, 1.59, 0.13], [0.96, 1.62, 0.12], 40],
    [31.9, rowCamera, rowCamera, rowTarget, rowTarget, 46],
    [55, [36, 18, -47], [180, 137, -215], [25, 0, 23], [18, -5, 96], 52],
    [68, [-183, 31, -85], [-195, 47, -24], [47, 1, 88], [51, 4, 92], 43],
    [90, [172, 76, -249], [205, 82, -187], [1, 4, 71], [4, 4, 78], 49],
  ];
  const cues = [
    [0.2, 5.6, 'Hundreds of trackers. One moving target.'],
    [7.2, 15.8, 'A motor drives the north-south torque tube.'],
    [20.5, 30.7, 'Time-lapse • The panels tilt from east to west.'],
    [34.3, 42.7, 'The rows keep tilting into the afternoon.'],
    [44.8, 53.5, 'Each foundation follows the surveyed ground.'],
    [57.6, 65.9, 'From the west, the panels catch the afternoon light.'],
    [72.3, 80.2, 'One mechanism, repeated across the valley floor.'],
  ];
  const working = new Float32Array(16);
  for (let j = 0; j < 16; j++) working[j] = j % 5 === 0 ? 1 : 0;
  let stamp = -1;
  function apply(time) {
    // Compress late morning through early afternoon into the fixed-camera shot.
    const progressed = 0.135 * ease(time / 20) + 0.5 * ramp(time, 20, 30.6) + 0.365 * ramp(time, 30, 77);
    const sun = sunPosition(new Date(day + 7.45 * 3600000 * progressed), site);
    sky.options.sunDirection = [...sun.direction];
    const position = sun.direction;
    const dayFactor = Math.max(0.56, Math.min(1, position[1] * 1.63));
    engine.lighting.direction.set([...position, 2.18 * dayFactor]);
    engine.lighting.radiance.set([1.05, mix(0.79, 0.96, dayFactor), mix(0.63, 0.9, dayFactor), 0.6]);
    const tilt = 0.45 * ease(time / 5.8) - 0.45 + Math.atan2(-position[0], Math.max(position[1], 0.22));
    const slope = Math.max(-0.94, Math.min(0.94, tilt));
    for (const pivot of rows) pivot.setRotation([0, 0, slope]);
    if (stamp !== time) {
      stamp = time;
      const c = Math.cos(slope);
      const s = Math.sin(slope);
      working[0] = working[5] = c;
      working[1] = s;
      working[4] = -s;
      for (const [i, [x, y, z]] of tubes.entries()) {
        working[12] = x;
        working[13] = y;
        working[14] = z;
        for (const bank of banks) bank.instances.setMatrixAt(i, working);
      }
    }
    const view = shotAt(shots, time);
    if (time < 19) {
      view.position[1] += ground(view.position[0], view.position[2]);
      view.target[1] += ground(view.target[0], view.target[2]);
    }
    return view;
  }
  return {
    apply,
    cues,
    models: [...banks, posts],
    // Settles once every scatter's LOD has drawn (its imposter baked): the page is ready only then.
    ready: Promise.all(scatters.map((scatter) => scatter.ready)),
    dispose() {
      terrain.dispose();
      clouds.dispose();
      textured.dispose();
      finish.dispose();
      for (const bank of banks) bank.dispose();
      posts.dispose();
      for (const scatter of scatters) scatter.dispose();
      for (const model of cover) model.dispose();
      decals.dispose();
      trackImage.close();
    },
    inspection: { racks: tubes.length + rows.length, modules: (tubes.length + rows.length) * moduleCount },
  };
}
