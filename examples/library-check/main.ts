// Library check: one library asset folder (?asset=<folder URL>, an asset.json beside its parts, as the Blender add-on's
// library export or tools/asset-import.mjs writes it) loaded through @margoengine/scenes/library loadLibraryAsset, so
// the library asset rule holds at load, and stood on its origin on a gentle terrain under a sky, its level-of-detail
// groups switched by lodSwitch. The camera circles it once over the shot (?capture=1, examples/library-check/shot.json):
// a whole-scene check that what the library takes in draws in an engine scene.
import { createStage } from 'margoengine';
import { PbrMaterial } from '@margoengine/core';
import { toGeometry } from '@margoengine/geometry/utils';
import { bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { getSceneBounds, lodSwitch } from '@margoengine/gltf/scene';
import { loadLibraryAsset } from '@margoengine/scenes/library';
import { Physics } from '@margoengine/physics';
// Installs the scatter verifier every production frame needs (this page draws no scatter, so it checks none).
import '@margoengine/scatter/contact-check';
import { Sky } from '@margoengine/sky';
import { TerrainColors, heightfieldDrawnHeight, heightfieldGeometry } from '@margoengine/terrain';
import { bindTerrainContacts } from '@margoengine/terrain/contact';

const query = new URLSearchParams(location.search);
const status = document.getElementById('status')!;
const folder = query.get('asset');
const seconds = Number(query.get('seconds') ?? 8);

// Flat within 6 m of the origin, where the asset stands, then low swells out to the horizon.
const height = (x: number, z: number) => {
  const r = Math.max(0, Math.hypot(x, z) - 6);
  return (0.6 * Math.sin(x / 23) * Math.cos(z / 31) + 0.002 * r * r) * Math.min(1, r / 20);
};

async function start() {
  if (!folder) throw new RangeError('Name the asset folder to check: ?asset=/film-cache/library-check/<id>/');
  const stage = await createStage('#viewport', {
    controls: false,
    label: 'A library asset on terrain under a sky',
    camera: { position: [6, 2, 6], target: [0, 1, 0], fov: 40, near: 0.05, far: 4000 },
  });
  const engine = stage.engine;
  const grid = { size: [800, 800] as [number, number], origin: [-400, -400] as [number, number], resolution: 256 };
  // The drawn ground is the contact terrain: the asset's `supported` intent on the terrain is derived and checked
  // against it every frame, as in a film (packages/terrain README, bindTerrainContacts).
  bindTerrainContacts(engine, { drawnHeightAt: heightfieldDrawnHeight(height, grid) }, { holes: false });
  await Physics.load();
  const physics = new Physics(engine);
  Sky.attach(engine, { hours: 15.5, timeScale: 0, environment: true });
  const ground = engine
    .createMesh()
    .setGeometry(toGeometry(heightfieldGeometry(height, grid)))
    .setMaterial(new PbrMaterial({ color: '#56683f', roughness: 0.95 }));
  ground.name = 'terrain';
  TerrainColors.attach(engine, ground, { shore: [-10, -9] });

  const asset = await loadLibraryAsset(folder, (url, options) => loadGLTF(engine, url, options), {
    signal: stage.signal,
  });
  for (const model of asset.models) bindGLTFCollisionSurfaces(model, physics);
  // The asset stands on its own origin (the library's rule), so its box gives the camera its height and reach.
  const [x0, , z0, x1, top, z1] = getSceneBounds(
    engine,
    asset.models.map((m) => m.root),
  );
  const size = Math.max(top, Math.hypot(Math.max(-x0, x1), Math.max(-z0, z1)), 0.5);
  const lods = lodSwitch(engine, [...asset.models], { distances: [4 * size, 12 * size, 40 * size] });

  // One turn round the asset over the shot, from a little above its middle.
  const apply = (_state: unknown, { time }: { time: number } = { time: 0 }) => {
    const angle = (2 * Math.PI * time) / seconds + 0.6;
    const distance = 3.2 * size;
    engine.camera.position = [distance * Math.cos(angle), 0.55 * top + 0.6 * size, distance * Math.sin(angle)];
    engine.camera.target = [0, 0.45 * top, 0];
    lods.update(engine.camera.position);
  };
  apply(undefined, { time: 0 });
  let frames = 0;
  engine.onFrame((_, delta) => {
    if (!query.has('capture')) apply(undefined, { time: (performance.now() / 1000) % seconds });
    if (++frames === 5) {
      status.hidden = true;
      document.getElementById('viewport')!.dataset.ready = 'true';
    }
  });
  status.textContent = `${asset.id}: ${asset.models.length} part(s)`;
  Object.assign(window, { showcase: { engine, apply, asset } });
}

start().catch((error) => {
  status.textContent = `The asset did not load: ${error?.message ?? error}`;
  console.error(error);
});
