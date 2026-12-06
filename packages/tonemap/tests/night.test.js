import test from 'node:test';
import assert from 'node:assert/strict';
import { NightVision, nightColor, mesopicWeight, scotopicLuminance, acuity, SCOTOPIC_WHITE } from '../dist/night.js';
import { Tonemap } from '../dist/index.js';
import { gpuHarness } from '../../../tests/support/postfx-gpu.js';

// A known scene: ColorChecker patches (sRGB 8-bit, the usual published D65 renderings), as scene-linear colour.
const PATCHES = [
  [115, 82, 68],
  [194, 150, 130],
  [98, 122, 157],
  [87, 108, 67],
  [133, 128, 177],
  [103, 189, 170],
  [214, 126, 44],
  [80, 91, 166],
  [193, 90, 99],
  [94, 60, 108],
  [157, 188, 64],
  [224, 163, 46],
  [56, 61, 150],
  [70, 148, 73],
  [175, 54, 60],
  [231, 199, 31],
  [187, 86, 149],
  [8, 133, 161],
  [243, 243, 242],
  [200, 200, 200],
  [160, 160, 160],
  [122, 122, 121],
  [85, 85, 85],
  [52, 52, 52],
].map((c) =>
  c.map((v) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }),
);
const Y = (c) => 0.2126729 * c[0] + 0.7151522 * c[1] + 0.072175 * c[2];
const sat = (c) => {
  const hi = Math.max(...c),
    lo = Math.min(...c);
  return hi > 0 ? (hi - lo) / hi : 0;
};
const spread = (v) => {
  const m = v.reduce((a, b) => a + b) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};

test('rod saturation, scotopic luminance and acuity follow their papers', () => {
  assert.equal(mesopicWeight(0.005), 0);
  assert.equal(mesopicWeight(10), 1);
  assert.ok(Math.abs(mesopicWeight(10 ** -0.7) - 0.5) < 1e-12, 'the mesopic midpoint is at log10 Y = -0.7');
  // D65 white keeps its luminance through k V
  assert.ok(Math.abs(SCOTOPIC_WHITE * scotopicLuminance(0.95047, 1, 1.08883) - 1) < 1e-12);
  // Shaler: about 50 cycles/degree in daylight, about 2 near the limit of vision (Larson et al. 1997)
  assert.ok(acuity(1e4) > 48 && acuity(1e4) < 53);
  assert.ok(acuity(1e-4) > 1 && acuity(1e-4) < 3);
});

test('a day picture is exactly unchanged, shadows included', () => {
  for (const c of PATCHES)
    for (const k of [1, 1e-2, 1e-4]) {
      const x = c.map((v) => v * k);
      assert.deepEqual(nightColor(x, 1e4, 0.6), x);
    }
});

test('a moonlit scene: the luminance and saturation histograms go to rod vision', () => {
  // The Fitzgerald's night: scene value 1 is 0.04 cd/m2, exposed +3 stops (adaptation 9e-4 cd/m2, fully scotopic).
  const before = PATCHES.map((c) => c.map((v) => v * 0.05)),
    after = before.map((c) => nightColor(c, 0.04, 3));
  const sBefore = before.map(sat),
    sAfter = after.map(sat);
  // Saturation: every patch, red, green or grey, takes the one blue of (0.25, 0.25): one value, none of the old spread.
  assert.ok(spread(sBefore) > 0.2, `the chart spans saturations (${spread(sBefore).toFixed(3)})`);
  assert.ok(spread(sAfter) < 1e-6, `rod vision has one hue and saturation (${spread(sAfter)})`);
  // (0.25, 0.25) in linear Rec.709 is about [0.55, 0.92, 1.53] per unit Y: HSV saturation 0.641.
  assert.ok(
    Math.abs(sAfter[0] - 0.641) < 0.002,
    `the night blue is Jensen et al.'s (0.25, 0.25) (${sAfter[0].toFixed(3)})`,
  );
  const blueOf = after[0];
  assert.ok(blueOf[2] > blueOf[1] && blueOf[1] > blueOf[0], 'the tint is blue');
  // Luminance: the Purkinje shift. Red (patch 15) darkens and blue (patch 13) brightens relative to each other.
  const red = 14,
    blue = 12;
  const ratioBefore = Y(before[blue]) / Y(before[red]),
    ratioAfter = Y(after[blue]) / Y(after[red]);
  assert.ok(ratioAfter > 1.8 * ratioBefore, `blue over red ${ratioBefore.toFixed(2)} -> ${ratioAfter.toFixed(2)}`);
  // The greys keep their luminance (k V = Y for a white field), so the histogram's grey scale holds.
  for (const i of [18, 21, 23]) assert.ok(Math.abs(Y(after[i]) / Y(before[i]) - 1) < 0.02, `grey ${i}`);
  // The histogram's luminance order of the greys and the overall mean change by under a quarter.
  const mean = (a) => a.reduce((s, c) => s + Y(c), 0) / a.length;
  assert.ok(Math.abs(mean(after) / mean(before) - 1) < 0.25);
});

test('a lamp bright enough for cones keeps part of its colour in the night', () => {
  const lamp = [40, 20, 6], // 0.04 cd/m2 per unit: about 1 cd/m2, mesopic
    seen = nightColor(lamp, 0.04, 3);
  assert.ok(
    sat(seen) > 0.3 && sat(seen) < sat(lamp),
    `mesopic lamp saturation ${sat(seen).toFixed(2)} of ${sat(lamp).toFixed(2)}`,
  );
  assert.ok(seen[0] > seen[2], 'it stays warm');
  const bright = [4000, 2000, 600];
  assert.deepEqual(nightColor(bright, 0.04, 3), bright, 'a photopic lamp is left as it is');
});

test('NightVision patches both Tonemap shaders before the curve and checks its options', () => {
  const night = new NightVision({ luminance: 0.04, fov: () => 54 });
  const sdr = night.patch('@fragment fn f(){\n  var color:vec3f;\n}', 5);
  assert.ok(sdr.includes('hdr=nightVision5(hdr,vec2i(pos.xy));\n  var color:vec3f;'));
  assert.equal((night.patch(sdr, 6).match(/fn log10\(/g) ?? []).length, 1, 'one log10 helper for two extensions');
  const v = night.values();
  assert.deepEqual(
    [...v.slice(0, 6)].map((x) => +x.toFixed(4)),
    [0.04, 0.25, 0.25, 1, 54, 0.1],
  );
  assert.throws(() => new NightVision({ luminance: 0 }), RangeError);
  assert.throws(() => new NightVision({ blue: [0.25] }), TypeError);
  assert.throws(() => new NightVision({ acuity: 'yes' }), TypeError);
  const h = gpuHarness();
  Tonemap.attach(h.engine, { extensions: [night] });
  h.frame();
  const code = h.pipelines.filter((p) => p.fragment?.module.code.includes('fn nightVision')).at(-1)?.fragment
    .module.code;
  assert.ok(code?.includes('var<uniform> night'), 'the Tonemap compiles the night shader with its uniform');
});
