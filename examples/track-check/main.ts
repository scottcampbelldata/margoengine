// Track check: the whole-scene check of @margoengine/vehicles/track. One curved, climbing, canted route (the RailTrack
// the rail physics would run) is graded into rolling ground with trackGround, the track is built on it with buildTrack,
// loaded through gltf/pbr, weathered with its scanned materials (installWear, scans from the asset library's
// track/textures folder, ?scans=), switched by lodSwitch and bound as collision. The camera follows the route itself:
// rail level, three-quarter and wide (?capture=1, examples/track-check/shot.json).
import { createStage } from 'margoengine';
import { PbrMaterial } from '@margoengine/core';
import { bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { lodSwitch } from '@margoengine/gltf/scene';
import { Physics } from '@margoengine/physics';
import { railTrack } from '@margoengine/physics/rail';
// Installs the scatter verifier every production frame needs (this page draws no scatter, so it checks none).
import '@margoengine/scatter/contact-check';
import { Sky } from '@margoengine/sky';
import { TerrainColors } from '@margoengine/terrain';
import { heightfieldTerrain } from '@margoengine/terrain/contact';
import { buildTrack, trackFindings, trackGround } from '@margoengine/vehicles/track';
import { installWear, polyHavenScans } from '@margoengine/vehicles/wear-install';

const query = new URLSearchParams(location.search);
const status = document.getElementById('status')!;
const seconds = Number(query.get('seconds') ?? 12);
const era = (query.get('era') ?? 'us-1880-standard-light') as Parameters<typeof buildTrack>[1]['era'];
const scans = new URL(query.get('scans') ?? '/asset-library/track/textures/', location.href);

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
  terrain.setMaterial(new PbrMaterial({ color: '#5d6a43', roughness: 0.95 }));
  await Physics.load();
  const physics = new Physics(engine);
  Sky.attach(engine, { hours: 16, timeScale: 0, environment: true });
  TerrainColors.attach(engine, terrain, { shore: [-10, -9] });

  const track = buildTrack(route, { era, ground, seed: Number(query.get('seed') ?? 1) });
  const findings = trackFindings(track, route);
  if (findings.length) throw new Error(findings.map((f) => f.message).join('; '));
  const url = URL.createObjectURL(new Blob([track.glb.slice()], { type: 'model/gltf-binary' }));
  const model = await loadGLTF(engine, url, { signal: stage.signal });
  URL.revokeObjectURL(url);
  await installWear(model, {
    scans: polyHavenScans((id) => new URL(`${id}/`, scans), { size: '1k' }),
    signal: stage.signal,
  });
  bindGLTFCollisionSurfaces(model, physics);
  const lods = lodSwitch(engine, [model], { distances: [60, 220] });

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
  status.textContent = `${era}: ${track.sleepers.length} sleepers, ${track.joints.length} joints`;
  Object.assign(window, { showcase: { engine, apply, track } });
}

start().catch((error) => {
  status.textContent = `The track did not build: ${error?.message ?? error}`;
  console.error(error);
});
