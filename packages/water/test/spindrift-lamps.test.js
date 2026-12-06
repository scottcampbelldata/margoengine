// Spindrift lit by the scene's lamps (SEA-13, the Fitzgerald film's deck and masthead lights in the storm): the lamp
// shader joins the spray's module, the uniform carries the spray's phase and albedo, the drop's own light gains the
// lamps' single scattering, and a replayed clock writes the same uniform. The phase, falloff and inverse square of the
// shared lampScatter are held in packages/sky/test/weather-lamps.test.js; here the spray's own phase is checked to
// integrate to 1 and peak forward.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Spindrift } from '../dist/spindrift.js';
import { Clustered } from '@margoengine/clustered';
import { SPRAY_PHASE, lampFalloff, lampRadiance, particlePhase } from '../../shared/lamp-scatter.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const G = 9.81;
const k = (2 * Math.PI) / 40;
const sea = {
  waveComponents(t, out) {
    out.set([-k, 0, 0.12 / k, 0.4 - Math.sqrt(G * k) * t, -k * 0.9, k * 0.3, 0.1 / k, 2.1 - Math.sqrt(G * k) * t]);
    return 2;
  },
};
const UNIFORM_BYTES = 68 * 4;

function rig(options = {}) {
  const h = optionalGPU(),
    clustered = new Clustered(),
    entries = [{ binding: 4, resource: { buffer: {} } }],
    codes = [],
    device = h.context.device,
    create = device.createShaderModule;
  device.createShaderModule = (d) => (codes.push(d.code), create.call(device, d));
  const lamps = { lamps: (group) => ({ declarations: clustered.lamps(group).declarations, bindings: () => entries }) };
  const spray = new Spindrift({ sea, wind: { speed: 28, direction: [-1, 0] }, lamps, ...options });
  h.engine.use(spray);
  return { h, spray, codes };
}
const uniform = (h) => new Float32Array(h.resources.find((r) => !r.destroyed && r.size === UNIFORM_BYTES).data);

test('the spray phase integrates to 1 over the sphere and lights a drop as one over distance squared', () => {
  let sum = 0;
  const n = 200000;
  for (let i = 0; i < n; i++) {
    const theta = ((i + 0.5) / n) * Math.PI;
    sum += particlePhase(Math.cos(theta), SPRAY_PHASE) * 2 * Math.PI * Math.sin(theta) * (Math.PI / n);
  }
  assert.ok(Math.abs(sum - 1) < 2e-4, `integral ${sum}`);
  assert.ok(
    particlePhase(1, SPRAY_PHASE) > 100 * particlePhase(0, SPRAY_PHASE),
    'looking toward the lamp is brightest',
  );
  const at = (distance) => lampRadiance({ distance, cosTheta: 0.5, intensity: 30, albedo: 0.9, phase: SPRAY_PHASE })[0];
  for (const d of [0.5, 2, 8]) assert.ok(Math.abs(at(d) * d * d - at(1)) < 1e-9 * at(1));
  assert.equal(lampFalloff(6, 6), 0);
});

test('the spray shader gains the lamps and the uniform their phase and albedo; no lamps leave it dark to them', () => {
  const { h, codes, spray } = rig({ lampAlbedo: 0.7, lampPhase: { forward: 0.8 } });
  h.frame();
  const code = codes.find((c) => c.includes('fn drop(ii:u32)'));
  assert.ok(code, 'the spray module was built');
  assert.ok(code.includes('fn lampScatter('), 'the lamp loop is in the module');
  assert.ok(code.includes('out.light+=lampScatter('), "each drop adds the lamps' light");
  assert.ok(code.includes('lamp:vec4f}'), 'the uniform holds the lamp phase');
  const u = uniform(h);
  assert.equal(u[64], Math.fround(0.8));
  assert.equal(u[65], Math.fround(SPRAY_PHASE.back));
  assert.equal(u[66], Math.fround(SPRAY_PHASE.backWeight));
  assert.equal(u[67], Math.fround(0.7));
  spray.dispose();
  const off = optionalGPU(),
    codesOff = [],
    device = off.context.device,
    create = device.createShaderModule;
  device.createShaderModule = (d) => (codesOff.push(d.code), create.call(device, d));
  const plain = new Spindrift({ sea, wind: { speed: 28, direction: [-1, 0] } });
  off.engine.use(plain);
  off.frame();
  assert.equal(uniform(off)[67], 0, 'no lamps: no albedo');
  assert.ok(!codesOff.find((c) => c.includes('fn drop(ii:u32)')).includes('lampScatter'), 'no lamps: no lamp loop');
  plain.dispose();
  assert.throws(() => new Spindrift({ sea, wind: { speed: 28, direction: [-1, 0] }, lamps: {} }), /Clustered/);
  assert.throws(() => new Spindrift({ sea, wind: { speed: 28, direction: [-1, 0] }, lampAlbedo: 2 }), /lampAlbedo/);
  assert.throws(
    () => new Spindrift({ sea, wind: { speed: 28, direction: [-1, 0] }, lampPhase: { forward: 1 } }),
    /lampPhase/,
  );
});

test('seek: a replayed clock writes the same uniform, lamp slots included', () => {
  const run = () => {
    const { h, spray } = rig();
    for (let i = 0; i < 48; i++) spray.onPreUpdate(1 / 24);
    h.frame();
    return { h, spray, u: Array.from(uniform(h)) };
  };
  const a = run();
  a.spray.resetTime();
  a.spray.setTime(2);
  a.h.frame();
  assert.deepEqual(Array.from(uniform(a.h)), a.u, 'a seek to 2 s equals 48 frames of 1/24 s');
  assert.deepEqual(run().u, a.u, 'a fresh spray over the same steps equals it');
});
