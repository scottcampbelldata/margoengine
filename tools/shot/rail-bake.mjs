// A scheduled train's rail bake (@margoengine/physics/rail loadRailBake) cached on disk under one key: the track's
// content (RailTrack.key), the consist's spec (its margo-rail-spec file), the schedule (its JSON) and the engine commit
// the bake ran on (a render job's baseline). The bake runs once, as a render-runner script job (tools/shot/queue.mjs,
// `script` a film's bake script that calls bakeRailToCache); picture and sound read it with readRailBakeCache. A missing
// bake, a bake of another key or a run whose inputs changed fails with its key (AGENTS.md: every gate fails closed),
// never bakes on the spot and never reads a stale one. Engine-only, no GPU: runs in Node.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadRailBake } from '@margoengine/physics/rail';

/** The file a bake of `key` lives in under `dir`. */
export const railBakePath = (dir, key) => join(dir, `${key}.railbake`);

/**
 * The cache key: SHA-256 (first 32 hex digits) of the track's content key, the spec and schedule as JSON and the commit.
 * @throws TypeError for a part that is missing.
 */
export function railBakeKey({ track, spec, schedule, commit }) {
  if (typeof track?.key !== 'string') throw new TypeError('railBakeKey needs the RailTrack (its content key)');
  if (spec === undefined || schedule === undefined) throw new TypeError('railBakeKey needs the consist spec and the schedule');
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(commit)) throw new TypeError('railBakeKey needs the engine commit (hex)');
  return createHash('sha256').update(JSON.stringify([track.key, spec, schedule, commit])).digest('hex').slice(0, 32);
}

/**
 * The commit `repo` stands on (`git rev-parse HEAD`). @throws Error when git cannot say: a bake is never keyed by a
 * guess.
 */
export function engineCommit(repo = resolve(import.meta.dirname, '../..')) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', timeout: 10_000, windowsHide: true });
  const commit = head.status === 0 ? head.stdout.trim() : '';
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`No engine commit in ${repo}: git rev-parse HEAD ${head.error?.message ?? `exited ${head.status}`}`);
  return commit;
}

/**
 * Bakes `options` (loadRailBake's) into `dir` under `key` unless it is already there. Written under a hidden name and
 * renamed, so a reader never sees half a bake. Resolves `{ path, cached }`.
 */
export async function bakeRailToCache({ dir, key, options, signal }) {
  const path = railBakePath(dir, key);
  if (existsSync(path)) {
    await readRailBakeCache({ dir, key, options, signal }); // a file there must still be this bake
    return { path, cached: true };
  }
  const bytes = (await loadRailBake(options, signal)).encode();
  mkdirSync(dir, { recursive: true });
  const hidden = join(dir, `.${key}.railbake`);
  writeFileSync(hidden, bytes);
  renameSync(hidden, path);
  return { path, cached: false };
}

/**
 * The cached bake of `key` for `options`. @throws Error (`code` 'rail-bake-missing', `key`) when none is cached; the
 * physics `state` error when a run in the file is stale for `options`.
 */
export async function readRailBakeCache({ dir, key, options, signal }) {
  const path = railBakePath(dir, key);
  if (!existsSync(path))
    throw Object.assign(new Error(`No rail bake ${key} in ${dir}: run the film's rail bake job (tools/shot/queue.mjs submit) first`), {
      code: 'rail-bake-missing',
      key,
    });
  return loadRailBake({ ...options, baked: new Uint8Array(readFileSync(path)) }, signal);
}
