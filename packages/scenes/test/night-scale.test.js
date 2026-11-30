// KB-SKY-NIGHTGAIN1: at night a fire and the moon light the scene on one scale. A fire's glow (`glowPower` of
// @margoengine/vfx/smoke) is a share of the noon sun's 1,000 W/m2 and so of the sky's `lighting.intensity`; the moon was
// given in lux whatever the intensity, so at the day presets' intensity 5 it stood 21,700 times too bright against
// the fire. It now takes the sky's lux scale, and the ratio of the two is the real one at any intensity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sky, SUN_ILLUMINANCE } from '@margoengine/sky';
import { flameHeight, glowPower } from '@margoengine/vfx/smoke';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

test('KB-SKY-NIGHTGAIN1: a house fire 100 m away lights 22.5 times the full moon at the zenith, at any intensity', () => {
  // A 5 MW fire 4 m across stands 3.01 m flames (Heskestad 1983), a 6.02 m2 outline: 6.0 lux at 100 m, against
  // Krisciunas and Schaefer's 0.2675 lux under a full moon at the zenith.
  assert.ok(Math.abs(flameHeight(5e6, 4) - 3.01) < 0.005);
  const d = 100,
    share = glowPower(5e6, 4) / (4 * Math.PI * d * d * 1000);
  assert.ok(Math.abs(share * SUN_ILLUMINANCE - 6.0) < 0.05, `fire ${share * SUN_ILLUMINANCE} lux`);
  const h = optionalGPU();
  h.engine.lighting = { direction: new Float32Array(4), radiance: new Float32Array([1, 1, 1, 0]) };
  for (const intensity of [5, SUN_ILLUMINANCE]) {
    const sky = new Sky({
      hours: 23,
      timeScale: 0,
      night: { moonDirection: [0, 1, 0], moonPhase: 1 },
      lighting: { intensity, moon: {} },
    });
    h.engine.use(sky);
    h.frame();
    const moon = sky.moonUnderClouds.direction[3] * luminance(sky.moonUnderClouds.radiance),
      fire = share * intensity;
    assert.ok(Math.abs(fire / moon - 22.5) < 0.2, `intensity ${intensity}: fire ${fire}, moon ${moon}`);
    sky.dispose();
  }
});
