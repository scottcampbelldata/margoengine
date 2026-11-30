// @margoengine/sky/volumetric-clouds `rain`: the rain shafts' CPU twin (rate, trail, reach, extinction, fall), its
// options, the lazy WGSL and Weather `rainFrom`. The pictures are proved on a real GPU by features-check.mjs rain-shaft.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  VolumetricClouds,
  cloudRainRate,
  cloudRainBase,
  cloudRainFall,
  rainExtinction,
  withStorm,
  wantsRain,
  loadRainShafts,
  cloudShaftExtinction,
  cloudShaftLight,
  cloudShaftAsymmetry,
  cloudRainStreakPoint,
  CLOUD_SNOW_ASYMMETRY,
  CLOUD_RAIN_ASYMMETRY,
} from '@margoengine/sky/volumetric-clouds';
import { Weather, rainFall, rainIntensity } from '@margoengine/sky/weather';

const deck = (rain, wind = [0, 0]) => ({ bottom: 650, top: 1300, coverage: 0.9, wind, rain });

test('extinction is the Marshall-Palmer integral at extinction efficiency 2', () => {
  // sigma = integral of 2 (pi / 4) D^2 N0 e^(-L D) dD, D in mm (1e-6 m^2 per mm^2), N0 = 8000 per m^3 per mm,
  // L = 4.1 R^-0.21 per mm (Marshall and Palmer 1948), by the midpoint rule to 40 mean diameters.
  for (const R of [0.5, 1, 5, 20, 50, 100, 200]) {
    const L = 4.1 * R ** -0.21,
      n = 200000,
      top = 40 / L,
      dD = top / n;
    let sigma = 0;
    for (let i = 0; i < n; i++) {
      const D = (i + 0.5) * dD;
      sigma += 2 * (Math.PI / 4) * D * D * 1e-6 * 8000 * Math.exp(-L * D) * dD;
    }
    assert.ok(Math.abs(rainExtinction(R) / sigma - 1) < 2e-4, `R ${R}: ${rainExtinction(R)} vs ${sigma}`);
  }
  assert.equal(rainExtinction(0), 0);
});

test('the fall speed is that of the strongest cell, as Weather rainFall', () => {
  const o = deck({ cells: [{ x: 0, z: 0, radius: 500, rate: 4 }, { x: 900, z: 0, radius: 500, rate: 30 }] });
  assert.ok(Math.abs(cloudRainFall(o) - rainFall(30)) < 1e-12);
  assert.equal(cloudRainFall(deck({ cells: [] })), 9);
});

test('in still air the shaft hangs straight down from its cell and stops at the base and under its reach', () => {
  const o = deck({ cells: [{ x: 100, z: -200, radius: 800, rate: 20, reach: 150 }] });
  assert.ok(Math.abs(cloudRainRate(o, 100, 400, -200) - 20) < 1e-9);
  assert.ok(Math.abs(cloudRainRate(o, 900, 300, -200) - 20 * Math.exp(-1)) < 1e-9);
  assert.equal(cloudRainRate(o, 100, 650, -200), 0, 'nothing at or over the base');
  assert.equal(cloudRainRate(o, 100, 149, -200), 0, 'virga: nothing under the reach');
  assert.ok(cloudRainRate(o, 100, 150, -200) > 0);
});

test('the shaft trails downwind of its cell by (wind - cell velocity) times the fall time', () => {
  const o = deck({ cells: [{ x: 0, z: 0, radius: 300, rate: 50, velocity: [4, 0] }] }, [14, -2]),
    fall = cloudRainFall(o),
    seconds = 30,
    y = 50,
    tau = (650 - y) / fall,
    cx = 4 * seconds + (14 - 4) * tau,
    cz = -2 * tau;
  assert.ok(Math.abs(cloudRainRate(o, cx, y, cz, seconds) - 50) < 1e-9, 'peak where the water fell to');
  assert.ok(cloudRainRate(o, 4 * seconds, y, 0, seconds) < 50 * Math.exp(-((10 * tau) / 300)) + 1e-9);
  // The base rate is the cell where it is now, with no trail.
  assert.ok(Math.abs(cloudRainBase(o, 4 * seconds, 0, seconds) - 50) < 1e-9);
});

test('rain options are checked', () => {
  const bad = [
    { cells: 'x' },
    { cells: Array.from({ length: 9 }, () => ({ x: 0, z: 0, radius: 100, rate: 1 })) },
    { cells: [{ x: 0, z: 0, radius: 0.5, rate: 1 }] },
    { cells: [{ x: 0, z: 0, radius: 100, rate: 301 }] },
    { cells: [{ x: 0, z: 0, radius: 100, rate: 1, velocity: [1] }] },
    { cells: [{ x: 0, z: 0, radius: 100, rate: 1, reach: -1 }] },
    { cells: [], steps: 3 },
    { cells: [], steps: 16.5 },
    { cells: [], streaks: 2 },
  ];
  for (const rain of bad) assert.throws(() => new VolumetricClouds(deck(rain)), RangeError, JSON.stringify(rain));
  assert.doesNotThrow(() => new VolumetricClouds(deck({ cells: [{ x: 0, z: 0, radius: 100, rate: 1 }], steps: 64 })));
});

test('rainRateAt follows the layer clock and rainSource gives the base rate', () => {
  const clouds = new VolumetricClouds(deck({ cells: [{ x: 0, z: 0, radius: 400, rate: 12, velocity: [5, 0] }] }));
  clouds.advanceTime(20);
  assert.ok(Math.abs(clouds.rainRateAt([100, 300, 0]) - cloudRainRate(clouds.options, 100, 300, 0, 20)) < 1e-12);
  const source = clouds.rainSource();
  assert.equal(source.peak, 12);
  assert.ok(Math.abs(source.fall - rainFall(12)) < 1e-12);
  assert.ok(Math.abs(source.rate(100, 0, 20) - 12) < 1e-9);
});

test('the rain WGSL loads lazily and fills both markers', async () => {
  const dist = readFileSync(new URL('../dist/volumetric-clouds.js', import.meta.url), 'utf8');
  assert.ok(!dist.includes('fn cloudRainAt'), 'clouds without rain do not carry the rain march');
  assert.ok(wantsRain(deck({ cells: [{ x: 0, z: 0, radius: 100, rate: 1 }] })));
  assert.ok(!wantsRain(deck({ cells: [] })) && !wantsRain({}));
  const rain = await loadRainShafts(),
    code = withStorm('a //[rain-fns] b //[rain-call] c', undefined, undefined, rain);
  assert.ok(code.includes('fn cloudRain(') && code.includes('cloudRain(d,sceneFar'));
  assert.ok(!code.includes('//[rain'));
});

test('Weather rainFrom reads the rain at the camera each step', () => {
  let rate = 40;
  const weather = new Weather({ rainFrom: { rainRateAt: () => rate }, fadeSeconds: 0 });
  weather.advanceTime(0.1);
  assert.ok(Math.abs(weather.amount - rainIntensity(40)) < 1e-12);
  rate = 0;
  weather.advanceTime(0.1);
  assert.equal(weather.amount, 0, 'out from under the shaft the rain stops');
  assert.throws(() => new Weather({ rainFrom: {} }).advanceTime(0.1), TypeError);
});

test('a snow shaft falls at the mean aggregate speed and dims by visibility, inversely as the rate (KB-SKY-SNOWSHAFT1)', () => {
  // Locatelli and Hobbs 1974: V = 0.8 D^0.16 m/s, D = 4.2 mm the mean flake of snowflakeDiameter at 1 mm/h.
  const snow = (cells, extra = {}) => deck({ cells, precipitation: 'snow', ...extra }, [24, 0]);
  const o = snow([{ x: 0, z: 0, radius: 800, rate: 2 }]);
  assert.ok(Math.abs(cloudRainFall(o) - 0.8 * 4.2 ** 0.16) < 1e-12);
  assert.ok(cloudRainFall(o) < 1.1 && cloudRainFall(o) > 0.95);
  // Koschmieder: the default puts 2 mm/h at 400 m, the heavy-snow quarter mile; a given visibility scales it.
  assert.ok(Math.abs(3.912 / cloudShaftExtinction(o, 2) - 400) < 1e-9);
  assert.ok(Math.abs(3.912 / cloudShaftExtinction(snow([], { snowVisibility: 1500 }), 0.5) - 3000) < 1e-9);
  // Rain keeps Marshall-Palmer, and snow at the same rate is far thicker than rain.
  const r = deck({ cells: [{ x: 0, z: 0, radius: 800, rate: 2 }] });
  assert.equal(cloudShaftExtinction(r, 2), rainExtinction(2));
  assert.ok(cloudShaftExtinction(o, 2) > 10 * rainExtinction(2));
  // In a 24 m/s gale the flakes now 100 m up left the 650 m base 550 / 1.0 s ago, about 13 km upwind of here.
  const tau = 550 / cloudRainFall(o);
  assert.ok(Math.abs(cloudRainRate(o, 24 * tau, 100, 0) - 2) < 1e-9);
  assert.ok(cloudRainRate(o, 0, 100, 0) < 1e-6, 'nothing straight under the cell: the curtain trails downwind');
});

test('snow shaft options are checked', () => {
  for (const rain of [
    { cells: [], precipitation: 'hail' },
    { cells: [], precipitation: 'snow', snowVisibility: 10 },
    { cells: [], precipitation: 'snow', snowVisibility: 30000 },
  ])
    assert.throws(() => new VolumetricClouds(deck(rain)), RangeError, JSON.stringify(rain));
  assert.doesNotThrow(() => new VolumetricClouds(deck({ cells: [], precipitation: 'snow', snowVisibility: 800 })));
});

// KB-SKY-SHAFTFIBRE1: the fall streaks were read in the ground's frame at the wind's drift, so a snow squall riding a 22
// m/s wind drew its streaks 22 to 1 off the vertical, flat bands across the sky, never a hanging curtain.
test('a cell riding the wind hangs its streaks upright and carries them with it (KB-SKY-SHAFTFIBRE1)', () => {
  const o = deck({ cells: [{ x: 300, z: -200, radius: 500, rate: 2, velocity: [22, 0] }], precipitation: 'snow' }, [22, 0]);
  const top = cloudRainStreakPoint(o, 1000, 600, 50, 0);
  for (const h of [0, 100, 300, 500]) assert.deepEqual(cloudRainStreakPoint(o, 1000, h, 50, 0), top, `upright at ${h} m`);
  // Ten seconds on, the pattern stands 220 m further down the wind with its cell.
  assert.deepEqual(cloudRainStreakPoint(o, 1220, 300, 50, 10), top);
  // A still cell in the gale: the streaks trail as the flakes do, (wind - 0) tau, the rate's own trail.
  const still = deck({ cells: [{ x: 0, z: 0, radius: 500, rate: 2 }], precipitation: 'snow' }, [22, 0]);
  const tau = (650 - 100) / cloudRainFall(still);
  assert.deepEqual(cloudRainStreakPoint(still, 22 * tau, 100, 0, 0), cloudRainStreakPoint(still, 0, 650, 0, 0));
  assert.throws(() => cloudRainStreakPoint(deck({ cells: [] }), 0, 0, 0, 0), RangeError);
});
test('the rain march reads its streaks and its beam as the CPU twins do (KB-SKY-SHAFTFIBRE1, KB-SKY-SHAFTMOON1)', async () => {
  const { fns } = await loadRainShafts();
  assert.ok(fns.includes('p.xz-clouds.rainCells[0].xy-(clouds.rain[1].xy-clouds.rainCells[1].xy)*tau'), 'streaks in cell 0 frame');
  assert.ok(!fns.includes('p.xz-clouds.rain[1].xy*tau'), 'not in the ground frame');
  assert.ok(fns.includes('cloudHG(dot(d,clouds.moon.xyz),g)') && fns.includes('cloudHG(dot(d,clouds.sun.xyz),g)'));
});

// KB-SKY-SHAFTMOON1: the shafts took the sun and moon through the deck isotropically, so a curtain had one light at every
// bearing to the moon. The share through the deck's gaps is a beam the drops scatter forward.
test('a shaft scatters the beam through the gaps of the deck forward, the diffused rest evenly (KB-SKY-SHAFTMOON1)', () => {
  assert.equal(cloudShaftAsymmetry({ cells: [], precipitation: 'snow' }), CLOUD_SNOW_ASYMMETRY);
  assert.equal(cloudShaftAsymmetry({ cells: [] }), CLOUD_RAIN_ASYMMETRY);
  assert.ok(CLOUD_SNOW_ASYMMETRY >= 0.74 && CLOUD_SNOW_ASYMMETRY <= 0.85, 'Macke et al. 1996');
  const moon = [0, Math.sin(Math.PI / 6), -Math.cos(Math.PI / 6)];
  const o = { ...deck({ cells: [], precipitation: 'snow' }), coverage: 0.7, density: 0.05 };
  const toward = cloudShaftLight(o, moon, moon, 0.5),
    away = cloudShaftLight(o, [0, 0, 1], moon, 0.5);
  assert.ok(toward > 5 * away, `toward the moon ${toward}, away ${away}`);
  // Averaged over every view the phase keeps the light: the mean over the sphere is the deck's whole transmittance.
  let sum = 0;
  const n = 4000;
  for (let i = 0; i < n; i++) {
    const zz = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - zz * zz), a = i * 2.399963229728653;
    sum += cloudShaftLight(o, [r * Math.cos(a), zz, r * Math.sin(a)], moon, 0.5);
  }
  // Square to the moon (nu 0) the beam's phase is (1 - g^2) / (1 + g^2)^1.5: take it back out for the whole.
  const g = CLOUD_SNOW_ASYMMETRY, beam = 1 - o.coverage;
  const whole = cloudShaftLight(o, [1, 0, 0], moon, 0.5) - beam * ((1 - g * g) / (1 + g * g) ** 1.5) + beam;
  assert.ok(Math.abs(sum / n - whole) < 0.01 * whole, `mean ${sum / n}, whole ${whole}`);
  // A closed deck passes no beam: the light is the same every way.
  const closed = { ...o, coverage: 1 };
  assert.equal(cloudShaftLight(closed, moon, moon, 0.5), cloudShaftLight(closed, [0, 0, 1], moon, 0.5));
});
