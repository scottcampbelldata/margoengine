import assert from 'node:assert/strict';
import test from 'node:test';
import { lakeSuperior, LampWater, lampRig, clearTropicalWater } from '../dist/lamp-water.js';
import { attenuation, forandFor, forandPhase, waterPhase, PURE_WATER_ABSORPTION } from '../dist/lamp-water.js';
import { TurbidVolume } from '../dist/turbid-volume.js';
import { MarineSnow } from '../dist/marine-snow.js';

const sphere = (f) => {
  // Integral over the sphere in log angle (the forward peak), and the share past 90 degrees.
  let total = 0,
    back = 0;
  const n = 200000,
    a = Math.log(1e-10),
    b = Math.log(Math.PI);
  for (let i = 0; i < n; i++) {
    const psi = Math.exp(a + ((i + 0.5) * (b - a)) / n),
      w = f(psi) * 2 * Math.PI * Math.sin(psi) * psi * ((b - a) / n);
    total += w;
    if (psi > Math.PI / 2) back += w;
  }
  return { total, back };
};

test('Fournier-Forand solved for a backscatter fraction integrates to 1 with that fraction (Mobley et al. 2002)', () => {
  for (const fraction of [0.01, 0.0183, lakeSuperior.backscatterFraction, 0.05]) {
    const p = forandFor(fraction),
      { total, back } = sphere((psi) => forandPhase(p, psi));
    assert.ok(Math.abs(total - 1) < 2e-3, `B ${fraction}: integral ${total}`);
    assert.ok(Math.abs(back - fraction) < 2e-4 * Math.max(1, fraction / 0.0183), `B ${fraction}: back ${back}`);
  }
  // Petzold's average particles: n 1.10, mu 3.5835 (Mobley's Ocean Optics Web Book).
  assert.ok(Math.abs(forandFor(0.0183).mu - 3.5835) < 2e-3);
  // Morel's water phase is smooth: midpoint rule in angle, 20,000 bins with an edge at 90 degrees.
  const w = { total: 0, back: 0 };
  for (let i = 0; i < 20000; i++) {
    const psi = ((i + 0.5) * Math.PI) / 20000,
      part = waterPhase(psi) * 2 * Math.PI * Math.sin(psi) * (Math.PI / 20000);
    w.total += part;
    if (i >= 10000) w.back += part;
  }
  assert.ok(Math.abs(w.total - 1) < 1e-6);
  assert.ok(Math.abs(w.back - 0.5) < 1e-6);
});

test('Lake Superior coefficients come from Mouw et al. 2017 Table 2 and Pope and Fry 1997', () => {
  assert.deepEqual(PURE_WATER_ABSORPTION, [0.2644, 0.0565, 0.01011]);
  const c = attenuation(lakeSuperior);
  // c_nw(444) 0.680 plus water at 465 nm: the blue channel's total attenuation is within the measured mean's reach.
  assert.ok(c[2] > 0.6 && c[2] < 0.7, `blue c ${c[2]}`);
  // Green carries farthest; over a 10 m lamp path red is gone before green.
  assert.ok(c[1] < c[0] && c[1] < c[2]);
  assert.ok(Math.exp(-10 * c[0]) < 0.3 * Math.exp(-10 * c[1]));
  assert.ok(Math.abs(lakeSuperior.backscatterFraction - 0.0129 / 0.511) < 1e-12);
});

test('clear tropical presets share optical coefficients and keep blue light travelling farthest', async () => {
  const { clearTropicalUnderwater } = await import('../dist/underwater.js');
  const chlorophyll = 0.022;
  const particle550 = 0.416 * chlorophyll ** 0.766;
  assert.ok(Math.abs(clearTropicalWater.particleScattering[1] - particle550) < 1e-9);
  assert.ok(
    Math.abs(clearTropicalWater.backscatterFraction - (0.002 + 0.01 * (0.5 - 0.25 * Math.log10(chlorophyll)))) < 1e-9,
  );
  assert.deepEqual(clearTropicalUnderwater.absorption, clearTropicalWater.absorption);
  const [r, g, b] = attenuation(clearTropicalWater);
  for (const [i, coefficient] of [r, g, b].entries())
    assert.ok(
      Math.abs(coefficient - clearTropicalUnderwater.absorption[i] - clearTropicalUnderwater.scattering[i]) < 1e-12,
    );
  assert.ok(r > 0.28 && r < 0.3 && g > 0.08 && g < 0.09 && b > 0.04 && b < 0.05);
  assert.ok(Math.exp(-b * 20) > 0.4);
  assert.ok(Math.exp(-r * 20) < 0.004);
  const lamp = new LampWater({ water: clearTropicalWater });
  assert.equal(lamp.options.water, clearTropicalWater);
});

test('a TurbidVolume column has the optical depth of its tracer column, exactly', () => {
  const cells = [4, 6, 5],
    v = new TurbidVolume({ min: [-2, -165, -1], max: [2, -159, 4], cells });
  const mass = new Float32Array(4 * 6 * 5);
  for (let i = 0; i < mass.length; i++) mass[i] = 0.01 * ((i * 7919) % 13);
  v.set(mass);
  for (let ix = 0; ix < 4; ix++)
    for (let iz = 0; iz < 5; iz++) {
      const x = -2 + ix + 0.5,
        z = -1 + iz + 0.5;
      let column = 0;
      for (let iy = 0; iy < 6; iy++) column += mass[ix + 4 * (iy + 6 * iz)] * 1;
      // 2 midpoint samples per cell: each lies on one linear piece of the trilinear sample.
      const tau = v.opticalDepth([x, -165, z], [0, 1, 0], 6, 12);
      const k = v.options.absorption.map((a, i) => a + v.options.scattering[i]);
      for (let ch = 0; ch < 3; ch++) assert.ok(Math.abs(tau[ch] - k[ch] * column) < 1e-9 * k[ch] * (1 + column));
    }
  assert.equal(v.sample(9, 9, 9), 0);
  assert.throws(() => v.set(new Float32Array(3)), RangeError);
  assert.throws(() => new TurbidVolume({ min: [0, 0, 0], max: [0, 1, 1], cells: [1, 1, 1] }), RangeError);
});

test('marine snow flakes are a pure function of time: seeking equals playing, and they sink and drift', () => {
  const snow = new MarineSnow({ current: [0.02, -0.01] });
  const at = (t) => snow.flake(1, [3, -1200, -7], t);
  let played;
  for (let frame = 0; frame <= 240; frame++) played = at(frame / 24);
  assert.deepEqual(at(10), played);
  const a = at(0),
    b = at(3600);
  const layer = snow.layers[1],
    s = snow.cellSize(layer);
  assert.ok(Math.abs(a[1] - b[1] - (layer.sinking / 86400) * 3600) < 0.35 * s * 2);
  assert.ok(Math.abs(b[0] - a[0] - 72) < 0.35 * s * 2);
  // A flake stays inside its cell while it sways.
  for (let t = 0; t < 30; t += 0.37) {
    const p = snow.flake(0, [5, 6, 7], t),
      layer0 = snow.layers[0],
      size = snow.cellSize(layer0),
      shift = [0.02 * t, (-layer0.sinking / 86400) * t, -0.01 * t];
    [5, 6, 7].forEach((cell, i) => {
      const local = (p[i] - shift[i]) / size - cell;
      assert.ok(local > 0.04 && local < 0.96, `axis ${i}: ${local}`);
    });
  }
});

test('LampWater checks its options, and lampRig places two toed-in lamps across the camera', () => {
  assert.throws(() => new LampWater({ steps: 0 }), RangeError);
  assert.throws(() => new LampWater({ lamps: [{ position: [0, 0, 0], intensity: -1 }] }), RangeError);
  assert.throws(() => new LampWater({ lamps: [{ position: [0, 0, 0], intensity: 1, cone: [50, 40] }] }), RangeError);
  assert.throws(() => new LampWater({ volume: {} }), RangeError);
  assert.throws(() => new LampWater({ water: { ...lakeSuperior, backscatterFraction: 0.5 } }), RangeError);
  new LampWater({ lamps: lampRig([0, -158, 0], [0, 0, -1]), snow: new MarineSnow() });
  const [left, right] = lampRig([0, -158, 0], [0, 0, -1], [0, 1, 0], { separation: 2, toe: 10 });
  assert.ok(Math.abs(left.position[0] + 1) < 1e-12 && Math.abs(right.position[0] - 1) < 1e-12);
  assert.ok(left.direction[0] > 0 && right.direction[0] < 0, 'both toe in toward the axis');
  assert.ok(Math.abs(Math.acos(-left.direction[2]) - (10 * Math.PI) / 180) < 1e-12);
});

test('offshore deep Lake Superior is built from Hawley 2000 and sits at the clear end of Mouw et al. 2017', async () => {
  const { lakeSuperiorOffshore, OFFSHORE_CDOM_441, CHANNEL_WAVELENGTHS } = await import('../dist/lamp-water.js');
  const c = attenuation(lakeSuperiorOffshore);
  assert.deepEqual(CHANNEL_WAVELENGTHS, [610, 550, 465]);
  // Non-water attenuation at 441 nm (particles back along their slopes, plus CDOM) against the mid-depth minimum
  // measured, 0.1133 per metre.
  const ap441 =
      (lakeSuperiorOffshore.absorption[2] - PURE_WATER_ABSORPTION[2] - OFFSHORE_CDOM_441 * Math.exp(-0.014 * 24)) *
      Math.exp(0.0123 * 24),
    bp441 = lakeSuperiorOffshore.particleScattering[2] * (465 / 441),
    cnw = ap441 + bp441 + OFFSHORE_CDOM_441;
  assert.ok(Math.abs(cnw - 0.1133) < 0.002, `c_nw(441) ${cnw}`);
  // Green and blue carry about 9 m per attenuation length, over four times the lake-wide mean's; red is gone first.
  assert.ok(c[1] > 0.1 && c[1] < 0.12 && c[2] > 0.1 && c[2] < 0.12, `offshore c ${c}`);
  assert.ok(c[0] > 2.5 * c[1]);
  assert.ok(attenuation(lakeSuperior)[1] > 4 * c[1]);
  assert.equal(lakeSuperiorOffshore.backscatterFraction, lakeSuperior.backscatterFraction);
});

test('meterExposure keys a lamp-lit grey card to mid grey through the water, in closed form', async () => {
  const { meterExposure, lakeSuperiorOffshore } = await import('../dist/lamp-water.js');
  const c = attenuation(lakeSuperiorOffshore);
  // One omnidirectional lamp at the camera, the card 6 m ahead: L = albedo / pi * I * colour * exp(-2 c D) / D^2.
  const lamp = { position: [0, 0, 0], intensity: 500, color: [1, 0.9, 0.7] };
  const L = [0, 1, 2].map((k) => ((0.18 / Math.PI) * 500 * lamp.color[k] * Math.exp(-2 * c[k] * 6)) / 36);
  const expected = 0.18 / (0.2126 * L[0] + 0.7152 * L[1] + 0.0722 * L[2]);
  const got = meterExposure([lamp], [0, 0, 0], [0, 0, -1], { distance: 6 });
  assert.ok(Math.abs(got - expected) < 1e-12 * expected, `${got} against ${expected}`);
  // Lamp power cancels: ten times the lamp is a tenth of the exposure, so the picture is the same.
  assert.ok(
    Math.abs(meterExposure([{ ...lamp, intensity: 5000 }], [0, 0, 0], [0, 0, -1], { distance: 6 }) * 10 - got) <
      1e-12 * got,
  );
  // Metering the veil as well sees more light, so it gives less exposure.
  const rig = lampRig([0, 0, 0], [0, 0, -1]);
  assert.ok(meterExposure(rig, [0, 0, 0], [0, 0, -1], { veil: true }) < meterExposure(rig, [0, 0, 0], [0, 0, -1]));
  // A lamp aimed away lights nothing: no exposure exists.
  assert.throws(
    () =>
      meterExposure(
        [{ position: [0, 0, 0], intensity: 1, direction: [0, 0, 1], cone: [10, 20] }],
        [0, 0, 0],
        [0, 0, -1],
      ),
    RangeError,
  );
  assert.throws(() => meterExposure(rig, [0, 0, 0], [0, 0, -1], { distance: 0 }), RangeError);
  assert.throws(() => new LampWater({ exposure: -1 }), RangeError);
});

test('lampRig spreads its lamps 2 m by default, the width of the CURV-III frame', () => {
  const [left, right] = lampRig([0, -158, 0], [0, 0, -1]);
  assert.ok(Math.abs(right.position[0] - left.position[0] - 2) < 1e-12);
});
