#!/usr/bin/env node
// A shot of any page that follows the shot contract (docs/shots.md: `showcase.engine`, `showcase.apply`, a ready
// selector), written as a shot file and rendered with tools/shot/cli.mjs: the master's settings (4K at 24 fps, 8
// sub-frames, supersampled twice) or, with `draft`, a preview's (1920 x 1080, one sub-frame, no supersampling), probes in
// the middle and at the end. A film names its page, query, length and warm-up; this writes the file and runs the tool.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The default page hooks of a film page (the shot contract) and the controls it hides. */
export const PAGE_HOOKS = Object.freeze({
  css: '#controls,#status{display:none!important}',
  engine: 'showcase.engine',
  apply: 'showcase.apply',
  overlay: 'showcase.overlay',
  ready: '#viewport[data-ready="true"]',
});

/**
 * A shot file (margo-cutscene with its margo-shot header) for `seconds` of the page at `path` with `query`.
 * @param {{ id: string, path: string, query?: object, seconds: number, draft?: boolean, warmup?: number, seed?: number, fps?: number, hooks?: object }} options
 */
export function pageShotFile({
  id,
  path,
  query = {},
  seconds,
  draft = false,
  warmup = 8,
  seed = 1,
  fps = 24,
  hooks = PAGE_HOOKS,
}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id ?? '')) throw new TypeError(`id must be a lower-case name, not ${id}`);
  if (!(seconds > 0)) throw new RangeError(`seconds must be above 0, not ${seconds}`);
  if (typeof path !== 'string' || !path) throw new TypeError('path must name the page, from the repository root');
  return {
    format: 'margo-cutscene',
    version: 1,
    duration: seconds,
    tracks: [],
    shot: {
      format: 'margo-shot',
      version: 1,
      id,
      kind: 'long',
      seed,
      size: draft ? [1920, 1080] : [3840, 2160],
      fps,
      seconds,
      msaa: 4,
      supersample: draft ? 1 : 2,
      tier: 'high',
      kit: null,
      subframes: draft ? 1 : 8,
      shutter: 180,
      grade: null,
      endCard: null,
      warmup,
      probes: { middle: Math.round(seconds / 2), end: Math.max(0, seconds - 1) },
      page: { path, query, ...hooks },
    },
  };
}

/** Writes `shot` to `<folder>/<id>.shot.json` and renders it with tools/shot/cli.mjs and `args`; resolves its exit code. */
export function renderPageShot(
  shot,
  { folder = 'test-results/page-shots', args = [], cwd = resolve(import.meta.dirname, '../..') } = {},
) {
  mkdirSync(join(cwd, folder), { recursive: true });
  const file = join(folder, `${shot.shot.id}.shot.json`);
  writeFileSync(join(cwd, file), JSON.stringify(shot, null, 2) + '\n');
  const run = spawnSync(process.execPath, ['tools/shot/cli.mjs', file, ...args], { stdio: 'inherit', cwd });
  return run.status ?? 1;
}
