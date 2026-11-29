// A rod's plasticity: each joint's circular section as fibres (Spacone, Filippou and Taucer, "Fibre beam-column model for
// non-linear analysis of R/C frames", Earthquake Eng. Struct. Dyn. 25, 1996: a section's force is the sum of its fibres'
// stresses), each fibre elastic-plastic in its axial stress and its shear under von Mises' yield, sqrt(s^2 + 3 t^2) <= s_y,
// with Prager's linear kinematic hardening, by the closest-point return (Simo and Hughes, Computational Inelasticity,
// 1998, chapter 3). The fibres' grid: Gauss-Legendre rings in r, even sectors in angle, so the elastic section's
// integrals are exact.
import { MargoError } from '@margoengine/math/errors';
import { atan2, cos, hypot, sin } from '@margoengine/math/pinned';
import type { PhysicsBody } from '../body.js';
import type { PhysicsJoint } from '../joints.js';

/** @internal A yielding joint of a rod: the links it joins, its rest turn on the parent and the length its springs stand for. */
export interface RodYieldJoint {
  readonly joint: PhysicsJoint;
  readonly parent: PhysicsBody;
  readonly child: PhysicsBody;
  readonly frame: readonly number[];
  readonly length: number;
}

const mul = (a: readonly number[], b: readonly number[]): number[] => [
  a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
  a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
  a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
  a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
];

const conjugate = (q: readonly number[]): number[] => [-q[0]!, -q[1]!, -q[2]!, q[3]!];

/** The rotation vector of unit quaternion `q`, the short way round, as the kernel measures a joint free to turn every way. */
function rotationVector(q: readonly number[]): number[] {
  const sign = q[3]! < 0 ? -1 : 1,
    s = hypot(q[0]!, q[1]!, q[2]!);
  if (!(s > 1e-12)) return [2 * sign * q[0]!, 2 * sign * q[1]!, 2 * sign * q[2]!];
  const angle = (2 * atan2(s, sign * q[3]!)) / s;
  return [angle * sign * q[0]!, angle * sign * q[1]!, angle * sign * q[2]!];
}

const ROOT3 = 1.7320508075688772;

const RINGS = [
    [0.033765242898423986, 0.08566224618958517],
    [0.16939530676686776, 0.18038078652406933],
    [0.3806904069584015, 0.2339569672863455],
    [0.6193095930415985, 0.2339569672863455],
    [0.8306046932331322, 0.18038078652406933],
    [0.966234757101576, 0.08566224618958517],
  ],
  SECTORS = 16;

/** Fibres of a solid circular section of `radius`: x, z, distance from the centre and area for each. */
export function fibreSection(radius: number): Float64Array {
  const out = new Float64Array(RINGS.length * SECTORS * 4);
  let k = 0;
  for (const [node, weight] of RINGS) {
    const r = radius * node!,
      // Gauss-Legendre on [0, 1] for the integral of f(r) r dr over the radius, times the sector's angle.
      area = weight! * radius * r * ((2 * Math.PI) / SECTORS);
    for (let j = 0; j < SECTORS; j++) {
      const angle = ((j + 0.5) * 2 * Math.PI) / SECTORS;
      out[k++] = r * cos(angle);
      out[k++] = r * sin(angle);
      out[k++] = r;
      out[k++] = area;
    }
  }
  return out;
}

/** The plastic state of a rod's joints: per fibre its plastic strain and shear and its back stresses. */
export class RodPlasticity {
  readonly fibres: Float64Array;
  readonly count: number;
  state: Float64Array;

  /**
   * @param joints The joints that yield.
   * @param radius The section's radius, m.
   * @param young Young's modulus the bending stiffness gives, Pa.
   * @param shear The shear modulus the twisting stiffness gives, Pa.
   * @param yieldStress Von Mises yield stress, Pa.
   * @param hardening Prager's kinematic hardening modulus in tension, Pa (0: perfectly plastic).
   */
  private readonly young: number;
  private readonly shear: number;
  private readonly yieldStress: number;
  private readonly hardening: number;

  constructor(joints: number, radius: number, young: number, shear: number, yieldStress: number, hardening: number) {
    this.young = young;
    this.shear = shear;
    this.yieldStress = yieldStress;
    this.hardening = hardening;
    this.fibres = fibreSection(radius);
    this.count = this.fibres.length / 4;
    this.state = new Float64Array(joints * this.count * 4);
  }

  private readonly section = new Float64Array(6);

  /**
   * Each yielding joint's section at its links' turn now: its curvatures and twist (the turn over the joint's length), the
   * fibres' return, and its springs set to the section's tangent stiffness K through its moment M at the turn now, M + K
   * (theta' - theta) / l, so the next step's solve is Newton's on the section and a hinge settles on its moment in a few
   * steps at any rate (at the elastic stiffness instead it closed only K / EI of the gap a step, 2 % short after 2 s at 60
   * steps a second). The damping stays the elastic springs'. A yielded section's tangent falls toward 0, which held a
   * loaded light link only once its loads were taken into the tree's solve (KB-PHYS-TREELOAD1).
   */
  yieldJoints(joints: readonly RodYieldJoint[], bend: number, twist: number, damping: number): void {
    const out = this.section,
      elastic = [bend, twist, bend];
    for (let j = 0; j < joints.length; j++) {
      const { joint, parent, child, frame, length: span } = joints[j]!;
      if (!joint.valid || !child.valid) continue;
      const turn = rotationVector(mul(conjugate(mul(parent.rotation, frame)), child.rotation));
      this.update(j, turn[0]! / span, turn[2]! / span, turn[1]! / span, out);
      for (const [axis, dof, moment, tangent] of [
        [0, 'angX', out[0]!, out[3]!],
        [2, 'angZ', out[1]!, out[4]!],
        [1, 'angY', out[2]!, out[5]!],
      ] as const) {
        const full = elastic[axis]! / span,
          k = (tangent > 1e-3 * elastic[axis]! ? tangent : 1e-3 * elastic[axis]!) / span;
        joint.setAxisMotor(dof, {
          targetPosition: turn[axis]! - moment / k,
          stiffness: k,
          damping: damping * full,
          model: 'force',
        });
      }
    }
  }

  /**
   * Joint `joint`'s section under curvatures `kx` and `kz` (1/m, about the link's X and Z) and twist rate `tw` (rad/m, about
   * its Y): the fibres' return, kept, and in `out` the moments about X and Z and the torque (N m) and the section's
   * tangent stiffnesses EI_x, EI_z and GJ (N m^2), each fibre's at its own state.
   */
  update(joint: number, kx: number, kz: number, tw: number, out: Float64Array): void {
    const { fibres, count, young: E, shear: G, yieldStress: sy, hardening: H } = this,
      s = this.state,
      plasticE = (E * H) / (E + H),
      plasticG = (G * H) / (3 * G + H);
    let mx = 0,
      mz = 0,
      torque = 0,
      bx = 0,
      bz = 0,
      bt = 0;
    for (let i = 0; i < count; i++) {
      const x = fibres[4 * i]!,
        z = fibres[4 * i + 1]!,
        rho = fibres[4 * i + 2]!,
        area = fibres[4 * i + 3]!,
        at = (joint * count + i) * 4,
        strain = kx * z - kz * x,
        shearStrain = tw * rho,
        trialS = E * (strain - s[at]!),
        trialT = G * (shearStrain - s[at + 1]!),
        xs = trialS - s[at + 2]!,
        xt = trialT - s[at + 3]!;
      let sigma = trialS,
        tau = trialT,
        et = E,
        gt = G;
      if (xs * xs + 3 * xt * xt > sy * sy) {
        // The return: xs and xt shrink as 1 / (1 + (E + H) mu) and 1 / (1 + (3G + H) mu); mu solves |shrunk| = s_y, a
        // convex, falling function of mu, so Newton from mu = 0 climbs to it without passing it.
        let mu = 0;
        for (let k = 0; k < 40; k++) {
          const a = 1 / (1 + (E + H) * mu),
            b = 1 / (1 + (3 * G + H) * mu),
            q = hypot(xs * a, ROOT3 * xt * b),
            slope = -(xs * xs * (E + H) * a * a * a + 3 * xt * xt * (3 * G + H) * b * b * b) / q,
            step = (q - sy) / slope;
          mu -= step;
          if (!(q - sy > 1e-12 * sy || sy - q > 1e-12 * sy)) break;
        }
        const as = xs / (1 + (E + H) * mu),
          at2 = xt / (1 + (3 * G + H) * mu),
          plasticStrain = mu * as,
          plasticShear = 3 * mu * at2;
        s[at]! += plasticStrain;
        s[at + 1]! += plasticShear;
        s[at + 2]! += H * plasticStrain;
        s[at + 3]! += (H * plasticShear) / 3;
        sigma = s[at + 2]! + as;
        tau = s[at + 3]! + at2;
        et = plasticE;
        gt = plasticG;
      }
      mx += sigma * z * area;
      mz -= sigma * x * area;
      torque += tau * rho * area;
      bx += et * z * z * area;
      bz += et * x * x * area;
      bt += gt * rho * rho * area;
    }
    out[0] = mx;
    out[1] = mz;
    out[2] = torque;
    out[3] = bx;
    out[4] = bz;
    out[5] = bt;
  }
}

/** Options of {@link rodPlasticity}. */
export interface RodPlasticityOptions {
  /** The material's yield stress in pascals (von Mises), past which it bends and twists for good. */
  readonly yieldStress: number;
  /** Prager's kinematic hardening modulus in pascals, the slope of stress past yield (default 0: perfectly plastic). */
  readonly hardening?: number;
}

/** A rod's yielding material, made by {@link rodPlasticity} and given to a `Rod` as its `plasticity`. */
export interface RodYield {
  readonly yieldStress: number;
  readonly hardening: number;
  /** @internal The fibres of `joints` sections of `radius` with the moduli the rod's stiffnesses give. */
  attach(joints: number, radius: number, young: number, shear: number): RodPlasticity;
}

/**
 * Wire, woody vines and soft metal: `new Rod(physics, {..., plasticity: rodPlasticity({yieldStress: 250e6})})`. Past its
 * yield the rod bends and twists for good, each joint's section a grid of fibres yielding under von Mises' criterion
 * (bending and twisting together), so it springs back by its elastic part and keeps the rest as a set curl. Its own entry,
 * so an elastic rod does not carry it.
 * @throws MargoError (`unsupported`) for a yield stress that is not a positive finite number of pascals, or a hardening
 * modulus below 0.
 */
export function rodPlasticity(options: RodPlasticityOptions): RodYield {
  const yieldStress = options?.yieldStress,
    hardening = options?.hardening ?? 0;
  if (!(yieldStress > 0 && Number.isFinite(yieldStress)))
    throw new MargoError(
      'unsupported',
      'Rod plasticity needs a yieldStress, a finite number of pascals above 0 (250e6 for mild steel). See https://margoengine.com/errors#rods',
    );
  if (!(hardening >= 0 && Number.isFinite(hardening)))
    throw new MargoError(
      'unsupported',
      'Rod plasticity hardening must be a finite number of pascals, 0 or more (0 is perfectly plastic). See https://margoengine.com/errors#rods',
    );
  return {
    yieldStress,
    hardening,
    attach: (joints, radius, young, shear) => new RodPlasticity(joints, radius, young, shear, yieldStress, hardening),
  };
}
