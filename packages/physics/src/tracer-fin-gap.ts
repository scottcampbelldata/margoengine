/** Bed-normal kinematics for a submerged fin approximated by a circular plate. */
export interface TracerFinGap {
  /** Distance from the plate face to the local bed in metres. */
  clearance: number;
  /** Rate at which the clearance closes in m/s. Use a negative speed for retraction. */
  approachSpeed: number;
}

/** Depth-averaged radial speed under a translating disk, Steiner et al. (2025), Eq. 6. */
export function finGapRadialSpeed(gap: TracerFinGap, radius: number): number {
  return (radius * gap.approachSpeed) / (2 * gap.clearance);
}

/** Radial exponents of the viscous and inertial stress terms, scaled to the rim. */
export interface FinGapStress {
  linear: number;
  quadratic: number;
}

/** Peak wall-stress terms at the rim. The depth-averaged velocity is linear in radius. */
export function finGapRimStress(gap: TracerFinGap, radius: number, density: number, viscosity: number): FinGapStress {
  const speed = finGapRadialSpeed(gap, radius);
  // Parallel-plate Poiseuille shear. Steiner et al. (2025) distinguish the viscous and inertial regimes
  // by the ratio of the viscous diffusion time across the clearance to the radial transport time.
  const viscous = (6 * density * viscosity * Math.abs(speed)) / gap.clearance;
  // Steiner et al. (2026), Figs. 6 and 13, estimate rim friction from separate smooth-wall simulations.
  const friction = (speed < 0 ? 0.17 : 0.133) * speed;
  const inertial = density * friction * friction;
  const inertiaRatio = (Math.abs(speed) * gap.clearance * gap.clearance) / (2 * radius * viscosity);
  const weight = inertiaRatio / (1 + inertiaRatio);
  return { linear: viscous / (1 + inertiaRatio), quadratic: inertial * weight };
}
