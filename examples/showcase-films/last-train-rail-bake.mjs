// Bakes Last Train's scheduled train (@margoengine/physics/rail loadRailBake) into the film cache's rail folder
// (tools/shot/rail-bake.mjs, keyed by track content, spec, schedule and engine commit), where picture and sound read it.
// Only the film's own data is here: the library files it reads and its timetable. Each car is its library spec
// (rail-spec.json, readRailSpec) placed by consist.json (last-train-line.js vehicles). Runs as a render-runner script
// job on the dev PC (tools/shot/queue.mjs); Node only, no GPU.
// Usage: node examples/showcase-films/last-train-rail-bake.mjs [--cache=<film cache folder>]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRailSpec } from '@margoengine/physics/rail';
import { bakeRailToCache, engineCommit, railBakeKey } from '../../tools/shot/rail-bake.mjs';
import { assetLibraryRoot, filmCacheRoot } from '../../vite.config.mjs';

/** The film cache: `--cache=<dir>` (a render job's folder under C:/MargoRenders/<Film>), else MARGO_FILM_CACHE's. */
const cacheRoot = () => process.argv.find((a) => a.startsWith('--cache='))?.slice(8) || filmCacheRoot();
import { line, SCHEDULE, timetable, vehicles } from './last-train-line.js';

/** The library folders the bake reads: the train (consist and spec) and the valley (the track). */
export const RAIL_BAKE_FILES = {
  consist: 'alpine-railway/train/train-film/consist.json',
  spec: 'alpine-railway/train/train-film/rail-spec.json',
  track: 'alpine-railway/valley/valley-film/track-centreline.json',
};
/** Frames a second the bake keeps: the film's 24. */
export const RAIL_BAKE_RATE = { num: 24, den: 1 };

/**
 * The bake's loadRailBake options and cache key from the library at `library` and the engine `commit`. The bake
 * covers the timetable to the end of its last shown run.
 */
export function lastTrainRailBake({ library = assetLibraryRoot(), commit = engineCommit() } = {}) {
  const json = (path) => JSON.parse(readFileSync(join(library, path), 'utf8'));
  const specFile = json(RAIL_BAKE_FILES.spec),
    consist = json(RAIL_BAKE_FILES.consist),
    track = line(json(RAIL_BAKE_FILES.track));
  const spec = readRailSpec(specFile),
    times = timetable(track),
    lead = times.table.distance(times.table.start);
  const train = vehicles(consist);
  const cars = consist.vehicles.map((v, i) => ({ ...spec.car(v.node), track, distance: lead + train[i].rail.origin }));
  // consist.json's coupling, a screw coupling and buffers: the European buffers-and-chain type, coupled at rest.
  if (!/screw coupling/.test(consist.coupling?.type ?? '')) throw new Error(`No coupler type for consist coupling ${JSON.stringify(consist.coupling)}`);
  const couplers = cars.slice(1).map((c, i) => ({ front: i, rear: i + 1, restDistance: cars[i].distance - c.distance, type: 'buffers-and-chain' }));
  const last = SCHEDULE.runs.at(-1),
    end = last.start + (last.film?.seconds ?? 0);
  const options = { cars, couplers, timetable: times.table, end, rate: RAIL_BAKE_RATE };
  return { options, track, key: railBakeKey({ track, spec: { spec: specFile, consist }, schedule: SCHEDULE, commit }) };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}`) {
  const { options, key } = lastTrainRailBake();
  const dir = join(cacheRoot(), 'rail'),
    started = Date.now();
  const { path, cached } = await bakeRailToCache({ dir, key, options });
  console.log(`rail bake ${key} ${cached ? 'already cached' : 'baked'} in ${Math.round((Date.now() - started) / 1000)} s: ${path}`);
}
