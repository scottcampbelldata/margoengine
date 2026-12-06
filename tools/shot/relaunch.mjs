// A render's browser relaunches (KB-SHOT-RELAUNCH1, KB-SHOT-RELAUNCH2): a browser that got no GPU or lost it is closed
// and a new one opened, and every close waits until the kernel has finished tearing the old browser's processes down
// before the next browser opens.
//
// Why the wait. Closing a browser ends its processes at once, but Windows frees a process (its handle table, address
// space and the GPU driver's share of both) only when the kernel has torn it down: 65 ms to over 30 s on the dev PC
// (scripts/support/browser-host.mjs). A Chromium GPU process that drew a long shot was still being torn down when the
// next shot's browser opened, and in Windows session 0 that browser got no WebGPU adapter; withRelaunch's three tries,
// 30 s apart, all fell inside the same teardown (2026-12-01, Last Train full-3 then full-4: three refusals in three,
// twice), while a new node process a minute later got the RTX A6000 every time. Kept out of render.mjs, whose bytes
// are in the shot tool's stamp, so a change here leaves every cached shot current.
import { browserProcessIds } from '../../scripts/lib/browser.mjs';
import { waitSignaled } from '../../scripts/support/shutdown.mjs';

/** How many times a render opens a new browser after one got no GPU or lost it, and how long it waits first. */
export const RELAUNCHES = 3;
export const RELAUNCH_WAIT_MS = 30_000;
/** How long a close waits for the kernel to finish with the closed browser's processes (the browser host's REAP_MS). */
export const REAP_WAIT_MS = 120_000;

/**
 * The code of a failure a new browser recovers from, or null: `no-webgpu-adapter` (scripts/browser.js: the browser's
 * GPU process gave no adapter, as a launch in Windows session 0 now and then does, docs/known-bugs.md) or
 * `gpu-device-lost` (the page's device was lost mid-render; shotStep stops before a black or half-drawn frame is kept).
 */
export function relaunchCode(error) {
  if (error?.code === 'no-webgpu-adapter') return 'no-webgpu-adapter';
  if (error?.code === 'gpu-device-lost' || /gpu-device-lost/.test(error?.message ?? '')) return 'gpu-device-lost';
  return null;
}

/**
 * Runs `run`; when it fails with a relaunch code (relaunchCode) it closes the browser (`close`, which waits for its
 * teardown: closeAndReap), waits `wait` ms and runs again, at most `limit` times, saying so through `log`. A render's
 * progress file lets the next run go on where this one stopped. Any other failure, and the last of the coded ones, is
 * thrown as it came, the code on it.
 */
export async function withRelaunch({ run, close, log = () => {}, limit = RELAUNCHES, wait = RELAUNCH_WAIT_MS }) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const code = relaunchCode(error);
      if (!code || attempt >= limit) throw code && !error.code ? Object.assign(error, { code }) : error;
      log(
        `${code}: ${error.message.split(/\r?\n/)[0]}; a new browser in ${wait / 1000} s (${attempt + 1} of ${limit})`,
      );
      await close();
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/**
 * Waits up to `waitMs` until every process of `pids` that started before `sinceMs` is gone, and resolves to those still
 * there. On Windows that is the process object signalled (the kernel has finished with it, waitSignaled), not just its
 * exit code set; elsewhere the pid no longer answers.
 */
export async function reapTree(
  pids,
  waitMs = REAP_WAIT_MS,
  { sinceMs = Date.now(), signaled = waitSignaled, platform = process.platform } = {},
) {
  if (!pids.length) return [];
  if (platform === 'win32') return signaled(pids, waitMs, sinceMs);
  const end = Date.now() + waitMs;
  let left = pids.filter(alive);
  while (left.length && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    left = left.filter(alive);
  }
  return left;
}

/**
 * Closes a browser that scripts/browser.js `openBrowser` opened and waits until its whole process tree (the browser,
 * its GPU and utility processes, listed by CDP before the close) has been torn down, so the next browser opens on a
 * GPU the old one has let go. Resolves to the pids still there after `REAP_WAIT_MS`, which `log` names.
 */
export async function closeAndReap(
  opened,
  {
    list = (o) => browserProcessIds(o.page?.context().browser()),
    reap = reapTree,
    log = () => {},
    waitMs = REAP_WAIT_MS,
  } = {},
) {
  if (!opened) return [];
  const pids = await list(opened),
    sinceMs = Date.now();
  await opened.close();
  const left = await reap(pids, waitMs, { sinceMs });
  if (left.length)
    log(`browser processes ${left.join(', ')} were still being torn down ${waitMs / 1000} s after the close`);
  return left;
}
