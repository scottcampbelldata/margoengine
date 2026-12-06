// Track check: the whole-scene check of @margoengine/vehicles/track. One curved, climbing, canted route (the RailTrack
// the rail physics would run) is graded into rolling ground with trackGround, the track is built on it with buildTrack,
// parsed in memory by gltf/pbr, weathered with its scanned materials (installWear, scans from the asset library's
// track/textures folder, ?scans=), switched by lodSwitch and bound as collision. The camera follows the route itself:
// rail level, three-quarter and wide (?capture=1, examples/track-check/shot.json). Its sleepers are the track kit's
// library parts (asset library track/kit, ?kit=, ?kit=none for the generated ones) drawn by placeTrackKit; the ground is
// the graded terrain under a soil scan with grass scattered up to the ballast toe, under the sky's sun and environment
// with shadows, contact occlusion and a filmic tone map.
import { createStage } from 'margoengine';
import { PbrMaterial } from '@margoengine/core';
import { layered } from '@margoengine/materials/layered';
import { loadTexture } from '@margoengine/materials/texture';
import { GTAO } from '@margoengine/post/gtao';
import { SMAA } from '@margoengine/post/smaa';
import { PostStack } from '@margoengine/post/stack';
import { GrassScatter } from '@margoengine/scatter/grass';
import { Shadows } from '@margoengine/shadows';
import { heightfieldDrawnHeight, TerrainHeightmap } from '@margoengine/terrain';
import { Tonemap } from '@margoengine/tonemap';
import { placeTrackKit } from '@margoengine/vehicles/track-kit';
import { bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { parseGLTFAsync } from '@margoengine/gltf/pbr';
import { lodSwitch } from '@margoengine/gltf/scene';
import { Physics } from '@margoengine/physics';
import { railTrack } from '@margoengine/physics/rail';
// The scatter verifier every production frame needs: the grass must stand in the drawn ground (heightfieldTerrain).
import { bindScatterContacts } from '@margoengine/scatter/contact-check';
import { Sky } from '@margoengine/sky';
import { TerrainColors } from '@margoengine/terrain';
import { heightfieldTerrain } from '@margoengine/terrain/contact';
import {
  buildTrack,
  TRACK_ERAS,
  type TrackKitPart,
  trackCorridor,
  trackFindings,
  trackGround,
} from '@margoengine/vehicles/track';
import { installWear, polyHavenScans } from '@margoengine/vehicles/wear-install';

const query = new URLSearchParams(location.search);
const status = document.getElementById('status')!;
const seconds = Number(query.get('seconds') ?? 12);
const era = (query.get('era') ?? 'us-1880-standard-light') as Parameters<typeof buildTrack>[1]['era'];
const scans = new URL(query.get('scans') ?? '/asset-library/track/textures/', location.href);
const kitRoot = query.get('kit') === 'none' ? null : new URL(query.get('kit') ?? '/asset-library/track/kit/', location.href);

// The era's sleepers in the track kit: four states, six variants each, as the library installs them
// (track/kit/sleeper/<id>/part.json and <name>.glb).
async function sleeperKit(signal: AbortSignal): Promise<TrackKitPart[]> {
  if (!kitRoot) return [];
  const material = TRACK_ERAS[era].sleeper.material;
  const states = material === 'concrete' ? ['new', 'worn', 'chipped', 'cracked'] : ['new', 'worn', 'cracked', 'rotted'];
  const ids = states.flatMap((s) => [1, 2, 3, 4, 5, 6].map((v) => `track.sleeper.${material}-${s}-v0${v}.${era}`));
  return Promise.all(
    ids.map(async (id) => {
      const r = await fetch(new URL(`sleeper/${id}/part.json`, kitRoot), { signal });
      if (!r.ok) throw new Error(`track kit part ${id}: HTTP ${r.status}`);
      return (await r.json()) as TrackKitPart;
    }),
  );
}

// A 420 m reverse curve (radius about 280 m each way) climbing 1 in 90, with cant through each curve.
// Cant up to 0.04 rad (about 60 mm on standard gauge), the outer rail high.
const CANT = 0.04;
const stations: { centre: [number, number, number]; cant: number }[] = [];
for (let i = 0, x = 0, z = 0, heading = 0; i <= 84; i++) {
  const curve = Math.sin((Math.PI * i) / 42) / 280; // left then right
  stations.push({ centre: [x, 20 + (i * 5) / 90, z], cant: -CANT * 280 * curve });
  heading += 5 * curve;
  x += 5 * Math.sin(heading);
  z += 5 * Math.cos(heading);
}
const route = railTrack(stations);
// Rolling ground the line cuts through and crosses on fills.
const natural = (x: number, z: number) =>
  20 + 0.0045 * z + 2.2 * Math.sin(x / 41 + 0.7) * Math.cos(z / 57) + 0.9 * Math.sin((x + z) / 19) + 0.012 * Math.abs(x) ** 1.3;

async function start() {
  const stage = await createStage('#viewport', {
    controls: false,
    label: 'A generated railway on a curved, graded route',
    camera: { position: [8, 24, -10], target: [0, 20, 20], fov: 40, near: 0.05, far: 4000 },
  });
  const engine = stage.engine;
  const ground = trackGround(route, era, natural);
  const centre = route.at(route.length / 2).position;
  const grid = {
    size: [600, 600] as [number, number],
    origin: [centre[0] - 300, centre[2] - 300] as [number, number],
    resolution: 1024, // the heightfield limit: 0.59 m cells
  };
  // The drawn ground is the graded ground the track was built on; its contacts are derived and checked every frame.
  const { mesh: terrain } = heightfieldTerrain(engine, ground, grid);
  // The ground under the grass: a dry soil scan every 4 m, darkened toward the grass's own colour.
  const soil = (kind: string, colorSpace: 'srgb' | 'linear') =>
    loadTexture(new URL(`brown_mud_dry/brown_mud_dry_${kind}_1k.jpg`, scans), {
      colorSpace,
      wrapS: 'repeat',
      wrapT: 'repeat',
      signal: stage.signal,
    });
  const [soilMap, soilNormal] = await Promise.all([soil('diff', 'srgb'), soil('nor_gl', 'linear')]);
  const tiles: [number, number] = [grid.size[0] / 4, grid.size[1] / 4];
  terrain.setMaterial(
    new PbrMaterial({
      roughness: 0.95,
      features: [layered({ layers: [{ map: soilMap, normalMap: soilNormal, tiling: tiles, color: [0.55, 0.55, 0.42] }] })],
    }),
  );
  await Physics.load();
  const physics = new Physics(engine);
  Sky.attach(engine, { hours: 16, timeScale: 0, environment: true, fog: { density: 0.0004, start: 120 } });
  TerrainColors.attach(engine, terrain, { shore: [-10, -9] });
  const shadows = Shadows.attach(engine, { distance: 90, resolution: 2048, normalBias: 0.02 });

  // Grass to the ballast toe: the corridor the track stands on (its half width with 5 cm to spare) is kept clear.
  const corridor = trackCorridor(route, era, { margin: 0.05 });
  // The grass stands on the triangles drawn, not on `ground`: the heightmap samples texel centres, half a cell off the
  // mesh's vertices, so on the graded slopes `ground` itself would put roots off the drawn surface the check meets.
  const drawn = heightfieldDrawnHeight(ground, grid);
  const heights = TerrainHeightmap.attach(engine, drawn, { origin: grid.origin, size: grid.size, resolution: 1024 });
  const bounds: [number, number, number, number] = [
    grid.origin[0],
    grid.origin[1],
    grid.origin[0] + grid.size[0],
    grid.origin[1] + grid.size[1],
  ];
  const grass = GrassScatter.attach(engine, {
    area: [150, 150],
    follow: true,
    count: 90000,
    seed: 1880,
    heightmap: () => heights.texture,
    bounds,
    paths: [{ points: corridor.centreline, width: 2 * corridor.halfWidth }],
    lod: [12, 30, 75],
    lodFade: 4,
    edgeShrink: 1.5,
    sink: 0.04,
    scale: [0.4, 1.25],
    wind: [0.5, -0.3, 0.22, 7],
    maxSlope: 38,
    material: new PbrMaterial({ color: '#7d7a4a', roughness: 0.9, doubleSided: true }),
    blades: { rootShade: 0.6, translucency: 0.45, widen: 0.65 },
    variation: { hue: 0.07, value: 0.3 },
    grass: { height: 0.42, width: 0.016, radius: 0.12, blades: 7, lean: 0.35, segments: [5, 3, 1] },
  });
  bindScatterContacts(engine, grass);

  const track = buildTrack(route, {
    era,
    ground,
    seed: Number(query.get('seed') ?? 1),
    kit: await sleeperKit(stage.signal),
  });
  const findings = trackFindings(track, route);
  if (findings.length) throw new Error(findings.map((f) => f.message).join('; '));
  // The glb is in memory: its bytes go to the parser (the URL loader takes only HTTP(S)).
  const model = await parseGLTFAsync(engine, track.glb, { signal: stage.signal });
  await installWear(model, {
    scans: polyHavenScans((id) => new URL(`${id}/`, scans), { size: '1k' }),
    signal: stage.signal,
  });
  bindGLTFCollisionSurfaces(model, physics);
  const lods = lodSwitch(engine, [model], { distances: [60, 220] });
  // The library sleepers, each part loaded once and drawn once per placement; after lodSwitch, which shows every level.
  const parts: Record<string, Awaited<ReturnType<typeof parseGLTFAsync>>> = {};
  await Promise.all(
    [...new Set(track.kit.map((p) => p.part))].map(async (id) => {
      const r = await fetch(new URL(`sleeper/${id}/${id.split('.')[2]}.glb`, kitRoot!), { signal: stage.signal });
      if (!r.ok) throw new Error(`track kit part ${id}: HTTP ${r.status}`);
      parts[id] = await parseGLTFAsync(engine, new Uint8Array(await r.arrayBuffer()), { signal: stage.signal });
    }),
  );
  placeTrackKit(engine, model, track.kit, parts);
  const occlusion = new GTAO({ radius: 0.6, slices: 2, steps: 6 });
  for (const m of [model, ...Object.values(parts)]) {
    shadows.add(m);
    occlusion.add(m);
  }
  PostStack.attach(engine, [
    occlusion,
    new Tonemap({ curve: 'agx', exposure: 0.05, contrast: 1.06 }),
    new SMAA({ quality: 'high' }),
  ]);

  // Three moves, each driven by the route: rail level running ahead, three-quarter beside the line, then wide.
  const along = (s: number, side: number, up: number) => {
    const f = route.at(Math.min(route.length, Math.max(0, s)));
    return [0, 1, 2].map((k) => f.position[k] + f.right[k] * side + f.up[k] * up) as [number, number, number];
  };
  const apply = (_state: unknown, { time }: { time: number } = { time: 0 }) => {
    const third = seconds / 3;
    if (time < third) {
      const s = 60 + 3 * time;
      engine.camera.position = along(s, 0.25, 0.35);
      engine.camera.target = along(s + 25, 0, 0.1);
    } else if (time < 2 * third) {
      const s = 150 + 2 * (time - third);
      engine.camera.position = along(s - 6, 4.5, 2.2);
      engine.camera.target = along(s + 4, 0, 0);
    } else {
      const s = route.length / 2 + 6 * (time - 2 * third);
      engine.camera.position = along(s - 70, -55, 28);
      engine.camera.target = along(s, 0, 0);
    }
    lods.update(engine.camera.position);
  };
  apply(undefined, { time: 0 });
  let frames = 0;
  engine.onFrame(() => {
    if (!query.has('capture')) apply(undefined, { time: (performance.now() / 1000) % seconds });
    if (++frames === 5) {
      status.hidden = true;
      document.getElementById('viewport')!.dataset.ready = 'true';
    }
  });
  status.textContent = `${era}: ${track.sleepers.length} sleepers (${track.kit.length ? 'library' : 'generated'}), ${track.joints.length} joints`;
  Object.assign(window, { showcase: { engine, apply, track } });
}

start().catch((error) => {
  status.textContent = `The track did not build: ${error?.message ?? error}`;
  console.error(error);
});
