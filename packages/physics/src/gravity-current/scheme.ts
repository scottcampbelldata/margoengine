// The depth-averaged step of a gravity current over terrain: the shallow-water equations of a current of depth h,
// velocity (u, v) and reduced gravity g' (its excess weight over the ambient's, per its own weight), carrying scalars s
// (per unit depth, such as each grain class's volume fraction), on a grid of cells over the bed:
//   d(h)/dt + div(h u) = 0
//   d(h u)/dt + div(h u u) + grad(g' h^2 / 2) = -g' h grad(b)
//   d(h s)/dt + div(h u s) = 0
// Fluxes are Harten, Lax and van Leer's (HLL; E. F. Toro, "Riemann Solvers and Numerical Methods for Fluid Dynamics",
// 3rd ed. 2009, section 10.3) between states reconstructed piecewise-linearly (minmod on the surface h + b, the velocity and
// the scalars: van Leer's MUSCL) with Audusse et al.'s hydrostatic reconstruction for the bed (E. Audusse, F. Bouchut,
// M.-O. Bristeau, R. Klein and B. Perthame 2004, "A fast and stable well-balanced scheme with hydrostatic reconstruction
// for shallow water flows", SIAM J. Sci. Comput. 25, 2050-2065, their second-order form), which keeps a current at rest on
// any bed at rest and its depth never negative, wet and dry fronts included. Time is Shu and Osher's two-stage strong
// stability-preserving Runge-Kutta.
// The front is the captured edge between wet and dry cells; the ambient's resistance at the head (Benjamin's front with
// Huppert and Simpson's Froude number) and the head's entrainment are applied after each step in ./model.ts.

/** A grid of cells: `columns` across X, `rows` along Z, each `dx` by `dz` metres; cell (c, r) is index c + columns r. */
export interface CurrentGrid {
  readonly columns: number;
  readonly rows: number;
  readonly dx: number;
  readonly dz: number;
}

/** The current's state per cell: depth h (m), discharges h u and h v (m^2/s) and the carried scalars h s. */
export interface CurrentState {
  readonly h: Float64Array;
  readonly hu: Float64Array;
  readonly hv: Float64Array;
  readonly hs: readonly Float64Array[];
}

/** A depth below which a cell is dry, m. */
export const DRY = 1e-6;

const minmod = (a: number, b: number): number => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

/** Scratch for one step on one grid. */
export class CurrentScratch {
  readonly dh: Float64Array;
  readonly dhu: Float64Array;
  readonly dhv: Float64Array;
  readonly dhs: Float64Array[];
  readonly stage: CurrentState;
  /** Faces evaluated in the last call (a deterministic work count). */
  faces = 0;
  constructor(cells: number, scalars: number) {
    this.dh = new Float64Array(cells);
    this.dhu = new Float64Array(cells);
    this.dhv = new Float64Array(cells);
    this.dhs = Array.from({ length: scalars }, () => new Float64Array(cells));
    this.stage = {
      h: new Float64Array(cells),
      hu: new Float64Array(cells),
      hv: new Float64Array(cells),
      hs: Array.from({ length: scalars }, () => new Float64Array(cells)),
    };
  }
}

/** The largest stable step, s, for CFL number `cfl` (at most 0.5), from each wet cell's |u| + sqrt(g' h). */
export function stableStep(grid: CurrentGrid, state: CurrentState, gp: Float64Array, cfl = 0.4, n2 = 0): number {
  let fastest = 0;
  const { h, hu, hv } = state;
  for (let i = 0; i < h.length; i++) {
    const d = h[i]!;
    if (d <= DRY) continue;
    const c = Math.sqrt(Math.max(Math.max(gp[i]!, 0) * d + n2 * d * d, 0)),
      sx = (Math.abs(hu[i]!) / d + c) / grid.dx,
      sz = (Math.abs(hv[i]!) / d + c) / grid.dz;
    if (sx + sz > fastest) fastest = sx + sz;
  }
  return fastest > 0 ? cfl / fastest : Number.POSITIVE_INFINITY;
}

/**
 * Adds to `out` the rate of change of `state` (the flux divergence and the bed's source), with reduced gravity `gp` per
 * cell and bed elevation `bed` per cell centre. Walls at the grid's edges by default;
 * `open` lets the current leave across them (its outflow returned, m^3/s, and each scalar's).
 */
function rates(
  grid: CurrentGrid,
  state: CurrentState,
  gp: Float64Array,
  bed: Float64Array,
  open: boolean,
  scratch: CurrentScratch,
  leaving: Float64Array,
  n2: number,
): void {
  // The depth-integrated pressure of a current h deep with reduced gravity g in an ambient of buoyancy frequency
  // squared n2: g h^2 / 2 + n2 h^3 / 3 (M. Ungarish, eq. 16.18, integrated over the depth), and its wave speed.
  const P = (g: number, d: number) => 0.5 * g * d * d + (n2 * d * d * d) / 3,
    speed = (g: number, d: number) => Math.sqrt(Math.max(g * d + n2 * d * d, 0));
  const { columns, rows, dx, dz } = grid,
    { h, hu, hv, hs } = state,
    K = hs.length,
    { dh, dhu, dhv, dhs } = scratch;
  dh.fill(0);
  dhu.fill(0);
  dhv.fill(0);
  for (const d of dhs) d.fill(0);
  const sL = new Float64Array(K),
    sR = new Float64Array(K),
    fk = new Float64Array(K);
  // One sweep per direction: axis 0 faces between (c, r) and (c + 1, r), axis 1 between (c, r) and (c, r + 1).
  for (let axis = 0; axis < 2; axis++) {
    const step = axis === 0 ? 1 : columns,
      n = axis === 0 ? columns : rows,
      m = axis === 0 ? rows : columns,
      len = axis === 0 ? dx : dz,
      normal = axis === 0 ? hu : hv,
      tangent = axis === 0 ? hv : hu,
      dn = axis === 0 ? dhu : dhv,
      dt_ = axis === 0 ? dhv : dhu;
    for (let line = 0; line < m; line++) {
      const base = axis === 0 ? line * columns : line;
      // Faces 0 .. n (the two edges included).
      for (let f = 0; f <= n; f++) {
        const iL = f > 0 ? base + (f - 1) * step : -1,
          iR = f < n ? base + f * step : -1;
        // The state each side reconstructs at the face (second order inside, the cell's own value at an edge).
        let hLf = 0,
          uL = 0,
          vL = 0,
          bL = 0,
          gL = 0,
          hRf = 0,
          uR = 0,
          vR = 0,
          bR = 0,
          gR = 0;
        const side = (i: number, sign: number, s: Float64Array): [number, number, number, number] => {
          const d = h[i]!,
            u = d > DRY ? normal[i]! / d : 0,
            v = d > DRY ? tangent[i]! / d : 0,
            pos = (i - base) / step,
            iM = pos > 0 ? i - step : i,
            iP = pos < n - 1 ? i + step : i;
          const at = (j: number) => {
            const dj = h[j]!;
            return [dj + bed[j]!, dj > DRY ? normal[j]! / dj : 0, dj > DRY ? tangent[j]! / dj : 0, dj] as const;
          };
          const [eM, uM, vM, hM] = at(iM),
            [eP, uP, vP, hP] = at(iP),
            e = d + bed[i]!;
          // Only reconstruct between wet neighbours (a front stays first order).
          const wet = d > DRY && hM > DRY && hP > DRY,
            de = wet ? 0.5 * minmod(e - eM, eP - e) : 0,
            du = wet ? 0.5 * minmod(u - uM, uP - u) : 0,
            dv = wet ? 0.5 * minmod(v - vM, vP - v) : 0,
            db = wet ? 0.5 * minmod(bed[i]! - bed[iM]!, bed[iP]! - bed[i]!) : 0;
          for (let k = 0; k < K; k++) {
            const c = d > DRY ? hs[k]![i]! / d : 0,
              cM = hM > DRY ? hs[k]![iM]! / hM : 0,
              cP = hP > DRY ? hs[k]![iP]! / hP : 0;
            s[k] = c + (wet ? 0.5 * sign * minmod(c - cM, cP - c) : 0);
          }
          const bf = bed[i]! + sign * db,
            hf = Math.max(0, e + sign * de - bf);
          return [hf, u + sign * du, v + sign * dv, bf];
        };
        if (iL >= 0) {
          [hLf, uL, vL, bL] = side(iL, 1, sL);
          gL = Math.max(gp[iL]!, 0);
        }
        if (iR >= 0) {
          [hRf, uR, vR, bR] = side(iR, -1, sR);
          gR = Math.max(gp[iR]!, 0);
        }
        scratch.faces++;
        if (iL < 0 || iR < 0) {
          // The grid's edge: a wall (reflect), or open (the current leaves at its own speed).
          const i = iL >= 0 ? iL : iR!,
            hf = iL >= 0 ? hLf : hRf,
            un = iL >= 0 ? uL : uR,
            v = iL >= 0 ? vL : vR,
            g = iL >= 0 ? gL : gR,
            outward = iL >= 0 ? 1 : -1,
            // The flux along the axis across the edge: none through a wall, the current's own when it leaves an open edge.
            mass = open && un * outward > 0 ? hf * un : 0,
            momentum = mass * un + P(g, hf),
            width = axis === 0 ? dz : dx;
          dh[i]! -= (outward * mass) / len;
          dn[i]! -= (outward * momentum) / len;
          dt_[i]! -= (outward * mass * v) / len;
          if (mass !== 0) {
            leaving[0]! += Math.abs(mass) * width;
            for (let k = 0; k < K; k++) {
              const c = (iL >= 0 ? sL : sR)[k]!;
              dhs[k]![i]! -= (outward * mass * c) / len;
              leaving[1 + k]! += Math.abs(mass) * c * width;
            }
          }
          // The bed's source inside the cell from its reconstruction (zero for a first-order edge cell).
          continue;
        }
        // Hydrostatic reconstruction: the face's bed is the higher of the two, each side's depth what stands above it.
        const bf = Math.max(bL, bR),
          hL = Math.max(0, hLf + bL - bf),
          hR = Math.max(0, hRf + bR - bf),
          cL = speed(gL, hL),
          cR = speed(gR, hR);
        let lo = Math.min(uL - cL, uR - cR),
          hi = Math.max(uL + cL, uR + cR);
        if (hR <= DRY && hL > DRY) {
          lo = Math.min(uL - cL, 0);
          hi = Math.max(uL + 2 * cL, 0);
        } else if (hL <= DRY && hR > DRY) {
          hi = Math.max(uR + cR, 0);
          lo = Math.min(uR - 2 * cR, 0);
        }
        // Audusse's correction: each side's own hydrostatic pressure on the step between its depth and the face's.
        const pL = P(gL, hLf) - P(gL, hL),
          pR = P(gR, hRf) - P(gR, hR);
        let fh = 0,
          fn = 0,
          ft = 0;
        fk.fill(0);
        if (hL > DRY || hR > DRY) {
          const FL = [hL * uL, hL * uL * uL + P(gL, hL), hL * uL * vL],
            FR = [hR * uR, hR * uR * uR + P(gR, hR), hR * uR * vR],
            UL = [hL, hL * uL, hL * vL],
            UR = [hR, hR * uR, hR * vR];
          const flux = (a: number, b: number, ua: number, ub: number) =>
            hi <= 0 ? b : lo >= 0 ? a : (hi * a - lo * b + lo * hi * (ub - ua)) / (hi - lo);
          fh = flux(FL[0]!, FR[0]!, UL[0]!, UR[0]!);
          fn = flux(FL[1]!, FR[1]!, UL[1]!, UR[1]!);
          ft = flux(FL[2]!, FR[2]!, UL[2]!, UR[2]!);
          // Scalars ride the mass flux upwind (their concentration from the side the mass comes from).
          for (let k = 0; k < K; k++) fk[k] = fh * (fh >= 0 ? sL[k]! : sR[k]!);
        }

        dh[iL]! -= fh / len;
        dh[iR]! += fh / len;
        dn[iL]! -= (fn + pL) / len;
        dn[iR]! += (fn + pR) / len;
        dt_[iL]! -= ft / len;
        dt_[iR]! += ft / len;
        for (let k = 0; k < K; k++) {
          dhs[k]![iL]! -= fk[k]! / len;
          dhs[k]![iR]! += fk[k]! / len;
        }
      }
      // The bed's slope inside each cell, from its reconstructed face values (Audusse's second-order source).
      for (let p = 0; p < n; p++) {
        const i = base + p * step,
          d = h[i]!;
        if (d <= DRY) continue;
        const iM = p > 0 ? i - step : i,
          iP = p < n - 1 ? i + step : i,
          e = d + bed[i]!,
          wet = h[iM]! > DRY && h[iP]! > DRY,
          de = wet ? 0.5 * minmod(e - h[iM]! - bed[iM]!, h[iP]! + bed[iP]! - e) : 0,
          db = wet ? 0.5 * minmod(bed[i]! - bed[iM]!, bed[iP]! - bed[i]!) : 0,
          hPlus = Math.max(0, e + de - bed[i]! - db),
          hMinus = Math.max(0, e - de - bed[i]! + db),
          g = Math.max(gp[i]!, 0);
        // The bed's slope times the pressure's rate with depth, averaged so a current at rest stays at rest with the faces'
        // corrections: g (h+ + h-) / 2 and n2 (h+^2 + h+ h- + h-^2) / 3.
        dn[i]! -=
          ((g * 0.5 * (hPlus + hMinus) + (n2 * (hPlus * hPlus + hPlus * hMinus + hMinus * hMinus)) / 3) * (2 * db)) /
          len;
      }
    }
  }
}

/**
 * Advances `state` by `dt` s (at most {@link stableStep}) with Shu and Osher's two-stage scheme. `gp` and `bed` are per
 * cell. Returns the volume and each scalar's amount that left across open edges.
 */
export function advanceCurrent(
  grid: CurrentGrid,
  state: CurrentState,
  gp: Float64Array,
  bed: Float64Array,
  dt: number,
  open: boolean,
  scratch: CurrentScratch,
  n2 = 0,
): Float64Array {
  const K = state.hs.length,
    leaving = new Float64Array(1 + K),
    first = new Float64Array(1 + K),
    { stage } = scratch,
    n = state.h.length;
  rates(grid, state, gp, bed, open, scratch, first, n2);
  for (let i = 0; i < n; i++) {
    stage.h[i] = Math.max(0, state.h[i]! + dt * scratch.dh[i]!);
    stage.hu[i] = state.hu[i]! + dt * scratch.dhu[i]!;
    stage.hv[i] = state.hv[i]! + dt * scratch.dhv[i]!;
    for (let k = 0; k < K; k++) stage.hs[k]![i] = Math.max(0, state.hs[k]![i]! + dt * scratch.dhs[k]![i]!);
  }
  dryOut(stage);
  const second = new Float64Array(1 + K);
  rates(grid, stage, gp, bed, open, scratch, second, n2);
  for (let i = 0; i < n; i++) {
    state.h[i] = Math.max(0, 0.5 * (state.h[i]! + stage.h[i]! + dt * scratch.dh[i]!));
    state.hu[i] = 0.5 * (state.hu[i]! + stage.hu[i]! + dt * scratch.dhu[i]!);
    state.hv[i] = 0.5 * (state.hv[i]! + stage.hv[i]! + dt * scratch.dhv[i]!);
    for (let k = 0; k < K; k++)
      state.hs[k]![i] = Math.max(0, 0.5 * (state.hs[k]![i]! + stage.hs[k]![i]! + dt * scratch.dhs[k]![i]!));
  }
  dryOut(state);
  for (let k = 0; k <= K; k++) leaving[k] = 0.5 * dt * (first[k]! + second[k]!);
  return leaving;
}

/** A dry cell holds no momentum. */
function dryOut(state: CurrentState): void {
  const { h, hu, hv } = state;
  for (let i = 0; i < h.length; i++)
    if (h[i]! <= DRY) {
      hu[i] = 0;
      hv[i] = 0;
    }
}
