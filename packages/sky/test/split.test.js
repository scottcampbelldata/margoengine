// Recorded again with KB-SKY-BARECLOUD1 (2026-11-30): under a cloud sheet the fog's fill below the horizon takes the
// sheet at the horizon and not the cloud underside's share, so the fog WGSL moved; the same commands and uploads, and
// only bare pixels below the horizon under a sky-coloured haze draw differently.
// Recorded again with KB-FILMS-TREELINESTILLS1 (2026-11-30): the fog's uniform gained the aerosol row (fog[20]) and its
// WGSL the haze's own light (hazeOwn), so every trace with fog (night-fog, stage-sky, afterlight, meadow, preetham and
// preetham-clouds-fog) changed text and uploads; a sky-coloured haze under its own aerosol light draws differently.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Sky } from '../dist/index.js';
import { Sky as Base } from '../dist/base.js';
import { trace, configs } from './traces.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
const entries = Object.fromEntries(
  await Promise.all(
    ['preetham', 'bruneton', 'clouds', 'night', 'fog', 'reflection', 'lighting'].map(async (name) => [
      name,
      (await import(`../dist/${name}.js`))[name],
    ]),
  ),
);
const fixtures = JSON.parse(await readFile(new URL('./fixtures/traces.json', import.meta.url), 'utf8'));
const pick = (names) => Object.fromEntries(names.map((name) => [name, entries[name]]));

// afterlight and meadow light the scene: recorded again with KB-SKY-SUNUNITS1 (2026-11-17, the light map scaled into the
// sun's units, same commands); every other trace is unchanged. All recorded again with KB-SKY-OVERCAST1 (2026-11-17):
// the cloud WGSL gained the overcast deck and the clouds' uniform its transmission; the same commands in every trace.
// afterlight and meadow recorded again with KB-SKY-FLOOR1 (2026-11-18): the light buffer gained the ground row and the
// projection the ground's light; the same commands in every trace.
// night-fog, afterlight and preetham-clouds-fog recorded again with the fog's cloud haze (2026-11-24): the fog WGSL mixes
// in the light under a cloud cover; the same commands in every trace.
// night-fog, stage-sky, afterlight, meadow, preetham and preetham-clouds-fog recorded again with KB-SKY-OVERCAST2
// (2026-11-24): the cloud WGSL's deck and the fog under it take the clear sky's own light (clearSkyLevel); WGSL text
// only, the same commands and uploads in every trace.
// The same six recorded again with KB-SKY-HOLES-KH1 (2026-11-26): the cloud sheet's optical depth goes as its depth to
// the 5/3 and the element's own depth shades its sunlight; WGSL text only, the same commands in every trace.
// afterlight and meadow recorded again with KB-LOOK-TV-PALL1 (2026-11-26): the light buffer is also a copy source, for
// Sky.irradiance(); its usage flags only, the same commands, WGSL and uploads in every trace.
// Recorded again with the fog's exponential height falloff (2026-11-27, scaleHeight and base): the fog WGSL gained the
// closed-form term (run only with a scaleHeight) and its uniform one vec4; the same commands in every trace.
// night-fog, afterlight and preetham-clouds-fog recorded again with KB-SKY-PALLFALLOFF1 (2026-11-27): the fog WGSL
// gained the fire spots' haze and its uniform sixteen zero vec4s; the same commands in every trace.
// afterlight and meadow recorded again with KB-SKY-SANDGREY1 (2026-11-27): a sky that lights the scene draws in the
// engine light's units (the exposure float and the light buffer's scale); uploads only, the same commands and WGSL.
// Recorded again with KB-SKY-OBLIQUE1 (2026-11-27): every sky view ray turns round when its unprojected point lies
// behind the eye (a planar reflection's oblique near plane); WGSL text only, the same commands and uploads.
// night-fog, afterlight and preetham-clouds-fog recorded again with KB-SKY-BAREBELOW1 (2026-11-28): the fog WGSL fogs
// a bare pixel below the horizon to infinity; WGSL text only, the same commands and uploads.
// night-fog, afterlight and preetham-clouds-fog recorded again with KB-SKY-HAZETINT1 (2582a438c1, 2026-11-28): the fog
// WGSL gained the clear air's blue share of a sky-coloured haze and its uniform floats 10 and 11; night-fog's fixed
// colour writes them 0 (WGSL text only), the other two upload their share; the same commands in every trace.
// night-fog, stage-sky, afterlight, meadow, preetham and preetham-clouds-fog recorded again with KB-SKY-LEVELNIGHT1
// (2026-11-30): 0bedd1500d (KB-SKY-LOWSUNLEVEL1) gave the Preetham WGSL its level in clouds.w and wrote it without
// recording these, and wrote it at full night too, where a sky without the Preetham feature writes 1 (the second test
// failed on night-fog's frame); at full night the level is now 1, never read there. WGSL text and uploads, the same
// commands in every trace.
// The same six recorded again with KB-SKY-DECKAUREOLE1 (2026-11-30): the deck's clear-sky quadrature holds the haze's
// Mie phase at a 25 degree cone about the sun and adds the excess apart (aureole.ts): Bruneton's phaseSky and the
// deck's hooks, no-op hooks under Preetham. WGSL text only, the same commands and uploads in every trace.
test('the full Sky records exactly the GPU work, WGSL and uploads of the recorded traces', () => {
  for (const name of Object.keys(configs)) {
    const h = trace(Sky, name);
    assert.equal(h.digest(), fixtures[name].digest, name);
    assert.equal(h.commands().length, fixtures[name].commands, name);
  }
});

test('a sky built from only the features a scene uses uploads and encodes the same commands', () => {
  for (const [name, config] of Object.entries(configs)) {
    const full = trace(Sky, name),
      narrow = trace(Base, name, pick(config.features)),
      code = [...narrow.shaders.values()].join('\n');
    // Without Bruneton its scattering table is neither allocated nor bound; everything else is identical.
    const strip = (line) =>
      config.features.includes('bruneton') ? line : line.replace(/1=texture\(128,256,rgba16float,1,12\)#\d+,/, '');
    assert.deepEqual(narrow.commands('short'), full.commands('short').map(strip), name);
    assert.ok(narrow.created.length <= full.created.length, name);
    for (const [feature, marker] of [
      ['preetham', 'fn preetham('],
      ['bruneton', 'fn lookup('],
      ['clouds', 'fn cloudNoise('],
      ['night', 'fn stylizedNight('],
      ['fog', 'fogFragment'],
      ['reflection', 'reflectSky'],
    ])
      assert.equal(code.includes(marker), config.features.includes(feature), `${name}: ${feature}`);
    if (!config.features.includes('bruneton'))
      assert.ok(!narrow.created.some((r) => r.startsWith('texture(128,256')), 'No Bruneton tables without Bruneton');
  }
});

test('options and models that need a missing feature throw instead of rendering something else', () => {
  for (const key of ['clouds', 'fog', 'night', 'lighting'])
    assert.throws(
      () => new Base({ hours: 0, timeScale: 0, [key]: { depth: () => undefined } }),
      new RegExp(`Sky ${key} needs ${key} from @margoengine/sky/${key}`),
    );
  assert.throws(() => new Base({ model: 'bruneton' }, pick(['preetham'])), /model 'bruneton' needs bruneton/);
  assert.throws(
    () => new Base({}, pick(['bruneton'])),
    /model 'preetham' needs preetham/,
    'Preetham stays the default model',
  );
  assert.throws(() => new Base({ model: 'preetham' }), /needs preetham/);
  assert.throws(
    () => new Base({ clouds: null }, pick(['clouds'])),
    /Invalid sky clouds/,
    'Feature validation still runs',
  );
  const night = new Base({ hours: 0, timeScale: 0, night: {} }, pick(['night']));
  night.onPreUpdate(0);
  assert.equal(night.nightFactor, 1);
  night.options.hours = 12;
  assert.throws(() => night.onPreUpdate(0), /Daylight needs a day model/);
  const h = optionalGPU(),
    plain = new Base({ hours: 0, timeScale: 0 });
  h.engine.use(plain);
  h.frame();
  assert.equal(plain.reflectionTexture, undefined, 'Reflection needs its feature');
  h.frame();
  assert.ok(h.pipelines.every((p) => (p.compute?.entryPoint ?? p.fragment.entryPoint) !== 'reflectSky'));
  plain.dispose();
  assert.ok(h.resources.every((r) => r.destroyed));
});
