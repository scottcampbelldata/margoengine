import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  baseCommit,
  ensureBaseline,
  gitRunner,
  recordedCommit,
  setupOf,
  stampBaseline,
  stampOf,
} from '../scripts/support/change-baseline.mjs';

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

// A repository whose "check" writes the commit it runs on into its recording, and a base tree seam that checks the
// commit out with `git worktree` (no build: the script needs none), so a test can see which build a recording is from.
async function repository() {
  const dir = await mkdtemp(join(tmpdir(), 'margo-baseline-'));
  const sh = (...args) => execFileSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8' }).trim();
  const commit = async (name) => {
    await writeFile(join(dir, name), name);
    sh('add', name);
    sh('commit', '-q', '-m', name);
    return sh('rev-parse', 'HEAD');
  };
  sh('init', '-q', '-b', 'main');
  mkdirSync(join(dir, 'scripts'));
  await writeFile(
    join(dir, 'scripts/check.mjs'),
    [
      "import { execFileSync } from 'node:child_process';",
      "import { mkdirSync, writeFileSync } from 'node:fs';",
      "if (!process.argv.includes('--baseline')) throw new Error('the base tree runs the check with --baseline');",
      "mkdirSync('test-results/check', { recursive: true });",
      "const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();",
      "writeFileSync('test-results/check/baseline.json', JSON.stringify({ head, args: process.argv.slice(2) }));",
      "writeFileSync('test-results/check/other.json', '{}');",
    ].join('\n'),
  );
  sh('add', 'scripts/check.mjs');
  sh('commit', '-q', '-m', 'check');
  const trees = [];
  const tree = (base, { root }) => {
    const path = join(root, 'test-results/baseline-trees', base.slice(0, 12));
    execFileSync('git', ['worktree', 'add', '-q', '--detach', path, base], { cwd: root, env: ENV });
    trees.push(base);
    return { dir: path, remove: () => execFileSync('git', ['worktree', 'remove', '--force', path], { cwd: root }) };
  };
  return { dir, sh, commit, tree, trees, git: gitRunner(dir) };
}

test('the change base is where local commits leave origin/main, else HEAD parent (KB-BASELINE-STALE1)', async () => {
  const r = await repository();
  try {
    const first = r.sh('rev-parse', 'HEAD'),
      second = await r.commit('a');
    assert.equal(baseCommit(r.git), first, 'on main with no origin/main: the newest commit is the change');
    r.sh('update-ref', 'refs/remotes/origin/main', second);
    assert.equal(baseCommit(r.git), first, 'HEAD on origin/main: still its parent');
    await r.commit('local-1');
    await r.commit('local-2');
    assert.equal(baseCommit(r.git), second, 'local commits: the commit they leave origin/main from');
  } finally {
    await rm(r.dir, { recursive: true, force: true });
  }
});

test('a stale or missing change baseline is re-recorded on the base build, so the check always compares (KB-BASELINE-STALE1)', async () => {
  const r = await repository();
  try {
    const options = { folder: 'test-results/check', key: 'baseline', script: 'scripts/check.mjs', root: r.dir };
    const folder = join(r.dir, options.folder);
    // A recording from an old build, as the 13-day-old clustered shadow baseline was: stamped on another commit.
    const old = r.sh('rev-parse', 'HEAD');
    await r.commit('b');
    const base = await r.commit('c');
    await r.commit('change');
    mkdirSync(folder, { recursive: true });
    await writeFile(join(folder, 'baseline.json'), JSON.stringify({ head: old }));
    await stampBaseline(folder, 'baseline', old);

    const first = await ensureBaseline({ ...options, args: ['--compat'], git: r.git, tree: r.tree });
    assert.equal(first.base, base);
    assert.equal(first.recorded, true, 'a stale recording is re-recorded, never skipped');
    assert.match(first.reason, /not the base/);
    assert.deepEqual(first.files, ['baseline.json'], 'only the recordings are copied back');
    assert.deepEqual(JSON.parse(await readFile(join(folder, 'baseline.json'), 'utf8')), {
      head: base,
      args: ['--compat', '--baseline'],
    });
    assert.equal(await recordedCommit(folder, 'baseline'), base);
    assert.equal(
      r
        .sh('worktree', 'list', '--porcelain')
        .split('\n')
        .filter((l) => l.startsWith('worktree ')).length,
      1,
      'the base tree is removed after recording',
    );

    // On the same base the recording is used as it is: no second build.
    const again = await ensureBaseline({ ...options, git: r.git, tree: r.tree });
    assert.deepEqual(again, { base, recorded: false });
    assert.equal(r.trees.length, 1);

    // A recording made on another GPU (or browser, or backend) is re-recorded for this one, never compared across.
    const amd = await ensureBaseline({ ...options, git: r.git, tree: r.tree, setup: { ...setupOf(), gpu: 'amd' } });
    assert.equal(amd.recorded, true);
    assert.match(amd.reason, /recorded with/);

    // An unstamped recording (from before stamps) and a missing one are re-recorded too.
    await rm(stampOf(folder, 'baseline'));
    assert.equal((await ensureBaseline({ ...options, git: r.git, tree: r.tree })).recorded, true);
    await rm(folder, { recursive: true });
    assert.equal((await ensureBaseline({ ...options, git: r.git, tree: r.tree })).recorded, true);
    assert.equal(r.trees.length, 4);
  } finally {
    await rm(r.dir, { recursive: true, force: true });
  }
});

test('the three change-baseline GPU checks re-record and always compare (KB-BASELINE-STALE1)', async () => {
  for (const script of ['clustered-shadow-gpu-check.js', 'fog-all-gpu-check.js', 'ssao-gpu-check.js']) {
    const text = await readFile(new URL(`../scripts/${script}`, import.meta.url), 'utf8');
    assert.match(text, /await ensureBaseline\(/, `${script} re-records a stale baseline before it runs`);
    assert.match(text, /recorded on the base build/, `${script} fails a scene the base recording lacks`);
    assert.doesNotMatch(text, /'no baseline'|were not compared with an earlier build/, `${script} never skips`);
  }
});
