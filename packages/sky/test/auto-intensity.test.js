// KB-SKY-AUTOSCALE1: since KB-SKY-NIGHTGAIN1 step 3 the moon and the night dome are measured (2.5e-6 of the noon sun),
// so a day/night page lit at intensity 1 to 6 drew its night under half-float range, black. A sky left at its default
// intensity, 'auto', moves its own scale with the light by the measured twilight curve: the day's units by day, the lux
// scale at night, with no step between.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sky, SUN_ILLUMINANCE, autoIntensity, groundIlluminance } from '../dist/index.js';
import { ExposureMeter, meteredExposure } from '../dist/scenes.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const r = Math.PI / 180,
  luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2],
  // The largest finite half float, and the smallest normal one (below it values lose precision and flush to 0).
  HALF_MAX = 65504,
  HALF_NORMAL = 2 ** -14,
  // The sun disc the sky draws is 0.014 rad across its radius (SkyLookOptions.sunDiscSize 1); a disc carrying the
  // sun's illuminance E over that solid angle has radiance E / (pi 0.014^2).
  DISC = Math.PI * 0.014 * 0.014;

test("KB-SKY-AUTOSCALE1: autoIntensity follows the measured ground light, the day's units by day and lux at night", () => {
  assert.equal(autoIntensity(90 * r), 1);
  assert.equal(autoIntensity(4.6 * r), 1, 'the day while the night blend has not started');
  assert.equal(autoIntensity(-12 * r), SUN_ILLUMINANCE);
  assert.equal(autoIntensity(-90 * r), SUN_ILLUMINANCE);
  assert.equal(autoIntensity(30 * r, 3), 3, 'a day intensity of 3');
  // In between it holds the light on level ground at the level where the blend starts (the sun 4.59 degrees up).
  for (const d of [3, 0, -3, -6, -8, -9.5]) {
    const level = (groundIlluminance(d * r) * autoIntensity(d * r)) / SUN_ILLUMINANCE;
    assert.ok(Math.abs(level / (groundIlluminance(Math.asin(0.08)) / SUN_ILLUMINANCE) - 1) < 1e-9, `${d} degrees`);
  }
  // Continuous and never rising with the sun, checked every 0.01 degree.
  let previous = autoIntensity(-90 * r);
  for (let d = -90; d <= 90; d += 0.01) {
    const now = autoIntensity(d * r);
    assert.ok(now <= previous * (1 + 1e-12), `falls as the sun rises, ${d}`);
    // It moves at most as the light it holds: no faster than the ground light over the same step, and never 2%.
    const slope = groundIlluminance(d * r) / groundIlluminance((d - 0.01) * r);
    assert.ok(
      previous / now <= Math.max(1, slope) * (1 + 1e-9) && previous / now < 1.02,
      `no step at ${d.toFixed(2)}: ${previous} to ${now}`,
    );
    previous = now;
  }
  for (const bad of [NaN, Infinity]) assert.throws(() => autoIntensity(bad), RangeError);
  for (const bad of [0, -1, NaN, '2']) assert.throws(() => autoIntensity(0, bad), RangeError);
});

test('KB-SKY-AUTOSCALE1: by day the sun disc stays inside half-float range at every hour', () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array(4) };
  const sky = new Sky({ hours: 0, timeScale: 0, lighting: { moon: {} } });
  h.engine.use(sky);
  let up = 0,
    largest = 0;
  for (let minute = 0; minute < 24 * 60; minute += 2) {
    sky.options.hours = minute / 60;
    h.frame();
    assert.equal(sky.intensity, autoIntensity(Math.asin(sky.sun[1])));
    const disc = (sky.lights[0].direction[3] * Math.max(...sky.lights[0].radiance)) / DISC;
    if (sky.lights[0].direction[3] > 0) up++;
    largest = Math.max(largest, disc);
    assert.ok(disc < HALF_MAX, `${(minute / 60).toFixed(2)} h: the disc ${disc} past half-float range`);
  }
  assert.ok(up > 300 && largest > 1000, `the sun was up (${up} samples, disc up to ${largest})`);
  // The lux scale by day would put the disc far past it: why the scale moves at all.
  sky.options.hours = 12;
  sky.options.lighting.intensity = SUN_ILLUMINANCE;
  h.frame();
  assert.ok(sky.lights[0].direction[3] / DISC > HALF_MAX);
  h.cleanup();
});

test("KB-SKY-AUTOSCALE1: by night the sky's own moon and dark sky stay above the half-float normal floor", () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array(4) };
  const sky = new Sky({
    hours: 0,
    timeScale: 0,
    night: { moonDirection: [-0.45, 0.42, -1], moonPhase: 'full' },
    lighting: { moon: {} },
  });
  h.engine.use(sky);
  h.frame();
  assert.equal(sky.intensity, SUN_ILLUMINANCE, 'midnight on the lux scale');
  assert.equal(sky.luxScale, 1);
  const moon = sky.moonUnderClouds.direction[3] * luminance(sky.moonUnderClouds.radiance);
  assert.ok(moon > 0.1 && moon < 0.3, `the full moon 21 degrees up, ${moon} lux`);
  assert.equal(h.engine.lighting.direction[3], sky.moonUnderClouds.direction[3], 'the engine light takes it');
  // The dark sky's 2.5e-4 cd/m2 zenith and the moon's light are both normal half floats in these units.
  assert.ok(moon > HALF_NORMAL && 2.5147e-4 * sky.luxScale > HALF_NORMAL);
  // The same night at intensity 1, as the listed pages had it: the moon and the dome under the floor, drawn black.
  sky.options.lighting.intensity = 1;
  h.frame();
  const dim = sky.moonUnderClouds.direction[3] * luminance(sky.moonUnderClouds.radiance);
  assert.ok(dim < HALF_NORMAL && 2.5147e-4 * sky.luxScale < HALF_NORMAL, `intensity 1: ${dim}`);
  // Each hour of the night the moon's light stays a normal half float.
  sky.options.lighting.intensity = 'auto';
  for (const hours of [19.5, 20, 21, 22, 23, 0, 1, 2, 3, 4, 4.5]) {
    sky.options.hours = hours;
    h.frame();
    const lux = sky.moonUnderClouds.direction[3] * luminance(sky.moonUnderClouds.radiance);
    assert.ok(lux > HALF_NORMAL, `${hours} h: ${lux}`);
  }
  for (const bad of ['day', -1, NaN]) {
    sky.options.lighting.intensity = bad;
    assert.throws(() => h.frame(), RangeError);
  }
  sky.options.lighting.intensity = 'auto';
  sky.options.lighting.dayIntensity = 0;
  assert.throws(() => h.frame(), RangeError);
  h.cleanup();
});

test('KB-SKY-AUTOSCALE1: a running meter keeps the exposure continuous through a whole day as the scale moves', async () => {
  // A sky at 24 hours in 30 s (60 frames a second, 48 sky seconds a frame), its readings arriving three frames after
  // they are asked, over a scene whose own light holds at 50 lux, so every change in the picture (the level in scene
  // units times 2 to the exposure) is the meter's: the picture holds, though the scale moves up to 0.3 stop a frame at
  // dusk. Before KB-SKY-AUTOSCALE1 the exposure stood still between readings while the scale moved, a step of about a
  // stop.
  const plugins = new Map(),
    engine = {
      use: (plugin) => plugins.set(plugin.name, plugin),
      removePlugin: (name) => plugins.delete(name),
      onError(error) {
        throw error;
      },
      lighting: { direction: new Float32Array([0, 1, 0, 0]), radiance: new Float32Array([1, 1, 1]) },
    },
    pending = [],
    state = { intensity: 1, nightFactor: 0, units: 0 },
    sky = {
      options: { lighting: {} },
      get intensity() {
        return state.intensity;
      },
      get nightFactor() {
        return state.nightFactor;
      },
      // The light on level ground in scene units, as the frame asked of it drew it, three frames on.
      irradiance: () =>
        new Promise((resolve) => pending.push({ frames: 3, value: [state.units, state.units, state.units], resolve })),
    },
    tonemap = { options: { exposure: 0 } },
    meter = ExposureMeter.attach(engine, sky, tonemap),
    [plugin] = plugins.values(),
    flush = () => new Promise((resolve) => setImmediate(resolve));
  let previous,
    worst = 0,
    steepest = 0,
    lastScale = 1;
  for (let frame = 0; frame <= 1800; frame++) {
    const hours = (frame * 48) / 3600,
      // A sun overhead at noon and underfoot at midnight, rising at 6 h and setting at 18 h.
      elevation = Math.asin(-Math.cos((hours / 24) * 2 * Math.PI)),
      t = Math.max(0, Math.min(1, (Math.sin(elevation) + 0.12) / 0.2));
    state.intensity = autoIntensity(elevation);
    state.nightFactor = 1 - t * t * (3 - 2 * t);
    state.units = (50 * state.intensity) / SUN_ILLUMINANCE / Math.PI;
    if (frame > 0) steepest = Math.max(steepest, Math.abs(Math.log2(state.intensity / lastScale)));
    lastScale = state.intensity;
    plugin.onPreUpdate();
    const picture = Math.log2(state.units) + tonemap.options.exposure;
    if (frame > 10) worst = Math.max(worst, Math.abs(picture - previous));
    previous = picture;
    for (const p of pending.splice(0))
      if (--p.frames > 0) pending.push(p);
      else p.resolve(p.value);
    await flush();
  }
  assert.ok(steepest > 0.25, `the scale moved ${steepest} stops in a frame`);
  assert.ok(worst < 1e-9, `the picture stepped ${worst} stops in a frame`);
  // At midnight the exposure is the reading plus the night's two stops under.
  // `night` stops come in by the sky's night blend: all of them at midnight.
  const level = state.units;
  meter.options.night = -2;
  sky.irradiance = async () => [level, level, level];
  await meter.meter();
  assert.ok(Math.abs(tonemap.options.exposure - (meteredExposure([level, level, level]) - 2)) < 1e-9);
  state.nightFactor = 0.25;
  await meter.meter();
  assert.ok(Math.abs(tonemap.options.exposure - (meteredExposure([level, level, level]) - 0.5)) < 1e-9);
  meter.dispose();
  for (const bad of [-17, 17, NaN])
    assert.throws(() => new ExposureMeter(engine, sky, tonemap, { night: bad }), /night/);
});

test("KB-SKY-AUTOSCALE1: the look's glow and gradient keep the day's brightness while an 'auto' scale moves", () => {
  // The look's horizon glow and gradient are colours set by eye in sky units. On the night's lux scale they drew 57,000
  // times brighter than at the page's day intensity 1.9 (the-night-city's night dome read 196 in HDR on the GPU).
  const h = optionalGPU(),
    writes = [],
    queue = h.engine.gpu.queue,
    write = queue.writeBuffer;
  queue.writeBuffer = (buffer, offset, value, ...rest) => {
    if (offset === 288) writes.push(new Float32Array(value.buffer ?? value, value.byteOffset ?? 0, 48).slice());
    return write.call(queue, buffer, offset, value, ...rest);
  };
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array(4) };
  const sky = new Sky({
    hours: 0,
    timeScale: 0,
    look: { glowColor: [0.88, 0.35, 0.23], glowStrength: 0.3, gradientStrength: 0.5 },
    lighting: { intensity: 'auto', dayIntensity: 1.9, moon: {} },
  });
  h.engine.use(sky);
  const drawn = () => {
    h.frame();
    const v = writes.at(-1);
    // The glow's red and the first gradient stop's red as the picture draws them: sky units times the picture scale.
    return [v[24] * sky.pictureScale, v[40] * sky.pictureScale];
  };
  const auto = drawn();
  assert.equal(sky.intensity, SUN_ILLUMINANCE);
  sky.options.lighting.intensity = 1.9;
  const fixed = drawn();
  for (let i = 0; i < 2; i++)
    assert.ok(fixed[i] > 0 && Math.abs(auto[i] / fixed[i] - 1) < 1e-5, `${auto} against ${fixed}`);
  // A fixed intensity writes the look as it is.
  assert.ok(Math.abs(writes.at(-1)[24] - 0.88 * 0.3) < 1e-6);
  queue.writeBuffer = write;
  h.cleanup();
});
