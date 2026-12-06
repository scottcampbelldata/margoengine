// The render runner recovers from an interruption with no one stepping in (Scott, 2026-12-02): a runner killed mid-job
// is restarted and the interrupted job runs again, once per interruption; completed jobs are never redone; a job that
// failed by itself is not retried; a job whose dependency failed is NOT RUN; a job whose output is already current is
// done by verified reuse, never overwritten. A real runner process (tools/shot/queue.mjs run) is killed in the first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MAX_INTERRUPTIONS, recoverInterrupted, runQueue, writeJob } from '../tools/shot/queue.mjs';
import { hashInputs, toolStamp } from '../tools/shot/film.mjs';

const repo = resolve(import.meta.dirname, '..');
const job = (args, extra = {}) => ({
  format: 'margo-shot-job',
  version: 1,
  script: 'tools/shot/test/queue-work.mjs',
  args,
  ...extra,
});
const starts = (log) =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('start'))
    : [];
const until = async (check, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 100));
  }
};
const quiet = { log: () => {}, parentAlive: () => true, codeStamp: () => 'same' };

test('a runner killed mid-job: the job runs again once on restart, completed jobs are kept, nothing is redone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-recover-')),
    queue = join(root, 'queue'),
    log = join(root, 'runs.log');
  try {
    writeJob(queue, job([log, join(root, 'a.out'), '0']), { name: '1-a.json' });
    writeJob(queue, job([log, join(root, 'b.out'), '60000']), { name: '2-b.json' });
    const runner = spawn(process.execPath, ['tools/shot/queue.mjs', 'run', '--queue', queue], {
      cwd: repo,
      stdio: 'ignore',
    });
    await until(() => starts(log).length === 2); // a done, b started
    // The runner and its job die together, as when the PC goes down.
    if (process.platform === 'win32')
      execFileSync('taskkill', ['/T', '/F', '/PID', String(runner.pid)], { stdio: 'ignore' });
    else process.kill(runner.pid, 'SIGKILL');
    await new Promise((r) => runner.once('exit', r));
    assert.deepEqual(readdirSync(join(queue, 'running')), ['2-b.json'], 'the interrupted job is left in running/');
    const doneBefore = readFileSync(join(queue, 'done', '1-a.json'), 'utf8');
    // The restarted runner finds b interrupted and runs it once more (quickly this time); a is not redone.
    writeFileSync(join(queue, 'running', '2-b.json'), JSON.stringify(job([log, join(root, 'b.out'), '0']), null, 2));
    await runQueue({ queue, repo, ...quiet });
    assert.equal(readFileSync(join(queue, 'done', '1-a.json'), 'utf8'), doneBefore, 'completed work untouched');
    assert.equal(JSON.parse(readFileSync(join(queue, 'done', '2-b.json'), 'utf8')).job.interrupted, 1);
    assert.equal(readFileSync(join(root, 'b.out'), 'utf8'), 'made');
    assert.equal(starts(log).length, 3, 'a once, b twice: once interrupted, once to its end');
    // The same job again under a done job's name is dropped, not redone.
    writeJob(queue, job([log, join(root, 'a.out'), '0']), { name: '1-a.json' });
    await runQueue({ queue, repo, ...quiet });
    assert.equal(starts(log).length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a job that fails by itself is not retried; its dependents are NOT RUN, down the chain', async () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-recover-')),
    queue = join(root, 'queue'),
    log = join(root, 'runs.log');
  try {
    writeJob(queue, job([log, join(root, 'ch4.out'), '0', '--fail']), { name: '1-chapter.json' });
    writeJob(queue, job([log, join(root, 'sheet.out'), '0'], { after: ['1-chapter'] }), { name: '2-sheet.json' });
    writeJob(queue, job([log, join(root, 'nas.out'), '0'], { after: ['2-sheet.json'] }), { name: '3-nas.json' });
    writeJob(queue, job([log, join(root, 'other.out'), '0'], { after: ['9-never'] }), { name: '4-other.json' });
    writeJob(queue, job([log, join(root, 'free.out'), '0']), { name: '5-free.json' });
    await runQueue({ queue, repo, ...quiet });
    await runQueue({ queue, repo, ...quiet });
    assert.ok(existsSync(join(queue, 'failed', '1-chapter.json')));
    assert.deepEqual(JSON.parse(readFileSync(join(queue, 'notrun', '2-sheet.json'), 'utf8')).blockedBy, ['1-chapter']);
    assert.deepEqual(JSON.parse(readFileSync(join(queue, 'notrun', '3-nas.json'), 'utf8')).blockedBy, ['2-sheet.json']);
    assert.match(
      JSON.parse(readFileSync(join(queue, 'notrun', '4-other.json'), 'utf8')).blockedBy[0],
      /never submitted/,
    );
    assert.ok(existsSync(join(queue, 'done', '5-free.json')), 'an independent job still runs');
    assert.equal(starts(log).length, 2, 'the failed job ran once, its dependents never, the free one once');
    assert.ok(!existsSync(join(root, 'sheet.out')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a dependent waits for its dependency to finish, then runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-recover-')),
    queue = join(root, 'queue'),
    log = join(root, 'runs.log');
  try {
    // Queued in the other order: the dependent's name sorts first.
    writeJob(queue, job([log, join(root, 'sheet.out'), '0'], { after: ['2-chapter'] }), { name: '1-sheet.json' });
    writeJob(queue, job([log, join(root, 'ch.out'), '0']), { name: '2-chapter.json' });
    await runQueue({ queue, repo, ...quiet });
    await runQueue({ queue, repo, ...quiet });
    assert.ok(existsSync(join(queue, 'done', '2-chapter.json')) && existsSync(join(queue, 'done', '1-sheet.json')));
    assert.deepEqual(starts(log), [`start ${join(root, 'ch.out')}`, `start ${join(root, 'sheet.out')}`]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('interrupted again and again, a job fails as interrupted instead of looping', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-recover-')),
    queue = join(root, 'queue');
  try {
    mkdirSync(join(queue, 'running'), { recursive: true });
    writeFileSync(
      join(queue, 'running', 'x.json'),
      JSON.stringify(job(['a', 'b'], { interrupted: MAX_INTERRUPTIONS })),
    );
    assert.deepEqual(recoverInterrupted(queue), []);
    assert.match(JSON.parse(readFileSync(join(queue, 'failed', 'x.json'), 'utf8')).error, /interrupted 3 times/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a job whose output is already current under its baseline is done by verified reuse, never run or overwritten', async () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-recover-')),
    queue = join(root, 'queue'),
    log = join(root, 'runs.log'),
    out = join(root, 'footage.mp4');
  try {
    writeFileSync(out, 'verified footage');
    const tool = toolStamp(join(repo, 'tools', 'shot'));
    writeFileSync(
      `${out}.inputs.json`,
      JSON.stringify({ id: 'footage', inputs: hashInputs(['/tools/shot/test/queue-work.mjs'], { root: repo }), tool }),
    );
    writeJob(queue, job([log, out, '0'], { output: out }), { name: '1-footage.json' });
    await runQueue({ queue, repo, ...quiet });
    assert.match(JSON.parse(readFileSync(join(queue, 'done', '1-footage.json'), 'utf8')).skipped, /verified reuse/);
    assert.equal(readFileSync(out, 'utf8'), 'verified footage');
    assert.equal(starts(log).length, 0);
    // A stale record (another input) runs the job.
    writeFileSync(
      `${out}.inputs.json`,
      JSON.stringify({ id: 'footage', inputs: { '/tools/shot/test/queue-work.mjs': 'old' }, tool }),
    );
    writeJob(queue, job([log, out, '0'], { output: out }), { name: '2-footage.json' });
    await runQueue({ queue, repo, ...quiet });
    assert.equal(starts(log).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
