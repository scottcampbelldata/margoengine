import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { blockReason, foreignEmails } from '../scripts/push-main.mjs';

const clean = {
  inProgress: null,
  unmerged: [],
  markers: [],
  containsUpstream: true,
  dirty: false,
  ahead: true,
  emails: [],
  coAuthors: [],
};

test('push:main pushes only a clean HEAD that contains origin/main', () => {
  assert.equal(blockReason(clean), null);
});

test('push:main refuses while a rebase, merge, cherry-pick or revert is stopped', () => {
  for (const kind of ['rebase', 'merge', 'cherry-pick', 'revert'])
    assert.match(blockReason({ ...clean, inProgress: kind }), new RegExp(`a ${kind} is in progress`));
});

test('push:main refuses unmerged files, conflict markers and a HEAD behind origin/main', () => {
  assert.match(blockReason({ ...clean, unmerged: ['docs/api-surface.md'] }), /unmerged files: docs\/api-surface\.md/);
  assert.match(blockReason({ ...clean, markers: ['scripts/quality/baselines/sizes.json'] }), /conflict markers in/);
  assert.match(blockReason({ ...clean, containsUpstream: false }), /does not contain origin\/main/);
});

test('push:main refuses a dirty working tree, so the checks see exactly what is pushed', () => {
  assert.match(blockReason({ ...clean, dirty: true }), /uncommitted changes/);
});

test('push:main refuses an empty push and a commit email other than the noreply address', () => {
  assert.match(blockReason({ ...clean, ahead: false }), /nothing to push/);
  assert.match(blockReason({ ...clean, emails: ['someone@example.com'] }), /other than the noreply address: someone/);
});

test('push:main counts an empty author or committer email as foreign, as 2ef16ce54a had', () => {
  const NOREPLY = '251750033+scottcampbelldata@users.noreply.github.com';
  assert.deepEqual(foreignEmails(`${NOREPLY}\0${NOREPLY}`), []);
  assert.deepEqual(foreignEmails(`${NOREPLY}\0`), ['(empty)']);
  assert.deepEqual(foreignEmails(`\0${NOREPLY}\n${NOREPLY}\0someone@example.com`), ['(empty)', 'someone@example.com']);
});

test('a commit with an empty committer email reaches no push: push:main exits 1 and origin/main is unchanged', (t) => {
  const NOREPLY = '251750033+scottcampbelldata@users.noreply.github.com',
    env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: NOREPLY,
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: NOREPLY,
    };
  const dir = mkdtempSync(join(tmpdir(), 'margo-push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const origin = join(dir, 'origin.git'),
    clone = join(dir, 'clone'),
    git = (cwd, args, extra = {}) =>
      execFileSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(dir, ['init', '-q', '--bare', '-b', 'main', origin]);
  git(dir, ['clone', '-q', origin, clone]);
  git(clone, ['checkout', '-q', '-b', 'main']);
  writeFileSync(join(clone, 'a.js'), 'base\n');
  git(clone, ['add', 'a.js']);
  git(clone, ['commit', '-qm', 'base']);
  git(clone, ['push', '-q', 'origin', 'main']);
  writeFileSync(join(clone, 'a.js'), 'work\n');
  git(clone, ['commit', '-qam', 'work'], { GIT_COMMITTER_EMAIL: '' });
  assert.equal(git(clone, ['log', '-1', '--format=%ce']), '');
  const before = git(origin, ['rev-parse', 'main']);
  const push = spawnSync(process.execPath, [resolve(import.meta.dirname, '..', 'scripts', 'push-main.mjs')], {
    cwd: clone,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(push.status, 1, push.stdout + push.stderr);
  assert.match(push.stderr, /push:main refused: commits carry an email other than the noreply address: \(empty\)/);
  assert.equal(git(origin, ['rev-parse', 'main']), before);
});

test('push:main refuses a commit whose message names a co-author', () => {
  const coAuthors = [{ sha: '4b7cd02418aaaaaaaaaa', subject: 'docs(known-bugs): a prop bar' }];
  assert.match(blockReason({ ...clean, coAuthors }), /name a co-author: 4b7cd02418 'docs\(known-bugs\): a prop bar'/);
});

test('a co-authored commit reaches no push: push:main exits 1 and origin/main is unchanged', (t) => {
  const NOREPLY = '251750033+scottcampbelldata@users.noreply.github.com',
    env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: NOREPLY,
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: NOREPLY,
    };
  const dir = mkdtempSync(join(tmpdir(), 'margo-push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const origin = join(dir, 'origin.git'),
    clone = join(dir, 'clone'),
    git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, clone);
  git(clone, 'checkout', '-q', '-b', 'main');
  writeFileSync(join(clone, 'a.js'), 'base\n');
  git(clone, 'add', 'a.js');
  git(clone, 'commit', '-qm', 'base');
  git(clone, 'push', '-q', 'origin', 'main');
  writeFileSync(join(clone, 'a.js'), 'work\n');
  git(clone, 'commit', '-qam', 'work\n\nco-authored-by: someone <noreply@example.com>');
  const before = git(origin, 'rev-parse', 'main');
  const push = spawnSync(process.execPath, [resolve(import.meta.dirname, '..', 'scripts', 'push-main.mjs')], {
    cwd: clone,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(push.status, 1, push.stdout + push.stderr);
  assert.match(push.stderr, /push:main refused: commits name a co-author: [0-9a-f]{10} 'work'/);
  assert.equal(git(origin, 'rev-parse', 'main'), before);
});

test('a rebase that stops on a conflict reaches no push: rebase:main exits 1 and push:main refuses', (t) => {
  const NOREPLY = '251750033+scottcampbelldata@users.noreply.github.com',
    env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: NOREPLY,
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: NOREPLY,
    };
  const dir = mkdtempSync(join(tmpdir(), 'margo-push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const origin = join(dir, 'origin.git'),
    clone = join(dir, 'clone'),
    git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim(),
    commit = (text, message) => {
      writeFileSync(join(clone, 'a.js'), text);
      git(clone, 'commit', '-qam', message);
    };
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, clone);
  git(clone, 'checkout', '-q', '-b', 'main');
  writeFileSync(join(clone, 'a.js'), 'base\n');
  git(clone, 'add', 'a.js');
  git(clone, 'commit', '-qm', 'base');
  git(clone, 'push', '-q', 'origin', 'main');
  git(clone, 'checkout', '-q', '-b', 'work');
  commit('work\n', 'work');
  git(clone, 'checkout', '-q', 'main');
  commit('upstream\n', 'upstream');
  git(clone, 'push', '-q', 'origin', 'main');
  git(clone, 'checkout', '-q', 'work');
  const before = git(origin, 'rev-parse', 'main'),
    node = (script) =>
      spawnSync(process.execPath, [resolve(import.meta.dirname, '..', 'scripts', script)], {
        cwd: clone,
        env,
        encoding: 'utf8',
        timeout: 120_000,
      });
  const rebase = node('rebase-main.mjs');
  assert.equal(rebase.status, 1, rebase.stdout + rebase.stderr);
  const push = node('push-main.mjs');
  assert.equal(push.status, 1, push.stdout + push.stderr);
  assert.match(push.stderr, /push:main refused: a rebase is in progress/);
  assert.equal(git(origin, 'rev-parse', 'main'), before);
});

test('push:main runs check-kernel-stamps before it pushes, so kernel sources cannot land without the built kernel (KB-PHYS-REPLAYSTALE1)', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../scripts/push-main.mjs'), 'utf8');
  const stamps = source.indexOf("here('check-kernel-stamps.mjs')");
  assert.ok(stamps > 0, 'push-main.mjs does not run check-kernel-stamps.mjs');
  assert.ok(stamps < source.indexOf("run('git', ['push'"), 'check-kernel-stamps.mjs must run before the push');
});

test('push:main plans the GPU suites before it pushes, so a browser test file no chain runs cannot land (2026-11-30)', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../scripts/push-main.mjs'), 'utf8');
  const plan = source.indexOf("here('gpu-package-tests.mjs'), '--list'");
  assert.ok(plan > 0, 'push-main.mjs does not plan the GPU suites');
  assert.ok(plan < source.indexOf("run('git', ['push'"), 'the GPU plan must run before the push');
});
