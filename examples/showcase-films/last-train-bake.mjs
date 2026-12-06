// Bakes Last Train's lightmaps (tools/shot/bake.mjs: the page's showcase.bake, @margoengine/lightmap) into the film's
// cache, bakes/film/ (MARGO_FILM_CACHE, served at /film-cache/), where the player loads them instead of baking. Only the
// film's own choice is here: its page and where its bakes live.
// Usage: node examples/showcase-films/last-train-bake.mjs [--passes=1024] [--only=<node name regexp>]
import { join } from 'node:path';
import { bakePage } from '../../tools/shot/bake.mjs';
import { filmCacheRoot } from '../../vite.config.mjs';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const out = join(filmCacheRoot(), 'bakes', 'film'),
  started = Date.now();
const manifest = await bakePage('examples/showcase-films/last-train.html', {
  out,
  passes: arg('passes'),
  only: arg('only'),
});
console.log(`${manifest.entries.length} bakes in ${Math.round((Date.now() - started) / 1000)} s to ${out}`);
