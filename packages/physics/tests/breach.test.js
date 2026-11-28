// Dam breaches (`@margoengine/physics/breach`, HYDRO-05): the weir's closed form, Froehlich's breach sizes, a reservoir that
// loses exactly the water it lets through, a pipe that gives way, erosion at the excess-shear rate, and the peak outflows of
// thirteen real embankment failures (Wahl 1998, Table A1) from their measured breaches and from Froehlich's predicted ones.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DamBreach } from '../dist/breach.js';

const near = (a, b, tolerance, message) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} is not within ${tolerance} of ${b}`);
const refusal = (e) => e.name === 'MargoError' && e.code === 'unsupported' && /errors#dam-breach/.test(e.message);

test('a full breach of a reservoir too large to draw down flows as the broad-crested trapezoidal weir', () => {
  // A prism a kilometre deep in volume terms: the level does not move in a second.
  const breach = DamBreach.alone({
    dam: { crest: 20, base: 0, crestLength: 60 },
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

test('an eroding breach deepens at the excess-shear rate', () => {
  const kd = 2e-5,
    tc = 2,
    breach = DamBreach.alone({
      dam: { crest: 10, base: 0, crestLength: 100 },
      reservoir: { level: 10.8, storage: { volume: 1e12, exponent: 1 } },
      failure: { mode: 'instant', bottom: 10, width: 5 },
      growth: { model: 'erosion', erodibility: kd, criticalShear: tc, roughness: 0.03, sideSlope: 0 },
    });
  breach.advance(0.5, 0.5);
  const before = breach.read(),
    after = breach.advance(0.5, 0.5);
  // Critical flow over the 5 m breach (its own weir flow, not the crest's beside it): q = Q / b, yc = (q^2/g)^(1/3),
  // tau = rho g n^2 v^2 / yc^(1/3).
  const q = (1.7 * before.bottomWidth * (before.level - before.bottom) ** 1.5) / before.bottomWidth,
    yc = Math.cbrt((q * q) / 9.80665),
    v = q / yc,
    tau = (1000 * 9.80665 * 0.03 ** 2 * v * v) / Math.cbrt(yc),
    rate = kd * (tau - tc);
  near(before.bottom - after.bottom, rate * 0.5, 0.02 * rate * 0.5, 'bottom lowering in half a second');
  near(after.bottomWidth - before.bottomWidth, 2 * rate * 0.5, 0.02 * rate, 'both sides wear at the rate');
  assert.ok(after.solidsDischarge > 0);
});

// Wahl (1998), "Prediction of Embankment Dam Breach Parameters", USBR DSO-98-004, Table A1: name, failure mode, water above
// the breach bottom Vw (m^3), its depth hw (m), the breach height hb (m), its average width B (m), side slope Z (h:v), its
// formation time tf (h, where given) and the measured peak outflow Qp (m^3/s), with the surface area where given (m^2).
const CASES = [
  ['Teton', 'piping', 310e6, 77.4, 86.9, 151.0, 1.0, 1.25, 65120, null],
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
  ['Little Deer Creek', 'piping', 1.36e6, 22.9, 27.1, 29.6, 0.75, 0.33, 1330, null],
  ['Quail Creek', 'piping', 30.8e6, 16.7, 21.3, 70.0, 0.1, 1.0, 3110, null],
];
/** The simulated peak over the measured one, for a case's measured breach or a growth law's own. */
function peakRatio([, , vw, hw, hb, width, slope, hours, qp, area], model) {
  // The stage-storage power from the surface area where it is given (A = m V / h), else a V-shaped valley's 2.
  const exponent = area ? Math.min(4, Math.max(1, (area * hw) / vw)) : 2,
    measured = model === 'measured',
    breach = DamBreach.alone({
      dam: { crest: hb, base: 0, crestLength: width + slope * hb },
      reservoir: { level: hw, storage: { volume: vw, exponent } },
      failure: { mode: 'instant', bottom: Math.min(hb, hw), width: 0 },
      growth: measured ? { model: 'prescribed', width, sideSlope: slope, time: (hours ?? 1) * 3600 } : { model },
    });
  return breach.advance(6 * 3600 + 3 * (hours ?? 1) * 3600, 5).peak / qp;
}
const skill = (ratios) => {
  const logs = ratios.map(Math.log10),
    mean = logs.reduce((a, b) => a + b, 0) / logs.length;
  return {
    bias: 10 ** mean,
    spread: Math.sqrt(logs.reduce((a, b) => a + (b - mean) ** 2, 0) / logs.length),
    within2: ratios.filter((r) => r > 0.5 && r < 2).length,
  };
};

test('thirteen real failures: peak outflows from their measured breaches and from Froehlich', (t) => {
  // Froehlich's own peak regression scatters about +-0.32 log cycles over the database (Wahl 2004); the breach routed
  // through its reservoir does as well, from the measured breach or from Froehlich's predicted one.
  for (const model of ['measured', 'froehlich', 'froehlich1995']) {
    const { bias, spread, within2 } = skill(CASES.map((c) => peakRatio(c, model)));
    t.diagnostic(
      `${model}: geometric mean ratio ${bias.toFixed(3)}, spread ${spread.toFixed(3)} log, ${within2}/13 within 2x`,
    );
    assert.ok(bias > 0.67 && bias < 1.5, `${model}: geometric mean ratio ${bias}`);
    assert.ok(spread < 0.32, `${model}: spread ${spread} log cycles`);
    assert.ok(within2 >= 7, `${model}: ${within2} of 13 within a factor of 2`);
  }
  // Teton, the best measured (slope-area 4 km downstream), within 30 percent from its measured breach.
  const teton = peakRatio(CASES[0], 'measured');
  assert.ok(teton > 0.77 && teton < 1.3, `Teton ${teton}`);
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
