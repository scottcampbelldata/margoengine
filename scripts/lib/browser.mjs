import { chromium, firefox, webkit } from '@playwright/test';
import { gpuAdapterArg } from './gpu-adapter.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { closeAll, endTree, traceShutdown, SHUTDOWN_BUDGET_MS, SHUTDOWN_STEPS } from '../support/shutdown.mjs';
import { HOST_LOG, HOST_PATH, REAP_MS } from '../support/browser-host.mjs';
import { firefoxContextMedia, firefoxMediaPrefs } from '../support/media.js';

/** The browser host (startHost) of each browser this module launched. */
const ownedHosts = new WeakMap();

/**
 * Which browser the repository's browser checks drive, and how it is launched, in one place.
 *
 *   MARGO_BROWSER=edge|chrome|chromium|firefox|firefox-native|webkit   default: edge on Windows (the long-standing behaviour), chromium
 *                                                elsewhere (Playwright's own build, so a Linux server needs no Edge)
 *   --browser=<name> on a suite's command line   same values; the legacy names msedge and bundled still work
 *   BROWSER_CHANNEL=msedge|chrome|bundled        older spelling, used when MARGO_BROWSER is not set
 *   BROWSER_EXECUTABLE=<path>                    launch this binary instead of the named browser's install (Chromium
 *                                                family and Firefox)
 *   MARGO_GPU=default|nvidia|amd|intel           which GPU on a Windows PC with two (see gpu-adapter.mjs); unset picks the
 *                                                hardware adapter with the most video memory, default adds no flag
 *   MARGO_GPU_LUID=high,low                      use exactly this adapter (decimal)
 *   MARGO_SOFTWARE_GPU=1                         use SwiftShader (a software WebGPU adapter) on a machine without a
 *                                                real GPU; slow, and its pixels differ from a real GPU's
 *
 * firefox-native is the Firefox Mozilla ships (an install, or BROWSER_EXECUTABLE), driven over WebDriver BiDi through
 * Playwright's 'moz-firefox' channel: Playwright's own build carries a patched protocol a shipped Firefox lacks, so a
 * shipped Firefox cannot start on the plain firefox route. It gets the same prefs and headed rule as below.
 * Firefox is Playwright's own Firefox build. Its WebGPU is off by default and blocklisted on many GPUs, so it is launched
 * with FIREFOX_WEBGPU_PREFS, and headed for a step that needs WebGPU: headless, it answers requestAdapter() with null
 * ("WebGPU is disabled by blocklist") whatever the prefs say. A forced-compatibility run (MARGO_COMPAT=1) runs too.
 * webkit is Playwright's own WebKit build, which has WebGPU on macOS. It is not Safari: Safari needs safaridriver.
 */

const ALIASES = {
  edge: 'edge',
  msedge: 'edge',
  chrome: 'chrome',
  chromium: 'chromium',
  bundled: 'chromium',
  firefox: 'firefox',
  'firefox-native': 'firefox-native',
  webkit: 'webkit',
};

/** The WebGPU switch a Chromium-family browser needs where WebGPU is not already on. */
const WEBGPU_ARGS = ['--enable-unsafe-webgpu'];
const LINUX_ARGS = ['--enable-features=Vulkan', '--use-angle=vulkan'];
/** macOS: Playwright's headless shell otherwise gets SwiftShader (software); ANGLE on Metal gives the real GPU. */
const DARWIN_ARGS = ['--use-angle=metal'];
/** SwiftShader as the WebGPU adapter (the switches scripts/screenshot-example.mjs already used). */
const SOFTWARE_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-unsafe-swiftshader',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--use-webgpu-adapter=swiftshader',
];

/**
 * Picks the browser. `name` overrides the environment (an explicit call such as `openBrowser({ channel: 'chrome' })`).
 * Throws a TypeError naming the accepted values for an unknown name.
 * @returns {{ name: 'edge'|'chrome'|'chromium'|'firefox'|'webkit', engine: 'chromium'|'firefox'|'webkit', channel: string|undefined,
 *   executablePath: string|undefined, webgpu: boolean, chooseGpu: boolean, env: object, software: boolean, explicit: boolean, platform: string }}
 */
export function resolveBrowser({ name, env = process.env, platform = process.platform, argv = process.argv } = {}) {
  const flag = argv.find((a) => a.startsWith('--browser='))?.slice('--browser='.length),
    requested = name ?? flag ?? env.MARGO_BROWSER ?? env.BROWSER_CHANNEL,
    wanted = String(requested ?? '')
      .trim()
      .toLowerCase(),
    explicit = wanted !== '',
    key = explicit ? wanted : platform === 'win32' ? 'edge' : 'chromium';
  if (!(key in ALIASES))
    throw new TypeError(
      `Unknown browser "${requested}"; set MARGO_BROWSER to one of ${[...new Set(Object.values(ALIASES))].join(', ')}`,
    );
  const picked = ALIASES[key],
    engine =
      picked === 'firefox' || picked === 'firefox-native' ? 'firefox' : picked === 'webkit' ? picked : 'chromium';
  return {
    name: picked,
    engine,
    channel:
      picked === 'edge'
        ? 'msedge'
        : picked === 'chrome'
          ? 'chrome'
          : picked === 'firefox-native'
            ? 'moz-firefox'
            : undefined,
    executablePath: env.BROWSER_EXECUTABLE || undefined,
    webgpu: true,
    chooseGpu: engine === 'chromium' && platform === 'win32',
    env,
    software: env.MARGO_SOFTWARE_GPU === '1' || env.MARGO_SOFTWARE_GPU === 'true',
    explicit,
    platform,
  };
}

/** Command-line switches for the browser: WebGPU on where it is not on already, SwiftShader when asked for, then `extra`. */
export function launchArgs(browser, extra = [], { webgpu = true, gpu = gpuAdapterArg } = {}) {
  if (browser.engine !== 'chromium') return [];
  const args = [];
  if (!webgpu) return [...extra];
  if (browser.software) args.push(...SOFTWARE_ARGS);
  else if (browser.platform !== 'win32' || browser.name !== 'edge') {
    args.push(...WEBGPU_ARGS);
    if (browser.platform === 'linux') args.push(...LINUX_ARGS);
    if (browser.platform === 'darwin') args.push(...DARWIN_ARGS);
  }
  if (browser.chooseGpu && !browser.software) {
    const arg = gpu({ env: browser.env });
    if (arg) args.push(arg);
  }
  return [...new Set([...args, ...extra])];
}

/**
 * The reason a GPU check must not run on the adapter the browser gave it, or null. A software or fallback adapter
 * (SwiftShader) is refused unless software was asked for (MARGO_SOFTWARE_GPU=1). `adapter` is the probe's `hardware.webgpu`.
 */
export function softwareAdapterReason(browser, adapter, { args = [] } = {}) {
  // Asked for on purpose: MARGO_SOFTWARE_GPU=1, or a launch argument that names the SwiftShader adapter (the Windows
  // runners in .github/workflows/browser.yml pass one through BROWSER_ARGS).
  if (browser.software || args.includes('--use-webgpu-adapter=swiftshader') || !adapter) return null;
  const soft =
    adapter.fallback === true || /swiftshader/i.test(`${adapter.architecture ?? ''} ${adapter.description ?? ''}`);
  if (!soft) return null;
  return `WebGPU adapter is a software one (${JSON.stringify(adapter)}) on ${browser.platform}; this check needs a real GPU. Fix the browser launch, or set MARGO_SOFTWARE_GPU=1 to run on SwiftShader on purpose`;
}

/**
 * The reason a step cannot run in this browser, or null. `needs` is 'webgpu' (default), 'chromium' (Chromium-only
 * Playwright features such as page.pdf) or 'none'.
 */
export function unsupportedReason(browser, needs = 'webgpu') {
  if (needs === 'webgpu' && !browser.webgpu) return `no WebGPU in ${browser.name}`;
  if (needs === 'chromium' && browser.engine !== 'chromium') return `needs a Chromium browser, not ${browser.name}`;
  return null;
}

/**
 * Prints "<suite>: skipped: <reason>" and ends the process with exit code 0. A skip is loud, never a silent pass:
 * the line names the browser and the reason, and the suite's own pass message is never printed.
 */
export function skipSuite(
  reason,
  { suite = process.argv[1]?.split(/[\\/]/).pop() ?? 'suite', out = console.log, exit = process.exit } = {},
) {
  out(`${suite}: skipped: ${reason}`);
  return exit(0);
}

/** The browser's name for reports, in the spelling the records always used: "msedge", "chrome", "chromium" or "firefox". */
export function browserLabel(options) {
  const browser = resolveBrowser(options);
  return browser.channel ?? browser.name;
}

/**
 * Launch options (channel, executablePath, args) for a Chromium `launch()` the caller makes with its own Playwright
 * copy, for example one installed in a throwaway fixture project. Skips the suite like {@link launchBrowser} when the
 * browser is not Chromium-based. `webgpu: false` leaves the WebGPU switches out.
 */
export function chromiumLaunchOptions({
  name,
  args = [],
  webgpu = true,
  env,
  platform,
  argv,
  files = nodeFiles,
  ...options
} = {}) {
  const browser = resolveBrowser({ name, env, platform, argv }),
    reason = unsupportedReason(browser, 'chromium');
  if (reason) return skipSuite(reason);
  // A Windows channel starts from its version folder, as launchBrowser starts it (channelExecutable, KB-C34i).
  const executablePath =
    browser.executablePath ??
    options.executablePath ??
    (browser.channel ? channelExecutable(browser, browser.channel, { files }) : undefined);
  return {
    ...options,
    args: launchArgs(browser, args, { webgpu }),
    ...(browser.channel ? { channel: browser.channel } : {}),
    ...(executablePath ? { executablePath } : {}),
  };
}

/**
 * Ends a Chromium-family browser's processes. Its own shutdown runs on low-priority threads, which a busy machine starves:
 * 68 to 146 s beside CPU hogs, past the shared budget, against 7 to 17 s for this. A suite's browser has a throwaway
 * profile, so nothing is lost by not waiting for it. Firefox has no such route and closes the ordinary way. Playwright only
 * finishes a context's videos and traces in `context.close()`, so a suite that records them closes that first, as it must.
 */
async function endChromium(browser, end) {
  if (browser.browserType?.().name() !== 'chromium' || !browser.isConnected()) return;
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  await end(processInfo.find((process) => process.type === 'browser').id);
}

/** How long an owned browser may take to list its processes at close before the helper route ends its tree instead. */
export const LIST_PROCESSES_MS = 5_000;

/** The pids Chromium lists for itself (browser, renderers, GPU, utilities) over CDP. */
async function chromiumPids(browser) {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  return processInfo.map((process) => process.id);
}

async function listOwnedPids(browser, listMs) {
  let timer;
  const listed = await Promise.race([
    typeof browser?.newBrowserCDPSession === 'function' ? chromiumPids(browser).catch(() => null) : null,
    new Promise((resolve) => (timer = setTimeout(resolve, listMs, null))),
  ]);
  clearTimeout(timer);
  return listed;
}

/**
 * Every process of a Chromium this module launched: the browser (its host's pid) and the processes CDP lists for it
 * (SystemInfo.getProcessInfo: the GPU, network and renderer processes), read before it is closed, so a caller can wait
 * until the kernel has finished with all of them before it opens the next browser (tools/shot/relaunch.mjs
 * closeAndReap, KB-SHOT-RELAUNCH2). [] for another engine, a closed browser or a listing that does not answer in time.
 */
export async function browserProcessIds(browser, listMs = LIST_PROCESSES_MS) {
  if (!browser) return [];
  const listed = await listOwnedPids(browser, listMs);
  return [...new Set([ownedHosts.get(browser)?.pid, ...(listed ?? [])])].filter(
    (pid) => Number.isInteger(pid) && pid > 0,
  );
}

/**
 * How long a close waits for the host's word that the ended processes are gone before it moves on without it. Not a
 * budget: nothing fails when it runs out. The host keeps waiting (`REAP_MS`) and records any survivor in `HOST_LOG`.
 * Measured exits after `TerminateProcess` on the workstation: 65 ms to 1.2 s beside the batches, 8.7 s beside `verify`.
 */
export const TEARDOWN_GRACE_MS = 2_000;

/**
 * The hard limit on closing a browser this module launched under a host (KB-P3h). Past it the close kills the host's
 * whole process tree (the host, the browser and everything under them: the own-tree kill on Windows, the process groups
 * elsewhere), releases the host and fails with `SHUTDOWN_TIMEOUT` and `killed`, so a close that cannot finish never holds
 * its suite past the limit. Sized from measurement: a close took 0.25 s alone and
 * 0.28 to 2.03 s beside two GPU suites and ten CPU hogs (nodes-browser, 2026-11-15); its own bounded waits add up to
 * about 7 s (the 5,000 ms listing, the 2,000 ms grace and two acknowledgements of a few ms). On Windows the end's
 * acknowledgement also waits for the listed children's kill (KB-HOST-KILLLATE1): Windows PowerShell's start, 0.6 s
 * alone and up to about 4 s on the loaded laptop, bounded at 10 s by `waitSignaled`'s own limit, so the worst case is
 * 17 s, still inside the limit. It leaves `CLOSE_KILL_MS` inside the shared 30,000 ms budget for the kill.
 */
export const CLOSE_LIMIT_MS = 20_000;

/** How long the kill at `CLOSE_LIMIT_MS` waits for the killed processes to be gone before the close fails anyway. */
export const CLOSE_KILL_MS = 8_000;

/** Where the close limit and its kill are documented: the help link of the error it throws. */
export const CLOSE_LIMIT_HELP = 'docs/limits.md#browser-close-limit';

/** Kills each of `pids` and its tree; resolves to the ones still running after `waitMs`. */
async function killTrees(pids, waitMs) {
  const left = await Promise.all(pids.map((pid) => endTree(pid, { waitMs, settle: null })));
  return [...new Set(left.flat())];
}

/**
 * Starts a browser host (scripts/support/browser-host.mjs) with Playwright's launch `settings` and resolves once it
 * reports the server's endpoint. The host owns every wait on the browser process (its handle, pipes, WebSocket server
 * and temporary profile), so this process never waits on the kernel's teardown of a browser it has ended; see the
 * host for the measurements. Resolves to `{ pid, wsEndpoint, process, end(children), finished(), release() }`:
 * `end` tells the host to end the browser and its listed `children` (`null`: the whole tree by helper program) and
 * resolves once each has been told to; `finished` resolves to the host's result (`survivors`); `release` lets this
 * process end without the host. A host that ends before it answers rejects with code `HOST_GONE`.
 */
export async function startHost(settings, { spawnProcess = spawn, hostPath = HOST_PATH, env = process.env } = {}) {
  const child = spawnProcess(process.execPath, [hostPath, JSON.stringify(settings)], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
    env,
  });
  // Lines the host sent before anyone asked for them (its result can arrive while the close still awaits Playwright's
  // own close beside end()): kept in order, so a later next() reads them even after the host has ended.
  const waiting = [],
    unread = [];
  let gone = null,
    released = false;
  const next = () =>
    new Promise((resolve, reject) => {
      if (unread.length) resolve(unread.shift());
      else if (gone) reject(gone);
      else if (released) resolve(null);
      else waiting.push({ resolve, reject });
    });
  const fail = (reason) => {
    gone = reason;
    for (const waiter of waiting.splice(0)) waiter.reject(reason);
  };
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const waiter = waiting.shift();
    if (waiter) waiter.resolve(message);
    else unread.push(message);
  });
  // A host that is gone has ended its stdout; its process 'exit' can arrive before its last line has been read.
  let ended = null;
  child.once('exit', (code, signal) => (ended = signal ?? code));
  lines.once('close', () => {
    if (!released)
      fail(
        Object.assign(new Error(`browser host ${child.pid} ended (${ended ?? 'stdout closed'}) before it answered`), {
          code: 'HOST_GONE',
        }),
      );
  });
  child.once('error', (error) => fail(error));
  const release = () => {
    released = true;
    for (const waiter of waiting.splice(0)) waiter.resolve(null);
    lines.close();
    child.stdin.destroy();
    child.stdout.destroy();
    child.unref();
  };
  let ready;
  try {
    ready = await next();
  } catch (error) {
    release();
    throw error;
  }
  if (!ready?.ready) {
    release();
    throw new Error(ready?.error ?? 'browser host answered without an endpoint');
  }
  return {
    pid: ready.pid,
    wsEndpoint: ready.wsEndpoint,
    process: child,
    async end(children, listedAt) {
      // A host that has already exited cannot be written to: say so, instead of a bare `write EPIPE` (KB-NA1b).
      if (
        gone ||
        child.exitCode !== null ||
        child.signalCode !== null ||
        child.stdin.destroyed ||
        !child.stdin.writable
      )
        throw Object.assign(
          new Error(
            `browser host ${child.pid} had already exited before the end request (${child.signalCode ?? child.exitCode ?? 'stdin closed'})`,
          ),
          { code: 'HOST_GONE' },
        );
      child.stdin.write(`${JSON.stringify({ end: true, children, listedAt })}\n`);
      const answer = await next();
      if (!answer?.terminated)
        throw new Error(`browser host ${child.pid} did not acknowledge the end: ${JSON.stringify(answer)}`);
      return answer.terminated;
    },
    finished: next,
    release,
  };
}

/**
 * The process of a browser this process launched itself, which Playwright's in-process server holds (the handle its own
 * `ElectronApplication.process()` reads the same way), or undefined for a browser only connected to. Read right after
 * the launch: a disconnected browser has no server object to ask.
 */
export function launchedProcess(browser) {
  return browser?._connection?.toImpl?.(browser)?.options?.browserProcess?.process;
}

/**
 * Makes `browser.close()` a bounded teardown (bug 70): it throws `SHUTDOWN_TIMEOUT` naming the step still open if the
 * close has not finished within the shared budget (scripts/support/shutdown.mjs), instead of leaving a suite that has
 * passed every assertion hanging on its cleanup. A Chromium-family browser's processes are ended first (see
 * `endChromium`); one this module launched (`launchBrowser`) is ended through its host (`startHost`): the processes
 * Chromium lists are read while the client is still connected, the host ends them all and acknowledges, the client
 * disconnects, and the kernel's teardown of the ended processes is waited for only up to `graceMs`. Past that the
 * host carries on alone (it records a survivor after `REAP_MS`) and the suite moves on: a browser process the kernel
 * is still tearing down after `TerminateProcess` can hold nothing of the suite's any more.
 *
 * A hosted close has a hard limit, `budgetMs` (default `CLOSE_LIMIT_MS`): a close still open then (a host that never
 * acknowledges, a client close that never returns) kills the host's process tree with `kill` (default: `endTree` on the
 * host and on the browser, waiting up to `killMs`), releases the host, and throws `SHUTDOWN_TIMEOUT` with `open` (the
 * steps still open), `killed` (the pids it killed) and `survivors` (any still running after `killMs`). Before KB-P3h
 * the budget threw but left the host and its browser running and the host's pipes referenced, so a caller that went on
 * after the error (scripts/visual-regression.js does) could never exit: the host waits for an end request that never
 * comes, and the suite waits for the host.
 *
 * A browser launched without a host (Firefox, WebKit) closes the ordinary way. One still closing when the budget runs
 * out has the process Playwright started (`launched`) killed with its tree, and the close throws the same
 * `SHUTDOWN_TIMEOUT` with `killed` and `survivors` (KB-FF-SLOWCLOSE1: it used to be left running).
 */
export function withBoundedClose(
  browser,
  {
    end = endTree,
    host = ownedHosts.get(browser),
    launched = host ? undefined : launchedProcess(browser),
    graceMs = TEARDOWN_GRACE_MS,
    listMs = LIST_PROCESSES_MS,
    budgetMs = host ? CLOSE_LIMIT_MS : SHUTDOWN_BUDGET_MS,
    killMs = CLOSE_KILL_MS,
    kill = killTrees,
    report = console.error,
  } = {},
) {
  if (typeof browser?.close !== 'function') return browser;
  const close = browser.close.bind(browser);
  // One close per browser, as Playwright's own close: a second call gets the first one's outcome. A second call used to
  // ask a host the first had already released to end again, and threw `did not acknowledge the end: null` (KB1898,
  // check:readme-run after an example's deadline close and its shared browser's close at the end of the run).
  let closing;
  browser.close = (...args) => (closing ??= boundedClose(...args));
  const boundedClose = (...args) => {
    const pending = new Set();
    browser[SHUTDOWN_STEPS] = pending;
    const step = async (name, run) => {
      pending.add(name);
      try {
        return await traceShutdown(name, run);
      } finally {
        pending.delete(name);
      }
    };
    // Set once the close below has finished, either way: a closeAll that ends before it ended at the limit.
    let finished = false;
    const closing = closeAll({
      budgetMs,
      browser: {
        [SHUTDOWN_STEPS]: pending,
        close: async () => {
          if (host) {
            try {
              return await hostedClose();
            } finally {
              finished = true;
            }
          }
          // An end that fails (its CDP session refused, say) still closes the ordinary way, then throws: a browser left
          // running holds its suite's process open after the last check, and the run around it never ends.
          let failed;
          try {
            await endChromium(browser, end);
          } catch (error) {
            failed = { error };
          }
          try {
            await close(...args);
          } finally {
            finished = true;
          }
          if (failed) throw failed.error;
        },
      },
    });
    if (!host && !launched) return closing;
    return closing.catch(async (error) => {
      if (finished) throw error;
      // A launched process that has already exited has no pid left to end (Windows may have handed it to another).
      const running = launched?.exitCode === null && launched.signalCode === null;
      const pids = (host ? [host.process?.pid, host.pid] : running ? [launched.pid] : []).filter(
        (pid) => Number.isInteger(pid) && pid > 0,
      );
      let survivors;
      try {
        survivors = await kill(pids, killMs);
      } finally {
        host?.release();
      }
      const open = error.open ?? [];
      const ended = host
        ? `killed browser host ${host.process?.pid} and browser ${host.pid} with their process trees`
        : pids.length
          ? `killed browser ${pids[0]} with its process tree`
          : 'its process had already exited';
      throw Object.assign(
        new Error(
          `browser close passed its ${budgetMs} ms limit (still open: ${open.join(', ') || 'unknown'}); ${ended}${survivors.length ? `, but ${survivors.join(', ')} still ran ${killMs} ms later` : ''}; see ${CLOSE_LIMIT_HELP}`,
          { cause: error },
        ),
        { code: 'SHUTDOWN_TIMEOUT', open, killed: pids, survivors },
      );
    });
    async function hostedClose() {
      let outcome;
      try {
        // Listing needs a connected client: read it before close() can disconnect its CDP session.
        const pids = await step('Chromium process listing', () => listOwnedPids(browser, listMs));
        // Every listed process started before the listing returned; the host ends no pid whose process started later.
        const listedAt = Date.now();
        const children = pids ? pids.filter((pid) => pid !== host.pid) : null;
        const results = await Promise.allSettled([
          step(
            `Chromium process termination (${host.pid}; children ${children ? children.join(', ') || 'none' : 'unlisted, whole tree'})`,
            () => host.end(children, listedAt),
          ),
          step('Playwright client close', () => close(...args)),
        ]);
        for (const result of results) if (result.status === 'rejected') throw result.reason;
        let timer;
        outcome = await step(`Chromium process teardown (${host.pid})`, () =>
          Promise.race([host.finished(), new Promise((resolve) => (timer = setTimeout(resolve, graceMs, null)))]),
        );
        clearTimeout(timer);
      } finally {
        // On every path: a host left referenced would hold the suite open after its last check.
        host.release();
      }
      if (!outcome)
        report(
          `browser host ${host.process?.pid}: Chromium ${host.pid} was ended but the kernel had not finished tearing it down ${graceMs} ms later; the host waits up to ${REAP_MS} ms and records a survivor in ${HOST_LOG}`,
        );
      else if (outcome.survivors?.length)
        throw Object.assign(new Error(`Chromium processes did not exit: ${outcome.survivors.join(', ')}`), {
          code: 'SHUTDOWN_TIMEOUT',
          open: outcome.survivors.map((pid) => `Chromium process ${pid}`),
        });
      return;
    }
  };
  return browser;
}

/** The prefs that turn Firefox's WebGPU on and past its GPU blocklist (Playwright's Firefox has it off by default). */
export const FIREFOX_WEBGPU_PREFS = Object.freeze({ 'dom.webgpu.enabled': true, 'gfx.webgpu.ignore-blocklist': true });

/**
 * Firefox reports 32 WebGL warnings a context, then prints "After reporting 32, no further warnings will be reported"
 * and hides the rest; a check that fails on any warning must see them all, so the cap is lifted.
 */
export const FIREFOX_WARNING_PREFS = Object.freeze({ 'webgl.max-warnings-per-context': 1_000_000 });

/**
 * The real path of Playwright's Firefox, or undefined. A process of an MSIX-packaged app on Windows (the Claude
 * desktop app, for one) sees %LOCALAPPDATA% through the package's file-system redirection: Playwright installed the
 * browser into the package's private LocalCache folder, and every path under %LOCALAPPDATA%\ms-playwright opens there.
 * Windows builds Firefox's side-by-side activation context (firefox.exe names mozglue as a private assembly) from the
 * path it was started with, outside that redirection, finds no mozglue.dll beside it and refuses to start it:
 * `spawn UNKNOWN`, event log "Dependent Assembly mozglue ... could not be found". Started by its real path it runs.
 * Elsewhere the real path is the same path.
 */
export function firefoxExecutable(launcher, { realpath = realpathSync.native } = {}) {
  let path;
  try {
    path = launcher?.executablePath?.();
  } catch {
    return undefined;
  }
  if (!path) return undefined;
  try {
    return realpath(path);
  } catch {
    // Not installed: Playwright's own launch reports the missing executable and launchFailureMessage names the install.
    return path;
  }
}

/**
 * The home folder Firefox gets on macOS: `margo-firefox-home` under the temporary folder, made on first use and reused
 * by every later launch. Why: Firefox's profile service creates `~/Library/Application Support/Firefox` at start even
 * when `-profile` names the profile, and macOS refuses that folder to a process without access to other apps' data (the
 * desktop app's agents, for one): mkdir fails with EPERM, Firefox prints "Could not find profile folder." and exits
 * 1, so every Firefox suite ended with exit 3 (cannot start firefox) before its first check. CoreFoundation takes the
 * user's home from CFFIXED_USER_HOME when it is set, so Firefox makes those folders here instead and never touches the
 * user's own Firefox data. The folder is kept: macOS marks the `Library/Application Support` that Firefox makes in it
 * as Firefox's data, so this process may not delete it, and a fixed name keeps one copy rather than one per run. The
 * profile itself stays in Playwright's own temporary profile, made and removed per launch.
 */
export function firefoxHome({ make = mkdirSync } = {}) {
  const dir = join(tmpdir(), 'margo-firefox-home');
  make(dir, { recursive: true });
  return dir;
}
/**
 * Launch options for Playwright's Firefox: the caller's options with FIREFOX_WEBGPU_PREFS and FIREFOX_WARNING_PREFS under the caller's own
 * `firefoxUserPrefs`, headed when the step needs WebGPU (headless Firefox has none), and the executable: the caller's
 * `executablePath`, else BROWSER_EXECUTABLE, else Playwright's install by its real path (see firefoxExecutable). On
 * macOS the browser also gets `home` (see firefoxHome) as its home unless its environment already names one.
 */
export function firefoxLaunchOptions(browser, options = {}, { needs = 'webgpu', launcher, realpath, home } = {}) {
  // A named binary is started by its real path too: under a packaged app's redirected %LOCALAPPDATA% a shipped Firefox
  // installed there fails with spawn UNKNOWN by its apparent path, exactly as Playwright's own does (firefoxExecutable).
  const named = options.executablePath ?? browser.executablePath,
    native = browser.channel === 'moz-firefox';
  const executablePath = named
    ? firefoxExecutable({ executablePath: () => named }, { realpath })
    : native
      ? undefined // Playwright's moz-firefox channel finds the installed Firefox itself
      : firefoxExecutable(launcher, { realpath });
  const childEnv = options.env ?? process.env;
  // On Windows firefox.exe is a launcher that starts the browser and exits, so the browser had no parent and a kill of
  // the suite's process tree (run-with-timeout at its limit, Playwright on exit) left it running, holding its GPU
  // device, for the rest of the day (KB-FF-ORPHAN1). -wait-for-browser keeps the launcher as its parent until it exits.
  const args =
    browser.platform === 'win32' ? [...new Set([...(options.args ?? []), '-wait-for-browser'])] : options.args;
  return {
    ...options,
    ...(args ? { args } : {}),
    ...(needs === 'webgpu' ? { headless: false } : {}),
    firefoxUserPrefs: { ...FIREFOX_WEBGPU_PREFS, ...FIREFOX_WARNING_PREFS, ...options.firefoxUserPrefs },
    ...(executablePath ? { executablePath } : {}),
    ...(native ? { channel: 'moz-firefox' } : {}),
    ...(browser.platform === 'darwin' && home && !childEnv.CFFIXED_USER_HOME
      ? { env: { ...childEnv, CFFIXED_USER_HOME: home } }
      : {}),
  };
}

/**
 * The real path of Playwright's full Chromium, for a headed start, or undefined (see firefoxExecutable for the cause:
 * chrome.exe fails the same way from a packaged app's redirected %LOCALAPPDATA%). Used only when nothing else names the
 * executable and no channel is chosen; headless Playwright keeps its own headless shell, which starts there.
 */
export function chromiumExecutable(launcher, options) {
  return firefoxExecutable(launcher, options);
}

/** Where a channel's Windows install keeps its top-level executable, under each of the install roots below. */
const CHANNEL_INSTALLS = Object.freeze({
  msedge: ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
  chrome: ['Google', 'Chrome', 'Application', 'chrome.exe'],
});
/** The install roots a channel is looked for in, in this order (a per-user install first, as Playwright does). */
const INSTALL_ROOTS = ['LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)'];
const VERSION_FOLDER = /^\d+\.\d+\.\d+\.\d+$/;

/**
 * The file version ("157.0.4341.46") in a Windows executable's version resource, or undefined. The resource is a
 * VS_VERSIONINFO block: the UTF-16 key "VS_VERSION_INFO" at offset 6, then, 4-byte aligned at offset 40, the
 * VS_FIXEDFILEINFO whose signature is 0xFEEF04BD and whose next words hold the version (Microsoft Learn,
 * "VS_VERSIONINFO structure" and "VS_FIXEDFILEINFO structure"). The same key text can occur elsewhere in the file, so
 * every match is checked for the signature where the structure puts it.
 */
export function peFileVersion(bytes) {
  const key = Buffer.from('VS_VERSION_INFO\0', 'utf16le');
  for (let at = bytes.indexOf(key); at >= 6; at = bytes.indexOf(key, at + 1)) {
    const fixed = at - 6 + 40;
    if (fixed + 16 > bytes.length || bytes.readUInt32LE(fixed) !== 0xfeef04bd) continue;
    const high = bytes.readUInt32LE(fixed + 8),
      low = bytes.readUInt32LE(fixed + 12);
    return `${high >>> 16}.${high & 0xffff}.${low >>> 16}.${low & 0xffff}`;
  }
  return undefined;
}

const nodeFiles = {
  exists: existsSync,
  list: (path) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
  read: (path) => {
    try {
      return readFileSync(path);
    } catch {
      return undefined;
    }
  },
};

const compareVersions = (a, b) => {
  const x = a.split('.').map(Number),
    y = b.split('.').map(Number);
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

/**
 * The executable inside the installed version folder of a Chromium-family install whose top-level executable is
 * `topLevel` (`...\Edge\Application\msedge.exe`), or `topLevel` when the install has no version folder holding one
 * (Chrome keeps only a stub at the top level: its version folders hold no chrome.exe, so it starts as before).
 *
 * Why (KB-C34i): an auto-update installs the new version beside the old one with a pending `new_msedge.exe`, then
 * renames that over the top-level msedge.exe while the old version still runs. A browser started from the top-level
 * file during that swap ended during launch or lost every new renderer and its GPU process; started from its version
 * folder it kept working (6 of 6). The installed version is the top-level executable's own file version: the version
 * folder of a pending `new_<exe>` update, and the VisualElements manifest (rewritten at install, before the swap), are
 * not it. When the top-level version cannot be read or has no folder, the newest folder that is not the pending
 * update's is used.
 */
export function installedVersionExecutable(topLevel, { files = nodeFiles } = {}) {
  const dir = topLevel.replace(/[\\/][^\\/]+$/, ''),
    exe = topLevel.slice(dir.length + 1);
  const pendingBytes = files.read(win32.join(dir, `new_${exe}`)),
    pending = pendingBytes && peFileVersion(pendingBytes);
  const folders = files
    .list(dir)
    .filter((name) => VERSION_FOLDER.test(name) && files.exists(win32.join(dir, name, exe)))
    .sort(compareVersions);
  if (!folders.length) return topLevel;
  const topBytes = files.read(topLevel),
    installed = topBytes && peFileVersion(topBytes);
  if (installed && folders.includes(installed)) return win32.join(dir, installed, exe);
  const settled = folders.filter((name) => name !== pending);
  return win32.join(dir, (settled.length ? settled : folders).at(-1), exe);
}

/**
 * The executable a Windows channel (msedge, chrome) starts from: its install's version folder (see
 * installedVersionExecutable), found under the first install root that holds the channel, or undefined (another
 * platform, an unknown channel, or not installed: Playwright's own channel lookup then starts it, or reports it missing).
 */
export function channelExecutable(browser, channel, { files = nodeFiles } = {}) {
  const parts = CHANNEL_INSTALLS[channel];
  if (!parts || browser.platform !== 'win32') return undefined;
  for (const root of INSTALL_ROOTS) {
    const base = browser.env?.[root];
    if (!base) continue;
    const topLevel = win32.join(base, ...parts);
    if (files.exists(topLevel)) return installedVersionExecutable(topLevel, { files });
  }
  return undefined;
}

/**
 * The launch settings' `executablePath`: the caller's or BROWSER_EXECUTABLE (already in `browser.executablePath`)
 * first; else a Windows channel's version-folder executable (channelExecutable); else, when headed with no channel,
 * the real path of Playwright's install.
 */
export function chromiumExecutablePath(browser, channel, options = {}, { launcher, realpath, files } = {}) {
  if (options.executablePath) return options.executablePath;
  if (browser.executablePath) return browser.executablePath;
  if (channel) return channelExecutable(browser, channel, { files });
  if (options.headless !== false) return undefined;
  return chromiumExecutable(launcher, { realpath });
}

/** Exit code when the requested browser cannot be started (not a test failure, not a skip). */
export const LAUNCH_FAILED = 3;

/** The command or step that makes `browser` available, for the launch-failure message. */
function installHint(browser) {
  if (browser.executablePath)
    return `check that BROWSER_EXECUTABLE=${browser.executablePath} points at a working browser`;
  if (browser.name === 'firefox') return 'run: npx playwright install firefox';
  if (browser.name === 'firefox-native')
    return 'install Firefox from https://www.mozilla.org/firefox/, or set BROWSER_EXECUTABLE to its firefox binary';
  if (browser.name === 'webkit') return 'run: npx playwright install webkit';
  if (browser.name === 'chromium') return 'run: npx playwright install chromium';
  if (browser.name === 'chrome')
    return 'install Google Chrome (https://www.google.com/chrome/), or run: npx playwright install chrome';
  return 'install Microsoft Edge (https://www.microsoft.com/edge), or run: npx playwright install msedge';
}

/** One short message for a browser that would not start: which browser, how to install it, and how to pick another. No stack trace. */
export function launchFailureMessage(browser, error, { suite } = {}) {
  const first = String(error?.message ?? error)
    .split('\n')[0]
    .replace(/^browserType\.launch:\s*/, '');
  return [
    `${suite ? `${suite}: ` : ''}cannot start ${browser.name}: ${first}`,
    `To fix it, ${installHint(browser)}. To use another browser, set MARGO_BROWSER to edge, chrome, chromium, firefox or webkit (or pass --browser=<name>).`,
  ].join('\n');
}

/**
 * Launches the chosen browser. Playwright launch options (headless, args, ...) pass through; the channel, the
 * executable and the WebGPU switches come from {@link resolveBrowser}. A step the browser cannot run is skipped with a
 * clear line (see {@link skipSuite}). Options: `name` (force a browser), `needs` ('webgpu' | 'chromium' | 'none'),
 * `files` (the file layer a Windows install is read through; tests pass an in-memory Windows install).
 * With nothing chosen on Windows and Edge missing, falls back to Playwright's Chromium as before.
 */

export async function launchBrowser({
  name,
  needs = 'webgpu',
  args = [],
  env,
  platform,
  argv,
  launchers = { chromium, firefox, webkit },
  hosting = startHost,
  report = console.error,
  exit = process.exit,
  makeHome = firefoxHome,
  files = nodeFiles,
  // { colorScheme?, reducedMotion? } for the whole browser: Firefox's settings, given at launch, since its contexts
  // cannot set them (KB-FF-MEDIA2). Chromium and WebKit take them on each context.
  media = {},
  ...options
} = {}) {
  const browser = resolveBrowser({ name, env, platform, argv }),
    reason = unsupportedReason(browser, needs);
  if (reason) return skipSuite(reason);
  try {
    if (browser.engine === 'firefox') {
      const home = browser.platform === 'darwin' ? makeHome() : undefined;
      const settings = firefoxLaunchOptions(
        browser,
        { ...options, firefoxUserPrefs: { ...firefoxMediaPrefs(media), ...options.firefoxUserPrefs } },
        { needs, launcher: launchers.firefox, home },
      );
      return withBoundedClose(firefoxContextMedia(await launchers.firefox.launch(settings), settings.firefoxUserPrefs));
    }
    if (browser.engine !== 'chromium') return withBoundedClose(await launchers[browser.engine].launch({ ...options }));
    const launch = async (channel) => {
      const settings = {
        ...options,
        args: launchArgs(browser, args),
        ...(channel ? { channel } : {}),
      };
      const executablePath = chromiumExecutablePath(browser, channel, options, { launcher: launchers.chromium, files });
      if (executablePath) settings.executablePath = executablePath;
      // A Chromium this module owns runs under a browser host of its own (scripts/support/browser-host.mjs), which holds
      // the process and everything that waits on it; this process only connects to it.
      if (hosting && typeof launchers.chromium.connect === 'function') {
        const host = await hosting({ ...settings, host: '127.0.0.1' });
        let browser;
        try {
          browser = await launchers.chromium.connect(host.wsEndpoint, { timeout: 30_000 });
        } catch (error) {
          let ending;
          try {
            await host.end(null);
          } catch (endError) {
            ending = endError;
          } finally {
            host.release();
          }
          throw ending
            ? new Error(`${error.message}; and ending its host failed: ${ending.message}`, { cause: error })
            : error;
        }
        ownedHosts.set(browser, host);
        return browser;
      }
      return await launchers.chromium.launch(settings);
    };
    try {
      return withBoundedClose(await launch(browser.channel));
    } catch (error) {
      if (browser.explicit || browser.channel !== 'msedge') throw error;
      return withBoundedClose(await launch(undefined));
    }
  } catch (error) {
    report(launchFailureMessage(browser, error, { suite: process.argv[1]?.split(/[\\/]/).pop() }));
    return exit(LAUNCH_FAILED);
  }
}
