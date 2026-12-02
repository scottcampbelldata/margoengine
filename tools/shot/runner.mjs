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
import { parseArgs } from 'node:util';
import { runQueue, runnerCodeStamp } from './queue.mjs';

const { values } = parseArgs({ options: { queue: { type: 'string' }, 'follow-origin': { type: 'boolean' } } });
const repo = resolve(import.meta.dirname, '../..');
for (const name of ['MARGO_RENDERS', 'MARGO_SHOT_OUT'])
  if (!process.env[name]) console.log(`${name} is not set: ${name === 'MARGO_RENDERS' ? 'film jobs stop' : 'shots go to test-results/shots'} (set it in %USERPROFILE%\\margo-runner-env.cmd)`);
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
  const head = spawnSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { cwd: repo, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (head.status === 0 && head.stdout.trim()) lastOrigin = head.stdout.split(/\s/)[0];
  return lastOrigin;
};
const codeStamp = () => `${runnerCodeStamp({ repo })}${values['follow-origin'] ? ` ${originMain()}` : ''}`;
if ((await runQueue({ queue, repo, watch: true, codeStamp })) === undefined) {
  console.log(`another runner already serves ${queue}; this one stops`);
  process.exitCode = 3;
}
