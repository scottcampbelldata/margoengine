// Run after building Physics: node packages/physics/scripts/hydro07-column-separation-measured.mjs
// The Adelaide column-separation apparatus against its measurements, as A. Bergant, U. Karadzic, J. Vitkovsky,
// I. Vusanovic and A. R. Simpson report them in "A discrete gas-cavity model that considers the frictional effects of
// unsteady pipe flow", Strojniski vestnik - J. Mech. Eng. 51(11), 692-710 (2005), section 3 (apparatus) and section 4
// (results, stated in the text): a 37.23 m copper pipe, 22.1 mm bore, sloping up 5.45% to a valve closed in 9 ms,
// wave speed 1319 m/s (measured), the upstream tank held at 22 m. Their gas fraction (1e-7) and momentum correction
// factors (1.0332 at 0.30 m/s, 1.0224 at 1.40 m/s) are used as stated; nothing is fitted.
// Measured: the maximum head at the valve, 95.6 m at 0.30 m/s and 210.9 m at 1.40 m/s; the first cavity at the valve
// lasting 0.318 s at 1.40 m/s. Their discrete gas cavity model gives 99.6 m and 95.1 m (quasi-steady and unsteady
// friction) at 0.30 m/s and 0.331 s and 0.325 s for the cavity. Transducers +-0.7%, valve timing +-0.1 ms.
// Their figures (read from the PDF's vector paths) put their unsteady model's 0.30 m/s peak at 97.0 m (Fig. 3, 32
// reaches) and 97.9 m (Fig. 4, 128 reaches), and their quasi-steady one at 99.7 m and 100.2 m.
import { pipeTransient, water } from '../dist/hydraulics.js';

const length = 37.23;
const base = {
  length,
  diameter: 0.0221,
  waveSpeed: 1319,
  roughness: 1.5e-6,
  elevation: [0, length * 0.0545],
  reservoirHead: 22,
  closeTime: 0.009,
  reaches: 128,
  liquid: water(20),
};

/** The run's maximum valve head and its first cavity at the valve (from 10 times its initial gas until it returns). */
function measure(run) {
  let max = -Infinity;
  for (const h of run.valveHead) max = Math.max(max, h);
  const g0 = run.valveCavity[0];
  let open = -1,
    close = -1;
  for (let i = 0; i < run.times.length; i++) {
    if (open < 0 && run.valveCavity[i] > 10 * g0) open = run.times[i];
    else if (open >= 0 && run.valveCavity[i] <= 10 * g0) {
      close = run.times[i];
      break;
    }
  }
  return { max, cavity: close - open };
}

for (const [velocity, beta, measured] of [
  [0.3, 1.0332, { max: 95.6 }],
  [1.4, 1.0224, { max: 210.9, cavity: 0.318 }],
])
  for (const friction of ['quasi-steady', 'unsteady']) {
    const run = pipeTransient({ ...base, velocity, friction, momentumCorrection: beta }, velocity > 1 ? 1.2 : 0.8),
      { max, cavity } = measure(run);
    console.log(
      `${velocity} m/s, ${friction}: maximum valve head ${max.toFixed(2)} m (measured ${measured.max})` +
        (measured.cavity ? `; first cavity ${cavity.toFixed(4)} s (measured ${measured.cavity})` : ''),
    );
  }
