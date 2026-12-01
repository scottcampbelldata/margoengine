#!/usr/bin/env node
// The render runner for the dev PC: started once in Scott's signed-in desktop session (tools/shot/runner-start.cmd,
// docs/shots.md, Render queue), so its browsers get the desktop's GPU session and its renders reach the NAS with his
// sign-in. It watches the job folder lanes submit to over SSH (`queue.mjs submit`), runs one job at a time (shot jobs
// through cli.mjs, film jobs through film.mjs, which write to MARGO_SHOT_OUT and MARGO_RENDERS), logs each job to
// logs/, files the outcome in done/ or failed/, and keeps runner.status (what it does now) in the folder.
//   node tools/shot/runner.mjs [--queue <dir>]   (default: the checkout's .lane/queue)
// It exits when the checkout moves to new code (runner-start.cmd starts it again) or when the window that started it
// is closed.
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runQueue } from './queue.mjs';

const { values } = parseArgs({ options: { queue: { type: 'string' } } });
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
if ((await runQueue({ queue, repo, watch: true })) === undefined) {
  console.log(`another runner already serves ${queue}; this one stops`);
  process.exitCode = 3;
}
