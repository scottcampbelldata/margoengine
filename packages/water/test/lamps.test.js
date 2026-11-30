import assert from 'node:assert/strict';
import test from 'node:test';
import {
  lakeSuperior,
  LampWater,
  lampRig,
} from '../dist/lamp-water.js';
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
