// The native render host's browser (docs/shots.md, Native renders): what scripts/browser.js `openBrowser` gives the shot
// tool when the channel is `native` (MARGO_BROWSER=native, or film.mjs --native). The page is a Node process of its own
// (tools/shot/native-page.mjs) driven through the part of Playwright's Page the shot tool uses: addInitScript,
// setViewportSize, goto, evaluate, waitForFunction, $, url, the console, pageerror and requestfinished events, and the
// dev server plugins that take the frames the page posts. So render.mjs, driver.js and every check of a browser render
// run unchanged on Margo's native renderer.
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../..');
/** The page process's V8 heap limit in MB (MARGO_NATIVE_HEAP_MB): far past a browser tab's, the machine's memory the bound. */
export const NATIVE_HEAP_MB = Number(process.env.MARGO_NATIVE_HEAP_MB) || 65536;
/** The origin the page's URLs carry; nothing listens there, its paths are served from disk in the page process. */
export const NATIVE_ORIGIN_PORT = 5199;
/** V8's CPU profiler for the page process when MARGO_NATIVE_CPU_PROFILE names a folder (tools/shot/native-profile.mjs). */
export const profileFlags = (env = process.env) =>
  env.MARGO_NATIVE_CPU_PROFILE ? ['--cpu-prof', `--cpu-prof-dir=${env.MARGO_NATIVE_CPU_PROFILE}`] : [];
/** How long a close waits for the page process to end before it is killed, ms. */
export const CLOSE_WAIT_MS = 30_000;

const bindingVersion = () => {
  try {
    return JSON.parse(readFileSync(join(repo, 'node_modules', 'webgpu', 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
};

/**
 * Starts a page process and opens its GPU. Resolves `{ page, hardware, server, close }` as openBrowser does; rejects with
 * code `no-webgpu-adapter` when Dawn finds no adapter (withRelaunch then tries a new process) and with the page's own
 * error otherwise. `plugins` are dev server plugins: their middleware takes the requests the page sends to the host's
 * routes (render.mjs frameSink's frame posts). Each `goto` after the first starts a new page process, as a browser's
 * navigation starts a new document: nothing of the last page (its modules, its clock, its engine) carries over.
 */
export async function openNativeBrowser({
  plugins = [],
  adapter = process.env.MARGO_NATIVE_ADAPTER,
  heapMb = NATIVE_HEAP_MB,
  log = () => {},
} = {}) {
  const events = new EventEmitter(),
    handlers = [],
    origin = `http://127.0.0.1:${NATIVE_ORIGIN_PORT}`;
  for (const plugin of plugins) plugin.configureServer?.({ middlewares: { use: (handler) => handlers.push(handler) } });
  let url = 'about:blank',
    process_ = null;
  // A frame the page posted, through the dev server middleware that takes it (render.mjs frameSink).
  const deliver = (path, bytes) => {
    const request = Object.assign(new EventEmitter(), { method: 'POST', url: path }),
      response = { statusCode: 200, setHeader() {}, end() {} };
    let i = 0;
    const run = () =>
      i < handlers.length ? handlers[i++](request, response, run) : log(`native page: nothing took ${path}`);
    run();
    request.emit('data', Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    request.emit('end');
  };
  const dispatch = (message) => {
    if (message.event === 'console')
      events.emit('console', { type: () => message.type, text: () => message.text, location: () => ({ url }) });
    else if (message.event === 'pageerror') events.emit('pageerror', new Error(message.message));
    else if (message.event === 'request')
      events.emit('requestfinished', { url: () => new URL(message.path, origin).href });
    else if (message.event === 'frame') deliver(`/__margo-shot/frame/${message.id}`, message.bytes);
  };
  /** One page process: forked, its GPU opened; resolves its `call`, `close` and adapter `info`. */
  const start = async () => {
    const child = fork(join(import.meta.dirname, 'native-page.mjs'), [], {
        cwd: repo,
        execArgv: [`--max-old-space-size=${heapMb}`, '--no-warnings', ...profileFlags()],
        serialization: 'advanced',
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      }),
      waiting = new Map();
    let next = 1,
      exited = null,
      closing = false;
    const ready = new Promise((resolveReady, rejectReady) => {
      child.once('error', rejectReady);
      child.on('message', (message) => {
        if (message.event === 'ready') return resolveReady();
        if (message.event) return dispatch(message);
        const pending = waiting.get(message.id);
        if (!pending) return;
        waiting.delete(message.id);
        if (message.ok) pending.resolve(message.value);
        else
          pending.reject(
            Object.assign(new Error(message.message), {
              stack: message.stack,
              ...(message.code ? { code: message.code } : {}),
            }),
          );
      });
    });
    child.once('exit', (code, signal) => {
      exited = { code, signal };
      const error = new Error(`the native page process ended (${signal ?? `code ${code}`})`);
      for (const pending of waiting.values()) pending.reject(error);
      waiting.clear();
      // A process the host closed ended as asked; any other end is the page's failure.
      if (!closing) events.emit('pageerror', error);
    });
    const call = (op, args = {}) =>
      exited
        ? Promise.reject(new Error(`the native page process has ended (${exited.signal ?? `code ${exited.code}`})`))
        : new Promise((resolveCall, rejectCall) => {
            const id = next++;
            waiting.set(id, { resolve: resolveCall, reject: rejectCall });
            child.send({ id, op, ...args });
          });
    const close = async () => {
      if (exited) return;
      closing = true;
      const ended = new Promise((done) => child.once('exit', done)),
        timer = setTimeout(() => child.kill(), CLOSE_WAIT_MS);
      call('close').catch(() => {});
      await ended;
      clearTimeout(timer);
    };
    try {
      await ready;
      return { call, close, pid: child.pid, info: await call('open', { adapter }), loaded: false };
    } catch (error) {
      await close();
      throw /native-no-adapter/.test(error.message) ? Object.assign(error, { code: 'no-webgpu-adapter' }) : error;
    }
  };
  process_ = await start();
  const info = process_.info,
    call = (op, args) => process_.call(op, args),
    close = () => process_.close(),
    scripts = [];
  let size = { width: 1280, height: 720 };
  const { assetLibraryRoot, filmCacheRoot } = await import('../../vite.config.mjs');
  const page = {
    setViewportSize: async (viewport) => {
      size = { width: viewport.width, height: viewport.height };
    },
    addInitScript: async (script, arg) => {
      scripts.push(
        typeof script === 'function' ? { source: String(script), arg } : { content: script.content ?? String(script) },
      );
    },
    goto: async (target) => {
      if (process_.loaded) {
        await process_.close();
        process_ = await start();
      }
      process_.loaded = true;
      url = target;
      await call('goto', { url: target, scripts, size, library: assetLibraryRoot(), cache: filmCacheRoot() });
    },
    url: () => url,
    evaluate: (fn, arg) => call('evaluate', { source: String(fn), arg }),
    waitForFunction: (fn, arg, { timeout = 30_000, polling = 100 } = {}) =>
      call('waitFor', { source: String(fn), arg, timeout, polling: typeof polling === 'number' ? polling : 100 }),
    $: async (selector) => ((await call('query', { selector })) ? { selector } : null),
    memory: () => call('memory'),
    on: (name, listener) => events.on(name, listener),
    off: (name, listener) => events.off(name, listener),
    context: () => ({ browser: () => null }),
  };
  return {
    page,
    get pid() {
      return process_.pid;
    },
    server: { config: { server: { port: NATIVE_ORIGIN_PORT } } },
    hardware: {
      webgpu: info,
      browserName: 'node',
      browserVersion: `Node ${process.version}, webgpu ${bindingVersion()} (Dawn)`,
      requestedChannel: 'native',
      hostPlatform: process.platform,
    },
    close,
  };
}
