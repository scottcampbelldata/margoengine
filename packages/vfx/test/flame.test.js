// Flame (@margoengine/vfx/flame): flames at house-fire and crown-fire size. The CPU half: the blackbody colour against the
// published Planckian locus, the colour ramp that keeps every stop under its peak, Byram's and Heskestad's flame lengths
// against their formulas at stated intensities, Cetegen and Ahmed's puffing, what `Flame` (its light), `Fire`
// (`flameLength`) and `FireFront` (flames along the front and on buildings) write, and that nothing makes a GPU object
// while rows move. The real-GPU half (no pixel over the peak or white, a yellow-white core, the puffing and the flame
// height measured on frames, the light on the ground, the fixed object count, both backends) is flame-check.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Flame,
  FLAME_PEAK,
  blackbodyChromaticity,
  blackbodyColor,
  blackbodyLuminanceRatio,
  blackbodyLuminousEfficacy,
  byramFlameLength,
  byramIntensity,
  flameRamp,
  FLAME_LIGHT_FILL,
  FLAME_RADIANT_FRACTION,
  FLAME_ABSORPTION,
  flameArea,
  flameBeamLength,
  flameEmissivity,
  flameCoreRadiance,
  flameLuminousFlux,
  flameTemperatureRise,
  crownMergeHeight,
  CROWN_MERGE_SLOPE,
  heskestadFlameLength,
  heskestadHeat,
  INCENDIARY_4LB,
  burningBed,
  puffingDiameter,
  puffingFrequency,
} from '../dist/flame.js';
import { Fire } from '../dist/fire.js';
import { surfaceFlame, zone } from './flame-zone-twin.js';
import { FireFront, FUEL_MODELS, fireBehaviour } from '../dist/fire-front.js';
import { FLAME_LOOKS, applyFlameSettings } from '../dist/settings.js';
import { engine } from '../../../tests/support/review56-engine.js';
import { stubDevice } from '../../../tests/support/scene-owner-decoy.js';
import { optionalGPU as harness } from '../../../tests/support/optional-gpu.js';
import { Clustered } from '../../clustered/dist/index.js';
import { LocalShadows } from '../../clustered/dist/shadows.js';
import { LightGroups } from '../../clustered/dist/groups.js';

const optionalGPU = () => {
  const h = harness();
  h.engine.stats = { drawCalls: 0 };
  h.engine.lighting = {
    direction: new Float32Array([0, 3, 4, 2]),
    radiance: new Float32Array([1, 0.5, 0.25, 0.2]),
    ambient: new Float32Array([1, 2, 3]),
  };
  return h;
};

const near = (got, want, rel, label) =>
  assert.ok(Math.abs(got - want) <= rel * Math.abs(want), `${label}: ${got} against ${want} (within ${rel * 100}%)`);
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

test("blackbody colour: the chromaticity of Planck's law is the published locus within 0.012, and the colour is the sRGB of it", () => {
  // CIE 1931 2 degree Planckian locus (Kelly 1963 / Wyszecki and Stiles 1982 tables): kelvin, x, y.
  for (const [k, x, y] of [
    [1000, 0.6528, 0.3444],
    [2000, 0.5267, 0.4133],
    [3000, 0.4369, 0.4041],
    [4000, 0.3805, 0.3768],
    [5000, 0.3451, 0.3516],
    [6500, 0.3135, 0.3237],
  ]) {
    const [gx, gy] = blackbodyChromaticity(k);
    assert.ok(
      Math.abs(gx - x) <= 0.012 && Math.abs(gy - y) <= 0.012,
      `${k} K: (${gx.toFixed(4)}, ${gy.toFixed(4)}) against (${x}, ${y})`,
    );
  }
  const white = blackbodyColor(6500);
  assert.ok(
    white.every((v) => v > 0.93 && v <= 1),
    `6,500 K is white: ${white}`,
  );
  let last = Infinity;
  for (let k = 900; k <= 3000; k += 100) {
    const [r, g, b] = blackbodyColor(k);
    assert.equal(r, 1, 'red is the largest channel of a flame');
    assert.ok(g / r > (last === Infinity ? 0 : 0) && b <= g, `${k} K`);
    assert.ok(g / r >= (last === Infinity ? 0 : last) - 1e-12, `green over red rises with temperature at ${k} K`);
    last = g / r;
  }
  assert.throws(() => blackbodyColor(100), RangeError);
  assert.throws(() => blackbodyChromaticity(Number.NaN), RangeError);
  assert.ok(blackbodyLuminanceRatio(1000, 1900) < 1e-4, 'a 1,000 K body gives under a ten thousandth of a 1,900 K one');
  assert.equal(blackbodyLuminanceRatio(1900, 1900), 1);
});

test('flameRamp: a clear core-to-edge ramp (hot, bright, yellow-orange to cool, dim, red) and no stop over its peak', () => {
  for (const peak of [0.25, 1, 3]) {
    const stops = flameRamp({ peak });
    assert.equal(stops.length, 7);
    near(Math.max(...stops[0].color), peak, 1e-12, 'the core is at the peak');
    for (const s of stops) assert.ok(Math.max(...s.color) <= peak * (1 + 1e-12), `stop ${s.at} over the peak ${peak}`);
    for (let i = 1; i < stops.length; i++) {
      assert.ok(luma(stops[i].color) < luma(stops[i - 1].color), 'the luminance falls from core to edge');
      assert.ok(stops[i].at > stops[i - 1].at);
    }
    const [core, edge] = [stops[0].color, stops.at(-1).color];
    assert.ok(core[1] / core[0] > 0.2, `the core is hot enough to be orange: g/r ${core[1] / core[0]}`);
    assert.ok(edge[1] / edge[0] < 0.03, `the edge is the red of glowing soot: g/r ${edge[1] / edge[0]}`);
    assert.ok(luma(edge) < 0.15 * luma(core), `the edge is dim: ${luma(edge) / luma(core)} of the core`);
  }
  // exposure 0 keeps every stop at the peak; 1 is the physical fall of Planck's law.
  const flat = flameRamp({ exposure: 0 }),
    physical = flameRamp({ exposure: 1, core: 1900, edge: 1000 });
  for (const s of flat) near(Math.max(...s.color), FLAME_PEAK, 1e-12, 'exposure 0');
  for (const s of physical)
    near(
      Math.max(...s.color),
      blackbodyLuminanceRatio(1000 + 900 * (1 - s.at) ** 1.2, 1900),
      1e-9,
      `stop ${s.at} at exposure 1 is Planck's luminance ratio`,
    );
  assert.throws(() => flameRamp({ edge: 3000, core: 1000 }), RangeError);
  assert.throws(() => flameRamp({ peak: 0 }), RangeError);
});

test("Byram's flame length 0.0775 I^0.46 at stated intensities, and its inverse", () => {
  // Hand-evaluated from Byram 1959: kW/m, metres.
  for (const [I, L] of [
    [100, 0.645],
    [1000, 1.859],
    [4000, 3.518],
    [10000, 5.362],
    [50000, 11.242],
  ]) {
    assert.ok(Math.abs(byramFlameLength(I) - L) <= 0.0005, `${I} kW/m: ${byramFlameLength(I)} against ${L}`);
    near(byramIntensity(byramFlameLength(I)), I, 1e-12, 'the inverse');
  }
  assert.equal(byramFlameLength(0), 0);
  assert.throws(() => byramFlameLength(-1), RangeError);
  assert.throws(() => byramIntensity(Number.POSITIVE_INFINITY), RangeError);
});

test("Heskestad's flame height 0.235 Q^(2/5) - 1.02 D at stated heat releases, never below 0", () => {
  for (const [Q, D, L] of [
    [1e6, 1, 2.704],
    [5e6, 2, 5.05],
    [30e6, 4.3, 10.132],
  ])
    assert.ok(
      Math.abs(heskestadFlameLength(Q, D) - L) <= 0.0005,
      `${Q} W over ${D} m: ${heskestadFlameLength(Q, D)} against ${L}`,
    );
  assert.equal(heskestadFlameLength(1e4, 10), 0, 'a source wider than its flame');
  assert.throws(() => heskestadFlameLength(-1, 1), RangeError);
  assert.throws(() => heskestadFlameLength(1, -1), RangeError);
});

test('blackbody luminous efficacy: Planck through the photopic curve against the published lm/W of a blackbody', () => {
  // Published luminous efficacies of blackbody radiation (Wyszecki and Stiles 1982, table 1(3.3.4); CIE illuminant A).
  for (const [k, lmw, tol] of [
    [1760, 0.5, 0.03],
    [2856, 16.5, 0.4],
    [4000, 54.8, 0.6],
    [6600, 95.9, 1],
    [7000, 95.0, 1],
  ])
    assert.ok(
      Math.abs(blackbodyLuminousEfficacy(k) - lmw) <= tol,
      `${k} K: ${blackbodyLuminousEfficacy(k)} against ${lmw} lm/W`,
    );
  assert.ok(blackbodyLuminousEfficacy(6600) > blackbodyLuminousEfficacy(5000), 'the efficacy peaks near 6,600 K');
  assert.throws(() => blackbodyLuminousEfficacy(100), RangeError);
});

test('flameLuminousFlux: the radiated share of the heat times the blackbody efficacy; heskestadHeat inverts Heskestad', () => {
  assert.equal(FLAME_RADIANT_FRACTION, 0.3);
  const candle = flameLuminousFlux(80, 1850, 0.2);
  assert.ok(candle > 10 && candle < 15, `a candle gives about 4 pi lm (one candela): ${candle}`);
  const wood = flameLuminousFlux(1e6, 1760);
  assert.ok(
    Math.abs(wood - 0.3e6 * blackbodyLuminousEfficacy(1760)) < 1e-6 && wood > 140000 && wood < 160000,
    `1 MW wood fire: ${wood}`,
  );
  assert.equal(flameLuminousFlux(0, 1760), 0);
  for (const [Q, D] of [
    [1e6, 1],
    [5e6, 2],
    [30e6, 4.3],
  ])
    assert.ok(Math.abs(heskestadHeat(heskestadFlameLength(Q, D), D) / Q - 1) < 1e-9, `${Q} W over ${D} m round trips`);
  assert.throws(() => flameLuminousFlux(-1, 1760), RangeError);
  assert.throws(() => flameLuminousFlux(1, 1760, 1.5), RangeError);
  assert.throws(() => heskestadHeat(Number.NaN, 1), RangeError);
  assert.throws(() => heskestadHeat(1, -1), RangeError);
});

test('puffing: Cetegen and Ahmed 1.5 D^(-1/2) Hz over the diameter of a compact fire, or twice the depth of a line of fire', () => {
  near(puffingFrequency(1), 1.5, 1e-12);
  near(puffingFrequency(4), 0.75, 1e-12);
  near(puffingFrequency(9), 0.5, 1e-12);
  near(puffingDiameter([3, 3]), Math.sqrt((4 * 9) / Math.PI), 1e-12, 'a square fire puffs as the circle of its area');
  near(puffingDiameter([60, 2]), 4, 1e-12, 'a long line of fire puffs as twice its depth');
  near(puffingDiameter([0, 0]), 0.05, 1e-12, 'a point fire is held at 5 cm');
  assert.throws(() => puffingFrequency(0), RangeError);
  assert.throws(() => puffingFrequency(Number.NaN), RangeError);
});

test('Flame: a length, an intensity (Byram) or a heat (Heskestad) sizes it, its puffing follows its footprint, and no GPU object follows its moves', () => {
  const h = optionalGPU(),
    byLength = Flame.attach(h.engine, { position: [1, 2, 3], length: 6, footprint: [10, 4] }),
    byIntensity = Flame.attach(h.engine, { position: [0, 0, 0], intensity: 10000 }),
    byHeat = Flame.attach(h.engine, { position: [0, 0, 0], heat: 5e6, footprint: [2, 2] });
  h.frame();
  assert.equal(byLength.flameLength, 6);
  near(byIntensity.flameLength, byramFlameLength(10000), 1e-12, "intensity gives Byram's length");
  near(
    byHeat.flameLength,
    heskestadFlameLength(5e6, Math.sqrt((4 * 2 * 2) / Math.PI)),
    1e-12,
    "heat gives Heskestad's length",
  );
  near(byLength.puffing, puffingFrequency(puffingDiameter([10, 4])), 1e-12, 'the puffing of its footprint');
  assert.ok(byLength.time > 0, 'the clock runs on frame deltas');
  assert.deepEqual(byLength.lights, [], 'no lights without lights');
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0] }), TypeError);
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0], length: 1 }), TypeError);
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: -1 }), RangeError);
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 1, flicker: 4 }), RangeError);
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 1, tongues: 0.1 }), RangeError);
  // KB-TAA-PARTICLEMASK2: the reactive mask is on, off or left to TAA's demand, nothing else.
  assert.throws(
    () => Flame.attach(h.engine, { position: [0, 0, 0], length: 1, reactive: 1 }),
    /reactive must be true or false/,
  );
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 1, lights: {} }), TypeError);
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 1, keyDistance: 0 }), RangeError);
  // 60 frames of a flame that grows, moves, leans and widens: no buffer or texture.
  const made = h.resources.length;
  for (let f = 0; f < 60; f++) {
    byLength.options.length = 1 + f / 4;
    byLength.options.position[0] = f;
    byLength.options.footprint = [3 + f, 5];
    byLength.options.wind = [f / 10, -f / 20];
    h.frame();
  }
  assert.equal(h.resources.length, made, 'no buffer or texture made over 60 frames');
  byLength.setLength(0);
  h.frame();
  assert.equal(byLength.flameLength, 0, 'a length of 0 puts the flames out');
});

test('Flame.plume: the hot plume HeatHaze reads follows the flame (base, length, footprint as drawn, yaw, lean, clock) (KB-FLAME-HEATHAZE1)', () => {
  const h = optionalGPU(),
    flame = Flame.attach(h.engine, { position: [1, 2, 3], length: 4, footprint: [6, 2], yaw: 0.5, wind: [3, 0] });
  assert.equal(flame.plume.length, 0, 'no plume before the first frame');
  h.frame();
  const p = flame.plume,
    rise = 0.5 * Math.sqrt(9.80665 * 4);
  assert.deepEqual([...p.position], [1, 2, 3]);
  assert.equal(p.length, 4);
  assert.deepEqual([...p.footprint], [6, 2]);
  assert.equal(p.yaw, 0.5);
  near(p.lean[0], 3 / rise, 1e-6, 'the plume leans atan(U / w) downwind');
  assert.equal(p.lean[1], 0);
  assert.equal(p.time, flame.time, "the plume runs on the flame's clock");
  flame.setFlameLook({ 'flames.size': 2 });
  flame.setLength(0);
  h.frame();
  assert.equal(flame.plume.length, 0, 'a flame put out has no plume');
  assert.deepEqual([...flame.plume.footprint], [12, 4], 'the footprint as drawn');
  assert.equal(flame.plume, p, 'one object, rewritten on each read');
});

test('Flame crowns and dither: a crown fire takes a tree spacing, the box reaches down into the crowns, and the dither shift follows the clock (KB-FLAME-LOOK2)', () => {
  const h = optionalGPU(),
    crown = Flame.attach(h.engine, { position: [0, 14, 0], length: 20, footprint: [40, 10], crowns: 8 }),
    surface = Flame.attach(h.engine, { position: [0, 0, 0], length: 20, footprint: [40, 10] });
  h.frame();
  const extra = 48 + 16 * 4; // the extra vec4 after the temperature table
  assert.equal(crown.values[extra + 1], 8, 'the spacing reaches the shader');
  assert.equal(surface.values[extra + 1], 0, 'a surface fire has none');
  near(
    crown.values[42],
    -0.46 * 20,
    1e-5,
    'the box starts 0.46 flame lengths down, where the lowest torching tree starts',
  );
  near(surface.values[42], -0.16 * 20, 1e-5);
  const shift = crown.values[extra];
  h.frame();
  assert.notEqual(crown.values[extra], shift, 'each new frame moves the dither');
  assert.ok(crown.values[extra] < 4096 && Number.isInteger(crown.values[extra]));
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 4, crowns: -1 }), RangeError);
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 4, crowns: 2000 }), RangeError);
});

test('Flame lights: points over the footprint at a third of the height, as bright as the silhouette at the peak, flickering about their mean', async (t) => {
  const e = await engine(t);
  stubDevice(e.gpu);
  const clustered = Clustered.attach(e),
    flame = Flame.attach(e, { position: [10, 0, -4], length: 4, footprint: [12, 3], lights: clustered }),
    L = 4,
    total = FLAME_LIGHT_FILL * flame.surfaceRadiance * L * (0.5 * (12 + 3) + 0.24 * L),
    sums = [],
    one = [];
  for (let f = 0; f < 900; f++) {
    e.render({ delta: 1 / 30 });
    sums.push(flame.lights.reduce((s, l) => s + l.intensity, 0));
    one.push(flame.lights[0].intensity);
  }
  const lit = flame.lights.filter((l) => l.intensity > 0);
  assert.equal(lit.length, 3, 'a 12 m stretch of 4 m flames takes three points');
  near(
    flame.steadyIntensities.reduce((a, b) => a + b, 0),
    total,
    1e-9,
    'intensity is the peak radiance times half the silhouette',
  );
  for (const l of lit) {
    near(l.position[1], 0.35 * L, 1e-12, 'a third of the way up');
    assert.ok(
      Math.abs(l.position[2] + 4) < 1e-9 && Math.abs(l.position[0] - 10) <= 0.4 * 12 + 1e-9,
      'over the footprint',
    );
  }
  const mean = sums.reduce((a, b) => a + b, 0) / sums.length;
  assert.ok(Math.abs(mean / total - 1) < 0.1, `the flicker swings about the mean: ${mean} against ${total}`);
  assert.ok(Math.max(...one) / Math.min(...one) > 1.5, `each point visibly: ${Math.max(...one) / Math.min(...one)}`);
  applyFlameSettings(flame, { 'flames.peak': 2, 'flames.radiance': 0.5, 'flames.flicker': 0 });
  e.render({ delta: 1 / 30 });
  near(
    flame.steadyIntensities.reduce((a, b) => a + b, 0),
    total,
    1e-9,
    'peak 2 at radiance 0.5 is the same light',
  );
  near(
    flame.lights.reduce((s, l) => s + l.intensity, 0),
    total,
    1e-9,
    'flicker 0 holds the light steady',
  );
  const warm = [...flame.lights[0].color];
  applyFlameSettings(flame, { 'flames.core': 1400 });
  e.render({ delta: 1 / 30 });
  assert.ok(flame.lights[0].color[1] < warm[1], 'a cooler core gives a redder light');
});

test('Fire with a flameLength: its flames are a Flame volume of that length that lights through the fire lights, and its embers grow with it', async (t) => {
  const e = await engine(t);
  stubDevice(e.gpu);
  const clustered = Clustered.attach(e);
  LocalShadows.attach(e, { lights: clustered });
  const groups = LightGroups.attach(e, clustered),
    small = Fire.attach(e, { position: [0, 0, 0], lights: groups }),
    big = Fire.attach(e, {
      position: [0, 0, 0],
      flameLength: 10,
      width: 12,
      breadth: 6,
      axis: [0, 0, 1],
      lights: groups,
    });
  big.flame.onPreUpdate(1 / 30);
  assert.equal(big.particles.flames, undefined, 'no billboards');
  assert.equal(big.flame.flameLength, 10);
  assert.deepEqual(big.flame.options.footprint, [12, 6]);
  near(big.flame.options.yaw, -Math.PI / 2, 1e-12, 'the footprint runs along the axis');
  assert.equal(big.lights.length, 0, "the light is the flame's");
  assert.ok(
    big.flame.lights.some((l) => l.intensity > 0),
    'and it is on',
  );
  assert.ok(big.particles.embers.options.size > small.particles.embers.options.size, 'larger embers');
  assert.ok(big.particles.embers.options.rate < small.particles.embers.options.rate * 40, 'but not that many more');
  const before = big.flame.steadyIntensities.reduce((a, b) => a + b, 0),
    peakBefore = big.flame.surfaceRadiance;
  applyFlameSettings(big, FLAME_LOOKS.animatedFeature);
  big.flame.onPreUpdate(1 / 30);
  near(
    big.flame.steadyIntensities.reduce((a, b) => a + b, 0),
    (before * big.flame.surfaceRadiance) / peakBefore,
    1e-9,
    'the flame rows reach the volume',
  );
  // A large fire stands a column on the flame tips with the heat of its flame length (KB-FLAME-LOOK2); a large Fire
  // was refused as a Smoke source before (KB-SMOKE-BIGFIRE1).
  assert.equal(small.smoke, undefined, 'a hearth has no smoke column');
  assert.ok(big.smoke, 'a fire with a flame length smokes by default (KB-FIRE-SMOKEVEIL1 fixed)');
  const smoky = Fire.attach(e, { position: [0, 0, 0], flameLength: 10, width: 12, breadth: 6 });
  assert.deepEqual(smoky.smoke.options.position, [0, 10, 0], 'the column stands on the flame tips');
  const D = Math.sqrt((4 * 12 * 6) / Math.PI);
  near(
    smoky.smoke.options.heat,
    0.7 * 1000 * ((10 + 1.02 * D) / 0.235) ** 2.5,
    1e-9,
    "Heskestad's heat, 70% convected",
  );
  near(smoky.smoke.options.radius, D / 2, 1e-12, 'as wide as the flames');
  assert.equal(smoky.smoke.options.fire, smoky, 'the column follows the fire and its wind');
  const plain = Fire.attach(e, { position: [0, 0, 0], flameLength: 4, smoke: false }),
    grey = Fire.attach(e, { position: [0, 0, 0], flameLength: 4, smoke: { color: [0.1, 0.1, 0.1], opacity: 0.8 } });
  assert.equal(plain.smoke, undefined, 'smoke: false makes none');
  assert.deepEqual(grey.smoke.options.color, [0.1, 0.1, 0.1]);
  assert.throws(() => Fire.attach(e, { position: [0, 0, 0], flameLength: 4, smoke: 3 }), TypeError);
  grey.dispose();
  assert.equal(grey.smoke.disposed, true, 'the column goes with the fire');
  assert.throws(() => Fire.attach(e, { position: [0, 0, 0], flameLength: 0 }), RangeError);
  assert.throws(() => Fire.attach(e, { position: [0, 0, 0], flameLength: 5000 }), RangeError);
});

const MIDFLAME = 8 * 0.4;
function runFront(extra = {}) {
  return FireFront.create({
    size: [600, 300],
    cell: 4,
    fuel: 'FM4',
    moisture: 0.05,
    wind: [8, 0],
    spotting: 0,
    segment: 60,
    ignitions: [{ at: [-200, 0], radius: 10 }],
    ...extra,
  });
}

test('FireFront.flames: a stretch of the front is as long as Byram flame of its fireline intensity, grass to chaparral', () => {
  const lengths = {};
  for (const fuel of ['FM1', 'FM4', 'FM13']) {
    const front = runFront({ fuel }),
      head = fireBehaviour(FUEL_MODELS[fuel], {
        moisture: 0.05,
        moisture10: 0.06,
        moisture100: 0.07,
        liveMoisture: 0.9,
        wind: MIDFLAME,
      });
    front.advanceTime(120);
    const flames = front.flames();
    assert.ok(
      flames.length >= 1 && flames.every((f) => f.kind === 'front' && f.structure === -1),
      `${fuel}: stretches of front`,
    );
    for (const f of flames) {
      near(f.intensity, head.firelineIntensity, 1e-9, `${fuel}: the cells burn at the head fire's intensity (kW/m)`);
      near(f.flameLength, 0.0775 * f.intensity ** 0.46, 1e-12, `${fuel}: Byram's law`);
      near(f.flameLength, head.flameLength, 1e-9, `${fuel}: the same as fireBehaviour's flame length`);
      // Along the stretch's line (KB-FIRE-FLATBOX1): at most the segment's diagonal plus a cell, at least a cell across.
      assert.ok(
        f.footprint[0] >= 4 &&
          f.footprint[1] >= 4 &&
          f.footprint[0] <= 64 * Math.SQRT2 + 4 &&
          f.footprint[1] <= f.footprint[0],
        `a line of cells within its segment: ${f.footprint}`,
      );
    }
    for (let i = 1; i < flames.length; i++) assert.ok(flames[i - 1].heat >= flames[i].heat, 'hottest first');
    lengths[fuel] = flames[0].flameLength;
  }
  assert.ok(lengths.FM1 > 1 && lengths.FM1 < 3, `grass flames are about 2 m: ${lengths.FM1}`);
  assert.ok(lengths.FM4 > 6 && lengths.FM4 < 10, `chaparral flames are about 8 m: ${lengths.FM4}`);
});

test("FireFront.flames: a burning house gives Heskestad's flame of its heat over its vent, and its smoke heat is megawatts, not 18 kW a cell", () => {
  const front = runFront({
      structures: [{ at: [-120, 0], radius: 6 }],
      structureExposure: 5,
      ignitions: [{ at: [-120, 0], radius: 3 }],
    }),
    house = FUEL_MODELS.STRUCTURE;
  assert.ok(house.structure);
  front.advanceTime(20);
  const flames = front.flames(),
    h = flames.find((f) => f.kind === 'structure');
  assert.ok(h, 'the house burns');
  assert.equal(h.structure, 0, 'the first building');
  assert.equal(h.intensity, 0);
  const cells = h.cells,
    q = h.heat / 0.7 / 1000,
    d = Math.sqrt((4 * 0.1 * cells * 16) / Math.PI);
  near(h.flameLength, Math.max(0.235 * q ** 0.4 - 1.02 * d, 0), 1e-12, "Heskestad's law over the vent");
  assert.ok(h.heat / cells >= 1e6, `a building cell releases megawatts: ${h.heat / cells} W`);
  assert.ok(h.flameLength > 3, `a house fire has flames over 3 m: ${h.flameLength}`);
  assert.ok(
    front.segments().some((s) => s.heat >= 1e6),
    'the smoke heat of a house is megawatts',
  );
  // A second ignition-free house elsewhere is unburnt and has no flame; the vent share changes the length.
  const tight = runFront({
    structures: [{ at: [-120, 0], radius: 6 }],
    ignitions: [{ at: [-120, 0], radius: 3 }],
    structureVent: 0.5,
  });
  tight.advanceTime(20);
  assert.ok(
    tight.flames().find((f) => f.kind === 'structure').flameLength < h.flameLength,
    'a wider vent spreads the heat: shorter flames',
  );
  assert.throws(() => runFront({ structureVent: 0 }), RangeError);
});

test('FireFront with an engine: a fixed pool of flame volumes sits on the hottest stretches and houses, and no GPU object follows', async () => {
  const h = optionalGPU(),
    front = FireFront.attach(h.engine, {
      size: [600, 300],
      cell: 4,
      fuel: 'FM4',
      moisture: 0.05,
      wind: [8, 0],
      spotting: 0,
      segment: 60,
      columns: 0,
      flames: 3,
      buildingFlames: 2,
      structures: [
        { at: [-100, 0], radius: 6 },
        { at: [0, 20], radius: 6 },
      ],
      structureExposure: 5,
      ignitions: [{ at: [-200, 0], radius: 10 }],
    });
  await front.ready;
  assert.equal(front.flameVolumes.length, 3);
  assert.equal(front.buildingFlameVolumes.length, 2);
  h.frame();
  const made = h.resources.length;
  let moved = 0,
    previous = [];
  // The engine steps a fire it runs, so advanceTime between its frames as well would step it twice and throw
  // (KB-SCENES-TVCLOCK1): each frame steps it 2.1 s, the 2 s advanceTime plus the harness's 0.1 s frame it had before.
  h.context.delta = 2.1;
  for (let step = 0; step < 90; step++) {
    h.frame();
    const now = front.flameVolumes.map((f) => f.options.position[0]);
    if (previous.length && now.some((x, i) => Math.abs(x - previous[i]) > 1e-9)) moved++;
    previous = now;
  }
  assert.equal(h.resources.length, made, 'a front moving for 180 s made no GPU object');
  assert.ok(moved > 10, `the volumes followed the front: ${moved} moves`);
  const flames = front.flames();
  for (const kind of ['front', 'structure']) {
    const pool = kind === 'front' ? front.flameVolumes : front.buildingFlameVolumes,
      top = flames.filter((f) => f.kind === kind).slice(0, pool.length),
      lengths = pool.map((f) => f.options.length).sort((a, b) => b - a);
    assert.ok(top.length > 0, `${kind} flames exist`);
    assert.deepEqual(
      top.map((f) => f.flameLength).sort((a, b) => b - a),
      lengths.slice(0, top.length),
      `${kind} volumes are as long as their stretch's flame`,
    );
    for (const f of top) {
      const flame = pool.find(
        (p) => Math.abs(p.options.position[0] - f.x) < 1e-9 && Math.abs(p.options.position[2] - f.z) < 1e-9,
      );
      assert.ok(flame, `a volume stands on the ${kind} at ${f.x}, ${f.z}`);
      assert.equal(flame.options.length, f.flameLength);
      assert.deepEqual([...flame.options.wind], [MIDFLAME, 0], 'the midflame wind leans the flames');
    }
  }
  // A volume keeps its stretch as the others come and go: its key stays while it is in the top.
  const keys = [
    ...front
      .flames()
      .filter((f) => f.kind === 'front')
      .slice(0, 3),
  ].map((f) => f.key);
  h.context.delta = 1.1;
  h.frame();
  const keysAfter = front
    .flames()
    .filter((f) => f.kind === 'front')
    .slice(0, 3)
    .map((f) => f.key);
  assert.ok(keys.filter((k) => keysAfter.includes(k)).length >= 2, 'the same stretches keep their volumes');
  front.dispose();
  assert.equal(front.flameVolumes.length, 0, 'disposed with the front');
  assert.throws(() => FireFront.create({ flames: 300 }), RangeError, 'a pool above 256 is refused');
  assert.throws(() => FireFront.create({ buildingFlames: -1 }), RangeError);
});

// A FireFront as a flame-look target (timber-valley, scenes plan push 13): a scene's look family and a shot's flame rows
// go through applyFlameSettings, which had no way into a front's flame volumes (it threw reading `particles` of the
// front). setFlameLook writes the rows onto every volume, and onto the volumes made after it is called.
test("applyFlameSettings writes a FireFront's flame volumes, the ones made later too", async () => {
  const h = optionalGPU(),
    front = FireFront.attach(h.engine, {
      size: [300, 300],
      cell: 4,
      fuel: 'FM4',
      columns: 0,
      flames: 2,
      buildingFlames: 1,
      flameCapacity: 200,
      ignitions: [{ at: [0, 0], radius: 10 }],
    });
  applyFlameSettings(front, { 'flames.radiance': 2 });
  await front.ready;
  const volumes = [...front.flameVolumes, ...front.buildingFlameVolumes];
  assert.equal(volumes.length, 3);
  for (const v of volumes) assert.equal(v.look['flames.radiance'], 2, 'a volume made after the call takes the look');
  applyFlameSettings(front, { 'flames.radiance': 0.5, 'flames.opacity': 0.8 });
  for (const v of volumes) {
    assert.equal(v.look['flames.radiance'], 0.5);
    assert.equal(v.look['flames.opacity'], 0.8);
  }
  front.dispose();
});

test('Flame has no tone curve of its own: the core shows peak times radiance, linear, for the frame to map (KB-LOOK-TV-POOLFAILS1)', () => {
  // The town-street skyClip: a smoke puff lit by the fire clipped while the flame beside it went through a camera
  // shoulder of its own, peak (1 - e^(-4 c / peak)), and stayed under display white. With AgX the frame's curve maps
  // both: the flame writes the radiance its gas has, so twice the radiance row is twice the light, never squeezed.
  const h = optionalGPU(),
    flame = Flame.attach(h.engine, { position: [0, 0, 0], length: 8, footprint: [14, 8] });
  h.frame();
  const unit = flame.peakRadiance;
  assert.equal(
    flame.values[36],
    Math.fround(unit),
    'the default core shows the heat release radiance at peak 1, radiance 1',
  );
  assert.equal(flame.values[37], 0, 'no shoulder gain');
  for (const [peak, radiance] of [
    [4, 0.75],
    [1, 4],
    [0.5, 2],
  ]) {
    applyFlameSettings(flame, { 'flames.peak': peak, 'flames.radiance': radiance });
    h.frame();
    near(flame.peakRadiance, peak * radiance * unit, 1e-12, `peak ${peak} at radiance ${radiance}`);
    assert.equal(flame.values[36], Math.fround(flame.peakRadiance), 'the embers and lights read the same peak');
  }
  const code = h.pipelines.findLast((p) => p.fragment?.entryPoint === 'fragment').fragment.module.code;
  assert.match(code, /var c=u\.look\.x\*m\.glow\*u\.motion\.w\/alpha;/, 'the radiance the ray collected, linear');
  assert.doesNotMatch(code, /exp\(-u\.look\.y/, 'no shoulder');
});

test('Flame colour: the ray integrates emission per metre with no division by its opacity, so the core outshines the rim (KB-VFX-FLAMELOOK1)', () => {
  // Every ray was one flat colour: absorption was 18 per flame length, so an opaque ray only saw the cool skin, and the
  // march's sum was divided by the opacity (the mean over the gas). Now the gas absorbs FLAME_ABSORPTION per metre
  // (visible-light soot, Dalzell and Sarofim 1969) and the ray keeps the sum (Max 1995), with the gas's radiance over
  // the flame's emissivity.
  assert.equal(FLAME_ABSORPTION, 2.5);
  const Lm = (3.6 * (0.5 * 14 * 8 * 8)) / flameArea(8, [14, 8]);
  near(flameBeamLength(8, [14, 8]), Lm, 1e-12, 'Hottel mean beam length 3.6 V / A');
  near(flameEmissivity(0.7, 8, [14, 8]), 1 - Math.exp(-0.7 * Lm), 1e-12, 'grey emissivity');
  assert.ok(flameEmissivity(2.5, 1, [0.5, 0.5]) < 0.7, 'a metre-tall flame lets the scene through');
  assert.ok(flameEmissivity(2.5, 8, [14, 8]) > 0.99, 'an 8 m house fire is opaque');
  assert.throws(() => flameEmissivity(-1, 8, [14, 8]), RangeError);
  const area = flameArea(8, [14, 8]),
    e = flameEmissivity(0.7, 8, [14, 8]);
  near(
    flameCoreRadiance({ heat: 1e6, area, kelvin: 2200, emissivity: e }),
    flameCoreRadiance({ heat: 1e6, area, kelvin: 2200 }) / e,
    1e-12,
    "the gas's radiance is the surface's over the emissivity",
  );
  near(
    flameCoreRadiance({ heat: 1e15, area: 1, kelvin: 2200, emissivity: 0.5 }),
    flameCoreRadiance({ heat: 1e15, area: 1, kelvin: 2200 }),
    1e-12,
    'never above the blackbody: a grey flame radiates e sigma T^4 at most',
  );
  assert.throws(() => flameCoreRadiance({ heat: 1, area, kelvin: 2200, emissivity: 0 }), RangeError);
  const h = optionalGPU(),
    flame = Flame.attach(h.engine, { position: [0, 0, 0], length: 1, footprint: [0.5, 0.5] }),
    thick = Flame.attach(h.engine, { position: [0, 0, 0], length: 1, footprint: [0.5, 0.5], absorption: 7 });
  h.frame();
  near(flame.values[43], 2.5, 1e-6, 'absorption per metre reaches the march (was 18 per flame length)');
  near(thick.values[43], 7, 1e-6);
  const surface = flameCoreRadiance({ heat: flame.heatRelease, area: flameArea(1, [0.5, 0.5]), kelvin: 2200 });
  near(
    flame.values[36],
    Math.fround((FLAME_PEAK * surface) / flameEmissivity(2.5, 1, [0.5, 0.5])),
    1e-5,
    'gas radiance',
  );
  assert.ok(thick.values[36] < flame.values[36], 'a denser flame needs less radiance per unit gas');
  applyFlameSettings(flame, { 'flames.absorption': 2 });
  h.frame();
  near(flame.values[43], 5, 1e-6, 'the flames.absorption row scales it');
  const code = h.pipelines.findLast((p) => p.fragment?.entryPoint === 'fragment').fragment.module.code;
  assert.match(code, /let k=u\.box\.w;/, 'per metre: the march steps in metres');
  assert.doesNotMatch(code, /max\(1\.0-m\.trans/, 'no mean over the opacity');
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 1, absorption: 0 }), RangeError);
});

test('Flame slope and glow: the base follows the ground plane, the glow sources, haze and box reach the shader, and the depth pass follows the colour (KB-FLAME-FRONTEMBERS1)', () => {
  const h = optionalGPU(),
    flame = Flame.attach(h.engine, {
      position: [0, 0, 0],
      length: 10,
      footprint: [40, 6],
      yaw: Math.PI / 2,
      slope: [0.3, -0.1],
    }),
    off = Flame.attach(h.engine, { position: [0, 0, 0], length: 10, footprint: [40, 6], glow: 0 }),
    lit = Flame.attach(h.engine, {
      position: [0, 0, 0],
      length: 10,
      footprint: [8, 6],
      lights: Clustered.attach(h.engine),
    });
  h.frame();
  const extra = 48 + 16 * 4,
    v = flame.values;
  // Yaw 90 degrees: the footprint's x axis is world -z and its z axis world +x.
  near(v[extra + 4], 0.1, 1e-5, 'slope along the footprint x (world -z)');
  near(v[extra + 5], 0.3, 1e-5, 'slope along the footprint z (world x)');
  assert.equal(v[extra + 6], Math.fround(0.15), 'forest litter albedo with no lights');
  assert.equal(v[extra + 7], Math.fround(0.0005), 'a light haze by default');
  assert.equal(v[extra + 3], 4, 'four glow sources along a 40 m line of 10 m flames');
  near(v[extra + 2], 30, 1e-6, 'the glow reaches three flame lengths');
  assert.ok(
    v[extra + 12] >= 30 * 1.3 && v[extra + 13] >= 3.5 + 30 * 1.3,
    'the glow box holds the glow radius through the slope',
  );
  assert.ok(v[extra + 8] > 0 && v[extra + 8] > v[extra + 10], 'warm glow sources');
  assert.equal(off.values[extra + 3], 0, 'glow 0: no sources');
  assert.equal(lit.values[extra + 6], 0, 'with lights, the point lights light the ground');
  assert.ok(lit.values[extra + 7] > 0, 'with lights the air still glows');
  applyFlameSettings(flame, { 'flames.glow': 0 });
  h.frame();
  assert.equal(flame.values[extra + 3], 0, 'the flames.glow row turns it off');
  applyFlameSettings(flame, { 'flames.haze': 4 });
  h.frame();
  assert.equal(flame.values[extra + 7], Math.fround(0.002), 'the flames.haze row scales the haze');
  for (const bad of [
    { slope: [11, 0] },
    { slope: [0, Number.NaN] },
    { glow: -1 },
    { haze: 2 },
    { groundAlbedo: 1.5 },
    { glowRadius: 0.1 },
  ])
    assert.throws(
      () => Flame.attach(h.engine, { position: [0, 0, 0], length: 4, ...bad }),
      /slope|glow|haze|groundAlbedo|glowRadius/,
    );
  const passes = [];
  flame.registerPasses({ add: (p) => passes.push(p) });
  assert.deepEqual(
    passes.map((p) => [p.name.split(':').at(-1), p.order]),
    [
      ['draw', 5.95],
      ['depth', 5.96],
    ],
    'the colour before the particles (6), its depth right after',
  );
});

test('FireFront embers and slope: one ember effect per front flame volume, over its flames and in the wind, none where it is out; flames stand on the ground (KB-FLAME-FRONTEMBERS1)', async () => {
  const h = optionalGPU(),
    ground = (x, z) => 0.25 * x - 0.1 * z,
    make = (extra) =>
      FireFront.attach(h.engine, {
        size: [600, 200],
        origin: [-300, -100],
        cell: 5,
        fuel: 'FM4',
        moisture: 0.05,
        wind: [8, 0],
        spotting: 0,
        segment: 60,
        columns: 0,
        flames: 3,
        buildingFlames: 0,
        ground,
        ignitions: [{ at: [-200, 0], radius: 10 }],
        ...extra,
      }),
    front = make({}),
    bare = make({ flameEmbers: false });
  await Promise.all([front.ready, bare.ready]);
  assert.equal(front.flameEmbers.length, 3, 'one ember effect a front volume');
  assert.equal(bare.flameEmbers.length, 0, 'flameEmbers: false makes none');
  for (const e of front.flameEmbers) assert.equal(e.options.rate, 0, 'idle before the fire burns');
  for (let i = 0; i < 40; i++) front.advanceTime(2);
  const placed = front.flames().filter((f) => f.kind === 'front');
  assert.ok(placed.length > 0);
  for (const f of placed) {
    near(f.slope[0], 0.25, 1e-6, 'slope x from the ground');
    near(f.slope[1], -0.1, 1e-6, 'slope z from the ground');
  }
  let burning = 0;
  front.flameVolumes.forEach((flame, i) => {
    const e = front.flameEmbers[i].options,
      L = flame.options.length;
    assert.deepEqual(
      flame.options.slope,
      front.flames().find((f) => f.x === flame.options.position[0])?.slope ?? flame.options.slope,
    );
    if (!(L > 0)) return assert.equal(e.rate, 0, 'no embers where the volume is out');
    burning++;
    near(e.position[0], flame.options.position[0], 1e-9, 'over the flames');
    near(e.position[1], flame.options.position[1] + L / 3, 1e-9, 'a third of the flame up');
    assert.ok(e.rate > 0 && e.velocity[1] > 0, 'born and lofted');
    assert.ok(e.wind[0] > 0, 'carried downwind, ahead of the front');
  });
  assert.ok(burning > 0, 'some volume burns');
  const rate = front.flameEmbers.map((e) => e.options.rate);
  applyFlameSettings(front, { 'embers.count': 2 });
  front.flameEmbers.forEach((e, i) => near(e.options.rate, 2 * rate[i], 1e-9, 'the embers.count row scales the rate'));
  front.dispose();
  assert.equal(front.flameEmbers.length, 0, 'disposed with the front');
});

// The volume is WebGPU only, with no WebGL2 preview route: the preview is refused before the flame is built, so it
// cannot attach and then silently draw nothing (scripts/check-preview-contract.mjs, KB-ROOT-RED18).
test('Flame refuses the small WebGL2 preview before it is built and stays off the engine', async () => {
  const { Engine, TransformStore } = await import('../../core/dist/extension.js');
  const preview = new Engine(
    { width: 64, height: 64 },
    await TransformStore.create(16),
    { backend: 'webgl2', add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 0, 4], target: [0, 0, 0] },
  );
  try {
    const before = preview.plugins.size;
    assert.throws(
      () => Flame.attach(preview, { position: [0, 0, 0], length: 2 }),
      (error) => error.code === 'unsupported' && error.message.includes('https://margoengine.com/errors#webgpu'),
    );
    assert.equal(preview.plugins.size, before);
  } finally {
    preview.dispose();
  }
});

// KB-SCENES-TUNNELGPU1: the depth pass bound the scene depth it was writing (a `depth()` of the scene's own capture, as
// PostStack.depthTexture), which WebGPU refuses, and the whole frame's commands were lost. It also bound the fog its
// shader never reads, which an automatic layout refuses.
test('Flame over a scene depth and in fog: the depth pass writes the depth and binds neither it nor the fog', () => {
  const h = optionalGPU(),
    depth = Object.assign(
      h.engine.gpu.createTexture({ size: [128, 96], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING }),
      { depthOrArrayLayers: 1 },
    ),
    flame = Flame.attach(h.engine, {
      position: [0, 0, 0],
      length: 4,
      depth: () => depth,
      fog: { color: [0.1, 0.1, 0.1], near: 10, far: 200 },
    });
  h.frame();
  const code = (entry) => h.pipelines.findLast((p) => p.fragment?.entryPoint === entry).fragment.module.code;
  for (const entry of ['fragment', 'glowFragment', 'reactiveFragment', 'coverageFragment'])
    assert.match(code(entry), /var sceneDepth:texture_depth/, entry + ' ends its ray at the scene depth');
  assert.doesNotMatch(code('depthFragment'), /sceneDepth|binding\(11\)/, 'the depth pass samples no depth');
  assert.match(
    code('depthFragment'),
    /let mine=!\(abs\(along-leave\)/,
    'it marches from the face the colour pass does',
  );
  const bound = h.groups.map((g) => g.entries.map((e) => e.binding).join()).sort();
  // Glow, flame, reactive mask and the coverage mask (KB-LOOK-TV-FLAMEMASK1) end their rays at the scene depth in fog.
  assert.deepEqual(
    bound,
    ['0', '0,5,11,12', '0,5,11,12', '0,5,11,12', '0,5,11,12'],
    'the depth pass binds the uniform alone',
  );
  flame.dispose();
  depth.destroy();
});

// KB-VFX-FIRESHADOW1: a large fire's light cast no shadows (Flame had no option and Fire passed none), so it lit the
// aisle round a corner through the piers.
test("a large fire's light casts shadows: one point at the footprint's middle holds all of it, in one shadow slot", async (t) => {
  const e = await engine(t);
  stubDevice(e.gpu);
  const clustered = Clustered.attach(e);
  assert.throws(() => Fire.attach(e, { position: [0, 0, 0], flameLength: 4, lights: clustered }), {
    code: 'state',
  });
  assert.throws(() => Flame.attach(e, { position: [0, 0, 0], length: 4, lights: clustered, castShadow: true }), {
    code: 'state',
  });
  assert.throws(() => Flame.attach(e, { position: [0, 0, 0], length: 4, castShadow: 1 }), TypeError);
  LocalShadows.attach(e, { lights: clustered });
  const groups = LightGroups.attach(e, clustered),
    shape = { position: [10, 0, -4], footprint: [12, 3] },
    open = Flame.attach(e, { ...shape, length: 4, lights: groups, flicker: 0 }),
    fire = Fire.attach(e, {
      position: shape.position,
      flameLength: 4,
      width: 12,
      breadth: 3,
      lights: groups,
      smoke: false,
    }),
    unshadowed = Fire.attach(e, {
      position: [0, 0, 0],
      flameLength: 4,
      width: 12,
      lights: groups,
      castShadow: false,
      smoke: false,
    });
  for (const flame of [open, fire.flame, unshadowed.flame]) flame.onPreUpdate(1 / 30);
  const sum = (flame) => flame.steadyIntensities.reduce((a, b) => a + b, 0),
    on = (flame) => flame.lights.filter((l) => l.intensity > 0);
  assert.equal(fire.flame.lights.length, 1, 'one light, one shadow slot');
  const light = fire.flame.lights[0];
  assert.equal(light.castShadow, true);
  assert.deepEqual([...light.position], [10, 0.35 * 4, -4], "at the footprint's middle");
  assert.ok(light.radius > 0, 'its source radius softens the shadow');
  near(sum(fire.flame), sum(open), 1e-9, 'and it carries all the light of the open flame');
  assert.equal(on(open).length, 3);
  assert.ok(
    open.lights.every((l) => !l.castShadow),
    'a bare Flame casts none by default',
  );
  assert.equal(on(unshadowed.flame).length, 3);
  assert.ok(unshadowed.flame.lights.every((l) => !l.castShadow));
  fire.dispose();
  open.dispose();
  unshadowed.dispose();
});

// KB-FAULD-FIREDIM1: the light of a large fire follows its displayed brightness, so a tunnel exposed on what the fire
// lights was nearly black beside it; keyDistance meters the light on a white card.
test('keyDistance meters the firelight: a white card that far reads 1, the flames unchanged (E = I / d^2, L = E / pi)', () => {
  const h = optionalGPU(),
    e = h.engine,
    clustered = Clustered.attach(e),
    plain = Flame.attach(e, { position: [0, 0, 0], length: 1.6, footprint: [1.6, 0.96], flicker: 0 }),
    keyed = Fire.attach(e, {
      position: [0, 0, 0],
      flameLength: 1.6,
      keyDistance: 2,
      power: 1,
      lights: clustered,
      castShadow: false,
      smoke: false,
    });
  h.frame();
  // The card's pre-exposed luminance: the lights' luminous intensity over d^2, over pi.
  const card = () => keyed.flame.lights.reduce((sum, l) => sum + l.intensity * luma(l.color), 0) / 2 ** 2 / Math.PI,
    mean = card();
  assert.ok(mean > 0.5 && mean < 1.5, `the card reads about 1 through the flicker: ${mean}`);
  keyed.flame.options.flicker = 0;
  h.frame();
  near(card(), 1, 1e-6, 'steady flames: exactly 1');
  assert.equal(keyed.flame.peakRadiance, plain.peakRadiance, 'the flames keep their brightness');
  keyed.flame.options.lightPower = 3;
  h.frame();
  near(card(), 3, 1e-6, 'lightPower on top');
  assert.throws(() => Fire.attach(e, { position: [0, 0, 0], keyDistance: 2 }), TypeError, 'a hearth has its kit light');
  keyed.dispose();
  plain.dispose();
});

// KB-VFX-FLAMEHEAT1: with the camera shoulder gone (KB-LOOK-TV-POOLFAILS1) the flame's core was a fixed peak 1 times
// radiance whatever the fire, so the town-street fire came out a stop darker than before with no bright core, while
// its smoke glowed with the radiated share of its heat release. The core's radiance is now that same heat release's.
test('Flame core radiance comes from its heat release, as the smoke glow does, in scene light referred to the noon sun (KB-VFX-FLAMEHEAT1)', async () => {
  // A 1 MW fire one metre across: Heskestad's 2.7 m flame radiates 0.3 MW over its surface, about Shokri and Beyler's
  // measured pool-fire emissive power, 58 x 10^(-0.00823 D) kW/m^2.
  const D = 1,
    fp = [Math.sqrt(Math.PI) / 2, Math.sqrt(Math.PI) / 2],
    L = heskestadFlameLength(1e6, D),
    area = flameArea(L, fp),
    measured = 58e3 * 10 ** (-0.00823 * D);
  near(
    (FLAME_RADIANT_FRACTION * 1e6) / area,
    measured,
    0.1,
    'emissive power of a 1 MW fire against Shokri and Beyler 1989',
  );
  const one = flameCoreRadiance({ heat: 1e6, area, kelvin: 2200 });
  near(
    flameCoreRadiance({ heat: 2e6, area, kelvin: 2200 }),
    2 * one,
    1e-12,
    'twice the heat on the same flame is twice the radiance',
  );
  near(
    flameCoreRadiance({ heat: 1e6, area, kelvin: 2200, noon: 2 * Math.PI }),
    2 * one,
    1e-12,
    'referred to the noon sun',
  );
  assert.ok(
    flameCoreRadiance({ heat: 1e6, area, kelvin: 1500 }) < one / 10,
    'a cool flame shows far less light (Planck)',
  );
  near(
    flameCoreRadiance({ heat: 1e15, area: 1, kelvin: 2200 }),
    flameCoreRadiance({ heat: (5.670374419e-8 * 2200 ** 4) / FLAME_RADIANT_FRACTION, area: 1, kelvin: 2200 }),
    1e-12,
    'never above the blackbody at the core',
  );
  assert.throws(() => flameCoreRadiance({ heat: -1, area, kelvin: 2200 }), RangeError);
  assert.throws(() => flameCoreRadiance({ heat: 1, area: 0, kelvin: 2200 }), RangeError);
  assert.throws(() => flameCoreRadiance({ heat: 1, area, kelvin: 2200, noon: 0 }), RangeError);
  // A bigger fire shows a brighter core than a hearth; the hearth stays near the old peak of 1.
  const h = optionalGPU(),
    hearth = Flame.attach(h.engine, { position: [0, 0, 0], length: 0.25, footprint: [0.62, 0.37] }),
    house = Flame.attach(h.engine, { position: [0, 0, 0], heat: 20e6, footprint: [8, 8] });
  h.frame();
  // The core radiance from the heat release is the surface's (no emissivity); since KB-VFX-FLAMELOOK1's emission per
  // metre of soot, peakRadiance is the gas's, the surface's over the flame's emissivity (a thin hearth's gas is brighter
  // than the surface it shows).
  assert.ok(hearth.surfaceRadiance > 0.5 && hearth.surfaceRadiance < 2, `hearth core ${hearth.surfaceRadiance}`);
  assert.ok(
    house.surfaceRadiance > 2 * hearth.surfaceRadiance,
    `a 20 MW house fire is brighter: ${house.surfaceRadiance}`,
  );
  near(
    hearth.peakRadiance,
    hearth.surfaceRadiance / flameEmissivity(FLAME_ABSORPTION, 0.25, [0.62, 0.37]),
    1e-9,
    "the hearth's gas is its surface over its emissivity",
  );
  near(house.heatRelease, 20e6, 1e-12, 'the given heat');
  near(
    hearth.heatRelease,
    heskestadHeat(0.25, Math.sqrt((4 * 0.62 * 0.37) / Math.PI)),
    1e-12,
    "Heskestad's for a length",
  );
  const line = Flame.attach(h.engine, { position: [0, 0, 0], intensity: 5000, footprint: [30, 4] });
  near(line.heatRelease, 5000 * 1000 * 30, 1e-12, 'a fireline intensity along its stretch');
  house.options.noon = 2 * Math.PI;
  const was = house.values[36];
  h.frame();
  near(house.values[36], 2 * was, 1e-6, 'noon is read every frame');
  for (const f of [hearth, house, line]) f.dispose();
  // A FireFront's flames take the heat its segments give their smoke, and the noon its columns glow by.
  const front = FireFront.attach(h.engine, {
    size: [600, 300],
    cell: 4,
    fuel: 'FM4',
    moisture: 0.05,
    wind: [8, 0],
    spotting: 0,
    segment: 60,
    columns: 0,
    flames: 3,
    buildingFlames: 0,
    ignitions: [{ at: [-200, 0], radius: 10 }],
  });
  await front.ready;
  front.noon = 7;
  h.context.delta = 2.1;
  for (let step = 0; step < 20; step++) h.frame();
  const lit = front.flameVolumes.filter((f) => f.options.length > 0);
  assert.ok(lit.length > 0, 'some flames burn');
  const heats = front.flames().map((f) => f.heat / 0.7);
  for (const f of lit) {
    assert.equal(f.options.noon, 7, 'the front noon');
    assert.ok(
      heats.some((q) => Math.abs(q - f.options.heat) <= 1e-6 * q),
      'a segment heat release over 0.7',
    );
  }
  front.dispose();
});

// The crater fires of the RAF Fauld film: the store's incendiaries burned on in the craters for minutes (21 MU leaflet,
// Storrar's dump "brought under control by the Fire Service"), where the burst's own fire lasted seconds.
test('a burning bed rises over its spread, holds fuel x heat / burnTime while every piece burns, and goes out', () => {
  const bed = burningBed({ fuel: 1000, area: 100, burnTime: 600, heatOfCombustion: 24.7e6, spread: 60 }),
    full = (1000 * 24.7e6) / 600;
  assert.equal(bed.duration, 660);
  assert.ok(Math.abs(bed.diameter - Math.sqrt(400 / Math.PI)) < 1e-12);
  assert.equal(bed.power(-1), 0, 'nothing before the first piece catches');
  assert.ok(Math.abs(bed.power(30) - full / 2) < 1e-3, 'half alight halfway through the spread');
  for (const t of [60, 300, 600]) assert.ok(Math.abs(bed.power(t) - full) < 1e-3, `steady at ${t} s`);
  assert.ok(Math.abs(bed.power(630) - full / 2) < 1e-3, 'half gone out halfway through the last spread');
  assert.equal(bed.power(660), 0);
  assert.equal(bed.power(1e4), 0);
  // The whole fuel's heat comes out over the burn (the trapezoid's area).
  let energy = 0;
  for (let t = 0; t < 660; t += 0.5) energy += bed.power(t + 0.25) * 0.5;
  assert.ok(Math.abs(energy / (1000 * 24.7e6) - 1) < 1e-9, `energy ${energy}`);
  // The flames are Heskestad's over the bed: 0.235 (41,167 kW)^0.4 - 1.02 x 11.28 m = 4.97 m by hand.
  assert.ok(Math.abs(bed.flameLength(300) - 4.968) < 0.001, `L ${bed.flameLength(300)}`);
  assert.equal(bed.flameLength(700), 0);
  // No spread: all catch at 0 and go out together.
  const flash = burningBed({ fuel: 1, area: 1, burnTime: 10, heatOfCombustion: 1e6 });
  assert.equal(flash.duration, 10);
  assert.equal(flash.power(0), 1e5);
  assert.equal(flash.power(10), 0);
  for (const bad of [{ fuel: 0 }, { area: -1 }, { burnTime: Number.NaN }, { heatOfCombustion: 0 }, { spread: -1 }])
    assert.throws(() => burningBed({ fuel: 1, area: 1, burnTime: 1, heatOfCombustion: 1, ...bad }), RangeError);
  assert.throws(() => bed.power(Number.NaN), RangeError);
  // The 4 lb magnesium bomb: 0.567 kg x 24.7 MJ/kg over 600 s, about 23 kW each (TM 3-330; NIST-JANAF).
  const one = burningBed({ ...INCENDIARY_4LB, fuel: INCENDIARY_4LB.itemMass, area: 0.1 });
  assert.ok(Math.abs(one.power(1) - 23341.5) < 0.1, `one bomb ${one.power(1)} W`);
});

test("Flame heat follows McCaffrey's three zones: continuous to 0.4 L, intermittent to L, plume above (KB-VFX-FLAMELOOK1)", () => {
  // McCaffrey 1979 (NBSIR 79-1910): dT / T0 = (kappa / (0.9 sqrt(2 g)))^2 z*^(2 eta - 1), z* = z / Q^(2/5), the tip at
  // z* 0.20. Written here from the paper: kappa 6.8, 1.9, 1.1 and eta 1/2, 0, -1/3 over z* below 0.08, to 0.20, above.
  const rise = (zs) => {
    const k = (kappa, eta) => (kappa / (0.9 * Math.sqrt(2 * 9.81))) ** 2 * zs ** (2 * eta - 1);
    return zs < 0.08 ? k(6.8, 0.5) : zs <= 0.2 ? k(1.9, 0) : k(1.1, -1 / 3);
  };
  const continuous = rise(0.04);
  near(293 * continuous, 853, 0.01, "the continuous zone's excess, about 850 K over 293 K");
  for (const h of [0, 0.2, 0.4]) assert.equal(flameTemperatureRise(h), 1, `continuous at ${h} L`);
  assert.equal(flameTemperatureRise(-0.3), 1, 'below the base, the continuous zone');
  for (const h of [0.5, 0.7, 1, 1.35, 2])
    near(flameTemperatureRise(h), Math.min(1, rise(0.2 * h) / continuous), 1e-9, `McCaffrey at ${h} L`);
  near(flameTemperatureRise(1), 0.39, 0.01, 'about 0.39 of the continuous excess at the mean flame height');
  for (let h = 0; h < 3; h += 0.05)
    assert.ok(flameTemperatureRise(h + 0.05) <= flameTemperatureRise(h) + 0.03, `falls with height at ${h} L`);
  assert.throws(() => flameTemperatureRise(Number.NaN), RangeError);
  const h = optionalGPU(),
    flame = Flame.attach(h.engine, { position: [0, 0, 0], length: 2, footprint: [1, 1] });
  h.frame();
  const code = h.pipelines.findLast((p) => p.fragment?.entryPoint === 'fragment').fragment.module.code;
  assert.match(code, /fn mccaffrey\(h:f32\)->f32/, 'the shader carries the profile');
  assert.match(
    code,
    /let heat=clamp\(2\.0\*v\+0\.55-1\.56\*\(1\.0-mccaffrey\(h\)\)\+1\*mccaffrey\(h\)\*\(smoothstep\(0\.3,0\.7,skin\)-0\.5\)\*2\.0,0\.0,1\.0\);/,
    'the heat follows it, with the skin spread scaled by it (KB-VFX-FLAMELOOK1)',
  );
  assert.doesNotMatch(code, /-0\.7\*h/, 'no straight fall with height');
  flame.dispose();
});

test('KB-VFX-FLAMECHECK1: on a display target a core above display white keeps its blackbody hue (no per-channel clip)', () => {
  const h = optionalGPU(),
    flame = Flame.attach(h.engine, { position: [0, 0, 0], length: 8, footprint: [14, 8] });
  h.frame();
  const format = h.context.format ?? h.engine.context?.format ?? 'bgra8unorm',
    code = h.pipelines.findLast((p) => p.fragment?.entryPoint === 'fragment').fragment.module.code;
  assert.ok(!format.includes('float'), `the harness draws to a display target (${format})`);
  assert.ok(flame.peakRadiance > 1, `an 8 m core is above display white: ${flame.peakRadiance}`);
  const clip = code.indexOf('c=c/max(1.0,max(c.x,max(c.y,c.z)));'),
    written = code.indexOf('return vec4f(c*alpha,alpha);');
  assert.ok(clip > 0 && clip < written, 'the colour is scaled by its brightest channel before it is written');
  const glow = h.pipelines.findLast((p) => p.fragment?.entryPoint === 'glowFragment').fragment.module.code;
  assert.match(glow, /add=add\/max\(1\.0,max\(add\.x,max\(add\.y,add\.z\)\)\);/, 'the glow keeps its hue too');
  // The same scale on the CPU: a 2,200 K core at its radiance reads its own orange, green under red.
  const core = blackbodyColor(2200).map((c) => c * flame.peakRadiance),
    top = Math.max(...core),
    shown = core.map((c) => c / Math.max(1, top));
  assert.ok(shown[0] === 1 && shown[1] < shown[0] && shown[2] < shown[1], `orange, not yellow-white: ${shown}`);
  near(shown[1] / shown[0], blackbodyColor(2200)[1] / blackbodyColor(2200)[0], 1e-9, 'the blackbody green over red');
  flame.dispose();
});

test("KB-VFX-FLAMECHECK1: torching trees stand apart as wide as their crowns and merge at Sugawa, Takahashi and Oka's height", () => {
  // Their eq. (2) with a = 0.14, V / Q^(1/3) = 0.7 and (g D)^(1/2) = 0.44, no end entrainment: S / Lm = 0.565.
  near(1 / CROWN_MERGE_SLOPE, 0.14 * (0.7 / 0.44) ** 3, 1e-12, "the panelled burners' slope");
  near(1 / CROWN_MERGE_SLOPE, 0.565, 0.005, 'S / Lm about 0.565');
  near(crownMergeHeight(8, 4), 1.77 * 4, 0.01, 'a 4 m gap merges about 7.1 m up');
  assert.equal(crownMergeHeight(8, 8), 0, 'touching crowns merge at their base');
  assert.equal(crownMergeHeight(8, 10), 0, 'never below the base');
  near(crownMergeHeight(16, 4) / crownMergeHeight(10, 4), 2, 1e-12, 'linear in the gap, not the heat release');
  assert.throws(() => crownMergeHeight(Number.NaN, 1), RangeError);
  const h = optionalGPU(),
    crown = Flame.attach(h.engine, { position: [0, 14, 0], length: 22, footprint: [44, 10], crowns: 8 }),
    wide = Flame.attach(h.engine, { position: [0, 14, 0], length: 22, footprint: [44, 10], crowns: 8, crownWidth: 6 }),
    surface = Flame.attach(h.engine, { position: [0, 0, 0], length: 22, footprint: [44, 10] });
  h.frame();
  near(crown.values[37], 0.25 - 0.25 / 2.6, 1e-6, 'the base: half the spacing across, less the surface offset');
  near(crown.values[47], crownMergeHeight(8, 4), 1e-5, 'the merging height reaches the shader');
  near(wide.values[47], crownMergeHeight(8, 6), 1e-5, 'wider crowns merge lower');
  assert.ok(wide.values[37] > crown.values[37], 'and stand wider');
  assert.equal(surface.values[37], 0, 'a surface fire has no trees');
  assert.equal(surface.values[47], 0);
  const code = h.pipelines.findLast((p) => p.fragment?.entryPoint === 'fragment').fragment.module.code;
  assert.match(code, /let r=mix\(u\.look\.y,0\.34\*pow/, "each tree's column narrows to its crown under the merge");
  assert.throws(
    () => Flame.attach(h.engine, { position: [0, 0, 0], length: 22, footprint: [44, 10], crowns: 8, crownWidth: 9 }),
    RangeError,
  );
  for (const f of [crown, wide, surface]) f.dispose();
});

// KB-VFX-FLAMESMEAR1. A shot drawn in sub-frames drew every pixel of a flame at its sub-frame's one time, so a pattern
// rising tens of pixels within the shutter showed as stepped copies (parallel ridges on the town-street right front).
// Each pixel now draws the flame at its own time in the sub-frame's slice: `shutter` of the time since the draw before.
test('regression KB-VFX-FLAMESMEAR1: each pixel draws the flame at its own time in the shutter slice', async () => {
  const h = optionalGPU(),
    time = 48 + 16 * 4 + 20, // the time vec4 after the relief span
    plain = Flame.attach(h.engine, { position: [0, 0, 0], length: 4 }),
    shut = Flame.attach(h.engine, { position: [0, 0, 0], length: 4, shutter: 0.5 });
  h.frame();
  assert.equal(shut.values[time], 0, 'no draw before the first: no spread');
  const at = shut.time;
  h.frame();
  near(shut.values[time], 0.5 * (shut.time - at), 1e-6, 'half the time since the draw before');
  assert.equal(plain.values[time], 0, 'default 0: every pixel draws the clock');
  shut.options.shutter = 1;
  const before = shut.time;
  h.frame();
  near(shut.values[time], shut.time - before, 1e-6, 'changeable between frames');
  shut.resetTime();
  h.frame();
  assert.equal(shut.values[time], 0, 'a reset starts again with no draw before');
  assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 4, shutter: 2 }), RangeError);
  // The shader's zone reads the pixel's time, never the clock alone; march sets it from the spread.
  const { readFileSync } = await import('node:fs'),
    source = readFileSync(new URL('../src/flame.ts', import.meta.url), 'utf8'),
    zone = source.slice(source.indexOf('fn zone(q:vec3f)'), source.indexOf('fn encodeSrgb'));
  assert.ok(!zone.includes('u.eye.w') && zone.includes('now'), "zone() runs on the pixel's time");
  assert.match(source, /now=u\.eye\.w\+\(hash3\([^;]*\)-0\.5\)\*u\.time\.x;/);
  // A FireFront hands its shutter to every flame volume, as the shot page's shutter hook does.
  const front = FireFront.attach(optionalGPU().engine, {
    size: [200, 100],
    cell: 4,
    fuel: 'FM4',
    wind: [8, 0],
    spotting: 0,
    columns: 0,
    flames: 2,
    buildingFlames: 0,
    ignitions: [{ at: [-50, 0], radius: 10 }],
  });
  assert.equal(front.setFlameShutter(0.25), front, 'set before the volumes are made');
  await front.ready;
  assert.deepEqual(
    front.flameVolumes.map((f) => f.options.shutter),
    [0.25, 0.25],
    'volumes made later take it',
  );
  front.setFlameShutter(0.5);
  assert.deepEqual(
    front.flameVolumes.map((f) => f.options.shutter),
    [0.5, 0.5],
  );
  assert.throws(() => front.setFlameShutter(-1), RangeError);
});

// KB-VFX-FLAMEBOX1. The flame's box stood 0.2 L plus 0.3 of the footprint's narrow side past the footprint (before
// `flames.size`), but zone() reaches 0.12 L plus up to 1.2 + 0.3 flicker (+ 0.6 in a crown fire) times (0.35 L plus
// half the narrow side) past it: the box cut the flames along its faces, so the timber-valley crown fires seen from the
// air lay as flat patches with straight edges. The margin now is that reach.
test('Flame box: its margin holds all the flame zone reaches, so its faces never cut the flames (KB-VFX-FLAMEBOX1)', () => {
  const h = optionalGPU(),
    cases = [
      [2, [1, 1], 0],
      [8, [14, 8], 0],
      [30, [200, 40], 0],
      [30, [200, 40], 9],
      [40, [120, 60], 9],
    ],
    flames = cases.map(([length, footprint, crowns]) =>
      Flame.attach(h.engine, { position: [0, 0, 0], length, footprint, ...(crowns ? { crowns } : {}) }),
    );
  h.frame();
  for (let k = 0; k < cases.length; k++) {
    const [L, fp, crowns] = cases[k],
      u = flames[k].values,
      narrow = Math.min(u[24], u[25]) + 0.12 * L,
      reach = 0.12 * L + (1.2 + 0.3 * Math.abs(u[34]) + (crowns ? 0.6 : 0)) * (0.35 * L + 0.5 * narrow);
    assert.ok(u[40] >= reach * (1 - 1e-6), `L ${L} fp ${fp} crowns ${crowns}: margin ${u[40]} against reach ${reach}`);
    if (crowns) continue;
    // The surface fire's twin: no density on the box's faces at any height or time.
    for (let t = 0; t < 6; t += 0.5) {
      const z = surfaceFlame({ L, fp, time: t, seed: 3 });
      for (let i = 0; i < 400; i++) {
        const y = ((i % 40) / 40) * 1.6 * L,
          across = (((i * 37) % 400) / 400 - 0.5) * fp[1];
        assert.equal(
          zone([fp[0] / 2 + u[40], y, across], z).density,
          0,
          `L ${L}: flame on the x face at t ${t}, y ${y}`,
        );
        assert.equal(
          zone([(((i * 53) % 400) / 400 - 0.5) * fp[0], y, fp[1] / 2 + u[40]], z).density,
          0,
          `L ${L}: z face`,
        );
      }
    }
  }
  // The old margin cut a 2 m flame: the twin has flame on its face.
  let cut = 0;
  for (let t = 0; t < 6; t += 0.5)
    for (let i = 0; i < 400; i++)
      cut += zone(
        [0.5 + 0.2 * 2 + 0.3 * 1, ((i % 40) / 40) * 3.2, ((i * 37) % 400) / 400 - 0.5],
        surfaceFlame({ L: 2, fp: [1, 1], time: t, seed: 3 }),
      ).density;
  assert.ok(cut > 0, 'the old margin cut the flame');
});
