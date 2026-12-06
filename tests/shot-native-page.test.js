// The native render host's page (tools/shot/native-page.mjs, native-browser.mjs, native-dom.mjs) with a stand-in WebGPU
// binding (tests/support/fake-webgpu.mjs): no GPU, no browser. The page process loads a film-style page from disk with
// the shot tool's init scripts, and answers the part of Playwright's Page the shot tool drives; the browser members a
// film page uses behave as the HTML Standard says; images upload through copyExternalImageToTexture as the WebGPU
// specification says. The GPU proofs are render-runner jobs (docs/shots.md, Native renders).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { decodePNG } from '@margoengine/headless/compare';
import { openNativeBrowser } from '../tools/shot/native-browser.mjs';
import { inlineModule, servedPath } from '../tools/shot/native-page.mjs';
import {
  Context2D,
  HTMLCanvasElement,
  ImageData,
  copyExternalImage,
  coverage,
  cssColour,
  matchWeight,
  matches,
  pageFetch,
  parseInto,
  pngFile,
  toHalf,
  Document,
} from '../tools/shot/native-dom.mjs';
import { installShotDriver } from '../tools/shot/driver.js';
import { pixelScript } from '../tools/shot/pixel-script.mjs';

/** A dev server plugin that takes frame posts as render.mjs frameSink's does (render.mjs itself loads the whole tool). */
function frameSink() {
  const arrived = new Map();
  return {
    plugin: {
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.method !== 'POST' || !request.url?.startsWith('/__margo-shot/frame/')) return next();
          const chunks = [];
          request.on('data', (chunk) => chunks.push(chunk));
          request.on('end', () => {
            arrived.set(decodeURIComponent(request.url.slice('/__margo-shot/frame/'.length)), Buffer.concat(chunks));
            response.statusCode = 204;
            response.end();
          });
        });
      },
    },
    take: async (id) => arrived.get(id),
  };
}

const repo = resolve(import.meta.dirname, '..'),
  windows = process.platform === 'win32';

test('the page process loads a film page from disk and answers the shot tool as a browser page does', {
  skip: !windows && 'the page text uses the Windows UI face',
}, async () => {
  process.env.MARGO_NATIVE_BINDING = 'tests/support/fake-webgpu.mjs';
  const frames = frameSink(),
    browser = await openNativeBrowser({ plugins: [frames.plugin] });
  const consoleLines = [],
    errors = [],
    loaded = [];
  try {
    const { page } = browser;
    page.on('console', (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('requestfinished', (request) => loaded.push(new URL(request.url()).pathname));
    await page.setViewportSize({ width: 320, height: 180 });
    await page.addInitScript({ content: pixelScript() });
    await page.addInitScript(installShotDriver, {
      seed: 7,
      start: 1000,
      epoch: Date.UTC(2026, 0, 1),
      cell: [80, 45],
      cells: 1,
      out: [320, 180],
      msaa: 4,
      noise: [0],
      noiseSize: 1,
    });
    await page.goto(
      `http://127.0.0.1:${browser.server.config.server.port}/tools/shot/test/native-page.html?image=/packages/headless/tests/fixtures/pngsuite/basn6a08.png`,
    );
    await page.waitForFunction(() => globalThis.__margoShot.queued > 0, null, { timeout: 60_000, polling: 50 });
    assert.equal(await page.$('#viewport[data-ready="true"]'), null);
    assert.equal(await page.evaluate((time) => globalThis.__margoShot.frame(time), 1000), 1);
    assert.ok(await page.$('#viewport[data-ready="true"]'));
    const fixture = await page.evaluate(() => globalThis.fixture);
    assert.deepEqual(fixture.size, [320, 180]);
    assert.equal(fixture.html, true);
    assert.deepEqual(fixture.bitmap, [32, 32]);
    assert.equal(fixture.missing, 404);
    assert.equal(fixture.status, 'Loading');
    assert.ok(fixture.text.width > 40 && fixture.text.width < 90, `the text is ${fixture.text.width} px wide`);
    assert.ok(fixture.text.ink > 60, `the text inked ${fixture.text.ink} pixels`);
    // The shot clock's seeded stream (driver.js mulberry32 from seed 7).
    let state = 7;
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    assert.equal(fixture.random, ((t ^ (t >>> 14)) >>> 0) / 4294967296);
    // A frame the page posts reaches the shot tool's frame sink.
    await page.evaluate(() =>
      fetch('/__margo-shot/frame/f1', { method: 'POST', body: new Blob([new Uint8Array([1, 2, 3])]) }),
    );
    assert.deepEqual([...(await frames.take('f1'))], [1, 2, 3]);
    assert.ok(consoleLines.includes('info: fixture loaded'), consoleLines.join('\n'));
    for (const path of [
      '/tools/shot/test/native-page.html',
      '/tools/shot/test/native-page-fixture.js',
      '/packages/headless/tests/fixtures/pngsuite/basn6a08.png',
    ])
      assert.ok(loaded.includes(path), `${path} not in ${loaded.join(', ')}`);
    assert.deepEqual(errors, []);
    assert.equal(browser.hardware.requestedChannel, 'native');
  } finally {
    await browser.close();
    delete process.env.MARGO_NATIVE_BINDING;
  }
});

test('a page error and a page process that ends are reported, never waited out', async () => {
  process.env.MARGO_NATIVE_BINDING = 'tests/support/fake-webgpu.mjs';
  const browser = await openNativeBrowser();
  try {
    const errors = [];
    browser.page.on('pageerror', (error) => errors.push(error.message));
    await assert.rejects(
      browser.page.evaluate(() => {
        throw new Error('planted page failure');
      }),
      /planted page failure/,
    );
    await browser.page.evaluate(() => {
      setTimeout(() => {
        throw new Error('planted uncaught error');
      });
    });
    await new Promise((done) => setTimeout(done, 200));
    assert.ok(
      errors.some((e) => /planted uncaught error/.test(e)),
      errors.join('\n'),
    );
    await browser.page.evaluate(() => {
      setTimeout(() => process.exit(3)); // process.exit: the test ends the page process to see its end reported.
    });
    await new Promise((done) => setTimeout(done, 500));
    assert.ok(
      errors.some((e) => /ended \(code 3\)/.test(e)),
      errors.join('\n'),
    );
    await assert.rejects(
      browser.page.evaluate(() => 1),
      /has ended/,
    );
  } finally {
    await browser.close();
    delete process.env.MARGO_NATIVE_BINDING;
  }
});

test('no adapter fails the open with no-webgpu-adapter, which the render relaunch reads', async () => {
  process.env.MARGO_NATIVE_BINDING = 'tools/shot/test/no-adapter-webgpu.mjs';
  try {
    await assert.rejects(openNativeBrowser(), (error) => error.code === 'no-webgpu-adapter');
  } finally {
    delete process.env.MARGO_NATIVE_BINDING;
  }
});

test('inline module scripts import from the page folder; served paths read as the dev server names them', () => {
  const url = inlineModule(
      "import { a } from './a.js';\nawait import('../b.js');\nimport 'node:fs';\nimport x from 'pkg';",
      'file:///C:/repo/pages/p.html',
      (s) => `file:///resolved/${s}`,
    ),
    code = Buffer.from(url.split(',')[1], 'base64').toString();
  assert.match(code, /from 'file:\/\/\/C:\/repo\/pages\/a\.js'/);
  assert.match(code, /import\('file:\/\/\/C:\/repo\/b\.js'\)/);
  assert.match(code, /import 'node:fs'/);
  assert.match(code, /from 'file:\/\/\/resolved\/pkg'/);
  assert.equal(servedPath(join(repo, 'examples', 'x.js'), repo), '/examples/x.js');
  assert.match(servedPath(resolve(repo, '..', 'elsewhere.bin'), repo), /^\/@fs\/.*elsewhere\.bin$/);
});

test('a page fetch serves the checkout, the asset library and the film cache, and refuses paths outside them', async () => {
  const loaded = [],
    fetch = pageFetch({
      origin: 'http://127.0.0.1:5199',
      root: repo,
      library: join(repo, 'packages'),
      cache: join(repo, 'docs'),
      loaded: (p) => loaded.push(p),
      real: () => assert.fail('no network'),
    });
  globalThis.location = new URL('http://127.0.0.1:5199/tools/shot/test/native-page.html');
  try {
    assert.equal((await fetch('native-page-fixture.js')).status, 200);
    assert.equal((await fetch('/asset-library/headless/package.json')).headers.get('content-type'), 'application/json');
    assert.equal((await fetch('/film-cache/shots.md')).status, 200);
    assert.equal((await fetch('/asset-library/..%2fpackage.json')).status, 403);
    assert.equal((await fetch('/no/such/file.js')).status, 404);
    assert.equal((await fetch('/package.json', { method: 'HEAD' })).status, 200);
    assert.deepEqual(loaded, [
      '/tools/shot/test/native-page-fixture.js',
      '/asset-library/headless/package.json',
      '/film-cache/shots.md',
      '/package.json',
    ]);
  } finally {
    delete globalThis.location;
  }
});

test('colours, weights and selectors read as CSS reads them', () => {
  assert.deepEqual(cssColour('#111a23cf'), [17, 26, 35, 207]);
  assert.deepEqual(cssColour('#fff'), [255, 255, 255, 255]);
  assert.deepEqual(cssColour('rgba(10, 20, 30, 0.5)'), [10, 20, 30, 128]);
  assert.throws(() => cssColour('hsl(0 0% 0%)'), /not supported/);
  // CSS Fonts 4, 5.2: 500 takes 400 when only 300, 400 and 600 are there; 600 takes 700 before 400.
  assert.equal(matchWeight(500, [300, 400, 600]), 400);
  assert.equal(matchWeight(650, [400, 700]), 700);
  assert.equal(matchWeight(350, [400, 600]), 400);
  const document = new Document({ __viewport: { width: 10, height: 10 } });
  parseInto(
    document,
    document.body,
    '<div id="viewport" data-x="1"><section class="a b"><canvas></canvas></section></div><p hidden>t</p>',
  );
  assert.ok(matches(document.querySelector('canvas'), '#viewport canvas'));
  assert.ok(document.querySelector('section.b canvas') instanceof HTMLCanvasElement);
  document.querySelector('#viewport').dataset.ready = 'true';
  assert.ok(document.querySelector('#viewport[data-ready="true"]'));
  assert.equal(document.querySelector('#viewport[data-ready="false"]'), null);
  assert.equal(document.querySelector('p').hidden, true);
  assert.equal(document.querySelector('canvas').clientWidth, 10);
  assert.throws(() => document.querySelector('div:hover'), /not supported/);
});

test('the 2D canvas puts, gets, fills and draws pixels as the HTML Standard says (source-over, straight alpha)', () => {
  const canvas = new HTMLCanvasElement(null, 'canvas');
  canvas.width = 4;
  canvas.height = 2;
  const context = canvas.getContext('2d');
  assert.ok(context instanceof Context2D);
  assert.equal(canvas.getContext('webgpu'), null);
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 2, 2);
  context.fillStyle = 'rgba(0, 0, 255, 0.5)';
  context.fillRect(1, 0, 2, 1);
  const got = context.getImageData(0, 0, 4, 2).data;
  assert.deepEqual([...got.slice(0, 16)], [255, 0, 0, 255, 127, 0, 128, 255, 0, 0, 255, 128, 0, 0, 0, 0]);
  const image = new ImageData(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]), 2, 1);
  context.putImageData(image, 2, 1);
  assert.deepEqual([...context.getImageData(2, 1, 2, 1).data], [1, 2, 3, 255, 4, 5, 6, 255]);
  const copy = new HTMLCanvasElement(null, 'canvas');
  copy.width = 4;
  copy.height = 2;
  copy.getContext('2d').drawImage(canvas, 0, 0);
  assert.deepEqual(
    [...copy.getContext('2d').getImageData(0, 0, 4, 2).data],
    [...context.getImageData(0, 0, 4, 2).data],
  );
});

test('coverage fills a pixel-aligned square exactly and half a half-covered pixel', () => {
  const square = [1, 1, 3, 1, 3, 1, 3, 3, 3, 3, 1, 3, 1, 3, 1, 1],
    cover = coverage(square, 4, 4);
  assert.deepEqual(
    [...cover].map((v) => Math.round(v * 1000) / 1000),
    [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0],
  );
  const half = coverage([0.5, 0, 1, 0, 1, 0, 1, 1, 1, 1, 0.5, 1, 0.5, 1, 0.5, 0], 1, 1);
  assert.ok(Math.abs(half[0] - 0.5) < 1e-6);
});

test('PNG files decode back to their pixels', async () => {
  const data = new Uint8Array(3 * 2 * 4).map((_, i) => (i * 37) % 256);
  const decoded = await decodePNG(new Uint8Array(await pngFile(3, 2, data)));
  assert.deepEqual([decoded.width, decoded.height], [3, 2]);
  assert.deepEqual([...decoded.data], [...data]);
});

test('copyExternalImageToTexture writes the source as WebGPU says: flipY, BGRA order, premultiplied alpha, half floats', () => {
  const writes = [],
    queue = { writeTexture: (destination, data, layout, size) => writes.push({ destination, data, layout, size }) },
    source = new ImageData(new Uint8ClampedArray([255, 0, 0, 128, 0, 255, 0, 255]), 1, 2);
  copyExternalImage(
    queue,
    { source, flipY: true },
    { texture: { format: 'bgra8unorm' }, premultipliedAlpha: true },
    [1, 2],
  );
  assert.deepEqual([...writes[0].data], [0, 255, 0, 255, 0, 0, 128, 128]);
  assert.equal(writes[0].layout.bytesPerRow, 4);
  copyExternalImage(queue, { source }, { texture: { format: 'rgba16float' } }, { width: 1, height: 1 });
  assert.deepEqual([...writes[1].data], [toHalf(1), toHalf(0), toHalf(0), toHalf(128 / 255)]);
  assert.equal(toHalf(1), 0x3c00);
  assert.equal(toHalf(0.5), 0x3800);
  assert.throws(
    () => copyExternalImage(queue, { source }, { texture: { format: 'rgb9e5ufloat' } }, [1, 1]),
    /not supported/,
  );
  assert.throws(() => copyExternalImage(queue, { source }, { texture: { format: 'rgba8unorm' } }, [2, 2]), RangeError);
});

test("a page reads localStorage as a browser's, and Node's own warnings are warnings, not page errors", {
  skip: !windows && 'the page text uses the Windows UI face',
}, async () => {
  process.env.MARGO_NATIVE_BINDING = 'tests/support/fake-webgpu.mjs';
  const browser = await openNativeBrowser(),
    errors = [],
    lines = [];
  try {
    browser.page.on('pageerror', (error) => errors.push(error.message));
    browser.page.on('console', (message) => (message.type() === 'error' ? errors : lines).push(message.text()));
    await browser.page.goto(
      `http://127.0.0.1:${browser.server.config.server.port}/tools/shot/test/native-page.html?image=/packages/headless/tests/fixtures/pngsuite/basn6a08.png`,
    );
    // The determinism check's page read localStorage (@margoengine/quality) and Node's experimental warning failed the
    // render as a page error (runner job 20261202-110000-011a-native-determinism).
    assert.equal(await browser.page.evaluate(() => (localStorage.setItem('a', 1), localStorage.getItem('a'))), '1');
    await browser.page.evaluate(() => process.emitWarning('planted', 'ExperimentalWarning'));
    await new Promise((done) => setTimeout(done, 200));
    assert.deepEqual(errors, []);
    assert.ok(lines.includes('node: ExperimentalWarning: planted'), lines.join('\n'));
  } finally {
    await browser.close();
    delete process.env.MARGO_NATIVE_BINDING;
  }
});

test("an ImageBitmap holds its pixels out of sight, as a browser's does, and uploads through copyExternalImageToTexture", async () => {
  // The glTF loader takes an image with `data` for raw pixels; the bitmap's public `data` sent Last Train's valley
  // textures down that route and failed its check (runner job 20261202-110000-016a-native-lt-full3).
  const { createImageBitmap, ImageBitmap } = await import('../tools/shot/native-dom.mjs'),
    png = readFileSync(join(repo, 'packages/headless/tests/fixtures/pngsuite/basn6a08.png')),
    bitmap = await createImageBitmap(new Blob([png])),
    decoded = await decodePNG(new Uint8Array(png));
  assert.ok(bitmap instanceof ImageBitmap);
  assert.equal('data' in bitmap, false);
  assert.deepEqual([bitmap.width, bitmap.height], [32, 32]);
  const writes = [];
  copyExternalImage(
    { writeTexture: (d, data) => writes.push(data) },
    { source: bitmap },
    { texture: { format: 'rgba8unorm' } },
    [32, 32],
  );
  assert.deepEqual([...writes[0]], [...decoded.data]);
});

test('a scaled-down drawImage is the area mean of what each pixel covers, so a mip chain keeps the image mean', () => {
  // @margoengine/terrain layerTextures draws each layer's mip levels this way (imageSmoothingQuality high): its top mip,
  // the far ground's tone, must be the source's mean, as a browser's mip-mapped smoothing gives.
  const source = new HTMLCanvasElement(null, 'canvas');
  source.width = source.height = 4;
  const values = Array.from({ length: 16 }, (_, i) => i * 16);
  source
    .getContext('2d')
    .putImageData(new ImageData(new Uint8ClampedArray(values.flatMap((v) => [v, 255 - v, 7, 255])), 4, 4), 0, 0);
  const draw = (side) => {
    const canvas = new HTMLCanvasElement(null, 'canvas');
    canvas.width = canvas.height = side;
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, side, side);
    return [...context.getImageData(0, 0, side, side).data];
  };
  // 2 x 2 blocks: (0, 16, 64, 80) and so on, means 40, 72, 168, 200.
  assert.deepEqual(
    draw(2).filter((_, i) => i % 4 === 0),
    [40, 72, 168, 200],
  );
  assert.deepEqual(draw(1), [120, 135, 7, 255]);
});

test('a second goto loads a new page, as a navigation does: a fresh clock, modules and globals', {
  skip: !windows && 'the page text uses the Windows UI face',
}, async () => {
  // A render's second pass reloads the shot's page in the same browser (render.mjs renderOnce); the native host kept
  // the first page's process, so the driver kept its clock at the first pass's last frame and the engine's frame delta
  // went negative (runner job 20261202-110000-016c-native-determinism).
  process.env.MARGO_NATIVE_BINDING = 'tests/support/fake-webgpu.mjs';
  const browser = await openNativeBrowser(),
    errors = [];
  try {
    const { page } = browser,
      url = `http://127.0.0.1:${browser.server.config.server.port}/tools/shot/test/native-page.html?image=/packages/headless/tests/fixtures/pngsuite/basn6a08.png`;
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(installShotDriver, {
      seed: 7,
      start: 1000,
      epoch: Date.UTC(2026, 0, 1),
      cell: [80, 45],
      cells: 1,
      out: [320, 180],
      msaa: 4,
      noise: [0],
      noiseSize: 1,
    });
    const load = async () => {
      await page.goto(url);
      await page.waitForFunction(() => globalThis.__margoShot.queued > 0, null, { timeout: 60_000, polling: 50 });
      return page.evaluate(() => ({ time: globalThis.__margoShot.time, random: globalThis.fixture.random }));
    };
    const first = await load(),
      pid = browser.pid;
    await page.evaluate(() => {
      globalThis.__margoShot.frame(1483);
      globalThis.leftOver = true;
    });
    const second = await load();
    assert.deepEqual(second, first);
    assert.equal(first.time, 1000);
    assert.notEqual(browser.pid, pid);
    assert.equal(await page.evaluate(() => globalThis.leftOver ?? null), null);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    delete process.env.MARGO_NATIVE_BINDING;
  }
});

test("a film's overlay UI lays out with the host's text and attaches its mirror and input to the canvas", {
  skip: !windows && 'the page text uses the Windows UI face',
}, async () => {
  // film.js attaches UiRenderer, whose accessibility mirror put its root after the canvas with Element.after, which the
  // host lacked (runner job 20261202-110000-016d-native-lt-full3).
  process.env.MARGO_NATIVE_BINDING = 'tests/support/fake-webgpu.mjs';
  const browser = await openNativeBrowser(),
    errors = [];
  try {
    const { page } = browser;
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
    await page.goto(`http://127.0.0.1:${browser.server.config.server.port}/tools/shot/test/native-ui.html`);
    await page.waitForFunction(() => globalThis.fixture, null, { timeout: 60_000, polling: 50 });
    const fixture = await page.evaluate(() => globalThis.fixture);
    assert.deepEqual(errors, []);
    assert.ok(
      fixture.measured.width > 200 && fixture.measured.width < 600,
      `the caption measures ${fixture.measured.width}`,
    );
    assert.ok(fixture.mirrored > 0);
  } finally {
    await browser.close();
    delete process.env.MARGO_NATIVE_BINDING;
  }
});

test('images decode on worker threads, and an idle pool never keeps the process alive', async () => {
  // Last Train's 71 train maps decoded one by one on the page's own thread took 2 min 50 s (runner job
  // 20261202-110000-016d-native-lt-full3); a browser decodes off the page's thread.
  const { DECODE_THREADS } = await import('../tools/shot/native-dom.mjs');
  assert.ok(DECODE_THREADS >= 1 && DECODE_THREADS <= 8);
  // Single quotes only: Windows splits a command-line argument at a double quote.
  const probe = [
    `const { createImageBitmap } = await import('${new URL('../tools/shot/native-dom.mjs', import.meta.url).href}');`,
    `const png = (await import('node:fs')).readFileSync(new URL('${new URL('../packages/headless/tests/fixtures/pngsuite/basn6a08.png', import.meta.url).href}'));`,
    'const bitmaps = await Promise.all([1, 2, 3].map(() => createImageBitmap(new Blob([png]))));',
    "console.log(bitmaps.map((b) => b.width + 'x' + b.height).join(' '));",
  ].join(' ');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '32x32 32x32 32x32');
});
