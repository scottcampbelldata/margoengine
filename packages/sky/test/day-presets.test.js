import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY_PRESETS, applyDayPreset, dayLight, dayPreset, dayPresetNames } from '../dist/day-presets.js';
import { SUN_ILLUMINANCE, Sky, groundIlluminance } from '../dist/index.js';
import { DARK_SKY } from '../dist/night.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const close = (a, b, eps, what) =>
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${what}: ${a} against ${b}`));

test('the four presets are frozen, named in order, and give fresh sky options each call', () => {
  assert.deepEqual(dayPresetNames, ['noon', 'goldenHour', 'overcast', 'dawn']);
  assert.deepEqual(Object.keys(DAY_PRESETS), dayPresetNames);
  for (const name of dayPresetNames) {
    assert.ok(Object.isFrozen(DAY_PRESETS[name]) && Object.isFrozen(DAY_PRESETS[name].ambient), name);
    const a = dayPreset(name),
      b = dayPreset(name);
    assert.notEqual(a, b);
    assert.deepEqual(a, b);
    assert.equal(a.timeScale, 0, 'the clock is held');
    assert.ok(Math.abs(Math.hypot(...a.sunDirection) - 1) < 1e-6);
    assert.equal(a.lighting.intensity, DAY_PRESETS[name].intensity);
  }
  // Noon high in the south, golden hour low in the west, dawn on the eastern horizon.
  assert.ok(dayPreset('noon').sunDirection[1] > 0.9);
  assert.ok(dayPreset('goldenHour').sunDirection[0] < -0.99);
  assert.ok(dayPreset('dawn').sunDirection[0] > 0.99);
  assert.equal(dayPreset('noon').clouds, undefined, 'a clear noon draws no cloud sheet');
  assert.equal(dayPreset('overcast').clouds.coverage, 1);
  assert.throws(() => dayPreset('midnight'), /Unknown day preset "midnight"; use one of noon, goldenHour/);
  assert.throws(() => dayPreset({ ...DAY_PRESETS.noon, elevation: 95 }), /Invalid day preset/);
  assert.throws(() => dayPreset({ ...DAY_PRESETS.noon, ambient: [1, 1] }), /Invalid day preset/);
  assert.throws(() => dayPreset('toString'), /Unknown day preset/, 'inherited names are not presets');
  assert.equal(dayPreset({ ...DAY_PRESETS.noon, elevation: 30 }).sunDirection[1].toFixed(6), '0.500000');
});

test('the light matches the sky: warm and dimmed low down, faint through overcast', () => {
  const noon = dayLight('noon'),
    golden = dayLight('goldenHour'),
    overcast = dayLight('overcast'),
    dawn = dayLight('dawn');
  // At 70 degrees the air takes a few percent; at 5 and 1 degree it reddens the sun (red stays 1, blue falls).
  assert.ok(noon.intensity > 4.8 && noon.intensity <= 5, `noon ${noon.intensity}`);
  assert.equal(Math.max(...golden.color), golden.color[0]);
  assert.ok(golden.color[2] < 0.6 * noon.color[2], `golden hour is warm: ${golden.color}`);
  assert.ok(dawn.color[2] < golden.color[2] && dawn.intensity < golden.intensity, `dawn lower still: ${dawn.color}`);
  // Overcast: the cloud hides the sun, so a tenth of the direct light. Its diffuse floor stays under the light its
  // ground (albedo 0.2) reflects onto a surface facing down with the sun at 45 degrees, 0.2 x 0.389 (the level
  // ground's sky light over pi, night-check day-presets), so the sky's light keeps its direction (KB-SKY-FLOOR1).
  assert.ok(overcast.intensity < 0.15 * noon.intensity);
  for (const v of overcast.ambient) assert.ok(v < 0.2 * 0.389, `overcast floor ${overcast.ambient}`);
  // Set in the west below the horizon: no direct light at all.
  assert.equal(dayLight({ ...DAY_PRESETS.goldenHour, elevation: -5 }).intensity, 0);
});

test('KB-SKY-DAWNFLOOR1: every preset floor stays under a fifth of the measured light on level ground', () => {
  // The floor is the least light a side gets (a max with the sky's own), so above the ground's reflected light it
  // replaces the sky's light and its direction: dawn's 0.065 blue was 3.6 times all of USNO's measured light on level
  // ground with the sun 1 degree up (1,234 lux, 0.018 at intensity 5), so after KB-SKY-LOWSUNLEVEL1 its blue painted
  // the wall facing the sun (red over blue 1.21, under 2x noon's) and the underside. The bound is the KB-SKY-FLOOR1
  // rule: a fifth of the level ground's light (groundIlluminance, Janiczek and DeYoung, USNO Circular 171, 1987, with
  // Kasten and Czeplak's cloud share), in the preset's units (intensity / SUN_ILLUMINANCE per lux), over pi.
  for (const name of dayPresetNames) {
    const p = DAY_PRESETS[name],
      lux = groundIlluminance((p.elevation * Math.PI) / 180, { cloudCover: p.clouds, turbidity: p.turbidity }),
      fifth = (0.2 * lux * p.intensity) / SUN_ILLUMINANCE / Math.PI;
    for (const v of p.ambient) assert.ok(v < fifth, `${name} floor ${p.ambient} against ${fifth.toFixed(4)}`);
  }
});

// The sun is set in onPreUpdate; the ambient half needs core's real PBR shader, which the GPU check covers.
const update = (sky) => sky.onPreUpdate(0);
const harness = () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array(4) };
  return h;
};

test('a Sky built from a preset drives the engine sun with exactly the preset light', () => {
  for (const name of dayPresetNames) {
    const h = harness();
    const sky = new Sky(dayPreset(name)),
      light = dayLight(name);
    try {
      h.engine.use(sky);
      update(sky);
      close([...sky.lights[0].direction.slice(0, 3)], light.direction, 1e-6, `${name} direction`);
      close([...sky.lights[0].radiance.slice(0, 3)], light.color, 1e-5, `${name} colour`);
      close([sky.lights[0].direction[3]], [light.intensity], 1e-5, `${name} strength`);
    } finally {
      sky.dispose();
    }
  }
});

test('applyDayPreset switches a running sky, dropping a cloud sheet the preset lacks and keeping fog', () => {
  const h = harness(),
    fog = { depth: () => undefined, density: 0.01 };
  const sky = new Sky({ ...dayPreset('overcast'), fog });
  try {
    h.engine.use(sky);
    update(sky);
    applyDayPreset(sky, 'noon');
    assert.equal(sky.options.clouds, undefined);
    assert.equal(sky.options.fog, fog);
    update(sky);
    close([sky.lights[0].direction[3]], [dayLight('noon').intensity], 1e-5, 'noon after switching');
    applyDayPreset(sky, 'goldenHour');
    assert.equal(sky.options.clouds.coverage, 0.2);
    update(sky);
    close([...sky.lights[0].radiance.slice(0, 3)], dayLight('goldenHour').color, 1e-5, 'golden hour after switching');
    assert.throws(() => applyDayPreset(sky, 'dusk'), /Unknown day preset/);
  } finally {
    sky.dispose();
  }
});

test('KB-SCENES-NIGHTSUN1: a preset with the sun below the horizon draws the night and lights by the moon', () => {
  for (const name of dayPresetNames) {
    const o = dayPreset(name);
    assert.equal('night' in o, false, `${name}: the sun is up, no night`);
    assert.equal('moon' in o.lighting, false, `${name}: no moonlight`);
  }
  const o = dayPreset({ ...DAY_PRESETS.noon, elevation: -20 });
  assert.deepEqual(o.night, {}, 'stars and a phased moon at their defaults');
  // KB-SKY-NIGHTGAIN1 step 4: the night's floor is the dark sky's zenith luminance (79 nL) at the preset's scale, not
  // 0.01 to 0.03 units at every intensity (on the lux scale 60 times the dark sky).
  const floor = o.lighting.ambient.night,
    y = 0.2126 * floor[0] + 0.7152 * floor[1] + 0.0722 * floor[2];
  assert.ok(Math.abs(y / ((DARK_SKY.zenith * o.lighting.intensity) / SUN_ILLUMINANCE) - 1) < 1e-4, `floor ${floor}`);
  assert.ok(floor[2] > floor[0], 'the night blue');
  assert.deepEqual(o.lighting.moon, {}, "the sky's own moonlight");
  assert.ok(o.sunDirection[1] < 0, 'the sun stays below the horizon');
  assert.doesNotThrow(() => new Sky(o), 'the sky takes the night options');
});
