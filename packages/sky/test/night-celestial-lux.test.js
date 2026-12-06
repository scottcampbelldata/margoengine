// KB-SKY-NIGHTGAIN1 step 4: AstroSky's stars, MilkyWay's band and Aurora's curtains drew at a magnitude-0 brightness
// of 4 in the scene's units whatever the scene's light scale: on the lux scale a star was about 1.6 million times its
// real light against the moon. Under a sky that lights the scene they now take the measured star, 2.54e-6 lux (Allen's
// Astrophysical Quantities) in the scene's units, unless a brightness is set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AstroSky, MAGNITUDE_ZERO_LUX, measuredMagnitudeZero } from '../dist/astro.js';
import { MilkyWay } from '../dist/milky-way.js';
import { Aurora } from '../dist/aurora.js';
import { degrees } from '../dist/sun.js';
import { tracedGPU } from '../../../tests/support/gpu-trace.js';

const arcsec2 = (Math.PI / 648000) ** 2,
  observer = { latitude: degrees(68.4), longitude: degrees(18.8) },
  date = new Date('2027-02-15T00:00:00Z');
const run = (layer) => {
  const h = tracedGPU();
  h.engine.use(layer);
  layer.onPreUpdate?.(0);
  h.context.bindings = [];
  h.engine.frameGraph.execute(h.context);
  return h;
};

test('KB-SKY-NIGHTGAIN1: a magnitude 0 star is 2.54e-6 lux, 1.08e5 cd/m2 over a square arcsecond', () => {
  assert.equal(MAGNITUDE_ZERO_LUX, 2.54e-6);
  assert.ok(Math.abs(MAGNITUDE_ZERO_LUX / arcsec2 / 1.0807e5 - 1) < 1e-4);
  assert.equal(measuredMagnitudeZero(undefined), undefined);
  assert.equal(measuredMagnitudeZero({ options: {}, measuredNight: false, luxScale: 1 }), undefined, 'a backdrop');
  assert.equal(measuredMagnitudeZero({ options: {}, measuredNight: true, luxScale: 0.5 }), 1.27e-6);
});

test('KB-SKY-NIGHTGAIN1: the band and the aurora take the measured star under a lit sky, their own brightness otherwise', () => {
  const lit = { options: {}, nightFactor: 1, measuredNight: true, luxScale: 1 },
    backdrop = { options: {}, nightFactor: 1 };
  const band = new MilkyWay({ ...observer, date, sky: lit });
  run(band);
  assert.ok(
    Math.abs(band.values[32] / ((MAGNITUDE_ZERO_LUX * 10 ** (-0.4 * 20.5)) / arcsec2) - 1) < 1e-5,
    'band in cd/m2',
  );
  const old = new MilkyWay({ ...observer, date, sky: backdrop });
  run(old);
  assert.ok(Math.abs(old.values[32] / ((4 * 10 ** (-0.4 * 20.5)) / arcsec2) - 1) < 1e-5, 'a backdrop keeps 4');
  const set = new MilkyWay({ ...observer, date, sky: lit, brightness: 5 });
  run(set);
  assert.ok(Math.abs(set.values[32] / ((5 * 10 ** (-0.4 * 20.5)) / arcsec2) - 1) < 1e-5, 'a set brightness stays');
  // The aurora: the green line's cd/m2 per kR (values[35]) times brightness / 1.08e5 / arcsec2, 1 under the measured star.
  const curtains = (sky, brightness) => {
    const a = new Aurora({ sky, brightness });
    run(a);
    return a;
  };
  const measured = curtains(lit),
    stylized = curtains(backdrop);
  const ratio = measured.values[35] / stylized.values[35];
  assert.ok(Number.isFinite(ratio) && ratio > 0, `aurora uniforms ${measured.values[35]} ${stylized.values[35]}`);
  assert.ok(Math.abs(ratio / (MAGNITUDE_ZERO_LUX / 4) - 1) < 1e-5, `aurora ratio ${ratio}`);
});

test('KB-SKY-NIGHTGAIN1: AstroSky points carry the measured star over a centre pixel under a lit sky', () => {
  const lit = { options: {}, nightFactor: 1, measuredNight: true, luxScale: 1 };
  const astro = new AstroSky({ ...observer, date, timeScale: 0, sky: lit, horizon: false }),
    h = run(astro);
  const tall = astro.values[33],
    fov = h.engine.camera.fov,
    pixel = ((2 * Math.tan((fov * Math.PI) / 360)) / tall) ** 2;
  assert.ok(tall > 0);
  assert.ok(Math.abs(astro.values[35] / (MAGNITUDE_ZERO_LUX / pixel) - 1) < 1e-5, `stars ${astro.values[35]}`);
  const own = new AstroSky({ ...observer, date, timeScale: 0, sky: lit, horizon: false, brightness: 5 });
  run(own);
  assert.equal(own.values[35], 5);
  const backdrop = new AstroSky({
    ...observer,
    date,
    timeScale: 0,
    sky: { options: {}, nightFactor: 1 },
    horizon: false,
  });
  run(backdrop);
  assert.equal(backdrop.values[35], 4);
});
