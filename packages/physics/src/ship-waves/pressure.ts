// SEA-04 piece 1c: the steady panel solution handed to a linear surface-wave grid as a moving surface pressure.
//
// Clean room (docs/clean-room.md, "SEA-04 impermeable advancing hull", piece c). A WakeSolver evolves the linearized
// surface (Tessendorf 1999-2004, eq. 14 and 19): d phi/dt = -g h - p / rho, dh/dt = K phi with K = k tanh(k D). A
// pressure moving at U along +x holds, in its own frame, the steady pattern whose transform obeys
//   -U^2 kx^2 h / K = -g h - p / rho,   so   p = rho h (U^2 kx^2 / K - g)
// (the same algebra as the Kelvin wake of a moving pressure, Darmon, Benzaquen and Raphael 2014, solved the
// other way round). The map from h to p multiplies each mode by a finite factor, so it is well posed: the
// panel tier's elevation, with the waterplane filled by its waterline height, gives the pressure that makes the grid
// carry the same pattern. Away from the hull the panel pattern obeys the uniform-stream condition to within its
// discretization, so p falls off there (to about 6 % of its waterplane RMS a quarter length out on the Wigley); it is
// kept inside that band and set to 0 beyond it, which also drops the jump where the panel domain ends.
import { RealFft2 } from '@margoengine/math/fft';
import { cos, hypot } from '@margoengine/math/pinned';
import {
  type HullForm,
  type SteadyWaveOptions,
  type SteadyWaves,
  range,
  shipWavesError,
  steadyShipWaves,
} from './steady.js';

/** What {@link shipPressure} takes: the steady solve's options, the water's density and the sampling of the pressure. */
export interface ShipPressureOptions extends SteadyWaveOptions {
  /** Density of the water, kg/m^3. Default 1025. */
  readonly density?: number;
  /** Spacing of the grid the pressure is made on, m, from length / 1000 to length / 8. Default length / 60. */
  readonly cellSize?: number;
  /** How far out from the waterplane the pressure is kept, m, from 0 to the solve's `side`. Default length / 4. */
  readonly band?: number;
}

/** The equivalent surface pressure of a hull under way, in the hull's frame (stem at +length / 2, moving along +x). */
export interface ShipPressure {
  /** The steady panel solution it was made from. */
  readonly waves: SteadyWaves;
  /** Surface pressure, Pa, at (x, z); 0 farther than `band` from the waterplane. Bilinear between grid cells. */
  pressure(x: number, z: number): number;
  /** The grid spacing it was made on, m. */
  readonly cellSize: number;
  /** The band kept round the waterplane, m. */
  readonly band: number;
}

function fftLength(n: number): number {
  for (let m = Math.max(4, n + (n % 2)); ; m += 2) {
    let r = m;
    for (const q of [2, 3, 5]) while (r % q === 0) r /= q;
    if (r === 1) return m;
  }
}

/**
 * Solves the hull's steady waves ({@link steadyShipWaves}) and turns them into the moving surface pressure that makes a
 * linear surface-wave grid (a `WakeSolver`) carry the same pattern. Deep water, as the panel solve.
 *
 * @example
 * ```ts
 * import { shipPressure } from '@margoengine/physics/ship-waves';
 * const L = 2.5, B = 0.25, T = 0.156;
 * const wigley = { length: L, draft: T, halfBreadth: (x: number, d: number) => (B / 2) * (1 - (2 * x / L) ** 2) * (1 - (d / T) ** 2) };
 * const patch = shipPressure(wigley, { speed: 1.32, density: 1000 });
 * console.log(patch.pressure(L / 2, 0)); // Pa under the stem
 * ```
 */
export function shipPressure(hull: HullForm, options: ShipPressureOptions): ShipPressure {
  const L = hull?.length,
    U = options?.speed,
    g = options?.gravity ?? 9.80665;
  const rho = range('density', options.density, 1, 20000, 1025);
  const c = range('cellSize', options.cellSize, L / 1000, L / 8, L / 60);
  const side = (options.side ?? 0.4) * L;
  const band = range('band', options.band, 0, side, L / 4);
  const waves = steadyShipWaves(hull, options);
  const up = L / 2 + (options.upstream ?? 0.3) * L,
    down = -L / 2 - (options.downstream ?? 0.5) * L;
  const nx = fftLength(Math.ceil((2 * (up - down)) / c)),
    nz = fftLength(Math.ceil((4 * side + 2 * hull.halfBreadth(0, 0)) / c));
  if (nx > 4096 || nz > 4096)
    throw shipWavesError(
      `ship-waves: the pressure grid needs ${nx} by ${nz} cells, over 4,096 a side; pass a larger cellSize.`,
    );
  const x0 = (up + down) / 2 - (nx * c) / 2,
    z0 = -(nz * c) / 2;
  const breadth = new Float64Array(nx);
  for (let i = 0; i < nx; i++) {
    const x = x0 + (i + 0.5) * c;
    breadth[i] = Math.abs(x) < L / 2 ? hull.halfBreadth(x, 0) : 0;
  }
  // The panel elevation on its own domain, the waterline height across the waterplane, 0 outside (padded twice over).
  const field = new Float64Array(nx * nz);
  for (let i = 0; i < nx; i++) {
    const x = x0 + (i + 0.5) * c;
    if (x > up || x < down) continue;
    const wl = Math.abs(x) < L / 2 ? waves.waterline(x) : 0;
    for (let j = 0; j < nz; j++) {
      const z = Math.abs(z0 + (j + 0.5) * c);
      if (z > breadth[i]! + side) continue;
      field[i + nx * j] = z <= breadth[i]! ? wl : waves.elevation(x, z);
    }
  }
  // The panel solve resolves nothing shorter than its free-surface spacing: past that wavenumber the elevation is its
  // interpolation, which the factor (growing as k) would turn into short divergent waves. Taper from half of it.
  const cut = Math.PI / (options.spacing ?? Math.min(waves.wavelength / 12, L / 30));
  const fft = new RealFft2(nx, nz),
    spectrum = fft.forward(field),
    half = nx / 2 + 1;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < half; i++) {
      const kx = (2 * Math.PI * i) / (nx * c),
        kz = (2 * Math.PI * (j <= nz / 2 ? j : j - nz)) / (nz * c);
      const k = hypot(kx, kz);
      // Deep water, K = k; the mean (k = 0) is held by hydrostatics alone.
      const taper = k <= cut / 2 ? 1 : k >= cut ? 0 : 0.5 * (1 + cos(Math.PI * ((2 * k) / cut - 1)));
      const factor = taper * rho * (k > 0 ? (U * U * kx * kx) / k - g : -g),
        m = 2 * (i + half * j);
      spectrum[m]! *= factor;
      spectrum[m + 1]! *= factor;
    }
  const p = fft.inverse(spectrum);
  for (let i = 0; i < nx; i++) {
    const x = x0 + (i + 0.5) * c,
      out = Math.max(0, Math.abs(x) - L / 2);
    for (let j = 0; j < nz; j++) {
      const z = Math.abs(z0 + (j + 0.5) * c);
      if (hypot(out, Math.max(0, z - breadth[i]!)) > band) p[i + nx * j] = 0;
    }
  }
  return Object.freeze({
    waves,
    cellSize: c,
    band,
    pressure(x: number, z: number): number {
      const u = (x - x0) / c - 0.5,
        v = (z - z0) / c - 0.5;
      if (!(u >= 0 && v >= 0 && u < nx - 1 && v < nz - 1)) return 0;
      const i = Math.floor(u),
        j = Math.floor(v),
        a = u - i,
        b = v - j,
        o = i + nx * j;
      return (1 - b) * ((1 - a) * p[o]! + a * p[o + 1]!) + b * ((1 - a) * p[o + nx]! + a * p[o + nx + 1]!);
    },
  });
}
