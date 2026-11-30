import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { bakeHullPanels, GRAVITY, stillWaterline } from '../../dist/seakeeping.js';
import { s175Hull, s175PanelMesh } from './s175-hull.js';
import { towedHeadSea } from './towed-head-sea.js';

const SCALE = 1 / 40;
const LENGTH = 175 * SCALE;
const BEAM = 25.4 * SCALE;
const DRAFT = 9.5 * SCALE;
const DENSITY = 1000;
const MASS = DENSITY * (24_742_000 / 1025) * SCALE ** 3;
const SPEED = 0.25 * Math.sqrt(GRAVITY * LENGTH);
// Mortola (2013), §4.2 and Figures 4.11–4.12, compares the same measurements at H/λ = 1/120.
// The tank depth remains unspecified. The comparison wavelengths satisfy the deep-water approximation.
const DEPTH = 12;
const amplitudeAt = (omega) => (Math.PI * GRAVITY) / (120 * omega ** 2);

await Physics.load();

test('S175 measured head-sea motion below resonance matches the published prediction at Froude 0.25', (context) => {
  // Fonseca and Guedes Soares, 2004, measured points reproduced by Tezdogan et al. (2016),
  // Fig. 2. Read each blue centre and the red VERES line at the same abscissa. These four
  // points cover the approaching shoulder. The heave peak and descending side stay open.
  const comparisons = [
    ['heave', 1.987, 1.048, 1.15],
    ['heave', 2.114, 1.201, 1.275],
    ['pitch', 1.991, 1.257, 1.203],
    ['pitch', 2.128, 1.278, 1.198],
  ];
  const mesh = s175Hull(SCALE);
  const nominalWaterline = (9.5 - 8.5) * SCALE;
  const waterline = stillWaterline(mesh, MASS, DENSITY);
  // The loft draft correction is 66 mm at full scale with 12 profile divisions.
  assert.ok(Math.abs(waterline - nominalWaterline) < 0.07 * SCALE, 'the loft resolves the published draft');
  for (const [axis, frequency, observed, published] of comparisons) {
    const omega = frequency * Math.sqrt(GRAVITY / LENGTH);
    const actual = towedHeadSea({
      omega,
      mesh,
      waterline,
      length: LENGTH,
      beam: BEAM,
      draft: DRAFT,
      pitchRadius: 0.24 * LENGTH,
      mass: MASS,
      speed: SPEED,
      amplitude: amplitudeAt(omega),
      depth: DEPTH,
      density: DENSITY,
    })[axis];
    const message = `${axis} at ω′=${frequency}: Margo ${actual.toFixed(3)}, measured ${observed}, VERES ${published}`;
    context.diagnostic(message);
    assert.ok(Math.abs(actual - observed) <= Math.abs(published - observed), message);
  }
});

test('S175 ITTC head-sea motions past resonance match the published PDStrip error at Froude 0.275', (context) => {
  // Schoop-Zipfel and Abdel-Maksoud, Figure 6. Each axis was read separately from
  // the PDF vector markers and the PDStrip segment at the same abscissa.
  const comparisons = [
    ['heave', 1.0569823, 0.3799941, 0.4848616],
    ['heave', 1.1747181, 0.0399936, 0.1223892],
    ['pitch', 1.0567996, 0.0193211, 0.0175352],
    ['pitch', 1.1748001, 0.0071706, 0.0090554],
  ];
  const fullSpeed = 0.275 * Math.sqrt(GRAVITY * (LENGTH / SCALE));
  const mesh = s175Hull(SCALE);
  const waterline = stillWaterline(mesh, MASS, DENSITY);
  for (const [axis, encounter, measured, published] of comparisons) {
    // Invert the head-sea encounter relation at full size, then scale the wave.
    const incident = (2 * encounter) / (1 + Math.sqrt(1 + (4 * fullSpeed * encounter) / GRAVITY));
    const omega = incident / Math.sqrt(SCALE);
    const response = towedHeadSea({
      omega,
      mesh,
      waterline,
      length: LENGTH,
      beam: BEAM,
      draft: DRAFT,
      pitchRadius: 0.24 * LENGTH,
      mass: MASS,
      speed: fullSpeed * Math.sqrt(SCALE),
      amplitude: LENGTH / 100, // ITTC test condition H/Lpp = 1/50.
      depth: DEPTH,
      density: DENSITY,
    });
    // Fig. 6 reports pitch in radians per metre of full-size wave amplitude.
    const actual = axis === 'pitch' ? (response.pitch * incident * incident) / GRAVITY : response.heave;
    const message = `${axis} at ωe=${encounter}: Margo ${actual.toFixed(6)}, measured ${measured}, PDStrip ${published}`;
    context.diagnostic(message);
    assert.ok(Math.abs(actual - measured) <= Math.abs(published - measured), message);
  }
});

test('S175 3D panels match published heave at the peak and pitch past resonance', async (context) => {
  const mesh = s175Hull(SCALE);
  const waterline = stillWaterline(mesh, MASS, DENSITY);
  const frequencies = [1.4, 2.15, 2.975, 3.4, 3.7, 4.08, 4.35, 4.65, 5, 5.2, 5.55, 5.73, 5.9];
  const maxEdge = (Math.PI * GRAVITY) / (4 * frequencies.at(-1) ** 2);
  const panelMesh = s175PanelMesh(SCALE, 4, waterline, maxEdge);
  const panels = await bakeHullPanels(panelMesh, { waterline, density: DENSITY, headings: 4, frequencies, threads: 4 });
  // Fonseca and Guedes Soares, measurements reproduced in Tezdogan et al. (2016), Fig. 2, and
  // Mortola (2013), Fig. 4.12. Use the closer published comparator for the two respective points.
  const comparisons = [
    ['heave', 2.294, 1.264, 1.45, 'VERES'],
    ['pitch', 2.3907741, 0.8119228, 0.8864556, 'Mortola'],
  ];
  for (const [axis, frequency, observed, published, model] of comparisons) {
    const omega = frequency * Math.sqrt(GRAVITY / LENGTH);
    const encounter = omega + (SPEED * omega * omega) / GRAVITY;
    assert.ok(encounter < frequencies.at(-1), 'the encounter is inside the radiation bake band');
    const actual = towedHeadSea({
      omega,
      mesh,
      waterline,
      length: LENGTH,
      beam: BEAM,
      draft: DRAFT,
      pitchRadius: 0.24 * LENGTH,
      mass: MASS,
      speed: SPEED,
      amplitude: amplitudeAt(omega),
      depth: Infinity,
      density: DENSITY,
      panels,
      rate: 120,
    })[axis];
    const message = `${axis} at ω′=${frequency}: Margo ${actual.toFixed(3)}, measured ${observed}, ${model} ${published}`;
    context.diagnostic(message);
    assert.ok(Math.abs(actual - observed) <= Math.abs(published - observed), message);
  }
});
