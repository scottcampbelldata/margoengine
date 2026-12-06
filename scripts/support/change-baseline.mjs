// A change baseline is a local record (images, shader text, probe values) taken on the build of the change's base
// commit, which the GPU check then requires the current build to match. It lives in untracked test-results/, so it
// outlives the change it was taken for: a worktree that recorded one on 2026-11-16 failed clustered test:gpu:shadow on
// 2026-11-29, comparing the lit shader text with a build 13 days and many legitimate commits older (KB-BASELINE-STALE1).
//
// Each recording now has a stamp (`<folder>/<key>.commit.json`) naming the commit it was recorded on. Before a check
// runs, `ensureBaseline` compares that stamp with the change's base commit (`baseCommit`: where the local commits
// leave origin/main, or HEAD's parent when there are none, so a run on main checks the newest commit). A missing,
// unstamped or stale recording is the trigger to record a fresh one: the base commit is checked out in a temporary
// worktree, built, and its own copy of the check runs there with --baseline; its recordings are copied back and
// stamped. The check then always compares; it never skips a comparison for want of a baseline.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** Runs git in `cwd` and returns trimmed stdout, or null when git exits non-zero (an unknown ref, not an ancestor). */
export function gitRunner(cwd = process.cwd()) {
  return (...args) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch (error) {
      if (typeof error.status === 'number') return null;
      throw error;
    }
  };
}

/** The commit a change is measured against: where local commits leave origin/main, else HEAD's parent. */
export function baseCommit(git) {
  const head = git('rev-parse', 'HEAD'),
    main = git('rev-parse', '--verify', '-q', 'origin/main'),
    fork = main ? git('merge-base', head, main) : null;
  const base = fork && fork !== head ? fork : git('rev-parse', '--verify', '-q', 'HEAD^');
  if (!base) throw new Error('change baseline: HEAD has no parent and no origin/main to measure a change against');
  return base;
}

/** The stamp file of the recording `key` in `folder`. */
export const stampOf = (folder, key) => join(folder, `${key}.commit.json`);

/**
 * What a recording depends on besides the build: the GPU, the browser and the backend pick how a frame rasterizes and
 * rounds, so a recording made on one is never compared with a run on another.
 */
export const setupOf = (env = process.env) => ({
  gpu: env.MARGO_GPU ?? '',
  browser: env.MARGO_BROWSER ?? '',
  executable: env.BROWSER_EXECUTABLE ?? '',
  compat: env.MARGO_COMPAT ?? '',
});

/** The stamp of the recording `key` in `folder` ({ commit, setup }), or null (missing or unstamped). */
export async function recordedStamp(folder, key) {
  const text = await readFile(stampOf(folder, key), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return text ? JSON.parse(text) : null;
}

/** The commit the recording `key` in `folder` was made on, or null (missing or unstamped). */
export async function recordedCommit(folder, key) {
  return (await recordedStamp(folder, key))?.commit ?? null;
}

/** Writes the stamp of the recording `key` in `folder`. */
export async function stampBaseline(folder, key, commit, setup = setupOf()) {
  mkdirSync(folder, { recursive: true });
  await writeFile(stampOf(folder, key), JSON.stringify({ commit, setup }, null, 2) + '\n');
}

/**
 * A checkout of `commit` in a temporary worktree under `parent`, built, sharing this checkout's third-party
 * node_modules (each entry a junction) with its own workspace links. Returns its path and a remove function.
 */
export function baseTree(commit, { root = process.cwd(), parent = join(root, 'test-results/baseline-trees') } = {}) {
  const dir = resolve(parent, commit.slice(0, 12)),
    run = (command, args, cwd = dir, env = process.env) =>
      execFileSync(command, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(parent, { recursive: true });
  execFileSync('git', ['worktree', 'prune'], { cwd: root });
  run('git', ['worktree', 'add', '--detach', dir, commit], root, { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' });
  const remove = () => {
    execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: root, stdio: 'ignore' });
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    run('git', ['lfs', 'checkout']);
    const modules = join(dir, 'node_modules'),
      ours = join(root, 'node_modules');
    mkdirSync(join(modules, '@margoengine'), { recursive: true });
    for (const name of readdirSync(ours)) {
      if (name === '@margoengine' || name === 'margoengine') continue;
      symlinkSync(join(ours, name), join(modules, name), 'junction');
    }
    for (const name of readdirSync(join(dir, 'packages'))) {
      const target = join(dir, 'packages', name);
      if (!existsSync(join(target, 'package.json'))) continue;
      symlinkSync(target, join(modules, name === 'margoengine' ? name : `@margoengine/${name}`), 'junction');
    }
    run(process.execPath, ['scripts/build-modern.js', '--precompiled']);
    return { dir, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

/**
 * Makes sure the recording `key` in `folder` was made on the change's base commit, recording it there when it is
 * missing, unstamped, stale or made on another GPU, browser or backend (`setupOf`). `script` (repository-relative) runs in the base tree with `args` and --baseline;
 * every file in its `folder` whose name passes `files` is copied back. Returns what happened, for the check's report.
 * `tree` and `git` are seams for tests.
 */
export async function ensureBaseline({
  folder,
  key,
  script,
  args = [],
  files = /^baseline/,
  root = process.cwd(),
  git = gitRunner(root),
  tree = baseTree,
  setup = setupOf(),
}) {
  const base = baseCommit(git),
    stamp = await recordedStamp(join(root, folder), key),
    sameSetup = JSON.stringify(stamp?.setup) === JSON.stringify(setup);
  if (stamp?.commit === base && sameSetup) return { base, recorded: false };
  const reason = !stamp
    ? 'no stamped recording'
    : stamp.commit !== base
      ? `recorded on ${String(stamp.commit).slice(0, 10)}, not the base ${base.slice(0, 10)}`
      : `recorded with ${JSON.stringify(stamp.setup ?? null)}, not ${JSON.stringify(setup)}`;
  console.log(`change baseline ${folder}/${key}: ${reason}; recording it on ${base.slice(0, 10)}`);
  const { dir, remove } = tree(base, { root });
  try {
    execFileSync(process.execPath, [script, ...args, '--baseline'], {
      cwd: dir,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const from = join(dir, folder),
      to = join(root, folder);
    mkdirSync(to, { recursive: true });
    const copied = readdirSync(from).filter((name) => files.test(name));
    if (!copied.length)
      throw new Error(`change baseline: ${script} on ${base.slice(0, 10)} recorded nothing in ${folder}`);
    for (const name of copied) cpSync(join(from, name), join(to, name), { recursive: true });
    await stampBaseline(to, key, base, setup);
    return { base, recorded: true, reason, files: copied };
  } finally {
    remove();
  }
}
