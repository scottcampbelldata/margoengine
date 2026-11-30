// Transient pipe flow (HYDRO-07): the method of characteristics with discrete gas cavities and unsteady friction.
// Exact solutions (Joukowsky's jump and the 4L/a period of a pipe that does not cavitate), the conservation the
// cavity model is built on, and the range it refuses.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ballValveOpening,
  inverseRootExponentials,
  pipeTransient,
  vardyBrownDecay,
  WATER,
} from '@margoengine/physics/hydraulics';

const g = 9.81;
const refused = (error) =>
  error?.name === 'MargoError' && error.code === 'unsupported' && error.message.includes('errors#pipe-hydraulics');

/** A long steel line far above its vapour pressure, its flow stopped fast: water hammer with no cavity. */
const LINE = {
  valve: 'flow',
  length: 600,
  diameter: 0.5,
  waveSpeed: 1200,
  reservoirHead: 200,
  velocity: 0.05,
  closeTime: 1e-4,
  reaches: 60,
  friction: 'quasi-steady',
};

test("a valve shut faster than 2L/a raises Joukowsky's head, and the pipe rings at 4L/a", () => {
  // Below 0.06 m/s the friction loss over 600 m is under a millimetre: the step at the valve is a v0 / g, held for 2L/a,
  // then the head falls below the reservoir's by as much and returns at 4L/a (Wylie and Streeter 1993, ch. 1).
  const run = pipeTransient(LINE, 4.1),
    jump = (LINE.waveSpeed * LINE.velocity) / g,
    start = run.valveHead[0],
    period = (4 * LINE.length) / LINE.waveSpeed,
    at = (t) => run.valveHead[Math.round(t / run.step)];
  assert.ok(Math.abs(at(0.5) - start - jump) < 2e-3 * jump, `the jump is ${at(0.5) - start} m, Joukowsky ${jump} m`);
  assert.ok(Math.abs(at(1.5) - (start - jump)) < 2e-3 * jump, `the low phase is ${at(1.5) - start} m`);
  assert.ok(Math.abs(at(0.5 + period) - at(0.5)) < 2e-3 * jump, 'the next high phase, one period on');
  // The edges at 2L/a and 4L/a, to a step.
  const crossings = [];
  for (let i = 1; i < run.valveHead.length; i++) {
    const was = run.valveHead[i - 1] - start,
      now = run.valveHead[i] - start;
    if (Math.sign(was) !== Math.sign(now) && Math.abs(was - now) > jump) crossings.push(run.times[i]);
  }
  assert.ok(
    Math.abs(crossings[0] - period / 2) <= 2 * run.step,
    `the head falls at ${crossings[0]} s, 2L/a ${period / 2}`,
  );
  assert.ok(Math.abs(crossings[1] - period) <= 2 * run.step, `and rises at ${crossings[1]} s, 4L/a ${period}`);
  assert.equal(run.valveCavity[run.valveCavity.length - 1] < 2 * run.valveCavity[0], true, 'no cavity grows');
});

test('a column parts at the valve at the vapour pressure, and its cavity holds the liquid the valve no longer takes', () => {
  // The same line at 22 m of head and 1.4 m/s: the head at the valve falls to the vapour pressure and the cavity's
  // growth over the closed valve is the pipe's flow into it, integrated (the gas continuity the model is built on).
  const run = pipeTransient({ ...LINE, reservoirHead: 22, velocity: 1.4, friction: 'quasi-steady' }, 3);
  const low = Math.min(...run.valveHead);
  assert.ok(
    Math.abs(low - run.valveVapourHead) < 0.05,
    `the valve's head falls to ${low} m, the vapour head ${run.valveVapourHead}`,
  );
  const peak = Math.max(...run.valveCavity);
  assert.ok(peak > 1e3 * run.valveCavity[0], `a cavity of ${peak} m³ opens`);
  // Volume in from the pipe while the valve is shut, at the staggered grid's 2 dt per valve update.
  let inflow = 0,
    top = 0;
  for (let i = 0; i < run.valveCavity.length; i++) if (run.valveCavity[i] === peak) top = i;
  for (let i = 2; i <= top; i += 2) if (run.times[i] > LINE.closeTime) inflow += -run.valveFlow[i] * 2 * run.step;
  assert.ok(
    Math.abs(inflow - (peak - run.valveCavity[0])) < 0.01 * peak,
    `the cavity ${peak} m³, the flow out ${inflow} m³`,
  );
});

test('the unsteady friction weight is exp(-B* tau) / 2 sqrt(pi tau) to a part in 10^5, and keeps its singular start', () => {
  // The sum of exponentials against the exact weight across the dimensionless times a run spans.
  const tauMin = 1e-6,
    tauMax = 1e-2,
    { m, n } = inverseRootExponentials(tauMin, tauMax);
  for (const tau of [1e-6, 1e-5, 1e-4, 1e-3, 3e-3, 1e-2]) {
    let sum = 0;
    for (let k = 0; k < m.length; k++) sum += m[k] * Math.exp(-n[k] * tau);
    assert.ok(Math.abs(sum * Math.sqrt(Math.PI * tau) - 1) < 1e-5, `at tau ${tau}: ${sum * Math.sqrt(Math.PI * tau)}`);
  }
  // The weight's integral over a run's first step from 0, where it is singular: 2 sqrt(T / pi). A sum cut off at
  // tauMin lost a fortieth of it, and at tauMax its slow tail, 1.1% of the weight.
  const T = 2 * tauMin;
  let first = 0;
  for (let k = 0; k < m.length; k++) first += n[k] > 0 ? (m[k] * (1 - Math.exp(-n[k] * T))) / n[k] : m[k] * T;
  assert.ok(Math.abs(first / (2 * Math.sqrt(T / Math.PI)) - 1) < 1e-3, `the first step's integral is ${first}`);
  // Vardy and Brown (2003): B* = Re^kappa / 12.86, kappa = log10(15.29 / Re^0.0567).
  const re = 1e4,
    kappa = Math.log10(15.29 / re ** 0.0567);
  assert.ok(Math.abs(vardyBrownDecay(re) / (re ** kappa / 12.86) - 1) < 1e-12);
});

test("the unsteady friction's head behind a valve shut at once is the closed form of Zielke's convolution", () => {
  // A valve shut at once stops the column behind the wave. Along the C+ characteristic that reaches the valve at t, the
  // column it crosses has been at rest from 0 to t, so the convolution adds 16 nu / (g D^2) v0 W(age) per metre and
  // the valve's head rises above the quasi-steady run's by (2 a v0 / g) int_0^tau W, with tau = 4 nu t / D^2. For
  // Vardy and Brown's W = exp(-B* s) / 2 sqrt(pi s) that is (2 a v0 / g) erf(sqrt(B* tau)) / (2 sqrt(B*)). A wide
  // pipe keeps the unsteady head small, so the creep it gives the stopped column (left out of the closed form) is too.
  const pipe = {
      length: 100,
      diameter: 0.2,
      waveSpeed: 1200,
      reservoirHead: 300,
      velocity: 0.1,
      closeTime: 1e-4,
      cavitation: 'none',
      reaches: 160,
      valve: 'flow',
    },
    unsteady = pipeTransient({ ...pipe, friction: 'unsteady' }, 0.17),
    quasi = pipeTransient({ ...pipe, friction: 'quasi-steady' }, 0.17),
    nu = (pipe.velocity * pipe.diameter) / unsteady.reynolds,
    decay = vardyBrownDecay(unsteady.reynolds);
  const erf = (x) => {
    // Maclaurin series, to rounding for the x < 1 used here.
    let sum = 0,
      term = x;
    for (let k = 0; Math.abs(term) > 1e-17; k++) {
      sum += term / (2 * k + 1);
      term *= (-x * x) / (k + 1);
    }
    return (2 / Math.sqrt(Math.PI)) * sum;
  };
  for (const time of [0.05, 0.1, 0.15]) {
    const i = Math.round(time / unsteady.step),
      tau = (4 * nu * unsteady.times[i]) / pipe.diameter ** 2,
      exact = ((2 * pipe.waveSpeed * pipe.velocity) / 9.81) * (erf(Math.sqrt(decay * tau)) / (2 * Math.sqrt(decay))),
      got = unsteady.valveHead[i] - quasi.valveHead[i];
    // The weight at a step's midpoint, from a sum cut off at both ends, gave 3.6% to 5.8% less.
    assert.ok(
      Math.abs(got / exact - 1) < 0.02,
      `at ${time} s the unsteady head is ${got} m, the closed form ${exact} m`,
    );
  }
});

test('unsteady friction damps the hammer faster than quasi-steady friction, and both converge with the reaches', () => {
  // Ten periods of a no-cavity hammer: the unsteady wall shear takes energy from every wave the quasi-steady does not,
  // and the peak after ten periods moves less between 60 and 240 reaches than its damping.
  const swing = (friction, reaches) => {
    const run = pipeTransient({ ...LINE, velocity: 1, reservoirHead: 400, friction, reaches }, 20.1),
      late = run.valveHead.slice(Math.round(18 / run.step));
    return Math.max(...late) - run.valveHead[0];
  };
  const quasi = swing('quasi-steady', 60),
    unsteady = swing('unsteady', 60),
    fine = swing('unsteady', 240);
  assert.ok(unsteady < quasi, `unsteady ${unsteady} m against quasi-steady ${quasi} m`);
  assert.ok(
    Math.abs(fine - unsteady) < 0.1 * (quasi - unsteady) + 0.01 * unsteady,
    `${unsteady} m at 60, ${fine} m at 240`,
  );
});

test("an orifice shut part way at once passes what the head behind Joukowsky's jump drives through it", () => {
  // Wylie and Streeter (1993), section 3.4: an orifice of effective opening tau passes V = tau sqrt(2 g (H - Hd) / K),
  // and the head behind the wave is H0 + (a / g)(v0 - V). Together, (K / 2 g tau^2) V^2 + (a / g) V - (K v0^2 / 2 g +
  // a v0 / g) = 0. Open, it passes the steady flow and nothing moves.
  const line = { ...LINE, valve: 'orifice', valveLoss: 0.2 },
    open = pipeTransient({ ...line, closure: () => 1 }, 1);
  for (const h of open.valveHead) assert.ok(Math.abs(h - open.valveHead[0]) < 1e-9, `the open valve's head ${h}`);
  for (const tau of [0.05, 0.3]) {
    const run = pipeTransient({ ...line, closure: (t) => (t > 0 ? tau : 1) }, 0.9),
      a = LINE.waveSpeed,
      v0 = LINE.velocity,
      k = line.valveLoss,
      p2 = k / (2 * g * tau * tau),
      p1 = a / g,
      p0 = -((k * v0 * v0) / (2 * g) + (a * v0) / g),
      v = (-p1 + Math.sqrt(p1 * p1 - 4 * p2 * p0)) / (2 * p2),
      jump = (a * (v0 - v)) / g,
      at = run.valveHead[Math.round(0.5 / run.step)] - run.valveHead[0];
    assert.ok(Math.abs(at - jump) < 2e-3 * jump, `tau ${tau}: the head rose ${at} m, the closed form ${jump} m`);
  }
});

test("a full-bore ball valve's opening is AVK's measured flow coefficient against its angle", () => {
  // AVK IPV series 6142, 1 inch: 0, 3, 5, 9, 15, 23, 35, 58, 77 and 90 Cv at 0 to 90 degrees open.
  const cv = [0, 3, 5, 9, 15, 23, 35, 58, 77, 90];
  for (let k = 0; k <= 9; k++) assert.ok(Math.abs(ballValveOpening(k / 9) - cv[k] / 90) < 1e-12, `${10 * k} degrees`);
  assert.ok(Math.abs(ballValveOpening(0.5) - (15 + (23 - 15) * 0.5) / 90) < 1e-12, 'between rows, linearly');
  assert.equal(ballValveOpening(-1), 0);
  assert.equal(ballValveOpening(2), 1);
  // Driven through the stroke, the valve holds most of the flow until late: the head rises in the last third of the 9 ms.
  const run = pipeTransient({ ...LINE, valve: 'orifice', closeTime: 0.009, reaches: 2000 }, 0.012),
    rise = (t) => run.valveHead[Math.round(t / run.step)] - run.valveHead[0];
  assert.ok(rise(0.006) < 0.5 * rise(0.0115), `at 6 ms ${rise(0.006)} m of ${rise(0.0115)} m`);
});

test('a run is finite and bit for bit repeatable across its range, and out of it is refused with a coded error', () => {
  const runs = [
    { ...LINE, velocity: 10, reservoirHead: 50, friction: 'unsteady', cavitation: 'gas' },
    { ...LINE, length: 2, diameter: 0.005, waveSpeed: 300, reservoirHead: 15, velocity: 3 },
    { ...LINE, length: 20000, diameter: 3, waveSpeed: 1000, reservoirHead: 300, velocity: 2, reaches: 400 },
  ];
  for (const input of runs) {
    const a = pipeTransient(input, 2),
      b = pipeTransient(input, 2);
    assert.ok(a.valveHead.every(Number.isFinite) && a.valveCavity.every((v) => v > 0), 'finite heads, positive gas');
    assert.deepEqual(a.valveHead, b.valveHead);
    assert.deepEqual(a.midpointHead, b.midpointHead);
  }
  const bad = [
    { ...LINE, reaches: 1 },
    { ...LINE, friction: 'brunone' },
    { ...LINE, cavitation: 'vapour' },
    { ...LINE, gasFraction: 0 },
    { ...LINE, momentumCorrection: 2 },
    { ...LINE, waveSpeed: -1 },
    { ...LINE, reservoirHead: -20, velocity: 0.1 },
    { ...LINE, closure: () => 2 },
    { ...LINE, valve: 'ball' },
    { ...LINE, valve: 'orifice', valveLoss: 0 },
  ];
  for (const input of bad) assert.throws(() => pipeTransient(input, 1), refused, JSON.stringify(input));
  assert.throws(() => pipeTransient(LINE, 0), refused);
  assert.equal(WATER.density > 990, true);
});
