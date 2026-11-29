// SEA-04 point 1a: the steady wave pattern of a hull under way, by a Rankine panel method.
//
// Clean room from the papers (docs/clean-room.md, "SEA-04 impermeable advancing hull"): the hull carries flat
// constant-strength source panels (Hess and Smith 1964), the waterline is the top edge of the top row, so no cell is
// ever cut by it; the double-body base flow (Dawson 1977) is the zero-Froude flow with the hull mirrored in the
// still surface; the free surface carries point sources raised one local panel size above it (Cao, Schultz and
// Beck 1991) on rows that follow the waterline; the free-surface condition is linearized about the base flow, and
// its streamwise derivative is a third-order upwind-biased difference, which carries the radiation condition. The
// Jensen, Mi and Soding (1986) collocation shift was tried first and rejected: it diverged on rows narrower than
// their length and its two-dimensional source case did not converge (docs/clean-room.md).
//
// Frame inside this file: x forward (stem at +L/2), y to starboard, z up; the water flows at -U past the hull.
// The public functions speak the engine's frame: x forward, y up, z to the side.
import { MargoError } from '@margoengine/math/errors';
import { atan2, cos, hypot, ln, sin } from '@margoengine/math/pinned';

/** A refusal of the ship-waves entry, coded `unsupported`, with its entry on margoengine.com/errors. */
export function shipWavesError(message: string): MargoError {
  return new MargoError('unsupported', `${message} See https://margoengine.com/errors#ship-waves`);
}

/** A hull symmetric about its centreplane, by its offsets. Metres. */
export interface HullForm {
  /** Waterline length; the stern is at x = -length / 2 and the stem at +length / 2. */
  readonly length: number;
  /** Draft below the still waterline, or the local draft (keel depth) at x. */
  readonly draft: number | ((x: number) => number);
  /** Half-breadth at x and a depth below the waterline (0 at the waterline, positive down); 0 at both ends. */
  halfBreadth(x: number, depth: number): number;
}

/** How a steady wave solve is set up. Every length is in metres, every extent in hull lengths. */
export interface SteadyWaveOptions {
  /** Ship speed, m/s, above 0. */
  readonly speed: number;
  /** Gravity, m/s^2. Default 9.80665. */
  readonly gravity?: number;
  /** Base flow the free surface is linearized about: `'double-body'` (Dawson, default) or `'uniform'` (Neumann-Kelvin). */
  readonly baseFlow?: 'double-body' | 'uniform';
  /** Hull panel stations along the length, 4 to 256. Default 24 (cosine spaced, fine at both ends). */
  readonly stations?: number;
  /** Hull panel rows down the draft, 2 to 64. Default 6 (fine at the waterline). */
  readonly levels?: number;
  /** Free-surface panel length. Default min(lambda / 12, length / 30) with lambda = 2 pi U^2 / g. */
  readonly spacing?: number;
  /** Width of the first free-surface row against the hull; rows widen by 1.2 to `spacing`. Default spacing / 3. */
  readonly nearSpacing?: number;
  /** Free surface ahead of the stem, 0.05 to 3 lengths. Default 0.3. */
  readonly upstream?: number;
  /** Free surface behind the stern, 0 to 5 lengths. Default 0.5. */
  readonly downstream?: number;
  /** Free surface out from the centreplane, 0.1 to 3 lengths. Default 0.4. */
  readonly side?: number;
}

/** A solved steady wave pattern, in the ship's frame (x forward, y up, z to the side; stem at +length / 2). */
export interface SteadyWaves {
  /** Linear wave elevation (m) on the free surface at (x, z); z of either sign (the pattern is symmetric). */
  elevation(x: number, z: number): number;
  /** Wave elevation (m) against the hull at x, extrapolated from the first two surface rows. */
  waterline(x: number): number;
  /** Water velocity (m/s) at a point in the water, in the ship's frame (the far stream is -speed along x). */
  velocity(x: number, y: number, z: number, out?: Float64Array | number[]): Float64Array | number[];
  /** Transverse wavelength 2 pi U^2 / g, m. */
  readonly wavelength: number;
  /** Largest |u . n| / U over the hull's collocation points: the hull lets no water through (solve tolerance). */
  readonly hullResidual: number;
  /**
   * Wave resistance coefficient R / (1/2 rho U^2 S): the pressure 1/2 rho (U^2 - |u|^2) - rho g z integrated over the
   * still wetted hull (both sides), S its area. The resistance in newtons is this times 1/2 rho U^2 wettedArea.
   */
  readonly resistanceCoefficient: number;
  /** Still-water wetted area of the paneled hull, both sides, m^2. */
  readonly wettedArea: number;
  /** Work counts: hull panels, free-surface sources, unknowns and influence evaluations. */
  readonly work: { readonly hullPanels: number; readonly surfaceSources: number; readonly unknowns: number; readonly influences: number };
}

/** The zero-Froude flow past the hull mirrored in its waterline (Dawson's base flow). */
export interface DoubleBodyFlow {
  /** Water velocity (m/s) at a point outside the hull and its mirror image, engine frame. */
  velocity(x: number, y: number, z: number, out?: Float64Array | number[]): Float64Array | number[];
  /** Largest |u . n| / U over the collocation points. */
  readonly hullResidual: number;
  /** Hull panels used (triangles; the waterline is their top edge). */
  readonly panels: number;
}

const FOUR_PI = 4 * Math.PI;
const MAX_UNKNOWNS = 4096;

interface Panel {
  readonly v: Float64Array; // triangle vertices x0 y0 z0 x1 y1 z1 x2 y2 z2, counter-clockwise about n
  readonly n: Float64Array;
  readonly c: Float64Array;
  readonly area: number;
}

/**
 * grad_P of the integral over a flat triangle of 1 / |P - Q| dS (out[0..2]); `self` marks P at the triangle's own
 * centroid on its wetted side. In-plane part from the edges' logarithms, normal part minus the solid angle.
 */
function triGrad(p: Panel, px: number, py: number, pz: number, self: boolean, out: Float64Array): void {
  const v = p.v, n = p.n;
  let gx = 0, gy = 0, gz = 0;
  for (let k = 0; k < 3; k++) {
    const a = 3 * k, b = 3 * ((k + 1) % 3);
    const ex = v[b] - v[a], ey = v[b + 1] - v[a + 1], ez = v[b + 2] - v[a + 2];
    const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
    const ax = v[a] - px, ay = v[a + 1] - py, az = v[a + 2] - pz, bx = v[b] - px, by = v[b + 1] - py, bz = v[b + 2] - pz;
    const s = Math.sqrt(ax * ax + ay * ay + az * az) + Math.sqrt(bx * bx + by * by + bz * bz);
    const l = ln((s + d) / (s - d)) / d;
    // nu = e x n (outward in-plane edge normal, times d)
    gx -= (ey * n[2] - ez * n[1]) * l;
    gy -= (ez * n[0] - ex * n[2]) * l;
    gz -= (ex * n[1] - ey * n[0]) * l;
  }
  let om = 2 * Math.PI;
  if (!self) {
    // Van Oosterom and Strackee (1983): tan(Omega / 2) for the triangle seen from P.
    const ax = v[0] - px, ay = v[1] - py, az = v[2] - pz, bx = v[3] - px, by = v[4] - py, bz = v[5] - pz;
    const cx = v[6] - px, cy = v[7] - py, cz = v[8] - pz;
    const ra = Math.sqrt(ax * ax + ay * ay + az * az), rb = Math.sqrt(bx * bx + by * by + bz * bz), rc = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const num = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const den = ra * rb * rc + (ax * bx + ay * by + az * bz) * rc + (ax * cx + ay * cy + az * cz) * rb + (bx * cx + by * cy + bz * cz) * ra;
    om = -2 * atan2(num, den);
  }
  out[0] = gx - om * n[0];
  out[1] = gy - om * n[1];
  out[2] = gz - om * n[2];
}

const tg = new Float64Array(3);
/** Velocity at P of a unit source density on panel p and its starboard-port mirror (and its waterline mirror). */
function panelVel(p: Panel, px: number, py: number, pz: number, mirrorZ: boolean, self: boolean, out: Float64Array): void {
  triGrad(p, px, py, pz, self, tg);
  let vx = tg[0], vy = tg[1], vz = tg[2];
  triGrad(p, px, -py, pz, false, tg);
  vx += tg[0]; vy -= tg[1]; vz += tg[2];
  if (mirrorZ) {
    triGrad(p, px, py, -pz, false, tg);
    vx += tg[0]; vy += tg[1]; vz -= tg[2];
    triGrad(p, px, -py, -pz, false, tg);
    vx += tg[0]; vy -= tg[1]; vz -= tg[2];
  }
  out[0] = -vx / FOUR_PI; out[1] = -vy / FOUR_PI; out[2] = -vz / FOUR_PI;
}

/** Velocity and potential Hessian (xy, yy) at P of a unit point source at S and its starboard-port mirror. */
function pointVel(sx: number, sy: number, sz: number, px: number, py: number, pz: number, out: Float64Array): void {
  out[0] = out[1] = out[2] = out[3] = out[4] = 0;
  for (let m = 0; m < 2; m++) {
    const rx = px - sx, ry = py - (m ? -sy : sy), rz = pz - sz;
    const r2 = rx * rx + ry * ry + rz * rz, r3 = r2 * Math.sqrt(r2), r5 = r3 * r2;
    out[0] += rx / r3; out[1] += ry / r3; out[2] += rz / r3;
    out[3] -= (3 * rx * ry) / r5;
    out[4] += 1 / r3 - (3 * ry * ry) / r5;
  }
  for (let k = 0; k < 5; k++) out[k] /= FOUR_PI;
}

/** In-place LU with partial pivoting; overwrites A and returns b as the solution. */
function solveDense(A: Float64Array, b: Float64Array, n: number): Float64Array {
  for (let k = 0; k < n; k++) {
    let p = k, big = Math.abs(A[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const a = Math.abs(A[i * n + k]);
      if (a > big) { big = a; p = i; }
    }
    if (!(big > 0)) throw shipWavesError('ship-waves: the panel system is singular; check the hull offsets for a closed, non-degenerate surface.');
    if (p !== k) {
      for (let j = 0; j < n; j++) { const t = A[k * n + j]; A[k * n + j] = A[p * n + j]; A[p * n + j] = t; }
      const t = b[k]; b[k] = b[p]; b[p] = t;
    }
    const rk = k * n, akk = A[rk + k];
    for (let i = k + 1; i < n; i++) {
      const ri = i * n, f = A[ri + k] / akk;
      if (f === 0) continue;
      for (let j = k + 1; j < n; j++) A[ri + j] -= f * A[rk + j];
      b[i] -= f * b[k];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < n; j++) s -= A[i * n + j] * b[j];
    b[i] = s / A[i * n + i];
  }
  return b;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** @internal A bounded option, refused with a coded error out of range. */
export function range(name: string, v: number | undefined, lo: number, hi: number, fallback: number, integer = false): number {
  if (v === undefined) return fallback;
  if (!finite(v) || v < lo || v > hi || (integer && !Number.isInteger(v)))
    throw shipWavesError(`ship-waves: ${name} must be ${integer ? 'a whole number ' : ''}from ${lo} to ${hi}; got ${String(v)}.`);
  return v;
}

/** The starboard wetted hull as triangles whose top edges lie on the waterline. */
function hullPanels(hull: HullForm, stations: number, levels: number): Panel[] {
  const L = hull.length;
  if (!finite(L) || L <= 0) throw shipWavesError(`ship-waves: hull.length must be above 0 m; got ${String(L)}.`);
  if (typeof hull.halfBreadth !== 'function') throw shipWavesError('ship-waves: hull.halfBreadth must be a function (x, depth) => metres.');
  const keel = typeof hull.draft === 'function' ? hull.draft : () => hull.draft as number;
  const grid: number[][] = [];
  for (let i = 0; i <= stations; i++) {
    const x = -0.5 * L * cos((Math.PI * i) / stations);
    const k = keel(x);
    if (!finite(k) || k < 0 || k >= L || (k === 0 && i > 0 && i < stations))
      throw shipWavesError(`ship-waves: the draft at x = ${x.toFixed(3)} m must be above 0 (0 only at the ends) and below the length; got ${String(k)}.`);
    const col: number[] = [];
    for (let j = 0; j <= levels; j++) {
      const depth = k * sin((0.5 * Math.PI * j) / levels);
      const b = hull.halfBreadth(x, depth);
      if (!finite(b) || b < 0) throw shipWavesError(`ship-waves: halfBreadth(${x.toFixed(3)}, ${depth.toFixed(3)}) must be 0 or more metres; got ${String(b)}.`);
      if ((i === 0 || i === stations) && b > 1e-3 * L)
        throw shipWavesError('ship-waves: the half-breadth must close to 0 at the stem and stern; a transom stern or a blunt bow is not modelled (its flow separates).');
      col.push(x, b, -depth);
    }
    grid.push(col);
  }
  const panels: Panel[] = [];
  const minArea = (1e-7 * L * L) / (stations * levels);
  const tri = (a: ArrayLike<number>, ia: number, b: ArrayLike<number>, ib: number, c: ArrayLike<number>, ic: number) => {
    const v = new Float64Array([a[ia], a[ia + 1], a[ia + 2], b[ib], b[ib + 1], b[ib + 2], c[ic], c[ic + 1], c[ic + 2]]);
    if (v[1] <= 1e-9 * L && v[4] <= 1e-9 * L && v[7] <= 1e-9 * L) return; // in the centreplane: inside the hull
    const ux = v[3] - v[0], uy = v[4] - v[1], uz = v[5] - v[2], wx = v[6] - v[0], wy = v[7] - v[1], wz = v[8] - v[2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const a2 = hypot(nx, ny, nz);
    if (0.5 * a2 < minArea) return;
    nx /= a2; ny /= a2; nz /= a2;
    if (ny < 0 || (Math.abs(ny) < 1e-12 && nz > 0)) {
      // turn the triangle round so its normal points into the water (starboard, or down under a flat bottom)
      for (let k = 0; k < 3; k++) { const t = v[3 + k]; v[3 + k] = v[6 + k]; v[6 + k] = t; }
      nx = -nx; ny = -ny; nz = -nz;
    }
    panels.push({ v, n: new Float64Array([nx, ny, nz]), c: new Float64Array([(v[0] + v[3] + v[6]) / 3, (v[1] + v[4] + v[7]) / 3, (v[2] + v[5] + v[8]) / 3]), area: 0.5 * a2 });
  };
  for (let i = 0; i < stations; i++) {
    const A = grid[i], B = grid[i + 1];
    for (let j = 0; j < levels; j++) {
      tri(A, 3 * j, A, 3 * j + 3, B, 3 * j + 3);
      tri(A, 3 * j, B, 3 * j + 3, B, 3 * j);
    }
    // a section open at its keel is closed by a bottom strip in the centreplane's normal direction
    const ka = 3 * levels;
    if (A[ka + 1] > 1e-6 * L || B[ka + 1] > 1e-6 * L) {
      const a0 = [A[ka], 0, A[ka + 2]], b0 = [B[ka], 0, B[ka + 2]];
      tri(a0, 0, A, ka, B, ka);
      tri(a0, 0, B, ka, b0, 0);
    }
  }
  return panels;
}

interface DoubleBody {
  panels: Panel[];
  sigma: Float64Array;
  residual: number;
  /** `self` names the panel whose own centroid P is, so its velocity is the wetted side's. */
  vel(px: number, py: number, pz: number, out: Float64Array, self?: number): void;
}

function solveDoubleBody(panels: Panel[], U: number): DoubleBody {
  const N = panels.length, A = new Float64Array(N * N), b = new Float64Array(N), v = new Float64Array(3);
  for (let i = 0; i < N; i++) {
    const pi = panels[i], c = pi.c, n = pi.n;
    for (let j = 0; j < N; j++) {
      panelVel(panels[j], c[0], c[1], c[2], true, i === j, v);
      A[i * N + j] = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    }
    b[i] = U * n[0];
  }
  const keep = A.slice();
  const sigma = solveDense(A, b.slice(), N);
  let residual = 0;
  for (let i = 0; i < N; i++) {
    let s = -U * panels[i].n[0];
    for (let j = 0; j < N; j++) s += keep[i * N + j] * sigma[j];
    residual = Math.max(residual, Math.abs(s) / U);
  }
  const vel = (px: number, py: number, pz: number, out: Float64Array, self = -1) => {
    out[0] = -U; out[1] = 0; out[2] = 0;
    for (let j = 0; j < N; j++) {
      panelVel(panels[j], px, py, pz, true, j === self, v);
      out[0] += sigma[j] * v[0]; out[1] += sigma[j] * v[1]; out[2] += sigma[j] * v[2];
    }
  };
  return { panels, sigma, residual, vel };
}

function engineOut(out: Float64Array | number[] | undefined): Float64Array | number[] {
  return out ?? new Float64Array(3);
}

/**
 * The zero-Froude flow past a hull and its mirror image in the waterline: Dawson's base flow, and the flow a
 * submerged double body sees in open water. `speed` is the ship's (the water flows at -speed along x).
 */
export function doubleBodyFlow(hull: HullForm, speed: number, options: Pick<SteadyWaveOptions, 'stations' | 'levels'> = {}): DoubleBodyFlow {
  if (!finite(speed) || speed <= 0) throw shipWavesError(`ship-waves: speed must be above 0 m/s; got ${String(speed)}.`);
  const stations = range('stations', options.stations, 4, 256, 24, true);
  const levels = range('levels', options.levels, 2, 64, 6, true);
  const db = solveDoubleBody(hullPanels(hull, stations, levels), speed);
  const t = new Float64Array(3);
  return {
    velocity(x, y, z, out) {
      const o = engineOut(out);
      db.vel(x, z, y, t);
      o[0] = t[0]; o[1] = t[2]; o[2] = t[1];
      return o;
    },
    hullResidual: db.residual,
    panels: db.panels.length,
  };
}

/**
 * Solves the steady wave pattern of a hull moving straight ahead at `speed` in calm deep water: hull panels that let
 * no water through (the waterline is their top edge), a free surface linearized about the double-body flow, and
 * waves radiated aft. Dense direct solve: the unknowns are capped at 4,096 (about 134 MB).
 */
export function steadyShipWaves(hull: HullForm, options: SteadyWaveOptions): SteadyWaves {
  const U = options?.speed;
  if (!finite(U) || U <= 0) throw shipWavesError(`ship-waves: speed must be above 0 m/s; got ${String(U)}.`);
  const g = range('gravity', options.gravity, 0.1, 100, 9.80665);
  const base = options.baseFlow ?? 'double-body';
  if (base !== 'double-body' && base !== 'uniform') throw shipWavesError(`ship-waves: baseFlow must be 'double-body' or 'uniform'; got ${String(base)}.`);
  const stations = range('stations', options.stations, 4, 256, 24, true);
  const levels = range('levels', options.levels, 2, 64, 6, true);
  const L = hull?.length;
  const panels = hullPanels(hull, stations, levels);
  const lambda = (2 * Math.PI * U * U) / g;
  const dx = range('spacing', options.spacing, 1e-4 * L, L, Math.min(lambda / 12, L / 30));
  const dy0 = range('nearSpacing', options.nearSpacing, 1e-3 * dx, dx, dx / 3);
  const up = range('upstream', options.upstream, 0.05, 3, 0.3);
  const down = range('downstream', options.downstream, 0, 5, 0.5);
  const side = range('side', options.side, 0.1, 3, 0.4) * L;
  const halfL = 0.5 * L;
  const bwl = (x: number) => (Math.abs(x) < halfL ? hull.halfBreadth(x, 0) : 0);

  // free-surface rows follow the waterline: y = b(x) + s_j, widening from dy0 by 1.2 up to dx
  const rows: number[] = [], widths: number[] = [];
  for (let s = 0, w = dy0; s < side; s += w, w = Math.min(dx, 1.2 * w)) { rows.push(s + 0.5 * w); widths.push(w); }
  const ny = rows.length, xUp = halfL + up * L, nx = Math.ceil((xUp - (-halfL - down * L)) / dx);
  const Nh = panels.length, Nf = nx * ny, N = Nh + Nf;
  if (N > MAX_UNKNOWNS)
    throw shipWavesError(`ship-waves: this setup needs ${N} unknowns, over the 4,096 the dense solve holds; widen spacing or nearSpacing, take fewer stations or levels, or shrink upstream, downstream or side.`);
  const node = new Float64Array(2 * Nf), src = new Float64Array(3 * Nf), slope = new Float64Array(Nf);
  for (let i = 0; i < nx; i++) {
    const x = xUp - (i + 0.5) * dx, b = bwl(x), e = 1e-6 * L;
    const bp = Math.abs(x) < halfL - e ? (hull.halfBreadth(x + e, 0) - hull.halfBreadth(x - e, 0)) / (2 * e) : 0;
    for (let j = 0; j < ny; j++) {
      const k = i * ny + j;
      node[2 * k] = x; node[2 * k + 1] = b + rows[j]; slope[k] = bp;
      // Cao, Schultz and Beck: raised by the local panel size
      src[3 * k] = x; src[3 * k + 1] = b + rows[j]; src[3 * k + 2] = Math.sqrt(dx * widths[j]);
    }
  }

  const db: DoubleBody | null = base === 'double-body' ? solveDoubleBody(panels, U) : null;
  const v = new Float64Array(3), vp = new Float64Array(3), vm = new Float64Array(3), h = new Float64Array(5);
  const baseVel = (px: number, py: number, pz: number, out: Float64Array) => {
    if (db) db.vel(px, py, pz, out); else { out[0] = -U; out[1] = 0; out[2] = 0; }
  };
  let influences = db ? Nh * Nh * 4 : 0;

  const A = new Float64Array(N * N), rhs = new Float64Array(N);
  // hull rows: no flow through the panels (the base flow already meets U n_x)
  for (let i = 0; i < Nh; i++) {
    const c = panels[i].c, n = panels[i].n, row = i * N;
    for (let j = 0; j < Nh; j++) {
      panelVel(panels[j], c[0], c[1], c[2], false, i === j, v);
      A[row + j] = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    }
    for (let m = 0; m < Nf; m++) {
      pointVel(src[3 * m], src[3 * m + 1], src[3 * m + 2], c[0], c[1], c[2], h);
      A[row + Nh + m] = h[0] * n[0] + h[1] * n[1] + h[2] * n[2];
    }
    rhs[i] = db ? 0 : U * n[0];
  }
  influences += 2 * Nh * Nh + 2 * Nh * Nf;

  // Free-surface rows. With W the base flow on z = 0 and Q = W . grad(phi), the linearized condition is
  //   W_x dQ/dx + W_y dQ/dy + (1/2) grad|W|^2 . grad(phi) + g phi_z = -(1/2) W . grad|W|^2.
  // dQ/dx is taken along each row (d/dxi - b'(x) d/dy) by the upwind-biased third-order difference
  // (1/3 Q[i+1] + 1/2 Q[i] - Q[i-1] + 1/6 Q[i-2]) / dx, i-1 upstream; second-order upwind on the last station;
  // Q = 0 ahead of the first station. dQ/dy and the rest come from the singularities' own derivatives.
  const eps = 1e-4 * dx;
  const Wx = new Float64Array(Nf), Wy = new Float64Array(Nf), ax = new Float64Array(Nf), ay = new Float64Array(Nf);
  const Pxy = new Float64Array(Nf), Pyy = new Float64Array(Nf);
  for (let k = 0; k < Nf; k++) {
    const x = node[2 * k], y = node[2 * k + 1];
    baseVel(x, y, 0, v);
    baseVel(x + eps, y, 0, vp); baseVel(x - eps, y, 0, vm);
    const pxx = (vp[0] - vm[0]) / (2 * eps), pxy = (vp[1] - vm[1]) / (2 * eps);
    baseVel(x, y + eps, 0, vp); baseVel(x, y - eps, 0, vm);
    const pyy = (vp[1] - vm[1]) / (2 * eps);
    Wx[k] = v[0]; Wy[k] = v[1]; Pxy[k] = pxy; Pyy[k] = pyy;
    ax[k] = v[0] * pxx + v[1] * pxy; ay[k] = v[0] * pxy + v[1] * pyy;
  }
  if (db) influences += 5 * Nh * 4 * Nf;
  // Q, Qy and the rest for one station's nodes (each a row of N coefficients)
  const station = (i: number) => {
    const Q = new Float64Array(ny * N), Qy = new Float64Array(ny * N), R = new Float64Array(ny * N);
    for (let j = 0; j < ny; j++) {
      const k = i * ny + j, x = node[2 * k], y = node[2 * k + 1], o = j * N;
      const put = (c: number, ux: number, uy: number, uz: number, xy: number, yy: number) => {
        Q[o + c] = Wx[k] * ux + Wy[k] * uy;
        Qy[o + c] = Pxy[k] * ux + Wx[k] * xy + Pyy[k] * uy + Wy[k] * yy;
        R[o + c] = ax[k] * ux + ay[k] * uy + g * uz;
      };
      for (let c = 0; c < Nh; c++) {
        const p = panels[c];
        panelVel(p, x, y, 0, false, false, v);
        panelVel(p, x, y + eps, 0, false, false, vp);
        panelVel(p, x, y - eps, 0, false, false, vm);
        put(c, v[0], v[1], v[2], (vp[0] - vm[0]) / (2 * eps), (vp[1] - vm[1]) / (2 * eps));
      }
      for (let m = 0; m < Nf; m++) {
        pointVel(src[3 * m], src[3 * m + 1], src[3 * m + 2], x, y, 0, h);
        put(Nh + m, h[0], h[1], h[2], h[3], h[4]);
      }
    }
    influences += ny * (6 * Nh + 2 * Nf);
    return { Q, Qy, R };
  };
  const U3: [number, number][] = [[-1, 1 / 3], [0, 0.5], [1, -1], [2, 1 / 6]], B2: [number, number][] = [[0, 1.5], [1, -2], [2, 0.5]];
  const win = new Map<number, ReturnType<typeof station>>();
  const get = (i: number) => {
    let s = win.get(i);
    if (!s) { s = station(i); win.set(i, s); }
    return s;
  };
  for (let i = 0; i < nx; i++) {
    win.delete(i - 3);
    const here = get(i), stencil = i === nx - 1 ? B2 : U3;
    const parts = stencil.filter(([off]) => i - off >= 0).map(([off, c]) => [get(i - off).Q, c / dx] as const);
    for (let j = 0; j < ny; j++) {
      const k = i * ny + j, row = (Nh + k) * N, o = j * N, bp = slope[k];
      for (let c = 0; c < N; c++) {
        let dq = 0;
        for (const [q, w] of parts) dq -= w * q[o + c];
        A[row + c] = Wx[k] * (dq - bp * here.Qy[o + c]) + Wy[k] * here.Qy[o + c] + here.R[o + c];
      }
      rhs[Nh + k] = -(Wx[k] * ax[k] + Wy[k] * ay[k]);
    }
  }
  win.clear();

  // the hull residual is measured on the assembled system before the factorization overwrites it
  const hullRows = A.slice(0, Nh * N), hullRhs = rhs.slice(0, Nh);
  const sol = solveDense(A, rhs, N);
  let hullResidual = db ? db.residual : 0;
  for (let i = 0; i < Nh; i++) {
    let s = -hullRhs[i];
    for (let c = 0; c < N; c++) s += hullRows[i * N + c] * sol[c];
    hullResidual = Math.max(hullResidual, Math.abs(s) / U);
  }

  const wave = (px: number, py: number, pz: number, out: Float64Array, self = -1) => {
    out[0] = out[1] = out[2] = 0;
    for (let j = 0; j < Nh; j++) {
      panelVel(panels[j], px, py, pz, false, j === self, v);
      out[0] += sol[j] * v[0]; out[1] += sol[j] * v[1]; out[2] += sol[j] * v[2];
    }
    for (let m = 0; m < Nf; m++) {
      pointVel(src[3 * m], src[3 * m + 1], src[3 * m + 2], px, py, pz, h);
      const s = sol[Nh + m];
      out[0] += s * h[0]; out[1] += s * h[1]; out[2] += s * h[2];
    }
  };
  const Wb = new Float64Array(3), wv = new Float64Array(3);
  // linearized Bernoulli about the base flow: g eta = -(1/2)(|W|^2 - U^2) - W . grad(phi)
  const eta = (x: number, y: number) => {
    baseVel(x, y, 0, Wb);
    wave(x, y, 0, wv);
    return -(0.5 * (Wb[0] * Wb[0] + Wb[1] * Wb[1] - U * U) + Wb[0] * wv[0] + Wb[1] * wv[1]) / g;
  };
  const s0 = rows[0], s1 = rows[1] ?? 2 * rows[0];
  const t = new Float64Array(3);
  // pressure on each hull panel at its centroid (its own panel's wetted side), summed for both sides
  let R = 0, wettedArea = 0;
  for (let i = 0; i < Nh; i++) {
    const c = panels[i].c;
    if (db) db.vel(c[0], c[1], c[2], Wb, i); else baseVel(c[0], c[1], c[2], Wb);
    wave(c[0], c[1], c[2], t, i);
    const ux = Wb[0] + t[0], uy = Wb[1] + t[1], uz = Wb[2] + t[2];
    R += 2 * (0.5 * (U * U - ux * ux - uy * uy - uz * uz) - g * c[2]) * panels[i].n[0] * panels[i].area;
    wettedArea += 2 * panels[i].area;
  }
  return {
    elevation: (x, z) => eta(x, Math.max(Math.abs(z), bwl(x))),
    waterline: (x) => {
      const b = bwl(x);
      return (s1 * eta(x, b + s0) - s0 * eta(x, b + s1)) / (s1 - s0);
    },
    velocity(x, y, z, out) {
      const o = engineOut(out);
      baseVel(x, z, y, Wb);
      wave(x, z, y, t);
      o[0] = Wb[0] + t[0]; o[1] = Wb[2] + t[2]; o[2] = Wb[1] + t[1];
      return o;
    },
    wavelength: lambda,
    hullResidual,
    resistanceCoefficient: R / (0.5 * U * U * wettedArea),
    wettedArea,
    work: { hullPanels: Nh, surfaceSources: Nf, unknowns: N, influences },
  };
}
