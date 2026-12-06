#!/usr/bin/env node
// Runs a Python script of this repository in headless Blender (MARGO_BLENDER, as the render runner records it), for
// render-runner script jobs on the dev PC (Blender never runs on the laptop):
//
//   node tools/blender-run.mjs <script.py> [<argument>...] [--minutes <n>]
//
// Blender starts with --background --factory-startup --python-exit-code 1, the script's arguments after `--`, and
// MARGO_REPO (this checkout) and MARGO_NODE (this node) in its environment, so a script can call the engine's gates.
// Fails closed, each with its own exit code: 2 bad arguments, 3 no Blender (MARGO_BLENDER unset or missing), 4 the
// script failed (non-zero exit or a signal), 5 the time limit passed (Blender and its children are ended).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killChildTreeSync } from '../scripts/support/shutdown.mjs';

export const EXIT = Object.freeze({ usage: 2, noBlender: 3, failed: 4, timeout: 5 });
const repo = resolve(import.meta.dirname, '..');

/**
 * Runs `script` (a .py path inside the repository) in headless Blender with `args`. Resolves when it exits 0; rejects
 * with an Error whose `.code` is one of EXIT. Output streams to `write` (so the runner's quiet-log watchdog sees
 * progress).
 */
export function runBlender(script, args = [], { minutes = 120, env = process.env, write = (t) => process.stdout.write(t) } = {}) {
  const fail = (code, message) => Promise.reject(Object.assign(new Error(message), { code }));
  const file = resolve(repo, script), rel = relative(repo, file);
  if (!/\.py$/.test(file) || rel.startsWith('..') || isAbsolute(rel) || !existsSync(file))
    return fail(EXIT.usage, `${script} is not a .py file of this repository`);
  const blender = env.MARGO_BLENDER;
  if (!blender || !existsSync(blender)) return fail(EXIT.noBlender, `no Blender: MARGO_BLENDER is ${blender ? `${blender}, which does not exist` : 'unset'}`);
  return new Promise((done, reject) => {
    const child = spawn(blender, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', file, '--', ...args], {
      cwd: repo,
      env: { ...env, MARGO_REPO: repo, MARGO_NODE: process.execPath },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => write(String(d)));
    child.stderr.on('data', (d) => write(String(d)));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killChildTreeSync(child);
    }, minutes * 60_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(`Blender did not start: ${error.message}`), { code: EXIT.noBlender }));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) reject(Object.assign(new Error(`${rel} did not finish within ${minutes} min`), { code: EXIT.timeout }));
      else if (code === 0) done();
      else reject(Object.assign(new Error(`${rel} ended ${signal ? `by ${signal}` : `with exit code ${code}`}`), { code: EXIT.failed }));
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2), at = argv.indexOf('--minutes');
  const minutes = at < 0 ? 120 : Number(argv[at + 1]);
  const rest = at < 0 ? argv : [...argv.slice(0, at), ...argv.slice(at + 2)];
  if (!rest.length || !(minutes > 0)) {
    console.error('usage: node tools/blender-run.mjs <script.py> [<argument>...] [--minutes <n>]');
    process.exitCode = EXIT.usage;
  } else
    await runBlender(rest[0], rest.slice(1), { minutes }).then(
      () => console.log(`\nblender-run: ${rest[0]} passed`),
      (error) => {
        console.error(`\nblender-run: ${error.message}`);
        process.exitCode = error.code ?? EXIT.failed;
      },
    );
}
