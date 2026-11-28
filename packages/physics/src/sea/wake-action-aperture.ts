import { MargoError } from '@margoengine/math/errors';
import { exp } from '@margoengine/math/pinned';

type ApertureSide = 'minX' | 'maxX' | 'minZ' | 'maxZ';

/** The same cell-centred geometry used by the harmonic projection. */
interface ApertureGrid {
  readonly cells: readonly [number, number];
  readonly cellSize: number;
  /** Layer faces from the free surface down to the bed, in metres. */
  readonly depths: readonly number[];
  readonly wet?: ArrayLike<number>;
}

/** The normal-incidence gravity mode and the fixed midpoint integration step. */
export interface WakeActionApertureOptions {
  readonly side: ApertureSide;
  readonly wavenumber: number;
  readonly angularFrequency: number;
  readonly density: number;
  readonly dt: number;
  /** Free-surface Robin length g(dt/2)², in metres. */
  readonly surfaceLength: number;
}

/** Positive source entries add water to the region. The endpoint bulk can be omitted by other callers. */
export type WakeActionProjection = (
  surface: Float64Array,
  rise: Float64Array,
  source: Float64Array | undefined,
  surfaceLength: number,
  bulk: Float64Array,
) => number;

export interface WakeActionApertureStep {
  readonly iterations: number;
  readonly midpointTrace: number;
  readonly endpointTrace: number;
  readonly midpointNormalVelocity: number;
  readonly endpointNormalVelocity: number;
  /** Energy admitted at the boundary, J. */
  readonly incidentWork: number;
  /** Energy leaving the boundary, J. */
  readonly outgoingWork: number;
  /** Signed volume crossing outward during the interval, m³. */
  readonly outwardVolume: number;
}

function bad(fix: string): MargoError {
  return new MargoError('state', `${fix} See https://margoengine.com/errors#physics-wake`);
}

// Axis-normal, one-mode Sommerfeld generation and absorption. Wellens and Borsboom
// (2020) §3.3, Eq. (23) applies the same incoming-characteristic operator on both sides.
// For the prescribed normally incident mode its right side is 2 α ∂t φ_i.
export class WakeActionAperture {
  /** Integrated face area weighted by the square of the finite-depth mode. */
  readonly faceNorm: number;
  /** J per squared incident potential time derivative at the midpoint. */
  readonly incidentWorkScale: number;

  private readonly projection: WakeActionProjection;
  private readonly dt: number;
  private readonly surfaceLength: number;
  private readonly density: number;
  private readonly halfCell: number;
  private readonly modeArea: number;
  private readonly responseTrace: number;
  private readonly denominator: number;
  private readonly indices: Uint32Array;
  private readonly weights: Float64Array;
  private readonly unitRise: Float64Array;
  private readonly unitBulk: Float64Array;
  private readonly trialRise: Float64Array;
  private readonly trialBulk: Float64Array;

  constructor(grid: ApertureGrid, options: WakeActionApertureOptions, projection: WakeActionProjection) {
    const { cells, cellSize, depths, wet } = grid;
    const { side, wavenumber: k, angularFrequency: omega, density, dt, surfaceLength } = options;
    if (
      !cells ||
      cells.length !== 2 ||
      !cells.every((size) => Number.isSafeInteger(size) && size > 0) ||
      !Number.isFinite(cellSize) ||
      cellSize <= 0 ||
      depths?.length < 2 ||
      depths?.[0] !== 0 ||
      depths.some((value, i) => !Number.isFinite(value) || (i > 0 && value <= depths[i - 1]!))
    )
      throw bad('Use a finite positive wake grid with increasing layer depths starting at zero.');
    if (
      (side !== 'minX' && side !== 'maxX' && side !== 'minZ' && side !== 'maxZ') ||
      ![k, omega, density, dt, surfaceLength].every(Number.isFinite) ||
      !(k > 0 && omega > 0 && density > 0 && dt > 0 && surfaceLength >= 0) ||
      !(k * cellSize < Math.PI && omega * dt < Math.PI)
    )
      throw bad('Use an axis-normal face, a resolved positive frequency, positive density and a fixed midpoint step.');
    const [nx, nz] = cells;
    const plane = nx * nz;
    const layers = depths.length - 1;
    const count = plane * layers;
    if (!Number.isSafeInteger(count) || count > 0x1fffffff || (wet && wet.length !== count))
      throw bad('Supply one wet flag per volume cell and a wake grid that fits the harmonic projection.');
    const axisX = side === 'minX' || side === 'maxX';
    const width = axisX ? nz : nx;
    const start = side === 'maxX' ? nx - 1 : side === 'maxZ' ? nx * (nz - 1) : 0;
    const stride = axisX ? nx : 1;
    const D = depths[layers]!;
    const verticalBase = 1 + exp(-2 * (k * D));
    const indices = new Uint32Array(width * layers);
    const weights = new Float64Array(indices.length);
    let faceNorm = 0;
    let modeArea = 0;
    for (let layer = 0; layer < layers; layer++) {
      const thickness = depths[layer + 1]! - depths[layer]!;
      const centre = depths[layer]! + thickness / 2;
      // cosh(k(D-centre))/cosh(kD), written without exponentially large terms.
      const mode = (exp(-k * centre) * (1 + exp(-2 * (k * (D - centre))))) / verticalBase;
      const areaWeight = cellSize * thickness * mode;
      for (let i = 0; i < width; i++) {
        const index = layer * plane + start + i * stride;
        if (wet && wet[index] !== 1) throw bad('Leave every column and layer of the selected exterior face wet.');
        indices[layer * width + i] = index;
        weights[layer * width + i] = areaWeight;
        faceNorm += areaWeight * mode;
        modeArea += areaWeight;
      }
    }
    const alpha = k / omega;
    const incidentWorkScale = density * alpha * faceNorm * dt;
    if (![alpha, faceNorm, modeArea, incidentWorkScale].every((value) => value > 0 && Number.isFinite(value)))
      throw bad('Scale the frequency, face dimensions and water density so the boundary work is representable.');
    this.faceNorm = faceNorm;
    this.modeArea = modeArea;
    this.incidentWorkScale = incidentWorkScale;
    this.projection = projection;
    this.dt = dt;
    this.surfaceLength = surfaceLength;
    this.density = density;
    this.halfCell = cellSize / 2;
    this.indices = indices;
    this.weights = weights;
    this.unitRise = new Float64Array(plane);
    this.unitBulk = new Float64Array(count);
    this.trialRise = new Float64Array(plane);
    this.trialBulk = new Float64Array(count);
    const unitSource = new Float64Array(count);
    this.addOutwardFlux(unitSource, 1);
    projection(this.trialRise, this.unitRise, unitSource, surfaceLength, this.unitBulk);
    this.responseTrace = this.traceOf(this.unitBulk, 1);
    this.denominator = dt / (2 * alpha) + this.responseTrace;
    if (!(this.denominator > 0 && Number.isFinite(this.denominator)))
      throw bad('Use a connected wet aperture and a positive, finite normal-flux impedance.');
  }

  /** Modal face potential in m²/s, reconstructed from the adjacent cell and the outward normal velocity. */
  traceOf(bulk: Float64Array, normalVelocity: number): number {
    if (bulk.length !== this.unitBulk.length || !Number.isFinite(normalVelocity))
      throw bad('Use the full bulk potential and a finite outward boundary velocity.');
    let value = 0;
    for (let i = 0; i < this.indices.length; i++) value += this.weights[i]! * bulk[this.indices[i]!]!;
    const trace = value / this.faceNorm + this.halfCell * normalVelocity;
    if (!Number.isFinite(trace)) throw bad('Use a finite potential on the complete wet boundary face.');
    return trace;
  }

  /** Add outward modal velocity in m/s as negative bulk Neumann flux in m³/s. */
  addOutwardFlux(source: Float64Array, normalVelocity: number): void {
    if (source.length !== this.unitBulk.length || !Number.isFinite(normalVelocity))
      throw bad('Use the full bulk source and a finite outward boundary velocity.');
    for (let i = 0; i < this.indices.length; i++) {
      if (!Number.isFinite(source[this.indices[i]!]! - this.weights[i]! * normalVelocity))
        throw bad('Scale the outward current so every boundary source stays finite.');
    }
    for (let i = 0; i < this.indices.length; i++) source[this.indices[i]!]! -= this.weights[i]! * normalVelocity;
  }

  /**
   * Missing Green boundary term when kinetic energy is computed from surface potential and vertical flux alone.
   * The reconstructed face includes the kinetic energy in the outer half cell. Sum this signed term at the endpoint.
   */
  boundaryEnergy(trace: number, normalVelocity: number): number {
    const energy = 0.5 * this.density * this.faceNorm * trace * normalVelocity;
    if (!Number.isFinite(energy)) throw bad('Scale the boundary potential and velocity to a finite wave energy.');
    return energy;
  }

  /** One staged midpoint projection and a scalar Schur solve. Directional work is nonnegative in both directions. */
  project(
    surface: Float64Array,
    rise: Float64Array,
    source: Float64Array | undefined,
    bulk: Float64Array,
    previousTrace: number,
    previousNormalVelocity: number,
    incidentPotentialRate: number,
  ): WakeActionApertureStep {
    if (
      surface.length !== this.trialRise.length ||
      rise.length !== this.trialRise.length ||
      (source && source.length !== this.trialBulk.length) ||
      bulk.length !== this.trialBulk.length ||
      ![previousTrace, previousNormalVelocity, incidentPotentialRate].every(Number.isFinite)
    )
      throw bad('Give the midpoint its complete surface and volume arrays and finite boundary conditions.');
    const iterations = this.projection(surface, this.trialRise, source, this.surfaceLength, this.trialBulk);
    const baseTrace = this.traceOf(this.trialBulk, 0);
    const midpointNormalVelocity = (this.dt * incidentPotentialRate + previousTrace - baseTrace) / this.denominator;
    const midpointTrace = baseTrace + this.responseTrace * midpointNormalVelocity;
    const endpointTrace = midpointTrace + (midpointTrace - previousTrace);
    const endpointNormalVelocity = midpointNormalVelocity + (midpointNormalVelocity - previousNormalVelocity);
    const potentialRate = (midpointTrace - previousTrace) / (0.5 * this.dt);
    const outgoingPotentialRate = potentialRate - incidentPotentialRate;
    const incidentWork = this.incidentWorkScale * incidentPotentialRate * incidentPotentialRate;
    const outgoingWork = this.incidentWorkScale * outgoingPotentialRate * outgoingPotentialRate;
    const outwardVolume = this.dt * this.modeArea * midpointNormalVelocity;
    if (
      ![
        midpointTrace,
        endpointTrace,
        midpointNormalVelocity,
        endpointNormalVelocity,
        incidentWork,
        outgoingWork,
        outwardVolume,
      ].every(Number.isFinite)
    )
      throw bad('Reduce boundary forcing and use consistent endpoint state so the midpoint exchange stays finite.');
    const correct = (trial: Float64Array, response: Float64Array): void => {
      for (let i = 0; i < trial.length; i++) trial[i]! += midpointNormalVelocity * response[i]!;
      if (!trial.every(Number.isFinite)) throw bad('Scale the aperture and bulk inputs to a finite projected state.');
    };
    correct(this.trialRise, this.unitRise);
    correct(this.trialBulk, this.unitBulk);
    rise.set(this.trialRise);
    bulk.set(this.trialBulk);
    return {
      iterations,
      midpointTrace,
      endpointTrace,
      midpointNormalVelocity,
      endpointNormalVelocity,
      incidentWork,
      outgoingWork,
      outwardVolume,
    };
  }
}
