// tools/shot/codex-job.mjs against a fake codex (a node script named by MARGO_CODEX): no real Codex call.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EXIT, runCodexJob } from '../tools/shot/codex-job.mjs';

const root = mkdtempSync(join(tmpdir(), 'codex-job-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
const work = join(root, 'work');
mkdirSync(work);
const brief = join(root, 'brief.md');
writeFileSync(brief, '# Build the thing\n');
// Behaviour by FAKE_MODE: ok, empty, fail, loggedout. The argv it saw and the stdin brief go to FAKE_LOG.
const fake = join(root, 'fake-codex.mjs');
writeFileSync(
  fake,
  `import { appendFileSync, writeFileSync } from 'node:fs';
const [a, b] = process.argv.slice(2), mode = process.env.FAKE_MODE;
if (a === 'login') { console.log(mode === 'loggedout' ? 'Not logged in' : 'Logged in using ChatGPT'); process.exit(mode === 'loggedout' ? 1 : 0); }
let input = ''; process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), input, home: process.env.CODEX_HOME }) + '\\n');
  console.log('working...');
  if (mode === 'fail') process.exit(3);
  writeFileSync(process.argv[process.argv.indexOf('-o') + 1], mode === 'empty' ? '  \\n' : 'built it\\n');
});`,
);
const log = join(root, 'fake.log');
const env = (mode, extra = {}) => ({ ...process.env, MARGO_CODEX: fake, FAKE_MODE: mode, FAKE_LOG: log, ...extra });
const go = (mode, argv = ['--brief', brief, '--cwd', work], extra) =>
  runCodexJob(argv, { env: env(mode, extra), roots: [root], write: () => {} });
const code = (promise) =>
  promise.then(
    () => null,
    (e) => e.code,
  );

test('success: brief on stdin, flags passed, effort defaults to low, result beside the brief, CODEX_HOME set', async () => {
  const { result } = await go('ok', ['--brief', brief, '--cwd', work, '--model', 'm1'], {
    MARGO_CODEX_HOME: 'C:\\Home\\.codex',
  });
  assert.equal(result, `${brief}.result.md`);
  assert.equal(readFileSync(result, 'utf8').trim(), 'built it');
  const seen = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1));
  assert.equal(seen.input, '# Build the thing\n');
  assert.equal(seen.home, 'C:\\Home\\.codex');
  for (const flag of ['exec', '--skip-git-repo-check', '--full-auto', 'model_reasoning_effort=low', '-m', 'm1'])
    assert.ok(seen.argv.includes(flag), flag);
  assert.equal(seen.argv.at(-1), '-');
});

test('fails closed: no binary, no brief, not logged in, non-zero exit, empty result, bad folder or effort', async () => {
  assert.equal(
    await code(
      runCodexJob(['--brief', brief, '--cwd', work], {
        env: { ...process.env, MARGO_CODEX: join(root, 'none.mjs') },
        roots: [root],
      }),
    ),
    EXIT.noCodex,
  );
  assert.equal(await code(go('ok', ['--brief', join(root, 'gone.md'), '--cwd', work])), EXIT.noBrief);
  assert.equal(await code(go('loggedout')), EXIT.notLoggedIn);
  assert.equal(await code(go('fail')), EXIT.failed);
  assert.equal(await code(go('empty')), EXIT.emptyResult);
  assert.equal(await code(go('ok', ['--brief', brief, '--cwd', root + '-elsewhere'])), EXIT.usage, 'outside the roots');
  assert.equal(await code(go('ok', ['--brief', brief, '--cwd', join(root, '..')])), EXIT.usage, 'a parent of the root');
  assert.equal(await code(go('ok', ['--brief', brief, '--cwd', work, '--effort', 'xhigh'])), EXIT.usage);
});
