// Bakes Last Train's scheduled train (@margoengine/physics/rail loadRailBake) into the film cache's rail folder
// (tools/shot/rail-bake.mjs, keyed by track content, spec, schedule and engine commit), where picture and sound read it.
// Only the film's own data is here: the library files it reads and its timetable. Each car is its library spec
// (rail-spec.json, readRailSpec) placed by consist.json (last-train-line.js vehicles). Runs as a render-runner script
// job on the dev PC (tools/shot/queue.mjs); Node only, no GPU.
// Usage: node examples/showcase-films/last-train-rail-bake.mjs [--cache=<film cache folder>]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bakeRailToCache, engineCommit } from '../../tools/shot/rail-bake.mjs';
import { assetLibraryRoot, filmCacheRoot } from '../../vite.config.mjs';

/** The film cache: `--cache=<dir>` (a render job's folder under C:/MargoRenders/<Film>), else MARGO_FILM_CACHE's. */
const cacheRoot = () => process.argv.find((a) => a.startsWith('--cache='))?.slice(8) || filmCacheRoot();
import { line, railBake } from './last-train-line.js';
export { RAIL_BAKE_RATE } from './last-train-line.js';

/** The library folders the bake reads: the train (consist and spec) and the valley (the track). */
export const RAIL_BAKE_FILES = {
  consist: 'alpine-railway/train/train-film/consist.json',
  spec: 'alpine-railway/train/train-film/rail-spec.json',
  track: 'alpine-railway/valley/valley-film/track-centreline.json',
};
/**
 * The bake's loadRailBake options and cache key from the library at `library` and the engine `commit`
 * (last-train-line.js railBake, the same the page reads it with). Resolves `{ options, track, key }`.
 */
export async function lastTrainRailBake({ library = assetLibraryRoot(), commit = engineCommit() } = {}) {
  const json = (path) => JSON.parse(readFileSync(join(library, path), 'utf8'));
  const track = line(json(RAIL_BAKE_FILES.track));
  return {
    ...(await railBake({
      specFile: json(RAIL_BAKE_FILES.spec),
      consist: json(RAIL_BAKE_FILES.consist),
      track,
      commit,
    })),
    track,
  };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}`) {
  const { options, key } = await lastTrainRailBake();
  const dir = join(cacheRoot(), 'rail'),
    started = Date.now();
  const { path, cached } = await bakeRailToCache({ dir, key, options });
  console.log(
    `rail bake ${key} ${cached ? 'already cached' : 'baked'} in ${Math.round((Date.now() - started) / 1000)} s: ${path}`,
  );
}
