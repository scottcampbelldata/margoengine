// Smoke (@margoengine/vfx/smoke): a smoke column that rises by the plume law. The CPU half: the buoyancy flux of a
// heat release, the calm plume of Morton, Taylor and Turner 1956, the bent-over "2/3 law" plume and the stable final
// rises of Briggs 1969, the curves a Smoke writes for its particles (rewritten in place, never reallocated), the wind
// rule it shares with Fire, and option errors. The GPU half (puffs read back on WebGPU and the WebGL2 layer: rise,
// lean, the same bytes twice, no GPU object over 60 frames) is smoke-check.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Smoke,
  airStability,
  buoyancyFlux,
  plumeRise,
  PLUME_ENTRAINMENT,
  TWO_THIRDS_LAW,
  BENT_PLUME_RADIUS,
  RADIANT_FRACTION,
  FLAME_LUMINANCE,
  NOON_ILLUMINANCE,
  flameHeight,
  glowPower,
  SMOKE_FADE_IN,
  smokeAlphaCurve,
  ceilingJetSpeed,
  dilutedOpacity,
  PLUME_TURBULENCE,
  breakupAge,
  smokeLifetime,
  windTurbulence,
  BREAKUP_DISSIPATION,
  RICHARDSON,
  VISIBLE_CONTRAST,
  prewarmSchedule,
  smokeSpacing,
  SMOKE_SIZE_RANGE,
} from '../dist/smoke.js';
import { curves as curvesFeature } from '../dist/curves.js';
import { evaluateNodes } from '../dist/nodes.js';
import { followStep } from '../dist/over-life.js';
import { optionalGPU as harness } from '../../../tests/support/optional-gpu.js';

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

test('buoyancy flux: Briggs eq. 4.20, F = g Q / (pi c_p rho T): about 8.8 m^4/s^3 a megawatt at 15 C', () => {
  near(buoyancyFlux(1e6), 8.8, 0.005, '1 MW');
  near(buoyancyFlux(5e6) / buoyancyFlux(1e6), 5, 1e-12, 'linear in the heat');
  near(buoyancyFlux(1e6, 300) / buoyancyFlux(1e6), 288.15 / 300, 1e-12, 'over the air temperature');
  assert.equal(buoyancyFlux(0), 0);
  assert.throws(() => buoyancyFlux(-1), RangeError);
  assert.throws(() => buoyancyFlux(1e6, 0), RangeError);
  near(airStability(0.0098), 3.34e-4, 0.01, 'isothermal air');
});

test('calm plume: MTT 1956 similarity: radius (6/5) alpha z, speed falling as z^(-1/3), rise t^(3/4)', () => {
  const F = buoyancyFlux(5e6),
    a = PLUME_ENTRAINMENT,
    W = Math.cbrt((25 * F) / (48 * a * a));
  // Far above a small source the plume forgets it: rise^(4/3) = (4/3) W t, the closed form of dz/dt = W z^(-1/3).
  const p = plumeRise(600, F, 0, 0.01);
  near(p.rise, ((4 / 3) * W * 600) ** 0.75, 0.002, 'rise at 600 s');
  near(p.speed, W / Math.cbrt(p.rise), 0.002, 'speed');
  near(p.radius, 1.2 * a * p.rise, 0.002, 'radius');
  assert.equal(p.bent, false);
  // MTT's fluxes: with b = (6/5) alpha z and w = W z^(-1/3), the buoyancy flux b^2 w g' is F at every height when
  // d(b^2 w^2)/dz = b^2 g' (the momentum equation), so (4/3) b^2 w^2 / z = F / w.
  for (const t of [10, 100, 1000]) {
    const q = plumeRise(t, F, 0, 0.001),
      z = q.rise;
    near(((4 / 3) * q.radius ** 2 * q.speed ** 3) / z, F, 0.01, `buoyancy flux at ${t} s`);
  }
  // A source of radius r0 starts the column at that width (the virtual origin lies r0 / (1.2 alpha) below it).
  const s = plumeRise(0, F, 0, 2);
  assert.equal(s.rise, 0);
  near(s.radius, 2, 1e-9, 'source radius');
});

test('bent-over plume: Briggs eq. 4.31, rise 1.6 F^(1/3) x^(2/3) / U downwind, radius 0.5 z', () => {
  const F = buoyancyFlux(5e6);
  for (const U of [2, 5, 15]) {
    const t = 300,
      p = plumeRise(t, F, U, 0.001);
    assert.equal(p.bent, true, `bent at ${U} m/s`);
    near(p.rise, (TWO_THIRDS_LAW * Math.cbrt(F) * (U * t) ** (2 / 3)) / U, 0.01, `rise at ${U} m/s`);
    near(p.radius, BENT_PLUME_RADIUS * p.rise, 0.01, `radius at ${U} m/s`);
    // Dividing the wind by 8 doubles the rise at a given time (U^(-1/3)) and multiplies it by 4 at a given distance.
    near(plumeRise(t, F, U / 8, 0.001).rise / p.rise, 2, 0.02, 'U^(-1/3) at a time');
  }
  // The column always follows the lower plume, so wind never lifts it: the calm column bounds every bent one.
  for (const t of [0.5, 5, 50]) assert.ok(plumeRise(t, F, 3, 2).rise <= plumeRise(t, F, 0, 2).rise + 1e-9);
});

test('stable air: the column levels off at Briggs eq. 4.25 (calm) and eq. 5.7 (wind) and stops rising', () => {
  const F = buoyancyFlux(5e6),
    s = airStability(0.0098);
  const calm = plumeRise(3600, F, 0, 2, s);
  assert.equal(calm.level, true);
  near(calm.rise, 5.0 * F ** 0.25 * s ** -0.375, 1e-12, 'calm final rise');
  assert.equal(calm.speed, 0);
  const windy = plumeRise(3600, F, 5, 2, s);
  near(windy.rise, 2.9 * Math.cbrt(F / (5 * s)), 1e-12, 'windy final rise');
  assert.equal(plumeRise(1, F, 5, 2, s).level, false, 'below the ceiling it still rises');
  assert.equal(plumeRise(3600, F, 0, 2, 0).level, false, 'neutral air has no ceiling');
});

// The curve the GPU follows: a particle's velocity is w0 times the piecewise-linear speed curve at its age (the
// overLife edit of the simulation), stepped at 1/60 s. Its height stays within 7% of the law after the first second
// and its top within 4% (the 32 samples cannot follow the kink where a column bends over; measured 5.9% at 2 m/s).
const climb = (smoke, frames, dt) => {
  const { speed } = smoke.effect.options.overLife,
    w0 = smoke.effect.options.velocity[1],
    L = smoke.effect.options.lifetime[0],
    n = speed.length,
    at = (a) => {
      const x = Math.min(1, Math.max(0, a)) * (n - 1),
        k = Math.min(Math.floor(x), n - 2);
      return speed[k] + (speed[k + 1] - speed[k]) * (x - k);
    };
  let v = w0 * speed[0],
    z = 0;
  const heights = [];
  for (let i = 1; i <= frames; i++) {
    v += w0 * (at((i * dt) / L) - at(((i - 1) * dt) / L));
    z += v * dt;
    heights.push(z);
  }
  return heights;
};

test("Smoke writes the plume as its puffs' speed and size curves, within 7% of the law and 4% at the top", () => {
  for (const U of [0, 2, 5, 15]) {
    const h = optionalGPU(),
      smoke = Smoke.attach(h.engine, {
        position: [0, 0, 0],
        heat: 5e6,
        prewarm: false,
        lifetime: 60,
        // The plume law alone: at 15 m/s the wind's turbulence breaks a 5 MW column up within 3 m (KB-VFX-SMOKELIFE1).
        ambient: 0,
        ...(U ? { wind: [U, 0] } : {}),
      });
    h.frame();
    const heights = climb(smoke, 3600, 1 / 60);
    let worst = 0;
    for (let i = 59; i < heights.length; i++)
      worst = Math.max(worst, Math.abs(heights[i] / smoke.column((i + 1) / 60).rise - 1));
    assert.ok(worst <= 0.07, `${U} m/s: worst ${worst}`);
    near(heights.at(-1), smoke.column(60).rise, 0.04, `${U} m/s top`);
    // The size curve is the column's radius over the source radius.
    const { size } = smoke.effect.options.overLife;
    near(size.at(-1), smoke.column(60).radius / 2, 1e-9, 'size at the top');
    assert.equal(smoke.effect.options.size, 2, 'born an eddy wide: half the source width');
    smoke.dispose();
  }
});

test('Smoke rewrites its curves in place when the wind or heat changes, and makes no GPU object after attach', () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 2, 0], prewarm: false, lifetime: 60 });
  h.frame();
  const { speed, size } = smoke.effect.options.overLife,
    before = [...speed],
    made = h.resources.length;
  for (let f = 0; f < 60; f++) {
    smoke.setWind([1 + f / 10, -f / 20]);
    smoke.options.heat = 1e6 + f * 1e5;
    smoke.options.color = [0.2 + f / 200, 0.2, 0.2];
    smoke.options.opacity = 0.3 + f / 200;
    smoke.options.turbulence = f / 30;
    h.frame();
  }
  assert.equal(h.resources.length, made, 'no buffer or texture made over 60 frames');
  assert.equal(smoke.effect.options.overLife.speed, speed, 'the same array');
  assert.equal(smoke.effect.options.overLife.size, size, 'the same array');
  assert.notDeepEqual([...speed], before, 'the wind bent the column');
  // The colour is the last one set; its alpha the most opaque age's: the puffs born at 1 - 0.405^4 (0.595 for the column,
  // a half-width puff carries it on a quarter of the area), and survivors high up carrying the retired puffs' cover,
  // the puff's opacity over the share drawn, which reaches opaque where no more can retire (KB-VFX-SMOKEORDER1).
  const { alpha, survive } = smoke.effect.options.curves;
  assert.deepEqual(
    smoke.effect.options.color.slice(0, 3).map((c) => +c.toFixed(6)),
    [0.495, 0.2, 0.2],
  );
  assert.ok(smoke.effect.options.color[3] >= 1 - 0.405 ** 4, 'at least the birth opacity');
  assert.ok(
    survive.some((share, k) => share < 1 && alpha[k] === 1),
    'opaque survivors set it',
  );
  assert.equal(smoke.effect.options.color[3], 1);
  smoke.dispose();
});

test("Smoke follows the wind rule of Fire: its own wind stays, without one it takes the fire's, and calm is upright", () => {
  const h = optionalGPU();
  const own = Smoke.attach(h.engine, { position: [0, 0, 0], wind: [4, 0], prewarm: false, lifetime: 60 });
  h.frame();
  assert.deepEqual(own.effect.options.wind, [4, 0]);
  near(
    own.column(30).rise,
    plumeRise(30, buoyancyFlux(5e6), 4, 2, 0, undefined, windTurbulence(4)).rise,
    1e-12,
    'the column bends in its own wind (and breaks up in its turbulence)',
  );
  own.setWind(undefined);
  h.frame();
  assert.equal(own.effect.options.wind, undefined, 'given back to the weather');
  near(own.column(30).rise, plumeRise(30, buoyancyFlux(5e6), 0, 2).rise, 1e-12, 'upright in calm air');
  // A fire's flames carry the wind (its own, or the drive's): the smoke over it takes that wind each frame.
  const flames = { options: { position: [1, 0.5, 2], wind: [3, 4] } },
    fed = Smoke.attach(h.engine, { fire: { particles: { flames } }, prewarm: false });
  h.frame();
  assert.deepEqual(fed.effect.options.position, [1, 0.5, 2], 'stands on the flames');
  assert.deepEqual(fed.effect.options.wind, [3, 4]);
  near(
    fed.column(10).rise,
    plumeRise(10, buoyancyFlux(20000), 5, 0.3, 0, undefined, windTurbulence(5)).rise,
    1e-12,
    "a hearth fire in the fire's wind (broken up by its turbulence)",
  );
  flames.options.wind = [0, 1];
  h.frame();
  assert.deepEqual(fed.effect.options.wind, [0, 1], 'follows the fire');
  own.dispose();
  fed.dispose();
});

test('Smoke in calm air drags its puffs toward rest as a wind would toward itself (KB-FIRE-SMOKEVEIL1)', () => {
  // Without a wind the curl churn (an acceleration) had nothing to hold it: over a minute's life it walked puffs
  // hundreds of metres, along the ground and over the camera, a dark veil over a fire. A puff now feels the 0.25 s drag
  // of the wind rule toward rest; a wind takes the drag over (toward itself) and the still-air term goes to 0.
  const h = optionalGPU();
  const sample = { position: [0, 0, 0], velocity: [3, 5, -2], size: 1, color: [1, 1, 1], life: 1, age: 0 };
  const calm = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, lifetime: 60 });
  h.frame();
  const graph = calm.effect.options.nodes.graph;
  assert.deepEqual(
    evaluateNodes(graph, sample),
    [-12, 0, 8],
    'horizontal drag 4/s toward rest; the rise is left alone',
  );
  calm.setWind([0, 0]);
  h.frame();
  assert.deepEqual(evaluateNodes(graph, sample), [-12, 0, 8], '[0, 0] is calm air too');
  calm.setWind([5, 0]);
  h.frame();
  assert.deepEqual(evaluateNodes(graph, sample).map(Math.abs), [0, 0, 0], 'a wind does the dragging itself');
  calm.setWind({ sample: () => [0, 0, 0] });
  h.frame();
  assert.deepEqual(evaluateNodes(graph, sample), [-12, 0, 8], 'a field that is calm at the column');
  const flames = { options: { position: [1, 0.5, 2], wind: [3, 4] } },
    fed = Smoke.attach(h.engine, { fire: { particles: { flames } }, prewarm: false });
  assert.deepEqual(
    evaluateNodes(fed.effect.options.nodes.graph, sample).map(Math.abs),
    [0, 0, 0],
    "in the fire's wind from attach",
  );
  calm.dispose();
  fed.dispose();
});

test('Smoke options: bad values name the fix', () => {
  const h = optionalGPU();
  assert.throws(() => Smoke.attach(h.engine, {}), /position/);
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0] }), TypeError);
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0, 0], heat: -1 }), RangeError);
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0, 0], radius: 0 }), RangeError);
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0, 0], lifetime: 0 }), RangeError);
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0, 0], opacity: 2 }), RangeError);
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0, 0], color: [2, 0, 0] }), RangeError);
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0, 0], stability: -1 }), RangeError);
  assert.throws(() => Smoke.attach(h.engine, { fire: {} }), /Fire/);
  assert.throws(() => Smoke.attach(h.engine, null), TypeError);
});

// KB-VFX-SMOKEROPE1: a fire front's columns were a thin grey rope (2 m source, 60 s life, standing on the ground in
// neutral air), new puffs took a fifth of their life (12 s) to show, and at night nothing lit them.
test('a puff shows within a second whatever its lifetime; the column keeps its fade at the top', () => {
  for (const life of [6, 60, 300]) {
    const a = smokeAlphaCurve(life),
      at = (sec) => {
        const x = (sec / life) ** (1 / smokeSpacing(life)) * (a.length - 1),
          i = Math.min(a.length - 2, Math.floor(x));
        return a[i] + (a[i + 1] - a[i]) * (x - i);
      };
    assert.equal(a.length, 32);
    // The old curve [0, 1, 1, 0.85, 0.5, 0] showed 0.083 at 1 s of a 60 s life and 0.017 of a 300 s life.
    assert.ok(at(SMOKE_FADE_IN) >= 0.7, `${life} s life: alpha ${at(SMOKE_FADE_IN)} at 1 s`);
    assert.ok(at(2 * SMOKE_FADE_IN) >= 0.9, `${life} s life: alpha ${at(2 * SMOKE_FADE_IN)} at 2 s`);
    assert.equal(a.at(-1), 0, 'gone at the end');
    near(at(0.8 * life), 0.5, 0.02, `${life} s life at 0.8 of its life`);
  }
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, lifetime: 60, dilution: 0, retire: 0 });
  assert.deepEqual(smoke.effect.options.curves.alpha, smokeAlphaCurve(60), 'without dilution the fade is the curve');
  smoke.dispose();
});

// KB-VFX-SMOKEROD1 (fr058): each column drew as a smooth cone, as dark at its top as at its foot, cut flat where its
// puffs fade at the end of their life. A puff keeps the soot it was born with while the plume entrains clear air into
// it (Morton, Taylor and Turner 1956), so its optical depth falls as 1 / size^2.
test('dilution: a puff keeps its soot as it grows, so its optical depth falls as 1 / size^2 and the column thins with height', () => {
  // By hand: 0.75 at birth is optical depth ln 4; twice the size, a quarter of it: 1 - 4^(-1/4) = 0.2929.
  near(dilutedOpacity(0.75, 2), 1 - Math.pow(4, -0.25), 1e-12, 'twice the size');
  assert.equal(dilutedOpacity(0.75, 1), 0.75, 'at birth');
  assert.equal(dilutedOpacity(0.75, 3, 0), 0.75, 'dilution 0 holds it');
  near(dilutedOpacity(0.75, 2, 0.5), 1 - Math.pow(4, -0.5), 1e-12, 'half: the exponent is size^(-2 dilution)');
  assert.equal(dilutedOpacity(1, 10), 1, 'an opaque puff stays opaque');
  assert.equal(dilutedOpacity(0, 2), 0);
  // Summed over a sight line: the column's puffs a metre of height holds are rate / w, each size^2 of the birth area,
  // spread over a width that grows with the size, so the optical depth across it is ~ tau(size) x size / w. In the pure
  // plume (w ~ z^(-1/3), size ~ z) that is z^(-2/3): the tracer concentration z^(-5/3) times the width.
  const tau = (size) => -Math.log(1 - dilutedOpacity(0.1, size)),
    across = (z) => (tau(z) * z) / z ** (-1 / 3);
  near(across(8) / across(1), 8 ** (-2 / 3), 1e-9, 'z^(-2/3) across the column');
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, {
      position: [0, 0, 0],
      prewarm: false,
      heat: 50e6,
      radius: 3,
      opacity: 0.5,
      lifetime: 60,
      retire: 0,
    }),
    alpha = smoke.effect.options.curves.alpha,
    size = smoke.effect.options.overLife.size,
    fade = smokeAlphaCurve(60),
    born = smoke.effect.options.color[3];
  assert.ok(size.at(-1) > 5, 'the column widens');
  for (let k = 0; k < 32; k++)
    near(alpha[k] * born, fade[k] * dilutedOpacity(born, size[k] / size[0]), 1e-9, `age sample ${k}`);
  assert.ok(alpha[20] < 0.5 * fade[20], 'thinner high up');
  // Read every frame, in place: dilution 0 gives back the fade, without a new array.
  smoke.options.dilution = 0;
  h.frame();
  assert.equal(smoke.effect.options.curves.alpha, alpha);
  assert.deepEqual([...alpha], fade);
  smoke.options.dilution = 2;
  assert.throws(() => h.frame(), /dilution/);
  smoke.dispose();
  h.cleanup();
});

// KB-VFX-GLOWLUX1 (fr057): the glow radiated 0.3 of the release and lit the puffs as sunlight of that many watts, but
// a flame's radiation is nearly all infrared, so the column high over the dump fire was lit evenly peach by day. It is
// now the flames' light: a sooty flame's luminance over its Heskestad (1983) outline, a share of the noon sun's lux.
test("the column glows from below with its flames' light, not their infrared watts; glow: 0 turns it off", () => {
  assert.equal(FLAME_LUMINANCE, 1e4);
  // KB-SKY-NIGHTGAIN1: the sky's SUN_ILLUMINANCE (twilight.ts), so a fire's light and the sun's share one scale.
  assert.equal(NOON_ILLUMINANCE, 133775 * Math.exp(-0.21));
  // Heskestad: 0.235 Q^(2/5) - 1.02 D, Q in kW; none where a wide, weak fire stands no flame.
  near(flameHeight(1e6, 1), 0.235 * 1000 ** 0.4 - 1.02, 1e-12, 'a 1 MW fire over 1 m: 3.5 m');
  assert.equal(flameHeight(1e6, 50), 0, 'a 1 MW fire over 50 m');
  assert.equal(flameHeight(0, 1), 0);
  // The irradiance P / (4 pi d^2) of the power, as a share of the noon sun's 1,000 W/m^2, is the flame's illuminance
  // L A / d^2 over the noon sun's lux, A the cone outline D L_f / 2.
  for (const [q, d] of [
    [7.14e6, 4],
    [1.3e9, 60],
    [3e4, 0.6],
  ]) {
    const share = glowPower(q, d) / (4000 * Math.PI * 100),
      lux = (1e4 * 0.5 * d * flameHeight(q, d)) / 100;
    near(share, lux / NOON_ILLUMINANCE, 1e-12, `${q} W over ${d} m at 10 m`);
  }
  // The house fire: its infrared watts lit the smoke 10 m up at 1.7 noon suns; its flames' light is 0.8% of one.
  const was = ((RADIANT_FRACTION / 0.7) * 5e6) / (4000 * Math.PI * 100),
    now = glowPower(5e6 / 0.7, 4) / (4000 * Math.PI * 100);
  assert.ok(was > 1.7 && now > 0.007 && now < 0.009, `${was} -> ${now}`);
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [5, 10, -3], heat: 7e6, radius: 4, prewarm: false, lifetime: 60 });
  h.frame();
  const g = smoke.effect.options.lit.glow;
  assert.deepEqual([...g.position], [5, 10, -3]);
  near(g.power, glowPower(7e6 / 0.7, 8), 1e-12, "the flames' light, heat being the convective 0.7");
  assert.equal(g.radius, 4);
  smoke.setHeat(14e6);
  smoke.options.position = [6, 11, -2];
  h.frame();
  near(smoke.effect.options.lit.glow.power, glowPower(14e6 / 0.7, 8), 1e-12, 'follows the heat');
  assert.ok(smoke.effect.options.lit.glow.power > glowPower(7e6 / 0.7, 8), 'taller flames, more light');
  assert.deepEqual([...smoke.effect.options.lit.glow.position], [6, 11, -2]);
  smoke.options.glow = 2;
  h.frame();
  near(smoke.effect.options.lit.glow.power, 2 * glowPower(14e6 / 0.7, 8), 1e-12, 'glow scales the power');
  smoke.options.glow = 0;
  h.frame();
  assert.equal(smoke.effect.options.lit.glow, undefined, 'glow 0 is off');
  smoke.options.glow = 11;
  assert.throws(() => h.frame(), RangeError);
  smoke.options.glow = 1;
  assert.throws(() => Smoke.attach(h.engine, { position: [0, 0, 0], glow: 'yes' }), RangeError);
  smoke.dispose();
});

test('refill empties the column and fills it again for its new place on the next frame', () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 0, 0], heat: 1e6, lifetime: 10, prewarm: false });
  for (let f = 0; f < 30; f++) h.frame();
  assert.ok(smoke.effect.seconds > 0);
  smoke.refill();
  assert.equal(smoke.effect.seconds, 0, 'back to its start, prewarm pending');
  smoke.dispose();
});

test('a fire front stands its columns on the flames: source as wide as the burning ground, a 300 s life that levels into a pall', async () => {
  const { FireFront } = await import('../dist/fire-front.js'),
    h = optionalGPU(),
    front = FireFront.attach(h.engine, {
      size: [600, 300],
      cell: 8,
      fuel: 'FM10',
      moisture: 0.05,
      wind: [12, 0],
      spotting: 0,
      columns: 2,
      flames: 0,
      buildingFlames: 0,
      ignitions: [{ at: [-250, 0], radius: 40 }],
    });
  await front.ready;
  front.advanceTime(60);
  const col = front.smokeColumns[0],
    seg = front.segments()[0];
  assert.ok(seg.flameLength > 5, `flame ${seg.flameLength}`);
  assert.deepEqual([...col.effect.options.lifetime], [300, 300]);
  assert.equal(col.options.stability, 1.5e-4);
  near(col.options.position[1], seg.y + seg.flameLength, 1e-9, 'the column leaves the flame tops');
  near(
    col.options.radius,
    Math.min(60, Math.sqrt((seg.cells * 64) / Math.PI)),
    1e-9,
    'source radius of the burning ground',
  );
  assert.ok(col.options.radius > 2, `radius ${col.options.radius}`);
  // In the pall's stable air the column levels off at Briggs' final rise, a few hundred metres up.
  const top = col.column(300);
  assert.ok(top.level && top.rise > 150 && top.rise < 2000, `levels at ${top.rise} m`);
  front.dispose();
  const own = FireFront.attach(h.engine, {
    size: [200, 200],
    columns: 1,
    flames: 0,
    buildingFlames: 0,
    smoke: { radius: 5, lifetime: 40 },
    ignitions: [{ at: [0, 0], radius: 20 }],
  });
  await own.ready;
  own.advanceTime(5);
  assert.equal(own.smokeColumns[0].options.radius, 5, 'a radius the scene gave stays');
  assert.deepEqual([...own.smokeColumns[0].effect.options.lifetime], [40, 40]);
  own.dispose();
});

test('KB-VFX-GLOWUNITS1: a column and a front carry the noon sun their glow is referred to', async () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 0, 0], heat: 7e6, prewarm: false, lifetime: 60 });
  h.frame();
  assert.equal(smoke.effect.options.lit.noon, undefined, 'unset: the lit default');
  smoke.options.noon = 5;
  h.frame();
  assert.equal(smoke.effect.options.lit.noon, 5);
  smoke.options.noon = 0;
  assert.throws(() => h.frame(), /Smoke noon/);
  delete smoke.options.noon;
  h.frame();
  assert.equal(smoke.effect.options.lit.noon, undefined, 'cleared');
  smoke.dispose();
  const { FireFront } = await import('../dist/fire-front.js'),
    front = FireFront.attach(h.engine, {
      size: [200, 200],
      columns: 2,
      flames: 0,
      buildingFlames: 0,
      smoke: { noon: 2 },
      ignitions: [{ at: [0, 0], radius: 20 }],
    });
  front.noon = 5;
  await front.ready;
  assert.deepEqual(
    front.smokeColumns.map((c) => c.options.noon),
    [5, 5],
    'a front writes its noon on columns it makes later',
  );
  front.noon = 108000;
  assert.deepEqual(
    front.smokeColumns.map((c) => c.options.noon),
    [108000, 108000],
    'and on those it has',
  );
  front.noon = undefined;
  assert.deepEqual(
    front.smokeColumns.map((c) => c.options.noon),
    [2, 2],
    "unset: the front's own smoke option",
  );
  assert.throws(() => (front.noon = 0), /fire noon/);
  front.dispose();
});

test("KB-VFX-FRONTSMOKE-LOOK1: a smoke look reaches a fire front's columns, made before or after, and keeps their per-column heat and radius", async () => {
  const [{ FireFront }, { applySmokeSettings, SMOKE_LOOKS }] = await Promise.all([
      import('../dist/fire-front.js'),
      import('../dist/settings.js'),
    ]),
    h = optionalGPU(),
    opts = {
      size: [600, 300],
      cell: 8,
      fuel: 'FM10',
      moisture: 0.05,
      wind: [12, 0],
      spotting: 0,
      columns: 2,
      flames: 0,
      buildingFlames: 0,
      ignitions: [{ at: [-250, 0], radius: 40 }],
    },
    front = FireFront.attach(h.engine, opts);
  // Given before the columns exist: the front writes it onto them as it makes them.
  applySmokeSettings(front, SMOKE_LOOKS.animatedFeature);
  await front.ready;
  front.advanceTime(60);
  const col = front.smokeColumns[0],
    seg = front.segments()[0],
    radius = Math.min(60, Math.sqrt((seg.cells * 64) / Math.PI));
  assert.deepEqual(col.options.color, [...SMOKE_LOOKS.animatedFeature.color]);
  assert.equal(col.options.opacity, SMOKE_LOOKS.animatedFeature.opacity);
  assert.equal(col.options.rate, SMOKE_LOOKS.animatedFeature.rate);
  assert.equal(col.options.lifetime, 300, 'a row the look leaves out keeps what the front built');
  assert.equal(col.options.stability, 1.5e-4);
  near(col.options.radius, radius, 1e-9, 'the radius still follows the segment');
  near(col.options.heat, seg.heat, 1e-9, 'the heat still follows the segment');
  // Given after: written now, without resetting the per-column sizes or heat, and never onto the front's own options.
  applySmokeSettings(front, SMOKE_LOOKS.houseFire);
  assert.deepEqual(col.options.color, [...SMOKE_LOOKS.houseFire.color]);
  assert.equal(col.options.opacity, SMOKE_LOOKS.houseFire.opacity);
  near(col.options.radius, radius, 1e-9, 'a look radius does not reset the column');
  near(col.options.heat, seg.heat, 1e-9, 'a look heat does not reset the column');
  assert.ok(
    !('color' in front.options) && !('heat' in front.options) && !('opacity' in front.options),
    'the front options stay clean',
  );
  // natural gives back what the front built the column with.
  applySmokeSettings(front, SMOKE_LOOKS.natural);
  assert.deepEqual(col.options.color, [0.24, 0.22, 0.2]);
  assert.equal(col.options.opacity, 0.6);
  assert.equal(col.options.rate, 16);
  front.dispose();
  // A radius the scene gave stays under a look.
  const own = FireFront.attach(h.engine, { ...opts, columns: 1, smoke: { radius: 5 } });
  await own.ready;
  own.advanceTime(5);
  applySmokeSettings(own, SMOKE_LOOKS.wildfire);
  own.advanceTime(1);
  assert.equal(own.smokeColumns[0].options.radius, 5);
  assert.deepEqual(own.smokeColumns[0].options.color, [...SMOKE_LOOKS.wildfire.color]);
  own.dispose();
});

// KB-VFX-SMOKEROOF1: under a roof the column climbed on through it, its old puffs tens of metres wide hanging over the
// fire and hiding the flame in a Fauld tunnel.
test('a ceiling stops the column at the roof and spreads it there (Alpert 1972)', () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, {
      position: [4, 1, -2],
      ceiling: 3.2,
      heat: 2e5,
      radius: 0.4,
      prewarm: false,
      lifetime: 60,
    });
  h.frame();
  // The top meets the roof: rise + radius = headroom with the radius growing 1.2 alpha a metre.
  const spread = 1.2 * PLUME_ENTRAINMENT,
    rise = (2.2 - 0.4) / (1 + spread),
    layer = 0.4 + spread * rise,
    far = smoke.column(60);
  near(far.rise, rise, 1e-12, 'rise');
  near(far.radius, layer, 1e-12, 'radius');
  near(far.rise + far.radius, 2.2, 1e-12, 'the top at the roof');
  assert.deepEqual([far.speed, far.level], [0, true]);
  const o = smoke.effect.options,
    { size, speed } = o.overLife;
  near(Math.max(...size) * 0.4, layer, 1e-12, 'no puff grows past the layer');
  assert.ok(
    speed.every((v) => v === 1),
    'the speed curve holds still from the roof on, so it pulls no puff down',
  );
  // KB-VFX-SMOKEGPU1: the rise follows the column's only up to the roof; held on, follow pulled every settled puff
  // toward the speed it met the roof with, against the roof and out of the layer. In the layer a puff churns at the
  // ceiling jet's turbulence (its speed over the source's), not the plume's.
  const { follow, turbulence } = o.overLife;
  assert.deepEqual([follow[0], ...new Set(follow.slice(1))], [4, 0], 'follow stops at the roof');
  near(
    turbulence[1],
    ceilingJetSpeed(2e5 / 0.7, 2.2) / smoke.effect.options.velocity[1],
    1e-6,
    'the jet churns the layer',
  );
  const [box] = o.obstacles;
  near(box.center[1] - box.halfSize[1], 3.2, 1e-9, 'the roof box starts at the ceiling');
  assert.equal(o.bounce, 0);
  // The layer's node forces, on a puff by the roof 3 m out along +x.
  const at = (age, y, vy = 0) =>
      evaluateNodes(o.nodes.graph, {
        position: [7, y, -2],
        velocity: [0, vy, 0],
        size: 1,
        color: [1, 1, 1],
        life: 30,
        age,
      }),
    centre = 3.2 - layer,
    push = 4 * ceilingJetSpeed(2e5 / 0.7, 2.2);
  assert.deepEqual(at(0, 1.5, 3), [0, 0, 0], 'a rising puff is left alone');
  const held = at(30, centre);
  near(held[0], push, 1e-9, 'pushed outward at the jet speed times the drag');
  near(held[1] + 1, 1, 1e-9, 'at the layer height nothing lifts or drops it');
  assert.ok(at(30, centre - 0.5)[1] > 0, 'a puff under the layer rises back');
  assert.ok(at(30, centre, -1)[1] > 0, 'and its fall is damped');
  // The roof is read each frame.
  smoke.options.ceiling = 4;
  h.frame();
  near(o.obstacles[0].center[1] - o.obstacles[0].halfSize[1], 4, 1e-9, 'moved roof');
  near(smoke.column(60).rise + smoke.column(60).radius, 3, 1e-12, 'new headroom');
  smoke.options.ceiling = NaN;
  assert.throws(() => h.frame(), RangeError);
  smoke.dispose();
  const open = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, lifetime: 60 });
  assert.equal(open.effect.options.obstacles, undefined, 'open sky: no roof');
  open.options.ceiling = 3;
  assert.throws(() => h.frame(), TypeError, 'a roof is chosen at attach');
  open.dispose();
});

// KB-VFX-ROOFDOTS1: the layer under a roof ran out as a disc, its puffs thinning as 1 / distance until they showed one
// by one; between two walls it runs along the gallery instead.
test('a gallery turns the layer along its two walls and keeps it between them (Delichatsios 1981)', () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, {
      position: [4, 1, -2],
      ceiling: 3.2,
      gallery: { axis: 'x', walls: [-3, 0.2] },
      heat: 2e5,
      radius: 0.4,
      prewarm: false,
    });
  h.frame();
  const o = smoke.effect.options,
    [, low, high] = o.obstacles,
    layer = smoke.column(60).radius;
  near(low.center[2] + low.halfSize[2], -3, 1e-9, 'the first wall ends at z -3');
  near(high.center[2] - high.halfSize[2], 0.2, 1e-9, 'the second wall starts at z 0.2');
  // Born within half the source radius each way and spread with the column (overLife expand), so at the roof the
  // births span half the layer along the gallery and the layer leaves both ways.
  assert.equal(o.overLife.expand, true);
  near(o.emissionExtent[0], 0.2, 1e-12, 'along the gallery');
  near(o.emissionExtent[2], 0.2, 1e-12, 'and across it');
  near(o.emissionExtent[0] * Math.max(...o.overLife.size), layer / 2, 1e-12, 'half the layer at the roof');
  const at = (x, z, random = 0.5) =>
      evaluateNodes(o.nodes.graph, {
        position: [x, 3.2 - layer, z],
        velocity: [0, 0, 0],
        size: 1,
        color: [1, 1, 1],
        life: 30,
        age: 30,
        random,
      }),
    // The jet leaves along the gallery at the speed it has where it meets the walls, half the 3.2 m width out.
    push = 4 * ceilingJetSpeed(2e5 / 0.7, 2.2, 1.6),
    off = at(7, -1);
  near(Math.hypot(off[0], off[2]), push, 1e-9, 'the jet speed times the drag');
  // A puff whose own number is 1/2 leaves by its offset alone.
  near(off[2] / off[0], (0.35 * 1) / 3, 1e-9, 'mostly along the gallery');
  assert.ok(at(1, -2)[0] < 0, 'and the other way on the other side');
  // KB-VFX-SMOKEGPU1: the side is the puff's own, reaching the gallery's width (3.2 m) each way past its offset, so a
  // meander that leans the column a metre one way does not send every puff of those seconds that way.
  assert.ok(
    o.nodes.graph.some((n) => n.op === 'attribute' && n.value === 'random'),
    'reads its own number',
  );
  assert.ok(at(5, -1, 0.2)[0] < 0 && at(3, -1, 0.8)[0] > 0, 'a puff a metre off the axis leaves by its own side');
  near(at(4 + 3.2 * 0.6, -1, 0.2)[0], 0, 1e-9, 'its own side reaches the gallery width: (0.2 - 1/2) x 2 x 3.2 m');
  // The walls are read each frame; a narrow gallery caps the puffs.
  smoke.options.gallery = { axis: 'z', walls: [3.6, 4.5] };
  h.frame();
  near(o.obstacles[1].center[0] + o.obstacles[1].halfSize[0], 3.6, 1e-9, 'turned to run along z');
  // A puff's centre is at most 0.2 x size out and its half width 0.2 x size: its edge reaches the wall, no further.
  near((o.emissionExtent[2] + o.size / 2) * Math.max(...o.overLife.size), 0.45, 1e-12, 'no puff past the walls');
  near(smoke.column(60).radius, 0.45, 1e-12, 'nor the column');
  assert.ok(Math.abs(at(4.1, 3)[2]) > 10 * Math.abs(at(4.1, 3)[0]), 'pushed along z');
  for (const walls of [[1, 1], [2, 1], [0, NaN], [0]]) {
    smoke.options.gallery = { axis: 'x', walls };
    assert.throws(() => h.frame(), RangeError, String(walls));
  }
  smoke.options.gallery = { axis: 'y', walls: [0, 1] };
  assert.throws(() => h.frame(), TypeError, 'a horizontal axis');
  smoke.dispose();
  assert.throws(
    () => Smoke.attach(h.engine, { position: [0, 0, 0], gallery: { axis: 'x', walls: [-1, 1] } }),
    TypeError,
    'walls need a roof',
  );
  const roofOnly = Smoke.attach(h.engine, { position: [0, 0, 0], ceiling: 3, prewarm: false, lifetime: 60 });
  assert.equal(roofOnly.effect.options.obstacles.length, 1, 'no gallery, no walls');
  roofOnly.options.gallery = { axis: 'x', walls: [-1, 1] };
  assert.throws(() => h.frame(), TypeError, 'walls are chosen at attach');
  roofOnly.dispose();
});

test('ceiling jet speed: 0.96 (Q/H)^(1/3) by the axis, 0.195 Q^(1/3) H^(1/2) / r^(5/6) out (Alpert 1972)', () => {
  near(ceilingJetSpeed(1e6, 3, 0), 0.96 * Math.cbrt(1000 / 3), 1e-12, 'axis');
  near(ceilingJetSpeed(1e6, 3), (0.195 * 10 * Math.sqrt(3)) / 3 ** (5 / 6), 1e-12, 'a height out');
  near(ceilingJetSpeed(1e6, 3, 6), (0.195 * 10 * Math.sqrt(3)) / 6 ** (5 / 6), 1e-12, 'six metres out');
  for (const bad of [
    [-1, 3],
    [1e6, 0],
    [1e6, 3, -1],
  ])
    assert.throws(() => ceilingJetSpeed(...bad), RangeError);
});

// KB-VFX-COLUMNAMBIENT1: the firelit pall's light reaches the puffs as `air` (VFXLit.air), on a column and through a front.
test('KB-VFX-COLUMNAMBIENT1: a column and a front carry the light of the air round them', async () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 0, 0], heat: 7e6, prewarm: false, lifetime: 60 });
  h.frame();
  assert.equal(smoke.effect.options.lit.air, undefined, 'unset: none');
  smoke.options.air = [0.004, 0.0016, 0.0004];
  h.frame();
  assert.deepEqual(smoke.effect.options.lit.air, [0.004, 0.0016, 0.0004]);
  smoke.options.air = [0, -1, 0];
  assert.throws(() => h.frame(), /Smoke air/);
  delete smoke.options.air;
  h.frame();
  assert.equal(smoke.effect.options.lit.air, undefined, 'cleared');
  smoke.dispose();
  const { FireFront } = await import('../dist/fire-front.js'),
    front = FireFront.attach(h.engine, {
      size: [200, 200],
      columns: 2,
      flames: 0,
      buildingFlames: 0,
      smoke: { air: [0.001, 0.0004, 0.0001] },
      ignitions: [{ at: [0, 0], radius: 20 }],
    });
  front.air = [0.004, 0.0016, 0.0004];
  await front.ready;
  assert.deepEqual(
    front.smokeColumns.map((c) => c.options.air),
    [
      [0.004, 0.0016, 0.0004],
      [0.004, 0.0016, 0.0004],
    ],
    'a front writes its air on columns it makes later',
  );
  front.air = undefined;
  assert.deepEqual(
    front.smokeColumns.map((c) => c.options.air),
    [
      [0.001, 0.0004, 0.0001],
      [0.001, 0.0004, 0.0001],
    ],
    "unset: the front's own smoke option",
  );
  assert.throws(() => (front.air = [0, 0, -1]), /fire air/);
  assert.throws(() => (front.air = [0, 0]), /FireFront air/);
  front.dispose();
});

// KB-VFX-SMOKEFLAT1: the air's light and the ambient lit every side of a puff alike, so a dense column drew flat. The
// pall's reflectance and the ground's albedo reach the puffs' light, on a column and through a front.
test('KB-VFX-SMOKEFLAT1: a column and a front carry the pall reflectance and the ground albedo', async () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 0, 0], heat: 7e6, prewarm: false, lifetime: 60 });
  h.frame();
  assert.equal(smoke.effect.options.lit.airReflectance, undefined, 'unset: the lit default');
  assert.equal(smoke.effect.options.lit.ground, undefined, 'unset: the lit default');
  smoke.options.airReflectance = [0.3, 0.2, 0.1];
  smoke.options.ground = 0.35;
  h.frame();
  assert.deepEqual(smoke.effect.options.lit.airReflectance, [0.3, 0.2, 0.1]);
  assert.equal(smoke.effect.options.lit.ground, 0.35);
  smoke.options.airReflectance = [0, 1.5, 0];
  assert.throws(() => h.frame(), /Smoke airReflectance/);
  delete smoke.options.airReflectance;
  smoke.options.ground = -0.1;
  assert.throws(() => h.frame(), /Smoke ground/);
  delete smoke.options.ground;
  h.frame();
  assert.equal(smoke.effect.options.lit.airReflectance, undefined, 'cleared');
  assert.equal(smoke.effect.options.lit.ground, undefined, 'cleared');
  smoke.dispose();
  const { FireFront } = await import('../dist/fire-front.js'),
    front = FireFront.attach(h.engine, {
      size: [200, 200],
      columns: 2,
      flames: 0,
      buildingFlames: 0,
      smoke: { airReflectance: [0.1, 0.1, 0.1] },
      ignitions: [{ at: [0, 0], radius: 20 }],
    });
  front.airReflectance = [0.34, 0.31, 0.27];
  await front.ready;
  assert.deepEqual(
    front.smokeColumns.map((c) => c.options.airReflectance),
    [
      [0.34, 0.31, 0.27],
      [0.34, 0.31, 0.27],
    ],
    'a front writes its reflectance on columns it makes later',
  );
  front.airReflectance = undefined;
  assert.deepEqual(
    front.smokeColumns.map((c) => c.options.airReflectance),
    [
      [0.1, 0.1, 0.1],
      [0.1, 0.1, 0.1],
    ],
    "unset: the front's own smoke option",
  );
  assert.throws(() => (front.airReflectance = [0, 0, 2]), /airReflectance/);
  assert.throws(() => (front.airReflectance = [0, 0]), /FireFront airReflectance/);
  front.dispose();
});

test('prewarm as seconds burned fills only what the column has grown since: a still partway up its rise', () => {
  const h = optionalGPU(),
    full = Smoke.attach(h.engine, { position: [0, 0, 0], lifetime: 60 }),
    young = Smoke.attach(h.engine, { position: [0, 0, 0], lifetime: 60, prewarm: 12 }),
    old = Smoke.attach(h.engine, { position: [0, 0, 0], lifetime: 60, prewarm: 600 }),
    none = Smoke.attach(h.engine, { position: [0, 0, 0], lifetime: 60, prewarm: 0 });
  assert.equal(full.effect.options.schedule.prewarm, 60, 'true: its whole life');
  assert.equal(young.effect.options.schedule.prewarm, 12, 'twelve seconds burned');
  assert.equal(old.effect.options.schedule.prewarm, 60, 'never past its life');
  assert.equal(none.effect.options.schedule, undefined, 'none burned: an empty column');
  for (const s of [full, young, old, none]) s.dispose();
  for (const bad of [-1, Number.NaN, 'yes'])
    assert.throws(
      () => Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: bad }),
      /prewarm must be true, false or the seconds/,
    );
});

test('KB-VFX-SMOKEROD1: a puff is a large eddy, half the column wide, and the puffs spread across the column as it widens', () => {
  // The old puffs were the column's full width at every age, born within 0.7 of the source radius and never spread,
  // so about 1,200 of them drew one smooth rod with no structure across it (the Fauld dump's flat brown wall in fr057,
  // the yard smoke's solid rod in fr058). Bhat and Narasimha 1996: a heated plume's large eddies are about half its
  // width; Turner 1973: they grow with it.
  for (const radius of [0.3, 2, 9]) {
    const h = optionalGPU(),
      smoke = Smoke.attach(h.engine, { position: [0, 0, 0], radius, heat: 4e6, prewarm: false, lifetime: 60 });
    h.frame();
    const o = smoke.effect.options,
      { size, expand } = o.overLife;
    assert.equal(expand, true, 'births spread with the column');
    near(o.size, radius, 1e-12, 'a puff half the source width');
    near(o.emissionExtent[0], radius / 2, 1e-12, 'born within half the source radius');
    near(o.emissionExtent[2], radius / 2, 1e-12, 'both ways');
    assert.equal(o.emissionExtent[1], 0);
    for (let k = 0; k < size.length; k++) {
      const column = size[k] * radius;
      // Spread and grown by the same curve: centres out to half the column radius, edges at the radius.
      near((o.emissionExtent[0] + o.size / 2) * size[k], column, 1e-12, `edge at the column radius, sample ${k}`);
      near(o.size * size[k], column, 1e-12, `a puff half the column width, sample ${k}`);
    }
    // The simulation carries each birth's offset out with the size curve.
    const code = h.pipelines.filter((p) => p.compute).map((p) => p.compute.module.code);
    assert.ok(code.some((c) => c.includes('+birthOffset.xyz*(lifeValue(2u,age)-lifeValue(2u,previousAge))')));
    smoke.dispose();
    h.cleanup();
  }
  // eddy is an option: 1 is a full-width puff with the column's own opacity, born on the axis.
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, {
      position: [0, 0, 0],
      eddy: 1,
      opacity: 0.3,
      prewarm: false,
      lifetime: 60,
      retire: 0,
    });
  h.frame();
  assert.equal(smoke.effect.options.size, 4);
  assert.equal(smoke.effect.options.emissionExtent[0], 0);
  near(smoke.effect.options.color[3], 0.3, 1e-12, 'the opacity as set');
  smoke.options.eddy = 0.25;
  h.frame();
  near(smoke.effect.options.size, 1, 1e-12, 'read every frame');
  near(smoke.effect.options.color[3], 1 - 0.7 ** 16, 1e-12, 'optical depth 1 / eddy^2 times');
  for (const eddy of [0, 0.01, 1.5, NaN]) {
    smoke.options.eddy = eddy;
    assert.throws(() => h.frame(), RangeError, `eddy ${eddy}`);
  }
  smoke.dispose();
  h.cleanup();
});

test("KB-VFX-SMOKEROD1: the churn wobbles a puff about the column's rise; it no longer walks it a kilometre up or down", () => {
  // The simulation's curl noise (shader.ts, three octaves from frequency 1 / (8 r)) at the Fauld crater fires' 2.5
  // m/s^2 on a 15 m source, its 0.25 s drag across, and the rise speed's curve along: before, nothing held the rise, and
  // puffs ended up to 1,000 m above or below it after a minute (a white rod four times the plume's height).
  const curl = (p, t, f0, amp) => {
    const c = [0, 0, 0];
    for (let o = 0, f = f0, a = 1; o < 3; o++, f *= 2.03, a *= 0.5) {
      const q = p.map((v) => v * f + t * 0.3);
      c[0] += (-Math.sin(q[1]) - Math.cos(q[2])) * a;
      c[1] += (-Math.sin(q[2]) - Math.cos(q[0])) * a;
      c[2] += (-Math.sin(q[0]) - Math.cos(q[1])) * a;
    }
    return c.map((v) => v * amp);
  };
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, {
      position: [0, 0, 0],
      radius: 15,
      heat: 3.3e8,
      turbulence: 2.5,
      prewarm: false,
      lifetime: 60,
    });
  h.frame();
  const o = smoke.effect.options,
    { speed, follow: rate } = o.overLife,
    w0 = o.velocity[1],
    curve = (c, a) => {
      const x = Math.min(1, Math.max(0, a)) * (c.length - 1),
        k = Math.min(Math.floor(x), c.length - 2);
      return c[k] + (c[k + 1] - c[k]) * (x - k);
    },
    at = (a) => curve(speed, a);
  // `follow` is a curve of rates over life since KB-VFX-SMOKEGPU1 (0 from a roof on); in open air it is 4 throughout.
  assert.ok(Array.isArray(rate) && rate.length > 1, 'follow is a curve over life');
  for (const r of rate) assert.equal(r, 4, "the rise relaxes with the parcel's 0.25 s at every age");
  const walk = (follow) => {
    let worst = 0;
    for (let s = 0; s < 64; s++) {
      const p = [((s * 7) % 13) - 6, 0, ((s * 5) % 11) - 5],
        v = [0, w0, 0],
        dt = 0.1;
      let law = 0;
      for (let i = 1; i <= 600; i++) {
        const c = curl(p, s + i * dt, 1 / 120, 2.5),
          now = at((i * dt) / 60);
        for (let k = 0; k < 3; k++) v[k] += c[k] * dt;
        v[1] += w0 * (now - at(((i - 1) * dt) / 60));
        v[0] *= Math.exp(-4 * dt);
        v[2] *= Math.exp(-4 * dt);
        if (follow) followStep(v, [0, w0, 0], now, curve(follow, (i * dt) / 60), dt);
        for (let k = 0; k < 3; k++) p[k] += v[k] * dt;
        law += w0 * now * dt;
      }
      worst = Math.max(worst, Math.abs(p[1] - law));
    }
    return worst;
  };
  const before = walk(0),
    after = walk(rate);
  assert.ok(before > 300, `without follow the churn walks puffs ${before.toFixed(0)} m off the rise`);
  assert.ok(after < 40, `with it at most ${after.toFixed(0)} m off a ${smoke.column(60).rise.toFixed(0)} m rise`);
  smoke.dispose();
  h.cleanup();
});

test("KB-VFX-SMOKEMEANDER1: the churn is the plume's measured turbulence in eddies a puff wide, so the column meanders at every height", () => {
  // A CPU twin of the churn (shader.ts curlNoise with over-life's turbulence and frequency curves): across the rise the
  // noise is sampled at the puff's offset times the frequency now, along it at the phase crossed, in time at the slice
  // it was born into plus that phase; the 0.25 s drag across, follow along.
  const curl = (p, born, f0, amp, phase) => {
    const c = [0, 0, 0];
    for (let o = 0, f = f0, a = 1, g = 1; o < 3; o++, f *= 2.03, a *= 0.5, g *= 2.03) {
      const q = p.map((v, j) => (j === 1 ? phase * g : v * f) + (born * 0.3 + phase) * g ** (2 / 3) * 2 ** (j / 3));
      c[0] += (-Math.sin(q[1]) - Math.cos(q[2])) * a;
      c[1] += (-Math.sin(q[2]) - Math.cos(q[0])) * a;
      c[2] += (-Math.sin(q[0]) - Math.cos(q[1])) * a;
    }
    return c.map((v) => v * amp);
  };
  const at = (c, a) => {
    const x = Math.min(1, Math.max(0, a)) * (c.length - 1),
      k = Math.min(Math.floor(x), c.length - 2);
    return c[k] + (c[k + 1] - c[k]) * (x - k);
  };
  const h = optionalGPU();
  for (const [heat, radius] of [
    [3.3e8, 15], // a Fauld crater fire
    [2e4, 0.3], // a hearth
  ]) {
    const smoke = Smoke.attach(h.engine, { position: [0, 0, 0], radius, heat, prewarm: false, lifetime: 60 });
    h.frame();
    const o = smoke.effect.options,
      L = o.overLife,
      w0 = o.velocity[1],
      life = 60;
    // The curves: the churn falls with the rise speed, the eddies grow with the puff.
    assert.deepEqual(L.turbulence, L.speed);
    L.size.forEach((s, k) => near(L.frequency[k], 1 / s, 1e-9, `eddies ${k}`));
    near(o.turbulence, (4 * PLUME_TURBULENCE * w0) / (Math.sqrt(21) / 4), 1e-9, 'churn at the source');
    near(o.frequency, PLUME_TURBULENCE / (2 * radius * 0.5), 1e-9, 'eddy frequency at the source');
    near(PLUME_TURBULENCE, 0.2412, 1e-3, 'Shabbir and George 1994');
    const phase = (age) => {
      let s = 0;
      for (let k = 0; k < 31; k++) {
        const a = k / 31;
        if (a >= age) break;
        const b = Math.min(age, (k + 1) / 31);
        s += ((at(L.speed, a) * at(L.frequency, a) + at(L.speed, b) * at(L.frequency, b)) * (b - a)) / 2;
      }
      return o.frequency * w0 * life * s;
    };
    const ages = [0.3, 0.6, 0.9],
      sums = ages.map(() => [0, 0]),
      n = 160,
      dt = 0.1;
    for (let s = 0; s < n; s++) {
      const r = radius * 0.5 * Math.sqrt((s * 0.618) % 1),
        th = s * 2.4,
        birth = [r * Math.cos(th), 0, r * Math.sin(th)],
        p = [0, 0, 0],
        v = [0, w0, 0];
      for (let i = 1; i <= life / dt; i++) {
        const a = (i * dt) / life,
          grown = at(L.size, a),
          c = curl(
            [p[0] + birth[0] * grown, p[1], p[2] + birth[2] * grown],
            s * 7.3,
            o.frequency * at(L.frequency, a),
            o.turbulence * at(L.turbulence, a),
            phase(a),
          );
        for (let k = 0; k < 3; k++) v[k] += c[k] * dt;
        v[1] += w0 * (at(L.speed, a) - at(L.speed, a - dt / life));
        v[0] *= Math.exp(-4 * dt);
        v[2] *= Math.exp(-4 * dt);
        followStep(v, [0, w0, 0], at(L.speed, a), 4, dt);
        for (let k = 0; k < 3; k++) p[k] += v[k] * dt;
        ages.forEach((age, j) => {
          if (i !== Math.round((age * life) / dt)) return;
          const w = w0 * at(L.speed, age),
            R = radius * at(L.size, age);
          sums[j][0] += (v[0] / w) ** 2;
          sums[j][1] += ((p[0] + birth[0] * at(L.size, age)) / R) ** 2;
        });
      }
    }
    sums.forEach(([u, x], j) => {
      const intensity = Math.sqrt(u / n),
        spread = Math.sqrt(x / n);
      // The measured 0.24 of the rise speed (0.22 here: the drag lags a changing push), at every height.
      assert.ok(
        intensity > 0.17 && intensity < 0.3,
        `${heat} W at ${ages[j]} of the life: u' ${intensity.toFixed(3)} w`,
      );
      // Puffs stray about their own width, so the column's rms spread is a top-hat's half radius: the plume law's width.
      assert.ok(
        spread > 0.35 && spread < 0.65,
        `${heat} W at ${ages[j]}: rms spread ${spread.toFixed(2)} of the radius`,
      );
    });
    smoke.dispose();
  }
  h.cleanup();
});

// KB-VFX-SMOKELIFE1 (fr058): every column ended flat where a fixed 60 s life ran out, and dilution alone never ends a calm
// column. The air's own turbulence breaks a plume up where its dissipation rate exceeds the plume's (Briggs 1975; Anfossi
// et al. 2003 eq. 39), and from there its eddies spread it (Richardson 1926); a puff lives until the column's contrast
// across it falls to 2% (Koschmieder 1924).
test("KB-VFX-SMOKELIFE1: a column breaks up where the air's turbulence outlasts its own, at Briggs' neutral rise", () => {
  const F = buoyancyFlux(5e6);
  // u* = 0.4 U / ln(10 / 0.05) and sigma_w = 1.25 u* (Panofsky and Dutton 1984), by hand for 3 m/s: 0.2830.
  near(windTurbulence(3), (1.25 * 0.4 * 3) / Math.log(200), 1e-12, 'sigma_w of a 3 m/s wind over grass');
  assert.equal(windTurbulence(0), 0, 'calm air: smoke rises vertically (Beaufort 0)');
  assert.equal(breakupAge(F, 0, 2, 0), Infinity, 'no ambient turbulence, no breakup');
  // Briggs' neutral breakup rise with a source at the ground, h = 1.2^(5/3) F / (U u*^2) (Anfossi eq. 39, z_s = 0):
  // 387.6 m at 3 m/s, 83.7 m at 5 m/s, 20.4 m at 8 m/s.
  for (const U of [3, 5, 8]) {
    const sigma = windTurbulence(U),
      u = sigma / 1.25,
      t = breakupAge(F, U, 0.01, sigma),
      p = plumeRise(t, F, U, 0.01, 0, undefined, sigma);
    near(p.rise, (1.2 ** (5 / 3) * F) / (U * u * u), 0.01, `the breakup rise at ${U} m/s`);
    // There the plume's c w^3 / b equals the air's u*^3 / (k z).
    near((BREAKUP_DISSIPATION * p.speed ** 3) / p.radius, u ** 3 / (0.4 * (p.rise + 0.01)), 1e-6, `at ${U} m/s`);
    // Past it: no rise, no speed, and a radius whose 2/3 power grows by (g eps)^(1/3) a second (Richardson).
    const q = plumeRise(t + 100, F, U, 0.01, 0, undefined, sigma);
    assert.ok(q.broken && q.level && q.speed === 0, 'broken up and level');
    near(q.rise, p.rise, 1e-9, 'it rises no further');
    const eps = u ** 3 / (0.4 * (p.rise + 0.01));
    near(q.radius ** (2 / 3) - p.radius ** (2 / 3), Math.cbrt(RICHARDSON * eps) * 100, 1e-6, 'Richardson spread');
    assert.ok(!plumeRise(t * 0.99, F, U, 0.01, 0, undefined, sigma).broken, 'whole before it');
  }
  // A Smoke takes the wind's turbulence by default: its column stops rising at breakup, its puffs churned by the air.
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, wind: [5, 0], lifetime: 600 }),
    tb = breakupAge(F, 5, 2, windTurbulence(5));
  assert.ok(tb > 60 && tb < 400, `breakup at ${tb} s`);
  assert.equal(smoke.column(tb + 10).broken, true);
  assert.equal(smoke.column(tb - 10).broken, false);
  const { speed, turbulence } = smoke.effect.options.overLife,
    w0 = smoke.effect.options.velocity[1];
  assert.equal(speed.at(-1), 0, 'no rise past breakup');
  near(
    turbulence.at(-1) * PLUME_TURBULENCE * w0,
    windTurbulence(5),
    1e-9,
    "past breakup the churn is the air's sigma_w",
  );
  smoke.options.ambient = 0;
  h.frame();
  assert.equal(smoke.column(tb + 10).broken, false, 'ambient 0 turns breakup off, read every frame');
  assert.ok(speed.at(-1) > 0);
  smoke.options.ambient = -1;
  assert.throws(() => h.frame(), /ambient/);
  smoke.dispose();
  h.cleanup();
});

test('KB-VFX-SMOKELIFE1: a puff lives until the column fades to 2% contrast across it, at most an hour', () => {
  // The column's optical depth at age t is the source's times (|v0| / |v|) (b / b0)^(1 - 2 dilution).
  const F = buoyancyFlux(5e6),
    contrast = (t, U) => {
      const sigma = windTurbulence(U),
        p0 = plumeRise(0, F, U, 2, 0, undefined, sigma),
        p = plumeRise(t, F, U, 2, 0, undefined, sigma);
      return (
        1 - Math.exp(Math.log(0.5) * ((Math.hypot(p0.speed, U) / Math.hypot(p.speed, U)) * (p0.radius / p.radius)))
      );
    };
  for (const U of [0, 1.5, 3]) {
    const life = smokeLifetime(F, U, 2, 0.5);
    assert.ok(contrast(life, U) <= VISIBLE_CONTRAST + 1e-12, `${U} m/s: gone at ${life} s`);
    assert.ok(contrast(life - 1, U) > VISIBLE_CONTRAST, `${U} m/s: still seen a second before`);
  }
  // Calm air: the 5 MW column's optical depth falls only as its speed times its width grows: 2,990 s.
  near(smokeLifetime(F, 0, 2, 0.5), 2990, 0.002, 'a calm house fire');
  assert.ok(smokeLifetime(F, 3, 2, 0.5) < smokeLifetime(F, 0, 2, 0.5), 'a wind spreads it sooner');
  assert.equal(smokeLifetime(buoyancyFlux(330e6), 0, 15, 0.5), 3600, 'a column that never fades lives the hour');
  assert.equal(smokeLifetime(F, 0, 2, 0.5, { dilution: 0 }), 3600, 'without dilution a calm column never fades');
  assert.ok(smokeLifetime(F, 0, 2, 0.2) < smokeLifetime(F, 0, 2, 0.8), 'a fainter column fades sooner');
  // Smoke's default: that age at attach, the slots rate x life; 60 under a roof; a lifetime given wins.
  const h = optionalGPU(),
    open = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, wind: [3, 0] }),
    roofed = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, ceiling: 4 }),
    set = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, lifetime: 30 });
  assert.deepEqual([...open.effect.options.lifetime], [smokeLifetime(F, 3, 2, 0.5), smokeLifetime(F, 3, 2, 0.5)]);
  assert.equal(open.capacity, Math.max(64, Math.ceil(20 * smokeLifetime(F, 3, 2, 0.5) * 1.05) + 16));
  assert.equal(roofed.effect.options.lifetime[0], 60);
  assert.equal(set.effect.options.lifetime[0], 30);
  // A life past 600 s prewarms in steps the schedule takes (at most 1 s, at most 10,000 of them) and the still-air
  // drag of 4 a second stays stable under (dt x 4 at most 1 below 2,500 s, under 2 always); a 3,600 s life threw.
  const long = Smoke.attach(h.engine, { position: [0, 0, 0], lifetime: 3600 }),
    { prewarm, step } = long.effect.options.schedule;
  assert.equal(prewarm, 3600);
  assert.ok(step <= 1 && Math.ceil(prewarm / step) <= 10000 && 4 * step < 2, `step ${step}`);
  for (const [life, want] of [
    [30, 0.1],
    [120, 0.2],
    [600, 0.25],
    [2500, 0.25],
    [3600, 0.36],
  ])
    near(prewarmSchedule(true, life).step, want, 1e-12, `${life} s`);
  assert.deepEqual(prewarmSchedule(12, 3600), { prewarm: 12, step: 0.1 }, 'seconds burned');
  for (const s of [open, roofed, set, long]) s.dispose();
  h.cleanup();
});

// KB-VFX-SMOKEORDER1 (flame-check order): a survivor took the retired puffs' soot as 1 - (1 - alpha)^(1 / s), one
// fixed sight line's law; puffs lie at random, so it let the light through the gaps, and an opaque column (opacity 1)
// that retired puffs lost their cover outright: a dark column in front of a flame hid 24% of it, not 44%.
test("KB-VFX-SMOKEORDER1: survivors keep the column's cover, alpha / s, and an opaque column retires no puffs", () => {
  const h = optionalGPU(),
    opaque = Smoke.attach(h.engine, {
      position: [0, 0, 0],
      prewarm: false,
      heat: 5e6,
      radius: 4,
      lifetime: 6,
      opacity: 1,
    });
  assert.deepEqual(
    [...opaque.effect.options.curves.survive],
    new Array(32).fill(1),
    'opaque survivors cannot cover more',
  );
  // A thin column high up: the share falls to the puff's own opacity and no lower, and share x opacity is the puff's.
  const thin = Smoke.attach(h.engine, {
      position: [0, 0, 0],
      prewarm: false,
      heat: 50e6,
      radius: 3,
      lifetime: 300,
      opacity: 0.2,
    }),
    { alpha, survive } = thin.effect.options.curves,
    size = thin.effect.options.overLife.size,
    peak = thin.effect.options.color[3];
  assert.ok(survive.at(-1) < 0.5, `puffs retire: ${survive.at(-1)}`);
  for (let k = 0; k < 32; k++) {
    const own = dilutedOpacity(thin.born, size[k] / size[0]);
    assert.ok(survive[k] >= own - 1e-12, `a survivor need not be more than opaque at sample ${k}`);
    const fade = smokeAlphaCurve(300)[k];
    if (fade > 0.01) near(((alpha[k] * peak) / fade) * survive[k], own, 1e-6, `cover at sample ${k}`);
  }
});

// KB-VFX-SMOKEHAZE1 (fr057): high up a column the puffs a sight line crossed grew as rate x b / |v| (z^(4/3)), each
// fainter, so the top drew as the mean of many faint puffs, an even haze. A plume's large eddies merge and stay few and
// dense with clear air between them (Brown and Roshko 1974; Corrsin and Kistler 1955).
test('KB-VFX-SMOKEHAZE1: puffs retire as the column grows, a column width of path holds the eddies that fill it, and the survivors keep the soot', () => {
  const h = optionalGPU(),
    smoke = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, heat: 50e6, radius: 3, lifetime: 300 }),
    { alpha, survive } = smoke.effect.options.curves,
    size = smoke.effect.options.overLife.size,
    F = buoyancyFlux(50e6),
    fill = 1.5 / 0.5 ** 3,
    born = 1 - Math.pow(0.5, 1 / 0.25),
    peak = smoke.effect.options.color[3];
  assert.equal(fill, 12);
  assert.ok(survive[0] > 0.99, 'nearly all drawn at the source, where few puffs share a column width of path');
  for (let k = 0; k < 32; k++) {
    const p = plumeRise((k / 31) ** smokeSpacing(300) * 300, F, 0, 3),
      crowd = (20 * 2 * p.radius) / p.speed;
    const own = dilutedOpacity(born, size[k] / size[0]);
    near(survive[k], Math.min(1, Math.max(fill / crowd, own)), 1e-9, `the share at age sample ${k}`);
    if (k) assert.ok(survive[k] <= survive[k - 1], 'a retired puff stays retired');
    // Cover kept (KB-VFX-SMOKEORDER1): a survivor's opacity times the share drawn is the diluted puff's, so the mean
    // light through the column, exp(-lambda alpha) over Poisson crossings, is unchanged.
    const opacity = (alpha[k] * peak) / smokeAlphaCurve(300)[k];
    assert.equal(smoke.effect.options.curves.spacing, smokeSpacing(300));
    if (smokeAlphaCurve(300)[k] > 0.01) near(opacity * survive[k], own, 1e-6, `cover at sample ${k}`);
  }
  assert.ok(survive.at(-1) < 0.1, `most retire high up: ${survive.at(-1)}`);
  assert.ok(peak >= born && peak <= 1);
  // retire 0 keeps every puff (read every frame, in place); out of range throws.
  smoke.options.retire = 0;
  h.frame();
  assert.equal(smoke.effect.options.curves.survive, survive);
  assert.deepEqual([...survive], new Array(32).fill(1));
  smoke.options.retire = 2;
  assert.throws(() => h.frame(), /retire/);
  smoke.dispose();
  h.cleanup();
  // The draw: each particle's own number from its birth angle against the share at its age; a retired one is not
  // rasterised, and the share's samples reach the uniform's fourth count.
  const billboard =
      'struct Out {}\nlet p=Particle(particles[at],particles[at+1],particles[cold],particles[cold+1]);\n' +
      'o.color=vec4f(p.color.rgb,p.color.a*clamp(p.positionLife.w/p.rotation.z,0.0,1.0)/(grow*grow));return o;',
    code = curvesFeature.patch(billboard, { alpha: [1, 0], survive: [1, 0.5] });
  // The fade runs over the top 0.02 of the share, not 0.02 of all particles: at a 1% share (a 1.3 GW column 40 s up)
  // an absolute 0.02 left every survivor at most half drawn, and the column a faint wisp (fr058).
  assert.match(
    code,
    /let share=sampleCurve\(24u,curves\.counts\.w,age\);let keep=clamp\(\(share-fract\(raw\.rotation\.x\*1\.1140846\)\)\*50\.0\/max\(share,1e-6\),0\.0,1\.0\)/,
  );
  assert.match(code, /if\(keep<=0\.0\)\{o\.clip=vec4f\(0\.0,0\.0,0\.0,1\.0\);\}return o;/);
  assert.doesNotMatch(curvesFeature.patch(billboard, { alpha: [1, 0] }), /keep/, 'no share, no edit');
  assert.throws(() => curvesFeature.validate({ survive: [1, 1.5] }), RangeError);
  let written;
  const owned = [],
    made = curvesFeature.create({ createBuffer: (d) => ({ size: d.size }) }, owned);
  made.write(
    { writeBuffer: (_b, _o, v) => (written = new Float32Array(v)) },
    { alpha: [1, 0.5, 0], survive: [1, 0.25] },
  );
  assert.equal(owned[0].size, 16 + 33 * 16);
  const counts = new Uint32Array(written.buffer, 0, 4);
  assert.deepEqual([...counts], [0, 3, 0, 2]);
  assert.deepEqual([...written.slice(4 + 24 * 4, 4 + 24 * 4 + 2)], [1, 0.25]);
  assert.equal(written[4 + 128], 0, 'no spacing: 0, which the shader reads as even');
  made.write({ writeBuffer: (_b, _o, v) => (written = new Float32Array(v)) }, { alpha: [1, 0], spacing: 2.25 });
  assert.equal(written[4 + 128], 2.25, 'the spacing rides in the 33rd vec4');
  assert.throws(() => curvesFeature.validate({ alpha: [1, 0], spacing: 0.5 }), RangeError);
  assert.match(
    curvesFeature.patch(billboard, { alpha: [1, 0] }),
    /let w=curves\.values\[32u\]\.x;let x=pow\(clamp\(t,0\.0,1\.0\),1\.0\/select\(1\.0,w,w>0\.0\)\)/,
  );
});

// KB-VFX-PUFFSIZES1: every puff was the eddy's size, so a big column's inside was a pile of equal soft balls. The
// sizes now spread by a plume's billow law; the manager's ruling (2026-11-30): the column keeps its cover, `rate` keeps
// its meaning, the spread is a new option.
test('KB-VFX-PUFFSIZES1: sizeRange spreads the puffs by the billow law and keeps the cover and the mean optical depth', async () => {
  const { sizeSpread } = await import('../dist/curves.js');
  assert.deepEqual(sizeSpread(1), [1, 1, 1], 'one size: the shader skips it');
  const a = 1 / 8,
    [ae, scale, depth] = sizeSpread(a);
  assert.ok(Math.abs(ae - a ** 0.64) < 1e-12);
  // Moments of the count law s^(2 - D), D = 2.36, on [1/8, 1]: <s^2> 0.328 and <s^3> 0.239 (unscaled).
  assert.ok(Math.abs(1 / scale ** 2 - 0.3282) < 1e-3, `<s^2> ${1 / scale ** 2}`);
  // Draw the sizes as the shader does, from evenly spread random numbers.
  const n = 200000;
  let area = 0,
    soot = 0,
    small = Infinity,
    big = 0;
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n,
      s = (ae + u * (1 - ae)) ** 1.5625 * scale;
    area += s * s;
    soot += s * s * s * depth;
    small = Math.min(small, s);
    big = Math.max(big, s);
  }
  assert.ok(Math.abs(area / n - 1) < 1e-3, `mean area ${area / n}: the cover of one size`);
  assert.ok(Math.abs(soot / n - 1) < 1e-3, `mean area x depth ${soot / n}: the column's optical depth`);
  assert.ok(Math.abs(small - a * scale) < 1e-3 && Math.abs(big - scale) < 1e-3, `sizes ${small} to ${big}`);
  assert.ok(Math.abs(scale - 1.7456) < 1e-3, '0.22 to 1.75 times the eddy');
  // The patch: the size draw on a 13-turn random number, and the opacity raised to the puff's depth.
  const billboard =
      'struct Out {}\nlet p=Particle(particles[at],particles[at+1],particles[cold],particles[cold+1]);\n' +
      'o.color=vec4f(p.color.rgb,p.color.a*clamp(p.positionLife.w/p.rotation.z,0.0,1.0)/(grow*grow));return o;',
    code = curvesFeature.patch(billboard, { alpha: [1, 0], survive: [1, 0.5], sizeRange: a });
  assert.match(code, /fract\(raw\.rotation\.x\*2\.0690142\)/);
  assert.match(code, /p\.velocitySize\.w\*=s;depth=s\*spread\.w;/);
  assert.match(
    code,
    /\/\(grow\*grow\)\);if\(depth!=1\.0\)\{o\.color\.a=1\.0-pow\(max\(1\.0-o\.color\.a,0\.0\),depth\);\}let share=/,
  );
  assert.equal(
    curvesFeature.patch(billboard, { alpha: [1, 0], survive: [1, 0.5] }).includes('depth'),
    false,
    'unset: the shader is as before',
  );
  const h = optionalGPU();
  let written;
  const made = curvesFeature.create({ createBuffer: (d) => ({ size: d.size }) }, []);
  made.write({ writeBuffer: (_b, _o, v) => (written = new Float32Array(v)) }, { alpha: [1, 0], sizeRange: a });
  assert.deepEqual([...written.slice(4 + 129, 4 + 132)], [ae, scale, depth].map(Math.fround));
  for (const bad of [0, 1 / 65, 1.5, Number.NaN])
    assert.throws(() => curvesFeature.validate({ alpha: [1, 0], sizeRange: bad }), RangeError);
  // Smoke passes it every frame and checks it.
  const smoke = Smoke.attach(h.engine, { position: [0, 0, 0], sizeRange: a });
  h.frame();
  assert.equal(smoke.effect.options.curves.sizeRange, a);
  smoke.options.sizeRange = 0.25;
  h.frame();
  assert.equal(smoke.effect.options.curves.sizeRange, 0.25);
  smoke.options.sizeRange = 2;
  assert.throws(() => h.frame(), /sizeRange/);
  smoke.dispose();
  h.cleanup();
});

// KB-VFX-PUFFSIZES1, the default (manager's ruling 2026-11-30: the package owns good defaults): a column left alone
// spreads its puffs over the billow sizes, an eighth to the eddy, and `sizeRange: 1` still gives one size.
test('KB-VFX-PUFFSIZES1: an unconfigured Smoke spreads its puffs an eighth to the eddy; 1 keeps one size', () => {
  assert.equal(SMOKE_SIZE_RANGE, 1 / 8);
  const h = optionalGPU(),
    plain = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false }),
    one = Smoke.attach(h.engine, { position: [0, 0, 0], prewarm: false, sizeRange: 1 });
  assert.equal(plain.effect.options.curves.sizeRange, 1 / 8, 'at attach');
  h.frame();
  assert.equal(plain.effect.options.curves.sizeRange, 1 / 8, 'every frame');
  assert.equal(one.effect.options.curves.sizeRange, 1);
  plain.options.sizeRange = undefined;
  h.frame();
  assert.equal(plain.effect.options.curves.sizeRange, 1 / 8, 'a row cleared gives the default back');
  plain.dispose();
  one.dispose();
  h.cleanup();
});
