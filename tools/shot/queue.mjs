#!/usr/bin/env node
// The shot queue: render jobs dropped in a folder, run one at a time by a runner that lives in the render machine's
// signed-in desktop session (on the dev PC a scheduled task, "Margo Shot Runner"; docs/shots.md, Render queue). A
// browser started over SSH on Windows runs in a session with no desktop, where Edge now and then gets no WebGPU adapter;
// the runner's browsers start in the desktop session instead.
//
//   node tools/shot/queue.mjs submit <shot.json> [--seconds s] [--day YYYY-MM-DD] [--once | --production] [--encode] [--host dev] [--remote <dir>]
//   (--remote defaults to MARGO_SHOT_REMOTE_QUEUE, the render checkout's .lane/queue on that machine)
//   node tools/shot/queue.mjs run [--queue <dir>] [--watch]
//
// A job is <queue>/<name>.json. The runner claims it by moving it to running/, runs the shot tool under a hang limit, writes the log to logs/<name>.log and the outcome to
// done/<name>.json or failed/<name>.json.
//
// The runner never runs a job on stale code. It takes a stamp of its own code when it starts (the files of this folder
// and the checkout's commit) and compares it again before it claims each job (never while idle, so a busy main does not
// keep restarting it); once the checkout has moved it claims nothing more and exits, and its starter brings it to the new
// code (docs/shots.md,
// Render queue). Each job's shot tool already starts as a new process from the checkout.
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { SHOT_KINDS, parseShot } from './shot-file.mjs';
import { checkShotPage } from './film-contact-source.mjs';
import { isCommit, readBaseline } from './snapshot.mjs';
import { killChildTreeSync } from '../../scripts/support/shutdown.mjs';

/** The format name of a job file. */
export const JOB_FORMAT = 'margo-shot-job';
/** The environment variable naming the queue folder on the render machine for `submit`, when `--remote` does not:
 * the render checkout's `.lane/queue`, the runner's default queue there. A machine's folders stay out of the
 * repository. */
export const REMOTE_QUEUE_VARIABLE = 'MARGO_SHOT_REMOTE_QUEUE';
/** The longest a job may run before it counts as hung and is ended with its child processes, in minutes. A shot renders
 * from its first frame to its last in one run; nothing else stops it. */
export const HANG_MINUTES = 720;
/** A job whose log gains nothing for this long is hung: it is ended and fails (a render prints every frame, a bake
 * every pass). A frozen page once held the whole queue for its 12-hour hard limit (2026-12-02). */
export const QUIET_MINUTES = 30;
/** The longest `seconds` a job may ask for: the longest shot of any kind (a long video's, SHOT_KINDS). */
export const MAX_JOB_SECONDS = Math.max(...Object.values(SHOT_KINDS).map((kind) => kind.maxSeconds));
/** How often the runner looks at the queue in --watch, ms. */
export const POLL_MS = 30_000;
/** What `runQueue` resolves when it stopped because its code changed under it, so a fresh runner takes over. */
export const CODE_CHANGED = 'code changed';
/** What `runQueue` resolves when the process that started it is gone (the scheduled task was ended). */
export const PARENT_GONE = 'parent gone';

/** Windows process exit statuses a job can end with that no line of its own explains (NTSTATUS values). */
const EXIT_STATUS = {
  0xc000013a: 'ended by a Ctrl+C or Ctrl+Break, or by its console closing (STATUS_CONTROL_C_EXIT)',
  0xc0000005: 'crashed: an access violation (STATUS_ACCESS_VIOLATION)',
  0xc0000409: 'crashed: a fail-fast or stack buffer overrun (STATUS_STACK_BUFFER_OVERRUN)',
  0xc00000fd: 'crashed: a stack overflow (STATUS_STACK_OVERFLOW)',
  0xc0000017: 'crashed: out of memory (STATUS_NO_MEMORY)',
  0xc0000142: 'could not start: a DLL failed to initialise (STATUS_DLL_INIT_FAILED)',
};

/**
 * A process exit code in words, for a log line: the code, its hex form when it is a Windows status, and what it means
 * when known. A job that dies without printing why still says how it ended.
 */
export function describeExit(code) {
  if (code === null || code === undefined) return 'no exit code';
  const status = code >>> 0,
    hex = status > 0xffff ? ` (0x${status.toString(16).toUpperCase()})` : '',
    meaning = EXIT_STATUS[status] ?? (status > 0xffff ? 'an unknown Windows status' : 'its own code');
  return `code ${code}${hex}: ${meaning}`;
}
/** How often the runner checks that the process that started it still runs, ms. */
export const PARENT_CHECK_MS = 5_000;

/**
 * Whether the process that started this one still runs. On Windows, ending a scheduled task ends only the process the
 * task started (the PowerShell wrapper of runner-task.ps1), not the node runner under it, and nothing tells the
 * runner, so it watches its parent instead. Windows can give a gone process's id to a new one: the check runs every
 * PARENT_CHECK_MS, so that would have to happen within seconds.
 */
export function parentRuns(parent = process.ppid) {
  try {
    process.kill(parent, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM'; // Alive, owned by someone else.
  }
}

/**
 * A check that the process with id `parent` (the runner's parent when it started) still runs and is still its parent.
 * On macOS and Linux an orphan is re-parented to launchd or init, which always run (and answer the probe with EPERM),
 * so the parent id is read again: once it is no longer `parent`, the parent is gone. Windows does not re-parent, so
 * there the probe of `parent` decides.
 */
export const parentWatch =
  (parent = process.ppid, current = () => process.ppid) =>
  () =>
    current() === parent && parentRuns(parent);

/**
 * A stamp of the runner's code: a SHA-256 over the name and bytes of every .mjs and .js file in `dir` (the shot tool's
 * folder, where this module and the shot-file module it loads live) and the commit `git rev-parse HEAD` gives in
 * `repo` (the packages it imports come from that checkout). An unreadable folder, or no git, hashes in as such, so a
 * checkout caught half moved never matches the stamp of the code that was loaded.
 */
export function runnerCodeStamp({ dir = import.meta.dirname, repo = resolve(import.meta.dirname, '../..') } = {}) {
  const hash = createHash('sha256');
  try {
    for (const name of readdirSync(dir)
      .filter((file) => /\.(mjs|js)$/.test(file))
      .sort())
      hash
        .update(`${name}\0`)
        .update(readFileSync(join(dir, name)))
        .update('\0');
  } catch (error) {
    hash.update(`unreadable ${error.code ?? error.message}\0`);
  }
  const head = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  hash.update(head.status === 0 ? `commit ${head.stdout.trim()}` : 'no commit');
  return hash.digest('hex');
}

/**
 * Checks a job file. Returns the problems, empty when it runs. A job names a shot file in the repository, the shot
 * tool options to pass (`seconds`, `day`, `once` or `production`, `encode`) A job runs to its end in one go.
 */
export function validateJob(job) {
  const issues = [];
  if (typeof job !== 'object' || job === null || Array.isArray(job)) return ['a job is {format, version, shot, ...}'];
  // The commit the job renders on (snapshot.mjs): a runner with snapshots runs it from a worktree of exactly that commit.
  if ('baseline' in job && !isCommit(job.baseline)) issues.push('baseline must be a commit (7 to 40 hex digits)');
  // The jobs it needs done first (their file names); one that failed or did not run blocks it (NOT RUN, never run).
  if (
    'after' in job &&
    !(Array.isArray(job.after) && job.after.every((n) => typeof n === 'string' && /^[\w.-]+$/.test(n)))
  )
    issues.push('after must list the names of the jobs this one needs done first');
  // How often a dead runner or machine interrupted it (recoverInterrupted); the runner keeps the count.
  if ('interrupted' in job && !(Number.isInteger(job.interrupted) && job.interrupted >= 0))
    issues.push('interrupted must be a count');
  // The file it makes: when that is there and current under the job's baseline (verified reuse), the job is done.
  if ('output' in job && !(typeof job.output === 'string' && job.output.length > 0))
    issues.push('output must name the file the job makes');
  if (job.format !== JOB_FORMAT) issues.push(`format must be '${JOB_FORMAT}'`);
  if (job.version !== 1) issues.push('version must be 1');
  if ('script' in job) {
    // A script job: a production tool of the repository (tools/shot/bake.mjs, review.mjs, ...) or a film's own script
    // under examples/, with its arguments: the steps of a film that are not one shot (a bake, an edit, review copies).
    if (
      typeof job.script !== 'string' ||
      !/^(tools|examples)\/[\w./-]+\.mjs$/.test(job.script) ||
      job.script.includes('..')
    )
      issues.push('script must be the path of a .mjs file under tools/ or examples/ in the repository');
    if ('args' in job && !(Array.isArray(job.args) && job.args.every((a) => typeof a === 'string' && a.length < 4096)))
      issues.push('args must be a list of strings');
    for (const key of Object.keys(job))
      if (
        !['after', 'interrupted', 'output', 'format', 'version', 'script', 'args', 'baseline', 'submitted'].includes(
          key,
        )
      )
        issues.push(`${key} is not a script job field`);
    return issues;
  }
  if ('film' in job) {
    // A film job: tools/shot/film.mjs on a film file (docs/shots.md, Films: the shot cache).
    if (typeof job.film !== 'string' || !/^[\w][\w./ -]*\.json$/.test(job.film) || job.film.includes('..'))
      issues.push('film must be the path of a film file in the repository');
    if ('shot' in job) issues.push('a job names a shot or a film, not both');
    if (!FILM_COMMANDS.includes(job.command)) issues.push(`command must be one of ${FILM_COMMANDS.join(', ')}`);
    if (
      'shots' in job &&
      !(Array.isArray(job.shots) && job.shots.length && job.shots.every((n) => /^[a-z0-9][a-z0-9-]*$/.test(n)))
    )
      issues.push("shots must list the film's shot names");
    if ('block' in job && (!Number.isSafeInteger(job.block) || job.block < 1))
      issues.push('block must be a positive review block number');
    if ('audio' in job && (job.command !== 'assemble' || typeof job.audio !== 'string' || !/\.wav$/i.test(job.audio)))
      issues.push('audio must be a WAV path on an assemble job');
    if ('draft' in job && typeof job.draft !== 'boolean') issues.push('draft must be true or false');
    const known = new Set([
      'after',
      'interrupted',
      'output',
      'format',
      'version',
      'film',
      'command',
      'shots',
      'block',
      'audio',
      'draft',
      'baseline',
      'submitted',
    ]);
    for (const key of Object.keys(job)) if (!known.has(key)) issues.push(`${key} is not a film job field`);
    return issues;
  }
  if (typeof job.shot !== 'string' || !/^[\w][\w./-]*\.json$/.test(job.shot) || job.shot.includes('..'))
    issues.push(
      'shot must be the path of a shot file in the repository, for example tools/shot/shots/orrery-dolly.json',
    );
  if ('seconds' in job && !(typeof job.seconds === 'number' && job.seconds > 0 && job.seconds < MAX_JOB_SECONDS))
    issues.push(`seconds must be above 0 and under ${MAX_JOB_SECONDS}`);
  if ('day' in job && !(typeof job.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(job.day)))
    issues.push('day must be YYYY-MM-DD');
  if ('once' in job && typeof job.once !== 'boolean') issues.push('once must be true or false');
  if ('production' in job && typeof job.production !== 'boolean') issues.push('production must be true or false');
  if (job.once === true && job.production === true)
    issues.push('once and production: pick one (production renders once and checks its probes)');
  if ('encode' in job && typeof job.encode !== 'boolean') issues.push('encode must be true or false');
  const known = new Set([
    'after',
    'interrupted',
    'output',
    'format',
    'version',
    'shot',
    'seconds',
    'day',
    'once',
    'production',
    'encode',
    'baseline',
    'submitted',
  ]);
  for (const key of Object.keys(job)) if (!known.has(key)) issues.push(`${key} is not a job field`);
  return issues;
}

/** What a film job runs: film.mjs's commands. */
export const FILM_COMMANDS = Object.freeze(['plan', 'render', 'assemble']);

/** The shot tool's (or, for a film job, film.mjs's) arguments for a valid job. */
export function jobArguments(job) {
  if (job.script) return [job.script, ...(job.args ?? [])];
  if (job.film)
    return [
      'tools/shot/film.mjs',
      job.command,
      job.film,
      ...(job.shots ? ['--shots', job.shots.join(',')] : []),
      ...(job.block !== undefined ? ['--block', String(job.block)] : []),
      ...(job.audio ? ['--audio', job.audio] : []),
      ...(job.draft ? ['--draft'] : []),
    ];
  return [
    'tools/shot/cli.mjs',
    job.shot,
    ...(job.seconds !== undefined ? ['--seconds', String(job.seconds)] : []),
    ...(job.day ? ['--day', job.day] : []),
    ...(job.once ? ['--once'] : []),
    ...(job.production ? ['--production'] : []),
    ...(job.encode ? ['--encode'] : []),
  ];
}

/** How long a job's log may stay unchanged before the job counts as hung, ms. */
export const jobQuietMs = () => QUIET_MINUTES * 60_000;
/** The hard limit of a job's process, ms: the hang limit. */
export const jobLimitMs = () => HANG_MINUTES * 60_000;

/** Job files waiting in a queue folder, oldest name first. */
export const queuedJobs = (queue) =>
  existsSync(queue)
    ? readdirSync(queue)
        .filter((name) => name.endsWith('.json'))
        .sort()
    : [];

/** Ends a process and everything it started (the browser, the dev server). */
function killTree(child) {
  if (process.platform === 'win32') killChildTreeSync(child);
  else
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
}

/**
 * Runs one job file of the queue to its end. Resolves its outcome record, also written to done/ or failed/ (or the
 * job moved back to the queue when the shot paused at its hold's limit). An abort of `signal` (the runner was ended)
 * ends the shot and its browser, and the job fails as stopped.
 */
export async function runJob(
  queue,
  name,
  {
    repo,
    env = process.env,
    now = () => new Date(),
    limitMs = jobLimitMs,
    quietMs = jobQuietMs,
    signal,
    snapshot,
  } = {},
) {
  if (signal?.aborted) return null;
  const dirs = Object.fromEntries(['running', 'done', 'failed', 'logs'].map((dir) => [dir, join(queue, dir)]));
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  // Completed work is never redone: a job submitted again under a done job's name is dropped, the done record kept.
  if (existsSync(join(dirs.done, name))) {
    rmSync(join(queue, name), { force: true });
    return { name, already: 'done' };
  }
  const claimed = join(dirs.running, name);
  try {
    renameSync(join(queue, name), claimed);
  } catch {
    return null; // Another runner took it, or it was withdrawn.
  }
  const started = now();
  const base = name.replace(/\.json$/, '');
  const finish = (where, record) => {
    writeFileSync(join(dirs[where], `${base}.json`), JSON.stringify(record, null, 2) + '\n');
    rmSync(claimed, { force: true });
    return record;
  };
  let job;
  try {
    job = JSON.parse(readFileSync(claimed, 'utf8'));
  } catch (error) {
    return finish('failed', { name, error: `not JSON: ${error.message}`, started: started.toISOString() });
  }
  const issues = validateJob(job);
  if (issues.length) return finish('failed', { name, job, error: issues.join('; '), started: started.toISOString() });
  // A runner with snapshots never runs a job on its own checkout (main): the job's code is its baseline's snapshot.
  let cwd = repo,
    environment = null;
  if (snapshot) {
    if (!job.baseline)
      return finish('failed', {
        name,
        job,
        error: 'a job must name its baseline commit (submit --baseline <sha>, or <jobs>/baselines/<film>.json)',
        started: started.toISOString(),
      });
    try {
      const made = await snapshot(job.baseline);
      ({ dir: cwd, environment = null } = typeof made === 'string' ? { dir: made } : made);
    } catch (error) {
      return finish('failed', {
        name,
        job,
        error: `no snapshot of ${job.baseline}: ${error.message}`,
        started: started.toISOString(),
      });
    }
  }
  // Verified reuse: the file this job makes is there and current under its baseline (its inputs and the shot tool
  // unchanged in the job's code): done, never overwritten.
  if (job.output) {
    const reuse = await currentOutput(job.output, cwd);
    if (reuse)
      return finish('done', {
        name,
        job,
        code: 0,
        skipped: `verified reuse: ${job.output} is current`,
        started: started.toISOString(),
        ended: now().toISOString(),
      });
  }
  const log = join(dirs.logs, `${base}.log`),
    fd = openSync(log, 'a');
  const child = spawn(process.execPath, jobArguments(job), {
    cwd,
    // The commit and environment the job runs on, for its records (film.mjs runOn): a cut refuses mixed baselines.
    env: job.baseline
      ? {
          ...env,
          MARGO_BASELINE: job.baseline,
          ...(environment ? { MARGO_ENVIRONMENT: JSON.stringify(environment) } : {}),
        }
      : env,
    stdio: ['ignore', fd, fd],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  let timedOut = false;
  // wall-clock: the job's hard limit; past it the shot and its browser are ended.
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child);
  }, limitMs(job));
  // Quiet watchdog: a job whose log has not grown for quietMs is hung, ended, and fails (never waits out the hard limit).
  let hung = false,
    seen = -1,
    lastGrowth = Date.now();
  const quiet = quietMs(job);
  const watchdog = setInterval(
    () => {
      let size = seen;
      try {
        size = statSync(log).size;
      } catch {}
      if (size !== seen) {
        seen = size;
        lastGrowth = Date.now();
      } else if (Date.now() - lastGrowth >= quiet) {
        hung = true;
        killTree(child);
      }
    },
    Math.max(50, Math.min(60_000, Math.floor(quiet / 4))),
  );
  let stopped = false;
  const stop = () => {
    stopped = true;
    killTree(child);
  };
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop(); // Ended between the claim and the start.
  const code = await new Promise((done) => {
    child.on('exit', (exitCode, exitSignal) => done(exitCode ?? (exitSignal ? 1 : 0)));
    child.on('error', () => done(1));
  });
  clearTimeout(timer);
  clearInterval(watchdog);
  signal?.removeEventListener('abort', stop);
  closeSync(fd);
  // The job's last log line says how it ended: a job killed from outside writes nothing of its own.
  if (code !== 0 || timedOut || hung || stopped)
    appendFileSync(
      log,
      `[runner] ${name} ended, ${describeExit(code)}${timedOut ? ', past its hard limit' : ''}${hung ? ', hung' : ''}${stopped ? ', the runner was ended' : ''}\n`,
    );
  const ended = now(),
    record = {
      name,
      job,
      code,
      timedOut,
      ...(hung
        ? { hung: true, error: `hung: its log gained nothing for ${Math.round(quiet / 60_000)} min, so it was ended` }
        : {}),
      started: started.toISOString(),
      ended: ended.toISOString(),
      minutes: Math.round(((ended - started) / 60_000) * 100) / 100,
      log: `logs/${base}.log`,
      ...(job.baseline ? { baseline: job.baseline, code_from: cwd } : {}),
      ...(stopped
        ? { stopped: true, error: 'the runner was ended (its scheduled task stopped) while the job ran' }
        : {}),
    };
  // Ended with its runner (the task stopped, the machine went down): left in running/, where the next runner finds it
  // interrupted and runs it again (recoverInterrupted). Its own failure is not an interruption: it fails, once.
  if (stopped) return record;
  return finish(code === 0 && !timedOut && !hung ? 'done' : 'failed', record);
}

/** Most interruptions a job is resumed after before it fails as interrupted (a job that kills its runner each time). */
export const MAX_INTERRUPTIONS = 3;

/**
 * Jobs a dead runner left in running/ (it held the queue, so nothing running now is still alive): each back in the
 * queue once more interrupted, to run again; past MAX_INTERRUPTIONS, failed as interrupted. Resolves the names.
 */
export function recoverInterrupted(queue, { log = () => {} } = {}) {
  const running = join(queue, 'running'),
    recovered = [];
  if (!existsSync(running)) return recovered;
  for (const name of readdirSync(running).filter((n) => n.endsWith('.json'))) {
    const from = join(running, name),
      job = JSON.parse(readFileSync(from, 'utf8')),
      interrupted = (job.interrupted ?? 0) + 1;
    if (interrupted > MAX_INTERRUPTIONS) {
      mkdirSync(join(queue, 'failed'), { recursive: true });
      writeFileSync(
        join(queue, 'failed', name),
        JSON.stringify({ name, job, error: `interrupted ${interrupted - 1} times; not resumed again` }, null, 2) + '\n',
      );
    } else {
      writeFileSync(join(queue, `.${name}`), JSON.stringify({ ...job, interrupted }, null, 2) + '\n');
      renameSync(join(queue, `.${name}`), join(queue, name));
      recovered.push(name);
      log(
        `${new Date().toISOString()} ${name} was interrupted (its runner ended mid-job): queued to run again (${interrupted} of ${MAX_INTERRUPTIONS})`,
      );
    }
    rmSync(from, { force: true });
  }
  return recovered;
}

/**
 * Where a queued job stands against the jobs it needs (`after`): 'ready', 'wait' (one is not done yet) or 'blocked'
 * (one failed, did not run, or is nowhere: never submitted), with those it names.
 */
export function dependencyState(queue, job) {
  const blocked = [],
    waiting = [];
  for (const dep of job.after ?? []) {
    const file = dep.endsWith('.json') ? dep : `${dep}.json`;
    if (existsSync(join(queue, 'done', file))) continue;
    if (existsSync(join(queue, 'failed', file)) || existsSync(join(queue, 'notrun', file))) blocked.push(dep);
    else if (existsSync(join(queue, file)) || existsSync(join(queue, 'running', file))) waiting.push(dep);
    else blocked.push(`${dep} (never submitted)`);
  }
  return blocked.length
    ? { state: 'blocked', on: blocked }
    : waiting.length
      ? { state: 'wait', on: waiting }
      : { state: 'ready', on: [] };
}

/** Whether `output` is there and current under the code in `cwd`: its `<output>.inputs.json` matches (film.mjs staleFootage). */
export async function currentOutput(output, cwd) {
  if (!existsSync(output) || !existsSync(`${output}.inputs.json`)) return false;
  const { hashInputs, staleFootage, toolStamp } = await import('./film.mjs');
  // The library the page server serves for this checkout, not only an explicit MARGO_ASSET_LIBRARY (vite.config.mjs).
  const { assetLibraryRoot } = await import('../../vite.config.mjs');
  const library = assetLibraryRoot(process.env, cwd);
  const stale = staleFootage(
    new Map([['output', output]]),
    (paths) => hashInputs(paths, { root: cwd, library }),
    toolStamp(join(cwd, 'tools', 'shot')),
  );
  return stale.length === 0;
}

/**
 * Runs every queued job, one at a time, re-reading name order after each job. It then returns (or, with `watch`,
 * looks again every `pollMs`). One runner per queue: a runner.pid file names the live runner, and a second one exits
 * at once. It takes `codeStamp()` at its start
 * and compares it again before it claims each job (not while idle): once they differ (the checkout moved) it claims
 * nothing more and resolves CODE_CHANGED, so the job is checked and run by a runner on the new code. Every
 * `parentMs` it checks `parentAlive()`: once the process that started it is gone it ends the running job's shot and
 * browser (the job fails as stopped), claims nothing more and resolves PARENT_GONE.
 */
export async function runQueue({
  queue,
  repo,
  watch = false,
  log = console.log,
  env = process.env,
  pollMs = POLL_MS,
  codeStamp = () => runnerCodeStamp({ repo }),
  parentAlive = parentWatch(),
  parentMs = PARENT_CHECK_MS,
  snapshot,
} = {}) {
  const loaded = codeStamp();
  mkdirSync(queue, { recursive: true });
  const pidFile = join(queue, 'runner.pid');
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, 'utf8'));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = pid !== process.pid;
    } catch {
      alive = false;
    }
    if (alive) {
      log(`runner ${pid} already serves ${queue}`);
      return;
    }
  }
  writeFileSync(pidFile, String(process.pid));
  // This runner holds the queue: a job in running/ is a dead runner's, interrupted mid-run.
  recoverInterrupted(queue, { log });
  // runner.status (JSON beside runner.pid; a .json name would read as a job): what the runner does now, for a lane over
  // SSH to read (`Get-Content <queue>\runner.status`).
  let status = { pid: process.pid, started: new Date().toISOString(), state: 'idle', job: null, last: null };
  const report = (change) => {
    status = { ...status, ...change, heartbeat: new Date().toISOString() };
    writeFileSync(join(queue, 'runner.status'), JSON.stringify(status, null, 2) + '\n');
  };
  report({});
  const ended = new AbortController();
  const watcher = setInterval(() => {
    if (!parentAlive()) ended.abort();
  }, parentMs);
  const gone = () => {
    if (!ended.signal.aborted) return false;
    log(`${new Date().toISOString()} the process that started the runner is gone (its task was ended): exiting`);
    return true;
  };
  const moved = () => {
    if (codeStamp() === loaded) return false;
    log(
      `${new Date().toISOString()} the runner's code changed (the checkout moved): exiting for a runner on the new code`,
    );
    return true;
  };
  // Why it stopped, in runner.status: 'code changed' is the normal restart (runner-start.cmd brings its checkout to
  // main, builds and starts it again within minutes), not a dead runner.
  let stopReason = 'queue done';
  try {
    scanQueue: for (;;) {
      if (gone()) return (stopReason = PARENT_GONE);
      // The code is compared only when a job waits: an idle runner never restarts, however often main moves.
      for (const name of queuedJobs(queue)) {
        if (gone()) return (stopReason = PARENT_GONE);
        // Its dependencies: wait for them, or, when one failed or did not run, NOT RUN (never run on missing inputs).
        let queued;
        try {
          queued = JSON.parse(readFileSync(join(queue, name), 'utf8'));
        } catch {
          queued = null; // half written or withdrawn: runJob reports a bad file, and a withdrawn one is gone
        }
        const deps = queued ? dependencyState(queue, queued) : { state: 'ready' };
        if (deps.state === 'wait') continue;
        if (deps.state === 'blocked') {
          mkdirSync(join(queue, 'notrun'), { recursive: true });
          writeFileSync(
            join(queue, 'notrun', name),
            JSON.stringify({ name, job: queued, notRun: true, blockedBy: deps.on }, null, 2) + '\n',
          );
          rmSync(join(queue, name), { force: true });
          log(`${new Date().toISOString()} ${name}: NOT RUN, blocked by ${deps.on.join(', ')}`);
          continue;
        }
        if (moved()) {
          stopReason = CODE_CHANGED;
          return CODE_CHANGED;
        }
        log(`${new Date().toISOString()} start ${name}`);
        report({ state: 'running', job: name, since: new Date().toISOString() });
        const record = await runJob(queue, name, { repo, env, signal: ended.signal, snapshot });
        report({
          state: 'idle',
          job: null,
          since: new Date().toISOString(),
          last: record
            ? { name, code: record.code ?? null, minutes: record.minutes ?? null, ended: record.ended ?? null }
            : status.last,
        });
        if (record)
          log(
            `${record.ended ?? ''} ${name}: code ${record.code ?? '-'}${record.timedOut ? ' (timed out)' : ''}${record.stopped ? ' (stopped: the runner was ended)' : ''} ${record.minutes ?? ''} min`,
          );
        continue scanQueue;
      }
      if (gone()) return (stopReason = PARENT_GONE);
      if (!watch) return;
      report({});
      await new Promise((r) => {
        const wake = () => {
          clearTimeout(timer);
          r();
        };
        const timer = setTimeout(() => {
          ended.signal.removeEventListener('abort', wake);
          r();
        }, pollMs);
        ended.signal.addEventListener('abort', wake, { once: true });
      });
    }
  } finally {
    clearInterval(watcher);
    rmSync(pidFile, { force: true });
    report({ state: 'stopped', job: null, since: new Date().toISOString(), reason: stopReason });
  }
}

/**
 * The shot pages a job opens, each with whether its shot is graphics only: a shot job's shot, a film job's master (a
 * `film` job, or a script job running tools/shot/film.mjs render on a film file). A script job that writes its shot
 * file as it runs names none here; the render's own gate (render.mjs openShotPage) checks that page on the runner.
 * @throws Error when a named shot or film file is missing or unreadable (fail closed).
 */
export function jobPages(job, repo = resolve(import.meta.dirname, '../..')) {
  const read = (path) => JSON.parse(readFileSync(resolve(repo, path), 'utf8'));
  const shotPage = (path) => {
    const { shot } = parseShot(read(path));
    return { page: shot.page, graphicsOnly: shot.graphicsOnly === true, from: path };
  };
  if (typeof job.shot === 'string') return [shotPage(job.shot)];
  const film =
    typeof job.film === 'string'
      ? job.film
      : job.script === 'tools/shot/film.mjs' && job.args?.[0] === 'render'
        ? job.args[1]
        : null;
  if (typeof film !== 'string') return [];
  const master = read(film).master;
  if (typeof master !== 'string') throw new TypeError(`${film}: the film file names no master shot file`);
  return [shotPage(master)];
}

/**
 * The page gate every job passes before it is queued (writeJob, submit): each page the job opens (jobPages) passes
 * checkShotPage, the gate the render applies before it opens a browser, here in Node without a GPU. A job whose page
 * would fail in its first seconds on the render machine never reaches the queue; a gate that cannot run refuses too.
 * @throws Error naming the job's page and what failed.
 */
export function checkJobPages(job, { repo, check = checkShotPage } = {}) {
  for (const { page, graphicsOnly, from } of jobPages(job, repo)) {
    try {
      check(page, { graphicsOnly });
    } catch (error) {
      throw new Error(`Refused before the queue: ${from}: ${error.message}`);
    }
  }
}

/**
 * Writes `job` into a queue folder this machine reaches as a file system (the NAS job folder the runner watches), under a
 * hidden name first and then renamed, so the runner never reads half a job. Resolves the job's name.
 * @throws TypeError for an invalid job.
 */
export function writeJob(folder, job, { name, baseline, film } = {}) {
  const pinned = job.baseline ?? baseline ?? (film ? readBaseline(folder, film)?.commit : undefined);
  const stamped = {
    ...job,
    ...(pinned ? { baseline: pinned } : {}),
    submitted: job.submitted ?? new Date().toISOString(),
  };
  const issues = validateJob(stamped);
  if (issues.length) throw new TypeError(`Invalid job: ${issues.join('; ')}`);
  checkJobPages(stamped);
  const what = (stamped.shot ?? stamped.film ?? stamped.script).replace(/^.*[\\/]/, '').replace(/\.(json|mjs)$/, '');
  const file =
    name ?? `${stamped.submitted.replace(/[-:.]/g, '').replace('T', '-').slice(0, 18)}-${what}-${randomUUID()}.json`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `.${file}`), JSON.stringify(stamped, null, 2) + '\n');
  renameSync(join(folder, `.${file}`), join(folder, file));
  return file;
}

/**
 * Writes a job for `shot` and copies it into the render machine's queue over SSH (scp). Resolves the job's name.
 * `remote` is that queue's folder there, default `MARGO_SHOT_REMOTE_QUEUE` from `env`.
 */
export function submit(
  shot,
  {
    seconds,
    day,
    once,
    production,
    encode,
    film,
    command,
    shots,
    block,
    audio,
    draft,
    host = 'dev',
    remote,
    env = process.env,
  } = {},
) {
  remote ??= env[REMOTE_QUEUE_VARIABLE];
  if (typeof remote !== 'string' || !remote)
    throw new TypeError(
      `No queue folder on ${host}: pass --remote <dir> or set ${REMOTE_QUEUE_VARIABLE} (the render checkout's .lane/queue)`,
    );
  // `film`: a film job (film.mjs `command` on the film file `shot`), else a shot job.
  const job = film
    ? {
        format: JOB_FORMAT,
        version: 1,
        film: shot.replace(/\\/g, '/'),
        command: command ?? 'render',
        ...(shots ? { shots } : {}),
        ...(block !== undefined ? { block } : {}),
        ...(audio !== undefined ? { audio } : {}),
        ...(draft ? { draft } : {}),
        submitted: new Date().toISOString(),
      }
    : {
        format: JOB_FORMAT,
        version: 1,
        shot: shot.replace(/\\/g, '/'),
        ...(seconds !== undefined ? { seconds } : {}),
        ...(day ? { day } : {}),
        ...(once ? { once } : {}),
        ...(production ? { production } : {}),
        ...(encode ? { encode } : {}),
        submitted: new Date().toISOString(),
      };
  const issues = validateJob(job);
  if (issues.length) throw new TypeError(`Invalid job: ${issues.join('; ')}`);
  checkJobPages(job);
  const stamp = job.submitted.replace(/[-:.]/g, '').replace('T', '-').slice(0, 15),
    name = `${stamp}-${shot.replace(/^.*[\\/]/, '').replace(/\.json$/, '')}.json`,
    local = join(tmpdir(), `margo-${process.pid}-${name}`);
  writeFileSync(local, JSON.stringify(job, null, 2) + '\n');
  try {
    // To a hidden name first, then renamed, so the runner never reads a half-copied job.
    const copy = spawnSync('scp', ['-q', '-o', 'BatchMode=yes', local, `${host}:${remote}/.${name}`], {
      stdio: 'inherit',
      timeout: 120_000,
    });
    if (copy.status !== 0) throw new Error(`scp to ${host}:${remote} failed (exit ${copy.status})`);
    const win = remote.replace(/\//g, '\\');
    const move = spawnSync(
      'ssh',
      ['-o', 'BatchMode=yes', host, `cmd /c move /y "${win}\\.${name}" "${win}\\${name}"`],
      {
        stdio: ['ignore', 'ignore', 'inherit'],
        timeout: 120_000,
      },
    );
    if (move.status !== 0) throw new Error(`renaming the job on ${host} failed (exit ${move.status})`);
  } finally {
    rmSync(local, { force: true });
  }
  return name;
}

// The command line: resolves to 0, 1 for a failure, 2 for bad arguments.
async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      seconds: { type: 'string' },
      day: { type: 'string' },
      once: { type: 'boolean' },
      production: { type: 'boolean' },
      encode: { type: 'boolean' },
      host: { type: 'string' },
      remote: { type: 'string' },
      to: { type: 'string' },
      baseline: { type: 'string' },
      'film-name': { type: 'string' },
      film: { type: 'boolean' },
      command: { type: 'string' },
      shots: { type: 'string' },
      block: { type: 'string' },
      audio: { type: 'string' },
      draft: { type: 'boolean' },
      queue: { type: 'string' },
      // Ignored: a runner task registered before 2026-11-16 still passes it. Re-registering the task drops it.
      lock: { type: 'string' },
      watch: { type: 'boolean' },
    },
  });
  const repo = resolve(import.meta.dirname, '../..');
  try {
    if ((values.block !== undefined || values.audio !== undefined) && (command !== 'submit' || !values.film))
      throw new TypeError('--block and --audio are film submission options');
    if (command === 'submit' && positionals.length === 1 && values.to) {
      // A queue folder this machine reaches (the NAS job folder): no SSH.
      const path = positionals[0].replace(/\\/g, '/');
      const job = values.film
        ? {
            format: JOB_FORMAT,
            version: 1,
            film: path,
            command: values.command ?? 'render',
            ...(values.shots ? { shots: values.shots.split(',') } : {}),
            ...(values.block !== undefined ? { block: Number(values.block) } : {}),
            ...(values.audio !== undefined ? { audio: values.audio } : {}),
            ...(values.draft ? { draft: true } : {}),
          }
        : {
            format: JOB_FORMAT,
            version: 1,
            shot: path,
            ...(values.seconds !== undefined ? { seconds: Number(values.seconds) } : {}),
            ...(values.day ? { day: values.day } : {}),
            ...(values.once ? { once: true } : {}),
            ...(values.production ? { production: true } : {}),
            ...(values.encode ? { encode: true } : {}),
          };
      const file = writeJob(resolve(values.to), job, { baseline: values.baseline, film: values['film-name'] });
      console.log(`queued ${file} in ${values.to}; outcome in done/ or failed/, log in logs/`);
    } else if (command === 'submit' && positionals.length === 1) {
      const name = submit(positionals[0], {
        seconds: values.seconds !== undefined ? Number(values.seconds) : undefined,
        day: values.day,
        once: values.once,
        production: values.production,
        encode: values.encode,
        film: values.film,
        command: values.command,
        shots: values.shots ? values.shots.split(',') : undefined,
        block: values.block === undefined ? undefined : Number(values.block),
        audio: values.audio,
        draft: values.draft,
        host: values.host,
        remote: values.remote,
      });
      console.log(`queued ${name} on ${values.host ?? 'dev'}; outcome in done/ or failed/ of the queue, log in logs/`);
    } else if (command === 'run') {
      // Once the task's wrapper is ended, the output it piped to is gone: the runner's last line has nowhere to go.
      process.stdout.on('error', (error) => {
        if (error.code !== 'EPIPE') throw error;
      });
      // Returns CODE_CHANGED once the checkout moved (the scheduled task starts a runner on the new code), PARENT_GONE once the task was ended.
      await runQueue({ queue: resolve(values.queue ?? join(repo, '.lane', 'queue')), repo, watch: values.watch });
    } else {
      console.error(
        'usage: node tools/shot/queue.mjs submit <shot.json> [--seconds s] [--day YYYY-MM-DD] [--once | --production] [--encode] [--host dev] [--remote <dir> | --to <folder>]\n       node tools/shot/queue.mjs submit <film.json> --film [--command plan|render|assemble] [--shots a,b] [--block <n>] [--audio <mix.wav>] [--draft] [--host dev] [--remote <dir>]\n       node tools/shot/queue.mjs run [--queue <dir>] [--watch]',
      );
      return 2;
    }
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main();
