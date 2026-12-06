// The sea's surface and the water below it (SEA-02 of docs/physics-solvers.md; PA-11): a pure, synchronous query of the
// waves the wave solver's spectrum holds (`WaveSpectrumField`, SEA-01), so a hull, a fish, kelp and the drawn water all read
// one sea. The spectrum is synthesised as a sum of linear waves, one per frequency and direction bin of the spectrum, each
// with the amplitude its energy gives, a phase from the world's counter-based random numbers, its own frequency within its
// bin (single summation: E. R. Jefferys, "Directional seas should be ergodic", Applied Ocean Research 9(4), 1987, so a
// record at one place has the statistics of a real sea's), and the wavenumber of the finite-depth dispersion relation; the sum gives the height, its slope (the normal), and the water's orbital velocity at
// the surface and at any depth below it.
//
// Written from J. Tessendorf, "Simulating Ocean Water" (course notes, 1999-2004; read pages 3-4 to 3-12), the linearised
// potential flow of the surface:
// - the velocity is the gradient of a potential, u = grad phi (eq. 11), with Laplace's equation inside the water (eqs. 13
//   and 17-18) and, on the surface, d phi / dt = -g h (eq. 20);
// - the dispersion relation, omega^2 = g k for deep water (eq. 31) and omega^2 = g k tanh(k D) over a bottom D deep (eq.
//   32), solved here by the wave solver's `wavenumber`;
// - the surface as a sum of waves, h = sum A_i cos(k_i . x - omega_i t + phi_i) (eq. 30), and its slope as the sum of the
//   waves' slopes (the gradient of eq. 36, eq. 37).
// Below the surface each wave's potential solves Laplace's equation (eq. 18: d^2/dy^2 = k^2 for a wave of wavenumber k)
// with no flow through a flat bottom at depth D, so its depth profile is cosh(k (y + D)); eq. 20 fixes its size, phi =
// (A g / omega) cosh(k (y + D)) / cosh(k D) sin(theta). Its gradient with eq. 32 gives the orbital velocity
//   u = A omega cosh(k (y + D)) / sinh(k D) cos(theta) along k,   w = A omega sinh(k (y + D)) / sinh(k D) sin(theta),
// which at the surface is w = dh/dt (the surface moves with the water), and in deep water (k D large) both fall off as
// e^(k y). Each wave's amplitude comes from the spectrum's energy in its bin, A = sqrt(2 E df dtheta), so the surface's
// variance is the spectrum's m0 (`WaveSpectrumSample`: the variance is the sum of E df dtheta). The linearised Bernoulli
// equation (eq. 14, d phi / dt = -p / rho - g y with the density written out) gives the gauge pressure under the waves,
//   p = rho g (sum A cosh(k (y + D)) / cosh(k D) cos(theta) - y),
// the hydrostatic pressure plus each wave's dynamic pressure, falling off with depth as the velocity does.
//
// With `surfaceTension` each wave takes the capillary-gravity relation omega^2 = (g k + T k^3 / rho) tanh(k D) (Lamb 1932,
// art. 267) and its dynamic pressure rho omega^2 / (k tanh(k D)) = rho (g + T k^2 / rho) per unit height: the Laplace jump
// of the curved surface is in it.
//
// Accepted differences, by method: linear (first-order) waves, so crests and troughs are alike (no Stokes asymmetry and no
// breaking: SEA-13 and FLUID-03); the orbital velocity between the still-water level and a crest takes its value at the
// still-water level (linear theory has none above it); a flat bottom under each place, at the spectrum's depth; the spectrum
// is read at one place (`at`) and taken for the whole sea until `refresh()`, or with `across` at the nodes of a grid, each
// wave's amplitude blended between them (a slowly varying wave train: every place keeps every wave's wavenumber and phase,
// G. B. Whitham, "A general approach to linear and non-linear dispersive waves using a Lagrangian", J. Fluid Mech. 22,
// 1965; F. P. Bretherton and C. J. R. Garrett, "Wavetrains in inhomogeneous moving media", Proc. R. Soc. A 302, 1968;
// summed as the amplitude field of S. Jeschke et al., "Water Surface Wavelets", ACM Trans. Graph. 37(4), 2018), so the
// wavelengths are those of the depth at `at`. Water under 1 mm holds no waves; places
// beyond 1e9 m of the cell and times beyond 1e10 s are refused (KB-SEA-EXTREMES1, tests/sea-extremes.test.js).
import type {
  FlowCell,
  FlowField,
  FlowSample,
  SeaSurface,
  SeaSurfaceSample,
  SeaWater,
  WaveSpectrumField,
  WaveSpectrumSample,
} from '@margoengine/math/fields';
import { MargoError } from '@margoengine/math/errors';
import { DEFAULT_GRAVITY, gravityMagnitude } from '@margoengine/math/gravity';
import { cos, exp, pow, sin } from '@margoengine/math/pinned';
import { philox } from '@margoengine/math/random';
import { LineSink, type LoadLines } from '../loads/debug-lines.js';
import { bandWidth, jonswap, oneLessExp, peakFrequency, significantHeight, wavenumber } from '../waves/spectral.js';
import { loadSeaKernel, SEA_BATCH, SEA_OUT, type SeaKernel, type SeaNativeWork } from './surface-kernel.js';
import { bakeKeyText } from '../ship-ride/bake-format.js';

export type { SeaNativeWork, SeaNativeWorkerWork } from './surface-kernel.js';

/** Options of {@link SpectralSea.load}: the native sea's participants. */
export interface SpectralSeaNativeOptions {
  /**
   * Participants that split a batch ({@link SpectralSea.sampleMany}): 1 (the caller alone), 2 or 4 (the caller and
   * helper workers, which need shared Wasm memory: Node, or a cross-origin isolated browser). Default 1. A single query
   * always runs on the caller.
   */
  readonly threads?: 1 | 2 | 4;
  /** Cancels loading, and releases the helpers on abort. */
  readonly signal?: AbortSignal;
}

const TWO_PI = 6.283185307179586;
/**
 * A wave's phase brought into [0, 2 pi) before the pinned sin and cos, which answer only below 2^20 rad (a 1 Hz wave
 * passes that after 46 hours, or 260 km from the cell: KB-SEA-EXTREMES1). The phase itself is summed in doubles, so it
 * carries an error of a few ulp of |k . x| + |omega t|: 1e-6 rad at 1e10 rad.
 */
const turn = (theta: number): number => theta - TWO_PI * Math.floor(theta / TWO_PI);
/** The farthest place from the cell, m, and the latest time, s, a sea answers (a floating origin covers more). */
const FARTHEST = 1e9,
  LATEST = 1e10;
/** Newton steps that find the surface particle over a place on a choppy sea (it converges in 3 to 5 off a fold). */
const LABEL_STEPS = 24;
/** The shallowest water that holds waves, m (a sea over shallower water is flat). */
const WAVE_DEPTH = 1e-3;
/** The random-number stream of the waves' phases (an id of its own among the world's streams). */
const PHASE_STREAM = 0x5ea02;
/**
 * Order 2: waves interact up to this many times the peak frequency; at most this many of them (a pair table of 2.1
 * million pairs, six numbers a pair, 101 MB); and the Ursell number Hs Lp^2 / D^3 below which Stokes theory holds (Hedges 1995).
 */
const BOUND_CUT = 2.5,
  MAX_BOUND = 2048,
  URSELL_LIMIT = 40;

/** tanh(x) for x >= 0 with pinned exp (1 at and beyond 20, where it is 1 to double precision). */
const tanhOf = (x: number): number => (x < 20 ? oneLessExp(2 * x) / (1 + exp(-2 * x)) : 1);
/** 1 / sinh(x)^2 for x > 0: 4 e^(-2x) / (1 - e^(-2x))^2, keeping its digits for small x. */
const inverseSinh2 = (x: number): number => {
  const e = exp(-2 * x),
    q = oneLessExp(2 * x);
  return (4 * e) / (q * q);
};

// The debug view's colours: crests and troughs as the wake's (WakeSolver.debugRender), the surface velocity in orange.
const CREST = [0.4, 0.9, 1, 1] as const,
  TROUGH = [0.15, 0.3, 0.9, 1] as const,
  FLOW = [1, 0.6, 0.15, 1] as const;

/** What {@link SpectralSea.debugRender} draws: a square of the surface and its velocity. Every field has a default. */
export interface SeaDebugOptions {
  /** The time drawn, s. Default: the latest time the sea was asked about (0 before any), so a world's step shows. */
  readonly time?: number;
  /** The square's centre [x, z], m from the sea's cell. Default [0, 0]. */
  readonly centre?: readonly [number, number];
  /** The square's side, m, above 0. Default four wavelengths of the sea's largest wave (100 m for a flat sea). */
  readonly size?: number;
  /** Lines a side, a whole number 2 to 256. Default 33. */
  readonly lines?: number;
  /** Height exaggeration, 1 to 1000. Default 1 (true heights). */
  readonly exaggeration?: number;
  /**
   * Seconds of the surface's velocity each arrow shows (an arrow at every fourth point, from the surface along the
   * water's velocity there, current included), 0 to 1000; 0 draws none. Default 1.
   */
  readonly velocity?: number;
}

/** Options of {@link SpectralSea}. */
export interface SpectralSeaOptions {
  /** The waves: the wave solver's field (read at `at`) or one spectrum. */
  waves: WaveSpectrumField | WaveSpectrumSample;
  /**
   * Where the field's spectrum is read, m from its cell (default [0, 0]); with `across`, the place whose depth sets the
   * waves' wavenumbers and whose density the water takes.
   */
  at?: readonly [number, number];
  /**
   * A spectrum that varies across the scene: the field is read at the nodes of a grid and each wave's amplitude at a
   * place is blended between the four nodes around it (see {@link SeaGrid}). Needs a field as `waves`. Default none: the
   * spectrum at `at` everywhere.
   */
  across?: SeaGrid;
  /** The seed of the waves' phases: another seed is another sea of the same spectrum (default 1). */
  seed?: number;
  /** A current: a flow field of water added to the waves' motion (default none). */
  current?: FlowField;
  /**
   * The waves ride the current (default false; needs `current`): the spectrum is the sea as the water at `at` carries
   * it, each wave's frequency its intrinsic one, sigma, and at a fixed place each wave runs at its Doppler-shifted
   * frequency omega = sigma + k . U, U the current's horizontal velocity at `at` (read at the still-water level at t = 0
   * by `refresh()`, 50 m/s at most). The waves drift with the water as one sea: every query is the still sea's at x - U t
   * (Galilean, so order 2 and choppiness ride too) with U in the water's velocity, while an `across` grid stays put.
   * Without it the current only adds its velocity to the water's. A {@link SeaRide} instead makes the waves ride a
   * current that varies along one direction: they refract, change height by their wave action and are blocked.
   */
  ride?: boolean | SeaRide;
  /** Gravity's magnitude, m/s^2 (default the world's, as the wave solver uses). */
  gravity?: number;
  /** The water's temperature, K, when no current gives one (default 288.15). */
  temperature?: number;
  /**
   * Surface tension of the water, N/m, 0 or 0.01 to 0.1: with it each wave's wavenumber follows the capillary-gravity
   * dispersion relation, so a spectrum that runs to ripples of centimetres (`elfouhaily` of `@margoengine/physics/waves`,
   * pass `SEA_SURFACE_TENSION`, 0.0735) gives their true lengths, slopes and the pressure of the curved surface. Default
   * 0: gravity waves alone, which changes a 1 Hz wave's length by 1e-4 and the sea's long waves by less.
   */
  surfaceTension?: number;
  /**
   * Local surfaces added to the waves: a hull's wake ({@link WakeSolver}), or anything that samples a height, slope and
   * surface velocity at a point (default none). They add to `sample`, `elevation` and `pressure`, and to the water below
   * the surface where the patch gives its velocity there (`velocityAt`: a WakeSolver made with `waterBelow`).
   */
  patches?: readonly SeaPatch[];
  /** How the sea looks: its steepness and a swell mixed in (default the spectrum as it is). See {@link SeaLook}. */
  look?: SeaLook;
  /**
   * The order of the waves: 1, the fast tier, sums linear waves (crests and troughs alike); 2, the high-fidelity tier,
   * adds the bound waves every pair of the sea's waves up to 2.5 times its peak frequency drives at second order
   * (Sharma and Dean 1981 in Dalzell's 1999 form, finite depth and any directions), so crests stand higher and sharper and
   * troughs flatter, as measured seas' do. Order 2 adds to the height and slope (normal), and its bound potential to the
   * water's velocity (at the surface and below) and dynamic pressure, with the -rho |grad phi1|^2 / 2 of Bernoulli's
   * equation: so a hull's pressure integral carries the second-order loads, their mean and slow drift included (Pinkster
   * 1980). `waveComponents` then also gives the strongest bound waves, as many as `out` has room for, for a renderer
   * to draw. It costs a pair sum per sample (about n^2 / 2 for the n waves below the cut, an exponential a pair below the
   * still level) and is refused for more than 2048 waves below the cut or a sea whose Ursell number
   * Hs Lp^2 / D^3 is 40 or more (shallow water, where Stokes theory gives way to cnoidal waves: Hedges 1995). Default 1.
   */
  order?: 1 | 2;
  /**
   * The horizontal motion of the surface, 0 to 1 (Tessendorf's choppiness lambda): with it each surface particle sits at
   * its still position moved by lambda times its linear orbit, -A coth(k D) sin(theta) along each wave, and a query at
   * (x, z) answers for the particle that is there (found by Newton's method on the displacement). 1 is linear theory's own
   * surface particles (the Gerstner wave, Fournier and Reeves 1986), whose crests stand sharper and troughs flatter: in
   * deep water one wave's second harmonic is Stokes's, kA^2 / 2. The velocity is the particle's; the pressure is the
   * linear field at the particle's still position, the water below the linear field. Cannot be set with order 2, which
   * holds the bound waves this approximates. Water (`@margoengine/water`) draws the linear heights of `waveComponents`,
   * not this. Default 0.
   */
  choppiness?: number;
  /**
   * Whether `sample` and `sampleMany` also answer a choppy sea's fold, as {@link SpectralSeaSample}'s `jacobian` and
   * `foldDirection` (the meaning of `FFTOcean.sample`'s `jacobian`, so a foam pass reads either): the determinant
   * J = (1 + dDx/dx)(1 + dDz/dz) - (dDx/dz)(dDz/dx) of the surface particles' horizontal map over their still places
   * (Tessendorf 2001), 1 on an unmoved surface, under 1 where it is squeezed and 0 or less where it folds over itself, the
   * whitecap onset (Dupuy and Bruneton 2012), and the [x, z] axis it squeezes along. Summed from the waves in closed form,
   * no differences. Cannot be set with order 2, whose bound waves' horizontal motion is not summed. Default false.
   */
  fold?: boolean;
}

/**
 * A {@link SpectralSea}'s sample: the sea-surface sample, and with the sea's `fold` option its fold.
 *
 * ```ts
 * const sea = new SpectralSea({waves, choppiness: 0.8, fold: true});
 * const {jacobian, foldDirection} = sea.sample(12, -4, 30);
 * if (jacobian! < 0.3) spawnFoam(foldDirection!); // squeezed toward a fold: whitecap foam
 * ```
 */
export interface SpectralSeaSample extends SeaSurfaceSample {
  /**
   * With `fold`: the determinant of the horizontal displacement map's Jacobian at the particle there, 1 unmoved (and
   * always 1 at choppiness 0), below 1 squeezed, 0 or less folded (a whitecap's onset).
   */
  jacobian?: number;
  /**
   * With `fold`: the unit [x, z] axis the surface squeezes along there (the eigenvector of the map's smaller eigenvalue;
   * its sign carries no meaning and is chosen with x > 0, or z > 0 when x is 0), or [0, 0] where the squeeze has no axis
   * (an unmoved or evenly squeezed surface).
   */
  foldDirection?: [number, number];
}

/**
 * Look parameters of a {@link SpectralSea} for film: they reshape the spectrum the sea sums and keep it a sea that can be
 * (every wave linear, the energy accounted, each part no steeper than a real sea breaks at). A look that would make a part
 * steeper than DNV-RP-C205's limiting average steepness (2 pi Hs / (g Tp^2) at most 1/15 at a peak period of 8 s or less,
 * 1/25 at 15 s or more, linear between; times tanh(k_p D) over a bottom, after Miche 1944) is refused with a coded error
 * naming the largest steepness that passes.
 *
 * ```ts
 * const sea = new SpectralSea({waves, look: {steepness: 1.3, swell: {share: 0.4, period: 14, direction: 0.5}}});
 * sea.setLook({steepness: 0.8}); // live, for a calmer shot: the waves keep their phases
 * ```
 */
export interface SeaLook {
  /**
   * Multiplies every wave's height at its own length, so the sea's steepness (and its significant height) by the same
   * factor, 0 or more: 0 is a flat sea, 1 the spectrum's own. Default 1.
   */
  readonly steepness?: number;
  /** A swell mixed into the sea: a share of its energy moved into long-crested waves from afar. Default none. */
  readonly swell?: SeaSwell;
}

/** The swell of a {@link SeaLook}: a JONSWAP band with a narrow cos^(2s) spread, which takes a share of the sea's energy. */
export interface SeaSwell {
  /** The share of the sea's variance the swell holds, 0 to 1; the wind sea keeps the rest, so the height stays the same. */
  readonly share: number;
  /** The swell's peak period, s, within the spectrum's frequency grid. */
  readonly period: number;
  /** Direction the swell travels toward, radians from +x toward +z. */
  readonly direction: number;
  /**
   * The spreading exponent s of cos^(2s)(dtheta / 2) (Longuet-Higgins et al. 1963), 1 to 100: Goda and Suzuki (1975) give
   * 25 for swell after a short decay and 75 after a long one, 10 for wind waves. Default 25.
   */
  readonly spread?: number;
  /** The swell's JONSWAP peak enhancement, above 0. Default 3.3. */
  readonly peakedness?: number;
}

/** A local surface a sea adds to its waves (`SpectralSea` `patches`): a wake, a splash field. */
export interface SeaPatch {
  sample(
    x: number,
    z: number,
    out?: { height: number; slope: [number, number]; velocity: [number, number, number] },
  ): { height: number; slope: [number, number]; velocity: [number, number, number] };
  /**
   * The patch's water velocity at (x, y, z) below its surface, into `out` (optional: a WakeSolver made with
   * `waterBelow`). A sea adds it to its water's, so the water under a wake moves with it.
   */
  velocityAt?(x: number, y: number, z: number, out?: [number, number, number]): [number, number, number];
}

/**
 * A current that varies along one horizontal direction, for {@link SpectralSeaOptions.ride}: the sea reads its `current`
 * at `at` + s direction (on the still water at t = 0, at most 50 m/s) for each station s, takes it linear between the
 * stations and constant beyond them, and the waves ride it as a steady medium (Bretherton and Garrett 1968): each keeps
 * its frequency at a fixed place, omega = sigma + k . U at `at`, and its wavenumber across the direction (Snell's law),
 * so its wavenumber along the direction is the root of sigma(|k|) + k . U(s) = omega on its own branch (refraction, a
 * shortening against the current), its amplitude follows the wave action flux, A^2 (c_g k_n / k + U_n) / sigma held
 * (Longuet-Higgins and Stewart 1961), at most the Miche breaking height a wave (A k at most 0.142 pi tanh(k D)), and a
 * wave whose absolute group velocity along the direction reaches 0 (blocked by an opposing current, or turned by a
 * shear) has no amplitude from the next station on. The spectrum is the sea the water at `at` carries. Order 1 only
 * (order 2 is refused); the reflected wave at a turning point is not made.
 *
 * ```ts
 * const sea = new SpectralSea({waves, current, ride: {direction: [1, 0], stations: [-500, -250, 0, 250, 500]}});
 * sea.sample(400, 0, 10).height; // the waves where the current along x has changed
 * ```
 */
export interface SeaRide {
  /** The horizontal direction the current varies along, [x, z] (default [1, 0]); any length above 0, normalised. */
  readonly direction?: readonly [number, number];
  /**
   * Where the current is read, m along `direction` from `at`: 2 to 1024 finite numbers, increasing, within 1e9 m.
   * The tables of each wave are kept at them, so space them closer where the current changes faster.
   */
  readonly stations: ArrayLike<number>;
}

/**
 * The grid a {@link SpectralSea} reads a varying spectrum on (`across`): the wave field is read at nodes[0] x nodes[1]
 * nodes spaced evenly from `min` to `max` (m from the field's cell), and a wave's amplitude at a place is the bilinear
 * blend of its amplitudes at the four nodes around it, so the surface is continuous, a node's sea is its own spectrum's,
 * and the slopes carry the amplitude's gradient. Every place shares every wave's wavenumber and phase (a slowly varying
 * wave train, Whitham 1965; Bretherton and Garrett 1968), and the waves are the bins that hold energy at any node, each
 * as tall as its tallest node. Beyond the grid a place takes the nearest edge's amplitudes. `refresh()` reads every node
 * again.
 *
 * ```ts
 * const sea = new SpectralSea({waves: field, across: {min: [-2000, -2000], max: [2000, 2000], nodes: [9, 9]}});
 * sea.sample(1500, -300, 4).height; // the sea the field's spectrum gives there
 * ```
 */
export interface SeaGrid {
  /** The grid's corner of least x and z, m from the field's cell. */
  readonly min: readonly [number, number];
  /** The grid's corner of greatest x and z, m from the field's cell (above `min` on both axes). */
  readonly max: readonly [number, number];
  /**
   * Nodes along x and z, 2 to 65 each, at least 1 mm apart; the nodes times the sea's waves at most 4,194,304 (32 MB of
   * amplitudes). Default [9, 9].
   */
  readonly nodes?: readonly [number, number];
}

/** The most node amplitudes a sea's grid holds (nodes times waves). */
const MAX_GRID = 4_194_304;
// The fastest current a sea rides, m/s: the swiftest ocean and tidal currents run under 6 m/s (the Saltstraumen maelstrom).
const MAX_RIDE = 50;
// The most stations of a varying current, and the most station table entries (stations times waves).
const MAX_STATIONS = 1024,
  MAX_RIDE_TABLE = 4_194_304;
// Steps a station segment's march takes (refresh's rideTables), and the most Newton steps of a root.
const RIDE_STEPS = 16,
  RIDE_NEWTON = 50;

/** Refuses a spectrum that is not a finite grid of energies, or whose depth or density is out of range. */
function checkSpectrum(s: WaveSpectrumSample): void {
  const { frequencies: fs, directions: ds, energy } = s,
    nf = fs?.length ?? 0,
    nd = ds?.length ?? 0;
  if (!(nf >= 1 && nd >= 1 && energy?.length === nf * nd))
    throw seaError(
      `A wave spectrum holds frequencies x directions energies (got ${nf} x ${nd} and ${energy?.length}); pass the wave solver's sample.`,
    );
  for (let i = 0; i < nf; i++)
    if (!(Number.isFinite(fs[i]) && fs[i]! > 0 && (i === 0 || fs[i]! > fs[i - 1]!)))
      throw seaError(
        `A spectrum's frequencies are finite, above 0 and increasing (frequency ${i} is ${fs[i]} Hz); pass the wave solver's grid.`,
      );
  for (let j = 0; j < nd; j++)
    if (!Number.isFinite(ds[j]))
      throw seaError(`A spectrum's directions are finite radians (direction ${j} is ${ds[j]}).`);
  for (let i = 0; i < nf * nd; i++)
    if (!(Number.isFinite(energy[i]) && energy[i]! >= 0))
      throw seaError(
        `A spectrum's energies are finite and at least 0 (energy ${i} is ${energy[i]} m^2/Hz/rad); pass the wave solver's sample.`,
      );
  // Each wave's amplitude, sqrt(2 E df dtheta), must be a finite number too (an energy near the largest double times
  // a wide band is not).
  for (let i = 0; i < nf; i++) {
    const df = nf > 1 ? bandWidth(fs, i) : fs[i]!;
    for (let j = 0; j < nd; j++)
      if (!Number.isFinite(2 * energy[i * nd + j]! * df * (TWO_PI / nd)))
        throw seaError(
          `A spectrum's energy ${i * nd + j} (${energy[i * nd + j]} m^2/Hz/rad) gives a wave of no finite height; pass the wave solver's sample.`,
        );
  }
  if (!(s.depth >= 0)) throw seaError(`A spectrum's depth is at least 0 m, Infinity for deep water (got ${s.depth}).`);
  if (s.depth > 0 && !(Number.isFinite(s.density) && s.density > 0))
    throw seaError(`Water has a finite density above 0 (got ${s.density} kg/m^3); pass about 1025 for sea water.`);
}

/** A coded error of the sea, naming its fix, with the help link of margoengine.com/errors#physics-sea. */
const seaError = (fix: string): MargoError =>
  new MargoError('state', `Invalid sea. ${fix} See https://margoengine.com/errors#physics-sea`);

const isField = (waves: WaveSpectrumField | WaveSpectrumSample): waves is WaveSpectrumField =>
  typeof (waves as WaveSpectrumField).sample === 'function';

/** Refuses a place or time out of the sea's range (NaN included), naming the fix. */
function within(x: number, y: number, z: number, t: number): void {
  if (!(Math.abs(x) <= FARTHEST && Math.abs(y) <= FARTHEST && Math.abs(z) <= FARTHEST && Math.abs(t) <= LATEST))
    throw seaError(
      `A sea answers at finite places within ${FARTHEST} m of its cell and times within ${LATEST} s (got x ${x}, y ${y}, z ${z}, t ${t}); move the cell (a floating origin) or the clock's origin for more.`,
    );
}

/** Checks a look's numbers (its steepness against breaking is checked on the spectrum) and returns a frozen copy. */
function checkLook(look: SeaLook | undefined): SeaLook | undefined {
  if (look === undefined) return undefined;
  if (!look || typeof look !== 'object')
    throw seaError('A sea look is an object {steepness, swell}; pass one, or undefined for none.');
  const { steepness = 1, swell } = look;
  if (!(steepness >= 0 && Number.isFinite(steepness)))
    throw seaError(`A look's steepness is a finite factor of 0 or more (got ${steepness}); 1 keeps the spectrum's.`);
  if (swell === undefined) return Object.freeze({ steepness });
  if (!swell || typeof swell !== 'object')
    throw seaError("A look's swell is an object {share, period, direction}; pass one or leave it out.");
  const { share, period, direction, spread = 25, peakedness = 3.3 } = swell;
  if (!(share >= 0 && share <= 1))
    throw seaError(`A swell's share of the sea's energy is 0 to 1 (got ${share}); pass a fraction such as 0.3.`);
  if (!(period > 0 && Number.isFinite(period)))
    throw seaError(`A swell's period is finite seconds above 0 (got ${period}); pass one such as 14.`);
  if (!Number.isFinite(direction))
    throw seaError(`A swell's direction is finite radians (got ${direction}); pass the way it travels.`);
  if (!(spread >= 1 && spread <= 100))
    throw seaError(`A swell's spread exponent is 1 to 100 (got ${spread}); 25 is a swell after a short decay.`);
  if (!(peakedness > 0 && Number.isFinite(peakedness)))
    throw seaError(`A swell's peak enhancement is finite and above 0 (got ${peakedness}); 3.3 is JONSWAP's.`);
  return Object.freeze({
    steepness,
    swell: Object.freeze({ share, period, direction, spread, peakedness }),
  });
}

/**
 * A sea of linear waves synthesised from a wave spectrum: `sample(x, z, t)` gives the surface's height, normal and velocity,
 * and `water.sample(x, y, z, t)` the water's velocity at any depth. Pure and synchronous: the same place and time give the
 * same bits on every machine.
 *
 * ```ts
 * const sea = new SpectralSea({waves: jonswap({height: 2, period: 8, direction: 0}, spectrum)});
 * sea.sample(10, 0, 3.5).height;            // m above the still-water level
 * sea.water.sample(10, -4, 0, 3.5).velocity; // the water 4 m down
 * ```
 */
export class SpectralSea implements SeaSurface {
  readonly cell: FlowCell;
  /** The water below the surface. */
  readonly water: SeaWater;
  private readonly waves: WaveSpectrumField | WaveSpectrumSample;
  private readonly at: readonly [number, number];
  private readonly seed: number;
  private readonly current?: FlowField;
  private readonly g: number;
  private readonly temperature: number;
  private readonly tension: number;
  private spectrum!: WaveSpectrumSample;
  // One entry per wave with energy: amplitude, wavevector, its direction, frequency and phase.
  private amp = new Float64Array(0);
  private kx = new Float64Array(0);
  private kz = new Float64Array(0);
  private k = new Float64Array(0);
  private omega = new Float64Array(0);
  private phase = new Float64Array(0);
  // `ride`: each wave's seeded phase and its Doppler shift k . U, rad/s; `phase` is then the phase at the time localize
  // last set, basePhase - k . U t (basePhase itself without ride).
  private basePhase = new Float64Array(0);
  private doppler?: Float64Array;
  private readonly rides: boolean;
  // `ride` with stations: the unit direction and the stations; the block the native kernel stages (rideTables lays it
  // out); each wave's own kx and kz (kx and kz then hold the place's, which localize sets); the sea's capillarity, T / rho.
  private readonly varying?: { readonly nx: number; readonly nz: number; readonly stations: Float64Array };
  private rideBlock = new Float64Array(0);
  private kx0 = new Float64Array(0);
  private kz0 = new Float64Array(0);
  private capillarity = 0;
  // Each wave's dynamic pressure over the hydrostatic, omega^2 / (g k tanh(k D)): 1 + (T / rho) k^2 / g (1 with no tension).
  private lift = new Float64Array(0);
  // Each wave's coth(k D) at the surface: (1 + e^(-2 k D)) / (1 - e^(-2 k D)), 1 in deep water.
  private coth = new Float64Array(0);
  private count = 0;
  // Scratch of refresh: each direction's draw and the bin's waves in their seeded order.
  private lots = new Float64Array(0);
  private ranks = new Int32Array(0);
  private depth = Infinity;
  private waterDensity = 0;
  private readonly flow: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };
  private readonly patches: readonly SeaPatch[];
  // The look (checked and copied) and the energies it shapes the spectrum into.
  private seaLook?: SeaLook;
  private looked = new Float64Array(0);
  // Order 2: the first `bound` waves (those up to 2.5 f_p) interact; `pairs` holds, for i <= j in row order, the sum and
  // difference coefficients a_i a_j B+ and a_i a_j B- (halved and 0 on the diagonal), and cosAt / sinAt each wave's
  // cos and sin at the point being sampled.
  private readonly waveOrder: 1 | 2;
  private bound = 0;
  private pairs = new Float64Array(0);
  private cosAt = new Float64Array(0);
  private sinAt = new Float64Array(0);
  private readonly second = [0, 0, 0];
  // The bound potential's velocity (x, z, up) and -d phi2 / dt at a level (boundFlow), and one wave's orbital velocity.
  private readonly flow2 = [0, 0, 0, 0];
  private readonly orbital = [0, 0, 0];
  // The bound waves a renderer draws (waveComponents): the pair table entries in falling size, for `room` of them.
  private drawn?: { room: number; entries: Int32Array; rows: Int32Array };
  // Bernoulli's constant of an order-2 sea over the density, m^2/s^2: sum over the paired waves of w^2 A^2 / (4 sinh^2(k D))
  // (0 in deep water), so the mean level stays the still water's (the bound waves' mean level is 0).
  private bernoulli = 0;
  // Each paired wave's share of it, w^2 A^2 / (4 sinh^2(k D)), for a place's own (`across`).
  private bernoulliTerms = new Float64Array(0);
  // `across`: the grid (corner, spacing, nodes), each node's amplitude of each wave over the wave's (node-major), the
  // bin each wave came from, the latest node sample and every node's shaped energies; and a place's amplitudes (amps:
  // amp itself with no grid), their share of amp, and their x and z slopes (set by localize).
  private readonly grid?: { x0: number; z0: number; dx: number; dz: number; nx: number; nz: number };
  private ratios = new Float64Array(0);
  private bins = new Int32Array(0);
  private nodeSample?: WaveSpectrumSample;
  private nodeEnergies = new Float64Array(0);
  private amps = new Float64Array(0);
  private shares = new Float64Array(0);
  private gradX = new Float64Array(0);
  private gradZ = new Float64Array(0);
  // The native sea of SpectralSea.load (its sums are the TypeScript's, bit for bit), whether it has answered, and the
  // sums of a TypeScript query in the native layout (see surfaceSums).
  private native?: SeaKernel;
  private ran = false;
  private readonly sums = new Float64Array(SEA_OUT);
  private readonly many: SpectralSeaSample = {
    height: 0,
    normal: [0, 1, 0],
    velocity: [0, 0, 0],
    current: [0, 0, 0],
    depth: 0,
    density: 0,
  };
  // The latest time the sea was asked about: the debug view's default time.
  private latest = 0;
  // Choppiness, and the still position of the surface particle over the place last asked (its label).
  private readonly chop: number;
  // Whether a sample answers the fold (SpectralSeaOptions.fold).
  private readonly folds: boolean;
  private lx = 0;
  private lz = 0;
  private readonly local = {
    height: 0,
    slope: [0, 0] as [number, number],
    velocity: [0, 0, 0] as [number, number, number],
  };

  /**
   * @throws MargoError (code 'state', help link physics-sea) for waves that are neither a spectrum field nor a spectrum,
   * a spectrum that is not a finite grid of energies (see {@link SpectralSea.refresh}), or a gravity, seed, place,
   * temperature, current or patch out of range.
   */
  constructor(options: SpectralSeaOptions) {
    const {
      waves,
      at = [0, 0],
      seed = 1,
      current,
      gravity = gravityMagnitude(DEFAULT_GRAVITY),
      temperature = 288.15,
      surfaceTension = 0,
      patches = [],
      look,
      order = 1,
      choppiness = 0,
      across,
      ride = false,
      fold = false,
    } = options ?? ({} as never);
    if (typeof fold !== 'boolean') throw seaError(`A sea's fold is true or false (got ${fold}); pass a boolean.`);
    if (fold && order === 2)
      throw seaError(
        "An order-2 sea's bound waves move no surface particle sideways, so it has no fold to answer; pass order 1 with fold.",
      );
    this.folds = fold;
    if (typeof ride !== 'boolean' && !(ride !== null && typeof ride === 'object'))
      throw seaError(`A sea's ride is true, false or a SeaRide (got ${ride}); pass a boolean or {stations}.`);
    if (ride !== false && current === undefined)
      throw seaError(
        'A sea rides the current it is given; pass `current` (a flow field of water), or leave out `ride`.',
      );
    if (typeof ride === 'object') {
      const { direction = [1, 0], stations } = ride,
        length = Math.hypot(direction?.[0], direction?.[1]);
      if (!(length > 0 && length < Infinity))
        throw seaError(
          'A varying current runs along a finite direction [x, z] of length above 0; pass one, such as [1, 0].',
        );
      const m = stations?.length;
      if (!(Number.isInteger(m) && m >= 2 && m <= MAX_STATIONS))
        throw seaError(
          `A varying current is read at 2 to ${MAX_STATIONS} stations (got ${m}); pass \`stations\`, m along its direction.`,
        );
      const s = Float64Array.from(stations);
      for (let j = 0; j < m; j++)
        if (!(Math.abs(s[j]!) <= FARTHEST && (j === 0 || s[j]! > s[j - 1]!)))
          throw seaError(
            `A varying current's stations are finite, within ${FARTHEST} m and increasing (station ${j} is ${s[j]}); pass them in order.`,
          );
      if (order === 2)
        throw seaError(
          'An order-2 sea cannot ride a varying current (its bound waves need one wavenumber a wave); pass order 1, or ride: true.',
        );
      this.varying = { nx: direction[0] / length, nz: direction[1] / length, stations: s };
    }
    this.rides = ride === true;
    if (!(choppiness >= 0 && choppiness <= 1))
      throw seaError(`A sea's choppiness is 0 to 1 (got ${choppiness}); 1 is linear theory's own surface particles.`);
    if (choppiness > 0 && order === 2)
      throw seaError(
        'An order-2 sea holds its bound waves, which choppiness approximates; pass choppiness 0 with order 2, or order 1.',
      );
    this.chop = choppiness;
    if (order !== 1 && order !== 2)
      throw seaError(`A sea's order is 1 (linear waves) or 2 (with their bound waves) (got ${order}); pass one.`);
    this.waveOrder = order;
    if (!waves || typeof waves !== 'object')
      throw seaError('A sea needs its waves: pass a WaveSpectrumField or a spectrum as `waves`.');
    if (!(gravity > 0 && Number.isFinite(gravity)))
      throw seaError(
        `Gravity is a finite number above 0 (got ${gravity}); pass m/s^2 such as 9.81, or leave it out for the world's gravity.`,
      );
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      throw seaError(
        `A sea's seed is a whole number from 0 to 2^32 - 1 (got ${seed}); pass an integer seed in that range.`,
      );
    if (!(Number.isFinite(at?.[0]) && Number.isFinite(at?.[1])))
      throw seaError('A sea reads its spectrum at a finite [x, z]; pass `at`.');
    if (!(temperature > 0 && Number.isFinite(temperature)))
      throw seaError(
        `A water temperature is finite kelvin above 0 (got ${temperature}); pass kelvin such as 288.15 (15 C).`,
      );
    if (!(surfaceTension === 0 || (surfaceTension >= 0.01 && surfaceTension <= 0.1)))
      throw seaError(
        `A surface tension is 0 (gravity waves alone) or 0.01 to 0.1 N/m (got ${surfaceTension}); sea water is 0.0735.`,
      );
    if (current !== undefined && (typeof current.sample !== 'function' || current.medium !== 'water'))
      throw seaError('A current is a flow field of water (medium "water"); pass one, or none.');
    if (across !== undefined) {
      if (!isField(waves))
        throw seaError(
          'A sea reads its spectrum across a grid from a wave field; pass a WaveSpectrumField as `waves`, or leave out `across`.',
        );
      const { min, max, nodes = [9, 9] } = across ?? ({} as never),
        [nx, nz] = nodes ?? [];
      if (!(Number.isInteger(nx) && Number.isInteger(nz) && nx! >= 2 && nx! <= 65 && nz! >= 2 && nz! <= 65))
        throw seaError(
          `A sea's grid has 2 to 65 whole nodes along x and along z (got ${nx} x ${nz}); pass nodes such as [9, 9].`,
        );
      const far = (v: number | undefined): boolean => Math.abs(v as number) <= FARTHEST;
      if (!(far(min?.[0]) && far(min?.[1]) && far(max?.[0]) && far(max?.[1])))
        throw seaError(
          `A sea's grid has a finite min and max [x, z] within ${FARTHEST} m of the cell; pass them in m.`,
        );
      const dx = (max[0] - min[0]) / (nx! - 1),
        dz = (max[1] - min[1]) / (nz! - 1);
      if (!(dx >= 1e-3 && dz >= 1e-3))
        throw seaError(
          `A sea's grid runs from min to a max above it on both axes, its nodes at least 1 mm apart (got ${dx} by ${dz} m); pass a larger max or fewer nodes.`,
        );
      this.grid = { x0: min[0], z0: min[1], dx, dz, nx: nx!, nz: nz! };
    }
    this.waves = waves;
    this.at = [at[0], at[1]];
    this.seed = seed;
    this.current = current;
    this.g = gravity;
    this.temperature = temperature;
    this.tension = surfaceTension;
    if (!Array.isArray(patches) || patches.some((p) => typeof p?.sample !== 'function'))
      throw seaError("A sea's patches are surfaces with sample(x, z); pass WakeSolvers or none.");
    this.patches = patches;
    this.seaLook = checkLook(look);
    this.cell = isField(waves) ? waves.cell : [0, 0, 0];
    const sea = this;
    this.water = {
      medium: 'water',
      cell: this.cell,
      sample: (x, y, z, t, out) => sea.below(x, y, z, t, out),
    };
    this.refresh();
  }

  /** How many waves the sea sums (the bins of its spectrum that hold energy). */
  get waveCount(): number {
    return this.count;
  }

  /** The still-water depth the sea's waves feel, m (Infinity for deep water). */
  get stillDepth(): number {
    return this.depth;
  }

  /** Density of the water, kg/m^3 (the spectrum's: about 1000 fresh, 1025 sea; 0 on land). */
  get density(): number {
    return this.waterDensity;
  }

  /**
   * What shapes this sea past the linear waves `waveComponents` gives, for a bake's key (`@margoengine/physics/ship-ride`
   * `rideBakeKey`): its order, choppiness, fold, look, gravity, water temperature, surface tension, depth and density, so
   * a sea made steeper, second order or choppy keys apart from the linear one. A sea that rides a current, varies across
   * a grid or carries patches (a wake) holds state no key can read, and is refused (RangeError) rather than keyed without
   * it.
   */
  keyParts(): string[] {
    if (this.current !== undefined || this.patches.length || this.grid)
      throw new RangeError(
        'A bake key cannot read this sea: a current, a spectrum across a grid or patches (a wake) hold state outside its settings. Bake the ride on a sea of one spectrum.',
      );
    return [
      'sea',
      bakeKeyText(
        {
          order: this.waveOrder,
          choppiness: this.chop,
          fold: this.folds,
          look: this.seaLook ?? null,
          gravity: this.g,
          temperature: this.temperature,
          surfaceTension: this.tension,
          depth: this.depth,
          density: this.waterDensity,
        },
        'the sea',
      ),
    ];
  }

  /**
   * The same sea with its sums in Rust/Wasm SIMD (the sea-surface-kernel crate, loaded lazily): every query (`sample`,
   * `elevation`, `pressure`, `water`, `sampleMany`) gives the bits `new SpectralSea(options)` gives, and
   * {@link SpectralSea.sampleMany} splits its places among `threads` participants. Dispose it (`using`) when its users
   * finish; a disposed native sea refuses queries.
   * @throws MargoError (code 'state', help link physics-sea) for options `new SpectralSea` refuses; 'unsupported' for
   * threads other than 1, 2 or 4 or a sea too large for Wasm memory; 'failed' when the Wasm asset or the helpers cannot
   * start.
   */
  static async load(options: SpectralSeaOptions, native: SpectralSeaNativeOptions = {}): Promise<SpectralSea> {
    native.signal?.throwIfAborted();
    const sea = new SpectralSea(options),
      kernel = await loadSeaKernel(native);
    try {
      kernel.stage(sea.kernelState());
    } catch (error) {
      kernel[Symbol.dispose]();
      throw error;
    }
    sea.native = kernel;
    return sea;
  }

  /**
   * The native work of the last accepted query (a whole `sampleMany` call counts as one): places, linear wave terms,
   * bound-wave pair terms and the pair terms done two to an f64x2 lane, per participant. Undefined for a TypeScript sea
   * and before the first native query. Work counts, not timing, are the speed proof (`docs/limits.md`, "Sea surface").
   */
  readNativeWork(): SeaNativeWork | undefined {
    return this.native && this.ran ? this.native.workCounts() : undefined;
  }

  /** Releases a native sea's memory and helpers (nothing for a TypeScript sea). */
  [Symbol.dispose](): void {
    this.native?.[Symbol.dispose]();
  }

  /**
   * The surface at many places at time `t` s: `points` holds x, z pairs, m from the sea's cell; seven numbers a place go
   * into `out` (the height, the normal's x, y and z, and the surface velocity's x, y and z, current included), ten with
   * `fold` (then the jacobian and the fold direction's x and z), as {@link SpectralSea.sample} gives them, and `out` is
   * returned. A sea from {@link SpectralSea.load} sums the waves of
   * up to 4096 places a call natively, split among its participants.
   * @throws MargoError (code 'state', help link physics-sea) when `points` is not a Float64Array of x, z pairs, `out` is
   * not a Float64Array of seven (ten with `fold`) numbers a place, or a place or the time is out of range (all checked before any is
   * answered).
   */
  sampleMany(points: Float64Array, t: number, out?: Float64Array): Float64Array {
    if (!(points instanceof Float64Array && points.length % 2 === 0))
      throw seaError('sampleMany reads a Float64Array of x, z pairs; pass one.');
    const n = points.length / 2,
      stride = this.folds ? 10 : 7,
      into = out ?? new Float64Array(stride * n);
    if (!(into instanceof Float64Array && into.length >= stride * n))
      throw seaError(`sampleMany writes ${stride * n} numbers (${n} places); pass a Float64Array that long.`);
    within(0, 0, 0, t);
    for (let i = 0; i < n; i++) within(points[2 * i]!, 0, points[2 * i + 1]!, t);
    if (n === 0) return into;
    this.latest = t;
    const s = this.many,
      kernel = this.native;
    for (let start = 0; start < n; start += SEA_BATCH) {
      const m = Math.min(SEA_BATCH, n - start);
      if (kernel) {
        const staged = kernel.points();
        for (let i = 0; i < m; i++) {
          staged[3 * i] = points[2 * (start + i)]!;
          staged[3 * i + 1] = points[2 * (start + i) + 1]!;
          staged[3 * i + 2] = 0;
        }
        kernel.run(0, m, t, true, start > 0);
        this.ran = true;
      }
      for (let i = 0; i < m; i++) {
        const x = points[2 * (start + i)]!,
          z = points[2 * (start + i) + 1]!;
        if (kernel) this.finish(x, z, t, kernel.out(), SEA_OUT * i, s);
        else {
          this.surfaceSums(x, z, t, this.sums);
          this.finish(x, z, t, this.sums, 0, s);
        }
        const at = stride * (start + i);
        into[at] = s.height;
        into[at + 1] = s.normal[0];
        into[at + 2] = s.normal[1];
        into[at + 3] = s.normal[2];
        into[at + 4] = s.velocity[0];
        into[at + 5] = s.velocity[1];
        into[at + 6] = s.velocity[2];
        if (this.folds) {
          into[at + 7] = s.jacobian!;
          into[at + 8] = s.foldDirection![0];
          into[at + 9] = s.foldDirection![1];
        }
      }
    }
    return into;
  }

  /** The sea's waves as the native kernel stages them. */
  private kernelState() {
    return {
      amp: this.amp,
      kx: this.varying ? this.kx0 : this.kx,
      kz: this.varying ? this.kz0 : this.kz,
      k: this.k,
      omega: this.omega,
      phase: this.basePhase,
      doppler: this.doppler,
      varying: this.varying ? this.rideBlock : undefined,
      coth: this.coth,
      lift: this.lift,
      count: this.count,
      pairs: this.pairs,
      bound: this.bound,
      depth: this.depth,
      chop: this.chop,
      across: this.grid ? { ...this.grid, ratios: this.ratios } : undefined,
    };
  }

  /** A native query of one place: stages it, runs `mode` on the caller and returns the answers (the place's at 0). */
  private one(mode: number, x: number, z: number, y: number, t: number): Float64Array {
    const kernel = this.native!,
      staged = kernel.points();
    staged[0] = x;
    staged[1] = z;
    staged[2] = y;
    kernel.run(mode, 1, t, false);
    this.ran = true;
    return kernel.out();
  }

  /** Height of the surface at (x, z) at time `t`, m: the sum of the waves alone. */
  elevation(x: number, z: number, t: number): number {
    within(x, 0, z, t);
    this.latest = t;
    let h = 0;
    if (this.native) {
      const o = this.one(1, x, z, 0, t);
      h = o[2]! + o[11]!;
    } else {
      this.localize(x, z, t);
      this.label(x, z, t);
      const px = this.lx,
        pz = this.lz;
      for (let n = 0; n < this.count; n++)
        h += this.amps[n]! * cos(turn(this.kx[n]! * px + this.kz[n]! * pz - this.omega[n]! * t + this.phase[n]!));
      h += this.boundHeight(x, z, t, false);
    }
    for (const patch of this.patches) h += patch.sample(x, z, this.local).height;
    return h;
  }

  /**
   * The surface's height at many places at time `t`, m: `places` holds x, z pairs, `out` takes one height a place, each
   * the bits {@link SpectralSea.elevation} gives it. A sea from {@link SpectralSea.load} sums the waves of up to 4096
   * places a call natively, split among its participants.
   * @throws MargoError (code 'state', help link physics-sea) when `places` is not a Float64Array of `count` pairs, `out`
   * not a Float64Array of `count` numbers, or a place or the time is out of range (all checked before any is answered).
   */
  elevations(places: Float64Array, count: number, t: number, out: Float64Array): void {
    if (!(Number.isInteger(count) && count >= 0 && places instanceof Float64Array && places.length >= 2 * count))
      throw seaError(`elevations reads a Float64Array of ${count} x, z pairs; pass one that long.`);
    if (!(out instanceof Float64Array && out.length >= count))
      throw seaError(`elevations writes ${count} numbers; pass a Float64Array that long.`);
    within(0, 0, 0, t);
    for (let i = 0; i < count; i++) within(places[2 * i]!, 0, places[2 * i + 1]!, t);
    const kernel = this.native;
    if (!kernel) {
      for (let i = 0; i < count; i++) out[i] = this.elevation(places[2 * i]!, places[2 * i + 1]!, t);
      return;
    }
    this.latest = t;
    for (let start = 0; start < count; start += SEA_BATCH) {
      const m = Math.min(SEA_BATCH, count - start),
        staged = kernel.points();
      for (let i = 0; i < m; i++) {
        staged[3 * i] = places[2 * (start + i)]!;
        staged[3 * i + 1] = places[2 * (start + i) + 1]!;
        staged[3 * i + 2] = 0;
      }
      kernel.run(1, m, t, true, start > 0);
      this.ran = true;
      const answers = kernel.out();
      for (let i = 0; i < m; i++) {
        const x = places[2 * (start + i)]!,
          z = places[2 * (start + i) + 1]!;
        let h = answers[SEA_OUT * i + 2]! + answers[SEA_OUT * i + 11]!;
        for (const patch of this.patches) h += patch.sample(x, z, this.local).height;
        out[start + i] = h;
      }
    }
  }

  /** An order-2 sea's bound waves at (x, z, t): their height (0 at order 1), and with `slope` their slopes in second. */
  private boundHeight(x: number, z: number, t: number, slope: boolean): number {
    if (this.bound === 0) {
      this.second[0] = this.second[1] = this.second[2] = 0;
      return 0;
    }
    this.boundPhases(x, z, t);
    this.boundAt(slope);
    return this.second[0]!;
  }

  /** The paired waves' cos and sin at (x, z, t) into cosAt / sinAt. */
  private boundPhases(x: number, z: number, t: number): void {
    for (let n = 0; n < this.bound; n++) {
      const theta = turn(this.kx[n]! * x + this.kz[n]! * z - this.omega[n]! * t + this.phase[n]!);
      this.cosAt[n] = cos(theta);
      this.sinAt[n] = sin(theta);
      // With `across` the pair table's a_i a_j become the place's: each wave's cos and sin carry its share.
      if (this.grid) {
        this.cosAt[n]! *= this.shares[n]!;
        this.sinAt[n]! *= this.shares[n]!;
      }
    }
  }

  /**
   * Gauge pressure at (x, y, z) at time `t`, Pa: rho g (sum A K(y) cos(theta) - y), with K the waves' depth factor
   * cosh(k (y + D)) / cosh(k D) (e^(k y) in deep water) taken at the still-water level above it; 0 at the surface and above.
   */
  pressure(x: number, y: number, z: number, t: number): number {
    within(x, y, z, t);
    this.latest = t;
    if (!(this.waterDensity > 0)) return 0;
    const deep = !(this.depth < Infinity),
      // Below the bottom (a body dug into the sea floor) the waves' factor is the bottom's, so it stays finite.
      level = y < 0 ? (deep || y > -this.depth ? y : -this.depth) : 0;
    let dynamic = 0,
      h = 0,
      bound = 0,
      second = 0;
    this.localize(x, z, t);
    if (this.native) return this.nativePressure(x, y, z, this.one(2, x, z, y, t), 0);
    this.label(x, z, t);
    const px = this.lx,
      pz = this.lz,
      paired = this.bound > 0;
    let ux = 0,
      uz = 0,
      w = 0,
      tilt = 0;
    for (let n = 0; n < this.count; n++) {
      const k = this.k[n]!,
        theta = turn(this.kx[n]! * px + this.kz[n]! * pz - this.omega[n]! * t + this.phase[n]!),
        c = cos(theta);
      h += this.amps[n]! * c;
      const factor = deep
        ? exp(k * level)
        : (exp(k * level) + exp(-k * (level + 2 * this.depth))) / (1 + exp(-2 * k * this.depth));
      dynamic += this.amps[n]! * this.lift[n]! * factor * c;
      // The second-order terms hold the paired waves alone (the bound waves' set), so the pressure at the surface
      // they make is 0 to second order.
      if (paired && n < this.bound) {
        this.orbit(n, c, sin(theta), level);
        ux += this.orbital[0]!;
        uz += this.orbital[1]!;
        w += this.orbital[2]!;
        tilt += ((this.amps[n]! * this.lift[n]! * k) / this.coth[n]!) * c;
      }
    }
    bound = this.boundHeight(x, z, t, false);
    if (paired) {
      this.boundFlow(level);
      second = this.secondPressure(y, this.flow2[3]!, ux, uz, w, tilt);
    }
    return this.pressureAt(x, y, z, h, dynamic, bound, second);
  }

  /**
   * The pressure at many points at time `t`, Pa: `points` holds x, y, z triples (m from the sea's cell), `out` takes one
   * pressure a point, each the bits {@link SpectralSea.pressure} gives it. A sea from {@link SpectralSea.load} sums the
   * waves of up to 4096 points a call natively, split among its participants.
   * @throws MargoError (code 'state', help link physics-sea) when `points` is not a Float64Array of `count` triples, `out`
   * not a Float64Array of `count` numbers, or a point or the time is out of range (all checked before any is answered).
   */
  pressures(points: Float64Array, count: number, t: number, out: Float64Array): void {
    if (!(Number.isInteger(count) && count >= 0 && points instanceof Float64Array && points.length >= 3 * count))
      throw seaError(`pressures reads a Float64Array of ${count} x, y, z triples; pass one that long.`);
    if (!(out instanceof Float64Array && out.length >= count))
      throw seaError(`pressures writes ${count} numbers; pass a Float64Array that long.`);
    within(0, 0, 0, t);
    for (let i = 0; i < count; i++) within(points[3 * i]!, points[3 * i + 1]!, points[3 * i + 2]!, t);
    const kernel = this.native;
    if (!kernel || !(this.waterDensity > 0)) {
      for (let i = 0; i < count; i++) out[i] = this.pressure(points[3 * i]!, points[3 * i + 1]!, points[3 * i + 2]!, t);
      return;
    }
    this.latest = t;
    for (let start = 0; start < count; start += SEA_BATCH) {
      const m = Math.min(SEA_BATCH, count - start),
        staged = kernel.points();
      for (let i = 0; i < m; i++) {
        const at = 3 * (start + i);
        staged[3 * i] = points[at]!;
        staged[3 * i + 1] = points[at + 2]!;
        staged[3 * i + 2] = points[at + 1]!;
      }
      kernel.run(2, m, t, true, start > 0);
      this.ran = true;
      const answers = kernel.out();
      for (let i = 0; i < m; i++) {
        const at = 3 * (start + i),
          x = points[at]!,
          z = points[at + 2]!;
        this.localize(x, z, t);
        out[start + i] = this.nativePressure(x, points[at + 1]!, z, answers, SEA_OUT * i);
      }
    }
  }

  /** {@link SpectralSea.pressure} from a native point's answers at `at` (the place localized). */
  private nativePressure(x: number, y: number, z: number, o: Float64Array, at: number): number {
    const second =
      this.bound > 0 ? this.secondPressure(y, o[at + 14]!, o[at + 15]!, o[at + 16]!, o[at + 17]!, o[at + 18]!) : 0;
    return this.pressureAt(x, y, z, o[at + 2]!, o[at + 3]!, o[at + 11]!, second);
  }

  /** The pressure under the surface from its sums: the height, the dynamic part, the bound height and the second order. */
  private pressureAt(
    x: number,
    y: number,
    z: number,
    h: number,
    dynamic: number,
    bound: number,
    second: number,
  ): number {
    // A patch (a wake) raises the surface over the point: its height adds to the pressure as water above, the first order
    // of its own dynamic pressure at depths small next to its wavelengths.
    let local = 0;
    for (const patch of this.patches) local += patch.sample(x, z, this.local).height;
    // An order-2 sea's bound waves move the surface (its cut of the pressure); their dynamic pressure is second order.
    if (y >= h + bound + local) return 0;
    const p = this.waterDensity * this.g * (dynamic + local - y);
    return this.bound > 0 ? p + this.waterDensity * second : p;
  }

  /**
   * An order-2 sea's second-order pressure over the density at height y, m^2/s^2: Bernoulli's -d phi2 / dt - |grad
   * phi1|^2 / 2 at the level (y, or 0 above the still water) and Bernoulli's constant, and above the still water the
   * first-order pressure's Taylor term g y d/dy(sum A K cos theta) at 0: consistent to second order up to the crest, where
   * it is 0 (tests/sea-order2-flow.test.js).
   */
  private secondPressure(y: number, rate: number, ux: number, uz: number, w: number, tilt: number): number {
    return rate - 0.5 * (ux * ux + uz * uz + w * w) + this.bernoulliHere() + (y > 0 ? this.g * y * tilt : 0);
  }

  /** Wave n's orbital velocity at the level (0 or below) for its cos and sin there, into `orbital` (x, z, up). */
  private orbit(n: number, c: number, s: number, level: number): void {
    const a = this.amps[n]!,
      k = this.k[n]!,
      om = this.omega[n]!,
      rise = exp(k * level);
    let ch = rise,
      sh = rise;
    if (this.depth < Infinity) {
      // cosh(k (y + D)) / sinh(k D) and sinh(k (y + D)) / sinh(k D), written with decaying exponentials only; the
      // differences 1 - e^(-u) through oneLessExp, so shallow water and the water at the bottom keep their digits.
      const fall = exp(-k * (level + 2 * this.depth)),
        denominator = oneLessExp(2 * k * this.depth);
      ch = (rise + fall) / denominator;
      sh = (rise * oneLessExp(2 * k * (level + this.depth))) / denominator;
    }
    const horizontal = (a * om * ch * c) / k;
    this.orbital[0] = horizontal * this.kx[n]!;
    this.orbital[1] = horizontal * this.kz[n]!;
    this.orbital[2] = a * om * sh * s;
  }

  /**
   * The waves at time `t` s for a renderer (`WaterSea` of `@margoengine/water`): four numbers a wave into `out` (kx, kz in
   * rad/m, amplitude in m, and the phase at `t` in rad, so a wave's height at (x, z) is amplitude cos(kx x + kz z +
   * phase)); returns how many. The phase is worked out in doubles and brought into [0, 2 pi) before it is rounded to the
   * f32 of `out`, so a GPU summing these draws the surface `sample` gives, to f32 precision, at any time. An order-2
   * sea then writes its strongest bound waves into the room left in `out` (each pair's sum or difference wave, the
   * largest first, the same ones at every time), so the drawn crests carry the bound harmonics; with room for all of
   * them the drawn heights are `elevation`'s. A sea with `across` writes the amplitudes at `place` (default `at`), so
   * a renderer drawing one set of waves draws the sea of that place.
   * @throws MargoError (code 'state') when `out` is not a Float32Array of at least four numbers a wave, `t` is not
   * finite, or `place` is not a finite [x, z] within the sea's range.
   */
  waveComponents(t: number, out: Float32Array, place: readonly [number, number] = this.at): number {
    const n = this.count;
    if (!(out instanceof Float32Array && out.length >= 4 * n))
      throw seaError(`waveComponents writes ${4 * n} numbers (${n} waves); pass a Float32Array that long.`);
    if (!(Math.abs(t) <= LATEST))
      throw seaError(`waveComponents takes a finite time within ${LATEST} s (got ${t}); pass seconds.`);
    if (!(Math.abs(place?.[0]) <= FARTHEST && Math.abs(place?.[1]) <= FARTHEST))
      throw seaError(`waveComponents draws the sea at a finite [x, z] within ${FARTHEST} m of the cell; pass one.`);
    this.localize(place[0], place[1], t);
    for (let i = 0; i < n; i++) {
      const phase = this.phase[i]! - this.omega[i]! * t;
      out[4 * i] = this.kx[i]!;
      out[4 * i + 1] = this.kz[i]!;
      out[4 * i + 2] = this.amps[i]!;
      out[4 * i + 3] = phase - TWO_PI * Math.floor(phase / TWO_PI);
    }
    const room = Math.floor(out.length / 4) - n;
    if (this.bound === 0 || room <= 0) return n;
    const { entries, rows } = this.drawnBound(room),
      size = (this.bound * (this.bound + 1)) / 2;
    for (let m = 0; m < entries.length; m++) {
      const e = entries[m]!,
        i = rows[2 * m]!,
        j = rows[2 * m + 1]!,
        sign = e < size ? 1 : -1,
        a = this.grid ? this.pairs[e]! * this.shares[i]! * this.shares[j]! : this.pairs[e]!,
        phase =
          this.phase[i]! + sign * this.phase[j]! - (this.omega[i]! + sign * this.omega[j]!) * t + (a < 0 ? Math.PI : 0),
        at = 4 * (n + m);
      out[at] = this.kx[i]! + sign * this.kx[j]!;
      out[at + 1] = this.kz[i]! + sign * this.kz[j]!;
      out[at + 2] = Math.abs(a);
      out[at + 3] = phase - TWO_PI * Math.floor(phase / TWO_PI);
    }
    return n + entries.length;
  }

  /**
   * The `room` largest bound waves of the pair table (by |a_i a_j B|, ties to the earlier entry), largest first, and each
   * one's waves i, j; worked out once a refresh (a heap of `room`, one pass over the table) and kept.
   */
  private drawnBound(room: number): { entries: Int32Array; rows: Int32Array } {
    if (this.drawn?.room === room) return this.drawn;
    const b = this.bound,
      size = (b * (b + 1)) / 2,
      pairs = this.pairs,
      heap = new Int32Array(Math.min(room, 2 * size)),
      // Smaller first: a smaller size, or the later entry at an equal size.
      below = (e: number, f: number) => {
        const x = Math.abs(pairs[e]!),
          y = Math.abs(pairs[f]!);
        return x < y || (x === y && e > f);
      };
    let count = 0;
    const sift = (at: number) => {
      for (;;) {
        const l = 2 * at + 1,
          r = l + 1;
        let low = at;
        if (l < count && below(heap[l]!, heap[low]!)) low = l;
        if (r < count && below(heap[r]!, heap[low]!)) low = r;
        if (low === at) return;
        const keep = heap[at]!;
        heap[at] = heap[low]!;
        heap[low] = keep;
        at = low;
      }
    };
    for (let e = 0; e < 2 * size; e++) {
      if (pairs[e] === 0) continue;
      if (count < heap.length) {
        let at = count++;
        heap[at] = e;
        while (at > 0) {
          const up = (at - 1) >> 1;
          if (!below(heap[at]!, heap[up]!)) break;
          const keep = heap[at]!;
          heap[at] = heap[up]!;
          heap[up] = keep;
          at = up;
        }
      } else if (below(heap[0]!, e)) {
        heap[0] = e;
        sift(0);
      }
    }
    const entries = Array.from(heap.subarray(0, count)).sort((e, f) => (below(e, f) ? 1 : below(f, e) ? -1 : 0)),
      rows = new Int32Array(2 * count),
      // Row starts: pair (i, j >= i) is entry start(i) + j - i, start(i) = i b - i (i - 1) / 2.
      start = (i: number) => i * b - (i * (i - 1)) / 2;
    entries.forEach((e, m) => {
      const p = e < size ? e : e - size;
      let lo = 0,
        hi = b - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (start(mid) <= p) lo = mid;
        else hi = mid - 1;
      }
      rows[2 * m] = lo;
      rows[2 * m + 1] = lo + p - start(lo);
    });
    this.drawn = { room, entries: Int32Array.from(entries), rows };
    return this.drawn;
  }

  /** The sea's choppiness, 0 to 1: how far its surface particles move with their orbits (0, heights alone). */
  get choppiness(): number {
    return this.chop;
  }

  /**
   * The still position (lx, lz) of the surface particle over (x, z) at time t on a choppy sea: the root of
   * p + lambda xi(p) = x, xi = -sum A coth(k D) k / |k| sin(theta), by Newton's method with the displacement's Jacobian
   * (half a fixed-point step where the Jacobian's determinant is under 0.1, near a fold). (x, z) itself at choppiness 0.
   */
  private label(x: number, z: number, t: number): void {
    let px = x,
      pz = z;
    const l = this.chop,
      tolerance = 1e-9 + 4e-16 * (Math.abs(x) + Math.abs(z));
    for (let step = 0; l > 0 && step < LABEL_STEPS; step++) {
      let sx = 0,
        sz = 0,
        jxx = 0,
        jxz = 0,
        jzz = 0;
      for (let n = 0; n < this.count; n++) {
        const kx = this.kx[n]!,
          kz = this.kz[n]!,
          k = this.k[n]!,
          theta = turn(kx * px + kz * pz - this.omega[n]! * t + this.phase[n]!),
          f = (this.amps[n]! * this.coth[n]!) / k,
          s = sin(theta),
          c = cos(theta);
        sx -= f * kx * s;
        sz -= f * kz * s;
        jxx -= f * kx * kx * c;
        jxz -= f * kx * kz * c;
        jzz -= f * kz * kz * c;
      }
      const rx = px + l * sx - x,
        rz = pz + l * sz - z;
      if (rx * rx + rz * rz <= tolerance * tolerance) break;
      const axx = 1 + l * jxx,
        axz = l * jxz,
        azz = 1 + l * jzz,
        det = axx * azz - axz * axz;
      if (det > 0.1) {
        px -= (azz * rx - axz * rz) / det;
        pz -= (axx * rz - axz * rx) / det;
      } else {
        px -= 0.5 * rx;
        pz -= 0.5 * rz;
      }
    }
    this.lx = px;
    this.lz = pz;
  }

  /** The order of the sea's waves: 1 linear, 2 with their bound waves. */
  get order(): 1 | 2 {
    return this.waveOrder;
  }

  /** How many of the sea's waves pair into bound waves (0 at order 1): those up to 2.5 times its peak frequency. */
  get boundCount(): number {
    return this.bound;
  }

  /** The sea's look (a checked copy), or undefined for the spectrum as it is. */
  get look(): SeaLook | undefined {
    return this.seaLook;
  }

  /**
   * Sets the sea's look live (undefined for none) and reshapes its waves; each keeps its phase, so a shot can ease from
   * one look to another. Nothing changes when it throws.
   * @throws MargoError (code 'state', help link physics-sea) for a look out of range, or one that would make the sea or
   * its swell steeper than a real sea breaks at (the message names the largest steepness that passes).
   */
  setLook(look: SeaLook | undefined): this {
    const before = this.seaLook,
      next = checkLook(look);
    this.seaLook = next;
    try {
      this.refresh();
    } catch (error) {
      // refresh writes nothing when it throws; put the old look back so the sea stays as it was.
      this.seaLook = before;
      throw error;
    }
    return this;
  }

  /**
   * The energies the sea sums: the spectrum's, or with a look the wind sea's times steepness^2 (1 - share) plus the
   * swell's JONSWAP band holding steepness^2 share of the variance, spread as cos^(2s)(dtheta / 2) about its direction.
   * Refuses a look whose wind sea or swell would pass the limiting steepness; writes no state of the sea but its scratch.
   */
  private shape(s: WaveSpectrumSample): ArrayLike<number> {
    const look = this.seaLook;
    if (!look) return s.energy;
    const { frequencies: fs, directions: ds, energy } = s,
      nf = fs.length,
      nd = ds.length,
      steep = look.steepness ?? 1,
      swell = look.swell,
      share = swell ? swell.share : 0,
      hs = significantHeight(s);
    if (swell && !(1 / swell.period >= fs[0]! && 1 / swell.period <= fs[nf - 1]!))
      throw seaError(
        `A swell's period lies within the spectrum's grid, ${1 / fs[nf - 1]!} to ${1 / fs[0]!} s (got ${swell.period} s); pass one in it.`,
      );
    // The largest steepness factor each part passes at: the wind sea only when the look makes it steeper than it is.
    let allowed = Infinity;
    if (hs > 0 && steep * Math.sqrt(1 - share) > 1)
      allowed = Math.min(allowed, this.steepest(1 / peakFrequency(s), s.depth) / (hs * Math.sqrt(1 - share)));
    if (swell && hs > 0 && share > 0)
      allowed = Math.min(allowed, this.steepest(swell.period, s.depth) / (hs * Math.sqrt(share)));
    if (steep > allowed)
      throw seaError(
        `A look's steepness ${steep} makes ${swell && share > 0 ? 'the sea or its swell' : 'the sea'} steeper than a real sea breaks at (DNV-RP-C205); pass ${Math.floor(allowed * 1000) / 1000} or less.`,
      );
    const out = this.looked.length === energy.length ? this.looked : (this.looked = new Float64Array(energy.length)),
      wind = steep * steep * (1 - share);
    for (let n = 0; n < energy.length; n++) out[n] = wind * energy[n]!;
    const height = steep * hs * Math.sqrt(share);
    if (!swell || !(height > 0)) return out;
    const band = jonswap(
        { height, period: swell.period, direction: swell.direction, peakedness: swell.peakedness },
        { ...s, energy: new Float64Array(energy.length) },
        this.g,
      ).energy,
      weight = new Float64Array(nd),
      s2 = swell.spread ?? 25;
    let sum = 0;
    for (let j = 0; j < nd; j++) sum += weight[j] = pow((1 + cos(ds[j]! - swell.direction)) / 2, s2);
    // Each frequency keeps the band's energy and takes the narrow spread, so the swell's variance stays height^2 / 16.
    for (let i = 0; i < nf; i++) {
      let total = 0;
      for (let j = 0; j < nd; j++) total += band[i * nd + j]!;
      for (let j = 0; j < nd; j++) out[i * nd + j]! += (total * weight[j]!) / sum;
    }
    return out;
  }

  /**
   * The largest significant height over its peak wavelength a sea of peak period `tp` s reaches before it breaks:
   * DNV-RP-C205's limiting average steepness, 2 pi Hs / (g Tp^2) of 1/15 at 8 s or less to 1/25 at 15 s or more, linear
   * between, over a bottom times tanh(k_p D) (Miche 1944). Returned as Hs at a factor of 1, m: limit / k_p * 2 pi.
   */
  private steepest(tp: number, depth: number): number {
    const limit = tp <= 8 ? 1 / 15 : tp >= 15 ? 1 / 25 : 1 / 15 + ((tp - 8) / 7) * (1 / 25 - 1 / 15),
      k = wavenumber(1 / tp, depth, this.g, 0),
      // In deep water k = (2 pi / Tp)^2 / g, so Hs = limit g Tp^2 / (2 pi): DNV's own form.
      kd = depth < Infinity ? k * depth : Infinity,
      miche = kd < 20 ? (1 - exp(-2 * kd)) / (1 + exp(-2 * kd)) : 1;
    return (limit * miche * TWO_PI) / k;
  }

  /**
   * The frequency up to which an order-2 sea's waves interact, Hz: 2.5 times the peak of the energies it sums (Adcock,
   * Taylor and Draper 2015: the crest is set by the waves about the peak, and the tail's pairs are largely cancelled at
   * third order, Janssen 2009). Refuses, before the sea changes, more than MAX_BOUND waves below it (the pair table's
   * size) and a sea whose Ursell number Hs Lp^2 / D^3 is 40 or more (Hedges 1995).
   */
  private boundCut(s: WaveSpectrumSample, shaped: ArrayLike<number>): [cut: number, waves: number] {
    const { frequencies: fs, directions: ds } = s,
      nf = fs.length,
      nd = ds.length,
      dtheta = TWO_PI / nd;
    let best = 0,
      fp = 0,
      m0 = 0;
    for (let i = 0; i < nf; i++) {
      let e = 0;
      for (let j = 0; j < nd; j++) e += shaped[i * nd + j]!;
      m0 += e * (nf > 1 ? bandWidth(fs, i) : fs[i]!) * dtheta;
      if (e > best) {
        best = e;
        fp = fs[i]!;
      }
    }
    if (!(fp > 0) || !(s.depth >= WAVE_DEPTH)) return [0, 0];
    const cut = BOUND_CUT * fp;
    let waves = 0;
    for (let i = 0; i < nf && fs[i]! <= cut; i++) for (let j = 0; j < nd; j++) if (shaped[i * nd + j]! > 0) waves++;
    if (waves > MAX_BOUND)
      throw seaError(
        `An order-2 sea pairs its waves up to ${BOUND_CUT} times its peak frequency, at most ${MAX_BOUND} of them (got ${waves}); pass a coarser grid there, or order 1.`,
      );
    if (s.depth < Infinity) {
      const lp = TWO_PI / wavenumber(fp, s.depth, this.g, 0),
        ursell = (4 * Math.sqrt(m0) * lp * lp) / (s.depth * s.depth * s.depth);
      if (!(ursell < URSELL_LIMIT))
        throw seaError(
          `An order-2 sea holds where Stokes theory does, an Ursell number Hs Lp^2 / D^3 under ${URSELL_LIMIT} (got ${ursell}); this water is too shallow for its waves, pass order 1.`,
        );
    }
    return [cut, waves];
  }

  /**
   * Fills the pair table of an order-2 sea from its waves (amplitudes included), with Dalzell's kernels: the sum
   * coefficients of the pairs i <= j in row order, then their difference coefficients.
   */
  private pairKernels(): void {
    const b = this.bound,
      size = (b * (b + 1)) / 2;
    if (this.pairs.length !== 6 * size) this.pairs = new Float64Array(6 * size);
    if (this.cosAt.length !== b) {
      this.cosAt = new Float64Array(b);
      this.sinAt = new Float64Array(b);
    }
    let p = 0;
    for (let i = 0; i < b; i++)
      for (let j = i; j < b; j++, p++) {
        const aa = this.amp[i]! * this.amp[j]!;
        if (i === j) {
          // A wave with itself: half its sum kernel (the double sum counts the pair once), and no difference wave (its
          // finite-depth limit is a mean level, ambiguous for one wave: Dalzell 1999; Adcock et al. 2015 set it to 0).
          this.pairs[p] = 0.5 * aa * this.kernel(i, j, 1);
          this.pairs[size + p] = 0;
          this.potential(i, j, 1, 0.5 * aa, p, size);
          this.pairs[3 * size + p] = this.pairs[5 * size + p] = 0;
        } else {
          this.pairs[p] = aa * this.kernel(i, j, 1);
          this.pairs[size + p] = aa * this.kernel(i, j, -1);
          this.potential(i, j, 1, aa, p, size);
          this.potential(i, j, -1, aa, size + p, size);
        }
      }
    this.drawn = undefined;
    let constant = 0;
    if (this.bernoulliTerms.length !== b) this.bernoulliTerms = new Float64Array(b);
    this.bernoulliTerms.fill(0);
    if (this.depth < Infinity)
      for (let n = 0; n < b; n++) {
        const rate = this.amp[n]! * this.omega[n]!;
        constant += this.bernoulliTerms[n] = 0.25 * rate * rate * inverseSinh2(this.k[n]! * this.depth);
      }
    this.bernoulli = constant;
  }

  /**
   * The bound potential of waves i and j at the sum (sign 1) or difference (-1) of their phases, times `scale` (a_i a_j,
   * halved on the diagonal), into the pair table at `at` (the sum's or difference's place): P / (1 + E) at 2 size + at
   * and E = e^(-2 kappa D) (0 in deep water) at 4 size + at, where phi2 = P cosh(kappa (y + D)) / cosh(kappa D)
   * sin(theta_i +- theta_j) and kappa = |k_i +- k_j|. P solves the second-order free-surface condition g phi2_z +
   * phi2_tt = -d/dt |grad phi1|^2 - eta1 d/dz (g phi1_z + phi1_tt) at z = 0 (Sharma and Dean 1981; Dalzell 1999),
   * derived here for phi1 = sum (g A / w) cosh(k (y + D)) / cosh(k D) sin(theta):
   *   F+ = -(w_i + w_j) b_i b_j (k_i . k_j - k_i k_j T_i T_j) - (b_j Q_j + b_i Q_i) / 2,
   *   F- = -(w_i - w_j) b_i b_j (k_i . k_j + k_i k_j T_i T_j) + (b_j Q_j - b_i Q_i) / 2,
   *   P = F / (g kappa tanh(kappa D) - (w_i +- w_j)^2), b = g / w, T = tanh(k D), Q = g k^2 / cosh^2(k D) (0 deep).
   * One wave gives Stokes's (3/8) w a^2 cosh(2 k (y + D)) / sinh^4(k D) sin 2 theta, two deep collinear waves
   * Longuet-Higgins and Stewart's (1960) -a_1 a_2 w_1 e^((k_1 - k_2) y) sin(theta_1 - theta_2) (tests/sea-order2-flow).
   */
  private potential(i: number, j: number, sign: 1 | -1, scale: number, at: number, size: number): void {
    const g = this.g,
      d = this.depth,
      deep = !(d < Infinity),
      wi = this.omega[i]!,
      wj = this.omega[j]!,
      ki = this.k[i]!,
      kj = this.k[j]!,
      vx = this.kx[i]! + sign * this.kx[j]!,
      vz = this.kz[i]! + sign * this.kz[j]!,
      kv = Math.sqrt(vx * vx + vz * vz),
      w = wi + sign * wj,
      ti = deep ? 1 : tanhOf(ki * d),
      tj = deep ? 1 : tanhOf(kj * d),
      qi = deep ? 0 : g * ki * ki * ti * ti * inverseSinh2(ki * d),
      qj = deep ? 0 : g * kj * kj * tj * tj * inverseSinh2(kj * d),
      bi = g / wi,
      bj = g / wj,
      dot = this.kx[i]! * this.kx[j]! + this.kz[i]! * this.kz[j]!,
      force = -w * bi * bj * (dot - sign * ki * kj * ti * tj) - (sign * (bj * qj + sign * bi * qi)) / 2,
      denominator = g * kv * (deep ? 1 : tanhOf(kv * d)) - w * w,
      e = deep ? 0 : exp(-2 * kv * d);
    // Only a wave's difference with itself (kappa and the frequency both 0) has no bound potential.
    this.pairs[2 * size + at] = denominator !== 0 ? (scale * force) / denominator / (1 + e) : 0;
    this.pairs[4 * size + at] = e;
  }

  /**
   * The second-order kernel B+ (sign 1) or B- (sign -1) of waves i and j, rad/m: the bound wave of the pair at the sum or
   * difference of their phases is a_i a_j B (Sharma and Dean 1981, in J. F. Dalzell's form, "A note on finite depth
   * second-order wave-wave interactions", Applied Ocean Research 21, 1999, as Adcock, Taylor and Draper 2015 set it out):
   *   B = (w_i^2 + w_j^2) / (2 g) -+ beta gamma / delta + (w_i +- w_j) zeta / (2 g delta), with
   *   beta = w_i w_j / (2 g) (1 -+ cos(theta_i - theta_j) / (tanh(k_i D) tanh(k_j D))),
   *   gamma, delta = (w_i +- w_j)^2 +- g |k_i +- k_j| tanh(|k_i +- k_j| D),
   *   zeta = w_i^3 / sinh^2(k_i D) +- w_j^3 / sinh^2(k_j D).
   * With one wave it gives Stokes's second harmonic, k (3 - tanh^2) / (2 tanh^3); two deep collinear waves give
   * (k_i + k_j) / 2 and -|k_i - k_j| / 2 (tests/sea-order2.test.js).
   */
  private kernel(i: number, j: number, sign: 1 | -1): number {
    const g = this.g,
      d = this.depth,
      deep = !(d < Infinity),
      wi = this.omega[i]!,
      wj = this.omega[j]!,
      ki = this.k[i]!,
      kj = this.k[j]!,
      vx = this.kx[i]! + sign * this.kx[j]!,
      vz = this.kz[i]! + sign * this.kz[j]!,
      kv = Math.sqrt(vx * vx + vz * vz),
      w = wi + sign * wj,
      along = (this.kx[i]! * this.kx[j]! + this.kz[i]! * this.kz[j]!) / (ki * kj),
      beta = ((wi * wj) / (2 * g)) * (1 - (sign * along) / (deep ? 1 : tanhOf(ki * d) * tanhOf(kj * d))),
      tv = deep ? 1 : tanhOf(kv * d),
      gamma = w * w + g * kv * tv,
      delta = w * w - g * kv * tv,
      zeta = deep ? 0 : wi * wi * wi * inverseSinh2(ki * d) + sign * (wj * wj * wj) * inverseSinh2(kj * d);
    return (wi * wi + wj * wj) / (2 * g) - (sign * beta * gamma) / delta + (w * zeta) / (2 * g * delta);
  }

  /**
   * The bound waves at the point whose waves' cos and sin are in cosAt / sinAt: the height into second[0] and, with
   * `slope`, its x and z slopes into second[1] and second[2]. Two running sums each, the pairs at an even and an odd
   * place in their row, added at the end: the native kernel's two f64x2 lanes, so both give the same bits.
   */
  private boundAt(slope: boolean): void {
    const b = this.bound,
      size = (b * (b + 1)) / 2,
      c = this.cosAt,
      sn = this.sinAt,
      kx = this.kx,
      kz = this.kz,
      pairs = this.pairs,
      h = [0, 0],
      dx = [0, 0],
      dz = [0, 0];
    let p = 0;
    for (let i = 0; i < b; i++) {
      const ci = c[i]!,
        si = sn[i]!,
        kxi = kx[i]!,
        kzi = kz[i]!;
      for (let j = i; j < b; j++, p++) {
        const lane = (j - i) & 1,
          plus = pairs[p]!,
          minus = pairs[size + p]!,
          cc = ci * c[j]!,
          ss = si * sn[j]!;
        // cos(a + b) = cc - ss and cos(a - b) = cc + ss.
        h[lane]! += plus * (cc - ss) + minus * (cc + ss);
        if (slope) {
          const sc = si * c[j]!,
            cs = ci * sn[j]!,
            // d/dx cos(a +- b) = -(kx_a +- kx_b) sin(a +- b), sin(a + b) = sc + cs, sin(a - b) = sc - cs.
            sum = plus * (sc + cs),
            difference = minus * (sc - cs);
          dx[lane]! -= sum * (kxi + kx[j]!) + difference * (kxi - kx[j]!);
          dz[lane]! -= sum * (kzi + kz[j]!) + difference * (kzi - kz[j]!);
        }
      }
    }
    this.second[0] = h[0]! + h[1]!;
    this.second[1] = dx[0]! + dx[1]!;
    this.second[2] = dz[0]! + dz[1]!;
  }

  /**
   * The bound potential at `level` (m, 0 or below) at the point whose waves' cos and sin are in cosAt / sinAt: its
   * velocity grad phi2 into flow2[0..2] (x, z, up) and -d phi2 / dt into flow2[3]. A pair's depth factor takes one
   * exponential, rise = e^(kappa y), and its bottom image E / rise: cosh(kappa (y + D)) / cosh(kappa D) = (1 + E)^-1
   * (rise + E / rise). Two running sums each, the pairs at an even and an odd place in their row (the kernel's lanes).
   */
  private boundFlow(level: number): void {
    const b = this.bound,
      size = (b * (b + 1)) / 2,
      c = this.cosAt,
      sn = this.sinAt,
      kx = this.kx,
      kz = this.kz,
      om = this.omega,
      pairs = this.pairs,
      ux = [0, 0],
      uz = [0, 0],
      w = [0, 0],
      q = [0, 0];
    let p = 0;
    for (let i = 0; i < b; i++) {
      const ci = c[i]!,
        si = sn[i]!,
        kxi = kx[i]!,
        kzi = kz[i]!,
        wi = om[i]!;
      for (let j = i; j < b; j++, p++) {
        const lane = (j - i) & 1,
          cc = ci * c[j]!,
          ss = si * sn[j]!,
          sc = si * c[j]!,
          cs = ci * sn[j]!,
          // The sum's wave (theta_i + theta_j) and the difference's (theta_i - theta_j).
          sx = kxi + kx[j]!,
          sz = kzi + kz[j]!,
          dx = kxi - kx[j]!,
          dz = kzi - kz[j]!,
          sk = Math.sqrt(sx * sx + sz * sz),
          dk = Math.sqrt(dx * dx + dz * dz),
          sRise = level === 0 ? 1 : exp(sk * level),
          dRise = level === 0 ? 1 : exp(dk * level),
          sE = pairs[4 * size + p]!,
          dE = pairs[5 * size + p]!,
          sFall = sE > 0 ? sE / sRise : 0,
          dFall = dE > 0 ? dE / dRise : 0,
          sP = pairs[2 * size + p]!,
          dP = pairs[3 * size + p]!,
          sF = sP * (sRise + sFall),
          dF = dP * (dRise + dFall),
          sV = sP * sk * (sRise - sFall),
          dV = dP * dk * (dRise - dFall),
          sCos = cc - ss,
          dCos = cc + ss;
        ux[lane]! += sF * sx * sCos + dF * dx * dCos;
        uz[lane]! += sF * sz * sCos + dF * dz * dCos;
        w[lane]! += sV * (sc + cs) + dV * (sc - cs);
        q[lane]! += sF * (wi + om[j]!) * sCos + dF * (wi - om[j]!) * dCos;
      }
    }
    this.flow2[0] = ux[0]! + ux[1]!;
    this.flow2[1] = uz[0]! + uz[1]!;
    this.flow2[2] = w[0]! + w[1]!;
    this.flow2[3] = q[0]! + q[1]!;
  }

  /**
   * Reads the spectrum again (the wave solver moves it on with the world clock) and sets the waves' amplitudes from it. A
   * wave keeps its phase, so the sea changes smoothly as its spectrum grows or decays.
   * @throws MargoError (code 'state') for a spectrum whose energy does not match its frequencies and directions, whose
   * frequencies are not finite, above 0 and increasing, whose directions or energies are not finite (energies at least
   * 0), or whose depth (0 for land, Infinity for deep water) or density is out of range, or on which the sea's look
   * would break (see {@link SeaLook}). Nothing changes when it throws.
   */
  refresh(): this {
    const s = isField(this.waves) ? this.waves.sample(this.at[0], this.at[1], this.spectrum) : this.waves;
    checkSpectrum(s);
    const { frequencies: fs, directions: ds } = s,
      nf = fs.length,
      nd = ds.length,
      g = this.grid;
    let shaped = this.shape(s),
      nodes = 0;
    if (g) {
      // Every node's spectrum, shaped by the look and checked as `at`'s is (land holds no waves), and the largest energy
      // of each bin over them and `at`: the waves are the bins with energy anywhere, each its tallest node's height.
      const nb = nf * nd,
        most = Float64Array.from(shaped);
      nodes = g.nx * g.nz;
      if (this.nodeEnergies.length !== nodes * nb) this.nodeEnergies = new Float64Array(nodes * nb);
      for (let node = 0; node < nodes; node++) {
        const ix = node % g.nx,
          iz = (node - ix) / g.nx,
          e = (this.nodeSample = (this.waves as WaveSpectrumField).sample(
            g.x0 + ix * g.dx,
            g.z0 + iz * g.dz,
            this.nodeSample,
          ));
        checkSpectrum(e);
        let same = e.frequencies.length === nf && e.directions.length === nd;
        for (let i = 0; same && i < nf; i++) same = e.frequencies[i] === fs[i];
        for (let j = 0; same && j < nd; j++) same = e.directions[j] === ds[j];
        if (!same)
          throw seaError(
            `A wave field's nodes share its grid of frequencies and directions (node ${ix}, ${iz} has another); pass the wave solver's field.`,
          );
        const energy = e.depth >= WAVE_DEPTH ? this.shape(e) : undefined,
          base = node * nb;
        for (let b = 0; b < nb; b++) {
          const v = energy ? energy[b]! : 0;
          this.nodeEnergies[base + b] = v;
          if (v > most[b]!) most[b] = v;
        }
      }
      let waves = 0;
      for (let b = 0; b < nb; b++) if (most[b]! > 0) waves++;
      if (nodes * waves > MAX_GRID)
        throw seaError(
          `A sea's grid holds at most ${MAX_GRID} node amplitudes, its nodes times its waves (got ${nodes} x ${waves}); pass fewer nodes or a coarser spectrum.`,
        );
      shaped = most;
    }
    const [cut, paired] = this.waveOrder === 2 ? this.boundCut(s, shaped) : [0, 0];
    // A native sea makes its room before the sea changes, so a sea too large for Wasm memory is refused unchanged.
    // A varying current: its stations' velocities, checked before the sea changes.
    const v = this.varying,
      speeds = v ? this.stationCurrents(nf * nd) : undefined;
    this.native?.reserve(nf * nd, paired, nodes * nf * nd, this.rides ? 1 : v ? v.stations.length : 0);
    this.spectrum = s;
    this.depth = s.depth;
    this.waterDensity = s.depth > 0 ? s.density : 0;
    if (this.amp.length !== nf * nd) {
      for (const name of ['amp', 'kx', 'kz', 'k', 'omega', 'basePhase', 'lift', 'coth'] as const)
        this[name] = new Float64Array(nf * nd);
      this.bins = new Int32Array(nf * nd);
      this.phase = this.rides || v ? new Float64Array(nf * nd) : this.basePhase;
      if (this.rides) this.doppler = new Float64Array(nf * nd);
      if (v) {
        this.kx0 = new Float64Array(nf * nd);
        this.kz0 = new Float64Array(nf * nd);
      }
    }
    const dtheta = TWO_PI / nd,
      capillarity = (this.capillarity =
        this.tension > 0 && this.waterDensity > 0 ? this.tension / this.waterDensity : 0),
      random = new Uint32Array(4),
      lots = this.lots.length >= nd ? this.lots : (this.lots = new Float64Array(nd)),
      order = this.ranks.length >= nd ? this.ranks : (this.ranks = new Int32Array(nd));
    let n = 0,
      bound = 0;
    for (let i = 0; i < nf; i++) {
      const fi = fs[i]!,
        df = nf > 1 ? bandWidth(fs, i) : fi;
      // Water shallower than WAVE_DEPTH holds no gravity waves: McCowan's limit (H at most 0.78 of the depth) keeps any
      // wave there under 0.8 mm, where surface tension and viscosity rule, and their wavenumbers would grow without
      // bound as the depth goes to 0 (KB-SEA-EXTREMES1). The water is still there: its density and hydrostatic pressure.
      if (!(s.depth >= WAVE_DEPTH && fi > 0)) continue;
      // Single summation (Jefferys 1987): the M waves of a bin that hold energy share its band, each at the centre of
      // its own M-th of it, in an order the seed sets, so no two waves of the sea run at one frequency and a record at
      // one place is ergodic (its variance over a long record is m0, whatever the seed). One wave keeps the bin's
      // frequency. The order is a pure function of the seed and the bin, and so are the frequencies for a given set of
      // waves with energy.
      let m = 0;
      for (let j = 0; j < nd; j++) {
        if (!(shaped[i * nd + j]! > 0)) continue;
        philox(i, j, 0, 0, this.seed, PHASE_STREAM, random);
        lots[j] = random[1]! + j / nd;
        order[m++] = j;
      }
      order.subarray(0, m).sort((a, b) => lots[a]! - lots[b]!);
      for (let r = 0; r < m; r++) {
        const j = order[r]!,
          f = fi + df * ((r + 0.5) / m - 0.5),
          k = wavenumber(f, s.depth, this.g, capillarity);
        if (!(k > 0)) continue;
        const theta = ds[j]!;
        philox(i, j, 0, 0, this.seed, PHASE_STREAM, random);
        this.amp[n] = Math.sqrt(2 * shaped[i * nd + j]! * df * dtheta);
        this.bins[n] = i * nd + j;
        this.k[n] = k;
        this.lift[n] = 1 + (capillarity * k * k) / this.g;
        // The denominator keeps its digits in very shallow water (oneLessExp).
        this.coth[n] = s.depth < Infinity ? (1 + exp(-2 * k * s.depth)) / oneLessExp(2 * k * s.depth) : 1;
        this.kx[n] = k * cos(theta);
        this.kz[n] = k * sin(theta);
        this.omega[n] = TWO_PI * f;
        this.basePhase[n] = (TWO_PI * random[0]!) / 4294967296;
        n++;
      }
      // The bins run up in frequency, so the waves of the bins up to the cut come first.
      if (fi <= cut) bound = n;
    }
    this.count = n;
    this.bound = bound;
    if (this.doppler) {
      // The current the waves ride, at `at` on the still water at t = 0: each wave's Doppler shift k . U.
      const u = this.current!.sample(this.at[0], 0, this.at[1], 0, this.flow).velocity,
        ux = u[0],
        uz = u[2];
      if (!(Math.hypot(ux, uz) <= MAX_RIDE))
        throw seaError(
          `A sea rides a current of at most ${MAX_RIDE} m/s across the surface (got [${ux}, ${uz}] at \`at\`); pass a current in m/s.`,
        );
      for (let w = 0; w < n; w++) this.doppler[w] = this.kx[w]! * ux + this.kz[w]! * uz;
    }
    if (v) {
      this.kx0.set(this.kx.subarray(0, n));
      this.kz0.set(this.kz.subarray(0, n));
      this.phase.set(this.basePhase.subarray(0, n));
      this.rideTables(n, speeds!);
    }
    if (g) {
      // Each node's amplitude of each wave over the wave's own (its tallest node's), 0 to 1.
      const nb = nf * nd;
      if (this.ratios.length !== nodes * n) this.ratios = new Float64Array(nodes * n);
      for (let node = 0; node < nodes; node++)
        for (let w = 0; w < n; w++)
          this.ratios[node * n + w] = Math.sqrt(this.nodeEnergies[node * nb + this.bins[w]!]! / shaped[this.bins[w]!]!);
    }
    if (g || v) {
      if (this.amps.length !== n || this.amps === this.amp) {
        this.amps = new Float64Array(n);
        this.shares = new Float64Array(n);
        this.gradX = new Float64Array(n);
        this.gradZ = new Float64Array(n);
      }
      // Until a query sets the place's, the sea's own amplitudes.
      if (!g) this.amps.set(this.amp.subarray(0, n));
    } else this.amps = this.amp;
    if (bound > 0) this.pairKernels();
    this.native?.stage(this.kernelState());
    return this;
  }

  /**
   * Riding a current, the waves' phases at time t (see `ride`). With `across`, the waves' amplitudes at (x, z) into
   * amps, their share of amp and their x and z slopes: the bilinear
   * blend of the four nodes around the place (the nearest edge's beyond the grid, with no slope across it). Nothing
   * without a grid, where amps is amp. The native kernel's `localize` does the same sums.
   */
  private localize(x: number, z: number, t: number): void {
    // Riding a current, each wave's phase at t: its seeded phase less its Doppler shift's turn, so kx x + kz z - sigma t +
    // phase is the wave's phase at the absolute frequency (the native kernel's `ride` does the same sums).
    if (this.doppler) for (let i = 0; i < this.count; i++) this.phase[i] = this.basePhase[i]! - this.doppler[i]! * t;
    const g = this.grid;
    if (!g) {
      if (this.varying) this.rideAt(x, z, t, false);
      return;
    }
    const n = this.count,
      r = this.ratios,
      amp = this.amp,
      u = (x - g.x0) / g.dx,
      v = (z - g.z0) / g.dz;
    let ix = 0,
      fx = 0,
      sx = 0,
      iz = 0,
      fz = 0,
      sz = 0;
    if (u >= g.nx - 1) {
      ix = g.nx - 2;
      fx = 1;
    } else if (u > 0) {
      ix = Math.floor(u);
      fx = u - ix;
      sx = 1 / g.dx;
    }
    if (v >= g.nz - 1) {
      iz = g.nz - 2;
      fz = 1;
    } else if (v > 0) {
      iz = Math.floor(v);
      fz = v - iz;
      sz = 1 / g.dz;
    }
    const a0 = (iz * g.nx + ix) * n,
      b0 = a0 + n,
      c0 = a0 + g.nx * n,
      d0 = c0 + n;
    for (let i = 0; i < n; i++) {
      const a = r[a0 + i]!,
        b = r[b0 + i]!,
        c = r[c0 + i]!,
        d = r[d0 + i]!,
        e0 = a + fz * (c - a),
        e1 = b + fz * (d - b),
        m = e0 + fx * (e1 - e0);
      this.shares[i] = m;
      this.amps[i] = amp[i]! * m;
      this.gradX[i] = amp[i]! * ((e1 - e0) * sx);
      this.gradZ[i] = amp[i]! * ((c - a + fx * (d - b - (c - a))) * sz);
    }
    if (this.varying) this.rideAt(x, z, t, true);
  }

  /**
   * `ride` with stations: the current's velocity at each station (on the still water at t = 0), x and z a station,
   * checked (at most MAX_RIDE m/s) and the tables' size with `waves` waves checked, before the sea changes.
   */
  private stationCurrents(waves: number): Float64Array {
    const { nx, nz, stations } = this.varying!,
      m = stations.length,
      out = new Float64Array(2 * m);
    if (m * waves > MAX_RIDE_TABLE)
      throw seaError(
        `A sea over a varying current holds at most ${MAX_RIDE_TABLE} station tables, its stations times its waves (got ${m} x ${waves}); pass fewer stations or a coarser spectrum.`,
      );
    for (let j = 0; j < m; j++) {
      const s = stations[j]!,
        u = this.current!.sample(this.at[0] + s * nx, 0, this.at[1] + s * nz, 0, this.flow).velocity;
      if (!(Math.hypot(u[0], u[2]) <= MAX_RIDE))
        throw seaError(
          `A sea rides a current of at most ${MAX_RIDE} m/s across the surface (got [${u[0]}, ${u[2]}] at station ${j}); pass a current in m/s.`,
        );
      out[2 * j] = u[0];
      out[2 * j + 1] = u[2];
    }
    return out;
  }

  /** The intrinsic frequency sigma and group speed c_g of wavenumber k on this sea (capillary-gravity, its depth). */
  private dispersion(k: number, out: [number, number]): void {
    const g = this.g,
      c = this.capillarity,
      d = this.depth,
      p = g * k + c * k * k * k;
    let tanh = 1,
      deep = 0;
    if (d < Infinity) {
      const e = exp(-2 * k * d);
      tanh = oneLessExp(2 * k * d) / (1 + e);
      // d sech^2(k d), 0 once e^(-2 k d) rounds to 0.
      deep = (d * 4 * e) / ((1 + e) * (1 + e));
    }
    const sigma = Math.sqrt(p * tanh);
    out[0] = sigma;
    // 2 sigma c_g = (g + 3 c k^2) tanh(k d) + (g k + c k^3) d sech^2(k d).
    out[1] = ((g + 3 * c * k * k) * tanh + p * deep) / (2 * sigma);
  }

  /**
   * `ride` with stations: each wave's tables into rideBlock, laid out (the native kernel reads it) as 2, the station
   * count m, the direction's x and z, `at`'s x and z, gravity and the capillarity; the m stations; the current's x and
   * z at each; each wave's k0 . n, k0 . t (t the direction turned a quarter, (-n_z, n_x)) and absolute frequency omega;
   * and each wave's m wavenumbers along n, m phase shifts Psi = int (k_n - k0 . n) ds from `at` and m amplitude ratios.
   * A wave's k_n at a place is the root of G(q) = sigma(sqrt(q^2 + kt^2)) + q U_n + kt U_t - omega, followed from s = 0
   * out to each station, RIDE_STEPS steps a segment, by Newton's method (G' = c_g q / k + U_n, the wave's absolute group
   * velocity along n) on the branch where G' keeps its sign at `at`; Psi is Simpson's rule over the steps. A wave
   * loses its branch where G' would reach 0 or change sign, where Newton finds no root, or where a step would move q by
   * more than half the wavenumber (a jump to another root): it is blocked or turned there, its k_n frozen and its ratio 0
   * from the next station on. The ratio is sqrt((sigma / sigma0) (Cgn0 / Cgn)), wave action flux conserved, at most
   * the Miche height's 0.142 pi tanh(k D) / k over the wave's amplitude.
   */
  private rideTables(n: number, speeds: Float64Array): void {
    const { nx, nz, stations } = this.varying!,
      m = stations.length,
      size = 8 + 3 * m + 3 * n + 3 * m * n;
    if (this.rideBlock.length !== size) this.rideBlock = new Float64Array(size);
    const b = this.rideBlock,
      W = 8 + 3 * m,
      T = W + 3 * n,
      dispersion: [number, number] = [0, 0],
      current: [number, number] = [0, 0];
    b.set([2, m, nx, nz, this.at[0], this.at[1], this.g, this.capillarity]);
    b.set(stations, 8);
    b.set(speeds, 8 + m);
    // The current at s along the direction: linear between the stations, constant beyond.
    const at = (s: number): void => {
      let j = 0;
      if (s >= stations[m - 1]!) j = m - 1;
      else if (s > stations[0]!) {
        while (stations[j + 1]! <= s) j++;
        const u = (s - stations[j]!) / (stations[j + 1]! - stations[j]!);
        current[0] = speeds[2 * j]! + u * (speeds[2 * j + 2]! - speeds[2 * j]!);
        current[1] = speeds[2 * j + 1]! + u * (speeds[2 * j + 3]! - speeds[2 * j + 1]!);
        return;
      }
      current[0] = speeds[2 * j]!;
      current[1] = speeds[2 * j + 1]!;
    };
    at(0);
    const u0x = current[0],
      u0z = current[1],
      un0 = u0x * nx + u0z * nz;
    for (let w = 0; w < n; w++) {
      const k0x = this.kx[w]!,
        k0z = this.kz[w]!,
        k0 = this.k[w]!,
        sigma0 = this.omega[w]!,
        amp = this.amp[w]!,
        k0n = k0x * nx + k0z * nz,
        kt = k0z * nx - k0x * nz,
        omega = sigma0 + (k0x * u0x + k0z * u0z),
        row = T + 3 * m * w;
      this.dispersion(k0, dispersion);
      const cgn0 = (dispersion[1] * k0n) / k0 + un0;
      b[W + 3 * w] = k0n;
      b[W + 3 * w + 1] = kt;
      b[W + 3 * w + 2] = omega;
      // The root near q of G at s, or NaN where the wave loses its branch.
      const root = (q: number, s: number): number => {
        at(s);
        const un = current[0] * nx + current[1] * nz,
          ut = current[1] * nx - current[0] * nz,
          jump = 0.5 * Math.sqrt(q * q + kt * kt);
        let x = q;
        for (let i = 0; i < RIDE_NEWTON; i++) {
          const k = Math.sqrt(x * x + kt * kt);
          if (!(k > 0)) return NaN;
          this.dispersion(k, dispersion);
          const slope = (dispersion[1] * x) / k + un;
          if (!(slope * cgn0 > 0)) return NaN;
          const next = x - (dispersion[0] + x * un + kt * ut - omega) / slope;
          if (!(Math.abs(next - q) <= jump)) return NaN;
          const settled = Math.abs(next - x) <= 1e-13 * k;
          x = next;
          if (settled) {
            const kk = Math.sqrt(x * x + kt * kt);
            this.dispersion(kk, dispersion);
            return (dispersion[1] * x) / kk + un > 0 === cgn0 > 0 ? x : NaN;
          }
        }
        return NaN;
      };
      // The ratio at s of a wave with wavenumber q along n there.
      const ratio = (q: number, s: number): number => {
        at(s);
        const k = Math.sqrt(q * q + kt * kt);
        this.dispersion(k, dispersion);
        const cgn = (dispersion[1] * q) / k + current[0] * nx + current[1] * nz,
          r = Math.sqrt((dispersion[0] / sigma0) * (cgn0 / cgn)),
          d = this.depth,
          tanh = d < Infinity ? oneLessExp(2 * k * d) / (1 + exp(-2 * k * d)) : 1,
          cap = (0.142 * Math.PI * tanh) / k;
        return amp > 0 && r * amp > cap ? cap / amp : r;
      };
      // Out from s = 0 to the stations at or above it, then to those below.
      for (const up of [true, false]) {
        let s = 0,
          q = k0n,
          psi = 0,
          lost = !(cgn0 !== 0);
        for (let i = 0; i < m; i++) {
          const j = up ? i : m - 1 - i,
            end = stations[j]!;
          if (up ? end < 0 : end >= 0) continue;
          const h = (end - s) / RIDE_STEPS;
          for (let step = 0; h !== 0 && step < RIDE_STEPS; step++) {
            const a = s + step * h,
              mid = lost ? NaN : root(q, a + 0.5 * h),
              last = mid === mid ? root(mid, step === RIDE_STEPS - 1 ? end : a + h) : NaN;
            if (last === last) {
              psi += (h / 6) * (q - k0n + 4 * (mid - k0n) + (last - k0n));
              q = last;
            } else {
              lost = true;
              psi += h * (q - k0n);
            }
          }
          s = end;
          b[row + j] = q;
          b[row + m + j] = psi;
          b[row + 2 * m + j] = lost ? 0 : ratio(q, s);
        }
      }
    }
  }

  /**
   * `ride` with stations: each wave's wavenumber, intrinsic frequency, coth, lift, amplitude (and its slope) and phase
   * at (x, z) at time t, from its station tables, into the rows the queries read (after `across`'s blend when
   * `grid`). Between stations Psi is the cubic Hermite of its values and slopes k_n - k0 . n, and its derivative is the
   * place's k_n, so the phase's gradient is the place's wavenumber; the ratio is linear; beyond the stations each is
   * the end station's, Psi growing at its slope. The phase is the wave's k0 . p + Psi - omega t + its seeded phase, and
   * sigma = omega - k . U(s). The native kernel's `ride_at` does the same sums.
   */
  private rideAt(x: number, z: number, t: number, grid: boolean): void {
    const { nx, nz, stations } = this.varying!,
      b = this.rideBlock,
      m = stations.length,
      n = this.count,
      U = 8 + m,
      W = 8 + 3 * m,
      T = W + 3 * n,
      s = (x - this.at[0]) * nx + (z - this.at[1]) * nz,
      d = this.depth;
    let j = 0,
      u = 0,
      h = 0,
      inside = false;
    if (s >= stations[m - 1]!) j = m - 1;
    else if (s > stations[0]!) {
      let hi = m - 1;
      while (hi - j > 1) {
        const mid = (j + hi) >> 1;
        if (stations[mid]! <= s) j = mid;
        else hi = mid;
      }
      h = stations[j + 1]! - stations[j]!;
      u = (s - stations[j]!) / h;
      inside = true;
    }
    const ux = inside ? b[U + 2 * j]! + u * (b[U + 2 * j + 2]! - b[U + 2 * j]!) : b[U + 2 * j]!,
      uz = inside ? b[U + 2 * j + 1]! + u * (b[U + 2 * j + 3]! - b[U + 2 * j + 1]!) : b[U + 2 * j + 1]!,
      u2 = u * u,
      u3 = u2 * u,
      // The cubic Hermite basis and its derivatives (per unit u).
      h00 = 2 * u3 - 3 * u2 + 1,
      h10 = u3 - 2 * u2 + u,
      h01 = 3 * u2 - 2 * u3,
      h11 = u3 - u2,
      d00 = 6 * u2 - 6 * u,
      d10 = 3 * u2 - 4 * u + 1,
      d11 = 3 * u2 - 2 * u,
      from = s - stations[j]!;
    for (let i = 0; i < n; i++) {
      const row = T + 3 * m * i,
        k0n = b[W + 3 * i]!,
        kt = b[W + 3 * i + 1]!,
        omega = b[W + 3 * i + 2]!,
        m0 = b[row + j]! - k0n,
        p0 = b[row + m + j]!,
        r0 = b[row + 2 * m + j]!;
      let psi = p0 + m0 * from,
        slope = m0,
        r = r0,
        dr = 0;
      if (inside) {
        const m1 = b[row + j + 1]! - k0n,
          p1 = b[row + m + j + 1]!,
          r1 = b[row + 2 * m + j + 1]!;
        psi = h00 * p0 + h01 * p1 + h * (h10 * m0 + h11 * m1);
        slope = (d00 * (p0 - p1)) / h + d10 * m0 + d11 * m1;
        r = r0 + u * (r1 - r0);
        dr = (r1 - r0) / h;
      }
      const kn = k0n + slope,
        kx = kn * nx - kt * nz,
        kz = kn * nz + kt * nx,
        k = Math.sqrt(kx * kx + kz * kz),
        sigma = omega - (kx * ux + kz * uz),
        a = grid ? this.amps[i]! : this.amp[i]!;
      this.kx[i] = kx;
      this.kz[i] = kz;
      this.k[i] = k;
      this.omega[i] = sigma;
      this.coth[i] = d < Infinity ? (1 + exp(-2 * k * d)) / oneLessExp(2 * k * d) : 1;
      this.lift[i] = 1 + (this.capillarity * k * k) / this.g;
      this.amps[i] = a * r;
      this.gradX[i] = (grid ? this.gradX[i]! * r : 0) + a * dr * nx;
      this.gradZ[i] = (grid ? this.gradZ[i]! * r : 0) + a * dr * nz;
      this.phase[i] =
        this.basePhase[i]! + psi - ((kx - this.kx0[i]!) * x + (kz - this.kz0[i]!) * z) - (omega - sigma) * t;
    }
  }

  /** Bernoulli's constant of an order-2 sea at the place localize last set (the sea's own without a grid). */
  private bernoulliHere(): number {
    if (!this.grid) return this.bernoulli;
    let constant = 0;
    for (let n = 0; n < this.bound; n++) constant += this.shares[n]! * this.shares[n]! * this.bernoulliTerms[n]!;
    return constant;
  }

  /**
   * The surface at (x, z) m from the sea's cell at time `t` s, with its fold when the sea has `fold`. Writes into `out`
   * when given and returns it.
   */
  sample(x: number, z: number, t: number, out?: SpectralSeaSample): SpectralSeaSample {
    const s = out ?? { height: 0, normal: [0, 1, 0], velocity: [0, 0, 0], current: [0, 0, 0], depth: 0, density: 0 };
    within(x, 0, z, t);
    this.latest = t;
    if (this.native) return this.finish(x, z, t, this.one(0, x, z, 0, t), 0, s);
    this.surfaceSums(x, z, t, this.sums);
    return this.finish(x, z, t, this.sums, 0, s);
  }

  /**
   * A place's sums into `v`, in the native kernel's layout: the particle's still position (lx, lz), the waves' height,
   * slopes, surface velocity and displacement Jacobian (h, dx, dz, ux, uz, w, jxx, jxz, jzz), and the bound waves'
   * height and slopes.
   */
  private surfaceSums(x: number, z: number, t: number, v: Float64Array): void {
    this.localize(x, z, t);
    this.label(x, z, t);
    const px = this.lx,
      pz = this.lz;
    let h = 0,
      dx = 0,
      dz = 0,
      ux = 0,
      uz = 0,
      w = 0,
      // The displacement's Jacobian d xi / d p (symmetric) on a choppy sea.
      jxx = 0,
      jxz = 0,
      jzz = 0,
      // An order-2 sea's d/dy of the surface velocity (its Taylor term up to the surface).
      zx = 0,
      zz = 0,
      zw = 0;
    const paired = this.bound > 0,
      grid = this.grid !== undefined || this.varying !== undefined;
    for (let n = 0; n < this.count; n++) {
      const a = this.amps[n]!,
        kx = this.kx[n]!,
        kz = this.kz[n]!,
        k = this.k[n]!,
        om = this.omega[n]!,
        theta = turn(kx * px + kz * pz - om * t + this.phase[n]!),
        c = cos(theta),
        sn = sin(theta),
        q = this.coth[n]!,
        horizontal = (a * om * q * c) / k;
      h += a * c;
      dx -= a * kx * sn;
      dz -= a * kz * sn;
      // With `across` the amplitude's own slope: d/dx (A cos theta) = dA/dx cos theta - A kx sin theta.
      if (grid) {
        dx += this.gradX[n]! * c;
        dz += this.gradZ[n]! * c;
      }
      ux += horizontal * kx;
      uz += horizontal * kz;
      w += a * om * sn;
      if (this.chop > 0) {
        const f = (a * q * c) / k;
        jxx -= f * kx * kx;
        jxz -= f * kx * kz;
        jzz -= f * kz * kz;
      }
      if (paired) {
        const rate = a * om;
        zx += rate * kx * c;
        zz += rate * kz * c;
        zw += rate * k * q * sn;
      }
    }
    v[0] = px;
    v[1] = pz;
    v[2] = h;
    v[3] = dx;
    v[4] = dz;
    v[5] = ux;
    v[6] = uz;
    v[7] = w;
    v[8] = jxx;
    v[9] = jxz;
    v[10] = jzz;
    v[11] = this.boundHeight(x, z, t, true);
    v[12] = this.second[1]!;
    v[13] = this.second[2]!;
    if (paired) {
      this.boundFlow(0);
      v[14] = this.flow2[0]!;
      v[15] = this.flow2[1]!;
      v[16] = this.flow2[2]!;
      v[17] = zx;
      v[18] = zz;
      v[19] = zw;
    }
  }

  /** Completes a sample from a place's sums at `v[o]`: the patches, the bound waves, the normal and the current. */
  private finish(x: number, z: number, t: number, v: Float64Array, o: number, s: SpectralSeaSample): SpectralSeaSample {
    let h = v[o + 2]!,
      ux = v[o + 5]!,
      uz = v[o + 6]!,
      w = v[o + 7]!;
    const dx = v[o + 3]!,
      dz = v[o + 4]!,
      jxx = v[o + 8]!,
      jxz = v[o + 9]!,
      jzz = v[o + 10]!,
      boundH = v[o + 11]!,
      boundX = v[o + 12]!,
      boundZ = v[o + 13]!;
    if (this.bound > 0) {
      // An order-2 sea's surface velocity to second order: u1(0) + eta1 du1/dy(0) + grad phi2(0).
      const eta = v[o + 2]!;
      ux += v[o + 14]! + eta * v[o + 17]!;
      uz += v[o + 15]! + eta * v[o + 18]!;
      w += v[o + 16]! + eta * v[o + 19]!;
    }
    // The surface's tangents along the particles' still positions, (dX/dp, dh/dp): a patch's height at the moved place
    // adds its slope times dX/dp (the chain rule). At choppiness 0 they are (1, dh/dx, 0) and (0, dh/dz, 1).
    const l = this.chop,
      txx = 1 + l * jxx,
      txz = l * jxz,
      tzx = l * jxz,
      tzz = 1 + l * jzz;
    let txy = dx,
      tzy = dz;
    for (const patch of this.patches) {
      const p = patch.sample(x, z, this.local);
      h += p.height;
      txy += p.slope[0] * txx + p.slope[1] * txz;
      tzy += p.slope[0] * tzx + p.slope[1] * tzz;
      ux += p.velocity[0];
      w += p.velocity[1];
      uz += p.velocity[2];
    }
    // An order-2 sea's bound waves (never choppy, so the tangents are unmoved).
    h += boundH;
    txy += boundX;
    tzy += boundZ;
    // The normal is Tz x Tx (up out of the water): (-dh/dx, 1, -dh/dz) on an unmoved surface.
    const nx = tzy * txz - tzz * txy,
      ny = tzz * txx - tzx * txz,
      nz = tzx * txy - tzy * txx,
      length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    s.height = h;
    // At a cusp (a choppy wave of slope kA exactly 1 at its crest) both tangents vanish; the surface's limit there is up.
    s.normal[0] = length > 0 ? nx / length : 0;
    s.normal[1] = length > 0 ? ny / length : 1;
    s.normal[2] = length > 0 ? nz / length : 0;
    this.currentAt(x, h, z, t, s.current);
    s.velocity[0] = ux + s.current[0];
    s.velocity[1] = w + s.current[1];
    s.velocity[2] = uz + s.current[2];
    s.depth = this.depth;
    s.density = this.waterDensity;
    if (this.folds) this.foldOf(txx, txz, tzz, s);
    return s;
  }

  /**
   * A choppy sea's fold from the horizontal map's Jacobian [[txx, txz], [txz, tzz]] = I + lambda d xi / d p (symmetric:
   * each wave moves its particles along its own k): its determinant, and the axis of its smaller eigenvalue
   * (txx + tzz) / 2 - r, r = sqrt(((txx - tzz) / 2)^2 + txz^2), the squeeze that reaches 0 first (Tessendorf 2001). Of the
   * eigenvector's two forms (txz, lambda - txx) and (lambda - tzz, txz) the one without cancellation is taken.
   */
  private foldOf(txx: number, txz: number, tzz: number, s: SpectralSeaSample): void {
    s.jacobian = txx * tzz - txz * txz;
    const half = 0.5 * (txx - tzz),
      r = Math.sqrt(half * half + txz * txz),
      d = (s.foldDirection ??= [0, 0]);
    let ex = half >= 0 ? txz : half - r,
      ez = half >= 0 ? -half - r : txz;
    const length = Math.sqrt(ex * ex + ez * ez);
    if (!(length > 0)) {
      d[0] = 0;
      d[1] = 0;
      return;
    }
    if (ex < 0 || (ex === 0 && ez < 0)) {
      ex = -ex;
      ez = -ez;
    }
    d[0] = ex / length + 0;
    d[1] = ez / length + 0;
  }

  /**
   * Debug lines for `@margoengine/physics/debug-view` (`view.add(sea)`): a square of the surface at a time as a grid of
   * lines at the heights `sample` gives (crests light blue, troughs dark blue), and an arrow of the water's surface
   * velocity at every fourth point. Draws what the sea answers, so a hull's patch (a wake) shows on it too.
   * @throws MargoError (code 'state', help link physics-sea) for options out of range, or a square or time beyond the
   * sea's range.
   */
  debugRender(options: SeaDebugOptions = {}): LoadLines {
    const { time = this.latest, centre = [0, 0], lines = 33, exaggeration = 1, velocity = 1 } = options ?? {};
    let size = options?.size;
    if (size === undefined) {
      let largest = 0,
        k = 0;
      for (let n = 0; n < this.count; n++)
        if (this.amp[n]! > largest) {
          largest = this.amp[n]!;
          k = this.k[n]!;
        }
      size = k > 0 ? (4 * TWO_PI) / k : 100;
    }
    if (!(Number.isInteger(lines) && lines >= 2 && lines <= 256))
      throw seaError(
        `A sea debug view draws 2 to 256 lines a side (got ${lines}); pass a whole number or leave it out.`,
      );
    if (!(exaggeration >= 1 && exaggeration <= 1000))
      throw seaError(`A sea debug exaggeration is 1 to 1000 (got ${exaggeration}); pass one or leave it out.`);
    if (!(velocity >= 0 && velocity <= 1000))
      throw seaError(`A sea debug velocity is 0 to 1000 seconds an arrow (got ${velocity}); pass one, 0 for none.`);
    if (!(size > 0 && size <= FARTHEST))
      throw seaError(
        `A sea debug square's side is above 0 and at most ${FARTHEST} m (got ${size}); pass one or leave it out.`,
      );
    if (!(Number.isFinite(centre?.[0]) && Number.isFinite(centre?.[1])))
      throw seaError('A sea debug square has a finite centre [x, z]; pass one or leave it out.');
    const step = size / (lines - 1),
      x0 = centre[0] - size / 2,
      z0 = centre[1] - size / 2;
    // Check the whole square and the time before sampling, so a refused view draws nothing.
    within(x0, 0, z0, time);
    within(x0 + size, 0, z0 + size, time);
    const height = new Float64Array(lines * lines),
      flow = new Float64Array(3 * lines * lines),
      at: SeaSurfaceSample = {
        height: 0,
        normal: [0, 1, 0],
        velocity: [0, 0, 0],
        current: [0, 0, 0],
        depth: 0,
        density: 0,
      };
    for (let j = 0; j < lines; j++)
      for (let i = 0; i < lines; i++) {
        const s = this.sample(x0 + i * step, z0 + j * step, time, at),
          p = i + lines * j;
        height[p] = exaggeration * s.height;
        flow[3 * p] = s.velocity[0];
        flow[3 * p + 1] = s.velocity[1];
        flow[3 * p + 2] = s.velocity[2];
      }
    const out = new LineSink(),
      point = (i: number, j: number): [number, number, number] => [
        x0 + i * step,
        height[i + lines * j]!,
        z0 + j * step,
      ],
      line = (i: number, j: number, k: number, l: number) => {
        const a = point(i, j),
          b = point(k, l);
        out.segment(a, b, a[1] + b[1] >= 0 ? CREST : TROUGH);
      };
    for (let j = 0; j < lines; j++) for (let i = 0; i + 1 < lines; i++) line(i, j, i + 1, j);
    for (let i = 0; i < lines; i++) for (let j = 0; j + 1 < lines; j++) line(i, j, i, j + 1);
    if (velocity > 0)
      for (let j = 0; j < lines; j += 4)
        for (let i = 0; i < lines; i += 4) {
          const p = i + lines * j;
          out.arrow(
            point(i, j),
            [velocity * flow[3 * p]!, velocity * flow[3 * p + 1]!, velocity * flow[3 * p + 2]!],
            FLOW,
          );
        }
    return out.lines();
  }

  /** The water at (x, y, z) at time t: the waves' orbital velocity at that depth plus the current; none above the surface. */
  private below(x: number, y: number, z: number, t: number, out?: FlowSample): FlowSample {
    const s = out ?? { velocity: [0, 0, 0], density: 0, temperature: 0 },
      deep = !(this.depth < Infinity);
    within(x, y, z, t);
    const h = this.elevation(x, z, t);
    if (!(this.waterDensity > 0) || y > h || (!deep && y < -this.depth)) {
      s.velocity[0] = s.velocity[1] = s.velocity[2] = 0;
      s.density = 0;
      s.temperature = this.temperature;
      return s;
    }
    // Linear theory has no water above the still-water level: between it and a crest the water moves as it does at it.
    const level = y < 0 ? y : 0;
    let ux = 0,
      uz = 0,
      w = 0;
    const paired = this.bound > 0,
      // Above the still water an order-2 sea adds the first-order velocity's Taylor term y du1/dy(0).
      up = y > 0 ? y : 0;
    if (this.native) {
      const o = this.one(3, x, z, y, t);
      ux = o[0]!;
      uz = o[1]!;
      w = o[2]!;
      if (paired) {
        ux += o[3]! + up * o[6]!;
        uz += o[4]! + up * o[7]!;
        w += o[5]! + up * o[8]!;
      }
    } else {
      let zx = 0,
        zz = 0,
        zw = 0;
      this.localize(x, z, t);
      for (let n = 0; n < this.count; n++) {
        const a = this.amps[n]!,
          kx = this.kx[n]!,
          kz = this.kz[n]!,
          k = this.k[n]!,
          om = this.omega[n]!,
          theta = turn(kx * x + kz * z - om * t + this.phase[n]!),
          c = cos(theta),
          sn = sin(theta);
        this.orbit(n, c, sn, level);
        ux += this.orbital[0]!;
        uz += this.orbital[1]!;
        w += this.orbital[2]!;
        if (paired) {
          const rate = a * om;
          zx += rate * kx * c;
          zz += rate * kz * c;
          zw += rate * k * this.coth[n]! * sn;
        }
      }
      if (paired) {
        this.boundPhases(x, z, t);
        this.boundFlow(level);
        ux += this.flow2[0]! + up * zx;
        uz += this.flow2[1]! + up * zz;
        w += this.flow2[2]! + up * zw;
      }
    }
    for (const patch of this.patches)
      if (patch.velocityAt) {
        const v = patch.velocityAt(x, y, z, this.local.velocity);
        ux += v[0];
        w += v[1];
        uz += v[2];
      }
    this.currentAt(x, y, z, t, this.flow.velocity);
    s.velocity[0] = ux + this.flow.velocity[0];
    s.velocity[1] = w + this.flow.velocity[1];
    s.velocity[2] = uz + this.flow.velocity[2];
    s.density = this.waterDensity;
    s.temperature = this.current ? this.flow.temperature : this.temperature;
    return s;
  }

  private currentAt(x: number, y: number, z: number, t: number, into: [number, number, number]): void {
    if (!this.current) {
      into[0] = into[1] = into[2] = 0;
      this.flow.temperature = this.temperature;
      return;
    }
    const c = this.current.sample(x, y, z, t, this.flow);
    into[0] = c.velocity[0];
    into[1] = c.velocity[1];
    into[2] = c.velocity[2];
  }
}
