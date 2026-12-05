// A room filling through its openings as a blast passes it (FIRE-04 into BREAK-02's rooms): the air through each opening
// as isentropic flow through a nozzle, choked where the pressure ratio is past the critical one, as the DDESB's improved
// gas pressure method moves gas through its vents (C. J. Oswald, "Improved method to calculate gas pressure histories from
// confined detonations with venting", IESSE 2025), here inward as well as out; the room's air compressed adiabatically by
// the energy the flow brings (an ideal gas in a fixed volume: dP/dt = g R T_up m' / V); the outside pressure at each
// opening the load on the surface round it (UFC 3-340-02, section 2-15.3). The discharge coefficient is a sharp-edged
// slot's, pi / (pi + 2) = 0.611, from Kirchhoff's free-streamline solution (as von Mises 1917 tabulates it). Checked on
// UFC 3-340-02's own worked example (Example 2A-12: 9 ft^2 into 1,000 ft^3 under 3.5 psi falling to nothing in 55 ms,
// 1.41 psi inside at 27.5 to 33 ms): 1.51 psi at 31 ms. UFC's leakage chart (its Eq. 2-31) is not used: it overpredicts
// interior loads by up to six times (Eytan, Forth and Pickering 2024).
import { pow } from '@margoengine/math/pinned';
import { invalidExplosive } from './errors.js';
import type { FieldDescriptor } from '../world/solver.js';

const GAMMA = 1.4,
  R_AIR = 287.05;

/** The discharge coefficient of a sharp-edged opening: Kirchhoff's free-streamline pi / (pi + 2). */
export const DISCHARGE_COEFFICIENT = Math.PI / (Math.PI + 2);

/**
 * Words of a room in a structure's `'<id>:envelopes'` field (layout 1, f64): its envelope id, its volume m^3, its vent
 * count, the body row it rides (-1: fixed in the world) and the box it fills, its least and greatest corners (3 each) in
 * that body's frame (the world's for a fixed one). The box gives the shock through an opening the wall it is cut in and
 * the room's walls its echoes; a box of no extent leaves the room without one (its wall taken as the face of a cube of
 * its volume, and no echoes).
 */
export const ENVELOPE_WORDS = 10;
/**
 * Words of an opening in a structure's `'<id>:vents'` field (layout 1, f64): its envelope id, the body row it rides (-1: fixed
 * in the world), its centre's offset from that body's origin (3) and its outward unit normal (3), both in the body's frame
 * (the world's for a fixed one), and its open area, m^2 (0 while it is shut: a pane not yet broken).
 */
export const VENT_WORDS = 9;
/** Words of a room in the blast's `'<id>:interior'` field (layout 1, f64): its envelope id, its overpressure Pa, its rate Pa/s. */
export const INTERIOR_WORDS = 3;

/** The descriptor of the `'<id>:envelopes'` field a structure with id `id` writes its rooms to. */
export function envelopesField(id: string): FieldDescriptor {
  return {
    name: `${id}:envelopes`,
    kind: 'surfaceSampleSet',
    quantity: 'room envelope id, enclosed volume, vent count, body row and box corners',
    unit: '1, m^3, 1, 1, m',
    centring: 'particle',
  };
}

/** The descriptor of the `'<id>:vents'` field a structure with id `id` writes its openings to. */
export function ventsField(id: string): FieldDescriptor {
  return {
    name: `${id}:vents`,
    kind: 'surfaceSampleSet',
    quantity: 'vent envelope id, body row, centre offset, outward normal and open area',
    unit: '1, 1, m, 1, m^2',
    centring: 'particle',
  };
}

/**
 * The mass flow, kg/s, through an opening of `area` m^2 from air at `up` Pa absolute and `temperature` K to air at `down` Pa
 * (isentropic nozzle flow, choked below the critical pressure ratio (2 / (g + 1))^(g / (g - 1)) = 0.528), with discharge
 * coefficient `cd` (default {@link DISCHARGE_COEFFICIENT}). Zero when `down` is not below `up`.
 */
export function ventMassFlow(
  up: number,
  down: number,
  temperature: number,
  area: number,
  cd = DISCHARGE_COEFFICIENT,
): number {
  if (!(up > 0 && down > 0 && temperature > 0 && area >= 0 && cd > 0 && cd <= 1))
    throw invalidExplosive(
      `A vent flow needs pressures and a temperature above 0, an area of 0 or more and a discharge coefficient above 0 and at most 1; got ${up}, ${down}, ${temperature}, ${area}, ${cd}.`,
    );
  if (!(down < up) || area === 0) return 0;
  const r = Math.max(down / up, pow(2 / (GAMMA + 1), GAMMA / (GAMMA - 1))),
    flux = Math.sqrt(
      ((2 * GAMMA) / ((GAMMA - 1) * R_AIR * temperature)) * (pow(r, 2 / GAMMA) - pow(r, (GAMMA + 1) / GAMMA)),
    );
  return cd * area * up * flux;
}

/** One opening of a room over a step: its open area, m^2, and the outside overpressure at it, Pa, at the step's start and end. */
export interface RoomVent {
  readonly area: number;
  readonly from: number;
  readonly to: number;
}

/** A room after a step: its overpressure, Pa, its rate, Pa/s, at the step's end, and the overpressure's integral over it, Pa s. */
export interface RoomStep {
  readonly pressure: number;
  readonly rate: number;
  readonly impulse: number;
}

/**
 * The room of `volume` m^3 at overpressure `pressure` Pa over `dt` s, filled and emptied through `vents` (each outside
 * overpressure linear over the step) in air at `ambient` Pa and `temperature` K: the air through each opening as
 * {@link ventMassFlow}, upstream at its own pressure and the temperature of air compressed adiabatically from the ambient
 * to it, the room's pressure rising as g R T_up m' / V. Integrated by the backward Euler rule (each substep's end found by
 * bisection: the rate falls as the room's pressure rises, so the root is unique and the room never overshoots the push, as
 * an explicit rule does where the flow's sqrt(dp) law steepens without bound at equilibrium), in substeps of at most a
 * twentieth of the room's filling time V / (cd A c).
 * @throws MargoError for a volume, step or air out of range.
 */
export function fillRoom(
  volume: number,
  pressure: number,
  vents: readonly RoomVent[],
  dt: number,
  ambient = 101325,
  temperature = 288.15,
): RoomStep {
  if (!(volume > 0 && Number.isFinite(volume) && dt >= 0 && Number.isFinite(dt) && ambient > 0 && temperature > 0))
    throw invalidExplosive(
      `A room needs a finite volume above 0 m^3, a step of 0 or more seconds and air above 0 Pa and 0 K; got ${volume}, ${dt}, ${ambient}, ${temperature}.`,
    );
  const open = vents.filter((v) => v.area > 0);
  const total = open.reduce((s, v) => s + v.area, 0);
  const c0 = Math.sqrt(GAMMA * R_AIR * temperature);
  const rate = (p: number, t: number) => {
    // p is the room's absolute pressure; t the share of the step.
    let dp = 0;
    const roomT = temperature * pow(p / ambient, (GAMMA - 1) / GAMMA);
    for (const v of open) {
      const outside = ambient + v.from + (v.to - v.from) * t,
        outsideT = temperature * pow(Math.max(outside, 1) / ambient, (GAMMA - 1) / GAMMA);
      if (outside > p) dp += (GAMMA * R_AIR * outsideT * ventMassFlow(outside, p, outsideT, v.area)) / volume;
      else if (p > outside)
        dp -= (GAMMA * R_AIR * roomT * ventMassFlow(p, Math.max(outside, 1), roomT, v.area)) / volume;
    }
    return dp;
  };
  let p = ambient + pressure,
    impulse = 0;
  if (open.length > 0 && dt > 0) {
    const fill = volume / (DISCHARGE_COEFFICIENT * total * c0),
      n = Math.min(256, Math.max(1, Math.ceil(dt / (0.05 * fill)))),
      h = dt / n;
    for (let i = 0; i < n; i++) {
      const t1 = (i + 1) / n;
      // q - p - h rate(q, t1) rises with q: its root lies between the room's pressure and the pushes at the substep's end.
      let lo = p,
        hi = p;
      for (const v of open) {
        const outside = ambient + v.from + (v.to - v.from) * t1;
        lo = Math.min(lo, outside);
        hi = Math.max(hi, outside);
      }
      for (let k = 0; k < 64 && hi - lo > 1e-9 * hi; k++) {
        const q = 0.5 * (lo + hi);
        if (q - p - h * rate(q, t1) < 0) lo = q;
        else hi = q;
      }
      const next = 0.5 * (lo + hi);
      impulse += 0.5 * h * (p + next - 2 * ambient);
      p = next;
    }
  } else impulse = pressure * dt;
  return { pressure: p - ambient, rate: open.length > 0 ? rate(p, 1) : 0, impulse };
}
