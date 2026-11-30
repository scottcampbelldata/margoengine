// Transient pipe flow for the hydraulics entry (HYDRO-07): water hammer and column separation in a reservoir-pipe-valve
// line by the method of characteristics. Clean room, from:
// - E. B. Wylie and V. L. Streeter, Fluid Transients in Systems, Prentice Hall (1993), ch. 3: the characteristic form
//   of the water-hammer equations on a fixed grid of Courant number one, and the reservoir and valve boundaries;
// - E. B. Wylie, "Simulation of vaporous and gaseous cavitation", J. Fluids Eng. 106(3), 307-311 (1984): the discrete
//   gas cavity model, a small free-gas volume at every computational section that follows the isothermal gas law and
//   grows into a vapour-like cavity when the pressure falls to the vapour pressure;
// - A. Bergant and A. R. Simpson, "Pipeline column separation flow regimes", J. Hydraul. Eng. 125(8), 835-848 (1999),
//   and A. Bergant, U. Karadzic, J. Vitkovsky, I. Vusanovic and A. R. Simpson, "A discrete gas-cavity model that
//   considers the frictional effects of unsteady pipe flow", Strojniski vestnik - J. Mech. Eng. 51(11), 692-710
//   (2005): the weighted gas-volume continuity (psi = 1) and the void fraction 1e-7 of the comparison;
// - A. E. Vardy and J. M. B. Brown, "Transient turbulent friction in smooth pipe flows", J. Sound Vib. 259(5),
//   1011-1036 (2003): the turbulent weighting function W = exp(-B* tau) / (2 sqrt(pi tau)), B* = Re^kappa / 12.86,
//   kappa = log10(15.29 / Re^0.0567), applied to the history of the cross-section's acceleration (W. Zielke,
//   "Frequency-dependent friction in transient pipe flow", J. Basic Eng. 90(1), 109-115 (1968), the convolution);
// - J. P. Vitkovsky, M. Stephens, A. Bergant, A. R. Simpson and M. F. Lambert, "Efficient and accurate calculation of
//   Zielke and Vardy-Brown unsteady friction in pipe transients", Proc. 9th Int. Conf. Pressure Surges, BHR Group,
//   405-419 (2004), as described: a sum of exponentials for the weight, each term updated recursively each step.
// Own: the sum of exponentials comes from the exact integral 1/sqrt(tau) = (1/sqrt(pi)) int s^(1/2) e^(-s tau) d(ln s),
// taken by the trapezoidal rule in ln s, whose error falls geometrically with the step for this analytic integrand.
import { hydraulicsError } from './errors.js';
import { darcyFriction } from './conduits.js';
import { ATMOSPHERE, circleArea, finite, GRAVITY, type Liquid, nonNegative, positive, WATER } from './fluid.js';
import { exp, ln, pow } from '@margoengine/math/pinned';

/** How a pipe's wall friction is modelled in a transient. */
export type TransientFriction = 'quasi-steady' | 'unsteady';

/** How low pressure is modelled: a free-gas cavity at each section (column separation), or a liquid that never parts. */
export type TransientCavitation = 'gas' | 'none';

/**
 * How the valve's flow is set as it closes: 'orifice', its flow follows the head across its opening (Q = tau Cq
 * sqrt(H - H_downstream), Wylie and Streeter 1993, section 3.4), or 'flow', its flow is prescribed as a share of the
 * initial flow whatever the head (the textbook instantaneous or linear closure of the exact solutions).
 */
export type TransientValve = 'orifice' | 'flow';

/**
 * A full-bore ball valve's effective opening tau (its flow coefficient over the fully open one) at a fraction of its
 * stroke open, 0 (shut) to 1 (open, the ball turned 90 degrees): the AVK IPV series 6142 full-bore ball valve's Cv
 * against angle (AVK Southern Africa, "IPV Full Bore Ball Valve, Customer Information Document, Series 6142", the table
 * "Full Bore Ball Valve Cv vs Angle for Different Diameters", the 1 inch column over its 90 Cv fully open), read linearly
 * between its 10 degree rows. The opening stays small for most of the stroke: a third of full flow coefficient at 55
 * degrees, a tenth at 30.
 */
export function ballValveOpening(open: number): number {
  finite('open', open);
  const x = open <= 0 ? 0 : open >= 1 ? 1 : open;
  const at = x * 9,
    k = Math.min(8, Math.floor(at));
  return BALL_VALVE[k]! + (BALL_VALVE[k + 1]! - BALL_VALVE[k]!) * (at - k);
}

/** The AVK table's 1 inch full-bore ball valve Cv at 0, 10, ..., 90 degrees open, over its 90 fully open. */
const BALL_VALVE = [0, 3, 5, 9, 15, 23, 35, 58, 77, 90].map((cv) => cv / 90);

/** A reservoir at one end of a pipe, a valve at the other, and the valve's closure. */
export interface PipeTransientInput {
  /** Pipe length, m. */
  readonly length: number;
  /** Internal diameter, m. */
  readonly diameter: number;
  /** Pressure-wave speed, m/s (measured, or from `pipeWaveSpeed`). */
  readonly waveSpeed: number;
  /** Absolute wall roughness, m (default 0: hydraulically smooth). */
  readonly roughness?: number;
  /** Elevation of the reservoir end and of the valve end above the head datum, m (default [0, 0]). */
  readonly elevation?: readonly [number, number];
  /** Piezometric head held by the reservoir, m above the datum. */
  readonly reservoirHead: number;
  /** Initial steady velocity towards the valve, m/s. */
  readonly velocity: number;
  /**
   * How the valve's flow is set (default 'orifice': it follows the head across the opening, as a real valve's does).
   * 'flow' prescribes it, for the exact solutions of an instantaneous or a linear flow closure.
   */
  readonly valve?: TransientValve;
  /**
   * The valve's closure against time, s, from 1 at t = 0 to 0 shut, called once a step: for 'orifice' its effective
   * opening tau (its flow coefficient over the open one), by default a full-bore ball valve turned at a steady rate over
   * `closeTime` (`ballValveOpening`); for 'flow' its flow as a fraction of the initial flow, by default falling linearly
   * over `closeTime`.
   */
  readonly closure?: (time: number) => number;
  /** Time the valve takes to close when `closure` is not given, s (default 0.009). */
  readonly closeTime?: number;
  /**
   * For 'orifice': the open valve's loss, in velocity heads of the pipe (default 0.1, the AVK 1 inch full-bore ball
   * valve's 90 Cv on its own 25 mm bore). The head downstream is what passes the initial flow through it.
   */
  readonly valveLoss?: number;
  /** Computational reaches along the pipe (default 64): the step is length / (reaches * waveSpeed). */
  readonly reaches?: number;
  /** Friction model (default 'unsteady'). */
  readonly friction?: TransientFriction;
  /** Cavitation model (default 'gas'). */
  readonly cavitation?: TransientCavitation;
  /** Free-gas void fraction at the initial pressure, for 'gas' (default 1e-7). */
  readonly gasFraction?: number;
  /**
   * The momentum correction factor of the initial velocity profile, beta_0 (default 1): the integral of u^2 over the
   * section over A V^2. Held constant, it slows the characteristics to dx/dt = +-a / sqrt(beta_0) and raises the
   * impedance to sqrt(beta_0) a / gA (Bergant et al. 2005, eqs. 16-19), the extra inertia of a turbulent profile.
   */
  readonly momentumCorrection?: number;
  /** Liquid (default water at 20 °C). */
  readonly liquid?: Liquid;
  /** Atmospheric pressure, Pa, for the vapour head below gauge zero (default 101,325). */
  readonly atmosphere?: number;
  /** Gravity, m/s² (default 9.81). */
  readonly gravity?: number;
}

/** A transient run: heads and flows at the valve and the midpoint each step, and the valve's cavity. */
export interface PipeTransientRun {
  /** The step, s. */
  readonly step: number;
  /** Times of the records, s (the first is t = 0). */
  readonly times: Float64Array;
  /** Piezometric head at the valve, m. */
  readonly valveHead: Float64Array;
  /** Piezometric head at the pipe's midpoint, m. */
  readonly midpointHead: Float64Array;
  /** Flow into the valve section from the pipe, m³/s. */
  readonly valveFlow: Float64Array;
  /** Cavity (free gas and vapour) volume at the valve, m³. */
  readonly valveCavity: Float64Array;
  /** The head at which the liquid boils at the valve, m (its elevation plus the vapour pressure's gauge head). */
  readonly valveVapourHead: number;
  /** The Darcy friction factor of the initial flow. */
  readonly frictionFactor: number;
  /** Reynolds number of the initial flow. */
  readonly reynolds: number;
}

/**
 * Weights and rates of a sum of exponentials for 1 / sqrt(pi tau) over tau in [tauMin, tauMax]: 1/sqrt(pi tau) =
 * sum m_k exp(-n_k tau), within a part in 10^5. From (1/pi) int_R e^(u/2) exp(-e^u tau) du by the trapezoidal rule in u.
 * The slow terms below the range are summed into one constant (rate 0) and the fast terms reach far enough above it
 * that the integral of the weight from 0, where it is singular, is kept too: a truncated sum loses both, the weight
 * falling short as sqrt(tau) towards tauMax and its first step's share by a fortieth.
 */
export function inverseRootExponentials(tauMin: number, tauMax: number): { m: Float64Array; n: Float64Array } {
  positive('tauMin', tauMin);
  positive('tauMax', tauMax);
  // e^u from below 1/tauMax (the long tail) to well above 1/tauMin (the short tail), half a unit apart in u.
  const low = ln(1 / tauMax) - 9,
    high = ln(1 / tauMin) + 16,
    h = 0.5,
    count = Math.ceil((high - low) / h) + 1,
    m = new Float64Array(count + 1),
    n = new Float64Array(count + 1);
  for (let k = 0; k < count; k++) {
    const u = low + k * h;
    n[k] = exp(u);
    m[k] = (h / Math.PI) * exp(u / 2);
  }
  // The nodes below low, u = low - j h for j >= 1, are flat over the range (exp(-e^u tau) > 1 - e^-9): their geometric
  // sum is one constant.
  m[count] = ((h / Math.PI) * exp((low - h) / 2)) / (1 - exp(-h / 2));
  n[count] = 0;
  return { m, n };
}

/** The Vardy-Brown shear-decay coefficient B* of a smooth pipe at a Reynolds number. */
export function vardyBrownDecay(reynolds: number): number {
  positive('reynolds', reynolds);
  const kappa = ln(15.29 / pow(reynolds, 0.0567)) / ln(10);
  return pow(reynolds, kappa) / 12.86;
}

/**
 * Water hammer and column separation after a valve closes at the end of a pipe fed by a reservoir: the method of
 * characteristics on N reaches at Courant number one (the step length / (N a / sqrt(beta_0))), with a discrete gas cavity at every section ('gas', the default)
 * and quasi-steady Darcy friction plus, by default, the Vardy-Brown unsteady friction.
 * @param duration Seconds to simulate after the valve starts to close at t = 0.
 */
export function pipeTransient(input: PipeTransientInput, duration: number): PipeTransientRun {
  const L = positive('length', input.length),
    D = positive('diameter', input.diameter),
    a = positive('waveSpeed', input.waveSpeed),
    e = nonNegative('roughness', input.roughness ?? 0),
    [z0, z1] = input.elevation ?? [0, 0],
    H0 = finite('reservoirHead', input.reservoirHead),
    V0 = finite('velocity', input.velocity),
    N = input.reaches ?? 64,
    friction = input.friction ?? 'unsteady',
    cavitation = input.cavitation ?? 'gas',
    alpha = input.gasFraction ?? 1e-7,
    beta = input.momentumCorrection ?? 1,
    liquid = input.liquid ?? WATER,
    g = positive('gravity', input.gravity ?? GRAVITY),
    atmosphere = positive('atmosphere', input.atmosphere ?? ATMOSPHERE);
  finite('elevation[0]', z0);
  finite('elevation[1]', z1);
  positive('duration', duration);
  if (!(Number.isInteger(N) && N >= 2 && N <= 4096))
    throw hydraulicsError(`A transient pipe takes 2 to 4096 reaches; got ${N}.`);
  if (friction !== 'quasi-steady' && friction !== 'unsteady')
    throw hydraulicsError(`Friction '${String(friction)}' is unknown; use 'quasi-steady' or 'unsteady'.`);
  if (cavitation !== 'gas' && cavitation !== 'none')
    throw hydraulicsError(`Cavitation '${String(cavitation)}' is unknown; use 'gas' or 'none'.`);
  if (!(beta >= 1 && beta <= 4 / 3))
    throw hydraulicsError(`A momentum correction factor lies from 1 (a flat profile) to 4/3 (laminar); got ${beta}.`);
  if (!(alpha > 0 && alpha < 1e-2))
    throw hydraulicsError(`A gas fraction is above 0 and below 0.01 (the model's dilute range); got ${alpha}.`);
  const closeTime = input.closeTime ?? 0.009,
    valve = input.valve ?? 'orifice',
    valveLoss = input.valveLoss ?? 0.1;
  if (valve !== 'orifice' && valve !== 'flow')
    throw hydraulicsError(`Valve '${String(valve)}' is unknown; use 'orifice' or 'flow'.`);
  positive('valveLoss', valveLoss);
  const orifice = valve === 'orifice',
    stroke = (t: number) => (t >= closeTime ? 0 : 1 - t / positive('closeTime', closeTime)),
    closure = input.closure ?? (orifice ? (t: number) => ballValveOpening(stroke(t)) : stroke);
  const A = circleArea(D),
    dx = L / N,
    rootBeta = Math.sqrt(beta),
    dt = (dx * rootBeta) / a,
    steps = Math.ceil(duration / dt),
    B = (rootBeta * a) / (g * A),
    nu = liquid.kinematicViscosity,
    Q0 = V0 * A,
    reynolds = Math.max((Math.abs(V0) * D) / nu, 1),
    f = darcyFriction(reynolds, e / D),
    R = (f * dx) / (2 * g * D * A * A),
    // Gauge pressure head at which the liquid boils, m: the vapour pressure below the atmosphere.
    vapour = (liquid.vaporPressure - atmosphere) / (liquid.density * g),
    // The orifice: open, it passes Q = Cq sqrt(H - Hd) with Cq = A sqrt(2 g / K); the head downstream is the valve's
    // initial head less the open valve's loss at the initial flow.
    passes = A * Math.sqrt((2 * g) / valveLoss),
    Hd = H0 - R * Q0 * Math.abs(Q0) * N - (valveLoss * V0 * Math.abs(V0)) / (2 * g),
    z = new Float64Array(N + 1),
    H = new Float64Array(N + 1),
    Qu = new Float64Array(N + 1),
    Qd = new Float64Array(N + 1),
    gas = new Float64Array(N + 1),
    C3 = new Float64Array(N + 1);
  for (let i = 0; i <= N; i++) {
    z[i] = z0 + ((z1 - z0) * i) / N;
    H[i] = H0 - R * Q0 * Math.abs(Q0) * i;
    Qu[i] = Q0;
    Qd[i] = Q0;
    // The free gas at a section: its void fraction of the section's liquid at the initial pressure (half a reach at
    // the ends), held by the isothermal gas law against the absolute partial gas pressure H - z - vapour.
    const volume = i === 0 || i === N ? (A * dx) / 2 : A * dx,
      partial = H[i]! - z[i]! - vapour;
    if (cavitation === 'gas' && !(partial > 0))
      throw hydraulicsError(
        `The initial pressure at section ${i} is at or below the vapour pressure; raise the reservoir head.`,
      );
    C3[i] = alpha * volume * partial;
    gas[i] = alpha * volume;
  }
  // Unsteady friction: per section, the recursive convolution terms of the Vardy-Brown weight, in dimensionless time
  // tau = 4 nu t / D^2, on the history of the section's mean velocity. A section is computed every second step (the
  // staggered grid), so its terms advance by 2 dt.
  const unsteady = friction === 'unsteady',
    dtau = (4 * nu * dt) / (D * D),
    tauMax = (4 * nu * (steps + 1) * dt) / (D * D),
    sum = unsteady ? inverseRootExponentials(dtau, tauMax) : { m: new Float64Array(0), n: new Float64Array(0) },
    decay = unsteady ? vardyBrownDecay(reynolds) : 0,
    terms = sum.m.length,
    // The Vardy-Brown weight is exp(-B* tau) / (2 sqrt(pi tau)) = (1/2) sum m_k exp(-(n_k + B*) tau).
    weight = new Float64Array(terms),
    fall = new Float64Array(terms),
    half = new Float64Array(terms);
  for (let k = 0; k < terms; k++) {
    const rate = sum.n[k]! + decay;
    weight[k] = sum.m[k]! / 2;
    fall[k] = exp(-2 * rate * dtau);
    // A step's change of velocity happens over the 2 dt since the section was last computed: its weight is the term's
    // mean over that interval, (1 - e^(-2 r dtau)) / (2 r dtau), which keeps the integrable singular start of the
    // weight (the value at the interval's midpoint loses most of the terms faster than 1 / dtau).
    half[k] = rate > 0 ? (1 - fall[k]!) / (2 * rate * dtau) : 1;
  }
  const history = new Float64Array(unsteady ? (N + 1) * terms : 0),
    velocity = new Float64Array(N + 1).fill(V0),
    // Unsteady friction head per unit length at each section: 16 nu / (g D^2) sum_k y_k.
    unsteadyHead = new Float64Array(N + 1),
    scale = (16 * nu) / (g * D * D);
  const record = steps + 1,
    times = new Float64Array(record),
    valveHead = new Float64Array(record),
    midpointHead = new Float64Array(record),
    valveFlow = new Float64Array(record),
    valveCavity = new Float64Array(record),
    mid = N >> 1;
  const store = (s: number) => {
    times[s] = s * dt;
    valveHead[s] = H[N]!;
    midpointHead[s] = H[mid]!;
    valveFlow[s] = Qu[N]!;
    valveCavity[s] = gas[N]!;
  };
  store(0);
  const HP = new Float64Array(N + 1),
    QuP = new Float64Array(N + 1),
    QdP = new Float64Array(N + 1),
    gasP = new Float64Array(N + 1);
  const cavity = cavitation === 'gas',
    // A section's gas continuity spans the two steps since it was last computed.
    lap = 2 * dt;
  for (let s = 1; s <= steps; s++) {
    const t = s * dt,
      share = closure(t);
    if (!(share >= 0 && share <= 1))
      throw hydraulicsError(`A closure gives the valve's opening or flow share, 0 to 1; got ${share} at ${t} s.`);
    // The staggered grid (Wylie and Streeter 1993; Bergant and Simpson 1999): at step s the sections with i + s even,
    // each from its neighbours computed at the step before, C+ along the flow from i - 1 and C- from i + 1.
    for (let i = (s & 1) === 0 ? 0 : 1; i <= N; i += 2) {
      const hasLeft = i > 0,
        hasRight = i < N,
        CP = hasLeft
          ? H[i - 1]! + B * Qd[i - 1]! - R * Qd[i - 1]! * Math.abs(Qd[i - 1]!) - dx * unsteadyHead[i - 1]!
          : 0,
        CM = hasRight
          ? H[i + 1]! - B * Qu[i + 1]! + R * Qu[i + 1]! * Math.abs(Qu[i + 1]!) + dx * unsteadyHead[i + 1]!
          : 0;
      if (i === 0) {
        // The reservoir holds its head.
        HP[0] = H0;
        QdP[0] = (H0 - CM) / B;
        QuP[0] = QdP[0]!;
        gasP[0] = gas[0]!;
        continue;
      }
      if (i === N && orifice && share > 0) {
        // The orifice passes tau Cq sqrt(H - Hd), signed, with Cq = A sqrt(2 g / K) so the open valve passes the initial
        // flow at its loss (Wylie and Streeter 1993, eqs. 3.4.4 to 3.4.7). Without a cavity the valve's head is the
        // root of (CP - H) / B = Qv(H), closed form in sqrt|H - Hd|.
        const tauCq = share * passes,
          flowAt = (h: number) => (h >= Hd ? tauCq * Math.sqrt(h - Hd) : -tauCq * Math.sqrt(Hd - h));
        if (!cavity) {
          const c = CP - Hd,
            bq = B * tauCq,
            u = (2 * Math.abs(c)) / (bq + Math.sqrt(bq * bq + 4 * Math.abs(c)));
          HP[N] = Hd + (c >= 0 ? u * u : -u * u);
          QuP[N] = (CP - HP[N]!) / B;
          QdP[N] = QuP[N]!;
          gasP[N] = 0;
          continue;
        }
        // With a cavity: its gas law, its continuity over 2 dt and the orifice give one equation in the head,
        // C3 / (H - z - vapour) - V - 2dt (Qv(H) - (CP - H) / B) = 0, falling strictly in H; bisected to rounding.
        const floor = z[N]! + vapour,
          f = (h: number) => C3[N]! / (h - floor) - gas[N]! - lap * (flowAt(h) - (CP - h) / B);
        let lo = floor,
          hi = Math.max(CP, Hd, floor) + 1,
          reach = 1;
        while (f(hi) > 0) {
          reach *= 2;
          hi = Math.max(CP, Hd, floor) + reach;
        }
        for (let k = 0; k < 200; k++) {
          const mid = 0.5 * (lo + hi);
          if (mid <= lo || mid >= hi) break;
          if (mid > floor && f(mid) > 0) lo = mid;
          else hi = mid;
        }
        const h = hi;
        HP[N] = h;
        QuP[N] = (CP - h) / B;
        QdP[N] = flowAt(h);
        gasP[N] = C3[N]! / (h - floor);
        continue;
      }
      if (i === N) {
        // A shut orifice, or a prescribed flow: the valve passes its share of the initial flow; a cavity at the valve
        // takes the difference.
        const Qv = orifice ? 0 : share * Q0;
        if (!cavity) {
          QuP[N] = Qv;
          QdP[N] = Qv;
          HP[N] = CP - B * Qv;
          gasP[N] = 0;
          continue;
        }
        // Gas continuity with psi = 1 over its 2 dt: V' = V + (Qv - Qu') 2dt, Qu' = (CP - H') / B; the gas law
        // V' y = C3, y = H' - z - vapour, gives (2dt/B) y^2 + b y - C3 = 0.
        const a1 = lap / B,
          b1 = gas[N]! + lap * (Qv - (CP - z[N]! - vapour) / B),
          y = solveGas(a1, b1, C3[N]!);
        HP[N] = y + z[N]! + vapour;
        QuP[N] = (CP - HP[N]!) / B;
        QdP[N] = Qv;
        gasP[N] = C3[N]! / y;
        continue;
      }
      if (!cavity) {
        HP[i] = (CP + CM) / 2;
        QuP[i] = (CP - HP[i]!) / B;
        QdP[i] = QuP[i]!;
        continue;
      }
      // An interior section: Qd' - Qu' = (2H' - CP - CM) / B into the gas continuity, then the gas law.
      const a1 = (2 * lap) / B,
        b1 = gas[i]! + (lap * (2 * (z[i]! + vapour) - CP - CM)) / B,
        y = solveGas(a1, b1, C3[i]!);
      HP[i] = y + z[i]! + vapour;
      QuP[i] = (CP - HP[i]!) / B;
      QdP[i] = (HP[i]! - CM) / B;
      gasP[i] = C3[i]! / y;
    }
    for (let i = (s & 1) === 0 ? 0 : 1; i <= N; i += 2) {
      if (!(Number.isFinite(HP[i]!) && Number.isFinite(QuP[i]!) && Number.isFinite(QdP[i]!)))
        throw hydraulicsError(
          `The transient diverged at ${t} s; use more reaches, a slower closure or a larger gas fraction.`,
          'failed',
        );
      H[i] = HP[i]!;
      Qu[i] = QuP[i]!;
      Qd[i] = QdP[i]!;
      gas[i] = gasP[i]!;
    }
    if (unsteady)
      for (let i = (s & 1) === 0 ? 0 : 1; i <= N; i += 2) {
        // The section's mean velocity now, and the recursive update of each exponential term with its change since the
        // section was last computed, at the midpoint of those two steps.
        const v = (Qu[i]! + Qd[i]!) / (2 * A),
          change = v - velocity[i]!;
        velocity[i] = v;
        let total = 0;
        for (let k = 0; k < terms; k++) {
          const at = i * terms + k,
            y = fall[k]! * history[at]! + weight[k]! * half[k]! * change;
          history[at] = y;
          total += y;
        }
        unsteadyHead[i] = scale * total;
      }
    store(s);
  }
  return {
    step: dt,
    times,
    valveHead,
    midpointHead,
    valveFlow,
    valveCavity,
    valveVapourHead: z[N]! + vapour,
    frictionFactor: f,
    reynolds,
  };
}

/** The positive root of a y^2 + b y - c = 0 (a, c > 0), in the form that keeps its digits when b is large. */
function solveGas(a: number, b: number, c: number): number {
  const root = Math.sqrt(b * b + 4 * a * c);
  return b >= 0 ? (2 * c) / (b + root) : (root - b) / (2 * a);
}
