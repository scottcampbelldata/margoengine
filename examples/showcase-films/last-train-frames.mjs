// Last Train's frame report: one real frame per shot at the shot file's size, the GPU work each asks for (draws,
// triangles of direct draws, indirect draws, compute dispatches; counted as the page encodes them, tools/shot/
// work-count.js) and the texture memory the page holds, then the live player's frame time on this machine (measured and
// printed, never asserted: AGENTS.md, build phase). Writes <out>/<probe>.png, <out>/contact.png and <out>/report.json.
// Usage: node examples/showcase-films/last-train-frames.mjs [--out=test-results/last-tram-2/film] [--only=probe,...]
//   [--times=name:seconds,...] [--size=WxH] [--no-timing]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from '../../scripts/browser.js';
import { installWorkCount } from '../../tools/shot/work-count.js';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = arg('out', 'test-results/last-tram-2/film');
const only = arg('only', null);
const shotFile = JSON.parse(readFileSync('examples/showcase-films/last-train.shot.json', 'utf8')).shot;
// --size=7680x4320 renders the master's canvas (3840 x 2160 at supersample 2) for a frame time at film size.
const [width, height] = arg('size', null)?.split('x').map(Number) ?? shotFile.size;
// --times=name:seconds,... renders those story moments instead of the shot file's probes (before/after pairs).
const times = arg('times', null)?.split(',').map((pair) => [pair.split(':')[0], Number(pair.split(':')[1])]);
if (times?.some(([name, t]) => !name || !Number.isFinite(t))) throw new RangeError('Pass --times as name:seconds,...');
const probes = times ?? Object.entries(shotFile.probes).filter(([name]) => !only || only.split(',').includes(name));
mkdirSync(out, { recursive: true });

/** Texture bytes held by the page, kept by wrapping createTexture and destroy (formats a film uses). */
function installTextureCount() {
  const bytesPer = (format) =>
    /^bc|^etc|^astc/.test(format)
      ? format.includes('bc1') || format.includes('bc4') ? 0.5 : 1
      : /32float|rgba32/.test(format)
        ? format.startsWith('rgba') ? 16 : format.startsWith('rg') ? 8 : 4
        : /16float|16uint|16sint|16unorm/.test(format)
          ? format.startsWith('rgba') ? 8 : format.startsWith('rg') ? 4 : 2
          : /^r8|stencil8$/.test(format) && !format.startsWith('rgba') ? (format.startsWith('rg8') ? 2 : 1)
          : 4;
  const sizes = new WeakMap();
  const state = (globalThis.__margoTextures = { bytes: 0, peak: 0 });
  const create = GPUDevice.prototype.createTexture;
  GPUDevice.prototype.createTexture = function (descriptor) {
    const texture = create.call(this, descriptor);
    const size = Array.isArray(descriptor.size) ? descriptor.size : [descriptor.size.width, descriptor.size.height ?? 1, descriptor.size.depthOrArrayLayers ?? 1];
    const [w, h = 1, d = 1] = size, mips = descriptor.mipLevelCount ?? 1, samples = descriptor.sampleCount ?? 1;
    let bytes = 0;
    for (let m = 0; m < mips; m++) bytes += Math.max(1, w >> m) * Math.max(1, h >> m) * (descriptor.dimension === '3d' ? Math.max(1, d >> m) : d);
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

const browser = await openBrowser({ startPath: '/examples/showcase-films/last-train.html', openPath: '/tools/shot/blank.html', port: 'free' });
const report = { size: [width, height], adapter: browser.hardware?.webgpu ?? null, shots: {} };
try {
  const { page } = browser;
  await page.setViewportSize({ width, height });
  await page.addInitScript(installWorkCount);
  await page.addInitScript(installTextureCount);
  await page.addInitScript({ content: 'document.addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent="#controls,#status{display:none!important}";document.head.append(s)})' });
  const query = 'capture=1';
  page.on('console', (m) => m.type() === 'error' && console.error('page:', m.text()));
  const origin = `http://127.0.0.1:${browser.server.config.server.port}`;
  await page.goto(`${origin}/examples/showcase-films/last-train.html?${query}`, { waitUntil: 'load', timeout: 300000 });
  await page.waitForSelector('#viewport[data-ready="true"]', { timeout: 300000, state: 'attached' });
  const frames = (n) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  for (const [name, time] of probes) {
    // Settle: the shot's moments before it (rides, curtains and the cup replay from their run's start), then frames
    // for streamed ground and scatter rings to catch up.
    await page.evaluate((time) => {
      for (let t = Math.max(0, time - 3); t < time; t += 1 / 24) window.showcase.apply({ time: t });
      window.showcase.apply({ time }, true);
    }, time);
    await frames(40);
    await page.evaluate(() => globalThis.__margoWork?.take());
    await frames(1);
    const work = await page.evaluate(() => globalThis.__margoWork?.take());
    const textures = await page.evaluate(() => globalThis.__margoTextures);
    const camera = await page.evaluate(() => {
      const c = window.showcase.engine.camera, r = (v) => Array.from(v, (x) => Math.round(x * 100) / 100);
      return { position: r(c.position), target: r(c.target) };
    });
    await page.screenshot({ path: join(out, `${name}.png`) });
    report.shots[name] = {
      time,
      draws: work?.draws,
      triangles: Math.round((work?.vertices ?? 0) / 3),
      indirectDraws: work?.indirect,
      dispatches: work?.dispatches,
      textureMB: Math.round(textures.bytes / 2 ** 20),
      camera,
    };
    console.log(name, JSON.stringify(report.shots[name]));
  }
  // Frame time: the live player at each probe, the mean interval of 120 animation frames (not asserted).
  if (!process.argv.includes('--no-timing'))
    for (const [name, time] of probes) {
      await page.evaluate((time) => window.showcase.apply({ time }), time);
      await frames(20);
      const ms = await page.evaluate(
        (frameCount) =>
          new Promise((r) => {
            const t0 = performance.now();
            let k = 0;
            const f = () => (++k >= frameCount ? r((performance.now() - t0) / frameCount) : requestAnimationFrame(f));
            requestAnimationFrame(f);
          }),
        Number(arg('timing-frames', 120)),
      );
      report.shots[name].frameMs = Math.round(ms * 10) / 10;
      console.log(name, 'frame', report.shots[name].frameMs, 'ms');
    }
  report.textureMBPeak = Math.round((await page.evaluate(() => globalThis.__margoTextures.peak)) / 2 ** 20);
  // The contact sheet: every frame at a quarter size, in shot order, with its probe and time.
  const cells = probes.map(([name, time]) => ({ name, time, png: readFileSync(join(out, `${name}.png`)).toString('base64') }));
  const sheet = await page.evaluate(async (cells) => {
    const cw = 480, ch = 270, cols = 3, rows = Math.ceil(cells.length / cols);
    const canvas = new OffscreenCanvas(cw * cols, (ch + 22) * rows), g = canvas.getContext('2d');
    g.fillStyle = '#111';
    g.fillRect(0, 0, canvas.width, canvas.height);
    for (const [i, c] of cells.entries()) {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + c.png)).blob());
      const x = (i % cols) * cw, y = Math.floor(i / cols) * (ch + 22);
      g.drawImage(img, x, y + 22, cw, ch);
      g.fillStyle = '#eee';
      g.font = '15px sans-serif';
      g.fillText(`${c.name}  ${c.time} s`, x + 6, y + 16);
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }, cells);
  writeFileSync(join(out, 'contact.png'), Buffer.from(sheet, 'base64'));
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser.close();
}
