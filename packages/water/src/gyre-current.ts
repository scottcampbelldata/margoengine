import type { FlowCell, FlowField, FlowSample } from '@margoengine/math/fields';
import { fault } from '../../shared/errors.js';

/** A steady surface-current preset for tracer advection. Distances are local to the selected origin cell. */
export interface GyreCurrentOptions {
  /** Centre in metres, [x, z]. Default [0, 0]. */
  center?: readonly [number, number];
  /** Radius in metres. Default 1,200,000. */
  radius?: number;
  /** Peak tangential speed in m/s. Positive turns from +X towards +Z. Default 0.2. */
  swirl?: number;
  /** Peak inward speed in m/s, zero or above. Default 0.02. */
  convergence?: number;
  /** Surface height in metres. Default 0. */
  surfaceY?: number;
  /** Depth where the current fades to zero, in metres. Default 50. */
  mixedLayerDepth?: number;
  /** Integer origin cell. Default [0, 0, 0]. */
  cell?: FlowCell;
}

// q(1 − q²)² peaks at q = 1/√5. Normalising it makes the two speeds directly authorable.
const peakNormalizer = (25 * Math.sqrt(5)) / 16;

/**
 * A bounded rotating and converging current for floating tracers. Its speeds fade smoothly
 * at the centre, rim and base of the mixed layer. The analytically prescribed flow is steady.
 */
export function gyreCurrent({
  center = [0, 0],
  radius = 1_200_000,
  swirl = 0.2,
  convergence = 0.02,
  surfaceY = 0,
  mixedLayerDepth = 50,
  cell = [0, 0, 0],
}: GyreCurrentOptions = {}): FlowField {
  if (
    !Array.isArray(center) ||
    center.length !== 2 ||
    ![...center].every(Number.isFinite) ||
    !Array.isArray(cell) ||
    cell.length !== 3 ||
    ![...cell].every(Number.isSafeInteger)
  )
    throw fault(
      'unsupported',
      'Invalid gyre centre or cell. Use a finite [x, z] and three integer cell coordinates.',
      'ocean',
    );
  if (
    !Number.isFinite(radius) ||
    radius <= 0 ||
    !Number.isFinite(mixedLayerDepth) ||
    mixedLayerDepth <= 0 ||
    !Number.isFinite(surfaceY) ||
    convergence < 0 ||
    !Number.isFinite(Math.hypot(swirl, convergence))
  )
    throw fault(
      'unsupported',
      'Invalid gyre settings. Use positive finite sizes, finite speeds and nonnegative convergence.',
      'ocean',
    );
  const [cx, cz] = center;
  const origin = Object.freeze([...cell] as [number, number, number]);
  const sample = (
    x: number,
    y: number,
    z: number,
    _time: number,
    out: FlowSample = { velocity: [0, 0, 0], density: 1025, temperature: 293.15 },
  ): FlowSample => {
    const dx = (x - cx) / radius,
      dz = (z - cz) / radius;
    const squared = dx * dx + dz * dz;
    const layer = Math.max(0, 1 + Math.min(0, (y - surfaceY) / mixedLayerDepth));
    let vx = 0,
      vz = 0;
    if (squared < 1 && layer > 0) {
      const taper = peakNormalizer * (1 - squared) ** 2 * layer ** 2;
      vx = (-convergence * dx - swirl * dz) * taper;
      vz = (swirl * dx - convergence * dz) * taper;
    }
    out.velocity[0] = vx;
    out.velocity[1] = 0;
    out.velocity[2] = vz;
    out.density = 1025;
    out.temperature = 293.15;
    return out;
  };
  return { medium: 'water', cell: origin, sample };
}
