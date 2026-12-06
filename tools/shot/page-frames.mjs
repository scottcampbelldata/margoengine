// Check frames of a page that follows the shot contract (`showcase.apply({ time }, hold)`, a ready selector): real frames at
// chosen story moments, for judging a look on real frames (AGENTS.md rule 9) and for the making-of record, with what each
// frame asks of the GPU (draws, triangles, indirect draws, dispatches: work-count.js), the texture memory the page holds
// and the camera, a labelled contact sheet and, when asked, the live player's frame time (measured, never asserted).
// A film names its page, query and moments; this opens the page, settles each moment, captures it and writes the sheet.
//   const frames = await openPageFrames({ path: 'examples/my-film/film.html', size: [1920, 1080] });
//   await frames.load({ capture: 1 });
//   const shot = await frames.capture('viaduct', 6, { out: 'test-results/frames' });
//   await frames.sheet([shot], 'test-results/frames/contact.png');
//   await frames.close();
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from '../../scripts/browser.js';
import { closeAndReap } from './relaunch.mjs';
import { installWorkCount } from './work-count.js';

/** Bytes a texel of a WebGPU texture `format` takes, for the texture memory count (block formats at their average). */
export function texelBytes(format) {
  if (/^bc|^etc|^astc/.test(format)) return format.includes('bc1') || format.includes('bc4') ? 0.5 : 1;
  if (/32float|rgba32/.test(format)) return format.startsWith('rgba') ? 16 : format.startsWith('rg') ? 8 : 4;
  if (/16float|16uint|16sint|16unorm/.test(format))
    return format.startsWith('rgba') ? 8 : format.startsWith('rg') ? 4 : 2;
  // rg8 formats are 2 bytes: the film script this came from tested /^r8/ only and counted them as 4.
  if (/^r8|^rg8|stencil8$/.test(format) && !format.startsWith('rgba')) return format.startsWith('rg8') ? 2 : 1;
  return 4;
}

/**
 * In the page: texture bytes held, kept by wrapping createTexture and destroy (`globalThis.__margoTextures`). `source`
 * is texelBytes's own source text, this module's code (an init script cannot import), never a value from outside.
 */
function installTextureCount(source) {
  const bytesPer = new Function(`return (${source})`)();
  const sizes = new WeakMap();
  const state = (globalThis.__margoTextures = { bytes: 0, peak: 0 });
  const create = GPUDevice.prototype.createTexture;
  GPUDevice.prototype.createTexture = function (descriptor) {
    const texture = create.call(this, descriptor);
    const size = Array.isArray(descriptor.size)
      ? descriptor.size
      : [descriptor.size.width, descriptor.size.height ?? 1, descriptor.size.depthOrArrayLayers ?? 1];
    const [w, h = 1, d = 1] = size,
      mips = descriptor.mipLevelCount ?? 1,
      samples = descriptor.sampleCount ?? 1;
    let bytes = 0;
    for (let m = 0; m < mips; m++)
      bytes += Math.max(1, w >> m) * Math.max(1, h >> m) * (descriptor.dimension === '3d' ? Math.max(1, d >> m) : d);
    bytes *= bytesPer(descriptor.format) * samples;
    sizes.set(texture, bytes);
    state.bytes += bytes;
    state.peak = Math.max(state.peak, state.bytes);
    return texture;
  };
  const destroy = GPUTexture.prototype.destroy;
  GPUTexture.prototype.destroy = function () {
    state.bytes -= sizes.get(this) ?? 0;
    sizes.delete(this);
    return destroy.call(this);
  };
}

/**
 * Opens `path` (from the repository root) headless at `size` with the shot contract's controls hidden, counting GPU work
 * and texture memory. Returns a session: `load(query)`, `capture(name, time, options)`, `numbers(path)`,
 * `frameMs(time, frames)`, `sheet(cells, file, { columns })`, `textureMBPeak()`, `adapter` and `close()`.
 */
export async function openPageFrames({
  path,
  size = [1920, 1080],
  css = '#controls,#status{display:none!important}',
  ready = '#viewport[data-ready="true"]',
  log = console.error,
} = {}) {
  const browser = await openBrowser({ startPath: `/${path}`, openPath: '/tools/shot/blank.html', port: 'free' });
  const { page } = browser;
  let failed;
  const failure = new Promise((_, reject) => (failed = reject));
  failure.catch(() => {});
  try {
    await page.setViewportSize({ width: size[0], height: size[1] });
    await page.addInitScript(installWorkCount);
    await page.addInitScript(installTextureCount, texelBytes.toString());
    await page.addInitScript({
      content: `document.addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(css)};document.head.append(s)})`,
    });
    page.on('console', (m) => m.type() === 'error' && log(`page: ${m.text()}`));
    // A page that throws while loading never becomes ready: stop at its error instead of waiting out the timeout.
    page.on('pageerror', (e) => failed(new Error(`page error: ${e.message}`)));
  } catch (error) {
    await closeAndReap(browser, { log });
    throw error;
  }
  const origin = `http://127.0.0.1:${browser.server.config.server.port}`;
  const frames = (n) =>
    page.evaluate(
      (n) =>
        new Promise((r) => {
          let k = 0;
          const f = () => (++k >= n ? r() : requestAnimationFrame(f));
          requestAnimationFrame(f);
        }),
      n,
    );
  return {
    adapter: browser.hardware?.webgpu ?? null,
    page,
    /** Loads the page with `query` and waits until it is ready. */
    async load(query = {}) {
      const search = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
      await page.goto(`${origin}/${path}${search ? `?${search}` : ''}`, { waitUntil: 'load', timeout: 300000 });
      await Promise.race([page.waitForSelector(ready, { timeout: 300000, state: 'attached' }), failure]);
    },
    /** A value the page computed, read at a dotted path from its global scope (`'showcase.numbers'`), or null. */
    numbers: (path) =>
      page.evaluate(
        (keys) => keys.reduce((o, k) => (o == null ? o : o[k]), globalThis) ?? null,
        String(path).split('.'),
      ),
    /**
     * Plays `preRoll` seconds up to `time` at 24 frames a second (so every draw-on, ride and counter is where the shot
     * puts it), holds `time`, waits `settle` frames (streamed ground, scatter rings) and screenshots `<out>/<file>`; with
     * `work` also the next frame's GPU work, the texture memory and the camera. Resolves the cell.
     */
    async capture(name, time, { out, file = `${name}.png`, preRoll = 3, settle = 40, work = true } = {}) {
      await page.evaluate(
        ({ time, preRoll }) => {
          for (let t = Math.max(0, time - preRoll); t < time; t += 1 / 24) window.showcase.apply({ time: t });
          window.showcase.apply({ time }, true);
        },
        { time, preRoll },
      );
      await frames(settle);
      const cell = { name, time, file: join(out, file) };
      if (work) {
        await page.evaluate(() => globalThis.__margoWork?.take());
        await frames(1);
        const counted = await page.evaluate(() => globalThis.__margoWork?.take()),
          textures = await page.evaluate(() => globalThis.__margoTextures);
        cell.draws = counted?.draws;
        cell.triangles = Math.round((counted?.vertices ?? 0) / 3);
        cell.indirectDraws = counted?.indirect;
        cell.dispatches = counted?.dispatches;
        cell.textureMB = Math.round(textures.bytes / 2 ** 20);
        cell.camera = await page.evaluate(() => {
          const c = window.showcase.engine.camera,
            r = (v) => Array.from(v, (x) => Math.round(x * 100) / 100);
          return { position: r(c.position), target: r(c.target) };
        });
      }
      await page.screenshot({ path: cell.file });
      return cell;
    },
    /** The live player's mean frame interval at `time` over `count` animation frames, ms (measured, not asserted). */
    async frameMs(time, count = 120) {
      await page.evaluate((time) => window.showcase.apply({ time }), time);
      await frames(20);
      const ms = await page.evaluate(
        (count) =>
          new Promise((r) => {
            const t0 = performance.now();
            let k = 0;
            const f = () => (++k >= count ? r((performance.now() - t0) / count) : requestAnimationFrame(f));
            requestAnimationFrame(f);
          }),
        count,
      );
      return Math.round(ms * 10) / 10;
    },
    textureMBPeak: async () => Math.round((await page.evaluate(() => globalThis.__margoTextures.peak)) / 2 ** 20),
    /** Writes a contact sheet of `cells` (each a quarter-size frame under its name and time) to `file`. */
    async sheet(cells, file, { columns = 3 } = {}) {
      const sources = cells.map((c) => ({ name: c.name, time: c.time, png: readFileSync(c.file).toString('base64') }));
      const sheet = await page.evaluate(
        async ({ cells, cols }) => {
          const cw = 480,
            ch = 270,
            rows = Math.ceil(cells.length / cols);
          const canvas = new OffscreenCanvas(cw * cols, (ch + 22) * rows),
            g = canvas.getContext('2d');
          g.fillStyle = '#111';
          g.fillRect(0, 0, canvas.width, canvas.height);
          for (const [i, c] of cells.entries()) {
            const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + c.png)).blob());
            const x = (i % cols) * cw,
              y = Math.floor(i / cols) * (ch + 22);
            g.drawImage(img, x, y + 22, cw, ch);
            g.fillStyle = '#eee';
            g.font = '15px sans-serif';
            g.fillText(`${c.name}  ${c.time} s`, x + 6, y + 16);
          }
          const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
          let text = '';
          for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
          return btoa(text);
        },
        { cells: sources, cols: columns },
      );
      writeFileSync(file, Buffer.from(sheet, 'base64'));
    },
    close: () => closeAndReap(browser, { log }),
  };
}
