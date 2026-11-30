/** A two-lobe Henyey-Greenstein phase: forward g, back g, share of the back lobe. */
export interface ParticlePhase {
  readonly forward: number;
  readonly back: number;
  readonly backWeight: number;
}
export const SNOW_PHASE: ParticlePhase;
export const SPRAY_PHASE: ParticlePhase;
export function henyeyGreenstein(cosTheta: number, g: number): number;
export function particlePhase(cosTheta: number, phase?: ParticlePhase): number;
export function lampFalloff(distance: number, range?: number, decay?: number): number;
export function lampRadiance(o: {
  distance: number;
  cosTheta: number;
  intensity?: number;
  colour?: readonly number[];
  range?: number;
  decay?: number;
  cone?: number;
  albedo?: number;
  phase?: ParticlePhase;
}): number[];
export function lampScatterWgsl(decay?: boolean): string;
