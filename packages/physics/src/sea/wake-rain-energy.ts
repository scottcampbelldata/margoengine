import { MargoError } from '@margoengine/math/errors';
import { hypot } from '@margoengine/math/pinned';
import { wakeDiskWeight, type WakeSourceGrid } from './submerged-wake.js';

const PI = 3.141592653589793;

/** The receiving water and the drop's air-side surface tension for the rain impulse energy bound. */
export interface WakeRainWater {
  /** Water density, kg/m³. Default 1000. */
  readonly density?: number;
  /** Downward gravity magnitude, m/s². Default 9.81. */
  readonly gravity?: number;
  /** Receiving water–air surface tension, N/m. Default 0.073 for fresh water. */
  readonly surfaceTension?: number;
  /** Drop–air surface tension, N/m. Default 0.073 for liquid rain. */
  readonly dropSurfaceTension?: number;
}

export function wakeRainError(message: string): MargoError {
  return new MargoError('state', `${message} See https://margoengine.com/errors#physics-wake`);
}

export function rainWater(water: WakeRainWater): Required<WakeRainWater> {
  if (!water || typeof water !== 'object') throw wakeRainError('Give the water properties as an object.');
  const { density = 1000, gravity = 9.81, surfaceTension = 0.073, dropSurfaceTension = 0.073 } = water;
  if (
    !(Number.isFinite(density) && density > 0) ||
    ![gravity, surfaceTension, dropSurfaceTension].every((value) => Number.isFinite(value) && value >= 0)
  )
    throw wakeRainError('Supply positive receiving-water density and finite nonnegative gravity and surface tensions.');
  return { density, gravity, surfaceTension, dropSurfaceTension };
}

// Scale before squaring while keeping the same operations on every JS engine.
function energyNorm(kinetic: number, gravitational: number, capillary = 0): number {
  const scale = Math.max(kinetic, gravitational, capillary);
  return scale === 0 || !Number.isFinite(scale)
    ? scale
    : scale * hypot(kinetic / scale, gravitational / scale, capillary / scale);
}

function footprint(grid: WakeSourceGrid, x: number, z: number, radius: number) {
  const { nx, nz, dx, x0, z0 } = grid;
  const i0 = Math.max(0, Math.floor((x - radius - x0) / dx));
  const i1 = Math.min(nx - 1, Math.ceil((x + radius - x0) / dx));
  const j0 = Math.max(0, Math.floor((z - radius - z0) / dx));
  const j1 = Math.min(nz - 1, Math.ceil((z + radius - z0) / dx));
  const weight = (i: number, j: number) => {
    const px = x0 + (i + 0.5) * dx - x;
    const pz = z0 + (j + 0.5) * dx - z;
    const r = Math.sqrt(px * px + pz * pz);
    return r < radius ? wakeDiskWeight(r, radius) : 0;
  };
  let area = 0;
  let squares = 0;
  let differences = 0;
  for (let j = j0; j <= j1; j++) {
    let left = 0;
    for (let i = i0; i <= i1; i++) {
      const b = weight(i, j);
      const horizontal = b - left;
      const vertical = b - (j === j0 ? 0 : weight(i, j - 1));
      area += b * dx * dx;
      squares += b * b;
      differences += horizontal * horizontal + vertical * vertical;
      if (j === j1) differences += b * b;
      left = b;
    }
    differences += left * left;
  }
  // Zero exterior bounds the periodic wrap because the stencil is nonnegative.
  // With the same cell weights and area used by the wake, |k| is bounded by
  // π/2 times the forward-difference symbol on each Nyquist interval.
  const l2 = (Math.sqrt(squares) * dx) / area;
  const gradient = ((PI / 2) * Math.sqrt(differences)) / area;
  const roundoff = 1 + 32 * Number.EPSILON * (i1 - i0 + 1) * (j1 - j0 + 1);
  if (!(area > 0 && Number.isFinite(area) && Number.isFinite(l2) && Number.isFinite(gradient)))
    throw wakeRainError('Resolve the rain footprint on a finite grid with representable area and spacing.');
  return { area, l2, gradient, roundoff };
}

/**
 * Resolved impact footprint with an energy bound valid for any pulse duration.
 * Linear wave energy is ρ/2 times the squared energy norm of [η, φ]. Contractivity and the triangle inequality
 * bound the response to a rectangular pressure impulse plus instantaneous volume, including arbitrary overlap
 * of their modal phases. Damping and finite depth can only lower the zero-current bound from rest.
 */
export function rainFootprint(
  grid: WakeSourceGrid,
  x: number,
  z: number,
  diameter: number,
  volume: number,
  mass: number,
  speed: number,
  water: Required<WakeRainWater>,
): { radius: number; area: number } {
  const { dx, nx, nz, x0, z0 } = grid;
  const radius = Math.max(0.5 * diameter, dx);
  const limit = Math.min(x - x0, x0 + nx * dx - x, z - z0, z0 + nz * dx - z);
  if (!(radius <= limit))
    throw wakeRainError('Place the rain impact and its complete pressure footprint inside the wake grid.');

  const { density, gravity, surfaceTension, dropSurfaceTension } = water;
  const impulse = mass * speed;
  const available = energyNorm(
    (Math.sqrt(mass) / Math.SQRT2) * speed,
    (Math.sqrt(mass) / Math.SQRT2) * Math.sqrt(gravity) * Math.sqrt(diameter),
    Math.sqrt(PI) * Math.sqrt(dropSurfaceTension) * diameter,
  );
  if (!(Number.isFinite(impulse) && Number.isFinite(available)))
    throw wakeRainError('Use a drop with finite mass, momentum and available impact energy.');
  function evaluate(radius: number) {
    const { area, l2, gradient, roundoff } = footprint(grid, x, z, radius);
    const deposited =
      (volume / Math.SQRT2) *
      energyNorm(Math.sqrt(density) * Math.sqrt(gravity) * l2, Math.sqrt(surfaceTension) * gradient);
    // The wave vertical symbol k*tanh(k h) is ≤|k|. Cauchy–Schwarz then bounds
    // the impulse's kinetic norm by the geometric mean of our L2 and gradient norms.
    const driven = impulse * Math.sqrt(l2 / density / 2) * Math.sqrt(gradient);
    return { radius, area, bounded: (deposited + driven) * roundoff <= available };
  }

  let lower = radius;
  let upper = evaluate(radius);
  while (!upper.bounded && upper.radius < limit) {
    lower = upper.radius;
    upper = evaluate(Math.min(limit, lower * 2));
  }
  if (!upper.bounded)
    throw wakeRainError(
      'Leave more surrounding water grid for the rain impact to transfer its volume and momentum within the drop energy.',
    );
  while (upper.radius - lower > dx / 16) {
    const midpoint = lower + (upper.radius - lower) / 2;
    if (!(midpoint > lower && midpoint < upper.radius)) break;
    const trial = evaluate(midpoint);
    if (trial.bounded) upper = trial;
    else lower = midpoint;
  }
  return { radius: upper.radius, area: upper.area };
}
