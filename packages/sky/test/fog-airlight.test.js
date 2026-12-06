// The sky fog's airlight on rays to the ground (KB-FILMS-TREELINESTILLS1, 2026-11-30). Until then every ray took the
// horizon sky's colour at every distance (Koschmieder's law for air that makes the horizon), but a thin haze of
// 6e-5 per m at 3,870 m is 86 percent aerosol, which scatters little light away from the sun: the Above the Treeline
// credit's plain 8 km out drew as bright as the clear sky behind its ridge. The aerosol now has its own source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sky } from '@margoengine/sky/base';
import { bruneton } from '@margoengine/sky/bruneton';
import { fog } from '@margoengine/sky/fog';
import { fogHazeLight, fogOpticalDepth, FOG_RAYLEIGH } from '../dist/index.js';
import { tracedGPU } from '../../../tests/support/gpu-trace.js';
import { wgsl } from '../../core/src/shaders.ts';

// Cornette and Shanks 1992 per steradian, with the shader's floor of 0.01 on 1 + g^2 - 2 g nu.
const miePhase = (n, g) =>
  ((3 / (8 * Math.PI)) * (1 - g * g) * (1 + n * n)) / ((2 + g * g) * Math.max(0.01, 1 + g * g - 2 * g * n) ** 1.5);
// The credit shot: eye 3,870 m up, fog 6e-5 per m from 145 m ('exp'), the plain 7.87 km out, the sun 21 degrees up
// and 158 degrees from the view (cosine -0.93).
const credit = { density: 6e-5, start: 145, falloff: 'exp' },
  eyeY = 3870,
  nu = -0.93,
  x = fogOpticalDepth(credit, 7870, eyeY, eyeY - 300),
  horizon = [0.45, 0.81, 1.13];
// Kasten and Young's relative air mass (Applied Optics 28(22), 1989) at elevation h degrees: 37.92 at the horizon.
const kastenYoung = (h) => 1 / (Math.sin((h * Math.PI) / 180) + 0.50572 * (h + 6.07995) ** -1.6364);
// The haze above the eye: optical depth tau = density H straight up (H 1,200 m), the sun's beam on its slant path
// and the diffuse light by Elsasser's diffusivity factor 1.66 (Liou 2002, section 4.6).
const tau = credit.density * 1200,
  sunUp = Math.sin((21 * Math.PI) / 180),
  Ts = Math.exp(-tau * kastenYoung(21)),
  Td = Math.exp(-1.66 * tau);
// A sun whose single-scattered light at this angle is 5 percent of the green horizon through the full aerosol share.
const sunFor = (share) => horizon.map(() => (share * horizon[1]) / (0.93 * 0.9 * miePhase(nu, 0.8)));

test('a thin haze seen away from the sun is darker than the horizon sky (the old fog drew it at 1)', () => {
  const a = fogHazeLight(credit, horizon, sunFor(0.05), nu, eyeY, x);
  for (let i = 0; i < 3; i++) assert.ok(a[i] <= 0.75 * horizon[i], `channel ${i}: ${a[i]} against ${horizon[i]}`);
  assert.ok(a[1] >= 0.5 * horizon[1], `green ${a[1]}: the air's share and the sky's ambient light stay`);
  // The 'horizon' law and a fixed colour are the old fog exactly.
  assert.deepEqual(fogHazeLight({ ...credit, airlight: 'horizon' }, horizon, sunFor(0.05), nu, eyeY, x), horizon);
  assert.deepEqual(fogHazeLight({ ...credit, color: [1, 1, 1] }, horizon, sunFor(0.05), nu, eyeY, x), horizon);
});

test('the haze meets the horizon sky exactly at full opacity and never outshines it', () => {
  for (const opacity of [1e4, 1e8])
    assert.deepEqual(fogHazeLight(credit, horizon, sunFor(5), nu, eyeY, opacity), horizon);
  for (const n of [-1, -0.5, 0, 0.5, 0.9, 0.99, 1])
    for (const xx of [0, 1e-4, 0.01, 0.5, 2, 8])
      for (const s of [0, 0.05, 1, 20]) {
        const a = fogHazeLight(credit, horizon, sunFor(s), n, eyeY, xx);
        for (let i = 0; i < 3; i++) assert.ok(a[i] <= horizon[i] + 1e-12, `nu ${n} x ${xx} sun ${s}`);
      }
});

test("the sun's beam reaches the haze on its slant path: a low sun lights it less", () => {
  // The overhead sun's air mass is 1 (Kasten and Young give 0.9997); at 21 degrees it is 2.78, so the credit's haze
  // takes e^(-tau 2.78) of the sun where the old weighting took e^(-tau).
  assert.ok(Math.abs(kastenYoung(90) - 1) < 1e-3 && Math.abs(kastenYoung(0) - 37.92) < 0.01);
  const high = fogHazeLight(credit, horizon, sunFor(0.3), nu, eyeY, x, 1),
    low = fogHazeLight(credit, horizon, sunFor(0.3), nu, eyeY, x, sunUp),
    set = fogHazeLight(credit, horizon, sunFor(0.3), nu, eyeY, x, Math.sin((2 * Math.PI) / 180)),
    below = fogHazeLight(credit, horizon, sunFor(0.3), nu, eyeY, x, -0.1),
    edge = fogHazeLight(credit, horizon, sunFor(0.3), nu, eyeY, x, 0);
  for (let i = 0; i < 3; i++) assert.ok(edge[i] < set[i] && set[i] < low[i] && low[i] < high[i], `channel ${i}`);
  // Below the horizon the air mass holds at the horizon's (the formula fits h >= 0 only), never shrinking again.
  assert.deepEqual(below, edge);
});

test("a thick fog keeps the horizon's light, so dense fogs look as before", () => {
  const a = fogHazeLight({ density: 0.01 }, horizon, sunFor(0.05), nu, 0, 0.3);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - horizon[i]) < 1e-5 * horizon[i], `${a[i]}`);
});

test('the closed form is the in-scatter of a source rising linearly to the horizon sky', () => {
  // J(tau) = J0 + (L - J0) tau integrates to L along an unblocked ray; the haze colour is its in-scatter over the
  // opacity. Checked by the midpoint rule on 200,000 steps, with the sun 21 degrees up as in the credit.
  const sun = sunFor(0.05),
    air = Math.min(1, (FOG_RAYLEIGH[1] / credit.density) * Math.exp(-eyeY / 8000)),
    phase = miePhase(nu, 0.8);
  for (const xx of [0.05, 0.46, 3]) {
    const a = fogHazeLight(credit, horizon, sun, nu, eyeY, xx, sunUp);
    for (let i = 0; i < 3; i++) {
      const own = horizon[i] * (1 - Td * (1 - 0.9 * 0.45)) + Ts * 0.9 * sun[i] * phase,
        J0 = air * horizon[i] + (1 - air) * Math.min(own, horizon[i]),
        steps = 200000;
      let sum = 0;
      for (let k = 0; k < steps; k++) {
        const t = ((k + 0.5) / steps) * xx;
        sum += (J0 + (horizon[i] - J0) * t) * Math.exp(-t);
      }
      const want = (sum * xx) / steps / (1 - Math.exp(-xx));
      assert.ok(Math.abs(a[i] - want) < 1e-6, `x ${xx} channel ${i}: ${a[i]} against ${want}`);
    }
  }
});

test('the haze brightens toward the horizon as it thickens, continuously at the series switch', () => {
  let last = -1;
  for (let xx = 0; xx <= 10; xx += 0.01) {
    const g = fogHazeLight(credit, horizon, sunFor(0.05), nu, eyeY, xx)[1];
    assert.ok(g >= last - 1e-12, `x ${xx}`);
    last = g;
  }
  const below = fogHazeLight(credit, horizon, sunFor(0.05), nu, eyeY, 0.000999)[1],
    above = fogHazeLight(credit, horizon, sunFor(0.05), nu, eyeY, 0.001)[1];
  assert.ok(Math.abs(below - above) < 1e-6);
});

test('the extinction is unchanged: 65 km still leaves e^-3.9 of the ground (Koschmieder)', () => {
  const T = Math.exp(-fogOpticalDepth(credit, 65000 + 145, eyeY, eyeY));
  assert.ok(Math.abs(T - Math.exp(-3.9)) < 1e-12, `${T}`);
});

test('the fog validates its aerosol options', () => {
  const depth = () => undefined;
  fog.validate({ depth, airlight: 'horizon', asymmetry: -0.5, albedo: 0.3, ambient: 1 });
  for (const bad of [{ airlight: 'sky' }, { asymmetry: 1 }, { albedo: -0.1 }, { ambient: 2 }, { albedo: Number.NaN }])
    assert.throws(() => fog.validate({ depth, ...bad }), /Invalid sky fog/, JSON.stringify(bad));
});

test('the fog pass writes the aerosol row with the sky zenith sun, and its shader draws it', () => {
  const h = tracedGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array([1, 1, 1, 0.15]) };
  const depth = Object.assign(
      h.engine.gpu.createTexture({
        size: [128, 96],
        format: 'depth32float',
        usage: globalThis.GPUTextureUsage.TEXTURE_BINDING,
      }),
      { depthOrArrayLayers: 1 },
    ),
    sky = new Sky(
      { model: 'bruneton', hours: 7.35, timeScale: 0, turbidity: 2.8, fog: { ...credit, depth: () => depth } },
      { bruneton, fog },
    ),
    writes = [],
    write = h.engine.gpu.queue.writeBuffer;
  h.engine.gpu.queue.writeBuffer = (b, offset, v, ...rest) => {
    if (v instanceof Float32Array && v.length === 84) writes.push(Float32Array.from(v));
    return write(b, offset, v, ...rest);
  };
  h.engine.use(sky);
  sky.onPreUpdate(0);
  h.context.shader = wgsl;
  h.context.bindings = [];
  h.engine.frameGraph.execute(h.context);
  assert.equal(writes.length, 1, 'one fog upload');
  const row = writes[0].subarray(80),
    elevation = (Math.asin(sky.sun[1]) * 180) / Math.PI;
  assert.ok(sky.zenithSun > 10, `zenith sun ${sky.zenithSun}`);
  assert.ok(elevation > 5 && elevation < 60, `sun ${elevation} degrees up`);
  const want = [
    0.8,
    Td * (1 - 0.9 * 0.45),
    Math.exp(-tau * kastenYoung(elevation)) * 0.9 * sky.zenithSun,
    FOG_RAYLEIGH[1] / credit.density,
  ];
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(row[i] - Math.fround(want[i])) <= 1e-6 * Math.abs(want[i]), `${i}`);
  const code = [...h.shaders.values()].join('\n');
  assert.match(code, /array<vec4f,21>/);
  assert.match(code, /color=hazeOwn\(color,ray,x\)/);
  sky.dispose();
});
