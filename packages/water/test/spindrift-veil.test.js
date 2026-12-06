// KB-SPINDRIFT-VEILDISC1 (2026-11-30, the Fitzgerald film's fz001): a veil of fine spray 30 m off drew as a round,
// camera-facing Gaussian cut off at 5 percent of its peak, so it showed as a pale flat disc with a rim in front of the
// hull. A sprite now fades to zero at its rim, keeping its light, and a veil stretches along the wind by the surface
// layer's shear (Csanady 1973; Smith 1965; Garratt 1977; Powell, Vickery and Reinhold 2003).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Spindrift, spindriftProfile, spindriftVeilStretch } from '../dist/spindrift.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

test('a spray sprite meets its rim at zero and carries the light of the plain Gaussian over the disc', () => {
  assert.equal(spindriftProfile(1), 0, 'no step at the rim');
  assert.equal(spindriftProfile(1.2), 0);
  assert.ok(spindriftProfile(0.999) < 1e-3, 'it reaches the rim continuously');
  const n = 100000;
  let plain = 0,
    drawn = 0;
  for (let i = 0; i < n; i++) {
    const r = (i + 0.5) / n,
      ring = 2 * Math.PI * r * (1 / n);
    plain += Math.exp(-3 * r * r) * ring;
    drawn += spindriftProfile(r * r) * ring;
  }
  assert.ok(Math.abs(drawn / plain - 1) < 1e-3, `light kept: ${drawn / plain}`);
});

test('a veil stretches along the wind as its shear spreads it, more near the sea and in a stronger wind', () => {
  assert.equal(spindriftVeilStretch(24, 2, 0), 1, 'a newborn veil is round');
  // U10 24 m/s: Cd = (0.75 + 1.608) 1e-3 = 2.358e-3, u* = 1.165 m/s; at 2 m Gamma = 1.457 /s; at 3 s sqrt(1 + 19.1 / 3).
  const cd = (0.75 + 0.067 * 24) * 1e-3,
    shear = (Math.sqrt(cd) * 24) / 0.8;
  assert.ok(Math.abs(spindriftVeilStretch(24, 2, 3) - Math.sqrt(1 + (shear * 3) ** 2 / 3)) < 1e-12);
  assert.ok(spindriftVeilStretch(24, 2, 3) > 2.5, 'three seconds into a gale a veil is over 2.5 times as long as wide');
  assert.ok(spindriftVeilStretch(24, 1, 3) > spindriftVeilStretch(24, 4, 3), 'the shear is strongest near the sea');
  assert.equal(spindriftVeilStretch(24, 0.2, 3), spindriftVeilStretch(24, 1, 3), 'the height is floored at 1 m');
  assert.ok(spindriftVeilStretch(40, 2, 3) > spindriftVeilStretch(24, 2, 3));
  // The drag coefficient saturates at 2.5e-3 past about 26 m/s.
  assert.ok(
    Math.abs(spindriftVeilStretch(50, 2, 1) - Math.sqrt(1 + ((Math.sqrt(2.5e-3) * 50) / 0.8) ** 2 / 3)) < 1e-12,
  );
});

test('the spray shader draws the zero-rim profile and the wind-stretched veil', () => {
  const h = optionalGPU(),
    codes = [],
    device = h.context.device,
    create = device.createShaderModule;
  device.createShaderModule = (d) => (codes.push(d.code), create.call(device, d));
  const k = (2 * Math.PI) / 40;
  const sea = {
    waveComponents(t, out) {
      out.set([-k, 0, 0.12 / k, 0.4 - Math.sqrt(9.81 * k) * t]);
      return 1;
    },
  };
  const spray = new Spindrift({ sea, wind: { speed: 28, direction: [-1, 0] } });
  h.engine.use(spray);
  h.frame();
  const code = codes.find((c) => c.includes('fn drop(ii:u32)'));
  assert.ok(code, 'the spray module was built');
  assert.ok(code.includes('(exp(-3.0*r2)-0.049787068)*1.1866'), 'the fragment fades to zero at the rim');
  assert.ok(!/let a=i\.alpha\*exp\(-3\.0\*r2\);/.test(code), 'not the Gaussian cut at the rim');
  assert.ok(code.includes('o.age=age'), 'the drop carries its age to the vertex stage');
  assert.ok(code.includes('let stretch=sqrt(1.0+shear*shear*p.age*p.age/3.0)'), 'the veil stretches by its shear');
  spray.dispose();
});
