// Twilight (KB-TWILIGHT1): the sky lights the scene after sunset by the USNO's measured sky illuminance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Sky,
  SUN_ILLUMINANCE,
  autoIntensity,
  twilightIlluminance,
  twilightColor,
  cloudTransmittance,
  groundIlluminance,
  lightUnitsMismatch,
  sunlight,
  twilightSkyShape,
  twilightSkyLuminance,
} from '../dist/index.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const r = Math.PI / 180,
  luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
// Janiczek and DeYoung, USNO Circular 171 (1987), the sky term written out here, h in degrees.
const usno = (h) => {
  const u = Math.sin(h * r),
    x = 753.66156,
    c = Math.cos(Math.asin((x * Math.cos(h * r)) / (x + 1))),
    m = x * (c - u) + c;
  return 133775 * 0.0289 * Math.exp(-0.042 * m) * (1 + ((h + 90) * u) / 57.29578);
};

test('twilight illuminance follows USNO Circular 171: 756 lux at sunset, 2.99 at -6, 0.0044 at -12', () => {
  for (const h of [0, -1, -3, -6, -9, -12, -18])
    assert.ok(Math.abs(twilightIlluminance(h * r) / usno(h) - 1) < 1e-12, `${h}`);
  assert.ok(Math.abs(twilightIlluminance(0) - 756.6) < 0.1);
  assert.ok(Math.abs(twilightIlluminance(-6 * r) - 2.992) < 0.001);
  assert.ok(Math.abs(twilightIlluminance(-12 * r) - 0.004365) < 1e-5);
  assert.ok(Math.abs(SUN_ILLUMINANCE - 133775 * Math.exp(-0.21)) < 1e-9);
  assert.throws(() => twilightIlluminance(NaN), RangeError);
  // Sunlight scattered by the air is blue; past civil twilight the colour holds and the eye's shift takes it bluer.
  const sunset = twilightColor(0),
    civil = twilightColor(6 * r);
  assert.equal(Math.max(...sunset), 1);
  assert.ok(sunset[2] === 1 && civil[2] === 1, 'blue leads');
  assert.deepEqual(twilightColor(12 * r), civil);
});

test('the sky lights the scene through twilight: the engine light takes it once the sun has set', () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array([1, 1, 1, 0.15]) };
  // 18.4 hours on the sky's clock puts the sun 6 degrees below the horizon.
  const sky = new Sky({ hours: 18.4, timeScale: 0, lighting: { intensity: SUN_ILLUMINANCE } });
  h.engine.use(sky);
  h.frame();
  const elevation = Math.asin(sky.sun[1]),
    tw = sky.twilightLight,
    horizontal = () => tw.direction[3] * luminance(tw.radiance) * tw.direction[1];
  assert.ok(Math.abs(elevation / r + 6) < 0.01);
  assert.equal(sky.lights[0].direction[3], 0, 'no direct sun');
  // The environment draws the day sky times 1 - night; twilight carries the sky's light times night (0.983 here).
  const share = sky.nightFactor;
  assert.ok(share > 0.98 && share < 1);
  assert.ok(Math.abs(horizontal() / (share * usno(elevation / r)) - 1) < 1e-5, 'the measured lux on the ground');
  assert.ok(Math.abs(tw.direction[1] - Math.SQRT1_2) < 1e-7, '45 degrees up');
  assert.ok(tw.direction[0] * sky.sun[0] > 0 && Math.abs(tw.direction[2]) < 1e-7, "from the sun's side");
  // The night dome draws the twilight sky and the environment drawn from it lights the scene, so the engine light
  // leaves it out (KB-SKY-DUSKDOME1); a sky that keeps its own units (balance: false) draws no measured dome and the
  // engine light takes it, as before.
  assert.equal(sky.twilightDome, true);
  assert.equal(h.engine.lighting.direction[3], 0, 'the dome carries it, not the engine light');
  sky.options.balance = false;
  h.frame();
  assert.equal(sky.twilightDome, false);
  assert.equal(h.engine.lighting.direction[3], tw.direction[3], 'unbalanced: the engine light takes it');
  delete sky.options.balance;
  sky.options.lighting.twilight = { cloudCover: 1, brightness: 2 };
  h.frame();
  assert.ok(
    Math.abs(horizontal() / (share * usno(elevation / r) * 2 * cloudTransmittance(1)) - 1) < 1e-5,
    'cloud and brightness',
  );
  sky.options.lighting.twilight = false;
  h.frame();
  assert.equal(tw.direction[3], 0);
  assert.equal(h.engine.lighting.direction[3], 0, 'off: no light after sunset, as before');
  sky.options.lighting = { intensity: 1, twilight: {} };
  h.frame();
  assert.ok(
    Math.abs(horizontal() / ((share * usno(elevation / r)) / SUN_ILLUMINANCE) - 1) < 1e-5,
    'intensity 1: a share of noon',
  );
  // Unset, the intensity is 'auto': the sky's scale at this sun height, autoIntensity, and the lux at that scale.
  sky.options.lighting = { twilight: {} };
  h.frame();
  assert.equal(sky.intensity, autoIntensity(elevation));
  assert.ok(
    Math.abs(horizontal() / ((share * usno(elevation / r) * autoIntensity(elevation)) / SUN_ILLUMINANCE) - 1) < 1e-5,
    "'auto': the lux at the sky's own scale",
  );
  sky.options.hours = 12;
  h.frame();
  assert.equal(tw.direction[3], 0, 'none while the sun is up');
  for (const bad of [{ brightness: -1 }, { cloudCover: 2 }, { color: [1, -1, 0] }, 3]) {
    sky.options.hours = 18.4;
    sky.options.lighting.twilight = bad;
    assert.throws(() => h.frame(), RangeError);
  }
});

// Regression (KB-TWILIGHT1): twilight switched on at the full 756 lux the moment the sun's centre crossed the horizon,
// on top of the day sky the environment still drew, and the engine light jumped from the sun to it while bright.
test('twilight grows in with the night blend, so sky light is handed over, never doubled, and never jumps', () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array([1, 1, 1, 0.15]) };
  const sky = new Sky({ hours: 17, timeScale: 0, lighting: { intensity: SUN_ILLUMINANCE } });
  h.engine.use(sky);
  const tw = sky.twilightLight,
    lux = () => tw.direction[3] * luminance(tw.radiance) * tw.direction[1];
  let previous = 0,
    previousGround = 0,
    steps = 0;
  // Sky time from 17.6 h (sun 5 degrees up) to 18.4 h (6 down), every 3.6 s.
  for (let i = 0; i <= 800; i++) {
    sky.options.hours = 17.6 + i / 1000;
    h.frame();
    const elevation = Math.asin(sky.sun[1]),
      share = sky.nightFactor,
      now = lux();
    // The day sky the environment draws (1 - night) and twilight's share (night) of the same sky add to one.
    if (share === 0) assert.equal(now, 0, 'none before the night blend, 4.6 degrees up');
    else assert.ok(Math.abs(now / (share * usno(elevation / r)) - 1) < 1e-5, `${sky.options.hours}`);
    // No step at sunset: within 1% of the 756 lux sky between neighbouring frames.
    assert.ok(Math.abs(now - previous) < 7.6, `step ${now - previous} at ${sky.options.hours}`);
    // And on the ground the engine light, beam plus glow, changes smoothly too: within 0.2% of noon's beam (217 lux) per step.
    const d = h.engine.lighting.direction,
      ground = Math.max(0, d[1]) * d[3] * luminance(h.engine.lighting.radiance);
    if (i)
      assert.ok(Math.abs(ground - previousGround) < 0.002 * SUN_ILLUMINANCE, `ground step at ${sky.options.hours}`);
    if (share > 0 && share < 1) steps++;
    previous = now;
    previousGround = ground;
  }
  assert.ok(steps > 100, 'the blend is crossed gradually');
  assert.ok(Math.abs(sky.nightFactor - 1) < 0.02);
});

// KB-FITZ-DUSKEV1: the light on level ground an incident meter reads, moved from the Fitzgerald page into the sky.
test('ground illuminance is the USNO sky plus the beam on the ground, times Kasten and Czeplak under cloud', () => {
  const h = (2.1 * Math.PI) / 180,
    up = Math.sin(h),
    clear = twilightIlluminance(h) + SUN_ILLUMINANCE * Math.max(...sunlight(up, 0.001, 2)) * up;
  assert.equal(groundIlluminance(h), clear);
  assert.equal(groundIlluminance(h, { cloudCover: 1 }), cloudTransmittance(1) * clear);
  const dusk = groundIlluminance(h, { cloudCover: 1 });
  assert.ok(Math.abs(dusk - 480) < 40, `overcast dusk ${dusk}`);
  // Noon: about the sun's 108 klux on the ground plus the sky; past sunset the sky alone.
  const noon = groundIlluminance(Math.PI / 2);
  assert.ok(noon > SUN_ILLUMINANCE * 0.8 && noon < SUN_ILLUMINANCE * 1.3, `noon ${noon}`);
  assert.equal(groundIlluminance((-6 * Math.PI) / 180), twilightIlluminance((-6 * Math.PI) / 180));
  assert.ok(groundIlluminance(h, { turbidity: 6 }) < groundIlluminance(h), 'haze dims the low beam');
  assert.throws(() => groundIlluminance(NaN), RangeError);
  assert.throws(() => groundIlluminance(h, { cloudCover: 2 }), RangeError);
});

// KB-FITZ-LUXUNITS1: a sky lit with its sun at 1 against lamps in candela left every lamp 100,000 times too strong.
test('light units: a unitless sky against candela lamps is 5 powers of ten apart; lux against candela agrees', () => {
  assert.equal(lightUnitsMismatch(1, 1), -5);
  assert.equal(lightUnitsMismatch(SUN_ILLUMINANCE, 1), 0);
  assert.equal(lightUnitsMismatch(1, 1 / SUN_ILLUMINANCE), 0, 'lamps scaled to the sky units');
  assert.equal(lightUnitsMismatch(SUN_ILLUMINANCE * 50, 1), 0, 'within a factor of 100');
  assert.equal(lightUnitsMismatch(0, 1), 0, 'no sun, nothing to compare');
  assert.throws(() => lightUnitsMismatch(-1, 1), RangeError);
});

test('the sky warns once when it lights a scene whose Clustered lamps are in other units', () => {
  const warnings = [],
    warn = console.warn;
  console.warn = (m) => warnings.push(String(m));
  try {
    for (const [intensity, expected] of [
      [1, 1],
      [SUN_ILLUMINANCE, 0],
    ]) {
      warnings.length = 0;
      const clustered = { name: 'clustered', list: [{ intensity: 2500 }], intensityScale: 1 },
        scene = { plugins: new Map([['clustered', clustered]]) },
        sky = new Sky({ lighting: { intensity } });
      sky.engine = { sceneOf: () => scene };
      sky.checkUnits(intensity);
      sky.checkUnits(intensity);
      assert.equal(warnings.length, expected, `intensity ${intensity}`);
      if (expected) assert.match(warnings[0], /SUN_ILLUMINANCE/);
    }
  } finally {
    console.warn = warn;
  }
});

// KB-SKY-DUSKDOME1: from the end of the night blend (6.9 degrees down) the dome drew the dark night alone while twilight
// lit the scene from a direction, so the sky read black over a lit dusk. The dome now draws the measured twilight sky.
// Readings at 5500 A, Daraw, log10 (Nawar, Morcos, Tadross and Mikhail 2010, arXiv:1011.3024, Table 2, Daraw Yellow):
// [depression, sun's vertical at 0, 10, 30, 70 degrees up, anti-sun's at the same].
const DARAW = [
  [2, [9.29, 8.94, 8.38, 7.68], [8.2, 7.96, 7.78, 7.56]],
  [6, [7.72, 7.34, 6.64, 5.84], [6.28, 6.18, 6.04, 5.78]],
  [9, [6.4, 5.92, 5.2, 4.3], [4.97, 4.88, 4.74, 4.48]],
  [12, [5.05, 4.52, 3.8, 3.2], [3.64, 3.58, 3.46, 3.18]],
];
test('KB-SKY-DUSKDOME1: the twilight sky takes its measured shape and lights level ground with the measured lux', () => {
  const at = (d, alt, az) => Math.log10(twilightSkyLuminance(1, d * r, alt * r, az * r));
  for (const [d, sun, anti] of DARAW) {
    // The shape against the readings up to one level for the row (the level is set by the ground light, not by them).
    const points = [0, 10, 30, 70].flatMap((alt, i) => [at(d, alt, 0) - sun[i], at(d, alt, 180) - anti[i]]),
      base = points.reduce((s, p) => s + p, 0) / points.length;
    [0, 10, 30, 70].forEach((alt, i) => {
      assert.ok(Math.abs(at(d, alt, 0) - base - sun[i]) < 0.15, `sun's vertical ${alt} up at ${d} down`);
      assert.ok(Math.abs(at(d, alt, 180) - base - anti[i]) < 0.15, `anti-sun's ${alt} up at ${d} down`);
    });
    // The sun's side over the anti-sun's on the horizon, by the readings' ratio (26 to 27 from 6 to 12 down).
    const ratio = 10 ** (at(d, 0, 0) - at(d, 0, 180)),
      measured = 10 ** (sun[0] - anti[0]);
    assert.ok(Math.abs(ratio / measured - 1) < 0.2, `horizon ratio ${ratio} against ${measured} at ${d} down`);
    // Its light on level ground, by a finer quadrature than the shape's own: the illuminance given, E / pi the
    // cosine-weighted mean.
    let e = 0;
    const n = 400;
    for (let i = 0; i < n; i++) {
      const alt = ((i + 0.5) / n) * (Math.PI / 2);
      for (let j = 0; j < n; j++)
        e += twilightSkyLuminance(1, d * r, alt, ((j + 0.5) / n) * 2 * Math.PI) * Math.sin(alt) * Math.cos(alt);
    }
    e *= (Math.PI / 2 / n) * ((2 * Math.PI) / n);
    assert.ok(Math.abs(e - 1) < 1e-3, `ground light ${e} at ${d} down`);
  }
  // Held to the measured 1 to 15 degrees; continuous between rows.
  const same = (x, y, what) =>
    x.forEach((v, i) => assert.ok(Math.abs(v - y[i]) < 1e-9 * Math.max(1, Math.abs(v)), what));
  same(twilightSkyShape(20 * r), twilightSkyShape(15 * r), 'held at 15 degrees down');
  same(twilightSkyShape(-1), twilightSkyShape(1 * r), 'held at 1 degree down');
  const a = twilightSkyShape(6.999 * r),
    b = twilightSkyShape(7.001 * r);
  for (let i = 0; i < 5; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-2 * Math.max(1, Math.abs(a[i])), `${i}`);
  assert.throws(() => twilightSkyShape(NaN), RangeError);
  assert.throws(() => twilightSkyLuminance(-1, 0.1, 0, 0), RangeError);
});

test('KB-SKY-DUSKDOME1: the dome draws the measured twilight through dusk, its mean on the ground E / pi with no dip', () => {
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array([1, 1, 1, 0.15]) };
  const sky = new Sky({ hours: 18, timeScale: 0, lighting: { intensity: SUN_ILLUMINANCE } });
  h.engine.use(sky);
  const values = () => new Float32Array(h.resources.find((b) => !b.destroyed && b.size === 288).data);
  // The dome's twilight as the shader draws it (base.ts twilightSky), in engine units (the picture's scale).
  const drawn = (v, alt, az) => {
    const x = 1 - Math.sin(alt),
      q = (1 + Math.cos(az)) / 2,
      k = v.subarray(68, 72);
    return (
      luminance(v.subarray(64, 67)) *
      10 ** ((k[0] + (k[2] - k[0]) * q) * x + (k[1] + (k[3] - k[1]) * q) * x * x) *
      sky.pictureScale
    );
  };
  let last = Infinity,
    seen = 0;
  for (let i = 0; i <= 60; i++) {
    sky.options.hours = 18.3 + i * 0.005;
    h.frame();
    const v = values(),
      below = -Math.asin(sky.sun[1]) / r;
    if (sky.nightFactor === 0) {
      assert.equal(luminance(v.subarray(64, 67)), 0, 'none before the night blend');
      continue;
    }
    assert.equal(sky.twilightDome, true);
    // Cosine-weighted mean over the dome (midpoint rule, 48 x 48): the USNO lux on level ground over pi, in engine
    // units; the night blend draws it in as it drew the directional light in.
    let e = 0;
    const n = 48;
    for (let a = 0; a < n; a++) {
      const alt = ((a + 0.5) / n) * (Math.PI / 2);
      for (let z = 0; z < n; z++) e += drawn(v, alt, ((z + 0.5) / n) * 2 * Math.PI) * Math.sin(alt) * Math.cos(alt);
    }
    e *= (Math.PI / 2 / n) * ((2 * Math.PI) / n);
    const want = twilightIlluminance(-below * r) * sky.luxScale;
    assert.ok(Math.abs(e / want - 1) < 2e-3, `ground light ${e / want} of the measured at ${below.toFixed(2)} down`);
    // No dip: the twilight the dome draws (times the blend, as it shows) falls only as the measured sky does.
    const shown = e * sky.nightFactor;
    if (sky.nightFactor === 1) assert.ok(shown <= last, `${below.toFixed(2)} down`);
    last = sky.nightFactor === 1 ? shown : Infinity;
    // The sun's side is the brighter: on the horizon by the measured ratio's order (over 10 from 2 degrees down).
    assert.ok(drawn(v, 0, 0) > 10 * drawn(v, 0, Math.PI), `sun side at ${below.toFixed(2)} down`);
    // Not counted twice: the engine light leaves the twilight to the environment the dome lights.
    assert.equal(h.engine.lighting.direction[3], sky.lights[0].direction[3] > 0 ? h.engine.lighting.direction[3] : 0);
    if (sky.nightFactor === 1 && below > 6.9 && below < 10) seen++;
  }
  assert.ok(seen > 10, `the dark half of the blend's range crossed (${seen} frames past 6.9 degrees)`);
  // Off: no dome, the light as before.
  sky.options.lighting.twilight = false;
  h.frame();
  assert.equal(sky.twilightDome, false);
  assert.equal(luminance(values().subarray(64, 67)), 0);
});
