// Davidson and Goulbourne's network law fitted to Treloar's (1944) uniaxial test alone (tests/data/treloar-1944.json), and
// the 95% prediction interval of a new reading, for the membrane's and the cells' held-out checks
// (soft-membrane-treloar.test.js, soft-cells-network.test.js).
import { readFileSync } from 'node:fs';

const data = JSON.parse(readFileSync(new URL('./data/treloar-1944.json', import.meta.url), 'utf8'));
const MPA = 1e6;
export const MODES = {
  uniaxial: (l) => [l, 1 / Math.sqrt(l), 1 / Math.sqrt(l)],
  equibiaxial: (l) => [l, l, 1 / (l * l)],
  pureShear: (l) => [l, 1, 1 / l],
};
/** The measured points of a mode past the unloaded one: [stretches, nominal stress in Pa]. */
export const measured = (mode) =>
  data[mode].stretch.slice(1).map((l, k) => [MODES[mode](l), data[mode].stress[k + 1] * MPA]);

// The law's nominal stress along the first axis with none through the thickness, as Gc times one term and Ge times
// another: sigma_1 - sigma_3 = 2 W1 (l1^2 - l3^2) + l1 g'(l1) - l3 g'(l3), W1 = dW/dI1 and g = Ge (l + 1 / l).
function basis(lm, [a, , c]) {
  const [a2, c2] = [a * a, c * c],
    b2 = 1 / (a2 * c2),
    gap = 3 * lm * lm - (a2 + b2 + c2);
  if (!(gap > 0)) return null;
  const slope = (l) => 1 - 1 / (l * l);
  return [(2 * (1 / 6 + (lm * lm) / gap) * (a2 - c2)) / a, (a * slope(a) - c * slope(c)) / a];
}
export const nominal = ({ gc, ge, lm }, stretch) => {
  const terms = basis(lm, stretch);
  return gc * terms[0] + ge * terms[1];
};

// The fit: for each locking stretch on a grid of 0.01 the two moduli are a linear least-squares problem. A residual is
// weighed by its reading plus the first load Treloar recorded in the fitted test, so the small loads, read off to two
// figures, do not rule the fit.
const FLOOR = data.uniaxial.stress[1] * MPA;
export const weigh = (reading) => reading + FLOOR;
export function fitUniaxial() {
  const rows = measured('uniaxial');
  let best = null;
  for (let step = 430; step <= 900; step++) {
    const lm = step / 100,
      terms = rows.map(([stretch]) => basis(lm, stretch));
    if (terms.some((t) => t === null)) continue;
    let [s11, s12, s22, r1, r2] = [0, 0, 0, 0, 0];
    rows.forEach(([, reading], k) => {
      const w = 1 / weigh(reading) ** 2,
        [p, q] = terms[k];
      s11 += w * p * p;
      s12 += w * p * q;
      s22 += w * q * q;
      r1 += w * p * reading;
      r2 += w * q * reading;
    });
    const det = s11 * s22 - s12 * s12,
      gc = (r1 * s22 - r2 * s12) / det,
      ge = (r2 * s11 - r1 * s12) / det;
    if (!(gc > 0 && ge >= 0)) continue;
    const sse = rows.reduce(
      (sum, [, reading], k) => sum + ((gc * terms[k][0] + ge * terms[k][1] - reading) / weigh(reading)) ** 2,
      0,
    );
    if (!best || sse < best.sse) best = { gc, ge, lm, sse };
  }
  return best;
}

// The 95% prediction interval of a new reading: t sqrt(s^2 (1 + j^T (J^T J)^-1 j)), with J the weighed sensitivities of
// the 13 fitted readings to (Gc, Ge, lm), j those of the new one, s^2 the residual variance at 13 - 3 degrees of freedom
// and t(0.975, 10) = 2.228. A mode that leans on a constant the uniaxial test fixes poorly has the wider interval.
const STUDENT_T = 2.228;
export function predictionInterval(fit) {
  const sensitivity = (stretch, reading) => {
    const terms = basis(fit.lm, stretch),
      e = 1e-5,
      slope = (nominal({ ...fit, lm: fit.lm + e }, stretch) - nominal({ ...fit, lm: fit.lm - e }, stretch)) / (2 * e);
    return [terms[0], terms[1], slope].map((v) => v / weigh(reading));
  };
  const a = [0, 1, 2].map(() => [0, 0, 0]);
  for (const [stretch, reading] of measured('uniaxial')) {
    const j = sensitivity(stretch, reading);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) a[r][c] += j[r] * j[c];
  }
  const minor = (r, c) => {
    const [r0, r1] = [0, 1, 2].filter((k) => k !== r),
      [c0, c1] = [0, 1, 2].filter((k) => k !== c);
    return a[r0][c0] * a[r1][c1] - a[r0][c1] * a[r1][c0];
  };
  const det = a[0][0] * minor(0, 0) - a[0][1] * minor(0, 1) + a[0][2] * minor(0, 2),
    inverse = [0, 1, 2].map((r) => [0, 1, 2].map((c) => (((r + c) % 2 ? -1 : 1) * minor(c, r)) / det)),
    variance = fit.sse / (13 - 3);
  return (stretch, reading) => {
    const j = sensitivity(stretch, reading);
    let leverage = 0;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) leverage += j[r] * inverse[r][c] * j[c];
    return STUDENT_T * Math.sqrt(variance * (1 + leverage)) * weigh(reading);
  };
}
