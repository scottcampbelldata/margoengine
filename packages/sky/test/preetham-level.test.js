// KB-SKY-LOWSUNLEVEL1: the Preetham sky's light on level ground fell far less than the measured sky's as the sun sank,
// so a low sun lit the scene about five times too bright (the Fitzgerald film's dusk at 2.1 degrees read as a bright
// grey day). Its level now follows USNO Circular 171's sky illuminance, relative to the zenith sun.
import test from 'node:test';
import assert from 'node:assert/strict';
import { preethamLevel, preetham } from '../dist/preetham.js';
import { Sky, twilightIlluminance } from '../dist/index.js';
import { tracedGPU } from '../../../tests/support/gpu-trace.js';

const deg = Math.PI / 180;
// The fit's horizontal illuminance, written out independently (Preetham, Shirley and Smits 1999, A.2), fine grid.
const perez = (th, g, a, b, c, d, e) =>
  (1 + a * Math.exp(b / Math.max(0.01, Math.cos(th)))) * (1 + c * Math.exp(d * g) + e * Math.cos(g) ** 2);
function fit(h, t = 2) {
  const z = Math.PI / 2 - h,
    yz = Math.max(0.001, (4.0453 * t - 4.971) * Math.tan((4 / 9 - t / 120) * (Math.PI - 2 * z)) - 0.2155 * t + 2.4192),
    A = [0.1787 * t - 1.463, -0.3554 * t + 0.4275, -0.0227 * t + 5.3251, 0.1206 * t - 2.5771, -0.067 * t + 0.3703],
    s = [Math.cos(h), Math.sin(h), 0],
    N = 200;
  let e = 0;
  for (let i = 0; i < N; i++)
    for (let j = 0; j < 2 * N; j++) {
      const th = ((i + 0.5) / N) * (Math.PI / 2),
        ph = ((j + 0.5) / (2 * N)) * 2 * Math.PI,
        w = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)],
        g = Math.acos(Math.max(-1, Math.min(1, w[0] * s[0] + w[1] * s[1] + w[2] * s[2])));
      e += ((yz * perez(th, g, ...A)) / perez(0, z, ...A)) * Math.cos(th) * Math.sin(th);
    }
  return e * (Math.PI / 2 / N) * (Math.PI / N);
}

test('the Preetham sky keeps its zenith-sun light and falls with the sun as the measured sky does', () => {
  assert.ok(Math.abs(preethamLevel(Math.PI / 2) - 1) < 1e-9, 'the zenith sun: the noon calibration holds');
  for (const h of [2, 5, 10, 30, 60]) {
    const measured = twilightIlluminance(h * deg) / twilightIlluminance(Math.PI / 2),
      drawn = (preethamLevel(h * deg) * fit(h * deg)) / fit(Math.PI / 2);
    assert.ok(
      Math.abs(drawn / measured - 1) < 0.01,
      `${h} degrees: the lit sky's fall ${drawn} against the measured ${measured}`,
    );
  }
  // Before the fix the 2 degree sun's sky gave 58 percent of the zenith sun's light; the measured sky gives 11.
  assert.ok(fit(2 * deg) / fit(Math.PI / 2) > 0.5, 'the fit alone holds its light nearly level');
  assert.ok(preethamLevel(2 * deg) < 0.25 && preethamLevel(2 * deg) > 0.15, `${preethamLevel(2 * deg)}`);
  assert.equal(preetham.level, preethamLevel, 'the feature carries its level');
});

test('KB-SKY-TURBIDLEVEL1: every turbidity draws the one measured level-ground light', () => {
  // Before the fix each turbidity was anchored to its own zenith-sun light, and the fit's overhead zenith luminance is
  // 4.42 times higher at turbidity 8 than at 2, so the Fitzgerald dusk (8, sun 2.1 degrees up) lit the ground 4.4 times
  // the measured sky. Now the light on level ground (level times the fit's illuminance) is turbidity 2's at every height.
  for (const t of [2.2, 3, 6, 8])
    for (const h of [2.1, 10, 45, 90]) {
      const clear = preethamLevel(h * deg, 2) * fit(h * deg, 2),
        hazy = preethamLevel(h * deg, t) * fit(h * deg, t);
      assert.ok(
        Math.abs(hazy / clear - 1) < 0.01,
        `turbidity ${t}, ${h} degrees: ${hazy / clear} of the clear sky's light`,
      );
    }
  assert.ok(
    Math.abs(preethamLevel(Math.PI / 2, 8) - fit(Math.PI / 2, 2) / fit(Math.PI / 2, 8)) < 0.01,
    'turbidity 8 overhead',
  );
});

test('the sky writes the level into its frame and the fit draws with it', () => {
  const h = tracedGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array([1, 1, 1, 0.15]) };
  const sky = new Sky({ hours: 17.9, timeScale: 0, lighting: { intensity: 1 } });
  h.engine.use(sky);
  h.frame();
  const values = new Float32Array(h.resources.find((r) => !r.destroyed && r.size === 288).data);
  const up = Math.asin(sky.sun[1]);
  assert.ok(up > 0 && up < 5 * deg, `a low sun (${up / deg} degrees)`);
  assert.equal(values[39], Math.fround(preethamLevel(up, 2)), 'clouds.w holds the level');
  assert.match([...h.shaders.values()].join('\n'), /\*0\.05\*frame\.clouds\.w;/, 'the WGSL scales the fit by it');
});
