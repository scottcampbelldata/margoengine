// KB-SHOT-RELAUNCH1: a render on the dev PC over SSH (Windows session 0) now and then got a browser with no WebGPU
// adapter, and a page whose GPU device was lost mid-render went on drawing black or half-drawn frames. A lost device now
// stops the frame step with gpu-device-lost, and the render goes on in a new browser from its saved progress
// (withRelaunch), for that and for no-webgpu-adapter, a bounded number of times; any other failure stands.
import test, { beforeEach, afterEach } from 'node:test';
// These driver unit tests use a stand-in page. Physical-frame tests exercise the actual world.
beforeEach(() => {
  globalThis.__margoCheckPhysicalFrame = () => 1;
});
afterEach(() => {
  delete globalThis.__margoCheckPhysicalFrame;
});
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { relaunchCode, shotStep, withRelaunch } from '../tools/shot/render.mjs';
import { closeAndReap, reapTree } from '../tools/shot/relaunch.mjs';

const adapterless = () =>
  Object.assign(new Error('no-webgpu-adapter (windows-session-0): no adapter'), { code: 'no-webgpu-adapter' });

test('relaunchCode names the failures a new browser recovers from, and nothing else', () => {
  assert.equal(relaunchCode(adapterless()), 'no-webgpu-adapter');
  assert.equal(
    relaunchCode(new Error('page.evaluate: Error: gpu-device-lost: the device was lost')),
    'gpu-device-lost',
  );
  assert.equal(relaunchCode(new Error('the canvas is 10 x 10')), null);
  assert.equal(relaunchCode(undefined), null);
});

test('withRelaunch closes the browser and runs again after a coded failure, up to its limit; others fail at once', async () => {
  const calls = [];
  let fails = 2;
  const result = await withRelaunch({
    run: async () => {
      calls.push('run');
      if (fails-- > 0) throw adapterless();
      return 'frames';
    },
    close: async () => calls.push('close'),
    log: (line) => calls.push(line.split(':')[0]),
    wait: 0,
  });
  assert.equal(result, 'frames');
  assert.deepEqual(calls, ['run', 'no-webgpu-adapter', 'close', 'run', 'no-webgpu-adapter', 'close', 'run']);

  let runs = 0;
  await assert.rejects(
    withRelaunch({
      run: async () => {
        runs++;
        throw new Error('gpu-device-lost: lost');
      },
      close: async () => {},
      limit: 2,
      wait: 0,
    }),
    (error) => error.code === 'gpu-device-lost',
  );
  assert.equal(runs, 3, 'the first run and two relaunches');

  runs = 0;
  await assert.rejects(
    withRelaunch({
      run: async () => {
        runs++;
        throw new TypeError('a bad shot file');
      },
      close: async () => assert.fail('no relaunch for an ordinary failure'),
      wait: 0,
    }),
    TypeError,
  );
  assert.equal(runs, 1);
});

test('shotStep stops with gpu-device-lost once the page has lost a GPU device, before the frame is kept', async () => {
  let captured = false;
  globalThis.__margoShot = {
    queued: 1,
    lost: ['Device was lost (the GPU process crashed)'],
    get: () => undefined,
    frame: () => true,
    capture: async () => {
      captured = true;
      return { size: [4, 4], via: 'gpu', render: [4, 4], done: false };
    },
    settle: async () => {},
  };
  try {
    await assert.rejects(
      shotStep({
        subs: [{ time: { ms: 10, seconds: 0 } }, { time: { ms: 20, seconds: 0.01 } }],
        kept: 0,
        canvas: 'canvas',
      }),
      /gpu-device-lost: .*GPU process crashed/,
    );
    assert.ok(captured, 'the first sub-frame ran before the loss was seen');
  } finally {
    delete globalThis.__margoShot;
  }
});

// KB-SHOT-RELAUNCH2: after a long shot, every in-process relaunch in session 0 got no adapter while a new process got
// one: the closed browser's GPU process was still being torn down by the kernel when the next browser opened. A close
// now lists the browser's processes first and waits until each is gone (closeAndReap, reapTree).

test('closeAndReap lists the browser tree, closes it, and returns only once the tree is torn down', async () => {
  const calls = [];
  let reaped = false;
  const left = await closeAndReap(
    { close: async () => calls.push('close') },
    {
      list: async () => (calls.push('list'), [101, 202]),
      reap: async (pids, waitMs, { sinceMs }) => {
        calls.push(`reap ${pids.join(',')}`);
        assert.ok(sinceMs <= Date.now());
        await new Promise((resolve) => setTimeout(resolve, 50));
        reaped = true;
        return [202];
      },
      log: (line) => calls.push(line),
      waitMs: 1000,
    },
  );
  assert.ok(reaped, 'the close waits for the teardown');
  assert.deepEqual(left, [202]);
  assert.deepEqual(calls, [
    'list',
    'close',
    'reap 101,202',
    'browser processes 202 were still being torn down 1 s after the close',
  ]);
  assert.deepEqual(await closeAndReap(undefined), []);
});

test('reapTree waits for a process to be gone, and names one still running when its time is up', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  await new Promise((resolve) => child.once('spawn', resolve));
  const since = Date.now() + 1000;
  try {
    assert.deepEqual(await reapTree([child.pid], 300, { sinceMs: since }), [child.pid]);
  } finally {
    child.kill();
  }
  assert.deepEqual(await reapTree([child.pid], 20_000, { sinceMs: since }), []);
  assert.deepEqual(await reapTree([], 20_000), []);
});

// KB-SHOT-STALERESUME1: a render resumed from saved progress whenever its shot file matched, so Last Train's chapter 4,
// stopped mid-render on 2026-12-01 and rendered again on a newer commit, kept 2,403 frames the old code drew. The
// progress key now holds the code: the runner's baseline, or the commit of a clean checkout.
import { codeIdentity } from '../tools/shot/render.mjs';

test('a render resumes only on the code that drew its frames', () => {
  assert.equal(codeIdentity({ env: { MARGO_BASELINE: 'abc1234' } }), 'baseline abc1234');
  const git = (head, dirty) => (cmd, args) =>
    args[0] === 'rev-parse' ? { status: 0, stdout: `${head}\n` } : { status: 0, stdout: dirty };
  assert.equal(codeIdentity({ env: {}, run: git('1111', '') }), 'commit 1111');
  assert.notEqual(codeIdentity({ env: {}, run: git('1111', '') }), codeIdentity({ env: {}, run: git('2222', '') }));
  const dirty = codeIdentity({ env: {}, run: git('1111', ' M a.js\n') });
  assert.match(dirty, /^dirty /);
  assert.equal(
    codeIdentity({ env: {}, run: git('1111', ' M a.js\n') }),
    dirty,
    'the same process keeps its key, so a relaunch resumes',
  );
});
