// Viscous roll damping of `floating` (SEA-12, parity bar P12 point 2): the eddies a floating body sheds at its bilges and
// the friction of its skin, which the panel method's potential flow leaves out. A sharp-cornered box let go heeled rolls
// on three times longer on wave making alone than a model test's (Jung, Chang and Jo 2006). The components are
// Ikeda's, as SEA-08's hull solver takes them (seakeeping/viscous.ts; ITTC Recommended Procedure 7.5-02-07-04.5,
// after Ikeda, Himeno and Tanaka 1978 and Kato 1957), summed over the body's sections at its still-water draft, about
// each of the two horizontal principal axes of its shape: its roll and its pitch.
import { cos, sin } from '@margoengine/math/pinned';
import { stillWaterline } from '../seakeeping/memory.js';
import { hullSections, lewisForm } from '../seakeeping/strips.js';
import { eddyRollCoefficient, FRICTION, frictionGirth } from '../seakeeping/viscous.js';
import { GRAVITY, type HullMesh, wettedLoads } from '../seakeeping/wetted.js';

type Vec3 = readonly [number, number, number];
type Quat = readonly [number, number, number, number];
type Mesh = { vertices: Float64Array; indices: Uint32Array };

/** A body's viscous damping about one horizontal axis through its centre of mass: {@link LoadBody.rollDamping}. */
export interface LoadRollDamping {
  /** The axis in the body's frame, a unit vector. */
  readonly axis: readonly [number, number, number];
  /** Eddy making: the moment is -eddy p |p| for a turn rate p about the axis, N m s². */
  readonly eddy: number;
  /** Skin friction: the moment is -friction sqrt(2 pi nu w) p, with nu the water's viscosity and w `frequency`. */
  readonly friction: number;
  /** The body's natural frequency about the axis, rad/s, which sets the skin's boundary layer (0: no friction). */
  readonly frequency: number;
  /** The wet share of the part's volume the coefficients were taken at (default 1): less of it wet, less damping. */
  readonly immersion?: number;
}

/** Sections along each axis. */
const STATIONS = 24;

/**
 * The viscous roll and pitch damping of a body made of closed `meshes` (the body's frame), floating at `rotation` with
 * `mass` and centre of mass `com`: empty when it does not float. `principalInertia` and `inertiaFrame` give the natural
 * frequencies the skin friction is taken at (without them, eddy making only).
 */
export function bodyRollDamping(
  meshes: readonly Mesh[],
  mass: number,
  com: Vec3,
  rotation: Quat,
  density: number,
  gravity: number,
  principalInertia?: Vec3,
  inertiaFrame?: Quat,
): LoadRollDamping[] {
  if (!(mass > 0 && Number.isFinite(mass)) || meshes.length === 0) return [];
  // The body in the attitude it floats at, world axes about its centre of mass.
  const centre = rotate(rotation, com),
    vertices: number[] = [],
    indices: number[] = [];
  for (const mesh of meshes) {
    const base = vertices.length / 3;
    for (let i = 0; i < mesh.vertices.length; i += 3) {
      const p = rotate(rotation, [mesh.vertices[i]!, mesh.vertices[i + 1]!, mesh.vertices[i + 2]!]);
      vertices.push(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]);
    }
    for (const index of mesh.indices) indices.push(base + index);
  }
  const all: HullMesh = { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) },
    scratch = { force: [0, 0, 0] as [number, number, number], torque: [0, 0, 0] as [number, number, number], area: 0 },
    still = (level: number) => ({ density, elevation: () => level }),
    upright = { position: [0, 0, 0] as Vec3, rotation: [0, 0, 0, 1] as Quat },
    displaced = (level: number) =>
      wettedLoads(all, upright, still(level), 0, [0, 0, 0], scratch).force[1] / (density * GRAVITY),
    // Every vertex is within the sum of the coordinates' sizes of the origin: a level above the whole body.
    total = displaced(vertices.reduce((sum, value) => sum + Math.abs(value), 1));
  if (!(total * density > mass)) return [];
  const level = stillWaterline(all, mass, density),
    immersion = displaced(level) / total;
  // The horizontal principal axes of the shape: the long one is the roll axis.
  let sxx = 0,
    szz = 0,
    sxz = 0;
  for (let i = 0; i < vertices.length; i += 3) {
    sxx += vertices[i]! * vertices[i]!;
    szz += vertices[i + 2]! * vertices[i + 2]!;
    sxz += vertices[i]! * vertices[i + 2]!;
  }
  let long: Vec3 = sxx >= szz ? [1, 0, 0] : [0, 0, 1];
  if (Math.abs(sxz) > 1e-9 * (sxx + szz)) {
    const spread = (sxx - szz) / 2,
      top = (sxx + szz) / 2 + Math.sqrt(spread * spread + sxz * sxz),
      length = Math.sqrt(sxz * sxz + (top - sxx) * (top - sxx));
    long = [sxz / length, 0, (top - sxx) / length];
  }
  const out: LoadRollDamping[] = [],
    back: Quat = [-rotation[0], -rotation[1], -rotation[2], rotation[3]];
  for (const axis of [long, [-long[2], 0, long[0]] as Vec3]) {
    // The body in the frame (axis, up, axis x up): sections across the axis.
    const across: Vec3 = [-axis[2], 0, axis[0]],
      turned = new Float64Array(vertices.length);
    for (let i = 0; i < vertices.length; i += 3) {
      turned[i] = vertices[i]! * axis[0] + vertices[i + 2]! * axis[2];
      turned[i + 1] = vertices[i + 1]!;
      turned[i + 2] = vertices[i]! * across[0] + vertices[i + 2]! * across[2];
    }
    // The centre of mass is the origin: it lies `level` under the waterline (down positive).
    let eddy = 0,
      friction = 0;
    for (const s of hullSections({ vertices: turned, indices: all.indices }, level, STATIONS)) {
      if (!(s.draft > 0 && s.breadth > 0 && s.area > 0)) continue;
      const form = lewisForm(s.breadth, s.draft, s.area),
        d2 = s.draft * s.draft;
      // Ikeda's sections were measured with the roll axis from 1.5 draughts above the waterline to 0.2 under it (ITTC
      // 7.5-02-07-04.5, section 4.3): a deeper axis (a nearly sunk body, a deep ballast keel) gets no eddy moment
      // here, not an extrapolated one.
      if (level <= 0.2 * s.draft)
        eddy += 0.5 * density * d2 * d2 * eddyCoefficient(form, s.breadth, s.draft, s.area, level) * s.width;
      friction += FRICTION * density * frictionGirth(form, level) * s.width;
    }
    if (!(eddy > 0 || friction > 0)) continue;
    // The natural frequency about the axis: the righting moment's slope over the body's own inertia.
    let frequency = 0;
    if (principalInertia && inertiaFrame) {
      const h = 1e-3,
        moment = (angle: number) => {
          const half = angle / 2,
            s = sin(half),
            q: Quat = [axis[0] * s, 0, axis[2] * s, cos(half)],
            t = wettedLoads(all, { position: [0, 0, 0], rotation: q }, still(level), 0, [0, 0, 0], scratch).torque;
          return (t[0] * axis[0] + t[2] * axis[2]) * (gravity / GRAVITY);
        },
        stiffness = -(moment(h) - moment(-h)) / (2 * h),
        local = rotate([-inertiaFrame[0], -inertiaFrame[1], -inertiaFrame[2], inertiaFrame[3]], rotate(back, axis)),
        inertia =
          principalInertia[0] * local[0] * local[0] +
          principalInertia[1] * local[1] * local[1] +
          principalInertia[2] * local[2] * local[2];
      if (stiffness > 0 && inertia > 0) frequency = Math.sqrt(stiffness / inertia);
    }
    out.push({ axis: rotate(back, axis), eddy, friction, frequency, immersion });
  }
  return out;
}

/**
 * A section's eddy-making coefficient C_R (its moment is -1/2 rho d^4 C_R p |p| a metre): Ikeda's for a ship section
 * (ITTC 7.5-02-07-04.5 eq. 43), and for a sharp-cornered box section (no bilge radius: its area within half a percent
 * of breadth times draft) the larger of that and Ikeda, Fujiwara and Katayama's barge formula (eq. 46),
 * B_E = (2 / pi) rho L d^4 (H0^2 + 1 - OG / d) (H0^2 + (1 - OG / d)^2) phi_a w, which as a quadratic moment
 * (B_E = (8 / (3 pi)) E phi_a w) is C_R = (3 / 2) (H0^2 + 1 - OG / d) (H0^2 + (1 - OG / d)^2). Standing (1991) found
 * eq. 43 low on barges; eq. 46 is Ikeda's own answer from a flat barge model.
 */
export function eddyCoefficient(
  form: Parameters<typeof eddyRollCoefficient>[0],
  breadth: number,
  draft: number,
  area: number,
  pivot: number,
): number {
  const ship = eddyRollCoefficient(form, breadth, draft, pivot);
  if (area < 0.995 * breadth * draft) return ship;
  const h0 = breadth / (2 * draft),
    // The axis is held within the draft, as eq. 43's is.
    og = Math.min(pivot, 0.95 * draft) / draft,
    barge = 1.5 * (h0 * h0 + 1 - og) * (h0 * h0 + (1 - og) * (1 - og));
  return Math.max(ship, barge);
}

function rotate(q: Quat, [x, y, z]: Vec3): [number, number, number] {
  const tx = 2 * (q[1] * z - q[2] * y),
    ty = 2 * (q[2] * x - q[0] * z),
    tz = 2 * (q[0] * y - q[1] * x);
  return [
    x + q[3] * tx + (q[1] * tz - q[2] * ty),
    y + q[3] * ty + (q[2] * tx - q[0] * tz),
    z + q[3] * tz + (q[0] * ty - q[1] * tx),
  ];
}
