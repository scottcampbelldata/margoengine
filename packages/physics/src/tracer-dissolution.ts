import { MargoError } from '@margoengine/math/errors';
import { exp, hypot } from '@margoengine/math/pinned';
import { oneMinusExp } from './ageing/processes.js';

/** One soluble constituent in a dilute, well-mixed oil and water system. */
export interface TracerOilSolute {
  /** Its mass divided by the original oil mass. */
  massFraction: number;
  /** Equilibrium oil concentration divided by water concentration at the modeled salinity and temperature. */
  oilWaterPartition: number;
  /** Water-side transfer velocity in m/s, including both films' resistance if known. */
  transferVelocity: number;
  /** Effective oil-side transfer velocity to clean air, in m/s. Default zero. */
  oilAirTransferVelocity?: number;
  /** Effective water-side transfer velocity to clean air, in m/s. Needs waterAirArea. Default zero. */
  waterAirTransferVelocity?: number;
  /** First-order loss half-life of dissolved oil in seconds. Default leaves the dissolved mass intact. */
  biodegradationHalfLife?: number;
}

/** Dissolution into one well-mixed water volume below a floating slick. */
export interface TracerOilDissolution {
  /** Underlying water volume in m³. The volume moves with the slick. */
  waterVolume: number;
  /** Clean water inflow and equal well-mixed outflow, in m³/s. Default zero for a closed pool. */
  waterFlowRate?: number;
  /** Air-exposed water area in m², excluding the area covered by oil. Required for water-air transfer. */
  waterAirArea?: number;
  /** Constituents in output order. Unlisted oil remains insoluble. Mass fractions sum to at most one. */
  solutes: readonly TracerOilSolute[];
  /** Oil-covered area in m² for oil-water and oil-air exchange. Default uses the evolving Fay footprint. */
  transferArea?: number;
}

/** Mass of a constituent in the water or removed along each pathway, in kg. */
export interface TracerOilSoluteMass {
  dissolved: number;
  biodegraded: number;
  /** Cumulative loss to outflow. Present when the water flow rate is positive. */
  flushed?: number;
  /** Cumulative loss to air. Present when the pool includes volatile constituents. */
  evaporated?: number;
}

interface Solute {
  mass: number;
  fromOil: number;
  fromWater: number;
  decay: number;
  toAir: number;
  waterToAir: number;
}

export interface OilDissolution {
  first: number;
  stride: number;
  flushOffset: number;
  vapourOffset: number;
  flushRate: number;
  transferArea?: number;
  solutes: Solute[];
}

export function oilDissolution(
  options: TracerOilDissolution,
  mass: number,
  oilVolume: number,
  first: number,
): OilDissolution {
  const { solutes, waterVolume, transferArea, waterFlowRate = 0, waterAirArea = 0 } = options;
  const flushRate = waterFlowRate / waterVolume;
  if (
    !(waterVolume > 0 && Number.isFinite(waterVolume)) ||
    !Array.isArray(solutes) ||
    solutes.length === 0 ||
    !Array.from(solutes).every((solute) => solute !== null && typeof solute === 'object') ||
    (transferArea !== undefined && !(transferArea > 0 && Number.isFinite(transferArea))) ||
    !(Number.isFinite(waterAirArea) && waterAirArea >= 0) ||
    !(Number.isFinite(waterFlowRate) && Number.isFinite(flushRate) && (waterFlowRate === 0 || flushRate > 0))
  )
    throw new MargoError(
      'unsupported',
      'Oil dissolution needs physical exchange geometry and constituents; pass positive finite water volume and area, non-negative water flow and air-exposed water area, and at least one solute.',
    );
  let fraction = 0;
  const rates = solutes.map(
    ({
      massFraction,
      oilWaterPartition,
      transferVelocity,
      biodegradationHalfLife,
      oilAirTransferVelocity = 0,
      waterAirTransferVelocity = 0,
    }) => {
      const fromOil = transferVelocity / oilWaterPartition / oilVolume;
      const fromWater = transferVelocity / waterVolume;
      const decay = biodegradationHalfLife === undefined ? 0 : Math.LN2 / biodegradationHalfLife;
      const toAir = oilAirTransferVelocity / oilVolume;
      const waterToAir = (waterAirTransferVelocity * waterAirArea) / waterVolume;
      fraction += massFraction;
      if (
        !(massFraction > 0 && mass * massFraction > 0 && fraction <= 1 && oilWaterPartition > 0) ||
        !(fromOil > 0 && fromWater > 0 && decay >= 0) ||
        ![oilWaterPartition, fromOil, fromWater, decay + flushRate].every(Number.isFinite) ||
        (biodegradationHalfLife !== undefined && !Number.isFinite(biodegradationHalfLife))
      )
        throw new MargoError(
          'unsupported',
          'Oil solute parameters are outside range; use finite positive partition, transfer velocity and optional half-life, and positive mass fractions totaling at most one.',
        );
      if (
        !(
          Number.isFinite(oilAirTransferVelocity) &&
          Number.isFinite(toAir) &&
          (oilAirTransferVelocity === 0 || toAir > 0)
        )
      )
        throw new MargoError(
          'unsupported',
          'Oil-to-air exchange is outside numeric range; pass a non-negative finite oil-side transfer velocity and a physical slick volume.',
        );
      if (
        !(
          Number.isFinite(waterAirTransferVelocity) &&
          Number.isFinite(decay + flushRate + waterToAir) &&
          (waterAirTransferVelocity === 0 || (waterAirTransferVelocity > 0 && waterToAir > 0))
        )
      )
        throw new MargoError(
          'unsupported',
          'Water-to-air exchange is outside numeric range. Pass a non-negative finite water-side transfer velocity and a positive exposed water area when transfer is enabled.',
        );
      return { mass: mass * massFraction, fromOil, fromWater, decay, toAir, waterToAir };
    },
  );
  const flushOffset = flushRate > 0 ? 2 : 0;
  const vapourOffset = rates.some(({ toAir, waterToAir }) => toAir > 0 || waterToAir > 0) ? (flushOffset ? 3 : 2) : 0;
  const stride = 1 + Math.max(1, flushOffset, vapourOffset);
  return { first, stride, flushOffset, vapourOffset, flushRate, transferArea, solutes: rates };
}

/** Mean of exp(-rate t) over one unit of time. */
function meanDecay(rate: number): number {
  return rate > 0 ? oneMinusExp(rate) / rate : 1;
}

/**
 * Divided difference of meanDecay at the two modes. All terms are nonnegative.
 * The series avoid losing the integrated transfer between reservoirs in short steps.
 */
function integratedMixing(slow: number, fast: number, gap: number, retained: number): number {
  if (fast <= Number.EPSILON) return 0.5;
  const withinSlow =
    slow < 0.01
      ? slow * (0.5 + slow * (-1 / 3 + slow * (1 / 8 + slow * (-1 / 30 + slow * (1 / 144 - slow / 840)))))
      : meanDecay(slow) - retained;
  const betweenModes =
    gap < 0.01
      ? gap * (0.5 + gap * (-1 / 6 + gap * (1 / 24 + gap * (-1 / 120 + gap * (1 / 720 - gap / 5040)))))
      : 1 - meanDecay(gap);
  return (withinSlow + retained * betweenModes) / fast;
}

function exchange(
  oil: number,
  water: number,
  fromOil: number,
  fromWater: number,
  decay: number,
  evaporate: number,
  integrateWaterLoss: boolean,
): readonly [oil: number, water: number, vapour: number, drained: number] {
  const oilExit = fromOil + evaporate;
  const drainage = fromWater + decay;
  const trace = oilExit + drainage;
  if (!Number.isFinite(trace))
    throw new MargoError(
      'unsupported',
      'The oil exchange exposure exceeds numeric range; use physical transfer velocities, areas, volumes and time steps.',
    );
  if (!decay && !evaporate) {
    const equilibrium = trace > 0 ? (oil + water) * (fromOil / trace) : water;
    const transferred = (equilibrium - water) * oneMinusExp(trace);
    return [oil - transferred, water + transferred, 0, 0];
  }
  // Exponential of the two-reservoir system with first-order sinks. Use the determinant for the slow mode to
  // preserve its rate when exchange is much faster than decay. Both diagonal weights are nonnegative.
  const gap =
    trace *
    Math.min(1, hypot((drainage - oilExit) / trace, 2 * Math.sqrt(fromOil / trace) * Math.sqrt(fromWater / trace)));
  const fast = 0.5 * trace + 0.5 * gap || trace;
  const slow = (fromOil / fast) * decay + (evaporate / fast) * drainage;
  const fastWeight = exp(-fast);
  const slowWeight = exp(-slow);
  const difference = slowWeight * oneMinusExp(gap);
  const oilWeight = gap > 0 ? 0.5 * (1 + (drainage - oilExit) / gap) : 0.5;
  const mixing = gap > 0 ? difference / gap : fastWeight;
  const oilAfter = oil * (fastWeight + difference * oilWeight) + water * (mixing * fromWater);
  const waterAfter = water * (fastWeight + difference * (1 - oilWeight)) + oil * (mixing * fromOil);
  if (!evaporate && !integrateWaterLoss) return [oilAfter, waterAfter, 0, 0];

  // Integrate the same two modes over the step. Do not infer a small sink by subtracting two nearly equal masses.
  const fastAverage = meanDecay(fast);
  const integratedCross = integratedMixing(slow, fast, gap, slowWeight);
  const averageDifference = gap * integratedCross;
  const vapour =
    oil * (evaporate * (fastAverage + oilWeight * averageDifference)) +
    water * (evaporate * integratedCross * fromWater);
  const drained =
    water * (decay * (fastAverage + (1 - oilWeight) * averageDifference)) + oil * (decay * integratedCross * fromOil);
  return [oilAfter, waterAfter, vapour, drained];
}

/** Advance the soluble pools and return changes in dissolved, biodegraded, flushed and evaporated oil. */
export function advanceOilDissolution(
  law: OilDissolution,
  inventory: Float64Array,
  areaTime: number,
  dt: number,
): Required<TracerOilSoluteMass> {
  let dissolved = 0;
  let biodegraded = 0;
  let flushed = 0;
  let evaporated = 0;
  const exposure = law.transferArea === undefined ? areaTime : law.transferArea * dt;
  for (let i = 0; i < law.solutes.length; i++) {
    const solute = law.solutes[i]!;
    const index = law.first + law.stride * i;
    const water = inventory[index]!;
    const waterExport = law.flushOffset ? inventory[index + law.flushOffset]! : 0;
    const vapour = law.vapourOffset ? inventory[index + law.vapourOffset]! : 0;
    const remaining = Math.max(0, solute.mass - inventory[index + 1]! - waterExport - vapour);
    const oil = Math.max(0, remaining - water);
    // The three water sinks share one dissolved concentration.
    const decayAndFlush = solute.decay + law.flushRate;
    const totalSink = decayAndFlush + solute.waterToAir;
    const toAir = solute.toAir * exposure;
    const [oilAfter, waterAfter, vapourStep, waterStep] = exchange(
      oil,
      water,
      solute.fromOil * exposure,
      solute.fromWater * exposure,
      totalSink * dt,
      toAir,
      solute.waterToAir > 0,
    );
    const oilVapour = Math.min(remaining, vapourStep);
    const loss =
      toAir || solute.waterToAir > 0
        ? Math.min(remaining - oilVapour, waterStep)
        : totalSink
          ? Math.max(0, remaining - (oilAfter + waterAfter))
          : 0;
    // Preserve small sink contributions when the vapour and nonvolatile losses differ by many orders of magnitude.
    const waterAirIsSmaller = solute.waterToAir <= decayAndFlush;
    const smallerRate = Math.min(solute.waterToAir, decayAndFlush);
    const smallerLoss = smallerRate > 0 ? loss * (smallerRate / totalSink) : 0;
    const vapourMass = oilVapour + (waterAirIsSmaller ? smallerLoss : loss - smallerLoss);
    const decayAndFlushLoss = waterAirIsSmaller ? loss - smallerLoss : smallerLoss;
    const flushIsSmaller = law.flushRate <= solute.decay;
    const smallRate = Math.min(solute.decay, law.flushRate);
    const smallLoss = smallRate > 0 ? decayAndFlushLoss * (smallRate / decayAndFlush) : 0;
    const exportMass = flushIsSmaller ? smallLoss : decayAndFlushLoss - smallLoss;
    const decayedMass = flushIsSmaller ? decayAndFlushLoss - smallLoss : smallLoss;
    const nextWater = Math.min(remaining - oilVapour - loss, waterAfter);
    inventory[index] = nextWater;
    inventory[index + 1]! += decayedMass;
    if (law.flushOffset) inventory[index + law.flushOffset]! += exportMass;
    if (law.vapourOffset) inventory[index + law.vapourOffset]! += vapourMass;
    dissolved += nextWater - water;
    biodegraded += decayedMass;
    flushed += exportMass;
    evaporated += vapourMass;
  }
  return { dissolved, biodegraded, flushed, evaporated };
}
