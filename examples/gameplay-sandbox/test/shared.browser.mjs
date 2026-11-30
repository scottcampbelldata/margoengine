import assert from 'node:assert/strict';
import { build, preview } from 'vite';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchBrowser, resolveBrowser } from '../../../scripts/lib/browser.mjs';
import { closeAll } from '../../../scripts/support/shutdown.mjs';
import { firefoxMediaPrefs } from '../../../scripts/support/media.js';
import { cloudTransmittance } from '@margoengine/sky/moonlight';

const root = resolve(import.meta.dirname, '..'),
  output = resolve(root, '../../test-results/gameplay-sandbox/shared-modules');
await mkdir(output, { recursive: true });
await build({ root, configFile: resolve(root, 'vite.config.ts'), logLevel: 'error' });
const server = await preview({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  preview: { port: 0, strictPort: true },
  logLevel: 'error',
});
const origin = new URL(server.resolvedUrls.local[0]).origin;
const browser = await launchBrowser({
  headless: true,
  // The shipped Firefox takes reduced motion from its launch settings alone (KB-FF-MEDIA1).
  firefoxUserPrefs: firefoxMediaPrefs({ reducedMotion: 'reduce' }),
  args: process.env.BROWSER_ARGS ? JSON.parse(process.env.BROWSER_ARGS) : ['--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }),
  errors = [],
  report = { checks: [], errors };
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
const population = (target = page) =>
  target.evaluate(async () => {
    const app = window.sandbox;
    if (!app.particles) return 0;
    const device = app.engine.gpu,
      state = app.particles.gpuState;
    const buffer = device.createBuffer({ size: 20, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(state.indirect, 0, buffer, 0, 20);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const count = new Uint32Array(buffer.getMappedRange())[1];
    buffer.unmap();
    buffer.destroy();
    return count;
  });
const lightClusters = () =>
  page.evaluate(async () => {
    const app = window.sandbox,
      device = app.engine.gpu,
      counts = app.lights.lightLists.counts;
    const buffer = device.createBuffer({ size: counts.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(counts, 0, buffer, 0, counts.size);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const values = Array.from(new Uint32Array(buffer.getMappedRange()));
    buffer.unmap();
    buffer.destroy();
    return values;
  });
const finiteScene = () =>
  page.evaluate(async () => {
    const app = window.sandbox,
      device = app.engine.gpu,
      texture = app.water.engine.plugins.get('bloom').sceneTexture,
      bytesPerRow = Math.ceil((texture.width * 8) / 256) * 256;
    const buffer = device.createBuffer({
        size: bytesPerRow * texture.height,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      encoder = device.createCommandEncoder();
    try {
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [texture.width, texture.height]);
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const values = new Uint16Array(buffer.getMappedRange());
      let invalid = 0;
      for (const value of values) if ((value & 0x7c00) === 0x7c00) invalid++;
      buffer.unmap();
      return invalid;
    } finally {
      buffer.destroy();
    }
  });
try {
  const failed = await browser.newPage({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
  try {
    const message =
      'Failed to compile the shader source, generated metal:\n' +
      '#include <metal_stdlib>\n'.repeat(300) +
      'error: test compiler failure at the end';
    await failed.addInitScript((message) => {
      // Init scripts also run in documents without WebGPU (Firefox exposes none there): patch only where it exists.
      if (typeof GPUDevice === 'undefined') return;
      GPUDevice.prototype.createComputePipeline = () => {
        throw new Error(message);
      };
    }, message);
    await failed.goto(origin);
    await failed.waitForFunction(() => document.body.classList.contains('failed'));
    assert.equal(
      await failed.locator('#status').textContent(),
      'A GPU shader could not compile. Open technical error details below.',
    );
    await failed.locator('#error-details summary').click();
    assert.equal(await failed.locator('#error-message').textContent(), message);
    assert.equal(await failed.locator('#controls').isVisible(), false);
    await failed.locator('#error-message').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    assert.ok(
      await failed
        .locator('#error-message')
        .evaluate(
          (element) => element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
        ),
    );
    await failed.screenshot({ path: resolve(output, 'mobile-shader-error.png') });
    report.checks.push('Mobile shader failure keeps complete selectable, scrollable diagnostics visible');
  } finally {
    await failed.close();
  }
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 664 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  });
  try {
    await mobile.addInitScript(() => {
      if (typeof GPUDevice === 'undefined') return;
      const audit = (window.msaaAudit = { textures: [], pipelines: [], passes: [] });
      for (const name of ['createTexture', 'createRenderPipeline', 'createRenderPipelineAsync']) {
        const create = GPUDevice.prototype[name];
        GPUDevice.prototype[name] = function (descriptor) {
          audit[name === 'createTexture' ? 'textures' : 'pipelines'].push(
            descriptor.sampleCount ?? descriptor.multisample?.count ?? 1,
          );
          return create.call(this, descriptor);
        };
      }
      const begin = GPUCommandEncoder.prototype.beginRenderPass;
      GPUCommandEncoder.prototype.beginRenderPass = function (descriptor) {
        audit.passes.push(
          Array.from(descriptor.colorAttachments, (a) => a && { resolve: !!a.resolveTarget, store: a.storeOp }),
        );
        return begin.call(this, descriptor);
      };
    });
    mobile.on('pageerror', (e) => errors.push(e.message));
    mobile.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await mobile.emulateMedia({ reducedMotion: 'reduce' });
    await mobile.goto(origin);
    await mobile.waitForFunction(() => window.sandbox || document.body.classList.contains('failed'), null, {
      timeout: 60000,
    });
    assert.ok(await mobile.evaluate(() => !!window.sandbox), await mobile.locator('#status').textContent());
    report.mobile = await mobile.evaluate(() => {
      const canvas = document.querySelector('canvas'),
        audit = window.msaaAudit;
      return {
        css: [canvas.clientWidth, canvas.clientHeight],
        buffer: [canvas.width, canvas.height],
        dpr: devicePixelRatio,
        effectiveDpr: canvas.width / canvas.clientWidth,
        // The audit saw the frame's GPU work, so the zero counts below are not an empty audit's.
        audited: [audit.textures.length, audit.pipelines.length, audit.passes.length],
        multisampledTextures: audit.textures.filter((n) => n !== 1).length,
        multisampledPipelines: audit.pipelines.filter((n) => n !== 1).length,
        resolves: audit.passes.flat().filter((a) => a?.resolve).length,
        discardedColors: audit.passes.flat().filter((a) => a?.store !== 'store').length,
      };
    });
    assert.ok(
      report.mobile.audited.every((n) => n > 0),
      `The MSAA audit saw textures, pipelines and passes: ${report.mobile.audited}`,
    );
    assert.equal(report.mobile.dpr, 3);
    // The phone tier caps the pixel ratio at 1 (`globalThis.margoLow = 1`, packages/quality/README.md, since c375bdf81a);
    // this check still asked for 2 (KB-SANDBOX-FFDPR1).
    assert.equal(report.mobile.effectiveDpr, 1);
    assert.deepEqual(report.mobile.buffer, report.mobile.css);
    for (const key of ['multisampledTextures', 'multisampledPipelines', 'resolves', 'discardedColors'])
      assert.equal(report.mobile[key], 0, key);
    assert.equal(await mobile.locator('#particles').inputValue(), '100000');
    assert.equal(await population(mobile), 100_000, 'Phone starts with the lighter particle tier');
    report.checks.push(
      'iPhone UA at DPR 3 uses DPR 1 buffers (the phone tier), only 1x textures/pipelines, stored color and zero resolves',
    );
    for (const count of [0, 100_000, 500_000, 1_000_000]) {
      await mobile.locator('#particles').selectOption(String(count));
      await mobile.evaluate(() => window.sandbox.engine.gpu.queue.onSubmittedWorkDone());
      assert.equal(await population(mobile), count);
    }
    await mobile.locator('#wireframe').check();
    await mobile.locator('#wireframe').uncheck();
    // Native Firefox emulates no touch (maxTouchPoints 0, and tap() sends no click) and has no CDP session: there the
    // mouse drives the same pointer events the sticks read (KB-SANDBOX-FFDPR1). Chromium keeps real touch input.
    const touches =
        resolveBrowser().engine === 'chromium' && (await mobile.evaluate(() => navigator.maxTouchPoints)) > 0,
      press = (selector) => (touches ? mobile.locator(selector).tap() : mobile.locator(selector).click());
    await press('#explore');
    assert.equal(await mobile.locator('#touch-controls').isVisible(), true);
    const stick = await mobile.getByRole('group', { name: 'look touch stick' }).boundingBox();
    const x = stick.x + stick.width / 2,
      y = stick.y + stick.height / 2;
    if (touches) {
      const touch = await mobile.context().newCDPSession(mobile);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y - stick.height * 0.4 }],
      });
      await mobile.waitForFunction(() => window.sandbox.state[5] < -0.3);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await touch.detach();
    } else {
      await mobile.mouse.move(x, y);
      await mobile.mouse.down();
      await mobile.mouse.move(x, y - stick.height * 0.4, { steps: 4 });
      await mobile.waitForFunction(() => window.sandbox.state[5] < -0.3);
      await mobile.mouse.up();
    }
    await mobile.waitForFunction(() => {
      const c = window.sandbox.engine.camera;
      return c.target[1] > c.position[1] + 2;
    });
    report.checks.push(`Touch look stick tilts upward across the horizon (${touches ? 'touch' : 'mouse pointer'})`);
    await press('#pause');
    assert.equal(await mobile.locator('#pause').getAttribute('aria-pressed'), 'true');
    await mobile.screenshot({ path: resolve(output, 'mobile-controls.png') });
    report.checks.push(
      'Touch layout starts, changes all particle tiers and wireframe, exposes movement sticks and pauses',
    );
  } finally {
    await mobile.close();
  }
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(origin + '/')
      ? route.continue()
      : route.abort(),
  );
  // The desktop full tier starts at 1M particles; without ?quality=high a desktop starts on the light tier (100k).
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(origin + '/?quality=high');
  await page.waitForFunction(() => window.sandbox || document.body.classList.contains('failed'), null, {
    timeout: 60000,
  });
  assert.ok(await page.evaluate(() => !!window.sandbox), await page.locator('#status').textContent());
  report.hardware = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter();
    return { description: a.info.description, vendor: a.info.vendor, fallback: a.info.isFallbackAdapter };
  });
  assert.equal(report.hardware.fallback, false);
  assert.equal(await population(), 1_000_000);
  report.checks.push('Initial particle population: 1,000,000');
  const off = await page.locator('#particles').evaluate((select) => {
    const app = window.sandbox,
      previous = app.particles,
      state = previous.gpuState,
      destroy = GPUBuffer.prototype.destroy;
    let released = 0;
    GPUBuffer.prototype.destroy = function () {
      if (this === state.particles || this === state.indirect) released++;
      return destroy.call(this);
    };
    try {
      select.value = '0';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      app.engine.render({ delta: 0 });
      return { detached: !app.engine.hasPlugin(previous.name), off: app.particles === undefined, released };
    } finally {
      GPUBuffer.prototype.destroy = destroy;
    }
  });
  assert.deepEqual(off, { detached: true, off: true, released: 2 });
  assert.equal(await population(), 0);
  await page.evaluate(async () => {
    const app = window.sandbox;
    await app.engine.rebootDevice();
    app.engine.render({ delta: 0 });
    await app.engine.gpu.queue.onSubmittedWorkDone();
  });
  assert.equal(await population(), 0, 'Device restoration re-enabled disabled particles');
  await page.locator('#particles').selectOption('100000');
  assert.equal(await population(), 100_000);
  await page.locator('#particles').selectOption('1000000');
  assert.equal(await population(), 1_000_000);
  report.checks.push(
    'Off removes particle passes and GPU buffers, survives restoration, and allows particles to be re-enabled',
  );
  assert.ok(Math.abs((await page.evaluate(() => window.sandbox.sky.options.hours)) - 17.57) < 1e-8);
  await page.waitForFunction(() => document.getElementById('sun-value').value === '17:34');
  await page.screenshot({ path: resolve(output, 'golden-hour.png') });
  report.checks.push('Initial shared lighting and atmosphere open at 17:34 golden hour');
  const visibleMoon = await page.evaluate(async () => {
    const app = window.sandbox;
    app.sky.options.hours = 0;
    app.sky.options.timeScale = 0;
    app.engine.render({ delta: 0 });
    await app.engine.gpu.queue.onSubmittedWorkDone();
    const c = app.engine.camera,
      m = c.matrix,
      p = Array.from(c.position, (v, i) => v + app.sky.moon[i] * 50);
    const clip = Array.from({ length: 4 }, (_, r) => p.reduce((sum, v, k) => sum + v * m[k * 4 + r], m[12 + r]));
    return { x: clip[0] / clip[3], y: clip[1] / clip[3], w: clip[3] };
  });
  assert.ok(
    visibleMoon.w > 0 && Math.abs(visibleMoon.x) < 0.9 && Math.abs(visibleMoon.y) < 0.95,
    'Moon must be inside the normal night view',
  );
  await page.waitForFunction(() => document.getElementById('sun-value').value === '00:00');
  await page.screenshot({ path: resolve(output, 'moon-normal-view.png') });
  await page.locator('#explore').click();
  await page.mouse.move(640, 450);
  await page.mouse.down();
  await page.mouse.move(640, 350, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(() => window.sandbox.state[5] < -0.15);
  await page.waitForFunction(() => {
    const c = window.sandbox.engine.camera;
    return c.target[1] > c.position[1] + 1;
  });
  await page.locator('#pause').click();
  const cameraClearance = await page.evaluate(() => {
    const a = window.sandbox,
      p = a.engine.camera.position;
    return p[1] - a.camera.options.ground(p[0], p[2]);
  });
  assert.ok(cameraClearance >= 0.65 - 1e-5, 'Looking up must keep the camera above terrain');
  await page.screenshot({ path: resolve(output, 'moon-look-up.png') });
  report.checks.push('Moon is visible without camera overrides; mouse drag looks up with terrain clearance');
  await page.evaluate(async () => {
    const a = window.sandbox;
    a.state[5] = 0.18;
    a.camera.setOrbitOffset(a.state[4], a.state[5], 14, 0.8);
    a.camera.update(3);
    a.engine.render({ delta: 0 });
    await a.engine.gpu.queue.onSubmittedWorkDone();
  });
  assert.equal(await page.locator('#sun').getAttribute('min'), '0');
  assert.equal(await page.locator('#sun').getAttribute('max'), '23.99');
  const clock = [];
  for (const [hours, time, label] of [
    [0, '00:00', 'Moon / night'],
    [12, '12:00', 'Sun / day'],
    [18, '18:00', 'Sun / day'],
    [21, '21:00', 'Moon / night'],
    [23.99, '23:59', 'Moon / night'],
  ]) {
    await page.locator('#sun').evaluate((input, hours) => {
      input.value = String(hours);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, hours);
    await page.waitForFunction((time) => document.getElementById('sun-value').value === time, time);
    assert.equal(await page.locator('#time-label').textContent(), label);
    assert.equal(
      await page.locator('#sun').getAttribute('aria-valuetext'),
      `${time}, ${label === 'Sun / day' ? 'day' : 'night'}`,
    );
    const value = await page.evaluate(async () => {
      const app = window.sandbox;
      await app.engine.gpu.queue.onSubmittedWorkDone();
      return {
        hours: app.sky.options.hours,
        night: app.sky.nightFactor,
        emission: app.procedural.emissiveIntensity(),
        porch: app.lights.intensityScale(),
      };
    });
    assert.ok(Math.abs(value.hours - hours) < 1e-8);
    assert.equal(value.emission, value.night);
    assert.equal(value.porch, value.night);
    if (hours === 12) {
      assert.equal(value.night, 0);
      assert.ok((await lightClusters()).every((count) => count === 0));
    }
    if (hours === 0 || hours === 21 || hours === 23.99) {
      assert.equal(value.night, 1);
      assert.ok((await lightClusters()).some((count) => count === 1));
    }
    if (hours === 18) assert.ok(value.night > 0 && value.night < 1);
    clock.push(value);
  }
  report.clock = clock;
  report.checks.push(
    'Paused full-day slider reaches midnight and 23:59, labels sun/moon, and fades shared emission/local lights together',
  );
  const lighting = await page.evaluate(async () => {
    const app = window.sandbox,
      result = [];
    app.engine.stop();
    app.sky.options.timeScale = 0;
    for (const hours of [12, 17 + 49 / 60, 17.9, 18, 18.2, 18 + 28 / 60, 21, 0, 6]) {
      app.sky.options.hours = hours;
      app.engine.render({ delta: 0 });
      await app.engine.gpu.queue.onSubmittedWorkDone();
      result.push({
        hours,
        sun: Array.from(app.sky.sun),
        moon: Array.from(app.sky.moon),
        light: Array.from(app.engine.lighting.direction),
        radiance: Array.from(app.engine.lighting.radiance),
        waterLights: Array.from(app.water.values.slice(112)),
        moonStrength: app.sky.values[31],
      });
    }
    app.sky.options.hours = 17.57;
    app.engine.render({ delta: 0 });
    return result;
  });
  for (const x of lighting) {
    if (x.hours === 12) {
      assert.deepEqual(x.light.slice(0, 3), x.sun);
      assert.equal(x.light[3], 6);
    } else if (x.sun[1] < 0) {
      // Once the sun is down the moon holds the light, as a whole body (its height here is 0.21).
      assert.deepEqual(x.light.slice(0, 3), x.moon);
      assert.ok(x.light[3] > 0);
    } else {
      // Dusk and dawn, the disc on the horizon included (06:00, 18:00): the sun's beam plus the twilight glow
      // (KB-TWILIGHT1, packages/sky/src/lighting.ts) light from the sun's vertical plane, above the horizon. This check
      // asked for the moon's 0.15 at 18:00, from before the twilight light; it never ran past KB-SANDBOX-FFDPR1.
      assert.ok(x.light[1] >= 0);
      assert.ok(Math.abs(x.light[0] * x.sun[2] - x.light[2] * x.sun[0]) < 1e-6, "In the sun's vertical plane");
      assert.ok(x.light[3] > 0);
    }
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(x.waterLights[i] - x.sun[i]) < 1e-6);
      assert.ok(Math.abs(x.waterLights[8 + i] - x.moon[i]) < 1e-6);
    }
    assert.equal(x.waterLights[11], x.moonStrength);
    if (x.sun[1] >= 0) assert.equal(x.moonStrength, 0, 'No moon disc or reflection while the sun is above the horizon');
    if (x.hours === 0 || x.hours === 21) {
      assert.deepEqual(x.light.slice(0, 3), x.moon);
      // The scene's moon intensity 0.6 under its 0.38 cloud cover (Kasten and Czeplak, Sky.moonUnderClouds).
      assert.equal(x.light[3], Math.fround(0.6 * cloudTransmittance(0.38)));
      assert.deepEqual(x.radiance.slice(0, 3), [0.25, 0.45, 0.75].map(Math.fround));
      assert.equal(x.radiance[3], Math.fround(0.09));
    }
  }
  report.lighting = lighting;
  report.checks.push(
    'Separate sun/moon glints share disc strength and stay off before sunset while PCSS cross-fades sun and moon',
  );
  const moonCascades = await page.evaluate(async () => {
    const app = window.sandbox,
      draw = app.procedural.drawShadow,
      cascades = [0, 0, 0, 0];
    app.procedural.drawShadow = function (context) {
      cascades[context.cascade]++;
      return draw.call(this, context);
    };
    try {
      app.sky.options.hours = 18.4667;
      app.engine.render({ delta: 0 });
      await app.engine.gpu.queue.onSubmittedWorkDone();
      return cascades;
    } finally {
      app.procedural.drawShadow = draw;
    }
  });
  assert.deepEqual(moonCascades, [1, 1, 1, 1]);
  report.checks.push('Procedural cabin and trees cast into all four moonlight PCSS cascades');
  const clusters = await lightClusters();
  assert.ok(clusters.some((count) => count === 1));
  assert.ok(clusters.every((count) => count <= 1));
  await page.waitForFunction(() => document.getElementById('sun-value').value === '18:28');
  await page.screenshot({ path: resolve(output, 'night-1828.png') });
  assert.equal(await finiteScene(), 0, 'Night HDR contains NaN or infinity');
  await page.evaluate(async () => {
    const app = window.sandbox;
    app.sky.options.hours = 0;
    app.engine.render({ delta: 0 });
    await app.engine.gpu.queue.onSubmittedWorkDone();
  });
  await page.waitForFunction(() => document.getElementById('sun-value').value === '00:00');
  await page.screenshot({ path: resolve(output, 'night.png') });
  const clearance = await page.evaluate(() => {
    const app = window.sandbox,
      rig = app.camera,
      offset = rig.offset.slice();
    rig.offset.set([0, -10, 14]);
    app.engine.render({ delta: 0 });
    const a = app.engine.camera.target,
      b = app.engine.camera.position;
    let margin = Infinity;
    for (let i = 1; i <= 6; i++) {
      const t = i / 6,
        x = a[0] + (b[0] - a[0]) * t,
        z = a[2] + (b[2] - a[2]) * t;
      margin = Math.min(margin, a[1] + (b[1] - a[1]) * t - rig.options.ground(x, z));
    }
    const result = { margin, offsetY: rig.offset[1] };
    rig.offset.set(offset);
    app.engine.render({ delta: 1 });
    return result;
  });
  assert.ok(clearance.margin >= 0.65 - 1e-5);
  assert.equal(clearance.offsetY, -10);
  report.checks.push('Shared camera clearance preserves requested offset');
  await page.evaluate(async () => {
    const app = window.sandbox;
    await app.engine.rebootDevice();
    app.engine.render({ delta: 0 });
    await app.engine.gpu.queue.onSubmittedWorkDone();
  });
  assert.equal(await population(), 1_000_000);
  report.checks.push('Restored particle population: 1,000,000 using package initialCount');
  assert.ok((await lightClusters()).some((count) => count === 1));
  report.checks.push('Porch point light populates GPU light lists before and after restoration');
  await page.locator('#sun').evaluate((input) => {
    input.value = '12';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.evaluate(() => window.sandbox.engine.gpu.queue.onSubmittedWorkDone());
  assert.ok((await lightClusters()).every((count) => count === 0));
  assert.equal(await page.evaluate(() => window.sandbox.procedural.emissiveIntensity()), 0);
  await page.locator('#sun').evaluate((input) => {
    input.value = '0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.evaluate(() => window.sandbox.engine.gpu.queue.onSubmittedWorkDone());
  assert.ok((await lightClusters()).some((count) => count === 1));
  report.checks.push('Day/night cabin light switching survives device restoration');
  await page.screenshot({ path: resolve(output, 'night-restored.png') });
  assert.equal(await finiteScene(), 0, 'Restored HDR contains NaN or infinity');
  await page.evaluate(async () => {
    const app = window.sandbox;
    app.sky.options.hours = 17.57;
    app.engine.render({ delta: 0 });
    await app.engine.gpu.queue.onSubmittedWorkDone();
  });
  await page.waitForFunction(() => document.getElementById('sun-value').value === '17:34');
  await page.screenshot({ path: resolve(output, 'scene.png') });
  await page.evaluate(() => {
    const app = window.sandbox;
    app.camera.dispose();
    app.sky.options.hours = 18.1;
    document.getElementById('particles').value = '100000';
    document.getElementById('particles').dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => document.getElementById('sun-value').value === '18:06');
  for (const [name, position, target] of [
    ['north', [0, 3, -61], [0, 0, -125]],
    ['east', [62, 3, 10], [125, 0, 10]],
    ['west', [-62, 3, 10], [-125, 0, 10]],
    ['south', [-9, 4, 31], [-9, 0, 100]],
  ]) {
    await page.evaluate(
      async ([position, target]) => {
        const app = window.sandbox;
        app.engine.camera.position = position;
        app.engine.camera.target = target;
        for (let i = 0; i < 60; i++) app.engine.render({ delta: 1 / 60 });
        await app.engine.gpu.queue.onSubmittedWorkDone();
      },
      [position, target],
    );
    await page.screenshot({ path: resolve(output, `back-water-${name}.png`) });
    assert.equal(await finiteScene(), 0, `${name} shore HDR contains NaN or infinity`);
  }
  await page.evaluate(async () => {
    const app = window.sandbox;
    app.sky.options.hours = 17.775;
    app.engine.camera.position = [-12, 8, 31];
    app.engine.camera.target = [-12, 1, 52];
    for (let i = 0; i < 60; i++) app.engine.render({ delta: 1 / 60 });
    await app.engine.gpu.queue.onSubmittedWorkDone();
  });
  await page.waitForFunction(() => document.getElementById('sun-value').value === '17:46');
  await page.screenshot({ path: resolve(output, 'natural-waves.png') });
  assert.equal(await finiteScene(), 0, 'Sunset shore HDR contains NaN or infinity');
  report.checks.push('Night, restored and all shore HDR targets remain finite with surf and fireflies');
  for (const [name, hours] of [
    ['day', 12],
    ['dusk', 18.34],
  ]) {
    await page.evaluate(async (hours) => {
      const app = window.sandbox;
      app.sky.options.hours = hours;
      app.engine.render({ delta: 0 });
      await app.engine.gpu.queue.onSubmittedWorkDone();
    }, hours);
    await page.waitForFunction(
      (value) => {
        window.sandbox.engine.render({ delta: 0 });
        return document.getElementById('sun-value').value === value;
      },
      name === 'day' ? '12:00' : '18:20',
    );
    await page.screenshot({ path: resolve(output, `cloud-horizon-${name}.png`) });
    assert.equal(await finiteScene(), 0, `${name} cloud horizon HDR contains NaN or infinity`);
  }
  for (const [name, hours] of [
    ['sun', 17],
    ['moon', 0],
  ]) {
    await page.evaluate(
      async ([name, hours]) => {
        const app = window.sandbox;
        app.sky.options.hours = hours;
        app.engine.camera.position = [-62, 3, 10];
        app.engine.camera.target =
          name === 'sun' ? [-115, 13, 10] : Array.from(app.sky.moon, (v, i) => [-62, 3, 10][i] + v * 50);
        app.engine.render({ delta: 0 });
        await app.engine.gpu.queue.onSubmittedWorkDone();
      },
      [name, hours],
    );
    await page.waitForFunction(
      (value) => document.getElementById('sun-value').value === value,
      name === 'sun' ? '17:00' : '00:00',
    );
    await page.screenshot({ path: resolve(output, `${name}-prominence.png`) });
    assert.equal(await finiteScene(), 0, `${name} disc HDR contains NaN or infinity`);
  }
  report.checks.push('Prominent sun/moon discs render through the shared HDR sky and bloom');
  for (const [name, hours] of [
    ['day', 12],
    ['night', 0],
  ]) {
    await page.evaluate(async (hours) => {
      const app = window.sandbox;
      app.sky.options.timeScale = 0;
      app.sky.options.hours = hours;
      app.engine.camera.position = [-13, 5.5, 36];
      app.engine.camera.target = [-10, 4, 23];
      app.engine.render({ delta: 0 });
      await app.engine.gpu.queue.onSubmittedWorkDone();
    }, hours);
    await page.waitForFunction(
      (value) => document.getElementById('sun-value').value === value,
      name === 'day' ? '12:00' : '00:00',
    );
    await page.screenshot({ path: resolve(output, `cabin-${name}.png`) });
    assert.equal(await finiteScene(), 0, `${name} cabin HDR contains NaN or infinity`);
  }
  report.checks.push(
    'Closed cabin seams and ambient-only occlusion render in day/night with detail wind and restored shadows',
  );
  const fogSamples = await page.evaluate(async () => {
    const app = window.sandbox,
      d = app.engine.gpu,
      fog = app.sky.options.fog,
      density = fog.density;
    app.engine.camera.position = [-12, 8, 31];
    app.engine.camera.target = [-12, 1, 52];
    const texture = app.engine.plugins.get('bloom').sceneTexture,
      ys = [140, 170, 220, 400],
      result = [];
    const half = (n) => {
      const exponent = (n >> 10) & 31,
        mantissa = n & 1023;
      return (n & 32768 ? -1 : 1) * (exponent ? (1 + mantissa / 1024) * 2 ** (exponent - 15) : mantissa * 2 ** -24);
    };
    try {
      for (const hours of [12, 17.57, 0]) {
        app.sky.options.hours = hours;
        const samples = [];
        for (const amount of [0, density, 1]) {
          fog.density = amount;
          app.engine.render({ delta: 0 });
          const buffer = d.createBuffer({
              size: ys.length * 256,
              usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
            }),
            encoder = d.createCommandEncoder();
          try {
            ys.forEach((y, i) =>
              encoder.copyTextureToBuffer(
                { texture, origin: [680, y] },
                { buffer, offset: i * 256, bytesPerRow: 256 },
                [1, 1],
              ),
            );
            d.queue.submit([encoder.finish()]);
            await buffer.mapAsync(GPUMapMode.READ);
            const bits = new Uint16Array(buffer.getMappedRange());
            samples.push(ys.map((_, i) => Array.from(bits.slice(i * 128, i * 128 + 3), half)));
            buffer.unmap();
          } finally {
            buffer.destroy();
          }
        }
        result.push({ hours, samples });
      }
    } finally {
      fog.density = density;
      app.engine.render({ delta: 0 });
    }
    return result;
  });
  report.fog = fogSamples;
  for (const {
    samples: [clear, haze, opaque],
  } of fogSamples) {
    for (const i of [0, 3]) assert.deepEqual(haze[i], clear[i], 'Fog must preserve the clear sky and nearby shore');
    const change = clear[1].reduce((sum, v, k) => sum + Math.abs(v - opaque[1][k]), 0);
    assert.ok(change > 0.001, 'Probe must see a distinct distant water colour');
    const error = haze[1].reduce((sum, v, k) => sum + Math.abs(v - opaque[1][k]), 0);
    assert.ok(error / change < 0.025, 'Distant water must converge to sky radiance');
    const delta = opaque[2].map((v, k) => v - clear[2][k]),
      factor =
        delta.reduce((sum, v, k) => sum + v * (haze[2][k] - clear[2][k]), 0) / delta.reduce((sum, v) => sum + v * v, 0);
    assert.ok(factor > 0.1 && factor < 0.4, 'Mid-distance haze must remain a partial blend as waves move');
    for (let k = 0; k < 3; k++)
      assert.ok(
        Math.abs(haze[2][k] - (clear[2][k] + delta[k] * factor)) < 0.003,
        'Mid-distance haze must blend smoothly in linear HDR',
      );
  }
  report.checks.push(
    'Day/golden/night GPU fog preserves nearby shores and sky, blends HDR smoothly and fades distant water into sky radiance',
  );
  assert.deepEqual(errors, []);
  report.checks.push('All four offshore views render coastal blending and the ocean horizon at 100k particles');
  report.checks.push('Terrain/PBR/shadow shaders render without WebGPU errors');
  console.log(JSON.stringify(report));
} finally {
  await writeFile(resolve(output, 'verification.json'), JSON.stringify(report, null, 2));
  await closeAll({ browser, servers: [server] });
}
