// The colour of a plume from its load (FIRE-03, optics.ts): soot after Bond and Bergstrom (2006), dust after Di Biagio
// et al. (2019, Table 6's iron-oxide fit), mixed by extinction and seen through Hapke's (1981) diffusive reflectance.
// The dust fit is checked on two of Di Biagio et al.'s own samples (Table 5): Bodele's pale dust (0.7 percent iron
// oxide) and Niger's red dust (5.8 percent), the ends of their range.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BURST_DUST_YIELD,
  burstDust,
  PLUME_WAVELENGTHS,
  plumeAlbedo,
  plumeScattering,
  TNT_SOOT_YIELD,
} from '../dist/plume.js';

test('the channels are 660, 520 and 470 nm, and TNT leaves 0.193 of its mass as soot (Ornellas 1982)', () => {
  assert.deepEqual([...PLUME_WAVELENGTHS], [660, 520, 470]);
  // 3.65 mol of carbon (12.011 g/mol) a mole of TNT (227.13 g/mol).
  assert.ok(Math.abs(TNT_SOOT_YIELD - (3.65 * 12.011) / 227.13) < 1e-3);
});

test("soot alone scatters a quarter of what it takes out and reflects Hapke's 0.072: black smoke", () => {
  const w = plumeScattering({ soot: 1, dust: 0 });
  for (const c of w) assert.ok(Math.abs(c - 0.25) < 1e-12);
  const g = Math.sqrt(0.75);
  for (const c of plumeAlbedo({ soot: 1, dust: 0 })) assert.ok(Math.abs(c - (1 - g) / (1 + g)) < 1e-12);
});

test("dust's albedo at Bodele's 0.7 percent iron oxide is Table 5's 0.99 at 660 nm and 0.98 at 470 nm", () => {
  const [red, , blue] = plumeScattering({ soot: 0, dust: 1, ironOxide: 0.7 });
  assert.ok(Math.abs(red - 0.99) <= 0.005, `660 nm ${red}`);
  // The fit reads 0.973, 0.007 under the table's 0.98: within one unit of the table's last digit (it gives two places).
  assert.ok(Math.abs(blue - 0.98) <= 0.01, `470 nm ${blue}`);
});

test("Niger's red dust (5.8 percent): 0.92 at 660 nm as measured; the linear fit reads 470 nm 0.07 low (recorded)", () => {
  const [red, , blue] = plumeScattering({ soot: 0, dust: 1, ironOxide: 5.8 });
  assert.ok(Math.abs(red - 0.92) <= 0.005, `660 nm ${red}`);
  // Table 5 gives 0.85; the fit across all 19 samples gives 1 - 0.038 x 5.8 = 0.78 (docs/limits.md, Plumes).
  assert.ok(Math.abs(blue - (1 - 0.038 * 5.8)) < 1e-12);
  assert.ok(blue < 0.85 && 0.85 - blue < 0.075, `470 nm ${blue}`);
});

test('more dust lightens the cloud, and red dust leaves it warmer: red above green above blue', () => {
  let last = 0;
  for (const dust of [0, 1e3, 1e4, 1e5, 1e6]) {
    const [r, g, b] = plumeAlbedo({ soot: 1e4, dust, ironOxide: 3 });
    assert.ok(r >= last, `${dust} kg of dust`);
    if (dust > 0) assert.ok(r > g && g > b, `${dust} kg: ${r} ${g} ${b}`);
    last = r;
  }
  // White dust alone is a white cloud.
  for (const c of plumeAlbedo({ soot: 0, dust: 1 })) assert.equal(c, 1);
});

test('a load it cannot use is refused, naming the fix', () => {
  for (const load of [{ soot: 0, dust: 0 }, { soot: -1, dust: 1 }, { soot: 1, dust: Number.NaN }, null])
    assert.throws(() => plumeAlbedo(load), /soot and dust in kilograms.*errors#plumes/);
  assert.throws(() => plumeAlbedo({ soot: 1, dust: 1, ironOxide: 25 }), /ironOxide.*0 to 20/);
});

test("a burst lofts NRC 1985's 0.3 kg of dust a kg of yield, and a TNT burst's cloud is near black", () => {
  assert.equal(BURST_DUST_YIELD, 0.3);
  assert.equal(burstDust(1000), 300);
  assert.equal(burstDust(0), 0);
  // Fauld's 4,000 t store with all its soot (KB-SCENES-FAULDSTILLS1): 33,000 t of dust (1 percent of the crater's mass,
  // a model choice) drew the column grey-brown, albedo 0.39; the measured lofting gives under 0.11 in every channel.
  const tnt = 4e6,
    albedo = plumeAlbedo({ soot: TNT_SOOT_YIELD * tnt, dust: burstDust(tnt), ironOxide: 3 });
  for (const c of albedo) assert.ok(c > 0.072 && c < 0.11, `albedo ${albedo}`);
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => burstDust(bad), /kilograms of TNT equivalent.*errors#plumes/);
});
