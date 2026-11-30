import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY_PRESETS } from '../dist/day-presets.js';
import {
  ExposureMeter,
  NIGHT_COMPENSATION,
  PresetScene,
  SCENE_PRESETS,
  meteredExposure,
  scenePresetNames,
  sunScene,
} from '../dist/scenes.js';
import { SUN_ILLUMINANCE } from '../dist/index.js';

test('the scene presets pair each day preset with fog, bloom and a grade, frozen', () => {
  assert.deepEqual(scenePresetNames, ['noon', 'goldenHour', 'overcast', 'dawn']);
  assert.deepEqual(Object.keys(SCENE_PRESETS), scenePresetNames);
  for (const name of scenePresetNames) {
    const p = SCENE_PRESETS[name];
    assert.equal(p.day, DAY_PRESETS[name], `${name} uses its day preset`);
    assert.ok(Object.isFrozen(p) && Object.isFrozen(p.bloom) && Object.isFrozen(p.tonemap), name);
  }
  // Fog from visibility (Koschmieder: 2% contrast at 3.912 / density): 20 km, 10 km, 2 km and 600 m.
  const visibility = (name) => 3.912 / SCENE_PRESETS[name].fog;
  assert.deepEqual(
    scenePresetNames.map((n) => Math.round(visibility(n))),
    [20000, 10000, 2000, 600],
  );
  // The grade lifts the dimmer scenes back toward noon: more exposure where the presets light the ground less.
  const e = (n) => SCENE_PRESETS[n].tonemap.exposure;
  assert.ok(
    e('noon') < 0 && e('goldenHour') > e('overcast') && e('overcast') > e('noon') && e('dawn') > e('goldenHour'),
  );
});

test('KB-SKY-AGXSAND1: each preset exposure is the incident reading of its own light, a grey card on 0.18', () => {
  // An 18% card under level-ground light L (radiance per unit albedo) reads 0.18 L; the exposure puts it on 0.18.
  assert.equal(meteredExposure([1, 1, 1]), 0);
  assert.ok(Math.abs(meteredExposure([0.25, 0.25, 0.25]) - 2) < 1e-12);
  assert.ok(Math.abs(meteredExposure([0, 1 / 0.7152, 0])) < 1e-12, 'Rec. 709 luminance weights');
  // The level-ground light each preset's sky and sun gave on a real GPU (night-check scenes, read again 2026-11-30
  // after KB-SKY-LOWSUNLEVEL1 lowered the low sun's sky light; KB-SCENES-METERSTALE1, and dawn again once its floor
  // fell under that light, KB-SKY-DAWNFLOOR1): the presets store that reading.
  // Overcast was +2.3, set by eye on Neutral: 1.1 stops over it, the grey-white sand.
  // Read again after KB-SKY-TURBIDLEVEL1 held every turbidity to the one measured sky light (was 1.776, 0.1293, 0.3737, 0.0525).
  const level = { noon: 1.753, goldenHour: 0.0898, overcast: 0.2817, dawn: 0.0422 };
  for (const name of scenePresetNames) {
    const want = meteredExposure([level[name], level[name], level[name]]);
    assert.ok(Math.abs(SCENE_PRESETS[name].tonemap.exposure - want) < 0.02, `${name}: ${want}`);
  }
  for (const bad of [[1, 1], [1, -1, 1], [1, Number.NaN, 1], [0, 0, 0], 'grey'])
    assert.throws(() => meteredExposure(bad), RangeError);
  assert.throws(() => PresetScene.attach({ use() {} }, 'noon', { meter: 'yes' }), /meter must be true or false/);
});

test('invalid presets throw before anything is attached', () => {
  const engine = {
    use() {
      throw new Error('nothing may be attached');
    },
  };
  assert.throws(() => PresetScene.attach(engine, 'night'), /Unknown scene preset "night"; use one of noon/);
  assert.throws(() => PresetScene.attach(engine, 'constructor'), /Unknown scene preset/);
  assert.throws(() => PresetScene.attach(engine, { ...SCENE_PRESETS.noon, fog: 2 }), /Invalid scene preset/);
  assert.throws(
    () =>
      PresetScene.attach(engine, {
        ...SCENE_PRESETS.noon,
        tonemap: { ...SCENE_PRESETS.noon.tonemap, temperature: 100 },
      }),
    /Invalid scene preset/,
  );
});

test('KB-SCENES-NIGHTSUN1: sunScene keeps the sun where it is and gives a night below the horizon', async () => {
  const { sunScene } = await import('../dist/scenes.js');
  const high = sunScene(200, 55),
    low = sunScene(260, 8),
    night = sunScene(330, -25);
  assert.deepEqual([high.day.azimuth, high.day.elevation], [200, 55]);
  assert.deepEqual(high.tonemap, SCENE_PRESETS.noon.tonemap, 'a high sun has the noon grade');
  assert.deepEqual([low.day.azimuth, low.day.elevation], [260, 8]);
  assert.deepEqual(low.tonemap, SCENE_PRESETS.goldenHour.tonemap, 'a low sun has the golden-hour grade');
  assert.deepEqual(
    [night.day.azimuth, night.day.elevation],
    [330, -25],
    'the night sun is not lifted above the horizon',
  );
  assert.ok(night.tonemap.temperature < SCENE_PRESETS.noon.tonemap.temperature, 'the night grade is cooler');
  assert.ok(night.tonemap.exposure > 0, 'the night grade opens up to read the moonlit ground');
  assert.ok(Object.isFrozen(night) && Object.isFrozen(night.day));
  assert.throws(() => sunScene(0, 91), RangeError);
  assert.throws(() => sunScene(Number.NaN, 0), RangeError);
});

test('KB-SKY-NIGHTGAIN1: a sunScene night is lit in lux and metered two stops under the reading', () => {
  const night = sunScene(330, -25),
    day = sunScene(200, 55);
  // One engine unit a lux: the moon's measured lux and fires' real light share the scale, inside half-float range.
  assert.equal(night.day.intensity, SUN_ILLUMINANCE);
  assert.equal(day.day.intensity, 5, 'the day keeps its intensity');
  // Day for night: two stops under the meter by default, an option on sunScene.
  assert.equal(NIGHT_COMPENSATION, -2);
  assert.deepEqual(night.meter, { compensation: -2 });
  assert.equal(day.meter, undefined, 'a day preset keeps its stored exposure');
  assert.deepEqual(sunScene(330, -25, { nightCompensation: -1.5 }).meter, { compensation: -1.5 });
  // Before the first reading: a clear full moon at the zenith (0.2675 lux on the ground) less the two stops.
  const moon = 0.2675 / Math.PI;
  assert.ok(Math.abs(night.tonemap.exposure - (meteredExposure([moon, moon, moon]) - 2)) < 1e-12);
  assert.ok(Object.isFrozen(night.meter));
  for (const bad of [-17, 17, Number.NaN, '2'])
    assert.throws(() => sunScene(0, -10, { nightCompensation: bad }), /nightCompensation/);
  const engine = {
    use() {
      throw new Error('nothing may be attached');
    },
  };
  assert.throws(() => PresetScene.attach(engine, { ...night, meter: { compensation: 20 } }), /meter compensation/);
  assert.throws(() => PresetScene.attach(engine, { ...night, meter: 'on' }), /Invalid scene preset/);
});

test('every scene preset and sunScene draw on AgX, so warm light keeps its blue channel (KB-SCENES-NEUTRALCLIP1)', () => {
  for (const name of scenePresetNames) assert.equal(SCENE_PRESETS[name].tonemap.curve, 'agx', name);
  for (const elevation of [60, 10, -25])
    assert.equal(sunScene(120, elevation).tonemap.curve, 'agx', `sun ${elevation}`);
});

test('a scene preset may name its display curve, checked before anything is attached (KB-SCENES-TVTONE1)', () => {
  const engine = {
      use() {
        throw new Error('attached');
      },
    },
    curve = (c) => ({ ...SCENE_PRESETS.noon, tonemap: { ...SCENE_PRESETS.noon.tonemap, curve: c } });
  assert.throws(() => PresetScene.attach(engine, curve('filmic')), /Invalid scene preset.*curve of agx/);
  // A valid curve passes the check and reaches the attach.
  for (const c of ['agx', 'neutral', 'linear'])
    assert.throws(
      () => PresetScene.attach(engine, curve(c)),
      (e) => !/Invalid scene preset/.test(e.message),
    );
});

// KB-SKY-NIGHTGAIN1 step 5: a page with its own sky and grade (the Fitzgerald page) exposed its night by eye (ev 1.5, a
// sky gain and hand-set nits). ExposureMeter meters any sky as PresetScene meters its presets.
test('KB-SKY-NIGHTGAIN1: ExposureMeter meters any sky and grade from the light on level ground, with its compensation', async () => {
  const plugins = new Map(),
    moonLux = 0.05,
    engine = {
      use(plugin) {
        plugins.set(plugin.name, plugin);
      },
      removePlugin(name) {
        plugins.delete(name);
      },
      onError(error) {
        throw error;
      },
      // The moon 30 degrees up: its beam on level ground is moonLux x sin 30.
      lighting: {
        direction: new Float32Array([0, 0.5, Math.sqrt(0.75), moonLux]),
        radiance: new Float32Array([1, 1, 1]),
      },
    },
    dome = 0.002,
    sky = {
      options: { lighting: { intensity: SUN_ILLUMINANCE } },
      get intensity() {
        return this.options.lighting.intensity;
      },
      nightFactor: 1,
      irradiance: async () => [dome, dome, dome],
    },
    tonemap = { options: { exposure: 0 } },
    nightVision = { options: { luminance: 0 } };
  const meter = new ExposureMeter(engine, sky, tonemap, { compensation: NIGHT_COMPENSATION, nightVision });
  assert.equal(meter.running, false);
  const level = dome + (moonLux * 0.5) / Math.PI,
    want = meteredExposure([level, level, level]) - 2;
  assert.ok(Math.abs((await meter.meter()) - want) < 1e-6);
  assert.ok(Math.abs(tonemap.options.exposure - want) < 1e-6);
  assert.equal(nightVision.options.luminance, 1, 'one unit is a cd/m2 on the lux scale');
  sky.options.lighting.intensity = 5;
  meter.start();
  assert.equal(meter.running, true);
  assert.equal(plugins.size, 1);
  const [plugin] = plugins.values();
  plugin.onPreUpdate();
  assert.ok(Math.abs(nightVision.options.luminance - SUN_ILLUMINANCE / 5) < 1e-9);
  meter.options.compensation = 0;
  await meter.meter();
  assert.ok(Math.abs(tonemap.options.exposure - (want + 2)) < 1e-6);
  // No light at all: the meter's end of range, not a throw every frame.
  engine.lighting.direction[3] = 0;
  sky.irradiance = async () => [0, 0, 0];
  assert.equal(await meter.meter(), 16);
  meter.stop();
  assert.equal(plugins.size, 0);
  meter.dispose();
  meter.dispose();
  await assert.rejects(() => meter.meter(), /disposed/);
  assert.throws(() => meter.start(), /disposed/);
  for (const bad of [-17, 17, Number.NaN, '2'])
    assert.throws(() => new ExposureMeter(engine, sky, tonemap, { compensation: bad }), /compensation/);
  const attached = ExposureMeter.attach(engine, sky, tonemap);
  assert.equal(attached.running, true);
  attached.dispose();
  assert.equal(plugins.size, 0);
});
