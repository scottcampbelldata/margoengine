// Clearing on a finite face by Hudson's acoustic method (C. C. Hudson, Sandia Corporation SC-3734, 1955; as Tyas, Bennett,
// Warren, Rigby and Fay set it out and checked it against measured cleared pressures, Applied Mechanics and Materials 82,
// 2011, and Rigby, PhD thesis, University of Sheffield, 2014, section 2.3.4): the rarefaction from each free edge of a deep
// face struck square by a plane wave is an acoustic pulse that adds to the reflected pressure. Derived here, not read from
// Hudson's contour chart. A step plane wave of incident pressure P striking a rigid quarter-space (the face and the side
// behind its edge: exterior angle 3 pi / 2) is self-similar; in Busemann's variable R = (1 - sqrt(1 - rho^2)) / rho, rho =
// r / (c t), the field is harmonic in the sector, its walls rigid, and on the wavefront circle it is the geometric field (2P
// where the face's reflection has reached, P elsewhere). Mapping the sector to a half disc by w = R^(2/3) and reflecting
// across the walls, the face's pressure x from the edge is P plus P times the harmonic measure of the reflected arc
// (|arg| < pi / 3) at w = R(x / (c t))^(2/3): a relief of (2 / pi) atan2(sqrt 3 / 2, 1/2 - w) - 4/3 times P on the 2P of the
// reflection, 0 as the edge's wave arrives (c t = x) and -2/3 P late, the floor of Hudson's contours. Any incident history
// relieves by Duhamel's sum of its steps; the face's mean takes each edge's relief over its distances from that edge.
import { atan2, pow } from '@margoengine/math/pinned';

const sqrt = Math.sqrt,
  SQRT3_2 = sqrt(3) / 2;

/** The relief on a deep face, as a share of a step's incident pressure, at rho = x / (c t) from one free edge (0 before c t = x). */
export function edgeRelief(rho: number): number {
  if (!(rho < 1)) return 0;
  if (!(rho > 0)) return -2 / 3;
  const R = (1 - sqrt(1 - rho * rho)) / rho,
    w = pow(R, 2 / 3);
  return (2 / Math.PI) * atan2(SQRT3_2, 0.5 - w) - 4 / 3;
}

// H(y) = the integral of edgeRelief from 0 to y, tabulated on [0, 1] (Simpson's rule in each cell).
const N = 1024;
const TABLE = (() => {
  const h = 1 / N,
    out = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) {
    const a = i * h;
    out[i + 1] = out[i]! + (h / 6) * (edgeRelief(a) + 4 * edgeRelief(a + h / 2) + edgeRelief(a + h));
  }
  return out;
})();
// In the first cell, near the edge's late limit, the relief runs as -2/3 + k rho^(2/3) (w ~ (rho / 2)^(2/3)), so H runs
// as -2/3 y + a y^(5/3), a taken from the cell's integral: linear interpolation there would hold the late mean off -2/3.
const FIRST = (TABLE[1]! + 2 / (3 * N)) / pow(1 / N, 5 / 3);
function H(y: number): number {
  if (y < 1 / N) return y > 0 ? (-2 / 3) * y + FIRST * pow(y, 5 / 3) : 0;
  const f = Math.min(1, Math.max(0, y)) * N,
    i = Math.min(N - 1, Math.floor(f)),
    s = f - i;
  return TABLE[i]! + (TABLE[i + 1]! - TABLE[i]!) * s;
}

/**
 * The mean relief over a face's distances 0 to `length` m from one free edge, as a share of a step's incident pressure,
 * `t` s after the step reached it, the relief moving at `c` m/s: u H(min(1, 1 / u)), u = c t / length, H the integral of
 * {@link edgeRelief} (substituting rho = x / (c t) in the mean).
 */
export function meanEdgeRelief(t: number, length: number, c: number): number {
  if (!(t > 0) || !(length > 0)) return 0;
  const u = (c * t) / length;
  return u * H(Math.min(1, 1 / u));
}

/** A face's free edges: each relieves over its own distances `length` m, `count` of them alike. */
export interface FreeEdges {
  readonly length: number;
  readonly count: number;
}

/**
 * The mean relief over a face with free edges `edges`, as a share of a step's incident pressure, `t` s after it arrived:
 * the edges' reliefs added, held at -1. Each edge alone settles at -2/3; where their rarefactions cross (which Hudson's
 * analysis leaves out) the sum would run on past -1, below the incident pressure a face between relieved edges settles to
 * in the same acoustics (the flow passing round it). Checked on Tyas et al.'s finite target (Rigby 2014, Table 3.4).
 */
export function faceRelief(t: number, edges: readonly FreeEdges[], c: number): number {
  let r = 0;
  for (const e of edges) r += e.count * meanEdgeRelief(t, e.length, c);
  return Math.max(r, -1);
}
