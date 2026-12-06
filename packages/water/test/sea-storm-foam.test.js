// KB-SEA13-SLABS1 and KB-SEA13-SPRAYCREST1 (the Fitzgerald storm sea, SEA-13): a storm's whitewater drew as matte white
// slabs over whole wave faces. Three causes, each held here:
// 1. `whitecaps` 1 covered 25% of the sea, 3.3 times the most whitecap cover measured (Callaghan et al. 2008 at 23 m/s,
//    7.6%); an amount is now a share of that most.
// 2. The roller was every point whose slope sum passed the threshold, a window that widens with the crest's excess to
//    whole faces; it is now the first SEA_ROLLER_TIME of a breaking crest's foam, a tenth of the residual's decay time
//    (Monahan and Lu 1990: stage A cover about a tenth of stage B's), a band on the forward face.
// 3. Spindrift broke at its own mix(0.42, 0.16, whitecaps), not Water's calibrated threshold, so spray left crests Water
//    drew dark. It now breaks on whitecapThreshold.
// The foam layer's thickness and see-through edges are shader terms checked on the GPU (sea-whitewater.browser.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SEA_FOAM_DECAY,
  SEA_ROLLER_TIME,
  WHITECAP_MOST_COVER,
  Water,
  seaFoamState,
  whitecapThreshold,
} from '../dist/index.js';
import { whitecapCoverage } from '../dist/sea-state.js';
import { Spindrift } from '../dist/spindrift.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const G = 9.81;
const seaOf = (rows) => ({
  waveComponents(t, out) {
    rows.forEach(([kx, kz, a, phase], n) => out.set([kx, kz, a, phase - Math.sqrt(G * Math.hypot(kx, kz)) * t], n * 4));
    return rows.length;
  },
});
// The steep short-crested storm sea of sea-whitewater.browser.mjs.
const STORM = [];
for (let i = 0; i < 32; i++) {
  const length = 20 + (i % 8) * 10,
    k = (2 * Math.PI) / length,
    angle = Math.PI + ((Math.floor(i / 8) - 1.5) / 1.5) * (Math.PI / 6);
  STORM.push([k * Math.cos(angle), k * Math.sin(angle), (0.1 - 0.008 * (i % 8)) / k, (i * 2.399) % (2 * Math.PI)]);
}

test('whitecaps 1 covers the most whitecap cover measured, never more', () => {
  // Callaghan, de Leeuw, Cohen and O'Dowd 2008 at the top of their fit: 4.82e-6 (23.09 + 1.98)^3.
  assert.ok(Math.abs(WHITECAP_MOST_COVER - 4.82e-6 * (23.09 + 1.98) ** 3) < 1e-12);
  assert.ok(WHITECAP_MOST_COVER > 0.07 && WHITECAP_MOST_COVER < 0.08);
  assert.equal(whitecapCoverage(40), WHITECAP_MOST_COVER, 'held beyond the fit');
  const rig = optionalGPU();
  const water = Water.attach(rig.engine, { segments: 4, wind: 30 });
  // The wind's own foam at 30 m/s is the most cover; a hand amount of 1 must be the same threshold, not 3.3 times it.
  const wind = water.values[132];
  water.setWhitecaps(1);
  assert.equal(water.values[132], wind, `whitecaps 1 threshold ${water.values[132]} against a 30 m/s wind's ${wind}`);
  assert.equal(water.values[130], 1);
  water.setWhitecaps(null);
  assert.equal(water.values[130], 1, 'the wind at the top of the fit is amount 1');
  water.dispose();
});

test('the roller is a band of the first SEA_ROLLER_TIME of the foam, on the forward face', () => {
  assert.ok(Math.abs(SEA_ROLLER_TIME - 0.1 * SEA_FOAM_DECAY) < 1e-12);
  // One steep 80 m wave: the share of a wavelength the roller covers is its time over the period, however far past the
  // threshold the crest stands; it was every point the slope sum passed the threshold at, half the wave at ak 0.3.
  const k = (2 * Math.PI) / 80,
    omega = Math.sqrt(G * k),
    rows = new Float64Array([-k, 0, 0.3 / k, 0.7]);
  let on = 0;
  const n = 4000;
  for (let i = 0; i < n; i++) {
    const s = seaFoamState(rows, 1, (i / n) * 80, 0);
    on += s.roller;
    if (s.roller > 0) {
      // Between the breaking read, 0.4 rad ahead of the crest, and the crest top.
      const ahead = 0.4 - omega * s.since;
      assert.ok(ahead > -0.4 && ahead <= 0.4 + 1e-9, `roller ${ahead} rad ahead of the crest`);
    }
  }
  const share = on / n,
    expected = (omega * SEA_ROLLER_TIME) / (2 * Math.PI);
  assert.ok(Math.abs(share - expected) < 0.01, `roller share ${share} of the wave against ${expected}`);
  // Monahan and Lu 1990: stage A cover about a tenth of stage B's. Stage B here: residual exp(-age / decay) after it.
  let a = 0,
    b = 0;
  for (let i = 0; i < n; i++) {
    const s = seaFoamState(rows, 1, (i / n) * 80, 0);
    a += s.roller;
    b += (1 - s.roller) * s.residual;
  }
  assert.ok(a / b > 0.04 && a / b < 0.25, `stage A to stage B ${a / b}`);
});

test("Spindrift breaks on Water's calibrated threshold", () => {
  const rows = new Float64Array(STORM.length * 4);
  seaOf(STORM).waveComponents(0, rows);
  let variance = 0.025 ** 2;
  for (const [kx, kz, a] of STORM) variance += 0.56 * (a * Math.hypot(kx, kz)) ** 2;
  const sd = Math.sqrt(variance);
  // The threshold grows as the cover asked for falls, and 0 breaks nothing.
  assert.ok(whitecapThreshold(rows, STORM.length, 1) < whitecapThreshold(rows, STORM.length, 0.3));
  assert.equal(whitecapThreshold(rows, STORM.length, 0), Infinity);
  assert.ok(whitecapThreshold(rows, STORM.length, 1) / sd > 1.5, 'a few percent of the sea, not a quarter');
  // A single steep wave (ak 0.3) never passes Water's threshold (its slope sum peaks at 1.9 standard deviations), so
  // Water draws no caps on it and Spindrift must throw no spray; at mix(0.42, 0.16, 0.9) = 0.186 it threw spray off every crest.
  const k = (2 * Math.PI) / 60;
  const lone = new Spindrift({
    sea: seaOf([[-k, 0, 0.3 / k, 0]]),
    wind: { speed: 28, direction: [-1, 0] },
    whitecaps: 0.9,
  });
  const storm = new Spindrift({ sea: seaOf(STORM), wind: { speed: 28, direction: [-1, 0] }, whitecaps: 0.9 });
  let loneDrops = 0,
    stormDrops = 0;
  for (const t of [3, 7.5, 12.25, 20]) {
    lone.setTime(t);
    storm.setTime(t);
    for (let i = 0; i < lone.instances; i++) {
      if (lone.drop(i, [0, 10, 0])) loneDrops++;
      if (storm.drop(i, [0, 10, 0])) stormDrops++;
    }
  }
  assert.equal(loneDrops, 0, 'spray off a wave Water draws unbroken');
  assert.ok(stormDrops > 0, "the storm sea's breaking crests throw spray");
});
