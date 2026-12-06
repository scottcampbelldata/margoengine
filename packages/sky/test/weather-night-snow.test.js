// KB-SNOW-NIGHTGLOW1: snow drew `color x brightness` as a fixed radiance whatever the light, so under a moonlit 97%
// overcast (fz007) the flakes showed at radiance 0.6 against a sky near 0.01 and read as a white starfield. Snow now
// reflects the scene's light by default. And the gale's turbulence reaches the flakes (their streaks no longer share
// one velocity).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Weather, snowRadiance, cameraForward, SNOW_ALBEDO } from '@margoengine/sky/weather';
import { particlePhase, SNOW_PHASE } from '../../shared/lamp-scatter.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const uniform = (h) => new Float32Array(h.resources.find((r) => !r.destroyed && r.size === 256).data);

test('a flake shows reflectance x (pi phase x the light + the ambient term), a quarter of the light when isotropic', () => {
  const lighting = { direction: [0, 1, 0, 2], radiance: [1, 1, 1, 0.5], ambient: [0.2, 0.4, 0.6] };
  // Looking level: the moon straight up scatters at 90 degrees.
  const [r, g, b] = snowRadiance(lighting, [0, 0, -1], [0.9, 0.9, 0.9]),
    p = particlePhase(0, SNOW_PHASE);
  assert.ok(Math.abs(r - 0.9 * (2 * Math.PI * p + 0.5 * 0.2)) < 1e-12);
  assert.ok(Math.abs(b - 0.9 * (2 * Math.PI * p + 0.5 * 0.6)) < 1e-12);
  assert.ok(g > r && b > g);
  // An isotropic phase (1 / 4 pi) gives a quarter of the irradiance, near a Lambertian sphere's 2 / (3 pi) = 0.21.
  const iso = snowRadiance({ direction: [0, 1, 0, 1], radiance: [1, 1, 1, 0] }, [0, 0, -1], [1, 1, 1], {
    forward: 0,
    back: 0,
    backWeight: 0,
  });
  assert.ok(Math.abs(iso[0] - 0.25) < 1e-12);
  // The forward lobe: looking toward the light outshines looking away from it.
  const toward = snowRadiance(lighting, [0, 1, 0], [1, 1, 1])[0],
    away = snowRadiance(lighting, [0, -1, 0], [1, 1, 1])[0];
  assert.ok(toward > 10 * away);
  assert.deepEqual(cameraForward([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -2, 0, 0, 0, 1]), [0, 0, -1]);
});

test('snow under a night light is as dark as the light makes it; light "color" keeps the fixed radiance', () => {
  for (const light of ['scene', 'color']) {
    const h = optionalGPU();
    h.engine.lighting = {
      direction: new Float32Array([0, 0.53, -0.85, 0.05]),
      radiance: new Float32Array([0.6, 0.68, 0.9, 0.006]),
      ambient: new Float32Array([1, 1, 1]),
    };
    const weather = new Weather({ precipitation: 'snow', intensity: 1, fadeSeconds: 0, brightness: 1, light });
    h.engine.use(weather);
    h.frame();
    const u = uniform(h);
    if (light === 'color') assert.deepEqual([...u.subarray(28, 31)], [1, 1, 1]);
    else {
      const forward = cameraForward(h.context.camera.matrix),
        want = snowRadiance(h.engine.lighting, forward, SNOW_ALBEDO);
      for (let i = 0; i < 3; i++)
        assert.ok(Math.abs(u[28 + i] - want[i]) < 1e-6, `channel ${i}: ${u[28 + i]} vs ${want[i]}`);
      assert.ok(u[28] < 0.05, `a moonlit flake under a closed deck is dark: ${u[28]}`);
    }
    weather.dispose();
  }
});

test('the gale turbulence reaches the snow: sigma = intensity x the mean wind, default 0.12', () => {
  const h = optionalGPU(),
    weather = new Weather({ precipitation: 'snow', intensity: 1, fadeSeconds: 0, wind: [15, 20] });
  h.engine.use(weather);
  h.frame();
  assert.ok(Math.abs(uniform(h)[61] - 0.12 * 25) < 1e-5);
  weather.options.turbulence = 0;
  h.frame();
  assert.equal(uniform(h)[61], 0);
  assert.throws(() => new Weather({ turbulence: 2 }), RangeError);
  assert.throws(() => new Weather({ light: 'moon' }), RangeError);
  weather.dispose();
});
