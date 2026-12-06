import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bendingUtilisation,
  checkSection,
  hullCollapse,
  hullElements,
  interactionEnvelope,
  plateShearStrength,
  sectionProperties,
  shearCapacity,
  ultimateMoments,
} from '../dist/hull-girder.js';

const close = (got, want, relative, label) =>
  assert.ok(
    Math.abs(got - want) <= relative * Math.abs(want),
    `${label}: ${got} differs from ${want} by more than ${relative}`,
  );

const stated = { kind: 'stated', note: 'test geometry' };

/** A square box of four panels, counter-clockwise so stiffeners (side 1) stand inward. */
function box({
  half,
  t,
  yieldStress = 287.3e6,
  young = 207e9,
  poisson = 0.3,
  stiffener,
  spacing,
  frameSpacing = 0.54,
}) {
  return {
    young,
    poisson,
    yield: yieldStress,
    frameSpacing,
    panels: [
      ['bottom', [-half, -half], [half, -half]],
      ['starboard side', [half, -half], [half, half]],
      ['deck', [half, half], [-half, half]],
      ['port side', [-half, half], [-half, -half]],
    ].map(([name, start, end]) => ({
      name,
      start,
      end,
      thickness: t,
      ...(stiffener ? { stiffener, spacing } : {}),
      source: stated,
    })),
  };
}

test('box girder elastic section modulus, first yield and full plastic moment match the closed form', () => {
  const B = 2;
  const D = 2;
  const t = 0.012;
  const sy = 235e6;
  const p = sectionProperties(box({ half: 1, t, yieldStress: sy }));
  // Four thin rectangles: two flanges B x t at +-D/2 and two webs t x D.
  const inertia = 2 * (B * t * (D / 2) ** 2 + (B * t ** 3) / 12) + 2 * ((t * D ** 3) / 12);
  close(p.area, 2 * B * t + 2 * D * t, 1e-12, 'area');
  assert.ok(Math.abs(p.neutralAxis) < 1e-12);
  close(p.inertia.vertical, inertia, 1e-12, 'inertia');
  close(p.modulus.deck, inertia / (D / 2), 1e-12, 'deck modulus at the deck mid-thickness line');
  close(p.modulus.bottom, inertia / (D / 2), 1e-12, 'bottom modulus');
  close(p.yieldMoment.vertical, (sy * inertia) / (D / 2), 1e-12, 'first yield moment');
  // Full plastic moment of the thin-walled box about its plastic axis at mid depth: sigma_y t (B D + D^2 / 2).
  close(p.plasticMoment.vertical, sy * t * (B * D + (D * D) / 2), 1e-12, 'plastic moment');
  assert.ok(Math.abs(p.plasticAxis.vertical) < 1e-9);
  close(p.inertia.horizontal, p.inertia.vertical, 1e-12, 'square box symmetry');
});

test('stiffeners add their own area and second moment, and an unsymmetric section finds its plastic axis', () => {
  const t = 0.01;
  const hw = 0.2;
  const tw = 0.01;
  const section = {
    frameSpacing: 2,
    yield: 300e6,
    panels: [
      {
        name: 'flange',
        start: [-0.5, 0],
        end: [0.5, 0],
        thickness: t,
        stiffener: { webHeight: hw, webThickness: tw },
        spacing: 0.5,
        source: stated,
      },
    ],
  };
  const p = sectionProperties(section);
  // One flat bar at z = 0 standing up from the plate top surface.
  const plate = 1 * t;
  const web = hw * tw;
  const yWeb = t / 2 + hw / 2;
  const centroid = (web * yWeb) / (plate + web);
  const inertia = (1 * t ** 3) / 12 + plate * centroid ** 2 + (tw * hw ** 3) / 12 + web * (yWeb - centroid) ** 2;
  close(p.area, plate + web, 1e-12, 'area');
  close(p.neutralAxis, centroid, 1e-12, 'neutral axis');
  close(p.inertia.vertical, inertia, 1e-12, 'inertia');
  // The plate (0.01 m^2) outweighs the web (0.002 m^2): the plastic axis lies in the plate, taken as its mid-line,
  // and Mp is the web's yield force times its lever arm from there.
  assert.ok(Math.abs(p.plasticAxis.vertical) < 1e-9);
  close(p.plasticMoment.vertical, 300e6 * web * yWeb, 1e-9, 'plastic moment');
});

test('a stocky box collapses elasto-plastically towards its full plastic moment, the same in hogging and sagging', () => {
  // Plate slenderness (b / t) sqrt(eps sigma_y / E) stays below 1 up to 8 yield strains, so no plate buckles.
  const section = box({ half: 0.36, t: 0.08, frameSpacing: 2 });
  const p = sectionProperties(section);
  const elements = hullElements(section);
  assert.ok(elements.every((e) => e.kind !== 'stiffener'));
  assert.ok(elements.every((e) => e.curve[0].stress === -287.3e6));
  const hog = hullCollapse(section, { elements, direction: 'hogging' });
  const sag = hullCollapse(section, { elements, direction: 'sagging' });
  // Elastic start: the path's slope is E times the second moment of the lumped elements (resolveGirder balance).
  const area = elements.reduce((s, e) => s + e.area, 0);
  const cy = elements.reduce((s, e) => s + e.area * e.y, 0) / area;
  const lumped = elements.reduce((s, e) => s + e.area * (e.y - cy) ** 2, 0);
  const start = hog.points[1];
  close(start.moment / start.curvature, 207e9 * lumped, 1e-9, 'elastic slope');
  // Lumping each element at its centroid drops only its own second moment: within 2 % of the exact section.
  close(lumped, p.inertia.vertical, 0.02, 'lumped inertia');
  // No buckling: the path keeps rising to the curvature cap, below and close to Mp.
  assert.equal(hog.peaked, false);
  assert.ok(hog.ultimate.moment < p.plasticMoment.vertical);
  close(hog.ultimate.moment, p.plasticMoment.vertical, 0.01, 'approaches Mp');
  close(sag.ultimate.moment, hog.ultimate.moment, 1e-9, 'hogging equals sagging');
  assert.ok(Math.abs(hog.ultimate.horizontal) < 1e-6 * hog.ultimate.moment);
});

/**
 * Held-out case, never used to tune: Nishihara (1984) box girder MST-3, 720 mm square, plating and flat-bar
 * stiffeners 3.05 mm, stiffeners 50 mm at 180 mm, frame span 540 mm; yield 287.3 MPa, E 207 GPa, nu 0.277
 * (Downes et al. 2017, Table 1). Measured ultimate moment about 5.88e8 N mm (Shi et al. 2023, Fig. 2).
 * Bound: the spread of the ISSC 2000 Committee VI.2 codes on the Dow (1991) frigate, 8.58 to 11.50 MN m against the
 * 9.64 MN m test (Olmez and Bayraktarkatal 2016, Table 4): 0.890 to 1.193 of the test.
 */
test('Nishihara MST-3 ultimate moment lies inside the ISSC benchmark spread of the test', () => {
  const section = box({
    half: 0.36,
    t: 0.00305,
    young: 207e9,
    poisson: 0.277,
    stiffener: { kind: 'flat', webHeight: 0.05, webThickness: 0.00305 },
    spacing: 0.18,
  });
  const u = ultimateMoments(section);
  const test = 5.88e5;
  const ratio = u.sagging / test;
  assert.ok(ratio >= 8.58 / 9.64 && ratio <= 11.5 / 9.64, `MST-3 Mu/Mtest = ${ratio}`);
  close(u.hogging, u.sagging, 1e-9, 'symmetric box');
  // Buckling of the compressed panel brings the peak below first yield of the plastic section.
  assert.ok(u.sagging < u.properties.plasticMoment.vertical);
  const path = hullCollapse(section, { direction: 'sagging' });
  assert.equal(path.peaked, true);
  const elements = hullElements(section);
  assert.equal(elements.filter((e) => e.kind === 'stiffener').length, 12);
  assert.equal(elements.filter((e) => e.kind === 'hard-corner').length, 8);
});

test('shear capacity is the plating projection at the Johnson-Ostenfeld shear stress, and shear lowers the bending peak', () => {
  const sy = 235e6;
  const stocky = box({ half: 0.5, t: 0.04, yieldStress: sy });
  const cap = shearCapacity(stocky);
  // Two sides of depth 1 m at the Johnson-Ostenfeld stress of a 0.54 m by 1 m field (b / a = 0.54).
  const tauY = sy / Math.sqrt(3);
  const tauE = (((5.34 + 4 * 0.54 ** 2) * Math.PI ** 2 * 207e9) / (12 * (1 - 0.09))) * (0.04 / 0.54) ** 2;
  assert.ok(tauE > tauY / 2);
  close(cap.vertical, tauY * (1 - tauY / (4 * tauE)) * 0.04 * 1 * 2, 1e-12, 'plastic shear');
  close(cap.horizontal, cap.vertical, 1e-12, 'square');
  // Slender plate: elastic shear buckling k pi^2 E / (12 (1 - nu^2)) (t / b)^2 with k = 5.34 + 4 (b / a)^2.
  const tau = plateShearStrength(0.005, 1, 1, sy, 206e9, 0.3);
  const elastic = ((9.34 * Math.PI ** 2 * 206e9) / (12 * 0.91)) * 0.005 ** 2;
  close(tau, elastic, 1e-12, 'elastic shear buckling');
  const thin = box({ half: 0.36, t: 0.00305, stiffener: { webHeight: 0.05, webThickness: 0.00305 }, spacing: 0.18 });
  const shear = shearCapacity(thin).vertical;
  const free = ultimateMoments(thin).hogging;
  const loaded = ultimateMoments(thin, { shear: { vertical: 0.6 * shear } }).hogging;
  assert.ok(loaded < free, `${loaded} under shear vs ${free}`);
  assert.throws(() => hullElements(thin, { shear: { vertical: 1.01 * shear } }), /shear capacity/);
});

test('the vertical and horizontal interaction envelope passes through the principal ultimate moments', () => {
  const section = box({ half: 0.36, t: 0.00305, stiffener: { webHeight: 0.05, webThickness: 0.00305 }, spacing: 0.18 });
  const u = ultimateMoments(section);
  const envelope = interactionEnvelope(section, { count: 8 });
  assert.equal(envelope.points.length, 8);
  close(bendingUtilisation(envelope, u.hogging, 0), 1, 1e-9, 'hogging on the envelope');
  close(bendingUtilisation(envelope, -u.sagging, 0), 1, 1e-9, 'sagging on the envelope');
  close(bendingUtilisation(envelope, 0, u.port), 1, 1e-9, 'horizontal on the envelope');
  close(bendingUtilisation(envelope, 0.5 * u.hogging, 0), 0.5, 1e-9, 'half load');
  // A diagonal demand of the vertical capacity in both axes is outside a convex envelope's chord.
  const diagonal = bendingUtilisation(envelope, u.hogging, u.port);
  assert.ok(diagonal > 1 && diagonal < 2, `diagonal ${diagonal}`);
  const check = checkSection(envelope, shearCapacity(section), {
    vertical: 0.4 * u.hogging,
    shearVertical: 0.7 * shearCapacity(section).vertical,
  });
  assert.equal(check.governing, 'shear');
  close(check.utilisation, 0.7, 1e-12, 'shear utilisation');
});

test('every panel carries its provenance', () => {
  const section = box({ half: 1, t: 0.01 });
  assert.throws(
    () =>
      sectionProperties({
        ...section,
        panels: [{ ...section.panels[0], source: undefined }, ...section.panels.slice(1)],
      }),
    /source/,
  );
  assert.throws(() => sectionProperties({ ...section, mirror: true }), /port half/);
});
