import { MargoError } from '@margoengine/math/errors';
import { cos, exp, hypot, pow, sin } from '@margoengine/math/pinned';
import type { HullPanelResponse } from './panels.js';

const AXES = 6;
const MATRIX = AXES * AXES;
const MODE_COUNT = 60;
const FIT_SWEEPS = 360;
const DAMPING_RATIO = 0.12;

/** Reconstruct a symmetric matrix from the nonnegative eigenvalues of its cyclic Jacobi decomposition. */
function positiveResidue(matrix: Float64Array, vectors: Float64Array, out: Float64Array): void {
  vectors.fill(0);
  for (let i = 0; i < AXES; i++) vectors[i * (AXES + 1)] = 1;
  for (let sweep = 0; sweep < 12; sweep++) {
    let rotated = false;
    for (let i = 0; i < AXES; i++) {
      for (let j = i + 1; j < AXES; j++) {
        const ij = i * AXES + j;
        const cross = matrix[ij]!;
        const ii = i * (AXES + 1);
        const jj = j * (AXES + 1);
        const first = matrix[ii]!;
        const second = matrix[jj]!;
        if (Math.abs(cross) <= Number.EPSILON * (Math.abs(first) + Math.abs(second))) continue;
        rotated = true;
        const split = (second - first) / (2 * cross);
        const t = (split >= 0 ? 1 : -1) / (Math.abs(split) + hypot(split, 1));
        const c = 1 / hypot(t, 1);
        const s = t * c;
        matrix[ii] = first - t * cross;
        matrix[jj] = second + t * cross;
        matrix[ij] = matrix[j * AXES + i] = 0;
        for (let k = 0; k < AXES; k++) {
          const ki = k * AXES + i;
          const kj = k * AXES + j;
          if (k !== i && k !== j) {
            const a = matrix[ki]!;
            const b = matrix[kj]!;
            matrix[ki] = matrix[i * AXES + k] = c * a - s * b;
            matrix[kj] = matrix[j * AXES + k] = s * a + c * b;
          }
          const a = vectors[ki]!;
          const b = vectors[kj]!;
          vectors[ki] = c * a - s * b;
          vectors[kj] = s * a + c * b;
        }
      }
    }
    if (!rotated) break;
  }
  for (let i = 0; i < AXES; i++) {
    for (let j = i; j < AXES; j++) {
      let value = 0;
      for (let k = 0; k < AXES; k++) {
        const eigenvalue = Math.max(0, matrix[k * (AXES + 1)]!);
        value += eigenvalue * vectors[i * AXES + k]! * vectors[j * AXES + k]!;
      }
      out[i * AXES + j] = out[j * AXES + i] = value;
    }
  }
}

interface Residue {
  readonly frequency: number;
  readonly residue: Float64Array;
}

interface PanelMode {
  readonly residue: Float64Array;
  readonly xx: number;
  readonly xy: number;
  readonly yx: number;
  readonly yy: number;
  readonly positionDrive: number;
}

/**
 * Fit Perez and Fossen's complex radiation impedance, retaining the independently baked infinite-frequency mass.
 * Each basis is a damped oscillator s / (s² + 2 ζ Ω s + Ω²). A positive semidefinite residue gives that mode
 * a nonnegative quadratic storage energy, so a coupled fit cannot generate net work under prescribed motion.
 */
function fitPanelModes(table: HullPanelResponse): Residue[] {
  const { frequencies, samples, infiniteMass } = table;
  const scale = new Float64Array(AXES);
  for (let i = 0; i < AXES; i++) {
    const j = i * (AXES + 1);
    let reference = Math.abs(infiniteMass[j]!);
    for (let p = 0; p < frequencies.length; p++) {
      const sample = samples[p]!;
      reference = Math.max(reference, Math.abs(sample.addedMass[j]!), sample.damping[j]! / frequencies[p]!);
    }
    // Work in normalized coordinates so moments and linear forces enter the same fit.
    scale[i] = reference > 0 ? Math.sqrt(reference) : 1;
  }
  const units = Float64Array.from({ length: MATRIX }, (_, j) => scale[Math.floor(j / AXES)]! * scale[j % AXES]!);
  const residual = new Float64Array(2 * frequencies.length * MATRIX);
  for (let p = 0; p < frequencies.length; p++) {
    const sample = samples[p]!;
    const omega = frequencies[p]!;
    const at = 2 * p * MATRIX;
    for (let j = 0; j < MATRIX; j++) {
      residual[at + j] = (sample.addedMass[j]! - infiniteMass[j]!) / units[j]!;
      residual[at + MATRIX + j] = sample.damping[j]! / (omega * units[j]!);
    }
  }

  const lowest = frequencies[0]! / 2;
  const highest = frequencies.at(-1)! * 4;
  const poles = Array.from({ length: MODE_COUNT }, (_, n) => {
    const frequency = lowest * pow(highest / lowest, n / (MODE_COUNT - 1));
    const column = new Float64Array(2 * frequencies.length);
    let square = 0;
    for (let i = 0; i < frequencies.length; i++) {
      const wave = frequencies[i]!;
      const real = frequency * frequency - wave * wave;
      const imaginary = 2 * DAMPING_RATIO * frequency * wave;
      const denominator = real * real + imaginary * imaginary;
      const x = real / denominator;
      const y = imaginary / denominator;
      column[2 * i] = x;
      column[2 * i + 1] = y;
      square += x * x + y * y;
    }
    return { frequency, residue: new Float64Array(MATRIX), column, square };
  });
  const update = new Float64Array(MATRIX);
  const vectors = new Float64Array(MATRIX);
  const next = new Float64Array(MATRIX);
  for (let sweep = 0; sweep < FIT_SWEEPS; sweep++) {
    for (const { residue, column, square } of poles) {
      update.set(residue);
      for (let i = 0; i < column.length; i++) {
        const divisor = column[i]! / square;
        const at = i * MATRIX;
        for (let j = 0; j < MATRIX; j++) update[j]! += divisor * residual[at + j]!;
      }
      positiveResidue(update, vectors, next);
      for (let j = 0; j < MATRIX; j++) {
        const delta = next[j]! - residue[j]!;
        for (let i = 0; i < column.length; i++) residual[i * MATRIX + j]! -= column[i]! * delta;
      }
      residue.set(next);
    }
  }
  return poles
    .filter(({ residue }) => residue.some((value) => value !== 0))
    .map(({ frequency, residue }) => ({
      frequency,
      residue: Float64Array.from(residue, (value, i) => value * units[i]!),
    }));
}

/** Exact oscillator recurrence for a body-frame velocity held over one tick. */
export function panelModes(table: HullPanelResponse, dt: number): PanelMode[] {
  return fitPanelModes(table).map(({ frequency, residue }) => {
    if (!(Number.isFinite(frequency) && frequency > 0 && residue.every(Number.isFinite)))
      throw new MargoError(
        'state',
        'Bake finite hull panel coefficients at representable frequencies before using passive radiation.',
      );
    const gamma = DAMPING_RATIO * frequency;
    const damped = Math.sqrt(frequency * frequency - gamma * gamma);
    const phase = damped * dt;
    const decay = exp(-gamma * dt);
    const cosine = decay * cos(phase);
    const sine = (decay * sin(phase)) / damped;
    const xx = cosine + gamma * sine;
    const scaledTime = frequency * dt;
    // The first terms of the unit-step displacement avoid subtraction of two rounded values near one.
    const positionDrive =
      scaledTime < 1e-3
        ? dt * dt * (0.5 - (gamma * dt) / 3 + ((4 * DAMPING_RATIO * DAMPING_RATIO - 1) * scaledTime * scaledTime) / 24)
        : (1 - xx) / (frequency * frequency);
    return {
      residue,
      xx,
      xy: sine,
      yx: -frequency * frequency * sine,
      yy: cosine - gamma * sine,
      positionDrive,
    };
  });
}

export const PANEL_MODE_WORDS = 2 * AXES;

/** Apply the mean oscillator output over this tick. Position and speed columns are both snapshot state. */
export function applyPanelModes(
  modes: readonly PanelMode[],
  state: Float64Array,
  velocity: readonly number[],
  force: number[],
  dt: number,
): void {
  for (let m = 0; m < modes.length; m++) {
    const { residue, xx, xy, yx, yy, positionDrive } = modes[m]!;
    const offset = m * PANEL_MODE_WORDS;
    for (let j = 0; j < AXES; j++) {
      const x = state[offset + j]!;
      const y = state[offset + AXES + j]!;
      const drive = velocity[j]!;
      const next = xx * x + xy * y + positionDrive * drive;
      const mean = (next - x) / dt;
      state[offset + j] = next;
      state[offset + AXES + j] = yx * x + yy * y + xy * drive;
      for (let i = 0; i < AXES; i++) force[i]! -= residue[i * AXES + j]! * mean;
    }
  }
}
