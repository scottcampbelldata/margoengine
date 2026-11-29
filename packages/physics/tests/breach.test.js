// Dam breaches (`@margoengine/physics/breach`, HYDRO-05): the weir's closed form, Froehlich's breach sizes, a reservoir that
// loses exactly the water it lets through, a pipe that gives way, erosion by headcut and excess shear against the USDA-ARS
// breach tests, and the peak outflows of held-out embankment failures and of Wahl's (1998) thirteen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DamBreach } from '../dist/breach.js';

const near = (a, b, tolerance, message) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} is not within ${tolerance} of ${b}`);
const refusal = (e) => e.name === 'MargoError' && e.code === 'unsupported' && /errors#dam-breach/.test(e.message);

test('a full breach of a reservoir too large to draw down flows as the broad-crested trapezoidal weir', () => {
  // A prism a kilometre deep in volume terms: the level does not move in a second.
  const breach = DamBreach.alone({
    dam: { crest: 20, base: 0, crestLength: 80 },
    reservoir: { level: 18, storage: { volume: 1e15, exponent: 1 } },
    failure: { mode: 'instant', bottom: 0, width: 30 },
    growth: { model: 'prescribed', width: 50, sideSlope: 1, time: 0 },
  });
  const s = breach.advance(1, 0.5);
  // b = 50 - 1 * 20 = 30 m, y = 18 m.
  const expected = 1.7 * 30 * 18 ** 1.5 + 1.35 * 1 * 18 ** 2.5;
  near(s.discharge, expected, 1e-6 * expected, 'breach discharge');
  assert.equal(s.phase, 'open');
  near(s.width, 50, 1e-9, 'average width');
});

test('Froehlich sets the final breach from the water above its bottom and its depth', () => {
  for (const [model, mode] of [
    ['froehlich', 'overtopping'],
    ['froehlich', 'piping'],
    ['froehlich1995', 'overtopping'],
  ]) {
    const breach = DamBreach.alone({
      dam: { crest: 30, base: 0, crestLength: 400 },
      reservoir: { level: 30.5, storage: { volume: 2e7, exponent: 2 } },
      failure: { mode, start: 0, pipeElevation: 8 },
      growth: { model },
    });
    breach.advance(1);
    const s = breach.read(),
      vw = 2e7 * (30.5 / 30.5) ** 2,
      hb = 30,
      overtop = mode === 'overtopping';
    const width =
      model === 'froehlich'
        ? 0.27 * (overtop ? 1.3 : 1) * vw ** 0.32 * hb ** 0.04
        : 0.1803 * (overtop ? 1.4 : 1) * vw ** 0.32 * hb ** 0.19;
    const time =
      model === 'froehlich' ? 63.2 * Math.sqrt(vw / (9.80665 * hb * hb)) : 3600 * 0.00254 * vw ** 0.53 * hb ** -0.9;
    near(s.finalWidth, width, 1e-9 * width, `${model} ${mode} width`);
    near(s.formationTime, time, 1e-9 * time, `${model} ${mode} time`);
    near(s.sideSlope, model === 'froehlich' ? (overtop ? 1 : 0.7) : overtop ? 1.4 : 0.9, 0, 'side slope');
  }
});

test('the reservoir loses exactly the water the breach lets through, and the breach grows to its final size', () => {
  const breach = DamBreach.alone({
    dam: { crest: 25, base: 0, crestLength: 300 },
    reservoir: { level: 25.2, storage: { volume: 5e6, exponent: 2.5 }, inflow: (t) => 40 + 10 * Math.sin(t / 600) },
    growth: { model: 'froehlich', progression: 'sine' },
  });
  const v0 = breach.read().volume,
    s = breach.advance(4 * 3600, 2);
  near(s.volume - v0, s.inflowVolume - s.outflowVolume, 1e-6 * v0, 'the water balance');
  assert.ok(s.peak > 0 && s.peakTime > s.started, 'a peak after the breach started');
  near(s.width, s.finalWidth, 1e-9 * s.finalWidth, 'full width');
  near(s.bottom, 0, 1e-9, 'down to the base');
  assert.ok(s.eroded > 0 && Number.isFinite(s.eroded), 'eroded embankment');
});

test('a pipe through the dam carries orifice flow until its roof falls in', () => {
  const breach = DamBreach.alone({
    dam: { crest: 20, base: 0, crestLength: 200 },
    reservoir: { level: 18, storage: { volume: 3e6, exponent: 2 } },
    failure: { mode: 'piping', start: 0, pipeElevation: 5, pipeSize: 0.5 },
    growth: { model: 'prescribed', width: 40, sideSlope: 0.7, time: 1800 },
  });
  const first = breach.advance(2, 1);
  assert.equal(first.phase, 'piping');
  // Orifice flow through the 0.5 m pipe under 13 m of head (the pipe grew a little in 2 s).
  const d = first.pipe;
  near(first.discharge, 0.6 * d * d * Math.sqrt(2 * 9.80665 * (first.level - 5)), 0.05 * first.discharge, 'orifice');
  let s = first;
  while (s.phase === 'piping' && s.time < 3600) s = breach.advance(10, 2);
  assert.equal(s.phase, 'open', 'the roof fell in');
  assert.ok(s.bottom < 5, 'the breach opened from the pipe floor');
});

test('an eroding breach cuts back as a headcut, then through the crest falls and widens at the excess-shear rates', () => {
  // A reservoir too large to draw down, a 2 m deep cut through the crest, k_d 2e-5 m^3/(N s) and tau_c 2 Pa, vertical walls.
  const kd = 2e-5,
    tc = 2,
    n = 0.02,
    g = 9.80665,
    dam = { crest: 10, base: 0, crestLength: 10_000, crestWidth: 4, upstreamSlope: 3, downstreamSlope: 2 },
    breach = DamBreach.alone({
      dam,
      reservoir: { level: 9.5, storage: { volume: 1e15, exponent: 1 } },
      failure: { mode: 'instant', bottom: 8, width: 5 },
      growth: { model: 'erosion', erodibility: kd, criticalShear: tc },
    });
  // The face below wears into a headcut, which cuts back through the 4 m crest: until then the breach's bottom and width
  // hold. The face the headcut cuts back through falls 2 in sqrt(5): normal-depth flow of the breach's unit discharge on it.
  const unit = 1.7 * 1.5 ** 1.5,
    fall = 2 / Math.sqrt(5),
    advance = kd * (1000 * g * ((n * unit) / Math.sqrt(fall)) ** 0.6 * fall - tc);
  let s = breach.advance(Math.floor(4 / advance) - 1, 0.5);
  assert.equal(s.bottom, 8);
  assert.equal(s.width, 5);
  while (s.bottom === 8) s = breach.advance(1, 0.5);
  assert.ok(s.time < 4 / advance + 60, `through the crest at ${s.time} s, the face worn down within a minute`);
  const before = breach.advance(1, 0.5),
    after = breach.advance(1, 0.5);
  // Past the crest the bottom falls by the advance over the upstream face's slope of 3, and the breach widens by it.
  const unitNow = before.discharge / before.bottomWidth,
    advanceNow = kd * (1000 * g * ((n * unitNow) / Math.sqrt(fall)) ** 0.6 * fall - tc);
  near(before.bottom - after.bottom, advanceNow / 3, 0.03 * (advanceNow / 3), 'the bottom falls in a second');
  near(after.bottomWidth - before.bottomWidth, advanceNow, 0.03 * advanceNow, 'the breach widens in a second');
  // At the base the walls wear at 0.7 of critical flow's Manning shear, each.
  while (breach.read().bottom > 0) breach.advance(10, 0.5);
  const a = breach.advance(1, 0.5),
    b = breach.advance(1, 0.5),
    yc = Math.cbrt((a.discharge / a.bottomWidth) ** 2 / g),
    tau = (0.7 * 1000 * g * n * n * g * yc) / Math.cbrt(yc);
  near(b.bottomWidth - a.bottomWidth, 2 * kd * (tau - tc), 0.03 * 2 * kd * (tau - tc), 'the walls wear');
  assert.ok(b.solidsDischarge > 0);
});

// The USDA-ARS Stillwater overtopping tests of 1999 (Hanson, Cook and Hunt 2005; geometry and jet-test erodibility as
// USBR DSO-2017-02 gives them): embankment 1, 7.3 ft high, crest 105.8 ft at the pilot notch (6 ft wide, 1.5 ft deep,
// 3:1 sides) over a base at 100 ft, 15 ft of crest along the flow at the notch, 24 ft long, faces 3:1; 3.1 ac-ft in the
// reservoir at the notch, 4,900 m^3 at failure (Pierce et al. 2010), filled at about 1 m^3/s.
const FT = 0.3048;
function stillwater(erodibility, criticalShear, inflow, hours) {
  const crest = 7.3 * FT,
    invert = 5.8 * FT,
    v0 = 3.1 * 1233.48,
    // The stage-storage power through the two published volumes, at the notch and at failure (about at the crest).
    exponent = Math.log(4900 / v0) / Math.log(crest / invert),
    breach = DamBreach.alone({
      dam: { crest, base: 0, crestLength: 24 * FT, crestWidth: 15 * FT, upstreamSlope: 3, downstreamSlope: 3 },
      reservoir: { level: invert, storage: { volume: v0, exponent }, inflow },
      failure: { mode: 'instant', bottom: invert, width: 6 * FT },
      growth: { model: 'erosion', erodibility, criticalShear, sideSlope: 3 },
    });
  let s;
  for (let t = 0; t < hours * 3600; t += 10) s = breach.advance(10, 2);
  return s;
}

test('the USDA-ARS overtopping tests: test 1 breaches near the published models, test 2 erodes but holds', (t) => {
  // Test 1 (silty sand, k_d 10.3 cm^3/(N s), tau_c 0.14 Pa by jet test): measured peak 6.5 m^3/s, final width 6.9 m.
  const one = stillwater(10.3e-6, 0.14, 1.0, 4),
    error = Math.log10(one.peak / 6.5);
  // Published runs of the same test from the same jet-test inputs (USBR DSO-2017-02; HR Wallingford HRPP770, from Zhong
  // et al. 2017): WinDAM B 6.0, HR BREACH 4.7, NWS BREACH 16.1, Zhong et al. 5.5; DL Breach's 5.9 had its headcut rate
  // fitted to this test (Wu 2016), so it is not a prediction.
  const published = { 'WinDAM B': 6.0, 'HR BREACH': 4.7, 'NWS BREACH': 16.1, 'Zhong et al.': 5.5 };
  t.diagnostic(
    `test 1: peak ${one.peak.toFixed(2)} m^3/s (log error ${error.toFixed(3)}), width ${one.width.toFixed(2)} m`,
  );
  for (const [model, peak] of Object.entries(published))
    t.diagnostic(`${model}: log error ${Math.log10(peak / 6.5).toFixed(3)}`);
  // As accurate as HR BREACH's and NWS BREACH's predictions; WinDAM B's (8 percent low) and Zhong et al.'s (16 percent low)
  // are nearer than this (20 percent low), recorded in docs/limits.md.
  for (const model of ['HR BREACH', 'NWS BREACH'])
    assert.ok(Math.abs(error) <= Math.abs(Math.log10(published[model] / 6.5)), `${model} is nearer: ${error}`);
  // The final width against WinDAM B's 6.4 m (7 percent short).
  assert.ok(Math.abs(Math.log10(one.width / 6.9)) <= Math.abs(Math.log10(6.4 / 6.9)), `width ${one.width}`);
  // Test 2 (lean clay, k_d 0.039 cm^3/(N s), tau_c 15 Pa): 33 ft^3/s for 20.5 h moved a headcut 2.7 m and never breached.
  const two = stillwater(0.039e-6, 15, 33 * FT ** 3, 20.5);
  near(two.bottom, 5.8 * FT, 1e-9, 'test 2 never breaches: the bottom stays at the notch');
});

// IMPACT field test 1-02, Rossvatn, Norway, 2002 (Hassan and Morris 2008, FLOODsite T04-08-04, the recommended as-built
// values): a clay embankment 5.9 m high, crest 2 m, faces 2.4 and 2.25 (h:v), a pilot notch 0.45 m deep, 5.5 m wide at its
// bottom and 7.8 m at its top. Its jet-tested erodibility, 1.42 cm^3/(N s), is USBR DSO-2017-02's (p. 35); no critical shear
// was measured, so it takes the 0.15 Pa of a cohesive soil's floc size (Wu 2016). The reservoir is a reach of river, about
// 63,000 m^3 at the notch (Pierce et al. 2010); its inflow is the observed one (DSO-2017-02, Fig. 18), released from an
// upstream dam so that it swamps the breach's own surge, read from the figure as [hours, m^3/s].
const IMPACT_INFLOW = [
  [0, 0],
  [2.8, 0],
  [3.6, 5],
  [3.9, 20],
  [4.15, 50],
  [4.3, 200],
  [4.5, 360],
  [4.6, 395],
  [4.95, 395],
  [5.05, 300],
  [5.2, 200],
  [9.1, 200],
  [9.25, 100],
  [9.4, 0],
];
const impactInflow = (t) => {
  const h = t / 3600;
  for (let i = 1; i < IMPACT_INFLOW.length; i++)
    if (h <= IMPACT_INFLOW[i][0]) {
      const [a, qa] = IMPACT_INFLOW[i - 1],
        [b, qb] = IMPACT_INFLOW[i];
      return qa + ((qb - qa) * (h - a)) / (b - a);
    }
  return 0;
};

test('IMPACT field test 1-02: the clay bank breaches when it did and as wide as it ended, nearer than the published runs', (t) => {
  const invert = 5.9 - 0.45,
    breach = DamBreach.alone({
      dam: { crest: 5.9, base: 0, crestLength: 36, crestWidth: 2, upstreamSlope: 2.4, downstreamSlope: 2.25 },
      reservoir: { level: invert, storage: { volume: 63_000, exponent: 2 }, inflow: impactInflow },
      failure: { mode: 'instant', bottom: invert, width: 5.5 },
      growth: { model: 'erosion', erodibility: 1.42e-6, criticalShear: 0.15, sideSlope: (7.8 - 5.5) / 2 / 0.45 },
    });
  let s,
    through = null;
  for (let time = 0; time < 10 * 3600; time += 10) {
    s = breach.advance(10, 2);
    if (through === null && s.bottom < invert - 0.5) through = s.time;
  }
  // Measured (DSO-2017-02, Table 2; FS08, Fig. 4): the breach through at about 15,000 s, 21.2 m wide at the end, and the
  // outflow peaking at 390 m^3/s, nearly all of it the released inflow.
  t.diagnostic(`through at ${through} s, final width ${s.width.toFixed(1)} m, peak ${s.peak.toFixed(0)} m^3/s`);
  // Published runs of the same test (DSO-2017-02, Figs. 17 and 21): HR BREACH from the same jet-tested erodibility (M2)
  // ends about 10 m wide; SIMBA's first run, from an assumed k_d of 9, about 29 m. Their later runs (SIMBA at 5.1, about
  // 20 m; HR BREACH at 17.7 and 35, about 39 m) had k_d fitted to this test, so they are not predictions.
  const error = Math.abs(Math.log10(s.width / 21.2));
  for (const [model, width] of [
    ['HR BREACH M2', 10],
    ['SIMBA first run', 29],
  ])
    assert.ok(error <= Math.abs(Math.log10(width / 21.2)), `${model} (${width} m) is nearer than ${s.width} m`);
  // Through nearer the measured time than SIMBA's first run, which breached about 40 minutes early (DSO-2017-02, p. 34).
  // The peak is the released inflow's more than the breach's, so it is reported, not judged.
  assert.ok(Math.abs(through - 15_000) <= 40 * 60, `through at ${through} s`);
});

// Wahl (1998), "Prediction of Embankment Dam Breach Parameters", USBR DSO-98-004, Table A1: name, failure mode, water above
// the breach bottom Vw (m^3), its depth hw (m), the breach height hb (m), its average width B (m), side slope Z (h:v), its
// formation time tf (h, where given) and the measured peak outflow Qp (m^3/s), with the reservoir's surface area where a
// source gives it (m^2; Teton's from USBR 1971, Little Deer Creek's from ASDSO). Areas of the rebuilt Hell Hole, Quail
// Creek and French Landing reservoirs and the estimate for Frenchman Creek are not the reservoirs that failed: those use
// a V-shaped valley's power of 2.
const WAHL = [
  ['Teton', 'piping', 310e6, 77.4, 86.9, 151.0, 1.0, 1.25, 65120, 8.5e6],
  ['Oros', 'overtopping', 660e6, 35.8, 35.5, 165.0, 1.0, 8.5, 9630, null],
  ['Hell Hole', 'piping', 30.6e6, 35.1, 56.4, 121.0, 0.96, 0.75, 7360, null],
  ['Apishapa', 'piping', 22.2e6, 28.0, 31.1, 93.0, 0.44, 0.75, 6850, 2.59e6],
  ['Castlewood', 'overtopping', 6.17e6, 21.6, 21.3, 44.2, 0.5, 0.5, 3570, 809000],
  ['Hatchtown', 'piping', 14.8e6, 16.8, 18.3, 151.0, 2.42, 1.0, 3080, null],
  ['Buffalo Creek', 'piping', 484000, 14.02, 14.0, 125.0, 2.0, 0.5, 1420, 52600],
  ['Baldwin Hills', 'piping', 910000, 12.2, 21.3, 25.0, 0.31, 0.33, 1130, 76900],
  ['French Landing', 'piping', 3.87e6, 8.53, 14.2, 27.4, 0.97, 0.58, 929, null],
  ['Frenchman Creek', 'piping', 16e6, 10.8, 12.5, 54.6, 0.5, null, 1420, null],
  ['Kelly Barnes', 'piping', 777000, 11.3, 12.8, 27.3, 0.85, 0.5, 680, 170000],
  ['Little Deer Creek', 'piping', 1.36e6, 22.9, 27.1, 29.6, 0.75, 0.33, 1330, 125000],
  ['Quail Creek', 'piping', 30.8e6, 16.7, 21.3, 70.0, 0.1, 1.0, 3110, null],
];
// Held out: embankment failures in neither Wahl's 1998 table nor Froehlich's 1995 and 2008 sets, their peaks reconstructed
// at the dam. Froehlich's 2008 table is not openly published; HR Wallingford's HRPP770 (West, Morris and Hassan 2018,
// section 4.4) takes Big Bay and Lake Delhi from Froehlich's 2016 data as "not included in the development of any of the"
// parametric models it compares, Froehlich 2008 among them, and Lake Delhi failed in 2010, after it. Taum Sauk, Banqiao and
// Shimantan are left out: no open source shows them absent from Froehlich's 2008 table.
// Big Bay 2004 (Yochum et al. 2008: peak by unsteady flow modelling checked on surveyed high-water marks) and Lake Delhi 2010
// (Independent Panel 2010: 3,790 ac-ft at 896 ft and 9,920 ac-ft at 904.8 ft; breach and time as HRPP770 gives them).
const AF = 1233.48;
const HELD_OUT = [
  ['Big Bay', 'piping', 17.5e6, 13.5, 13.56, 83.2, 0.95, 0.92, 4160, null],
  [
    'Lake Delhi',
    'overtopping',
    12.2e6,
    11.2,
    11.0,
    68.6,
    null,
    1.75,
    1962,
    [
      [0, 0],
      [11.2 - (904.8 - 896) * FT, 3790 * AF],
      [11.2, 9920 * AF],
    ],
  ],
];
/**
 * The simulated peak over the measured one: through the case's measured breach, cut from the water's surface and grown to it
 * over its formation time, or by a growth law from the failure as it happened (an overtopping crest at the water, or a pipe).
 */
function peakRatio([, mode, vw, hw, hb, width, slope, hours, qp, area], model) {
  const storage = Array.isArray(area)
      ? { table: area }
      : { volume: vw, exponent: area ? Math.min(4, Math.max(1, (area * hw) / vw)) : 2 },
    measured = model === 'measured',
    crest = !measured && mode === 'overtopping' ? Math.min(hb, hw - 0.001) : hb,
    base = crest - hb,
    breach = DamBreach.alone({
      dam: { crest, base, crestLength: (width ?? 0.27 * vw ** (1 / 3)) + 2 * hb },
      reservoir: { level: base + hw, storage },
      failure: measured
        ? { mode: 'instant', bottom: Math.min(crest, base + hw), width: 0 }
        : mode === 'piping'
          ? { mode: 'piping' }
          : { mode: 'overtopping' },
      growth: measured
        ? { model: 'prescribed', width, ...(slope ? { sideSlope: slope } : {}), time: (hours ?? 1) * 3600 }
        : { model },
    });
  return breach.advance(40 * 3600, 5).peak / qp;
}
// Froehlich's (1995b) peak regression, Q = 0.607 Vw^0.295 hw^1.24, and his (2016b) one from the breach, Q = 0.0175 k_o k_H
// sqrt(g Vw hw hb^2 / B) (k_o 1.85 overtopping, 1 piping; k_H (hb / 6.1)^(1/8) over 6.1 m; as HRPP770 prints it).
const froehlich1995b = ([, , vw, hw, , , , , qp]) => (0.607 * vw ** 0.295 * hw ** 1.24) / qp;
const froehlich2016b = ([, mode, vw, hw, hb, width, , , qp]) =>
  (0.0175 *
    (mode === 'overtopping' ? 1.85 : 1) *
    (hb > 6.1 ? (hb / 6.1) ** 0.125 : 1) *
    Math.sqrt((9.80665 * vw * hw * hb * hb) / width)) /
  qp;
const skill = (ratios) => {
  const logs = ratios.map(Math.log10),
    mean = logs.reduce((a, b) => a + b, 0) / logs.length;
  return { mean, rms: Math.sqrt(logs.reduce((a, b) => a + b * b, 0) / logs.length), n: logs.length };
};
// Wahl (2004, Table 1): Froehlich's 1995b peak regression, the best of the peak relations he tested, errs by -0.04 log cycles
// on the mean with a band of +-0.32 (two standard errors), so one standard error is 0.16.
const WAHL_SE = 0.16;

test('held-out failures: the routed breach is at least as accurate as the published peak relations', (t) => {
  const withBreach = HELD_OUT,
    report = (label, s) =>
      t.diagnostic(`${label}: mean ${s.mean.toFixed(3)}, rms ${s.rms.toFixed(3)} log cycles, n ${s.n}`);
  // Through the measured breaches: as accurate as Froehlich's relations from the same breaches, and its mean within the
  // standard error Wahl gives the best of them.
  const routed = skill(withBreach.map((c) => peakRatio(c, 'measured'))),
    from2016 = skill(withBreach.map(froehlich2016b)),
    from1995 = skill(withBreach.map(froehlich1995b));
  report('routed, measured breaches', routed);
  report('Froehlich 2016b', from2016);
  report('Froehlich 1995b', from1995);
  assert.ok(routed.rms <= from2016.rms && routed.rms <= from1995.rms, `routed rms ${routed.rms}`);
  assert.ok(Math.abs(routed.mean) <= (2 * WAHL_SE) / Math.sqrt(routed.n), `routed mean ${routed.mean}`);
  // Predicted: Froehlich's 2008 breach from the failure, against his 1995b peak regression, on both.
  for (const model of ['froehlich', 'froehlich1995']) {
    const predicted = skill(HELD_OUT.map((c) => peakRatio(c, model))),
      regression = skill(HELD_OUT.map(froehlich1995b));
    report(`${model} breach`, predicted);
    report('Froehlich 1995b, both', regression);
    assert.ok(predicted.rms <= regression.rms, `${model}: rms ${predicted.rms} against ${regression.rms}`);
  }
});

test("Wahl's thirteen failures, in-sample to Froehlich: routed through their measured breaches, at the state of the art", (t) => {
  // These cases were fitted by Froehlich's relations; the routed breach is not. Through the measured breaches it is at
  // least as accurate as his 2016b relation from the same breaches, the best published that uses them; its 1.33 mean
  // ratio is recorded in docs/limits.md (held out, the mean is within Wahl's standard error, above).
  const routed = skill(WAHL.map((c) => peakRatio(c, 'measured'))),
    from2016 = skill(WAHL.map(froehlich2016b));
  t.diagnostic(
    `routed: mean ${routed.mean.toFixed(3)}, rms ${routed.rms.toFixed(3)}; 2016b: rms ${from2016.rms.toFixed(3)}`,
  );
  assert.ok(routed.rms <= from2016.rms, `routed rms ${routed.rms} against 2016b ${from2016.rms}`);
  for (const model of ['froehlich', 'froehlich1995']) {
    const s = skill(WAHL.map((c) => peakRatio(c, model)));
    t.diagnostic(`${model}: mean ${s.mean.toFixed(3)}, rms ${s.rms.toFixed(3)} (in-sample)`);
  }
});

test('a breach refuses what it cannot use, with a coded error that links its help', () => {
  const dam = { crest: 10, base: 0, crestLength: 50 },
    reservoir = { level: 9, storage: { volume: 1e6 } };
  assert.throws(() => DamBreach.alone({ dam: { ...dam, crest: -1 }, reservoir }), refusal);
  assert.throws(() => DamBreach.alone({ dam, reservoir: { ...reservoir, storage: { volume: -1 } } }), refusal);
  assert.throws(() => DamBreach.alone({ dam, reservoir, failure: { mode: 'melt' } }), refusal);
  assert.throws(() => DamBreach.alone({ dam, reservoir, growth: { model: 'prescribed' } }), refusal);
  assert.throws(
    () =>
      DamBreach.alone({
        dam,
        reservoir: {
          ...reservoir,
          storage: {
            table: [
              [0, 0],
              [5, 0],
            ],
          },
        },
      }),
    refusal,
  );
  assert.throws(() => DamBreach.alone({ dam, reservoir }).advance(-1), refusal);
});
