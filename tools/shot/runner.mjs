#!/usr/bin/env node
// The render runner for the dev PC: started once in Scott's signed-in desktop session (tools/shot/runner-start.cmd,
// docs/shots.md, Render queue), so its browsers get the desktop's GPU session and its renders reach the NAS with his
// sign-in. It watches the job folder lanes submit to over SSH (`queue.mjs submit`), runs one job at a time (shot jobs
// through cli.mjs, film jobs through film.mjs, which write to MARGO_SHOT_OUT and MARGO_RENDERS), logs each job to
// logs/, files the outcome in done/ or failed/, and keeps runner.status (what it does now) in the folder.
//   node tools/shot/runner.mjs [--queue <dir>] [--follow-origin]   (default queue: the checkout's .lane/queue)
// It exits when the checkout moves to new code (runner-start.cmd starts it again) or when the window that started it
// is closed.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runQueue, runnerCodeStamp } from './queue.mjs';
import { assetLibraryRoot } from '../../vite.config.mjs';
import {
  activeBaselines,
  ensureSnapshot,
  machineTools,
  readBaseline,
  snapshotDrift,
  snapshotEnvironment,
} from './snapshot.mjs';

const { values } = parseArgs({ options: { queue: { type: 'string' }, 'follow-origin': { type: 'boolean' } } });
const repo = resolve(import.meta.dirname, '../..');
for (const name of ['MARGO_RENDERS', 'MARGO_SHOT_OUT'])
  if (!process.env[name])
    console.log(
      `${name} is not set: ${name === 'MARGO_RENDERS' ? 'film jobs stop' : 'shots go to test-results/shots'} (set it in %USERPROFILE%\\margo-runner-env.cmd)`,
    );
process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});
const queue = resolve(values.queue ?? join(repo, '.lane', 'queue'));
console.log(`${new Date().toISOString()} the render runner watches ${queue}`);
// CODE_CHANGED or PARENT_GONE end with 0 (runner-start.cmd starts a runner on the new code); another runner already
// serving the folder ends with 3, so the starter waits for Scott instead of starting this one again every 5 seconds.
// --follow-origin (runner-start.cmd): the code stamp also holds main's commit on origin, so when a job waits and main has
// moved, the runner leaves the job, exits, and runner-start.cmd brings its checkout to main, builds and starts it again.
// An idle runner never restarts (queue.mjs). A failed look at origin keeps the last commit seen: a network blip is not
// a move.
let lastOrigin = 'origin not reached';
const originMain = () => {
  const head = spawnSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
  if (head.status === 0 && head.stdout.trim()) lastOrigin = head.stdout.split(/\s/)[0];
  return lastOrigin;
};
const codeStamp = () => `${runnerCodeStamp({ repo })}${values['follow-origin'] ? ` ${originMain()}` : ''}`;
// Every job runs from a snapshot of the commit it names (snapshot.mjs), never this checkout: a frozen engine per
// baseline, made once, reused; the snapshots the queue's jobs name are kept. A snapshot whose environment has drifted
// from the one it was made in, or from its baseline's approved one, runs nothing.
const baselineFor = (sha) => {
  const dir = join(queue, 'baselines');
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const b = readBaseline(queue, name.slice(0, -5));
    if (b && (b.commit.startsWith(sha) || sha.startsWith(b.commit))) return b;
  }
  return null;
};
const snapshot = (sha) => {
  const baseline = baselineFor(sha),
    assets = baseline?.environment?.assets ?? {},
    // The files the page loads: the root its server serves (vite.config.mjs), for this snapshot and this environment.
    environment = (dir) =>
      snapshotEnvironment(dir, { tools: machineTools(), assets, assetRoot: assetLibraryRoot(process.env, dir) });
  const dir = ensureSnapshot(sha, { repo, protect: activeBaselines(queue), environment, log: console.log });
  const now = environment(dir),
    drift = snapshotDrift(dir, now, baseline?.environment ?? null);
  if (drift.length) throw new Error(`the environment differs from its baseline's: ${drift.join('; ')}`);
  return { dir, environment: now };
};
// The film cache (bakes the page reads at /film-cache/) stays in this checkout's folder unless set: the same for every snapshot.
const env = {
  ...process.env,
  MARGO_FILM_CACHE: process.env.MARGO_FILM_CACHE ?? join(repo, 'test-results', 'film-cache'),
};
if ((await runQueue({ queue, repo, watch: true, codeStamp, snapshot, env })) === undefined) {
  console.log(`another runner already serves ${queue}; this one stops`);
  process.exitCode = 3;
}
