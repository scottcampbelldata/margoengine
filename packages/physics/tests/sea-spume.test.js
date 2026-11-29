import assert from 'node:assert/strict';
import test from 'node:test';
import { andreasSprayFlux, spumeFlux, sprayFlux } from '../dist/foam.js';

test('Andreas radius bands use the published normalization and hand off after the Gong band', () => {
  // Andreas (1998) discussion of Eq. 3.5 reports these pre-adjustment coefficients at U10 = 15 m/s.
  // Compare in r80, undoing Eq. 3.8's 3.5, with half a printed place as the coefficient error.
  for (const [radius, slope, expected, printing] of [
    [30, 1, 1.955e3, 0.5],
    [75, 2.8, 1.331e6, 500],
    [200, 8, 3.344e16, 5e12],
  ]) {
    const actual = (spumeFlux(15, radius) * radius ** slope) / 3.5;
    assert.ok(Math.abs(actual - expected) <= printing, `${radius} µm: ${actual} versus ${expected}`);
  }
  assert.ok(sprayFlux(0.08, 20) > 0);
  assert.equal(spumeFlux(25, 20), 0);
  assert.ok(spumeFlux(25, 21) > 0);
  assert.equal(spumeFlux(0, 40), 0);
  assert.equal(spumeFlux(33, 40), undefined);
  assert.equal(andreasSprayFlux(30, 501), undefined);
});

function volumeFlux(spectrum) {
  let rate = 0;
  const cells = 4096;
  const width = (500 - 2) / cells;
  for (let i = 0; i < cells; i++) {
    const r0 = 2 + (i + 0.5) * width;
    const metres = r0 * 1e-6;
    rate += (4 * Math.PI * metres ** 3 * spectrum(r0) * width) / 3;
  }
  return rate;
}

test('high-wind spume volume is consistent with independent line-scan observations at 20–30 m/s', () => {
  // Toffoli et al. (2011), Fig. 4, doi:10.1175/2011JTECHO827.1, from digitized marker centres
  // replotted by Wang et al. (2022), Fig. 7, doi:10.3389/fmars.2022.1102631. These are the three
  // laboratory means inside the published wind domain, in m³ of spray per m² of water per second.
  // Wang et al. report log-volume RMS residual 0.54 across the measured wind series (20–60 m/s).
  // Use this measured-scale yardstick, which is a pooled residual, as the comparison bound.
  const logScatter = 0.54;
  for (const [wind, observed] of [
    [20, 2.22e-7],
    [25, 5.41e-7],
    [30, 1.21e-6],
  ]) {
    const predictedTotal = volumeFlux((r0) => andreasSprayFlux(wind, r0));
    const predictedSpume = volumeFlux((r0) => {
      const r80 = 0.518 * r0 ** 0.976;
      const dR80dR0 = 0.518 * 0.976 * r0 ** -0.024;
      return spumeFlux(wind, r80) * dR80dR0;
    });
    for (const predicted of [predictedTotal, predictedSpume]) {
      const error = Math.abs(Math.log(predicted / observed));
      assert.ok(error <= logScatter, `${wind} m/s: log error ${error} exceeds measured scatter ${logScatter}`);
    }
  }
});
