// Frozen engine snapshots for the render runner (docs/shots.md, "Render queue: baselines and snapshots"). A film's jobs
// name the commit they render on, their baseline; the runner runs each job from a git worktree of exactly that commit
// (installed and built once, then reused), never from its own checkout of main, so a chapter rendered after a push to
// main runs the same code as one rendered before it (Scott, 2026-12-02). The runner's own code still follows main.
// At most `keep` snapshots stay; the one used longest ago goes first, through `git worktree remove` (a link inside the
// snapshot is removed, never followed), and nothing is written outside the snapshot root.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/** Where snapshots live on the render machine (MARGO_SNAPSHOTS overrides). */
export const SNAPSHOT_ROOT = process.env.MARGO_SNAPSHOTS || 'C:\\MargoRenders\\snapshots';
/** How many snapshots are kept. */
export const SNAPSHOT_KEEP = 3;
/** The file a finished snapshot holds: its commit and when it was made. */
export const READY = '.margo-snapshot.json';

/** Runs a command in `cwd`, throwing with its output when it fails. */
function runCommand(program, args, { cwd, allowFail = false } = {}) {
  const result = spawnSync(program, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    shell: process.platform === 'win32' && program === 'npm',
    timeout: 3600_000,
  });
  if (result.status !== 0 && !allowFail)
    throw new Error(
      `${program} ${args.join(' ')} in ${cwd} failed (${result.status ?? result.signal}): ${(result.stderr || result.stdout || '').slice(-600)}`,
    );
  return (result.stdout ?? '').trim();
}

/**
 * Installs and builds a new snapshot: `npm ci`, then every package's build. Fails closed (AGENTS.md, every mandatory gate
 * fails closed): an install or build that fails fails the job, and the half-made snapshot is never marked ready.
 */
export function prepareSnapshot(dir, { run = runCommand } = {}) {
  run('npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir });
  run(process.execPath, ['scripts/build-modern.js', '--precompiled'], { cwd: dir });
}

/** A commit name a job may give: 7 to 40 hex digits. */
export const isCommit = (sha) => typeof sha === 'string' && /^[0-9a-f]{7,40}$/.test(sha);

/** The snapshots under `root`, finished or not, the most recently used first. */
export function listSnapshots(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^[0-9a-f]{40}$/.test(e.name))
    .map((e) => {
      const dir = join(root, e.name),
        ready = existsSync(join(dir, READY));
      return { sha: e.name, dir, ready, used: ready ? statSync(join(dir, READY)).mtimeMs : 0 };
    })
    .sort((a, b) => b.used - a.used);
}

/** Removes the snapshots beyond `keep` (least recently used first), never `current`; resolves the removed commits. */
export function pruneSnapshots(
  root,
  { repo, keep = SNAPSHOT_KEEP, current = null, protect = new Set(), run = runCommand, log = () => {} } = {},
) {
  const removed = [];
  // A snapshot a waiting or running job names is never removed, whatever the limit: past it, one more is kept and said.
  const spare = listSnapshots(root)
      .filter((s) => s.sha !== current)
      .slice(Math.max(0, keep - (current ? 1 : 0))),
    kept = spare.filter((s) => namedBy(s.sha, protect));
  if (kept.length)
    log(
      `keeping ${kept.length} snapshot(s) over the limit of ${keep}: a queued or running job names ${kept.map((s) => s.sha.slice(0, 10)).join(', ')}`,
    );
  for (const s of spare.filter((s) => !namedBy(s.sha, protect))) {
    run('git', ['worktree', 'remove', '--force', s.dir], { cwd: repo, allowFail: true });
    // A folder git no longer knows (a half-made snapshot): removed here; rmSync unlinks a link or junction, never its target.
    // One that something outside the queue holds open (a reader, a closing browser, a scanner) is left, reported, and
    // removed by a later prune: pruning never fails the job that needed a new snapshot (KB-SHOT-SNAPPRUNE1).
    try {
      if (existsSync(s.dir)) rmSync(s.dir, { recursive: true, force: true });
      removed.push(s.sha);
    } catch (error) {
      log(`could not remove snapshot ${s.sha.slice(0, 10)} (${error.code ?? error.message}): in use; a later prune removes it`);
    }
  }
  run('git', ['worktree', 'prune'], { cwd: repo, allowFail: true });
  return removed;
}

/**
 * The folder of a snapshot of commit `sha` of `repo`, made when it is missing (fetched from origin if `repo` lacks it,
 * added as a detached worktree, then `prepare`d) and marked as just used; older snapshots beyond `keep` are pruned.
 * @returns {string} the snapshot's folder, to run the job's code from.
 */
export function ensureSnapshot(
  sha,
  {
    root = SNAPSHOT_ROOT,
    repo,
    keep = SNAPSHOT_KEEP,
    protect = new Set(),
    environment = null,
    run = runCommand,
    prepare = prepareSnapshot,
    log = () => {},
  } = {},
) {
  if (!isCommit(sha)) throw new TypeError(`a baseline is a commit (7 to 40 hex digits), not ${sha}`);
  let full = run('git', ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { cwd: repo, allowFail: true });
  if (!full) {
    run('git', ['fetch', '-q', 'origin'], { cwd: repo });
    full = run('git', ['rev-parse', '--verify', `${sha}^{commit}`], { cwd: repo });
  }
  const dir = resolve(root, full),
    ready = join(dir, READY);
  if (existsSync(ready)) {
    const now = new Date();
    utimesSync(ready, now, now);
  } else {
    if (existsSync(dir)) {
      run('git', ['worktree', 'remove', '--force', dir], { cwd: repo, allowFail: true });
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      run('git', ['worktree', 'prune'], { cwd: repo, allowFail: true });
    }
    log(`making the engine snapshot of ${full.slice(0, 10)} in ${dir} (install and build, a few minutes)`);
    run('git', ['worktree', 'add', '--detach', dir, full], { cwd: repo });
    prepare(dir, { run });
    // The environment it was made in (snapshotEnvironment): a later job whose environment has drifted refuses to run.
    writeFileSync(
      ready,
      JSON.stringify(
        { sha: full, made: new Date().toISOString(), environment: environment ? environment(dir) : null },
        null,
        1,
      ) + '\n',
    );
  }
  pruneSnapshots(root, { repo, keep, current: full, protect, run, log });
  return dir;
}

/** The commit a snapshot folder holds, or null for a folder that is no finished snapshot. */
export function snapshotCommit(dir) {
  const ready = join(dir, READY);
  return existsSync(ready) ? JSON.parse(readFileSync(ready, 'utf8')).sha : null;
}

/** A film's production baseline (`<jobs>/baselines/<film>.json`: `{ commit, assets?: { path: sha256 } }`), or null. */
export function readBaseline(jobs, film) {
  const file = join(jobs, 'baselines', `${film}.json`);
  if (!existsSync(file)) return null;
  const baseline = JSON.parse(readFileSync(file, 'utf8'));
  if (!isCommit(baseline?.commit)) throw new TypeError(`${file}: commit must be a commit (7 to 40 hex digits)`);
  return baseline;
}

/** Hashes of every file under `dir` whose name `match` takes (relative paths, `/`), skipping node_modules and .git. */
export function hashFiles(dir, match) {
  const out = {};
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (match.test(entry.name)) out[relative(dir, path).replaceAll('\\', '/')] = sha256(readFileSync(path));
    }
  };
  if (existsSync(dir)) walk(dir);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * The production environment a snapshot renders in, beyond its commit: the lockfile's hash (every dependency's exact
 * version), the compiled .wasm binaries' hashes (built in the snapshot, not in git), the external tools and their
 * versions (`tools`: node, the browser build, ffmpeg, Blender, the GPU driver; whatever the machine reports) and the
 * approved assets' checksums (`assets`: { path: sha256 } as the baseline lists them, hashed again here). The shader set
 * the page compiles follows from the code, the browser build and the driver, all three of which are in it.
 */
export function snapshotEnvironment(dir, { tools = {}, assets = {}, assetRoot = null } = {}) {
  // `assetRoot` is the library the page server serves (vite.config.mjs assetLibraryRoot for this snapshot). A baseline
  // that lists assets is checked against those files or not at all: no root, or a root that is not there, fails.
  const listed = Object.keys(assets).length;
  if (listed && !(assetRoot && existsSync(assetRoot)))
    throw new Error(
      `the baseline lists ${listed} asset${listed === 1 ? '' : 's'} but no asset library resolves (${assetRoot ?? 'no root'}); set MARGO_ASSET_LIBRARY to the library the page serves`,
    );
  const lock = join(dir, 'package-lock.json');
  return {
    lockfile: existsSync(lock) ? sha256(readFileSync(lock)) : null,
    wasm: hashFiles(join(dir, 'packages'), /\.wasm$/),
    tools: Object.fromEntries(Object.entries(tools).sort(([a], [b]) => a.localeCompare(b))),
    assets: Object.fromEntries(
      Object.keys(assets)
        .sort()
        .map((path) => {
          const file = join(assetRoot, path);
          return [path, existsSync(file) ? sha256(readFileSync(file)) : 'missing'];
        }),
    ),
  };
}

/**
 * The differences between the environment a baseline was approved in and the one a job would run in, as lines naming
 * each (`lockfile`, `wasm <file>`, `tool <name>`, `asset <path>`); empty when they match. A part the baseline does not
 * record is not compared, nor an asset path it does not list.
 */
export function environmentDiff(approved, now) {
  const lines = [];
  if (approved.lockfile !== undefined && approved.lockfile !== now.lockfile)
    lines.push(`lockfile ${short(approved.lockfile)} -> ${short(now.lockfile)}`);
  const keyed = (name, a = {}, b = {}, keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]) => {
    for (const key of keys.sort())
      if (a[key] !== b[key]) lines.push(`${name} ${key}: ${short(a[key]) ?? 'none'} -> ${short(b[key]) ?? 'none'}`);
  };
  if (approved.wasm) keyed('wasm', approved.wasm, now.wasm);
  if (approved.tools) keyed('tool', approved.tools, now.tools);
  // The asset list is the baseline's, so only the paths the recorded side lists are compared: a snapshot made before
  // its commit's baseline listed any assets recorded none, and those are checked against the baseline instead.
  if (approved.assets) keyed('asset', approved.assets, now.assets, Object.keys(approved.assets));
  return lines;
}
const short = (v) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v.slice(0, 12) : v);

/** The commits the queue's waiting and running jobs name (their snapshots must stay), from `<queue>` and `<queue>/running`. */
export function activeBaselines(queue) {
  const shas = new Set();
  for (const dir of [queue, join(queue, 'running')])
    if (existsSync(dir))
      for (const name of readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('.'))) {
        const text = readFileSync(join(dir, name), 'utf8');
        const baseline = /"baseline"\s*:\s*"([0-9a-f]{7,40})"/.exec(text)?.[1];
        if (baseline) shas.add(baseline);
      }
  return shas;
}

/** Whether `sha` (a full commit) is named, in full or by a prefix, by one of `names`. */
export const namedBy = (sha, names) => [...names].some((n) => sha.startsWith(n));

/**
 * A finished shot's dependency fingerprint against a newer baseline: the files it loaded (recorded `inputs`, path to
 * SHA-256) hashed again in the new snapshot (`hashNow(paths)`), and the environment parts it used (`environment`,
 * recorded, against `environmentNow`). Same everywhere: the shot is reused as it is under the new baseline; otherwise it
 * re-renders, with the reasons.
 * @param {Array<{ shot: string, inputs: Record<string, string>, environment?: object }>} records
 * @returns {{ reuse: string[], rerender: Array<{ shot: string, changed: string[] }> }}
 */
export function reusableShots(records, hashNow, environmentNow) {
  const reuse = [],
    rerender = [];
  for (const { shot, inputs, environment } of records) {
    const now = hashNow(Object.keys(inputs)),
      changed = Object.keys(inputs).filter((path) => inputs[path] !== now[path]);
    if (environment) changed.push(...environmentDiff(environment, environmentNow));
    if (changed.length) rerender.push({ shot, changed });
    else reuse.push(shot);
  }
  return { reuse, rerender };
}

/** The machine's external tools and their versions (node, ffmpeg, the browser build, the GPU driver), as it reports them. */
export function machineTools({ run = runCommand, env = process.env, browser = env.MARGO_BROWSER_EXE } = {}) {
  const first = (text) => text.split(/\r?\n/)[0].trim();
  const tools = { node: process.version };
  const ffmpeg = run(env.MARGO_FFMPEG || 'ffmpeg', ['-version'], { cwd: '.', allowFail: true });
  if (ffmpeg) tools.ffmpeg = first(ffmpeg);
  const driver = run('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'], {
    cwd: '.',
    allowFail: true,
  });
  if (driver) tools.gpu = first(driver);
  if (browser) {
    const version = run(
      'powershell',
      ['-NoProfile', '-Command', `(Get-Item '${browser.replaceAll("'", "''")}').VersionInfo.ProductVersion`],
      { cwd: '.', allowFail: true },
    );
    if (version) tools.browser = first(version);
  }
  if (env.MARGO_BLENDER) {
    const blender = run(env.MARGO_BLENDER, ['--version'], { cwd: '.', allowFail: true });
    if (blender) tools.blender = first(blender);
  }
  return tools;
}

/**
 * Whether a snapshot may run a job: the environment it was made in (its ready file), and the approved one of its
 * baseline when given (`approved`: a baseline file's `environment`), against the environment now. Returns the
 * differences (environmentDiff lines); a job refuses to run on any.
 * The assets are held to the baseline's approved checksums only, never to the ones recorded when the snapshot was made:
 * a snapshot holds code, not the library, and which assets a job checks follows from the baseline that names the
 * commit now. A snapshot made for one lane's job before a film's baseline adopted its commit recorded no assets, and
 * every later job on it refused for "none -> <sha>" on each asset the baseline lists (2026-12-06, d4dcb87ae6).
 */
export function snapshotDrift(dir, now, approved = null) {
  const ready = join(dir, READY),
    made = existsSync(ready) ? JSON.parse(readFileSync(ready, 'utf8')).environment : null;
  return [
    ...(made ? environmentDiff({ ...made, assets: undefined }, now) : []),
    ...(approved ? environmentDiff(approved, now) : []),
  ];
}

/** The environment a snapshot was made in (its ready file's), or an empty one for a folder that records none. */
export function snapshotEnvironmentRecord(dir) {
  const ready = join(dir, READY);
  return (existsSync(ready) ? JSON.parse(readFileSync(ready, 'utf8')).environment : null) ?? {};
}
