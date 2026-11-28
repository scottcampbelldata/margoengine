// The explosive source (FIRE-05): a charge's energy, Gurney metal speeds against Kennedy's equations and measurements, and
// the air share of a buried charge against measured blasts.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  airborneFraction,
  chargeEnergy,
  energyBudget,
  EXPLOSIVES,
  freeAirEquivalent,
  GURNEY_FRACTION,
  gurneyVelocity,
  metalSpeed,
  SONDER_CRATER_LAW,
  scaledCraterRadius,
  scaledDepth,
  MECHANICAL_SHARE,
  SEISMIC_COUPLING,
  TNT_JOULES_PER_KG,
  tntEquivalent,
} from '../dist/explosive.js';

/** A coded input error of the explosive entry: code `unsupported` and the help link. */
const coded = (error) => error?.code === 'unsupported' && error.message.includes('margoengine.com/errors#explosives');

const close = (actual, expected, relative, what) =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected), `${what}: ${actual} against ${expected}`);

test("Gurney's equations take Kennedy's closed forms, and the asymmetric sandwich reduces to the others", () => {
  const g = 2400;
  close(metalSpeed(g, 'cylinder', 1), g / Math.sqrt(1.5), 1e-12, 'cylinder at M/C 1');
  close(metalSpeed(g, 'sphere', 1), g / Math.sqrt(1.6), 1e-12, 'sphere at M/C 1');
  close(metalSpeed(g, 'flatSandwich', 1), g / Math.sqrt(4 / 3), 1e-12, 'flat sandwich at M/C 1');
  close(metalSpeed(g, 'openFacedSandwich', 1), g / Math.sqrt(28 / 12 + 1), 1e-12, 'open-faced sandwich at M/C 1');
  for (const m of [0.21, 0.7, 2.5, 10]) {
    // No tamper: the asymmetric sandwich is the open-faced one (Kennedy eq 9 with N/C = 0).
    close(metalSpeed(g, 'asymmetricSandwich', m, 0), metalSpeed(g, 'openFacedSandwich', m), 1e-12, `no tamper at ${m}`);
    // A tamper equal to the plate: a symmetric sandwich of twice the metal.
    if (m >= 0.4)
      close(
        metalSpeed(g, 'asymmetricSandwich', m / 2, m / 2),
        metalSpeed(g, 'flatSandwich', m),
        1e-12,
        `equal tamper at ${m}`,
      );
    // More metal goes slower, in every geometry.
    for (const shape of ['cylinder', 'sphere', 'flatSandwich', 'openFacedSandwich'])
      assert.ok(metalSpeed(g, shape, m * 0.99) > metalSpeed(g, shape, m), `${shape} slows with metal at ${m}`);
  }
});

test("the Gurney velocity from the heat of detonation is within Kennedy's 10 % of each measured one but nitromethane's", () => {
  for (const [key, explosive] of Object.entries(EXPLOSIVES)) {
    const estimated = gurneyVelocity({ name: explosive.name, heatOfDetonation: explosive.heatOfDetonation });
    const error = Math.abs(estimated - explosive.gurney) / explosive.gurney;
    // Kennedy's Table 2: E / dHd lies in 0.61 to 0.76 for all but nitromethane (0.56), so E = 0.7 dHd misses it.
    if (key === 'nitromethane') assert.ok(error > 0.1, `nitromethane is Kennedy's exception: ${error}`);
    else assert.ok(error < 0.1, `${explosive.name}: estimated ${estimated} m/s against measured ${explosive.gurney}`);
    assert.equal(gurneyVelocity(explosive), explosive.gurney);
  }
  assert.equal(GURNEY_FRACTION, 0.7);
});

test('a charge releases its mass times its heat of detonation, and TNT equivalence is at 4.184 MJ/kg', () => {
  assert.equal(chargeEnergy(10, EXPLOSIVES.rdx), 10 * 1.51 * 4.184e6);
  assert.equal(tntEquivalent(TNT_JOULES_PER_KG * 3), 3);
  assert.throws(() => chargeEnergy(0), coded);
  assert.throws(() => chargeEnergy(-1), coded);
  assert.throws(() => tntEquivalent(Number.NaN), coded);
  assert.throws(() => metalSpeed(2400, 'cylinder', 0.1), /0\.2 to 10/);
  assert.throws(() => metalSpeed(2400, 'cylinder', 11), coded);
  assert.throws(() => metalSpeed(2400, 'cone', 1), coded);
  assert.throws(() => scaledDepth(-1, 1e6), coded);
});

test("the air share falls with scaled depth from 0.90 at the surface, and Sonder et al.'s 23 blasts, as free-air equivalents, sit on twice it", () => {
  // At the surface g = 2^(-1/10), so the share is 2^(-3/20).
  close(airborneFraction(0), 2 ** -0.15, 1e-12, 'surface share');
  for (let d = 0; d < 8e-3; d += 2e-4) assert.ok(airborneFraction(d + 2e-4) < airborneFraction(d), `falls at ${d}`);
  // Sonder et al. 2022, Table 3: airborne energy as a percent of blast energy, against reduced scaled depth (1e-3 m J^-1/3).
  const measured = [
    [0.99, 3.95],
    [0.89, 3.95],
    [1.03, 3.95],
    [0.39, 4.72],
    [0.59, 4.21],
    [0.25, 4.62],
    [1.81, 3.95],
    [7.47, 2.67],
    [7.64, 2.3],
    [0.83, 3.95],
    [6.62, 2.44],
    [1.41, 3.95],
    [1.44, 3.95],
    [3.69, 3.95],
    [0.72, 4.33],
    [1.56, 4.0],
    [1.01, 5.05],
    [1.33, 3.95],
    [5.41, 2.91],
    [0.84, 3.95],
    [5.78, 2.93],
    [1.46, 3.95],
    [6.6, 3.22],
  ];
  // Their airborne energies are free-air equivalents (Kinney and Graham's laws); the model's air share is the hemisphere over
  // the ground, whose free-air equivalent is twice it (the image in the ground). No constant is fitted to these blasts.
  const logs = measured.map(([percent, d]) => {
    const budget = { air: airborneFraction(d * 1e-3), ground: 1 };
    return Math.log(percent / 100 / freeAirEquivalent(budget));
  });
  const n = logs.length;
  const mean = logs.reduce((a, b) => a + b, 0) / n;
  const spread = Math.sqrt(logs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  // The bound is the blasts' own scatter: the mean within two standard errors of zero, each blast within 2.5 spreads.
  assert.ok(
    Math.abs(mean) < (2 * spread) / Math.sqrt(n),
    `mean log ratio ${mean}, standard error ${spread / Math.sqrt(n)}`,
  );
  for (const [i, value] of logs.entries())
    assert.ok(Math.abs(value) < 2.5 * spread, `blast ${i}: log ratio ${value}, spread ${spread}`);
  assert.equal(freeAirEquivalent({ air: 5, ground: 0 }), 5, 'a charge in the air is its own free-air blast');
});

test('Fauld: 5.34 million lb of TNT about 35 m down digs the measured 250 m crater and throws out over a million tonnes', () => {
  // Fielder and Guest 1967: 5.34 million lb TNT equivalent and a crater about 250 m across. Waltham 2001: the bomb store about
  // 35 m below the surface, the crater just over 250 m across and about 30 m deep, well over a million tonnes thrown out.
  const kilograms = 5.34e6 * 0.45359237,
    energy = kilograms * TNT_JOULES_PER_KG;
  const budget = energyBudget(energy, 35, { density: 2300 });
  close(budget.tntEquivalent, kilograms, 1e-12, 'TNT equivalent');
  const diameter = 2 * budget.craterRadius;
  assert.ok(Math.abs(diameter / 250 - 1) < 0.1, `crater ${diameter} m across against 250 m measured`);
  // The default depth ratio is Fauld's own (30 m deep, 125 m radius); the mass is then a consequence of the law's radius.
  assert.ok(budget.craterMass > 1e9 && budget.craterMass < 4e9, `crater mass ${budget.craterMass} kg`);
  close(budget.air + budget.groundShock + budget.craterWork + budget.heat, energy, 1e-12, 'every joule accounted');
  // A shallower than optimal charge: a crater under the largest, and more of its energy in the air.
  assert.ok(budget.scaledDepth < SONDER_CRATER_LAW.optimalDepth);
  assert.ok(energyBudget(energy, 0).air / energy > 0.85, 'a surface charge sends most of its energy into the air');
});

test("the crater law has Sonder et al.'s shape: r0 at the surface, its largest radius at the optimal depth, smaller past it", () => {
  const law = SONDER_CRATER_LAW;
  close(scaledCraterRadius(0), law.surfaceRadius, 1e-12, 'surface');
  close(scaledCraterRadius(law.optimalDepth), law.maxRadius, 1e-12, 'optimal depth');
  for (let d = 0; d < 1.2e-2; d += 1e-4)
    assert.ok(scaledCraterRadius(d) <= law.maxRadius * (1 + 1e-12), `no larger than the largest at ${d}`);
  assert.ok(scaledCraterRadius(8e-3) < scaledCraterRadius(5e-3));
  assert.throws(() => scaledCraterRadius(-1), coded);
  assert.throws(() => scaledCraterRadius(1e-3, { ...law, surfaceRadius: 1 }), /surfaceRadius/);
});

test('every joule of a buried charge is in the air, the ground shock, the crater work or heat', () => {
  for (const depth of [0, 0.2, 0.5, 1, 2, 5]) {
    const b = energyBudget(4.184e6, depth);
    close(b.air + b.groundShock + b.craterWork + b.heat, b.energy, 1e-12, `sum at ${depth} m`);
    close(b.groundShock + b.craterWork + b.heat, b.ground, 1e-12, `ground at ${depth} m`);
    for (const part of ['air', 'groundShock', 'craterWork', 'heat']) assert.ok(b[part] >= 0, `${part} at ${depth} m`);
    const confinement = Math.exp(-freeAirEquivalent(b) / (MECHANICAL_SHARE * b.energy));
    close(b.groundShock, SEISMIC_COUPLING.dryAlluvium * b.energy * confinement, 1e-12, 'default seismic coupling');
    close(b.groundWork, MECHANICAL_SHARE * b.energy * confinement, 1e-12, 'the ground work');
    assert.ok(b.groundShock <= b.groundWork && b.groundWork <= b.ground, `ground work at ${depth} m`);
  }
  // A charge in the air: all of it is blast; the ground gets it through FIRE-04.
  const air = energyBudget(4.184e6, 0, {}, true);
  assert.equal(air.air, air.energy);
  assert.equal(air.craterWork + air.groundShock + air.heat + air.craterRadius, 0);
  assert.throws(() => energyBudget(1e6, 1, { seismicCoupling: 2 }), /0 to 1/);
  assert.throws(() => energyBudget(1e6, 1, { mechanicalShare: 0 }), coded);
  assert.throws(
    () => energyBudget(1e6, 1, { seismicCoupling: 0.5, mechanicalShare: 0.2 }),
    /You must raise mechanicalShare/,
  );
  assert.throws(() => energyBudget(1e6, 1, { density: 0 }), coded);
  assert.throws(() => energyBudget(1e6, 1, { craterRadius: -1 }), coded);
});

// Sonder et al. 2022, Table 3, as in the air-share test: [airborne energy % of Eb (free-air equivalent), pad].
const SONDER_AIR = [
  [0.99, 1],
  [0.89, 1],
  [1.03, 1],
  [0.39, 1],
  [0.59, 1],
  [0.25, 1],
  [1.81, 2],
  [7.47, 2],
  [7.64, 2],
  [0.83, 2],
  [6.62, 2],
  [1.41, 3],
  [1.44, 3],
  [3.69, 3],
  [0.72, 3],
  [1.56, 3],
  [1.01, 3],
  [1.33, 4],
  [5.41, 4],
  [0.84, 4],
  [5.78, 4],
  [1.46, 4],
  [6.6, 4],
];
// Their section 3.3.3: dE / Eb and the fitted factor F (J s m^-4) for pads 1, 2 and 4 and for pad 3; Eb = 4.37e5 J.
const SONDER_SEISMIC = { 1: [0.17, 3.5e9], 2: [0.17, 3.5e9], 3: [0.1, 1.6e9], 4: [0.17, 3.5e9] };

test("Rodean's terms: a contained charge radiates his share, about 1 % in competent rock and hundredths of 1 % in dry alluvium", () => {
  // Rodean 1970, Fig. 9: 0.01 to 1 % of a contained explosion's energy radiates as seismic waves; his abstract puts granite
  // at a few percent down to a few tenths of a percent for the porous rocks.
  for (const [host, coupling, low, high] of [
    ['dry alluvium', SEISMIC_COUPLING.dryAlluvium, 1e-4, 1e-3],
    ['competent rock', SEISMIC_COUPLING.competentRock, 3e-3, 3e-2],
  ]) {
    const b = energyBudget(4.3e5, 0.02 * Math.cbrt(4.3e5), { seismicCoupling: coupling });
    const share = b.groundShock / b.energy;
    assert.ok(share > low && share < high, `${host}: seismic share ${share}`);
    close(share, coupling, 1e-6, `${host}: contained, nothing vents`);
  }
  assert.equal(
    energyBudget(1e6, 1).groundShock,
    energyBudget(1e6, 1, { seismicCoupling: SEISMIC_COUPLING.dryAlluvium }).groundShock,
  );
});

test("Sonder's terms: their ground motion falls with the airborne energy as the radiated share does, from the same start", () => {
  // Their Figure 12c fits r^2 int u^2 dt = (dE - Ea) / F (eq 22): a line in the measured airborne energy Ea that reaches
  // zero at dE. The radiated share here goes as exp(-Ea / dE): the same value and slope at Ea = 0, and over the 23 blasts'
  // airborne energies (up to 0.45 dE) within 16 % of their line, the scatter of those integrals about it being wide
  // (correlation 0.67 and 0.69).
  for (const [percent, pad] of SONDER_AIR) {
    const [m] = SONDER_SEISMIC[pad];
    const x = percent / 100 / m;
    const line = 1 - x,
      model = Math.exp(-x);
    assert.ok(model >= line && model / line - 1 < 0.16, `pad ${pad} at ${percent} %: ${model} against ${line}`);
  }
  // In the budget: a charge whose free-air equivalent air share is Ea keeps exp(-Ea / (M E)) of its contained shock.
  const contained = energyBudget(4.37e5, 0.03 * Math.cbrt(4.37e5));
  const shallow = energyBudget(4.37e5, 2.3e-3 * Math.cbrt(4.37e5));
  close(
    shallow.groundShock / contained.groundShock,
    Math.exp(-freeAirEquivalent(shallow) / (MECHANICAL_SHARE * 4.37e5)),
    1e-6,
    'the shallow charge keeps its share',
  );
});

test("each against the other's data: Rodean's alluvium share fits Sonder's records for dry fill, and Sonder's records fall in Rodean's band", () => {
  // Their records give Es = F r^2 int u^2 dt with F fitted; the energy radiated is 2 pi rho c r^2 int u^2 dt (their eq 17
  // with no site or attenuation factor). So the radiated share their records hold is (2 pi rho c / F) dE / Eb.
  const rho = 1800,
    dry = [200, 1000]; // dry sand's P-wave speed, m/s (Kearey, Brooks and Hill; Unsworth's GEOPH 224 notes)
  for (const pad of [1, 3]) {
    const [m, f] = SONDER_SEISMIC[pad];
    // Rodean's middle value for dry alluvium radiates the share their records hold if the fill's P-wave speed is c:
    const c = (SEISMIC_COUPLING.dryAlluvium * f) / (m * 2 * Math.PI * rho);
    assert.ok(c > dry[0] && c < dry[1], `pad ${pad}: Rodean's share needs c = ${c} m/s`);
    // And their records, read as radiated energy at dry sand's speeds, lie in Rodean's band for dry alluvium.
    for (const speed of dry) {
      const share = (2 * Math.PI * rho * speed * m) / f;
      assert.ok(share > 1e-4 && share < 1e-3, `pad ${pad} at ${speed} m/s: radiated share ${share}`);
    }
    // Their 10 to 17 % is the mechanical energy, which Rodean's contained shots bound from below: 90 to 95 % stays as heat
    // near a contained explosion, so 5 to 10 % works on the ground; a chemical charge, which vaporizes no rock, works more.
    assert.ok(m >= 0.1 && m <= 2 * 0.1, `pad ${pad}: mechanical share ${m}`);
  }
});

test('civil quarry blasts with seismograph records lie between the radiated share and the mechanical work, as their definition places them', () => {
  // Sanchidrian, Segarra and Lopez, "Energy components in rock blasting", Int. J. Rock Mech. Min. Sci. 44 (2007) 130-147:
  // ten production blasts in two quarries put 1 to 3 % of the explosive's energy into seismic energy measured on
  // seismographs near the blast, a confined shot about 9 %; seismic, kinetic and fragmentation energy together reach 26 %.
  // Not used to set anything here. Their seismic energy is the ground motion's energy flux within tens of metres, part of
  // which is dissipated before the far field, so it lies above the radiated share and inside the mechanical work.
  const rock = energyBudget(1e9, 0.02 * Math.cbrt(1e9), { seismicCoupling: SEISMIC_COUPLING.competentRock });
  const radiated = rock.groundShock / rock.energy,
    work = rock.groundWork / rock.energy;
  for (const measured of [0.01, 0.03, 0.09]) assert.ok(radiated <= measured && measured <= work, `${measured}`);
  assert.ok(work < 0.26, 'within the measured total of the mechanical terms');
});
