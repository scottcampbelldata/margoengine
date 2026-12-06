// A film page in its own Node process, the native render host's stand-in for a browser tab (docs/shots.md, Native
// renders). tools/shot/native-browser.mjs forks it and drives it as Playwright drives a page: the shot tool's init
// scripts (driver.js, pixels.js, work-count.js, the page CSS) run here as their source, the page's HTML and module
// scripts load from disk, and `evaluate` runs the shot tool's own functions (render.mjs shotStep) here. The page's
// console, errors, the files it loads and the frames it posts go to the parent as messages. Margo draws on Dawn
// (tools/shot/native.mjs); every check of the shot tool runs unchanged.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { format } from 'node:util';
import { installPage, prepareText } from './native-dom.mjs';
import { nativePictureFile } from './production-page.mjs';
import { describeNative, openNativeGPU } from './native.mjs';

const repo = resolve(import.meta.dirname, '../..');
const send = (message) => process.send?.(message);

/** A path as the dev server names it: `/<path in the checkout>`, or `/@fs/<absolute path>` outside it. */
export function servedPath(file, root = repo) {
  const rel = relative(root, file);
  return !rel.startsWith('..') && !isAbsolute(rel)
    ? `/${rel.replaceAll('\\', '/')}`
    : `/@fs/${file.replaceAll('\\', '/')}`;
}

/**
 * An inline module script made importable from a data: URL: each relative specifier becomes an absolute file: URL of
 * the page's folder and each bare one is resolved here (a data: module resolves neither by itself).
 */
export function inlineModule(code, pageURL, resolveBare = (specifier) => import.meta.resolve(specifier)) {
  const absolute = (specifier) =>
    /^(\.\.?\/|\/)/.test(specifier)
      ? new URL(specifier, pageURL).href
      : /^[a-z][\w+.-]*:/i.test(specifier)
        ? specifier
        : resolveBare(specifier);
  const rewritten = code.replace(
    /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\2/g,
    (_, head, quote, specifier) => `${head}${quote}${absolute(specifier)}${quote}`,
  );
  return `data:text/javascript;base64,${Buffer.from(rewritten).toString('base64')}`;
}

let recording = false;
// Every module file the page loads is a file it depends on, as the dev server's requests are in a browser.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (process.env.MARGO_PRODUCTION_ROOT && specifier.startsWith('@margoengine/'))
      return nextResolve(specifier, { ...context, parentURL: import.meta.url });
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (recording && url.startsWith('file:')) send({ event: 'request', path: servedPath(fileURLToPath(url)) });
    return nextLoad(url, context);
  },
});

const forward =
  (type) =>
  (...args) =>
    send({ event: 'console', type, text: format(...args) });
Object.assign(console, {
  log: forward('log'),
  info: forward('info'),
  debug: forward('debug'),
  warn: forward('warning'),
  error: forward('error'),
  trace: forward('trace'),
});
const pageError = (error) => send({ event: 'pageerror', message: error?.stack ?? error?.message ?? String(error) });
process.on('uncaughtException', pageError);
process.on('unhandledRejection', pageError);
// Node's own process warnings are the host's, not the page's errors (a browser has none): logged as warnings
// (the page process runs with --no-warnings, so Node prints none through the console).
process.on('warning', (warning) =>
  send({ event: 'console', type: 'warning', text: `node: ${warning.name}: ${warning.message}` }),
);

let viewport = { width: 1280, height: 720 };
const ops = {
  /** Opens the GPU: resolves the hardware record the shot's manifest names. */
  async open({ adapter }) {
    const native = await openNativeGPU({ adapter, onFailure: pageError });
    const [{ installGPU, createHeadlessCanvas }] = await Promise.all([import('@margoengine/headless'), prepareText()]);
    installGPU({ gpu: native.gpu, globals: native.globals });
    // The canvas's WebGPU context: headless, so the frame stays readable; the shot driver patches it as it would a
    // browser's GPUCanvasContext.
    globalThis.GPUCanvasContext = createHeadlessCanvas({ width: 1, height: 1 }).getContext('webgpu').constructor;
    console.info(`native: Dawn on ${describeNative(native.info)}`);
    return native.info;
  },
  /** Loads the page at `url` after the init scripts, as Playwright's goto with addInitScript does. */
  async goto({ url, scripts, size, library, cache }) {
    viewport = size ?? viewport;
    const page = new URL(url),
      file = nativePictureFile(decodeURIComponent(page.pathname)),
      html = readFileSync(file, 'utf8'),
      document = installPage({
        url,
        viewport,
        html,
        fetch: {
          root: repo,
          library,
          cache,
          loaded: (path) => send({ event: 'request', path }),
          special: {
            // The shot driver posts each kept frame's PNG here (render.mjs frameSink), off the drawing.
            '/__margo-shot/frame/': async (id, init) => {
              const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
              send({ event: 'frame', id, bytes });
              return new Response(null, { status: 204 });
            },
          },
        },
      });
    send({ event: 'request', path: servedPath(file) });
    // The page's memory through the render, every minute, for the job log (docs/limits.md, Native render memory).
    const mb = (bytes) => Math.round(bytes / 1048576);
    setInterval(() => {
      const m = process.memoryUsage();
      console.info(
        `native memory: heap ${mb(m.heapUsed)} MB, array buffers ${mb(m.arrayBuffers)} MB, external ${mb(m.external)} MB, resident ${mb(m.rss)} MB`,
      );
    }, 60_000).unref();
    for (const script of scripts) (0, eval)(script.content ?? `(${script.source})(${JSON.stringify(script.arg)})`);
    recording = true;
    const pageURL = pathToFileURL(file).href;
    for (const element of document.querySelectorAll('script')) {
      if (element.getAttribute('type') !== 'module') continue;
      const src = element.getAttribute('src'),
        target = src ? new URL(src, pageURL).href : inlineModule(element._text, pageURL);
      import(target).catch(pageError);
    }
    document.readyState = 'complete';
    return true;
  },
  async evaluate({ source, arg }) {
    return (0, eval)(`(${source})`)(arg);
  },
  async waitFor({ source, arg, timeout, polling }) {
    const fn = (0, eval)(`(${source})`),
      end = Date.now() + timeout;
    for (;;) {
      const value = await fn(arg);
      if (value) return value;
      if (Date.now() > end) throw new Error(`Timeout ${timeout}ms exceeded waiting for ${source.slice(0, 80)}`);
      await new Promise((done) => setTimeout(done, polling));
    }
  },
  async query({ selector }) {
    return !!globalThis.document?.querySelector(selector);
  },
  async memory() {
    return process.memoryUsage();
  },
};

process.on('message', async ({ id, op, ...args }) => {
  if (op === 'close') {
    send({ id, ok: true });
    setTimeout(() => process.exit(0), 0); // process.exit: the parent closed the page; Dawn would keep this process alive.
    return;
  }
  try {
    send({ id, ok: true, value: await ops[op](args) });
  } catch (error) {
    send({ id, ok: false, message: error?.message ?? String(error), stack: error?.stack, code: error?.code });
  }
});
send({ event: 'ready' });
