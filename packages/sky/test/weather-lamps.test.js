// Snow lit by the scene's lamps (gap 6 of the Fitzgerald film): the lamp shader, the phase function against its closed form,
// the falloff with distance, the uniform it writes, and a seek that replays it. The WGSL itself runs on a real GPU in
// weather-lamps-gpu.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Weather } from '@margoengine/sky/weather';
import { Clustered } from '@margoengine/clustered';
import {
  SNOW_PHASE,
  henyeyGreenstein,
  lampFalloff,
  lampRadiance,
  lampScatterWgsl,
  particlePhase,
} from '../../shared/lamp-scatter.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);

test('the Henyey-Greenstein phase integrates to 1 over the sphere and peaks forward', () => {
  for (const g of [-0.3, 0, 0.5, 0.85, 0.9]) {
    // integral of p(cos) 2 pi d(cos) over -1..1, midpoint rule on the angle for the sharp peaks
    let sum = 0;
    const n = 200000;
    for (let i = 0; i < n; i++) {
      const theta = ((i + 0.5) / n) * Math.PI;
      sum += henyeyGreenstein(Math.cos(theta), g) * 2 * Math.PI * Math.sin(theta) * (Math.PI / n);
    }
    near(sum, 1, 2e-4);
  }
  near(henyeyGreenstein(0, 0), 1 / (4 * Math.PI));
  // the closed form at cos = 1 is (1 + g) / (4 pi (1 - g)^2)
  near(henyeyGreenstein(1, 0.85), (1 + 0.85) / (4 * Math.PI * 0.15 ** 2));
  assert.ok(particlePhase(1) > 50 * particlePhase(0), 'looking toward the lamp is far brighter than side-on');
  assert.ok(particlePhase(1) > particlePhase(-1), 'forward beats back');
  assert.throws(() => henyeyGreenstein(0, 1), RangeError);
  assert.throws(() => henyeyGreenstein(2, 0.5), RangeError);
});

test('the two-lobe snow phase also integrates to 1', () => {
  let sum = 0;
  const n = 200000;
  for (let i = 0; i < n; i++) {
    const theta = ((i + 0.5) / n) * Math.PI;
    sum += particlePhase(Math.cos(theta), SNOW_PHASE) * 2 * Math.PI * Math.sin(theta) * (Math.PI / n);
  }
  near(sum, 1, 2e-4);
});

test('a flake glows as one over distance squared from the lamp', () => {
  const at = (distance, cosTheta = 0.3) => lampRadiance({ distance, cosTheta, intensity: 40 })[0];
  for (const d of [0.5, 1, 2, 5, 20]) near(at(d) * d * d, at(1), 1e-12);
  near(at(2) / at(4), 4, 1e-12);
  // the closed form: albedo * I / d^2 * phase, with the lamp's reach window at d = range / 2
  const range = 10;
  const k = (1 - 0.5 ** 4) ** 2;
  near(
    lampRadiance({ distance: 5, cosTheta: 0.2, intensity: 8, range, albedo: 0.9 })[0],
    (0.9 * 8 * k * particlePhase(0.2)) / 25,
    1e-12,
  );
  assert.equal(lampFalloff(10, 10), 0, 'nothing at the lamp range');
  near(lampFalloff(0.001), 4096, 1e-12);
});

test('decay lamps use the decay terms and the shader carries both', () => {
  const plain = lampScatterWgsl(false),
    decayed = lampScatterWgsl(true);
  assert.ok(plain.includes('let falloff=fade*fade/max(distance*distance'));
  assert.ok(decayed.includes('let kind=light.params.y'));
  assert.ok(plain.includes('lampPhase(dot(-l,v),q)'), 'cos of the light travel and the way to the eye');
});

function rigWithLamps(options) {
  const h = optionalGPU(),
    clustered = new Clustered(),
    entries = [{ binding: 4, resource: { buffer: {} } }],
    codes = [],
    device = h.context.device,
    create = device.createShaderModule;
  device.createShaderModule = (d) => (codes.push(d.code), create.call(device, d));
  const lamps = { lamps: (group) => ({ declarations: clustered.lamps(group).declarations, bindings: () => entries }) };
  const weather = new Weather({ precipitation: 'snow', intensity: 1, fadeSeconds: 0, ...options, lamps });
  h.engine.use(weather);
  return { h, weather, codes };
}
const uniform = (h) => new Float32Array(h.resources.find((r) => !r.destroyed && r.size === 256).data);

test('the snow shader gains the lamps, the uniform its phase, and no lamps leave it as it was', () => {
  const { h, codes, weather } = rigWithLamps({ lampAlbedo: 0.8, lampPhase: { forward: 0.7 } });
  h.frame();
  const code = codes.find((c) => c.includes('let snow=w.params.x>0.5;'));
  assert.ok(code.includes('fn lampScatter('), 'the lamp loop is in the module');
  assert.ok(code.includes('@binding(5) var<storage,read> clusterLights'));
  assert.ok(code.includes('out.lit=lampScatter('));
  const u = uniform(h);
  assert.equal(u[56], Math.fround(0.7));
  assert.equal(u[57], Math.fround(SNOW_PHASE.back));
  assert.equal(u[59], Math.fround(0.8));
  weather.dispose();
  const off = optionalGPU();
  const plain = new Weather({ precipitation: 'snow', intensity: 1, fadeSeconds: 0 });
  off.engine.use(plain);
  off.frame();
  assert.equal(uniform(off)[59], 0, 'no lamps: no albedo');
  plain.dispose();
  assert.throws(() => new Weather({ lamps: {} }), TypeError);
  assert.throws(() => new Weather({ lampAlbedo: 2 }), RangeError);
});

test('seek: a replayed run writes the same uniform, lamp slots included', () => {
  const run = () => {
    const { h, weather } = rigWithLamps({ wind: [3, 1] });
    for (let i = 0; i < 40; i++) weather.onPreUpdate(1 / 24);
    h.frame();
    return { weather, h, u: Array.from(uniform(h)) };
  };
  const a = run();
  a.weather.resetTime();
  for (let i = 0; i < 40; i++) a.weather.onPreUpdate(1 / 24);
  a.h.frame();
  assert.deepEqual(Array.from(uniform(a.h)), a.u, 'seeked weather equals the first run');
  const b = run();
  assert.deepEqual(b.u, a.u, 'a fresh weather over the same steps equals it');
});

test('the circle of confusion is capped, 1.2 percent of the long side by default', () => {
  const { h } = rigWithLamps({});
  h.frame();
  const u = uniform(h);
  near(u[60], Math.fround(0.012 * Math.max(u[32], u[33])), 1e-6);
  const own = rigWithLamps({ lens: { maxBlur: 7 } });
  own.h.frame();
  assert.equal(uniform(own.h)[60], 7);
  assert.throws(() => new Weather({ lens: { maxBlur: 0 } }), RangeError);
});
