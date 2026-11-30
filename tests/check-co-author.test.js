// check:co-author over a temporary git repo with fixture commits: a commit message with a Co-Authored-By trailer is
// refused (the class of 231ec6af8e), one without passes, and rebase:main runs the check before it says to push.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hasCoAuthor, scan } from '../scripts/check-co-author.mjs';

const dir = mkdtempSync(join(tmpdir(), 'co-author-'));
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
git('init', '-q');
// git commit -F - reads the message from stdin.
const commitFrom = (name, message) => {
  writeFileSync(join(dir, name), name);
  git('add', '-A');
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-F', '-'], {
    cwd: dir,
    input: message,
  });
  return git('rev-parse', 'HEAD').trim();
};

test.after(() => rmSync(dir, { recursive: true, force: true }));

test('check:co-author refuses a commit whose message carries a Co-Authored-By line, and passes one without', () => {
  const base = commitFrom('a', 'feat: base\n');
  const clean = commitFrom('b', 'fix(x): a clean commit\n\nRegression: tests/x.test.js\n');
  assert.deepEqual(scan(dir, { range: `${base}..HEAD` }).bad, []);
  const tagged = commitFrom(
    'c',
    'fix(materials): a fixture like 231ec6af8e\n\nBody.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n',
  );
  const result = scan(dir, { range: `${base}..HEAD` });
  assert.equal(result.checked, 2);
  assert.deepEqual(
    result.bad.map((b) => b.sha),
    [tagged],
  );
  assert.equal(result.bad[0].subject, 'fix(materials): a fixture like 231ec6af8e');
  assert.deepEqual(scan(dir, { range: `${base}..${clean}` }).bad, []);
});

test('the trailer is matched on a line of its own, in any letter case; prose that names it is not', () => {
  assert.ok(hasCoAuthor('x\n\nco-authored-by: A <a@a>'));
  assert.ok(hasCoAuthor('x\n\nCO-AUTHORED-BY : A'));
  assert.ok(!hasCoAuthor('x\n\nThe guard refuses a Co-Authored-By: line in a message.'));
  assert.ok(!hasCoAuthor('fix: no trailer'));
});

test('rebase:main runs check:co-author on origin/main..HEAD and stops on a failure', () => {
  const script = readFileSync(new URL('../scripts/rebase-main.mjs', import.meta.url), 'utf8');
  assert.match(script, /check-co-author\.mjs'\), '--range', 'origin\/main\.\.HEAD'\]/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['check:co-author'], 'node scripts/check-co-author.mjs');
});
