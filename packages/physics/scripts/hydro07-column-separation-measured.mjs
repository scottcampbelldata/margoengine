// Run after building Physics: node packages/physics/scripts/hydro07-column-separation-measured.mjs
// The Adelaide column-separation apparatus against its measurements, as A. Bergant, U. Karadzic, J. Vitkovsky,
// I. Vusanovic and A. R. Simpson report them in "A discrete gas-cavity model that considers the frictional effects of
// unsteady pipe flow", Strojniski vestnik - J. Mech. Eng. 51(11), 692-710 (2005), section 3 (apparatus) and section 4
// (results): a 37.23 m copper pipe, 22.1 mm bore, sloping up 5.45% to a ball valve closed in 9 ms, wave speed 1319 m/s
// (measured), the upstream tank held at 22 m. Their gas fraction (1e-7) and momentum correction factors (1.0332 at
// 0.30 m/s, 1.0224 at 1.40 m/s) are used as stated. The valve is a full-bore ball valve turned at a steady rate over the
// 9 ms (the default `ballValveOpening`, from AVK's IPV series 6142 table), with the open loss of AVK's 1 inch valve,
// 90 Cv, on this pipe's flow. Nothing is fitted.
// Measured (text): the maximum head at the valve, 95.6 m at 0.30 m/s and 210.9 m at 1.40 m/s; the first cavity at the
// valve lasting 0.318 s at 1.40 m/s. Transducers +-0.7%, valve timing +-0.1 ms. Their text gives 99.6 m and 95.1 m for
// their model at 0.30 m/s (quasi-steady and unsteady friction) and 0.331 s and 0.325 s for the cavity; their figures,
// read from the PDF's vector paths, put their unsteady model's 0.30 m/s peak at 97.0 m (Fig. 3, 32 reaches) and 97.9 m
// (Fig. 4, 128 reaches).
// Traces: scripts/data/bergant2005-adelaide-traces.json holds the measured heads at the valve and the midpoint and the
// authors' two models' heads (Figs. 4 and 6, 128 reaches), every 2 ms; this prints the RMS of each model against the
// measurement over the whole record, and when each collapse pulse at the valve arrives.
import { readFileSync } from 'node:fs';
import { pipeTransient, water } from '../dist/hydraulics.js';

const traces = JSON.parse(readFileSync(new URL('./data/bergant2005-adelaide-traces.json', import.meta.url)));
const length = 37.23,
  diameter = 0.0221,
  area = (Math.PI * diameter * diameter) / 4,
  // The 1 inch valve's 90 Cv (US gal/min through it at 1 psi) as a loss in the pipe's velocity heads: dp = (Q / Cv)^2 psi.
  valveLoss = (2 * 6894.757 * ((area * 15850.32) / 90) ** 2) / water(20).density;
const base = {
  length,
  diameter,
  waveSpeed: 1319,
  roughness: 1.5e-6,
  elevation: [0, length * 0.0545],
  reservoirHead: 22,
  closeTime: 0.009,
  valveLoss,
  reaches: 128,
  liquid: water(20),
};

/** When each collapse pulse at the valve starts: the head past `above` after 0.1 s, pulses 20 ms or more apart. */
function pulses(head, step, above) {
  const starts = [];
  let last = -1;
  for (let i = 0; i < head.length; i++) {
    const t = i * step;
    if (t > 0.1 && head[i] > above) {
      if (t - last > 0.02) starts.push(t);
      last = t;
    }
  }
  return starts;
}

const rms = (a, b) => Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0) / a.length);

for (const [key, velocity, beta, above] of [
  ['0.30', 0.3, 1.0332, 45],
  ['1.40', 1.4, 1.0224, 100],
]) {
  const record = traces[key],
    span = (record.measured.valve.length - 1) * traces.step;
  for (const friction of ['quasi-steady', 'unsteady']) {
    const run = pipeTransient({ ...base, velocity, friction, momentumCorrection: beta }, span + 0.01),
      at = (series) => record.measured.valve.map((_, i) => series[Math.round((i * traces.step) / run.step)]),
      valve = at(run.valveHead),
      midpoint = at(run.midpointHead),
      theirs = friction === 'unsteady' ? record.authorsUnsteady : record.authorsQuasiSteady;
    let open = -1,
      close = -1;
    for (let i = 0; i < run.times.length; i++) {
      if (open < 0 && run.valveCavity[i] > 10 * run.valveCavity[0]) open = run.times[i];
      else if (open >= 0 && close < 0 && run.valveCavity[i] <= 10 * run.valveCavity[0]) close = run.times[i];
    }
    console.log(
      `${key} m/s, ${friction}: maximum valve head ${Math.max(...run.valveHead).toFixed(2)} m, first cavity ` +
        `${(close - open).toFixed(4)} s; RMS against the measurement ${rms(valve, record.measured.valve).toFixed(2)} m at ` +
        `the valve and ${rms(midpoint, record.measured.midpoint).toFixed(2)} m at the midpoint (the authors' ` +
        `${rms(theirs.valve, record.measured.valve).toFixed(2)} and ${rms(theirs.midpoint, record.measured.midpoint).toFixed(2)} m)`,
    );
    const ours = pulses(run.valveHead, run.step, above),
      measured = pulses(record.measured.valve, traces.step, above),
      authors = pulses(theirs.valve, traces.step, above);
    console.log(
      `  collapse pulses at ${ours.map((t) => t.toFixed(3)).join(', ')} s; measured ${measured.map((t) => t.toFixed(3)).join(', ')}; ` +
        `the authors' ${authors.map((t) => t.toFixed(3)).join(', ')}`,
    );
  }
}
